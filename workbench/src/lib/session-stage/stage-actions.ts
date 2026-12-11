/**
 * Stage Action envelope unwrapping, session log extraction, human-readable summaries,
 * and pure state-transition evaluation for read-only Stage Actions (ADR-0016).
 */
import {
  BASE_STAGE_VIEWS,
  STAGE_ACTION_TOOL_NAME,
  buildComposedReportArtifactCard,
  extractSessionStageOutputs,
  normalizeChartToComposedReportAction,
  unwrapStageActionEnvelope,
  validateStageAction,
  type FocusedEntityRef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { getDomainStageActions } from '../domain-extensions.ts';
import {
  MAX_ACTION_LOG,
  MAX_FALLBACK_NOTICES,
  asRecord,
  formatFilterDisplayValue,
  nextStageId,
  peekNextStageSeq,
  type ApplyStageActionOptions,
  type ApplyStageActionResult,
  type ExtractedSessionStageEvent,
  type PackStageActionEnvelope,
  type StageActionLogEntry,
  type WorkspaceStageSlice,
} from './types.ts';
import {
  cardMatchesStageCategory,
  hasRenderedPayload,
  isQueryablePresetCard,
  resolveEffectiveSharedFilterDefs,
  resolveFilterDefsForReport,
} from './stage-filtering.ts';

export { normalizeChartToComposedReportAction, unwrapStageActionEnvelope };

export function summarizeStageAction(
  actionName: string,
  details: {
    reportId?: string;
    title?: string;
    pinned?: boolean;
    filters?: Record<string, unknown>;
    stageViewId?: string;
    stageViewTitle?: string;
    entity?: FocusedEntityRef | null;
    excludeSemanticMissing?: boolean;
  },
): string {
  switch (actionName) {
    case 'focus_report':
      return `聚焦报表「${details.title || details.reportId || ''}」`;
    case 'pin_report':
      return `${details.pinned === false ? '取消置顶' : '置顶'}报表「${details.title || details.reportId || ''}」`;
    case 'set_report_filters': {
      const pairs = Object.entries(details.filters ?? {})
        .slice(0, 3)
        .map(([k, v]) => `${k}=${formatFilterDisplayValue(v)}`)
        .join(', ');
      return `更新报表「${details.title || details.reportId || ''}」筛选${pairs ? `（${pairs}）` : ''}`;
    }
    case 'set_shared_filters': {
      const parts = Object.entries(details.filters ?? {})
        .slice(0, 3)
        .map(([k, v]) => `${k}=${v === null ? '重置' : formatFilterDisplayValue(v)}`);
      if (typeof details.excludeSemanticMissing === 'boolean') {
        parts.push(details.excludeSemanticMissing ? '排除语义缺失码' : '含原始缺失码');
      }
      return `更新共享筛选${parts.length > 0 ? `（${parts.join(' · ')}）` : ''}`;
    }
    case 'switch_stage_view':
      return `切换视角「${details.stageViewTitle || details.stageViewId || ''}」`;
    case 'focus_entity':
      return details.entity
        ? `聚焦实体「${details.entity.label || `${details.entity.key}=${details.entity.value}`}」`
        : '清除当前聚焦实体';
    case 'emit_composed_report':
      return `推送会话产物「${details.title || details.reportId || '组合报表'}」`;
    default:
      return `执行领域舞台动作 ${actionName}`;
  }
}

/**
 * Deterministically parse a `dsh` JSONL session log via the shared protocol decoder to extract
 * both `analysis-chart/1` artifacts and `stage-action/1` tool results with per-turn attribution.
 */
export function extractStageEventsFromSessionLog(
  eventsOrLogText: string | ReadonlyArray<Record<string, unknown>>,
  options?: { sessionId?: string | null },
): ExtractedSessionStageEvent[] {
  const decoded = extractSessionStageOutputs(eventsOrLogText, options);
  return decoded.map((evt) => {
    if (evt.kind === 'analysis_chart') {
      return {
        id: evt.id,
        kind: 'analysis_chart',
        sessionId: evt.sessionId,
        turnIndex: evt.turnIndex,
        seq: evt.seq,
        toolName: evt.toolName,
        rawAction: evt.rawAction,
        summary: `推送图表「${evt.title || '统计图表'}」`,
        ...(evt.reportId ? { reportId: evt.reportId } : {}),
      };
    }

    return {
      id: evt.id,
      kind: 'stage_action',
      action: evt.action,
      sessionId: evt.sessionId,
      turnIndex: evt.turnIndex,
      seq: evt.seq,
      toolName: evt.toolName,
      rawAction: evt.rawAction,
      summary: summarizeStageAction(evt.action, {
        reportId: evt.reportId,
        title: evt.title,
        pinned: typeof evt.rawAction.pinned === 'boolean' ? evt.rawAction.pinned : undefined,
        filters: asRecord(evt.rawAction.filters) ?? undefined,
        stageViewId: evt.stageViewId,
        entity: evt.focusedEntity,
        excludeSemanticMissing: typeof evt.rawAction.excludeSemanticMissing === 'boolean'
          ? evt.rawAction.excludeSemanticMissing
          : undefined,
      }),
      ...(evt.reportId ? { reportId: evt.reportId } : {}),
      ...(evt.stageViewId ? { stageViewId: evt.stageViewId } : {}),
      ...(evt.focusedEntity !== undefined ? { focusedEntity: evt.focusedEntity } : {}),
    };
  });
}

export type StageActionFollowUp =
  | {
      kind: 'query_report_card';
      reportId: string;
      filters: Record<string, ReportFilterValue>;
    }
  | {
      kind: 'set_shared_filters';
      filters: Record<string, ReportFilterValue | null | undefined>;
      replace: boolean;
      excludeSemanticMissing?: boolean;
      refresh: boolean;
      deferRefresh?: boolean;
    }
  | {
      kind: 'switch_stage_view';
      stageViewId: string;
    }
  | {
      kind: 'focus_entity';
      entity: FocusedEntityRef | null;
      refresh: boolean;
      deferRefresh?: boolean;
    };

export interface EvaluatedStageAction {
  result: ApplyStageActionResult;
  applySlice?: (prev: WorkspaceStageSlice) => WorkspaceStageSlice;
  runFollowUpBeforeSlice?: boolean;
  followUp?: StageActionFollowUp;
}

/**
 * Pure fail-closed Stage Action validator & reducer.
 * Returns the deterministic result, slice updater, and any read-only follow-up store operation.
 */
export function evaluateStageAction(
  slice: WorkspaceStageSlice,
  rawAction: unknown,
  options: ApplyStageActionOptions,
  now: number,
): EvaluatedStageAction {
  if (options.eventId && slice.appliedEventIds[options.eventId]) {
    const existing = slice.actionLog.find((entry) => entry.id === options.eventId);
    return {
      result: {
        applied: existing?.applied ?? true,
        duplicate: true,
        action: existing?.action,
        reportId: existing?.reportId,
        logEntry: existing ?? {
          id: options.eventId,
          action: 'duplicate',
          applied: true,
          summary: '已处理过该舞台动作',
          at: now,
        },
      },
    };
  }

  // Allow direct `analysis-chart/1` chart payloads to normalize into `emit_composed_report`
  const rawRec = asRecord(rawAction);
  const candidate = rawRec?.schema_version === 'analysis-chart/1'
    ? normalizeChartToComposedReportAction(rawRec, { sessionId: options.sessionId, seq: options.seq })
    : unwrapStageActionEnvelope(rawAction);

  const registeredPackActions = options.registeredPackActions ?? getDomainStageActions();
  const candRec = asRecord(candidate);
  const targetReportIdForFilter = candRec?.action === 'set_report_filters' && typeof candRec.reportId === 'string'
    ? candRec.reportId.trim()
    : undefined;
  const filterDefs = targetReportIdForFilter
    ? resolveFilterDefsForReport(slice, targetReportIdForFilter)
    : undefined;
  const sharedFilterDefs = candRec?.action === 'set_shared_filters'
    ? resolveEffectiveSharedFilterDefs(slice)
    : undefined;

  const checked = validateStageAction(candidate, {
    registeredPackActions,
    ...(filterDefs ? { filterDefs } : {}),
    ...(sharedFilterDefs && sharedFilterDefs.length > 0 ? { sharedFilterDefs } : {}),
  });

  if (!checked.ok) {
    const actionLabel = typeof rawRec?.action === 'string' ? rawRec.action.trim() : 'unknown';
    const fallbackNotice = `舞台动作未通过只读安全校验（已降级为普通消息提示）：${checked.error}`;
    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-fail'),
      action: actionLabel || 'invalid',
      applied: false,
      summary: `已拦截非法舞台动作（${actionLabel || 'unknown'}）`,
      fallbackNotice,
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
    };
    return {
      result: { applied: false, action: actionLabel, fallbackNotice, logEntry },
      applySlice: (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        fallbackNotices: [
          ...prev.fallbackNotices,
          { id: logEntry.id, message: fallbackNotice, action: actionLabel, at: now },
        ].slice(-MAX_FALLBACK_NOTICES),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      }),
    };
  }

  const validated = checked.action;

  // Narrow namespaced domain-pack action (`<packId>:<actionName>`) first so TypeScript
  // narrows the remaining 4 discriminated base action variants cleanly.
  if ('packId' in validated) {
    const actionDef = registeredPackActions.find((def) => def.name === validated.action);
    const resolvedReportId = validated.reportId ?? actionDef?.targetReportId;
    const envelopeId = options.eventId ?? nextStageId('stage-pack');
    const envelope: PackStageActionEnvelope = {
      id: envelopeId,
      packId: validated.packId,
      action: validated.action,
      actionName: validated.actionName,
      ...(resolvedReportId ? { reportId: resolvedReportId } : {}),
      params: validated.params,
      receivedAt: now,
    };
    const logEntry: StageActionLogEntry = {
      id: envelopeId,
      action: validated.action,
      packId: validated.packId,
      ...(resolvedReportId ? { reportId: resolvedReportId } : {}),
      applied: true,
      summary: actionDef?.title
        ? `${actionDef.title}（${validated.action}）`
        : summarizeStageAction(validated.action, { reportId: resolvedReportId }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
      params: validated.params,
    };
    return {
      result: {
        applied: true,
        action: validated.action,
        packId: validated.packId,
        ...(resolvedReportId ? { reportId: resolvedReportId } : {}),
        logEntry,
      },
      applySlice: (prev) => ({
        ...prev,
        packActionByPackId: { ...prev.packActionByPackId, [validated.packId]: envelope },
        ...(resolvedReportId
          ? { packActionByReportId: { ...prev.packActionByReportId, [resolvedReportId]: envelope } }
          : {}),
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      }),
    };
  }

  if (validated.action === 'focus_report') {
    const targetCard = slice.cards.find((c) => c.id === validated.reportId);
    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-focus'),
      action: validated.action,
      reportId: validated.reportId,
      applied: true,
      summary: summarizeStageAction(validated.action, {
        reportId: validated.reportId,
        title: targetCard?.title,
      }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
    };
    return {
      result: {
        applied: true,
        action: validated.action,
        reportId: validated.reportId,
        logEntry,
      },
      applySlice: (prev) => {
        const card = prev.cards.find((c) => c.id === validated.reportId);
        const hiddenByTab = card ? !cardMatchesStageCategory(card, prev.category) : prev.category !== 'overview';
        const shouldQueueFocusRefresh = options.deferQueries === true
          && Boolean(card && isQueryablePresetCard(card) && (card.stale || !hasRenderedPayload(card)));
        const nextPendingIds = shouldQueueFocusRefresh && !prev.pendingRefreshReportIds.includes(validated.reportId)
          ? [...prev.pendingRefreshReportIds, validated.reportId]
          : prev.pendingRefreshReportIds;
        return {
          ...prev,
          focusedReportId: validated.reportId,
          ...(hiddenByTab ? { category: 'overview' as const } : {}),
          ...(shouldQueueFocusRefresh
            ? {
                pendingRefresh: true,
                pendingRefreshReportIds: nextPendingIds,
              }
            : {}),
          actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
          ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
        };
      },
    };
  }

  if (validated.action === 'pin_report') {
    const targetCard = slice.cards.find((c) => c.id === validated.reportId);
    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-pin'),
      action: validated.action,
      reportId: validated.reportId,
      applied: true,
      summary: summarizeStageAction(validated.action, {
        reportId: validated.reportId,
        title: targetCard?.title,
        pinned: validated.pinned,
      }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
    };
    return {
      result: {
        applied: true,
        action: validated.action,
        reportId: validated.reportId,
        logEntry,
      },
      applySlice: (prev) => {
        const nextPinnedIds = validated.pinned
          ? [validated.reportId, ...prev.pinnedReportIds.filter((id) => id !== validated.reportId)]
          : prev.pinnedReportIds.filter((id) => id !== validated.reportId);
        return {
          ...prev,
          pinnedReportIds: nextPinnedIds,
          cards: prev.cards.map((c) => (c.id === validated.reportId ? { ...c, pinned: validated.pinned } : c)),
          actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
          ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
        };
      },
    };
  }

  if (validated.action === 'set_report_filters') {
    const cleanFilters: Record<string, ReportFilterValue> = {};
    for (const [k, v] of Object.entries(validated.filters)) {
      if (v !== null && v !== undefined) {
        cleanFilters[k] = v;
      }
    }
    const targetCard = slice.cards.find((c) => c.id === validated.reportId);
    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-filters'),
      action: validated.action,
      reportId: validated.reportId,
      applied: true,
      summary: summarizeStageAction(validated.action, {
        reportId: validated.reportId,
        title: targetCard?.title,
        filters: cleanFilters,
      }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
      params: cleanFilters,
    };
    const deferFilterRefresh = options.autoRefresh !== false && options.deferQueries === true;
    return {
      result: {
        applied: true,
        action: validated.action,
        reportId: validated.reportId,
        needsQueryRefresh: true,
        filters: cleanFilters,
        logEntry,
      },
      applySlice: (prev) => {
        const nextPendingIds = deferFilterRefresh && !prev.pendingRefreshReportIds.includes(validated.reportId)
          ? [...prev.pendingRefreshReportIds, validated.reportId]
          : prev.pendingRefreshReportIds;
        return {
          ...prev,
          filtersByReportId: { ...prev.filtersByReportId, [validated.reportId]: cleanFilters },
          agentUpdatedFilterReportIds: { ...prev.agentUpdatedFilterReportIds, [validated.reportId]: true },
          cards: prev.cards.map((c) => (
            c.id === validated.reportId
              ? { ...c, activeFilters: cleanFilters, ...(deferFilterRefresh ? { stale: true } : {}) }
              : c
          )),
          ...(deferFilterRefresh
            ? {
                pendingRefresh: true,
                pendingRefreshReportIds: nextPendingIds,
              }
            : {}),
          actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
          ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
        };
      },
      ...(options.autoRefresh !== false && options.deferQueries !== true
        ? {
            followUp: {
              kind: 'query_report_card' as const,
              reportId: validated.reportId,
              filters: cleanFilters,
            },
          }
        : {}),
    };
  }

  if (validated.action === 'set_shared_filters') {
    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-shared-filters'),
      action: validated.action,
      applied: true,
      summary: summarizeStageAction(validated.action, {
        filters: validated.filters,
        excludeSemanticMissing: validated.excludeSemanticMissing,
      }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
      params: {
        ...validated.filters,
        ...(validated.excludeSemanticMissing !== undefined
          ? { excludeSemanticMissing: validated.excludeSemanticMissing }
          : {}),
      },
    };
    return {
      result: {
        applied: true,
        action: validated.action,
        needsQueryRefresh: true,
        logEntry,
      },
      applySlice: (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      }),
      followUp: {
        kind: 'set_shared_filters',
        filters: validated.filters,
        replace: validated.replace === true,
        ...(validated.excludeSemanticMissing !== undefined
          ? { excludeSemanticMissing: validated.excludeSemanticMissing }
          : {}),
        refresh: options.autoRefresh !== false && options.deferQueries !== true,
        ...(options.autoRefresh !== false && options.deferQueries === true ? { deferRefresh: true } : {}),
      },
    };
  }

  if (validated.action === 'switch_stage_view') {
    const isBaseCategory = (BASE_STAGE_VIEWS as readonly string[]).includes(validated.stageViewId)
      || validated.stageViewId.startsWith('pack:');
    const matchedView = slice.stageViews.find((v) => v.id === validated.stageViewId);
    if (slice.loadedOnce && slice.stageViews.length > 0 && !isBaseCategory && !matchedView) {
      const fallbackNotice = `未找到声明的工作区视角「${validated.stageViewId}」，已忽略视角切换。`;
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextStageId('stage-view-miss'),
        action: validated.action,
        applied: false,
        summary: `未找到视角「${validated.stageViewId}」`,
        fallbackNotice,
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
      };
      return {
        result: { applied: false, action: validated.action, fallbackNotice, logEntry },
        applySlice: (prev) => ({
          ...prev,
          actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
          fallbackNotices: [
            ...prev.fallbackNotices,
            { id: logEntry.id, message: fallbackNotice, action: validated.action, at: now },
          ].slice(-MAX_FALLBACK_NOTICES),
          ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
        }),
      };
    }

    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-view'),
      action: validated.action,
      applied: true,
      summary: summarizeStageAction(validated.action, {
        stageViewId: validated.stageViewId,
        stageViewTitle: matchedView?.title,
      }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
      params: { stageViewId: validated.stageViewId },
    };
    return {
      result: {
        applied: true,
        action: validated.action,
        logEntry,
      },
      runFollowUpBeforeSlice: true,
      followUp: {
        kind: 'switch_stage_view',
        stageViewId: validated.stageViewId,
      },
      applySlice: (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      }),
    };
  }

  if (validated.action === 'focus_entity') {
    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-entity'),
      action: validated.action,
      applied: true,
      summary: summarizeStageAction(validated.action, { entity: validated.entity }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
      ...(validated.entity ? { params: { key: validated.entity.key, value: validated.entity.value } } : {}),
    };
    return {
      result: {
        applied: true,
        action: validated.action,
        needsQueryRefresh: true,
        logEntry,
      },
      applySlice: (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      }),
      followUp: {
        kind: 'focus_entity',
        entity: validated.entity,
        refresh: options.autoRefresh !== false && options.deferQueries !== true,
        ...(options.autoRefresh !== false && options.deferQueries === true ? { deferRefresh: true } : {}),
      },
    };
  }

  // Remaining variant: `emit_composed_report`
  const report = validated.report;
  const isChartArtifact = Boolean(report.chart && report.blocks.length === 1 && report.blocks[0]?.kind === 'chart');
  const normalizedCard = buildComposedReportArtifactCard(report, {
    sessionId: options.sessionId,
    kind: isChartArtifact ? 'chart' : 'composed',
    toolName: isChartArtifact
      ? (typeof report.provenance?.toolName === 'string' ? report.provenance.toolName : undefined)
      : STAGE_ACTION_TOOL_NAME,
    seq: options.seq ?? peekNextStageSeq(),
    pinned: options.pinEmitted === true,
    updatedAt: now,
  });

  if (!normalizedCard) {
    const fallbackNotice = '会话组合报表卡片未通过安全归一化校验（已按 fail-closed 拦截）';
    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextStageId('stage-emit-fail'),
      action: validated.action,
      applied: false,
      summary: '已拦截非法组合报表载荷',
      fallbackNotice,
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
    };
    return {
      result: { applied: false, action: validated.action, fallbackNotice, logEntry },
      applySlice: (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        fallbackNotices: [
          ...prev.fallbackNotices,
          { id: logEntry.id, message: fallbackNotice, action: validated.action, at: now },
        ].slice(-MAX_FALLBACK_NOTICES),
      }),
    };
  }

  const logEntry: StageActionLogEntry = {
    id: options.eventId ?? nextStageId('stage-emit'),
    action: validated.action,
    reportId: normalizedCard.id,
    applied: true,
    summary: summarizeStageAction(validated.action, {
      reportId: normalizedCard.id,
      title: normalizedCard.title,
    }),
    ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
    ...(options.seq !== undefined ? { seq: options.seq } : {}),
    at: now,
  };

  return {
    result: {
      applied: true,
      action: validated.action,
      reportId: normalizedCard.id,
      logEntry,
    },
    applySlice: (prev) => {
      const existingPinned = prev.pinnedReportIds.includes(normalizedCard.id);
      const shouldPin = options.pinEmitted === true || existingPinned;
      const cardWithPin: ReportStageCard = { ...normalizedCard, pinned: shouldPin };
      const rest = prev.cards.filter((c) => c.id !== cardWithPin.id);
      const nextPinnedIds = shouldPin
        ? [cardWithPin.id, ...prev.pinnedReportIds.filter((id) => id !== cardWithPin.id)]
        : prev.pinnedReportIds;
      const hiddenByTab = !cardMatchesStageCategory(cardWithPin, prev.category);
      return {
        ...prev,
        cards: [cardWithPin, ...rest],
        pinnedReportIds: nextPinnedIds,
        ...(options.focusEmitted === true ? { focusedReportId: cardWithPin.id } : {}),
        ...(hiddenByTab && options.focusEmitted === true ? { category: 'overview' as const } : {}),
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      };
    },
  };
}
