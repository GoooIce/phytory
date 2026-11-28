// Workbench-side mirror of the answer-envelope `figure_spec` rules (ADR 0015).
// The adapters are authoritative; this copy keeps the UI fail-closed when a
// record is projected from a fixture or an older session.
import type {
  FigureChartType,
  FigureCoverage,
  FigureSpec,
  FigureValidation,
} from './types.ts';

export const FIGURE_SPEC_VERSION = 'figure-spec/1';
export const FIGURE_CHART_TYPES: FigureChartType[] = [
  'forest',
  'variant_track',
  'manhattan',
  'locuszoom',
  'qq',
  'evidence_matrix',
  'distribution',
  'heatmap',
  'dotplot',
  'evidence_graph',
];
export const FIGURE_ENCODING_KEYS = [
  'x', 'x2', 'y', 'y2', 'color', 'size', 'shape', 'alpha', 'line_width',
  'label', 'facet', 'order', 'aggregation', 'scale',
] as const;
const CHART_ENCODING: Record<FigureChartType, string[]> = {
  forest: ['x', 'x2', 'y'],
  variant_track: ['x', 'y'],
  manhattan: ['x', 'y'],
  locuszoom: ['x', 'y'],
  qq: ['x', 'y'],
  evidence_matrix: ['x', 'y', 'color'],
  distribution: ['x', 'y'],
  heatmap: ['x', 'y', 'color'],
  dotplot: ['x', 'y', 'size'],
  evidence_graph: ['x', 'y'],
};
export const FIGURE_P_AXIS_CHARTS: FigureChartType[] = [
  'manhattan', 'qq', 'variant_track', 'locuszoom',
];
export const FIGURE_P_FORBIDDEN_CHANNELS = ['color', 'size', 'alpha', 'line_width'];
export const FIGURE_THRESHOLD_METHODS = [
  'bonferroni_meff', 'permutation', 'fdr_bh', 'none', 'not_applicable',
];
export const FIGURE_COVERAGES: FigureCoverage[] = [
  'full_scan', 'scan_summary', 'significant_only', 'reported_only', 'not_recorded',
];
const UNCERTAINTY_STATUSES = ['supported', 'refuted', 'inconclusive', 'not_recorded'];
const UNCERTAINTY_LEVELS = ['high', 'medium', 'low', 'not_recorded'];
const GENE_TRACK_STATES = ['present', 'not_recorded'];
const SPEC_KEYS = [
  'schema_version', 'fig_id', 'chart_type', 'data_ref', 'encoding', 'stat',
  'uncertainty', 'read_hint', 'alt_text', 'spec_hash', 'caveats',
];
const DATA_REF_KEYS = [
  'dataset_version', 'evidence_ids', 'analysis_id', 'as_of', 'coverage',
  'content_sha256', 'p_distribution', 'ld_panel', 'gene_track', 'node_count',
];
const STAT_KEYS = [
  'n', 'threshold', 'threshold_method', 'effect', 'environment_count', 'maf',
];
const EFFECT_KEYS = ['value', 'ci_low', 'ci_high', 'unit'];
const UNCERTAINTY_KEYS = ['status', 'level', 'reason', 'missing'];

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isHex64(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function isStrList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function pLike(value: unknown): boolean {
  return typeof value === 'string'
    && /(^|[_\W])(p|p_raw|p_adj|pvalue|p_value|fdr|q|q_value)($|[_\W])/i.test(value);
}

/** Coverage rule shared by declarations and the existing GWAS result reader. */
export function permitsGwasFigure(
  chart: 'manhattan' | 'variant_track', coverage: string | null, aggregation: unknown,
): boolean {
  if (chart === 'manhattan') return coverage === 'full_scan' || (coverage === 'scan_summary' && aggregation === 'min_p');
  return coverage === 'significant_only' || coverage === 'reported_only' || coverage === 'full_scan' || coverage === 'scan_summary';
}

/**
 * Validate the declaration, not the data. Numeric grounding against the
 * completed tool results is checked by the Python/JS adapters before a record
 * exists. This projection catches shape, chart/coverage, and p-channel drift.
 */
export function validateFigureSpec(
  value: unknown,
  datasetVersion?: string | null,
): FigureValidation {
  if (value === undefined || value === null) return { ok: true, errors: [] };
  if (!isRecord(value)) return { ok: false, errors: ['FIGURE_SHAPE_INVALID'] };
  const errors: string[] = [];
  const spec = value as Record<string, any>;

  const unknown = Object.keys(spec).filter((key) => !SPEC_KEYS.includes(key));
  if (unknown.length > 0) errors.push('FIGURE_SHAPE_INVALID');
  if (spec.schema_version !== FIGURE_SPEC_VERSION) errors.push('FIGURE_SHAPE_INVALID');
  if (typeof spec.fig_id !== 'string' || spec.fig_id.trim() === '') {
    errors.push('FIGURE_SHAPE_INVALID');
  }

  const chart = FIGURE_CHART_TYPES.includes(spec.chart_type)
    ? spec.chart_type as FigureChartType
    : null;
  if (chart === null) errors.push('FIGURE_CHART_NOT_ALLOWED');

  const dataRef = isRecord(spec.data_ref) ? spec.data_ref : {};
  if (!isRecord(spec.data_ref)) errors.push('FIGURE_SHAPE_INVALID');
  if (Object.keys(dataRef).some((key) => !DATA_REF_KEYS.includes(key))) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (typeof dataRef.dataset_version !== 'string' || dataRef.dataset_version.trim() === '') {
    errors.push('FIGURE_SHAPE_INVALID');
  } else if (datasetVersion && dataRef.dataset_version !== datasetVersion) {
    errors.push('DATASET_VERSION_MISMATCH');
  }
  if (dataRef.evidence_ids !== undefined && dataRef.evidence_ids !== null
    && !isStrList(dataRef.evidence_ids)) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (dataRef.analysis_id !== undefined && dataRef.analysis_id !== null
    && (typeof dataRef.analysis_id !== 'string' || dataRef.analysis_id.trim() === '')) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  const hasRef = (isStrList(dataRef.evidence_ids) && dataRef.evidence_ids.length > 0)
    || (typeof dataRef.analysis_id === 'string' && dataRef.analysis_id.trim() !== '');
  if (!hasRef) errors.push('FIGURE_SHAPE_INVALID');
  if (typeof dataRef.as_of !== 'string' || dataRef.as_of.trim() === '') {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  const coverage = FIGURE_COVERAGES.includes(dataRef.coverage)
    ? dataRef.coverage as FigureCoverage
    : null;
  if (coverage === null) errors.push('FIGURE_SHAPE_INVALID');
  if (!isHex64(dataRef.content_sha256)) errors.push('FIGURE_SHAPE_INVALID');
  for (const key of ['p_distribution', 'ld_panel']) {
    if (key in dataRef && typeof dataRef[key] !== 'boolean') {
      errors.push('FIGURE_SHAPE_INVALID');
    }
  }
  if ('gene_track' in dataRef && !GENE_TRACK_STATES.includes(dataRef.gene_track)) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if ('node_count' in dataRef
    && (!isInt(dataRef.node_count) || dataRef.node_count < 0 || dataRef.node_count > 20)) {
    errors.push('FIGURE_SHAPE_INVALID');
  }

  const encoding = isRecord(spec.encoding) ? spec.encoding : {};
  if (!isRecord(spec.encoding)) errors.push('FIGURE_SHAPE_INVALID');
  if (Object.keys(encoding).some((key) => !(FIGURE_ENCODING_KEYS as readonly string[]).includes(key))) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (Object.values(encoding).some((value) => typeof value !== 'string' || value.trim() === '')) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (chart !== null) {
    for (const key of CHART_ENCODING[chart]) {
      if (!Object.hasOwn(encoding, key)) errors.push('FIGURE_SHAPE_INVALID');
    }
  }
  for (const channel of FIGURE_P_FORBIDDEN_CHANNELS) {
    if (pLike(encoding[channel])) errors.push('FIGURE_CHANNEL_NOT_ALLOWED');
  }
  if (chart !== null && !FIGURE_P_AXIS_CHARTS.includes(chart)) {
    for (const axis of ['x', 'x2', 'y', 'y2']) {
      if (pLike(encoding[axis])) errors.push('FIGURE_CHANNEL_NOT_ALLOWED');
    }
  }

  const stat = isRecord(spec.stat) ? spec.stat : {};
  if (!isRecord(spec.stat)) errors.push('FIGURE_SHAPE_INVALID');
  if (Object.keys(stat).some((key) => !STAT_KEYS.includes(key))) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (!(coverage === 'reported_only' && stat.n === null) && (!isInt(stat.n) || stat.n < 0)) errors.push('FIGURE_SHAPE_INVALID');
  if (stat.threshold !== undefined && stat.threshold !== null && !isFiniteNumber(stat.threshold)) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (!FIGURE_THRESHOLD_METHODS.includes(stat.threshold_method)) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (stat.effect !== undefined && stat.effect !== null) {
    if (!isRecord(stat.effect)) {
      errors.push('FIGURE_SHAPE_INVALID');
    } else {
      if (Object.keys(stat.effect).some((key) => !EFFECT_KEYS.includes(key))) {
        errors.push('FIGURE_SHAPE_INVALID');
      }
      for (const key of ['value', 'ci_low', 'ci_high']) {
        if (!isFiniteNumber(stat.effect[key])) errors.push('FIGURE_SHAPE_INVALID');
      }
      if (typeof stat.effect.unit !== 'string' || stat.effect.unit.trim() === '') {
        errors.push('FIGURE_SHAPE_INVALID');
      }
    }
  }
  if ('environment_count' in stat
    && (!isInt(stat.environment_count) || stat.environment_count < 0)) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if ('maf' in stat && (!isFiniteNumber(stat.maf) || stat.maf < 0 || stat.maf > 1)) {
    errors.push('FIGURE_SHAPE_INVALID');
  }

  const uncertainty = isRecord(spec.uncertainty) ? spec.uncertainty : {};
  if (!isRecord(spec.uncertainty)) errors.push('FIGURE_SHAPE_INVALID');
  if (Object.keys(uncertainty).some((key) => !UNCERTAINTY_KEYS.includes(key))) {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (!UNCERTAINTY_STATUSES.includes(uncertainty.status)) errors.push('FIGURE_SHAPE_INVALID');
  if (!UNCERTAINTY_LEVELS.includes(uncertainty.level)) errors.push('FIGURE_SHAPE_INVALID');
  if (typeof uncertainty.reason !== 'string' || uncertainty.reason.trim() === '') {
    errors.push('FIGURE_SHAPE_INVALID');
  }
  if (!isStrList(uncertainty.missing)) errors.push('FIGURE_SHAPE_INVALID');

  for (const key of ['read_hint', 'alt_text']) {
    if (typeof spec[key] !== 'string' || spec[key].trim() === '') {
      errors.push('FIGURE_SHAPE_INVALID');
    }
  }
  if (!isHex64(spec.spec_hash)) errors.push('FIGURE_SHAPE_INVALID');
  if (!isStrList(spec.caveats)) errors.push('FIGURE_SHAPE_INVALID');

  if (chart === 'forest' && !isRecord(stat.effect)) errors.push('FIGURE_DATA_INCOMPLETE');
  if ((chart === 'manhattan' || chart === 'variant_track') && !permitsGwasFigure(chart, coverage, encoding.aggregation)) {
    errors.push('FIGURE_DATA_INCOMPLETE');
  }
  if (chart === 'qq') {
    if (dataRef.p_distribution !== true) errors.push('FIGURE_DATA_INCOMPLETE');
    if (coverage !== 'full_scan' && coverage !== 'scan_summary') {
      errors.push('FIGURE_DATA_INCOMPLETE');
    }
  }
  if (chart === 'locuszoom') {
    if (dataRef.ld_panel !== true) errors.push('FIGURE_DATA_INCOMPLETE');
    if (!GENE_TRACK_STATES.includes(dataRef.gene_track)) errors.push('FIGURE_DATA_INCOMPLETE');
  }
  if (chart === 'evidence_graph'
    && (!isInt(dataRef.node_count) || dataRef.node_count < 0 || dataRef.node_count > 20)) {
    errors.push('FIGURE_DATA_INCOMPLETE');
  }

  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

export function figureSpecFromAnswer(answer: unknown): FigureSpec | null {
  if (!isRecord(answer) || !isRecord(answer.figure_spec)) return null;
  return answer.figure_spec as unknown as FigureSpec;
}
