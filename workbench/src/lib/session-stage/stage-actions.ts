/**
 * Stage Action envelope unwrapping, session log extraction, human-readable summaries,
 * and pure state-transition evaluation for read-only Stage Actions (ADR-0016).
 */
import {
  PHYTORY_ARTIFACT_FENCE_LANG,
  parsePhytoryArtifactDescriptor,
  type GenerativeArtifactMetadata,
} from '../../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  evaluatePhytoryUiProgram,
  parsePhytoryUi,
  parsePhytoryUiFenceInfo,
  validateGenerativeLayoutPayload,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  BASE_STAGE_VIEWS,
  STAGE_ACTION_TOOL_NAME,
  buildComposedReportArtifactCard,
  extractSessionStageOutputs,
  normalizeChartToComposedReportAction,
  unwrapStageActionEnvelope,
  validateStageAction,
  validateViewSlug,
  type FocusedEntityRef,
  type ReportCardSpan,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { parseSafeMarkdown } from '../materials/safe-markdown.ts';
import { createSessionLogDecoder } from '../session-turns.ts';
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
  type StageActionLogEntry,
  type WorkspaceStageSlice,
} from './types.ts';
import {
  applyViewRevisionToSlice,
  cardMatchesStageCategory,
  resolveEffectiveSharedFilterDefs,
} from './stage-filtering.ts';

export { normalizeChartToComposedReportAction, unwrapStageActionEnvelope };

export interface StreamingPhytoryUiFenceProjection {
  uiBlockIndex: number;
  viewId: string;
  explicitViewId: string | null;
  title: string;
  span?: ReportCardSpan;
  code: string;
  closed: boolean;
}

export interface StreamingPhytoryArtifactFenceProjection {
  artifactBlockIndex: number;
  code: string;
  closed: boolean;
  descriptor: GenerativeArtifactMetadata | null;
}

export interface ExtractedStreamingGenerativeFences {
  uiFences: StreamingPhytoryUiFenceProjection[];
  artifactFences: StreamingPhytoryArtifactFenceProjection[];
}

export function deterministicSessionUiViewId(turnIndex: number, uiBlockIndex: number): string {
  const safeTurn = Number.isInteger(turnIndex) && turnIndex >= 0 ? turnIndex : 0;
  const safeBlock = Number.isInteger(uiBlockIndex) && uiBlockIndex >= 0 ? uiBlockIndex : 0;
  return `session-ui-t${safeTurn}-b${safeBlock}`;
}

/**
 * Pure line-by-line streaming scanner for open/closed `phytory-ui` and `phytory-artifact` fences.
 * Waits until a fence's opening line has a trailing newline before parsing `viewId`/`title` so
 * partial slugs like `viewId=co` never mint duplicate cards mid-header.
 */
export function extractStreamingGenerativeFences(
  streamText: string,
  options?: {
    turnIndex?: number;
    turnUiEditViewId?: string | null;
    fallbackTitle?: string | null;
  },
): ExtractedStreamingGenerativeFences {
  const uiFences: StreamingPhytoryUiFenceProjection[] = [];
  const artifactFences: StreamingPhytoryArtifactFenceProjection[] = [];
  if (typeof streamText !== 'string' || !streamText.includes('```') && !streamText.includes('~~~')) {
    return { uiFences, artifactFences };
  }

  const lines = streamText.split(/\r?\n/);
  const turnIndex = options?.turnIndex ?? 0;
  const editViewIdCheck = options?.turnUiEditViewId
    ? validateViewSlug(options.turnUiEditViewId)
    : null;
  const editViewId = editViewIdCheck?.ok ? editViewIdCheck.slug : null;
  const fallbackTitle = options?.fallbackTitle?.trim().split('\n')[0]?.slice(0, 48) || null;

  let i = 0;
  let uiBlockIndex = 0;
  let artifactBlockIndex = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fenceMatch) {
      i += 1;
      continue;
    }
    // Wait until the opening fence line has terminated with a newline before parsing info tokens.
    if (i === lines.length - 1) {
      break;
    }
    const fence = fenceMatch[1]!;
    const fenceChar = fence[0]!;
    const lang = (fenceMatch[2] ?? '').trim();
    const codeLines: string[] = [];
    let closed = false;
    i += 1;
    while (i < lines.length) {
      const candidate = lines[i]!;
      const trimmed = candidate.trim();
      if (
        trimmed.startsWith(fenceChar.repeat(fence.length))
        && trimmed.replace(new RegExp(`^${fenceChar}+`), '').trim() === ''
      ) {
        closed = true;
        i += 1;
        break;
      }
      codeLines.push(candidate);
      i += 1;
    }

    const code = codeLines.join('\n');
    const cleanLang = lang.toLowerCase();
    if (cleanLang === PHYTORY_ARTIFACT_FENCE_LANG) {
      const parsed = closed ? parsePhytoryArtifactDescriptor(code) : null;
      artifactFences.push({
        artifactBlockIndex,
        code,
        closed,
        descriptor: parsed && parsed.ok ? parsed.descriptor : null,
      });
      artifactBlockIndex += 1;
      continue;
    }

    const fenceInfo = parsePhytoryUiFenceInfo(lang);
    if (fenceInfo.isPhytoryUi) {
      const explicitSlug = fenceInfo.viewId && validateViewSlug(fenceInfo.viewId).ok
        ? fenceInfo.viewId
        : null;
      const viewId = explicitSlug
        ?? (uiBlockIndex === 0 && editViewId ? editViewId : deterministicSessionUiViewId(turnIndex, uiBlockIndex));
      const title = fenceInfo.title?.trim() || fallbackTitle || viewId;
      uiFences.push({
        uiBlockIndex,
        viewId,
        explicitViewId: explicitSlug,
        title,
        ...(fenceInfo.span ? { span: fenceInfo.span } : {}),
        code,
        closed,
      });
      uiBlockIndex += 1;
    }
  }

  return { uiFences, artifactFences };
}

export interface TurnEndGenerativeUiViewProjection {
  viewId: string;
  title: string;
  span?: ReportCardSpan;
  code: string;
  sessionId: string | null;
  turnIndex: number;
  uiBlockIndex: number;
  eventId: string;
}

export interface TurnEndArtifactTouchGroup {
  turnIndex: number;
  paths: string[];
  sessionId: string | null;
  eventIdPrefix: string;
}

export interface TurnEndArtifactDescriptorProjection {
  artifactId: string;
  viewId?: string;
  title?: string;
  subtitle?: string;
  description?: string;
  entry?: string;
  sessionId: string | null;
  eventId: string;
}

export interface ExtractedTurnEndGenerativeProjections {
  uiViews: TurnEndGenerativeUiViewProjection[];
  artifactTouchGroups: TurnEndArtifactTouchGroup[];
  artifactDescriptors: TurnEndArtifactDescriptorProjection[];
}

/**
 * Extract candidate `.phytory/artifacts/<id>/<file>` paths from raw `dsh` session events
 * (covering native `write` / `edit` / `write_file` / `edit_file` tool arguments as well as read receipts).
 */
export function extractArtifactTouchPathsFromSessionEvents(
  rawEvents: readonly unknown[],
): string[] {
  const paths: string[] = [];
  const collectStrings = (val: unknown, depth = 0) => {
    if (depth > 5 || val === null || val === undefined) return;
    if (typeof val === 'string') {
      if (val.includes('.phytory/artifacts/')) {
        paths.push(val);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) collectStrings(item, depth + 1);
      return;
    }
    if (typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      for (const key of ['path', 'file_path', 'filePath', 'Path', 'target_file', 'arguments', 'input', 'data', 'toolCall', 'call']) {
        if (Object.prototype.hasOwnProperty.call(rec, key)) {
          const child = rec[key];
          if (typeof child === 'string' && child.trim().startsWith('{') && child.includes('.phytory/artifacts/')) {
            try {
              collectStrings(JSON.parse(child), depth + 1);
              continue;
            } catch {
              /* fall through */
            }
          }
          collectStrings(child, depth + 1);
        }
      }
    }
  };

  for (const evt of rawEvents) {
    collectStrings(evt, 0);
  }
  return paths;
}

function normalizeSessionRawEvents(
  eventsOrLogText: string | ReadonlyArray<Record<string, unknown>>,
): Record<string, unknown>[] {
  if (typeof eventsOrLogText !== 'string') {
    return Array.isArray(eventsOrLogText)
      ? eventsOrLogText.filter((item): item is Record<string, unknown> => asRecord(item) !== null)
      : [];
  }
  const out: Record<string, unknown>[] = [];
  for (const line of eventsOrLogText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      const rec = asRecord(parsed);
      if (rec) out.push(rec);
    } catch {
      /* ignore malformed JSONL line */
    }
  }
  return out;
}

/**
 * Pure headless extractor for turn-end generative stage projections (#260):
 *   1. Settled `phytory-ui viewId=...` fences validated purely against `@phytory/workbench-protocols`
 *      (zero React/TSX dependency).
 *   2. Per-turn `.phytory/artifacts/<id>/<file>` touch groups with deterministic eventId prefixes.
 */
export function extractTurnEndGenerativeProjections(
  eventsOrLogText: string | ReadonlyArray<Record<string, unknown>>,
  options?: {
    sessionId?: string | null;
    turnUiEditViewId?: { turnIndex: number; viewId: string } | null;
  },
): ExtractedTurnEndGenerativeProjections {
  const rawEvents = normalizeSessionRawEvents(eventsOrLogText);
  if (rawEvents.length === 0) {
    return { uiViews: [], artifactTouchGroups: [], artifactDescriptors: [] };
  }

  const decoder = createSessionLogDecoder();
  decoder.appendEvents(rawEvents);
  const parsed = decoder.finish();
  const effectiveSessionId = (
    typeof options?.sessionId === 'string' && options.sessionId.trim()
      ? options.sessionId.trim()
      : null
  ) ?? parsed.sessionId ?? null;
  const eventScopeId = effectiveSessionId ?? 'local';

  const uiViews: TurnEndGenerativeUiViewProjection[] = [];
  const artifactDescriptors: TurnEndArtifactDescriptorProjection[] = [];
  for (const turn of parsed.turns) {
    if (!turn.response) continue;
    const lowerResp = turn.response.toLowerCase();
    const hasUi = lowerResp.includes('phytory-ui');
    const hasArt = lowerResp.includes(PHYTORY_ARTIFACT_FENCE_LANG);
    if (!hasUi && !hasArt) continue;
    const blocks = parseSafeMarkdown(turn.response);
    let uiBlockIndex = 0;
    blocks.forEach((block, blockIndex) => {
      if (block.type !== 'code') return;
      const cleanLang = block.lang.trim().toLowerCase();
      if (cleanLang === PHYTORY_ARTIFACT_FENCE_LANG) {
        const parsedArtifact = parsePhytoryArtifactDescriptor(block.code);
        if (parsedArtifact.ok) {
          const desc = parsedArtifact.descriptor;
          artifactDescriptors.push({
            artifactId: desc.artifactId,
            ...(desc.viewId ? { viewId: desc.viewId } : {}),
            ...(desc.title ? { title: desc.title } : {}),
            ...(desc.subtitle ? { subtitle: desc.subtitle } : {}),
            ...(desc.description ? { description: desc.description } : {}),
            ...(desc.entry ? { entry: desc.entry } : {}),
            sessionId: effectiveSessionId,
            eventId: `fence-artifact:${eventScopeId}:t${turn.index}:b${blockIndex}`,
          });
        }
        return;
      }
      const fenceInfo = parsePhytoryUiFenceInfo(block.lang);
      if (!fenceInfo.isPhytoryUi) return;
      const currentUiIndex = uiBlockIndex;
      uiBlockIndex += 1;
      const explicitSlug = fenceInfo.viewId && validateViewSlug(fenceInfo.viewId).ok
        ? fenceInfo.viewId
        : null;
      const editFallback = options?.turnUiEditViewId
        && options.turnUiEditViewId.turnIndex === turn.index
        && currentUiIndex === 0
        && validateViewSlug(options.turnUiEditViewId.viewId).ok
        ? options.turnUiEditViewId.viewId.trim()
        : null;
      const resolvedViewId = explicitSlug
        ?? editFallback
        ?? deterministicSessionUiViewId(turn.index, currentUiIndex);
      const payloadCheck = validateGenerativeLayoutPayload({ code: block.code });
      if (!payloadCheck.ok) return;
      const parsedUi = parsePhytoryUi(block.code, { isStreaming: false });
      if (!parsedUi.ok) return;
      const evaluatedUi = evaluatePhytoryUiProgram(parsedUi);
      if (!evaluatedUi.ok) return;
      const titleSeed = fenceInfo.title?.trim()
        || turn.question?.trim().split('\n')[0]?.slice(0, 48)
        || resolvedViewId;
      uiViews.push({
        viewId: resolvedViewId,
        title: titleSeed,
        ...(fenceInfo.span ? { span: fenceInfo.span } : {}),
        code: block.code,
        sessionId: effectiveSessionId,
        turnIndex: turn.index,
        uiBlockIndex: currentUiIndex,
        eventId: `fence-view:${eventScopeId}:t${turn.index}:b${blockIndex}`,
      });
    });
  }

  const pathsByTurn = new Map<number, string[]>();
  let currentTurnIndex = -1;
  let sawTurnStart = false;
  for (const evt of rawEvents) {
    const type = typeof evt.type === 'string' ? evt.type : '';
    if (type === 'turn/start' || type === 'turn_start') {
      currentTurnIndex += 1;
      sawTurnStart = true;
      continue;
    }
    if (type === 'user/message' || type === 'user_message') {
      if (!sawTurnStart) {
        currentTurnIndex += 1;
      }
      sawTurnStart = false;
      continue;
    }
    if (type === 'tool/result' || type === 'tool_result') {
      const data = asRecord(evt.data) ?? evt;
      if (data.isError === true || data.is_error === true || data.error !== undefined) {
        continue;
      }
    }
    const candidatePaths = extractArtifactTouchPathsFromSessionEvents([evt]);
    if (candidatePaths.length === 0) continue;
    const bucketIndex = Math.max(0, currentTurnIndex);
    let bucket = pathsByTurn.get(bucketIndex);
    if (!bucket) {
      bucket = [];
      pathsByTurn.set(bucketIndex, bucket);
    }
    bucket.push(...candidatePaths);
  }

  const artifactTouchGroups: TurnEndArtifactTouchGroup[] = [];
  for (const [turnIndex, paths] of [...pathsByTurn.entries()].sort((a, b) => a[0] - b[0])) {
    artifactTouchGroups.push({
      turnIndex,
      paths,
      sessionId: effectiveSessionId,
      eventIdPrefix: `artifact-touch:${eventScopeId}:t${turnIndex}`,
    });
  }

  return { uiViews, artifactTouchGroups, artifactDescriptors };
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
      return `执行舞台动作 ${actionName}`;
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

  const candRec = asRecord(candidate);
  const sharedFilterDefs = candRec?.action === 'set_shared_filters'
    ? resolveEffectiveSharedFilterDefs(slice)
    : undefined;

  const checked = validateStageAction(candidate, {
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
    const isBaseCategory = (BASE_STAGE_VIEWS as readonly string[]).includes(validated.stageViewId);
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
      if (normalizedCard.viewId) {
        return applyViewRevisionToSlice(prev, normalizedCard, {
          focusOnNew: options.focusEmitted !== false,
          forceFocus: options.focusEmitted === true,
          pin: options.pinEmitted === true,
          eventId: options.eventId,
          logEntry,
        });
      }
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
