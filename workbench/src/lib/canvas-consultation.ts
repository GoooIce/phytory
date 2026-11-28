import { decodeConsultationReceipt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import { asRecord, decodeGraph, type WorkbenchGraph, type WorkbenchNode } from './model.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { ResearchConsultationProjection } from './research-consultation.ts';
import { consultationCaptureId, consultationContext, decodeConsultationCapture, type ConsultationCapture } from './research-consultation-record.ts';
import { sameOpportunityValue } from './research-opportunity.ts';

/** Attach once to the original saved request. A retained child id also records deliberate deletion. */
export function attachCanvasConsultation(graph: WorkbenchGraph, execution: CanvasExecution, projection: ResearchConsultationProjection): WorkbenchGraph | null {
  const anchors = graph.nodes.filter(node => node.id === execution.nodeId);
  const anchor = anchors[0], draft = anchor?.data.questionDraft, saved = anchor?.data.canvasExecution;
  const decoded = decodeConsultationReceipt(projection.receipt);
  const result = decoded.ok ? decoded.value : undefined;
  if (graph.source !== 'project' || !graph.projectId || graph.projectId !== execution.projectId || anchors.length !== 1
    || !draft || !saved || draft.projectId !== graph.projectId || draft.requestId !== anchor.id
    || draft.researchGoal?.protocol !== 'research-consultation.v1' || execution.task?.protocol !== 'research-consultation.v1'
    || saved.task?.protocol !== 'research-consultation.v1' || saved.task.taskId !== execution.task.taskId
    || saved.projectId !== graph.projectId || saved.nodeId !== anchor.id || saved.attemptId !== execution.attemptId
    || saved.sessionId !== execution.sessionId || saved.requestId !== execution.requestId || saved.userMessageId !== execution.userMessageId
    || saved.turn !== execution.turn || saved.turnSeq !== execution.turnSeq || draft.contextText !== projection.promptText
    || projection.state !== 'completed' || projection.issues.length || !result) return null;
  const binding = result.binding;
  if (binding.taskId !== execution.task.taskId || binding.sessionId !== execution.sessionId || binding.requestId !== execution.requestId
    || binding.userMessageId !== execution.userMessageId || binding.turn !== execution.turn || binding.turnSeq !== execution.turnSeq) return null;
  const id = consultationCaptureId(result);
  const capture: ConsultationCapture = { version: 1, identity: { projectId: graph.projectId, requestNodeId: anchor.id,
    attemptId: execution.attemptId, sourceId: id }, receipt: structuredClone(result) };
  if (!decodeConsultationCapture(capture)) return null;
  const ledger = anchor.data.consultationNodeId;
  if (ledger !== undefined && (typeof ledger !== 'string' || ledger !== id)) return null;
  const matches = graph.nodes.filter(node => node.id === id
    || asRecord(asRecord(node.data.researchConsultation)?.identity)?.sourceId === id);
  if (matches.length > 1 || matches.some(node => node.id !== id || node.data.kind !== 'thought'
    || !sameOpportunityValue(node.data.researchConsultation, capture) || node.data.record || node.data.evidence
    || node.data.validationRecord || node.data.validation || node.data.researchOpportunity || node.data.researchArtifact)) return null;
  const edgeId = `${id}:request`;
  const origins = graph.edges.filter(edge => edge.id === edgeId || (edge.target === id && edge.data.isConsultationOrigin === true));
  if (origins.length > 1 || origins.some(edge => edge.id !== edgeId || edge.source !== anchor.id || edge.target !== id)) return null;
  if (ledger === id) return graph; // Do not recreate a deliberately removed consultation or its edge.
  let node: WorkbenchNode | undefined = matches[0];
  if (!node) {
    node = decodeGraph({ nodes: [{ id, position: { x: anchor.position.x + (anchor.width ?? 408) + 96, y: anchor.position.y }, data: {
      kind: 'thought', question: draft.researchGoal.text, response: consultationContext(result), summary: result.result.summary,
      researchConsultation: capture, createdAt: execution.startedAt, isBranch: true,
    } }] })?.nodes[0];
    // A model integration that discards the capture cannot produce an attachable consultation.
    if (!node || !sameOpportunityValue(node.data.researchConsultation, capture) || node.data.record || node.data.evidence
      || node.data.validationRecord || node.data.validation) return null;
  }
  return {
    ...graph,
    nodes: [...graph.nodes.map(item => item.id === anchor.id ? { ...item, data: { ...item.data, consultationNodeId: id } } : item),
      ...(matches.length ? [] : [node])],
    edges: origins.length ? graph.edges : [...graph.edges, { id: edgeId, source: anchor.id, target: id, data: { isConsultationOrigin: true } }],
  };
}
