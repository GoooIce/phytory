export type DecisionChoice = 'selected' | 'deferred' | 'rejected';
export interface HumanDecisionRequest {
  request_id: string; hypothesis_id: string; revision: number; dataset_version: string;
  expected_head: string | null; decision: DecisionChoice; reason: string; operator: string;
  budget: number; override_reason: string | null;
}
export interface HumanCorrectionRequest extends HumanDecisionRequest { kind: 'correction'; change_reason: string }
export interface HumanWithdrawalRequest {
  request_id: string; hypothesis_id: string; revision: number; dataset_version: string;
  expected_head: string; kind: 'withdrawal'; change_reason: string; operator: string;
}
export type HumanDecisionAction = HumanDecisionRequest | HumanCorrectionRequest | HumanWithdrawalRequest;
export interface HumanDecisionDraft { choice: DecisionChoice; reason: string; operator: string; budget: number; override: string; changeReason: string }
export function decisionDraftForPreparation(existing: HumanDecisionDraft | null, request: HumanDecisionAction): HumanDecisionDraft {
  if (existing) return existing;
  return {
    choice: 'decision' in request ? request.decision : 'deferred',
    reason: 'reason' in request ? request.reason : '',
    operator: request.operator,
    budget: 'budget' in request ? request.budget : 60,
    override: 'override_reason' in request ? request.override_reason ?? '' : '',
    changeReason: 'change_reason' in request ? request.change_reason : '',
  };
}
export interface DecisionEvent {
  event_id: string; request_id: string; hypothesis_id: string; revision: number;
  dataset_version: string; receipt: string; kind?: 'decision' | 'correction' | 'withdrawal'; sequence?: number; expected_head?: string | null; recorded_at?: string; request?: HumanDecisionAction;
}
export interface DecisionRead { head: string | null; events: DecisionEvent[]; current: DecisionEvent | null }
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type RecoveryState = 'ready' | 'recorded' | 'recorded_pending' | 'retry_ready' | 'conflict' | 'mismatch' | 'unavailable' | 'pending' | 'invalid' | 'rejected' | 'draft_unavailable';
export type SaveResult = { state: RecoveryState; event?: DecisionEvent; read?: DecisionRead; request?: HumanDecisionAction; error?: string };
const endpoint = '/api/human-decisions';
class ReadMismatch extends Error {}
export function validateHumanDecision(input: HumanDecisionAction): string | null {
  const request = input as unknown as Record<string, unknown>;
  const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
  const text = (value: unknown) => typeof value === 'string' && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufeff]/u.test(value) && value.length <= 4096;
  const nonempty = (value: unknown) => text(value) && (value as string).trim().length > 0;
  const common = ['request_id', 'hypothesis_id', 'revision', 'dataset_version', 'expected_head', 'operator'];
  const withdrawal = request.kind === 'withdrawal';
  const correction = request.kind === 'correction';
  const keys = withdrawal ? [...common, 'kind', 'change_reason'] : [...common, 'decision', 'reason', 'budget', 'override_reason', ...(correction ? ['kind', 'change_reason'] : [])];
  if (Object.keys(request).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(request, key)) || !id(request.request_id) || !id(request.hypothesis_id) || !Number.isSafeInteger(request.revision) || (request.revision as number) < 1 || !nonempty(request.dataset_version) || !(request.expected_head === null || id(request.expected_head)) || !nonempty(request.operator) || (request.kind !== undefined && !withdrawal && !correction)) return '记录对象、署名或请求格式不正确。';
  if ((withdrawal || correction) && (!id(request.expected_head) || !nonempty(request.change_reason))) return '更正或撤回需要当前记录和有效的变更理由。';
  if (!withdrawal && (!['selected', 'deferred', 'rejected'].includes(request.decision as string) || !nonempty(request.reason) || !Number.isSafeInteger(request.budget) || (request.budget as number) < 0 || !(request.override_reason === null || text(request.override_reason)))) return '决定、理由、budget 或 override 不合法；文本最多 4096 字符且不能包含控制字符。';
  return null;
}
export function pendingKey(target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>): string {
  return `genieyumi.humanDecision.pending.v1:${JSON.stringify([target.hypothesis_id, target.revision, target.dataset_version])}`;
}
const rejectionKey = (target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>) => `genieyumi.humanDecision.rejection.v1:${pendingKey(target)}`;
const draftKey = (target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>) => `genieyumi.humanDecision.draft.v1:${JSON.stringify([target.hypothesis_id, target.revision, target.dataset_version])}`;
export function readHumanDecisionDraft(storage: StorageLike | null, target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>): HumanDecisionDraft | null {
  try {
    const raw = storage?.getItem(draftKey(target));
    if (!raw) return null;
    const draft = JSON.parse(raw) as HumanDecisionDraft;
    if (!draft || !['selected', 'deferred', 'rejected'].includes(draft.choice) || typeof draft.reason !== 'string' || typeof draft.operator !== 'string' || typeof draft.budget !== 'number' || !Number.isFinite(draft.budget) || typeof draft.override !== 'string' || typeof draft.changeReason !== 'string') return null;
    return draft;
  } catch { return null; }
}
export function writeHumanDecisionDraft(storage: StorageLike | null, target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>, draft: HumanDecisionDraft): boolean {
  if (!storage || !Number.isFinite(draft.budget)) return false;
  try {
    const raw = JSON.stringify(draft); const key = draftKey(target);
    storage.setItem(key, raw);
    return storage.getItem(key) === raw;
  } catch { return false; }
}
const rejectionCodes = new Set(['INVALID_REQUEST', 'INVALID_BINDING', 'INVALID_JSON', 'OVERRIDE_REQUIRED']);
export async function readHumanDecisions(target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>, fetcher: typeof fetch = fetch): Promise<DecisionRead> {
  const query = new URLSearchParams({ hypothesis_id: target.hypothesis_id, revision: String(target.revision), dataset_version: target.dataset_version });
  const response = await fetcher(`${endpoint}?${query}`, { cache: 'no-store' });
  if (!response.ok) throw new Error('read unavailable');
  let data: DecisionRead;
  try { data = await response.json(); } catch { throw new ReadMismatch('invalid read'); }
  if (!data || !Array.isArray(data.events) || !(data.head === null || typeof data.head === 'string') || !(data.current === null || typeof data.current === 'object' && data.current !== null)) throw new ReadMismatch('invalid read');
  const seen = new Set<string>();
  let previous: DecisionEvent | undefined;
  for (const event of data.events) {
    if (!event || typeof event.event_id !== 'string' || !event.event_id || typeof event.request_id !== 'string' || !event.request_id || typeof event.receipt !== 'string' || !event.receipt || event.hypothesis_id !== target.hypothesis_id || event.revision !== target.revision || event.dataset_version !== target.dataset_version || seen.has(event.event_id) || (event.sequence !== undefined && (!Number.isSafeInteger(event.sequence) || event.sequence < 1 || (previous?.sequence !== undefined && event.sequence <= previous.sequence))) || (event.expected_head !== undefined && event.expected_head !== (previous?.event_id ?? null))) throw new ReadMismatch('invalid event');
    seen.add(event.event_id);
    previous = event;
  }
  const last = data.events.at(-1);
  if ((last?.event_id ?? null) !== data.head || (last?.kind === 'withdrawal' ? data.current !== null : (data.current?.event_id ?? null) !== data.head) || (data.current && last && (data.current.receipt !== last.receipt || data.current.request_id !== last.request_id || data.current.hypothesis_id !== target.hypothesis_id || data.current.revision !== target.revision || data.current.dataset_version !== target.dataset_version))) throw new ReadMismatch('inconsistent head');
  return data;
}
const sameRequest = (left: HumanDecisionAction, right: HumanDecisionAction) => {
  const a = Object.entries(left); const b = Object.entries(right);
  return a.length === b.length && a.every(([key, value]) => (right as unknown as Record<string, unknown>)[key] === value);
};
export async function reconcileHumanDecision(storage: StorageLike | null, target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>, fetcher: typeof fetch = fetch, isCurrent: () => boolean = () => true, expected?: { event_id: string; receipt: string }): Promise<SaveResult> {
  if (!storage) return { state: 'unavailable' };
  const key = pendingKey(target);
  let raw: string | null;
  let rejection: string | null;
  try { raw = storage.getItem(key); rejection = storage.getItem(rejectionKey(target)); } catch { return { state: 'unavailable' }; }
  let request: HumanDecisionAction | undefined;
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw) as HumanDecisionAction;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.request_id !== 'string' || !parsed.request_id || parsed.hypothesis_id !== target.hypothesis_id || parsed.revision !== target.revision || parsed.dataset_version !== target.dataset_version || !(parsed.expected_head === null || typeof parsed.expected_head === 'string')) return { state: 'mismatch' };
      request = parsed;
    } catch { return { state: 'mismatch' }; }
  }
  let rejectedCode: string | undefined;
  if (raw && rejection) {
    try {
      const saved = JSON.parse(rejection) as { raw?: string; code?: string };
      if (saved.raw === raw && typeof saved.code === 'string' && rejectionCodes.has(saved.code)) rejectedCode = saved.code;
    } catch { return { state: 'mismatch', request }; }
  }
  let read: DecisionRead;
  try { read = await readHumanDecisions(target, fetcher); } catch (error) { return { state: error instanceof ReadMismatch ? 'mismatch' : 'unavailable', request }; }
  if (!isCurrent()) return { state: 'pending', request };
  if (!request || raw === null) return { state: read.head ? 'recorded' : 'ready', read };
  const found = read.events.find(event => event.request_id === request!.request_id);
  if (found) {
    if (!found.event_id || !found.receipt || found.hypothesis_id !== target.hypothesis_id || found.revision !== target.revision || found.dataset_version !== target.dataset_version || !found.request || !sameRequest(found.request, request) || (expected && (expected.event_id !== found.event_id || expected.receipt !== found.receipt))) return { state: 'mismatch', request, read };
    try {
      if (!isCurrent() || storage.getItem(key) !== raw) return { state: 'recorded_pending', request, event: found, read };
      storage.removeItem(key);
      if (storage.getItem(key) !== null) return { state: 'recorded_pending', request, event: found, read };
      if (rejectedCode) storage.removeItem(rejectionKey(target));
    } catch { return { state: 'recorded_pending', request, event: found, read }; }
    return { state: 'recorded', event: found, read };
  }
  if (expected) return { state: 'mismatch', request, read };
  return { state: read.head !== request.expected_head ? 'conflict' : rejectedCode ? 'rejected' : 'retry_ready', request, read, error: rejectedCode };
}
async function dispatchPending(storage: StorageLike, request: HumanDecisionAction, raw: string, fetcher: typeof fetch, isCurrent: () => boolean): Promise<SaveResult> {
  try {
    if (!isCurrent() || storage.getItem(pendingKey(request)) !== raw) return { state: 'pending', request };
    const response = await fetcher(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
    if (!isCurrent()) return { state: 'pending', request };
    if (response.status === 409) {
      const result = await reconcileHumanDecision(storage, request, fetcher, isCurrent);
      return result.state === 'retry_ready' ? { ...result, state: 'pending' } : result;
    }
    if (response.status === 400) {
      let code: unknown;
      try { code = (await response.json()).error; } catch { return { state: 'pending', request }; }
      if (typeof code !== 'string' || !rejectionCodes.has(code) || !isCurrent()) return { state: 'pending', request };
      try {
        if (storage.getItem(pendingKey(request)) !== raw) return { state: 'pending', request };
        const marker = JSON.stringify({ raw, code });
        storage.setItem(rejectionKey(request), marker);
        if (storage.getItem(rejectionKey(request)) !== marker) return { state: 'pending', request };
      } catch { return { state: 'pending', request }; }
      return await reconcileHumanDecision(storage, request, fetcher, isCurrent);
    }
    if (!response.ok) return { state: 'pending', request };
    const result = await response.json() as { event: DecisionEvent; receipt: string };
    const e = result.event;
    if (!e || !e.event_id || !e.receipt || e.receipt !== result.receipt || e.request_id !== request.request_id || e.hypothesis_id !== request.hypothesis_id || e.revision !== request.revision || e.dataset_version !== request.dataset_version) return { state: 'mismatch', request };
    return await reconcileHumanDecision(storage, request, fetcher, isCurrent, { event_id: e.event_id, receipt: e.receipt });
  } catch { return { state: 'pending', request }; }
}
export async function retryHumanDecision(storage: StorageLike | null, target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>, fetcher: typeof fetch = fetch, isCurrent: () => boolean = () => true): Promise<SaveResult> {
  const observed = await reconcileHumanDecision(storage, target, fetcher, isCurrent);
  if (!storage || observed.state !== 'retry_ready' || !observed.request || !isCurrent()) return observed;
  try {
    const raw = storage.getItem(pendingKey(target));
    if (raw === null || !sameRequest(JSON.parse(raw) as HumanDecisionAction, observed.request)) return { state: 'mismatch', read: observed.read };
    return await dispatchPending(storage, observed.request, raw, fetcher, isCurrent);
  } catch { return { state: 'unavailable', request: observed.request, read: observed.read }; }
}
export async function prepareHumanDecision(storage: StorageLike | null, target: Pick<HumanDecisionRequest, 'hypothesis_id' | 'revision' | 'dataset_version'>, fetcher: typeof fetch = fetch, isCurrent: () => boolean = () => true, draft: () => HumanDecisionDraft | null = () => null): Promise<SaveResult> {
  const observed = await reconcileHumanDecision(storage, target, fetcher, isCurrent);
  if (!storage || !['conflict', 'rejected'].includes(observed.state) || !observed.request || !observed.read || !isCurrent()) return observed;
  try {
    const key = pendingKey(target); const raw = storage.getItem(key);
    if (!raw || !sameRequest(JSON.parse(raw) as HumanDecisionAction, observed.request)) return { state: 'mismatch', read: observed.read };
    if (!isCurrent()) return { state: 'pending', request: observed.request, read: observed.read };
    const preparedDraft = draft();
    if (!preparedDraft || !writeHumanDecisionDraft(storage, target, preparedDraft)) return { state: 'draft_unavailable', request: observed.request, read: observed.read, error: observed.error };
    if (!isCurrent() || storage.getItem(key) !== raw) return { state: 'pending', request: observed.request, read: observed.read };
    storage.removeItem(key);
    if (storage.getItem(key) !== null) return { state: 'unavailable', request: observed.request, read: observed.read };
    storage.removeItem(rejectionKey(target));
    return { state: observed.read.head ? 'recorded' : 'ready', request: observed.request, read: observed.read };
  } catch { return { state: 'unavailable', request: observed.request, read: observed.read }; }
}
export async function submitHumanDecision(storage: StorageLike | null, request: HumanDecisionAction, fetcher: typeof fetch = fetch, isCurrent: () => boolean = () => true): Promise<SaveResult> {
  const error = validateHumanDecision(request);
  if (error) return { state: 'invalid', error };
  if (!storage) return { state: 'unavailable' };
  const key = pendingKey(request);
  try {
    if (storage.getItem(key) !== null) return { state: 'pending' };
    const pending = JSON.stringify(request);
    storage.setItem(key, pending);
    if (storage.getItem(key) !== pending) return { state: 'unavailable' };
  } catch { return { state: 'unavailable' }; }
  return dispatchPending(storage, request, JSON.stringify(request), fetcher, isCurrent);
}
