import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { decodeGraph } from './model.ts';
import { useWorkbench, updateCanvasProject } from '../store.ts';
import { emptyHistory } from './history.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { openBranchDraft, saveBranchQuestionText, setDraftContextPassMode } from './canvas-branch-references.ts';
import { cancelBranchSend, requestBranchSend, startBranchSendQueue } from './canvas-branch-send.ts';
import { branchParentWaiting } from './canvas-branch-lifecycle.ts';
import { commitComposerDraft } from './canvas-composer-actions.ts';
import { cancelDshTurn } from './dsh-canvas-session.ts';
import { formatBoundaryDeleteDialogContent } from './canvas-delete-protection.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';

const database = new Map<IDBValidKey, unknown>();
const local = new Map<string, string>();
let databaseQueue: Promise<void> = Promise.resolve();
const originalGlobals = ['indexedDB', 'localStorage', 'window'].map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);

Object.defineProperty(globalThis, 'indexedDB', {
  configurable: true,
  value: {
    open: () => {
      const request = {
        result: {
          createObjectStore: () => {},
          transaction: () => {
            const writes = new Map<IDBValidKey, unknown>();
            const deleted = new Set<IDBValidKey>();
            let active = false;
            const requests: Array<() => void> = [];
            const tx = {
              error: new Error('IndexedDB error'),
              oncomplete: undefined as (() => void) | undefined,
              onabort: undefined as (() => void) | undefined,
              onerror: undefined as (() => void) | undefined,
              abort: () => {},
              objectStore: () => ({
                transaction: tx,
                get: (key: IDBValidKey) => {
                  const read = {
                    result: undefined as unknown,
                    onsuccess: undefined as (() => void) | undefined,
                    onerror: undefined as (() => void) | undefined,
                  };
                  const run = () => {
                    read.result = structuredClone(database.get(key));
                    read.onsuccess?.();
                  };
                  if (active) queueMicrotask(run);
                  else requests.push(run);
                  return read;
                },
                put: (value: unknown, key: IDBValidKey) => {
                  writes.set(key, structuredClone(value));
                  return {};
                },
                delete: (key: IDBValidKey) => {
                  deleted.add(key);
                  return {};
                },
                getAllKeys: () => {
                  const read = {
                    result: undefined as unknown,
                    onsuccess: undefined as (() => void) | undefined,
                    onerror: undefined as (() => void) | undefined,
                  };
                  const run = () => {
                    read.result = [...database.keys()];
                    read.onsuccess?.();
                  };
                  if (active) queueMicrotask(run);
                  else requests.push(run);
                  return read;
                },
              }),
            };
            databaseQueue = databaseQueue.then(() => new Promise<void>((done) => {
              active = true;
              for (const fn of requests) queueMicrotask(fn);
              setImmediate(() => {
                for (const [k, v] of writes) database.set(k, v);
                for (const k of deleted) database.delete(k);
                tx.oncomplete?.();
                active = false;
                done();
              });
            }));
            return tx;
          },
        },
        onsuccess: undefined as (() => void) | undefined,
        onupgradeneeded: undefined as (() => void) | undefined,
        onerror: undefined as (() => void) | undefined,
      };
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  },
});

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => { local.set(key, String(value)); },
    removeItem: (key: string) => { local.delete(key); },
    clear: () => { local.clear(); },
  },
});

after(() => {
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for condition`);
}

beforeEach(() => {
  database.clear();
  local.clear();
  useWorkbench.setState({
    ready: true,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    source: 'project',
    projectId: null,
    projectName: null,
    nodes: [],
    edges: [],
    selectedIds: [],
    selectedId: null,
    selectedEdgeId: null,
    history: emptyHistory(),
    toasts: [],
    confirmRequest: null,
    deleteBoundaryConfirm: null,
  });
});

test('native dsh running parent: queue follow-up, edit in place, cancel preserving text, re-queue, and auto-dispatch with latest parent result on completion', async (t) => {
  const projectId = await createWorkbenchProject('排队追问-dsh');
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'parent-dsh',
        data: {
          kind: 'thought',
          question: '分析高氮与低氮差异基因',
          response: '',
          dshPreset: 'standard',
          dshSessionId: 'sess-parent-1',
          dshTurnState: 'running',
          canvasAnswerLive: true,
        },
      },
    ],
    edges: [],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '排队追问-dsh',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  const submittedPrompts: Array<{ sessionId: string; text: string }> = [];
  let createdSessions = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => `child-dsh-${++createdSessions}`,
          observe: async (sessionId: string) => ({
            release() {},
            submit: async (text: string, before: (id: string) => Promise<void>) => {
              await before(`rpc-${sessionId}-${submittedPrompts.length + 1}`);
              submittedPrompts.push({ sessionId, text });
              return { accepted: true };
            },
          }),
        },
      },
    },
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'child-dsh-1' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u-1', source: { kind: 'user', rpcId: 'rpc-child-dsh-1-1' }, content: [{ type: 'text', text: 'q' }] } },
    { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: '子追问自动完成回答' }] } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });

  startBranchSendQueue();

  // 1. Running native dsh parent allows spawning inline child follow-up card even before any response streams
  const childId = openBranchDraft('parent-dsh');
  saveBranchQuestionText(childId, '初稿追问：列出前 5 个核心基因');
  // ADR-0012: explicitly switch to Output Citation (preset mismatch in Session Carry now blocks explicitly rather than silently creating a fresh session).
  setDraftContextPassMode(childId, 'output-citation');
  useWorkbench.getState().updateNodeData(childId, { dshPreset: 'custom-review' }, false);

  // 2. Submit while parent is running -> enters queued ('waiting') state without calling host
  const firstQueueResult = await requestBranchSend(childId, { dispatchMode: 'dsh', preset: 'custom-review' });
  assert.equal(firstQueueResult, 'waiting');
  assert.equal(submittedPrompts.length, 0);
  const queuedNode = useWorkbench.getState().nodes.find((n) => n.id === childId)!;
  assert.equal(queuedNode.data.questionDraft?.branchSendIntent?.state, 'waiting');
  assert.equal(queuedNode.data.questionDraft?.branchSendIntent?.dispatchMode, 'dsh');

  // 3. Edit draft text in place while queued -> keeps queued state and updates text
  saveBranchQuestionText(childId, '修改后的追问：补充置信区间与样本量');
  const editedQueued = useWorkbench.getState().nodes.find((n) => n.id === childId)!;
  assert.equal(editedQueued.data.questionDraft?.branchDraftText, '修改后的追问：补充置信区间与样本量');
  assert.equal(editedQueued.data.questionDraft?.branchSendIntent?.state, 'waiting');

  // 4. Cancel queue -> reverts to editable draft preserving edited text
  await cancelBranchSend(childId);
  const cancelledNode = useWorkbench.getState().nodes.find((n) => n.id === childId)!;
  assert.equal(cancelledNode.data.questionDraft?.branchSendIntent, undefined);
  assert.equal(cancelledNode.data.questionDraft?.branchDraftText, '修改后的追问：补充置信区间与样本量');

  // 5. Re-queue and complete parent -> auto-dispatches immediately with latest parent result & edited text
  assert.equal(await requestBranchSend(childId, { dispatchMode: 'dsh', preset: 'custom-review' }), 'waiting');
  assert.equal(submittedPrompts.length, 0);

  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.id === 'parent-dsh'
      ? {
        ...node,
        data: {
          ...node.data,
          response: '父轮最新完成结论：HSP70 通路在低氮下稳定上调 2.4 倍。',
          dshTurnSeq: 8,
          dshTurnState: 'completed',
          canvasAnswerLive: false,
        },
      }
      : node),
  }));

  await waitFor(() => submittedPrompts.length === 1);
  assert.match(submittedPrompts[0].text, /HSP70 通路在低氮下稳定上调 2\.4 倍/);
  assert.match(submittedPrompts[0].text, /修改后的追问：补充置信区间与样本量/);
  await waitFor(() => useWorkbench.getState().nodes.find((n) => n.id === childId)?.data.dshTurnState === 'completed');
  assert.equal(submittedPrompts.length, 1);
});

test('managed branch running parent: queue follow-up, edit in place, and auto-dispatch with complete parent result', async (t) => {
  const projectId = await createWorkbenchProject('排队追问-branch');
  const execution: CanvasExecution = {
    version: 1,
    projectId,
    nodeId: 'parent-req',
    attemptId: 'att-parent',
    startedAt: '2026-11-29T00:00:00Z',
    delivery: 'accepted',
    observation: 'running',
    sessionId: 'sess-managed',
    requestId: 'rpc-managed',
    userMessageId: 'msg-managed',
  };
  const decoded = decodeGraph({
    nodes: [
      { id: 'parent-req', data: { question: '父研究问题', canvasExecution: execution } },
      {
        id: 'parent-ans',
        data: {
          question: '父研究问题',
          response: '第一段草稿',
          canvasAnswer: {
            sessionId: 'sess-managed',
            requestId: 'rpc-managed',
            userMessageId: 'msg-managed',
            sourceId: 'src-parent-ans',
            requestNodeId: 'parent-req',
          },
        },
      },
    ],
    edges: [{ id: 'e-req-ans', source: 'parent-req', target: 'parent-ans', data: {} }],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '排队追问-branch',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'branch-child',
    intent: 'branch',
    sourceNodeIds: ['parent-ans'],
    branchParentNodeId: 'parent-ans',
    branchQuestionText: '初始分支追问',
    nodes: decoded.nodes,
    edges: decoded.edges,
    now: '2026-11-29T00:00:00Z',
    composition: {
      mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' },
      dst: { type: 'metabolite', id: 'MET-B' },
      condition: 'ln',
      direction: 'both',
      datasetVersion: 'frozen-v1',
    },
  });
  saveCanvasQuestionDraft(draft);

  const sent: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => 'branch-child-sess',
          observe: async () => ({
            release() {},
            submit: async (text: string, before: (id: string) => Promise<void>) => {
              await before('branch-child-rpc');
              sent.push(text);
              return { accepted: true };
            },
          }),
        },
      },
    },
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'branch-child-sess' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'm-1', source: { kind: 'user', rpcId: 'branch-child-rpc' }, content: [{ type: 'text', text: 'q' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });

  startBranchSendQueue();
  assert.equal(await requestBranchSend('branch-child'), 'waiting');
  assert.equal(sent.length, 0);

  saveBranchQuestionText('branch-child', '排队期间修改的分支追问');
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === 'branch-child')?.data.questionDraft?.branchSendIntent?.state,
    'waiting',
  );

  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.id === 'parent-req'
      ? { ...node, data: { ...node.data, canvasExecution: { ...execution, observation: 'completed', endSeq: 4 } } }
      : node.id === 'parent-ans'
        ? { ...node, data: { ...node.data, response: '第一段草稿；第二段完整定稿结果' } }
        : node),
  }));

  await waitFor(() => sent.length === 1);
  assert.match(sent[0], /第二段完整定稿结果/);
  assert.match(sent[0], /排队期间修改的分支追问/);
});

test('native dsh same-preset running parent completes -> queued child continues parent dshSessionId seamlessly', async (t) => {
  const projectId = await createWorkbenchProject('排队追问-continue');
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'parent-linear',
        data: {
          kind: 'thought',
          question: '线性父轮问题',
          response: '',
          dshPreset: 'standard',
          dshSessionId: 'sess-linear-1',
          dshTurnState: 'running',
          canvasAnswerLive: true,
        },
      },
    ],
    edges: [],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '排队追问-continue',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  let creates = 0;
  const observedSessions: string[] = [];
  const submitted: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => { creates++; return 'unexpected-session'; },
          observe: async (sessionId: string) => {
            observedSessions.push(sessionId);
            return {
              release() {},
              submit: async (text: string, before: (id: string) => Promise<void>) => {
                await before('rpc-linear-2');
                submitted.push(text);
                return { accepted: true };
              },
            };
          },
        },
      },
    },
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'sess-linear-1' },
    { type: 'turn/start', seq: 10, data: { turn: 2 } },
    { type: 'user/message', seq: 11, data: { id: 'u-2', source: { kind: 'user', rpcId: 'rpc-linear-2' }, content: [{ type: 'text', text: 'q2' }] } },
    { type: 'assistant/message', seq: 12, data: { message: { content: [{ type: 'text', text: '续接回答' }] } } },
    { type: 'turn/end', seq: 13, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });

  startBranchSendQueue();
  const childId = openBranchDraft('parent-linear');
  saveBranchQuestionText(childId, '同一会话续接追问');
  assert.equal(await requestBranchSend(childId, { dispatchMode: 'dsh', preset: 'standard' }), 'waiting');

  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.id === 'parent-linear'
      ? { ...node, data: { ...node.data, response: '父轮完成', dshTurnSeq: 9, dshTurnState: 'completed', canvasAnswerLive: false } }
      : node),
  }));

  await waitFor(() => submitted.length === 1);
  assert.equal(creates, 0, 'same-preset single parent must continue parent session instead of creating a new one');
  assert.deepEqual(observedSessions, ['sess-linear-1']);
  assert.match(submitted[0], /^同一会话续接追问/);
  assert.match(submitted[0], /\[N1\] 上游节点（延续会话）：线性父轮问题/);
  assert.doesNotMatch(submitted[0], /父轮完成/);
});

test('parent failure automatically cancels queued follow-up, preserves draft text, shows inline revert reason, and never dispatches', async () => {
  const projectId = await createWorkbenchProject('排队追问-父轮失败');
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'parent-fail',
        data: {
          kind: 'thought',
          question: '容易超时的重计算',
          dshPreset: 'standard',
          dshSessionId: 'sess-fail-1',
          dshTurnState: 'running',
        },
      },
    ],
    edges: [],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '排队追问-父轮失败',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  let hostCalls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => { hostCalls++; return 'never'; },
          observe: async () => { hostCalls++; throw new Error('must not observe'); },
        },
      },
    },
  });

  startBranchSendQueue();
  const childId = openBranchDraft('parent-fail');
  const draftText = '手写追问正文：请核对 Top 10 稳定性排序';
  saveBranchQuestionText(childId, draftText);
  assert.equal(await requestBranchSend(childId, { dispatchMode: 'dsh', preset: 'standard' }), 'waiting');

  // Parent transitions to error (tool timeout)
  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.id === 'parent-fail'
      ? { ...node, data: { ...node.data, dshTurnState: 'error', dshTurnError: 'dsh 工具超时（Exit 124）', canvasAnswerLive: false } }
      : node),
  }));

  await waitFor(() => {
    const child = useWorkbench.getState().nodes.find((n) => n.id === childId);
    return child?.data.questionDraft?.branchSendIntent === undefined
      && Boolean(child?.data.questionDraft?.queueRevertReason);
  });

  const reverted = useWorkbench.getState().nodes.find((n) => n.id === childId)!;
  assert.equal(reverted.data.questionDraft?.branchDraftText, draftText);
  assert.match(reverted.data.questionDraft?.queueRevertReason ?? '', /失败/);
  assert.equal(hostCalls, 0);

  // User can immediately continue editing the reverted draft
  saveBranchQuestionText(childId, `${draftText}（补充）`);
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === childId)?.data.questionDraft?.branchDraftText,
    `${draftText}（补充）`,
  );
});

test('parent manual cancellation via cancelDshTurn reverts queued follow-up preserving text and never dispatches', async () => {
  const projectId = await createWorkbenchProject('排队追问-父轮取消');
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'parent-cancel',
        data: {
          kind: 'thought',
          question: '长耗时任务',
          dshPreset: 'standard',
          dshSessionId: 'sess-cancel-1',
          dshTurnState: 'running',
        },
      },
    ],
    edges: [],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '排队追问-父轮取消',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  let dispatchCalls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          cancel: async () => ({ ok: true }),
          create: async () => { dispatchCalls++; return 'never'; },
          observe: async () => { dispatchCalls++; throw new Error('must not observe'); },
        },
      },
    },
  });

  startBranchSendQueue();
  const childId = openBranchDraft('parent-cancel');
  const draftText = '如果父轮正常完成则追问效应量';
  saveBranchQuestionText(childId, draftText);
  assert.equal(await requestBranchSend(childId, { dispatchMode: 'dsh', preset: 'standard' }), 'waiting');

  const cancelRes = await cancelDshTurn('parent-cancel');
  assert.equal(cancelRes.ok, true);

  await waitFor(() => {
    const child = useWorkbench.getState().nodes.find((n) => n.id === childId);
    return child?.data.questionDraft?.branchSendIntent === undefined
      && Boolean(child?.data.questionDraft?.queueRevertReason);
  });

  const reverted = useWorkbench.getState().nodes.find((n) => n.id === childId)!;
  assert.equal(reverted.data.questionDraft?.branchDraftText, draftText);
  assert.match(reverted.data.questionDraft?.queueRevertReason ?? '', /取消/);
  assert.equal(dispatchCalls, 0);
});

test('boundary delete of running parent reports affectedQueuedCount, reverts surviving queued children preserving text, and safe undo never re-queues or restarts host', async () => {
  const projectId = await createWorkbenchProject('排队追问-删除联动');
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'parent-run',
        data: {
          kind: 'thought',
          question: '运行中的父节点',
          dshPreset: 'standard',
          dshSessionId: 'sess-del-run',
          dshTurnState: 'running',
          canvasAnswerLive: true,
        },
      },
      {
        id: 'n-ordinary',
        data: {
          kind: 'thought',
          question: '普通已完成节点',
          response: '已有结果',
          dshTurnState: 'completed',
        },
      },
    ],
    edges: [],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '排队追问-删除联动',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  const cancelledSessions: string[] = [];
  let dispatchCalls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          cancel: async (sessionId: string) => {
            cancelledSessions.push(sessionId);
            return { ok: true };
          },
          create: async () => { dispatchCalls++; return 'never'; },
          observe: async () => { dispatchCalls++; throw new Error('must not observe'); },
        },
      },
    },
  });

  startBranchSendQueue();
  const survivingChildId = openBranchDraft('parent-run');
  const survivingText = '务必保留这段手写追问正文！';
  saveBranchQuestionText(survivingChildId, survivingText);
  assert.equal(await requestBranchSend(survivingChildId, { dispatchMode: 'dsh', preset: 'standard' }), 'waiting');

  const alsoDeletedChildId = openBranchDraft('parent-run');
  saveBranchQuestionText(alsoDeletedChildId, '和父节点一起删除的排队子卡');
  assert.equal(await requestBranchSend(alsoDeletedChildId, { dispatchMode: 'dsh', preset: 'standard' }), 'waiting');

  // Select running parent + ordinary node + alsoDeletedChild (leaving survivingChild outside selection)
  useWorkbench.getState().deleteNodes(['parent-run', 'n-ordinary', alsoDeletedChildId]);
  const boundary = useWorkbench.getState().deleteBoundaryConfirm;
  assert.ok(boundary, 'expected merged boundary confirmation');
  assert.equal(boundary.runningCount, 1);
  assert.equal(boundary.totalCount, 3);
  assert.equal(boundary.affectedQueuedCount, 1, 'only surviving queued child outside delete selection should be counted');
  const dialogCopy = formatBoundaryDeleteDialogContent(boundary);
  assert.ok(
    dialogCopy.impacts.some((line) => line.includes('1 张下游排队追问卡')),
    `expected boundary dialog impacts to mention 1 affected queued card, got: ${dialogCopy.impacts.join(' | ')}`,
  );

  // Confirm stop and delete
  await useWorkbench.getState().confirmDeleteBoundary();
  assert.deepEqual(cancelledSessions, ['sess-del-run']);
  assert.equal(useWorkbench.getState().deleteBoundaryConfirm, null);
  assert.deepEqual(useWorkbench.getState().nodes.map((n) => n.id), [survivingChildId]);

  // Surviving queued child must be reverted to editable draft with preserved text & inline reason
  const revertedChild = useWorkbench.getState().nodes.find((n) => n.id === survivingChildId)!;
  assert.equal(revertedChild.data.questionDraft?.branchSendIntent, undefined);
  assert.equal(revertedChild.data.questionDraft?.branchDraftText, survivingText);
  assert.match(revertedChild.data.questionDraft?.queueRevertReason ?? '', /父节点已被删除/);
  assert.deepEqual(revertedChild.data.questionDraft?.sourceNodeIds, []);
  assert.equal(revertedChild.data.questionDraft?.branchParentNodeId, undefined);
  assert.equal(dispatchCalls, 0);

  // Undo restores stopped parent as cancelled static snapshot and must NOT re-queue or call host
  useWorkbench.getState().undo();
  const restoredParent = useWorkbench.getState().nodes.find((n) => n.id === 'parent-run');
  const restoredChild = useWorkbench.getState().nodes.find((n) => n.id === survivingChildId);
  assert.equal(restoredParent?.data.dshTurnState, 'cancelled');
  assert.equal(restoredChild?.data.questionDraft?.branchSendIntent, undefined);
  assert.equal(restoredChild?.data.questionDraft?.branchDraftText, survivingText);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(dispatchCalls, 0);
});

test('managed canvasExecution parent ended with error or cancelled reverts queued branch child preserving text and never calls host', async () => {
  const projectId = await createWorkbenchProject('排队追问-受管失败');
  const execution: CanvasExecution = {
    version: 1,
    projectId,
    nodeId: 'managed-parent',
    attemptId: 'att-m1',
    startedAt: '2026-11-29T00:00:00Z',
    delivery: 'accepted',
    observation: 'running',
    sessionId: 'sess-m1',
    requestId: 'rpc-m1',
    userMessageId: 'msg-m1',
  };
  const decoded = decodeGraph({
    nodes: [
      { id: 'managed-parent', data: { question: '受管研究任务', canvasExecution: execution } },
      {
        id: 'managed-answer',
        data: {
          question: '受管研究任务',
          response: '部分中间输出',
          canvasAnswer: {
            sessionId: 'sess-m1',
            requestId: 'rpc-m1',
            userMessageId: 'msg-m1',
            sourceId: 'src-m1',
            requestNodeId: 'managed-parent',
          },
        },
      },
    ],
    edges: [{ id: 'e-m1', source: 'managed-parent', target: 'managed-answer', data: {} }],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '排队追问-受管失败',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'managed-child',
    intent: 'branch',
    sourceNodeIds: ['managed-answer'],
    branchParentNodeId: 'managed-answer',
    branchQuestionText: '保留的受管分支追问',
    nodes: decoded.nodes,
    edges: decoded.edges,
    now: '2026-11-29T00:00:00Z',
    composition: {
      mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' },
      dst: { type: 'metabolite', id: 'MET-B' },
      condition: 'ln',
      direction: 'both',
      datasetVersion: 'frozen-v1',
    },
  });
  saveCanvasQuestionDraft(draft);
  saveBranchQuestionText('managed-child', '保留的受管分支追问');

  let hostCalls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => { hostCalls++; return 'never'; },
          observe: async () => { hostCalls++; throw new Error('must not observe'); },
        },
      },
    },
  });

  startBranchSendQueue();
  assert.equal(await requestBranchSend('managed-child'), 'waiting');

  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.id === 'managed-parent'
      ? {
        ...node,
        data: {
          ...node.data,
          canvasExecution: { ...execution, observation: 'ended', endReason: 'cancelled' },
        },
      }
      : node),
  }));

  await waitFor(() => {
    const child = useWorkbench.getState().nodes.find((n) => n.id === 'managed-child');
    return child?.data.questionDraft?.branchSendIntent === undefined
      && Boolean(child?.data.questionDraft?.queueRevertReason);
  });
  const reverted = useWorkbench.getState().nodes.find((n) => n.id === 'managed-child')!;
  assert.equal(reverted.data.questionDraft?.branchDraftText, '保留的受管分支追问');
  assert.match(reverted.data.questionDraft?.queueRevertReason ?? '', /取消/);
  assert.equal(hostCalls, 0);
});

test('Finding 4: fan-in draft with a running secondary source queues from Composer/Panel, auto-dispatches on completion, and reverts preserving text on failure', async (t) => {
  const projectId = await createWorkbenchProject('合并提问排队追问');
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'src-ready',
        position: { x: 80, y: 80 },
        data: { kind: 'thought', question: '已完成来源 A', response: '来源 A 最终结论' },
      },
      {
        id: 'src-running',
        position: { x: 80, y: 320 },
        data: {
          kind: 'thought',
          question: '运行中来源 B',
          dshTurnState: 'running',
          dshSessionId: 'sess-src-b',
        },
      },
      {
        id: 'src-will-fail',
        position: { x: 80, y: 560 },
        data: {
          kind: 'thought',
          question: '即将失败的来源 C',
          dshTurnState: 'running',
          dshSessionId: 'sess-src-c',
        },
      },
    ],
    edges: [],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '合并提问排队追问',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({
    ...graph,
    ready: true,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
  });

  const fanInCandidate = prepareCanvasDraft({
    projectId,
    requestId: 'fanin-complete',
    intent: 'fan-in',
    sourceNodeIds: ['src-ready', 'src-running'],
    nodes: decoded.nodes,
    edges: decoded.edges,
    now: '2026-11-29T12:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-fanin-1' },
    researchGoal: {
      text: '综合来源 A 与运行中来源 B 的最终结果',
      maxCalls: 6,
      deadlineMs: 60_000,
    },
  });

  // 1) branchParentWaiting must inspect ALL sourceNodeIds of a peer fan-in draft
  assert.equal(
    branchParentWaiting(fanInCandidate, useWorkbench.getState().nodes),
    true,
    'fan-in draft with sourceNodeIds[1] running must report branchParentWaiting === true',
  );

  const submittedPrompts: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => 'sess-fanin-dispatch',
          observe: async () => ({
            release: () => {},
            submit: async (promptText: string, beforePrompt: (id: string) => Promise<void>) => {
              submittedPrompts.push(promptText);
              await beforePrompt(`rpc-fanin-${submittedPrompts.length}`);
              return { accepted: true };
            },
            answerApproval: async () => {},
          }),
        },
      },
    },
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'sess-fanin-dispatch' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'msg-f1', source: { kind: 'user', rpcId: 'rpc-fanin-1' }, content: [{ type: 'text', text: 'ok' }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((row) => JSON.stringify(row)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });

  startBranchSendQueue();
  // 2) Submitting from Composer queues cleanly instead of dispatching prematurely
  const queued = await commitComposerDraft({ candidate: fanInCandidate, mode: 'save-and-execute' });
  assert.equal(queued.dispatched, true);
  assert.equal(queued.branchStatus, 'waiting', 'fan-in draft with running source must queue as waiting');
  assert.equal(submittedPrompts.length, 0, 'queued fan-in draft must NOT dispatch while source B is still running');

  // Complete source B -> fan-in draft must auto-dispatch with both A and latest B results
  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.id === 'src-running'
      ? { ...node, data: { ...node.data, dshTurnState: 'completed', response: '来源 B 刚完成的新结论' } }
      : node),
  }));

  await waitFor(() => submittedPrompts.length === 1);
  assert.match(submittedPrompts[0], /来源 A 最终结论/);
  assert.match(submittedPrompts[0], /来源 B 刚完成的新结论/);
  assert.match(submittedPrompts[0], /综合来源 A 与运行中来源 B 的最终结果/);

  // 3) Second fan-in draft whose running source fails -> reverts to editable draft preserving handwritten text
  const fanInFailCandidate = prepareCanvasDraft({
    projectId,
    requestId: 'fanin-fail',
    intent: 'fan-in',
    sourceNodeIds: ['src-ready', 'src-will-fail'],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: '2026-11-29T12:05:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-fanin-1' },
    researchGoal: {
      text: '保留手写合并问题：来源 C 失败后必须完整留存',
      maxCalls: 6,
      deadlineMs: 60_000,
    },
  });
  fanInFailCandidate.branchDraftText = '保留手写合并问题：来源 C 失败后必须完整留存';
  const failQueued = await commitComposerDraft({ candidate: fanInFailCandidate, mode: 'save-and-execute' });
  assert.equal(failQueued.branchStatus, 'waiting');

  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.id === 'src-will-fail'
      ? { ...node, data: { ...node.data, dshTurnState: 'error', dshTurnError: 'upstream timeout' } }
      : node),
  }));

  await waitFor(() => {
    const node = useWorkbench.getState().nodes.find((n) => n.id === 'fanin-fail');
    return node?.data.questionDraft?.branchSendIntent === undefined
      && Boolean(node?.data.questionDraft?.queueRevertReason);
  });
  const revertedFail = useWorkbench.getState().nodes.find((n) => n.id === 'fanin-fail')!;
  assert.equal(revertedFail.data.questionDraft?.branchDraftText, '保留手写合并问题：来源 C 失败后必须完整留存');
  assert.match(revertedFail.data.questionDraft?.queueRevertReason ?? '', /失败/);
  assert.equal(submittedPrompts.length, 1, 'failed source must never trigger dispatch');
});


