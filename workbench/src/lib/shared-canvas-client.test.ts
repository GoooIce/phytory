import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSharedCanvasError, SharedCanvasClient, type SharedCanvasSnapshot } from './shared-canvas-client.ts';
import { decodeGraph, type WorkbenchGraph } from './model.ts';
import { encodeSharedProjectMutation } from './graph-storage.ts';

const catalog = 'thoughtdag:projects';
const key = 'thoughtdag:project:one';
const initial = (): SharedCanvasSnapshot => ({ enabled: true, revision: 1, values: {
  [catalog]: { projects: [{ id: 'one', name: 'Study', updatedAt: 1 }], activeId: 'one' },
  [key]: { version: 1, state: { nodes: [{ id: 'a', data: { stepKind: 'note', question: 'A', response: 'retained' } }, { id: 'b', data: { stepKind: 'note', question: 'B' } }], edges: [] } },
} });
function service(seed = initial()) {
  let stored = seed;
  let loseAcknowledgement = false;
  const fetcher = async (_path: string, init?: RequestInit) => {
    if (!init?.method) return Response.json(structuredClone(stored));
    const input = JSON.parse(String(init.body));
    if (input.baseRevision !== stored.revision) return Response.json({ snapshot: stored }, { status: 409 });
    stored = { enabled: true, revision: stored.revision + 1, values: input.values };
    if (loseAcknowledgement) { loseAcknowledgement = false; throw new Error('response lost after commit'); }
    return Response.json(structuredClone(stored));
  };
  return { fetcher, read: () => stored, loseNext: () => { loseAcknowledgement = true; } };
}
function question(values: Map<string, unknown>, id: string, value: string) {
  const graph = values.get(key) as { state: { nodes: Array<{ id: string; data: { question: string } }> } };
  graph.state.nodes.find(node => node.id === id)!.data.question = value;
}

test('two browsers editing different nodes keep both edits and exact unrelated content', async () => {
  const server = service(); const a = new SharedCanvasClient(server.fetcher); const b = new SharedCanvasClient(server.fetcher);
  await Promise.all([a.initialize(), b.initialize()]);
  await a.mutate(values => question(values, 'a', 'A by first browser'));
  await b.mutate(values => question(values, 'b', 'B by second browser'));
  const graph = server.read().values[key] as ReturnType<typeof initial>['values'][string] & { state: { nodes: Array<{ data: { question: string; response?: string } }> } };
  assert.deepEqual(graph.state.nodes.map(node => node.data.question), ['A by first browser', 'B by second browser']);
  assert.equal(graph.state.nodes[0].data.response, 'retained');
  assert.equal((b.current!.values[catalog] as { activeId: string }).activeId, 'one');
});

test('same-field conflict keeps the first write and the second browser baseline', async () => {
  const server = service(); const a = new SharedCanvasClient(server.fetcher); const b = new SharedCanvasClient(server.fetcher);
  await Promise.all([a.initialize(), b.initialize()]);
  await a.mutate(values => question(values, 'a', 'first'));
  await assert.rejects(b.mutate(values => question(values, 'a', 'second')), /未保存改动仍保留/);
  assert.equal(b.current!.revision, 1);
  assert.equal(server.read().revision, 2);
});

test('lost acknowledgement is confirmed by reading the exact committed snapshot', async () => {
  const server = service(); const client = new SharedCanvasClient(server.fetcher);
  await client.initialize(); server.loseNext();
  await client.mutate(values => question(values, 'a', 'saved once'));
  assert.equal(client.current!.revision, 2); assert.equal(server.read().revision, 2);
});

test('poll response cannot replace a draft that started while the read was pending', async () => {
  const server = service(); let release: (() => void) | undefined; let delay = false;
  const client = new SharedCanvasClient(async (path, init) => {
    const response = await server.fetcher(path, init);
    if (delay) await new Promise<void>(resolve => { release = resolve; });
    return response;
  });
  await client.initialize(); const other = new SharedCanvasClient(server.fetcher); await other.initialize();
  await other.mutate(values => question(values, 'b', 'remote'));
  let clean = true; delay = true; const pending = client.refresh(() => clean);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  clean = false; release();
  assert.equal(await pending, false); assert.equal(client.current!.revision, 1);
});

test('network failure does not silently select a separate local store', async () => {
  const client = new SharedCanvasClient(async () => { throw new Error('offline'); });
  await assert.rejects(client.initialize(), /offline/); assert.equal(client.enabled, undefined);
  assert.equal(await new SharedCanvasClient(async () => new Response(null, { status: 404 })).initialize(), false);
});

test('every conflict retry retains the original field intent', async () => {
  const base = { enabled: true, revision: 1, values: { [key]: { x: 0, z: 0 } } };
  let writes = 0;
  const client = new SharedCanvasClient(async (_path, init) => {
    if (!init?.method) return Response.json(base);
    writes++;
    return Response.json({ snapshot: { enabled: true, revision: writes + 1,
      values: { [key]: { x: writes === 1 ? 1 : 2, z: 0 } } } }, { status: 409 });
  });
  await assert.rejects(client.mutate(values => values.set(key, { x: 1, z: 1 })), /同一处/);
  assert.equal(writes, 2);
});

test('a late poll cannot regress a newly acknowledged revision', async () => {
  const server = service(); let release: (() => void) | undefined; let delay = false;
  const client = new SharedCanvasClient(async (path, init) => {
    const response = await server.fetcher(path, init);
    if (delay && !init?.method) await new Promise<void>(resolve => { release = resolve; });
    return response;
  });
  await client.initialize(); delay = true;
  const poll = client.refresh();
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await client.mutate(values => question(values, 'a', 'new revision'));
  release(); assert.equal(await poll, false); assert.equal(client.current!.revision, 2);
});

test('a second dirty save keeps remote fields adopted by the previous acknowledgement', () => {
  const raw = initial().values[key];
  const base = decodeGraph(raw)!;
  assert.equal(base.nodes.length, 2);
  const submitted = structuredClone(raw) as { state: { nodes: Array<{ data: { question: string } }> } };
  submitted.state.nodes[0].data.question = 'first local save';
  const current = structuredClone(raw) as { state: { nodes: Array<{ data: { question: string } }> } };
  current.state.nodes[0].data.question = 'first local save';
  current.state.nodes[1].data.question = 'remote change';
  const dirty: WorkbenchGraph = { source: 'project', projectId: 'one', nodes: structuredClone(base.nodes), edges: base.edges };
  dirty.nodes[0].data.question = 'continued typing';
  const merged = encodeSharedProjectMutation(dirty, decodeGraph(submitted)!, current);
  const decoded = decodeGraph(merged)!;
  assert.deepEqual(decoded.nodes.map(node => node.data.question), ['continued typing', 'remote change']);
});

test('an unrecognized persisted row is never dropped by a shared edit', () => {
  const raw = structuredClone(initial().values[key]) as { state: { nodes: unknown[] } };
  raw.state.nodes.push({ id: 123, scientificPayload: { value: 42 } });
  const before = structuredClone(raw);
  const decoded = decodeGraph(raw)!;
  assert.equal(decoded.nodes.length, 2);
  assert.throws(() => encodeSharedProjectMutation({ source: 'project', projectId: 'one', nodes: decoded.nodes, edges: decoded.edges }, decoded, raw), /拒绝覆盖/);
  assert.deepEqual(raw, before);
});

test('legacy serialized envelopes remain editable across concurrent clients', async () => {
  const state = initial(); state.values[key] = JSON.stringify(state.values[key]);
  const server = service(state); const a = new SharedCanvasClient(server.fetcher); const b = new SharedCanvasClient(server.fetcher);
  await Promise.all([a.initialize(), b.initialize()]);
  const edit = (id: string, value: string) => (values: Map<string, unknown>) => {
    const raw = values.get(key), baseline = decodeGraph(raw)!;
    const graph: WorkbenchGraph = { source: 'project', projectId: 'one', nodes: structuredClone(baseline.nodes), edges: baseline.edges };
    graph.nodes.find(node => node.id === id)!.data.question = value;
    values.set(key, encodeSharedProjectMutation(graph, baseline, raw));
  };
  await a.mutate(edit('a', 'first'));
  await b.mutate(edit('b', 'second'));
  assert.deepEqual(decodeGraph(server.read().values[key])!.nodes.map(node => node.data.question), ['first', 'second']);
});

test('an unchanged shared revision needs no full canvas download', async () => {
  let calls = 0;
  const client = new SharedCanvasClient(async (_path, init) => {
    if (++calls === 1) return Response.json(initial());
    assert.equal(new Headers(init?.headers).get('if-none-match'), '"canvas-r1"');
    return new Response(null, { status: 304 });
  });
  await client.initialize();
  assert.equal(await client.refresh(), false);
  assert.equal(client.current!.revision, 1);
});

test('formatSharedCanvasError localizes shared-canvas and store errors cleanly in en while preserving zh', () => {
  const syncRaw = '共享画布连接中断；当前内容保留，恢复后继续同步';
  assert.equal(formatSharedCanvasError(syncRaw, 'zh', 'sync'), syncRaw);
  const syncEn = formatSharedCanvasError(syncRaw, 'en', 'sync');
  assert.match(syncEn, /Shared canvas connection interrupted/);
  assert.doesNotMatch(syncEn, /[\u4e00-\u9fff]/);

  const prefixedError = 'Error: 共享画布服务不可用，未切换到本地副本';
  const serviceEn = formatSharedCanvasError(prefixedError, 'en', 'sync');
  assert.match(serviceEn, /Shared canvas service is unavailable/);
  assert.doesNotMatch(serviceEn, /[\u4e00-\u9fff]/);

  const compoundRename = '重命名画布失败：画布名不能为空';
  const renameEn = formatSharedCanvasError(compoundRename, 'en', 'save');
  assert.equal(renameEn, 'Failed to rename canvas: Canvas title cannot be empty');

  const unknownZh = '未知后端中文错误';
  const fallbackSyncEn = formatSharedCanvasError(unknownZh, 'en', 'sync');
  assert.match(fallbackSyncEn, /Shared canvas sync interrupted/);
  assert.doesNotMatch(fallbackSyncEn, /[\u4e00-\u9fff]/);

  assert.equal(formatSharedCanvasError('Disk full', 'en', 'save'), 'Disk full');
});
