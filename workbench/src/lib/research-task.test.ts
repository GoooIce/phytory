import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectCanvasDraft, prepareCanvasDraft } from './canvas-drafts.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { validateResearchGoal } from './research-task.ts';

test('optional explanation comparison requires explicit investigation and survives local goal roundtrip', () => {
  const goal = { text: '比较已有结果的不同解释', maxCalls: 24, deadlineMs: 180000, protocol: 'investigation.v1' as const, compareExplanations: true };
  assert.throws(() => validateResearchGoal({ ...goal, protocol: undefined }), /调查|解释/);
  assert.throws(() => validateResearchGoal({ ...goal, compareExplanations: 'true' } as unknown as typeof goal), /解释/);
  const draft = prepareCanvasDraft({ requestId: 'r', projectId: 'p', composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'frozen' },
    researchGoal: goal, intent: 'root', sourceNodeIds: [], nodes: [], edges: [], now: 'today' });
  const graph = decodeGraph({ nodes: [{ id: 'r', data: { questionDraft: draft } }] })!;
  assert.equal(decodeGraph(encodeGraph(graph, graph))!.nodes[0].data.questionDraft!.researchGoal!.compareExplanations, true);
});

test('a bounded natural-language goal stays local, verbatim and isolated through save and restore', () => {
  const input = { requestId: 'r', projectId: 'p', composition: { mode: 'entity' as const, condition: 'ln' as const,
    direction: 'both' as const, datasetVersion: 'frozen' }, intent: 'root' as const, sourceNodeIds: [], nodes: [], edges: [], now: 'today',
    researchGoal: { text: '研究 Norbergenin 的关联；缺少条件时先询问我。', maxCalls: 12, deadlineMs: 180000 } };
  const draft = prepareCanvasDraft(input);
  assert.equal(draft.question, input.researchGoal.text);
  assert.match(draft.contextText, /研究 Norbergenin/);
  assert.doesNotMatch(draft.contextText, /evidence_bundle|query_neighborhood/);
  assert.deepEqual(inspectCanvasDraft(draft, input).reconciliation, []);
  const graph = decodeGraph({ nodes: [{ id: 'r', data: { questionDraft: draft } }] })!;
  assert.deepEqual(decodeGraph(encodeGraph(graph, graph))!.nodes[0].data.questionDraft?.researchGoal, input.researchGoal);
  assert.ok(inspectCanvasDraft({ ...draft, researchGoal: { ...input.researchGoal, text: 'changed' } }, input).reconciliation.length);
  for (const maxCalls of [0, Infinity, 1.5]) assert.throws(() => prepareCanvasDraft({ ...input, researchGoal: { ...input.researchGoal, maxCalls } }));
});

test('editing a saved goal preserves extension fields and permits an explicit return to precise composition', () => {
  const composition = { mode: 'entity' as const, src: { type: 'gene', id: 'GENE-A' }, condition: 'ln' as const,
    direction: 'both' as const, datasetVersion: 'frozen' };
  const input = { requestId: 'r', projectId: 'p', composition, intent: 'root' as const, sourceNodeIds: [], nodes: [], edges: [], now: 'first' };
  const original = { ...prepareCanvasDraft({ ...input, researchGoal: { text: '研究这个名称', maxCalls: 12, deadlineMs: 180000 } }),
    futureField: { keep: true }, composition: { ...composition, futureComposition: 'KEEP' } };
  const edited = prepareCanvasDraft({ ...input, baseDraft: original, now: 'second' });
  assert.equal(edited.researchGoal, undefined);
  assert.equal(edited.createdAt, 'first');
  assert.deepEqual((edited as typeof original).futureField, { keep: true });
  assert.equal((edited.composition as typeof original.composition).futureComposition, 'KEEP');
  assert.deepEqual(inspectCanvasDraft(edited, input).reconciliation, []);
});
