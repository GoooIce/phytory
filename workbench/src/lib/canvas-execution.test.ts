import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { clearActiveProject, createWorkbenchProject, deleteWorkbenchProject, loadProjectById, readProjectCatalog,
  renameWorkbenchProject, saveWorkbenchGraph, setActiveProject, setWorkbenchProjectArchived } from './graph-storage.ts';
import { PROJECTS_KEY, PROJECT_KEY_PREFIX, decodeGraph } from './model.ts';
import { readSessionAssociations, referenceCanvasSession, subscribeSessionAssociations } from './session-associations.ts';
import { rememberCanvasCardSize, updateCanvasProject, useWorkbench } from '../store.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { dispatchCanvasRequest, executionKey, refreshCanvasExecution, repairCanvasSessionAssociation,
  startCanvasExecutions, useCanvasExecutions } from './canvas-execution.ts';
import { journalCanvasExecution, listCanvasExecutions, persistCanvasExecution } from './canvas-execution-store.ts';
import { readSidebarSessionAssociations, subscribeSidebarSessionAssociations } from './sidebar-bridge.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { CanvasHostSnapshot } from './host-bridge.ts';
import { branchParentWaiting } from './canvas-branch-lifecycle.ts';

// IndexedDB/localStorage are the persistence system boundary. Real storage,
// graph codecs, store actions and the execution coordinator run above it.
const database = new Map<IDBValidKey, unknown>();
const local = new Map<string, string>();
let deniedRead = false;
let deniedWrite = false;
let deniedCatalogWrite = false;
let deniedAssociationWrite = false;
let deniedAssociationRead = false;
let deniedDelete = false;
let deniedAssociationRequest = false;
let deniedRecordedReceipt = false;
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
              if (deniedWrite || deniedCatalogWrite && key === PROJECTS_KEY) { aborted = true; return; }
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
    if (deniedAssociationRead && key.includes('session-associations')) throw new Error('association read denied');
    return local.get(key) ?? null;
  },
  setItem: (key: string, value: string) => {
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
  deniedCatalogWrite = false;
  deniedDelete = false;
  deniedAssociationRequest = false;
  deniedRecordedReceipt = false;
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function waitForCondition(predicate: () => boolean, label: string) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`timed out: ${label}`);
}

async function savedRequest(name: string, nodeId: string) {
  const projectId = await createWorkbenchProject(name);
  const draft = prepareCanvasDraft({ projectId, requestId: nodeId, intent: 'root', sourceNodeIds: [], nodes: [], edges: [],
    composition: { mode: 'pair', src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' },
      condition: 'ln', direction: 'both', datasetVersion: 'frozen' }, now: '2026-11-07T00:00:00Z' });
  const decoded = decodeGraph({ nodes: [{ id: nodeId, data: { question: draft.question, questionDraft: draft } }], edges: [] })!;
  const graph = { source: 'project' as const, projectId, projectName: name, nodes: decoded.nodes, edges: decoded.edges };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, projectRecovery: null, switchingProject: false });
  return { projectId, nodeId, draft };
}

test('原生增量按已归属回合投影，父轮结束前不可发送，最终日志覆盖片段', async t => {
  const origin = await savedRequest('实时回答', 'live-request');
  const blocker = decodeGraph({ nodes: [{ id: 'live-blocker', position: { x: 480, y: 0 }, data: { question: '正在编辑的另一条草稿' } }] })!.nodes[0];
  rememberCanvasCardSize(blocker.data, { width: 408, height: 480 });
  useWorkbench.setState(state => ({ nodes: [...state.nodes, blocker], dirty: true, revision: state.revision + 1 }));
  const events: Array<Record<string, unknown>> = [
    { type: 'session', id: 'live-session' }, { type: 'turn/start', seq: 1, data: { turn: 3 } },
    { type: 'user/message', seq: 2, data: { id: 'live-user', source: { kind: 'user', rpcId: 'live-rpc' }, content: '真实问题' } },
  ];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(events.map(event => JSON.stringify(event)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });
  let notify!: (snapshot: CanvasHostSnapshot) => void;
  let releases = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => 'live-session',
    observe: async (id: string, listener: (snapshot: CanvasHostSnapshot) => void) => {
      assert.equal(id, 'live-session');
      notify = listener;
      return { release() { releases += 1; }, submit: async (_text: string, before: (id: string) => Promise<void>) => {
        await before('live-rpc'); return { accepted: true };
      } };
    },
  } } } });
  await dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
  notify({ openState: 'open', running: true, removed: false, error: null, interaction: null,
    liveAnswers: [{ sessionId: 'live-session', turn: 3, step: 1, attemptId: 'native-attempt', text: '真实首段' }] });
  await waitForCondition(() => useWorkbench.getState().nodes.some(node => node.data.response === '真实首段'), '实时首段');
  let state = useWorkbench.getState();
  const answer = state.nodes.find(node => node.data.response === '真实首段')!;
  assert.ok(answer.position.x >= blocker.position.x + 408 || answer.position.x + 408 <= blocker.position.x
    || answer.position.y >= blocker.position.y + 480 || answer.position.y + 220 <= blocker.position.y,
  '原生投影使用实测尺寸，不能挡住另一张草稿');
  assert.deepEqual(state.nodes.find(node => node.id === blocker.id)!.position, blocker.position);
  assert.equal(answer.data.canvasAnswer?.requestId, 'live-rpc');
  assert.equal(answer.data.canvasAnswer?.userMessageId, 'live-user');
  const child = prepareCanvasDraft({ projectId: origin.projectId, requestId: 'live-child', intent: 'branch', sourceNodeIds: [answer.id],
    nodes: state.nodes, edges: state.edges, now: 'today', composition: origin.draft.composition });
  assert.equal(branchParentWaiting(child, state.nodes), true);
  events.push({ type: 'assistant/message', seq: 3, data: { turn: 3, step: 1, message: { id: 'native-final', content: '真实首段与最终段' } } },
    { type: 'turn/end', seq: 4, data: { turn: 3, reason: { kind: 'completed' } } });
  await refreshCanvasExecution(origin.projectId, origin.nodeId);
  await waitForCondition(() => useWorkbench.getState().nodes.find(node => node.id === answer.id)?.data.response === '真实首段与最终段', '日志定稿');
  state = useWorkbench.getState();
  assert.equal(branchParentWaiting(child, state.nodes), false);
  assert.equal(state.nodes.filter(node => node.data.canvasAnswer?.requestId === 'live-rpc').length, 1);
  await waitForCondition(() => releases > 0, '原生会话观察器完成释放');
  assert.equal(releases, 1, '确切会话观察器只释放一次');
});

test('单步本地研究允许保存未定版本的目标，执行前必须采用冻结版本', async () => {
  const origin = await savedRequest('离线研究目标', 'single-step-version');
  const researchGoal = { text: '比较同一配对的观测记录', maxCalls: 12, deadlineMs: 180000 };
  let creates = 0;
  const submissions: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'native-single-step'; },
    observe: async () => ({ release() {}, submit: async (text: string) => {
      submissions.push(text);
      return { accepted: false, rejected: true };
    } }),
  } } } });
  for (const datasetVersion of [null, '', '   ', 'not_recorded']) {
    const draft = prepareCanvasDraft({ ...origin.draft, composition: { ...origin.draft.composition, datasetVersion },
      researchGoal, nodes: [], edges: [], now: 'today' });
    saveCanvasQuestionDraft(draft);
    assert.equal(useWorkbench.getState().nodes.find(node => node.id === origin.nodeId)?.data.questionDraft?.researchGoal?.text, researchGoal.text);
    await assert.rejects(dispatchCanvasRequest(origin.nodeId, draft.contextText, draft), /执行前需要确定数据版本/);
  }
  assert.equal(creates, 0);
  assert.deepEqual(submissions, []);
  assert.deepEqual(listCanvasExecutions(), []);
  const pinned = prepareCanvasDraft({ ...origin.draft, researchGoal, nodes: [], edges: [], now: 'today' });
  saveCanvasQuestionDraft(pinned);
  await dispatchCanvasRequest(origin.nodeId, pinned.contextText, pinned);
  assert.equal(creates, 1);
  assert.deepEqual(submissions, [pinned.contextText]);
  assert.match(submissions[0], /\[dataset frozen/);
});

test('确认后变更了预算，即使完整执行文本相同也须重新授权', async () => {
  const origin = await savedRequest('核对同一份预算', 'single-step-budget');
  const researchGoal = { text: '核对来源', maxCalls: 12, deadlineMs: 180000 };
  const confirmed = prepareCanvasDraft({ ...origin.draft, researchGoal, nodes: [], edges: [], now: 'today' });
  saveCanvasQuestionDraft(confirmed);
  const changed = prepareCanvasDraft({ ...confirmed, researchGoal: { ...researchGoal, maxCalls: 15 }, nodes: [], edges: [], now: 'later' });
  saveCanvasQuestionDraft(changed);
  assert.equal(changed.contextText, confirmed.contextText);
  await assert.rejects(dispatchCanvasRequest(origin.nodeId, confirmed.contextText, confirmed), /预算已变化/);
  assert.deepEqual(listCanvasExecutions(), []);
});

test('a late execution receipt cannot overwrite a recycled request id through the persisted project writer', async () => {
  const owner = await savedRequest('Recycled id', 'recycled');
  const recycled = decodeGraph({ nodes: [{ id: 'recycled', data: { question: 'Unrelated replacement', untouched: 'KEEP' } }], edges: [] })!;
  await updateCanvasProject(owner.projectId, graph => ({ ...graph, nodes: [], edges: [] }));
  await updateCanvasProject(owner.projectId, graph => ({ ...graph, nodes: recycled.nodes, edges: [] }));
  const execution: CanvasExecution = { version: 1, projectId: owner.projectId, nodeId: owner.nodeId, attemptId: 'old-attempt',
    startedAt: 'today', delivery: 'accepted', observation: 'running', sessionId: 'old-session', requestId: 'old-rpc',
    task: { taskId: 'old-attempt', protocol: 'investigation.v1', maxCalls: 12, deadlineMs: 180000 } };
  assert.equal(await persistCanvasExecution(execution), false);
  const after = await loadProjectById(owner.projectId);
  assert.equal(after.graph.nodes[0].data.canvasExecution, undefined);
  assert.equal(after.graph.nodes[0].data.question, 'Unrelated replacement');
});

test('associated sessions retain renamed/archive/deleted canvas metadata after graph deletion and reload', async () => {
  const projectId = await createWorkbenchProject('Origin');
  referenceCanvasSession(projectId, 'Origin', 'native-retained');
  await renameWorkbenchProject(projectId, 'Renamed');
  assert.equal((await readSidebarSessionAssociations())[0].projectName, 'Renamed');
  await setWorkbenchProjectArchived(projectId, true);
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'archived');
  await setWorkbenchProjectArchived(projectId, false);
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'active');
  await deleteWorkbenchProject(projectId);
  const reloaded = await import(`./sidebar-bridge.ts?deleted=${Date.now()}`);
  const retained = (await reloaded.readSidebarSessionAssociations())[0];
  assert.equal(retained.projectName, 'Renamed');
  assert.equal(retained.lifecycle, 'deleted');
  assert.equal((await loadProjectById(projectId)).recovery, 'missing');
  assert.deepEqual((await readProjectCatalog()).projects, []);
});

test('strict catalog reads distinguish unavailable storage from an empty catalog without changing associations', async () => {
  const projectId = await createWorkbenchProject('Origin');
  referenceCanvasSession(projectId, 'Origin', 'native-retained');
  deniedRead = true;
  await assert.rejects(readProjectCatalog({ strict: true }), /read denied/);
  assert.deepEqual((await readProjectCatalog()).projects, [], 'existing tolerant callers keep their fallback');
  await assert.rejects(readSidebarSessionAssociations(), /read denied/);
  deniedRead = false;
  database.set(PROJECTS_KEY, { unexpected: true });
  await assert.rejects(readProjectCatalog({ strict: true }), /无法解码/);
  database.delete(PROJECTS_KEY);
  assert.deepEqual(await readProjectCatalog({ strict: true }), { activeId: null, activeName: null, projects: [], lifecycleProjects: [] });
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'unknown', 'catalog absence alone never writes a deletion');
});

test('new direct dispatch durably links the captured origin before submit despite switching canvases during create', async () => {
  const origin = await savedRequest('Origin canvas', 'question-origin');
  const creating = deferred<void>();
  const session = deferred<string>();
  const submissions: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: () => { creating.resolve(); return session.promise; },
    observe: async (sessionId: string) => ({
      release() {}, answerApproval: async () => {},
      submit: async () => {
        const receipt = useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)].execution;
        assert.deepEqual(readSessionAssociations(), [{ projectId: origin.projectId, projectName: 'Origin canvas',
          sessionId, source: 'execution', nodeId: origin.nodeId,
          attemptId: receipt.attemptId, startedAt: receipt.startedAt }]);
        submissions.push(sessionId);
        return { accepted: false, rejected: true };
      },
    }),
  } } } });
  const dispatch = dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
  await creating.promise;
  const other = await savedRequest('Other canvas', 'question-other');
  session.resolve('native-origin-session');
  await dispatch;
  assert.deepEqual(submissions, ['native-origin-session']);
  assert.equal(useWorkbench.getState().projectId, other.projectId);
  const reloaded = await import(`./session-associations.ts?dispatch=${Date.now()}`);
  assert.equal(reloaded.readSessionAssociations()[0].projectId, origin.projectId);
  assert.equal(reloaded.readSessionAssociations().length, 1);
});

test('association write failure retains the exact newly created session and recovery never creates or resubmits it', async () => {
  const origin = await savedRequest('Origin', 'question-storage-failure');
  let creates = 0;
  let submissions = 0;
  const observed: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'native-unsent'; },
    observe: async (sessionId: string) => {
      observed.push(sessionId);
      return { release() {}, answerApproval: async () => {}, submit: async () => { submissions++; return { accepted: true }; } };
    },
  } } } });
  deniedAssociationWrite = true;
  const durableAtLink: CanvasExecution[][] = [];
  associationWriteReceipt = receipts => durableAtLink.push(receipts);
  await dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
  const failed = useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)].execution;
  assert.equal(failed.sessionId, 'native-unsent');
  assert.match(failed.error!, /association write denied/);
  assert.equal(failed.delivery, 'unknown');
  assert.equal(listCanvasExecutions()[0].sessionId, 'native-unsent');
  assert.equal(durableAtLink[0][0].sessionId, 'native-unsent', 'exact newly created receipt precedes the first link write');
  assert.equal(durableAtLink[0][0].associationIntent?.state, 'pending');
  assert.deepEqual(listCanvasExecutions()[0].associationIntent, { version: 1, projectName: 'Origin', state: 'pending' });
  const pending = (await readSidebarSessionAssociations())[0];
  assert.equal(pending.sessionId, 'native-unsent');
  assert.equal(pending.associationState, 'pending');
  assert.deepEqual(pending.repairIdentity, { version: 1, projectId: origin.projectId, nodeId: origin.nodeId,
    attemptId: failed.attemptId, sessionId: 'native-unsent' });
  deniedAssociationWrite = false;
  deniedRecordedReceipt = true;
  await assert.rejects(repairCanvasSessionAssociation(pending.repairIdentity!), /receipt acknowledgement denied/);
  assert.equal((await readSidebarSessionAssociations())[0].associationState, 'pending');
  deniedRecordedReceipt = false;
  await refreshCanvasExecution(origin.projectId, origin.nodeId);
  await assert.rejects(dispatchCanvasRequest(origin.nodeId, origin.draft.contextText), /已有执行记录/);
  assert.equal(creates, 1);
  assert.equal(submissions, 0);
  assert.deepEqual(observed, ['native-unsent']);
  assert.equal(readSessionAssociations()[0].sessionId, 'native-unsent');
  assert.equal((await readSidebarSessionAssociations())[0].associationState, 'recorded');
  assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'recorded');
  local.delete('phytory.session-associations.v1');
  await refreshCanvasExecution(origin.projectId, origin.nodeId);
  assert.deepEqual(readSessionAssociations(), [], 'recorded markers do not authorize backfilling lost links');
});

test('failed request enrichment remains pending across reload and exact repair never creates or sends a prompt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const origin = await savedRequest('Captured origin', 'question-request-link-failure');
  let creates = 0;
  let prompts = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ type: 'session', id: 'native-request-failure' }));
  t.after(() => { globalThis.fetch = oldFetch; });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'native-request-failure'; },
    observe: async () => ({ release() {}, answerApproval: async () => {},
      submit: async (_text: string, beforePrompt: (id: string) => Promise<void>) => {
        await beforePrompt('rpc-retained');
        prompts++;
        return { accepted: true };
      } }),
  } } } });
  const durableAtLink: CanvasExecution[][] = [];
  associationWriteReceipt = receipts => durableAtLink.push(receipts);
  deniedAssociationRequest = true;
  await dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
  const failed = useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)].execution;
  assert.match(failed.error!, /request association write denied/);
  assert.equal(prompts, 0);
  assert.equal(durableAtLink[1][0].requestId, 'rpc-retained');
  assert.equal(durableAtLink[1][0].associationIntent?.state, 'pending');
  const partialLink = readSessionAssociations()[0];
  assert.equal(partialLink.source === 'execution' && partialLink.requestId, undefined);
  const reloaded = await import(`./sidebar-bridge.ts?pending-request=${Date.now()}`);
  const pending = (await reloaded.readSidebarSessionAssociations())[0];
  assert.equal(pending.associationState, 'pending');
  assert.equal(pending.repairIdentity!.requestId, 'rpc-retained');
  const originalIdentity = pending.repairIdentity!;
  deniedAssociationRequest = false;
  await assert.rejects(repairCanvasSessionAssociation({ ...originalIdentity, requestId: 'other-request' }), /身份已变化/);
  await assert.rejects(repairCanvasSessionAssociation({ ...originalIdentity, attemptId: 'other-attempt' }), /身份已变化/);
  for (const state of [{ readOnly: true }, { source: 'share' as const }, { source: 'corpus' as const }, { switchingProject: true }]) {
    useWorkbench.setState({ source: 'project', readOnly: false, switchingProject: false, ...state });
    await assert.rejects(repairCanvasSessionAssociation(originalIdentity), /可编辑画布/);
  }
  useWorkbench.setState({ source: 'project', readOnly: false, switchingProject: false });
  await repairCanvasSessionAssociation(originalIdentity);
  const repaired = (await readSidebarSessionAssociations())[0];
  assert.equal(repaired.associationState, 'recorded');
  assert.equal(repaired.source === 'execution' && repaired.requestId, 'rpc-retained');
  assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'recorded');
  assert.equal(useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)].execution.error, failed.error);
  assert.equal((await loadProjectById(origin.projectId)).graph.nodes[0].data.canvasExecution?.error, failed.error);
  await refreshCanvasExecution(origin.projectId, origin.nodeId);
  assert.equal(creates, 1);
  assert.equal(prompts, 0);
  local.delete('phytory.session-associations.v1');
  await assert.rejects(repairCanvasSessionAssociation(originalIdentity), /已经记录/);
  assert.deepEqual(await readSidebarSessionAssociations(), [], 'a recorded marker cannot restore a subsequently removed store');
});

for (const stage of ['session', 'request'] as const) {
  test(`concurrent ${stage} association repair during a gated dispatch save preserves the one confirmed prompt`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const origin = await savedRequest('Concurrent origin', `question-concurrent-${stage}`);
    const entered = deferred<void>();
    const release = deferred<void>();
    t.after(() => release.resolve());
    let gated = false;
    beforeDatabaseCommit = writes => {
      const raw = writes.get(PROJECT_KEY_PREFIX + origin.projectId) as { state?: { nodes?: Array<{ data?: { canvasExecution?: CanvasExecution } }> } } | undefined;
      const execution = raw?.state?.nodes?.find(node => node.data?.canvasExecution?.nodeId === origin.nodeId)?.data?.canvasExecution;
      if (!gated && execution?.sessionId && execution.associationIntent?.state === 'pending'
        && (stage === 'request' ? execution.requestId !== undefined : execution.requestId === undefined)) {
        gated = true;
        entered.resolve();
        return release.promise;
      }
      return undefined;
    };
    let creates = 0;
    const prompts: string[] = [];
    const oldFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ type: 'session', id: `native-concurrent-${stage}` }));
    t.after(() => { globalThis.fetch = oldFetch; });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
      create: async () => { creates++; return `native-concurrent-${stage}`; },
      observe: async () => ({ release() {}, answerApproval: async () => {},
        submit: async (text: string, beforePrompt: (id: string) => Promise<void>) => {
          await beforePrompt(`rpc-concurrent-${stage}`);
          prompts.push(text);
          return { accepted: true };
        } }),
    } } } });
    const dispatch = dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
    await entered.promise;
    const pending = listCanvasExecutions()[0];
    const identity = { version: 1 as const, projectId: origin.projectId, nodeId: origin.nodeId,
      attemptId: pending.attemptId, sessionId: pending.sessionId!, ...(pending.requestId ? { requestId: pending.requestId } : {}) };
    const repair = stage === 'session' ? refreshCanvasExecution(origin.projectId, origin.nodeId) : repairCanvasSessionAssociation(identity);
    // Recovery has acknowledged the exact link while dispatch still waits on
    // its earlier graph save. This is the rereview's actual interleaving.
    assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'recorded');
    let duplicateWrites = 0;
    associationWriteReceipt = () => { duplicateWrites++; };
    const duplicate = repairCanvasSessionAssociation(identity);
    assert.equal(duplicateWrites, 0, 'an overlapping repair acknowledges the existing exact link without another write');
    associationWriteReceipt = undefined;
    release.resolve();
    await Promise.all([dispatch, repair, duplicate]);
    assert.deepEqual(prompts, [origin.draft.contextText]);
    assert.equal(creates, 1);
    const complete = listCanvasExecutions()[0];
    assert.equal(complete.requestId, `rpc-concurrent-${stage}`);
    assert.equal(complete.associationIntent?.state, 'recorded');
    const link = readSessionAssociations()[0];
    assert.equal(link.source === 'execution' && link.requestId, `rpc-concurrent-${stage}`);
    await refreshCanvasExecution(origin.projectId, origin.nodeId);
    await assert.rejects(dispatchCanvasRequest(origin.nodeId, origin.draft.contextText), /已有执行记录/);
    assert.equal(prompts.length, 1);
    assert.equal(creates, 1);
    if (stage === 'session') await assert.rejects(repairCanvasSessionAssociation(identity), /身份已变化/);
  });
}

test('dispatch never recreates a removed recorded link when concurrent refresh completed it during a save', async t => {
  const origin = await savedRequest('Removed link', 'question-concurrent-removed-link');
  const entered = deferred<void>();
  const release = deferred<void>();
  t.after(() => release.resolve());
  let gated = false;
  beforeDatabaseCommit = writes => {
    const raw = writes.get(PROJECT_KEY_PREFIX + origin.projectId) as { state?: { nodes?: Array<{ data?: { canvasExecution?: CanvasExecution } }> } } | undefined;
    const execution = raw?.state?.nodes?.find(node => node.data?.canvasExecution?.nodeId === origin.nodeId)?.data?.canvasExecution;
    if (!gated && execution?.sessionId && execution.associationIntent?.state === 'pending') {
      gated = true; entered.resolve(); return release.promise;
    }
    return undefined;
  };
  let creates = 0;
  let prompts = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { creates++; return 'native-removed-recorded-link'; },
    observe: async () => ({ release() {}, answerApproval: async () => {},
      submit: async () => { prompts++; return { accepted: true }; } }),
  } } } });
  const dispatch = dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
  await entered.promise;
  const receipt = listCanvasExecutions()[0];
  const identity = { version: 1 as const, projectId: origin.projectId, nodeId: origin.nodeId,
    attemptId: receipt.attemptId, sessionId: receipt.sessionId! };
  const refresh = refreshCanvasExecution(origin.projectId, origin.nodeId);
  assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'recorded');
  local.delete('phytory.session-associations.v1');
  await assert.rejects(repairCanvasSessionAssociation(identity), /原链接缺失/);
  release.resolve();
  await Promise.all([dispatch, refresh]);
  assert.equal(creates, 1);
  assert.equal(prompts, 0);
  assert.deepEqual(readSessionAssociations(), []);
  assert.equal(listCanvasExecutions()[0].sessionId, 'native-removed-recorded-link');
  assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'recorded');
  assert.match(useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)].execution.error!, /原链接缺失/);
});

for (const projection of ['missing-request', 'deleted-canvas', 'write-denied'] as const) {
  test(`pending association repair acknowledges the journal with a ${projection} graph and never recreates or submits`, async () => {
    const origin = await savedRequest('Repair origin', `question-repair-${projection}`);
    let creates = 0, submissions = 0;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
      create: async () => { creates++; return `native-repair-${projection}`; },
      observe: async () => ({ release() {}, answerApproval: async () => {},
        submit: async () => { submissions++; return { accepted: true }; } }),
    } } } });
    deniedAssociationWrite = true;
    await dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
    const pending = (await readSidebarSessionAssociations()).find(row => row.projectId === origin.projectId)!;
    assert.equal(pending.associationState, 'pending');
    deniedAssociationWrite = false;
    if (projection === 'missing-request') {
      await updateCanvasProject(origin.projectId, graph => ({ ...graph, nodes: [], edges: [] }));
    } else if (projection === 'deleted-canvas') {
      await deleteWorkbenchProject(origin.projectId);
      await savedRequest('Editable recovery target', `recovery-target-${projection}`);
    } else deniedWrite = true;
    await repairCanvasSessionAssociation(pending.repairIdentity!);
    await repairCanvasSessionAssociation(pending.repairIdentity!);
    deniedWrite = false;
    const repaired = (await readSidebarSessionAssociations()).find(row => row.projectId === origin.projectId)!;
    assert.equal(repaired.associationState, 'recorded');
    assert.equal(repaired.sessionId, `native-repair-${projection}`);
    assert.equal(listCanvasExecutions().find(entry => entry.projectId === origin.projectId)?.associationIntent?.state, 'recorded');
    const restored = await loadProjectById(origin.projectId);
    if (projection === 'deleted-canvas') {
      assert.equal(repaired.lifecycle, 'deleted');
      assert.equal(restored.recovery, 'missing');
    } else if (projection === 'missing-request') assert.deepEqual(restored.graph.nodes, []);
    else assert.equal(restored.graph.nodes[0].data.canvasExecution?.associationIntent?.state, 'pending', 'failed projection does not undo a durable acknowledgement');
    assert.equal(creates, 1);
    assert.equal(submissions, 0);
  });
}

test('catalog lifecycle succeeds independently of association storage and failed atomic deletion leaves the canvas intact', async t => {
  const projectId = await createWorkbenchProject('Origin');
  referenceCanvasSession(projectId, 'Origin', 'native-retained');
  const notifications: unknown[] = [];
  const unsubscribe = subscribeSessionAssociations(() => notifications.push(readSessionAssociations()));
  t.after(unsubscribe);
  deniedWrite = true;
  await assert.rejects(renameWorkbenchProject(projectId, 'Should fail'), /IndexedDB unavailable/);
  await assert.rejects(setWorkbenchProjectArchived(projectId, true), /IndexedDB unavailable/);
  await assert.rejects(deleteWorkbenchProject(projectId), /IndexedDB unavailable/);
  assert.deepEqual(notifications, []);
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'active');
  deniedWrite = false;
  deniedAssociationWrite = deniedAssociationRead = true;
  await renameWorkbenchProject(projectId, 'Changed catalog');
  await setWorkbenchProjectArchived(projectId, true);
  deniedAssociationRead = false;
  assert.equal((await readSidebarSessionAssociations())[0].projectName, 'Changed catalog');
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'archived');
  deniedDelete = true;
  await assert.rejects(deleteWorkbenchProject(projectId), /IndexedDB unavailable/);
  assert.equal((await loadProjectById(projectId)).recovery, undefined);
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'archived');
  deniedDelete = false;
  await deleteWorkbenchProject(projectId);
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'deleted');
  assert.deepEqual(notifications, [], 'lifecycle commits no longer depend on association-key writes');
  assert.equal((await loadProjectById(projectId)).recovery, 'missing');
});

for (const writer of ['clear', 'create', 'setActive'] as const) {
  test(`concurrent ${writer} catalog mutation cannot resurrect a deleted canvas or erase its tombstone`, async () => {
    const origin = await createWorkbenchProject('Deleted origin');
    const survivor = await createWorkbenchProject('Survivor');
    await setActiveProject(origin);
    referenceCanvasSession(origin, 'Deleted origin', 'native-retained');
    const raw = database.get(PROJECTS_KEY) as Record<string, unknown>;
    database.set(PROJECTS_KEY, { ...raw, futureCatalog: { keep: ['latest'] } });
    let deleting: Promise<void> | undefined;
    // Queue deletion after the writer has read its catalog, before an old
    // split read/write implementation can enqueue its stale write.
    afterCatalogRead = () => {
      afterCatalogRead = undefined;
      deleting = deleteWorkbenchProject(origin);
    };
    let created: string | undefined;
    if (writer === 'clear') await clearActiveProject();
    else if (writer === 'setActive') await setActiveProject(survivor);
    else created = await createWorkbenchProject('Concurrent new canvas');
    assert.ok(deleting, 'the test crossed the catalog read boundary while the writer was active');
    await deleting;
    const catalog = await readProjectCatalog({ strict: true });
    assert.equal(catalog.projects.some(project => project.id === origin), false);
    assert.equal(catalog.lifecycleProjects.find(project => project.projectId === origin)?.lifecycle, 'deleted');
    assert.equal((await loadProjectById(origin)).recovery, 'missing');
    assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'deleted');
    assert.deepEqual((database.get(PROJECTS_KEY) as Record<string, unknown>).futureCatalog, { keep: ['latest'] });
    assert.equal(catalog.projects.some(project => project.id === survivor), true);
    if (created) {
      assert.equal(catalog.projects.some(project => project.id === created), true);
      assert.equal((await loadProjectById(created)).recovery, undefined);
    }
  });
}

test('canvas creation commits its graph and latest catalog together and cannot select a deleted identity', async () => {
  const origin = await createWorkbenchProject('Deleted origin');
  await deleteWorkbenchProject(origin);
  const before = await readProjectCatalog({ strict: true });
  const keys = [...database.keys()];
  deniedCatalogWrite = true;
  await assert.rejects(createWorkbenchProject('Must not leave an orphan graph'), /IndexedDB unavailable/);
  assert.deepEqual(await readProjectCatalog({ strict: true }), before);
  assert.deepEqual([...database.keys()], keys, 'a failed catalog write rolls back the graph created in the same transaction');
  deniedCatalogWrite = false;
  const survivor = await createWorkbenchProject('Survivor');
  await setActiveProject(origin);
  const catalog = await readProjectCatalog({ strict: true });
  assert.equal(catalog.activeId, survivor);
  assert.equal(catalog.lifecycleProjects.find(project => project.projectId === origin)?.lifecycle, 'deleted');
  assert.equal((await loadProjectById(origin)).recovery, 'missing');
});

test('authoritative lifecycle retains unrelated catalog fields and unreadable metadata never becomes a deletion', async t => {
  const projectId = await createWorkbenchProject('Origin');
  const otherId = await createWorkbenchProject('Unrelated canvas');
  const catalog = database.get(PROJECTS_KEY) as { projects: Record<string, unknown>[] };
  database.set(PROJECTS_KEY, { ...catalog, futureCatalog: { keep: ['catalog'] }, canvasLifecycle: {
    version: 1, futureLifecycle: 'KEEP', projects: [{ projectId, projectName: 'Origin', lifecycle: 'active', futureMetadata: 'KEEP' },
      { projectId: 'older-deleted', projectName: 'Older', lifecycle: 'deleted', otherMetadata: [1, 2] }],
  }, projects: catalog.projects.map(project => project.id === projectId ? { ...project, futureProject: ['KEEP'] } : project) });
  referenceCanvasSession(projectId, 'Origin', 'native-origin');
  let notifications = 0;
  t.after(subscribeSidebarSessionAssociations(() => { notifications++; }));
  await renameWorkbenchProject(projectId, 'Renamed');
  await setWorkbenchProjectArchived(projectId, true);
  const beforeDelete = database.get(PROJECTS_KEY) as { projects: Record<string, unknown>[] };
  assert.deepEqual(beforeDelete.projects.find(project => project.id === projectId)?.futureProject, ['KEEP']);
  await deleteWorkbenchProject(projectId);
  assert.equal(notifications, 3);
  const afterDelete = database.get(PROJECTS_KEY) as Record<string, any>;
  assert.deepEqual(afterDelete.futureCatalog, { keep: ['catalog'] });
  assert.equal(afterDelete.canvasLifecycle.futureLifecycle, 'KEEP');
  assert.equal(afterDelete.canvasLifecycle.projects.find((project: { projectId: string }) => project.projectId === projectId).futureMetadata, 'KEEP');
  assert.deepEqual(afterDelete.canvasLifecycle.projects.find((project: { projectId: string }) => project.projectId === 'older-deleted'),
    { projectId: 'older-deleted', projectName: 'Older', lifecycle: 'deleted', otherMetadata: [1, 2] });
  assert.deepEqual(afterDelete.projects.find((project: { id: string }) => project.id === otherId), catalog.projects.find(project => project.id === otherId));
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'deleted');
  for (const metadata of [null, { version: 2, projects: [] }, { version: 1, projects: [null] },
    { version: 1, projects: [{ projectId, projectName: 'Renamed', lifecycle: ['deleted'] }] }]) {
    database.set(PROJECTS_KEY, { ...afterDelete, canvasLifecycle: metadata });
    await assert.rejects(readSidebarSessionAssociations(), /元数据无法读取/);
  }
  database.set(PROJECTS_KEY, { ...afterDelete, canvasLifecycle: { version: 1, projects: [] } });
  // A pre-review browser cache cannot confer lifecycle authority.
  local.set('phytory.session-associations.v1', JSON.stringify({ version: 1, projects: [], associations: [{
    projectId, projectName: 'Cached label', sessionId: 'native-origin', lifecycle: 'deleted', source: 'reference',
  }] }));
  assert.equal((await readSidebarSessionAssociations())[0].lifecycle, 'unknown');
  deniedRead = true;
  await assert.rejects(readSidebarSessionAssociations(), /read denied/);
});

test('rename/archive/delete while native creation is pending preserve lifecycle and never restore a deleted graph', async () => {
  for (const lifecycle of ['active', 'archived', 'deleted'] as const) {
    const origin = await savedRequest('Original label', `question-late-${lifecycle}`);
    const creating = deferred<void>();
    const session = deferred<string>();
    let submissions = 0;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
      create: () => { creating.resolve(); return session.promise; },
      observe: async () => ({ release() {}, answerApproval: async () => {},
        submit: async () => { submissions++; return { accepted: false, rejected: true }; } }),
    } } } });
    const dispatch = dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
    await creating.promise;
    await renameWorkbenchProject(origin.projectId, 'Current label');
    if (lifecycle === 'archived') await setWorkbenchProjectArchived(origin.projectId, true);
    if (lifecycle === 'deleted') await deleteWorkbenchProject(origin.projectId);
    session.resolve(`native-${lifecycle}`);
    await dispatch;
    const row = (await readSidebarSessionAssociations()).find(item => item.projectId === origin.projectId)!;
    assert.equal(row.projectName, 'Current label');
    assert.equal(row.lifecycle, lifecycle);
    assert.equal(row.sessionId, `native-${lifecycle}`);
    assert.equal(submissions, lifecycle === 'deleted' ? 0 : 1);
    assert.equal((await loadProjectById(origin.projectId)).recovery, lifecycle === 'deleted' ? 'missing' : undefined);
  }
});

test('host request identity enriches one durable association before admission and answer projection adds no duplicates', async t => {
  const origin = await savedRequest('Exact request', 'question-admission');
  const finished = deferred<void>();
  const before: unknown[] = [];
  const admitted: unknown[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'native-admission' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'native-user', source: { kind: 'user', rpcId: 'rpc-admission' }, content: [{ type: 'text', text: 'Question' }] } },
    { type: 'assistant/message', seq: 3, data: { turn: 1, message: { id: 'native-answer', content: [{ type: 'text', text: 'Answer' }] } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(event => JSON.stringify(event)).join('\n'));
  t.after(() => { globalThis.fetch = originalFetch; });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => 'native-admission',
    observe: async () => ({
      release: () => finished.resolve(), answerApproval: async () => {},
      submit: async (_text: string, beforePrompt: (requestId: string) => Promise<void>) => {
        before.push(...readSessionAssociations());
        await beforePrompt('rpc-admission');
        admitted.push(...readSessionAssociations());
        return { accepted: true };
      },
    }),
  } } } });
  await dispatchCanvasRequest(origin.nodeId, origin.draft.contextText);
  await finished.promise;
  const execution = useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)].execution;
  const identity = { projectId: origin.projectId, projectName: 'Exact request', sessionId: 'native-admission',
    source: 'execution', nodeId: origin.nodeId, attemptId: execution.attemptId, startedAt: execution.startedAt };
  assert.deepEqual(before, [identity]);
  assert.deepEqual(admitted, [{ ...identity, requestId: 'rpc-admission' }]);
  assert.equal(execution.observation, 'completed');
  referenceCanvasSession(origin.projectId, 'Exact request', 'native-admission');
  const reloaded = await import(`./session-associations.ts?admission=${Date.now()}`);
  assert.deepEqual(reloaded.readSessionAssociations(), [{ ...identity, requestId: 'rpc-admission' }]);
  assert.ok(useWorkbench.getState().nodes.length > 1, 'answer projection ran through the real coordinator');
});

test('starting recovery leaves historical receipts and source-only method sessions unassociated', async () => {
  const legacy = { version: 1 as const, projectId: 'old-canvas', nodeId: 'old-question', attemptId: 'old-attempt',
    startedAt: '2026-11-01T00:00:00Z', sessionId: 'old-session', requestId: 'old-rpc', endSeq: 8,
    delivery: 'accepted' as const, observation: 'completed' as const };
  journalCanvasExecution(legacy);
  const nodes = decodeGraph({ nodes: [{ id: 'legacy', data: { canvasExecution: legacy } },
    { id: 'method', data: { methodCandidate: { sourceSessionId: 'source-only-session', reviewerSessionId: 'background-review' } } }], edges: [] })!.nodes;
  useWorkbench.setState({ ready: true, source: 'project', projectId: 'current-canvas', readOnly: false, nodes, edges: [] });
  startCanvasExecutions();
  assert.equal(useCanvasExecutions.getState().views[executionKey('old-canvas', 'old-question')].execution.sessionId, 'old-session');
  assert.deepEqual(readSessionAssociations(), []);
});

test('dispatchCanvasRequest freezes turnProvenance with shortCodeIndex + @path mentions, appends short-code legend when upstream sources exist, and persists toolReadReceipt onto request and answer nodes on completion', async t => {
  const projectId = await createWorkbenchProject('Structured Provenance Parity');
  const seed = decodeGraph({
    nodes: [
      { id: 'up-thought', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '上游基线结论', response: '基线均值 1.24' } },
      {
        id: 'up-file',
        position: { x: 0, y: 200 },
        data: {
          kind: 'file',
          question: 'protocol.pdf',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/protocol.pdf',
          workspacePathStatus: 'matched',
          fileVersion: 'sha-proto-v1',
          pageCount: 10,
          attachmentNames: ['protocol.pdf'],
          materialPreview: { kind: 'pdf', title: 'protocol.pdf', size: 2048, pageCount: 10 },
        },
      },
    ],
    edges: [],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Structured Provenance Parity', ...seed }, seed);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Structured Provenance Parity',
    readOnly: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: seed.nodes,
    edges: seed.edges,
  });

  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'req-structured-prov',
    intent: 'fan-in',
    sourceNodeIds: ['up-thought', 'up-file'],
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-frozen-1' },
    researchGoal: {
      text: '结合 @scripts/check.py 核验上游基线与协议参数',
      maxCalls: 6,
      deadlineMs: 120_000,
    },
    nodes: seed.nodes,
    edges: seed.edges,
    now: '2026-12-02T09:00:00Z',
  });
  saveCanvasQuestionDraft(draft);
  const current = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Structured Provenance Parity', nodes: current.nodes, edges: current.edges }, seed);

  const submittedPrompts: string[] = [];
  const finished = deferred<void>();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url);
    if (url.includes('/research-tasks/')) {
      return new Response(JSON.stringify({
        taskId: useCanvasExecutions.getState().views[executionKey(projectId, 'req-structured-prov')]?.execution.attemptId,
        sessionId: 'native-structured-prov',
        requestId: 'rpc-structured-prov',
        status: 'completed',
      }));
    }
    return new Response([
      { type: 'session', id: 'native-structured-prov', cwd: '/repo/lab' },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'u-sp-1', source: { kind: 'user', rpcId: 'rpc-structured-prov' }, content: [{ type: 'text', text: draft.question }] } },
      { type: 'tool/call', seq: 3, data: { callId: 'c-read-proto', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/docs/protocol.pdf', offset: 1, limit: 20 }) } },
      { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c-read-proto' }, isError: false, content: [{ type: 'text', text: '1: protocol ok' }] } } },
      { type: 'tool/call', seq: 5, data: { callId: 'c-write-rep', name: 'write', arguments: JSON.stringify({ file_path: '/repo/lab/reports/structured.md', content: '# Done' }) } },
      { type: 'tool/result', seq: 6, data: { message: { source: { kind: 'tool', callId: 'c-write-rep' }, isError: false, content: [{ type: 'text', text: 'Wrote report' }] } } },
      { type: 'assistant/message', seq: 7, data: { turn: 1, message: { id: 'a-sp-1', content: [{ type: 'text', text: '核验结论见 [N1] 与 [S1:p2]。' }] } } },
      { type: 'turn/end', seq: 8, data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(ev => JSON.stringify(ev)).join('\n'));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => 'native-structured-prov',
          observe: async () => ({
            release: () => finished.resolve(),
            answerApproval: async () => {},
            submit: async (text: string, beforePrompt: (requestId: string) => Promise<void>) => {
              submittedPrompts.push(text);
              await beforePrompt('rpc-structured-prov');
              return { accepted: true };
            },
          }),
        },
      },
    },
  });

  await dispatchCanvasRequest('req-structured-prov', draft.contextText, draft);
  await finished.promise;

  // 1) Short-code legend appended to submitted prompt while confirmedText contract stayed intact
  assert.equal(submittedPrompts.length, 1);
  assert.match(submittedPrompts[0], /\[本轮引用短码索引/);
  assert.match(submittedPrompts[0], /\[N1\]/);
  assert.match(submittedPrompts[0], /\[S1\]/);
  assert.match(submittedPrompts[0], /\[M1\]/);

  // 2) Frozen turnProvenance & extracted toolReadReceipt persisted onto request node AND projected answer node
  const loaded = await loadProjectById(projectId);
  assert.equal(loaded.error, null);
  const reqNode = loaded.graph.nodes.find(n => n.id === 'req-structured-prov')!;
  assert.ok(reqNode.data.turnProvenance, 'request node must freeze turnProvenance');
  assert.deepEqual(
    reqNode.data.turnProvenance.shortCodeIndex?.map(e => [e.code, e.kind]),
    [['N1', 'node'], ['S1', 'source'], ['M1', 'mention']],
  );
  assert.deepEqual(
    reqNode.data.turnProvenance.inlineWorkspaceMentions.map(m => m.path),
    ['scripts/check.py'],
  );
  assert.ok(reqNode.data.toolReadReceipt, 'request node must persist toolReadReceipt on completion');
  assert.deepEqual(
    reqNode.data.toolReadReceipt.entries.map(e => ({ kind: e.kind, path: e.path, status: e.status })),
    [
      { kind: 'file-read', path: 'docs/protocol.pdf', status: 'ok' },
      { kind: 'artifact-write', path: 'reports/structured.md', status: 'ok' },
    ],
  );

  assert.ok(reqNode.data.answeredByNodeId, 'structured execution must project answer node');
  const ansNode = loaded.graph.nodes.find(n => n.id === reqNode.data.answeredByNodeId)!;
  assert.ok(ansNode, 'projected answer node must exist');
  assert.deepEqual(ansNode.data.turnProvenance, reqNode.data.turnProvenance);
  assert.deepEqual(ansNode.data.toolReadReceipt, reqNode.data.toolReadReceipt);
});
