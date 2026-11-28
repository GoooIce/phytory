import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceForInvestigation, attachInvestigationArtifacts, investigationArtifactId } from './canvas-investigation.ts';
import type { InvestigationArtifactCandidate, ResearchInvestigationProjection } from './research-investigation.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { inspectCanvasDraft, prepareCanvasDraft } from './canvas-drafts.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { investigationVerification, VERIFICATION_GOAL } from './research-verification.ts';
import { goalBufferKey } from './research-goal-buffer.ts';

function artifact(call = 'publish-a', answer: Record<string, unknown> = { answer_type: 'entity_relations', entity: { type: 'gene', id: 'g' }, relations: [], caveats: [], dataset_version: 'frozen', tool_trace: [{ tool: 'query_edges', params: { src_type: 'gene', src_id: 'g', condition: 'ln', limit: 5 } }] }): InvestigationArtifactCandidate {
  const identity = { protocol: 'investigation.v1' as const, taskId: 'task', sessionId: 's', requestId: 'rpc', userMessageId: 'user', turn: 1,
    turnSeq: 1, stepId: `step:${call}`, startCallId: `start:${call}`, publicationCallId: call, publicationCallSeq: 10, publicationResultSeq: 11, inputCallIds: ['data'] };
  return { answer, validation: { ok: true, errors: [] }, tools: [], scopeDigest: 'digest', identity,
    publications: [{ name: 'publish_research_answer', callId: call, callSeq: 10, resultSeq: 11, isError: false,
      call: JSON.stringify({ answer }), result: JSON.stringify({ ok: true, artifact: { publication_call_id: call, answer, validation: { ok: true, errors: [] } } }) }] };
}
function request() {
  const draft = prepareCanvasDraft({ requestId: 'node', projectId: 'p', composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'frozen' },
    researchGoal: { text: '研究 g', maxCalls: 12, deadlineMs: 180000, protocol: 'investigation.v1' }, intent: 'root', sourceNodeIds: [], nodes: [], edges: [], now: 'today' });
  const execution: CanvasExecution = { version: 1, projectId: 'p', nodeId: 'node', attemptId: 'attempt', startedAt: 'today', delivery: 'accepted',
    observation: 'running', sessionId: 's', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1,
    task: { taskId: 'task', maxCalls: 12, deadlineMs: 180000, protocol: 'investigation.v1', datasetVersion: 'frozen' } };
  const decoded = decodeGraph({ futureEnvelope: 'keep', state: { futureState: 'keep', nodes: [{ id: 'node', data: { questionDraft: draft, canvasExecution: execution, futureNode: 'keep' } }], edges: [] } })!;
  const graph = { ...decoded, nodes: decoded.nodes, edges: decoded.edges, source: 'project' as const, projectId: 'p' };
  const projection: ResearchInvestigationProjection = { state: 'partial', issues: [], raw: {}, steps: [], artifacts: [artifact(), artifact('publish-b')] };
  return { graph, decoded, execution, projection };
}

test('部分调查的核验分支逐字保留原判据，核验条件与来源随草稿保存和复核', () => {
  const { graph, execution, projection } = request();
  const pair = { src: { type: 'gene', id: 'g' }, dst: { type: 'metabolite', id: 'm' } };
  const gap = '正常氮没有核验';
  const statement = '  只核对 g 与 m。\n显著反向才反驳，p_adj > 0.05 为不确定。\n';
  projection.artifacts = [artifact('pair-pub', { answer_type: 'evidence_bundle', dataset_version: 'frozen', condition: 'ln', pair,
    direct: { status: 'not_found', total: 0, edges: [] }, caveats: ['原卡判据'], tool_trace: [] })];
  projection.end = { callId: 'stop', resultSeq: 18, outcome: 'partial', remainingGaps: [gap] };
  execution.endSeq = 20;
  execution.observation = 'completed';
  graph.nodes[0].data.canvasExecution = { ...execution };
  const attached = attachInvestigationArtifacts(graph, execution, projection)!;
  const context = { projectId: 'p', selectedId: 'node', nodes: attached.nodes };
  const turn = { index: 0, turn: 1, question: '发现配对', response: statement, itemIds: [], tools: [], requestId: 'rpc', userMessageId: 'user', startSeq: 1, endSeq: 20 };
  const view = { execution, investigation: projection, observation: { sessionId: 's', turn, status: 'completed' as const, approvals: [] } };
  const source = investigationVerification(view, context);
  assert.ok(source);
  const chosen = source.pairs[0];
  const owner = { projectId: 'p', intent: 'branch' as const, sourceNodeIds: [chosen.nodeId] };
  const draft = prepareCanvasDraft({ ...owner, nodes: attached.nodes, edges: attached.edges, requestId: 'branch', now: 'now',
    composition: { ...pair, mode: 'pair', direction: 'out', condition: 'nn', datasetVersion: chosen.datasetVersion },
    researchGoal: { text: VERIFICATION_GOAL, maxCalls: 12, deadlineMs: 180000 },
    researchRevision: { version: 1, ...source.origin, at: 'now', verification: { sourceNodeId: chosen.nodeId, gap, statement: source.statement,
      criterion: { kind: 'public-statement', version: 1, ...source.publicStatement!, start: 0, end: statement.length, selectedByResearcher: true } } } });
  const checked = inspectCanvasDraft(draft, { projectId: 'p', nodes: attached.nodes, edges: attached.edges });
  assert.deepEqual(checked.reconciliation, []);
  assert.ok(checked.compilation.text.includes(statement));
  assert.ok(checked.compilation.text.includes(gap));
  assert.match(checked.compilation.text, /gene:g → metabolite:m · 正常氮（nn）· frozen/);
  assert.equal(investigationVerification({ ...view, readError: '断开' }, context), null);
  assert.equal(investigationVerification({ ...view, observation: { ...view.observation, turn: { ...turn, requestId: 'other' } } }, context), null);
  assert.equal(investigationVerification(view, { ...context, selectedId: 'other' }), null);
  const withoutPair = { ...context, nodes: context.nodes.filter(node => node.id !== chosen.nodeId) };
  assert.equal(investigationVerification(view, withoutPair), null);
  assert.ok(inspectCanvasDraft(draft, { ...withoutPair, edges: [] }).reconciliation.length);
  assert.ok(inspectCanvasDraft({ ...draft, composition: { ...draft.composition, dst: { type: 'metabolite', id: 'other' } } },
    { ...context, edges: attached.edges }).reconciliation.length);
  const toolOnly = investigationVerification({ ...view, observation: { ...view.observation, turn: { ...turn, response: '' } } }, context);
  assert.equal(toolOnly?.publicStatement, null);
  assert.equal(toolOnly?.statement, '');
  assert.ok(toolOnly?.publications.some(item => item.field === 'caveat' && item.text === '原卡判据'));
  assert.notEqual(goalBufferKey({ ...owner, verificationScope: ['attempt', gap, 'nn'] }), goalBufferKey({ ...owner, verificationScope: ['attempt', gap, 'ln'] }));
});

test('each publication has an independent full capture identity and its own repair audit', () => {
  const a = artifact(), b = artifact('publish-b');
  const failed = { answer: { ...a.answer, dataset_version: 'wrong' } };
  a.publications.unshift({ name: 'publish_research_answer', callId: 'repair-1', callSeq: 8, resultSeq: 9, isError: false,
    call: JSON.stringify(failed), result: JSON.stringify({ ok: false, errors: [{ code: 'DATASET_VERSION_MISMATCH', message: 'wrong version' }] }) });
  const record = evidenceForInvestigation(a)!, other = evidenceForInvestigation(b)!;
  assert.notEqual(record.id, other.id); assert.equal(record.findingKey, other.findingKey);
  assert.equal(record.validation?.state, 'repaired'); assert.equal(record.validation?.attempts.length, 2);
  assert.equal(other.validation?.state, 'validated'); assert.equal(other.validation?.attempts.length, 1);
  assert.match(record.raw!, /publication_call_id/); assert.doesNotMatch(record.raw!, /submit_answer/);
  assert.equal(record.provenance.research?.stepId, a.identity.stepId);
  a.validation.ok = false; assert.equal(evidenceForInvestigation(a), null);
});

test('a native plain-text publication error stays in repair history without hiding a later accepted product', () => {
  const a = artifact();
  a.publications.unshift({ name: 'publish_research_answer', callId: 'failed-call', callSeq: 8, resultSeq: 9, isError: true,
    call: JSON.stringify({ answer: a.answer }), result: 'Error: native checkpoint temporarily unavailable' });
  const record = evidenceForInvestigation(a);
  assert.ok(record);
  assert.equal(record.validation?.state, 'repaired');
  assert.equal(record.validation?.attempts[0].ok, false);
  assert.equal(record.validation?.attempts[0].raw, a.publications[0].result);
  assert.equal(record.validation?.attempts[1].ok, true);
});

test('two products project only into the original request, preserve unknown fields, and never recreate deleted children', () => {
  const { graph, decoded, execution, projection } = request();
  const next = attachInvestigationArtifacts(graph, execution, projection)!;
  assert.equal(next.nodes.length, 3); assert.equal(next.edges.length, 2);
  assert.equal(next.nodes[0].data.answeredByNodeId, undefined, 'legacy single-answer link is not overloaded');
  assert.equal(attachInvestigationArtifacts(next, execution, projection), next, 'repeated observation is idempotent');
  const encoded = encodeGraph(next, decoded) as any;
  assert.equal(encoded.futureEnvelope, 'keep'); assert.equal(encoded.state.futureState, 'keep'); assert.equal(encoded.state.nodes[0].data.futureNode, 'keep');
  const restored = { ...decodeGraph(encoded)!, source: 'project' as const, projectId: 'p' };
  assert.equal(attachInvestigationArtifacts(restored, execution, projection), restored, 'reload keeps capture and deletion identities');
  const id = investigationArtifactId(projection.artifacts[0]);
  const deleted = { ...next, nodes: next.nodes.filter(node => node.id !== id), edges: next.edges.filter(edge => edge.target !== id) };
  assert.equal(attachInvestigationArtifacts(deleted, execution, projection), deleted);
  assert.equal(attachInvestigationArtifacts({ ...graph, projectId: 'other' }, execution, projection), null);
  assert.equal(attachInvestigationArtifacts({ ...graph, nodes: [] }, execution, projection), null);
  const foreign = structuredClone(projection); foreign.artifacts[0].identity.requestId = 'foreign';
  assert.equal(attachInvestigationArtifacts(graph, execution, foreign), null);
  assert.equal(graph.nodes.length, 1);
});

test('verified explanation choice is additive provenance outside the scientific answer', () => {
  const a = artifact();
  a.explanation = { proposal_call_id: 'proposal', question_call_id: 'question', focus: 'adjustment_robust', rejected: 'adjustment_sensitive',
    reason: 'human reason', source: { step_id: 'first', publication_call_id: 'first-pub', data_call_id: 'first-data' },
    pair: { src: { type: 'gene', id: 'g' }, dst: { type: 'metabolite', id: 'm' } } };
  const before = structuredClone(a.answer);
  const record = evidenceForInvestigation(a)!;
  assert.deepEqual(record.provenance.research?.explanation, a.explanation);
  assert.deepEqual(a.answer, before);
});

test('explanation provenance survives canvas storage and idempotent observation', () => {
  const { graph, decoded, execution, projection } = request();
  projection.artifacts[1].explanation = { proposal_call_id: 'proposal', question_call_id: 'question', focus: 'adjustment_robust', rejected: 'adjustment_sensitive',
    reason: 'user choice', source: { step_id: 'first', publication_call_id: 'first-pub', data_call_id: 'first-data' },
    pair: { src: { type: 'gene', id: 'g' }, dst: { type: 'metabolite', id: 'm' } } };
  const attached = attachInvestigationArtifacts(graph, execution, projection)!;
  const encoded = encodeGraph(attached, decoded);
  const restored = { ...decodeGraph(encoded)!, source: 'project' as const, projectId: 'p' };
  const node = restored.nodes.find(item => item.id === investigationArtifactId(projection.artifacts[1]));
  assert.deepEqual(node?.data.record?.provenance.research?.explanation, projection.artifacts[1].explanation);
  assert.equal(attachInvestigationArtifacts(restored, execution, projection), restored);
});
