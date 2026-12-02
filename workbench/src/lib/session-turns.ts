// Turn-level projection of a dsh session log. The trace view and the canvas
// mirror both read this: a turn owns its user message, assistant text and the
// paired tool calls/results. Evidence is projected from submit_answer results
// with the same record.ts code the rest of the workbench uses.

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
}

export interface SessionTurn {
  index: number;
  turn: number | null;
  question: string;
  response: string;
  itemIds: string[];
  tools: SessionTool[];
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
  turns: SessionTurn[];
}

interface Event {
  type?: string;
  seq?: number;
  time?: number;
  id?: string;
  cwd?: string;
  data?: Record<string, any>;
}

function asRecord(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function partsText(content: unknown, depth = 0): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || depth > 3) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      const record = asRecord(part);
      if (record === null) return '';
      if (record.type === 'text' && typeof record.text === 'string') return record.text;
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

/**
 * Parse the append-only session log into turns. The rules mirror the vendored
 * DSH importer: only a real user message opens a turn (plugin/skill-catalog
 * injections are template, not conversation); assistant text parts are folded
 * in order; tool calls pair with results by callId.
 */
export function parseSessionJsonl(text: string): ParsedSession {
  const parsed: ParsedSession = { sessionId: null, cwd: null, title: null, turns: [] };
  let current: SessionTurn | null = null;
  let turnNumber: number | null = null;
  let startSeq: number | undefined;
  let nextIndex = 0;
  const pending = new Map<string, { name: string; call: string; at?: string }>();

  const flush = () => {
    if (current !== null && (current.question !== '' || current.response !== '' || current.tools.length > 0)) {
      parsed.turns.push(current);
    }
    current = null;
  };
  const ensure = (): SessionTurn => {
    if (current === null) {
      current = {
        index: nextIndex,
        turn: turnNumber,
        question: '',
        response: '',
        itemIds: [],
        tools: [],
        ...(startSeq === undefined ? {} : { startSeq }),
      };
      nextIndex += 1;
    }
    return current;
  };

  for (const rawLine of text.split('\n')) {
    if (rawLine.trim() === '') continue;
    let event: Event | null = null;
    try {
      event = asRecord(JSON.parse(rawLine)) as Event | null;
    } catch {
      continue;
    }
    if (event === null) continue;
    const data = asRecord(event.data) ?? {};
    if (event.type === 'session' && typeof event.id === 'string') {
      parsed.sessionId = parsed.sessionId ?? event.id;
      parsed.cwd = parsed.cwd ?? (typeof event.cwd === 'string' ? event.cwd : null);
      continue;
    }
    if (event.type === 'session/title' && typeof data.title === 'string') {
      parsed.title = parsed.title ?? data.title;
      continue;
    }
    if (event.type === 'turn/start') {
      turnNumber = typeof data.turn === 'number' ? data.turn : turnNumber;
      startSeq = event.seq;
      continue;
    }
    if (event.type === 'user/message') {
      const source = asRecord(data.source);
      const kind = typeof source?.kind === 'string' ? source.kind : 'user';
      if (kind !== 'user') continue;
      const question = partsText(data.content).trim();
      if (question === '') continue;
      flush();
      const turn = ensure();
      turn.question = question;
      turn.at = timeOf(event);
      if (typeof source?.rpcId === 'string') turn.requestId = source.rpcId;
      if (typeof data.id === 'string') turn.userMessageId = data.id;
      if (typeof data.id === 'string') turn.itemIds.push(data.id);
      continue;
    }
    if (event.type === 'assistant/message') {
      if (current === null) continue;
      const turn = current as SessionTurn;
      const message = asRecord(data.message) ?? {};
      const textPart = partsText(message.content).trim();
      if (typeof message.id === 'string') turn.itemIds.push(message.id);
      if (textPart !== '') turn.response = turn.response === '' ? textPart : `${turn.response}\n\n${textPart}`;
      continue;
    }
    if (event.type === 'tool/call') {
      if (typeof data.callId !== 'string' || typeof data.name !== 'string') continue;
      pending.set(data.callId, {
        name: data.name,
        call: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {}),
        at: timeOf(event),
      });
      continue;
    }
    if (event.type === 'tool/result') {
      const message = asRecord(data.message) ?? {};
      const source = asRecord(message.source);
      const callId = typeof source?.callId === 'string'
        ? source.callId
        : (typeof message.toolCallId === 'string'
          ? message.toolCallId
          : (typeof data.callId === 'string' ? data.callId : null));
      if (callId === null) continue;
      const call = pending.get(callId);
      if (call === undefined) continue;
      ensure().tools.push({
        name: call.name,
        call: call.call,
        result: partsText(message.content),
        callId,
        resultMessage: message,
      });
      pending.delete(callId);
      continue;
    }
    if (event.type === 'llm/retry') {
      const detail = formatFailureDetail(asRecord(data.failure) ?? asRecord(data.error));
      if (detail && current !== null) {
        (current as SessionTurn).endError = detail;
      }
      continue;
    }
    if (event.type === 'turn/end') {
      if (current !== null && (data.turn === undefined || data.turn === (current as SessionTurn).turn)) {
        (current as SessionTurn).finished = true;
        (current as SessionTurn).endSeq = event.seq;
        const reason = asRecord(data.reason);
        if (typeof reason?.kind === 'string') (current as SessionTurn).endReason = reason.kind;
        const detail = formatFailureDetail(asRecord(reason?.error) ?? asRecord(reason?.failure));
        if (detail) {
          (current as SessionTurn).endError = detail;
        } else if (reason?.kind === 'completed') {
          delete (current as SessionTurn).endError;
        }
      }
      flush();
    }
  }
  flush();
  return parsed;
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
