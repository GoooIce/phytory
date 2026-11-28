import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import type { InvestigationArtifactCandidate, ResearchInvestigationProjection } from './research-investigation.ts';
import { previewGwas, previewInvestigation } from './research-preview.ts';
import { pendingAssociationReading, projectAssociation, receivedScan } from './figures/association-plot.ts';
import {
  SurfaceCatalog as Catalog,
  createResearchPreviewProcessor,
  createResearchPreviewSurface,
  researchPreviewVersion as version,
  type ProcessableMessage,
} from './research-preview-surface.ts';
import { evidenceForInvestigation, investigationArtifactId } from './canvas-investigation.ts';
import { decodeGraph } from './model.ts';
import { resolveResearchLocator } from './research-evidence-locator.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';

function investigationWith(answer: Record<string, unknown>): ResearchInvestigationProjection {
  const identity = { protocol: 'investigation.v1', taskId: 'task', sessionId: 'session', requestId: 'request',
    userMessageId: 'user', turn: 1, turnSeq: 4, stepId: 'step:check', startCallId: 'check', publicationCallId: 'publish',
    publicationCallSeq: 15, publicationResultSeq: 16, inputCallIds: ['bundle'] } as const;
  const validation = { ok: true };
  const publication: InvestigationArtifactCandidate = { answer, validation, scopeDigest: 'scope', tools: [],
    identity: { ...identity, inputCallIds: [...identity.inputCallIds] }, publications: [{ name: 'publish_research_answer',
      callId: 'publish', call: JSON.stringify({ answer }), callSeq: 15, resultSeq: 16, isError: false,
      result: JSON.stringify({ ok: true, artifact: { publication_call_id: 'publish', validation, answer } }) }] };
  return {
    state: 'completed', issues: [], raw: {}, scope: { dataset_version: 'ds-example', condition: 'ln' },
    steps: [{ id: 'step:check', startCallId: 'check', ordinal: 2, purpose: '检查已登记证据和缺口', dependsOn: [],
      status: 'published', errors: [] }], artifacts: [publication],
    end: {
      callId: 'end-investigation', resultSeq: 31, outcome: 'completed',
      remainingGaps: ['未登记分析保持未运行，未执行任何新统计或实验。'],
    },
  };
}

test('a recorded investigation gap ties the next question to its own step and publication', () => {
  const investigation = investigationWith({ answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    confounder: { status: 'not_run', reason: 'no_hypothesis_for_pair_at_this_version' } });
  const { data } = previewInvestigation(investigation);
  assert.equal(data.questions.length, 1);
  assert.match(data.questions[0].prompt, /第 2 步.*混杂/);
  assert.match(data.questions[0].reason, /no_hypothesis_for_pair_at_this_version/);
  assert.equal(data.questions[0].sourceId, 'publish');
  assert.deepEqual(previewInvestigation({ ...investigation, steps: [] }).data.questions, []);
  assert.deepEqual(previewInvestigation({ ...investigation, state: 'unknown' }).data.questions, []);
});

test('the step and suggested question refer to the same saved publication and confounder row', () => {
  const investigation = investigationWith({ answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    confounder: { status: 'not_run', reason: 'no_hypothesis_for_pair_at_this_version' } });
  const { data, locators } = previewInvestigation(investigation,
    { owner: { projectId: 'canvas', requestNodeId: 'original' }, task: { taskId: 'task', requestId: 'request', attemptId: 'attempt' } });

  assert.ok(data.steps[0].locatorIds?.length);
  assert.deepEqual(data.steps[0].locatorIds, data.questions[0].locatorIds);
  const records = data.steps[0].locatorIds.map(id => locators?.find(locator => locator.id === id));
  assert.deepEqual(records.map(locator => locator?.target), [
    { kind: 'publication', datasetVersion: 'ds-example' },
    { kind: 'evidence-row', datasetVersion: 'ds-example', row: { kind: 'confounder' } },
  ]);
  assert.equal(records[1]?.binding.publicationCallId, 'publish');
  assert.equal(records[1]?.attemptId, 'attempt');
});

test('the locator refuses a saved scientific record with changed evidence provenance or validation', () => {
  const investigation = investigationWith({ answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    confounder: { status: 'not_run', reason: 'recorded gap' } });
  const [artifact] = investigation.artifacts;
  const { identity } = artifact;
  const execution: CanvasExecution = { version: 1, projectId: 'canvas', nodeId: 'original', attemptId: 'attempt', startedAt: 'today',
    delivery: 'accepted', observation: 'completed', sessionId: identity.sessionId, requestId: identity.requestId,
    userMessageId: identity.userMessageId, turn: identity.turn, turnSeq: identity.turnSeq,
    task: { protocol: 'investigation.v1', taskId: identity.taskId, datasetVersion: 'ds-example', maxCalls: 4, deadlineMs: 20000 } };
  const owner = { projectId: execution.projectId, requestNodeId: execution.nodeId };
  const locator = previewInvestigation(investigation, { owner, task: { taskId: identity.taskId, requestId: identity.requestId,
    attemptId: execution.attemptId } }).locators![0];
  const evidence = evidenceForInvestigation(artifact)!;
  const nodeId = investigationArtifactId(artifact);
  const [node] = decodeGraph({ nodes: [{ id: nodeId, data: { evidence, validation: evidence.validation,
    researchArtifact: { ...identity, ...owner, attemptId: execution.attemptId, sourceId: nodeId } } }], edges: [] })!.nodes;
  const view = { execution, investigation };
  const original = resolveResearchLocator(locator, view, [node]);
  assert.ok(original.ok && original.nodeId === nodeId);
  for (const data of [
    { ...node.data, record: { ...evidence, fixture: true } },
    { ...node.data, record: { ...evidence, provenance: { ...evidence.provenance, analysisId: 'unrelated' } } },
    { ...node.data, validationRecord: { ...evidence.validation!, state: 'failed' as const } },
  ]) {
    const result = resolveResearchLocator(locator, view, [{ ...node, data }]);
    assert.ok(!result.ok && result.reason === 'record_mismatch');
  }
});

test('the investigation scope uses the native plan and quarantines a version mismatch', () => {
  const investigation = investigationWith({ answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    confounder: { status: 'not_run', reason: 'no_hypothesis_for_pair_at_this_version' } });
  investigation.scope = { ...investigation.scope, root: { type: 'gene', id: 'Zm1', label: 'Gene 1' },
    direction: 'out', edge_type: 'assoc', max_edges: 8, min_n_eff: 30 };
  const selection = { task: { taskId: 'task', requestId: 'request', attemptId: 'attempt-2' }, datasetVersion: 'ds-example', revision: 'previous-task' };
  const result = previewInvestigation(investigation, selection).data;
  assert.equal(result.scope.target.id, 'Zm1');
  assert.equal(result.scope.revision, 'previous-task');
  assert.equal(result.scope.task?.attemptId, 'attempt-2');
  assert.equal(result.scope.counts.effectiveN, null);
  assert.ok(result.scope.filters.includes('最小有效 n 30'));
  assert.ok(result.scope.absences.some(item => item.cause === 'not_run'));

  const mismatched = previewInvestigation(investigation, { ...selection, datasetVersion: 'ds-other' }).data;
  assert.equal(mismatched.scope.absences[0]?.cause, 'version_mismatch');
  assert.equal(mismatched.scope.datasetVersion, null);
  assert.deepEqual(mismatched.sources, []);
  assert.deepEqual(mismatched.questions, []);
});

test('an explicitly unrun analysis remains visible without an explanation', () => {
  const investigation = investigationWith({ answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    confounder: { status: 'not_run' } });
  const { scope, questions } = previewInvestigation(investigation).data;
  assert.deepEqual(scope.absences, [{ cause: 'not_run', subject: '混杂分析' }]);
  assert.deepEqual(questions, []);
});

test('only a matching native validated declaration can display a task figure', () => {
  const answer = { answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    direct: { edges: [
      { edge_id: 'e1', dst: { id: 'example' }, evidence: { stat_name: 'lmm_beta', stat_value: 0.4, ci_low: 0.1, ci_high: 0.7, n_eff: 50 } },
      { edge_id: 'e2', dst: { id: 'outside-the-declaration' }, evidence: { stat_value: -0.3, ci_low: -0.5, ci_high: -0.1, n_eff: 200 } },
    ] } };
  const figureSpec = { schema_version: 'figure-spec/1', fig_id: 'forest-example', chart_type: 'forest',
    data_ref: { dataset_version: 'ds-example', evidence_ids: ['e1'], as_of: '2026-01-01',
      coverage: 'significant_only', content_sha256: '1'.repeat(64) }, encoding: { x: 'effect', x2: 'ci_high', y: 'candidate' },
    stat: { n: 50, threshold: null, threshold_method: 'none', effect: { value: 0.4, ci_low: 0.1, ci_high: 0.7, unit: 'lmm_beta' } },
    uncertainty: { status: 'supported', level: 'medium', reason: 'controlled example', missing: [] },
    read_hint: 'Compare the interval with zero', alt_text: 'One example effect', spec_hash: '2'.repeat(64), caveats: [] };
  const selection = { owner: { projectId: 'canvas', requestNodeId: 'original' },
    task: { taskId: 'task', requestId: 'request', attemptId: 'attempt' } };
  const found = previewInvestigation(investigationWith({ ...answer, figure_spec: figureSpec }), selection);
  const figure = found.figures[0];
  assert.equal(found.data.figures?.[0].sourceId, 'publish');
  assert.equal(figure?.chartType, 'forest');
  if (figure?.chartType === 'forest') {
    assert.deepEqual(figure.plot.rows.map(({ id, effect, ciLow, ciHigh, unit }) => ({ id, effect, ciLow, ciHigh, unit })),
      [{ id: 'e1', effect: 0.4, ciLow: 0.1, ciHigh: 0.7, unit: 'lmm_beta' }]);
    assert.deepEqual(found.locators?.find(locator => locator.id === figure.rowLocators.get('e1'))?.target,
      { kind: 'evidence-row', datasetVersion: 'ds-example', row: { kind: 'effect', id: 'e1' } });
  }
  const missing = previewInvestigation(investigationWith(answer));
  assert.match(missing.data.figures?.[0].issue ?? '', /没有图形声明/);
  assert.deepEqual(missing.figures, []);
  const invalid = previewInvestigation(investigationWith({ ...answer, figure_spec: { ...figureSpec,
    data_ref: { ...figureSpec.data_ref, dataset_version: 'other' } } }));
  assert.match(invalid.data.figures?.[0].issue ?? '', /无法核对/);
  assert.deepEqual(invalid.figures, []);
  const unrelated = previewInvestigation(investigationWith({ ...answer, figure_spec: { ...figureSpec,
    data_ref: { ...figureSpec.data_ref, evidence_ids: ['e3'] } } }));
  assert.match(unrelated.data.figures?.[0].issue ?? '', /无法在原产物中找到/);
  assert.deepEqual(unrelated.figures, []);
  const [first] = answer.direct.edges;
  const inferred = previewInvestigation(investigationWith({ ...answer,
    direct: { edges: [{ dst: first.dst, evidence: first.evidence }] }, figure_spec: { ...figureSpec,
      data_ref: { ...figureSpec.data_ref, evidence_ids: ['edge-1'] } } }));
  assert.match(inferred.data.figures?.[0].issue ?? '', /无法在原产物中找到/);
  assert.deepEqual(inferred.figures, []);
  for (const patch of [{ ci_high: undefined }, { stat_name: 'unexpected_unit' }, { ci_high: 0.8 }, { condition: 'nn' }]) {
    const [edge] = answer.direct.edges;
    const incomplete = previewInvestigation(investigationWith({ ...answer, figure_spec: figureSpec,
      direct: { edges: [{ ...edge, evidence: { ...edge.evidence, ...patch } }] } }), selection);
    assert.match(incomplete.data.figures?.[0].issue ?? '', /置信区间或原统计单位无法核对/);
    assert.ok(incomplete.data.sources.find(source => source.id === 'publish')?.locatorIds?.length);
    assert.deepEqual(incomplete.figures, []);
  }
});

test('GWAS 待输入与正在读取分别显示，精确归档可在表型为空时读取', () => {
  const query = { type: 'gene', id: '   ', condition: 'ln', bin: '100kb' };
  const idle = previewGwas(pendingAssociationReading(query)).data;
  assert.equal(idle.status, '请输入表型 ID');
  assert.equal(idle.scope.target.id, null);
  assert.deepEqual(idle.scope.absences, []);
  assert.deepEqual(idle.sources, []);
  const archive = { run_id: 'cis-' + 'a'.repeat(32), output_sha256: 'b'.repeat(64) };
  for (const target of [{ ...query, id: 'TRL' }, { ...query, run: archive }]) {
    const pending = previewGwas(pendingAssociationReading(target)).data;
    assert.equal(pending.status, '正在读取 GWAS 结果');
    assert.deepEqual(pending.scope.absences.map(item => item.cause), ['loading']);
    assert.equal(pending.scope.counts.loaded, null);
  }
});

test('a GWAS preview uses the loaded record’s coverage and refuses an unrelated condition', () => {
  const requested = { type: 'root_trait', id: 'TRL', condition: 'ln', bin: '100kb' };
  const record = { dataset_version: 'ds20261017.0', condition: 'ln', phenotype: { type: 'root_trait', id: 'TRL' }, n_eff: 231, total: 5 };
  const bins = [{ chr: 1, start: 1, end: 100_000, min_p: 0.01, bin_id: 'chr1:1-100000', lead_snp: 'chr1_150', n_bin: 1, n_tested_bin: 1 }];
  const summary = { ...record, mode: 'summary', bin: '100kb', coverage: 'scan_summary', bins, n_bins: 70 };

  const variants = { ...record, variants: [{ entity: { type: 'variant', id: 'chr1_100' }, evidence: { p_raw: 0.01 } }] };
  const show = (query: typeof requested & { datasetVersion?: string }, scan: unknown, calls: unknown) =>
    previewGwas(projectAssociation(query, receivedScan(scan), receivedScan(calls)));
  const scan = show(requested, summary, variants);
  const figure = scan.figures[0];
  assert.equal(figure?.chartType, 'manhattan');
  if (figure?.chartType === 'manhattan') assert.equal(figure.plot.thresholdP, null);
  assert.ok(scan.data.scope.filters.some(filter => filter.includes('min_p')));
  assert.deepEqual(scan.data.scope.counts, { unit: '分箱', loaded: 1, total: 70, effectiveN: 231 });
  const significant = show(requested, null, { ...variants, n_eff: 0 });
  assert.equal(significant.figures[0]?.chartType, 'variant_track');
  assert.deepEqual(significant.data.scope.counts, { unit: '位点', loaded: 1, total: 5, effectiveN: null });
  assert.match(significant.data.status, /缺少扫描摘要/);
  const bound = { ...requested, datasetVersion: record.dataset_version };
  const staleSummary = previewGwas(projectAssociation(bound, { kind: 'stale' }, receivedScan(variants)));
  assert.equal(staleSummary.figures[0]?.chartType, 'variant_track');
  assert.match(staleSummary.data.status, /扫描摘要与当前数据版本不匹配/);
  const unverified = previewGwas(projectAssociation(requested, { kind: 'stale' }, receivedScan(variants)));
  assert.deepEqual(unverified.figures, []);
  assert.equal(unverified.data.scope.datasetVersion, null);
  const stale = show({ ...requested, condition: 'nn' }, summary, variants);
  assert.deepEqual(stale.figures, []);
  assert.match(stale.data.status, /不匹配/);
});

test('GWAS scope distinguishes partial coverage, a recorded empty scan, and an unreadable result', () => {
  const query = { type: 'root_trait', id: 'TRL', condition: 'ln', bin: '100kb', datasetVersion: 'ds20261017.0' };
  const bins = [{ chr: 1, start: 1, end: 100_000, min_p: 0.01, bin_id: 'chr1:1-100000', lead_snp: 'chr1_150', n_bin: 1, n_tested_bin: 1 }];
  const summary = { dataset_version: 'ds20261017.0', condition: 'ln', phenotype: { type: 'root_trait', id: 'TRL' },
    mode: 'summary', coverage: 'scan_summary', bin: '100kb', n_eff: 231, n_bins: 70, bins };
  const partial = previewGwas(projectAssociation(query, receivedScan(summary), { kind: 'absent' })).data.scope;
  assert.deepEqual(partial.target, { type: 'root_trait', id: 'TRL', label: null });
  assert.equal(partial.condition, 'ln');
  assert.equal(partial.datasetVersion, 'ds20261017.0');
  assert.deepEqual(partial.counts, { unit: '分箱', loaded: 1, total: 70, effectiveN: 231 });
  assert.ok(partial.absences.some(item => item.cause === 'truncated'));

  const empty = previewGwas(projectAssociation(query, receivedScan({ ...summary, bins: [], n_bins: 0 }), { kind: 'absent' })).data.scope;
  assert.equal(empty.coverage, 'scan_summary');
  assert.equal(empty.counts.total, 0);
  assert.ok(empty.absences.some(item => item.cause === 'recorded_empty'));

  const failure = previewGwas(projectAssociation(query, { kind: 'failed' }, { kind: 'failed' })).data.scope;
  assert.ok(failure.absences.every(item => item.cause === 'api_error'));
  assert.equal(failure.counts.total, null);
  assert.equal(failure.datasetVersion, null);
});

test('the real A2UI processor validates preview commands and keeps replay scoped to its owner', () => {
  const catalogId = 'urn:genieyumi:preview-test:1';
  const catalog = new Catalog(catalogId, version, [{ name: 'Progress', schema: z.object({}).strict() }]);
  const original = createResearchPreviewProcessor(catalog);
  const next = createResearchPreviewProcessor(catalog);
  const invalid = createResearchPreviewProcessor(catalog);
  const surfaceId = 'view';
  const create = { version, createSurface: { surfaceId, catalogId, components: [{ id: 'root', component: 'Progress' }] } } satisfies ProcessableMessage;
  const update = (status: string): ProcessableMessage => ({ version, updateDataModel: { surfaceId, path: '/status', value: status } });
  try {
    assert.throws(() => invalid.processMessages({ ...create, version: 'v0.9' }));
    assert.throws(() => invalid.processMessages({ ...create, createSurface: {
      ...create.createSurface, components: [{ id: 'root', component: 'Unregistered' }],
    } }));
    original.processMessages([create, update('original')]);
    next.processMessages([create, update('selected'), update('selected')]);
    original.processMessages(update('late original result'));
    assert.equal(next.getSurface(surfaceId)?.dataModel.get('/status'), 'selected');
    assert.throws(() => next.processMessages({ version, deleteSurface: { surfaceId } }));
    assert.equal(next.getSurface(surfaceId)?.dataModel.get('/status'), 'selected');
  } finally {
    invalid.dispose();
    original.dispose();
    next.dispose();
  }
});

test('the bound A2UI surface keeps its last valid scope when an update is outside the selected record', () => {
  const catalogId = 'urn:genieyumi:bound-preview-test:1';
  const catalog = new Catalog(catalogId, version, [{ name: 'Scope', schema: z.object({}).strict() }]);
  const query = { type: 'root_trait', id: 'TRL', condition: 'ln', bin: '100kb', datasetVersion: 'ds20261017.0' };
  const record = { condition: 'ln', dataset_version: 'ds20261017.0', phenotype: { type: 'root_trait', id: 'TRL' }, total: 0 };
  const data = previewGwas(projectAssociation(query, { kind: 'absent' }, receivedScan({ ...record, variants: [] }))).data;
  let native = { owner: 'selected', data };
  const view = createResearchPreviewSurface(catalog, { surfaceId: 'view', catalogId,
    components: [{ id: 'root', component: 'Scope' }] }, () => native);
  try {
    view.publish('selected', data);
    view.publish('selected', data);
    assert.throws(() => view.publish('old', { ...data, status: 'stale' }));
    assert.throws(() => view.publish('selected', { ...data, scope: { ...data.scope, datasetVersion: 'ds-other' } }));
    assert.throws(() => view.publish('selected', { ...data, scope: { ...data.scope,
      counts: { unit: '分箱', loaded: 2, total: 1, effectiveN: null } } }));
    assert.throws(() => view.publish('selected', { ...data, questions: [{ prompt: '为什么？', reason: '旧记录', sourceId: 'unknown' }] }));
    assert.throws(() => view.publish('selected', { ...data,
      sources: [{ id: 'stale-source', label: '上一条记录', notes: [] }],
      questions: [{ prompt: '为什么？', reason: '旧记录', sourceId: 'stale-source' }],
    }));
    assert.equal(view.surface.dataModel.get('/preview/status'), data.status);
    assert.equal(view.surface.dataModel.get('/preview/scope/datasetVersion'), 'ds20261017.0');
    const updated = { ...data, sources: [...data.sources, { id: 'followup', label: '新来源', notes: [] }] };
    native = { owner: 'selected', data: updated };
    view.publish('selected', updated);
    assert.deepEqual(view.surface.dataModel.get('/preview/sources'), updated.sources);
    assert.throws(() => view.publish('selected', data));
  } finally {
    view.dispose();
  }
});

test('a native locator cannot be reassigned to a different step or question by an A2UI update', () => {
  const catalogId = 'urn:genieyumi:bound-location-test:1';
  const catalog = new Catalog(catalogId, version, [{ name: 'Scope', schema: z.object({}).strict() }]);
  const investigation = investigationWith({ answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln',
    confounder: { status: 'not_run', reason: 'recorded gap' } });
  const { data } = previewInvestigation(investigation, { owner: { projectId: 'canvas', requestNodeId: 'original' },
    task: { taskId: 'task', requestId: 'request', attemptId: 'attempt' } });
  const surface = createResearchPreviewSurface(catalog, { surfaceId: 'view', catalogId,
    components: [{ id: 'root', component: 'Scope' }] }, () => ({ owner: 'selected', data }));
  try {
    surface.publish('selected', data);
    const step = data.steps[0], question = data.questions[0];
    assert.ok(step.locatorIds?.length);
    assert.throws(() => surface.publish('selected', { ...data, steps: [{ ...step, id: 'different-step' }] }), /证据定位/);
    assert.throws(() => surface.publish('selected', { ...data, questions: [{ ...question, prompt: 'different question' }] }), /证据定位/);
    assert.deepEqual(surface.surface.dataModel.get('/preview/steps'), data.steps);
    assert.deepEqual(surface.surface.dataModel.get('/preview/questions'), data.questions);
  } finally { surface.dispose(); }
});
