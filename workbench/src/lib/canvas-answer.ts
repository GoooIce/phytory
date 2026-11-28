import type { CanvasExecution } from './canvas-execution-state.ts';
import type { ExecutionObservation } from './execution-observation.ts';
import { decodeGraph, type WorkbenchGraph, type WorkbenchNode, type WorkbenchEdge } from './model.ts';
import { evidenceForTurn, identityForTurn } from './session-turns.ts';
import type { CanvasHostLiveAnswer } from './host-bridge.ts';
import { placeNewNodes } from './layout.ts';

type PlaceAnswer = (nodes: WorkbenchNode[], edges: WorkbenchEdge[], ids: string[]) => WorkbenchNode[];

/** Project one exactly attributed host turn, retaining the draft as its anchor.
 * Null means no attachable output or missing/conflicting local/host identity.
 * Existing accepted records and answer identities are never rewritten. */
export function attachCanvasAnswer(graph: WorkbenchGraph, execution: CanvasExecution,
  observation: ExecutionObservation, liveAnswers: readonly CanvasHostLiveAnswer[] = [],
  placeAnswer: PlaceAnswer = placeNewNodes): WorkbenchGraph | null {
  const anchor = graph.nodes.find(node => node.id === execution.nodeId);
  const logged = observation.turn;
  const matching = observation.status === 'running' && logged?.turn !== null && logged?.turn !== undefined
    ? liveAnswers.filter(item => item.sessionId === execution.sessionId && item.turn === logged.turn && item.text.trim()) : [];
  const latestStep = matching.reduce((step, item) => Math.max(step, item.step), -1);
  const latest = matching.filter(item => item.step === latestStep);
  // Ambiguous transient attempts fail closed. They never create an identity;
  // the exact request and user message are established by the durable log below.
  const liveText = latest.length === 1 ? latest[0].text : '';
  const turn = logged && liveText ? { ...logged, response: logged.response ? `${logged.response}\n\n${liveText}` : liveText } : logged;
  const draft = anchor?.data.questionDraft;
  const receipt = anchor?.data.canvasExecution;
  if (graph.source !== 'project' || graph.projectId !== execution.projectId
    || !anchor || !draft || draft.projectId !== graph.projectId || draft.requestId !== anchor.id
    || !receipt || receipt.attemptId !== execution.attemptId || receipt.nodeId !== anchor.id
    || receipt.projectId !== graph.projectId || receipt.sessionId !== execution.sessionId
    || receipt.requestId !== execution.requestId
    || !turn || observation.status === 'unobserved' || observation.status === 'ambiguous'
    || !execution.sessionId || observation.sessionId !== execution.sessionId
    || !execution.requestId || turn.requestId !== execution.requestId
    || !execution.userMessageId || observation.userMessageId !== execution.userMessageId
    || turn.userMessageId !== execution.userMessageId
    || (receipt.userMessageId !== undefined && receipt.userMessageId !== execution.userMessageId)
    || (execution.turn !== undefined && execution.turn !== turn.turn)
    || (execution.turnSeq !== undefined && execution.turnSeq !== turn.startSeq)) return null;
  const admission = identityForTurn(turn, execution.sessionId)!;
  const { sourceId } = admission;
  const identity = { ...admission, requestNodeId: anchor.id };
  const matches = graph.nodes.filter(node => node.data.canvasAnswer?.sourceId === sourceId
    || node.data.importIdentity?.sourceId === sourceId
    || (node.id !== sourceId && !node.data.canvasAnswer && node.data.importSessionId === execution.sessionId
      && node.data.record?.provenance.sessionId === execution.sessionId
      && node.data.record?.provenance.itemIds?.includes(observation.userMessageId!)
      && ['validated', 'repaired'].includes(node.data.record?.validation?.state ?? '')));
  if (matches.length > 1) return null;
  const existing = matches[0];
  if (existing?.data.importIdentity && existing.data.importIdentity.requestId !== execution.requestId) return null;
  if (anchor.data.answeredByNodeId !== undefined && anchor.data.answeredByNodeId !== existing?.id) return null;
  if (existing?.data.canvasAnswer && (existing.data.canvasAnswer.requestNodeId !== anchor.id
    || existing.data.canvasAnswer.requestId !== execution.requestId
    || existing.data.canvasAnswer.sessionId !== execution.sessionId
    || existing.data.canvasAnswer.userMessageId !== observation.userMessageId)) return null;
  if (!existing && graph.nodes.some(node => node.id === sourceId)) return null;
  if (existing?.data.record && anchor.data.answeredByNodeId === existing.id && existing.data.canvasAnswer) {
    if (!existing.data.canvasAnswerLive) return graph;
    const response = observation.status === 'running' ? turn.response || existing.data.response : turn.response;
    const stillLive = observation.status === 'running';
    if (response === existing.data.response && stillLive) return graph;
    return { ...graph, nodes: graph.nodes.map(node => node.id === existing.id
      ? { ...node, data: { ...node.data, response, canvasAnswerLive: stillLive } } : node) };
  }
  const projected = evidenceForTurn(turn, execution.sessionId);
  const validation = projected.validation;
  const record = validation?.state === 'validated' || validation?.state === 'repaired' ? projected.record : undefined;
  if (!record && !validation && turn.response.trim() === '' && (!existing || observation.status === 'running')) return existing ? graph : null;
  if (existing?.data.validationRecord && !record
    && (validation?.attempts.length ?? 0) < existing.data.validationRecord.attempts.length) return graph;
  const node = decodeGraph({ nodes: [{ id: sourceId,
    position: { x: anchor.position.x + (anchor.width ?? 408) + 96, y: anchor.position.y },
    data: { question: anchor.data.question, response: turn.response,
      evidence: record, validation, summary: record?.summary ?? '',
      importSource: true, importIdentity: admission, importSessionId: execution.sessionId, importTurnIndex: turn.index,
      importTurn: turn.turn, createdAt: turn.at ?? execution.startedAt, isBranch: true },
  }] })!.nodes[0];
  node.data.canvasAnswer = identity;
  node.data.canvasAnswerLive = observation.status === 'running';
  let attached = node;
  if (existing) {
    attached = { ...existing, data: { ...existing.data, canvasAnswer: existing.data.canvasAnswer ?? identity,
      canvasAnswerLive: observation.status === 'running',
      ...(existing.data.record ? {} : {
        response: observation.status === 'running' ? turn.response || existing.data.response : turn.response, summary: node.data.summary,
        record: node.data.record, evidence: node.data.evidence, validationRecord: node.data.validationRecord,
        validation: node.data.validation, evidenceSummary: node.data.evidenceSummary }) } };
  }
  const edges = anchor.data.answeredByNodeId === attached.id ? graph.edges
    : [...graph.edges, { id: `${sourceId}:anchor`, source: anchor.id, target: attached.id, data: {} }];
  // Seat only a newly projected answer. Existing and streamed cards retain
  // their user-visible positions, and active-canvas measurements are optional.
  const placed = existing ? graph.nodes : placeAnswer([...graph.nodes, attached], edges, [attached.id]);
  const nodes = placed.map(item => item.id === anchor.id
    ? { ...item, data: { ...item.data, answeredByNodeId: attached.id } }
    : item.id === existing?.id ? attached : item);
  return { ...graph, nodes, edges };
}
