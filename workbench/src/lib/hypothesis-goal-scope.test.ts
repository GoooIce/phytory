import assert from 'node:assert/strict';
import test from 'node:test';
import { hypothesisFilterKey, hypothesisQueryKey, resolveHypothesisGoalScope, hypothesisScopeKey,
  hypothesisScopeComposition, hypothesisScopeHeader, hypothesisScopedGoal, hypothesisGoalBody, readHypothesisScope,
  type HypothesisGoalFilters } from './hypothesis-goal-scope.ts';
import type { HypothesisListResponse } from './hypothesis/ledger.ts';
import { goalBufferKey, readGoalBuffer, writeGoalBuffer, clearGoalBuffer } from './research-goal-buffer.ts';
import { inspectCanvasDraft, prepareCanvasDraft } from './canvas-drafts.ts';
import { decodeGraph, encodeGraph } from './model.ts';

const filters: HypothesisGoalFilters = { pair: 'gene:GENE-A|metabolite:MET-B', condition: 'ln', dataset: '', scope: 'current', statuses: [] };
function response(applied = filters, dataset = 'frozen-v1'): HypothesisListResponse {
  return { dataset_version: 'frozen-v1', scope: applied.scope,
    filter: { pair: applied.pair, condition: applied.condition, dataset_version: dataset },
    dataset_versions: [dataset], total: 0, items: [], limit: 50, offset: 0 };
}
function resolve(applied = filters, result = response(applied)) {
  return resolveHypothesisGoalScope(applied, { queryKey: hypothesisQueryKey(applied), result, pending: false, error: null });
}
function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

test('an empty read-only registry still supplies the exact applied ordered pair, condition and concrete version', () => {
  const scope = resolve().scope!;
  assert.deepEqual(scope.src, { type: 'gene', id: 'GENE-A' });
  assert.deepEqual(scope.dst, { type: 'metabolite', id: 'MET-B' });
  assert.equal(scope.condition, 'ln');
  assert.equal(scope.datasetVersion, 'frozen-v1');
  assert.deepEqual(readHypothesisScope(hypothesisScopeComposition(scope)).scope, scope);
  const reversed = resolve({ ...filters, pair: 'metabolite:MET-B|gene:GENE-A' }).scope!;
  assert.equal(reversed.src.id, 'MET-B');
  assert.notDeepEqual(hypothesisScopeKey(reversed), hypothesisScopeKey(scope));
});

test('no applied pair, half pairs, missing conditions and all versions never silently choose a narrower scope', () => {
  for (const applied of [
    { ...filters, pair: null }, { ...filters, pair: 'gene:GENE-A|metabolite:' },
    { ...filters, pair: 'gene:|metabolite:MET-B' }, { ...filters, pair: 'unsupported:X|gene:Y' },
    { ...filters, condition: '' }, { ...filters, condition: 'unknown' },
    { ...filters, scope: 'all' as const },
  ]) assert.equal(resolve(applied).scope, null);
  for (const condition of ['ln', 'nn', 'paired_response']) {
    assert.equal(resolve({ ...filters, condition }).scope?.condition, condition);
  }
});

test('filter changes are fenced before the load effect and old, mismatched or failed responses cannot authorize entry', () => {
  const old = { queryKey: hypothesisQueryKey(filters), result: response(), pending: false, error: null };
  for (const next of [{ ...filters, condition: 'nn' }, { ...filters, dataset: 'other-version' },
    { ...filters, pair: 'gene:OTHER|metabolite:MET-B' }]) {
    assert.equal(resolveHypothesisGoalScope(next, old).scope, null, 'before any effect updates pending');
  }
  assert.equal(resolveHypothesisGoalScope(filters, { ...old, unappliedPair: true }).scope, null, 'a previously valid pair cannot authorize half-filled pending inputs');
  assert.equal(resolveHypothesisGoalScope(filters, { ...old, pending: true }).scope, null);
  assert.equal(resolveHypothesisGoalScope(filters, { ...old, error: 'failed' }).scope, null);
  for (const result of [ { ...response(), filter: { ...response().filter, pair: 'gene:OTHER|metabolite:MET-B' } },
    { ...response(), filter: { ...response().filter, condition: 'nn' } }, response(filters, 'different-version'),
    { ...response(), filter: { ...response().filter, dataset_version: null } } ]) {
    assert.equal(resolveHypothesisGoalScope(filters, { ...old, result }).scope, null);
  }
});

test('an explicitly selected old version stays frozen despite a different current version', () => {
  const applied = { ...filters, dataset: 'older-version' };
  const scope = resolve(applied, response(applied, 'older-version')).scope!;
  assert.equal(scope.datasetVersion, 'older-version');
  assert.match(hypothesisScopedGoal(scope, '检验预测'), /冻结 dataset：older-version/);
  assert.doesNotMatch(hypothesisScopedGoal(scope, '检验预测'), /冻结 dataset：frozen-v1/);
});

test('unsent inputs are isolated by project, draft, independent entry, frozen version and each filter combination', () => {
  const store = storage();
  const owner = { projectId: 'p', entryPoint: 'hypothesis' as const, intent: 'root' as const, sourceNodeIds: [] };
  const keyFor = (applied: HypothesisGoalFilters) => goalBufferKey({ ...owner, hypothesisScope: hypothesisScopeKey(resolve(applied).scope!) });
  const independent = goalBufferKey(owner);
  const initialKey = keyFor(filters);
  const buffer = { version: 1 as const, goal: { text: '尚未发送\n我的预测', maxCalls: 4, deadlineMs: 23000 }, intent: 'root' as const, sourceNodeIds: [], entryMode: 'evidence' as const };
  writeGoalBuffer(store, independent, { ...buffer, goal: { ...buffer.goal, text: '独立入口的内容' } });
  writeGoalBuffer(store, initialKey, buffer);
  assert.deepEqual(readGoalBuffer(store, initialKey), buffer);
  const different = [ keyFor({ ...filters, condition: 'nn' }), keyFor({ ...filters, statuses: ['supported'] }),
    keyFor({ ...filters, pair: 'gene:OTHER|metabolite:MET-B' }), keyFor({ ...filters, dataset: 'frozen-v1' }),
    goalBufferKey({ ...owner, hypothesisScope: [...hypothesisScopeKey(resolve().scope!).slice(0, 1), 'future-version'] }),
    goalBufferKey({ ...owner, projectId: 'other', hypothesisScope: hypothesisScopeKey(resolve().scope!) }),
    goalBufferKey({ ...owner, draftId: 'saved-request', hypothesisScope: hypothesisScopeKey(resolve().scope!) }) ];
  for (const key of different) { assert.notEqual(key, initialKey); assert.equal(readGoalBuffer(store, key), null); }
  const scopedOtherKey = keyFor({ ...filters, condition: 'nn' });
  writeGoalBuffer(store, scopedOtherKey, { ...buffer, goal: { ...buffer.goal, text: '另一条件的输入' } });
  clearGoalBuffer(store, initialKey);
  assert.equal(readGoalBuffer(store, independent)?.goal.text, '独立入口的内容');
  assert.equal(readGoalBuffer(store, scopedOtherKey)?.goal.text, '另一条件的输入');
  assert.equal(hypothesisFilterKey({ ...filters, statuses: ['refuted', 'supported'] }),
    hypothesisFilterKey({ ...filters, statuses: ['supported', 'refuted'] }));
});

test('saved and refreshed drafts compile the exact frozen scope into real execution input without writing registry evidence', () => {
  const scope = resolve().scope!;
  const body = '先写出支持与反驳预测，再核验；缺少记录则说明不足。';
  const goal = { text: hypothesisScopedGoal(scope, body), maxCalls: 9, deadlineMs: 52000 };
  const draft = prepareCanvasDraft({ projectId: 'p', requestId: 'request', composition: hypothesisScopeComposition(scope),
    intent: 'root', sourceNodeIds: [], nodes: [], edges: [], now: 'today', researchGoal: goal });
  const graph = decodeGraph({ extra: 'KEEP', nodes: [{ id: draft.requestId, data: { question: draft.question,
    questionDraft: draft, unknown: 'KEEP-NODE' } }], edges: [] })!;
  const restored = decodeGraph(encodeGraph(graph, graph))!;
  const saved = restored.nodes[0].data.questionDraft!;
  assert.deepEqual(saved.researchGoal, goal);
  assert.deepEqual(readHypothesisScope(saved.composition).scope, scope);
  const inspection = inspectCanvasDraft(saved, { projectId: 'p', nodes: restored.nodes, edges: [] });
  assert.deepEqual(inspection.reconciliation, []);
  assert.deepEqual(inspection.compilation.issues, []);
  assert.equal(inspection.compilation.text, draft.contextText);
  assert.match(inspection.compilation.text, /gene:GENE-A → metabolite:MET-B/);
  assert.match(inspection.compilation.text, /条件：低氮（ln）/);
  assert.match(inspection.compilation.text, /\[dataset frozen-v1/);
  assert.match(inspection.compilation.text, /冻结 dataset：frozen-v1/);
  assert.match(inspection.compilation.text, /不能自动改用其他范围/);
  assert.equal(inspection.compilation.text.split(hypothesisScopeHeader(scope)).length, 2);
  assert.equal(hypothesisGoalBody(scope, saved.researchGoal!.text), body);
  assert.equal(hypothesisGoalBody(scope, body), body);
  assert.equal(restored.nodes[0].data.record, null);
  assert.equal((restored.rawNodes.get('request')!.data as Record<string, unknown>).unknown, 'KEEP-NODE');
  assert.equal(restored.envelope.extra, 'KEEP');
  assert.equal(saved.source, undefined);
  assert.deepEqual(saved.sourceNodeIds, []);
  assert.equal(saved.researchRevision, undefined);
  assert.match(readHypothesisScope({ ...saved.composition, datasetVersion: 'different-live-version' }).issue!, /无法恢复/);
});

test('UI scope reads are safe for damaged persisted extensions and do not invent scope for independent drafts', () => {
  for (const value of [undefined, null, 'unknown', {}, { mode: 'pair' }]) {
    assert.deepEqual(readHypothesisScope(value), { scope: null, issue: null });
  }
  const composition = hypothesisScopeComposition(resolve().scope!);
  for (const hypothesisScope of [undefined, null, {}, [], 42, { version: 1 }, { ...composition.hypothesisScope, filters: {} },
    { ...composition.hypothesisScope, src: undefined },
    { ...composition.hypothesisScope, filters: { ...filters, statuses: null } },
    { ...composition.hypothesisScope, condition: 'nn' },
    { ...composition.hypothesisScope, datasetVersion: 'not_recorded' }]) {
    const read = readHypothesisScope({ ...composition, hypothesisScope });
    assert.equal(read.scope, null);
    assert.match(read.issue!, /无法恢复/);
  }
});

test('persisted scope corruption and regenerated but inconsistent goal text require reconciliation', () => {
  const scope = resolve().scope!;
  const input = { projectId: 'p', requestId: 'request', composition: hypothesisScopeComposition(scope),
    intent: 'root' as const, sourceNodeIds: [], nodes: [], edges: [], now: 'today',
    researchGoal: { text: hypothesisScopedGoal(scope, '我的预测'), maxCalls: 12, deadlineMs: 30000 } };
  const original = prepareCanvasDraft(input);
  for (const hypothesisScope of [null, {}, { ...scope, condition: 'nn' }, { ...scope, src: { type: 'gene', id: 'OTHER' } },
    { ...scope, datasetVersion: 'other' }]) {
    const corrupted = { ...original, composition: { ...original.composition, hypothesisScope } };
    assert.match(inspectCanvasDraft(corrupted, input).reconciliation.join('\n'), /账本沿用范围/);
  }
  // These drafts deliberately have consistent question/contextText, so only
  // the scope invariant can reject them after normal recompilation.
  for (const text of [ '改查其他范围', input.researchGoal.text.replace('gene:GENE-A', 'gene:OTHER'),
    input.researchGoal.text.replace('低氮（ln）', '正常氮（nn）'), input.researchGoal.text.replace('frozen-v1', 'other-version'),
    `${hypothesisScopeHeader(scope)}\n\n` ]) {
    const changed = prepareCanvasDraft({ ...input, researchGoal: { ...input.researchGoal, text } });
    assert.equal(changed.question, text);
    assert.match(inspectCanvasDraft(changed, input).reconciliation.join('\n'), /账本沿用范围与研究目标文本不一致/);
  }
  const missing = { ...original, composition: { ...original.composition } };
  Reflect.deleteProperty(missing.composition, 'hypothesisScope');
  assert.match(inspectCanvasDraft(missing, input).reconciliation.join('\n'), /账本沿用范围缺失/);
  const ordinary = prepareCanvasDraft({ ...input, composition: { mode: 'entity', condition: 'paired_response', direction: 'both', datasetVersion: null },
    researchGoal: { ...input.researchGoal, text: '独立研究目标' } });
  assert.deepEqual(inspectCanvasDraft(ordinary, input).reconciliation, [], 'independent entry retains its existing meaning');
});
