// Ported from vendor/thoughtdag/src/lib/evidence/anatomy.ts at ThoughtDAG 0.5.22
// (MIT). Keep this the single evidence projection: the canvas, index,
// inspector and compare views all read it.

import type {
  EvidenceRecord,
  EvidenceStats,
  EvidenceValidation,
  ModuleStabilityPayload,
} from './types.ts';
import { CONDITION_LABEL } from './research.ts';
import { canonicalJson } from './audit.ts';
import { linearFromRecord } from '../figures/linear.ts';
import {
  BOUNDARY_STATEMENT,
  comparePAdjValues,
  confidenceReasons,
  confidenceWord,
  effectDirectionWord,
  fmtStat,
  fmtValue,
  isClippedEvidenceRaw,
  primaryText,
  searchedSentence,
  statLabel,
  statsFromEdge,
  statusWord,
} from './record.ts';

/** The dataset's genome build. Frozen with the ingestion contract (AGPv4 /
 *  B73); evidence records carry the dataset version, not a second genome id. */
export const GENOME_VERSION = 'B73 / AGPv4';

export function conditionText(value?: string | null): string {
  if (!value) return '条件 not_recorded';
  const label = (CONDITION_LABEL as Record<string, string>)[value];
  return label ? `${label}（${value}）` : value;
}

export function validationWord(validation?: EvidenceValidation): string {
  if (!validation) return '回答结构校验未记录';
  if (validation.state === 'validated') return '回答结构校验已通过';
  if (validation.state === 'failed') return '回答结构校验未通过';
  if (!Array.isArray(validation.attempts)) return '回答结构校验已修复';
  const failures = validation.attempts.filter((attempt) => !attempt.ok).length;
  return `回答结构校验已修复（${failures} 次）`;
}

function ciText(stats?: EvidenceStats | null): string {
  if (!stats || !stats.ci) return '95% CI not_computed';
  return `95% CI [${fmtStat(stats.ci.low)}, ${fmtStat(stats.ci.high)}]`;
}

function nEffText(stats?: EvidenceStats | null): string {
  if (!stats || stats.nEff === null) return 'n_eff not_recorded';
  if (stats.nDenominator !== null && stats.nDenominator !== undefined) {
    return `${fmtValue(stats.nEff)} / ${fmtValue(stats.nDenominator)}`;
  }
  return `${fmtValue(stats.nEff)}（分母 not_recorded）`;
}

function familyText(stats?: EvidenceStats | null, fallback?: string): string {
  if (!stats?.family) return fallback ?? 'family not_recorded';
  const parts = [stats.family.unit ?? 'family'];
  if (stats.family.size !== null && stats.family.size !== undefined) {
    parts.push(`n=${fmtValue(stats.family.size)}`);
  }
  if (stats.family.batch) parts.push(`batch ${stats.family.batch}`);
  if (stats.family.outcome) parts.push(`outcome ${stats.family.outcome}`);
  return parts.join(' · ');
}

export interface DetailLine {
  label: string;
  value: string;
  missing?: boolean;
}

export interface AnatomyRow {
  key: 'direct' | 'confounder' | 'family';
  label: string;
  status: string;
  statusText: string;
  headline: string;
  details: DetailLine[];
  reason?: string | null;
  present: boolean;
}

export interface PrimaryNegative {
  headline: string;
  detail: string;
  searchedText: string | null;
  missing: string[];
}

export interface PrimaryBand {
  available: boolean;
  statName: string;
  statText: string;
  estimateText: string;
  estimateValue: number | null;
  directionWord: string;
  ciText: string;
  /** What the sample-size number counts: `n_eff` for edge stats, split names
   *  for module stability. The label travels with the value so a module pair
   *  never renders as `n_eff 91（分母 not_recorded）`. */
  nEffLabel: string;
  nEffText: string;
  pRawText: string;
  pAdjText: string;
  pAdjDetail: string;
  note: string | null;
  qText: string;
  qDetail: string;
  familyText: string;
  confidence: EvidenceStats['confidence'];
  confidenceText: string;
  confidenceReasons: string[];
  missing: string[];
  /** Present only when `available` is false: a negative result is a finding,
   *  not a missing statistic. */
  negative?: PrimaryNegative;
}

export interface RelationRowView {
  index: number;
  edgeId: string | null;
  srcText: string | null;
  dstText: string | null;
  direction: 'in' | 'out' | 'indirect';
  directionText: string;
  otherText: string;
  statText: string;
  estimateText: string;
  nEffText: string;
  pAdjText: string;
  confidenceText: string;
  stats?: EvidenceStats;
}

/** Ordered endpoints of the very row supplying the current statistics.
 * Missing endpoints never borrow the collection root or another row. */
export interface CurrentRelationView {
  index: number;
  edgeId: string | null;
  src: string | null;
  dst: string | null;
}

export interface EvidenceAnatomy {
  header: {
    pairText: string;
    condition: string;
    conditionText: string;
    datasetVersion: string;
    genomeVersion: string;
    capturedAt: string | null;
    fixture: boolean;
    staleness: string;
    validationState: string | null;
    validationText: string;
  };
  finding: {
    sentence: string;
    directionWord: string;
    boundary: string;
  };
  acceptedReading: {
    narration: string | null;
    caveats: string[];
    basis: string | null;
  } | null;
  primary: PrimaryBand;
  rows: AnatomyRow[];
  provenance: {
    analysisId: string;
    method: string;
    condition: string;
    datasetVersion: string;
    hypothesisId: string;
    hypothesisRevision: string;
  };
  relations: RelationRowView[];
  primaryRelationIndex: number;
  currentRelation: CurrentRelationView | null;
  relationScope?: { published: number | null; selection: string; boundary: string };
  moduleSummary?: {
    label: string;
    stableText: string;
    gate: string;
    controlText: string;
    familyText: string;
    pairs?: Array<Record<string, any>>;
  };
}

/** Read only the result bound to this primary record. The submitted call,
 * assistant text and rejected attempts are retained separately for audit. */
function acceptedTextSource(record: EvidenceRecord): { narration?: unknown; caveats?: unknown } | null {
  const bundle = record.kind === 'evidence_bundle';
  const validation = record.validation;
  if ((!bundle && record.kind !== 'entity_relations') || record.fixture || record.provenance?.fixture
    || (validation?.state !== 'validated' && validation?.state !== 'repaired')
    || !Array.isArray(validation.attempts)) return null;
  const accepted = validation.attempts.filter(attempt => attempt.ok === true
    && (record.raw == null || attempt.raw === record.raw));
  if (accepted.length !== 1 || !accepted[0].raw) return null;
  const raw = accepted[0].raw;
  if (raw === record.raw && isClippedEvidenceRaw(raw)) return record;
  let result;
  try { result = JSON.parse(raw); } catch { return null; }
  if (result?.ok !== true) return null;
  const research = record.provenance?.research;
  if (research && (!research.publicationCallId || result.artifact?.validation?.ok !== true
    || result.artifact.publication_call_id !== research.publicationCallId)) return null;
  const source = research ? result.artifact.answer : result.answer;
  if (source?.answer_type !== record.kind || !source.dataset_version
    || source.dataset_version !== (record.datasetVersion ?? record.provenance?.datasetVersion)
    || (bundle && (!source.condition || source.condition !== (record.condition ?? record.provenance?.condition)))) return null;
  const keys = bundle ? ['pair', 'direct', 'confounder', 'family'] : ['entity', 'relations'];
  if (keys.some(key => canonicalJson(source[key]) !== canonicalJson(record.payload[key]))) return null;
  if (bundle && record.provenance?.pair && canonicalJson(source.pair) !== canonicalJson(record.provenance.pair)) return null;
  return source;
}

function acceptedReading(record: EvidenceRecord, primary: PrimaryBand): EvidenceAnatomy['acceptedReading'] {
  const source = acceptedTextSource(record);
  if (!source) return null;
  const narration = typeof source.narration === 'string' && source.narration.trim() ? source.narration : null;
  const caveats = Array.isArray(source.caveats)
    ? source.caveats.filter((line: unknown): line is string => typeof line === 'string' && !!line.trim()) : [];
  const { direct, confounder, family } = record.payload;
  const basis = record.kind === 'evidence_bundle' ? [
    `直接关系 ${direct?.status ?? 'not_recorded'}`, direct?.reason,
    `returned=${fmtValue(direct?.returned)} / total=${fmtValue(direct?.total)}`,
    primary.available ? `${primary.statText} ${primary.estimateText} · p_adj ${primary.pAdjText} · n_eff ${primary.nEffText}` : null,
    `混杂 ${confounder?.status ?? 'not_recorded'}`, `BH 家族 ${family?.status ?? 'not_recorded'}`,
  ].filter(Boolean).join(' · ') : null;
  return { narration, caveats, basis };
}

function statsOfRelation(record: EvidenceRecord, relation: Record<string, any>): EvidenceStats | undefined {
  if (!relation || typeof relation !== 'object' || Array.isArray(relation)) return undefined;
  if (record.kind === 'entity_neighborhood') return relation.stats as EvidenceStats | undefined;
  return statsFromEdge(relation.edge);
}

function relationEdge(record: EvidenceRecord, relation: Record<string, any>): Record<string, any> | undefined {
  if (!relation || typeof relation !== 'object' || Array.isArray(relation)) return undefined;
  if (record.kind === 'entity_neighborhood') return relation;
  return relation.edge;
}

function endpointText(endpoint: unknown): string | null {
  if (!endpoint || typeof endpoint !== 'object' || Array.isArray(endpoint)) return null;
  const { type, id, label } = endpoint as Record<string, unknown>;
  if (typeof type !== 'string' || !type.trim() || typeof id !== 'string' || !id.trim()) return null;
  const identity = `${type}:${id}`;
  return typeof label === 'string' && label.trim() ? `${label}（${identity}）` : identity;
}

function relationRows(record: EvidenceRecord): RelationRowView[] {
  const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
  return relations.map((relation: Record<string, any>, index: number) => {
    const stats = statsOfRelation(record, relation);
    const edge = relationEdge(record, relation);
    const direction = record.kind === 'entity_neighborhood'
      ? (relation?.direction as 'in' | 'out' | 'indirect')
      : 'out';
    const side = direction === 'in' ? edge?.src : edge?.dst;
    const directionText = direction === 'in' ? '入边' : direction === 'out' ? '出边' : '间接（2 跳）';
    return {
      index,
      edgeId: typeof edge?.edge_id === 'string' ? edge.edge_id : null,
      srcText: endpointText(edge?.src),
      dstText: endpointText(edge?.dst),
      direction,
      directionText,
      otherText: side ? `${side.type ?? '—'}:${side.id ?? '—'}` : '—',
      statText: statLabel(stats?.statName).label,
      estimateText: fmtStat(stats?.estimate),
      nEffText: fmtValue(stats?.nEff),
      pAdjText: fmtStat(stats?.pAdj),
      confidenceText: stats ? confidenceWord(stats.confidence.level) : '统计置信度未计算',
      stats,
    };
  });
}

function primaryRelationIndex(relations: RelationRowView[]): number {
  if (relations.length === 0) return -1;
  let best = 0;
  let bestP = Number.POSITIVE_INFINITY;
  relations.forEach((relation) => {
    const p = relation.stats?.pAdj;
    if (typeof p === 'number' && Number.isFinite(p) && p < bestP) {
      bestP = p;
      best = relation.index;
    }
  });
  return best;
}

/** A locator identifies the original row, not its position in a sorted view.
 * A broken/ambiguous relation locator must not silently select the default. */
export function relationIndexForLocation(record: EvidenceRecord,
  location?: { kind: string; index?: number; edgeId?: string; id?: string }): number | undefined {
  if (record.kind !== 'entity_relations' || !location || !['relation', 'effect'].includes(location.kind)) return undefined;
  const edgeId = location.kind === 'relation' ? location.edgeId : location.id;
  if (typeof edgeId !== 'string' || !edgeId.trim()
    || (location.kind === 'relation' && (!Number.isSafeInteger(location.index) || Number(location.index) < 0))) return -1;
  const matches = relationRows(record).filter(row => row.edgeId === edgeId);
  return matches.length === 1 && (location.kind !== 'relation' || matches[0].index === location.index)
    ? matches[0].index : -1;
}

function primaryBand(stats: EvidenceStats | null | undefined): PrimaryBand {
  const missing: string[] = [];
  if (!stats) {
    return {
      available: false,
      statName: 'not_recorded',
      statText: '统计量 not_recorded',
      estimateText: 'not_recorded',
      estimateValue: null,
      directionWord: '方向未记录',
      ciText: '95% CI not_computed',
      nEffLabel: 'n_eff',
      nEffText: 'n_eff not_recorded',
      pRawText: 'not_computed',
      pAdjText: 'not_computed',
      pAdjDetail: 'p_adj',
      note: null,
      qText: 'not_run',
      qDetail: 'BH q',
      familyText: 'family not_recorded',
      confidence: { level: 'unknown', reasons: ['confidence_not_recorded'] },
      confidenceText: '统计置信度未计算',
      confidenceReasons: ['API 未返回 confidence'],
      missing: ['stats'],
    };
  }
  if (stats.estimate === null) missing.push('estimate');
  if (stats.pAdj === null) missing.push('p_adj');
  if (stats.q === null || stats.q === undefined) missing.push('q');
  if (!stats.ci) missing.push('ci');
  if (stats.nEff === null) missing.push('n_eff');
  const label = statLabel(stats.statName);
  return {
    available: true,
    statName: stats.statName,
    statText: label.label,
    estimateText: fmtStat(stats.estimate),
    estimateValue: stats.estimate,
    directionWord: effectDirectionWord(stats),
    pRawText: stats.pRaw === null ? 'not_computed' : fmtStat(stats.pRaw),
    ciText: ciText(stats),
    nEffLabel: 'n_eff',
    nEffText: nEffText(stats),
    pAdjText: stats.pAdj === null ? 'not_computed' : fmtStat(stats.pAdj),
    pAdjDetail: stats.fdrLayer === 'BH' ? '边级 BH p_adj' : 'p_adj',
    note: label.note ?? null,
    qText: stats.q === null || stats.q === undefined ? 'not_run' : fmtStat(stats.q),
    qDetail: stats.family?.unit ? `BH q · ${stats.family.unit}` : 'BH q',
    familyText: familyText(stats),
    confidence: stats.confidence,
    confidenceText: confidenceWord(stats.confidence.level),
    confidenceReasons: confidenceReasons(stats),
    missing,
  };
}

function directRow(record: EvidenceRecord, stats: EvidenceStats | null | undefined): AnatomyRow {
  if (record.kind === 'evidence_bundle') {
    const direct = record.payload.direct ?? {};
    const edges = Array.isArray(direct.edges) ? direct.edges : [];
    const top = edges.length
      ? [...edges].sort((a: any, b: any) => comparePAdjValues(a?.evidence?.p_adj, b?.evidence?.p_adj))[0]
      : undefined;
    const target = top?.dst ? `${top.dst.type ?? '—'}:${top.dst.id ?? '—'}` : '—';
    return {
      key: 'direct',
      label: 'DIRECT / 直接关系',
      status: String(direct.status ?? 'not_run'),
      statusText: statusWord(direct.status),
      headline: direct.status === 'available'
        ? `${fmtValue(direct.returned)} / ${fmtValue(direct.total)} 条边${stats ? ` · ${statLabel(stats.statName).label} ${fmtStat(stats.estimate)}` : ''}`
        : statusWord(direct.status),
      details: [
        { label: '目标', value: target },
        { label: '统计量', value: stats ? statLabel(stats.statName).label : 'not_recorded', missing: !stats },
        { label: 'estimate', value: stats ? fmtStat(stats.estimate) : 'not_recorded', missing: !stats || stats.estimate === null },
        { label: 'n_eff', value: stats ? nEffText(stats) : 'not_recorded', missing: !stats || stats.nEff === null },
        { label: 'p_adj', value: stats ? fmtStat(stats.pAdj) : 'not_computed', missing: !stats || stats.pAdj === null },
      ],
      reason: typeof direct.reason === 'string' ? direct.reason : null,
      present: direct.status === 'available',
    };
  }
  if (record.kind === 'entity_relations' || record.kind === 'entity_neighborhood') {
    const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
    const selected = record.kind === 'entity_relations';
    const direction = record.kind === 'entity_neighborhood' ? '双向' : '仅出边';
    return {
      key: 'direct',
      label: selected ? 'DIRECT / 本卡选登关系' : 'DIRECT / 关系列表',
      status: relations.length ? 'available' : selected ? 'not_recorded' : 'not_found',
      statusText: relations.length ? selected ? '本卡已选登' : '已计算' : selected ? '本卡未选登' : '未找到',
      headline: selected
        ? `本卡选登${Array.isArray(record.payload.relations) ? ` ${relations.length} 条出边` : '数量未记录'}${stats ? ` · 当前展示 ${statLabel(stats.statName).label} ${fmtStat(stats.estimate)}` : ''}`
        : `${relations.length} 条关系 · ${direction}${stats ? ` · 最强 ${statLabel(stats.statName).label} ${fmtStat(stats.estimate)}` : ''}`,
      details: [
        { label: '已查', value: searchedSentence(record) || 'not_recorded', missing: !record.searched },
      ],
      reason: null,
      present: relations.length > 0,
    };
  }
  if (record.kind === 'module_stability') {
    const payload = record.payload as ModuleStabilityPayload;
    if (payload.scope === 'module') {
      const rate = payload.stable_rate;
      const pct = rate === null || rate === undefined ? 'not_run' : `${Math.round(rate * 100)}%`;
      const gate = payload.gate_detail ?? {};
      const passing = Array.isArray(gate.modules_passing) ? gate.modules_passing.length : null;
      const required = gate.modules_required;
      const coverage = passing !== null
        ? `报告级 · 通过模块 ${passing} 个${required !== undefined ? `（要求 ≥${required}）` : ''}`
        : '报告级';
      return {
        key: 'direct',
        label: 'DIRECT / 模块摘要（报告级）',
        status: rate === null || rate === undefined ? 'not_run' : 'available',
        statusText: rate === null || rate === undefined ? '未运行' : '已计算',
        headline: `${payload.module_label ?? 'module'} · 稳定率 ${pct} · 报告 gate ${statusWord(payload.gate)}`,
        details: [
          { label: 'gate 范围', value: coverage },
          { label: 'stable / tested', value: `${fmtValue(payload.stable)} / ${fmtValue(payload.tested)}` },
          { label: 'inconclusive', value: fmtValue(payload.inconclusive) },
          { label: 'unstable', value: fmtValue(payload.unstable) },
        ],
        reason: null,
        present: rate !== null && rate !== undefined,
      };
    }
    return {
      key: 'direct',
      label: 'DIRECT / 配对稳定性',
      status: String(payload.status ?? 'not_run'),
      statusText: statusWord(payload.status),
      headline: `discovery ${fmtStat(payload.discovery_rho)} → holdout ${fmtStat(payload.holdout_rho)}`,
      details: [
        { label: 'selection', value: payload.selection ?? 'not_recorded' },
        { label: 'split', value: payload.split ?? 'not_recorded' },
        { label: 'n', value: `${fmtValue(payload.n_holdout)}（holdout）/ ${fmtValue(payload.n_discovery)}（discovery）` },
        { label: 'CI', value: `[${fmtStat(payload.ci_low)}, ${fmtStat(payload.ci_high)}]` },
      ],
      reason: payload.reason ?? null,
      present: payload.status !== undefined && payload.status !== null,
    };
  }
  return {
    key: 'direct',
    label: 'DIRECT / 工具结果',
    status: 'available',
    statusText: '已计算',
    headline: String(record.payload.tool ?? record.provenance.tool ?? 'tool'),
    details: [],
    reason: null,
    present: true,
  };
}

function confounderRow(record: EvidenceRecord): AnatomyRow {
  if (record.kind === 'evidence_bundle') {
    const conf = record.payload.confounder ?? {};
    const control = conf.confounder;
    return {
      key: 'confounder',
      label: 'CONFOUNDER / 混杂敏感性',
      status: String(conf.status ?? 'not_run'),
      statusText: statusWord(conf.status),
      headline: conf.status === 'available'
        ? `partial ${fmtStat(conf.rho)} · n ${fmtValue(conf.n)}`
        : statusWord(conf.status),
      details: [
        { label: 'confounder', value: control ? `${control.type ?? '—'}:${control.id ?? '—'}` : 'not_recorded', missing: !control },
        { label: 'partial estimate', value: fmtStat(conf.rho), missing: conf.rho === null || conf.rho === undefined },
        { label: 'n', value: fmtValue(conf.n), missing: conf.n === null || conf.n === undefined },
        { label: '95% CI', value: `[${fmtStat(conf.ci_low)}, ${fmtStat(conf.ci_high)}]`, missing: conf.ci_low === null || conf.ci_low === undefined },
        { label: 'outcome', value: conf.outcome ?? 'not_recorded', missing: !conf.outcome },
        { label: 'hypothesis', value: conf.hypothesis_id ? `${conf.hypothesis_id} r${conf.revision ?? '—'}` : 'not_recorded', missing: !conf.hypothesis_id },
      ],
      reason: typeof conf.reason === 'string' ? conf.reason : null,
      present: conf.status === 'available',
    };
  }
  if (record.kind === 'module_stability') {
    return {
      key: 'confounder',
      label: 'CONFOUNDER / 对照臂',
      status: 'not_run',
      statusText: '未运行',
      headline: '模块报告使用低相关对照，不是逐对偏相关',
      details: [
        { label: '说明', value: 'pair/module 结果来自 kinship split；对照见模块摘要（对照 FPR）' },
      ],
      reason: 'not_applicable_to_module_stability',
      present: false,
    };
  }
  return {
    key: 'confounder',
    label: 'CONFOUNDER / 混杂敏感性',
    status: 'not_run',
    statusText: '未运行',
    headline: '该查询没有混杂层',
    details: [
      { label: '说明', value: '实体/邻域查询只返回登记边；混杂敏感性只在 evidence_bundle 中计算' },
    ],
    reason: 'not_run_for_entity_query',
    present: false,
  };
}

function familyRow(record: EvidenceRecord, stats?: EvidenceStats | null): AnatomyRow {
  if (record.kind === 'evidence_bundle') {
    const family = record.payload.family ?? {};
    return {
      key: 'family',
      label: 'FAMILY / 校正家族（BH）',
      status: String(family.status ?? 'not_run'),
      statusText: statusWord(family.status),
      headline: family.q_value !== undefined && family.q_value !== null
        ? `q ${fmtStat(family.q_value)} · family size ${fmtValue(family.family_size)}`
        : statusWord(family.status),
      details: [
        { label: 'q（BH）', value: fmtStat(family.q_value), missing: family.q_value === undefined || family.q_value === null },
        { label: 'family size', value: fmtValue(family.family_size), missing: family.family_size === undefined || family.family_size === null },
        { label: 'q_batch', value: family.q_batch ?? 'not_recorded', missing: !family.q_batch },
        { label: 'q_outcome', value: family.q_outcome ?? 'not_recorded', missing: !family.q_outcome },
      ],
      reason: typeof family.reason === 'string' ? family.reason : null,
      present: family.q_value !== undefined && family.q_value !== null,
    };
  }
  if (record.kind === 'module_stability') {
    const payload = record.payload as ModuleStabilityPayload;
    const q = payload.scope === 'module'
      ? (Array.isArray(payload.q_range) ? payload.q_range[1] : null)
      : payload.q_value;
    const size = payload.scope === 'module' ? payload.family_size : null;
    return {
      key: 'family',
      label: 'FAMILY / 校正家族（BH）',
      status: q === null || q === undefined ? 'not_run' : 'available',
      statusText: q === null || q === undefined ? '未运行' : '已计算',
      headline: q === null || q === undefined
        ? 'BH q not_run'
        : `q ${fmtStat(q)}${size !== undefined && size !== null ? ` · family size ${fmtValue(size)}` : ''}`,
      details: [
        { label: 'unit', value: payload.family_unit ?? 'condition × module' },
        { label: 'family label', value: ('family_label' in payload ? payload.family_label : undefined) ?? '校正家族（BH）' },
        ...(payload.scope === 'module'
          ? [{ label: 'family size', value: fmtValue(payload.family_size), missing: payload.family_size === undefined }]
          : []),
      ],
      reason: null,
      present: q !== null && q !== undefined,
    };
  }
  return {
    key: 'family',
    label: 'FAMILY / 校正家族（BH）',
    status: 'not_run',
    statusText: '未运行',
    headline: stats?.pAdj !== null && stats?.pAdj !== undefined
      ? `仅边级 p_adj ${fmtStat(stats.pAdj)}；无假设家族 q`
      : '没有假设家族校正',
    details: [
      { label: '说明', value: 'query_edges / query_neighborhood 只返回边级 BH p_adj，不计算 hypothesis-family q' },
    ],
    reason: 'no_hypothesis_family',
    present: false,
  };
}

function findingSentence(
  record: EvidenceRecord,
  stats: EvidenceStats | null | undefined,
  rows: AnatomyRow[],
): { sentence: string; directionWord: string } {
  if (record.validation?.state === 'failed') {
    return { sentence: '未通过回答校验，不可作为证据', directionWord: '不可引用' };
  }
  if (record.kind === 'evidence_bundle') {
    const direct = rows.find((row) => row.key === 'direct');
    if (stats && direct?.present) {
      return {
        sentence: `${effectDirectionWord(stats)}：${statLabel(stats.statName).label} ${fmtStat(stats.estimate)}（p_adj ${fmtStat(stats.pAdj)}）`,
        directionWord: effectDirectionWord(stats),
      };
    }
    return {
      sentence: direct?.status === 'not_found'
        ? '该配对在同一条件下未找到直接关系'
        : '直接关系层未运行或不可用',
      directionWord: statusWord(direct?.status),
    };
  }
  if (record.kind === 'entity_relations' || record.kind === 'entity_neighborhood') {
    const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
    if (record.kind === 'entity_relations') return {
      sentence: !Array.isArray(record.payload.relations) ? '本卡选登范围未记录；不能据此判断全部匹配关系。' : `本卡选登 ${relations.length} 条出边${relations.length && stats
        ? `；当前展示${effectDirectionWord(stats)}（${statLabel(stats.statName).label} ${fmtStat(stats.estimate)}）` : '；不能据选登数判断全部匹配关系'}。`,
      directionWord: relations.length && stats ? effectDirectionWord(stats) : '选登范围',
    };
    if (relations.length > 0 && stats) {
      const direction = record.kind === 'entity_neighborhood' ? '双向' : '仅出边';
      return {
        sentence: `${direction} ${relations.length} 条关系；最强 ${effectDirectionWord(stats)}（${statLabel(stats.statName).label} ${fmtStat(stats.estimate)}）`,
        directionWord: effectDirectionWord(stats),
      };
    }
    return {
      sentence: '0 条关系：已查方向与模态见下方',
      directionWord: '未找到',
    };
  }
  if (record.kind === 'module_stability') {
    const payload = record.payload as ModuleStabilityPayload;
    if (payload.scope === 'module') {
      const rate = payload.stable_rate;
      return {
        sentence: `模块 ${payload.module_label ?? 'module'} 稳定率 ${rate === null || rate === undefined ? 'not_run' : `${Math.round(rate * 100)}%`}（${fmtValue(payload.stable)}/${fmtValue(payload.tested)}），报告 gate ${statusWord(payload.gate)}`,
        directionWord: statusWord(payload.gate),
      };
    }
    return {
      sentence: `${statusWord(payload.status)}：holdout ρ ${fmtStat(payload.holdout_rho)}（discovery ρ ${fmtStat(payload.discovery_rho)}）`,
      directionWord: statusWord(payload.status),
    };
  }
  return {
    sentence: `${String(record.payload.tool ?? record.provenance.tool ?? record.kind)} 工具结果`,
    directionWord: '工具结果',
  };
}

function moduleSummary(record: EvidenceRecord) {
  if (record.kind !== 'module_stability') return undefined;
  const payload = record.payload as ModuleStabilityPayload;
  if (payload.scope !== 'module') return undefined;
  const rate = payload.stable_rate;
  return {
    label: payload.module_label ?? 'module',
    stableText: `${rate === null || rate === undefined ? 'not_run' : `${Math.round(rate * 100)}%`}（${fmtValue(payload.stable)}/${fmtValue(payload.tested)}）`,
    gate: String(payload.gate ?? 'not_run'),
    controlText: `对照 FPR ${fmtStat(payload.control_false_positive_rate)}（n=${fmtValue(payload.control_n)}）`,
    familyText: `${payload.family_label ?? '校正家族（BH）'} · ${payload.family_unit ?? 'condition × module'}${payload.family_size !== undefined ? ` · n=${fmtValue(payload.family_size)}` : ''}`,
    pairs: Array.isArray(payload.pairs) ? payload.pairs : [],
  };
}

/** Module stability has two sample sizes by construction (discovery and
 *  holdout). Printing only n_holdout as "n_eff" (or implying a missing
 *  denominator) contradicts the record's own detail rows; print both with
 *  their split names instead. Module-scope records were tested on modules,
 *  so their n is the tested count, not a ratio. */
function moduleNLabel(record: EvidenceRecord): { label: string; text: string } | null {
  if (record.kind !== 'module_stability') return null;
  const payload = record.payload as ModuleStabilityPayload;
  if (payload.scope === 'module') {
    return { label: 'n（tested）', text: fmtValue(payload.tested) };
  }
  const holdout = (payload as { n_holdout?: number | null }).n_holdout;
  const discovery = (payload as { n_discovery?: number | null }).n_discovery;
  if (holdout === undefined && discovery === undefined) return null;
  return {
    label: 'n（holdout / discovery）',
    text: `${fmtValue(holdout)} / ${fmtValue(discovery)}`,
  };
}

const NEGATIVE_MISSING = ['estimate', '95% CI', 'p_adj', 'q', 'n_eff'];

function negativePrimary(record: EvidenceRecord): PrimaryNegative {
  const searched = searchedSentence(record);
  if (record.kind === 'evidence_bundle') {
    const direct = (record.payload.direct ?? {}) as Record<string, any>;
    const status = String(direct.status ?? 'not_run');
    const counts = [
      `total ${fmtValue(direct.total)}`,
      `returned ${fmtValue(direct.returned)}`,
      direct.limit !== null && direct.limit !== undefined ? `limit ${fmtValue(direct.limit)}` : null,
      direct.reason ? String(direct.reason) : null,
    ].filter(Boolean).join(' · ');
    if (status === 'not_found') {
      return {
        headline: '未找到直接关系',
        detail: '该条件未登记此配对的直接边。本次检索无法给出关联方向或效应量。',
        searchedText: [searched, counts].filter(Boolean).join(' '),
        missing: NEGATIVE_MISSING,
      };
    }
    return {
      headline: `直接关系${statusWord(status)}`,
      detail: '直接层没有可用的统计量；负结果与未运行必须分开读。',
      searchedText: [searched, counts].filter(Boolean).join(' ') || null,
      missing: NEGATIVE_MISSING,
    };
  }
  if (record.kind === 'entity_relations' || record.kind === 'entity_neighborhood') {
    const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
    if (record.kind === 'entity_relations') return {
      headline: !Array.isArray(record.payload.relations) ? '本卡选登范围未记录'
        : relations.length === 0 ? '本卡选登 0 条关系' : '本卡统计量未记录',
      detail: '本卡选登数不等于查询匹配数或返回数；未选登不能证明没有关系。',
      searchedText: searched || null,
      missing: NEGATIVE_MISSING,
    };
    const direction = record.queryDirection === 'both'
      ? '入边 + 出边'
      : record.queryDirection === 'in'
        ? '仅入边'
        : '仅出边';
    return {
      headline: relations.length === 0 ? '未找到关系' : '统计量未记录',
      detail: relations.length === 0
        ? `该实体在已查方向上没有返回关系（${direction}）；没有边不等于没有关系，方向与模态见下。`
        : '关系行存在，但主统计量缺失。',
      searchedText: searched || null,
      missing: NEGATIVE_MISSING,
    };
  }
  return {
    headline: '统计量未记录',
    detail: '该证据没有主统计量；缺失值只做核验，不推断。',
    searchedText: searched || null,
    missing: NEGATIVE_MISSING,
  };
}

/** One anatomy for every evidence surface: specimen, chip, inspector, export.
 * `selectedRelationIndex` changes the current endpoints and statistics together;
 * it never changes the record or a scientific hypothesis selection. An invalid
 * explicit index has no current row, rather than falling back to a neighbour. */
export function evidenceAnatomy(
  record: EvidenceRecord,
  selectedRelationIndex?: number,
): EvidenceAnatomy {
  const stats = record.stats ?? null;
  const linear = linearFromRecord(record);
  const provenance = record.provenance ?? {};
  const fixture = record.fixture === true || provenance.fixture === true;
  const condition = record.condition ?? provenance.condition ?? null;
  const datasetVersion = record.datasetVersion ?? provenance.datasetVersion ?? 'not_recorded';
  const relations = relationRows(record);
  const publishedRelations = record.kind === 'entity_relations';
  const chosenIndex = selectedRelationIndex !== undefined
    ? Number.isSafeInteger(selectedRelationIndex) && selectedRelationIndex >= 0 && selectedRelationIndex < relations.length
      ? selectedRelationIndex : -1
    : primaryRelationIndex(relations);
  const chosenRelation = chosenIndex >= 0 ? relations[chosenIndex] : undefined;
  const currentRelation = publishedRelations && chosenRelation ? {
    index: chosenRelation.index, edgeId: chosenRelation.edgeId,
    src: chosenRelation.srcText, dst: chosenRelation.dstText,
  } : null;
  const effectiveStats = publishedRelations ? chosenRelation?.stats : chosenRelation?.stats ?? stats;
  const rows = [
    directRow(record, effectiveStats),
    confounderRow(record),
    familyRow(record, effectiveStats),
  ];
  const finding = findingSentence(record, effectiveStats, rows);
  const primary = primaryBand(effectiveStats);
  if (!primary.available) {
    primary.negative = negativePrimary(record);
    // A negative result has no statistic to grade; "API did not return
    // confidence" would misread the absence as a data defect.
    primary.confidenceReasons = record.kind === 'entity_relations'
      ? ['本卡未提供可展示统计量，不能据此推断查询负结果'] : ['负结果，未计算统计置信度'];
  }
  const relationScope = record.kind === 'entity_relations' ? {
    published: Array.isArray(record.payload.relations) ? relations.length : null,
    selection: !relations.length ? '本卡没有可展示的关系统计量' : selectedRelationIndex !== undefined
      ? chosenIndex >= 0 ? `当前展示本卡第 ${chosenIndex + 1} 条已发表关系`
        : '当前卡片无法定位指定的发表行'
      : relations.some(relation => typeof relation.stats?.pAdj === 'number' && Number.isFinite(relation.stats.pAdj))
        ? '默认展示本卡选登中 p_adj 最小的一条' : '按本卡顺序展示，p_adj 未记录',
    boundary: '统计量、方向与统计置信度只描述本卡当前关系；本卡是选登范围，不能据此认定全体最强或完整覆盖。',
  } : undefined;
  if (relationScope) primary.note = relationScope.selection;
  const moduleN = moduleNLabel(record);
  if (moduleN) {
    primary.nEffLabel = moduleN.label;
    primary.nEffText = moduleN.text;
  }
  if (record.kind === 'module_stability' && (record.payload as ModuleStabilityPayload).scope === 'pair') {
    primary.note = 'estimate / p 取 holdout；discovery 见核验行';
  }
  return {
    header: {
      pairText: primaryText(record),
      condition: condition ?? 'not_recorded',
      conditionText: conditionText(condition),
      datasetVersion,
      genomeVersion: linear ? 'not_recorded' : GENOME_VERSION,
      capturedAt: record.capturedAt ?? null,
      fixture,
      staleness: provenance.staleness ?? 'unknown',
      validationState: record.validation?.state ?? null,
      validationText: validationWord(record.validation),
    },
    finding: {
      sentence: linear ? `LINEAR 来源报告 ${linear.total} 行；当前页 ${linear.rows.length} 行，模型背景未记录` : finding.sentence,
      directionWord: finding.directionWord,
      boundary: relationScope ? `${relationScope.boundary}${BOUNDARY_STATEMENT}` : BOUNDARY_STATEMENT,
    },
    acceptedReading: acceptedReading(record, primary),
    primary,
    rows,
    provenance: {
      analysisId: linear?.analysis_id ?? provenance.analysisId ?? 'analysis not_recorded',
      method: effectiveStats?.method ?? 'method not_recorded',
      condition: condition ?? 'not_recorded',
      datasetVersion,
      hypothesisId: provenance.hypothesisId ?? 'not_linked',
      hypothesisRevision: provenance.hypothesisRevision !== null && provenance.hypothesisRevision !== undefined
        ? `r${provenance.hypothesisRevision}`
        : 'r—',
    },
    relations,
    primaryRelationIndex: chosenIndex,
    currentRelation,
    ...(relationScope ? { relationScope } : {}),
    moduleSummary: moduleSummary(record),
  };
}
