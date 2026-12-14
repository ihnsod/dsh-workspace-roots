/**
 * workspace-roots — host half.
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
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

const ROUTE = '/workspace-roots'
const STORE_SCHEMA = 1
const MAX_FOLDERS = 16
const CONTEXT_NAME = 'workspace-roots'
const CONTEXT_ORDER = 940
const PRUNE_MIN_INTERVAL_MS = 2000

/** A request the caller can fix, as opposed to a failure on our side. */
class BadRequest extends Error {}

const log = (ctx, level, message) => {
  const fn = ctx.logger?.[level]
  if (typeof fn === 'function') fn.call(ctx.logger, `workspace-roots: ${message}`)
}

const storages = () => join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'storages')
const storeFile = (workspace, directory = 'workspace-roots') =>
  join(storages(), directory, `${createHash('sha256').update(workspace).digest('hex').slice(0, 32)}.json`)

/**
 * Canonical comparison key: no trailing separator. Only the platform's own
 * separator is stripped — on POSIX a trailing `\` belongs to the file name, and
 * collapsing it would name a different directory (`dir` instead of `dir\`).
 */
const key = (path) => {
  if (path.length <= 1) return path
  const trimmed = process.platform === 'win32' ? path.replace(/[\\/]+$/, '') : path.replace(/\/+$/, '')
  if (trimmed === '') return path.charAt(0)
  // A Windows drive root keeps its separator: `C:` is a relative path, `C:\` is not.
  return process.platform === 'win32' && /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed
}

/**
 * Resolve one requested folder into a grantable absolute directory, or throw.
 * The enforcing host refuses a missing or non-directory extra root on every
 * confined call, so validation happens here: one bad entry must fail the save
 * request, not every call the session makes afterwards.
 */
async function inspectFolder(rawPath) {
  // No trimming: a leading or trailing space is a legal POSIX file name.
  if (typeof rawPath !== 'string' || rawPath === '') throw new BadRequest('a folder path is required')
  if (!isAbsolute(rawPath)) throw new BadRequest(`folder must be an absolute path: ${rawPath}`)
  let resolved
  try {
    resolved = await realpath(key(rawPath))
  } catch (error) {
    // A permissions or component failure is not the same as a missing folder, and
    // the user fixes it differently.
    if (error?.code === 'ENOENT') throw new BadRequest(`folder does not exist: ${rawPath}`)
    throw new BadRequest(`folder is not readable (${String(error?.code ?? error)}): ${rawPath}`)
  }
  const info = await stat(resolved)
  if (!info.isDirectory()) throw new BadRequest(`not a folder: ${resolved}`)
  // A symlink resolves to its target, which is what gets registered: the grant
  // and the store then name the same directory the filesystem will enforce.
  return key(resolved)
}

/**
 * Directory whose whole subtree must never become writable through this plugin.
 * The filesystem root and the home directory hand out `~/.ssh`, `~/.aws` and
 * every other credential on the machine; the harness home additionally holds
 * every profile, plugin and store, so granting it lets the agent rewrite the
 * harness itself. A workspace that *is* one of them still works through its own
 * root — this only refuses to widen to it.
 */
function assertGrantable(resolved) {
  const home = (() => {
    try {
      return realpathSync(homedir())
    } catch {
      return homedir()
    }
  })()
  const dshHome = (() => {
    try {
      return realpathSync(process.env.DSH_HOME || join(homedir(), '.dsh'))
    } catch {
      return key(process.env.DSH_HOME || join(homedir(), '.dsh'))
    }
  })()
  const root = resolved === '/' || /^[A-Za-z]:\\$/.test(resolved)
  if (root) throw new BadRequest(`refusing to grant the filesystem root: ${resolved}`)
  if (resolved === key(home)) throw new BadRequest(`refusing to grant the whole home directory: ${resolved}`)
  if (resolved === key(dshHome)) throw new BadRequest(`refusing to grant the harness home: ${resolved}`)
}

// ------------------------------------------------------------------ store

function createStore(ctx) {
  /** workspace key -> folders, hydrated at boot and kept in step with writes. */
  const cache = new Map()

  /**
   * Refuse to overwrite a store whose schema this build does not write.
   * `readDoc` already refuses to *read* one; without this the next save would
   * replace it with an empty list and destroy exactly the data it protected.
   */
  const assertWritable = async (file, workspace) => {
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    let version
    try {
      version = JSON.parse(raw)?.version
    } catch {
      // Unparsable content is not a version we can preserve; refuse rather than
      // delete someone's file on the strength of a guess.
      throw new Error(`store for ${workspace} is not valid JSON; refusing to overwrite it`)
    }
    if (version !== STORE_SCHEMA) {
      throw new Error(
        `store for ${workspace} has schema ${String(version)} but this build writes schema ${STORE_SCHEMA}; ` +
          'refusing to overwrite it — install the matching plugin version instead',
      )
    }
  }

  const readDoc = async (workspace) => {
    let raw
    try {
      raw = await readFile(storeFile(workspace), 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      // The bundle was called linked-folders in 0.0.x; a workspace attached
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
    await mkdir(dirname(file), { recursive: true })
    // A store from a newer build must not be replaced by an older one: the whole
    // point of the schema field is that a downgrade cannot reinterpret — or
    // silently erase — data it does not understand.
    await assertWritable(file, workspace)
    const body = JSON.stringify({ version: STORE_SCHEMA, workspace, folders }, null, 2) + '\n'
    // A unique temp name: two concurrent saves of one workspace in this process
    // would otherwise write the same temp file and lose one of them.
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`
    try {
      await writeFile(tmp, body, 'utf8')
      await rename(tmp, file)
    } catch (error) {
      // A failed rename must not leave the temp file behind.
      await rm(tmp, { force: true }).catch(() => {})
      throw error
    }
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

  /** Forget a session that left the registry; its grants go with it. */
  const forget = (sessionId) => {
    releaseAll(sessionId)
    sessions.delete(sessionId)
    prunedAt.delete(sessionId)
  }

  /** Set by teardown: an in-flight sync must not register after every handle is gone. */
  let disposed = false

  const disposeAll = () => {
    disposed = true
    for (const sessionId of [...bySession.keys()]) releaseAll(sessionId)
    sessions.clear()
    prunedAt.clear()
  }

  /** The folders currently granted to one session, in registration order. */
  const grantedFor = (sessionId) => {
    const owned = bySession.get(sessionId)
    return owned === undefined ? [] : [...owned.keys()]
  }

  const grant = (session, folder) => {
    if (disposed) return false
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
    if (disposed) return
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

  return { sync, prune, releaseAll, forget, disposeAll, grantedFor, sessions }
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
  /**
   * Compare two directories the way their owners spell them. `realpath` returns
   * `/private/var/...` on macOS while a workspace may be recorded as `/var/...`,
   * and Windows mixes separators and drive-letter case, so both sides are
   * resolved before they are compared.
   */
  const samePath = async (a, b) => {
    if (key(a) === key(b)) return true
    try {
      return key(await realpath(a)) === key(await realpath(b))
    } catch {
      return false
    }
  }

  const store = createStore(ctx)
  const grants = createGrants(ctx)

  /**
   * The key a workspace is stored under. It must be the same spelling whether it
   * comes from a live session's `cwd` or from a request, or one workspace would
   * read two different store files and its folders would look lost.
   */
  const workspaceKeyFor = async (path) => {
    const registry = ctx.get('workspaceRegistry')
    if (registry !== undefined && typeof registry.resolveByPath === 'function') {
      const owned = await registry.resolveByPath(path)
      if (owned?.path !== undefined) return key(owned.path)
    }
    try {
      return key(await realpath(path))
    } catch {
      return key(path)
    }
  }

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
    let workspace
    try {
      workspace = await workspaceKeyFor(cwd)
    } catch (error) {
      // The registry is the authority on what a workspace is; if it cannot answer,
      // the session gets no extra roots rather than a guess at one.
      log(ctx, 'error', `resolving ${cwd} failed: ${String(error?.message ?? error)}`)
      return { workspace: undefined, folders: [] }
    }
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
    const session = payload?.agent?.session ?? payload?.session ?? undefined
    await syncSession(session)
  })

  // A session that left the registry must not keep a live entry here: these
  // disposers are ours alone, so dropping the record without releasing would
  // lose the only handle that can withdraw the grant.
  ctx.on('agent/disposed', function (payload) {
    const session = payload?.agent?.session ?? payload?.session ?? undefined
    if (session?.id !== undefined) grants.forget(session.id)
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
    scope.effect(() => {
      if (typeof scope.systemPrompt?.context !== 'function') {
        // A renamed seam must say so: silently dropping the section would leave
        // the model unaware of directories the tools can still reach.
        log(ctx, 'error', 'systemPrompt.context is unavailable; the model will not be told about attached folders')
        return () => {}
      }
      return scope.systemPrompt.context({
        name: CONTEXT_NAME,
        order: CONTEXT_ORDER,
        text: (assembly) => {
          const session = assembly?.session
          const cwd = session?.header?.cwd
          if (typeof cwd !== 'string' || cwd === '') return ''
          // Advertise what this session was actually granted, not what the store
          // remembers: a directory pruned because it vanished must not stay in
          // the prompt, where the model would keep trusting an ungranted path.
          const folders = session?.id === undefined ? [] : grants.grantedFor(session.id)
          if (folders.length === 0) return ''
          const rows = folders.map((folder) => `- ${folder}`)
          return [
            '# Linked folders',
            '',
            'These directories are attached to this workspace and carry the same read/write/command permissions as the workspace root under the current policy. Relative paths still resolve against the workspace root, so address them by absolute path.',
            '',
            ...rows,
          ].join('\n')
        },
      })
    })
  })

  // ------------------------------------------------------------- routes
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => {
      if (typeof scope.webServer?.register !== 'function') {
        log(ctx, 'error', 'webServer.register is unavailable; the dialog cannot load or save folders')
        return () => {}
      }
      return scope.webServer.register({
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
              if (requested === null || !isAbsolute(requested)) throw new BadRequest('workspace must be an absolute path')
              // Key the record by the registry's canonical path so two spellings of
              // one workspace can never grow two stores. A registry failure reaches
              // the catch below as a 500 instead of quietly reading another file.
              const workspace = await workspaceKeyFor(requested)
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
                // Not the caller's mistake: this composition has no native dialog.
                // The client hides the button in that case and accepts a typed path.
                return send(409, { error: 'this composition has no native folder chooser', via: capability?.kind ?? 'none' })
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
              let body
              try {
                body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
              } catch {
                throw new BadRequest('body must be JSON')
              }
              // `null`, an array or a scalar parses fine but has no fields: that is
              // a malformed request, not "no folders".
              if (body === null || typeof body !== 'object' || Array.isArray(body)) {
                throw new BadRequest('body must be a JSON object')
              }
              const requested = typeof body.workspace === 'string' ? body.workspace : null
              if (requested === null || !isAbsolute(requested)) throw new BadRequest('workspace must be an absolute path')
              const registry = ctx.get('workspaceRegistry')
              let workspace = requested
              if (registry !== undefined && typeof registry.resolveByPath === 'function') {
                const owned = await registry.resolveByPath(requested)
                if (owned === undefined) return send(403, { error: 'only a registered workspace can carry attached folders' })
                workspace = owned.path
              }
              // A missing list means "no change is expressed here"; a list of the
              // wrong type must fail loudly instead of silently clearing everything.
              if (!Array.isArray(body.folders)) throw new BadRequest('folders must be an array')
              const canonical = []
              const seen = new Set()
              const workspaceKey = key(workspace)
              for (const item of body.folders) {
                const path = typeof item === 'string' ? item : item?.path
                const resolved = await inspectFolder(path)
                // The workspace root is already writable, so attaching it is a no-op.
                if (seen.has(resolved) || resolved === workspaceKey) continue
                assertGrantable(resolved)
                seen.add(resolved)
                canonical.push({ path: resolved })
              }
              // Checked after de-duplication: 17 copies of one folder is one folder.
              if (canonical.length > MAX_FOLDERS) throw new BadRequest(`at most ${MAX_FOLDERS} folders`)
              await store.writeDoc(workspaceKey, canonical)
              for (const session of grants.sessions.values()) {
                const cwd = session?.header?.cwd
                if (typeof cwd === 'string' && (await samePath(cwd, workspaceKey))) await syncSession(session)
              }
              return send(200, { workspace: workspaceKey, folders: canonical, max: MAX_FOLDERS })
            }
            return send(405, { error: 'method not allowed' })
          } catch (error) {
            // 4xx means the caller can fix it; anything else is our failure and
            // must not be reported as if the request were malformed.
            const status = error instanceof BadRequest ? 400 : 500
            if (status === 500) log(ctx, 'error', `route failed: ${String(error?.stack ?? error)}`)
            return send(status, { error: String(error?.message ?? error) })
          }
        },
      })
    })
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
