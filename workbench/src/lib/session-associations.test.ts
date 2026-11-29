import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readSessionAssociationViews, readSessionAssociations, recordCanvasSession, referenceCanvasSession,
  hydrateSessionAssociationsFromHost,
  sameRepairIdentity, subscribeSessionAssociations, type SessionAssociation } from './session-associations.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { journalCanvasExecution, listCanvasExecutions } from './canvas-execution-store.ts';

const pendingExecution: CanvasExecution = {
  version: 1, projectId: 'canvas', nodeId: 'question', attemptId: 'attempt', startedAt: '2026-11-23T00:00:00Z',
  sessionId: 'native', requestId: 'rpc', delivery: 'unknown', observation: 'unobserved',
  associationIntent: { version: 1, projectName: 'Captured canvas', state: 'pending' },
};
const completeLink: Extract<SessionAssociation, { source: 'execution' }> = {
  projectId: 'canvas', projectName: 'Captured canvas', sessionId: 'native', source: 'execution',
  nodeId: 'question', attemptId: 'attempt', startedAt: pendingExecution.startedAt, requestId: 'rpc',
};

function associationStorage(t: TestContext, initialLinks: SessionAssociation[] = []) {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const blocked = new Set<string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (blocked.has(key)) throw new Error('写入失败');
      values.set(key, value);
      writes.push(key);
    },
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  referenceCanvasSession('canvas', 'Seed', 'seed');
  const linkKey = writes[0];
  values.set(linkKey, JSON.stringify({ version: 1, associations: initialLinks }));
  writes.length = 0;
  return { values, writes, blocked, linkKey };
}

test('an explicit session reference survives reload, deduplicates per canvas and preserves native identity', async () => {
  const values = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  } });
  try {
    referenceCanvasSession('canvas-a', 'First canvas', 'native-original');
    referenceCanvasSession('canvas-a', 'First canvas', 'native-original');
    referenceCanvasSession('canvas-b', 'Second canvas', 'native-original');
    const reloaded = await import(`./session-associations.ts?reload=${Date.now()}`);
    assert.deepEqual(reloaded.readSessionAssociations(), [
      { projectId: 'canvas-a', projectName: 'First canvas', sessionId: 'native-original', source: 'reference' },
      { projectId: 'canvas-b', projectName: 'Second canvas', sessionId: 'native-original', source: 'reference' },
    ]);
    assert.deepEqual(readSessionAssociations(), reloaded.readSessionAssociations());
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('unreadable associations fail closed and failed writes never publish a successful link', t => {
  let raw: string | null = null;
  let failWrite = false;
  let failRead = false;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => { if (failRead) throw new Error('read denied'); return raw; },
    setItem: (_key: string, value: string) => { if (failWrite) throw new Error('quota exceeded'); raw = value; },
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  for (const invalid of ['broken', 'null', '{}', '{"version":2,"associations":[]}',
    '{"version":1,"associations":[{"projectId":"p"}]}',
    JSON.stringify({ version: 1, projects: [], associations: [{ projectId: 'p', projectName: 'Canvas', sessionId: 's', lifecycle: ['active'], source: 'reference' }] })]) {
    raw = invalid;
    assert.throws(() => readSessionAssociations());
    assert.throws(() => referenceCanvasSession('p', 'Canvas', 's'));
    assert.equal(raw, invalid, 'unreadable data must never be overwritten with an empty index');
  }
  raw = null;
  const notifications: unknown[] = [];
  const unsubscribe = subscribeSessionAssociations(() => notifications.push(readSessionAssociations()));
  t.after(unsubscribe);
  assert.throws(() => referenceCanvasSession('', 'Canvas', 's'), /身份无效/);
  assert.throws(() => referenceCanvasSession('p', ' ', 's'), /身份无效/);
  failWrite = true;
  assert.throws(() => referenceCanvasSession('p', 'Canvas', 's'), /quota exceeded/);
  assert.deepEqual(notifications, []);
  assert.deepEqual(readSessionAssociations(), []);
  failWrite = false;
  referenceCanvasSession('p', 'Canvas', 's');
  assert.deepEqual(notifications, [[{ projectId: 'p', projectName: 'Canvas', sessionId: 's', source: 'reference' }]]);
  unsubscribe();
  referenceCanvasSession('p', 'Canvas', 'other');
  assert.equal(notifications.length, 1);
  failRead = true;
  assert.throws(() => readSessionAssociations(), /read denied/);
});

const reference: SessionAssociation = { projectId: 'canvas', projectName: '手动关联', sessionId: 'native', source: 'reference' };
const pendingIdentity = { version: 1, projectId: 'canvas', nodeId: 'question', attemptId: 'attempt', sessionId: 'native', requestId: 'rpc' } as const;

for (const [label, previous] of [
  ['没有链接', undefined], ['手动关联', reference], ['只有会话 ID', { ...completeLink, requestId: undefined }], ['已有精确链接', completeLink],
] as const) {
  test(`待确认回执遇到${label}时，侧栏和执行器使用相同的关联身份`, t => {
    const { writes, linkKey } = associationStorage(t, previous ? [previous] : []);
    journalCanvasExecution(pendingExecution);
    assert.deepEqual(readSessionAssociationViews(), [{ ...completeLink, associationState: 'pending', repairIdentity: pendingIdentity }]);
    const recorded = recordCanvasSession(pendingExecution);
    assert.equal(recorded.associationIntent?.state, 'recorded');
    assert.deepEqual(readSessionAssociationViews(), [{ ...completeLink, associationState: 'recorded' }]);
    assert.equal(writes.filter(key => key === linkKey).length, previous === completeLink ? 0 : 1);
    writes.length = 0;
    recordCanvasSession(recorded);
    assert.deepEqual(writes, []);
  });
}

for (const field of ['nodeId', 'attemptId', 'startedAt', 'requestId'] as const) {
  test(`已保存的 ${field} 冲突时，侧栏与修复操作均拒绝该关联`, t => {
    const { writes } = associationStorage(t, [{ ...completeLink, [field]: 'different' }]);
    journalCanvasExecution(pendingExecution);
    writes.length = 0;
    assert.throws(readSessionAssociationViews, /身份不匹配/);
    assert.throws(() => recordCanvasSession(pendingExecution), /身份不匹配/);
    assert.deepEqual(writes, []);
  });
}

test('补充请求 ID 后，原来的会话级修复身份失效', t => {
  associationStorage(t);
  const sessionOnly: CanvasExecution = { ...pendingExecution, requestId: undefined };
  journalCanvasExecution(sessionOnly);
  const identity = readSessionAssociationViews()[0].repairIdentity!;
  const sessionRecorded = recordCanvasSession(sessionOnly);
  journalCanvasExecution(pendingExecution);
  const recorded = recordCanvasSession(pendingExecution);
  assert.deepEqual(readSessionAssociations(), [completeLink]);
  assert.ok(sameRepairIdentity(sessionRecorded, identity));
  assert.equal(sameRepairIdentity(recorded, identity), false);
  assert.throws(() => recordCanvasSession(sessionOnly), /身份不匹配/);
  assert.throws(() => recordCanvasSession(sessionRecorded), /已经记录/);
});

test('链接写入后回执确认失败，重新加载只补写回执', async t => {
  const { writes, blocked, linkKey } = associationStorage(t);
  journalCanvasExecution(pendingExecution);
  const journalKey = writes[0];
  blocked.add(journalKey);
  assert.throws(() => recordCanvasSession(pendingExecution), /写入失败/);
  assert.deepEqual(readSessionAssociations(), [completeLink]);
  assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'pending');
  const reloaded = await import(`./session-associations.ts?acknowledgement=${Date.now()}`);
  assert.equal(reloaded.readSessionAssociationViews()[0].associationState, 'pending');
  blocked.delete(journalKey);
  blocked.add(linkKey);
  writes.length = 0;
  reloaded.recordCanvasSession(listCanvasExecutions()[0]);
  assert.deepEqual(writes, [journalKey]);
  assert.deepEqual(reloaded.readSessionAssociationViews(), [{ ...completeLink, associationState: 'recorded' }]);
});

test('已确认回执和历史回执都不能重建或覆盖已变更的链接', t => {
  const { values, writes, linkKey } = associationStorage(t);
  const recorded: CanvasExecution = { ...pendingExecution, associationIntent: { ...pendingExecution.associationIntent!, state: 'recorded' } };
  const historical: CanvasExecution = { ...pendingExecution, associationIntent: undefined };
  for (const previous of [undefined, reference, { ...completeLink, requestId: undefined }, { ...completeLink, attemptId: 'replacement' }]) {
    values.set(linkKey, JSON.stringify({ version: 1, associations: previous ? [previous] : [] }));
    const expected = readSessionAssociations().map(link => ({ ...link, associationState: 'recorded' }));
    for (const entry of [recorded, historical]) {
      journalCanvasExecution(entry);
      writes.length = 0;
      assert.deepEqual(readSessionAssociationViews(), expected);
      assert.throws(() => recordCanvasSession(entry), entry === recorded ? /已经记录/ : /没有可修复/);
      assert.deepEqual(writes, []);
    }
  }
});

test('session associations migrate to phytory.session-associations.v1, read legacy genieyumi key, and hydrate/sync via host API', async t => {
  const values = new Map<string, string>();
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const oldFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {} });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
  t.after(() => {
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    globalThis.fetch = oldFetch;
  });

  // Legacy genieyumi.session-associations.v1 key is retired and must not be read.
  values.set('genieyumi.session-associations.v1', JSON.stringify({
    version: 1,
    associations: [{ projectId: 'retired-p', projectName: 'Retired Canvas', sessionId: 'retired-s', source: 'reference' }],
  }));
  assert.deepEqual(readSessionAssociations(), []);

  values.set('phytory.session-associations.v1', JSON.stringify({
    version: 1,
    associations: [{ projectId: 'local-p', projectName: 'Local Canvas', sessionId: 'local-s', source: 'reference' }],
  }));
  assert.equal(readSessionAssociations()[0].projectId, 'local-p');

  await hydrateSessionAssociationsFromHost();
  assert.equal(readSessionAssociations().some(row => row.projectId === 'host-p'), true);
  assert.ok(values.has('phytory.session-associations.v1'));
  const backfillReq = requests.find(r => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/session-associations');
  assert.ok(backfillReq);
  assert.equal((backfillReq.body as { associations: SessionAssociation[] }).associations.some(r => r.projectId === 'local-p'), true);
  assert.equal((backfillReq.body as { associations: SessionAssociation[] }).associations.some(r => r.projectId === 'retired-p'), false);

  referenceCanvasSession('new-p', 'New Canvas', 'new-s');
  await new Promise(resolve => setTimeout(resolve, 0));
  const putReq = requests.filter(r => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/session-associations').at(-1);
  assert.ok(putReq);
  assert.equal((putReq.body as { associations: SessionAssociation[] }).associations.some(r => r.projectId === 'new-p'), true);
});
