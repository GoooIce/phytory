import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { useWorkbench } from '../store.ts';
import { emptyHistory } from './history.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { listCanvasExecutions } from './canvas-execution-store.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { isBranchReferenceEdge, openFanInDraft, removeBranchReference } from './canvas-branch-references.ts';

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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

afterEach(() => {
  for (const toast of useWorkbench.getState().toasts) {
    useWorkbench.getState().dismissToast(toast.id);
  }
});

beforeEach(() => {
  database.clear();
  local.clear();
  useWorkbench.setState({
    ready: true,
    readOnly: false,
    source: 'project',
    projectId: 'proj-delete-test',
    projectName: 'Delete test',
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

test('ordinary node & edge deletes are zero-modal, emit undoable 6-8s Toast with pause/resume, and restore in 1 step', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const graph = decodeGraph({
    nodes: [
      { id: 'n-1', data: { question: 'Q1', response: 'A1', dshTurnState: 'completed' } },
      { id: 'n-2', data: { question: 'Q2', response: 'A2', dshTurnState: 'completed' } },
      { id: 'n-3', data: { question: 'Q3', dshTurnState: 'draft' } },
    ],
    edges: [
      { id: 'e-12', source: 'n-1', target: 'n-2' },
      { id: 'e-23', source: 'n-2', target: 'n-3' },
    ],
  })!;
  useWorkbench.setState({
    nodes: graph.nodes,
    edges: graph.edges,
    selectedIds: ['n-1', 'n-2'],
    selectedId: 'n-2',
  });

  // Multi-select ordinary delete: zero modal, immediate delete, undoable toast (6-8s)
  useWorkbench.getState().deleteSelection();
  assert.equal(useWorkbench.getState().deleteBoundaryConfirm, null);
  assert.deepEqual(useWorkbench.getState().nodes.map((n) => n.id), ['n-3']);
  assert.deepEqual(useWorkbench.getState().edges, []);
  const toast = useWorkbench.getState().toasts[0];
  assert.ok(toast, 'expected undoable toast');
  assert.equal(toast.undoable, true);
  assert.ok(toast.durationMs >= 6000 && toast.durationMs <= 8000, `expected 6-8s duration, got ${toast.durationMs}`);

  // Pausing toast (hover / focus) prevents dismissal even past 20s
  t.mock.timers.tick(2000);
  useWorkbench.getState().pauseToast(toast.id);
  t.mock.timers.tick(20000);
  assert.equal(useWorkbench.getState().toasts.length, 1, 'paused toast must stay visible');

  // Resuming toast dismisses after remaining time
  useWorkbench.getState().resumeToast(toast.id);
  t.mock.timers.tick(toast.durationMs);
  assert.equal(useWorkbench.getState().toasts.length, 0, 'resumed toast auto-dismisses');

  // Undo restores all deleted nodes and connected edges in 1 step
  useWorkbench.getState().undo();
  assert.deepEqual(useWorkbench.getState().nodes.map((n) => n.id), ['n-1', 'n-2', 'n-3']);
  assert.deepEqual(useWorkbench.getState().edges.map((e) => e.id), ['e-12', 'e-23']);

  // Edge delete: zero modal + undoable toast + triggerToastUndo restores edge
  useWorkbench.setState({ selectedIds: [], selectedId: null, selectedEdgeId: 'e-12' });
  useWorkbench.getState().deleteSelection();
  assert.equal(useWorkbench.getState().deleteBoundaryConfirm, null);
  assert.deepEqual(useWorkbench.getState().edges.map((e) => e.id), ['e-23']);
  const edgeToast = useWorkbench.getState().toasts[0];
  assert.equal(edgeToast?.undoable, true);
  useWorkbench.getState().triggerToastUndo(edgeToast.id);
  assert.deepEqual(useWorkbench.getState().edges.map((e) => e.id), ['e-12', 'e-23']);
  assert.equal(useWorkbench.getState().toasts.length, 0);
});

test('mixed ordinary + native dsh running delete merges into single boundary confirm, stops host, emits status-only toast, and undo restores static cancelled state without restarting host', async () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'n-done', data: { question: 'Done', response: 'Answer', dshTurnState: 'completed' } },
      { id: 'n-run', data: { question: 'Running turn', dshTurnState: 'running', dshSessionId: 'sess-run-1', canvasAnswerLive: true } },
      { id: 'n-other', data: { question: 'Other', dshTurnState: 'draft' } },
    ],
    edges: [
      { id: 'e-dr', source: 'n-done', target: 'n-run' },
      { id: 'e-ro', source: 'n-run', target: 'n-other' },
    ],
  })!;
  useWorkbench.setState({
    nodes: graph.nodes,
    edges: graph.edges,
    selectedIds: ['n-done', 'n-run'],
    selectedId: 'n-run',
  });

  const cancelStarted = deferred<void>();
  const allowCancel = deferred<void>();
  const cancelCalls: string[] = [];
  let createCalls = 0;
  let observeCalls = 0;

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          cancel: async (sessionId: string) => {
            cancelCalls.push(sessionId);
            cancelStarted.resolve();
            await allowCancel.promise;
            return { ok: true };
          },
          create: async () => { createCalls++; return 'unexpected'; },
          observe: async () => { observeCalls++; throw new Error('unexpected observe'); },
        },
      },
    },
  });

  // Request delete -> single merged boundary confirmation, nothing deleted or stopped yet
  useWorkbench.getState().deleteSelection();
  const pending = useWorkbench.getState().deleteBoundaryConfirm;
  assert.ok(pending, 'expected merged boundary confirmation');
  assert.equal(pending.runningCount, 1);
  assert.equal(pending.totalCount, 2);
  assert.deepEqual(pending.runningIds, ['n-run']);
  assert.equal(pending.stopping, false);
  assert.equal(cancelCalls.length, 0);
  assert.equal(useWorkbench.getState().nodes.length, 3);

  // Cancel keeps everything untouched
  useWorkbench.getState().cancelDeleteBoundary();
  assert.equal(useWorkbench.getState().deleteBoundaryConfirm, null);
  assert.equal(cancelCalls.length, 0);
  assert.equal(useWorkbench.getState().nodes.length, 3);

  // Re-trigger and confirm -> stopping feedback first, then host stop, then remove + status-only toast
  useWorkbench.getState().deleteSelection();
  const commitPromise = useWorkbench.getState().confirmDeleteBoundary();
  await cancelStarted.promise;
  assert.equal(useWorkbench.getState().deleteBoundaryConfirm?.stopping, true, 'must show stopping feedback before removal');
  assert.equal(useWorkbench.getState().nodes.length, 3, 'nodes remain until host stop completes');
  assert.deepEqual(cancelCalls, ['sess-run-1']);

  allowCancel.resolve();
  await commitPromise;

  assert.equal(useWorkbench.getState().deleteBoundaryConfirm, null);
  assert.deepEqual(useWorkbench.getState().nodes.map((n) => n.id), ['n-other']);
  assert.deepEqual(useWorkbench.getState().edges, []);
  const statusToast = useWorkbench.getState().toasts[0];
  assert.ok(statusToast, 'expected status-only toast after stop+delete');
  assert.equal(statusToast.undoable, false);

  // Cmd+Z undo restores static cancelled state and NEVER calls host create/observe
  useWorkbench.getState().undo();
  const restoredRun = useWorkbench.getState().nodes.find((n) => n.id === 'n-run');
  const restoredDone = useWorkbench.getState().nodes.find((n) => n.id === 'n-done');
  assert.ok(restoredDone, 'ordinary node restored');
  assert.ok(restoredRun, 'stopped node restored as static history');
  assert.equal(restoredRun.data.dshTurnState, 'cancelled');
  assert.equal(restoredRun.data.canvasAnswerLive, false);
  assert.equal(createCalls, 0);
  assert.equal(observeCalls, 0);

  // Verify cancelled state survives encode/decode round-trip
  const roundTripped = decodeGraph(encodeGraph({
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
  }, graph))!;
  assert.equal(roundTripped.nodes.find((n) => n.id === 'n-run')?.data.dshTurnState, 'cancelled');
});

test('host stop failure during boundary confirmation keeps nodes intact and reports error toast', async () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'n-run', data: { question: 'Running', dshTurnState: 'running', dshSessionId: 'sess-fail' } },
    ],
    edges: [],
  })!;
  useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges, selectedIds: ['n-run'], selectedId: 'n-run' });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          cancel: async () => ({ ok: false, error: '宿主连接断开' }),
        },
      },
    },
  });

  useWorkbench.getState().deleteSelection();
  assert.ok(useWorkbench.getState().deleteBoundaryConfirm);
  await useWorkbench.getState().confirmDeleteBoundary();

  assert.equal(useWorkbench.getState().deleteBoundaryConfirm, null);
  assert.equal(useWorkbench.getState().nodes.length, 1, 'node must remain when host stop fails');
  assert.equal(useWorkbench.getState().toasts[0]?.kind, 'error');
  assert.match(useWorkbench.getState().toasts[0]?.text ?? '', /宿主连接断开/);
});

test('mixed ordinary + active managed opportunity task merges into single boundary confirm and stops safely on confirm', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const projectId = await createWorkbenchProject('Mixed opportunity delete');
  useWorkbench.setState({
    source: 'project',
    projectId,
    projectName: 'Mixed opportunity delete',
    nodes: [],
    edges: [],
  });
  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'n-opp',
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    now: '2026-11-29T00:00:00Z',
    researchGoal: { text: '研究目标', sourceUrl: 'https://example.org/method', protocol: 'research-opportunity.v1', maxCalls: 12, deadlineMs: 180000 },
  });
  saveCanvasQuestionDraft(draft);
  const decoded = decodeGraph({
    nodes: [
      { id: 'n-opp', data: { question: draft.question, questionDraft: draft } },
      { id: 'n-ordinary', data: { question: 'Ordinary note', response: 'Done', dshTurnState: 'completed' } },
    ],
    edges: [],
  })!;
  const saved = { source: 'project' as const, projectId, projectName: 'Mixed opportunity delete', nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(saved, decoded);
  useWorkbench.setState({
    ...saved,
    ready: true,
    readOnly: false,
  });

  const cancelling = deferred<void>();
  const allowCancel = deferred<void>();
  t.after(() => allowCancel.resolve());
  let cancelled = false;
  let cancelCalls = 0;
  let createCalls = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = String(input);
    if (path.endsWith('/cancel')) {
      cancelCalls++;
      cancelling.resolve();
      await allowCancel.promise;
      cancelled = true;
    }
    if (path.includes('research-tasks')) {
      const receipt = listCanvasExecutions().find((item) => item.nodeId === 'n-opp')!;
      return Response.json({
        taskId: receipt.task!.taskId,
        sessionId: 'sess-opp-mixed',
        requestId: 'rpc-opp-mixed',
        status: cancelled ? 'cancelled' : 'active',
      });
    }
    return new Response([
      { type: 'session', id: 'sess-opp-mixed' },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'u', source: { kind: 'user', rpcId: 'rpc-opp-mixed' }, content: [{ type: 'text', text: draft.contextText }] } },
    ].map((ev) => JSON.stringify(ev)).join('\n'));
  };
  t.after(() => { globalThis.fetch = oldFetch; });

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => { createCalls++; return 'sess-opp-mixed'; },
          observe: async () => ({
            release() {},
            answerApproval: async () => {},
            submit: async (_text: string, beforePrompt: (id: string) => Promise<void>) => {
              await beforePrompt('rpc-opp-mixed');
              return { accepted: true };
            },
          }),
        },
      },
    },
  });

  await dispatchCanvasRequest('n-opp', draft.contextText);
  assert.equal(createCalls, 1);

  useWorkbench.getState().deleteNodes(['n-opp', 'n-ordinary']);
  const pending = useWorkbench.getState().deleteBoundaryConfirm;
  assert.ok(pending);
  assert.equal(pending.runningCount, 1);
  assert.equal(pending.totalCount, 2);
  assert.equal(cancelCalls, 0);

  const commit = useWorkbench.getState().confirmDeleteBoundary();
  await cancelling.promise;
  assert.equal(useWorkbench.getState().deleteBoundaryConfirm?.stopping, true);
  allowCancel.resolve();
  await commit;

  assert.equal(cancelCalls, 1);
  assert.equal(useWorkbench.getState().nodes.length, 0);
  assert.equal(useWorkbench.getState().toasts[0]?.undoable, false);

  // Undo never restarts host tasks
  useWorkbench.getState().undo();
  assert.equal(createCalls, 1);
  assert.ok(useWorkbench.getState().nodes.some((n) => n.id === 'n-ordinary'));
});

test('Finding 5: deleting a pending branch-reference edge records history atomically, emits undoable Toast, and undo restores both edge and draft sourceNodeIds', async () => {
  const projectId = await createWorkbenchProject('分支引用连线撤销删除');
  const decoded = decodeGraph({
    nodes: [
      { id: 'src-1', position: { x: 80, y: 80 }, data: { kind: 'thought', question: '来源 1', response: '回答 1' } },
      { id: 'src-2', position: { x: 80, y: 320 }, data: { kind: 'note', question: '来源 2 便签' } },
    ],
    edges: [],
  })!;
  const saved = {
    source: 'project' as const,
    projectId,
    projectName: '分支引用连线撤销删除',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(saved, decoded);
  useWorkbench.setState({
    ...saved,
    ready: true,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    history: emptyHistory(),
    toasts: [],
  });

  const draftId = openFanInDraft(['src-1', 'src-2']);
  useWorkbench.setState({ history: emptyHistory(), toasts: [] });

  const edge = useWorkbench.getState().edges.find((e) => e.target === draftId && e.source === 'src-2')!;
  assert.ok(edge);
  assert.equal(isBranchReferenceEdge(edge, useWorkbench.getState().nodes), true);

  removeBranchReference(edge.target, edge.source);

  const afterRemove = useWorkbench.getState();
  assert.equal(afterRemove.edges.some((e) => e.target === draftId && e.source === 'src-2'), false);
  assert.deepEqual(afterRemove.nodes.find((n) => n.id === draftId)?.data.questionDraft?.sourceNodeIds, ['src-1']);
  assert.equal(afterRemove.history.undoStack.length, 1, 'history must record atomically in one step');
  assert.equal(afterRemove.toasts.length, 1, 'deleting branch-reference edge must emit Toast');
  assert.equal(afterRemove.toasts[0].text, '已删除 1 条连线');
  assert.equal(afterRemove.toasts[0].undoable, true);

  // Undo restores both the removed edge and the draft's sourceNodeIds
  useWorkbench.getState().undo();
  const afterUndo = useWorkbench.getState();
  assert.equal(afterUndo.edges.some((e) => e.target === draftId && e.source === 'src-2'), true, 'undo must restore deleted branch-reference edge');
  assert.deepEqual(afterUndo.nodes.find((n) => n.id === draftId)?.data.questionDraft?.sourceNodeIds, ['src-1', 'src-2']);
});
