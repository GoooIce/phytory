/**
 * Sidebar Shell, Workspace/Session Tree, Welcome Notice & Theme/Presentation Controller.
 *
 * Submodules (all public symbols re-exported here for backwards compatibility):
 * - `./sidebar-locale.mjs`     — constants, `WORKBENCH_LOCALE_DICTS`, `tWorkbench`, rebranding, untitled-session meta
 * - `./sidebar-pure.mjs`       — 3-theme sync, Presentation Mode transitions, archive/search/filtering pure helpers
 * - `./sidebar-primitives.mjs` — `SidebarIcon`, `WorkbenchIcon`, `renderBrandVectorSvg`, `BoundaryConfirmDialog`
 *
 * Internal regions inside `createSidebarShellComponents(...)`:
 * 1. Brand & NativeWorkbenchPage  2. Bridge/Session navigation helpers  3. CanvasSidebar
 * 4. WorkbenchWorkspaces (switcher, search, canvases, sessions, dialogs)  5. PhytoryWelcomeNotice
 */

import { createFloatingPopover } from './floating-popover.mjs'
import { WORKBENCH_PANEL_ID } from './host-bridge.mjs'
import { describeError } from './model-connection.mjs'
import {
  BRAND_DOC_TITLE,
  CANVAS_FOLD_LIMIT,
  PHYTORY_LOCALE_KEY,
  PHYTORY_THEME_KEY,
  SESSION_PAGE_SIZE,
  SIDEBAR_NOTE_DISMISS_MS,
  SIDEBAR_SECTIONS_KEY,
  WB_NS,
  WELCOME_NOTICE_ACK_FIELD,
  WELCOME_NOTICE_SETTINGS_NS,
  WELCOME_NOTICE_VERSION,
  WORKBENCH_LOCALE_DICTS,
  cwdMatchesWorkspace,
  formatSidebarUntitledSessionMeta,
  formatWorkbenchText,
  isSidebarSystemPath,
  isTemporaryDirectoryPath,
  normalizeFsPath,
  normalizeHostWorkbenchLocale,
  rebrandUpstreamLocaleDicts,
  tWorkbench as defaultTWorkbench,
} from './sidebar-locale.mjs'
import { createSidebarPrimitives } from './sidebar-primitives.mjs'
import {
  NARROW_DESKTOP_MAX_WIDTH,
  NARROW_DESKTOP_MEDIA_QUERY,
  applyHostPhytoryTheme,
  computePresentationCollapseTransition,
  computeResponsiveSidebarTransition,
  extractArchiveActivity,
  filterSidebarProjectsAndSessions,
  formatActivityLabel,
  isNarrowDesktopViewport,
  isSessionContentSearchDisabledError,
  normalizePhytoryTheme,
  readSidebarSectionsState,
  resolveActiveSessionModeId,
  resolveSessionTimeBucket,
  sessionRowActive,
  shouldAutoCollapseForPresentation,
  writeSidebarSectionsState,
} from './sidebar-pure.mjs'

export {
  BRAND_DOC_TITLE,
  CANVAS_FOLD_LIMIT,
  NARROW_DESKTOP_MAX_WIDTH,
  NARROW_DESKTOP_MEDIA_QUERY,
  PHYTORY_LOCALE_KEY,
  PHYTORY_THEME_KEY,
  SESSION_PAGE_SIZE,
  SIDEBAR_NOTE_DISMISS_MS,
  SIDEBAR_SECTIONS_KEY,
  WB_NS,
  WELCOME_NOTICE_ACK_FIELD,
  WELCOME_NOTICE_SETTINGS_NS,
  WELCOME_NOTICE_VERSION,
  WORKBENCH_LOCALE_DICTS,
  applyHostPhytoryTheme,
  computePresentationCollapseTransition,
  computeResponsiveSidebarTransition,
  createSidebarPrimitives,
  cwdMatchesWorkspace,
  extractArchiveActivity,
  filterSidebarProjectsAndSessions,
  formatActivityLabel,
  formatSidebarUntitledSessionMeta,
  formatWorkbenchText,
  isNarrowDesktopViewport,
  isSessionContentSearchDisabledError,
  isSidebarSystemPath,
  isTemporaryDirectoryPath,
  normalizeFsPath,
  normalizeHostWorkbenchLocale,
  normalizePhytoryTheme,
  readSidebarSectionsState,
  rebrandUpstreamLocaleDicts,
  resolveActiveSessionModeId,
  resolveSessionTimeBucket,
  sessionRowActive,
  shouldAutoCollapseForPresentation,
  defaultTWorkbench as tWorkbench,
  writeSidebarSectionsState,
}

export function createSidebarShellComponents({
  React,
  ctx,
  hostBridge,
  loadWorkbench,
  bridgeReady,
  tWorkbench = defaultTWorkbench,
  FloatingPopover: ProvidedFloatingPopover = null,
  workbenchPanelId = WORKBENCH_PANEL_ID,
  workbenchDevOrigin = null,
  env = {},
}) {
  const h = React.createElement
  const {
    win = null,
    doc = null,
    storage = null,
    ReactDOM = null,
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    CustomEventCtor = typeof CustomEvent === 'function' ? CustomEvent : null,
    AbortControllerCtor = typeof AbortController === 'function' ? AbortController : null,
    requestAnimationFrameFn = typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame.bind(globalThis) : null,
    cssEscape = typeof globalThis.CSS?.escape === 'function' ? globalThis.CSS.escape.bind(globalThis.CSS) : null,
  } = env

  const FloatingPopover = ProvidedFloatingPopover
    ?? createFloatingPopover({ React, ReactDOM, doc, win, requestAnimationFrameFn }).FloatingPopover

  const {
    SidebarIcon,
    WorkbenchIcon,
    renderBrandVectorSvg,
    BoundaryConfirmDialog,
  } = createSidebarPrimitives({ React, win, tWorkbench })

  const setTimer = (fn, ms) => (typeof win?.setTimeout === 'function' ? win.setTimeout(fn, ms) : setTimeout(fn, ms))
  const clearTimer = (id) => (typeof win?.clearTimeout === 'function' ? win.clearTimeout(id) : clearTimeout(id))
  const formatText = (key, params = {}) => formatWorkbenchText(tWorkbench, key, params)

  // --- 1. Brand & NativeWorkbenchPage ----------------------------------------

  const useBrand = () => {
    const [brand, setBrand] = React.useState(null)
    React.useEffect(() => {
      let active = true
      loadWorkbench().then(module => { if (active) setBrand(module.BRAND) }).catch(() => {})
      return () => { active = false }
    }, [])
    return brand
  }

  const BrandMark = ({ size = 28, omitTitle = false }) => {
    const brand = useBrand()
    const [lightImgLoaded, setLightImgLoaded] = React.useState(false)
    const imgRef = React.useRef(null)
    React.useEffect(() => {
      const node = imgRef.current
      if (node && node.complete && node.naturalWidth > 0) setLightImgLoaded(true)
    }, [brand?.assets?.mark])

    const label = brand?.displayName || 'Phytory'
    if (!brand) {
      return h(
        'span',
        { className: 'dsh-td-brand-mark', style: { width: `${size}px`, height: `${size}px` } },
        renderBrandVectorSvg({ size, omitTitle, label }),
      )
    }
    const imgProps = {
      ref: imgRef,
      className: 'dsh-td-brand-mark-light',
      src: brand.assets.mark,
      alt: brand.displayName,
      width: size,
      height: size,
      draggable: false,
      'data-phytory-mark': '',
      onLoad: () => setLightImgLoaded(true),
      onError: () => setLightImgLoaded(false),
    }
    if (!omitTitle) imgProps.title = brand.displayName
    return h(
      'span',
      {
        className: 'dsh-td-brand-mark' + (lightImgLoaded ? ' is-light-img-loaded' : ''),
        style: { width: `${size}px`, height: `${size}px` },
      },
      h('img', imgProps),
      renderBrandVectorSvg({ size, omitTitle, label }),
    )
  }

  const BrandName = () => {
    const brand = useBrand()
    return brand ? h(React.Fragment, null, brand.name, h('small', { lang: 'zh-CN' }, brand.chineseName)) : '…'
  }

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
        if (cancelled || !ref.current || !doc) return
        const failure = doc.createElement('div')
        failure.className = 'dsh-td-native-workbench-error'
        failure.setAttribute('data-native-workbench-error', '')
        failure.textContent = formatText('nativeWorkbenchLoadFailed', {
          error: error instanceof Error ? error.message : String(error),
        })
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

  // --- 2. Bridge & Session Navigation Helpers --------------------------------

  const selectWorkbenchPanel = () => {
    try { ctx.layout?.selectPanel?.(workbenchPanelId) } catch { /* host has no panel mode */ }
  }

  const openCanvasWorkbench = ({ bridge = null, selectBeforeLoad = false, onSuccess, onError } = {}) => {
    if (selectBeforeLoad) selectWorkbenchPanel()
    if (typeof bridge?.openCanvas === 'function') {
      try {
        bridge.openCanvas()
        if (!selectBeforeLoad) selectWorkbenchPanel()
        onSuccess?.()
      } catch (error) {
        onError?.(describeError(error))
      }
      return
    }
    void loadWorkbench().then(({ sidebarBridge }) => {
      if (typeof sidebarBridge?.openCanvas !== 'function') {
        throw new Error('Workbench canvas bridge unavailable')
      }
      sidebarBridge.openCanvas()
      if (!selectBeforeLoad) selectWorkbenchPanel()
      onSuccess?.()
    }).catch((error) => {
      onError?.(describeError(error))
    })
  }

  const openSessionWorkbench = (sessionId, options = {}, { bridge = null, onSuccess, onError } = {}) => {
    selectWorkbenchPanel()
    if (typeof bridge?.openSessionMode === 'function') {
      try {
        bridge.openSessionMode(sessionId, options)
        onSuccess?.()
      } catch (error) {
        onError?.(describeError(error))
      }
      return
    }
    void loadWorkbench().then(({ sidebarBridge }) => {
      if (typeof sidebarBridge?.openSessionMode !== 'function') {
        throw new Error('Workbench session mode bridge unavailable')
      }
      sidebarBridge.openSessionMode(sessionId, options)
      onSuccess?.()
    }).catch((error) => {
      onError?.(describeError(error))
    })
  }

  const syncWorkspaceFilterToWorkbench = (workspaceId, bridge = null) => {
    if (typeof bridge?.setWorkspaceFilter === 'function') {
      try { bridge.setWorkspaceFilter(workspaceId) } catch { /* ignore */ }
      return
    }
    void loadWorkbench().then(({ sidebarBridge }) => {
      if (typeof sidebarBridge?.setWorkspaceFilter === 'function') {
        sidebarBridge.setWorkspaceFilter(workspaceId)
      }
    }).catch(() => {})
  }

  const createNewSessionInScope = async ({
    workspace = null,
    workspaceId = null,
    bridge = null,
    onError = null,
  } = {}) => {
    const explicitWsId = typeof workspace?.workspaceId === 'string' && workspace.workspaceId.trim()
      ? workspace.workspaceId.trim()
      : (typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null)
    const wsSnapshot = ctx.workspaces?.list?.getSnapshot?.()
    const wsItems = Array.isArray(wsSnapshot?.items) ? wsSnapshot.items : []
    const fallbackDefaultId = typeof hostBridge?.researchMaterials?.getDefaultWorkspaceId === 'function'
      ? hostBridge.researchMaterials.getDefaultWorkspaceId()
      : null
    let resolvedWorkspace = workspace
      ?? (explicitWsId
        ? (wsItems.find((ws) => ws?.workspaceId === explicitWsId) ?? null)
        : (fallbackDefaultId
          ? (wsItems.find((ws) => ws?.workspaceId === fallbackDefaultId) ?? null)
          : (wsItems[0] ?? null)))
    if (
      !resolvedWorkspace
      && !explicitWsId
      && wsSnapshot?.phase === 'ready'
      && wsItems.length === 0
      && typeof hostBridge?.researchMaterials?.initializeDefault === 'function'
    ) {
      resolvedWorkspace = await hostBridge.researchMaterials.initializeDefault().catch(() => null)
    }
    const resolvedWsId = typeof resolvedWorkspace?.workspaceId === 'string' && resolvedWorkspace.workspaceId.trim()
      ? resolvedWorkspace.workspaceId.trim()
      : (explicitWsId ?? fallbackDefaultId)
    const resolvedCwd = typeof resolvedWorkspace?.path === 'string' && resolvedWorkspace.path.trim()
      ? resolvedWorkspace.path
      : null
    let newSessionId = null
    if (typeof ctx.sessions?.create === 'function') {
      const created = await Promise.resolve(ctx.sessions.create({
        ...(resolvedWsId ? { workspaceId: resolvedWsId } : {}),
        ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
      }))
      newSessionId = typeof created === 'string'
        ? created
        : (typeof created?.sessionId === 'string' ? created.sessionId : (typeof created?.id === 'string' ? created.id : null))
    }
    openSessionWorkbench(
      newSessionId,
      {
        workspaceId: resolvedWsId,
        createNew: !newSessionId,
      },
      { bridge, onError },
    )
    return newSessionId
  }

  // --- 3. CanvasSidebar ------------------------------------------------------

  const CanvasSidebar = ({ collapsed, usePanelInfo, renderSlot }) => {
    const activePanel = usePanelInfo((info) => info.activePanelId)
    const toggleRef = React.useRef(null)
    const collapsedRef = React.useRef(collapsed)
    collapsedRef.current = collapsed
    const sidebarBridgeRef = React.useRef(null)
    const stagePresentingRef = React.useRef(false)
    const collapsedBeforePresentationRef = React.useRef(null)
    const narrowViewportRef = React.useRef(null)
    const autoCollapsedByNarrowRef = React.useRef(false)
    const userOverrodeNarrowRef = React.useRef(false)
    const suppressCollapsedFocusRef = React.useRef(false)
    const pendingSearchFocusRef = React.useRef(false)
    const quickNewBusyRef = React.useRef(false)
    const [toolsOpen, setToolsOpen] = React.useState(false)
    const [homeError, setHomeError] = React.useState(null)
    const [railMode, setRailMode] = React.useState({
      route: 'canvas',
      workspaceId: null,
      workspaceFilter: '',
      settingsCategory: null,
      settingsSection: null,
    })

    const readPanels = () => ctx.slots.entriesOfSlot('sidebar.panellist')
      .map(({ options }) => ({
        id: options.id,
        order: options.order ?? 0,
        label: typeof options.label === 'function' ? options.label() : options.label ?? options.id,
      }))
      .filter((panel) => panel.id !== workbenchPanelId)
      .sort((a, b) => a.order - b.order)
    const [panels, setPanels] = React.useState(readPanels)

    const focusSearchInput = () => {
      const input = doc?.getElementById?.('td-sidebar-search')
        ?? doc?.querySelector?.('[data-td-workspaces-search]')
      if (input && typeof input.focus === 'function') {
        input.focus()
        if (typeof input.select === 'function') input.select()
      }
    }

    const focusSidebarSearchInput = React.useCallback(() => {
      if (collapsedRef.current) {
        if (narrowViewportRef.current === true) {
          userOverrodeNarrowRef.current = true
          autoCollapsedByNarrowRef.current = false
        }
        pendingSearchFocusRef.current = true
        suppressCollapsedFocusRef.current = false
        ctx.layout.toggleSidebar()
        return
      }
      focusSearchInput()
    }, [])

    React.useEffect(() => {
      if (!collapsed) {
        if (pendingSearchFocusRef.current) {
          pendingSearchFocusRef.current = false
          focusSearchInput()
        }
        return
      }
      if (suppressCollapsedFocusRef.current) {
        suppressCollapsedFocusRef.current = false
        return
      }
      toggleRef.current?.focus()
    }, [collapsed])

    React.useEffect(() => {
      let alive = true
      bridgeReady.then((bridge) => {
        if (!alive || !bridge) return
        sidebarBridgeRef.current = bridge
        if (typeof bridge.setSidebarCollapsed === 'function') {
          bridge.setSidebarCollapsed(Boolean(collapsedRef.current))
        }
      }).catch(() => {})
      return () => {
        alive = false
        sidebarBridgeRef.current = null
      }
    }, [])

    React.useEffect(() => {
      const bridge = sidebarBridgeRef.current
      if (bridge && typeof bridge.setSidebarCollapsed === 'function') {
        bridge.setSidebarCollapsed(Boolean(collapsed))
      }
    }, [collapsed])

    React.useEffect(() => {
      let alive = true
      let offSearchFocus = () => {}
      const onWindowSearchFocus = () => {
        if (alive) focusSidebarSearchInput()
      }
      if (typeof win?.addEventListener === 'function') {
        win.addEventListener('wb-focus-sidebar-search', onWindowSearchFocus)
      }
      bridgeReady.then((bridge) => {
        if (!alive || !bridge || typeof bridge.subscribeSidebarSearchFocus !== 'function') return
        offSearchFocus = bridge.subscribeSidebarSearchFocus(() => {
          if (alive) focusSidebarSearchInput()
        }) || (() => {})
      }).catch(() => {})
      return () => {
        alive = false
        offSearchFocus()
        if (typeof win?.removeEventListener === 'function') {
          win.removeEventListener('wb-focus-sidebar-search', onWindowSearchFocus)
        }
      }
    }, [focusSidebarSearchInput])

    React.useEffect(() => {
      let alive = true
      let offMode = () => {}
      bridgeReady.then((bridge) => {
        if (!alive || !bridge) return
        const syncStagePresentation = () => {
          if (!alive) return
          try {
            const mode = typeof bridge.readWorkbenchMode === 'function' ? bridge.readWorkbenchMode() : null
            if (mode && typeof mode === 'object') {
              setRailMode({
                route: typeof mode.route === 'string' && mode.route ? mode.route : 'canvas',
                workspaceId: typeof mode.workspaceId === 'string' ? mode.workspaceId : null,
                workspaceFilter: typeof mode.workspaceFilter === 'string' ? mode.workspaceFilter : '',
                settingsCategory: typeof mode.settingsCategory === 'string' ? mode.settingsCategory : null,
                settingsSection: typeof mode.settingsSection === 'string' ? mode.settingsSection : null,
              })
            }
            const nextPresenting = shouldAutoCollapseForPresentation(mode)
            const prevBeforePresentation = collapsedBeforePresentationRef.current
            const keepCollapsedForNarrow = Boolean(
              narrowViewportRef.current === true && !userOverrodeNarrowRef.current,
            )
            const transition = computePresentationCollapseTransition({
              wasPresenting: stagePresentingRef.current,
              nextPresenting,
              currentCollapsed: collapsedRef.current,
              collapsedBeforePresentation: prevBeforePresentation,
              keepCollapsedForNarrow,
            })
            if (stagePresentingRef.current && !nextPresenting && keepCollapsedForNarrow && prevBeforePresentation === false && collapsedRef.current === true) {
              autoCollapsedByNarrowRef.current = true
            }
            stagePresentingRef.current = transition.stagePresenting
            collapsedBeforePresentationRef.current = transition.collapsedBeforePresentation
            if (transition.action === 'collapse') {
              suppressCollapsedFocusRef.current = transition.suppressFocus
              ctx.layout.toggleSidebar()
            } else if (transition.action === 'restore') {
              ctx.layout.toggleSidebar()
            }
          } catch { /* ignore */ }
        }
        syncStagePresentation()
        if (typeof bridge.subscribeWorkbenchMode === 'function') {
          offMode = bridge.subscribeWorkbenchMode(syncStagePresentation) || (() => {})
        }
      }).catch(() => {})
      return () => {
        alive = false
        offMode()
      }
    }, [])

    React.useEffect(() => {
      if (!win) return undefined
      const syncNarrowViewport = (explicitMatches) => {
        const nextNarrow = typeof explicitMatches === 'boolean'
          ? explicitMatches
          : isNarrowDesktopViewport(win)
        const transition = computeResponsiveSidebarTransition({
          wasNarrow: narrowViewportRef.current,
          nextNarrow,
          currentCollapsed: collapsedRef.current,
          autoCollapsedByNarrow: autoCollapsedByNarrowRef.current,
          userOverrodeNarrow: userOverrodeNarrowRef.current,
          stagePresenting: stagePresentingRef.current,
        })
        narrowViewportRef.current = transition.isNarrow
        autoCollapsedByNarrowRef.current = transition.autoCollapsedByNarrow
        userOverrodeNarrowRef.current = transition.userOverrodeNarrow
        if (transition.action === 'collapse') {
          suppressCollapsedFocusRef.current = transition.suppressFocus
          ctx.layout.toggleSidebar()
        } else if (transition.action === 'restore') {
          ctx.layout.toggleSidebar()
        }
      }

      let mql = null
      const onMediaChange = (event) => syncNarrowViewport(typeof event?.matches === 'boolean' ? event.matches : undefined)
      const onResize = () => syncNarrowViewport()

      try {
        if (typeof win.matchMedia === 'function') {
          mql = win.matchMedia(NARROW_DESKTOP_MEDIA_QUERY)
          if (typeof mql?.addEventListener === 'function') {
            mql.addEventListener('change', onMediaChange)
          } else if (typeof mql?.addListener === 'function') {
            mql.addListener(onMediaChange)
          }
        }
      } catch { /* ignore */ }
      if (typeof win.addEventListener === 'function') {
        win.addEventListener('resize', onResize)
      }

      syncNarrowViewport(typeof mql?.matches === 'boolean' ? mql.matches : undefined)

      return () => {
        try {
          if (typeof mql?.removeEventListener === 'function') {
            mql.removeEventListener('change', onMediaChange)
          } else if (typeof mql?.removeListener === 'function') {
            mql.removeListener(onMediaChange)
          }
        } catch { /* ignore */ }
        if (typeof win.removeEventListener === 'function') {
          win.removeEventListener('resize', onResize)
        }
      }
    }, [])

    React.useEffect(() => {
      const getThemeService = () => (typeof ctx.get === 'function' ? ctx.get('theme') : null) ?? ctx.theme
      const applyTheme = (rawTheme) => applyHostPhytoryTheme(rawTheme, { doc, getThemeService })
      try {
        applyTheme(storage?.getItem?.(PHYTORY_THEME_KEY))
      } catch {
        applyTheme('archival-light')
      }
      let alive = true
      let offTheme = () => {}
      bridgeReady.then((bridge) => {
        if (!alive || !bridge) return
        if (typeof bridge.readTheme === 'function') {
          applyTheme(bridge.readTheme())
        }
        if (typeof bridge.subscribeTheme === 'function') {
          offTheme = bridge.subscribeTheme((nextTheme) => {
            if (alive) applyTheme(nextTheme)
          }) || (() => {})
        }
      }).catch(() => {})
      const onStorage = (event) => {
        if (event.key === PHYTORY_THEME_KEY) {
          applyTheme(event.newValue)
        }
      }
      win?.addEventListener?.('storage', onStorage)
      return () => {
        alive = false
        offTheme()
        win?.removeEventListener?.('storage', onStorage)
      }
    }, [])

    React.useEffect(() => {
      const sync = () => setPanels(readPanels())
      const offPanels = ctx.slots.subscribe('sidebar.panellist', sync)
      const offLocale = ctx.locale.subscribe(sync)
      sync()
      return () => { offPanels(); offLocale() }
    }, [])

    const toggle = () => {
      if (narrowViewportRef.current === true) {
        userOverrodeNarrowRef.current = true
        autoCollapsedByNarrowRef.current = false
      }
      suppressCollapsedFocusRef.current = false
      toggleRef.current?.focus()
      ctx.layout.toggleSidebar()
    }
    const returnToCanvas = () => {
      setHomeError(null)
      openCanvasWorkbench({ onError: setHomeError })
    }
    const returnToWorkbench = () => {
      setHomeError(null)
      selectWorkbenchPanel()
    }
    const isWorkbenchActive = activePanel === workbenchPanelId
    const showReturnBar = !isWorkbenchActive && !collapsed
    const quickNewMode = railMode.route === 'session' ? 'session' : 'canvas'
    const quickNewLabel = tWorkbench(quickNewMode === 'session' ? 'newSession' : 'newCanvas')
    const handleRailQuickNew = async () => {
      if (quickNewBusyRef.current) return
      quickNewBusyRef.current = true
      setHomeError(null)
      try {
        const bridge = await bridgeReady
        const liveMode = typeof bridge?.readWorkbenchMode === 'function' ? bridge.readWorkbenchMode() : railMode
        if (liveMode?.route === 'session') {
          const rawWsId = (typeof liveMode.workspaceFilter === 'string' && liveMode.workspaceFilter.trim())
            || (typeof liveMode.workspaceId === 'string' && liveMode.workspaceId.trim())
            || null
          await createNewSessionInScope({
            workspaceId: rawWsId,
            bridge,
            onError: setHomeError,
          })
        } else {
          if (typeof bridge?.createProject !== 'function') {
            throw new Error('Workbench canvas bridge unavailable')
          }
          const rawWsId = (typeof liveMode?.workspaceFilter === 'string' && liveMode.workspaceFilter.trim()) || ''
          const createdId = await Promise.resolve(
            rawWsId ? bridge.createProject(undefined, { workspaceId: rawWsId }) : bridge.createProject(),
          )
          if (typeof createdId === 'string' && createdId !== '') {
            selectWorkbenchPanel()
          }
        }
      } catch (error) {
        setHomeError(describeError(error))
      } finally {
        quickNewBusyRef.current = false
      }
    }

    const brandContent = [
      h(
        'span',
        { key: 'mark', className: 'dsh-td-sidebar-mark' },
        renderSlot('sidebar.brand.mark', { size: 28, omitTitle: true }, { fallback: h(BrandMark, { size: 28, omitTitle: true }) }),
      ),
      h(
        'span',
        { key: 'wordmark', className: 'dsh-td-sidebar-wordmark', hidden: collapsed },
        renderSlot('sidebar.brand.name', {}, { fallback: h(BrandName) }),
      ),
    ]

    return h(
      'aside',
      {
        className: 'dsh-td-sidebar' + (collapsed ? ' is-collapsed' : ''),
        'aria-label': tWorkbench('navigation'),
        'data-td-sidebar': '',
        'data-td-sidebar-collapsed': String(collapsed),
      },
      h(
        'div',
        { className: 'dsh-td-sidebar-brand' },
        showReturnBar
          ? h(
            'div',
            {
              className: 'dsh-td-sidebar-brand-identity',
              'data-td-sidebar-brand-identity': '',
            },
            ...brandContent,
          )
          : h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-sidebar-brand-btn',
              'data-td-sidebar-brand-home': '',
              'aria-label': tWorkbench('home'),
              title: tWorkbench('home'),
              onClick: isWorkbenchActive ? returnToCanvas : returnToWorkbench,
            },
            ...brandContent,
          ),
        h(
          'button',
          {
            ref: toggleRef,
            type: 'button',
            className: 'dsh-td-sidebar-icon',
            'aria-label': tWorkbench(collapsed ? 'expand' : 'collapse'),
            title: tWorkbench(collapsed ? 'expand' : 'collapse'),
            'aria-expanded': !collapsed,
            'data-td-sidebar-toggle': '',
            onClick: toggle,
          },
          h(SidebarIcon, { name: collapsed ? 'expand' : 'collapse' }),
          renderSlot('sidebar.toggle.badge', {}),
        ),
      ),
      showReturnBar
        ? h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-sidebar-return',
            'data-td-sidebar-return': '',
            title: tWorkbench('home'),
            onClick: returnToWorkbench,
          },
          h(SidebarIcon, { name: 'arrowLeft', size: 15 }),
          h('span', {}, tWorkbench('home')),
        )
        : null,
      h(
        'div',
        { className: 'dsh-td-sidebar-rail-actions', hidden: !collapsed },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-sidebar-icon',
            'aria-label': `${tWorkbench('search')} (⌘K)`,
            title: `${tWorkbench('search')} (⌘K)`,
            'data-td-sidebar-rail-search': '',
            onClick: focusSidebarSearchInput,
          },
          h(SidebarIcon, { name: 'search', size: 17 }),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-sidebar-icon',
            'aria-label': quickNewLabel,
            title: quickNewLabel,
            'data-td-sidebar-quick-new': '',
            'data-td-quick-new-mode': quickNewMode,
            onClick: () => { void handleRailQuickNew() },
          },
          h(SidebarIcon, { name: 'plus', size: 18 }),
        ),
      ),
      homeError ? h('p', { role: 'alert', className: 'dsh-td-ws-note is-error' }, homeError) : null,
      h(
        'div',
        { className: 'dsh-td-sidebar-browser', hidden: collapsed },
        renderSlot('sidebar.workspaces', {
          wide: true,
          expandSidebar: toggle,
          isWorkbenchActive,
        }),
      ),
      h(
        'div',
        { className: 'dsh-td-sidebar-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-sidebar-icon',
            hidden: !collapsed,
            'aria-label': tWorkbench('tools'),
            title: tWorkbench('tools'),
            'data-td-sidebar-rail-tools': '',
            onClick: () => { setToolsOpen(true); toggle() },
          },
          h(SidebarIcon, { name: 'tools' }),
        ),
        h(
          'details',
          {
            className: 'dsh-td-sidebar-disclosure',
            hidden: collapsed,
            open: toolsOpen,
            'data-td-tools': '',
            onToggle: (event) => setToolsOpen(event.currentTarget.open),
          },
          h(
            'summary',
            {},
            h(SidebarIcon, { name: 'tools', size: 16 }),
            tWorkbench('tools'),
            h('span', { className: 'dsh-td-chevron' }, h(SidebarIcon, { name: 'chevron', size: 14 })),
          ),
          panels.map((panel) => h(
            'button',
            {
              key: panel.id,
              type: 'button',
              className: 'dsh-td-sidebar-panel',
              'aria-label': panel.label,
              'data-td-host-panel': panel.id,
              'aria-current': activePanel === panel.id ? 'page' : undefined,
              onClick: () => ctx.layout.selectPanel(panel.id),
            },
            renderSlot('sidebar.panellist', { size: 16, active: activePanel === panel.id }, { only: panel.id }),
            panel.label,
          )),
        ),
        h(
          'div',
          { className: 'dsh-td-sidebar-account' },
          renderSlot('sidebar.settings', { wide: !collapsed }),
          renderSlot('sidebar.footer.action', { wide: !collapsed }),
        ),
      ),
    )
  }

  // --- 4. WorkbenchWorkspaces ------------------------------------------------

  const WorkbenchWorkspaces = (props) => {
    const {
      wide,
      expandSidebar,
      useSessions,
      useWorkspaces,
      projects: projectBridge,
      openSession: openHostSession,
      currentSession: readCurrentSession,
      isWorkbenchActive = true,
      workspaceManagementOpen,
      onWorkspaceManagementOpenChange,
    } = props

    const sessionState = useSessions((state) => state)
    const workspaceState = useWorkspaces((state) => state)
    const [searchQuery, setSearchQuery] = React.useState('')
    const initialSectionsRef = React.useRef(null)
    if (initialSectionsRef.current === null) {
      initialSectionsRef.current = readSidebarSectionsState(storage)
    }
    const [canvasesOpen, setCanvasesOpen] = React.useState(initialSectionsRef.current.canvasesOpen)
    const [sessionsOpen, setSessionsOpen] = React.useState(initialSectionsRef.current.sessionsOpen)
    const canvasesOpenRef = React.useRef(canvasesOpen)
    canvasesOpenRef.current = canvasesOpen
    const sessionsOpenRef = React.useRef(sessionsOpen)
    sessionsOpenRef.current = sessionsOpen
    const updateCanvasesOpen = (updater) => {
      setCanvasesOpen((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : Boolean(updater)
        canvasesOpenRef.current = next
        writeSidebarSectionsState(storage, { canvasesOpen: next, sessionsOpen: sessionsOpenRef.current })
        return next
      })
    }
    const updateSessionsOpen = (updater) => {
      setSessionsOpen((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : Boolean(updater)
        sessionsOpenRef.current = next
        writeSidebarSectionsState(storage, { canvasesOpen: canvasesOpenRef.current, sessionsOpen: next })
        return next
      })
    }
    const [canvasesExpanded, setCanvasesExpanded] = React.useState(false)
    const [sessionLimit, setSessionLimit] = React.useState(SESSION_PAGE_SIZE)
    const [workspaceFilter, setWorkspaceFilter] = React.useState('')
    const userSelectedWorkspaceFilterRef = React.useRef(false)
    const lastBridgeFilterRef = React.useRef('')
    const [workbenchMode, setWorkbenchMode] = React.useState({
      route: 'canvas',
      sessionId: null,
      workspaceId: null,
      workspaceFilter: '',
    })
    const [sessionActivities, setSessionActivities] = React.useState({})
    const [sessionError, setSessionError] = React.useState(null)
    const [sessionFilter, setSessionFilter] = React.useState('')
    const [associations, setAssociations] = React.useState({ status: 'loading', items: [], error: null })
    const [associationReload, setAssociationReload] = React.useState(0)
    const [projectState, setProjectState] = React.useState({ activeId: null, projects: [] })
    const [bridgeApi, setBridgeApi] = React.useState(null)
    const bridgeApiRef = React.useRef(null)
    bridgeApiRef.current = bridgeApi
    const [bridgeError, setBridgeError] = React.useState(null)
    const [canvasRenaming, setCanvasRenaming] = React.useState(null)
    const [canvasRenameBusy, setCanvasRenameBusy] = React.useState(false)
    const canvasRenameLock = React.useRef(false)
    const [canvasAskDelete, setCanvasAskDelete] = React.useState(null)
    const [canvasNote, setCanvasNote] = React.useState(null)
    const [unboundCanvasesOpen, setUnboundCanvasesOpen] = React.useState(false)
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
    const [wsManageOpen, setWsManageOpen] = React.useState(false)
    const [defaultWorkspaceId, setDefaultWorkspaceId] = React.useState(null)
    const wsSwitcherTriggerRef = React.useRef(null)
    const searchInputRef = React.useRef(null)
    const menuAnchorRefs = React.useRef(new Map())
    const getMenuAnchorRef = (key) => {
      let refObj = menuAnchorRefs.current.get(key)
      if (!refObj) {
        refObj = { current: null }
        menuAnchorRefs.current.set(key, refObj)
      }
      return refObj
    }

    React.useEffect(() => {
      let alive = true
      const loadDefault = () => {
        if (typeof fetchImpl !== 'function') return
        void fetchImpl('/thoughtdag/api/workbench/state/workspace-onboarding', { credentials: 'same-origin', cache: 'no-store' })
          .then(res => (res.ok ? res.json() : null))
          .then(data => {
            if (!alive || !data || typeof data !== 'object') return
            setDefaultWorkspaceId(typeof data.defaultWorkspaceId === 'string' && data.defaultWorkspaceId ? data.defaultWorkspaceId : null)
          })
          .catch(() => {})
      }
      loadDefault()
      const onChanged = (event) => {
        const nextId = event?.detail?.defaultWorkspaceId
        const normalized = typeof nextId === 'string' && nextId ? nextId : null
        setDefaultWorkspaceId(normalized)
        if (!userSelectedWorkspaceFilterRef.current) {
          const nextFilter = normalized ?? ''
          lastBridgeFilterRef.current = nextFilter
          setWorkspaceFilter(nextFilter)
          if (bridgeApiRef.current) {
            syncWorkspaceFilterToWorkbench(nextFilter, bridgeApiRef.current)
          }
        }
      }
      if (typeof win?.addEventListener === 'function') {
        win.addEventListener('wb-default-workspace-changed', onChanged)
      }
      return () => {
        alive = false
        if (typeof win?.removeEventListener === 'function') {
          win.removeEventListener('wb-default-workspace-changed', onChanged)
        }
      }
    }, [])

    React.useEffect(() => {
      if (canvasNote?.kind !== 'ok') return undefined
      const timer = setTimer(() => setCanvasNote(null), SIDEBAR_NOTE_DISMISS_MS)
      return () => clearTimer(timer)
    }, [canvasNote])

    React.useEffect(() => {
      if (rowNote?.kind !== 'ok') return undefined
      const timer = setTimer(() => setRowNote(null), SIDEBAR_NOTE_DISMISS_MS)
      return () => clearTimer(timer)
    }, [rowNote])

    React.useEffect(() => {
      if (wsNote?.kind !== 'ok') return undefined
      const timer = setTimer(() => setWsNote(null), SIDEBAR_NOTE_DISMISS_MS)
      return () => clearTimer(timer)
    }, [wsNote])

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
            if (alive) { setProjectState(snapshot); setBridgeError(null) }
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

    React.useEffect(() => {
      if (!bridgeApi) return undefined
      const syncMode = () => {
        if (typeof bridgeApi.readWorkbenchMode !== 'function') return
        try {
          const next = bridgeApi.readWorkbenchMode()
          if (!next || typeof next !== 'object') return
          setWorkbenchMode(next)
          const nextFilter = typeof next.workspaceFilter === 'string' ? next.workspaceFilter : ''
          if (nextFilter !== lastBridgeFilterRef.current) {
            lastBridgeFilterRef.current = nextFilter
            userSelectedWorkspaceFilterRef.current = true
            setWorkspaceFilter(nextFilter)
          }
        } catch { /* ignore */ }
      }
      syncMode()
      const offMode = typeof bridgeApi.subscribeWorkbenchMode === 'function'
        ? bridgeApi.subscribeWorkbenchMode(syncMode)
        : () => {}
      const syncSessionActivities = () => {
        if (typeof bridgeApi.readSessionActivities !== 'function') return
        try {
          const next = bridgeApi.readSessionActivities()
          if (next && typeof next === 'object') setSessionActivities(next)
        } catch { /* ignore */ }
      }
      syncSessionActivities()
      const offSessionActivities = typeof bridgeApi.subscribeSessionActivities === 'function'
        ? bridgeApi.subscribeSessionActivities(syncSessionActivities)
        : () => {}
      return () => {
        offMode?.()
        offSessionActivities?.()
      }
    }, [bridgeApi])

    const workspaceItemsForDefault = Array.isArray(workspaceState?.items) ? workspaceState.items : []
    const resolvedDefaultWorkspaceId = defaultWorkspaceId
      && workspaceItemsForDefault.some((ws) => ws?.workspaceId === defaultWorkspaceId)
      ? defaultWorkspaceId
      : ''

    React.useEffect(() => {
      if (!bridgeApi || userSelectedWorkspaceFilterRef.current) return
      if (!resolvedDefaultWorkspaceId) return
      if (lastBridgeFilterRef.current === resolvedDefaultWorkspaceId) return
      lastBridgeFilterRef.current = resolvedDefaultWorkspaceId
      syncWorkspaceFilterToWorkbench(resolvedDefaultWorkspaceId, bridgeApi)
    }, [bridgeApi, resolvedDefaultWorkspaceId])

    React.useEffect(() => {
      if (!bridgeApi) return undefined
      let alive = true
      let generation = 0
      const load = () => {
        const current = ++generation
        setAssociations(previous => ({ ...previous, status: 'loading', error: null }))
        Promise.resolve().then(() => bridgeApi.sessionAssociations()).then(items => {
          if (alive && current === generation) setAssociations({ status: 'ready', items, error: null })
        }).catch(error => {
          if (alive && current === generation) setAssociations(previous => ({ ...previous, status: 'error', error: describeError(error) }))
        })
      }
      load()
      const offProjects = bridgeApi.subscribe(load)
      const offAssociations = bridgeApi.subscribeSessionAssociations(load)
      return () => { alive = false; offProjects(); offAssociations() }
    }, [bridgeApi, associationReload])

    const prevCanvasRenameNavRef = React.useRef({
      activeId: projectState.activeId,
      route: workbenchMode.route,
    })
    React.useEffect(() => {
      const prev = prevCanvasRenameNavRef.current
      if (prev.activeId !== projectState.activeId || prev.route !== workbenchMode.route) {
        prevCanvasRenameNavRef.current = {
          activeId: projectState.activeId,
          route: workbenchMode.route,
        }
        setCanvasRenaming(null)
      }
    }, [projectState.activeId, workbenchMode.route])

    React.useEffect(() => {
      if (canvasRenaming === null || !doc) return undefined
      const targetId = canvasRenaming.id
      const onPointerDown = (event) => {
        if (canvasRenameLock.current) return
        const target = event?.target
        if (target && typeof target.closest === 'function' && target.closest('[data-td-canvas-rename-form]') !== null) return
        setCanvasRenaming(null)
      }
      const onKeyDown = (event) => {
        if (event?.key !== 'Escape' || event?.isComposing || canvasRenameLock.current) return
        event.preventDefault?.()
        setCanvasRenaming((current) => (current?.id === targetId ? null : current))
        if (typeof requestAnimationFrameFn === 'function') {
          requestAnimationFrameFn(() => {
            const escaped = typeof cssEscape === 'function' ? cssEscape(targetId) : targetId
            const row = doc.querySelector?.(`[data-td-project="${escaped}"]`)
            ;(row ?? doc.querySelector?.('[data-td-workspaces-search]'))?.focus?.()
          })
        }
      }
      doc.addEventListener?.('pointerdown', onPointerDown, true)
      doc.addEventListener?.('keydown', onKeyDown)
      return () => {
        doc.removeEventListener?.('pointerdown', onPointerDown, true)
        doc.removeEventListener?.('keydown', onKeyDown)
      }
    }, [canvasRenaming?.id])

    React.useEffect(() => {
      const trimmed = searchQuery.trim()
      if (trimmed === '') {
        setContent({ status: 'idle', items: [], hasMore: false, error: null })
        return undefined
      }
      const controller = AbortControllerCtor ? new AbortControllerCtor() : { signal: { aborted: false }, abort() { this.signal.aborted = true } }
      setContent({ status: 'loading', items: [], hasMore: false, error: null })
      const timer = setTimer(() => {
        const sessions = ctx.sessions
        if (sessions === null || sessions === undefined || typeof sessions.search !== 'function') {
          setContent({ status: 'error', items: [], hasMore: false, error: tWorkbench('contentSearchUnavailable') })
          return
        }
        Promise.resolve(sessions.search(trimmed, controller.signal)).then((result) => {
          if (controller.signal.aborted) return
          if (result !== null && result !== undefined && result.ok === false) {
            if (isSessionContentSearchDisabledError(result.error)) {
              setContent({ status: 'disabled', items: [], hasMore: false, error: null })
              return
            }
            throw result.error instanceof Error
              ? result.error
              : new Error(result.error?.message ?? tWorkbench('contentSearchFailed'))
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
          if (isSessionContentSearchDisabledError(error)) {
            setContent({ status: 'disabled', items: [], hasMore: false, error: null })
            return
          }
          setContent({ status: 'error', items: [], hasMore: false, error: describeError(error) })
        })
      }, 250)
      return () => {
        clearTimer(timer)
        controller.abort()
      }
    }, [searchQuery])

    React.useEffect(() => {
      setSessionLimit(SESSION_PAGE_SIZE)
    }, [workspaceFilter, defaultWorkspaceId, searchQuery, sessionFilter])

    React.useEffect(() => {
      setCanvasesExpanded(false)
    }, [workspaceFilter, defaultWorkspaceId])

    if (wide === false) {
      return h(
        'button',
        {
          type: 'button',
          className: 'dsh-td-ws-rail',
          title: tWorkbench('workspaces'),
          'aria-label': tWorkbench('workspaces'),
          'data-td-workspaces-rail': '',
          onClick: () => { try { expandSidebar?.() } catch { /* host has no rail */ } },
        },
        h(WorkbenchIcon, { size: 18 }),
      )
    }

    const sessionLabel = (session) => bridgeApi?.sessionLabel?.(session) ?? (session.title || session.id)
    let currentId = null
    try { currentId = readCurrentSession?.()?.id ?? null } catch { currentId = null }
    const activeSessionModeId = resolveActiveSessionModeId({
      isWorkbenchActive,
      route: workbenchMode.route,
      workbenchSessionId: workbenchMode.sessionId,
    })

    const filtered = filterSidebarProjectsAndSessions({
      projects: projectState.projects ?? [],
      sessions: sessionState,
      workspaces: workspaceState?.items ?? [],
      defaultWorkspaceId,
      workspaceFilter,
      userSelectedWorkspaceFilter: userSelectedWorkspaceFilterRef.current,
      searchQuery,
      sessionFilter,
      associations,
      pinnedSessionIds: workspaceState?.pinnedSessionIds ?? [],
      archivedSessionIds: workspaceState?.archivedSessionIds ?? [],
      currentSessionId: currentId,
      activeSessionModeId,
      sessionLimit,
      sessionLabel,
    })

    const {
      workspaceItems,
      effectiveWorkspaceFilter,
      selectedWorkspace,
      needle,
      projectRows,
      unboundProjectRows,
      archivedCanvasRows,
      allAssociatedIds,
      scopedAssociations,
      pinned,
      pinnedRows,
      restRows,
      visibleRest,
      archivedRows,
      visibleArchived,
      unavailableAssociations,
      inScope,
    } = filtered

    const filterProjects = new Map((projectState.projects ?? []).map(project => [project.id, { ...project, lifecycle: project.archived ? 'archived' : 'active' }]))
    for (const association of associations.items) {
      if (!filterProjects.has(association.projectId)) {
        filterProjects.set(association.projectId, {
          id: association.projectId,
          name: association.projectName,
          lifecycle: association.lifecycle,
        })
      }
    }
    const lifecycleLabel = lifecycle => (
      lifecycle === 'archived' ? tWorkbench('lifecycleArchivedCanvas')
        : lifecycle === 'deleted' ? tWorkbench('lifecycleDeletedCanvas')
          : lifecycle === 'unknown' ? tWorkbench('lifecycleUnknownCanvas') : ''
    )
    const filterProject = filterProjects.get(sessionFilter)
    const contentItems = content.items.filter(item => inScope(item?.sessionId))
    const canReference = bridgeError === null
      && projectState.source === 'project'
      && projectState.readOnly === false
      && !projectState.switchingProject
      && projectState.projects?.some(project => project.id === projectState.activeId && !project.archived)

    const resolveWorkspaceForSession = (sessionId) => {
      const row = sessionState?.byId?.[sessionId]
      const matched = workspaceItems.find((ws) => (
        (ws.sessionIds ?? []).includes(sessionId)
        || (row && cwdMatchesWorkspace(row.cwd, ws.path))
      ))
      if (matched) return matched.workspaceId
      if (selectedWorkspace) return selectedWorkspace.workspaceId
      return undefined
    }
    const openSessionInMode = (sessionId) => {
      setSessionError(null)
      setCanvasRenaming(null)
      const wsId = resolveWorkspaceForSession(sessionId)
      openSessionWorkbench(
        sessionId,
        wsId !== undefined ? { workspaceId: wsId } : {},
        { bridge: bridgeApi, onError: setSessionError },
      )
    }
    const selectWorkspaceFilter = (nextId, { openHost = false } = {}) => {
      const normalized = typeof nextId === 'string' ? nextId.trim() : ''
      userSelectedWorkspaceFilterRef.current = true
      lastBridgeFilterRef.current = normalized
      setWorkspaceFilter(normalized)
      syncWorkspaceFilterToWorkbench(normalized, bridgeApi)
      if (openHost && normalized) {
        void hostBridge.openWorkspacePreservingPanel(normalized)
          .catch((error) => setWsNote({ kind: 'error', text: formatText('workspaceOpenFailed', { error: describeError(error) }) }))
      }
    }
    const createSessionAndOpenInMode = async () => {
      setSessionError(null)
      setSessionFilter('')
      try {
        await createNewSessionInScope({
          workspace: selectedWorkspace,
          bridge: bridgeApi,
          onError: setSessionError,
        })
      } catch (error) {
        setSessionError(describeError(error))
      }
    }

    const callWorkspace = (name, ...args) => {
      const service = ctx.uiWorkspace
      const fn = service?.[name]
      if (typeof fn !== 'function') return Promise.reject(new Error(formatText('hostMissingMethod', { name })))
      return Promise.resolve(fn.apply(service, args))
    }
    const renameHostSession = async (sessionId, title) => {
      const sessions = ctx.sessions
      if (typeof sessions?.using !== 'function') throw new Error(tWorkbench('hostMissingSessionRename'))
      const result = await sessions.using(
        sessionId,
        { source: 'workspaceOperation' },
        (reference) => reference.binding.session.rename(title),
      )
      if (result === null || result === undefined || result.ok !== true) {
        throw new Error(result?.error?.message ?? tWorkbench('renameFailed'))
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
      noteFor(session.id, 'ok', tWorkbench(isPinned ? 'sessionUnpinnedOk' : 'sessionPinnedOk'))
    })
    const archiveSession = (session) => withBusy(session.id, async () => {
      try {
        await callWorkspace('archiveSession', session.id)
        noteFor(session.id, 'ok', tWorkbench('sessionArchivedOk'))
      } catch (error) {
        const activity = extractArchiveActivity(error)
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
        noteFor(ask.id, 'ok', formatText('sessionStoppedAndArchivedOk', { count: ask.activity.length }))
      })
    }
    const unarchiveSession = (session) => withBusy(session.id, async () => {
      await callWorkspace('unarchiveSession', session.id)
      noteFor(session.id, 'ok', tWorkbench('sessionUnarchivedOk'))
    })
    const forkSession = (session) => withBusy(session.id, async () => {
      await callWorkspace('forkSession', session.id, (childId) => {
        openSessionInMode(childId)
      })
      noteFor(session.id, 'ok', tWorkbench('sessionForkedOk'))
    })
    const copySessionId = (session) => withBusy(session.id, async () => {
      try {
        const { writeClipboardText } = await loadWorkbench()
        await writeClipboardText(session.id)
        noteFor(session.id, 'ok', formatText('sessionIdCopiedOk', { prefix: session.id.slice(0, 8) }))
      } catch {
        noteFor(session.id, 'error', formatText('sessionIdCopyFailed', { id: session.id }))
      }
    })
    const callBridge = (name, ...args) => {
      const fn = bridgeApi?.[name]
      if (typeof fn !== 'function') return Promise.reject(new Error(tWorkbench('canvasBridgeUnavailable')))
      return Promise.resolve(fn.apply(bridgeApi, args)).then(result => {
        if (result === false || result === null) throw new Error(tWorkbench('operationIncomplete'))
        return result
      })
    }
    const referenceSession = (session, projectId) => withBusy(session.id, async () => {
      await callBridge('referenceSession', session.id, projectId)
      noteFor(session.id, 'ok', tWorkbench('sessionLinkedOk'))
    })
    const retryAssociation = async item => {
      setBusyId(item.sessionId)
      setSessionError(null)
      try {
        await callBridge('retrySessionAssociation', item.repairIdentity)
        setAssociationReload(value => value + 1)
      } catch (error) {
        setSessionError(describeError(error))
      } finally {
        setBusyId(null)
      }
    }
    const renderAssociationSource = item => h(
      'div',
      {
        key: item.projectId,
        className: 'dsh-td-association-source',
        'data-td-association-source': '',
        'data-project-id': item.projectId,
        'data-session-id': item.sessionId,
        'data-lifecycle': item.lifecycle,
        'data-association-state': item.associationState,
      },
      item.projectName,
      lifecycleLabel(item.lifecycle) ? ` · ${lifecycleLabel(item.lifecycle)}` : '',
      item.source === 'reference' ? tWorkbench('associationSourceReference') : '',
      item.associationState === 'pending' ? h('span', { role: 'status' }, tWorkbench('associationPendingStatus')) : null,
      item.associationState === 'pending' && item.repairIdentity
        ? h(
          'button',
          {
            type: 'button',
            'data-td-association-retry': item.sessionId,
            disabled: !canReference || busyId === item.sessionId,
            onClick: () => { void retryAssociation(item) },
          },
          tWorkbench(busyId === item.sessionId ? 'associationRepairing' : 'associationRepair'),
        )
        : null,
    )
    const commitRename = async (session) => {
      const draft = (renaming?.draft ?? '').trim()
      setRenaming(null)
      if (draft === '' || draft === (session.title ?? '')) return
      await withBusy(session.id, async () => {
        await renameHostSession(session.id, draft)
        if (typeof bridgeApiRef.current?.notifySessionRenamed === 'function') {
          try {
            await bridgeApiRef.current.notifySessionRenamed(session.id, draft)
          } catch { /* ignore */ }
        } else if (typeof win?.dispatchEvent === 'function' && typeof CustomEventCtor === 'function') {
          win.dispatchEvent(new CustomEventCtor('wb-session-renamed', { detail: { sessionId: session.id, title: draft } }))
        }
        noteFor(session.id, 'ok', formatText('sessionRenamedOk', { title: draft }))
      })
    }

    const callWorkspaces = (name, ...args) => {
      const service = ctx.workspaces
      const fn = service?.[name]
      if (typeof fn !== 'function') return Promise.reject(new Error(formatText('hostMissingMethod', { name })))
      return Promise.resolve(fn.apply(service, args))
    }
    const openWorkspaceCreateDialog = async () => {
      setWsNote(null)
      setMenuId(null)
      selectWorkbenchPanel()
      try {
        const bridge = typeof bridgeApi?.openWorkspaceInitDialog === 'function'
          ? bridgeApi
          : (await loadWorkbench())?.sidebarBridge ?? null
        if (typeof bridge?.openWorkspaceInitDialog !== 'function') {
          setWsNote({ kind: 'error', text: tWorkbench('workspaceCreateNotReady') })
          return
        }
        const opened = await Promise.resolve(bridge.openWorkspaceInitDialog({
          mode: 'onboarding',
          preserveActiveCanvasBinding: true,
        }))
        if (opened === false) {
          setWsNote({ kind: 'error', text: tWorkbench('workspaceCreateReadOnly') })
          return
        }
        setWsSwitcherOpen(false)
      } catch (error) {
        setWsNote({ kind: 'error', text: formatText('workspaceCreateFailed', { error: describeError(error) }) })
      }
    }
    const commitWorkspaceRename = async () => {
      const draft = wsRenaming
      setWsRenaming(null)
      const title = (draft?.draft ?? '').trim()
      if (draft === null || title === '' || title === draft.title) return
      try {
        await callWorkspaces('rename', draft.workspaceId, title)
        setWsNote({ kind: 'ok', text: formatText('workspaceRenamedOk', { title }) })
      } catch (error) {
        setWsNote({ kind: 'error', text: formatText('workspaceRenameFailed', { error: describeError(error) }) })
      }
    }
    const deleteWorkspace = async () => {
      const target = wsAskDelete
      setWsAskDelete(null)
      if (target === null) return
      try {
        await callWorkspaces('delete', target.workspaceId)
        if (target.workspaceId === defaultWorkspaceId) {
          setDefaultWorkspaceId(null)
        }
        if (target.workspaceId === effectiveWorkspaceFilter) {
          selectWorkspaceFilter('')
        }
        setWsNote({ kind: 'ok', text: tWorkbench('workspaceRemovedOk') })
      } catch (error) {
        setWsNote({ kind: 'error', text: formatText('workspaceRemoveFailed', { error: describeError(error) }) })
      }
    }

    const menuItem = (key, label, onClick, disabled, options = {}) => h(
      'button',
      {
        key,
        type: 'button',
        role: 'menuitem',
        className: options.danger ? 'is-danger' : undefined,
        'data-td-action': key,
        disabled: disabled === true,
        onClick,
      },
      label,
    )

    const renderSessionMenu = (session, isArchived, menuKey, anchorRef) => h(
      FloatingPopover,
      {
        open: true,
        anchorRef,
        onClose: () => setMenuId((cur) => (cur === menuKey ? null : cur)),
        placement: 'bottom-end',
        offset: 4,
        minWidth: 196,
        estimatedWidth: 210,
        estimatedHeight: 248,
        scrollBehavior: 'close',
        role: 'menu',
        className: 'dsh-td-ws-menu',
        ariaLabel: formatText('sessionActionsAria', { label: sessionLabel(session) }),
        'data-td-menu-root': '',
        'data-td-session-menu': session.id,
      },
      isArchived
        ? menuItem('unarchive', tWorkbench('actionUnarchive'), () => { setMenuId(null); void unarchiveSession(session) }, busyId === session.id)
        : menuItem(
          pinned.has(session.id) ? 'unpin' : 'pin',
          tWorkbench(pinned.has(session.id) ? 'actionUnpin' : 'actionPin'),
          () => { setMenuId(null); void togglePin(session) },
          busyId === session.id,
        ),
      isArchived ? null : menuItem('rename', tWorkbench('actionRename'), () => {
        setMenuId(null)
        setRenaming({ id: session.id, draft: session.title ?? '' })
      }, busyId === session.id),
      menuItem('fork', tWorkbench('actionFork'), () => { setMenuId(null); void forkSession(session) }, busyId === session.id),
      menuItem(
        'session-associate',
        canReference
          ? formatText('actionLinkToCanvas', { name: projectState.activeName ?? tWorkbench('currentCanvasFallback') })
          : tWorkbench('actionOpenEditableCanvasToLink'),
        () => {
          const projectId = projectState.activeId
          setMenuId(null)
          void referenceSession(session, projectId)
        },
        !canReference || associations.status !== 'ready' || busyId === session.id,
      ),
      menuItem('open-in-host', tWorkbench('openInHostSession'), () => {
        setMenuId(null)
        try { openHostSession?.(session.id) } catch (error) { setSessionError(describeError(error)) }
      }, busyId === session.id),
      isArchived ? null : h('hr', { key: 'sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
      isArchived ? null : menuItem('archive', tWorkbench('actionArchive'), () => { setMenuId(null); void archiveSession(session) }, busyId === session.id),
      menuItem('copy', tWorkbench('actionCopySessionId'), () => { setMenuId(null); void copySessionId(session) }, false),
    )

    const addCanvas = async () => {
      setCanvasNote(null)
      setCanvasRenaming(null)
      try {
        const createArgs = selectedWorkspace
          ? [undefined, { workspaceId: selectedWorkspace.workspaceId }]
          : []
        const id = await callBridge('createProject', ...createArgs)
        if (typeof id === 'string' && id !== '') {
          selectWorkbenchPanel()
          setMenuId(null)
        }
      } catch (error) {
        setCanvasNote({ kind: 'error', text: formatText('canvasCreateFailed', { error: describeError(error) }) })
      }
    }
    const closeCanvasRename = (id) => {
      setCanvasRenaming(current => (current?.id === id ? null : current))
      if (typeof requestAnimationFrameFn === 'function' && doc) {
        requestAnimationFrameFn(() => {
          const escaped = typeof cssEscape === 'function' ? cssEscape(id) : id
          const row = doc.querySelector?.(`[data-td-project="${escaped}"]`)
          ;(row ?? doc.querySelector?.('[data-td-workspaces-search]'))?.focus?.()
        })
      }
    }
    const commitCanvasRename = async (canvas) => {
      if (canvasRenameLock.current || canvasRenaming?.id !== canvas.id) return
      const draft = (canvasRenaming?.draft ?? '').trim()
      const created = canvasRenaming?.created === true
      if (draft === '') {
        setCanvasRenaming(current => ({ ...current, error: tWorkbench('canvasNameEmptyError') }))
        return
      }
      if (draft === (canvas.name ?? '')) { closeCanvasRename(canvas.id); return }
      canvasRenameLock.current = true
      setCanvasRenameBusy(true)
      setCanvasNote(null)
      try {
        await callBridge('renameProject', canvas.id, draft)
        closeCanvasRename(canvas.id)
        setCanvasNote({ kind: 'ok', text: tWorkbench(created ? 'canvasCreatedOk' : 'canvasRenamedOk') })
      } catch (error) {
        setCanvasRenaming(current => (current?.id === canvas.id ? { ...current, error: formatText('canvasRenameSaveFailed', { error: describeError(error) }) } : current))
      } finally {
        canvasRenameLock.current = false
        setCanvasRenameBusy(false)
      }
    }
    const unlockCanvasTitle = async (canvas) => {
      try {
        await callBridge('unlockProjectTitle', canvas.id)
        setCanvasNote({ kind: 'ok', text: tWorkbench('canvasTitleUnlockedOk') })
      } catch (error) {
        setCanvasNote({ kind: 'error', text: formatText('canvasTitleUnlockFailed', { error: describeError(error) }) })
      }
    }
    const regenerateCanvasTitle = async (canvas) => {
      try {
        const fn = bridgeApi?.regenerateProjectTitle
        if (typeof fn !== 'function') throw new Error(tWorkbench('canvasBridgeUnavailable'))
        const updated = await Promise.resolve(fn.call(bridgeApi, canvas.id))
        setCanvasNote({
          kind: 'ok',
          text: tWorkbench(updated === true ? 'canvasTitleRegeneratedOk' : 'canvasTitleRegenerateNoContent'),
        })
      } catch (error) {
        setCanvasNote({ kind: 'error', text: formatText('canvasTitleRegenerateFailed', { error: describeError(error) }) })
      }
    }
    const archiveCanvas = async (canvas, archived) => {
      try {
        await callBridge('archiveProject', canvas.id, archived)
        setCanvasNote({
          kind: 'ok',
          text: tWorkbench(archived ? 'canvasArchivedOk' : 'canvasUnarchivedOk'),
        })
      } catch (error) {
        setCanvasNote({
          kind: 'error',
          text: formatText(archived ? 'canvasArchiveFailed' : 'canvasUnarchiveFailed', { error: describeError(error) }),
        })
      }
    }
    const deleteCanvas = async () => {
      const target = canvasAskDelete
      setCanvasAskDelete(null)
      if (target === null) return
      try {
        await callBridge('deleteProject', target.id)
        setCanvasNote({ kind: 'ok', text: formatText('canvasDeletedOk', { name: target.name }) })
      } catch (error) {
        setCanvasNote({ kind: 'error', text: formatText('canvasDeleteFailed', { error: describeError(error) }) })
      }
    }

    const renderCanvas = (canvas, isArchived, { hideUnboundTag = false } = {}) => {
      const menuKey = `cv:${canvas.id}`
      const canvasAnchorRef = getMenuAnchorRef(menuKey)
      const isRenaming = canvasRenaming !== null && canvasRenaming.id === canvas.id
      const open = () => {
        setCanvasRenaming(null)
        selectWorkbenchPanel()
        void callBridge('switchProject', canvas.id).catch((error) => {
          setCanvasNote({ kind: 'error', text: formatText('canvasSwitchFailed', { error: describeError(error) }) })
        })
      }
      const isTitleLocked = canvas.titleLocked === true
      const isCanvasActive = isWorkbenchActive
        && workbenchMode.route === 'canvas'
        && !isArchived
        && canvas.id === projectState.activeId
      const isUnbound = canvas.workspaceId === null || (workspaceItems.length > 0 && !canvas.workspaceId)
      return h(
        'div',
        {
          key: menuKey,
          className: 'dsh-td-ws-item',
          'data-td-canvas-item': canvas.id,
          'data-td-canvas-locked': isTitleLocked ? 'true' : 'false',
          'data-td-canvas-title-source': canvas.titleSource ?? '',
          'data-td-canvas-workspace': canvas.workspaceId ?? '',
        },
        isRenaming
          ? h(
            'div',
            { className: 'dsh-td-canvas-rename-form', 'data-td-canvas-rename-form': canvas.id },
            h('input', {
              className: 'dsh-td-ws-rename',
              value: canvasRenaming.draft,
              autoFocus: true,
              'aria-label': tWorkbench('renameCanvasAria'),
              'data-td-canvas-rename': canvas.id,
              disabled: canvasRenameBusy,
              'aria-invalid': !!canvasRenaming.error,
              'aria-describedby': canvasRenaming.error ? `td-canvas-rename-error-${canvas.id}` : undefined,
              onChange: (event) => setCanvasRenaming((current) => ({
                id: canvas.id,
                draft: event.target.value,
                created: current?.id === canvas.id && current.created === true,
              })),
              onKeyDown: (event) => {
                const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229)
                if (isIme || canvasRenameBusy) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitCanvasRename(canvas)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  closeCanvasRename(canvas.id)
                }
              },
            }),
            canvasRenaming.error ? h('small', { id: `td-canvas-rename-error-${canvas.id}`, role: 'alert', 'data-td-canvas-rename-error': '' }, canvasRenaming.error) : null,
            h(
              'div',
              { className: 'dsh-td-canvas-rename-actions' },
              h('button', { type: 'button', disabled: canvasRenameBusy, 'data-td-canvas-rename-save': '', onClick: () => { void commitCanvasRename(canvas) } }, tWorkbench(canvasRenameBusy ? 'savingName' : 'saveName')),
              h('button', { type: 'button', disabled: canvasRenameBusy, 'data-td-canvas-rename-cancel': '', onClick: () => closeCanvasRename(canvas.id) }, tWorkbench('cancelRename')),
            ),
            canvasRenaming.created ? h('small', {}, tWorkbench('canvasCreatedKeepDefaultHint')) : null,
          )
          : h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-ws-row' + (isCanvasActive ? ' is-active' : ''),
              title: isTitleLocked ? formatText('canvasTitleLockedTooltip', { name: canvas.name }) : canvas.name,
              'aria-current': isCanvasActive ? 'true' : undefined,
              'data-td-project': isArchived ? undefined : canvas.id,
              'data-td-canvas-archived': isArchived ? canvas.id : undefined,
              onClick: open,
              onDoubleClick: isArchived
                ? undefined
                : (event) => {
                  event.stopPropagation()
                  setMenuId(null)
                  setCanvasNote(null)
                  setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? '', created: false })
                },
            },
            h(SidebarIcon, { name: 'canvas', size: 15 }),
            h('span', { className: 'dsh-td-ws-label' }, canvas.name),
            !isArchived && isUnbound && !hideUnboundTag
              ? h('span', { className: 'dsh-td-ws-unbound-tag', 'data-td-canvas-unbound': canvas.id }, tWorkbench('unboundBadge'))
              : null,
            isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-canvas-archived-badge': '' }, tWorkbench('archivedBadge')) : null,
          ),
        h(
          'button',
          {
            ref: canvasAnchorRef,
            type: 'button',
            className: 'dsh-td-ws-more',
            hidden: isRenaming,
            disabled: canvasRenameBusy,
            'aria-haspopup': 'menu',
            'aria-expanded': menuId === menuKey ? 'true' : 'false',
            'aria-label': formatText('canvasMoreActionsAria', { name: canvas.name }),
            'data-td-canvas-more': canvas.id,
            onClick: () => setMenuId(menuId === menuKey ? null : menuKey),
          },
          '⋯',
        ),
        menuId === menuKey
          ? h(
            FloatingPopover,
            {
              open: true,
              anchorRef: canvasAnchorRef,
              onClose: () => setMenuId((cur) => (cur === menuKey ? null : cur)),
              placement: 'bottom-end',
              offset: 4,
              minWidth: 184,
              estimatedWidth: 196,
              estimatedHeight: 220,
              scrollBehavior: 'close',
              role: 'menu',
              className: 'dsh-td-ws-menu',
              ariaLabel: formatText('canvasActionsAria', { name: canvas.name }),
              'data-td-menu-root': '',
              'data-td-canvas-menu': canvas.id,
            },
            !isArchived && isTitleLocked
              ? h(
                'div',
                { className: 'dsh-td-ws-menu-status', 'data-td-canvas-lock-status': canvas.id },
                h(SidebarIcon, { name: 'lock', size: 12 }),
                tWorkbench('canvasTitleLockedStatus'),
              )
              : null,
            menuItem('canvas-sessions', tWorkbench('actionCanvasSessions'), () => {
              setMenuId(null)
              setSessionFilter(canvas.id)
              updateSessionsOpen(true)
              setShowArchived(true)
            }),
            isArchived ? null : menuItem('canvas-rename', tWorkbench('actionRenameCanvas'), () => {
              setMenuId(null)
              setCanvasNote(null)
              setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? '', created: false })
            }),
            isArchived ? null : menuItem('canvas-regenerate-title', tWorkbench('actionRegenerateTitle'), () => {
              setMenuId(null)
              void regenerateCanvasTitle(canvas)
            }),
            !isArchived && isTitleLocked ? menuItem('canvas-unlock-title', tWorkbench('actionUnlockTitle'), () => {
              setMenuId(null)
              void unlockCanvasTitle(canvas)
            }) : null,
            isArchived
              ? menuItem('canvas-unarchive', tWorkbench('actionUnarchive'), () => { setMenuId(null); void archiveCanvas(canvas, false) })
              : menuItem('canvas-archive', tWorkbench('actionArchive'), () => { setMenuId(null); void archiveCanvas(canvas, true) }),
            h('hr', { key: 'canvas-sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
            menuItem('canvas-delete', tWorkbench('actionDeleteEllipsis'), () => {
              setMenuId(null)
              setCanvasAskDelete({ id: canvas.id, name: canvas.name ?? canvas.id })
            }, false, { danger: true }),
          )
          : null,
      )
    }

    const setAsDefaultWorkspace = async (workspace) => {
      if (!workspace?.workspaceId) return
      try {
        const response = await fetchImpl('/thoughtdag/api/workbench/state/workspace-onboarding', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            schemaVersion: 1,
            defaultWorkspaceId: workspace.workspaceId,
            onboardingDismissed: true,
          }),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        setDefaultWorkspaceId(workspace.workspaceId)
        userSelectedWorkspaceFilterRef.current = false
        lastBridgeFilterRef.current = workspace.workspaceId
        setWorkspaceFilter(workspace.workspaceId)
        syncWorkspaceFilterToWorkbench(workspace.workspaceId, bridgeApi)
        try { storage?.setItem?.('phytory.default-workspace.v1', workspace.workspaceId) } catch { /* ignore */ }
        if (typeof win?.dispatchEvent === 'function' && typeof CustomEventCtor === 'function') {
          win.dispatchEvent(new CustomEventCtor('wb-default-workspace-changed', {
            detail: { defaultWorkspaceId: workspace.workspaceId },
          }))
        }
        await hostBridge.openWorkspacePreservingPanel(workspace.workspaceId).catch(() => {})
        setWsNote({ kind: 'ok', text: formatText('workspaceSetDefaultOk', { title: workspace.title || workspace.workspaceId }) })
      } catch (error) {
        setWsNote({ kind: 'error', text: formatText('workspaceSetDefaultFailed', { error: describeError(error) }) })
      }
    }

    const effectiveWsSwitcherOpen = typeof workspaceManagementOpen === 'boolean' ? workspaceManagementOpen : wsManageOpen
    const setWsSwitcherOpen = (nextOpen) => {
      if (typeof workspaceManagementOpen !== 'boolean') setWsManageOpen(nextOpen)
      onWorkspaceManagementOpenChange?.(nextOpen)
    }
    const toggleWsSwitcher = () => {
      const nextOpen = !effectiveWsSwitcherOpen
      if (!nextOpen) {
        setMenuId((cur) => (typeof cur === 'string' && cur.startsWith('ws:') ? null : cur))
        setWsRenaming(null)
      }
      setWsSwitcherOpen(nextOpen)
    }

    const renderWorkspace = (workspace) => {
      const menuKey = `ws:${workspace.workspaceId}`
      const isRenaming = wsRenaming !== null && wsRenaming.workspaceId === workspace.workspaceId
      const isDefault = defaultWorkspaceId === workspace.workspaceId
      const isSelectedWs = effectiveWorkspaceFilter === workspace.workspaceId
      const wsAnchorRef = getMenuAnchorRef(menuKey)
      return h(
        'div',
        { key: menuKey, className: 'dsh-td-ws-item', 'data-td-workspace-item': workspace.workspaceId },
        isRenaming
          ? h('input', {
            className: 'dsh-td-ws-rename',
            value: wsRenaming.draft,
            autoFocus: true,
            'aria-label': tWorkbench('renameWorkspaceAria'),
            'data-td-workspace-rename': '',
            onChange: (event) => setWsRenaming({ ...wsRenaming, draft: event.target.value }),
            onKeyDown: (event) => {
              const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229)
              if (isIme) return
              if (event.key === 'Enter') {
                event.preventDefault()
                void commitWorkspaceRename()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation?.()
                setWsRenaming(null)
              }
            },
          })
          : h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-ws-row' + (isSelectedWs ? ' is-active' : ''),
              title: workspace.path ? `${workspace.title} (${workspace.path})` : workspace.title,
              'aria-current': isSelectedWs ? 'true' : undefined,
              'data-td-workspace': workspace.workspaceId,
              'data-td-workspace-option': workspace.workspaceId,
              onClick: () => {
                selectWorkspaceFilter(workspace.workspaceId, { openHost: true })
                setWsSwitcherOpen(false)
              },
            },
            h(SidebarIcon, { name: 'folder', size: 15 }),
            h('span', { className: 'dsh-td-ws-label' }, workspace.title),
            isDefault ? h('span', { className: 'dsh-td-ws-default-tag', 'data-td-workspace-default': '' }, tWorkbench('defaultBadge')) : null,
            h('span', { className: 'dsh-td-ws-badge', 'data-td-workspace-count': '' }, String((workspace.sessionIds ?? []).length)),
          ),
        h(
          'button',
          {
            ref: wsAnchorRef,
            type: 'button',
            className: 'dsh-td-ws-more',
            hidden: isRenaming,
            'aria-haspopup': 'menu',
            'aria-expanded': menuId === menuKey ? 'true' : 'false',
            'aria-label': formatText('workspaceMoreActionsAria', { title: workspace.title }),
            'data-td-workspace-more': workspace.workspaceId,
            onClick: () => setMenuId(menuId === menuKey ? null : menuKey),
          },
          '⋯',
        ),
        menuId === menuKey
          ? h(
            FloatingPopover,
            {
              open: true,
              anchorRef: wsAnchorRef,
              onClose: () => setMenuId((cur) => (cur === menuKey ? null : cur)),
              placement: 'bottom-end',
              offset: 4,
              minWidth: 176,
              estimatedWidth: 184,
              estimatedHeight: 132,
              scrollBehavior: 'close',
              role: 'menu',
              className: 'dsh-td-ws-menu',
              ariaLabel: formatText('workspaceActionsAria', { title: workspace.title }),
              'data-td-menu-root': '',
              'data-td-workspace-menu': workspace.workspaceId,
            },
            menuItem(
              'ws-set-default',
              tWorkbench(isDefault ? 'workspaceIsDefault' : 'workspaceSetDefault'),
              () => {
                setMenuId(null)
                void setAsDefaultWorkspace(workspace)
              },
              isDefault,
            ),
            menuItem('ws-rename', tWorkbench('actionRename'), () => {
              setMenuId(null)
              setWsRenaming({ workspaceId: workspace.workspaceId, title: workspace.title, draft: workspace.title })
            }),
            h('hr', { key: 'ws-sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
            menuItem('ws-delete', tWorkbench('workspaceRemoveMenu'), () => {
              setMenuId(null)
              setWsAskDelete({ workspaceId: workspace.workspaceId, title: workspace.title })
            }, false, { danger: true }),
          )
          : null,
      )
    }

    const renderContentHits = () => {
      if (searchQuery.trim() === '' || (sessionFilter !== '' && associations.status !== 'ready')) return null
      if (content.status === 'disabled') {
        return h(
          'div',
          { className: 'dsh-td-ws-note dsh-td-ws-search-degraded', 'data-td-content-disabled': '' },
          tWorkbench('titleSearchOnly'),
        )
      }
      const settled = content.status === 'ready' || content.status === 'error'
      return h(
        'div',
        { 'data-td-content-section': '' },
        h(
          'div',
          { className: 'dsh-td-ws-section', 'data-td-content-heading': '' },
          content.status === 'ready'
            ? formatText(
              content.hasMore ? 'contentSearchHeadingCountMore' : 'contentSearchHeadingCount',
              { count: contentItems.length },
            )
            : tWorkbench('contentSearchHeading'),
        ),
        content.status === 'error'
          ? h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-content-error': '' }, formatText('contentSearchErrorBanner', { error: content.error ?? '' }))
          : content.status === 'loading'
            ? h('div', { className: 'dsh-td-ws-note', 'data-td-content-loading': '' }, tWorkbench('contentSearchLoading'))
            : contentItems.length === 0
              ? (settled
                ? h(
                  'div',
                  { className: 'dsh-td-ws-note', 'data-td-content-empty': '' },
                  tWorkbench(content.hasMore && sessionFilter !== '' ? 'contentSearchEmptyFilteredMore' : 'contentSearchEmpty'),
                )
                : null)
              : contentItems.slice(0, 20).map((item, index) => {
                const sessionId = typeof item?.sessionId === 'string' ? item.sessionId : ''
                const session = sessionState?.byId?.[sessionId]
                const title = session ? sessionLabel(session) : sessionId
                return h(
                  'button',
                  {
                    key: `${sessionId}-${index}`,
                    type: 'button',
                    className: 'dsh-td-ws-hit',
                    'data-td-content-hit': sessionId,
                    onClick: () => openSessionInMode(sessionId),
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
      const menuKey = `sn:${session.id}`
      const sessionAnchorRef = getMenuAnchorRef(menuKey)
      const label = sessionLabel(session)
      const isUntitled = !session.title?.trim()
      const untitledMeta = isUntitled ? formatSidebarUntitledSessionMeta(session, { workspaces: workspaceItems }) : ''
      const isRenaming = renaming !== null && renaming.id === session.id
      const note = rowNote !== null && rowNote.id === session.id ? rowNote : null
      const isSessionActive = sessionRowActive({
        isWorkbenchActive,
        route: workbenchMode.route,
        activeSessionModeId,
        sessionId: session.id,
      })
      const isCanvasLinked = allAssociatedIds.has(session.id)
      const activeStatusMap = (workbenchMode.sessionActivities && typeof workbenchMode.sessionActivities === 'object')
        ? workbenchMode.sessionActivities
        : sessionActivities
      const rawActivity = !isArchived && activeStatusMap && typeof activeStatusMap === 'object'
        ? activeStatusMap[session.id]
        : null
      const activityStatus = rawActivity === 'approval' || rawActivity === 'running' ? rawActivity : null
      return h(
        'div',
        { key: session.id, className: 'dsh-td-ws-item', 'data-td-session-item': session.id },
        isRenaming
          ? h('input', {
            className: 'dsh-td-ws-rename',
            value: renaming.draft,
            autoFocus: true,
            'aria-label': tWorkbench('renameSessionAria'),
            'data-td-rename-input': '',
            onChange: (event) => setRenaming({ id: session.id, draft: event.target.value }),
            onKeyDown: (event) => {
              const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229)
              if (isIme) return
              if (event.key === 'Enter') {
                event.preventDefault()
                void commitRename(session)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setRenaming(null)
                event.currentTarget.closest?.('[data-td-session-item]')?.querySelector?.('[data-td-session-more]')?.focus?.()
              }
            },
          })
          : h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-ws-row' + (isSessionActive ? ' is-active' : ''),
              title: label,
              'aria-current': isSessionActive ? 'true' : undefined,
              'data-td-session': session.id,
              'data-td-session-untitled': isUntitled ? 'true' : 'false',
              'data-td-session-archived': isArchived ? 'true' : 'false',
              'data-td-session-pinned': pinned.has(session.id) ? 'true' : 'false',
              'data-td-session-linked': isCanvasLinked ? 'true' : 'false',
              'data-td-session-activity': activityStatus || undefined,
              onClick: () => openSessionInMode(session.id),
            },
            h(SidebarIcon, { name: 'session', size: 15 }),
            h(
              'span',
              { className: 'dsh-td-ws-label' },
              isUntitled
                ? [
                  h('span', { key: 'title', className: 'dsh-td-ws-session-title' }, tWorkbench('untitledSession')),
                  untitledMeta ? h('span', { key: 'meta', className: 'dsh-td-ws-session-meta' }, untitledMeta) : null,
                ]
                : label,
            ),
            activityStatus !== null
              ? h(
                'span',
                {
                  className: `dsh-td-ws-activity-badge is-${activityStatus}`,
                  'data-td-session-activity-badge': activityStatus,
                  'aria-label': tWorkbench(activityStatus === 'approval' ? 'sessionActivityApprovalAria' : 'sessionActivityRunningAria'),
                },
                h('span', { className: 'dsh-td-ws-activity-dot', 'aria-hidden': 'true' }),
                h('span', null, tWorkbench(activityStatus === 'approval' ? 'sessionActivityApproval' : 'sessionActivityRunning')),
              )
              : null,
            !isArchived && isCanvasLinked
              ? h('span', { className: 'dsh-td-ws-linked-tag', 'data-td-session-canvas-linked': session.id }, tWorkbench('canvasLinkedBadge'))
              : null,
            isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-archived-badge': '' }, tWorkbench('archivedBadge')) : null,
          ),
        h(
          'button',
          {
            ref: sessionAnchorRef,
            type: 'button',
            className: 'dsh-td-ws-more',
            'aria-haspopup': 'menu',
            'aria-expanded': menuId === menuKey ? 'true' : 'false',
            'aria-label': formatText('sessionMoreActionsAria', { label }),
            disabled: busyId === session.id,
            'data-td-session-more': session.id,
            onClick: () => setMenuId(menuId === menuKey ? null : menuKey),
          },
          '⋯',
        ),
        menuId === menuKey ? renderSessionMenu(session, isArchived, menuKey, sessionAnchorRef) : null,
        associations.status !== 'ready' || sessionFilter === ''
          ? null
          : scopedAssociations.filter(item => item.sessionId === session.id).map(renderAssociationSource),
        note === null
          ? null
          : h(
            'div',
            {
              className: 'dsh-td-ws-note' + (note.kind === 'error' ? ' is-error' : ' is-toast'),
              role: note.kind === 'error' ? 'alert' : 'status',
              'data-td-session-note': session.id,
            },
            note.text,
          ),
      )
    }

    const selectedWorkspaceIsDefault = selectedWorkspace !== null && defaultWorkspaceId === selectedWorkspace.workspaceId
    const selectedWorkspaceDisplay = selectedWorkspace
      ? (selectedWorkspace.title?.trim() || selectedWorkspace.workspaceId)
      : tWorkbench('allWorkspaces')

    return h(
      'section',
      {
        className: 'dsh-td-ws',
        'data-td-workspaces': '',
        'data-td-workspace-filter-active': effectiveWorkspaceFilter,
        'data-td-workbench-route': workbenchMode.route,
      },
      h(
        'div',
        {
          className: 'dsh-td-ws-switcher',
          'data-td-workspace-switcher': '',
          'data-has-default': selectedWorkspaceIsDefault ? 'true' : 'false',
        },
        h(
          'button',
          {
            ref: wsSwitcherTriggerRef,
            type: 'button',
            className: 'dsh-td-ws-trigger',
            'data-td-workspace-switcher-trigger': '',
            'aria-haspopup': 'dialog',
            'aria-expanded': effectiveWsSwitcherOpen ? 'true' : 'false',
            'aria-controls': 'td-ws-switcher-popover',
            title: selectedWorkspaceDisplay,
            onClick: toggleWsSwitcher,
          },
          h(SidebarIcon, { name: 'folder', size: 15 }),
          h('span', { className: 'dsh-td-ws-trigger-label' }, selectedWorkspaceDisplay),
          selectedWorkspaceIsDefault
            ? h('span', { className: 'dsh-td-ws-default-tag', 'data-td-workspace-summary-default': '' }, tWorkbench('defaultBadge'))
            : null,
          h('span', { className: 'dsh-td-ws-trigger-chevron', 'aria-hidden': 'true' }, h(SidebarIcon, { name: 'chevron', size: 13 })),
        ),
        h(
          FloatingPopover,
          {
            open: effectiveWsSwitcherOpen,
            anchorRef: wsSwitcherTriggerRef,
            onClose: () => {
              setMenuId((cur) => (typeof cur === 'string' && cur.startsWith('ws:') ? null : cur))
              setWsRenaming(null)
              setWsSwitcherOpen(false)
            },
            placement: 'bottom-start',
            offset: 6,
            matchAnchorWidth: true,
            minWidth: 256,
            estimatedWidth: 256,
            estimatedHeight: 280,
            scrollBehavior: 'reposition',
            role: 'dialog',
            ariaLabel: tWorkbench('workspaceScope'),
            id: 'td-ws-switcher-popover',
            className: 'dsh-td-ws-popover',
            'data-td-workspace-popover': '',
          },
          wsNote === null
            ? null
            : h(
              'div',
              {
                className: 'dsh-td-ws-popover-banner' + (wsNote.kind === 'error' ? ' is-error' : ' is-ok'),
                role: wsNote.kind === 'error' ? 'alert' : 'status',
                'data-td-workspace-note': '',
              },
              h('span', { className: 'dsh-td-ws-popover-banner-text' }, wsNote.text),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-td-ws-popover-banner-close',
                  'aria-label': tWorkbench('closeNotice'),
                  onClick: () => setWsNote(null),
                },
                '×',
              ),
            ),
          h(
            'div',
            { className: 'dsh-td-ws-popover-list', 'data-td-workspace-list': '' },
            h(
              'div',
              { className: 'dsh-td-ws-item is-single', 'data-td-workspace-item': '' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-td-ws-row' + (effectiveWorkspaceFilter === '' ? ' is-active' : ''),
                  'aria-current': effectiveWorkspaceFilter === '' ? 'true' : undefined,
                  'data-td-workspace-option': '',
                  onClick: () => {
                    selectWorkspaceFilter('')
                    setWsSwitcherOpen(false)
                  },
                },
                h(SidebarIcon, { name: 'folder', size: 15 }),
                h('span', { className: 'dsh-td-ws-label' }, tWorkbench('allWorkspaces')),
              ),
            ),
            workspaceItems.length > 0 ? h('hr', { className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }) : null,
            workspaceItems.length === 0
              ? h('div', { className: 'dsh-td-ws-empty' }, tWorkbench('noWorkspacesYet'))
              : workspaceItems.map((workspace) => renderWorkspace(workspace)),
          ),
          h(
            'div',
            { className: 'dsh-td-ws-popover-foot' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-td-ws-create-cta',
                'data-td-workspace-create-cta': '',
                onClick: () => { void openWorkspaceCreateDialog() },
              },
              h(SidebarIcon, { name: 'plus', size: 14 }),
              tWorkbench('createOrSelectWorkspace'),
            ),
          ),
        ),
      ),
      h(
        'div',
        { className: 'dsh-td-ws-search-wrap' },
        h(SidebarIcon, { name: 'search', size: 15 }),
        h('input', {
          ref: searchInputRef,
          id: 'td-sidebar-search',
          className: 'dsh-td-ws-search',
          type: 'search',
          value: searchQuery,
          placeholder: tWorkbench('search'),
          'aria-label': tWorkbench('search'),
          'data-td-workspaces-search': '',
          onChange: (event) => setSearchQuery(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Escape' && searchQuery !== '') {
              event.preventDefault?.()
              setSearchQuery('')
            }
          },
        }),
        searchQuery !== ''
          ? h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-ws-search-clear',
              'data-td-search-clear': '',
              'aria-label': tWorkbench('clearSearch'),
              title: tWorkbench('clearSearch'),
              onClick: () => {
                setSearchQuery('')
                searchInputRef.current?.focus?.()
              },
            },
            h(SidebarIcon, { name: 'close', size: 13 }),
          )
          : h('kbd', { className: 'dsh-td-ws-search-kbd', 'aria-hidden': 'true' }, '⌘K'),
      ),
      h(
        'div',
        { className: 'dsh-td-ws-scroll' },
        h(
          'div',
          { className: 'dsh-td-ws-group', id: 'td-browser-canvas', 'data-td-section': 'canvases' },
          h(
            'div',
            { className: 'dsh-td-ws-section' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-td-ws-section-toggle',
                'aria-expanded': canvasesOpen ? 'true' : 'false',
                'data-td-section-toggle': 'canvases',
                onClick: () => updateCanvasesOpen((open) => !open),
              },
              h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
              `${tWorkbench('canvases')} (${projectRows.length})`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-td-ws-section-add',
                'data-td-canvas-add': '',
                title: tWorkbench('newCanvas'),
                onClick: () => { void addCanvas() },
              },
              h(SidebarIcon, { name: 'plus', size: 13 }),
              tWorkbench('newCanvas'),
            ),
          ),
          h(
            'div',
            { hidden: !canvasesOpen, 'data-td-section-body': 'canvases' },
            projectRows.length === 0
              ? (needle !== ''
                ? (unboundProjectRows.length === 0
                  ? h('div', { className: 'dsh-td-ws-empty', 'data-td-canvases-empty': '' }, tWorkbench('noCanvasMatch'))
                  : null)
                : h(
                  'div',
                  { className: 'dsh-td-ws-empty-card', 'data-td-canvases-empty': '' },
                  h(
                    'div',
                    { className: 'dsh-td-ws-empty-text' },
                    tWorkbench(selectedWorkspace ? 'noWorkspaceCanvases' : 'noCanvases'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-td-ws-empty-cta',
                      'data-td-canvases-empty-add': '',
                      onClick: () => { void addCanvas() },
                    },
                    h(SidebarIcon, { name: 'plus', size: 14 }),
                    tWorkbench(!selectedWorkspace && unboundProjectRows.length === 0 ? 'createFirstCanvas' : 'newCanvas'),
                  ),
                ))
              : (() => {
                const shouldFoldCanvases = needle === '' && projectRows.length > CANVAS_FOLD_LIMIT
                const visibleCanvases = !shouldFoldCanvases || canvasesExpanded
                  ? projectRows
                  : (() => {
                    const sliced = projectRows.slice(0, CANVAS_FOLD_LIMIT)
                    const activeIdx = projectState.activeId
                      ? projectRows.findIndex((project) => project.id === projectState.activeId)
                      : -1
                    return activeIdx >= CANVAS_FOLD_LIMIT
                      ? [...sliced, projectRows[activeIdx]]
                      : sliced
                  })()
                return [
                  ...visibleCanvases.map((project) => renderCanvas(project, false)),
                  shouldFoldCanvases
                    ? h(
                      'button',
                      {
                        key: 'canvases-expand-toggle',
                        type: 'button',
                        className: 'dsh-td-ws-load-more',
                        'aria-expanded': canvasesExpanded ? 'true' : 'false',
                        'data-td-canvases-expand-toggle': '',
                        onClick: () => setCanvasesExpanded((value) => !value),
                      },
                      canvasesExpanded ? tWorkbench('collapseList') : `${tWorkbench('expandAll')} (${projectRows.length})`,
                    )
                    : null,
                ]
              })(),
            selectedWorkspace !== null && unboundProjectRows.length > 0
              ? (() => {
                const isUnboundExpanded = unboundCanvasesOpen || needle !== ''
                return h(
                  'div',
                  { className: 'dsh-td-ws-subgroup', 'data-td-unbound-canvases': '' },
                  h(
                    'div',
                    { className: 'dsh-td-ws-section' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-td-ws-section-toggle dsh-td-ws-subgroup-toggle',
                        'aria-expanded': isUnboundExpanded ? 'true' : 'false',
                        'aria-controls': 'td-unbound-canvases-body',
                        'data-td-unbound-canvases-toggle': '',
                        onClick: () => setUnboundCanvasesOpen((value) => !value),
                      },
                      h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
                      `${tWorkbench('unboundCanvases')} (${unboundProjectRows.length})`,
                    ),
                  ),
                  isUnboundExpanded
                    ? h(
                      'div',
                      {
                        id: 'td-unbound-canvases-body',
                        className: 'dsh-td-ws-subgroup-body',
                        'data-td-unbound-canvases-body': '',
                      },
                      unboundProjectRows.map((canvas) => renderCanvas(canvas, false, { hideUnboundTag: true })),
                    )
                    : null,
                )
              })()
              : null,
            archivedCanvasRows.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-td-ws-section' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-td-ws-section-toggle',
                    'aria-expanded': showArchivedCanvases ? 'true' : 'false',
                    'data-td-canvas-archived-toggle': '',
                    onClick: () => setShowArchivedCanvases((value) => !value),
                  },
                  h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
                  formatText('archivedCanvasesCount', { count: archivedCanvasRows.length }),
                ),
              ),
            showArchivedCanvases ? archivedCanvasRows.map((canvas) => renderCanvas(canvas, true)) : null,
            canvasNote === null
              ? null
              : h(
                'div',
                {
                  className: 'dsh-td-ws-note' + (canvasNote.kind === 'error' ? ' is-error' : ' is-toast'),
                  role: canvasNote.kind === 'error' ? 'alert' : 'status',
                  'data-td-canvas-note': '',
                },
                canvasNote.text,
              ),
            bridgeError === null ? null : h('div', { className: 'dsh-td-ws-note is-error', role: 'alert' }, bridgeError),
          ),
        ),
        h(
          'div',
          { className: 'dsh-td-ws-group', id: 'td-browser-sessions', 'data-td-section': 'sessions' },
          h(
            'div',
            { className: 'dsh-td-ws-section' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-td-ws-section-toggle',
                'aria-expanded': sessionsOpen ? 'true' : 'false',
                'data-td-section-toggle': 'sessions',
                onClick: () => updateSessionsOpen((open) => !open),
              },
              h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
              `${tWorkbench('sessions')} (${restRows.length + pinnedRows.length})`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-td-ws-section-add',
                'data-td-session-add': '',
                'aria-label': tWorkbench('newSessionAria'),
                onClick: () => { void createSessionAndOpenInMode() },
              },
              h(SidebarIcon, { name: 'plus', size: 13 }),
              tWorkbench('newSession'),
            ),
          ),
          h(
            'div',
            { hidden: !sessionsOpen, 'data-td-section-body': 'sessions' },
            sessionFilter !== ''
              ? (() => {
                const chipLabel = `${filterProject?.name ?? sessionFilter}${filterProject && lifecycleLabel(filterProject.lifecycle) ? ` · ${lifecycleLabel(filterProject.lifecycle)}` : ''}`
                const chipText = formatText('filterChipCanvasOnly', { label: chipLabel })
                return h(
                  'div',
                  { className: 'dsh-td-ws-filter-chip', 'data-td-session-filter-chip': sessionFilter },
                  h('span', { title: chipText }, chipText),
                  h(
                    'button',
                    {
                      type: 'button',
                      'data-td-session-filter-clear': '',
                      onClick: () => setSessionFilter(''),
                    },
                    tWorkbench('clearAction'),
                  ),
                )
              })()
              : null,
            associations.status === 'error'
              ? h(
                'div',
                { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-association-error': '' },
                formatText('associationsLoadFailed', { error: associations.error ?? tWorkbench('canvasBridgeNotReady') }),
                h('button', { type: 'button', onClick: () => setAssociationReload(value => value + 1) }, tWorkbench('reloadAction')),
              )
              : null,
            sessionFilter && associations.status === 'loading' ? h('div', { className: 'dsh-td-ws-note', role: 'status' }, tWorkbench('associationsLoading')) : null,
            sessionFilter && associations.status === 'ready' && scopedAssociations.length === 0
              ? h('div', { className: 'dsh-td-ws-empty', 'data-td-associations-empty': '' }, tWorkbench('associationsEmpty'))
              : null,
            sessionFilter && filterProject?.lifecycle === 'deleted'
              ? h('div', { className: 'dsh-td-ws-note' }, tWorkbench('deletedCanvasSessionsRetained'))
              : null,
            unavailableAssociations.map(item => h(
              'div',
              {
                key: item.sessionId,
                className: 'dsh-td-ws-note',
                'data-td-association-unavailable': item.sessionId,
              },
              renderAssociationSource(item),
              formatText('sessionUnavailableInHost', { id: item.sessionId }),
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    try { openHostSession?.(item.sessionId) } catch (error) { setSessionError(describeError(error)) }
                  },
                },
                tWorkbench('openInHostSession'),
              ),
            )),
            sessionError === null ? null : h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-session-error': '' }, sessionError),
            pinnedRows.length === 0 ? null : h('div', { className: 'dsh-td-ws-watermark', 'data-td-pinned-section': '' }, tWorkbench('pinnedSectionHeading')),
            pinnedRows.map((session) => renderSession(session, false)),
            sessionFilter === '' && visibleRest.length === 0 && pinnedRows.length === 0
              ? (searchQuery.trim() === '' ? h('div', { className: 'dsh-td-ws-empty', 'data-td-sessions-empty': '' }, tWorkbench('noSessions')) : null)
              : (() => {
                const nodes = []
                let bucket = null
                for (const session of visibleRest) {
                  const next = resolveSessionTimeBucket(session.updatedAt, undefined, { t: tWorkbench })
                  if (next !== bucket) {
                    nodes.push(h('div', { key: `wm-${next}`, className: 'dsh-td-ws-watermark', 'data-td-watermark': next }, next))
                    bucket = next
                  }
                  nodes.push(renderSession(session, false))
                }
                return nodes
              })(),
            searchQuery.trim() === '' || visibleRest.length > 0 || pinnedRows.length > 0 || visibleArchived.length > 0
              ? null
              : (sessionFilter === '' || associations.status === 'ready')
                ? (content.status === 'disabled'
                  ? h('div', { className: 'dsh-td-ws-empty', 'data-td-no-match': '' }, tWorkbench('noTitleMatch'))
                  : (content.status === 'ready' && contentItems.length === 0 && !content.hasMore
                    ? h('div', { className: 'dsh-td-ws-empty', 'data-td-no-match': '' }, tWorkbench('noTitleOrContentMatch'))
                    : null))
                : null,
            renderContentHits(),
            visibleRest.length > 0 && restRows.length > visibleRest.length
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-td-ws-load-more',
                  'data-td-sessions-load-more': '',
                  onClick: () => setSessionLimit((count) => count + SESSION_PAGE_SIZE),
                },
                formatText('loadMoreSessionsTemplate', { count: restRows.length - visibleRest.length }),
              )
              : null,
            archivedRows.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-td-ws-section' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-td-ws-section-toggle',
                    'aria-expanded': showArchived ? 'true' : 'false',
                    'data-td-archived-toggle': '',
                    onClick: () => setShowArchived((value) => !value),
                  },
                  h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
                  formatText('archivedSectionCount', { count: archivedRows.length }),
                ),
              ),
            showArchived ? visibleArchived.map((session) => renderSession(session, true)) : null,
          ),
        ),
      ),
      archiveAsk === null
        ? null
        : h(BoundaryConfirmDialog, {
          open: true,
          titleId: 'td-archive-dialog-title',
          bodyId: 'td-archive-dialog-body',
          title: tWorkbench('confirmArchiveSessionTitle'),
          body: formatText('confirmArchiveSessionBody', {
            title: archiveAsk.title,
            count: archiveAsk.activity.length,
          }),
          items: archiveAsk.activity,
          confirmLabel: tWorkbench('confirmArchiveSessionConfirm'),
          cancelLabel: tWorkbench('confirmCancel'),
          confirmTone: 'danger',
          confirmAttr: 'data-td-archive-stop',
          cancelAttr: 'data-td-archive-cancel',
          dialogAttr: 'data-td-archive-dialog',
          dialogAttrValue: archiveAsk.id,
          returnFocusRef: getMenuAnchorRef(`sn:${archiveAsk.id}`),
          onConfirm: () => { void stopAndArchive() },
          onCancel: () => setArchiveAsk(null),
        }),
      wsAskDelete === null
        ? null
        : h(BoundaryConfirmDialog, {
          open: true,
          titleId: 'td-ws-delete-dialog-title',
          bodyId: 'td-ws-delete-dialog-body',
          title: tWorkbench('confirmRemoveWorkspaceTitle'),
          body: formatText('confirmRemoveWorkspaceBody', { title: wsAskDelete.title }),
          confirmLabel: tWorkbench('confirmRemoveWorkspaceConfirm'),
          cancelLabel: tWorkbench('confirmCancel'),
          confirmTone: 'danger',
          confirmAttr: 'data-td-workspace-delete-confirm',
          cancelAttr: 'data-td-workspace-delete-cancel',
          dialogAttr: 'data-td-workspace-delete-dialog',
          dialogAttrValue: wsAskDelete.workspaceId,
          returnFocusRef: getMenuAnchorRef(`ws:${wsAskDelete.workspaceId}`),
          onConfirm: () => { void deleteWorkspace() },
          onCancel: () => setWsAskDelete(null),
        }),
      canvasAskDelete === null
        ? null
        : h(BoundaryConfirmDialog, {
          open: true,
          titleId: 'td-canvas-delete-dialog-title',
          bodyId: 'td-canvas-delete-dialog-body',
          title: tWorkbench('confirmDeleteCanvasTitle'),
          body: formatText('confirmDeleteCanvasBody', { name: canvasAskDelete.name }),
          confirmLabel: tWorkbench('confirmDeleteCanvasConfirm'),
          cancelLabel: tWorkbench('confirmCancel'),
          confirmTone: 'danger',
          confirmAttr: 'data-td-canvas-delete-confirm',
          cancelAttr: 'data-td-canvas-delete-cancel',
          dialogAttr: 'data-td-canvas-delete-dialog',
          dialogAttrValue: canvasAskDelete.id,
          returnFocusRef: getMenuAnchorRef(`cv:${canvasAskDelete.id}`),
          onConfirm: () => { void deleteCanvas() },
          onCancel: () => setCanvasAskDelete(null),
        }),
    )
  }

  // --- 5. PhytoryWelcomeNotice -----------------------------------------------

  const PhytoryWelcomeNotice = ({ complete, t }) => {
    const dialogRef = React.useRef(null)
    const titleRef = React.useRef(null)
    const finishedRef = React.useRef(false)
    const [state, setState] = React.useState({ status: 'loading', acknowledged: false, error: null })
    const [saving, setSaving] = React.useState(false)

    const finish = React.useCallback(() => {
      if (finishedRef.current) return
      finishedRef.current = true
      if (typeof complete === 'function') complete()
    }, [complete])

    const getScope = React.useCallback(() => {
      const forms = (typeof ctx.get === 'function' ? ctx.get('configForms') : null) ?? ctx.configForms
      return typeof forms?.get === 'function' ? forms.get(WELCOME_NOTICE_SETTINGS_NS) : null
    }, [])

    React.useEffect(() => {
      const scope = getScope()
      if (!scope || typeof scope.getSnapshot !== 'function') {
        finish()
        return undefined
      }
      const derive = () => {
        const snap = scope.getSnapshot()
        if (snap?.status === 'loading') {
          setState({ status: 'loading', acknowledged: false, error: null })
        } else if (snap?.status === 'ready') {
          const ack = snap.value?.[WELCOME_NOTICE_ACK_FIELD] === WELCOME_NOTICE_VERSION
          setState({ status: 'ready', acknowledged: ack, error: null })
        } else {
          setState({ status: 'error', acknowledged: false, error: 'unavailable' })
        }
      }
      const unsub = typeof scope.subscribe === 'function' ? scope.subscribe(derive) : undefined
      derive()
      return () => { if (typeof unsub === 'function') unsub() }
    }, [getScope, finish])

    React.useEffect(() => {
      if (state.acknowledged) finish()
    }, [state.acknowledged, finish])

    const visible = state.status !== 'loading' && !state.acknowledged
    React.useEffect(() => {
      const dialog = dialogRef.current
      if (!dialog) return undefined
      if (visible) {
        if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal()
        titleRef.current?.focus?.()
      } else if (dialog.open && typeof dialog.close === 'function') {
        dialog.close()
      }
      return () => {
        if (dialog.open && typeof dialog.close === 'function') dialog.close()
      }
    }, [visible])

    if (!visible) return null

    const acknowledge = async () => {
      if (saving) return
      const scope = getScope()
      if (!scope || typeof scope.set !== 'function') {
        finish()
        return
      }
      setSaving(true)
      setState(prev => ({ ...prev, error: null }))
      try {
        await scope.set(WELCOME_NOTICE_ACK_FIELD, WELCOME_NOTICE_VERSION)
        const snap = scope.getSnapshot?.()
        if (snap?.status === 'ready' && snap.value?.[WELCOME_NOTICE_ACK_FIELD] === WELCOME_NOTICE_VERSION) {
          setState({ status: 'ready', acknowledged: true, error: null })
          finish()
        } else {
          setState(prev => ({ ...prev, status: 'error', error: 'persist-failed' }))
        }
      } catch {
        setState(prev => ({ ...prev, status: 'error', error: 'persist-failed' }))
      } finally {
        setSaving(false)
      }
    }

    const translate = typeof t === 'function' ? t : tWorkbench
    const paragraphs = String(translate('welcomeBody')).split('\n\n')
    return h(
      'dialog',
      {
        ref: dialogRef,
        className: 'dsh-td-welcome-dialog',
        'data-phytory-welcome-notice': '',
        'aria-labelledby': 'phytory-welcome-notice-title',
        onCancel: (event) => { event.preventDefault() },
      },
      h(
        'div',
        { className: 'dsh-td-welcome-head' },
        h(BrandMark, { size: 34 }),
        h(
          'h2',
          {
            id: 'phytory-welcome-notice-title',
            ref: titleRef,
            className: 'dsh-td-welcome-title',
            tabIndex: -1,
          },
          translate('welcomeTitle'),
        ),
      ),
      h(
        'div',
        { className: 'dsh-td-welcome-copy' },
        paragraphs.map((paragraph, idx) => h('p', { key: idx }, paragraph)),
      ),
      state.error ? h('p', { className: 'dsh-td-welcome-error', role: 'alert' }, translate('welcomeError')) : null,
      h(
        'div',
        { className: 'dsh-td-welcome-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-welcome-primary',
            disabled: saving,
            'data-phytory-welcome-continue': '',
            onClick: () => { void acknowledge() },
          },
          translate('welcomeContinue'),
        ),
      ),
    )
  }

  return {
    SidebarIcon,
    WorkbenchIcon,
    BrandMark,
    BrandName,
    NativeWorkbenchPage,
    CanvasSidebar,
    WorkbenchWorkspaces,
    PhytoryWelcomeNotice,
    openCanvasWorkbench,
    openSessionWorkbench,
    createNewSessionInScope,
    syncWorkspaceFilterToWorkbench,
  }
}
