// Ported from vendor/thoughtdag/src/lib/evidence/record.ts at ThoughtDAG 0.5.22
// (MIT). Keep this the single evidence projection: the canvas, index,
// inspector and compare views all read it.

import type {
  EvidenceAttempt,
  EvidenceDiffEntry,
  EvidenceHypothesisRef,
  EvidenceKind,
  EvidenceProvenance,
  EvidenceQueryDirection,
  EvidenceRecord,
  EvidenceRelationDirection,
  EvidenceSearched,
  EvidenceStats,
  EvidenceValidation,
} from './types.ts';
import { validateFigureSpec } from '../figures/spec.ts';

/** The subset of a runner tool call this projection needs. Kept local so the
 *  evidence layer does not depend on the adapter's runner types. */
export interface EvidenceTool {
  name: string;
  result: string;
  call?: string;
  isError?: boolean;
}

export interface EvidenceSource {
  sessionId?: string;
  itemIds?: string[];
  /** 1-based turn index inside the source session. */
  turn?: number;
  /** Non-turn branch identity (a delegated subagent run); outranks `turn`
   *  because sibling branches can share the parent turn. */
  branch?: string;
  /** Canvas node id, a last-resort identity when no turn/branch/item id was
   *  recorded (direct projections, older adapters). */
  nodeId?: string;
  /** ISO time the turn completed; shown as the specimen's capture time. */
  at?: string;
}

const RAW_LIMIT = 12_000;
const MODULE_STABILITY_TOOL = 'query_module_stability';
const NEIGHBORHOOD_TOOL = 'query_neighborhood';
const DIFF_LIMIT = 40;

export const BOUNDARY_STATEMENT = '观测性关联，非因果；箭头仅表示查询方向。';

/** The one closed status vocabulary the UI renders; English tokens remain
 *  tooltip/export values. */
const STATUS_WORD: Record<string, string> = {
  available: '已计算',
  supported: '支持',
  stable: '稳定',
  pass: '通过',
  current: '当前',
  normal: '正常',
  validated: '已验证',
  repaired: '已修复',
  not_run: '未运行',
  not_found: '未找到',
  not_computed: '未计算',
  not_recorded: '未记录',
  unknown: '未知',
  failed: '失败',
  unstable: '不稳定',
  inconclusive: '证据不足',
  refuted: '反驳',
  fail: '未通过',
  stale: '已过期',
};

export function statusWord(status?: string | null): string {
  if (!status) return '未记录';
  return STATUS_WORD[status] ?? status;
}

/** The live module-stability envelope is still a validated `tool_result`;
 *  the wrapper carries the payload the panel renders. */
function moduleStabilityData(answer: Record<string, any>): Record<string, any> | undefined {
  const data = answer?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const payload = data.module_stability;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  return data;
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function clip(value: string): string {
  if (value.length <= RAW_LIMIT) return value;
  return `${value.slice(0, RAW_LIMIT)}\n…[truncated, ${value.length} chars total]`;
}

/** The audit copy is bounded. recordFromAnswer copies narration and caveats
 * from the complete result before this clipped string is stored. */
export function isClippedEvidenceRaw(value: string): boolean {
  return /^\n…\[truncated, \d+ chars total\]$/.test(value.slice(RAW_LIMIT));
}

export function fmtValue(value: unknown, digits = 3): string {
  if (value === null || value === undefined || value === '') return 'not_recorded';
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  if (Number.isInteger(number)) return String(number);
  if (number !== 0 && Math.abs(number) < 0.001) return number.toExponential(2);
  return String(Number(number.toPrecision(digits)));
}

/** Numbers on an evidence card keep four decimals (or an explicit Δ) so two
 *  distinct estimates never collapse into the same three-digit value. */
export function fmtStat(value: unknown): string {
  return fmtValue(value, 4);
}

function numOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function directionOf(value: unknown): '+' | '-' | null {
  if (value === '+' || value === 'positive') return '+';
  if (value === '-' || value === 'negative') return '-';
  return null;
}

export interface StatLabel {
  label: string;
  symbol: string | null;
  note?: string;
}

/** One mapping for every surface. An unknown stat keeps its wire name; it
 *  never inherits Spearman's ρ. */
export function statLabel(statName: string | null | undefined): StatLabel {
  switch (statName) {
    case 'spearman_rho':
      return { label: 'Spearman ρ', symbol: 'ρ' };
    case 'lmm_beta':
      return { label: 'LMM β', symbol: 'β', note: '每剂量（allele letters 为占位符）' };
    case 'kme':
      return { label: 'kME', symbol: 'kME', note: '模块成员度，不是两两相关' };
    case 'bootstrap_indirect':
      return { label: '间接效应（bootstrap）', symbol: 'indirect', note: '中介间接效应，不是 ρ' };
    default:
      return { label: statName || 'not_recorded', symbol: null };
  }
}

export function effectDirectionWord(stats?: EvidenceStats | null): string {
  if (!stats || !stats.direction) return '方向未记录';
  const positive = stats.direction === '+';
  switch (stats.statName) {
    case 'lmm_beta':
      return positive ? '正向等位基因效应' : '负向等位基因效应';
    case 'kme':
      return positive ? '正模块成员度' : '负模块成员度';
    case 'bootstrap_indirect':
      return positive ? '正向间接效应' : '负向间接效应';
    default:
      return positive ? '正关联' : '负关联';
  }
}

export function confidenceOf(source: Record<string, any> | undefined | null): EvidenceStats['confidence'] {
  const block = source?.confidence;
  if (isRecord(block)) {
    const level = block.level;
    if (level === 'normal' || level === 'degraded' || level === 'unknown') {
      return {
        level,
        reasons: Array.isArray(block.reasons)
          ? block.reasons.filter((reason): reason is string => typeof reason === 'string')
          : [],
      };
    }
  }
  return { level: 'unknown', reasons: ['confidence_not_recorded'] };
}

export function confidenceWord(level: EvidenceStats['confidence']['level']): string {
  return level === 'normal' ? '统计置信度正常' : level === 'degraded' ? '统计置信度降级' : '统计置信度未计算';
}

export const CONFIDENCE_REASON_LABEL: Record<string, string> = {
  n_eff_below_100: '有效样本量 < 100',
  uncorrected_p: 'p 未校正',
  single_condition_only: '仅单条件',
  low_prevalence: '低流行率',
  confidence_not_recorded: 'API 未返回 confidence',
  report_snapshot: '报告快照，未逐边计算 confidence',
};

export function confidenceReasons(stats?: EvidenceStats | null): string[] {
  if (!stats) return [];
  return stats.confidence.reasons.map((reason) => CONFIDENCE_REASON_LABEL[reason] ?? reason);
}

interface StatsOptions {
  q?: number | null;
  family?: EvidenceStats['family'];
  ci?: EvidenceStats['ci'];
  nDenominator?: number | null;
  estimate?: number | null;
  statName?: string;
  method?: string | null;
}

/** Project one wire edge (serialize_edge) into the UI's only stats block. */
export function statsFromEdge(edge: Record<string, any> | undefined, options: StatsOptions = {}): EvidenceStats | undefined {
  if (!isRecord(edge)) return undefined;
  const evidence = isRecord(edge.evidence) ? edge.evidence : {};
  const statName = options.statName ?? strOrNull(evidence.stat_name) ?? 'unknown';
  const mediation = isRecord(edge.mediation) ? edge.mediation : undefined;
  const ci = options.ci
    ?? (mediation && (mediation.indirect_ci_low != null || mediation.indirect_ci_high != null)
      ? { low: numOrNull(mediation.indirect_ci_low), high: numOrNull(mediation.indirect_ci_high) }
      : (evidence.ci_low != null || evidence.ci_high != null
        ? { low: numOrNull(evidence.ci_low), high: numOrNull(evidence.ci_high) }
        : null));
  return {
    statName,
    estimate: options.estimate !== undefined ? options.estimate : numOrNull(evidence.stat_value),
    direction: directionOf(evidence.direction),
    nEff: numOrNull(evidence.n_eff),
    nDenominator: options.nDenominator ?? null,
    pRaw: numOrNull(evidence.p_raw),
    pAdj: numOrNull(evidence.p_adj),
    q: options.q ?? null,
    family: options.family ?? null,
    ci,
    method: options.method ?? strOrNull(evidence.method),
    fdrLayer: strOrNull(evidence.fdr_layer),
    analysisId: strOrNull(evidence.analysis_id),
    confidence: confidenceOf(edge),
  };
}

/** Null p_adj sorts last everywhere; one comparator keeps the collection's
 *  primary row and the displayed order in agreement. */
export function comparePAdjValues(av: number | null | undefined, bv: number | null | undefined): number {
  if (av === null || av === undefined) return bv === null || bv === undefined ? 0 : 1;
  if (bv === null || bv === undefined) return -1;
  return av - bv;
}

function byPAdj(a: Record<string, any>, b: Record<string, any>): number {
  return comparePAdjValues(numOrNull(a?.evidence?.p_adj), numOrNull(b?.evidence?.p_adj));
}

function familyBlockOf(payload: Record<string, any>): EvidenceStats['family'] {
  const family = isRecord(payload.family) ? payload.family : {};
  return {
    unit: family.family_size != null ? '假设家族（BH）' : undefined,
    size: numOrNull(family.family_size),
    batch: strOrNull(family.q_batch),
    outcome: strOrNull(family.q_outcome),
  };
}

function bundleStats(payload: Record<string, any>): EvidenceStats | undefined {
  const direct = isRecord(payload.direct) ? payload.direct : {};
  const edges = Array.isArray(direct.edges) ? direct.edges.filter(isRecord) : [];
  const top = [...edges].sort(byPAdj)[0];
  if (!top) return undefined;
  const family = isRecord(payload.family) ? payload.family : {};
  return statsFromEdge(top, {
    q: numOrNull(family.q_value),
    family: familyBlockOf(payload),
  });
}

function moduleStats(payload: Record<string, any>): EvidenceStats | undefined {
  if (payload.scope === 'module') {
    const rate = numOrNull(payload.stable_rate);
    return {
      statName: 'stable_rate',
      estimate: rate,
      direction: null,
      nEff: numOrNull(payload.tested),
      nDenominator: null,
      pRaw: null,
      pAdj: null,
      q: Array.isArray(payload.q_range) ? numOrNull(payload.q_range[1]) : null,
      family: {
        unit: strOrNull(payload.family_unit) ?? 'condition × module',
        size: numOrNull(payload.family_size),
        batch: null,
        outcome: null,
      },
      ci: null,
      method: 'kinship split（discovery/holdout）',
      fdrLayer: 'BH',
      analysisId: payload.dataset_version ? `module_stability:${payload.dataset_version}` : null,
      confidence: { level: 'unknown', reasons: ['report_snapshot'] },
    };
  }
  const holdout = numOrNull(payload.holdout_rho);
  const discovery = numOrNull(payload.discovery_rho);
  const hasCi = payload.ci_low != null || payload.ci_high != null;
  return {
    statName: 'spearman_rho',
    estimate: holdout ?? discovery,
    direction: (holdout ?? discovery) === null
      ? null
      : ((holdout ?? discovery)! >= 0 ? '+' : '-'),
    nEff: numOrNull(payload.n_holdout),
    nDenominator: null,
    pRaw: numOrNull(payload.holdout_p),
    pAdj: null,
    q: numOrNull(payload.q_value),
    family: {
      unit: strOrNull(payload.family_unit) ?? 'condition × module',
      size: null,
      batch: null,
      outcome: null,
    },
    ci: hasCi ? { low: numOrNull(payload.ci_low), high: numOrNull(payload.ci_high) } : null,
    method: 'Spearman + kinship split（discovery/holdout）',
    fdrLayer: 'BH',
    analysisId: null,
    confidence: { level: 'unknown', reasons: ['report_snapshot'] },
  };
}

function relationEdgeOf(relation: unknown): Record<string, any> | undefined {
  if (!isRecord(relation)) return undefined;
  return isRecord(relation.edge) ? relation.edge : undefined;
}

function sortedRelations(payload: Record<string, any>): Record<string, any>[] {
  const relations = Array.isArray(payload.relations) ? payload.relations : [];
  return [...relations].sort((a, b) => byPAdj(relationEdgeOf(a) ?? {}, relationEdgeOf(b) ?? {}));
}

function relationsStats(payload: Record<string, any>, kind: EvidenceKind): EvidenceStats | undefined {
  if (kind === 'entity_neighborhood') {
    const relations = Array.isArray(payload.relations) ? payload.relations : [];
    const sorted = [...relations].sort((a, b) => comparePAdjValues(a?.stats?.pAdj, b?.stats?.pAdj));
    return sorted[0]?.stats;
  }
  const top = sortedRelations(payload)[0];
  return top ? statsFromEdge(relationEdgeOf(top)) : undefined;
}

function statsForRecord(payload: Record<string, any>, kind: EvidenceKind): EvidenceStats | undefined {
  if (kind === 'evidence_bundle') return bundleStats(payload);
  if (kind === 'entity_relations' || kind === 'entity_neighborhood') return relationsStats(payload, kind);
  if (kind === 'module_stability') return moduleStats(payload);
  return undefined;
}

function relationCondition(answer: Record<string, any>): string | null {
  const first = Array.isArray(answer.relations) ? answer.relations[0] : undefined;
  const edge = relationEdgeOf(first);
  return strOrNull(edge?.evidence?.condition);
}

function neighborhoodData(answer: Record<string, any>): Record<string, any> | undefined {
  const data = answer?.data;
  if (!isRecord(data)) return undefined;
  if (!isRecord(data.root)) return undefined;
  if (!Array.isArray(data.edges)) return undefined;
  return data;
}

function traceParams(answer: Record<string, any>, tool: string): Record<string, any> | undefined {
  const trace = Array.isArray(answer.tool_trace) ? answer.tool_trace : [];
  const entry = trace.find((item) => isRecord(item) && item.tool === tool);
  return entry && isRecord(entry.params) ? entry.params : undefined;
}

function sameEntity(a: Record<string, any> | undefined, b: Record<string, any> | undefined): boolean {
  return !!a && !!b && a.type === b.type && a.id === b.id;
}

function relationDirection(
  root: Record<string, any>,
  edge: Record<string, any>,
): EvidenceRelationDirection {
  if (sameEntity(root, edge.src)) return 'out';
  if (sameEntity(root, edge.dst)) return 'in';
  return 'indirect';
}

function normalizeNeighborhood(answer: Record<string, any>): Record<string, any> {
  const data = neighborhoodData(answer)!;
  const root = data.root as Record<string, any>;
  const params = traceParams(answer, NEIGHBORHOOD_TOOL);
  const edges = (data.edges as unknown[]).filter(isRecord);
  const relations = edges.map((edge) => ({
    edgeId: strOrNull(edge.edge_id),
    edgeType: strOrNull(edge.edge_type),
    hop: numOrNull(edge.hop) ?? 1,
    direction: relationDirection(root, edge),
    src: isRecord(edge.src) ? edge.src : undefined,
    dst: isRecord(edge.dst) ? edge.dst : undefined,
    condition: strOrNull(edge.evidence?.condition),
    stats: statsFromEdge(edge),
  }));
  return {
    root,
    direction: 'both' as EvidenceQueryDirection,
    hops: numOrNull(data.hops) ?? 1,
    totalEdges: numOrNull(data.total_edges) ?? relations.length,
    returnedEdges: relations.length,
    truncated: data.truncated === true,
    limit: numOrNull(params?.limit),
    offset: null,
    relations,
  };
}

function searchedOf(kind: EvidenceKind, payload: Record<string, any>, answer: Record<string, any>): EvidenceSearched | undefined {
  if (kind === 'entity_relations') {
    const relations = Array.isArray(payload.relations) ? payload.relations : [];
    const edgeTypes = relations
      .map((relation) => relationEdgeOf(relation)?.dst?.type)
      .filter((type): type is string => typeof type === 'string');
    const params = traceParams(answer, 'query_edges');
    return {
      direction: 'out',
      modalities: [...new Set([payload.entity?.type, ...edgeTypes].filter((type): type is string => typeof type === 'string'))],
      // These are selected published relations, not query_edges return counts.
      // Native matched/returned counts require the separately bound readback.
      total: null,
      returned: null,
      limit: numOrNull(params?.limit),
      offset: numOrNull(params?.offset),
    };
  }
  if (kind === 'entity_neighborhood') {
    const root = payload.root ?? {};
    const relations = Array.isArray(payload.relations) ? payload.relations : [];
    const modalities = new Set<string>();
    if (typeof root.type === 'string') modalities.add(root.type);
    for (const relation of relations) {
      for (const side of [relation.src, relation.dst]) {
        if (typeof side?.type === 'string') modalities.add(side.type);
      }
    }
    return {
      direction: 'both',
      modalities: [...modalities],
      total: numOrNull(payload.totalEdges),
      returned: numOrNull(payload.returnedEdges),
      limit: numOrNull(payload.limit),
      offset: numOrNull(payload.offset),
    };
  }
  return undefined;
}

function labelsOf(answer: Record<string, any>, kind: EvidenceKind, payload: Record<string, any>) {
  const pair = kind === 'module_stability' ? payload.pair : (answer.pair ?? payload.pair);
  const src = pair?.src ?? payload.root ?? payload.entity;
  const dst = pair?.dst;
  return {
    src: strOrNull(src?.label) ?? null,
    dst: strOrNull(dst?.label) ?? null,
  };
}

function hypothesisOf(answer: Record<string, any>): EvidenceHypothesisRef | null {
  const conf = isRecord(answer.confounder) ? answer.confounder : {};
  const id = strOrNull(conf.hypothesis_id);
  if (!id) return null;
  const outcome = strOrNull(conf.outcome);
  const status = outcome === 'supported' || outcome === 'refuted' || outcome === 'inconclusive'
    ? outcome
    : 'not_run';
  return { id, revision: numOrNull(conf.revision), status };
}

function errorSummary(errors: unknown): { code: string | null; message: string | null } {
  if (!Array.isArray(errors)) return { code: null, message: null };
  const codes = errors
    .map((error) => (error && typeof error === 'object' ? (error as { code?: unknown }).code : null))
    .filter((code): code is string => typeof code === 'string' && code.length > 0);
  const messages = errors
    .map((error) => (error && typeof error === 'object' ? (error as { message?: unknown }).message : null))
    .filter((message): message is string => typeof message === 'string' && message.length > 0);
  return {
    code: codes.length ? codes.join(', ') : null,
    message: messages.length ? messages.join('; ') : null,
  };
}

/** Parse the rejected answer out of the `submit_answer` call input. The call
 *  is `JSON.stringify({answer})`; a truncated call returns null rather than a
 *  half-answer. */
export function attemptedAnswerFromCall(call?: string): Record<string, any> | null {
  if (!call) return null;
  try {
    const parsed = JSON.parse(call);
    const candidate = isRecord(parsed) && isRecord(parsed.answer) ? parsed.answer : parsed;
    return isRecord(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

const DIFF_SKIP_KEYS = new Set(['tool_trace', 'caveats']);

/** A bounded JSON-path diff between the rejected and the accepted answer.
 *  Long arrays report their length; the point is "which number changed". */
export function diffAnswers(
  before: unknown,
  after: unknown,
  limit = DIFF_LIMIT,
): EvidenceDiffEntry[] {
  const diff: EvidenceDiffEntry[] = [];
  const walk = (a: unknown, b: unknown, path: string): void => {
    if (diff.length >= limit || a === b) return;
    if (isRecord(a) || isRecord(b)) {
      const av = isRecord(a) ? a : {};
      const bv = isRecord(b) ? b : {};
      const keys = [...new Set([...Object.keys(av), ...Object.keys(bv)])];
      for (const key of keys) {
        if (DIFF_SKIP_KEYS.has(key)) continue;
        walk(av[key], bv[key], path ? `${path}.${key}` : key);
        if (diff.length >= limit) return;
      }
      return;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      const av = Array.isArray(a) ? a : [];
      const bv = Array.isArray(b) ? b : [];
      if (av.length !== bv.length) {
        diff.push({ path: `${path}.length`, before: av.length, after: bv.length });
      }
      const shared = Math.min(av.length, bv.length, 20);
      for (let index = 0; index < shared; index += 1) {
        walk(av[index], bv[index], `${path}[${index}]`);
        if (diff.length >= limit) return;
      }
      return;
    }
    if (a === undefined && b === undefined) return;
    diff.push({ path: path || 'answer', before: a ?? null, after: b ?? null });
  };
  walk(before, after, '');
  return diff;
}

function numericDiff(diff: EvidenceDiffEntry[]): EvidenceDiffEntry[] {
  return diff.filter((entry) => typeof entry.before === 'number' || typeof entry.after === 'number');
}

export { numericDiff };

interface ParsedSubmit {
  raw: string;
  answer: Record<string, any>;
}

function readSubmits(tools: EvidenceTool[] | undefined): {
  attempts: EvidenceAttempt[];
  submits: ParsedSubmit[];
} {
  const attempts: EvidenceAttempt[] = [];
  const submits: ParsedSubmit[] = [];
  for (const tool of tools ?? []) {
    if (tool.name !== 'submit_answer' || !tool.result) continue;
    const index = attempts.length + 1;
    const attemptedAnswer = attemptedAnswerFromCall(tool.call);
    let envelope: Record<string, any> | null = null;
    try {
      envelope = JSON.parse(tool.result);
    } catch {
      attempts.push({
        index,
        ok: false,
        code: 'UNPARSEABLE_RESULT',
        message: 'submit_answer result is not valid JSON',
        raw: clip(tool.result),
        attemptedAnswer,
      });
      continue;
    }
    const ok = tool.isError !== true && envelope?.ok === true;
    const summary = ok ? { code: null, message: null } : errorSummary(envelope?.errors);
    attempts.push({
      index,
      ok,
      code: summary.code ?? (typeof envelope?.code === 'string' ? envelope.code : null),
      message: summary.message ?? (typeof envelope?.message === 'string' ? envelope.message : null),
      raw: clip(tool.result),
      attemptedAnswer,
    });
    if (ok && envelope?.answer && typeof envelope.answer === 'object') {
      submits.push({ raw: clip(tool.result), answer: envelope.answer });
    }
  }
  const accepted = submits[0]?.answer;
  if (accepted) {
    for (const attempt of attempts) {
      if (attempt.ok || !attempt.attemptedAnswer) continue;
      attempt.diff = diffAnswers(attempt.attemptedAnswer, accepted);
    }
  }
  return { attempts, submits };
}

/** Every submit_answer attempt in a turn, in call order. */
export function attemptsFromTools(tools: EvidenceTool[] | undefined): EvidenceAttempt[] {
  return readSubmits(tools).attempts;
}

/** The node-level validation state. A failed-only turn is `failed`; a turn
 *  that failed and then submitted a valid envelope is `repaired`. */
export function validationFromAttempts(attempts: EvidenceAttempt[]): EvidenceValidation | undefined {
  if (attempts.length === 0) return undefined;
  const anyOk = attempts.some((attempt) => attempt.ok);
  const anyFailed = attempts.some((attempt) => !attempt.ok);
  return {
    state: anyOk ? (anyFailed ? 'repaired' : 'validated') : 'failed',
    attempts,
  };
}

function hash8(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function defined(part: unknown): part is string | number {
  return part !== undefined && part !== null && part !== '';
}

/** Which edge/collection a record actually answered. The subject alone is not
 *  enough for a collection: two entity_relations answers for the same source
 *  can carry different edges and different findings. */
function collectionIdentity(record: EvidenceRecord): Array<string | undefined> {
  const payload = record.payload ?? {};
  if (record.kind === 'entity_relations' || record.kind === 'entity_neighborhood') {
    const relations = Array.isArray(payload.relations) ? payload.relations : [];
    return relations.flatMap((relation: Record<string, any>) => {
      const edge = record.kind === 'entity_neighborhood' ? relation : relation.edge;
      return [edge?.edge_id, edge?.dst?.type, edge?.dst?.id];
    });
  }
  if (record.kind === 'module_stability') {
    return [payload.scope, payload.module_label, payload.pair_id, payload.family_label];
  }
  if (record.kind === 'evidence_bundle') {
    const edges = Array.isArray(payload.direct?.edges) ? payload.direct.edges : [];
    return [edges[0]?.edge_id, edges[0]?.dst?.type, edges[0]?.dst?.id];
  }
  if (record.kind === 'tool_result') {
    return [payload.tool, payload.data?.dataset_version];
  }
  return [];
}

/** Stable content identity of one finding: same subject, kind, condition,
 *  dataset and analysis in two turns → one key. The turn that produced a
 *  record is deliberately NOT part of it: retries group together;
 *  `record.id` keeps them apart. */
export function findingKeyFor(record: EvidenceRecord): string {
  const provenance = record.provenance ?? {};
  const payload = record.payload ?? {};
  // Legacy bundles kept `pair` in the payload only; read both positions.
  const pair = provenance.pair ?? payload.pair ?? {};
  const src = pair.src ?? record.subject ?? {};
  const seed = [
    record.kind,
    record.datasetVersion ?? provenance.datasetVersion,
    record.condition ?? provenance.condition,
    src.type,
    src.id,
    pair.dst?.type,
    pair.dst?.id,
    record.subject?.type,
    record.subject?.id,
    provenance.hypothesisId,
    payload.family?.q_batch,
    payload.module_label,
    provenance.tool,
    ...collectionIdentity(record),
  ].filter(defined).join('|');
  return `finding_${hash8(seed)}`;
}

/** The producing turn's identity, appended to the record id. A record is one
 *  turn's answer; two turns that answer identically must not share an id, or
 *  the index counts one finding twice (or overwrites an attempt history).
 *  Deterministic for the same session/turn on re-import. */
function identitySuffix(source?: EvidenceSource): string {
  if (!source) return '';
  const parts: string[] = [];
  if (source.sessionId) parts.push(`s${hash8(source.sessionId)}`);
  if (source.branch) {
    parts.push(`b${hash8(source.branch)}`);
  } else if (typeof source.turn === 'number' && Number.isFinite(source.turn)) {
    parts.push(`t${Math.trunc(source.turn)}`);
  } else {
    const item = source.itemIds?.find((id) => typeof id === 'string' && id !== '');
    if (item) parts.push(`i${hash8(item)}`);
  }
  if (parts.length === 0 && source.nodeId) parts.push(`n${hash8(source.nodeId)}`);
  return parts.join('_');
}

function evidenceIdFor(findingKey: string, source?: EvidenceSource): string {
  const base = `evidence_${findingKey.replace(/^finding_/, '')}`;
  const suffix = identitySuffix(source);
  return suffix ? `${base}_${suffix}` : base;
}

function provenanceOf(answer: Record<string, any>, kind: EvidenceKind): EvidenceProvenance {
  const directEdge = Array.isArray(answer.direct?.edges) ? answer.direct.edges[0] : undefined;
  const confounder = answer.confounder ?? {};
  const moduleData = moduleStabilityData(answer);
  const modulePayload = moduleData?.module_stability;
  const neighborhood = kind === 'entity_neighborhood' ? neighborhoodData(answer) : undefined;
  const firstRelation = Array.isArray(neighborhood?.edges) ? neighborhood!.edges[0] : undefined;
  const firstRelationStats = statsFromEdge(firstRelation);
  return {
    datasetVersion: typeof answer.dataset_version === 'string' ? answer.dataset_version : undefined,
    // The report wrapper is authoritative; a stray top-level condition/pair
    // on the generic tool_result envelope must not override it.
    condition: modulePayload
      ? (modulePayload.condition ?? null)
      : kind === 'evidence_bundle'
        ? (answer.condition ?? null)
        : kind === 'entity_neighborhood'
          ? (firstRelation?.evidence?.condition ?? null)
          : kind === 'entity_relations'
            ? (relationCondition(answer) ?? null)
            : (isRecord(answer.data) && typeof answer.data.condition === 'string'
              ? answer.data.condition
              : null),
    analysisId:
      (answer.tool === 'query_gwas' && answer.data?.source_id === 'linear' ? answer.data.analysis_id : null) ??
      directEdge?.evidence?.analysis_id ??
      confounder.analysis_id ??
      firstRelationStats?.analysisId ??
      answer.family?.q_batch ??
      (typeof moduleData?.fingerprint === 'string' ? `gene_gene_stability:${moduleData.fingerprint}` : null),
    hypothesisId: confounder.hypothesis_id ?? null,
    hypothesisRevision: confounder.revision ?? null,
    split: confounder.split ?? modulePayload?.split ?? null,
    pair: modulePayload
      ? modulePayload.pair
      : (kind === 'entity_neighborhood' || kind === 'entity_relations' ? undefined : answer.pair),
    tool: typeof answer.tool === 'string' ? answer.tool : undefined,
    staleness: 'unknown',
  };
}

function payloadOf(answer: Record<string, any>, kind: EvidenceKind): Record<string, any> {
  if (kind === 'evidence_bundle') {
    return { direct: answer.direct, confounder: answer.confounder, family: answer.family, pair: answer.pair };
  }
  if (kind === 'entity_relations') {
    return { relations: answer.relations, entity: answer.entity };
  }
  if (kind === 'entity_neighborhood') {
    return normalizeNeighborhood(answer);
  }
  if (kind === 'module_stability') {
    return moduleStabilityData(answer)?.module_stability ?? {};
  }
  if (kind === 'tool_result') {
    return { tool: answer.tool, data: answer.data };
  }
  return { ...answer };
}

function subjectOf(answer: Record<string, any>, kind: EvidenceKind) {
  if (kind === 'tool_result' && answer.tool === 'query_gwas' && answer.data?.source_id === 'linear') return answer.data.phenotype;
  if (kind === 'entity_relations') return answer.entity;
  if (kind === 'entity_neighborhood') return answer.data?.root;
  if (kind === 'evidence_bundle') return answer.pair?.src;
  if (kind === 'module_stability') {
    const payload = moduleStabilityData(answer)?.module_stability;
    if (payload?.scope === 'module') return { type: 'module', id: payload.module_label };
    return payload?.pair?.src;
  }
  return undefined;
}

function kindOf(answer: Record<string, any>): EvidenceKind {
  if (
    answer.answer_type === 'tool_result' &&
    answer.tool === MODULE_STABILITY_TOOL &&
    moduleStabilityData(answer)
  ) {
    return 'module_stability';
  }
  if (
    answer.answer_type === 'tool_result' &&
    answer.tool === NEIGHBORHOOD_TOOL &&
    neighborhoodData(answer)
  ) {
    return 'entity_neighborhood';
  }
  return (typeof answer.answer_type === 'string' && answer.answer_type
    ? answer.answer_type
    : 'unknown') as EvidenceKind;
}

/** Map one validated wire answer into the UI envelope. Unknown answer types
 *  are still projected (payload + raw) so the fallback renderer can show them
 *  instead of dropping data. */
export function recordFromAnswer(
  answer: Record<string, any>,
  raw?: string,
  validation?: EvidenceValidation,
  source?: EvidenceSource,
): EvidenceRecord {
  const kind = kindOf(answer);
  const provenance = provenanceOf(answer, kind);
  if (source) {
    provenance.sessionId = source.sessionId;
    provenance.itemIds = source.itemIds;
    provenance.turn = source.turn;
    provenance.branch = source.branch ?? null;
  }
  const payload = payloadOf(answer, kind);
  const stats = statsForRecord(payload, kind);
  const figureValidation = validateFigureSpec(
    answer.figure_spec,
    answer.dataset_version,
  );
  const figureSpec = figureValidation.ok && isRecord(answer.figure_spec)
    ? answer.figure_spec as EvidenceRecord['figureSpec']
    : null;
  const queryDirection: EvidenceQueryDirection | null =
    kind === 'entity_neighborhood' ? 'both' : kind === 'entity_relations' ? 'out' : null;
  const record: EvidenceRecord = {
    // Placeholder until the finding key is known; one node = one turn's answer.
    id: '',
    kind,
    schemaVersion: 2,
    datasetVersion: provenance.datasetVersion,
    condition: provenance.condition ?? null,
    subject: subjectOf(answer, kind),
    payload,
    provenance,
    validation,
    summary: '',
    narration: answer.narration,
    caveats: Array.isArray(answer.caveats) ? answer.caveats : [],
    raw,
    stats,
    labels: labelsOf(answer, kind, payload),
    queryDirection,
    searched: searchedOf(kind, payload, answer),
    hypothesis: hypothesisOf(answer),
    fixture: provenance.fixture === true,
    capturedAt: source?.at ?? null,
    figureSpec,
  };
  record.summary = summaryFor(record);
  record.findingKey = findingKeyFor(record);
  record.id = evidenceIdFor(record.findingKey, source);
  record.turn = provenance.turn ?? null;
  record.branch = provenance.branch ?? null;
  record.attemptCount = validation?.attempts.length ?? 0;
  return record;
}

/** Project a turn's submit_answer attempts into a record + validation pair.
 *  A failed-only turn returns validation without a record. */
export function evidenceFromTools(
  tools: EvidenceTool[] | undefined,
  source?: EvidenceSource,
): {
  record?: EvidenceRecord;
  validation?: EvidenceValidation;
} {
  const { attempts, submits } = readSubmits(tools);
  const validation = validationFromAttempts(attempts);
  const first = submits[0];
  const record = first ? recordFromAnswer(first.answer, first.raw, validation, source) : undefined;
  return { record, validation };
}

function subjectText(subject: { type?: string; id?: string; label?: string | null } | undefined, label?: string | null): string {
  if (!subject) return '—';
  const id = subject.id ?? '—';
  const type = subject.type ?? '—';
  const name = label ?? subject.label;
  return name ? `${name}（${type}:${id}）` : `${type}:${id}`;
}

function primaryText(record: EvidenceRecord): string {
  const pair = record.provenance?.pair ?? (record.kind === 'evidence_bundle' ? record.payload?.pair : undefined);
  if (pair?.src || pair?.dst) {
    return `${subjectText(pair.src, record.labels?.src)} → ${subjectText(pair.dst, record.labels?.dst)}`;
  }
  if (record.subject) return subjectText(record.subject, record.labels?.src);
  return record.kind;
}

export { primaryText };

function statText(stats?: EvidenceStats | null): string {
  if (!stats) return '未记录';
  const label = statLabel(stats.statName).label;
  return `${label}=${fmtStat(stats.estimate)}`;
}

export function summaryFor(record: EvidenceRecord): string {
  if (record.kind === 'evidence_bundle') {
    const direct = record.payload.direct ?? {};
    const conf = record.payload.confounder ?? {};
    const family = record.payload.family ?? {};
    const directText = direct.status === 'available'
      ? `${fmtValue(direct.returned)}/${fmtValue(direct.total)} 条边`
      : statusWord(direct.status);
    const familyText = family.q_value !== undefined && family.q_value !== null
      ? `校正 q=${fmtStat(family.q_value)}`
      : `校正 ${statusWord(family.status)}`;
    return `关系证据 · 直接 ${directText} · ${statText(record.stats)} · 混杂敏感性 ${statusWord(conf.status)} · ${familyText}`;
  }
  if (record.kind === 'entity_relations') {
    const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
    if (!Array.isArray(record.payload.relations)) return '关系证据 · 本卡选登数未记录';
    return `关系证据 · 本卡选登 ${relations.length} 条出边${relations.length ? ` · ${statText(record.stats)}` : ''}`;
  }
  if (record.kind === 'entity_neighborhood') {
    const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
    const inbound = relations.filter((relation) => relation.direction === 'in').length;
    const outbound = relations.filter((relation) => relation.direction === 'out').length;
    return `关系证据 · ${relations.length} 条双向关系（入 ${inbound} / 出 ${outbound}）${relations.length ? ` · ${statText(record.stats)}` : ''}`;
  }
  if (record.kind === 'tool_result') {
    return `关系证据 · ${record.payload.tool ?? record.provenance?.tool ?? 'tool'}`;
  }
  if (record.kind === 'module_stability') {
    if (record.payload.scope === 'module') {
      const rate = Number(record.payload.stable_rate);
      const pct = Number.isFinite(rate) ? `${Math.round(rate * 100)}%` : '—';
      return `模块稳定性 · ${record.payload.module_label ?? 'module'} · 稳定率 ${pct} · 报告 gate ${record.payload.gate ?? '—'}`;
    }
    return `模块稳定性 · ${record.payload.status ?? '—'} · discovery ${fmtStat(record.payload.discovery_rho)} / holdout ${fmtStat(record.payload.holdout_rho)}`;
  }
  return `证据 · ${record.kind}`;
}

function searchedSentence(record: EvidenceRecord): string {
  if (record.kind === 'entity_relations') return '本卡仅选登出边关系；查询匹配数与实际返回数须由同次原生读取单独核对，不能用本卡条数代替。';
  const searched = record.searched;
  if (!searched) return '';
  const direction = searched.direction === 'both'
    ? '入边 + 出边'
    : searched.direction === 'in'
      ? '仅入边'
      : '仅出边';
  const modalities = searched.modalities.length ? searched.modalities.join(' / ') : '未记录';
  return `已查方向：${direction}；模态：${modalities}；total ${fmtValue(searched.total)} · returned ${fmtValue(searched.returned)} · limit ${fmtValue(searched.limit)} · offset ${fmtValue(searched.offset)}。`;
}

function zeroResultSentence(record: EvidenceRecord): string {
  if (!record.searched) return '没有查到关系；未记录查询方向与模态，不能据此说“没有关系”。';
  const caveat = record.searched.direction === 'both'
    ? ''
    : '这是单向查询：另一方向没有查。';
  return `${searchedSentence(record)}${caveat}`;
}

export { searchedSentence, zeroResultSentence };

/** A compact, explicit excerpt for the branchContext staging path. This is the
 *  only way structured evidence enters a follow-up prompt. */
export function contextFor(record: EvidenceRecord): string {
  const subject = primaryText(record);
  const condition = record.condition ?? record.provenance?.condition ?? 'condition not_recorded';
  const dataset = record.datasetVersion ?? record.provenance?.datasetVersion ?? 'not_recorded';

  if (record.kind === 'evidence_bundle') {
    const direct = record.payload.direct ?? {};
    const conf = record.payload.confounder ?? {};
    const family = record.payload.family ?? {};
    const top = Array.isArray(direct.edges) && direct.edges.length
      ? [...direct.edges].sort(byPAdj)[0]
      : undefined;
    const control = conf.confounder;
    return [
      `关系证据（${subject}；条件 ${condition}；数据集 ${dataset}）：`,
      `直接关系：${direct.status ?? '—'}，${fmtValue(direct.returned)}/${fmtValue(direct.total)} 条边${top ? `；edge ${top.edge_id ?? '—'}；${statLabel(top.evidence?.stat_name).label}=${fmtStat(top.evidence?.stat_value)}；p_adj=${fmtStat(top.evidence?.p_adj)}；n_eff=${fmtValue(top.evidence?.n_eff)}` : ''}。`,
      `混杂敏感性：${control ? `${control.type ?? '—'}:${control.id ?? '—'}` : '—'}；partial estimate=${fmtValue(conf.rho)}；p=${fmtValue(conf.p)}；n=${fmtValue(conf.n)}；95% CI [${fmtValue(conf.ci_low)}, ${fmtValue(conf.ci_high)}]；outcome=${conf.outcome ?? '—'}；hypothesis=${conf.hypothesis_id ?? '—'}。`,
      `校正家族（BH）：q=${fmtStat(family.q_value)}；family_size=${fmtValue(family.family_size)}；q_batch=${family.q_batch ?? '—'}；q_outcome=${family.q_outcome ?? '—'}。`,
    ].join('\n');
  }

  if (record.kind === 'entity_relations' || record.kind === 'entity_neighborhood') {
    const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
    const lines = relations.slice(0, 5).map((relation: Record<string, any>) => {
      const edge = record.kind === 'entity_neighborhood' ? relation : relation.edge;
      const stats = record.kind === 'entity_neighborhood' ? relation.stats : statsFromEdge(edge);
      const dst = edge?.dst ?? {};
      const direction = record.kind === 'entity_neighborhood'
        ? (relation.direction === 'in' ? '入边' : relation.direction === 'out' ? '出边' : '间接')
        : '出边';
      return `${direction} ${dst.type ?? '—'}:${dst.id ?? '—'} ${statLabel(stats?.statName).label}=${fmtStat(stats?.estimate)} p_adj=${fmtStat(stats?.pAdj)}`;
    });
    const body = relations.length ? lines.join('；') : record.kind === 'entity_relations'
      ? Array.isArray(record.payload.relations) ? '本卡选登 0 条，不能据此认定查询返回 0 条或没有关系。' : '本卡选登数未记录。'
      : zeroResultSentence(record);
    return `${record.kind === 'entity_relations' ? '本卡选登的关系证据（不代表全体最强或完整覆盖）' : '关系证据'}（${subject}；数据集 ${dataset}）：${body}`;
  }

  if (record.kind === 'tool_result') {
    return `关系证据：工具 ${record.payload.tool ?? record.provenance?.tool ?? 'tool'}，数据集 ${dataset}。`;
  }

  if (record.kind === 'module_stability') {
    const fixtureNote = record.provenance?.fixture === true ? '；fixture 快照，非实时回答，不可引用' : '';
    if (record.payload.scope === 'module') {
      return `模块稳定性（${record.payload.module_label ?? 'module'}；条件 ${condition}；数据集 ${dataset}${fixtureNote}）：稳定率 ${fmtStat(record.payload.stable_rate)}；报告 gate ${record.payload.gate ?? '—'}；对照误报率 ${fmtStat(record.payload.control_false_positive_rate)}（n=${fmtValue(record.payload.control_n)}）；校正家族（BH）${record.payload.family_unit ?? 'condition × module'}。`;
    }
    return `模块稳定性（${subject}；模块 ${record.payload.module_label ?? '—'}；条件 ${condition}${fixtureNote}）：status=${record.payload.status ?? '—'}；discovery ρ=${fmtStat(record.payload.discovery_rho)}；holdout ρ=${fmtStat(record.payload.holdout_rho)}；95% CI [${fmtStat(record.payload.ci_low)}, ${fmtStat(record.payload.ci_high)}]；q（BH）=${fmtStat(record.payload.q_value)}。`;
  }

  return `证据（${record.kind}；数据集 ${dataset}）。`;
}

/** True when the record may be cited as evidence: a validated/repaired live
 *  answer, not a failed turn and not a fixture. */
export function isCitable(record: EvidenceRecord | undefined): boolean {
  if (!record) return false;
  if (record.fixture || record.provenance?.fixture === true) return false;
  if (record.validation?.state === 'failed') return false;
  return true;
}

export function citationFor(record: EvidenceRecord): string {
  const subject = primaryText(record);
  const condition = record.condition ?? record.provenance?.condition ?? 'condition not_recorded';
  const dataset = record.datasetVersion ?? record.provenance?.datasetVersion ?? 'dataset not_recorded';
  const stats = record.stats
    ? `${statLabel(record.stats.statName).label}=${fmtStat(record.stats.estimate)}；n_eff=${fmtValue(record.stats.nEff)}；p_adj=${fmtStat(record.stats.pAdj)}；q=${fmtStat(record.stats.q)}`
    : 'stat not_recorded';
  const analysis = record.provenance?.analysisId
    ?? record.provenance?.hypothesisId
    ?? record.payload.family?.q_batch
    ?? 'analysis not_recorded';
  const fixture = record.fixture || record.provenance?.fixture === true
    ? ' · 离线样例（不可作为论文证据）'
    : '';
  const failed = record.validation?.state === 'failed' ? ' · 未通过校验（不可作为证据）' : '';
  return `${subject} · ${condition} · ${dataset} · ${stats} · ${analysis}${fixture}${failed}`;
}

export type CitationFormat = 'methods' | 'provenance';

function citationCi(stats: EvidenceStats): string {
  return stats.ci
    ? `95% CI [${fmtStat(stats.ci.low)}, ${fmtStat(stats.ci.high)}]`
    : '95% CI not_computed';
}

function citationNEff(stats: EvidenceStats): string {
  if (stats.nEff === null) return 'n_eff not_recorded';
  return stats.nDenominator !== null && stats.nDenominator !== undefined
    ? `n_eff ${fmtValue(stats.nEff)}/${fmtValue(stats.nDenominator)}`
    : `n_eff ${fmtValue(stats.nEff)} (denominator not_recorded)`;
}

function citationFamily(stats: EvidenceStats): string {
  if (!stats.family) return 'family not_recorded';
  const parts = [stats.family.unit ?? 'family'];
  if (stats.family.size !== null && stats.family.size !== undefined) {
    parts.push(`n=${fmtValue(stats.family.size)}`);
  }
  if (stats.family.batch) parts.push(`batch=${stats.family.batch}`);
  if (stats.family.outcome) parts.push(`outcome=${stats.family.outcome}`);
  return parts.join(' ');
}

function citationPAdj(stats: EvidenceStats): string {
  if (stats.pAdj === null) return 'p_adj not_computed';
  const layer = stats.fdrLayer
    ? (stats.fdrLayer.toUpperCase().includes('BH') ? stats.fdrLayer : `${stats.fdrLayer} BH`)
    : 'edge BH';
  return `p_adj ${fmtStat(stats.pAdj)} (${layer})`;
}

function citationQ(stats: EvidenceStats): string {
  if (stats.q === null || stats.q === undefined) return 'q not_run';
  return `q ${fmtStat(stats.q)} (${citationFamily(stats)})`;
}

function citationValidation(record: EvidenceRecord): string {
  if (!record.validation) return 'not_recorded';
  if (!Array.isArray(record.validation.attempts)) return record.validation.state;
  const count = record.validation.attempts.length;
  return `${record.validation.state} (${count} attempt${count === 1 ? '' : 's'})`;
}

function citationConfidence(stats: EvidenceStats): string {
  const reasons = confidenceReasons(stats);
  return `${stats.confidence.level}${reasons.length ? ` (${reasons.join(', ')})` : ''}`;
}

function citationHypothesis(record: EvidenceRecord): string {
  if (!record.hypothesis) return 'not_linked';
  const revision = record.hypothesis.revision === null ? 'r—' : `r${record.hypothesis.revision}`;
  return `${record.hypothesis.id} ${revision} (${record.hypothesis.status})`;
}

/** Phase 2's one citation projection. `methods` is a single statistical
 *  sentence ending in Phase 1's `citationFor` provenance; `provenance` is the
 *  same facts as multi-line key: value. Missing values keep their explicit
 *  tokens, and fixture/failed records stay non-citable through the tail. */
export function methodsCitation(
  record: EvidenceRecord,
  format: CitationFormat = 'methods',
): string {
  const tail = citationFor(record).replace(/；/g, '; ');
  const stats = record.stats;
  if (format === 'provenance') {
    return [
      `record: ${record.id}`,
      `subject: ${primaryText(record)}`,
      `condition: ${record.condition ?? record.provenance?.condition ?? 'not_recorded'}`,
      `dataset: ${record.datasetVersion ?? record.provenance?.datasetVersion ?? 'dataset_not_recorded'}`,
      `stat: ${stats ? `${statLabel(stats.statName).label}=${fmtStat(stats.estimate)} (${effectDirectionWord(stats)}); ${citationCi(stats)}; ${citationNEff(stats)}; ${citationPAdj(stats)}; ${citationQ(stats)}` : 'statistics not_run'}`,
      `method: ${stats?.method ?? 'method_not_recorded'}`,
      `analysis: ${record.provenance?.analysisId ?? 'analysis_not_recorded'}`,
      `hypothesis: ${citationHypothesis(record)}`,
      `validation: ${citationValidation(record)}`,
      `confidence: ${stats ? citationConfidence(stats) : 'unknown (confidence_not_recorded)'}`,
      `freshness: ${record.provenance?.staleness ?? 'unknown'}`,
      `source: ${record.fixture || record.provenance?.fixture === true ? 'fixture (not citable)' : 'live'}`,
      `citation: ${tail}`,
    ].join('\n');
  }
  if (!stats) {
    return `Statistics not_run. ${tail}`;
  }
  return [
    `Association direction ${effectDirectionWord(stats)}`,
    citationCi(stats),
    citationNEff(stats),
    `p_raw ${stats.pRaw === null ? 'not_computed' : fmtStat(stats.pRaw)}`,
    citationPAdj(stats),
    citationQ(stats),
    `method ${stats.method ?? 'method_not_recorded'}`,
    `confidence ${citationConfidence(stats)}`,
    `hypothesis ${citationHypothesis(record)}`,
    `validation ${citationValidation(record)}`,
    tail,
  ].join('; ');
}

function enrich(record: EvidenceRecord): EvidenceRecord {
  const kind = record.kind;
  const payload = record.payload ?? {};
  const stats = record.stats ?? statsForRecord(payload, kind);
  const queryDirection = record.queryDirection
    ?? (kind === 'entity_neighborhood' ? 'both' : kind === 'entity_relations' ? 'out' : null);
  let searched = record.searched ?? (
    kind === 'entity_relations' || kind === 'entity_neighborhood'
      ? searchedOf(kind, payload, { tool_trace: [] })
      : undefined
  );
  // Older snapshots used the card's selected count as "returned". Preserve
  // the raw answer, but never carry that conflation into a reading projection.
  if (kind === 'entity_relations' && searched) searched = { ...searched, total: null, returned: null };
  return {
    ...record,
    ...(kind === 'entity_relations' ? { summary: summaryFor(record) } : {}),
    stats,
    labels: record.labels ?? labelsOf({}, kind, payload),
    queryDirection,
    searched,
    hypothesis: record.hypothesis ?? null,
    fixture: record.fixture ?? record.provenance?.fixture === true,
    capturedAt: record.capturedAt ?? null,
    schemaVersion: record.schemaVersion ?? 2,
    findingKey: record.findingKey ?? findingKeyFor(record),
    turn: record.turn ?? record.provenance?.turn ?? null,
    branch: record.branch ?? record.provenance?.branch ?? null,
    attemptCount: record.attemptCount ?? record.validation?.attempts?.length ?? 0,
  };
}

/** Older canvases stored the pre-envelope RelationEvidence shape (top-level
 *  direct/confounder/family and no provenance). Normalize it on read so a
 *  saved canvas does not crash after this refactor. */
export function normalizeEvidenceRecord(input: EvidenceRecord): EvidenceRecord {
  if (!input) return input;
  const legacy = input as EvidenceRecord & Record<string, any>;
  if (legacy.payload && legacy.provenance) return enrich(input);
  const kind = (legacy.kind ?? 'unknown') as EvidenceKind;
  const payload = legacy.payload ?? (
    kind === 'evidence_bundle'
      ? { direct: legacy.direct, confounder: legacy.confounder, family: legacy.family, pair: legacy.pair }
      : kind === 'entity_relations'
        ? { relations: legacy.relations, entity: legacy.entity }
        : kind === 'tool_result'
          ? { tool: legacy.tool, data: legacy.data }
          : { ...legacy }
  );
  const provenance: EvidenceProvenance = {
    datasetVersion: legacy.datasetVersion,
    condition: legacy.condition ?? null,
    pair: legacy.pair,
    tool: legacy.tool,
    staleness: 'unknown',
    ...(legacy.provenance ?? {}),
  };
  const record: EvidenceRecord = {
    ...legacy,
    kind,
    schemaVersion: legacy.schemaVersion ?? 2,
    datasetVersion: legacy.datasetVersion,
    condition: legacy.condition ?? null,
    subject: legacy.subject,
    payload,
    provenance,
    summary: legacy.summary ?? '',
    narration: legacy.narration,
    caveats: Array.isArray(legacy.caveats) ? legacy.caveats : [],
    raw: legacy.raw,
  };
  const enriched = enrich(record);
  enriched.summary ||= summaryFor(enriched);
  return enriched;
}
