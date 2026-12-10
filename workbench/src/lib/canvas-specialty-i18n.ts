/**
 * Bilingual (`zh` / `en`) localization dictionary and helpers for low-frequency
 * academic specialty surfaces and work-item deep workflow panels in Phytory Canvas Mode
 * (Spec #218 / ADR-0027 / Ticket #223).
 *
 * Companion module to `canvas-i18n.ts`.
 * All Chinese wording stays strictly aligned with `GLOSSARY.md` canonical terminology
 * with zero regressions on existing `zh` contracts.
 */
import type { WorkbenchLocale } from './settings.ts';
import { pickLocale } from './canvas-i18n.ts';
import type {
  CitationAuditStatus,
  PaperReviewPayload,
  ReviewDecisionState,
  ReviewDimension,
} from './academic/contracts.ts';
import {
  ABSTRACT_ONLY_RISK_TAG,
  RETRACTED_RISK_TAG,
  UNVERIFIED_RISK_TAG,
} from './academic/contracts.ts';
import {
  REVIEW_DIMENSION_META,
  type RevisionInvarianceResult,
} from './academic/revision-invariance.ts';
import type {
  TriageCategory,
  TriageExitTarget,
  TriageWontfixReason,
} from '../../../packages/workbench-protocols/src/phytory-triage-contract.mjs';
import type { TriageState } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type {
  DiagnosticPhaseNumber,
  DiagnosticProbeVerdict,
  DiagnosticReproKind,
} from '../../../packages/workbench-protocols/src/phytory-diagnostics-contract.mjs';
import type { PromotionTargetKind } from './phytory-writeback.ts';
import type { DecisionTicketType } from '../../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs';
import type { SlicePattern } from '../../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs';
import type { ConflictResolutionAction } from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import type { RetroSeverity, RetroTargetKind } from '../../../packages/workbench-protocols/src/phytory-retro-contract.mjs';

const CITATION_STATUS_LABELS: Record<CitationAuditStatus, { zh: string; en: string }> = {
  verified_fulltext: { zh: '已核实', en: 'Verified' },
  abstract_only: { zh: '仅摘要', en: 'Abstract only' },
  retracted: { zh: '撤稿告警', en: 'Retracted' },
  unverified: { zh: '未核验', en: 'Unverified' },
};

export function localizeCitationAuditStatus(
  status: CitationAuditStatus,
  locale: WorkbenchLocale = 'zh',
): string {
  const entry = CITATION_STATUS_LABELS[status];
  if (!entry) return status;
  return locale === 'en' ? entry.en : entry.zh;
}

const REVIEW_DIMENSION_EN: Record<
  ReviewDimension,
  { label: string; shortLabel: string; description: string }
> = {
  evidence_boundary: {
    label: 'Evidence & Claim Boundaries',
    shortLabel: 'Evidence',
    description: 'Check alignment between scientific claims, upstream EvidenceRecords / audit boundaries, and citation grades',
  },
  methods_stats: {
    label: 'Methods & Statistical Reproducibility',
    shortLabel: 'Methods',
    description: 'Check sample sizes, statistical tests, multiple-testing corrections, effect sizes, and reproducibility details',
  },
  narrative_structure: {
    label: 'Narrative Structure & Logic',
    shortLabel: 'Structure',
    description: 'Check logical flow from problem -> gap -> methods -> results -> discussion/limitations',
  },
  prose_humanizer: {
    label: 'Academic Prose & De-AI Polish',
    shortLabel: 'Prose',
    description: 'Check AI phrasing, em-dash overuse, and wordy clauses while preserving rigorous academic hedging',
  },
};

export function localizeReviewDimension(
  dimension: ReviewDimension,
  locale: WorkbenchLocale = 'zh',
): { label: string; shortLabel: string; description: string } {
  if (locale === 'en') {
    return REVIEW_DIMENSION_EN[dimension] ?? REVIEW_DIMENSION_META[dimension];
  }
  return REVIEW_DIMENSION_META[dimension];
}

export function localizeReviewScope(
  scope: PaperReviewPayload['review_scope'],
  locale: WorkbenchLocale = 'zh',
): string {
  if (scope === 'four_dimension') {
    return pickLocale(locale, '四维全量审稿', 'Full 4-dimension review');
  }
  const dim = localizeReviewDimension(scope, locale);
  return locale === 'en' ? `Focused review · ${dim.label}` : `单视角深审 · ${dim.label}`;
}

export function formatAuthorsBriefLocalized(
  authors: readonly string[],
  locale: WorkbenchLocale = 'zh',
): string {
  if (authors.length === 0) return pickLocale(locale, '未知作者', 'Unknown authors');
  if (authors.length <= 2) return authors.join(', ');
  return locale === 'en'
    ? `${authors[0]} et al. (${authors.length} authors)`
    : `${authors[0]} 等 (${authors.length} 位作者)`;
}

export function formatRevisionInvarianceSummary(
  result: RevisionInvarianceResult,
  locale: WorkbenchLocale = 'zh',
): string {
  if (locale !== 'en') return result.summary;
  if (result.ok) {
    return 'Fact-invariance check passed: numbers, DOIs, and audit fields are unchanged.';
  }
  const parts: string[] = [];
  if (result.changedNumbers.length > 0) {
    parts.push(`${result.changedNumbers.length} numeric/stat change(s)`);
  }
  if (result.changedDois.length > 0) {
    parts.push(`${result.changedDois.length} DOI change(s)`);
  }
  if (result.changedAuditFields.length > 0) {
    parts.push(`${result.changedAuditFields.length} audit field change(s)`);
  }
  return `Fact drift detected (${parts.join(', ')}); manual verification required.`;
}

export function getAcademicSpecialtyCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  return {
    invalid: {
      defaultTitle: en
        ? 'Academic structured card validation failed (Fail-Closed)'
        : '学术结构化卡片校验失败（Fail-Closed）',
      subtitle: en
        ? 'Payload failed Zod contract validation; rendering blocked to prevent silent misinterpretation'
        : '载荷未通过 Zod 契约校验，已阻止渲染以避免静默误导',
      rawPayloadSummary: en ? 'Inspect raw payload diagnostics' : '查看原始载荷诊断信息',
      literatureTitle: (topic?: string) => (
        en
          ? (topic ? `Literature audit card validation failed: ${topic}` : 'Literature audit card validation failed')
          : (topic ? `文献核验卡校验失败：${topic}` : '文献核验卡校验失败')
      ),
      reviewTitle: (draftPath?: string) => (
        en
          ? (draftPath ? `Peer-review card validation failed: ${draftPath}` : 'Peer-review card validation failed')
          : (draftPath ? `审稿清单卡校验失败：${draftPath}` : '审稿清单卡校验失败')
      ),
      literatureSurfaceError: en
        ? 'Failed to initialize academic card surface'
        : '学术卡片视图初始化失败',
      reviewSurfaceError: en
        ? 'Failed to initialize peer-review card surface'
        : '审稿清单卡片视图初始化失败',
    },
    literature: {
      boundaryBanner: en
        ? 'External literature · Not a frozen evidence ledger record'
        : '外部文献 · 非冻结证据库记录',
      expandFullscreen: en ? 'Expand' : '放大',
      sourceGapPrefix: en
        ? 'Retrieval gaps (not filled from model memory): '
        : '检索缺口（未用模型记忆补全）：',
      sourceGapItem: (source: string, reason: string) => (en ? `${source} (${reason})` : `${source}（${reason}）`),
      sourceGapSep: en ? '; ' : '；',
      unknownYear: en ? 'Year unknown' : '年份未知',
      moreItemsHint: (total: number) => (
        en
          ? `${total} literature records total (open drawer to view all and select)`
          : `共 ${total} 条文献记录（展开抽屉查看全部与勾选）`
      ),
      openDrawerBtn: en ? 'Open literature audit drawer' : '展开文献核验抽屉',
      createChildCompact: (count: number, blockedForDraft: boolean) => (
        en
          ? (blockedForDraft ? `Verify ${count} selected in child node` : `Branch with ${count} selected`)
          : (blockedForDraft ? `带已选 ${count} 篇建补核验节点` : `带已选 ${count} 篇向右建节点`)
      ),
      createChildDrawer: (count: number, blockedForDraft: boolean) => (
        en
          ? (blockedForDraft ? `Create verification branch with ${count} selected` : `Create branch node with ${count} selected`)
          : (blockedForDraft ? `带已选 ${count} 篇向右建补核验节点` : `带已选 ${count} 篇向右建节点`)
      ),
      notifyCreated: (count: number, blockedForDraft: boolean) => (
        en
          ? (blockedForDraft
            ? `Created /lit-review verification branch with ${count} selected reference(s)`
            : `Created draft branch with ${count} selected reference(s)`)
          : (blockedForDraft
            ? `已带 ${count} 篇文献向右创建补核验节点（/lit-review）`
            : `已带已选 ${count} 篇文献向右创建草稿节点`)
      ),
      prismaAria: en ? 'PRISMA screening funnel' : 'PRISMA 筛选漏斗',
      prismaIdentified: en ? 'Identified' : '识别',
      prismaDeduplicated: en ? 'Deduplicated' : '去重',
      prismaScreened: en ? 'Screened' : '初筛',
      prismaIncluded: en ? 'Included' : '纳入',
      sourcesQueriedLabel: en ? 'Sources queried:' : '检索来源：',
      filterStatusAria: en ? 'Filter by audit status' : '按核验状态筛选',
      filterAll: (count: number) => (en ? `All (${count})` : `全部 (${count})`),
      filterSourceAria: en ? 'Filter by source database' : '按来源库筛选',
      filterAllSources: en ? 'All sources' : '全部来源',
      filterQueryAria: en ? 'Filter by keyword or year' : '按关键词或年份筛选',
      filterQueryPlaceholder: en ? 'Keyword / DOI / year…' : '关键词 / DOI / 年份…',
      emptyFiltered: en ? 'No literature items match the current filters.' : '当前筛选条件下无匹配文献条目。',
      abstractOnlyRiskTitle: en
        ? '[ABSTRACT_ONLY — Topic overview only; do not cite specific experimental numbers or method details]'
        : ABSTRACT_ONLY_RISK_TAG,
      retractedRiskTitle: en
        ? '[RETRACTED — Do not cite as supporting evidence]'
        : RETRACTED_RISK_TAG,
      unverifiedRiskTitle: en
        ? '[UNVERIFIED — Verification follow-up only; blocked from drafting]'
        : UNVERIFIED_RISK_TAG,
      localFulltextPrefix: en ? 'Local full text: ' : '本地全文：',
      retractionNotePrefix: en ? 'Retraction notice: ' : '撤稿说明：',
      unverifiedNotice: en
        ? 'Unverified items may only spawn verification follow-ups and cannot feed directly into /paper-draft'
        : '未核验条目仅可派生补核验分支，禁止直通 /paper-draft',
      retractedConfirmAria: en ? 'Boundary confirmation for retracted paper' : '撤稿文献边界确认',
      retractedConfirmLead: en ? 'Boundary Confirmation: ' : '边界确认：',
      retractedConfirmBeforeTag: en
        ? 'This paper is marked as retracted or under major erratum. Selecting it injects the mandatory tag '
        : '该文献已标记为撤稿/重大勘误。继续勾选将强制注入硬标签 ',
      retractedConfirmAfterTag: en
        ? ' and is restricted to retraction or counter-example discussion.'
        : '，仅限用于讨论撤稿或反面案例。',
      retractedConfirmTagText: en
        ? '[RETRACTED — Do not cite as supporting evidence]'
        : RETRACTED_RISK_TAG,
      retractedConfirmBtn: en ? 'Confirm for retraction discussion only' : '确认仅作撤稿案例勾选',
      cancel: en ? 'Cancel' : '取消',
      draftBlockedBefore: en
        ? 'Selection includes unverified references ('
        : '已选条目包含未核验文献（',
      draftBlockedMid1: en
        ? '), which are blocked from direct '
        : '），禁止直通 ',
      draftBlockedMid2: en
        ? '; the branch will route to '
        : '；下游节点将自动路由至 ',
      draftBlockedAfter: en ? ' for verification.' : ' 补核验分支。',
      downstreamTargetLabel: en ? 'Target workflow' : '下游目标',
      targetGeneral: en ? 'General reading & synthesis' : '通用精读与综合',
      targetPaperDraft: en ? '/paper-draft (manuscript draft)' : '/paper-draft（论文起草）',
      targetLitReview: en ? '/lit-review (verification branch)' : '/lit-review（补核验分支）',
      provenanceScript: en ? 'Script: ' : '脚本：',
      provenanceFetchedAt: (ts: string) => (en ? `Fetched: ${ts}` : `采集时间：${ts}`),
    },
    review: {
      readOnlyBanner: en ? 'Read-only review · Draft untouched' : '只读审稿 · 未改原稿',
      auditSourcePrefix: en ? 'Audit source: ' : '审计源：',
      expandFullscreen: en ? 'Expand' : '放大',
      claimBoundaryLabel: en ? 'Claim boundary alerts' : '主张边界告警',
      boundaryShortTag: en ? 'Boundary' : '边界',
      moreItemsHint: (total: number) => (
        en
          ? `${total} review items total (open drawer to decide item by item)`
          : `共 ${total} 条审稿意见（展开抽屉逐条决策）`
      ),
      openDrawerBtn: en ? 'Open peer-review drawer' : '展开审稿清单抽屉',
      quickForkBtn: en ? 'Fork by perspective' : '按视角分叉深审',
      compactForkLabel: en ? 'Choose perspective fork (sessions.fork):' : '选择单视角分叉（sessions.fork）：',
      drawerForkAria: en ? 'Fork deep review by perspective' : '按视角分叉深审',
      drawerForkLabel: en
        ? 'Fork deep review by perspective (independent sessions.fork branch):'
        : '按视角分叉深审（原生 sessions.fork 独立分支）：',
      filterDimensionAria: en ? 'Filter by review dimension' : '按审稿维度筛选',
      filterAllDimensions: (count: number) => (en ? `All dimensions (${count})` : `全部维度 (${count})`),
      filterSeverityAria: en ? 'Filter by severity' : '按严重度筛选',
      filterAllSeverities: en ? 'All severities' : '全部严重度',
      emptyFiltered: en ? 'No review items match the current filters.' : '当前筛选条件下无匹配审稿条目。',
      suggestionPrefix: en ? 'Suggestion: ' : '建议：',
      decisionGroupAria: (itemId: string) => (en ? `Decision for item ${itemId}` : `条目 ${itemId} 决策`),
      decisions: {
        accept: en ? 'Accept' : '采纳',
        partial: en ? 'Partial' : '部分采纳',
        reject: en ? 'Reject' : '驳回',
      } as Record<Exclude<ReviewDecisionState, 'pending'>, string>,
      partialNotePlaceholder: en
        ? 'Add partial-acceptance note (scope of revision)…'
        : '填写部分采纳批注（修订范围说明）…',
      rejectNotePlaceholder: en
        ? 'Add rejection rationale (recorded in response matrix)…'
        : '填写驳回理由（将写入修改对照表）…',
      decisionSummary: (counts: { total: number; accept: number; partial: number; reject: number }, itemTotal: number) => (
        en
          ? {
              prefix: 'Decided ',
              mid: ` / ${itemTotal} (Accept ${counts.accept} · Partial ${counts.partial} · Reject ${counts.reject})`,
            }
          : {
              prefix: '已决策 ',
              mid: ` / ${itemTotal} 条（采纳 ${counts.accept} · 部分采纳 ${counts.partial} · 驳回 ${counts.reject}）`,
            }
      ),
      creatingRevision: en ? 'Reading draft baseline…' : '正在读取草稿基线…',
      createRevisionBtn: en ? 'Create revision node from decisions' : '按勾选决策向右建修订节点',
      notifyForked: (dimLabel: string) => (
        en
          ? `Created "${dimLabel}" deep-review fork node (sessions.fork)`
          : `已创建「${dimLabel}」视角分叉深审节点（sessions.fork）`
      ),
      notifyRevisionCreated: (count: number) => (
        en
          ? `Created revision node from ${count} review decision(s)`
          : `已按 ${count} 条勾选决策向右创建修订节点`
      ),
    },
    invariance: {
      okBadge: en ? 'Fact invariance passed' : '事实不变性通过',
      okText: en
        ? 'Numbers, DOIs, and audit fields unchanged across revision'
        : '修订前后数字、DOI 与审计字段无变动',
      ackBadge: en ? 'Diff manually acknowledged' : '差异已人工确认',
      diffBadge: en ? 'Fact drift alert' : '事实差异告警',
      auditFieldsHeading: en ? 'Audit field changes:' : '审计字段变动：',
      valueNone: en ? '(none)' : '（无）',
      valueRemoved: en ? '(removed)' : '（已删）',
      doiHeading: en ? 'DOI changes:' : 'DOI 变动：',
      numbersHeading: en ? 'Numeric / statistical changes:' : '数字 / 统计值变动：',
      moreCount: (n: number) => (en ? `+${n} more` : `+${n} 项`),
      ackBtn: en ? 'Acknowledge verified diff' : '已人工核对确认差异',
      ackNotify: en ? 'Recorded manual diff acknowledgement' : '已记录人工核对确认差异',
    },
    draftFork: {
      aria: en ? 'Fork deep review of paper draft by perspective' : '按视角分叉深审论文草稿',
      label: (draftPath: string) => (
        en
          ? `Fork review by perspective (sessions.fork · @${draftPath}):`
          : `按视角分叉深审（sessions.fork · @${draftPath}）：`
      ),
    },
    artifacts: {
      notifyLocated: (path: string) => (en ? `Located source card @${path}` : `已定位画布资料卡 @${path}`),
      notifyMounted: (path: string) => (en ? `Mounted as source card @${path}` : `已挂为画布资料卡 @${path}`),
      mounting: en ? 'Mounting…' : '挂载中…',
      mountedLocate: en ? 'Mounted · Locate' : '已挂载 · 定位',
      mountBtn: en ? 'Mount as source card' : '挂为画布资料卡',
    },
  };
}


export function getTriageAndPromotionCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const categoryOptions: ReadonlyArray<{ value: '' | TriageCategory; label: string }> = [
    { value: '', label: en ? 'Auto-classify via /triage after intake' : '入池后由 /triage 自动判定分类' },
    { value: 'bug', label: en ? 'Bug / failure (bug)' : '故障异常（bug）' },
    { value: 'enhancement', label: en ? 'Enhancement (enhancement)' : '功能增强（enhancement）' },
    { value: 'research-lead', label: en ? 'Research lead (research-lead)' : '科研线索（research-lead）' },
  ];
  const categoryLabels: Record<TriageCategory, string> = {
    bug: en ? 'Bug · bug' : '故障异常 · bug',
    enhancement: en ? 'Enhancement · enhancement' : '功能增强 · enhancement',
    'research-lead': en ? 'Research lead · research-lead' : '科研线索 · research-lead',
  };
  const triageStateLabels: Record<TriageState, string> = {
    'needs-triage': en ? 'Needs triage (needs-triage)' : '待接诊（needs-triage）',
    'needs-info': en ? 'Needs info (needs-info)' : '待补充信息（needs-info）',
    'ready-for-agent': en ? 'Ready for agent (ready-for-agent)' : '待代理执行（ready-for-agent）',
    'ready-for-human': en ? 'Ready for human (ready-for-human)' : '待人工处理（ready-for-human）',
    wontfix: en ? 'Won\'t fix (wontfix)' : '不纳入（wontfix）',
  };
  const wontfixReasonLabels: Record<TriageWontfixReason, string> = {
    'out-of-scope': en ? 'Out of scope · declined' : '超出范围 · 拒绝纳入',
    'already-implemented': en
      ? 'Already implemented / covered (skips Out-of-Scope Memory)'
      : '已实现 / 已有覆盖（不写排除记忆）',
    duplicate: en ? 'Duplicate item' : '重复条目',
    'cannot-reproduce': en ? 'Cannot reproduce' : '无法复现',
  };
  const exitLabels: Record<TriageExitTarget, string> = {
    implement: en ? 'Routed to /implement' : '已直达 /implement',
    'diagnosing-bugs': en ? 'Converted to Diagnostic Loop' : '已转为故障诊断环',
    wayfinder: en ? 'Promoted to Wayfinder Map' : '已升格为探索地图',
    'grill-with-docs': en ? 'Routed to /grill-with-docs' : '已转入 /grill-with-docs',
  };
  const promotionTargets: ReadonlyArray<{ kind: PromotionTargetKind; label: string; desc: string }> = [
    {
      kind: 'triage',
      label: en ? 'Triage item' : '接诊单',
      desc: en
        ? 'Persists to .phytory/work/triage/ inside the 5-state triage inbox.'
        : '落盘到 .phytory/work/triage/，进入五态分诊收件区。',
    },
    {
      kind: 'decision',
      label: en ? 'Decision ticket' : '决策票',
      desc: en
        ? 'Persists under the chosen Wayfinder Map\'s issues/ as an independent sub-question.'
        : '落盘到指定探索地图的 issues/，作为独立子问题推进。',
    },
    {
      kind: 'fog',
      label: en ? 'Fog item' : '迷雾条目',
      desc: en
        ? 'Appends to the chosen Wayfinder Map\'s fog list to graduate into a Decision Ticket later.'
        : '追加到指定探索地图的迷雾区列表，待后续破雾再毕业为决策票。',
    },
    {
      kind: 'context-pointer',
      label: en ? 'Context pointer' : '上下文指针',
      desc: en
        ? 'Saves to .phytory/artifacts/handoffs/ and pins beside the canvas without entering the blocking dependency graph.'
        : '落盘到 .phytory/artifacts/handoffs/ 并钉在画布旁，不进入阻塞依赖图。',
    },
  ];

  return {
    create: {
      title: en ? 'New triage item' : '新建接诊单',
      noteBeforeCode: en
        ? 'New items persist sequentially to '
        : '新条目会按顺序号落盘到 ',
      noteAfterCode: en
        ? ' and project into the canvas triage frame, strictly bounded to the 5 triage states.'
        : ' 并投影进画布接诊轻量区域框，状态严格限定在五态分诊角色内。',
      errEmptyTitle: en ? 'Please enter a triage title first' : '请先填写接诊单标题',
      errNoWorkspace: en
        ? 'Bind a local workspace and initialize .phytory/ first'
        : '请先绑定本地工作区并初始化 .phytory/ 目录',
      titleLabel: en ? 'Lead title' : '线索标题',
      titlePlaceholder: en
        ? 'e.g. Reviewer requested batch correction control, or CSV import failed'
        : '例如：审稿意见要求补充批次校正对照，或导入 CSV 报错',
      bodyLabel: en ? 'Background / reproduction clues' : '原始背景 / 复现线索',
      bodyPlaceholder: en
        ? 'Record source, observed error, collaborator quote, or file paths to check'
        : '记录来源、报错现象、合作者原话或待核对的文件路径',
      categoryLabel: en ? 'Initial dual-domain category (optional)' : '初始双栖分类（可选）',
      categoryOptions,
      cancel: en ? 'Cancel' : '取消',
      creating: en ? 'Creating…' : '创建中…',
      createInteractive: en ? 'Create & run /triage' : '新建并运行 /triage',
      createManual: en ? 'Create triage item' : '手动新建接诊单',
      notifyInteractive: (id: string) => (
        en
          ? `Created triage item ${id} and started /triage`
          : `已创建接诊单 ${id} 并拉起 /triage 交互分诊`
      ),
      notifyManual: (id: string, path: string) => (
        en
          ? `Created triage item ${id} (saved to ${path})`
          : `已新建接诊单 ${id}（落盘 ${path}）`
      ),
    },
    panel: {
      categoryLabels,
      triageStateLabels,
      wontfixReasonLabels,
      exitLabels,
      briefPresent: en ? 'Brief ready' : '已含 Brief',
      briefMissing: en ? 'Missing Brief' : '待补 Brief',
      closedPrefix: en ? 'Closed · ' : '已结案 · ',
      oosPrefix: en ? 'Out-of-scope memory: ' : '排除记忆：',
      existingRefPrefix: en ? 'Existing implementation: ' : '现存实现：',
      fillBriefBtn: en ? 'Complete Brief' : '补全 Brief',
      dismissBriefHintBtn: en ? 'Not now' : '暂不补全',
      triageNotesHeading: en ? 'Triage Notes (needs info)' : 'Triage Notes（待补充信息）',
      confirmedFactsLabel: en ? 'Confirmed facts:' : '已确认事实：',
      openQuestionsLabel: en ? 'Open questions:' : '待补充问题：',
      noQuestionsHint: en
        ? 'No open questions recorded yet; add them in the /triage workflow below.'
        : '暂未记录待补充问题，可在下方 /triage 流程补录。',
      toggleWorkflowOpen: en ? 'Hide /triage 5-step panel' : '收起 /triage 五步面板',
      toggleWorkflowClosed: en ? '/triage dedup & classify' : '/triage 查重与分诊',
      deriveQuestionnaireBtn: en ? 'Draft Discovery Questionnaire' : '起草发现问卷提示词',
      exitImplementBusy: en ? 'Routing…' : '流转中…',
      exitImplement: en ? 'Direct to /implement' : '直达 /implement',
      exitDiagBusy: en ? 'Converting…' : '转换中…',
      exitDiag: en ? 'Convert to Diagnostic Loop' : '转为故障诊断环',
      exitWayfinderBusy: en ? 'Promoting…' : '升格中…',
      exitWayfinder: en ? 'Promote to Wayfinder Map' : '升格为探索地图',
      exitGrillBusy: en ? 'Routing…' : '转入中…',
      exitGrill: en ? 'Route to /grill-with-docs' : '转入 /grill-with-docs',
      step1Title: en ? 'Step 1 · Gather context & 4-source dedup' : '第 1 步 · 收集上下文与四源查重',
      rerunDedupBusy: en ? 'Checking…' : '查重中…',
      rerunDedupBtn: en ? 'Re-run dedup' : '重新查重',
      dedupOosTitle: (n: number) => (en ? `Out-of-Scope Memory (${n})` : `排除记忆（${n}）`),
      dedupOosEmpty: en ? 'No hits in .phytory/out-of-scope/' : '未命中 .phytory/out-of-scope/',
      dedupOosDecisionsTitle: (n: number) => (en ? `out_of_scope Decision Tickets (${n})` : `out_of_scope 决策票（${n}）`),
      dedupOosDecisionsEmpty: en ? 'No rejected decision tickets matched' : '未命中已拒决策票',
      dedupWorkItemsTitle: (n: number) => (en ? `Active work items (${n})` : `活跃工作项（${n}）`),
      dedupWorkItemsEmpty: en ? 'No similar work items matched' : '未命中相近工作项',
      dedupCodebaseTitle: (n: number) => (en ? `Existing code & analysis artifacts (${n})` : `现存代码与分析产物（${n}）`),
      dedupCodebaseEmpty: en ? 'No existing implementation files matched' : '未命中现存实现文件',
      dedupSearching: en ? 'Searching all four sources…' : '正在检索四类来源…',
      dedupIdle: en ? 'Click "Re-run dedup" to inspect context.' : '点击「重新查重」检索上下文。',
      step2Title: en ? 'Step 2 · Dual-domain category & 5-state recommendation' : '第 2 步 · 双栖三分类与分诊推荐',
      categoryFieldLabel: en ? 'Dual-domain category' : '双栖分类',
      stateFieldLabel: en ? 'Target triage state' : '目标五态分诊状态',
      step3Title: en ? 'Step 3 · Reproduction & fact verification' : '第 3 步 · 复现与事实核验',
      verifyStatusLabel: en ? 'Verification status' : '核验状态',
      verifyVerified: en ? 'Reproduced / verified' : '已复现 / 已核验',
      verifyNeedsRepro: en ? 'Needs reproduction clues' : '待补充复现线索',
      verifyNotReproduced: en ? 'Not reproduced yet' : '暂未复现',
      verifyNotNeeded: en ? 'Not needed' : '无需复现',
      verifySummaryLabel: en ? 'Verification summary' : '核验摘要',
      verifySummaryPlaceholder: en
        ? 'Command, file, or data metric verification outcome'
        : '命令、文件或数据口径核验结果',
      step4Title: en
        ? 'Step 4 · Optional inline grilling & domain-modeling'
        : '第 4 步 · 按需原地展开 grilling 与 domain-modeling',
      inlineGrillBtn: en ? 'Start inline grilling' : '拉起原地拷问',
      step4Hint: en
        ? 'Proceed directly to Step 5 if scope is clear; launch grilling when terminology or hard constraints need alignment.'
        : '范围清晰时可直接进入第 5 步落盘；涉及术语变更或硬约束时可拉起拷问并同步回写文档。',
      step5Title: en ? 'Step 5 · Persist state & structured Brief' : '第 5 步 · 落盘状态与结构化 Brief',
      wontfixReasonLabel: en ? 'Closure reason' : '关闭原因',
      conceptSlugLabel: en ? 'Rejected concept slug' : '被拒概念标识（slug）',
      conceptTitleLabel: en ? 'Concept title' : '概念名称',
      oosWriteNoteBefore: en ? 'Will create or append to ' : '将按概念写入或追加 ',
      oosWriteNoteAfter: en
        ? ' while preserving prior request pointers.'
        : '，并保留历史 Prior requests。',
      existingRefLabel: en ? 'Existing implementation path' : '现存实现位置',
      existingRefPlaceholder: en
        ? 'e.g. pipeline/stat_charts.py or existing work-item path'
        : '例如 pipeline/stat_charts.py 或现存工作项路径',
      noOosPolicyNote: en
        ? 'This closure will not write to Out-of-Scope Memory (.phytory/out-of-scope/); only the rationale and existing location are recorded.'
        : '此次关闭不会写入排除记忆（.phytory/out-of-scope/），仅在结案说明中记录依据与现存位置。',
      rationaleLabel: en ? 'Closure rationale' : '关闭理由',
      rationalePlaceholder: en
        ? 'Explain why this is declined or where it is already covered'
        : '说明不纳入的实质原因，或现存已覆盖位置',
      factsInputLabel: en
        ? 'Confirmed facts (one per line, saved to Triage Notes)'
        : '已确认事实（每行一条，将写入 Triage Notes）',
      factsPlaceholder: en
        ? 'e.g. Input table resides at data/cohort.csv'
        : '例如：输入数据表位于 data/cohort.csv',
      questionsInputLabel: en
        ? 'Open questions (one per line, used for Discovery Questionnaire)'
        : '待补充问题（每行一条，可供一键派生发现问卷）',
      questionsPlaceholder: en
        ? 'e.g. Should the missing-value cutoff be 5% or 10%?'
        : '例如：样本缺失阈值应设为 5% 还是 10%？',
      briefBgLabel: en ? 'Structured Brief · Background & scope' : '结构化 Brief · 背景与范围',
      briefBgPlaceholder: en
        ? 'Concise summary of context, impact, and acceptance boundary'
        : '一句话讲清背景、影响面与验收边界',
      briefNextLabel: en ? 'Structured Brief · Recommended next step' : '结构化 Brief · 建议下一步',
      briefNextPlaceholder: en
        ? 'e.g. Route to /implement, or promote to Wayfinder Map'
        : '例如：交给 /implement 修复，或升格为探索地图',
      saving: en ? 'Saving…' : '落盘中…',
      saveDecisionBtn: en ? 'Save triage decision' : '落盘分诊结论',
      cancel: en ? 'Cancel' : '取消',
      notifyOosWritten: (id: string, path: string) => (
        en ? `Closed ${id} and updated Out-of-Scope Memory: ${path}` : `已关闭 ${id} 并写入排除记忆：${path}`
      ),
      notifyAlreadyImpl: (id: string) => (
        en
          ? `Closed ${id} as already implemented (Out-of-Scope Memory untouched)`
          : `已按「已实现/已有覆盖」关闭 ${id}（未写入排除记忆）`
      ),
      notifyNotesSaved: (id: string) => (
        en ? `Appended structured Triage Notes to ${id}` : `已为 ${id} 追加结构化 Triage Notes`
      ),
      notifyFinalized: (id: string) => (
        en ? `Saved triage decision and structured Brief for ${id}` : `已落盘 ${id} 的分诊结论与结构化 Brief`
      ),
      notifyQuestionnaireDraft: en
        ? 'Created Discovery Questionnaire prompt draft; add recipients and target path before sending'
        : '已创建发现问卷提示词草稿，可补充收件人与保存位置后发送',
      notifyConvertedDiag: (id: string) => (
        en ? `Converted to Diagnostic Loop ${id} with provenance edge` : `已一键转为故障诊断环 ${id} 并连出溯源引用边`
      ),
      notifyPromotedWayfinder: (title: string) => (
        en
          ? `Promoted to Wayfinder Map "${title}"; original triage closed with provenance edge`
          : `已显式升格为探索地图「${title}」，原接诊单已关闭并保留溯源边`
      ),
      notifyExitDraft: (target: 'implement' | 'grill-with-docs', id: string) => (
        en
          ? (target === 'implement'
            ? `Routed ${id} directly to /implement (no shell Spec) with provenance edge`
            : `Closed triage ${id} and promoted to /grill-with-docs`)
          : (target === 'implement'
            ? `已从 ${id} 直达 /implement（无空壳规格）并连出溯源引用边`
            : `已关闭原接诊单 ${id} 并显式升格进入 /grill-with-docs`)
      ),
    },
    promotion: {
      title: en ? 'Promote thought node' : '显式升格思维节点',
      noteBeforeCode: en
        ? 'The original thought node remains untouched in place; promotion creates a standalone record under local '
        : '原思维节点会完整保留在原地，不修改原有正文；升格后会在本地 ',
      noteAfterCode: en
        ? ' linked by a non-blocking provenance edge. The same node can be promoted multiple times.'
        : ' 生成独立条目，并连出一条非阻塞的溯源引用边。同一思维节点可以重复升格多项工作。',
      targetGroupAria: en ? 'Select promotion target kind' : '选择升格目标类型',
      targets: promotionTargets,
      effortLabel: en ? 'Target Wayfinder Map' : '所属探索地图',
      noEffortsOption: en ? 'No Wayfinder Maps in this workspace yet' : '当前工作区暂无探索地图',
      effortOption: (title: string, slug: string) => (en ? `${title} (${slug})` : `${title}（${slug}）`),
      titleFieldLabel: en ? 'Title' : '标题',
      bodyFieldLabel: en ? 'Body / excerpt' : '正文 / 摘录',
      errEmptyTitle: en ? 'Please enter a title for the promoted item' : '请输入升格后的标题',
      errNoEffort: en
        ? 'No Wayfinder Map exists in this workspace yet; create one first or choose Triage item / Context pointer'
        : '当前工作区还没有探索地图，请先创建探索地图或改选接诊单 / 上下文指针',
      errFailed: en ? 'Promotion failed' : '升格失败',
      cancel: en ? 'Cancel' : '取消',
      submitting: en ? 'Promoting…' : '升格中…',
      submit: en ? 'Confirm promotion' : '确认升格',
    },
  };
}

export function getWorkItemCardCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const kindLabels: Record<string, string> = {
    effort: en ? 'Wayfinder Map' : '探索地图',
    decision: en ? 'Decision ticket' : '决策票',
    triage: en ? 'Triage item' : '接诊单',
    spec: en ? 'Spec' : '规格',
    slice: en ? 'Execution slice' : '执行切片',
    diagnostic: en ? 'Diagnostic loop' : '故障诊断环',
  };
  const artifactCategoryLabels: Record<string, string> = {
    deliveries: en ? 'Delivery brief' : '交付摘要',
    retros: en ? 'Retro proposal' : '复盘提案',
    wizards: en ? 'Human wizard' : '人工向导',
    handoffs: en ? 'Context pointer' : '上下文指针',
    packs: en ? 'Domain artifact' : '领域成品',
  };
  const stateLabels: Record<string, string> = {
    open: en ? 'Open' : '开放',
    resolved: en ? 'Resolved' : '已决',
    out_of_scope: en ? 'Out of scope' : '超出范围',
    'needs-triage': en ? 'Needs triage' : '待接诊',
    'needs-info': en ? 'Needs info' : '待补充信息',
    'ready-for-agent': en ? 'Ready for agent' : '待代理执行',
    'ready-for-human': en ? 'Ready for human' : '待人工处理',
    wontfix: en ? 'Won\'t fix' : '不纳入',
    draft: en ? 'Draft' : '草稿',
    locked: en ? 'Locked' : '已冻结',
    completed: en ? 'Completed' : '已完成',
    superseded: en ? 'Superseded' : '已被取代',
    in_progress: en ? 'In progress' : '执行中',
    verifying: en ? 'Verifying' : '校验中',
    done: en ? 'Done' : '已完成',
    cancelled: en ? 'Cancelled' : '已取消',
  };

  return {
    kindLabels,
    artifactCategoryLabels,
    stateLabels,
    status: {
      retryFuse: en ? '2-round fuse · Needs review' : '2 轮熔断 · 待介入',
      mergeConflict: en ? 'Merge conflict · Action needed' : '合入冲突 · 待处理',
      awaitingUserSkill: en ? 'Awaiting manual skill trigger' : '待人工触发技能',
      brake3: en ? 'Brake 3 · Awaiting sign-off' : '刹车 3 · 待签收',
      diagRedMissing: en ? 'Phase 1 · Red repro required' : '阶段 1 · 待录变红复现',
      needsAttention: en ? 'Needs human review' : '待人工介入',
      recoverable: en ? 'Lease recovered · Ready to resume' : '锁已回收 · 可恢复重跑',
      runningLease: en ? 'Execution lease running' : '执行租约运行中',
      frontier: en ? 'Frontier' : '前沿 Frontier',
      blocked: (n: number) => (en ? `Blocked (${n})` : `阻塞 blocked (${n})`),
      conflict: en ? 'Conflict' : '冲突待决',
    },
    parseError: {
      noWorkspace: en ? 'No bound local workspace; cannot locate file path' : '未绑定本地工作区，无法定位文件路径',
      openedExternal: (rel: string) => (en ? `Requested external editor to open: ${rel}` : `已请求外部编辑器打开：${rel}`),
      openExternalHint: (path: string) => (en ? `Open and fix in an external editor: ${path}` : `请使用外部编辑器打开修复：${path}`),
      overviewTitle: (file: string) => (en ? `Parse error: ${file}` : `解析异常：${file}`),
      overviewSummary: (line: number, msg: string) => (en ? `Line ${line} · ${msg}` : `第 ${line} 行 · ${msg}`),
      overviewStatusLabel: en ? 'Frontmatter parse error' : 'Frontmatter 解析异常',
      badge: en ? 'Parse error · Read-only' : '解析异常 · 只读',
      locationHeading: (line: number, msg: string) => (en ? `Line ${line}: ${msg}` : `第 ${line} 行：${msg}`),
      bodyBefore: en ? 'The disk file was left untouched (' : '原磁盘文件保持未改动（',
      bodyAfter: en
        ? '). Fix the YAML Frontmatter in an external editor and save to restore projection automatically.'
        : '）。请在外部编辑器修复 YAML Frontmatter，保存后画布会自动恢复正常投影。',
      opening: en ? 'Opening…' : '打开中…',
      openBtn: en ? 'Open in external editor' : '在外部编辑器打开',
    },
    card: {
      ariaLabel: (kind: string, id: string, title: string) => (en ? `${kind} ${id}: ${title}` : `${kind} ${id}：${title}`),
      overviewClaimedSuffix: (owner: string) => (en ? ` · Claimed: ${owner}` : ` · 认领：${owner}`),
      expandAria: en ? 'Expand work-item card' : '展开工作项卡片',
      collapseAria: en ? 'Collapse work-item card' : '折叠工作项卡片',
      expandTitle: en ? 'Expand' : '展开',
      collapseTitle: en ? 'Collapse' : '折叠',
      conflictTitle: en ? 'External edit conflict detected; your canvas draft is preserved' : '检测到外部修改冲突，已保留你的画布编辑',
      conflictDescBefore: en ? 'Disk file ' : '磁盘文件 ',
      conflictDescAfter: en
        ? ' changed externally while you were editing. Adopt the latest disk version or overwrite disk with your local edits.'
        : ' 在你编辑期间已被外部改写。请选择采用磁盘最新内容，或用当前画布编辑覆盖磁盘。',
      adoptDisk: en ? 'Adopt disk version' : '采用磁盘最新',
      overwriteLocal: en ? 'Overwrite with local edits' : '保留当前编辑覆盖',
      hideDiff: en ? 'Hide diff' : '收起差异',
      showDiff: en ? 'Show diff' : '查看差异',
      diffDiskTitle: (t: string) => (en ? `- Title (disk): ${t}` : `- 标题（磁盘）：${t}`),
      diffLocalTitle: (t: string) => (en ? `+ Title (local): ${t}` : `+ 标题（本地）：${t}`),
      diffSameBody: en ? 'Body content matches' : '正文内容一致',
      titleDoubleClickHint: en ? 'Double-click to view and edit in the right drawer' : '双击在右侧抽屉查看与编辑',
      stateSelectAria: en ? 'Change work-item state' : '切换工作项状态',
      unclaim: en ? 'Unclaim' : '取消认领',
      claim: en ? 'Claim' : '认领',
      details: en ? 'Details' : '详情',
      diagStageSummary: (recorded: boolean) => (
        en
          ? `Diagnostic stage: ${recorded ? 'Red repro recorded (continue in drawer)' : 'Red repro required'}`
          : `诊断阶段：${recorded ? '已录变红复现（详情抽屉推进）' : '待录变红复现'}`
      ),
      diskTruthTooltip: en ? 'Local truth path on disk (dragging node coordinates never alters this file)' : '磁盘真源路径（拖拽坐标不会改动此文件）',
      claimedPill: (owner: string) => (en ? `Claimed: ${owner}` : `认领：${owner}`),
      leasePill: (runId: string) => (en ? `Lease: ${runId}` : `租约：${runId}`),
      extPackPill: (packId: string) => (en ? `Pack: ${packId}` : `扩展：${packId}`),
      blockersPrefix: en ? 'Blocked by: ' : '前置未结案：',
      blockersSep: en ? ', ' : '、',
      pinToCanvas: en ? 'Pin to canvas' : '钉到画布',
      notifyPinned: (title: string) => (en ? `Pinned "${title}" to canvas` : `已将「${title}」钉到画布视图`),
      notifyStateChanged: (id: string, stateLabel: string) => (
        en ? `Updated ${id} state to "${stateLabel}"` : `已将 ${id} 状态切换为「${stateLabel}」`
      ),
      notifyClaimed: (id: string) => (en ? `Claimed ${id}` : `已认领 ${id}`),
      notifyUnclaimed: (id: string) => (en ? `Released claim on ${id}` : `已释放 ${id} 的认领归属`),
    },
    drawerEditor: {
      heading: en ? 'Work-item editor & actions' : '工作项编辑与操作',
      errEmptyTitle: en ? 'Work-item title cannot be empty' : '工作项标题不能为空',
      notifySaved: (title: string) => (en ? `Saved "${title}" atomically to disk` : `已将「${title}」原子写回磁盘真源`),
      diagTitlePrefix: (title: string) => (en ? `Diagnostic: ${title}` : `诊断：${title}`),
      notifyConvertedDiag: (triageId: string, diagId: string) => (
        en ? `Converted triage ${triageId} to Diagnostic Loop ${diagId}` : `已从接诊单 ${triageId} 转入故障诊断环 ${diagId}`
      ),
      cancel: en ? 'Cancel' : '取消',
      saving: en ? 'Saving…' : '保存中…',
      saveToDisk: en ? 'Save to disk' : '保存写盘',
      editBtn: en ? 'Edit title & body' : '编辑标题与正文',
      humanWizardBtn: en ? 'Human Wizard' : '人工向导',
      convertDiagBtn: en ? 'Convert to Diagnostic Loop' : '转故障诊断环',
    },
  };
}

const DIAG_PHASES_EN: Record<DiagnosticPhaseNumber, { label: string; shortLabel: string }> = {
  1: { label: 'Sanitize & Red Repro', shortLabel: '1 Repro' },
  2: { label: 'Minimize', shortLabel: '2 Minimize' },
  3: { label: 'Rank Hypotheses', shortLabel: '3 Hypoth.' },
  4: { label: 'Single-Var Probes', shortLabel: '4 Probes' },
  5: { label: 'Regression Fix', shortLabel: '5 Fix' },
  6: { label: 'Cleanup Checklist', shortLabel: '6 Cleanup' },
};

const DIAG_REPRO_KINDS_EN: Record<DiagnosticReproKind, string> = {
  'unit-test': 'Unit test',
  'cli-http': 'CLI / HTTP script',
  'numeric-drift': 'Numeric drift diff script',
  'hitl-script': 'HITL repro script',
};

const DIAG_CLEANUP_ITEMS_EN: Record<string, string> = {
  remove_debug_probes: 'Removed all [DEBUG-<tag>] probes and temporary instrumentation code',
  clean_temp_logs: 'Cleaned up temporary debug logs, diff scripts, and scratch repro files',
  verify_redaction_clean: 'Verified zero plaintext secrets, auth headers, private IPs, or local absolute paths remain',
  confirm_regression_or_seam: 'Recorded red-to-green regression verification or a Missing Verification Seam finding',
};

export function localizeDiagnosticPhaseMeta(
  phase: DiagnosticPhaseNumber,
  fallback: { label: string; shortLabel: string },
  locale: WorkbenchLocale = 'zh',
): { label: string; shortLabel: string } {
  if (locale !== 'en') return fallback;
  return DIAG_PHASES_EN[phase] ?? fallback;
}

export function localizeDiagnosticReproKind(
  kind: DiagnosticReproKind,
  fallback: string,
  locale: WorkbenchLocale = 'zh',
): string {
  if (locale !== 'en') return fallback;
  return DIAG_REPRO_KINDS_EN[kind] ?? fallback;
}

export function localizeDiagnosticCleanupLabel(
  itemId: string,
  fallbackLabel: string,
  locale: WorkbenchLocale = 'zh',
): string {
  if (locale !== 'en') return fallbackLabel;
  return DIAG_CLEANUP_ITEMS_EN[itemId] ?? fallbackLabel;
}

export function getDiagnosticLoopCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const hypothesisStatus: Record<string, string> = {
    pending: en ? 'Pending' : '待证伪',
    testing: en ? 'Testing' : '验证中',
    falsified: en ? 'Falsified' : '已证伪',
    confirmed: en ? 'Supported' : '已支持',
    excluded: en ? 'Excluded' : '已排除',
  };
  const probeVerdict: Record<DiagnosticProbeVerdict, string> = {
    falsified: en ? 'Falsified' : '证伪假说',
    supported: en ? 'Supported' : '支持假说',
    inconclusive: en ? 'Inconclusive' : '暂未定论',
  };

  return {
    hypothesisStatus,
    probeVerdict,
    errNoWorkspace: en
      ? 'This canvas has no bound local workspace; cannot update Diagnostic Loop truth'
      : '当前画布尚未绑定本地工作区，无法更新故障诊断环真源',
    redactSuffix: (count: number) => (
      en ? ` (redacted ${count} sensitive item(s))` : `（已自动脱敏 ${count} 处敏感信息）`
    ),
    notifySwitchedPhase: (phase: number) => (en ? `Switched to Phase ${phase}` : `已切换至 Phase ${phase}`),
    notifyRecordedRed: en ? 'Recorded failing red reproduction; unlocked Phases 2–5' : '已录得实跑变红复现输出，解锁 Phase 2–5',
    notifySavedMin: en ? 'Saved Phase 2 minimal reproduction criteria' : '已保存 Phase 2 最小复现口径',
    errEmptyHyp: en ? 'Please enter a falsifiable hypothesis first' : '请先填写可证伪假说内容',
    notifyUpdatedHyps: en ? 'Updated Phase 3 falsifiable hypothesis list' : '已更新 Phase 3 可证伪假说清单',
    notifyReorderedHyps: en ? 'Updated hypothesis priority order' : '已更新假说优先级排序',
    notifyRecordedProbe: (tag: string) => (en ? `Recorded single-variable probe ${tag}` : `已记录单变量探针 ${tag}`),
    notifyRegressionPassed: en ? 'Recorded red-to-green regression pass' : '已记录红变绿回归验证通过',
    notifyRegressionRecorded: en ? 'Recorded regression check result' : '已记录回归校验结果',
    notifyMissingSeam: en
      ? 'Recorded Missing Verification Seam finding for follow-up seam or slice work'
      : '已留档「接缝缺失架构发现」，可后续补齐验证接缝或拆立执行切片',
    sideSummary: (id: string, phase: number) => (en ? `Side experiment (${id} · Phase ${phase})` : `旁路实验（${id} · Phase ${phase}）`),
    sideTopic: (id: string) => (en ? `Side experiment · ${id}` : `旁路实验 · ${id}`),
    notifySideThought: en
      ? 'Spawned side thought node to the right (isolated from work-item dependency graph)'
      : '已在右侧拉出旁路思维节点（不进入工作项依赖图）',
    stepperAria: en ? 'Diagnostic Loop 6-phase progress' : '故障诊断环六阶段进度',
    stepTitle: (phase: number, label: string, locked: boolean) => (
      en
        ? `Phase ${phase}: ${label}${locked ? ' (locked by Phase 1 red-repro gate)' : ''}`
        : `Phase ${phase}：${label}${locked ? '（Phase 1 变红硬门禁锁定）' : ''}`
    ),
    redactionPill: (count: number) => (
      en
        ? `Dual redaction${count > 0 ? ` · ${count} masked` : ' · Active'}`
        : `双重脱敏${count > 0 ? ` · 已遮蔽 ${count} 处` : ' · 已启用'}`
    ),
    pullSideBtn: en ? 'Spawn side thought node →' : '向右拉出旁路思维节点',
    p1Unlocked: (count: number) => (
      en
        ? `Phase 1 unlocked: ${count} failing red repro output(s) recorded.`
        : `Phase 1 已解锁：已录得 ${count} 条实跑变红复现输出。`
    ),
    p1Locked: en
      ? 'Phase 1 hard gate: record at least 1 real failing reproduction output before entering Phase 2 / Phase 3.'
      : 'Phase 1 硬门禁：未录得至少 1 条实跑变红复现输出前，禁止进入 Phase 2 / Phase 3。',
    p1DomainProbesTitle: en ? 'Domain Pack Phase 1 read-only repro templates' : '领域包 Phase 1 只读复现模板',
    applyTemplateBtn: en ? 'Apply template' : '填入模板',
    reproKindAria: en ? 'Reproduction script kind' : '复现脚本类型',
    reproExitAria: en ? 'Exit code (non-zero)' : '退出码（非 0）',
    reproExitPlaceholder: en ? 'Exit code' : '退出码',
    reproCmdPlaceholder: en
      ? 'Reproduction command (replace secrets with $ENV_VAR or <REDACTED>)'
      : '实跑复现命令（凭据请用 $ENV_VAR 或 <REDACTED>）',
    reproOutputPlaceholder: en
      ? 'Paste real failing output (automatically redacted before saving and display)'
      : '粘贴真实变红的失败输出（写盘和渲染前会自动二次脱敏）',
    savingDisk: en ? 'Saving…' : '写盘中…',
    recordRedBtn: en ? 'Record failing repro' : '录得实跑变红输出',
    advanceToP2: en ? 'Advance to Phase 2' : '推进至 Phase 2',
    p2Title: en ? 'Phase 2 · Narrow to minimal stable failing repro' : 'Phase 2 · 收缩到最小稳定变红复现环',
    p2CmdPlaceholder: en ? 'Minimal repro command' : '最小化复现命令',
    p2InputPlaceholder: en ? 'Minimal input data or boundary condition' : '最小输入数据或边界条件',
    p2NotesPlaceholder: en ? 'Removed unrelated dependencies & minimization notes' : '已剥离的无关依赖与收缩结论',
    saveMinBtn: en ? 'Save minimization' : '保存最小化口径',
    advanceToP3: en ? 'Enter Phase 3 hypotheses' : '进入 Phase 3 假说排序',
    p3Title: en
      ? 'Phase 3 · Ranked falsifiable hypotheses (drag to reorder or exclude, non-blocking)'
      : 'Phase 3 · 排序可证伪假说（可拖拽重排或排除，不阻塞推进）',
    falsificationPrefix: en ? 'Falsification test: ' : '证伪实验：',
    moveUpAria: (rank: number) => (en ? `Move hypothesis ${rank} up` : `上移假说 ${rank}`),
    moveDownAria: (rank: number) => (en ? `Move hypothesis ${rank} down` : `下移假说 ${rank}`),
    moveUp: en ? 'Up' : '上移',
    moveDown: en ? 'Down' : '下移',
    notifyRestoredHyp: en ? 'Restored hypothesis' : '已恢复该假说',
    notifyExcludedHyp: en ? 'Excluded hypothesis' : '已排除该假说',
    restore: en ? 'Restore' : '恢复',
    exclude: en ? 'Exclude' : '排除',
    p3Empty: en
      ? 'No candidate hypotheses yet; add 3–5 mutually falsifiable root causes.'
      : '尚未列出候选假说，建议添加 3–5 条互相可证伪的候选原因。',
    p3NewHypPlaceholder: en ? 'Add falsifiable hypothesis (up to 5)' : '新增可证伪假说（最多 5 条）',
    p3NewTestPlaceholder: en ? 'Corresponding falsification observation or control test' : '对应的证伪观测或对照实验',
    addHypBtn: en ? 'Add hypothesis' : '添加假说',
    advanceToP4: en ? 'Enter Phase 4 single-var probes' : '进入 Phase 4 单变量探针',
    p4TitleBefore: en ? 'Phase 4 · Single-variable ' : 'Phase 4 · 单变量 ',
    p4TitleAfter: en ? ' probes & falsification log' : ' 探针与证伪日志',
    probeVarPrefix: en ? 'Single variable: ' : '单变量：',
    p4EmptyBefore: en
      ? 'Change only 1 variable per probe tagged with '
      : '每次只改 1 个变量并带 ',
    p4EmptyAfter: en
      ? ' so Phase 6 can remove every probe cleanly.'
      : ' 标记，方便 Phase 6 一次性清干净。',
    p4DomainProbesTitle: en ? 'Domain Pack Phase 4 read-only probes' : '领域包 Phase 4 只读单变量探针',
    applyProbeBtn: en ? 'Apply probe' : '填入探针',
    probeVerdictAria: en ? 'Falsification verdict' : '证伪结论',
    probeHypAria: en ? 'Linked hypothesis' : '关联假说',
    probeNoHypOption: en ? 'Not bound to a specific hypothesis' : '不绑定特定假说',
    probeVarPlaceholder: en ? 'Single variable changed in this probe' : '本次仅改变的单一变量',
    probeObsPlaceholder: en ? 'Observed probe output and falsification evidence' : '实测探针输出与证伪依据',
    recordProbeBtn: en ? 'Record probe' : '记录单变量探针',
    advanceToP5: en ? 'Enter Phase 5 regression fix' : '进入 Phase 5 回归修复',
    p5Title: en
      ? 'Phase 5 · Red-to-green regression check or Missing Verification Seam'
      : 'Phase 5 · 红变绿回归校验或「接缝缺失架构发现」',
    p5TabRegression: en ? 'Red-to-green regression' : '红变绿回归校验',
    p5TabMissingSeam: en ? 'Missing verification seam' : '接缝缺失架构发现',
    p5RegPassedPrefix: en ? 'Red-to-green check passed: ' : '红变绿校验已通过：',
    p5RegCmdPlaceholder: en ? 'Red-to-green regression command' : '红变绿回归校验命令',
    p5RegExitAria: en ? 'Regression exit code' : '回归退出码',
    p5RegSummaryPlaceholder: en ? 'Root cause & fix summary' : '根因与修复摘要',
    p5RegOutputPlaceholder: en ? 'Passing green output' : '变绿通过输出',
    recordRegressionBtn: en ? 'Record regression check' : '记录回归验证',
    advanceToP6: en ? 'Enter Phase 6 cleanup' : '进入 Phase 6 清理收尾',
    p5SeamHint: en
      ? 'If the codebase or research pipeline lacks a reusable verification seam, document it here to add a seam or split a slice later.'
      : '如果确认代码或科研管线缺少可复用的验证接缝，在此如实留档，后续补齐验证接缝或拆立执行切片。',
    p5SeamRecordedPrefix: en ? 'Recorded Missing Verification Seam: ' : '已留档「接缝缺失架构发现」：',
    p5SeamPathPlaceholder: en ? 'Module or script path missing a verification seam (e.g. pipeline/norm.py)' : '缺失验证接缝的模块或脚本路径（如 pipeline/norm.py）',
    p5SeamSummaryPlaceholder: en ? 'Explain why a seam is missing and the recommended boundary' : '说明为何缺少验证接缝以及建议拆开的边界',
    recordSeamBtn: en ? 'Record missing seam finding' : '留档接缝缺失发现',
    p6Title: en
      ? 'Phase 6 · Mandatory cleanup checklist (all required before closing)'
      : 'Phase 6 · 必勾清理单（全部勾选后方可结案）',
    notifyCompletedLoop: en ? 'Completed cleanup and closed Diagnostic Loop' : '已完成全部清理并结案故障诊断环',
    loopDoneBtn: en ? 'Diagnostic Loop closed' : '故障诊断环已结案',
    completeLoopBtn: en ? 'Complete cleanup & close loop' : '完成清理并结案诊断环',
    remainingCleanup: (count: number) => (
      en ? `${count} required cleanup item(s) remaining` : `尚余 ${count} 项必勾清理项`
    ),
  };
}


export function getWayfinderCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const decisionTypeOptions: ReadonlyArray<{ value: DecisionTicketType; label: string }> = [
    { value: 'grilling', label: en ? 'Grilling' : '拷问' },
    { value: 'research', label: en ? 'Research' : '调研' },
    { value: 'prototype', label: en ? 'Prototype' : '原型' },
    { value: 'task', label: en ? 'Task' : '任务' },
  ];
  const decisionTypeBadge: Record<DecisionTicketType, string> = {
    grilling: en ? 'Grilling' : '拷问 grilling',
    research: en ? 'Research' : '调研 research',
    prototype: en ? 'Prototype' : '原型 prototype',
    task: en ? 'Task' : '任务 task',
  };

  return {
    decisionTypeOptions,
    decisionTypeBadge,
    map: {
      overviewDestPrefix: en ? 'Destination: ' : '目标：',
      overviewResolved: (done: number, total: number) => (en ? `Resolved ${done}/${total}` : `已决 ${done}/${total}`),
      activeFrontier: (n: number) => (en ? `Active frontier ${n}` : `活跃前沿 ${n}`),
      handedSpecOverview: (title: string, state: string) => (
        en ? `Handed-off Spec: ${title} (${state})` : `已交接规格：${title}（${state}）`
      ),
      destinationLabel: en ? 'Destination: ' : '终点目标：',
      decisionsSummary: (pointers: number, resolved: number, total: number) => (
        en
          ? `Decisions ${pointers} · Tickets ${resolved}/${total}`
          : `已决指针 ${pointers} · 已决票 ${resolved}/${total}`
      ),
      handedSpecTooltip: (path: string) => (en ? `Focus Spec frame: ${path}` : `点击聚焦规格区域框：${path}`),
      handedSpecBtn: (title: string, state: string) => (
        en ? `Handed-off Spec · ${title} (${state})` : `已交接规格 · ${title} (${state})`
      ),
      closeToSpec: en ? 'Hide /to-spec' : '收起 /to-spec',
      openToSpec: en ? '/to-spec Lock Spec' : '/to-spec 冻结规格',
      fogSummary: (n: number) => (en ? `Fog · Not yet specified (${n})` : `迷雾区 · Not yet specified（${n}）`),
      fogEmpty: en ? 'All fog items cleared for this Wayfinder Map.' : '当前探索地图已清空全部迷雾。',
      fogTypeAria: (text: string) => (en ? `Choose Decision Ticket type for "${text}"` : `选择「${text}」毕业后的决策票类型`),
      processing: en ? 'Working…' : '处理中…',
      graduateBtn: en ? 'Graduate to ticket' : '毕业为决策票',
      moveOosBtn: en ? 'Move to out of scope' : '划入超出范围',
      oosSummary: (n: number) => (en ? `Out of scope (${n})` : `超出范围 · Out of scope（${n}）`),
      oosEmpty: en ? 'No out-of-scope items.' : '暂无超出范围条目。',
      decisionsPanelSummary: (n: number) => (en ? `Decisions so far (${n})` : `已决指针 · Decisions so far（${n}）`),
      openResearchBtn: en ? 'Open research report' : '打开调研报告',
      notifyGraduatedDispatched: (id: string) => (
        en
          ? `Graduated fog to research ticket ${id} and queued Fresh subagent`
          : `已将迷雾毕业为调研决策票 ${id}，并加入 Fresh 子代理队列`
      ),
      notifyGraduated: (id: string, title: string) => (
        en
          ? `Atomically graduated fog to Decision Ticket ${id} (${title})`
          : `已将迷雾原子毕业为决策票 ${id}（${title}）`
      ),
      notifyMovedOos: en ? 'Moved fog item to Out of Scope' : '已将该迷雾条目原子移入「超出范围」',
      notifyResearchOpened: (rel: string) => (en ? `Requested opening research report: ${rel}` : `已请求打开调研报告：${rel}`),
      notifyResearchPath: (path: string) => (en ? `Research report path: ${path}` : `调研报告路径：${path}`),
    },
    decision: {
      execAfk: en ? 'AFK subagent' : 'AFK 子代理',
      execFresh: en ? 'Fresh top-level session' : 'Fresh 顶层会话',
      dispatching: en ? 'Dispatching…' : '派发中…',
      dispatchBtn: en ? 'Dispatch Fresh subagent' : '派发 Fresh 子代理',
      claiming: en ? 'Claiming…' : '认领中…',
      claimFreshBtn: en ? 'Claim in Fresh session' : '认领并开 Fresh 会话',
      researchReportPrefix: en ? 'Research report: ' : '调研报告：',
      openReportBtn: en ? 'Open report' : '打开报告',
      notifyClaimed: (sessionId: string, ticketId: string) => (
        en
          ? `Claimed Decision Ticket ${ticketId} in Fresh session (${sessionId})`
          : `已在独立 Fresh 会话（${sessionId}）认领决策票 ${ticketId}`
      ),
      notifyDispatched: (title: string) => (
        en
          ? `Queued "${title}" for host Fresh subagent; report will auto-save and update the map`
          : `已将「${title}」加入宿主 Fresh 子代理队列，完成后会自动落盘报告并回填地图`
      ),
      notifyAuthorized: (summary: string) => (en ? `Saved with authorization: ${summary}` : `已按授权落盘：${summary}`),
      notifyUndone: en ? 'Undid domain model update' : '已一键撤回该次领域模型写入',
    },
  };
}

export function getSpecWorkflowCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const specStateLabels: Record<string, string> = {
    draft: en ? 'Draft' : '草稿 draft',
    locked: en ? 'Locked' : '已冻结 locked',
    completed: en ? 'Completed' : '已完成 completed',
    superseded: en ? 'Superseded' : '已取代 superseded',
  };
  const slicePatternLabels: Record<SlicePattern, string> = {
    vertical: en ? 'vertical · Vertical slice' : 'vertical · 垂直切片',
    expand: en ? 'expand · Expand compatibility' : 'expand · 扩展兼容',
    migrate: en ? 'migrate · Parallel migration' : 'migrate · 并行迁移',
    contract: en ? 'contract · Contract & clean' : 'contract · 收缩清理',
  };
  const sliceControlPatternLabels: Record<string, string> = {
    vertical: en ? 'vertical · Vertical slice' : 'vertical · 垂直切片',
    expand: en ? 'expand · Expand stage' : 'expand · 扩展阶段',
    migrate: en ? 'migrate · Migration batch' : 'migrate · 迁移批次',
    contract: en ? 'contract · Contract & clean' : 'contract · 收缩清理',
  };

  return {
    specStateLabels,
    slicePatternLabels,
    sliceControlPatternLabels,
    tickets: {
      overviewSlices: (resolved: number, total: number) => (en ? `Slices ${resolved}/${total}` : `切片 ${resolved}/${total}`),
      overviewFrontier: (n: number) => (en ? `Frontier ${n}` : `前沿 ${n}`),
      partialSpecBadge: en ? 'Partial Spec · Open items in Out of Scope' : '局部规格 · 未决项见 Out of Scope',
      seamPrefix: en ? 'Verification Seam: ' : '验证接缝：',
      completedCount: (resolved: number, total: number) => (en ? `Done ${resolved}/${total}` : `完成 ${resolved}/${total}`),
      hideQuizBtn: en ? 'Hide /to-tickets draft' : '收起 /to-tickets 草案',
      openQuizBtn: en ? '/to-tickets Split slices' : '/to-tickets 拆解切片',
      implementAllBtn: en ? '/implement-spec Run frame' : '/implement-spec 整框推进',
      notifyImplementAll: (title: string, frontierCount: number) => (
        en
          ? `Created /implement-spec launcher for Spec "${title}" (${frontierCount} frontier item(s))`
          : `已为规格「${title}」创建 /implement-spec 顺序推进入口（当前前沿 ${frontierCount} 项）`
      ),
      defaultSeamText: en
        ? 'Verify external behavior end-to-end at the highest public interface (host truth routes and 1440×900 desktop canvas).'
        : '围绕最高层公开接口（宿主真源路由与 1440×900 浏览器画布）端到端验收外部行为。',
      notifyLocked: (id: string) => (
        en
          ? `Verification Seam confirmed; Spec ${id} locked (draft → locked).`
          : `验证接缝已确认，规格 ${id} 已从 draft 冻结为 locked。`
      ),
      newSliceTitle: (idx: number) => (en ? `Execution slice ${idx}` : `执行切片 ${idx}`),
      newSliceDelivery: en ? 'End-to-end verifiable delivery' : '端到端可验证交付',
      notifyPreviewed: (count: number) => (
        en
          ? `Previewed ${count} slice draft(s) (zero disk writes); confirm below to commit.`
          : `已完成 ${count} 张切片草案预检（零写盘），请确认后点击拍板落盘。`
      ),
      notifyCommitted: (slices: number, edges: number, frontier: number) => (
        en
          ? `Committed ${slices} execution slice(s) and ${edges} blocking edge(s) in two phases (${frontier} frontier).`
          : `Quiz 拍板完成：两阶段原子落盘 ${slices} 张执行切片与 ${edges} 条阻塞边（前沿 ${frontier}）。`
      ),
      seamLockHeading: en
        ? 'Single pre-lock check · Highest Verification Seam'
        : '锁稿前唯一一轮确认 · 最高层验证接缝（Verification Seam）',
      seamLockHint: en
        ? '/to-spec never re-interviews requirements; confirm the highest public verification seam to lock the Spec and update the source map pointer.'
        : '/to-spec 不重新采访需求，只在锁稿前确认最高层公开验收边界。确认后规格立即冻结为 locked，并更新源地图指针。',
      seamFieldLabel: en ? 'Highest Verification Seam' : '最高层验证接缝',
      seamNotesLabel: en ? 'Additional verification boundary notes (optional)' : '补充验收边界说明（可选）',
      seamNotesPlaceholder: en
        ? 'e.g. What this seam catches and which internals it deliberately avoids'
        : '例如：该接缝能捕获什么、明确不测哪些内部细节',
      locking: en ? 'Locking…' : '锁稿中…',
      confirmLockBtn: en ? 'Confirm seam & lock Spec' : '确认验证接缝并冻结规格',
      quizHeading: en
        ? '/to-tickets · Numbered slice draft Quiz (zero disk writes before confirm)'
        : '/to-tickets · 内联编号切片草案 Quiz（拍板前绝不写盘）',
      collapse: en ? 'Hide' : '收起',
      planModeAria: en ? 'Slice split mode' : '切片切分模式',
      modeVertical: en ? 'Vertical slices (vertical)' : '常规垂直切片（vertical）',
      modeWideRefactor: en ? 'Wide refactor (expand → migrate → contract)' : '宽重构（expand → migrate → contract）',
      addSliceBtn: en ? '+ Add slice' : '+ 新增切片',
      topoLayer: (layer: number) => (en ? `Layer ${layer}` : `拓扑层 ${layer}`),
      slicePatternAria: (key: string) => (en ? `Slice ${key} pattern` : `切片 ${key} 切分模式`),
      deleteBtn: en ? 'Remove' : '删除',
      sliceTitleAria: (key: string) => (en ? `Slice ${key} title` : `切片 ${key} 标题`),
      sliceDeliveryAria: (key: string) => (en ? `Slice ${key} end-to-end delivery` : `切片 ${key} 端到端交付`),
      blockersLabel: en ? 'Blocked by:' : '前置阻塞：',
      validSummary: (sliceCount: number, layers: number, previewCount: number | null) => (
        en
          ? `Topology valid: ${sliceCount} execution slice(s) across ${layers} layer(s) (forces state: open, claimed_by: null, zero triage tags).${previewCount !== null ? ` Server preview passed (${previewCount} slice(s), zero disk writes).` : ''}`
          : `拓扑校验通过：共 ${sliceCount} 张执行切片，${layers} 个拓扑层（将强制写入 state: open、claimed_by: null，零接诊标签）。${previewCount !== null ? ` 已完成服务端零写盘预检（${previewCount} 张）。` : ''}`
      ),
      previewing: en ? 'Previewing…' : '预检中…',
      previewBtn: en ? 'Server preview (no write)' : '服务端预检（零写盘）',
      committing: en ? 'Committing…' : '两阶段落盘中…',
      commitBtn: en ? 'Confirm & commit two-phase' : '拍板确认并两阶段落盘',
    },
    handoff: {
      defaultSpecTitle: (title: string) => (en ? `${title} — Spec` : `${title} — 规格`),
      errBindWorkspace: en ? 'Bind and initialize a local workspace first.' : '请先绑定并初始化本地工作区。',
      protoExcerptTitle: en ? 'Prototype decision excerpt' : '原型决策摘录',
      notifyCreatedFromMap: (decisions: number, reports: number, specId: string) => (
        en
          ? `Ingested ${decisions} resolved ticket(s) and ${reports} research report(s) into draft Spec ${specId}. Confirm Verification Seam to lock.`
          : `已无损读取 ${decisions} 张已决票与 ${reports} 份调研报告，生成规格草稿 ${specId}。请在规格框内完成验证接缝锁稿。`
      ),
      mapHandoffHeading: en ? '/to-spec · Wayfinder Map to Spec (Fresh session)' : '/to-spec · 探索地图交接规格（Fresh 会话）',
      collapse: en ? 'Hide' : '收起',
      mapHandoffHint: en
        ? 'Reads all resolved Decision Tickets, linked research reports, and prototype excerpts losslessly; keeps the source map open with a Handed-off Spec pointer.'
        : '交接时将逐一通读全部已结案决策票全文、关联调研报告与原型片段；源探索地图保持打开并挂出「已交接规格」指针。',
      checkingMap: en ? 'Inspecting Wayfinder Map…' : '检查探索地图状态…',
      checkMapBtn: en ? 'Check open tickets & read full text' : '检查决策票收口并读取全文',
      blockedTitle: en ? 'Open decision tickets remain; Spec creation blocked by default' : '存在未关闭决策票，默认阻断生成规格',
      remainingFog: (count: number, texts: string) => (
        en ? `Remaining fog items (${count}): ${texts}` : `剩余迷雾区条目（${count}）：${texts}`
      ),
      partialConfirmText: (resolvedCount: number) => (
        en
          ? `I explicitly confirm creating a partial Spec from the ${resolvedCount} resolved ticket(s) and recording open items under Out of Scope`
          : `我明确确认：仅就已定子集（${resolvedCount} 张已决票）产出局部规格，并将上述未决项写入规格的 Out of Scope`
      ),
      readingSubset: en ? 'Reading resolved subset…' : '读取已定子集全文…',
      proceedPartialBtn: en ? 'Confirm & read resolved subset' : '确认放行并读取已定子集',
      ingestedDecisions: (n: number) => (en ? `Resolved tickets read: ${n}` : `已无损读取已决票全文：${n} 份`),
      ingestedReports: (n: number) => (en ? `Research reports: ${n}` : `调研报告全文：${n} 份`),
      ingestedPrototypes: (n: number) => (en ? `Prototype excerpts: ${n}` : `原型片段：${n} 条`),
      partialBadge: en ? 'Partial Spec (open items recorded in Out of Scope)' : '局部规格（未决项将写入 Out of Scope）',
      specTitleLabel: en ? 'Spec title' : '规格标题',
      protoFieldLabel: en ? 'Additional prototype decision excerpt (optional)' : '补充原型决策片段（可选）',
      protoPlaceholder: en
        ? 'Optional: summarize any side /prototype conclusion'
        : '若中途拉过 /prototype 旁路，可在此附精简原型结论',
      creatingDraft: en ? 'Writing draft Spec…' : '写入规格草稿…',
      createDraftBtn: en ? 'Create draft Spec (proceed to seam lock)' : '生成规格草稿（进入验证接缝锁稿）',
      sessionDefaultTitle: (cleaned: string) => (
        en
          ? (cleaned ? `${cleaned.slice(0, 32)} — Spec` : 'Single-session Spec')
          : (cleaned ? `${cleaned.slice(0, 32)} — 规格` : '单会话立题规格')
      ),
      sessionDecisionFallback: en ? 'Single-session scoping outcome' : '单会话立题结论',
      sessionProtoTitle: en ? 'Side prototype excerpt' : '旁路原型决策片段',
      notifyCreatedFromSession: (id: string) => (
        en
          ? `Created draft Spec ${id} directly from session; confirm Verification Seam in the Spec frame to lock.`
          : `已从单会话立题直连生成规格草稿 ${id}，请在规格区域框确认验证接缝后锁稿。`
      ),
      sessionTriggerBtn: en ? '/to-spec Lock Spec' : '/to-spec 冻结规格',
      sessionHeading: en ? '/to-spec · Single-session direct handoff' : '/to-spec · 单会话立题同窗直连',
      cancel: en ? 'Cancel' : '取消',
      sessionProtoLabel: en ? 'Prototype excerpt (if /prototype was used)' : '原型决策片段（如有 /prototype 旁路）',
      sessionProtoPlaceholder: en
        ? 'Optional: summary from Handoff Packet or prototype check'
        : '可选：填写便携交接包或原型验证结论摘要',
      creatingSessionDraft: en ? 'Creating…' : '生成中…',
      createSessionDraftBtn: en ? 'Create draft Spec with provenance edge' : '生成规格草稿并连出溯源边',
    },
    sliceControls: {
      executableFrontier: en ? 'Executable frontier' : '可执行前沿',
      blockedTitle: en ? 'Upstream slices are still open; clear blockers to run /implement' : '前置切片尚未结案，解除阻塞后即可启动 /implement',
      nonOpenTitle: (state: string) => (en ? `Slice state is currently ${state}` : `当前切片状态为 ${state}`),
      readyTitle: en ? 'Run /implement in a Fresh top-level session' : '在新开 Fresh 顶层会话中执行 /implement',
      notifyCreated: (id: string) => (en ? `Created Fresh /implement launcher for slice ${id}` : `已为切片 ${id} 创建 Fresh /implement 执行入口`),
    },
  };
}

export function getExecutionAndDeliveryCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const checkStatusLabels: Record<string, string> = {
    pass: en ? 'Pass' : '通过',
    fail: en ? 'Fail' : '失败',
    not_run: en ? 'Not run' : '未触发',
  };
  const conflictActionLabels: Record<ConflictResolutionAction, string> = {
    'top-level-session': en ? 'Resolve in top-level session' : '顶层会话消解',
    'external-editor-reverify': en ? 'Re-verify after external edit' : '外部修改后重验',
    rerun: en ? 'Clean & rerun' : '清理重跑',
  };
  const findingSeverityLabels: Record<string, string> = {
    blocking: en ? 'Blocking' : '阻塞',
    warning: en ? 'Warning' : '提醒',
    note: en ? 'Note' : '建议',
  };
  const viewKindLabels: Record<string, string> = {
    file_tree: en ? 'File tree' : '文件树',
    call_tree: en ? 'Call tree' : '调用树',
    component_tree: en ? 'Component tree' : '组件树',
    mermaid: 'Mermaid',
    diff: en ? 'Key diff' : '核心差异',
    pseudocode: en ? 'Key pseudocode' : '关键伪代码',
  };
  const pointerKindLabels: Record<string, string> = {
    evidence_record: en ? 'Frozen EvidenceRecord' : '冻结 EvidenceRecord',
    analysis_chart: 'analysis-chart/1',
    workspace_file: en ? 'Workspace file' : '工作区文件',
    external_url: en ? 'External read-only ref' : '外部只读引用',
  };

  return {
    checkStatusLabels,
    conflictActionLabels,
    findingSeverityLabels,
    viewKindLabels,
    pointerKindLabels,
    execution: {
      notifyStarted: (track: string, branch?: string | null) => (
        en
          ? `Started sequential /implement-spec frontier run (${track === 'git-worktree' ? `integration branch ${branch}` : 'non-Git sandbox cwd'})`
          : `已启动 /implement-spec 按前沿顺序执行（${track === 'git-worktree' ? `集成分支 ${branch}` : '非 Git 沙箱 cwd'}）`
      ),
      notifyCleaned: en ? 'Cleaned up temporary worktree/sandbox directory' : '已清理临时 worktree/沙箱目录',
      branchPrefix: en ? 'Branch: ' : '分支：',
      windowsAclHeading: en ? 'Windows isolation boundary (partial): ' : 'Windows 隔离边界（partial）：',
      trackLabel: en ? 'Isolation track: ' : '隔离轨：',
      trackAuto: en ? 'Auto-detect dual track' : '自动识别双轨',
      trackGit: 'Git Worktree',
      trackNonGit: en ? 'Non-Git sandbox cwd' : '非 Git 沙箱 cwd',
      runningSpec: en ? 'Running…' : '顺序执行中…',
      runSpecBtn: en ? 'Run /implement-spec frontier' : '运行 /implement-spec 前沿',
      cleanupBtn: en ? 'Clean temp dir' : '清理临时目录',
      statMerged: (n: number) => (en ? `Merged ${n}` : `已合入 ${n}`),
      statUserSkill: (n: number) => (en ? `Awaiting user skill ${n}` : `待人工触发技能 ${n}`),
      statFuse: (n: number) => (en ? `2-round fuse ${n}` : `2 轮熔断 ${n}`),
      statConflict: (n: number) => (en ? `Conflict paused ${n}` : `局部冲突暂停 ${n}`),
      statTakeover: (n: number) => (en ? `Takeover ${n}` : `顶层接管 ${n}`),
      notifySingleDispatched: (id: string) => (en ? `Dispatched single-ticket /implement for slice ${id}` : `切片 ${id} 已完成单票 /implement 调度`),
      notifyUserSkillTriggered: (skill: string) => (
        en
          ? `Triggered /${skill} in a Fresh top-level session on manual click`
          : `已按人工点击在顶层 Fresh 会话触发 /${skill}`
      ),
      notifyConflictResolved: (id: string, actionLabel: string) => (
        en ? `Applied conflict action on ${id}: ${actionLabel}` : `切片 ${id} 已执行冲突处理：${actionLabel}`
      ),
      notifyResumedFused: (id: string) => (en ? `Resumed slice ${id} in top-level verification` : `切片 ${id} 已重新进入顶层验证流程`),
      notifyRolledBack: (id: string, restored: number, removed: number) => (
        en
          ? `Rolled back slice ${id} from pre-merge snapshot (restored ${restored}, removed ${removed})`
          : `已从合入前备份回滚切片 ${id}（恢复 ${restored} 项，清理 ${removed} 项）`
      ),
      skillPolicyUserOnly: en ? 'User-only' : '仅人工触发',
      skillPolicyComposable: en ? 'Composable' : '可组合调用',
      sandboxCwdPill: en ? 'Sandbox cwd' : '沙箱 cwd',
      sliceBranchToggle: en ? 'Dedicated slice branch' : '单票独立分支',
      runningSlice: en ? 'Running…' : '执行中…',
      runSliceBtn: en ? 'Run /implement' : '执行 /implement',
      userOnlyGateTitle: (skill: string) => (en ? `Manual gate: awaiting /${skill}` : `人工门禁：等待手动触发 /${skill}`),
      userOnlyGateDescBefore: en ? 'This is a ' : '该技能属于 ',
      userOnlyGateDescAfter: en
        ? ' research action skill; sequential execution pauses here and never runs it silently.'
        : ' 科研专项技能，顺序执行到达此处时自动停住，不会静默运行。',
      startingSkill: en ? 'Starting…' : '启动中…',
      triggerSkillBtn: (skill: string) => (en ? `Manually run /${skill}` : `点击人工触发 /${skill}`),
      brake1Heading: en ? 'Brake 1 · Deterministic Guardrails' : '刹车 1 · 确定性门禁',
      fuseTitle: en ? 'Human intervention · Brake 1 hit 2-round fuse limit' : '待人工介入 · 刹车 1 已达 2 轮熔断上限',
      resumeBrake1Btn: en ? 'Re-run Brake 1 after manual fix' : '人工修复后重跑刹车 1',
      conflictDesc: en ? 'This slice is paused while remaining frontier slices wait. Conflicting files:' : '当前切片暂停，其余前沿切片等待。冲突清单：',
      takeoverTitle: en ? 'Switched to top-level interactive session for takeover' : '已切回顶层交互会话等待接管',
      resumeTakeoverBtn: en ? 'Confirm & continue top-level run' : '确认后继续顶层执行',
      rollbackBtn: en ? 'Roll back from pre-merge snapshot' : '从合入前快照回滚',
    },
    reviewDelivery: {
      axisPass: en ? 'Pass' : '通过',
      axisBlocked: en ? 'Blocked' : '存在阻塞',
      axisClean: en ? 'No blocking findings detected' : '未检出阻塞或异常项',
      standardsTitle: en ? 'Standards axis' : 'Standards 轴',
      standardsSubtitle: en ? 'Coding standards · Boundaries · Smells (fresh review)' : '代码规范 · 架构边界 · 坏味道（冷眼独立）',
      specTitle: en ? 'Spec axis' : 'Spec 轴',
      specSubtitle: en ? 'Locked Spec · Slice acceptance contract (fresh review)' : '冻结规格 · 切片验收契约（冷眼独立）',
      mergeDialogTitle: en ? 'Boundary Confirmation: merge integration branch into base' : '边界确认：合并集成分支至基础分支',
      mergeDialogBeforeSource: en ? 'This will merge integration branch ' : '此操作会将集成分支 ',
      mergeDialogBetween: en ? ' into base branch ' : ' 合并进基础分支 ',
      mergeDialogAfterBase: en
        ? ' and clean up temporary git worktrees and runtime directories.'
        : '，同时自动清理临时 git worktree 与运行目录。',
      mergeDoorLabel: en ? 'Door type: ' : '门类型：',
      mergeDoorOneWay: en ? 'One-way door (high rollback cost)' : '单向门（one-way · 回退成本高）',
      mergeDoorTwoWay: en ? 'Two-way door (reversible)' : '双向门（two-way · 可回退）',
      mergeBlastLabel: en ? 'Blast radius: ' : '影响半径：',
      mergeBlastFallback: en ? 'Confirm you have verified delivery evidence and blast radius.' : '请确认已完成交付证据与影响半径核查。',
      mergePrHint: en
        ? 'To use an external GitHub Pull Request instead, cancel and select "Keep integration branch & copy PR body".'
        : '如希望改走外部 GitHub Pull Request 审核，请点击取消并改选「保留集成分支并复制 PR 正文」。',
      mergeCancelBtn: en ? 'Cancel (keep base branch untouched)' : '取消（保留基础分支不变）',
      merging: en ? 'Merging & cleaning…' : '正在合并并清理…',
      mergeConfirmBtn: (base: string) => (en ? `Confirm merge into ${base}` : `确认合并至 ${base}`),
      toolbarHeading: en ? 'Brake 2 · Dual-axis review & Brake 3 sign-off' : '刹车 2 · 冷眼双轴复核与刹车 3 交付签收',
      paperReviewTooltip: en
        ? '/paper-review is a user-only read-only research skill requiring explicit opt-in'
        : '/paper-review 为 user-only 只读科研技能，需人工显式勾选',
      paperReviewToggle: en ? 'Opt in read-only /paper-review' : '显式启用只读 /paper-review',
      paperReviewOverlay: en ? 'Overlay read-only review' : '叠加只读审稿',
      paperReviewSwitch: en ? 'Switch read-only review' : '切换只读审稿',
      runningBrake2: en ? 'Reviewing…' : '复核中…',
      runBrake2Btn: en ? 'Run Brake 2 /code-review' : '运行刹车 2 /code-review',
      paperReviewBoxHeading: (mode: string) => (
        en
          ? `Read-only /paper-review (${mode === 'switch' ? 'switch mode' : 'overlay mode'} · draft untouched)`
          : `只读 /paper-review（${mode === 'switch' ? '切换模式' : '叠加模式'} · 未修改原稿）`
      ),
      paperReviewClean: en ? 'Read-only paper review found no actionable issues.' : '只读论文审稿未发现需处理的审稿问题。',
      brake2FusedTitle: en ? 'Human intervention · Brake 2 hit 2-round fuse limit' : '待人工介入 · 刹车 2 已达 2 轮熔断上限',
      resumeBrake2Btn: en ? 'Re-run Brake 2 after manual fix' : '人工修复后重跑刹车 2',
      mergeToBaseBtn: en ? 'Merge into base branch' : '合并至基础分支',
      keepBranchCopyPrBtn: en ? 'Keep integration branch & copy PR body' : '保留集成分支并复制 PR 正文',
      signoffNonGitBtn: en ? 'Sign off & clean runtime dir' : '签收结案并清理运行目录',
      earlyGateTitle: en ? 'High-risk slice paused early at Brake 3 (require_human_gate: true)' : '高风险切片提前停在刹车 3（require_human_gate: true）',
      earlyGateDesc: en
        ? 'This slice passed Brake 1 and paused early for human inspection per Frontmatter.'
        : '该切片已通过刹车 1，按 Frontmatter 声明提前交由人工检查并签收。',
      sliceRunningBrake2: en ? 'Reviewing…' : '双轴复核中…',
      sliceRunBrake2Btn: en ? 'Run Brake 2 /code-review' : '单票运行刹车 2 /code-review',
      drawerEmpty: en ? 'No delivery brief linked to this node yet.' : '当前节点尚未关联交付证据摘要。',
      notifyB2Fused: en ? 'Brake 2 auto-repair reached the 2-round fuse limit; awaiting human intervention' : '刹车 2 自动返修已达 2 轮熔断上限，停在「待人工介入」态',
      notifyB2Passed: en ? 'Brake 2 dual-axis review passed; generated delivery-brief/1' : '刹车 2 冷眼双轴复核通过，已自动生成 delivery-brief/1 交付证据摘要',
      notifyB2StillBlocked: en ? 'Brake 2 still has blocking findings' : '刹车 2 仍存在阻塞项',
      notifyB2ResumedPass: en ? 'Brake 2 rerun passed; ready for Brake 3 sign-off' : '刹车 2 重跑通过，已进入刹车 3 签收',
      notifyBriefPinned: (slug: string) => (en ? `Pinned delivery brief "${slug}" to canvas` : `已将交付证据摘要「${slug}」钉到画布工作档`),
      notifySignoffKeepPr: en ? 'Signed off, cleaned temp dir, and copied PR body (base branch untouched)' : '已签收结案、清理临时目录并复制 PR 正文（基础分支保持未改动）',
      notifySignoffMerged: (base: string) => (en ? `Merged into base branch ${base} with Boundary Confirmation and cleaned temp dir` : `已通过边界确认合并至基础分支 ${base}，并清理临时目录`),
      notifySignoffNonGit: en ? 'Completed Brake 3 sign-off and cleaned temporary run directory' : '已完成刹车 3 人类签收并清理临时运行目录',
      notifySliceB2Fused: en ? 'Single-slice Brake 2 hit 2-round fuse limit' : '单票刹车 2 触发 2 轮熔断',
      notifySliceB2Pass: en ? 'Single-slice Brake 2 passed; generated delivery brief' : '单票刹车 2 通过，已产出交付摘要',
    },
    brief: {
      uninitializedError: en ? 'Delivery brief not initialized' : '未初始化交付摘要',
      doorOneWay: en ? 'One-way door' : '单向门 one-way',
      doorTwoWay: en ? 'Two-way door' : '双向门 two-way',
      signedOff: en ? 'Signed off' : '已签收结案',
      pendingSignoff: en ? 'Brake 3 pending' : '刹车 3 待签收',
      targetKindSpec: en ? 'Spec' : '规格',
      targetKindSlice: en ? 'Slice' : '切片',
      brake1Meta: (status: string) => (en ? `· Brake 1 ${status}` : `· 刹车 1 ${status}`),
      brake2Meta: (status: string, rounds: number) => (en ? `· Brake 2 ${status} (${rounds}/2 rounds)` : `· 刹车 2 ${status}（${rounds}/2 轮）`),
      branchMeta: en ? '· Branch ' : '· 分支 ',
      copyPrBtn: en ? 'Copy PR body' : '复制 PR 正文',
      openDrawerBtn: en ? 'Read in drawer' : '抽屉精读',
      pinCanvasBtn: en ? 'Pin expanded to canvas' : '钉到画布展开',
      gradeSChip: (n: number) => (en ? `Grade S ${n}` : `S 级 ${n}`),
      gradeAChip: (n: number) => (en ? `Grade A ${n}` : `A 级 ${n}`),
      gradeSHeading: en ? 'Grade S before/after screenshots & live checks' : 'S 级前后截图 / 交互实测',
      gradeSMissing: en ? 'Grade S visual evidence: not attached (explicitly noted)' : 'S 级截图证据：未附带（已显式标注）',
      gradeAHeading: en ? 'Grade A deterministic tests & command output' : 'A 级确定性测试与脚本输出',
      researchComparisonHeading: en ? 'Research metrics & before/after figures' : '科研指标与前后图表对比',
      colMetric: en ? 'Metric' : '指标',
      colBefore: en ? 'Before' : '变更前',
      colAfter: en ? 'After' : '变更后',
      colDelta: en ? 'Delta' : '差值',
      pointerJumpTooltip: (ref: string) => (en ? `Read-only jump: ${ref}` : `只读跳转：${ref}`),
      frozenTag: en ? 'Frozen read-only' : '只读冻结',
      readOnlyTag: en ? 'Read-only' : '只读',
      blastRadiusPrefix: en ? 'Blast radius: ' : '影响半径：',
      rationalePrefix: en ? 'Rationale: ' : '判断依据：',
      rollbackPrefix: en ? 'Rollback plan: ' : '回退方案：',
      engConsumersPrefix: en ? 'Engineering consumers: ' : '工程消费方：',
      claimsPrefix: en ? 'Downstream paper claims: ' : '下游论文主张：',
      chartsPrefix: en ? 'Downstream charts: ' : '下游图表：',
      scriptsPrefix: en ? 'Analysis scripts: ' : '关联分析脚本：',
      listSep: en ? ', ' : '、',
      fallbackBanner: en
        ? 'delivery-brief/1 validation failed · fail-closed fallback to raw Markdown'
        : 'delivery-brief/1 校验未通过 · 已 fail-closed 降级展示原始 Markdown',
      notifyCopiedPr: en ? 'Copied Show-Me external PR body to clipboard' : '已复制 Show-Me 外部 PR 正文到剪贴板',
      notifyCopyPrFallback: en ? 'Clipboard unavailable; copy directly from the delivery brief body' : '未能写入系统剪贴板，请直接从交付摘要正文复制',
      notifyLocatedEvidence: (id: string) => (en ? `Located frozen EvidenceRecord node: ${id}` : `已定位冻结 EvidenceRecord 节点：${id}`),
      notifyEvidencePointer: (id: string) => (en ? `Frozen EvidenceRecord pointer: ${id}` : `冻结 EvidenceRecord 指针：${id}`),
      notifyLocatedChart: (label: string) => (en ? `Located read-only analysis-chart/1 node: ${label}` : `已定位只读 analysis-chart/1 节点：${label}`),
      notifyChartPointer: (ref: string, label: string) => (en ? `Read-only chart pointer ${ref} (${label})` : `只读图表指针 ${ref}（${label}）`),
      notifyOpenedFile: (rel: string) => (en ? `Opened read-only file pointer: ${rel}` : `已打开只读指针文件：${rel}`),
      notifyFileLocation: (rel: string) => (en ? `File located at: ${rel}` : `文件位于：${rel}`),
      notifyFilePointer: (ref: string) => (en ? `Read-only file pointer: ${ref}` : `只读文件指针：${ref}`),
      notifyGenericPointer: (ref: string) => (en ? `Read-only pointer: ${ref}` : `只读指针：${ref}`),
      overviewSignedOff: en ? 'Signed off' : '已签收',
      overviewPending: en ? 'Pending sign-off' : '待签收',
      canvasDragLabel: en ? 'Delivery Brief · Work tier' : '交付证据摘要 · 画布工作档',
    },
  };
}

export function getCollabAndGatesCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  const retroSeverityLabels: Record<RetroSeverity, string> = {
    critical: en ? 'Critical' : '严重',
    high: en ? 'High' : '高',
    medium: en ? 'Medium' : '中',
    low: en ? 'Low' : '低',
  };
  const retroTargetKindLabels: Record<RetroTargetKind, string> = {
    check: en ? 'Brake 1 Guardrail' : '刹车 1 确定性门禁',
    'check-entrypoint': en ? 'Check Entrypoint' : '检查入口',
    agents: 'AGENTS.md',
    'coding-standards': 'CODING_STANDARDS.md',
    glossary: en ? 'GLOSSARY.md' : 'GLOSSARY.md 术语表',
    wiki: en ? 'Workspace Wiki' : '工作区百科',
    skill: en ? 'Skill Doc' : '技能文档',
    'git-hook': en ? 'Local Git Hook' : '本地 Git Hook',
    'ci-config': en ? 'CI Config' : 'CI 配置',
  };
  const paperDraftGateLabels: Record<string, string> = {
    authoritative_evidence: en
      ? 'Authoritative evidence (frozen EvidenceRecord / paper-audits)'
      : '权威证据源（冻结 EvidenceRecord / paper-audits）',
    non_claims_table: en
      ? 'Non-Claims Table'
      : '非主张边界表（Non-Claims Table）',
    internal_draft_redline_header: en
      ? 'Internal draft redline header'
      : '内部草稿红线声明头',
    six_layer_academic_humanizer: en
      ? 'MIT 6-layer academic humanizer (.humanized.md)'
      : 'MIT 六层去 AI 腔（.humanized.md）',
  };

  return {
    wizard: {
      draftTitle: (workItemTitle?: string | null) => (
        en
          ? (workItemTitle ? `Human Wizard: ${workItemTitle}` : 'External Credentials & Environment Wizard')
          : (workItemTitle ? `人工向导：${workItemTitle}` : '外部平台凭证与环境接入向导')
      ),
      draftDescription: en
        ? 'One manual action per step; all secrets are written directly by the host and never enter model context or checkpoint state.'
        : '每步聚焦一项人工操作；所有敏感密钥经宿主直写，不进入模型上下文与断点状态。',
      stepConsoleTitle: en ? 'Issue a project-scoped token in the external console' : '在外部控制台签发项目专用密钥',
      stepConsoleDesc: en
        ? 'Open the external console to generate a least-privilege token (read-only or project-scoped).'
        : '打开外部平台控制台生成最小权限访问密钥（只读或项目受限范围）。',
      stepEnvTitle: en ? 'Write project API key to .env' : '写入项目 API 密钥到 .env',
      stepEnvDesc: en
        ? 'Write directly to workspace .env via host masked input (verifies .gitignore first in Git repos).'
        : '经宿主掩码框直接写入工作区 .env（Git 仓会先校验 .gitignore）。',
      stepVaultTitle: en ? 'Write desktop CredentialVault token' : '写入桌面保险库令牌',
      stepVaultDesc: en
        ? 'Write directly into the OS-encrypted desktop CredentialVault without plaintext disk storage.'
        : '直接写入 OS 加密的桌面端 CredentialVault，不落盘明文。',
      stepParamTitle: en ? 'Enter non-sensitive environment tag' : '填写非敏感环境标识',
      stepParamDesc: en
        ? 'Record the target environment label (non-sensitive params are persisted for checkpoint resume).'
        : '记录当前环境标签（非敏感参数可保存在断点续跑状态中）。',
      stepParamLabel: en ? 'Target environment' : '目标环境',
      stepCutoverTitle: en ? 'Switch to production environment config' : '切换到正式环境配置',
      stepCutoverNote: en
        ? 'This switches the external write target and cannot be auto-rolled back. Confirm read-only connectivity checks have passed.'
        : '该操作会切换外部写入目标且不可自动回滚，请确认已完成只读连通性检查。',
      drawerAriaLabel: en ? 'Human Wizard drawer' : '人工向导抽屉',
      drawerTitle: en ? 'Human Wizard (/wizard)' : '人工向导（/wizard）',
      loadingDef: en ? 'Loading wizard definition…' : '加载向导定义…',
      closeBtn: en ? 'Close' : '关闭',
      loadingProbes: en ? 'Loading Human Wizard and probing local credential keys…' : '正在加载人工向导并实时探查本地凭证键…',
      zeroSecretBadge: en ? 'Zero-secret context · Host direct-write' : '密钥零经手 · 宿主直写',
      archivedScope: (path: string) => (en ? `Archived: ${path}` : `已归档：${path}`),
      runtimeScope: (slug: string) => (en ? `Runtime state: .phytory/runtime/wizards/${slug}/` : `临时运行态：.phytory/runtime/wizards/${slug}/`),
      bashCheckOk: en ? 'template.sh · bash -n passed' : 'template.sh · bash -n 通过',
      hideScriptBtn: en ? 'Hide template.sh' : '收起 template.sh',
      showScriptBtn: en ? 'View template.sh' : '查看 template.sh',
      copyScriptBtn: en ? 'Copy script' : '复制脚本',
      downloadScriptBtn: en ? 'Export .sh' : '导出 .sh',
      archivingBtn: en ? 'Archiving…' : '归档中…',
      archiveBtn: en ? 'Archive to scripts/ for reuse' : '长期复用并归档至 scripts/',
      switchSavedHeading: en ? 'Switch existing wizard (checkpoint resume)' : '切换已有向导（断点续跑）',
      statusAutoSkipped: en ? 'Probed & skipped' : '已探键跳过',
      statusDone: en ? 'Done' : '已完成',
      statusBoundary: en ? 'Boundary Confirmation' : '需边界确认',
      statusPending: en ? 'Pending' : '待完成',
      openExternalBtn: en ? 'Open external console ↗' : '一键打开外部控制台 ↗',
      secretKeyPrefix: en ? 'Key: ' : '键名：',
      secretTargetPrefix: en ? 'Direct target: ' : '直写目标：',
      probeSkipBefore: en ? 'Host live probe confirmed ' : '宿主实时探查确认 ',
      probeSkipSource: (source: string) => (en ? ` (source: ${source})` : `（来源：${source}）`),
      probeSkipAfter: en
        ? ' is already configured and auto-skipped on resume. Re-write below if you need to overwrite it.'
        : ' 已配置，续跑自动跳过。如需覆盖可在下方重新直写。',
      gitignoreBlockedTitle: (envFile: string) => (en ? `Blocked write to ${envFile}` : `已阻断写入 ${envFile}`),
      patchGitignoreBtn: en ? 'Patch .gitignore & retry' : '一键补全 .gitignore 后继续',
      secretPlaceholder: (key: string) => (
        en ? `Enter ${key} (masked, host direct-write only)` : `输入 ${key}（掩码显示，仅宿主直写）`
      ),
      writingSecretBtn: en ? 'Writing…' : '写入中…',
      writeSecretBtn: en ? 'Host direct-write' : '宿主直写',
      receiptBefore: en ? 'Redacted receipt: ' : '脱敏回执：',
      receiptMid: (dest: string, preview: string) => (
        en
          ? ` written directly to ${dest} (${preview}); plaintext never entered chat context or checkpoint state.`
          : ` 已直写至 ${dest}（${preview}），明文未进入对话上下文与断点状态。`
      ),
      saveParamBtn: en ? 'Save parameter' : '保存参数',
      boundaryConfirmTitle: en ? 'Boundary Confirmation (irreversible step)' : '边界确认（不可逆步骤）',
      boundaryConfirmFallback: en
        ? 'Please confirm you have verified the target environment. This action cannot be automatically undone.'
        : '请确认已核对目标环境，该操作不可自动撤销。',
      cancelBtn: en ? 'Cancel' : '取消',
      approveBoundaryBtn: en ? 'Confirm boundary & complete' : '确认边界并完成',
      triggerBoundaryBtn: en ? 'Run irreversible step (requires Boundary Confirmation)' : '执行此不可逆步骤（需边界确认）',
      markCompleteBtn: en ? 'Mark complete' : '标记已完成',
      executorPresetsHeading: en ? 'External executor quick presets' : '外部执行器快捷模板',
      notifyPresetReady: (exec: string) => (
        en ? `Generated ${exec} setup wizard (script passed bash -n)` : `已生成 ${exec} 接入向导（脚本已通过 bash -n 校验）`
      ),
      notifyEnterSecret: (key: string) => (en ? `Please enter a value for ${key}` : `请输入 ${key} 的值`),
      notifySecretWritten: (key: string, preview: string) => (
        en ? `Wrote ${key} directly via host (redacted receipt: ${preview})` : `已通过宿主直写 ${key}（脱敏回执：${preview}）`
      ),
      notifyGitignoreUnconfirmed: (envFile: string) => (
        en ? `Could not verify ${envFile} is ignored in .gitignore` : `未能确认 .gitignore 已忽略 ${envFile}`
      ),
      notifyGitignorePatched: (envFile: string) => (
        en ? `Added ${envFile} to .gitignore` : `已将 ${envFile} 补全到 .gitignore`
      ),
      notifyStepCompleted: en ? 'Step completed and zero-secret resume state updated' : '步骤已完成并更新无密文续跑状态',
      notifyArchived: (path: string) => (
        en ? `Archived reusable script to ${path} (passed bash -n)` : `已归档可复用脚本至 ${path}（已过 bash -n 校验）`
      ),
      notifyCopiedScript: en ? 'Copied bash -n validated template.sh script' : '已复制经 bash -n 校验的 template.sh 脚本',
      notifyDownloadedScript: (slug: string) => (en ? `Exported ${slug}.sh` : `已导出 ${slug}.sh`),
    },
    retro: {
      severityLabels: retroSeverityLabels,
      targetKindLabels: retroTargetKindLabels,
      statusApplied: en ? 'Applied atomically' : '已原子回写',
      statusBoundary: en ? 'Needs Boundary Confirmation' : '需边界确认',
      statusPending: en ? 'Pending selection' : '待勾选',
      notifySelectFirst: en ? 'Select at least 1 retro proposal before applying.' : '请先勾选至少 1 条复盘提案再执行回写。',
      notifyAppliedAll: (n: number) => (
        en
          ? `Applied ${n} retro proposal(s) atomically; unchecked items remain untouched.`
          : `已原子回写 ${n} 条复盘提案；未勾选条目保持未改动。`
      ),
      notifyAppliedPartial: (applied: number, blocked: number) => (
        en
          ? `Applied ${applied} proposal(s); ${blocked} more require extra confirmation before writing.`
          : `已回写 ${applied} 条提案，另有 ${blocked} 条需补充确认后才能写入。`
      ),
      notifyBlocked: (err: string) => (en ? `Write skipped: ${err}` : `未执行写入：${err}`),
      notifyApplyFailed: en ? 'Failed to apply retro proposals' : '复盘提案回写失败',
      notifyBrake1Failed: en ? 'Brake 1 read-only sandbox verification failed' : '刹车 1 只读沙箱校验失败',
      overviewSummary: (total: number, applied: number) => (
        en ? `${total} proposal(s) · ${applied} applied` : `${total} 条提案 · 已回写 ${applied}`
      ),
      badgeFresh: en ? 'Fresh read-only retro' : 'Fresh 只读复盘',
      badgeRedacted: (n: number) => (en ? `${n} redacted` : `日志脱敏 ${n} 处`),
      badgeGitRepo: en ? 'Git repo' : 'Git 仓库',
      badgeNonGit: en ? 'Non-Git dir' : '非 Git 目录',
      artifactPathPrefix: en ? 'Saved: ' : '落盘：',
      policyBeforeChecks: en
        ? 'Atomic writes run only on explicitly checked proposals; mechanical checks default to '
        : '仅对逐条勾选批准的提案执行原子回写；机械性检查优先落盘 ',
      policyBetween: en
        ? ' and run inside Brake 1 read-only sandbox, never silently editing '
        : ' 并接入刹车 1 只读沙箱，绝不静默改写 ',
      policyAfterHooks: en ? ' or global config.' : ' 或全局配置。',
      emptyState: en ? 'This read-only retrospective found no new proposals to persist.' : '本次只读复盘未发现待沉淀的新提案。',
      hideDiffBtn: en ? 'Hide diff' : '收起 diff',
      showDiffBtn: (added: number, removed: number) => (
        en ? `View diff (+${added}/-${removed})` : `查看 diff (+${added}/-${removed})`
      ),
      secondaryConfirmBefore: en
        ? 'Secondary explicit confirmation: allow editing '
        : '二次显式确认：允许修改当前 Git 仓库的 ',
      secondaryConfirmAfter: en ? ' in this Git repo (never modifies global config)' : '（不改动全局配置）',
      nonGitHookBlocked: en
        ? 'Writing local Git hooks or CI configs is blocked in non-Git workspaces.'
        : '非 Git 仓库禁止写入本地 Git Hook 或 CI 配置。',
      glossaryAuthLabel: en ? 'Explicitly authorize revising existing glossary term definition' : '明确授权修订既有术语定义',
      applyingBtn: en ? 'Applying atomically…' : '原子回写中…',
      applyBtn: (checked: number, total: number) => (
        en ? `Apply checked proposals only (${checked}/${total})` : `仅回写已勾选提案（${checked}/${total}）`
      ),
      verifyingBrake1Btn: en ? 'Verifying in sandbox…' : '沙箱校验中…',
      verifyBrake1Btn: en ? 'Dry-run checks in Brake 1 read-only sandbox' : '在刹车 1 只读沙箱试跑门禁',
    },
    handoff: {
      storageArtifact: en ? 'Archived · .phytory/artifacts/handoffs/' : '已归档 · .phytory/artifacts/handoffs/',
      storageRuntime: en ? 'Runtime temp · .phytory/runtime/handoffs/' : '运行态暂存 · .phytory/runtime/handoffs/',
      storageTmpdir: en ? 'Temp dir · $TMPDIR' : '临时目录 · $TMPDIR',
      notifyArchived: (path: string) => (en ? `Archived Handoff Packet to ${path}` : `已归档交接包到 ${path}`),
      notifyArchiveFailed: en ? 'Failed to archive Handoff Packet' : '归档交接包失败',
      notifyContinued: (sessionId: string) => (
        en
          ? `Launched Fresh top-level session (${sessionId}) linked back with a provenance edge.`
          : `已拉起 Fresh 顶层会话（${sessionId}），并用溯源引用边连回原节点。`
      ),
      notifyContinueFailed: en ? 'Failed to launch Fresh session' : '拉起 Fresh 会话失败',
      notifyExported: (path: string) => (en ? `Exported redacted Handoff Packet to ${path}` : `已导出脱敏交接包到 ${path}`),
      notifyExportFailed: en ? 'Failed to export Handoff Packet' : '导出交接包失败',
      notifyCopied: en ? 'Copied redacted Handoff Packet Markdown.' : '已复制脱敏后的交接包 Markdown。',
      notifyCopyFallback: en ? 'Clipboard unavailable; export to $TMPDIR directly instead.' : '剪贴板暂不可用，可直接导出到 $TMPDIR 使用。',
      panelAriaLabel: en ? 'Handoff Packet' : '便携交接包',
      panelTitle: en ? 'Handoff Packet (/handoff)' : '便携交接包（/handoff）',
      redactedCount: (n: number) => (en ? `${n} redacted` : `已脱敏 ${n} 处`),
      collapseBtn: en ? 'Collapse' : '收起',
      fileLabel: en ? 'File: ' : '文件：',
      exportPathLabel: en ? 'Export path: ' : '导出路径：',
      pointersLabel: en ? 'Context pointers: ' : '上下文指针：',
      suggestedSkillsLabel: en ? 'Suggested skills: ' : 'Suggested skills：',
      continuingBtn: en ? 'Launching…' : '拉起中…',
      continueBtn: en ? 'Launch Fresh session in app' : '应用内拉起 Fresh 会话续跑',
      exportingBtn: en ? 'Exporting…' : '导出中…',
      exportBtn: en ? 'Export $TMPDIR' : '导出 $TMPDIR',
      copyMarkdownBtn: en ? 'Copy Markdown' : '复制 Markdown',
      archivingBtn: en ? 'Archiving…' : '归档中…',
      archiveBtn: en ? 'Archive to artifacts/handoffs/' : '归档到 artifacts/handoffs/',
    },
    waitWhat: {
      notifyFailed: en ? 'Plain-language explanation request failed' : '白话解释请求失败',
      ariaLabel: en ? 'Inline plain-language explanation' : '原地白话解释',
      title: en ? 'Plain Explanation (/wait-what)' : '白话解释（/wait-what）',
      zeroSideEffectPill: en ? 'Zero nodes · Zero disk writes' : '不建节点 · 不写盘',
      glossaryPill: en ? 'Aligned with GLOSSARY.md' : '对齐 GLOSSARY.md',
      collapseBtn: en ? 'Collapse' : '收起',
      placeholder: en ? 'Ask about another term (inline explanation, zero disk writes)…' : '再点一个想听懂的词（原地解释，不写盘）…',
      busyBtn: en ? 'Explaining…' : '解释中…',
      submitBtn: en ? 'Explain' : '解释',
    },
    router: {
      contextPointersPrefix: en ? '\n\nContext pointers: ' : '\n\n上下文指针：',
      contextPointersSep: en ? '; ' : '；',
      contextPointersHeading: en ? '## Context Pointers' : '## 上下文指针',
      needBindWorkspaceReason: en
        ? 'Bind a local workspace directory before creating or opening local work items.'
        : '创建或打开本地工作项需要先绑定本地工作区目录。',
      needInitWorkspaceReason: en
        ? 'This workspace has not initialized .phytory/ truth storage yet. Initialize it first.'
        : '当前工作区尚未初始化 .phytory/ 真源目录，请先完成初始化。',
      notifyLocatedWorkItem: (id: string) => (
        en
          ? `Located Work-Item Projection node ${id} and connected a provenance edge.`
          : `已定位工作项投影节点 ${id} 并连出溯源引用边。`
      ),
      notifyCreatedWorkItem: (title: string) => (
        en
          ? `Created work item "${title}" with a non-blocking provenance edge.`
          : `已创建工作项「${title}」并连出非阻塞溯源引用边。`
      ),
      notifySpawnedThought: (skill: string) => (
        en
          ? `Spawned prefilled Thought Node to the right (/${skill}).`
          : `已在右侧派生预填思维节点（/${skill}）。`
      ),
      ariaLabel: en ? 'Phytory Skill router action card' : '禾络技能路由动作卡',
      title: en ? '/ask-phytory Direct Entries' : '/ask-phytory 直达入口',
      entryCount: (n: number) => (en ? `${n} recommended` : `${n} 个推荐方向`),
      roleMethodology: en ? 'Methodology' : '方法论编排',
      roleResearchAction: en ? 'Research Action' : '科研专项',
      busyBtn: en ? 'Working…' : '处理中…',
      disambiguationPrefix: (a: string, b: string) => (
        en ? `Compare /${a} vs /${b}: ` : `辨析 /${a} 与 /${b}：`
      ),
    },
    phaseBoundary: {
      notifyFreshOpened: en
        ? 'Opened a Fresh blank session node (/clear) carrying only essential conclusion pointers.'
        : '已新开空白 Fresh 会话节点（/clear），只保留必要结论指针。',
      handoffTitle: (q: string) => (en ? `Phase Boundary Handoff: ${q}` : `阶段边界交接：${q}`),
      handoffFallbackQuestion: en ? 'Current session' : '当前会话',
      handoffFallbackSummary: en ? 'Phase wrapped up; ready to continue in a fresh window' : '阶段已收口，准备换窗续跑',
      handoffCurrentState: en ? 'Phase boundary reached' : '阶段边界已收口',
      handoffNextStep: en ? 'Continue the next phase in a clean Fresh window' : '在干净的 Fresh 窗口继续下一阶段',
      handoffSourcePointer: en ? 'Source node' : '来源节点',
      handoffWikiPointer: en ? 'Workspace Wiki index' : '工作区百科索引',
      handoffSkillReason: en ? 'Route directly to the next phase entry' : '按下一阶段目标路由直达入口',
      notifyHandoffCreated: (path: string) => (
        en
          ? `Created redacted Handoff Packet (${path}). Launch a Fresh top-level session or export.`
          : `已生成脱敏交接包（${path}），可一键拉起 Fresh 顶层会话或导出。`
      ),
      handoffDraftText: en
        ? '/handoff Generate a Handoff Packet and continue in a Fresh top-level session'
        : '/handoff 生成便携交接包并准备 Fresh 顶层会话续跑',
      notifyHandoffDraftPrefilled: en ? 'Prefilled /handoff draft.' : '已预填 /handoff 交接草稿。',
      subagentPrompt: (nodeId: string) => (
        en
          ? `Run an independent read-only verification and synthesis based on phase findings from node ${nodeId}.`
          : `基于节点 ${nodeId} 的阶段结论执行独立只读核查与资料整理。`
      ),
      notifySubagentDispatched: (jobId: string, status: string) => (
        en
          ? `Queued subagent job ${jobId} in host runner (status: ${status}).`
          : `已将子代理任务 ${jobId} 送入宿主排队器（状态：${status}）。`
      ),
      notifySubagentUnavailable: en
        ? 'Subagent queue unavailable; use a Fresh session to continue instead.'
        : '子代理排队器暂不可用，可改用 Fresh 会话推进。',
      notifyCompactPrefilled: en
        ? 'Prefilled manual /compact (auto-compaction is never triggered mid-phase).'
        : '已预填手动 /compact（阶段中途绝不自动压缩）。',
      ariaLabel: en ? 'Phase Boundary context guidance' : '阶段边界上下文引导',
      heading: en ? 'Phase Boundary Guidance' : '阶段边界引导',
      hintOver: en
        ? 'Context is over the Smart Zone; never truncated or auto-compacted. Switch to "Output Citation" or use /handoff.'
        : '上下文已超区，不会静默切断或自动压缩；建议切至「输出引用」或 /handoff 交接',
      hintWarn: en
        ? 'Approaching the Smart Zone threshold; start a Fresh session or switch to "Output Citation" for the next phase.'
        : '上下文接近预警线，建议新开 Fresh 会话或切至「输出引用」衔接下一阶段',
      hintNormal: en
        ? 'Phase complete. Choose how to carry context into the next phase by priority.'
        : '阶段已收口，可按优先级选择下一阶段上下文方式',
      collapseBtn: en ? 'Collapse' : '收起',
      optionsGroupAriaLabel: en ? 'Phase Boundary 5-option selector' : '阶段边界五选一',
      outputCitationTitle: en
        ? 'Start an output-only follow-up carrying only the final output and artifact pointers, isolating long upstream history'
        : '新建仅引输出草稿，只带入当前节点最终输出与产物指针，隔离上游长会话',
      notifyOutputCitation: en
        ? 'Opened an "Output Citation" follow-up draft isolating upstream session history.'
        : '已新开「仅引输出」追问草稿，隔离上游长会话历史。',
      outputCitationBtn: en ? 'Output Citation' : '输出引用',
    },
    paperDraftGate: {
      gateLabels: paperDraftGateLabels,
      missingEvidenceTitle: en
        ? '/paper-draft Academic Gate: missing authoritative evidence'
        : '/paper-draft 学术门禁：缺少权威证据源',
      missingEvidenceReason: en
        ? 'Missing authoritative evidence: before drafting claim-sensitive sections with /paper-draft, link at least 1 validated frozen EvidenceRecord or research/paper-audits/<slug>.md.'
        : '缺少权威证据源：/paper-draft 起草主张敏感章节前，必须至少连线 1 份已校验冻结 EvidenceRecord 或 research/paper-audits/<slug>.md。',
    },
    domainReceipts: {
      notifyNoWorkspace: en ? 'No local workspace bound; cannot open file' : '未绑定本地工作区，无法打开文件',
      notifyOpenedFile: (path: string) => (en ? `Requested opening file: ${path}` : `已请求打开文件：${path}`),
      notifyOpenExternally: (path: string) => (en ? `Open in external editor: ${path}` : `请在外部编辑器打开：${path}`),
      conflictBadge: en ? 'Conflict hard-blocked' : '冲突已硬拦截',
      conflictTitleSupersede: en
        ? 'Proposal conflicts with an accepted ADR; write blocked'
        : '提案与现行 ADR 冲突，已阻止写盘',
      conflictTitleRevision: en
        ? 'Proposal modifies an existing glossary term; write blocked'
        : '提案修改既有术语定义，已阻止写盘',
      conflictExistingTerm: (term: string, def: string) => (
        en ? ` — existing term "${term}": ${def}` : ` — 已有术语「${term}」：${def}`
      ),
      conflictExistingAdr: (title: string, status: string) => (
        en ? ` — active ADR "${title}" (${status})` : ` — 现行 ADR「${title}」（${status}）`
      ),
      authorizingBtn: en ? 'Authorizing & writing…' : '授权落盘中…',
      authorizeSupersedeBtn: en
        ? 'Explicitly authorize new superseding ADR (marks old ADR superseded)'
        : '明确授权新建取代 ADR（同步标旧 ADR 为 superseded）',
      authorizeRevisionBtn: en
        ? 'Explicitly authorize revising existing term & write'
        : '明确授权修订已有术语并落盘',
      dismissConflictBtn: en ? 'Do not write' : '暂不写入',
      pillUndone: en ? 'Undone' : '已撤回',
      pillAdr: en ? 'ADR written' : 'ADR 已落盘',
      pillGlossary: en ? 'Glossary updated' : '术语表已更新',
      hideDiffBtn: en ? 'Hide diff' : '收起 diff',
      showDiffBtn: en ? 'View diff' : '查看 diff',
      undoingBtn: en ? 'Undoing…' : '撤回中…',
      undoBtn: en ? 'Undo' : '一键撤回',
      openFileBtn: en ? 'Open file' : '打开文件',
      secondaryUpdatedPrefix: en ? ' · also updated ' : ' · 同步更新 ',
      diffCounts: (added: number, removed: number) => (en ? ` (+${added} / -${removed})` : `（+${added} / -${removed}）`),
    },
    inlineQa: {
      roundHeading: (idx: number) => (en ? `Round ${idx} inline Q&A` : `第 ${idx} 轮内联问答`),
      adoptingBtn: en ? 'Applying…' : '采纳中…',
      adoptRecommendedBtn: en ? 'Adopt recommended for this round' : '按推荐采纳本轮',
      recommendedPrefix: en ? 'Recommended: ' : '推荐：',
      listSep: en ? ', ' : '、',
      proposedGlossary: (term: string) => (en ? `Proposed term: ${term}` : `拟沉淀术语：${term}`),
      proposedAdr: (title: string) => (en ? `Proposed ADR: ${title}` : `拟记录 ADR：${title}`),
      recommendedTag: en ? 'Recommended' : '推荐',
      customLabel: en ? 'Additional notes (optional)' : '自由补充（可选）',
      customPlaceholder: en
        ? 'Optional constraints, exact numbers, or alternative approach…'
        : '可补充限制条件、具体数值或替代方案…',
      cancelRoundBtn: en ? 'Cancel round' : '取消本轮',
      submittingBtn: en ? 'Submitting…' : '提交中…',
      submitRoundBtn: en ? 'Submit answers' : '提交本轮回复',
      ariaLabel: en ? 'Multi-turn structured Q&A' : '多轮结构化问答',
      decidedStripHeading: (count: number) => (en ? `Decided points (${count} round${count === 1 ? '' : 's'})` : `已决要点（${count} 轮）`),
      openDrawerBtn: en ? 'Read in right drawer' : '右侧抽屉精读',
      drawerEmpty: en ? 'No multi-turn Q&A records for this node yet.' : '当前节点暂无多轮问答记录。',
      drawerRoundTitle: (idx: number) => (en ? `Round ${idx}` : `第 ${idx} 轮`),
      statusRecorded: en ? 'Recorded' : '已记录',
      statusCancelled: en ? 'Cancelled' : '已取消',
      statusOpen: en ? 'Awaiting reply' : '待回答',
      drawerRecPrefix: en ? 'Recommended: ' : '推荐项：',
      drawerRecRationale: (r: string) => (en ? ` (${r})` : `（${r}）`),
      drawerAnswerPrefix: en ? 'Decision: ' : '已选结论：',
      drawerCustomPrefix: (text: string) => (en ? `Note: ${text}` : `补充：${text}`),
      drawerAnswerSep: en ? '; ' : '；',
      drawerSkipped: en ? 'Skipped' : '跳过此题',
      drawerUnanswered: en ? 'Not answered yet' : '尚未作答',
    },
  };
}

export function getWorkspaceDialogCopy(locale: WorkbenchLocale = 'zh') {
  const en = locale === 'en';
  return {
    relocate: {
      notifyRelocated: (path: string) => (en ? `Relocated Reference Source: @${path}` : `已重新定位引用资料：@${path}`),
      notifyRestored: (path: string) => (en ? `Original path is available again: @${path}` : `原路径已恢复可用：@${path}`),
      errorStillMissing: (path: string) => (
        en
          ? `Original path @${path} is still missing. Select a new location below.`
          : `原路径 @${path} 仍不存在，请从下方选择新位置。`
      ),
      errorVerifyFailed: en ? 'Could not verify path; please try again later.' : '未能完成路径校验，请稍后重试。',
      notifyReplaced: (name: string) => (en ? `Re-imported and replaced Reference Source: ${name}` : `已重新导入并替换引用资料：${name}`),
      currentPathLabel: en ? 'Original path: ' : '原路径：',
      checkingBtn: en ? 'Checking…' : '检查中…',
      recheckBtn: en ? 'Recheck original path' : '重新检查原路径',
      unboundHint: en
        ? 'This canvas is not bound to a local workspace yet. Bind a workspace before choosing a target file path.'
        : '当前画布尚未绑定本地工作区，请先绑定工作区后再选择目标文件路径。',
      bindReason: en
        ? 'Bind a local workspace to relocate Reference Source paths or sync imported copies.'
        : '绑定本地工作区后，可重新定位引用资料路径或同步导入副本。',
      bindWorkspaceBtn: en ? 'Bind local workspace' : '绑定本地工作区',
      searchLabel: en ? 'Search workspace files or enter a new relative path' : '搜索工作区文件或输入新相对路径',
      placeholderFolder: en ? 'e.g. experiments/run-02' : '例如：experiments/run-02',
      placeholderFile: en ? 'e.g. docs/updated-report.md' : '例如：docs/updated-report.md',
      searchingHint: en ? 'Searching workspace files…' : '正在搜索工作区文件…',
      resultsAriaLabel: en ? 'Matching workspace files' : '匹配的工作区文件',
      kindDirectory: en ? 'Dir' : '目录',
      kindFile: en ? 'File' : '文件',
      noMatchesHint: en
        ? 'No matching workspace files. Enter a relative path directly or try another keyword.'
        : '未匹配到工作区文件，可直接输入相对路径或换个关键词搜索。',
      savingBtn: en ? 'Validating & saving…' : '校验并保存中…',
      confirmBtn: en ? 'Confirm & relocate' : '确认并重新定位',
      replacingBtn: en ? 'Replacing…' : '替换中…',
      replaceFileBtn: en ? 'Re-import replacement file' : '重新导入替换文件',
      cancelBtn: en ? 'Cancel' : '取消',
      dialogTitle: en ? 'Relocate Reference Source path' : '重新定位引用资料路径',
      dialogCloseAria: en ? 'Close relocate dialog' : '关闭重新定位窗口',
      dialogCloseBtn: en ? 'Close' : '关闭',
      dialogDescBefore: en
        ? 'The original file may have moved, been renamed, or belong to another workspace. Picking a valid path restores the '
        : '原件可能已移动、重命名或位于其他工作区。重新选择有效路径后将立即恢复 ',
      dialogDescAfter: en
        ? ' reference and refreshes its file fingerprint.'
        : ' 引用并刷新文件指纹。',
    },
    convention: {
      title: (wsTitle: string) => (
        en ? `Workspace "${wsTitle}" Shared Conventions` : `工作区「${wsTitle}」共享约定`
      ),
      scopeDesc: en
        ? 'Shared across canvases · injected as a turn snapshot, isolated from scientific evidence'
        : '跨画布共享 · 提交对话时快照注入，与科研存证隔离',
      closeBtn: en ? 'Close' : '关闭',
      fieldLabel: en ? 'Research standards & output conventions' : '研究口径与输出规范',
      textareaAriaLabel: en ? 'Workspace shared convention content' : '工作区共享约定内容',
      placeholder: en
        ? 'Record data definitions, terminology rules, and output standards shared across this workspace… (Enter to save, Shift+Enter for newline)'
        : '记录该工作区跨画布共享的数据口径、术语约定与输出要求…（Enter 保存，Shift+Enter 换行）',
      draftSaveError: en
        ? 'Draft cannot be saved in this browser; save the convention before leaving.'
        : '草稿无法保存在本浏览器，请先保存约定再离开',
      statusSaved: (version: number) => (en ? `Saved · v${version}` : `已保存 · 第 ${version} 版`),
      statusUnsaved: en ? 'Not saved yet' : '尚未保存约定',
      cancelBtn: en ? 'Cancel' : '取消',
      savingBtn: en ? 'Saving…' : '保存中…',
      saveBtn: en ? 'Save conventions' : '保存约定',
    },
    init: {
      errorCannotCreate: en
        ? 'Direct workspace creation is not supported in this runtime. Add a local directory from the left workspace sidebar first.'
        : '当前运行环境暂不支持直接创建工作区，请先在左侧工作区栏添加本地目录。',
      defaultCanvasTitle: en ? 'Default Canvas' : '默认画布',
      notifyCreatedWithInit: (title: string) => (
        en
          ? `Created and loaded default workspace "${title}" with .phytory/ initialized`
          : `已建立并加载默认工作区「${title}」，同时初始化 .phytory/ 目录`
      ),
      notifyCreatedOnly: (title: string) => (
        en ? `Created and loaded default workspace "${title}"` : `已建立并加载默认工作区「${title}」`
      ),
      notifySwitchedWithInit: en
        ? 'Switched workspace view and initialized .phytory/ and .gitignore'
        : '已切换工作区视角并初始化 .phytory/ 目录与 .gitignore',
      notifySwitchedOnly: en ? 'Switched workspace view' : '已切换工作区视角',
      notifyBoundWithInit: en
        ? 'Bound local workspace and initialized .phytory/ and .gitignore'
        : '已绑定本地工作区并初始化 .phytory/ 目录与 .gitignore',
      notifyBoundOnly: en ? 'Bound local workspace' : '已绑定本地工作区',
      titleSetup: en ? 'Set up default local workspace' : '建立默认本地工作区',
      titleBind: en ? 'Bind & initialize local workspace' : '绑定并初始化本地工作区',
      tabsAriaLabel: en ? 'Workspace setup method' : '工作区建立方式',
      tabCreate: en ? 'Create local folder' : '新建本地目录',
      tabExisting: en ? 'Choose existing folder' : '选择已有目录',
      nameLabel: en ? 'Workspace name' : '工作区名称',
      locationLabel: en ? 'Parent folder' : '存放位置',
      changeLocationBtn: en ? 'Change…' : '更改位置',
      targetDirPreview: (path: string) => (en ? `Target folder: ${path}` : `目标目录：${path}`),
      existingPathLabel: en ? 'Local workspace path' : '本地工作区路径',
      existingPathPlaceholder: en
        ? 'Enter an absolute local directory path, or click Browse'
        : '输入本地目录绝对路径，或点击右侧选择',
      browseDirBtn: en ? 'Browse…' : '选择目录…',
      switchToBindBtn: en ? 'Choose from existing workspaces instead' : '改为从已有工作区列表中选择',
      selectWorkspaceLabel: en ? 'Select local workspace directory' : '选择本地工作区目录',
      workspaceOptionLabel: (title: string, pathOrId: string) => (
        en ? `${title} (${pathOrId})` : `${title}（${pathOrId}）`
      ),
      switchToSetupBtn: en ? '+ Create or select another local folder' : '+ 新建或选择其他本地目录',
      initPhytoryBefore: en ? 'Also initialize ' : '同时初始化 ',
      initPhytoryBetween: en ? ' directory and ' : ' 目录与 ',
      initPhytoryHelp: en
        ? 'Enables triage, specs, slices, and file watching right away; uncheck if using an existing Git repo you prefer not to touch yet.'
        : '开启后可立即使用接诊、立题、切片与文件监听；选择既有 Git 仓库且暂不想写入目录时可取消勾选。',
      dismissSetupBtn: en ? 'Skip for now, explore freely' : '暂不建立，先自由探索',
      dismissBindBtn: en ? 'Skip for now (keep exploring)' : '暂不绑定（继续自由探索）',
      busyBtn: en ? 'Working…' : '处理中…',
      confirmSetupBtn: en ? 'Create & set as default workspace' : '建立并设为默认工作区',
      confirmBindWithInitBtn: en ? 'Bind & initialize .phytory/' : '绑定并初始化 .phytory/',
      confirmBindOnlyBtn: en ? 'Bind workspace' : '绑定工作区',
    },
  };
}
