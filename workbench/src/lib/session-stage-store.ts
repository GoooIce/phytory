/**
 * Deterministic Zustand state store & read-only Stage Action reducer/dispatcher
 * for Session Mode's Workspace Report Stage (ADR-0016).
 *
 * Guarantees:
 * - Strictly fail-closed validation via `validateStageAction` & `normalizeReportStageCard`.
 * - Zero write/mutation side effects: Stage Actions only adjust read-only view state or
 *   trigger single-card read-only `/query` refreshes.
 * - Explicit report citation chips build a concise incremental prompt prefix (never dumping
 *   the whole stage page silently).
 */
import { create } from 'zustand';
import {
  BASE_STAGE_VIEWS,
  normalizeReportStageCard,
  type FocusedEntityRef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  workspaceReportsClient,
  type VariableDictionarySlice,
  type WorkspaceReportsListResult,
} from './workspace-reports-client.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_CITED_REPORTS,
  MAX_FALLBACK_NOTICES,
  createEmptyWorkspaceStageSlice,
  nextStageId,
  stageWorkspaceKey,
  type ApplyCanvasViewReplayResult,
  type ApplyStageActionResult,
  type CitedReportChip,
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
  isQueryableCard,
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
  buildPendingCanvasViewReplayState,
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
  PackStageActionEnvelope,
  PendingCanvasViewReplay,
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
  buildCardFromIsolatedPanelSendCanvas,
  buildCitedReportsContextPrefix,
  buildIsolatedPanelCitationChip,
  buildReportCitationChip,
  buildStageContextChipPayload,
  buildStageContextPrefix,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
  hasActiveStageContextMetadata,
} from './session-stage/stage-context.ts';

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

const pendingRefreshBatches = new Map<string, PendingRefreshBatch>();
const inFlightIndexProbes = new Map<string, Promise<WorkspaceReportsListResult>>();
const replayGenerationByWorkspace = new Map<string, number>();
const dictQueryGenerationByWorkspace = new Map<string, number>();

export const useSessionStageStore = create<SessionStageStoreState>((set, get) => ({
  byWorkspace: {},
  lastCanvasHandoff: null,

  getWorkspaceSlice(workspaceId) {
    return get().byWorkspace[stageWorkspaceKey(workspaceId)] ?? EMPTY_WORKSPACE_STAGE_SLICE;
  },

  async loadWorkspaceStage(workspaceId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      loading: true,
      error: null,
    })));

    const result = await client.listReports(workspaceId, { forceRefresh: options.forceRefresh });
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
        : true;
      const nextExclude = prev.loadedOnce ? prev.excludeSemanticMissing : nextDefaultExclude;

      return {
        ...prev,
        loading: false,
        loadedOnce: true,
        error: null,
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
        variableDictionary: result.variableDictionary ?? null,
        variableDictionaries: result.variableDictionaries ?? [],
      };
    }));

    if (result.ok) {
      const pending = get().getWorkspaceSlice(workspaceId).pendingViewReplay;
      if (pending) {
        get().applyCanvasViewReplay(workspaceId, pending.replayContext, {
          sourceNodeId: pending.sourceNodeId,
          sourceNodeTitle: pending.sourceNodeTitle,
          refresh: pending.refresh,
          probeLiveIndex: false,
          client,
        });
      }
    }
  },

  async probeWorkspaceStageIndex(workspaceId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    const wsKey = stageWorkspaceKey(workspaceId);
    const useDefaultDedupe = client === workspaceReportsClient;
    if (useDefaultDedupe) {
      const existing = inFlightIndexProbes.get(wsKey);
      if (existing) return existing;
    }

    const runProbe = async (): Promise<WorkspaceReportsListResult> => {
      const result = await client.listReports(workspaceId, {
        forceRefresh: options.forceRefresh !== false,
      });
      const workspaceMatches = !workspaceId || !result.workspaceId || result.workspaceId === workspaceId;
      if (result.ok && !workspaceMatches) {
        return {
          ...result,
          ok: false,
          error: `Workspace mismatch: expected ${workspaceId}, received ${result.workspaceId}`,
        };
      }
      if (result.ok) {
        set((state) => updateSlice(state, workspaceId, (prev) => {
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
            : prev.excludeSemanticMissingDefault;
          const nextExclude = prev.loadedOnce ? prev.excludeSemanticMissing : nextDefaultExclude;

          return {
            ...prev,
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
            variableDictionary: result.variableDictionary ?? prev.variableDictionary,
            variableDictionaries: result.variableDictionaries ?? prev.variableDictionaries,
          };
        }));
      }
      return result;
    };

    const promise = runProbe().finally(() => {
      if (useDefaultDedupe && inFlightIndexProbes.get(wsKey) === promise) {
        inFlightIndexProbes.delete(wsKey);
      }
    });
    if (useDefaultDedupe) {
      inFlightIndexProbes.set(wsKey, promise);
    }
    return promise;
  },

  async queryVariableDictionary(workspaceId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    const wsKey = stageWorkspaceKey(workspaceId);
    const gen = (dictQueryGenerationByWorkspace.get(wsKey) ?? 0) + 1;
    dictQueryGenerationByWorkspace.set(wsKey, gen);

    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      variableDictionaryLoading: true,
    })));

    const result = await client.listReports(workspaceId, {
      forceRefresh: true,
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
    const client = options.client ?? workspaceReportsClient;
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

    const result = await client.queryReport({
      workspaceId,
      reportId,
      ...(effectiveFilters !== undefined ? { filters: effectiveFilters } : {}),
      ...(querySharedFilters !== undefined ? { sharedFilters: querySharedFilters } : {}),
      ...(queryFocusedEntity !== undefined ? { focusedEntity: queryFocusedEntity } : {}),
      ...(queryExcludeSemanticMissing !== undefined ? { excludeSemanticMissing: queryExcludeSemanticMissing } : {}),
      ...(queryIndexFingerprint ? { analysisIndexFingerprint: queryIndexFingerprint } : {}),
      forceRefresh: options.forceRefresh === true,
    });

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
          client: batch.client,
        })),
      );
      return targets.map((card) => card.id);
    };

    const existing = pendingRefreshBatches.get(wsKey);
    const batch = existing ?? createPendingRefreshBatch(options.client);
    if (options.client) {
      batch.client = options.client;
    }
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
          { debounceMs: options.debounceMs ?? 0, client: options.client },
        );
      } else if (keys.length > 0) {
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          { kind: 'shared_filter', keys },
          { debounceMs: options.debounceMs ?? 0, client: options.client },
        );
      } else if (semanticMissingChanged) {
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          { kind: 'semantic_missing' },
          { debounceMs: options.debounceMs ?? 0, client: options.client },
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
        { debounceMs: options.debounceMs ?? 0, client: options.client },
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
        { debounceMs: options.debounceMs ?? 0, client: options.client },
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
        { refresh: options.refresh, debounceMs: options.debounceMs, client: options.client },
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
        { debounceMs: options.debounceMs ?? 0, client: options.client },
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
            createdAt: Date.now(),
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
    const entry: StageFallbackNotice = {
      id: nextStageId('stage-notice'),
      message: notice.message,
      ...(notice.action ? { action: notice.action } : {}),
      at: Date.now(),
    };
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      fallbackNotices: [...prev.fallbackNotices, entry].slice(-MAX_FALLBACK_NOTICES),
    })));
    return entry;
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
        client: options.client,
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
      const entry: CitedReportChip = { ...chip, citedAt: Date.now() };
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

  applyCanvasViewReplay(workspaceId, rawReplayContext, options): ApplyCanvasViewReplayResult {
    const replayContext = normalizeCanvasReplayContext(rawReplayContext);
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const wsKey = stageWorkspaceKey(workspaceId);
    const replayGen = (replayGenerationByWorkspace.get(wsKey) ?? 0) + 1;
    replayGenerationByWorkspace.set(wsKey, replayGen);
    const now = Date.now();

    if (!hasWorkspaceReplayMetadata(prevSlice)) {
      const pending = buildPendingCanvasViewReplayState(replayContext, options, now);
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        ...(typeof replayContext.excludeSemanticMissing === 'boolean'
          ? { excludeSemanticMissing: replayContext.excludeSemanticMissing }
          : {}),
        ...(replayContext.focusedEntity !== undefined ? { focusedEntity: replayContext.focusedEntity } : {}),
        sharedFilters: pending.optimisticShared,
        pendingViewReplay: pending.pendingViewReplay,
        viewReplayBanner: null,
      })));
      return pending.result;
    }

    const evaluated = evaluateCanvasViewReplay(prevSlice, replayContext, options, now);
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
      pendingViewReplay: null,
      viewReplayBanner: evaluated.banner,
    })));

    const runReplayCardQueries = () => {
      if (options.refresh === false) return;
      const updatedSlice = get().getWorkspaceSlice(workspaceId);
      const queried = new Set<string>();
      if (evaluated.restoredReportId && evaluated.targetCard && isQueryableCard(evaluated.targetCard)) {
        queried.add(evaluated.restoredReportId);
        void get().queryReportCard(workspaceId, evaluated.restoredReportId, {
          ...(hasRestoredCardFilters ? { filters: evaluated.restoredCardFilters } : {}),
          forceRefresh: evaluated.indexChanged,
          client: options.client,
        });
      }
      const visible = resolveVisibleStageCards(updatedSlice);
      for (const card of visible) {
        if (queried.size >= 6) break;
        if (queried.has(card.id) || !isQueryableCard(card) || card.status !== 'ready') continue;
        if (evaluated.indexChanged || card.subscribesTo) {
          queried.add(card.id);
          void get().queryReportCard(workspaceId, card.id, {
            forceRefresh: evaluated.indexChanged,
            client: options.client,
          });
        }
      }
    };

    const shouldProbeLiveIndex = options.probeLiveIndex === true
      || (options.probeLiveIndex !== false && options.refresh !== false);

    if (shouldProbeLiveIndex) {
      void get().probeWorkspaceStageIndex(workspaceId, {
        forceRefresh: true,
        client: options.client,
      }).then(
        (probeResult) => {
          if (replayGenerationByWorkspace.get(wsKey) !== replayGen) return;
          if (probeResult.ok) {
            get().applyCanvasViewReplay(workspaceId, replayContext, {
              ...options,
              probeLiveIndex: false,
            });
          } else {
            runReplayCardQueries();
          }
        },
        () => {
          if (replayGenerationByWorkspace.get(wsKey) !== replayGen) return;
          runReplayCardQueries();
        },
      );
    } else {
      runReplayCardQueries();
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
    const now = Date.now();
    const slice = get().getWorkspaceSlice(workspaceId);
    const evaluated = evaluateStageAction(slice, rawAction, options, now);

    const runFollowUp = (followUp: StageActionFollowUp) => {
      if (followUp.kind === 'query_report_card') {
        void get().queryReportCard(workspaceId, followUp.reportId, {
          filters: followUp.filters,
          forceRefresh: true,
          byAgent: true,
          client: options.client,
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
          client: options.client,
        });
      } else if (followUp.kind === 'switch_stage_view') {
        get().setActiveStageView(workspaceId, followUp.stageViewId, { byAgent: true });
      } else if (followUp.kind === 'focus_entity') {
        void get().setFocusedEntity(workspaceId, followUp.entity, {
          byAgent: true,
          refresh: followUp.refresh,
          debounceMs: 0,
          client: options.client,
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

  ingestSessionLogEvents(workspaceId, logText, options = {}) {
    const events = extractStageEventsFromSessionLog(logText);
    for (const evt of events) {
      get().applyStageAction(workspaceId, evt.rawAction, {
        registeredPackActions: options.registeredPackActions,
        sessionId: evt.sessionId ?? undefined,
        turnIndex: evt.turnIndex,
        seq: evt.seq,
        eventId: evt.id,
        autoRefresh: options.autoRefresh ?? false,
        client: options.client,
      });
    }
    return events;
  },

  recordCanvasHandoff(handoff) {
    set({
      lastCanvasHandoff: {
        ...handoff,
        at: Date.now(),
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
    inFlightIndexProbes.clear();
    replayGenerationByWorkspace.clear();
    dictQueryGenerationByWorkspace.clear();
    set({ byWorkspace: {}, lastCanvasHandoff: null });
  },
}));
