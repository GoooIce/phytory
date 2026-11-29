import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, test } from 'node:test';
import { useWorkbench } from '../store.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph } from './model.ts';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { inspectCanvasDraft, prepareCanvasDraft } from './canvas-drafts.ts';
import { commitComposerDraft } from './canvas-composer-actions.ts';
import { shouldUseStructuredDraftDispatch, submitInlineCanvasDraft } from './research-canvas-send.ts';
import {
  isBranchReferenceEdge,
  isInlineConsultationDraft,
  openBranchDraft,
  openFanInDraft,
  openPanelConsultationDraft,
  openPanelRevisionDraft,
  removeBranchReference,
} from './canvas-branch-references.ts';

function seedDirectFlowCanvas() {
  const graph = decodeGraph({
    nodes: [
      { id: 'n-a', position: { x: 80, y: 80 }, width: 408, height: 220, data: { question: '问题 A', response: '回答 A：关键观察 1' } },
      { id: 'n-b', position: { x: 80, y: 360 }, width: 408, height: 220, data: { kind: 'note', question: '便签 B：补充实验口径' } },
      { id: 'n-c', position: { x: 80, y: 640 }, width: 408, height: 220, data: { kind: 'file', question: 'table.csv', attachmentNames: ['table.csv'] } },
      { id: 'n-frame', position: { x: 40, y: 40 }, width: 600, height: 860, data: { kind: 'frame', question: '分区框' } },
    ],
    edges: [],
  })!;
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-direct-flow',
    projectName: '直达流测试画布',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    selectedId: null,
    selectedIds: [],
    selectedEdgeId: null,
    history: emptyHistory(),
    revision: 0,
  });
}

beforeEach(() => {
  seedDirectFlowCanvas();
});

test('Slice 1: openFanInDraft lands an inline draft card with all >= 2 upstream edges pre-wired (zero modal)', () => {
  const draftId = openFanInDraft(['n-a', 'n-b', 'n-c', 'n-frame', 'n-a']);
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === draftId);
  assert.ok(node, 'fan-in draft node should be created on canvas');
  const draft = node.data.questionDraft;
  assert.ok(draft, 'fan-in node should carry questionDraft');

  assert.equal(draft.intent, 'fan-in');
  assert.deepEqual(draft.sourceNodeIds, ['n-a', 'n-b', 'n-c']);
  assert.equal(draft.branchParentNodeId, undefined, 'peer fan-in sources have no forced single mainline parent');
  assert.equal(draft.branchDraftText, '');
  assert.equal(isInlineConsultationDraft(draft), true);
  assert.equal(state.selectedId, draftId);
  assert.deepEqual(state.selectedIds, [draftId]);
  assert.equal(state.focusRequest?.id, draftId);
  assert.equal(state.focusRequest?.draftInput, true);

  // All 3 eligible upstream sources must be pre-wired in canonical order; frame ignored.
  const incoming = state.edges
    .filter(edge => edge.target === draftId)
    .sort((a, b) => (a.data.contextOrder ?? 99) - (b.data.contextOrder ?? 99));
  assert.deepEqual(incoming.map(edge => edge.source), ['n-a', 'n-b', 'n-c']);
  for (const edge of incoming) {
    assert.equal(isBranchReferenceEdge(edge, state.nodes), true);
  }
  assert.match(draft.contextText, /回答 A：关键观察 1/);
  assert.match(draft.contextText, /便签 B：补充实验口径/);
  assert.ok(node.position.x >= 488, 'placed strictly to the right of upstream cards');

  // Removing one peer source keeps the card editable and updates edges cleanly.
  removeBranchReference(draftId, 'n-a');
  const afterRemove = useWorkbench.getState();
  const updated = afterRemove.nodes.find(item => item.id === draftId)!.data.questionDraft!;
  assert.deepEqual(updated.sourceNodeIds, ['n-b', 'n-c']);
  assert.equal(updated.intent, 'fan-in');
  assert.deepEqual(
    afterRemove.edges.filter(edge => edge.target === draftId).map(edge => edge.source),
    ['n-b', 'n-c'],
  );

  // Clean validation once user enters text.
  const inspected = inspectCanvasDraft(
    { ...updated, branchDraftText: '对比三者差异' },
    { projectId: 'proj-direct-flow', requestId: draftId, nodes: afterRemove.nodes, edges: afterRemove.edges },
  );
  assert.deepEqual(inspected.blockingIssues, []);

  // Fewer than 2 eligible sources must reject cleanly.
  assert.throws(() => openFanInDraft(['n-a', 'n-frame']), /至少两个/);
});

test('Slice 2a: openBranchDraft lands inline follow-up cards from link, evidence, and completed request nodes without modal fallback', () => {
  const state = useWorkbench.getState();
  const extra = decodeGraph({
    nodes: [
      { id: 'n-link', position: { x: 80, y: 920 }, data: { kind: 'link', question: '', linkUrl: 'https://example.org/paper', linkTitle: '外部方法论文' } },
      { id: 'n-exec', position: { x: 80, y: 1180 }, data: {
        question: '本地证据调查',
        canvasExecution: {
          version: 1, projectId: 'proj-direct-flow', nodeId: 'n-exec',
          attemptId: 'att-1', startedAt: '2026-11-29T10:00:00Z',
          delivery: 'accepted', observation: 'completed',
          sessionId: 'sess-1', requestId: 'req-rpc-1', turn: 1, turnSeq: 1, endSeq: 4,
          task: { taskId: 'task-1', maxCalls: 8, deadlineMs: 60_000, protocol: 'investigation.v1', datasetVersion: 'v-live-1' },
        },
        answeredByNodeId: 'n-exec-answer',
      } },
      { id: 'n-exec-answer', position: { x: 520, y: 1180 }, data: {
        question: '本地证据调查',
        response: '调查完成：找到 2 条候选线索',
        canvasAnswer: { sessionId: 'sess-1', requestId: 'req-rpc-1', userMessageId: 'msg-1', sourceId: 'n-exec-answer', requestNodeId: 'n-exec' },
      } },
    ],
    edges: [{ id: 'e-exec-ans', source: 'n-exec', target: 'n-exec-answer', data: {} }],
  })!;
  useWorkbench.setState({ nodes: [...state.nodes, ...extra.nodes], edges: [...state.edges, ...extra.edges] });

  const linkBranchId = openBranchDraft('n-link', { position: { x: 640, y: 920 } });
  const afterLink = useWorkbench.getState();
  const linkDraftNode = afterLink.nodes.find(item => item.id === linkBranchId)!;
  assert.equal(linkDraftNode.data.questionDraft!.branchParentNodeId, 'n-link');
  assert.deepEqual(linkDraftNode.data.questionDraft!.sourceNodeIds, ['n-link']);
  assert.equal(linkDraftNode.data.questionDraft!.branchDraftText, '');
  assert.deepEqual(linkDraftNode.position, { x: 640, y: 920 });
  assert.ok(afterLink.edges.some(edge => edge.source === 'n-link' && edge.target === linkBranchId));

  const ansBranchId = openBranchDraft('n-exec-answer');
  const afterAns = useWorkbench.getState();
  const ansDraftNode = afterAns.nodes.find(item => item.id === ansBranchId)!;
  assert.equal(ansDraftNode.data.questionDraft!.branchParentNodeId, 'n-exec-answer');
  assert.deepEqual(ansDraftNode.data.questionDraft!.sourceNodeIds, ['n-exec-answer']);
  assert.equal(ansDraftNode.data.questionDraft!.branchDraftText, '');
  assert.ok(afterAns.edges.some(edge => edge.source === 'n-exec-answer' && edge.target === ansBranchId));
});

test('Slice 2b: panel revision and switch-to-consultation land inline follow-up cards directly with pre-wired upstream edges', () => {
  const state = useWorkbench.getState();
  const reqNode = decodeGraph({
    nodes: [{
      id: 'req-done',
      position: { x: 100, y: 1400 },
      data: {
        question: '核对低氮响应基因',
        questionDraft: {
          version: 1,
          requestId: 'req-done',
          projectId: 'proj-direct-flow',
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-live-1' },
          question: '核对低氮响应基因',
          intent: 'root',
          sourceNodeIds: [],
          sourceSnapshots: [],
          contextText: '核对低氮响应基因',
          createdAt: '2026-11-29T10:00:00Z',
          updatedAt: '2026-11-29T10:00:00Z',
          researchGoal: { text: '核对低氮响应基因', maxCalls: 10, deadlineMs: 90_000, protocol: 'investigation.v1' },
        },
        canvasExecution: {
          version: 1, projectId: 'proj-direct-flow', nodeId: 'req-done',
          attemptId: 'att-done', startedAt: '2026-11-29T10:00:00Z',
          delivery: 'accepted', observation: 'ended',
          sessionId: 'sess-done', requestId: 'rpc-done', turn: 1, turnSeq: 1, endSeq: 6,
          task: { taskId: 'task-done', maxCalls: 10, deadlineMs: 90_000, protocol: 'investigation.v1', datasetVersion: 'v-live-1' },
          taskStatus: { taskId: 'task-done', sessionId: 'sess-done', requestId: 'rpc-done', status: 'no_result', calls: 2 },
        },
      },
    }],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState({ nodes: [...state.nodes, reqNode] });

  // Panel 「准备新修订」 -> inline revision follow-up card wired to req-done
  const revId = openPanelRevisionDraft('req-done', {
    researchRevision: {
      version: 1,
      projectId: 'proj-direct-flow',
      nodeId: 'req-done',
      taskId: 'task-done',
      attemptId: 'att-done',
      sessionId: 'sess-done',
      requestId: 'rpc-done',
      at: '2026-11-29T10:05:00Z',
    },
    initialGoal: '核对低氮响应基因',
    limits: { maxCalls: 10, deadlineMs: 90_000 },
  });
  const afterRev = useWorkbench.getState();
  const revNode = afterRev.nodes.find(item => item.id === revId)!;
  const revDraft = revNode.data.questionDraft!;
  assert.equal(revDraft.intent, 'branch');
  assert.deepEqual(revDraft.sourceNodeIds, ['req-done']);
  assert.equal(revDraft.branchParentNodeId, 'req-done');
  assert.equal(revDraft.branchDraftText, '核对低氮响应基因');
  assert.equal(revDraft.researchRevision?.taskId, 'task-done');
  assert.equal(revDraft.researchGoal?.maxCalls, 10);
  assert.equal(revDraft.composition.datasetVersion, 'v-live-1');
  assert.ok(afterRev.edges.some(edge => edge.source === 'req-done' && edge.target === revId));
  assert.equal(afterRev.selectedId, revId);
  assert.equal(afterRev.focusRequest?.draftInput, true);

  // Panel 「改为研究咨询」 -> inline consultation follow-up card wired to req-done
  const consultId = openPanelConsultationDraft('req-done', {
    initialGoal: '核对低氮响应基因',
    limits: { maxCalls: 10, deadlineMs: 90_000 },
  });
  const afterConsult = useWorkbench.getState();
  const consultNode = afterConsult.nodes.find(item => item.id === consultId)!;
  const consultDraft = consultNode.data.questionDraft!;
  assert.equal(consultDraft.intent, 'branch');
  assert.deepEqual(consultDraft.sourceNodeIds, ['req-done']);
  assert.equal(consultDraft.branchParentNodeId, 'req-done');
  assert.equal(consultDraft.branchDraftText, '核对低氮响应基因');
  assert.equal(consultDraft.researchGoal?.protocol, 'research-consultation.v1');
  assert.equal(isInlineConsultationDraft(consultDraft), true);
  assert.ok(afterConsult.edges.some(edge => edge.source === 'req-done' && edge.target === consultId));
  assert.equal(afterConsult.selectedId, consultId);
  assert.equal(afterConsult.focusRequest?.draftInput, true);
});

function installOfflineHostAndStorage(t: { after: (fn: () => void) => void }) {
  const database = new Map<IDBValidKey, unknown>();
  const local = new Map<string, string>();
  const submittedPrompts: string[] = [];
  const submittedTasks: unknown[] = [];
  const createdSessions: unknown[] = [];
  let queue = Promise.resolve();
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['indexedDB', 'localStorage', 'window']) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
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
              const reqs: Array<() => void> = [];
              let active = false;
              const tx = {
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
                    else reqs.push(run);
                    return read;
                  },
                  put: (value: unknown, key: IDBValidKey) => { writes.set(key, structuredClone(value)); },
                  delete: (key: IDBValidKey) => { deleted.add(key); },
                }),
              };
              queue = queue.then(() => new Promise<void>(done => {
                active = true;
                for (const fn of reqs) queueMicrotask(fn);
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
      setItem: (key: string, value: string) => { local.set(key, value); },
      removeItem: (key: string) => { local.delete(key); },
    },
  });
  let sessionSeq = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async (opts: unknown) => {
            createdSessions.push(opts);
            return `sess-composer-${++sessionSeq}`;
          },
          observe: async () => ({
            release: () => {},
            submit: async (promptText: string, beforePrompt: (requestId: string) => Promise<void>, taskOpts?: unknown) => {
              submittedPrompts.push(promptText);
              submittedTasks.push(taskOpts);
              await beforePrompt(`rpc-composer-${submittedPrompts.length}`);
              return { accepted: true };
            },
            answerApproval: async () => {},
          }),
        },
      },
    },
  });
  t.after(() => {
    for (const [key, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return { submittedPrompts, submittedTasks, createdSessions };
}

test('Slice 3: commitComposerDraft supports save-only (仅存草稿) and single-step save-and-execute (保存并执行) across modes', async t => {
  const { submittedPrompts, createdSessions } = installOfflineHostAndStorage(t);
  const projectName = '配置器单步执行测试';
  const projectId = await createWorkbenchProject(projectName);
  const baseGraph = decodeGraph({
    nodes: [{ id: 'src-ready', data: { question: '上游结果', response: '已验证的上游结论' } }],
    edges: [],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName, ...baseGraph }, baseGraph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    history: emptyHistory(),
    revision: 0,
    dirty: false,
  });

  // 1) 「仅存草稿」 saves & persists without dispatching to host
  const saveOnlyCandidate = prepareCanvasDraft({
    projectId,
    requestId: 'req-save-only',
    intent: 'root',
    sourceNodeIds: [],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: '2026-11-29T10:10:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-live-2' },
    researchGoal: { text: '仅保存不立即执行的研究草稿', maxCalls: 6, deadlineMs: 45_000 },
  });
  const savedOnly = await commitComposerDraft({ candidate: saveOnlyCandidate, mode: 'save-only' });
  assert.equal(savedOnly.dispatched, false);
  assert.equal(submittedPrompts.length, 0);
  assert.equal(createdSessions.length, 0);
  const savedOnlyNode = useWorkbench.getState().nodes.find(node => node.id === 'req-save-only');
  assert.ok(savedOnlyNode?.data.questionDraft);
  assert.equal(savedOnlyNode.data.canvasExecution, undefined);

  // 2) 「保存并执行」 on evidence/investigation draft saves & immediately dispatches in one step
  const evidenceCandidate = prepareCanvasDraft({
    projectId,
    requestId: 'req-evidence-exec',
    intent: 'root',
    sourceNodeIds: [],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: '2026-11-29T10:11:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-live-2' },
    researchGoal: { text: '结构化证据研究单步执行', protocol: 'investigation.v1', maxCalls: 8, deadlineMs: 60_000 },
  });
  const evidenceRes = await commitComposerDraft({ candidate: evidenceCandidate, mode: 'save-and-execute' });
  assert.equal(evidenceRes.dispatched, true);
  assert.equal(submittedPrompts.length, 1);
  assert.match(submittedPrompts[0], /结构化证据研究单步执行/);
  assert.ok(useWorkbench.getState().nodes.find(node => node.id === 'req-evidence-exec')?.data.canvasExecution);

  // 3) 「保存并执行」 on evidence draft missing datasetVersion auto-fetches liveVersion and dispatches in one step
  const missingVerCandidate = prepareCanvasDraft({
    projectId,
    requestId: 'req-missing-ver-exec',
    intent: 'root',
    sourceNodeIds: [],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: '2026-11-29T10:12:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: { text: '自动补齐版本并单步执行', maxCalls: 5, deadlineMs: 45_000 },
  });
  const missingVerRes = await commitComposerDraft({
    candidate: missingVerCandidate,
    mode: 'save-and-execute',
    fetchVersion: async () => 'v-live-auto',
  });
  assert.equal(missingVerRes.dispatched, true);
  assert.equal(missingVerRes.draft.composition.datasetVersion, 'v-live-auto');
  assert.equal(submittedPrompts.length, 2);
  assert.match(submittedPrompts[1], /v-live-auto/);

  // 4) 「保存并执行」 on branch consultation draft dispatches via branch flow in one step
  const branchCandidate = prepareCanvasDraft({
    projectId,
    requestId: 'req-branch-exec',
    intent: 'branch',
    sourceNodeIds: ['src-ready'],
    branchParentNodeId: 'src-ready',
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: '2026-11-29T10:13:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: { text: '基于上游结论直接发出的咨询追问', protocol: 'research-consultation.v1', maxCalls: 4, deadlineMs: 30_000 },
  });
  const branchRes = await commitComposerDraft({ candidate: branchCandidate, mode: 'save-and-execute' });
  assert.equal(branchRes.dispatched, true);
  assert.equal(submittedPrompts.length, 3);
  assert.match(submittedPrompts[2], /已验证的上游结论/);
  assert.match(submittedPrompts[2], /基于上游结论直接发出的咨询追问/);

  // 5) 「保存并执行」 on opportunity draft with valid HTTPS URL dispatches in one step
  const oppCandidate = prepareCanvasDraft({
    projectId,
    requestId: 'req-opp-exec',
    intent: 'root',
    sourceNodeIds: [],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: '2026-11-29T10:14:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: {
      text: '调研公开算法的可迁移性',
      protocol: 'research-opportunity.v1',
      sourceUrl: 'https://example.org/method-paper',
      maxCalls: 6,
      deadlineMs: 60_000,
    },
  });
  const oppRes = await commitComposerDraft({ candidate: oppCandidate, mode: 'save-and-execute' });
  assert.equal(oppRes.dispatched, true);
  assert.equal(submittedPrompts.length, 4);
  assert.match(submittedPrompts[3], /调研公开算法的可迁移性/);
});

test('Slice 3 UI contract: Composer unifies primary 「保存并执行」 and secondary 「仅存草稿」, inline card exposes on-demand advanced params', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const canvasDir = join(here, '..', 'canvas');
  const composerSrc = readFileSync(join(canvasDir, 'CanvasQuestionComposer.tsx'), 'utf8');
  const draftCardSrc = readFileSync(join(canvasDir, 'CanvasDraftNodeCard.tsx'), 'utf8');

  assert.ok(composerSrc.includes('保存并执行'), 'Composer primary button must be 「保存并执行」');
  assert.ok(composerSrc.includes('仅存草稿'), 'Composer secondary button must be 「仅存草稿」');
  assert.equal(composerSrc.includes('保存未发送草稿'), false, 'Legacy 「保存未发送草稿」 label should be retired');
  assert.ok(composerSrc.includes('data-canvas-draft-save-and-execute='), 'Primary button exposes stable data hook');
  assert.ok(draftCardSrc.includes('data-canvas-draft-edit='), 'Draft card exposes on-demand composer trigger');
});

test('Finding 3: Enter/Send on panel-initiated revision, opportunity, and investigation inline cards preserves structured protocol, revision, sourceUrl, and budget limits', async t => {
  const { submittedPrompts, submittedTasks, createdSessions } = installOfflineHostAndStorage(t);
  const projectName = '面板修订结构化直发测试';
  const projectId = await createWorkbenchProject(projectName);
  const now = '2026-11-29T11:00:00Z';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'orig-inv',
        position: { x: 80, y: 80 },
        data: {
          question: '原调查目标',
          response: '原调查初步输出 v1',
          questionDraft: {
            version: 1,
            requestId: 'orig-inv',
            projectId,
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            question: '原调查目标',
            intent: 'root',
            sourceNodeIds: [],
            sourceSnapshots: [],
            contextText: '原调查目标',
            createdAt: now,
            updatedAt: now,
            researchGoal: {
              protocol: 'investigation.v1',
              text: '原调查目标',
              maxCalls: 9,
              deadlineMs: 75_000,
              compareExplanations: true,
            },
          },
          canvasExecution: {
            version: 1,
            projectId,
            nodeId: 'orig-inv',
            attemptId: 'att-orig-1',
            startedAt: now,
            delivery: 'accepted',
            observation: 'ended',
            endReason: 'error',
            sessionId: 'sess-orig-1',
            requestId: 'rpc-orig-1',
            turn: 1,
            turnSeq: 1,
            endSeq: 4,
            task: {
              taskId: 'task-orig-1',
              maxCalls: 9,
              deadlineMs: 75_000,
              protocol: 'investigation.v1',
              datasetVersion: 'v-live-1',
            },
            taskStatus: {
              taskId: 'task-orig-1',
              sessionId: 'sess-orig-1',
              requestId: 'rpc-orig-1',
              status: 'no_result',
              calls: 2,
            },
          },
        },
      },
      {
        id: 'orig-opp',
        position: { x: 80, y: 360 },
        data: {
          question: '原公开方法机会研究',
          questionDraft: {
            version: 1,
            requestId: 'orig-opp',
            projectId,
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            question: '原公开方法机会研究',
            intent: 'root',
            sourceNodeIds: [],
            sourceSnapshots: [],
            contextText: '原公开方法机会研究',
            createdAt: now,
            updatedAt: now,
            researchGoal: {
              protocol: 'research-opportunity.v1',
              sourceUrl: 'https://example.org/method-paper',
              text: '原公开方法机会研究',
              maxCalls: 7,
              deadlineMs: 55_000,
            },
          },
        },
      },
      {
        id: 'running-parent',
        position: { x: 80, y: 640 },
        data: {
          kind: 'thought',
          question: '运行中的父轮',
          dshTurnState: 'running',
          dshSessionId: 'sess-running-1',
        },
      },
    ],
    edges: [],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName, ...baseGraph }, baseGraph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    history: emptyHistory(),
    revision: 0,
    dirty: false,
  });

  // 1) Panel-initiated investigation revision inline card -> updates upstream + fetches missing version -> dispatches via structured path
  const revId = openPanelRevisionDraft('orig-inv', {
    initialGoal: '修订后的调查目标：重点排查低氮样本',
    limits: { maxCalls: 9, deadlineMs: 75_000 },
    researchRevision: {
      version: 1,
      projectId,
      nodeId: 'orig-inv',
      taskId: 'task-orig-1',
      attemptId: 'att-orig-1',
      sessionId: 'sess-orig-1',
      requestId: 'rpc-orig-1',
      at: now,
    },
  });
  const revDraftBefore = useWorkbench.getState().nodes.find(n => n.id === revId)?.data.questionDraft;
  assert.equal(shouldUseStructuredDraftDispatch(revDraftBefore), true);
  // Simulate upstream response edit before sending (G3 stale context refresh in place)
  useWorkbench.getState().updateNodeData('orig-inv', { response: '原调查补充输出 v2：新增异常批次标记' });

  const revOutcome = await submitInlineCanvasDraft(revId, {
    text: '修订后的调查目标：重点排查低氮样本',
    fetchVersion: async () => 'v-live-rev-2026',
  });
  assert.equal(revOutcome.status, 'sent');
  const revNodeAfter = useWorkbench.getState().nodes.find(n => n.id === revId)!;
  assert.ok(revNodeAfter.data.questionDraft, 'structured dispatch must NOT clear questionDraft');
  assert.equal(revNodeAfter.data.questionDraft.researchRevision?.taskId, 'task-orig-1');
  assert.equal(revNodeAfter.data.questionDraft.researchGoal?.protocol, 'investigation.v1');
  assert.equal(revNodeAfter.data.questionDraft.researchGoal?.maxCalls, 9);
  assert.equal(revNodeAfter.data.questionDraft.researchGoal?.deadlineMs, 75_000);
  assert.equal(revNodeAfter.data.questionDraft.composition.datasetVersion, 'v-live-rev-2026');
  assert.equal(revNodeAfter.data.canvasExecution?.task?.protocol, 'investigation.v1');
  assert.equal(revNodeAfter.data.canvasExecution?.task?.maxCalls, 9);
  assert.equal(revNodeAfter.data.canvasExecution?.task?.deadlineMs, 75_000);
  assert.equal((createdSessions[0] as { protocol?: string }).protocol, 'investigation.v1');
  assert.match(submittedPrompts[0], /\[调查修订：来源任务 task-orig-1/);
  assert.match(submittedPrompts[0], /新增异常批次标记/);
  assert.match(submittedPrompts[0], /修订后的调查目标：重点排查低氮样本/);

  // 2) Panel-initiated opportunity revision inline card -> preserves research-opportunity.v1, sourceUrl, and budget limits
  const oppId = openPanelRevisionDraft('orig-opp', {
    initialGoal: '修订后的公开方法可迁移性评估',
    opportunitySourceUrl: 'https://example.org/method-paper',
    limits: { maxCalls: 7, deadlineMs: 55_000 },
  });
  const oppOutcome = await submitInlineCanvasDraft(oppId, {
    text: '修订后的公开方法可迁移性评估',
  });
  assert.equal(oppOutcome.status, 'sent');
  const oppNodeAfter = useWorkbench.getState().nodes.find(n => n.id === oppId)!;
  assert.ok(oppNodeAfter.data.questionDraft);
  assert.equal(oppNodeAfter.data.questionDraft.researchGoal?.protocol, 'research-opportunity.v1');
  assert.equal(oppNodeAfter.data.questionDraft.researchGoal?.sourceUrl, 'https://example.org/method-paper');
  assert.equal(oppNodeAfter.data.canvasExecution?.task?.protocol, 'research-opportunity.v1');
  assert.equal(oppNodeAfter.data.canvasExecution?.task?.maxCalls, 7);
  assert.equal(oppNodeAfter.data.canvasExecution?.task?.deadlineMs, 55_000);
  assert.equal((submittedTasks[1] as { sourceUrl?: string; maxCalls?: number }).sourceUrl, 'https://example.org/method-paper');
  assert.equal((submittedTasks[1] as { maxCalls?: number }).maxCalls, 7);

  // 3) Evidence branch inline card with a running parent -> queues with dispatchMode: 'branch' (not plain dsh)
  const evBranchId = openBranchDraft('running-parent', {
    initialGoal: '等待父轮结束后再执行的证据核对',
    researchMode: 'evidence',
    limits: { maxCalls: 6, deadlineMs: 40_000 },
  });
  const evOutcome = await submitInlineCanvasDraft(evBranchId, {
    text: '等待父轮结束后再执行的证据核对',
    fetchVersion: async () => 'v-live-branch-1',
  });
  assert.equal(evOutcome.status, 'waiting');
  const evNodeAfter = useWorkbench.getState().nodes.find(n => n.id === evBranchId)!;
  assert.equal(evNodeAfter.data.questionDraft?.branchSendIntent?.state, 'waiting');
  assert.equal(evNodeAfter.data.questionDraft?.branchSendIntent?.dispatchMode, 'branch');
  assert.equal(evNodeAfter.data.questionDraft?.researchGoal?.maxCalls, 6);
  assert.equal(evNodeAfter.data.questionDraft?.composition.datasetVersion, 'v-live-branch-1');
  assert.equal(submittedPrompts.length, 2, 'queued structured branch must not dispatch while parent is running');

  // Contract: ResearchCanvasDraftInput delegates submission to submitInlineCanvasDraft
  const here = dirname(fileURLToPath(import.meta.url));
  const draftInputSrc = readFileSync(join(here, '..', 'canvas', 'ResearchCanvasDraftInput.tsx'), 'utf8');
  assert.ok(draftInputSrc.includes('submitInlineCanvasDraft('), 'ResearchCanvasDraftInput must dispatch through submitInlineCanvasDraft');
});
