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
  normalizeReportStageCard,
  type ReportCardStatus,
  type ReportStageCard,
  type ReportStageTable,
  type WorkspaceLocalReportPresetDef,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';

const REPORTS_API_BASE = '/thoughtdag/api/workbench/reports';
export const DEFAULT_REPORTS_CACHE_TTL_MS = 5 * 60 * 1000;
const UNBOUND_WORKSPACE_KEY = '__unbound__';

export interface WorkspaceReportsPresetCounts {
  domainPackCount: number;
  workspaceLocalCount: number;
}

export interface WorkspaceReportsListResult {
  ok: boolean;
  status?: number;
  schemaVersion: string;
  workspaceId: string | null;
  workspaceBound: boolean;
  cards: ReportStageCard[];
  presets: WorkspaceReportsPresetCounts;
  warnings: string[];
  cached: boolean;
  error?: string;
}

export interface WorkspaceReportQueryRequest {
  workspaceId?: string | null;
  reportId: string;
  filters?: Record<string, unknown>;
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
  workspaceId: string | null;
  workspaceBound: boolean;
  cards: ReportStageCard[];
  presets: WorkspaceReportsPresetCounts;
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

export interface WorkspaceReportsClient {
  listReports(
    workspaceId: string | null,
    options?: { forceRefresh?: boolean; signal?: AbortSignal },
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
        workspaceId,
        workspaceBound: workspaceId !== null,
        cards: [],
        presets: { domainPackCount: 0, workspaceLocalCount: 0 },
        warnings: [],
        listFetchedAt: 0,
        snapshotsByReportId: new Map(),
      };
      cacheByWorkspace.set(key, bucket);
    }
    return bucket;
  }

  return {
    async listReports(workspaceId, listOptions = {}): Promise<WorkspaceReportsListResult> {
      const normalizedWsId = normalizeWorkspaceId(workspaceId);
      const key = workspaceKeyOf(normalizedWsId);
      const existing = cacheByWorkspace.get(key);
      const now = nowFn();

      if (
        !listOptions.forceRefresh
        && existing
        && existing.listFetchedAt > 0
        && now - existing.listFetchedAt <= cacheTtlMs
      ) {
        return {
          ok: true,
          schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
          workspaceId: existing.workspaceId,
          workspaceBound: existing.workspaceBound,
          cards: existing.cards,
          presets: existing.presets,
          warnings: existing.warnings,
          cached: true,
        };
      }

      const fetchFn = resolveFetch();
      if (typeof fetchFn !== 'function') {
        return {
          ok: false,
          status: 0,
          schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
          workspaceId: normalizedWsId,
          workspaceBound: normalizedWsId !== null,
          cards: existing?.cards ?? [],
          presets: existing?.presets ?? { domainPackCount: 0, workspaceLocalCount: 0 },
          warnings: existing?.warnings ?? [],
          cached: false,
          error: '当前运行环境不可访问工作区报表服务',
        };
      }

      const query = normalizedWsId ? `?workspaceId=${encodeURIComponent(normalizedWsId)}` : '';
      let response: Response;
      try {
        response = await fetchFn(`${apiBase}/list${query}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(listOptions.signal ? { signal: listOptions.signal } : {}),
        });
      } catch (error) {
        return {
          ok: false,
          status: 0,
          schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
          workspaceId: normalizedWsId,
          workspaceBound: normalizedWsId !== null,
          cards: existing?.cards ?? [],
          presets: existing?.presets ?? { domainPackCount: 0, workspaceLocalCount: 0 },
          warnings: existing?.warnings ?? [],
          cached: false,
          error: error instanceof Error && error.message ? error.message : '加载工作区报表列表失败',
        };
      }

      const rawPayload = await response.json().catch(() => null);
      const payload = asRecord(rawPayload);
      if (!response.ok || !payload) {
        const msg = typeof payload?.error === 'string' && payload.error
          ? payload.error
          : `加载工作区报表列表失败（HTTP ${response.status}）`;
        return {
          ok: false,
          status: response.status,
          schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
          workspaceId: normalizedWsId,
          workspaceBound: normalizedWsId !== null,
          cards: existing?.cards ?? [],
          presets: existing?.presets ?? { domainPackCount: 0, workspaceLocalCount: 0 },
          warnings: existing?.warnings ?? [],
          cached: false,
          error: msg,
        };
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

      bucket.workspaceId = normalizedWsId;
      bucket.workspaceBound = workspaceBound;
      bucket.cards = normalizedCards;
      bucket.presets = presets;
      bucket.warnings = warnings;
      bucket.listFetchedAt = now;

      return {
        ok: true,
        status: response.status,
        schemaVersion: typeof payload.schemaVersion === 'string'
          ? payload.schemaVersion
          : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
        workspaceId: normalizedWsId,
        workspaceBound,
        cards: normalizedCards,
        presets,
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

      const filtersKey = canonicalizeReportFilters(request.filters ?? {});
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
      const cleanCard: ReportStageCard = {
        ...normalizedCard,
        stale: false,
        ...(resolvedFingerprint ? { fingerprint: resolvedFingerprint } : {}),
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
  options?: { forceRefresh?: boolean; signal?: AbortSignal },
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
