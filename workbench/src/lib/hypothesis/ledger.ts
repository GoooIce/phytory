import { BRAND } from '../brand.ts';
// Phase 3 hypothesis-ledger projections. These read the read-only dataset API
// response; they never recompute a verdict, a statistic or a quality score.

import type { EvidenceHypothesisRef } from '../evidence/types.ts';
import { composeQuestion } from '../research.ts';

export type HypothesisStatus = 'supported' | 'refuted' | 'inconclusive' | 'not_run' | 'unknown';

/**
 * Ticket 03: whether the current revision's latest primary run carries a
 * family-corrected q. `raw_p_only` means a p/p_emp is recorded but q is not;
 * `not_recorded` means neither is readable. Never a 0 and never a guess.
 */
export type QStatus = 'family_corrected' | 'raw_p_only' | 'not_recorded';

export type ThresholdProvenance = 'pre_registered' | 'post_hoc' | 'not_recorded';
/** Interpret for display without changing the original decision spec. */
export function thresholdProvenance(value: unknown): ThresholdProvenance {
  return value === 'pre_registered' || value === 'post_hoc' ? value : 'not_recorded';
}
export const THRESHOLD_PROVENANCE_TEXT: Record<ThresholdProvenance, string> = {
  pre_registered: '预注册', post_hoc: '事后确定', not_recorded: '未记录',
};

export const HYPOTHESIS_STATUS_TEXT: Record<HypothesisStatus, string> = {
  supported: '支持',
  refuted: '反驳',
  inconclusive: '证据不足',
  not_run: '未运行',
  unknown: '状态不可读',
};

export const HYPOTHESIS_STATUS_SHAPE: Record<HypothesisStatus, string> = {
  supported: '●',
  refuted: '✕',
  inconclusive: '?',
  not_run: '○',
  unknown: '!',
};

export type ResearchLabState = 'installed' | 'not_installed' | 'broken' | 'unknown';

/**
 * The fixed condition vocabulary. `paired_response` is a per-feature `nn−ln`
 * difference, not an `ln` level, so the two never share a label: no view, copy
 * string or print may say both conditions hold for one hypothesis, and the raw
 * registry token is never printed bare. It lives here, beside the status words,
 * because every projection and every renderer imports it from one place.
 */
export type ConditionKind = 'ln_level' | 'nn_level' | 'response_difference' | 'not_recorded';

export interface ConditionShape {
  kind: ConditionKind;
  label: string;
  hatched: boolean;
}

export function conditionShape(condition: string | null | undefined): ConditionShape {
  if (condition === 'ln') return { kind: 'ln_level', label: 'ln level', hatched: false };
  if (condition === 'nn') return { kind: 'nn_level', label: 'nn level', hatched: false };
  if (condition === 'paired_response') {
    return { kind: 'response_difference', label: 'ln→nn response difference', hatched: true };
  }
  return { kind: 'not_recorded', label: 'not_recorded', hatched: false };
}

export interface HypothesisStatusInput {
  status?: string | null;
  status_error?: string | null;
}

export function hypothesisStatus(item: HypothesisStatusInput): HypothesisStatus {
  if (item.status_error) return 'unknown';
  if (item.status === 'proposed') return 'not_run';
  if (item.status === 'supported' || item.status === 'refuted'
    || item.status === 'inconclusive' || item.status === 'not_run') {
    return item.status;
  }
  return 'unknown';
}

/**
 * The list item's q status, fail-closed: an absent or unreadable value is
 * `not_recorded`, never an implicit family correction.
 */
export function itemQStatus(item: { q_status?: QStatus | null }): QStatus {
  if (item.q_status === 'family_corrected' || item.q_status === 'raw_p_only') return item.q_status;
  return 'not_recorded';
}

export interface HypothesisPairEndpoint {
  type?: string | null;
  id?: string | null;
  label?: string | null;
}

export interface HypothesisPair {
  src?: HypothesisPairEndpoint | null;
  dst?: HypothesisPairEndpoint | null;
}

export interface HypothesisListItem extends HypothesisStatusInput {
  hypothesis_id: string;
  title?: string | null;
  claim?: string | null;
  current_revision?: number | null;
  latest_decided_revision?: number | null;
  latest_decided_status?: string | null;
  dataset_version?: string | null;
  condition?: string | null;
  pair?: HypothesisPair | null;
  created_at?: string | null;
  updated_at?: string | null;
  // Ticket 02 server projection: the current revision's primary decision, so
  // the pair unit can show the floor without a detail round-trip. Nullable
  // (never 0, never a guessed value) when the revision does not record it.
  floor?: number | null;
  threshold_provenance?: string | null;
  min_n?: number | null;
  primary_task?: string | null;
  split?: string | null;
  // Ticket 03 server projection: the current revision's latest primary run
  // carries a q, a raw p only, or no readable statistic at all.
  q_status?: QStatus | null;
}

export interface HypothesisListResponse {
  dataset_version: string | null;
  scope: 'current' | 'all';
  filter: Record<string, unknown>;
  total: number;
  limit: number;
  offset: number;
  dataset_versions: string[];
  items: HypothesisListItem[];
}

/**
 * Ticket 05: the metabolite endpoint of the pair, projected by the detail
 * endpoint. `classified` is the registry `metabolite.classified` flag and is
 * null when the pair has no metabolite side (never assumed true). The
 * annotations are the metabolite table's external annotations: context only,
 * never evidence, a sort key or an export field.
 */
export interface HypothesisIdentityAnnotations {
  super_class?: string | null;
  class?: string | null;
  sub_class?: string | null;
}

export interface HypothesisIdentity {
  entity_type?: string | null;
  entity_id?: string | null;
  label?: string | null;
  classified?: boolean | null;
  annotations?: HypothesisIdentityAnnotations | null;
}

/**
 * Ticket 07: the five-hop provenance source and the rediscovery version state,
 * projected by the detail endpoint. A hop is `recorded` with the id that
 * recorded it, `not_recorded` when nothing did, or `not_applicable` when the
 * chain never had that step (an RSI or seed batch has no search run). The
 * payload never carries a completeness count.
 */
export interface HypothesisProvenanceHop {
  hop?: string | null;
  status?: string | null;
  ref?: string | null;
}

export interface HypothesisProvenanceSourceRef {
  run_id?: string | null;
  selection_id?: string | null;
  cycle_id?: string | null;
  application_id?: string | null;
  selected_revision?: number | null;
}

export interface HypothesisProvenanceVersion {
  dataset_version?: string | null;
  /** `not_run | no_change | reversed | vanished | unresolvable`; never `stable`. */
  rediscovery?: string | null;
  rediscovery_id?: string | null;
  from_version?: string | null;
  to_version?: string | null;
}

export interface HypothesisProvenance {
  source?: string | null;
  source_ref?: HypothesisProvenanceSourceRef | null;
  hops?: HypothesisProvenanceHop[] | null;
  version?: HypothesisProvenanceVersion | null;
}

export interface HypothesisRevisionView {
  revision: number;
  claim?: string | null;
  decision_rule?: string | null;
  decision_spec?: Record<string, any>;
  alternatives?: unknown[];
  evidence?: unknown[];
  contributions?: string[];
  quality?: Record<string, any>;
  author?: string | null;
  created_at?: string | null;
  derived_status?: string | null;
  derived_status_source?: string;
  changed_from_previous?: boolean | null;
  changed_source?: 'recorded' | 'derived' | 'none';
  diff?: Record<string, any> | null;
}

export interface HypothesisDetail {
  dataset_version?: string | null;
  hypothesis: HypothesisListItem & {
    uncertainty?: string | null;
    stored_status?: string | null;
    current_revision?: number | null;
    created_at?: string | null;
    updated_at?: string | null;
    quality?: Record<string, any>;
  };
  pair?: HypothesisPair | null;
  /** Ticket 05: the metabolite endpoint of the pair and its registry annotations. */
  identity?: HypothesisIdentity | null;
  /** Ticket 07: the five-hop source and the rediscovery version state. */
  provenance?: HypothesisProvenance | null;
  condition?: string | null;
  dataset_relation?: 'current' | 'older' | 'unknown';
  current_revision?: HypothesisRevisionView | null;
  revisions?: HypothesisRevisionView[];
  criteria?: Record<string, any>;
  decision_rule?: { text?: string | null; author?: string | null; note?: string | null };
  revision_comparison?: { from: number; to: number; diff: Record<string, any> } | null;
  alternatives?: Array<Record<string, any>>;
  evidence?: Array<Record<string, any>>;
  family_q?: Record<string, any> | null;
  investigations?: Array<Record<string, any>>;
  credit?: { summary?: Array<Record<string, any>>; entries?: Array<Record<string, any>> };
  rediscovery?: Array<Record<string, any>>;
  data_integrity?: Array<Record<string, any>>;
  missing_current_revision?: boolean;
}

export interface DefensePayload {
  ok?: boolean;
  hypothesis_id?: string;
  revision?: number;
  source?: string;
  labels?: {
    claim_level?: string | null;
    claim_scope?: string | null;
    evidence_level?: string | null;
    cross_condition_status?: string | null;
  } | null;
  rediscovery?: {
    rediscovered: number | null;
    vanished: number | null;
    reversed: number | null;
    selected: number | null;
  } | null;
}

export interface ResearchLabStatus {
  preset?: string;
  installed: boolean | null;
  broken: string | null;
  checked_at?: string;
  reason?: string;
}

export function researchLabState(status: ResearchLabStatus | null | undefined): ResearchLabState {
  if (!status) return 'unknown';
  if (status.broken !== null && status.broken !== undefined) return 'broken';
  if (status.installed === true) return 'installed';
  if (status.installed === false) return 'not_installed';
  return 'unknown';
}

export interface HypothesisPillOptions {
  fixture?: boolean;
  /** The ledger's current revision, when known; the pill keeps the linked rN. */
  currentRevision?: number | null;
  resolverMatch?: 'linked' | 'none' | 'ambiguous';
  resolvedId?: string | null;
  resolvedRevision?: number | null;
  resolvedStatus?: string | null;
}

export interface HypothesisPillView {
  text: string;
  clickable: boolean;
  status: HypothesisStatus;
  /** The evidence links an older revision than the ledger's current one. */
  staleRevision: boolean;
}

function statusWord(value: string | null | undefined): string {
  return HYPOTHESIS_STATUS_TEXT[hypothesisStatus({ status: value, status_error: null })];
}

function linkedPill(
  id: string,
  revision: number | null | undefined,
  status: string | null | undefined,
  options: HypothesisPillOptions,
  current: boolean,
): HypothesisPillView {
  const word = statusWord(status);
  const revisionText = revision === null || revision === undefined ? 'not_recorded' : String(revision);
  return {
    text: `假设 ${id} · r${revisionText} · ${word}${current ? '（当前）' : ''}`,
    clickable: true,
    status: hypothesisStatus({ status, status_error: null }),
    staleRevision: !current && revision !== null && revision !== undefined
      && options.currentRevision !== null && options.currentRevision !== undefined
      && options.currentRevision > revision,
  };
}

/**
 * One compact provenance pill. "未关联假设" is a link state, not a hypothesis
 * verdict; "未运行" is a hypothesis that exists but has no current verdict.
 */
export function hypothesisPill(
  hypothesis: EvidenceHypothesisRef | null | undefined,
  options: HypothesisPillOptions = {},
): HypothesisPillView {
  if (options.fixture === true) {
    return { text: '离线样例 · 未关联假设', clickable: false, status: 'unknown', staleRevision: false };
  }
  if (hypothesis && hypothesis.id) {
    if (hypothesis.status === undefined || hypothesis.status === null) {
      return {
        text: `假设 ${hypothesis.id} · r${hypothesis.revision ?? 'not_recorded'} · 状态未记录`,
        clickable: true,
        status: 'unknown',
        staleRevision: false,
      };
    }
    return linkedPill(hypothesis.id, hypothesis.revision, hypothesis.status, options, false);
  }
  if (options.resolverMatch === 'ambiguous') {
    return { text: '未确定关联假设', clickable: true, status: 'unknown', staleRevision: false };
  }
  if (options.resolverMatch === 'none') {
    return { text: '未关联假设（该数据集版本/条件）', clickable: false, status: 'unknown', staleRevision: false };
  }
  if (options.resolverMatch === 'linked' && options.resolvedId) {
    return linkedPill(options.resolvedId, options.resolvedRevision, options.resolvedStatus, options, true);
  }
  return { text: '未关联假设', clickable: false, status: 'unknown', staleRevision: false };
}

function firstSentence(value: string | null | undefined): string {
  if (typeof value !== 'string' || value.trim() === '') return 'not_recorded';
  const text = value.trim();
  const at = text.indexOf('。');
  return at >= 0 ? text.slice(0, at + 1) : text;
}

function record(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : 'not_recorded';
}

export function copyHypothesisReference(detail: HypothesisDetail): string {
  const hypothesis = detail.hypothesis;
  const revision = detail.current_revision?.revision ?? hypothesis.current_revision;
  const status = statusWord(hypothesis.status);
  return `${BRAND.displayName} 假设 ${hypothesis.hypothesis_id} r${revision ?? 'not_recorded'}：`
    + `${firstSentence(hypothesis.claim)} · ${conditionShape(detail.condition).label} · `
    + `${record(hypothesis.dataset_version)} · ${status}`;
}

function primaryOf(detail: HypothesisDetail): Record<string, any> {
  const spec = detail.current_revision?.decision_spec ?? {};
  const primary = spec.primary;
  return primary && typeof primary === 'object' ? primary : {};
}

/**
 * The verification question for a hypothesis, in the research start's own
 * wording. Returns null when the pair or the condition is missing, so the
 * caller can disable the action instead of composing a question the registry
 * could not answer.
 */
export function verificationQuestion(
  source: { pair?: HypothesisPair | null; condition?: string | null },
): string | null {
  const src = source.pair?.src;
  const dst = source.pair?.dst;
  const condition = source.condition;
  if (src === null || src === undefined || dst === null || dst === undefined) return null;
  if (typeof src.id !== 'string' || typeof src.type !== 'string') return null;
  if (typeof dst.id !== 'string' || typeof dst.type !== 'string') return null;
  if (condition !== 'ln' && condition !== 'nn' && condition !== 'paired_response') return null;
  return composeQuestion({
    mode: 'pair',
    src: { type: src.type, id: src.id, label: src.label ?? null },
    dst: { type: dst.type, id: dst.id, label: dst.label ?? null },
    condition,
    direction: 'both',
  });
}

/**
 * The proposer prefill: it asks Research Lab to draft one revision for this
 * hypothesis through `pipeline.hypotheses propose`, and to stop before applying
 * it. Writing r+1 is the human's second, explicit step.
 */
export function proposalPrompt(detail: HypothesisDetail): string {
  const hypothesis = detail.hypothesis;
  const id = hypothesis.hypothesis_id ?? 'not_recorded';
  const revision = detail.current_revision?.revision ?? hypothesis.current_revision ?? 'not_recorded';
  const status = hypothesis.status ?? 'not_recorded';
  return [
    '你是 Research Lab 的研究操作员。请为下面这个假设起草一次修订（r+1）。',
    '',
    `假设：${id}`,
    `Revision：r${revision}`,
    `当前状态：${status}`,
    `Claim：${record(hypothesis.claim)}`,
    '',
    `步骤：先运行 \`.venv/bin/python -m pipeline.hypotheses propose --hypothesis-id ${id}\`（不要加 --apply），`,
    '把确定性校验的结果和报告路径贴出来；如果我确认，再加 --apply 写入 r+1。',
    '不要手改 registry，不要调整 dev gate。被拒绝的提议保持被拒绝。',
  ].join('\n');
}

/**
 * Prepare a bounded evaluation handoff. The CLI's default propose batch
 * contains multiple demo candidates and evaluate reads all pending cycles.
 */
export function rsiCyclePrompt(skillVersion: string | null, harnessVersion: string | null): string {
  return [
    '非权重 RSI 评估草稿 · 供 Research Lab 核对后发送',
    '',
    `账本策略版本：skill ${skillVersion ?? '未读到'}，harness ${harnessVersion ?? '未读到'}。请核对实际基线与固定 dev gate。`,
    '',
    '请按 research-loop skill 提出一条单维 patch，只改 skill 或 harness policy 之一。确认会话具备仓库和流水线权限，且可以只登记、评估这条候选后，再使用固定 dev gate 评估。',
    '如果当前会话只能咨询，或无法限定到这条候选，保留为草稿，并明确说明本轮尚未执行。',
    '若完成评估，请附上实际 diff、门禁回执与判定理由，停在 accept / apply 之前，等待人工确认。',
  ].join('\n');
}

/**
 * The Research Lab prefill. It is a prompt only: it never sends, never writes
 * the registry and never applies a policy. Missing fields stay `not_recorded`.
 */
export function researchLabPrompt(detail: HypothesisDetail): string {
  const hypothesis = detail.hypothesis;
  const primary = primaryOf(detail);
  const decision = primary.decision && typeof primary.decision === 'object' ? primary.decision : {};
  const specText = Object.keys(primary).length > 0 ? JSON.stringify(primary) : 'not_recorded';
  return [
    '你是 Research Lab 的复核者。请使用 research-loop skill 复核下面的假设在当前数据上的判定，并报告是否改判；不要自动写 registry，不要 apply policy，只复核并给出理由。',
    '',
    `假设：${hypothesis.hypothesis_id}`,
    `Revision：r${detail.current_revision?.revision ?? hypothesis.current_revision ?? 'not_recorded'}`,
    `标题：${record(hypothesis.title)}`,
    `Claim：${record(hypothesis.claim)}`,
    `Uncertainty：${record(hypothesis.uncertainty)}`,
    `Primary task：${record(primary.task_type)}`,
    `Decision spec：${specText}`,
    `阈值：alpha=${decision.alpha ?? 'not_recorded'}；direction=${decision.direction ?? 'not_recorded'}；`
      + `min_effect=${decision.min_effect ?? 'not_recorded'}；min_n=${decision.min_n ?? 'not_recorded'}`,
    `当前状态：${HYPOTHESIS_STATUS_TEXT[hypothesisStatus(hypothesis)]}（${hypothesis.status ?? 'not_recorded'}）`,
    `Condition：${record(detail.condition)}`,
    `Dataset：${record(detail.dataset_version)}`,
    `Decision rule 原文：${record(detail.decision_rule?.text)}`,
  ].join('\n');
}
