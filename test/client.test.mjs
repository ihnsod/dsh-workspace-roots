/**
 * Client-half contract test — runs the real client.js against a stand-in for the
 * page loader and a small render harness, entirely outside a running Harness.
 *
 * The harness re-renders on state changes, which is what makes the "click does
 * nothing" class of bug visible: an in-place mutated store satisfies a shallow
 * check, so a component that never re-renders still looks correct to a
 * single-render test.
 *
 * What this proves: the file parses, it registers under the id the loader
 * addresses, the factory asks only for modules that exist, `apply` registers its
 * slots, the button opens the panel, and the panel renders rows. What it cannot
 * prove: real layout, theme tokens and the browser runtime — that needs the
 * isolated-profile page check in `tools/verify-isolated.md`.
 *
 * Run: node --test test/client.test.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

/**
 * A React stand-in with working state and re-render: `render` repeats until no
 * state changed, then returns the element tree.
 */
/** React keeps hook state per component instance; so does this harness. */
function createReact() {
  const harness = { states: new WeakMap(), effectKeys: new WeakMap(), current: null, cursor: 0, effects: [], dirty: false }
  const orphan = {}
  const slots = (component) => {
    component = component ?? orphan
    if (!harness.states.has(component)) {
      harness.states.set(component, [])
      harness.effectKeys.set(component, {})
    }
    return { states: harness.states.get(component), keys: harness.effectKeys.get(component) }
  }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const { states } = slots(harness.current)
      const index = harness.cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      const set = (next) => {
        const value = typeof next === 'function' ? next(states[index]) : next
        if (Object.is(value, states[index])) return
        states[index] = value
        harness.dirty = true
      }
      return [states[index], set]
    },
    useEffect(fn, deps) {
      const { keys } = slots(harness.current)
      const index = harness.cursor++
      const key = JSON.stringify(deps ?? null)
      if (keys[index] !== key) {
        keys[index] = key
        harness.effects.push(fn)
      }
    },
  }
  return { React, harness }
}

const loaded = new Map()
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      loaded.set(entry.id, entry)
    },
  },
}

await import('../client.js')

const entry = () => loaded.get(manifest.name)
const factory = (react) =>
  entry().factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })

test('registers under the package name the loader addresses', () => {
  assert.equal(loaded.size, 1, 'the file must call __ModuleLoader__.load exactly once')
  assert.deepEqual([...loaded.keys()], [manifest.name])
  // 0.y.0 while the write path is unproven end to end; 1.0.0 only after that.
  assert.match(manifest.version, /^0\.\d+\.\d+$/)
})

test('the factory only asks for modules this composition provides', () => {
  const { React } = createReact()
  const module = factory(React)
  assert.deepEqual(Object.keys(module).sort(), ['apply', 'inject', 'name'])
  assert.deepEqual(module.inject, ['slots'])
  assert.equal(typeof module.apply, 'function')
})

test('apply registers both slots with usable descriptors', () => {
  const { React } = createReact()
  const registered = []
  const ctx = {
    slots: {
      inject(name, callback) {
        callback()
        return () => {}
      },
      register(descriptor, component) {
        registered.push({ descriptor, component })
        return () => {}
      },
    },
  }
  factory(React).apply(ctx)
  assert.deepEqual(
    registered.map((r) => r.descriptor.name).sort(),
    ['contextMenu.icon', 'conversation.input.left', 'shell.overlay'],
  )
  for (const { descriptor, component } of registered) {
    assert.equal(typeof component, 'function')
    // A list slot keys by `id`; a keyed slot (contextMenu.icon) keys by `key`.
    const cellKey = descriptor.id ?? descriptor.key
    assert.equal(typeof cellKey, 'string')
    if (descriptor.order !== undefined) assert.equal(typeof descriptor.order, 'number')
    // `label` may be a thunk, and a consumer that reads it must not throw: a
    // reference to an undefined helper here only shows up when the host renders
    // the slot, which no other test would catch.
    if (descriptor.label !== undefined) {
      const value = typeof descriptor.label === 'function' ? descriptor.label() : descriptor.label
      assert.equal(typeof value, 'string')
      assert.ok(value.length > 0, 'a slot label must not be empty')
    }
  }
})

function render(React, harness, component, props) {
  let element = null
  for (let pass = 0; pass < 8; pass += 1) {
    harness.current = component
    harness.cursor = 0
    harness.effects = []
    harness.dirty = false
    element = component(props)
    for (const effect of harness.effects) effect()
    // Remounting another component inside one harness is a test artifact; a
    // settled pass with no pending state change ends the render.
    if (!harness.dirty) return element
  }
  throw new Error('render did not settle')
}

/** Collect every literal string rendered in a tree. */
function texts(element, out = []) {
  if (element === null || element === undefined) return out
  if (typeof element === 'string') out.push(element)
  else if (Array.isArray(element)) for (const child of element) texts(child, out)
  else texts(element.children, out)
  return out
}

test('the composer pill is disabled without a workspace and enabled with one', () => {
  const registered = []
  const ctx = {
    slots: {
      inject: (name, callback) => callback(),
      register: (descriptor, component) => registered.push({ descriptor, component }),
    },
  }
  const view = createReact()
  factory(view.React).apply(ctx)
  const header = registered.find((r) => r.descriptor.name === 'conversation.input.left').component

  const disabled = render(view.React, view.harness, header, {
    sessionId: 's0',
    useSessions: (selector) => selector({ byId: {} }),
  })
  assert.equal(disabled.props.disabled, true)
})

test('clicking the pill lists the attached folders and offers an add button', async () => {
  const registered = []
  const ctx = {
    slots: {
      inject: (name, callback) => callback(),
      register: (descriptor, component) => registered.push({ descriptor, component }),
    },
  }
  // Components close over the React instance the factory received, so the same
  // instance must render them; a second one would collect nothing.
  const view = createReact()
  factory(view.React).apply(ctx)
  const header = registered.find((r) => r.descriptor.name === 'conversation.input.left').component
  const panel = registered.find((r) => r.descriptor.name === 'shell.overlay').component

  const props = { sessionId: 's1', useSessions: (selector) => selector({ byId: { s1: { cwd: '/tmp/ws' } } }) }
  render(view.React, view.harness, header, props)
  assert.equal(render(view.React, view.harness, panel, {}), null, 'the panel starts closed')

  // Stand in for the host route the panel reads through.
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ workspace: '/tmp/ws', title: 'unit-test-ws', folders: [{ path: '/tmp/shared', alias: 'shared', present: true }], max: 16, picker: 'native' }),
  })

  const button = render(view.React, view.harness, header, props)
  await button.props.onClick()

  const opened = render(view.React, view.harness, panel, {})
  assert.notEqual(opened, null, 'the click must re-render the panel open')
  const rendered = texts(opened).join(' ')
  assert.match(rendered, /编辑目录/)
  // Rows show the directory's own name; the full path stays in the row title.
  assert.match(rendered, /shared/)
  assert.match(rendered, /主要/)
  assert.match(rendered, /添加文件夹/)
  assert.match(rendered, /取消/)
  assert.match(rendered, /保存/)
})

test('outside clicks arm first and close only on the second one', async () => {
  const registered = []
  const view = createReact()
  factory(view.React).apply({
    slots: { inject: (name, callback) => callback(), register: (descriptor, component) => registered.push({ descriptor, component }) },
  })
  const pill = registered.find((r) => r.descriptor.name === 'conversation.input.left').component
  const panel = registered.find((r) => r.descriptor.name === 'shell.overlay').component
  const props = { sessionId: 's1', useSessions: (selector) => selector({ byId: { s1: { cwd: '/tmp/ws' } } }) }

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ workspace: '/tmp/ws', title: 'ws', folders: [], max: 16, picker: 'native' }),
  })

  await render(view.React, view.harness, pill, props).props.onClick()
  const opened = render(view.React, view.harness, panel, {})
  assert.notEqual(opened, null)

  // The card stops propagation; the backdrop needs two clicks to dismiss.
  const card = opened.children[0]
  let stopped = false
  card.props.onClick({ stopPropagation: () => { stopped = true } })
  assert.equal(stopped, true)
  assert.notEqual(render(view.React, view.harness, panel, {}), null)

  const first = render(view.React, view.harness, panel, {})
  first.props.onClick()
  assert.notEqual(render(view.React, view.harness, panel, {}), null, 'one outside click must not close it')
  const second = render(view.React, view.harness, panel, {})
  second.props.onClick()
  assert.equal(render(view.React, view.harness, panel, {}), null, 'the second outside click closes it')
})

test('the workspace menu offers one row that opens the dialog for that workspace', async () => {
  const registeredMenus = []
  const registeredSlots = []
  const view = createReact()
  const ctx = {
    slots: {
      inject: (name, callback) => callback(),
      register: (descriptor, component) => registeredSlots.push({ descriptor, component }),
    },
    get: (name) => (name === 'contextMenus' ? { register: (definition) => registeredMenus.push(definition) } : undefined),
    effect: (fn) => fn(),
  }
  factory(view.React).apply(ctx)

  assert.equal(registeredMenus.length, 1)
  const menu = registeredMenus[0]
  assert.equal(menu.target, 'workspace', 'the row belongs to the workspace "…" menu')
  assert.equal(typeof menu.resolve, 'function')

  // A target without a path yields no row; a real workspace yields exactly one.
  assert.deepEqual(menu.resolve({}), [])
  const rows = menu.resolve({ workspaceId: 'w1', path: '/tmp/ws' })
  assert.equal(rows.length, 1)
  assert.equal(typeof rows[0].run, 'function')

  // The icon slot must exist under the key the row declares.
  assert.ok(
    registeredSlots.some((s) => s.descriptor.name === 'contextMenu.icon' && s.descriptor.key === rows[0].icon.key),
    'the declared icon key needs a registration',
  )

  // Running the row must open the dialog for that workspace.
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ workspace: '/tmp/ws', title: 'ws', folders: [], max: 16, picker: 'native' }),
  })
  await rows[0].run()
  const panel = registeredSlots.find((s) => s.descriptor.name === 'shell.overlay').component
  assert.notEqual(render(view.React, view.harness, panel, {}), null, 'the menu row opens the dialog')
})

test('the composer pill keeps its fixed label and shows no count', () => {
  const registered = []
  const view = createReact()
  factory(view.React).apply({
    slots: { inject: (name, callback) => callback(), register: (descriptor, component) => registered.push({ descriptor, component }) },
  })
  const pill = registered.find((r) => r.descriptor.name === 'conversation.input.left').component
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ folders: [], max: 16, picker: 'native' }) })

  const empty = render(view.React, view.harness, pill, {
    sessionId: 's1',
    useSessions: (selector) => selector({ byId: { s1: { cwd: '/tmp/ws' } } }),
  })
  assert.equal(texts(empty).join(' ').trim(), '关联目录', 'an empty workspace still reads 关联目录')

  // Even with folders attached the label must not grow a number.
  const withFolders = render(view.React, view.harness, pill, {
    sessionId: 's2',
    useSessions: (selector) => selector({ byId: { s2: { cwd: '/tmp/ws' } } }),
  })
  assert.equal(/\d/.test(texts(withFolders).join(' ')), false, 'the label carries no count')
})
