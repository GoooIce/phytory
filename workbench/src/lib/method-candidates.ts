/** Method work products: independent of evidence, execution approval and RSI artifacts. */
export interface MethodSourceBinding { taskId: string; sessionId: string; requestId: string; turn: number; datasetVersion: string }
export interface MethodTraceCall { callId: string; tool: string; step: string | number | null; nativeStep?: number | null; callSeq: number; resultSeq: number; resultHash: string; params: unknown; value: unknown; isError: boolean; observationClass: 'technical_failure' | 'scientific_negative' | 'not_run' | 'missing_data' | 'recorded_result' }
export interface MethodTraceStep {
  stepId: string; ordinal: number; purpose: string; dependsOn: string[]; startCallId: string; startCallSeq: number; startResultSeq: number;
  endCallId: string | null; endCallSeq: number | null; endResultSeq: number | null; closure: string;
}
export interface MethodTrace {
  schemaVersion: 1; eligibilityVersion?: string; steps?: MethodTraceStep[]; source: MethodSourceBinding; sourceHash: string; turnSeq: number; endSeq: number;
  userMessageId: string | null; executionPolicyVersion: string | null; toolVersion: string | null; pipelineRef: string | null;
  reviewBase: { version: string; confounder_selection: string; contentHash: string };
  calls: MethodTraceCall[]; diagnostics: Array<{ code: string; category: string; callIds: string[]; observation: string }>;
}
export interface MethodProposal {
  outcome: 'candidate'; sourceHash: string; diagnostic: string; callIds: string[]; patch: { confounder_selection: 'pre_registered' };
  causeHypothesis: string; proposedAction: string; expectedEffect: string; applicability: string; counterexample: string; validationPlan: string;
  kind: 'skill'; causeStatus: 'unconfirmed'; effectStatus: 'not_evaluated'; observationCategory: string;
}
export interface MethodReviewRequest {
  requestId: string; candidateId: string; expectedHead: string | null; action: 'keep' | 'correct' | 'reject'; operator: string; comment: string; correction: string | null;
}
export interface MethodReviewEvent extends MethodReviewRequest { attribution: { operator: string; verified: false }; recordedAt: string; receipt: string }
export interface MethodCandidate {
  id: string; state: 'pending' | 'complete' | 'unknown'; createdAt: string; trace: MethodTrace; sourceState: 'verified' | 'unavailable' | 'changed';
  machine: null | { schemaVersion: 1; proposal: MethodProposal | { outcome: 'no_candidate'; sourceHash: string; reason: string };
    reviewer: { generatedBy: 'dsh'; sessionId: string; callId: string; runtimePackage?: string; eligibilityVersion?: string } };
  reviews: MethodReviewEvent[]; head: string | null;
}
export interface MethodCandidateRead { binding: MethodSourceBinding; eligibilityVersion?: string; items: MethodCandidate[]; requestItem: MethodCandidate | null }
export function methodExtractionAvailable(read: MethodCandidateRead): boolean {
  return read.items.length === 0 || (!!read.eligibilityVersion
    && !read.items.some(item => (item.trace.eligibilityVersion ?? 'confounder_selection-v1') === read.eligibilityVersion));
}
export interface MethodStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
type Extract = { action: 'extract'; requestId: string; binding: MethodSourceBinding };
type Review = { action: 'review'; review: MethodReviewRequest; requestId: string; binding: MethodSourceBinding };
type Pending = Extract | Review;
const path = '/api/method-candidates';
const keyOf = (binding: MethodSourceBinding) => `genieyumi.method-candidates.pending.v1:${JSON.stringify([binding.taskId, binding.sessionId, binding.requestId, binding.turn, binding.datasetVersion])}`;
const sameBinding = (a: MethodSourceBinding, b: MethodSourceBinding) => ['taskId', 'sessionId', 'requestId', 'turn', 'datasetVersion'].every(key => a?.[key as keyof MethodSourceBinding] === b?.[key as keyof MethodSourceBinding]);
function checkItem(item: MethodCandidate, binding: MethodSourceBinding): void {
  if (!item || typeof item.id !== 'string' || !sameBinding(item.trace?.source, binding)
    || !['pending', 'complete', 'unknown'].includes(item.state) || !['verified', 'unavailable', 'changed'].includes(item.sourceState)
    || !Array.isArray(item.reviews) || !Array.isArray(item.trace.calls) || !Array.isArray(item.trace.diagnostics)
    || (item.state === 'complete' && (!item.machine || item.machine.proposal?.sourceHash !== item.trace.sourceHash || item.machine.reviewer?.generatedBy !== 'dsh'
      || !['candidate', 'no_candidate'].includes(item.machine.proposal.outcome)))
    || item.head !== (item.reviews.at(-1)?.receipt ?? null)) throw new Error('METHOD_READBACK_MISMATCH');
}
export function createMethodCandidatesClient(storage: MethodStorage | null, fetcher: typeof fetch = fetch) {
  const pending = (binding: MethodSourceBinding): Pending | null => {
    const raw = storage?.getItem(keyOf(binding));
    if (!raw) return null;
    const value = JSON.parse(raw) as Pending;
    if (!['extract', 'review'].includes(value.action) || !sameBinding(value.binding, binding) || typeof value.requestId !== 'string') throw new Error('INVALID_METHOD_PENDING');
    return value;
  };
  const retain = (request: Pending) => {
    if (!storage) throw new Error('METHOD_STORAGE_UNAVAILABLE');
    const value = JSON.stringify(request); storage.setItem(keyOf(request.binding), value);
    if (storage.getItem(keyOf(request.binding)) !== value) throw new Error('METHOD_STORAGE_UNAVAILABLE');
  };
  async function json(response: Response) {
    const value = await response.json();
    if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : 'METHOD_SERVICE_UNAVAILABLE');
    return value;
  }
  async function read(binding: MethodSourceBinding): Promise<MethodCandidateRead> {
    const retained = pending(binding);
    const query = new URLSearchParams({ binding: JSON.stringify(binding) });
    if (retained) query.set('requestId', retained.requestId);
    const value = await json(await fetcher(`${path}?${query}`, { cache: 'no-store' })) as MethodCandidateRead;
    if (!sameBinding(value.binding, binding) || !Array.isArray(value.items)) throw new Error('METHOD_READBACK_MISMATCH');
    value.items.forEach(item => checkItem(item, binding));
    if (value.requestItem) {
      checkItem(value.requestItem, binding);
      const reviewed = retained?.action === 'review' ? value.requestItem.reviews.find(event => event.requestId === retained.requestId) : null;
      if (retained?.action === 'review' && (!reviewed || Object.entries(retained.review).some(([key, input]) => reviewed[key as keyof MethodReviewRequest] !== input))) throw new Error('METHOD_REVIEW_READBACK_MISMATCH');
      if (retained && value.requestItem.state === 'complete') storage?.removeItem(keyOf(binding));
    }
    return value;
  }
  async function send(request: Pending): Promise<MethodCandidateRead> {
    const body = request.action === 'extract' ? request : { action: 'review', review: request.review };
    const value = await json(await fetcher(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    checkItem(value.item, request.binding);
    const confirmed = await read(request.binding);
    if (confirmed.requestItem?.id !== value.item.id) throw new Error('METHOD_READBACK_MISMATCH');
    return confirmed;
  }
  return { pending, read,
    async extract(binding: MethodSourceBinding, requestId: string) {
      if (pending(binding)) throw new Error('PENDING_REQUEST_REQUIRES_READBACK');
      const request: Extract = { action: 'extract', binding, requestId }; retain(request); return send(request);
    },
    async review(binding: MethodSourceBinding, review: MethodReviewRequest) {
      if (pending(binding)) throw new Error('PENDING_REQUEST_REQUIRES_READBACK');
      if (!review.operator.trim() || !review.comment.trim() || review.operator.length > 4000 || review.comment.length > 4000
        || (review.action === 'correct' && (!review.correction?.trim() || review.correction.length > 4000))) throw new Error('INVALID_METHOD_REVIEW');
      const request: Review = { action: 'review', binding, review, requestId: review.requestId }; retain(request); return send(request);
    },
    async retry(binding: MethodSourceBinding) {
      if (!pending(binding)) throw new Error('NO_PENDING_METHOD_REQUEST');
      const value = await read(binding);
      if (!value.requestItem || value.requestItem.state !== 'complete') throw new Error('METHOD_REQUEST_STILL_UNRESOLVED');
      return value;
    },
    async prepareNew(binding: MethodSourceBinding) {
      const retained = pending(binding);
      const value = await read(binding);
      // No row may mean the original POST is still resolving its source.
      // Only read()'s exact completed receipt releases the request identity.
      if (retained && (!value.requestItem || value.requestItem.state !== 'complete')) throw new Error('METHOD_REQUEST_STILL_UNRESOLVED');
      return value;
    },
  };
}
