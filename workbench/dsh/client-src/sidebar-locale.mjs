/**
 * Sidebar & Workbench Locale Dictionaries, Constants, and Pure Formatting Helpers.
 *
 * Leaf module (zero sibling imports) owning all `WORKBENCH_LOCALE_DICTS` (`zh`/`en`),
 * built-in preset localizations, upstream locale rebranding, and pure untitled-session
 * metadata / path normalization helpers.
 */

export const WB_NS = 'dsh-thoughtdag-workbench'
export const PHYTORY_THEME_KEY = 'thoughtdag.workbench.theme'
export const PHYTORY_LOCALE_KEY = 'thoughtdag.workbench.locale'
export const SIDEBAR_SECTIONS_KEY = 'thoughtdag.sidebar.sections.v1'
export const SIDEBAR_GROUP_EXPANSION_KEY = 'thoughtdag.sidebar.group-expansion.v1'
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'
export const UNGROUPED_WORKSPACE_KEY = ''
export const TREE_WATERMARK_BASE = 5
export const TREE_WATERMARK_AUTO_MAX = 50
export const CANVAS_FOLD_LIMIT = 5
export const SESSION_PAGE_SIZE = 40
export const SIDEBAR_NOTE_DISMISS_MS = 3500
export const WELCOME_NOTICE_SETTINGS_NS = 'ui-settings-general'
export const WELCOME_NOTICE_ACK_FIELD = 'welcomeNoticeVersion'
export const WELCOME_NOTICE_VERSION = '2026-09-28.1'
export const BRAND_DOC_TITLE = 'Phytory 禾络'
export const REBRAND_NAME_ZH = '禾络（Phytory）'
export const REBRAND_NAME_EN = 'Phytory'
export const UPSTREAM_GENERIC_PRESET_NAME = 'dsh 通用模式'

export const BUILTIN_PRESET_ZH = Object.freeze({
  standard: Object.freeze({
    name: '标准模式',
    description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
  }),
  ptc: Object.freeze({
    name: 'PTC 模式',
    description: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  }),
  minimal: Object.freeze({
    name: '极简模式',
    description: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  }),
  cordis: Object.freeze({
    name: '创造模式',
    description: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
  }),
})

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
    manage: '工作区管理',
    manageShort: '管理',
    defaultBadge: '默认',
    defaultWorkspaceName: '默认工作区',
    ungroupedWorkspace: '未分组',
    addWorkspace: '添加工作区',
    addWorkspaceAria: '添加本地工作区',
    workspaceTreeAria: '工作区导航树',
    workspaceQuickNewCanvasAria: '在「{title}」新建画布',
    workspaceQuickNewSessionAria: '在「{title}」新建会话',
    workspaceAddedOk: '已添加工作区「{title}」。',
    workspaceAddFailed: '添加工作区失败：{error}',
    actionRenameWorkspace: '重命名工作区',
    actionMoveCanvasToWorkspace: '移动到其他工作区…',
    moveCanvasMenuHeading: '移动到工作区',
    moveCanvasBack: '返回',
    moveCanvasCurrentBadge: '当前',
    moveCanvasNoOtherWorkspaces: '暂无其他工作区',
    canvasMovedOk: '已移动到「{title}」。',
    canvasMoveFailed: '移动画布失败：{error}',
    showMoreItemsTemplate: '显示更多（剩余 {count} 条）',
    showLessItems: '收起',
    noTreeMatch: '没有匹配的画布或会话。',
    noWorkspacesEmpty: '尚未登记本地工作区。',
    createOrSelectWorkspace: '建立或选择本地工作区',
    noWorkspacesYet: '尚未登记本地工作区，点击下方按钮建立或选择。',
    closeNotice: '关闭提示',
    unboundBadge: '未绑定',
    unboundCanvases: '未绑定画布',
    noWorkspaceCanvases: '当前工作区还没有画布',
    createFirstCanvas: '新建第一张画布',
    canvasLinkedBadge: '关联画布',
    sessionActivityRunning: '运行中',
    sessionActivityApproval: '待审批',
    sessionActivityRunningAria: '该会话有运行中的任务',
    sessionActivityApprovalAria: '该会话有待审批确认的操作',
    objects: '研究对象',
    canvasTab: '画布',
    sessionTab: '会话记录',
    canvasSearch: '查找画布',
    sessionSearch: '搜索会话标题或内容',
    newCanvas: '新建画布',
    newSession: '新会话',
    newSessionAria: '新建会话',
    noCanvasMatch: '没有匹配的画布',
    saved: '已保存',
    openInHostSession: '打开原始会话',
    canvases: '画布',
    corpus: '默认画布',
    sessions: '会话',
    noCanvases: '还没有画布',
    noSessions: '没有可读会话',
    untitledSession: '未命名会话',
    titleSearchOnly: '当前仅按标题搜索',
    noTitleMatch: '标题没有匹配。',
    noTitleOrContentMatch: '标题与内容都没有匹配。',
    expandAll: '展开全部',
    collapseList: '收起',
    loadMoreSessionsTemplate: '显示更多（剩余 {count} 条）',
    timeBucketToday: '今天',
    timeBucketYesterday: '昨天',
    timeBucketEarlier: '更早',
    activityFallback: '任务',
    nativeWorkbenchLoadFailed: '工作台加载失败：{error}。确认 workbench/dist/workbench.mjs 已构建（cd workbench && npm run build）。',
    contentSearchUnavailable: '宿主没有会话内容搜索接口',
    contentSearchFailed: '会话内容搜索失败',
    contentSearchHeading: '会话内容',
    contentSearchHeadingCount: '会话内容 · {count}',
    contentSearchHeadingCountMore: '会话内容 · {count}（宿主仅返回前几条）',
    contentSearchErrorBanner: '内容搜索失败：{error}；这不代表没有匹配。',
    contentSearchLoading: '搜索会话内容…',
    contentSearchEmptyFilteredMore: '宿主返回的这批结果中没有关联会话；可换用更具体的关键词。',
    contentSearchEmpty: '会话内容没有匹配。',
    lifecycleArchivedCanvas: '已归档画布',
    lifecycleDeletedCanvas: '原画布已删除',
    lifecycleUnknownCanvas: '原画布不可确认',
    hostMissingMethod: '宿主没有 {name}',
    hostMissingSessionRename: '宿主没有会话重命名接口',
    renameFailed: '重命名失败',
    canvasBridgeUnavailable: '画布桥不可用',
    canvasBridgeNotReady: '画布桥尚不可用',
    operationIncomplete: '操作未完成；请查看工作台错误并重试。',
    sessionPinnedOk: '已置顶。',
    sessionUnpinnedOk: '已取消置顶。',
    sessionArchivedOk: '已归档；从“已归档”里可以取消归档。',
    sessionStoppedAndArchivedOk: '已中断 {count} 个任务并归档。',
    sessionUnarchivedOk: '已取消归档。',
    sessionForkedOk: '已分叉，并打开子会话。',
    sessionIdCopiedOk: '已复制会话 ID：{prefix}…',
    sessionIdCopyFailed: '复制失败；可手动选择会话 ID：{id}',
    sessionLinkedOk: '已关联到画布；原会话和历史保留，未导入回合。',
    sessionRenamedOk: '已重命名为「{title}」。',
    associationSourceReference: ' · 引用',
    associationPendingStatus: ' · 关联待修复；原会话保留，未重发。',
    associationRepairing: '修复中…',
    associationRepair: '修复关联',
    sessionActionsAria: '{label} 的操作',
    sessionMoreActionsAria: '{label} 的更多操作',
    actionUnarchive: '取消归档',
    actionPin: '置顶',
    actionUnpin: '取消置顶',
    actionRename: '重命名',
    actionFork: '分叉',
    actionLinkToCanvas: '关联到“{name}”',
    currentCanvasFallback: '当前画布',
    actionOpenEditableCanvasToLink: '打开可编辑画布后关联',
    actionArchive: '归档',
    actionCopySessionId: '复制会话 ID',
    renameSessionAria: '重命名会话',
    archivedBadge: '已归档',
    archivedSectionCount: '已归档 ({count})',
    pinnedSectionHeading: '置顶',
    filterChipCanvasOnly: '仅看画布：{label}',
    clearAction: '清除',
    associationsLoadFailed: '关联记录无法读取：{error}。',
    reloadAction: '重新读取',
    associationsLoading: '读取关联会话…',
    associationsEmpty: '此画布还没有关联会话。新研究执行会在这里出现；旧会话可在会话菜单中明确关联。',
    deletedCanvasSessionsRetained: '原画布已删除；会话保留。停止运行中的任务仍需单独操作。',
    sessionUnavailableInHost: '会话 {id} 未在宿主列表中，可能已不可用。',
    canvasCreateFailed: '新建画布失败：{error}',
    canvasNameEmptyError: '名称不能为空，请输入画布名称。',
    canvasCreatedOk: '画布已创建。',
    canvasRenamedOk: '画布名称已更新。',
    canvasRenameSaveFailed: '名称未保存：{error}',
    canvasTitleUnlockedOk: '已解锁自动命名，后续将随画布演进按需更新标题。',
    canvasTitleUnlockFailed: '解锁自动命名失败：{error}',
    canvasTitleRegeneratedOk: '已重新生成画布标题。',
    canvasTitleRegenerateNoContent: '当前画布尚无实质节点内容，保持当前标题。',
    canvasTitleRegenerateFailed: '重新生成画布标题失败：{error}',
    canvasArchivedOk: '已归档画布；从“已归档”里可以取消归档。',
    canvasUnarchivedOk: '已取消归档。',
    canvasArchiveFailed: '归档画布失败：{error}',
    canvasUnarchiveFailed: '取消归档画布失败：{error}',
    canvasDeletedOk: '已删除画布「{name}」；已保存的对话会话与本地工作区文件不受影响。',
    canvasDeleteFailed: '删除画布失败：{error}',
    canvasSwitchFailed: '切换画布失败：{error}',
    renameCanvasAria: '重命名画布',
    savingName: '保存中…',
    saveName: '保存名称',
    cancelRename: '取消命名',
    canvasCreatedKeepDefaultHint: '画布已创建；取消命名会保留默认名称。',
    canvasTitleLockedTooltip: '{name}（已锁定自动命名，双击重命名）',
    canvasMoreActionsAria: '{name} 的更多操作',
    canvasActionsAria: '{name} 的操作',
    canvasTitleLockedStatus: '标题已锁定 · 手动命名',
    actionCanvasSessions: '关联会话',
    actionRenameCanvas: '重命名画布',
    actionRegenerateTitle: '重新生成标题',
    actionUnlockTitle: '解锁自动命名',
    actionDeleteEllipsis: '删除…',
    archivedCanvasesCount: '已归档画布 ({count})',
    workspaceOpenFailed: '打开工作区失败：{error}',
    workspaceCreateNotReady: '当前工作台尚未就绪，暂时无法打开本地工作区创建窗口，请稍后重试。',
    workspaceCreateReadOnly: '当前处于只读或切换状态，暂时无法打开本地工作区创建窗口。',
    workspaceCreateFailed: '无法打开本地工作区创建窗口：{error}。请确认工作台已加载后重试。',
    workspaceRenamedOk: '工作区已重命名为「{title}」。',
    workspaceRenameFailed: '重命名工作区失败：{error}',
    workspaceRemovedOk: '已移除工作区登记；本地目录、文件、画布与历史会话均已保留，原条目已移入「未分组」。',
    workspaceRemoveFailed: '移除工作区失败：{error}',
    workspaceSetDefaultOk: '已将「{title}」设为默认工作区。',
    workspaceSetDefaultFailed: '设置默认工作区失败：{error}。请确认本地服务正常后重试。',
    renameWorkspaceAria: '重命名工作区',
    workspaceMoreActionsAria: '{title} 的更多操作',
    workspaceActionsAria: '{title} 的操作',
    workspaceIsDefault: '已是默认工作区',
    workspaceSetDefault: '设为默认工作区',
    workspaceRemoveMenu: '移除工作区登记…',
    confirmCancel: '取消',
    confirmArchiveSessionTitle: '归档运行中的会话？',
    confirmArchiveSessionBody: '「{title}」有 {count} 个任务正在运行，归档会先停止这些任务。',
    confirmArchiveSessionConfirm: '停止任务并归档',
    confirmRemoveWorkspaceTitle: '移除工作区登记？',
    confirmRemoveWorkspaceBody: '仅将「{title}」从工作区列表移除，不会删除本地目录、文件、画布或历史会话；原画布与会话将保留在底部「未分组」中。',
    confirmRemoveWorkspaceConfirm: '移除登记',
    confirmDeleteCanvasTitle: '删除画布？',
    confirmDeleteCanvasBody: '删除后，「{name}」中的节点与画布内容将无法恢复；底层已保存的对话会话与本地工作区文件不受影响。',
    confirmDeleteCanvasConfirm: '删除画布',
    welcomeTitle: '禾络（Phytory）预览版说明',
    welcomeBody: '禾络（Phytory）目前仍处于预览阶段，空间思维画布、本地工作区真源与科研技能编排仍在持续打磨中，欢迎反馈问题与改进建议。\n\n本应用采用本地优先架构：工作区文档、思维画布与模型密钥均保存在本机隔离目录或系统凭证保险库中。随着版本迭代，部分界面与能力仍会持续演进并逐步趋于稳定。',
    welcomeContinue: '继续',
    welcomeError: '暂时无法保存确认状态，请重试。',
    hbErrMissingSessionOrPreset: '缺少会话 ID 或目标 Agent preset',
    hbErrPresetSwitchUnsupported: '当前宿主不支持切换空白会话 preset',
    hbErrPresetSwitchFailed: '切换 Agent preset 失败',
    hbErrForkUnsupported: '当前宿主不支持原生会话分叉',
    hbErrMissingSessionId: '缺少会话 ID',
    hbErrCancelSessionFailed: '取消会话失败',
    hbErrCancelSessionUnsupported: '当前宿主会话不支持取消操作',
    hbErrStopGenerationFailed: '停止生成失败',
    hbErrStopGenerationUnsupported: '当前宿主不支持画布停止生成',
    hbErrObserverReleased: '执行观察已释放',
    hbErrPresetUnconfirmed: '无法确认目标 Agent preset（期望 {expected}）；问题未发送',
    hbErrModelSwitchFailed: '切换模型失败（{provider}/{modelId}）：{error}',
    hbErrUnknownError: '未知错误',
    hbErrNoAttachments: '画布引用资料统一通过 @path 引用发送，不支持文件上传或 base64 图片附件',
    hbErrResearchAdmitHttp: '研究任务未获执行接收：HTTP {status}',
    hbErrApprovalObserverReleased: '审批观察已释放',
    hbErrApprovalDecisionUnsupported: '不支持的审批决定',
    hbErrApprovalExpired: '该审批已失效；请重新读取宿主记录',
    hbErrQuestionObserverReleased: '提问观察已释放',
    hbErrQuestionAnswerExpired: '该提问已过期或已提交；请重新读取宿主记录',
    hbErrQuestionCancelExpired: '该提问已过期或已取消；请重新读取宿主记录',
    hbErrWorkspacesUnavailable: '工作区列表不可用',
    hbErrWorkspacePathRequired: '需要有效的工作区路径',
    hbErrWorkspaceCreateUnsupported: '当前宿主不支持创建工作区',
    hbErrWorkspaceCreateNoId: '工作区已创建，但宿主没有返回标识',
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
    manage: 'Workspace management',
    manageShort: 'Manage',
    defaultBadge: 'Default',
    defaultWorkspaceName: 'Default Workspace',
    ungroupedWorkspace: 'Ungrouped',
    addWorkspace: 'Add workspace',
    addWorkspaceAria: 'Add local workspace',
    workspaceTreeAria: 'Workspace navigation tree',
    workspaceQuickNewCanvasAria: 'New canvas in "{title}"',
    workspaceQuickNewSessionAria: 'New session in "{title}"',
    workspaceAddedOk: 'Added workspace "{title}".',
    workspaceAddFailed: 'Failed to add workspace: {error}',
    actionRenameWorkspace: 'Rename workspace',
    actionMoveCanvasToWorkspace: 'Move to another workspace…',
    moveCanvasMenuHeading: 'Move to workspace',
    moveCanvasBack: 'Back',
    moveCanvasCurrentBadge: 'Current',
    moveCanvasNoOtherWorkspaces: 'No other workspaces',
    canvasMovedOk: 'Moved to "{title}".',
    canvasMoveFailed: 'Failed to move canvas: {error}',
    showMoreItemsTemplate: 'Show more ({count} remaining)',
    showLessItems: 'Show less',
    noTreeMatch: 'No matching canvases or sessions.',
    noWorkspacesEmpty: 'No local workspaces registered yet.',
    createOrSelectWorkspace: 'Create or select local workspace',
    noWorkspacesYet: 'No local workspaces registered yet. Use the button below to add one.',
    closeNotice: 'Dismiss notice',
    unboundBadge: 'Unbound',
    unboundCanvases: 'Unbound canvases',
    noWorkspaceCanvases: 'No canvases in this workspace yet',
    createFirstCanvas: 'Create first canvas',
    canvasLinkedBadge: 'Canvas linked',
    sessionActivityRunning: 'Running',
    sessionActivityApproval: 'Approval',
    sessionActivityRunningAria: 'This session has a running turn',
    sessionActivityApprovalAria: 'This session is waiting for approval',
    objects: 'Research objects',
    canvasTab: 'Canvas',
    sessionTab: 'Session records',
    canvasSearch: 'Find a canvas',
    sessionSearch: 'Search session titles or content',
    newCanvas: 'New canvas',
    newSession: 'New session',
    newSessionAria: 'New session',
    noCanvasMatch: 'No matching canvas',
    saved: 'Saved',
    openInHostSession: 'Open raw session',
    canvases: 'Canvases',
    corpus: 'Default canvas',
    sessions: 'Sessions',
    noCanvases: 'No canvases yet',
    noSessions: 'No sessions',
    untitledSession: 'Untitled session',
    titleSearchOnly: 'Title search only',
    noTitleMatch: 'No matching titles.',
    noTitleOrContentMatch: 'No matching titles or content.',
    expandAll: 'Show all',
    collapseList: 'Show less',
    loadMoreSessionsTemplate: 'Show more ({count} remaining)',
    timeBucketToday: 'Today',
    timeBucketYesterday: 'Yesterday',
    timeBucketEarlier: 'Earlier',
    activityFallback: 'Task',
    nativeWorkbenchLoadFailed: 'Failed to load workbench: {error}. Verify workbench/dist/workbench.mjs is built (cd workbench && npm run build).',
    contentSearchUnavailable: 'Host session content search API is unavailable',
    contentSearchFailed: 'Session content search failed',
    contentSearchHeading: 'Session content',
    contentSearchHeadingCount: 'Session content · {count}',
    contentSearchHeadingCountMore: 'Session content · {count} (host returned top results only)',
    contentSearchErrorBanner: 'Content search failed: {error}. Matches may still exist.',
    contentSearchLoading: 'Searching session content…',
    contentSearchEmptyFilteredMore: 'No linked sessions in this result batch; try a more specific query.',
    contentSearchEmpty: 'No matching session content.',
    lifecycleArchivedCanvas: 'Archived canvas',
    lifecycleDeletedCanvas: 'Original canvas deleted',
    lifecycleUnknownCanvas: 'Original canvas unavailable',
    hostMissingMethod: 'Host does not expose {name}',
    hostMissingSessionRename: 'Host session rename API is unavailable',
    renameFailed: 'Rename failed',
    canvasBridgeUnavailable: 'Canvas bridge unavailable',
    canvasBridgeNotReady: 'Canvas bridge not ready yet',
    operationIncomplete: 'Operation did not complete; check workbench errors and retry.',
    sessionPinnedOk: 'Pinned.',
    sessionUnpinnedOk: 'Unpinned.',
    sessionArchivedOk: 'Archived. You can unarchive it under Archived.',
    sessionStoppedAndArchivedOk: 'Stopped {count} active task(s) and archived.',
    sessionUnarchivedOk: 'Unarchived.',
    sessionForkedOk: 'Forked and opened child session.',
    sessionIdCopiedOk: 'Copied session ID: {prefix}…',
    sessionIdCopyFailed: 'Copy failed; select session ID manually: {id}',
    sessionLinkedOk: 'Linked to canvas. The original session and its history remain unchanged.',
    sessionRenamedOk: 'Renamed to "{title}".',
    associationSourceReference: ' · Reference',
    associationPendingStatus: ' · Link pending repair; original session preserved without resending.',
    associationRepairing: 'Repairing…',
    associationRepair: 'Repair link',
    sessionActionsAria: 'Actions for {label}',
    sessionMoreActionsAria: 'More actions for {label}',
    actionUnarchive: 'Unarchive',
    actionPin: 'Pin',
    actionUnpin: 'Unpin',
    actionRename: 'Rename',
    actionFork: 'Fork',
    actionLinkToCanvas: 'Link to "{name}"',
    currentCanvasFallback: 'current canvas',
    actionOpenEditableCanvasToLink: 'Open an editable canvas to link',
    actionArchive: 'Archive',
    actionCopySessionId: 'Copy session ID',
    renameSessionAria: 'Rename session',
    archivedBadge: 'Archived',
    archivedSectionCount: 'Archived ({count})',
    pinnedSectionHeading: 'Pinned',
    filterChipCanvasOnly: 'Canvas only: {label}',
    clearAction: 'Clear',
    associationsLoadFailed: 'Unable to load linked sessions: {error}.',
    reloadAction: 'Retry',
    associationsLoading: 'Loading linked sessions…',
    associationsEmpty: 'No linked sessions for this canvas yet. New runs appear here automatically, or link existing sessions from the session menu.',
    deletedCanvasSessionsRetained: 'Original canvas was deleted; sessions remain intact. Stop any running tasks separately.',
    sessionUnavailableInHost: 'Session {id} is not in the host list and may no longer be available.',
    canvasCreateFailed: 'Failed to create canvas: {error}',
    canvasNameEmptyError: 'Name cannot be empty. Enter a canvas name.',
    canvasCreatedOk: 'Canvas created.',
    canvasRenamedOk: 'Canvas renamed.',
    canvasRenameSaveFailed: 'Failed to save name: {error}',
    canvasTitleUnlockedOk: 'Auto-naming unlocked; the title will update as the canvas evolves.',
    canvasTitleUnlockFailed: 'Failed to unlock auto-naming: {error}',
    canvasTitleRegeneratedOk: 'Canvas title regenerated.',
    canvasTitleRegenerateNoContent: 'Not enough node content yet; keeping the current title.',
    canvasTitleRegenerateFailed: 'Failed to regenerate canvas title: {error}',
    canvasArchivedOk: 'Canvas archived. You can unarchive it under Archived canvases.',
    canvasUnarchivedOk: 'Unarchived.',
    canvasArchiveFailed: 'Failed to archive canvas: {error}',
    canvasUnarchiveFailed: 'Failed to unarchive canvas: {error}',
    canvasDeletedOk: 'Deleted canvas "{name}". Saved conversation sessions and local workspace files are unaffected.',
    canvasDeleteFailed: 'Failed to delete canvas: {error}',
    canvasSwitchFailed: 'Failed to switch canvas: {error}',
    renameCanvasAria: 'Rename canvas',
    savingName: 'Saving…',
    saveName: 'Save name',
    cancelRename: 'Cancel',
    canvasCreatedKeepDefaultHint: 'Canvas created; cancelling keeps the default name.',
    canvasTitleLockedTooltip: '{name} (auto-naming locked; double-click to rename)',
    canvasMoreActionsAria: 'More actions for {name}',
    canvasActionsAria: 'Actions for {name}',
    canvasTitleLockedStatus: 'Title locked · Manual',
    actionCanvasSessions: 'Linked sessions',
    actionRenameCanvas: 'Rename canvas',
    actionRegenerateTitle: 'Regenerate title',
    actionUnlockTitle: 'Unlock auto-naming',
    actionDeleteEllipsis: 'Delete…',
    archivedCanvasesCount: 'Archived canvases ({count})',
    workspaceOpenFailed: 'Failed to open workspace: {error}',
    workspaceCreateNotReady: 'Workbench is not ready yet; unable to open workspace creation dialog. Please retry shortly.',
    workspaceCreateReadOnly: 'Cannot open workspace creation dialog while read-only or switching.',
    workspaceCreateFailed: 'Unable to open workspace creation dialog: {error}. Verify the workbench is loaded and retry.',
    workspaceRenamedOk: 'Workspace renamed to "{title}".',
    workspaceRenameFailed: 'Failed to rename workspace: {error}',
    workspaceRemovedOk: 'Workspace registration removed. Local folders, files, canvases, and sessions are preserved under Ungrouped.',
    workspaceRemoveFailed: 'Failed to remove workspace: {error}',
    workspaceSetDefaultOk: 'Set "{title}" as the default workspace.',
    workspaceSetDefaultFailed: 'Failed to set default workspace: {error}. Verify the local service is running and retry.',
    renameWorkspaceAria: 'Rename workspace',
    workspaceMoreActionsAria: 'More actions for {title}',
    workspaceActionsAria: 'Actions for {title}',
    workspaceIsDefault: 'Default workspace',
    workspaceSetDefault: 'Set as default workspace',
    workspaceRemoveMenu: 'Remove workspace registration…',
    confirmCancel: 'Cancel',
    confirmArchiveSessionTitle: 'Archive active session?',
    confirmArchiveSessionBody: '"{title}" has {count} active task(s) running. Archiving will stop those tasks first.',
    confirmArchiveSessionConfirm: 'Stop tasks and archive',
    confirmRemoveWorkspaceTitle: 'Remove workspace?',
    confirmRemoveWorkspaceBody: 'Removes "{title}" from your workspace list only. Local folders, files, canvases, and session history are preserved under Ungrouped.',
    confirmRemoveWorkspaceConfirm: 'Remove workspace',
    confirmDeleteCanvasTitle: 'Delete canvas?',
    confirmDeleteCanvasBody: 'Deleting "{name}" permanently removes its nodes and canvas layout. Saved conversation sessions and local workspace files are unaffected.',
    confirmDeleteCanvasConfirm: 'Delete canvas',
    welcomeTitle: 'Phytory Preview Notice',
    welcomeBody: 'Phytory (禾络) is currently in preview. The spatial canvas, local workspace truth store, and research skill workflows are under active refinement, and feedback is welcome.\n\nPhytory is local-first: your workspaces, canvases, and model credentials remain on this machine in isolated directories or the OS credential vault. Features and interfaces will continue to evolve as releases stabilize.',
    welcomeContinue: 'Continue',
    welcomeError: 'Unable to save acknowledgement right now. Please try again.',
    hbErrMissingSessionOrPreset: 'Missing session ID or target Agent preset',
    hbErrPresetSwitchUnsupported: 'Host does not support switching preset on an empty session',
    hbErrPresetSwitchFailed: 'Failed to switch Agent preset',
    hbErrForkUnsupported: 'Host does not support native session forking',
    hbErrMissingSessionId: 'Missing session ID',
    hbErrCancelSessionFailed: 'Failed to cancel session',
    hbErrCancelSessionUnsupported: 'Host session does not support cancellation',
    hbErrStopGenerationFailed: 'Failed to stop generation',
    hbErrStopGenerationUnsupported: 'Host does not support stopping canvas generation',
    hbErrObserverReleased: 'Execution observer has been released',
    hbErrPresetUnconfirmed: 'Unable to confirm target Agent preset (expected {expected}); prompt was not sent',
    hbErrModelSwitchFailed: 'Failed to switch model ({provider}/{modelId}): {error}',
    hbErrUnknownError: 'Unknown error',
    hbErrNoAttachments: 'Canvas references use @path syntax; file uploads and base64 image attachments are not supported',
    hbErrResearchAdmitHttp: 'Research task was not admitted for execution: HTTP {status}',
    hbErrApprovalObserverReleased: 'Approval observer has been released',
    hbErrApprovalDecisionUnsupported: 'Unsupported approval decision',
    hbErrApprovalExpired: 'Approval is no longer valid; reload host state',
    hbErrQuestionObserverReleased: 'Question observer has been released',
    hbErrQuestionAnswerExpired: 'Question has expired or was already submitted; reload host state',
    hbErrQuestionCancelExpired: 'Question has expired or was already cancelled; reload host state',
    hbErrWorkspacesUnavailable: 'Workspace list is unavailable',
    hbErrWorkspacePathRequired: 'A valid workspace path is required',
    hbErrWorkspaceCreateUnsupported: 'Host does not support creating workspaces',
    hbErrWorkspaceCreateNoId: 'Workspace was created, but the host did not return an ID',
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

export function workspaceDisplayTitle(title, localizedDefault = WORKBENCH_LOCALE_DICTS.zh.defaultWorkspaceName) {
  const raw = typeof title === 'string' ? title.trim() : ''
  return raw === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : raw
}

export function normalizeHostWorkbenchLocale(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (!normalized) return null
  if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) return 'en'
  if (normalized === 'zh' || normalized.startsWith('zh-') || normalized.startsWith('zh_')) return 'zh'
  return null
}

export function formatWorkbenchText(translate, key, params = {}) {
  let text = String((typeof translate === 'function' ? translate(key) : tWorkbench(key)) ?? '')
  for (const [name, value] of Object.entries(params)) {
    text = text.split(`{${name}}`).join(String(value ?? ''))
  }
  return text
}

export function tWorkbench(key, localeOrParams = 'zh', params = null) {
  const locale = typeof localeOrParams === 'string'
    ? (localeOrParams.toLowerCase().startsWith('en') ? 'en' : 'zh')
    : 'zh'
  const vars = typeof localeOrParams === 'object' && localeOrParams !== null ? localeOrParams : params
  const raw = WORKBENCH_LOCALE_DICTS[locale]?.[key] ?? WORKBENCH_LOCALE_DICTS.zh[key] ?? key
  if (!vars) return raw
  return formatWorkbenchText(() => raw, key, vars)
}

export function rebrandUpstreamLocaleDicts(localeService) {
  const dicts = localeService?.dicts
  if (!dicts || typeof dicts.values !== 'function') return false
  let changed = false
  for (const locales of dicts.values()) {
    if (!locales || typeof locales.entries !== 'function' || typeof locales.set !== 'function') continue
    for (const [localeId, entries] of locales.entries()) {
      if (!entries || typeof entries !== 'object') continue
      const replacement = String(localeId).toLowerCase().startsWith('zh') ? REBRAND_NAME_ZH : REBRAND_NAME_EN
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

export function normalizeFsPath(value) {
  return typeof value === 'string' ? value.replaceAll('\\', '/').replace(/\/+$/, '') : ''
}

export function cwdMatchesWorkspace(cwd, wsPath) {
  const normCwd = normalizeFsPath(cwd)
  const normWs = normalizeFsPath(wsPath)
  if (!normCwd || !normWs) return false
  return normCwd === normWs || normCwd.startsWith(`${normWs}/`)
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

export function isSidebarSystemPath(rawPath) {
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

export const isTemporaryDirectoryPath = isSidebarSystemPath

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
  const rawWorkspaceTitle = typeof matchedWorkspace?.title === 'string' ? matchedWorkspace.title.trim() : ''
  const workspaceTitle = rawWorkspaceTitle
    ? workspaceDisplayTitle(rawWorkspaceTitle, WORKBENCH_LOCALE_DICTS.zh.defaultWorkspaceName)
    : ''
  const cwdBasename = typeof session.cwd === 'string' && !isSidebarSystemPath(session.cwd)
    ? (normalizeFsPath(session.cwd).split('/').filter(Boolean).at(-1) ?? '')
    : ''
  const contextPart = workspaceTitle || cwdBasename
  return [datePart, contextPart].filter(Boolean).join(' · ')
}
