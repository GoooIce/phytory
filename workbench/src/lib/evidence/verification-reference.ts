import { nodeLabel, type WorkbenchNode } from '../model.ts';
import { savedResearchGoal } from '../hypothesis-goal-scope.ts';
import { researchRevisionIssue, researchRevisionShape, verificationContext, verificationSummary } from '../research-revision.ts';
import { identityForTurn } from '../session-turns.ts';
import type { EvidenceRecord } from './types.ts';
import { evidenceAnatomy } from './anatomy.ts';
import { canonicalJson } from './audit.ts';
import { CONDITION_LABEL, type ResearchCondition } from '../research.ts';

function uniqueNode(nodes: WorkbenchNode[], id: string) {
  const matches = nodes.filter(node => node.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Reading identity comes from the accepted record, never a question, a
 * relation status or an adjacent node's narration. Historical inputs remain
 * historical even when their wording resembles a structured verification. */
export function acceptedAnswerReading(node: WorkbenchNode) {
  const record = node.data.record;
  if (!record?.provenance || node.data.evidence?.fixture || node.data.questionDraft || node.data.researchConsultation || node.data.consultationRecordInvalid) return null;
  const anatomy = evidenceAnatomy(record);
  const narration = anatomy.acceptedReading?.narration;
  if (!narration) return null;
  return { recordId: record.id, narration, condition: anatomy.header.conditionText, pair: anatomy.header.pairText,
    datasetVersion: anatomy.header.datasetVersion,
    owner: JSON.stringify([node.id, record.id, record.provenance.sessionId ?? null,
      record.provenance.research?.publicationCallId ?? null, node.data.canvasAnswer ?? node.data.importIdentity ?? null]) };
}

/** This is the answer's own request, distinct from a verification revision's
 * earlier investigation. Missing or conflicting admission is not repaired by
 * looking for a similar question or following arbitrary graph edges. */
export function answerRequestReference(nodes: WorkbenchNode[], projectId: string | null, answerNodeId: string) {
  const answer = uniqueNode(nodes, answerNodeId);
  return answer && acceptedAnswerReading(answer) ? savedAnswerRequest(nodes, projectId, answer) : null;
}

/** An accepted publication may have no narration. Its canvas origin is still
 * addressable through the saved native receipt. */
export function savedAnswerRequest(nodes: WorkbenchNode[], projectId: string | null, answer: WorkbenchNode) {
  const record = answer.data.record;
  if (!projectId || answer.data.questionDraft || answer.data.researchConsultation || answer.data.consultationRecordInvalid
    || !record?.provenance || record.fixture || record.provenance.fixture
    || answer.data.evidence?.fixture || !['validated', 'repaired'].includes(record.validation?.state ?? '')) return null;
  const identity = answer.data.canvasAnswer ?? answer.data.importIdentity;
  const artifactValue = answer.data.researchArtifact;
  const artifact = artifactValue && typeof artifactValue === 'object' && !Array.isArray(artifactValue)
    ? artifactValue as Record<string, unknown> : null;
  if (artifactValue !== undefined && !artifact) return null;
  if (identity) {
    if (identityForTurn(identity, identity.sessionId)?.sourceId !== identity.sourceId
      || identity.sessionId !== record.provenance.sessionId || !record.provenance.itemIds?.includes(identity.userMessageId)
      || nodes.filter(node => node.data.canvasAnswer?.sourceId === identity.sourceId
        || node.data.importIdentity?.sourceId === identity.sourceId).length !== 1) return null;
    const imported = answer.data.importIdentity;
    if (imported && (imported.sourceId !== identity.sourceId || imported.requestId !== identity.requestId
      || imported.sessionId !== identity.sessionId || imported.userMessageId !== identity.userMessageId)) return null;
  }
  const research = record.provenance.research;
  if (artifact && (!research || artifact.projectId !== projectId || artifact.sourceId !== answer.id
    || artifact.sourceId !== `research-artifact:${encodeURIComponent(record.provenance.sessionId ?? '')}:${encodeURIComponent(research.publicationCallId)}`
    || artifact.sessionId !== record.provenance.sessionId || artifact.requestId !== research.requestId
    || artifact.taskId !== research.taskId || artifact.userMessageId !== research.userMessageId
    || artifact.publicationCallId !== research.publicationCallId || artifact.stepId !== research.stepId
    || artifact.turnSeq !== research.turnSeq || artifact.publicationCallSeq !== research.publicationCallSeq
    || artifact.publicationResultSeq !== research.publicationResultSeq
    || nodes.some(other => other !== answer
      && (other.data.researchArtifact as Record<string, unknown> | undefined)?.sourceId === artifact.sourceId))) return null;

  const candidates = nodes.filter(request => {
    const run = request.data.canvasExecution;
    const draft = request.data.questionDraft;
    if (!run || request.id === answer.id || run.projectId !== projectId || run.nodeId !== request.id
      || run.delivery !== 'accepted' || run.observation === 'ambiguous'
      || !run.sessionId || !run.requestId || !run.userMessageId || run.sessionId !== record.provenance.sessionId
      || !record.provenance.itemIds?.includes(run.userMessageId)
      || (draft && (draft.projectId !== projectId || draft.requestId !== request.id))) return false;
    if (identity && (run.sessionId !== identity.sessionId || run.requestId !== identity.requestId
      || run.userMessageId !== identity.userMessageId)) return false;
    if (answer.data.canvasAnswer && answer.data.canvasAnswer.requestNodeId !== request.id) return false;
    if (artifact) return !!research && artifact.requestNodeId === request.id && artifact.attemptId === run.attemptId
      && research.taskId === run.task?.taskId && research.requestId === run.requestId
      && research.userMessageId === run.userMessageId && artifact.turn === run.turn && artifact.turnSeq === run.turnSeq
      && Array.isArray(request.data.researchArtifactIds) && request.data.researchArtifactIds.includes(answer.id);
    // Also covers old, explicitly linked captures which retained the native
    // session/user-message provenance but predate canvasAnswer metadata.
    return request.data.answeredByNodeId === answer.id;
  });
  if (candidates.length !== 1 || uniqueNode(nodes, candidates[0].id) !== candidates[0]) return null;
  const request = candidates[0], run = request.data.canvasExecution!;
  return { answerNodeId: answer.id, requestNodeId: request.id, recordId: record.id,
    question: !artifact && answer.data.question.trim() ? answer.data.question
      : request.data.questionDraft?.contextText || request.data.question,
    owner: JSON.stringify([projectId, answer.id, record.id, request.id, run.attemptId, run.sessionId, run.requestId, run.userMessageId]) };
}

/** This is a citation to the branch input, separate from the accepted answer.
 * A saved manual question has no such citation. */
export function verificationReference(nodes: WorkbenchNode[], projectId: string | null,
  answerNodeId: string, record: EvidenceRecord) {
  const answer = uniqueNode(nodes, answerNodeId);
  const identity = answer?.data.canvasAnswer;
  if (!projectId || !identity || identityForTurn(identity, identity.sessionId)?.sourceId !== identity.sourceId
    || answer.data.record?.id !== record.id || answer.data.record.raw !== record.raw
    || identity.sessionId !== record.provenance?.sessionId || !record.provenance.itemIds?.includes(identity.userMessageId)
    || record.kind !== 'evidence_bundle' || record.fixture || record.provenance.fixture
    || !['validated', 'repaired'].includes(record.validation?.state ?? '')) return null;

  const request = uniqueNode(nodes, identity.requestNodeId);
  const draft = request?.data.questionDraft;
  const run = request?.data.canvasExecution;
  if (!draft || draft.intent !== 'branch' || draft.requestId !== request.id || draft.projectId !== projectId
    || request.data.answeredByNodeId !== answerNodeId || run?.projectId !== projectId || run.nodeId !== request.id
    || run.requestId !== identity.requestId || run.sessionId !== identity.sessionId || run.userMessageId !== identity.userMessageId) return null;

  const revision = draft.researchRevision;
  if (!researchRevisionShape(revision) || !revision.verification || revision.projectId !== projectId
    || researchRevisionIssue(revision, uniqueNode(nodes, revision.nodeId)?.data.canvasExecution)) return null;
  const { composition } = draft;
  const pair = record.payload.pair;
  if (!pair?.src?.id || !pair.dst?.id || composition.src?.id !== pair.src.id || composition.src?.type !== pair.src.type
    || composition.dst?.id !== pair.dst.id || composition.dst?.type !== pair.dst.type
    || composition.condition !== record.condition || composition.datasetVersion !== record.datasetVersion) return null;

  const source = uniqueNode(nodes, revision.verification.sourceNodeId);
  if (!source?.data.record?.provenance?.research || source.data.record.fixture
    || draft.source?.nodeId !== source.id || draft.source.recordId !== source.data.record.id) return null;
  const quote = verificationContext(revision, composition, nodes, draft.sourceNodeIds);
  if (!quote.text || !draft.contextText.endsWith('\n\n' + quote.text)) return null;
  return revision;
}

/** Request/answer labels share one projection, including accessible names.
 * An answer gets a branch label only after its actual request is resolved. */
export function verificationNodeSummary(node: WorkbenchNode, nodes: WorkbenchNode[], projectId: string | null) {
  const draft = node.data.questionDraft;
  if (draft && draft.projectId === projectId) return verificationSummary(draft.researchRevision, draft.composition, nodes);
  if (!node.data.record) return null;
  const revision = verificationReference(nodes, projectId, node.id, node.data.record);
  const request = node.data.canvasAnswer ? uniqueNode(nodes, node.data.canvasAnswer.requestNodeId) : undefined;
  return revision && request?.data.questionDraft ? verificationSummary(revision, request.data.questionDraft.composition, nodes) : null;
}

/** A publication is identified by its accepted native receipt, never by age,
 * prose, a pending gap, or proximity to an investigation node. Missing links
 * leave the original readable without promoting it to a current publication. */
function investigationPublicationReference(node: WorkbenchNode, nodes: WorkbenchNode[],
  reference: ReturnType<typeof savedAnswerRequest>) {
  if (!reference) return null;
  const record = node.data.record;
  const research = record?.provenance.research;
  const value = node.data.researchArtifact;
  if (!record || !research || !value || typeof value !== 'object' || Array.isArray(value)
    || !['evidence_bundle', 'entity_relations'].includes(record.kind)) return null;
  const artifact = value as Record<string, unknown>;
  const request = uniqueNode(nodes, reference.requestNodeId);
  const run = request?.data.canvasExecution;
  if (!run?.task || run.task.protocol !== 'investigation.v1' || research.protocol !== 'investigation.v1'
    || artifact.protocol !== 'investigation.v1' || run.task.taskId !== research.taskId
    || ![research.taskId, research.requestId, research.userMessageId, research.stepId, research.publicationCallId, research.scopeDigest]
      .every(value => typeof value === 'string' && value.trim().length > 0)
    || !Number.isSafeInteger(run.turn) || Number(run.turn) < 0 || record.provenance.turn !== run.turn
    || run.task.datasetVersion !== record.datasetVersion
    || record.id !== `research-evidence:${encodeURIComponent(run.sessionId ?? '')}:${encodeURIComponent(research.publicationCallId)}`
    || typeof artifact.startCallId !== 'string' || !artifact.startCallId || research.stepId !== `step:${artifact.startCallId}`
    || !Array.isArray(research.inputCallIds) || !research.inputCallIds.length
    || research.inputCallIds.some(id => typeof id !== 'string' || !id || !record.provenance.itemIds?.includes(id))
    || new Set(research.inputCallIds).size !== research.inputCallIds.length
    || canonicalJson(artifact.inputCallIds) !== canonicalJson(research.inputCallIds)
    || !record.provenance.itemIds?.includes(research.publicationCallId)
    || ![research.turnSeq, research.publicationCallSeq, research.publicationResultSeq].every(n => Number.isSafeInteger(n) && n >= 0)
    || research.turnSeq >= research.publicationCallSeq || research.publicationCallSeq >= research.publicationResultSeq) return null;
  const attempts = Array.isArray(record.validation?.attempts) ? record.validation.attempts.filter(attempt => attempt.ok === true
    && (record.raw == null || attempt.raw === record.raw)) : [];
  if (attempts.length !== 1 || !attempts[0].raw) return null;
  try {
    const result = JSON.parse(attempts[0].raw);
    const published = result?.artifact;
    const answer = published?.answer;
    if (result?.ok !== true || published?.validation?.ok !== true || published.protocol !== 'investigation.v1'
      || published.task_id !== research.taskId || published.session_id !== run.sessionId
      || published.request_id !== run.requestId || published.user_message_id !== run.userMessageId
      || published.turn !== run.turn || published.turn_seq !== run.turnSeq
      || published.step_id !== research.stepId || published.publication_call_id !== research.publicationCallId
      || published.scope_digest !== research.scopeDigest
      || canonicalJson(published.input_call_ids) !== canonicalJson(research.inputCallIds)
      || answer?.answer_type !== record.kind || answer.dataset_version !== record.datasetVersion) return null;
    const keys = record.kind === 'evidence_bundle' ? ['pair', 'direct', 'confounder', 'family'] : ['entity', 'relations'];
    if (keys.some(key => canonicalJson(answer[key]) !== canonicalJson(record.payload[key]))
      || (record.kind === 'evidence_bundle' && answer.condition !== record.condition)) return null;
    return reference;
  } catch { return null; }
}

/** The collection owns coverage, not the estimate of its default/selected row.
 * Match the existing generated-summary ownership rule; a distinct authored
 * title is retained rather than reinterpreted from its wording. */
function relationCollectionIdentity(node: WorkbenchNode) {
  const record = node.data.record;
  if (node.data.questionDraft || record?.kind !== 'entity_relations') return null;
  const published = Array.isArray(record.payload.relations) ? record.payload.relations.length : null;
  if (node.data.summary?.trim() && node.data.summary !== record.summary) {
    return { label: nodeLabel(node.data), published, custom: true };
  }
  const entity = record.payload.entity;
  const source = typeof entity?.type === 'string' && entity.type && typeof entity.id === 'string' && entity.id
    ? `${entity.type}:${entity.id}` : '起点未记录';
  const condition = record.condition && Object.hasOwn(CONDITION_LABEL, record.condition)
    ? `${CONDITION_LABEL[record.condition as ResearchCondition]}（${record.condition}）` : '条件未记录';
  return { label: `候选关系集合 · ${source} · ${condition} · ${published === null ? '本卡选登数量未记录' : `本卡选登 ${published} 条关系`}`,
    published, custom: false };
}

/** One selected object's display identity, shared by the header, timeline and
 * request panel. Display text grants no authority and makes no scientific
 * inference; accepted prose and verification provenance retain their readers. */
export function researchNodeIdentity(node: WorkbenchNode, nodes: WorkbenchNode[], projectId: string | null) {
  const { goal, issue: draftIssue } = savedResearchGoal(node.data.questionDraft);
  const collection = relationCollectionIdentity(node);
  const verification = verificationNodeSummary(node, nodes, projectId);
  const reading = acceptedAnswerReading(node);
  const publicationHint = !node.data.questionDraft && ['evidence_bundle', 'entity_relations'].includes(node.data.record?.kind ?? '')
    && (node.data.researchArtifact !== undefined || node.data.record?.provenance.research !== undefined);
  const reference = (reading || publicationHint) && uniqueNode(nodes, node.id) === node ? savedAnswerRequest(nodes, projectId, node) : null;
  const request = reference ? uniqueNode(nodes, reference.requestNodeId) : undefined;
  const publication = investigationPublicationReference(node, nodes, reference);
  const verifiedAnswer = reading && reference ? verification : null;
  const fixture = node.data.record?.fixture || node.data.record?.provenance?.fixture || node.data.evidence?.fixture;
  const failed = !reading && (node.data.record?.validation?.state ?? node.data.validationRecord?.state ?? node.data.validation) === 'failed';
  const identityLabel = fixture ? '离线样例' : failed ? '校验未通过'
    : publication ? '调查产物'
    : reading ? (verifiedAnswer ? '核验回答' : verification || request?.data.questionDraft?.researchRevision?.verification ? '核验回答 · 来源待核对'
      : publicationHint || !reference ? '已接收回答 · 来源待核对' : '历史回答')
    : publicationHint ? '调查来源待核对'
    : verification ? (node.data.canvasExecution || node.data.researchDelivery ? '核验请求' : '核验草稿') : undefined;
  const originLabel = publication ? '此调查产物' : verifiedAnswer ? '此核验回答' : '此回答';
  const requestLabel = publication ? '返回本次调查请求' : verifiedAnswer ? '返回本次核验请求' : '返回该回答的原请求';
  const goalLabel = goal?.trim().replace(/\s+/g, ' ').slice(0, 120);
  const label = draftIssue ?? (goalLabel ? [goalLabel, verification?.label].filter(Boolean).join(' · ')
    : collection?.label ?? verification?.label ?? (reading ? `${reading.condition} · 判读原文 · ${reading.pair}` : nodeLabel(node.data)));
  const displayName = identityLabel ? `${identityLabel} · ${label}` : label;
  // Pickers retain the authored title/statistical summary, while identifying
  // a pair only from this record. No narration or neighbouring node is needed.
  const record = node.data.record;
  const header = !node.data.questionDraft && record?.kind === 'evidence_bundle' ? evidenceAnatomy(record).header : null;
  const sourceLabel = header ? [identityLabel, nodeLabel(node.data), header.conditionText, header.pairText].filter(Boolean).join(' · ') : displayName;
  return { label, identityLabel, displayName, sourceLabel,
    goal, draftIssue, verification, reading, reference, publication, originLabel, requestLabel, collection };
}
