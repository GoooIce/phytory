/**
 * Pure ESM decoder for `dsh` JSONL session logs and in-memory session event arrays,
 * extracting `analysis-chart/1` chart artifacts and `stage-action/1` stage actions
 * with one canonical `artifact:...` card ID rule shared across host and workbench UI.
 */
import {
  ANALYSIS_CHART_SCHEMA_VERSION,
  ANALYSIS_CHART_TOOL_NAMES,
  extractAnalysisChartCandidates,
} from '../analysis-chart-contract.mjs';
import {
  REPORT_ID_RE,
  STAGE_ACTION_SCHEMA_VERSION,
  STAGE_ACTION_TOOL_NAME,
  VIEW_SLUG_RE,
  isPlainObject,
} from './constants.mjs';
import { normalizeReportStageCard } from './blocks-and-cards.mjs';
import { validateStageAction } from './actions-and-bridge.mjs';

export const CHART_TOOL_NAMES = ANALYSIS_CHART_TOOL_NAMES;

const CHART_TOOL_NAME_SET = new Set(CHART_TOOL_NAMES);

export function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (typeof item === 'string') {
        if (item) parts.push(item);
      } else if (isPlainObject(item)) {
        if (item.type === 'text' && typeof item.text === 'string') {
          if (item.text) parts.push(item.text);
        } else if (typeof item.text === 'string') {
          if (item.text) parts.push(item.text);
        } else if (item.content !== undefined) {
          const inner = extractTextFromContent(item.content);
          if (inner) parts.push(inner);
        }
      }
    }
    return parts.join('\n');
  }
  if (isPlainObject(content)) {
    if (typeof content.text === 'string') return content.text;
    if (content.content !== undefined) return extractTextFromContent(content.content);
  }
  return '';
}

export function tryParseJsonObject(raw) {
  if (isPlainObject(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Canonical card ID rule for all session-emitted artifact cards (`analysis-chart/1`
 * and `emit_composed_report`), preventing double-prefixing and live-vs-host drift.
 */
export function canonicalArtifactCardId(rawId, { sessionId = null, kind = 'composed', seq = 1 } = {}) {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
  const safeSession = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : 'session';
  const safeKind = kind === 'chart' ? 'chart' : 'composed';
  const safeSeq = (typeof seq === 'number' && Number.isFinite(seq))
    || (typeof seq === 'string' && seq.trim())
    ? seq
    : 1;
  const base = trimmed || `${safeSession}-${safeKind}-${safeSeq}`;
  const prefixed = base.startsWith('artifact:') ? base : `artifact:${base}`;
  return prefixed.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 128);
}

/**
 * Unwrap the `emit_stage_action` tool output envelope (`{ schema_version: 'stage-action/1', read_only: true, ... }`)
 * strictly without stripping unknown/unsafe keys or mutation flags.
 */
export function unwrapStageActionEnvelope(raw) {
  if (!isPlainObject(raw)) return raw;
  if (raw.schema_version !== STAGE_ACTION_SCHEMA_VERSION) {
    return raw;
  }
  const copy = { ...raw };
  delete copy.schema_version;
  return copy;
}

/**
 * Convert an `analysis-chart/1` chart payload into an `emit_composed_report` stage action payload
 * with the canonical `artifact:...` card ID.
 */
export function normalizeChartToComposedReportAction(chartPayload, meta = {}) {
  if (!isPlainObject(chartPayload) || chartPayload.schema_version !== ANALYSIS_CHART_SCHEMA_VERSION) {
    return null;
  }

  const cleanId = canonicalArtifactCardId(chartPayload.id, {
    sessionId: meta?.sessionId ?? null,
    kind: 'chart',
    seq: meta?.seq ?? 1,
  });
  const flintSpec = isPlainObject(chartPayload.flint_spec) ? chartPayload.flint_spec : null;
  const chartSpec = isPlainObject(flintSpec?.chart_spec) ? flintSpec.chart_spec : null;
  const modelPayload = isPlainObject(chartPayload.model_payload) ? chartPayload.model_payload : null;
  let fallbackTitle = '统计图表';
  if (chartPayload.renderer === 'meta_forest') {
    fallbackTitle = '森林图 (Meta-Analysis)';
  } else if (chartPayload.renderer === 'nomogram') {
    fallbackTitle = typeof modelPayload?.outcomeLabel === 'string' && modelPayload.outcomeLabel.trim()
      ? modelPayload.outcomeLabel.trim()
      : '列线图 (Nomogram)';
  } else if (chartPayload.renderer === 'publication_asset') {
    fallbackTitle = '期刊级矢量图';
  } else if (chartSpec?.chartType) {
    fallbackTitle = String(chartSpec.chartType);
  }
  const title = typeof chartPayload.title === 'string' && chartPayload.title.trim()
    ? chartPayload.title.trim()
    : fallbackTitle;
  const subtitle = typeof chartPayload.subtitle === 'string' && chartPayload.subtitle.trim()
    ? chartPayload.subtitle.trim()
    : undefined;
  const baseProvenance = isPlainObject(chartPayload.provenance) ? { ...chartPayload.provenance } : {};
  // Keep full `script_content` inside `report.chart.provenance`; omit large/raw source code from summary card provenance.
  delete baseProvenance.script_content;

  return {
    action: 'emit_composed_report',
    report: {
      id: cleanId,
      title,
      ...(subtitle ? { subtitle } : {}),
      badge: meta?.toolName === 'run_statistical_chart'
        ? '统计模型图表'
        : (meta?.toolName === 'emit_publication_figure' || chartPayload.renderer === 'publication_asset'
          ? '期刊图表产物'
          : '会话图表产物'),
      blocks: [
        {
          id: 'chart-1',
          kind: 'chart',
          title,
          payload: chartPayload,
        },
      ],
      chart: chartPayload,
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

/**
 * Build a fail-closed normalized `ReportStageCard` from a validated `emit_composed_report` report object.
 */
export function buildComposedReportArtifactCard(report, meta = {}) {
  if (!isPlainObject(report)) return null;
  const explicitViewId = typeof report.viewId === 'string'
    && report.viewId.trim()
    && !report.viewId.includes('..')
    && VIEW_SLUG_RE.test(report.viewId.trim())
    ? report.viewId.trim()
    : null;
  const cardId = explicitViewId
    ? (typeof report.id === 'string' && REPORT_ID_RE.test(report.id.trim()) ? report.id.trim() : explicitViewId)
    : canonicalArtifactCardId(report.id, {
        sessionId: meta?.sessionId ?? null,
        kind: meta?.kind === 'chart' ? 'chart' : 'composed',
        seq: meta?.seq ?? 1,
      });
  const baseProvenance = isPlainObject(report.provenance) ? report.provenance : {};
  const mergedProvenance = {
    ...baseProvenance,
    ...(explicitViewId ? { viewId: explicitViewId } : {}),
    ...(meta?.sessionId ? { sessionId: meta.sessionId } : {}),
    ...(meta?.toolName ? { toolName: meta.toolName } : {}),
    ...(meta?.seq !== undefined ? { seq: meta.seq } : {}),
  };

  return normalizeReportStageCard({
    id: cardId,
    ...(explicitViewId ? { viewId: explicitViewId } : {}),
    ...(report.span ? { span: report.span } : {}),
    kind: 'artifact',
    title: report.title,
    ...(report.subtitle ? { subtitle: report.subtitle } : {}),
    badge: report.badge || '生成式探索块',
    source: 'session_artifact',
    status: 'ready',
    pinned: meta?.pinned === true,
    stale: false,
    ...(Array.isArray(report.blocks) ? { blocks: report.blocks } : {}),
    ...(report.chart ? { chart: report.chart } : {}),
    ...(report.table ? { table: report.table } : {}),
    ...(Object.keys(mergedProvenance).length > 0 ? { provenance: mergedProvenance } : {}),
    ...(meta?.updatedAt !== undefined ? { updatedAt: meta.updatedAt } : {}),
  });
}

/**
 * Build a fail-closed normalized `ReportStageCard` directly from an `analysis-chart/1` chart payload.
 */
export function buildChartArtifactCard(chartPayload, meta = {}) {
  const effectiveToolName = meta?.toolName || 'emit_analysis_chart';
  const action = normalizeChartToComposedReportAction(chartPayload, {
    ...meta,
    toolName: effectiveToolName,
  });
  if (!action) return null;
  return buildComposedReportArtifactCard(action.report, {
    ...meta,
    kind: 'chart',
    toolName: effectiveToolName,
  });
}

/**
 * Parse a `dsh` JSONL session log string into header metadata (`sessionId`, `cwd`) and event objects.
 */
export function parseSessionLogJsonl(logText) {
  if (typeof logText !== 'string' || !logText.trim()) {
    return { sessionId: null, cwd: null, events: [] };
  }
  let sessionId = null;
  let cwd = null;
  const events = [];
  for (const rawLine of logText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isPlainObject(obj)) continue;
    if (obj.type === 'session') {
      if (typeof obj.id === 'string' && obj.id.trim() && !sessionId) {
        sessionId = obj.id.trim();
      }
      if (!cwd) {
        const candidateCwd = obj.cwd ?? obj.meta?.cwd ?? obj.header?.meta?.cwd;
        if (typeof candidateCwd === 'string' && candidateCwd.trim()) {
          cwd = candidateCwd.trim();
        }
      }
      continue;
    }
    events.push(obj);
  }
  return { sessionId, cwd, events };
}

/**
 * Correlate `tool/call` (and `assistant/message` `tool_use` blocks) with non-error `tool/result`
 * JSON object payloads across either a raw JSONL string or a pre-parsed event array.
 */
export function extractSessionToolOutputs(eventsOrLogText, options = {}) {
  let events;
  let sessionId = typeof options?.sessionId === 'string' && options.sessionId.trim()
    ? options.sessionId.trim()
    : null;

  if (typeof eventsOrLogText === 'string') {
    const parsed = parseSessionLogJsonl(eventsOrLogText);
    events = parsed.events;
    sessionId = sessionId ?? parsed.sessionId;
  } else if (Array.isArray(eventsOrLogText)) {
    events = eventsOrLogText;
  } else {
    return { sessionId, outputs: [] };
  }

  const callNameById = new Map();
  const outputs = [];
  let currentTurnIndex = -1;
  let eventIndex = 0;

  for (let idx = 0; idx < events.length; idx += 1) {
    const ev = events[idx];
    if (!isPlainObject(ev)) continue;
    const type = typeof ev.type === 'string' ? ev.type : '';
    const data = isPlainObject(ev.data) ? ev.data : ev;

    if (type === 'session') {
      if (typeof ev.id === 'string' && ev.id.trim() && !sessionId) {
        sessionId = ev.id.trim();
      }
      continue;
    }

    eventIndex += 1;
    const seq = typeof ev.seq === 'number' && Number.isFinite(ev.seq) ? ev.seq : eventIndex;

    if (type === 'user/message' || type === 'user_message') {
      const source = isPlainObject(data.source) ? data.source : null;
      const kind = typeof source?.kind === 'string' ? source.kind : 'user';
      if (kind === 'user') {
        const text = extractTextFromContent(data.content ?? data.text ?? '').trim();
        if (text) currentTurnIndex += 1;
      }
      continue;
    }

    if (type === 'tool/call' || type === 'tool_call' || type === 'tool/use' || type === 'tool_use') {
      const msg = isPlainObject(data.message) ? data.message : null;
      const msgSrc = isPlainObject(msg?.source) ? msg.source : null;
      const name = String(data.name ?? data.tool ?? data.toolName ?? msg?.name ?? '');
      const callId = data.callId ?? data.id ?? data.tool_use_id ?? msgSrc?.callId;
      if (callId && name) callNameById.set(String(callId), name);
      continue;
    }

    if (type === 'assistant/message' || type === 'assistant_message') {
      const msg = isPlainObject(data.message) ? data.message : null;
      const blocks = msg?.content ?? data.content;
      if (Array.isArray(blocks)) {
        for (const block of blocks) {
          if (isPlainObject(block) && (block.type === 'tool_use' || block.type === 'tool-call')) {
            const callId = block.id ?? block.callId;
            const name = block.name ?? block.tool;
            if (callId && name) callNameById.set(String(callId), String(name));
          }
        }
      }
      continue;
    }

    if (type !== 'tool/result' && type !== 'tool_result') continue;

    const msg = isPlainObject(data.message) ? data.message : null;
    const msgSrc = isPlainObject(msg?.source) ? msg.source : null;
    const callId = data.callId ?? data.tool_use_id ?? msgSrc?.callId;
    const isError = data.isError === true || data.is_error === true || msg?.isError === true || data.error !== undefined;
    if (isError) continue;

    const directName = data.name ?? data.tool ?? data.toolName;
    const toolName = directName
      ? String(directName)
      : (callId && callNameById.has(String(callId)) ? callNameById.get(String(callId)) : '');

    let rawPayload = data.output ?? data.result ?? null;
    if (rawPayload === null) {
      const msgContent = msg?.content ?? data.content;
      let hadErrorBlock = false;
      if (Array.isArray(msgContent)) {
        for (const block of msgContent) {
          if (isPlainObject(block) && block.type === 'tool_result') {
            if (block.is_error === true || block.isError === true) {
              hadErrorBlock = true;
              rawPayload = null;
              break;
            }
            const extracted = extractTextFromContent(block.content);
            if (extracted) {
              rawPayload = extracted;
              break;
            }
          }
        }
      }
      if (!hadErrorBlock && rawPayload === null) {
        const text = extractTextFromContent(msgContent);
        if (text) rawPayload = text;
      }
    }

    const parsed = tryParseJsonObject(rawPayload);
    if (!parsed) continue;
    outputs.push({
      toolName,
      payload: parsed,
      seq,
      turnIndex: Math.max(0, currentTurnIndex),
    });
  }

  return { sessionId, outputs };
}

function extractFocusedEntityHint(parsed) {
  if (parsed.entity === null || parsed.clear === true) return null;
  if (isPlainObject(parsed.entity)) {
    const key = typeof parsed.entity.key === 'string' ? parsed.entity.key.trim() : '';
    const value = parsed.entity.value !== undefined && parsed.entity.value !== null
      ? String(parsed.entity.value).trim()
      : '';
    if (!key || !value) return undefined;
    const label = typeof parsed.entity.label === 'string' && parsed.entity.label.trim()
      ? parsed.entity.label.trim()
      : undefined;
    return { key, value, ...(label ? { label } : {}) };
  }
  if (parsed.action === 'focus_entity') {
    const rawKey = parsed.key ?? parsed.entityKey;
    const rawVal = parsed.value ?? parsed.entityValue;
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    const value = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : '';
    if (!key || !value) return undefined;
    const rawLabel = parsed.label ?? parsed.entityLabel;
    const label = typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim() : undefined;
    return { key, value, ...(label ? { label } : {}) };
  }
  return undefined;
}

/**
 * Extract canonical stage-relevant events (`analysis_chart` and `stage_action`) from a `dsh`
 * JSONL session log string or event array with per-turn attribution and canonical artifact IDs.
 */
export function extractSessionStageOutputs(eventsOrLogText, options = {}) {
  const { sessionId, outputs } = extractSessionToolOutputs(eventsOrLogText, options);
  const stageEvents = [];

  for (const { toolName, payload, seq, turnIndex } of outputs) {
    // 1. `analysis-chart/1` chart output (direct, `{ chart }`, `{ analysis_chart }`, or `{ analysis_charts }`)
    const isChartTool = CHART_TOOL_NAME_SET.has(toolName)
      || toolName.includes('flint')
      || toolName.includes('analysis_chart');
    const chartCandidates = extractAnalysisChartCandidates(payload, { allowWrapped: isChartTool });
    if (chartCandidates.length > 0) {
      const effectiveToolName = toolName || 'emit_analysis_chart';
      for (let idx = 0; idx < chartCandidates.length; idx += 1) {
        const chartObj = chartCandidates[idx];
        const effectiveSeq = chartCandidates.length === 1 ? seq : `${seq}-${idx + 1}`;
        const composedAction = normalizeChartToComposedReportAction(chartObj, {
          sessionId,
          toolName: effectiveToolName,
          seq: effectiveSeq,
        });
        if (composedAction) {
          stageEvents.push({
            id: chartCandidates.length === 1
              ? `${sessionId || 'log'}:chart:${seq}`
              : `${sessionId || 'log'}:chart:${seq}:${idx + 1}`,
            kind: 'analysis_chart',
            action: 'emit_composed_report',
            sessionId,
            turnIndex,
            seq,
            toolName: effectiveToolName,
            reportId: composedAction.report.id,
            title: composedAction.report.title,
            rawAction: composedAction,
            chart: chartObj,
          });
        }
      }
      continue;
    }

    // 2. `emit_stage_action` / `stage-action/1`
    if (toolName === STAGE_ACTION_TOOL_NAME || payload.schema_version === STAGE_ACTION_SCHEMA_VERSION) {
      const actionName = typeof payload.action === 'string' ? payload.action.trim() : '';
      if (!actionName) continue;

      const reportObj = isPlainObject(payload.report) ? payload.report : null;
      let reportId;
      let title;
      if (actionName === 'emit_composed_report') {
        const targetObj = reportObj ?? payload;
        const rawReportId = typeof targetObj.id === 'string' && targetObj.id.trim()
          ? targetObj.id.trim()
          : (typeof targetObj.reportId === 'string' && targetObj.reportId.trim()
            ? targetObj.reportId.trim()
            : (typeof payload.reportId === 'string' && payload.reportId.trim() ? payload.reportId.trim() : undefined));
        reportId = canonicalArtifactCardId(rawReportId, { sessionId, kind: 'composed', seq });
        title = typeof targetObj.title === 'string' && targetObj.title.trim()
          ? targetObj.title.trim()
          : undefined;
      } else {
        reportId = typeof payload.reportId === 'string' && payload.reportId.trim()
          ? payload.reportId.trim()
          : (typeof reportObj?.id === 'string' && reportObj.id.trim() ? reportObj.id.trim() : undefined);
        title = typeof reportObj?.title === 'string' && reportObj.title.trim()
          ? reportObj.title.trim()
          : undefined;
      }

      const rawViewId = payload.stageViewId !== undefined ? payload.stageViewId : payload.viewId;
      const stageViewId = typeof rawViewId === 'string' && rawViewId.trim() ? rawViewId.trim() : undefined;
      const focusedEntity = extractFocusedEntityHint(payload);

      stageEvents.push({
        id: `${sessionId || 'log'}:stage:${seq}`,
        kind: 'stage_action',
        action: actionName,
        sessionId,
        turnIndex,
        seq,
        toolName: toolName || STAGE_ACTION_TOOL_NAME,
        rawAction: payload,
        ...(reportId ? { reportId } : {}),
        ...(title ? { title } : {}),
        ...(stageViewId ? { stageViewId } : {}),
        ...(focusedEntity !== undefined ? { focusedEntity } : {}),
      });
    }
  }

  return stageEvents;
}

/**
 * Extract deduplicated, fail-closed normalized artifact `ReportStageCard[]` from a session log
 * or event array (`analysis-chart/1` and `emit_composed_report`).
 */
export function extractSessionArtifactCards(eventsOrLogText, options = {}) {
  const stageEvents = extractSessionStageOutputs(eventsOrLogText, options);
  const cardsById = new Map();

  for (const evt of stageEvents) {
    if (evt.kind === 'analysis_chart') {
      const card = buildChartArtifactCard(evt.chart, {
        sessionId: evt.sessionId,
        toolName: evt.toolName,
        seq: evt.seq,
        updatedAt: options?.updatedAt,
      });
      if (card) cardsById.set(card.id, card);
      continue;
    }

    if (evt.kind === 'stage_action' && evt.action === 'emit_composed_report') {
      const unwrapped = unwrapStageActionEnvelope(evt.rawAction);
      const validated = validateStageAction(unwrapped);
      if (!validated.ok || validated.action.action !== 'emit_composed_report') continue;
      const card = buildComposedReportArtifactCard(validated.action.report, {
        sessionId: evt.sessionId,
        toolName: evt.toolName,
        seq: evt.seq,
        updatedAt: options?.updatedAt,
      });
      if (card) cardsById.set(card.id, card);
    }
  }

  return [...cardsById.values()];
}
