import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceForInvestigation } from './canvas-investigation.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { decodeGraph } from './model.ts';
import { investigationRecordTarget, researchEvidenceLocator, resolveCurrentResearchLocator, resolveResearchRecord,
  resolveResearchLocatorOrigin, resolveResearchRecordRequest } from './research-evidence-locator.ts';
import type { InvestigationArtifactCandidate, ResearchInvestigationProjection } from './research-investigation.ts';
import { useWorkbench } from '../store.ts';

function scenario() {
  const identity: InvestigationArtifactCandidate['identity'] = { protocol: 'investigation.v1', taskId: 'task', sessionId: 'session',
    requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 4, stepId: 'step', startCallId: 'start', publicationCallId: 'publish',
    publicationCallSeq: 15, publicationResultSeq: 16, inputCallIds: ['bundle'] };
  const answer = { answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    confounder: { status: 'not_run', reason: 'recorded gap' } };
  const artifact: InvestigationArtifactCandidate = { identity, answer, validation: { ok: true }, scopeDigest: 'scope', tools: [],
    publications: [{ name: 'publish_research_answer', callId: 'publish', call: JSON.stringify({ answer }), callSeq: 15,
      resultSeq: 16, isError: false, result: JSON.stringify({ ok: true, artifact: { publication_call_id: 'publish', validation: { ok: true }, answer } }) }] };
  const execution: CanvasExecution = { version: 1, projectId: 'canvas', nodeId: 'request', attemptId: 'attempt', startedAt: 'today',
    delivery: 'accepted', observation: 'completed', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 4,
    task: { protocol: 'investigation.v1', taskId: 'task', datasetVersion: 'ds-example', maxCalls: 4, deadlineMs: 20000 } };
  const owner = { projectId: execution.projectId, requestNodeId: execution.nodeId, attemptId: execution.attemptId };
  const target = investigationRecordTarget(owner, artifact);
  assert.ok(target.kind === 'scientific');
  const evidence = evidenceForInvestigation(artifact)!;
  const draft = prepareCanvasDraft({ projectId: execution.projectId, requestId: execution.nodeId, intent: 'root', sourceNodeIds: [],
    nodes: [], edges: [], composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'ds-example' }, now: 'today' });
  const nodes = decodeGraph({ nodes: [
    { id: execution.nodeId, data: { questionDraft: draft, canvasExecution: execution } },
    { id: target.nodeId, data: { evidence, validation: evidence.validation, researchArtifact: target.identity } },
  ], edges: [] })!.nodes;
  const investigation: ResearchInvestigationProjection = { state: 'completed', artifacts: [artifact], steps: [], issues: [], raw: {} };
  const view = { execution, investigation };
  const context = { projectId: execution.projectId, selectedId: execution.nodeId, nodes };
  const locator = researchEvidenceLocator(owner, identity, { kind: 'evidence-row', datasetVersion: 'ds-example', row: { kind: 'confounder' } });
  return { execution, target, evidence, view, context, locator };
}

test('调查产物卡与预览共用归属核对，精确行另核对原生记录和内容', () => {
  const { target, execution, view, context, locator, evidence } = scenario();
  assert.equal(resolveResearchRecord(target, execution, view, context).ok, true);
  assert.equal(resolveCurrentResearchLocator(locator, view, context).ok, true);
  for (const changed of [{ ...view, readError: 'unreadable' }, { ...view, investigation: { ...view.investigation, state: 'unknown' as const } }]) {
    assert.equal(resolveResearchRecord(target, execution, changed, context).ok, true, 'whole-card reading does not claim fresh verification');
    assert.equal(resolveCurrentResearchLocator(locator, changed, context).ok, false);
  }
  const changed = { ...context, nodes: context.nodes.map(node => node.id === target.nodeId
    ? { ...node, data: { ...node.data, record: { ...evidence, provenance: { ...evidence.provenance, analysisId: 'changed' } } } } : node) };
  assert.equal(resolveResearchRecord(target, execution, view, changed).ok, true, 'whole-card navigation does not certify its contents');
  const rejected = resolveCurrentResearchLocator(locator, view, changed);
  assert.ok(!rejected.ok && rejected.reason === 'record_mismatch');
  assert.equal(resolveCurrentResearchLocator({ ...locator, target: { kind: 'evidence-row', datasetVersion: 'ds-example',
    row: { kind: 'relation', index: 0, edgeId: 'missing' } } }, view, context).ok, false, 'a missing row cannot fall back to whole-card success');
});

test('点击时重新核对画布、选中的请求、已保存的尝试和原生执行身份', () => {
  const { target, execution, view, context, locator } = scenario();
  const changedExecutions: CanvasExecution[] = [
    { ...execution, attemptId: 'new-attempt' }, { ...execution, requestId: 'new-request' }, { ...execution, sessionId: 'new-session' },
    { ...execution, userMessageId: 'new-user' }, { ...execution, turn: 2 }, { ...execution, turnSeq: 40 },
    { ...execution, task: { ...execution.task!, taskId: 'new-task' } },
  ];
  for (const current of [{ ...context, projectId: 'other-canvas' }, { ...context, selectedId: 'other-request' },
    { ...context, nodes: context.nodes.filter(node => node.id !== execution.nodeId) },
    { ...context, nodes: context.nodes.map(node => node.id === execution.nodeId ? { ...node, data: { ...node.data, questionDraft: undefined } } : node) },
    ...changedExecutions.map(canvasExecution => ({ ...context, nodes: context.nodes.map(node => node.id === execution.nodeId
      ? { ...node, data: { ...node.data, canvasExecution } } : node) })),
  ]) {
    assert.equal(resolveResearchRecord(target, execution, view, current).ok, false);
    assert.equal(resolveCurrentResearchLocator(locator, view, current).ok, false);
    assert.equal(resolveResearchRecordRequest(execution, view, current).ok, false);
  }
  for (const canvasExecution of changedExecutions) {
    const currentView = { ...view, execution: canvasExecution };
    assert.equal(resolveResearchRecord(target, execution, currentView, context).ok, false);
    assert.equal(resolveCurrentResearchLocator(locator, currentView, context).ok, false);
    assert.equal(resolveResearchLocatorOrigin(locator, currentView, context).ok, false);
  }
  assert.equal(resolveResearchRecord(target, execution, { ...view, orphaned: true }, context).ok, false);
});

test('所有入口都拒绝已删除、被复用或重复的科学记录节点', () => {
  const { target, execution, view, context, locator } = scenario();
  const card = context.nodes.find(node => node.id === target.nodeId)!;
  const withoutCard = context.nodes.filter(node => node.id !== target.nodeId);
  const missing = resolveResearchRecord(target, execution, view, { ...context, nodes: withoutCard });
  assert.ok(!missing.ok && missing.reason === 'missing_target' && missing.message.includes('产物节点已删除或尚未写回'));
  for (const nodes of [withoutCard, [...context.nodes, card],
    context.nodes.map(node => node.id === target.nodeId ? { ...node, data: { ...node.data, researchArtifact: undefined } } : node),
    context.nodes.map(node => node.id === target.nodeId ? { ...node, data: { ...node.data, researchArtifact: { otherOwner: true } } } : node),
    context.nodes.map(node => node.id === target.nodeId ? { ...node, data: { ...node.data, record: null } } : node),
  ]) {
    assert.equal(resolveResearchRecord(target, execution, view, { ...context, nodes }).ok, false);
    assert.equal(resolveCurrentResearchLocator(locator, view, { ...context, nodes }).ok, false);
  }
});

test('精确定位和返回保留原入口，使用已加载数据拒绝过期归属', t => {
  const { target, execution, view, context, locator } = scenario();
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('navigation must not fetch'); });
  const before = structuredClone({ context, view });
  const navigation = { locator, placement: JSON.stringify(['step', 'confounder', locator.id]) };
  const locatedContext = { ...context, selectedId: target.nodeId };
  assert.equal(resolveCurrentResearchLocator(navigation.locator, view, locatedContext, 'record').ok, true);
  assert.equal(resolveCurrentResearchLocator(navigation.locator, view, context, 'record').ok, false);
  assert.equal(resolveCurrentResearchLocator(navigation.locator, view, locatedContext).ok, false);
  useWorkbench.setState(context);
  useWorkbench.getState().focusNode(target.nodeId, { savedEvidence: true, researchLocator: navigation });
  const focused = useWorkbench.getState().focusRequest!;
  assert.equal(focused.id, target.nodeId);
  assert.equal(focused.savedEvidence, true);
  const returned = resolveResearchLocatorOrigin(navigation.locator, { ...view, readError: 'log unavailable' }, useWorkbench.getState());
  assert.ok(returned.ok && returned.nodeId === execution.nodeId, 'return needs ownership, not renewed content verification');
  useWorkbench.getState().focusNode(returned.nodeId, { researchLocator: navigation });
  assert.equal(useWorkbench.getState().selectedId, execution.nodeId);
  assert.deepEqual(useWorkbench.getState().focusRequest?.researchLocator, navigation);
  assert.notEqual(useWorkbench.getState().focusRequest?.nonce, focused.nonce);
  const switched = { ...locatedContext, projectId: 'other-canvas' };
  assert.equal(resolveCurrentResearchLocator(navigation.locator, view, switched, 'record').ok, false);
  assert.equal(resolveResearchLocatorOrigin(navigation.locator, view, switched).ok, false);
  assert.equal(resolveResearchRecord(target, execution, view, switched).ok, false);
  assert.deepEqual({ context, view }, before);
  assert.equal(fetch.mock.callCount(), 0);
});
