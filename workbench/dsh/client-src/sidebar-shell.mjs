/**
 * Sidebar, Workspace/Session Tree, Welcome Notice & Theme/Presentation Controller module.
 *
 * Exports pure theme normalization, Presentation Mode collapse transitions,
 * workspace/canvas/session filtering, upstream locale rebranding, and the
 * injectable `createSidebarShellComponents(...)` factory for Cordis slots.
 */

import { createFloatingPopover } from './floating-popover.mjs'
import { WORKBENCH_PANEL_ID } from './host-bridge.mjs'
import { describeError } from './model-connection.mjs'

export const WB_NS = 'dsh-thoughtdag-workbench'
export const PHYTORY_THEME_KEY = 'thoughtdag.workbench.theme'
export const SIDEBAR_SECTIONS_KEY = 'thoughtdag.sidebar.sections.v1'
export const CANVAS_FOLD_LIMIT = 6
export const SESSION_PAGE_SIZE = 40
export const SIDEBAR_NOTE_DISMISS_MS = 3500
export const WELCOME_NOTICE_SETTINGS_NS = 'ui-settings-general'
export const WELCOME_NOTICE_ACK_FIELD = 'welcomeNoticeVersion'
export const WELCOME_NOTICE_VERSION = '2026-09-28.1'

export const WORKBENCH_LOCALE_DICTS = Object.freeze({
  zh: Object.freeze({
    panel: '工作台',
    workspaces: '工作区',
    search: '搜索画布或会话',
    clearSearch: '清除搜索',
    navigation: '研究导航',
    expand: '展开侧边栏',
    collapse: '收起侧边栏',
    home: '返回工作台',
    tools: '工具与管理',
    domainPacks: '领域包',
    domainPacksAlertBoth: '{degraded} 个领域包异常，{missing} 个数据集槽位缺失',
    domainPacksAlertDegraded: '{degraded} 个领域包降级或异常',
    domainPacksAlertMissing: '{missing} 个领域包缺少数据集绑定',
    domainPacksAlertGeneric: '领域包存在异常或缺失数据集',
    domainPacksReadOnly: '当前处于只读状态，暂时无法打开领域包设置。',
    manage: '工作区管理',
    manageShort: '管理',
    defaultBadge: '默认',
    allWorkspaces: '全部工作区',
    workspaceScope: '工作区视角',
    workspaceFilter: '按工作区筛选',
    createOrSelectWorkspace: '建立或选择本地工作区',
    noWorkspacesYet: '尚未登记本地工作区，点击下方按钮建立或选择。',
    closeNotice: '关闭提示',
    unboundBadge: '未绑定',
    unboundCanvases: '未绑定画布',
    noWorkspaceCanvases: '当前工作区还没有画布',
    createFirstCanvas: '新建第一张画布',
    canvasLinkedBadge: '关联画布',
    objects: '研究对象',
    canvasTab: '画布',
    sessionTab: '会话记录',
    canvasSearch: '查找画布',
    sessionSearch: '搜索会话标题或内容',
    newCanvas: '新建画布',
    newSession: '新会话',
    noCanvasMatch: '没有匹配的画布',
    saved: '已保存',
    openInHostSession: '在宿主原会话中打开',
    canvases: '画布',
    corpus: '默认画布',
    tutorialCanvas: '教程导览',
    sessions: '会话',
    noCanvases: '还没有画布',
    noSessions: '没有可读会话',
    untitledSession: '未命名会话',
    titleSearchOnly: '当前仅按标题搜索',
    noTitleMatch: '标题没有匹配。',
    expandAll: '展开全部',
    collapseList: '收起',
    loadMoreSessionsTemplate: '显示更多（剩余 {count} 条）',
    confirmCancel: '取消',
    confirmArchiveSessionTitle: '归档运行中的会话？',
    confirmArchiveSessionBody: '「{title}」有 {count} 个任务正在运行，归档会先停止这些任务。',
    confirmArchiveSessionConfirm: '停止任务并归档',
    confirmRemoveWorkspaceTitle: '移除工作区登记？',
    confirmRemoveWorkspaceBody: '仅将「{title}」从工作区列表移除，不会删除本地目录、文件或历史会话。',
    confirmRemoveWorkspaceConfirm: '移除登记',
    confirmDeleteCanvasTitle: '删除画布？',
    confirmDeleteCanvasBody: '删除后，「{name}」中的节点与画布内容将无法恢复；底层已保存的对话会话与本地工作区文件不受影响。',
    confirmDeleteCanvasConfirm: '删除画布',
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
    mcMenuHostSettings: '宿主高级设置',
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
  }),
  en: Object.freeze({
    panel: 'Workbench',
    workspaces: 'Workspaces',
    search: 'Search canvases or sessions',
    clearSearch: 'Clear search',
    navigation: 'Research navigation',
    expand: 'Expand sidebar',
    collapse: 'Collapse sidebar',
    home: 'Back to workbench',
    tools: 'Tools and management',
    domainPacks: 'Domain Packs',
    domainPacksAlertBoth: '{degraded} degraded pack(s), {missing} missing dataset binding(s)',
    domainPacksAlertDegraded: '{degraded} degraded domain pack(s)',
    domainPacksAlertMissing: '{missing} missing dataset binding(s)',
    domainPacksAlertGeneric: 'Domain packs have degraded items or missing datasets',
    domainPacksReadOnly: 'Cannot open Domain Packs settings while read-only.',
    manage: 'Workspace management',
    manageShort: 'Manage',
    defaultBadge: 'Default',
    allWorkspaces: 'All workspaces',
    workspaceScope: 'Workspace scope',
    workspaceFilter: 'Filter by workspace',
    createOrSelectWorkspace: 'Create or select local workspace',
    noWorkspacesYet: 'No local workspaces registered yet. Use the button below to add one.',
    closeNotice: 'Dismiss notice',
    unboundBadge: 'Unbound',
    unboundCanvases: 'Unbound canvases',
    noWorkspaceCanvases: 'No canvases in this workspace yet',
    createFirstCanvas: 'Create first canvas',
    canvasLinkedBadge: 'Canvas linked',
    objects: 'Research objects',
    canvasTab: 'Canvas',
    sessionTab: 'Session records',
    canvasSearch: 'Find a canvas',
    sessionSearch: 'Search session titles or content',
    newCanvas: 'New canvas',
    newSession: 'New session',
    noCanvasMatch: 'No matching canvas',
    saved: 'Saved',
    openInHostSession: 'Open in host chat',
    canvases: 'Canvases',
    corpus: 'Default canvas',
    tutorialCanvas: 'Guided tutorial',
    sessions: 'Sessions',
    noCanvases: 'No canvases yet',
    noSessions: 'No sessions',
    untitledSession: 'Untitled session',
    titleSearchOnly: 'Title search only',
    noTitleMatch: 'No matching titles.',
    expandAll: 'Show all',
    collapseList: 'Show less',
    loadMoreSessionsTemplate: 'Show more ({count} remaining)',
    confirmCancel: 'Cancel',
    confirmArchiveSessionTitle: 'Archive active session?',
    confirmArchiveSessionBody: '"{title}" has {count} active task(s) running. Archiving will stop those tasks first.',
    confirmArchiveSessionConfirm: 'Stop tasks and archive',
    confirmRemoveWorkspaceTitle: 'Remove workspace?',
    confirmRemoveWorkspaceBody: 'Removes "{title}" from your workspace list only. Local folders, files, and session history are preserved.',
    confirmRemoveWorkspaceConfirm: 'Remove workspace',
    confirmDeleteCanvasTitle: 'Delete canvas?',
    confirmDeleteCanvasBody: 'Deleting "{name}" permanently removes its nodes and canvas layout. Saved conversation sessions and local workspace files are unaffected.',
    confirmDeleteCanvasConfirm: 'Delete canvas',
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
  }),
})

export function normalizePhytoryTheme(raw) {
  return raw === 'precision-dark' || raw === 'command-dark' || raw === 'archival-light'
    ? raw
    : 'archival-light'
}

export function readSidebarSectionsState(storage) {
  const defaults = { canvasesOpen: true, sessionsOpen: true }
  try {
    const raw = storage?.getItem?.(SIDEBAR_SECTIONS_KEY)
    if (typeof raw !== 'string' || raw.trim() === '') return defaults
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return defaults
    return {
      canvasesOpen: parsed.canvasesOpen !== false,
      sessionsOpen: parsed.sessionsOpen !== false,
    }
  } catch {
    return defaults
  }
}

export function writeSidebarSectionsState(storage, state) {
  try {
    storage?.setItem?.(
      SIDEBAR_SECTIONS_KEY,
      JSON.stringify({
        canvasesOpen: state?.canvasesOpen !== false,
        sessionsOpen: state?.sessionsOpen !== false,
      }),
    )
  } catch { /* ignore storage quota/privacy errors */ }
}

export function applyHostPhytoryTheme(rawTheme, { doc = null, getThemeService = () => null } = {}) {
  const nextTheme = normalizePhytoryTheme(rawTheme)
  const wantDark = nextTheme !== 'archival-light'
  try {
    doc?.documentElement?.setAttribute?.('data-phytory-theme', nextTheme)
    doc?.body?.setAttribute?.('data-phytory-theme', nextTheme)
  } catch { /* ignore */ }
  try {
    const themeSvc = getThemeService?.()
    if (typeof themeSvc?.setTheme === 'function') {
      const currentScheme = typeof themeSvc.getTheme === 'function' ? themeSvc.getTheme()?.active?.colorScheme : null
      const targetScheme = wantDark ? 'dark' : 'light'
      if (currentScheme !== targetScheme) {
        themeSvc.setTheme(targetScheme)
      }
    } else if (doc?.body) {
      if (wantDark) doc.body.setAttribute?.('data-ds-dark-theme', '')
      else doc.body.removeAttribute?.('data-ds-dark-theme')
    }
  } catch { /* ignore */ }
  return nextTheme
}

export function shouldAutoCollapseForPresentation(mode) {
  const isStageOrLedgerRoute = Boolean(
    mode
    && typeof mode.route === 'string'
    && mode.route !== ''
    && mode.route !== 'canvas'
    && mode.route !== 'aux',
  )
  return Boolean(mode && mode.stagePresentation === true && isStageOrLedgerRoute)
}

export function computePresentationCollapseTransition({
  wasPresenting,
  nextPresenting,
  currentCollapsed,
  collapsedBeforePresentation,
}) {
  if (nextPresenting === wasPresenting) {
    return {
      stagePresenting: wasPresenting,
      collapsedBeforePresentation,
      action: 'none',
      suppressFocus: false,
    }
  }
  if (nextPresenting) {
    return {
      stagePresenting: true,
      collapsedBeforePresentation: currentCollapsed,
      action: currentCollapsed ? 'none' : 'collapse',
      suppressFocus: !currentCollapsed,
    }
  }
  const shouldRestore = collapsedBeforePresentation === false && currentCollapsed === true
  return {
    stagePresenting: false,
    collapsedBeforePresentation: null,
    action: shouldRestore ? 'restore' : 'none',
    suppressFocus: false,
  }
}

export function normalizeFsPath(value) {
  return typeof value === 'string' ? value.replaceAll('\\', '/').replace(/\/+$/, '') : ''
}

export function cwdMatchesWorkspace(cwd, wsPath) {
  const normCwd = normalizeFsPath(cwd)
  const normWs = normalizeFsPath(wsPath)
  if (!normCwd || !normWs) return false
  return normCwd === normWs || normCwd.startsWith(`${normWs}/`)
}

export function resolveSessionTimeBucket(updatedAt, now = Date.now()) {
  const day = 24 * 60 * 60 * 1000
  const at = updatedAt ?? 0
  if (at <= 0) return '更早'
  const age = now - at
  if (age < day) return '今天'
  if (age < 2 * day) return '昨天'
  return '更早'
}

function formatLocalYmd(timestamp) {
  if (typeof timestamp !== 'number' || timestamp <= 0 || !Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function isTemporaryDirectoryPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return false
  const normalized = normalizeFsPath(rawPath)
  const lower = normalized.toLowerCase()
  if (
    lower === '/tmp'
    || lower.startsWith('/tmp/')
    || lower === '/private/tmp'
    || lower.startsWith('/private/tmp/')
    || lower === '/var/folders'
    || lower.startsWith('/var/folders/')
    || lower === '/private/var/folders'
    || lower.startsWith('/private/var/folders/')
    || lower.includes('/temp/')
    || lower.endsWith('/temp')
  ) {
    return true
  }
  const basename = normalized.split('/').filter(Boolean).at(-1) ?? ''
  return /^phytory-verify-/i.test(basename) || /^tmp[-_]/i.test(basename)
}

export function formatSidebarUntitledSessionMeta(session, { workspaces = [] } = {}) {
  if (!session || typeof session !== 'object') return ''
  const timestamp = [session.updatedAt, session.createdAt, session.mtime].find(
    (value) => typeof value === 'number' && value > 0 && Number.isFinite(value),
  )
  const datePart = formatLocalYmd(timestamp)
  const workspaceItems = Array.isArray(workspaces) ? workspaces : []
  const matchedWorkspace = workspaceItems.find((ws) => (
    ws
    && (
      (Array.isArray(ws.sessionIds) && ws.sessionIds.includes(session.id))
      || (session.cwd && cwdMatchesWorkspace(session.cwd, ws.path))
    )
  ))
  const workspaceTitle = typeof matchedWorkspace?.title === 'string' ? matchedWorkspace.title.trim() : ''
  const cwdBasename = typeof session.cwd === 'string' && !isTemporaryDirectoryPath(session.cwd)
    ? (normalizeFsPath(session.cwd).split('/').filter(Boolean).at(-1) ?? '')
    : ''
  const contextPart = workspaceTitle || cwdBasename
  return [datePart, contextPart].filter(Boolean).join(' · ')
}

export function isSessionContentSearchDisabledError(error) {
  if (error === null || error === undefined) return false
  const codes = [error?.code, error?.rpcError?.code]
    .filter((value) => typeof value === 'string')
  if (codes.includes('SESSION_QUERY_SEARCH_DISABLED')) return true
  const rawMessage = [
    error?.message,
    error?.rpcError?.message,
    typeof error === 'string' ? error : '',
  ]
    .filter((value) => typeof value === 'string' && value !== '')
    .join(' ')
  if (/SESSION_QUERY_SEARCH_DISABLED|session search is disabled|openAt\s*["']?never["']?|search[_-]?(?:is[_-]?)?disabled/i.test(rawMessage)) {
    return true
  }
  if (error?.name === 'SessionQueryError' && /disabled|openAt/i.test(rawMessage)) {
    return true
  }
  return false
}

export function extractArchiveActivity(error) {
  if (error === null || typeof error !== 'object') return undefined
  if (error.name !== 'WorkspaceArchiveError') return undefined
  const rpc = error.rpcError
  if (rpc === null || rpc === undefined || rpc.code !== 'workspace/session-active') return undefined
  const activity = rpc.details?.activity
  return Array.isArray(activity) ? activity : []
}

export function formatActivityLabel(entry) {
  if (typeof entry === 'string') return entry
  if (entry !== null && typeof entry === 'object') {
    return String(entry.title ?? entry.label ?? entry.kind ?? entry.name ?? '任务')
  }
  return '任务'
}

export function rebrandUpstreamLocaleDicts(localeService) {
  const dicts = localeService?.dicts
  if (!dicts || typeof dicts.values !== 'function') return false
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
  if (changed && typeof localeService?.publish === 'function' && localeService?.snapshot?.active) {
    localeService.publish(localeService.snapshot.active, false)
  }
  return changed
}

export function filterSidebarProjectsAndSessions({
  projects = [],
  sessions = { ids: [], byId: {} },
  workspaces = [],
  defaultWorkspaceId = null,
  workspaceFilter = '',
  userSelectedWorkspaceFilter = false,
  searchQuery = '',
  sessionFilter = '',
  associations = { status: 'loading', items: [] },
  pinnedSessionIds = [],
  archivedSessionIds = [],
  currentSessionId = null,
  activeSessionModeId = null,
  sessionLimit = SESSION_PAGE_SIZE,
  archivedSessionLimit = SESSION_PAGE_SIZE,
  sessionLabel = (session) => session.title || session.id,
}) {
  const workspaceItems = Array.isArray(workspaces) ? workspaces : []
  const defaultWorkspace = defaultWorkspaceId
    ? workspaceItems.find((workspace) => workspace.workspaceId === defaultWorkspaceId) ?? null
    : null
  const rawFilter = userSelectedWorkspaceFilter
    ? workspaceFilter
    : (defaultWorkspace ? defaultWorkspace.workspaceId : '')
  const effectiveWorkspaceFilter = rawFilter && workspaceItems.some((ws) => ws.workspaceId === rawFilter)
    ? rawFilter
    : ''
  const selectedWorkspace = effectiveWorkspaceFilter
    ? workspaceItems.find((ws) => ws.workspaceId === effectiveWorkspaceFilter) ?? null
    : null

  const needle = searchQuery.trim().toLowerCase()
  const matchesCanvasNeedle = (project) => needle === '' || project.name.toLowerCase().includes(needle)
  const canvasMatchesSelectedWorkspace = (project) => (
    !selectedWorkspace
    || project.workspaceId === selectedWorkspace.workspaceId
  )
  const projectList = Array.isArray(projects) ? projects : []
  const projectRows = projectList
    .filter((project) => project.archived !== true)
    .filter(canvasMatchesSelectedWorkspace)
    .filter(matchesCanvasNeedle)
  const unboundProjectRows = selectedWorkspace
    ? projectList
      .filter((project) => project.archived !== true)
      .filter((project) => !project.workspaceId)
      .filter(matchesCanvasNeedle)
    : []
  const archivedCanvasRows = projectList
    .filter((project) => project.archived === true)
    .filter(canvasMatchesSelectedWorkspace)
    .filter(matchesCanvasNeedle)

  const archived = new Set(Array.isArray(archivedSessionIds) ? archivedSessionIds : [])
  const assocItems = Array.isArray(associations?.items) ? associations.items : []
  const assocReady = associations?.status === 'ready'
  const allAssociatedIds = new Set(assocReady ? assocItems.map(item => item.sessionId) : [])
  const scopedAssociations = assocReady
    ? assocItems.filter(item => sessionFilter === '' || item.projectId === sessionFilter)
    : []
  const associatedIds = new Set(scopedAssociations.map(item => item.sessionId))
  const selectedWsSessionIds = new Set(selectedWorkspace?.sessionIds ?? [])
  const selectedWsCanvasIds = new Set(
    projectList
      .filter((project) => selectedWorkspace && project.workspaceId === selectedWorkspace.workspaceId)
      .map((project) => project.id),
  )

  const sessionMatchesWorkspace = (id, row) => {
    if (!selectedWorkspace) return true
    if (selectedWsSessionIds.has(id)) return true
    if (row && cwdMatchesWorkspace(row.cwd, selectedWorkspace.path)) return true
    if (assocReady && assocItems.some((item) => item.sessionId === id && selectedWsCanvasIds.has(item.projectId))) {
      return true
    }
    return false
  }
  const inScope = (id, row = sessions?.byId?.[id]) => (
    sessionMatchesWorkspace(id, row)
    && (sessionFilter === '' || (assocReady && associatedIds.has(id)))
  )

  const pinnedOrder = (Array.isArray(pinnedSessionIds) ? pinnedSessionIds : []).filter((id) => typeof id === 'string')
  const pinned = new Set(pinnedOrder)
  const sessionRows = []
  const archivedRows = []
  const seen = new Set()
  for (const id of sessions?.ids ?? []) {
    if (seen.has(id)) continue
    const row = sessions?.byId?.[id]
    if (row === undefined || row === null || row.origin === 'subagent') continue
    if (!inScope(id, row)) continue
    if (row.blank === true && row.id !== currentSessionId && row.id !== activeSessionModeId && !associatedIds.has(id)) continue
    seen.add(id)
    if (archived.has(id)) archivedRows.push(row)
    else sessionRows.push(row)
  }
  sessionRows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  const matches = (row) => (
    needle === ''
    || sessionLabel(row).toLowerCase().includes(needle)
    || (!row.title?.trim() && formatSidebarUntitledSessionMeta(row, { workspaces: workspaceItems }).toLowerCase().includes(needle))
  )
  const pinnedRows = pinnedOrder
    .map((id) => sessionRows.find((row) => row.id === id))
    .filter((row) => row !== undefined && matches(row))
  const restRows = sessionRows.filter((row) => !pinned.has(row.id) && matches(row))
  const normalizedSessionLimit = typeof sessionLimit === 'number' && Number.isFinite(sessionLimit) && sessionLimit > 0
    ? sessionLimit
    : SESSION_PAGE_SIZE
  const normalizedArchivedLimit = typeof archivedSessionLimit === 'number' && Number.isFinite(archivedSessionLimit) && archivedSessionLimit > 0
    ? archivedSessionLimit
    : SESSION_PAGE_SIZE
  const visibleRest = restRows.slice(0, normalizedSessionLimit)
  const visibleArchived = archivedRows.filter(matches).slice(0, normalizedArchivedLimit)
  const unavailableAssociations = sessionFilter === ''
    ? []
    : scopedAssociations
      .filter(item => !sessions?.byId?.[item.sessionId])
      .filter((item, index, items) => items.findIndex(other => other.sessionId === item.sessionId) === index)

  return {
    workspaceItems,
    defaultWorkspace,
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
  }
}

export function createSidebarShellComponents({
  React,
  ctx,
  hostBridge,
  loadWorkbench,
  bridgeReady,
  tWorkbench = (k) => k,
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

  const setTimer = (fn, ms) => (typeof win?.setTimeout === 'function' ? win.setTimeout(fn, ms) : setTimeout(fn, ms))
  const clearTimer = (id) => (typeof win?.clearTimeout === 'function' ? win.clearTimeout(id) : clearTimeout(id))
  const formatWorkbenchText = (key, params = {}) => {
    let text = String(tWorkbench(key) ?? '')
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value ?? ''))
    }
    return text
  }

  const SidebarIcon = ({ name = 'canvas', size = 18 }) => {
    const paths = {
      canvas: 'M5 4h4v4H5zM15 15h4v4h-4zM5 15h4v4H5zM7 8v7m2-9h8v9',
      session: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3H3V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
      search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
      plus: 'M12 5v14M5 12h14',
      collapse: 'M9 4v16M4 4h16v16H4zM16 9l-3 3 3 3',
      expand: 'M9 4v16M4 4h16v16H4zM13 9l3 3-3 3',
      folder: 'M3 6h7l2 3h9v11H3z',
      tools: 'M4 7h16M4 17h16M8 4v6M16 14v6',
      packs: 'M12 3L4 7.5v9L12 21l8-4.5v-9L12 3ZM4 7.5L12 12l8-4.5M12 12v9',
      chevron: 'M9 5l7 7-7 7',
      arrowLeft: 'M19 12H5m6-6l-6 6 6 6',
      lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
      close: 'M6 6l12 12M18 6L6 18',
    }
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        'data-td-icon': name,
      },
      h('path', { d: paths[name] ?? paths.canvas }),
    )
  }

  const WorkbenchIcon = ({ size }) => h(
    'svg',
    {
      width: size ?? 16,
      height: size ?? 16,
      viewBox: '0 0 16 16',
      'aria-hidden': 'true',
      'data-dsh-workbench-icon': '',
    },
    h('path', {
      d: 'M3 2h4v4H3zM3 10h4v4H3zM11 10h4v4h-4zM5 6v4m2-6h6v6',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
  )

  const useBrand = () => {
    const [brand, setBrand] = React.useState(null)
    React.useEffect(() => {
      let active = true
      loadWorkbench().then(module => { if (active) setBrand(module.BRAND) }).catch(() => {})
      return () => { active = false }
    }, [])
    return brand
  }

  const renderBrandVectorSvg = ({ size, omitTitle, label }) => h(
    'svg',
    {
      className: 'dsh-td-brand-mark-dark',
      width: size,
      height: size,
      viewBox: '0 0 32 32',
      fill: 'none',
      role: 'img',
      'aria-label': label,
      'data-phytory-mark-dark': '',
    },
    !omitTitle ? h('title', null, label) : null,
    h('rect', {
      x: 1,
      y: 1,
      width: 30,
      height: 30,
      rx: 7.5,
      className: 'dsh-td-brand-mark-frame',
    }),
    h('path', {
      d: 'M10.5 24.5V7.5H17a5.5 5.5 0 0 1 0 11H10.5',
      className: 'dsh-td-brand-mark-glyph',
    }),
    h('path', {
      d: 'M11.6 17.4L17.6 11.4',
      className: 'dsh-td-brand-mark-twig',
    }),
    h('path', {
      d: 'M14.2 14.8C12.7 13.5 12.8 11.2 14.3 10.1C15.7 11.3 15.6 13.5 14.2 14.8ZM15.8 13.2C16 11.3 17.5 10 19.3 10.1C19.2 11.9 17.7 13.2 15.8 13.2ZM14.8 15.4C16.3 14.3 18.4 14.4 19.5 15.8C18.1 17 16.1 16.8 14.8 15.4Z',
      className: 'dsh-td-brand-mark-leaf',
    }),
  )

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
    const resolvedWsId = typeof workspace?.workspaceId === 'string' && workspace.workspaceId.trim()
      ? workspace.workspaceId.trim()
      : (typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null)
    const resolvedCwd = typeof workspace?.path === 'string' && workspace.path.trim()
      ? workspace.path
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

  const CanvasSidebar = ({ collapsed, usePanelInfo, renderSlot }) => {
    const activePanel = usePanelInfo((info) => info.activePanelId)
    const toggleRef = React.useRef(null)
    const collapsedRef = React.useRef(collapsed)
    collapsedRef.current = collapsed
    const stagePresentingRef = React.useRef(false)
    const collapsedBeforePresentationRef = React.useRef(null)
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
      domainPackHealth: { hasDegradedOrMissingDatasets: false, degradedCount: 0, missingDatasetCount: 0 },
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
      let offHealth = () => {}
      const normalizePackHealth = (raw) => ({
        hasDegradedOrMissingDatasets: Boolean(raw?.hasDegradedOrMissingDatasets),
        degradedCount: typeof raw?.degradedCount === 'number' && Number.isFinite(raw.degradedCount) ? raw.degradedCount : 0,
        missingDatasetCount: typeof raw?.missingDatasetCount === 'number' && Number.isFinite(raw.missingDatasetCount) ? raw.missingDatasetCount : 0,
      })
      bridgeReady.then((bridge) => {
        if (!alive || !bridge) return
        const syncStagePresentation = () => {
          if (!alive) return
          try {
            const mode = typeof bridge.readWorkbenchMode === 'function' ? bridge.readWorkbenchMode() : null
            const liveHealth = mode?.domainPackHealth
              ?? (typeof bridge.readDomainPackHealth === 'function' ? bridge.readDomainPackHealth() : null)
            if (mode && typeof mode === 'object') {
              setRailMode({
                route: typeof mode.route === 'string' && mode.route ? mode.route : 'canvas',
                workspaceId: typeof mode.workspaceId === 'string' ? mode.workspaceId : null,
                workspaceFilter: typeof mode.workspaceFilter === 'string' ? mode.workspaceFilter : '',
                settingsCategory: typeof mode.settingsCategory === 'string' ? mode.settingsCategory : null,
                settingsSection: typeof mode.settingsSection === 'string' ? mode.settingsSection : null,
                domainPackHealth: normalizePackHealth(liveHealth),
              })
            } else if (liveHealth && typeof liveHealth === 'object') {
              setRailMode((prev) => ({
                ...prev,
                domainPackHealth: normalizePackHealth(liveHealth),
              }))
            }
            const nextPresenting = shouldAutoCollapseForPresentation(mode)
            const transition = computePresentationCollapseTransition({
              wasPresenting: stagePresentingRef.current,
              nextPresenting,
              currentCollapsed: collapsedRef.current,
              collapsedBeforePresentation: collapsedBeforePresentationRef.current,
            })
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
        if (typeof bridge.subscribeDomainPackHealth === 'function') {
          offHealth = bridge.subscribeDomainPackHealth(syncStagePresentation) || (() => {})
        }
      }).catch(() => {})
      return () => {
        alive = false
        offMode()
        offHealth()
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
    const openDomainPacks = () => {
      setHomeError(null)
      selectWorkbenchPanel()
      void bridgeReady.then((bridge) => {
        if (typeof bridge?.openSettingsSection !== 'function') {
          throw new Error('Workbench settings bridge unavailable')
        }
        const opened = bridge.openSettingsSection('desktop-domain-packs')
        if (opened === false) {
          setHomeError(tWorkbench('domainPacksReadOnly'))
        }
      }).catch((error) => {
        setHomeError(describeError(error))
      })
    }
    const isWorkbenchActive = activePanel === workbenchPanelId
    const showReturnBar = !isWorkbenchActive && !collapsed
    const isDomainPacksActive = isWorkbenchActive
      && railMode.route === 'aux'
      && (railMode.settingsSection === 'desktop-domain-packs' || railMode.settingsCategory === 'packs')
    const packHealth = railMode.domainPackHealth ?? { hasDegradedOrMissingDatasets: false, degradedCount: 0, missingDatasetCount: 0 }
    const hasDomainPackAlert = Boolean(packHealth.hasDegradedOrMissingDatasets)
    const domainPackAlertLabel = !hasDomainPackAlert
      ? ''
      : (packHealth.degradedCount > 0 && packHealth.missingDatasetCount > 0
        ? formatWorkbenchText('domainPacksAlertBoth', {
          degraded: packHealth.degradedCount,
          missing: packHealth.missingDatasetCount,
        })
        : packHealth.degradedCount > 0
          ? formatWorkbenchText('domainPacksAlertDegraded', { degraded: packHealth.degradedCount })
          : packHealth.missingDatasetCount > 0
            ? formatWorkbenchText('domainPacksAlertMissing', { missing: packHealth.missingDatasetCount })
            : tWorkbench('domainPacksAlertGeneric'))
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
          const wsItems = ctx.workspaces?.list?.getSnapshot?.()?.items ?? []
          const rawWsId = (typeof liveMode.workspaceFilter === 'string' && liveMode.workspaceFilter.trim())
            || (typeof liveMode.workspaceId === 'string' && liveMode.workspaceId.trim())
            || ''
          const targetWs = rawWsId ? (wsItems.find((ws) => ws.workspaceId === rawWsId) ?? null) : null
          await createNewSessionInScope({
            workspace: targetWs,
            workspaceId: targetWs ? targetWs.workspaceId : (rawWsId || null),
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
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-sidebar-panel',
              'aria-label': tWorkbench('domainPacks'),
              'data-td-tools-domain-packs': '',
              'aria-current': isDomainPacksActive ? 'page' : undefined,
              onClick: openDomainPacks,
            },
            h(SidebarIcon, { name: 'packs', size: 16 }),
            h('span', { className: 'dsh-td-sidebar-panel-label' }, tWorkbench('domainPacks')),
            hasDomainPackAlert
              ? h('span', {
                className: 'dsh-td-domain-packs-dot',
                'data-td-domain-packs-alert': '',
                role: 'img',
                title: domainPackAlertLabel,
                'aria-label': domainPackAlertLabel,
              })
              : null,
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

  const BoundaryConfirmDialog = ({
    open,
    titleId,
    bodyId,
    title,
    body,
    items = [],
    confirmLabel,
    cancelLabel = tWorkbench('confirmCancel'),
    confirmTone = 'danger',
    confirmAttr,
    cancelAttr,
    dialogAttr,
    dialogAttrValue = '',
    onConfirm,
    onCancel,
    returnFocusRef = null,
  }) => {
    const dialogRef = React.useRef(null)
    const cancelBtnRef = React.useRef(null)
    const pressedOutsideRef = React.useRef(false)
    const dismissedRef = React.useRef(false)
    const onCancelRef = React.useRef(onCancel)
    onCancelRef.current = onCancel

    const restoreFocus = () => {
      const target = returnFocusRef?.current ?? null
      if (target && typeof target.focus === 'function') {
        target.focus()
      }
    }

    const dismiss = () => {
      if (dismissedRef.current) return
      dismissedRef.current = true
      const dialog = dialogRef.current
      if (dialog?.open && typeof dialog.close === 'function') {
        try { dialog.close() } catch { /* ignore */ }
      }
      onCancelRef.current?.()
      restoreFocus()
    }

    const isPointerOutside = (event, dialog) => {
      if (!dialog || typeof dialog.getBoundingClientRect !== 'function') return false
      if (typeof event?.clientX !== 'number' || typeof event?.clientY !== 'number') return false
      const rect = dialog.getBoundingClientRect()
      if (!rect || (rect.width === 0 && rect.height === 0)) return false
      return (
        event.clientX < rect.left
        || event.clientX > rect.right
        || event.clientY < rect.top
        || event.clientY > rect.bottom
      )
    }

    const hasNativeClosedBy = () => {
      try {
        const ctor = (win ?? globalThis)?.HTMLDialogElement
        return typeof ctor === 'function' && 'closedBy' in ctor.prototype
      } catch {
        return false
      }
    }

    React.useEffect(() => {
      if (!open) return undefined
      dismissedRef.current = false
      pressedOutsideRef.current = false
      const dialog = dialogRef.current
      if (!dialog) return undefined
      if (!dialog.open && typeof dialog.showModal === 'function') {
        try { dialog.showModal() } catch { /* already open */ }
      }
      cancelBtnRef.current?.focus?.()
      return () => {
        if (dialog.open && typeof dialog.close === 'function') {
          try { dialog.close() } catch { /* ignore */ }
        }
      }
    }, [open])

    if (!open) return null

    return h(
      'dialog',
      {
        ref: dialogRef,
        className: 'dsh-td-confirm-dialog',
        closedby: 'any',
        'aria-labelledby': titleId,
        'aria-describedby': bodyId,
        ...(dialogAttr ? { [dialogAttr]: dialogAttrValue } : {}),
        onCancel: (event) => {
          event.preventDefault?.()
          dismiss()
        },
        onClose: () => {
          if (!dismissedRef.current) dismiss()
        },
        onPointerDown: (event) => {
          if (hasNativeClosedBy()) return
          const dialog = dialogRef.current
          pressedOutsideRef.current = event.target === dialog && isPointerOutside(event, dialog)
        },
        onPointerUp: (event) => {
          if (hasNativeClosedBy()) return
          const dialog = dialogRef.current
          const wasOutside = pressedOutsideRef.current
          pressedOutsideRef.current = false
          if (wasOutside && event.target === dialog && isPointerOutside(event, dialog)) {
            dismiss()
          }
        },
      },
      h('h2', { id: titleId, className: 'dsh-td-confirm-title' }, title),
      h('p', { id: bodyId, className: 'dsh-td-confirm-body' }, body),
      items.length > 0
        ? h('ul', { className: 'dsh-td-confirm-list' }, items.map((entry, index) => h('li', { key: index }, formatActivityLabel(entry))))
        : null,
      h(
        'div',
        { className: 'dsh-td-confirm-actions' },
        h(
          'button',
          {
            ref: cancelBtnRef,
            type: 'button',
            autoFocus: true,
            className: 'dsh-td-confirm-btn',
            ...(cancelAttr ? { [cancelAttr]: '' } : {}),
            onClick: dismiss,
          },
          cancelLabel,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-confirm-btn' + (confirmTone === 'danger' ? ' is-danger' : ' is-primary'),
            ...(confirmAttr ? { [confirmAttr]: '' } : {}),
            onClick: () => {
              dismissedRef.current = true
              const dialog = dialogRef.current
              if (dialog?.open && typeof dialog.close === 'function') {
                try { dialog.close() } catch { /* ignore */ }
              }
              onConfirm?.()
            },
          },
          confirmLabel,
        ),
      ),
    )
  }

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
      return () => { offMode?.() }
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
          setContent({ status: 'error', items: [], hasMore: false, error: '宿主没有会话内容搜索接口' })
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
              : new Error(result.error?.message ?? '会话内容搜索失败')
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
    const activeSessionModeId = isWorkbenchActive && workbenchMode.route === 'session'
      ? (workbenchMode.sessionId ?? currentId)
      : null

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
      lifecycle === 'archived' ? '已归档画布'
        : lifecycle === 'deleted' ? '原画布已删除'
          : lifecycle === 'unknown' ? '原画布不可确认' : ''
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
          .catch((error) => setWsNote({ kind: 'error', text: `打开工作区失败：${describeError(error)}` }))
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
    const callBridge = (name, ...args) => {
      const fn = bridgeApi?.[name]
      if (typeof fn !== 'function') return Promise.reject(new Error('画布桥不可用'))
      return Promise.resolve(fn.apply(bridgeApi, args)).then(result => {
        if (result === false || result === null) throw new Error('操作未完成；请查看工作台错误并重试。')
        return result
      })
    }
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
      item.source === 'reference' ? ' · 引用' : '',
      item.associationState === 'pending' ? h('span', { role: 'status' }, ' · 关联待修复；原会话保留，未重发。') : null,
      item.associationState === 'pending' && item.repairIdentity
        ? h(
          'button',
          {
            type: 'button',
            'data-td-association-retry': item.sessionId,
            disabled: !canReference || busyId === item.sessionId,
            onClick: () => { void retryAssociation(item) },
          },
          busyId === item.sessionId ? '修复中…' : '修复关联',
        )
        : null,
    )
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
    const openWorkspaceCreateDialog = async () => {
      setWsNote(null)
      setMenuId(null)
      selectWorkbenchPanel()
      try {
        const bridge = typeof bridgeApi?.openWorkspaceInitDialog === 'function'
          ? bridgeApi
          : (await loadWorkbench())?.sidebarBridge ?? null
        if (typeof bridge?.openWorkspaceInitDialog !== 'function') {
          setWsNote({ kind: 'error', text: '当前工作台尚未就绪，暂时无法打开本地工作区创建窗口，请稍后重试。' })
          return
        }
        const opened = await Promise.resolve(bridge.openWorkspaceInitDialog({
          mode: 'onboarding',
          preserveActiveCanvasBinding: true,
        }))
        if (opened === false) {
          setWsNote({ kind: 'error', text: '当前处于只读或切换状态，暂时无法打开本地工作区创建窗口。' })
          return
        }
        setWsSwitcherOpen(false)
      } catch (error) {
        setWsNote({ kind: 'error', text: `无法打开本地工作区创建窗口：${describeError(error)}。请确认工作台已加载后重试。` })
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
        if (target.workspaceId === defaultWorkspaceId) {
          setDefaultWorkspaceId(null)
        }
        if (target.workspaceId === effectiveWorkspaceFilter) {
          selectWorkspaceFilter('')
        }
        setWsNote({ kind: 'ok', text: '已移除工作区登记；本地目录、文件与历史会话均已保留。' })
      } catch (error) {
        setWsNote({ kind: 'error', text: `移除工作区失败：${describeError(error)}` })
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
        ariaLabel: `${sessionLabel(session)} 的操作`,
        'data-td-menu-root': '',
        'data-td-session-menu': session.id,
      },
      isArchived
        ? menuItem('unarchive', '取消归档', () => { setMenuId(null); void unarchiveSession(session) }, busyId === session.id)
        : menuItem(
          pinned.has(session.id) ? 'unpin' : 'pin',
          pinned.has(session.id) ? '取消置顶' : '置顶',
          () => { setMenuId(null); void togglePin(session) },
          busyId === session.id,
        ),
      isArchived ? null : menuItem('rename', '重命名', () => {
        setMenuId(null)
        setRenaming({ id: session.id, draft: session.title ?? '' })
      }, busyId === session.id),
      menuItem('fork', '分叉', () => { setMenuId(null); void forkSession(session) }, busyId === session.id),
      menuItem(
        'session-associate',
        canReference ? `关联到“${projectState.activeName ?? '当前画布'}”` : '打开可编辑画布后关联',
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
      isArchived ? null : menuItem('archive', '归档', () => { setMenuId(null); void archiveSession(session) }, busyId === session.id),
      menuItem('copy', '复制会话 ID', () => { setMenuId(null); void copySessionId(session) }, false),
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
        setCanvasNote({ kind: 'error', text: `新建画布失败：${describeError(error)}` })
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
        setCanvasRenaming(current => (current?.id === canvas.id ? { ...current, error: `名称未保存：${describeError(error)}` } : current))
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
        setCanvasNote({ kind: 'ok', text: `已删除画布「${target.name}」；已保存的对话会话与本地工作区文件不受影响。` })
      } catch (error) {
        setCanvasNote({ kind: 'error', text: `删除画布失败：${describeError(error)}` })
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
          setCanvasNote({ kind: 'error', text: `切换画布失败：${describeError(error)}` })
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
              'aria-label': '重命名画布',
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
              h('button', { type: 'button', disabled: canvasRenameBusy, 'data-td-canvas-rename-save': '', onClick: () => { void commitCanvasRename(canvas) } }, canvasRenameBusy ? '保存中…' : '保存名称'),
              h('button', { type: 'button', disabled: canvasRenameBusy, 'data-td-canvas-rename-cancel': '', onClick: () => closeCanvasRename(canvas.id) }, '取消命名'),
            ),
            canvasRenaming.created ? h('small', {}, '画布已创建；取消命名会保留默认名称。') : null,
          )
          : h(
            'button',
            {
              type: 'button',
              className: 'dsh-td-ws-row' + (isCanvasActive ? ' is-active' : ''),
              title: isTitleLocked ? `${canvas.name}（已锁定自动命名，双击重命名）` : canvas.name,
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
            isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-canvas-archived-badge': '' }, '已归档') : null,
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
            'aria-label': `${canvas.name} 的更多操作`,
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
              ariaLabel: `${canvas.name} 的操作`,
              'data-td-menu-root': '',
              'data-td-canvas-menu': canvas.id,
            },
            !isArchived && isTitleLocked
              ? h(
                'div',
                { className: 'dsh-td-ws-menu-status', 'data-td-canvas-lock-status': canvas.id },
                h(SidebarIcon, { name: 'lock', size: 12 }),
                '标题已锁定 · 手动命名',
              )
              : null,
            menuItem('canvas-sessions', '关联会话', () => {
              setMenuId(null)
              setSessionFilter(canvas.id)
              updateSessionsOpen(true)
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
            h('hr', { key: 'canvas-sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
            menuItem('canvas-delete', '删除…', () => {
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
        setWsNote({ kind: 'ok', text: `已将「${workspace.title || workspace.workspaceId}」设为默认工作区。` })
      } catch (error) {
        setWsNote({ kind: 'error', text: `设置默认工作区失败：${describeError(error)}。请确认本地服务正常后重试。` })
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
            'aria-label': `${workspace.title} 的更多操作`,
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
              ariaLabel: `${workspace.title} 的操作`,
              'data-td-menu-root': '',
              'data-td-workspace-menu': workspace.workspaceId,
            },
            menuItem(
              'ws-set-default',
              isDefault ? '已是默认工作区' : '设为默认工作区',
              () => {
                setMenuId(null)
                void setAsDefaultWorkspace(workspace)
              },
              isDefault,
            ),
            menuItem('ws-rename', '重命名', () => {
              setMenuId(null)
              setWsRenaming({ workspaceId: workspace.workspaceId, title: workspace.title, draft: workspace.title })
            }),
            h('hr', { key: 'ws-sep', className: 'dsh-td-ws-sep', 'aria-hidden': 'true' }),
            menuItem('ws-delete', '移除工作区…', () => {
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
            ? `会话内容 · ${contentItems.length}${content.hasMore ? '（宿主仅返回前几条）' : ''}`
            : '会话内容',
        ),
        content.status === 'error'
          ? h('div', { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-content-error': '' }, `内容搜索失败：${content.error ?? ''}；这不代表没有匹配。`)
          : content.status === 'loading'
            ? h('div', { className: 'dsh-td-ws-note', 'data-td-content-loading': '' }, '搜索会话内容…')
            : contentItems.length === 0
              ? (settled
                ? h(
                  'div',
                  { className: 'dsh-td-ws-note', 'data-td-content-empty': '' },
                  content.hasMore && sessionFilter !== '' ? '宿主返回的这批结果中没有关联会话；可换用更具体的关键词。' : '会话内容没有匹配。',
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
      const isSessionActive = isWorkbenchActive
        && workbenchMode.route === 'session'
        && activeSessionModeId !== null
        && session.id === activeSessionModeId
      const isCanvasLinked = allAssociatedIds.has(session.id)
      return h(
        'div',
        { key: session.id, className: 'dsh-td-ws-item', 'data-td-session-item': session.id },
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
            !isArchived && isCanvasLinked
              ? h('span', { className: 'dsh-td-ws-linked-tag', 'data-td-session-canvas-linked': session.id }, tWorkbench('canvasLinkedBadge'))
              : null,
            isArchived ? h('span', { className: 'dsh-td-ws-badge', 'data-td-archived-badge': '' }, '已归档') : null,
          ),
        h(
          'button',
          {
            ref: sessionAnchorRef,
            type: 'button',
            className: 'dsh-td-ws-more',
            'aria-haspopup': 'menu',
            'aria-expanded': menuId === menuKey ? 'true' : 'false',
            'aria-label': `${label} 的更多操作`,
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
                  `已归档画布 (${archivedCanvasRows.length})`,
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
                'aria-label': '新建会话',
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
                const chipText = `仅看画布：${filterProject?.name ?? sessionFilter}${filterProject && lifecycleLabel(filterProject.lifecycle) ? ` · ${lifecycleLabel(filterProject.lifecycle)}` : ''}`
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
                    '清除',
                  ),
                )
              })()
              : null,
            associations.status === 'error'
              ? h(
                'div',
                { className: 'dsh-td-ws-note is-error', role: 'alert', 'data-td-association-error': '' },
                `关联记录无法读取：${associations.error ?? '画布桥尚不可用'}。`,
                h('button', { type: 'button', onClick: () => setAssociationReload(value => value + 1) }, '重新读取'),
              )
              : null,
            sessionFilter && associations.status === 'loading' ? h('div', { className: 'dsh-td-ws-note', role: 'status' }, '读取关联会话…') : null,
            sessionFilter && associations.status === 'ready' && scopedAssociations.length === 0
              ? h('div', { className: 'dsh-td-ws-empty', 'data-td-associations-empty': '' }, '此画布还没有关联会话。新研究执行会在这里出现；旧会话可在会话菜单中明确关联。')
              : null,
            sessionFilter && filterProject?.lifecycle === 'deleted'
              ? h('div', { className: 'dsh-td-ws-note' }, '原画布已删除；会话保留。停止运行中的任务仍需单独操作。')
              : null,
            unavailableAssociations.map(item => h(
              'div',
              {
                key: item.sessionId,
                className: 'dsh-td-ws-note',
                'data-td-association-unavailable': item.sessionId,
              },
              renderAssociationSource(item),
              `会话 ${item.sessionId} 未在宿主列表中，可能已不可用。`,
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
            pinnedRows.length === 0 ? null : h('div', { className: 'dsh-td-ws-watermark', 'data-td-pinned-section': '' }, '置顶'),
            pinnedRows.map((session) => renderSession(session, false)),
            sessionFilter === '' && visibleRest.length === 0 && pinnedRows.length === 0
              ? (searchQuery.trim() === '' ? h('div', { className: 'dsh-td-ws-empty', 'data-td-sessions-empty': '' }, tWorkbench('noSessions')) : null)
              : (() => {
                const nodes = []
                let bucket = null
                for (const session of visibleRest) {
                  const next = resolveSessionTimeBucket(session.updatedAt)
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
                    ? h('div', { className: 'dsh-td-ws-empty', 'data-td-no-match': '' }, '标题与内容都没有匹配。')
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
                tWorkbench('loadMoreSessionsTemplate').replace('{count}', String(restRows.length - visibleRest.length)),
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
                  `已归档 (${archivedRows.length})`,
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
          body: formatWorkbenchText('confirmArchiveSessionBody', {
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
          body: formatWorkbenchText('confirmRemoveWorkspaceBody', { title: wsAskDelete.title }),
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
          body: formatWorkbenchText('confirmDeleteCanvasBody', { name: canvasAskDelete.name }),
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
    syncWorkspaceFilterToWorkbench,
  }
}
