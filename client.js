/**
 * project-folders — client half.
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

    const T = {
      border: 'var(--dsw-alias-border-l3, var(--dsw-alias-border-l2))',
      surface: 'var(--dsw-alias-bg-layer-2, Canvas)',
      subtle: 'var(--dsw-alias-bg-layer-1, Canvas)',
      // This build exposes no `interactive-bg-hover`, and layer-1/2 resolve to the
      // composer's own white; a low-alpha ink tint is the only theme-aware hover.
      hover: 'var(--dsw-alias-border-l1, rgba(0, 0, 0, .04))',
      ink: 'var(--dsw-alias-label-primary, CanvasText)',
      inkSoft: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary, CanvasText))',
      danger: 'var(--dsw-alias-state-error-primary, CanvasText)',
      accent: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, CanvasText))',
      onAccent: 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-2, Canvas))',
      mask: 'var(--dsw-alias-bg-mask-1, rgba(0,0,0,.35))',
    }

    // ------------------------------------------------------------- store
    const listeners = new Set()
    // Immutable: React skips a render when setState receives the same reference.
    let state = {
      open: false,
      workspace: null,
      title: null,
      folders: [],
      loading: false,
      busy: false,
      picking: false,
      error: null,
      max: 16,
      picker: 'none',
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
          folders: data.folders.map((f) => ({ path: f.path, alias: f.alias ?? '', present: f.present !== false })),
          max: data.max,
          picker: data.picker,
        })
      } catch (error) {
        set({ loading: false, error: asError(error) })
      }
    }

    const close = () =>
      set({ open: false, workspace: null, title: null, folders: [], error: null })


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

    const save = async (workspace, folders) => {
      set({ busy: true, error: null })
      try {
        const response = await fetch(ROUTE, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workspace, folders: folders.map((f) => ({ path: f.path, alias: f.alias })) }),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body?.error ?? `${response.status} ${response.statusText}`)
        set({ busy: false, open: false, workspace: null, folders: [] })
      } catch (error) {
        set({ busy: false, error: asError(error) })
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
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { vectorEffect: 'non-scaling-stroke', d: 'M1.7 12.6V3.4a1.2 1.2 0 0 1 1.2-1.2h2.3c.3 0 .5.1.7.3l1.4 1.2c.2.2.4.3.7.3h4.1a1.2 1.2 0 0 1 1.2 1.2v1.3' }),
        h('path', { vectorEffect: 'non-scaling-stroke', d: 'M2.2 7.9h11.3c.6 0 1 .6.9 1.1l-.9 4a1.2 1.2 0 0 1-1.2 1H2.2a1.2 1.2 0 0 1-1.2-1.2V7.9z' }),
      )

    // A gear for the workspace menu row, drawn on the same 16-unit grid as the
    // shipped menu icons: an outer ring with eight short teeth and a hub.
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
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M6.6 4 10 8 6.6 12', vectorEffect: 'non-scaling-stroke' }),
      )

    const gearGlyph = (options) => {
      const size = options?.size ?? 16
      const teeth = []
      for (let index = 0; index < 8; index += 1) {
        const angle = (index * Math.PI) / 4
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

    const addGlyph = () =>
      h(
        'svg',
        { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2h7A1.5 1.5 0 0 1 19 9.5v7A1.5 1.5 0 0 1 17.5 18h-13A1.5 1.5 0 0 1 3 16.5z' }),
        h('path', { d: 'M12 11v5M9.5 13.5h5' }),
      )

    const pill = (props) => {
      // A border is always present so toggling it never shifts the row.
      const [hovered, setHovered] = React.useState(false)
      const background = props.active || hovered ? T.hover : 'transparent'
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
            color: props.disabled ? T.inkSoft : T.ink,
            fontSize: 12,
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
                    opacity: 0.75,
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
      const open = useSnapshot((s) => s.open && s.workspace === workspace)
      return pill({
        label: '关联目录',
        title: workspace ? '编辑关联目录（与工作区同权限，读写皆可）' : '请先选择工作区',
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

      const signature = `${snapshot.workspace ?? ''}|${snapshot.folders.map((f) => f.path).join('|')}`
      React.useEffect(() => {
        if (!snapshot.open || snapshot.workspace === null || signature === seeded) return
        setSeeded(signature)
        setRowsState(snapshot.folders.map((f) => ({ path: f.path, present: f.present !== false })))
      }, [snapshot.open, signature])

      React.useEffect(() => {
        if (!snapshot.open || typeof document === 'undefined') return
        const onKey = (event) => {
          if (event.key === 'Escape') close()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [snapshot.open])

      if (!snapshot.open) return null

      const nameOf = (path) => (path ?? '').replace(/\/+$/, '').split('/').filter(Boolean).pop() ?? path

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

      const addOne = async () => {
        const picked = await pick()
        if (!picked || picked === snapshot.primary) return
        if (rows.some((row) => row.path === picked)) return
        setRowsState([...rows, { path: picked, present: true }])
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
            '主要',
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
            }, item.present === false ? `${nameOf(item.path)}（不存在）` : nameOf(item.path)),
            h(
              'button',
              { key: 'x', type: 'button', title: '移除', onClick: () => removeAt(index), style: { flex: '0 0 auto', width: 26, height: 26, borderRadius: 7, border: 'none', background: 'transparent', color: T.inkSoft, cursor: 'pointer', fontSize: 16, lineHeight: 1 } },
              '×',
            ),
          ],
          { interactive: true },
        )

      const addRow = h(
        'div',
        { key: 'add', style: { borderTop: divider } },
        h(
          'button',
          {
            type: 'button',
            onClick: addOne,
            disabled: rows.length >= snapshot.max || snapshot.busy || snapshot.picking,
            onMouseEnter: () => setHover('add'),
            onMouseLeave: () => setHover(null),
            style: {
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
              cursor: snapshot.picking ? 'default' : 'pointer',
              textAlign: 'left',
            },
          },
          h('span', { style: { color: T.inkSoft, display: 'inline-flex' } }, addGlyph()),
          snapshot.picking ? '正在打开选择框…' : '添加文件夹',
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
            maxHeight: '76vh',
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
          h('span', { style: { fontSize: 18, fontWeight: 600 } }, '编辑目录'),
          h(
            'button',
            { type: 'button', title: '关闭', onClick: close, style: { width: 28, height: 28, borderRadius: 8, border: 'none', background: 'transparent', color: T.inkSoft, cursor: 'pointer', fontSize: 17 } },
            '×',
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, height: 56, padding: '0 16px', borderRadius: 10, border: `1px solid ${T.border}` } },
          h('span', { style: { color: T.inkSoft, display: 'inline-flex' } }, folderGlyph()),
          h('span', { style: { fontSize: 13.5 } }, nameOf(snapshot.primary) || (snapshot.title ?? '工作区')),
        ),
        h('div', { style: { fontSize: 13.5, fontWeight: 600, margin: '18px 0 8px' } }, '源文件夹'),
        h(
          'div',
          { style: { border: `1px solid ${T.border}`, borderRadius: 10, overflow: 'hidden', overflowY: 'auto', minHeight: 112 } },
          snapshot.loading ? h('div', { style: { padding: 16, fontSize: 12.5, color: T.inkSoft } }, '读取中…') : [primaryRow, ...rows.map(row), addRow],
        ),
        snapshot.error ? h('div', { style: { marginTop: 10, fontSize: 12.5, color: T.danger } }, snapshot.error) : null,
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 } },
          h(
            'button',
            { type: 'button', onClick: close, style: { height: 36, padding: '0 16px', borderRadius: 9, border: `1px solid ${T.border}`, background: 'transparent', color: T.ink, fontSize: 13, cursor: 'pointer' } },
            '取消',
          ),
          h(
            'button',
            { type: 'button', onClick: saveAll, disabled: snapshot.busy, style: { height: 36, padding: '0 18px', borderRadius: 9, border: 'none', background: T.accent, color: T.onAccent, fontSize: 13, fontWeight: 600, cursor: snapshot.busy ? 'default' : 'pointer' } },
            snapshot.busy ? '保存中…' : '保存',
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

    // -------------------------------------------------------------- apply
    function apply(ctx) {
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
              const path = typeof target?.path === 'string' ? target.path : undefined
              if (path === undefined) return []
              return [
                {
                  id: 'workspace-roots',
                  label: '编辑',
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

      ctx.slots.inject('conversation.input.left', function () {
        return ctx.slots.register({ name: 'conversation.input.left', id: NS, order: 40, label: '关联文件夹' }, FolderPill)
      })

      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register({ name: 'shell.overlay', id: NS, order: 205, label: '关联文件夹' }, Panel)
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
