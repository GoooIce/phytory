import type { CanvasExecution } from './canvas-execution-state.ts';
import type { InvestigationArtifactCandidate, ResearchInvestigationProjection } from './structured-research/index.ts';
import { decodeGraph, type WorkbenchGraph } from './model.ts';
import { diffAnswers, recordFromAnswer, validationFromAttempts } from './evidence/record.ts';
import type { EvidenceAttempt, EvidenceRecord } from './evidence/types.ts';
import { canonicalJson } from './evidence/audit.ts';

export function investigationArtifactId(artifact: InvestigationArtifactCandidate): string {
  return `research-artifact:${encodeURIComponent(artifact.identity.sessionId)}:${encodeURIComponent(artifact.identity.publicationCallId)}`;
}
/** One real publication's own attempts, with its original native raw result.
 * No synthetic submit_answer and no first/last-per-turn reduction. */
export function evidenceForInvestigation(artifact: InvestigationArtifactCandidate): EvidenceRecord | null {
  if (artifact.validation.ok !== true || !artifact.publications.length) return null;
  const attempts: EvidenceAttempt[] = [];
  for (const [index, publication] of artifact.publications.entries()) {
    let call, result;
    try { call = JSON.parse(publication.call); } catch { return null; }
    try { result = JSON.parse(publication.result); }
    catch { if (!publication.isError) return null; }
    const ok = !publication.isError && result?.ok === true && result.artifact?.publication_call_id === publication.callId
      && result.artifact?.validation?.ok === true && canonicalJson(result.artifact?.answer) === canonicalJson(artifact.answer);
    const attemptedAnswer = call?.answer;
    const firstError = Array.isArray(result?.errors) ? result.errors[0] : undefined;
    attempts.push({ index: index + 1, ok, code: ok ? null : firstError?.code ?? (publication.isError ? 'PUBLICATION_ERROR' : 'PUBLICATION_REJECTED'),
      message: ok ? null : firstError?.message ?? '本步骤的原生产物发布未通过。',
      raw: publication.result, attemptedAnswer,
      ...(!ok && attemptedAnswer ? { diff: diffAnswers(attemptedAnswer, artifact.answer) } : {}) });
  }
  if (!attempts.at(-1)?.ok || artifact.publications.at(-1)?.callId !== artifact.identity.publicationCallId) return null;
  const validation = validationFromAttempts(attempts);
  if (!validation || validation.state === 'failed') return null;
  const i = artifact.identity;
  const evidence = recordFromAnswer(artifact.answer, artifact.publications.at(-1)!.result, validation,
    { sessionId: i.sessionId, turn: i.turn, itemIds: [i.userMessageId, ...i.inputCallIds, i.publicationCallId] });
  // Finding identity may group related results, but capture identity is the full
  // session/publication pair and must never depend on a short hash or turn alone.
  evidence.id = `research-evidence:${encodeURIComponent(i.sessionId)}:${encodeURIComponent(i.publicationCallId)}`;
  evidence.provenance.research = { protocol: i.protocol, taskId: i.taskId, requestId: i.requestId,
    userMessageId: i.userMessageId, stepId: i.stepId, publicationCallId: i.publicationCallId,
    inputCallIds: [...i.inputCallIds], scopeDigest: artifact.scopeDigest, turnSeq: i.turnSeq,
    publicationCallSeq: i.publicationCallSeq, publicationResultSeq: i.publicationResultSeq,
    ...(artifact.explanation ? { explanation: structuredClone(artifact.explanation) } : {}) };
  return evidence;
}
function equal(a: unknown, b: unknown) { return canonicalJson(a) === canonicalJson(b); }

/** Atomic projection into the original request's project. Known deleted
 * children stay deleted; accepted records and unrelated envelope fields stay
 * immutable. Null means the ownership/identity chain cannot be established. */
export function attachInvestigationArtifacts(graph: WorkbenchGraph, execution: CanvasExecution,
  projection: ResearchInvestigationProjection): WorkbenchGraph | null {
  const anchor = graph.nodes.find(node => node.id === execution.nodeId);
  const receipt = anchor?.data.canvasExecution;
  if (graph.source !== 'project' || graph.projectId !== execution.projectId || !anchor?.data.questionDraft
    || anchor.data.questionDraft.projectId !== graph.projectId || anchor.data.questionDraft.requestId !== anchor.id
    || !receipt || receipt.attemptId !== execution.attemptId || receipt.projectId !== graph.projectId
    || receipt.nodeId !== anchor.id || receipt.sessionId !== execution.sessionId || receipt.requestId !== execution.requestId
    || receipt.task?.protocol !== 'investigation.v1' || execution.task?.protocol !== 'investigation.v1'
    || receipt.task.taskId !== execution.task.taskId || receipt.userMessageId !== execution.userMessageId) return null;
  const known = anchor.data.researchArtifactIds;
  if (known !== undefined && (!Array.isArray(known) || known.some(id => typeof id !== 'string') || new Set(known).size !== known.length)) return null;
  const ids: string[] = known === undefined ? [] : [...known as string[]];
  const nodes = [...graph.nodes], edges = [...graph.edges];
  let changed = false;
  for (const artifact of projection.artifacts) {
    const i = artifact.identity;
    if (i.taskId !== execution.task.taskId || i.sessionId !== execution.sessionId || i.requestId !== execution.requestId
      || i.userMessageId !== execution.userMessageId || i.turn !== execution.turn || i.turnSeq !== execution.turnSeq
      || artifact.answer.dataset_version !== execution.task.datasetVersion) return null;
    const id = investigationArtifactId(artifact);
    const identity = { ...i, projectId: graph.projectId, requestNodeId: anchor.id, attemptId: execution.attemptId, sourceId: id };
    const matches = nodes.filter(node => node.id === id || (node.data.researchArtifact as Record<string, unknown> | undefined)?.sourceId === id);
    if (matches.length > 1) return null;
    const existing = matches[0];
    if (existing && (!equal(existing.data.researchArtifact, identity) || existing.id !== id)) return null;
    if (ids.includes(id)) continue; // Includes explicit deletion of a prior child.
    if (!existing) {
      const evidence = evidenceForInvestigation(artifact);
      if (!evidence) return null;
      const step = projection.steps.find(value => value.id === i.stepId);
      const node = decodeGraph({ nodes: [{ id, position: { x: anchor.position.x + (ids.length % 2) * 430,
        y: anchor.position.y + (anchor.height ?? 240) + 100 + Math.floor(ids.length / 2) * 420 },
        data: { question: step?.purpose ?? '本次调查的独立产物', response: evidence.narration ?? evidence.summary,
          evidence, validation: evidence.validation, summary: evidence.summary,
          researchArtifact: identity, importSessionId: i.sessionId, importTurn: i.turn,
          createdAt: execution.startedAt, isBranch: true } }] })!.nodes[0];
      nodes.push(node);
    }
    ids.push(id); changed = true;
    edges.push({ id: `${id}:request`, source: anchor.id, target: id, data: {} });
  }
  if (!changed) return graph;
  return { ...graph, nodes: nodes.map(node => node.id === anchor.id
    ? { ...node, data: { ...node.data, researchArtifactIds: ids } } : node), edges };
}
