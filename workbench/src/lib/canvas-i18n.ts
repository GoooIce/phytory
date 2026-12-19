/**
 * Unified bilingual (`zh` / `en`) localization dictionary and helpers for Phytory Canvas Mode
 * (ADR-0030 / Ticket #222; designed to be extended by low-frequency academic & work-item panels in #223).
 *
 * Canonical Chinese terminology strictly follows `GLOSSARY.md`:
 * - Reference Source -> 引用资料 (never 导入文件/文件夹 or 文件或文件夹)
 * - Thought Node -> 思维节点
 * - Composed View Node -> 组合视图节点
 * - Work Tier / Overview Tier -> 工作档 / 概览档
 * - Frontier -> 前沿 (no mixed English "Frontier" in zh)
 */
import type { WorkbenchLocale } from './settings.ts';
import type { StepKind, WorkbenchNode } from './model.ts';
import type { MaterialSourceOrigin } from './materials/types.ts';
import {
  NETWORK_ERROR_RE,
  RATE_LIMIT_ERROR_RE,
  TIMEOUT_ERROR_RE,
} from './turn-error-patterns.ts';

export function pickLocale(locale: WorkbenchLocale | undefined, zh: string, en: string): string {
  return locale === 'en' ? en : zh;
}

const STEP_KIND_LABELS: Record<StepKind, { zh: string; en: string }> = {
  thought: { zh: '思维节点', en: 'Thought' },
  human: { zh: '研究者', en: 'Researcher' },
  prompt: { zh: '步骤', en: 'Step' },
  note: { zh: '便签', en: 'Note' },
  file: { zh: '引用资料', en: 'Reference Source' },
  link: { zh: '链接', en: 'Link' },
  frame: { zh: '区域框', en: 'Frame' },
};

export function localizeStepKind(kind: StepKind, locale: WorkbenchLocale = 'zh'): string {
  const entry = STEP_KIND_LABELS[kind];
  if (!entry) return kind;
  return locale === 'en' ? entry.en : entry.zh;
}

const FRAME_COLOR_LABELS: Record<string, { zh: string; en: string }> = {
  gray: { zh: '灰', en: 'Gray' },
  blue: { zh: '蓝', en: 'Blue' },
  green: { zh: '绿', en: 'Green' },
  amber: { zh: '琥珀', en: 'Amber' },
  purple: { zh: '紫', en: 'Purple' },
  red: { zh: '红', en: 'Red' },
};

export function localizeFrameColorLabel(color: string, locale: WorkbenchLocale = 'zh'): string {
  const entry = FRAME_COLOR_LABELS[color];
  if (!entry) return color;
  return locale === 'en' ? entry.en : entry.zh;
}

const TYPE_BADGE_LABELS: Record<string, { zh: string; en: string }> = {
  ruleout: { zh: '排除', en: 'Ruled out' },
  decision: { zh: '决定', en: 'Decision' },
  pivot: { zh: '转向', en: 'Pivot' },
  open: { zh: '待定', en: 'Open' },
  insight: { zh: '洞察', en: 'Insight' },
};

export function localizeTypeBadgeLabel(type: string, locale: WorkbenchLocale = 'zh'): string {
  const entry = TYPE_BADGE_LABELS[type];
  if (!entry) return type;
  return locale === 'en' ? entry.en : entry.zh;
}

export function localizeSourceOrigin(
  origin: MaterialSourceOrigin | undefined,
  workspacePathStatus?: WorkbenchNode['data']['workspacePathStatus'],
  locale: WorkbenchLocale = 'zh',
): string {
  if (workspacePathStatus === 'missing') return pickLocale(locale, '路径失效', 'Missing path');
  if (origin === 'workspace-ref') return pickLocale(locale, '工作区引用', 'Workspace ref');
  if (origin === 'imported-copy') return pickLocale(locale, '导入副本', 'Imported copy');
  return pickLocale(locale, '仅本地预览', 'Local preview');
}

const MATERIAL_KIND_EN_LABELS: Record<string, string> = {
  image: 'Image',
  table: 'Table',
  excel: 'Table',
  text: 'Text',
  markdown: 'Markdown',
  file: 'File',
  pdf: 'PDF',
  html: 'HTML',
  database: 'Database',
  folder: 'Folder',
  model3d: '3D Model',
  docx: 'Word',
  pptx: 'PPT',
};

export function localizeMaterialKindLabel(
  kind: string | undefined,
  fallbackLabel: string,
  locale: WorkbenchLocale = 'zh',
): string {
  if (locale !== 'en') return fallbackLabel;
  if (kind && MATERIAL_KIND_EN_LABELS[kind]) return MATERIAL_KIND_EN_LABELS[kind];
  return fallbackLabel;
}

const COMPOSED_BLOCK_LABELS: Record<string, { zh: string; en: string }> = {
  criterion: { zh: '判据原文', en: 'Criterion' },
  quote: { zh: '引用原文', en: 'Quoted text' },
  reading: { zh: '配对读数', en: 'Pair reading' },
  answer: { zh: '已接收回答', en: 'Answer' },
  source: { zh: '引用出处', en: 'Citation source' },
  figure: { zh: '科学图形', en: 'Figure' },
  status: { zh: '执行状态', en: 'Status' },
  preset: { zh: '完整研究组件', en: 'Research module' },
  summary: { zh: '摘要', en: 'Summary' },
  table: { zh: '表格', en: 'Table' },
  chart: { zh: '图表', en: 'Chart' },
  checklist: { zh: '清单', en: 'Checklist' },
  delivery_brief: { zh: '交付证据摘要', en: 'Delivery brief' },
  kpi_strip: { zh: '指标带', en: 'KPI strip' },
  ranked_candidates: { zh: '候选排序', en: 'Ranked candidates' },
  variable_dictionary: { zh: '变量字典', en: 'Variable dictionary' },
  generative_layout: { zh: '生成式探索块', en: 'Generative exploration block' },
  extension: { zh: '扩展块', en: 'Extension block' },
};

export function localizeComposedBlockKind(kind: string, locale: WorkbenchLocale = 'zh'): string {
  const entry = COMPOSED_BLOCK_LABELS[kind];
  if (!entry) return kind;
  return locale === 'en' ? entry.en : entry.zh;
}

const COMPOSED_PRESET_LABELS: Record<string, { zh: string; en: string }> = {
  ResearchScope: { zh: '研究范围', en: 'Research scope' },
  ResearchProgress: { zh: '研究进度', en: 'Research progress' },
  EvidenceLocator: { zh: '出处和产物', en: 'Sources & artifacts' },
  ResearchFigure: { zh: '科学图形', en: 'Figure' },
  ResearchQuestions: { zh: '建议下一问', en: 'Suggested next questions' },
  EvidenceSpecimen: { zh: '完整证据卡', en: 'Evidence specimen' },
  InvestigationPreview: { zh: '完整调查详情', en: 'Investigation preview' },
};

export function localizeComposedPresetLabel(preset: string, locale: WorkbenchLocale = 'zh'): string {
  const entry = COMPOSED_PRESET_LABELS[preset];
  if (!entry) return preset;
  return locale === 'en' ? entry.en : entry.zh;
}

export type TurnErrorCategory = 'timeout' | 'rate-limit' | 'network' | 'generic';

export interface ClassifiedTurnError {
  category: TurnErrorCategory;
  headline: string;
  guidance: string;
  rawDetail: string | null;
  detailsSummary: string;
}

/**
 * Classify common gateway / runtime errors into calm, actionable recovery copy while preserving
 * raw technical payload (`HTTP 504`, `request_id`, etc.) inside a collapsible `<details>` block.
 */
export function classifyTurnError(
  rawError: string | undefined,
  options: { locale?: WorkbenchLocale; hasSessionId?: boolean } = {},
): ClassifiedTurnError {
  const locale = options.locale ?? 'zh';
  const hasSession = Boolean(options.hasSessionId);
  const raw = (rawError ?? '').trim();
  const detailsSummary = pickLocale(locale, '查看技术详情', 'Technical details');

  if (TIMEOUT_ERROR_RE.test(raw)) {
    return {
      category: 'timeout',
      headline: pickLocale(locale, '响应超时（上游网关 504）', 'Request timed out (Gateway 504)'),
      guidance: hasSession
        ? pickLocale(
            locale,
            '已完成的工具步骤与中间产物已保留，可点击「继续会话」接着生成结论，或「修改重试」切换模型通道。',
            'Prior tool steps and intermediate results are preserved. Click "Resume session" to continue, or "Edit & retry" to switch model channel.',
          )
        : pickLocale(
            locale,
            '本次请求等待上游响应超时，可点击「重试」重新发送，或「修改重试」切换其他模型通道。',
            'The upstream gateway timed out before responding. Click "Retry" to send again, or "Edit & retry" to switch model channel.',
          ),
      rawDetail: raw || null,
      detailsSummary,
    };
  }

  if (RATE_LIMIT_ERROR_RE.test(raw)) {
    return {
      category: 'rate-limit',
      headline: pickLocale(locale, '触发模型限流（HTTP 429）', 'Rate limited (HTTP 429)'),
      guidance: hasSession
        ? pickLocale(
            locale,
            '已完成的前置步骤已保留，请稍候片刻再点击「继续会话」，或点击「修改重试」切换到备用模型通道。',
            'Prior tool steps are preserved. Wait briefly and click "Resume session", or click "Edit & retry" to switch to another model channel.',
          )
        : pickLocale(
            locale,
            '当前通道并发请求较多，请稍候片刻再点击「重试」，或点击「修改重试」切换到备用模型通道。',
            'This channel is temporarily rate-limited. Wait briefly and click "Retry", or click "Edit & retry" to pick another channel.',
          ),
      rawDetail: raw || null,
      detailsSummary,
    };
  }

  if (NETWORK_ERROR_RE.test(raw)) {
    return {
      category: 'network',
      headline: pickLocale(locale, '网络连接中断', 'Network connection interrupted'),
      guidance: hasSession
        ? pickLocale(
            locale,
            '已完成的前置步骤与本地产物已保留，恢复网络后可点击「继续会话」，或「修改重试」切换通道。',
            'Prior tool steps and local artifacts are preserved. Once connected, click "Resume session" or "Edit & retry" to switch channel.',
          )
        : pickLocale(
            locale,
            '暂时无法连接到模型服务，请检查网络或代理设置后点击「重试」，或「修改重试」更换通道。',
            'Unable to reach the model service. Check your network or proxy settings, then click "Retry" or "Edit & retry".',
          ),
      rawDetail: raw || null,
      detailsSummary,
    };
  }

  return {
    category: 'generic',
    headline: pickLocale(locale, '本次执行异常中断', 'Turn interrupted'),
    guidance: hasSession
      ? pickLocale(
          locale,
          '已完成的工具步骤已保留，可点击「继续会话」接续执行，或「修改重试」调整问题与通道。',
          'Prior tool steps are preserved. Click "Resume session" to continue, or "Edit & retry" to adjust the prompt or channel.',
        )
      : pickLocale(
          locale,
          '可点击「重试」重新发送，或点击「修改重试」调整问题与模型通道。',
          'Click "Retry" to send again, or "Edit & retry" to edit the prompt or switch model channel.',
        ),
    rawDetail: raw || null,
    detailsSummary,
  };
}

export function getCanvasCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  return {
    hud: {
      loading: en ? 'Loading local canvas…' : '读取本地画布…',
      canvasAria: en ? 'Workbench canvas' : '工作台画布',
      zoomGroupAria: en ? 'Canvas zoom' : '画布缩放',
      zoomOut: en ? 'Zoom out' : '缩小',
      zoomIn: en ? 'Zoom in' : '放大',
      fitView: en ? 'Fit view' : '适应视图',
      fitViewTooltip: en ? 'Fit view (F)' : '适应视图（F）',
      tierWorkTooltip: en
        ? 'Work tier (full content and inline editing)'
        : '当前为工作档（完整正文与编辑）',
      tierOverviewTooltip: en
        ? 'Overview tier (structural scan and frame landmarks)'
        : '当前为概览档（结构浏览与区域地标）',
      legendToggleAria: en ? 'Toggle canvas legend' : '查看画布图例',
      legendAria: en ? 'Canvas legend' : '画布图例',
      legendTitle: en ? 'Canvas legend' : '画布图例',
      legendThought: en ? 'Thought Node' : '思维节点',
      legendFrontier: en ? 'Frontier' : '前沿',
      legendDependency: en ? 'Blocking Dep' : '阻塞依赖',
      legendProvenance: en ? 'Provenance' : '溯源引用',
      wikiStale: (count: number) => (en ? `Stale Wiki (${count})` : `百科待复核（${count}）`),
      lineageAria: en ? 'Semantic lineage legend' : '语义来源路径图例',
      lineageCarry: (count: number) => (en ? `Session carry (${count})` : `会话延续链（${count}）`),
      lineageCited: (count: number) => (en ? `Direct citations (${count})` : `直接引用输入（${count}）`),
      lineageDrift: (count: number) => (en ? `Downstream drift (${count})` : `下游漂移波及（${count}）`),
      lineageSelectHint: en ? 'Select a node to inspect lineage' : '请选择节点以查看来源路径',
      lineageNoLinksHint: en ? 'No linked lineage nodes for this selection' : '当前节点暂无可见来源关联',
      foldLabel: (count: number) => (en ? `${count} follow-up turns` : `连续追问 ${count} 轮`),
      foldExpandShort: en ? 'Expand' : '展开',
      foldExpandFull: (count: number) => (en ? `Expand · ${count} follow-up turns` : `展开 · 连续追问 ${count} 轮`),
      defaultNoteTemplate: en
        ? '# New note\nCapture observations, criteria, or items to verify.'
        : '# 新建便签\n记录观察、口径或待核对线索。',
      defaultFrameTitle: en ? 'Untitled frame' : '未命名区域',
      dropNoFiles: en ? 'No readable files found. Empty folders can be dropped directly here.' : '没有读到文件。空文件夹可以直接拖到这里。',
      addedSourceSingle: (label: string) => (en ? `Added reference source · ${label}` : `已添加引用资料 · ${label}`),
      addedSourceMulti: (count: number) => (en ? `Added ${count} reference sources` : `已添加引用资料 · ${count} 个项目`),
    },
    empty: {
      readOnlyEmpty: en ? 'This canvas has no nodes.' : '这个画布没有节点。',
      newThought: en ? 'New thought node' : '新建对话节点',
      newNote: en ? 'New note' : '新建便签',
      addSources: en ? 'Add reference sources' : '添加引用资料',
      hint: en
        ? 'Right-click blank canvas to create nodes, or drag local files directly onto the canvas'
        : '右键空白处可随时新建节点，也可直接将本地文件拖放到画布中',
      tipsRegionAria: en ? 'Starter workflows' : '从哪里开始',
      tipsHeader: en ? 'Where to start' : '从哪里开始',
      tipsSwitchGroupAria: en ? 'Switch tip' : '切换提示',
      tipsPrev: en ? 'Previous tip' : '上一条提示',
      tipsNext: en ? 'Next tip' : '下一条提示',
      tipsSelectGroupAria: en ? 'Choose tip' : '选择提示条目',
      tipsDotAria: (index: number, headline: string) => (en ? `Tip ${index + 1}: ${headline}` : `第 ${index + 1} 条：${headline}`),
    },
    radial: {
      aria: en ? 'Canvas creation wheel' : '画布新建轮盘',
      cancelAria: en ? 'Cancel creation wheel' : '取消轮盘',
      cuePinned: en ? 'Click to create' : '点击确认',
      cueDragging: en ? 'Release to create' : '松手创建',
    },
    fullscreen: {
      exit: en ? 'Exit fullscreen' : '退出全屏',
      openDetails: en ? 'Back to details' : '返回详情',
      openDetailsAria: en ? 'Close fullscreen and open node details drawer' : '关闭全屏并返回节点详情抽屉',
      copyAnswer: en ? 'Copy answer' : '复制回答',
      copied: en ? 'Copied' : '已复制',
      copySuccess: en ? 'Answer copied to clipboard' : '已复制回答到剪贴板',
      copyFailed: en ? 'Copy failed' : '复制失败',
    },
    selection: {
      toolbarAria: en ? 'Multi-select actions' : '多选操作',
      selectedCount: (count: number) => (en ? `${count} selected` : `已选 ${count} 个节点`),
      fanIn: en ? 'Combine & ask' : '合并提问',
      wrapFrame: en ? 'Wrap in frame' : '框选为区域',
      align: en ? 'Align' : '对齐',
      duplicate: en ? 'Duplicate' : '复制',
      archive: en ? 'Archive' : '归档',
      delete: en ? 'Delete' : '删除',
      clear: en ? 'Clear selection' : '清除选择',
    },
    quickSearch: {
      dialogAria: en ? 'Canvas quick search' : '画布速查',
      placeholder: en
        ? 'Search nodes or commands… (↑↓ select, Enter jump, Esc close)'
        : '搜索当前画布节点或命令…（↑↓ 选择，Enter 定位，Esc 关闭）',
      close: en ? 'Close' : '关闭',
      listAria: en ? 'Matching results' : '匹配结果',
      empty: en ? 'No matching nodes or commands' : '没有匹配的节点或命令',
      cmdNewNode: en ? 'New thought node' : '新建对话节点',
      cmdNewNote: en ? 'New note' : '新建便签',
      cmdNewFrame: en ? 'New frame' : '新建区域框',
      cmdAddSources: en ? 'Add reference sources' : '添加引用资料',
      cmdAutoLayout: en ? 'Auto-layout horizontally' : '自动横向布局',
      cmdFitView: en ? 'Fit view' : '适应视图',
      metaCommand: en ? 'Command' : '命令',
      metaShortcutF: en ? 'Shortcut F' : '快捷键 F',
    },
    contextMenu: {
      menuAria: en ? 'Node actions' : '节点菜单',
      sectionExplore: en ? 'Explore' : '探索',
      sectionOrganize: en ? 'Organize & view' : '组织与视图',
      sectionCleanup: en ? 'Cleanup' : '清理',
      followUp: en ? 'Follow up' : '继续追问',
      comparativeReplay: en ? 'Comparative replay' : '对照重跑',
      promoteToWorkItem: en ? 'Convert to work item…' : '转为工作项…',
      markRejected: en ? 'Exclude branch' : '排除此分支',
      unmarkRejected: en ? 'Restore branch' : '恢复此分支',
      collapseNode: en ? 'Collapse node' : '折叠节点',
      expandNode: en ? 'Expand node' : '展开节点',
      renameTitle: en ? 'Rename title' : '重命名标题',
      editTitleAria: en ? 'Edit semantic node title' : '编辑节点语义标题',
      titlePlaceholder: en ? 'Short topic: takeaway' : '短词：说明',
      titleResetHint: en ? 'Save empty to restore fallback title and unlock auto-titling' : '留空保存可恢复默认占位并解锁',
      saveTitle: en ? 'Save title' : '保存标题',
      resetDefault: en ? 'Reset default' : '恢复默认',
      regenerateTitle: en ? 'Regenerate title' : '重新生成标题',
      unlockTitle: en ? 'Unlock auto-titling' : '解锁自动命名',
      editAlias: en ? 'Edit display alias' : '修改显示别名',
      setAlias: en ? 'Set display alias' : '设置显示别名',
      editAliasAria: en ? 'Edit display alias' : '编辑节点显示别名',
      aliasPlaceholder: en ? 'Enter canvas display alias…' : '输入当前画布显示别名…',
      aliasHint: en ? 'Display-only on this canvas; never renames the underlying file' : '仅作用于当前画布显示，不修改磁盘文件或原件',
      saveAlias: en ? 'Save alias' : '保存别名',
      clearAliasShort: en ? 'Clear alias' : '清除别名',
      clearAlias: en ? 'Clear display alias' : '清除显示别名',
      moveBlockUp: en ? 'Move block up' : '块前移（末项上移）',
      moveBlockDown: en ? 'Move block down' : '块后移（首项下移）',
      hideComposedView: en ? 'Hide view' : '撤下视图',
      overrideChannel: en ? 'Override execution channel…' : '覆盖本节点执行通道…',
      overrideChannelTitle: en ? 'Override execution channel' : '覆盖本节点执行通道',
      overrideModel: en ? 'Model' : '模型',
      overrideModelAria: en ? 'Override node model' : '覆盖本节点模型',
      overrideEffort: en ? 'Reasoning' : '推理强度',
      overrideEffortAria: en ? 'Override reasoning effort' : '覆盖本节点推理强度',
      hostDefaultModel: (label?: string) => (
        en
          ? (label ? `Host default (${label})` : 'Host default')
          : (label ? `宿主默认模型（${label}）` : '宿主默认模型')
      ),
      followDefaultEffort: (label?: string) => (
        en
          ? (label ? `Follow default (${label})` : 'Follow default')
          : (label ? `跟随默认（${label}）` : '跟随默认')
      ),
      applyOverride: en ? 'Apply override' : '应用覆盖',
      resetCanvasDefault: en ? 'Reset to canvas default' : '恢复画布默认',
      replayView: en ? 'Replay view in Session Mode' : '在会话模式恢复此视角',
      focusNode: en ? 'Center & focus' : '居中聚焦',
      openHostChat: en ? 'View original session' : '查看原始会话',
      copy: en ? 'Copy' : '复制',
      copySubmenuAria: en ? 'Copy submenu' : '复制子菜单',
      duplicateNode: en ? 'Duplicate node' : '复制节点',
      copyContent: en ? 'Copy content' : '复制内容',
      more: en ? 'More' : '更多',
      moreSubmenuAria: en ? 'More actions submenu' : '更多操作子菜单',
      renameFrame: en ? 'Rename frame' : '重命名区域',
      editFrameTitleAria: en ? 'Edit frame title' : '编辑区域标题',
      frameTitlePlaceholder: en ? 'Enter frame title…' : '输入区域标题…',
      saveFrameTitle: en ? 'Save name' : '保存区域名',
      suggestFrameTitle: en ? 'Suggest frame title' : '建议区域标题',
      arrangeComposedView: en ? 'Arrange view in drawer' : '在右侧整理视图',
      openSourceReader: en ? 'Open in Source Reader' : '在资料阅读器中打开',
      openDetails: en ? 'Open details' : '在右侧查看详情',
      continueInSession: en ? 'Continue in Session Mode' : '在会话模式继续',
      archiveNode: en ? 'Archive node' : '归档节点',
      unarchiveNode: en ? 'Unarchive' : '取消归档',
      deleteNode: en ? 'Delete node' : '删除节点',
      toastTitleRestored: en
        ? 'Restored default title and unlocked auto-titling'
        : '已恢复节点默认占位标题并解锁自动命名',
      toastTitleUnlocked: en ? 'Auto-titling unlocked' : '已解锁节点自动命名',
      toastAliasCleared: en ? 'Cleared display alias' : '已清除节点显示别名',
      toastCopied: en ? 'Copied to clipboard' : '已复制到剪贴板',
      toastCopyFailed: en ? 'Copy failed' : '复制失败',
      toastBranchRejected: en ? 'Excluded branch' : '已排除此分支',
      toastBranchRestored: en ? 'Restored branch' : '已恢复此分支',
      toastUndo: en ? 'Undo' : '撤销',
    },
    thought: {
      details: en ? 'Details' : '详情',
      viewing: en ? 'Viewing' : '查看中',
      detailsAria: en ? 'Open details drawer' : '在右侧查看详情',
      fullscreen: en ? 'Fullscreen' : '全屏',
      fullscreenAria: en ? 'View fullscreen' : '全屏查看',
      collapse: en ? 'Collapse node' : '折叠节点',
      expand: en ? 'Expand node' : '展开节点',
      renameTitleAria: en ? 'Edit semantic node title' : '编辑节点语义标题',
      doubleClickRename: (title: string) => (en ? `${title} (double-click to rename)` : `${title}（双击原地重命名）`),
      titleLockedTitle: en ? 'Title locked (manual name protected from auto-titling)' : '标题已锁定（手动命名，不会被自动覆盖）',
      titleLockedAria: en ? 'Title locked' : '标题已锁定',
      running: en ? 'Running' : '运行中',
      waiting: en ? 'Needs input' : '待你确认',
      cancelled: en ? 'Cancelled' : '已取消',
      error: en ? 'Error' : '出错',
      replayBranch: en ? 'Comparative replay' : '对照重跑分支',
      replayShort: en ? 'Comparative replay' : '对照重跑',
      premiseDriftedOne: en ? 'Premise drifted' : '前提已变更',
      premiseDriftedMany: (n: number) => (en ? `Premise drift · ${n}` : `前提漂移 · ${n}`),
      premiseDriftAria: (n: number) => (en ? `Premise drift: ${n} upstream changes, click to inspect` : `前提漂移：${n} 项上游变更，点击查看详情`),
      archived: en ? 'Archived' : '已归档',
      example: en ? 'Example' : '示例',
      generating: en ? 'Generating' : '回答生成中',
      contextNearLimit: en ? 'Context near limit' : '上下文临近上限',
      channelOverridePrefix: (label: string) => (en ? `Channel: ${label}` : `通道覆盖：${label}`),
      rejectedBadge: en ? 'Excluded' : '已排除',
      rejectedDefaultReason: en
        ? ': Marked as an excluded branch (kept on canvas only)'
        : '：已标记为排除分支，仅保留在画布思维层',
      viewFullContent: en ? 'View full content →' : '查看完整内容 →',
      runningFallback: en ? 'Calling model and tools…' : '正在调用模型与工具，请稍候…',
      stop: en ? 'Stop' : '停止',
      waitingPrompt: en ? 'Agent is waiting for your confirmation or input' : 'Agent 正在等待你确认或补充',
      respondNow: en ? 'Respond now' : '立即处理',
      resumeSession: en ? 'Resume session' : '继续会话',
      resumeSessionTitle: en
        ? 'Continue using completed tool calls and intermediate artifacts in this session'
        : '沿用当前会话已完成的工具调用与中间产物继续生成结论',
      retry: en ? 'Retry' : '重试',
      editRetry: en ? 'Edit & retry' : '修改重试',
      followUp: en ? 'Follow up…' : '继续追问…',
      queueFollowUp: en ? 'Queue follow-up…' : '排队追问…',
      replayBtnTitle: en
        ? 'Branch an independent comparative replay draft while keeping this baseline immutable'
        : '派生独立对照重跑草稿，原基线节点保持不可变',
      highlights: (n: number) => (en ? `${n} highlights` : `${n} 高亮`),
      imported: en ? 'Imported' : '导入',
      fromHypothesis: (id: string) => (en ? `From ${id}` : `来自 ${id}`),
      viewOriginSession: (turn: number) => (en ? `View session · Turn ${turn}` : `查看原会话 · 第 ${turn} 轮`),
      removeFromCopy: en ? 'Remove from copy' : '从当前副本移除',
      copyQuestion: en ? 'Copy prompt' : '复制问题',
      openSession: en ? 'Open session' : '打开对话会话',
      importTurns: en ? 'Import turns' : '导入回合',
      importing: en ? 'Importing…' : '导入中…',
      viewAnswerNode: en ? 'View answer' : '查看回答节点',
      retrySend: en ? 'Retry send' : '重试发送',
      sending: en ? 'Sending…' : '发送中…',
    },
    content: {
      untitledLink: en ? 'Untitled link' : '未命名链接',
      note: en ? 'Note' : '便签',
      chartViewer: en ? 'Chart viewer' : '图表查看器',
      chartExcerpt: en ? 'Chart excerpt' : '图表摘录',
      imageExcerpt: en ? 'Image excerpt' : '截图摘录',
      sourceExcerpt: en ? 'Source excerpt' : '资料摘录',
      textExcerpt: en ? 'Text excerpt' : '段落摘录',
      read: en ? 'Read' : '阅读',
      reading: en ? 'Reading' : '阅读中',
      viewing: en ? 'Viewing' : '查看中',
      readAria: (title: string) => (en ? `Read ${title}` : `阅读 ${title}`),
      ask: en ? 'Ask' : '提问',
      askChartTitle: en ? 'Start a linked question from this chart' : '基于此图表新建关联提问',
      fullscreen: en ? 'Fullscreen' : '全屏',
      fullscreenAria: en ? 'View fullscreen' : '全屏查看',
      deleteNode: en ? 'Delete node' : '删除节点',
      originalFile: (name: string) => (en ? `Original: ${name}` : `原件：${name}`),
      originalTitle: (title: string) => (en ? `Original title: ${title}` : `原标题：${title}`),
      editAliasAria: en ? 'Edit display alias' : '编辑引用资料显示别名',
      doubleClickAliasHint: (title: string) => (
        en
          ? `${title} (double-click to set canvas display alias; never renames the file)`
          : `${title}（双击设置画布显示别名，不修改原文件名）`
      ),
      askWithSource: en ? 'Ask with source' : '基于此引用资料提问',
      pathMissingPill: (path?: string) => (
        en
          ? `Missing path (click to relocate)${path ? ` · @${path}` : ''}`
          : `路径失效（点击重新定位）${path ? ` · @${path}` : ''}`
      ),
      pathLocalPreviewPill: en
        ? 'Local preview only (bind workspace to enable @path)'
        : '仅本地预览（绑定工作区后激活 @path）',
      pathAmbiguousPill: en ? 'Multiple matching paths (click to choose)' : '存在多个同名路径（点击确认）',
      pathUnboundPill: en ? 'Unbound workspace path (click to set)' : '未绑定工作区路径（点击设置）',
      pathInputAria: en ? 'Workspace relative path' : '工作区相对路径',
      pathInputPlaceholder: en ? 'Enter workspace relative path…' : '输入工作区相对路径…',
      save: en ? 'Save' : '保存',
      cancel: en ? 'Cancel' : '取消',
      filesCount: (n: number) => (en ? `${n} files` : `${n} 个文件`),
      pagesCount: (n: number) => (en ? `${n} pages` : `共 ${n} 页`),
      slidesCount: (n: number) => (en ? `${n} slides` : `共 ${n} 页幻灯片`),
      sheetLabel: (name: string) => (en ? `Sheet: ${name}` : `工作表：${name}`),
      sheetsCount: (n: number) => (en ? `${n} sheets` : `${n} 个工作表`),
      rowsCols: (rows: number, cols: number) => (en ? `${rows} rows · ${cols} cols` : `${rows} 行 · ${cols} 列`),
      approxLines: (n: number) => (en ? `~${n} lines` : `约 ${n} 行`),
      headingsCount: (n: number) => (en ? `${n} sections` : `${n} 个标题节`),
      encoding: (enc: string) => (en ? `Encoding ${enc}` : `编码 ${enc}`),
      legacyFmt: (fmt: string) => (en ? `Legacy .${fmt}` : `旧版 .${fmt}`),
      dbTables: (n: number) => (en ? `${n} tables` : `${n} 张数据表`),
      vertices: (n: number) => (en ? `${n} vertices` : `${n} 顶点`),
      atoms: (n: number) => (en ? `${n} atoms` : `${n} 原子`),
      staleColumns: en ? 'Headers changed — reselect columns' : '表头已变更，请重选列',
      parseError: en ? 'Preview unavailable' : '无法在线解析',
      noteVersion: (v: number) => (en ? `v${v}` : `版本 ${v}`),
      notePlaceholder: en ? 'Write a note…' : '写下便签…',
      noteEditorAria: en ? 'Note content' : '便签正文',
      noteHistorySummary: (n: number) => (en ? `${n} previous versions` : `已叠放 ${n} 个旧版本`),
      emptyNote: en ? 'Empty note' : '空白笔记',
      fromAnswer: en ? 'From answer ↗' : '摘自回答 ↗',
      viewOrigin: en ? 'View source ↗' : '查看原文 ↗',
      prevChart: en ? 'Prev' : '上一张',
      nextChart: en ? 'Next' : '下一张',
      popoutChart: en ? 'Pop out' : '拆出单图',
      switchChartAria: en ? 'Switch chart' : '切换图表',
      chartsCount: (n: number) => (en ? `${n} charts` : `${n} 张图表`),
      close: en ? 'Close' : '关闭',
      snapshotDialogAria: en ? 'Frozen excerpt snapshot' : '摘录快照回看',
      snapshotFallbackNote: en
        ? 'The original reference source card is no longer on this canvas. Showing the frozen snapshot captured with this excerpt.'
        : '原引用资料卡已不在当前画布上，显示摘录创建时冻结的快照。',
      fullscreenNoteAria: en ? 'Edit note fullscreen' : '全屏编辑便签',
    },
    frame: {
      untitled: en ? 'Untitled frame' : '未命名区域',
      viewing: en ? 'Viewing' : '查看中',
      aria: (title: string) => (en ? `Frame: ${title}` : `区域：${title}`),
      regionEffort: en ? 'Wayfinder Map' : '探索地图',
      regionSpec: en ? 'Spec' : '规格',
      regionTriage: en ? 'Triage' : '接诊单',
      regionDiagnostic: en ? 'Diagnostic' : '故障诊断环',
      carryOnAria: en ? 'Carry inner nodes when dragging frame' : '拖动区域时携带内部节点',
      carryOffAria: en ? 'Move frame without inner nodes' : '拖动区域时不携带内部节点',
      carryOnTitle: en ? 'Carry inner nodes on drag' : '拖动时携带内部节点',
      carryOffTitle: en ? 'Move frame only on drag' : '拖动时只移动区域',
      colorAria: (label: string) => (en ? `Frame color: ${label}` : `区域颜色：${label}`),
      deleteFrame: en ? 'Delete frame' : '删除区域',
      doubleClickEdit: en ? 'Double-click to rename frame' : '双击编辑区域名',
      doubleClickFit: en ? 'Double-click to fit frame' : '双击适配该区域视野',
      truthRegionHint: en
        ? 'Work-item region title is synced from local truth; edit in the right drawer.'
        : '工作项区域标题由本地真源驱动，请在右侧抽屉编辑回写',
      totalItems: (n: number) => (en ? `${n} items` : `共 ${n} 项`),
      activeItems: (n: number) => (en ? `${n} active` : `活跃 ${n}`),
      newTriage: en ? '+ New triage' : '+ 新建接诊单',
    },
    draft: {
      retryChannel: en ? 'Retry channel' : '重试通道',
      retryModelAria: en ? 'Retry model' : '重试模型',
      retryEffortAria: en ? 'Retry reasoning effort' : '重试推理强度',
      effortDefault: (label?: string) => (
        en
          ? (label ? `Default (${label})` : 'Model default')
          : (label ? `默认（${label}）` : '模型默认')
      ),
      resetDefault: en ? 'Reset' : '恢复默认',
      followUpDraft: en ? 'Follow-up draft' : '追问草稿',
      newConversation: en ? 'New conversation' : '新建对话',
      newConversationDraft: en ? 'New conversation draft' : '新对话草稿',
      followUpDraftPending: en ? 'Follow-up draft (pending input)' : '追问草稿（待输入）',
      newConversationDraftPending: en ? 'New conversation draft (pending input)' : '新对话草稿（待输入）',
      untitledDraft: en ? 'Draft' : '待发送草稿',
      cardAria: (title: string) => (en ? `Draft node: ${title}` : `对话节点：${title}`),
      sent: en ? 'Sent' : '已发送',
      queued: en ? 'Queued' : '排队等待中',
      sending: en ? 'Sending' : '发送中',
      upstreamUpdated: en ? 'Upstream updated' : '上游已更新',
      draftStatus: en ? 'Draft' : '草稿',
      replayBadge: en ? 'Comparative replay' : '对照重跑',
      details: en ? 'Details' : '详情',
      removeDraft: en ? 'Remove draft card' : '移除未发送卡片',
      promptAria: en ? 'Prompt' : '提问内容',
      promptPlaceholder: en
        ? 'Ask a question, type / for skills or @ to cite sources (Enter to send, Shift+Enter for newline)'
        : '输入问题，输入 / 调用禾络与本地技能（/ask-phytory）或 @ 引用资料（Enter 发送，Shift+Enter 换行）',
      citedPromptPlaceholder: en
        ? 'Ask a follow-up about the cited items… (Enter to send, Shift+Enter for newline)'
        : '围绕已引用内容继续提问…（Enter 发送，Shift+Enter 换行）',
      citedItemsAria: en ? 'Attached citation items' : '已挂载引用项',
      removeCitedItemAria: (label: string) => (
        en ? `Remove citation item ${label}` : `移除引用项 ${label}`
      ),
      onCanvasTag: en ? 'On canvas' : '已在画布',
      pinToCanvas: en ? 'Pin as source card' : '固定为画布资料卡',
      pinning: en ? 'Pinning…' : '固定中…',
      unmountedMentionsLabel: en ? 'Referenced workspace paths (unpinned):' : '已引用工作区路径（未建卡）：',
      citationPrefix: en ? 'Cited: ' : '引用：',
      sourceUnavailable: en ? 'Source unavailable' : '来源不可用',
      waitingAnswerSuffix: en ? ' · awaiting answer' : ' · 等待回答',
      view: en ? 'View' : '查看',
      remove: en ? 'Remove' : '移除',
      removeRefTitle: en ? 'Remove pending reference' : '断开待发送引用',
      passModeGroupAria: en ? 'Context passing mode' : '上下文传递模式',
      sessionCarry: en ? 'Session carry' : '会话延续',
      sessionCarryTitle: en
        ? 'Continue full parent session history (additional sources injected incrementally)'
        : '延续父节点完整会话历史（额外资料与跨分支引用增量注入）',
      sessionCarryDisabledMissingSession: en
        ? 'Parent node has no host session; Session carry is unavailable'
        : '父节点无宿主会话，无法使用会话延续',
      outputCitation: en ? 'Output citation' : '仅引输出',
      outputCitationTitle: en
        ? 'Start an isolated session citing only the parent output and artifact pointers'
        : '新建隔离会话，仅引入父节点最终输出与产物指针，不继承祖先链',
      cancelQueue: en ? 'Cancel queue' : '取消排队',
      send: en ? 'Send' : '发送',
      sendingBtn: en ? 'Sending…' : '发送中…',
      queueSend: en ? 'Queue send' : '排队发送',
      syncAndSend: en ? 'Sync & send' : '同步最新上下文并发送',
      convertLive: en ? 'Run live' : '转为实测',
      readingVersion: en ? 'Reading version…' : '读取版本中…',
      strategyNewSession: en ? 'New independent session' : '新建独立会话',
      strategyWaitingParent: en ? 'Will carry session after parent completes' : '等待父轮完成后续接',
      strategyBlockedPreset: en ? 'Cannot carry session · incompatible parent session' : '当前无法续接 · 父会话模式不兼容',
      strategyBlockedMissing: en ? 'Cannot carry session · parent session unavailable' : '当前无法续接 · 父会话不可延续',
      strategyStaticMissingSession: en
        ? 'Parent has no host session · created with Output citation'
        : '父节点无宿主会话，已按仅引输出创建',
      strategyContinueNamed: (label: string, extra: number) => (
        en
          ? `Continue "${label}"${extra > 0 ? ` · +${extra} attached` : ''}`
          : `续接「${label}」主线${extra > 0 ? ` · 附加 ${extra} 项` : ''}`
      ),
      strategyContinueAnon: (extra: number) => (
        en
          ? `Continue parent session${extra > 0 ? ` · +${extra} attached` : ''}`
          : `续接主线会话${extra > 0 ? ` · 附加 ${extra} 项` : ''}`
      ),
      strategyForkNamed: (label: string, extra: number) => (
        en
          ? `Fork from "${label}"${extra > 0 ? ` · +${extra} attached` : ''}`
          : `从「${label}」分叉分支${extra > 0 ? ` · 附加 ${extra} 项` : ''}`
      ),
      strategyForkAnon: (extra: number) => (
        en
          ? `Fork parent session${extra > 0 ? ` · +${extra} attached` : ''}`
          : `原生分叉父会话${extra > 0 ? ` · 附加 ${extra} 项` : ''}`
      ),
      strategyOutputSingle: (label: string) => (
        en
          ? `Output citation · "${label}" output only`
          : `输出引用 · 仅带入「${label}」单节点输出`
      ),
      strategyOutputMulti: (count: number) => (
        en
          ? `Output citation · ${count} outputs only (no ancestor carry)`
          : `输出引用 · 仅带入 ${count} 项单节点输出（不继承祖先会话）`
      ),
      channelHintPrefix: en ? 'Channel notice: ' : '通道提示：',
      concurrencyHint: (count: number) => (
        en
          ? `${count} card(s) already running on this model; concurrent sends may trigger rate-limit retries`
          : `同模型通道已有 ${count} 张卡片运行中，并发发送可能触发限流重试`
      ),
      bindWorkspace: en ? 'Bind workspace' : '绑定工作区',
      relocatePath: en ? 'Relocate path' : '重新定位路径',
      recheck: en ? 'Recheck' : '重新检查',
      checking: en ? 'Checking…' : '检查中…',
      removeRefAndSend: en ? 'Remove reference' : '移除此引用后再发',
      syncCopiesToWorkspace: en ? 'Sync copies to workspace' : '同步导入副本到工作区',
      syncingCopies: en ? 'Syncing copies…' : '正在同步导入副本…',
      fallbackSendCitation: en ? 'Send as output citation' : '改用「仅引输出」发送',
      switchToCitation: en ? 'Switch to output citation' : '仅切为「仅引输出」',
      dismiss: en ? 'Got it' : '知道了',
      queuedWaitingBanner: en
        ? 'Queued: will send automatically with latest results after the parent turn finishes (editable while queued).'
        : '排队等待中：待父轮正常完成后自动纳入最新结果并发出（期间可随时原地修改正文或取消排队）。',
      parentRunningHint: en
        ? 'Parent turn is still running: click "Queue send" to dispatch automatically when it completes.'
        : '父轮仍在后台运行：写好问题后可点击「排队发送」，待父轮正常完成后自动发出。',
      upstreamStaleHint: en
        ? 'Upstream updated: clicking below refreshes the latest context snapshot while keeping your prompt.'
        : '上游已更新：点击下方按钮将自动刷新最新上下文快照并发送，手写问题完整保留。',
    },
    composed: {
      defaultTitle: en ? 'Composed View' : '组合视图',
      verifiedStatus: en ? 'Composed view verified' : '组合视图已核对',
      pendingStatus: en ? 'Pending verification' : '视图待核对',
      blocksCount: (n: number) => (en ? (n === 1 ? '1 block' : `${n} blocks`) : `${n} 个区块`),
      overviewAria: (n: number) => (en ? `Composed view overview (${n} blocks)` : `组合视图概览（${n} 个区块）`),
      forestAria: (title: string) => (en ? `Composed view chart thumbnail: ${title}` : `组合视图图表缩略图：${title}`),
      details: en ? 'Details' : '详情',
      viewing: en ? 'Viewing' : '查看中',
      detailsAria: en ? 'Open details drawer' : '在右侧查看详情',
      fullscreen: en ? 'Fullscreen' : '全屏',
      fullscreenAria: en ? 'View fullscreen' : '全屏查看',
      collapse: en ? 'Collapse node' : '折叠节点',
      expand: en ? 'Expand node' : '展开节点',
      viewSource: en ? 'View source' : '查看原出处',
      viewRequest: en ? 'View request' : '查看原请求',
      sourcesAria: en ? 'Citation sources' : '当前引用出处',
      controlsAria: en ? 'Composed view block order' : '组合视图区块顺序',
      controlsHeading: en ? 'Composed view layout & block order' : '组合视图布局与区块顺序',
      controlsListAria: en ? 'Block order' : '组件顺序',
      moveUp: en ? 'Move up' : '前移',
      moveDown: en ? 'Move down' : '后移',
      hideView: en ? 'Hide view' : '撤下视图',
      changedError: en ? 'View changed; please select again.' : '视图已变化，请重新选择。',
      saveError: en ? 'Unable to save composed view layout.' : '无法保存组合视图的布局。',
      editAliasAria: en ? 'Edit composed view display alias' : '编辑组合视图显示别名',
      doubleClickAliasHint: (title: string) => (en ? `${title} (double-click to set display alias)` : `${title}（双击设置显示别名）`),
    },
    importDialog: {
      title: en ? 'Add reference sources' : '添加引用资料',
      close: en ? 'Close' : '关闭',
      closeAria: en ? 'Close add reference sources' : '关闭添加引用资料',
      tabsAria: en ? 'Reference source origin' : '引用资料来源',
      tabWorkspace: en ? 'From workspace' : '从工作区引用',
      tabExternal: en ? 'Import external files / folders' : '导入外部文件/文件夹',
      searchPlaceholder: en ? 'Search workspace files or paths…' : '搜索工作区文件名或路径…',
      searchAria: en ? 'Search workspace files' : '搜索工作区文件',
      breadcrumbsAria: en ? 'Workspace directory path' : '工作区目录路径',
      rootDir: en ? 'Root' : '根目录',
      loadingTree: en ? 'Reading workspace directory…' : '正在读取工作区目录…',
      emptySearch: en ? 'No matching workspace files or folders found.' : '未找到匹配的工作区文件或文件夹。',
      emptyDir: en
        ? 'Directory is empty (.git, node_modules, .venv, and .DS_Store are ignored).'
        : '当前目录为空（已自动忽略 .git、node_modules、.venv 与 .DS_Store）。',
      kindDir: en ? 'Folder' : '目录',
      kindFile: en ? 'File' : '文件',
      enterDir: en ? 'Open' : '进入',
      truncatedNote: en
        ? 'Results truncated for safety; narrow your search query above.'
        : '结果已按安全上限截断，可通过上方关键字缩小范围。',
      selectedPrefix: en ? 'Selected ' : '已选 ',
      selectedSuffix: en ? ' · zero-copy workspace ref' : ' 项 · 零拷贝工作区引用',
      addingToCanvas: en ? 'Adding…' : '正在引用…',
      addToCanvas: en ? 'Add to canvas' : '添加到画布',
      unboundTitle: en ? 'This canvas is not bound to a local workspace yet' : '当前画布尚未绑定本地工作区',
      unboundDesc: en
        ? 'Bind a local workspace to browse and mount project files as zero-copy workspace references without an active session.'
        : '绑定本地工作区后，无需活跃会话即可直接浏览并搜索项目目录，零拷贝挂载为工作区引用资料，实时读取磁盘最新内容。',
      bindWorkspace: en ? 'Bind local workspace' : '绑定本地工作区',
      importExternalFirst: en ? 'Import external files (local preview)' : '先导入外部文件（仅本地预览）',
      importingStatus: en ? 'Importing reference sources…' : '正在导入引用资料…',
      dropzonePrompt: en
        ? 'Drop external files or folders here, or choose below'
        : '把外部引用资料（文件或文件夹）拖到这里，或点击下方选择',
      dropzoneBoundHint: en
        ? 'External files are deduplicated into .phytory/runtime/imports/ (gitignored); files inside the bound workspace become zero-copy workspace references.'
        : '外部文件将按内容指纹去重落盘至 .phytory/runtime/imports/（已纳入 .gitignore）；桌面端拖入当前工作区内文件将自动降级为零拷贝工作区引用。',
      dropzoneUnboundHint: en
        ? 'Without a bound workspace, external files stay in local preview until you bind a workspace to sync and enable @path.'
        : '当前画布未绑定工作区，外部文件将暂存为「仅本地预览」；绑定工作区后将自动同步落盘并激活 @path。',
      dropzoneLimitsHint: en
        ? 'Automatically skips .git, node_modules, .venv, and .DS_Store; batches over 50 MB or 100 files ask for boundary confirmation.'
        : '文件夹自动跳过 .git、node_modules、.venv 与 .DS_Store；单批超 50 MB 或文件数超 100 时将先触发边界确认。',
      chooseFiles: en ? 'Choose files' : '选择文件',
      chooseFolder: en ? 'Choose folder' : '选择文件夹',
      boundaryAria: en ? 'Boundary confirmation: large external import' : '边界确认：外部导入确认',
      boundaryTitle: en ? 'Boundary confirmation: large external import' : '边界确认：外部导入体积或文件数较大',
      boundaryCancel: en ? 'Cancel' : '取消',
      boundaryConfirm: en ? 'Confirm import' : '确认导入',
      boundaryCancelNote: en ? 'Cancelling writes nothing to local cache or disk.' : '取消后不会写入任何本地缓存或磁盘副本。',
      boundaryDestBound: en
        ? 'Workspace staging dir .phytory/runtime/imports/ (gitignored)'
        : '工作区隔离目录 .phytory/runtime/imports/（已纳入 .gitignore）',
      boundaryDestUnbound: en
        ? 'Browser local preview cache (auto-syncs to .phytory/runtime/imports/ once bound)'
        : '浏览器本地预览暂存（绑定工作区后将自动同步至 .phytory/runtime/imports/）',
      boundaryDestLabel: en ? 'Destination: ' : '目标落盘位置：',
      readTreeFailed: en ? 'Failed to read workspace directory' : '读取工作区目录失败',
      noImportableFiles: en
        ? 'No importable files found (.git, node_modules, .venv, and .DS_Store are skipped automatically). Empty folders can be dropped directly.'
        : '没有读到可导入文件（已自动跳过 .git、node_modules、.venv 与 .DS_Store）。空文件夹可直接拖入。',
      openCanvasFirst: en
        ? 'Open or create a canvas before adding reference sources.'
        : '请先打开或新建一个画布，再添加引用资料。',
      noFilesRead: en
        ? 'No files read. Empty folders can be dropped directly here.'
        : '没有读到文件。空文件夹可以直接拖到这里。',
      addedSourceSingle: (label: string) => (
        en ? `Added reference source · ${label}` : `已添加引用资料 · ${label}`
      ),
      addedSourceMulti: (count: number) => (
        en ? `Added reference sources · ${count} items` : `已添加引用资料 · ${count} 个项目`
      ),
      mountedWorkspaceSingle: (label: string) => (
        en ? `Mounted workspace source · ${label}` : `已引用工作区资料 · ${label}`
      ),
      mountedWorkspaceMulti: (count: number) => (
        en ? `Mounted workspace sources · ${count} items` : `已引用工作区资料 · ${count} 个项目`
      ),
      bindWorkspaceReason: en
        ? 'Bind a local workspace to mount project files and folders as zero-copy references.'
        : '绑定本地工作区后，可直接零拷贝引用目录内文件或文件夹。',
    },
    drawer: {
      aria: en ? 'Node details drawer' : '节点详情抽屉',
      title: en ? 'Node details' : '节点详情',
      resizerAria: en ? 'Resize details drawer' : '拖拽调整详情抽屉宽度',
      resizerTitle: en ? 'Drag to resize; double-click to toggle wide/standard' : '左右拖拽调宽，双击快速切换加宽/标准',
      widen: en ? 'Widen' : '加宽',
      narrow: en ? 'Narrow' : '收窄',
      widenTitle: en ? 'Widen drawer for tables and long reports' : '二次拉开抽屉以阅读宽表格与长报告',
      narrowTitle: en ? 'Return to standard drawer width' : '收窄至标准抽屉宽度',
      pin: en ? 'Pin' : '固定',
      pinned: en ? 'Pinned' : '已固定',
      pinTitle: en ? 'Pin current node so selecting other cards does not switch the drawer' : '固定当前节点，切选画布其他节点时不切换抽屉',
      unpinTitle: en ? 'Unpin so the drawer follows single-node selection' : '取消固定，恢复跟随画布单选节点切换',
      fullscreen: en ? 'Fullscreen' : '全屏',
      fullscreenTitle: en ? 'Open fullscreen reader' : '全屏精读',
      continueInSession: en ? 'Continue in Session Mode' : '在会话模式继续',
      close: en ? 'Close' : '关闭',
      closeAria: en ? 'Close node details' : '关闭节点详情',
      tabsAria: en ? 'Detail sections' : '详情分区',
      tabContent: en ? 'Full content' : '完整内容',
      tabQa: (n: number) => (en ? `Q&A (${n})` : `多轮问答 (${n})`),
      tabDelivery: en ? 'Delivery brief' : '交付摘要',
      tabCharts: (n: number) => (en ? `Charts (${n})` : `统计图表 (${n})`),
      tabLiterature: (n: number) => (en ? `Literature (${n})` : `文献核验 (${n})`),
      tabReview: (n: number) => (en ? `Review (${n})` : `审稿清单 (${n})`),
      tabEvidence: en ? 'Evidence & audit' : '校验与审计',
      tabExecution: (pending: boolean) => (
        en ? `Execution${pending ? ' · Action needed' : ''}` : `运行与上下文${pending ? ' · 待处理' : ''}`
      ),
      question: en ? 'Question' : '问题',
      answer: en ? 'Answer' : '回答',
      copyAnswer: en ? 'Copy answer' : '复制回答',
      copied: en ? 'Copied' : '已复制',
      copySuccess: en ? 'Answer copied to clipboard' : '已复制回答到剪贴板',
      copyFailed: en ? 'Copy failed' : '复制失败',
      workspaceArtifacts: en ? 'Workspace artifacts' : '工作区产物',
      runningTitle: en ? 'Agent running' : 'dsh 正在运行',
      waitingTitle: en ? 'Waiting for input' : '等待确认或补充',
      runningFallback: en ? 'Calling model and tools…' : '正在调用模型与工具，请稍候…',
      toolTrailSummary: (n: number) => (en ? `Recent tool trail (${n})` : `最近工具轨迹（${n}）`),
      toolRunning: en ? 'Running' : '运行中',
      toolDone: en ? 'Done' : '完成',
      syncProgress: en ? 'Sync progress' : '立即同步进度',
      stopGeneration: en ? 'Stop' : '停止生成',
      stopping: en ? 'Stopping…' : '停止中…',
      errorHeading: en ? 'Turn failed' : '执行出错',
      modelPrefix: (name: string) => (en ? `Model: ${name}` : `模型：${name}`),
      syncResult: en ? 'Sync session result' : '同步会话结果',
      cancelledHeading: en ? 'Generation cancelled' : '已取消生成',
      cancelledGuidance: en
        ? 'You can edit the prompt or switch the execution channel before retrying.'
        : '可修改问题或切换执行通道后重新发起。',
      composedPreview: en ? 'View content' : '视图内容',
      composedUnavailable: en
        ? 'Composed view fell back to a readable summary because its declaration or source turn is unavailable in this canvas.'
        : '组合视图已回退为可读摘要：当前画布无法核对视图声明对应的项目、请求或执行尝试。',
      noteContent: en ? 'Note' : '便签正文',
      excerptContent: en ? 'Excerpt' : '资料摘录',
      excerptOpenSource: en ? 'Open source' : '定位来源',
      linkDetails: en ? 'Link' : '链接信息',
      linkNote: en ? 'Note' : '附注',
      frameSummary: en ? 'Region frame' : '区域框概览',
      frameRegionCounts: (resolved: number, total: number, frontier: number) => (
        en
          ? `${resolved}/${total} resolved · ${frontier} frontier`
          : `已决 ${resolved}/${total} · 前沿 ${frontier}`
      ),
      sessionCopyHeading: en ? 'Session copy origin' : '会话副本来源',
      premiseDriftBadge: (n: number) => (en ? `Premise drift · ${n}` : `前提漂移 · ${n}`),
      premiseDriftNote: en
        ? 'Non-blocking notice · original snapshot remains readable'
        : '非阻断提醒 · 原快照仍可阅读或追问',
      premiseDriftReasonLabel: (code: string, fallback: string) => {
        if (!en) return fallback;
        switch (code) {
          case 'source-file-updated':
            return 'Reference source content updated';
          case 'source-columns-stale':
            return 'Selected table columns became stale';
          case 'upstream-replayed':
            return 'Upstream node has a comparative replay';
          case 'upstream-archived':
            return 'Upstream node was archived';
          case 'upstream-rejected':
            return 'Upstream branch was excluded';
          default:
            return fallback;
        }
      },
      directUpstream: en ? 'Direct upstream' : '直接上游',
      transitiveHops: (hops: number) => (en ? `Propagated · ${hops} hops` : `传递 · ${hops} 跳`),
      jumpSource: en ? 'Locate source' : '定位源头',
      jumpReplacement: en ? 'View replay' : '查看重跑节点',
      rerunPremiseBranch: en ? 'Replay branch with latest premises' : '按新前提重跑此分支',
      rejectedBadge: en ? 'Excluded branch' : '已排除分支',
      rejectedNote: en
        ? 'Kept only on the canvas thought layer as an excluded-branch record; never written to formal work items or ledgers.'
        : '仅保留在画布思维层作为已排除分支记录，不会自动写入正式工作项或账本。',
      rejectedReasonAria: en ? 'Exclusion reason note' : '排除原因说明',
      rejectedReasonPlaceholder: en ? 'Optional: brief reason this branch was excluded' : '可选：简要记录排除此分支的原因',
      rejectedReasonAutoSaveHint: en ? 'Auto-saves on blur or switch' : '失焦或切换节点时自动保存',
      rejectedReasonSaved: en ? 'Saved' : '已自动保存',
      saveNote: en ? 'Save note' : '保存说明',
      unmarkRejected: en ? 'Restore branch' : '恢复此分支',
      toastReasonUpdated: en ? 'Updated exclusion note' : '已更新排除原因说明',
      toastBranchRestored: en ? 'Restored branch' : '已恢复此分支',
      replayTitle: en ? 'Snapshot provenance & View Replay' : '快照溯源与视角回放',
      frozenSnapshot: en ? 'Frozen snapshot' : '冻结快照',
      replayBtn: en ? 'Restore view in Session Mode' : '在会话模式恢复此视角',
      chartsTotal: (n: number) => (en ? `${n} charts` : `共 ${n} 张图表`),
      chartsTotalExtracted: (n: number) => (en ? `${n} charts · Extracted to canvas` : `共 ${n} 张图表 · 已引出到画布`),
      locateChartViewer: en ? 'Locate canvas viewer ↗' : '定位画布查看器 ↗',
      extractChartViewer: en ? 'Extract to canvas viewer' : '引出为画布查看器',
    },
    provenance: {
      aria: en ? 'Sources & tool-read receipts' : '来源与实读回执',
      title: en ? 'Sources & tool-read receipts' : '来源与实读回执',
      inputSnapshot: en ? 'Input snapshot' : '本轮输入快照',
      frozenBeforeSend: en ? 'Frozen before send' : '冻结于发送前',
      toolReceipts: en ? 'Tool-read receipts' : '工具实读回执',
      compactRunning: en
        ? 'Standalone turn · Tool-read receipts appear on completion'
        : '独立提问 · 回合执行中，完成后写入实读回执',
      compactNoRecord: en
        ? 'Standalone turn · No tool reads in this turn'
        : '独立提问 · 本回合未执行工具实读',
      compactEmpty: en
        ? 'No upstream inputs · No tool reads in this turn'
        : '无上游输入 · 本回合未执行工具实读',
      noInputRecorded: en ? 'No input snapshot recorded (legacy or standalone turn)' : '未记录本轮输入快照（历史节点或独立提问）',
      noUpstreamInput: en ? 'No upstream nodes or reference sources attached' : '本轮无上游节点或引用资料输入',
      noToolReadsRunning: en ? 'Turn running; host tool-read receipts will record on completion' : '回合执行中，完成后写入宿主工具实读回执',
      noToolReads: en ? 'No tool reads recorded in this turn' : '本回合未执行工具实读',
      strategyContinue: en ? 'Session carry · continue' : '会话延续 · 续聊',
      strategyFork: en ? 'Session carry · fork' : '会话延续 · 分叉',
      strategyCitation: en ? 'Output citation' : '输出引用',
      strategyStandalone: en ? 'Standalone' : '独立提问',
      strategyLegacy: en ? 'Legacy snapshot' : '历史快照',
      carryParentGroup: en ? 'Carried parent session' : '延续的父会话',
      citedNodesGroup: (n: number) => (en ? `Cited nodes (${n})` : `输出引用节点（${n}）`),
      materialsGroup: (n: number) => (en ? `Reference sources (${n})` : `引用资料（${n}）`),
      excerptsGroup: (n: number) => (en ? `Source excerpts (${n})` : `资料摘录（${n}）`),
      inlineMentionsGroup: (n: number) => (en ? `Inline @path mentions (${n})` : `正文行内 @path（${n}）`),
      locateNode: en ? 'Locate' : '定位节点',
      openInReader: en ? 'Open reader' : '阅读器打开',
      locateInReader: en ? 'Locate in reader' : '阅读器定位',
      locateExcerpt: en ? 'Locate excerpt' : '定位摘录',
      removedFromCanvas: en ? ' (removed from canvas)' : '（已移出画布）',
      unmounted: en ? ' (not mounted)' : '（未挂载）',
      unmountedCanvas: en ? 'Not on canvas' : '未挂载画布',
      fileReadsGroup: (n: number) => (en ? `Files read (${n})` : `实际读取文件（${n}）`),
      commandsGroup: (n: number) => (en ? `Commands & scripts (${n})` : `执行脚本与命令（${n}）`),
      writesGroup: (n: number) => (en ? `Artifacts written (${n})` : `写入工作区产物（${n}）`),
      evidencesGroup: (n: number) => (en ? `Evidence records (${n})` : `结构化证据记录（${n}）`),
      mcpReadsGroup: (n: number) => (en ? `External lookups (non-evidence · ${n})` : `外部查库（非存证 · ${n}）`),
      memoryReadsGroup: (n: number) => (en ? `Desktop Timeline Memory (${n})` : `桌面时间轴记忆（${n}）`),
      screenInkSnapshotsGroup: (n: number) => (en ? `Screen Ink snapshots (${n})` : `屏幕标注快照（${n}）`),
      statusRead: en ? 'Read' : '已实读',
      statusOk: en ? 'OK' : '成功',
      statusWritten: en ? 'Written' : '已写入',
      statusSubmitted: en ? 'Submitted' : '已提交',
      statusLookedUp: en ? 'Queried' : '已查库',
      statusCaptured: en ? 'Captured' : '已捕获',
      statusError: en ? 'Error' : '失败',
      conventionSummary: (v: number) => (en ? `Workspace convention · v${v}` : `工作区约定 · 第 ${v} 版`),
    },
    sourceReader: {
      aria: (name: string) => (en ? `Source Reader: ${name}` : `资料阅读器：${name}`),
      fullscreenAria: (name: string) => (en ? `Source Reader fullscreen: ${name}` : `资料阅读器全屏：${name}`),
      resizerAria: en ? 'Resize Source Reader' : '拖拽调整资料阅读器宽度',
      resizerTitle: en ? 'Drag to resize; double-click to toggle wide/standard' : '左右拖拽调宽，双击快速切换加宽/标准',
      syncing: en ? 'Syncing…' : '同步中…',
      backToFolder: en ? 'Back to folder' : '返回目录',
      detachEntry: en ? 'Detach as source card' : '拆出为独立引用资料卡',
      replaceFile: en ? 'Replace file' : '替换为新版文件',
      replacing: en ? 'Replacing…' : '替换中…',
      openSystemApp: en ? 'Open in default app' : '用系统默认应用打开',
      widen: en ? 'Widen' : '加宽',
      narrow: en ? 'Narrow' : '收窄',
      fullscreen: en ? 'Fullscreen' : '全屏',
      exitFullscreen: en ? 'Exit fullscreen' : '退出全屏',
      fullscreenAriaOpen: en ? 'Fullscreen reading' : '全屏阅读',
      fullscreenAriaExit: en ? 'Exit fullscreen to drawer' : '退出全屏回到抽屉',
      close: en ? 'Close' : '关闭',
      closeAria: en ? 'Close Source Reader' : '关闭资料阅读器',
      relocatePath: en ? 'Relocate path' : '重新定位路径',
      hashPrefix: en ? 'Hash' : '指纹',
      driftBanner: en ? 'Original file changed; highlight location may have shifted' : '原文件已更新，定位可能偏移',
      viewSnapshot: en ? 'View excerpt snapshot' : '回看原摘录快照',
      backToLive: en ? 'Back to live source' : '返回当前原文',
      dismiss: en ? 'Dismiss' : '忽略提示',
      locatedPrefix: en ? 'Located: ' : '已定位回跳：',
      clearHighlight: en ? 'Clear highlight' : '清除定位',
      snapshotTitle: en ? 'Frozen excerpt snapshot' : '原摘录冻结快照',
      snapshotFingerprint: (ver: string) => (en ? `Original hash at capture: ${ver}` : `创建时原件指纹：${ver}`),
      snapshotEmpty: en ? '(No frozen text snapshot)' : '（无冻结文本快照）',
      missingMessage: en
        ? 'The original workspace file was moved, renamed, or deleted.'
        : '工作区原文件已移动、重命名或删除，路径已失效。',
      corruptedFallback: en
        ? 'An error occurred while parsing this reference source; switched to safe fallback view.'
        : '解析该引用资料时发生异常，已安全降级。',
      detachedEntryToast: (title: string) => (
        en ? `Detached standalone reference source card: ${title}` : `已拆出独立引用资料卡：${title}`
      ),
      openSystemAppFailed: en
        ? 'Failed to open file with system default application'
        : '未能用系统默认应用打开文件',
      downloadedPreviewToast: en
        ? 'Local preview copy — triggered file download'
        : '当前为本地预览副本，已触发文件下载',
      openedSystemAppToast: en
        ? 'Opened original file with system default application'
        : '已调用系统默认应用打开原文件',
      readOnlyExcerptError: en
        ? 'Canvas is read-only; cannot create source excerpts'
        : '当前画布为只读模式，无法创建资料摘录',
      createdExcerptToast: (name: string) => (
        en ? `Created source excerpt: ${name}` : `已生成资料摘录：${name}`
      ),
      replacedFileToast: (name: string) => (
        en
          ? `Replaced with updated file: ${name} (existing excerpt snapshots remain unchanged)`
          : `已替换为新版文件：${name}（既有资料摘录快照保持不变）`
      ),
      degradation: {
        aria: (title: string) => (en ? `${title} fallback preview` : `${title} 降级预览`),
        legacyHeading: (fmt: string) => (
          en
            ? `Legacy binary .${fmt} is not supported for inline preview`
            : `旧版二进制 .${fmt} 暂不支持在线预览`
        ),
        headings: {
          missing: en ? 'Original file path is missing' : '原文件路径已失效',
          unreadable: en ? 'Unable to read this reference source' : '暂时无法读取该引用资料',
          truncated: en ? 'Preview truncated at safety limit' : '文件已按安全上限截断预览',
          encrypted: en ? 'File is encrypted and cannot be parsed inline' : '文件已加密，无法在线解析',
          corrupted: en ? 'File is corrupted or malformed' : '文件已损坏或结构异常，无法在线解析',
          'legacy-binary': en ? 'Legacy binary format is not supported inline' : '旧版二进制格式暂不支持在线预览',
          unbound: en ? 'Canvas is not bound to a workspace' : '画布尚未绑定工作区',
          oversized: en ? 'File exceeds inline preview size limit' : '文件体积超出在线预览上限',
          unsupported: en ? 'Format is not supported for inline preview' : '当前格式暂不支持在线预览',
        },
        reasons: {
          missing: en
            ? 'The workspace file may have been moved, renamed, or deleted. Relocate the path or check its location on disk.'
            : '工作区原文件可能已移动、重命名或删除。请重新定位路径，或在外部检查文件位置。',
          unreadable: en
            ? 'Failed to read file contents. Check file permissions or open it with the system default application.'
            : '读取文件内容失败，请检查文件访问权限或使用系统默认应用打开。',
          truncated: en
            ? 'Only the leading portion is shown to protect performance. Open with the system default app to inspect the full file.'
            : '为保护画布与浏览器性能，仅展示前段内容，完整内容可使用系统默认应用打开。',
          encrypted: en
            ? 'This file requires a password or contains an encrypted stream that cannot be parsed locally. Open with the system default app.'
            : '该文件需要密码或包含受保护的加密流，无法在本地直接解析，请使用系统默认应用打开。',
          corrupted: en
            ? 'The parser could not recognize this file structure. It may be damaged or have a mismatched extension.'
            : '解析器未能识别该文件结构，可能已损坏或扩展名与实际格式不符，可使用系统默认应用打开核对。',
          'legacy-binary': en
            ? 'Legacy binary Office files (.xls / .doc / .ppt) have no built-in converter. Open in the default app or save as a modern format.'
            : '旧版二进制 Office 文件（.xls / .doc / .ppt）不内置转换器，请使用系统默认应用查看，或另存为新版格式。',
          unbound: en
            ? 'Bind a local workspace to this canvas first to read the original workspace file.'
            : '请先为当前画布绑定本地工作区，绑定后即可直接读取工作区原件。',
          oversized: en
            ? 'This file is too large for inline preview. Open it directly with the system default application.'
            : '该文件过大，建议直接使用系统默认应用打开查看。',
          unsupported: en
            ? 'Metadata and @path reference are preserved. Open with the system default application to view full contents.'
            : '已保留文件元信息与 @path 引用；查看完整内容请使用系统默认应用打开。',
        },
        reasonsWithoutSystemApp: {
          bindWorkspace: en
            ? 'This file references a workspace path. Bind a local workspace first to preview it or open it in the default app.'
            : '该资料指向工作区路径；请先绑定本地工作区，绑定后即可预览或用系统默认应用打开。',
          unboundReadOnly: en
            ? 'This canvas is not bound to a local workspace and cannot load workspace files in the current view.'
            : '画布尚未绑定本地工作区，当前视图下无法直接读取工作区原件。',
          missingRelocate: en
            ? 'The workspace file may have been moved, renamed, or deleted. Relocate the path below to restore access.'
            : '工作区原文件可能已移动、重命名或删除，可点击下方按钮重新定位路径。',
          retrieveCopy: en
            ? 'Inline preview is unavailable for this file. A local copy is preserved and can be downloaded below.'
            : '当前文件暂不支持在线预览；已保留本地副本，可点击下方按钮下载取回原文件。',
          byCode: {
            missing: en
              ? 'The workspace file may have been moved, renamed, or deleted, and cannot be relocated in the current view.'
              : '工作区原文件可能已移动、重命名或删除，当前视图下无法重新定位路径。',
            unreadable: en
              ? 'Unable to read this file in the current view.'
              : '当前视图暂时无法读取该文件内容。',
            truncated: en
              ? 'Only the leading portion is shown to protect performance.'
              : '为保护画布与浏览器性能，当前仅展示前段内容。',
            encrypted: en
              ? 'This file requires a password or contains an encrypted stream that cannot be parsed locally.'
              : '该文件需要密码或包含受保护的加密流，无法在本地直接解析。',
            corrupted: en
              ? 'The parser could not recognize this file structure. It may be damaged or have a mismatched extension.'
              : '解析器未能识别该文件结构，可能已损坏或扩展名与实际格式不符。',
            'legacy-binary': en
              ? 'Legacy binary Office files (.xls / .doc / .ppt) have no built-in inline converter.'
              : '旧版二进制 Office 文件（.xls / .doc / .ppt）暂不支持内置在线预览。',
            unbound: en
              ? 'This canvas is not bound to a local workspace and cannot load workspace files in the current view.'
              : '画布尚未绑定本地工作区，当前视图下无法直接读取工作区原件。',
            oversized: en
              ? 'This file exceeds the inline preview size limit and cannot be rendered in the current view.'
              : '文件体积超出在线预览上限，当前视图暂无法直接展示。',
            unsupported: en
              ? 'Metadata and @path reference are preserved. Inline preview is not supported for this format in the current view.'
              : '已保留文件元信息与 @path 引用；当前格式暂不支持在此视图在线预览。',
          },
        },
        openSystemApp: en ? 'Open in default app' : '用系统默认应用打开',
        opening: en ? 'Opening…' : '正在打开…',
        openSystemAppFailed: en ? 'Failed to open with system default app' : '打开系统默认应用失败',
        bindWorkspace: en ? 'Bind workspace' : '绑定工作区',
        bindWorkspaceReason: en
          ? 'Bind a local workspace to read or open workspace-referenced materials.'
          : '绑定本地工作区后，即可读取或打开工作区引用的资料文件。',
        relocatePath: en ? 'Relocate path' : '重新定位路径',
        retryRead: en ? 'Retry' : '重试读取',
      },
    },
    ungrouped: {
      barAria: en ? 'Ungrouped canvas workspace assignment' : '未分组画布工作区归属',
      badge: en ? 'Ungrouped · Read-only' : '未分组 · 只读',
      description: en
        ? 'This canvas has no owning workspace (or its workspace registration was removed) and is in safe read-only mode. Assign a workspace to restore editing, projection sync, and reference probing.'
        : '此画布尚未归属工作区（或原工作区已移除登记），当前为安全只读模式。选择工作区即可一键恢复编辑、投影同步与引用路径探活。',
      assignAria: en ? 'Assign canvas to a workspace' : '一键归属到工作区',
      assignButton: (title: string) => (en ? `Assign to ${title}` : `归属到 ${title}`),
      addWorkspace: en ? '+ Add workspace' : '+ 添加工作区',
      addWorkspaceReason: en
        ? 'Add a local folder as a workspace to restore editing for this canvas.'
        : '添加一个本地工作区目录以恢复当前画布的编辑与引用探活。',
      noWorkspacesHint: en
        ? 'No registered workspaces yet. Add a local workspace to restore editing.'
        : '当前暂无已登记工作区，请先添加本地工作区以恢复编辑。',
      assignedNotice: (title: string) => (
        en
          ? `Assigned canvas to workspace "${title}". Editing restored.`
          : `已将画布归属到工作区「${title}」，已恢复编辑。`
      ),
      assignFailed: en ? 'Failed to assign canvas to workspace.' : '归属画布到工作区失败。',
    },
  };
}
