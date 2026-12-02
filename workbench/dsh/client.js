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
          cachedDomainExtensions = { extensions: [], protocolPresets: {} }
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
              cachedDomainExtensions = { extensions, protocolPresets: collectProtocolPresets(extensions) }
              return cachedDomainExtensions
            }
          } catch { /* best-effort fallback */ }
          cachedDomainExtensions = { extensions: [], protocolPresets: {} }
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
          home: '返回画布工作台', tools: '工具与管理', manage: '工作区管理', defaultBadge: '默认',
          objects: '研究对象', canvasTab: '画布', sessionTab: '会话记录',
          canvasSearch: '查找画布', sessionSearch: '搜索会话标题或内容',
          newCanvas: '新建画布', noCanvasMatch: '没有匹配的画布', saved: '已保存',
          canvases: '画布',
          corpus: '示例图集',
          sessions: '会话',
          noCanvases: '还没有画布',
          noSessions: '没有可读会话',
          welcomeTitle: '禾络（Phytory）预览版说明',
          welcomeBody: '禾络（Phytory）目前仍处于预览阶段，空间思维画布、本地工作区真源与科研技能编排仍在持续打磨中，欢迎反馈问题与改进建议。\n\n本应用采用本地优先架构：工作区文档、思维画布与模型密钥均保存在本机隔离目录或系统凭证保险库中。随着版本迭代，部分界面与能力仍会持续演进并逐步趋于稳定。',
          welcomeContinue: '继续',
          welcomeError: '暂时无法保存确认状态，请重试。',
        },
        en: {
          panel: 'Workbench',
          workspaces: 'Workspaces',
          search: 'Search canvases or sessions',
          navigation: 'Research navigation', expand: 'Expand sidebar', collapse: 'Collapse sidebar',
          home: 'Back to canvas workbench', tools: 'Tools and management', manage: 'Workspace management', defaultBadge: 'Default',
          objects: 'Research objects', canvasTab: 'Canvas', sessionTab: 'Session records',
          canvasSearch: 'Find a canvas', sessionSearch: 'Search session titles or content',
          newCanvas: 'New canvas', noCanvasMatch: 'No matching canvas', saved: 'Saved',
          canvases: 'Canvases',
          corpus: 'Sample corpus',
          sessions: 'Sessions',
          noCanvases: 'No canvases yet',
          noSessions: 'No sessions',
          welcomeTitle: 'Phytory Preview Notice',
          welcomeBody: 'Phytory (禾络) is currently in preview. The spatial canvas, local workspace truth store, and research skill workflows are under active refinement, and feedback is welcome.\n\nPhytory is local-first: your workspaces, canvases, and model credentials remain on this machine in isolated directories or the OS credential vault. Features and interfaces will continue to evolve as releases stabilize.',
          welcomeContinue: 'Continue',
          welcomeError: 'Unable to save acknowledgement right now. Please try again.',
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
      if (typeof ctx.inject === 'function') {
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
      }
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
          })
          const sessionId = typeof input === 'string'
            ? (input.trim() || undefined)
            : (typeof input?.sessionId === 'string' && input.sessionId.trim() ? input.sessionId.trim() : undefined)
          const workspaceId = typeof input === 'object' && input !== null && typeof input.workspaceId === 'string' && input.workspaceId.trim()
            ? input.workspaceId.trim()
            : undefined

          if (typeof fetch === 'function') {
            try {
              const params = new URLSearchParams()
              if (workspaceId) params.set('workspaceId', workspaceId)
              if (sessionId) params.set('sessionId', sessionId)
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
                  if (expectedPreset && session.projections.faceOf('agentPreset').getSnapshot() !== expectedPreset) {
                    throw new Error(`无法确认目标 Agent preset（期望 ${expectedPreset}）；问题未发送`)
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
                if (result.ok) return { accepted: true }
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
            if (typeof ctx.uiWorkspace?.openWorkspace === 'function') {
              await Promise.resolve(ctx.uiWorkspace.openWorkspace(existing.workspaceId)).catch(() => {})
            }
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
          if (typeof ctx.uiWorkspace?.openWorkspace === 'function') {
            await Promise.resolve(ctx.uiWorkspace.openWorkspace(workspaceId)).catch(() => {})
          }
          return { workspaceId, path: rawPath, title: rawTitle || created?.title, existed: false }
        },
        openWorkspace: async (workspaceId) => {
          if (typeof workspaceId !== 'string' || !workspaceId.trim()) return
          if (typeof ctx.uiWorkspace?.openWorkspace === 'function') {
            await Promise.resolve(ctx.uiWorkspace.openWorkspace(workspaceId.trim()))
          }
        },
        listWorkspaceTree: async (workspaceId, options = {}) => {
          if (typeof workspaceId !== 'string' || !workspaceId.trim()) {
            return { ok: false, status: 400, entries: [], truncated: false, error: '需要有效的工作区标识' }
          }
          if (typeof fetch !== 'function') {
            return { ok: false, status: 0, entries: [], truncated: false, error: '当前环境不可访问宿主文件系统' }
          }
          try {
            const params = new URLSearchParams({ workspaceId: workspaceId.trim() })
            if (typeof options?.path === 'string' && options.path.trim()) params.set('path', options.path.trim())
            if (typeof options?.depth === 'number' && Number.isFinite(options.depth)) params.set('depth', String(Math.floor(options.depth)))
            if (typeof options?.limit === 'number' && Number.isFinite(options.limit)) params.set('limit', String(Math.floor(options.limit)))
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(8000) : undefined
            const response = await fetch(`/thoughtdag/api/materials/tree?${params.toString()}`, {
              method: 'GET',
              credentials: 'same-origin',
              ...(signal ? { signal } : {}),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || !Array.isArray(payload.entries)) {
              return {
                ok: false,
                status: response.status,
                entries: [],
                truncated: false,
                error: payload?.error ?? `浏览工作区目录失败：HTTP ${response.status}`,
              }
            }
            return {
              ok: true,
              workspaceId: payload.workspaceId ?? workspaceId.trim(),
              path: typeof payload.path === 'string' ? payload.path : '',
              entries: payload.entries,
              truncated: payload.truncated === true,
            }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              entries: [],
              truncated: false,
              error: error && typeof error.message === 'string' && error.message ? error.message : '浏览工作区目录请求失败',
            }
          }
        },
        searchWorkspaceFiles: async (workspaceId, query = '', options = {}) => {
          if (typeof workspaceId !== 'string' || !workspaceId.trim()) {
            return { ok: false, status: 400, items: [], truncated: false, error: '需要有效的工作区标识' }
          }
          if (typeof fetch !== 'function') {
            return { ok: false, status: 0, items: [], truncated: false, error: '当前环境不可访问宿主文件系统' }
          }
          try {
            const params = new URLSearchParams({ workspaceId: workspaceId.trim(), q: String(query ?? '') })
            if (typeof options?.limit === 'number' && Number.isFinite(options.limit)) params.set('limit', String(Math.floor(options.limit)))
            if (options?.kind === 'file' || options?.kind === 'directory' || options?.kind === 'all') params.set('kind', options.kind)
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(8000) : undefined
            const response = await fetch(`/thoughtdag/api/materials/search?${params.toString()}`, {
              method: 'GET',
              credentials: 'same-origin',
              ...(signal ? { signal } : {}),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || !Array.isArray(payload.items)) {
              return {
                ok: false,
                status: response.status,
                items: [],
                truncated: false,
                error: payload?.error ?? `搜索工作区文件失败：HTTP ${response.status}`,
              }
            }
            return {
              ok: true,
              workspaceId: payload.workspaceId ?? workspaceId.trim(),
              query: typeof payload.query === 'string' ? payload.query : String(query ?? ''),
              items: payload.items,
              truncated: payload.truncated === true,
            }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              items: [],
              truncated: false,
              error: error && typeof error.message === 'string' && error.message ? error.message : '搜索工作区文件请求失败',
            }
          }
        },
        readWorkspaceBytes: async (input) => {
          const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
          const path = typeof input?.path === 'string' ? input.path.trim() : ''
          if (!workspaceId || !path) {
            return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' }
          }
          if (typeof fetch !== 'function') {
            return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' }
          }
          try {
            const params = new URLSearchParams({ workspaceId, path })
            if (typeof input?.offset === 'number' && Number.isFinite(input.offset) && input.offset >= 0) {
              params.set('offset', String(Math.floor(input.offset)))
            }
            if (typeof input?.length === 'number' && Number.isFinite(input.length) && input.length > 0) {
              params.set('length', String(Math.floor(input.length)))
            }
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(20000) : undefined
            const response = await fetch(`/thoughtdag/api/materials/workspace-bytes?${params.toString()}`, {
              method: 'GET',
              credentials: 'same-origin',
              ...(signal ? { signal } : {}),
            })
            if (!response.ok) {
              const errPayload = await response.json().catch(() => null)
              return {
                ok: false,
                status: response.status,
                error: errPayload?.error ?? `读取工作区文件字节失败：HTTP ${response.status}`,
              }
            }
            const ab = await response.arrayBuffer()
            const bytes = new Uint8Array(ab)
            const hdr = name => response.headers?.get?.(name) ?? null
            const rawPath = hdr('x-phytory-path')
            const decodedPath = rawPath ? decodeURIComponent(rawPath) : path
            const size = Number.parseInt(hdr('x-phytory-size') ?? String(bytes.byteLength), 10)
            const offset = Number.parseInt(hdr('x-phytory-offset') ?? '0', 10)
            const bytesRead = Number.parseInt(hdr('x-phytory-bytes-read') ?? String(bytes.byteLength), 10)
            const mtimeMs = Number.parseInt(hdr('x-phytory-mtime-ms') ?? '0', 10)
            const sha256 = hdr('x-phytory-sha256') || undefined
            const fingerprint = hdr('x-phytory-fingerprint') || sha256 || `mtime:${mtimeMs}:${size}`
            return {
              ok: true,
              path: decodedPath,
              size: Number.isFinite(size) ? size : bytes.byteLength,
              offset: Number.isFinite(offset) ? offset : 0,
              bytesRead: Number.isFinite(bytesRead) ? bytesRead : bytes.byteLength,
              truncated: hdr('x-phytory-truncated') === '1',
              mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
              fingerprint,
              ...(sha256 ? { sha256 } : {}),
              bytes,
            }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              error: error && typeof error.message === 'string' && error.message ? error.message : '读取工作区文件字节请求失败',
            }
          }
        },
        statWorkspacePaths: async (workspaceId, paths, options = {}) => {
          if (typeof workspaceId !== 'string' || !workspaceId.trim() || !Array.isArray(paths)) {
            return { ok: false, status: 400, items: [], error: '需要有效的工作区标识与路径列表' }
          }
          if (typeof fetch !== 'function') {
            return { ok: false, status: 0, items: [], error: '当前环境不可访问宿主文件系统' }
          }
          try {
            const response = await fetch('/thoughtdag/api/materials/stat', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                workspaceId: workspaceId.trim(),
                paths,
                ...(typeof options?.includeHash === 'boolean' ? { includeHash: options.includeHash } : {}),
              }),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || !Array.isArray(payload.items)) {
              return {
                ok: false,
                status: response.status,
                items: [],
                error: payload?.error ?? `探测工作区路径失败：HTTP ${response.status}`,
              }
            }
            return { ok: true, workspaceId: payload.workspaceId ?? workspaceId.trim(), items: payload.items }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              items: [],
              error: error && typeof error.message === 'string' && error.message ? error.message : '探测工作区路径请求失败',
            }
          }
        },
        importExternalFile: async (input) => {
          const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
          const filename = typeof input?.filename === 'string' ? input.filename.trim() : ''
          const rawBytes = input?.bytes
          if (!workspaceId || !filename || !(rawBytes instanceof Uint8Array || rawBytes instanceof ArrayBuffer)) {
            return { ok: false, status: 400, error: '需要有效的工作区标识、文件名与文件内容' }
          }
          if (typeof fetch !== 'function') {
            return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' }
          }
          try {
            const params = new URLSearchParams({ workspaceId, filename })
            if (typeof input?.bundleDir === 'string' && input.bundleDir.trim()) params.set('bundleDir', input.bundleDir.trim())
            if (typeof input?.relativePath === 'string' && input.relativePath.trim()) params.set('relativePath', input.relativePath.trim())
            const body = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes)
            const response = await fetch(`/thoughtdag/api/materials/imports?${params.toString()}`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/octet-stream' },
              body,
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || typeof payload.relativePath !== 'string') {
              return {
                ok: false,
                status: response.status,
                error: payload?.error ?? `写入导入副本失败：HTTP ${response.status}`,
              }
            }
            return {
              ok: true,
              workspaceId: payload.workspaceId ?? workspaceId,
              relativePath: payload.relativePath,
              filename: payload.filename,
              ...(typeof payload.bundleDir === 'string' ? { bundleDir: payload.bundleDir } : {}),
              size: payload.size,
              sha256: payload.sha256,
              deduplicated: payload.deduplicated === true,
            }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              error: error && typeof error.message === 'string' && error.message ? error.message : '写入导入副本请求失败',
            }
          }
        },
        readSourceCache: async (input) => {
          const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
          const sha256 = typeof input?.sha256 === 'string' ? input.sha256.trim() : ''
          const sourcePath = typeof input?.sourcePath === 'string' ? input.sourcePath.trim() : ''
          if (!workspaceId || (!sha256 && !sourcePath)) {
            return { ok: false, status: 400, hit: false, stale: false, error: '需要工作区标识以及 sha256 或原文件路径' }
          }
          if (typeof fetch !== 'function') {
            return { ok: false, status: 0, hit: false, stale: false, error: '当前环境不可访问宿主文件系统' }
          }
          try {
            const params = new URLSearchParams({ workspaceId })
            if (sha256) params.set('sha256', sha256)
            if (sourcePath) params.set('sourcePath', sourcePath)
            const response = await fetch(`/thoughtdag/api/materials/source-cache?${params.toString()}`, {
              method: 'GET',
              credentials: 'same-origin',
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload) {
              return {
                ok: false,
                status: response.status,
                hit: false,
                stale: false,
                error: payload?.error ?? `读取伴生缓存失败：HTTP ${response.status}`,
              }
            }
            return { ok: true, ...payload }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              hit: false,
              stale: false,
              error: error && typeof error.message === 'string' && error.message ? error.message : '读取伴生缓存请求失败',
            }
          }
        },
        writeSourceCache: async (input) => {
          const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
          const sourceSha256 = typeof input?.sourceSha256 === 'string' ? input.sourceSha256.trim() : ''
          const content = typeof input?.content === 'string' ? input.content : null
          if (!workspaceId || !sourceSha256 || content === null) {
            return { ok: false, status: 400, error: '需要工作区标识、原件 sha256 与伴生文本内容' }
          }
          if (typeof fetch !== 'function') {
            return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' }
          }
          try {
            const response = await fetch('/thoughtdag/api/materials/source-cache', {
              method: 'PUT',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                workspaceId,
                sourceSha256,
                content,
                ...(typeof input?.sourcePath === 'string' && input.sourcePath.trim() ? { sourcePath: input.sourcePath.trim() } : {}),
                ...(typeof input?.format === 'string' && input.format.trim() ? { format: input.format.trim() } : {}),
              }),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || typeof payload.relativePath !== 'string') {
              return {
                ok: false,
                status: response.status,
                error: payload?.error ?? `写入伴生缓存失败：HTTP ${response.status}`,
              }
            }
            return { ok: true, ...payload }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              error: error && typeof error.message === 'string' && error.message ? error.message : '写入伴生缓存请求失败',
            }
          }
        },
        listFileReferences: async (workspaceId, query = '') => {
          const fallbackHostSearch = async () => {
            if (typeof fetch !== 'function') return null
            const res = await researchMaterials.searchWorkspaceFiles(workspaceId, query, { limit: 100 })
            if (!res.ok) return null
            return {
              available: true,
              items: res.items.map(item => ({ path: item.path, kind: item.kind === 'directory' ? 'directory' : 'file' })),
            }
          }
          if (!remoteFileRefsSvc || typeof remoteFileRefsSvc.list !== 'function') {
            const viaHost = await fallbackHostSearch()
            if (viaHost) return viaHost
            return { available: false, reason: 'unavailable', items: [] }
          }
          const sessionId = resolveWorkspaceSessionId(workspaceId)
          if (!sessionId) {
            const viaHost = await fallbackHostSearch()
            if (viaHost) return viaHost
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
            const viaHost = await fallbackHostSearch()
            if (viaHost) return viaHost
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
        probeDatabase: async (workspaceId, path) => {
          if (typeof workspaceId !== 'string' || !workspaceId.trim() || typeof path !== 'string' || !path.trim()) {
            return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' }
          }
          try {
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(15000) : undefined
            const query = `workspaceId=${encodeURIComponent(workspaceId.trim())}&path=${encodeURIComponent(path.trim())}`
            const response = await fetch(`/thoughtdag/api/materials/db-probe?${query}`, {
              method: 'GET',
              credentials: 'same-origin',
              ...(signal ? { signal } : {}),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || typeof payload.engine !== 'string' || !Array.isArray(payload.tables)) {
              return {
                ok: false,
                status: response.status,
                error: (payload && typeof payload.error === 'string' && payload.error)
                  ? payload.error
                  : `数据库只读探测失败：HTTP ${response.status}`,
              }
            }
            return {
              ok: true,
              engine: payload.engine,
              tables: payload.tables,
              truncated: payload.truncated === true,
              warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
            }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              error: error && typeof error.message === 'string' && error.message ? error.message : '数据库只读探测请求失败',
            }
          }
        },
        readWorkspaceText: async (input, legacyPath) => {
          const workspaceId = typeof input === 'string'
            ? input
            : (typeof input?.workspaceId === 'string' ? input.workspaceId : '')
          const path = typeof input === 'string'
            ? (typeof legacyPath === 'string' ? legacyPath : '')
            : (typeof input?.path === 'string' ? input.path : '')
          if (!workspaceId.trim() || !path.trim()) {
            return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' }
          }
          try {
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(10000) : undefined
            const query = `workspaceId=${encodeURIComponent(workspaceId.trim())}&path=${encodeURIComponent(path.trim())}`
            const response = await fetch(`/thoughtdag/api/materials/workspace-read?${query}`, {
              method: 'GET',
              credentials: 'same-origin',
              ...(signal ? { signal } : {}),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || typeof payload.content !== 'string') {
              return {
                ok: false,
                status: response.status,
                error: (payload && typeof payload.error === 'string' && payload.error)
                  ? payload.error
                  : `读取工作区文件失败：HTTP ${response.status}`,
              }
            }
            return {
              ok: true,
              path: payload.path,
              name: payload.name,
              size: payload.size,
              truncated: payload.truncated === true,
              content: payload.content,
            }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              error: error && typeof error.message === 'string' && error.message ? error.message : '读取工作区文件请求失败',
            }
          }
        },
        openWorkspacePath: async (input) => {
          const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
          const relPath = typeof input?.path === 'string' ? input.path.trim() : '.'
          if (!workspaceId) {
            return { ok: false, status: 400, error: '需要有效的工作区标识' }
          }
          try {
            const response = await fetch('/thoughtdag/api/materials/open-path', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ workspaceId, path: relPath }),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload?.ok) {
              return {
                ok: false,
                status: response.status,
                error: payload?.error ?? `打开工作区路径失败：HTTP ${response.status}`,
              }
            }
            return {
              ok: true,
              workspaceId: payload.workspaceId,
              path: payload.path,
              resolvedPath: payload.resolvedPath,
            }
          } catch (error) {
            return {
              ok: false,
              status: 0,
              error: error && typeof error.message === 'string' && error.message ? error.message : '打开工作区路径请求失败',
            }
          }
        },
      }
      const hostApi = { openSession, currentSession, canvasExecution, researchMaterials, subagents: canvasExecution.subagents, openWorkbench: () => ctx.layout.selectPanel(WORKBENCH_PANEL_ID) }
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
.dsh-td-ws{position:relative;display:flex;flex-direction:column;gap:10px;height:100%;min-height:0;color:var(--td-ink,inherit);font-size:13px;line-height:1.5}
.dsh-td-ws-manage{flex:none;max-height:36vh;overflow-y:auto;scrollbar-width:thin;border:1px solid var(--td-line);border-radius:8px;background:var(--td-card)}
.dsh-td-ws-manage>summary{position:sticky;top:0;z-index:1;gap:8px;min-height:36px;padding:6px 8px;border-radius:7px;background:var(--td-card);color:var(--td-ink);transition:background-color 140ms cubic-bezier(0.2,0,0,1)}
.dsh-td-ws-manage>summary:hover{background:var(--td-hover)}
.dsh-td-ws-manage>summary>svg{color:var(--td-muted)}
.dsh-td-ws-manage[data-has-default="true"]>summary>svg{color:var(--td-accent)}
.dsh-td-ws-manage[open]>summary{border-bottom-left-radius:0;border-bottom-right-radius:0;border-bottom:1px solid var(--td-line)}
.dsh-td-ws-manage-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:500}
.dsh-td-ws-manage[data-has-default="false"] .dsh-td-ws-manage-label{color:var(--td-muted)}
.dsh-td-ws-manage>summary .dsh-td-chevron{margin-left:0;color:var(--td-muted)}
.dsh-td-ws-manage-body{display:flex;flex-direction:column;gap:2px;padding:6px}
.dsh-td-ws-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px}
.dsh-td-ws-title{font-size:12px;font-weight:600}
.dsh-td-ws-tabs{display:flex;gap:18px;padding:0 6px;border-bottom:1px solid var(--td-line)}
.dsh-td-ws-tab{display:flex;align-items:center;gap:6px;min-height:36px;padding:0 0 8px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--td-muted);font:inherit;cursor:pointer}
.dsh-td-ws-tab[aria-selected=true]{color:var(--td-ink);border-bottom-color:var(--td-accent);font-weight:600}
.dsh-td-ws-search-wrap{position:relative;display:flex;align-items:center;color:var(--td-muted)}
.dsh-td-ws-search-wrap>svg{position:absolute;left:10px;pointer-events:none}
.dsh-td-ws-search{width:100%;height:34px;padding:0 10px 0 34px;border:1px solid var(--td-line);border-radius:6px;background:var(--td-card);color:var(--td-ink);font:inherit}
.dsh-td-ws-search:focus-visible{outline:2px solid var(--td-accent);outline-offset:1px;border-color:var(--td-border-strong)}
.dsh-td-session-filter{display:flex;flex-direction:column;gap:4px;padding:6px 8px;color:var(--td-muted);font-size:11px}
.dsh-td-session-filter select{width:100%;min-height:34px;padding:5px;border:1px solid var(--td-line);border-radius:6px;background:var(--td-card);color:var(--td-ink,inherit);font:inherit;font-size:12px}
.dsh-td-association-source{grid-column:1/-1;padding:0 8px 5px;color:var(--td-muted);font-size:11px;overflow-wrap:anywhere}
.dsh-td-ws-scroll{flex:1;min-height:0;overflow:auto;padding:2px 2px 14px;scrollbar-width:thin}
.dsh-td-ws-section{display:flex;align-items:center;gap:6px;min-height:32px;padding:0 6px;color:var(--td-muted);font-size:11px}
.dsh-td-ws-section-toggle{display:inline-flex;align-items:center;gap:4px;padding:0;border:0;background:transparent;color:inherit;font:inherit;letter-spacing:inherit;cursor:pointer}
.dsh-td-ws-section .dsh-td-ws-section-toggle[data-td-canvas-add],.dsh-td-ws-section [data-td-session-add]{margin-left:auto;padding:4px 6px;min-height:30px;color:var(--td-muted)}
.dsh-td-ws-section .dsh-td-ws-section-toggle[data-td-canvas-add]:hover,.dsh-td-ws-section [data-td-session-add]:hover{color:var(--td-ink)}
.dsh-td-ws-section [data-td-canvas-add]{display:flex;align-items:center;gap:4px;border:1px solid var(--td-line);border-radius:6px;font-size:12px}
.dsh-td-ws-item{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 28px;align-items:center;gap:2px;margin-bottom:4px;border-radius:7px}
.dsh-td-ws-item:has(.is-active){background:var(--td-selection)}
.dsh-td-ws-row{display:flex;align-items:flex-start;gap:10px;min-height:40px;min-width:0;padding:9px 8px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-row>svg{margin-top:2px;flex:none;color:var(--td-muted)}
.dsh-td-ws-row:hover{background:var(--td-hover)}
/* The active row carries weight and aria-current as well as a fill, so the state
   survives a dark palette and a colour-blind reader. */
.dsh-td-ws-row.is-active{font-weight:600;color:var(--td-accent)}
.dsh-td-ws-row.is-active>svg{color:inherit}
.dsh-td-ws-default-tag{flex:none;padding:1px 6px;border-radius:999px;background:var(--td-badge-bg);color:var(--td-badge-ink);border:1px solid var(--td-badge-border);font-size:10.5px;font-weight:600;line-height:1.4}
.dsh-td-ws-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--td-border-strong)}
.dsh-td-ws-row.is-active .dsh-td-ws-dot{background:var(--td-accent)}
.dsh-td-ws-label{min-width:0;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.55}
.dsh-td-ws-row[data-td-session-untitled="true"] .dsh-td-ws-label{white-space:normal;overflow-wrap:anywhere;overflow:visible}
.dsh-td-ws-row[data-td-session-untitled="true"] .dsh-td-ws-label{-webkit-line-clamp:unset;display:block;font-size:12px}
.dsh-td-ws-session-meta{display:block;margin-top:3px;color:var(--td-muted);font-size:11px;font-weight:400;line-height:1.55}
.dsh-td-ws-badge{flex:none;padding:0 4px;border:1px solid var(--td-line);border-radius:999px;color:var(--td-faint);font-size:9px;line-height:14px}
.dsh-td-ws-more{width:28px;height:32px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--td-muted);font:inherit;line-height:1;cursor:pointer}
.dsh-td-ws-more:hover,.dsh-td-ws-more[aria-expanded="true"]{background:var(--td-hover);color:var(--td-ink)}
.dsh-td-ws-menu{grid-column:1/-1;min-width:0;margin:0 2px 6px;padding:4px;border:1px solid var(--td-line);border-radius:7px;background:var(--td-card)}
.dsh-td-ws-menu button{display:flex;width:100%;padding:6px 8px;border:0;border-radius:var(--dsw-radius-xs,5px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-menu button:hover:not(:disabled){background:var(--td-hover)}
.dsh-td-ws-menu button:disabled{opacity:.5;cursor:default}
.dsh-td-ws-sep{height:1px;margin:4px 2px;background:var(--td-line)}
.dsh-td-ws-note{grid-column:1/-1;padding:6px 8px;color:var(--td-muted);font-size:12px;line-height:1.5;word-break:break-word}
.dsh-td-ws-note.is-error{color:var(--td-danger)}
.dsh-td-ws-empty{padding:14px 8px;color:var(--td-muted);font-size:12px}
.dsh-td-ws-rename{min-width:0;width:100%;height:36px;padding:0 6px;border:1px solid var(--td-accent);border-radius:6px;background:var(--td-card);color:inherit;font:inherit}
.dsh-td-canvas-rename-form{grid-column:1/-1;display:flex;flex-direction:column;gap:6px;min-width:0;padding:4px}
.dsh-td-canvas-rename-actions{display:flex;flex-wrap:wrap;gap:8px}
.dsh-td-canvas-rename-actions button{min-height:32px;padding:4px 10px;border:1px solid var(--td-line);border-radius:5px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.dsh-td-canvas-rename-actions button:first-child{border-color:var(--td-accent);color:var(--td-accent)}
.dsh-td-canvas-rename-form small{font-size:11px;line-height:1.5;color:var(--td-muted)}
.dsh-td-canvas-rename-form [role="alert"]{color:var(--td-danger)}
.dsh-td-ws-watermark{padding:12px 8px 4px;color:var(--td-faint);font-size:11px}
.dsh-td-ws-add{display:flex;align-items:center;gap:4px;width:100%;padding:4px 8px;border:1px dashed var(--td-border-strong);border-radius:var(--dsw-radius-sm,7px);background:transparent;color:var(--td-muted);font:inherit;font-size:11px;cursor:pointer}
.dsh-td-ws-add:hover{background:var(--td-hover);color:var(--td-ink)}
.dsh-td-ws-hit{display:flex;flex-direction:column;gap:2px;width:100%;padding:5px 8px;border:0;border-radius:var(--dsw-radius-sm,7px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-td-ws-hit:hover{background:var(--td-hover)}
.dsh-td-ws-hit-title{font-size:11px}
.dsh-td-ws-hit-snippet{color:var(--td-faint);font-size:10px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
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
@media(prefers-reduced-motion:reduce){.dsh-td-chevron,.dsh-td-sidebar-brand-btn,.dsh-td-sidebar-icon,.dsh-td-sidebar-return,.dsh-td-ws-manage>summary{transition:none!important}}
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

      // Keep the host layout/account services, while owning the visible shell.
      // Registered panel metadata remains reactive: optional plugins retain a
      // reachable entry without occupying the canvas's primary navigation.
      const CanvasSidebar = ({ collapsed, usePanelInfo, renderSlot }) => {
        const activePanel = usePanelInfo((info) => info.activePanelId)
        const toggleRef = React.useRef(null)
        const [toolsOpen, setToolsOpen] = React.useState(false)
        const [workspaceManagementOpen, setWorkspaceManagementOpen] = React.useState(false)
        const [homeError, setHomeError] = React.useState(null)
        const readPanels = () => ctx.slots.entriesOfSlot('sidebar.panellist')
          .map(({ options }) => ({ id: options.id, order: options.order ?? 0,
            label: typeof options.label === 'function' ? options.label() : options.label ?? options.id }))
          .filter((panel) => panel.id !== WORKBENCH_PANEL_ID)
          .sort((a, b) => a.order - b.order)
        const [panels, setPanels] = React.useState(readPanels)
        React.useEffect(() => {
          if (collapsed) toggleRef.current?.focus()
        }, [collapsed])
        React.useEffect(() => {
          const sync = () => setPanels(readPanels())
          const offPanels = ctx.slots.subscribe('sidebar.panellist', sync)
          const offLocale = ctx.locale.subscribe(sync)
          sync()
          return () => { offPanels(); offLocale() }
        }, [])
        const toggle = () => {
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
        const [query, setQuery] = React.useState('')
        const [browserView, setBrowserView] = React.useState('canvas')
        const [sessionQuery, setSessionQuery] = React.useState('')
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

        // Content search runs on the Host, so it can find a turn whose title
        // does not match. A failure is never rendered as "no match".
        React.useEffect(() => {
          const trimmed = sessionQuery.trim()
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
        }, [sessionQuery])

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
        const sessionLabel = (session) => bridgeApi?.sessionLabel?.(session) ?? (session.title || session.id)
        const projectRows = (projectState.projects ?? [])
          .filter((project) => project.archived !== true)
          .filter((project) => needle === '' || project.name.toLowerCase().includes(needle))
        const archivedCanvasRows = (projectState.projects ?? [])
          .filter((project) => project.archived === true)
          .filter((project) => needle === '' || project.name.toLowerCase().includes(needle))
        const archived = new Set(workspaceState?.archivedSessionIds ?? [])
        const scopedAssociations = associations.status === 'ready'
          ? associations.items.filter(item => sessionFilter === '' || item.projectId === sessionFilter) : []
        const associatedIds = new Set(scopedAssociations.map(item => item.sessionId))
        const inScope = id => sessionFilter === '' || (associations.status === 'ready' && associatedIds.has(id))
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
        const sessionRows = []
        const archivedRows = []
        const seen = new Set()
        for (const id of sessionState?.ids ?? []) {
          if (seen.has(id)) continue
          const row = sessionState?.byId?.[id]
          if (row === undefined || row === null || row.origin === 'subagent') continue
          if (!inScope(id)) continue
          // Blank rows are New Session placeholders; the host header already
          // owns that action, so only the current one stays visible.
          if (row.blank === true && row.id !== currentId && !associatedIds.has(id)) continue
          seen.add(id)
          if (archived.has(id)) archivedRows.push(row)
          else sessionRows.push(row)
        }
        sessionRows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        const sessionNeedle = sessionQuery.trim().toLowerCase()
        const matches = (row) => sessionNeedle === '' || sessionLabel(row).toLowerCase().includes(sessionNeedle)
        const pinnedRows = pinnedOrder
          .map((id) => sessionRows.find((row) => row.id === id))
          .filter((row) => row !== undefined && matches(row))
        const restRows = sessionRows.filter((row) => !pinned.has(row.id) && matches(row))
        const visibleRest = restRows.slice(0, 40)
        const workspaceItems = workspaceState?.items ?? []
        const visibleArchived = archivedRows.filter(matches).slice(0, 40)
        const contentItems = content.items.filter(item => inScope(item?.sessionId))
        const unavailableAssociations = sessionFilter === '' ? [] : scopedAssociations.filter(item => !sessionState?.byId?.[item.sessionId])
          .filter((item, index, items) => items.findIndex(other => other.sessionId === item.sessionId) === index)
        const canReference = bridgeError === null && projectState.source === 'project' && projectState.readOnly === false
          && !projectState.switchingProject && projectState.projects?.some(project => project.id === projectState.activeId && !project.archived)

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
          try {
            const id = await callBridge('createProject')
            if (typeof id === 'string' && id !== '') {
              ctx.layout.selectPanel(WORKBENCH_PANEL_ID)
              // Name it in place: one interaction, keyboard-complete.
              setCanvasRenaming({ id, draft: '未命名画布', created: true })
              setMenuId(null)
            }
          } catch (error) {
            setCanvasNote({ kind: 'error', text: `新建画布失败：${describeError(error)}` })
          }
        }
        const closeCanvasRename = (id) => {
          setCanvasRenaming(current => current?.id === id ? null : current)
          requestAnimationFrame(() => {
            const row = document.querySelector(`[data-td-project="${CSS.escape(id)}"]`)
            ;(row ?? document.querySelector('[data-td-workspaces-search]'))?.focus()
          })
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
              ? h('div', { className: 'dsh-td-canvas-rename-form' }, h('input', {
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
                  if (event.nativeEvent.isComposing || canvasRenameBusy) return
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
                className: 'dsh-td-ws-row' + (canvas.id === projectState.activeId ? ' is-active' : ''),
                title: canvas.name,
                'aria-current': canvas.id === projectState.activeId ? 'true' : undefined,
                'data-td-project': isArchived ? undefined : canvas.id,
                'data-td-canvas-archived': isArchived ? canvas.id : undefined,
                onClick: open,
              },
                h(SidebarIcon, { name: 'canvas', size: 16 }),
                h('span', { className: 'dsh-td-ws-label' }, canvas.name),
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
              menuItem('canvas-sessions', '关联会话', () => {
                setMenuId(null)
                setSessionFilter(canvas.id)
                setSessionQuery('')
                setShowArchived(true)
                setBrowserView('sessions')
                requestAnimationFrame(() => document.querySelector('[data-td-session-filter]')?.focus())
              }),
              isArchived ? null : menuItem('canvas-rename', '重命名', () => {
                setMenuId(null)
                setCanvasNote(null)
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
            try { localStorage.setItem('phytory.default-workspace.v1', workspace.workspaceId) } catch { /* ignore */ }
            if (typeof window?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
              window.dispatchEvent(new CustomEvent('wb-default-workspace-changed', {
                detail: { defaultWorkspaceId: workspace.workspaceId },
              }))
            }
            await callWorkspace('openWorkspace', workspace.workspaceId).catch(() => {})
            setWsNote({ kind: 'ok', text: `已将「${workspace.title || workspace.workspaceId}」设为默认工作区。` })
          } catch (error) {
            setWsNote({ kind: 'error', text: `设置默认工作区失败：${describeError(error)}` })
          }
        }

        const renderWorkspace = (workspace) => {
          const menuKey = `ws:${workspace.workspaceId}`
          const isRenaming = wsRenaming !== null && wsRenaming.workspaceId === workspace.workspaceId
          const isDefault = defaultWorkspaceId === workspace.workspaceId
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
                h(SidebarIcon, { name: 'folder', size: 16 }),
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
          if (sessionQuery.trim() === '' || (sessionFilter !== '' && associations.status !== 'ready')) return null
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
          const label = sessionLabel(session)
          // Preserve the complete display identity; only its typography changes.
          const identityBreak = !session.title?.trim() ? label.indexOf(' · ') : -1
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
                    event.currentTarget.closest('[data-td-session-item]')?.querySelector('[data-td-session-more]')?.focus()
                  }
                },
              })
              : h('button', {
                type: 'button',
                className: 'dsh-td-ws-row' + (session.id === currentId ? ' is-active' : ''),
                title: label,
                'aria-current': session.id === currentId ? 'true' : undefined,
                'data-td-session': session.id,
                'data-td-session-untitled': session.title?.trim() ? 'false' : 'true',
                'data-td-session-archived': isArchived ? 'true' : 'false',
                'data-td-session-pinned': pinned.has(session.id) ? 'true' : 'false',
                onClick: () => { try { openHostSession?.(session.id) } catch { /* host refused */ } },
              },
                h(SidebarIcon, { name: 'session', size: 16 }),
                h('span', { className: 'dsh-td-ws-label' }, identityBreak < 0 ? label : [
                  label.slice(0, identityBreak),
                  h('span', { key: 'identity', className: 'dsh-td-ws-session-meta' }, label.slice(identityBreak + 3)),
                ]),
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
            associations.status !== 'ready' ? null : scopedAssociations.filter(item => item.sessionId === session.id).map(renderAssociationSource),
            note === null ? null : h('div', {
              className: 'dsh-td-ws-note' + (note.kind === 'error' ? ' is-error' : ''),
              role: note.kind === 'error' ? 'alert' : 'status',
              'data-td-session-note': session.id,
            }, note.text),
          )
        }

        const changeView = (view) => {
          setBrowserView(view)
          setMenuId(null)
          if (view === 'canvas') {
            openCanvasWorkbench({
              bridge: bridgeApi,
              selectBeforeLoad: true,
              onSuccess: () => setBridgeError(null),
              onError: setBridgeError,
            })
          }
        }
        const defaultWorkspace = defaultWorkspaceId
          ? workspaceItems.find((workspace) => workspace.workspaceId === defaultWorkspaceId) ?? null
          : null
        const workspaceSummaryLabel = defaultWorkspace
          ? (defaultWorkspace.title?.trim() || defaultWorkspace.workspaceId)
          : tWorkbench('manage')
        const effectiveWsManageOpen = typeof workspaceManagementOpen === 'boolean' ? workspaceManagementOpen : wsManageOpen
        return h('section', { className: 'dsh-td-ws', 'data-td-workspaces': '', 'data-td-browser-view': browserView },
          h('details', {
            className: 'dsh-td-sidebar-disclosure dsh-td-ws-manage',
            'data-td-workspace-management': '',
            'data-has-default': defaultWorkspace !== null ? 'true' : 'false',
            open: effectiveWsManageOpen,
            onToggle: (event) => {
              const nextOpen = Boolean(event.currentTarget.open)
              if (typeof workspaceManagementOpen !== 'boolean') setWsManageOpen(nextOpen)
              onWorkspaceManagementOpenChange?.(nextOpen)
            },
          },
            h('summary', { title: workspaceSummaryLabel },
              h(SidebarIcon, { name: 'folder', size: 16 }),
              h('span', {
                className: 'dsh-td-ws-manage-label',
                'data-td-workspace-summary-label': '',
                title: workspaceSummaryLabel,
              }, workspaceSummaryLabel),
              defaultWorkspace
                ? h('span', { className: 'dsh-td-ws-default-tag', 'data-td-workspace-summary-default': '' }, tWorkbench('defaultBadge'))
                : null,
              h('span', { className: 'dsh-td-chevron' }, h(SidebarIcon, { name: 'chevron', size: 14 }))),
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
              }, wsNote.text)),
          ),
          h('div', { className: 'dsh-td-ws-tabs', role: 'tablist', 'aria-label': tWorkbench('objects'),
            onKeyDown: (event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const next = event.key === 'Home' ? 'canvas' : event.key === 'End' ? 'sessions'
                : event.target.dataset.tdBrowserTab === 'canvas' ? 'sessions' : 'canvas'
              event.currentTarget.querySelector(`[data-td-browser-tab="${next}"]`)?.focus()
            } },
            ['canvas', 'sessions'].map((view) => h('button', { key: view, type: 'button', role: 'tab',
              className: 'dsh-td-ws-tab', id: `td-browser-tab-${view}`, 'aria-controls': `td-browser-${view}`,
              'aria-selected': browserView === view, tabIndex: browserView === view ? 0 : -1,
              'data-td-browser-tab': view, onClick: () => changeView(view) },
              tWorkbench(view === 'canvas' ? 'canvasTab' : 'sessionTab')))),
          h('label', { className: 'dsh-td-ws-search-wrap' }, h(SidebarIcon, { name: 'search', size: 15 }),
            h('input', {
              className: 'dsh-td-ws-search', type: 'search',
              value: browserView === 'canvas' ? query : sessionQuery,
              placeholder: tWorkbench(browserView === 'canvas' ? 'canvasSearch' : 'sessionSearch'),
              'aria-label': tWorkbench(browserView === 'canvas' ? 'canvasSearch' : 'sessionSearch'),
              'data-td-workspaces-search': '',
              onChange: (event) => browserView === 'canvas' ? setQuery(event.target.value) : setSessionQuery(event.target.value),
            })),
          h('div', { className: 'dsh-td-ws-scroll' },
            h('div', { id: 'td-browser-canvas', role: 'tabpanel', 'aria-labelledby': 'td-browser-tab-canvas',
              hidden: browserView !== 'canvas' },
            h('div', { className: 'dsh-td-ws-section' },
              tWorkbench('saved'), ' · ', projectRows.length,
              h('button', {
                type: 'button',
                className: 'dsh-td-ws-section-toggle',
                'data-td-canvas-add': '',
                title: tWorkbench('newCanvas'),
                onClick: () => { void addCanvas() },
              }, h(SidebarIcon, { name: 'plus', size: 14 }), tWorkbench('newCanvas'))),
            projectState.source === 'corpus'
              ? h('div', { className: 'dsh-td-ws-item' },
                h('button', {
                  type: 'button',
                  className: 'dsh-td-ws-row is-active',
                  'data-td-corpus': '',
                  'aria-current': 'true',
                  onClick: () => { try { ctx.layout.selectPanel(WORKBENCH_PANEL_ID) } catch { /* host has no panel mode */ } },
                }, h('span', { className: 'dsh-td-ws-dot' }), h('span', { className: 'dsh-td-ws-label' }, tWorkbench('corpus'))))
              : null,
            // No saved canvas is a state of its own even while the sample corpus
            // is the open graph, so it names the action that fixes it.
            projectRows.length === 0
              ? h('div', { className: 'dsh-td-ws-empty', 'data-td-canvases-empty': '' },
                tWorkbench(needle ? 'noCanvasMatch' : 'noCanvases'),
                ' ',
                needle ? null : h('button', {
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
              bridgeError === null ? null : h('div', { className: 'dsh-td-ws-note is-error', role: 'alert' }, bridgeError),
            ),
            h('div', { id: 'td-browser-sessions', role: 'tabpanel', 'aria-labelledby': 'td-browser-tab-sessions',
              hidden: browserView !== 'sessions' },
              h('label', { className: 'dsh-td-session-filter' }, '查看范围',
                h('select', { value: sessionFilter, 'aria-label': '会话所属画布', 'data-td-session-filter': '',
                  onChange: event => { setSessionFilter(event.target.value); setMenuId(null); setShowArchived(true) } },
                h('option', { value: '' }, '全部会话'),
                !sessionFilter || filterProjects.has(sessionFilter) ? null : h('option', { value: sessionFilter }, '原画布不可确认'),
                [...filterProjects.values()].map(project => h('option', { key: project.id, value: project.id },
                  `${project.name}${lifecycleLabel(project.lifecycle) ? ` · ${lifecycleLabel(project.lifecycle)}` : ''}`)))),
              associations.status === 'error' || !bridgeApi ? h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-association-error': '' },
                `关联记录无法读取：${associations.error ?? '画布桥尚不可用'}。`,
                h('button', { type: 'button', onClick: () => setAssociationReload(value => value + 1) }, '重新读取')) : null,
              sessionFilter && associations.status === 'loading' ? h('div', { className: 'dsh-td-ws-note', role: 'status' }, '读取关联会话…') : null,
              sessionFilter && associations.status === 'ready' && scopedAssociations.length === 0
                ? h('div', { className: 'dsh-td-ws-empty', 'data-td-associations-empty': '' }, '此画布还没有关联会话。新研究执行会在这里出现；旧会话可在“全部会话”的菜单中明确关联。') : null,
              sessionFilter && filterProject?.lifecycle === 'deleted' ? h('div', { className: 'dsh-td-ws-note' }, '原画布已删除；会话保留。停止运行中的任务仍需单独操作。') : null,
              unavailableAssociations.map(item => h('div', { key: item.sessionId, className: 'dsh-td-ws-note',
                'data-td-association-unavailable': item.sessionId },
                renderAssociationSource(item), `会话 ${item.sessionId} 未在宿主列表中，可能已不可用。`,
                h('button', { type: 'button', onClick: () => {
                  try { openHostSession?.(item.sessionId) } catch (error) { setSessionError(describeError(error)) }
                } }, '打开原会话'))),
              h('div', { className: 'dsh-td-ws-section' }, tWorkbench('saved'), ' · ', restRows.length + pinnedRows.length,
                h('button', { type: 'button', className: 'dsh-td-ws-section-toggle', 'data-td-session-add': '',
                  'aria-label': '新建会话', onClick: () => {
                    setSessionError(null)
                    setSessionFilter('')
                    void callWorkspace('startSession').catch((error) => setSessionError(describeError(error)))
                  } }, h(SidebarIcon, { name: 'plus', size: 14 }), '新会话')),
              sessionError === null ? null : h('div', { className: 'dsh-td-ws-note is-error', role: 'alert' }, sessionError),
            pinnedRows.length === 0 ? null : h('div', { className: 'dsh-td-ws-section', 'data-td-pinned-section': '' }, '置顶'),
            pinnedRows.map((session) => renderSession(session, false)),
            sessionFilter === '' && visibleRest.length === 0 && pinnedRows.length === 0
              ? (sessionQuery.trim() === '' ? h('div', { className: 'dsh-td-ws-empty', 'data-td-sessions-empty': '' }, tWorkbench('noSessions')) : null)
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
            sessionQuery.trim() === '' || visibleRest.length > 0 || pinnedRows.length > 0 || visibleArchived.length > 0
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
