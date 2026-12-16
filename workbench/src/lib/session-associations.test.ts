import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SESSION_ASSOCIATIONS_STORAGE_KEY,
  createSessionAssociationsStore,
  sameRepairIdentity,
  type SessionAssociation,
} from './session-associations.ts';
import {
  CANVAS_EXECUTION_JOURNAL_KEY,
  journalCanvasExecution,
  listCanvasExecutions,
  type CanvasExecution,
} from './canvas-execution-state.ts';
import type { StorageLike } from './host-environment-port.ts';

const pendingExecution: CanvasExecution = {
  version: 1, projectId: 'canvas', nodeId: 'question', attemptId: 'attempt', startedAt: '2026-11-23T00:00:00Z',
  sessionId: 'native', requestId: 'rpc', delivery: 'unknown', observation: 'unobserved',
  associationIntent: { version: 1, projectName: 'Captured canvas', state: 'pending' },
};
const completeLink: Extract<SessionAssociation, { source: 'execution' }> = {
  projectId: 'canvas', projectName: 'Captured canvas', sessionId: 'native', source: 'execution',
  nodeId: 'question', attemptId: 'attempt', startedAt: pendingExecution.startedAt, requestId: 'rpc',
};

function createTestAssociationHarness(initialLinks: SessionAssociation[] = []) {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const blocked = new Set<string>();
  const storage: StorageLike = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (blocked.has(key)) throw new Error('写入失败');
      values.set(key, value);
      writes.push(key);
    },
    removeItem: (key: string) => { values.delete(key); },
  };
  const linkKey = SESSION_ASSOCIATIONS_STORAGE_KEY;
  const journalKey = CANVAS_EXECUTION_JOURNAL_KEY;
  values.set(linkKey, JSON.stringify({ version: 1, associations: initialLinks }));
  const store = createSessionAssociationsStore({ storage, canSyncHostState: () => false });
  return { values, writes, blocked, storage, linkKey, journalKey, store };
}

test('an explicit session reference survives reload, deduplicates per canvas and preserves native identity', () => {
  const values = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const firstInstance = createSessionAssociationsStore({ storage, canSyncHostState: () => false });
  firstInstance.referenceCanvasSession('canvas-a', 'First canvas', 'native-original');
  firstInstance.referenceCanvasSession('canvas-a', 'First canvas', 'native-original');
  firstInstance.referenceCanvasSession('canvas-b', 'Second canvas', 'native-original');

  const reloadedInstance = createSessionAssociationsStore({ storage, canSyncHostState: () => false });
  assert.deepEqual(reloadedInstance.readSessionAssociations(), [
    { projectId: 'canvas-a', projectName: 'First canvas', sessionId: 'native-original', source: 'reference' },
    { projectId: 'canvas-b', projectName: 'Second canvas', sessionId: 'native-original', source: 'reference' },
  ]);
  assert.deepEqual(firstInstance.readSessionAssociations(), reloadedInstance.readSessionAssociations());
});

test('unreadable associations fail closed and failed writes never publish a successful link', t => {
  let raw: string | null = null;
  let failWrite = false;
  let failRead = false;
  const storage: StorageLike = {
    getItem: () => { if (failRead) throw new Error('read denied'); return raw; },
    setItem: (_key: string, value: string) => { if (failWrite) throw new Error('quota exceeded'); raw = value; },
    removeItem: () => { raw = null; },
  };
  const store = createSessionAssociationsStore({ storage, canSyncHostState: () => false });

  for (const invalid of ['broken', 'null', '{}', '{"version":2,"associations":[]}',
    '{"version":1,"associations":[{"projectId":"p"}]}',
    JSON.stringify({ version: 1, projects: [], associations: [{ projectId: 'p', projectName: 'Canvas', sessionId: 's', lifecycle: ['active'], source: 'reference' }] })]) {
    raw = invalid;
    assert.throws(() => store.readSessionAssociations());
    assert.throws(() => store.referenceCanvasSession('p', 'Canvas', 's'));
    assert.equal(raw, invalid, 'unreadable data must never be overwritten with an empty index');
  }
  raw = null;
  const notifications: unknown[] = [];
  const unsubscribe = store.subscribe(() => notifications.push(store.readSessionAssociations()));
  t.after(unsubscribe);
  assert.throws(() => store.referenceCanvasSession('', 'Canvas', 's'), /身份无效/);
  assert.throws(() => store.referenceCanvasSession('p', ' ', 's'), /身份无效/);
  failWrite = true;
  assert.throws(() => store.referenceCanvasSession('p', 'Canvas', 's'), /quota exceeded/);
  assert.deepEqual(notifications, []);
  assert.deepEqual(store.readSessionAssociations(), []);
  failWrite = false;
  store.referenceCanvasSession('p', 'Canvas', 's');
  assert.deepEqual(notifications, [[{ projectId: 'p', projectName: 'Canvas', sessionId: 's', source: 'reference' }]]);
  unsubscribe();
  store.referenceCanvasSession('p', 'Canvas', 'other');
  assert.equal(notifications.length, 1);
  failRead = true;
  assert.throws(() => store.readSessionAssociations(), /read denied/);
});

const reference: SessionAssociation = { projectId: 'canvas', projectName: '手动关联', sessionId: 'native', source: 'reference' };
const pendingIdentity = { version: 1, projectId: 'canvas', nodeId: 'question', attemptId: 'attempt', sessionId: 'native', requestId: 'rpc' } as const;

for (const [label, previous] of [
  ['没有链接', undefined], ['手动关联', reference], ['只有会话 ID', { ...completeLink, requestId: undefined }], ['已有精确链接', completeLink],
] as const) {
  test(`待确认回执遇到${label}时，侧栏和执行器使用相同的关联身份`, () => {
    const { writes, storage, linkKey, store } = createTestAssociationHarness(previous ? [previous] : []);
    journalCanvasExecution(pendingExecution, storage);
    assert.deepEqual(store.readSessionAssociationViews(), [{ ...completeLink, associationState: 'pending', repairIdentity: pendingIdentity }]);
    const recorded = store.recordCanvasSession(pendingExecution);
    assert.equal(recorded.associationIntent?.state, 'recorded');
    assert.deepEqual(store.readSessionAssociationViews(), [{ ...completeLink, associationState: 'recorded' }]);
    assert.equal(writes.filter(key => key === linkKey).length, previous === completeLink ? 0 : 1);
    writes.length = 0;
    store.recordCanvasSession(recorded);
    assert.deepEqual(writes, []);
  });
}

for (const field of ['nodeId', 'attemptId', 'startedAt', 'requestId'] as const) {
  test(`已保存的 ${field} 冲突时，侧栏与修复操作均拒绝该关联`, () => {
    const { writes, storage, store } = createTestAssociationHarness([{ ...completeLink, [field]: 'different' }]);
    journalCanvasExecution(pendingExecution, storage);
    writes.length = 0;
    assert.throws(() => store.readSessionAssociationViews(), /身份不匹配/);
    assert.throws(() => store.recordCanvasSession(pendingExecution), /身份不匹配/);
    assert.deepEqual(writes, []);
  });
}

test('补充请求 ID 后，原来的会话级修复身份失效', () => {
  const { storage, store } = createTestAssociationHarness();
  const sessionOnly: CanvasExecution = { ...pendingExecution, requestId: undefined };
  journalCanvasExecution(sessionOnly, storage);
  const identity = store.readSessionAssociationViews()[0].repairIdentity!;
  const sessionRecorded = store.recordCanvasSession(sessionOnly);
  journalCanvasExecution(pendingExecution, storage);
  const recorded = store.recordCanvasSession(pendingExecution);
  assert.deepEqual(store.readSessionAssociations(), [completeLink]);
  assert.ok(sameRepairIdentity(sessionRecorded, identity));
  assert.equal(sameRepairIdentity(recorded, identity), false);
  assert.throws(() => store.recordCanvasSession(sessionOnly), /身份不匹配/);
  assert.throws(() => store.recordCanvasSession(sessionRecorded), /已经记录/);
});

test('链接写入后回执确认失败，重新加载只补写回执', () => {
  const { writes, blocked, storage, linkKey, journalKey, store } = createTestAssociationHarness();
  journalCanvasExecution(pendingExecution, storage);
  blocked.add(journalKey);
  assert.throws(() => store.recordCanvasSession(pendingExecution), /写入失败/);
  assert.deepEqual(store.readSessionAssociations(), [completeLink]);
  assert.equal(listCanvasExecutions(storage)[0].associationIntent?.state, 'pending');

  const reloaded = createSessionAssociationsStore({ storage, canSyncHostState: () => false });
  assert.equal(reloaded.readSessionAssociationViews()[0].associationState, 'pending');
  blocked.delete(journalKey);
  blocked.add(linkKey);
  writes.length = 0;
  reloaded.recordCanvasSession(listCanvasExecutions(storage)[0]);
  assert.deepEqual(writes, [journalKey]);
  assert.deepEqual(reloaded.readSessionAssociationViews(), [{ ...completeLink, associationState: 'recorded' }]);
});

test('已确认回执和历史回执都不能重建或覆盖已变更的链接', () => {
  const { values, writes, storage, linkKey, store } = createTestAssociationHarness();
  const recorded: CanvasExecution = { ...pendingExecution, associationIntent: { ...pendingExecution.associationIntent!, state: 'recorded' } };
  const historical: CanvasExecution = { ...pendingExecution, associationIntent: undefined };
  for (const previous of [undefined, reference, { ...completeLink, requestId: undefined }, { ...completeLink, attemptId: 'replacement' }]) {
    values.set(linkKey, JSON.stringify({ version: 1, associations: previous ? [previous] : [] }));
    const expected = store.readSessionAssociations().map(link => ({ ...link, associationState: 'recorded' }));
    for (const entry of [recorded, historical]) {
      journalCanvasExecution(entry, storage);
      writes.length = 0;
      assert.deepEqual(store.readSessionAssociationViews(), expected);
      assert.throws(() => store.recordCanvasSession(entry), entry === recorded ? /已经记录/ : /没有可修复/);
      assert.deepEqual(writes, []);
    }
  }
});

test('session associations migrate to phytory.session-associations.v1, ignore retired genieyumi key, and hydrate/sync via injected host API', async () => {
  const values = new Map<string, string>();
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const storage: StorageLike = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    requests.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (url === '/thoughtdag/api/workbench/state/session-associations' && method === 'GET') {
      return Response.json({
        schemaVersion: 1,
        associations: [{ projectId: 'host-p', projectName: 'Host Canvas', sessionId: 'host-s', source: 'reference' }],
      });
    }
    if (url === '/thoughtdag/api/workbench/state/session-associations' && method === 'PUT') {
      return Response.json({ ok: true });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const store = createSessionAssociationsStore({
    storage,
    fetch: fakeFetch,
    canSyncHostState: () => true,
  });

  // Legacy genieyumi.session-associations.v1 key is retired and must not be read.
  values.set('genieyumi.session-associations.v1', JSON.stringify({
    version: 1,
    associations: [{ projectId: 'retired-p', projectName: 'Retired Canvas', sessionId: 'retired-s', source: 'reference' }],
  }));
  assert.deepEqual(store.readSessionAssociations(), []);

  values.set('phytory.session-associations.v1', JSON.stringify({
    version: 1,
    associations: [{ projectId: 'local-p', projectName: 'Local Canvas', sessionId: 'local-s', source: 'reference' }],
  }));
  assert.equal(store.readSessionAssociations()[0].projectId, 'local-p');

  await store.hydrateFromHost();
  assert.equal(store.readSessionAssociations().some(row => row.projectId === 'host-p'), true);
  assert.ok(values.has('phytory.session-associations.v1'));
  const backfillReq = requests.find(r => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/session-associations');
  assert.ok(backfillReq);
  assert.equal((backfillReq.body as { associations: SessionAssociation[] }).associations.some(r => r.projectId === 'local-p'), true);
  assert.equal((backfillReq.body as { associations: SessionAssociation[] }).associations.some(r => r.projectId === 'retired-p'), false);

  store.referenceCanvasSession('new-p', 'New Canvas', 'new-s');
  await new Promise(resolve => setTimeout(resolve, 0));
  const putReq = requests.filter(r => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/session-associations').at(-1);
  assert.ok(putReq);
  assert.equal((putReq.body as { associations: SessionAssociation[] }).associations.some(r => r.projectId === 'new-p'), true);
});
