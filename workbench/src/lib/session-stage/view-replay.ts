/**
 * Pure Canvas-to-Session view replay evaluation, degraded-filter diffing,
 * and replay banner construction helpers.
 */
import {
  BASE_STAGE_VIEWS,
  validateCanvasReplayContext,
  validateReportFilterValues,
  type CanvasReplayContext,
  type FocusedEntityRef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  nextStageId,
  type ApplyCanvasViewReplayOptions,
  type ApplyCanvasViewReplayResult,
  type PendingCanvasViewReplay,
  type SelectedVariableRef,
  type StageCategory,
  type StageViewReplayBanner,
  type ViewReplayStatus,
  type WorkspaceStageSlice,
} from './types.ts';
import { resolveEffectiveSharedFilterDefs } from './stage-filtering.ts';

export interface PendingCanvasViewReplayState {
  optimisticShared: Record<string, ReportFilterValue>;
  pendingViewReplay: PendingCanvasViewReplay;
  result: ApplyCanvasViewReplayResult;
}

export interface EvaluatedCanvasViewReplay {
  status: ViewReplayStatus;
  banner: StageViewReplayBanner | null;
  resolvedViewId: string | null;
  resolvedCategory: StageCategory;
  restoredReportId: string | null;
  targetCard: ReportStageCard | null;
  restoredSharedFilters: Record<string, ReportFilterValue>;
  restoredCardFilters: Record<string, ReportFilterValue>;
  nextExcludeSemanticMissing: boolean;
  nextFocusedEntity: FocusedEntityRef | null;
  nextSelectedVariable: SelectedVariableRef | null;
  indexChanged: boolean;
  result: ApplyCanvasViewReplayResult;
}

export function normalizeCanvasReplayContext(
  rawReplayContext: CanvasReplayContext,
): CanvasReplayContext {
  const validated = validateCanvasReplayContext(rawReplayContext);
  return validated.ok ? validated.context : rawReplayContext;
}

export function hasWorkspaceReplayMetadata(slice: WorkspaceStageSlice): boolean {
  return Boolean(
    slice.loadedOnce
    || slice.cards.length > 0
    || slice.stageViews.length > 0
    || slice.sharedFilterDefs.length > 0
    || slice.analysisIndexFingerprint !== null
    || slice.analysisIndexes.length > 0,
  );
}

export function buildPendingCanvasViewReplayState(
  replayContext: CanvasReplayContext,
  options: ApplyCanvasViewReplayOptions,
  now: number,
): PendingCanvasViewReplayState {
  const optimisticShared: Record<string, ReportFilterValue> = {};
  for (const [k, v] of Object.entries(replayContext.sharedFilters ?? {})) {
    if (v !== null && v !== undefined) optimisticShared[k] = v;
  }
  const pendingViewReplay: PendingCanvasViewReplay = {
    sourceNodeId: options.sourceNodeId,
    ...(options.sourceNodeTitle ? { sourceNodeTitle: options.sourceNodeTitle } : {}),
    replayContext,
    ...(options.refresh !== undefined ? { refresh: options.refresh } : {}),
    requestedAt: now,
  };
  return {
    optimisticShared,
    pendingViewReplay,
    result: {
      status: 'pending',
      banner: null,
      restoredStageViewId: null,
      restoredCategory: 'overview',
      restoredReportId: null,
      restoredSharedFilters: optimisticShared,
      restoredCardFilters: {},
    },
  };
}

/**
 * Evaluate a `CanvasReplayContext` against the current `WorkspaceStageSlice`,
 * computing restored view/category, validated shared & card filters, index
 * fingerprint drift, degraded-filter diffs, and any user-facing replay banner.
 */
export function evaluateCanvasViewReplay(
  prevSlice: WorkspaceStageSlice,
  replayContext: CanvasReplayContext,
  options: ApplyCanvasViewReplayOptions,
  now: number,
): EvaluatedCanvasViewReplay {
  // 1. Resolve stage view or category tab
  let resolvedViewId: string | null = null;
  let resolvedCategory: StageCategory = 'overview';
  let missingStageViewId: string | undefined;

  if (replayContext.stageViewId) {
    const requestedView = replayContext.stageViewId;
    if ((BASE_STAGE_VIEWS as readonly string[]).includes(requestedView)) {
      resolvedViewId = null;
      resolvedCategory = requestedView as StageCategory;
    } else if (requestedView.startsWith('pack:')) {
      const packId = requestedView.slice(5);
      if (prevSlice.cards.some((card) => card.packId === packId)) {
        resolvedViewId = null;
        resolvedCategory = requestedView as StageCategory;
      } else {
        missingStageViewId = requestedView;
        resolvedViewId = null;
        resolvedCategory = 'overview';
      }
    } else {
      const matchedView = prevSlice.stageViews.find((view) => view.id === requestedView);
      if (matchedView) {
        resolvedViewId = matchedView.id;
        resolvedCategory = 'overview';
      } else {
        missingStageViewId = requestedView;
        resolvedViewId = null;
        resolvedCategory = 'overview';
      }
    }
  }

  // 2. Validate and restore shared filters against active definitions
  const effectiveSharedDefs = resolveEffectiveSharedFilterDefs({
    ...prevSlice,
    activeStageViewId: resolvedViewId,
  });
  const restoredSharedFilters: Record<string, ReportFilterValue> = {};
  const droppedSharedFilterKeys: string[] = [];
  const invalidFilterReasons: string[] = [];

  for (const [key, val] of Object.entries(replayContext.sharedFilters ?? {})) {
    if (val === null || val === undefined) continue;
    const def = effectiveSharedDefs.find((item) => item.key === key);
    if (!def) {
      droppedSharedFilterKeys.push(key);
      continue;
    }
    const checked = validateReportFilterValues([def], { [key]: val });
    if (checked.ok && Object.prototype.hasOwnProperty.call(checked.values, key)) {
      restoredSharedFilters[key] = checked.values[key];
    } else {
      droppedSharedFilterKeys.push(key);
      invalidFilterReasons.push(
        `${def.label || key} (${key}): ${checked.ok ? '取值已不在当前可选范围内' : checked.error}`,
      );
    }
  }

  // 3. Restore semantic missing code toggle & focused entity / variable
  const nextExcludeSemanticMissing = typeof replayContext.excludeSemanticMissing === 'boolean'
    ? replayContext.excludeSemanticMissing
    : prevSlice.excludeSemanticMissingDefault;
  const nextFocusedEntity = replayContext.focusedEntity !== undefined
    ? replayContext.focusedEntity
    : null;
  let nextSelectedVariable: SelectedVariableRef | null = null;
  if (nextFocusedEntity?.key === 'variable' && prevSlice.variableDictionary) {
    const matchedVar = prevSlice.variableDictionary.variables.find(
      (entry) => entry.name === nextFocusedEntity.value,
    );
    if (matchedVar) {
      nextSelectedVariable = {
        name: matchedVar.name,
        label: matchedVar.label,
        ...(matchedVar.group ? { group: matchedVar.group } : {}),
        ...(matchedVar.missingCodes
          ? { missingCodes: matchedVar.missingCodes.map((code) => code.code) }
          : {}),
      };
    }
  }

  // 4. Validate and restore target report card & card-level filters
  let targetCard: ReportStageCard | null = null;
  let missingReportId: string | undefined;
  let restoredReportId: string | null = null;
  const restoredCardFilters: Record<string, ReportFilterValue> = {};
  const droppedCardFilterKeys: string[] = [];

  if (replayContext.reportId) {
    targetCard = prevSlice.cards.find((card) => card.id === replayContext.reportId) ?? null;
    if (!targetCard) {
      missingReportId = replayContext.reportId;
      restoredReportId = null;
    } else {
      restoredReportId = targetCard.id;
      const cardDefs = Array.isArray(targetCard.filters) ? targetCard.filters : [];
      const subscribedSharedSet = new Set(targetCard.subscribesTo?.sharedFilters ?? []);
      const replaySharedMap = replayContext.sharedFilters ?? {};
      for (const [key, val] of Object.entries(replayContext.cardFilters ?? {})) {
        if (val === null || val === undefined) continue;
        const def = cardDefs.find((item) => item.key === key);
        if (!def) {
          if (
            subscribedSharedSet.has(key)
            && Object.prototype.hasOwnProperty.call(replaySharedMap, key)
          ) {
            continue;
          }
          droppedCardFilterKeys.push(key);
          continue;
        }
        const checked = validateReportFilterValues([def], { [key]: val });
        if (checked.ok && Object.prototype.hasOwnProperty.call(checked.values, key)) {
          restoredCardFilters[key] = checked.values[key];
        } else {
          droppedCardFilterKeys.push(key);
          invalidFilterReasons.push(
            `${targetCard.title} · ${def.label || key} (${key}): ${checked.ok ? '取值已失效' : checked.error}`,
          );
        }
      }
    }
  }

  // 5. Compare Analysis Index fingerprint
  const snapshotIndexFingerprint = replayContext.analysisIndexFingerprint ?? undefined;
  const currentIndexFingerprint = (
    (targetCard?.analysisIndexId
      ? prevSlice.analysisIndexes.find((idx) => idx.id === targetCard!.analysisIndexId)?.effectiveFingerprint
      : undefined)
    ?? prevSlice.analysisIndexFingerprint
    ?? prevSlice.analysisIndexes[0]?.effectiveFingerprint
    ?? targetCard?.analysisIndexFingerprint
    ?? null
  );
  const indexChanged = Boolean(
    snapshotIndexFingerprint
    && (
      (currentIndexFingerprint !== null && snapshotIndexFingerprint !== currentIndexFingerprint)
      || (currentIndexFingerprint === null && prevSlice.loadedOnce)
    ),
  );

  const hasDegradation = Boolean(
    missingStageViewId
    || missingReportId
    || droppedSharedFilterKeys.length > 0
    || droppedCardFilterKeys.length > 0
    || invalidFilterReasons.length > 0,
  );

  const restoredSummary: string[] = [];
  if (resolvedViewId) {
    const viewTitle = prevSlice.stageViews.find((v) => v.id === resolvedViewId)?.title ?? resolvedViewId;
    restoredSummary.push(`视角：${viewTitle}`);
  } else {
    restoredSummary.push(`分类：${resolvedCategory}`);
  }
  if (Object.keys(restoredSharedFilters).length > 0) {
    restoredSummary.push(`已恢复 ${Object.keys(restoredSharedFilters).length} 项共享筛选`);
  }
  if (nextFocusedEntity) {
    restoredSummary.push(`聚焦实体：${nextFocusedEntity.label ?? `${nextFocusedEntity.key}=${nextFocusedEntity.value}`}`);
  }
  if (restoredReportId && targetCard) {
    restoredSummary.push(`聚焦报表：${targetCard.title}`);
  }

  const status: ViewReplayStatus = hasDegradation
    ? 'degraded'
    : indexChanged
      ? 'index_changed'
      : 'exact';

  const banner: StageViewReplayBanner | null = status === 'exact'
    ? null
    : {
        id: nextStageId('view-replay'),
        status,
        sourceNodeId: options.sourceNodeId,
        ...(options.sourceNodeTitle ? { sourceNodeTitle: options.sourceNodeTitle } : {}),
        ...(snapshotIndexFingerprint ? { snapshotIndexFingerprint } : {}),
        currentIndexFingerprint,
        indexChanged,
        ...(missingStageViewId ? { missingStageViewId } : {}),
        ...(missingReportId ? { missingReportId } : {}),
        droppedSharedFilterKeys,
        droppedCardFilterKeys,
        invalidFilterReasons,
        restoredSummary,
        appliedAt: now,
      };

  return {
    status,
    banner,
    resolvedViewId,
    resolvedCategory,
    restoredReportId,
    targetCard,
    restoredSharedFilters,
    restoredCardFilters,
    nextExcludeSemanticMissing,
    nextFocusedEntity,
    nextSelectedVariable,
    indexChanged,
    result: {
      status,
      banner,
      restoredStageViewId: resolvedViewId,
      restoredCategory: resolvedCategory,
      restoredReportId,
      restoredSharedFilters,
      restoredCardFilters,
    },
  };
}
