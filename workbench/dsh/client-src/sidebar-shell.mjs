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
  DEFAULT_WORKSPACE_DIRECTORY,
  PHYTORY_LOCALE_KEY,
  PHYTORY_THEME_KEY,
  SESSION_PAGE_SIZE,
  SIDEBAR_GROUP_EXPANSION_KEY,
  SIDEBAR_NOTE_DISMISS_MS,
  SIDEBAR_SECTIONS_KEY,
  TREE_WATERMARK_AUTO_MAX,
  TREE_WATERMARK_BASE,
  UNGROUPED_WORKSPACE_KEY,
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
  workspaceDisplayTitle,
} from './sidebar-locale.mjs'
import { createSidebarPrimitives } from './sidebar-primitives.mjs'
import {
  NARROW_DESKTOP_MAX_WIDTH,
  NARROW_DESKTOP_MEDIA_QUERY,
  applyHostPhytoryTheme,
  computePresentationCollapseTransition,
  computeResponsiveSidebarTransition,
  deriveWorkspaceTreeGroups,
  extractArchiveActivity,
  formatActivityLabel,
  isNarrowDesktopViewport,
  isSessionContentSearchDisabledError,
  normalizePhytoryTheme,
  readSidebarGroupExpansion,
  readSidebarSectionsState,
  resolveActiveSessionModeId,
  resolveSessionTimeBucket,
  sessionRowActive,
  shouldAutoCollapseForPresentation,
  writeSidebarGroupExpansion,
  writeSidebarSectionsState,
} from './sidebar-pure.mjs'

export {
  BRAND_DOC_TITLE,
  CANVAS_FOLD_LIMIT,
  DEFAULT_WORKSPACE_DIRECTORY,
  NARROW_DESKTOP_MAX_WIDTH,
  NARROW_DESKTOP_MEDIA_QUERY,
  PHYTORY_LOCALE_KEY,
  PHYTORY_THEME_KEY,
  SESSION_PAGE_SIZE,
  SIDEBAR_GROUP_EXPANSION_KEY,
  SIDEBAR_NOTE_DISMISS_MS,
  SIDEBAR_SECTIONS_KEY,
  TREE_WATERMARK_AUTO_MAX,
  TREE_WATERMARK_BASE,
  UNGROUPED_WORKSPACE_KEY,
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
  deriveWorkspaceTreeGroups,
  extractArchiveActivity,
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
  readSidebarGroupExpansion,
  readSidebarSectionsState,
  rebrandUpstreamLocaleDicts,
  resolveActiveSessionModeId,
  resolveSessionTimeBucket,
  sessionRowActive,
  shouldAutoCollapseForPresentation,
  defaultTWorkbench as tWorkbench,
  workspaceDisplayTitle,
  writeSidebarGroupExpansion,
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
        const wsSnapshot = ctx.workspaces?.list?.getSnapshot?.()
        const wsItems = Array.isArray(wsSnapshot?.items) ? wsSnapshot.items : []
        const fallbackWsId = (typeof hostBridge?.researchMaterials?.getDefaultWorkspaceId === 'function'
          ? hostBridge.researchMaterials.getDefaultWorkspaceId()
          : null) ?? wsItems[0]?.workspaceId ?? null
        const activeWsId = (typeof liveMode?.workspaceId === 'string' && liveMode.workspaceId.trim())
          || fallbackWsId
          || null
        if (liveMode?.route === 'session') {
          await createNewSessionInScope({
            workspaceId: activeWsId,
            bridge,
            onError: setHomeError,
          })
        } else {
          if (typeof bridge?.createProject !== 'function') {
            throw new Error('Workbench canvas bridge unavailable')
          }
          const createdId = await Promise.resolve(
            activeWsId ? bridge.createProject(undefined, { workspaceId: activeWsId }) : bridge.createProject(),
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
        }, {
          hookContext: {
            useSectionScroller: () => ({ ref: () => {}, scrollToTop: () => {} }),
          },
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

  const handleMenuKeyDown = (event) => {
    const key = event?.key
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
    const container = event?.currentTarget
    if (!container || typeof container.querySelectorAll !== 'function') return
    const items = [...container.querySelectorAll('button[role^="menuitem"]')]
      .filter((item) => !item.disabled && item.getAttribute?.('aria-disabled') !== 'true')
    if (items.length === 0) return
    const active = doc?.activeElement
    const current = items.indexOf(active)
    const nextIndex = key === 'Home'
      ? 0
      : key === 'End'
        ? items.length - 1
        : current < 0
          ? (key === 'ArrowUp' ? items.length - 1 : 0)
          : (current + (key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
    event.preventDefault?.()
    items[nextIndex]?.focus?.()
  }

  const WorkbenchWorkspaces = (props) => {
    const {
      wide,
      expandSidebar,
      useSessions,
      useWorkspaces,
      renderSlot,
      renderFactorySlot,
      projects: projectBridge,
      openSession: openHostSession,
      currentSession: readCurrentSession,
      isWorkbenchActive = true,
    } = props

    const sessionState = useSessions((state) => state)
    const workspaceState = useWorkspaces((state) => state)
    const [searchQuery, setSearchQuery] = React.useState('')
    const initialExpansionRef = React.useRef(null)
    if (initialExpansionRef.current === null) {
      initialExpansionRef.current = readSidebarGroupExpansion(storage)
    }
    const [groupExpansion, setGroupExpansion] = React.useState(initialExpansionRef.current)
    const groupExpansionRef = React.useRef(groupExpansion)
    groupExpansionRef.current = groupExpansion
    const setGroupExpanded = (key, expanded) => {
      setGroupExpansion((prev) => {
        const next = { ...prev, [key]: Boolean(expanded) }
        groupExpansionRef.current = next
        writeSidebarGroupExpansion(storage, next)
        return next
      })
    }
    const [canvasWatermarks, setCanvasWatermarks] = React.useState({})
    const [sessionWatermarks, setSessionWatermarks] = React.useState({})
    const [showArchivedCanvasesByGroup, setShowArchivedCanvasesByGroup] = React.useState({})
    const [showArchivedSessionsByGroup, setShowArchivedSessionsByGroup] = React.useState({})
    const [workbenchMode, setWorkbenchMode] = React.useState({
      route: 'canvas',
      sessionId: null,
      workspaceId: null,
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
    const [menuId, setMenuId] = React.useState(null)
    const [moveCanvasMenuId, setMoveCanvasMenuId] = React.useState(null)
    const [renaming, setRenaming] = React.useState(null)
    const [busyId, setBusyId] = React.useState(null)
    const [rowNote, setRowNote] = React.useState(null)
    const [archiveAsk, setArchiveAsk] = React.useState(null)
    const [content, setContent] = React.useState({ status: 'idle', items: [], hasMore: false, error: null })
    const [wsRenaming, setWsRenaming] = React.useState(null)
    const [wsAskDelete, setWsAskDelete] = React.useState(null)
    const [wsNote, setWsNote] = React.useState(null)
    const [dirFlowOpen, setDirFlowOpen] = React.useState(false)
    const [dirFlowBusy, setDirFlowBusy] = React.useState(false)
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

    const closeAllMenus = () => {
      setMenuId(null)
      setMoveCanvasMenuId(null)
    }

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
    const activeStatusMap = (workbenchMode.sessionActivities && typeof workbenchMode.sessionActivities === 'object')
      ? workbenchMode.sessionActivities
      : sessionActivities

    const defaultWorkspaceTitle = tWorkbench('defaultWorkspaceName')
    const ungroupedTitle = tWorkbench('ungroupedWorkspace')

    const tree = deriveWorkspaceTreeGroups({
      workspaces: workspaceState?.items ?? [],
      projects: projectState.projects ?? [],
      sessions: sessionState,
      searchQuery,
      sessionFilter,
      associations,
      pinnedSessionIds: workspaceState?.pinnedSessionIds ?? [],
      archivedSessionIds: workspaceState?.archivedSessionIds ?? [],
      currentSessionId: currentId,
      activeProjectId: projectState.activeId,
      activeSessionModeId,
      isWorkbenchActive,
      route: workbenchMode.route,
      sessionActivities: activeStatusMap,
      groupExpansion,
      canvasWatermarks,
      sessionWatermarks,
      sessionLabel,
      localizedDefaultWorkspaceTitle: defaultWorkspaceTitle,
      ungroupedTitle,
    })

    const {
      workspaceItems,
      needle,
      groups,
      pinned,
      allAssociatedIds,
      scopedAssociations,
      unavailableAssociations,
      inScope,
    } = tree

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
      return matched ? matched.workspaceId : undefined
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
    const createSessionInWorkspace = async (workspace) => {
      setSessionError(null)
      setSessionFilter('')
      if (workspace?.workspaceId) setGroupExpanded(workspace.workspaceId, true)
      try {
        await createNewSessionInScope({
          workspace,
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
    const openWorkspaceCreateDialogFallback = async () => {
      setWsNote(null)
      closeAllMenus()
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
        }
      } catch (error) {
        setWsNote({ kind: 'error', text: formatText('workspaceCreateFailed', { error: describeError(error) }) })
      }
    }
    const adoptWorkspacePath = async (rawPath) => {
      const trimmed = typeof rawPath === 'string' ? rawPath.trim() : ''
      if (!trimmed) return null
      setDirFlowBusy(true)
      setWsNote(null)
      try {
        let adopted = null
        if (typeof hostBridge?.researchMaterials?.createWorkspace === 'function') {
          adopted = await hostBridge.researchMaterials.createWorkspace({ path: trimmed })
        } else {
          adopted = await callWorkspaces('create', { path: trimmed })
        }
        setDirFlowOpen(false)
        if (adopted?.workspaceId) {
          setGroupExpanded(adopted.workspaceId, true)
        }
        const displayTitle = workspaceDisplayTitle(
          adopted?.title || trimmed.replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop() || trimmed,
          defaultWorkspaceTitle,
        )
        setWsNote({ kind: 'ok', text: formatText('workspaceAddedOk', { title: displayTitle }) })
        return adopted
      } catch (error) {
        setDirFlowOpen(false)
        setWsNote({ kind: 'error', text: formatText('workspaceAddFailed', { error: describeError(error) }) })
        return null
      } finally {
        setDirFlowBusy(false)
      }
    }
    const hasDirectoryFlowSlot = () => {
      if (typeof renderFactorySlot !== 'function' && typeof renderSlot !== 'function') return false
      const entries = typeof ctx.slots?.entries === 'function'
        ? ctx.slots.entries('sidebar.workspaces.directoryFlow')
        : (typeof ctx.slots?.entriesOfSlot === 'function' ? ctx.slots.entriesOfSlot('sidebar.workspaces.directoryFlow') : [])
      return Array.isArray(entries) && entries.length > 0
    }
    const handleAddWorkspace = async () => {
      if (dirFlowBusy) return
      setWsNote(null)
      closeAllMenus()
      if (hasDirectoryFlowSlot()) {
        setDirFlowOpen(true)
        return
      }
      if (typeof ctx.uiWorkspace?.pickDirectory === 'function') {
        try {
          const picked = typeof hostBridge?.researchMaterials?.pickDirectory === 'function'
            ? await hostBridge.researchMaterials.pickDirectory()
            : await ctx.uiWorkspace.pickDirectory()
          if (typeof picked === 'string' && picked.trim() !== '') {
            await adoptWorkspacePath(picked)
          }
          return
        } catch {
          // Host picker unavailable on this surface; fall back to WorkspaceInitDialog.
        }
      }
      await openWorkspaceCreateDialogFallback()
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
        setGroupExpanded(UNGROUPED_WORKSPACE_KEY, true)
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
        role: options.role ?? 'menuitem',
        ...(options.checked !== undefined ? { 'aria-checked': options.checked ? 'true' : 'false' } : {}),
        className: options.danger ? 'is-danger' : (options.className || undefined),
        'data-td-action': options.dataAction !== undefined ? options.dataAction : key,
        ...(options.extraProps ?? {}),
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
        onKeyDown: handleMenuKeyDown,
        'data-td-menu-root': '',
        'data-td-session-menu': session.id,
      },
      isArchived
        ? menuItem('unarchive', tWorkbench('actionUnarchive'), () => { closeAllMenus(); void unarchiveSession(session) }, busyId === session.id)
        : menuItem(
          pinned.has(session.id) ? 'unpin' : 'pin',
          tWorkbench(pinned.has(session.id) ? 'actionUnpin' : 'actionPin'),
          () => { closeAllMenus(); void togglePin(session) },
          busyId === session.id,
        ),
      isArchived ? null : menuItem('rename', tWorkbench('actionRename'), () => {
        closeAllMenus()
        setRenaming({ id: session.id, draft: session.title ?? '' })
      }, busyId === session.id),
      menuItem('fork', tWorkbench('actionFork'), () => { closeAllMenus(); void forkSession(session) }, busyId === session.id),
      menuItem(
        'session-associate',
        canReference
          ? formatText('actionLinkToCanvas', { name: projectState.activeName ?? tWorkbench('currentCanvasFallback') })
          : tWorkbench('actionOpenEditableCanvasToLink'),
        () => {
          const projectId = projectState.activeId
          closeAllMenus()
          void referenceSession(session, projectId)
        },
        !canReference || associations.status !== 'ready' || busyId === session.id,
      ),
      menuItem('open-in-host', tWorkbench('openInHostSession'), () => {
        closeAllMenus()
        try { openHostSession?.(session.id) } catch (error) { setSessionError(describeError(error)) }
      }, busyId === session.id),
      isArchived ? null : h('hr', { key: 'sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
      isArchived ? null : menuItem('archive', tWorkbench('actionArchive'), () => { closeAllMenus(); void archiveSession(session) }, busyId === session.id),
      menuItem('copy', tWorkbench('actionCopySessionId'), () => { closeAllMenus(); void copySessionId(session) }, false),
    )

    const addCanvas = async (targetWorkspaceId = null) => {
      setCanvasNote(null)
      setCanvasRenaming(null)
      const explicitWsId = typeof targetWorkspaceId === 'string' && targetWorkspaceId.trim()
        ? targetWorkspaceId.trim()
        : null
      if (explicitWsId) setGroupExpanded(explicitWsId, true)
      try {
        const createArgs = explicitWsId
          ? [undefined, { workspaceId: explicitWsId }]
          : []
        const id = await callBridge('createProject', ...createArgs)
        if (typeof id === 'string' && id !== '') {
          selectWorkbenchPanel()
          closeAllMenus()
        }
      } catch (error) {
        setCanvasNote({ kind: 'error', text: formatText('canvasCreateFailed', { error: describeError(error) }) })
      }
    }
    const moveCanvasToWorkspace = async (canvas, targetWorkspace) => {
      if (!canvas?.id || !targetWorkspace?.workspaceId) return
      closeAllMenus()
      setCanvasNote(null)
      try {
        const result = await callBridge('moveCanvasToWorkspace', canvas.id, targetWorkspace.workspaceId)
        if (result && typeof result === 'object' && result.ok === false) {
          throw new Error(result.error || result.reason || tWorkbench('operationIncomplete'))
        }
        setGroupExpanded(targetWorkspace.workspaceId, true)
        const targetLabel = workspaceDisplayTitle(targetWorkspace.title || targetWorkspace.workspaceId, defaultWorkspaceTitle)
        setCanvasNote({ kind: 'ok', text: formatText('canvasMovedOk', { title: targetLabel }) })
      } catch (error) {
        setCanvasNote({ kind: 'error', text: formatText('canvasMoveFailed', { error: describeError(error) }) })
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

    const renderCanvas = (canvas, isArchived) => {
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
      const isMoveView = moveCanvasMenuId === canvas.id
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
                  closeAllMenus()
                  setCanvasNote(null)
                  setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? '', created: false })
                },
            },
            h(SidebarIcon, { name: 'canvas', size: 15 }),
            h('span', { className: 'dsh-td-ws-label' }, canvas.name),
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
            onClick: () => {
              setMoveCanvasMenuId(null)
              setMenuId(menuId === menuKey ? null : menuKey)
            },
          },
          '⋯',
        ),
        menuId === menuKey
          ? h(
            FloatingPopover,
            {
              open: true,
              anchorRef: canvasAnchorRef,
              onClose: () => {
                setMoveCanvasMenuId((cur) => (cur === canvas.id ? null : cur))
                setMenuId((cur) => (cur === menuKey ? null : cur))
              },
              placement: 'bottom-end',
              offset: 4,
              minWidth: 196,
              estimatedWidth: 210,
              estimatedHeight: 248,
              scrollBehavior: 'close',
              role: 'menu',
              className: 'dsh-td-ws-menu',
              ariaLabel: formatText('canvasActionsAria', { name: canvas.name }),
              onKeyDown: handleMenuKeyDown,
              'data-td-menu-root': '',
              'data-td-canvas-menu': canvas.id,
            },
            isMoveView
              ? [
                h(
                  'div',
                  { key: 'move-head', className: 'dsh-td-ws-menu-header' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-td-ws-menu-back',
                      'data-td-move-canvas-back': '',
                      'aria-label': tWorkbench('moveCanvasBack'),
                      onClick: () => setMoveCanvasMenuId(null),
                    },
                    h(SidebarIcon, { name: 'arrowLeft', size: 13 }),
                  ),
                  h('span', { className: 'dsh-td-ws-menu-title' }, tWorkbench('moveCanvasMenuHeading')),
                ),
                h('hr', { key: 'move-sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
                workspaceItems.length === 0
                  ? h('div', { key: 'move-empty', className: 'dsh-td-ws-menu-status' }, tWorkbench('moveCanvasNoOtherWorkspaces'))
                  : workspaceItems.map((ws) => {
                    const isCurrent = canvas.workspaceId === ws.workspaceId
                    const wsLabel = workspaceDisplayTitle(ws.title || ws.workspaceId, defaultWorkspaceTitle)
                    return h(
                      'button',
                      {
                        key: `move-ws:${ws.workspaceId}`,
                        type: 'button',
                        role: 'menuitemradio',
                        'aria-checked': isCurrent ? 'true' : 'false',
                        disabled: isCurrent,
                        className: 'dsh-td-ws-move-option' + (isCurrent ? ' is-current' : ''),
                        'data-td-move-canvas-target': ws.workspaceId,
                        onClick: () => { void moveCanvasToWorkspace(canvas, ws) },
                      },
                      h(SidebarIcon, { name: 'folder', size: 14 }),
                      h('span', { className: 'dsh-td-ws-move-label' }, wsLabel),
                      isCurrent ? h('span', { className: 'dsh-td-ws-badge' }, tWorkbench('moveCanvasCurrentBadge')) : null,
                    )
                  }),
              ]
              : [
                !isArchived && isTitleLocked
                  ? h(
                    'div',
                    { key: 'lock-status', className: 'dsh-td-ws-menu-status', 'data-td-canvas-lock-status': canvas.id },
                    h(SidebarIcon, { name: 'lock', size: 12 }),
                    tWorkbench('canvasTitleLockedStatus'),
                  )
                  : null,
                menuItem('canvas-sessions', tWorkbench('actionCanvasSessions'), () => {
                  closeAllMenus()
                  setSessionFilter(canvas.id)
                }),
                isArchived ? null : menuItem('canvas-rename', tWorkbench('actionRenameCanvas'), () => {
                  closeAllMenus()
                  setCanvasNote(null)
                  setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? '', created: false })
                }),
                isArchived ? null : menuItem(
                  'canvas-move-workspace',
                  tWorkbench('actionMoveCanvasToWorkspace'),
                  () => setMoveCanvasMenuId(canvas.id),
                  workspaceItems.length === 0,
                ),
                isArchived ? null : menuItem('canvas-regenerate-title', tWorkbench('actionRegenerateTitle'), () => {
                  closeAllMenus()
                  void regenerateCanvasTitle(canvas)
                }),
                !isArchived && isTitleLocked ? menuItem('canvas-unlock-title', tWorkbench('actionUnlockTitle'), () => {
                  closeAllMenus()
                  void unlockCanvasTitle(canvas)
                }) : null,
                isArchived
                  ? menuItem('canvas-unarchive', tWorkbench('actionUnarchive'), () => { closeAllMenus(); void archiveCanvas(canvas, false) })
                  : menuItem('canvas-archive', tWorkbench('actionArchive'), () => { closeAllMenus(); void archiveCanvas(canvas, true) }),
                h('hr', { key: 'canvas-sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
                menuItem('canvas-delete', tWorkbench('actionDeleteEllipsis'), () => {
                  closeAllMenus()
                  setCanvasAskDelete({ id: canvas.id, name: canvas.name ?? canvas.id })
                }, false, { danger: true }),
              ],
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
            onClick: () => {
              setMoveCanvasMenuId(null)
              setMenuId(menuId === menuKey ? null : menuKey)
            },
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

    const renderWorkspaceGroup = (group) => {
      const wsId = group.workspaceId
      const menuKey = wsId ? `ws:${wsId}` : null
      const wsAnchorRef = menuKey ? getMenuAnchorRef(menuKey) : null
      const isRenaming = wsId !== null && wsRenaming !== null && wsRenaming.workspaceId === wsId
      const quickMode = workbenchMode.route === 'session' ? 'session' : 'canvas'
      const quickCreateLabel = formatText(
        quickMode === 'session' ? 'workspaceQuickNewSessionAria' : 'workspaceQuickNewCanvasAria',
        { title: group.title },
      )
      const showArchivedCanvases = Boolean(showArchivedCanvasesByGroup[group.key])
      const showArchivedSessions = Boolean(showArchivedSessionsByGroup[group.key])
      const toggleGroup = () => {
        if (group.expanded) {
          setCanvasWatermarks((prev) => {
            if (!Object.prototype.hasOwnProperty.call(prev, group.key)) return prev
            const next = { ...prev }
            delete next[group.key]
            return next
          })
          setSessionWatermarks((prev) => {
            if (!Object.prototype.hasOwnProperty.call(prev, group.key)) return prev
            const next = { ...prev }
            delete next[group.key]
            return next
          })
        }
        setGroupExpanded(group.key, !group.expanded)
      }

      const hasCanvasSubgroup = group.canvases.length > 0 || group.archivedCanvases.length > 0
      const hasSessionSubgroup = group.sessions.length > 0 || group.archivedSessions.length > 0

      return h(
        'div',
        {
          key: group.isUngrouped ? '__ungrouped__' : group.key,
          className: 'dsh-td-ws-group' + (group.isUngrouped ? ' is-ungrouped' : ''),
          role: 'treeitem',
          'aria-expanded': group.expanded ? 'true' : 'false',
          'data-td-workspace-group': group.key,
          ...(group.isUngrouped ? { 'data-td-ungrouped-group': '' } : {}),
        },
        h(
          'div',
          {
            className: 'dsh-td-ws-group-head' + (group.containsCurrent ? ' is-current' : ''),
            'data-td-workspace-header': group.key,
          },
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
                className: 'dsh-td-ws-group-toggle',
                'aria-expanded': group.expanded ? 'true' : 'false',
                'data-td-workspace-toggle': group.key,
                title: group.path ? `${group.title} (${group.path})` : group.title,
                onClick: toggleGroup,
              },
              h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
              group.isUngrouped ? null : h(SidebarIcon, { name: 'folder', size: 14 }),
              h('span', { className: 'dsh-td-ws-group-title' }, group.title),
            ),
          !group.isUngrouped && !isRenaming
            ? h(
              'div',
              { className: 'dsh-td-ws-group-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-td-ws-group-action',
                  'data-td-workspace-quick-create': wsId,
                  'data-td-quick-create-mode': quickMode,
                  'aria-label': quickCreateLabel,
                  title: quickCreateLabel,
                  onClick: () => {
                    if (quickMode === 'session') {
                      void createSessionInWorkspace(group.workspace)
                    } else {
                      void addCanvas(wsId)
                    }
                  },
                },
                h(SidebarIcon, { name: 'plus', size: 14 }),
              ),
              h(
                'button',
                {
                  ref: wsAnchorRef,
                  type: 'button',
                  className: 'dsh-td-ws-more dsh-td-ws-group-action',
                  'aria-haspopup': 'menu',
                  'aria-expanded': menuId === menuKey ? 'true' : 'false',
                  'aria-label': formatText('workspaceMoreActionsAria', { title: group.title }),
                  'data-td-workspace-more': wsId,
                  onClick: () => {
                    setMoveCanvasMenuId(null)
                    setMenuId(menuId === menuKey ? null : menuKey)
                  },
                },
                '⋯',
              ),
            )
            : null,
          menuKey && menuId === menuKey
            ? h(
              FloatingPopover,
              {
                open: true,
                anchorRef: wsAnchorRef,
                onClose: () => setMenuId((cur) => (cur === menuKey ? null : cur)),
                placement: 'bottom-end',
                offset: 4,
                minWidth: 188,
                estimatedWidth: 200,
                estimatedHeight: 168,
                scrollBehavior: 'close',
                role: 'menu',
                className: 'dsh-td-ws-menu',
                ariaLabel: formatText('workspaceActionsAria', { title: group.title }),
                onKeyDown: handleMenuKeyDown,
                'data-td-menu-root': '',
                'data-td-workspace-menu': wsId,
              },
              menuItem('ws-new-canvas', tWorkbench('newCanvas'), () => {
                closeAllMenus()
                void addCanvas(wsId)
              }),
              menuItem('ws-new-session', tWorkbench('newSession'), () => {
                closeAllMenus()
                void createSessionInWorkspace(group.workspace)
              }),
              menuItem('ws-rename', tWorkbench('actionRenameWorkspace'), () => {
                closeAllMenus()
                setWsRenaming({ workspaceId: wsId, title: group.workspace?.title ?? group.title, draft: group.title })
              }),
              h('hr', { key: 'ws-sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
              menuItem('ws-delete', tWorkbench('workspaceRemoveMenu'), () => {
                closeAllMenus()
                setWsAskDelete({ workspaceId: wsId, title: group.title })
              }, false, { danger: true }),
            )
            : null,
        ),
        group.expanded && (hasCanvasSubgroup || hasSessionSubgroup)
          ? h(
            'div',
            {
              className: 'dsh-td-ws-group-body',
              role: 'group',
              'data-td-workspace-body': group.key,
            },
            hasCanvasSubgroup
              ? h(
                'div',
                { className: 'dsh-td-ws-subgroup', 'data-td-subgroup': 'canvases' },
                group.canvases.length > 0
                  ? [
                    h(
                      'div',
                      {
                        key: 'cv-heading',
                        className: 'dsh-td-ws-subgroup-label',
                        'data-td-subgroup-heading': 'canvases',
                      },
                      tWorkbench('canvases'),
                    ),
                    ...group.visibleCanvases.map((project) => renderCanvas(project, false)),
                    group.hiddenCanvasCount > 0
                      ? h(
                        'button',
                        {
                          key: 'cv-more',
                          type: 'button',
                          className: 'dsh-td-ws-load-more',
                          'aria-expanded': 'false',
                          'data-td-canvases-show-more': group.key,
                          onClick: () => setCanvasWatermarks((prev) => ({
                            ...prev,
                            [group.key]: group.hiddenCanvasCount <= TREE_WATERMARK_BASE
                              ? Infinity
                              : group.canvasWatermark + TREE_WATERMARK_BASE,
                          })),
                        },
                        formatText('showMoreItemsTemplate', { count: group.hiddenCanvasCount }),
                      )
                      : (group.canvasesCanCollapse
                        ? h(
                          'button',
                          {
                            key: 'cv-less',
                            type: 'button',
                            className: 'dsh-td-ws-load-more',
                            'aria-expanded': 'true',
                            'data-td-canvases-show-less': group.key,
                            onClick: () => setCanvasWatermarks((prev) => {
                              const next = { ...prev }
                              delete next[group.key]
                              return next
                            }),
                          },
                          tWorkbench('showLessItems'),
                        )
                        : null),
                  ]
                  : null,
                group.archivedCanvases.length > 0
                  ? h(
                    'div',
                    { className: 'dsh-td-ws-section' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-td-ws-section-toggle',
                        'aria-expanded': showArchivedCanvases ? 'true' : 'false',
                        'data-td-canvas-archived-toggle': group.key,
                        onClick: () => setShowArchivedCanvasesByGroup((prev) => ({
                          ...prev,
                          [group.key]: !prev[group.key],
                        })),
                      },
                      h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
                      formatText('archivedCanvasesCount', { count: group.archivedCanvases.length }),
                    ),
                  )
                  : null,
                showArchivedCanvases ? group.archivedCanvases.map((canvas) => renderCanvas(canvas, true)) : null,
              )
              : null,
            hasSessionSubgroup
              ? h(
                'div',
                { className: 'dsh-td-ws-subgroup', 'data-td-subgroup': 'sessions' },
                group.sessions.length > 0
                  ? [
                    h(
                      'div',
                      {
                        key: 'sn-heading',
                        className: 'dsh-td-ws-subgroup-label',
                        'data-td-subgroup-heading': 'sessions',
                      },
                      tWorkbench('sessions'),
                    ),
                    ...group.visibleSessions.map((session) => renderSession(session, false)),
                    group.hiddenSessionCount > 0
                      ? h(
                        'button',
                        {
                          key: 'sn-more',
                          type: 'button',
                          className: 'dsh-td-ws-load-more',
                          'aria-expanded': 'false',
                          'data-td-sessions-show-more': group.key,
                          onClick: () => setSessionWatermarks((prev) => ({
                            ...prev,
                            [group.key]: group.hiddenSessionCount <= TREE_WATERMARK_BASE
                              ? Infinity
                              : group.sessionWatermark + TREE_WATERMARK_BASE,
                          })),
                        },
                        formatText('showMoreItemsTemplate', { count: group.hiddenSessionCount }),
                      )
                      : (group.sessionsCanCollapse
                        ? h(
                          'button',
                          {
                            key: 'sn-less',
                            type: 'button',
                            className: 'dsh-td-ws-load-more',
                            'aria-expanded': 'true',
                            'data-td-sessions-show-less': group.key,
                            onClick: () => setSessionWatermarks((prev) => {
                              const next = { ...prev }
                              delete next[group.key]
                              return next
                            }),
                          },
                          tWorkbench('showLessItems'),
                        )
                        : null),
                  ]
                  : null,
                group.archivedSessions.length > 0
                  ? h(
                    'div',
                    { className: 'dsh-td-ws-section' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-td-ws-section-toggle',
                        'aria-expanded': showArchivedSessions ? 'true' : 'false',
                        'data-td-archived-toggle': group.key,
                        onClick: () => setShowArchivedSessionsByGroup((prev) => ({
                          ...prev,
                          [group.key]: !prev[group.key],
                        })),
                      },
                      h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
                      formatText('archivedSectionCount', { count: group.archivedSessions.length }),
                    ),
                  )
                  : null,
                showArchivedSessions ? group.archivedSessions.map((session) => renderSession(session, true)) : null,
              )
              : null,
          )
          : null,
      )
    }

    const directoryFlowProps = {
      open: dirFlowOpen,
      busy: dirFlowBusy,
      onPicked: (path) => { void adoptWorkspacePath(path) },
      onCancel: () => setDirFlowOpen(false),
      onError: (message) => {
        setDirFlowOpen(false)
        setWsNote({ kind: 'error', text: String(message || tWorkbench('workspaceAddFailed').replace('{error}', '')) })
      },
    }
    const directoryFlowNode = hasDirectoryFlowSlot()
      ? (typeof renderFactorySlot === 'function'
        ? renderFactorySlot('directory.browser', directoryFlowProps, { fallback: null })
        : renderSlot('sidebar.workspaces.directoryFlow', directoryFlowProps))
      : null

    return h(
      'section',
      {
        className: 'dsh-td-ws',
        'data-td-workspaces': '',
        'data-td-workbench-route': workbenchMode.route,
      },
      h(
        'div',
        { className: 'dsh-td-ws-head', 'data-td-workspaces-header': '' },
        h('span', { className: 'dsh-td-ws-title' }, tWorkbench('workspaces')),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-ws-add-btn',
            'data-td-workspace-add': '',
            'aria-label': tWorkbench('addWorkspaceAria'),
            title: tWorkbench('addWorkspace'),
            disabled: dirFlowBusy,
            onClick: () => { void handleAddWorkspace() },
          },
          h(SidebarIcon, { name: 'plus', size: 13 }),
          h('span', null, tWorkbench('addWorkspace')),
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
      wsNote === null
        ? null
        : h(
          'div',
          {
            className: 'dsh-td-ws-banner' + (wsNote.kind === 'error' ? ' is-error' : ' is-ok'),
            role: wsNote.kind === 'error' ? 'alert' : 'status',
            'data-td-workspace-note': '',
          },
          h('span', { className: 'dsh-td-ws-banner-text' }, wsNote.text),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-ws-banner-close',
              'aria-label': tWorkbench('closeNotice'),
              onClick: () => setWsNote(null),
            },
            '×',
          ),
        ),
      h(
        'div',
        { className: 'dsh-td-ws-scroll' },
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
        sessionError === null ? null : h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-session-error': '' }, sessionError),
        h(
          'div',
          {
            className: 'dsh-td-ws-tree',
            role: 'tree',
            'aria-label': tWorkbench('workspaceTreeAria'),
            'data-td-workspace-tree': '',
          },
          groups.length === 0 && needle === '' && sessionFilter === ''
            ? h('div', { className: 'dsh-td-ws-empty', 'data-td-workspaces-empty': '' }, tWorkbench('noWorkspacesEmpty'))
            : groups.map((group) => renderWorkspaceGroup(group)),
        ),
        needle !== '' && groups.length === 0
          ? (sessionFilter === '' || associations.status === 'ready')
            ? (content.status === 'disabled'
              ? h('div', { className: 'dsh-td-ws-empty', 'data-td-no-match': '' }, tWorkbench('noTitleMatch'))
              : (content.status === 'ready' && contentItems.length === 0 && !content.hasMore
                ? h('div', { className: 'dsh-td-ws-empty', 'data-td-no-match': '' }, tWorkbench('noTitleOrContentMatch'))
                : null))
            : null
          : null,
        renderContentHits(),
      ),
      directoryFlowNode,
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
  }
}
