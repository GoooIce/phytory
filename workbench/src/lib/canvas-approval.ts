import type { CanvasExecutionView } from './canvas-execution.ts';
import type { ExecutionObservation } from './execution-observation.ts';
import type { CanvasHostSnapshot } from './host-bridge.ts';

export interface CanvasApprovalDecision {
  key: string;
  auditId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
  callId: string;
  toolName: string;
  reason: string | null;
  arguments: string;
  decision: 'allowed-once' | 'rejected';
  state: 'submitting' | 'waiting' | 'failed';
  error?: string;
}

export interface CanvasApprovalCard {
  key: string;
  auditId?: string;
  sessionId: string;
  callId: string | null;
  toolName: string;
  reason: string | null;
  arguments: string | null;
  answerable: boolean;
  decision?: CanvasApprovalDecision['decision'];
  state?: CanvasApprovalDecision['state'];
  error?: string;
}

/** Native pending may settle before persistence; only this exact durable ACK
 * retires the locally chosen decision and its action snapshot. */
export function reconcileApprovalDecision(decision: CanvasApprovalDecision | undefined,
  observation: ExecutionObservation | undefined, host?: CanvasHostSnapshot): CanvasApprovalDecision | undefined {
  if (!decision || observation?.sessionId !== decision.sessionId
    || observation.turn?.requestId !== decision.requestId
    || observation.turn.userMessageId !== decision.userMessageId || observation.userMessageId !== decision.userMessageId) return decision;
  const audit = observation.approvals.find(item => item.id === decision.auditId && item.callId === decision.callId && item.toolName === decision.toolName);
  if (audit?.outcome === decision.decision) return undefined;
  const pending = host?.interaction;
  if (audit?.outcome === null && pending?.kind === 'approval' && pending.answerable
    && pending.sessionId === decision.sessionId && pending.callId === decision.callId
    && pending.toolName === decision.toolName && pending.key !== decision.key) {
    // A new native presentation plus a fresh unresolved audit permits a user
    // retry after lost answer transport. It never sends the decision itself.
    return { ...decision, key: pending.key, state: 'failed', error: '宿主重新呈现此审批，尚无确认记录；可明确重试保留的决定。' };
  }
  return decision;
}

/** The one approval card shared by command validation and the canvas renderer. */
export function canvasApprovalCard(view: CanvasExecutionView | undefined): CanvasApprovalCard | null {
  if (!view) return null;
  const retained = reconcileApprovalDecision(view.approval, view.observation);
  const current = currentApprovalCard(view);
  if (retained) return { ...retained, answerable: Boolean(retained.state === 'failed' && current?.answerable
    && current.key === retained.key && current.auditId === retained.auditId && current.callId === retained.callId
    && current.sessionId === retained.sessionId && current.toolName === retained.toolName
    && current.arguments === retained.arguments && view.execution.requestId === retained.requestId
    && view.execution.userMessageId === retained.userMessageId) };
  return current;
}

function currentApprovalCard(view: CanvasExecutionView): CanvasApprovalCard | null {
  const pending = view.host?.interaction;
  if (!pending || pending.kind !== 'approval') return null;
  const observed = view.observation;
  const audit = observed?.approvals.find(item => item.callId === pending.callId && item.toolName === pending.toolName);
  const exact = view.execution.sessionId && view.execution.requestId && view.execution.userMessageId
    && observed?.sessionId === view.execution.sessionId && pending.sessionId === view.execution.sessionId
    && observed?.turn?.requestId === view.execution.requestId && observed?.userMessageId === view.execution.userMessageId
    && observed?.turn?.userMessageId === view.execution.userMessageId;
  if (exact && audit && audit.outcome !== null) return null;
  return { key: pending.key, auditId: audit?.id, sessionId: pending.sessionId, callId: pending.callId,
    toolName: pending.toolName ?? pending.kind, reason: pending.reason, arguments: audit?.arguments ?? null,
    answerable: Boolean(exact && pending.kind === 'approval' && pending.answerable && audit?.arguments !== null
      && audit && audit.toolName === pending.toolName && pending.callId && !view.readError) };
}

export function prepareApprovalDecision(view: CanvasExecutionView, key: string, auditId: string,
  decision: CanvasApprovalDecision['decision']): CanvasApprovalDecision {
  const card = canvasApprovalCard(view);
  const { requestId, userMessageId } = view.execution;
  if (!card?.answerable || card.key !== key || card.auditId !== auditId || !card.callId
    || card.arguments === null || !requestId || !userMessageId) throw new Error('无法确认该审批仍可回答，请重新读取');
  return { key, auditId, sessionId: card.sessionId, requestId, userMessageId, callId: card.callId,
    toolName: card.toolName, reason: card.reason, arguments: card.arguments, decision, state: 'submitting' };
}
