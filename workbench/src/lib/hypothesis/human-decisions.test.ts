import test from 'node:test';
import assert from 'node:assert/strict';
import { submitHumanDecision, reconcileHumanDecision, retryHumanDecision, prepareHumanDecision, readHumanDecisionDraft, decisionDraftForPreparation } from './human-decisions.ts';

test('host save persists the full request before dispatch and verifies an independent read', async () => {
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
  const request = { request_id: 'req-1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'selected' as const, reason: 'reason', operator: 'Ada', budget: 2, override_reason: null };
  const event = { event_id: 'event-1', request_id: 'req-1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'abc', request };
  let calls = 0;
  const fetcher: typeof fetch = async (_url, options) => {
    calls++;
    assert.ok([...map.values()].includes(JSON.stringify(request)));
    return new Response(JSON.stringify(options?.method === 'POST' ? { event, receipt: 'abc' } : { head: 'event-1', events: [event], current: event }));
  };
  const result = await submitHumanDecision(storage, request, fetcher);
  assert.equal(result.state, 'recorded');
  assert.equal(calls, 2);
  assert.equal(map.size, 0);
});

test('missing request contents on read-back remain unresolved', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt' };
  const result = await submitHumanDecision(storage, request, async (_url, options) => new Response(JSON.stringify(options?.method === 'POST' ? { event, receipt: 'receipt' } : { events: [event], head: 'e1', current: event })));
  assert.equal(result.state, 'mismatch');
  assert.equal(data.size, 1);
});

test('unavailable pending storage prevents any request from being sent', async () => {
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  let sent = false;
  const storage = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
  const result = await submitHumanDecision(storage, request, async () => { sent = true; return new Response(); });
  assert.equal(result.state, 'unavailable');
  assert.equal(sent, false);
});

test('a lost response retains the original request and blocks a fresh submission', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; throw new Error('lost response'); };
  assert.equal((await submitHumanDecision(storage, request, fetcher)).state, 'pending');
  assert.equal((await submitHumanDecision(storage, { ...request, request_id: 'r2' }, fetcher)).state, 'pending');
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse([...data.values()][0]), request);
});

test('verified withdrawal returns the ordered read and its null current state', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r2', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: 'e1', kind: 'withdrawal' as const, change_reason: 'reason', operator: 'Ada' };
  const event = { event_id: 'e2', request_id: 'r2', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt', kind: 'withdrawal' as const, request };
  const result = await submitHumanDecision(storage, request, async (_url, options) => new Response(JSON.stringify(options?.method === 'POST' ? { event, receipt: 'receipt' } : { events: [event], head: 'e2', current: null })));
  assert.equal(result.state, 'recorded');
  assert.equal(result.read?.current, null);
  assert.deepEqual(result.read?.events, [event]);
});

test('reload reconciles a lost committed response using only a read and recovers its original receipt', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  await submitHumanDecision(storage, request, async () => { throw new Error('response lost'); });
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'original', request };
  let calls = 0;
  const result = await reconcileHumanDecision(storage, request, async (_url, options) => {
    calls++;
    assert.notEqual(options?.method, 'POST');
    return new Response(JSON.stringify({ events: [event], head: 'e1', current: event }));
  });
  assert.equal(result.state, 'recorded');
  assert.equal(result.event?.receipt, 'original');
  assert.equal(calls, 1);
  assert.equal(data.size, 0);
});

test('an uncommitted request retries only on explicit action, after read, with identical bytes and identity', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  await submitHumanDecision(storage, request, async () => { throw new Error('offline'); });
  const exact = [...data.values()][0];
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt', request };
  const calls: string[] = [];
  const fetcher: typeof fetch = async (_url, options) => {
    const method = options?.method ?? 'GET'; calls.push(method);
    if (method === 'POST') { assert.equal(options?.body, exact); return new Response(JSON.stringify({ event, receipt: 'receipt' })); }
    return new Response(JSON.stringify(calls.includes('POST') ? { events: [event], head: 'e1', current: event } : { events: [], head: null, current: null }));
  };
  assert.equal((await reconcileHumanDecision(storage, request, fetcher)).state, 'retry_ready');
  assert.deepEqual(calls, ['GET']);
  const result = await retryHumanDecision(storage, request, fetcher);
  assert.deepEqual(calls, ['GET', 'GET', 'POST', 'GET']);
  assert.equal(result.state, 'recorded');
  assert.equal(data.size, 0);
});

test('a conflict retains the original request until explicit review of the newer head', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  await submitHumanDecision(storage, request, async () => { throw new Error('lost'); });
  const competing = { event_id: 'other', request_id: 'r-other', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'other-receipt' };
  const calls: string[] = [];
  const fetcher: typeof fetch = async (_url, options) => { calls.push(options?.method ?? 'GET'); return new Response(JSON.stringify({ events: [competing], head: 'other', current: competing })); };
  const conflict = await reconcileHumanDecision(storage, request, fetcher);
  assert.equal(conflict.state, 'conflict');
  assert.equal(conflict.read?.head, 'other');
  assert.equal(data.size, 1);
  const draft = { choice: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override: '', changeReason: '' };
  const prepared = await prepareHumanDecision(storage, request, fetcher, () => true, () => draft);
  assert.equal(prepared.state, 'recorded');
  assert.deepEqual(prepared.request, request);
  assert.deepEqual(readHumanDecisionDraft(storage, request), draft);
  assert.ok(![...data.values()].includes(JSON.stringify(request)));
  assert.deepEqual(calls, ['GET', 'GET']);
});

test('recovery keeps the verified old receipt separate from a newer current head', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  await submitHumanDecision(storage, request, async () => { throw new Error('response lost'); });
  const old = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'old-receipt', request };
  const newer = { event_id: 'e2', request_id: 'r2', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'new-receipt' };
  const result = await reconcileHumanDecision(storage, request, async () => new Response(JSON.stringify({ events: [old, newer], head: 'e2', current: newer })));
  assert.equal(result.state, 'recorded');
  assert.equal(result.event?.receipt, 'old-receipt');
  assert.equal(result.read?.current?.receipt, 'new-receipt');
  assert.equal(result.read?.head, 'e2');
});

test('mismatched readback remains unresolved and cannot be retried or prepared', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  await submitHumanDecision(storage, request, async () => { throw new Error('lost'); });
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt', request: { ...request, reason: 'different' } };
  const fetcher: typeof fetch = async (_url, options) => { assert.notEqual(options?.method, 'POST'); return new Response(JSON.stringify({ events: [event], head: 'e1', current: event })); };
  assert.equal((await retryHumanDecision(storage, request, fetcher)).state, 'mismatch');
  assert.equal((await prepareHumanDecision(storage, request, fetcher)).state, 'mismatch');
  assert.equal(data.size, 1);
});

test('a late response after navigation cannot clear the pending request', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  let current = true;
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt', request };
  const result = await submitHumanDecision(storage, request, async (_url, options) => {
    if (options?.method === 'POST') { current = false; return new Response(JSON.stringify({ event, receipt: 'receipt' })); }
    throw new Error('must not issue late read');
  }, () => current);
  assert.equal(result.state, 'pending');
  assert.equal(data.size, 1);
});

test('a verified event remains blocked if pending storage cannot be cleared', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: () => { throw new Error('storage unavailable'); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt', request };
  const result = await submitHumanDecision(storage, request, async (_url, options) => new Response(JSON.stringify(options?.method === 'POST' ? { event, receipt: 'receipt' } : { events: [event], head: 'e1', current: event })));
  assert.equal(result.state, 'recorded_pending');
  assert.equal(result.event?.receipt, 'receipt');
  assert.equal(data.size, 1);
});

test('an inconsistent read head cannot authorize a retry', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  await submitHumanDecision(storage, request, async () => { throw new Error('lost'); });
  const other = { event_id: 'e2', request_id: 'r2', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt' };
  let posts = 0;
  const result = await retryHumanDecision(storage, request, async (_url, options) => { if (options?.method === 'POST') posts++; return new Response(JSON.stringify({ events: [other], head: null, current: null })); });
  assert.equal(result.state, 'mismatch');
  assert.equal(posts, 0);
  assert.equal(data.size, 1);
});

test('a POST receipt that differs from independent readback remains unresolved', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  const saved = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'original', request };
  const readback = { ...saved, receipt: 'different' };
  const result = await submitHumanDecision(storage, request, async (_url, options) => new Response(JSON.stringify(options?.method === 'POST' ? { event: saved, receipt: 'original' } : { events: [readback], head: 'e1', current: readback })));
  assert.equal(result.state, 'mismatch');
  assert.equal(data.size, 1);
});

test('a stale read after leaving and returning cannot clear the pending request', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  await submitHumanDecision(storage, request, async () => { throw new Error('lost'); });
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt', request };
  let generation = 1;
  const result = await reconcileHumanDecision(storage, request, async () => { generation = 3; return new Response(JSON.stringify({ events: [event], head: 'e1', current: event })); }, () => generation === 1);
  assert.equal(result.state, 'pending');
  assert.equal(data.size, 1);
});

test('invalid oversize decision is rejected before storage and dispatch', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'x'.repeat(4097), operator: 'Ada', budget: 1, override_reason: null };
  let calls = 0;
  const result = await submitHumanDecision(storage, request, async () => { calls++; return new Response(); });
  assert.equal(result.state, 'invalid');
  assert.equal(calls, 0);
  assert.equal(data.size, 0);
});

test('a definitive rejected write survives reload with its original body for explicit correction', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'selected' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  const fetcher: typeof fetch = async (_url, options) => options?.method === 'POST' ? Response.json({ error: 'OVERRIDE_REQUIRED' }, { status: 400 }) : Response.json({ events: [], head: null, current: null });
  const result = await submitHumanDecision(storage, request, fetcher);
  assert.equal(result.state, 'rejected');
  const reloaded = await reconcileHumanDecision(storage, request, fetcher);
  assert.equal(reloaded.state, 'rejected');
  assert.equal(reloaded.error, 'OVERRIDE_REQUIRED');
  assert.deepEqual(reloaded.request, request);
});

test('preparing a conflict saves a scoped draft before clearing pending, and quota failure retains pending', async () => {
  const data = new Map<string, string>();
  let failDraft = true;
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { if (failDraft && k.includes('.draft.')) throw new Error('quota'); data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  let draft = { choice: 'deferred' as const, reason: 'why', operator: 'Ada', budget: 1, override: '', changeReason: '' };
  await submitHumanDecision(storage, request, async () => { throw new Error('lost'); });
  const other = { event_id: 'e2', request_id: 'r2', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt' };
  const fetcher: typeof fetch = async () => Response.json({ events: [other], head: 'e2', current: other });
  const failed = await prepareHumanDecision(storage, request, fetcher, () => true, () => draft);
  assert.equal(failed.state, 'draft_unavailable');
  assert.ok([...data.values()].includes(JSON.stringify(request)));
  draft = { ...draft, reason: 'edited after storage failure' };
  failDraft = false;
  const prepared = await prepareHumanDecision(storage, request, fetcher, () => true, () => decisionDraftForPreparation(draft, request));
  assert.equal(prepared.state, 'recorded');
  assert.deepEqual(readHumanDecisionDraft(storage, request), draft);
  assert.equal(readHumanDecisionDraft(storage, { ...request, revision: 2 }), null);
  assert.ok(![...data.values()].includes(JSON.stringify(request)));
});

test('after a definitive rejection the user may prepare a durable draft and submit a new corrected identity', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const original = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'selected' as const, reason: 'why', operator: 'Ada', budget: 1, override_reason: null };
  const draft = { choice: 'selected' as const, reason: 'why', operator: 'Ada', budget: 1, override: '', changeReason: '' };
  const rejectedFetch: typeof fetch = async (_url, options) => options?.method === 'POST' ? Response.json({ error: 'OVERRIDE_REQUIRED' }, { status: 400 }) : Response.json({ events: [], head: null, current: null });
  assert.equal((await submitHumanDecision(storage, original, rejectedFetch)).state, 'rejected');
  assert.equal((await prepareHumanDecision(storage, original, rejectedFetch, () => true, () => draft)).state, 'ready');
  assert.deepEqual(readHumanDecisionDraft(storage, original), draft);
  const corrected = { ...original, request_id: 'r2', override_reason: 'reviewed' };
  const event = { event_id: 'e2', request_id: 'r2', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', receipt: 'receipt', request: corrected };
  const acceptedFetch: typeof fetch = async (_url, options) => Response.json(options?.method === 'POST' ? { event, receipt: 'receipt' } : { events: [event], head: 'e2', current: event });
  assert.equal((await submitHumanDecision(storage, corrected, acceptedFetch)).state, 'recorded');
});

test('presend validation accepts ordinary Unicode and rejects the host-disallowed text', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: '数据🧬', expected_head: null, decision: 'deferred' as const, reason: '复核🧬', operator: '研究员', budget: 1, override_reason: null };
  const event = { event_id: 'e1', request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: '数据🧬', receipt: 'receipt', request };
  const fetcher: typeof fetch = async (_url, options) => Response.json(options?.method === 'POST' ? { event, receipt: 'receipt' } : { events: [event], head: 'e1', current: event });
  assert.equal((await submitHumanDecision(storage, request, fetcher)).state, 'recorded');
  for (const reason of ['\ud800', '\u0085reason', '\ufeffreason']) {
    assert.equal((await submitHumanDecision(storage, { ...request, request_id: 'r2', reason }, fetcher)).state, 'invalid');
  }
});

test('preparation preserves existing edited drafts and initializes only absent drafts from the pending request', () => {
  const request = { request_id: 'r1', hypothesis_id: 'H1', revision: 1, dataset_version: 'ds1', expected_head: null, decision: 'selected' as const, reason: 'original', operator: 'Ada', budget: 1, override_reason: null };
  const edited = { choice: 'deferred' as const, reason: 'edited after conflict', operator: 'Ada', budget: 2, override: '', changeReason: 'edited after quota failure' };
  assert.deepEqual(decisionDraftForPreparation(edited, request), edited);
  assert.equal(decisionDraftForPreparation(null, request).reason, 'original');
});
