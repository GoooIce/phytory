// Evidence record -> forest rows. The projection never invents an effect or a
// CI: absent fields stay null and the renderer shows `not_recorded`.
import type { EvidenceRecord } from '../evidence/types.ts';
import { validateFigureSpec } from './spec.ts';
import type {
  FigureCoverage,
  FigureDecision,
  FigureRow,
  ForestProjection,
} from './types.ts';

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function decisionFor(
  pAdj: number | null,
  ciLow: number | null,
  ciHigh: number | null,
  status: string | null,
): FigureDecision {
  if (status === 'refuted' || status === 'unstable' || status === 'fail') return 'drop';
  if (status === 'supported' || status === 'stable' || status === 'pass') return 'keep';
  if (ciLow !== null && ciHigh !== null) {
    if (ciLow > 0 || ciHigh < 0) return 'keep';
    return 'drop';
  }
  if (pAdj !== null) return pAdj <= 0.05 ? 'keep' : 'verify';
  return 'unknown';
}

function rowFromEdge(
  edge: Record<string, any>,
  index: number,
  fallbackEnvironment: string | null,
): FigureRow | null {
  if (!isRecord(edge)) return null;
  const evidence = isRecord(edge.evidence) ? edge.evidence : {};
  const dst = isRecord(edge.dst) ? edge.dst : {};
  const src = isRecord(edge.src) ? edge.src : {};
  const edgeId = textOrNull(edge.edge_id);
  const candidate = textOrNull(dst.id) ?? textOrNull(src.id);
  if (candidate === null) return null;
  const effect = numberOrNull(evidence.stat_value);
  const n = numberOrNull(evidence.n_eff);
  const direction = textOrNull(evidence.direction);
  // The interval must describe this very statistic. An indirect mediation
  // effect has a different estimand from evidence.stat_value.
  const ciLow = numberOrNull(evidence.ci_low);
  const ciHigh = numberOrNull(evidence.ci_high);
  const maf = numberOrNull(evidence.maf);
  return {
    id: edgeId ?? `edge-${index + 1}`,
    recordedId: edgeId,
    candidate,
    effect,
    ciLow,
    ciHigh,
    unit: textOrNull(evidence.stat_name) ?? 'stat',
    n,
    maf,
    environment: textOrNull(evidence.condition) ?? fallbackEnvironment,
    // The direct edge reports statistics, not a per-pair significance or
    // hypothesis verdict. A figure-wide threshold cannot supply that verdict.
    decision: 'unknown',
    status: null,
    note: direction ? `direction ${direction}` : null,
    thresholdMethod: null,
  };
}

function rowsFromRelations(payload: Record<string, any>, condition: string | null): FigureRow[] {
  const relations = Array.isArray(payload.relations) ? payload.relations : [];
  const rows: FigureRow[] = [];
  for (const [index, relation] of relations.entries()) {
    if (!isRecord(relation) || !isRecord(relation.edge)) continue;
    const row = rowFromEdge(relation.edge, index, condition);
    if (row) rows.push(row);
  }
  return rows;
}

const confounderDecisions = new Map<string, FigureDecision>([
  ['supported', 'keep'], ['refuted', 'drop'], ['inconclusive', 'verify'],
]);

function rowsFromBundle(payload: Record<string, any>, condition: string | null): FigureRow[] {
  const rows: FigureRow[] = [];
  const direct = isRecord(payload.direct) ? payload.direct : {};
  const edges = Array.isArray(direct.edges) ? direct.edges : [];
  for (const [index, edge] of edges.entries()) {
    const row = rowFromEdge(edge, index, condition);
    if (row) rows.push(row);
  }
  const confounder = isRecord(payload.confounder) ? payload.confounder : {};
  if (confounder.status === 'available') {
    const rho = numberOrNull(confounder.rho);
    const ciLow = numberOrNull(confounder.ci_low);
    const ciHigh = numberOrNull(confounder.ci_high);
    const outcome = textOrNull(confounder.outcome);
    rows.push({
      id: textOrNull(confounder.investigation_id) ?? 'confounder',
      recordedId: textOrNull(confounder.investigation_id),
      candidate: textOrNull(confounder.hypothesis_id) ?? 'confounder',
      effect: rho,
      ciLow,
      ciHigh,
      unit: 'partial ρ',
      n: numberOrNull(confounder.n),
      maf: null,
      environment: condition,
      decision: confounderDecisions.get(outcome ?? '') ?? 'unknown',
      status: outcome,
      note: 'confounder-controlled',
      thresholdMethod: null,
    });
  }
  return rows;
}

function rowsFromGwas(payload: Record<string, any>): FigureRow[] {
  const data = isRecord(payload.data) ? payload.data : {};
  const variants = Array.isArray(data.variants) ? data.variants : [];
  return gwasRowsFromVariants(variants, textOrNull(data.condition));
}

/** Project `query_gwas` significant variants into rows. Exported for the
 *  Workbench GWAS route, which fetches the same response directly. */
export function gwasRowsFromVariants(
  variants: unknown[],
  condition: string | null = null,
): FigureRow[] {
  const rows: FigureRow[] = [];
  for (const [index, variant] of variants.entries()) {
    if (!isRecord(variant)) continue;
    const entity = isRecord(variant.entity) ? variant.entity : {};
    const evidence = isRecord(variant.evidence) ? variant.evidence : {};
    const candidate = textOrNull(entity.id);
    if (candidate === null) continue;
    const pAdj = numberOrNull(evidence.p_adj);
    rows.push({
      id: textOrNull(evidence.edge_id) ?? `variant-${index + 1}`,
      recordedId: textOrNull(evidence.edge_id),
      candidate,
      effect: numberOrNull(evidence.stat_value),
      ciLow: null,
      ciHigh: null,
      unit: textOrNull(evidence.stat_name) ?? 'β',
      n: numberOrNull(evidence.n_eff),
      maf: numberOrNull(evidence.maf),
      environment: textOrNull(evidence.condition) ?? condition,
      decision: decisionFor(pAdj, null, null, null),
      status: null,
      note: 'significant variant',
      thresholdMethod: null,
    });
  }
  return rows;
}

function rowsFromModule(payload: Record<string, any>): FigureRow[] {
  const data = isRecord(payload.data) ? payload.data : {};
  const module = isRecord(data.module_stability) ? data.module_stability : {};
  if (module.scope !== 'pair') return [];
  const pair = isRecord(module.pair) ? module.pair : {};
  const candidate = textOrNull(pair.dst_id) ?? textOrNull(pair.src_id) ?? textOrNull(module.pair_id);
  if (candidate === null) return [];
  const effect = numberOrNull(module.holdout_rho) ?? numberOrNull(module.discovery_rho);
  const ciLow = numberOrNull(module.ci_low);
  const ciHigh = numberOrNull(module.ci_high);
  return [{
    id: textOrNull(module.pair_id) ?? candidate,
    recordedId: textOrNull(module.pair_id),
    candidate,
    effect,
    ciLow,
    ciHigh,
    unit: 'ρ (holdout)',
    n: numberOrNull(module.n_holdout) ?? numberOrNull(module.n_discovery),
    maf: null,
    environment: textOrNull(module.condition),
    decision: decisionFor(numberOrNull(module.holdout_p), ciLow, ciHigh, textOrNull(module.status)),
    status: textOrNull(module.status),
    note: textOrNull(module.reason),
    thresholdMethod: null,
  }];
}

function searchedText(record: EvidenceRecord): string | null {
  if (record.kind === 'entity_relations') return Array.isArray(record.payload.relations)
    ? `本卡选登 ${record.payload.relations.length} 条；查询匹配数与返回数以同次原生读取为准。`
    : '本卡选登数未记录；不据此推断查询范围。';
  const searched = record.searched;
  if (!searched) return null;
  const parts: string[] = [];
  if (searched.direction) parts.push(`direction ${searched.direction}`);
  if (searched.total !== null && searched.total !== undefined) {
    parts.push(`searched ${searched.total}`);
  }
  if (searched.returned !== null && searched.returned !== undefined) {
    parts.push(`returned ${searched.returned}`);
  }
  if (searched.modalities?.length) parts.push(`modalities ${searched.modalities.join('/')}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Project one record into a forest table. Unknown record kinds return an
 *  empty projection instead of guessing a statistic. */
export function forestRowsFromRecord(record: EvidenceRecord): ForestProjection {
  const payload = record.payload ?? {};
  const condition = record.condition ?? null;
  let rows: FigureRow[] = [];
  let source: ForestProjection['source'] = 'none';

  if (record.kind === 'entity_relations') {
    rows = rowsFromRelations(payload, condition);
    source = 'entity_relations';
  } else if (record.kind === 'evidence_bundle') {
    rows = rowsFromBundle(payload, condition);
    source = 'evidence_bundle';
  } else if (record.kind === 'tool_result' && payload.tool === 'query_gwas') {
    rows = rowsFromGwas(payload);
    source = 'query_gwas';
  } else if (record.kind === 'tool_result' && payload.tool === 'query_module_stability') {
    rows = rowsFromModule(payload);
    source = 'figure_spec';
  }

  const coverage: FigureCoverage = record.figureSpec?.data_ref?.coverage ?? 'not_recorded';
  const thresholdMethod = record.figureSpec?.stat?.threshold_method ?? null;
  const decorated = rows.map((row) => ({ ...row, thresholdMethod }));
  const title = record.kind === 'entity_relations' ? '本卡选登关系的效应与不确定性'
    : record.figureSpec?.read_hint ?? (decorated.length > 0 ? '候选效应与不确定性' : '没有可绘制的效应行');
  return {
    rows: decorated,
    source,
    coverage,
    title,
    searched: searchedText(record),
    missing: Array.isArray(record.figureSpec?.uncertainty?.missing)
      ? record.figureSpec.uncertainty.missing
      : [],
  };
}

export interface FigureMeta {
  chartType: string;
  coverage: string;
  nText: string;
  thresholdText: string;
}

/** Display strings for the evidence card; the component never formats a stat. */
export function figureMeta(record: EvidenceRecord): FigureMeta {
  const spec = record.figureSpec;
  return {
    chartType: spec?.chart_type ?? 'derived',
    coverage: spec?.data_ref?.coverage ?? 'not_recorded',
    nText: typeof spec?.stat?.n === 'number' ? String(spec.stat.n) : 'not_recorded',
    thresholdText: spec?.stat?.threshold_method ?? 'not_recorded',
  };
}

export interface NegativeSummary {
  rows: FigureRow[];
  dropped: number;
  verify: number;
  unrecorded: number;
  searched: string | null;
  missing: string[];
}

/** The negative panel keeps failed and unresolved candidates visible. */
export function negativeSummary(projection: ForestProjection): NegativeSummary {
  const rows = projection.rows.filter(
    (row) => row.decision === 'drop' || row.decision === 'verify',
  );
  return {
    rows,
    dropped: rows.filter((row) => row.decision === 'drop').length,
    verify: rows.filter((row) => row.decision === 'verify').length,
    unrecorded: projection.rows.filter((row) => row.decision === 'unknown').length,
    searched: projection.searched,
    missing: projection.missing,
  };
}

/** Bind an accepted forest declaration to all of its actual rows before display. */
export function declaredForest(record: EvidenceRecord): { plot: ForestProjection; issue?: never } | { plot?: never; issue: string } {
  const spec = record.figureSpec;
  if (!spec) return { issue: '原记录没有可用的图形声明。' };
  if (!record.datasetVersion || !validateFigureSpec(spec, record.datasetVersion).ok) return { issue: '无法核对图形声明与数据版本。' };
  if (spec.chart_type !== 'forest') return { issue: `原记录声明的图形类型为 ${spec.chart_type}。` };
  const plot = forestRowsFromRecord(record);
  const references = spec.data_ref.evidence_ids ?? [];
  const ids = new Set(references);
  const rows = plot.rows.filter(row => row.recordedId && ids.has(row.recordedId));
  const effect = spec.stat.effect;
  if (!ids.size || ids.size !== references.length || rows.length !== ids.size
    || new Set(rows.map(row => row.recordedId)).size !== ids.size) return { issue: '无法在原产物中找到该图的全部证据行。' };
  if (!effect || rows.some(row => row.effect === null || row.ciLow === null || row.ciHigh === null
    || row.ciLow > row.effect || row.effect > row.ciHigh || row.unit !== effect.unit || row.unit === 'stat'
    || row.environment !== record.condition)
    || !rows.some(row => row.effect === effect.value && row.ciLow === effect.ci_low && row.ciHigh === effect.ci_high)) {
    return { issue: '声明引用行的条件、效应、置信区间或原统计单位无法核对。可查看原记录。' };
  }
  return { plot: { ...plot, rows } };
}
