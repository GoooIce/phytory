/**
 * Additive `analysis-chart/1` contract and fail-closed validator (ADR 0036).
 *
 * Strictly separate from ADR 0015 `figure-spec/1`: exploratory or user-data
 * statistical charts carry explicit engine/script/data provenance and never
 * impersonate validated frozen-dataset `EvidenceRecord` items.
 */
import { z } from 'zod';
import { assembleVegaLite, vlGetTemplateDef } from 'flint-chart/vegalite';
import type { SessionTurn } from '../session-turns.ts';
import { applyChinaMapBoundaries } from './china-map-registry.ts';

export const ANALYSIS_CHART_SCHEMA_VERSION = 'analysis-chart/1' as const;

export const StatEngineSchema = z.enum(['python', 'r', 'none']);
export type StatEngine = z.infer<typeof StatEngineSchema>;

export const DatasetSourceSchema = z.enum(['user_file', 'workspace', 'frozen_dataset']);
export type DatasetSource = z.infer<typeof DatasetSourceSchema>;

export const MockPlaceholderDatasetSourceSchema = z.string().min(1).refine(
  value => /mock|placeholder/i.test(value),
  { message: 'mock_placeholder 模式的 dataset_source 必须显式包含 mock 或 placeholder 标记' },
);

export const AnalysisChartDataModeSchema = z.enum(['verified_data', 'mock_placeholder']);
export type AnalysisChartDataMode = z.infer<typeof AnalysisChartDataModeSchema>;

export const AnalysisChartArtifactSchema = z.object({
  kind: z.string().min(1),
  workspace_path: z.string().min(1),
});
export type AnalysisChartArtifact = z.infer<typeof AnalysisChartArtifactSchema>;

export const AnalysisChartRendererSchema = z.enum([
  'flint',
  'meta_forest',
  'nomogram',
  'publication_asset',
]);
export type AnalysisChartRenderer = z.infer<typeof AnalysisChartRendererSchema>;

export const AnalysisChartProvenanceSchema = z.object({
  stat_engine: StatEngineSchema,
  script_ref: z.string().min(1),
  data_sha256: z.string().min(1),
  dataset_source: z.union([DatasetSourceSchema, MockPlaceholderDatasetSourceSchema]),
  packages: z.array(z.string().min(1)),
  engine_version: z.string().min(1).optional(),
  runtime_note: z.string().min(1).optional(),
  script_content: z.string().optional(),
});
export type AnalysisChartProvenance = z.infer<typeof AnalysisChartProvenanceSchema>;

export const PublicationAssetSchema = z.object({
  svg_path: z.string().min(1).optional(),
  pdf_path: z.string().min(1).optional(),
  svg_content: z.string().min(1).optional(),
  pdf_data_base64: z.string().min(1).optional(),
  dpi: z.number().positive().optional(),
  aspect_ratio: z.number().positive().optional(),
  width_mm: z.number().positive().optional(),
  height_mm: z.number().positive().optional(),
}).refine(
  asset => Boolean(asset.svg_path || asset.pdf_path || asset.svg_content || asset.pdf_data_base64),
  { message: 'publication_asset 必须至少提供 svg_path、pdf_path、svg_content 或 pdf_data_base64 之一' },
);
export type PublicationAsset = z.infer<typeof PublicationAssetSchema>;

export const MetaForestStudyRowSchema = z.object({
  id: z.string().min(1).optional(),
  label: z.string().min(1),
  effect: z.number().finite(),
  ciLow: z.number().finite(),
  ciHigh: z.number().finite(),
  weight: z.number().finite().nonnegative(),
  events: z.number().finite().nonnegative().optional(),
  n: z.number().finite().positive().optional(),
  eventsControl: z.number().finite().nonnegative().optional(),
  nControl: z.number().finite().positive().optional(),
  mean: z.number().finite().optional(),
  sd: z.number().finite().nonnegative().optional(),
  meanControl: z.number().finite().optional(),
  sdControl: z.number().finite().nonnegative().optional(),
  subgroup: z.string().min(1).optional(),
  pValue: z.number().finite().min(0).max(1).optional(),
}).refine(row => row.ciLow <= row.ciHigh, {
  message: 'MetaForest 研究行的 ciLow 不得大于 ciHigh',
});
export type MetaForestStudyRow = z.infer<typeof MetaForestStudyRowSchema>;

const MetaForestPooledBaseSchema = z.object({
  label: z.string().min(1).optional(),
  effect: z.number().finite(),
  ciLow: z.number().finite(),
  ciHigh: z.number().finite(),
  model: z.enum(['fixed', 'random']),
  i2: z.number().finite().min(0).max(100),
  qStat: z.number().finite().nonnegative(),
  qP: z.number().finite().min(0).max(1),
  tau2: z.number().finite().nonnegative().optional(),
  zStat: z.number().finite().optional(),
  pValue: z.number().finite().min(0).max(1).optional(),
});

export const MetaForestPooledSchema = MetaForestPooledBaseSchema.refine(pooled => pooled.ciLow <= pooled.ciHigh, {
  message: 'MetaForest 合并效应的 ciLow 不得大于 ciHigh',
});
export type MetaForestPooled = z.infer<typeof MetaForestPooledSchema>;

export const MetaForestSubgroupSchema = MetaForestPooledBaseSchema.extend({
  subgroup: z.string().min(1),
}).refine(pooled => pooled.ciLow <= pooled.ciHigh, {
  message: 'MetaForest 亚组合并效应的 ciLow 不得大于 ciHigh',
});

export const MetaForestPayloadSchema = z.object({
  kind: z.literal('meta_forest').default('meta_forest'),
  mode: z.enum(['stratified_regression', 'single_rate', 'two_arm_rate', 'single_arm_mean', 'two_arm_mean']).default('two_arm_rate'),
  effectMeasure: z.string().min(1).default('OR'),
  nullValue: z.number().finite().default(1),
  logScale: z.boolean().default(false),
  rows: z.array(MetaForestStudyRowSchema).min(1),
  subgroups: z.array(MetaForestSubgroupSchema).optional(),
  pooled: MetaForestPooledSchema,
});
export type MetaForestPayload = z.infer<typeof MetaForestPayloadSchema>;

export const NomogramContinuousPredictorSchema = z.object({
  name: z.string().min(1),
  label: z.string().min(1),
  kind: z.literal('continuous'),
  min: z.number().finite(),
  max: z.number().finite(),
  step: z.number().positive().optional(),
  defaultValue: z.number().finite().optional(),
  unit: z.string().optional(),
  coefficient: z.number().finite(),
  reference: z.number().finite().default(0),
});

export const NomogramCategoricalLevelSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  coefficient: z.number().finite(),
});

export const NomogramCategoricalPredictorSchema = z.object({
  name: z.string().min(1),
  label: z.string().min(1),
  kind: z.literal('categorical'),
  levels: z.array(NomogramCategoricalLevelSchema).min(2),
  defaultValue: z.string().min(1).optional(),
});

export const NomogramPredictorSchema = z.discriminatedUnion('kind', [
  NomogramContinuousPredictorSchema,
  NomogramCategoricalPredictorSchema,
]);
export type NomogramPredictor = z.infer<typeof NomogramPredictorSchema>;

export const NomogramHorizonSchema = z.object({
  label: z.string().min(1),
  time: z.number().positive(),
  baselineSurvival: z.number().gt(0).lt(1),
});

export const NomogramPayloadSchema = z.object({
  kind: z.literal('nomogram').default('nomogram'),
  modelType: z.enum(['logistic', 'cox']),
  outcomeLabel: z.string().min(1).default('事件概率'),
  intercept: z.number().finite().default(0),
  baselineSurvivals: z.array(NomogramHorizonSchema).optional(),
  predictors: z.array(NomogramPredictorSchema).min(1),
  maxAxisPoints: z.number().positive().default(100),
}).superRefine((val, ctx) => {
  val.predictors.forEach((pred, index) => {
    if (pred.kind === 'continuous' && pred.max <= pred.min) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['predictors', index, 'max'],
        message: 'Nomogram 连续变量必须满足 max > min',
      });
    }
  });
  if (val.modelType === 'cox' && (!val.baselineSurvivals || val.baselineSurvivals.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['baselineSurvivals'],
      message: 'Cox 列线图必须至少提供一个时间点的 baselineSurvivals',
    });
  }
});
export type NomogramPayload = z.infer<typeof NomogramPayloadSchema>;

export const FlintSpecSchema = z.object({
  data: z.union([
    z.object({ values: z.array(z.record(z.string(), z.unknown())) }),
    z.object({ url: z.string().min(1) }),
  ]),
  chart_spec: z.object({
    chartType: z.string().min(1),
    title: z.string().optional(),
    subtitle: z.string().optional(),
    label: z.string().optional(),
    source: z.union([
      z.string(),
      z.object({ text: z.string(), href: z.string().optional() }),
    ]).optional(),
    encodings: z.record(z.string(), z.unknown()),
    baseSize: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
    canvasSize: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
    chartProperties: z.record(z.string(), z.unknown()).optional(),
  }).passthrough(),
  semantic_types: z.record(z.string(), z.unknown()).optional(),
  theme_spec: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
  interaction_spec: z.record(z.string(), z.unknown()).optional(),
  updates: z.array(z.record(z.string(), z.unknown())).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
  field_display_names: z.record(z.string(), z.string()).optional(),
}).passthrough();
export type FlintSpecInput = z.infer<typeof FlintSpecSchema>;

export const AnalysisChartPayloadSchema = z.object({
  schema_version: z.literal(ANALYSIS_CHART_SCHEMA_VERSION),
  id: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  subtitle: z.string().min(1).optional(),
  renderer: AnalysisChartRendererSchema,
  flint_spec: FlintSpecSchema.optional(),
  model_payload: z.union([MetaForestPayloadSchema, NomogramPayloadSchema]).optional(),
  provenance: AnalysisChartProvenanceSchema,
  publication_asset: PublicationAssetSchema.optional(),
  journal_profile: z.string().min(1).optional(),
  reference_excerpt_ref: z.string().min(1).optional(),
  data_mode: AnalysisChartDataModeSchema.optional(),
  source_data_sha256: z.string().min(1).optional(),
  artifacts: z.array(AnalysisChartArtifactSchema).optional(),
  map_attribution: z.object({
    mapApprovalNo: z.string().min(1),
    source: z.string().min(1),
    version: z.string().optional(),
  }).optional(),
}).superRefine((payload, ctx) => {
  if (payload.data_mode !== 'mock_placeholder' && !DatasetSourceSchema.safeParse(payload.provenance.dataset_source).success) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['provenance', 'dataset_source'],
      message: '非 mock_placeholder 模式下 dataset_source 必须为 user_file、workspace 或 frozen_dataset',
    });
  }
  if (payload.renderer === 'flint' && !payload.flint_spec) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['flint_spec'],
      message: "renderer 为 'flint' 时必须提供 flint_spec",
    });
  }
  if (payload.renderer === 'meta_forest') {
    if (!payload.model_payload || payload.model_payload.kind !== 'meta_forest') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['model_payload'],
        message: "renderer 为 'meta_forest' 时必须提供合法的 MetaForestPayload",
      });
    }
  }
  if (payload.renderer === 'nomogram') {
    if (!payload.model_payload || payload.model_payload.kind !== 'nomogram') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['model_payload'],
        message: "renderer 为 'nomogram' 时必须提供合法的 NomogramPayload",
      });
    }
  }
  if (payload.renderer === 'publication_asset' && !payload.publication_asset) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['publication_asset'],
      message: "renderer 为 'publication_asset' 时必须提供 publication_asset",
    });
  }
});

export type AnalysisChartPayload = z.infer<typeof AnalysisChartPayloadSchema>;

export type AnalysisChartValidationResult =
  | {
      ok: true;
      value: AnalysisChartPayload;
      warnings: string[];
      computedSize?: { width: number; height: number };
    }
  | {
      ok: false;
      errors: string[];
      provenance?: AnalysisChartProvenance;
      rawTitle?: string;
    };

function extractPartialProvenance(input: unknown): { provenance?: AnalysisChartProvenance; rawTitle?: string } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return {};
  const record = input as Record<string, unknown>;
  const parsedProv = AnalysisChartProvenanceSchema.safeParse(record.provenance);
  const rawTitle = typeof record.title === 'string' && record.title.trim()
    ? record.title.trim()
    : typeof (record.flint_spec as Record<string, unknown> | undefined)?.chart_spec === 'object'
      && typeof ((record.flint_spec as Record<string, unknown>).chart_spec as Record<string, unknown>).title === 'string'
      ? String(((record.flint_spec as Record<string, unknown>).chart_spec as Record<string, unknown>).title)
      : undefined;
  return {
    ...(parsedProv.success ? { provenance: parsedProv.data } : {}),
    ...(rawTitle ? { rawTitle } : {}),
  };
}

const MAX_INLINE_DATA_ROWS = 100_000;
const MAX_CANVAS_DIM = 4_000;

/**
 * Canonical mapping from ADR-0020 extended/lowercase chartType aliases to
 * `flint-chart/vegalite` built-in template names.
 */
const FLINT_CHART_TYPE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  heatmap: 'Heatmap',
  binned_scatter: 'Scatter Plot',
  longitudinal_trajectory: 'Line Chart',
  bar: 'Bar Chart',
  line: 'Line Chart',
  scatter: 'Scatter Plot',
  histogram: 'Histogram',
  boxplot: 'Boxplot',
  area: 'Area Chart',
  violin: 'Violin Plot',
  density: 'Density Plot',
});

/**
 * Deterministically normalize extended ADR-0020 chart type aliases (`heatmap`,
 * `binned_scatter`, `longitudinal_trajectory`, etc.) and semantic channel aliases
 * (`count` -> `size`, `density` -> `color`, `subject`/`series` -> `detail`)
 * into canonical `flint-chart/vegalite` templates without mutating the input.
 */
export function normalizeFlintSpecAliases(spec: Record<string, unknown>): Record<string, unknown> {
  const rawChartSpec = spec.chart_spec;
  if (!rawChartSpec || typeof rawChartSpec !== 'object' || Array.isArray(rawChartSpec)) {
    return spec;
  }
  const chartSpec = rawChartSpec as Record<string, unknown>;
  const rawType = typeof chartSpec.chartType === 'string' ? chartSpec.chartType.trim() : '';
  if (!rawType) return spec;

  const lower = rawType.toLowerCase();
  const mappedType = FLINT_CHART_TYPE_ALIASES[lower];
  if (!mappedType) return spec;

  const rawEncodings = chartSpec.encodings && typeof chartSpec.encodings === 'object' && !Array.isArray(chartSpec.encodings)
    ? { ...(chartSpec.encodings as Record<string, unknown>) }
    : {};

  if (lower === 'binned_scatter') {
    if (rawEncodings.count !== undefined && rawEncodings.size === undefined) {
      rawEncodings.size = rawEncodings.count;
      delete rawEncodings.count;
    }
    if (rawEncodings.density !== undefined && rawEncodings.color === undefined) {
      rawEncodings.color = rawEncodings.density;
      delete rawEncodings.density;
    }
  } else if (lower === 'longitudinal_trajectory') {
    if (rawEncodings.subject !== undefined && rawEncodings.detail === undefined) {
      rawEncodings.detail = rawEncodings.subject;
      delete rawEncodings.subject;
    }
    if (rawEncodings.series !== undefined && rawEncodings.detail === undefined) {
      rawEncodings.detail = rawEncodings.series;
      delete rawEncodings.series;
    }
    if (rawEncodings.time !== undefined && rawEncodings.x === undefined) {
      rawEncodings.x = rawEncodings.time;
      delete rawEncodings.time;
    }
  } else if (lower === 'heatmap') {
    if (rawEncodings.value !== undefined && rawEncodings.color === undefined) {
      rawEncodings.color = rawEncodings.value;
      delete rawEncodings.value;
    }
  }

  return {
    ...spec,
    chart_spec: {
      ...chartSpec,
      chartType: mappedType,
      encodings: rawEncodings,
    },
  };
}

/**
 * Extract the clicked/committed data record from a `flint-chart` interaction event
 * (`FlintInteractionEventDetail`), ignoring hover/preview gestures and empty hits.
 */
export function extractSelectedDatumFromFlintEvent(detail: unknown): Record<string, unknown> | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const ev = (detail as { event?: unknown }).event;
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
  const eventRec = ev as {
    phase?: unknown;
    target?: {
      elements?: ReadonlyArray<{
        value?: unknown;
        records?: readonly unknown[];
      }>;
    } | null;
  };
  if (eventRec.phase !== 'commit') return null;
  const firstEl = eventRec.target?.elements?.[0];
  if (!firstEl) return null;

  const firstRecord = Array.isArray(firstEl.records) ? firstEl.records[0] : null;
  if (firstRecord && typeof firstRecord === 'object' && !Array.isArray(firstRecord) && Object.keys(firstRecord).length > 0) {
    return firstRecord as Record<string, unknown>;
  }
  if (firstEl.value && typeof firstEl.value === 'object' && !Array.isArray(firstEl.value) && Object.keys(firstEl.value).length > 0) {
    return firstEl.value as Record<string, unknown>;
  }
  return null;
}

function validateVegaLiteSpec(rawSpec: Record<string, unknown>): {
  valid: boolean;
  errors: string[];
  warnings: string[];
  computedSize?: { width: number; height: number };
} {
  const spec = normalizeFlintSpecAliases(rawSpec);
  const errors: string[] = [];
  const dataObj = spec.data as { values?: unknown[]; url?: string } | undefined;
  const chartSpec = spec.chart_spec as {
    chartType?: string;
    encodings?: Record<string, unknown>;
    baseSize?: { width: number; height: number };
    canvasSize?: { width: number; height: number };
  } | undefined;

  if (!dataObj || !Array.isArray(dataObj.values)) {
    errors.push('[missing_data] flint_spec.data.values 必须为内联数据行数组');
    return { valid: false, errors, warnings: [] };
  }
  if (dataObj.values.length > MAX_INLINE_DATA_ROWS) {
    errors.push(`[row_limit] 数据行数 ${dataObj.values.length} 超过上限 ${MAX_INLINE_DATA_ROWS}`);
    return { valid: false, errors, warnings: [] };
  }
  for (const dim of [chartSpec?.baseSize, chartSpec?.canvasSize]) {
    if (dim && (dim.width > MAX_CANVAS_DIM || dim.height > MAX_CANVAS_DIM)) {
      errors.push(`[canvas_limit] 画布尺寸超过上限 ${MAX_CANVAS_DIM}px`);
      return { valid: false, errors, warnings: [] };
    }
  }

  const chartType = String(chartSpec?.chartType ?? '');
  const templateDef = vlGetTemplateDef(chartType);
  if (!templateDef) {
    errors.push(`[assembly_failed] Unknown chart type: ${chartType}`);
    return { valid: false, errors, warnings: [] };
  }

  const encodings = chartSpec?.encodings ?? {};
  const allowedChannels = new Set<string>(templateDef.channels ?? []);
  const availableFields = new Set<string>();
  for (const row of dataObj.values.slice(0, 50)) {
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      for (const key of Object.keys(row as Record<string, unknown>)) availableFields.add(key);
    }
  }
  for (const [channel, rawEnc] of Object.entries(encodings)) {
    if (allowedChannels.size > 0 && !allowedChannels.has(channel)) {
      errors.push(`[invalid_channel] 通道 "${channel}" 不被 ${chartType} 支持`);
      continue;
    }
    const fieldName = typeof rawEnc === 'string'
      ? rawEnc
      : (rawEnc && typeof rawEnc === 'object' && typeof (rawEnc as Record<string, unknown>).field === 'string')
        ? String((rawEnc as Record<string, unknown>).field)
        : null;
    if (fieldName && availableFields.size > 0 && !availableFields.has(fieldName)) {
      errors.push(`[missing_field] 通道 "${channel}" 引用的字段 "${fieldName}" 不在 data.values 中`);
    }
  }
  if (errors.length > 0) {
    return { valid: false, errors, warnings: [] };
  }

  try {
    const assembled = assembleVegaLite(spec as unknown as Parameters<typeof assembleVegaLite>[0]) as {
      _warnings?: Array<{ code?: string; message?: string; severity?: string }>;
      _width?: number;
      _height?: number;
    };
    const rawWarnings = Array.isArray(assembled?._warnings) ? assembled._warnings : [];
    const assemblyErrors = rawWarnings
      .filter(item => item.severity === 'error')
      .map(item => `[${item.code ?? 'assembly_error'}] ${item.message ?? 'Flint 编译错误'}`);
    if (assemblyErrors.length > 0) {
      return { valid: false, errors: assemblyErrors, warnings: [] };
    }
    const warnings = rawWarnings
      .filter(item => item.severity !== 'error')
      .map(item => `[${item.code ?? 'warning'}] ${item.message ?? ''}`);
    const computedSize = typeof assembled?._width === 'number' && typeof assembled?._height === 'number'
      ? { width: assembled._width, height: assembled._height }
      : undefined;
    return { valid: true, errors: [], warnings, ...(computedSize ? { computedSize } : {}) };
  } catch (error) {
    return {
      valid: false,
      errors: [`[assembly_failed] ${error instanceof Error ? error.message : String(error)}`],
      warnings: [],
    };
  }
}

/**
 * Pure, fail-closed validator combining Zod contract validation and
 * Vega-Lite-only `flint-chart/vegalite` assembly checks (ADR 0036). Never throws.
 */
export function validateAnalysisChart(input: unknown): AnalysisChartValidationResult {
  const partial = extractPartialProvenance(input);
  const parsed = AnalysisChartPayloadSchema.safeParse(input);
  if (!parsed.success) {
    const errors = parsed.error.issues.map(issue => {
      const loc = issue.path.length > 0 ? issue.path.join('.') : 'root';
      return `${loc}: ${issue.message}`;
    });
    return {
      ok: false,
      errors,
      ...partial,
    };
  }

  const value = parsed.data;
  if (value.renderer === 'flint' && value.flint_spec) {
    // Reject remote URLs in data or boundaries to guarantee offline/LAN safety.
    if ('url' in value.flint_spec.data && /^https?:\/\//i.test(value.flint_spec.data.url)) {
      return {
        ok: false,
        errors: ['flint_spec.data.url 不允许指向外部 http(s) 地址，请提供内联 data.values'],
        provenance: value.provenance,
        rawTitle: value.title ?? value.flint_spec.chart_spec.title,
      };
    }
    const boundaryAdapted = applyChinaMapBoundaries(value.flint_spec as Record<string, unknown>);
    if (!boundaryAdapted.ok) {
      return {
        ok: false,
        errors: [boundaryAdapted.error],
        provenance: value.provenance,
        rawTitle: value.title ?? value.flint_spec.chart_spec.title,
      };
    }
    const flintResult = validateVegaLiteSpec(boundaryAdapted.spec);
    if (!flintResult.valid) {
      return {
        ok: false,
        errors: flintResult.errors.length > 0 ? flintResult.errors : ['Flint 图表规格校验失败'],
        provenance: value.provenance,
        rawTitle: value.title ?? value.flint_spec.chart_spec.title,
      };
    }
    return {
      ok: true,
      value,
      warnings: flintResult.warnings,
      ...(flintResult.computedSize ? { computedSize: flintResult.computedSize } : {}),
    };
  }

  return {
    ok: true,
    value,
    warnings: [],
  };
}

export interface ProvenanceDisplay {
  badge: string;
  engineLabel: string;
  sourceLabel: string;
  shortHash: string;
}

export function analysisChartProvenanceLabel(provenance: AnalysisChartProvenance): ProvenanceDisplay {
  const engineLabel = provenance.stat_engine === 'r'
    ? `R${provenance.engine_version ? ` ${provenance.engine_version}` : ''}`
    : provenance.stat_engine === 'python'
      ? `Python${provenance.engine_version ? ` ${provenance.engine_version}` : ''}`
      : '声明式图表（无统计拟合）';
  const isMockSource = /mock|placeholder/i.test(provenance.dataset_source);
  const sourceLabel = isMockSource
    ? '样式模板占位数据'
    : provenance.dataset_source === 'user_file'
      ? '用户文件'
      : provenance.dataset_source === 'workspace'
        ? '工作区数据'
        : '冻结库导出';
  const badge = isMockSource
    ? '样式模板预览 · 含占位数据（严禁当作实验数据引用）'
    : provenance.dataset_source === 'frozen_dataset'
      ? '统计分析图表 · 基于冻结库导出分析（非 EvidenceRecord 校验记录）'
      : '统计分析图表 · 非冻结证据库校验记录';
  const shortHash = provenance.data_sha256.length > 12
    ? `${provenance.data_sha256.slice(0, 12)}…`
    : provenance.data_sha256;
  return { badge, engineLabel, sourceLabel, shortHash };
}

const CHART_TOOL_NAMES = new Set([
  'emit_analysis_chart',
  'emit_publication_figure',
  'run_statistical_chart',
  'render_analysis_chart',
  'flint_chart',
  'flint_render_chart',
]);

function isAnalysisChartCandidate(value: unknown): value is Record<string, unknown> {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && (value as Record<string, unknown>).schema_version === ANALYSIS_CHART_SCHEMA_VERSION;
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
}

function collectCandidates(parsed: unknown, out: unknown[]): void {
  if (isAnalysisChartCandidate(parsed)) {
    out.push(parsed);
    return;
  }
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    if (isAnalysisChartCandidate(record.chart)) {
      out.push(record.chart);
    }
    if (isAnalysisChartCandidate(record.analysis_chart)) {
      out.push(record.analysis_chart);
    }
    if (Array.isArray(record.analysis_charts)) {
      for (const item of record.analysis_charts) {
        if (isAnalysisChartCandidate(item)) out.push(item);
      }
    }
  }
}

/**
 * Extract `analysis-chart/1` payloads emitted by structured dsh chart/stat tool
 * results. Returned items may be invalid payloads so the UI can fail closed with
 * diagnostics instead of silently dropping them. Never parses free-text prose.
 */
export function extractAnalysisChartsFromTurn(turn: SessionTurn): unknown[] {
  const collected: unknown[] = [];
  for (const tool of turn.tools) {
    if (tool.resultMessage?.isError === true) continue;
    const isNamedChartTool = CHART_TOOL_NAMES.has(tool.name) || tool.name.includes('flint') || tool.name.includes('analysis_chart');
    const parsed = tryParseJson(tool.result);
    if (parsed === null) continue;
    if (isNamedChartTool) {
      collectCandidates(parsed, collected);
    } else if (isAnalysisChartCandidate(parsed)) {
      collected.push(parsed);
    }
  }
  return collected;
}
