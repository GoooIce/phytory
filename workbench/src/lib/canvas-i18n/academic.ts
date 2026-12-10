/**
 * Bilingual (`zh` / `en`) localization helpers and dictionary for academic specialty
 * surfaces (citation audit, peer review checklists, revision invariance, author briefs).
 */
import type { WorkbenchLocale } from "../settings.ts";
import { pickLocale } from "../canvas-i18n.ts";
import type {
  CitationAuditStatus,
  PaperReviewPayload,
  ReviewDecisionState,
  ReviewDimension,
} from "../academic/contracts.ts";
import {
  ABSTRACT_ONLY_RISK_TAG,
  RETRACTED_RISK_TAG,
  UNVERIFIED_RISK_TAG,
} from "../academic/contracts.ts";
import {
  REVIEW_DIMENSION_META,
  type RevisionInvarianceResult,
} from "../academic/revision-invariance.ts";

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
