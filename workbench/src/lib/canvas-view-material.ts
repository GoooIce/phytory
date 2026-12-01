import type { CanvasViewComponent } from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import { canvasPredictionLocation, savedCanvasPredictions } from './canvas-view-prediction.ts';
import type { CanvasViewReceipt, SavedCanvasView } from './canvas-composed-view.ts';
import { canvasViewRequest, uniqueCanvasViewNode } from './canvas-composed-view.ts';
import { canonicalJson } from './evidence/audit.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';
import { normalizeEvidenceRecord } from './evidence/record.ts';
import { declaredForest } from './figures/forest.ts';
import type { EvidenceRecord } from './evidence/types.ts';
import { savedAnswerRequest, verificationReference } from './evidence/verification-reference.ts';
import { nodeLabel, type WorkbenchNode } from './model.ts';
import { verificationCriterionIssue, verificationCriterionLabel } from './verification-criterion.ts';
import { researchRevisionIssue } from './research-revision.ts';
import { executionLabel } from './canvas-execution-state.ts';
import type { ResearchEntity } from './research.ts';

export interface CanvasViewMaterial {
  nodeId?: string;
  requestNodeId?: string;
  record?: EvidenceRecord;
  quote?: { text: string; attribution: string; predictionCallId?: string; publicationCallId?: string };
  history?: { text: string; attribution: string; predictionCallId: string }[];
  attempts?: { nodeId: string; attemptId: string; requestId: string; label: string }[];
  title?: string;
  markdown?: string;
  payload?: unknown;
  status?: string;
  issue?: string;
}

export interface CanvasViewPairSelection {
  componentId: string;
  recordId: string;
  raw: EvidenceRecord['raw'];
  index?: number;
}

/** An explicit collection row can prepare a verification only through one
 * existing accepted bundle of that ordered pair, condition and version. */
export function resolveCanvasViewPair(nodes: WorkbenchNode[], view: SavedCanvasView, receipt: CanvasViewReceipt,
  selected: CanvasViewPairSelection, requestNodeId: string):
  { nodeId: string; recordId: string; pair: { src: ResearchEntity; dst: ResearchEntity }; issue?: never } | { issue: string; nodeId?: never; pair?: never } {
  const component = receipt.declaration.components.find(item => item.id === selected.componentId);
  const material = component && resolveCanvasViewMaterial(nodes, view, receipt, component);
  const record = material?.record;
  if (requestNodeId !== receipt.nodeId && !receipt.declaration.components.some(item =>
    resolveCanvasViewMaterial(nodes, view, receipt, item).requestNodeId === requestNodeId)) {
    return { issue: '核验目标未列在当前视图可核对的原请求中。' };
  }
  if (material?.issue || !record || record.id !== selected.recordId || record.raw !== selected.raw || record.kind !== 'entity_relations'
    || selected.index === undefined || !Number.isSafeInteger(selected.index) || selected.index < 0) {
    return { issue: '请明确选择当前集合中的配对，并重新核对来源记录。' };
  }
  const row = record.payload.relations?.[selected.index]?.edge;
  if (!row?.src?.type || !row.src.id || !row.dst?.type || !row.dst.id) return { issue: '所选行缺少可核对的结构化配对。' };
  const condition = row.evidence?.condition ?? record.condition;
  const same = (a: ResearchEntity | undefined, b: ResearchEntity) => a?.type === b.type && a?.id === b.id;
  const bundles = nodes.flatMap(node => {
    const raw = node.data.record;
    if (uniqueCanvasViewNode(nodes, node.id) !== node || raw?.kind !== 'evidence_bundle'
      || savedAnswerRequest(nodes, view.projectId, node)?.requestNodeId !== requestNodeId) return [];
    const candidate = recordMaterial(nodes, view.projectId, node);
    const bundle = candidate.record, pair = bundle?.payload.pair;
    return !candidate.issue && bundle && pair && bundle.datasetVersion === record.datasetVersion && bundle.condition === condition
      && same(pair.src, row.src) && same(pair.dst, row.dst) ? [{ nodeId: node.id, recordId: bundle.id,
        pair: { src: pair.src as ResearchEntity, dst: pair.dst as ResearchEntity } }] : [];
  });
  return bundles.length === 1 ? bundles[0] : { issue: bundles.length
    ? '所选配对对应多个已接收 bundle，请从原请求明确选择。' : '所选配对尚无同一请求中可核对的已接收 bundle；不会代选其他配对。' };
}

function recordMaterial(nodes: WorkbenchNode[], projectId: string, node: WorkbenchNode): CanvasViewMaterial {
  const origin = savedAnswerRequest(nodes, projectId, node), record = node.data.record;
  if (!origin || !record) return { issue: '无法核对原节点的已接收记录和执行尝试。' };
  const run = uniqueCanvasViewNode(nodes, origin.requestNodeId)?.data.canvasExecution;
  if (!run) return { issue: '无法定位原执行尝试。' };
  const publication = record.provenance.research?.publicationCallId;
  const attribution = `请求 ${run.requestId} · 尝试 ${run.attemptId} · 第 ${run.turn} 回合`
    + (publication ? ` · 发表 ${publication}` : ' · 已接收回答');
  const verified = normalizeEvidenceRecord({ ...record, stats: undefined });
  const reading = evidenceAnatomy(verified).acceptedReading;
  if (['evidence_bundle', 'entity_relations'].includes(record.kind) && !reading) {
    return { nodeId: node.id, requestNodeId: origin.requestNodeId, issue: '原记录与已接收的科学内容无法核对。' };
  }
  const text = reading?.narration;
  return { nodeId: node.id, requestNodeId: origin.requestNodeId, record: verified,
    ...(text ? { quote: { text, attribution, publicationCallId: publication } } : {}) };
}

function criterionMaterial(nodes: WorkbenchNode[], request: WorkbenchNode): CanvasViewMaterial | null {
  const revision = request.data.questionDraft?.researchRevision;
  if (!revision?.verification) return null;
  const issue = verificationCriterionIssue(revision, nodes);
  if (issue) return { issue };
  const source = revision.verification.criterion;
  return { requestNodeId: revision.nodeId, nodeId: source?.kind === 'publication' ? source.nodeId : revision.nodeId,
    quote: { text: revision.verification.statement, attribution: verificationCriterionLabel(revision, nodes) } };
}

function verificationAttemptMaterial(nodes: WorkbenchNode[], projectId: string, request: WorkbenchNode): CanvasViewMaterial {
  const run = request.data.canvasExecution;
  const id = request.data.answeredByNodeId;
  if (!id) return { nodeId: request.id, requestNodeId: request.id,
    status: run?.observation === 'ended' ? executionLabel(run) : '待核验' };
  const answer = uniqueCanvasViewNode(nodes, id), record = answer?.data.record;
  if (answer && !record && answer.data.validationRecord?.state === 'failed') {
    return { nodeId: answer.id, requestNodeId: request.id, status: '本次提交尚无已接收回答' };
  }
  if (!answer || !record) return { issue: '无法核对本次核验对应的回答记录。' };
  const origin = savedAnswerRequest(nodes, projectId, answer);
  if (origin?.requestNodeId !== request.id) return { issue: '核验回答的请求或尝试身份无法核对。' };
  const draft = request.data.questionDraft!;
  if (draft.composition.datasetVersion && record.datasetVersion !== draft.composition.datasetVersion) {
    return { issue: '核验回答的数据版本不符。' };
  }
  if (draft.composition.mode === 'pair' && draft.composition.src && draft.composition.dst && record.kind === 'evidence_bundle') {
    if (record.condition !== draft.composition.condition) return { issue: '核验回答的条件不符。' };
    const pair = record.payload.pair;
    if (pair?.src?.id !== draft.composition.src.id || pair?.src?.type !== draft.composition.src.type
      || pair?.dst?.id !== draft.composition.dst.id || pair?.dst?.type !== draft.composition.dst.type) {
      return { issue: '核验回答的配对不符。' };
    }
  }
  if (draft.researchRevision?.verification && !verificationReference(nodes, projectId, id, record)) {
    return { issue: '核验回答的判据来源或尝试身份无法核对。' };
  }
  return recordMaterial(nodes, projectId, answer);
}

function verificationKey(node: WorkbenchNode) {
  const draft = node.data.questionDraft;
  const revision = draft?.researchRevision;
  if (!draft || !revision?.verification) return null;
  const { at: _timestamp, ...origin } = revision;
  // Entity labels are display aliases. The ordered IDs and types, source
  // snapshot, condition and version are the actual authorization scope.
  const { src, dst, ...composition } = draft.composition;
  return canonicalJson([origin, draft.intent, draft.source,
    { ...composition, src: src && { type: src.type, id: src.id }, dst: dst && { type: dst.type, id: dst.id } },
    draft.question, draft.contextText, draft.sourceNodeIds, draft.sourceSnapshots, draft.researchGoal]);
}

/** Subsequent attempts belong to a view only through the same explicit scope
 * and the same cited prediction or original verification input. */
function verificationMaterial(nodes: WorkbenchNode[], view: SavedCanvasView, receipt: CanvasViewReceipt, request: WorkbenchNode): CanvasViewMaterial {
  if (receipt.callId !== view.declarations.at(-1)?.callId) {
    return { nodeId: request.id, requestNodeId: request.id, status: '这次历史声明未指定已接收的核验记录。' };
  }
  const key = verificationKey(request);
  const quotedCalls = new Set(receipt.declaration.components.flatMap(item => item.source?.type === 'prediction' ? [item.source.call_id] : []));
  const compatible = nodes.filter(node => {
    const draft = node.data.questionDraft, run = node.data.canvasExecution;
    if (!draft || !run || !run.requestId || node.data.archived || run.nodeId !== node.id || run.projectId !== view.projectId
      || draft.projectId !== view.projectId || draft.requestId !== node.id || uniqueCanvasViewNode(nodes, node.id) !== node) return false;
    const revision = draft.researchRevision;
    if (!revision?.verification || verificationCriterionIssue(revision, nodes)) return false;
    if (key !== null) return verificationKey(node) === key;
    const citation = revision.verification.criterion;
    return revision.nodeId === request.id && !researchRevisionIssue(revision, request.data.canvasExecution)
      && citation?.kind === 'canvas-prediction' && quotedCalls.has(citation.callId);
  });
  if (!compatible.length) return verificationAttemptMaterial(nodes, view.projectId, request);
  if (new Set(compatible.map(verificationKey)).size !== 1) {
    return { issue: '该预测已有多个不同的核验范围，请从各自原请求查看读数。' };
  }
  compatible.sort((a, b) => a.data.canvasExecution!.startedAt.localeCompare(b.data.canvasExecution!.startedAt));
  const current = compatible.at(-1)!;
  const attempts = compatible.map(node => {
    const run = node.data.canvasExecution!;
    return { nodeId: node.id, requestId: run.requestId!, attemptId: run.attemptId, label: executionLabel(run) };
  });
  return { ...verificationAttemptMaterial(nodes, view.projectId, current), attempts };
}

/** Resolve each independently. The current request's recorded sources and
 * linked native products are the only addresses accepted from a declaration. */
export function resolveCanvasViewMaterial(nodes: WorkbenchNode[], view: SavedCanvasView, receipt: CanvasViewReceipt,
  component: CanvasViewComponent): CanvasViewMaterial {
  const ref = component.source;
  const inlineFields = {
    ...(typeof component.title === 'string' && component.title ? { title: component.title } : {}),
    ...(typeof component.markdown === 'string' ? { markdown: component.markdown } : {}),
    ...(component.payload !== undefined ? { payload: component.payload } : {}),
  };
  if (ref?.type === 'inline' || view.mode === 'static') {
    if (ref?.type === 'node') {
      const targetNode = uniqueCanvasViewNode(nodes, ref.node_id);
      if (targetNode) {
        return {
          nodeId: targetNode.id,
          ...inlineFields,
          status: component.title ?? (nodeLabel(targetNode.data) || targetNode.id),
        };
      }
    }
    return {
      ...inlineFields,
      status: component.title ?? (component.markdown ? undefined : '内联组合视图区块'),
    };
  }
  const request = canvasViewRequest(nodes, view.projectId, receipt);
  const draft = request?.data.questionDraft;
  if (!request || !draft) return { issue: '无法核对声明对应的项目、请求和执行尝试。' };
  if (!ref || ref.type === 'request') {
    if (component.kind === 'criterion' || component.kind === 'quote') {
      const criterion = criterionMaterial(nodes, request);
      if (criterion) return criterion;
    }
    if (component.kind === 'answer' || component.kind === 'reading' || component.kind === 'figure') {
      return verificationMaterial(nodes, view, receipt, request);
    }
    return { nodeId: request.id, requestNodeId: request.id,
      status: component.kind === 'status' ? executionLabel(request.data.canvasExecution!) : nodeLabel(request.data) || '原请求' };
  }
  if (ref.type === 'verification') return verificationMaterial(nodes, view, receipt, request);
  if (ref.type === 'prediction') {
    const sourceIds = new Set([request.id, ...draft.sourceSnapshots.map(snapshot => snapshot.nodeId)]);
    const found = nodes.filter(node => sourceIds.has(node.id) && !node.data.archived)
      .flatMap(node => savedCanvasPredictions(node).filter(item => item.callId === ref.call_id
        && canvasViewRequest(nodes, view.projectId, item) === node).map(item => ({ node, item })));
    if (found.length !== 1) return { issue: '无法在本分支核对所引用的公开预测。' };
    const { node, item } = found[0];
    const quote = (value: typeof item) => ({ text: value.prediction.text, attribution: canvasPredictionLocation(value), predictionCallId: value.callId });
    const history = savedCanvasPredictions(node).filter(prior => prior.prediction.prediction_id === item.prediction.prediction_id
      && prior.callId !== item.callId && canvasViewRequest(nodes, view.projectId, prior) === node).map(quote);
    return { nodeId: node.id, requestNodeId: node.id, quote: quote(item), history };
  }
  if (ref.type === 'publication') {
    const sources = nodes.filter(node => !node.data.archived && node.data.record?.provenance.sessionId === receipt.sessionId
      && node.data.record.provenance.research?.publicationCallId === ref.call_id);
    const source = sources.length === 1 ? sources[0] : undefined;
    return source && savedAnswerRequest(nodes, view.projectId, source)?.requestNodeId === request.id
      ? recordMaterial(nodes, view.projectId, source) : { issue: '无法核对本次请求中的这次发表。' };
  }
  if (ref.type !== 'node') return { issue: '无法核对展示来源。' };
  const node = uniqueCanvasViewNode(nodes, ref.node_id);
  if (!node) return { issue: '原节点无法定位。' };
  const snapshot = draft.sourceSnapshots.find(item => item.nodeId === node.id);
  const nativeProduct = node.data.record && savedAnswerRequest(nodes, view.projectId, node)?.requestNodeId === request.id;
  if (!snapshot && !nativeProduct && node !== request) return { issue: '该节点未列在本次分支的来源中。' };
  if (snapshot && node.data.record) {
    const { identity } = snapshot;
    if (identity.recordId !== node.data.record.id) return { issue: '来源记录版本不符。' };
    if (identity.condition !== (node.data.record.condition ?? undefined)) return { issue: '来源条件不符。' };
    if (identity.datasetVersion !== node.data.record.datasetVersion) return { issue: '来源数据版本不符。' };
  }
  if (node.data.record) return recordMaterial(nodes, view.projectId, node);
  if (node === request || snapshot && !snapshot.identity.recordId) {
    return criterionMaterial(nodes, node) ?? { nodeId: node.id, status: nodeLabel(node.data) || '原节点' };
  }
  return { issue: '无法核对来源记录。' };
}

/** Figure unavailability is local to the slot. Its independently verified
 * evidence record remains the input to the ordinary pair reading. */
export function canvasViewFigure(record: EvidenceRecord) {
  const accepted = record.validation?.attempts.find(attempt => attempt.ok && attempt.raw === record.raw);
  const result = objectFromJson(accepted?.raw);
  const envelope = record.provenance.research ? result?.artifact?.answer : result?.answer;
  if (!record.figureSpec || !envelope?.figure_spec) return { issue: '原记录没有可用的图形声明。' };
  if (canonicalJson(record.figureSpec) !== canonicalJson(envelope.figure_spec)) return { issue: '图形声明与原回执不符。' };
  return declaredForest(record);
}

function objectFromJson(raw: string | undefined) {
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}
