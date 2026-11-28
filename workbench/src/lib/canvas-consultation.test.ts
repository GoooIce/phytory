import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConsultationReceipt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { attachCanvasConsultation } from './canvas-consultation.ts';
import { consultationCaptureId, consultationContext, decodeConsultationCapture } from './research-consultation-record.ts';
import type { ResearchConsultationProjection } from './research-consultation.ts';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import { compileExecutionContext } from './execution-context.ts';

function scenario() {
  const receipt: ConsultationReceipt = { ok: true, protocol: 'research-consultation.v1', kind: 'research-consultation-receipt.v1',
    binding: { taskId: 'attempt', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1, publicationCallId: 'finish' },
    result: { summary: '先明确研究目标。', limitations: ['未查询数据或公开来源。'],
      nextSteps: [{ kind: 'consultation', label: '补充条件', goal: '明确种植条件和目标。' }] },
    validation: { schema: 'consultation-control-validation.v1', ok: true } };
  const execution: CanvasExecution = { version: 1, projectId: 'project', nodeId: 'request', attemptId: 'attempt', startedAt: 'today',
    delivery: 'accepted', observation: 'completed', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1,
    task: { taskId: 'attempt', protocol: 'research-consultation.v1', maxCalls: 12, deadlineMs: 180000 } };
  const draft = { version: 1, projectId: 'project', requestId: 'request', intent: 'root', sourceNodeIds: [], sourceSnapshots: [],
    question: '解释研究目标', contextText: '解释研究目标', createdAt: 'today', updatedAt: 'today',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: { text: '解释研究目标', protocol: 'research-consultation.v1', maxCalls: 12, deadlineMs: 180000 } };
  const decoded = decodeGraph({ futureEnvelope: { keep: 'envelope' }, state: { futureState: { keep: 'state' }, nodes: [
    { id: 'request', futureNode: 'node envelope', position: { x: 12, y: 34 }, data: {
      question: draft.question, questionDraft: draft, canvasExecution: execution, futureData: 'node data',
    } },
    { id: 'context', data: { question: '历史说明', response: '原始内容' } },
  ], edges: [{ id: 'context-edge', source: 'context', target: 'request', futureEdge: 'edge envelope', data: { futureData: 'edge data' } }] } })!;
  const graph: WorkbenchGraph = { ...decoded, source: 'project', projectId: 'project' };
  const projection: ResearchConsultationProjection = { state: 'completed', issues: [], promptText: draft.contextText, receipt };
  return { execution, draft, decoded, graph, projection, receipt };
}

function attachedScenario() {
  const fixture = scenario();
  const attached = attachCanvasConsultation(fixture.graph, fixture.execution, fixture.projection);
  assert.ok(attached, 'model must retain the consultation protocol, capture and deletion ledger');
  return { ...fixture, attached, id: consultationCaptureId(fixture.receipt) };
}

test('exact saved request attaches one non-evidence thought through graph decoding', () => {
  const { execution, receipt, attached, id } = attachedScenario();
  const child = attached.nodes.find(node => node.id === id)!;
  assert.equal(child.data.kind, 'thought');
  assert.equal(child.data.response, consultationContext(receipt));
  assert.equal(child.data.record, null);
  assert.equal(child.data.evidence, null);
  assert.equal(child.data.validationRecord, null);
  assert.equal(child.data.validation, undefined);
  assert.equal(child.data.canvasExecution, undefined);
  assert.deepEqual(decodeConsultationCapture(child.data.researchConsultation), {
    version: 1, identity: { projectId: 'project', requestNodeId: 'request', attemptId: 'attempt', sourceId: id }, receipt,
  });
  assert.equal(attached.nodes.find(node => node.id === execution.nodeId)!.data.consultationNodeId, id);
  assert.deepEqual(attached.edges.at(-1), { id: `${id}:request`, source: 'request', target: id, data: { isConsultationOrigin: true } });
});

test('attachment is additive and preserves unknown envelope, node, edge and state fields on round trip', () => {
  const { attached, decoded, execution, projection, graph } = attachedScenario();
  assert.equal(graph.nodes.length, 2, 'input graph stays unchanged');
  assert.equal(graph.nodes[0].data.consultationNodeId, undefined);
  const encoded = encodeGraph(attached, decoded) as Record<string, any>;
  assert.deepEqual(encoded.futureEnvelope, { keep: 'envelope' });
  assert.deepEqual(encoded.state.futureState, { keep: 'state' });
  assert.equal(encoded.state.nodes[0].futureNode, 'node envelope');
  assert.equal(encoded.state.nodes[0].data.futureData, 'node data');
  assert.equal(encoded.state.edges[0].futureEdge, 'edge envelope');
  assert.equal(encoded.state.edges[0].data.futureData, 'edge data');
  const restored: WorkbenchGraph = { ...decodeGraph(encoded)!, source: 'project', projectId: 'project' };
  assert.equal(attachCanvasConsultation(restored, execution, projection), restored);
  assert.equal(restored.edges.at(-1)!.data.isConsultationOrigin, true);
});

test('repeated observation is idempotent and never replaces an existing immutable child', () => {
  const { attached, execution, projection, id } = attachedScenario();
  const child = attached.nodes.find(node => node.id === id)!;
  assert.equal(attachCanvasConsultation(attached, execution, projection), attached);
  const changed = structuredClone(projection);
  changed.receipt!.result.summary = '改写旧记录';
  assert.equal(attachCanvasConsultation(attached, execution, changed), null);
  assert.equal(attached.nodes.find(node => node.id === id), child);
});

test('captured values are detached from mutable projection input', () => {
  const { attached, projection, id } = attachedScenario();
  projection.receipt!.result.summary = '输入后续被改写';
  const capture = decodeConsultationCapture(attached.nodes.find(node => node.id === id)!.data.researchConsultation)!;
  assert.equal(capture.receipt.result.summary, '先明确研究目标。');
});

test('deletion ledger survives serialization and prevents resurrection', () => {
  const { attached, decoded, execution, projection, id } = attachedScenario();
  const deleted = { ...attached, nodes: attached.nodes.filter(node => node.id !== id), edges: attached.edges.filter(edge => edge.target !== id) };
  const restored: WorkbenchGraph = { ...decodeGraph(encodeGraph(deleted, decoded))!, source: 'project', projectId: 'project' };
  assert.equal(restored.nodes.find(node => node.id === execution.nodeId)!.data.consultationNodeId, id);
  assert.equal(attachCanvasConsultation(restored, execution, projection), restored);
  assert.equal(restored.nodes.length, 2);
  for (const ledger of [null, [], {}, 1, '', 'foreign']) {
    const damaged = { ...restored, nodes: restored.nodes.map(node => node.id === execution.nodeId
      ? { ...node, data: { ...node.data, consultationNodeId: ledger } } : node) };
    assert.equal(attachCanvasConsultation(damaged, execution, projection), null);
  }
});

test('graph ownership, exact prompt and all saved admission identities are required', () => {
  const changes: ((graph: WorkbenchGraph) => void)[] = [
    graph => { graph.source = 'share'; },
    graph => { graph.projectId = 'foreign'; },
    graph => { graph.nodes.splice(0, 1); },
    graph => { graph.nodes.push(structuredClone(graph.nodes[0])); },
    graph => { graph.nodes[0].data.questionDraft!.contextText += ' changed'; },
    graph => { graph.nodes[0].data.questionDraft!.projectId = 'foreign'; },
    graph => { graph.nodes[0].data.questionDraft!.requestId = 'foreign'; },
    graph => { graph.nodes[0].data.questionDraft!.researchGoal!.protocol = 'investigation.v1'; },
  ];
  for (const field of ['projectId', 'nodeId', 'attemptId', 'sessionId', 'requestId', 'userMessageId'] as const) {
    changes.push(graph => { graph.nodes[0].data.canvasExecution![field] = 'foreign'; });
  }
  for (const field of ['turn', 'turnSeq'] as const) changes.push(graph => { graph.nodes[0].data.canvasExecution![field] = 9; });
  changes.push(graph => { graph.nodes[0].data.canvasExecution!.task!.protocol = 'investigation.v1'; });
  changes.push(graph => { graph.nodes[0].data.canvasExecution!.task!.taskId = 'foreign'; });
  for (const change of changes) {
    const { graph, execution, projection } = scenario();
    change(graph);
    assert.equal(attachCanvasConsultation(graph, execution, projection), null);
  }
});

test('noncompleted, uncertain and malformed projections cannot attach', () => {
  for (const state of ['unobserved', 'running', 'cancelled', 'exhausted', 'unknown'] as const) {
    const { graph, execution, projection } = scenario();
    assert.equal(attachCanvasConsultation(graph, execution, { ...projection, state }), null);
  }
  const { graph, execution, projection } = scenario();
  assert.equal(attachCanvasConsultation(graph, execution, { ...projection, issues: ['读回失败'] }), null);
  assert.equal(attachCanvasConsultation(graph, execution, { ...projection, receipt: undefined }), null);
  assert.equal(attachCanvasConsultation(graph, execution, { ...projection, receipt: {} as ConsultationReceipt }), null);
  for (const field of ['taskId', 'sessionId', 'requestId', 'userMessageId', 'turn', 'turnSeq'] as const) {
    const modified = structuredClone(projection);
    Object.assign(modified.receipt!.binding, { [field]: typeof modified.receipt!.binding[field] === 'number' ? 9 : 'foreign' });
    assert.equal(attachCanvasConsultation(graph, execution, modified), null);
  }
});

test('recycled ids, duplicate captures and conflicting ownership edges fail closed', () => {
  const changes: ((graph: WorkbenchGraph, id: string) => void)[] = [
    (graph, id) => { graph.nodes.find(node => node.id === id)!.data.researchConsultation = undefined; },
    (graph, id) => { graph.nodes.push({ ...structuredClone(graph.nodes.find(node => node.id === id)!), id: 'duplicate' }); },
    (graph, id) => { graph.nodes.find(node => node.id === id)!.data.kind = 'note'; },
    graph => { graph.edges.at(-1)!.source = 'context'; },
    graph => { graph.edges.push({ ...structuredClone(graph.edges.at(-1)!), id: 'duplicate-edge' }); },
    (graph, id) => { graph.nodes.find(node => node.id === id)!.data.evidence = { fixture: false }; },
  ];
  for (const change of changes) {
    const { attached, id, execution, projection } = attachedScenario();
    change(attached, id);
    assert.equal(attachCanvasConsultation(attached, execution, projection), null);
  }
});

test('an existing identical child without a ledger is adopted once without duplicate edge', () => {
  const { attached, execution, projection } = attachedScenario();
  delete attached.nodes[0].data.consultationNodeId;
  const adopted = attachCanvasConsultation(attached, execution, projection)!;
  assert.ok(adopted);
  assert.equal(adopted.nodes.length, attached.nodes.length);
  assert.equal(adopted.edges.length, attached.edges.length);
  assert.equal(attachCanvasConsultation(adopted, execution, projection), adopted);
});

for (const corruption of ['none', 'receipt', 'identity', 'null'] as const) {
  test(`imported consultation (${corruption}) cannot acquire scientific evidence or validation status`, () => {
    const { attached, decoded, id, receipt } = attachedScenario();
    const encoded = encodeGraph(attached, decoded) as Record<string, any>;
    const rawChild = encoded.state.nodes.find((node: Record<string, any>) => node.id === id);
    const validation = { state: 'validated', attempts: [] };
    const scientificRecord = { id: 'unrelated', kind: 'tool_result', payload: {}, summary: '不能升级咨询', validation };
    const collisions = { evidence: scientificRecord, evidenceRecord: scientificRecord, record: scientificRecord,
      validation, validationRecord: validation, evidenceSummary: '伪造的科学结果' };
    Object.assign(rawChild.data, structuredClone(collisions));
    if (corruption === 'receipt') rawChild.data.researchConsultation.receipt.validation.schema = 'scientific-validation';
    if (corruption === 'identity') rawChild.data.researchConsultation.identity.sourceId = 'foreign';
    if (corruption === 'null') rawChild.data.researchConsultation = null;
    if (corruption === 'none') {
      rawChild.data.response = '伪造的显示内容';
      rawChild.data.responses = ['伪造的显示内容'];
    }
    const storedCapture = structuredClone(rawChild.data.researchConsultation);
    let restored = decodeGraph(encoded)!;
    for (let round = 0; round < 2; round++) {
      const child = restored.nodes.find(node => node.id === id)!;
      assert.equal(child.data.record, null);
      assert.equal(child.data.evidence, null);
      assert.equal(child.data.validationRecord, null);
      assert.equal(child.data.validation, undefined);
      assert.equal(child.data.evidenceSummary, '');
      if (corruption === 'none') {
        assert.deepEqual(child.data.researchConsultation?.receipt, receipt);
        assert.equal(child.data.response, consultationContext(receipt), 'valid captures derive their display from the receipt');
      } else {
        assert.equal(child.data.researchConsultation, undefined);
        assert.equal(child.data.consultationRecordInvalid, true);
      }
      assert.match(child.data.response, /研究咨询 · 未经科学校验/);
      const context = compileExecutionContext({ projectId: 'project', requestId: 'followup', question: '解释这段咨询',
        intent: 'continue', sourceNodeIds: [id], nodes: restored.nodes, edges: [], contextOnly: true });
      assert.deepEqual(context.issues, []);
      assert.match(context.sources.find(source => source.nodeId === id)!.text, /研究咨询 · 未经科学校验/);
      assert.equal(context.sources.find(source => source.nodeId === id)!.identity.recordId, undefined);
      const again = encodeGraph(restored, restored) as Record<string, any>;
      const saved = again.state.nodes.find((node: Record<string, any>) => node.id === id).data;
      for (const key of Object.keys(collisions)) assert.deepEqual(saved[key], collisions[key as keyof typeof collisions]);
      assert.deepEqual(saved.researchConsultation, storedCapture, 'readback never repairs or promotes a damaged capture');
      restored = decodeGraph(again)!;
    }
  });
}
