/**
 * Deterministic Zustand state store & read-only Stage Action reducer/dispatcher
 * for Session Mode's Workspace Report Stage (ADR-0016 / ADR-0020).
 *
 * Guarantees:
 * - Strictly fail-closed validation via `validateStageAction`, `parseSandboxReturnMessage`,
 *   and `normalizeReportStageCard`.
 * - Single owner of per-workspace `/list` TTL caching and in-flight deduplication above
 *   the stateless `WorkspaceReportsTransport` port.
 * - Zero write/mutation side effects: Stage Actions and Isolated Panel returns only adjust
 *   read-only stage view state and emit live declarative exploration cards.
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
  parsePhytoryUi,
} from '../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  BASE_STAGE_VIEWS,
  buildComposedReportArtifactCard,
  buildReportStageCardFromArtifact,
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
  type WorkspaceReportsListResult,
  type WorkspaceReportsTransport,
} from './workspace-reports-client.ts';
import { defaultPresentationModeStore } from './presentation-mode-store.ts';
import {
  DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH,
  normalizeGenerativeExplorationBadge,
} from './session-stage/stage-badges.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_CITED_REPORTS,
  MAX_FALLBACK_NOTICES,
  computeStageViewContentFingerprint,
  createEmptyWorkspaceStageSlice,
  nextStageId,
  stageTurnUiProjectionKey,
  stageWorkspaceKey,
  type ApplyCanvasViewReplayResult,
  type ApplyStageActionResult,
  type CitedReportChip,
  type SaveStageArtifactOverride,
  type SaveStageViewResult,
  type SessionStageStoreState,
  type StageArtifactSkeletonEntry,
  type StageCategory,
  type StageFallbackNotice,
  type StageViewHistoryEntry,
  type StageViewVersionMeta,
  type UpsertGenerativeArtifactStageCardInput,
  type UpsertGenerativeStageViewInput,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import {
  applyViewRevisionToSlice,
  cardMatchesStageCategory,
  defaultSharedFilterValues,
  mergeCardsPreservingState,
  resolveEffectiveSharedFilterDefs,
  sanitizeSharedFilterPatchValue,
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
  StageActiveTurnRoutingState,
  StageActionLogEntry,
  StageArtifactSkeletonEntry,
  StageCategory,
  StageFallbackNotice,
  StageStreamingCardMeta,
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
  stageTurnUiProjectionKey,
  stageWorkspaceKey,
} from './session-stage/types.ts';

export {
  cardMatchesStageCategory,
  defaultSharedFilterValues,
  hasRenderedPayload,
  isIsolatedPanelCard,
  resolveActiveStageView,
  resolveEffectiveSharedFilterDefs,
  resolveVisibleStageCards,
} from './session-stage/stage-filtering.ts';

export {
  deterministicSessionUiViewId,
  extractArtifactTouchPathsFromSessionEvents,
  extractStageEventsFromSessionLog,
  extractStreamingGenerativeFences,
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
  resolveFocusedStageViewId,
  resolvePrimaryCitedStageViewId,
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
  const inFlightListByWorkspace = new Map<string, Promise<WorkspaceReportsListResult>>();
  const replayGenerationByWorkspace = new Map<string, number>();
  const dictQueryGenerationByWorkspace = new Map<string, number>();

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
      const reconciledResult: WorkspaceReportsListResult = {
        ...result,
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

    async setSharedFilters(workspaceId, patch, options = {}) {
      const prevSlice = get().getWorkspaceSlice(workspaceId);
      const nextFilters: Record<string, ReportFilterValue> = options.replace === true
        ? {}
        : { ...prevSlice.sharedFilters };

      for (const [key, rawVal] of Object.entries(patch)) {
        const cleaned = sanitizeSharedFilterPatchValue(rawVal);
        if (cleaned === null) {
          delete nextFilters[key];
        } else {
          nextFilters[key] = cleaned;
        }
      }

      const nextExclude = typeof options.excludeSemanticMissing === 'boolean'
        ? options.excludeSemanticMissing
        : prevSlice.excludeSemanticMissing;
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
    },

    async setExcludeSemanticMissing(workspaceId, exclude, options = {}) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        excludeSemanticMissing: exclude,
        agentUpdatedSemanticMissing: options.byAgent === true,
      })));
    },

    async setFocusedEntity(workspaceId, entity, options = {}) {
      const normalized: FocusedEntityRef | null = entity && entity.key.trim() && String(entity.value).trim()
        ? {
            key: entity.key.trim(),
            value: String(entity.value).trim(),
            ...(entity.label?.trim() ? { label: entity.label.trim() } : {}),
          }
        : null;

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        focusedEntity: normalized,
        agentUpdatedFocusedEntity: options.byAgent === true && normalized !== null,
        ...(normalized === null ? { selectedVariable: null } : {}),
      })));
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

    async resetSharedFilters(workspaceId) {
      const prevSlice = get().getWorkspaceSlice(workspaceId);
      const effectiveDefs = resolveEffectiveSharedFilterDefs(prevSlice);
      const nextFilters = defaultSharedFilterValues(effectiveDefs);
      const nextExclude = prevSlice.excludeSemanticMissingDefault;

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
        const target = prev.cards.find((c) => (
          c.id === reportId
          || c.viewId === reportId
          || extractGenerativeArtifactRefFromCard(c)?.artifactId === reportId
        ));
        const resolvedId = target ? target.id : reportId;
        const shouldResetCategory = target ? !cardMatchesStageCategory(target, prev.category) : false;
        return {
          ...prev,
          focusedReportId: resolvedId,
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
              cards: prev.cards.map((card) => (
                card.id === evaluated.restoredReportId
                  ? { ...card, activeFilters: evaluated.restoredCardFilters }
                  : card
              )),
            }
          : {}),
        viewReplayBanner: evaluated.banner,
      })));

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

    setActiveTurnRouting(workspaceId, routing) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        activeRouting: routing,
      })));
    },

    clearActiveTurnRouting(workspaceId, turnId) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        if (!prev.activeRouting) return prev;
        if (turnId && prev.activeRouting.turnId !== turnId) return prev;
        return {
          ...prev,
          activeRouting: null,
        };
      }));
    },

    upsertStreamingArtifactSkeleton(workspaceId, input) {
      const turnId = input.turnId.trim();
      if (!turnId) return;
      const artifactId = typeof input.artifactId === 'string' && input.artifactId.trim()
        ? input.artifactId.trim()
        : null;
      const viewId = typeof input.viewId === 'string' && input.viewId.trim()
        ? input.viewId.trim()
        : (artifactId ? `artifact-${artifactId}` : null);
      const title = typeof input.title === 'string' && input.title.trim()
        ? input.title.trim()
        : (artifactId ?? '生成式微应用');
      const mode: 'new' | 'edit' = input.mode === 'edit' ? 'edit' : 'new';
      const now = nowFn();

      set((state) => updateSlice(state, workspaceId, (prev) => {
        const list = [...prev.streamingArtifactSkeletons];
        // Match existing skeleton for this turn (same artifactId, OR promote a pending artifactId===null slot in-place)
        const existingIdx = list.findIndex((entry) =>
          entry.turnId === turnId
          && (
            (artifactId !== null && entry.artifactId === artifactId)
            || (artifactId !== null && entry.artifactId === null)
            || (artifactId === null && entry.artifactId === null)
          ),
        );
        if (existingIdx >= 0) {
          const prevEntry = list[existingIdx]!;
          list[existingIdx] = {
            ...prevEntry,
            sessionId: input.sessionId ?? prevEntry.sessionId,
            artifactId: artifactId ?? prevEntry.artifactId,
            viewId: viewId ?? prevEntry.viewId,
            title: input.title?.trim() || prevEntry.title || title,
            mode: input.mode ?? prevEntry.mode,
          };
        } else {
          const entry: StageArtifactSkeletonEntry = {
            id: `${turnId}:${artifactId ?? 'pending'}`,
            turnId,
            sessionId: input.sessionId ?? null,
            artifactId,
            viewId,
            title,
            mode,
            startedAt: now,
          };
          list.unshift(entry);
        }
        return {
          ...prev,
          streamingArtifactSkeletons: list,
        };
      }));
    },

    clearActiveTurnStreaming(workspaceId, turnId) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const nextRouting = prev.activeRouting && prev.activeRouting.turnId === turnId
          ? null
          : prev.activeRouting;
        const ownedCardIds = Object.entries(prev.streamingCardsById)
          .filter(([, meta]) => meta.turnId === turnId)
          .map(([id]) => id);
        const nextSkeletons = prev.streamingArtifactSkeletons.filter((s) => s.turnId !== turnId);
        const skeletonsChanged = nextSkeletons.length !== prev.streamingArtifactSkeletons.length;
        if (ownedCardIds.length === 0 && nextRouting === prev.activeRouting && !skeletonsChanged) {
          return prev;
        }
        const nextStreaming = { ...prev.streamingCardsById };
        let nextCards = prev.cards;
        let nextFocused = prev.focusedReportId;

        if (ownedCardIds.length > 0) {
          const cardsCopy = [...prev.cards];
          for (const cardId of ownedCardIds) {
            const meta = prev.streamingCardsById[cardId];
            delete nextStreaming[cardId];
            const idx = cardsCopy.findIndex((c) => c.id === cardId);
            if (idx < 0 || !meta) continue;
            const history = prev.viewHistoryByViewId[meta.viewId];
            const settledSnap = history?.snapshots[history.currentIndex];
            if (settledSnap) {
              const existingPinned = prev.pinnedReportIds.includes(cardId) || cardsCopy[idx]?.pinned === true;
              cardsCopy[idx] = { ...settledSnap, pinned: existingPinned };
            } else {
              cardsCopy.splice(idx, 1);
              if (nextFocused === cardId) {
                nextFocused = null;
              }
            }
          }
          nextCards = cardsCopy;
        }

        return {
          ...prev,
          activeRouting: nextRouting,
          streamingCardsById: nextStreaming,
          streamingArtifactSkeletons: nextSkeletons,
          cards: nextCards,
          focusedReportId: nextFocused,
        };
      }));
    },

    applyStageAction(workspaceId, rawAction, options = {}): ApplyStageActionResult {
      const now = nowFn();
      const slice = get().getWorkspaceSlice(workspaceId);
      const evaluated = evaluateStageAction(slice, rawAction, options, now);

      const runFollowUp = (followUp: StageActionFollowUp) => {
        if (followUp.kind === 'set_shared_filters') {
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
      if (input.isStreaming === true) {
        const streamingViewId = trimmedViewId || (typeof input.id === 'string' ? input.id.trim() : '');
        const slugCheck = validateViewSlug(streamingViewId);
        if (!slugCheck.ok) {
          return { applied: false, error: slugCheck.error };
        }
        const resolvedViewId = slugCheck.slug;
        // eslint-disable-next-line no-control-regex
        if (typeof input.code !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.code)) {
          return { applied: false, error: 'Invalid streaming phytory-ui code' };
        }
        const parsedStream = parsePhytoryUi(input.code, { isStreaming: true });
        if (!parsedStream.ok) {
          return { applied: false, error: parsedStream.errors[0] ?? 'Invalid streaming phytory-ui syntax' };
        }
        const now = nowFn();
        const streamTurnId = input.streamTurnId?.trim() || 'stream';
        const streamingCard: ReportStageCard = {
          id: resolvedViewId,
          viewId: resolvedViewId,
          kind: 'artifact',
          title: input.title.trim() || resolvedViewId,
          ...(input.subtitle ? { subtitle: input.subtitle } : {}),
          badge: normalizeGenerativeExplorationBadge(input.badge),
          source: 'session_artifact',
          status: 'ready',
          span: input.span ?? 'wide',
          pinned: input.pin === true,
          stale: false,
          blocks: [
            {
              id: 'gen-1',
              kind: 'generative_layout',
              title: input.title.trim() || resolvedViewId,
              payload: { code: input.code },
            },
          ],
          provenance: {
            mode: 'declarative-session-view',
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            updatedAt: now,
          },
        };
        set((state) => updateSlice(state, workspaceId, (prev) => {
          const existingIdx = prev.cards.findIndex((c) => c.viewId === resolvedViewId || c.id === resolvedViewId);
          const existingCard = existingIdx >= 0 ? prev.cards[existingIdx] : undefined;
          const cardId = existingCard?.id ?? resolvedViewId;
          const pinned = input.pin === true || prev.pinnedReportIds.includes(cardId) || existingCard?.pinned === true;
          const nextCard: ReportStageCard = {
            ...streamingCard,
            id: cardId,
            badge: normalizeGenerativeExplorationBadge(input.badge, existingCard?.badge),
            ...(existingCard?.source === 'workspace_view' ? { source: 'workspace_view' } : {}),
            pinned,
          };
          const nextCards = existingIdx >= 0
            ? prev.cards.map((c, idx) => (idx === existingIdx ? nextCard : c))
            : [nextCard, ...prev.cards];
          const prevMeta = prev.streamingCardsById[cardId];
          return {
            ...prev,
            cards: nextCards,
            streamingCardsById: {
              ...prev.streamingCardsById,
              [cardId]: {
                turnId: streamTurnId,
                kind: 'phytory_ui',
                viewId: resolvedViewId,
                startedAt: prevMeta?.startedAt ?? now,
              },
            },
            ...(input.focus === true ? { focusedReportId: cardId } : {}),
          };
        }));
        return {
          applied: true,
          reportId: resolvedViewId,
          viewId: resolvedViewId,
        };
      }

      const existingSettledCard = trimmedViewId
        ? slice.cards.find((c) => c.viewId === trimmedViewId || c.id === trimmedViewId)
        : (input.id ? slice.cards.find((c) => c.id === input.id) : undefined);
      const card = buildComposedReportArtifactCard(
        {
          ...(trimmedViewId ? { id: trimmedViewId, viewId: trimmedViewId } : (input.id ? { id: input.id } : {})),
          title: input.title,
          ...(input.subtitle ? { subtitle: input.subtitle } : {}),
          ...(input.span ? { span: input.span } : {}),
          badge: normalizeGenerativeExplorationBadge(input.badge, existingSettledCard?.badge),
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
      const projectionKey = typeof input.turnIndex === 'number'
        && Number.isInteger(input.turnIndex)
        && input.turnIndex >= 0
        ? stageTurnUiProjectionKey(
            input.sessionId,
            input.turnIndex,
            typeof input.uiBlockIndex === 'number' && Number.isInteger(input.uiBlockIndex) && input.uiBlockIndex >= 0
              ? input.uiBlockIndex
              : 0,
          )
        : null;
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const nextSlice = applyViewRevisionToSlice(prev, card, {
          focusOnNew: input.focus !== false,
          forceFocus: input.focus === true,
          pin: input.pin === true,
          eventId: input.eventId,
        });
        if (!projectionKey) return nextSlice;
        return {
          ...nextSlice,
          turnProjectedViewIds: {
            ...nextSlice.turnProjectedViewIds,
            [projectionKey]: card.viewId ?? card.id,
          },
        };
      }));
      return {
        applied: true,
        reportId: card.id,
        ...(card.viewId ? { viewId: card.viewId } : {}),
      };
    },

    upsertGenerativeArtifactCard(workspaceId, input: UpsertGenerativeArtifactStageCardInput) {
      const slice = get().getWorkspaceSlice(workspaceId);
      if (input.eventId && slice.appliedEventIds[input.eventId]) {
        const existingCard = slice.cards.find((c) => {
          const ref = extractGenerativeArtifactRefFromCard(c);
          return ref?.artifactId === input.artifactId || (input.viewId && c.viewId === input.viewId);
        }) ?? null;
        return {
          applied: true,
          ...(existingCard ? { reportId: existingCard.id, ...(existingCard.viewId ? { viewId: existingCard.viewId } : {}) } : {}),
          card: existingCard,
        };
      }
      const existingArtifactRef = !input.scopeId
        ? (slice.cards
            .map((c) => extractGenerativeArtifactRefFromCard(c))
            .find((ref) => ref?.artifactId === input.artifactId) ?? null)
        : null;
      const inheritedSandboxScope = existingArtifactRef && isSessionArtifactScopeId(existingArtifactRef.scopeId)
        ? existingArtifactRef.scopeId
        : null;
      const resolvedScope = typeof input.scopeId === 'string' && input.scopeId.trim()
        ? resolveArtifactScopeId({ workspaceId: input.scopeId.trim(), sessionId: input.sessionId ?? null })
        : (inheritedSandboxScope ?? resolveArtifactScopeId({ workspaceId, sessionId: input.sessionId ?? null }));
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
        const effectiveWorkspaceId = workspaceId;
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
      const sourceScopeId = artifactRef
        ? (() => {
            const candidate = (typeof artifactOverride?.sourceScopeId === 'string' && artifactOverride.sourceScopeId.trim())
              ? artifactOverride.sourceScopeId.trim()
              : (extractedArtifactRef?.isSessionSandbox ? extractedArtifactRef.scopeId : '');
            return candidate && isSessionArtifactScopeId(candidate) ? candidate : undefined;
          })()
        : undefined;
      let viewDefinition: Record<string, unknown>;
      if (artifactRef) {
        const lookupScope = sourceScopeId ?? wsTrimmed;
        const knownInspection: GenerativeArtifactInspection | null = get().getArtifactInspection(
          lookupScope,
          artifactRef.artifactId,
        ) ?? (lookupScope !== wsTrimmed ? get().getArtifactInspection(wsTrimmed, artifactRef.artifactId) : null);
        const effectiveRevision = artifactOverride?.revision
          ?? knownInspection?.revision
          ?? get().getArtifactRevision(lookupScope, artifactRef.artifactId)
          ?? (lookupScope !== wsTrimmed ? get().getArtifactRevision(wsTrimmed, artifactRef.artifactId) : undefined)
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
        ...(sourceScopeId ? { sourceScopeId } : {}),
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
          ...(options.turnUiEditViewId ? { turnUiEditViewId: options.turnUiEditViewId } : {}),
        });
        for (const uiView of turnProjections.uiViews) {
          get().upsertGenerativeStageView(workspaceId, {
            viewId: uiView.viewId,
            title: uiView.title,
            ...(uiView.span ? { span: uiView.span } : {}),
            code: uiView.code,
            badge: DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH,
            sessionId: uiView.sessionId,
            turnIndex: uiView.turnIndex,
            uiBlockIndex: uiView.uiBlockIndex,
            eventId: uiView.eventId,
          });
        }
        for (const group of turnProjections.artifactTouchGroups) {
          get().syncArtifactTouchPaths(workspaceId, group.paths, {
            sessionId: group.sessionId,
            eventIdPrefix: group.eventIdPrefix,
          });
        }
        for (const desc of turnProjections.artifactDescriptors) {
          get().upsertGenerativeArtifactCard(workspaceId, {
            sessionId: desc.sessionId,
            artifactId: desc.artifactId,
            viewId: desc.viewId,
            title: desc.title,
            subtitle: desc.subtitle,
            description: desc.description,
            entry: desc.entry,
            eventId: desc.eventId,
            focus: false,
          });
        }
      }

      return events;
    },

    markStagePendingRefresh(workspaceId, options = {}) {
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const nextReload = prev.pendingStageReload || options.reloadStage === true;
        return {
          ...prev,
          pendingRefresh: true,
          pendingStageReload: nextReload,
        };
      }));
    },

    async flushPendingRefresh(workspaceId) {
      const current = get().getWorkspaceSlice(workspaceId);
      const hasWork = current.pendingRefresh || current.pendingStageReload;
      if (!hasWork) return [];

      const shouldReload = current.pendingStageReload;

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        pendingRefresh: false,
        pendingStageReload: false,
      })));

      if (shouldReload) {
        await get().loadWorkspaceStage(workspaceId, { forceRefresh: true }).catch(() => {});
      }

      return [];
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
      listCacheByWorkspace.clear();
      inFlightListByWorkspace.clear();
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
