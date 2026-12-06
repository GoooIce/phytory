import type { WorkbenchNode } from './model.ts';
import type { ResearchRevision } from './research-revision.ts';
import type { CanvasExecutionView } from './canvas-turn/index.ts';
import { canvasPredictionLocation, readCanvasPredictions, savedCanvasPredictions } from './canvas-view-prediction.ts';
import { canvasViewRequest } from './canvas-composed-view.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';

/** A local, verbatim selection of public text. It does not validate the
 * prediction's scientific meaning or register a hypothesis. */
export type VerificationCriterion = {
  version: 1; text: string; start: number; end: number;
} & ({ kind: 'public-statement'; turn?: number; turnSeq: number; endSeq: number; selectedByResearcher?: true }
  | { kind: 'canvas-prediction'; callId: string; resultSeq: number; targetCondition: string; selectedByResearcher: true }
  | { kind: 'publication'; nodeId: string; publicationCallId: string;
      field: 'narration' | 'caveat'; caveatIndex?: number; selectedByResearcher: true });

export function criterionPublicationTexts(node: WorkbenchNode, origin: Pick<ResearchRevision, 'sessionId' | 'requestId' | 'taskId'>) {
  const record = node.data.record, research = record?.provenance?.research;
  if (!record?.provenance || !research || node.data.archived || record.fixture || record.provenance.fixture
    || record.provenance.sessionId !== origin.sessionId || research.requestId !== origin.requestId
    || research.taskId !== origin.taskId || !research.publicationCallId) return [];
  const reading = evidenceAnatomy(record).acceptedReading;
  if (!reading) return [];
  const base = { nodeId: node.id, publicationCallId: research.publicationCallId,
    publicationLabel: record.kind === 'evidence_bundle' ? '配对证据' : record.kind === 'entity_relations' ? '候选关系' : '调查发表' };
  return [
    ...(reading.narration ? [{ ...base, field: 'narration' as const, text: reading.narration, label: '发表正文' }] : []),
    ...reading.caveats.map((text, caveatIndex) => ({ ...base, field: 'caveat' as const, caveatIndex, text, label: `附注 ${caveatIndex + 1}` })),
  ];
}

export function verificationCriterionIssue(revision: ResearchRevision, nodes: readonly WorkbenchNode[],
  options: { requireSelection?: boolean } = {}): string | null {
  const reference = revision.verification, citation = reference?.criterion;
  if (!citation) return '旧草稿未记录判据的明确出处，可能来自自动拼接附注。原稿保留；请返回原调查选定公开陈述或逐字引用后重新准备。';
  if (citation.version !== 1 || typeof citation.text !== 'string' || !Number.isSafeInteger(citation.start)
    || !Number.isSafeInteger(citation.end) || citation.start < 0 || citation.end <= citation.start || citation.end > citation.text.length
    || reference!.statement !== citation.text.slice(citation.start, citation.end) || !reference!.statement.trim()) {
    return '判据引用必须是所选来源中连续、未经改写的逐字原文；请返回原调查重新选择。';
  }
  const origins = nodes.filter(node => node.id === revision.nodeId);
  const execution = origins.length === 1 ? origins[0].data.canvasExecution : undefined;
  if (!execution || execution.projectId !== revision.projectId || execution.nodeId !== revision.nodeId
    || execution.attemptId !== revision.attemptId || execution.sessionId !== revision.sessionId
    || execution.requestId !== revision.requestId || execution.task?.taskId !== revision.taskId) return '判据的原调查身份无法核对；请返回原调查读取原记录。';
  if (citation.kind === 'public-statement') {
    if (citation.selectedByResearcher !== true && options.requireSelection !== false) {
      return '公开陈述尚未经研究者逐字选引并确认含预测与判据；原文保留，请返回原调查明确选定。';
    }
    return (citation.turn === undefined || Number.isSafeInteger(citation.turn) && citation.turn > 0 && citation.turn === execution.turn)
      && Number.isSafeInteger(citation.turnSeq) && Number.isSafeInteger(citation.endSeq)
      && citation.turnSeq === execution.turnSeq && citation.endSeq === execution.endSeq ? null : '公开陈述的原生回合已变化；请重新读取原调查。';
  }
  if (citation.kind === 'canvas-prediction') {
    const prediction = savedCanvasPredictions(origins[0]).filter(item => item.callId === citation.callId);
    const value = prediction.length === 1 ? prediction[0] : undefined;
    return value && canvasViewRequest(nodes, revision.projectId, value) === origins[0]
      && citation.selectedByResearcher === true && value.resultSeq === citation.resultSeq
      && value.prediction.text === citation.text && value.prediction.target_condition === citation.targetCondition
      && reference.scope?.targetCondition === citation.targetCondition
      ? null : '公开预测的原文、目标条件或发表事件无法核对。';
  }
  if (citation.kind !== 'publication' || citation.selectedByResearcher !== true) return '请明确选定一项成功发表中的逐字预测与判据。';
  const sources = nodes.filter(node => node.id === citation.nodeId);
  const text = sources.length === 1 ? criterionPublicationTexts(sources[0], revision).find(item =>
    item.publicationCallId === citation.publicationCallId && item.field === citation.field
    && (item.field !== 'caveat' || item.caveatIndex === citation.caveatIndex)) : undefined;
  return text?.text === citation.text ? null : '选定的成功发表原文或出处无法核对；请返回原调查重新选择。';
}

/** An available native replay is authoritative over the saved public-text
 * snapshot. The saved citation remains readable across offline restores. */
export function publicCriterionReplayIssue(revision: ResearchRevision | undefined, view?: CanvasExecutionView) {
  const citation = revision?.verification?.criterion, turn = view?.observation?.turn;
  if (!revision || !citation || !turn || !view?.observation || view.readError || view.orphaned) return null;
  if (citation.kind === 'canvas-prediction') {
    if (!view.log) return null;
    const source = readCanvasPredictions(view.log, view.execution, view.observation).find(item => item.callId === citation.callId);
    return source && view.execution.projectId === revision.projectId && source.nodeId === revision.nodeId
      && source.requestId === revision.requestId && source.sessionId === revision.sessionId
      && source.attemptId === revision.attemptId && source.resultSeq === citation.resultSeq
      && source.prediction.text === citation.text && source.prediction.target_condition === citation.targetCondition
      ? null : '判据与原生预测发表记录不一致，请返回原调查重新选定。';
  }
  if (citation.kind !== 'public-statement') return null;
  const execution = view.execution;
  return execution.projectId === revision.projectId && execution.nodeId === revision.nodeId && execution.attemptId === revision.attemptId
    && execution.task?.taskId === revision.taskId && turn.userMessageId === execution.userMessageId
    && view.observation?.sessionId === revision.sessionId && turn.requestId === revision.requestId
    && (citation.turn === undefined || citation.turn === execution.turn && (turn.turn === null || citation.turn === turn.turn))
    && turn.startSeq === citation.turnSeq && turn.endSeq === citation.endSeq && turn.response === citation.text
    ? null : '判据与原调查的公开回合记录不一致。请回到原调查，重新选定逐字原文。';
}

export function publicStatementLocation(requestId: string, citation: { turn?: number; turnSeq: number; endSeq: number }) {
  const turn = citation.turn === undefined ? '' : `第 ${citation.turn} 回合 · `;
  return `原调查公开陈述 · 请求 ${requestId} · ${turn}原生事件 ${citation.turnSeq}–${citation.endSeq}`;
}

export function verificationCriterionLabel(revision: ResearchRevision, nodes: readonly WorkbenchNode[] = [],
  options: { historicalInput?: boolean; forStoredInput?: boolean } = {}) {
  const reference = revision.verification;
  const citation = reference?.criterion;
  if (citation?.kind === 'public-statement') {
    // Old frozen prompts used the event range as their “回合” label. Their
    // compiled bytes are also used to bind a received answer to its request.
    const source = options.forStoredInput && citation.turn === undefined
      ? `原调查公开陈述 · 请求 ${revision.requestId} · 回合 ${citation.turnSeq}–${citation.endSeq}`
      : publicStatementLocation(revision.requestId, citation);
    if (citation.selectedByResearcher === true) return `研究者逐字选引 · ${source} · UTF-16 [${citation.start}, ${citation.end})`;
    return options.historicalInput ? source : `历史公开陈述引用 · 未记录研究者判据确认 · ${source}`;
  }
  if (citation?.kind === 'canvas-prediction') {
    const item = savedCanvasPredictions(nodes.find(node => node.id === revision.nodeId)).find(value => value.callId === citation.callId);
    return `研究者逐字选引 · ${item && !options.forStoredInput ? canvasPredictionLocation(item) : `公开预测 ${citation.callId} · 事件 ${citation.resultSeq}`} · UTF-16 [${citation.start}, ${citation.end})`;
  }
  if (citation?.kind === 'publication') return `研究者逐字选引 · 成功发表 ${citation.publicationCallId} · ${citation.field === 'narration' ? '正文' : `附注 ${(citation.caveatIndex ?? 0) + 1}`} · UTF-16 [${citation.start}, ${citation.end})`;
  // Recognize the old generator only by exact successful-publication text,
  // never by keywords purporting to identify a prediction or its direction.
  const old = nodes.flatMap(node => {
    const texts = criterionPublicationTexts(node, revision).filter(item => item.field === 'caveat');
    return texts.length ? [`[${texts[0].publicationCallId}]\n${texts.map(item => item.text).join('\n')}`] : [];
  }).join('\n\n');
  return old && old === reference?.statement ? '历史引用原文 · 自动拼接的发表附注，未确认含预测与判据'
    : '历史引用原文 · 判据出处未记录，未重新认定为公开预测';
}
