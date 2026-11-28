// dsh-thoughtdag client half — native workbench host.
//
// The workbench is a first-party bundle served at /thoughtdag/workbench.mjs.
// This plugin only registers one sidebar entry and one main-panel slot; the
// bundle owns its React tree, shadow root, module store and internal routes.
// There is no embedded document and no canvas message bridge. Host actions
// the workbench needs (hand a session back to the chat) are exposed as one
// same-page function object.

window.__ModuleLoader__.load({
  id: 'dsh-thoughtdag',
  factory: (require) => {
    const module = { exports: {} }

    let React = null
    try { React = require('react') } catch { React = null }

    module.exports.inject = ['sessions', 'uiWorkspace', 'workspaces', 'slots', 'locale', 'layout']
    module.exports.apply = ctx => {
      const currentSession = () => {
        const snapshot = ctx.sessions.list.getSnapshot()
        const id = snapshot.current
        if (id === undefined) return null
        const session = snapshot.byId[id]
        return session === undefined ? null : { id, title: session.displayTitle ?? null, cwd: session.cwd ?? null }
      }

      const WORKBENCH_PANEL_ID = 'native-workbench'
      const WB_NS = 'dsh-thoughtdag-workbench'
      // HMR development: point the panel at the Vite dev server instead of the
      // built bundle. `thoughtdag.workbenchDev='on'` uses the default port;
      // any http(s) URL on localhost is accepted. Only local dev sets this.
      const workbenchDevOrigin = (() => {
        try {
          const raw = localStorage.getItem('thoughtdag.workbenchDev')
          if (raw === null || raw === '' || raw === 'off') return null
          const value = raw === 'on' ? 'http://127.0.0.1:5173' : raw
          const url = new URL(value)
          if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
          if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return null
          return url.origin
        } catch { return null }
      })()
      const WORKBENCH_ENTRY = workbenchDevOrigin ? workbenchDevOrigin + '/src/main.tsx' : '/thoughtdag/workbench.mjs'
      try { if (!window.__workbenchPerf) window.__workbenchPerf = { loadStart: performance.now() } } catch { /* frozen window */ }

      if (!(React && ctx.slots && ctx.layout && ctx.locale && typeof ctx.effect === 'function')) {
        console.warn('[dsh-thoughtdag] native workbench needs the main and sidebar.panellist slots; no workbench on this host')
        return module.exports
      }

      const h = React.createElement
      const WORKBENCH_CSS_ID = 'dsh-thoughtdag/native-workbench.css'
      let workbenchStyle = document.head.querySelector(`style[data-plugin-css="${WORKBENCH_CSS_ID}"]`)
      if (!workbenchStyle) {
        workbenchStyle = document.createElement('style')
        workbenchStyle.setAttribute('data-plugin', 'dsh-thoughtdag')
        workbenchStyle.setAttribute('data-plugin-css', WORKBENCH_CSS_ID)
        document.head.append(workbenchStyle)
      }
      workbenchStyle.textContent = '.dsh-td-native-workbench{display:block;width:100%;height:100%;min-height:100%;box-sizing:border-box;background:#faf9f7}html[data-platform="darwin"] .dsh-td-native-workbench{padding-top:var(--dsh-frame-top-clearance,0px)}.dsh-td-native-workbench-error{margin:24px;padding:16px;border:1px solid #fecaca;border-radius:10px;background:#fef2f2;color:#b91c1c;font:13px/1.6 Inter,system-ui,sans-serif}'

      const WorkbenchIcon = ({ size }) => h('svg', {
        width: size ?? 16,
        height: size ?? 16,
        viewBox: '0 0 16 16',
        'aria-hidden': 'true',
        'data-dsh-workbench-icon': '',
      },
      h('rect', { x: 2, y: 3, width: 5, height: 5, rx: 1.2, fill: '#6d5dfc' }),
      h('rect', { x: 9, y: 3, width: 5, height: 5, rx: 1.2, fill: '#a99cff' }),
      h('rect', { x: 2, y: 9, width: 5, height: 5, rx: 1.2, fill: '#f0a35a' }),
      h('rect', { x: 9, y: 9, width: 5, height: 5, rx: 1.2, fill: '#d1d5db' }))

      // Prefetch at apply: the first panel paint should not wait for a
      // network round-trip after the host has mounted the page.
      let workbenchLoad = null
      const loadWorkbench = () => {
        if (workbenchLoad === null) {
          workbenchLoad = (async () => {
            if (workbenchDevOrigin) {
              console.info('[dsh-thoughtdag] workbench dev entry:', WORKBENCH_ENTRY)
              // The host page is not Vite's index.html, so plugin-react's
              // injected preamble never runs. Install the same globals before
              // evaluating the module; without them every refresh wrapper
              // throws "can't detect preamble".
              if (typeof window.$RefreshReg$ !== 'function') {
                try {
                  const refresh = await import(workbenchDevOrigin + '/@react-refresh')
                  if (typeof refresh.injectIntoGlobalHook === 'function') refresh.injectIntoGlobalHook(window)
                  window.$RefreshReg$ = () => {}
                  window.$RefreshSig$ = () => (type) => type
                } catch (error) {
                  console.warn('[dsh-thoughtdag] workbench HMR preamble failed:', error)
                }
              }
            }
            return import(WORKBENCH_ENTRY)
          })()
        }
        return workbenchLoad
      }
      void loadWorkbench().catch(() => {})
      const bridgeReady = loadWorkbench()
        .then((module) => module.sidebarBridge ?? null)
        .catch((error) => {
          console.warn('[dsh-thoughtdag] sidebar bridge unavailable:', error)
          return null
        })

      const NativeWorkbenchPage = () => {
        const ref = React.useRef(null)
        React.useEffect(() => {
          let cancelled = false
          let handle = null
          loadWorkbench().then((module) => {
            if (cancelled || !ref.current || typeof module.mountWorkbench !== 'function') return
            handle = module.mountWorkbench(ref.current)
          }).catch((error) => {
            console.error('[dsh-thoughtdag] native workbench failed to load:', error)
            if (cancelled || !ref.current) return
            const failure = document.createElement('div')
            failure.className = 'dsh-td-native-workbench-error'
            failure.setAttribute('data-native-workbench-error', '')
            failure.textContent = '工作台加载失败：' + (error instanceof Error ? error.message : String(error)) + '。确认 workbench/dist/workbench.mjs 已构建（cd workbench && npm run build）。'
            ref.current.append(failure)
          })
          return () => {
            cancelled = true
            try { handle?.unmount?.() } catch { /* already gone */ }
          }
        }, [])
        return h('div', {
          ref,
          className: 'dsh-td-native-workbench',
          'data-native-workbench': '',
          ...(workbenchDevOrigin ? { 'data-workbench-dev': workbenchDevOrigin } : {}),
        })
      }

      ctx.effect(() => ctx.locale.register(WB_NS, {
        zh: {
          panel: '工作台',
          workspaces: '工作区',
          search: '搜索画布或会话',
          canvases: '画布',
          corpus: '示例图集',
          sessions: '会话',
          noCanvases: '还没有画布',
          noSessions: '没有可读会话',
        },
        en: {
          panel: 'Workbench',
          workspaces: 'Workspaces',
          search: 'Search canvases or sessions',
          canvases: 'Canvases',
          corpus: 'Sample corpus',
          sessions: 'Sessions',
          noCanvases: 'No canvases yet',
          noSessions: 'No sessions',
        },
      }), 'dsh-thoughtdag: workbench dictionaries')
      const tWorkbench = ctx.locale.bind(WB_NS)

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: WORKBENCH_PANEL_ID,
        locale: WB_NS,
        inject: () => ({}),
      }, NativeWorkbenchPage))

      let registered = false
      ctx.slots.inject('sidebar.panellist', () => {
        const dispose = ctx.slots.register({
          name: 'sidebar.panellist',
          id: WORKBENCH_PANEL_ID,
          order: 29,
          locale: WB_NS,
          label: () => tWorkbench('panel'),
        }, WorkbenchIcon)
        registered = true
        return dispose
      })

      // The native workbench's one host action: hand a session back to the
      // host chat and return the main column to it. The workbench calls this
      // same-page function; there is no message bridge.
      const openSession = (sessionId) => {
        if (typeof sessionId !== 'string' || sessionId === '') return false
        let opened = false
        const open = ctx.uiWorkspace?.openSession
        if (typeof open === 'function') {
          open.call(ctx.uiWorkspace, sessionId)
          opened = true
        } else {
          const select = ctx.sessions?.open ?? ctx.sessions?.select
          if (typeof select === 'function') {
            select.call(ctx.sessions, sessionId)
            opened = true
          }
        }
        try { ctx.layout.selectPanel(null) } catch { /* host has no panel mode */ }
        try { ctx.layout.openRightbar?.(true, false) } catch { /* host has no rightbar */ }
        return opened
      }
      const hostApi = { openSession, currentSession }
      try { window.__dshThoughtDagHost = hostApi } catch { /* frozen window */ }

      // The left Workspaces region is a single-slot hole. A plugin entry at a
      // page-local priority shadows the shipped WorkspaceBrowser, so this one
      // lists the workbench canvases and the host sessions in the same region.
      const WB_SIDEBAR_CSS_ID = 'dsh-thoughtdag/workspaces.css'
      let workspacesStyle = document.head.querySelector(`style[data-plugin-css="${WB_SIDEBAR_CSS_ID}"]`)
      if (!workspacesStyle) {
        workspacesStyle = document.createElement('style')
        workspacesStyle.setAttribute('data-plugin', 'dsh-thoughtdag')
        workspacesStyle.setAttribute('data-plugin-css', WB_SIDEBAR_CSS_ID)
        document.head.append(workspacesStyle)
      }
      workspacesStyle.textContent = `
.dsh-td-ws{position:relative;display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;padding:10px 8px 12px;color:var(--dsw-alias-label-primary,inherit);font:12px/1.45 inherit}
.dsh-td-ws-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px}
.dsh-td-ws-title{font-size:12px;font-weight:600}
.dsh-td-ws-search{width:100%;height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l4,#e5e1da);border-radius:var(--dsw-radius-md,7px);background:transparent;color:inherit;font:inherit}
.dsh-td-ws-search:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#6d5dfc);outline-offset:1px}
.dsh-td-ws-scroll{display:flex;flex-direction:column;gap:8px;flex:1;min-height:0;overflow:auto}
.dsh-td-ws-section{display:flex;align-items:center;gap:6px;padding:0 4px;color:var(--dsw-alias-label-tertiary,#8b8494);font-size:10px;letter-spacing:.04em}
.dsh-td-ws-section-toggle{display:inline-flex;align-items:center;gap:4px;padding:0;border:0;background:transparent;color:inherit;font:inherit;letter-spacing:inherit;cursor:pointer}
.dsh-td-ws-section .dsh-td-ws-section-toggle[data-td-canvas-add]{margin-left:auto;color:var(--dsw-alias-label-secondary,#6f6878)}
.dsh-td-ws-section .dsh-td-ws-section-toggle[data-td-canvas-add]:hover{color:var(--dsw-alias-label-primary,inherit)}
.dsh-td-ws-item{position:relative;display:flex;align-items:center;gap:2px}
.dsh-td-ws-row{display:flex;align-items:center;gap:7px;flex:1;min-width:0;padding:6px 8px;border:0;border-radius:var(--dsw-radius-sm,7px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-row:hover{background:var(--dsw-alias-interactive-bg-hover,#f1eee8)}
/* The active row carries a bar and weight as well as a fill, so the state
   survives a dark palette and a colour-blind reader. */
.dsh-td-ws-row.is-active{background:var(--dsw-alias-interactive-bg-hover,#ece8ff);font-weight:600;box-shadow:inset 2px 0 0 var(--dsw-alias-state-business-primary,#6d5dfc)}
.dsh-td-ws-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-caption,#c8c2ba)}
.dsh-td-ws-row.is-active .dsh-td-ws-dot{background:var(--dsw-alias-state-business-primary,#6d5dfc)}
.dsh-td-ws-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-td-ws-badge{flex:none;padding:0 4px;border:1px solid var(--dsw-alias-border-l4,#e5e1da);border-radius:999px;color:var(--dsw-alias-label-tertiary,#8b8494);font-size:9px;line-height:14px}
.dsh-td-ws-more{flex:none;width:22px;height:22px;padding:0;border:0;border-radius:var(--dsw-radius-xs,5px);background:transparent;color:var(--dsw-alias-label-tertiary,#8b8494);font:inherit;line-height:1;cursor:pointer}
.dsh-td-ws-more:hover,.dsh-td-ws-more[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,#f1eee8);color:var(--dsw-alias-label-primary,inherit)}
.dsh-td-ws-menu{position:absolute;right:0;top:100%;z-index:20;min-width:150px;margin-top:2px;padding:4px;border:1px solid var(--dsw-alias-border-l4,#e5e1da);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-specific-sidebar-fill,#fff);box-shadow:0 10px 26px rgb(0 0 0/18%)}
.dsh-td-ws-menu button{display:flex;width:100%;padding:6px 8px;border:0;border-radius:var(--dsw-radius-xs,5px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-menu button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f1eee8)}
.dsh-td-ws-menu button:disabled{opacity:.5;cursor:default}
.dsh-td-ws-sep{height:1px;margin:4px 2px;background:var(--dsw-alias-border-l4,#e5e1da)}
.dsh-td-ws-note{padding:1px 8px;color:var(--dsw-alias-label-secondary,#6f6878);font-size:10px;line-height:1.5;word-break:break-word}
.dsh-td-ws-note.is-error{color:var(--dsw-alias-state-error-primary,#b42318)}
.dsh-td-ws-empty{padding:4px 8px;color:var(--dsw-alias-label-tertiary,#8b8494);font-size:11px}
.dsh-td-ws-rename{flex:1;min-width:0;height:24px;padding:0 6px;border:1px solid var(--dsw-focus-ring-color,#6d5dfc);border-radius:var(--dsw-radius-xs,5px);background:transparent;color:inherit;font:inherit}
.dsh-td-ws-watermark{padding:2px 4px;color:var(--dsw-alias-label-caption,#8b8494);font-size:10px}
.dsh-td-ws-add{display:flex;align-items:center;gap:4px;width:100%;padding:4px 8px;border:1px dashed var(--dsw-alias-border-l4,#e5e1da);border-radius:var(--dsw-radius-sm,7px);background:transparent;color:var(--dsw-alias-label-secondary,#6f6878);font:inherit;font-size:11px;cursor:pointer}
.dsh-td-ws-add:hover{background:var(--dsw-alias-interactive-bg-hover,#f1eee8)}
.dsh-td-ws-hit{display:flex;flex-direction:column;gap:2px;width:100%;padding:5px 8px;border:0;border-radius:var(--dsw-radius-sm,7px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-hit:hover{background:var(--dsw-alias-interactive-bg-hover,#f1eee8)}
.dsh-td-ws-hit-title{font-size:11px}
.dsh-td-ws-hit-snippet{color:var(--dsw-alias-label-tertiary,#8b8494);font-size:10px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsh-td-ws-rail{display:flex;align-items:center;justify-content:center;width:36px;height:36px;margin:6px auto;border:0;border-radius:8px;background:transparent;color:inherit;cursor:pointer}
.dsh-td-ws-rail:hover{background:var(--dsw-alias-interactive-bg-hover,#f1eee8)}
.dsh-td-ws-dialog{position:absolute;left:8px;right:8px;top:8px;z-index:30;display:flex;flex-direction:column;gap:8px;max-height:calc(100% - 16px);overflow:auto;padding:12px;border:1px solid var(--dsw-alias-border-l4,#e5e1da);border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-specific-sidebar-fill,#fff);box-shadow:0 12px 30px rgb(0 0 0/25%)}
.dsh-td-ws-dialog h2{margin:0;font-size:12px}
.dsh-td-ws-dialog p{margin:0;color:var(--dsw-alias-label-secondary,#6f6878);font-size:11px;line-height:1.6}
.dsh-td-ws-dialog ul{margin:0;padding-left:16px;color:var(--dsw-alias-label-secondary,#6f6878);font-size:11px;line-height:1.6}
.dsh-td-ws-dialog-actions{display:flex;flex-wrap:wrap;gap:6px}
.dsh-td-ws-dialog-actions button{padding:4px 8px;border:1px solid var(--dsw-alias-border-l4,#e5e1da);border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;font:inherit;cursor:pointer}
.dsh-td-ws-dialog-actions button.is-primary{border-color:var(--dsw-alias-state-business-primary,#6d5dfc);color:var(--dsw-alias-state-business-primary,#6d5dfc)}
.dsh-td-ws-dialog-actions button.is-danger{border-color:var(--dsw-alias-state-error-primary,#b42318);color:var(--dsw-alias-state-error-primary,#b42318)}
`

      const describeError = (error) => {
        if (error instanceof Error) return error.message
        if (error !== null && typeof error === 'object' && typeof error.message === 'string') return error.message
        return String(error)
      }
      // The Host refuses to archive a Session with running work and hands back
      // what is running; only that refusal is worth a confirmation.
      const archiveActivity = (error) => {
        if (error === null || typeof error !== 'object') return undefined
        if (error.name !== 'WorkspaceArchiveError') return undefined
        const rpc = error.rpcError
        if (rpc === null || rpc === undefined || rpc.code !== 'workspace/session-active') return undefined
        const activity = rpc.details?.activity
        return Array.isArray(activity) ? activity : []
      }
      const activityLabel = (entry) => {
        if (typeof entry === 'string') return entry
        if (entry !== null && typeof entry === 'object') {
          return String(entry.title ?? entry.label ?? entry.kind ?? entry.name ?? '任务')
        }
        return '任务'
      }

      const WorkbenchWorkspaces = (props) => {
        const {
          wide, expandSidebar, useSessions, useWorkspaces,
          projects: projectBridge, openSession: openHostSession, currentSession: readCurrentSession,
        } = props
        const sessionState = useSessions((state) => state)
        const workspaceState = useWorkspaces((state) => state)
        const [query, setQuery] = React.useState('')
        const [projectState, setProjectState] = React.useState({ activeId: null, projects: [] })
        const [bridgeApi, setBridgeApi] = React.useState(null)
        const [bridgeError, setBridgeError] = React.useState(null)
        const [canvasRenaming, setCanvasRenaming] = React.useState(null)
        const [canvasAskDelete, setCanvasAskDelete] = React.useState(null)
        const [canvasNote, setCanvasNote] = React.useState(null)
        const [showArchivedCanvases, setShowArchivedCanvases] = React.useState(false)
        const [menuId, setMenuId] = React.useState(null)
        const [renaming, setRenaming] = React.useState(null)
        const [busyId, setBusyId] = React.useState(null)
        const [rowNote, setRowNote] = React.useState(null)
        const [archiveAsk, setArchiveAsk] = React.useState(null)
        const [showArchived, setShowArchived] = React.useState(false)
        const [content, setContent] = React.useState({ status: 'idle', items: [], hasMore: false, error: null })
        const [wsRenaming, setWsRenaming] = React.useState(null)
        const [wsAskDelete, setWsAskDelete] = React.useState(null)
        const [wsNote, setWsNote] = React.useState(null)

        React.useEffect(() => {
          let alive = true
          let unsubscribe = () => {}
          const ready = projectBridge?.ready
          if (typeof ready !== 'function') return () => {}
          Promise.resolve(ready()).then((bridge) => {
            if (!alive || bridge === null || bridge === undefined) return
            setBridgeApi(bridge)
            const load = () => {
              bridge.snapshot().then((snapshot) => {
                if (alive) setProjectState(snapshot)
              }).catch((error) => {
                if (alive) setBridgeError(error instanceof Error ? error.message : String(error))
              })
            }
            load()
            unsubscribe = bridge.subscribe(load)
          }).catch((error) => {
            if (alive) setBridgeError(error instanceof Error ? error.message : String(error))
          })
          return () => {
            alive = false
            unsubscribe()
          }
        }, [projectBridge])

        // A row menu is the region's only overlay: outside clicks and Escape
        // close it, like the shipped browser's.
        React.useEffect(() => {
          if (menuId === null) return undefined
          const onPointerDown = (event) => {
            const target = event.target
            if (target instanceof Element && target.closest('[data-td-menu-root]') !== null) return
            setMenuId(null)
          }
          const onKeyDown = (event) => {
            if (event.key !== 'Escape') return
            setMenuId(null)
          }
          document.addEventListener('mousedown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('mousedown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [menuId])

        // Content search runs on the Host, so it can find a turn whose title
        // does not match. A failure is never rendered as "no match".
        React.useEffect(() => {
          const trimmed = query.trim()
          if (trimmed === '') {
            setContent({ status: 'idle', items: [], hasMore: false, error: null })
            return undefined
          }
          const controller = new AbortController()
          setContent({ status: 'loading', items: [], hasMore: false, error: null })
          const timer = window.setTimeout(() => {
            const sessions = ctx.sessions
            if (sessions === null || sessions === undefined || typeof sessions.search !== 'function') {
              setContent({ status: 'error', items: [], hasMore: false, error: '宿主没有会话内容搜索接口' })
              return
            }
            Promise.resolve(sessions.search(trimmed, controller.signal)).then((result) => {
              if (controller.signal.aborted) return
              if (result !== null && result !== undefined && result.ok === false) {
                throw new Error(result.error?.message ?? '会话内容搜索失败')
              }
              const value = result !== null && result !== undefined && result.ok === true ? result.value : result
              setContent({
                status: 'ready',
                items: Array.isArray(value?.items) ? value.items : [],
                hasMore: value?.hasMore === true,
                error: null,
              })
            }).catch((error) => {
              if (controller.signal.aborted) return
              setContent({ status: 'error', items: [], hasMore: false, error: describeError(error) })
            })
          }, 250)
          return () => {
            window.clearTimeout(timer)
            controller.abort()
          }
        }, [query])

        if (wide === false) {
          return h('button', {
            type: 'button',
            className: 'dsh-td-ws-rail',
            title: tWorkbench('workspaces'),
            'aria-label': tWorkbench('workspaces'),
            'data-td-workspaces-rail': '',
            onClick: () => { try { expandSidebar?.() } catch { /* host has no rail */ } },
          }, h(WorkbenchIcon, { size: 18 }))
        }

        const needle = query.trim().toLowerCase()
        const projectRows = (projectState.projects ?? [])
          .filter((project) => project.archived !== true)
          .filter((project) => needle === '' || project.name.toLowerCase().includes(needle))
        const archivedCanvasRows = (projectState.projects ?? [])
          .filter((project) => project.archived === true)
          .filter((project) => needle === '' || project.name.toLowerCase().includes(needle))
        const archived = new Set(workspaceState?.archivedSessionIds ?? [])
        const pinnedOrder = (workspaceState?.pinnedSessionIds ?? []).filter((id) => typeof id === 'string')
        const pinned = new Set(pinnedOrder)
        let currentId = null
        try { currentId = readCurrentSession?.()?.id ?? null } catch { currentId = null }
        const sessionRows = []
        const archivedRows = []
        const seen = new Set()
        for (const id of sessionState?.ids ?? []) {
          if (seen.has(id)) continue
          const row = sessionState?.byId?.[id]
          if (row === undefined || row === null || row.origin === 'subagent') continue
          // Blank rows are New Session placeholders; the host header already
          // owns that action, so only the current one stays visible.
          if (row.blank === true && row.id !== currentId) continue
          seen.add(id)
          if (archived.has(id)) archivedRows.push(row)
          else sessionRows.push(row)
        }
        sessionRows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        const matches = (row) => needle === '' || (row.displayTitle ?? '').toLowerCase().includes(needle)
        const pinnedRows = pinnedOrder
          .map((id) => sessionRows.find((row) => row.id === id))
          .filter((row) => row !== undefined && matches(row))
        const restRows = sessionRows.filter((row) => !pinned.has(row.id) && matches(row))
        const visibleRest = restRows.slice(0, 40)
        const workspaceItems = (workspaceState?.items ?? [])
          .filter((workspace) => needle === '' || (workspace.title ?? '').toLowerCase().includes(needle))
        const visibleArchived = archivedRows.filter(matches).slice(0, 40)

        const day = 24 * 60 * 60 * 1000
        const bucketOf = (row) => {
          const at = row.updatedAt ?? 0
          if (at <= 0) return '更早'
          const age = Date.now() - at
          if (age < day) return '今天'
          if (age < 2 * day) return '昨天'
          return '更早'
        }

        const callWorkspace = (name, ...args) => {
          const service = ctx.uiWorkspace
          const fn = service?.[name]
          if (typeof fn !== 'function') return Promise.reject(new Error(`宿主没有 ${name}`))
          return Promise.resolve(fn.apply(service, args))
        }
        const renameHostSession = async (sessionId, title) => {
          const sessions = ctx.sessions
          if (typeof sessions?.using !== 'function') throw new Error('宿主没有会话重命名接口')
          const result = await sessions.using(
            sessionId,
            { source: 'workspaceOperation' },
            (reference) => reference.binding.session.rename(title),
          )
          if (result === null || result === undefined || result.ok !== true) {
            throw new Error(result?.error?.message ?? '重命名失败')
          }
        }
        const noteFor = (id, kind, text) => setRowNote({ id, kind, text })
        const withBusy = async (id, task) => {
          setBusyId(id)
          setRowNote(null)
          try {
            await task()
          } catch (error) {
            noteFor(id, 'error', describeError(error))
          } finally {
            setBusyId(null)
          }
        }
        const togglePin = (session) => withBusy(session.id, async () => {
          const isPinned = pinned.has(session.id)
          await callWorkspace(isPinned ? 'unpinSession' : 'pinSession', session.id)
          noteFor(session.id, 'ok', isPinned ? '已取消置顶。' : '已置顶。')
        })
        const archiveSession = (session) => withBusy(session.id, async () => {
          try {
            await callWorkspace('archiveSession', session.id)
            noteFor(session.id, 'ok', '已归档；从“已归档”里可以取消归档。')
          } catch (error) {
            const activity = archiveActivity(error)
            if (activity === undefined) throw error
            setArchiveAsk({ id: session.id, title: session.displayTitle || session.id, activity })
          }
        })
        const stopAndArchive = async () => {
          const ask = archiveAsk
          if (ask === null) return
          setArchiveAsk(null)
          await withBusy(ask.id, async () => {
            await callWorkspace('archiveSession', ask.id, { stopActivity: true })
            noteFor(ask.id, 'ok', `已中断 ${ask.activity.length} 个任务并归档。`)
          })
        }
        const unarchiveSession = (session) => withBusy(session.id, async () => {
          await callWorkspace('unarchiveSession', session.id)
          noteFor(session.id, 'ok', '已取消归档。')
        })
        const forkSession = (session) => withBusy(session.id, async () => {
          await callWorkspace('forkSession', session.id, (childId) => {
            try { openHostSession?.(childId) } catch { /* host refused */ }
          })
          noteFor(session.id, 'ok', '已分叉，并打开子会话。')
        })
        const copySessionId = (session) => withBusy(session.id, async () => {
          try {
            await navigator.clipboard.writeText(session.id)
            noteFor(session.id, 'ok', `已复制会话 ID：${session.id.slice(0, 8)}…`)
          } catch {
            noteFor(session.id, 'error', `复制失败；可手动选择会话 ID：${session.id}`)
          }
        })
        const commitRename = async (session) => {
          const draft = (renaming?.draft ?? '').trim()
          setRenaming(null)
          if (draft === '' || draft === (session.displayTitle ?? '')) return
          await withBusy(session.id, async () => {
            await renameHostSession(session.id, draft)
            noteFor(session.id, 'ok', `已重命名为「${draft}」。`)
          })
        }

        const callWorkspaces = (name, ...args) => {
          const service = ctx.workspaces
          const fn = service?.[name]
          if (typeof fn !== 'function') return Promise.reject(new Error(`宿主没有 ${name}`))
          return Promise.resolve(fn.apply(service, args))
        }
        const addWorkspace = async () => {
          setWsNote(null)
          try {
            const path = await callWorkspace('pickDirectory')
            if (typeof path !== 'string' || path === '') return
            const created = await callWorkspaces('create', { path })
            const workspaceId = created?.workspaceId
            if (typeof workspaceId === 'string') {
              await callWorkspace('openWorkspace', workspaceId)
              setWsNote({ kind: 'ok', text: '已添加并打开工作区。' })
            } else {
              setWsNote({ kind: 'error', text: '工作区已创建，但宿主没有返回标识。' })
            }
          } catch (error) {
            setWsNote({ kind: 'error', text: `添加工作区失败：${describeError(error)}` })
          }
        }
        const commitWorkspaceRename = async () => {
          const draft = wsRenaming
          setWsRenaming(null)
          const title = (draft?.draft ?? '').trim()
          if (draft === null || title === '' || title === draft.title) return
          try {
            await callWorkspaces('rename', draft.workspaceId, title)
            setWsNote({ kind: 'ok', text: `工作区已重命名为「${title}」。` })
          } catch (error) {
            setWsNote({ kind: 'error', text: `重命名工作区失败：${describeError(error)}` })
          }
        }
        const deleteWorkspace = async () => {
          const target = wsAskDelete
          setWsAskDelete(null)
          if (target === null) return
          try {
            await callWorkspaces('delete', target.workspaceId)
            setWsNote({ kind: 'ok', text: '已移除工作区登记；目录与会话都还在。' })
          } catch (error) {
            setWsNote({ kind: 'error', text: `移除工作区失败：${describeError(error)}` })
          }
        }

        const menuItem = (key, label, onClick, disabled) => h('button', {
          key,
          type: 'button',
          role: 'menuitem',
          'data-td-action': key,
          disabled: disabled === true,
          onClick,
        }, label)

        const renderMenu = (session, isArchived) => h('div', {
          className: 'dsh-td-ws-menu',
          role: 'menu',
          'aria-label': `${session.displayTitle || session.id} 的操作`,
          'data-td-menu-root': '',
          'data-td-session-menu': session.id,
        },
          isArchived
            ? menuItem('unarchive', '取消归档', () => { setMenuId(null); void unarchiveSession(session) }, busyId === session.id)
            : menuItem(pinned.has(session.id) ? 'unpin' : 'pin', pinned.has(session.id) ? '取消置顶' : '置顶', () => { setMenuId(null); void togglePin(session) }, busyId === session.id),
          isArchived ? null : menuItem('rename', '重命名', () => {
            setMenuId(null)
            setRenaming({ id: session.id, draft: session.displayTitle ?? '' })
          }, busyId === session.id),
          menuItem('fork', '分叉', () => { setMenuId(null); void forkSession(session) }, busyId === session.id),
          isArchived ? null : h('div', { key: 'sep', className: 'dsh-td-ws-sep', role: 'separator' }),
          isArchived ? null : menuItem('archive', '归档', () => { setMenuId(null); void archiveSession(session) }, busyId === session.id),
          menuItem('copy', '复制会话 ID', () => { setMenuId(null); void copySessionId(session) }, false),
        )

        const callBridge = (name, ...args) => {
          const fn = bridgeApi?.[name]
          if (typeof fn !== 'function') return Promise.reject(new Error('画布桥不可用'))
          return Promise.resolve(fn.apply(bridgeApi, args))
        }
        const addCanvas = async () => {
          setCanvasNote(null)
          try {
            const id = await callBridge('createProject')
            if (typeof id === 'string' && id !== '') {
              // Name it in place: one interaction, keyboard-complete.
              setCanvasRenaming({ id, draft: '未命名画布', created: true })
              setMenuId(null)
            }
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `新建画布失败：${describeError(error)}` })
          }
        }
        const commitCanvasRename = async (canvas) => {
          const draft = (canvasRenaming?.draft ?? '').trim()
          const created = canvasRenaming?.created === true
          setCanvasRenaming(null)
          if (draft === '' || draft === (canvas.name ?? '')) return
          try {
            await callBridge('renameProject', canvas.id, draft)
            setCanvasNote({ kind: 'ok', text: created ? `已建画布「${draft}」。` : `画布已重命名为「${draft}」。` })
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `重命名画布失败：${describeError(error)}` })
          }
        }
        const archiveCanvas = async (canvas, archived) => {
          try {
            await callBridge('archiveProject', canvas.id, archived)
            setCanvasNote({
              kind: 'ok',
              text: archived ? '已归档画布；从“已归档”里可以取消归档。' : '已取消归档。',
            })
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `${archived ? '归档' : '取消归档'}画布失败：${describeError(error)}` })
          }
        }
        const deleteCanvas = async () => {
          const target = canvasAskDelete
          setCanvasAskDelete(null)
          if (target === null) return
          try {
            await callBridge('deleteProject', target.id)
            setCanvasNote({ kind: 'ok', text: `已删除画布「${target.name}」；dsh 会话和 registry 不受影响。` })
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `删除画布失败：${describeError(error)}` })
          }
        }

        const renderCanvas = (canvas, isArchived) => {
          const menuKey = `cv:${canvas.id}`
          const isRenaming = canvasRenaming !== null && canvasRenaming.id === canvas.id
          const open = () => {
            try { ctx.layout.selectPanel(WORKBENCH_PANEL_ID) } catch { /* host has no panel mode */ }
            void callBridge('switchProject', canvas.id).catch((error) => {
              setCanvasNote({ kind: 'error', text: `切换画布失败：${describeError(error)}` })
            })
          }
          return h('div', { key: menuKey, className: 'dsh-td-ws-item', 'data-td-canvas-item': canvas.id },
            isRenaming
              ? h('input', {
                className: 'dsh-td-ws-rename',
                value: canvasRenaming.draft,
                autoFocus: true,
                'aria-label': '重命名画布',
                'data-td-canvas-rename': canvas.id,
                // Keep the `created` flag so the note can say "已建" instead of
                // "已重命名" on a canvas that was just born.
                onChange: (event) => setCanvasRenaming((current) => ({
                  id: canvas.id,
                  draft: event.target.value,
                  created: current?.id === canvas.id && current.created === true,
                })),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commitCanvasRename(canvas)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setCanvasRenaming(null)
                  }
                },
                onBlur: () => setCanvasRenaming(null),
              })
              : h('button', {
                type: 'button',
                className: 'dsh-td-ws-row' + (canvas.id === projectState.activeId ? ' is-active' : ''),
                'data-td-project': isArchived ? undefined : canvas.id,
                'data-td-canvas-archived': isArchived ? canvas.id : undefined,
                onClick: open,
              },
                h('span', { className: 'dsh-td-ws-dot' }),
                h('span', { className: 'dsh-td-ws-label' }, canvas.name),
                isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-canvas-archived-badge': '' }, '已归档') : null),
            h('button', {
              type: 'button',
              className: 'dsh-td-ws-more',
              'aria-haspopup': 'menu',
              'aria-expanded': menuId === menuKey ? 'true' : 'false',
              'aria-label': `${canvas.name} 的更多操作`,
              'data-td-canvas-more': canvas.id,
              onClick: () => setMenuId(menuId === menuKey ? null : menuKey),
            }, '⋯'),
            menuId === menuKey ? h('div', {
              className: 'dsh-td-ws-menu',
              role: 'menu',
              'data-td-menu-root': '',
              'data-td-canvas-menu': canvas.id,
            },
              isArchived ? null : menuItem('canvas-rename', '重命名', () => {
                setMenuId(null)
                setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? '', created: false })
              }),
              isArchived
                ? menuItem('canvas-unarchive', '取消归档', () => { setMenuId(null); void archiveCanvas(canvas, false) })
                : menuItem('canvas-archive', '归档', () => { setMenuId(null); void archiveCanvas(canvas, true) }),
              h('div', { key: 'canvas-sep', className: 'dsh-td-ws-sep', role: 'separator' }),
              menuItem('canvas-delete', '删除…', () => {
                setMenuId(null)
                setCanvasAskDelete({ id: canvas.id, name: canvas.name ?? canvas.id })
              }),
            ) : null,
          )
        }

        const renderWorkspace = (workspace) => {
          const menuKey = `ws:${workspace.workspaceId}`
          const isRenaming = wsRenaming !== null && wsRenaming.workspaceId === workspace.workspaceId
          return h('div', { key: menuKey, className: 'dsh-td-ws-item', 'data-td-workspace-item': workspace.workspaceId },
            isRenaming
              ? h('input', {
                className: 'dsh-td-ws-rename',
                value: wsRenaming.draft,
                autoFocus: true,
                'aria-label': '重命名工作区',
                'data-td-workspace-rename': '',
                onChange: (event) => setWsRenaming({ ...wsRenaming, draft: event.target.value }),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commitWorkspaceRename()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setWsRenaming(null)
                  }
                },
                onBlur: () => setWsRenaming(null),
              })
              : h('button', {
                type: 'button',
                className: 'dsh-td-ws-row',
                'data-td-workspace': workspace.workspaceId,
                onClick: () => {
                  void callWorkspace('openWorkspace', workspace.workspaceId)
                    .catch((error) => setWsNote({ kind: 'error', text: `打开工作区失败：${describeError(error)}` }))
                },
              },
                h('span', { className: 'dsh-td-ws-dot' }),
                h('span', { className: 'dsh-td-ws-label' }, workspace.title),
                h('span', { className: 'dsh-td-ws-badge', 'data-td-workspace-count': '' }, String((workspace.sessionIds ?? []).length))),
            h('button', {
              type: 'button',
              className: 'dsh-td-ws-more',
              'aria-haspopup': 'menu',
              'aria-expanded': menuId === menuKey ? 'true' : 'false',
              'aria-label': `${workspace.title} 的更多操作`,
              'data-td-workspace-more': workspace.workspaceId,
              onClick: () => setMenuId(menuId === menuKey ? null : menuKey),
            }, '⋯'),
            menuId === menuKey ? h('div', {
              className: 'dsh-td-ws-menu',
              role: 'menu',
              'data-td-menu-root': '',
              'data-td-workspace-menu': workspace.workspaceId,
            },
              menuItem('ws-rename', '重命名', () => {
                setMenuId(null)
                setWsRenaming({ workspaceId: workspace.workspaceId, title: workspace.title, draft: workspace.title })
              }),
              h('div', { key: 'ws-sep', className: 'dsh-td-ws-sep', role: 'separator' }),
              menuItem('ws-delete', '移除工作区…', () => {
                setMenuId(null)
                setWsAskDelete({ workspaceId: workspace.workspaceId, title: workspace.title })
              }),
            ) : null,
          )
        }

        const renderContentHits = () => {
          if (query.trim() === '') return null
          const settled = content.status === 'ready' || content.status === 'error'
          return h('div', { 'data-td-content-section': '' },
            h('div', { className: 'dsh-td-ws-section', 'data-td-content-heading': '' },
              content.status === 'ready'
                ? `会话内容 · ${content.items.length}${content.hasMore ? '（仅前几条）' : ''}`
                : '会话内容'),
            content.status === 'error'
              ? h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-content-error': '' }, `内容搜索失败：${content.error ?? ''}；这不代表没有匹配。`)
              : content.status === 'loading'
                ? h('div', { className: 'dsh-td-ws-note', 'data-td-content-loading': '' }, '搜索会话内容…')
                : content.items.length === 0
                  ? (settled ? h('div', { className: 'dsh-td-ws-note', 'data-td-content-empty': '' }, '会话内容没有匹配。') : null)
                  : content.items.slice(0, 20).map((item, index) => {
                    const sessionId = typeof item?.sessionId === 'string' ? item.sessionId : ''
                    const title = sessionState?.byId?.[sessionId]?.displayTitle ?? sessionId
                    return h('button', {
                      key: `${sessionId}-${index}`,
                      type: 'button',
                      className: 'dsh-td-ws-hit',
                      'data-td-content-hit': sessionId,
                      onClick: () => { try { openHostSession?.(sessionId) } catch { /* host refused */ } },
                    },
                      h('span', { className: 'dsh-td-ws-hit-title' }, title),
                      typeof item?.snippet === 'string' && item.snippet !== ''
                        ? h('span', { className: 'dsh-td-ws-hit-snippet' }, item.snippet)
                        : null,
                    )
                  }),
          )
        }

        const renderSession = (session, isArchived) => {
          const isRenaming = renaming !== null && renaming.id === session.id
          const note = rowNote !== null && rowNote.id === session.id ? rowNote : null
          return h('div', { key: session.id, className: 'dsh-td-ws-item', 'data-td-session-item': session.id },
            isRenaming
              ? h('input', {
                className: 'dsh-td-ws-rename',
                value: renaming.draft,
                autoFocus: true,
                'aria-label': '重命名会话',
                'data-td-rename-input': '',
                onChange: (event) => setRenaming({ id: session.id, draft: event.target.value }),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commitRename(session)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setRenaming(null)
                  }
                },
                onBlur: () => setRenaming(null),
              })
              : h('button', {
                type: 'button',
                className: 'dsh-td-ws-row' + (session.id === currentId ? ' is-active' : ''),
                'data-td-session': session.id,
                'data-td-session-archived': isArchived ? 'true' : 'false',
                'data-td-session-pinned': pinned.has(session.id) ? 'true' : 'false',
                onClick: () => { try { openHostSession?.(session.id) } catch { /* host refused */ } },
              },
                h('span', { className: 'dsh-td-ws-dot' }),
                h('span', { className: 'dsh-td-ws-label' }, session.displayTitle || session.id),
                isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-archived-badge': '' }, '已归档') : null),
            h('button', {
              type: 'button',
              className: 'dsh-td-ws-more',
              'aria-haspopup': 'menu',
              'aria-expanded': menuId === session.id ? 'true' : 'false',
              'aria-label': `${session.displayTitle || session.id} 的更多操作`,
              disabled: busyId === session.id,
              'data-td-session-more': session.id,
              onClick: () => setMenuId(menuId === session.id ? null : session.id),
            }, '⋯'),
            menuId === session.id ? renderMenu(session, isArchived) : null,
            note === null ? null : h('div', {
              className: 'dsh-td-ws-note' + (note.kind === 'error' ? ' is-error' : ''),
              role: note.kind === 'error' ? 'alert' : 'status',
              'data-td-session-note': session.id,
            }, note.text),
          )
        }

        return h('section', { className: 'dsh-td-ws', 'data-td-workspaces': '' },
          h('div', { className: 'dsh-td-ws-head' },
            h('span', { className: 'dsh-td-ws-title' }, tWorkbench('workspaces')),
          ),
          h('input', {
            className: 'dsh-td-ws-search',
            type: 'search',
            value: query,
            placeholder: tWorkbench('search'),
            'aria-label': tWorkbench('search'),
            'data-td-workspaces-search': '',
            onChange: (event) => setQuery(event.target.value),
          }),
          h('div', { className: 'dsh-td-ws-scroll' },
            h('div', { className: 'dsh-td-ws-section' }, '工作区'),
            h('button', {
              type: 'button',
              className: 'dsh-td-ws-add',
              'data-td-workspace-add': '',
              onClick: () => { void addWorkspace() },
            }, '＋ 添加工作区…'),
            workspaceItems.map((workspace) => renderWorkspace(workspace)),
            wsNote === null ? null : h('div', {
              className: 'dsh-td-ws-note' + (wsNote.kind === 'error' ? ' is-error' : ''),
              role: wsNote.kind === 'error' ? 'alert' : 'status',
              'data-td-workspace-note': '',
            }, wsNote.text),
            h('div', { className: 'dsh-td-ws-section' },
              tWorkbench('canvases'),
              h('button', {
                type: 'button',
                className: 'dsh-td-ws-section-toggle',
                'data-td-canvas-add': '',
                title: '新建画布',
                onClick: () => { void addCanvas() },
              }, '＋ 新建')),
            projectState.source === 'corpus'
              ? h('div', { className: 'dsh-td-ws-item' },
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-row is-active',
                  'data-td-corpus': '',
                  onClick: () => { try { ctx.layout.selectPanel(WORKBENCH_PANEL_ID) } catch { /* host has no panel mode */ } },
                }, h('span', { className: 'dsh-td-ws-dot' }), h('span', { className: 'dsh-td-ws-label' }, tWorkbench('corpus'))))
              : null,
            // No saved canvas is a state of its own even while the sample corpus
            // is the open graph, so it names the action that fixes it.
            projectRows.length === 0
              ? h('div', { className: 'dsh-td-ws-empty', 'data-td-canvases-empty': '' },
                tWorkbench('noCanvases'),
                ' ',
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-section-toggle',
                  'data-td-canvases-empty-add': '',
                  onClick: () => { void addCanvas() },
                }, '新建画布'))
              : projectRows.map((project) => renderCanvas(project, false)),
            archivedCanvasRows.length === 0 ? null : h('div', { className: 'dsh-td-ws-section' },
              h('button', {
                type: 'button',
                className: 'dsh-td-ws-section-toggle',
                'aria-expanded': showArchivedCanvases ? 'true' : 'false',
                'data-td-canvas-archived-toggle': '',
                onClick: () => setShowArchivedCanvases((value) => !value),
              }, showArchivedCanvases ? '▾' : '▸', `已归档画布 (${archivedCanvasRows.length})`)),
            showArchivedCanvases ? archivedCanvasRows.map((canvas) => renderCanvas(canvas, true)) : null,
            canvasNote === null ? null : h('div', {
              className: 'dsh-td-ws-note' + (canvasNote.kind === 'error' ? ' is-error' : ''),
              role: canvasNote.kind === 'error' ? 'alert' : 'status',
              'data-td-canvas-note': '',
            }, canvasNote.text),
            pinnedRows.length === 0 ? null : h('div', { className: 'dsh-td-ws-section', 'data-td-pinned-section': '' }, '置顶'),
            pinnedRows.map((session) => renderSession(session, false)),
            h('div', { className: 'dsh-td-ws-section' }, tWorkbench('sessions')),
            visibleRest.length === 0 && pinnedRows.length === 0
              ? (query.trim() === '' ? h('div', { className: 'dsh-td-ws-empty', 'data-td-sessions-empty': '' }, tWorkbench('noSessions')) : null)
              : (() => {
                const nodes = []
                let bucket = null
                for (const session of visibleRest) {
                  const next = bucketOf(session)
                  if (next !== bucket) {
                    nodes.push(h('div', { key: `wm-${next}`, className: 'dsh-td-ws-watermark', 'data-td-watermark': next }, next))
                    bucket = next
                  }
                  nodes.push(renderSession(session, false))
                }
                return nodes
              })(),
            query.trim() === '' || visibleRest.length > 0 || pinnedRows.length > 0
              ? null
              : (content.status === 'ready' && content.items.length === 0
                ? h('div', { className: 'dsh-td-ws-empty', 'data-td-no-match': '' }, '标题与内容都没有匹配。')
                : null),
            renderContentHits(),
            visibleRest.length > 0 && restRows.length > visibleRest.length
              ? h('div', { className: 'dsh-td-ws-note' }, `还有 ${restRows.length - visibleRest.length} 个会话；用搜索缩小范围。`)
              : null,
            archivedRows.length === 0 ? null : h('div', { className: 'dsh-td-ws-section' },
              h('button', {
                type: 'button',
                className: 'dsh-td-ws-section-toggle',
                'aria-expanded': showArchived ? 'true' : 'false',
                'data-td-archived-toggle': '',
                onClick: () => setShowArchived((value) => !value),
              }, showArchived ? '▾' : '▸', `已归档 (${archivedRows.length})`)),
            showArchived ? visibleArchived.map((session) => renderSession(session, true)) : null,
            bridgeError === null ? null : h('div', { className: 'dsh-td-ws-empty' }, bridgeError),
          ),
          archiveAsk === null ? null : h('div', {
            className: 'dsh-td-ws-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '归档运行中的会话',
            'data-td-archive-dialog': archiveAsk.id,
          },
            h('h2', {}, '会话有任务在运行'),
            h('p', {}, `「${archiveAsk.title}」正在运行 ${archiveAsk.activity.length} 个任务。归档会先停止它们。`),
            archiveAsk.activity.length === 0 ? null : h('ul', {}, archiveAsk.activity.map((entry, index) => h('li', { key: index }, activityLabel(entry)))),
            h('div', { className: 'dsh-td-ws-dialog-actions' },
              h('button', { type: 'button', className: 'is-primary', 'data-td-archive-stop': '', onClick: () => { void stopAndArchive() } }, '停止任务并归档'),
              h('button', { type: 'button', 'data-td-archive-cancel': '', onClick: () => setArchiveAsk(null) }, '取消'),
            ),
          ),
          wsAskDelete === null ? null : h('div', {
            className: 'dsh-td-ws-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '移除工作区',
            'data-td-workspace-delete-dialog': wsAskDelete.workspaceId,
          },
            h('h2', {}, '移除工作区登记？'),
            h('p', {}, `「${wsAskDelete.title}」只会从列表里移除；目录、文件与会话都保留。`),
            h('div', { className: 'dsh-td-ws-dialog-actions' },
              h('button', { type: 'button', className: 'is-primary', 'data-td-workspace-delete-confirm': '', onClick: () => { void deleteWorkspace() } }, '移除登记'),
              h('button', { type: 'button', 'data-td-workspace-delete-cancel': '', onClick: () => setWsAskDelete(null) }, '取消'),
            ),
          ),
          canvasAskDelete === null ? null : h('div', {
            className: 'dsh-td-ws-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '删除画布',
            'data-td-canvas-delete-dialog': canvasAskDelete.id,
          },
            h('h2', {}, '删除画布？'),
            h('p', {}, `「${canvasAskDelete.name}」里的节点和本地证据投影会一起删除。dsh 会话与 registry 不受影响，删了不能恢复。`),
            h('div', { className: 'dsh-td-ws-dialog-actions' },
              h('button', { type: 'button', className: 'is-danger', 'data-td-canvas-delete-confirm': '', onClick: () => { void deleteCanvas() } }, '删除画布'),
              h('button', { type: 'button', 'data-td-canvas-delete-cancel': '', onClick: () => setCanvasAskDelete(null) }, '取消'),
            ),
          ),
        )
      }
      // The shipped WorkspaceBrowser owns this single slot at priority 0; a
      // lower priority shadows it (the lowest priority renders).
      ctx.slots.inject('sidebar.workspaces', () => {
        try {
          return ctx.slots.register({
            name: 'sidebar.workspaces',
            priority: -100,
            locale: WB_NS,
            inject: () => ({
              projects: { ready: () => bridgeReady },
              openSession,
              currentSession,
            }),
          }, WorkbenchWorkspaces)
        } catch (error) {
          console.error('[dsh-thoughtdag] sidebar.workspaces shadow failed; keeping the host browser:', error)
          return () => {}
        }
      })

      // Workbench-first, same per-load default as the old canvas. dsh keeps
      // panel selection transient and restores the chat on reload.
      if (new URLSearchParams(location.search).get('tdPanel') !== 'off' &&
          typeof ctx.layout.selectPanel === 'function') {
        let tries = 0
        const openDefault = () => {
          try {
            ctx.layout.selectPanel(WORKBENCH_PANEL_ID)
          } catch {
            if (tries++ < 20) window.setTimeout(openDefault, 50)
          }
        }
        window.setTimeout(openDefault, 0)
      }

      window.setTimeout(() => {
        if (!registered) console.warn('[dsh-thoughtdag] native workbench did not reach the sidebar panel list')
      }, 2500)
    }

    return module.exports
  },
})
