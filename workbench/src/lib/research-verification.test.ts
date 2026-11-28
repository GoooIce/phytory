import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectCanvasDraft, prepareCanvasDraft, type ResearchComposition } from './canvas-drafts.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { createVerificationScope, researchRevisionShape, verificationContext, verificationPair,
  verificationSummary, type ResearchRevision } from './research-revision.ts';
import { CONDITION_LABEL, type ResearchCondition } from './research.ts';
import { evidenceFromTools } from './evidence/record.ts';
import { verificationNodeSummary, verificationReference } from './evidence/verification-reference.ts';
import { identityForTurn } from './session-turns.ts';
import { collectTimeline } from './timeline.ts';

const pair = { src: { type: 'gene', id: 'G' }, dst: { type: 'metabolite', id: 'M' } };
const now = '2026-11-24T00:00:00Z';
function evidence(condition: ResearchCondition, sessionId = 'source-session', itemIds: string[] = []) {
  const answer = { answer_type: 'evidence_bundle', dataset_version: 'v1', condition, pair,
    direct: { status: 'not_found', reason: 'no_direct_edge_for_pair', total: 0, returned: 0, edges: [] },
    confounder: { status: 'not_run' }, family: { status: 'not_run' }, narration: '证据不足。', caveats: ['未核对原缺口。'] };
  return evidenceFromTools([{ name: 'submit_answer', call: JSON.stringify({ answer }),
    result: JSON.stringify({ ok: true, answer }) }], { sessionId, itemIds, turn: 1 }).record!;
}
function fixture(sourceCondition: ResearchCondition = 'ln', target: ResearchCondition = 'nn') {
  const revision: ResearchRevision = { version: 1, projectId: 'p', nodeId: 'origin', taskId: 'original-task',
    attemptId: 'original-attempt', sessionId: 'source-session', requestId: 'original-request', at: now,
    verification: { sourceNodeId: 'source', gap: '原跨条件缺口。', statement: '  原判据：预测、反驳和证据不足。\n不得改写。\n' } };
  const record = evidence(sourceCondition);
  record.provenance.research = { protocol: 'investigation.v1', taskId: revision.taskId, requestId: revision.requestId,
    userMessageId: 'original-user', stepId: 'step', publicationCallId: 'published-pair', inputCallIds: ['read'],
    scopeDigest: 'digest', turnSeq: 1, publicationCallSeq: 2, publicationResultSeq: 3 };
  const originalRun: CanvasExecution = { version: 1, projectId: 'p', nodeId: 'origin', task: { taskId: revision.taskId, maxCalls: 8, deadlineMs: 60000 },
    attemptId: revision.attemptId, sessionId: revision.sessionId, requestId: revision.requestId, turnSeq: 1, endSeq: 4,
    startedAt: now, delivery: 'accepted', observation: 'completed' };
  const graph = decodeGraph({ future: 'keep', state: { nodes: [
    { id: 'origin', data: { canvasExecution: originalRun } }, { id: 'source', data: { evidence: record } },
  ], edges: [] } })!;
  const composition: ResearchComposition = { mode: 'pair', ...pair, direction: 'out', condition: target, datasetVersion: 'v1' };
  const prepare = (r = revision, comp = composition, requestId = 'branch') => prepareCanvasDraft({
    projectId: 'p', requestId, composition: comp, researchRevision: r, intent: 'branch', sourceNodeIds: ['source'],
    nodes: graph.nodes, edges: graph.edges, now, researchGoal: { text: '同一核验目标', maxCalls: 5, deadlineMs: 90000 },
  });
  const text = revision.verification!.statement;
  const selectedCriterion = { kind: 'public-statement' as const, version: 1 as const, turnSeq: 1, endSeq: 4,
    text, start: 0, end: text.length, selectedByResearcher: true as const };
  return { graph, revision, composition, prepare, selectedCriterion };
}

test('条件判别只读验证卡的结构化 condition，原文和缺口不能确认同条件意图', () => {
  for (const sourceCondition of ['ln', 'nn', 'paired_response'] as const) {
    for (const target of ['ln', 'nn', 'paired_response'] as const) {
      const { graph, revision, composition } = fixture(sourceCondition, target);
      revision.verification!.statement = '已确认同条件复查，低氮正常氮 ln nn paired_response。';
      revision.verification!.gap = '无需跨条件核验。';
      const summary = verificationSummary(revision, composition, graph.nodes)!;
      assert.equal(summary.sameCondition, sourceCondition === target);
      assert.equal(summary.confirmed, false);
      assert.equal(verificationPair(graph.nodes[1], revision)?.condition, sourceCondition);
      const quote = verificationContext(revision, composition, graph.nodes, ['source']);
      assert.equal(!!quote.issue, sourceCondition === target);
      if (sourceCondition === target) assert.match(quote.issue!, /尚未明确确认.*原跨条件缺口仍待核验/);
      else assert.match(summary.purpose, /跨条件核验/);
    }
  }
});

test('来源条件缺失、未验证、样例或其他任务不得提供结构化核验范围', () => {
  const { graph, revision, composition } = fixture();
  const source = graph.nodes[1], record = source.data.record!;
  for (const changed of [
    { condition: undefined }, { condition: 'unknown' }, { validation: undefined },
    { validation: { state: 'failed' as const, attempts: [] } }, { fixture: true },
    { provenance: { ...record.provenance, fixture: true } },
    { provenance: { ...record.provenance, sessionId: 'other' } },
  ]) {
    const node = { ...source, data: { ...source.data, record: { ...record, ...changed } } };
    assert.equal(verificationPair(node, revision), null);
    assert.ok(verificationContext(revision, composition, [node], ['source']).issue);
  }
  const unavailable = verificationSummary(revision, composition, []);
  assert.equal(unavailable?.purpose, '核验用途待核对');
  assert.match(unavailable!.note, /来源条件尚未核实/);
});

test('旧同条件草稿可无损恢复，普通保存和目标文字均不得自动确认，明确重新准备后可用', () => {
  const { graph, revision, composition, prepare, selectedCriterion } = fixture('ln', 'ln');
  const original = prepare();
  // Simulate the exact quotation retained by the pre-confirmation UI.
  original.contextText += `\n\n[原调查陈述与判据 · 历史原文，来自请求 original-request]\n${revision.verification!.statement}\n\n[选定的原调查缺口]\n${revision.verification!.gap}\n\n[本次核验范围]\ngene:G → metabolite:M · 低氮（ln）· v1`;
  const before = JSON.stringify(original);
  const saved = decodeGraph({ nodes: [{ id: 'branch', data: { questionDraft: original, future: 'keep' } }] })!;
  const restored = decodeGraph(encodeGraph(saved, saved))!.nodes[0].data.questionDraft!;
  assert.deepEqual(restored, original);
  assert.equal(researchRevisionShape(restored.researchRevision), true);
  assert.match(inspectCanvasDraft(restored, { projectId: 'p', nodes: graph.nodes, edges: [] }).reconciliation.join(' '), /尚未明确确认/);
  assert.equal(createVerificationScope('ln', 'ln'), null);
  const unconfirmed = prepareCanvasDraft({ ...restored, nodes: graph.nodes, edges: [], now, baseDraft: restored,
    researchGoal: { ...restored.researchGoal!, text: '我已确认同条件复查' } });
  assert.equal(unconfirmed.researchRevision?.verification?.scope, undefined);
  assert.ok(inspectCanvasDraft(unconfirmed, { projectId: 'p', nodes: graph.nodes, edges: [] }).compilation.issues.length);

  const scope = createVerificationScope('ln', 'ln', true)!;
  const confirmed = prepare({ ...revision, verification: { ...revision.verification!, scope, criterion: selectedCriterion } });
  assert.deepEqual(inspectCanvasDraft(confirmed, { projectId: 'p', nodes: graph.nodes, edges: [] }).reconciliation, []);
  assert.deepEqual(confirmed.researchRevision?.verification?.scope, scope);
  assert.equal(confirmed.researchGoal?.maxCalls, original.researchGoal?.maxCalls);
  assert.equal(confirmed.researchGoal?.deadlineMs, original.researchGoal?.deadlineMs);
  assert.match(confirmed.contextText, /低氮（ln）.*同条件复查.*gene:G → metabolite:M/);
  assert.ok(confirmed.contextText.includes(revision.verification!.statement));
  assert.match(confirmed.contextText, /原跨条件缺口仍待核验/);
  assert.match(confirmed.contextText, /独立预算/);
  assert.equal(JSON.stringify(original), before);
  assert.equal(verificationSummary(confirmed.researchRevision, composition, graph.nodes)?.confirmed, true);
  const confirmedGraph = decodeGraph({ nodes: [{ id: 'branch', data: { questionDraft: confirmed } }] })!;
  const confirmedRestored = decodeGraph(encodeGraph(confirmedGraph, confirmedGraph))!.nodes[0].data.questionDraft!;
  assert.deepEqual(confirmedRestored.researchRevision?.verification?.scope, scope);
  assert.equal(confirmedRestored.contextText, confirmed.contextText);
});

test('旧跨条件引用仍可读，准备新执行前需要选定判据的出处', () => {
  const { graph, revision, composition, prepare } = fixture();
  const draft = prepare();
  assert.equal(draft.researchRevision?.verification?.scope, undefined);
  assert.match(inspectCanvasDraft(draft, { projectId: 'p', nodes: graph.nodes, edges: [] }).reconciliation.join(' '), /判据的明确出处/);
  assert.equal(verificationContext(revision, composition, graph.nodes, ['source']).text,
    `[原调查陈述与判据 · 历史原文，来自请求 original-request]\n${revision.verification!.statement}\n\n[选定的原调查缺口]\n原跨条件缺口。\n\n[本次核验范围]\ngene:G → metabolite:M · 正常氮（nn）· v1`);
  revision.verification!.statement = '同条件复查已确认，当前条件是正常氮。';
  revision.verification!.gap = '返回低氮 ln。';
  assert.equal(verificationSummary(revision, composition, graph.nodes)?.purpose, '跨条件核验');
  assert.equal(verificationContext(revision, composition, graph.nodes, ['source']).issue, undefined);
  assert.equal(prepare().researchRevision?.verification?.scope, undefined);
});

test('条件或结构化用途发生变化会使原同条件确认失效，反向配对与版本不能复用', () => {
  const { graph, revision, composition } = fixture('ln', 'ln');
  const scope = createVerificationScope('ln', 'ln', true)!;
  const confirmed = { ...revision, verification: { ...revision.verification!, scope } };
  for (const comp of [{ ...composition, condition: 'nn' as const },
    { ...composition, src: pair.dst, dst: pair.src }, { ...composition, datasetVersion: 'v2' }]) {
    assert.ok(verificationContext(confirmed, comp, graph.nodes, ['source']).issue);
  }
  for (const changed of [{ ...scope, sameConditionConfirmed: undefined }, { ...scope, sameConditionConfirmed: 'true' },
    { ...scope, purpose: 'cross-condition' }, { ...scope, targetCondition: 'nn' }, { ...scope, sourceCondition: 'nn' }]) {
    assert.equal(researchRevisionShape({ ...confirmed, verification: { ...confirmed.verification, scope: changed } }), false);
  }
  graph.nodes[1].data.record!.condition = 'nn';
  assert.match(verificationContext(confirmed, composition, graph.nodes, ['source']).issue!, /核验条件或用途已变化/);
});

test('新不同条件草稿记录对比和用途，摘要按条件、配对、用途排序且不依赖节点编号', () => {
  const { graph, revision, composition, prepare, selectedCriterion } = fixture();
  const drafts = ['ln', 'nn', 'paired_response'].map(target => {
    const condition = target as ResearchCondition;
    const scoped = { ...revision, verification: { ...revision.verification!, criterion: selectedCriterion, scope: createVerificationScope('ln', condition, true)! } };
    const comp = { ...composition, condition };
    const draft = prepare(scoped, comp, `number-does-not-matter-${target}`);
    const summary = verificationSummary(scoped, comp, graph.nodes)!;
    assert.equal(summary.label, `${CONDITION_LABEL[condition]}（${condition}） · ${summary.purpose} · gene:G → metabolite:M`);
    assert.doesNotMatch(summary.label, /number-does-not-matter|original-request|branch/);
    assert.ok(draft.contextText.includes(summary.label));
    assert.match(draft.contextText, /来源条件：低氮（ln）/);
    return draft;
  });
  const branches = decodeGraph({ nodes: drafts.map(draft => ({ id: draft.requestId, data: { questionDraft: draft } })) })!.nodes;
  const entries = collectTimeline([...graph.nodes, ...branches], Date.now(), 'p').filter(entry => entry.id.startsWith('number-'));
  assert.equal(new Set(entries.map(entry => entry.label)).size, 3);
  for (const node of branches) assert.equal(entries.find(entry => entry.id === node.id)?.label,
    `${node.data.questionDraft!.researchGoal!.text} · ${verificationNodeSummary(node, [...graph.nodes, ...branches], 'p')?.label}`);
});

test('已接纳回答出处绑定结构化用途和确认；旧同条件及事后改动不能冒充已确认复查', () => {
  for (const target of ['ln', 'nn'] as const) {
    const { graph, revision, composition, prepare, selectedCriterion } = fixture('ln', target);
    const scoped = { ...revision, verification: { ...revision.verification!, criterion: selectedCriterion, scope: createVerificationScope('ln', target, true)! } };
    const draft = prepare(scoped);
    const execution: CanvasExecution = { version: 1, projectId: 'p', nodeId: draft.requestId, attemptId: 'branch-run',
      sessionId: 'branch-session', requestId: 'branch-rpc', userMessageId: 'branch-user', endSeq: 8,
      startedAt: now, delivery: 'accepted', observation: 'completed' };
    const identity = { ...identityForTurn(execution, execution.sessionId!)!, requestNodeId: draft.requestId };
    const record = evidence(target, execution.sessionId, [execution.userMessageId!]);
    const branch = decodeGraph({ nodes: [
      { id: draft.requestId, data: { questionDraft: draft, canvasExecution: execution, answeredByNodeId: identity.sourceId } },
      { id: identity.sourceId, data: { evidence: record, canvasAnswer: identity } },
    ] })!.nodes;
    const nodes = [...graph.nodes, ...branch];
    const resolve = () => verificationReference(nodes, 'p', identity.sourceId, branch[1].data.record!);
    assert.deepEqual(resolve(), scoped);
    const summary = verificationSummary(scoped, composition, graph.nodes)!;
    assert.equal(verificationNodeSummary(branch[1], nodes, 'p')?.label, summary.label);
    assert.equal(collectTimeline(nodes, Date.now(), 'p').find(entry => entry.id === identity.sourceId)?.label, summary.label);
    // New purpose cannot be asserted unless it was included in the saved input.
    branch[0].data.questionDraft = { ...draft, contextText: prepare().contextText };
    assert.equal(resolve(), null);
    branch[0].data.questionDraft = { ...draft, researchRevision: revision };
    assert.equal(resolve(), null);
    if (target === 'ln') {
      branch[0].data.questionDraft = prepare();
      assert.equal(resolve(), null);
    }
  }
});
