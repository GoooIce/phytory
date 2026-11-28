import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildOpportunityPrompt, OPPORTUNITY_DIMENSIONS, resolveOpportunityCitation, type OpportunityReceipt } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';
import { projectResearchOpportunity } from './research-opportunity.ts';
import { attachResearchOpportunity } from './canvas-research-opportunity.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { compileExecutionContext } from './execution-context.ts';
import { emptyHistory } from './history.ts';
import { useWorkbench } from '../store.ts';
import { canReconnectEdge, reconnectedEdge } from './graph.ts';
import { previewOpportunity } from './research-preview.ts';
import { historicalOpportunityTarget, opportunityReadback, opportunityRecordTarget, researchEvidenceLocator, resolveCurrentResearchLocator,
  resolveResearchLocator, resolveResearchRecord } from './research-evidence-locator.ts';
import { opportunityCaptureId } from './research-opportunity-record.ts';

function scenario() {
  const sourceText = 'A transferable encoder.';
  const hash = createHash('sha256').update(sourceText).digest('hex');
  const source = { ok: true as const, protocol: 'research-opportunity.v1' as const, callId: 'source', snapshot: {
    kind: 'source-snapshot.v1' as const, requestedUrl: 'https://example.org/method', resolvedUrl: 'https://example.org/method',
    fetchedAt: '2026-11-08T00:00:00Z', httpStatus: 200, contentType: 'text/plain', charset: 'utf-8', title: 'Encoder',
    sourceVersion: null, redirects: [], text: sourceText,
    capture: { bodyComplete: true, bytesRetained: 23, rawBodySha256: hash, extractionComplete: true,
      textSha256: hash, extractor: 'text-v1', limitations: [] } }, citationSpans: [
        { kind: 'source-text' as const, callId: 'source', textSha256: hash, start: 0, end: 23, quote: sourceText } ] };
  const statement = { text: '这项方法提供了表征设计的可检验线索，玉米适配尚未知。', citations: [
    { kind: 'source-text' as const, callId: 'source', textSha256: hash, start: 0, end: 23, quote: sourceText } ] };
  const receipt: OpportunityReceipt = { ok: true, protocol: 'research-opportunity.v1', kind: 'opportunity-control-receipt.v1',
    binding: { taskId: 'attempt', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1, publicationCallId: 'publish' },
    product: { kind: 'research-opportunity-product.v1', sourceKind: 'computational_method', disposition: 'conditional', goalRelevance: statement,
      applicability: OPPORTUNITY_DIMENSIONS.map(dimension => ({ dimension, status: 'unknown', reasoning: statement, missing: ['需要核对本地数据要求'] })),
      gaps: ['数据概况不可得；尚未运行，也未验证本地收益'], sourceClaims: [], proposal: { question: '该表征能否改善材料级配对响应预测？', rationale: statement,
        tradeoff: '是否值得投入下一步数据适配检查', prerequisites: ['核对基因身份和配对'], baselineOrControl: '现有材料级模型',
        independentUnit: '独立材料', failureOrStopCondition: '身份无法保证则停止', unknowns: ['实际兼容性未知'] }, sourceCallIds: ['source'], profileCallIds: [] },
    sourceSnapshots: [source], profileSnapshots: [], validation: { schema: 'opportunity-control-validation.v1', ok: true } };
  const goal = { text: ' \n 研究低氮新方法\n ', sourceUrl: 'https://example.org/method', protocol: 'research-opportunity.v1' as const, maxCalls: 12, deadlineMs: 180000 };
  const prompt = buildOpportunityPrompt({ goal: goal.text, sourceUrl: goal.sourceUrl });
  const execution: CanvasExecution = { version: 1, projectId: 'original', nodeId: 'request', attemptId: 'attempt', startedAt: 'today',
    delivery: 'accepted', observation: 'completed', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1,
    task: { taskId: 'attempt', protocol: 'research-opportunity.v1', maxCalls: 12, deadlineMs: 180000 } };
  const draft = prepareCanvasDraft({ projectId: 'original', requestId: 'request', intent: 'root', sourceNodeIds: [], nodes: [], edges: [],
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null }, now: 'today', researchGoal: goal });
  const decoded = decodeGraph({ futureEnvelope: 'KEEP', state: { futureState: 'KEEP', nodes: [
    { id: 'request', data: { question: goal.text, questionDraft: draft, canvasExecution: execution, futureNode: 'KEEP' } },
  ], edges: [] } })!;
  const graph = { ...decoded, source: 'project' as const, projectId: 'original' };
  const result = (callId: string, value: unknown) => ({ message: { toolCallId: callId, source: { kind: 'tool', callId }, isError: false,
    content: [{ type: 'text', text: JSON.stringify(value) }] } });
  const events = [
    { type: 'session', id: 'session' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'user', source: { kind: 'user', rpcId: 'rpc' }, content: [{ type: 'text', text: prompt }] } },
    { type: 'tool/call', seq: 3, data: { callId: 'source', name: 'read_opportunity_source', arguments: '{}' } },
    { type: 'tool/result', seq: 4, data: result('source', source) },
    { type: 'tool/call', seq: 5, data: { callId: 'publish', name: 'publish_research_opportunity', arguments: JSON.stringify({ product: receipt.product }) } },
    { type: 'tool/result', seq: 6, data: result('publish', receipt) },
    { type: 'tool/call', seq: 7, data: { callId: 'end', name: 'end_research_opportunity', arguments: JSON.stringify({ outcome: 'completed', gaps: [] }) } },
    { type: 'tool/result', seq: 8, data: result('end', { ok: true, protocol: 'research-opportunity.v1', taskId: 'attempt', requestId: 'rpc', outcome: 'completed', publicationCallIds: ['publish'], gaps: [] }) },
    { type: 'turn/end', seq: 9, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const view = { execution, log: events.map(event => JSON.stringify(event)).join('\n') };
  return { execution, graph, decoded, receipt, events, view };
}

test('actual paired native research receipts become independently persisted non-evidence cards on their original canvas', async () => {
  const { execution, graph, decoded, receipt, view } = scenario();
  const projection = await projectResearchOpportunity(view);
  assert.equal(projection.state, 'completed');
  const next = attachResearchOpportunity(graph, execution, projection)!;
  assert.ok(next);
  const restored = { ...decodeGraph(encodeGraph(next, decoded))!, source: 'project' as const, projectId: 'original' };
  const card = restored.nodes.find(node => node.id !== 'request')!;
  assert.deepEqual(card.data.researchOpportunity?.receipt, receipt);
  assert.equal(card.data.record, null);
  assert.equal(card.data.evidence, null);
  assert.equal(card.data.validation, undefined);
  assert.equal(restored.envelope.futureEnvelope, 'KEEP');
  assert.equal(restored.graphRecord.futureState, 'KEEP');
  assert.equal(attachResearchOpportunity(restored, execution, projection), restored, 'reload readback cannot duplicate a card');
});

test('the read-only preview suggests verifying an unknown sample unit from the matching opportunity receipt', async () => {
  const { view } = scenario();
  const projection = await projectResearchOpportunity(view);
  const { data } = previewOpportunity(projection);
  const [first] = data.questions;
  assert.match(first.prompt, /样本单位/);
  assert.equal(first.sourceId, 'publish');
  assert.ok(data.sources.some(source => source.id === 'source' && source.notes.includes('完整正文捕获')));
  assert.ok(data.sources.some(source => source.id === first.sourceId));
  assert.ok(data.questions.length <= 3);
  assert.deepEqual(previewOpportunity(await projectResearchOpportunity({ execution: view.execution })).data.questions, []);
});

test('opportunity citation readback exposes the actual target and rejects altered ranges, hashes and profile versions', () => {
  const { receipt } = scenario();
  const [reference] = receipt.sourceSnapshots[0].citationSpans;
  const source = resolveOpportunityCitation(reference, receipt);
  assert.ok(source.ok && source.kind === 'source-text');
  assert.equal(source.snapshot.text.slice(reference.start, reference.end), 'A transferable encoder.');
  assert.deepEqual(resolveOpportunityCitation({ ...reference, callId: 'missing' }, receipt), { ok: false, reason: 'missing_target' });
  assert.deepEqual(resolveOpportunityCitation({ ...reference, end: 24 }, receipt), { ok: false, reason: 'range_mismatch' });
  assert.deepEqual(resolveOpportunityCitation({ ...reference, textSha256: '0'.repeat(64) }, receipt), { ok: false, reason: 'hash_mismatch' });
  const unicodeReceipt = structuredClone(receipt);
  unicodeReceipt.sourceSnapshots[0].snapshot.text = 'a🌽b';
  assert.deepEqual(resolveOpportunityCitation({ ...reference, start: 2, end: 4, quote: '\uDF3Db' }, unicodeReceipt),
    { ok: false, reason: 'range_mismatch' });

  receipt.profileSnapshots.push({ ok: true, protocol: 'research-opportunity.v1', callId: 'profile', profile: {
    kind: 'dataset-profile.v1', datasetVersion: 'ds-example', observedAt: '2026-11-08T00:00:00Z',
    fields: { dataset_version: 'ds-example', 'sample/unit': null }, limitations: [],
  } });
  const profileRef = { kind: 'dataset-profile' as const, callId: 'profile', datasetVersion: 'ds-example', pointer: '/sample~1unit' };
  const profile = resolveOpportunityCitation(profileRef, receipt);
  assert.ok(profile.ok && profile.kind === 'dataset-profile');
  assert.equal(profile.value, null);
  assert.deepEqual(resolveOpportunityCitation({ ...profileRef, datasetVersion: 'stale' }, receipt), { ok: false, reason: 'version_mismatch' });
  assert.deepEqual(resolveOpportunityCitation({ ...profileRef, pointer: '/absent' }, receipt), { ok: false, reason: 'missing_target' });
});

test('the native locator keeps identical publication and input call IDs bound to their own task and attempt', async () => {
  const { view, graph, receipt, execution } = scenario();
  const first = await projectResearchOpportunity(view);
  const firstGraph = attachResearchOpportunity(graph, execution, first)!;
  const secondReceipt = structuredClone(receipt);
  const secondBinding = secondReceipt.binding;
  Object.assign(secondBinding, { sessionId: 'second-session', taskId: 'second-task', requestId: 'second-rpc', userMessageId: 'second-user' });
  const secondExecution: CanvasExecution = { ...execution, nodeId: 'other-request', attemptId: 'second-attempt',
    sessionId: secondBinding.sessionId, requestId: secondBinding.requestId, userMessageId: secondBinding.userMessageId,
    task: { ...execution.task!, taskId: secondBinding.taskId } };
  const second = { ...first, receipts: [secondReceipt] };
  const owner = (value: CanvasExecution) => ({ projectId: value.projectId, requestNodeId: value.nodeId, attemptId: value.attemptId });
  const secondNodeId = opportunityCaptureId(secondReceipt);
  const [secondNode] = decodeGraph({ nodes: [{ id: secondNodeId, data: { question: 'Second task', researchOpportunity: {
    version: 1, identity: { ...owner(secondExecution), sourceId: secondNodeId }, receipt: secondReceipt,
  } } }], edges: [] })!.nodes;
  const nodes = [...firstGraph.nodes, secondNode];
  const firstView = { execution, opportunity: first };
  const secondView = { execution: secondExecution, opportunity: second };
  const anchor = (binding: OpportunityReceipt['binding'], e: CanvasExecution) => researchEvidenceLocator(owner(e), binding,
    { kind: 'source-text', citation: receipt.sourceSnapshots[0].citationSpans[0] });
  const firstAnchor = anchor(receipt.binding, execution);
  const secondAnchor = anchor(secondBinding, secondExecution);
  const resolvedA = resolveResearchLocator(firstAnchor, firstView, nodes);
  const resolvedB = resolveResearchLocator(secondAnchor, secondView, nodes);
  assert.ok(resolvedA.ok && resolvedA.nodeId === opportunityCaptureId(receipt));
  assert.ok(resolvedB.ok && resolvedB.nodeId === secondNodeId);
  assert.notEqual(firstAnchor.id, secondAnchor.id);
  for (const rejected of [resolveResearchLocator(firstAnchor, secondView, nodes),
    resolveResearchLocator({ ...secondAnchor, attemptId: firstAnchor.attemptId }, secondView, nodes)]) {
    assert.ok(!rejected.ok && rejected.reason === 'scope_mismatch');
  }
  const missing = resolveResearchLocator(firstAnchor, firstView, [secondNode]);
  assert.ok(!missing.ok && missing.reason === 'missing_target');
});

test('a newly verified publication clears obsolete citation rejection reasons after repair', async () => {
  const { execution, events, receipt } = scenario();
  const product = structuredClone(receipt.product);
  const citation = product.goalRelevance.citations[0];
  assert.ok(citation.kind === 'source-text');
  citation.textSha256 = '0'.repeat(64);
  const rejected = [...events.slice(0, 5),
    { type: 'tool/call', seq: 5, data: { callId: 'first-publication', name: 'publish_research_opportunity', arguments: JSON.stringify({ product }) } },
    { type: 'tool/result', seq: 6, data: { message: { toolCallId: 'first-publication', source: { kind: 'tool', callId: 'first-publication' },
      isError: true, content: [{ type: 'text', text: '{"ok":false}' }] } } },
  ];
  const read = (rows: unknown[]) => projectResearchOpportunity({ execution, log: rows.map(row => JSON.stringify(row)).join('\n') });
  const beforeRepair = await read(rejected);
  assert.equal(beforeRepair.receipts.length, 0);
  assert.match(beforeRepair.citationIssues?.join() ?? '', /SHA-256/);
  const afterRepair = await read([...rejected, ...events.slice(5).map(event => ({ ...event, seq: event.seq! + 2 }))]);
  assert.equal(afterRepair.state, 'completed');
  assert.deepEqual(afterRepair.receipts, [receipt]);
  assert.deepEqual(afterRepair.citationIssues ?? [], []);
});

test('projected and legacy saved source ownership edges cannot be reconnected, while context wires remain editable', async () => {
  const { execution, graph, decoded, view } = scenario();
  const projection = await projectResearchOpportunity(view);
  const attached = attachResearchOpportunity(graph, execution, projection)!;
  const extra = decodeGraph({ nodes: [
    { id: 'other-request', data: { question: 'Another request' } },
    { id: 'followup', data: { question: 'Follow-up' } },
  ], edges: [] })!.nodes;
  const origin = attached.edges[0];
  const nodes = [...attached.nodes, ...extra];
  const assertProtected = (edge: typeof origin, currentNodes: typeof nodes, edges: typeof attached.edges) => {
    assert.equal(canReconnectEdge(edge), false, 'the visible edge cannot expose reconnect handles');
    assert.equal(reconnectedEdge(edge, { source: 'other-request', target: edge.target }, currentNodes, edges), null);
    assert.equal(reconnectedEdge(edge, { source: edge.source, target: 'followup' }, currentNodes, edges), null);
    assert.notEqual(edge.data.isEvidenceLineage, true);
  };
  assertProtected(origin, nodes, attached.edges);
  const context = { id: 'explicit-context', source: origin.target, target: 'followup', data: { future: { keep: true } } };
  assert.equal(canReconnectEdge(context), true);
  assert.deepEqual(reconnectedEdge(context, { source: 'other-request', target: 'followup' }, nodes, [...attached.edges, context]),
    { ...context, source: 'other-request' });

  const saved = encodeGraph({ ...attached, nodes, edges: [origin, context] }, decoded) as any;
  const rawOrigin = saved.state.edges.find((edge: any) => edge.id === origin.id);
  rawOrigin.data = {}; // The original persisted, unflagged ownership edge.
  rawOrigin.futureEnvelope = { keep: 'edge envelope' };
  const legacy = decodeGraph(saved)!;
  assertProtected(legacy.edges.find(edge => edge.id === origin.id)!, legacy.nodes, legacy.edges);
  rawOrigin.data.future = { keep: 'edge data' };
  saved.state.edges.find((edge: any) => edge.id === context.id).data.future = { keep: 'context data' };
  const restored = decodeGraph(saved)!;
  assertProtected(restored.edges.find(edge => edge.id === origin.id)!, restored.nodes, restored.edges);
  const restoredContext = restored.edges.find(edge => edge.id === context.id)!;
  assert.equal(canReconnectEdge(restoredContext), true);
  const rewired = reconnectedEdge(restoredContext, { source: 'other-request', target: 'followup' }, restored.nodes, restored.edges);
  assert.ok(rewired);
  const encodedAgain = encodeGraph({ ...attached, nodes: restored.nodes,
    edges: restored.edges.map(edge => edge.id === rewired.id ? rewired : edge) }, restored) as any;
  const savedAgain = encodedAgain.state.edges.find((edge: any) => edge.id === origin.id);
  assert.deepEqual(savedAgain.data.future, { keep: 'edge data' });
  assert.deepEqual(savedAgain.futureEnvelope, { keep: 'edge envelope' });
  const savedContext = encodedAgain.state.edges.find((edge: any) => edge.id === context.id);
  assert.equal(savedContext.source, 'other-request');
  assert.deepEqual(savedContext.data.future, { keep: 'context data' });
});

test('history preserves current source capture and deletion ledger without resurrecting an explicitly removed card', async () => {
  const { execution, graph, view } = scenario();
  const projection = await projectResearchOpportunity(view);
  const attached = attachResearchOpportunity(graph, execution, projection)!;
  const capture = attached.nodes.find(node => node.data.researchOpportunity)!;
  useWorkbench.setState({ ...graph, readOnly: false, history: emptyHistory(), selectedIds: [], selectedId: null });
  useWorkbench.getState().record();
  useWorkbench.setState({ nodes: attached.nodes, edges: attached.edges });
  useWorkbench.getState().undo();
  let state = useWorkbench.getState();
  assert.deepEqual(state.nodes.find(node => node.id === capture.id)?.data.researchOpportunity, capture.data.researchOpportunity);
  assert.deepEqual(state.nodes.find(node => node.id === execution.nodeId)?.data.researchOpportunityIds, [capture.id]);
  useWorkbench.getState().redo();
  assert.ok(useWorkbench.getState().nodes.some(node => node.id === capture.id));
  useWorkbench.getState().deleteNodes([capture.id]);
  useWorkbench.getState().undo();
  state = useWorkbench.getState();
  assert.equal(state.nodes.some(node => node.id === capture.id), false);
  const current = { ...attached, nodes: state.nodes, edges: state.edges };
  assert.equal(attachResearchOpportunity(current, execution, projection), current, 'native readback respects the retained deletion ledger');
});

test('matching native wrappers cannot validate modified captured text under an old hash', async () => {
  const { view, events } = scenario();
  for (const event of events) {
    if (event.type !== 'tool/result') continue;
    const message = (event.data as any).message;
    const value = JSON.parse(message.content[0].text);
    if (value.snapshot) value.snapshot.text += ' Invented compatibility.';
    if (value.sourceSnapshots) value.sourceSnapshots[0].snapshot.text += ' Invented compatibility.';
    message.content[0].text = JSON.stringify(value);
  }
  const projected = await projectResearchOpportunity({ ...view, log: events.map(event => JSON.stringify(event)).join('\n') });
  assert.equal(projected.state, 'unknown');
  assert.deepEqual(projected.receipts, []);
});

test('a successful call after the protocol end cannot establish a completed research product', async () => {
  const { view, events } = scenario();
  const after = structuredClone(events[3]);
  after.seq = 9; (after.data as any).callId = 'late-read';
  const result = structuredClone(events[4]); result.seq = 10;
  const message = (result.data as any).message;
  message.toolCallId = 'late-read'; message.source.callId = 'late-read';
  const value = JSON.parse(message.content[0].text); value.callId = 'late-read'; message.content[0].text = JSON.stringify(value);
  events.splice(9, 0, after, result); events.at(-1)!.seq = 11;
  const projected = await projectResearchOpportunity({ ...view, log: events.map(event => JSON.stringify(event)).join('\n') });
  assert.equal(projected.state, 'unknown');
  assert.deepEqual(projected.receipts, []);
});

test('a failed native source read remains a failure with no invented product or scientific refutation', async () => {
  const { view, events } = scenario();
  const failure = { ok: false, protocol: 'research-opportunity.v1', callId: 'source',
    failure: { code: 'unsupported_type', message: 'PDF 暂不支持', httpStatus: 200, retryable: false } };
  (events[4].data as any).message.content[0].text = JSON.stringify(failure);
  events.splice(5, 2);
  const endCall = events[5].data as any;
  endCall.arguments = JSON.stringify({ outcome: 'unsupported', gaps: ['来源无法读取'] });
  (events[6].data as any).message.content[0].text = JSON.stringify({ ok: true, protocol: 'research-opportunity.v1', taskId: 'attempt',
    requestId: 'rpc', outcome: 'unsupported', publicationCallIds: [], gaps: ['来源无法读取'] });
  const projected = await projectResearchOpportunity({ ...view, log: events.map(event => JSON.stringify(event)).join('\n') });
  assert.equal(projected.state, 'unsupported');
  assert.deepEqual(projected.receipts, []);
  assert.deepEqual(projected.sourceFailures, [failure]);
});

test('a persisted card with unavailable native logs stays historical, and a clone never acquires fresh native authority', async () => {
  const { execution, graph, decoded, view } = scenario();
  const projection = await projectResearchOpportunity(view);
  const next = attachResearchOpportunity(graph, execution, projection)!;
  const restored = { ...decodeGraph(encodeGraph(next, decoded))!, source: 'project' as const, projectId: 'original' };
  const node = restored.nodes.find(node => node.data.researchOpportunity)!;
  const capture = node.data.researchOpportunity!;
  assert.equal(opportunityReadback(capture, { nodeId: node.id, projectId: 'original' }, { ...view, readError: '原生会话不可读取', opportunity: projection }), 'unavailable');
  assert.equal(capture.receipt.sourceSnapshots[0].snapshot.text, 'A transferable encoder.');
  assert.equal(opportunityReadback(capture, { nodeId: node.id, projectId: 'original' }, { ...view, opportunity: projection }), 'verified');
  assert.equal(opportunityReadback(capture, { nodeId: `${node.id}-copy`, projectId: 'original' }, { ...view, opportunity: projection }), 'historical_copy');
  const deleted = { ...restored, nodes: restored.nodes.filter(item => item.id !== node.id), edges: [] };
  assert.equal(attachResearchOpportunity(deleted, execution, projection), deleted, 're-reading never resurrects a deleted child');
  const recycled = { ...deleted, nodes: [...deleted.nodes, { ...node, data: { ...node.data, researchOpportunity: undefined, question: 'unrelated replacement' } }] };
  assert.equal(attachResearchOpportunity(recycled, execution, projection), null, 'a recycled node id cannot be overwritten by a late result');
});

test('an imported control capture cannot acquire scientific evidence status from colliding raw fields', async () => {
  const { execution, graph, decoded, view } = scenario();
  const projected = await projectResearchOpportunity(view);
  const encoded = encodeGraph(attachResearchOpportunity(graph, execution, projected)!, decoded) as any;
  const raw = encoded.state.nodes.find((node: any) => node.data.researchOpportunity);
  raw.data.evidence = { id: 'unrelated-record', kind: 'tool_result', payload: {}, summary: 'Not this control product' };
  raw.data.validation = { state: 'validated', attempts: [] };
  const imported = decodeGraph(encoded)!;
  const capture = imported.nodes.find(node => node.data.researchOpportunity)!;
  assert.equal(capture.data.record, null);
  assert.equal(capture.data.evidence, null);
  assert.equal(capture.data.validation, undefined);
  assert.deepEqual((encodeGraph(imported, imported) as any).state.nodes.find((node: any) => node.id === capture.id).data.evidence,
    raw.data.evidence, 'unknown or unrelated raw payload is preserved rather than rewritten as a scientific product');
});

test('a damaged persisted child ledger cannot erase deletion history and resurrect a product', async () => {
  const { execution, graph, decoded, view } = scenario();
  const projection = await projectResearchOpportunity(view);
  const saved = encodeGraph(attachResearchOpportunity(graph, execution, projection)!, decoded) as any;
  saved.state.nodes = saved.state.nodes.filter((node: any) => node.id === 'request');
  saved.state.edges = [];
  saved.state.nodes[0].data.researchOpportunityIds = 'damaged deletion ledger';
  const restored = { ...decodeGraph(saved)!, source: 'project' as const, projectId: 'original' };
  assert.equal(attachResearchOpportunity(restored, execution, projection), null);
  assert.equal(restored.nodes.length, 1);
});

test('explicit proposal wires carry a bounded unverified decision summary, while independent and source-mode prompts inherit nothing', async () => {
  const { execution, graph, decoded, view, receipt } = scenario();
  const before = structuredClone(receipt);
  const captured = attachResearchOpportunity(graph, execution, await projectResearchOpportunity(view))!;
  const stored = encodeGraph(captured, decoded) as any;
  const oldCard = stored.state.nodes.find((node: any) => node.data.researchOpportunity);
  oldCard.data.response = ''; oldCard.data.responses = [];
  oldCard.data.highlightMode = 'filter'; oldCard.data.highlights = [{ id: 'unsafe-highlight', text: 'A transferable encoder.' }];
  oldCard.data.branchContext = 'A transferable encoder.';
  const restored = decodeGraph(stored)!;
  const card = restored.nodes.find(node => node.data.researchOpportunity)!;
  const ordinary = decodeGraph({ nodes: [{ id: 'ordinary', data: { question: '普通问题', response: 'ORDINARY-CONTEXT' } }] })!.nodes[0];
  const input = { projectId: 'original', requestId: 'followup', question: '下一步应先核对什么？', nodes: [...restored.nodes, ordinary], edges: restored.edges };
  for (const intent of ['continue', 'branch', 'fan-in'] as const) {
    const result = compileExecutionContext({ ...input, intent, sourceNodeIds: intent === 'fan-in' ? [card.id, ordinary.id] : [card.id] });
    const carried = result.sources.find(source => source.nodeId === card.id)!;
    assert.match(carried.text, /该表征能否改善材料级配对响应预测/);
    assert.match(carried.text, /表征设计的可检验线索/);
    assert.match(carried.text, /有条件/);
    assert.match(carried.text, /数据概况不可得/);
    for (const boundary of ['待验证', '非科学证据', '未批准执行', '未采用', '未证明有效']) assert.ok(carried.text.includes(boundary));
    assert.match(carried.text, /https:\/\/example\.org\/method/);
    assert.ok(carried.text.includes(receipt.sourceSnapshots[0].snapshot.capture.textSha256));
    assert.doesNotMatch(carried.text, /A transferable encoder\./, 'raw source and quoted source claims do not become context');
    assert.ok(carried.text.length <= 6000, 'context is a bounded summary, not the complete control receipt');
    if (intent === 'fan-in') assert.match(result.text, /ORDINARY-CONTEXT/);
  }
  assert.equal(compileExecutionContext({ ...input, intent: 'root', sourceNodeIds: [] }).text, input.question);
  const sourceDraft = prepareCanvasDraft({ ...input, requestId: 'another-source', composition: graph.nodes[0].data.questionDraft!.composition,
    intent: 'root', sourceNodeIds: [], researchGoal: graph.nodes[0].data.questionDraft!.researchGoal, now: 'later' });
  assert.equal(sourceDraft.contextText, graph.nodes[0].data.questionDraft!.contextText);
  assert.deepEqual(card.data.researchOpportunity!.receipt, before, 'compiling context never edits the retained native capture');
});

test('历史来源卡在不同尝试和日志不可读时仍可查看，精确引用需核对当前原生凭据', async () => {
  const { execution, graph, view, receipt } = scenario();
  const opportunity = await projectResearchOpportunity(view);
  const attached = attachResearchOpportunity(graph, execution, opportunity)!;
  const card = attached.nodes.find(node => node.data.researchOpportunity)!;
  const context = { projectId: execution.projectId, selectedId: execution.nodeId, nodes: attached.nodes };
  const owner = { projectId: execution.projectId, requestNodeId: execution.nodeId, attemptId: execution.attemptId };
  const target = opportunityRecordTarget(owner, receipt);
  const locator = researchEvidenceLocator(owner, receipt.binding, { kind: 'source-text', citation: receipt.sourceSnapshots[0].citationSpans[0] });
  const unreadable = { ...view, opportunity, readError: '原生记录暂不可读' };
  assert.equal(resolveResearchRecord(target, execution, unreadable, context).ok, true);
  assert.equal(resolveCurrentResearchLocator(locator, unreadable, context).ok, false);
  assert.equal(resolveResearchRecord(target, execution, undefined, context).ok, true);

  const newer = { ...execution, attemptId: 'new-attempt', requestId: 'new-request', sessionId: 'new-session' };
  const nodes = attached.nodes.map(node => node.id === execution.nodeId ? { ...node, data: { ...node.data, canvasExecution: newer } } : node);
  const historical = historicalOpportunityTarget(newer, card.id, nodes);
  assert.ok(historical);
  const current = { ...context, nodes };
  assert.equal(resolveResearchRecord(historical, newer, { ...view, execution: newer, opportunity }, current).ok, true);
  assert.equal(resolveResearchRecord(historical, newer, undefined, current).ok, true);
  assert.equal(resolveResearchRecord(target, newer, { ...view, execution: newer, opportunity }, current).ok, false, 'a current-preview target cannot silently become historical');
  assert.equal(resolveCurrentResearchLocator(locator, { ...view, execution: newer, opportunity }, current).ok, false);
  assert.equal(opportunityReadback(card.data.researchOpportunity!, { projectId: current.projectId, nodeId: card.id },
    { ...view, execution: newer, opportunity }), 'mismatch');
  for (const changed of [{ requestId: 'recycled' }, { sessionId: 'recycled' }, { userMessageId: 'recycled' },
    { task: { ...execution.task!, taskId: 'recycled' } }, { turn: 2 }, { turnSeq: 22 }]) {
    assert.equal(opportunityReadback(card.data.researchOpportunity!, { projectId: context.projectId, nodeId: card.id },
      { ...view, execution: { ...execution, ...changed }, opportunity }), 'mismatch', 'stale receipts cannot establish new native authority');
  }
});

test('已保存的来源卡拒绝缺失、复用、复制或属于其他请求的目标', async () => {
  const { execution, graph, view } = scenario();
  const opportunity = await projectResearchOpportunity(view);
  const attached = attachResearchOpportunity(graph, execution, opportunity)!;
  const card = attached.nodes.find(node => node.data.researchOpportunity)!;
  const target = historicalOpportunityTarget(execution, card.id, attached.nodes)!;
  const context = { projectId: execution.projectId, selectedId: execution.nodeId, nodes: attached.nodes };
  assert.ok(resolveResearchRecord(target, execution, { ...view, opportunity }, context).ok);
  for (const nodes of [
    attached.nodes.filter(node => node.id !== card.id),
    attached.nodes.map(node => node.id === card.id ? { ...node, data: { ...node.data, researchOpportunity: undefined } } : node),
    attached.nodes.map(node => node.id === card.id ? { ...node, data: { ...node.data, researchOpportunity: { ...card.data.researchOpportunity!,
      receipt: { ...card.data.researchOpportunity!.receipt, product: { ...card.data.researchOpportunity!.receipt.product, gaps: ['changed'] } } } } } : node),
    [...attached.nodes, card],
  ]) {
    const before = structuredClone(nodes);
    assert.equal(resolveResearchRecord(target, execution, { ...view, opportunity }, { ...context, nodes }).ok, false);
    assert.deepEqual(nodes, before, 'navigation cannot write, repair or resurrect a saved record');
  }
  assert.equal(historicalOpportunityTarget({ ...execution, nodeId: 'other-request' }, card.id, attached.nodes), undefined);
  assert.equal(historicalOpportunityTarget(execution, 'missing', attached.nodes), undefined);
  const copy = { ...card, id: card.id + '-copy' };
  assert.equal(historicalOpportunityTarget(execution, copy.id, [...attached.nodes, copy]), undefined);
});

test('同一卡片中的来源摘录和数据概况字段分别核对原文与字段值', async () => {
  const { execution, graph, view, receipt } = scenario();
  const opportunity = await projectResearchOpportunity(view);
  const profileRef = { kind: 'dataset-profile' as const, callId: 'profile', datasetVersion: 'ds-example', pointer: '/sample~1unit' };
  receipt.product.goalRelevance.citations.push(profileRef);
  receipt.product.profileCallIds.push('profile');
  receipt.profileSnapshots.push({ ok: true, protocol: 'research-opportunity.v1', callId: 'profile', profile: {
    kind: 'dataset-profile.v1', datasetVersion: 'ds-example', observedAt: '2026-11-08T00:00:00Z',
    fields: { dataset_version: 'ds-example', 'sample/unit': null }, limitations: [],
  } });
  const nodeId = opportunityCaptureId(receipt);
  const owner = { projectId: execution.projectId, requestNodeId: execution.nodeId, attemptId: execution.attemptId };
  const target = opportunityRecordTarget(owner, receipt);
  assert.ok(target.kind === 'opportunity');
  const [card] = decodeGraph({ nodes: [{ id: nodeId, data: { researchOpportunity: target.capture } }], edges: [] })!.nodes;
  const context = { projectId: execution.projectId, selectedId: execution.nodeId, nodes: [...graph.nodes, card] };
  const current = { ...view, opportunity: { ...opportunity, receipts: [receipt] } };
  const sourceRef = receipt.sourceSnapshots[0].citationSpans[0];
  const source = researchEvidenceLocator(owner, receipt.binding, { kind: 'source-text', citation: sourceRef });
  const profile = researchEvidenceLocator(owner, receipt.binding, { kind: 'dataset-profile', citation: profileRef });
  const excerpt = resolveCurrentResearchLocator(source, current, context);
  assert.ok(excerpt.ok && excerpt.kind === 'opportunity' && excerpt.cited.kind === 'source-text');
  const field = resolveCurrentResearchLocator(profile, current, context);
  assert.ok(field.ok && field.kind === 'opportunity' && field.cited.kind === 'dataset-profile');
  assert.equal(field.cited.value, null, 'recorded unknown remains unknown');
  for (const citation of [{ ...sourceRef, end: 24 }, { ...sourceRef, textSha256: '0'.repeat(64) }, { ...sourceRef, quote: 'altered' }]) {
    assert.equal(resolveCurrentResearchLocator({ ...source, target: { kind: 'source-text', citation } }, current, context).ok, false);
  }
  for (const citation of [{ ...profileRef, datasetVersion: 'wrong-version' }, { ...profileRef, pointer: '/missing' }]) {
    assert.equal(resolveCurrentResearchLocator({ ...profile, target: { kind: 'dataset-profile', citation } }, current, context).ok, false);
  }
  assert.equal(resolveResearchRecord(target, execution, current, context).ok, true, 'a rejected exact address does not prohibit whole-card history reading');
});
