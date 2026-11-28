import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { decodeGraph } from './model.ts';
import { emptyHistory } from './history.ts';
import { useWorkbench } from '../store.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { addBranchReference, saveBranchQuestionText } from './canvas-branch-references.ts';
import { requestBranchSend } from './canvas-branch-send.ts';

// Browser persistence and the native host are the only replaced boundaries;
// the real graph codec, draft, reference and sending coordinators run above them.
const database = new Map<IDBValidKey, unknown>();
const local = new Map<string, string>();
let queue: Promise<void> = Promise.resolve();
const globals = ['indexedDB', 'localStorage', 'window'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
  open: () => {
    const request = { result: {
      createObjectStore: () => {},
      transaction: () => {
        const writes = new Map<IDBValidKey, unknown>();
        const deleted = new Set<IDBValidKey>();
        let active = false;
        const requests: Array<() => void> = [];
        const tx = {
          oncomplete: undefined as (() => void) | undefined,
          onabort: undefined as (() => void) | undefined,
          objectStore: () => ({
            transaction: tx,
            get: (key: IDBValidKey) => {
              const read = { result: undefined as unknown, onsuccess: undefined as (() => void) | undefined };
              const run = () => { read.result = structuredClone(database.get(key)); read.onsuccess?.(); };
              if (active) queueMicrotask(run); else requests.push(run);
              return read;
            },
            put: (value: unknown, key: IDBValidKey) => { writes.set(key, structuredClone(value)); },
            delete: (key: IDBValidKey) => { deleted.add(key); },
          }),
        };
        queue = queue.then(() => new Promise<void>(done => {
          active = true;
          for (const run of requests) queueMicrotask(run);
          setImmediate(() => {
            for (const [key, value] of writes) database.set(key, value);
            for (const key of deleted) database.delete(key);
            tx.oncomplete?.(); active = false; done();
          });
        }));
        return tx;
      },
    }, onsuccess: undefined as (() => void) | undefined, onupgradeneeded: undefined as (() => void) | undefined };
    queueMicrotask(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
    return request;
  },
} });
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => local.get(key) ?? null,
  setItem: (key: string, value: string) => { local.set(key, value); },
  removeItem: (key: string) => { local.delete(key); },
} });

test('逐条引用甲乙丙并去重，手动发送一次携带三份完整问答', async t => {
  const oldFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = oldFetch;
    for (const [key, original] of globals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const projectId = await createWorkbenchProject('三条分支汇总');
  const graph = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '主分支问题', response: '主分支回答' } },
    { id: 'a', data: { question: '甲的问题', response: '甲的完整回答：样本来源' } },
    { id: 'b', data: { question: '乙的问题', response: '乙的完整回答：配对口径' } },
    { id: 'c', data: { question: '丙的问题', response: '丙的完整回答：复算范围' } },
  ], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '三条分支汇总', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '三条分支汇总', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false, history: emptyHistory() });
  const draft = prepareCanvasDraft({ projectId, requestId: 'three-reference-draft', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' }, branchQuestionText: '请汇总这三条线索' });
  saveCanvasQuestionDraft(draft);
  saveBranchQuestionText('three-reference-draft', '请汇总这三条线索');
  let creates = 0;
  const sent: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'three-reference-session'; },
    observe: async () => ({ release() {}, submit: async (text: string, before: (id: string) => Promise<void>) => {
      await before('three-reference-rpc'); sent.push(text); return { accepted: true };
    } }),
  } } } });
  globalThis.fetch = async () => new Response([{ type: 'session', id: 'three-reference-session' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'three-reference-message', source: { kind: 'user', rpcId: 'three-reference-rpc' }, content: [{ type: 'text', text: sent[0] ?? '' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));

  for (const [index, sourceId] of ['a', 'b', 'c'].entries()) {
    addBranchReference('three-reference-draft', sourceId);
    const state = useWorkbench.getState();
    const current = state.nodes.find(node => node.id === 'three-reference-draft')!.data.questionDraft!;
    assert.deepEqual(current.sourceNodeIds, ['parent', ...['a', 'b', 'c'].slice(0, index + 1)]);
    assert.equal(state.edges.filter(edge => edge.target === 'three-reference-draft' && edge.source === sourceId).length, 1);
    assert.equal(creates, 0);
    assert.equal(sent.length, 0);
  }
  for (const sourceId of ['a', 'b', 'c']) addBranchReference('three-reference-draft', sourceId);
  const state = useWorkbench.getState();
  assert.deepEqual(state.nodes.find(node => node.id === 'three-reference-draft')!.data.questionDraft!.sourceNodeIds, ['parent', 'a', 'b', 'c']);
  for (const sourceId of ['a', 'b', 'c']) assert.equal(state.edges.filter(edge => edge.target === 'three-reference-draft' && edge.source === sourceId).length, 1);
  assert.equal(creates, 0);
  assert.equal(sent.length, 0);

  assert.equal(await requestBranchSend('three-reference-draft'), 'sent');
  assert.equal(creates, 1);
  assert.equal(sent.length, 1);
  for (const text of ['请汇总这三条线索', '主分支回答', '甲的问题', '甲的完整回答：样本来源',
    '乙的问题', '乙的完整回答：配对口径', '丙的问题', '丙的完整回答：复算范围']) {
    assert.equal(sent[0].split(text).length - 1, 1, `宿主请求中应恰有一份：${text}`);
  }
  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(node => node.id === 'three-reference-draft')?.data.canvasExecution?.observation !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(useWorkbench.getState().nodes.find(node => node.id === 'three-reference-draft')?.data.canvasExecution?.observation, 'completed');
  assert.equal(sent.length, 1);
});
