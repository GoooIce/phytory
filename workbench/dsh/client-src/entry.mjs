/**
 * Thin Cordis slot entry for `dsh-thoughtdag`.
 *
 * Wires the modular Host Execution Bridge, ADR-0014 Model Connection controller,
 * Sidebar/Workspace/Theme shell, and extracted host shell stylesheet into
 * `window.__ModuleLoader__.load({ id: 'dsh-thoughtdag', factory })`.
 */

import { createFloatingPopover } from './floating-popover.mjs'
import {
  WORKBENCH_PANEL_ID,
  createHostBridge,
  resolveWorkbenchDevOrigin,
} from './host-bridge.mjs'
import {
  createModelConnectionComponents,
  createModelConnectionController,
  resolveAccountCallbackOrigin,
} from './model-connection.mjs'
import {
  BRAND_DOC_TITLE,
  PHYTORY_LOCALE_KEY,
  WB_NS,
  WORKBENCH_LOCALE_DICTS,
  createSidebarShellComponents,
  normalizeHostWorkbenchLocale,
  rebrandUpstreamLocaleDicts,
} from './sidebar-shell.mjs'

export const DSH_THOUGHTDAG_INJECT = Object.freeze([
  'sessions',
  'uiSession',
  'uiWorkspace',
  'workspaces',
  'slots',
  'locale',
  'layout',
  'remote',
  'remote.session',
])

export const HOST_SHELL_CSS_ID = 'dsh-thoughtdag/client.css'

export function injectHostShellCss(doc, cssText) {
  if (!doc || !doc.head || typeof doc.head.querySelector !== 'function') return null
  let styleEl = doc.head.querySelector(`style[data-plugin-css="${HOST_SHELL_CSS_ID}"]`)
  if (!styleEl) {
    if (typeof doc.createElement !== 'function') return null
    styleEl = doc.createElement('style')
    styleEl.setAttribute('data-plugin', 'dsh-thoughtdag')
    styleEl.setAttribute('data-plugin-css', HOST_SHELL_CSS_ID)
    doc.head.append?.(styleEl)
  }
  styleEl.textContent = cssText
  return styleEl
}

export function createDshThoughtDagPlugin(requireFn, runtime = {}) {
  const pluginExports = {}

  let React = null
  try { React = requireFn('react') } catch { React = null }
  let ReactDOM = runtime.ReactDOM ?? null
  if (!ReactDOM) {
    try { ReactDOM = requireFn('react-dom') } catch { ReactDOM = null }
  }

  pluginExports.inject = [...DSH_THOUGHTDAG_INJECT]
  pluginExports.apply = (ctx) => {
    const win = runtime.win ?? globalThis.window ?? globalThis
    const doc = runtime.doc ?? globalThis.document ?? null
    const storage = runtime.storage ?? globalThis.localStorage ?? null
    const loc = runtime.loc ?? globalThis.location ?? { search: '', protocol: '', origin: '' }
    const navigatorObj = runtime.navigatorObj ?? globalThis.navigator ?? null
    const fetchImpl = runtime.fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
    const CustomEventCtor = runtime.CustomEventCtor ?? (typeof CustomEvent === 'function' ? CustomEvent : null)
    const AbortControllerCtor = runtime.AbortControllerCtor ?? (typeof AbortController === 'function' ? AbortController : null)
    const requestAnimationFrameFn = runtime.requestAnimationFrameFn
      ?? (typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame.bind(globalThis) : null)
    const cssEscape = runtime.cssEscape
      ?? (typeof globalThis.CSS?.escape === 'function' ? globalThis.CSS.escape.bind(globalThis.CSS) : null)
    const ElementCtor = runtime.ElementCtor ?? (typeof globalThis.Element === 'function' ? globalThis.Element : null)
    const transport = runtime.transport ?? globalThis.__DSH_TRANSPORT__ ?? null
    const cssText = typeof runtime.cssText === 'string' ? runtime.cssText : ''
    const isDesktop = typeof runtime.isDesktop === 'function'
      ? runtime.isDesktop
      : () => Boolean(globalThis.phytoryDesktop || (loc && loc.protocol === 'phytory-app:'))
    const hasDshDesktop = typeof runtime.hasDshDesktop === 'boolean'
      ? runtime.hasDshDesktop
      : ('dshDesktop' in globalThis)

    const setTimer = (fn, ms) => (typeof win?.setTimeout === 'function' ? win.setTimeout(fn, ms) : setTimeout(fn, ms))
    const clearTimer = (id) => (typeof win?.clearTimeout === 'function' ? win.clearTimeout(id) : clearTimeout(id))

    const workbenchDevOrigin = resolveWorkbenchDevOrigin({ storage, transport })
    const WORKBENCH_ENTRY = workbenchDevOrigin ? workbenchDevOrigin + '/src/main.tsx' : '/thoughtdag/workbench.mjs'
    try {
      if (!win.__workbenchPerf) win.__workbenchPerf = { loadStart: performance.now() }
    } catch { /* frozen window */ }

    if (!(React && ctx.slots && ctx.layout && ctx.locale && typeof ctx.effect === 'function')) {
      console.warn('[dsh-thoughtdag] native workbench needs the main and sidebar.panellist slots; no workbench on this host')
      return pluginExports
    }

    const h = React.createElement
    injectHostShellCss(doc, cssText)

    let workbenchLoad = null
    const loadWorkbench = () => {
      if (workbenchLoad === null) {
        if (typeof runtime.importWorkbench === 'function') {
          workbenchLoad = Promise.resolve().then(() => runtime.importWorkbench(WORKBENCH_ENTRY))
        } else {
          workbenchLoad = (async () => {
            if (workbenchDevOrigin) {
              console.info('[dsh-thoughtdag] workbench dev entry:', WORKBENCH_ENTRY)
              if (typeof win.$RefreshReg$ !== 'function') {
                try {
                  const refresh = await import(workbenchDevOrigin + '/@react-refresh')
                  if (typeof refresh.injectIntoGlobalHook === 'function') refresh.injectIntoGlobalHook(win)
                  win.$RefreshReg$ = () => {}
                  win.$RefreshSig$ = () => (type) => type
                } catch (error) {
                  console.warn('[dsh-thoughtdag] workbench HMR preamble failed:', error)
                }
              }
            }
            return import(WORKBENCH_ENTRY)
          })()
        }
      }
      return workbenchLoad
    }
    void loadWorkbench().catch(() => {})
    const bridgeReady = loadWorkbench()
      .then((module) => module?.sidebarBridge ?? null)
      .catch((error) => {
        console.warn('[dsh-thoughtdag] sidebar bridge unavailable:', error)
        return null
      })

    const hasCordisInject = typeof ctx.inject === 'function'
    const remoteSessionSvc = ctx.remote?.session ?? null
    let remoteModelsSvc = hasCordisInject ? null : (ctx.remote?.models ?? null)
    let uiSessionStatusSvc = null
    let remotePresetsSvc = null
    let remoteSkillsSvc = null
    let remoteFileRefsSvc = null
    let remoteWorkspaceSvc = hasCordisInject ? null : (ctx.remote?.workspace ?? null)
    let remoteSettingsSvc = hasCordisInject ? null : (ctx.remote?.settings ?? null)
    let remoteCredentialsSvc = hasCordisInject ? null : (ctx.remote?.credentials ?? null)
    let remoteLlmSvc = hasCordisInject ? null : (ctx.remote?.llm ?? null)
    let remoteAccountSvc = hasCordisInject ? null : (ctx.remote?.account ?? null)
    let remoteCuaAccessSvc = hasCordisInject ? null : (ctx.remote?.cuaAccess ?? null)
    let fileUploadSvc = hasCordisInject ? null : (ctx.fileUpload ?? null)
    let onRemoteConnectionServicesChanged = null
    let onRemoteAccountServiceReady = null
    let onSessionStatusChanged = null
    let onCuaAccessChanged = null

    if (hasCordisInject) {
      try {
        ctx.inject(['remote', 'remote.models'], (rCtx) => {
          let svc = null
          try { svc = rCtx.remote?.models ?? null } catch { svc = null }
          if (!svc && typeof rCtx.get === 'function') {
            try { svc = rCtx.get('remote.models') ?? null } catch { svc = null }
          }
          remoteModelsSvc = svc
          onRemoteConnectionServicesChanged?.()
          if (typeof rCtx.effect === 'function') {
            rCtx.effect(() => () => {
              if (remoteModelsSvc === svc) {
                remoteModelsSvc = null
                onRemoteConnectionServicesChanged?.()
              }
            }, 'dsh-thoughtdag: remote.models')
          }
        })
      } catch { /* optional in dsh 0.2.x */ }
      try {
        ctx.inject(['uiSession', 'uiSession.sessionStatus'], (sCtx) => {
          let svc = null
          try { svc = sCtx.uiSession?.sessionStatus ?? null } catch { svc = null }
          if (!svc && typeof sCtx.get === 'function') {
            try { svc = sCtx.get('uiSession.sessionStatus') ?? null } catch { svc = null }
          }
          uiSessionStatusSvc = svc
          onSessionStatusChanged?.()
          if (typeof sCtx.effect === 'function') {
            sCtx.effect(() => () => {
              if (uiSessionStatusSvc === svc) {
                uiSessionStatusSvc = null
                onSessionStatusChanged?.()
              }
            }, 'dsh-thoughtdag: uiSession.sessionStatus')
          }
        })
      } catch { /* optional in dsh 0.2.x */ }
      try {
        ctx.inject(['remote', 'remote.agentPresets'], (rCtx) => {
          remotePresetsSvc = rCtx.remote?.agentPresets ?? null
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.skills'], (rCtx) => {
          remoteSkillsSvc = rCtx.remote?.skills ?? null
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.fileReferences'], (rCtx) => {
          remoteFileRefsSvc = rCtx.remote?.fileReferences ?? null
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.workspace'], (rCtx) => {
          remoteWorkspaceSvc = rCtx.remote?.workspace ?? null
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.settings'], (rCtx) => {
          remoteSettingsSvc = rCtx.remote?.settings ?? null
          onRemoteConnectionServicesChanged?.()
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.credentials'], (rCtx) => {
          remoteCredentialsSvc = rCtx.remote?.credentials ?? null
          onRemoteConnectionServicesChanged?.()
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.llm'], (rCtx) => {
          remoteLlmSvc = rCtx.remote?.llm ?? null
          onRemoteConnectionServicesChanged?.()
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.account'], (rCtx) => {
          remoteAccountSvc = rCtx.remote?.account ?? null
          onRemoteAccountServiceReady?.()
        })
      } catch { /* optional */ }
      try {
        ctx.inject(['remote', 'remote.cuaAccess'], (rCtx) => {
          let svc = null
          try { svc = rCtx.remote?.cuaAccess ?? null } catch { svc = null }
          if (!svc && typeof rCtx.get === 'function') {
            try { svc = rCtx.get('remote.cuaAccess') ?? null } catch { svc = null }
          }
          remoteCuaAccessSvc = svc
          onCuaAccessChanged?.()
          if (typeof rCtx.effect === 'function') {
            rCtx.effect(() => () => {
              if (remoteCuaAccessSvc === svc) {
                remoteCuaAccessSvc = null
                onCuaAccessChanged?.()
              }
            }, 'dsh-thoughtdag: remote.cuaAccess')
          }
        })
      } catch { /* optional when ui-cua is disabled */ }
      try {
        ctx.inject(['fileUpload'], (fCtx) => {
          let svc = null
          try { svc = fCtx.fileUpload ?? null } catch { svc = null }
          if (!svc && typeof fCtx.get === 'function') {
            try { svc = fCtx.get('fileUpload') ?? null } catch { svc = null }
          }
          fileUploadSvc = svc
          if (typeof fCtx.effect === 'function') {
            fCtx.effect(() => () => {
              if (fileUploadSvc === svc) fileUploadSvc = null
            }, 'dsh-thoughtdag: fileUpload')
          }
        })
      } catch { /* optional in older dsh runtimes */ }
    }

    ctx.effect(() => ctx.locale.register(WB_NS, WORKBENCH_LOCALE_DICTS), 'dsh-thoughtdag: workbench dictionaries')
    const tWorkbench = ctx.locale.bind(WB_NS)

    const hostBridge = createHostBridge({
      sessions: ctx.sessions,
      uiSession: ctx.uiSession,
      uiWorkspace: ctx.uiWorkspace,
      workspaces: ctx.workspaces,
      layout: ctx.layout,
      locale: ctx.locale,
      onLocaleChange: typeof ctx.on === 'function'
        ? (listener) => ctx.on('locale/change', listener)
        : null,
      getRemoteSession: () => remoteSessionSvc,
      getRemoteModels: () => remoteModelsSvc,
      getSessionStatus: () => uiSessionStatusSvc,
      getRemotePresets: () => remotePresetsSvc,
      getRemoteSkills: () => remoteSkillsSvc,
      getRemoteFileRefs: () => remoteFileRefsSvc,
      getRemoteWorkspace: () => remoteWorkspaceSvc,
      getRemoteCuaAccess: () => remoteCuaAccessSvc,
      getFileUpload: () => fileUploadSvc,
      fetchImpl,
      tWorkbench,
      workbenchPanelId: WORKBENCH_PANEL_ID,
    })

    onSessionStatusChanged = () => { hostBridge.syncSessionStatus() }
    onCuaAccessChanged = () => { hostBridge.syncCuaAccess?.() }

    ctx.effect(() => {
      let storedLocale = null
      try {
        storedLocale = normalizeHostWorkbenchLocale(storage?.getItem?.(PHYTORY_LOCALE_KEY))
      } catch {
        storedLocale = null
      }
      if (storedLocale) {
        hostBridge.setLocale(storedLocale)
      }
      return hostBridge.subscribeLocale((nextLocale) => {
        try { storage?.setItem?.(PHYTORY_LOCALE_KEY, nextLocale) } catch { /* ignore */ }
      })
    }, 'dsh-thoughtdag: locale synchronization')

    const getColorScheme = () => {
      try {
        const themeSvc = (typeof ctx.get === 'function' ? ctx.get('theme') : null) ?? ctx.theme
        const scheme = typeof themeSvc?.getTheme === 'function' ? themeSvc.getTheme()?.active?.colorScheme : 'light'
        return scheme === 'dark' ? 'dark' : 'light'
      } catch {
        return 'light'
      }
    }

    const emitModelConnectionChanged = () => {
      try {
        if (typeof win?.dispatchEvent === 'function' && typeof CustomEventCtor === 'function') {
          win.dispatchEvent(new CustomEventCtor('phytory-model-connection-changed'))
        }
      } catch { /* ignore */ }
    }

    const modelConnection = createModelConnectionController({
      getRemoteSettings: () => remoteSettingsSvc,
      getRemoteCredentials: () => remoteCredentialsSvc,
      getRemoteLlm: () => remoteLlmSvc,
      getRemoteAccount: () => remoteAccountSvc,
      getRemoteModels: () => remoteModelsSvc,
      getRemoteSession: () => remoteSessionSvc,
      openRemoteStream: (spec) => {
        try {
          return typeof ctx.remote?.$stream === 'function' ? ctx.remote.$stream(spec) : null
        } catch {
          return null
        }
      },
      getModelCatalog: () => hostBridge.canvasExecution.getModelCatalog(),
      getActiveLocale: () => (typeof ctx.locale?.getSnapshot === 'function' ? ctx.locale.getSnapshot()?.active : null) || 'zh-CN',
      getColorScheme,
      isDesktop,
      resolveCallbackOrigin: () => resolveAccountCallbackOrigin({
        streamBaseUrl: transport?.streamBaseUrl ?? globalThis.__DSH_TRANSPORT__?.streamBaseUrl,
        locationOrigin: loc?.origin,
      }),
      openExternalWindow: (url, target, features) => win?.open?.(url, target, features) ?? null,
      emitChanged: emitModelConnectionChanged,
    })

    hostBridge.bindModelConnection({
      openModal: (options) => modelConnection.openModal(options),
      getSummary: () => modelConnection.getSummary(),
    })

    onRemoteConnectionServicesChanged = () => { void modelConnection.refresh() }
    onRemoteAccountServiceReady = () => {
      modelConnection.startAccountStream()
      void modelConnection.refresh()
    }

    try { win.__dshThoughtDagHost = hostBridge.hostApi } catch { /* frozen window */ }

    const { FloatingPopover } = createFloatingPopover({
      React,
      ReactDOM,
      doc,
      win,
      requestAnimationFrameFn,
    })

    const shellComponents = createSidebarShellComponents({
      React,
      ctx,
      hostBridge,
      loadWorkbench,
      bridgeReady,
      tWorkbench,
      FloatingPopover,
      workbenchPanelId: WORKBENCH_PANEL_ID,
      workbenchDevOrigin,
      env: {
        win,
        doc,
        storage,
        fetchImpl,
        CustomEventCtor,
        AbortControllerCtor,
        requestAnimationFrameFn,
        cssEscape,
        ElementCtor,
      },
    })

    const {
      WorkbenchIcon,
      BrandMark,
      BrandName,
      NativeWorkbenchPage,
      CanvasSidebar,
      WorkbenchWorkspaces,
      PhytoryWelcomeNotice,
    } = shellComponents

    const {
      PhytoryModelConnectionLauncher,
      PhytoryModelConnectionOnboarding,
    } = createModelConnectionComponents({
      React,
      controller: modelConnection,
      BrandMark,
      FloatingPopover,
      tWorkbench,
      env: {
        win,
        doc,
        navigatorObj,
        requestAnimationFrameFn,
        getColorScheme,
        openExternalWindow: (url, target, features) => win?.open?.(url, target, features) ?? null,
      },
    })

    ctx.effect(() => {
      let active = true
      const restore = []
      if (doc) {
        const prevTitle = doc.title
        if (!prevTitle || /^\s*DeepSeek Harness\s*$/i.test(prevTitle)) {
          doc.title = BRAND_DOC_TITLE
          restore.push(() => { if (doc.title === BRAND_DOC_TITLE) doc.title = prevTitle })
        }
      }
      loadWorkbench().then(({ BRAND }) => {
        if (!active || !BRAND) return
        if (doc && (!doc.title || /^\s*DeepSeek Harness\s*$/i.test(doc.title))) {
          doc.title = BRAND.displayName
        }
        for (const icon of doc?.head?.querySelectorAll?.('link[rel="icon"]') ?? []) {
          const href = icon.getAttribute('href')
          const type = icon.getAttribute('type')
          icon.setAttribute('href', BRAND.assets.mark)
          icon.setAttribute('type', 'image/png')
          restore.push(() => {
            if (icon.getAttribute('href') !== BRAND.assets.mark) return
            if (href === null) icon.removeAttribute('href')
            else icon.setAttribute('href', href)
            if (type === null) icon.removeAttribute('type')
            else icon.setAttribute('type', type)
          })
        }
      }).catch(() => {})
      return () => { active = false; restore.forEach(dispose => dispose()) }
    })

    ctx.effect(() => {
      let alive = true
      let dispose = null
      void loadWorkbench().then((module) => {
        if (!alive || typeof module?.startDesktopMenuController !== 'function') return
        dispose = module.startDesktopMenuController({
          openWorkbench: () => hostBridge.hostApi.openWorkbench?.(),
          isWorkbenchPanelActive: () => hostBridge.isWorkbenchPanelActive(),
          toggleSidebar: () => ctx.layout?.toggleSidebar?.(),
          createSessionInScope: async ({ workspaceId } = {}) => shellComponents.createNewSessionInScope({
            workspaceId,
            bridge: module.sidebarBridge ?? null,
          }),
        })
      }).catch(() => {})
      return () => {
        alive = false
        try { dispose?.() } catch { /* ignore */ }
      }
    }, 'dsh-thoughtdag: desktop menu command bridge')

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

    ctx.slots.inject('sidebar.workspaces', () => {
      try {
        return ctx.slots.register({
          name: 'sidebar.workspaces',
          priority: -100,
          locale: WB_NS,
          inject: () => ({
            projects: { ready: () => bridgeReady },
            openSession: hostBridge.openSession,
            currentSession: hostBridge.currentSession,
          }),
        }, WorkbenchWorkspaces)
      } catch (error) {
        console.error('[dsh-thoughtdag] sidebar.workspaces shadow failed; keeping the host browser:', error)
        return () => {}
      }
    })

    const noopSectionScroller = () => ({ ref: () => {}, scrollToTop: () => {} })
    ctx.slots.inject('sidebar', () => ctx.slots.register({
      name: 'sidebar',
      locale: WB_NS,
      children: {
        'sidebar.brand.mark': { kind: 'single', scope: 'root' },
        'sidebar.brand.name': { kind: 'single', scope: 'root' },
        'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
        'sidebar.workspaces': {
          kind: 'single',
          scope: 'root',
          inject: {
            hooks: {
              sectionScroller: (_standard, hookContext) => hookContext?.useSectionScroller ?? noopSectionScroller,
            },
          },
        },
        'sidebar.settings': { kind: 'single', scope: 'root' },
        'sidebar.footer.action': { kind: 'list', scope: 'root' },
      },
    }, CanvasSidebar))

    ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({
      name: 'sidebar.brand.mark',
      priority: -100,
    }, ({ size, omitTitle }) => h(BrandMark, { size, omitTitle })))

    ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
      name: 'sidebar.brand.name',
      priority: -100,
    }, BrandName))

    ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({
      name: 'conversation.hero.brand.mark',
      priority: -100,
    }, ({ size = 44 } = {}) => h(BrandMark, { size })))

    ctx.effect(() => {
      try { rebrandUpstreamLocaleDicts(ctx.locale) } catch { /* best-effort */ }
      const timer = setTimer(() => { try { rebrandUpstreamLocaleDicts(ctx.locale) } catch { /* ignore */ } }, 600)
      return () => { clearTimer(timer) }
    }, 'dsh-thoughtdag: rebrand upstream locale copy')

    if (!hasDshDesktop) {
      ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
        name: 'settings.onboarding',
        id: 'welcome-notice',
        order: -100,
        priority: -100,
        locale: WB_NS,
      }, PhytoryWelcomeNotice))
    }

    ctx.effect(() => {
      if (remoteAccountSvc) modelConnection.startAccountStream()
      void modelConnection.refresh()
      const disposers = []
      let remoteEventBus = null
      try {
        if (typeof ctx.remote?.$on === 'function') remoteEventBus = ctx.remote
      } catch { /* strict Cordis proxy without remote.$on */ }
      if (remoteEventBus) {
        for (const evt of ['settings/document-updated', 'credentials/reference-updated', 'llm/adapters-updated']) {
          try {
            const off = remoteEventBus.$on(evt, () => {
              void modelConnection.refresh()
              emitModelConnectionChanged()
            })
            if (typeof off === 'function') disposers.push(off)
          } catch { /* ignore */ }
        }
      }
      return () => {
        for (const off of disposers) {
          try { off() } catch { /* ignore */ }
        }
        modelConnection.dispose()
      }
    }, 'dsh-thoughtdag: model connection lifecycle')

    ctx.slots.inject('settings.launcher', () => ctx.slots.register({
      name: 'settings.launcher',
      priority: -100,
      locale: WB_NS,
    }, PhytoryModelConnectionLauncher))

    ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
      name: 'settings.onboarding',
      id: 'deepseek-official',
      order: 0,
      priority: -100,
      locale: WB_NS,
    }, PhytoryModelConnectionOnboarding))

    if (new URLSearchParams(loc?.search ?? '').get('inspector') !== '1') {
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'experimental-inspector.launcher',
        priority: -100,
      }, () => null))
    }

    if (new URLSearchParams(loc?.search ?? '').get('tdPanel') !== 'off' && typeof ctx.layout.selectPanel === 'function') {
      let tries = 0
      const openDefault = () => {
        try {
          ctx.layout.selectPanel(WORKBENCH_PANEL_ID)
        } catch {
          if (tries++ < 20) setTimer(openDefault, 50)
        }
      }
      setTimer(openDefault, 0)
    }

    setTimer(() => {
      if (!registered) console.warn('[dsh-thoughtdag] native workbench did not reach the sidebar panel list')
    }, 2500)
  }

  return pluginExports
}

export function registerDshThoughtDagClient(win = globalThis.window, runtime = {}) {
  win.__ModuleLoader__.load({
    id: 'dsh-thoughtdag',
    factory: (requireFn) => createDshThoughtDagPlugin(requireFn, { ...runtime, win }),
  })
}
