import { contentSha256 } from './browser-compat.ts';
/** Independent method execution journal; never scientific evidence or identity verification. */
export type MethodEvaluationState = 'pending' | 'eligible' | 'rejected' | 'accepted' | 'applied' | 'unknown' | 'withdrawn' | 'superseded';
export type MethodEvaluationAction = 'evaluate' | 'accept' | 'apply' | 'withdraw' | 'supersede';
export interface MethodScope { datasetVersion: string; condition: string; srcType: string; srcId: string; dstType: string; dstId: string }
export interface MethodApplicationTarget extends MethodScope { evaluationId: string; edgeId: number; edgeHash: string; skillVersion: string; policyHash: string; harnessHash: string; limit: 1 }
export interface MethodApplicationPreview { sourcePair: MethodScope; target: MethodApplicationTarget; targetHash: string; requiresExplicitNewPairScope: true; boundary: string }
export interface MethodEvaluationPlan {
  candidateId: string; machineHash: string; sourceHash: string; qaReviewHead: string | null; scope: MethodScope;
  patch: { confounder_selection: 'pre_registered' }; sourceOutcome: string; applicationCompatibility: string;
  skill: { version: string; confounder_selection: string; [key: string]: unknown }; harness: { version: string; [key: string]: unknown };
  evaluationContract: { gateSemanticsVersion: string; gateAssetVersion: string; gateAssetHash: string; maxCalls: number; deadlineMs: number; finalEffectEvidence: false; [key: string]: unknown };
  inputManifest?: { schemaVersion: number; consumer: string; files: Record<string, { sha256: string; bytes: number }> };
}
export interface MethodEvaluationRequest { action: 'evaluate'; requestId: string; candidateId: string; bindingHash: string }
export interface MethodDecisionRequest {
  action: 'accept' | 'apply' | 'withdraw' | 'supersede'; requestId: string; evaluationId: string; bindingHash: string;
  expectedHead: string | null; version: string | null; operator: string; reason: string; confirmed: true;
  target?: MethodApplicationTarget; targetHash?: string; scopeConfirmed?: true;
}
export type MethodExecutionRequest = MethodEvaluationRequest | MethodDecisionRequest;
export interface MethodOperation {
  id: string; evaluationId: string; action: MethodEvaluationAction; payload: MethodExecutionRequest;
  state: 'prepared' | 'running' | 'complete' | 'unknown'; result: unknown;
  executor: { generatedBy: 'dsh'; sessionId: string; callId: string } | null;
}
export interface MethodEvaluationResult {
  decision: 'accepted' | 'rejected'; reason: string; cycleId: string;
  gate: MethodEvaluationPlan['evaluationContract']; report: Record<string, unknown>;
  comparison: { sameTaskSet: boolean; taskDenominator: number; independentTaskDenominator: number | null; independenceGap: string; relatedFamilies: unknown[]; finalEffectEvidence: false; [key: string]: unknown };
  acceptance?: { version: string; policyHash: string; artifact: { id: string; parentVersion: string; contentHash: string }; boundary: string };
  application?: { batch: { created: number; skill_version: string }; consumption: unknown[]; hypotheses: unknown[]; boundary: string; provenance: string; confirmedTarget: MethodApplicationPreview };
  [key: string]: unknown;
}
export interface MethodEvaluation {
  id: string; candidateId: string; bindingHash: string; plan: MethodEvaluationPlan; state: MethodEvaluationState;
  result: MethodEvaluationResult | null; head: string | null; history: Array<Record<string, unknown>>; operations: MethodOperation[];
  applicationPreview: MethodApplicationPreview | null; applicationGap: string | null;
}
export interface MethodEvaluationRead {
  candidateId: string; preview: { plan: MethodEvaluationPlan; bindingHash: string } | null; sourceGap: string | null; items: MethodEvaluation[];
  request: { requestId: string; requestHash: string; operation: MethodOperation; item: MethodEvaluation } | null;
}
export interface MethodEvaluationStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
interface Pending { candidateId: string; request: MethodExecutionRequest }
const path = '/api/method-evaluations';
const storageKey = (candidateId: string) => `genieyumi.method-evaluations.pending.v1:${candidateId}`;
const actions = ['evaluate', 'accept', 'apply', 'withdraw', 'supersede'];
function canonical(value: unknown): string { return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item); }
export function methodDecisionBinding(item: MethodEvaluation, action: MethodDecisionRequest['action']): string {
  return canonical({ action, evaluationId: item.id, bindingHash: item.bindingHash, head: item.head, state: item.state,
    sourceScope: item.plan.scope, acceptance: item.result?.acceptance ?? null,
    application: action === 'apply' ? item.applicationPreview : null });
}
export function buildMethodDecisionRequest(item: MethodEvaluation, input: { action: MethodDecisionRequest['action']; requestId: string; operator: string; reason: string;
  consent: { binding: string; confirmed: boolean; scopeConfirmed: boolean } }): MethodDecisionRequest {
  if (input.consent.binding !== methodDecisionBinding(item, input.action)) throw Error('DECISION_BINDING_CHANGED');
  if (!input.consent.confirmed || !input.operator.trim() || !input.reason.trim()
    || (input.action === 'apply' && (!input.consent.scopeConfirmed || !item.applicationPreview))) throw Error('EXPLICIT_CONFIRMATION_REQUIRED');
  return { action: input.action, requestId: input.requestId, evaluationId: item.id, bindingHash: item.bindingHash,
    expectedHead: item.head, version: item.result?.acceptance?.version ?? null, operator: input.operator, reason: input.reason, confirmed: true,
    ...(input.action === 'apply' && item.applicationPreview ? { target: item.applicationPreview.target, targetHash: item.applicationPreview.targetHash, scopeConfirmed: true as const } : {}) };
}
async function requestHash(value: MethodExecutionRequest): Promise<string> {
  return contentSha256(canonical(value));
}
function checkItem(item: MethodEvaluation, candidateId: string) {
  if (!item || item.candidateId !== candidateId || typeof item.id !== 'string' || !/^[a-f0-9]{64}$/.test(item.bindingHash)
    || !['pending', 'eligible', 'rejected', 'accepted', 'applied', 'unknown', 'withdrawn', 'superseded'].includes(item.state)
    || !Array.isArray(item.operations) || !Array.isArray(item.history)) throw Error('METHOD_EVALUATION_READBACK_MISMATCH');
}

export function createMethodEvaluationsClient(storage: MethodEvaluationStorage | null, fetcher: typeof fetch = fetch) {
  const pending = (candidateId: string): Pending | null => {
    const raw = storage?.getItem(storageKey(candidateId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Pending;
    if (value.candidateId !== candidateId || !actions.includes(value.request?.action) || typeof value.request.requestId !== 'string') throw Error('INVALID_METHOD_EVALUATION_PENDING');
    return value;
  };
  const retain = (value: Pending) => {
    if (!storage) throw Error('METHOD_EVALUATION_STORAGE_UNAVAILABLE');
    const raw = JSON.stringify(value); storage.setItem(storageKey(value.candidateId), raw);
    if (storage.getItem(storageKey(value.candidateId)) !== raw) throw Error('METHOD_EVALUATION_STORAGE_UNAVAILABLE');
  };
  async function json(response: Response) {
    const value = await response.json();
    if (!response.ok) throw Error(typeof value.error === 'string' ? value.error : 'METHOD_EVALUATION_SERVICE_UNAVAILABLE');
    return value;
  }
  async function read(candidateId: string): Promise<MethodEvaluationRead> {
    const retained = pending(candidateId);
    const query = new URLSearchParams({ candidateId });
    if (retained) query.set('requestId', retained.request.requestId);
    const value = await json(await fetcher(`${path}?${query}`, { cache: 'no-store' })) as MethodEvaluationRead;
    if (value.candidateId !== candidateId || !Array.isArray(value.items)) throw Error('METHOD_EVALUATION_READBACK_MISMATCH');
    value.items.forEach(item => checkItem(item, candidateId));
    if (value.request) {
      checkItem(value.request.item, candidateId);
      if (!retained || value.request.requestId !== retained.request.requestId || value.request.requestHash !== await requestHash(retained.request)
        || value.request.operation.evaluationId !== value.request.item.id || value.request.item.bindingHash !== retained.request.bindingHash) throw Error('METHOD_EVALUATION_REQUEST_MISMATCH');
      if (value.request.operation.state === 'complete') storage?.removeItem(storageKey(candidateId));
    }
    return value;
  }
  async function post(value: Pending): Promise<MethodEvaluationRead> {
    const response = await json(await fetcher(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) }));
    checkItem(response.item, value.candidateId);
    const confirmed = await read(value.candidateId);
    if (confirmed.request?.operation.id !== response.operation?.id || confirmed.request?.item.id !== response.item.id) throw Error('METHOD_EVALUATION_READBACK_MISMATCH');
    return confirmed;
  }
  return { pending, read,
    async send(candidateId: string, request: MethodExecutionRequest) {
      if (pending(candidateId)) throw Error('PENDING_METHOD_EVALUATION_REQUIRES_READBACK');
      if (!actions.includes(request.action) || !request.requestId || !request.bindingHash) throw Error('INVALID_METHOD_EVALUATION_REQUEST');
      if (request.action === 'evaluate' ? request.candidateId !== candidateId : !request.confirmed || !request.operator.trim() || !request.reason.trim()) throw Error('INVALID_METHOD_EVALUATION_REQUEST');
      const value = { candidateId, request }; retain(value); return post(value);
    },
    async retry(candidateId: string) {
      if (!pending(candidateId)) throw Error('NO_PENDING_METHOD_EVALUATION');
      const current = await read(candidateId);
      if (!current.request || current.request.operation.state !== 'complete') throw Error('OPERATION_UNRESOLVED');
      return current;
    },
    async prepareNew(candidateId: string) {
      const retained = pending(candidateId);
      const current = await read(candidateId);
      // Absence may precede admission of the original POST. Only read()'s
      // exact completed receipt can release its retained identity.
      if (retained && (!current.request || current.request.operation.state !== 'complete')) throw Error('OPERATION_UNRESOLVED');
      return current;
    },
  };
}
