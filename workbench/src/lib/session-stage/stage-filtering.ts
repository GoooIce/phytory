/**
 * Pure card synthesis, stage-view / category filtering, subscription matching,
 * filter sanitization, and refresh-batch helpers for the Workspace Report Stage.
 */
import {
  extractGenerativeArtifactRefFromCard,
} from '../../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  canonicalizeReportFilters,
  type ReportFilterDef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { HydratedStageViewDef } from '../workspace-reports-client.ts';
import {
  MAX_ACTION_LOG,
  MAX_STAGE_VIEW_REVISIONS,
  asRecord,
  computeStageViewContentFingerprint,
  type StageActionLogEntry,
  type StageCategory,
  type StageViewHistoryEntry,
  type WorkspaceStageSlice,
} from './types.ts';

export function isIsolatedPanelCard(card: ReportStageCard): boolean {
  if (typeof card.isolatedPanelUrl === 'string' && card.isolatedPanelUrl.trim() !== '') {
    return true;
  }
  const mode = card.provenance?.mode;
  return mode === 'generative-artifact' || mode === 'isolated-panel' || mode === 'isolated_panel';
}

export function hasRenderedPayload(card: ReportStageCard): boolean {
  return Boolean(
    (Array.isArray(card.blocks) && card.blocks.length > 0)
    || card.chart
    || card.table,
  );
}

/** Check whether a card belongs to the selected stage category tab. */
export function cardMatchesStageCategory(card: ReportStageCard, category: StageCategory): boolean {
  if (category === 'overview') return true;
  if (category === 'views') {
    return card.kind === 'saved_view' || card.source === 'workspace_view' || card.kind === 'db_probe' || card.kind === 'workspace_progress';
  }
  if (category === 'artifacts') {
    return card.kind === 'artifact';
  }
  return true;
}

/** Resolve the active declared `StageViewDef`, or `null` when browsing a base category tab. */
export function resolveActiveStageView(slice: WorkspaceStageSlice): HydratedStageViewDef | null {
  if (!slice.activeStageViewId) return null;
  return slice.stageViews.find((view) => view.id === slice.activeStageViewId) ?? null;
}

/** Resolve active shared filter definitions (merging active view filters first, then workspace-level defs). */
export function resolveEffectiveSharedFilterDefs(slice: WorkspaceStageSlice): ReportFilterDef[] {
  const byKey = new Map<string, ReportFilterDef>();
  const activeView = resolveActiveStageView(slice);
  if (activeView) {
    for (const def of activeView.sharedFilters ?? []) {
      byKey.set(def.key, def);
    }
  }
  for (const def of slice.sharedFilterDefs ?? []) {
    if (!byKey.has(def.key)) byKey.set(def.key, def);
  }
  return [...byKey.values()];
}

/** Compute default shared filter values from a list of filter definitions. */
export function defaultSharedFilterValues(
  defs: readonly ReportFilterDef[],
): Record<string, ReportFilterValue> {
  const out: Record<string, ReportFilterValue> = {};
  for (const def of defs) {
    if (def.defaultValue !== undefined) {
      out[def.key] = def.defaultValue;
    }
  }
  return out;
}

/**
 * Resolve ordered visible cards for the active `StageViewDef` (if any) or base `StageCategory`,
 * applying per-view placement `span`/`order`/`hidden` overrides and always keeping pinned cards first.
 */
export function resolveVisibleStageCards(
  slice: WorkspaceStageSlice,
  cardsOverride?: readonly ReportStageCard[],
): ReportStageCard[] {
  const sourceCards = cardsOverride ?? slice.cards;
  const activeView = resolveActiveStageView(slice);
  const pinnedOrder = new Map(slice.pinnedReportIds.map((id, idx) => [id, idx]));

  if (!activeView) {
    const filtered = sourceCards.filter((card) => cardMatchesStageCategory(card, slice.category));
    return [...filtered].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) {
        const ai = pinnedOrder.get(a.id) ?? 999;
        const bi = pinnedOrder.get(b.id) ?? 999;
        if (ai !== bi) return ai - bi;
      }
      return 0;
    });
  }

  const placements = activeView.cards ?? [];
  const placementById = new Map(placements.map((p, idx) => [p.reportId, { ...p, idx }]));
  const hasExplicitPlacements = placements.length > 0;
  const hasTaggedCardsForView = sourceCards.some((c) => c.stageViewId === activeView.id);

  const visibleWithOrder: Array<{ card: ReportStageCard; order: number; origIdx: number }> = [];
  sourceCards.forEach((card, origIdx) => {
    const placement = placementById.get(card.id);
    if (placement?.hidden === true) return;
    const matchesByPlacement = Boolean(placement);
    const matchesByTag = card.stageViewId === activeView.id;
    const fallbackMatch = !hasExplicitPlacements && !hasTaggedCardsForView && (!card.stageViewId || card.stageViewId === activeView.id);
    if (!matchesByPlacement && !matchesByTag && !fallbackMatch) return;

    const effectiveCard: ReportStageCard = placement?.span
      ? { ...card, span: placement.span }
      : card;
    const order = placement?.order !== undefined
      ? placement.order
      : (placement ? placement.idx : 1000 + origIdx);
    visibleWithOrder.push({ card: effectiveCard, order, origIdx });
  });

  visibleWithOrder.sort((a, b) => {
    if (a.card.pinned !== b.card.pinned) return a.card.pinned ? -1 : 1;
    if (a.card.pinned && b.card.pinned) {
      const ai = pinnedOrder.get(a.card.id) ?? 999;
      const bi = pinnedOrder.get(b.card.id) ?? 999;
      if (ai !== bi) return ai - bi;
    }
    if (a.order !== b.order) return a.order - b.order;
    return a.origIdx - b.origIdx;
  });

  return visibleWithOrder.map((item) => item.card);
}

export function areFilterValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return canonicalizeReportFilters({ v: a ?? null }) === canonicalizeReportFilters({ v: b ?? null });
}

export function sanitizeSharedFilterPatchValue(val: unknown): ReportFilterValue | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (Array.isArray(val)) {
    const clean = val
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim());
    return clean.length > 0 ? clean : null;
  }
  const rec = asRecord(val);
  if (rec) {
    const hasMin = typeof rec.min === 'number' && Number.isFinite(rec.min);
    const hasMax = typeof rec.max === 'number' && Number.isFinite(rec.max);
    if (!hasMin && !hasMax) return null;
    return {
      ...(hasMin ? { min: rec.min as number } : {}),
      ...(hasMax ? { max: rec.max as number } : {}),
    };
  }
  return null;
}

export function applyViewRevisionToSlice(
  prev: WorkspaceStageSlice,
  incomingCard: ReportStageCard,
  options: {
    focusOnNew?: boolean;
    forceFocus?: boolean;
    pin?: boolean;
    eventId?: string;
    logEntry?: StageActionLogEntry;
  } = {},
): WorkspaceStageSlice {
  const viewId = incomingCard.viewId?.trim();
  const incomingArtifactId = extractGenerativeArtifactRefFromCard(incomingCard)?.artifactId ?? null;
  const fp = incomingCard.fingerprint ?? computeStageViewContentFingerprint(incomingCard);
  const existingIdx = prev.cards.findIndex((c) => {
    if (c.id === incomingCard.id) return true;
    if (viewId && c.viewId === viewId) return true;
    if (incomingArtifactId) {
      const existingArtifactId = extractGenerativeArtifactRefFromCard(c)?.artifactId;
      if (existingArtifactId && existingArtifactId === incomingArtifactId) return true;
    }
    return false;
  });
  const existingCard = existingIdx >= 0 ? prev.cards[existingIdx] : undefined;
  const existingPinned = prev.pinnedReportIds.includes(incomingCard.id)
    || (existingCard ? prev.pinnedReportIds.includes(existingCard.id) : false)
    || existingCard?.pinned === true;
  const shouldPin = options.pin === true || existingPinned;

  const finalCard: ReportStageCard = {
    ...incomingCard,
    ...(existingCard?.source === 'workspace_view' ? { source: 'workspace_view' } : {}),
    fingerprint: fp,
    pinned: shouldPin,
  };

  let nextCards: ReportStageCard[];
  if (existingIdx >= 0 && (viewId || incomingArtifactId)) {
    nextCards = [...prev.cards];
    nextCards[existingIdx] = finalCard;
  } else {
    const rest = prev.cards.filter((c) => c.id !== finalCard.id && (!viewId || c.viewId !== viewId));
    nextCards = [finalCard, ...rest];
  }

  const nextPinnedIds = shouldPin
    ? (prev.pinnedReportIds.includes(finalCard.id)
        ? prev.pinnedReportIds
        : [finalCard.id, ...prev.pinnedReportIds.filter((id) => !existingCard || id !== existingCard.id)])
    : prev.pinnedReportIds;

  let nextHistoryByViewId = prev.viewHistoryByViewId;
  const wasStreamingCard = Boolean(prev.streamingCardsById[finalCard.id]);
  const wasStreamingOnly = wasStreamingCard && (!viewId || !prev.viewHistoryByViewId[viewId]);
  if (viewId) {
    const prevEntry = prev.viewHistoryByViewId[viewId];
    const baseSnapshots = prevEntry
      ? prevEntry.snapshots.slice(0, prevEntry.currentIndex + 1)
      : existingCard && !wasStreamingOnly
        ? [{ ...existingCard, fingerprint: existingCard.fingerprint ?? computeStageViewContentFingerprint(existingCard) }]
        : [];
    const lastSnap = baseSnapshots[baseSnapshots.length - 1];
    let nextEntry: StageViewHistoryEntry;
    if (lastSnap && lastSnap.fingerprint === fp && lastSnap.title === finalCard.title) {
      const updatedSnapshots = [...(prevEntry ? prevEntry.snapshots : baseSnapshots)];
      const targetIdx = prevEntry ? prevEntry.currentIndex : updatedSnapshots.length - 1;
      updatedSnapshots[targetIdx] = finalCard;
      nextEntry = {
        viewId,
        snapshots: updatedSnapshots,
        currentIndex: targetIdx,
      };
    } else {
      const nextSnapshots = [...baseSnapshots, finalCard].slice(-MAX_STAGE_VIEW_REVISIONS);
      nextEntry = {
        viewId,
        snapshots: nextSnapshots,
        currentIndex: nextSnapshots.length - 1,
      };
    }
    nextHistoryByViewId = {
      ...prev.viewHistoryByViewId,
      [viewId]: nextEntry,
    };
  }

  let nextStreamingCardsById = prev.streamingCardsById;
  if (wasStreamingCard) {
    const copy = { ...prev.streamingCardsById };
    delete copy[finalCard.id];
    nextStreamingCardsById = copy;
  }

  const shouldFocus = options.forceFocus === true || ((existingIdx < 0 || wasStreamingOnly) && options.focusOnNew === true);
  const hiddenByTab = !cardMatchesStageCategory(finalCard, prev.category);

  return {
    ...prev,
    cards: nextCards,
    pinnedReportIds: nextPinnedIds,
    viewHistoryByViewId: nextHistoryByViewId,
    streamingCardsById: nextStreamingCardsById,
    ...(shouldFocus ? { focusedReportId: finalCard.id } : {}),
    ...(shouldFocus && hiddenByTab ? { category: 'overview' as const } : {}),
    ...(options.logEntry ? { actionLog: [...prev.actionLog, options.logEntry].slice(-MAX_ACTION_LOG) } : {}),
    ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
  };
}

export function mergeCardsPreservingState(
  incoming: readonly ReportStageCard[],
  prevSlice: WorkspaceStageSlice,
  options: { sessionId?: string | null; switchedSession?: boolean } = {},
): ReportStageCard[] {
  const pinnedSet = options.switchedSession ? new Set<string>() : new Set(prevSlice.pinnedReportIds);
  const incomingIds = new Set(incoming.map((c) => c.id));
  const mergedIncoming = incoming.map((card) => {
    const existing = options.switchedSession
      ? undefined
      : prevSlice.cards.find((c) => c.id === card.id || (card.viewId && c.viewId === card.viewId));
    const viewHistory = !options.switchedSession && card.viewId ? prevSlice.viewHistoryByViewId[card.viewId] : undefined;
    const isStreamingCard = !options.switchedSession && Boolean(prevSlice.streamingCardsById[card.id] || (existing && prevSlice.streamingCardsById[existing.id]));
    const baseCard = (viewHistory || isStreamingCard) && existing ? existing : card;
    const activeFilters = baseCard.activeFilters ?? existing?.activeFilters;
    return {
      ...baseCard,
      pinned: pinnedSet.has(baseCard.id) || baseCard.pinned === true,
      ...(activeFilters ? { activeFilters } : {}),
    };
  });
  if (options.switchedSession) {
    return mergedIncoming;
  }
  const targetSessionId = typeof options.sessionId === 'string' && options.sessionId.trim()
    ? options.sessionId.trim()
    : null;
  // Keep live in-session emitted artifact cards belonging to the active session that haven't flushed to host `/list` yet
  const liveOnlyArtifacts = prevSlice.cards.filter((card) => {
    if (!((card.kind === 'artifact' || Boolean(card.viewId)) && card.source === 'session_artifact')) {
      return false;
    }
    if (incomingIds.has(card.id)) return false;
    const cardSid = typeof card.provenance?.sessionId === 'string' && card.provenance.sessionId.trim()
      ? card.provenance.sessionId.trim()
      : null;
    if (targetSessionId) {
      return cardSid === null || cardSid === targetSessionId;
    }
    return cardSid === null;
  });
  return [...liveOnlyArtifacts, ...mergedIncoming];
}
