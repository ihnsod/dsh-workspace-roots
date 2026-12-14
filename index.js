/**
 * project-folders — host half.
 *
 * Attaches extra folders to one workspace by registering them as per-session
 * writable roots through `ctx.sandboxPolicy.registerWritableRoot()`. No tool is
 * intercepted and no provider is replaced: the official policy resolver already
 * merges a session's registrations into `additionalWritableRoots`, and both the
 * fs sandbox and the bash sandbox derive their allow-list from that policy on
 * every call.
 *
 * Two rules drive the design:
 *  - a registration is validated before it is made; the enforcing host rejects a
 *    missing, non-directory or symlinked extra root by throwing, which would take
 *    down every confined call in that session;
 *  - the store carries its own schema version and refuses to read a version it
 *    does not know, so a downgrade can never reinterpret newer data.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

const ROUTE = '/workspace-roots'
const STORE_SCHEMA = 1
const MAX_FOLDERS = 16
const CONTEXT_NAME = 'workspace-roots'
const CONTEXT_ORDER = 940
const PRUNE_MIN_INTERVAL_MS = 2000
/** Directories that are never a project a user attaches. */

const log = (ctx, level, message) => {
  const fn = ctx.logger?.[level]
  if (typeof fn === 'function') fn.call(ctx.logger, `workspace-roots: ${message}`)
}

const storages = () => join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'storages')
const storeFile = (workspace, directory = 'workspace-roots') =>
  join(storages(), directory, `${createHash('sha256').update(workspace).digest('hex').slice(0, 32)}.json`)

/** Canonical comparison key: no trailing separator. */
const key = (path) => (path.length > 1 && path.endsWith('/') ? path.replace(/\/+$/, '') : path)

const isInside = (child, parent) => child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`)

/**
 * Resolve one requested folder into a grantable absolute directory.
 * Rejects relative paths, missing paths, non-directories and symlinked paths:
 * the enforcing host refuses a symlinked extra root on every call, so granting
 * one would break the session instead of the request.
 */
async function inspectFolder(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') throw new Error('a folder path is required')
  if (!isAbsolute(rawPath.trim())) throw new Error(`folder must be an absolute path: ${rawPath}`)
  const requested = rawPath.trim().replace(/\/+$/, '') || '/'
  let resolved
  try {
    resolved = await realpath(requested)
  } catch {
    throw new Error(`folder does not exist: ${requested}`)
  }
  const info = await stat(resolved)
  if (!info.isDirectory()) throw new Error(`not a folder: ${resolved}`)
  return resolved
}

// ------------------------------------------------------------------ store

function createStore(ctx) {
  /** workspace key -> folders, hydrated at boot and kept in step with writes. */
  const cache = new Map()

  const readDoc = async (workspace) => {
    let raw
    try {
      raw = await readFile(storeFile(workspace), 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      // The bundle was called linked-folders before 0.1.0; a workspace attached
      // back then keeps its folders, and the next write lands in the new path.
      const legacy = storeFile(workspace, 'linked-folders')
      try {
        raw = await readFile(legacy, 'utf8')
      } catch (legacyError) {
        if (legacyError?.code === 'ENOENT') return { workspace, folders: [] }
        throw legacyError
      }
    }
    const doc = JSON.parse(raw)
    if (doc?.version !== STORE_SCHEMA) {
      throw new Error(
        `store for ${workspace} has schema ${String(doc?.version)} but this build reads schema ${STORE_SCHEMA}; ` +
          'refusing to reinterpret it — install the matching plugin version instead of overwriting',
      )
    }
    return { workspace, folders: Array.isArray(doc.folders) ? doc.folders : [] }
  }

  const writeDoc = async (workspace, folders) => {
    const file = storeFile(workspace)
    await mkdir(dirname(storeFile(workspace)), { recursive: true })
    const body = JSON.stringify({ version: STORE_SCHEMA, workspace, folders }, null, 2) + '\n'
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, body, 'utf8')
    await rename(tmp, file)
    cache.set(key(workspace), folders)
  }

  return { cache, readDoc, writeDoc }
}

// ---------------------------------------------------------------- grants

function createGrants(ctx) {
  /** sessionId -> Map(absolute folder -> disposer). */
  const bySession = new Map()
  /** sessionId -> live session, for re-syncing after a config change. */
  const sessions = new Map()
  const prunedAt = new Map()

  const release = (sessionId, folder) => {
    const owned = bySession.get(sessionId)
    if (owned === undefined) return
    const dispose = owned.get(folder)
    if (dispose === undefined) return
    owned.delete(folder)
    try {
      dispose()
    } catch (error) {
      log(ctx, 'warn', `releasing ${folder} failed: ${String(error?.message ?? error)}`)
    }
    if (owned.size === 0) bySession.delete(sessionId)
  }

  const releaseAll = (sessionId) => {
    const owned = bySession.get(sessionId)
    if (owned === undefined) return
    for (const folder of [...owned.keys()]) release(sessionId, folder)
  }

  const disposeAll = () => {
    for (const sessionId of [...bySession.keys()]) releaseAll(sessionId)
    sessions.clear()
  }

  const grant = (session, folder) => {
    try {
      const dispose = ctx.sandboxPolicy.registerWritableRoot(session, folder)
      let owned = bySession.get(session.id)
      if (owned === undefined) {
        owned = new Map()
        bySession.set(session.id, owned)
      }
      owned.set(folder, dispose)
      return true
    } catch (error) {
      log(ctx, 'warn', `registering ${folder} for ${session.id} failed: ${String(error?.message ?? error)}`)
      return false
    }
  }

  /** Bring one session's grants in line with the folders that are usable now. */
  const sync = async (session, folders) => {
    sessions.set(session.id, session)
    const usable = []
    for (const folder of folders) {
      const path = typeof folder === 'string' ? folder : folder?.path
      try {
        usable.push(await inspectFolder(path))
      } catch (error) {
        log(ctx, 'warn', `skipping ${String(path)}: ${String(error?.message ?? error)}`)
      }
    }
    const desired = new Set(usable)
    const owned = bySession.get(session.id)
    if (owned !== undefined) for (const folder of [...owned.keys()]) if (!desired.has(folder)) release(session.id, folder)
    for (const folder of usable) {
      const live = bySession.get(session.id)
      if (live !== undefined && live.has(folder)) continue
      grant(session, folder)
    }
  }

  /**
   * Drop grants whose folder vanished since the last check. A registration the
   * enforcing host cannot inspect makes every confined call fail, so this runs
   * before each model step rather than only when the list changes.
   */
  const prune = async (session) => {
    const owned = bySession.get(session.id)
    if (owned === undefined) return
    const now = Date.now()
    if (now - (prunedAt.get(session.id) ?? 0) < PRUNE_MIN_INTERVAL_MS) return
    prunedAt.set(session.id, now)
    for (const folder of [...owned.keys()]) {
      try {
        await inspectFolder(folder)
      } catch (error) {
        log(ctx, 'warn', `withdrawing ${folder}: ${String(error?.message ?? error)}`)
        release(session.id, folder)
      }
    }
  }

  return { sync, prune, releaseAll, disposeAll, sessions }
}

// ------------------------------------------------------------------- main

export function apply(ctx) {
  // The seam is a hard dependency: waiting for it is what makes a composition
  // that lacks it fall back to "plugin present, nothing granted" instead of a
  // half-mounted plugin that widens scope without the policy service.
  ctx.inject(['sandboxPolicy'], (scope) => {
    scope.effect(() => {
      const policy = scope.sandboxPolicy
      if (typeof policy?.registerWritableRoot !== 'function') {
        log(ctx, 'error', 'ctx.sandboxPolicy.registerWritableRoot is unavailable; no folder will be granted')
        return () => {}
      }
      return start(scope)
    })
  })
}

/** Register every contribution; returns the teardown owned by the caller's effect. */
function start(ctx) {
  const store = createStore(ctx)
  const grants = createGrants(ctx)

  /** The workspace's display title, when this directory is a registered workspace. */
  const workspaceTitle = (workspace) => {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || typeof registry.list !== 'function') return undefined
    const found = registry.list().find((entry) => key(entry.path) === workspace)
    return found === undefined ? undefined : found.title
  }

  const pickerKind = () => {
    const picker = ctx.get('directoryPicker')
    const capability = typeof picker?.capability === 'function' ? picker.capability() : undefined
    return capability?.kind ?? 'none'
  }

  /** Folders configured for a session's workspace, hydrated on first use. */
  const foldersFor = async (session) => {
    const cwd = session?.header?.cwd ?? ctx.get('workingDirectory')?.get(session)
    if (typeof cwd !== 'string' || cwd === '') return { workspace: undefined, folders: [] }
    const workspace = key(cwd)
    const cached = store.cache.get(workspace)
    if (cached !== undefined) return { workspace, folders: cached }
    try {
      const doc = await store.readDoc(workspace)
      store.cache.set(workspace, doc.folders)
      return { workspace, folders: doc.folders }
    } catch (error) {
      log(ctx, 'error', `reading ${workspace} failed: ${String(error?.message ?? error)}`)
      return { workspace, folders: [] }
    }
  }

  const syncSession = async (session) => {
    if (session === undefined || session === null) return
    const { folders } = await foldersFor(session)
    await grants.sync(session, folders)
  }

  // A grant is runtime-only, so every creation — including resume — re-registers.
  ctx.on('agent/created', async function (payload) {
    const session = payload?.agent?.session ?? payload?.session ?? (this && this.session) ?? undefined
    await syncSession(session)
  })

  // A waterfall step must hand the decision back: returning undefined here would
  // replace the step decision with undefined and break every model step.
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const session = payload?.agent?.session ?? payload?.session
      if (session !== undefined && session !== null) await grants.prune(session)
    } catch (error) {
      log(ctx, 'warn', `pruning failed: ${String(error?.message ?? error)}`)
    }
    return next()
  })

  // ------------------------------------------------------- model context
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() =>
      scope.systemPrompt.context({
        name: CONTEXT_NAME,
        order: CONTEXT_ORDER,
        text: (assembly) => {
          const session = assembly?.session
          const cwd = session?.header?.cwd
          if (typeof cwd !== 'string' || cwd === '') return ''
          const folders = store.cache.get(key(cwd))
          if (folders === undefined || folders.length === 0) return ''
          const rows = folders.map((folder) => `- ${folder.path}`)
          return [
            '# Linked folders',
            '',
            'These directories are attached to this workspace and carry the same read/write/command permissions as the workspace root under the current policy. Relative paths still resolve against the workspace root, so address them by absolute path.',
            '',
            ...rows,
          ].join('\n')
        },
      }),
    )
  })

  // ------------------------------------------------------------- routes
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() =>
      scope.webServer.register({
        kind: 'prefix',
        path: ROUTE,
        auth: 'required',
        handler: async (req, res) => {
          const send = (status, body) => {
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(body))
          }
          try {
            const url = new URL(req.url ?? ROUTE, 'http://127.0.0.1')
            if (req.method === 'GET') {
              const requested = url.searchParams.get('workspace')
              if (requested === null || !isAbsolute(requested)) return send(400, { error: 'workspace must be an absolute path' })
              // Key the record by the registry's canonical path so two spellings of
              // one workspace can never grow two stores.
              const registry = ctx.get('workspaceRegistry')
              const owned =
                registry !== undefined && typeof registry.resolveByPath === 'function'
                  ? await registry.resolveByPath(requested).catch(() => undefined)
                  : undefined
              const workspace = key(owned?.path ?? requested)
              const doc = await store.readDoc(workspace)
              const folders = []
              for (const folder of doc.folders) {
                let present = false
                try {
                  present = (await inspectFolder(folder.path)) === folder.path
                } catch {
                  present = false
                }
                folders.push({ path: folder.path, present })
              }
              store.cache.set(workspace, doc.folders)
              return send(200, {
                workspace,
                title: workspaceTitle(workspace),
                folders,
                max: MAX_FOLDERS,
                picker: pickerKind(),
              })
            }
            if (req.method === 'POST' && url.pathname.endsWith('/pick')) {
              // The host owns the OS dialog: the browser can never name a directory
              // it has not been shown, and no path is typed by hand.
              const picker = ctx.get('directoryPicker')
              const capability = typeof picker?.capability === 'function' ? picker.capability() : undefined
              if (capability === undefined || capability.kind !== 'native') {
                return send(400, { error: '这台机器没有可用的系统文件夹选择器，请手动填写路径', via: capability?.kind ?? 'none' })
              }
              const controller = new AbortController()
              const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000)
              try {
                const picked = await capability.pick(controller.signal)
                return send(200, { path: typeof picked === 'string' && picked.length > 0 ? picked : null })
              } finally {
                clearTimeout(timer)
              }
            }
            if (req.method === 'POST') {
              const chunks = []
              let size = 0
              for await (const chunk of req) {
                size += chunk.length
                if (size > 1_000_000) return send(413, { error: 'body too large' })
                chunks.push(chunk)
              }
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
              const requested = typeof body.workspace === 'string' ? body.workspace : null
              if (requested === null || !isAbsolute(requested)) return send(400, { error: 'workspace must be an absolute path' })
              const registry = ctx.get('workspaceRegistry')
              let workspace = requested
              if (registry !== undefined && typeof registry.resolveByPath === 'function') {
                const owned = await registry.resolveByPath(requested).catch(() => undefined)
                if (owned === undefined) return send(403, { error: 'only a registered workspace can carry attached folders' })
                workspace = owned.path
              }
              const wanted = Array.isArray(body.folders) ? body.folders : []
              if (wanted.length > MAX_FOLDERS) return send(400, { error: `at most ${MAX_FOLDERS} folders` })
              const canonical = []
              const seen = new Set()
              const workspaceKey = key(workspace)
              for (const item of wanted) {
                const path = typeof item === 'string' ? item : item?.path
                const resolved = await inspectFolder(path)
                if (seen.has(resolved) || resolved === workspaceKey) continue
                seen.add(resolved)
                canonical.push({ path: resolved })
              }
              await store.writeDoc(workspaceKey, canonical)
              for (const session of grants.sessions.values()) {
                const cwd = session?.header?.cwd
                if (typeof cwd === 'string' && key(cwd) === workspaceKey) await syncSession(session)
              }
              return send(200, { workspace: workspaceKey, folders: canonical, max: MAX_FOLDERS })
            }
            return send(405, { error: 'method not allowed' })
          } catch (error) {
            return send(400, { error: String(error?.message ?? error) })
          }
        },
      }),
    )
  })

  // ------------------------------------------------------------- hydrate
  ctx.inject(['workspaceRegistry'], (scope) => {
    scope.effect(() => {
      let cancelled = false
      const boot = async () => {
        try {
          for (const workspace of scope.workspaceRegistry.list()) {
            if (cancelled) return
            try {
              const doc = await store.readDoc(workspace.path)
              store.cache.set(key(workspace.path), doc.folders)
            } catch (error) {
              log(ctx, 'error', `reading ${workspace.path} failed: ${String(error?.message ?? error)}`)
            }
          }
        } catch (error) {
          log(ctx, 'error', `hydrating workspaces failed: ${String(error?.message ?? error)}`)
        }
      }
      void boot()
      return () => {
        cancelled = true
      }
    })
  })

  /**
   * Warm the JXA host macOS uses for the folder panel: the first spawn pays for
   * loading Cocoa, and doing it now makes the user's first click feel instant.
   */
  const prewarm = () => {
    if (process.platform !== 'darwin') return
    try {
      const child = spawn('osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); 0'], { stdio: 'ignore', detached: true })
      child.on('error', () => {})
      child.unref()
    } catch {
      // a missing osascript only costs the warm-up
    }
  }

  prewarm()
  log(ctx, 'info', `ready (schema ${STORE_SCHEMA}, max ${MAX_FOLDERS} folders per workspace)`)
  return () => grants.disposeAll()
}
