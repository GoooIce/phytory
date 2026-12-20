// Turn-level projection of a dsh session log. The trace view and the canvas
// mirror both read this: a turn owns its user message, assistant text and the
// paired tool calls/results. Evidence is projected from submit_answer results
// with the same record.ts code the rest of the workbench uses.

import {
  DOMAIN_DOC_RECEIPT_SCHEMA,
  DOMAIN_DOC_TOOL_NAME,
  type DomainDocReceipt,
} from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import {
  extractScreenInkMetadataMarkers,
  parseScreenInkAttachmentFilename,
  stripScreenInkMetadataMarkers,
} from '../../../packages/workbench-protocols/src/screen-ink-contract.mjs';
import { evidenceFromTools } from './evidence/record.ts';
import type { EvidenceRecord, EvidenceValidation } from './evidence/types.ts';

export interface SessionToolResult {
  source?: { kind?: string; callId?: string };
  toolCallId?: string;
  isError?: boolean;
  content?: unknown;
  [key: string]: unknown;
}

export interface SessionTool {
  name: string;
  call: string;
  result: string;
  callId?: string;
  /** Preserve the native wrapper; body text alone cannot establish success. */
  resultMessage?: SessionToolResult;
  callSeq?: number;
  resultSeq?: number;
  step?: number;
  detail?: string | null;
  resultMeta?: Record<string, unknown> | null;
  resultError?: unknown;
  resultIsError?: boolean;
  denied?: boolean;
}

export interface SessionInFlightTool {
  callId: string;
  name: string;
  call: string;
  detail?: string | null;
  seq: number;
  step: number;
  at?: string;
}

export interface SessionToolTimelineEntry {
  seq: number;
  step: number;
  tool: string;
  callId?: string;
  detail?: string;
  status: 'running' | 'done';
}

export interface SessionRetryState {
  attempt: number;
  hint: string | null;
}

export interface SessionObservedApproval {
  id: string;
  toolName: string;
  callId?: string;
  reason?: string;
  arguments: string | null;
  outcome: string | null;
}

export interface SessionToolResultSupplement {
  meta: Record<string, unknown> | null;
  error: unknown;
  isError: boolean;
}

export interface SessionQaQuestionRecord {
  id: string;
  question: string;
  header?: string;
  detail?: string;
  options?: Array<{ label: string; description?: string; recommended?: boolean }>;
  multiSelect: boolean;
  [key: string]: unknown;
}

export interface SessionQaResultPayload {
  cancelled?: boolean;
  answers?: Array<{ id: string; selected: string[]; custom?: string }>;
}

export interface SessionQaResultRecord {
  callIds: string[];
  seq?: number;
  message: Record<string, unknown>;
  payload: SessionQaResultPayload | null;
}

export interface SessionToolCallSeqRecord {
  callId: string;
  name: string;
  seq?: number;
}

export interface SessionQaCallRecord {
  callId: string;
  seq?: number;
  rawArguments: unknown;
  questions?: SessionQaQuestionRecord[];
  resultMessage?: Record<string, unknown>;
  results?: SessionQaResultRecord[];
}

export interface SessionActivitySummary {
  stepCount: number;
  completedToolCount: number;
  lastTool?: string | null;
  lastToolDetail?: string | null;
  pendingTool?: string | null;
  pendingToolDetail?: string | null;
  activeRetry: SessionRetryState | null;
  inFlightTools: SessionInFlightTool[];
  toolTimeline: SessionToolTimelineEntry[];
}

export type TraceRole = 'user' | 'assistant' | 'tool' | 'turn' | 'system' | 'event';

export interface TraceRow {
  index: number;
  type: string;
  role: TraceRole;
  title: string;
  text: string;
  tool?: string;
  status?: 'ok' | 'error' | 'running';
  seq: number | null;
  /** Harness turn this row belongs to; lets a row find its canvas node. */
  turn: number | null;
}

export interface SessionScreenInkSnapshot {
  snapshotId: string;
  source?: string;
  apps?: string[];
  capturedAt?: string;
  keyframeId?: string;
}

export interface SessionTurn {
  index: number;
  turn: number | null;
  question: string;
  response: string;
  itemIds: string[];
  tools: SessionTool[];
  /** Structured Screen Ink composite snapshot metadata attached to the user message (ADR-0040 / ADR-0041). */
  screenInkSnapshots?: SessionScreenInkSnapshot[];
  /** Durable admission identity; never inferred from the question text. */
  requestId?: string;
  userMessageId?: string;
  startSeq?: number;
  endSeq?: number;
  /** The host emitted turn/end even when it omitted a sequence or reason. */
  finished?: boolean;
  endReason?: string;
  /** Human-readable error diagnostic captured from turn/end or llm/retry failure payloads. */
  endError?: string;
  at?: string;
  inFlightTools?: SessionInFlightTool[];
  toolTimeline?: SessionToolTimelineEntry[];
  stepCount?: number;
  completedToolCount?: number;
  lastTool?: string | null;
  lastToolDetail?: string | null;
  pendingTool?: string | null;
  pendingToolDetail?: string | null;
  activeRetry?: SessionRetryState | null;
  approvals?: SessionObservedApproval[];
  deniedCallIds?: string[];
}

export interface SessionTurnIdentity {
  sourceId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
}

/** One durable admission key for import, observation and persisted recovery.
 * Legacy turns remain readable, but an index or question cannot supply identity. */
export function identityForTurn(turn: Pick<SessionTurn, 'requestId' | 'userMessageId'>,
  sessionId: string): SessionTurnIdentity | null {
  if (!sessionId || !turn.requestId || !turn.userMessageId) return null;
  return { sourceId: `canvas-answer:${encodeURIComponent(sessionId)}:${encodeURIComponent(turn.userMessageId)}`,
    sessionId, requestId: turn.requestId, userMessageId: turn.userMessageId };
}

export interface ParsedSession {
  sessionId: string | null;
  cwd: string | null;
  title: string | null;
  agentPreset?: string | null;
  turns: SessionTurn[];
  latestTokens?: number;
  deniedCallIds?: string[];
  toolSupplementsByCallId?: Record<string, SessionToolResultSupplement>;
  qaCalls?: SessionQaCallRecord[];
  toolCallRecords?: SessionToolCallSeqRecord[];
  toolResultRecords?: SessionQaResultRecord[];
  domainReceipts?: DomainDocReceipt[];
  sessionActivity?: SessionActivitySummary;
  traceRows?: TraceRow[];
}

export interface SessionLogDecoderOptions {
  includeTrace?: boolean;
}

export interface SessionLogDecoder {
  appendChunk(chunk: string): void;
  appendEvent(event: Record<string, unknown>): void;
  appendEvents(events: ReadonlyArray<Record<string, unknown>>): void;
  snapshot(): ParsedSession;
  finish(): ParsedSession;
  reset(): void;
}

interface Event {
  type?: string;
  seq?: number;
  time?: number;
  id?: string;
  cwd?: string;
  agentPreset?: string;
  data?: Record<string, any>;
}

const MAX_TRACE_ROWS = 400;
const MAX_TRACE_TEXT = 4000;
const DENIED_OUTCOME_RE = /deny|denied|reject|rejected|cancel/i;

function asRecord(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

/**
 * Canonical `callId` extraction from a `tool/result` payload.
 * Order: `message.source.callId` -> `message.toolCallId` -> `data.callId`.
 */
export function extractToolResultCallId(
  data: Record<string, unknown> | null | undefined,
  message?: Record<string, unknown> | null,
): string | null {
  const msg = message === undefined ? asRecord(data?.message) : asRecord(message);
  const src = asRecord(msg?.source);
  if (typeof src?.callId === 'string' && src.callId !== '') return src.callId;
  if (typeof msg?.toolCallId === 'string' && msg.toolCallId !== '') return msg.toolCallId;
  if (typeof data?.callId === 'string' && data.callId !== '') return data.callId;
  return null;
}

function extractScreenInkSnapshotsFromUserData(data: Record<string, any>): SessionScreenInkSnapshot[] {
  const seen = new Set<string>();
  const out: SessionScreenInkSnapshot[] = [];

  const pushCandidate = (raw: unknown) => {
    const rec = asRecord(raw);
    if (!rec) return;
    const snapshotId = typeof rec.snapshotId === 'string' && rec.snapshotId.trim()
      ? rec.snapshotId.trim()
      : (typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '');
    if (!snapshotId || seen.has(snapshotId)) return;
    seen.add(snapshotId);
    const source = typeof rec.source === 'string' && rec.source.trim()
      ? rec.source.trim()
      : (typeof rec.snapshotSource === 'string' && rec.snapshotSource.trim() ? rec.snapshotSource.trim() : undefined);
    const rawApps = Array.isArray(rec.apps) ? rec.apps : [];
    const appsSet = new Set<string>();
    for (const item of rawApps) {
      if (typeof item === 'string' && item.trim()) appsSet.add(item.trim());
    }
    if (typeof rec.appName === 'string' && rec.appName.trim()) appsSet.add(rec.appName.trim());
    if (typeof rec.app === 'string' && rec.app.trim()) appsSet.add(rec.app.trim());
    const apps = appsSet.size > 0 ? [...appsSet] : undefined;
    const capturedAt = typeof rec.capturedAt === 'string' && rec.capturedAt.trim()
      ? rec.capturedAt.trim()
      : (typeof rec.timestamp === 'string' && rec.timestamp.trim() ? rec.timestamp.trim() : undefined);
    const keyframeId = typeof rec.keyframeId === 'string' && rec.keyframeId.trim()
      ? rec.keyframeId.trim()
      : undefined;
    out.push({
      snapshotId,
      ...(source ? { source } : {}),
      ...(apps ? { apps } : {}),
      ...(capturedAt ? { capturedAt } : {}),
      ...(keyframeId ? { keyframeId } : {}),
    });
  };

  const structuredCandidates: unknown[] = [];
  const filenameFallbackCandidates: Array<{ snapshotId: string; source: string }> = [];
  const textMarkers: Array<Record<string, unknown>> = [];
  const namedAttachmentSnapshotIds = new Set<string>();
  let realAttachmentCount = 0;
  let unnamedRealAttachmentCount = 0;

  const recordNamedId = (raw: unknown): boolean => {
    const rec = asRecord(raw);
    if (!rec) return false;
    const id = typeof rec.snapshotId === 'string' && rec.snapshotId.trim()
      ? rec.snapshotId.trim()
      : (typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '');
    if (!id) return false;
    namedAttachmentSnapshotIds.add(id);
    return true;
  };

  if (Array.isArray(data.screenInkSnapshots)) {
    for (const item of data.screenInkSnapshots) {
      structuredCandidates.push(item);
      if (recordNamedId(item)) realAttachmentCount += 1;
    }
  }
  const meta = asRecord(data.metadata);
  if (Array.isArray(meta?.screenInkSnapshots)) {
    for (const item of meta.screenInkSnapshots) {
      structuredCandidates.push(item);
      if (recordNamedId(item)) realAttachmentCount += 1;
    }
  }
  if (Array.isArray(data.attachments)) {
    for (const item of data.attachments) {
      const rec = asRecord(item);
      if (!rec) continue;
      realAttachmentCount += 1;
      let matchedNamed = false;
      if (rec.kind === 'screen-ink-snapshot') {
        structuredCandidates.push(rec);
        matchedNamed = recordNamedId(rec);
      } else if (asRecord(rec.screenInk)) {
        structuredCandidates.push(rec.screenInk);
        matchedNamed = recordNamedId(rec.screenInk);
      } else if (typeof rec.name === 'string') {
        const parsedName = parseScreenInkAttachmentFilename(rec.name);
        if (parsedName) {
          namedAttachmentSnapshotIds.add(parsedName.snapshotId);
          filenameFallbackCandidates.push({
            snapshotId: parsedName.snapshotId,
            source: 'screen-ink-attachment',
          });
          matchedNamed = true;
        }
      }
      if (!matchedNamed) unnamedRealAttachmentCount += 1;
    }
  }
  if (typeof data.content === 'string') {
    for (const marker of extractScreenInkMetadataMarkers(data.content)) {
      textMarkers.push(marker as unknown as Record<string, unknown>);
    }
  }
  if (Array.isArray(data.content)) {
    for (const block of data.content) {
      const rec = asRecord(block);
      if (!rec) continue;
      if (rec.type === 'text' && typeof rec.text === 'string') {
        for (const marker of extractScreenInkMetadataMarkers(rec.text)) {
          textMarkers.push(marker as unknown as Record<string, unknown>);
        }
      } else if (rec.type === 'screen_ink_snapshot') {
        realAttachmentCount += 1;
        structuredCandidates.push(rec);
        if (!recordNamedId(rec)) unnamedRealAttachmentCount += 1;
      } else if (asRecord(rec.screenInk)) {
        realAttachmentCount += 1;
        structuredCandidates.push(rec.screenInk);
        if (!recordNamedId(rec.screenInk)) unnamedRealAttachmentCount += 1;
      } else {
        const attachment = asRecord(rec.attachment);
        const blockMeta = asRecord(rec.metadata);
        const isAttachmentBlock = Boolean(
          attachment
          || rec.type === 'image'
          || rec.type === 'file'
          || blockMeta?.kind === 'screen-ink-snapshot',
        );
        if (!isAttachmentBlock) continue;
        realAttachmentCount += 1;
        let matchedNamed = false;
        if (attachment) {
          if (attachment.kind === 'screen-ink-snapshot') {
            structuredCandidates.push(attachment);
            matchedNamed = recordNamedId(attachment) || matchedNamed;
          } else if (asRecord(attachment.screenInk)) {
            structuredCandidates.push(attachment.screenInk);
            matchedNamed = recordNamedId(attachment.screenInk) || matchedNamed;
          } else if (typeof attachment.name === 'string') {
            const parsedName = parseScreenInkAttachmentFilename(attachment.name);
            if (parsedName) {
              namedAttachmentSnapshotIds.add(parsedName.snapshotId);
              filenameFallbackCandidates.push({
                snapshotId: parsedName.snapshotId,
                source: 'screen-ink-attachment',
              });
              matchedNamed = true;
            }
          }
        }
        if (blockMeta?.kind === 'screen-ink-snapshot') {
          structuredCandidates.push(blockMeta);
          matchedNamed = recordNamedId(blockMeta) || matchedNamed;
        }
        if (!matchedNamed) unnamedRealAttachmentCount += 1;
      }
    }
  }

  for (const item of structuredCandidates) pushCandidate(item);

  // Anti-forgery: HTML comment metadata markers are ONLY honored when backed by
  // a real uploaded image/file attachment on this user message.
  if (realAttachmentCount > 0 && textMarkers.length > 0) {
    let remainingUnnamedBudget = unnamedRealAttachmentCount;
    for (const marker of textMarkers) {
      const markerId = typeof marker.snapshotId === 'string' && marker.snapshotId.trim()
        ? marker.snapshotId.trim()
        : '';
      if (!markerId) continue;
      if (namedAttachmentSnapshotIds.has(markerId)) {
        pushCandidate(marker);
      } else if (remainingUnnamedBudget > 0) {
        remainingUnnamedBudget -= 1;
        pushCandidate(marker);
      }
    }
  }

  for (const fallback of filenameFallbackCandidates) pushCandidate(fallback);

  return out;
}

function partsText(content: unknown, depth = 0): string {
  if (typeof content === 'string') return stripScreenInkMetadataMarkers(content);
  if (!Array.isArray(content) || depth > 3) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return stripScreenInkMetadataMarkers(part);
      const record = asRecord(part);
      if (record === null) return '';
      if (record.type === 'text' && typeof record.text === 'string') {
        return stripScreenInkMetadataMarkers(record.text);
      }
      if (record.type === 'image') return '[image omitted]';
      if (record.type === 'reasoning') return '';
      if (record.content !== undefined) return partsText(record.content, depth + 1);
      if (typeof record.text === 'string') return partsText(record.text, depth + 1);
      return '';
    })
    .filter((part) => part !== '')
    .join('\n');
}

function timeOf(event: Event): string | undefined {
  return typeof event.time === 'number' ? new Date(event.time).toISOString() : undefined;
}

function extractToolDetail(data: Record<string, unknown>): string | null {
  const rawArgs = data.arguments ?? data.args ?? data.input;
  let parsed: Record<string, unknown> | null = null;
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    parsed = rawArgs as Record<string, unknown>;
  } else if (typeof rawArgs === 'string' && rawArgs.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(rawArgs);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj as Record<string, unknown>;
    } catch { /* ignore malformed partial JSON */ }
  }
  const candidate = (typeof data.description === 'string' && data.description.trim())
    || (typeof parsed?.description === 'string' && parsed.description.trim())
    || (typeof parsed?.path === 'string' && parsed.path.trim().split('/').pop())
    || (typeof parsed?.file_path === 'string' && parsed.file_path.trim().split('/').pop())
    || null;
  if (!candidate) return null;
  const clean = candidate.replace(/\s+/g, ' ').trim();
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean;
}

function extractRetryHint(data?: Record<string, unknown>): string | null {
  if (!data) return null;
  const errObj = asRecord(data.error);
  const raw = (typeof data.error === 'string' ? data.error : null)
    ?? (typeof errObj?.message === 'string' ? errObj.message : null)
    ?? (typeof data.message === 'string' ? data.message : null)
    ?? (typeof data.reason === 'string' ? data.reason : null);
  if (!raw) return null;
  const httpMatch = raw.match(/\bHTTP\s*(\d{3})\b/i);
  if (httpMatch) return `HTTP ${httpMatch[1]}`;
  const clean = raw.replace(/\s+/g, ' ').trim();
  return clean.length > 40 ? `${clean.slice(0, 39)}…` : clean;
}

function isDomainDocReceipt(value: unknown): value is DomainDocReceipt {
  const rec = asRecord(value);
  if (!rec) return false;
  return (
    rec.schema_version === DOMAIN_DOC_RECEIPT_SCHEMA
    && typeof rec.receiptId === 'string'
    && (rec.target === 'glossary' || rec.target === 'adr')
    && typeof rec.relativePath === 'string'
  );
}

function traceTextOfContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((block) => {
        if (typeof block === 'string') return block;
        const record = asRecord(block);
        if (record === null) return '';
        if (typeof record.text === 'string') return record.text;
        if (typeof record.content === 'string') return record.content;
        if (record.type === 'tool_use' || record.type === 'tool-call') {
          return `[tool] ${String(record.name ?? record.tool ?? 'tool')} ${JSON.stringify(record.input ?? record.arguments ?? {})}`;
        }
        if (record.type === 'tool_result') return traceTextOfContent(record.content);
        return '';
      })
      .filter((part) => part !== '')
      .join('\n');
  }
  const record = asRecord(value);
  if (record !== null) {
    if (typeof record.text === 'string') return record.text;
    if (record.content !== undefined) return traceTextOfContent(record.content);
  }
  return '';
}

function clipTraceText(value: string): string {
  return value.length > MAX_TRACE_TEXT ? `${value.slice(0, MAX_TRACE_TEXT)}…` : value;
}

function traceRowOfEvent(event: Record<string, any>, index: number, turn: number | null): TraceRow | null {
  const type = typeof event.type === 'string' ? event.type : 'event';
  if (type === 'session') return null;
  const data = asRecord(event.data) ?? event;
  const seq = typeof event.seq === 'number' ? event.seq : null;
  const base = { index, type, seq, turn };

  if (type === 'user/message' || type === 'user_message') {
    return { ...base, role: 'user', title: type, text: clipTraceText(traceTextOfContent(data.content ?? data.text ?? data)) };
  }
  if (type === 'assistant/message' || type === 'assistant_message') {
    return { ...base, role: 'assistant', title: type, text: clipTraceText(traceTextOfContent(data.content ?? data.text ?? data.message ?? data)) };
  }
  if (type === 'tool/call' || type === 'tool_call' || type === 'tool/use' || type === 'tool_use') {
    const name = String(data.name ?? data.tool ?? data.toolName ?? 'tool');
    const query = data.query ?? data.input ?? data.arguments ?? '';
    return { ...base, role: 'tool', title: name, tool: name, status: 'running', text: clipTraceText(typeof query === 'string' ? query : JSON.stringify(query)) };
  }
  if (type === 'tool/result' || type === 'tool_result') {
    const name = String(data.name ?? data.tool ?? data.toolName ?? 'tool');
    const isError = data.isError === true || data.is_error === true || data.error !== undefined;
    return { ...base, role: 'tool', title: name, tool: name, status: isError ? 'error' : 'ok', text: clipTraceText(traceTextOfContent(data.content ?? data.result ?? data.output ?? data)) };
  }
  if (type === 'turn/start' || type === 'turn_start') {
    return { ...base, role: 'turn', title: '回合开始', text: typeof data.turn === 'number' ? `turn ${data.turn}` : '' };
  }
  if (type === 'turn/end' || type === 'turn_end') {
    return { ...base, role: 'turn', title: '回合结束', text: typeof data.turn === 'number' ? `turn ${data.turn}` : '' };
  }
  if (type.includes('error')) {
    return { ...base, role: 'event', title: type, status: 'error', text: clipTraceText(traceTextOfContent(data.error ?? data.message ?? data)) };
  }
  return {
    ...base,
    role: 'event',
    title: type,
    text: clipTraceText(traceTextOfContent(data.content ?? data.text ?? data.message ?? '')),
  };
}

interface MutableActivityScope {
  stepCount: number;
  completedToolCount: number;
  lastTool: string | null;
  lastToolDetail: string | null;
  pendingTool: string | null;
  pendingToolDetail: string | null;
  activeRetry: SessionRetryState | null;
  inFlightByCallId: Map<string, SessionInFlightTool>;
  toolTimeline: SessionToolTimelineEntry[];
  timelineByCallId: Map<string, SessionToolTimelineEntry>;
  callArgumentsById: Map<string, string>;
  approvals: SessionObservedApproval[];
  deniedCallIds: Set<string>;
}

function createActivityScope(): MutableActivityScope {
  return {
    stepCount: 0,
    completedToolCount: 0,
    lastTool: null,
    lastToolDetail: null,
    pendingTool: null,
    pendingToolDetail: null,
    activeRetry: null,
    inFlightByCallId: new Map(),
    toolTimeline: [],
    timelineByCallId: new Map(),
    callArgumentsById: new Map(),
    approvals: [],
    deniedCallIds: new Set(),
  };
}

function deepCloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fallback for non-cloneable values passed via appendEvent
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepCloneValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = deepCloneValue(v);
  }
  return out as T;
}

function cloneInFlightTools(map: Map<string, SessionInFlightTool>): SessionInFlightTool[] {
  return Array.from(map.values(), (item) => ({ ...item }));
}

function cloneTimeline(entries: readonly SessionToolTimelineEntry[]): SessionToolTimelineEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

function cloneApprovals(approvals: readonly SessionObservedApproval[]): SessionObservedApproval[] {
  return approvals.map((item) => ({ ...item }));
}

function cloneTurn(turn: SessionTurn): SessionTurn {
  return {
    ...turn,
    itemIds: [...turn.itemIds],
    tools: turn.tools.map((tool) => ({
      ...tool,
      ...(tool.resultMessage !== undefined ? { resultMessage: deepCloneValue(tool.resultMessage) } : {}),
      ...(tool.resultMeta !== undefined ? { resultMeta: tool.resultMeta ? deepCloneValue(tool.resultMeta) : null } : {}),
      ...(tool.resultError !== undefined ? { resultError: deepCloneValue(tool.resultError) } : {}),
    })),
    ...(turn.screenInkSnapshots !== undefined
      ? {
          screenInkSnapshots: turn.screenInkSnapshots.map((snap) => ({
            ...snap,
            ...(snap.apps ? { apps: [...snap.apps] } : {}),
          })),
        }
      : {}),
    ...(turn.inFlightTools !== undefined ? { inFlightTools: turn.inFlightTools.map((t) => ({ ...t })) } : {}),
    ...(turn.toolTimeline !== undefined ? { toolTimeline: cloneTimeline(turn.toolTimeline) } : {}),
    ...(turn.activeRetry !== undefined ? { activeRetry: turn.activeRetry ? { ...turn.activeRetry } : null } : {}),
    ...(turn.approvals !== undefined ? { approvals: cloneApprovals(turn.approvals) } : {}),
    ...(turn.deniedCallIds !== undefined ? { deniedCallIds: [...turn.deniedCallIds] } : {}),
  };
}

function materializeScopeIntoTurn(turn: SessionTurn, scope: MutableActivityScope): void {
  turn.inFlightTools = cloneInFlightTools(scope.inFlightByCallId);
  turn.toolTimeline = cloneTimeline(scope.toolTimeline);
  turn.stepCount = scope.stepCount;
  turn.completedToolCount = scope.completedToolCount;
  turn.lastTool = scope.lastTool;
  turn.lastToolDetail = scope.lastToolDetail;
  turn.pendingTool = scope.pendingTool;
  turn.pendingToolDetail = scope.pendingToolDetail;
  turn.activeRetry = scope.activeRetry ? { ...scope.activeRetry } : null;
  turn.approvals = turn.startSeq === undefined ? [] : cloneApprovals(scope.approvals);
  turn.deniedCallIds = Array.from(scope.deniedCallIds);
}

function isTurnNonEmpty(turn: SessionTurn | null): turn is SessionTurn {
  return turn !== null && (turn.question !== '' || turn.response !== '' || turn.tools.length > 0);
}

/**
 * Create a single-pass incremental decoder for `dsh` session logs.
 * Accepts either streaming raw text chunks (`appendChunk`) or already-parsed
 * host event objects (`appendEvent` / `appendEvents`) and emits enriched
 * `ParsedSession` snapshots without mutating active state.
 */
export function createSessionLogDecoder(options: SessionLogDecoderOptions = {}): SessionLogDecoder {
  const includeTrace = options.includeTrace === true;

  let sessionId: string | null = null;
  let cwd: string | null = null;
  let title: string | null = null;
  let agentPreset: string | null = null;
  let turns: SessionTurn[] = [];
  let current: SessionTurn | null = null;
  let currentScope: MutableActivityScope | null = null;
  let pendingScope: MutableActivityScope | null = null;
  let turnNumber: number | null = null;
  let startSeq: number | undefined;
  let nextIndex = 0;
  let pendingLine = '';
  let latestTokens = 0;
  let traceTurnNumber: number | null = null;
  let traceRows: TraceRow[] = [];

  const pending = new Map<string, { name: string; call: string; at?: string; seq?: number; step: number; detail: string | null }>();
  const approvalIdToCallId = new Map<string, string>();
  const deniedCallIds = new Set<string>();
  const toolSupplementsByCallId = new Map<string, SessionToolResultSupplement>();
  const qaCalls: SessionQaCallRecord[] = [];
  const qaCallByCallId = new Map<string, SessionQaCallRecord>();
  const toolCallRecords: SessionToolCallSeqRecord[] = [];
  const toolResultRecords: SessionQaResultRecord[] = [];
  const domainReceipts: DomainDocReceipt[] = [];
  const seenDomainReceiptIds = new Set<string>();
  let sessionScope = createActivityScope();

  const flush = () => {
    if (isTurnNonEmpty(current)) {
      if (currentScope !== null) {
        materializeScopeIntoTurn(current, currentScope);
      }
      turns.push(current);
    }
    current = null;
    currentScope = null;
  };

  const ensure = (): SessionTurn => {
    if (current === null) {
      currentScope = pendingScope ?? createActivityScope();
      pendingScope = null;
      current = {
        index: nextIndex,
        turn: turnNumber,
        question: '',
        response: '',
        itemIds: [],
        tools: [],
        ...(startSeq === undefined ? {} : { startSeq }),
      };
      materializeScopeIntoTurn(current, currentScope);
      nextIndex += 1;
    }
    return current;
  };

  const activeScopes = (): MutableActivityScope[] => {
    const list: MutableActivityScope[] = [sessionScope];
    if (currentScope !== null) list.push(currentScope);
    else if (pendingScope !== null) list.push(pendingScope);
    return list;
  };

  const recordTokenUsage = (data: Record<string, any>) => {
    const msgObj = asRecord(data.message);
    const usage = asRecord(data.usage) ?? asRecord(msgObj?.usage);
    if (usage) {
      const total = typeof usage.total_tokens === 'number'
        ? usage.total_tokens
        : typeof usage.totalTokens === 'number'
          ? usage.totalTokens
          : null;
      if (total !== null && Number.isFinite(total) && total > 0) {
        latestTokens = total;
        return;
      }
      const input = typeof usage.input_tokens === 'number'
        ? usage.input_tokens
        : (typeof usage.inputTokens === 'number' ? usage.inputTokens : 0);
      const output = typeof usage.output_tokens === 'number'
        ? usage.output_tokens
        : (typeof usage.outputTokens === 'number' ? usage.outputTokens : 0);
      const cacheRead = typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0;
      const sum = input + output + cacheRead;
      if (sum > 0) latestTokens = sum;
    } else if (typeof data.contextTokens === 'number' && Number.isFinite(data.contextTokens) && data.contextTokens > 0) {
      latestTokens = data.contextTokens;
    }
  };

  const processEvent = (rawEvent: unknown) => {
    const event = asRecord(rawEvent) as Event | null;
    if (event === null) return;

    if (includeTrace) {
      const traceData: Record<string, any> = asRecord(event.data) ?? (event as Record<string, any>);
      if ((event.type === 'turn/start' || event.type === 'turn_start') && typeof traceData.turn === 'number') {
        traceTurnNumber = traceData.turn;
      }
      if (traceRows.length < MAX_TRACE_ROWS) {
        const row = traceRowOfEvent(event, traceRows.length, traceTurnNumber);
        if (row !== null) traceRows.push(row);
      }
    }

    const data = asRecord(event.data) ?? {};
    if (asRecord(event.data) !== null) {
      recordTokenUsage(data);
    }

    if (event.type === 'session' && typeof event.id === 'string') {
      sessionId = sessionId ?? event.id;
      cwd = cwd ?? (typeof event.cwd === 'string' ? event.cwd : null);
      if (typeof event.agentPreset === 'string' && event.agentPreset.trim()) {
        agentPreset = event.agentPreset.trim();
      }
      return;
    }
    if (event.type === 'agent-preset/selected' && typeof data.agentPreset === 'string' && data.agentPreset.trim()) {
      agentPreset = data.agentPreset.trim();
      return;
    }
    if (event.type === 'session/title' && typeof data.title === 'string') {
      title = title ?? data.title;
      return;
    }
    if (event.type === 'turn/start') {
      turnNumber = typeof data.turn === 'number' ? data.turn : turnNumber;
      startSeq = event.seq;
      if (current === null) {
        pendingScope = createActivityScope();
      }
      return;
    }
    if (event.type === 'step/start') {
      for (const scope of activeScopes()) {
        scope.stepCount += 1;
        scope.activeRetry = null;
      }
      return;
    }
    if (event.type === 'user/message') {
      const source = asRecord(data.source);
      const kind = typeof source?.kind === 'string' ? source.kind : 'user';
      if (kind !== 'user') return;
      const question = partsText(data.content).trim();
      const screenInkSnapshots = extractScreenInkSnapshotsFromUserData(data);
      if (question === '' && screenInkSnapshots.length === 0) return;
      flush();
      const turn = ensure();
      turn.question = question;
      if (screenInkSnapshots.length > 0) {
        turn.screenInkSnapshots = screenInkSnapshots;
      }
      turn.at = timeOf(event);
      if (typeof source?.rpcId === 'string') turn.requestId = source.rpcId;
      if (typeof data.id === 'string') turn.userMessageId = data.id;
      if (typeof data.id === 'string') turn.itemIds.push(data.id);
      return;
    }
    if (event.type === 'assistant/message') {
      for (const scope of activeScopes()) {
        scope.activeRetry = null;
      }
      if (current === null) return;
      const turn = current;
      const message = asRecord(data.message) ?? {};
      const textPart = partsText(message.content).trim();
      if (typeof message.id === 'string') turn.itemIds.push(message.id);
      if (textPart !== '') turn.response = turn.response === '' ? textPart : `${turn.response}\n\n${textPart}`;
      return;
    }
    if (event.type === 'tool/call') {
      const hasName = typeof data.name === 'string';
      const detail = hasName ? extractToolDetail(data) : null;
      const seqNum = typeof event.seq === 'number' ? event.seq : undefined;
      const callStr = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {});
      const callIdStr = typeof data.callId === 'string' && data.callId !== '' ? data.callId : undefined;

      if (hasName) {
        for (const scope of activeScopes()) {
          scope.lastTool = data.name;
          scope.lastToolDetail = detail;
          scope.pendingTool = data.name;
          scope.pendingToolDetail = detail;
          scope.activeRetry = null;
          const entry: SessionToolTimelineEntry = {
            seq: seqNum ?? scope.toolTimeline.length + 1,
            step: Math.max(1, scope.stepCount),
            tool: data.name,
            ...(callIdStr ? { callId: callIdStr } : {}),
            ...(detail ? { detail } : {}),
            status: 'running',
          };
          scope.toolTimeline.push(entry);
          if (callIdStr) {
            scope.timelineByCallId.set(callIdStr, entry);
          }
          if (callIdStr && seqNum !== undefined) {
            const scopeStart = scope === currentScope ? current?.startSeq : startSeq;
            if (scope === sessionScope || (scopeStart !== undefined && seqNum >= scopeStart)) {
              scope.callArgumentsById.set(callIdStr, callStr);
            }
          }
          if (callIdStr) {
            scope.inFlightByCallId.set(callIdStr, {
              callId: callIdStr,
              name: data.name,
              call: callStr,
              ...(detail !== null ? { detail } : {}),
              seq: seqNum ?? scope.toolTimeline.length,
              step: Math.max(1, scope.stepCount),
              at: timeOf(event),
            });
          }
        }
      } else if (callIdStr && seqNum !== undefined) {
        for (const scope of activeScopes()) {
          const scopeStart = scope === currentScope ? current?.startSeq : startSeq;
          if (scope === sessionScope || (scopeStart !== undefined && seqNum >= scopeStart)) {
            scope.callArgumentsById.set(callIdStr, callStr);
          }
        }
      }

      if (typeof data.callId === 'string' && typeof data.name === 'string') {
        if (data.callId !== '') {
          toolCallRecords.push({
            callId: data.callId,
            name: data.name,
            ...(seqNum !== undefined ? { seq: seqNum } : {}),
          });
        }
        const turnScope = currentScope ?? pendingScope;
        pending.set(data.callId, {
          name: data.name,
          call: callStr,
          at: timeOf(event),
          ...(seqNum !== undefined ? { seq: seqNum } : {}),
          step: Math.max(1, turnScope?.stepCount ?? sessionScope.stepCount),
          detail,
        });
        if (data.name === 'ask_user_question' && data.callId !== '') {
          let parsedQuestions: SessionQaQuestionRecord[] | undefined;
          try {
            const parsedArgs = typeof data.arguments === 'string'
              ? asRecord(JSON.parse(data.arguments))
              : asRecord(data.arguments);
            const rawQuestions = parsedArgs?.questions;
            if (
              Array.isArray(rawQuestions)
              && rawQuestions.length > 0
              && !rawQuestions.some((item) => {
                const q = asRecord(item);
                return !q
                  || typeof q.id !== 'string'
                  || typeof q.question !== 'string'
                  || (q.options !== undefined
                    && (!Array.isArray(q.options)
                      || q.options.some((opt) => typeof asRecord(opt)?.label !== 'string')));
              })
            ) {
              parsedQuestions = rawQuestions.map((item) => {
                const q = item as Record<string, unknown>;
                return {
                  ...q,
                  id: q.id as string,
                  question: q.question as string,
                  multiSelect: q.multi_select === true || q.multiSelect === true,
                } as SessionQaQuestionRecord;
              });
            }
          } catch {
            parsedQuestions = undefined;
          }
          const qaRec: SessionQaCallRecord = {
            callId: data.callId,
            ...(seqNum !== undefined ? { seq: seqNum } : {}),
            rawArguments: data.arguments,
            ...(parsedQuestions ? { questions: parsedQuestions } : {}),
            results: [],
          };
          qaCalls.push(qaRec);
          qaCallByCallId.set(data.callId, qaRec);
        }
      }
      return;
    }
    if (event.type === 'approval/asked') {
      const id = typeof data.id === 'string' ? data.id : '';
      const callId = typeof data.callId === 'string' && data.callId !== '' ? data.callId : undefined;
      if (id && callId) approvalIdToCallId.set(id, callId);
      if (typeof event.seq === 'number' && typeof data.id === 'string' && typeof data.toolName === 'string') {
        const turnScope = currentScope ?? pendingScope;
        const scopeStart = current !== null ? current.startSeq : startSeq;
        if (turnScope && scopeStart !== undefined && event.seq >= scopeStart) {
          turnScope.approvals.push({
            id: data.id,
            toolName: data.toolName,
            ...(callId === undefined ? {} : { callId }),
            ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
            arguments: callId === undefined ? null : (turnScope.callArgumentsById.get(callId) ?? null),
            outcome: null,
          });
        }
      }
      return;
    }
    if (event.type === 'approval/decided') {
      const id = typeof data.id === 'string' ? data.id : '';
      const outcome = typeof data.outcome === 'string' ? data.outcome : '';
      const resolvedCallId = (typeof data.callId === 'string' && data.callId !== '' ? data.callId : undefined)
        ?? (id ? approvalIdToCallId.get(id) : undefined);
      if (resolvedCallId && DENIED_OUTCOME_RE.test(outcome)) {
        deniedCallIds.add(resolvedCallId);
        for (const scope of activeScopes()) {
          scope.deniedCallIds.add(resolvedCallId);
        }
        if (current !== null) {
          for (const t of current.tools) {
            if (t.callId === resolvedCallId) t.denied = true;
          }
        }
      }
      if (typeof event.seq === 'number' && typeof data.outcome === 'string') {
        const turnScope = currentScope ?? pendingScope;
        const scopeStart = current !== null ? current.startSeq : startSeq;
        if (turnScope && scopeStart !== undefined && event.seq >= scopeStart) {
          const approval = turnScope.approvals.find((item) => item.id === data.id);
          if (approval) approval.outcome = data.outcome;
        }
      }
      return;
    }
    if (event.type === 'tool/result') {
      const message = asRecord(data.message) ?? {};
      const callId = extractToolResultCallId(data, message);

      for (const scope of activeScopes()) {
        scope.pendingTool = null;
        scope.pendingToolDetail = null;
        scope.completedToolCount += 1;
        scope.activeRetry = null;
        if (callId !== null) {
          scope.inFlightByCallId.delete(callId);
        }
        const matched = callId ? scope.timelineByCallId.get(callId) : undefined;
        if (matched) {
          matched.status = 'done';
        } else {
          for (let i = scope.toolTimeline.length - 1; i >= 0; i -= 1) {
            if (scope.toolTimeline[i].status === 'running') {
              scope.toolTimeline[i].status = 'done';
              break;
            }
          }
        }
      }

      // Domain doc receipts (from apply_domain_doc_update)
      const toolName = typeof data.name === 'string' ? data.name : '';
      if ((!toolName || toolName === DOMAIN_DOC_TOOL_NAME) && message.isError !== true && Array.isArray(message.content)) {
        const text = (message.content as unknown[])
          .filter((part): part is { type: string; text: string } => {
            const rec = asRecord(part);
            return rec !== null && rec.type === 'text' && typeof rec.text === 'string';
          })
          .map((part) => part.text)
          .join('');
        if (text.trim()) {
          try {
            const parsedText = JSON.parse(text) as { receipt?: unknown };
            if (isDomainDocReceipt(parsedText.receipt) && !seenDomainReceiptIds.has(parsedText.receipt.receiptId)) {
              seenDomainReceiptIds.add(parsedText.receipt.receiptId);
              domainReceipts.push(parsedText.receipt);
            }
          } catch { /* ignore non-JSON tool output */ }
        }
      }

      const rawMsg = asRecord(data.message);
      if (rawMsg !== null) {
        const resultCallIds = new Set<string>();
        if (typeof rawMsg.toolCallId === 'string' && rawMsg.toolCallId !== '') {
          resultCallIds.add(rawMsg.toolCallId);
        }
        const rawSrc = asRecord(rawMsg.source);
        if (typeof rawSrc?.callId === 'string' && rawSrc.callId !== '') {
          resultCallIds.add(rawSrc.callId);
        }
        if (resultCallIds.size > 0) {
          let payload: SessionQaResultPayload | null = null;
          if (rawMsg.isError === false && Array.isArray(rawMsg.content)) {
            const text = (rawMsg.content as unknown[])
              .filter((part): part is { type: string; text: string } => {
                const rec = asRecord(part);
                return rec !== null && rec.type === 'text' && typeof rec.text === 'string';
              })
              .map((part) => part.text)
              .join('');
            if (text.trim().startsWith('{')) {
              try {
                const parsedPayload = asRecord(JSON.parse(text));
                if (parsedPayload) {
                  payload = {
                    ...(parsedPayload.cancelled === true ? { cancelled: true } : {}),
                    ...(Array.isArray(parsedPayload.answers)
                      ? { answers: parsedPayload.answers as Array<{ id: string; selected: string[]; custom?: string }> }
                      : {}),
                  };
                }
              } catch {
                payload = null;
              }
            }
          }
          const rec: SessionQaResultRecord = {
            callIds: [...resultCallIds],
            ...(typeof event.seq === 'number' ? { seq: event.seq } : {}),
            message: rawMsg,
            payload,
          };
          toolResultRecords.push(rec);
          for (const cid of resultCallIds) {
            const matchedQa = qaCallByCallId.get(cid);
            if (matchedQa) {
              matchedQa.resultMessage = rawMsg;
              matchedQa.results = [...(matchedQa.results ?? []), rec];
            }
          }
        }
      }

      if (callId === null) return;

      const isError = message.isError === true
        || message.is_error === true
        || data.isError === true
        || data.is_error === true
        || data.error !== undefined;
      const supplement: SessionToolResultSupplement = {
        meta: asRecord(data.meta) ?? asRecord(message.meta),
        error: data.error ?? message.error,
        isError,
      };
      toolSupplementsByCallId.set(callId, supplement);

      const call = pending.get(callId);
      if (call === undefined) return;
      ensure().tools.push({
        name: call.name,
        call: call.call,
        result: partsText(message.content),
        callId,
        resultMessage: message as SessionToolResult,
        ...(call.seq !== undefined ? { callSeq: call.seq } : {}),
        ...(typeof event.seq === 'number' ? { resultSeq: event.seq } : {}),
        step: call.step,
        ...(call.detail !== null ? { detail: call.detail } : {}),
        resultMeta: supplement.meta,
        ...(supplement.error !== undefined ? { resultError: supplement.error } : {}),
        resultIsError: supplement.isError,
        ...(deniedCallIds.has(callId) ? { denied: true } : {}),
      });
      pending.delete(callId);
      return;
    }
    if (event.type === 'llm/retry') {
      const attempt = typeof data.retry === 'number' ? data.retry : 1;
      const hint = extractRetryHint(data);
      for (const scope of activeScopes()) {
        scope.activeRetry = { attempt, hint };
      }
      const detail = formatFailureDetail(asRecord(data.failure) ?? asRecord(data.error));
      if (detail && current !== null) {
        current.endError = detail;
      }
      return;
    }
    if (event.type === 'turn/end') {
      if (current !== null && (data.turn === undefined || data.turn === current.turn)) {
        current.finished = true;
        current.endSeq = event.seq;
        const reason = asRecord(data.reason);
        if (typeof reason?.kind === 'string') current.endReason = reason.kind;
        const detail = formatFailureDetail(asRecord(reason?.error) ?? asRecord(reason?.failure));
        if (detail) {
          current.endError = detail;
        } else if (reason?.kind === 'completed') {
          delete current.endError;
        }
      }
      flush();
      pendingScope = null;
      startSeq = undefined;
      turnNumber = null;
    }
  };

  const processLine = (rawLine: string) => {
    if (rawLine.trim() === '') return;
    let event: unknown = null;
    try {
      event = JSON.parse(rawLine);
    } catch {
      return;
    }
    processEvent(event);
  };

  const buildSnapshot = (): ParsedSession => {
    const projectedTurns = turns.map(cloneTurn);
    if (isTurnNonEmpty(current)) {
      const clonedCurrent = cloneTurn(current);
      if (currentScope !== null) {
        materializeScopeIntoTurn(clonedCurrent, currentScope);
      }
      projectedTurns.push(clonedCurrent);
    }
    const supplementsRecord: Record<string, SessionToolResultSupplement> = {};
    for (const [k, v] of toolSupplementsByCallId.entries()) {
      supplementsRecord[k] = {
        meta: v.meta ? deepCloneValue(v.meta) : null,
        error: deepCloneValue(v.error),
        isError: v.isError,
      };
    }
    return {
      sessionId,
      cwd,
      title,
      ...(agentPreset !== null ? { agentPreset } : {}),
      turns: projectedTurns,
      latestTokens,
      deniedCallIds: Array.from(deniedCallIds),
      toolSupplementsByCallId: supplementsRecord,
      qaCalls: qaCalls.map((rec) => deepCloneValue(rec)),
      toolCallRecords: toolCallRecords.map((rec) => ({ ...rec })),
      toolResultRecords: toolResultRecords.map((rec) => deepCloneValue(rec)),
      domainReceipts: domainReceipts.map((r) => deepCloneValue(r)),
      sessionActivity: {
        stepCount: sessionScope.stepCount,
        completedToolCount: sessionScope.completedToolCount,
        lastTool: sessionScope.lastTool,
        lastToolDetail: sessionScope.lastToolDetail,
        pendingTool: sessionScope.pendingTool,
        pendingToolDetail: sessionScope.pendingToolDetail,
        activeRetry: sessionScope.activeRetry ? { ...sessionScope.activeRetry } : null,
        inFlightTools: cloneInFlightTools(sessionScope.inFlightByCallId),
        toolTimeline: cloneTimeline(sessionScope.toolTimeline),
      },
      ...(includeTrace ? { traceRows: traceRows.map((row) => ({ ...row })) } : {}),
    };
  };

  return {
    appendChunk(chunk: string) {
      if (!chunk) return;
      const combined = pendingLine + chunk;
      const lines = combined.split('\n');
      pendingLine = lines.pop() ?? '';
      for (const rawLine of lines) {
        processLine(rawLine);
      }
    },
    appendEvent(event: Record<string, unknown>) {
      processEvent(event);
    },
    appendEvents(events: ReadonlyArray<Record<string, unknown>>) {
      for (const event of events) {
        processEvent(event);
      }
    },
    snapshot() {
      return buildSnapshot();
    },
    finish() {
      if (pendingLine.trim() !== '') {
        processLine(pendingLine);
      }
      pendingLine = '';
      flush();
      return buildSnapshot();
    },
    reset() {
      sessionId = null;
      cwd = null;
      title = null;
      agentPreset = null;
      turns = [];
      current = null;
      currentScope = null;
      pendingScope = null;
      turnNumber = null;
      startSeq = undefined;
      nextIndex = 0;
      pendingLine = '';
      latestTokens = 0;
      traceTurnNumber = null;
      traceRows = [];
      pending.clear();
      approvalIdToCallId.clear();
      deniedCallIds.clear();
      toolSupplementsByCallId.clear();
      qaCalls.length = 0;
      qaCallByCallId.clear();
      toolCallRecords.length = 0;
      toolResultRecords.length = 0;
      domainReceipts.length = 0;
      seenDomainReceiptIds.clear();
      sessionScope = createActivityScope();
    },
  };
}

/**
 * Parse the append-only session log into turns. The rules mirror the vendored
 * DSH importer: only a real user message opens a turn (plugin/skill-catalog
 * injections are template, not conversation); assistant text parts are folded
 * in order; tool calls pair with results by callId.
 */
export function parseSessionJsonl(text: string, options?: SessionLogDecoderOptions): ParsedSession {
  const decoder = createSessionLogDecoder(options);
  decoder.appendChunk(text);
  return decoder.finish();
}

function formatFailureDetail(record: Record<string, unknown> | null): string | undefined {
  if (!record) return undefined;
  const msg = typeof record.message === 'string' ? record.message.trim() : '';
  const code = typeof record.code === 'string' ? record.code.trim() : '';
  if (msg && code && !msg.includes(code)) return `${msg} (${code})`;
  return msg || code || undefined;
}

export function evidenceForTurn(
  turn: SessionTurn,
  sessionId: string,
): { record?: EvidenceRecord; validation?: EvidenceValidation } {
  if (turn.tools.length === 0) return {};
  return evidenceFromTools(
    turn.tools.map((tool) => ({ name: tool.name, call: tool.call, result: tool.result, isError: tool.resultMessage?.isError })),
    {
      sessionId,
      itemIds: turn.itemIds,
      turn: turn.turn ?? undefined,
      at: turn.at,
    },
  );
}
