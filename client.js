/**
 * workspace-roots — client half.
 *
 * A compact control in the composer tool row (where the workspace and permission
 * pills live). Clicking it lists the folders attached to the current workspace;
 * the row at the bottom adds one through the host's own OS folder dialog, so no
 * path is ever typed by hand.
 *
 * The list floats in `shell.overlay` rather than in the composer: the docked
 * composer clips overflow, so an anchored popover would be cut off.
 */
window.__ModuleLoader__.load({
  // The loader keys a client module by the id of the row that mounts it, and a
  // client row is addressed by the bare package name — not a short alias.
  id: 'dsh-workspace-roots',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'workspace-roots'
    const ROUTE = '/workspace-roots'

    // Replaced by the locale binding in `apply`; the fallback keeps every label
    // readable when the composition ships no locale service.
    let translate = (key) => ZH[key] ?? key

    const T = {
      border: 'var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
      surface: 'var(--dsw-alias-bg-layer-2, Canvas)',
      // This build exposes no `interactive-bg-hover`, and layer-1/2 resolve to the
      // composer's own white; a low-alpha ink tint is the only theme-aware hover.
      hover: 'var(--dsw-alias-border-l1, rgba(0, 0, 0, .04))',
      // The open state needs a surface that differs from the composer's own
      // white; `bg-overlay` is the one shipped token that does.
      activeBg: 'var(--dsw-alias-bg-overlay, rgba(0, 0, 0, .06))',
      ink: 'var(--dsw-alias-label-primary, CanvasText)',
      inkSoft: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary, CanvasText))',
      danger: 'var(--dsw-alias-state-error-primary, CanvasText)',
      accent: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, CanvasText))',
      onAccent: 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-2, Canvas))',
    }

    // ------------------------------------------------------------- store
    const listeners = new Set()
    // Immutable: React skips a render when setState receives the same reference.
    let state = {
      open: false,
      workspace: null,
      title: null,
      primary: null,
      folders: [],
      loading: false,
      busy: false,
      picking: false,
      error: null,
      max: 16,
      picker: 'none',
      // Bumped when the active language changes so open surfaces re-render;
      // the bound translate reads the live snapshot, only React needs telling.
      revision: 0,
    }

    const emit = () => {
      for (const listener of [...listeners]) listener()
    }
    const set = (patch) => {
      state = { ...state, ...patch }
      emit()
    }
    const subscribe = (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
    const get = () => state

    const asError = (error) => String(error?.message ?? error)

    const refresh = async (workspace) => {
      const response = await fetch(`${ROUTE}?workspace=${encodeURIComponent(workspace)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body?.error ?? `${response.status} ${response.statusText}`)
      return {
        title: typeof body.title === 'string' ? body.title : null,
        primary: typeof body.workspace === 'string' ? body.workspace : workspace,
        folders: Array.isArray(body.folders) ? body.folders : [],
        max: typeof body.max === 'number' ? body.max : 16,
        picker: typeof body.picker === 'string' ? body.picker : 'none',
      }
    }

    const openFor = async (workspace) => {
      set({ open: true, workspace, loading: true, error: null, folders: [] })
      try {
        const data = await refresh(workspace)
        set({
          loading: false,
          title: typeof data.title === 'string' ? data.title : null,
          primary: typeof data.primary === 'string' ? data.primary : workspace,
          folders: data.folders.map((f) => ({ path: f.path, present: f.present !== false })),
          max: data.max,
          picker: data.picker,
        })
      } catch (error) {
        set({ loading: false, error: asError(error) })
      }
    }

    const close = () => {
      set({ open: false, workspace: null, title: null, primary: null, folders: [], error: null })
    }


    /** Ask the host to open its OS folder dialog; resolves to the chosen path. */
    const pick = async () => {
      set({ picking: true, error: null })
      try {
        const response = await fetch(`${ROUTE}/pick`, { method: 'POST', credentials: 'same-origin' })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body?.error ?? `${response.status} ${response.statusText}`)
        set({ picking: false })
        return typeof body.path === 'string' ? body.path : null
      } catch (error) {
        set({ picking: false, error: asError(error) })
        return null
      }
    }

    const selectNothing = () => null

    // ------------------------------------------------------------ widgets
    function useSnapshot(selector) {
      const [value, setValue] = React.useState(() => selector(get()))
      React.useEffect(() => subscribe(() => setValue(selector(get()))), [])
      return value
    }

    // Matches the shipped menu icons: a 16-unit viewBox with a non-scaling
    // stroke, so it sits at the same optical size as 重命名 and 在 Finder 中显示.
    const folderGlyph = (options) =>
      h(
        'svg',
        {
          width: options?.size ?? 16,
          height: options?.size ?? 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { vectorEffect: 'non-scaling-stroke', d: 'M1.7 12.6V3.4a1.2 1.2 0 0 1 1.2-1.2h2.3c.3 0 .5.1.7.3l1.4 1.2c.2.2.4.3.7.3h4.1a1.2 1.2 0 0 1 1.2 1.2v1.3' }),
        h('path', { vectorEffect: 'non-scaling-stroke', d: 'M2.2 7.9h11.3c.6 0 1 .6.9 1.1l-.9 4a1.2 1.2 0 0 1-1.2 1H2.2a1.2 1.2 0 0 1-1.2-1.2V7.9z' }),
      )

    // A trailing chevron. The viewBox is cropped to the stroke's own bounds:
    // the arrow then fills its box instead of floating inside empty padding,
    // which is what makes a caret look detached from the text beside it.
    const chevronGlyph = (options) =>
      h(
        'svg',
        {
          width: options?.width ?? 6,
          height: options?.height ?? 10,
          viewBox: '5.2 2.9 6.1 10.2',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M6.6 4 10 8 6.6 12', vectorEffect: 'non-scaling-stroke' }),
      )

    // A gear for the workspace menu row, drawn on the same 16-unit grid as the
    // shipped menu icons: an outer ring with eight short teeth and a hub.
    const gearGlyph = (options) => {
      const size = options?.size ?? 16
      const teeth = []
      for (let index = 0; index < 8; index += 1) {
        // Offset so a tooth points straight up: a gear that starts at 3 o'clock
        // reads as a sun.
        const angle = (index * Math.PI) / 4 - Math.PI / 2
        const inner = 4.5
        const outer = 6.4
        teeth.push({
          x1: 8 + Math.cos(angle) * inner,
          y1: 8 + Math.sin(angle) * inner,
          x2: 8 + Math.cos(angle) * outer,
          y2: 8 + Math.sin(angle) * outer,
        })
      }
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('circle', { cx: 8, cy: 8, r: 4.5, vectorEffect: 'non-scaling-stroke' }),
        h('circle', { cx: 8, cy: 8, r: 1.7, vectorEffect: 'non-scaling-stroke' }),
        ...teeth.map((tooth, index) =>
          h('line', { key: index, x1: tooth.x1, y1: tooth.y1, x2: tooth.x2, y2: tooth.y2, vectorEffect: 'non-scaling-stroke' }),
        ),
      )
    }

    // The same folder artwork plus a plus sign, sharing the 16-unit viewBox and
    // non-scaling stroke so it lines up with the row icons above it.
    const addGlyph = () =>
      h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { vectorEffect: 'non-scaling-stroke', d: 'M1.7 12.6V3.4a1.2 1.2 0 0 1 1.2-1.2h2.3c.3 0 .5.1.7.3l1.4 1.2c.2.2.4.3.7.3h4.1a1.2 1.2 0 0 1 1.2 1.2v1.3' }),
        h('path', { vectorEffect: 'non-scaling-stroke', d: 'M2.2 7.9h11.3c.6 0 1 .6.9 1.1l-.9 4a1.2 1.2 0 0 1-1.2 1H2.2a1.2 1.2 0 0 1-1.2-1.2V7.9z' }),
        h('path', { vectorEffect: 'non-scaling-stroke', d: 'M8 9.9v3M6.5 11.4h3' }),
      )

    const pill = (props) => {
      // A border is always present so toggling it never shifts the row.
      const [hovered, setHovered] = React.useState(false)
      const background = props.active ? T.activeBg : hovered ? T.hover : 'transparent'
      return h(
        'button',
        {
          type: 'button',
          onClick: props.onClick,
          disabled: props.disabled,
          title: props.title,
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 26,
            padding: '0 7px',
            borderRadius: 8,
            border: `1px solid ${props.active ? T.border : 'transparent'}`,
            background,
            // The shipped pills beside this one use the secondary ink at 13px; the
            // primary ink at 12px read as heavier and darker than its neighbours.
            color: T.inkSoft,
            opacity: props.disabled ? 0.6 : 1,
            fontSize: 13,
            // 500 is the weight the pill beside it uses; 400 read as too thin
            // against the same ink.
            fontWeight: 500,
            lineHeight: 1,
            cursor: props.disabled ? 'default' : 'pointer',
            whiteSpace: 'nowrap',
          },
        },
        folderGlyph(),
        // Label and chevron travel together, so the caret keeps its own gap from the
        // text instead of inheriting the button's icon gap.
        h(
          'span',
          { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
          props.label,
          props.chevron === false
            ? null
            : h(
                'span',
                {
                  style: {
                    display: 'inline-flex',
                    color: 'currentColor',
                    // Right when closed, up when the panel is open.
                    transform: props.active ? 'rotate(-90deg)' : 'none',
                    transition: 'transform 150ms ease',
                  },
                },
                chevronGlyph(),
              ),
        ),
      )
    }

    /** The compact control in the composer tool row. */
    function FolderPill(props) {
      const sessionId = props.sessionId
      const useSessions = typeof props.useSessions === 'function' ? props.useSessions : selectNothing
      const workspace = useSessions((snapshot) => {
        const row = snapshot && snapshot.byId && sessionId !== undefined ? snapshot.byId[sessionId] : undefined
        return row && row.cwd ? row.cwd : null
      })
      // `revision` is part of the selected value so a language switch, which only
      // bumps it, still re-renders the label.
      const view = useSnapshot((s) => ({ open: s.open && s.workspace === workspace, revision: s.revision }))
      const open = view.open
      return pill({
        label: translate('pill.label'),
        title: workspace ? translate('pill.title') : translate('pill.noWorkspace'),
        disabled: !workspace,
        active: open,
        onClick: () => (open ? close() : openFor(workspace)),
      })
    }

    function Panel() {
      const snapshot = useSnapshot((s) => s)
      const [rows, setRowsState] = React.useState([])
      const [seeded, setSeeded] = React.useState(null)
      const [hover, setHover] = React.useState(null)
      const [outside, setOutside] = React.useState(0)
      // Typed-path fallback, used when the composition has no native dialog.
      const [draft, setDraft] = React.useState('')

      // Seed the editable rows when the open workspace or its list changes. The
      // dialog is read once on open, so in practice this fires once per open;
      // keying on the list as well is what lets a slow first read land. Closing
      // clears the signature, so reopening the same workspace reseeds instead of
      // restoring rows the user cancelled.
      const signature = `${snapshot.workspace ?? ''}|${snapshot.folders.map((f) => f.path).join('|')}`
      React.useEffect(() => {
        if (!snapshot.open) {
          if (seeded !== null) setSeeded(null)
          return
        }
        if (snapshot.workspace === null || signature === seeded) return
        setSeeded(signature)
        setRowsState(snapshot.folders.map((f) => ({ path: f.path, present: f.present !== false })))
      }, [snapshot.open, signature, seeded])

      React.useEffect(() => {
        if (!snapshot.open || typeof document === 'undefined') return
        const onKey = (event) => {
          if (event.key === 'Escape') close()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [snapshot.open])

      if (!snapshot.open) return null

      // Split on both separators: the host may hand back a Windows path even when
      // the browser runs on macOS (a remote composition).
      const nameOf = (path) => (path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? path

      const saveAll = async () => {
        set({ busy: true, error: null })
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ workspace: snapshot.workspace, folders: rows.map((r) => ({ path: r.path })) }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(body?.error ?? `${response.status}`)
          set({ busy: false, folders: Array.isArray(body.folders) ? body.folders : rows })
          close()
        } catch (error) {
          set({ busy: false, error: asError(error) })
        }
      }

      const append = (path) => {
        if (!path || path === snapshot.primary) return
        if (rows.some((row) => row.path === path)) return
        setRowsState([...rows, { path, present: true }])
      }

      const addOne = async () => {
        append(await pick())
      }

      // The host validates on save; this only checks that the value can be a path
      // at all, so a typo fails in the dialog instead of after the round trip.
      const addTyped = () => {
        const path = draft.trim().replace(/[\\/]+$/, '')
        if (path === '' || !/^([\\/]|[A-Za-z]:[\\/])/.test(path)) {
          set({ error: translate('dialog.pathInvalid') })
          return
        }
        set({ error: null })
        append(path)
        setDraft('')
      }

      const removeAt = (index) => setRowsState(rows.filter((_, i) => i !== index))

      const divider = `1px solid ${T.border}`

      const listRow = (key, body, options = {}) =>
        h(
          'div',
          {
            key,
            onMouseEnter: () => setHover(key),
            onMouseLeave: () => setHover(null),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              height: 56,
              padding: '0 16px',
              borderTop: options.first ? 'none' : divider,
              background: hover === key && options.interactive ? T.hover : 'transparent',
            },
          },
          body,
        )

      const primaryRow = listRow(
        'primary',
        [
          h('span', { key: 'icon', style: { color: T.inkSoft, display: 'inline-flex', flex: '0 0 auto' } }, folderGlyph()),
          h('span', { key: 'name', style: { flex: 1, minWidth: 0, fontSize: 13.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, nameOf(snapshot.primary)),
          h(
            'span',
            { key: 'badge', style: { flex: '0 0 auto', fontSize: 12, padding: '3px 9px', borderRadius: 8, border: `1px solid ${T.border}`, color: T.inkSoft } },
            translate('dialog.primary'),
          ),
        ],
        { first: true },
      )

      const row = (item, index) =>
        listRow(
          `${item.path}-${index}`,
          [
            h('span', { key: 'icon', style: { color: T.inkSoft, display: 'inline-flex', flex: '0 0 auto' } }, folderGlyph()),
            h('span', {
              key: 'name',
              title: item.path,
              style: { flex: 1, minWidth: 0, fontSize: 13.5, color: item.present === false ? T.danger : T.ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
            }, item.present === false ? `${nameOf(item.path)}${translate('dialog.missing')}` : nameOf(item.path)),
            h(
              'button',
              { key: 'x', type: 'button', title: translate('dialog.remove'), onClick: () => removeAt(index), style: { flex: '0 0 auto', width: 26, height: 26, borderRadius: 7, border: 'none', background: 'transparent', color: T.inkSoft, cursor: 'pointer', fontSize: 16, lineHeight: 1 } },
              '×',
            ),
          ],
          { interactive: true },
        )

      const full = rows.length >= snapshot.max
      const rowStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        height: 56,
        padding: '0 16px',
        border: 'none',
        background: hover === 'add' ? T.hover : 'transparent',
        color: T.ink,
        fontSize: 13.5,
        textAlign: 'left',
      }

      // With a native dialog the row is one button. Without one — a remote or
      // browser composition — it becomes an input, because a plugin cannot invent
      // an OS dialog and a dead button would be worse than a typed path.
      const addRow =
        snapshot.picker === 'native'
          ? h(
              'div',
              { key: 'add', style: { borderTop: divider } },
              h(
                'button',
                {
                  type: 'button',
                  onClick: addOne,
                  disabled: full || snapshot.busy || snapshot.picking,
                  onMouseEnter: () => setHover('add'),
                  onMouseLeave: () => setHover(null),
                  style: { ...rowStyle, cursor: snapshot.picking ? 'default' : 'pointer' },
                },
                h('span', { style: { color: T.inkSoft, display: 'inline-flex' } }, addGlyph()),
                snapshot.picking ? translate('dialog.picking') : translate('dialog.add'),
              ),
            )
          : h(
              'div',
              { key: 'add', style: { borderTop: divider } },
              h(
                'div',
                { style: { ...rowStyle, gap: 8 } },
                h('span', { style: { color: T.inkSoft, display: 'inline-flex', flex: '0 0 auto' } }, addGlyph()),
                h('input', {
                  type: 'text',
                  value: draft,
                  placeholder: translate('dialog.pathPlaceholder'),
                  disabled: full,
                  onChange: (event) => setDraft(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') addTyped()
                  },
                  style: {
                    flex: 1,
                    minWidth: 0,
                    height: 32,
                    padding: '0 10px',
                    borderRadius: 8,
                    border: `1px solid ${T.border}`,
                    background: T.surface,
                    color: T.ink,
                    fontSize: 13,
                    fontFamily: 'inherit',
                  },
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: addTyped,
                    disabled: full || draft.trim() === '',
                    style: {
                      flex: '0 0 auto',
                      height: 32,
                      padding: '0 12px',
                      borderRadius: 8,
                      border: `1px solid ${T.border}`,
                      background: 'transparent',
                      color: T.ink,
                      fontSize: 13,
                      cursor: full || draft.trim() === '' ? 'default' : 'pointer',
                    },
                  },
                  translate('dialog.addShort'),
                ),
              ),
            )

      const card = h(
        'div',
        {
          onClick: (event) => {
            event.stopPropagation()
            setOutside(0)
          },
          style: {
            width: 'min(660px, 92vw)',
            maxHeight: '84vh',
            display: 'flex',
            flexDirection: 'column',
            background: T.surface,
            color: T.ink,
            borderRadius: 16,
            border: `1px solid ${T.border}`,
            boxShadow: 'var(--dsw-elevation-prominent, 0 24px 60px rgba(0,0,0,.44))',
            padding: 22,
            overflow: 'hidden',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 } },
          h('span', { style: { fontSize: 18, fontWeight: 600 } }, translate('dialog.title')),
          h(
            'button',
            { type: 'button', title: translate('dialog.close'), onClick: close, style: { width: 28, height: 28, borderRadius: 8, border: 'none', background: 'transparent', color: T.inkSoft, cursor: 'pointer', fontSize: 17 } },
            '×',
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, height: 56, padding: '0 16px', borderRadius: 10, border: `1px solid ${T.border}` } },
          h('span', { style: { color: T.inkSoft, display: 'inline-flex' } }, folderGlyph()),
          h('span', { style: { fontSize: 13.5 } }, nameOf(snapshot.primary) || (snapshot.title ?? '工作区')),
        ),
        h('div', { style: { fontSize: 13.5, fontWeight: 600, margin: '18px 0 8px' } }, translate('dialog.section')),
        h(
          'div',
          {
            style: {
              border: `1px solid ${T.border}`,
              borderRadius: 10,
              // Shrinks with the viewport and scrolls inside; `minHeight: 0` is
              // what lets a flex child shrink below its content.
              flex: '1 1 auto',
              minHeight: 0,
              overflowY: 'auto',
              overflowX: 'hidden',
            },
          },
          snapshot.loading ? h('div', { style: { padding: 16, fontSize: 12.5, color: T.inkSoft } }, translate('dialog.loading')) : [primaryRow, ...rows.map(row), addRow],
        ),
        snapshot.error ? h('div', { style: { marginTop: 10, fontSize: 12.5, color: T.danger } }, snapshot.error) : null,
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 } },
          h(
            'button',
            { type: 'button', onClick: close, style: { height: 36, padding: '0 16px', borderRadius: 9, border: `1px solid ${T.border}`, background: 'transparent', color: T.ink, fontSize: 13, cursor: 'pointer' } },
            translate('dialog.cancel'),
          ),
          h(
            'button',
            { type: 'button', onClick: saveAll, disabled: snapshot.busy, style: { height: 36, padding: '0 18px', borderRadius: 9, border: 'none', background: T.accent, color: T.onAccent, fontSize: 13, fontWeight: 600, cursor: snapshot.busy ? 'default' : 'pointer' } },
            snapshot.busy ? translate('dialog.saving') : translate('dialog.save'),
          ),
        ),
      )

      return h(
        'div',
        {
          onClick: () => {
            if (outside + 1 >= 2) close()
            else setOutside(outside + 1)
          },
          style: { position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '8vh 16px' },
        },
        card,
      )
    }

    // -------------------------------------------------------------- i18n
    const EN = {
      'panel.title': 'Workspace roots',
      'pill.label': 'Workspace roots',
      'pill.title': 'Edit workspace roots (same read/write as the workspace)',
      'pill.noWorkspace': 'Select a workspace first',
      'menu.edit': 'Edit',
      'dialog.title': 'Edit roots',
      'dialog.section': 'Source folders',
      'dialog.primary': 'Primary',
      'dialog.add': 'Add folder',
      'dialog.picking': 'Opening the folder chooser…',
      'dialog.cancel': 'Cancel',
      'dialog.save': 'Save',
      'dialog.saving': 'Saving…',
      'dialog.loading': 'Reading…',
      'dialog.missing': ' (missing)',
      'dialog.remove': 'Remove',
      'dialog.close': 'Close',
      'dialog.pathPlaceholder': 'Absolute path, e.g. /Users/you/project',
      'dialog.pathInvalid': 'Enter an absolute path.',
      'dialog.addShort': 'Add',
    }

    /** Chinese copy: the fallback when no locale service is composed, and the zh dictionary. */
    const ZH = {
      'panel.title': '关联目录',
      'pill.label': '关联目录',
      'pill.title': '编辑关联目录（与工作区同权限，读写皆可）',
      'pill.noWorkspace': '请先选择工作区',
      'menu.edit': '编辑',
      'dialog.title': '编辑目录',
      'dialog.section': '源文件夹',
      'dialog.primary': '主要',
      'dialog.add': '添加文件夹',
      'dialog.picking': '正在打开选择框…',
      'dialog.cancel': '取消',
      'dialog.save': '保存',
      'dialog.saving': '保存中…',
      'dialog.loading': '读取中…',
      'dialog.missing': '（不存在）',
      'dialog.remove': '移除',
      'dialog.close': '关闭',
      'dialog.pathPlaceholder': '绝对路径，例如 /Users/you/project',
      'dialog.pathInvalid': '请填写绝对路径。',
      'dialog.addShort': '添加',
    }

    // -------------------------------------------------------------- apply
    function apply(ctx) {
      // Register both dictionaries under this plugin's namespace and translate
      // through the live locale, so the panel follows a language switch. A
      // composition without the service keeps the built-in Chinese copy.
      const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
      if (locale !== undefined && typeof locale.register === 'function' && typeof locale.bind === 'function') {
        let unsubscribe = null
        const bind = () => {
          const disposers = []
          try {
            disposers.push(locale.register(NS, 'en', EN))
            disposers.push(locale.register(NS, 'zh', ZH))
            translate = locale.bind(NS)
            if (typeof locale.subscribe === 'function') {
              const stop = locale.subscribe(() => set({ revision: get().revision + 1 }))
              if (typeof stop === 'function') unsubscribe = stop
            }
          } catch (error) {
            // A second registration of the same (ns, locale) throws; the built-in
            // copy stays the source of truth rather than failing the plugin.
            translate = (key) => ZH[key] ?? key
          }
          return () => {
            if (unsubscribe !== null) {
              unsubscribe()
              unsubscribe = null
            }
            for (const dispose of disposers) {
              try {
                dispose()
              } catch {
                // an already-disposed registration is not an error
              }
            }
          }
        }
        if (typeof ctx.effect === 'function') ctx.effect(() => bind())
        else bind()
      }

      // A row in the workspace "…" menu, beside rename and delete.
      const menus = typeof ctx.get === 'function' ? ctx.get('contextMenus') : undefined
      const menu = menus ?? ctx.contextMenus
      if (menu !== undefined && typeof menu.register === 'function') {
        ctx.effect?.(() =>
          menu.register({
            id: 'workspace.workspace-roots',
            target: 'workspace',
            order: 150,
            resolve: (target) => {
              const path = typeof target?.path === 'string' && target.path !== '' ? target.path : undefined
              if (path === undefined) return []
              return [
                {
                  id: 'workspace-roots',
                  label: translate('menu.edit'),
                  icon: { key: 'workspace.workspaceRoots' },
                  run: () => {
                    void openFor(path)
                  },
                },
              ]
            },
          }),
        )
      }

      // `label` is re-read on every projection, so a thunk follows the locale.
      const label = () => translate('panel.title')

      ctx.slots.inject('conversation.input.left', function () {
        return ctx.slots.register({ name: 'conversation.input.left', id: NS, order: 40, label }, FolderPill)
      })

      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register({ name: 'shell.overlay', id: NS, order: 205, label }, Panel)
      })

      // The workspace menu row declares this icon key; without a registration the
      // row would render without a glyph.
      ctx.slots.inject('contextMenu.icon', function () {
        return ctx.slots.register({ name: 'contextMenu.icon', key: 'workspace.workspaceRoots' }, function () {
          return gearGlyph()
        })
      })
    }

    return { name: NS, inject: ['slots'], apply }
  },
})
