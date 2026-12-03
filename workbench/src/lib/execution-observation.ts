import { parseSessionJsonl, type ParsedSession, type SessionObservedApproval, type SessionTurn } from './session-turns.ts';

export type ObservedApproval = SessionObservedApproval;

export interface ExecutionObservation {
  sessionId?: string | null;
  status: 'unobserved' | 'ambiguous' | 'running' | 'completed' | 'ended';
  turn: SessionTurn | null;
  userMessageId?: string;
  turnSeq?: number;
  approvals: ObservedApproval[];
  session?: ParsedSession;
}

/** Read one admitted request from the durable host log or decoded session. EOF is not an end event. */
export function observeExecution(input: string | ParsedSession, requestId: string): ExecutionObservation {
  const parsed = typeof input === 'string' ? parseSessionJsonl(input) : input;
  const matches = parsed.turns.filter((turn) => turn.requestId === requestId);
  if (matches.length !== 1) {
    return {
      sessionId: parsed.sessionId,
      status: matches.length ? 'ambiguous' : 'unobserved',
      turn: null,
      approvals: [],
      session: parsed,
    };
  }
  const turn = matches[0];
  const approvals: ObservedApproval[] = turn.startSeq === undefined
    ? []
    : (turn.approvals ?? []).map((item) => ({ ...item }));
  return {
    sessionId: parsed.sessionId,
    status: turn.endSeq === undefined ? 'running' : turn.endReason === 'completed' ? 'completed' : 'ended',
    turn,
    userMessageId: turn.userMessageId,
    turnSeq: turn.startSeq,
    approvals,
    session: parsed,
  };
}
