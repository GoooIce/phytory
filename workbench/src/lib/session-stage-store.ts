/**
 * Deterministic Zustand state store & read-only Stage Action reducer/dispatcher
 * for Session Mode's Workspace Report Stage (ADR-0016 / ADR-0020).
 *
 * Guarantees:
 * - Strictly fail-closed validation via `validateStageAction`, `parseSandboxReturnMessage`,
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
  extractArtifactTouchesFromPaths,
  extractGenerativeArtifactRefFromCard,
  isSessionArtifactScopeId,
  normalizeArtifactEntryPath,
  resolveArtifactScopeId,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  BASE_STAGE_VIEWS,
  buildComposedReportArtifactCard,
  buildReportStageCardFromArtifact,
  canonicalizeReportFilters,
  normalizeReportStageCard,
  validateViewSlug,
  type FocusedEntityRef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  DEFAULT_REPORTS_CACHE_TTL_MS,
  httpWorkspaceReportsTransport,
  type GenerativeArtifactInspection,
  type VariableDictionarySlice,
  type WorkspaceReportQueryRequest,
  type WorkspaceReportQueryResult,
  type WorkspaceReportsListResult,
  type WorkspaceReportsTransport,
} from './workspace-reports-client.ts';
import { defaultPresentationModeStore } from './presentation-mode-store.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_CITED_REPORTS,
  MAX_FALLBACK_NOTICES,
  computeStageViewContentFingerprint,
  createEmptyWorkspaceStageSlice,
  nextStageId,
  stageWorkspaceKey,
  type ApplyCanvasViewReplayResult,
  type ApplyStageActionResult,
  type CitedReportChip,
  type SaveStageArtifactOverride,
  type SaveStageViewResult,
  type SessionStageStoreState,
  type StageCategory,
  type StageFallbackNotice,
  type StageRefreshChange,
  type StageViewHistoryEntry,
  type StageViewVersionMeta,
  type UpsertGenerativeArtifactStageCardInput,
  type UpsertGenerativeStageViewInput,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import {
  applyViewRevisionToSlice,
  areFilterValuesEqual,
  cardMatchesRefreshBatch,
  cardMatchesStageCategory,
  createPendingRefreshBatch,
  defaultSharedFilterValues,
  hasRenderedPayload,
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
  extractTurnEndGenerativeProjections,
  type StageActionFollowUp,
} from './session-stage/stage-actions.ts';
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
  IsolatedPanelInitPayload,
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
  UpsertGenerativeStageViewInput,
  VariableDictionaryQueryOptions,
  ViewReplayStatus,
  WorkspaceStageSlice,
  SaveStageArtifactOverride,
  SaveStageViewResult,
  StageViewHistoryEntry,
  StageViewVersionMeta,
  UpsertGenerativeArtifactStageCardInput,
} from './session-stage/types.ts';

export {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  MAX_STAGE_VIEW_REVISIONS,
  computeStageViewContentFingerprint,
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
} from './session-stage/stage-filtering.ts';

export {
  extractArtifactTouchPathsFromSessionEvents,
  extractStageEventsFromSessionLog,
  extractTurnEndGenerativeProjections,
  normalizeChartToComposedReportAction,
} from './session-stage/stage-actions.ts';

export {
  buildCitedReportsContextPrefix,
  buildReportCitationChip,
  buildStageContextChipPayload,
  buildStageContextPrefix,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
  extractGenerativeViewsFromMarkdown,
  hasActiveStageContextMetadata,
  parseStageContextBlock,
  splitUserCitedPrefix,
  summarizeActiveStageViewsForRouting,
} from './session-stage/stage-context.ts';

export interface CreateSessionStageStoreOptions {
  cacheTtlMs?: number;
  now?: () => number;
  onReset?: () => void;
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

function artifactChannelKey(scopeId: string, artifactId: string): string {
  return `${scopeId}::${artifactId}`;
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

  const mergedCards = mergeCardsPreservingState(result.cards, prev);
  const nextHistoryByViewId: Record<string, StageViewHistoryEntry> = {
    ...prev.viewHistoryByViewId,
  };
  for (const incomingCard of result.cards) {
    if (!incomingCard.viewId) continue;
    const fp = incomingCard.fingerprint ?? computeStageViewContentFingerprint(incomingCard);
    const cardWithFp: ReportStageCard = { ...incomingCard, fingerprint: fp };
    const existingEntry = nextHistoryByViewId[incomingCard.viewId];
    if (!existingEntry) {
      nextHistoryByViewId[incomingCard.viewId] = {
        viewId: incomingCard.viewId,
        snapshots: [cardWithFp],
        currentIndex: 0,
        savedFingerprint: incomingCard.source === 'workspace_view' ? fp : null,
        saving: false,
        saveError: null,
      };
    } else if (incomingCard.source === 'workspace_view' && !existingEntry.savedFingerprint) {
      nextHistoryByViewId[incomingCard.viewId] = {
        ...existingEntry,
        savedFingerprint: fp,
      };
    }
  }

  return {
    ...prev,
    ...(mode === 'load' ? { loading: false, error: null } : {}),
    loadedOnce: true,
    warnings: result.warnings,
    cards: mergedCards.map((c) => (
      c.viewId && !c.fingerprint
        ? { ...c, fingerprint: computeStageViewContentFingerprint(c) }
        : c
    )),
    viewHistoryByViewId: nextHistoryByViewId,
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

function mergeDeferredRefreshChange(
  prev: StageRefreshChange | null,
  incoming: StageRefreshChange,
): StageRefreshChange {
  if (!prev) return incoming;
  const keys = new Set<string>();
  let includeSemanticMissing = false;
  let includeFocusEntity = false;
  let focusEntityKey: string | null | undefined;
  for (const item of [prev, incoming]) {
    if (item.kind === 'shared_filter') {
      for (const k of item.keys) keys.add(k);
    } else if (item.kind === 'semantic_missing') {
      includeSemanticMissing = true;
    } else if (item.kind === 'focus_entity') {
      includeFocusEntity = true;
      if (item.key !== undefined) focusEntityKey = item.key;
    } else if (item.kind === 'reset') {
      for (const k of item.keys) keys.add(k);
      if (item.includeSemanticMissing) includeSemanticMissing = true;
      if (item.includeFocusEntity) {
        includeFocusEntity = true;
        if (item.focusEntityKey !== undefined) focusEntityKey = item.focusEntityKey;
      }
    }
  }
  return {
    kind: 'reset',
    keys: [...keys],
    includeSemanticMissing,
    includeFocusEntity,
    ...(focusEntityKey !== undefined ? { focusEntityKey } : {}),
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
    artifactRevisionsByKey: {},
    artifactInspectionsByKey: {},
    artifactRevisionSeq: 1000,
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
        if ((BASE_STAGE_VIEWS as readonly string[]).includes(stageViewId)) {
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
          const prevBefore = get().getWorkspaceSlice(workspaceId);
          void get().setSharedFilters(workspaceId, followUp.filters, {
            replace: followUp.replace,
            byAgent: true,
            ...(followUp.excludeSemanticMissing !== undefined
              ? { excludeSemanticMissing: followUp.excludeSemanticMissing }
              : {}),
            refresh: followUp.refresh,
            debounceMs: 0,
          });
          if (followUp.deferRefresh) {
            const changedKeys = new Set<string>();
            if (followUp.replace) {
              for (const k of Object.keys(prevBefore.sharedFilters)) changedKeys.add(k);
            }
            for (const [k, rawVal] of Object.entries(followUp.filters)) {
              const cleaned = sanitizeSharedFilterPatchValue(rawVal);
              if (cleaned === null) {
                if (Object.prototype.hasOwnProperty.call(prevBefore.sharedFilters, k)) changedKeys.add(k);
              } else if (!areFilterValuesEqual(prevBefore.sharedFilters[k], cleaned)) {
                changedKeys.add(k);
              }
            }
            const nextExclude = typeof followUp.excludeSemanticMissing === 'boolean'
              ? followUp.excludeSemanticMissing
              : prevBefore.excludeSemanticMissing;
            const semanticMissingChanged = nextExclude !== prevBefore.excludeSemanticMissing;
            const keys = [...changedKeys];
            if (keys.length > 0 && semanticMissingChanged) {
              get().markStagePendingRefresh(workspaceId, {
                change: { kind: 'reset', keys, includeSemanticMissing: true, includeFocusEntity: false },
              });
            } else if (keys.length > 0) {
              get().markStagePendingRefresh(workspaceId, {
                change: { kind: 'shared_filter', keys },
              });
            } else if (semanticMissingChanged) {
              get().markStagePendingRefresh(workspaceId, {
                change: { kind: 'semantic_missing' },
              });
            }
          }
        } else if (followUp.kind === 'switch_stage_view') {
          get().setActiveStageView(workspaceId, followUp.stageViewId, { byAgent: true });
        } else if (followUp.kind === 'focus_entity') {
          const prevBefore = get().getWorkspaceSlice(workspaceId);
          void get().setFocusedEntity(workspaceId, followUp.entity, {
            byAgent: true,
            refresh: followUp.refresh,
            debounceMs: 0,
          });
          if (followUp.deferRefresh) {
            const nextKey = followUp.entity?.key?.trim() || null;
            const nextVal = followUp.entity ? String(followUp.entity.value).trim() : null;
            const same = prevBefore.focusedEntity?.key === nextKey && prevBefore.focusedEntity?.value === nextVal;
            if (!same) {
              get().markStagePendingRefresh(workspaceId, {
                change: { kind: 'focus_entity', key: nextKey ?? prevBefore.focusedEntity?.key ?? null },
              });
            }
          }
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

    upsertGenerativeStageView(workspaceId, input: UpsertGenerativeStageViewInput) {
      const slice = get().getWorkspaceSlice(workspaceId);
      if (input.eventId && slice.appliedEventIds[input.eventId]) {
        return {
          applied: true,
          duplicate: true,
          ...(input.viewId ? { viewId: input.viewId, reportId: input.viewId } : {}),
        };
      }
      const trimmedViewId = typeof input.viewId === 'string' ? input.viewId.trim() : '';
      if (trimmedViewId) {
        const slugCheck = validateViewSlug(trimmedViewId);
        if (!slugCheck.ok) {
          return { applied: false, error: slugCheck.error };
        }
      }
      const card = buildComposedReportArtifactCard(
        {
          ...(trimmedViewId ? { id: trimmedViewId, viewId: trimmedViewId } : (input.id ? { id: input.id } : {})),
          title: input.title,
          ...(input.subtitle ? { subtitle: input.subtitle } : {}),
          ...(input.span ? { span: input.span } : {}),
          ...(input.badge ? { badge: input.badge } : {}),
          blocks: [
            {
              id: 'gen-1',
              kind: 'generative_layout',
              title: input.title,
              payload: { code: input.code },
            },
          ],
        },
        {
          sessionId: input.sessionId ?? undefined,
          pinned: input.pin === true,
          updatedAt: nowFn(),
        },
      );
      if (!card) {
        return { applied: false, error: 'Invalid generative view payload' };
      }
      set((state) => updateSlice(state, workspaceId, (prev) =>
        applyViewRevisionToSlice(prev, card, {
          focusOnNew: input.focus !== false,
          forceFocus: input.focus === true,
          pin: input.pin === true,
          eventId: input.eventId,
        }),
      ));
      return {
        applied: true,
        reportId: card.id,
        ...(card.viewId ? { viewId: card.viewId } : {}),
      };
    },

    upsertGenerativeArtifactCard(workspaceId, input: UpsertGenerativeArtifactStageCardInput) {
      const resolvedScope = typeof input.scopeId === 'string' && input.scopeId.trim()
        ? resolveArtifactScopeId({ workspaceId: input.scopeId.trim(), sessionId: input.sessionId ?? null })
        : resolveArtifactScopeId({ workspaceId, sessionId: input.sessionId ?? null });
      const knownRev = get().getArtifactRevision(resolvedScope, input.artifactId);
      const effectiveRevision = (
        typeof input.revision === 'number'
        && Number.isInteger(input.revision)
        && input.revision >= 1
      )
        ? input.revision
        : (knownRev ?? 1);

      const card = buildReportStageCardFromArtifact({
        scopeId: resolvedScope,
        workspaceId,
        sessionId: input.sessionId ?? null,
        artifactId: input.artifactId,
        viewId: input.viewId,
        title: input.title,
        subtitle: input.subtitle,
        description: input.description,
        badge: input.badge,
        entry: input.entry,
        revision: effectiveRevision,
        pinned: input.pin === true,
      });
      if (!card) {
        return {
          applied: false,
          card: null,
          fallbackNotice: 'Invalid generative artifact descriptor',
        };
      }
      const key = artifactChannelKey(resolvedScope, extractGenerativeArtifactRefFromCard(card)?.artifactId ?? input.artifactId);
      set((state) => ({
        ...updateSlice(state, workspaceId, (prev) =>
          applyViewRevisionToSlice(prev, card, {
            focusOnNew: input.focus === true,
            forceFocus: input.focus === true,
            pin: input.pin === true,
            eventId: input.eventId,
          }),
        ),
        artifactRevisionsByKey: {
          ...state.artifactRevisionsByKey,
          [key]: effectiveRevision,
        },
      }));
      return {
        applied: true,
        reportId: card.id,
        ...(card.viewId ? { viewId: card.viewId } : {}),
        card,
      };
    },

    getArtifactRevision(scopeId, artifactId) {
      return get().artifactRevisionsByKey[artifactChannelKey(scopeId, artifactId)];
    },

    getArtifactInspection(scopeId, artifactId) {
      return get().artifactInspectionsByKey[artifactChannelKey(scopeId, artifactId)] ?? null;
    },

    bumpArtifactRevision(scopeId, artifactId, revision) {
      const key = artifactChannelKey(scopeId, artifactId);
      let resolvedRev = 1;
      set((state) => {
        const nextSeq = typeof revision === 'number' && Number.isFinite(revision) && revision > 0
          ? state.artifactRevisionSeq
          : state.artifactRevisionSeq + 1;
        resolvedRev = typeof revision === 'number' && Number.isFinite(revision) && revision > 0
          ? Math.trunc(revision)
          : nextSeq;
        return {
          artifactRevisionSeq: nextSeq,
          artifactRevisionsByKey: {
            ...state.artifactRevisionsByKey,
            [key]: resolvedRev,
          },
        };
      });
      return resolvedRev;
    },

    syncArtifactTouchPaths(workspaceId, paths, options = {}) {
      const cleanPaths = paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
      const touches = extractArtifactTouchesFromPaths(cleanPaths);
      if (touches.length === 0) return [];

      const scopeId = resolveArtifactScopeId({
        workspaceId,
        sessionId: options.sessionId ?? null,
      });
      const syncedIds: string[] = [];
      for (const touch of touches) {
        const effectiveScopeId = touch.scopeId ?? scopeId;
        const effectiveSessionId = touch.sessionId ?? options.sessionId ?? null;
        const effectiveWorkspaceId = touch.scopeId ? null : workspaceId;
        const eventId = options.eventIdPrefix
          ? `${options.eventIdPrefix}:${touch.artifactId}`
          : undefined;
        const slice = get().getWorkspaceSlice(effectiveWorkspaceId);
        if (eventId && slice.appliedEventIds[eventId]) {
          continue;
        }
        const bumpedRev = get().bumpArtifactRevision(effectiveScopeId, touch.artifactId);
        const existingRef = slice.cards
          .map((c) => ({ card: c, ref: extractGenerativeArtifactRefFromCard(c) }))
          .find((entry) => entry.ref?.artifactId === touch.artifactId);

        get().upsertGenerativeArtifactCard(effectiveWorkspaceId, {
          scopeId: effectiveScopeId,
          sessionId: effectiveSessionId,
          artifactId: touch.artifactId,
          viewId: existingRef?.ref?.viewId ?? `artifact-${touch.artifactId}`,
          title: existingRef?.ref?.title ?? touch.artifactId,
          subtitle: existingRef?.ref?.subtitle,
          description: existingRef?.ref?.description,
          entry: existingRef?.ref?.entry ?? 'index.html',
          revision: bumpedRev,
          pin: existingRef?.card.pinned === true,
          focus: false,
          ...(eventId ? { eventId } : {}),
        });
        syncedIds.push(touch.artifactId);
      }
      return syncedIds;
    },

    async listGenerativeArtifacts(request) {
      if (!transport.listArtifacts) {
        return { ok: false, status: 0, error: '当前传输层未启用生成式微应用列表端点。' };
      }
      const res = await transport.listArtifacts(request);
      if (res.ok && res.artifacts.length > 0) {
        set((state) => {
          const nextRevs = { ...state.artifactRevisionsByKey };
          const nextInspections = { ...state.artifactInspectionsByKey };
          for (const art of res.artifacts) {
            const key = artifactChannelKey(art.scopeId, art.artifactId);
            nextRevs[key] = art.revision;
            nextInspections[key] = art;
          }
          return {
            artifactRevisionsByKey: nextRevs,
            artifactInspectionsByKey: nextInspections,
          };
        });
      }
      return res;
    },

    async inspectGenerativeArtifact(request) {
      if (!transport.inspectArtifact) {
        return { ok: false, status: 0, error: '当前传输层未启用生成式微应用检视端点。' };
      }
      const res = await transport.inspectArtifact(request);
      if (res.ok) {
        const art = res.artifact;
        const key = artifactChannelKey(art.scopeId, art.artifactId);
        const targetWs = art.isSessionSandbox ? (request.workspaceId ?? null) : art.scopeId;
        set((state) => {
          const sliceKey = stageWorkspaceKey(targetWs);
          const prevSlice = state.byWorkspace[sliceKey];
          const existingCard = prevSlice?.cards.find((c) => {
            const ref = extractGenerativeArtifactRefFromCard(c);
            return ref?.artifactId === art.artifactId && ref.scopeId === art.scopeId;
          });
          let byWorkspacePatch: Pick<SessionStageStoreState, 'byWorkspace'> | null = null;
          if (existingCard) {
            const existingRef = extractGenerativeArtifactRefFromCard(existingCard);
            if (existingRef?.revision !== art.revision) {
              const refreshedCard = buildReportStageCardFromArtifact({
                scopeId: art.scopeId,
                artifactId: art.artifactId,
                viewId: existingCard.viewId ?? art.viewId,
                id: existingCard.id,
                title: art.title || existingCard.title,
                subtitle: art.subtitle ?? existingCard.subtitle,
                description: art.description ?? existingCard.description,
                badge: art.badge ?? existingCard.badge,
                source: existingCard.source,
                span: existingCard.span,
                stageViewId: existingCard.stageViewId,
                entry: art.entry,
                revision: art.revision,
                pinned: existingCard.pinned,
                provenance: existingCard.provenance,
              });
              if (refreshedCard) {
                byWorkspacePatch = updateSlice(state, targetWs, (prev) =>
                  applyViewRevisionToSlice(prev, refreshedCard, {
                    focusOnNew: false,
                    forceFocus: false,
                    pin: existingCard.pinned,
                  }),
                );
              }
            }
          }
          return {
            ...(byWorkspacePatch ?? {}),
            artifactRevisionsByKey: {
              ...state.artifactRevisionsByKey,
              [key]: art.revision,
            },
            artifactInspectionsByKey: {
              ...state.artifactInspectionsByKey,
              [key]: art,
            },
          };
        });
      }
      return res;
    },

    async rollbackGenerativeArtifact(request) {
      if (!transport.rollbackArtifact) {
        return { ok: false, status: 0, error: '当前传输层未启用生成式微应用版本回退端点。' };
      }
      const res = await transport.rollbackArtifact(request);
      if (res.ok) {
        const art = res.artifact;
        const key = artifactChannelKey(art.scopeId, art.artifactId);
        const targetWs = art.isSessionSandbox ? (request.workspaceId ?? null) : art.scopeId;
        if (!art.isSessionSandbox) {
          listCacheByWorkspace.delete(stageWorkspaceKey(art.scopeId));
        }
        set((state) => {
          const sliceKey = stageWorkspaceKey(targetWs);
          const prevSlice = state.byWorkspace[sliceKey];
          const existingCard = prevSlice?.cards.find((c) => {
            const ref = extractGenerativeArtifactRefFromCard(c);
            return ref?.artifactId === art.artifactId && ref.scopeId === art.scopeId;
          });
          let byWorkspacePatch: Pick<SessionStageStoreState, 'byWorkspace'> | null = null;
          if (existingCard) {
            const refreshedCard = buildReportStageCardFromArtifact({
              scopeId: art.scopeId,
              artifactId: art.artifactId,
              viewId: existingCard.viewId ?? art.viewId,
              id: existingCard.id,
              title: art.title || existingCard.title,
              subtitle: art.subtitle ?? existingCard.subtitle,
              description: art.description ?? existingCard.description,
              badge: art.badge ?? existingCard.badge,
              source: existingCard.source,
              span: existingCard.span,
              stageViewId: existingCard.stageViewId,
              entry: art.entry,
              revision: art.revision,
              pinned: existingCard.pinned,
              provenance: existingCard.provenance,
            });
            if (refreshedCard) {
              byWorkspacePatch = updateSlice(state, targetWs, (prev) =>
                applyViewRevisionToSlice(prev, refreshedCard, {
                  focusOnNew: false,
                  forceFocus: false,
                  pin: existingCard.pinned,
                }),
              );
            }
          }
          return {
            ...(byWorkspacePatch ?? {}),
            artifactRevisionsByKey: {
              ...state.artifactRevisionsByKey,
              [key]: art.revision,
            },
            artifactInspectionsByKey: {
              ...state.artifactInspectionsByKey,
              [key]: art,
            },
          };
        });
      }
      return res;
    },

    undoStageViewRevision(workspaceId, viewId) {
      const cleanId = typeof viewId === 'string' ? viewId.trim() : '';
      if (!cleanId) return false;
      const slice = get().getWorkspaceSlice(workspaceId);
      const entry = slice.viewHistoryByViewId[cleanId];
      if (!entry || entry.currentIndex <= 0) return false;
      const nextIndex = entry.currentIndex - 1;
      const targetSnap = entry.snapshots[nextIndex];
      if (!targetSnap) return false;

      set((state) => updateSlice(state, workspaceId, (prev) => {
        const curEntry = prev.viewHistoryByViewId[cleanId];
        if (!curEntry || curEntry.currentIndex <= 0) return prev;
        const snap = curEntry.snapshots[nextIndex];
        if (!snap) return prev;
        const idx = prev.cards.findIndex((c) => c.viewId === cleanId || c.id === snap.id);
        const existing = idx >= 0 ? prev.cards[idx] : undefined;
        const pinned = prev.pinnedReportIds.includes(snap.id) || existing?.pinned === true;
        const restored: ReportStageCard = {
          ...snap,
          ...(existing?.source === 'workspace_view' ? { source: 'workspace_view' } : {}),
          pinned,
        };
        const nextCards = [...prev.cards];
        if (idx >= 0) {
          nextCards[idx] = restored;
        } else {
          nextCards.unshift(restored);
        }
        return {
          ...prev,
          cards: nextCards,
          viewHistoryByViewId: {
            ...prev.viewHistoryByViewId,
            [cleanId]: {
              ...curEntry,
              currentIndex: nextIndex,
              saveError: null,
            },
          },
        };
      }));
      return true;
    },

    redoStageViewRevision(workspaceId, viewId) {
      const cleanId = typeof viewId === 'string' ? viewId.trim() : '';
      if (!cleanId) return false;
      const slice = get().getWorkspaceSlice(workspaceId);
      const entry = slice.viewHistoryByViewId[cleanId];
      if (!entry || entry.currentIndex >= entry.snapshots.length - 1) return false;
      const nextIndex = entry.currentIndex + 1;
      const targetSnap = entry.snapshots[nextIndex];
      if (!targetSnap) return false;

      set((state) => updateSlice(state, workspaceId, (prev) => {
        const curEntry = prev.viewHistoryByViewId[cleanId];
        if (!curEntry || curEntry.currentIndex >= curEntry.snapshots.length - 1) return prev;
        const snap = curEntry.snapshots[nextIndex];
        if (!snap) return prev;
        const idx = prev.cards.findIndex((c) => c.viewId === cleanId || c.id === snap.id);
        const existing = idx >= 0 ? prev.cards[idx] : undefined;
        const pinned = prev.pinnedReportIds.includes(snap.id) || existing?.pinned === true;
        const restored: ReportStageCard = {
          ...snap,
          ...(existing?.source === 'workspace_view' ? { source: 'workspace_view' } : {}),
          pinned,
        };
        const nextCards = [...prev.cards];
        if (idx >= 0) {
          nextCards[idx] = restored;
        } else {
          nextCards.unshift(restored);
        }
        return {
          ...prev,
          cards: nextCards,
          viewHistoryByViewId: {
            ...prev.viewHistoryByViewId,
            [cleanId]: {
              ...curEntry,
              currentIndex: nextIndex,
              saveError: null,
            },
          },
        };
      }));
      return true;
    },

    getStageViewVersionMeta(workspaceId, viewId): StageViewVersionMeta | null {
      const cleanId = typeof viewId === 'string' ? viewId.trim() : '';
      if (!cleanId) return null;
      const slice = get().getWorkspaceSlice(workspaceId);
      const entry = slice.viewHistoryByViewId[cleanId];
      const card = slice.cards.find((c) => c.viewId === cleanId || c.id === cleanId);
      if (!entry) {
        if (!card) return null;
        const fp = card.fingerprint ?? computeStageViewContentFingerprint(card);
        const saved = card.source === 'workspace_view';
        return {
          viewId: cleanId,
          versionNumber: 1,
          totalVersions: 1,
          canUndo: false,
          canRedo: false,
          isSaved: saved && Boolean(fp),
          hasSavedBefore: saved,
          saving: false,
          saveError: null,
        };
      }
      const activeSnap = entry.snapshots[entry.currentIndex] ?? card;
      const activeFp = activeSnap
        ? (activeSnap.fingerprint ?? computeStageViewContentFingerprint(activeSnap))
        : null;
      return {
        viewId: cleanId,
        versionNumber: entry.currentIndex + 1,
        totalVersions: entry.snapshots.length,
        canUndo: entry.currentIndex > 0,
        canRedo: entry.currentIndex < entry.snapshots.length - 1,
        isSaved: Boolean(entry.savedFingerprint && activeFp && entry.savedFingerprint === activeFp),
        hasSavedBefore: entry.savedFingerprint !== null,
        saving: entry.saving === true,
        saveError: entry.saveError ?? null,
      };
    },

    async saveStageViewToWorkspace(
      workspaceId,
      cardIdOrViewId,
      artifactOverride?: SaveStageArtifactOverride,
    ): Promise<SaveStageViewResult> {
      const wsTrimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      if (!wsTrimmed || isSessionArtifactScopeId(wsTrimmed)) {
        return { ok: false, error: '当前未绑定工作区，无法保存工作区视图。' };
      }
      if (!transport.saveView) {
        return { ok: false, error: '当前传输层未启用工作区视图保存端点。' };
      }
      const lookup = typeof cardIdOrViewId === 'string' ? cardIdOrViewId.trim() : '';
      const slice = get().getWorkspaceSlice(wsTrimmed);
      const existingCard = slice.cards.find((c) => {
        if (c.viewId === lookup || c.id === lookup) return true;
        const ref = extractGenerativeArtifactRefFromCard(c);
        return Boolean(ref && (ref.viewId === lookup || ref.artifactId === lookup));
      });
      const card = existingCard ?? (artifactOverride
        ? buildReportStageCardFromArtifact({
            scopeId: wsTrimmed,
            workspaceId: wsTrimmed,
            artifactId: artifactOverride.artifactId,
            viewId: artifactOverride.viewId ?? (lookup || undefined),
            title: artifactOverride.title,
            subtitle: artifactOverride.subtitle,
            description: artifactOverride.description,
            badge: artifactOverride.badge,
            entry: artifactOverride.entry,
            revision: artifactOverride.revision ?? get().getArtifactRevision(wsTrimmed, artifactOverride.artifactId) ?? 1,
          })
        : null);
      if (!card) {
        return { ok: false, error: `未找到报表视图「${lookup}」` };
      }

      const extractedArtifactRef = extractGenerativeArtifactRefFromCard(card);
      const artifactRef = artifactOverride
        ? {
            artifactId: artifactOverride.artifactId,
            entry: normalizeArtifactEntryPath(artifactOverride.entry ?? extractedArtifactRef?.entry) || 'index.html',
            revision: artifactOverride.revision ?? extractedArtifactRef?.revision,
          }
        : extractedArtifactRef;

      const rawSlug = (artifactOverride?.viewId && artifactOverride.viewId.trim())
        || card.viewId
        || card.id
          .replace(/^artifact:/i, '')
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 64);
      const slugCheck = validateViewSlug(rawSlug);
      if (!slugCheck.ok) {
        return { ok: false, error: slugCheck.error };
      }
      const resolvedViewId = slugCheck.slug;
      const cardFp = card.fingerprint ?? computeStageViewContentFingerprint(card);

      set((state) => updateSlice(state, wsTrimmed, (prev) => {
        const prevEntry = prev.viewHistoryByViewId[resolvedViewId] ?? {
          viewId: resolvedViewId,
          snapshots: [{ ...card, viewId: resolvedViewId, fingerprint: cardFp }],
          currentIndex: 0,
          savedFingerprint: null,
        };
        return {
          ...prev,
          viewHistoryByViewId: {
            ...prev.viewHistoryByViewId,
            [resolvedViewId]: {
              ...prevEntry,
              saving: true,
              saveError: null,
            },
          },
        };
      }));

      const nowIso = new Date(nowFn()).toISOString();
      let viewDefinition: Record<string, unknown>;
      if (artifactRef) {
        const knownInspection: GenerativeArtifactInspection | null = get().getArtifactInspection(
          wsTrimmed,
          artifactRef.artifactId,
        );
        const effectiveRevision = artifactOverride?.revision
          ?? knownInspection?.revision
          ?? get().getArtifactRevision(wsTrimmed, artifactRef.artifactId)
          ?? artifactRef.revision;
        const effectiveHash = artifactOverride?.hash ?? knownInspection?.hash;
        const effectiveTitle = (artifactOverride?.title && artifactOverride.title.trim()) || card.title;
        const effectiveSubtitle = artifactOverride?.subtitle ?? card.subtitle;
        const effectiveDescription = artifactOverride?.description ?? card.description;
        const effectiveBadge = artifactOverride?.badge ?? card.badge;
        viewDefinition = {
          schemaVersion: 'generative-artifact-view/1',
          viewId: resolvedViewId,
          id: resolvedViewId,
          kind: 'generative_artifact',
          artifactId: artifactRef.artifactId,
          title: effectiveTitle,
          ...(effectiveSubtitle ? { subtitle: effectiveSubtitle } : {}),
          ...(effectiveDescription ? { description: effectiveDescription } : {}),
          ...(effectiveBadge ? { badge: effectiveBadge } : {}),
          ...(card.span ? { span: card.span } : {}),
          entry: artifactRef.entry,
          artifactPath: `.phytory/artifacts/${artifactRef.artifactId}/${artifactRef.entry}`,
          ...(typeof effectiveRevision === 'number' && Number.isInteger(effectiveRevision) && effectiveRevision >= 1
            ? { savedRevision: effectiveRevision }
            : {}),
          ...(effectiveHash ? { savedHash: effectiveHash } : {}),
          updatedAt: nowIso,
        };
      } else {
        viewDefinition = {
          schema_version: 'phytory-workspace-view/1',
          viewId: resolvedViewId,
          title: card.title,
          ...(card.subtitle ? { subtitle: card.subtitle } : {}),
          ...(card.description ? { description: card.description } : {}),
          ...(card.badge ? { badge: card.badge } : {}),
          ...(card.span ? { span: card.span } : {}),
          blocks: card.blocks ?? [],
          updatedAt: nowIso,
        };
      }

      const res = await transport.saveView({
        workspaceId: wsTrimmed,
        viewId: resolvedViewId,
        view: viewDefinition,
        confirmed: true,
      });

      if (!res.ok) {
        const errMsg = res.error ?? '保存工作区视图失败';
        set((state) => updateSlice(state, wsTrimmed, (prev) => {
          const prevEntry = prev.viewHistoryByViewId[resolvedViewId];
          return {
            ...prev,
            viewHistoryByViewId: prevEntry
              ? {
                  ...prev.viewHistoryByViewId,
                  [resolvedViewId]: {
                    ...prevEntry,
                    saving: false,
                    saveError: errMsg,
                  },
                }
              : prev.viewHistoryByViewId,
          };
        }));
        get().recordFallbackNotice(wsTrimmed, {
          message: errMsg,
          action: 'save_workspace_view',
          dedupeKey: `save-view:${resolvedViewId}:${errMsg}`,
        });
        return { ok: false, viewId: resolvedViewId, error: errMsg };
      }

      listCacheByWorkspace.delete(stageWorkspaceKey(wsTrimmed));
      const relPath = res.relativePath ?? `.phytory/views/${resolvedViewId}.json`;

      set((state) => updateSlice(state, wsTrimmed, (prev) => {
        const idx = prev.cards.findIndex((c) => {
          if (c.viewId === resolvedViewId || c.id === card.id) return true;
          if (artifactRef) {
            const ref = extractGenerativeArtifactRefFromCard(c);
            return ref?.artifactId === artifactRef.artifactId;
          }
          return false;
        });
        const nextCards = [...prev.cards];
        const baseCard = idx >= 0 ? nextCards[idx]! : card;
        let savedCard: ReportStageCard;
        if (artifactRef) {
          const rebuilt = buildReportStageCardFromArtifact({
            scopeId: wsTrimmed,
            artifactId: artifactRef.artifactId,
            viewId: resolvedViewId,
            id: idx >= 0 ? baseCard.id : resolvedViewId,
            title: res.view?.title ?? ((artifactOverride?.title && artifactOverride.title.trim()) || baseCard.title),
            subtitle: res.view?.subtitle ?? artifactOverride?.subtitle ?? baseCard.subtitle,
            description: res.view?.description ?? artifactOverride?.description ?? baseCard.description,
            badge: res.view?.badge ?? artifactOverride?.badge ?? baseCard.badge,
            source: 'workspace_view',
            span: baseCard.span,
            stageViewId: baseCard.stageViewId,
            entry: res.view?.entry ?? artifactRef.entry,
            revision: res.view?.savedRevision ?? artifactRef.revision ?? 1,
            pinned: baseCard.pinned,
            viewPath: relPath,
            savedRevision: res.view?.savedRevision,
            savedHash: res.view?.savedHash,
            savedAt: res.view?.savedAt,
            provenance: {
              ...(baseCard.provenance ?? {}),
              sourcePath: relPath,
            },
          });
          savedCard = rebuilt ?? {
            ...baseCard,
            viewId: resolvedViewId,
            source: 'workspace_view',
            fingerprint: baseCard.fingerprint ?? cardFp,
            provenance: {
              ...(baseCard.provenance ?? {}),
              viewId: resolvedViewId,
              viewPath: relPath,
              sourcePath: relPath,
            },
          };
        } else {
          savedCard = {
            ...baseCard,
            viewId: resolvedViewId,
            source: 'workspace_view',
            fingerprint: baseCard.fingerprint ?? cardFp,
            provenance: {
              ...(baseCard.provenance ?? {}),
              sourcePath: relPath,
            },
          };
        }
        const savedFp = savedCard.fingerprint ?? cardFp;
        if (idx >= 0) {
          nextCards[idx] = savedCard;
        } else {
          nextCards.unshift(savedCard);
        }
        const prevEntry = prev.viewHistoryByViewId[resolvedViewId];
        const nextSnapshots = prevEntry ? [...prevEntry.snapshots] : [savedCard];
        const activeSnapIdx = prevEntry ? prevEntry.currentIndex : 0;
        if (nextSnapshots[activeSnapIdx]) {
          nextSnapshots[activeSnapIdx] = {
            ...nextSnapshots[activeSnapIdx]!,
            ...savedCard,
            fingerprint: savedFp,
          };
        }
        return {
          ...prev,
          cards: nextCards,
          viewHistoryByViewId: prevEntry
            ? {
                ...prev.viewHistoryByViewId,
                [resolvedViewId]: {
                  ...prevEntry,
                  snapshots: nextSnapshots,
                  savedFingerprint: savedFp,
                  saving: false,
                  saveError: null,
                },
              }
            : prev.viewHistoryByViewId,
        };
      }));

      return {
        ok: true,
        viewId: resolvedViewId,
        relativePath: relPath,
      };
    },

    ingestSessionLogEvents(workspaceId, eventsOrLogText, options = {}) {
      const events = extractStageEventsFromSessionLog(eventsOrLogText, {
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      });
      for (const evt of events) {
        get().applyStageAction(workspaceId, evt.rawAction, {
          sessionId: evt.sessionId ?? undefined,
          turnIndex: evt.turnIndex,
          seq: evt.seq,
          eventId: evt.id,
          autoRefresh: options.autoRefresh ?? false,
          ...(options.deferQueries !== undefined ? { deferQueries: options.deferQueries } : {}),
        });
      }

      if (options.includeTurnEndProjections !== false) {
        const turnProjections = extractTurnEndGenerativeProjections(eventsOrLogText, {
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        });
        for (const uiView of turnProjections.uiViews) {
          get().upsertGenerativeStageView(workspaceId, {
            viewId: uiView.viewId,
            title: uiView.title,
            ...(uiView.span ? { span: uiView.span } : {}),
            code: uiView.code,
            badge: '生成式探索块',
            sessionId: uiView.sessionId,
            eventId: uiView.eventId,
          });
        }
        for (const group of turnProjections.artifactTouchGroups) {
          get().syncArtifactTouchPaths(workspaceId, group.paths, {
            sessionId: group.sessionId,
            eventIdPrefix: group.eventIdPrefix,
          });
        }
      }

      return events;
    },

    markStagePendingRefresh(workspaceId, options = {}) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const nextReportIds = options.reportId && !prev.pendingRefreshReportIds.includes(options.reportId)
          ? [...prev.pendingRefreshReportIds, options.reportId]
          : prev.pendingRefreshReportIds;
        const nextChange = options.change
          ? mergeDeferredRefreshChange(prev.pendingRefreshChange, options.change)
          : prev.pendingRefreshChange;
        const nextReload = prev.pendingStageReload || options.reloadStage === true;
        return {
          ...prev,
          pendingRefresh: true,
          pendingRefreshReportIds: nextReportIds,
          pendingRefreshChange: nextChange,
          pendingStageReload: nextReload,
        };
      }));
    },

    async flushPendingRefresh(workspaceId) {
      const current = get().getWorkspaceSlice(workspaceId);
      const hasWork = current.pendingRefresh
        || current.pendingRefreshReportIds.length > 0
        || current.pendingRefreshChange !== null
        || current.pendingStageReload;
      if (!hasWork) return [];

      const reportIds = [...current.pendingRefreshReportIds];
      const change = current.pendingRefreshChange;
      const shouldReload = current.pendingStageReload;

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        pendingRefresh: false,
        pendingRefreshReportIds: [],
        pendingRefreshChange: null,
        pendingStageReload: false,
      })));

      if (shouldReload) {
        await get().loadWorkspaceStage(workspaceId, { forceRefresh: true }).catch(() => {});
      }

      const queried = new Set<string>();
      const tasks: Array<Promise<void>> = [];

      for (const reportId of reportIds) {
        if (queried.has(reportId)) continue;
        queried.add(reportId);
        tasks.push(
          get().queryReportCard(workspaceId, reportId, {
            forceRefresh: true,
            byAgent: true,
          }).catch(() => {}),
        );
      }

      if (change) {
        const batch = createPendingRefreshBatch();
        mergeStageRefreshChange(batch, change);
        const latestSlice = get().getWorkspaceSlice(workspaceId);
        const visible = resolveVisibleStageCards(latestSlice);
        for (const card of visible) {
          if (queried.has(card.id)) continue;
          if (!cardMatchesRefreshBatch(card, batch)) continue;
          queried.add(card.id);
          tasks.push(
            get().queryReportCard(workspaceId, card.id, {
              forceRefresh: card.stale === true,
            }).catch(() => {}),
          );
        }
      }

      if (tasks.length > 0) {
        await Promise.allSettled(tasks);
      }
      return [...queried];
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
      set({
        byWorkspace: {},
        artifactRevisionsByKey: {},
        artifactInspectionsByKey: {},
        artifactRevisionSeq: 1000,
        lastCanvasHandoff: null,
      });
      storeOptions.onReset?.();
    },
  }));
}

export const useSessionStageStore: SessionStageStoreApi = createSessionStageStore(
  httpWorkspaceReportsTransport,
  {
    onReset: () => {
      defaultPresentationModeStore.reset();
    },
  },
);
