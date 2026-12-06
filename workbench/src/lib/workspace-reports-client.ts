/**
 * Typed HTTP client and short-lived per-workspace memory cache for the
 * Workspace Report Stage host routes (`/thoughtdag/api/workbench/reports/*`, ADR-0016).
 *
 * Guarantees:
 * - Strictly read-only query path; fail-closed card normalization via shared protocol contract.
 * - Non-blocking staleness detection: when `/list` reports a changed fingerprint vs. cached snapshot,
 *   the cached card content stays visible with `stale: true` and is never auto-rerun in the background.
 * - Single-card refresh occurs only on explicit user action or explicit Stage Action (`set_report_filters`).
 */
import {
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  canonicalizeReportFilters,
  containsUnsafeHtmlOrScript,
  normalizeReportStageCard,
  validateReportFilterDefs,
  validateStageViewDef,
  type AnalysisIndexTableDef,
  type FocusedEntityRef,
  type LocalReportEngine,
  type ReportCardStatus,
  type ReportFilterDef,
  type ReportFilterValue,
  type ReportStageCard,
  type ReportStageTable,
  type SemanticMissingCodeDef,
  type StageViewDef,
  type VariableDictionaryEntry,
  type WorkspaceLocalReportPresetDef,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';

const REPORTS_API_BASE = '/thoughtdag/api/workbench/reports';
export const DEFAULT_REPORTS_CACHE_TTL_MS = 5 * 60 * 1000;
const UNBOUND_WORKSPACE_KEY = '__unbound__';

export interface WorkspaceReportsPresetCounts {
  domainPackCount: number;
  workspaceLocalCount: number;
}

export type HydratedStageViewDef = StageViewDef & {
  packId?: string;
  packName?: string;
};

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

export interface CachedReportSnapshot {
  card: ReportStageCard;
  fingerprint: string | null;
  filtersKey: string;
  fetchedAt: number;
  stale: boolean;
  latestFingerprint?: string | null;
}

export interface CachedWorkspaceReportsState {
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
  listFetchedAt: number;
  snapshotsByReportId: Map<string, CachedReportSnapshot>;
}

export interface WorkspaceReportsClientOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
  now?: () => number;
}

export interface WorkspaceReportsListOptions {
  forceRefresh?: boolean;
  signal?: AbortSignal;
  dictQuery?: string;
  dictGroup?: string;
  dictOffset?: number;
  dictLimit?: number;
}

export interface WorkspaceReportsClient {
  listReports(
    workspaceId: string | null,
    options?: WorkspaceReportsListOptions,
  ): Promise<WorkspaceReportsListResult>;
  queryReport(
    request: WorkspaceReportQueryRequest,
    options?: { signal?: AbortSignal },
  ): Promise<WorkspaceReportQueryResult>;
  saveReportPreset(
    request: WorkspaceReportSavePresetRequest,
    options?: { signal?: AbortSignal },
  ): Promise<WorkspaceReportSavePresetResult>;
  getCachedWorkspace(workspaceId: string | null): CachedWorkspaceReportsState | null;
  markReportStale(workspaceId: string | null, reportId: string, nextFingerprint?: string | null): void;
  invalidateWorkspace(workspaceId?: string | null): void;
  clearCache(): void;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function workspaceKeyOf(workspaceId: string | null | undefined): string {
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return trimmed || UNBOUND_WORKSPACE_KEY;
}

function normalizeWorkspaceId(workspaceId: string | null | undefined): string | null {
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return trimmed || null;
}

function normalizeMissingCodeDef(raw: unknown): SemanticMissingCodeDef | null {
  const rec = asRecord(raw);
  if (!rec || containsUnsafeHtmlOrScript(rec)) return null;
  const code = typeof rec.code === 'number' && Number.isFinite(rec.code)
    ? rec.code
    : (typeof rec.code === 'string' && rec.code.trim() ? rec.code.trim() : null);
  if (code === null) return null;
  return {
    code,
    ...(typeof rec.label === 'string' && rec.label.trim() ? { label: rec.label.trim() } : {}),
    ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim() } : {}),
    ...(typeof rec.category === 'string' && rec.category.trim() ? { category: rec.category.trim() } : {}),
  };
}

function normalizeStageViewsList(raw: unknown): HydratedStageViewDef[] {
  if (!Array.isArray(raw)) return [];
  const out: HydratedStageViewDef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const { packId, packName, ...rest } = rec;
    const checked = validateStageViewDef(rest);
    if (!checked.ok || seen.has(checked.stageView.id)) continue;
    seen.add(checked.stageView.id);
    out.push({
      ...checked.stageView,
      ...(typeof packId === 'string' && packId.trim() ? { packId: packId.trim() } : {}),
      ...(typeof packName === 'string' && packName.trim() ? { packName: packName.trim() } : {}),
    });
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

function normalizeVariableDictionarySlice(raw: unknown): VariableDictionarySlice | null {
  const rec = asRecord(raw);
  if (!rec || containsUnsafeHtmlOrScript(rec)) return null;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  const title = typeof rec.title === 'string' ? rec.title.trim() : '';
  if (!id || !title || !Array.isArray(rec.variables)) return null;

  const defaultMissingCodes = Array.isArray(rec.defaultMissingCodes)
    ? rec.defaultMissingCodes
        .map(normalizeMissingCodeDef)
        .filter((item): item is SemanticMissingCodeDef => item !== null)
    : [];

  const variables: VariableDictionaryEntry[] = [];
  for (const rawVar of rec.variables) {
    const v = asRecord(rawVar);
    if (!v || typeof v.name !== 'string' || !v.name.trim()) continue;
    const label = typeof v.label === 'string' && v.label.trim() ? v.label.trim() : v.name.trim();
    const valueLabelsRec = asRecord(v.valueLabels);
    const valueLabels = valueLabelsRec
      ? Object.fromEntries(
          Object.entries(valueLabelsRec)
            .filter(([, val]) => typeof val === 'string' && val.trim() !== '')
            .map(([k, val]) => [k, String(val).trim()]),
        )
      : undefined;
    const missingCodes = Array.isArray(v.missingCodes)
      ? v.missingCodes
          .map(normalizeMissingCodeDef)
          .filter((item): item is SemanticMissingCodeDef => item !== null)
      : undefined;

    variables.push({
      name: v.name.trim(),
      label,
      ...(typeof v.labelEn === 'string' && v.labelEn.trim() ? { labelEn: v.labelEn.trim() } : {}),
      ...(typeof v.group === 'string' && v.group.trim() ? { group: v.group.trim() } : {}),
      ...(typeof v.form === 'string' && v.form.trim() ? { form: v.form.trim() } : {}),
      ...(typeof v.dataType === 'string' && v.dataType.trim()
        ? { dataType: v.dataType.trim() as VariableDictionaryEntry['dataType'] }
        : {}),
      ...(typeof v.unit === 'string' && v.unit.trim() ? { unit: v.unit.trim() } : {}),
      ...(typeof v.description === 'string' && v.description.trim() ? { description: v.description.trim() } : {}),
      ...(typeof v.table === 'string' && v.table.trim() ? { table: v.table.trim() } : {}),
      ...(valueLabels && Object.keys(valueLabels).length > 0 ? { valueLabels } : {}),
      ...(missingCodes && missingCodes.length > 0 ? { missingCodes } : {}),
      ...(typeof v.useDefaultMissingCodes === 'boolean' ? { useDefaultMissingCodes: v.useDefaultMissingCodes } : {}),
    });
  }

  const groups = Array.isArray(rec.groups)
    ? rec.groups.filter((g): g is string => typeof g === 'string' && g.trim() !== '')
    : [...new Set(variables.map((v) => v.group).filter((g): g is string => Boolean(g)))].sort();

  const totalVariables = typeof rec.totalVariables === 'number' && Number.isFinite(rec.totalVariables)
    ? rec.totalVariables
    : variables.length;
  const matchedVariables = typeof rec.matchedVariables === 'number' && Number.isFinite(rec.matchedVariables)
    ? rec.matchedVariables
    : variables.length;
  const returnedVariables = typeof rec.returnedVariables === 'number' && Number.isFinite(rec.returnedVariables)
    ? rec.returnedVariables
    : variables.length;

  const offset = typeof rec.offset === 'number' && Number.isFinite(rec.offset)
    ? Math.max(0, Math.trunc(rec.offset))
    : 0;
  const limit = typeof rec.limit === 'number' && Number.isFinite(rec.limit)
    ? Math.max(1, Math.trunc(rec.limit))
    : Math.max(variables.length, 100);
  const truncated = rec.truncated === true || offset + variables.length < matchedVariables;
  const hasMore = rec.hasMore === true || truncated;

  return {
    id,
    title,
    ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim() } : {}),
    ...(typeof rec.version === 'string' && rec.version.trim() ? { version: rec.version.trim() } : {}),
    totalVariables,
    matchedVariables,
    returnedVariables,
    offset,
    limit,
    truncated,
    hasMore,
    defaultMissingCodes,
    groups,
    variables,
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

function buildQueryCacheScopeKey(request: WorkspaceReportQueryRequest): string {
  const hasLinkedScope = request.sharedFilters !== undefined
    || request.focusedEntity !== undefined
    || request.excludeSemanticMissing !== undefined
    || request.analysisIndexFingerprint !== undefined;
  if (!hasLinkedScope) {
    return canonicalizeReportFilters(request.filters ?? {});
  }
  return canonicalizeReportFilters({
    cardFilters: request.filters ?? {},
    sharedFilters: request.sharedFilters ?? {},
    focusedEntity: request.focusedEntity ?? null,
    excludeSemanticMissing: request.excludeSemanticMissing ?? null,
    analysisIndexFingerprint: request.analysisIndexFingerprint ?? null,
  });
}

function hasRenderedPayload(card: ReportStageCard): boolean {
  return Boolean(
    (Array.isArray(card.blocks) && card.blocks.length > 0)
    || card.chart
    || card.table,
  );
}

function mergeListCardWithSnapshot(
  serverCard: ReportStageCard,
  snapshot: CachedReportSnapshot | undefined,
): ReportStageCard {
  if (!snapshot) return serverCard;

  const prevFp = snapshot.fingerprint;
  const nextFp = serverCard.fingerprint ?? null;
  const fingerprintChanged = Boolean(prevFp && nextFp && prevFp !== nextFp);
  const stale = serverCard.stale === true || snapshot.stale === true || fingerprintChanged;

  if (stale) {
    snapshot.stale = true;
    if (nextFp) snapshot.latestFingerprint = nextFp;
  }

  // Preserve previously queried blocks/chart/table when `/list` returns metadata-only preset card
  if (!hasRenderedPayload(serverCard) && hasRenderedPayload(snapshot.card)) {
    return {
      ...serverCard,
      stale,
      ...(snapshot.card.blocks ? { blocks: snapshot.card.blocks } : {}),
      ...(snapshot.card.chart ? { chart: snapshot.card.chart } : {}),
      ...(snapshot.card.table ? { table: snapshot.card.table } : {}),
      ...(snapshot.card.activeFilters ? { activeFilters: snapshot.card.activeFilters } : {}),
      ...(snapshot.card.updatedAt !== undefined ? { updatedAt: snapshot.card.updatedAt } : {}),
    };
  }

  return stale && !serverCard.stale ? { ...serverCard, stale: true } : serverCard;
}

export function createWorkspaceReportsClient(
  options: WorkspaceReportsClientOptions = {},
): WorkspaceReportsClient {
  const apiBase = (options.apiBase ?? REPORTS_API_BASE).replace(/\/+$/, '');
  const cacheTtlMs = typeof options.cacheTtlMs === 'number' && Number.isFinite(options.cacheTtlMs) && options.cacheTtlMs >= 0
    ? options.cacheTtlMs
    : DEFAULT_REPORTS_CACHE_TTL_MS;
  const nowFn = options.now ?? (() => Date.now());
  const resolveFetch = (): typeof fetch | undefined => (
    options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  );

  const cacheByWorkspace = new Map<string, CachedWorkspaceReportsState>();

  function ensureWorkspaceBucket(workspaceId: string | null): CachedWorkspaceReportsState {
    const key = workspaceKeyOf(workspaceId);
    let bucket = cacheByWorkspace.get(key);
    if (!bucket) {
      bucket = {
        schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
        workspaceId,
        workspaceBound: workspaceId !== null,
        cards: [],
        presets: { domainPackCount: 0, workspaceLocalCount: 0 },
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
        listFetchedAt: 0,
        snapshotsByReportId: new Map(),
      };
      cacheByWorkspace.set(key, bucket);
    }
    return bucket;
  }

  function makeFallbackListResult(
    normalizedWsId: string | null,
    existing: CachedWorkspaceReportsState | undefined,
    status: number,
    error: string,
  ): WorkspaceReportsListResult {
    return {
      ok: false,
      status,
      schemaVersion: existing?.schemaVersion ?? WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      workspaceId: normalizedWsId,
      workspaceBound: normalizedWsId !== null,
      cards: existing?.cards ?? [],
      presets: existing?.presets ?? { domainPackCount: 0, workspaceLocalCount: 0 },
      stageViews: existing?.stageViews ?? [],
      defaultStageViewId: existing?.defaultStageViewId ?? null,
      sharedFilters: existing?.sharedFilters ?? [],
      focusEntityKey: existing?.focusEntityKey ?? null,
      excludeSemanticMissingDefault: existing?.excludeSemanticMissingDefault ?? true,
      analysisIndexFingerprint: existing?.analysisIndexFingerprint ?? null,
      analysisIndex: existing?.analysisIndex ?? null,
      analysisIndexes: existing?.analysisIndexes ?? [],
      variableDictionary: existing?.variableDictionary ?? null,
      variableDictionaries: existing?.variableDictionaries ?? [],
      warnings: existing?.warnings ?? [],
      cached: false,
      error,
    };
  }

  return {
    async listReports(workspaceId, listOptions = {}): Promise<WorkspaceReportsListResult> {
      const normalizedWsId = normalizeWorkspaceId(workspaceId);
      const key = workspaceKeyOf(normalizedWsId);
      const existing = cacheByWorkspace.get(key);
      const now = nowFn();
      const hasDictQueryParams = Boolean(
        listOptions.dictQuery
        || listOptions.dictGroup
        || listOptions.dictOffset !== undefined
        || listOptions.dictLimit !== undefined,
      );

      if (
        !listOptions.forceRefresh
        && !hasDictQueryParams
        && existing
        && existing.listFetchedAt > 0
        && now - existing.listFetchedAt <= cacheTtlMs
      ) {
        return {
          ok: true,
          schemaVersion: existing.schemaVersion,
          workspaceId: existing.workspaceId,
          workspaceBound: existing.workspaceBound,
          cards: existing.cards,
          presets: existing.presets,
          stageViews: existing.stageViews,
          defaultStageViewId: existing.defaultStageViewId,
          sharedFilters: existing.sharedFilters,
          focusEntityKey: existing.focusEntityKey,
          excludeSemanticMissingDefault: existing.excludeSemanticMissingDefault,
          analysisIndexFingerprint: existing.analysisIndexFingerprint,
          analysisIndex: existing.analysisIndex,
          analysisIndexes: existing.analysisIndexes,
          variableDictionary: existing.variableDictionary,
          variableDictionaries: existing.variableDictionaries,
          warnings: existing.warnings,
          cached: true,
        };
      }

      const fetchFn = resolveFetch();
      if (typeof fetchFn !== 'function') {
        return makeFallbackListResult(normalizedWsId, existing, 0, '当前运行环境不可访问工作区报表服务');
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
        return makeFallbackListResult(
          normalizedWsId,
          existing,
          0,
          error instanceof Error && error.message ? error.message : '加载工作区报表列表失败',
        );
      }

      const rawPayload = await response.json().catch(() => null);
      const payload = asRecord(rawPayload);
      if (!response.ok || !payload) {
        const msg = typeof payload?.error === 'string' && payload.error
          ? payload.error
          : `加载工作区报表列表失败（HTTP ${response.status}）`;
        return makeFallbackListResult(normalizedWsId, existing, response.status, msg);
      }

      const bucket = ensureWorkspaceBucket(normalizedWsId);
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
        const snapshot = bucket.snapshotsByReportId.get(card.id);
        const merged = mergeListCardWithSnapshot(card, snapshot);
        if (!snapshot && hasRenderedPayload(card) && card.fingerprint) {
          bucket.snapshotsByReportId.set(card.id, {
            card: merged,
            fingerprint: card.fingerprint,
            filtersKey: canonicalizeReportFilters(card.activeFilters ?? {}),
            fetchedAt: now,
            stale: card.stale,
          });
        }
        normalizedCards.push(merged);
      }

      const rawPresets = asRecord(payload.presets);
      const presets: WorkspaceReportsPresetCounts = {
        domainPackCount: typeof rawPresets?.domainPackCount === 'number' ? rawPresets.domainPackCount : 0,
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
      const workspaceMatches = !normalizedWsId || !responseWorkspaceId || responseWorkspaceId === normalizedWsId;

      if (workspaceMatches && !hasDictQueryParams) {
        bucket.schemaVersion = schemaVersion;
        bucket.workspaceId = responseWorkspaceId;
        bucket.workspaceBound = workspaceBound;
        bucket.cards = normalizedCards;
        bucket.presets = presets;
        bucket.stageViews = stageViews;
        bucket.defaultStageViewId = defaultStageViewId;
        bucket.sharedFilters = sharedFilters;
        bucket.focusEntityKey = focusEntityKey;
        bucket.excludeSemanticMissingDefault = excludeSemanticMissingDefault;
        bucket.analysisIndexFingerprint = analysisIndexFingerprint;
        bucket.analysisIndex = analysisIndex;
        bucket.analysisIndexes = analysisIndexes;
        bucket.variableDictionary = variableDictionary;
        bucket.variableDictionaries = variableDictionaries;
        bucket.warnings = warnings;
        bucket.listFetchedAt = now;
      }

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

    async queryReport(request, queryOptions = {}): Promise<WorkspaceReportQueryResult> {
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

      const filtersKey = buildQueryCacheScopeKey(request);
      const bucket = ensureWorkspaceBucket(normalizedWsId);
      const existingSnapshot = bucket.snapshotsByReportId.get(reportId);
      const now = nowFn();

      if (
        !request.forceRefresh
        && existingSnapshot
        && !existingSnapshot.stale
        && existingSnapshot.filtersKey === filtersKey
        && now - existingSnapshot.fetchedAt <= cacheTtlMs
      ) {
        return {
          ok: true,
          status: 200,
          degraded: false,
          cardStatus: existingSnapshot.card.status,
          cached: true,
          stale: false,
          fingerprint: existingSnapshot.fingerprint,
          ...(existingSnapshot.card.analysisIndexFingerprint
            ? { analysisIndexFingerprint: existingSnapshot.card.analysisIndexFingerprint }
            : {}),
          ...(typeof existingSnapshot.card.excludeSemanticMissing === 'boolean'
            ? { excludeSemanticMissing: existingSnapshot.card.excludeSemanticMissing }
            : {}),
          card: existingSnapshot.card,
          ...(existingSnapshot.card.table ? { table: existingSnapshot.card.table } : {}),
          ...(existingSnapshot.card.chart ? { chart: existingSnapshot.card.chart } : {}),
          warnings: [],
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
        if (normalizedCard) {
          bucket.cards = upsertCardInList(bucket.cards, normalizedCard);
        }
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

      bucket.snapshotsByReportId.set(reportId, {
        card: cleanCard,
        fingerprint: resolvedFingerprint,
        filtersKey,
        fetchedAt: now,
        stale: false,
        latestFingerprint: resolvedFingerprint,
      });
      bucket.cards = upsertCardInList(bucket.cards, cleanCard);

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

    async saveReportPreset(request, saveOptions = {}): Promise<WorkspaceReportSavePresetResult> {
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

      // Invalidate workspace list cache so next list reflects newly saved preset
      const bucket = cacheByWorkspace.get(workspaceKeyOf(normalizedWsId));
      if (bucket) {
        bucket.listFetchedAt = 0;
        const presetId = typeof asRecord(payload.preset)?.id === 'string'
          ? (asRecord(payload.preset)!.id as string)
          : request.slug;
        bucket.snapshotsByReportId.delete(presetId);
      }

      return {
        ok: true,
        status: response.status,
        ...(typeof payload.slug === 'string' ? { slug: payload.slug } : {}),
        ...(typeof payload.relativePath === 'string' ? { relativePath: payload.relativePath } : {}),
        ...(asRecord(payload.preset) ? { preset: payload.preset as unknown as WorkspaceLocalReportPresetDef } : {}),
      };
    },

    getCachedWorkspace(workspaceId): CachedWorkspaceReportsState | null {
      return cacheByWorkspace.get(workspaceKeyOf(workspaceId)) ?? null;
    },

    markReportStale(workspaceId, reportId, nextFingerprint): void {
      const bucket = cacheByWorkspace.get(workspaceKeyOf(workspaceId));
      if (!bucket) return;
      const snapshot = bucket.snapshotsByReportId.get(reportId);
      if (snapshot) {
        snapshot.stale = true;
        if (nextFingerprint !== undefined) snapshot.latestFingerprint = nextFingerprint;
      }
      bucket.cards = bucket.cards.map((card) => (
        card.id === reportId
          ? { ...card, stale: true, ...(nextFingerprint ? { fingerprint: nextFingerprint } : {}) }
          : card
      ));
    },

    invalidateWorkspace(workspaceId): void {
      if (workspaceId === undefined) {
        cacheByWorkspace.clear();
        return;
      }
      cacheByWorkspace.delete(workspaceKeyOf(workspaceId));
    },

    clearCache(): void {
      cacheByWorkspace.clear();
    },
  };
}

function upsertCardInList(cards: readonly ReportStageCard[], nextCard: ReportStageCard): ReportStageCard[] {
  const idx = cards.findIndex((item) => item.id === nextCard.id);
  if (idx < 0) return [...cards, nextCard];
  const copy = [...cards];
  copy[idx] = nextCard;
  return copy;
}

export const workspaceReportsClient: WorkspaceReportsClient = createWorkspaceReportsClient();

export function listWorkspaceReports(
  workspaceId: string | null,
  options?: WorkspaceReportsListOptions,
): Promise<WorkspaceReportsListResult> {
  return workspaceReportsClient.listReports(workspaceId, options);
}

export function queryWorkspaceReport(
  request: WorkspaceReportQueryRequest,
  options?: { signal?: AbortSignal },
): Promise<WorkspaceReportQueryResult> {
  return workspaceReportsClient.queryReport(request, options);
}

export function saveWorkspaceReportPreset(
  request: WorkspaceReportSavePresetRequest,
  options?: { signal?: AbortSignal },
): Promise<WorkspaceReportSavePresetResult> {
  return workspaceReportsClient.saveReportPreset(request, options);
}

export function clearWorkspaceReportsCache(): void {
  workspaceReportsClient.clearCache();
}
