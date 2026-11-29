import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { useWorkbench } from '../store.ts';
import { prepareCanvasDraft, inspectCanvasDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { addBranchReference, removeBranchReference, laterBranchAnswers, chooseLaterBranchAnswer, saveBranchQuestionText, submitsBranchKey, openBranchDraft, openConsultationDraft, isInlineConsultationDraft, hasAncestorContext, wireReferenceToFollowUp } from './canvas-branch-references.ts';
import { snapshotResearchMaterials } from './research-material-snapshot.ts';

beforeEach(() => {
  const graph = decodeGraph({ nodes: [
    { id: 'parent', data: { question: '当前分支问题', response: '当前分支回答' } },
    { id: 'other', data: { question: '另一分支问题', response: '另一分支完整回答' } },
  ], edges: [] })!;
  useWorkbench.setState({ ready: true, source: 'project', projectId: 'p', projectName: '研究',
    readOnly: false, presentation: false, switchingProject: false, projectRecovery: null,
    nodes: graph.nodes, edges: graph.edges, history: emptyHistory(), revision: 0 });
  const draft = prepareCanvasDraft({ projectId: 'p', requestId: 'draft', intent: 'branch', sourceNodeIds: ['parent'],
    nodes: graph.nodes, edges: graph.edges, now: '2026-11-25T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: { text: '请核对', maxCalls: 4, deadlineMs: 30000 } });
  saveCanvasQuestionDraft(draft);
});

test('后续回答仅在明确换用或并列后改变待发送引用，原轮仍保留', () => {
  addBranchReference('draft', 'other');
  const state = useWorkbench.getState();
  const next = decodeGraph({ nodes: [
    { id: 'next-request', data: { question: '更正样本数', answeredByNodeId: 'next-answer' } },
    { id: 'next-answer', data: { question: '更正样本数', response: '样本数为 10' } },
  ], edges: [] })!;
  useWorkbench.setState({ nodes: [...state.nodes, ...next.nodes], edges: [...state.edges,
    { id: 'next', source: 'other', target: 'next-request', data: {} },
    { id: 'answer', source: 'next-request', target: 'next-answer', data: {} }] });
  assert.deepEqual(laterBranchAnswers('other', useWorkbench.getState().nodes, useWorkbench.getState().edges), ['next-answer']);
  assert.deepEqual(useWorkbench.getState().nodes.find(node => node.id === 'draft')!.data.questionDraft!.sourceNodeIds, ['parent', 'other']);
  chooseLaterBranchAnswer('draft', 'other', 'next-answer', 'both');
  let draft = useWorkbench.getState().nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['parent', 'other', 'next-answer']);
  assert.match(draft.contextText, /另一分支完整回答/);
  assert.match(draft.contextText, /样本数为 10/);
  chooseLaterBranchAnswer('draft', 'other', 'next-answer', 'replace');
  draft = useWorkbench.getState().nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['parent', 'next-answer']);
  assert.doesNotMatch(draft.contextText, /另一分支完整回答/);
  assert.match(draft.contextText, /样本数为 10/);
  assert.equal(useWorkbench.getState().nodes.find(node => node.id === 'other')!.data.response, '另一分支完整回答');
});

test('卡内问题保存原文，空稿不可执行，回车不打断输入法或换行', () => {
  saveBranchQuestionText('draft', '核对\n低氮样本');
  let state = useWorkbench.getState();
  let draft = state.nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.equal(draft.question, '核对\n低氮样本');
  assert.match(draft.contextText, /核对\n低氮样本/);
  saveBranchQuestionText('draft', '');
  state = useWorkbench.getState();
  draft = state.nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.equal(draft.branchDraftText, '');
  assert.ok(inspectCanvasDraft(draft, { projectId: 'p', requestId: 'draft', nodes: state.nodes, edges: state.edges }).reconciliation.length);
  assert.equal(submitsBranchKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 }), true);
  assert.equal(submitsBranchKey({ key: 'Enter', shiftKey: true, isComposing: false, keyCode: 13 }), false);
  assert.equal(submitsBranchKey({ key: 'Enter', shiftKey: false, isComposing: true, keyCode: 13 }), false);
  assert.equal(submitsBranchKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 229 }), false);
});

test('从同一回答新建两张独立的空白真实草稿，均不会提交', () => {
  const first = openBranchDraft('parent');
  const second = openBranchDraft('parent');
  const state = useWorkbench.getState();
  assert.notEqual(first, second);
  for (const id of [first, second]) {
    const node = state.nodes.find(item => item.id === id)!;
    assert.equal(node.data.questionDraft!.branchDraftText, '');
    assert.equal(node.data.questionDraft!.branchParentNodeId, 'parent');
    assert.equal(node.data.canvasExecution, undefined);
    assert.ok(state.edges.some(edge => edge.source === 'parent' && edge.target === id));
  }
});

test('宽回答卡新建追问不遮挡来源并保留已有卡片位置', () => {
  const state = useWorkbench.getState();
  useWorkbench.setState({ nodes: state.nodes.map(node => node.id === 'parent'
    ? { ...node, width: 520, height: 300, position: { x: 100, y: 100 } }
    : { ...node, position: { x: 900, y: 700 } }) });
  const before = useWorkbench.getState().nodes.map(node => ({ id: node.id, position: node.position }));
  const id = openBranchDraft('parent');
  const nodes = useWorkbench.getState().nodes;
  const branch = nodes.find(node => node.id === id)!;
  assert.ok(branch.position.x >= 620, '追问应位于 520px 来源卡右侧');
  for (const old of before) assert.deepEqual(nodes.find(node => node.id === old.id)!.position, old.position);
});

test('排队等待期允许原地改正文但禁止改引用，派发中与已提交时禁止篡改原稿', () => {
  const state = useWorkbench.getState();
  useWorkbench.setState({ nodes: state.nodes.map(node => node.id !== 'draft' ? node : { ...node, data: { ...node.data,
    questionDraft: { ...node.data.questionDraft!, branchSendIntent: { version: 1, id: 'intent', state: 'waiting', basis: '{}' } },
  } }) });
  assert.throws(() => addBranchReference('draft', 'other'), /取消等待/);
  saveBranchQuestionText('draft', '等待期间原地修改的追问');
  const edited = useWorkbench.getState().nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.equal(edited.branchDraftText, '等待期间原地修改的追问');
  assert.equal(edited.branchSendIntent?.state, 'waiting');
  const dispatching = useWorkbench.getState();
  useWorkbench.setState({ nodes: dispatching.nodes.map(node => node.id !== 'draft' ? node : { ...node, data: { ...node.data,
    questionDraft: { ...node.data.questionDraft!, branchSendIntent: { version: 1, id: 'intent', state: 'dispatching', basis: '{}' } },
  } }) });
  assert.throws(() => saveBranchQuestionText('draft', '派发中不能修改'), /取消等待/);
  const waiting = useWorkbench.getState();
  useWorkbench.setState({ nodes: waiting.nodes.map(node => node.id !== 'draft' ? node : { ...node, data: { ...node.data,
    canvasExecution: { version: 1, projectId: 'p', nodeId: 'draft', attemptId: 'a', startedAt: 'today', delivery: 'accepted', observation: 'completed' },
  } }) });
  assert.throws(() => addBranchReference('draft', 'other'), /尚未发送/);
  assert.throws(() => saveBranchQuestionText('draft', '新文字'), /不可编辑/);
});

test('引用生成中的请求时绑定真实回答卡，未出现回答时不接受空引用', () => {
  const state = useWorkbench.getState();
  const running = decodeGraph({ nodes: [
    { id: 'running', data: { question: '出处', canvasExecution: { version: 1, projectId: 'p', nodeId: 'running', attemptId: 'a', startedAt: 'today', delivery: 'accepted', observation: 'running' } } },
    { id: 'partial', data: { question: '出处', response: '第一段', canvasAnswer: { sessionId: 's', requestId: 'r', userMessageId: 'm', sourceId: 'partial', requestNodeId: 'running' } } },
  ], edges: [] })!;
  useWorkbench.setState({ nodes: [...state.nodes, ...running.nodes] });
  assert.throws(() => addBranchReference('draft', 'running'), /回答/);
  const current = useWorkbench.getState();
  useWorkbench.setState({ nodes: current.nodes.map(node => node.id === 'running'
    ? { ...node, data: { ...node.data, answeredByNodeId: 'partial' } } : node) });
  addBranchReference('draft', 'running');
  const draft = useWorkbench.getState().nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['parent', 'partial']);
  assert.match(draft.contextText, /第一段/);
});

test('拖入另一轮保留主来源、去重、回读与撤回，且草稿保持可发送', () => {
  addBranchReference('draft', 'other');
  addBranchReference('draft', 'other');
  let state = useWorkbench.getState();
  let draft = state.nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.equal(draft.branchParentNodeId, 'parent');
  assert.deepEqual(draft.sourceNodeIds, ['parent', 'other']);
  assert.equal(draft.intent, 'fan-in');
  assert.match(draft.contextText, /当前分支回答/);
  assert.match(draft.contextText, /另一分支完整回答/);
  assert.deepEqual(inspectCanvasDraft(draft, { projectId: 'p', requestId: 'draft', nodes: state.nodes, edges: state.edges }).reconciliation, []);
  assert.equal(state.edges.filter(edge => edge.source === 'other' && edge.target === 'draft').length, 1);
  const graph = decodeGraph({ state: { nodes: state.nodes, edges: state.edges } })!;
  const restored = decodeGraph(encodeGraph(graph, graph))!;
  useWorkbench.setState({ nodes: restored.nodes, edges: restored.edges });
  removeBranchReference('draft', 'other');
  state = useWorkbench.getState();
  draft = state.nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['parent']);
  assert.equal(draft.question, '请核对');
  assert.equal(draft.intent, 'branch');
  assert.doesNotMatch(draft.contextText, /另一分支完整回答/);
  assert.deepEqual(inspectCanvasDraft(draft, { projectId: 'p', requestId: 'draft', nodes: state.nodes, edges: state.edges }).reconciliation, []);
  assert.equal(state.edges.filter(edge => edge.source === 'other' && edge.target === 'draft').length, 0);
});

test('拖入摘录作为材料，去重并保留问题和可发送的真实材料快照', async () => {
  const state = useWorkbench.getState();
  const excerpt = decodeGraph({ nodes: [{ id: 'excerpt', data: { kind: 'note', question: '逐字摘录',
    researchExcerpt: { version: 1, kind: 'answer-text', sourceNodeId: 'parent' } } }], edges: [] })!.nodes[0];
  useWorkbench.setState({ nodes: [...state.nodes, excerpt] });
  saveBranchQuestionText('draft', '保留问题原文');
  addBranchReference('draft', 'excerpt');
  addBranchReference('draft', 'excerpt');
  const current = useWorkbench.getState();
  const draft = current.nodes.find(node => node.id === 'draft')!.data.questionDraft!;
  assert.deepEqual(draft.sourceNodeIds, ['parent', 'excerpt']);
  assert.equal(draft.question, '保留问题原文');
  assert.equal(draft.sourceSnapshots.find(source => source.nodeId === 'excerpt')?.layer, 'material');
  assert.match(draft.contextText, /逐字摘录/);
  assert.equal(current.edges.filter(edge => edge.source === 'excerpt' && edge.target === 'draft').length, 1);
  assert.deepEqual(await snapshotResearchMaterials(current.nodes, draft.sourceSnapshots.filter(source => source.layer === 'material').map(source => source.nodeId)),
    [{ kind: 'excerpt', nodeId: 'excerpt', text: '逐字摘录', provenance: { version: 1, kind: 'answer-text', sourceNodeId: 'parent' } }]);
});

test('拖线落到画布空白处时按落点定位追问草稿，且支持从摘录材料卡直接引出', () => {
  const state = useWorkbench.getState();
  const excerpt = decodeGraph({ nodes: [{ id: 'excerpt-src', data: { kind: 'note', question: '关键摘录段落',
    researchExcerpt: { version: 1, kind: 'answer-text', sourceNodeId: 'parent' } } }], edges: [] })!.nodes[0];
  useWorkbench.setState({ nodes: [...state.nodes, excerpt] });
  const droppedId = openBranchDraft('parent', { position: { x: 840, y: 310 } });
  const fromExcerptId = openBranchDraft('excerpt-src', { position: { x: 960, y: 520 } });
  const next = useWorkbench.getState();
  const dropped = next.nodes.find(node => node.id === droppedId)!;
  const fromExcerpt = next.nodes.find(node => node.id === fromExcerptId)!;
  assert.deepEqual(dropped.position, { x: 840, y: 310 });
  assert.equal(dropped.data.questionDraft!.branchParentNodeId, 'parent');
  assert.deepEqual(fromExcerpt.position, { x: 960, y: 520 });
  assert.equal(fromExcerpt.data.questionDraft!.branchParentNodeId, 'excerpt-src');
  assert.ok(next.edges.some(edge => edge.source === 'excerpt-src' && edge.target === fromExcerptId));
  addBranchReference(droppedId, 'excerpt-src');
  const updated = useWorkbench.getState().nodes.find(node => node.id === droppedId)!.data.questionDraft!;
  assert.deepEqual(updated.sourceNodeIds, ['parent', 'excerpt-src']);
  assert.equal(updated.branchDraftText, '');
  assert.equal(updated.intent, 'fan-in');
  assert.equal(updated.researchGoal?.protocol, 'research-consultation.v1');
});

test('右键新起点创建内联咨询卡，支持落点定位与拖入首条引用升级为分支', () => {
  const id = openConsultationDraft({ position: { x: 420, y: 260 } });
  let state = useWorkbench.getState();
  let node = state.nodes.find(item => item.id === id)!;
  let draft = node.data.questionDraft!;
  assert.deepEqual(node.position, { x: 420, y: 260 });
  assert.equal(draft.intent, 'root');
  assert.equal(draft.branchDraftText, '');
  assert.deepEqual(draft.sourceNodeIds, []);
  assert.equal(isInlineConsultationDraft(draft), true);
  assert.equal(draft.researchGoal?.protocol, 'research-consultation.v1');
  saveBranchQuestionText(id, '低氮条件下该优先核查哪几条证据？');
  addBranchReference(id, 'parent');
  state = useWorkbench.getState();
  draft = state.nodes.find(item => item.id === id)!.data.questionDraft!;
  assert.equal(draft.intent, 'branch');
  assert.deepEqual(draft.sourceNodeIds, ['parent']);
  assert.equal(draft.branchParentNodeId, 'parent');
  assert.equal(draft.question, '低氮条件下该优先核查哪几条证据？');
  assert.ok(state.edges.some(edge => edge.source === 'parent' && edge.target === id));
});

test('往已回答卡片的追问栏拖线自动建追问并挂引用，重复上游来源则返回 duplicate', () => {
  const state = useWorkbench.getState();
  useWorkbench.setState({
    edges: [...state.edges, { id: 'e-parent-other', source: 'other', target: 'parent', data: {} }],
  });
  assert.equal(hasAncestorContext('other', 'parent', useWorkbench.getState().nodes, useWorkbench.getState().edges), true);
  assert.deepEqual(wireReferenceToFollowUp('parent', 'other'), { status: 'duplicate' });

  const extra = decodeGraph({ nodes: [{ id: 'extra-note', data: { kind: 'note', question: '补充观察便签' } }], edges: [] })!.nodes[0];
  useWorkbench.setState(cur => ({ nodes: [...cur.nodes, extra] }));
  const attached = wireReferenceToFollowUp('parent', 'extra-note');
  assert.equal(attached.status, 'attached');
  assert.ok(attached.draftId);
  const created = useWorkbench.getState().nodes.find(node => node.id === attached.draftId)!.data.questionDraft!;
  assert.deepEqual(created.sourceNodeIds, ['parent', 'extra-note']);
});

test('Finding 6: addBranchReference accepts link (with linkUrl), running/waiting dsh node, and researchOpportunity card', () => {
  const extra = decodeGraph({
    nodes: [
      {
        id: 'src-link',
        data: {
          kind: 'link',
          question: '',
          linkUrl: 'https://example.org/research-note',
          linkTitle: '外部文献链接',
        },
      },
      {
        id: 'src-dsh-running',
        data: {
          kind: 'thought',
          question: '正在运行的 dsh 对话轮',
          response: '',
          dshTurnState: 'running',
          dshSessionId: 'sess-run-1',
        },
      },
      {
        id: 'src-dsh-waiting',
        data: {
          kind: 'thought',
          question: '等待审批的 dsh 对话轮',
          response: '',
          dshTurnState: 'waiting',
          dshSessionId: 'sess-wait-1',
        },
      },
      {
        id: 'src-opp',
        data: {
          kind: 'thought',
          question: '新成果机会卡片',
          response: '',
        },
      },
    ],
    edges: [],
  })!;
  // Attach a researchOpportunity capture payload onto src-opp (simulating an opportunity card without plain response)
  const oppNode = extra.nodes.find(n => n.id === 'src-opp')!;
  oppNode.data.researchOpportunity = {
    version: 1,
    identity: {
      sourceId: 'opp-src-1',
      requestNodeId: 'opp-req-1',
      taskId: 'opp-task-1',
      attemptId: 'opp-att-1',
      sessionId: 'opp-sess-1',
      requestId: 'opp-rpc-1',
      userMessageId: 'opp-msg-1',
      publicationCallId: 'opp-pub-1',
    },
    receipt: {
      ok: true,
      protocol: 'research-opportunity.v1',
      kind: 'opportunity-control-receipt.v1',
      binding: {
        taskId: 'opp-task-1',
        sessionId: 'opp-sess-1',
        requestId: 'opp-rpc-1',
        userMessageId: 'opp-msg-1',
        turn: 1,
        turnSeq: 1,
        publicationCallId: 'opp-pub-1',
      },
      product: {
        kind: 'research-opportunity-product.v1',
        sourceKind: 'computational_method',
        disposition: 'conditional',
        goalRelevance: { text: '图编码器迁移相关性高', citations: [] },
        applicability: [],
        gaps: ['待本地复核'],
        sourceClaims: [],
        proposal: {
          question: '测试图编码器在低氮样本的泛化能力',
          rationale: { text: '理由', citations: [] },
          tradeoff: '成本权衡',
          prerequisites: [],
          baselineOrControl: '基线',
          independentUnit: '批次',
          failureOrStopCondition: '止损条件',
          unknowns: [],
        },
        sourceCallIds: [],
        profileCallIds: [],
      },
      sourceSnapshots: [],
      profileSnapshots: [],
      validation: { schema: 'opportunity-control-validation.v1', ok: true },
    },
  } as never;

  const state = useWorkbench.getState();
  useWorkbench.setState({ nodes: [...state.nodes, ...extra.nodes] });

  addBranchReference('draft', 'src-link');
  addBranchReference('draft', 'src-dsh-running');
  addBranchReference('draft', 'src-dsh-waiting');
  addBranchReference('draft', 'src-opp');

  const updatedState = useWorkbench.getState();
  const updatedDraft = updatedState.nodes.find(n => n.id === 'draft')!.data.questionDraft!;
  assert.deepEqual(
    updatedDraft.sourceNodeIds,
    ['parent', 'src-link', 'src-dsh-running', 'src-dsh-waiting', 'src-opp'],
  );
  for (const srcId of ['src-link', 'src-dsh-running', 'src-dsh-waiting', 'src-opp']) {
    assert.equal(
      updatedState.edges.some(edge => edge.source === srcId && edge.target === 'draft'),
      true,
      `edge from ${srcId} to draft must be synced`,
    );
  }
});
