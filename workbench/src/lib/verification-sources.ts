import type { WorkbenchState } from '../store.ts';
import { savedAnswerRequest } from './evidence/verification-reference.ts';
import { isExecutionContextEdge } from './execution-context.ts';
import { savedResearchGoal } from './hypothesis-goal-scope.ts';
import { edgeKind, type WorkbenchEdge } from './model.ts';
import { CONDITION_LABEL } from './research.ts';
import { matchesVerificationPair, researchRevisionIssue, researchRevisionShape, verificationPair } from './research-revision.ts';

export type VerificationSource = 'investigation' | 'evidence';
/** Transient return address for one explicit visit on this canvas. */
export interface VerificationVisit {
  projectId: string;
  branchId: string;
  targetId: string;
  source: VerificationSource;
  key: string;
  /** Explicit, transient recovery of one interrupted native attempt. */
  recoveryKey?: string;
}

type Canvas = Pick<WorkbenchState, 'nodes' | 'projectId' | 'source' | 'switchingProject'>;

export function verificationSources(canvas: Canvas, branchId: string) {
  const { nodes, projectId } = canvas;
  if (canvas.source !== 'project' || !projectId || canvas.switchingProject) return null;
  const unique = (id: string) => {
    const matches = nodes.filter(node => node.id === id);
    return matches.length === 1 && !matches[0].data.archived ? matches[0] : undefined;
  };
  const branch = unique(branchId);
  const draft = branch?.data.questionDraft;
  const revision = draft?.researchRevision;
  if (draft?.intent !== 'branch' || draft.projectId !== projectId || draft.requestId !== branchId
    || !researchRevisionShape(revision) || revision.projectId !== projectId || !revision.verification) return null;

  const reference = revision.verification;
  const key = JSON.stringify([draft.createdAt, draft.updatedAt, revision, draft.source, draft.sourceNodeIds, draft.composition]);
  const origin = unique(revision.nodeId), originDraft = origin?.data.questionDraft, execution = origin?.data.canvasExecution;
  const originGoal = savedResearchGoal(originDraft);
  const investigation = origin && origin.id !== branchId && originDraft?.projectId === projectId && originDraft.requestId === origin.id
    && execution?.task?.protocol === 'investigation.v1' && execution.delivery === 'accepted' && execution.observation !== 'ambiguous'
    && !researchRevisionIssue(revision, execution)
    ? { id: origin.id, label: originGoal.issue ?? originGoal.goal ?? (originDraft.question || '原调查请求') } : null;

  const node = unique(reference.sourceNodeId);
  const pair = verificationPair(node, revision);
  const { composition, source } = draft;
  const record = node?.data.record;
  const published = record?.payload?.pair;
  let evidence: { id: string; label: string } | null = null;
  if (investigation && node?.data.researchArtifact && pair && record && source?.nodeId === node.id && source.recordId === record.id
    && draft.sourceNodeIds.length === 1 && draft.sourceNodeIds[0] === node.id
    && composition.mode === 'pair' && (!source.condition || source.condition === pair.condition)
    && (!source.datasetVersion || source.datasetVersion === pair.datasetVersion)
    && (!reference.scope || (reference.scope.sourceCondition === pair.condition && reference.scope.targetCondition === composition.condition))
    && matchesVerificationPair(pair, published) && matchesVerificationPair(pair, composition)
    && pair.datasetVersion === composition.datasetVersion && pair.datasetVersion === execution?.task?.datasetVersion
    && savedAnswerRequest(nodes, projectId, node)?.requestNodeId === investigation.id) {
    evidence = { id: node.id, label: `${CONDITION_LABEL[pair.condition]}（${pair.condition}） · ${pair.src.type}:${pair.src.id} → ${pair.dst.type}:${pair.dst.id}` };
  }
  return { projectId, key, investigation, evidence, sent: Boolean(branch?.data.canvasExecution || branch?.data.researchDelivery) };
}

export function matchesVerificationVisit(visit: VerificationVisit, sources: ReturnType<typeof verificationSources>) {
  return sources?.projectId === visit.projectId && sources.key === visit.key && sources[visit.source]?.id === visit.targetId;
}

/** Only the two existing wires created for this saved publication and draft
 * may carry the selection highlight. Rewiring never manufactures provenance. */
export function verificationPathEdges(canvas: Canvas, edges: WorkbenchEdge[], selectedId: string, visit?: VerificationVisit) {
  const branchId = visit?.targetId === selectedId ? visit.branchId : selectedId;
  const sources = verificationSources(canvas, branchId);
  if (!sources?.investigation || !sources.evidence || (visit && !matchesVerificationVisit(visit, sources))) return [];
  const origin = sources.investigation.id, evidence = sources.evidence.id;
  return edges.filter(edge => edgeKind(edge) === 'structural' && isExecutionContextEdge(edge) && (
    (edge.id === `${evidence}:request` && edge.source === origin && edge.target === evidence)
    || (edge.id === `${branchId}:context:${evidence}` && edge.source === evidence && edge.target === branchId)
  )).map(edge => edge.id);
}
