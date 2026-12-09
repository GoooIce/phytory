/**
 * Deterministic Zustand state store & read-only Stage Action reducer/dispatcher
 * for Session Mode's Workspace Report Stage (ADR-0016 / ADR-0020).
 *
 * Guarantees:
 * - Strictly fail-closed validation via `validateStageAction`, `validateIsolatedPanelReturnMessage`,
 *   and `normalizeReportStageCard`.
 * - Single owner of per-workspace `/list` TTL caching, query snapshot caching, non-blocking
 *   staleness detection, and in-flight deduplication above the stateless `WorkspaceReportsTransport` port.
 * - Zero write/mutation side effects: Stage Actions and Isolated Panel returns only adjust
 *   read-only view state or trigger single-card read-only `/query` refreshes.
 * - Explicit report citation chips build a concise incremental prompt prefix (never dumping
 *   the whole stage page silently).
 */
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import {
  BASE_STAGE_VIEWS,
  canonicalizeReportFilters,
  containsUnsafeHtmlOrScript,
  normalizeReportStageCard,
  validateIsolatedPanelReturnMessage,
  type FocusedEntityRef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  DEFAULT_REPORTS_CACHE_TTL_MS,
  httpWorkspaceReportsTransport,
  type VariableDictionarySlice,
  type WorkspaceReportQueryRequest,
  type WorkspaceReportQueryResult,
  type WorkspaceReportsListResult,
  type WorkspaceReportsTransport,
} from './workspace-reports-client.ts';
import { exportIsolatedPanelPngDataUrl } from './isolated-panel-export.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_CITED_REPORTS,
  MAX_FALLBACK_NOTICES,
  asRecord,
  createEmptyWorkspaceStageSlice,
  nextStageId,
  stageWorkspaceKey,
  type ApplyCanvasViewReplayResult,
  type ApplyStageActionResult,
  type CitedReportChip,
  type HandleIsolatedPanelReturnResult,
  type SessionStageStoreState,
  type StageCategory,
  type StageFallbackNotice,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import {
  areFilterValuesEqual,
  cardMatchesRefreshBatch,
  cardMatchesStageCategory,
  createPendingRefreshBatch,
  defaultSharedFilterValues,
  hasRenderedPayload,
  isIsolatedPanelCard,
  isQueryablePresetCard,
  mergeCardsPreservingState,
  mergeStageRefreshChange,
  resolveEffectiveSharedFilterDefs,
  resolveVisibleStageCards,
  sanitizeSharedFilterPatchValue,
  type PendingRefreshBatch,
} from './session-stage/stage-filtering.ts';
import {
  evaluateStageAction,
  extractStageEventsFromSessionLog,
  type StageActionFollowUp,
} from './session-stage/stage-actions.ts';
import {
  buildCardFromIsolatedPanelSendCanvas,
  buildIsolatedPanelCitationChip,
} from './session-stage/stage-context.ts';
import {
  evaluateCanvasViewReplay,
  hasWorkspaceReplayMetadata,
  normalizeCanvasReplayContext,
} from './session-stage/view-replay.ts';

export type {
  ApplyCanvasViewReplayOptions,
  ApplyCanvasViewReplayResult,
  ApplyStageActionOptions,
  ApplyStageActionResult,
  CitedReportChip,
  ComposerPrefillDraft,
  ExtractedSessionStageEvent,
  HandleIsolatedPanelReturnOptions,
  HandleIsolatedPanelReturnResult,
  IsolatedPanelInitPayload,
  IsolatedPanelReturnRejectedInfo,
  PackStageActionEnvelope,
  ParsedStageContextHeader,
  ParsedUserPromptParts,
  SelectedVariableRef,
  SessionStageStoreState,
  StageActionLogEntry,
  StageCategory,
  StageFallbackNotice,
  StageRefreshChange,
  StageViewReplayBanner,
  SynthesizedStageContext,
  VariableDictionaryQueryOptions,
  ViewReplayStatus,
  WorkspaceStageSlice,
} from './session-stage/types.ts';

export {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  createEmptyWorkspaceStageSlice,
  stageWorkspaceKey,
} from './session-stage/types.ts';

export {
  cardMatchesStageCategory,
  cardSubscribesToChange,
  defaultSharedFilterValues,
  hasRenderedPayload,
  isIsolatedPanelCard,
  isQueryablePresetCard,
  resolveActiveStageView,
  resolveEffectiveSharedFilterDefs,
  resolveVisibleStageCards,
  synthesizeCardFromDomainPreset,
} from './session-stage/stage-filtering.ts';

export {
  extractStageEventsFromSessionLog,
  normalizeChartToComposedReportAction,
} from './session-stage/stage-actions.ts';

export {
  buildCitedReportsContextPrefix,
  buildIsolatedPanelInitPayload,
  buildReportCitationChip,
  buildStageContextChipPayload,
  buildStageContextPrefix,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
  hasActiveStageContextMetadata,
  parseStageContextBlock,
  splitUserCitedPrefix,
} from './session-stage/stage-context.ts';

export interface CreateSessionStageStoreOptions {
  cacheTtlMs?: number;
  now?: () => number;
}

export type SessionStageStoreApi = UseBoundStore<StoreApi<SessionStageStoreState>>;

interface WorkspaceListCacheEntry {
  result: WorkspaceReportsListResult;
  fetchedAt: number;
}

interface CachedReportSnapshot {
  card: ReportStageCard;
  fingerprint: string | null;
  filtersKey: string;
  fetchedAt: number;
  stale: boolean;
  latestFingerprint?: string | null;
}

export function selectPrimaryPresentationCardId(cards: readonly ReportStageCard[]): string | null {
  if (cards.length === 0) return null;
  const readyIsolated = cards.find((card) => isIsolatedPanelCard(card) && card.status === 'ready');
  if (readyIsolated) return readyIsolated.id;
  const anyIsolated = cards.find((card) => isIsolatedPanelCard(card));
  if (anyIsolated) return anyIsolated.id;
  const firstReady = cards.find((card) => card.status === 'ready');
  return (firstReady ?? cards[0])?.id ?? null;
}

// eslint-disable-next-line no-control-regex
const PRESENTATION_NOTICE_CTRL_RE = /[\u0000-\u001F\u007F]/;

function sanitizePresentationNotice(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200) return null;
  if (PRESENTATION_NOTICE_CTRL_RE.test(trimmed)) return null;
  if (containsUnsafeHtmlOrScript(trimmed)) return null;
  return trimmed;
}

function updateSlice(
  state: SessionStageStoreState,
  workspaceId: string | null,
  updater: (prev: WorkspaceStageSlice) => WorkspaceStageSlice,
): Pick<SessionStageStoreState, 'byWorkspace'> {
  const key = stageWorkspaceKey(workspaceId);
  const prev = state.byWorkspace[key] ?? createEmptyWorkspaceStageSlice();
  return {
    byWorkspace: {
      ...state.byWorkspace,
      [key]: updater(prev),
    },
  };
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

function upsertCardInList(cards: readonly ReportStageCard[], nextCard: ReportStageCard): ReportStageCard[] {
  const idx = cards.findIndex((item) => item.id === nextCard.id);
  if (idx < 0) return [...cards, nextCard];
  const copy = [...cards];
  copy[idx] = nextCard;
  return copy;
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

function reconcileWorkspaceListHydration(
  prev: WorkspaceStageSlice,
  result: WorkspaceReportsListResult,
  mode: 'load' | 'probe',
): WorkspaceStageSlice {
  const nextStageViews = result.stageViews ?? [];
  const currentViewStillExists = Boolean(
    prev.activeStageViewId && nextStageViews.some((view) => view.id === prev.activeStageViewId),
  );
  const nextActiveViewId = prev.loadedOnce
    ? (currentViewStillExists ? prev.activeStageViewId : (prev.activeStageViewId ? (result.defaultStageViewId ?? null) : null))
    : (prev.activeStageViewId ?? result.defaultStageViewId ?? null);

  const nextSharedFilterDefs = result.sharedFilters ?? [];
  const activeViewForDefaults = nextActiveViewId
    ? nextStageViews.find((v) => v.id === nextActiveViewId) ?? null
    : null;
  const defaultFilters = defaultSharedFilterValues([
    ...(activeViewForDefaults?.sharedFilters ?? []),
    ...nextSharedFilterDefs,
  ]);
  const nextSharedFilters = prev.loadedOnce
    ? prev.sharedFilters
    : { ...defaultFilters, ...prev.sharedFilters };

  const nextDefaultExclude = typeof result.excludeSemanticMissingDefault === 'boolean'
    ? result.excludeSemanticMissingDefault
    : (mode === 'probe' ? prev.excludeSemanticMissingDefault : true);
  const nextExclude = prev.loadedOnce ? prev.excludeSemanticMissing : nextDefaultExclude;

  return {
    ...prev,
    ...(mode === 'load' ? { loading: false, error: null } : {}),
    loadedOnce: true,
    warnings: result.warnings,
    cards: mergeCardsPreservingState(result.cards, prev),
    stageViews: nextStageViews,
    activeStageViewId: nextActiveViewId,
    sharedFilterDefs: nextSharedFilterDefs,
    sharedFilters: nextSharedFilters,
    focusEntityKey: result.focusEntityKey ?? prev.focusEntityKey,
    excludeSemanticMissing: nextExclude,
    excludeSemanticMissingDefault: nextDefaultExclude,
    analysisIndexFingerprint: result.analysisIndexFingerprint ?? null,
    analysisIndexes: result.analysisIndexes ?? [],
    variableDictionary: mode === 'probe'
      ? (result.variableDictionary ?? prev.variableDictionary)
      : (result.variableDictionary ?? null),
    variableDictionaries: mode === 'probe'
      ? (result.variableDictionaries ?? prev.variableDictionaries)
      : (result.variableDictionaries ?? []),
  };
}

export function createSessionStageStore(
  transport: WorkspaceReportsTransport = httpWorkspaceReportsTransport,
  storeOptions: CreateSessionStageStoreOptions = {},
): SessionStageStoreApi {
  const cacheTtlMs = typeof storeOptions.cacheTtlMs === 'number'
    && Number.isFinite(storeOptions.cacheTtlMs)
    && storeOptions.cacheTtlMs >= 0
    ? storeOptions.cacheTtlMs
    : DEFAULT_REPORTS_CACHE_TTL_MS;
  const nowFn = storeOptions.now ?? (() => Date.now());

  const listCacheByWorkspace = new Map<string, WorkspaceListCacheEntry>();
  const querySnapshotsByWorkspace = new Map<string, Map<string, CachedReportSnapshot>>();
  const inFlightListByWorkspace = new Map<string, Promise<WorkspaceReportsListResult>>();
  const inFlightQueryByKey = new Map<string, Promise<WorkspaceReportQueryResult>>();
  const pendingRefreshBatches = new Map<string, PendingRefreshBatch>();
  const replayGenerationByWorkspace = new Map<string, number>();
  const dictQueryGenerationByWorkspace = new Map<string, number>();

  function ensureSnapshotMap(wsKey: string): Map<string, CachedReportSnapshot> {
    let map = querySnapshotsByWorkspace.get(wsKey);
    if (!map) {
      map = new Map();
      querySnapshotsByWorkspace.set(wsKey, map);
    }
    return map;
  }

  function readFreshListCache(wsKey: string, now: number): WorkspaceReportsListResult | null {
    const entry = listCacheByWorkspace.get(wsKey);
    if (!entry) return null;
    if (now - entry.fetchedAt > cacheTtlMs) return null;
    return { ...entry.result, cached: true };
  }

  async function fetchWorkspaceList(
    workspaceId: string | null,
    forceRefresh: boolean,
  ): Promise<WorkspaceReportsListResult> {
    const normalizedWsId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
    const wsKey = stageWorkspaceKey(normalizedWsId);
    const now = nowFn();

    if (!forceRefresh) {
      const cached = readFreshListCache(wsKey, now);
      if (cached) return cached;
    }

    const existingInFlight = inFlightListByWorkspace.get(wsKey);
    if (existingInFlight) {
      return existingInFlight;
    }

    const run = async (): Promise<WorkspaceReportsListResult> => {
      const result = await transport.fetchList(normalizedWsId);
      const workspaceMatches = !normalizedWsId || !result.workspaceId || result.workspaceId === normalizedWsId;
      if (result.ok && !workspaceMatches) {
        return {
          ...result,
          ok: false,
          error: `Workspace mismatch: expected ${normalizedWsId}, received ${result.workspaceId}`,
        };
      }
      if (!result.ok) {
        return result;
      }

      const fetchedAt = nowFn();
      const snapshots = ensureSnapshotMap(wsKey);
      const mergedCards: ReportStageCard[] = result.cards.map((card) => {
        const snapshot = snapshots.get(card.id);
        const merged = mergeListCardWithSnapshot(card, snapshot);
        if (!snapshot && hasRenderedPayload(card) && card.fingerprint) {
          snapshots.set(card.id, {
            card: merged,
            fingerprint: card.fingerprint,
            filtersKey: canonicalizeReportFilters(card.activeFilters ?? {}),
            fetchedAt,
            stale: card.stale,
          });
        }
        return merged;
      });

      const reconciledResult: WorkspaceReportsListResult = {
        ...result,
        cards: mergedCards,
        cached: false,
      };
      listCacheByWorkspace.set(wsKey, { result: reconciledResult, fetchedAt });
      return reconciledResult;
    };

    const promise = run().finally(() => {
      if (inFlightListByWorkspace.get(wsKey) === promise) {
        inFlightListByWorkspace.delete(wsKey);
      }
    });
    inFlightListByWorkspace.set(wsKey, promise);
    return promise;
  }

  async function fetchReportQueryCached(
    request: WorkspaceReportQueryRequest,
  ): Promise<WorkspaceReportQueryResult> {
    const normalizedWsId = typeof request.workspaceId === 'string' && request.workspaceId.trim()
      ? request.workspaceId.trim()
      : null;
    const wsKey = stageWorkspaceKey(normalizedWsId);
    const reportId = request.reportId.trim();
    const filtersKey = buildQueryCacheScopeKey(request);
    const snapshots = ensureSnapshotMap(wsKey);
    const existingSnapshot = snapshots.get(reportId);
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

    const dedupeKey = `${wsKey}::${reportId}::${filtersKey}`;
    if (!request.forceRefresh) {
      const existingInFlight = inFlightQueryByKey.get(dedupeKey);
      if (existingInFlight) return existingInFlight;
    }

    const run = async (): Promise<WorkspaceReportQueryResult> => {
      const result = await transport.fetchQuery({
        ...request,
        workspaceId: normalizedWsId,
        reportId,
      });
      if (result.ok && result.card) {
        const fetchedAt = nowFn();
        const cleanCard: ReportStageCard = {
          ...result.card,
          stale: false,
          ...(result.fingerprint ? { fingerprint: result.fingerprint } : {}),
          ...(result.analysisIndexFingerprint ? { analysisIndexFingerprint: result.analysisIndexFingerprint } : {}),
          ...(typeof result.excludeSemanticMissing === 'boolean'
            ? { excludeSemanticMissing: result.excludeSemanticMissing }
            : {}),
        };
        snapshots.set(reportId, {
          card: cleanCard,
          fingerprint: result.fingerprint ?? cleanCard.fingerprint ?? null,
          filtersKey,
          fetchedAt,
          stale: false,
          latestFingerprint: result.fingerprint ?? cleanCard.fingerprint ?? null,
        });
        const cachedList = listCacheByWorkspace.get(wsKey);
        if (cachedList) {
          cachedList.result = {
            ...cachedList.result,
            cards: upsertCardInList(cachedList.result.cards, cleanCard),
          };
        }
        return { ...result, card: cleanCard };
      }
      if (!result.ok && result.card) {
        const cachedList = listCacheByWorkspace.get(wsKey);
        if (cachedList) {
          cachedList.result = {
            ...cachedList.result,
            cards: upsertCardInList(cachedList.result.cards, result.card),
          };
        }
      }
      return result;
    };

    const promise = run().finally(() => {
      if (inFlightQueryByKey.get(dedupeKey) === promise) {
        inFlightQueryByKey.delete(dedupeKey);
      }
    });
    if (!request.forceRefresh) {
      inFlightQueryByKey.set(dedupeKey, promise);
    }
    return promise;
  }

  return create<SessionStageStoreState>((set, get) => ({
    byWorkspace: {},
    lockedTitleBySession: {},
    lastCanvasHandoff: null,

    getWorkspaceSlice(workspaceId) {
      return get().byWorkspace[stageWorkspaceKey(workspaceId)] ?? EMPTY_WORKSPACE_STAGE_SLICE;
    },

    async loadWorkspaceStage(workspaceId, options = {}) {
      const wsKey = stageWorkspaceKey(workspaceId);
      const forceRefresh = options.forceRefresh === true;

      if (!forceRefresh) {
        const cached = readFreshListCache(wsKey, nowFn());
        if (cached) {
          set((state) => updateSlice(state, workspaceId, (prev) => reconcileWorkspaceListHydration(prev, cached, 'load')));
          return;
        }
      }

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        loading: true,
        error: null,
      })));

      const result = await fetchWorkspaceList(workspaceId, forceRefresh);
      set((state) => updateSlice(state, workspaceId, (prev) => {
        if (!result.ok) {
          return {
            ...prev,
            loading: false,
            loadedOnce: true,
            error: result.error ?? '加载工作区报表失败',
            warnings: result.warnings,
          };
        }
        return reconcileWorkspaceListHydration(prev, result, 'load');
      }));
    },

    async probeWorkspaceStageIndex(workspaceId, options = {}) {
      const result = await fetchWorkspaceList(workspaceId, options.forceRefresh !== false);
      if (result.ok) {
        set((state) => updateSlice(state, workspaceId, (prev) => reconcileWorkspaceListHydration(prev, result, 'probe')));
      }
      return result;
    },

    async queryVariableDictionary(workspaceId, options = {}) {
      const wsKey = stageWorkspaceKey(workspaceId);
      const gen = (dictQueryGenerationByWorkspace.get(wsKey) ?? 0) + 1;
      dictQueryGenerationByWorkspace.set(wsKey, gen);

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        variableDictionaryLoading: true,
      })));

      const result = await transport.fetchList(workspaceId, {
        ...(options.dictQuery ? { dictQuery: options.dictQuery } : {}),
        ...(options.dictGroup ? { dictGroup: options.dictGroup } : {}),
        dictOffset: typeof options.dictOffset === 'number' && Number.isFinite(options.dictOffset)
          ? Math.max(0, Math.trunc(options.dictOffset))
          : 0,
        dictLimit: typeof options.dictLimit === 'number' && Number.isFinite(options.dictLimit)
          ? Math.max(1, Math.trunc(options.dictLimit))
          : 200,
      });

      if (dictQueryGenerationByWorkspace.get(wsKey) !== gen) {
        return null;
      }

      if (!result.ok || !result.variableDictionary) {
        set((state) => updateSlice(state, workspaceId, (prev) => ({
          ...prev,
          variableDictionaryLoading: false,
        })));
        return null;
      }

      const incoming = result.variableDictionary;
      let nextDict: VariableDictionarySlice = incoming;

      set((state) => updateSlice(state, workspaceId, (prev) => {
        if (
          options.append === true
          && prev.variableDictionary
          && prev.variableDictionary.id === incoming.id
        ) {
          const seen = new Set(prev.variableDictionary.variables.map((v) => v.name));
          const mergedVars = [...prev.variableDictionary.variables];
          for (const entry of incoming.variables) {
            if (seen.has(entry.name)) continue;
            seen.add(entry.name);
            mergedVars.push(entry);
          }
          const hasMore = incoming.hasMore && mergedVars.length < incoming.matchedVariables;
          nextDict = {
            ...incoming,
            offset: 0,
            returnedVariables: mergedVars.length,
            truncated: hasMore,
            hasMore,
            variables: mergedVars,
          };
        } else {
          nextDict = incoming;
        }

        return {
          ...prev,
          variableDictionary: nextDict,
          variableDictionaryLoading: false,
          ...(result.variableDictionaries.length > 0
            ? { variableDictionaries: result.variableDictionaries }
            : {}),
        };
      }));

      return nextDict;
    },

    async queryReportCard(workspaceId, reportId, options = {}) {
      const prevSlice = get().getWorkspaceSlice(workspaceId);
      const targetCard = prevSlice.cards.find((c) => c.id === reportId);
      const effectiveFilters = options.filters ?? prevSlice.filtersByReportId[reportId];

      const sub = targetCard?.subscribesTo;
      const hasLinkedContext = Boolean(
        sub
        || prevSlice.stageViews.length > 0
        || prevSlice.sharedFilterDefs.length > 0
        || prevSlice.variableDictionary !== null
        || prevSlice.analysisIndexFingerprint !== null,
      );

      let querySharedFilters: Record<string, ReportFilterValue | null> | undefined;
      if (sub?.sharedFilters && sub.sharedFilters.length > 0) {
        const picked: Record<string, ReportFilterValue | null> = {};
        for (const key of sub.sharedFilters) {
          if (Object.prototype.hasOwnProperty.call(prevSlice.sharedFilters, key)) {
            picked[key] = prevSlice.sharedFilters[key];
          }
        }
        if (Object.keys(picked).length > 0) {
          querySharedFilters = picked;
        }
      }

      let queryFocusedEntity: FocusedEntityRef | null | undefined;
      if (sub?.focusEntity === true) {
        const expectedKey = sub.focusEntityKey;
        if (prevSlice.focusedEntity && (!expectedKey || prevSlice.focusedEntity.key === expectedKey)) {
          queryFocusedEntity = prevSlice.focusedEntity;
        } else {
          queryFocusedEntity = null;
        }
      }

      const queryExcludeSemanticMissing = sub?.respectsSemanticMissing === false
        ? false
        : hasLinkedContext
          ? prevSlice.excludeSemanticMissing
          : undefined;

      const queryIndexFingerprint = targetCard?.analysisIndexFingerprint
        ?? prevSlice.analysisIndexFingerprint
        ?? undefined;

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        queryLoadingByReportId: { ...prev.queryLoadingByReportId, [reportId]: true },
        queryErrorByReportId: { ...prev.queryErrorByReportId, [reportId]: null },
      })));

      let result: WorkspaceReportQueryResult;
      try {
        result = await fetchReportQueryCached({
          workspaceId,
          reportId,
          ...(effectiveFilters !== undefined ? { filters: effectiveFilters } : {}),
          ...(querySharedFilters !== undefined ? { sharedFilters: querySharedFilters } : {}),
          ...(queryFocusedEntity !== undefined ? { focusedEntity: queryFocusedEntity } : {}),
          ...(queryExcludeSemanticMissing !== undefined ? { excludeSemanticMissing: queryExcludeSemanticMissing } : {}),
          ...(queryIndexFingerprint ? { analysisIndexFingerprint: queryIndexFingerprint } : {}),
          forceRefresh: options.forceRefresh === true,
        });
      } catch (err) {
        set((state) => updateSlice(state, workspaceId, (prev) => ({
          ...prev,
          queryLoadingByReportId: { ...prev.queryLoadingByReportId, [reportId]: false },
          queryErrorByReportId: {
            ...prev.queryErrorByReportId,
            [reportId]: err instanceof Error && err.message ? err.message : '报表查询失败',
          },
        })));
        throw err;
      }

      set((state) => updateSlice(state, workspaceId, (prev) => {
        const nextLoading = { ...prev.queryLoadingByReportId, [reportId]: false };
        const nextErrors = {
          ...prev.queryErrorByReportId,
          [reportId]: result.ok ? null : (result.error ?? '报表查询失败'),
        };

        if (!result.card) {
          return {
            ...prev,
            queryLoadingByReportId: nextLoading,
            queryErrorByReportId: nextErrors,
          };
        }

        const pinned = prev.pinnedReportIds.includes(reportId) || result.card.pinned;
        const updatedCard: ReportStageCard = {
          ...result.card,
          pinned,
          stale: result.ok ? false : result.card.stale,
        };
        const idx = prev.cards.findIndex((c) => c.id === updatedCard.id);
        const nextCards = idx >= 0
          ? prev.cards.map((c, i) => (i === idx ? updatedCard : c))
          : [...prev.cards, updatedCard];

        const nextFiltersByReportId = updatedCard.activeFilters
          ? {
              ...prev.filtersByReportId,
              [reportId]: updatedCard.activeFilters as Record<string, ReportFilterValue>,
            }
          : prev.filtersByReportId;

        return {
          ...prev,
          cards: nextCards,
          filtersByReportId: nextFiltersByReportId,
          agentUpdatedFilterReportIds: options.byAgent === true
            ? { ...prev.agentUpdatedFilterReportIds, [reportId]: true }
            : (options.byAgent === false
              ? { ...prev.agentUpdatedFilterReportIds, [reportId]: false }
              : prev.agentUpdatedFilterReportIds),
          queryLoadingByReportId: nextLoading,
          queryErrorByReportId: nextErrors,
        };
      }));
    },

    setCategory(workspaceId, category) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        category,
        activeStageViewId: null,
        focusedReportId: null,
        agentUpdatedStageView: false,
      })));
    },

    setActiveStageView(workspaceId, stageViewId, options = {}) {
      const byAgent = options.byAgent === true;
      set((state) => updateSlice(state, workspaceId, (prev) => {
        if (stageViewId === null) {
          return { ...prev, activeStageViewId: null, focusedReportId: null, agentUpdatedStageView: byAgent };
        }
        if ((BASE_STAGE_VIEWS as readonly string[]).includes(stageViewId) || stageViewId.startsWith('pack:')) {
          return {
            ...prev,
            category: stageViewId as StageCategory,
            activeStageViewId: null,
            focusedReportId: null,
            agentUpdatedStageView: byAgent,
          };
        }
        const matched = prev.stageViews.find((v) => v.id === stageViewId);
        const viewDefaults = matched ? defaultSharedFilterValues(matched.sharedFilters ?? []) : {};
        const mergedShared = { ...viewDefaults, ...prev.sharedFilters };
        return {
          ...prev,
          activeStageViewId: stageViewId,
          focusedReportId: null,
          sharedFilters: mergedShared,
          agentUpdatedStageView: byAgent,
        };
      }));
    },

    async refreshSubscribedVisibleCards(workspaceId, change, options = {}) {
      const wsKey = stageWorkspaceKey(workspaceId);
      const debounceMs = typeof options.debounceMs === 'number' && options.debounceMs > 0
        ? options.debounceMs
        : 0;

      const executeBatchRefresh = async (batch: PendingRefreshBatch): Promise<string[]> => {
        const slice = get().getWorkspaceSlice(workspaceId);
        const visible = resolveVisibleStageCards(slice);
        const targets = visible.filter((card) => cardMatchesRefreshBatch(card, batch));
        if (targets.length === 0) return [];
        await Promise.all(
          targets.map((card) => get().queryReportCard(workspaceId, card.id, {
            forceRefresh: false,
          })),
        );
        return targets.map((card) => card.id);
      };

      const existing = pendingRefreshBatches.get(wsKey);
      const batch = existing ?? createPendingRefreshBatch();
      mergeStageRefreshChange(batch, change);

      if (batch.timer !== null) {
        clearTimeout(batch.timer);
        batch.timer = null;
      }

      if (debounceMs === 0) {
        pendingRefreshBatches.delete(wsKey);
        const waiters = batch.waiters.splice(0);
        try {
          const ids = await executeBatchRefresh(batch);
          for (const w of waiters) w.resolve(ids);
          return ids;
        } catch (err) {
          for (const w of waiters) w.reject(err);
          throw err;
        }
      }

      pendingRefreshBatches.set(wsKey, batch);
      return new Promise<string[]>((resolve, reject) => {
        batch.waiters.push({ resolve, reject });
        batch.timer = setTimeout(() => {
          batch.timer = null;
          if (pendingRefreshBatches.get(wsKey) === batch) {
            pendingRefreshBatches.delete(wsKey);
          }
          const waiters = batch.waiters.splice(0);
          void executeBatchRefresh(batch).then(
            (ids) => {
              for (const w of waiters) w.resolve(ids);
            },
            (err) => {
              for (const w of waiters) w.reject(err);
            },
          );
        }, debounceMs);
      });
    },

    async setSharedFilters(workspaceId, patch, options = {}) {
      const prevSlice = get().getWorkspaceSlice(workspaceId);
      const nextFilters: Record<string, ReportFilterValue> = options.replace === true
        ? {}
        : { ...prevSlice.sharedFilters };
      const changedKeys = new Set<string>();

      if (options.replace === true) {
        for (const oldKey of Object.keys(prevSlice.sharedFilters)) {
          changedKeys.add(oldKey);
        }
      }

      for (const [key, rawVal] of Object.entries(patch)) {
        const cleaned = sanitizeSharedFilterPatchValue(rawVal);
        const prevVal = prevSlice.sharedFilters[key];
        if (cleaned === null) {
          if (Object.prototype.hasOwnProperty.call(nextFilters, key)) {
            delete nextFilters[key];
            changedKeys.add(key);
          }
        } else {
          nextFilters[key] = cleaned;
          if (!areFilterValuesEqual(prevVal, cleaned)) {
            changedKeys.add(key);
          }
        }
      }

      const nextExclude = typeof options.excludeSemanticMissing === 'boolean'
        ? options.excludeSemanticMissing
        : prevSlice.excludeSemanticMissing;
      const semanticMissingChanged = nextExclude !== prevSlice.excludeSemanticMissing;
      const byAgent = options.byAgent === true;

      set((state) => updateSlice(state, workspaceId, (prev) => {
        const nextAgentKeys: Record<string, boolean> = options.replace === true
          ? {}
          : { ...prev.agentUpdatedSharedFilterKeys };
        for (const key of Object.keys(patch)) {
          nextAgentKeys[key] = byAgent;
        }
        return {
          ...prev,
          sharedFilters: nextFilters,
          excludeSemanticMissing: nextExclude,
          agentUpdatedSharedFilterKeys: nextAgentKeys,
          ...(typeof options.excludeSemanticMissing === 'boolean'
            ? { agentUpdatedSemanticMissing: byAgent }
            : {}),
        };
      }));

      if (options.refresh !== false) {
        const keys = [...changedKeys];
        if (keys.length > 0 && semanticMissingChanged) {
          await get().refreshSubscribedVisibleCards(
            workspaceId,
            { kind: 'reset', keys, includeSemanticMissing: true, includeFocusEntity: false },
            { debounceMs: options.debounceMs ?? 0 },
          );
        } else if (keys.length > 0) {
          await get().refreshSubscribedVisibleCards(
            workspaceId,
            { kind: 'shared_filter', keys },
            { debounceMs: options.debounceMs ?? 0 },
          );
        } else if (semanticMissingChanged) {
          await get().refreshSubscribedVisibleCards(
            workspaceId,
            { kind: 'semantic_missing' },
            { debounceMs: options.debounceMs ?? 0 },
          );
        }
      }
    },

    async setExcludeSemanticMissing(workspaceId, exclude, options = {}) {
      const prevSlice = get().getWorkspaceSlice(workspaceId);
      const changed = prevSlice.excludeSemanticMissing !== exclude;
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        excludeSemanticMissing: exclude,
        agentUpdatedSemanticMissing: options.byAgent === true,
      })));
      if (changed && options.refresh !== false) {
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          { kind: 'semantic_missing' },
          { debounceMs: options.debounceMs ?? 0 },
        );
      }
    },

    async setFocusedEntity(workspaceId, entity, options = {}) {
      const prevSlice = get().getWorkspaceSlice(workspaceId);
      const normalized: FocusedEntityRef | null = entity && entity.key.trim() && String(entity.value).trim()
        ? {
            key: entity.key.trim(),
            value: String(entity.value).trim(),
            ...(entity.label?.trim() ? { label: entity.label.trim() } : {}),
          }
        : null;

      const same = prevSlice.focusedEntity?.key === normalized?.key
        && prevSlice.focusedEntity?.value === normalized?.value;

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        focusedEntity: normalized,
        agentUpdatedFocusedEntity: options.byAgent === true && normalized !== null,
        ...(normalized === null ? { selectedVariable: null } : {}),
      })));

      if (!same && options.refresh !== false) {
        const affectedKey = normalized?.key ?? prevSlice.focusedEntity?.key ?? null;
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          { kind: 'focus_entity', key: affectedKey },
          { debounceMs: options.debounceMs ?? 0 },
        );
      }
    },

    async setSelectedVariable(workspaceId, variable, options = {}) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        selectedVariable: variable,
      })));
      if (options.focusAsEntity !== false) {
        await get().setFocusedEntity(
          workspaceId,
          variable
            ? { key: 'variable', value: variable.name, label: `${variable.name} · ${variable.label}` }
            : null,
          { refresh: options.refresh, debounceMs: options.debounceMs },
        );
      }
    },

    async resetSharedFilters(workspaceId, options = {}) {
      const prevSlice = get().getWorkspaceSlice(workspaceId);
      const effectiveDefs = resolveEffectiveSharedFilterDefs(prevSlice);
      const nextFilters = defaultSharedFilterValues(effectiveDefs);
      const nextExclude = prevSlice.excludeSemanticMissingDefault;
      const affectedKeys = new Set<string>([
        ...Object.keys(prevSlice.sharedFilters),
        ...Object.keys(nextFilters),
      ]);
      const changedKeys = [...affectedKeys].filter(
        (k) => !areFilterValuesEqual(prevSlice.sharedFilters[k], nextFilters[k]),
      );
      const includeSemanticMissing = prevSlice.excludeSemanticMissing !== nextExclude;
      const includeFocusEntity = prevSlice.focusedEntity !== null;

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        sharedFilters: nextFilters,
        focusedEntity: null,
        selectedVariable: null,
        excludeSemanticMissing: nextExclude,
        agentUpdatedSharedFilterKeys: {},
        agentUpdatedSemanticMissing: false,
        agentUpdatedFocusedEntity: false,
      })));

      if (options.refresh !== false && (changedKeys.length > 0 || includeSemanticMissing || includeFocusEntity)) {
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          {
            kind: 'reset',
            keys: changedKeys,
            includeSemanticMissing,
            includeFocusEntity,
          },
          { debounceMs: options.debounceMs ?? 0 },
        );
      }
    },

    setStageContextEnabled(workspaceId, enabled) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        stageContextEnabled: enabled,
        ...(enabled ? { stageContextDismissedForTurn: false } : {}),
      })));
    },

    dismissStageContextForTurn(workspaceId) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        stageContextDismissedForTurn: true,
      })));
    },

    restoreStageContextForTurn(workspaceId) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        stageContextEnabled: true,
        stageContextDismissedForTurn: false,
      })));
    },

    resetStageContextTurnDismissal(workspaceId) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        stageContextDismissedForTurn: false,
      })));
    },

    setComposerPrefillDraft(workspaceId, draft) {
      const cleanText = draft && typeof draft.text === 'string' ? draft.text.trim() : '';
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        composerPrefillDraft: cleanText
          ? {
              id: nextStageId('prefill'),
              text: cleanText,
              ...(draft?.panelId ? { panelId: draft.panelId } : {}),
              createdAt: nowFn(),
            }
          : null,
      })));
    },

    consumeComposerPrefillDraft(workspaceId, id) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        if (!prev.composerPrefillDraft) return prev;
        if (id && prev.composerPrefillDraft.id !== id) return prev;
        return {
          ...prev,
          composerPrefillDraft: null,
        };
      }));
    },

    recordFallbackNotice(workspaceId, notice) {
      const now = nowFn();
      const baseEntry: StageFallbackNotice = {
        id: nextStageId('stage-notice'),
        message: notice.message,
        ...(notice.action ? { action: notice.action } : {}),
        ...(notice.panelId ? { panelId: notice.panelId } : {}),
        ...(notice.dedupeKey ? { dedupeKey: notice.dedupeKey } : {}),
        count: 1,
        at: now,
      };
      let resolvedEntry: StageFallbackNotice = baseEntry;
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const matchIdx = prev.fallbackNotices.findIndex((existing) =>
          (baseEntry.dedupeKey && existing.dedupeKey === baseEntry.dedupeKey)
          || (existing.message === baseEntry.message && (existing.action ?? '') === (baseEntry.action ?? '')),
        );
        if (matchIdx >= 0) {
          const existing = prev.fallbackNotices[matchIdx];
          const updated: StageFallbackNotice = {
            ...existing,
            ...baseEntry,
            id: existing.id,
            count: (existing.count ?? 1) + 1,
          };
          resolvedEntry = updated;
          const next = prev.fallbackNotices.filter((_, idx) => idx !== matchIdx);
          next.push(updated);
          return {
            ...prev,
            fallbackNotices: next.slice(-MAX_FALLBACK_NOTICES),
          };
        }
        return {
          ...prev,
          fallbackNotices: [...prev.fallbackNotices, baseEntry].slice(-MAX_FALLBACK_NOTICES),
        };
      }));
      return resolvedEntry;
    },

    handleIsolatedPanelReturn(workspaceId, card, rawMessage, options = {}): HandleIsolatedPanelReturnResult {
      const isEn = options.locale === 'en';
      const noticePanelId = options.transportRejection?.panelId?.trim() || options.panelId?.trim() || card.id;
      const rejectWithNotice = (type: string, error: string, customMessage?: string): HandleIsolatedPanelReturnResult => {
        const notice = get().recordFallbackNotice(workspaceId, {
          action: type,
          panelId: noticePanelId,
          dedupeKey: `${noticePanelId}::${type}::${error}`,
          message: customMessage ?? (
            isEn
              ? `Blocked unsafe isolated panel message (${type}): ${error}`
              : `已按 fail-closed 拦截隔离微面板非法回传（${type}）：${error}`
          ),
        });
        return {
          handled: false,
          rejected: true,
          type,
          error,
          notice,
        };
      };

      if (options.transportRejection) {
        return rejectWithNotice(options.transportRejection.type, options.transportRejection.error);
      }

      const slice = get().getWorkspaceSlice(workspaceId);
      const effectiveSharedFilterDefs = options.sharedFilterDefs ?? resolveEffectiveSharedFilterDefs(slice);
      const expectedPanelId = options.panelId?.trim() || card.id;

      // Always pass explicit `sharedFilterDefs` (including `[]`) so undeclared keys fail closed.
      const checked = validateIsolatedPanelReturnMessage(rawMessage, {
        expectedPanelId,
        sharedFilterDefs: effectiveSharedFilterDefs,
      });

      if (!checked.ok) {
        const rec = asRecord(rawMessage);
        const rawType = typeof rec?.type === 'string' && rec.type.trim() ? rec.type.trim() : 'unknown';
        return rejectWithNotice(rawType, checked.error);
      }

      const verified = checked.event;

      if (verified.type === 'phytory:stage-select') {
        const beforeSlice = get().getWorkspaceSlice(workspaceId);
        if (verified.sharedFilters !== undefined) {
          void get().setSharedFilters(workspaceId, verified.sharedFilters, {
            debounceMs: 0,
            refresh: false,
          });
        }
        if (verified.focusEntity !== undefined) {
          void get().setFocusedEntity(workspaceId, verified.focusEntity, {
            debounceMs: 0,
            refresh: false,
          });
        }

        if (options.refresh !== false) {
          const afterSlice = get().getWorkspaceSlice(workspaceId);
          const allFilterKeys = new Set([
            ...Object.keys(beforeSlice.sharedFilters),
            ...Object.keys(afterSlice.sharedFilters),
          ]);
          const changedKeys = [...allFilterKeys].filter(
            (key) => !areFilterValuesEqual(beforeSlice.sharedFilters[key], afterSlice.sharedFilters[key]),
          );
          const focusChanged = beforeSlice.focusedEntity?.key !== afterSlice.focusedEntity?.key
            || beforeSlice.focusedEntity?.value !== afterSlice.focusedEntity?.value;
          const focusKey = afterSlice.focusedEntity?.key ?? beforeSlice.focusedEntity?.key ?? null;

          if (changedKeys.length > 0 && focusChanged) {
            void get().refreshSubscribedVisibleCards(
              workspaceId,
              {
                kind: 'reset',
                keys: changedKeys,
                includeSemanticMissing: false,
                includeFocusEntity: true,
                focusEntityKey: focusKey,
              },
              { debounceMs: 0 },
            );
          } else if (changedKeys.length > 0) {
            void get().refreshSubscribedVisibleCards(
              workspaceId,
              { kind: 'shared_filter', keys: changedKeys },
              { debounceMs: 0 },
            );
          } else if (focusChanged) {
            void get().refreshSubscribedVisibleCards(
              workspaceId,
              { kind: 'focus_entity', key: focusKey },
              { debounceMs: 0 },
            );
          }
        }

        return { handled: true, event: verified };
      }

      if (verified.type === 'phytory:stage-cite') {
        get().citeReport(workspaceId, buildIsolatedPanelCitationChip(card, verified));
        if (verified.draftPrompt) {
          // Strictly draft-only prefill (NEVER auto-submits or triggers agent turns)
          get().setComposerPrefillDraft(workspaceId, {
            text: verified.draftPrompt,
            panelId: verified.panelId,
          });
        }
        return { handled: true, event: verified };
      }

      if (verified.type === 'phytory:stage-presentation') {
        if (verified.active) {
          get().setPresentationMode(workspaceId, true, {
            reportId: card.id,
            notice: verified.notice ?? null,
          });
        } else {
          get().setPresentationMode(workspaceId, false);
        }
        return { handled: true, event: verified };
      }

      if (verified.type === 'phytory:stage-export-image') {
        const exportResult = options.onExportImage
          ? options.onExportImage(verified)
          : exportIsolatedPanelPngDataUrl(verified.filename, verified.dataUrl);
        return { handled: true, event: verified, exportResult };
      }

      // phytory:stage-send-canvas
      const snapshotCard = buildCardFromIsolatedPanelSendCanvas(card, verified, get().getWorkspaceSlice(workspaceId));
      if (!snapshotCard) {
        const msg = isEn
          ? `Blocked invalid canvas snapshot from isolated panel "${verified.panelId}".`
          : `隔离微面板「${verified.panelId}」提交的画布快照未通过只读契约校验，已拦截。`;
        return rejectWithNotice(verified.type, 'Canvas snapshot failed read-only normalization', msg);
      }

      options.onSendReportToCanvas?.(snapshotCard);
      return { handled: true, event: verified, snapshotCard };
    },

    focusReport(workspaceId, reportId) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        if (reportId === null) {
          return { ...prev, focusedReportId: null };
        }
        const target = prev.cards.find((c) => c.id === reportId);
        const shouldResetCategory = target ? !cardMatchesStageCategory(target, prev.category) : false;
        return {
          ...prev,
          focusedReportId: reportId,
          ...(shouldResetCategory ? { category: 'overview' as const } : {}),
        };
      }));
    },

    setPresentationMode(workspaceId, active, options) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        if (!active) {
          if (!prev.presentationMode && prev.presentationNotice === null) return prev;
          return {
            ...prev,
            presentationMode: false,
            presentationNotice: null,
          };
        }
        const explicitId = typeof options?.reportId === 'string' && options.reportId.trim()
          ? options.reportId.trim()
          : null;
        const validFocusedId = prev.focusedReportId && prev.cards.some((c) => c.id === prev.focusedReportId)
          ? prev.focusedReportId
          : null;
        let nextFocusedId = explicitId ?? validFocusedId;
        if (!nextFocusedId) {
          const visible = resolveVisibleStageCards(prev);
          nextFocusedId = selectPrimaryPresentationCardId(visible);
        }
        if (!nextFocusedId) {
          return prev;
        }
        const target = nextFocusedId ? prev.cards.find((c) => c.id === nextFocusedId) : null;
        const shouldResetCategory = target ? !cardMatchesStageCategory(target, prev.category) : false;
        const hasNoticeOption = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'notice'));
        const nextNotice = hasNoticeOption
          ? sanitizePresentationNotice(options?.notice)
          : (prev.presentationMode ? prev.presentationNotice : null);
        return {
          ...prev,
          presentationMode: true,
          presentationNotice: nextNotice,
          focusedReportId: nextFocusedId,
          ...(shouldResetCategory ? { category: 'overview' as const } : {}),
        };
      }));
    },

    togglePresentationMode(workspaceId, options) {
      const current = get().getWorkspaceSlice(workspaceId);
      get().setPresentationMode(workspaceId, !current.presentationMode, options);
    },

    togglePinReport(workspaceId, reportId, pinned) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const currentlyPinned = prev.pinnedReportIds.includes(reportId);
        const nextPinned = pinned !== undefined ? pinned : !currentlyPinned;
        const nextIds = nextPinned
          ? [reportId, ...prev.pinnedReportIds.filter((id) => id !== reportId)]
          : prev.pinnedReportIds.filter((id) => id !== reportId);
        return {
          ...prev,
          pinnedReportIds: nextIds,
          cards: prev.cards.map((card) => (card.id === reportId ? { ...card, pinned: nextPinned } : card)),
        };
      }));
    },

    async setReportFilters(workspaceId, reportId, filters, options = {}) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        filtersByReportId: { ...prev.filtersByReportId, [reportId]: { ...filters } },
        agentUpdatedFilterReportIds: {
          ...prev.agentUpdatedFilterReportIds,
          [reportId]: options.byAgent === true,
        },
        cards: prev.cards.map((card) => (
          card.id === reportId ? { ...card, activeFilters: { ...filters } } : card
        )),
      })));
      if (options.refresh !== false) {
        await get().queryReportCard(workspaceId, reportId, {
          filters,
          forceRefresh: true,
          byAgent: options.byAgent ?? false,
        });
      }
    },

    toggleSelectedRow(workspaceId, reportId, rowIndex) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const current = prev.selectedRowsByReportId[reportId] ?? [];
        const exists = current.includes(rowIndex);
        const next = exists
          ? current.filter((idx) => idx !== rowIndex)
          : [...current, rowIndex].sort((a, b) => a - b);
        return {
          ...prev,
          selectedRowsByReportId: { ...prev.selectedRowsByReportId, [reportId]: next },
        };
      }));
    },

    clearSelectedRows(workspaceId, reportId) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        selectedRowsByReportId: { ...prev.selectedRowsByReportId, [reportId]: [] },
      })));
    },

    citeReport(workspaceId, chip) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const entry: CitedReportChip = { ...chip, citedAt: nowFn() };
        const filtered = prev.citedReports.filter((item) => item.reportId !== chip.reportId);
        return {
          ...prev,
          citedReports: [...filtered, entry].slice(-MAX_CITED_REPORTS),
        };
      }));
    },

    removeCitedReport(workspaceId, reportId) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        citedReports: prev.citedReports.filter((item) => item.reportId !== reportId),
      })));
    },

    clearCitedReports(workspaceId) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        citedReports: [],
      })));
    },

    dismissFallbackNotice(workspaceId, id) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        fallbackNotices: prev.fallbackNotices.filter((n) => n.id !== id),
      })));
    },

    async applyCanvasViewReplay(workspaceId, rawReplayContext, options): Promise<ApplyCanvasViewReplayResult> {
      const replayContext = normalizeCanvasReplayContext(rawReplayContext);
      const wsKey = stageWorkspaceKey(workspaceId);
      const replayGen = (replayGenerationByWorkspace.get(wsKey) ?? 0) + 1;
      replayGenerationByWorkspace.set(wsKey, replayGen);

      const initialSlice = get().getWorkspaceSlice(workspaceId);
      const hasMetadata = hasWorkspaceReplayMetadata(initialSlice);
      const shouldEnsureMetadata = !hasMetadata
        || options.probeLiveIndex === true
        || (options.probeLiveIndex !== false && options.refresh !== false);

      // Phase 1: Ensure fresh workspace metadata (unified cold-start + live-index verification)
      if (shouldEnsureMetadata) {
        try {
          await get().probeWorkspaceStageIndex(workspaceId, { forceRefresh: true });
        } catch {
          // Proceed with best-effort evaluation against current slice if probe throws
        }
        if (replayGenerationByWorkspace.get(wsKey) !== replayGen) {
          return evaluateCanvasViewReplay(
            get().getWorkspaceSlice(workspaceId),
            replayContext,
            options,
            nowFn(),
          ).result;
        }
      }

      // Phase 2: Evaluate replay context against current metadata and commit state atomically
      const currentSlice = get().getWorkspaceSlice(workspaceId);
      const evaluated = evaluateCanvasViewReplay(currentSlice, replayContext, options, nowFn());
      const hasRestoredCardFilters = Object.keys(evaluated.restoredCardFilters).length > 0;

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        activeStageViewId: evaluated.resolvedViewId,
        category: evaluated.resolvedCategory,
        sharedFilters: evaluated.restoredSharedFilters,
        excludeSemanticMissing: evaluated.nextExcludeSemanticMissing,
        focusedEntity: evaluated.nextFocusedEntity,
        selectedVariable: evaluated.nextSelectedVariable,
        focusedReportId: evaluated.restoredReportId,
        ...(evaluated.restoredReportId && hasRestoredCardFilters
          ? {
              filtersByReportId: {
                ...prev.filtersByReportId,
                [evaluated.restoredReportId]: evaluated.restoredCardFilters,
              },
              cards: prev.cards.map((card) => (
                card.id === evaluated.restoredReportId
                  ? { ...card, activeFilters: evaluated.restoredCardFilters }
                  : card
              )),
            }
          : {}),
        viewReplayBanner: evaluated.banner,
      })));

      // Phase 3: Refresh affected queryable cards when enabled
      if (options.refresh !== false) {
        const updatedSlice = get().getWorkspaceSlice(workspaceId);
        const queried = new Set<string>();
        const pendingQueries: Array<Promise<void>> = [];

        if (evaluated.restoredReportId && evaluated.targetCard && isQueryablePresetCard(evaluated.targetCard)) {
          queried.add(evaluated.restoredReportId);
          pendingQueries.push(
            get().queryReportCard(workspaceId, evaluated.restoredReportId, {
              ...(hasRestoredCardFilters ? { filters: evaluated.restoredCardFilters } : {}),
              forceRefresh: evaluated.indexChanged,
            }),
          );
        }

        const visible = resolveVisibleStageCards(updatedSlice);
        for (const card of visible) {
          if (queried.size >= 6) break;
          if (queried.has(card.id) || !isQueryablePresetCard(card) || card.status !== 'ready') continue;
          if (evaluated.indexChanged || card.subscribesTo) {
            queried.add(card.id);
            pendingQueries.push(
              get().queryReportCard(workspaceId, card.id, {
                forceRefresh: evaluated.indexChanged,
              }),
            );
          }
        }

        if (pendingQueries.length > 0) {
          await Promise.allSettled(pendingQueries);
        }
      }

      return evaluated.result;
    },

    dismissViewReplayBanner(workspaceId) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        viewReplayBanner: null,
      })));
    },

    seedCards(workspaceId, cards) {
      const normalized = cards
        .map((card) => normalizeReportStageCard(card))
        .filter((card): card is ReportStageCard => card !== null);
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        cards: mergeCardsPreservingState(normalized, prev),
      })));
    },

    seedStageState(workspaceId, patch) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        ...patch,
      })));
    },

    applyStageAction(workspaceId, rawAction, options = {}): ApplyStageActionResult {
      const now = nowFn();
      const slice = get().getWorkspaceSlice(workspaceId);
      const evaluated = evaluateStageAction(slice, rawAction, options, now);

      const runFollowUp = (followUp: StageActionFollowUp) => {
        if (followUp.kind === 'query_report_card') {
          void get().queryReportCard(workspaceId, followUp.reportId, {
            filters: followUp.filters,
            forceRefresh: true,
            byAgent: true,
          });
        } else if (followUp.kind === 'set_shared_filters') {
          void get().setSharedFilters(workspaceId, followUp.filters, {
            replace: followUp.replace,
            byAgent: true,
            ...(followUp.excludeSemanticMissing !== undefined
              ? { excludeSemanticMissing: followUp.excludeSemanticMissing }
              : {}),
            refresh: followUp.refresh,
            debounceMs: 0,
          });
        } else if (followUp.kind === 'switch_stage_view') {
          get().setActiveStageView(workspaceId, followUp.stageViewId, { byAgent: true });
        } else if (followUp.kind === 'focus_entity') {
          void get().setFocusedEntity(workspaceId, followUp.entity, {
            byAgent: true,
            refresh: followUp.refresh,
            debounceMs: 0,
          });
        }
      };

      if (evaluated.runFollowUpBeforeSlice && evaluated.followUp) {
        runFollowUp(evaluated.followUp);
      }
      if (evaluated.applySlice) {
        set((state) => updateSlice(state, workspaceId, evaluated.applySlice!));
      }
      if (!evaluated.runFollowUpBeforeSlice && evaluated.followUp) {
        runFollowUp(evaluated.followUp);
      }

      return evaluated.result;
    },

    ingestSessionLogEvents(workspaceId, eventsOrLogText, options = {}) {
      const events = extractStageEventsFromSessionLog(eventsOrLogText, {
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      });
      for (const evt of events) {
        get().applyStageAction(workspaceId, evt.rawAction, {
          registeredPackActions: options.registeredPackActions,
          sessionId: evt.sessionId ?? undefined,
          turnIndex: evt.turnIndex,
          seq: evt.seq,
          eventId: evt.id,
          autoRefresh: options.autoRefresh ?? false,
        });
      }
      return events;
    },

    recordCanvasHandoff(handoff) {
      set({
        lastCanvasHandoff: {
          ...handoff,
          at: nowFn(),
        },
      });
    },

    clearCanvasHandoff() {
      set({ lastCanvasHandoff: null });
    },

    setSessionTitleLocked(sessionKey, locked) {
      const key = typeof sessionKey === 'string' && sessionKey.trim() ? sessionKey.trim() : '__new__';
      set((state) => {
        if (Boolean(state.lockedTitleBySession[key]) === locked) return state;
        const next = { ...state.lockedTitleBySession };
        if (locked) next[key] = true;
        else delete next[key];
        return { lockedTitleBySession: next };
      });
    },

    toggleSessionTitleLocked(sessionKey) {
      const key = typeof sessionKey === 'string' && sessionKey.trim() ? sessionKey.trim() : '__new__';
      set((state) => {
        const nextLocked = !state.lockedTitleBySession[key];
        const next = { ...state.lockedTitleBySession };
        if (nextLocked) next[key] = true;
        else delete next[key];
        return { lockedTitleBySession: next };
      });
    },

    reset() {
      for (const batch of pendingRefreshBatches.values()) {
        if (batch.timer !== null) {
          clearTimeout(batch.timer);
          batch.timer = null;
        }
        for (const w of batch.waiters.splice(0)) {
          w.resolve([]);
        }
      }
      pendingRefreshBatches.clear();
      listCacheByWorkspace.clear();
      querySnapshotsByWorkspace.clear();
      inFlightListByWorkspace.clear();
      inFlightQueryByKey.clear();
      replayGenerationByWorkspace.clear();
      dictQueryGenerationByWorkspace.clear();
      set({ byWorkspace: {}, lockedTitleBySession: {}, lastCanvasHandoff: null });
    },
  }));
}

export const useSessionStageStore: SessionStageStoreApi = createSessionStageStore(httpWorkspaceReportsTransport);
