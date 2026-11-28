import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { listMaterialDrafts, loadMaterialDraft, saveMaterialDraft } from './material-drafts.ts';
import { createHumanRecordsClient, type HumanRecordEvent, type HumanRecordRequest } from './human-records.ts';

function storage() {
  const values = new Map<string, string>();
  return { values, get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); } };
}
const binding = { dataset_version: 'ds1', entity_id: 'M1' };
const original = { object_id: '81810000-0000-4000-8000-000000000001', label: 'Original spectrum' };
const valid = (value: unknown): value is typeof original => !!value && typeof value === 'object'
  && 'object_id' in value && typeof value.object_id === 'string' && 'label' in value && typeof value.label === 'string';
const fresh = () => ({ object_id: '81810000-0000-4000-8000-000000000099', label: '' });

test('material selection survives a revision advance and copies a legacy draft without changing its original bytes', () => {
  const saved = storage();
  const oldKey = 'genieyumi.artifact.draft.v1:["hyp-a",1,"ds1","M1"]';
  const oldBytes = JSON.stringify(original, null, 2);
  saved.setItem(oldKey, oldBytes);
  const recovered = loadMaterialDraft(saved, 'artifact', binding, valid, fresh);
  assert.equal(recovered.status, 'ready');
  assert.deepEqual(recovered.draft, original);
  assert.equal(saved.getItem(oldKey), oldBytes, 'reading compatibility never edits the original');
  saveMaterialDraft(saved, 'artifact', binding, recovered.draft!);
  assert.equal(saved.getItem(oldKey), oldBytes);
  // The new key is independent of hypothesis identity and revision.
  assert.equal(saved.getItem('genieyumi.artifact.draft.v2:["ds1","M1"]'), JSON.stringify(original));
  assert.deepEqual(loadMaterialDraft(saved, 'artifact', binding, valid, fresh).draft, original);
  assert.equal(loadMaterialDraft(saved, 'artifact', { ...binding, entity_id: 'M2' }, valid, fresh).draft?.object_id, fresh().object_id);
});

test('a storage enumeration failure retains the old selection and does not manufacture a replacement UUID', () => {
  const saved = storage();
  saved.setItem(['genieyumi', 'artifact', 'draft', 'v2'].join('.') + ':["ds1","M1"]', JSON.stringify(original));
  const before = [...saved.values];
  let created = false;
  const result = loadMaterialDraft({ ...saved, key: () => null }, 'artifact', binding, valid, () => { created = true; return fresh(); });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.draft, null);
  assert.equal(created, false);
  assert.deepEqual([...saved.values], before);
});

test('multiple legacy revisions require a choice and preserve every draft; a saved choice survives the next open', () => {
  const saved = storage();
  saved.setItem('genieyumi.artifact.draft.v1:["hyp-a",1,"ds1","M1"]', JSON.stringify(original));
  saved.setItem('genieyumi.artifact.draft.v1:["hyp-a",2,"ds1","M1"]', JSON.stringify({ ...original, object_id: fresh().object_id, label: 'Another material' }));
  const before = [...saved.values];
  const selection = loadMaterialDraft(saved, 'artifact', binding, valid, () => { throw new Error('no replacement selection'); });
  assert.equal(selection.status, 'choose');
  assert.equal(selection.draft, null);
  assert.deepEqual(selection.candidates.map(item => item.draft.label), ['Original spectrum', 'Another material']);
  assert.deepEqual([...saved.values], before, 'discovery never copies or removes a draft');
  saveMaterialDraft(saved, 'artifact', binding, selection.candidates[1].draft);
  const reopened = loadMaterialDraft(saved, 'artifact', binding, valid, fresh);
  assert.equal(reopened.status, 'ready');
  assert.equal(reopened.draft?.label, 'Another material');
  assert.equal(reopened.candidates.length, 3, 'both original choices remain reachable');
  for (const [key, bytes] of before) assert.equal(saved.getItem(key), bytes);
});

test('failed reads and corrupt drafts remain unavailable until a successful reread, without overwriting saved bytes', () => {
  const saved = storage();
  const key = ['genieyumi', 'artifact', 'draft', 'v1'].join('.') + ':["hyp-a",1,"ds1","M1"]';
  saved.setItem(key, JSON.stringify(original));
  const before = [...saved.values];
  const broken = { ...saved, getItem: () => { throw new Error('temporary read failure'); } };
  assert.equal(loadMaterialDraft(broken, 'artifact', binding, valid, fresh).status, 'unavailable');
  assert.throws(() => saveMaterialDraft(broken, 'artifact', binding, fresh()), /temporary read failure/);
  assert.deepEqual([...saved.values], before);
  assert.deepEqual(loadMaterialDraft(saved, 'artifact', binding, valid, fresh).draft, original);
  saved.setItem(key, '{unreadable');
  assert.equal(loadMaterialDraft(saved, 'artifact', binding, valid, fresh).draft, null);
  assert.equal(saved.getItem(key), '{unreadable');
});

test('historical discovery uses only recorded bindings and never fills unknown legacy bindings from another identity', () => {
  const saved = storage();
  saved.setItem('genieyumi.artifact.draft.v1:["hyp-a",1,"old-dataset","old-metabolite"]', JSON.stringify(original));
  saved.setItem('genieyumi.artifact.draft.v1:["hyp-a",2,null,null]', JSON.stringify({ ...original, label: 'Unknown historical ownership' }));
  saved.setItem('genieyumi.hostedIdentity.draft.v1:["hyp-a",1,"ds1","M1"]', JSON.stringify({ ...original, label: 'Separate identity statement' }));
  const before = [...saved.values];
  assert.deepEqual(listMaterialDrafts(saved, 'artifact', valid).map(item => item.binding), [{ dataset_version: 'old-dataset', entity_id: 'old-metabolite' }]);
  assert.equal(loadMaterialDraft(saved, 'artifact', binding, valid, fresh).draft?.label, '');
  assert.equal(loadMaterialDraft(saved, 'artifact', { ...binding, dataset_version: 'old-dataset' }, valid, fresh).draft?.label, '');
  assert.equal(loadMaterialDraft(saved, 'identity', binding, valid, fresh).draft?.label, 'Separate identity statement');
  assert.deepEqual([...saved.values], before);
});

function signed<T extends 'artifact' | 'identity'>(request: HumanRecordRequest<T>, sequence: number): HumanRecordEvent<T> {
  const body = { schema_version: 1 as const, event_id: `event-${sequence}`, sequence, recorded_at: '2026-11-01T09:00:00Z', request,
    attribution: { operator: request.operator, verified: false as const } };
  const encoded = JSON.stringify(body, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
  return { ...body, receipt: createHash('sha256').update(encoded).digest('hex') };
}
const artifactRequest: HumanRecordRequest = { dataset_version: 'ds1', type: 'artifact', object_id: original.object_id, request_id: 'original-artifact-request',
  expected_head: null, action: 'record', operator: 'Local operator', reason: 'Original reason before revision advance',
  payload: { entity_id: 'M1', kind: 'ms2', label: 'Original spectrum', source_note: 'Original declared source', declared_sha256: null, declared_bytes: null } };

test('lost identity and artifact responses remain reachable after revision advance; reopening reconciles exact originals by GET', async () => {
  const saved = storage();
  const identityRequest: HumanRecordRequest<'identity'> = { type: 'identity', dataset_version: 'ds1', object_id: fresh().object_id,
    request_id: 'original-identity-request', expected_head: null, action: 'record', operator: 'Original identity operator', reason: 'Before revision three',
    payload: { entity_id: 'M1', ms2: { state: 'recorded', artifact_ref: null }, standard: { state: 'absent', artifact_ref: null }, note: 'Original identity note' } };
  const identityDraft = { object_id: identityRequest.object_id, ms2: identityRequest.payload!.ms2, standard: identityRequest.payload!.standard,
    note: 'Original identity note', operator: identityRequest.operator, reason: identityRequest.reason };
  const validIdentity = (value: unknown): value is typeof identityDraft => !!value && typeof value === 'object' && 'object_id' in value && 'ms2' in value;
  const identityKey = 'genieyumi.hostedIdentity.draft.v1:["hyp-a",2,"ds1","M1"]';
  const artifactKey = 'genieyumi.artifact.draft.v1:["hyp-a",2,"ds1","M1"]';
  saved.setItem(identityKey, JSON.stringify(identityDraft));
  saved.setItem(artifactKey, JSON.stringify(original));
  const disconnected = createHumanRecordsClient(saved, async () => { throw new Error('response lost'); });
  assert.equal((await disconnected.submit(identityRequest)).state, 'pending');
  assert.equal((await disconnected.submit(artifactRequest)).state, 'pending');
  const before = new Map(saved.values);
  // At revision 3, restore both selections using the original entity/dataset, with no revision argument.
  const identitySelection = loadMaterialDraft(saved, 'identity', binding, validIdentity, () => { throw new Error('must not replace identity'); });
  const artifactSelection = loadMaterialDraft(saved, 'artifact', binding, valid, () => { throw new Error('must not replace artifact'); });
  saveMaterialDraft(saved, 'identity', binding, identitySelection.draft!);
  saveMaterialDraft(saved, 'artifact', binding, artifactSelection.draft!);
  for (const [key, bytes] of before) assert.equal(saved.getItem(key), bytes, 'migration leaves every original draft and pending byte unchanged');
  const methods: string[] = [];
  const eventI = signed(identityRequest, 1);
  const eventA = signed(artifactRequest, 2);
  const reopened = createHumanRecordsClient(saved, async (url, options) => {
    methods.push(options?.method ?? 'GET');
    const event = new URL(String(url), 'http://workstation.test').searchParams.get('type') === 'identity' ? eventI : eventA;
    return new Response(JSON.stringify({ events: [event], head: event.event_id, current: event }));
  });
  const recoveredIdentity = await reopened.reconcile({ type: 'identity', dataset_version: 'ds1', object_id: identitySelection.draft!.object_id });
  const recoveredArtifact = await reopened.reconcile({ type: 'artifact', dataset_version: 'ds1', object_id: artifactSelection.draft!.object_id });
  assert.equal(recoveredIdentity.state, 'recorded');
  assert.equal(recoveredArtifact.state, 'recorded');
  assert.deepEqual(recoveredIdentity.request, identityRequest);
  assert.deepEqual(recoveredArtifact.request, artifactRequest);
  assert.deepEqual(recoveredIdentity.read?.events[0].request, identityRequest);
  assert.deepEqual(recoveredArtifact.read?.events[0].request, artifactRequest);
  assert.deepEqual(methods, ['GET', 'GET']);
  assert.equal(reopened.pending(identityRequest), null);
  assert.equal(reopened.pending(artifactRequest), null);
  assert.equal(saved.getItem(identityKey), before.get(identityKey));
  assert.equal(saved.getItem(artifactKey), before.get(artifactKey));
});

test('an absent host event after recovery requires explicit retry of the retained request, never a rebuilt request', async () => {
  const saved = storage();
  saved.setItem('genieyumi.artifact.draft.v1:["hyp-a",1,"ds1","M1"]', JSON.stringify(original));
  await createHumanRecordsClient(saved, async () => { throw new Error('offline'); }).submit(artifactRequest);
  const selection = loadMaterialDraft(saved, 'artifact', binding, valid, fresh);
  saveMaterialDraft(saved, 'artifact', binding, selection.draft!);
  const methods: string[] = [];
  const event = signed(artifactRequest, 1);
  let retainedBody: unknown;
  const client = createHumanRecordsClient(saved, async (_url, options) => {
    methods.push(options?.method ?? 'GET');
    if (options?.method === 'POST') { retainedBody = JSON.parse(String(options.body)); return new Response(JSON.stringify({ event, receipt: event.receipt })); }
    return new Response(JSON.stringify(methods.includes('POST') ? { events: [event], head: event.event_id, current: event } : { events: [], head: null, current: null }));
  });
  assert.equal((await client.reconcile(artifactRequest)).state, 'retry_ready');
  assert.deepEqual(methods, ['GET']);
  assert.deepEqual(client.pending(artifactRequest), artifactRequest);
  assert.equal((await client.retry(artifactRequest)).state, 'recorded');
  assert.deepEqual(retainedBody, artifactRequest);
  assert.deepEqual(methods, ['GET', 'GET', 'POST', 'GET']);
});

test('a corrupt read-back after recovery retains the exact pending bytes and original selection', async () => {
  const saved = storage();
  saved.setItem('genieyumi.artifact.draft.v1:["hyp-a",1,"ds1","M1"]', JSON.stringify(original));
  await createHumanRecordsClient(saved, async () => { throw new Error('offline'); }).submit(artifactRequest);
  const before = [...saved.values];
  const event = signed(artifactRequest, 1);
  const client = createHumanRecordsClient(saved, async () => new Response(JSON.stringify({ events: [{ ...event, receipt: '0'.repeat(64) }], head: event.event_id, current: event })));
  assert.equal((await client.reconcile(artifactRequest)).state, 'mismatch');
  assert.deepEqual([...saved.values], before);
  assert.deepEqual(loadMaterialDraft(saved, 'artifact', binding, valid, fresh).draft, original);
  assert.deepEqual(client.pending(artifactRequest), artifactRequest);
});
