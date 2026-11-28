import { contentSha256 } from '../browser-compat.ts';
/** Protected human-record transport. Retention never establishes scientific evidence. */
import type { HypothesisDetail } from './ledger.ts';
import { validateHostedPackage, packageTransition, type HostedPackage } from '../package/hosted.ts';
import { validateHostedProposal, proposalTransition, type HostedProposal } from '../governance/hosted-proposal.ts';
import { validateClaimContext, type ClaimContext } from './claim-context.ts';

/** The detail's top-level dataset is the active catalog, not the hypothesis binding.
 * Its identity/pair describe the current revision; they cannot bind historical material. */
export function artifactReferenceBinding(detail: HypothesisDetail, historical: boolean): { dataset_version: string; entity_id: string } | null {
  const dataset = detail.hypothesis.dataset_version;
  const entity = detail.identity;
  if (historical || !dataset?.trim() || entity?.entity_type !== 'metabolite' || !entity.entity_id?.trim()) return null;
  const endpoints = [detail.pair?.src, detail.pair?.dst];
  return endpoints.some(endpoint => endpoint?.type === 'metabolite' && endpoint.id === entity.entity_id)
    ? { dataset_version: dataset, entity_id: entity.entity_id } : null;
}

/** Classification is a current catalog projection, never a statement from the host record. */
export function hostedIdentityClassification(detail: HypothesisDetail, historical: boolean): boolean | null {
  const binding = artifactReferenceBinding(detail, historical);
  return binding && detail.dataset_version === binding.dataset_version && typeof detail.identity?.classified === 'boolean'
    ? detail.identity.classified : null;
}

export type ArtifactKind = 'wet_lab' | 'ms2' | 'standard' | 'external_analysis';
export interface ArtifactReference {
  entity_id: string;
  kind: ArtifactKind;
  label: string;
  source_note: string;
  declared_sha256: string | null;
  declared_bytes: number | null;
}
export type HumanRecordType = 'artifact' | 'identity' | 'package' | 'proposal' | 'claim_context';
export interface FrozenArtifactReference { object_id: string; event_id: string; receipt: string }
export type IdentityAssertionState = 'recorded' | 'absent' | 'not_recorded';
export interface IdentityAssertion { state: IdentityAssertionState; artifact_ref: FrozenArtifactReference | null }
export interface IdentityAttestation {
  entity_id: string;
  ms2: IdentityAssertion;
  standard: IdentityAssertion;
  note: string | null;
}
export interface IdentityReferenceAssessment {
  state: 'current' | 'superseded' | 'withdrawn' | 'unavailable' | 'mismatch';
  event?: HumanRecordEvent;
  head?: string | null;
}
export type HumanRecordPayload<T extends HumanRecordType> = T extends 'identity' ? IdentityAttestation : T extends 'package' ? HostedPackage : T extends 'proposal' ? HostedProposal : T extends 'claim_context' ? ClaimContext : ArtifactReference;
export interface HumanRecordBinding<T extends HumanRecordType = 'artifact'> { type: T; object_id: string; dataset_version: string }
export interface HumanRecordRequest<T extends HumanRecordType = 'artifact'> extends HumanRecordBinding<T> {
  request_id: string;
  expected_head: string | null;
  action: 'record' | 'correct' | 'withdraw';
  operator: string;
  reason: string;
  payload: HumanRecordPayload<T> | null;
}
export interface HumanRecordEvent<T extends HumanRecordType = 'artifact'> {
  schema_version: 1;
  event_id: string;
  sequence: number;
  recorded_at: string;
  request: HumanRecordRequest<T>;
  attribution: { operator: string; verified: false };
  receipt: string;
}
export interface HumanRecordStream<T extends HumanRecordType = 'artifact'> { events: HumanRecordEvent<T>[]; head: string | null; current: HumanRecordEvent<T> | null }
export interface HumanRecordItem<T extends HumanRecordType = 'artifact'> { object_id: string; head: string; current: HumanRecordEvent<T> | null }
export interface RecordStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
export interface HumanRecordResult<T extends HumanRecordType = 'artifact'> {
  state: 'recorded' | 'pending' | 'retry_ready' | 'conflict' | 'rejected' | 'unavailable' | 'mismatch';
  request: HumanRecordRequest<T>;
  event?: HumanRecordEvent<T>;
  read?: HumanRecordStream<T>;
  error?: string;
}
const path = '/api/human-records';
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
const pendingKey = (target: HumanRecordBinding<HumanRecordType>) => `genieyumi.humanRecord.pending.v1:${JSON.stringify([target.type, target.dataset_version, target.object_id])}`;
class ReadFailure extends Error {}
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const exactKeys = (value: unknown, keys: string[]): boolean => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const entityOf = (payload: HumanRecordPayload<HumanRecordType> | null) => payload && 'entity_id' in payload ? payload.entity_id : undefined;
function validRequest(request: HumanRecordRequest<HumanRecordType>): boolean {
  if (!request || !['artifact', 'identity', 'package', 'proposal', 'claim_context'].includes(request.type) || !nonempty(request.object_id) || !nonempty(request.dataset_version)
    || !nonempty(request.request_id) || !nonempty(request.operator) || !nonempty(request.reason)
    || !(request.expected_head === null || nonempty(request.expected_head))) return false;
  if (request.action === 'withdraw') return request.payload === null && request.expected_head !== null;
  if (!['record', 'correct'].includes(request.action) || (request.action === 'record' && request.expected_head !== null)
    || (request.action === 'correct' && request.expected_head === null) || !request.payload) return false;
  if (request.type === 'proposal') return validateHostedProposal(request.payload, request.operator, request.reason);
  if (request.type === 'claim_context') return validateClaimContext(request.payload);
  if (!nonempty(entityOf(request.payload))) return false;
  if (request.type === 'package') return validateHostedPackage(request.payload, request.object_id)
    && (request.action !== 'record' || packageTransition(null, request.payload));
  if (request.type === 'identity') {
    const payload = request.payload as IdentityAttestation;
    return exactKeys(payload, ['entity_id', 'ms2', 'standard', 'note']) && !!payload.ms2 && !!payload.standard && (payload.note === null || nonempty(payload.note))
      && [payload.ms2, payload.standard].every(slot => exactKeys(slot, ['state', 'artifact_ref']) && ['recorded', 'absent', 'not_recorded'].includes(slot.state)
        && (slot.artifact_ref === null || (slot.state === 'recorded' && exactKeys(slot.artifact_ref, ['object_id', 'event_id', 'receipt'])
          && uuid(slot.artifact_ref.object_id) && uuid(slot.artifact_ref.event_id) && /^[a-f0-9]{64}$/.test(slot.artifact_ref.receipt))));
  }
  const payload = request.payload as ArtifactReference;
  return nonempty(payload.label) && nonempty(payload.source_note)
    && ['wet_lab', 'ms2', 'standard', 'external_analysis'].includes(payload.kind)
    && (payload.declared_sha256 === null || /^[a-f0-9]{64}$/.test(payload.declared_sha256))
    && (payload.declared_bytes === null || (Number.isSafeInteger(payload.declared_bytes) && payload.declared_bytes >= 0));
}

async function verifyEvent(event: HumanRecordEvent<HumanRecordType>): Promise<void> {
  if (!event || event.schema_version !== 1 || !validRequest(event.request) || event.attribution?.verified !== false || event.attribution.operator !== event.request.operator
    || !Number.isSafeInteger(event.sequence) || event.sequence < 1 || !nonempty(event.event_id) || !nonempty(event.recorded_at)
    || !/^[a-f0-9]{64}$/.test(event.receipt)) throw new ReadFailure('INVALID_RECORD');
  const { receipt, ...body } = event;
  if (await contentSha256(canonical(body)) !== receipt) throw new ReadFailure('RECEIPT_MISMATCH');
}

export function createHumanRecordsClient(storage: RecordStorage | null, fetcher: typeof fetch = fetch) {
  const pending = <T extends HumanRecordType>(target: HumanRecordBinding<T>): HumanRecordRequest<T> | null => {
    const raw = storage?.getItem(pendingKey(target));
    if (!raw) return null;
    const request = JSON.parse(raw) as HumanRecordRequest<T>;
    if (!validRequest(request) || request.type !== target.type || request.object_id !== target.object_id || request.dataset_version !== target.dataset_version) throw new ReadFailure('INVALID_PENDING');
    return request;
  };
  async function list<T extends HumanRecordType>(target: { type: T; dataset_version: string; entity_id?: string }): Promise<HumanRecordItem<T>[]> {
    if (target.type === 'proposal' ? target.entity_id !== undefined
      : target.type === 'claim_context' ? target.entity_id !== undefined && !nonempty(target.entity_id)
        : !nonempty(target.entity_id)) throw new ReadFailure('INVALID_LIST_SCOPE');
    const params = new URLSearchParams({ type: target.type, dataset_version: target.dataset_version });
    if (target.entity_id !== undefined) params.set('entity_id', target.entity_id);
    const response = await fetcher(`${path}?${params}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('READ_UNAVAILABLE');
    const body = await response.json();
    if (!body || body.type !== target.type || body.dataset_version !== target.dataset_version || !Array.isArray(body.items)) throw new ReadFailure('INVALID_LIST');
    const ids = new Set<string>();
    for (const item of body.items as HumanRecordItem<T>[]) {
      if (!item || !nonempty(item.object_id) || !nonempty(item.head) || ids.has(item.object_id)) throw new ReadFailure('INVALID_LIST');
      ids.add(item.object_id);
      if (item.current !== null) {
        await verifyEvent(item.current);
        const request = item.current.request;
        if (item.current.event_id !== item.head || request.type !== target.type || request.dataset_version !== target.dataset_version
          || request.object_id !== item.object_id || (target.entity_id !== undefined && entityOf(request.payload) !== target.entity_id) || request.action === 'withdraw') throw new ReadFailure('BINDING_MISMATCH');
      }
    }
    return body.items;
  }
  async function read<T extends HumanRecordType>(target: HumanRecordBinding<T>): Promise<HumanRecordStream<T>> {
    const response = await fetcher(`${path}?${new URLSearchParams({ type: target.type, dataset_version: target.dataset_version, object_id: target.object_id })}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('READ_UNAVAILABLE');
    const result = await response.json() as HumanRecordStream<T>;
    if (!result || !Array.isArray(result.events)) throw new ReadFailure('INVALID_HISTORY');
    let previous: HumanRecordEvent<T> | null = null;
    const requests = new Set<string>();
    const ids = new Set<string>();
    for (const event of result.events) {
      await verifyEvent(event);
      if (event.request.type !== target.type || event.request.dataset_version !== target.dataset_version || event.request.object_id !== target.object_id) throw new ReadFailure('BINDING_MISMATCH');
      if (event.request.expected_head !== (previous?.event_id ?? null) || event.sequence <= (previous?.sequence ?? 0)
        || ids.has(event.event_id) || requests.has(event.request.request_id)
        || (previous && event.request.payload && entityOf(event.request.payload) !== entityOf(result.events[0].request.payload))
        || (previous === null ? event.request.action !== 'record' : event.request.action === 'record' || previous.request.action === 'withdraw')) throw new ReadFailure('INVALID_LINEAGE');
      if (event.request.type === 'package' && event.request.payload
        && !packageTransition((previous?.request.payload ?? null) as HostedPackage | null, event.request.payload as HostedPackage)) throw new ReadFailure('INVALID_PACKAGE_TRANSITION');
      if (event.request.type === 'proposal' && event.request.payload
        && !proposalTransition((previous?.request.payload ?? null) as HostedProposal | null, event.request.payload as HostedProposal)) throw new ReadFailure('INVALID_PROPOSAL_SCOPE');
      if (event.request.type === 'claim_context' && event.request.payload && previous?.request.payload) {
        const prior = previous.request.payload as ClaimContext;
        const next = event.request.payload as ClaimContext;
        if ((['entity_id', 'hypothesis_id', 'revision', 'task_address', 'task_type', 'condition'] as const).some(key => prior[key] !== next[key])) throw new ReadFailure('INVALID_CLAIM_SCOPE');
      }
      ids.add(event.event_id); requests.add(event.request.request_id); previous = event;
    }
    if (result.head !== (previous?.event_id ?? null) || canonical(result.current) !== canonical(previous?.request.action === 'withdraw' ? null : previous)) throw new ReadFailure('INVALID_HEAD');
    return result;
  }
  async function dispatch<T extends HumanRecordType>(request: HumanRecordRequest<T>): Promise<HumanRecordResult<T>> {
    try {
      const response = await fetcher(path, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      if (!response.ok) {
        let code: string | undefined;
        try { const body = await response.json(); if (typeof body?.error === 'string') code = body.error; } catch { /* retain uncertain request */ }
        return { state: code === 'BINDING_UNVERIFIED' || response.status === 400 ? 'rejected' : response.status === 409 ? 'conflict' : 'pending', request, error: code };
      }
      const saved = await response.json() as { event: HumanRecordEvent<T>; receipt: string };
      await verifyEvent(saved.event);
      if (saved.receipt !== saved.event.receipt || canonical(saved.event.request) !== canonical(request)) throw new ReadFailure('RECEIPT_MISMATCH');
      return finish(request, saved.receipt);
    } catch (error) { return { state: error instanceof ReadFailure ? 'mismatch' : 'pending', request }; }
  }
  async function finish<T extends HumanRecordType>(request: HumanRecordRequest<T>, receipt?: string): Promise<HumanRecordResult<T>> {
    try {
      const result = await read(request);
      const event = result.events.find(item => item.request.request_id === request.request_id);
      if (event) {
        if ((receipt && event.receipt !== receipt) || canonical(event.request) !== canonical(request)) throw new ReadFailure('READ_BACK_MISMATCH');
        storage?.removeItem(pendingKey(request));
        if (storage?.getItem(pendingKey(request))) throw new Error('STORAGE_UNAVAILABLE');
        return { state: 'recorded', request, event, read: result };
      }
      if (receipt) throw new ReadFailure('READ_BACK_MISMATCH');
      return { state: result.head !== request.expected_head ? 'conflict' : 'retry_ready', request, read: result };
    } catch (error) { return { state: error instanceof ReadFailure ? 'mismatch' : 'pending', request }; }
  }
  async function submit<T extends HumanRecordType>(request: HumanRecordRequest<T>): Promise<HumanRecordResult<T>> {
    try {
      if (!validRequest(request)) return { state: 'rejected', request, error: 'INVALID_REQUEST' };
      const prior = pending(request);
      if (prior) return { state: 'pending', request: prior };
      if (!storage) throw new Error('STORAGE_UNAVAILABLE');
      storage.setItem(pendingKey(request), JSON.stringify(request));
      if (canonical(pending(request)) !== canonical(request)) throw new Error('STORAGE_UNAVAILABLE');
    } catch { return { state: 'unavailable', request }; }
    return dispatch(request);
  }
  async function reconcile<T extends HumanRecordType>(target: HumanRecordBinding<T>): Promise<HumanRecordResult<T>> {
    let request: HumanRecordRequest<T>;
    try { const retained = pending(target); if (!retained) throw new Error('NO_PENDING'); request = retained; }
    catch { throw new Error('PENDING_UNAVAILABLE'); }
    return finish(request);
  }
  async function retry<T extends HumanRecordType>(target: HumanRecordBinding<T>): Promise<HumanRecordResult<T>> {
    const checked = await reconcile(target);
    return checked.state === 'retry_ready' ? dispatch(checked.request) : checked;
  }
  /** Explicit review action only; never silently replace or rebase an uncertain request. */
  async function prepareNew<T extends HumanRecordType>(target: HumanRecordBinding<T>): Promise<HumanRecordResult<T>> {
    const checked = await reconcile(target);
    if (checked.state === 'conflict' || checked.state === 'retry_ready') {
      try {
        storage?.removeItem(pendingKey(target));
        if (pending(target)) throw new Error('STORAGE_UNAVAILABLE');
      } catch { return { ...checked, state: 'unavailable' }; }
    }
    return checked;
  }
  /** Compare a retained material event with its current stream; never follow a new head. */
  async function inspectReference(binding: { dataset_version: string; entity_id: string }, kind: 'ms2' | 'standard', ref: FrozenArtifactReference): Promise<IdentityReferenceAssessment> {
    try {
      const stream = await read({ type: 'artifact', dataset_version: binding.dataset_version, object_id: ref.object_id });
      const pinned = stream.events.find(event => event.event_id === ref.event_id);
      if (!pinned || pinned.receipt !== ref.receipt || pinned.request.payload?.entity_id !== binding.entity_id || pinned.request.payload.kind !== kind) return { state: 'mismatch' };
      return { state: stream.current === null ? 'withdrawn' : stream.current.event_id === pinned.event_id ? 'current' : 'superseded', event: pinned, head: stream.head };
    } catch (error) { return { state: error instanceof ReadFailure ? 'mismatch' : 'unavailable' }; }
  }
  return { pending, read, list, submit, reconcile, retry, prepareNew, inspectReference };
}
