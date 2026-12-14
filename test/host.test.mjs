/**
 * Host-half behaviour tests. The plugin's real seams are a handful of services,
 * so a fake Context with those is enough to exercise what actually gets granted;
 * the GUI and the OS sandbox are covered by the end-to-end checks instead.
 *
 * Run: node --test test/host.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const home = await mkdtemp(join(tmpdir(), 'pf-home-'))
process.env.DSH_HOME = home

const { apply } = await import('../index.js')

function fakeContext() {
  const granted = []
  const released = []
  const handlers = new Map()
  let route = null
  let contextText = null
  let teardown = null

  const services = {
    sandboxPolicy: {
      registerWritableRoot(session, directory) {
        granted.push({ session: session.id, directory })
        return () => released.push({ session: session.id, directory })
      },
    },
    webServer: {
      register(routeDefinition) {
        route = routeDefinition
        return () => {}
      },
    },
    workspaceRegistry: {
      list: () => [],
      // Default: every existing directory counts as a registered workspace.
      resolveByPath: async (path) => ({ path }),
    },
    directoryPicker: {
      capability: () => ({ kind: 'native', pick: async () => '/tmp/picked-by-dialog' }),
    },
    systemPrompt: {
      context(section) {
        contextText = section.text
        return () => {}
      },
    },
  }

  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: (name) => services[name],
    on(event, handler) {
      handlers.set(event, handler)
    },
    effect(fn) {
      teardown = fn()
    },
    inject(deps, callback) {
      const scope = { ...ctx, ...Object.fromEntries(deps.map((name) => [name, services[name]])) }
      callback(scope)
    },
  }

  return {
    ctx,
    services,
    granted,
    released,
    // Waterfall listeners receive `next`; the fake supplies one whose value the
  // test can inspect, which is how a missing next() call shows up as a failure.
  fire: (event, payload) => {
    const handler = handlers.get(event)
    if (handler === undefined) return undefined
    const next = () => Promise.resolve({ kind: 'enter', messages: [] })
    return handler(payload, next)
  },
    get route() {
      return route
    },
    get contextText() {
      return contextText
    },
    dispose: () => teardown?.(),
  }
}

const sessionFor = (cwd, id = 'session-1') => ({ id, header: { cwd } })

/** Minimal req/res pair for the registered HTTP handler. */
async function call(handler, method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const req = {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
  let status = 0
  let payload = ''
  const res = {
    writeHead(code) {
      status = code
    },
    end(text) {
      payload = text ?? ''
    },
  }
  await handler(req, res)
  return { status, body: payload === '' ? null : JSON.parse(payload) }
}

const folder = async (name) => {
  const dir = join(home, 'folders', name)
  await mkdir(dir, { recursive: true })
  // The host stores realpath()s, and on macOS /var is a symlink to /private/var.
  return realpath(dir)
}

const workspaceDir = async (name) => {
  const dir = join(home, name)
  await mkdir(dir, { recursive: true })
  return dir
}

test('grants every configured folder when a session is created', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-grant')
  const one = await folder('grant-one')
  const two = await folder('grant-two')

  const saved = await call(f.route.handler, 'POST', '/workspace-roots', {
    workspace,
    folders: [{ path: one }, { path: two }],
  })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))

  await f.fire('agent/created', { agent: { session: sessionFor(workspace) } })
  assert.deepEqual(
    f.granted.map((g) => g.directory).sort(),
    [one, two].sort(),
  )
})

test('a vanished folder is skipped, the surviving one is still granted', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-vanish')
  const alive = await folder('vanish-alive')
  // Save first, then delete: the write route refuses a path that is already gone,
  // so the record can only reach this state by the directory disappearing later.
  await call(f.route.handler, 'POST', '/workspace-roots', { workspace, folders: [{ path: alive }] })

  const storeDir = join(home, 'storages', 'workspace-roots')
  const gone = join(home, 'folders', 'vanish-gone')
  for (const name of await readdir(storeDir)) {
    const target = join(storeDir, name)
    const doc = JSON.parse(await readFile(target, 'utf8'))
    if (doc.workspace !== workspace) continue
    doc.folders.push({ path: gone, alias: 'gone' })
    await writeFile(target, JSON.stringify(doc), 'utf8')
  }

  await f.fire('agent/created', { agent: { session: sessionFor(workspace) } })
  assert.deepEqual(
    f.granted.map((g) => g.directory),
    [alive],
  )
})

test('rejects a relative path, and a workspace no registry owns', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-validate')

  const relative = await call(f.route.handler, 'POST', '/workspace-roots', {
    workspace,
    folders: [{ path: 'relative/path' }],
  })
  assert.equal(relative.status, 400)
  assert.match(String(relative.body.error), /absolute/)

  f.services.workspaceRegistry.resolveByPath = async () => undefined
  const folderPath = await folder('validate-one')
  const foreign = await call(f.route.handler, 'POST', '/workspace-roots', {
    workspace,
    folders: [{ path: folderPath }],
  })
  assert.equal(foreign.status, 403)
})

test('refuses to read a store written by a newer schema', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-schema')
  const folderPath = await folder('schema-one')
  await call(f.route.handler, 'POST', '/workspace-roots', { workspace, folders: [{ path: folderPath }] })

  const storeDir = join(home, 'storages', 'workspace-roots')
  let target
  for (const name of await readdir(storeDir)) {
    const candidate = join(storeDir, name)
    const doc = JSON.parse(await readFile(candidate, 'utf8'))
    if (doc.workspace === workspace) target = candidate
  }
  assert.ok(target, 'the saved workspace must own one store file')
  const doc = JSON.parse(await readFile(target, 'utf8'))
  // A store from the future must be refused, not reinterpreted and overwritten.
  doc.version = 99
  await writeFile(target, JSON.stringify(doc), 'utf8')

  const read = await call(f.route.handler, 'GET', `/workspace-roots?workspace=${encodeURIComponent(workspace)}`)
  assert.equal(read.status, 400)
  assert.match(String(read.body.error), /schema 99/)
})

test('stores the canonical path only and ignores extra fields', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-nostore')
  const folderPath = await folder('plain-store')

  const saved = await call(f.route.handler, 'POST', '/workspace-roots', {
    workspace,
    folders: [{ path: folderPath, alias: 'ignored' }],
  })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body.folders, [{ path: folderPath }])

  const read = await call(f.route.handler, 'GET', `/workspace-roots?workspace=${encodeURIComponent(workspace)}`)
  assert.equal(read.status, 200)
  assert.deepEqual(read.body.folders.map((x) => x.path), [folderPath])
  assert.equal('alias' in read.body.folders[0], false, 'there is no alias in the model or the store')
})

test('the model-facing context lists each attached path', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-context')
  const folderPath = await folder('shared-lib')
  await call(f.route.handler, 'POST', '/workspace-roots', { workspace, folders: [{ path: folderPath }] })

  const text = f.contextText({ session: sessionFor(workspace) })
  assert.match(text, /Linked folders/)
  assert.ok(text.includes(`- ${folderPath}`), 'each path is listed verbatim')
  assert.equal(/alias/i.test(text), false, 'the prompt must not mention aliases')
  // A session in an unrelated workspace must see nothing.
  assert.equal(f.contextText({ session: sessionFor(join(home, 'elsewhere')) }), '')
})

test('teardown releases every registration it made', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-teardown')
  const folderPath = await folder('teardown-one')
  await call(f.route.handler, 'POST', '/workspace-roots', { workspace, folders: [{ path: folderPath }] })
  await f.fire('agent/created', { agent: { session: sessionFor(workspace) } })
  assert.equal(f.granted.length, 1)

  f.dispose()
  assert.deepEqual(f.released, f.granted)
})

test('the pre-step waterfall keeps its decision', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const workspace = await workspaceDir('ws-prestep')
  const folderPath = await folder('prestep-one')
  await call(f.route.handler, 'POST', '/workspace-roots', { workspace, folders: [{ path: folderPath }] })
  await f.fire('agent/created', { agent: { session: sessionFor(workspace) } })

  // Returning without next() would hand undefined to the step gate.
  const decision = await f.fire('agent/pre-step', { agent: { session: sessionFor(workspace) }, messages: [], turn: 1, step: 1 })
  assert.equal(decision?.kind, 'enter')
})

test('the client module registers under the package name the loader addresses', async () => {
  // The loader keys a client module by the row id, which is the bare package
  // name; a short alias loads the file but never registers it and breaks the page.
  const { readFile: read } = await import('node:fs/promises')
  const manifest = JSON.parse(await read(new URL('../package.json', import.meta.url), 'utf8'))
  const client = await read(new URL('../client.js', import.meta.url), 'utf8')
  const registered = /__ModuleLoader__\.load\(\{[\s\S]*?id:\s*'([^']+)'/.exec(client)?.[1]
  assert.equal(registered, manifest.name)
})

test('the add button asks the host dialog and never takes a typed path', async () => {
  const f = fakeContext()
  apply(f.ctx)
  const picked = await call(f.route.handler, 'POST', '/workspace-roots/pick')
  assert.equal(picked.status, 200)
  assert.equal(picked.body.path, '/tmp/picked-by-dialog')

  // Without a native dialog the route must say so instead of inventing a path.
  f.services.directoryPicker.capability = () => ({ kind: 'browse', list: async () => ({}), createDirectory: async () => '' })
  const refused = await call(f.route.handler, 'POST', '/workspace-roots/pick')
  assert.equal(refused.status, 400)
  assert.match(String(refused.body.error), /选择器/)

  // The list route reports the capability so the client can decide what to show.
  const workspace = await workspaceDir('ws-picker')
  const list = await call(f.route.handler, 'GET', `/workspace-roots?workspace=${encodeURIComponent(workspace)}`)
  assert.equal(list.status, 200)
  assert.equal(list.body.picker, 'browse')
})
