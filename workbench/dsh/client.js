// First-party native dsh client adapter, ported from dsh-thoughtdag 0.5.22.
// Upstream 7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f, MIT; see ../LICENSE and ../UPSTREAM.md.
// UI changes belong here; vendor/thoughtdag remains read-only.

// dsh-thoughtdag client half — native workbench host.
//
// The workbench is a first-party bundle served at /thoughtdag/workbench.mjs.
// This plugin owns the sidebar shell and one main-panel slot; the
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

    module.exports.inject = ['sessions', 'uiSession', 'uiWorkspace', 'workspaces', 'slots', 'locale', 'layout', 'remote', 'remote.session']
    module.exports.apply = ctx => {
      const currentSession = () => {
        const snapshot = ctx.sessions.list.getSnapshot()
        const id = Object.values(snapshot.byId).find(session => (session.retainedBy?.mainView ?? 0) > 0)?.id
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
          if (raw === 'off') return null
          const injected = typeof globalThis.__DSH_TRANSPORT__?.workbenchDevOrigin === 'string'
            ? globalThis.__DSH_TRANSPORT__.workbenchDevOrigin
            : null
          const value = (raw !== null && raw !== '')
            ? (raw === 'on' ? 'http://127.0.0.1:5173' : raw)
            : injected
          if (!value) return null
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
      const SidebarIcon = ({ name = 'canvas', size = 18 }) => {
        const paths = {
          canvas: 'M5 4h4v4H5zM15 15h4v4h-4zM5 15h4v4H5zM7 8v7m2-9h8v9',
          session: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3H3V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
          search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
          plus: 'M12 5v14M5 12h14',
          collapse: 'M9 4v16M4 4h16v16H4zM16 9l-3 3 3 3',
          folder: 'M3 6h7l2 3h9v11H3z',
          tools: 'M4 7h16M4 17h16M8 4v6M16 14v6',
          chevron: 'M9 5l7 7-7 7',
          arrowLeft: 'M19 12H5m6-6l-6 6 6 6',
          lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
        }
        return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('path', { d: paths[name] ?? paths.canvas }))
      }
      const WORKBENCH_CSS_ID = 'dsh-thoughtdag/native-workbench.css'
      let workbenchStyle = document.head.querySelector(`style[data-plugin-css="${WORKBENCH_CSS_ID}"]`)
      if (!workbenchStyle) {
        workbenchStyle = document.createElement('style')
        workbenchStyle.setAttribute('data-plugin', 'dsh-thoughtdag')
        workbenchStyle.setAttribute('data-plugin-css', WORKBENCH_CSS_ID)
        document.head.append(workbenchStyle)
      }
      workbenchStyle.textContent = '.dsh-td-native-workbench{display:block;width:100%;height:100%;min-height:100%;box-sizing:border-box;background:#faf9f6}html[data-platform="darwin"] .dsh-td-native-workbench{padding-top:var(--dsh-frame-top-clearance,0px)}.dsh-td-native-workbench-error{margin:24px;padding:16px;border:1px solid rgba(166,38,38,.25);border-radius:10px;background:#fdf2f2;color:#a62626;font:13px/1.6 "Geist","SF Pro Text",system-ui,"PingFang SC",sans-serif}'

      const WorkbenchIcon = ({ size }) => h('svg', {
        width: size ?? 16,
        height: size ?? 16,
        viewBox: '0 0 16 16',
        'aria-hidden': 'true',
        'data-dsh-workbench-icon': '',
      },
      h('path', { d: 'M3 2h4v4H3zM3 10h4v4H3zM11 10h4v4h-4zM5 6v4m2-6h6v6',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round' }))

      let cachedDomainExtensions = null
      let pendingDomainExtensions = null
      const collectProtocolPresets = (extensions) => {
        const map = {}
        for (const ext of Array.isArray(extensions) ? extensions : []) {
          if (!ext || typeof ext !== 'object' || !ext.protocolPresets || typeof ext.protocolPresets !== 'object') continue
          for (const [key, val] of Object.entries(ext.protocolPresets)) {
            if (typeof val === 'string' && val.trim()) map[key] = val.trim()
          }
        }
        return map
      }
      const loadDomainExtensions = async () => {
        if (cachedDomainExtensions) return cachedDomainExtensions
        if (pendingDomainExtensions) return pendingDomainExtensions
        if (typeof fetch !== 'function') {
          cachedDomainExtensions = { extensions: [], domainModes: [], quickTasksByPreset: {}, protocolPresets: {} }
          return cachedDomainExtensions
        }
        pendingDomainExtensions = (async () => {
          try {
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(4000) : undefined
            const res = await fetch('/thoughtdag/api/workbench/extensions', {
              method: 'GET',
              credentials: 'same-origin',
              ...(signal ? { signal } : {}),
            })
            if (res?.ok) {
              const payload = await res.json().catch(() => null)
              const extensions = Array.isArray(payload?.extensions) ? payload.extensions : []
              const domainModes = Array.isArray(payload?.domainModes) ? payload.domainModes : []
              const quickTasksByPreset = payload?.quickTasksByPreset && typeof payload.quickTasksByPreset === 'object'
                ? payload.quickTasksByPreset
                : {}
              cachedDomainExtensions = {
                extensions,
                domainModes,
                quickTasksByPreset,
                protocolPresets: collectProtocolPresets(extensions),
              }
              return cachedDomainExtensions
            }
          } catch { /* best-effort fallback */ }
          cachedDomainExtensions = { extensions: [], domainModes: [], quickTasksByPreset: {}, protocolPresets: {} }
          return cachedDomainExtensions
        })().finally(() => { pendingDomainExtensions = null })
        return pendingDomainExtensions
      }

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

      // Read the display identity from the same module as the workbench.
      // The host and persisted canvas identifiers remain independent of it.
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
        if (!brand) return h(SidebarIcon, { size })
        const imgProps = {
          src: brand.assets.mark,
          alt: brand.displayName,
          width: size,
          height: size,
          draggable: false,
          'data-phytory-mark': '',
        }
        if (!omitTitle) imgProps.title = brand.displayName
        return h('img', imgProps)
      }
      const BrandName = () => {
        const brand = useBrand()
        return brand ? h(React.Fragment, null, brand.name, h('small', { lang: 'zh-CN' }, brand.chineseName)) : '…'
      }
      ctx.effect(() => {
        let active = true
        const restore = []
        if (typeof document !== 'undefined') {
          const prevTitle = document.title
          if (!prevTitle || /^\s*DeepSeek Harness\s*$/i.test(prevTitle)) {
            document.title = 'Phytory 禾络'
            restore.push(() => { if (document.title === 'Phytory 禾络') document.title = prevTitle })
          }
        }
        loadWorkbench().then(({ BRAND }) => {
          if (!active) return
          if (typeof document !== 'undefined' && (!document.title || /^\s*DeepSeek Harness\s*$/i.test(document.title))) {
            document.title = BRAND.displayName
          }
          for (const icon of document.head.querySelectorAll('link[rel="icon"]')) {
            const href = icon.getAttribute('href')
            const type = icon.getAttribute('type')
            icon.setAttribute('href', BRAND.assets.mark)
            icon.setAttribute('type', 'image/png')
            restore.push(() => {
              if (icon.getAttribute('href') !== BRAND.assets.mark) return
              if (href === null) icon.removeAttribute('href'); else icon.setAttribute('href', href)
              if (type === null) icon.removeAttribute('type'); else icon.setAttribute('type', type)
            })
          }
        }).catch(() => {})
        return () => { active = false; restore.forEach(dispose => dispose()) }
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
          navigation: '研究导航', expand: '展开侧边栏', collapse: '收起侧边栏',
          home: '返回画布工作台', tools: '工具与管理', manage: '工作区管理', manageShort: '管理', defaultBadge: '默认',
          allWorkspaces: '全部工作区', workspaceFilter: '按工作区筛选', quickAddWorkspace: '+ 新建',
          unboundBadge: '未绑定', canvasLinkedBadge: '关联画布',
          objects: '研究对象', canvasTab: '画布', sessionTab: '会话记录',
          canvasSearch: '查找画布', sessionSearch: '搜索会话标题或内容',
          newCanvas: '新建画布', newSession: '新会话', noCanvasMatch: '没有匹配的画布', saved: '已保存',
          openInHostSession: '在宿主原会话中打开',
          canvases: '画布',
          corpus: '默认画布',
          tutorialCanvas: '教程导览',
          sessions: '会话',
          noCanvases: '还没有画布',
          noSessions: '没有可读会话',
          welcomeTitle: '禾络（Phytory）预览版说明',
          welcomeBody: '禾络（Phytory）目前仍处于预览阶段，空间思维画布、本地工作区真源与科研技能编排仍在持续打磨中，欢迎反馈问题与改进建议。\n\n本应用采用本地优先架构：工作区文档、思维画布与模型密钥均保存在本机隔离目录或系统凭证保险库中。随着版本迭代，部分界面与能力仍会持续演进并逐步趋于稳定。',
          welcomeContinue: '继续',
          welcomeError: '暂时无法保存确认状态，请重试。',
          mcTriggerConnect: '登录 / 接入模型',
          mcTriggerMagpie: 'Magpie 已连接',
          mcTriggerDeepSeek: 'DeepSeek 已登录',
          mcTriggerStatusLabel: '模型接入状态',
          mcMenuMagpie: '管理 Magpie 网关',
          mcMenuDeepSeek: 'DeepSeek 账号',
          mcMenuDeepSeekLogin: '登录 DeepSeek 账号',
          mcMenuHostSettings: '打开宿主高级设置',
          mcBadgeConnected: '已连接',
          mcBadgeNotConnected: '未接入',
          mcBadgeSignedIn: '已登录',
          mcBadgeSignedOut: '未登录',
          mcBadgeDefault: '默认',
          mcTitle: '接入模型',
          mcTitleManage: '管理模型接入',
          mcSubtitle: '配置模型网关或登录账号即可在画布发起对话，密钥仅保存在本机凭证库。',
          mcTabMagpie: 'Magpie 网关',
          mcTabDeepSeek: 'DeepSeek 账号',
          mcClose: '关闭',
          mcApiUrlLabel: 'API 地址',
          mcApiUrlPlaceholder: 'http://127.0.0.1:3425/v1 或 https://api.example.com/v1',
          mcApiUrlHint: '支持本机 Magpie 网关或远端兼容接口地址',
          mcApiKeyLabel: 'Magpie 密钥',
          mcApiKeyPlaceholder: '输入 Magpie API Key',
          mcApiKeyStoredPlaceholder: '留空保持当前已保存密钥不变',
          mcApiKeyStoredBadge: '已保存在本机凭证库',
          mcApiKeyHint: '密钥经只写通道存入本机加密凭证库，不落浏览器存储、不回读明文。',
          mcShowSecret: '显示密钥',
          mcHideSecret: '隐藏密钥',
          mcAdvancedTitle: '高级选项',
          mcProtocolLabel: '接口协议',
          mcProtoOpenAICompletions: 'OpenAI 兼容（默认）',
          mcProtoOpenAIResponses: 'OpenAI Responses',
          mcProtoAnthropic: 'Anthropic Messages',
          mcProtoShortOpenAICompletions: 'OpenAI 兼容',
          mcProtoShortOpenAIResponses: 'OpenAI Responses',
          mcProtoShortAnthropic: 'Anthropic Messages',
          mcAutoDiscoverShort: '自动拉取 /models',
          mcManualModelsLabel: '手动模型 ID 兜底（逗号或换行分隔，自动拉取失败或需限定模型时填写）',
          mcManualModelsPlaceholder: '例如：group/never-stuck, auto/glm-5.3',
          mcInfoNote: '连接后将自动拉取可用模型列表，并保留已有模型调优参数。',
          mcConnectedNote: '已同步模型列表，更新将按 ID 保留已有模型调优参数。',
          mcRefreshModels: '重新拉取',
          mcRefreshingModels: '拉取中…',
          mcConnectingNote: '正在连接 Magpie 网关并拉取可用模型…',
          mcLater: '稍后配置',
          mcCancel: '取消',
          mcConnectCta: '连接并拉取模型',
          mcSaveCta: '保存并同步模型',
          mcSavingCta: '连接中…',
          mcDisconnect: '断开并清除',
          mcDisconnectConfirm: '确认断开 Magpie 网关并移除对应凭证键？',
          mcDisconnectProceed: '确认移除',
          mcErrUrlRequired: '请输入有效的 http:// 或 https:// API 地址。',
          mcErrKeyRequired: '首次接入请输入 Magpie API 密钥。',
          mcErrKeyInvalid: '密钥格式无效：请勿包含空白字符、引号或 KEY=value 环境变量格式。',
          mcErrSettingsUnavailable: '当前宿主未提供模型接入服务，请确认宿主已就绪。',
          mcErrReadOnly: '当前部署配置为只读，无法保存模型网关配置。',
          mcErrDiscoverPrefix: '自动拉取 /models 失败：',
          mcErrDiscoverFallback: '可核对地址与密钥，或在「高级选项」中手动填入至少一个模型 ID 后保存。',
          mcErrDiscoverEmpty: '网关未返回任何模型，请在「高级选项」中手动填入至少一个模型 ID 后保存。',
          mcDsLoopbackTitle: '系统浏览器回环授权',
          mcDsLoopbackBody: '将调用系统默认浏览器前往 DeepSeek 授权页；回调地址限定在本机回环端口，授权令牌加密存入本机凭证库，与 Magpie 网关共存互不覆盖。',
          mcDsUnavailable: '当前宿主未启用 DeepSeek 账号登录服务。',
          mcDsStatusLabel: '账号状态',
          mcDsSignedInAs: '当前已登录：',
          mcDsSignedOutText: '尚未登录 DeepSeek 账号',
          mcDsStartCta: '前往浏览器登录 DeepSeek',
          mcDsRetryCta: '重新登录 DeepSeek',
          mcDsSignOutCta: '退出 DeepSeek 登录',
          mcDsWaitingTitle: '正在等待浏览器完成授权…',
          mcDsWaitingBody: '如系统浏览器未自动打开，可点击下方按钮或复制授权链接手动打开。',
          mcDsOpenLink: '打开登录页',
          mcDsCopyLink: '复制登录链接',
          mcDsCopiedLink: '已复制',
          mcDsCancelWait: '取消等待',
          mcDsErrExpired: '登录授权已超时，请重新发起登录。',
          mcDsErrNoResponse: '无法连接 DeepSeek 登录服务，请检查网络连接后重试。',
          mcDsErrGeneric: 'DeepSeek 登录失败，请重试。',
          mcDsSignOutConfirm: '退出登录不会丢失本地画布与数据，随时可重新登录。确定退出？',
          mcDsSignOutRunning: '当前仍有使用该账号运行的任务，退出可能会中断运行中的任务。确定退出？',
          mcDsSignOutConfirmCta: '确认退出',
        },
        en: {
          panel: 'Workbench',
          workspaces: 'Workspaces',
          search: 'Search canvases or sessions',
          navigation: 'Research navigation', expand: 'Expand sidebar', collapse: 'Collapse sidebar',
          home: 'Back to canvas workbench', tools: 'Tools and management', manage: 'Workspace management', manageShort: 'Manage', defaultBadge: 'Default',
          allWorkspaces: 'All workspaces', workspaceFilter: 'Filter by workspace', quickAddWorkspace: '+ New',
          unboundBadge: 'Unbound', canvasLinkedBadge: 'Canvas linked',
          objects: 'Research objects', canvasTab: 'Canvas', sessionTab: 'Session records',
          canvasSearch: 'Find a canvas', sessionSearch: 'Search session titles or content',
          newCanvas: 'New canvas', newSession: 'New session', noCanvasMatch: 'No matching canvas', saved: 'Saved',
          openInHostSession: 'Open in host chat',
          canvases: 'Canvases',
          corpus: 'Default canvas',
          tutorialCanvas: 'Guided tutorial',
          sessions: 'Sessions',
          noCanvases: 'No canvases yet',
          noSessions: 'No sessions',
          welcomeTitle: 'Phytory Preview Notice',
          welcomeBody: 'Phytory (禾络) is currently in preview. The spatial canvas, local workspace truth store, and research skill workflows are under active refinement, and feedback is welcome.\n\nPhytory is local-first: your workspaces, canvases, and model credentials remain on this machine in isolated directories or the OS credential vault. Features and interfaces will continue to evolve as releases stabilize.',
          welcomeContinue: 'Continue',
          welcomeError: 'Unable to save acknowledgement right now. Please try again.',
          mcTriggerConnect: 'Sign in / Connect model',
          mcTriggerMagpie: 'Magpie connected',
          mcTriggerDeepSeek: 'DeepSeek signed in',
          mcTriggerStatusLabel: 'Model connection',
          mcMenuMagpie: 'Manage Magpie gateway',
          mcMenuDeepSeek: 'DeepSeek account',
          mcMenuDeepSeekLogin: 'Sign in with DeepSeek',
          mcMenuHostSettings: 'Host settings',
          mcBadgeConnected: 'Connected',
          mcBadgeNotConnected: 'Not set',
          mcBadgeSignedIn: 'Signed in',
          mcBadgeSignedOut: 'Signed out',
          mcBadgeDefault: 'Default',
          mcTitle: 'Connect Model',
          mcTitleManage: 'Manage Model Connection',
          mcSubtitle: 'Connect a model gateway or sign in to start canvas conversations. Secrets stay in the local vault.',
          mcTabMagpie: 'Magpie Gateway',
          mcTabDeepSeek: 'DeepSeek Account',
          mcClose: 'Close',
          mcApiUrlLabel: 'API Base URL',
          mcApiUrlPlaceholder: 'http://127.0.0.1:3425/v1 or https://api.example.com/v1',
          mcApiUrlHint: 'Supports local Magpie gateways and remote compatible endpoints',
          mcApiKeyLabel: 'Magpie API Key',
          mcApiKeyPlaceholder: 'Enter Magpie API Key',
          mcApiKeyStoredPlaceholder: 'Leave blank to keep stored key',
          mcApiKeyStoredBadge: 'Saved in local vault',
          mcApiKeyHint: 'Stored write-only in the local encrypted vault; never saved to browser storage or read back.',
          mcShowSecret: 'Show secret',
          mcHideSecret: 'Hide secret',
          mcAdvancedTitle: 'Advanced options',
          mcProtocolLabel: 'Wire protocol',
          mcProtoOpenAICompletions: 'OpenAI Compatible (default)',
          mcProtoOpenAIResponses: 'OpenAI Responses',
          mcProtoAnthropic: 'Anthropic Messages',
          mcProtoShortOpenAICompletions: 'OpenAI Compatible',
          mcProtoShortOpenAIResponses: 'OpenAI Responses',
          mcProtoShortAnthropic: 'Anthropic Messages',
          mcAutoDiscoverShort: 'Auto-fetch /models',
          mcManualModelsLabel: 'Manual model IDs fallback (comma or newline separated)',
          mcManualModelsPlaceholder: 'e.g. group/never-stuck, auto/glm-5.3',
          mcInfoNote: 'Available models are fetched automatically while preserving existing per-model tuning.',
          mcConnectedNote: 'Model list synced; updates merge by model ID to preserve existing overrides.',
          mcRefreshModels: 'Refresh models',
          mcRefreshingModels: 'Fetching…',
          mcConnectingNote: 'Connecting to Magpie gateway and discovering models…',
          mcLater: 'Configure later',
          mcCancel: 'Cancel',
          mcConnectCta: 'Connect & fetch models',
          mcSaveCta: 'Save & sync models',
          mcSavingCta: 'Connecting…',
          mcDisconnect: 'Disconnect & clear',
          mcDisconnectConfirm: 'Disconnect Magpie gateway and remove its stored credential?',
          mcDisconnectProceed: 'Remove',
          mcErrUrlRequired: 'Enter a valid http:// or https:// API base URL.',
          mcErrKeyRequired: 'Enter a Magpie API key for initial setup.',
          mcErrKeyInvalid: 'Invalid key format: avoid whitespace, quotes, or KEY=value syntax.',
          mcErrSettingsUnavailable: 'Host settings service is unavailable.',
          mcErrReadOnly: 'Host settings are read-only.',
          mcErrDiscoverPrefix: 'Failed to fetch /models: ',
          mcErrDiscoverFallback: 'Check the URL/key or enter at least one manual model ID under Advanced options.',
          mcErrDiscoverEmpty: 'No models returned by endpoint. Enter at least one manual model ID under Advanced options.',
          mcDsLoopbackTitle: 'System browser loopback OAuth',
          mcDsLoopbackBody: 'Opens your system browser to sign in with DeepSeek. Callback is restricted to loopback and the grant is stored in the local vault alongside Magpie.',
          mcDsUnavailable: 'DeepSeek account service is not enabled on this host.',
          mcDsStatusLabel: 'Account status',
          mcDsSignedInAs: 'Signed in as: ',
          mcDsSignedOutText: 'Not signed in to DeepSeek',
          mcDsStartCta: 'Sign in with DeepSeek in browser',
          mcDsRetryCta: 'Retry DeepSeek sign-in',
          mcDsSignOutCta: 'Sign out',
          mcDsWaitingTitle: 'Waiting for browser authorization…',
          mcDsWaitingBody: 'If your browser did not open automatically, open or copy the authorization link below.',
          mcDsOpenLink: 'Open sign-in page',
          mcDsCopyLink: 'Copy sign-in link',
          mcDsCopiedLink: 'Copied',
          mcDsCancelWait: 'Cancel',
          mcDsErrExpired: 'Sign-in timed out. Please try again.',
          mcDsErrNoResponse: 'Unable to reach DeepSeek sign-in service. Check your network and retry.',
          mcDsErrGeneric: 'DeepSeek sign-in failed. Please retry.',
          mcDsSignOutConfirm: 'Local canvases and data remain intact. Sign out of DeepSeek?',
          mcDsSignOutRunning: 'Active tasks using this account may be interrupted. Sign out now?',
          mcDsSignOutConfirmCta: 'Sign out',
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
      // Canvas requests retain their own native observer. Its lifetime belongs
      // to the execution coordinator, not a React route or the selected chat.
      // The retained binding owns these transient rows; never derive them from
      // the selected chat or pretend that a partial is a durable message.
      const liveCanvasAnswers = (sessionId, entries) => {
        const settled = new Set()
        const attempts = new Map()
        for (const entry of entries ?? []) {
          const event = entry?.event
          const data = event?.data
          if (entry?.type === 'event' && event?.type === 'assistant/message'
            && Number.isSafeInteger(data?.turn) && Number.isSafeInteger(data?.step)) {
            settled.add(`${data.turn}:${data.step}`)
          }
          if (entry?.type !== 'transient' || event?.type !== 'assistant/live-chunk'
            || !Number.isSafeInteger(data?.turn) || !Number.isSafeInteger(data?.step)
            || typeof data?.attemptId !== 'string' || !data.attemptId) continue
          const key = JSON.stringify([data.turn, data.step, data.attemptId])
          let attempt = attempts.get(key)
          if (!attempt) {
            attempt = { sessionId, turn: data.turn, step: data.step, attemptId: data.attemptId, blocks: new Map() }
            attempts.set(key, attempt)
          }
          const chunk = data.chunk
          if (!Number.isSafeInteger(chunk?.index) || chunk.index < 0) continue
          if (chunk.type === 'block-start' && chunk.blockType === 'text') attempt.blocks.set(chunk.index, { text: '', closed: false })
          else if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
            const block = attempt.blocks.get(chunk.index)
            if (block && !block.closed) block.text += chunk.text
          } else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') {
            attempt.blocks.set(chunk.index, { text: chunk.block.text, closed: true })
          }
        }
        return [...attempts.values()].filter(item => !settled.has(`${item.turn}:${item.step}`)).flatMap(item => {
          const text = [...item.blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block.text).join('\n')
          return text.trim() ? [{ sessionId: item.sessionId, turn: item.turn, step: item.step, attemptId: item.attemptId, text }] : []
        })
      }
      const BUILTIN_PRESET_ZH = {
        standard: {
          name: '标准模式',
          description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
        },
        ptc: {
          name: 'PTC 模式',
          description: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
        },
        minimal: {
          name: '极简模式',
          description: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
        },
        cordis: {
          name: '创造模式',
          description: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
        },
      }
      const FALLBACK_PRESETS = [
        { id: 'standard', name: BUILTIN_PRESET_ZH.standard.name, description: BUILTIN_PRESET_ZH.standard.description, isDefault: true },
      ]
      const localizeHostPreset = (item) => {
        const id = item.id
        const builtin = BUILTIN_PRESET_ZH[id]
        const rawName = typeof item.name === 'string' ? item.name.trim() : ''
        const rawDesc = typeof item.description === 'string' ? item.description.trim() : ''
        const useBuiltinName = Boolean(builtin) && (!rawName || rawName.toLowerCase() === id.toLowerCase() || rawName === 'dsh 通用模式')
        const useBuiltinDesc = Boolean(builtin) && !rawDesc
        return {
          id,
          name: useBuiltinName ? builtin.name : (rawName || id),
          description: useBuiltinDesc ? builtin.description : rawDesc,
          isDefault: item.isDefault === true,
        }
      }
      const normalizeHostReasoning = (raw) => {
        if (!raw || typeof raw !== 'object') return undefined
        const efforts = Array.isArray(raw.efforts)
          ? raw.efforts
            .map(entry => {
              if (typeof entry === 'string') {
                const id = entry.trim()
                return id ? { id } : null
              }
              if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id.trim()) return null
              return {
                id: entry.id.trim(),
                ...(typeof entry.name === 'string' && entry.name.trim() ? { name: entry.name.trim() } : {}),
                ...(typeof entry.description === 'string' && entry.description.trim() ? { description: entry.description.trim() } : {}),
              }
            })
            .filter(Boolean)
          : []
        const defaultEffort = typeof raw.defaultEffort === 'string' && raw.defaultEffort.trim()
          ? raw.defaultEffort.trim()
          : undefined
        if (efforts.length === 0 && !defaultEffort) return undefined
        return {
          efforts,
          ...(defaultEffort ? { defaultEffort } : {}),
        }
      }
      const normalizeHostModelDefault = (raw) => {
        if (!raw || typeof raw !== 'object') return null
        const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
        const model = typeof raw.model === 'string' ? raw.model.trim() : ''
        if (!provider || !model) return null
        const reasoningEffort = typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim()
          ? raw.reasoningEffort.trim()
          : undefined
        return {
          provider,
          model,
          ...(reasoningEffort ? { reasoningEffort } : {}),
        }
      }
      const resolvePresetForCreate = (options, protocolPresets = cachedDomainExtensions?.protocolPresets) => {
        if (options && typeof options.agentPreset === 'string') {
          return options.agentPreset.trim() === '' || options.agentPreset === 'default' ? undefined : options.agentPreset.trim()
        }
        const map = protocolPresets && typeof protocolPresets === 'object' ? protocolPresets : {}
        if (typeof options?.protocol === 'string' && options.protocol) {
          if (options.compareExplanations && typeof map[`${options.protocol}:compare`] === 'string') {
            return map[`${options.protocol}:compare`]
          }
          if (typeof map[options.protocol] === 'string') return map[options.protocol]
        }
        if (options?.researchTask && typeof map.researchTask === 'string') return map.researchTask
        if (typeof map.default === 'string') return map.default
        return 'standard'
      }
      let remoteSessionSvc = ctx.remote?.session ?? null
      let remotePresetsSvc = null
      let remoteSkillsSvc = null
      let remoteFileRefsSvc = null
      const hasCordisInject = typeof ctx.inject === 'function'
      let remoteSettingsSvc = hasCordisInject ? null : (ctx.remote?.settings ?? null)
      let remoteCredentialsSvc = hasCordisInject ? null : (ctx.remote?.credentials ?? null)
      let remoteLlmSvc = hasCordisInject ? null : (ctx.remote?.llm ?? null)
      let remoteAccountSvc = hasCordisInject ? null : (ctx.remote?.account ?? null)
      let onRemoteConnectionServicesChanged = null
      let onRemoteAccountServiceReady = null
      if (hasCordisInject) {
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
      }
      const selectedPresetBySession = new Map()
      const canvasExecution = {
        getRegisteredPresets: async () => {
          const extState = await loadDomainExtensions()
          const presets = await canvasExecution.listPresets()
          return {
            extensions: extState.extensions,
            protocolPresets: extState.protocolPresets,
            presets,
          }
        },
        listPresets: async () => {
          try {
            const remotePresets = remotePresetsSvc
            if (remotePresets && typeof remotePresets.list === 'function') {
              const res = await remotePresets.list()
              if (res?.ok && Array.isArray(res.value?.presets) && res.value.presets.length > 0) {
                return res.value.presets
                  .filter(item => item && typeof item.id === 'string' && !item.broken)
                  .map(localizeHostPreset)
              }
            }
          } catch { /* fall back to default roster */ }
          return FALLBACK_PRESETS
        },
        getModelCatalog: async () => {
          try {
            const remoteSession = remoteSessionSvc
            if (remoteSession && typeof remoteSession.modelCatalog === 'function') {
              const res = await remoteSession.modelCatalog()
              if (res?.ok && Array.isArray(res.value?.groups)) {
                const out = []
                for (const group of res.value.groups) {
                  if (!group || typeof group.id !== 'string' || !Array.isArray(group.models)) continue
                  const providerLabel = group.name || group.id
                  for (const model of group.models) {
                    if (!model || typeof model.id !== 'string') continue
                    const reasoning = normalizeHostReasoning(model.reasoning)
                    const efforts = reasoning?.efforts?.length
                      ? reasoning.efforts.map(item => item.id)
                      : (Array.isArray(model.efforts)
                        ? model.efforts.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
                        : undefined)
                    out.push({
                      id: `${group.id}::${model.id}`,
                      name: `${model.name || model.id} · ${providerLabel}`,
                      provider: group.id,
                      providerName: providerLabel,
                      ...(typeof model.description === 'string' && model.description.trim() ? { description: model.description.trim() } : {}),
                      ...(typeof model.vision === 'boolean' ? { vision: model.vision } : {}),
                      ...(reasoning ? { reasoning } : {}),
                      ...(efforts && efforts.length > 0 ? { efforts } : {}),
                    })
                  }
                }
                const defaultSelection = normalizeHostModelDefault(res.value.default)
                return { models: out, default: defaultSelection, defaultSelection }
              }
            }
          } catch { /* fallback */ }
          return { models: [], default: null, defaultSelection: null }
        },
        listModels: async () => {
          const catalog = await canvasExecution.getModelCatalog()
          return catalog.models
        },
        listSkills: async (input) => {
          const inferSkillSource = (skillPath) => {
            if (typeof skillPath !== 'string' || !skillPath) return 'unknown'
            const normalized = skillPath.replaceAll('\\', '/')
            if (/^\/(?:Users|home)\/[^/]+\/\.dsh\/skills\//.test(normalized)) return 'user-dsh'
            if (/^\/(?:Users|home)\/[^/]+\/\.agents\/skills\//.test(normalized)) return 'user-agents'
            if (normalized.includes('/.dsh/skills/')) return 'project-dsh'
            if (normalized.includes('/.agents/skills/')) return 'project-agents'
            return 'unknown'
          }
          const normalizeSkill = (skill) => ({
            name: skill.name,
            description: typeof skill.description === 'string' ? skill.description : '',
            source: typeof skill.source === 'string' && skill.source ? skill.source : inferSkillSource(skill.path),
            ...(typeof skill.path === 'string' && skill.path ? { path: skill.path } : {}),
            modelInvocable: typeof skill.modelInvocable === 'boolean' ? skill.modelInvocable : true,
            ...(typeof skill.role === 'string' ? { role: skill.role } : {}),
            ...(typeof skill.invocationPolicy === 'string' ? { invocationPolicy: skill.invocationPolicy } : {}),
            ...(typeof skill.category === 'string' ? { category: skill.category } : {}),
            ...(typeof skill.titleZh === 'string' ? { titleZh: skill.titleZh } : {}),
            ...(typeof skill.workItemTargetKind === 'string' ? { workItemTargetKind: skill.workItemTargetKind } : {}),
            ...(typeof skill.domainPackId === 'string' ? { domainPackId: skill.domainPackId } : {}),
            ...(typeof skill.presetId === 'string' ? { presetId: skill.presetId } : {}),
            ...(typeof skill.skillMounting === 'string' ? { skillMounting: skill.skillMounting } : {}),
            ...(typeof skill.group === 'string' ? { group: skill.group } : {}),
            ...(typeof skill.groupLabel === 'string' ? { groupLabel: skill.groupLabel } : {}),
            ...(typeof skill.routeSummary === 'string' ? { routeSummary: skill.routeSummary } : {}),
            ...(Array.isArray(skill.requiredDatasetSlots) ? { requiredDatasetSlots: skill.requiredDatasetSlots } : {}),
            ...(typeof skill.datasetReady === 'boolean' ? { datasetReady: skill.datasetReady } : {}),
            ...(typeof skill.disabled === 'boolean' ? { disabled: skill.disabled } : {}),
            ...(Array.isArray(skill.missingDatasetSlots) ? { missingDatasetSlots: skill.missingDatasetSlots } : {}),
            ...(typeof skill.guidanceRoute === 'string' ? { guidanceRoute: skill.guidanceRoute } : {}),
          })
          const sessionId = typeof input === 'string'
            ? (input.trim() || undefined)
            : (typeof input?.sessionId === 'string' && input.sessionId.trim() ? input.sessionId.trim() : undefined)
          const workspaceId = typeof input === 'object' && input !== null && typeof input.workspaceId === 'string' && input.workspaceId.trim()
            ? input.workspaceId.trim()
            : undefined
          const agentPreset = typeof input === 'object' && input !== null && typeof input.agentPreset === 'string' && input.agentPreset.trim()
            ? input.agentPreset.trim()
            : undefined

          if (typeof fetch === 'function') {
            try {
              const params = new URLSearchParams()
              if (workspaceId) params.set('workspaceId', workspaceId)
              if (sessionId) params.set('sessionId', sessionId)
              if (agentPreset) params.set('agentPreset', agentPreset)
              const qs = params.toString()
              const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                ? AbortSignal.timeout(4000) : undefined
              const response = await fetch(`/thoughtdag/api/skills${qs ? `?${qs}` : ''}`, {
                method: 'GET',
                credentials: 'same-origin',
                ...(signal ? { signal } : {}),
              })
              if (response.ok) {
                const payload = await response.json().catch(() => null)
                if (Array.isArray(payload?.skills)) {
                  return payload.skills
                    .filter(skill => skill && typeof skill.name === 'string' && skill.name.trim())
                    .map(normalizeSkill)
                }
              }
            } catch { /* fall back to remote.skills */ }
          }

          try {
            const remoteSkills = remoteSkillsSvc
            if (remoteSkills && typeof remoteSkills.list === 'function' && sessionId) {
              const res = await remoteSkills.list({ sessionId })
              if (res?.ok && Array.isArray(res.value?.skills)) {
                return res.value.skills
                  .filter(skill => skill && typeof skill.name === 'string' && skill.name.trim())
                  .map(normalizeSkill)
              }
            }
          } catch { /* optional */ }
          return []
        },
        selectPreset: async (sessionId, agentPreset) => {
          if (typeof sessionId !== 'string' || !sessionId.trim() || typeof agentPreset !== 'string' || !agentPreset.trim()) {
            return { ok: false, error: '缺少会话 ID 或目标 Agent preset' }
          }
          const sid = sessionId.trim()
          const targetPreset = agentPreset.trim()
          const remotePresets = remotePresetsSvc
          if (!remotePresets || typeof remotePresets.select !== 'function') {
            return { ok: false, error: '当前宿主不支持切换空白会话 preset' }
          }
          try {
            const res = await remotePresets.select(sid, targetPreset)
            if (res?.ok) {
              const resolved = typeof res.value === 'string' && res.value.trim() ? res.value.trim() : targetPreset
              selectedPresetBySession.set(sid, resolved)
              return { ok: true, preset: resolved }
            }
            selectedPresetBySession.delete(sid)
            return { ok: false, error: res?.error?.message ?? '切换 Agent preset 失败' }
          } catch (error) {
            selectedPresetBySession.delete(sid)
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
          }
        },
        fork: async (options) => {
          if (typeof ctx.sessions?.fork !== 'function') throw new Error('当前宿主不支持原生会话分叉')
          let createdId = null
          const result = await ctx.sessions.fork({
            sessionId: options.sessionId,
            ...(typeof options.atSeq === 'number' ? { atSeq: options.atSeq } : {}),
            increaseTitle: false,
            onCreated: (childId) => { createdId = childId },
          })
          return createdId ?? (typeof result === 'string' ? result : result?.sessionId ?? result?.id)
        },
        create: async (options) => {
          const extState = await loadDomainExtensions()
          const preset = resolvePresetForCreate(options, extState.protocolPresets)
          const cwd = typeof options?.cwd === 'string' && options.cwd.trim() ? options.cwd.trim() : undefined
          return ctx.sessions.create({
            ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {}),
            ...(cwd ? { cwd } : {}),
            ...(preset ? { agentPreset: preset } : {}),
          })
        },
        streamEvents: async (sessionId, options = {}) => {
          if (typeof sessionId !== 'string' || !sessionId.trim()) {
            return { ok: false, events: [], nextSeq: 0, totalTokens: 0, smartZone: 'normal' }
          }
          const sid = sessionId.trim()
          const since = typeof options?.since === 'number' && Number.isFinite(options.since) && options.since >= 0
            ? Math.floor(options.since)
            : 0
          const response = await fetch(`/thoughtdag/api/session-events/${encodeURIComponent(sid)}?since=${since}`, {
            method: 'GET',
            credentials: 'same-origin',
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok || !payload) {
            return {
              ok: false,
              status: response.status,
              events: [],
              nextSeq: since,
              totalTokens: 0,
              smartZone: 'normal',
              error: payload?.error ?? `读取增量会话事件失败：HTTP ${response.status}`,
            }
          }
          return { ok: true, ...payload }
        },
        subagents: {
          list: async () => {
            const response = await fetch('/thoughtdag/api/subagents', { method: 'GET', credentials: 'same-origin' })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload) throw new Error(payload?.error ?? `读取子代理列表失败：HTTP ${response.status}`)
            return payload
          },
          dispatch: async (input) => {
            const response = await fetch('/thoughtdag/api/subagents/dispatch', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(input ?? {}),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload) {
              const err = new Error(payload?.error ?? `派发子代理失败：HTTP ${response.status}`)
              if (payload?.code) err.code = payload.code
              throw err
            }
            return payload
          },
          status: async (jobId) => {
            const response = await fetch(`/thoughtdag/api/subagents/${encodeURIComponent(String(jobId ?? ''))}`, {
              method: 'GET',
              credentials: 'same-origin',
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload) throw new Error(payload?.error ?? `读取子代理状态失败：HTTP ${response.status}`)
            return payload
          },
          cancel: async (jobId) => {
            const response = await fetch(`/thoughtdag/api/subagents/${encodeURIComponent(String(jobId ?? ''))}/cancel`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({}),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload) return { ok: false, error: payload?.error ?? `取消子代理失败：HTTP ${response.status}` }
            return payload
          },
        },
        cancel: async (sessionId) => {
          if (typeof sessionId !== 'string' || !sessionId.trim()) {
            return { ok: false, error: '缺少会话 ID' }
          }
          const sid = sessionId.trim()
          if (remoteSessionSvc && typeof remoteSessionSvc.cancel === 'function') {
            try {
              const res = await remoteSessionSvc.cancel({ sessionId: sid })
              if (res?.ok !== false) return { ok: true }
              return { ok: false, error: res?.error?.message ?? '取消会话失败' }
            } catch (error) {
              return { ok: false, error: error instanceof Error ? error.message : String(error) }
            }
          }
          if (!ctx.sessions.list.getSnapshot().byId[sid]) await ctx.sessions.refresh()
          const reference = ctx.sessions.retain(sid, { source: 'controllerOperation' })
          try {
            const binding = await reference.ready
            if (typeof binding.session?.cancel !== 'function') {
              return { ok: false, error: '当前宿主会话不支持取消操作' }
            }
            const res = await binding.session.cancel()
            if (res?.ok !== false) return { ok: true }
            return { ok: false, error: res?.error?.message ?? '取消会话失败' }
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
          } finally {
            reference.release()
          }
        },
        observe: async (sessionId, listener) => {
          // A fresh browser generation may not have populated its catalog yet.
          if (!ctx.sessions.list.getSnapshot().byId[sessionId]) await ctx.sessions.refresh()
          const reference = ctx.sessions.retain(sessionId, { source: 'controllerOperation' })
          try {
            const binding = await reference.ready
            const session = binding.session
            const pending = () => ctx.uiSession.sessionStatus.getSnapshot().get(sessionId)?.pendingInteraction
            let watchedInteraction
            let offInteraction
            const answeredQuestions = new Set()
            const publish = () => {
              const state = session.getSnapshot()
              const interaction = pending()
              if (interaction !== watchedInteraction) {
                offInteraction?.()
                watchedInteraction = interaction
                offInteraction = interaction?.kind === 'question' ? interaction.subscribe?.(publish) : undefined
              }
              const question = interaction?.kind === 'question' ? interaction.getSnapshot?.() : undefined
              const eventEntries = binding.eventSource?.getSnapshot().entries ?? []
              let lastSeq = 0
              let tokenCount = 0
              for (const entry of eventEntries) {
                const ev = entry?.event
                if (typeof ev?.seq === 'number' && ev.seq > lastSeq) lastSeq = ev.seq
                const usage = ev?.data?.usage ?? ev?.data?.message?.usage
                if (usage && typeof usage === 'object') {
                  const total = typeof usage.total_tokens === 'number'
                    ? usage.total_tokens
                    : (typeof usage.input_tokens === 'number' ? usage.input_tokens : 0)
                      + (typeof usage.output_tokens === 'number' ? usage.output_tokens : 0)
                  if (total > 0) tokenCount = total
                }
              }
              listener({
                openState: state.openState, running: state.running, removed: state.removed,
                error: state.openError?.message ?? null,
                liveAnswers: liveCanvasAnswers(sessionId, eventEntries),
                ...(lastSeq > 0 ? { lastSeq } : {}),
                ...(tokenCount > 0 ? { tokenCount } : {}),
                interaction: interaction ? {
                  key: interaction.key, kind: interaction.kind, sessionId: interaction.sessionId,
                  toolName: interaction.toolName ?? null, callId: interaction.callId ?? null,
                  reason: interaction.reason ?? null,
                  answerable: question ? !question.closed && question.state === 'open' && question.channel === 'waterfall' && !answeredQuestions.has(interaction.callId)
                    : interaction.answerable === true,
                  ...(question ? { questions: interaction.questions, questionState: question.state } : {}),
                } : null,
              })
            }
            const offSession = session.subscribe(publish)
            const offStatus = ctx.uiSession.sessionStatus.subscribe(publish)
            const offEvents = binding.eventSource?.subscribe(publish)
            let released = false
            publish()
            return {
              release: () => {
                if (released) return
                released = true
                offSession(); offStatus(); offEvents?.(); offInteraction?.(); reference.release()
              },
              cancel: async () => {
                if (typeof session.cancel === 'function') {
                  try {
                    const res = await session.cancel()
                    if (res?.ok !== false) return { ok: true }
                    return { ok: false, error: res?.error?.message ?? '停止生成失败' }
                  } catch (error) {
                    return { ok: false, error: error instanceof Error ? error.message : String(error) }
                  }
                }
                if (remoteSessionSvc && typeof remoteSessionSvc.cancel === 'function') {
                  try {
                    const res = await remoteSessionSvc.cancel({ sessionId })
                    if (res?.ok !== false) return { ok: true }
                    return { ok: false, error: res?.error?.message ?? '停止生成失败' }
                  } catch (error) {
                    return { ok: false, error: error instanceof Error ? error.message : String(error) }
                  }
                }
                return { ok: false, error: '当前宿主不支持画布停止生成' }
              },
              submit: async (text, beforePrompt, task, materials = [], options = {}) => {
                if (released) throw new Error('执行观察已释放')
                // Verify exact preset only for legacy strict task admissions.
                if (!options?.skipPresetCheck) {
                  const extState = cachedDomainExtensions ?? (
                    task?.protocol
                      ? await loadDomainExtensions()
                      : null
                  )
                  const expectedPreset = options?.agentPreset
                    ?? resolvePresetForCreate({
                      protocol: task?.protocol,
                      compareExplanations: task?.compareExplanations,
                      researchTask: Boolean(task),
                    }, extState?.protocolPresets)
                  const projectedPreset = session.projections.faceOf('agentPreset').getSnapshot()
                  const confirmedPreset = selectedPresetBySession.get(sessionId)
                  if (expectedPreset && projectedPreset !== expectedPreset && confirmedPreset !== expectedPreset) {
                    throw new Error(`无法确认目标 Agent preset（期望 ${expectedPreset}）；问题未发送`)
                  }
                  if (confirmedPreset && projectedPreset === confirmedPreset) {
                    selectedPresetBySession.delete(sessionId)
                  }
                }
                const requestedEffort = typeof options?.reasoningEffort === 'string' && options.reasoningEffort.trim()
                  ? options.reasoningEffort.trim()
                  : undefined
                const rawModel = typeof options?.model === 'string' ? options.model.trim() : ''
                const isExplicitModel = Boolean(rawModel && rawModel !== 'harness/agent')
                let provider = ''
                let modelId = ''
                if (isExplicitModel) {
                  if (rawModel.includes('::')) {
                    const sep = rawModel.indexOf('::')
                    provider = rawModel.slice(0, sep).trim()
                    modelId = rawModel.slice(sep + 2).trim()
                  } else if (rawModel.startsWith('harness/agent/')) {
                    const rest = rawModel.slice('harness/agent/'.length)
                    const slash = rest.indexOf('/')
                    if (slash > 0 && slash < rest.length - 1) {
                      provider = rest.slice(0, slash).trim()
                      modelId = rest.slice(slash + 1).trim()
                    }
                  }
                } else if (requestedEffort) {
                  const remoteSession = remoteSessionSvc
                  if (remoteSession && typeof remoteSession.modelCatalog === 'function') {
                    const catalogRes = await remoteSession.modelCatalog()
                    const def = normalizeHostModelDefault(catalogRes?.ok ? catalogRes.value?.default : null)
                    if (def) {
                      provider = def.provider
                      modelId = def.model
                    }
                  }
                }
                const remoteSession = remoteSessionSvc
                if (provider && modelId && remoteSession && typeof remoteSession.selectModel === 'function') {
                  const selected = await remoteSession.selectModel({
                    sessionId,
                    provider,
                    model: modelId,
                    ...(requestedEffort ? { reasoningEffort: requestedEffort } : {}),
                  })
                  if (!selected?.ok) {
                    throw new Error(`切换模型失败（${provider}/${modelId}）：${selected?.error?.message ?? '未知错误'}`)
                  }
                }
                if (Array.isArray(materials) && materials.length > 0) {
                  throw new Error('画布引用资料统一通过 @path 引用发送，不支持文件上传或 base64 图片附件')
                }
                const submission = session.beginSubmission({ text, mode: 'queue', attachments: [] })
                try { await beforePrompt(submission.requestId) } catch (error) { submission.abandon(); throw error }
                if (task) {
                  try {
                    const admission = { ...task, ...(task.protocol === 'investigation.v1' ? { promptText: text } : {}) }
                    const response = await fetch('/thoughtdag/api/research-tasks/admit', { method: 'POST',
                      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...admission, sessionId, requestId: submission.requestId }) })
                    if (!response.ok) throw new Error(`研究任务未获执行接收：HTTP ${response.status}`)
                  } catch (error) { submission.abandon(); throw error }
                }
                const result = await session.prompt([{ type: 'text', text }], 'queue', undefined, submission.requestId)
                if (result.ok) {
                  selectedPresetBySession.delete(sessionId)
                  return { accepted: true }
                }
                const rejected = ['gateway/bad-request', 'session/not-found', 'session/agent-busy', 'session/model-unavailable', 'session/attachment-invalid'].includes(result.error.code)
                return { accepted: false, rejected, error: result.error.message }
              },
              answerApproval: async (key, callId, decision) => {
                if (released) throw new Error('审批观察已释放')
                if (decision !== 'allowed-once' && decision !== 'rejected') throw new Error('不支持的审批决定')
                const interaction = pending()
                if (!interaction || interaction.kind !== 'approval' || interaction.key !== key || interaction.callId !== callId || !interaction.answerable) {
                  throw new Error('该审批已失效；请重新读取宿主记录')
                }
                // This settles the local waterfall only. The caller keeps its
                // card until the matching approval/decided audit is observed.
                await interaction.answer(decision)
              },
              answerQuestion: async (key, callId, answers) => {
                if (released) throw new Error('提问观察已释放')
                const interaction = pending()
                const state = interaction?.getSnapshot?.()
                if (!interaction || interaction.kind !== 'question' || interaction.sessionId !== sessionId
                  || interaction.key !== key || interaction.callId !== callId || answeredQuestions.has(callId)
                  || state?.closed || state?.state !== 'open' || state?.channel !== 'waterfall') {
                  throw new Error('该提问已过期或已提交；请重新读取宿主记录')
                }
                answeredQuestions.add(callId)
                publish()
                try {
                  await interaction.answer({ answers })
                } catch (error) {
                  answeredQuestions.delete(callId)
                  publish()
                  throw error
                }
              },
              cancelQuestion: async (key, callId) => {
                if (released) throw new Error('提问观察已释放')
                const interaction = pending()
                const state = interaction?.getSnapshot?.()
                if (!interaction || interaction.kind !== 'question' || interaction.sessionId !== sessionId
                  || interaction.key !== key || interaction.callId !== callId || answeredQuestions.has(callId)
                  || state?.closed || state?.state !== 'open' || state?.channel !== 'waterfall') {
                  throw new Error('该提问已过期或已取消；请重新读取宿主记录')
                }
                answeredQuestions.add(callId)
                publish()
                try {
                  if (typeof interaction.cancel === 'function') {
                    await interaction.cancel()
                  } else {
                    const emptyAnswers = (interaction.questions ?? []).map(q => ({ id: q.id, selected: [] }))
                    await interaction.answer({ answers: emptyAnswers, cancelled: true })
                  }
                } catch (error) {
                  answeredQuestions.delete(callId)
                  publish()
                  throw error
                }
              },
            }
          } catch (error) { reference.release(); throw error }
        },
      }
      const resolveWorkspaceSessionId = (workspaceId) => {
        const snapshot = ctx.workspaces?.list?.getSnapshot?.()
        const workspace = snapshot?.items?.find(item => item.workspaceId === workspaceId)
        if (!workspace) return null
        const cur = currentSession()
        if (cur && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(cur.id)) return cur.id
        const byId = ctx.sessions?.list?.getSnapshot?.()?.byId ?? {}
        if (Array.isArray(workspace.sessionIds)) {
          const live = workspace.sessionIds.find(id => Boolean(byId[id]))
          if (live) return live
          if (workspace.sessionIds[0]) return workspace.sessionIds[0]
        }
        if (typeof workspace.path === 'string' && workspace.path) {
          const matchedSession = Object.values(byId).find(session => session && session.cwd === workspace.path)
          if (matchedSession?.id) return matchedSession.id
        }
        return null
      }
      const isWorkbenchPanelActive = () => {
        try {
          const panelInfo = ctx.layout?.panelInfo
          const snap = typeof panelInfo?.getSnapshot === 'function' ? panelInfo.getSnapshot() : panelInfo
          return snap?.activePanelId === WORKBENCH_PANEL_ID
        } catch { return false }
      }
      const openWorkspacePreservingPanel = async (workspaceId) => {
        if (typeof workspaceId !== 'string' || !workspaceId.trim()) return
        const fn = ctx.uiWorkspace?.openWorkspace
        if (typeof fn !== 'function') return
        const keepWorkbench = isWorkbenchPanelActive()
        const promise = Promise.resolve(fn.call(ctx.uiWorkspace, workspaceId.trim()))
        if (keepWorkbench) {
          // Abort ui-workspace's asynchronous "reveal" (which calls selectPanel(null))
          // without cancelling underlying workspace session creation.
          try { ctx.layout.selectPanel(WORKBENCH_PANEL_ID) } catch { /* host has no panel mode */ }
        }
        await promise
        if (keepWorkbench && !isWorkbenchPanelActive()) {
          try { ctx.layout.selectPanel(WORKBENCH_PANEL_ID) } catch { /* host has no panel mode */ }
        }
      }
      const researchMaterials = {
        listWorkspaces: () => {
          const snapshot = ctx.workspaces?.list?.getSnapshot?.()
          if (!snapshot || snapshot.phase !== 'ready' || snapshot.state === 'error') throw new Error('工作区列表不可用')
          return snapshot.items.map(item => ({
            workspaceId: item.workspaceId,
            title: item.title,
            ...(typeof item.path === 'string' ? { path: item.path } : {}),
            sessionIds: [...item.sessionIds],
          }))
        },
        getWorkspacesState: () => {
          const snapshot = ctx.workspaces?.list?.getSnapshot?.()
          if (!snapshot) return { phase: 'unavailable', items: [] }
          if (snapshot.state === 'error') return { phase: 'error', items: [] }
          if (snapshot.phase !== 'ready') return { phase: 'loading', items: [] }
          return {
            phase: 'ready',
            items: (snapshot.items ?? []).map(item => ({
              workspaceId: item.workspaceId,
              title: item.title,
              ...(typeof item.path === 'string' ? { path: item.path } : {}),
              sessionIds: [...(item.sessionIds ?? [])],
            })),
          }
        },
        subscribeWorkspaces: (listener) => {
          if (typeof listener !== 'function') return () => {}
          const sub = ctx.workspaces?.list?.subscribe
          return typeof sub === 'function' ? sub.call(ctx.workspaces.list, listener) : () => {}
        },
        pickDirectory: async () => {
          const picker = ctx.uiWorkspace?.pickDirectory
          if (typeof picker !== 'function') return null
          const picked = await Promise.resolve(picker.call(ctx.uiWorkspace))
          return typeof picked === 'string' && picked.trim() ? picked.trim() : null
        },
        createWorkspace: async (input) => {
          const rawPath = typeof input === 'string' ? input.trim() : (typeof input?.path === 'string' ? input.path.trim() : '')
          const rawTitle = typeof input === 'object' && input && typeof input.title === 'string' ? input.title.trim() : ''
          if (!rawPath) throw new Error('需要有效的工作区路径')
          const snap = ctx.workspaces?.list?.getSnapshot?.()
          const existing = (snap?.items ?? []).find(item => typeof item?.path === 'string' && item.path === rawPath)
          if (existing?.workspaceId) {
            await openWorkspacePreservingPanel(existing.workspaceId).catch(() => {})
            return { workspaceId: existing.workspaceId, path: existing.path, title: existing.title, existed: true }
          }
          if (typeof ctx.workspaces?.create !== 'function') throw new Error('当前宿主不支持创建工作区')
          const created = await Promise.resolve(ctx.workspaces.create({ path: rawPath }))
          const workspaceId = created?.workspaceId
          if (typeof workspaceId !== 'string' || !workspaceId) {
            throw new Error('工作区已创建，但宿主没有返回标识')
          }
          if (rawTitle && typeof ctx.workspaces?.rename === 'function' && created?.title !== rawTitle) {
            await Promise.resolve(ctx.workspaces.rename(workspaceId, rawTitle)).catch(() => {})
          }
          await openWorkspacePreservingPanel(workspaceId).catch(() => {})
          return { workspaceId, path: rawPath, title: rawTitle || created?.title, existed: false }
        },
        openWorkspace: async (workspaceId) => {
          await openWorkspacePreservingPanel(workspaceId)
        },
        listFileReferences: async (workspaceId, query = '') => {
          if (!remoteFileRefsSvc || typeof remoteFileRefsSvc.list !== 'function') {
            return { available: false, reason: 'unavailable', items: [] }
          }
          const sessionId = resolveWorkspaceSessionId(workspaceId)
          if (!sessionId) {
            return { available: false, reason: 'no-session', items: [] }
          }
          try {
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(4000) : undefined
            const res = await remoteFileRefsSvc.list(sessionId, String(query ?? ''), signal)
            const raw = res?.ok ? res.value : Array.isArray(res) ? res : []
            const items = raw
              .filter(item => item && typeof item.path === 'string')
              .map(item => ({ path: item.path, kind: item.kind === 'directory' ? 'directory' : 'file' }))
            return { available: true, items }
          } catch {
            return { available: false, reason: 'error', items: [] }
          }
        },
        findWorkspaceMatches: async (workspaceId, name, isDirectory = false) => {
          const listed = await researchMaterials.listFileReferences(workspaceId, name)
          if (!listed.available) {
            return { status: 'unmatched', candidates: [], ...(listed.reason ? { reason: listed.reason } : {}) }
          }
          const targetKind = isDirectory ? 'directory' : 'file'
          const base = String(name).replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop()
          const exact = listed.items.filter(item =>
            item.kind === targetKind && item.path.replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop() === base)
          if (exact.length === 1) {
            return { status: 'matched', workspacePath: exact[0].path, candidates: [exact[0].path] }
          }
          if (exact.length > 1) {
            return { status: 'ambiguous', candidates: exact.map(item => item.path) }
          }
          return { status: 'unmatched', candidates: listed.items.slice(0, 5).map(item => item.path) }
        },
      }
      let openModelConnectionModal = () => false
      let readModelConnectionSummary = () => ({
        loaded: false,
        hasAnyAvailableModel: false,
        magpie: { connected: false, baseURL: '', api: 'openai-completions', modelCount: 0, keyConfigured: false },
        deepseek: { available: false, signedIn: false, label: null },
      })
      const hostApi = {
        openSession,
        currentSession,
        canvasExecution,
        researchMaterials,
        subagents: canvasExecution.subagents,
        openWorkbench: () => ctx.layout.selectPanel(WORKBENCH_PANEL_ID),
        openModelConnection: (options) => openModelConnectionModal(options),
        getModelConnectionSummary: () => readModelConnectionSummary(),
      }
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
.dsh-td-sidebar,.dsh-td-ws{--td-surface:#faf9f6;--td-card:#ffffff;--td-hover:#f2f1ec;--td-line:#e4e2da;--td-border-strong:#cbc8bc;--td-ink:#18181b;--td-muted:#52525b;--td-faint:#71717a;--td-accent:#1f5e4b;--td-accent-hover:#17493a;--td-on-accent:#ffffff;--td-selection:#eef5f2;--td-badge-bg:#eef5f2;--td-badge-ink:#17493a;--td-badge-border:#c6ddd4;--td-return-border:#c6ddd4;--td-return-ink:#17493a;--td-return-hover:#e2efe9;--td-danger:#a62626;--td-shadow:0 12px 30px rgb(24 24 27/18%)}
[data-ds-dark-theme] .dsh-td-sidebar,[data-ds-dark-theme] .dsh-td-ws{--td-surface:var(--dsw-specific-sidebar-fill,#18181b);--td-card:#202024;--td-hover:#27272a;--td-line:#2e2e32;--td-border-strong:#46464c;--td-ink:#f4f4f5;--td-muted:#a1a1aa;--td-faint:#8e8e96;--td-accent:#7ec4ac;--td-accent-hover:#9ad3bf;--td-on-accent:#0f1f1a;--td-selection:#1f2e29;--td-badge-bg:#1f2e29;--td-badge-ink:#7ec4ac;--td-badge-border:#2d4a40;--td-return-border:#2d4a40;--td-return-ink:#7ec4ac;--td-return-hover:#263b34;--td-danger:#f87171;--td-shadow:0 12px 30px rgb(0 0 0/45%)}
html[data-phytory-theme="archival-light"]{color-scheme:light;background-color:#faf9f6}
html[data-phytory-theme="precision-dark"]{color-scheme:dark;background-color:#0a0f14}
html[data-phytory-theme="command-dark"]{color-scheme:dark;background-color:#050c17}
body[data-phytory-theme="archival-light"]{--dsw-specific-sidebar-fill:#faf9f6;--dsw-alias-bg-base:#faf9f6;--dsw-alias-bg-layer-1:#ffffff;--dsw-alias-border-l3:#e4e2da;background-color:#faf9f6;color:#18181b}
body[data-phytory-theme="precision-dark"]{--dsw-specific-sidebar-fill:#0a0f14;--dsw-alias-bg-base:#0a0f14;--dsw-alias-bg-layer-1:#101720;--dsw-alias-border-l3:#233142;background-color:#0a0f14;color:#eef4f8}
body[data-phytory-theme="command-dark"]{--dsw-specific-sidebar-fill:#050c17;--dsw-alias-bg-base:#050c17;--dsw-alias-bg-layer-1:#091527;--dsw-alias-border-l3:#1b3252;background-color:#050c17;color:#f1f6fb}
[data-phytory-theme="precision-dark"] .dsh-td-sidebar,[data-phytory-theme="precision-dark"] .dsh-td-ws{--td-surface:#0a0f14;--td-card:#101720;--td-hover:#16202c;--td-line:#233142;--td-border-strong:#33475e;--td-ink:#eef4f8;--td-muted:#9fb0c3;--td-faint:#73879c;--td-accent:#22c58b;--td-accent-hover:#38d69d;--td-on-accent:#04150f;--td-selection:#122a24;--td-badge-bg:#122a24;--td-badge-ink:#38d69d;--td-badge-border:#1f4f41;--td-return-border:#1f4f41;--td-return-ink:#38d69d;--td-return-hover:#16372e;--td-danger:#ef6b6b;--td-shadow:0 12px 30px rgb(0 0 0/55%)}
[data-phytory-theme="command-dark"] .dsh-td-sidebar,[data-phytory-theme="command-dark"] .dsh-td-ws{--td-surface:#050c17;--td-card:#091527;--td-hover:#0f2038;--td-line:#1b3252;--td-border-strong:#2a4a73;--td-ink:#f1f6fb;--td-muted:#9eb4cc;--td-faint:#718aa8;--td-accent:#2ee68a;--td-accent-hover:#56f0a2;--td-on-accent:#03160f;--td-selection:#0c2b26;--td-badge-bg:#0c2b26;--td-badge-ink:#56f0a2;--td-badge-border:#1d5e4b;--td-return-border:#1d5e4b;--td-return-ink:#56f0a2;--td-return-hover:#123b33;--td-danger:#f87171;--td-shadow:0 12px 30px rgb(0 0 0/65%)}
.dsh-td-sidebar{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;color:var(--td-ink);background:var(--td-surface);font:13px/1.5 "Geist","SF Pro Text",-apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif;padding:0 12px;border-right:1px solid var(--td-line)}
.dsh-td-sidebar *, .dsh-td-ws *{box-sizing:border-box}
.dsh-td-sidebar [hidden],.dsh-td-ws [hidden]{display:none!important}
.dsh-td-sidebar button,.dsh-td-sidebar input{font:inherit}
.dsh-td-sidebar button{color:inherit;cursor:pointer}
.dsh-td-sidebar button:disabled{opacity:.5;cursor:default}
.dsh-td-sidebar :is(button,input,summary):focus-visible{outline:2px solid var(--td-accent);outline-offset:2px}
.dsh-td-sidebar svg{flex:none}
.dsh-td-sidebar-brand{display:flex;align-items:center;gap:6px;min-height:56px}
.dsh-td-sidebar-brand-btn{display:flex;align-items:center;gap:10px;flex:1;min-width:0;padding:4px 6px;margin-left:-6px;border:0;border-radius:7px;background:transparent;color:inherit;text-align:left;transition:background-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-sidebar-brand-btn:hover{background:var(--td-hover)}
.dsh-td-sidebar-wordmark{display:flex;align-items:baseline;gap:7px;font-size:18px;font-weight:650;letter-spacing:-.6px;flex:1;white-space:nowrap}
.dsh-td-sidebar-wordmark small{font-size:12px;font-weight:500;letter-spacing:.08em;color:var(--td-muted)}
.dsh-td-sidebar-mark{display:grid;place-items:center;width:28px;height:28px;color:var(--td-accent)}
.dsh-td-sidebar-mark img{display:block;object-fit:contain}
.dsh-td-sidebar-icon{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--td-muted);transition:background-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-sidebar-icon:hover{background:var(--td-hover);color:var(--td-ink)}
.dsh-td-sidebar-return{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;margin:2px 0 6px;padding:5px 10px;border:1px solid var(--td-return-border);border-radius:6px;background:var(--td-selection);color:var(--td-return-ink);font-size:12.5px;font-weight:500;text-align:left;transition:background-color 140ms cubic-bezier(0.2,0,0,1),border-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-sidebar-return:hover{background:var(--td-return-hover);border-color:var(--td-accent)}
.dsh-td-sidebar-browser{flex:1;min-height:0;margin-top:12px}
.dsh-td-sidebar-foot{flex:none;padding:10px 0 8px;border-top:1px solid var(--td-line)}
.dsh-td-sidebar-disclosure{max-height:35vh;overflow:auto}
.dsh-td-sidebar-disclosure>summary{display:flex;align-items:center;gap:10px;list-style:none;min-height:36px;padding:6px 8px;border-radius:6px;color:var(--td-muted);cursor:pointer}
.dsh-td-sidebar-disclosure>summary:hover{background:var(--td-hover);color:var(--td-ink)}
.dsh-td-sidebar-disclosure>summary::-webkit-details-marker{display:none}
.dsh-td-sidebar-disclosure>summary .dsh-td-chevron{margin-left:auto;display:flex;transition:transform 140ms ease}
.dsh-td-sidebar-disclosure[open]>summary .dsh-td-chevron{transform:rotate(90deg)}
.dsh-td-sidebar-panel{display:flex;align-items:center;gap:10px;width:100%;min-height:36px;padding:6px 10px;border:0;border-radius:6px;background:transparent;text-align:left}
.dsh-td-sidebar-panel:hover,.dsh-td-sidebar-panel[aria-current=page]{background:var(--td-hover)}
.dsh-td-sidebar-account{margin-top:6px}
.dsh-td-sidebar.is-collapsed{padding:0 8px;align-items:center}
.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-brand{flex-direction:column;gap:6px;padding:14px 0;min-height:0}
.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-brand-btn{flex:none;justify-content:center;width:36px;height:36px;padding:4px;margin-left:0}
.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-foot{margin-top:auto;width:100%;border:0}
.dsh-td-sidebar.is-collapsed .dsh-td-sidebar-icon{margin:4px auto}
.dsh-td-ws{position:relative;display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;color:var(--td-ink,inherit);font-size:13px;line-height:1.5}
.dsh-td-ws-switcher{flex:none;display:flex;flex-direction:column;gap:6px}
.dsh-td-ws-switcher-bar{display:flex;align-items:center;gap:4px;min-width:0}
.dsh-td-ws-select-wrap{position:relative;flex:1;min-width:0;display:flex;align-items:center;gap:6px;min-height:34px;padding:0 8px;border:1px solid var(--td-line);border-radius:7px;background:var(--td-card);color:var(--td-ink);transition:background-color 140ms cubic-bezier(0.2,0,0,1),border-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-ws-select-wrap:hover{background:var(--td-hover);border-color:var(--td-border-strong)}
.dsh-td-ws-select-wrap>svg{flex:none;color:var(--td-muted)}
.dsh-td-ws-switcher[data-has-default="true"] .dsh-td-ws-select-wrap>svg{color:var(--td-accent)}
.dsh-td-ws-select{flex:1;min-width:0;height:32px;padding:0;border:0;background:transparent;color:var(--td-ink);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;text-overflow:ellipsis}
.dsh-td-ws-select:focus-visible{outline:2px solid var(--td-accent);outline-offset:2px}
.dsh-td-ws-switcher-actions{display:flex;align-items:center;gap:4px;flex:none}
.dsh-td-ws-action-btn{display:inline-flex;align-items:center;justify-content:center;gap:3px;height:34px;padding:0 7px;border:1px solid var(--td-line);border-radius:7px;background:var(--td-card);color:var(--td-muted);font-size:11.5px;font-weight:500;white-space:nowrap;transition:background-color 140ms cubic-bezier(0.2,0,0,1),border-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-ws-action-btn:hover,.dsh-td-ws-action-btn[aria-expanded="true"]{background:var(--td-selection);border-color:var(--td-badge-border);color:var(--td-badge-ink)}
.dsh-td-ws-manage{flex:none;max-height:36vh;overflow-y:auto;scrollbar-width:thin;border:1px solid var(--td-line);border-radius:8px;background:var(--td-card)}
.dsh-td-ws-manage-body{display:flex;flex-direction:column;gap:2px;padding:6px}
.dsh-td-ws-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px}
.dsh-td-ws-title{font-size:12px;font-weight:600}
.dsh-td-ws-search-wrap{position:relative;display:flex;align-items:center;color:var(--td-muted);flex:none}
.dsh-td-ws-search-wrap>svg{position:absolute;left:10px;pointer-events:none}
.dsh-td-ws-search{width:100%;height:34px;padding:0 10px 0 32px;border:1px solid var(--td-line);border-radius:7px;background:var(--td-card);color:var(--td-ink);font:inherit;font-size:12.5px}
.dsh-td-ws-search:focus-visible{outline:2px solid var(--td-accent);outline-offset:1px;border-color:var(--td-border-strong)}
.dsh-td-ws-filter-chip{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:2px 2px 6px;padding:4px 8px;border:1px solid var(--td-badge-border);border-radius:6px;background:var(--td-selection);color:var(--td-badge-ink);font-size:11px}
.dsh-td-ws-filter-chip button{padding:1px 6px;border:1px solid var(--td-badge-border);border-radius:4px;background:var(--td-card);color:var(--td-badge-ink);font-size:10.5px}
.dsh-td-association-source{grid-column:1/-1;padding:0 8px 5px;color:var(--td-muted);font-size:11px;overflow-wrap:anywhere}
.dsh-td-ws-scroll{flex:1;min-height:0;overflow:auto;padding:2px 2px 14px;scrollbar-width:thin;display:flex;flex-direction:column;gap:10px}
.dsh-td-ws-group{display:flex;flex-direction:column;gap:2px}
.dsh-td-ws-section{display:flex;align-items:center;gap:6px;min-height:30px;padding:0 4px;color:var(--td-muted);font-size:11px;font-weight:600;letter-spacing:.03em}
.dsh-td-ws-section-toggle{display:inline-flex;align-items:center;gap:4px;padding:2px 4px;border:0;border-radius:5px;background:transparent;color:inherit;font:inherit;letter-spacing:inherit;cursor:pointer;transition:background-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-ws-section-toggle:hover{background:var(--td-hover);color:var(--td-ink)}
.dsh-td-ws-section-chevron{display:inline-flex;transition:transform 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-ws-section-toggle[aria-expanded="true"] .dsh-td-ws-section-chevron{transform:rotate(90deg)}
.dsh-td-ws-section .dsh-td-ws-section-add{margin-left:auto;display:inline-flex;align-items:center;gap:3px;min-height:26px;padding:2px 7px;border:1px solid var(--td-line);border-radius:6px;background:var(--td-card);color:var(--td-muted);font-size:11.5px;font-weight:500;letter-spacing:0;transition:background-color 140ms cubic-bezier(0.2,0,0,1),border-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-ws-section .dsh-td-ws-section-add:hover{background:var(--td-selection);border-color:var(--td-badge-border);color:var(--td-badge-ink)}
.dsh-td-ws-item{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 28px;align-items:center;gap:2px;margin-bottom:2px;border-radius:7px;border:1px solid transparent}
.dsh-td-ws-item:has(.is-active){background:var(--td-selection);border-color:var(--td-badge-border)}
.dsh-td-ws-row{display:flex;align-items:center;gap:8px;min-height:36px;min-width:0;padding:7px 8px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-ws-row>svg{flex:none;color:var(--td-muted)}
.dsh-td-ws-row:hover{background:var(--td-hover)}
/* The active row carries weight and aria-current as well as a fill, so the state
   survives a dark palette and a colour-blind reader. */
.dsh-td-ws-row.is-active{font-weight:600;color:var(--td-accent)}
.dsh-td-ws-row.is-active>svg{color:inherit}
.dsh-td-ws-default-tag{flex:none;padding:1px 6px;border-radius:999px;background:var(--td-badge-bg);color:var(--td-badge-ink);border:1px solid var(--td-badge-border);font-size:10.5px;font-weight:600;line-height:1.4}
.dsh-td-ws-unbound-tag{flex:none;padding:0 5px;border-radius:4px;background:var(--td-hover);color:var(--td-muted);border:1px solid var(--td-line);font-size:10px;font-weight:500;line-height:1.6}
.dsh-td-ws-linked-tag{flex:none;padding:0 5px;border-radius:4px;background:var(--td-card);color:var(--td-muted);border:1px solid var(--td-line);font-size:10px;font-weight:500;line-height:1.6}
.dsh-td-ws-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--td-border-strong)}
.dsh-td-ws-row.is-active .dsh-td-ws-dot{background:var(--td-accent)}
.dsh-td-ws-label{flex:1;min-width:0;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.45}
.dsh-td-ws-row[data-td-session-untitled="true"] .dsh-td-ws-label{white-space:normal;overflow-wrap:anywhere;overflow:visible}
.dsh-td-ws-row[data-td-session-untitled="true"] .dsh-td-ws-label{-webkit-line-clamp:unset;display:block;font-size:12px}
.dsh-td-ws-session-meta{display:block;margin-top:2px;color:var(--td-muted);font-size:11px;font-weight:400;line-height:1.45}
.dsh-td-ws-badge{flex:none;padding:0 5px;border:1px solid var(--td-line);border-radius:999px;color:var(--td-faint);font-size:10px;line-height:15px}
.dsh-td-ws-lock{display:inline-flex;align-items:center;flex:none;color:var(--td-faint)}
.dsh-td-ws-menu-status{display:flex;align-items:center;gap:6px;padding:4px 8px 5px;color:var(--td-muted);font-size:11px;line-height:1.4}
.dsh-td-ws-more{width:28px;height:30px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--td-muted);font:inherit;line-height:1;cursor:pointer}
.dsh-td-ws-more:hover,.dsh-td-ws-more[aria-expanded="true"]{background:var(--td-hover);color:var(--td-ink)}
.dsh-td-ws-menu{grid-column:1/-1;min-width:0;margin:0 2px 6px;padding:4px;border:1px solid var(--td-line);border-radius:7px;background:var(--td-card)}
.dsh-td-ws-menu button{display:flex;width:100%;padding:6px 8px;border:0;border-radius:var(--dsw-radius-xs,5px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-menu button:hover:not(:disabled){background:var(--td-hover)}
.dsh-td-ws-menu button:disabled{opacity:.5;cursor:default}
.dsh-td-ws-sep{height:1px;margin:4px 2px;background:var(--td-line)}
.dsh-td-ws-note{grid-column:1/-1;padding:6px 8px;color:var(--td-muted);font-size:12px;line-height:1.5;word-break:break-word}
.dsh-td-ws-note.is-error{color:var(--td-danger)}
.dsh-td-ws-empty{padding:10px 8px;color:var(--td-muted);font-size:12px}
.dsh-td-ws-rename{min-width:0;width:100%;height:34px;padding:0 6px;border:1px solid var(--td-accent);border-radius:6px;background:var(--td-card);color:inherit;font:inherit}
.dsh-td-canvas-rename-form{grid-column:1/-1;display:flex;flex-direction:column;gap:6px;min-width:0;padding:4px}
.dsh-td-canvas-rename-actions{display:flex;flex-wrap:wrap;gap:8px}
.dsh-td-canvas-rename-actions button{min-height:30px;padding:4px 10px;border:1px solid var(--td-line);border-radius:5px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.dsh-td-canvas-rename-actions button:first-child{border-color:var(--td-accent);color:var(--td-accent)}
.dsh-td-canvas-rename-form small{font-size:11px;line-height:1.5;color:var(--td-muted)}
.dsh-td-canvas-rename-form [role="alert"]{color:var(--td-danger)}
.dsh-td-ws-watermark{padding:8px 8px 2px;color:var(--td-faint);font-size:10.5px;font-weight:600;letter-spacing:.04em}
.dsh-td-ws-add{display:flex;align-items:center;gap:4px;width:100%;padding:5px 8px;border:1px dashed var(--td-border-strong);border-radius:var(--dsw-radius-sm,7px);background:transparent;color:var(--td-muted);font:inherit;font-size:11.5px;cursor:pointer}
.dsh-td-ws-add:hover{background:var(--td-hover);color:var(--td-ink)}
.dsh-td-ws-hit{display:flex;flex-direction:column;gap:2px;width:100%;padding:5px 8px;border:0;border-radius:var(--dsw-radius-sm,7px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-hit:hover{background:var(--td-hover)}
.dsh-td-ws-hit-title{font-size:11.5px}
.dsh-td-ws-hit-snippet{color:var(--td-faint);font-size:10.5px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsh-td-ws-rail{display:flex;align-items:center;justify-content:center;width:36px;height:36px;margin:6px auto;border:0;border-radius:8px;background:transparent;color:inherit;cursor:pointer}
.dsh-td-ws-rail:hover{background:var(--td-hover)}
.dsh-td-ws-dialog{position:absolute;left:8px;right:8px;top:8px;z-index:30;display:flex;flex-direction:column;gap:8px;max-height:calc(100% - 16px);overflow:auto;padding:12px;border:1px solid var(--td-line);border-radius:var(--dsw-radius-lg,10px);background:var(--td-card);box-shadow:var(--td-shadow)}
.dsh-td-ws-dialog h2{margin:0;font-size:12px}
.dsh-td-ws-dialog p{margin:0;color:var(--td-muted);font-size:11px;line-height:1.6}
.dsh-td-ws-dialog ul{margin:0;padding-left:16px;color:var(--td-muted);font-size:11px;line-height:1.6}
.dsh-td-ws-dialog-actions{display:flex;flex-wrap:wrap;gap:6px}
.dsh-td-ws-dialog-actions button{padding:4px 8px;border:1px solid var(--td-line);border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;font:inherit;cursor:pointer}
.dsh-td-ws-dialog-actions button.is-primary{border-color:var(--td-accent);background:var(--td-accent);color:var(--td-on-accent)}
.dsh-td-ws-dialog-actions button.is-primary:hover{border-color:var(--td-accent-hover);background:var(--td-accent-hover)}
.dsh-td-ws-dialog-actions button.is-danger{border-color:var(--td-danger);color:var(--td-danger)}
@media(prefers-reduced-motion:reduce){.dsh-td-chevron,.dsh-td-sidebar-brand-btn,.dsh-td-sidebar-icon,.dsh-td-sidebar-return,.dsh-td-ws-select-wrap,.dsh-td-ws-action-btn,.dsh-td-ws-section-toggle,.dsh-td-ws-section-chevron,.dsh-td-ws-section .dsh-td-ws-section-add,.dsh-td-ws-row{transition:none!important}}
`

      const describeError = (error) => {
        if (error instanceof Error) return error.message
        if (error !== null && typeof error === 'object' && typeof error.message === 'string') return error.message
        return String(error)
      }
      const selectWorkbenchPanel = () => {
        try { ctx.layout.selectPanel(WORKBENCH_PANEL_ID) } catch { /* host has no panel mode */ }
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

      // Keep the host layout/account services, while owning the visible shell.
      // Registered panel metadata remains reactive: optional plugins retain a
      // reachable entry without occupying the canvas's primary navigation.
      const CanvasSidebar = ({ collapsed, usePanelInfo, renderSlot }) => {
        const activePanel = usePanelInfo((info) => info.activePanelId)
        const toggleRef = React.useRef(null)
        const collapsedRef = React.useRef(collapsed)
        collapsedRef.current = collapsed
        const stagePresentingRef = React.useRef(false)
        const collapsedBeforePresentationRef = React.useRef(null)
        const suppressCollapsedFocusRef = React.useRef(false)
        const pendingSearchFocusRef = React.useRef(false)
        const [toolsOpen, setToolsOpen] = React.useState(false)
        const [workspaceManagementOpen, setWorkspaceManagementOpen] = React.useState(false)
        const [homeError, setHomeError] = React.useState(null)
        const readPanels = () => ctx.slots.entriesOfSlot('sidebar.panellist')
          .map(({ options }) => ({ id: options.id, order: options.order ?? 0,
            label: typeof options.label === 'function' ? options.label() : options.label ?? options.id }))
          .filter((panel) => panel.id !== WORKBENCH_PANEL_ID)
          .sort((a, b) => a.order - b.order)
        const [panels, setPanels] = React.useState(readPanels)
        const focusSidebarSearchInput = React.useCallback(() => {
          const focusInput = () => {
            const input = document.getElementById?.('td-sidebar-search')
              ?? document.querySelector?.('[data-td-workspaces-search]')
            if (input && typeof input.focus === 'function') {
              input.focus()
              if (typeof input.select === 'function') input.select()
            }
          }
          if (collapsedRef.current) {
            pendingSearchFocusRef.current = true
            suppressCollapsedFocusRef.current = false
            ctx.layout.toggleSidebar()
            return
          }
          focusInput()
        }, [])
        React.useEffect(() => {
          if (!collapsed) {
            if (pendingSearchFocusRef.current) {
              pendingSearchFocusRef.current = false
              const focusInput = () => {
                const input = document.getElementById?.('td-sidebar-search')
                  ?? document.querySelector?.('[data-td-workspaces-search]')
                if (input && typeof input.focus === 'function') {
                  input.focus()
                  if (typeof input.select === 'function') input.select()
                }
              }
              focusInput()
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
          let offSearchFocus = () => {}
          const onWindowSearchFocus = () => {
            if (alive) focusSidebarSearchInput()
          }
          if (typeof window?.addEventListener === 'function') {
            window.addEventListener('wb-focus-sidebar-search', onWindowSearchFocus)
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
            if (typeof window?.removeEventListener === 'function') {
              window.removeEventListener('wb-focus-sidebar-search', onWindowSearchFocus)
            }
          }
        }, [focusSidebarSearchInput])
        React.useEffect(() => {
          let alive = true
          let offMode = () => {}
          bridgeReady.then((bridge) => {
            if (!alive || !bridge || typeof bridge.readWorkbenchMode !== 'function') return
            const syncStagePresentation = () => {
              if (!alive) return
              try {
                const mode = bridge.readWorkbenchMode()
                const isStageOrLedgerRoute = Boolean(mode && typeof mode.route === 'string' && mode.route !== '' && mode.route !== 'canvas' && mode.route !== 'aux')
                const nextPresenting = Boolean(mode && mode.stagePresentation === true && isStageOrLedgerRoute)
                if (nextPresenting === stagePresentingRef.current) return
                stagePresentingRef.current = nextPresenting
                if (nextPresenting) {
                  collapsedBeforePresentationRef.current = collapsedRef.current
                  if (!collapsedRef.current) {
                    suppressCollapsedFocusRef.current = true
                    ctx.layout.toggleSidebar()
                  }
                } else {
                  const prevCollapsed = collapsedBeforePresentationRef.current
                  collapsedBeforePresentationRef.current = null
                  if (prevCollapsed === false && collapsedRef.current) {
                    ctx.layout.toggleSidebar()
                  }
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
          const PHYTORY_THEME_KEY = 'thoughtdag.workbench.theme'
          const normalizePhytoryTheme = (raw) => (
            raw === 'precision-dark' || raw === 'command-dark' || raw === 'archival-light'
              ? raw
              : 'archival-light'
          )
          const applyHostPhytoryTheme = (rawTheme) => {
            const nextTheme = normalizePhytoryTheme(rawTheme)
            const wantDark = nextTheme !== 'archival-light'
            try {
              document.documentElement.setAttribute('data-phytory-theme', nextTheme)
              document.body?.setAttribute?.('data-phytory-theme', nextTheme)
            } catch { /* ignore */ }
            try {
              const themeSvc = (typeof ctx.get === 'function' ? ctx.get('theme') : null) ?? ctx.theme
              if (typeof themeSvc?.setTheme === 'function') {
                const currentScheme = typeof themeSvc.getTheme === 'function' ? themeSvc.getTheme()?.active?.colorScheme : null
                const targetScheme = wantDark ? 'dark' : 'light'
                if (currentScheme !== targetScheme) {
                  themeSvc.setTheme(targetScheme)
                }
              } else if (document.body) {
                if (wantDark) document.body.setAttribute('data-ds-dark-theme', '')
                else document.body.removeAttribute('data-ds-dark-theme')
              }
            } catch { /* ignore */ }
          }
          try {
            applyHostPhytoryTheme(window.localStorage.getItem(PHYTORY_THEME_KEY))
          } catch {
            applyHostPhytoryTheme('archival-light')
          }
          let alive = true
          let offTheme = () => {}
          bridgeReady.then((bridge) => {
            if (!alive || !bridge) return
            if (typeof bridge.readTheme === 'function') {
              applyHostPhytoryTheme(bridge.readTheme())
            }
            if (typeof bridge.subscribeTheme === 'function') {
              offTheme = bridge.subscribeTheme((nextTheme) => {
                if (alive) applyHostPhytoryTheme(nextTheme)
              }) || (() => {})
            }
          }).catch(() => {})
          const onStorage = (event) => {
            if (event.key === PHYTORY_THEME_KEY) {
              applyHostPhytoryTheme(event.newValue)
            }
          }
          window.addEventListener('storage', onStorage)
          return () => {
            alive = false
            offTheme()
            window.removeEventListener('storage', onStorage)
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
          suppressCollapsedFocusRef.current = false
          toggleRef.current?.focus()
          ctx.layout.toggleSidebar()
        }
        const returnToCanvas = () => {
          setHomeError(null)
          openCanvasWorkbench({ onError: setHomeError })
        }
        return h('aside', { className: 'dsh-td-sidebar' + (collapsed ? ' is-collapsed' : ''),
          'aria-label': tWorkbench('navigation'), 'data-td-sidebar': '', 'data-td-sidebar-collapsed': String(collapsed) },
          h('div', { className: 'dsh-td-sidebar-brand' },
            h('button', { type: 'button', className: 'dsh-td-sidebar-brand-btn', 'data-td-sidebar-brand-home': '',
              'aria-label': tWorkbench('home'), title: tWorkbench('home'),
              'aria-current': activePanel === WORKBENCH_PANEL_ID ? 'page' : undefined,
              onClick: returnToCanvas },
              h('span', { className: 'dsh-td-sidebar-mark' },
                renderSlot('sidebar.brand.mark', { size: 28, omitTitle: true }, { fallback: h(BrandMark, { size: 28, omitTitle: true }) })),
              h('span', { className: 'dsh-td-sidebar-wordmark', hidden: collapsed },
                renderSlot('sidebar.brand.name', {}, { fallback: h(BrandName) }))),
            h('button', { ref: toggleRef, type: 'button', className: 'dsh-td-sidebar-icon',
              'aria-label': tWorkbench(collapsed ? 'expand' : 'collapse'), title: tWorkbench(collapsed ? 'expand' : 'collapse'),
              'aria-expanded': !collapsed, 'data-td-sidebar-toggle': '', onClick: toggle },
              h(SidebarIcon, { name: 'collapse' }), renderSlot('sidebar.toggle.badge', {}))),
          activePanel !== WORKBENCH_PANEL_ID && !collapsed
            ? h('button', { type: 'button', className: 'dsh-td-sidebar-return', 'data-td-sidebar-return': '',
              title: tWorkbench('home'), onClick: returnToCanvas },
              h(SidebarIcon, { name: 'arrowLeft', size: 15 }), h('span', {}, tWorkbench('home')))
            : null,
          h('button', { type: 'button', className: 'dsh-td-sidebar-icon', hidden: !collapsed,
            'aria-label': tWorkbench('manage'), title: tWorkbench('manage'),
            'data-td-sidebar-workspaces-toggle': '',
            onClick: () => { setWorkspaceManagementOpen(true); toggle() } },
            h(SidebarIcon, { name: 'folder' })),
          homeError ? h('p', { role: 'alert', className: 'dsh-td-ws-note is-error' }, homeError) : null,
          // Keep the browser mounted while hidden: search and unsubmitted row
          // edits survive collapse. Hidden removes every child from tab order.
          h('div', { className: 'dsh-td-sidebar-browser', hidden: collapsed },
            renderSlot('sidebar.workspaces', {
              wide: true,
              expandSidebar: toggle,
              workspaceManagementOpen,
              onWorkspaceManagementOpenChange: setWorkspaceManagementOpen,
            })),
          h('div', { className: 'dsh-td-sidebar-foot' },
            h('button', { type: 'button', className: 'dsh-td-sidebar-icon', hidden: !collapsed,
              'aria-label': tWorkbench('tools'), title: tWorkbench('tools'),
              onClick: () => { setToolsOpen(true); toggle() } }, h(SidebarIcon, { name: 'tools' })),
            h('details', { className: 'dsh-td-sidebar-disclosure', hidden: collapsed, open: toolsOpen,
              'data-td-tools': '', onToggle: (event) => setToolsOpen(event.currentTarget.open) },
              h('summary', {}, h(SidebarIcon, { name: 'tools', size: 16 }), tWorkbench('tools'),
                h('span', { className: 'dsh-td-chevron' }, h(SidebarIcon, { name: 'chevron', size: 14 }))),
              panels.map((panel) => h('button', { key: panel.id, type: 'button', className: 'dsh-td-sidebar-panel',
                'aria-label': panel.label, 'data-td-host-panel': panel.id,
                'aria-current': activePanel === panel.id ? 'page' : undefined,
                onClick: () => ctx.layout.selectPanel(panel.id) },
                renderSlot('sidebar.panellist', { size: 16, active: activePanel === panel.id }, { only: panel.id }), panel.label))),
            h('div', { className: 'dsh-td-sidebar-account' }, renderSlot('sidebar.settings', { wide: !collapsed }),
              renderSlot('sidebar.footer.action', { wide: !collapsed }))))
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
          workspaceManagementOpen, onWorkspaceManagementOpenChange,
        } = props
        const sessionState = useSessions((state) => state)
        const workspaceState = useWorkspaces((state) => state)
        const [searchQuery, setSearchQuery] = React.useState('')
        const [canvasesOpen, setCanvasesOpen] = React.useState(true)
        const [sessionsOpen, setSessionsOpen] = React.useState(true)
        const [workspaceFilter, setWorkspaceFilter] = React.useState('')
        const userSelectedWorkspaceFilterRef = React.useRef(false)
        const lastBridgeFilterRef = React.useRef('')
        const [workbenchMode, setWorkbenchMode] = React.useState({
          route: 'canvas',
          sessionId: null,
          workspaceId: null,
          workspaceFilter: '',
        })
        const [sessionError, setSessionError] = React.useState(null)
        const [sessionFilter, setSessionFilter] = React.useState('')
        const [associations, setAssociations] = React.useState({ status: 'loading', items: [], error: null })
        const [associationReload, setAssociationReload] = React.useState(0)
        const [projectState, setProjectState] = React.useState({ activeId: null, projects: [] })
        const [bridgeApi, setBridgeApi] = React.useState(null)
        const [bridgeError, setBridgeError] = React.useState(null)
        const [canvasRenaming, setCanvasRenaming] = React.useState(null)
        const [canvasRenameBusy, setCanvasRenameBusy] = React.useState(false)
        const canvasRenameLock = React.useRef(false)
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
        const [wsManageOpen, setWsManageOpen] = React.useState(false)
        const [defaultWorkspaceId, setDefaultWorkspaceId] = React.useState(null)

        React.useEffect(() => {
          let alive = true
          const loadDefault = () => {
            if (typeof fetch !== 'function') return
            void fetch('/thoughtdag/api/workbench/state/workspace-onboarding', { credentials: 'same-origin', cache: 'no-store' })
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
            setDefaultWorkspaceId(typeof nextId === 'string' && nextId ? nextId : null)
          }
          if (typeof window?.addEventListener === 'function') {
            window.addEventListener('wb-default-workspace-changed', onChanged)
          }
          return () => {
            alive = false
            if (typeof window?.removeEventListener === 'function') {
              window.removeEventListener('wb-default-workspace-changed', onChanged)
            }
          }
        }, [])

        React.useEffect(() => {
          if (canvasNote?.kind !== 'ok') return undefined
          const timer = window.setTimeout(() => setCanvasNote(null), 5000)
          return () => window.clearTimeout(timer)
        }, [canvasNote])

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
          return () => { offMode?.() }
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
          if (canvasRenaming === null) return undefined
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
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(() => {
                const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(targetId) : targetId
                const row = document.querySelector?.(`[data-td-project="${escaped}"]`)
                ;(row ?? document.querySelector?.('[data-td-workspaces-search]'))?.focus?.()
              })
            }
          }
          document.addEventListener('pointerdown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [canvasRenaming?.id])

        // Content search runs on the Host, so it can find a turn whose title
        // does not match. A failure is never rendered as "no match".
        React.useEffect(() => {
          const trimmed = searchQuery.trim()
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
        }, [searchQuery])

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

        const normalizeFsPath = (value) => typeof value === 'string' ? value.replaceAll('\\', '/').replace(/\/+$/, '') : ''
        const cwdMatchesWorkspace = (cwd, wsPath) => {
          const normCwd = normalizeFsPath(cwd)
          const normWs = normalizeFsPath(wsPath)
          if (!normCwd || !normWs) return false
          return normCwd === normWs || normCwd.startsWith(`${normWs}/`)
        }

        const workspaceItems = workspaceState?.items ?? []
        const defaultWorkspace = defaultWorkspaceId
          ? workspaceItems.find((workspace) => workspace.workspaceId === defaultWorkspaceId) ?? null
          : null
        const rawFilter = userSelectedWorkspaceFilterRef.current
          ? workspaceFilter
          : (defaultWorkspace ? defaultWorkspace.workspaceId : '')
        const effectiveWorkspaceFilter = rawFilter && workspaceItems.some((ws) => ws.workspaceId === rawFilter)
          ? rawFilter
          : ''
        const selectedWorkspace = effectiveWorkspaceFilter
          ? workspaceItems.find((ws) => ws.workspaceId === effectiveWorkspaceFilter) ?? null
          : null

        const needle = searchQuery.trim().toLowerCase()
        const sessionLabel = (session) => bridgeApi?.sessionLabel?.(session) ?? (session.title || session.id)
        const canvasMatchesWorkspace = (project) => (
          !selectedWorkspace
          || !project.workspaceId
          || project.workspaceId === selectedWorkspace.workspaceId
        )
        const projectRows = (projectState.projects ?? [])
          .filter((project) => project.archived !== true)
          .filter(canvasMatchesWorkspace)
          .filter((project) => needle === '' || project.name.toLowerCase().includes(needle))
        const archivedCanvasRows = (projectState.projects ?? [])
          .filter((project) => project.archived === true)
          .filter(canvasMatchesWorkspace)
          .filter((project) => needle === '' || project.name.toLowerCase().includes(needle))
        const archived = new Set(workspaceState?.archivedSessionIds ?? [])
        const allAssociatedIds = new Set(associations.status === 'ready' ? associations.items.map(item => item.sessionId) : [])
        const scopedAssociations = associations.status === 'ready'
          ? associations.items.filter(item => sessionFilter === '' || item.projectId === sessionFilter) : []
        const associatedIds = new Set(scopedAssociations.map(item => item.sessionId))
        const selectedWsSessionIds = new Set(selectedWorkspace?.sessionIds ?? [])
        const selectedWsCanvasIds = new Set(
          (projectState.projects ?? [])
            .filter((project) => selectedWorkspace && project.workspaceId === selectedWorkspace.workspaceId)
            .map((project) => project.id),
        )
        const sessionMatchesWorkspace = (id, row) => {
          if (!selectedWorkspace) return true
          if (selectedWsSessionIds.has(id)) return true
          if (row && cwdMatchesWorkspace(row.cwd, selectedWorkspace.path)) return true
          if (associations.status === 'ready' && associations.items.some((item) => item.sessionId === id && selectedWsCanvasIds.has(item.projectId))) {
            return true
          }
          return false
        }
        const inScope = (id, row = sessionState?.byId?.[id]) => (
          sessionMatchesWorkspace(id, row)
          && (sessionFilter === '' || (associations.status === 'ready' && associatedIds.has(id)))
        )
        const filterProjects = new Map((projectState.projects ?? []).map(project => [project.id, { ...project, lifecycle: project.archived ? 'archived' : 'active' }]))
        for (const association of associations.items) {
          if (!filterProjects.has(association.projectId)) filterProjects.set(association.projectId,
            { id: association.projectId, name: association.projectName, lifecycle: association.lifecycle })
        }
        const lifecycleLabel = lifecycle => lifecycle === 'archived' ? '已归档画布'
          : lifecycle === 'deleted' ? '原画布已删除' : lifecycle === 'unknown' ? '原画布不可确认' : ''
        const filterProject = filterProjects.get(sessionFilter)
        const pinnedOrder = (workspaceState?.pinnedSessionIds ?? []).filter((id) => typeof id === 'string')
        const pinned = new Set(pinnedOrder)
        let currentId = null
        try { currentId = readCurrentSession?.()?.id ?? null } catch { currentId = null }
        const activeSessionModeId = workbenchMode.route === 'session'
          ? (workbenchMode.sessionId ?? currentId)
          : null
        const sessionRows = []
        const archivedRows = []
        const seen = new Set()
        for (const id of sessionState?.ids ?? []) {
          if (seen.has(id)) continue
          const row = sessionState?.byId?.[id]
          if (row === undefined || row === null || row.origin === 'subagent') continue
          if (!inScope(id, row)) continue
          if (row.blank === true && row.id !== currentId && row.id !== activeSessionModeId && !associatedIds.has(id)) continue
          seen.add(id)
          if (archived.has(id)) archivedRows.push(row)
          else sessionRows.push(row)
        }
        sessionRows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        const matches = (row) => needle === '' || sessionLabel(row).toLowerCase().includes(needle)
        const pinnedRows = pinnedOrder
          .map((id) => sessionRows.find((row) => row.id === id))
          .filter((row) => row !== undefined && matches(row))
        const restRows = sessionRows.filter((row) => !pinned.has(row.id) && matches(row))
        const visibleRest = restRows.slice(0, 40)
        const visibleArchived = archivedRows.filter(matches).slice(0, 40)
        const contentItems = content.items.filter(item => inScope(item?.sessionId))
        const unavailableAssociations = sessionFilter === '' ? [] : scopedAssociations.filter(item => !sessionState?.byId?.[item.sessionId])
          .filter((item, index, items) => items.findIndex(other => other.sessionId === item.sessionId) === index)
        const canReference = bridgeError === null && projectState.source === 'project' && projectState.readOnly === false
          && !projectState.switchingProject && projectState.projects?.some(project => project.id === projectState.activeId && !project.archived)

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
            void openWorkspacePreservingPanel(normalized)
              .catch((error) => setWsNote({ kind: 'error', text: `打开工作区失败：${describeError(error)}` }))
          }
        }
        const createSessionAndOpenInMode = async () => {
          setSessionError(null)
          setSessionFilter('')
          const targetWs = selectedWorkspace ?? defaultWorkspace ?? null
          const targetWsId = targetWs ? targetWs.workspaceId : null
          try {
            let newSessionId = null
            if (typeof ctx.sessions?.create === 'function') {
              const created = await Promise.resolve(ctx.sessions.create({
                ...(targetWsId ? { workspaceId: targetWsId } : {}),
                ...(targetWs?.path ? { cwd: targetWs.path } : {}),
              }))
              newSessionId = typeof created === 'string'
                ? created
                : (typeof created?.sessionId === 'string' ? created.sessionId : (typeof created?.id === 'string' ? created.id : null))
            }
            openSessionWorkbench(
              newSessionId,
              {
                ...(targetWsId ? { workspaceId: targetWsId } : {}),
                createNew: !newSessionId,
              },
              { bridge: bridgeApi, onError: setSessionError },
            )
          } catch (error) {
            setSessionError(describeError(error))
          }
        }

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
            openSessionInMode(childId)
          })
          noteFor(session.id, 'ok', '已分叉，并打开子会话。')
        })
        const copySessionId = (session) => withBusy(session.id, async () => {
          try {
            const { writeClipboardText } = await loadWorkbench()
            await writeClipboardText(session.id)
            noteFor(session.id, 'ok', `已复制会话 ID：${session.id.slice(0, 8)}…`)
          } catch {
            noteFor(session.id, 'error', `复制失败；可手动选择会话 ID：${session.id}`)
          }
        })
        const referenceSession = (session, projectId) => withBusy(session.id, async () => {
          await callBridge('referenceSession', session.id, projectId)
          noteFor(session.id, 'ok', '已关联到画布；原会话和历史保留，未导入回合。')
        })
        const retryAssociation = async item => {
          setBusyId(item.sessionId)
          setSessionError(null)
          try {
            await callBridge('retrySessionAssociation', item.repairIdentity)
            setAssociationReload(value => value + 1)
          } catch (error) { setSessionError(describeError(error)) }
          finally { setBusyId(null) }
        }
        const renderAssociationSource = item => h('div', {
          key: item.projectId, className: 'dsh-td-association-source', 'data-td-association-source': '',
          'data-project-id': item.projectId, 'data-session-id': item.sessionId, 'data-lifecycle': item.lifecycle,
          'data-association-state': item.associationState,
        }, item.projectName, lifecycleLabel(item.lifecycle) ? ` · ${lifecycleLabel(item.lifecycle)}` : '',
        item.source === 'reference' ? ' · 引用' : '',
        item.associationState === 'pending' ? h('span', { role: 'status' }, ' · 关联待修复；原会话保留，未重发。') : null,
        item.associationState === 'pending' && item.repairIdentity ? h('button', {
          type: 'button', 'data-td-association-retry': item.sessionId,
          disabled: !canReference || busyId === item.sessionId,
          onClick: () => { void retryAssociation(item) },
        }, busyId === item.sessionId ? '修复中…' : '修复关联') : null)
        const commitRename = async (session) => {
          const draft = (renaming?.draft ?? '').trim()
          setRenaming(null)
          if (draft === '' || draft === (session.title ?? '')) return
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
              await openWorkspacePreservingPanel(workspaceId)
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
          'aria-label': `${sessionLabel(session)} 的操作`,
          'data-td-menu-root': '',
          'data-td-session-menu': session.id,
        },
          isArchived
            ? menuItem('unarchive', '取消归档', () => { setMenuId(null); void unarchiveSession(session) }, busyId === session.id)
            : menuItem(pinned.has(session.id) ? 'unpin' : 'pin', pinned.has(session.id) ? '取消置顶' : '置顶', () => { setMenuId(null); void togglePin(session) }, busyId === session.id),
          isArchived ? null : menuItem('rename', '重命名', () => {
            setMenuId(null)
            setRenaming({ id: session.id, draft: session.title ?? '' })
          }, busyId === session.id),
          menuItem('fork', '分叉', () => { setMenuId(null); void forkSession(session) }, busyId === session.id),
          menuItem('session-associate', canReference ? `关联到“${projectState.activeName ?? '当前画布'}”`
            : '打开可编辑画布后关联', () => {
            const projectId = projectState.activeId
            setMenuId(null)
            void referenceSession(session, projectId)
          }, !canReference || associations.status !== 'ready' || busyId === session.id),
          menuItem('open-in-host', tWorkbench('openInHostSession'), () => {
            setMenuId(null)
            try { openHostSession?.(session.id) } catch (error) { setSessionError(describeError(error)) }
          }, busyId === session.id),
          isArchived ? null : h('div', { key: 'sep', className: 'dsh-td-ws-sep', role: 'separator' }),
          isArchived ? null : menuItem('archive', '归档', () => { setMenuId(null); void archiveSession(session) }, busyId === session.id),
          menuItem('copy', '复制会话 ID', () => { setMenuId(null); void copySessionId(session) }, false),
        )

        const callBridge = (name, ...args) => {
          const fn = bridgeApi?.[name]
          if (typeof fn !== 'function') return Promise.reject(new Error('画布桥不可用'))
          return Promise.resolve(fn.apply(bridgeApi, args)).then(result => {
            if (result === false || result === null) throw new Error('操作未完成；请查看工作台错误并重试。')
            return result
          })
        }
        const addCanvas = async () => {
          setCanvasNote(null)
          setCanvasRenaming(null)
          try {
            const id = await callBridge('createProject')
            if (typeof id === 'string' && id !== '') {
              ctx.layout.selectPanel(WORKBENCH_PANEL_ID)
              setMenuId(null)
            }
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `新建画布失败：${describeError(error)}` })
          }
        }
        const closeCanvasRename = (id) => {
          setCanvasRenaming(current => current?.id === id ? null : current)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id
              const row = document.querySelector?.(`[data-td-project="${escaped}"]`)
              ;(row ?? document.querySelector?.('[data-td-workspaces-search]'))?.focus?.()
            })
          }
        }
        const commitCanvasRename = async (canvas) => {
          if (canvasRenameLock.current || canvasRenaming?.id !== canvas.id) return
          const draft = (canvasRenaming?.draft ?? '').trim()
          const created = canvasRenaming?.created === true
          if (draft === '') {
            setCanvasRenaming(current => ({ ...current, error: '名称不能为空，请输入画布名称。' }))
            return
          }
          if (draft === (canvas.name ?? '')) { closeCanvasRename(canvas.id); return }
          canvasRenameLock.current = true
          setCanvasRenameBusy(true)
          setCanvasNote(null)
          try {
            await callBridge('renameProject', canvas.id, draft)
            closeCanvasRename(canvas.id)
            setCanvasNote({ kind: 'ok', text: created ? '画布已创建。' : '画布名称已更新。' })
          } catch (error) {
            setCanvasRenaming(current => current?.id === canvas.id ? { ...current, error: `名称未保存：${describeError(error)}` } : current)
          } finally {
            canvasRenameLock.current = false
            setCanvasRenameBusy(false)
          }
        }
        const unlockCanvasTitle = async (canvas) => {
          try {
            await callBridge('unlockProjectTitle', canvas.id)
            setCanvasNote({ kind: 'ok', text: '已解锁自动命名，后续将随画布演进按需更新标题。' })
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `解锁自动命名失败：${describeError(error)}` })
          }
        }
        const regenerateCanvasTitle = async (canvas) => {
          try {
            const fn = bridgeApi?.regenerateProjectTitle
            if (typeof fn !== 'function') throw new Error('画布桥不可用')
            const updated = await Promise.resolve(fn.call(bridgeApi, canvas.id))
            setCanvasNote({
              kind: 'ok',
              text: updated === true ? '已重新生成画布标题。' : '当前画布尚无实质节点内容，保持当前标题。',
            })
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `重新生成画布标题失败：${describeError(error)}` })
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
            setCanvasRenaming(null)
            try { ctx.layout.selectPanel(WORKBENCH_PANEL_ID) } catch { /* host has no panel mode */ }
            void callBridge('switchProject', canvas.id).catch((error) => {
              setCanvasNote({ kind: 'error', text: `切换画布失败：${describeError(error)}` })
            })
          }
          const isTitleLocked = canvas.titleLocked === true
          const isCanvasActive = workbenchMode.route === 'canvas' && canvas.id === projectState.activeId
          const isUnbound = canvas.workspaceId === null || (workspaceItems.length > 0 && !canvas.workspaceId)
          return h('div', {
            key: menuKey,
            className: 'dsh-td-ws-item',
            'data-td-canvas-item': canvas.id,
            'data-td-canvas-locked': isTitleLocked ? 'true' : 'false',
            'data-td-canvas-title-source': canvas.titleSource ?? '',
            'data-td-canvas-workspace': canvas.workspaceId ?? '',
          },
            isRenaming
              ? h('div', { className: 'dsh-td-canvas-rename-form', 'data-td-canvas-rename-form': canvas.id }, h('input', {
                className: 'dsh-td-ws-rename',
                value: canvasRenaming.draft,
                autoFocus: true,
                'aria-label': '重命名画布',
                'data-td-canvas-rename': canvas.id,
                disabled: canvasRenameBusy,
                'aria-invalid': !!canvasRenaming.error,
                'aria-describedby': canvasRenaming.error ? `td-canvas-rename-error-${canvas.id}` : undefined,
                // Keep the `created` flag so the note can say "已建" instead of
                // "已重命名" on a canvas that was just born.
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
                h('div', { className: 'dsh-td-canvas-rename-actions' },
                  h('button', { type: 'button', disabled: canvasRenameBusy, 'data-td-canvas-rename-save': '', onClick: () => { void commitCanvasRename(canvas) } }, canvasRenameBusy ? '保存中…' : '保存名称'),
                  h('button', { type: 'button', disabled: canvasRenameBusy, 'data-td-canvas-rename-cancel': '', onClick: () => closeCanvasRename(canvas.id) }, '取消命名')),
                canvasRenaming.created ? h('small', {}, '画布已创建；取消命名会保留默认名称。') : null)
              : h('button', {
                type: 'button',
                className: 'dsh-td-ws-row' + (isCanvasActive ? ' is-active' : ''),
                title: isTitleLocked ? `${canvas.name}（已锁定自动命名，双击重命名）` : canvas.name,
                'aria-current': isCanvasActive ? 'true' : undefined,
                'data-td-project': isArchived ? undefined : canvas.id,
                'data-td-canvas-archived': isArchived ? canvas.id : undefined,
                onClick: open,
                onDoubleClick: isArchived ? undefined : (event) => {
                  event.stopPropagation()
                  setMenuId(null)
                  setCanvasNote(null)
                  setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? '', created: false })
                },
              },
                h(SidebarIcon, { name: 'canvas', size: 15 }),
                h('span', { className: 'dsh-td-ws-label' }, canvas.name),
                !isArchived && isUnbound
                  ? h('span', { className: 'dsh-td-ws-unbound-tag', 'data-td-canvas-unbound': canvas.id }, tWorkbench('unboundBadge'))
                  : null,
                !isArchived && isTitleLocked
                  ? h('span', {
                    className: 'dsh-td-ws-lock',
                    'data-td-canvas-lock-indicator': canvas.id,
                    title: '标题已锁定（手动命名）',
                    'aria-label': '标题已锁定',
                  }, h(SidebarIcon, { name: 'lock', size: 12 }))
                  : null,
                isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-canvas-archived-badge': '' }, '已归档') : null),
            h('button', {
              type: 'button',
              className: 'dsh-td-ws-more',
              hidden: isRenaming,
              disabled: canvasRenameBusy,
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
              !isArchived && isTitleLocked
                ? h('div', { className: 'dsh-td-ws-menu-status', 'data-td-canvas-lock-status': canvas.id },
                  h(SidebarIcon, { name: 'lock', size: 12 }),
                  '标题已锁定 · 手动命名')
                : null,
              menuItem('canvas-sessions', '关联会话', () => {
                setMenuId(null)
                setSessionFilter(canvas.id)
                setSessionsOpen(true)
                setShowArchived(true)
              }),
              isArchived ? null : menuItem('canvas-rename', '重命名画布', () => {
                setMenuId(null)
                setCanvasNote(null)
                setCanvasRenaming({ id: canvas.id, draft: canvas.name ?? '', created: false })
              }),
              isArchived ? null : menuItem('canvas-regenerate-title', '重新生成标题', () => {
                setMenuId(null)
                void regenerateCanvasTitle(canvas)
              }),
              !isArchived && isTitleLocked ? menuItem('canvas-unlock-title', '解锁自动命名', () => {
                setMenuId(null)
                void unlockCanvasTitle(canvas)
              }) : null,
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

        const setAsDefaultWorkspace = async (workspace) => {
          if (!workspace?.workspaceId) return
          try {
            const response = await fetch('/thoughtdag/api/workbench/state/workspace-onboarding', {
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
            try { localStorage.setItem('phytory.default-workspace.v1', workspace.workspaceId) } catch { /* ignore */ }
            if (typeof window?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
              window.dispatchEvent(new CustomEvent('wb-default-workspace-changed', {
                detail: { defaultWorkspaceId: workspace.workspaceId },
              }))
            }
            await openWorkspacePreservingPanel(workspace.workspaceId).catch(() => {})
            setWsNote({ kind: 'ok', text: `已将「${workspace.title || workspace.workspaceId}」设为默认工作区。` })
          } catch (error) {
            setWsNote({ kind: 'error', text: `设置默认工作区失败：${describeError(error)}` })
          }
        }

        const renderWorkspace = (workspace) => {
          const menuKey = `ws:${workspace.workspaceId}`
          const isRenaming = wsRenaming !== null && wsRenaming.workspaceId === workspace.workspaceId
          const isDefault = defaultWorkspaceId === workspace.workspaceId
          const isSelectedWs = effectiveWorkspaceFilter === workspace.workspaceId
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
                  const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229)
                  if (isIme) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commitWorkspaceRename()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setWsRenaming(null)
                  }
                },
              })
              : h('button', {
                type: 'button',
                className: 'dsh-td-ws-row' + (isSelectedWs ? ' is-active' : ''),
                'data-td-workspace': workspace.workspaceId,
                onClick: () => selectWorkspaceFilter(workspace.workspaceId, { openHost: true }),
              },
                h(SidebarIcon, { name: 'folder', size: 15 }),
                h('span', { className: 'dsh-td-ws-label' }, workspace.title),
                isDefault ? h('span', { className: 'dsh-td-ws-default-tag', 'data-td-workspace-default': '' }, tWorkbench('defaultBadge')) : null,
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
              menuItem('ws-set-default', isDefault ? '已是默认工作区' : '设为默认工作区', () => {
                setMenuId(null)
                void setAsDefaultWorkspace(workspace)
              }, isDefault),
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
          if (searchQuery.trim() === '' || (sessionFilter !== '' && associations.status !== 'ready')) return null
          const settled = content.status === 'ready' || content.status === 'error'
          return h('div', { 'data-td-content-section': '' },
            h('div', { className: 'dsh-td-ws-section', 'data-td-content-heading': '' },
              content.status === 'ready'
                ? `会话内容 · ${contentItems.length}${content.hasMore ? '（宿主仅返回前几条）' : ''}`
                : '会话内容'),
            content.status === 'error'
              ? h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-content-error': '' }, `内容搜索失败：${content.error ?? ''}；这不代表没有匹配。`)
              : content.status === 'loading'
                ? h('div', { className: 'dsh-td-ws-note', 'data-td-content-loading': '' }, '搜索会话内容…')
                : contentItems.length === 0
                  ? (settled ? h('div', { className: 'dsh-td-ws-note', 'data-td-content-empty': '' },
                    content.hasMore && sessionFilter !== '' ? '宿主返回的这批结果中没有关联会话；可换用更具体的关键词。' : '会话内容没有匹配。') : null)
                  : contentItems.slice(0, 20).map((item, index) => {
                    const sessionId = typeof item?.sessionId === 'string' ? item.sessionId : ''
                    const session = sessionState?.byId?.[sessionId]
                    const title = session ? sessionLabel(session) : sessionId
                    return h('button', {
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
          const label = sessionLabel(session)
          // Preserve the complete display identity; only its typography changes.
          const identityBreak = !session.title?.trim() ? label.indexOf(' · ') : -1
          const isRenaming = renaming !== null && renaming.id === session.id
          const note = rowNote !== null && rowNote.id === session.id ? rowNote : null
          const isSessionActive = activeSessionModeId !== null && session.id === activeSessionModeId
          const isCanvasLinked = allAssociatedIds.has(session.id)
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
                  const isIme = Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.nativeEvent?.keyCode === 229 || event?.keyCode === 229)
                  if (isIme) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commitRename(session)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setRenaming(null)
                    event.currentTarget.closest('[data-td-session-item]')?.querySelector('[data-td-session-more]')?.focus()
                  }
                },
              })
              : h('button', {
                type: 'button',
                className: 'dsh-td-ws-row' + (isSessionActive ? ' is-active' : ''),
                title: label,
                'aria-current': isSessionActive ? 'true' : undefined,
                'data-td-session': session.id,
                'data-td-session-untitled': session.title?.trim() ? 'false' : 'true',
                'data-td-session-archived': isArchived ? 'true' : 'false',
                'data-td-session-pinned': pinned.has(session.id) ? 'true' : 'false',
                'data-td-session-linked': isCanvasLinked ? 'true' : 'false',
                onClick: () => openSessionInMode(session.id),
              },
                h(SidebarIcon, { name: 'session', size: 15 }),
                h('span', { className: 'dsh-td-ws-label' }, identityBreak < 0 ? label : [
                  label.slice(0, identityBreak),
                  h('span', { key: 'identity', className: 'dsh-td-ws-session-meta' }, label.slice(identityBreak + 3)),
                ]),
                !isArchived && isCanvasLinked
                  ? h('span', { className: 'dsh-td-ws-linked-tag', 'data-td-session-canvas-linked': session.id }, tWorkbench('canvasLinkedBadge'))
                  : null,
                isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-archived-badge': '' }, '已归档') : null),
            h('button', {
              type: 'button',
              className: 'dsh-td-ws-more',
              'aria-haspopup': 'menu',
              'aria-expanded': menuId === session.id ? 'true' : 'false',
              'aria-label': `${label} 的更多操作`,
              disabled: busyId === session.id,
              'data-td-session-more': session.id,
              onClick: () => setMenuId(menuId === session.id ? null : session.id),
            }, '⋯'),
            menuId === session.id ? renderMenu(session, isArchived) : null,
            associations.status !== 'ready' || sessionFilter === '' ? null : scopedAssociations.filter(item => item.sessionId === session.id).map(renderAssociationSource),
            note === null ? null : h('div', {
              className: 'dsh-td-ws-note' + (note.kind === 'error' ? ' is-error' : ''),
              role: note.kind === 'error' ? 'alert' : 'status',
              'data-td-session-note': session.id,
            }, note.text),
          )
        }

        const effectiveWsManageOpen = typeof workspaceManagementOpen === 'boolean' ? workspaceManagementOpen : wsManageOpen
        const toggleWsManage = () => {
          const nextOpen = !effectiveWsManageOpen
          if (typeof workspaceManagementOpen !== 'boolean') setWsManageOpen(nextOpen)
          onWorkspaceManagementOpenChange?.(nextOpen)
        }
        const selectedWorkspaceIsDefault = selectedWorkspace !== null && defaultWorkspaceId === selectedWorkspace.workspaceId
        const selectedWorkspaceDisplay = selectedWorkspace
          ? (selectedWorkspace.title?.trim() || selectedWorkspace.workspaceId)
          : tWorkbench('allWorkspaces')
        return h('section', {
          className: 'dsh-td-ws',
          'data-td-workspaces': '',
          'data-td-workspace-filter-active': effectiveWorkspaceFilter,
          'data-td-workbench-route': workbenchMode.route,
        },
          h('div', {
            className: 'dsh-td-ws-switcher',
            'data-td-workspace-switcher': '',
            'data-has-default': selectedWorkspaceIsDefault ? 'true' : 'false',
          },
            h('div', { className: 'dsh-td-ws-switcher-bar' },
              h('div', { className: 'dsh-td-ws-select-wrap', title: selectedWorkspaceDisplay },
                h(SidebarIcon, { name: 'folder', size: 15 }),
                h('select', {
                  className: 'dsh-td-ws-select',
                  value: effectiveWorkspaceFilter,
                  'aria-label': tWorkbench('workspaceFilter'),
                  'data-td-workspace-filter': '',
                  onChange: (event) => selectWorkspaceFilter(event.target.value),
                },
                  h('option', { value: '' }, tWorkbench('allWorkspaces')),
                  workspaceItems.map((workspace) => h('option', {
                    key: workspace.workspaceId,
                    value: workspace.workspaceId,
                  }, workspace.title?.trim() || workspace.workspaceId)),
                ),
                selectedWorkspaceIsDefault
                  ? h('span', { className: 'dsh-td-ws-default-tag', 'data-td-workspace-summary-default': '' }, tWorkbench('defaultBadge'))
                  : null,
              ),
              h('div', { className: 'dsh-td-ws-switcher-actions' },
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-action-btn',
                  'data-td-workspace-quick-add': '',
                  title: tWorkbench('quickAddWorkspace'),
                  onClick: () => { void addWorkspace() },
                }, tWorkbench('quickAddWorkspace')),
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-action-btn',
                  'data-td-workspace-manage-toggle': '',
                  'aria-expanded': effectiveWsManageOpen ? 'true' : 'false',
                  'aria-controls': 'td-ws-manage-panel',
                  onClick: toggleWsManage,
                }, tWorkbench('manageShort')),
              ),
            ),
            effectiveWsManageOpen
              ? h('div', {
                id: 'td-ws-manage-panel',
                className: 'dsh-td-ws-manage',
                'data-td-workspace-management': '',
                'data-open': 'true',
              },
                h('div', { className: 'dsh-td-ws-manage-body' },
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
                ),
              )
              : null,
          ),
          h('label', { className: 'dsh-td-ws-search-wrap' }, h(SidebarIcon, { name: 'search', size: 15 }),
            h('input', {
              id: 'td-sidebar-search',
              className: 'dsh-td-ws-search', type: 'search',
              value: searchQuery,
              placeholder: tWorkbench('search'),
              'aria-label': tWorkbench('search'),
              'data-td-workspaces-search': '',
              onChange: (event) => setSearchQuery(event.target.value),
            })),
          h('div', { className: 'dsh-td-ws-scroll' },
            h('div', { className: 'dsh-td-ws-group', id: 'td-browser-canvas', 'data-td-section': 'canvases' },
              h('div', { className: 'dsh-td-ws-section' },
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-section-toggle',
                  'aria-expanded': canvasesOpen ? 'true' : 'false',
                  'data-td-section-toggle': 'canvases',
                  onClick: () => setCanvasesOpen((open) => !open),
                },
                  h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
                  `${tWorkbench('canvases')} (${projectRows.length})`,
                ),
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-section-add',
                  'data-td-canvas-add': '',
                  title: tWorkbench('newCanvas'),
                  onClick: () => { void addCanvas() },
                }, h(SidebarIcon, { name: 'plus', size: 13 }), tWorkbench('newCanvas')),
              ),
              h('div', { hidden: !canvasesOpen, 'data-td-section-body': 'canvases' },
                projectState.source === 'corpus'
                  ? h('div', { className: 'dsh-td-ws-item' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-td-ws-row' + (workbenchMode.route === 'canvas' ? ' is-active' : ''),
                      'data-td-corpus': '',
                      'aria-current': workbenchMode.route === 'canvas' ? 'true' : undefined,
                      onClick: () => { openCanvasWorkbench({ bridge: bridgeApi, selectBeforeLoad: true, onError: setBridgeError }) },
                    }, h('span', { className: 'dsh-td-ws-dot' }), h('span', { className: 'dsh-td-ws-label' }, tWorkbench(projectState.tutorialActive ? 'tutorialCanvas' : 'corpus'))))
                  : null,
                projectRows.length === 0
                  ? h('div', { className: 'dsh-td-ws-empty', 'data-td-canvases-empty': '' },
                    tWorkbench(needle ? 'noCanvasMatch' : 'noCanvases'),
                    ' ',
                    needle ? null : h('button', {
                      type: 'button',
                      className: 'dsh-td-ws-section-toggle',
                      'data-td-canvases-empty-add': '',
                      onClick: () => { void addCanvas() },
                    }, tWorkbench('newCanvas')))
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
                bridgeError === null ? null : h('div', { className: 'dsh-td-ws-note is-error', role: 'alert' }, bridgeError),
              ),
            ),
            h('div', { className: 'dsh-td-ws-group', id: 'td-browser-sessions', 'data-td-section': 'sessions' },
              h('div', { className: 'dsh-td-ws-section' },
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-section-toggle',
                  'aria-expanded': sessionsOpen ? 'true' : 'false',
                  'data-td-section-toggle': 'sessions',
                  onClick: () => setSessionsOpen((open) => !open),
                },
                  h('span', { className: 'dsh-td-ws-section-chevron' }, h(SidebarIcon, { name: 'chevron', size: 12 })),
                  `${tWorkbench('sessions')} (${restRows.length + pinnedRows.length})`,
                ),
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-section-add',
                  'data-td-session-add': '',
                  'aria-label': '新建会话',
                  onClick: () => { void createSessionAndOpenInMode() },
                }, h(SidebarIcon, { name: 'plus', size: 13 }), tWorkbench('newSession')),
              ),
              h('div', { hidden: !sessionsOpen, 'data-td-section-body': 'sessions' },
                sessionFilter !== ''
                  ? h('div', { className: 'dsh-td-ws-filter-chip', 'data-td-session-filter-chip': sessionFilter },
                    h('span', null, `仅看画布：${filterProject?.name ?? sessionFilter}${filterProject && lifecycleLabel(filterProject.lifecycle) ? ` · ${lifecycleLabel(filterProject.lifecycle)}` : ''}`),
                    h('button', {
                      type: 'button',
                      'data-td-session-filter-clear': '',
                      onClick: () => setSessionFilter(''),
                    }, '清除'),
                  )
                  : null,
                associations.status === 'error' ? h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-association-error': '' },
                  `关联记录无法读取：${associations.error ?? '画布桥尚不可用'}。`,
                  h('button', { type: 'button', onClick: () => setAssociationReload(value => value + 1) }, '重新读取')) : null,
                sessionFilter && associations.status === 'loading' ? h('div', { className: 'dsh-td-ws-note', role: 'status' }, '读取关联会话…') : null,
                sessionFilter && associations.status === 'ready' && scopedAssociations.length === 0
                  ? h('div', { className: 'dsh-td-ws-empty', 'data-td-associations-empty': '' }, '此画布还没有关联会话。新研究执行会在这里出现；旧会话可在会话菜单中明确关联。') : null,
                sessionFilter && filterProject?.lifecycle === 'deleted' ? h('div', { className: 'dsh-td-ws-note' }, '原画布已删除；会话保留。停止运行中的任务仍需单独操作。') : null,
                unavailableAssociations.map(item => h('div', { key: item.sessionId, className: 'dsh-td-ws-note',
                  'data-td-association-unavailable': item.sessionId },
                  renderAssociationSource(item), `会话 ${item.sessionId} 未在宿主列表中，可能已不可用。`,
                  h('button', { type: 'button', onClick: () => {
                    try { openHostSession?.(item.sessionId) } catch (error) { setSessionError(describeError(error)) }
                  } }, tWorkbench('openInHostSession')))),
                sessionError === null ? null : h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-session-error': '' }, sessionError),
                pinnedRows.length === 0 ? null : h('div', { className: 'dsh-td-ws-watermark', 'data-td-pinned-section': '' }, '置顶'),
                pinnedRows.map((session) => renderSession(session, false)),
                sessionFilter === '' && visibleRest.length === 0 && pinnedRows.length === 0
                  ? (searchQuery.trim() === '' ? h('div', { className: 'dsh-td-ws-empty', 'data-td-sessions-empty': '' }, tWorkbench('noSessions')) : null)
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
                searchQuery.trim() === '' || visibleRest.length > 0 || pinnedRows.length > 0 || visibleArchived.length > 0
                  ? null
                  : (content.status === 'ready' && contentItems.length === 0 && !content.hasMore && (sessionFilter === '' || associations.status === 'ready')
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
              ),
            ),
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

      // The web overlay disables ui-sidebar: slot declarations have exactly one
      // owner. Layout, sessions, workspace/account services and keyboard commands
      // remain native; only their sidebar presentation is replaced.
      ctx.slots.inject('sidebar', () => ctx.slots.register({
        name: 'sidebar', locale: WB_NS,
        children: {
          'sidebar.brand.mark': { kind: 'single', scope: 'root' },
          'sidebar.brand.name': { kind: 'single', scope: 'root' },
          'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
          'sidebar.panellist': { kind: 'list', scope: 'root' },
          'sidebar.workspaces': { kind: 'single', scope: 'root' },
          'sidebar.settings': { kind: 'single', scope: 'root' },
          'sidebar.footer.action': { kind: 'list', scope: 'root' },
        },
      }, CanvasSidebar))
      ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({
        name: 'sidebar.brand.mark', priority: -100,
      }, ({ size, omitTitle }) => h(BrandMark, { size, omitTitle })))
      ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({
        name: 'sidebar.brand.name', priority: -100,
      }, BrandName))
      ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({
        name: 'conversation.hero.brand.mark', priority: -100,
      }, ({ size = 44 } = {}) => h(BrandMark, { size })))

      // Rebrand any residual "DeepSeek Harness" product strings in upstream dsh
      // locale dictionaries (e.g. plugin manager safety note, office preview hint)
      // to Phytory without mutating upstream package files.
      ctx.effect(() => {
        const dicts = ctx.locale?.dicts
        if (!dicts || typeof dicts.values !== 'function') return undefined
        const patchDictionaries = () => {
          let changed = false
          for (const locales of dicts.values()) {
            if (!locales || typeof locales.entries !== 'function' || typeof locales.set !== 'function') continue
            for (const [localeId, entries] of locales.entries()) {
              if (!entries || typeof entries !== 'object') continue
              const replacement = String(localeId).toLowerCase().startsWith('zh') ? '禾络（Phytory）' : 'Phytory'
              let cloned = null
              for (const [key, val] of Object.entries(entries)) {
                if (typeof val === 'string' && /DeepSeek Harness/i.test(val)) {
                  if (!cloned) cloned = { ...entries }
                  cloned[key] = val.replace(/DeepSeek Harness/gi, replacement)
                }
              }
              if (cloned) {
                locales.set(localeId, cloned)
                changed = true
              }
            }
          }
          if (changed && typeof ctx.locale?.publish === 'function' && ctx.locale?.snapshot?.active) {
            ctx.locale.publish(ctx.locale.snapshot.active, false)
          }
        }
        try { patchDictionaries() } catch { /* best-effort */ }
        const timer = window.setTimeout(() => { try { patchDictionaries() } catch { /* ignore */ } }, 600)
        return () => { if (typeof clearTimeout === 'function') clearTimeout(timer) }
      }, 'dsh-thoughtdag: rebrand upstream locale copy')

      // Shadow dsh-client-ui-settings-models' DeepSeek Harness preview notice
      // with Phytory's own localized preview notice while reusing the same
      // durable ui-settings-general.welcomeNoticeVersion acknowledgement field.
      const WELCOME_NOTICE_SETTINGS_NS = 'ui-settings-general'
      const WELCOME_NOTICE_ACK_FIELD = 'welcomeNoticeVersion'
      const WELCOME_NOTICE_VERSION = '2026-09-28.1'
      const WELCOME_CSS_ID = 'dsh-thoughtdag/welcome-notice.css'
      if (typeof document !== 'undefined' && document.head && !document.head.querySelector(`style[data-plugin-css="${WELCOME_CSS_ID}"]`)) {
        const welcomeStyle = document.createElement('style')
        welcomeStyle.setAttribute('data-plugin', 'dsh-thoughtdag')
        welcomeStyle.setAttribute('data-plugin-css', WELCOME_CSS_ID)
        welcomeStyle.textContent = `
          dialog.dsh-td-welcome-dialog {
            width: min(580px, calc(100vw - 40px));
            max-height: calc(100vh - 40px);
            overflow-y: auto;
            box-sizing: border-box;
            margin: auto;
            padding: 28px;
            border-radius: 16px;
            border: 1px solid var(--dsw-alias-border-l2, #e5e2dc);
            background: var(--dsw-alias-bg-elevated, #ffffff);
            color: var(--dsw-alias-label-primary, #1f1f24);
            box-shadow: 0 24px 64px rgba(15, 23, 42, 0.22);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
          }
          dialog.dsh-td-welcome-dialog::backdrop {
            background: rgba(15, 23, 42, 0.42);
            backdrop-filter: blur(3px);
          }
          .dsh-td-welcome-head {
            display: flex;
            align-items: center;
            gap: 12px;
          }
          .dsh-td-welcome-head img {
            border-radius: 9px;
            flex: 0 0 auto;
          }
          .dsh-td-welcome-title {
            margin: 0;
            font-size: 20px;
            font-weight: 600;
            line-height: 28px;
            color: var(--dsw-alias-label-primary, #1f1f24);
            outline: none;
          }
          .dsh-td-welcome-copy {
            margin-top: 18px;
            font-size: 14px;
            line-height: 24px;
            color: var(--dsw-alias-label-secondary, #52525b);
          }
          .dsh-td-welcome-copy p { margin: 0; }
          .dsh-td-welcome-copy p + p { margin-top: 12px; }
          .dsh-td-welcome-error {
            margin: 14px 0 0;
            font-size: 13px;
            line-height: 20px;
            color: var(--dsw-alias-state-error-primary, #dc2626);
          }
          .dsh-td-welcome-actions {
            display: flex;
            justify-content: flex-end;
            margin-top: 24px;
          }
          .dsh-td-welcome-primary {
            min-width: 120px;
            height: 38px;
            padding: 0 20px;
            border: 0;
            border-radius: 10px;
            background: #1f5e4b;
            color: #ffffff;
            font-size: 14px;
            font-weight: 500;
            cursor: pointer;
            transition: background-color 140ms ease, opacity 140ms ease;
          }
          .dsh-td-welcome-primary:hover:not(:disabled) { background: #17493a; }
          .dsh-td-welcome-primary:disabled { opacity: 0.6; cursor: default; }
          @media (max-width: 560px) {
            dialog.dsh-td-welcome-dialog { padding: 22px; }
            .dsh-td-welcome-primary { width: 100%; }
          }
        `
        document.head.append(welcomeStyle)
      }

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
        return h('dialog', {
          ref: dialogRef,
          className: 'dsh-td-welcome-dialog',
          'data-phytory-welcome-notice': '',
          'aria-labelledby': 'phytory-welcome-notice-title',
          onCancel: (event) => { event.preventDefault() },
        },
          h('div', { className: 'dsh-td-welcome-head' },
            h(BrandMark, { size: 34 }),
            h('h2', {
              id: 'phytory-welcome-notice-title',
              ref: titleRef,
              className: 'dsh-td-welcome-title',
              tabIndex: -1,
            }, translate('welcomeTitle')),
          ),
          h('div', { className: 'dsh-td-welcome-copy' },
            paragraphs.map((paragraph, idx) => h('p', { key: idx }, paragraph)),
          ),
          state.error ? h('p', { className: 'dsh-td-welcome-error', role: 'alert' }, translate('welcomeError')) : null,
          h('div', { className: 'dsh-td-welcome-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-td-welcome-primary',
              disabled: saving,
              'data-phytory-welcome-continue': '',
              onClick: () => { void acknowledge() },
            }, translate('welcomeContinue')),
          ),
        )
      }

      if (!('dshDesktop' in globalThis)) {
        ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
          name: 'settings.onboarding',
          id: 'welcome-notice',
          order: -100,
          priority: -100,
          locale: WB_NS,
        }, PhytoryWelcomeNotice))
      }

      // ADR-0014 unified Model Connection (Layout A: top 2-tab switcher for Magpie
      // gateway + optional DeepSeek browser OAuth) across Desktop and Web.
      const MAGPIE_ROUTE_ID = 'magpie'
      const MAGPIE_DEFAULT_KEY_REF = 'MAGPIE_API_KEY'
      const MAGPIE_OWNED_KEY_REFS = new Set(['MAGPIE_API_KEY', 'MAGPIE_GATEWAY_KEY'])
      const MAGPIE_PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages']
      const MAGPIE_CREDENTIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
      const MAGPIE_PRINTABLE_ASCII_RE = /^[\x21-\x7E]+$/
      const MAGPIE_ENV_LINE_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
      const ACCOUNT_CLIENT_VERSION = '0.2.1-rc.2'
      const WAITING_ACCOUNT_PHASES = new Set(['initializing', 'waiting-browser', 'exchanging', 'committing'])

      const isPhytoryDesktop = () => Boolean(
        globalThis.phytoryDesktop || (typeof location !== 'undefined' && location.protocol === 'phytory-app:'),
      )
      const resolveAccountCallbackOrigin = () => {
        const streamBaseUrl = globalThis.__DSH_TRANSPORT__?.streamBaseUrl
        if (typeof streamBaseUrl === 'string' && streamBaseUrl.trim()) {
          try {
            const parsed = new URL(streamBaseUrl)
            if (
              parsed.protocol === 'http:' &&
              (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
            ) {
              return parsed.origin
            }
          } catch { /* fall through */ }
        }
        return typeof location !== 'undefined' && location.origin ? location.origin : 'http://127.0.0.1'
      }
      const buildAccountClientMeta = () => ({
        version: ACCOUNT_CLIENT_VERSION,
        locale: (typeof ctx.locale?.getSnapshot === 'function' ? ctx.locale.getSnapshot()?.active : null) || 'zh-CN',
        timezoneOffsetSeconds: -(new Date()).getTimezoneOffset() * 60,
      })
      const authorizeUrlWithTheme = (rawUrl) => {
        try {
          const parsed = new URL(rawUrl)
          const themeSvc = (typeof ctx.get === 'function' ? ctx.get('theme') : null) ?? ctx.theme
          const scheme = typeof themeSvc?.getTheme === 'function' ? themeSvc.getTheme()?.active?.colorScheme : 'light'
          parsed.searchParams.set('theme', scheme === 'dark' ? 'dark' : 'light')
          return parsed.href
        } catch {
          return rawUrl
        }
      }
      const normalizeMagpieBaseUrl = (raw) => {
        if (typeof raw !== 'string') return null
        const trimmed = raw.trim()
        if (!trimmed) return null
        try {
          const parsed = new URL(trimmed)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
          if (!parsed.host) return null
          return trimmed
        } catch {
          return null
        }
      }
      const validateMagpieApiKey = (raw) => {
        if (typeof raw !== 'string') return { ok: false, empty: true }
        const trimmed = raw.trim()
        if (!trimmed) return { ok: false, empty: true }
        if (!MAGPIE_PRINTABLE_ASCII_RE.test(trimmed)) return { ok: false, empty: false }
        if (MAGPIE_ENV_LINE_RE.test(trimmed)) return { ok: false, empty: false }
        if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
          return { ok: false, empty: false }
        }
        return { ok: true, value: trimmed }
      }
      const parseManualModelIds = (raw) => {
        if (typeof raw !== 'string' || !raw.trim()) return []
        const seen = new Set()
        const out = []
        for (const piece of raw.split(/[,\n]+/)) {
          const id = piece.trim()
          if (!id || seen.has(id)) continue
          seen.add(id)
          out.push(id)
        }
        return out
      }
      const mergeMagpieModels = ({ discovered = [], existingModels = [], manualIds = [] }) => {
        const existingById = new Map()
        for (const item of Array.isArray(existingModels) ? existingModels : []) {
          if (item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim()) {
            existingById.set(item.id.trim(), { ...item, id: item.id.trim() })
          }
        }
        if (manualIds.length > 0) {
          return manualIds.map((id) => existingById.get(id) ? { ...existingById.get(id) } : { id })
        }
        const merged = []
        const seen = new Set()
        for (const candidate of Array.isArray(discovered) ? discovered : []) {
          if (!candidate || typeof candidate !== 'object' || typeof candidate.id !== 'string') continue
          const id = candidate.id.trim()
          if (!id || seen.has(id)) continue
          seen.add(id)
          const base = {
            id,
            ...(typeof candidate.name === 'string' && candidate.name.trim() ? { name: candidate.name.trim() } : {}),
            ...(typeof candidate.contextWindow === 'number' && candidate.contextWindow > 0 ? { contextWindow: candidate.contextWindow } : {}),
            ...(typeof candidate.maxTokens === 'number' && candidate.maxTokens > 0 ? { maxTokens: candidate.maxTokens } : {}),
            ...(Array.isArray(candidate.inputModalities) && candidate.inputModalities.length > 0
              ? { input: [...candidate.inputModalities] }
              : {}),
          }
          const existing = existingById.get(id)
          merged.push(existing ? { ...base, ...existing, id } : base)
        }
        return merged
      }
      const emitModelConnectionChanged = () => {
        try {
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('phytory-model-connection-changed'))
          }
        } catch { /* ignore */ }
      }

      const MODEL_CONNECTION_CSS_ID = 'dsh-thoughtdag/model-connection.css'
      if (typeof document !== 'undefined' && document.head && typeof document.createElement === 'function' && !document.head.querySelector(`style[data-plugin-css="${MODEL_CONNECTION_CSS_ID}"]`)) {
        const mcStyle = document.createElement('style')
        mcStyle.setAttribute('data-plugin', 'dsh-thoughtdag')
        mcStyle.setAttribute('data-plugin-css', MODEL_CONNECTION_CSS_ID)
        mcStyle.textContent = `
          .dsh-td-mc-launcher{position:relative;width:100%}
          .dsh-td-mc-launcher button.dsh-td-mc-cta{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:36px;padding:0 12px;border:0;border-radius:6px;background:var(--td-accent,#1f5e4b);color:var(--td-on-accent,#ffffff);font-size:13px;font-weight:500;cursor:pointer;transition:background-color 140ms cubic-bezier(0.2,0,0,1)}
          .dsh-td-mc-launcher button.dsh-td-mc-cta:hover{background:var(--td-accent-hover,#17493a)}
          .dsh-td-mc-launcher button.dsh-td-mc-cta.is-rail{width:36px;height:36px;padding:0;margin:0 auto}
          .dsh-td-mc-launcher button.dsh-td-mc-status-btn{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:36px;padding:0 10px;border:1px solid var(--td-border-strong,#cbc8bc);border-radius:6px;background:var(--td-card,#ffffff);color:var(--td-ink,#18181b);font-size:12.5px;font-weight:500;cursor:pointer;transition:background-color 140ms cubic-bezier(0.2,0,0,1),border-color 140ms cubic-bezier(0.2,0,0,1)}
          .dsh-td-mc-launcher button.dsh-td-mc-status-btn:hover{background:var(--td-hover,#f2f1ec)}
          .dsh-td-mc-launcher button.dsh-td-mc-status-btn.is-rail{width:36px;height:36px;padding:0;justify-content:center;margin:0 auto;position:relative}
          .dsh-td-mc-status-main{display:flex;align-items:center;gap:7px;min-width:0;flex:1}
          .dsh-td-mc-status-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
          .dsh-td-mc-dot{width:7px;height:7px;border-radius:50%;background:var(--td-accent,#1f6e50);flex:none}
          .dsh-td-mc-launcher button.dsh-td-mc-status-btn.is-rail .dsh-td-mc-dot{position:absolute;top:6px;right:6px;width:6px;height:6px}
          .dsh-td-mc-micro{flex:none;padding:1px 5px;border-radius:4px;background:var(--td-badge-bg,#eef5f2);color:var(--td-badge-ink,#17493a);font:600 10px/14px "Geist Mono","SF Mono",ui-monospace,Menlo,monospace}
          .dsh-td-mc-menu{position:absolute;left:0;bottom:calc(100% + 6px);min-width:224px;width:100%;z-index:40;padding:4px;border:1px solid var(--td-line,#e4e2da);border-radius:8px;background:var(--td-card,#ffffff);color:var(--td-ink,#18181b);box-shadow:0 12px 32px rgba(24,24,27,0.14)}
          .dsh-td-mc-menu-head{padding:6px 8px;border-bottom:1px solid var(--td-line,#e4e2da);margin-bottom:4px;color:var(--td-faint,#71717a);font:600 11px/16px "Geist Mono","SF Mono",ui-monospace,Menlo,monospace}
          .dsh-td-mc-menu button.dsh-td-mc-menu-item{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:32px;padding:6px 8px;border:0;border-radius:6px;background:transparent;color:inherit;font-size:12.5px;text-align:left;cursor:pointer;transition:background-color 140ms ease}
          .dsh-td-mc-menu button.dsh-td-mc-menu-item:hover{background:var(--td-hover,#f2f1ec)}
          .dsh-td-mc-menu-left{display:flex;align-items:center;gap:8px;min-width:0}
          .dsh-td-mc-menu-sep{height:1px;margin:4px 2px;background:var(--td-line,#e4e2da)}
          .dsh-td-mc-pill{flex:none;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:500;background:var(--td-hover,#f2f1ec);color:var(--td-faint,#71717a)}
          .dsh-td-mc-pill.is-ok{background:var(--td-badge-bg,#eef5f2);color:var(--td-badge-ink,#17493a)}
          .dsh-td-mc-shortcut{color:var(--td-faint,#71717a);font:500 11px/1 "Geist Mono","SF Mono",ui-monospace,Menlo,monospace}
          dialog.dsh-td-mc-dialog{--mc-bg:#ffffff;--mc-paper:#f6f5f0;--mc-wash:#f2f1ec;--mc-control:#ffffff;--mc-control-hover:#f2f1ec;--mc-line:#e4e2da;--mc-line-strong:#cbc8bc;--mc-ink:#18181b;--mc-ink-muted:#52525b;--mc-ink-faint:#71717a;--mc-accent:#1f5e4b;--mc-accent-hover:#17493a;--mc-on-accent:#ffffff;--mc-accent-tint:#eef5f2;--mc-accent-line:#c6ddd4;--mc-accent-text:#17493a;--mc-ok:#1f6e50;--mc-danger:#a62626;--mc-danger-bg:#a62626;--mc-on-danger:#ffffff;--mc-danger-tint:#fdf2f2;--mc-danger-line:#e5b4b4;--mc-danger-text:#7f1d1d;--mc-danger-outline-bg:#ffffff;--mc-danger-outline-hover:#fdf2f2;--mc-track:#e9e7e0;color-scheme:light;width:min(504px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow-y:auto;box-sizing:border-box;margin:auto;padding:24px;border-radius:12px;border:1px solid var(--mc-line);background:var(--mc-bg);color:var(--mc-ink);box-shadow:0 24px 64px rgba(24,24,27,0.18);font:13px/1.55 "Geist","SF Pro Text",-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB",system-ui,sans-serif}
          dialog.dsh-td-mc-dialog::backdrop{background:rgba(24,24,27,0.30);backdrop-filter:blur(2px)}
          dialog.dsh-td-mc-dialog *{box-sizing:border-box}
          dialog.dsh-td-mc-dialog :is(button,input,select):focus-visible{outline:2px solid var(--mc-accent);outline-offset:2px}
          .dsh-td-mc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
          .dsh-td-mc-head-brand{display:flex;align-items:center;gap:10px}
          .dsh-td-mc-head-brand img{border-radius:6px;flex:none}
          .dsh-td-mc-title{margin:0;font-size:18px;font-weight:600;line-height:24px;letter-spacing:-0.015em;outline:none;color:var(--mc-ink)}
          .dsh-td-mc-sub{margin:6px 0 0;font-size:13px;line-height:20px;color:var(--mc-ink-muted)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--mc-ink-faint);cursor:pointer;flex:none;transition:background-color 140ms ease}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-close:hover{background:var(--mc-wash);color:var(--mc-ink)}
          .dsh-td-mc-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin:18px 0 16px;padding:4px;border-radius:8px;border:1px solid var(--mc-line);background:var(--mc-wash)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-tab{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--mc-ink-muted);font:500 13px/1 inherit;cursor:pointer;transition:background-color 140ms ease}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-tab:hover{color:var(--mc-ink)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-tab[aria-selected="true"]{background:var(--mc-control);color:var(--mc-ink);font-weight:600;box-shadow:0 1px 2px rgba(24,24,27,0.06)}
          .dsh-td-mc-tab-badge{padding:1px 5px;border-radius:4px;border:1px solid var(--mc-accent-line);background:var(--mc-accent-tint);color:var(--mc-accent-text);font-size:10.5px;font-weight:600}
          .dsh-td-mc-field{margin-bottom:14px}
          .dsh-td-mc-field-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
          .dsh-td-mc-label{display:block;font-size:13px;font-weight:600;color:var(--mc-ink)}
          .dsh-td-mc-stored{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:500;color:var(--mc-ok)}
          .dsh-td-mc-input-wrap{position:relative;display:flex;align-items:center}
          .dsh-td-mc-input,.dsh-td-mc-select{width:100%;height:36px;padding:0 11px;border:1px solid var(--mc-line-strong);border-radius:6px;background:var(--mc-control);color:var(--mc-ink);font:400 13px/20px "Geist Mono","SF Mono",ui-monospace,Menlo,monospace;font-variant-numeric:tabular-nums}
          .dsh-td-mc-select{font-family:inherit}
          .dsh-td-mc-input.has-eye{padding-right:36px}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-eye{position:absolute;right:4px;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--mc-ink-faint);cursor:pointer}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-eye:hover{color:var(--mc-ink);background:var(--mc-wash)}
          .dsh-td-mc-help{display:flex;align-items:flex-start;gap:6px;margin:6px 0 0;font-size:12px;line-height:18px;color:var(--mc-ink-muted)}
          .dsh-td-mc-help svg{margin-top:2px;flex:none;color:var(--mc-ink-faint)}
          .dsh-td-mc-adv{margin-bottom:14px;border:1px solid var(--mc-line);border-radius:6px;background:var(--mc-paper)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-adv-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:9px 11px;border:0;border-radius:6px;background:transparent;color:inherit;font-size:12.5px;font-weight:600;text-align:left;cursor:pointer}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-adv-toggle:hover{background:var(--mc-wash)}
          .dsh-td-mc-adv-left{display:inline-flex;align-items:center;gap:6px}
          .dsh-td-mc-adv-chevron{transition:transform 140ms ease;color:var(--mc-ink-muted)}
          .dsh-td-mc-adv-chevron.is-open{transform:rotate(90deg)}
          .dsh-td-mc-adv-summary{font:500 11.5px/16px "Geist Mono","SF Mono",ui-monospace,Menlo,monospace;color:var(--mc-ink-muted)}
          .dsh-td-mc-adv-body{padding:11px;border-top:1px solid var(--mc-line);background:var(--mc-control);border-radius:0 0 6px 6px;display:flex;flex-direction:column;gap:10px}
          .dsh-td-mc-adv-label{display:block;margin-bottom:4px;font-size:12px;font-weight:500;color:var(--mc-ink-muted)}
          .dsh-td-mc-note{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;padding:10px 12px;border-radius:6px;border:1px solid var(--mc-line);background:var(--mc-paper);color:var(--mc-ink-muted);font-size:12px;line-height:18px}
          .dsh-td-mc-note.is-ok{border-color:var(--mc-accent-line);background:var(--mc-accent-tint);color:var(--mc-accent-text)}
          .dsh-td-mc-note-left{display:flex;align-items:flex-start;gap:8px}
          .dsh-td-mc-alert{display:flex;align-items:flex-start;gap:8px;margin-bottom:14px;padding:10px 12px;border-radius:6px;border:1px solid var(--mc-danger-line);background:var(--mc-danger-tint);color:var(--mc-danger-text);font-size:12px;line-height:18px}
          .dsh-td-mc-confirm{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;padding:10px 12px;border-radius:6px;border:1px solid var(--mc-danger-line);background:var(--mc-danger-tint);color:var(--mc-danger-text);font-size:12px;line-height:18px}
          .dsh-td-mc-progress{margin-bottom:14px}
          .dsh-td-mc-progress-text{font-size:12px;color:var(--mc-ink-muted);margin-bottom:6px}
          .dsh-td-mc-progress-track{height:3px;width:100%;border-radius:999px;background:var(--mc-track);overflow:hidden}
          .dsh-td-mc-progress-bar{height:100%;width:42%;border-radius:999px;background:var(--mc-accent);animation:dshTdMcSlide 1.3s cubic-bezier(0.2,0,0,1) infinite}
          @keyframes dshTdMcSlide{0%{transform:translateX(-100%)}100%{transform:translateX(260%)}}
          .dsh-td-mc-card{padding:12px 14px;border:1px solid var(--mc-line);border-radius:8px;background:var(--mc-paper);margin-bottom:14px}
          .dsh-td-mc-card-title{font-size:13px;font-weight:600;margin:0 0 4px;color:var(--mc-ink)}
          .dsh-td-mc-card-copy{font-size:12px;line-height:19px;color:var(--mc-ink-muted);margin:0}
          .dsh-td-mc-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border:1px solid var(--mc-line);border-radius:8px;background:var(--mc-control);margin-bottom:14px}
          .dsh-td-mc-link-row{display:flex;align-items:center;gap:8px;margin-top:10px}
          .dsh-td-mc-link-row .dsh-td-mc-input{height:32px;font-size:11.5px;background:var(--mc-control);color:var(--mc-ink);border-color:var(--mc-line-strong)}
          .dsh-td-mc-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:18px;padding-top:4px}
          .dsh-td-mc-foot-left,.dsh-td-mc-foot-right{display:flex;align-items:center;gap:10px}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:0 14px;border:1px solid var(--mc-line-strong);border-radius:6px;background:var(--mc-control);color:var(--mc-ink);font-size:13px;font-weight:500;cursor:pointer;transition:background-color 140ms ease,border-color 140ms ease}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn:hover:not(:disabled){background:var(--mc-control-hover)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn:disabled{opacity:.55;cursor:default}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-sm{min-height:30px;padding:0 10px;font-size:12px}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-primary{border-color:var(--mc-accent);background:var(--mc-accent);color:var(--mc-on-accent)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-primary:hover:not(:disabled){border-color:var(--mc-accent-hover);background:var(--mc-accent-hover)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-danger{border-color:var(--mc-danger-bg);background:var(--mc-danger-bg);color:var(--mc-on-danger)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-danger-outline{border-color:var(--mc-danger-line);background:var(--mc-danger-outline-bg);color:var(--mc-danger)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-btn.is-danger-outline:hover:not(:disabled){border-color:var(--mc-danger);background:var(--mc-danger-outline-hover)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-ghost{padding:6px 4px;border:0;background:transparent;color:var(--mc-ink-muted);font-size:13px;font-weight:500;cursor:pointer}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-ghost:hover{color:var(--mc-ink)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-ghost.is-danger{color:var(--mc-danger)}
          dialog.dsh-td-mc-dialog button.dsh-td-mc-ghost.is-danger:hover{text-decoration:underline}
          [data-ds-dark-theme] dialog.dsh-td-mc-dialog{--mc-bg:#202024;--mc-paper:#18181b;--mc-wash:#27272a;--mc-control:#18181b;--mc-control-hover:#27272a;--mc-line:#2e2e32;--mc-line-strong:#46464c;--mc-ink:#f4f4f5;--mc-ink-muted:#a1a1aa;--mc-ink-faint:#a1a1aa;--mc-accent:#22c58b;--mc-accent-hover:#38d69d;--mc-on-accent:#04150f;--mc-accent-tint:#122a24;--mc-accent-line:#1f4f41;--mc-accent-text:#38d69d;--mc-ok:#22c58b;--mc-danger:#ef6b6b;--mc-danger-bg:#dc2626;--mc-on-danger:#ffffff;--mc-danger-tint:#2b1518;--mc-danger-line:#5c262c;--mc-danger-text:#fca5a5;--mc-danger-outline-bg:#2b1518;--mc-danger-outline-hover:#3a1c20;--mc-track:#2e2e32;color-scheme:dark;box-shadow:0 24px 64px rgba(0,0,0,0.48)}
          [data-ds-dark-theme] dialog.dsh-td-mc-dialog::backdrop{background:rgba(0,0,0,0.58)}
          [data-phytory-theme="precision-dark"] dialog.dsh-td-mc-dialog{--mc-bg:#101720;--mc-paper:#0a0f14;--mc-wash:#16202c;--mc-control:#16202c;--mc-control-hover:#1e2b3b;--mc-line:#233142;--mc-line-strong:#33475e;--mc-ink:#eef4f8;--mc-ink-muted:#9fb0c3;--mc-ink-faint:#73879c;--mc-accent:#22c58b;--mc-accent-hover:#38d69d;--mc-on-accent:#04150f;--mc-accent-tint:#122a24;--mc-accent-line:#1f4f41;--mc-accent-text:#38d69d;--mc-ok:#22c58b;--mc-danger:#ef6b6b;--mc-danger-bg:#dc2626;--mc-on-danger:#ffffff;--mc-danger-tint:#2b1518;--mc-danger-line:#5c262c;--mc-danger-text:#fca5a5;--mc-danger-outline-bg:#2b1518;--mc-danger-outline-hover:#3a1c20;--mc-track:#233142;color-scheme:dark;box-shadow:0 24px 64px rgba(0,0,0,0.52)}
          [data-phytory-theme="precision-dark"] dialog.dsh-td-mc-dialog::backdrop{background:rgba(4,8,14,0.62)}
          [data-phytory-theme="command-dark"] dialog.dsh-td-mc-dialog{--mc-bg:#091527;--mc-paper:#050c17;--mc-wash:#0f2038;--mc-control:#0f2038;--mc-control-hover:#162b4a;--mc-line:#1b3252;--mc-line-strong:#2a4a73;--mc-ink:#f1f6fb;--mc-ink-muted:#9eb4cc;--mc-ink-faint:#718aa8;--mc-accent:#2ee68a;--mc-accent-hover:#56f0a2;--mc-on-accent:#03160f;--mc-accent-tint:#0c2b26;--mc-accent-line:#1d5e4b;--mc-accent-text:#56f0a2;--mc-ok:#2ee68a;--mc-danger:#f87171;--mc-danger-bg:#dc2626;--mc-on-danger:#ffffff;--mc-danger-tint:#2e1419;--mc-danger-line:#632630;--mc-danger-text:#fca5a5;--mc-danger-outline-bg:#2e1419;--mc-danger-outline-hover:#3f1b22;--mc-track:#1b3252;color-scheme:dark;box-shadow:0 24px 64px rgba(0,0,0,0.58)}
          [data-phytory-theme="command-dark"] dialog.dsh-td-mc-dialog::backdrop{background:rgba(2,6,14,0.68)}
          @media(prefers-reduced-motion:reduce){.dsh-td-mc-cta,.dsh-td-mc-status-btn,.dsh-td-mc-menu-item,.dsh-td-mc-close,.dsh-td-mc-tab,.dsh-td-mc-adv-chevron,.dsh-td-mc-btn{transition:none!important}.dsh-td-mc-progress-bar{animation:none!important;width:100%;transform:none;opacity:.5}}
        `
        document.head.append(mcStyle)
      }

      const McIcon = ({ name, size = 15 }) => {
        const paths = {
          key: 'M15 7a4 4 0 1 1-7.75 1.38L3 12.63V16h3.37l1.25-1.25M15 7l4 4m-2-2l-2 2',
          user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM5 20a7 7 0 0 1 14 0',
          sliders: 'M4 7h16M4 17h16M8 4v6M16 14v6',
          close: 'M6 18L18 6M6 6l12 12',
          eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z',
          lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
          chevronRight: 'M9 5l7 7-7 7',
          chevronUp: 'M7 14l5-5 5 5',
          info: 'M12 10v6m0-9h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
          external: 'M14 5h5v5m0-5L10 14M19 14v5H5V5h5',
        }
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: paths[name] ?? paths.key }),
        name === 'eye' ? h('circle', { cx: 12, cy: 12, r: 3 }) : null)
      }

      const createModelConnectionController = () => {
        let state = {
          loaded: false,
          writable: true,
          modalOpen: false,
          modalTab: 'magpie',
          onboardingActive: false,
          hasAnyAvailableModel: false,
          magpie: {
            connected: false,
            baseURL: '',
            api: 'openai-completions',
            apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
            keyConfigured: false,
            models: [],
            rawProfile: null,
            revision: undefined,
            allProviders: {},
          },
          agentDefaultRevision: undefined,
          deepseek: {
            available: Boolean(remoteAccountSvc),
            view: null,
            signedIn: false,
            profileLabel: null,
            startError: null,
          },
        }
        const listeners = new Set()
        const publish = (patch) => {
          state = typeof patch === 'function' ? patch(state) : { ...state, ...patch }
          for (const listener of listeners) {
            try { listener() } catch { /* isolate subscriber errors */ }
          }
        }
        let refreshSeq = 0
        let pendingPopup = null
        let trackedAttemptId = null
        let openedAttemptId = null
        let accountStreamDispose = null
        let accountStreamStarted = false
        let profileSeq = 0

        const closePendingPopup = () => {
          try { pendingPopup?.close?.() } catch { /* ignore */ }
          pendingPopup = null
        }

        const handleAttemptNavigation = (view) => {
          const attempt = view?.attempt
          if (!attempt) return
          if (attempt.id !== trackedAttemptId) return
          if (attempt.phase === 'failed' || attempt.phase === 'expired' || attempt.phase === 'cancelled') {
            closePendingPopup()
            trackedAttemptId = null
            openedAttemptId = null
            return
          }
          if (attempt.phase === 'succeeded') {
            if (openedAttemptId !== attempt.id) closePendingPopup()
            pendingPopup = null
            trackedAttemptId = null
            openedAttemptId = null
            return
          }
          if (attempt.authorizeUrl && openedAttemptId !== attempt.id) {
            openedAttemptId = attempt.id
            const targetUrl = authorizeUrlWithTheme(attempt.authorizeUrl)
            if (pendingPopup && !pendingPopup.closed) {
              try {
                pendingPopup.location.replace(targetUrl)
              } catch {
                try { window.open?.(targetUrl, '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
              }
            } else {
              try { window.open?.(targetUrl, '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
            }
          }
        }

        const refreshDeepSeekProfile = async () => {
          if (!remoteAccountSvc || typeof remoteAccountSvc.getProfile !== 'function') return
          const seq = ++profileSeq
          try {
            const res = await remoteAccountSvc.getProfile(buildAccountClientMeta())
            if (seq !== profileSeq) return
            if (res?.ok && res.value?.status === 'ready') {
              const label = res.value.value?.name || res.value.value?.contact || null
              publish(prev => ({
                ...prev,
                deepseek: { ...prev.deepseek, profileLabel: label },
              }))
            }
          } catch { /* best-effort profile read */ }
        }

        const applyAccountView = (view, { fromStream = false } = {}) => {
          if (!view || typeof view !== 'object') return
          const prevView = state.deepseek.view
          const wasSignedIn = prevView?.status === 'credential-stored'
          const nowSignedIn = view.status === 'credential-stored'
          const newlySucceeded = nowSignedIn && view.attempt?.phase === 'succeeded' && prevView?.attempt?.phase !== 'succeeded'
          handleAttemptNavigation(view)
          publish(prev => ({
            ...prev,
            hasAnyAvailableModel: prev.hasAnyAvailableModel || nowSignedIn,
            deepseek: {
              ...prev.deepseek,
              available: true,
              view,
              signedIn: nowSignedIn,
              profileLabel: nowSignedIn ? prev.deepseek.profileLabel : null,
              startError: WAITING_ACCOUNT_PHASES.has(view.attempt?.phase) ? null : prev.deepseek.startError,
            },
          }))
          if (nowSignedIn && (!wasSignedIn || !state.deepseek.profileLabel)) {
            void refreshDeepSeekProfile()
          }
          if (newlySucceeded) {
            void (async () => {
              try {
                if (typeof remoteSessionSvc?.initializeDefaultModel === 'function') {
                  await remoteSessionSvc.initializeDefaultModel()
                }
              } catch { /* best-effort */ }
              await refresh()
              emitModelConnectionChanged()
            })()
          } else if (fromStream && wasSignedIn !== nowSignedIn) {
            void refresh()
            emitModelConnectionChanged()
          }
        }

        const startAccountStream = () => {
          if (accountStreamStarted || !remoteAccountSvc) return
          accountStreamStarted = true
          publish(prev => ({ ...prev, deepseek: { ...prev.deepseek, available: true } }))
          if (typeof ctx.remote?.$stream === 'function' && typeof remoteAccountSvc.watch === 'function') {
            const stream = ctx.remote.$stream({
              name: 'phytory-account',
              open: (signal) => remoteAccountSvc.watch(signal),
              ended: () => new Error('account stream ended'),
            })
            let stopped = false
            accountStreamDispose = () => {
              stopped = true
              try { return stream.dispose() } catch { return undefined }
            }
            void (async () => {
              try {
                for await (const frame of stream) {
                  if (stopped) break
                  applyAccountView(frame.value, { fromStream: true })
                  try { frame.accept() } catch { /* ignore */ }
                }
              } catch { /* stream ended or unavailable */ }
            })()
          } else if (typeof remoteAccountSvc.getState === 'function') {
            void remoteAccountSvc.getState().then((res) => {
              if (res?.ok && res.value) applyAccountView(res.value)
            }).catch(() => {})
          }
        }

        const refresh = async () => {
          const seq = ++refreshSeq
          let writable = true
          let magpieState = {
            connected: false,
            baseURL: '',
            api: 'openai-completions',
            apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
            keyConfigured: false,
            models: [],
            rawProfile: null,
            revision: undefined,
            allProviders: {},
          }
          let agentDefaultRevision
          let hasAnyModel = false

          try {
            if (remoteSettingsSvc && typeof remoteSettingsSvc.describe === 'function') {
              const desc = await remoteSettingsSvc.describe()
              if (desc?.ok && desc.value) {
                writable = desc.value.writable !== false
                const namespaces = Array.isArray(desc.value.namespaces) ? desc.value.namespaces : []
                const piNs = namespaces.find(ns => ns?.ns === 'llm-pi-ai')
                const defaultNs = namespaces.find(ns => ns?.ns === 'agent-default-model')
                agentDefaultRevision = defaultNs?.revision
                const providers = (piNs?.value && typeof piNs.value === 'object' && piNs.value.providers && typeof piNs.value.providers === 'object')
                  ? piNs.value.providers
                  : {}
                const rawMagpie = providers[MAGPIE_ROUTE_ID]
                if (rawMagpie && typeof rawMagpie === 'object') {
                  const apiKeyEnv = typeof rawMagpie.apiKeyEnv === 'string' && MAGPIE_CREDENTIAL_REF_RE.test(rawMagpie.apiKeyEnv.trim())
                    ? rawMagpie.apiKeyEnv.trim()
                    : MAGPIE_DEFAULT_KEY_REF
                  const models = Array.isArray(rawMagpie.models) ? rawMagpie.models : []
                  const baseURL = typeof rawMagpie.baseURL === 'string' ? rawMagpie.baseURL.trim() : ''
                  const api = typeof rawMagpie.api === 'string' && MAGPIE_PROTOCOLS.includes(rawMagpie.api)
                    ? rawMagpie.api
                    : 'openai-completions'
                  magpieState = {
                    connected: Boolean(baseURL && models.length > 0),
                    baseURL,
                    api,
                    apiKeyEnv,
                    keyConfigured: false,
                    models,
                    rawProfile: rawMagpie,
                    revision: piNs?.revision,
                    allProviders: providers,
                  }
                } else {
                  magpieState.revision = piNs?.revision
                  magpieState.allProviders = providers
                }
              }
            }
          } catch { /* best-effort settings read */ }

          try {
            if (remoteCredentialsSvc && typeof remoteCredentialsSvc.describe === 'function') {
              const refToCheck = magpieState.apiKeyEnv || MAGPIE_DEFAULT_KEY_REF
              const credRes = await remoteCredentialsSvc.describe([refToCheck])
              if (credRes?.ok && credRes.value && credRes.value[refToCheck]) {
                magpieState.keyConfigured = Boolean(credRes.value[refToCheck].configured)
              }
            }
          } catch { /* best-effort credential describe */ }

          try {
            const catalog = await canvasExecution.getModelCatalog()
            if (Array.isArray(catalog?.models) && catalog.models.length > 0) {
              hasAnyModel = true
            }
          } catch { /* best-effort catalog check */ }

          if (remoteAccountSvc && !state.deepseek.view && typeof remoteAccountSvc.getState === 'function') {
            try {
              const accRes = await remoteAccountSvc.getState()
              if (accRes?.ok && accRes.value) {
                applyAccountView(accRes.value)
              }
            } catch { /* ignore */ }
          }

          if (seq !== refreshSeq) return
          const dsSignedIn = Boolean(state.deepseek.signedIn)
          publish(prev => ({
            ...prev,
            loaded: true,
            writable,
            hasAnyAvailableModel: hasAnyModel || magpieState.connected || dsSignedIn,
            magpie: magpieState,
            agentDefaultRevision,
            deepseek: {
              ...prev.deepseek,
              available: Boolean(remoteAccountSvc),
            },
          }))
        }

        const saveMagpie = async ({ baseURL, apiKeyDraft, api, manualModelsText, forceRefresh = false }) => {
          const normalizedUrl = normalizeMagpieBaseUrl(baseURL)
          if (!normalizedUrl) return { ok: false, errorKey: 'mcErrUrlRequired' }
          if (!remoteSettingsSvc || typeof remoteSettingsSvc.describe !== 'function' || typeof remoteSettingsSvc.mutate !== 'function') {
            return { ok: false, errorKey: 'mcErrSettingsUnavailable' }
          }

          const hasKeyDraft = typeof apiKeyDraft === 'string' && apiKeyDraft.trim().length > 0
          let validatedKey = null
          if (hasKeyDraft) {
            const check = validateMagpieApiKey(apiKeyDraft)
            if (!check.ok) return { ok: false, errorKey: 'mcErrKeyInvalid' }
            validatedKey = check.value
          } else if (!state.magpie.keyConfigured) {
            return { ok: false, errorKey: 'mcErrKeyRequired' }
          }

          // Fresh settings & model catalog snapshot before mutating
          await refresh()
          if (!state.writable) return { ok: false, errorKey: 'mcErrReadOnly' }
          const catalogBefore = await canvasExecution.getModelCatalog().catch(() => ({ models: [] }))
          const hadAnyModelBefore = Array.isArray(catalogBefore?.models) && catalogBefore.models.length > 0

          const selectedApi = MAGPIE_PROTOCOLS.includes(api) ? api : 'openai-completions'
          const manualIds = parseManualModelIds(manualModelsText)
          const existingProfile = state.magpie.rawProfile && typeof state.magpie.rawProfile === 'object'
            ? state.magpie.rawProfile
            : null
          const existingModels = Array.isArray(existingProfile?.models) ? existingProfile.models : []
          const keyRef = (typeof existingProfile?.apiKeyEnv === 'string' && MAGPIE_CREDENTIAL_REF_RE.test(existingProfile.apiKeyEnv.trim()))
            ? existingProfile.apiKeyEnv.trim()
            : MAGPIE_DEFAULT_KEY_REF

          let finalModels = []
          if (manualIds.length > 0 && !forceRefresh) {
            finalModels = mergeMagpieModels({ existingModels, manualIds })
          } else {
            if (!remoteLlmSvc || typeof remoteLlmSvc.discoverModels !== 'function') {
              if (existingModels.length > 0 && !forceRefresh) {
                finalModels = existingModels
              } else {
                return { ok: false, discoverFailed: true, errorKey: 'mcErrDiscoverEmpty' }
              }
            } else {
              const probeRequest = {
                ...(existingProfile ? { provider: MAGPIE_ROUTE_ID } : {}),
                baseURL: normalizedUrl,
                api: selectedApi,
                ...(validatedKey ? { apiKey: validatedKey } : {}),
              }
              let discoveredRes
              try {
                discoveredRes = await remoteLlmSvc.discoverModels('llm-pi-ai', probeRequest)
              } catch (error) {
                return { ok: false, discoverFailed: true, errorDetail: describeError(error) }
              }
              if (!discoveredRes?.ok) {
                return {
                  ok: false,
                  discoverFailed: true,
                  errorDetail: discoveredRes?.error?.message || describeError(discoveredRes?.error || 'discovery failed'),
                }
              }
              const discovered = Array.isArray(discoveredRes.value) ? discoveredRes.value : []
              if (discovered.length === 0) {
                return { ok: false, discoverFailed: true, errorKey: 'mcErrDiscoverEmpty' }
              }
              finalModels = mergeMagpieModels({ discovered, existingModels })
            }
          }

          if (finalModels.length === 0) {
            return { ok: false, discoverFailed: true, errorKey: 'mcErrDiscoverEmpty' }
          }

          const nextProfile = {
            ...(existingProfile ? { ...existingProfile } : {}),
            displayName: (typeof existingProfile?.displayName === 'string' && existingProfile.displayName.trim())
              ? existingProfile.displayName.trim()
              : 'Magpie',
            apiKeyEnv: keyRef,
            api: selectedApi,
            baseURL: normalizedUrl,
            models: finalModels,
          }

          const mutateRes = await remoteSettingsSvc.mutate(
            'llm-pi-ai',
            [{ op: 'set', path: ['providers', MAGPIE_ROUTE_ID], value: nextProfile }],
            state.magpie.revision,
          )
          if (!mutateRes?.ok) {
            return {
              ok: false,
              errorDetail: mutateRes?.error?.message || describeError(mutateRes?.error || 'settings mutate failed'),
            }
          }

          if (validatedKey) {
            if (!remoteCredentialsSvc || typeof remoteCredentialsSvc.set !== 'function') {
              return { ok: false, errorKey: 'mcErrSettingsUnavailable' }
            }
            const credRes = await remoteCredentialsSvc.set(keyRef, validatedKey)
            if (!credRes?.ok) {
              return {
                ok: false,
                errorDetail: credRes?.error?.message || describeError(credRes?.error || 'credentials set failed'),
              }
            }
          }

          // Auto-select first Magpie model as host default only when host had zero available models before.
          if (!hadAnyModelBefore && finalModels[0]?.id && state.agentDefaultRevision !== undefined) {
            try {
              await remoteSettingsSvc.mutate(
                'agent-default-model',
                [
                  { op: 'set', path: ['provider'], value: MAGPIE_ROUTE_ID },
                  { op: 'set', path: ['model'], value: finalModels[0].id },
                  { op: 'unset', path: ['reasoningEffort'] },
                ],
                state.agentDefaultRevision,
              )
            } catch { /* best-effort default selection */ }
          }

          await refresh()
          emitModelConnectionChanged()
          return { ok: true, modelCount: finalModels.length }
        }

        const disconnectMagpie = async () => {
          if (!remoteSettingsSvc || typeof remoteSettingsSvc.mutate !== 'function') {
            return { ok: false, errorKey: 'mcErrSettingsUnavailable' }
          }
          await refresh()
          const keyRef = state.magpie.apiKeyEnv || MAGPIE_DEFAULT_KEY_REF
          const providers = state.magpie.allProviders || {}
          const sharedWithSibling = Object.entries(providers).some(([routeId, profile]) =>
            routeId !== MAGPIE_ROUTE_ID && profile && typeof profile === 'object' && profile.apiKeyEnv === keyRef,
          )
          const res = await remoteSettingsSvc.mutate(
            'llm-pi-ai',
            [{ op: 'unset', path: ['providers', MAGPIE_ROUTE_ID] }],
            state.magpie.revision,
          )
          if (!res?.ok) {
            return { ok: false, errorDetail: res?.error?.message || describeError(res?.error || 'disconnect failed') }
          }
          if (MAGPIE_OWNED_KEY_REFS.has(keyRef) && !sharedWithSibling && typeof remoteCredentialsSvc?.unset === 'function') {
            try { await remoteCredentialsSvc.unset(keyRef) } catch { /* best-effort credential cleanup */ }
          }
          await refresh()
          emitModelConnectionChanged()
          return { ok: true }
        }

        const startDeepSeekSignIn = async () => {
          if (!remoteAccountSvc || typeof remoteAccountSvc.startSignIn !== 'function') {
            publish(prev => ({
              ...prev,
              deepseek: { ...prev.deepseek, available: false, startError: 'unavailable' },
            }))
            return { ok: false }
          }
          publish(prev => ({
            ...prev,
            deepseek: { ...prev.deepseek, startError: null },
          }))
          closePendingPopup()
          trackedAttemptId = null
          openedAttemptId = null
          if (!isPhytoryDesktop() && typeof window !== 'undefined' && typeof window.open === 'function') {
            try {
              pendingPopup = window.open('about:blank', '_blank')
              if (pendingPopup) pendingPopup.opener = null
            } catch { pendingPopup = null }
          }
          try {
            const res = await remoteAccountSvc.startSignIn(
              buildAccountClientMeta(),
              resolveAccountCallbackOrigin(),
              'web',
            )
            if (!res?.ok || !res.value) {
              closePendingPopup()
              publish(prev => ({
                ...prev,
                deepseek: { ...prev.deepseek, startError: res?.error?.message || 'failed' },
              }))
              return { ok: false }
            }
            trackedAttemptId = res.value.attempt?.id ?? null
            applyAccountView(res.value)
            return { ok: true, view: res.value }
          } catch (error) {
            closePendingPopup()
            publish(prev => ({
              ...prev,
              deepseek: { ...prev.deepseek, startError: describeError(error) },
            }))
            return { ok: false }
          }
        }

        const cancelDeepSeekSignIn = async (attemptId) => {
          closePendingPopup()
          trackedAttemptId = null
          openedAttemptId = null
          const targetId = attemptId || state.deepseek.view?.attempt?.id
          if (!targetId || !remoteAccountSvc || typeof remoteAccountSvc.cancelSignIn !== 'function') return
          try {
            const res = await remoteAccountSvc.cancelSignIn(targetId)
            if (res?.ok && res.value) applyAccountView(res.value)
          } catch { /* ignore */ }
        }

        const checkRunningAccountTasks = async () => {
          if (!remoteAccountSvc || typeof remoteAccountSvc.hasRunningAccountTasks !== 'function') return false
          try {
            const res = await remoteAccountSvc.hasRunningAccountTasks()
            return Boolean(res?.ok && res.value)
          } catch {
            return false
          }
        }

        const signOutDeepSeek = async () => {
          if (!remoteAccountSvc || typeof remoteAccountSvc.signOut !== 'function') return { ok: false }
          try {
            const res = await remoteAccountSvc.signOut(buildAccountClientMeta())
            if (!res?.ok) return { ok: false, errorDetail: res?.error?.message }
            if (res.value) applyAccountView(res.value)
            await refresh()
            emitModelConnectionChanged()
            return { ok: true }
          } catch (error) {
            return { ok: false, errorDetail: describeError(error) }
          }
        }

        const openModal = (options = {}) => {
          const tab = options?.tab === 'deepseek' ? 'deepseek' : 'magpie'
          publish(prev => ({
            ...prev,
            modalOpen: true,
            modalTab: tab,
          }))
          void refresh()
          return true
        }

        const closeModal = () => {
          const attempt = state.deepseek.view?.attempt
          if (attempt?.id && WAITING_ACCOUNT_PHASES.has(attempt.phase)) {
            void cancelDeepSeekSignIn(attempt.id)
          }
          publish(prev => ({ ...prev, modalOpen: false }))
        }

        const setModalTab = (tab) => {
          publish(prev => ({ ...prev, modalTab: tab === 'deepseek' ? 'deepseek' : 'magpie' }))
        }

        const setOnboardingActive = (active) => {
          if (state.onboardingActive !== active) {
            publish(prev => ({ ...prev, onboardingActive: active }))
          }
        }

        return {
          getSnapshot: () => state,
          subscribe: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          refresh,
          startAccountStream,
          saveMagpie,
          disconnectMagpie,
          startDeepSeekSignIn,
          cancelDeepSeekSignIn,
          checkRunningAccountTasks,
          signOutDeepSeek,
          openModal,
          closeModal,
          setModalTab,
          setOnboardingActive,
          dispose: () => {
            closePendingPopup()
            accountStreamDispose?.()
            accountStreamDispose = null
          },
        }
      }

      const modelConnection = createModelConnectionController()
      openModelConnectionModal = (options) => modelConnection.openModal(options)
      readModelConnectionSummary = () => {
        const snap = modelConnection.getSnapshot()
        return {
          loaded: snap.loaded,
          hasAnyAvailableModel: snap.hasAnyAvailableModel,
          magpie: {
            connected: snap.magpie.connected,
            baseURL: snap.magpie.baseURL,
            api: snap.magpie.api,
            modelCount: snap.magpie.models.length,
            keyConfigured: snap.magpie.keyConfigured,
          },
          deepseek: {
            available: snap.deepseek.available,
            signedIn: snap.deepseek.signedIn,
            label: snap.deepseek.profileLabel,
          },
        }
      }
      onRemoteConnectionServicesChanged = () => { void modelConnection.refresh() }
      onRemoteAccountServiceReady = () => {
        modelConnection.startAccountStream()
        void modelConnection.refresh()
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

      const useModelConnection = () => {
        const [snap, setSnap] = React.useState(() => modelConnection.getSnapshot())
        React.useEffect(() => {
          setSnap(modelConnection.getSnapshot())
          return modelConnection.subscribe(() => setSnap(modelConnection.getSnapshot()))
        }, [])
        return snap
      }

      const PhytoryModelConnectionDialog = ({
        visible,
        onboarding = false,
        initialTab = 'magpie',
        onClose,
        onConnected,
        t,
      }) => {
        const translate = typeof t === 'function' ? t : tWorkbench
        const mc = useModelConnection()
        const dialogRef = React.useRef(null)
        const titleRef = React.useRef(null)
        const [activeTab, setActiveTab] = React.useState(initialTab)
        const [baseURL, setBaseURL] = React.useState(() => mc.magpie.baseURL || 'http://127.0.0.1:3425/v1')
        const [keyDraft, setKeyDraft] = React.useState('')
        const [showSecret, setShowSecret] = React.useState(false)
        const [protocol, setProtocol] = React.useState(() => mc.magpie.api || 'openai-completions')
        const [manualModelsText, setManualModelsText] = React.useState('')
        const [advancedOpen, setAdvancedOpen] = React.useState(false)
        const [busy, setBusy] = React.useState(false)
        const [refreshingModels, setRefreshingModels] = React.useState(false)
        const [errorMsg, setErrorMsg] = React.useState(null)
        const [confirmDisconnect, setConfirmDisconnect] = React.useState(false)
        const [copiedLink, setCopiedLink] = React.useState(false)
        const [signOutPrompt, setSignOutPrompt] = React.useState(null)
        const prevVisibleRef = React.useRef(false)
        const prevSignedInRef = React.useRef(mc.deepseek.signedIn)

        React.useEffect(() => {
          if (visible && !prevVisibleRef.current) {
            setActiveTab(onboarding ? 'magpie' : (mc.modalTab || initialTab || 'magpie'))
            setBaseURL(mc.magpie.baseURL || 'http://127.0.0.1:3425/v1')
            setKeyDraft('')
            setShowSecret(false)
            setProtocol(mc.magpie.api || 'openai-completions')
            setManualModelsText('')
            setAdvancedOpen(false)
            setErrorMsg(null)
            setConfirmDisconnect(false)
            setSignOutPrompt(null)
          }
          prevVisibleRef.current = visible
        }, [visible, onboarding, initialTab, mc.modalTab, mc.magpie.baseURL, mc.magpie.api])

        React.useEffect(() => {
          if (!onboarding && visible && mc.modalTab && mc.modalTab !== activeTab) {
            setActiveTab(mc.modalTab)
          }
        }, [mc.modalTab, onboarding, visible])

        React.useEffect(() => {
          const wasSignedIn = prevSignedInRef.current
          prevSignedInRef.current = mc.deepseek.signedIn
          if (visible && !wasSignedIn && mc.deepseek.signedIn) {
            onConnected?.('deepseek')
          }
        }, [visible, mc.deepseek.signedIn, onConnected])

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

        const switchTab = (next) => {
          setActiveTab(next)
          setErrorMsg(null)
          setConfirmDisconnect(false)
          setSignOutPrompt(null)
          if (!onboarding) modelConnection.setModalTab(next)
        }

        const handleClose = () => {
          const attempt = mc.deepseek.view?.attempt
          if (attempt?.id && WAITING_ACCOUNT_PHASES.has(attempt.phase)) {
            void modelConnection.cancelDeepSeekSignIn(attempt.id)
          }
          onClose?.()
        }

        const formatMagpieError = (result) => {
          if (result.discoverFailed) {
            const detail = result.errorKey
              ? translate(result.errorKey)
              : `${translate('mcErrDiscoverPrefix')}${result.errorDetail || ''} ${translate('mcErrDiscoverFallback')}`.trim()
            return detail
          }
          if (result.errorKey) return translate(result.errorKey)
          return result.errorDetail || translate('mcErrSettingsUnavailable')
        }

        const submitMagpie = async ({ forceRefresh = false } = {}) => {
          if (busy || refreshingModels) return
          if (forceRefresh) setRefreshingModels(true)
          else setBusy(true)
          setErrorMsg(null)
          try {
            const res = await modelConnection.saveMagpie({
              baseURL,
              apiKeyDraft: keyDraft,
              api: protocol,
              manualModelsText,
              forceRefresh,
            })
            if (!res.ok) {
              if (res.discoverFailed) setAdvancedOpen(true)
              setErrorMsg(formatMagpieError(res))
              return
            }
            setKeyDraft('')
            setShowSecret(false)
            if (!forceRefresh) {
              onConnected?.('magpie')
            }
          } finally {
            setBusy(false)
            setRefreshingModels(false)
          }
        }

        const handleDisconnectMagpie = async () => {
          if (busy) return
          setBusy(true)
          setErrorMsg(null)
          try {
            const res = await modelConnection.disconnectMagpie()
            if (!res.ok) {
              setErrorMsg(res.errorKey ? translate(res.errorKey) : (res.errorDetail || translate('mcErrSettingsUnavailable')))
              return
            }
            setConfirmDisconnect(false)
            setKeyDraft('')
            onClose?.()
          } finally {
            setBusy(false)
          }
        }

        const handleCopyAuthorizeUrl = async (url) => {
          if (!url) return
          const themed = authorizeUrlWithTheme(url)
          try {
            await navigator?.clipboard?.writeText?.(themed)
            setCopiedLink(true)
            window.setTimeout(() => setCopiedLink(false), 2000)
          } catch { /* ignore clipboard errors */ }
        }

        const requestDeepSeekSignOut = async () => {
          setBusy(true)
          try {
            const running = await modelConnection.checkRunningAccountTasks()
            setSignOutPrompt(running ? 'running' : 'idle')
          } finally {
            setBusy(false)
          }
        }

        const confirmDeepSeekSignOut = async () => {
          setBusy(true)
          try {
            await modelConnection.signOutDeepSeek()
            setSignOutPrompt(null)
            onClose?.()
          } finally {
            setBusy(false)
          }
        }

        const protoShortLabel = protocol === 'openai-responses'
          ? translate('mcProtoShortOpenAIResponses')
          : protocol === 'anthropic-messages'
            ? translate('mcProtoShortAnthropic')
            : translate('mcProtoShortOpenAICompletions')

        const attempt = mc.deepseek.view?.attempt ?? null
        const dsWaiting = Boolean(attempt && WAITING_ACCOUNT_PHASES.has(attempt.phase))
        const dsFailed = Boolean(
          mc.deepseek.startError ||
          (attempt && (attempt.phase === 'failed' || attempt.phase === 'expired')),
        )
        const dsErrorMessage = attempt?.phase === 'expired' || attempt?.errorCode === 'expired'
          ? translate('mcDsErrExpired')
          : attempt?.errorCode === 'no-response'
            ? translate('mcDsErrNoResponse')
            : translate('mcDsErrGeneric')

        const isManaging = !onboarding && (mc.magpie.connected || mc.deepseek.signedIn)

        return h('dialog', {
          ref: dialogRef,
          className: 'dsh-td-mc-dialog',
          'data-phytory-model-connection-dialog': '',
          'data-phytory-mc-tab': activeTab,
          'aria-labelledby': 'phytory-mc-dialog-title',
          onCancel: (event) => {
            event.preventDefault()
            handleClose()
          },
          onClick: (event) => {
            if (event.target === dialogRef.current) handleClose()
          },
        },
          h('div', { className: 'dsh-td-mc-head' },
            h('div', null,
              h('div', { className: 'dsh-td-mc-head-brand' },
                h(BrandMark, { size: 26, omitTitle: true }),
                h('h2', {
                  id: 'phytory-mc-dialog-title',
                  ref: titleRef,
                  className: 'dsh-td-mc-title',
                  tabIndex: -1,
                }, translate(isManaging ? 'mcTitleManage' : 'mcTitle')),
              ),
              h('p', { className: 'dsh-td-mc-sub' }, translate('mcSubtitle')),
            ),
            h('button', {
              type: 'button',
              className: 'dsh-td-mc-close',
              'aria-label': translate('mcClose'),
              'data-phytory-mc-close': '',
              onClick: handleClose,
            }, h(McIcon, { name: 'close', size: 16 })),
          ),

          h('div', { className: 'dsh-td-mc-tabs', role: 'tablist' },
            h('button', {
              type: 'button',
              role: 'tab',
              className: 'dsh-td-mc-tab',
              'aria-selected': activeTab === 'magpie',
              'data-phytory-mc-tab-btn': 'magpie',
              onClick: () => switchTab('magpie'),
            },
              h('span', null, translate('mcTabMagpie')),
              mc.magpie.connected
                ? h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' })
                : h('span', { className: 'dsh-td-mc-tab-badge' }, translate('mcBadgeDefault')),
            ),
            h('button', {
              type: 'button',
              role: 'tab',
              className: 'dsh-td-mc-tab',
              'aria-selected': activeTab === 'deepseek',
              'data-phytory-mc-tab-btn': 'deepseek',
              onClick: () => switchTab('deepseek'),
            },
              h('span', null, translate('mcTabDeepSeek')),
              mc.deepseek.signedIn ? h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }) : null,
            ),
          ),

          activeTab === 'magpie'
            ? h('form', {
              onSubmit: (event) => {
                event.preventDefault()
                void submitMagpie()
              },
            },
              errorMsg ? h('div', { className: 'dsh-td-mc-alert', role: 'alert', 'data-phytory-mc-error': '' }, errorMsg) : null,

              h('div', { className: 'dsh-td-mc-field' },
                h('div', { className: 'dsh-td-mc-field-head' },
                  h('label', { className: 'dsh-td-mc-label', htmlFor: 'phytory-mc-url' }, translate('mcApiUrlLabel')),
                ),
                h('input', {
                  id: 'phytory-mc-url',
                  type: 'url',
                  className: 'dsh-td-mc-input',
                  value: baseURL,
                  disabled: busy || refreshingModels,
                  placeholder: translate('mcApiUrlPlaceholder'),
                  'data-phytory-mc-url': '',
                  onChange: (event) => setBaseURL(event.target.value),
                }),
                h('p', { className: 'dsh-td-mc-help' }, translate('mcApiUrlHint')),
              ),

              h('div', { className: 'dsh-td-mc-field' },
                h('div', { className: 'dsh-td-mc-field-head' },
                  h('label', { className: 'dsh-td-mc-label', htmlFor: 'phytory-mc-key' }, translate('mcApiKeyLabel')),
                  mc.magpie.keyConfigured
                    ? h('span', { className: 'dsh-td-mc-stored', 'data-phytory-mc-key-stored': '' },
                      h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }),
                      translate('mcApiKeyStoredBadge'),
                    )
                    : null,
                ),
                h('div', { className: 'dsh-td-mc-input-wrap' },
                  h('input', {
                    id: 'phytory-mc-key',
                    type: showSecret ? 'text' : 'password',
                    autoComplete: 'new-password',
                    className: 'dsh-td-mc-input has-eye',
                    value: keyDraft,
                    disabled: busy || refreshingModels,
                    placeholder: translate(mc.magpie.keyConfigured ? 'mcApiKeyStoredPlaceholder' : 'mcApiKeyPlaceholder'),
                    'data-phytory-mc-key': '',
                    onChange: (event) => {
                      const val = event.target.value
                      setKeyDraft(val)
                      if (!val) setShowSecret(false)
                    },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'dsh-td-mc-eye',
                    disabled: !keyDraft,
                    'aria-label': translate(showSecret ? 'mcHideSecret' : 'mcShowSecret'),
                    onClick: () => setShowSecret(v => !v),
                  }, h(McIcon, { name: 'eye', size: 15 })),
                ),
                h('p', { className: 'dsh-td-mc-help' },
                  h(McIcon, { name: 'lock', size: 13 }),
                  h('span', null, translate('mcApiKeyHint')),
                ),
              ),

              h('div', { className: 'dsh-td-mc-adv' },
                h('button', {
                  type: 'button',
                  className: 'dsh-td-mc-adv-toggle',
                  'aria-expanded': advancedOpen,
                  'data-phytory-mc-adv-toggle': '',
                  onClick: () => setAdvancedOpen(v => !v),
                },
                  h('span', { className: 'dsh-td-mc-adv-left' },
                    h('span', { className: 'dsh-td-mc-adv-chevron' + (advancedOpen ? ' is-open' : '') },
                      h(McIcon, { name: 'chevronRight', size: 14 }),
                    ),
                    translate('mcAdvancedTitle'),
                  ),
                  h('span', { className: 'dsh-td-mc-adv-summary' }, `${protoShortLabel} · ${translate('mcAutoDiscoverShort')}`),
                ),
                advancedOpen
                  ? h('div', { className: 'dsh-td-mc-adv-body', 'data-phytory-mc-adv-body': '' },
                    h('div', null,
                      h('label', { className: 'dsh-td-mc-adv-label', htmlFor: 'phytory-mc-protocol' }, translate('mcProtocolLabel')),
                      h('select', {
                        id: 'phytory-mc-protocol',
                        className: 'dsh-td-mc-select',
                        value: protocol,
                        disabled: busy || refreshingModels,
                        'data-phytory-mc-protocol': '',
                        onChange: (event) => setProtocol(event.target.value),
                      },
                        h('option', { value: 'openai-completions' }, translate('mcProtoOpenAICompletions')),
                        h('option', { value: 'openai-responses' }, translate('mcProtoOpenAIResponses')),
                        h('option', { value: 'anthropic-messages' }, translate('mcProtoAnthropic')),
                      ),
                    ),
                    h('div', null,
                      h('label', { className: 'dsh-td-mc-adv-label', htmlFor: 'phytory-mc-manual-models' }, translate('mcManualModelsLabel')),
                      h('input', {
                        id: 'phytory-mc-manual-models',
                        type: 'text',
                        className: 'dsh-td-mc-input',
                        value: manualModelsText,
                        disabled: busy || refreshingModels,
                        placeholder: translate('mcManualModelsPlaceholder'),
                        'data-phytory-mc-manual-models': '',
                        onChange: (event) => setManualModelsText(event.target.value),
                      }),
                    ),
                  )
                  : null,
              ),

              mc.magpie.connected
                ? h('div', { className: 'dsh-td-mc-note is-ok' },
                  h('div', { className: 'dsh-td-mc-note-left' },
                    h('span', null, `${translate('mcConnectedNote')} (${mc.magpie.models.length})`),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'dsh-td-mc-btn is-sm',
                    disabled: busy || refreshingModels,
                    'data-phytory-mc-refresh-models': '',
                    onClick: () => { void submitMagpie({ forceRefresh: true }) },
                  }, translate(refreshingModels ? 'mcRefreshingModels' : 'mcRefreshModels')),
                )
                : h('div', { className: 'dsh-td-mc-note' },
                  h('div', { className: 'dsh-td-mc-note-left' },
                    h(McIcon, { name: 'info', size: 15 }),
                    h('span', null, translate('mcInfoNote')),
                  ),
                ),

              (busy || refreshingModels)
                ? h('div', { className: 'dsh-td-mc-progress' },
                  h('div', { className: 'dsh-td-mc-progress-text' }, translate('mcConnectingNote')),
                  h('div', { className: 'dsh-td-mc-progress-track' }, h('div', { className: 'dsh-td-mc-progress-bar' })),
                )
                : null,

              confirmDisconnect
                ? h('div', { className: 'dsh-td-mc-confirm', 'data-phytory-mc-disconnect-confirm': '' },
                  h('span', null, translate('mcDisconnectConfirm')),
                  h('div', { className: 'dsh-td-mc-foot-right' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-td-mc-btn is-sm',
                      onClick: () => setConfirmDisconnect(false),
                    }, translate('mcCancel')),
                    h('button', {
                      type: 'button',
                      className: 'dsh-td-mc-btn is-sm is-danger',
                      disabled: busy,
                      'data-phytory-mc-disconnect-proceed': '',
                      onClick: () => { void handleDisconnectMagpie() },
                    }, translate('mcDisconnectProceed')),
                  ),
                )
                : null,

              h('div', { className: 'dsh-td-mc-foot' },
                h('div', { className: 'dsh-td-mc-foot-left' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-td-mc-ghost',
                    'data-phytory-mc-later': '',
                    onClick: handleClose,
                  }, translate(onboarding ? 'mcLater' : 'mcCancel')),
                  mc.magpie.connected && !confirmDisconnect
                    ? h('button', {
                      type: 'button',
                      className: 'dsh-td-mc-ghost is-danger',
                      'data-phytory-mc-disconnect': '',
                      onClick: () => setConfirmDisconnect(true),
                    }, translate('mcDisconnect'))
                    : null,
                ),
                h('div', { className: 'dsh-td-mc-foot-right' },
                  h('button', {
                    type: 'submit',
                    className: 'dsh-td-mc-btn is-primary',
                    disabled: busy || refreshingModels,
                    'data-phytory-mc-submit': '',
                  }, translate(busy ? 'mcSavingCta' : (mc.magpie.connected ? 'mcSaveCta' : 'mcConnectCta'))),
                ),
              ),
            )
            : h('div', { 'data-phytory-mc-deepseek-panel': '' },
              h('div', { className: 'dsh-td-mc-card' },
                h('div', { className: 'dsh-td-mc-card-title' }, translate('mcDsLoopbackTitle')),
                h('p', { className: 'dsh-td-mc-card-copy' }, translate('mcDsLoopbackBody')),
              ),

              !mc.deepseek.available
                ? h('div', { className: 'dsh-td-mc-alert', role: 'alert' }, translate('mcDsUnavailable'))
                : null,

              dsFailed && !dsWaiting
                ? h('div', { className: 'dsh-td-mc-alert', role: 'alert', 'data-phytory-mc-ds-error': '' }, dsErrorMessage)
                : null,

              dsWaiting
                ? h('div', { className: 'dsh-td-mc-card', 'data-phytory-mc-ds-waiting': '' },
                  h('div', { className: 'dsh-td-mc-card-title' }, translate('mcDsWaitingTitle')),
                  h('p', { className: 'dsh-td-mc-card-copy' }, translate('mcDsWaitingBody')),
                  h('div', { className: 'dsh-td-mc-progress', style: { marginTop: '10px', marginBottom: '4px' } },
                    h('div', { className: 'dsh-td-mc-progress-track' }, h('div', { className: 'dsh-td-mc-progress-bar' })),
                  ),
                  attempt?.authorizeUrl
                    ? h('div', { className: 'dsh-td-mc-link-row' },
                      h('input', {
                        type: 'text',
                        readOnly: true,
                        className: 'dsh-td-mc-input',
                        value: authorizeUrlWithTheme(attempt.authorizeUrl),
                        'data-phytory-mc-ds-url': '',
                      }),
                      h('button', {
                        type: 'button',
                        className: 'dsh-td-mc-btn is-sm',
                        'data-phytory-mc-ds-copy': '',
                        onClick: () => { void handleCopyAuthorizeUrl(attempt.authorizeUrl) },
                      }, translate(copiedLink ? 'mcDsCopiedLink' : 'mcDsCopyLink')),
                      h('button', {
                        type: 'button',
                        className: 'dsh-td-mc-btn is-sm',
                        onClick: () => {
                          try { window.open?.(authorizeUrlWithTheme(attempt.authorizeUrl), '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
                        },
                      }, translate('mcDsOpenLink')),
                    )
                    : null,
                  h('div', { className: 'dsh-td-mc-foot' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-td-mc-btn is-sm',
                      'data-phytory-mc-ds-cancel': '',
                      onClick: () => { void modelConnection.cancelDeepSeekSignIn(attempt?.id) },
                    }, translate('mcDsCancelWait')),
                  ),
                )
                : h(React.Fragment, null,
                  h('div', { className: 'dsh-td-mc-row' },
                    h('div', null,
                      h('div', { className: 'dsh-td-mc-label' }, translate('mcDsStatusLabel')),
                      h('div', { className: 'dsh-td-mc-card-copy' },
                        mc.deepseek.signedIn
                          ? `${translate('mcDsSignedInAs')}${mc.deepseek.profileLabel || translate('mcBadgeSignedIn')}`
                          : translate('mcDsSignedOutText'),
                      ),
                    ),
                    h('span', { className: 'dsh-td-mc-pill' + (mc.deepseek.signedIn ? ' is-ok' : '') },
                      translate(mc.deepseek.signedIn ? 'mcBadgeSignedIn' : 'mcBadgeSignedOut'),
                    ),
                  ),

                  signOutPrompt
                    ? h('div', { className: 'dsh-td-mc-confirm', 'data-phytory-mc-ds-signout-confirm': '' },
                      h('span', null, translate(signOutPrompt === 'running' ? 'mcDsSignOutRunning' : 'mcDsSignOutConfirm')),
                      h('div', { className: 'dsh-td-mc-foot-right' },
                        h('button', {
                          type: 'button',
                          className: 'dsh-td-mc-btn is-sm',
                          onClick: () => setSignOutPrompt(null),
                        }, translate('mcCancel')),
                        h('button', {
                          type: 'button',
                          className: 'dsh-td-mc-btn is-sm is-danger',
                          disabled: busy,
                          'data-phytory-mc-ds-signout-proceed': '',
                          onClick: () => { void confirmDeepSeekSignOut() },
                        }, translate('mcDsSignOutConfirmCta')),
                      ),
                    )
                    : null,

                  h('div', { className: 'dsh-td-mc-foot' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-td-mc-ghost',
                      'data-phytory-mc-later': '',
                      onClick: handleClose,
                    }, translate(onboarding ? 'mcLater' : 'mcCancel')),
                    h('div', { className: 'dsh-td-mc-foot-right' },
                      mc.deepseek.signedIn && !signOutPrompt
                        ? h('button', {
                          type: 'button',
                          className: 'dsh-td-mc-btn is-danger-outline',
                          disabled: busy,
                          'data-phytory-mc-ds-signout': '',
                          onClick: () => { void requestDeepSeekSignOut() },
                        }, translate('mcDsSignOutCta'))
                        : null,
                      mc.deepseek.available
                        ? h('button', {
                          type: 'button',
                          className: 'dsh-td-mc-btn is-primary',
                          disabled: busy,
                          'data-phytory-mc-ds-start': '',
                          onClick: () => { void modelConnection.startDeepSeekSignIn() },
                        },
                          h(McIcon, { name: 'external', size: 14 }),
                          translate(dsFailed ? 'mcDsRetryCta' : 'mcDsStartCta'),
                        )
                        : null,
                    ),
                  ),
                ),
            ),
        )
      }

      const PhytoryModelConnectionLauncher = ({ wide, settingsShortcut, openSettings, t }) => {
        const translate = typeof t === 'function' ? t : tWorkbench
        const mc = useModelConnection()
        const [menuOpen, setMenuOpen] = React.useState(false)
        const rootRef = React.useRef(null)

        React.useEffect(() => {
          if (!menuOpen || typeof document === 'undefined') return undefined
          const onPointerDown = (event) => {
            if (rootRef.current && !rootRef.current.contains(event.target)) setMenuOpen(false)
          }
          const onKeyDown = (event) => {
            if (event.key === 'Escape') setMenuOpen(false)
          }
          document.addEventListener('pointerdown', onPointerDown)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [menuOpen])

        const anyConnected = mc.magpie.connected || mc.deepseek.signedIn
        const primaryLabel = mc.magpie.connected
          ? translate('mcTriggerMagpie')
          : (mc.deepseek.profileLabel || translate('mcTriggerDeepSeek'))
        const secondaryMicro = (mc.magpie.connected && mc.deepseek.signedIn) ? '+DS' : null
        const shortcutText = Array.isArray(settingsShortcut?.keys) && settingsShortcut.keys.length > 0
          ? settingsShortcut.keys.join('')
          : null

        return h('div', { ref: rootRef, className: 'dsh-td-mc-launcher', 'data-phytory-mc-launcher': '' },
          anyConnected && menuOpen
            ? h('div', { className: 'dsh-td-mc-menu', role: 'menu', 'data-phytory-mc-menu': '' },
              h('div', { className: 'dsh-td-mc-menu-head' }, translate('mcTriggerStatusLabel')),
              h('button', {
                type: 'button',
                role: 'menuitem',
                className: 'dsh-td-mc-menu-item',
                'data-phytory-mc-menu-magpie': '',
                onClick: () => {
                  setMenuOpen(false)
                  modelConnection.openModal({ tab: 'magpie' })
                },
              },
                h('span', { className: 'dsh-td-mc-menu-left' },
                  h(McIcon, { name: 'key', size: 14 }),
                  h('span', null, translate('mcMenuMagpie')),
                ),
                h('span', { className: 'dsh-td-mc-pill' + (mc.magpie.connected ? ' is-ok' : '') },
                  translate(mc.magpie.connected ? 'mcBadgeConnected' : 'mcBadgeNotConnected'),
                ),
              ),
              h('button', {
                type: 'button',
                role: 'menuitem',
                className: 'dsh-td-mc-menu-item',
                'data-phytory-mc-menu-deepseek': '',
                onClick: () => {
                  setMenuOpen(false)
                  modelConnection.openModal({ tab: 'deepseek' })
                },
              },
                h('span', { className: 'dsh-td-mc-menu-left' },
                  h(McIcon, { name: 'user', size: 14 }),
                  h('span', null, translate(mc.deepseek.signedIn ? 'mcMenuDeepSeek' : 'mcMenuDeepSeekLogin')),
                ),
                h('span', { className: 'dsh-td-mc-pill' + (mc.deepseek.signedIn ? ' is-ok' : '') },
                  translate(mc.deepseek.signedIn ? 'mcBadgeSignedIn' : 'mcBadgeSignedOut'),
                ),
              ),
              h('div', { className: 'dsh-td-mc-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button',
                role: 'menuitem',
                className: 'dsh-td-mc-menu-item',
                'data-phytory-mc-menu-settings': '',
                onClick: () => {
                  setMenuOpen(false)
                  openSettings?.()
                },
              },
                h('span', { className: 'dsh-td-mc-menu-left' },
                  h(McIcon, { name: 'sliders', size: 14 }),
                  h('span', null, translate('mcMenuHostSettings')),
                ),
                shortcutText ? h('span', { className: 'dsh-td-mc-shortcut' }, shortcutText) : null,
              ),
            )
            : null,

          !anyConnected
            ? h('button', {
              type: 'button',
              className: 'dsh-td-mc-cta' + (!wide ? ' is-rail' : ''),
              'aria-label': translate('mcTriggerConnect'),
              title: translate('mcTriggerConnect'),
              'data-phytory-mc-trigger': 'unconfigured',
              onClick: () => modelConnection.openModal({ tab: 'magpie' }),
            },
              h(McIcon, { name: 'key', size: 15 }),
              wide ? h('span', null, translate('mcTriggerConnect')) : null,
            )
            : h('button', {
              type: 'button',
              className: 'dsh-td-mc-status-btn' + (!wide ? ' is-rail' : ''),
              'aria-label': primaryLabel,
              'aria-haspopup': 'menu',
              'aria-expanded': menuOpen,
              title: primaryLabel,
              'data-phytory-mc-trigger': 'connected',
              onClick: () => setMenuOpen(v => !v),
            },
              wide
                ? h(React.Fragment, null,
                  h('span', { className: 'dsh-td-mc-status-main' },
                    h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }),
                    h('span', { className: 'dsh-td-mc-status-label' }, primaryLabel),
                    secondaryMicro ? h('span', { className: 'dsh-td-mc-micro' }, secondaryMicro) : null,
                  ),
                  h(McIcon, { name: 'chevronUp', size: 14 }),
                )
                : h(React.Fragment, null,
                  h(McIcon, { name: 'key', size: 15 }),
                  h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }),
                ),
            ),

          !mc.onboardingActive
            ? h(PhytoryModelConnectionDialog, {
              visible: mc.modalOpen,
              onboarding: false,
              initialTab: mc.modalTab,
              onClose: () => modelConnection.closeModal(),
              onConnected: () => modelConnection.closeModal(),
              t: translate,
            })
            : null,
        )
      }

      const PhytoryModelConnectionOnboarding = ({ explicit, complete, t }) => {
        const mc = useModelConnection()
        const finishedRef = React.useRef(false)
        const finish = React.useCallback(() => {
          if (finishedRef.current) return
          finishedRef.current = true
          modelConnection.setOnboardingActive(false)
          complete?.()
        }, [complete])

        React.useEffect(() => {
          if (!mc.loaded) return
          if (!explicit && mc.hasAnyAvailableModel) {
            finish()
          }
        }, [mc.loaded, mc.hasAnyAvailableModel, explicit, finish])

        const shouldShow = mc.loaded && (Boolean(explicit) || !mc.hasAnyAvailableModel)
        React.useEffect(() => {
          modelConnection.setOnboardingActive(shouldShow)
          return () => modelConnection.setOnboardingActive(false)
        }, [shouldShow])

        if (!shouldShow) return null
        return h(PhytoryModelConnectionDialog, {
          visible: true,
          onboarding: true,
          initialTab: 'magpie',
          onClose: finish,
          onConnected: finish,
          t,
        })
      }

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
