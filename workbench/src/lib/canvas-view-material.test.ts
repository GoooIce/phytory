import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidenceForTurn, identityForTurn } from './session-turns.ts';
import type { CanvasViewReceipt, SavedCanvasView } from './canvas-composed-view.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { canvasViewFigure, resolveCanvasViewMaterial, resolveCanvasViewPair } from './canvas-view-material.ts';
import { recordFromAnswer } from './evidence/record.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';
import { observeExecution } from './execution-observation.ts';
import { decodeGraph } from './model.ts';
import { createVerificationScope, verificationContext, type ResearchRevision } from './research-revision.ts';
import type { CanvasQuestionDraft } from './canvas-drafts.ts';

const run: CanvasExecution = { version: 1, projectId: 'canvas', nodeId: 'request', attemptId: 'attempt',
  startedAt: '2026-11-24', delivery: 'accepted', observation: 'completed', sessionId: 'session', requestId: 'rpc',
  userMessageId: 'user', turn: 1, turnSeq: 2 };
const src = { type: 'gene' as const, id: 'Zm00001d047204' }, dst = { type: 'metabolite' as const, id: 'M166T764' };
const draft: CanvasQuestionDraft = { version: 1, projectId: 'canvas', requestId: 'request', question: '检查配对', intent: 'root',
  composition: { mode: 'pair', src, dst, condition: 'nn', direction: 'out', datasetVersion: 'ds20261017.0' },
  sourceNodeIds: [], sourceSnapshots: [], contextText: '检查配对', createdAt: run.startedAt, updatedAt: run.startedAt };
const answer = { answer_type: 'evidence_bundle', dataset_version: 'ds20261017.0', condition: 'nn', pair: { src, dst },
  direct: { status: 'found', edges: [{ src, dst, edge_id: 'e-recorded', evidence: { stat_name: 'spearman_rho', stat_value: -0.3348,
    n_eff: 205, p_adj: 0.001, condition: 'nn' } }], returned: 1, total: 1 },
  confounder: { status: 'not_run' }, family: { status: 'not_run' }, narration: '判读原文', caveats: [], tool_trace: [] };
const toLog = () => [
  { type: 'session', seq: 1, id: 'session' },
  { type: 'turn/start', seq: 2, data: { turn: 1 } },
  { type: 'user/message', seq: 3, data: { id: 'user', source: { kind: 'user', rpcId: 'rpc' }, content: '检查配对' } },
  { type: 'tool/call', seq: 4, data: { name: 'submit_answer', callId: 'rejected', arguments: { answer } } },
  { type: 'tool/result', seq: 5, data: { message: { source: { kind: 'tool', callId: 'rejected' }, content: JSON.stringify({ ok: false, errors: [{ code: 'REJECTED' }] }) } } },
  { type: 'tool/call', seq: 6, data: { name: 'submit_answer', callId: 'accepted', arguments: { answer } } },
  { type: 'tool/result', seq: 7, data: { message: { source: { kind: 'tool', callId: 'accepted' }, content: JSON.stringify({ ok: true, answer }) } } },
  { type: 'turn/end', seq: 8, data: { turn: 1, reason: { kind: 'completed' } } },
].map(event => JSON.stringify(event)).join('\n');
const figure = { id: 'figure', kind: 'figure', source: { type: 'verification' } } as const;
const reading = { id: 'reading', kind: 'reading', source: { type: 'verification' } } as const;
const receipt: CanvasViewReceipt = { nodeId: 'request', attemptId: 'attempt', sessionId: 'session', requestId: 'rpc', userMessageId: 'user',
  callId: 'view', turn: 1, turnSeq: 2, callSeq: 4, resultSeq: 5,
  declaration: { view_id: 'v', layout: 'row', components: [figure, reading] } };
const view: SavedCanvasView = { version: 1, projectId: 'canvas', ownerNodeId: 'request', viewId: 'v', declarations: [receipt] };
function graph() {
  const observed = observeExecution(toLog(), 'rpc');
  const turn = observed.turn!;
  const admission = identityForTurn(turn, 'session')!;
  const projected = evidenceForTurn(turn, 'session');
  const answerId = admission.sourceId;
  const decoded = decodeGraph({
    nodes: [
      { id: 'request', position: { x: 0, y: 0 }, data: { canvasExecution: run, questionDraft: draft, answeredByNodeId: answerId } },
      {
        id: answerId,
        position: { x: 504, y: 0 },
        data: {
          question: draft.question,
          response: turn.response,
          evidence: projected.record,
          validation: projected.validation,
          summary: projected.record?.summary ?? '',
          importSource: true,
          importIdentity: admission,
          importSessionId: 'session',
          importTurnIndex: turn.index,
          importTurn: turn.turn,
          canvasAnswer: { ...admission, requestNodeId: 'request' },
          canvasAnswerLive: false,
          isBranch: true,
        },
      },
    ],
    edges: [{ id: `${answerId}:anchor`, source: 'request', target: answerId, data: {} }],
  })!;
  return { ...decoded, source: 'project' as const, projectId: 'canvas' };
}

test('缺图只影响本组件，同一条已接收记录仍保留读数、样本量和此前驳回', () => {
  const { nodes } = graph();
  const resolved = resolveCanvasViewMaterial(nodes, view, receipt, figure);
  assert.ok(resolved.record);
  assert.match(canvasViewFigure(resolved.record).issue ?? '', /没有可用的图形声明/);
  const anatomy = evidenceAnatomy(resolved.record);
  assert.equal(anatomy.primary.nEffText, '205（分母 not_recorded）');
  assert.match(anatomy.primary.estimateText, /-0\.33|−0\.33/);
  assert.equal(resolved.requestNodeId, 'request');
  assert.equal(resolved.quote?.text, '判读原文');
  assert.deepEqual(resolved.record.validation?.attempts.map(item => item.ok), [false, true]);
});

test('失配的记录不可提供读数，其他组件仍可定位原请求', () => {
  const { nodes } = graph();
  const saved = nodes.find(node => node.data.record)!;
  saved.data.record = { ...saved.data.record!, condition: 'ln' };
  const invalid = resolveCanvasViewMaterial(nodes, view, receipt, reading);
  assert.equal(invalid.record, undefined);
  assert.match(invalid.issue ?? '', /条件不符/);
  const status = resolveCanvasViewMaterial(nodes, view, receipt, { id: 'source', kind: 'source', source: { type: 'request' } });
  assert.equal(status.nodeId, 'request');
  assert.equal(status.issue, undefined);
});

test('集合第二行只绑定已有已接收的同向配对 bundle，缺失或歧义不代选首个', () => {
  const g = graph();
  const collectionAnswer = { answer_type: 'entity_relations', dataset_version: 'ds20261017.0', entity: src,
    relations: [
      { edge: { ...answer.direct.edges[0], dst: { type: 'metabolite', id: 'unavailable' }, edge_id: 'other' }, narration: '第一行' },
      { edge: answer.direct.edges[0], narration: '第二行' },
    ], caveats: [], tool_trace: [] };
  const raw = JSON.stringify({ ok: true, answer: collectionAnswer });
  const collection = recordFromAnswer(collectionAnswer, raw, { state: 'validated', attempts: [{ index: 1, ok: true, raw }] },
    { sessionId: 'collection-session', itemIds: ['collection-user'], turn: 1 });
  const added = decodeGraph({ nodes: [{ id: 'collection-request', data: {} }, { id: 'collection', data: {} }] })!.nodes;
  added[0].data.questionDraft = { ...draft, requestId: added[0].id };
  added[0].data.canvasExecution = { ...run, nodeId: added[0].id, sessionId: 'collection-session', userMessageId: 'collection-user' };
  added[0].data.answeredByNodeId = 'collection';
  added[1].data.record = collection;
  g.nodes.push(...added);
  g.nodes[0].data.questionDraft = { ...draft, sourceSnapshots: [{ nodeId: 'collection', text: '冻结集合', layer: 'material',
    identity: { recordId: collection.id, condition: collection.condition ?? undefined, datasetVersion: collection.datasetVersion ?? undefined } }] };
  const component = { id: 'collection', kind: 'reading', source: { type: 'node', node_id: 'collection' } } as const;
  const declared = { ...receipt, declaration: { ...receipt.declaration, components: [component] } };
  const saved = { ...view, declarations: [declared] };
  const select = (index?: number) => resolveCanvasViewPair(g.nodes, saved, declared,
    { componentId: component.id, recordId: collection.id, raw, index }, 'request');
  const second = select(1);
  assert.equal(second.issue, undefined);
  assert.equal(second.nodeId, g.nodes.find(node => node.data.record?.kind === 'evidence_bundle')!.id);
  assert.deepEqual(second.pair, { src, dst });
  assert.ok(select(0).issue, '第一行没有 bundle，不能静默换成第二行');
  assert.ok(select().issue, '没有明确选行，不能代选默认行');
  const bundle = g.nodes.find(node => node.data.record?.kind === 'evidence_bundle')!;
  bundle.data.archived = true;
  assert.ok(select(1).issue, '已归档 bundle 不能作为当前配对');
  bundle.data.archived = false;
  const duplicate = structuredClone(bundle);
  duplicate.id = 'duplicate-bundle';
  // Conflicting copies must not supply a silently substituted bundle.
  g.nodes.push(duplicate);
  assert.ok(select(1).issue);
  g.nodes.pop();
  bundle.data.record = { ...bundle.data.record!, datasetVersion: 'other-dataset' };
  assert.ok(select(1).issue);
});

test('重开后保留旧中断与逐字判据，新授权的同范围回答进入原视图', () => {
  const g = graph();
  const original: CanvasExecution = { ...run, nodeId: 'origin', attemptId: 'origin-attempt', requestId: 'origin-rpc',
    sessionId: 'origin-session', endSeq: 12, task: { protocol: 'investigation.v1', taskId: 'origin-task', maxCalls: 9, deadlineMs: 90000 } };
  const interrupted: CanvasExecution = { ...run, nodeId: 'old-request', attemptId: 'old-attempt', requestId: 'old-rpc', sessionId: 'old-session',
    observation: 'ended', endReason: 'error', startedAt: '2026-11-23' };
  const originalText = '  正常氮为负；显著性仍须回查原始记录。\n';
  const revision: ResearchRevision = { version: 1, projectId: 'canvas', nodeId: 'origin', attemptId: original.attemptId, taskId: 'origin-task',
    requestId: 'origin-rpc', sessionId: 'origin-session', at: run.startedAt, verification: { sourceNodeId: 'source', gap: '正常氮核验',
      statement: originalText, scope: createVerificationScope('ln', 'nn')!, criterion: { version: 1, kind: 'public-statement',
        text: originalText, start: 0, end: originalText.length, selectedByResearcher: true, turn: 1, turnSeq: 2, endSeq: 12 } } };
  const prior = g.nodes.find(node => node.data.record)!.data.record!;
  const source = { ...prior, id: 'original-source', condition: 'ln', provenance: { ...prior.provenance, condition: 'ln', sessionId: 'origin-session',
    research: { protocol: 'investigation.v1', taskId: 'origin-task', requestId: 'origin-rpc', userMessageId: 'user',
      stepId: 'step', publicationCallId: 'source-publication', inputCallIds: ['source-read'], scopeDigest: 'digest',
      turnSeq: 2, publicationCallSeq: 6, publicationResultSeq: 7 } } };
  const priorNodes = decodeGraph({ nodes: [{ id: 'origin', data: { canvasExecution: original } },
    { id: 'source', data: { evidence: source } }, { id: 'old-request', data: { canvasExecution: interrupted } }] })!.nodes;
  const nodes = [...g.nodes, ...priorNodes];
  const text = verificationContext(revision, draft.composition, nodes, ['source']).text;
  assert.ok(text?.includes(originalText));
  for (const id of ['request', 'old-request']) {
    nodes.find(node => node.id === id)!.data.questionDraft = { ...draft, requestId: id, intent: 'branch', researchRevision: revision,
      source: { nodeId: 'source', recordId: source.id }, sourceNodeIds: ['source'], contextText: '核验\n\n' + text };
  }
  const older: CanvasViewReceipt = { ...receipt, nodeId: interrupted.nodeId, attemptId: interrupted.attemptId,
    requestId: 'old-rpc', sessionId: 'old-session' };
  const originalView = { ...view, ownerNodeId: 'old-request', declarations: [older] };
  const oldMaterial = resolveCanvasViewMaterial(nodes.filter(node => node.id !== 'request'), originalView, older, reading);
  assert.match(oldMaterial.status ?? '', /执行已停止/);
  const arrived = resolveCanvasViewMaterial(nodes, originalView, older, reading);
  assert.equal(arrived.quote?.text, '判读原文');
  assert.deepEqual(arrived.attempts?.map(item => [item.requestId, item.attemptId]), [['old-rpc', 'old-attempt'], ['rpc', 'attempt']]);
  const cited = resolveCanvasViewMaterial(nodes, originalView, older, { id: 'criterion', kind: 'criterion', source: { type: 'request' } });
  assert.equal(cited.quote?.text, originalText);
  for (const change of [
    (input: CanvasQuestionDraft) => { input.contextText += '\n另一份冻结输入'; },
    (input: CanvasQuestionDraft) => { input.composition.direction = 'in'; },
    (input: CanvasQuestionDraft) => { input.sourceNodeIds.push('extra-source'); },
    (input: CanvasQuestionDraft) => { input.sourceSnapshots.push({ nodeId: 'source', text: '不同的冻结快照', layer: 'material', identity: { recordId: source.id } }); },
    (input: CanvasQuestionDraft) => { input.question = '另一个核验目标'; },
  ]) {
    const altered = structuredClone(nodes);
    const target = altered.find(node => node.id === 'request')!;
    target.data.questionDraft = structuredClone(target.data.questionDraft!);
    change(target.data.questionDraft);
    const material = resolveCanvasViewMaterial(altered, originalView, older, reading);
    assert.equal(material.record, undefined, '同配对但冻结输入不同，不能作为原请求的新尝试');
    assert.deepEqual(material.attempts?.map(item => item.requestId), ['old-rpc']);
  }
});
