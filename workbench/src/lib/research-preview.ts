import type { ResearchInvestigationProjection } from './research-investigation.ts';
import type { ResearchOpportunityProjection } from './research-opportunity.ts';
import { opportunityCitations, type Citation } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';
import { evidenceForInvestigation } from './canvas-investigation.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';
import { declaredForest } from './figures/forest.ts';
import type { AssociationFigure, AssociationReading } from './figures/association-plot.ts';
import type { ForestProjection } from './figures/types.ts';
import { researchScope, type ResearchScope } from './research-scope.ts';
import { researchEvidenceLocator, type ResearchEvidenceLocator, type ResearchEvidenceRow } from './research-evidence-locator.ts';

export interface ResearchPreviewEntry {
  id: string;
  label: string;
  notes: string[];
  locatorIds?: string[];
}

export interface ResearchPreviewQuestion {
  prompt: string;
  reason: string;
  sourceId: string;
  locatorIds?: string[];
}

export interface ResearchPreviewFigureRef {
  sourceId: string;
  label: string;
  issue?: string;
}

export interface ResearchPreviewData {
  kind: 'investigation' | 'opportunity' | 'gwas';
  scope: ResearchScope;
  status: string;
  steps: ResearchPreviewEntry[];
  sources: ResearchPreviewEntry[];
  questions: ResearchPreviewQuestion[];
  figures?: ResearchPreviewFigureRef[];
}

export type ResearchPreviewFigure = { sourceId: string } & ({
  chartType: 'forest';
  plot: Pick<ForestProjection, 'rows' | 'title'>;
  details: string;
  rowLocators: ReadonlyMap<string, string>;
} | {
  chartType: AssociationFigure['chartType'];
  plot: AssociationFigure;
});

interface ResearchPreviewProjection {
  data: ResearchPreviewData;
  figures: ResearchPreviewFigure[];
  locators?: ResearchEvidenceLocator[];
}

interface ResearchTaskSelection {
  task: NonNullable<ResearchScope['task']>;
  owner?: { projectId: string; requestNodeId: string };
  datasetVersion?: string;
  revision?: string;
  sourceUrl?: string;
  readFailed?: boolean;
}

export const INVESTIGATION_PREVIEW_STATES = {
  unobserved: '尚未观察到调查记录', waiting_confirmation: '等待确认调查范围', running: '调查进行中',
  completed: '调查已结束', partial: '已有部分产物', no_result: '已结束，未产生科学产物',
  unsupported: '调查范围暂不支持', stopped: '调查已停止', cancelled: '任务已取消',
  exhausted: '任务预算已耗尽', unknown: '执行或记录状态未知',
} satisfies Record<ResearchInvestigationProjection['state'], string>;

export const INVESTIGATION_STEP_STATES = {
  running: '进行中', published: '已有独立产物', failed: '步骤失败', unpublished: '步骤未产出',
};

export const OPPORTUNITY_PREVIEW_STATES = {
  unobserved: '尚未读到原生记录', running: '原生研究进行中', completed: '本次研究已结束',
  partial: '已有部分研究产物', no_result: '未产生研究提案', unsupported: '来源或范围暂不支持',
  stopped: '研究已停止', cancelled: '任务已取消', exhausted: '预算已耗尽', unknown: '原生研究状态未知；只读回，不重发',
} satisfies Record<ResearchOpportunityProjection['state'], string>;

export const APPLICABILITY_DIMENSIONS = {
  goal: '研究目标', species: '物种', modality: '模态', identifiers: 'ID 与身份',
  sample_unit: '样本单位', evaluation_evidence: '评估依据', resources: '资源',
};

export const APPLICABILITY_STATES = {
  supported: '有依据', conditional: '有条件', incompatible: '不兼容', unknown: '未知', conflict: '有冲突',
};

function recordedText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

const MAX_QUESTIONS = 3;

function visibleQuestions(state: string, questions: ResearchPreviewQuestion[]): ResearchPreviewQuestion[] {
  if (state === 'unknown' || state === 'unobserved') return [];
  return [...new Map(questions.map(question => [question.prompt, question])).values()].slice(0, MAX_QUESTIONS);
}

function versionMismatch(kind: ResearchPreviewData['kind'], task: ResearchTaskSelection | undefined): ResearchPreviewData {
  return {
    kind, status: '原记录与当前数据版本不匹配', steps: [], sources: [], questions: [],
    scope: researchScope({ task: task?.task ?? null, revision: task?.revision ?? null,
      absences: [{ cause: 'version_mismatch', subject: '研究记录' }] }),
  };
}

export function previewInvestigation(projection: ResearchInvestigationProjection, selection?: ResearchTaskSelection): ResearchPreviewProjection {
  const { scope, steps, artifacts, end, state } = projection;
  const root = scope?.root as { type?: unknown; id?: unknown; label?: unknown } | undefined;
  const datasetVersion = recordedText(scope?.dataset_version);
  const expectedVersion = selection?.datasetVersion ?? datasetVersion;
  if (expectedVersion && (datasetVersion && datasetVersion !== expectedVersion || artifacts.some(({ answer }) => {
    const version = recordedText(answer.dataset_version);
    return version !== null && version !== expectedVersion;
  }))) {
    return { data: versionMismatch('investigation', selection), figures: [] };
  }
  const filters = [
    ['方向', recordedText(scope?.direction)], ['关系类型', recordedText(scope?.edge_type)],
    ['最多关系数', scope?.max_edges], ['最小有效 n', scope?.min_n_eff], ['实体对读取上限', scope?.pair_reads],
  ].flatMap(([label, value]) => typeof value === 'string' || typeof value === 'number' && Number.isSafeInteger(value)
    ? [`${label} ${value}`] : []);
  const selected = researchScope({ target: { type: recordedText(root?.type), id: recordedText(root?.id), label: recordedText(root?.label) },
    task: selection?.task ?? null, condition: recordedText(scope?.condition), datasetVersion,
    revision: selection?.revision ?? null, confirmed: scope ? Boolean(projection.raw.confirmation) : null, filters,
    counts: { unit: '发表产物', loaded: end || artifacts.length ? artifacts.length : null,
      total: end ? artifacts.length : null, effectiveN: null },
  });
  if (selection?.readFailed) selected.absences.push({ cause: 'api_error', subject: '原生调查记录' });
  else if (!scope) selected.absences.push({ cause: 'no_record', subject: '调查范围' });
  if (state === 'waiting_confirmation') selected.absences.push({ cause: 'not_run', subject: '范围内的科学读取' });
  if (state === 'no_result') selected.absences.push({ cause: 'recorded_empty', subject: '本次调查的发表产物' });
  const progress: ResearchPreviewEntry[] = steps.map(step => ({
    id: step.startCallId,
    label: `步骤 ${step.ordinal} · ${step.purpose}`,
    notes: [INVESTIGATION_STEP_STATES[step.status],
      ...(step.dependsOn.length ? [`依赖 ${step.dependsOn.join('、')}`] : []), ...step.errors],
  }));
  const sources: ResearchPreviewEntry[] = [];
  const questions: ResearchPreviewQuestion[] = [];
  const figures: ResearchPreviewFigure[] = [];
  const figureRefs: ResearchPreviewFigureRef[] = [];
  const locators: ResearchEvidenceLocator[] = [];
  const analysisIds = new Set<string | null>();
  for (const [index, step] of steps.entries()) {
    if ((step.status === 'failed' || step.status === 'unpublished') && step.errors.length) {
      sources.push(progress[index]);
      questions.push({ prompt: `第 ${step.ordinal} 步「${step.purpose}」还缺哪项可核对的证据？`,
        reason: step.errors[0], sourceId: step.startCallId });
    }
  }
  for (const artifact of artifacts) {
    const { identity, answer } = artifact;
    const sourceId = identity.publicationCallId;
    const stepIndex = steps.findIndex(item => item.id === identity.stepId && item.startCallId === identity.startCallId);
    const step = steps[stepIndex];
    const stepLabel = `步骤 ${step?.ordinal ?? identity.stepId}`;
    const evidence = evidenceForInvestigation(artifact);
    analysisIds.add(recordedText(evidence?.provenance?.analysisId));
    const confounder = evidence?.kind === 'evidence_bundle' ? evidence.payload.confounder : null;
    const unrun = confounder?.status === 'not_run';
    const gap = unrun ? recordedText(confounder.reason) : null;
    const reason = gap ? `混杂分析未运行（${gap}）` : null;
    let locatorIds: string[] | undefined;
    if (evidence && selection?.owner && selection.task.taskId === identity.taskId && selection.task.requestId === identity.requestId && state !== 'unknown') {
      const owner = { ...selection.owner, attemptId: selection.task.attemptId };
      const version = recordedText(evidence.datasetVersion);
      const anatomy = evidenceAnatomy(evidence);
      const relation = anatomy.relations[anatomy.primaryRelationIndex];
      const row: ResearchEvidenceRow | null = unrun ? { kind: 'confounder' }
        : relation?.edgeId ? { kind: 'relation', edgeId: relation.edgeId, index: relation.index } : null;
      const references = [researchEvidenceLocator(owner, identity, { kind: 'publication', datasetVersion: version })];
      if (row) references.push(researchEvidenceLocator(owner, identity, { kind: 'evidence-row', datasetVersion: version, row }));
      locators.push(...references);
      locatorIds = references.map(reference => reference.id);
      if (step) progress[stepIndex].locatorIds = locatorIds;
    }
    sources.push({ id: sourceId, label: `${stepLabel}的独立校验产物`, notes: [
      `原生发表 ${sourceId}`, `输入调用 ${identity.inputCallIds.join('、')}`, ...(reason ? [reason] : []),
    ], ...(locatorIds ? { locatorIds } : {}) });
    if (step && reason) questions.push({ prompt: `第 ${step.ordinal} 步「${step.purpose}」有哪些已留存资料可用于核对混杂因素？`,
      reason, sourceId, ...(locatorIds ? { locatorIds } : {}) });
    if (unrun && !selected.absences.some(item => item.subject === '混杂分析')) {
      selected.absences.push({ cause: 'not_run', subject: '混杂分析' });
    }

    const figureRef: ResearchPreviewFigureRef = { sourceId, label: `查看${stepLabel}的产物图` };
    figureRefs.push(figureRef);
    const spec = evidence?.figureSpec;
    if (answer.figure_spec === null || answer.figure_spec === undefined) figureRef.issue = '该产物没有图形声明。';
    else if (!spec || evidence.datasetVersion !== scope?.dataset_version || evidence.condition !== scope?.condition) {
      figureRef.issue = '无法核对图形声明与当前调查范围。';
    } else {
      const { plot, issue } = declaredForest(evidence);
      if (issue || !plot) figureRef.issue = issue;
      else {
        const { rows } = plot;
        const rowLocators = new Map<string, string>();
        if (locatorIds && selection?.owner) for (const row of rows) {
          const locator = researchEvidenceLocator({ ...selection.owner, attemptId: selection.task.attemptId }, identity,
            { kind: 'evidence-row', datasetVersion: recordedText(evidence.datasetVersion), row: { kind: 'effect', id: row.id } });
          locators.push(locator);
          rowLocators.set(row.id, locator.id);
        }
        figures.push({ sourceId, chartType: 'forest', plot: { title: plot.title, rows }, rowLocators,
          details: [evidence.condition, evidence.datasetVersion, spec.data_ref.coverage,
            `n ${spec.stat.n ?? '未记录'}`, `阈值 ${spec.stat.threshold ?? '未记录'}`].join(' · ') });
      }
    }
  }
  if (end) {
    sources.push({ id: end.callId, label: '原生结束记录', notes: [`结束结果 ${end.outcome}`, ...end.remainingGaps] });
  }
  if (analysisIds.size === 1) selected.analysisId = analysisIds.values().next().value ?? null;
  return { data: {
    kind: 'investigation', scope: selected, status: INVESTIGATION_PREVIEW_STATES[state],
    steps: [...progress, ...projection.issues.map((note, index) => ({ id: `issue-${index}`, label: '原生记录说明', notes: [note] }))],
    sources, questions: visibleQuestions(state, questions), figures: figureRefs,
  }, figures, locators };
}

export function previewOpportunity(projection: ResearchOpportunityProjection, selection?: ResearchTaskSelection): ResearchPreviewProjection {
  const { state, receipts } = projection;
  const sources: ResearchPreviewEntry[] = [];
  const steps: ResearchPreviewEntry[] = [];
  const questions: ResearchPreviewQuestion[] = [];
  const versions = new Set<string>();
  const sourceUrls = new Set<string>();
  const locators = new Map<string, ResearchEvidenceLocator>();
  let partialCapture = false;
  for (const { binding, product, sourceSnapshots, profileSnapshots } of receipts) {
    const publicationId = binding.publicationCallId;
    const locate = (citations: Citation[]) => {
      if (state === 'unknown' || !selection?.owner || selection.task.taskId !== binding.taskId || selection.task.requestId !== binding.requestId || !citations.length) return {};
      const owner = { ...selection.owner, attemptId: selection.task.attemptId };
      const locatorIds = citations.map(citation => {
        const locator = researchEvidenceLocator(owner, binding, citation.kind === 'source-text'
          ? { kind: 'source-text', citation } : { kind: 'dataset-profile', citation });
        locators.set(locator.id, locator);
        return locator.id;
      });
      return { locatorIds: [...new Set(locatorIds)] };
    };
    const citations = opportunityCitations(product);
    sources.push({ id: publicationId, label: '原生研究提案 · 待验证', notes: [
      `原生发表 ${publicationId}`, product.goalRelevance.text, ...product.gaps,
      `可检验的下一步：${product.proposal.question}`,
    ], ...locate(product.goalRelevance.citations) });
    for (const { callId, snapshot } of sourceSnapshots) {
      const { capture } = snapshot;
      sourceUrls.add(snapshot.requestedUrl);
      partialCapture ||= !capture.bodyComplete || !capture.extractionComplete;
      sources.push({ id: callId, label: snapshot.title || '来源捕获', notes: [
        snapshot.resolvedUrl, `来源调用 ${callId}`, `版本 ${snapshot.sourceVersion?.value ?? '未记录'}`,
        `捕获 ${capture.bytesRetained} 字节 · ${snapshot.fetchedAt}`,
        capture.bodyComplete ? '完整正文捕获' : '部分正文捕获', capture.extractionComplete ? '文字抽取完整' : '文字抽取不完整',
        ...capture.limitations,
      ], ...locate(citations.filter(ref => ref.kind === 'source-text' && ref.callId === callId)) });
    }
    for (const { callId, profile } of profileSnapshots) {
      versions.add(profile.datasetVersion);
      sources.push({ id: callId, label: '实际数据概况', notes: [
        `概况调用 ${callId}`, `数据版本 ${profile.datasetVersion}`, ...profile.limitations,
      ], ...locate(citations.filter(ref => ref.kind === 'dataset-profile' && ref.callId === callId)) });
    }
    for (const check of product.applicability) {
      steps.push({ id: `${publicationId}:${check.dimension}`, label: APPLICABILITY_DIMENSIONS[check.dimension],
        notes: [`适用性推断 · 待验证 · ${APPLICABILITY_STATES[check.status]}`, check.reasoning.text, ...check.missing],
        ...locate(check.reasoning.citations) });
    }
    const gaps = product.applicability.filter(check => check.missing.length && check.status !== 'supported');
    const sampleUnit = gaps.find(check => check.dimension === 'sample_unit');
    if (sampleUnit) questions.push({ prompt: '来源使用的样本单位能否与当前研究材料对齐？',
      reason: sampleUnit.missing.join('、'), sourceId: publicationId, ...locate(sampleUnit.reasoning.citations) });
    for (const check of gaps) {
      if (check === sampleUnit) continue;
      questions.push({ prompt: `核对${APPLICABILITY_DIMENSIONS[check.dimension]}时，哪项已有资料可以补上「${check.missing[0]}」？`,
        reason: check.reasoning.text, sourceId: publicationId, ...locate(check.reasoning.citations) });
    }
    questions.push({ prompt: product.proposal.question, reason: '原生研究提案已记录这一可检验的下一步。',
      sourceId: publicationId, ...locate(product.proposal.rationale.citations) });
  }
  const version = versions.size === 1 ? versions.values().next().value ?? null : null;
  if (versions.size > 1 || version && selection?.datasetVersion && version !== selection.datasetVersion) {
    return { data: versionMismatch('opportunity', selection), figures: [] };
  }
  const source = selection?.sourceUrl ?? (sourceUrls.size === 1 ? sourceUrls.values().next().value : undefined);
  const selected = researchScope({ target: { type: '来源研究', id: source ?? null, label: null },
    task: selection?.task ?? null, datasetVersion: version, revision: selection?.revision ?? null,
    counts: { unit: '发表提案', total: projection.end?.publicationCallIds.length ?? null,
      loaded: projection.end || receipts.length ? receipts.length : null, effectiveN: null },
  });
  if (selection?.readFailed) selected.absences.push({ cause: 'api_error', subject: '原生来源研究记录' });
  if (projection.sourceFailures.length) selected.absences.push({ cause: 'api_error', subject: '来源材料' });
  if (projection.profileFailures.length) selected.absences.push({ cause: 'api_error', subject: '数据概况' });
  else if (version === null) selected.absences.push({ cause: 'no_record', subject: '数据概况' });
  if (partialCapture) selected.absences.push({ cause: 'truncated', subject: '来源捕获' });
  if (state === 'no_result') selected.absences.push({ cause: 'recorded_empty', subject: '本次研究的发表提案' });
  for (const failure of [...projection.sourceFailures, ...projection.profileFailures]) {
    sources.push({ id: failure.callId, label: '读取失败', notes: [`原生调用 ${failure.callId}`, failure.failure.message] });
  }
  if (projection.end) steps.push({ id: 'end', label: '原生结束记录', notes: [projection.end.outcome, ...projection.end.gaps] });
  return { data: {
    kind: 'opportunity', scope: selected, status: OPPORTUNITY_PREVIEW_STATES[state],
    steps: [...steps, ...projection.issues.map((note, index) => ({ id: `issue-${index}`, label: '原生记录说明', notes: [note] }))],
    sources: [...new Map(sources.map(source => [source.id, source])).values()], questions: visibleQuestions(state, questions),
  }, figures: [], locators: [...locators.values()] };
}

export function previewGwas(reading: AssociationReading): ResearchPreviewProjection {
  const { query } = reading;
  const result = reading.state === 'settled' ? reading : null;
  const sourceId = 'gwas-original';
  const plot = result?.plot;
  const observed = result?.observed;
  const run = observed?.provenance;
  const summary = observed?.coverage === 'scan_summary';
  const issues = result?.issues ?? [];
  const data: ResearchPreviewData = {
    kind: 'gwas',
    scope: researchScope({
      target: { type: query.type, id: recordedText(query.id), label: null },
      condition: query.condition,
      datasetVersion: observed?.datasetVersion ?? null,
      analysisId: observed?.analysisId ?? null,
      coverage: observed?.coverage ?? null,
      thresholdP: observed?.thresholdP ?? null,
      filters: summary ? [`分箱 ${query.bin}`, '分箱聚合 min_p'] : [],
      counts: { unit: observed ? summary ? '分箱' : '位点' : null,
        loaded: observed?.bins.length ?? null, total: observed?.total ?? null, effectiveN: observed?.effectiveN ?? null },
      absences: issues.map(item => ({ cause: item.cause, subject: item.detail })),
    }),
    status: reading.state === 'settled' ? [
      ...(plot ? [plot.chartType === 'manhattan' ? '已有扫描摘要' : '显著位点轨道'] : ['无可绘制的记录']),
      ...issues.map(item => item.detail),
    ].join(' · ') : reading.message,
    steps: [], questions: [],
    sources: result ? [{ id: sourceId, label: '原 GWAS 详情', notes: [
      ...(observed ? [observed.datasetVersion] : []),
      ...(observed?.asOf ? [`原扫描时间 ${observed.asOf}`] : []),
      ...(observed?.sourceHash ? [`原扫描 SHA-256 ${observed.sourceHash}`] : []),
      ...(run ? [run.run_id, run.reference_assembly, run.method] : []),
    ] }] : [],
  };
  if (reading.state === 'loading') data.scope.absences.push({ cause: 'loading', subject: 'GWAS 结果' });
  if (observed?.truncated) {
    data.scope.absences.push({ cause: 'truncated', subject: summary ? '扫描分箱' : '显著位点' });
  }
  if (plot) data.figures = [{ sourceId, label: run ? '查看 cis-eQTL 图' : '查看 GWAS 图' }];
  return { data, figures: plot ? [{ sourceId, chartType: plot.chartType, plot }] : [] };
}
