import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSharedCanvasesHandler } from '../../dsh/shared-canvases.mjs';
import { prepareCanvasDraft, inspectCanvasDraft } from './canvas-drafts.ts';
import { decodeGraph } from './model.ts';
import { hypothesisQueryKey, resolveHypothesisGoalScope, hypothesisScopeComposition, hypothesisScopedGoal, readHypothesisScope } from './hypothesis-goal-scope.ts';

test('the actual draft save persists frozen scope and exact recompilation; shared read-only blocks writes and corpus creation keeps its captured scope', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hypothesis-goal-save-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'store.json');
  const handler = createSharedCanvasesHandler({ file });
  const path = 'http://local/api/workbench/canvases';
  const projectKey = 'thoughtdag:project:f5';
  const values = { 'thoughtdag:projects': { projects: [{ id: 'f5', name: 'F5 测试', updatedAt: 1 }], activeId: 'f5' },
    [projectKey]: { version: 1, untouched: 'KEEP', state: { nodes: [], edges: [] } } };
  assert.equal((await handler(new Request(path, { method: 'POST', body: JSON.stringify({ baseRevision: 0, values }) }))).status, 200);
  const globals = ['window', 'document', 'localStorage', 'fetch'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => { for (const [key, descriptor] of globals) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key); });
  const entries = new Map<string, string>();
  const storage = { getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value), removeItem: (key: string) => entries.delete(key) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage,
    location: { hash: '', origin: 'http://local' }, history: { state: null } } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } });
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async (_input: string, init?: RequestInit) => handler(new Request(path, init)) });
  const { hydrateWorkbench, persistActiveCanvas, useWorkbench } = await import('../store.ts');
  const { saveCanvasQuestionDraft } = await import('./canvas-draft-store.ts');
  await hydrateWorkbench();
  const filters = { pair: 'metabolite:MET-B|gene:GENE-A', condition: 'nn', dataset: 'older-version', scope: 'current' as const, statuses: ['not_run'] };
  const scope = resolveHypothesisGoalScope(filters, { queryKey: hypothesisQueryKey(filters), pending: false, error: null,
    result: { scope: 'current', dataset_version: 'live-version', filter: { pair: filters.pair, condition: 'nn', dataset_version: 'older-version' },
      total: 0, items: [], dataset_versions: ['older-version', 'live-version'], limit: 50, offset: 0 } }).scope!;
  const draft = prepareCanvasDraft({ projectId: 'f5', requestId: 'f5-request', composition: hypothesisScopeComposition(scope), intent: 'root',
    sourceNodeIds: [], nodes: [], edges: [], now: 'today', researchGoal: { text: hypothesisScopedGoal(scope, '我的待核验预测'), maxCalls: 8, deadlineMs: 40000 } });
  saveCanvasQuestionDraft(draft);
  await persistActiveCanvas();
  // Inspect the actual storage owner readback, not the editor's candidate.
  const stored = await (await handler(new Request(path))).json();
  const restored = decodeGraph(stored.values[projectKey])!;
  const saved = restored.nodes[0].data.questionDraft!;
  assert.deepEqual(saved.composition, draft.composition);
  assert.deepEqual(readHypothesisScope(saved.composition).scope, scope);
  assert.deepEqual(saved.researchGoal, draft.researchGoal);
  const compiled = inspectCanvasDraft(saved, { projectId: 'f5', nodes: restored.nodes, edges: restored.edges });
  assert.deepEqual(compiled.reconciliation, []);
  assert.equal(compiled.compilation.text, draft.contextText);
  assert.match(compiled.compilation.text, /metabolite:MET-B → gene:GENE-A/);
  assert.match(compiled.compilation.text, /条件：正常氮（nn）/);
  assert.match(compiled.compilation.text, /冻结 dataset：older-version/);
  assert.equal(saved.researchGoal?.protocol, undefined);
  assert.equal(restored.nodes[0].data.canvasExecution, undefined);
  assert.equal(restored.nodes[0].data.record, null);
  assert.equal(stored.values[projectKey].untouched, 'KEEP');
  const { dispatchCanvasRequest } = await import('./canvas-execution.ts');
  let hostAccess = 0;
  Object.defineProperty(window, '__dshThoughtDagHost', { configurable: true, get: () => { hostAccess++; throw new Error('must not reach host'); } });
  const currentGraph = useWorkbench.getState();
  const damagedScope = { ...saved, composition: { ...saved.composition, hypothesisScope: {} } };
  const changedText = prepareCanvasDraft({ ...saved, nodes: [], edges: [], now: 'later',
    researchGoal: { ...saved.researchGoal!, text: '文本改查其他配对，但仍携带原范围' } });
  for (const damaged of [damagedScope, changedText]) {
    const readback = decodeGraph({ nodes: [{ id: damaged.requestId, data: { question: damaged.question, questionDraft: damaged } }], edges: [] })!;
    useWorkbench.setState({ nodes: readback.nodes, edges: [] });
    await assert.rejects(dispatchCanvasRequest(damaged.requestId, damaged.contextText), /账本沿用范围/);
    assert.equal(useWorkbench.getState().nodes[0].data.canvasExecution, undefined);
  }
  assert.equal(hostAccess, 0, 'corrupt persisted scope is rejected before host access or admission');
  useWorkbench.setState({ nodes: currentGraph.nodes, edges: currentGraph.edges });
  const bytesBeforeReadOnly = await readFile(file, 'utf8');
  useWorkbench.setState({ readOnly: true, source: 'share' });
  assert.throws(() => saveCanvasQuestionDraft(draft), /可保存的画布/);
  await persistActiveCanvas();
  assert.equal(await readFile(file, 'utf8'), bytesBeforeReadOnly);
  // Example canvases create a blank writable project; the previously captured
  // applied scope is retained, never replaced by an example entity/default.
  useWorkbench.setState({ readOnly: false, source: 'corpus', projectId: null, dirty: false, route: 'hypotheses' });
  const newId = await useWorkbench.getState().createCanvas();
  assert.ok(newId);
  assert.equal(useWorkbench.getState().route, 'hypotheses');
  assert.equal(useWorkbench.getState().nodes.length, 0);
  const newDraft = prepareCanvasDraft({ ...draft, projectId: newId, requestId: 'new-f5-request', nodes: [], edges: [], now: 'later' });
  saveCanvasQuestionDraft(newDraft);
  await persistActiveCanvas();
  const afterCreation = await (await handler(new Request(path))).json();
  const newSaved = decodeGraph(afterCreation.values[`thoughtdag:project:${newId}`])!.nodes[0].data.questionDraft!;
  assert.deepEqual(newSaved.composition, draft.composition);
  assert.equal(newSaved.contextText, draft.contextText);
});
