import test from 'node:test';
import assert from 'node:assert/strict';
import { projectResearchExplanations } from './research-explanations.ts';

const pair = { src: { type: 'gene', id: 'G1' }, dst: { type: 'metabolite', id: 'M1' } };
const question = { timeout: -1, questions: [{ id: 'explanation-choice:propose', multi_select: false, options: [
  { label: '关注调整稳健' }, { label: '关注调整敏感' }, { label: '否定调整稳健，关注调整敏感' }, { label: '否定调整敏感，关注调整稳健' }, { label: '均不采用' },
] }] };
const source = { step_id: 'step:start1', publication_call_id: 'pub1', data_call_id: 'data1' };
const input = { source_publication_call_id: 'pub1', source_data_call_id: 'data1', pair,
  candidates: { adjustment_robust: 'robust description', adjustment_sensitive: 'sensitive description' } };
const value = { ok: true, protocol: 'investigation.v1', kind: 'research-explanations.v1', task_id: 'task', request_id: 'request', session_id: 'session', user_message_id: 'user', turn: 1, turn_seq: 1,
  proposal_call_id: 'propose', scope_digest: 'digest', dataset_version: 'ds', condition: 'ln', pair, source,
  candidates: [{ id: 'adjustment_robust', text: input.candidates.adjustment_robust, expected_outcome: 'supported' }, { id: 'adjustment_sensitive', text: input.candidates.adjustment_sensitive, expected_outcome: 'refuted' }],
  rule: { discriminator: 'persisted_partial_correlation_outcome', supported: 'adjustment_robust', refuted: 'adjustment_sensitive', unknown: ['inconclusive', 'not_run', 'failed', 'unknown'], note: 'prospective to this read; not scientific preregistration' }, unrun: ['new control', 'holdout', 'experiment'], question };
const choice = { proposal_call_id: 'propose', question_call_id: 'choice', focus: 'adjustment_robust', rejected: 'adjustment_sensitive', reason: 'human reason', source, pair };
const sourceArtifact = { tools: [{ name: 'query_edges', callId: 'data1', call: JSON.stringify({ src_type: 'gene', src_id: 'G1', condition: 'ln' }), result: JSON.stringify({ dataset_version: 'ds', edges: [pair] }) }], answer: { dataset_version: 'ds', relations: [{ edge: pair }] }, scopeDigest: 'digest', identity: { taskId: 'task', requestId: 'request', sessionId: 'session', userMessageId: 'user', turn: 1, turnSeq: 1, stepId: 'step:start1', publicationCallId: 'pub1', publicationResultSeq: 8, inputCallIds: ['data1'] } };
const artifact2 = { answer: { dataset_version: 'ds', condition: 'ln', pair, confounder: { status: 'available', task_type: 'partial_correlation', outcome: 'supported', n: 12 }, family: { status: 'not_run', reason: 'no_bh_batch_for_this_run' } }, identity: { stepId: 'step:start2', publicationCallId: 'pub2' }, tools: [{ name: 'evidence_bundle', callId: 'data2', call: JSON.stringify({ src_type: 'gene', src_id: 'G1', dst_type: 'metabolite', dst_id: 'M1', condition: 'ln' }) }] };
const pairs = [
  { id: 'propose', name: 'propose_research_explanations', input, value, callSeq: 10, resultSeq: 11, isError: false },
  { id: 'choice', name: 'ask_user_question', input: question, value: { answers: [{ id: 'explanation-choice:propose', selected: ['否定调整敏感，关注调整稳健'], custom: 'human reason' }] }, callSeq: 12, resultSeq: 13, isError: false },
  { id: 'start2', name: 'start_research_step', input: { depends_on: ['step:start1'] }, value: { ok: true, step_id: 'step:start2', explanation: choice }, callSeq: 14, resultSeq: 15, isError: false },
];

test('native proposal and human choice bind the actual pair and existing supported outcome', () => {
  const result = projectResearchExplanations(pairs, [sourceArtifact, artifact2]);
  assert.equal(result?.status, 'observed');
  assert.equal(result?.choice?.focus, 'adjustment_robust');
  assert.equal(result?.choice?.rejected, 'adjustment_sensitive');
  assert.equal(result?.choice?.reason, 'human reason');
  assert.equal(result?.discriminator?.outcome, 'supported');
  assert.equal(result?.discriminator?.n, 12);
  assert.equal(result?.discriminator?.familyStatus, 'not_run');
});

test('unrun and inconclusive outcomes remain unknown and wrong sources cannot create comparison provenance', () => {
  for (const confounder of [{ status: 'not_run', reason: 'not run' }, { status: 'available', task_type: 'partial_correlation', outcome: 'inconclusive', n: null }]) {
    const result = projectResearchExplanations(pairs, [sourceArtifact, { ...artifact2, answer: { ...artifact2.answer, confounder } }]);
    assert.ok(['not_run', 'inconclusive'].includes(result!.discriminator!.outcome));
  }
  const wrong = structuredClone(pairs); (wrong[0].value as typeof value).source.data_call_id = 'other';
  assert.equal(projectResearchExplanations(wrong, [sourceArtifact, artifact2])?.status, 'unknown');
});

test('decision display uses the observed partial outcome and keeps a mismatch distinct from causation', async () => {
  const { comparisonReadState } = await import('./research-explanations.ts');
  const supported = projectResearchExplanations(pairs, [sourceArtifact, artifact2])!;
  assert.deepEqual(comparisonReadState(supported), { kind: 'available', mismatch: false });
  const refuted = structuredClone(artifact2); refuted.answer.confounder.outcome = 'refuted';
  const mismatch = projectResearchExplanations(pairs, [sourceArtifact, refuted])!;
  assert.deepEqual(comparisonReadState(mismatch), { kind: 'available', mismatch: true });
  const notRun = { ...artifact2, answer: { ...artifact2.answer, confounder: { status: 'not_run', reason: 'not_run' } } };
  assert.deepEqual(comparisonReadState(projectResearchExplanations(pairs, [sourceArtifact, notRun])!), { kind: 'not_run', mismatch: false });
});

test('a technical bundle failure and not-run analysis are never a refutation', () => {
  const failed = [...pairs, { id: 'data2', name: 'evidence_bundle', input: { src_type: 'gene', src_id: 'G1', dst_type: 'metabolite', dst_id: 'M1', condition: 'ln' }, callSeq: 16, resultSeq: 17, isError: true }];
  const result = projectResearchExplanations(failed, [sourceArtifact]);
  assert.equal(result?.discriminator?.outcome, 'failed');
  assert.match(result?.discriminator?.reason ?? '', /不是科学反驳/);
  assert.equal(result?.publicationCallId, undefined);
});

test('neither, duplicate or altered native replies do not authorize a focused comparison', () => {
  const neither = structuredClone(pairs);
  neither[1].value = { answers: [{ id: 'explanation-choice:propose', selected: ['均不采用'], custom: 'not useful' }] };
  const noStep = projectResearchExplanations(neither.slice(0, 2), [sourceArtifact]);
  assert.equal(noStep?.status, 'neither'); assert.equal(noStep?.choice?.reason, 'not useful');
  assert.equal(projectResearchExplanations(neither, [sourceArtifact, artifact2])?.status, 'unknown');
  const altered = pairs.map((item, index) => index === 1 ? { ...item, value: { answers: [{ id: 'explanation-choice:propose', selected: ['关注调整稳健'], custom: 'x', other: true }] } } : item);
  assert.equal(projectResearchExplanations(altered, [sourceArtifact, artifact2])?.status, 'unknown');
  assert.equal(projectResearchExplanations([...pairs, { ...pairs[1], id: 'other-choice' }], [sourceArtifact, artifact2])?.status, 'unknown');
});

test('partial n and BH q stay tied to their own layer and the source condition is exact', () => {
  const noN = { ...artifact2, answer: { ...artifact2.answer, direct: { n: 999 }, confounder: { status: 'available', task_type: 'partial_correlation', outcome: 'refuted' }, family: { status: 'available', q_value: 0.2, q_batch: 'b', q_outcome: 'inconclusive' } } };
  const projected = projectResearchExplanations(pairs, [sourceArtifact, noN]);
  assert.equal(projected?.discriminator?.n, undefined);
  assert.equal(projected?.discriminator?.outcome, 'refuted');
  assert.equal(projected?.discriminator?.q, 0.2); assert.equal(projected?.discriminator?.qOutcome, 'inconclusive');
  const wrongSource = { ...sourceArtifact, tools: [{ ...sourceArtifact.tools[0], call: JSON.stringify({ src_type: 'gene', src_id: 'G1', condition: 'nn' }) }] };
  assert.equal(projectResearchExplanations(pairs, [wrongSource, artifact2])?.status, 'unknown');
});

test('a chosen direction is not presented as pending work after exhaustion or uncertain observation', async () => {
  const { comparisonNextStep } = await import('./research-explanations.ts');
  const selected = projectResearchExplanations(pairs.slice(0, 2), [sourceArtifact])!;
  assert.match(comparisonNextStep({ ...selected, taskEnded: true }), /已停止/);
  assert.match(comparisonNextStep({ ...selected, taskState: 'unknown' }), /未知/);
  assert.match(comparisonNextStep(selected), /读取/);
});

test('a source pair is grounded in the exact query result even if omitted from the published summary', () => {
  const source = { ...sourceArtifact, answer: { ...sourceArtifact.answer, relations: [] } };
  assert.equal(projectResearchExplanations(pairs, [source, artifact2])?.status, 'observed');
  const altered = { ...source, tools: [{ ...source.tools[0], result: JSON.stringify({ dataset_version: 'ds', edges: [] }) }] };
  assert.equal(projectResearchExplanations(pairs, [altered, artifact2])?.status, 'unknown');
});

test('lost observation blocks next steps after a choice and while waiting, preserving comparison history', async () => {
  const { investigationForObservation, comparisonNextStep } = await import('./research-explanations.ts');
  for (const controls of [pairs.slice(0, 1), pairs.slice(0, 2)]) {
    const explanations = projectResearchExplanations(controls, [sourceArtifact])!;
    const investigation = { state: 'running' as const, issues: [], steps: [], artifacts: [], raw: {}, explanations };
    const original = structuredClone(investigation);
    for (const observation of [{ readError: 'disconnected' }, { orphaned: true }]) {
      const projected = investigationForObservation(investigation, observation);
      assert.equal(projected.state, 'unknown');
      assert.equal(projected.explanations?.taskState, 'unknown');
      assert.match(comparisonNextStep(projected.explanations!), /执行状态未知/);
      assert.deepEqual(projected.explanations?.candidates, explanations.candidates);
      assert.deepEqual(projected.explanations?.source, explanations.source);
      assert.deepEqual(projected.explanations?.choice, explanations.choice);
      assert.deepEqual(investigation, original, 'the stored comparison remains immutable');
    }
    assert.equal(investigationForObservation(investigation, {}), investigation);
  }
});
