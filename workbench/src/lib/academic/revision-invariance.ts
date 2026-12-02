/**
 * ADR 0038 (Phase 2) — Pure post-revision fact-invariance comparator,
 * `PeerReviewChecklistCard` prompt compilers (revision & perspective fork),
 * state key helper, and upstream baseline resolver.
 *
 * Any added, removed, or modified numeric token, DOI, or audit field
 * (`verdict`, `claim_level`, `export_tier`) sets `ok: false` so changes
 * are never silently passed.
 */
import { buildCanvasContextTopology } from '../canvas-context-topology.ts';
import { formatDshFileMention } from '../materials/mention.ts';
import type { WorkbenchEdge, WorkbenchNode } from '../model.ts';
import type {
  PaperReviewItemDecision,
  PaperReviewPayload,
  ReviewDimension,
  ReviewSeverity,
} from './contracts.ts';

export interface ChangedNumberDiff {
  token: string;
  beforeCount: number;
  afterCount: number;
}

export interface ChangedDoiDiff {
  doi: string;
  status: 'added' | 'removed';
}

export type AuditInvarianceField = 'verdict' | 'claim_level' | 'export_tier';

export interface ChangedAuditFieldDiff {
  field: AuditInvarianceField;
  before?: string;
  after?: string;
}

export interface RevisionInvarianceResult {
  ok: boolean;
  checkedAt: string;
  changedNumbers: ChangedNumberDiff[];
  changedDois: ChangedDoiDiff[];
  changedAuditFields: ChangedAuditFieldDiff[];
  acknowledged?: boolean;
  summary: string;
}

export interface RevisionBaseline {
  beforeText: string;
  draftPath?: string;
  auditText?: string;
  reviewNodeId?: string;
}

export const REVIEW_DIMENSION_META: Record<
  ReviewDimension,
  { label: string; shortLabel: string; description: string }
> = {
  evidence_boundary: {
    label: '证据与主张边界',
    shortLabel: '证据边界',
    description: '核查科学主张与上游 Evidence record / 审计边界及引文分级的一致性',
  },
  methods_stats: {
    label: '方法与统计可复现',
    shortLabel: '方法统计',
    description: '核查样本量、统计检验、多重校正、效应量与可复现细节',
  },
  narrative_structure: {
    label: '叙事结构与逻辑',
    shortLabel: '叙事结构',
    description: '核查问题→缺口→方法→结果→讨论/局限的逻辑闭环',
  },
  prose_humanizer: {
    label: '学术表达与去 AI 腔',
    shortLabel: '表达去AI腔',
    description: '核查 AI 痕迹词、长破折号、冗长从句并保留合法学术谨慎措辞',
  },
};

export const ALL_REVIEW_DIMENSIONS: readonly ReviewDimension[] = [
  'evidence_boundary',
  'methods_stats',
  'narrative_structure',
  'prose_humanizer',
];

const SEVERITY_LABEL: Record<ReviewSeverity, string> = {
  major: 'Major',
  minor: 'Minor',
  polish: 'Polish',
};

const AUDIT_FIELDS: readonly AuditInvarianceField[] = [
  'verdict',
  'claim_level',
  'export_tier',
];

const DOI_RE = /\b10\.\d{4,9}\/[^\s,;)\]"'<>]+/gi;
const P_VALUE_RE = /\bp\s*(<=|>=|<|>|=|≤|≥)\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/gi;
const SAMPLE_SIZE_RE = /\bn\s*=\s*(\d+(?:,\d{3})*)/gi;
const SCI_TIMES_TEN_RE = /(?<![A-Za-z0-9_.])(\d+(?:\.\d+)?)\s*[×xX*]\s*10\s*\^\s*([+-]?\d+)/g;
const GENERAL_NUMBER_RE = /(?<![A-Za-z0-9_.])(?:(?<=^|[\s([{:;,=<>≤≥])([-+]))?(\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?)(%?)/g;

const AUDIT_FIELD_RE =
  /(?:["'`*]*)(verdict|claim_level|export_tier)(?:["'`*]*)\s*(?::|：|=)\s*(?:["'`]*)([A-Za-z0-9_./-]+)(?:["'`]*)/gi;

function cleanDoi(raw: string): string {
  return raw.replace(/[.,;:!?]+$/, '').toLowerCase();
}

function maskSpan(text: string, start: number, length: number): string {
  return `${text.slice(0, start)}${' '.repeat(length)}${text.slice(start + length)}`;
}

function extractDoisAndMask(text: string): { dois: Set<string>; masked: string } {
  const dois = new Set<string>();
  let masked = text;
  const matches = [...text.matchAll(DOI_RE)];
  for (const match of matches) {
    const raw = match[0];
    const start = match.index ?? -1;
    if (start < 0) continue;
    const cleaned = cleanDoi(raw);
    if (cleaned) dois.add(cleaned);
    masked = maskSpan(masked, start, raw.length);
  }
  return { dois, masked };
}

function normalizeComparator(op: string): string {
  if (op === '≤') return '<=';
  if (op === '≥') return '>=';
  return op;
}

function bumpToken(map: Map<string, number>, token: string): void {
  map.set(token, (map.get(token) ?? 0) + 1);
}

function extractNumericTokenCounts(maskedText: string): Map<string, number> {
  const counts = new Map<string, number>();
  let working = maskedText;

  // 1. p-value expressions (e.g. "p < 0.01", "P = 1.2e-5")
  for (const match of working.matchAll(P_VALUE_RE)) {
    const start = match.index ?? -1;
    if (start < 0) continue;
    const op = normalizeComparator(match[1]);
    const val = match[2].toLowerCase();
    bumpToken(counts, `p${op}${val}`);
    working = maskSpan(working, start, match[0].length);
  }

  // 2. sample size expressions (e.g. "n = 48", "N=1,200")
  for (const match of working.matchAll(SAMPLE_SIZE_RE)) {
    const start = match.index ?? -1;
    if (start < 0) continue;
    const val = match[1].replaceAll(',', '');
    bumpToken(counts, `n=${val}`);
    working = maskSpan(working, start, match[0].length);
  }

  // 3. explicit "a × 10^b" scientific notation
  for (const match of working.matchAll(SCI_TIMES_TEN_RE)) {
    const start = match.index ?? -1;
    if (start < 0) continue;
    const mantissa = match[1];
    const exp = match[2];
    bumpToken(counts, `${mantissa}e${exp}`);
    working = maskSpan(working, start, match[0].length);
  }

  // 4. remaining integers, decimals, percentages, and e-notation numbers
  for (const match of working.matchAll(GENERAL_NUMBER_RE)) {
    const sign = match[1] === '-' ? '-' : '';
    const digits = match[2].replaceAll(',', '').toLowerCase();
    const pct = match[3] ?? '';
    bumpToken(counts, `${sign}${digits}${pct}`);
  }

  return counts;
}

function extractAuditFields(text: string): Partial<Record<AuditInvarianceField, string>> {
  const result: Partial<Record<AuditInvarianceField, string>> = {};
  for (const match of text.matchAll(AUDIT_FIELD_RE)) {
    const field = match[1].toLowerCase() as AuditInvarianceField;
    const value = match[2].trim().replace(/[.,;:!?]+$/, '');
    if (value && result[field] === undefined) {
      result[field] = value;
    }
  }
  return result;
}

/**
 * Pure fact-invariance comparator between pre-revision (`beforeText`) and
 * post-revision (`afterText`) text, optionally cross-checked against an
 * authoritative audit text (`auditText`).
 */
export function compareRevisionInvariance(input: {
  beforeText: string;
  afterText: string;
  auditText?: string;
  checkedAt?: string;
}): RevisionInvarianceResult {
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const before = extractDoisAndMask(input.beforeText);
  const after = extractDoisAndMask(input.afterText);

  // 1. Numeric token multiset comparison
  const beforeNums = extractNumericTokenCounts(before.masked);
  const afterNums = extractNumericTokenCounts(after.masked);
  const allNumTokens = Array.from(new Set([...beforeNums.keys(), ...afterNums.keys()])).sort();
  const changedNumbers: ChangedNumberDiff[] = [];
  for (const token of allNumTokens) {
    const beforeCount = beforeNums.get(token) ?? 0;
    const afterCount = afterNums.get(token) ?? 0;
    if (beforeCount !== afterCount) {
      changedNumbers.push({ token, beforeCount, afterCount });
    }
  }

  // 2. DOI set comparison
  const changedDois: ChangedDoiDiff[] = [];
  for (const doi of Array.from(before.dois).sort()) {
    if (!after.dois.has(doi)) {
      changedDois.push({ doi, status: 'removed' });
    }
  }
  for (const doi of Array.from(after.dois).sort()) {
    if (!before.dois.has(doi)) {
      changedDois.push({ doi, status: 'added' });
    }
  }

  // 3. Audit fields (`verdict`, `claim_level`, `export_tier`) comparison
  const beforeAudit = extractAuditFields(input.beforeText);
  const afterAudit = extractAuditFields(input.afterText);
  const refAudit = input.auditText ? extractAuditFields(input.auditText) : {};
  const changedAuditFields: ChangedAuditFieldDiff[] = [];

  for (const field of AUDIT_FIELDS) {
    const bVal = beforeAudit[field];
    const aVal = afterAudit[field];
    const rVal = refAudit[field];

    if (bVal !== undefined && aVal !== bVal) {
      changedAuditFields.push({
        field,
        before: rVal ?? bVal,
        ...(aVal !== undefined ? { after: aVal } : {}),
      });
    } else if (rVal !== undefined && aVal !== undefined && aVal !== rVal) {
      changedAuditFields.push({
        field,
        before: rVal,
        after: aVal,
      });
    } else if (bVal === undefined && rVal === undefined && aVal !== undefined) {
      changedAuditFields.push({
        field,
        after: aVal,
      });
    }
  }

  const ok =
    changedNumbers.length === 0
    && changedDois.length === 0
    && changedAuditFields.length === 0;

  let summary: string;
  if (ok) {
    summary = '事实不变性核对通过：修订前后数字、DOI 与审计字段无变动。';
  } else {
    const parts: string[] = [];
    if (changedNumbers.length > 0) parts.push(`${changedNumbers.length} 项数字/统计值变动`);
    if (changedDois.length > 0) parts.push(`${changedDois.length} 项 DOI 变动`);
    if (changedAuditFields.length > 0) parts.push(`${changedAuditFields.length} 项审计字段变动`);
    summary = `检测到事实差异（${parts.join('，')}），请人工核对确认。`;
  }

  return {
    ok,
    checkedAt,
    changedNumbers,
    changedDois,
    changedAuditFields,
    summary,
  };
}

/** Deterministic state key for persisting per-card review item decisions on a canvas node. */
export function paperReviewStateKey(
  payload: Pick<PaperReviewPayload, 'draft_path'> | Record<string, unknown>,
  index: number,
): string {
  const draftPath = typeof payload.draft_path === 'string' && payload.draft_path.trim()
    ? payload.draft_path.trim()
    : 'review';
  return `${index}:${draftPath}`;
}

/**
 * Compiles all non-pending reviewer item decisions (`accept`, `partial` + note,
 * `reject` + reason) into a structured downstream revision prompt requiring a
 * `Reviewer Point → Exact Change → Evidence/Citation` table and strictly
 * forbidding silent changes to numbers, DOIs, `verdict`, or `claim_level`.
 */
export function compilePeerReviewRevisionPrompt(
  payload: PaperReviewPayload,
  decisionsById: Readonly<Record<string, PaperReviewItemDecision>>,
): string {
  const decided: Array<{
    item: PaperReviewPayload['items'][number];
    decision: 'accept' | 'partial' | 'reject';
    note?: string;
  }> = [];

  for (const item of payload.items) {
    const entry = decisionsById[item.id];
    if (!entry || entry.decision === 'pending') continue;
    if (entry.decision === 'accept' || entry.decision === 'partial' || entry.decision === 'reject') {
      const trimmedNote = entry.note?.trim();
      decided.push({
        item,
        decision: entry.decision,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
    }
  }

  if (decided.length === 0) {
    throw new Error('请至少对 1 条审稿意见做出决策（采纳、部分采纳或驳回）后再创建修订节点');
  }

  const draftMention = formatDshFileMention(payload.draft_path, false);
  const auditMention = payload.audit_source_path
    ? formatDshFileMention(payload.audit_source_path, false)
    : null;

  const decisionLabel = (d: 'accept' | 'partial' | 'reject') =>
    d === 'accept' ? '采纳' : d === 'partial' ? '部分采纳' : '驳回';

  const lines: string[] = [
    `请根据以下已勾选的 ${decided.length} 条审稿决策修订论文内部草稿 ${draftMention}：`,
    ...(auditMention ? [`关联权威审计源：${auditMention}`] : []),
    '',
    '## 已确认的审稿决策清单',
    '',
  ];

  decided.forEach(({ item, decision, note }, idx) => {
    const dimLabel = REVIEW_DIMENSION_META[item.dimension].label;
    const boundaryTag = item.claim_boundary_flag ? ' · [主张边界告警]' : '';
    lines.push(
      `${idx + 1}. [${item.id}] 【${decisionLabel(decision)}】(${dimLabel} · ${SEVERITY_LABEL[item.severity]}${boundaryTag}) @ ${item.location}`,
    );
    lines.push(`   - 审稿问题：${item.issue}`);
    lines.push(`   - 审稿建议：${item.suggestion}`);
    if (decision === 'partial') {
      lines.push(`   - 作者批注（部分采纳口径）：${note ?? '按最小必要范围修订'}`);
    } else if (decision === 'reject') {
      lines.push(`   - 驳回理由（保留原表述）：${note ?? '经作者复核保留原表述，请在对照表中注明理由'}`);
    } else if (note) {
      lines.push(`   - 补充说明：${note}`);
    }
  });

  lines.push(
    '',
    '## 修订输出与事实不变性要求',
    '1. 必须在回复与修订说明中给出逐点对照表：`Reviewer Point → Exact Change → Evidence/Citation`（含驳回项的保留理由）。',
    '2. **严禁静默改动**原文中的任何数字、样本量、统计值、DOI，以及关联审计的 `verdict`、`claim_level` 与 `export_tier`；若确有纠错需要，必须在对照表中显式说明来源。',
    '3. 保留顶部内部草稿红线标识：`内部草稿 · 非 manuscript_export · 对外使用前须真实博士后/课题负责人（PI）复核`，严禁调用 `submit_answer` 或写入 `/api/human-records`。',
  );

  return lines.join('\n');
}

/**
 * Compiles a focused single-dimension read-only `/paper-review` prompt intended
 * for a native `sessions.fork` deep-review branch.
 */
export function compilePerspectiveForkPrompt(
  payload: Pick<PaperReviewPayload, 'draft_path'> & { audit_source_path?: string },
  dimension: ReviewDimension,
): string {
  const meta = REVIEW_DIMENSION_META[dimension];
  const draftMention = formatDshFileMention(payload.draft_path, false);
  const auditMention = payload.audit_source_path
    ? formatDshFileMention(payload.audit_source_path, false)
    : null;

  const lines = [
    `/paper-review 请以单一视角 \`${dimension}\`（${meta.label}）对 ${draftMention} 执行只读分叉深审：`,
    ...(auditMention ? [`关联权威审计源：${auditMention}`] : []),
    `- 审稿范围：仅聚焦 \`review_scope: "${dimension}"\`（${meta.description}），逐段定位精确章节/段落/行号。`,
    '- 严格只读（`read_only: true`）：绝不修改原始草稿文件，落盘单视角审稿备忘录并调用 `emit_paper_review` 输出 `paper-review/1`。',
  ];
  return lines.join('\n');
}

function previewTextOfNode(node: WorkbenchNode): string {
  if (node.data.response.trim()) return node.data.response;
  const preview = node.data.materialPreview as { text?: unknown; excerpt?: unknown; summary?: unknown } | undefined;
  if (preview && typeof preview === 'object') {
    for (const candidate of [preview.text, preview.excerpt, preview.summary]) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate;
    }
  }
  return '';
}

function hasAuditKeywords(text: string): boolean {
  return /\b(?:verdict|claim_level|export_tier)\b/i.test(text);
}

/**
 * Resolves the pre-revision baseline text (and optional audit text) from the
 * canvas graph when spawning a downstream revision node from a review card.
 */
export function resolveRevisionBaseline(input: {
  reviewNodeId: string;
  payload: PaperReviewPayload;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
}): RevisionBaseline | undefined {
  const { reviewNodeId, payload, nodes, edges } = input;
  const topology = buildCanvasContextTopology(nodes, edges);
  const byId = topology.nodeById;
  const incomingOf = (targetId: string): WorkbenchNode[] => {
    const ids = new Set<string>();
    for (const edge of topology.getIncomingContextEdges(targetId)) {
      ids.add(edge.source);
    }
    const targetNode = byId.get(targetId);
    for (const srcId of targetNode?.data.questionDraft?.sourceNodeIds ?? []) {
      ids.add(srcId);
    }
    return [...ids]
      .map(id => byId.get(id))
      .filter((node): node is WorkbenchNode => Boolean(node && !node.data.archived));
  };

  const directUpstream = incomingOf(reviewNodeId);

  // Locate beforeText: prefer upstream draft node or matching workspace file card
  let draftNode: WorkbenchNode | undefined =
    directUpstream.find(node => node.data.workspacePath === payload.draft_path && previewTextOfNode(node) !== '')
    ?? directUpstream.find(node => node.data.kind === 'thought' && node.data.response.trim() !== '')
    ?? directUpstream.find(node => previewTextOfNode(node) !== '')
    ?? nodes.find(
      node =>
        !node.data.archived
        && node.id !== reviewNodeId
        && (node.data.workspacePath === payload.draft_path
          || (node.data.academicArtifacts ?? []).some(a => a.workspace_path === payload.draft_path))
        && previewTextOfNode(node) !== '',
    );

  // If still not found, check 2nd-hop ancestors of reviewNodeId
  if (!draftNode) {
    for (const parent of directUpstream) {
      const grand = incomingOf(parent.id).find(node => previewTextOfNode(node) !== '');
      if (grand) {
        draftNode = grand;
        break;
      }
    }
  }

  const beforeText = draftNode ? previewTextOfNode(draftNode) : '';
  if (!beforeText.trim()) return undefined;

  // Locate optional auditText from upstream of reviewNodeId or draftNode
  const auditCandidates: WorkbenchNode[] = [
    ...directUpstream,
    ...(draftNode ? incomingOf(draftNode.id) : []),
    ...nodes.filter(
      node =>
        !node.data.archived
        && payload.audit_source_path
        && node.data.workspacePath === payload.audit_source_path,
    ),
  ];

  const auditParts: string[] = [];
  const seenAuditIds = new Set<string>();
  for (const candidate of auditCandidates) {
    if (seenAuditIds.has(candidate.id)) continue;
    seenAuditIds.add(candidate.id);
    if (payload.audit_source_path && candidate.data.workspacePath === payload.audit_source_path) {
      const text = previewTextOfNode(candidate);
      if (text) auditParts.push(text);
      continue;
    }
    if (candidate.data.record) {
      auditParts.push(JSON.stringify(candidate.data.record));
    }
    const text = previewTextOfNode(candidate);
    if (text && hasAuditKeywords(text)) {
      auditParts.push(text);
    }
  }

  const auditText = auditParts.length > 0 ? auditParts.join('\n') : undefined;

  return {
    beforeText,
    draftPath: payload.draft_path,
    ...(auditText ? { auditText } : {}),
    reviewNodeId,
  };
}

/** Fail-closed parser for persisted `node.data.revisionInvarianceCheck` records. */
export function parseRevisionInvarianceCheck(raw: unknown): RevisionInvarianceResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.ok !== 'boolean' || typeof rec.checkedAt !== 'string' || typeof rec.summary !== 'string') {
    return null;
  }
  if (!Array.isArray(rec.changedNumbers) || !Array.isArray(rec.changedDois) || !Array.isArray(rec.changedAuditFields)) {
    return null;
  }

  const changedNumbers: ChangedNumberDiff[] = [];
  for (const entry of rec.changedNumbers) {
    if (!entry || typeof entry !== 'object') return null;
    const item = entry as Record<string, unknown>;
    if (typeof item.token !== 'string' || typeof item.beforeCount !== 'number' || typeof item.afterCount !== 'number') {
      return null;
    }
    changedNumbers.push({ token: item.token, beforeCount: item.beforeCount, afterCount: item.afterCount });
  }

  const changedDois: ChangedDoiDiff[] = [];
  for (const entry of rec.changedDois) {
    if (!entry || typeof entry !== 'object') return null;
    const item = entry as Record<string, unknown>;
    if (typeof item.doi !== 'string' || (item.status !== 'added' && item.status !== 'removed')) {
      return null;
    }
    changedDois.push({ doi: item.doi, status: item.status });
  }

  const changedAuditFields: ChangedAuditFieldDiff[] = [];
  for (const entry of rec.changedAuditFields) {
    if (!entry || typeof entry !== 'object') return null;
    const item = entry as Record<string, unknown>;
    if (item.field !== 'verdict' && item.field !== 'claim_level' && item.field !== 'export_tier') {
      return null;
    }
    if (item.before !== undefined && typeof item.before !== 'string') return null;
    if (item.after !== undefined && typeof item.after !== 'string') return null;
    changedAuditFields.push({
      field: item.field,
      ...(item.before !== undefined ? { before: item.before } : {}),
      ...(item.after !== undefined ? { after: item.after } : {}),
    });
  }

  return {
    ok: rec.ok,
    checkedAt: rec.checkedAt,
    changedNumbers,
    changedDois,
    changedAuditFields,
    ...(rec.acknowledged === true ? { acknowledged: true } : {}),
    summary: rec.summary,
  };
}
