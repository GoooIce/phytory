import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSharedCanvasesHandler } from '../../dsh/shared-canvases.mjs';

test('typing during a shared save retains both the next local edit and another browser edit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shared-canvas-ui-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const handler = createSharedCanvasesHandler({ file: join(root, 'store.json') });
  const path = 'http://local/api/workbench/canvases';
  const catalog = 'thoughtdag:projects', key = 'thoughtdag:project:one';
  const values = { [catalog]: { projects: [{ id: 'one', name: 'Shared test', updatedAt: 1 }], activeId: 'one' },
    [key]: { version: 1, untouched: { keep: ['exact'] }, state: { nodes: [
      { id: 'a', position: { x: 0, y: 0 }, data: { stepKind: 'note', question: 'A' } },
      { id: 'b', position: { x: 300, y: 0 }, data: { stepKind: 'note', question: 'B' } },
    ], edges: [] } } };
  assert.equal((await handler(new Request(path, { method: 'POST', body: JSON.stringify({ baseRevision: 0, values }) }))).status, 200);
  const globals = ['window', 'document', 'localStorage', 'fetch'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => { for (const [key, descriptor] of globals) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });
  const entries = new Map<string, string>();
  const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => entries.set(key, value) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, location: { hash: '', origin: 'http://local' }, history: { state: null } } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } });
  let release: (() => void) | undefined;
  let pause = true;
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async (_input: string, init?: RequestInit) => {
    if (init?.method === 'POST' && pause) { pause = false; await new Promise<void>(resolve => { release = resolve; }); }
    return handler(new Request(path, init));
  } });
  const { hydrateWorkbench, persistActiveCanvas, useWorkbench } = await import('../store.ts');
  await hydrateWorkbench();
  assert.equal(useWorkbench.getState().projectId, 'one');
  useWorkbench.getState().updateNodeData('a', { question: 'first local edit' });
  const saving = persistActiveCanvas();
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const other = structuredClone(values);
  other[key].state.nodes[1].data.question = 'other browser';
  assert.equal((await handler(new Request(path, { method: 'POST', body: JSON.stringify({ baseRevision: 1, values: other }) }))).status, 200);
  useWorkbench.getState().updateNodeData('a', { question: 'continued typing' });
  release(); await saving;
  const stored = await (await handler(new Request(path))).json();
  assert.deepEqual(stored.values[key].state.nodes.map((node: { data: { question: string } }) => node.data.question), ['continued typing', 'other browser']);
  assert.deepEqual(useWorkbench.getState().nodes.map(node => node.data.question), ['continued typing', 'other browser']);
  assert.equal(useWorkbench.getState().dirty, false);
  assert.equal(useWorkbench.getState().history.undoStack.length, 0, 'old whole-graph undo cannot revert another participant');
  assert.deepEqual(stored.values[key].untouched, { keep: ['exact'] });
  const [target] = useWorkbench.getState().createRequestBatch([{ question: 'Unsent connection target' }]);
  await persistActiveCanvas();
  const historyBeforeConnection = useWorkbench.getState().history.undoStack.length;
  assert.equal(useWorkbench.getState().connect({ source: 'a', target }), true);
  await persistActiveCanvas();
  assert.equal(useWorkbench.getState().history.undoStack.length, historyBeforeConnection + 1, 'own connection retains undo after codec normalization');
  useWorkbench.getState().undo();
  await persistActiveCanvas();
  assert.equal((await (await handler(new Request(path))).json()).values[key].state.edges.length, 0);
  assert.deepEqual(useWorkbench.getState().nodes.slice(0, 2).map(node => node.data.question), ['continued typing', 'other browser']);
});
