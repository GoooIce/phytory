export declare const ANALYSIS_CHART_SCHEMA_VERSION: 'analysis-chart/1';

export declare const ANALYSIS_CHART_RENDERERS: readonly [
  'flint',
  'meta_forest',
  'nomogram',
  'publication_asset',
];

export declare const ANALYSIS_CHART_STAT_ENGINES: readonly ['python', 'r', 'none'];
export declare const ANALYSIS_CHART_DATASET_SOURCES: readonly [
  'user_file',
  'workspace',
  'frozen_dataset',
];
export declare const ANALYSIS_CHART_DATA_MODES: readonly [
  'verified_data',
  'mock_placeholder',
];
export declare const META_FOREST_MODES: readonly [
  'stratified_regression',
  'single_rate',
  'two_arm_rate',
  'single_arm_mean',
  'two_arm_mean',
];
export declare const META_FOREST_MODELS: readonly ['fixed', 'random'];
export declare const NOMOGRAM_MODEL_TYPES: readonly ['logistic', 'cox'];
export declare const ANALYSIS_CHART_TOOL_NAMES: readonly [
  'emit_analysis_chart',
  'emit_publication_figure',
  'run_statistical_chart',
  'render_analysis_chart',
  'flint_chart',
  'flint_render_chart',
];

export declare const MAX_INLINE_DATA_ROWS: 100000;
export declare const MAX_CANVAS_DIM: 4000;
export declare const MAX_ANALYSIS_CHART_PATH_LENGTH: 1024;
export declare const MAX_PUBLICATION_SVG_LENGTH: number;
export declare const FLINT_CHART_TYPE_ALIASES: Readonly<Record<string, string>>;

export type StatEngine = (typeof ANALYSIS_CHART_STAT_ENGINES)[number];
export type DatasetSource = (typeof ANALYSIS_CHART_DATASET_SOURCES)[number];
export type AnalysisChartDataMode = (typeof ANALYSIS_CHART_DATA_MODES)[number];
export type AnalysisChartRenderer = (typeof ANALYSIS_CHART_RENDERERS)[number];
export type MetaForestMode = (typeof META_FOREST_MODES)[number];
export type MetaForestModel = (typeof META_FOREST_MODELS)[number];
export type NomogramModelType = (typeof NOMOGRAM_MODEL_TYPES)[number];

export interface AnalysisChartArtifact {
  kind: string;
  workspace_path: string;
}

export interface AnalysisChartProvenance {
  stat_engine: StatEngine;
  script_ref: string;
  data_sha256: string;
  dataset_source: string;
  packages: string[];
  engine_version?: string;
  runtime_note?: string;
  script_content?: string;
}

export interface PublicationAsset {
  svg_path?: string;
  pdf_path?: string;
  svg_content?: string;
  pdf_data_base64?: string;
  dpi?: number;
  aspect_ratio?: number;
  width_mm?: number;
  height_mm?: number;
}

export interface MetaForestStudyRow {
  id?: string;
  label: string;
  effect: number;
  ciLow: number;
  ciHigh: number;
  weight: number;
  events?: number;
  n?: number;
  eventsControl?: number;
  nControl?: number;
  mean?: number;
  sd?: number;
  meanControl?: number;
  sdControl?: number;
  subgroup?: string;
  pValue?: number;
}

export interface MetaForestPooled {
  label?: string;
  effect: number;
  ciLow: number;
  ciHigh: number;
  model: MetaForestModel;
  i2: number;
  qStat: number;
  qP: number;
  tau2?: number;
  zStat?: number;
  pValue?: number;
}

export interface MetaForestSubgroup extends MetaForestPooled {
  subgroup: string;
}

export type MetaForestPayload = {
  kind: 'meta_forest';
  mode: MetaForestMode;
  effectMeasure: string;
  nullValue: number;
  logScale: boolean;
  rows: MetaForestStudyRow[];
  subgroups?: MetaForestSubgroup[];
  pooled: MetaForestPooled;
};

export interface NomogramContinuousPredictor {
  name: string;
  label: string;
  kind: 'continuous';
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  coefficient: number;
  reference: number;
}

export interface NomogramCategoricalLevel {
  value: string;
  label: string;
  coefficient: number;
}

export interface NomogramCategoricalPredictor {
  name: string;
  label: string;
  kind: 'categorical';
  levels: NomogramCategoricalLevel[];
  defaultValue?: string;
}

export type NomogramPredictor = NomogramContinuousPredictor | NomogramCategoricalPredictor;

export interface NomogramHorizon {
  label: string;
  time: number;
  baselineSurvival: number;
}

export type NomogramPayload = {
  kind: 'nomogram';
  modelType: NomogramModelType;
  outcomeLabel: string;
  intercept: number;
  baselineSurvivals?: NomogramHorizon[];
  predictors: NomogramPredictor[];
  maxAxisPoints: number;
};

export interface FlintSpecInput {
  data: { values: Record<string, unknown>[] } | { url: string };
  chart_spec: {
    chartType: string;
    title?: string;
    subtitle?: string;
    label?: string;
    source?: string | { text: string; href?: string };
    encodings: Record<string, unknown>;
    baseSize?: { width: number; height: number };
    canvasSize?: { width: number; height: number };
    chartProperties?: Record<string, unknown>;
    [key: string]: unknown;
  };
  semantic_types?: Record<string, unknown>;
  theme_spec?: string | Record<string, unknown>;
  interaction_spec?: Record<string, unknown>;
  updates?: Record<string, unknown>[];
  options?: Record<string, unknown>;
  field_display_names?: Record<string, string>;
  [key: string]: unknown;
}

export interface AnalysisChartMapAttribution {
  mapApprovalNo: string;
  source: string;
  version?: string;
}

export type AnalysisChartPayload = {
  schema_version: 'analysis-chart/1';
  id?: string;
  title?: string;
  subtitle?: string;
  renderer: AnalysisChartRenderer;
  flint_spec?: FlintSpecInput;
  model_payload?: MetaForestPayload | NomogramPayload;
  provenance: AnalysisChartProvenance;
  publication_asset?: PublicationAsset;
  journal_profile?: string;
  reference_excerpt_ref?: string;
  data_mode?: AnalysisChartDataMode;
  source_data_sha256?: string;
  artifacts?: AnalysisChartArtifact[];
  map_attribution?: AnalysisChartMapAttribution;
};

export interface ValidateAnalysisChartOptions {
  requirePackages?: boolean;
  requireProvenance?: boolean;
  requireInlineFlintData?: boolean;
  requireRelativeAssetPaths?: boolean;
  requireMockPlaceholderScriptToken?: boolean;
}

export type AnalysisChartContractValidationResult =
  | {
      ok: true;
      value: AnalysisChartPayload;
    }
  | {
      ok: false;
      errors: string[];
      provenance?: AnalysisChartProvenance;
      rawTitle?: string;
    };

export declare function isSafePublicationSvg(svgContent: unknown): boolean;

export declare function normalizeFlintSpecAliases<T extends Record<string, unknown>>(spec: T): T;

export declare function isAnalysisChartCandidate(value: unknown): value is Record<string, unknown>;

export declare function extractAnalysisChartCandidates(
  parsed: unknown,
  options?: { allowWrapped?: boolean },
): Record<string, unknown>[];

export declare function validateAnalysisChartPayload(
  input: unknown,
  options?: ValidateAnalysisChartOptions,
): AnalysisChartContractValidationResult;
