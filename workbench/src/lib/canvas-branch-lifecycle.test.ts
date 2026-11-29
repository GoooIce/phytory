import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useWorkbench } from '../store.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { requestBranchSend } from './canvas-branch-send.ts';
import { supportsBranchFollowUp } from './canvas-branch-lifecycle.ts';
import { decodeGraph } from './model.ts';

test('已有研究修订只从执行详情授权，普通追问入口不会创建发送意图', async () => {
  const projectId = 'revision-project';
  const graph = decodeGraph({ nodes: [
    { id: 'original', data: { question: '原调查', response: '已完成' } },
  ], edges: [] })!;
  const draft = prepareCanvasDraft({ projectId, requestId: 'revision', intent: 'continue',
    sourceNodeIds: ['original'], nodes: graph.nodes, edges: [], now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'frozen' },
    researchRevision: { version: 1, projectId, nodeId: 'original', taskId: 'task', attemptId: 'attempt',
      sessionId: 'session', requestId: 'rpc', at: '2026-11-25T00:00:00Z' } });
  const request = decodeGraph({ nodes: [{ id: draft.requestId, data: { question: draft.question, questionDraft: draft } }] })!.nodes[0];
  useWorkbench.setState({ source: 'project', projectId, ready: true, readOnly: false, switchingProject: false,
    nodes: [...graph.nodes, request], edges: graph.edges });
  await assert.rejects(requestBranchSend(draft.requestId), /执行详情.*授权/);
  const data = useWorkbench.getState().nodes.find(node => node.id === draft.requestId)!.data;
  assert.equal(data.canvasExecution, undefined);
  assert.equal('branchSendIntent' in data.questionDraft!, false);
  const freeform = prepareCanvasDraft({ ...draft, requestId: 'freeform', researchRevision: undefined,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    branchQuestionText: '核对筛选条件',
    nodes: graph.nodes, edges: [], now: draft.createdAt });
  assert.equal(supportsBranchFollowUp(freeform), true, '自由思维追问草稿仍可在卡内编辑和发送');
});

test('生成中的来源轮允许保留草稿，但不能向宿主发送追问', async t => {
  let created = 0;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { created++; return 'unexpected'; },
  } } } });
  t.after(() => { if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window'); });
  const execution = { version: 1, projectId: 'branch-project', nodeId: 'parent', attemptId: 'attempt',
    startedAt: '2026-11-25T00:00:00Z', delivery: 'accepted', observation: 'running',
    sessionId: 'session', requestId: 'rpc', userMessageId: 'message' };
  const graph = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '来源问题', canvasExecution: execution } },
    { id: 'answer', data: { question: '来源问题', response: '第一段', canvasAnswer: {
      sessionId: 'session', requestId: 'rpc', userMessageId: 'message', sourceId: 'source', requestNodeId: 'parent' } } },
  ], edges: [{ id: 'answer-parent', source: 'parent', target: 'answer', data: {} }] })!;
  const draft = prepareCanvasDraft({ projectId: 'branch-project', requestId: 'draft', intent: 'branch', sourceNodeIds: ['answer'],
    nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'pair', src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' },
      condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  const request = decodeGraph({ nodes: [{ id: 'draft', data: { question: draft.question, questionDraft: draft } }] })!.nodes[0];
  useWorkbench.setState({ source: 'project', projectId: 'branch-project', projectName: '研究', ready: true,
    readOnly: false, switchingProject: false, projectRecovery: null, nodes: [...graph.nodes, request],
    edges: [...graph.edges, { id: 'draft:context:answer', source: 'answer', target: 'draft', data: {} }] });
  await assert.rejects(dispatchCanvasRequest('draft', draft.contextText), /来源轮.*完成/);
  assert.equal(created, 0);
  assert.equal(useWorkbench.getState().nodes.find(node => node.id === 'draft')?.data.questionDraft?.question, draft.question);
});

test('旧示例不得创建待发送意图或锁住草稿', async () => {
  const parent = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '完成' } }] })!.nodes[0];
  const draft = prepareCanvasDraft({ projectId: 'legacy-example-project', requestId: 'legacy-example', intent: 'branch',
    sourceNodeIds: ['parent'], nodes: [parent], edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  const node = decodeGraph({ nodes: [{ id: draft.requestId, data: { question: draft.question, questionDraft: draft,
    researchCanvasExample: { version: 1, id: 'figure-4f', step: 'samples', fixture: true, native: true } } }] })!.nodes[0];
  useWorkbench.setState({ source: 'project', projectId: 'legacy-example-project', projectName: '示例', ready: true,
    readOnly: false, switchingProject: false, projectRecovery: null, dirty: false, nodes: [parent, node],
    edges: [{ id: 'branch', source: 'parent', target: draft.requestId, data: {} }] });
  await assert.rejects(requestBranchSend(draft.requestId), /准备实际研究/);
  assert.equal((useWorkbench.getState().nodes.find(item => item.id === draft.requestId)?.data.questionDraft as { branchSendIntent?: unknown }).branchSendIntent, undefined);
});

test('旧示例草稿不能绕过实际研究的版本确认直接访问宿主', async t => {
  let created = 0;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __dshThoughtDagHost: { canvasExecution: {
    create: async () => { created++; return 'unexpected'; },
  } } } });
  t.after(() => { if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window'); });
  const draft = prepareCanvasDraft({ projectId: 'example-project', requestId: 'example-draft', intent: 'root', sourceNodeIds: [],
    nodes: [], edges: [], now: '2026-11-25T00:00:00Z', composition: { mode: 'pair',
      src: { type: 'gene', id: 'GENE-A' }, dst: { type: 'metabolite', id: 'MET-B' }, condition: 'ln', direction: 'both', datasetVersion: 'frozen' } });
  for (const [native, required, confirmed] of [
    [false, true, 'frozen'], [true, false, 'frozen'], [true, true, undefined], [true, true, 'different'],
  ] as const) {
    const node = decodeGraph({ nodes: [{ id: draft.requestId, data: { question: draft.question,
      questionDraft: { ...draft, exampleVersionRequired: required, exampleConfirmedDatasetVersion: confirmed },
      researchCanvasExample: { version: 1, id: 'figure-4f', step: 'samples', fixture: true, native } } }] })!.nodes[0];
    useWorkbench.setState({ source: 'project', projectId: 'example-project', projectName: '示例', ready: true,
      readOnly: false, switchingProject: false, projectRecovery: null, nodes: [node], edges: [] });
    await assert.rejects(dispatchCanvasRequest(draft.requestId, draft.contextText), /准备实际研究|确认实际数据版本/);
  }
  assert.equal(created, 0);
});
