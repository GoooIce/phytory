export declare const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION_V1: 'workspace-report-stage/1';
export declare const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION: 'workspace-report-stage/2';
export declare const WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS: readonly [
  'workspace-report-stage/1',
  'workspace-report-stage/2',
];
export declare const STAGE_ACTION_SCHEMA_VERSION: 'stage-action/1';
export declare const STAGE_ACTION_TOOL_NAME: 'emit_stage_action';

export declare const BASE_STAGE_ACTIONS: readonly [
  'focus_report',
  'set_report_filters',
  'emit_composed_report',
  'pin_report',
  'set_shared_filters',
  'switch_stage_view',
  'focus_entity',
];

export declare const BASE_STAGE_VIEWS: readonly ['overview', 'presets', 'artifacts'];

export declare const REPORT_FILTER_TYPES: readonly [
  'select',
  'multiselect',
  'boolean',
  'text',
  'number',
  'range',
];
export declare const REPORT_CARD_SPANS: readonly ['full', 'wide', 'half', 'compact'];
export declare const REPORT_CARD_SPAN_COLS: Readonly<Record<ReportCardSpan, 12 | 8 | 6 | 4>>;
export declare const REPORT_CARD_KINDS: readonly ['preset', 'artifact', 'db_probe', 'workspace_progress'];
export declare const REPORT_CARD_STATUSES: readonly ['ready', 'degraded', 'unavailable', 'loading', 'error'];
export declare const REPORT_STAGE_BLOCK_KINDS: readonly [
  'summary',
  'table',
  'chart',
  'checklist',
  'source',
  'delivery_brief',
  'kpi_strip',
  'ranked_candidates',
  'variable_dictionary',
  'generative_layout',
  'extension',
];
export declare const REPORT_STAGE_EXTENDED_CHART_TYPES: readonly [
  'heatmap',
  'binned_scatter',
  'longitudinal_trajectory',
];
export declare const ISOLATED_PANEL_RETURN_EVENT_TYPES: readonly [
  'phytory:stage-select',
  'phytory:stage-cite',
  'phytory:stage-prefill',
  'phytory:stage-action-request',
  'phytory:stage-send-canvas',
  'phytory:stage-presentation',
  'phytory:stage-export-image',
  'phytory:stage-read-asset',
];
export declare const SANDBOX_RETURN_MESSAGE_TYPES: typeof ISOLATED_PANEL_RETURN_EVENT_TYPES;
export declare const REPORT_LOCAL_DATA_EXTENSIONS: readonly [
  '.sqlite',
  '.sqlite3',
  '.db',
  '.duckdb',
  '.parquet',
  '.csv',
];

export declare const MAX_REPORT_QUERY_ROWS: 500;
export declare const DEFAULT_REPORT_QUERY_ROWS: 200;
export declare const MAX_REPORT_FILTERS: 16;
export declare const MAX_STAGE_BLOCKS: 24;
export declare const MAX_SQL_LENGTH: 16000;
export declare const MAX_SQL_IN_LIST_ITEMS: 100;
export declare const MAX_ISOLATED_PANEL_MESSAGE_BYTES: number;
export declare const MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES: number;
export declare const MAX_STAGE_CONTEXT_CHIP_BYTES: number;
export declare const MAX_CANVAS_REPLAY_CONTEXT_BYTES: number;
export declare const MAX_VARIABLE_DICTIONARY_ENTRIES: 10000;
export declare const DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT: 200;
export declare const MAX_VARIABLE_DICTIONARY_SLICE_LIMIT: 500;
export declare const MAX_STAGE_VIEWS: 32;
export declare const CHART_TOOL_NAMES: readonly [
  'emit_analysis_chart',
  'emit_publication_figure',
  'run_statistical_chart',
  'render_analysis_chart',
  'flint_chart',
  'flint_render_chart',
];

export declare const REPORT_ID_RE: RegExp;
export declare const REPORT_SLUG_RE: RegExp;
export declare const VIEW_SLUG_RE: RegExp;
export declare const FILTER_KEY_RE: RegExp;
export declare const FORBIDDEN_SQL_KEYWORDS: readonly string[];

export type WorkspaceReportStageSchemaVersion = (typeof WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS)[number];
export type BaseStageActionName = (typeof BASE_STAGE_ACTIONS)[number];
export type ReportFilterType = (typeof REPORT_FILTER_TYPES)[number];
export type ReportCardSpan = (typeof REPORT_CARD_SPANS)[number];
export type ReportCardKind = (typeof REPORT_CARD_KINDS)[number];
export type ReportCardStatus = (typeof REPORT_CARD_STATUSES)[number];
export type ReportStageBlockKind = (typeof REPORT_STAGE_BLOCK_KINDS)[number];
export type ReportStageExtendedChartType = (typeof REPORT_STAGE_EXTENDED_CHART_TYPES)[number];
export type IsolatedPanelReturnEventType = (typeof ISOLATED_PANEL_RETURN_EVENT_TYPES)[number];
export type LocalReportEngine = 'sqlite' | 'duckdb' | 'parquet' | 'csv';

export interface ReportFilterRangeValue {
  min?: number;
  max?: number;
}

export type ReportFilterValue =
  | string
  | number
  | boolean
  | string[]
  | ReportFilterRangeValue;

export interface FocusedEntityRef {
  key: string;
  value: string;
  label?: string;
}

export interface ReportFilterOption {
  value: string;
  label: string;
}

export interface ReportFilterDef {
  key: string;
  label: string;
  type: ReportFilterType;
  required: boolean;
  description?: string;
  defaultValue?: ReportFilterValue;
  options?: ReportFilterOption[];
  min?: number;
  max?: number;
  step?: number;
  maxItems?: number;
  maxLength?: number;
  placeholder?: string;
}

export interface ReportSubscribesTo {
  sharedFilters?: string[];
  focusEntity?: boolean;
  focusEntityKey?: string;
  respectsSemanticMissing?: boolean;
  missingCodeColumns?: string[];
}

export interface StageViewKpiItemDef {
  id: string;
  label: string;
  reportId?: string;
  field?: string;
  unit?: string;
  format?: string;
  note?: string;
}

export interface StageViewKpiStripDef {
  reportId?: string;
  title?: string;
  items?: StageViewKpiItemDef[];
}

export interface StageViewCardPlacement {
  reportId: string;
  span?: ReportCardSpan;
  order?: number;
  hidden?: boolean;
}

export interface StageViewDef {
  id: string;
  title: string;
  description?: string;
  order?: number;
  sharedFilters: ReportFilterDef[];
  focusEntityKey?: string;
  focusEntityLabel?: string;
  excludeSemanticMissingDefault?: boolean;
  kpiStrip?: StageViewKpiStripDef;
  cards?: StageViewCardPlacement[];
  analysisIndexId?: string;
  variableDictionaryId?: string;
  workspaceSignals?: string[];
  readOnly: true;
}

export interface SemanticMissingCodeDef {
  code: string | number;
  label?: string;
  description?: string;
  category?: string;
}

export interface VariableDictionaryEntry {
  name: string;
  label: string;
  labelEn?: string;
  group?: string;
  form?: string;
  dataType?: 'string' | 'number' | 'integer' | 'boolean' | 'categorical' | 'ordinal' | 'date' | 'datetime' | 'id' | 'unknown';
  unit?: string;
  description?: string;
  table?: string;
  valueLabels?: Record<string, string>;
  missingCodes?: SemanticMissingCodeDef[];
  useDefaultMissingCodes?: boolean;
  completeness?: number;
}

export interface VariableDictionaryDef {
  schemaVersion: WorkspaceReportStageSchemaVersion;
  id: string;
  title: string;
  description?: string;
  version?: string;
  defaultMissingCodes: SemanticMissingCodeDef[];
  variables: VariableDictionaryEntry[];
  readOnly: true;
}

export interface VariableDictionarySlice {
  id: string;
  title: string;
  description?: string;
  version?: string;
  totalVariables: number;
  matchedVariables: number;
  returnedVariables: number;
  offset: number;
  limit: number;
  truncated: boolean;
  hasMore: boolean;
  defaultMissingCodes: SemanticMissingCodeDef[];
  groups: string[];
  variables: VariableDictionaryEntry[];
}

export type KpiStripTone = 'neutral' | 'ok' | 'warn' | 'danger';
export type KpiStripTrend = 'up' | 'down' | 'flat' | 'neutral';

export interface KpiStripItemPayload {
  id: string;
  label: string;
  value: number | string;
  unit?: string;
  delta?: number | string;
  deltaLabel?: string;
  trend?: KpiStripTrend;
  tone?: KpiStripTone;
  excludesSemanticMissing?: boolean;
  note?: string;
  entityKey?: string;
  entityValue?: string;
}

export interface KpiStripBlockPayload {
  items: KpiStripItemPayload[];
  subtitle?: string;
  note?: string;
  excludesSemanticMissing?: boolean;
}

export interface RankedCandidateThresholdConfig {
  metric?: string;
  label?: string;
  direction?: 'asc' | 'desc';
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
}

export interface RankedCandidateMetricDef {
  key: string;
  label: string;
  weight?: number;
  defaultWeight?: number;
  direction?: 'asc' | 'desc';
  higherIsBetter?: boolean;
  min?: number;
  max?: number;
  unit?: string;
}

export interface RankedCandidateItemPayload {
  id: string;
  label: string;
  subtitle?: string;
  entityKey?: string;
  entityValue?: string;
  score?: number;
  scores?: Record<string, number>;
  badge?: string;
  tags?: string[];
  note?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface RankedCandidatesBlockPayload {
  entityKey?: string;
  items: RankedCandidateItemPayload[];
  metrics?: RankedCandidateMetricDef[];
  defaultWeights?: Record<string, number>;
  threshold?: RankedCandidateThresholdConfig;
  thresholdMetric?: string;
  thresholdDirection?: 'asc' | 'desc';
  minThreshold?: number;
  maxThreshold?: number;
  maxDisplay?: number;
  deterministic: true;
}

export interface VariableDictionaryBlockPayload {
  id?: string;
  title?: string;
  description?: string;
  version?: string;
  useWorkspaceDictionary?: boolean;
  defaultMissingCodes: SemanticMissingCodeDef[];
  variables: VariableDictionaryEntry[];
  totalCount: number;
  totalVariables: number;
  matchedVariables: number;
  returnedVariables: number;
  offset: number;
  limit: number;
  truncated: boolean;
  hasMore: boolean;
  groups: string[];
}

export interface AnalysisIndexSourceFileDef {
  path: string;
  sha256?: string;
  fingerprint?: string;
  sizeBytes?: number;
  mtimeMs?: number;
  role?: string;
}

export interface AnalysisIndexTableDef {
  name: string;
  kind: 'table' | 'view' | 'summary' | 'binned';
  description?: string;
  rowCount?: number;
  primaryKey?: string;
}

export interface AnalysisIndexManifestDef {
  schemaVersion: WorkspaceReportStageSchemaVersion;
  id: string;
  title?: string;
  description?: string;
  indexPath: string;
  engine: LocalReportEngine;
  indexFingerprint: string;
  builtAt?: string;
  builderScript?: string;
  sourceFiles?: AnalysisIndexSourceFileDef[];
  tables?: AnalysisIndexTableDef[];
  variableDictionaryPath?: string;
  readOnly: true;
}

export interface WorkspaceStageConfigDef {
  schemaVersion: WorkspaceReportStageSchemaVersion;
  defaultViewId?: string;
  sharedFilters: ReportFilterDef[];
  focusEntityKey?: string;
  focusEntityLabel?: string;
  excludeSemanticMissingDefault: boolean;
  stageViews: StageViewDef[];
  analysisIndexes?: AnalysisIndexManifestDef[];
  variableDictionaries?: VariableDictionaryDef[];
  readOnly: true;
}

export interface LocalReportChartMapping {
  chartType: string;
  encodings: Record<string, string | { field: string; type?: string; title?: string }>;
  title?: string;
  subtitle?: string;
  fieldDisplayNames?: Record<string, string>;
  options?: Record<string, unknown>;
}

export interface WorkspaceLocalReportPresetDef {
  schemaVersion?: WorkspaceReportStageSchemaVersion;
  id: string;
  title: string;
  description?: string;
  badge?: string;
  span?: ReportCardSpan;
  stageViewId?: string;
  subscribesTo?: ReportSubscribesTo;
  analysisIndexId?: string;
  source: 'workspace_local';
  sourcePath: string;
  engine: LocalReportEngine;
  sql: string;
  sqlParams: string[];
  filters: ReportFilterDef[];
  maxRows: number;
  view: 'table' | 'chart' | 'table_and_chart';
  chart?: LocalReportChartMapping;
  table?: { columns: string[] };
  readOnly: true;
}

export interface ReportStageBlock {
  id: string;
  kind: ReportStageBlockKind;
  extensionType?: string;
  title?: string;
  markdown?: string;
  payload?: Record<string, unknown> | unknown[];
  source?: Record<string, unknown>;
}

export interface ReportStageTable {
  columns: string[];
  rows: Array<Record<string, unknown> | unknown[]>;
  totalRows: number;
  truncated: boolean;
}

export type WorkspaceSavedViewSchemaVersion =
  | WorkspaceReportStageSchemaVersion
  | 'phytory-workspace-view/1'
  | 'generative-artifact-view/1';

export declare const WORKSPACE_SAVED_VIEW_DECLARATIVE_SCHEMA_VERSION = 'phytory-workspace-view/1';
export declare const WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION = 'generative-artifact-view/1';
export declare const WORKSPACE_SAVED_VIEW_COMPAT_SCHEMA_VERSIONS: readonly WorkspaceSavedViewSchemaVersion[];

export interface WorkspaceSavedViewDef {
  schemaVersion: WorkspaceSavedViewSchemaVersion;
  viewId: string;
  id: string;
  kind?: 'declarative' | 'generative_artifact';
  artifactId?: string;
  entry?: string;
  artifactPath?: string;
  savedRevision?: number;
  savedHash?: string;
  title: string;
  subtitle?: string;
  description?: string;
  badge?: string;
  span?: ReportCardSpan;
  stageViewId?: string;
  blocks?: ReportStageBlock[];
  chart?: Record<string, unknown>;
  table?: ReportStageTable;
  isolatedPanelUrl?: string;
  provenance?: Record<string, unknown>;
  savedAt?: string;
  updatedAt?: string;
  readOnly: true;
}

export interface ReportStageCard {
  id: string;
  viewId?: string;
  kind: ReportCardKind;
  title: string;
  badge: string;
  source: string;
  subtitle?: string;
  description?: string;
  span?: ReportCardSpan;
  stageViewId?: string;
  subscribesTo?: ReportSubscribesTo;
  analysisIndexId?: string;
  analysisIndexFingerprint?: string;
  excludeSemanticMissing?: boolean;
  focusedEntity?: FocusedEntityRef | null;
  status: ReportCardStatus;
  statusReason?: string;
  pinned: boolean;
  stale: boolean;
  fingerprint?: string;
  filters?: ReportFilterDef[];
  activeFilters?: Record<string, unknown>;
  blocks?: ReportStageBlock[];
  chart?: Record<string, unknown>;
  table?: ReportStageTable;
  isolatedPanelUrl?: string;
  provenance?: Record<string, unknown>;
  updatedAt?: string | number;
}

export type ValidatedStageAction =
  | { action: 'focus_report'; reportId: string; reason?: string; readOnly: true }
  | { action: 'pin_report'; reportId: string; pinned: boolean; reason?: string; readOnly: true }
  | {
      action: 'set_report_filters';
      reportId: string;
      filters: Record<string, ReportFilterValue | null>;
      reason?: string;
      readOnly: true;
    }
  | {
      action: 'set_shared_filters';
      filters: Record<string, ReportFilterValue | null>;
      excludeSemanticMissing?: boolean;
      replace?: boolean;
      reason?: string;
      readOnly: true;
    }
  | {
      action: 'switch_stage_view';
      stageViewId: string;
      reason?: string;
      readOnly: true;
    }
  | {
      action: 'focus_entity';
      entity: FocusedEntityRef | null;
      reason?: string;
      readOnly: true;
    }
  | {
      action: 'emit_composed_report';
      report: {
        id?: string;
        viewId?: string;
        span?: ReportCardSpan;
        title: string;
        badge?: string;
        subtitle?: string;
        blocks: ReportStageBlock[];
        chart?: Record<string, unknown>;
        table?: ReportStageTable;
        provenance?: Record<string, unknown>;
      };
      reason?: string;
      readOnly: true;
    };

export type IsolatedPanelReadOnlyReturnEvent =
  | {
      type: 'phytory:stage-select';
      panelId: string;
      focusEntity?: FocusedEntityRef | null;
      sharedFilters?: Record<string, ReportFilterValue | null>;
      readOnly: true;
    }
  | {
      type: 'phytory:stage-cite';
      panelId: string;
      citation: {
        title: string;
        summary: string;
        entityId?: string;
        entityLabel?: string;
        fields?: Record<string, string | number | boolean>;
      };
      draftPrompt?: string;
      readOnly: true;
    }
  | {
      type: 'phytory:stage-prefill';
      panelId: string;
      draftPrompt: string;
      readOnly: true;
    }
  | {
      type: 'phytory:stage-action-request';
      panelId: string;
      stageAction: ValidatedStageAction;
      readOnly: true;
    }
  | {
      type: 'phytory:stage-send-canvas';
      panelId: string;
      report: {
        id: string;
        title: string;
        subtitle?: string;
        badge?: string;
        blocks: ReportStageBlock[];
        provenance?: Record<string, string | number | boolean>;
      };
      readOnly: true;
    }
  | {
      type: 'phytory:stage-presentation';
      panelId: string;
      active: boolean;
      notice?: string;
      readOnly: true;
    }
  | {
      type: 'phytory:stage-export-image';
      panelId: string;
      filename: string;
      mimeType: 'image/png';
      dataUrl: string;
      readOnly: true;
    };

export interface SandboxReadAssetMessage {
  type: 'phytory:stage-read-asset';
  panelId: string;
  requestId: string;
  relPath: string;
  scope: 'workspace' | 'artifact';
  readOnly: true;
}

export type SandboxReturnMessage = IsolatedPanelReadOnlyReturnEvent | SandboxReadAssetMessage;

export interface StageContextChipPayload {
  workspaceId: string;
  stageViewId?: string;
  stageViewTitle?: string;
  analysisIndexFingerprint?: string;
  excludeSemanticMissing: boolean;
  sharedFilters: Record<string, ReportFilterValue | null>;
  focusedEntity?: FocusedEntityRef | null;
  selectedVariable?: {
    name: string;
    label: string;
    group?: string;
    missingCodes?: Array<string | number>;
  } | null;
  activeReportId?: string | null;
}

export interface CanvasReplayContext {
  version: 1;
  workspaceId: string;
  stageViewId?: string;
  reportId?: string;
  analysisIndexFingerprint?: string;
  excludeSemanticMissing?: boolean;
  sharedFilters?: Record<string, ReportFilterValue | null>;
  cardFilters?: Record<string, ReportFilterValue | null>;
  focusedEntity?: FocusedEntityRef | null;
  sourceSessionId?: string;
  capturedAt: string;
}

export declare function containsUnsafeHtmlOrScript(
  value: unknown,
  options?: { maxDepth?: number; maxNodes?: number },
): boolean;

export declare function canonicalizeReportFilters(filters: unknown): string;

export declare function validateReportSlug(
  slug: unknown,
): { ok: true; slug: string } | { ok: false; error: string };

export declare function validateViewSlug(
  slug: unknown,
): { ok: true; slug: string } | { ok: false; error: string };

export declare function validateWorkspaceSavedView(
  raw: unknown,
): { ok: true; view: WorkspaceSavedViewDef } | { ok: false; error: string };

export declare function engineForLocalReportPath(rawPath: unknown): LocalReportEngine | null;

export declare function validateWorkspaceRelativeReportPath(
  rawPath: unknown,
):
  | { ok: true; path: string; segments: string[]; extension: string; engine: LocalReportEngine }
  | { ok: false; error: string };

export declare function validateReadOnlyReportSql(
  sql: unknown,
):
  | { ok: true; sql: string; params: string[]; hasPositionalParams: boolean }
  | { ok: false; error: string };

export type SqlBoundScalar = string | number | boolean | null;

export declare function bindReadOnlyReportSql(
  sql: unknown,
  params?: Record<string, unknown> | null,
  options?: { dialect?: 'generic' | 'sqlite'; maxListItems?: number },
):
  | { ok: true; sql: string; boundValues: SqlBoundScalar[]; params: string[] }
  | { ok: false; error: string };

export declare function filterMissingCodesForSqlColType(
  codes: readonly (string | number)[],
  colType: string | null | undefined,
  options?: { strictTyped?: boolean },
): Array<string | number>;

export declare function validateReportSubscribesTo(
  raw: unknown,
): { ok: true; subscribesTo: ReportSubscribesTo | undefined } | { ok: false; error: string };

export declare function validateReportFilterDefs(
  filters: unknown,
): { ok: true; filters: ReportFilterDef[] } | { ok: false; error: string };

export declare function validateFocusEntityObject(
  raw: unknown,
  options?: { label?: string; allowNull?: boolean },
): { ok: true; entity: FocusedEntityRef | null } | { ok: false; error: string };

export declare function validateSharedFiltersMap(
  rawFilters: unknown,
  options?: {
    label?: string;
    filterDefs?: readonly ReportFilterDef[] | null;
    partial?: boolean;
  },
): { ok: true; filters: Record<string, ReportFilterValue | null> } | { ok: false; error: string };

export declare function validateReportFilterValues(
  filterDefs: unknown,
  rawValues: unknown,
  options: { partial: true },
):
  | { ok: true; values: Record<string, ReportFilterValue | null>; canonicalJson: string }
  | { ok: false; error: string };
export declare function validateReportFilterValues(
  filterDefs: unknown,
  rawValues: unknown,
  options?: { partial?: false },
):
  | { ok: true; values: Record<string, ReportFilterValue>; canonicalJson: string }
  | { ok: false; error: string };
export declare function validateReportFilterValues(
  filterDefs: unknown,
  rawValues: unknown,
  options?: { partial?: boolean },
):
  | { ok: true; values: Record<string, ReportFilterValue | null>; canonicalJson: string }
  | { ok: false; error: string };

export declare function validateStageViewDef(
  raw: unknown,
): { ok: true; stageView: StageViewDef } | { ok: false; error: string };

export declare function validateWorkspaceStageConfig(
  raw: unknown,
): { ok: true; config: WorkspaceStageConfigDef } | { ok: false; error: string };

export declare function validateAnalysisIndexManifest(
  raw: unknown,
): { ok: true; index: AnalysisIndexManifestDef } | { ok: false; error: string };

export declare function validateVariableDictionary(
  raw: unknown,
): { ok: true; dictionary: VariableDictionaryDef } | { ok: false; error: string };

export interface ParsedSessionLogJsonl {
  sessionId: string | null;
  cwd: string | null;
  events: Record<string, unknown>[];
}

export interface ExtractedSessionToolOutput {
  toolName: string;
  payload: Record<string, unknown>;
  seq: number;
  turnIndex: number;
}

export interface DecodedSessionStageOutput {
  id: string;
  kind: 'stage_action' | 'analysis_chart';
  action: string;
  sessionId: string | null;
  turnIndex: number;
  seq: number;
  toolName: string;
  rawAction: Record<string, unknown>;
  reportId?: string;
  title?: string;
  stageViewId?: string;
  focusedEntity?: FocusedEntityRef | null;
  chart?: Record<string, unknown>;
}

export declare function resolveVariableMissingCodeDefs(
  entry: VariableDictionaryEntry | Record<string, unknown> | null | undefined,
  defaultMissingCodes?: readonly (SemanticMissingCodeDef | string | number)[],
): SemanticMissingCodeDef[];

export declare function resolveVariableMissingCodes(
  dictionary: VariableDictionaryDef | null | undefined,
  columnName: string,
): Array<string | number>;

export declare function matchesVariableDictionaryQuery(
  entry: (VariableDictionaryEntry & { resolvedMissingCodes?: readonly SemanticMissingCodeDef[] }) | Record<string, unknown>,
  options?: {
    query?: string;
    group?: string;
    defaultMissingCodes?: readonly (SemanticMissingCodeDef | string | number)[];
  },
): boolean;

export declare function filterVariableDictionaryEntries<T extends VariableDictionaryEntry>(
  entries: readonly T[],
  options?: {
    query?: string;
    group?: string;
    defaultMissingCodes?: readonly (SemanticMissingCodeDef | string | number)[];
  },
): T[];

export declare function sliceVariableDictionary(
  dict: VariableDictionaryDef | VariableDictionarySlice | null | undefined,
  options?: {
    query?: string;
    group?: string;
    offset?: number;
    limit?: number;
  },
): VariableDictionarySlice | null;

export declare function validateVariableDictionarySlicePayload(
  raw: unknown,
  options?: {
    label?: string;
    requireIdAndTitle?: boolean;
    allowUseWorkspaceDictionary?: boolean;
    maxVariables?: number;
  },
):
  | {
      ok: true;
      slice: Omit<VariableDictionarySlice, 'id' | 'title'> & {
        id?: string;
        title?: string;
        useWorkspaceDictionary?: boolean;
      };
    }
  | { ok: false; error: string };

export declare function normalizeVariableDictionarySlice(
  raw: unknown,
  options?: { maxVariables?: number },
): VariableDictionarySlice | null;

export declare function validateKpiStripPayload(
  rawPayload: unknown,
  blockId?: string,
): { ok: true; payload: KpiStripBlockPayload } | { ok: false; error: string };

export declare function validateRankedCandidatesPayload(
  rawPayload: unknown,
  blockId?: string,
): { ok: true; payload: RankedCandidatesBlockPayload } | { ok: false; error: string };

export declare function validateVariableDictionaryBlockPayload(
  rawPayload: unknown,
  blockId?: string,
  options?: { maxVariables?: number },
): { ok: true; payload: VariableDictionaryBlockPayload } | { ok: false; error: string };

export declare function validateStageBlock(
  rawBlock: unknown,
  index: number,
): { ok: true; block: ReportStageBlock } | { ok: false; error: string };

export declare function extractTextFromContent(content: unknown): string;

export declare function tryParseJsonObject(raw: unknown): Record<string, unknown> | null;

export declare function canonicalArtifactCardId(
  rawId: string | undefined | null,
  options?: { sessionId?: string | null; kind?: 'chart' | 'composed'; seq?: number | string },
): string;

export declare function unwrapStageActionEnvelope(raw: unknown): unknown;

export declare function normalizeChartToComposedReportAction(
  chartPayload: unknown,
  meta?: { sessionId?: string | null; toolName?: string; seq?: number },
): Record<string, unknown> | null;

export declare function buildComposedReportArtifactCard(
  report: {
    id?: string;
    viewId?: string;
    span?: ReportCardSpan;
    title: string;
    badge?: string;
    subtitle?: string;
    blocks?: ReportStageBlock[];
    chart?: Record<string, unknown>;
    table?: ReportStageTable;
    provenance?: Record<string, unknown>;
  },
  meta?: {
    sessionId?: string | null;
    kind?: 'chart' | 'composed';
    toolName?: string;
    seq?: number;
    pinned?: boolean;
    updatedAt?: string | number;
  },
): ReportStageCard | null;

export declare function buildChartArtifactCard(
  chartPayload: unknown,
  meta?: {
    sessionId?: string | null;
    toolName?: string;
    seq?: number;
    pinned?: boolean;
    updatedAt?: string | number;
  },
): ReportStageCard | null;

export declare function parseSessionLogJsonl(logText: string): ParsedSessionLogJsonl;

export declare function extractSessionToolOutputs(
  eventsOrLogText: string | readonly unknown[],
  options?: { sessionId?: string | null },
): { sessionId: string | null; outputs: ExtractedSessionToolOutput[] };

export declare function extractSessionStageOutputs(
  eventsOrLogText: string | readonly unknown[],
  options?: { sessionId?: string | null },
): DecodedSessionStageOutput[];

export declare function extractSessionArtifactCards(
  eventsOrLogText: string | readonly unknown[],
  options?: { sessionId?: string | null; updatedAt?: string | number },
): ReportStageCard[];

export declare function validateWorkspaceLocalReportPreset(
  preset: unknown,
): { ok: true; preset: WorkspaceLocalReportPresetDef } | { ok: false; error: string };

export declare function validateStageAction(
  rawAction: unknown,
  options?: {
    filterDefs?: readonly ReportFilterDef[];
    sharedFilterDefs?: readonly ReportFilterDef[];
  },
): { ok: true; action: ValidatedStageAction } | { ok: false; error: string };

export declare function normalizeReportStageCard(raw: unknown): ReportStageCard | null;

export {
  buildReportStageCardFromArtifact,
  type BuildReportStageCardFromArtifactInput,
} from './generative-artifact-contract.mjs';

export declare function parseSandboxReturnMessage(
  rawMessage: unknown,
  options?: {
    expectedPanelId?: string | null;
    filterDefs?: readonly ReportFilterDef[] | null;
    sharedFilterDefs?: readonly ReportFilterDef[] | null;
    maxBytes?: number;
  },
): { ok: true; event: SandboxReturnMessage } | { ok: false; error: string };

export declare function validateStageContextChipPayload(
  raw: unknown,
): { ok: true; payload: StageContextChipPayload } | { ok: false; error: string };

export declare function validateCanvasReplayContext(
  raw: unknown,
): { ok: true; context: CanvasReplayContext } | { ok: false; error: string };

export declare function validateGenerativeLayoutPayload(
  rawPayload: unknown,
  blockId?: string,
): { ok: true; payload: { code: string; fallbackMarkdown?: string } } | { ok: false; error: string };
