import type { ResearchTaskStatus } from './host-bridge.ts';

const closed = new Set(['finished', 'partial', 'no_result', 'cancelled', 'exhausted', 'disposed']);
/** Reconcile at response time, against the latest state rather than the
 * snapshot taken before an asynchronous GET or cancellation request. */
export function reconcileResearchTaskStatus(previous: ResearchTaskStatus | undefined, incoming: ResearchTaskStatus): ResearchTaskStatus {
  if (!previous) return incoming;
  if (previous.taskId !== incoming.taskId || previous.sessionId !== incoming.sessionId
    || (previous.requestId !== undefined && incoming.requestId !== undefined && previous.requestId !== incoming.requestId)) {
    throw new Error('Research task status identity mismatch');
  }
  if (closed.has(previous.status) && (incoming.status === 'active' || incoming.status === 'unknown')) return previous;
  return incoming;
}
