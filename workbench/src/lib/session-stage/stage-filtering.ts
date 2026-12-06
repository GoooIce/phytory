/**
 * Pure card synthesis, stage-view / category filtering, subscription matching,
 * filter sanitization, and refresh-batch helpers for the Workspace Report Stage.
 */
import {
  canonicalizeReportFilters,
  normalizeReportStageCard,
  type DomainReportPresetDef,
  type ReportFilterDef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { getDomainReportPresets } from '../domain-extensions.ts';
import type { HydratedStageViewDef } from '../workspace-reports-client.ts';
import {
  asRecord,
  type StageCategory,
  type StageRefreshChange,
  type WorkspaceStageSlice,
} from './types.ts';

/** Convert a registered `DomainReportPresetDef` into a normalized placeholder card for instant/SSR rendering. */
export function synthesizeCardFromDomainPreset(
  preset: DomainReportPresetDef & { packId?: string },
): ReportStageCard | null {
  return normalizeReportStageCard({
    id: preset.id,
    kind: 'preset',
    title: preset.title,
    ...(preset.description ? { description: preset.description } : {}),
    badge: preset.badge || (preset.packId ? `预设报表 · ${preset.packId}` : '预设报表'),
    source: 'domain_pack',
    ...(preset.packId ? { packId: preset.packId } : {}),
    ...(preset.span ? { span: preset.span } : {}),
    ...(preset.stageViewId ? { stageViewId: preset.stageViewId } : {}),
    ...(preset.subscribesTo ? { subscribesTo: preset.subscribesTo } : {}),
    status: 'ready',
    stale: false,
    filters: preset.filters,
    ...(preset.isolatedPanelUrl ? { isolatedPanelUrl: preset.isolatedPanelUrl } : {}),
    provenance: {
      mode: preset.mode,
      ...(preset.endpoint ? { endpoint: preset.endpoint } : {}),
      ...(preset.workspaceSignals ? { workspaceSignals: preset.workspaceSignals } : {}),
    },
  });
}

export function isIsolatedPanelCard(card: ReportStageCard): boolean {
  if (typeof card.isolatedPanelUrl === 'string' && card.isolatedPanelUrl.trim() !== '') {
    return true;
  }
  const mode = card.provenance?.mode;
  return mode === 'isolated-panel' || mode === 'isolated_panel';
}

export function isQueryablePresetCard(card: ReportStageCard): boolean {
  return card.kind === 'preset' && !isIsolatedPanelCard(card);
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
  if (category === 'presets') {
    return card.kind === 'preset' || card.kind === 'db_probe' || card.kind === 'workspace_progress';
  }
  if (category === 'artifacts') {
    return card.kind === 'artifact';
  }
  if (category.startsWith('pack:')) {
    const packId = category.slice(5);
    return card.packId === packId;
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

/**
 * Determine whether a visible card explicitly subscribes to a stage parameter change
 * and is eligible for automatic read-only linked refresh (ready, queryable, non-stale).
 */
export function cardSubscribesToChange(
  card: ReportStageCard,
  change: StageRefreshChange,
): boolean {
  if (!isQueryablePresetCard(card) || card.status !== 'ready' || card.stale) {
    return false;
  }
  const sub = card.subscribesTo;
  if (!sub) return false;

  if (change.kind === 'shared_filter') {
    const subKeys = sub.sharedFilters ?? [];
    if (subKeys.length === 0 || change.keys.length === 0) return false;
    return change.keys.some((k) => subKeys.includes(k));
  }
  if (change.kind === 'semantic_missing') {
    if (sub.respectsSemanticMissing === false) return false;
    return sub.respectsSemanticMissing === true
      || (Array.isArray(sub.missingCodeColumns) && sub.missingCodeColumns.length > 0);
  }
  if (change.kind === 'focus_entity') {
    if (sub.focusEntity !== true) return false;
    if (!sub.focusEntityKey || !change.key) return true;
    return sub.focusEntityKey === change.key;
  }
  if (change.kind === 'reset') {
    const subKeys = sub.sharedFilters ?? [];
    if (change.keys.some((k) => subKeys.includes(k))) return true;
    if (
      change.includeSemanticMissing
      && sub.respectsSemanticMissing !== false
      && (sub.respectsSemanticMissing === true || (Array.isArray(sub.missingCodeColumns) && sub.missingCodeColumns.length > 0))
    ) {
      return true;
    }
    if (change.includeFocusEntity && sub.focusEntity === true) {
      if (!sub.focusEntityKey || !change.focusEntityKey) return true;
      return sub.focusEntityKey === change.focusEntityKey;
    }
    return false;
  }
  return false;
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

export function mergeCardsPreservingState(
  incoming: readonly ReportStageCard[],
  prevSlice: WorkspaceStageSlice,
): ReportStageCard[] {
  const pinnedSet = new Set(prevSlice.pinnedReportIds);
  const incomingIds = new Set(incoming.map((c) => c.id));
  const mergedIncoming = incoming.map((card) => {
    const existing = prevSlice.cards.find((c) => c.id === card.id);
    const activeFilters = prevSlice.filtersByReportId[card.id] ?? card.activeFilters ?? existing?.activeFilters;
    return {
      ...card,
      pinned: pinnedSet.has(card.id) || card.pinned === true,
      ...(activeFilters ? { activeFilters } : {}),
    };
  });
  // Keep live in-session emitted artifact cards that haven't been flushed to host `/list` yet
  const liveOnlyArtifacts = prevSlice.cards.filter(
    (card) => card.kind === 'artifact' && card.source === 'session_artifact' && !incomingIds.has(card.id),
  );
  return [...liveOnlyArtifacts, ...mergedIncoming];
}

export function resolveFilterDefsForReport(
  slice: WorkspaceStageSlice,
  reportId: string,
): ReportFilterDef[] | undefined {
  const fromCard = slice.cards.find((c) => c.id === reportId)?.filters;
  if (Array.isArray(fromCard)) return fromCard;
  const fromDomainPreset = getDomainReportPresets().find((p) => p.id === reportId)?.filters;
  if (Array.isArray(fromDomainPreset)) return fromDomainPreset;
  return undefined;
}

export interface PendingRefreshBatch {
  timer: ReturnType<typeof setTimeout> | null;
  keys: Set<string>;
  semanticMissingChanged: boolean;
  focusedEntityChanged: boolean;
  focusEntityKeys: Set<string>;
  anyFocusEntityKey: boolean;
  waiters: Array<{
    resolve: (ids: string[]) => void;
    reject: (err: unknown) => void;
  }>;
}

export function createPendingRefreshBatch(): PendingRefreshBatch {
  return {
    timer: null,
    keys: new Set<string>(),
    semanticMissingChanged: false,
    focusedEntityChanged: false,
    focusEntityKeys: new Set<string>(),
    anyFocusEntityKey: false,
    waiters: [],
  };
}

export function mergeStageRefreshChange(batch: PendingRefreshBatch, change: StageRefreshChange): void {
  if (change.kind === 'shared_filter') {
    for (const k of change.keys) batch.keys.add(k);
  } else if (change.kind === 'semantic_missing') {
    batch.semanticMissingChanged = true;
  } else if (change.kind === 'focus_entity') {
    batch.focusedEntityChanged = true;
    if (change.key) {
      batch.focusEntityKeys.add(change.key);
    } else {
      batch.anyFocusEntityKey = true;
    }
  } else if (change.kind === 'reset') {
    for (const k of change.keys) batch.keys.add(k);
    if (change.includeSemanticMissing) batch.semanticMissingChanged = true;
    if (change.includeFocusEntity) {
      batch.focusedEntityChanged = true;
      if (change.focusEntityKey) {
        batch.focusEntityKeys.add(change.focusEntityKey);
      } else {
        batch.anyFocusEntityKey = true;
      }
    }
  }
}

export function cardMatchesRefreshBatch(card: ReportStageCard, batch: PendingRefreshBatch): boolean {
  if (batch.keys.size > 0 && cardSubscribesToChange(card, { kind: 'shared_filter', keys: [...batch.keys] })) {
    return true;
  }
  if (batch.semanticMissingChanged && cardSubscribesToChange(card, { kind: 'semantic_missing' })) {
    return true;
  }
  if (batch.focusedEntityChanged) {
    if (batch.anyFocusEntityKey && cardSubscribesToChange(card, { kind: 'focus_entity', key: null })) {
      return true;
    }
    for (const key of batch.focusEntityKeys) {
      if (cardSubscribesToChange(card, { kind: 'focus_entity', key })) {
        return true;
      }
    }
  }
  return false;
}
