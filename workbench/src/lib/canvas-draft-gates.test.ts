import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  SAME_CONDITION_SEMANTIC_BADGE,
  buildImplicitVerificationCriterion,
  resolveVerificationScopeDisplay,
} from './verification-branch-state.ts';
import { createVerificationScope, type ResearchRevision } from './research-revision.ts';
import { canvasDraftVersionIssue, inspectCanvasDraft, prepareCanvasDraft, type ResearchComposition } from './canvas-drafts.ts';
import {
  fetchAndApplyDraftDatasetVersion,
  saveCanvasQuestionDraft,
  syncCanvasDraftContext,
} from './canvas-draft-store.ts';
import { addBranchReference, openBranchDraft, saveBranchQuestionText } from './canvas-branch-references.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { convertExampleToLive } from './research-canvas-examples.ts';
import { researchCanvasSubmitMode } from './research-canvas-send.ts';
import { assertExampleReadyForDispatch } from './canvas-example-guard.ts';
import { useWorkbench } from '../store.ts';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { compileExecutionContext } from './execution-context.ts';
import { evidenceFromTools } from './evidence/record.ts';
import type { ResearchCondition } from './research.ts';

const PAIR = { src: { type: 'gene' as const, id: 'GENE-1' }, dst: { type: 'metabolite' as const, id: 'MET-1' } };
const NOW = '2026-11-29T10:00:00Z';

function makeEvidenceNode(condition: ResearchCondition = 'ln') {
  const answer = {
    answer_type: 'evidence_bundle',
    dataset_version: 'v-live-1',
    condition,
    pair: PAIR,
    direct: { status: 'not_found', reason: 'no_direct_edge_for_pair', total: 0, returned: 0, edges: [] },
    confounder: { status: 'not_run' },
    family: { status: 'not_run' },
    narration: '在低氮条件下尚未发现直接关联。',
    caveats: ['跨条件仍待核验。'],
  };
  const record = evidenceFromTools(
    [{ name: 'submit_answer', call: JSON.stringify({ answer }), result: JSON.stringify({ ok: true, answer }) }],
    { sessionId: 'sess-origin', itemIds: [], turn: 1 },
  ).record!;
  record.provenance.research = {
    protocol: 'investigation.v1',
    taskId: 'task-origin',
    requestId: 'req-origin',
    userMessageId: 'msg-origin',
    stepId: 'step-1',
    publicationCallId: 'pub-1',
    inputCallIds: ['read-1'],
    scopeDigest: 'digest-1',
    turnSeq: 1,
    publicationCallSeq: 2,
    publicationResultSeq: 3,
  };
  const graph = decodeGraph({
    nodes: [
      {
        id: 'origin',
        data: {
          canvasExecution: {
            version: 1,
            projectId: 'p-gates',
            nodeId: 'origin',
            task: { taskId: 'task-origin', maxCalls: 8, deadlineMs: 60_000 },
            attemptId: 'attempt-origin',
            sessionId: 'sess-origin',
            requestId: 'req-origin',
            turn: 1,
            turnSeq: 1,
            endSeq: 4,
            startedAt: NOW,
            delivery: 'accepted',
            observation: 'completed',
          },
        },
      },
      { id: 'source-pair', data: { evidence: record } },
    ],
    edges: [],
  })!;
  return graph.nodes;
}

test('G1: same-condition verification resolves single explicit semantic badge without checkbox confirmation', () => {
  const nodes = makeEvidenceNode('ln');
  const revision: ResearchRevision = {
    version: 1,
    projectId: 'p-gates',
    nodeId: 'origin',
    taskId: 'task-origin',
    attemptId: 'attempt-origin',
    sessionId: 'sess-origin',
    requestId: 'req-origin',
    at: NOW,
    verification: {
      sourceNodeId: 'source-pair',
      gap: '跨条件缺口待核验',
      statement: '预期正常氮下该代谢物上升。',
    },
  };
  const sameComposition: ResearchComposition = {
    mode: 'pair',
    ...PAIR,
    direction: 'out',
    condition: 'ln',
    datasetVersion: 'v-live-1',
  };

  const sameDisplay = resolveVerificationScopeDisplay(revision, sameComposition, nodes);
  assert.ok(sameDisplay);
  assert.equal(sameDisplay.sameCondition, true);
  assert.equal(sameDisplay.pairVerified, true);
  assert.equal(sameDisplay.semanticBadge, SAME_CONDITION_SEMANTIC_BADGE);
  assert.equal(sameDisplay.semanticBadge, '同条件复查 · 不填补跨条件缺口');
  assert.deepEqual(sameDisplay.scope, createVerificationScope('ln', 'ln', true));

  const crossComposition: ResearchComposition = { ...sameComposition, condition: 'nn' };
  const crossDisplay = resolveVerificationScopeDisplay(revision, crossComposition, nodes);
  assert.ok(crossDisplay);
  assert.equal(crossDisplay.sameCondition, false);
  assert.equal(crossDisplay.pairVerified, true);
  assert.equal(crossDisplay.semanticBadge, null);
  assert.deepEqual(crossDisplay.scope, createVerificationScope('ln', 'nn'));
});

test('G2: full-text quote or manual verbatim selection implicitly confirms criterion without secondary checkbox', () => {
  const fullText = '预测：正常氮条件下 GENE-1 表达上调；判据：log2FC > 1.5。';
  const publicSource = {
    kind: 'public-statement' as const,
    text: fullText,
    turn: 1,
    turnSeq: 1,
    endSeq: 4,
  };

  // Full quote ("引用这段全文")
  const fullCriterion = buildImplicitVerificationCriterion(publicSource, fullText, {
    sourceKey: 'public',
    text: fullText,
    start: 0,
  }, 'public');
  assert.ok(fullCriterion);
  assert.equal(fullCriterion.kind, 'public-statement');
  assert.equal(fullCriterion.selectedByResearcher, true);
  assert.equal(fullCriterion.start, 0);
  assert.equal(fullCriterion.end, fullText.length);

  // Manual substring selection
  const excerpt = '判据：log2FC > 1.5。';
  const start = fullText.indexOf(excerpt);
  const manualCriterion = buildImplicitVerificationCriterion(publicSource, excerpt, {
    sourceKey: 'public',
    text: fullText,
    start,
  }, 'public');
  assert.ok(manualCriterion);
  assert.equal(manualCriterion.selectedByResearcher, true);
  assert.equal(manualCriterion.text.slice(manualCriterion.start, manualCriterion.end), excerpt);

  // Non-verbatim text cannot silently confirm
  const editedNonVerbatim = buildImplicitVerificationCriterion(publicSource, '改写后的判据', null, 'public');
  assert.equal(editedNonVerbatim, null);
});

function seedDraftCanvas() {
  const graph = decodeGraph({
    nodes: [
      { id: 'src-a', data: { question: '上游实验 A', response: '上游 A 结论：样本量 n=24，显著上调。' } },
      { id: 'src-b', data: { kind: 'note', question: '实验记录 B：批次二对照结果稳定。' } },
    ],
    edges: [],
  })!;
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-g3',
    projectName: 'G3 画布',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
    dirty: false,
  });
}

test('G3-A: wiring into a structured root draft auto-syncs sourceNodeIds, intent, edges and keeps reconciliation empty', () => {
  seedDraftCanvas();
  const state0 = useWorkbench.getState();
  const structuredRoot = prepareCanvasDraft({
    projectId: 'p-g3',
    requestId: 'req-struct-1',
    intent: 'root',
    sourceNodeIds: [],
    nodes: state0.nodes,
    edges: state0.edges,
    now: NOW,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-live-1' },
    researchGoal: { text: '核查上游实验 A 与批次二差异', protocol: 'investigation.v1', maxCalls: 6, deadlineMs: 60_000 },
  });
  saveCanvasQuestionDraft(structuredRoot);

  // Wire first source via addBranchReference (used by CanvasRoute onConnect / onConnectEnd)
  addBranchReference('req-struct-1', 'src-a');
  let state = useWorkbench.getState();
  let draft = state.nodes.find(n => n.id === 'req-struct-1')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['src-a']);
  assert.equal(draft.intent, 'branch');
  assert.equal(draft.researchGoal?.text, '核查上游实验 A 与批次二差异');
  assert.match(draft.contextText, /样本量 n=24/);
  assert.equal(state.edges.filter(e => e.source === 'src-a' && e.target === 'req-struct-1').length, 1);
  assert.deepEqual(
    inspectCanvasDraft(draft, { projectId: 'p-g3', requestId: 'req-struct-1', nodes: state.nodes, edges: state.edges }).reconciliation,
    [],
  );

  // Wire second source directly via store.connect — upgrades to fan-in automatically
  assert.equal(useWorkbench.getState().connect({ source: 'src-b', target: 'req-struct-1' }), true);
  state = useWorkbench.getState();
  draft = state.nodes.find(n => n.id === 'req-struct-1')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['src-a', 'src-b']);
  assert.equal(draft.intent, 'fan-in');
  assert.equal(draft.researchGoal?.text, '核查上游实验 A 与批次二差异');
  assert.match(draft.contextText, /批次二对照结果稳定/);
  assert.deepEqual(
    inspectCanvasDraft(draft, { projectId: 'p-g3', requestId: 'req-struct-1', nodes: state.nodes, edges: state.edges }).reconciliation,
    [],
  );

  // Deleting an incoming context edge syncs sourceNodeIds back down cleanly
  const edgeB = state.edges.find(e => e.source === 'src-b' && e.target === 'req-struct-1')!;
  useWorkbench.getState().deleteEdges([edgeB.id]);
  state = useWorkbench.getState();
  draft = state.nodes.find(n => n.id === 'req-struct-1')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['src-a']);
  assert.equal(draft.intent, 'branch');
  assert.deepEqual(
    inspectCanvasDraft(draft, { projectId: 'p-g3', requestId: 'req-struct-1', nodes: state.nodes, edges: state.edges }).reconciliation,
    [],
  );
});

test('G3-A: wiring into an opportunity draft is rejected without corrupting draft or leaving dangling edges', () => {
  seedDraftCanvas();
  const state0 = useWorkbench.getState();
  const opp = prepareCanvasDraft({
    projectId: 'p-g3',
    requestId: 'req-opp-1',
    intent: 'root',
    sourceNodeIds: [],
    nodes: state0.nodes,
    edges: state0.edges,
    now: NOW,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: { text: '分析外部公开方法', protocol: 'research-opportunity.v1', sourceUrl: 'https://example.org/method', maxCalls: 6, deadlineMs: 60_000 },
  });
  saveCanvasQuestionDraft(opp);

  assert.throws(() => addBranchReference('req-opp-1', 'src-a'), /独立请求|不支持/);
  assert.equal(useWorkbench.getState().connect({ source: 'src-a', target: 'req-opp-1' }), false);
  const state = useWorkbench.getState();
  assert.equal(state.edges.filter(e => e.target === 'req-opp-1').length, 0);
  assert.deepEqual(state.nodes.find(n => n.id === 'req-opp-1')!.data.questionDraft!.sourceNodeIds, []);
});

test('G3-B: upstream node edit flags upstreamUpdated without blockingIssues, and in-place sync refreshes snapshot while preserving handwritten question', () => {
  seedDraftCanvas();
  // 1) Inline draft card
  const inlineId = openBranchDraft('src-a');
  const handwrittenInline = '我的手写追问：请复核批次效应并列出离群点。';
  saveBranchQuestionText(inlineId, handwrittenInline);

  // 2) Structured draft card referencing src-a
  const state0 = useWorkbench.getState();
  const structured = prepareCanvasDraft({
    projectId: 'p-g3',
    requestId: 'req-struct-upstream',
    intent: 'branch',
    sourceNodeIds: ['src-a'],
    nodes: state0.nodes,
    edges: state0.edges,
    now: NOW,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-live-1' },
    researchGoal: { text: '我的手写结构化目标：核对低氮响应路径', maxCalls: 5, deadlineMs: 60_000 },
  });
  saveCanvasQuestionDraft(structured);

  // Edit upstream node content
  useWorkbench.getState().updateNodeData('src-a', {
    response: '上游 A 已更新：样本量修订为 n=36，剔除了 2 个异常对照。',
  });

  for (const [draftId, expectedHandwritten] of [
    [inlineId, handwrittenInline],
    ['req-struct-upstream', '我的手写结构化目标：核对低氮响应路径'],
  ] as const) {
    const before = useWorkbench.getState();
    const beforeDraft = before.nodes.find(n => n.id === draftId)!.data.questionDraft!;
    const inspected = inspectCanvasDraft(beforeDraft, {
      projectId: 'p-g3',
      requestId: draftId,
      nodes: before.nodes,
      edges: before.edges,
    });
    assert.equal(inspected.upstreamUpdated, true);
    assert.deepEqual(inspected.blockingIssues, []);

    const refreshed = syncCanvasDraftContext(draftId);
    assert.ok(refreshed);
    assert.equal(refreshed.question, expectedHandwritten);
    if (draftId === inlineId) {
      assert.equal(refreshed.branchDraftText, handwrittenInline);
    } else {
      assert.equal(refreshed.researchGoal?.text, expectedHandwritten);
    }
    assert.match(refreshed.contextText, /样本量修订为 n=36/);

    const after = useWorkbench.getState();
    const afterDraft = after.nodes.find(n => n.id === draftId)!.data.questionDraft!;
    const afterInspect = inspectCanvasDraft(afterDraft, {
      projectId: 'p-g3',
      requestId: draftId,
      nodes: after.nodes,
      edges: after.edges,
    });
    assert.equal(afterInspect.upstreamUpdated, false);
    assert.deepEqual(afterInspect.reconciliation, []);
    assert.deepEqual(afterInspect.blockingIssues, []);
  }
});

test('G3-B: archived upstream source remains a real blocking issue rather than upstreamUpdated', () => {
  seedDraftCanvas();
  const inlineId = openBranchDraft('src-a');
  saveBranchQuestionText(inlineId, '请分析该分支');
  useWorkbench.getState().setArchived(['src-a'], true);
  const state = useWorkbench.getState();
  const draft = state.nodes.find(n => n.id === inlineId)!.data.questionDraft!;
  const inspected = inspectCanvasDraft(draft, {
    projectId: 'p-g3',
    requestId: inlineId,
    nodes: state.nodes,
    edges: state.edges,
  });
  assert.equal(inspected.upstreamUpdated, false);
  assert.ok(inspected.blockingIssues.length > 0);
});

function seedExampleDraftCard() {
  seedDraftCanvas();
  const state = useWorkbench.getState();
  const draft = prepareCanvasDraft({
    projectId: 'p-g3',
    requestId: 'example-follow-1',
    intent: 'branch',
    sourceNodeIds: ['src-a'],
    nodes: state.nodes,
    edges: state.edges,
    now: NOW,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'fixture-v0' },
    researchGoal: { text: '我的示例改写问题：检查低氮代谢通路', protocol: 'investigation.v1', maxCalls: 7, deadlineMs: 45_000 },
  });
  saveCanvasQuestionDraft(draft);
  useWorkbench.setState(cur => ({
    nodes: cur.nodes.map(node => node.id !== 'example-follow-1' ? node : {
      ...node,
      data: {
        ...node.data,
        questionDraft: { ...node.data.questionDraft!, branchDraftText: '我的示例改写问题：检查低氮代谢通路' },
        researchCanvasFollowUp: { version: 1, sourceNodeId: 'src-a', key: 'k1', draftText: '我的示例改写问题：检查低氮代谢通路' },
        researchCanvasExample: { version: 1, id: 'excerpt-derivation', step: 'summary', fixture: true, completed: false },
      },
    }),
  }));
}

test('G4: converting example card to live auto-fetches liveVersion, preserves config, and recovers cleanly on retry after failure', async () => {
  seedExampleDraftCard();

  // Failure path: must NOT wipe draft config or mark native prematurely
  const failed = await convertExampleToLive('example-follow-1', async () => null);
  assert.equal(failed.ok, false);
  let node = useWorkbench.getState().nodes.find(n => n.id === 'example-follow-1')!;
  assert.equal((node.data.researchCanvasExample as { native?: boolean }).native, undefined);
  assert.equal(node.data.questionDraft!.composition.datasetVersion, 'fixture-v0');
  assert.equal(node.data.questionDraft!.branchDraftText, '我的示例改写问题：检查低氮代谢通路');
  assert.equal(node.data.questionDraft!.researchGoal?.maxCalls, 7);
  assert.equal(researchCanvasSubmitMode('example-follow-1'), 'example');

  // Thrown error path: also leaves config untouched
  const thrown = await convertExampleToLive('example-follow-1', async () => { throw new Error('network down'); });
  assert.equal(thrown.ok, false);
  node = useWorkbench.getState().nodes.find(n => n.id === 'example-follow-1')!;
  assert.equal(node.data.questionDraft!.composition.datasetVersion, 'fixture-v0');
  assert.equal(node.data.questionDraft!.researchGoal?.text, '我的示例改写问题：检查低氮代谢通路');

  // Retry succeeds: auto-populates liveVersion & confirms without opening Composer
  const ok = await convertExampleToLive('example-follow-1', async () => 'dataset-live-2026');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.datasetVersion, 'dataset-live-2026');
  node = useWorkbench.getState().nodes.find(n => n.id === 'example-follow-1')!;
  const updated = node.data.questionDraft!;
  assert.equal((node.data.researchCanvasExample as { native?: boolean }).native, true);
  assert.equal(updated.composition.datasetVersion, 'dataset-live-2026');
  assert.equal(updated.exampleVersionRequired, true);
  assert.equal(updated.exampleConfirmedDatasetVersion, 'dataset-live-2026');
  assert.equal(updated.branchDraftText, '我的示例改写问题：检查低氮代谢通路');
  assert.equal(updated.researchGoal?.maxCalls, 7);
  assert.equal(canvasDraftVersionIssue(updated), null);
  assert.doesNotThrow(() => assertExampleReadyForDispatch(node, updated));
  assert.equal(researchCanvasSubmitMode('example-follow-1'), 'native');
});

test('G5: missing dataset version on a standard research draft can be fetched and applied in place without bouncing to composer', async () => {
  seedDraftCanvas();
  const state0 = useWorkbench.getState();
  const missingVersionDraft = prepareCanvasDraft({
    projectId: 'p-g3',
    requestId: 'req-missing-ver',
    intent: 'branch',
    sourceNodeIds: ['src-a'],
    nodes: state0.nodes,
    edges: state0.edges,
    now: NOW,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: { text: '我的标准研究目标：核对低氮条件下核心基因关系', protocol: 'investigation.v1', maxCalls: 8, deadlineMs: 90_000 },
  });
  saveCanvasQuestionDraft(missingVersionDraft);

  // Also edit upstream node to confirm in-place version fetch refreshes context simultaneously
  useWorkbench.getState().updateNodeData('src-a', {
    response: '上游 A 最新结论：新增 3 个低氮候选靶标。',
  });

  const beforeDraft = useWorkbench.getState().nodes.find(n => n.id === 'req-missing-ver')!.data.questionDraft!;
  assert.ok(canvasDraftVersionIssue(beforeDraft));

  // Failure preserves original draft config
  const failRes = await fetchAndApplyDraftDatasetVersion('req-missing-ver', async () => null);
  assert.equal(failRes.ok, false);
  const afterFail = useWorkbench.getState().nodes.find(n => n.id === 'req-missing-ver')!.data.questionDraft!;
  assert.equal(afterFail.composition.datasetVersion, null);
  assert.equal(afterFail.researchGoal?.text, '我的标准研究目标：核对低氮条件下核心基因关系');
  assert.equal(afterFail.researchGoal?.maxCalls, 8);

  // One-click in-place fetch succeeds and makes draft immediately dispatchable
  const okRes = await fetchAndApplyDraftDatasetVersion('req-missing-ver', async () => 'dataset-v2026-11');
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.datasetVersion, 'dataset-v2026-11');
    assert.equal(okRes.draft.composition.datasetVersion, 'dataset-v2026-11');
    assert.equal(okRes.draft.researchGoal?.text, '我的标准研究目标：核对低氮条件下核心基因关系');
    assert.equal(okRes.draft.researchGoal?.maxCalls, 8);
    assert.match(okRes.draft.contextText, /dataset-v2026-11/);
    assert.match(okRes.draft.contextText, /新增 3 个低氮候选靶标/);
  }

  const latestState = useWorkbench.getState();
  const updatedDraft = latestState.nodes.find(n => n.id === 'req-missing-ver')!.data.questionDraft!;
  assert.equal(canvasDraftVersionIssue(updatedDraft), null);
  const inspected = inspectCanvasDraft(updatedDraft, {
    projectId: 'p-g3',
    requestId: 'req-missing-ver',
    nodes: latestState.nodes,
    edges: latestState.edges,
  });
  assert.deepEqual(inspected.reconciliation, []);
  assert.equal(inspected.upstreamUpdated, false);
});

function installOfflineHostAndStorage(t: test.TestContext) {
  const database = new Map<IDBValidKey, unknown>();
  const local = new Map<string, string>();
  const submittedPrompts: string[] = [];
  let queue: Promise<void> = Promise.resolve();
  const savedGlobals = ['indexedDB', 'localStorage', 'window'].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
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
          create: async () => `sess-g3-g5-${++sessionSeq}`,
          observe: async () => ({
            release: () => {},
            submit: async (promptText: string, beforePrompt: (requestId: string) => Promise<void>) => {
              submittedPrompts.push(promptText);
              await beforePrompt(`rpc-${submittedPrompts.length}`);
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
  return { submittedPrompts };
}

test('G3 + G5 end-to-end store boundary: upstream-updated in-place sync & missing-version in-place fetch both dispatch directly to host', async t => {
  const { submittedPrompts } = installOfflineHostAndStorage(t);
  const projectName = 'G3-G5 真实存储测试';
  const projectId = await createWorkbenchProject(projectName);
  const graph = decodeGraph({
    nodes: [{ id: 'up-1', data: { question: '上游实验', response: '初始上游输出 v1' } }],
    edges: [],
  })!;
  const persistCurrent = async () => {
    const cur = useWorkbench.getState();
    await saveWorkbenchGraph({ source: 'project', projectId, projectName, nodes: cur.nodes, edges: cur.edges }, graph);
  };
  await saveWorkbenchGraph({ source: 'project', projectId, projectName, ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
    dirty: false,
  });

  // 1) G3: upstream updated -> in-place sync -> dispatchCanvasRequest succeeds with refreshed upstream & handwritten question
  const g3Draft = prepareCanvasDraft({
    projectId,
    requestId: 'req-g3-dispatch',
    intent: 'branch',
    sourceNodeIds: ['up-1'],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: NOW,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-frozen' },
    researchGoal: { text: '保留手写问题：比对修订后的上游输出', maxCalls: 4, deadlineMs: 60_000 },
  });
  saveCanvasQuestionDraft(g3Draft);
  useWorkbench.getState().updateNodeData('up-1', { response: '最新上游输出 v2：发现关键转折点' });
  await persistCurrent();

  const refreshed = syncCanvasDraftContext('req-g3-dispatch');
  assert.ok(refreshed);
  await persistCurrent();
  await dispatchCanvasRequest('req-g3-dispatch', refreshed.contextText, refreshed);

  assert.equal(submittedPrompts.length, 1);
  assert.match(submittedPrompts[0], /最新上游输出 v2：发现关键转折点/);
  assert.match(submittedPrompts[0], /保留手写问题：比对修订后的上游输出/);

  // 2) G5: missing datasetVersion -> in-place fetch -> dispatchCanvasRequest succeeds without composer bounce
  const g5Draft = prepareCanvasDraft({
    projectId,
    requestId: 'req-g5-dispatch',
    intent: 'root',
    sourceNodeIds: [],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: NOW,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: { text: '原地补齐版本后直接执行的研究目标', protocol: 'investigation.v1', maxCalls: 5, deadlineMs: 60_000 },
  });
  saveCanvasQuestionDraft(g5Draft);
  const fetched = await fetchAndApplyDraftDatasetVersion('req-g5-dispatch', async () => 'v-live-99');
  assert.equal(fetched.ok, true);
  if (!fetched.ok) return;
  await persistCurrent();
  await dispatchCanvasRequest('req-g5-dispatch', fetched.draft.contextText, fetched.draft);

  assert.equal(submittedPrompts.length, 2);
  assert.match(submittedPrompts[1], /v-live-99/);
  assert.match(submittedPrompts[1], /原地补齐版本后直接执行的研究目标/);
});

test('G1–G3 UI contract: legacy blocking checkboxes are removed from canvas verification and composer views', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const canvasDir = join(here, '..', 'canvas');
  const branchSrc = readFileSync(join(canvasDir, 'ResearchVerificationBranch.tsx'), 'utf8');
  const scopeSrc = readFileSync(join(canvasDir, 'VerificationScopeControl.tsx'), 'utf8');
  const composerSrc = readFileSync(join(canvasDir, 'CanvasQuestionComposer.tsx'), 'utf8');

  assert.equal(branchSrc.includes('data-verification-same-condition='), false);
  assert.equal(branchSrc.includes('data-verification-criterion-confirm'), false);
  assert.equal(scopeSrc.includes('data-verification-same-condition='), false);
  assert.equal(composerSrc.includes('data-canvas-draft-reconcile'), false);
  assert.ok(branchSrc.includes('data-verification-same-condition-badge'));
  assert.ok(scopeSrc.includes('data-verification-same-condition-badge'));
});

test('G3-B: inline sendDshTurn context compilation keeps plain sticky note updates even when omitMaterials is true', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'note-plain', data: { kind: 'note', question: '便签最新内容：样本量已更正为 n=32' } },
      { id: 'excerpt-note', data: { kind: 'note', question: 'PDF 摘录段落', researchExcerpt: { version: 1, kind: 'pdf-text', sourceNodeId: 'pdf-1' } } },
    ],
    edges: [],
  })!;
  const compiled = compileExecutionContext({
    projectId: 'p-g3',
    requestId: 'inline-1',
    question: '手写追问',
    intent: 'fan-in',
    sourceNodeIds: ['note-plain', 'excerpt-note'],
    nodes: graph.nodes,
    edges: graph.edges,
    omitMaterials: true,
  });
  assert.match(compiled.text, /样本量已更正为 n=32/);
  assert.doesNotMatch(compiled.text, /PDF 摘录段落/);
});

test('Canvas context-edge sync preserves non-canonical edge id, data.createdAt, contextDepth, and unknown fields across decodeGraph -> wire sync -> encodeGraph', () => {
  const projectId = 'p-lossless-edges';
  const originalCreatedAt = '2025-05-01T08:00:00Z';
  const rawEnvelope = {
    version: 1,
    state: {
      nodes: [
        { id: 'src-a', position: { x: 40, y: 40 }, data: { kind: 'note', question: '来源 A 文本' } },
        { id: 'src-b', position: { x: 40, y: 220 }, data: { kind: 'note', question: '来源 B 文本' } },
        { id: 'src-c', position: { x: 40, y: 400 }, data: { kind: 'note', question: '来源 C 文本' } },
        {
          id: 'draft-lossless',
          position: { x: 520, y: 120 },
          data: {
            kind: 'thought',
            question: '合并分析问题',
            questionDraft: {
              version: 1,
              requestId: 'draft-lossless',
              projectId,
              composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
              question: '合并分析问题',
              intent: 'fan-in',
              sourceNodeIds: ['src-a', 'src-b'],
              sourceSnapshots: [],
              contextText: '合并分析问题',
              createdAt: originalCreatedAt,
              updatedAt: originalCreatedAt,
            },
          },
        },
      ],
      edges: [
        {
          id: 'legacy-edge-a',
          source: 'src-a',
          target: 'draft-lossless',
          type: 'custom-bezier',
          customTopLevel: 'preserve-me-a',
          data: {
            contextOrder: 0,
            contextDepth: 'full',
            createdAt: originalCreatedAt,
            customMeta: { tag: 'alpha', score: 9 },
          },
        },
        {
          id: 'legacy-edge-b',
          source: 'src-b',
          target: 'draft-lossless',
          customTopLevel: 'preserve-me-b',
          data: {
            contextOrder: 1,
            createdAt: '2025-05-02T09:00:00Z',
            customMeta: { tag: 'beta' },
          },
        },
      ],
    },
  };

  const decoded = decodeGraph(rawEnvelope)!;
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Lossless Edge Sync',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: decoded.nodes,
    edges: decoded.edges,
    history: emptyHistory(),
    revision: 0,
  });

  // 1) Drag-wire a genuinely new source src-c into draft-lossless.
  assert.equal(useWorkbench.getState().connect({ source: 'src-c', target: 'draft-lossless' }), true);
  const afterConnect = useWorkbench.getState();
  const encodedAfterConnect = encodeGraph({ nodes: afterConnect.nodes, edges: afterConnect.edges }, decoded);
  const edgesAfterConnect = (encodedAfterConnect.state as { edges: Array<Record<string, unknown>> }).edges;
  const edgeA1 = edgesAfterConnect.find((edge) => edge.source === 'src-a' && edge.target === 'draft-lossless');
  const edgeB1 = edgesAfterConnect.find((edge) => edge.source === 'src-b' && edge.target === 'draft-lossless');
  const edgeC1 = edgesAfterConnect.find((edge) => edge.source === 'src-c' && edge.target === 'draft-lossless');

  assert.ok(edgeA1, 'surviving edge A must remain present');
  assert.equal(edgeA1.id, 'legacy-edge-a', 'surviving edge A must keep its non-canonical id');
  assert.equal(edgeA1.type, 'custom-bezier', 'surviving edge A must keep unknown/custom top-level type');
  assert.equal(edgeA1.customTopLevel, 'preserve-me-a', 'surviving edge A must keep unknown top-level fields');
  assert.equal((edgeA1.data as Record<string, unknown>).createdAt, originalCreatedAt, 'surviving edge A must keep createdAt');
  assert.equal((edgeA1.data as Record<string, unknown>).contextDepth, 'full', 'surviving edge A must keep contextDepth');
  assert.deepEqual((edgeA1.data as Record<string, unknown>).customMeta, { tag: 'alpha', score: 9 }, 'surviving edge A must keep unknown data fields');
  assert.equal((edgeA1.data as Record<string, unknown>).contextOrder, 0);

  assert.ok(edgeB1);
  assert.equal(edgeB1.id, 'legacy-edge-b');
  assert.equal(edgeB1.customTopLevel, 'preserve-me-b');
  assert.equal((edgeB1.data as Record<string, unknown>).contextOrder, 1);

  assert.ok(edgeC1);
  assert.equal(edgeC1.id, 'draft-lossless:context:src-c', 'newly added source receives canonical context edge id');
  assert.equal((edgeC1.data as Record<string, unknown>).contextOrder, 2);

  // 2) Delete edge A via deleteEdges -> surviving edge B shifts to contextOrder 0 while retaining its id & unknown fields.
  useWorkbench.getState().deleteEdges(['legacy-edge-a']);
  const afterDelete = useWorkbench.getState();
  const encodedAfterDelete = encodeGraph({ nodes: afterDelete.nodes, edges: afterDelete.edges }, decoded);
  const edgesAfterDelete = (encodedAfterDelete.state as { edges: Array<Record<string, unknown>> }).edges;
  const edgeB2 = edgesAfterDelete.find((edge) => edge.source === 'src-b' && edge.target === 'draft-lossless');
  const edgeC2 = edgesAfterDelete.find((edge) => edge.source === 'src-c' && edge.target === 'draft-lossless');

  assert.ok(edgeB2, 'surviving edge B must remain after deleting edge A');
  assert.equal(edgeB2.id, 'legacy-edge-b', 'surviving edge B must keep its non-canonical id after sibling removal');
  assert.equal(edgeB2.customTopLevel, 'preserve-me-b');
  assert.equal((edgeB2.data as Record<string, unknown>).createdAt, '2025-05-02T09:00:00Z');
  assert.deepEqual((edgeB2.data as Record<string, unknown>).customMeta, { tag: 'beta' });
  assert.equal((edgeB2.data as Record<string, unknown>).contextOrder, 0, 'surviving edge B contextOrder re-indexed in place');
  assert.ok(edgeC2);
  assert.equal((edgeC2.data as Record<string, unknown>).contextOrder, 1);
});






