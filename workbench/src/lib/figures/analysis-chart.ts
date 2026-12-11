/**
 * Additive `analysis-chart/1` contract wrapper and browser Vega-Lite assembly
 * validator (ADR 0036).
 *
 * Delegates structural & safety validation for all 4 renderers (`flint`,
 * `meta_forest`, `nomogram`, `publication_asset`) to the single-source pure-ESM
 * protocol contract in `packages/workbench-protocols/src/analysis-chart-contract.mjs`,
 * then layers browser-side bundled China map boundary adaptation and
 * `flint-chart/vegalite` assembly verification for `flint` charts.
 */
import { z } from 'zod';
import { assembleVegaLite, vlGetTemplateDef } from 'flint-chart/vegalite';
import {
  ANALYSIS_CHART_DATA_MODES,
  ANALYSIS_CHART_DATASET_SOURCES,
  ANALYSIS_CHART_RENDERERS,
  ANALYSIS_CHART_SCHEMA_VERSION,
  ANALYSIS_CHART_STAT_ENGINES,
  ANALYSIS_CHART_TOOL_NAMES,
  MAX_CANVAS_DIM,
  MAX_INLINE_DATA_ROWS,
  extractAnalysisChartCandidates,
  isAnalysisChartCandidate,
  normalizeFlintSpecAliases,
  validateAnalysisChartPayload,
  type AnalysisChartArtifact,
  type AnalysisChartDataMode,
  type AnalysisChartMapAttribution,
  type AnalysisChartPayload,
  type AnalysisChartProvenance,
  type AnalysisChartRenderer,
  type DatasetSource,
  type FlintSpecInput,
  type MetaForestPayload,
  type MetaForestPooled,
  type MetaForestStudyRow,
  type MetaForestSubgroup,
  type NomogramCategoricalLevel,
  type NomogramCategoricalPredictor,
  type NomogramContinuousPredictor,
  type NomogramHorizon,
  type NomogramPayload,
  type NomogramPredictor,
  type PublicationAsset,
  type StatEngine,
} from '../../../../packages/workbench-protocols/src/analysis-chart-contract.mjs';
import type { SessionTurn } from '../session-turns.ts';
import { applyChinaMapBoundaries } from './china-map-registry.ts';

export {
  ANALYSIS_CHART_SCHEMA_VERSION,
  normalizeFlintSpecAliases,
  type AnalysisChartArtifact,
  type AnalysisChartDataMode,
  type AnalysisChartMapAttribution,
  type AnalysisChartPayload,
  type AnalysisChartProvenance,
  type AnalysisChartRenderer,
  type DatasetSource,
  type FlintSpecInput,
  type MetaForestPayload,
  type MetaForestPooled,
  type MetaForestStudyRow,
  type MetaForestSubgroup,
  type NomogramCategoricalLevel,
  type NomogramCategoricalPredictor,
  type NomogramContinuousPredictor,
  type NomogramHorizon,
  type NomogramPayload,
  type NomogramPredictor,
  type PublicationAsset,
  type StatEngine,
};

export const StatEngineSchema = z.enum(ANALYSIS_CHART_STAT_ENGINES);
export const DatasetSourceSchema = z.enum(ANALYSIS_CHART_DATASET_SOURCES);
export const AnalysisChartDataModeSchema = z.enum(ANALYSIS_CHART_DATA_MODES);
export const AnalysisChartRendererSchema = z.enum(ANALYSIS_CHART_RENDERERS);

/**
 * Zod adapter backed directly by the single-source pure-ESM
 * `validateAnalysisChartPayload` contract validator so browser & host
 * structural validation can never drift.
 */
export const AnalysisChartPayloadSchema: z.ZodType<AnalysisChartPayload, z.ZodTypeDef, unknown> = z
  .unknown()
  .transform((val, ctx) => {
    const res = validateAnalysisChartPayload(val);
    if (!res.ok) {
      for (const message of res.errors) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      }
      return z.NEVER;
    }
    return res.value;
  });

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
 * Pure, fail-closed validator combining the shared pure-ESM `analysis-chart/1`
 * contract and Vega-Lite-only `flint-chart/vegalite` assembly checks (ADR 0036).
 * Never throws.
 */
export function validateAnalysisChart(input: unknown): AnalysisChartValidationResult {
  const contractResult = validateAnalysisChartPayload(input);
  if (!contractResult.ok) {
    return {
      ok: false,
      errors: contractResult.errors,
      ...(contractResult.provenance ? { provenance: contractResult.provenance } : {}),
      ...(contractResult.rawTitle ? { rawTitle: contractResult.rawTitle } : {}),
    };
  }

  const value = contractResult.value;
  if (value.renderer === 'flint' && value.flint_spec) {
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

const CHART_TOOL_NAMES = new Set<string>(ANALYSIS_CHART_TOOL_NAMES);

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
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
      collected.push(...extractAnalysisChartCandidates(parsed, { allowWrapped: true }));
    } else if (isAnalysisChartCandidate(parsed)) {
      collected.push(parsed);
    }
  }
  return collected;
}
