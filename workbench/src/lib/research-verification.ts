import { savedCanvasPredictions } from './canvas-view-prediction.ts';
import { canvasViewRequest } from './canvas-composed-view.ts';
import type { CanvasExecutionView } from './canvas-execution.ts';
import { researchEvidenceLocator, resolveCurrentResearchLocator, type ResearchEvidenceLocator, type ResearchRecordContext } from './research-evidence-locator.ts';
import { isVerificationCondition, verificationPair } from './research-revision.ts';
import { criterionPublicationTexts } from './verification-criterion.ts';
import { CONDITION_LABEL, type ResearchCondition, type ResearchEntity } from './research.ts';
import { compileExecutionContext, isExecutionContextEdge } from './execution-context.ts';
import type { WorkbenchEdge } from './model.ts';
import { canonicalJson } from './evidence/audit.ts';
export { isVerificationCondition } from './research-revision.ts';

export function investigationVerification(view: CanvasExecutionView | undefined, context: ResearchRecordContext) {
  const execution = view?.execution, task = execution?.task, projection = view?.investigation, turn = view?.observation?.turn;
  if (!view || view.readError || view.orphaned || !execution || task?.protocol !== 'investigation.v1'
    || !execution.sessionId || !execution.requestId || execution.endSeq === undefined
    || !turn || view.observation?.sessionId !== execution.sessionId || turn.requestId !== execution.requestId
    || turn.userMessageId !== execution.userMessageId || turn.startSeq !== execution.turnSeq || turn.endSeq !== execution.endSeq
    || (projection?.state !== 'partial' && projection?.state !== 'completed')
    || projection.end?.outcome !== projection.state || !projection.end.remainingGaps.length) return null;
  const origin = { projectId: execution.projectId, nodeId: execution.nodeId, attemptId: execution.attemptId,
    taskId: task.taskId, sessionId: execution.sessionId, requestId: execution.requestId };
  const pairs = projection.artifacts.flatMap(artifact => {
    if (artifact.answer.answer_type !== 'evidence_bundle') return [];
    const locator = researchEvidenceLocator({ projectId: origin.projectId, requestNodeId: origin.nodeId, attemptId: origin.attemptId },
      artifact.identity, { kind: 'publication', datasetVersion: task.datasetVersion ?? null });
    const resolved = resolveCurrentResearchLocator(locator, view, context);
    if (!resolved.ok || resolved.kind !== 'scientific') return [];
    const pair = verificationPair(context.nodes.find(node => node.id === resolved.nodeId), origin);
    return pair ? [{ nodeId: resolved.nodeId, ...pair, source: { nodeId: resolved.nodeId,
      recordId: resolved.evidence.id, stepId: resolved.artifact.identity.stepId, locator } }] : [];
  });
  const publications = projection.artifacts.flatMap(artifact => {
    const locator = researchEvidenceLocator({ projectId: origin.projectId, requestNodeId: origin.nodeId, attemptId: origin.attemptId },
      artifact.identity, { kind: 'publication', datasetVersion: task.datasetVersion ?? null });
    const resolved = resolveCurrentResearchLocator(locator, view, context);
    const node = resolved.ok ? context.nodes.find(item => item.id === resolved.nodeId) : undefined;
    return node ? criterionPublicationTexts(node, origin) : [];
  });
  // Tool-only turns have no public assistant statement. Successful publication
  // text is available to read/select, but caveats are never promoted to one.
  const statement = turn.response.trim() ? turn.response : '';
  const publicStatement = statement && typeof execution.turn === 'number' && Number.isSafeInteger(execution.turn)
    && execution.turn > 0 && (turn.turn === null || turn.turn === execution.turn)
    && Number.isSafeInteger(turn.startSeq) && Number.isSafeInteger(turn.endSeq)
    ? { text: statement, turn: execution.turn, turnSeq: turn.startSeq!, endSeq: turn.endSeq! } : null;
  const owner = context.nodes.find(node => node.id === origin.nodeId);
  const predictions = savedCanvasPredictions(owner).filter(receipt => canvasViewRequest(context.nodes, origin.projectId, receipt) === owner);
  return pairs.length ? { origin, pairs, gaps: projection.end.remainingGaps, statement, publicStatement, publications, predictions } : null;
}

export interface VerificationPredictionTarget {
  src: ResearchEntity; dst: ResearchEntity; sourceCondition: ResearchCondition;
  condition: ResearchCondition; datasetVersion: string;
}

export interface VerificationPredictionRequest extends VerificationPredictionTarget {
  source: { nodeId: string; recordId: string; stepId: string; locator: ResearchEvidenceLocator };
  gap: string;
}

/** Revalidate the explicitly chosen semantic publication and its native step.
 * The existing context edges must bring in the investigation; never substitute
 * a request-only draft or choose another publication by its wording. */
export function resolveVerificationPredictionSource(request: VerificationPredictionRequest,
  view: CanvasExecutionView | undefined, context: ResearchRecordContext, edges: WorkbenchEdge[]) {
  const investigation = investigationVerification(view, context);
  const pair = investigation?.pairs.find(item => item.nodeId === request.source.nodeId);
  if (!view?.investigation || !investigation || !pair || canonicalJson(pair.source) !== canonicalJson(request.source)
    || !investigation.gaps.includes(request.gap) || !isVerificationCondition(request.condition)
    || pair.datasetVersion !== request.datasetVersion || pair.condition !== request.sourceCondition
    || pair.src.type !== request.src.type || pair.src.id !== request.src.id
    || pair.dst.type !== request.dst.type || pair.dst.id !== request.dst.id
    || view?.execution.task?.datasetVersion !== request.datasetVersion) {
    return { ok: false as const, issue: '已选配对发表、来源任务、条件、版本或缺口已变化；请重新选择补写来源。' };
  }
  const steps = view.investigation.steps.filter(step => step.id === request.source.stepId);
  const artifacts = view.investigation.artifacts.filter(item => item.identity.publicationCallId === request.source.locator.binding.publicationCallId);
  if (steps.length !== 1 || artifacts.length !== 1 || steps[0].status !== 'published'
    || steps[0].startCallId !== artifacts[0].identity.startCallId
    || artifacts[0].identity.stepId !== steps[0].id) {
    return { ok: false as const, issue: '所选配对的成功发表步骤无法核对；请读取原调查后重新选择。' };
  }
  const hasOriginEdge = edges.some(
    edge => isExecutionContextEdge(edge) && edge.source === investigation.origin.nodeId && edge.target === pair.nodeId,
  );
  const compilation = compileExecutionContext({ projectId: investigation.origin.projectId,
    requestId: `supplement-preview:${request.source.locator.id}`, question: verificationPredictionGoal(request, request.gap),
    datasetVersion: request.datasetVersion, intent: 'fan-in', sourceNodeIds: [investigation.origin.nodeId, pair.nodeId], nodes: [...context.nodes], edges });
  const evidence = compilation.sources.find(source => source.nodeId === pair.nodeId);
  const origin = compilation.sources.find(source => source.nodeId === investigation.origin.nodeId);
  if (!hasOriginEdge || compilation.issues.length || !evidence?.text.trim() || evidence.identity.recordId !== request.source.recordId || !origin?.text.trim()) {
    return { ok: false as const, issue: '选定发表的画布上下文未同时包含原调查与配对证据；请保留并核对原来源连线后再准备。' };
  }
  return { ok: true as const, sourceNodeId: pair.nodeId, origin: investigation.origin };
}

export function verificationPredictionGoal(target: VerificationPredictionTarget, gap?: string): string {
  const pair = `${target.src.type}:${target.src.id} → ${target.dst.type}:${target.dst.id}`;
  const from = `${CONDITION_LABEL[target.sourceCondition]}（${target.sourceCondition}）`;
  const to = `${CONDITION_LABEL[target.condition]}（${target.condition}）`;
  if (target.condition === target.sourceCondition) {
    return [`请为同条件复查写下公开判据。已有来源是 ${target.datasetVersion} 的 ${from} 配对 ${pair}。说明这是查阅原证据后约定的复查，列出将要核对的统计量、可比性和缺失处理。实际复查留给单独授权的分支。`,
      ...(gap ? [`本次选定的原调查缺口（原文）：\n${gap}\n本次仅补写同条件复查判据；原跨条件缺口仍待独立核验。`] : [])].join('\n\n');
  }
  return [
    `请仅根据 ${target.datasetVersion} 的 ${from} 来源证据，为有序配对 ${pair} 写下在 ${to} 的关联方向预测。`,
    '在读取目标条件之前，把预测和判据写在一段可逐字选引的公开陈述中。逐项说明什么结果支持、反驳或不足以判定，包括缺失记录、不可比和分析未运行的情况。若来源不足以提出预测，请公开说明仍缺什么。',
    `请在已确认的 ${from} 范围内读取并发表该有序配对的 evidence_bundle，使本次补写留下可追溯的配对来源。在结束记录中写明待核验的缺口或未能发表的原因。${to} 的读取留给单独授权的核验分支。`,
    ...(gap ? [`本次选定的原调查缺口（原文）：\n${gap}\n请围绕该缺口补写公开预测；不得把缺口本身当作预测或已经获得的结论。`] : []),
  ].join('\n\n');
}

export const VERIFICATION_GOAL = '请读取冻结版本中该有序配对在目标条件下的 evidence_bundle。按选定的逐字判据解释结果、依据与局限，在 narration 留下中文判读，并通过 submit_answer 提交本次回答。';
