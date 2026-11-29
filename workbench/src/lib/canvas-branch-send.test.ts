import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { PROJECTS_KEY, decodeGraph } from './model.ts';
import { updateCanvasProject, useWorkbench } from '../store.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { journalCanvasExecution, listCanvasExecutions } from './canvas-execution-store.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';

// IndexedDB/localStorage are the persistence system boundary. Real storage,
// graph codecs, store actions and the execution coordinator run above it.
const database = new Map<IDBValidKey, unknown>();
const local = new Map<string, string>();
let deniedRead = false;
let deniedWrite = false;
let deniedConsultationProjection = false;
let deniedCatalogWrite = false;
let deniedAssociationWrite = false;
let deniedAssociationRead = false;
let deniedDelete = false;
let deniedAssociationRequest = false;
let deniedRecordedReceipt = false;
let deniedExecutionReceipt = false;
let ambiguousExecutionReceipt = false;
let deniedExecutionRead = false;
let associationWriteReceipt: ((receipts: CanvasExecution[]) => void) | undefined;
let afterCatalogRead: (() => void) | undefined;
let beforeDatabaseCommit: ((writes: ReadonlyMap<IDBValidKey, unknown>) => Promise<void> | undefined) | undefined;
let databaseQueue: Promise<void> = Promise.resolve();
const originalGlobals = ['indexedDB', 'localStorage', 'window'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
  open: () => {
    const request = { result: {
      createObjectStore: () => {},
      transaction: () => {
        const writes = new Map<IDBValidKey, unknown>();
        const deleted = new Set<IDBValidKey>();
        let aborted = false;
        let active = false;
        const requests: Array<() => void> = [];
        const tx = {
          error: new Error('IndexedDB unavailable'),
          oncomplete: undefined as (() => void) | undefined,
          onabort: undefined as (() => void) | undefined,
          onerror: undefined as (() => void) | undefined,
          abort: () => { aborted = true; },
          objectStore: () => ({
            transaction: tx,
            get: (key: IDBValidKey) => {
              const read = { result: undefined as unknown, error: new Error('IndexedDB read denied'),
                onsuccess: undefined as (() => void) | undefined, onerror: undefined as (() => void) | undefined };
              const run = () => {
                if (deniedRead) { aborted = true; read.onerror?.(); }
                else {
                  read.result = structuredClone(database.get(key)); read.onsuccess?.();
                  if (key === PROJECTS_KEY) afterCatalogRead?.();
                }
              };
              if (active) queueMicrotask(run); else requests.push(run);
              return read;
            },
            put: (value: unknown, key: IDBValidKey) => {
              if (deniedWrite || deniedCatalogWrite && key === PROJECTS_KEY
                || deniedConsultationProjection && JSON.stringify(value).includes('"researchConsultation":')) { aborted = true; return; }
              writes.set(key, structuredClone(value));
            },
            delete: (key: IDBValidKey) => { if (deniedWrite || deniedDelete) aborted = true; else deleted.add(key); },
          }),
        };
        // All transactions share the real object-store scheduling boundary.
        // Gates delay I/O completion, never internal application collaborators.
        databaseQueue = databaseQueue.then(() => new Promise<void>(done => {
          active = true;
          for (const request of requests) queueMicrotask(request);
          setImmediate(async () => {
            await beforeDatabaseCommit?.(writes);
            if (aborted) tx.onabort?.();
            else {
              for (const [key, value] of writes) database.set(key, value);
              for (const key of deleted) database.delete(key);
              tx.oncomplete?.();
            }
            active = false;
            done();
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
  getItem: (key: string) => {
    if (deniedExecutionRead && key.includes('canvas-executions')) throw new Error('execution receipt read denied');
    if (deniedAssociationRead && key.includes('session-associations')) throw new Error('association read denied');
    return local.get(key) ?? null;
  },
  setItem: (key: string, value: string) => {
    if (deniedExecutionReceipt && key.includes('canvas-executions')) throw new Error('execution receipt write denied');
    if (ambiguousExecutionReceipt && key.includes('canvas-executions')) { local.set(key, value); throw new Error('receipt acknowledgement lost'); }
    if (deniedRecordedReceipt && key.includes('canvas-executions')
      && JSON.parse(value).some((entry: CanvasExecution) => entry.associationIntent?.state === 'recorded')) {
      throw new Error('receipt acknowledgement denied');
    }
    if (key.includes('session-associations')) {
      associationWriteReceipt?.(listCanvasExecutions());
      if (deniedAssociationRequest && JSON.parse(value).associations.some((row: { requestId?: string }) => row.requestId)) {
        throw new Error('request association write denied');
      }
    }
    if (deniedAssociationWrite && key.includes('session-associations')) throw new Error('association write denied');
    local.set(key, value);
  },
} });
beforeEach(() => {
  database.clear(); local.clear();
  deniedRead = deniedWrite = deniedAssociationWrite = deniedAssociationRead = false;
  deniedConsultationProjection = false;
  deniedCatalogWrite = false;
  deniedDelete = false;
  deniedAssociationRequest = false;
  deniedRecordedReceipt = false;
  deniedExecutionReceipt = false;
  ambiguousExecutionReceipt = false;
  deniedExecutionRead = false;
  associationWriteReceipt = undefined;
  afterCatalogRead = undefined;
  beforeDatabaseCommit = undefined;
});
after(() => {
  for (const [key, old] of originalGlobals) {
    if (old) Object.defineProperty(globalThis, key, old);
    else Reflect.deleteProperty(globalThis, key);
  }
});

import { cancelBranchSend, requestBranchSend, restoreBranchSendQueue, startBranchSendQueue, useBranchSendState } from './canvas-branch-send.ts';
import { dispatchCanvasRequest, executionKey } from './canvas-execution.ts';
import { addBranchReference, saveBranchQuestionText } from './canvas-branch-references.ts';

test('首次执行回执写入被拒绝时不创建会话，恢复后可编辑并手动发送一次', async t => {
  const projectId = await createWorkbenchProject('回执存储失败');
  const graph = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '完整回答' } }], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '回执存储失败', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '回执存储失败', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false });
  const draft = prepareCanvasDraft({ projectId, requestId: 'receipt-denied', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' }, branchQuestionText: '原始问题' });
  saveCanvasQuestionDraft(draft);
  let creates = 0;
  const submitted: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'receipt-session'; }, observe: async () => ({ release() {}, submit: async (text: string, before: (id: string) => Promise<void>) => {
      await before('receipt-rpc'); submitted.push(text); return { accepted: true };
    } }),
  } } } });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([{ type: 'session', id: 'receipt-session' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'receipt-message', source: { kind: 'user', rpcId: 'receipt-rpc' }, content: [{ type: 'text', text: '手动修改的问题' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });
  deniedExecutionReceipt = true;
  await assert.rejects(requestBranchSend('receipt-denied'), /receipt write denied/);
  assert.equal(creates, 0);
  assert.deepEqual(submitted, []);
  assert.equal(listCanvasExecutions().filter(item => item.nodeId === 'receipt-denied').length, 0);
  const node = useWorkbench.getState().nodes.find(item => item.id === 'receipt-denied')!;
  assert.equal((node.data.questionDraft as { branchSendIntent?: unknown }).branchSendIntent, undefined);
  assert.equal(node.data.canvasExecution, undefined);
  deniedExecutionReceipt = false;
  saveBranchQuestionText('receipt-denied', '手动修改的问题');
  await restoreBranchSendQueue();
  assert.equal(creates, 0, '存储恢复和队列恢复不能自动重发');
  assert.equal(await requestBranchSend('receipt-denied'), 'sent');
  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(item => item.id === 'receipt-denied')?.data.canvasExecution?.observation !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(useWorkbench.getState().nodes.find(item => item.id === 'receipt-denied')?.data.canvasExecution?.observation, 'completed');
  assert.equal(creates, 1);
  assert.equal(submitted.length, 1);
  assert.match(submitted[0], /手动修改的问题/);
});

test('预宿主写入回执后失去确认时保留锁定，不因错误自动重发', async () => {
  const projectId = await createWorkbenchProject('回执写入不明');
  const graph = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '回答' } }], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '回执写入不明', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '回执写入不明', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false });
  const draft = prepareCanvasDraft({ projectId, requestId: 'receipt-uncertain', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' }, branchQuestionText: '问题' });
  saveCanvasQuestionDraft(draft);
  let creates = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'unexpected'; },
  } } } });
  ambiguousExecutionReceipt = true;
  await assert.rejects(requestBranchSend('receipt-uncertain'), /receipt acknowledgement lost/);
  assert.equal(creates, 0);
  assert.equal(listCanvasExecutions().filter(item => item.nodeId === 'receipt-uncertain').length, 1);
  assert.throws(() => saveBranchQuestionText('receipt-uncertain', '修改'), /取消等待/);
  ambiguousExecutionReceipt = false;
  await restoreBranchSendQueue();
  assert.equal(creates, 0);
});

test('预宿主回执索引不可读时不能假定没有旧尝试', async () => {
  const projectId = await createWorkbenchProject('回执不可读');
  const graph = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '回答' } }], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '回执不可读', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '回执不可读', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false });
  const draft = prepareCanvasDraft({ projectId, requestId: 'receipt-unreadable', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' }, branchQuestionText: '问题' });
  saveCanvasQuestionDraft(draft);
  let creates = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'unexpected'; },
  } } } });
  deniedExecutionRead = true;
  await assert.rejects(requestBranchSend('receipt-unreadable'), /receipt read denied/);
  assert.equal(creates, 0);
  assert.throws(() => saveBranchQuestionText('receipt-unreadable', '修改'), /取消等待/);
  deniedExecutionRead = false;
  await restoreBranchSendQueue();
  assert.equal(creates, 0);
});

test('宿主创建调用一旦开始即使报错也保持原尝试，不能自动或手动重发', async () => {
  const projectId = await createWorkbenchProject('宿主创建不明');
  const graph = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '回答' } }], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '宿主创建不明', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '宿主创建不明', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false });
  const draft = prepareCanvasDraft({ projectId, requestId: 'host-uncertain', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' }, branchQuestionText: '问题' });
  saveCanvasQuestionDraft(draft);
  let creates = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; throw new Error('create acknowledgement lost'); },
  } } } });
  await assert.rejects(requestBranchSend('host-uncertain'), /create acknowledgement lost/);
  const node = useWorkbench.getState().nodes.find(item => item.id === 'host-uncertain')!;
  assert.equal(node.data.canvasExecution?.delivery, 'unknown');
  assert.throws(() => saveBranchQuestionText('host-uncertain', '修改'), /不可编辑/);
  await restoreBranchSendQueue();
  await assert.rejects(requestBranchSend('host-uncertain'), /原画布/);
  assert.equal(creates, 1);
});

test('引用摘录后立即发送，输入和实际快照保留材料原文', async t => {
  const projectId = await createWorkbenchProject('摘录发送');
  const graph = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '来源', response: '已完成' } },
    { id: 'excerpt', data: { kind: 'note', question: '材料原文', researchPending: true, researchDelivery: 'sent',
      researchExcerpt: { version: 1, kind: 'answer-text', sourceNodeId: 'parent' } } },
  ], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '摘录发送', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '摘录发送', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false });
  const draft = prepareCanvasDraft({ projectId, requestId: 'with-excerpt', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    branchQuestionText: '问题原文' });
  saveCanvasQuestionDraft(draft);
  saveBranchQuestionText('with-excerpt', '问题原文');
  addBranchReference('with-excerpt', 'excerpt');
  let sent = '';
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => 'excerpt-session', observe: async () => ({ release() {}, submit: async (text: string, before: (id: string) => Promise<void>) => {
      await before('excerpt-rpc'); sent = text; return { accepted: true };
    } }),
  } } } });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([{ type: 'session', id: 'excerpt-session' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'excerpt-message', source: { kind: 'user', rpcId: 'excerpt-rpc' }, content: [{ type: 'text', text: '问题原文' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });
  assert.equal(await requestBranchSend('with-excerpt'), 'sent');
  for (let i = 0; i < 100 && useWorkbench.getState().nodes.find(node => node.id === 'with-excerpt')?.data.canvasExecution?.observation !== 'completed'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(useWorkbench.getState().nodes.find(node => node.id === 'with-excerpt')?.data.canvasExecution?.observation, 'completed');
  assert.match(sent, /问题原文/);
  assert.match(sent, /材料原文/);
  const snapshot = useWorkbench.getState().nodes.find(node => node.id === 'with-excerpt')!.data.researchSendSnapshot as { materials: Array<{ kind: string; text: string }> };
  assert.deepEqual(snapshot.materials.map(item => [item.kind, item.text]), [['excerpt', '材料原文']]);
});

test('宿主适配器缺失时保留草稿并解除发送锁，不自动重发', async () => {
  const projectId = await createWorkbenchProject('无宿主');
  const graph = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '完整回答' } }], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '无宿主', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '无宿主', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false });
  const draft = prepareCanvasDraft({ projectId, requestId: 'no-adapter', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: { text: '保留这段问题', maxCalls: 4, deadlineMs: 30000 } });
  saveCanvasQuestionDraft(draft);
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  await assert.rejects(requestBranchSend('no-adapter'), /宿主不支持/);
  const node = useWorkbench.getState().nodes.find(item => item.id === 'no-adapter')!;
  assert.equal((node.data.questionDraft as { branchSendIntent?: unknown } | undefined)?.branchSendIntent, undefined);
  assert.equal(node.data.questionDraft?.question, '保留这段问题');
  assert.equal(node.data.canvasExecution, undefined);
  assert.equal(listCanvasExecutions().filter(item => item.nodeId === 'no-adapter').length, 0);
  saveBranchQuestionText('no-adapter', '恢复编辑后的问题');
  assert.equal(useWorkbench.getState().nodes.find(item => item.id === 'no-adapter')?.data.questionDraft?.question, '恢复编辑后的问题');
});

test('已有执行回执时预检失败仍视为结果不明，不能解除锁重新发送', async () => {
  const projectId = await createWorkbenchProject('已有尝试');
  const graph = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '回答' } }], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: '已有尝试', ...graph }, graph);
  useWorkbench.setState({ ...graph, source: 'project', projectId, projectName: '已有尝试', ready: true,
    readOnly: false, presentation: false, projectRecovery: null, switchingProject: false });
  const draft = prepareCanvasDraft({ projectId, requestId: 'ambiguous-receipt', intent: 'branch', sourceNodeIds: ['parent'],
    branchParentNodeId: 'parent', nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' }, branchQuestionText: '问题' });
  saveCanvasQuestionDraft(draft);
  journalCanvasExecution({ version: 1, projectId, nodeId: 'ambiguous-receipt', attemptId: 'prior-attempt',
    startedAt: '2026-11-25T00:00:00Z', delivery: 'unknown', observation: 'unobserved' });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  await assert.rejects(requestBranchSend('ambiguous-receipt'), /宿主不支持/);
  const intent = (useWorkbench.getState().nodes.find(node => node.id === 'ambiguous-receipt')?.data.questionDraft as { branchSendIntent?: { state: string } }).branchSendIntent;
  assert.equal(intent?.state, 'dispatching');
  assert.throws(() => saveBranchQuestionText('ambiguous-receipt', '不能重发'), /取消等待/);
});

test('主来源完成而引用尚在生成时，主动发送会等待且不请求宿主', async () => {
  const projectId = await createWorkbenchProject('等待发送');
  const execution = { version: 1, projectId, nodeId: 'pending-request', attemptId: 'attempt', startedAt: '2026-11-25T00:00:00Z',
    delivery: 'accepted', observation: 'running', sessionId: 'pending-session', requestId: 'pending-rpc', userMessageId: 'pending-message' };
  const decoded = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '来源问题', response: '完整来源' } },
    { id: 'pending-request', data: { question: '引用问题', canvasExecution: execution } },
    { id: 'pending-answer', data: { question: '引用问题', response: '第一段', canvasAnswer: { sessionId: 'pending-session', requestId: 'pending-rpc', userMessageId: 'pending-message', sourceId: 'answer-id', requestNodeId: 'pending-request' } } },
  ], edges: [{ id: 'answer-edge', source: 'pending-request', target: 'pending-answer', data: {} }] })!;
  const draft = prepareCanvasDraft({ projectId, requestId: 'draft', intent: 'fan-in', sourceNodeIds: ['parent', 'pending-answer'],
    nodes: decoded.nodes, edges: decoded.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'pair', src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  const graph = { source: 'project' as const, projectId, projectName: '等待发送', nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  saveCanvasQuestionDraft(draft);
  let sends = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { sends++; return 'unexpected'; },
  } } } });
  assert.equal(await requestBranchSend('draft'), 'waiting');
  assert.equal(sends, 0);
  assert.equal(useWorkbench.getState().nodes.find(node => node.id === 'draft')?.data.questionDraft?.question, draft.question);
});

test('引用完成后自动发送一次，宿主收到完整引用', async t => {
  const projectId = await createWorkbenchProject('自动发送');
  const execution = { version: 1, projectId, nodeId: 'origin', attemptId: 'attempt-2', startedAt: '2026-11-25T00:00:00Z',
    delivery: 'accepted', observation: 'running', sessionId: 'origin-session', requestId: 'origin-rpc', userMessageId: 'origin-message' };
  const another = { ...execution, nodeId: 'other-origin', attemptId: 'other-attempt', sessionId: 'other-session', requestId: 'other-rpc', userMessageId: 'other-message' };
  const decoded = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '主问题', response: '主回答' } },
    { id: 'origin', data: { question: '另一支', canvasExecution: execution } },
    { id: 'answer', data: { question: '另一支', response: '第一段', canvasAnswer: { sessionId: 'origin-session', requestId: 'origin-rpc', userMessageId: 'origin-message', sourceId: 'source-2', requestNodeId: 'origin' } } },
    { id: 'other-origin', data: { question: '第三支', canvasExecution: another } },
    { id: 'other-answer', data: { question: '第三支', response: '仍在回答', canvasAnswer: { sessionId: 'other-session', requestId: 'other-rpc', userMessageId: 'other-message', sourceId: 'source-other', requestNodeId: 'other-origin' } } },
  ], edges: [] })!;
  const draft = prepareCanvasDraft({ projectId, requestId: 'draft-auto', intent: 'fan-in', sourceNodeIds: ['parent', 'answer', 'other-answer'], branchParentNodeId: 'parent',
    nodes: decoded.nodes, edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  const graph = { source: 'project' as const, projectId, projectName: '自动发送', nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  saveCanvasQuestionDraft(draft);
  const sent: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => 'child-session', observe: async () => ({ release() {}, submit: async (text: string, before: (id: string) => Promise<void>) => {
      await before('child-rpc'); sent.push(text); return { accepted: true };
    } }),
  } } } });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([{ type: 'session', id: 'child-session' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'child-message', source: { kind: 'user', rpcId: 'child-rpc' }, content: [{ type: 'text', text: '问题' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });
  startBranchSendQueue();
  assert.equal(await requestBranchSend('draft-auto'), 'waiting');
  assert.equal(sent.length, 0);
  await updateCanvasProject(projectId, current => ({ ...current, nodes: current.nodes.map(node => node.id === 'origin'
    ? { ...node, data: { ...node.data, canvasExecution: { ...execution, observation: 'completed', endSeq: 4 } as CanvasExecution } }
    : node.id === 'answer' ? { ...node, data: { ...node.data, response: '第一段，第二段：原始记录出处' } } : node) }));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(sent.length, 0, '其他引用未完成时不得发送');
  await updateCanvasProject(projectId, current => ({ ...current, nodes: current.nodes.map(node => node.id === 'other-origin'
    ? { ...node, data: { ...node.data, canvasExecution: { ...another, observation: 'completed', endSeq: 4 } as CanvasExecution } }
    : node.id === 'other-answer' ? { ...node, data: { ...node.data, response: '第三支完整回答' } } : node) }));
  for (let i = 0; i < 100 && !sent.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /第一段，第二段：原始记录出处/);
  assert.match(sent[0], /第三支完整回答/);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(sent.length, 1);
});

test('修改取消等待后，引用完成不会自动发送，修改后手动发送一次', async t => {
  const projectId = await createWorkbenchProject('取消等待');
  const execution = { version: 1, projectId, nodeId: 'cancel-origin', attemptId: 'attempt-3', startedAt: '2026-11-25T00:00:00Z',
    delivery: 'accepted', observation: 'running', sessionId: 'cancel-session', requestId: 'cancel-rpc', userMessageId: 'cancel-message' };
  const decoded = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '来源', response: '已答' } },
    { id: 'cancel-origin', data: { question: '引用', canvasExecution: execution } },
    { id: 'cancel-answer', data: { question: '引用', response: '第一段', canvasAnswer: { sessionId: 'cancel-session', requestId: 'cancel-rpc', userMessageId: 'cancel-message', sourceId: 'source-3', requestNodeId: 'cancel-origin' } } },
  ], edges: [] })!;
  const draft = prepareCanvasDraft({ projectId, requestId: 'draft-cancel', intent: 'fan-in', sourceNodeIds: ['parent', 'cancel-answer'],
    nodes: decoded.nodes, edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  const graph = { source: 'project' as const, projectId, projectName: '取消等待', nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  saveCanvasQuestionDraft(draft);
  let sends = 0;
  const texts: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { sends++; return 'modified-child'; }, observe: async () => ({ release() {}, submit: async (text: string, before: (id: string) => Promise<void>) => {
      await before('modified-rpc'); texts.push(text); return { accepted: true };
    } }),
  } } } });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([{ type: 'session', id: 'modified-child' }, { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'modified-message', source: { kind: 'user', rpcId: 'modified-rpc' }, content: [{ type: 'text', text: '问题' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });
  assert.equal(await requestBranchSend('draft-cancel'), 'waiting');
  assert.throws(() => saveCanvasQuestionDraft(draft), /取消等待/);
  await cancelBranchSend('draft-cancel');
  await updateCanvasProject(projectId, current => ({ ...current, nodes: current.nodes.map(node => node.id === 'cancel-origin'
    ? { ...node, data: { ...node.data, canvasExecution: { ...execution, observation: 'completed' } as CanvasExecution } }
    : node.id === 'cancel-answer' ? { ...node, data: { ...node.data, response: '完整回答' } } : node) }));
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(sends, 0);
  const saved = useWorkbench.getState().nodes.find(node => node.id === 'draft-cancel')?.data.questionDraft;
  assert.equal(saved?.question, draft.question);
  assert.deepEqual(saved?.sourceNodeIds, ['parent', 'cancel-answer']);
  const current = useWorkbench.getState();
  const revised = prepareCanvasDraft({ ...saved!, nodes: current.nodes, edges: current.edges, baseDraft: saved!,
    branchParentNodeId: 'parent', branchQuestionText: '请核对这个出处，只看低氮样本', now: '2026-11-25T00:01:00Z' });
  saveCanvasQuestionDraft(revised);
  assert.equal(await requestBranchSend('draft-cancel'), 'sent');
  assert.equal(sends, 1);
  assert.match(texts[0], /请核对这个出处，只看低氮样本/);
  assert.match(texts[0], /完整回答/);
});

test('父轮生成中允许排队等待且不请求宿主，完成后两条分支自动独立发送完整上文', async t => {
  const projectId = await createWorkbenchProject('并发分支');
  const execution = { version: 1, projectId, nodeId: 'parent-request', attemptId: 'parent-attempt', startedAt: '2026-11-25T00:00:00Z',
    delivery: 'accepted', observation: 'running', sessionId: 'parent-session', requestId: 'parent-rpc', userMessageId: 'parent-message' };
  const decoded = decodeGraph({ nodes: [
    { id: 'parent-request', data: { question: '来源问题', canvasExecution: execution } },
    { id: 'parent-answer', data: { question: '来源问题', response: '第一段', canvasAnswer: { sessionId: 'parent-session', requestId: 'parent-rpc', userMessageId: 'parent-message', sourceId: 'parent-source', requestNodeId: 'parent-request' } } },
  ], edges: [] })!;
  const graph = { source: 'project' as const, projectId, projectName: '并发分支', nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  for (const [nodeId, text] of [['branch-a', '关联有多强'], ['branch-b', '记录出自哪里']]) {
    const draft = prepareCanvasDraft({ projectId, requestId: nodeId, intent: 'branch', sourceNodeIds: ['parent-answer'], branchParentNodeId: 'parent-answer', branchQuestionText: text,
      nodes: decoded.nodes, edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
        src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
    saveCanvasQuestionDraft(draft);
  }
  let created = 0;
  const sent: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => `child-${++created}`, observe: async (session: string) => ({ release() {}, submit: async (text: string, before: (id: string) => Promise<void>) => {
      await before(`request-${session}`); sent.push(text); return { accepted: true };
    } }),
  } } } });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const match = String(input).match(/sessions\/(child-\d+)\/log/);
    const session = match?.[1] ?? '';
    return new Response([{ type: 'session', id: session }, { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: `message-${session}`, source: { kind: 'user', rpcId: `request-${session}` }, content: [{ type: 'text', text: '问题' }] } },
      { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));
  };
  t.after(() => { globalThis.fetch = oldFetch; });
  assert.deepEqual(await Promise.all([requestBranchSend('branch-a'), requestBranchSend('branch-b')]), ['waiting', 'waiting']);
  assert.equal(created, 0);
  await updateCanvasProject(projectId, current => ({ ...current, nodes: current.nodes.map(node => node.id === 'parent-request'
    ? { ...node, data: { ...node.data, canvasExecution: { ...execution, observation: 'completed' } as CanvasExecution } }
    : node.id === 'parent-answer' ? { ...node, data: { ...node.data, response: '第一段；第二段完整回答' } } : node) }));
  for (let i = 0; i < 100 && sent.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(created, 2);
  assert.equal(sent.length, 2);
  assert.ok(sent.every(text => text.includes('第二段完整回答')));
  assert.ok(sent.some(text => text.includes('关联有多强')));
  assert.ok(sent.some(text => text.includes('记录出自哪里')));
});

test('重启后恢复其他画布的待发送意图，来源完成后只发送一次', async t => {
  const projectId = await createWorkbenchProject('恢复等待');
  const execution = { version: 1, projectId, nodeId: 'restore-origin', attemptId: 'restore-attempt', startedAt: '2026-11-25T00:00:00Z',
    delivery: 'accepted', observation: 'running', sessionId: 'restore-session', requestId: 'restore-rpc', userMessageId: 'restore-message' };
  const decoded = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '主线', response: '已完成' } },
    { id: 'restore-origin', data: { question: '引用', canvasExecution: execution } },
    { id: 'restore-answer', data: { question: '引用', response: '部分', canvasAnswer: { sessionId: 'restore-session', requestId: 'restore-rpc', userMessageId: 'restore-message', sourceId: 'restore-source', requestNodeId: 'restore-origin' } } },
  ], edges: [] })!;
  const draft = prepareCanvasDraft({ projectId, requestId: 'restore-draft', intent: 'fan-in', sourceNodeIds: ['parent', 'restore-answer'], branchParentNodeId: 'parent',
    nodes: decoded.nodes, edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  const graph = { source: 'project' as const, projectId, projectName: '恢复等待', nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  saveCanvasQuestionDraft(draft);
  let submissions = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => 'restored-child', observe: async () => ({ release() {}, submit: async (_text: string, before: (id: string) => Promise<void>) => {
      await before('restored-child-rpc'); submissions++; return { accepted: true };
    } }),
  } } } });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([{ type: 'session', id: 'restored-child' }, { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'restored-child-message', source: { kind: 'user', rpcId: 'restored-child-rpc' }, content: [{ type: 'text', text: '问题' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });
  // A persisted intent is loaded as though the runtime has just reopened it;
  // while not ready no live queue can have registered this draft.
  useWorkbench.setState({ ready: false });
  await updateCanvasProject(projectId, current => ({ ...current, nodes: current.nodes.map(node => node.id !== 'restore-draft' ? node
    : { ...node, data: { ...node.data, questionDraft: { ...draft, branchSendIntent: { version: 1, id: 'restored-intent', state: 'waiting', basis: JSON.stringify(draft) } } } }) }));
  const reopened = (await import('./graph-storage.ts')).loadProjectById;
  const restored = (await reopened(projectId)).graph;
  assert.equal((restored.nodes.find(node => node.id === 'restore-draft')?.data.questionDraft as { branchSendIntent?: { state: string } }).branchSendIntent?.state, 'waiting');
  const otherId = await createWorkbenchProject('其他画布');
  const other = (await reopened(otherId)).graph;
  useWorkbench.setState({ ...other, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  await restoreBranchSendQueue();
  assert.equal(submissions, 0);
  await updateCanvasProject(projectId, current => ({ ...current, nodes: current.nodes.map(node => node.id === 'restore-origin'
    ? { ...node, data: { ...node.data, canvasExecution: { ...execution, observation: 'completed' } as CanvasExecution } }
    : node.id === 'restore-answer' ? { ...node, data: { ...node.data, response: '完整引用' } } : node) }));
  for (let i = 0; i < 100 && submissions === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(submissions, 1);
  assert.equal(useWorkbench.getState().projectId, otherId, '后台发送不能切换画布');
  assert.equal(listCanvasExecutions().find(item => item.nodeId === 'restore-draft')?.associationIntent?.projectName, '恢复等待');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(submissions, 1);
});

test('重启时已有发送声明但无回执，不自动重发', async () => {
  const projectId = await createWorkbenchProject('不确定的发送');
  const decoded = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '完成' } }], edges: [] })!;
  const draft = prepareCanvasDraft({ projectId, requestId: 'uncertain', intent: 'branch', sourceNodeIds: ['parent'],
    nodes: decoded.nodes, edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  const withIntent = { ...draft, branchSendIntent: { version: 1, id: 'claimed', state: 'dispatching', basis: JSON.stringify(draft) } };
  const request = decodeGraph({ nodes: [{ id: 'uncertain', data: { question: draft.question, questionDraft: withIntent } }] })!.nodes[0];
  const graph = { source: 'project' as const, projectId, projectName: '不确定的发送', nodes: [...decoded.nodes, request],
    edges: [{ id: 'uncertain:context:parent', source: 'parent', target: 'uncertain', data: {} }] };
  await saveWorkbenchGraph(graph, decoded);
  let creates = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'unexpected'; },
  } } } });
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  await restoreBranchSendQueue();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(creates, 0);
  assert.match(useBranchSendState.getState().views[executionKey(projectId, 'uncertain')]?.error ?? '', /不会自动重发/);
});

test('已转为实际研究并确认数据版本的示例可向宿主发送', async t => {
  const projectId = await createWorkbenchProject('确认后的示例');
  const draft = { ...prepareCanvasDraft({ projectId, requestId: 'confirmed-example', intent: 'root', sourceNodeIds: [],
    nodes: [], edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } }),
    exampleVersionRequired: true, exampleConfirmedDatasetVersion: 'frozen' };
  const decoded = decodeGraph({ nodes: [{ id: draft.requestId, data: { question: draft.question, questionDraft: draft,
    researchCanvasExample: { version: 1, id: 'figure-4f', step: 'samples', fixture: true, native: true } } }], edges: [] })!;
  const graph = { source: 'project' as const, projectId, projectName: '确认后的示例', nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  const sent: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => 'confirmed-example-session', observe: async () => ({ release() {}, submit: async (text: string, before: (id: string) => Promise<void>) => {
      await before('confirmed-example-rpc'); sent.push(text); return { accepted: true };
    } }),
  } } } });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([{ type: 'session', id: 'confirmed-example-session' }, { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'confirmed-example-message', source: { kind: 'user', rpcId: 'confirmed-example-rpc' }, content: [{ type: 'text', text: draft.contextText }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } }].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });
  await dispatchCanvasRequest(draft.requestId, draft.contextText);
  assert.deepEqual(sent, [draft.contextText]);
});
