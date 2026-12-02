import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import { attachCanvasViews, canvasViewNodeId, type SavedCanvasView } from './canvas-composed-view.ts';
import { canvasViewComparisonMaterials, changeCanvasViewComparisons, createCanvasComparisonReference,
  prepareCanvasComparisonDraft, resolveCanvasComparison } from './canvas-view-comparison.ts';
import { compileExecutionContext } from './execution-context.ts';
import { recordFromAnswer } from './evidence/record.ts';

function example() {
  const nodes = decodeGraph({ nodes: ['a', 'b'].flatMap(id => [
    { id: `request-${id}`, data: {} }, { id: `answer-${id}`, data: {} },
  ]), edges: [] })!.nodes;
  for (const id of ['a', 'b']) {
    const request = nodes.find(node => node.id === `request-${id}`)!;
    request.data.questionDraft = { version: 1, projectId: 'project', requestId: request.id,
      question: `问题 ${id}`, contextText: `输入 ${id}`, intent: 'root', sourceNodeIds: [], sourceSnapshots: [],
      createdAt: 'today', updatedAt: 'today',
      composition: { mode: 'pair', datasetVersion: 'dataset-v1', condition: 'nn', direction: 'out' } };
    request.data.canvasExecution = { version: 1, projectId: 'project', nodeId: request.id, attemptId: `attempt-${id}`,
      startedAt: 'today', delivery: 'accepted', observation: 'completed', sessionId: `session-${id}`,
      requestId: `rpc-${id}`, userMessageId: `user-${id}`, turn: 1, turnSeq: 2 };
    request.data.answeredByNodeId = `answer-${id}`;
    const answer = nodes.find(node => node.id === `answer-${id}`)!;
    answer.data.response = `已接收原文 ${id}`;
    const accepted = { answer_type: 'evidence_bundle', dataset_version: 'dataset-v1', condition: 'nn',
      pair: { src: { type: 'gene', id: 'G1' }, dst: { type: 'metabolite', id: 'M1' } },
      direct: { status: 'not_found' }, confounder: { status: 'not_run' }, family: { status: 'not_run' },
      narration: `已接收原文 ${id}`, caveats: ['未运行项不是零。'] };
    const raw = JSON.stringify({ ok: true, answer: accepted });
    answer.data.record = { ...recordFromAnswer(accepted, raw,
      { state: 'validated', attempts: [{ index: 1, ok: true, raw }] },
      { sessionId: `session-${id}`, itemIds: [`user-${id}`], turn: 1 }), id: `record-${id}` };
  }
  const run = nodes[0].data.canvasExecution!;
  const view: SavedCanvasView = { version: 1, projectId: 'project', ownerNodeId: 'request-a', viewId: 'comparison',
    declarations: [{ nodeId: run.nodeId, attemptId: run.attemptId, sessionId: run.sessionId!, requestId: run.requestId!,
      userMessageId: run.userMessageId!, turn: 1, turnSeq: 2, callId: 'view-call', callSeq: 4, resultSeq: 5,
      declaration: { view_id: 'comparison', layout: 'row', components: [{ id: 'answer', kind: 'answer', source: { type: 'verification' } }] } }] };
  nodes.push(...decodeGraph({ nodes: [{ id: 'view', data: { canvasResearchView: view, opaque: { keep: true } } }], edges: [] })!.nodes);
  const graph: WorkbenchGraph = { nodes, edges: [], source: 'project', projectId: 'project', projectName: '画布' };
  return { graph, view };
}

test('跨分支引用重开后仍定位原请求、记录版本与尝试，不保存材料正文', () => {
  const { graph } = example();
  const reference = createCanvasComparisonReference(graph.nodes, 'project', 'answer-b');
  assert.equal(reference.nodeId, 'answer-b');
  assert.equal(reference.requestNodeId, 'request-b');
  assert.equal(reference.recordId, 'record-b');
  assert.equal(reference.attemptId, 'attempt-b');
  assert.ok(!JSON.stringify(reference).includes('已接收原文'));
  const reopened = resolveCanvasComparison(graph.nodes, 'project', JSON.parse(JSON.stringify(reference)));
  assert.equal(reopened.material?.record?.id, 'record-b');
  assert.equal(reopened.material?.requestNodeId, 'request-b');
  assert.equal(reopened.issue, undefined);
});

test('引用不追随替换记录、数据版本、配对或重试，也拒绝冲突的回合身份', () => {
  for (const change of [
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.id = 'replacement'; },
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.datasetVersion = 'dataset-v2'; },
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.payload.pair.src.id = 'G2'; },
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.narration = '同 ID 的另一段原文'; },
    (g: WorkbenchGraph) => { g.nodes[2].data.canvasExecution!.attemptId = 'retry'; },
    (g: WorkbenchGraph) => { g.nodes[2].data.archived = true; },
    (g: WorkbenchGraph) => { g.nodes.push(structuredClone(g.nodes[3])); },
  ]) {
    const { graph } = example();
    const ref = createCanvasComparisonReference(graph.nodes, 'project', 'answer-b');
    change(graph);
    assert.ok(resolveCanvasComparison(graph.nodes, 'project', ref).issue);
    assert.equal(resolveCanvasComparison(graph.nodes, 'project', ref).material, undefined);
  }
  const { graph } = example();
  graph.nodes[3].data.record!.provenance.turn = 2;
  assert.throws(() => createCanvasComparisonReference(graph.nodes, 'project', 'answer-b'), /身份/);
});

test('加入两分支对照只写最新视图的引用，保留并发声明、未知字段、请求与接线', () => {
  const { graph, view } = example();
  const ref = createCanvasComparisonReference(graph.nodes, 'project', 'answer-b');
  const latest = structuredClone(graph);
  latest.nodes.at(-1)!.data.opaque = { keep: true };
  const saved = latest.nodes.at(-1)!.data.canvasResearchView as SavedCanvasView;
  saved.declarations.push({ ...saved.declarations[0], callId: 'next-view-call', callSeq: 8, resultSeq: 9 });
  (saved as unknown as Record<string, unknown>).futureLayout = { keep: 'newest' };
  const changed = changeCanvasViewComparisons(latest, 'view', view, ref, 'add');
  assert.deepEqual(changed.nodes.slice(0, 4), latest.nodes.slice(0, 4));
  assert.equal(changed.edges, latest.edges);
  assert.deepEqual(changed.nodes.at(-1)!.data.opaque, { keep: true });
  const result = changed.nodes.at(-1)!.data.canvasResearchView as SavedCanvasView & { comparisons: { version: number; items: unknown[] }; futureLayout: unknown };
  assert.equal(result.declarations.at(-1)!.callId, 'next-view-call');
  assert.deepEqual(result.futureLayout, { keep: 'newest' });
  assert.deepEqual(result.comparisons, { version: 1, items: [ref] });
  assert.equal(changeCanvasViewComparisons(changed, 'view', view, ref, 'add'), changed);
  const removed = changeCanvasViewComparisons(changed, 'view', view, ref, 'remove');
  assert.deepEqual((removed.nodes.at(-1)!.data.canvasResearchView as typeof result).comparisons.items, []);
  assert.equal((view as unknown as Record<string, unknown>).comparisons, undefined);
});

test('从视图勾选原节点起草，原生输入只含明确来源及其既有继承材料', () => {
  const { graph, view } = example();
  const reference = createCanvasComparisonReference(graph.nodes, 'project', 'answer-b');
  const changed = changeCanvasViewComparisons(graph, 'view', view, reference, 'add');
  const saved = changed.nodes.at(-1)!.data.canvasResearchView as SavedCanvasView;
  const materials = canvasViewComparisonMaterials(changed.nodes, saved);
  assert.deepEqual(materials.items.map(item => item.reference?.nodeId), ['answer-a', 'answer-b']);
  const selected = materials.items.map(item => item.reference!);
  const entry = prepareCanvasComparisonDraft(changed, 'view', saved, selected);
  assert.deepEqual(entry.sourceNodeIds, ['answer-a', 'answer-b']);
  assert.equal(entry.intent, 'fan-in');
  // ADR-0012 §2: Output Citation fan-in strictly packs only the selected nodes without walking upward to ancestors.
  changed.edges.push({ id: 'upstream', source: 'request-b', target: 'answer-b', type: 'workbench',
    data: { isCrossLink: false, contextOrder: 0 }, raw: {} } as WorkbenchGraph['edges'][number]);
  const compiled = compileExecutionContext({ projectId: 'project', requestId: 'new-request', question: '综合问题',
    intent: entry.intent, sourceNodeIds: entry.sourceNodeIds, nodes: changed.nodes, edges: changed.edges });
  assert.deepEqual(compiled.sources.map(source => source.nodeId), ['answer-a', 'answer-b']);
  assert.deepEqual(compiled.issues, []);
  const single = prepareCanvasComparisonDraft(changed, 'view', saved, [selected[1]]);
  assert.equal(single.intent, 'branch');
  assert.deepEqual(single.sourceNodeIds, ['answer-b']);
  assert.throws(() => prepareCanvasComparisonDraft(changed, 'view', saved, []), /明确选择/);
  changed.nodes[3].data.record!.id = 'replaced-after-selection';
  assert.throws(() => prepareCanvasComparisonDraft(changed, 'view', saved, selected), /变化|核对/);
});

test('同画布存在不等于可引用：未经接收、冲突或被篡改的科学材料不得加入', () => {
  for (const change of [
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.fixture = true; },
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.validation!.state = 'failed'; },
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.payload.pair.src.id = 'forged'; },
    (g: WorkbenchGraph) => { g.nodes[3].data.record!.validation!.attempts = []; },
    (g: WorkbenchGraph) => { g.nodes[2].data.canvasExecution!.projectId = 'other'; },
  ]) {
    const { graph } = example();
    change(graph);
    assert.throws(() => createCanvasComparisonReference(graph.nodes, 'project', 'answer-b'), /核对/);
  }
});

test('只读、换项目、视图被替换和未加入的来源不能触发写入或起草', () => {
  const { graph, view } = example();
  const reference = createCanvasComparisonReference(graph.nodes, 'project', 'answer-b');
  assert.throws(() => changeCanvasViewComparisons(graph, 'view', view, reference, 'add', true), /只读/);
  assert.throws(() => prepareCanvasComparisonDraft(graph, 'view', view, [reference], true), /只读/);
  assert.throws(() => prepareCanvasComparisonDraft(graph, 'view', view, [reference]), /不在当前视图/);
  assert.throws(() => changeCanvasViewComparisons({ ...graph, projectId: 'other' }, 'view', view, reference, 'add'), /项目/);
  const replacement = structuredClone(graph);
  (replacement.nodes.at(-1)!.data.canvasResearchView as SavedCanvasView).viewId = 'other-view';
  assert.throws(() => changeCanvasViewComparisons(replacement, 'view', view, reference, 'add'), /项目/);
  assert.throws(() => changeCanvasViewComparisons({ ...graph, nodes: [...graph.nodes, graph.nodes.at(-1)!] },
    'view', view, reference, 'add'), /项目/);
});

test('一项引用损坏时其余原文仍可读，未校验的原始 comparisons 不提升为材料', () => {
  const { graph, view } = example();
  const reference = createCanvasComparisonReference(graph.nodes, 'project', 'answer-b');
  const changed = changeCanvasViewComparisons(graph, 'view', view, reference, 'add');
  const saved = changed.nodes.at(-1)!.data.canvasResearchView as SavedCanvasView;
  saved.comparisons = { version: 1, items: [reference, { version: 1, nodeId: 'forged' }] };
  let materials = canvasViewComparisonMaterials(changed.nodes, saved);
  assert.equal(materials.items.filter(item => item.material?.record).length, 2);
  assert.ok(materials.items[2].issue);
  changed.nodes[3].data.record!.condition = 'ln';
  materials = canvasViewComparisonMaterials(changed.nodes, saved);
  assert.equal(materials.items[0].material?.quote?.text, '已接收原文 a');
  assert.ok(materials.items[1].issue);
  assert.equal(materials.items[1].material, undefined);
  saved.comparisons = { version: 99, items: [reference] };
  assert.ok(canvasViewComparisonMaterials(changed.nodes, saved).issue);
  assert.throws(() => changeCanvasViewComparisons(changed, 'view', view, reference, 'add'), /版本/);
});

test('对照引用随画布编码往返，后续原生声明保持该引用且不会改写旧请求', () => {
  const { graph, view } = example();
  const id = canvasViewNodeId(view.ownerNodeId, view.viewId);
  graph.nodes.at(-1)!.id = id;
  graph.nodes[0].data.canvasResearchViewIds = [id];
  const reference = createCanvasComparisonReference(graph.nodes, 'project', 'answer-b');
  const changed = changeCanvasViewComparisons(graph, id, view, reference, 'add');
  const next = { ...view.declarations[0], callId: 'later', callSeq: 10, resultSeq: 11 };
  const received = attachCanvasViews(changed, graph.nodes[0].data.canvasExecution!, [next]);
  const baseline = decodeGraph({ nodes: graph.nodes.map(node => ({ ...node,
    data: { ...node.data, evidenceRecord: node.data.record } })), edges: [], untouched: 'envelope' })!;
  const decoded = decodeGraph(encodeGraph(received, baseline))!;
  const saved = decoded.nodes.at(-1)!.data.canvasResearchView as SavedCanvasView;
  assert.deepEqual(saved.comparisons, { version: 1, items: [reference] });
  assert.equal(saved.declarations.at(-1)!.callId, 'later');
  assert.equal(canvasViewComparisonMaterials(decoded.nodes, saved).items[1].reference?.nodeId, 'answer-b');
  assert.deepEqual(received.nodes[2].data.questionDraft, graph.nodes[2].data.questionDraft);
});
