/**
 * Narrow stateless transport port (`WorkspaceReportsTransport`) and production HTTP `fetch`
 * adapter for the Workspace Report Stage host routes (`/thoughtdag/api/workbench/reports/*`,
 * ADR-0016 / ADR-0020).
 *
 * Guarantees:
 * - Strictly read-only query path; fail-closed HTTP status, JSON, and protocol normalization.
 * - Zero transport-level state or caching: TTL caching, non-blocking staleness detection, and
 *   in-flight deduplication live solely inside `createSessionStageStore`.
 */
import {
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  containsUnsafeHtmlOrScript,
  normalizeReportStageCard,
  normalizeVariableDictionarySlice,
  validateReportFilterDefs,
  validateStageViewDef,
  validateViewSlug,
  validateWorkspaceSavedView,
  type AnalysisIndexTableDef,
  type FocusedEntityRef,
  type LocalReportEngine,
  type ReportCardStatus,
  type ReportFilterDef,
  type ReportFilterValue,
  type ReportStageCard,
  type ReportStageTable,
  type StageViewDef,
  type VariableDictionarySlice,
  type WorkspaceLocalReportPresetDef,
  type WorkspaceSavedViewDef,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';

export type { VariableDictionarySlice };

const REPORTS_API_BASE = '/thoughtdag/api/workbench/reports';
export const DEFAULT_REPORTS_CACHE_TTL_MS = 5 * 60 * 1000;

export interface WorkspaceReportsPresetCounts {
  workspaceLocalCount: number;
}

export type HydratedStageViewDef = StageViewDef;

export interface AnalysisIndexSourceCheck {
  path: string;
  available: boolean;
  stale: boolean;
  reason?: string;
  sizeBytes?: number;
}

export interface EvaluatedAnalysisIndex {
  id: string;
  title?: string;
  description?: string;
  indexPath: string;
  engine: LocalReportEngine | string;
  indexFingerprint: string;
  diskFingerprint: string | null;
  effectiveFingerprint: string;
  builtAt?: string;
  builderScript?: string;
  tables?: AnalysisIndexTableDef[];
  available: boolean;
  stale: boolean;
  staleReasons: string[];
  sourceChecks: AnalysisIndexSourceCheck[];
}

export interface VariableDictionarySummary {
  id: string;
  title: string;
  totalVariables: number;
  defaultMissingCodeCount: number;
}

export interface WorkspaceReportsListResult {
  ok: boolean;
  status?: number;
  schemaVersion: string;
  workspaceId: string | null;
  workspaceBound: boolean;
  cards: ReportStageCard[];
  presets: WorkspaceReportsPresetCounts;
  stageViews: HydratedStageViewDef[];
  defaultStageViewId: string | null;
  sharedFilters: ReportFilterDef[];
  focusEntityKey: string | null;
  excludeSemanticMissingDefault: boolean;
  analysisIndexFingerprint: string | null;
  analysisIndex: EvaluatedAnalysisIndex | null;
  analysisIndexes: EvaluatedAnalysisIndex[];
  variableDictionary: VariableDictionarySlice | null;
  variableDictionaries: VariableDictionarySummary[];
  warnings: string[];
  cached: boolean;
  error?: string;
}

export interface WorkspaceReportQueryRequest {
  workspaceId?: string | null;
  reportId: string;
  filters?: Record<string, unknown>;
  sharedFilters?: Record<string, ReportFilterValue | null>;
  focusedEntity?: FocusedEntityRef | null;
  excludeSemanticMissing?: boolean;
  analysisIndexFingerprint?: string | null;
  forceRefresh?: boolean;
}

export interface WorkspaceReportQueryResult {
  ok: boolean;
  status?: number;
  degraded?: boolean;
  cardStatus?: ReportCardStatus;
  cached: boolean;
  stale: boolean;
  fingerprint: string | null;
  analysisIndexFingerprint?: string | null;
  excludeSemanticMissing?: boolean;
  card: ReportStageCard | null;
  table?: ReportStageTable;
  chart?: Record<string, unknown>;
  warnings: string[];
  error?: string;
}

export interface WorkspaceReportSavePresetRequest {
  workspaceId: string;
  slug: string;
  preset: Record<string, unknown>;
  confirmed: boolean;
}

export interface WorkspaceReportSavePresetResult {
  ok: boolean;
  status?: number;
  slug?: string;
  relativePath?: string;
  preset?: WorkspaceLocalReportPresetDef;
  error?: string;
}

export interface WorkspaceDataColumnSchema {
  name: string;
  type: 'number' | 'string' | 'boolean' | 'null';
  nullable: boolean;
  min?: number;
  max?: number;
}

export interface WorkspaceDataSliceRequest {
  workspaceId: string | null;
  path?: string;
  analysisIndexId?: string;
  table?: string;
  columns?: readonly string[];
  limit?: number;
  offset?: number;
  filterColumn?: string;
  filterValue?: string | number | boolean;
  recordsKey?: string;
  excludeSemanticMissing?: boolean;
}

export interface WorkspaceDataSliceResult {
  ok: boolean;
  status?: number;
  sourceKind?: 'file' | 'analysis_index';
  path?: string;
  analysisIndexId?: string;
  table?: string;
  format?: string;
  fingerprint: string | null;
  columns: string[];
  schema: WorkspaceDataColumnSchema[];
  rows: Array<Record<string, unknown>>;
  totalRows: number;
  returnedRows: number;
  offset: number;
  limit: number;
  truncated: boolean;
  warnings: string[];
  error?: string;
}

export interface WorkspaceReportSaveViewRequest {
  workspaceId: string;
  viewId: string;
  view: Record<string, unknown>;
  confirmed: boolean;
}

export interface WorkspaceReportSaveViewResult {
  ok: boolean;
  status?: number;
  viewId?: string;
  relativePath?: string;
  view?: WorkspaceSavedViewDef;
  error?: string;
}

export interface WorkspaceReportsListOptions {
  signal?: AbortSignal;
  dictQuery?: string;
  dictGroup?: string;
  dictOffset?: number;
  dictLimit?: number;
}

export interface WorkspaceReportsTransport {
  fetchList(
    workspaceId: string | null,
    options?: WorkspaceReportsListOptions,
  ): Promise<WorkspaceReportsListResult>;
  fetchQuery(
    request: WorkspaceReportQueryRequest,
    options?: { signal?: AbortSignal },
  ): Promise<WorkspaceReportQueryResult>;
  savePreset(
    request: WorkspaceReportSavePresetRequest,
    options?: { signal?: AbortSignal },
  ): Promise<WorkspaceReportSavePresetResult>;
  fetchDataSlice?(
    request: WorkspaceDataSliceRequest,
    options?: { signal?: AbortSignal },
  ): Promise<WorkspaceDataSliceResult>;
  saveView?(
    request: WorkspaceReportSaveViewRequest,
    options?: { signal?: AbortSignal },
  ): Promise<WorkspaceReportSaveViewResult>;
}

export interface HttpWorkspaceReportsTransportOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

export interface MemoryWorkspaceReportsTransportHandlers {
  fetchList?: (
    workspaceId: string | null,
    options: WorkspaceReportsListOptions,
  ) => Partial<WorkspaceReportsListResult> | Promise<Partial<WorkspaceReportsListResult>>;
  fetchQuery?: (
    request: WorkspaceReportQueryRequest,
    options: { signal?: AbortSignal },
  ) => Partial<WorkspaceReportQueryResult> | Promise<Partial<WorkspaceReportQueryResult>>;
  savePreset?: (
    request: WorkspaceReportSavePresetRequest,
    options: { signal?: AbortSignal },
  ) => Partial<WorkspaceReportSavePresetResult> | Promise<Partial<WorkspaceReportSavePresetResult>>;
  fetchDataSlice?: (
    request: WorkspaceDataSliceRequest,
    options: { signal?: AbortSignal },
  ) => Partial<WorkspaceDataSliceResult> | Promise<Partial<WorkspaceDataSliceResult>>;
  saveView?: (
    request: WorkspaceReportSaveViewRequest,
    options: { signal?: AbortSignal },
  ) => Partial<WorkspaceReportSaveViewResult> | Promise<Partial<WorkspaceReportSaveViewResult>>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeWorkspaceId(workspaceId: string | null | undefined): string | null {
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return trimmed || null;
}

function normalizeStageViewsList(raw: unknown): HydratedStageViewDef[] {
  if (!Array.isArray(raw)) return [];
  const out: HydratedStageViewDef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const checked = validateStageViewDef(rec);
    if (!checked.ok || seen.has(checked.stageView.id)) continue;
    seen.add(checked.stageView.id);
    out.push(checked.stageView);
  }
  return out;
}

function normalizeEvaluatedAnalysisIndex(raw: unknown): EvaluatedAnalysisIndex | null {
  const rec = asRecord(raw);
  if (!rec || containsUnsafeHtmlOrScript(rec)) return null;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  const indexPath = typeof rec.indexPath === 'string' ? rec.indexPath.trim() : '';
  const engine = typeof rec.engine === 'string' ? rec.engine.trim() : '';
  const indexFingerprint = typeof rec.indexFingerprint === 'string' ? rec.indexFingerprint.trim() : '';
  const effectiveFingerprint = typeof rec.effectiveFingerprint === 'string' && rec.effectiveFingerprint.trim()
    ? rec.effectiveFingerprint.trim()
    : indexFingerprint;
  if (!id || !indexPath || !engine || !effectiveFingerprint) return null;

  const sourceChecks: AnalysisIndexSourceCheck[] = Array.isArray(rec.sourceChecks)
    ? rec.sourceChecks.flatMap((entry) => {
        const s = asRecord(entry);
        if (!s || typeof s.path !== 'string' || !s.path.trim()) return [];
        return [{
          path: s.path.trim(),
          available: s.available === true,
          stale: s.stale === true,
          ...(typeof s.reason === 'string' && s.reason.trim() ? { reason: s.reason.trim() } : {}),
          ...(typeof s.sizeBytes === 'number' && Number.isFinite(s.sizeBytes) ? { sizeBytes: s.sizeBytes } : {}),
        }];
      })
    : [];

  const staleReasons = Array.isArray(rec.staleReasons)
    ? rec.staleReasons.filter((r): r is string => typeof r === 'string' && r.trim() !== '')
    : [];

  const tables: AnalysisIndexTableDef[] | undefined = Array.isArray(rec.tables)
    ? rec.tables.flatMap((entry): AnalysisIndexTableDef[] => {
        const t = asRecord(entry);
        if (!t || typeof t.name !== 'string' || !t.name.trim()) return [];
        const kind: AnalysisIndexTableDef['kind'] = t.kind === 'view' || t.kind === 'summary' || t.kind === 'binned'
          ? t.kind
          : 'table';
        return [{
          name: t.name.trim(),
          kind,
          ...(typeof t.description === 'string' && t.description.trim() ? { description: t.description.trim() } : {}),
          ...(typeof t.rowCount === 'number' && Number.isFinite(t.rowCount) ? { rowCount: t.rowCount } : {}),
          ...(typeof t.primaryKey === 'string' && t.primaryKey.trim() ? { primaryKey: t.primaryKey.trim() } : {}),
        }];
      })
    : undefined;

  return {
    id,
    ...(typeof rec.title === 'string' && rec.title.trim() ? { title: rec.title.trim() } : {}),
    ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim() } : {}),
    indexPath,
    engine,
    indexFingerprint,
    diskFingerprint: typeof rec.diskFingerprint === 'string' && rec.diskFingerprint.trim()
      ? rec.diskFingerprint.trim()
      : null,
    effectiveFingerprint,
    ...(typeof rec.builtAt === 'string' && rec.builtAt.trim() ? { builtAt: rec.builtAt.trim() } : {}),
    ...(typeof rec.builderScript === 'string' && rec.builderScript.trim() ? { builderScript: rec.builderScript.trim() } : {}),
    ...(tables && tables.length > 0 ? { tables } : {}),
    available: rec.available !== false,
    stale: rec.stale === true,
    staleReasons,
    sourceChecks,
  };
}

function normalizeVariableDictionarySummaries(raw: unknown): VariableDictionarySummary[] {
  if (!Array.isArray(raw)) return [];
  const out: VariableDictionarySummary[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec || containsUnsafeHtmlOrScript(rec)) continue;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    if (!id || !title) continue;
    out.push({
      id,
      title,
      totalVariables: typeof rec.totalVariables === 'number' && Number.isFinite(rec.totalVariables)
        ? rec.totalVariables
        : 0,
      defaultMissingCodeCount: typeof rec.defaultMissingCodeCount === 'number' && Number.isFinite(rec.defaultMissingCodeCount)
        ? rec.defaultMissingCodeCount
        : 0,
    });
  }
  return out;
}

export function createEmptyWorkspaceReportsListResult(
  workspaceId: string | null,
  overrides: Partial<WorkspaceReportsListResult> = {},
): WorkspaceReportsListResult {
  const normalizedWsId = normalizeWorkspaceId(workspaceId);
  return {
    ok: true,
    schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
    workspaceId: normalizedWsId,
    workspaceBound: normalizedWsId !== null,
    cards: [],
    presets: { workspaceLocalCount: 0 },
    stageViews: [],
    defaultStageViewId: null,
    sharedFilters: [],
    focusEntityKey: null,
    excludeSemanticMissingDefault: true,
    analysisIndexFingerprint: null,
    analysisIndex: null,
    analysisIndexes: [],
    variableDictionary: null,
    variableDictionaries: [],
    warnings: [],
    cached: false,
    ...overrides,
  };
}

export function createHttpWorkspaceReportsTransport(
  options: HttpWorkspaceReportsTransportOptions = {},
): WorkspaceReportsTransport {
  const apiBase = (options.apiBase ?? REPORTS_API_BASE).replace(/\/+$/, '');
  const resolveFetch = (): typeof fetch | undefined => (
    options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  );

  return {
    async fetchList(workspaceId, listOptions = {}): Promise<WorkspaceReportsListResult> {
      const normalizedWsId = normalizeWorkspaceId(workspaceId);
      const fetchFn = resolveFetch();
      if (typeof fetchFn !== 'function') {
        return createEmptyWorkspaceReportsListResult(normalizedWsId, {
          ok: false,
          status: 0,
          error: '当前运行环境不可访问工作区报表服务',
        });
      }

      const params = new URLSearchParams();
      if (normalizedWsId) params.set('workspaceId', normalizedWsId);
      if (listOptions.dictQuery) params.set('dictQuery', listOptions.dictQuery);
      if (listOptions.dictGroup) params.set('dictGroup', listOptions.dictGroup);
      if (typeof listOptions.dictOffset === 'number' && Number.isFinite(listOptions.dictOffset)) {
        params.set('dictOffset', String(Math.max(0, Math.trunc(listOptions.dictOffset))));
      }
      if (typeof listOptions.dictLimit === 'number' && Number.isFinite(listOptions.dictLimit)) {
        params.set('dictLimit', String(Math.max(1, Math.trunc(listOptions.dictLimit))));
      }
      const queryStr = params.toString();
      const query = queryStr ? `?${queryStr}` : '';

      let response: Response;
      try {
        response = await fetchFn(`${apiBase}/list${query}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(listOptions.signal ? { signal: listOptions.signal } : {}),
        });
      } catch (error) {
        return createEmptyWorkspaceReportsListResult(normalizedWsId, {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '加载工作区报表列表失败',
        });
      }

      const rawPayload = await response.json().catch(() => null);
      const payload = asRecord(rawPayload);
      if (!response.ok || !payload) {
        const msg = typeof payload?.error === 'string' && payload.error
          ? payload.error
          : `加载工作区报表列表失败（HTTP ${response.status}）`;
        return createEmptyWorkspaceReportsListResult(normalizedWsId, {
          ok: false,
          status: response.status,
          error: msg,
        });
      }

      const rawCards = Array.isArray(payload.cards) ? payload.cards : [];
      const normalizedCards: ReportStageCard[] = [];
      const warnings: string[] = Array.isArray(payload.warnings)
        ? payload.warnings.filter((w): w is string => typeof w === 'string' && w.trim() !== '')
        : [];

      for (const rawCard of rawCards) {
        const card = normalizeReportStageCard(rawCard);
        if (!card) {
          warnings.push('已跳过未通过只读安全校验的报表卡片');
          continue;
        }
        normalizedCards.push(card);
      }

      const rawPresets = asRecord(payload.presets);
      const presets: WorkspaceReportsPresetCounts = {
        workspaceLocalCount: typeof rawPresets?.workspaceLocalCount === 'number' ? rawPresets.workspaceLocalCount : 0,
      };
      const workspaceBound = typeof payload.workspaceBound === 'boolean'
        ? payload.workspaceBound
        : normalizedWsId !== null;
      const schemaVersion = typeof payload.schemaVersion === 'string' && payload.schemaVersion.trim()
        ? payload.schemaVersion.trim()
        : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION;

      const stageViews = normalizeStageViewsList(payload.stageViews);
      const defaultStageViewId = typeof payload.defaultStageViewId === 'string' && payload.defaultStageViewId.trim()
        ? payload.defaultStageViewId.trim()
        : null;
      const sharedFiltersCheck = Array.isArray(payload.sharedFilters)
        ? validateReportFilterDefs(payload.sharedFilters)
        : null;
      const sharedFilters: ReportFilterDef[] = sharedFiltersCheck?.ok ? sharedFiltersCheck.filters : [];
      const focusEntityKey = typeof payload.focusEntityKey === 'string' && payload.focusEntityKey.trim()
        ? payload.focusEntityKey.trim()
        : null;
      const excludeSemanticMissingDefault = typeof payload.excludeSemanticMissingDefault === 'boolean'
        ? payload.excludeSemanticMissingDefault
        : true;
      const analysisIndexes = Array.isArray(payload.analysisIndexes)
        ? payload.analysisIndexes
            .map(normalizeEvaluatedAnalysisIndex)
            .filter((item): item is EvaluatedAnalysisIndex => item !== null)
        : [];
      const analysisIndex = normalizeEvaluatedAnalysisIndex(payload.analysisIndex) ?? analysisIndexes[0] ?? null;
      const analysisIndexFingerprint = typeof payload.analysisIndexFingerprint === 'string' && payload.analysisIndexFingerprint.trim()
        ? payload.analysisIndexFingerprint.trim()
        : (analysisIndex?.effectiveFingerprint ?? null);
      const variableDictionary = normalizeVariableDictionarySlice(payload.variableDictionary);
      const variableDictionaries = normalizeVariableDictionarySummaries(payload.variableDictionaries);
      const responseWorkspaceId = typeof payload.workspaceId === 'string' && payload.workspaceId.trim()
        ? payload.workspaceId.trim()
        : normalizedWsId;

      return {
        ok: true,
        status: response.status,
        schemaVersion,
        workspaceId: responseWorkspaceId,
        workspaceBound,
        cards: normalizedCards,
        presets,
        stageViews,
        defaultStageViewId,
        sharedFilters,
        focusEntityKey,
        excludeSemanticMissingDefault,
        analysisIndexFingerprint,
        analysisIndex,
        analysisIndexes,
        variableDictionary,
        variableDictionaries,
        warnings,
        cached: false,
      };
    },

    async fetchQuery(request, queryOptions = {}): Promise<WorkspaceReportQueryResult> {
      const normalizedWsId = normalizeWorkspaceId(request.workspaceId);
      const reportId = typeof request.reportId === 'string' ? request.reportId.trim() : '';
      if (!reportId) {
        return {
          ok: false,
          status: 400,
          degraded: false,
          cardStatus: 'error',
          cached: false,
          stale: false,
          fingerprint: null,
          card: null,
          warnings: [],
          error: '缺少有效的 reportId',
        };
      }

      const fetchFn = resolveFetch();
      if (typeof fetchFn !== 'function') {
        return {
          ok: false,
          status: 0,
          degraded: true,
          cardStatus: 'unavailable',
          cached: false,
          stale: false,
          fingerprint: null,
          card: null,
          warnings: [],
          error: '当前运行环境不可访问只读报表查询服务',
        };
      }

      let response: Response;
      try {
        response = await fetchFn(`${apiBase}/query`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...(normalizedWsId ? { workspaceId: normalizedWsId } : {}),
            reportId,
            ...(request.filters !== undefined ? { filters: request.filters } : {}),
            ...(request.sharedFilters !== undefined ? { sharedFilters: request.sharedFilters } : {}),
            ...(request.focusedEntity !== undefined ? { focusedEntity: request.focusedEntity } : {}),
            ...(request.excludeSemanticMissing !== undefined
              ? { excludeSemanticMissing: request.excludeSemanticMissing }
              : {}),
            ...(request.forceRefresh === true ? { forceRefresh: true } : {}),
          }),
          ...(queryOptions.signal ? { signal: queryOptions.signal } : {}),
        });
      } catch (error) {
        return {
          ok: false,
          status: 0,
          degraded: true,
          cardStatus: 'degraded',
          cached: false,
          stale: false,
          fingerprint: null,
          card: null,
          warnings: [],
          error: error instanceof Error && error.message ? error.message : '只读报表查询请求失败',
        };
      }

      const rawPayload = await response.json().catch(() => null);
      const payload = asRecord(rawPayload);
      if (!response.ok || !payload) {
        const msg = typeof payload?.error === 'string' && payload.error
          ? payload.error
          : `只读报表查询失败（HTTP ${response.status}）`;
        return {
          ok: false,
          status: response.status,
          degraded: response.status >= 500 || response.status === 503,
          cardStatus: 'error',
          cached: false,
          stale: false,
          fingerprint: null,
          card: null,
          warnings: [],
          error: msg,
        };
      }

      const warnings = Array.isArray(payload.warnings)
        ? payload.warnings.filter((w): w is string => typeof w === 'string' && w.trim() !== '')
        : [];
      const normalizedCard = payload.card !== undefined && payload.card !== null
        ? normalizeReportStageCard(payload.card)
        : null;

      if (payload.ok === false) {
        const reason = typeof payload.error === 'string' && payload.error
          ? payload.error
          : (normalizedCard?.statusReason ?? '报表查询已降级');
        return {
          ok: false,
          status: response.status,
          degraded: payload.degraded !== false,
          cardStatus: normalizedCard?.status ?? 'degraded',
          cached: false,
          stale: false,
          fingerprint: normalizedCard?.fingerprint ?? null,
          card: normalizedCard,
          warnings,
          error: reason,
        };
      }

      if (!normalizedCard) {
        return {
          ok: false,
          status: 422,
          degraded: true,
          cardStatus: 'error',
          cached: false,
          stale: false,
          fingerprint: null,
          card: null,
          warnings,
          error: '报表响应未通过安全校验（已按 fail-closed 拦截）',
        };
      }

      const resolvedFingerprint = typeof payload.fingerprint === 'string' && payload.fingerprint.trim()
        ? payload.fingerprint.trim()
        : (normalizedCard.fingerprint ?? null);
      const resolvedAnalysisIndexFingerprint = typeof payload.analysisIndexFingerprint === 'string'
        && payload.analysisIndexFingerprint.trim()
        ? payload.analysisIndexFingerprint.trim()
        : (normalizedCard.analysisIndexFingerprint ?? null);
      const resolvedExcludeSemanticMissing = typeof payload.excludeSemanticMissing === 'boolean'
        ? payload.excludeSemanticMissing
        : normalizedCard.excludeSemanticMissing;
      const cleanCard: ReportStageCard = {
        ...normalizedCard,
        stale: false,
        ...(resolvedFingerprint ? { fingerprint: resolvedFingerprint } : {}),
        ...(resolvedAnalysisIndexFingerprint ? { analysisIndexFingerprint: resolvedAnalysisIndexFingerprint } : {}),
        ...(typeof resolvedExcludeSemanticMissing === 'boolean'
          ? { excludeSemanticMissing: resolvedExcludeSemanticMissing }
          : {}),
      };

      return {
        ok: true,
        status: response.status,
        degraded: false,
        cardStatus: cleanCard.status,
        cached: payload.cached === true,
        stale: false,
        fingerprint: resolvedFingerprint,
        ...(resolvedAnalysisIndexFingerprint ? { analysisIndexFingerprint: resolvedAnalysisIndexFingerprint } : {}),
        ...(typeof resolvedExcludeSemanticMissing === 'boolean'
          ? { excludeSemanticMissing: resolvedExcludeSemanticMissing }
          : {}),
        card: cleanCard,
        ...(cleanCard.table ? { table: cleanCard.table } : {}),
        ...(cleanCard.chart ? { chart: cleanCard.chart } : {}),
        warnings,
      };
    },

    async savePreset(request, saveOptions = {}): Promise<WorkspaceReportSavePresetResult> {
      if (request.confirmed !== true) {
        return {
          ok: false,
          status: 400,
          error: '保存工作区预设报表需要人工显式确认（confirmed: true）',
        };
      }
      const normalizedWsId = normalizeWorkspaceId(request.workspaceId);
      if (!normalizedWsId) {
        return {
          ok: false,
          status: 400,
          error: '保存预设报表需要已绑定的工作区',
        };
      }
      const fetchFn = resolveFetch();
      if (typeof fetchFn !== 'function') {
        return {
          ok: false,
          status: 0,
          error: '当前运行环境不可访问报表保存服务',
        };
      }

      let response: Response;
      try {
        response = await fetchFn(`${apiBase}/save-preset`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId: normalizedWsId,
            slug: request.slug,
            preset: request.preset,
            confirmed: true,
          }),
          ...(saveOptions.signal ? { signal: saveOptions.signal } : {}),
        });
      } catch (error) {
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '保存预设报表失败',
        };
      }

      const rawPayload = await response.json().catch(() => null);
      const payload = asRecord(rawPayload);
      if (!response.ok || !payload || payload.ok === false) {
        return {
          ok: false,
          status: response.status,
          error: typeof payload?.error === 'string' && payload.error
            ? payload.error
            : `保存预设报表失败（HTTP ${response.status}）`,
        };
      }

      return {
        ok: true,
        status: response.status,
        ...(typeof payload.slug === 'string' ? { slug: payload.slug } : {}),
        ...(typeof payload.relativePath === 'string' ? { relativePath: payload.relativePath } : {}),
        ...(asRecord(payload.preset) ? { preset: payload.preset as unknown as WorkspaceLocalReportPresetDef } : {}),
      };
    },

    async fetchDataSlice(request, sliceOptions = {}): Promise<WorkspaceDataSliceResult> {
      const normalizedWsId = normalizeWorkspaceId(request.workspaceId);
      const emptyFail = (status: number, error: string): WorkspaceDataSliceResult => ({
        ok: false,
        status,
        fingerprint: null,
        columns: [],
        schema: [],
        rows: [],
        totalRows: 0,
        returnedRows: 0,
        offset: request.offset ?? 0,
        limit: request.limit ?? 200,
        truncated: false,
        warnings: [],
        error,
      });

      if (!normalizedWsId) {
        return emptyFail(400, '读取工作区数据切片需要已绑定的本地工作区');
      }
      const fetchFn = resolveFetch();
      if (typeof fetchFn !== 'function') {
        return emptyFail(0, '当前运行环境不可访问只读工作区数据切片服务');
      }

      let response: Response;
      try {
        response = await fetchFn(`${apiBase}/data-slice`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId: normalizedWsId,
            ...(request.path ? { path: request.path } : {}),
            ...(request.analysisIndexId ? { analysisIndexId: request.analysisIndexId } : {}),
            ...(request.table ? { table: request.table } : {}),
            ...(request.columns && request.columns.length > 0 ? { columns: [...request.columns] } : {}),
            ...(request.limit !== undefined ? { limit: request.limit } : {}),
            ...(request.offset !== undefined ? { offset: request.offset } : {}),
            ...(request.filterColumn ? { filterColumn: request.filterColumn } : {}),
            ...(request.filterValue !== undefined ? { filterValue: request.filterValue } : {}),
            ...(request.recordsKey ? { recordsKey: request.recordsKey } : {}),
            ...(request.excludeSemanticMissing !== undefined
              ? { excludeSemanticMissing: request.excludeSemanticMissing }
              : {}),
          }),
          ...(sliceOptions.signal ? { signal: sliceOptions.signal } : {}),
        });
      } catch (error) {
        return emptyFail(0, error instanceof Error && error.message ? error.message : '只读工作区数据切片请求失败');
      }

      const rawPayload = await response.json().catch(() => null);
      const payload = asRecord(rawPayload);
      if (!response.ok || !payload || payload.ok === false) {
        return emptyFail(
          response.status,
          typeof payload?.error === 'string' && payload.error
            ? payload.error
            : `读取工作区只读数据切片失败（HTTP ${response.status}）`,
        );
      }

      if (containsUnsafeHtmlOrScript({ columns: payload.columns, schema: payload.schema })) {
        return emptyFail(422, '数据切片列定义未通过安全校验（已按 fail-closed 拦截）');
      }

      const columns = Array.isArray(payload.columns)
        ? payload.columns.filter((c): c is string => typeof c === 'string' && c.trim() !== '')
        : [];
      const rows = Array.isArray(payload.rows)
        ? payload.rows.flatMap((row) => {
            const rec = asRecord(row);
            return rec ? [rec] : [];
          })
        : [];
      const schema: WorkspaceDataColumnSchema[] = Array.isArray(payload.schema)
        ? payload.schema.flatMap((item): WorkspaceDataColumnSchema[] => {
            const s = asRecord(item);
            if (!s || typeof s.name !== 'string' || !s.name.trim()) return [];
            const colType: WorkspaceDataColumnSchema['type'] =
              s.type === 'number' || s.type === 'boolean' || s.type === 'null' ? s.type : 'string';
            return [{
              name: s.name.trim(),
              type: colType,
              nullable: s.nullable === true,
              ...(typeof s.min === 'number' && Number.isFinite(s.min) ? { min: s.min } : {}),
              ...(typeof s.max === 'number' && Number.isFinite(s.max) ? { max: s.max } : {}),
            }];
          })
        : [];
      const warnings = Array.isArray(payload.warnings)
        ? payload.warnings.filter((w): w is string => typeof w === 'string' && w.trim() !== '')
        : [];

      return {
        ok: true,
        status: response.status,
        sourceKind: payload.sourceKind === 'analysis_index' ? 'analysis_index' : 'file',
        ...(typeof payload.path === 'string' ? { path: payload.path } : {}),
        ...(typeof payload.analysisIndexId === 'string' ? { analysisIndexId: payload.analysisIndexId } : {}),
        ...(typeof payload.table === 'string' ? { table: payload.table } : {}),
        ...(typeof payload.format === 'string' ? { format: payload.format } : {}),
        fingerprint: typeof payload.fingerprint === 'string' ? payload.fingerprint : null,
        columns,
        schema,
        rows,
        totalRows: typeof payload.totalRows === 'number' && Number.isFinite(payload.totalRows)
          ? payload.totalRows
          : rows.length,
        returnedRows: rows.length,
        offset: typeof payload.offset === 'number' && Number.isFinite(payload.offset) ? payload.offset : 0,
        limit: typeof payload.limit === 'number' && Number.isFinite(payload.limit) ? payload.limit : 200,
        truncated: payload.truncated === true,
        warnings,
      };
    },

    async saveView(request, saveOptions = {}): Promise<WorkspaceReportSaveViewResult> {
      if (request.confirmed !== true) {
        return {
          ok: false,
          status: 400,
          error: '保存工作区视图需要人工显式确认（confirmed: true）',
        };
      }
      const normalizedWsId = normalizeWorkspaceId(request.workspaceId);
      if (!normalizedWsId) {
        return {
          ok: false,
          status: 400,
          error: '保存工作区视图需要已绑定的本地工作区',
        };
      }
      const viewId = typeof request.viewId === 'string' ? request.viewId.trim() : '';
      if (!viewId) {
        return {
          ok: false,
          status: 400,
          error: '缺少有效的工作区视图标识（viewId）',
        };
      }
      const fetchFn = resolveFetch();
      if (typeof fetchFn !== 'function') {
        return {
          ok: false,
          status: 0,
          error: '当前运行环境不可访问工作区视图保存服务',
        };
      }

      let response: Response;
      try {
        response = await fetchFn(`${apiBase}/save-view`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId: normalizedWsId,
            viewId,
            view: request.view,
            confirmed: true,
          }),
          ...(saveOptions.signal ? { signal: saveOptions.signal } : {}),
        });
      } catch (error) {
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '保存工作区视图失败',
        };
      }

      const rawPayload = await response.json().catch(() => null);
      const payload = asRecord(rawPayload);
      if (!response.ok || !payload || payload.ok === false) {
        return {
          ok: false,
          status: response.status,
          error: typeof payload?.error === 'string' && payload.error
            ? payload.error
            : `保存工作区视图失败（HTTP ${response.status}）`,
        };
      }

      return {
        ok: true,
        status: response.status,
        ...(typeof payload.viewId === 'string' ? { viewId: payload.viewId } : { viewId }),
        ...(typeof payload.relativePath === 'string' ? { relativePath: payload.relativePath } : {}),
        ...(asRecord(payload.view) ? { view: payload.view as unknown as WorkspaceSavedViewDef } : {}),
      };
    },
  };
}

export function createMemoryWorkspaceReportsTransport(
  handlers: MemoryWorkspaceReportsTransportHandlers = {},
): WorkspaceReportsTransport {
  return {
    async fetchList(workspaceId, listOptions = {}): Promise<WorkspaceReportsListResult> {
      const partial = handlers.fetchList ? await handlers.fetchList(workspaceId, listOptions) : {};
      return createEmptyWorkspaceReportsListResult(workspaceId, partial);
    },

    async fetchQuery(request, queryOptions = {}): Promise<WorkspaceReportQueryResult> {
      if (!handlers.fetchQuery) {
        return {
          ok: false,
          status: 404,
          degraded: false,
          cardStatus: 'error',
          cached: false,
          stale: false,
          fingerprint: null,
          card: null,
          warnings: [],
          error: `No in-memory query handler for "${request.reportId}"`,
        };
      }
      const partial = await handlers.fetchQuery(request, queryOptions);
      const card = partial.card ?? null;
      const ok = partial.ok ?? Boolean(card);
      return {
        ok,
        status: partial.status ?? (ok ? 200 : 500),
        degraded: partial.degraded ?? false,
        cardStatus: partial.cardStatus ?? card?.status ?? (ok ? 'ready' : 'error'),
        cached: partial.cached ?? false,
        stale: partial.stale ?? false,
        fingerprint: partial.fingerprint !== undefined ? partial.fingerprint : (card?.fingerprint ?? null),
        ...(partial.analysisIndexFingerprint !== undefined
          ? { analysisIndexFingerprint: partial.analysisIndexFingerprint }
          : card?.analysisIndexFingerprint
            ? { analysisIndexFingerprint: card.analysisIndexFingerprint }
            : {}),
        ...(partial.excludeSemanticMissing !== undefined
          ? { excludeSemanticMissing: partial.excludeSemanticMissing }
          : typeof card?.excludeSemanticMissing === 'boolean'
            ? { excludeSemanticMissing: card.excludeSemanticMissing }
            : {}),
        card,
        ...(partial.table ? { table: partial.table } : card?.table ? { table: card.table } : {}),
        ...(partial.chart ? { chart: partial.chart } : card?.chart ? { chart: card.chart } : {}),
        warnings: partial.warnings ?? [],
        ...(partial.error ? { error: partial.error } : {}),
      };
    },

    async savePreset(request, saveOptions = {}): Promise<WorkspaceReportSavePresetResult> {
      if (handlers.savePreset) {
        const partial = await handlers.savePreset(request, saveOptions);
        return {
          ok: partial.ok ?? true,
          status: partial.status ?? (partial.ok === false ? 400 : 201),
          ...(partial.slug ? { slug: partial.slug } : {}),
          ...(partial.relativePath ? { relativePath: partial.relativePath } : {}),
          ...(partial.preset ? { preset: partial.preset } : {}),
          ...(partial.error ? { error: partial.error } : {}),
        };
      }
      if (request.confirmed !== true) {
        return {
          ok: false,
          status: 400,
          error: '保存工作区预设报表需要人工显式确认（confirmed: true）',
        };
      }
      const normalizedWsId = normalizeWorkspaceId(request.workspaceId);
      if (!normalizedWsId) {
        return {
          ok: false,
          status: 400,
          error: '保存预设报表需要已绑定的工作区',
        };
      }
      return {
        ok: true,
        status: 201,
        slug: request.slug,
        relativePath: `.phytory/reports/${request.slug}.json`,
      };
    },

    async fetchDataSlice(request, sliceOptions = {}): Promise<WorkspaceDataSliceResult> {
      if (!handlers.fetchDataSlice) {
        return {
          ok: false,
          status: 404,
          fingerprint: null,
          columns: [],
          schema: [],
          rows: [],
          totalRows: 0,
          returnedRows: 0,
          offset: request.offset ?? 0,
          limit: request.limit ?? 200,
          truncated: false,
          warnings: [],
          error: `No in-memory data-slice handler for "${request.path ?? request.analysisIndexId ?? ''}"`,
        };
      }
      const partial = await handlers.fetchDataSlice(request, sliceOptions);
      const rows = partial.rows ?? [];
      const ok = partial.ok ?? true;
      return {
        ok,
        status: partial.status ?? (ok ? 200 : 400),
        sourceKind: partial.sourceKind ?? (request.analysisIndexId ? 'analysis_index' : 'file'),
        ...(partial.path ?? request.path ? { path: partial.path ?? request.path } : {}),
        ...(partial.analysisIndexId ?? request.analysisIndexId
          ? { analysisIndexId: partial.analysisIndexId ?? request.analysisIndexId }
          : {}),
        ...(partial.table ?? request.table ? { table: partial.table ?? request.table } : {}),
        ...(partial.format ? { format: partial.format } : {}),
        fingerprint: partial.fingerprint ?? null,
        columns: partial.columns ?? (rows[0] ? Object.keys(rows[0]) : []),
        schema: partial.schema ?? [],
        rows,
        totalRows: partial.totalRows ?? rows.length,
        returnedRows: partial.returnedRows ?? rows.length,
        offset: partial.offset ?? request.offset ?? 0,
        limit: partial.limit ?? request.limit ?? 200,
        truncated: partial.truncated ?? false,
        warnings: partial.warnings ?? [],
        ...(partial.error ? { error: partial.error } : {}),
      };
    },

    async saveView(request, saveOptions = {}): Promise<WorkspaceReportSaveViewResult> {
      if (request.confirmed !== true) {
        return {
          ok: false,
          status: 400,
          error: '保存工作区视图需要人工显式确认（confirmed: true）',
        };
      }
      const normalizedWsId = normalizeWorkspaceId(request.workspaceId);
      if (!normalizedWsId) {
        return {
          ok: false,
          status: 400,
          error: '保存工作区视图需要已绑定的本地工作区',
        };
      }
      const slugCheck = validateViewSlug(request.viewId);
      if (!slugCheck.ok) {
        return {
          ok: false,
          status: 400,
          error: slugCheck.error,
        };
      }
      const rawView = asRecord(request.view);
      if (!rawView) {
        return {
          ok: false,
          status: 400,
          error: 'view must be a JSON object',
        };
      }
      const viewCheck = validateWorkspaceSavedView({
        ...rawView,
        viewId: slugCheck.slug,
        id: slugCheck.slug,
        savedAt: rawView.savedAt ?? rawView.updatedAt ?? new Date().toISOString(),
      });
      if (!viewCheck.ok) {
        return {
          ok: false,
          status: 400,
          error: viewCheck.error,
        };
      }
      if (handlers.saveView) {
        const partial = await handlers.saveView(
          {
            ...request,
            viewId: slugCheck.slug,
            view: viewCheck.view as unknown as Record<string, unknown>,
          },
          saveOptions,
        );
        return {
          ok: partial.ok ?? true,
          status: partial.status ?? (partial.ok === false ? 400 : 201),
          ...(partial.viewId ? { viewId: partial.viewId } : { viewId: slugCheck.slug }),
          ...(partial.relativePath
            ? { relativePath: partial.relativePath }
            : { relativePath: `.phytory/views/${slugCheck.slug}.json` }),
          ...(partial.view ? { view: partial.view } : { view: viewCheck.view }),
          ...(partial.error ? { error: partial.error } : {}),
        };
      }
      return {
        ok: true,
        status: 201,
        viewId: slugCheck.slug,
        relativePath: `.phytory/views/${slugCheck.slug}.json`,
        view: viewCheck.view,
      };
    },
  };
}

export const httpWorkspaceReportsTransport: WorkspaceReportsTransport = createHttpWorkspaceReportsTransport();
