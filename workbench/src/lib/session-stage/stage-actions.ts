/**
 * Stage Action envelope unwrapping, session log extraction, human-readable summaries,
 * and pure state-transition evaluation for read-only Stage Actions (ADR-0016).
 */
import {
  BASE_STAGE_VIEWS,
  PACK_STAGE_ACTION_NAME_RE,
  REPORT_ID_RE,
  STAGE_ACTION_SCHEMA_VERSION,
  STAGE_ACTION_TOOL_NAME,
  normalizeReportStageCard,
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
  resolveEffectiveSharedFilterDefs,
  resolveFilterDefsForReport,
} from './stage-filtering.ts';

const CHART_TOOL_NAMES = new Set([
  'emit_analysis_chart',
  'emit_publication_figure',
  'run_statistical_chart',
  'render_analysis_chart',
  'flint_chart',
  'flint_render_chart',
]);

/**
 * Unwrap the `emit_stage_action` tool output envelope (`{ schema_version: 'stage-action/1', read_only: true, ... }`)
 * strictly without stripping unknown/unsafe keys or mutation flags.
 */
export function unwrapStageActionEnvelope(raw: unknown): unknown {
  const rec = asRecord(raw);
  if (!rec) return raw;
  if (rec.schema_version !== STAGE_ACTION_SCHEMA_VERSION) {
    return raw;
  }
  const copy: Record<string, unknown> = { ...rec };
  delete copy.schema_version;

  // `emit_stage_action` echoes `packId` and `actionName` for validated namespaced pack actions;
  // strip only if they strictly match the `<packId>:<actionName>` namespace in `copy.action`.
  const actionStr = typeof copy.action === 'string' ? copy.action.trim() : '';
  const packMatch = PACK_STAGE_ACTION_NAME_RE.exec(actionStr);
  if (packMatch) {
    if (copy.packId === packMatch[1]) delete copy.packId;
    if (copy.actionName === packMatch[2]) delete copy.actionName;
  }
  return copy;
}

/** Convert an `analysis-chart/1` chart payload into an `emit_composed_report` stage action payload. */
export function normalizeChartToComposedReportAction(
  chartPayload: unknown,
  meta?: { sessionId?: string | null; toolName?: string; seq?: number },
): Record<string, unknown> | null {
  const rec = asRecord(chartPayload);
  if (!rec || rec.schema_version !== 'analysis-chart/1') return null;

  const rawId = typeof rec.id === 'string' && rec.id.trim()
    ? rec.id.trim()
    : `${meta?.sessionId || 'session'}-chart-${meta?.seq ?? 1}`;
  const cleanId = `artifact:${rawId}`.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 128);
  const flintSpec = asRecord(rec.flint_spec);
  const chartSpec = asRecord(flintSpec?.chart_spec);
  const title = typeof rec.title === 'string' && rec.title.trim()
    ? rec.title.trim()
    : String(chartSpec?.chartType || '统计图表');

  const baseProvenance = asRecord(rec.provenance) ?? {};
  return {
    action: 'emit_composed_report',
    report: {
      id: cleanId,
      title,
      ...(typeof rec.subtitle === 'string' && rec.subtitle.trim() ? { subtitle: rec.subtitle.trim() } : {}),
      badge: meta?.toolName === 'run_statistical_chart' ? '统计模型图表' : '会话图表产物',
      blocks: [
        {
          id: 'chart-1',
          kind: 'chart',
          title,
          payload: rec,
        },
      ],
      chart: rec,
      provenance: {
        ...baseProvenance,
        ...(meta?.sessionId ? { sessionId: meta.sessionId } : {}),
        ...(meta?.toolName ? { toolName: meta.toolName } : {}),
        ...(meta?.seq !== undefined ? { seq: meta.seq } : {}),
      },
    },
    readOnly: true,
  };
}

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

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      const rec = asRecord(part);
      if (!rec) return '';
      if (rec.type === 'text' && typeof rec.text === 'string') return rec.text;
      if (typeof rec.text === 'string') return rec.text;
      if (rec.content !== undefined) return extractTextFromContent(rec.content);
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function tryParseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (asRecord(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

/**
 * Deterministically parse a `dsh` JSONL session log to extract both
 * `emit_analysis_chart` / `run_statistical_chart` (`analysis-chart/1`) artifacts
 * and `emit_stage_action` (`stage-action/1`) tool results with per-turn attribution.
 */
export function extractStageEventsFromSessionLog(logText: string): ExtractedSessionStageEvent[] {
  if (typeof logText !== 'string' || !logText.trim()) return [];
  const callNameById = new Map<string, string>();
  const events: ExtractedSessionStageEvent[] = [];
  let sessionId: string | null = null;
  let currentTurnIndex = -1;
  let lineIndex = 0;

  for (const rawLine of logText.split(/\r?\n/)) {
    lineIndex += 1;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let ev: Record<string, unknown> | null = null;
    try {
      ev = asRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!ev) continue;

    const type = typeof ev.type === 'string' ? ev.type : '';
    const data = asRecord(ev.data) ?? ev;
    const seq = typeof ev.seq === 'number' && Number.isFinite(ev.seq) ? ev.seq : lineIndex;

    if (type === 'session' && typeof ev.id === 'string') {
      sessionId = sessionId ?? ev.id;
      continue;
    }

    if (type === 'user/message' || type === 'user_message') {
      const source = asRecord(data.source);
      const kind = typeof source?.kind === 'string' ? source.kind : 'user';
      if (kind === 'user') {
        const text = extractTextFromContent(data.content ?? data.text ?? '').trim();
        if (text) currentTurnIndex += 1;
      }
      continue;
    }

    if (type === 'tool/call' || type === 'tool_call' || type === 'tool/use' || type === 'tool_use') {
      const msg = asRecord(data.message);
      const msgSrc = asRecord(msg?.source);
      const name = String(data.name ?? data.tool ?? data.toolName ?? msg?.name ?? '');
      const callId = data.callId ?? data.id ?? data.tool_use_id ?? msgSrc?.callId;
      if (callId && name) callNameById.set(String(callId), name);
      continue;
    }

    if (type === 'assistant/message' || type === 'assistant_message') {
      const msg = asRecord(data.message);
      const blocks = msg?.content ?? data.content;
      if (Array.isArray(blocks)) {
        for (const block of blocks) {
          const bRec = asRecord(block);
          if (bRec && (bRec.type === 'tool_use' || bRec.type === 'tool-call')) {
            const callId = bRec.id ?? bRec.callId;
            const name = bRec.name ?? bRec.tool;
            if (callId && name) callNameById.set(String(callId), String(name));
          }
        }
      }
      continue;
    }

    if (type !== 'tool/result' && type !== 'tool_result') continue;

    const msg = asRecord(data.message);
    const msgSrc = asRecord(msg?.source);
    const callId = data.callId ?? data.tool_use_id ?? msgSrc?.callId;
    const isError = data.isError === true || data.is_error === true || msg?.isError === true || data.error !== undefined;
    if (isError) continue;

    const directName = data.name ?? data.tool ?? data.toolName;
    const toolName = directName
      ? String(directName)
      : (callId && callNameById.has(String(callId)) ? callNameById.get(String(callId))! : '');

    let rawPayload: unknown = data.output ?? data.result ?? null;
    if (rawPayload === null) {
      const msgContent = msg?.content ?? data.content;
      if (Array.isArray(msgContent)) {
        for (const block of msgContent) {
          const bRec = asRecord(block);
          if (bRec && bRec.type === 'tool_result') {
            if (bRec.is_error === true || bRec.isError === true) {
              rawPayload = null;
              break;
            }
            const extracted = extractTextFromContent(bRec.content);
            if (extracted) {
              rawPayload = extracted;
              break;
            }
          }
        }
      }
      if (rawPayload === null) {
        const text = extractTextFromContent(msgContent);
        if (text) rawPayload = text;
      }
    }

    const parsed = tryParseJsonObject(rawPayload);
    if (!parsed) continue;
    const turnIndex = Math.max(0, currentTurnIndex);

    // 1. `analysis-chart/1` chart output
    const isDirectChart = parsed.schema_version === 'analysis-chart/1';
    const nestedChart = CHART_TOOL_NAMES.has(toolName) ? asRecord(parsed.chart) : null;
    if (isDirectChart || nestedChart?.schema_version === 'analysis-chart/1') {
      const chartObj = isDirectChart ? parsed : nestedChart!;
      const composedAction = normalizeChartToComposedReportAction(chartObj, {
        sessionId,
        toolName: toolName || 'emit_analysis_chart',
        seq,
      });
      if (composedAction) {
        const report = asRecord(composedAction.report);
        const reportId = typeof report?.id === 'string' ? report.id : undefined;
        const title = typeof report?.title === 'string' ? report.title : '统计图表';
        events.push({
          id: `${sessionId || 'log'}:chart:${seq}`,
          kind: 'analysis_chart',
          turnIndex,
          seq,
          toolName: toolName || 'emit_analysis_chart',
          rawAction: composedAction,
          summary: `推送图表「${title}」`,
          ...(reportId ? { reportId } : {}),
        });
      }
      continue;
    }

    // 2. `emit_stage_action` / `stage-action/1`
    if (toolName === STAGE_ACTION_TOOL_NAME || parsed.schema_version === STAGE_ACTION_SCHEMA_VERSION) {
      const actionName = typeof parsed.action === 'string' ? parsed.action.trim() : '';
      if (!actionName) continue;
      const reportObj = asRecord(parsed.report);
      const reportId = typeof parsed.reportId === 'string'
        ? parsed.reportId.trim()
        : (typeof reportObj?.id === 'string' ? reportObj.id.trim() : undefined);
      const title = typeof reportObj?.title === 'string' ? reportObj.title.trim() : undefined;
      const stageViewId = typeof parsed.stageViewId === 'string' && parsed.stageViewId.trim()
        ? parsed.stageViewId.trim()
        : undefined;
      const rawEntity = parsed.entity === null ? null : asRecord(parsed.entity);
      const focusedEntity: FocusedEntityRef | null | undefined = rawEntity === null
        ? null
        : (rawEntity && typeof rawEntity.key === 'string' && rawEntity.value !== undefined
            ? {
                key: rawEntity.key.trim(),
                value: String(rawEntity.value).trim(),
                ...(typeof rawEntity.label === 'string' && rawEntity.label.trim()
                  ? { label: rawEntity.label.trim() }
                  : {}),
              }
            : undefined);
      events.push({
        id: `${sessionId || 'log'}:stage:${seq}`,
        kind: 'stage_action',
        action: actionName,
        turnIndex,
        seq,
        toolName: toolName || STAGE_ACTION_TOOL_NAME,
        rawAction: parsed,
        summary: summarizeStageAction(actionName, {
          reportId,
          title,
          pinned: typeof parsed.pinned === 'boolean' ? parsed.pinned : undefined,
          filters: asRecord(parsed.filters) ?? undefined,
          stageViewId,
          entity: focusedEntity,
          excludeSemanticMissing: typeof parsed.excludeSemanticMissing === 'boolean'
            ? parsed.excludeSemanticMissing
            : undefined,
        }),
        ...(reportId ? { reportId } : {}),
        ...(stageViewId ? { stageViewId } : {}),
        ...(focusedEntity !== undefined ? { focusedEntity } : {}),
      });
    }
  }

  return events;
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
    }
  | {
      kind: 'switch_stage_view';
      stageViewId: string;
    }
  | {
      kind: 'focus_entity';
      entity: FocusedEntityRef | null;
      refresh: boolean;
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
    ? normalizeChartToComposedReportAction(rawRec, { seq: options.seq })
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
        return {
          ...prev,
          focusedReportId: validated.reportId,
          ...(hiddenByTab ? { category: 'overview' as const } : {}),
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
    return {
      result: {
        applied: true,
        action: validated.action,
        reportId: validated.reportId,
        needsQueryRefresh: true,
        filters: cleanFilters,
        logEntry,
      },
      applySlice: (prev) => ({
        ...prev,
        filtersByReportId: { ...prev.filtersByReportId, [validated.reportId]: cleanFilters },
        agentUpdatedFilterReportIds: { ...prev.agentUpdatedFilterReportIds, [validated.reportId]: true },
        cards: prev.cards.map((c) => (
          c.id === validated.reportId ? { ...c, activeFilters: cleanFilters } : c
        )),
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      }),
      ...(options.autoRefresh !== false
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
        refresh: options.autoRefresh !== false,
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
        refresh: options.autoRefresh !== false,
      },
    };
  }

  // Remaining variant: `emit_composed_report`
  const report = validated.report;
  const reportId = report.id && REPORT_ID_RE.test(report.id)
    ? report.id
    : `artifact:composed-${options.seq ?? peekNextStageSeq()}`;
  const normalizedCard = normalizeReportStageCard({
    id: reportId,
    kind: 'artifact',
    title: report.title,
    ...(report.subtitle ? { subtitle: report.subtitle } : {}),
    badge: report.badge || '会话产物',
    source: 'session_artifact',
    status: 'ready',
    pinned: options.pinEmitted === true,
    stale: false,
    blocks: report.blocks,
    ...(report.chart ? { chart: report.chart } : {}),
    ...(report.table ? { table: report.table } : {}),
    ...(report.provenance ? { provenance: report.provenance } : {}),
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
