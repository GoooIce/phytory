import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { evidenceAnatomy } from './anatomy.ts';
import { evidenceFromTools, normalizeEvidenceRecord, recordFromAnswer } from './record.ts';
import { evidenceForTurn, identityForTurn, type SessionTurn } from '../session-turns.ts';
import { verificationReference } from './verification-reference.ts';
import { createVerificationScope, type ResearchRevision } from '../research-revision.ts';
import { prepareCanvasDraft } from '../canvas-drafts.ts';
import { decodeGraph } from '../model.ts';

const answer = {
  answer_type: 'evidence_bundle', dataset_version: 'v1', condition: 'nn',
  pair: { src: { type: 'gene', id: 'G' }, dst: { type: 'metabolite', id: 'M' } },
  direct: { status: 'not_found', reason: 'no_direct_edge_for_pair', total: 0, returned: 0, edges: [] },
  confounder: { status: 'not_run' }, family: { status: 'not_run' },
  narration: '缺少可比记录。既不支持也不反驳。', caveats: ['预测中的“支持”有前提。'],
};
const rejected = {
  name: 'submit_answer', call: JSON.stringify({ answer: { ...answer, narration: '已支持' } }),
  result: JSON.stringify({ ok: false }),
};
function submit(body: unknown) {
  return { name: 'submit_answer', call: rejected.call, result: JSON.stringify({ ok: true, answer: body }) };
}
function capture(body: unknown = answer) {
  const { record } = evidenceFromTools([rejected, submit(body)], { sessionId: 's', turn: 1 });
  assert.ok(record);
  return record;
}

test('the repaired bundle quotes only the accepted result and preserves the audit and ledger', () => {
  const record = capture();
  const before = JSON.stringify(record);
  const { acceptedReading, header } = evidenceAnatomy(record);
  assert.equal(header.pairText, 'gene:G → metabolite:M');
  assert.equal(header.conditionText, '正常氮（nn）');
  assert.match(header.validationText, /已修复/);
  assert.equal(acceptedReading?.narration, answer.narration);
  assert.deepEqual(acceptedReading?.caveats, answer.caveats);
  assert.match(acceptedReading?.basis ?? '', /not_found.*no_direct_edge_for_pair.*returned=0 \/ total=0.*混杂 not_run.*BH 家族 not_run/);
  assert.equal(record.hypothesis, null);
  assert.equal(JSON.stringify(record), before);
});

test('a saved record can read its accepted original after reload, without mixing successes', () => {
  const record = capture();
  const saved = { ...record, raw: undefined, narration: undefined, caveats: undefined };
  const graph = decodeGraph(JSON.stringify({ nodes: [{ id: 'n', data: { evidence: saved } }] }));
  const restored = graph!.nodes[0].data.record!;
  assert.equal(evidenceAnatomy(restored).acceptedReading?.narration, answer.narration);
  assert.equal(restored.narration, undefined);
  assert.equal(evidenceAnatomy({ ...restored, condition: 'ln' }).acceptedReading, null);
  assert.equal(evidenceAnatomy({ ...restored, payload: { ...restored.payload, direct: {} } }).acceptedReading, null);
  const attempts = [...record.validation!.attempts, { index: 3, ok: true, raw: submit({ ...answer, narration: '另一份回答' }).result }];
  const validation = { ...record.validation!, attempts };
  assert.equal(evidenceAnatomy({ ...restored, validation }).acceptedReading, null);
  assert.equal(evidenceAnatomy({ ...record, validation }).acceptedReading?.narration, answer.narration);
});

test('no narration in the accepted result stays missing, including with zero direct edges', () => {
  const record = capture({ ...answer, narration: undefined, caveats: undefined, family: {} });
  record.narration = '来自其他文本的支持';
  record.caveats = ['失败时的判据'];
  const reading = evidenceAnatomy(record).acceptedReading;
  assert.ok(reading);
  assert.equal(reading.narration, null);
  assert.deepEqual(reading.caveats, []);
  assert.match(reading.basis!, /BH 家族 not_recorded/);
});

test('a long native result keeps its complete accepted narration and caveats', () => {
  const narration = '保留换行及标点。\n'.repeat(2200) + '结尾';
  const record = capture({ ...answer, narration });
  assert.match(record.raw!, /truncated/);
  const reading = evidenceAnatomy(normalizeEvidenceRecord(JSON.parse(JSON.stringify(record)))).acceptedReading;
  assert.equal(reading?.narration, narration);
  assert.deepEqual(reading?.caveats, answer.caveats);
});

test('fixture, control, unrecorded validation and failed attempts supply no accepted reading', () => {
  const record = capture();
  for (const candidate of [
    { ...record, fixture: true }, { ...record, provenance: { fixture: true } },
    { ...record, kind: 'research_consultation' }, { ...record, validation: undefined },
    { ...record, validation: { state: 'validated' as const, attempts: [] } },
    { ...record, validation: { ...record.validation!, state: 'failed' as const } },
  ]) assert.equal(evidenceAnatomy(candidate).acceptedReading, null);
  const control = decodeGraph({ nodes: [{ id: 'n', data: { evidence: record, researchConsultation: {} } }] });
  assert.equal(control?.nodes[0].data.record, null);
  assert.equal(evidenceFromTools([rejected]).record, undefined);
  const turn: SessionTurn = { index: 0, turn: 1, question: '', response: '', itemIds: [],
    tools: [{ ...submit(answer), resultMessage: { isError: true } }] };
  assert.equal(evidenceForTurn(turn, 's').record, undefined);
});

// Local read-only captures linked by docs/heluo-hypothesis-e2e-2026-11-23.md.
const receiptDir = new URL('../../../../processed/hypothesis-e2e/20261123-233354-4en4s1ia/', import.meta.url);
test('the recorded LN publications and repaired NN submit retain their distinct original wording', {
  skip: !existsSync(receiptDir) && '本机没有禾络实测回执',
}, () => {
  const readTools = (file: string): Array<{ name: string; callId: string; call: string; result: string; isError: boolean }> =>
    JSON.parse(readFileSync(new URL(file, receiptDir), 'utf8')).turn.tools;
  const nn = readTools('02-verification.json');
  const accepted = nn.find(tool => tool.callId === 'call_00_oYk1RuZFPrM2seuJeEUX8032')!;
  const record = evidenceFromTools(nn, { sessionId: 'session-d5d12cde-ad78-46a2-88cc-ecbbfb65876f', turn: 1 }).record!;
  assert.equal(record.id, 'evidence_58334e5d_sb2a80943_t1');
  assert.equal(record.validation?.state, 'repaired');
  const reading = evidenceAnatomy(record).acceptedReading;
  assert.equal(reading?.narration, JSON.parse(accepted.result).answer.narration);
  assert.match(reading!.narration!, /按预先写下的判据，缺少可比记录即判为证据不足（既不支持也不反驳）/);

  const publications = readTools('01-discovery.json').filter(tool =>
    tool.name === 'publish_research_answer' && !tool.isError && JSON.parse(tool.result).ok === true);
  assert.equal(publications.length, 2);
  for (const publication of publications) {
    const artifact = JSON.parse(publication.result).artifact;
    const evidence = recordFromAnswer(artifact.answer, publication.result, {
      state: 'validated', attempts: [{ index: 1, ok: true, raw: publication.result }],
    });
    // Replay the saved publication pointer. The capture omits event sequence numbers.
    const saved = { ...evidence, provenance: { ...evidence.provenance,
      research: { protocol: artifact.protocol, publicationCallId: publication.callId } } };
    const restored = normalizeEvidenceRecord(JSON.parse(JSON.stringify(saved)));
    const projected = evidenceAnatomy(restored).acceptedReading;
    assert.deepEqual(projected?.caveats, artifact.answer.caveats);
    if (evidence.kind === 'entity_relations') {
      assert.ok(projected?.caveats.some(note => note.startsWith('预先预测')));
    } else {
      assert.equal(projected?.narration, artifact.answer.narration);
      assert.match(projected!.basis!, /returned=1 \/ total=1.*Spearman.*n_eff 205/);
    }
    restored.provenance.research!.publicationCallId = 'another-publication';
    assert.equal(evidenceAnatomy(restored).acceptedReading, null);
  }
});

test('a verification reference follows the admitted branch, source publication, ordered pair and condition', () => {
  const projectId = 'p', now = '2026-11-24T00:00:00Z';
  const execution = { version: 1, startedAt: now, projectId, delivery: 'accepted', observation: 'completed',
    nodeId: 'branch', attemptId: 'run', sessionId: 's', requestId: 'rpc', userMessageId: 'u', turn: 1, turnSeq: 2, endSeq: 9 };
  const identity = { ...identityForTurn(execution, 's')!, requestNodeId: 'branch' };
  const statement = '读取 nn 前的预测。\n支持、反驳及证据不足各有条件。';
  const revision: ResearchRevision = { version: 1, projectId, nodeId: 'origin', attemptId: 'old-run', taskId: 'old-run',
    sessionId: 'ln-session', requestId: 'old-rpc', at: now,
    verification: { sourceNodeId: 'source', gap: '需核对同一配对。', statement, scope: createVerificationScope('ln', 'nn')!,
      criterion: { kind: 'public-statement', version: 1, text: statement, start: 0, end: statement.length,
        turn: 1, turnSeq: 2, endSeq: 9, selectedByResearcher: true } } };
  const source = capture({ ...answer, condition: 'ln' });
  const nodes = decodeGraph({ nodes: [
    { id: 'origin', data: { canvasExecution: { ...execution, ...revision, nodeId: 'origin', task: { taskId: revision.taskId } } } },
    { id: 'source', data: { evidence: { ...source, provenance: { ...source.provenance, sessionId: revision.sessionId,
      research: { protocol: 'investigation.v1', requestId: revision.requestId, taskId: revision.taskId, publicationCallId: 'pub' } } } } },
    { id: 'branch', data: { answeredByNodeId: identity.sourceId, canvasExecution: execution } },
    { id: identity.sourceId, data: { canvasAnswer: identity, evidence: evidenceFromTools([submit(answer)],
      { sessionId: 's', itemIds: ['u'], turn: 1 }).record } },
  ] })!.nodes;
  const draft = prepareCanvasDraft({ projectId, requestId: 'branch', composition: { mode: 'pair', ...answer.pair,
    condition: 'nn', direction: 'out', datasetVersion: 'v1' }, intent: 'branch', sourceNodeIds: ['source'],
    researchGoal: { text: '核对同一配对', maxCalls: 12, deadlineMs: 180000 }, researchRevision: revision, now, nodes, edges: [] });
  nodes[2].data.questionDraft = draft;
  const record = nodes[3].data.record!;
  const resolve = () => verificationReference(nodes, projectId, identity.sourceId, record);
  assert.deepEqual(resolve()?.verification, revision.verification);
  assert.equal(verificationReference(nodes, 'another-project', identity.sourceId, record), null);
  assert.equal(verificationReference([...nodes, nodes[2]], projectId, identity.sourceId, record), null);
  for (const mismatch of [
    { researchRevision: undefined },
    { researchRevision: { ...revision, requestId: 'another-rpc' } },
    { researchRevision: { ...revision, verification: { ...revision.verification!, statement: '改写的陈述' } } },
    { composition: { ...draft.composition, condition: 'ln' as const } },
    { composition: { ...draft.composition, src: answer.pair.dst, dst: answer.pair.src } },
    { sourceNodeIds: ['another-source'] },
  ]) {
    nodes[2].data.questionDraft = { ...draft, ...mismatch };
    assert.equal(resolve(), null);
  }
  nodes[2].data.questionDraft = draft;
  nodes[2].data.canvasExecution!.userMessageId = 'another-turn';
  assert.equal(resolve(), null);
});
