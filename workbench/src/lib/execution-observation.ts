import { parseSessionJsonl, type SessionTurn } from './session-turns.ts';

export interface ObservedApproval {
  id: string;
  toolName: string;
  callId?: string;
  reason?: string;
  arguments: string | null;
  outcome: string | null;
}

export interface ExecutionObservation {
  sessionId?: string | null;
  status: 'unobserved' | 'ambiguous' | 'running' | 'completed' | 'ended';
  turn: SessionTurn | null;
  userMessageId?: string;
  turnSeq?: number;
  approvals: ObservedApproval[];
}

/** Read one admitted request from the durable host log. EOF is not an end event. */
export function observeExecution(log: string, requestId: string): ExecutionObservation {
  const parsed = parseSessionJsonl(log);
  const matches = parsed.turns.filter((turn) => turn.requestId === requestId);
  if (matches.length !== 1) return { sessionId: parsed.sessionId, status: matches.length ? 'ambiguous' : 'unobserved', turn: null, approvals: [] };
  const turn = matches[0];
  const approvals: ObservedApproval[] = [];
  const calls = new Map<string, string>();
  for (const line of log.split('\n')) {
    let event: { type?: string; seq?: number; data?: Record<string, unknown> };
    try { event = JSON.parse(line); } catch { continue; }
    if (event === null || typeof event !== 'object' || typeof event.seq !== 'number') continue;
    if (turn.startSeq === undefined || event.seq < turn.startSeq || (turn.endSeq !== undefined && event.seq > turn.endSeq)) continue;
    const data = event.data;
    if (!data || typeof data !== 'object') continue;
    if (event.type === 'tool/call' && typeof data.callId === 'string') {
      calls.set(data.callId, typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {}));
    }
    if (event.type === 'approval/asked' && typeof data.id === 'string' && typeof data.toolName === 'string') {
      const callId = typeof data.callId === 'string' ? data.callId : undefined;
      approvals.push({ id: data.id, toolName: data.toolName,
        ...(callId === undefined ? {} : { callId }),
        ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
        arguments: callId === undefined ? null : calls.get(callId) ?? null, outcome: null });
    }
    if (event.type === 'approval/decided') {
      const approval = approvals.find((item) => item.id === data.id);
      if (approval && typeof data.outcome === 'string') approval.outcome = data.outcome;
    }
  }
  return { sessionId: parsed.sessionId, status: turn.endSeq === undefined ? 'running' : turn.endReason === 'completed' ? 'completed' : 'ended', turn,
    userMessageId: turn.userMessageId, turnSeq: turn.startSeq, approvals };
}
