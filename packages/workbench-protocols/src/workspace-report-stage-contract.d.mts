export declare const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION: 'workspace-report-stage/1';
export declare const STAGE_ACTION_SCHEMA_VERSION: 'stage-action/1';
export declare const STAGE_ACTION_TOOL_NAME: 'emit_stage_action';

export declare const BASE_STAGE_ACTIONS: readonly [
  'focus_report',
  'set_report_filters',
  'emit_composed_report',
  'pin_report',
];

export declare const REPORT_FILTER_TYPES: readonly ['select', 'boolean', 'text', 'number'];
export declare const REPORT_CARD_KINDS: readonly ['preset', 'artifact', 'db_probe', 'workspace_progress'];
export declare const REPORT_CARD_STATUSES: readonly ['ready', 'degraded', 'unavailable', 'loading', 'error'];
export declare const REPORT_STAGE_BLOCK_KINDS: readonly [
  'summary',
  'table',
  'chart',
  'checklist',
  'source',
  'delivery_brief',
  'extension',
];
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

export declare const PACK_ID_RE: RegExp;
export declare const REPORT_ID_RE: RegExp;
export declare const REPORT_SLUG_RE: RegExp;
export declare const FILTER_KEY_RE: RegExp;
export declare const PACK_STAGE_ACTION_NAME_RE: RegExp;
export declare const FORBIDDEN_SQL_KEYWORDS: readonly string[];

export type BaseStageActionName = (typeof BASE_STAGE_ACTIONS)[number];
export type ReportFilterType = (typeof REPORT_FILTER_TYPES)[number];
export type ReportCardKind = (typeof REPORT_CARD_KINDS)[number];
export type ReportCardStatus = (typeof REPORT_CARD_STATUSES)[number];
export type ReportStageBlockKind = (typeof REPORT_STAGE_BLOCK_KINDS)[number];
export type LocalReportEngine = 'sqlite' | 'duckdb' | 'parquet' | 'csv';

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
  defaultValue?: string | number | boolean;
  options?: ReportFilterOption[];
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  placeholder?: string;
}

export interface DomainReportPresetDef {
  id: string;
  packId?: string;
  title: string;
  description?: string;
  badge?: string;
  category?: string;
  mode: 'sidecar' | 'isolated-panel';
  endpoint?: string;
  method?: 'GET' | 'POST';
  timeoutMs?: number;
  isolatedPanelUrl?: string;
  panelId?: string;
  workspaceSignals?: string[];
  datasetRequirements?: string[];
  filters: ReportFilterDef[];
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
  id: string;
  title: string;
  description?: string;
  badge?: string;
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

export interface FlatStageActionParamProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description?: string;
  enum?: Array<string | number | boolean>;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  items?: {
    type: 'string' | 'number' | 'integer' | 'boolean';
    enum?: Array<string | number | boolean>;
    maxLength?: number;
  };
}

export interface FlatStageActionParametersSchema {
  type: 'object';
  properties: Record<string, FlatStageActionParamProperty>;
  required?: string[];
  additionalProperties: false;
}

export interface DomainStageActionDef {
  name: string;
  packId: string;
  actionName: string;
  title?: string;
  description: string;
  targetReportId?: string;
  targetPanelId?: string;
  parameters: FlatStageActionParametersSchema;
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

export interface ReportStageCard {
  id: string;
  kind: ReportCardKind;
  title: string;
  badge: string;
  source: string;
  packId?: string;
  subtitle?: string;
  description?: string;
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
      filters: Record<string, string | number | boolean | null>;
      reason?: string;
      readOnly: true;
    }
  | {
      action: 'emit_composed_report';
      report: {
        id?: string;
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
    }
  | {
      action: string;
      packId: string;
      actionName: string;
      reportId?: string;
      params: Record<string, unknown>;
      reason?: string;
      readOnly: true;
    };

export declare function containsUnsafeHtmlOrScript(
  value: unknown,
  options?: { maxDepth?: number; maxNodes?: number },
): boolean;

export declare function canonicalizeReportFilters(filters: unknown): string;

export declare function validateReportSlug(
  slug: unknown,
): { ok: true; slug: string } | { ok: false; error: string };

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

export declare function validateReportFilterDefs(
  filters: unknown,
): { ok: true; filters: ReportFilterDef[] } | { ok: false; error: string };

export declare function validateReportFilterValues(
  filterDefs: unknown,
  rawValues: unknown,
):
  | { ok: true; values: Record<string, string | number | boolean>; canonicalJson: string }
  | { ok: false; error: string };

export declare function validateDomainReportPreset(
  preset: unknown,
  options?: { packId?: string; hasSidecar?: boolean; requireDeclaredSidecar?: boolean },
): { ok: true; preset: DomainReportPresetDef } | { ok: false; error: string };

export declare function validateWorkspaceLocalReportPreset(
  preset: unknown,
): { ok: true; preset: WorkspaceLocalReportPresetDef } | { ok: false; error: string };

export declare function validateDomainStageActionDef(
  def: unknown,
  options?: { packId?: string },
): { ok: true; actionDef: DomainStageActionDef } | { ok: false; error: string };

export declare function validateStageAction(
  rawAction: unknown,
  options?:
    | { registeredPackActions?: readonly unknown[] | Map<string, unknown>; filterDefs?: readonly ReportFilterDef[] }
    | readonly unknown[]
    | Map<string, unknown>,
): { ok: true; action: ValidatedStageAction } | { ok: false; error: string };

export declare function normalizeReportStageCard(raw: unknown): ReportStageCard | null;
