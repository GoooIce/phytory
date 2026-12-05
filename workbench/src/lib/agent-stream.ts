// Native chat turn client. It streams the dsh harness agent through the
// host's /stream route (the same agent loop the canvas used), exposes
// approval frames for cards, and never calls a model provider directly.
//
// The turn belonging to this request is named by harnessTurn; after it ends,
// the caller reads the session log and attaches submit_answer evidence with
// session-turns.ts.

import { hostJson as json } from './host-bridge.ts';

const API = '/thoughtdag/api';

export interface AgentApprovalQuestion {
  id: string;
  question: string;
  header?: string;
  detail?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  custom?: boolean;
  secret?: boolean;
}

export interface AgentApproval {
  id: string;
  kind?: string;
  toolName: string;
  callId: string | null;
  reason: string | null;
  name: string;
  query: string;
  arguments: string | null;
  questions?: AgentApprovalQuestion[];
  rule?: string | null;
  auto?: boolean;
}

export interface AgentTurnRef {
  session: string;
  turn: number | null;
  userMessageId: string | null;
  seq: number | null;
}

export interface AgentRunHandlers {
  onText?: (chunk: string, full: string) => void;
  onReasoning?: (chunk: string, full: string) => void;
  onTool?: (tool: { name: string; query: string }) => void;
  onSession?: (session: string, continued: boolean) => void;
  onTurn?: (turn: AgentTurnRef) => void;
  onApproval?: (approval: AgentApproval) => void;
  onApprovalDecided?: (decision: { id: string; outcome: string; value?: string | null; auto?: boolean }) => void;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  text: string;
  sessionId: string | null;
  turn: AgentTurnRef | null;
}

/** Stream one agent turn. A session id continues that session; without one
 *  the host creates a fresh session (the first frame names it). */
export async function streamAgentTurn(options: {
  question: string;
  sessionId?: string | null;
  cwd?: string | null;
  /** A harness agent id; defaults to the bare entry (host runs its own loop). */
  model?: string;
  agentPreset?: string | null;
  harness?: { permission?: 'auto' | 'allow'; extraContext?: string };
  handlers?: AgentRunHandlers;
}): Promise<AgentRunResult> {
  const handlers = options.handlers ?? {};
  const agentPreset = typeof options.agentPreset === 'string' && options.agentPreset.trim()
    ? options.agentPreset.trim()
    : undefined;
  const response = await fetch(`${API}/stream`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    signal: handlers.signal,
    body: JSON.stringify({
      messages: [{ role: 'user', content: options.question }],
      model: options.model ?? 'harness/agent',
      ...(agentPreset ? { agentPreset } : {}),
      ...(options.sessionId || options.cwd || options.harness || agentPreset
        ? {
          harness: {
            ...(options.sessionId ? { session: options.sessionId } : {}),
            ...(options.cwd ? { cwd: options.cwd } : {}),
            ...(agentPreset ? { agentPreset } : {}),
            ...(options.harness?.permission ? { permission: options.harness.permission } : {}),
            ...(options.harness?.extraContext ? { extraContext: options.harness.extraContext } : {}),
          },
        }
        : {}),
    }),
  });
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.text()).slice(0, 300); } catch { /* ignore */ }
    throw new Error(`/stream: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`);
  }
  if (response.body === null) throw new Error('/stream: empty response body');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let reasoning = '';
  let sessionId: string | null = options.sessionId ?? null;
  let turn: AgentTurnRef | null = null;

  const consume = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data: ')) return;
    const data = trimmed.slice(6);
    if (data === '[DONE]') return;
    let frame: Record<string, any>;
    try { frame = JSON.parse(data) as Record<string, any>; } catch { return; }
    if (typeof frame.error === 'string') throw new Error(frame.error);
    if (typeof frame.text === 'string') {
      full += frame.text;
      handlers.onText?.(frame.text, full);
    }
    if (typeof frame.reasoning === 'string') {
      reasoning += frame.reasoning;
      handlers.onReasoning?.(frame.reasoning, reasoning);
    }
    if (frame.tool?.query) handlers.onTool?.({ name: String(frame.tool.name ?? 'tool'), query: String(frame.tool.query) });
    if (typeof frame.harnessSession === 'string') {
      sessionId = frame.harnessSession;
      handlers.onSession?.(frame.harnessSession, frame.continued === true);
    }
    if (frame.harnessTurn?.session) {
      turn = {
        session: String(frame.harnessTurn.session),
        turn: typeof frame.harnessTurn.turn === 'number' ? frame.harnessTurn.turn : null,
        userMessageId: typeof frame.harnessTurn.userMessageId === 'string' ? frame.harnessTurn.userMessageId : null,
        seq: typeof frame.harnessTurn.seq === 'number' ? frame.harnessTurn.seq : null,
      };
      handlers.onTurn?.(turn);
    }
    if (frame.approval?.id) handlers.onApproval?.(frame.approval as AgentApproval);
    if (frame.approvalDecided?.id) handlers.onApprovalDecided?.(frame.approvalDecided);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) consume(line);
    }
    if (buffer !== '') consume(buffer);
  } finally {
    reader.releaseLock();
  }
  return { text: full, sessionId, turn };
}

export async function answerApproval(id: string, body: { outcome?: string; answers?: unknown[] }): Promise<void> {
  const receipt = await json<{ id?: string; outcome?: string }>(`/approvals/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const expected = body.answers !== undefined ? 'answered' : body.outcome;
  if (receipt?.id !== id || !expected || receipt.outcome !== expected) {
    throw new Error('审批结果未知：缺少匹配请求与决定的 host 回执；请在 dsh 核对，不会自动重试。');
  }
}

/** Fork a session after a completed turn (or at its tail). The host returns
 *  the child session id; the child inherits the prefix. */
export async function forkSession(sessionId: string, afterTurn?: number | null): Promise<string> {
  const payload = await json<{ session?: string }>(`/sessions/${encodeURIComponent(sessionId)}/fork`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(afterTurn === undefined || afterTurn === null ? {} : { afterTurn }),
  });
  if (typeof payload.session !== 'string' || payload.session === '') throw new Error('fork returned no session');
  return payload.session;
}

export async function injectSession(sessionId: string, text: string): Promise<void> {
  const receipt = await json<{ accepted?: boolean }>(`/sessions/${encodeURIComponent(sessionId)}/inject`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (receipt?.accepted !== true) throw new Error('注入结果未知：没有收到 accepted 回执；请先在 dsh 核对。');
}
