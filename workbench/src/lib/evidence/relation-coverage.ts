import type { CanvasExecutionView } from '../canvas-turn/index.ts';
import type { WorkbenchNode } from '../model.ts';
import type { InvestigationArtifactCandidate, InvestigationTool } from '../structured-research/index.ts';
import type { EvidenceRecord, RelationCoverageReading } from './types.ts';
import { canonicalJson } from './audit.ts';

type Obj = Record<string, any>;
const object = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function parse(raw: unknown): Obj | null {
  if (typeof raw !== 'string') return null;
  try { const value: unknown = JSON.parse(raw); return object(value) ? value : null; } catch { return null; }
}
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

export function unknownRelationCoverage(record: EvidenceRecord, reason = '原生读取记录尚未唯一核对。'): RelationCoverageReading {
  return { matched: null, returned: null, published: Array.isArray(record.payload?.relations) ? record.payload.relations.length : null,
    reason, source: null };
}

/** The actual returned edge must match in full, including type, direction,
 * condition, version and statistics. An edge id alone cannot bind a count. */
function scopedEdge(edge: unknown, params: Obj, version: string): edge is Obj {
  if (!object(edge) || !text(edge.edge_id) || edge.dataset_version !== version
    || !object(edge.src) || !object(edge.dst) || !object(edge.evidence)
    || edge.src.type !== params.src_type || edge.src.id !== params.src_id
    || edge.evidence.condition !== params.condition) return false;
  return ['src_type', 'src_id', 'dst_type', 'dst_id', 'edge_type'].every(key => {
    if (params[key] == null) return true;
    const actual = key === 'edge_type' ? edge.edge_type : edge[key.startsWith('src_') ? 'src' : 'dst'][key.endsWith('_type') ? 'type' : 'id'];
    return actual === params[key];
  });
}

function queryCoverage(record: EvidenceRecord, answer: Obj, tool: InvestigationTool): RelationCoverageReading | null {
  const params = parse(tool.call), result = parse(tool.result);
  const entity = record.payload.entity, relations = record.payload.relations;
  const version = record.datasetVersion;
  if (!params || !result || !text(version) || result.dataset_version !== version || !Array.isArray(result.edges)
    || result.ok === false || result.error != null || result.errors?.length
    || !object(entity) || !text(entity.type) || !text(entity.id) || !Array.isArray(relations)
    || params.src_type !== entity.type || params.src_id !== entity.id || !text(params.condition)
    || (params.direction != null && params.direction !== 'out')
    || (record.condition != null && record.condition !== params.condition)
    || (record.provenance.condition != null && record.provenance.condition !== params.condition)
    || (record.subject && (record.subject.type !== entity.type || record.subject.id !== entity.id))) return null;
  // A declaration in tool_trace supplies no count; it must identify this exact
  // native query. Different pages/filters are never summed or picked by recency.
  const traces = Array.isArray(answer.tool_trace) ? answer.tool_trace : [];
  if (!traces.some(entry => object(entry) && entry.tool === 'query_edges' && same(entry.params, params))) return null;
  const edges = result.edges;
  if (!edges.every(edge => scopedEdge(edge, params, version)) || new Set(edges.map(edge => edge.edge_id)).size !== edges.length) return null;
  if (result.returned != null && (!count(result.returned) || result.returned !== edges.length)) return null;
  if (result.total != null && (!count(result.total) || result.total < edges.length)) return null;
  for (const key of ['limit', 'offset']) {
    if (params[key] != null && !count(params[key])) return null;
    if (result[key] != null && (!count(result[key]) || result[key] !== params[key])) return null;
  }
  if (params.limit != null && edges.length > params.limit) return null;
  const selected = relations.map(relation => object(relation) ? relation.edge : null);
  if (!selected.every(edge => scopedEdge(edge, params, version)
    && edges.some(returned => same(returned, edge)))
    || new Set(selected.map(edge => edge?.edge_id)).size !== selected.length) return null;
  return { matched: count(result.total) ? result.total : null, returned: edges.length, published: relations.length,
    reason: null, source: { queryCallId: tool.callId, publicationCallId: record.provenance.research!.publicationCallId,
      datasetVersion: version, params: structuredClone(params) } };
}

/** Read only a successfully published artifact from the existing native
 * replay. This neither fetches data nor mutates an accepted evidence record. */
export function relationCoverageForArtifact(record: EvidenceRecord, artifact: InvestigationArtifactCandidate): RelationCoverageReading {
  const unknown = () => unknownRelationCoverage(record, '本卡发表与原生 query_edges 记录无法唯一对应，匹配数与返回数保持未知。');
  const research = record.provenance?.research, i = artifact.identity;
  if (record.kind !== 'entity_relations' || record.fixture || record.provenance?.fixture || !research
    || !['validated', 'repaired'].includes(record.validation?.state ?? '') || artifact.validation.ok !== true
    || i.protocol !== 'investigation.v1' || !count(i.turn)
    || ['taskId', 'sessionId', 'requestId', 'userMessageId', 'stepId', 'startCallId', 'publicationCallId']
      .some(key => !text((i as unknown as Obj)[key]))
    || !text(record.datasetVersion) || record.provenance.datasetVersion !== record.datasetVersion
    || record.provenance.sessionId !== i.sessionId || record.provenance.turn !== i.turn
    || (record.turn != null && record.turn !== i.turn) || research.scopeDigest !== artifact.scopeDigest
    || ['protocol', 'taskId', 'requestId', 'userMessageId', 'stepId', 'turnSeq', 'publicationCallId', 'publicationCallSeq', 'publicationResultSeq']
      .some(key => (research as unknown as Obj)[key] !== (i as unknown as Obj)[key])
    || !same(research.inputCallIds, i.inputCallIds) || !same(i.inputCallIds, artifact.tools.map(tool => tool.callId))
    || !i.inputCallIds.length || new Set(i.inputCallIds).size !== i.inputCallIds.length
    || i.stepId !== `step:${i.startCallId}` || !text(i.startCallId)
    || !count(i.turnSeq) || !count(i.publicationCallSeq) || !count(i.publicationResultSeq)
    || i.publicationCallSeq <= i.turnSeq || i.publicationResultSeq <= i.publicationCallSeq) return unknown();
  const publications = artifact.publications.filter(item => item.callId === i.publicationCallId);
  if (publications.length !== 1 || artifact.publications.at(-1)?.callId !== i.publicationCallId) return unknown();
  const publication = publications[0], result = parse(publication.result), call = parse(publication.call);
  const accepted = Array.isArray(record.validation?.attempts)
    ? record.validation.attempts.filter(attempt => attempt.ok && attempt.raw === record.raw) : [];
  const a = result?.artifact;
  if (publication.isError || publication.name !== 'publish_research_answer' || publication.result !== record.raw
    || publication.callSeq !== i.publicationCallSeq || publication.resultSeq !== i.publicationResultSeq
    || accepted.length !== 1 || result?.ok !== true || !object(a) || a.validation?.ok !== true
    || !same(a.answer, artifact.answer) || !same(call?.answer, a.answer)
    || a.protocol !== i.protocol || a.task_id !== i.taskId || a.request_id !== i.requestId || a.session_id !== i.sessionId
    || a.user_message_id !== i.userMessageId || a.turn !== i.turn || a.turn_seq !== i.turnSeq
    || a.step_id !== i.stepId || a.publication_call_id !== i.publicationCallId || a.scope_digest !== artifact.scopeDigest
    || !same(a.input_call_ids, i.inputCallIds) || a.answer?.answer_type !== record.kind
    || a.answer.dataset_version !== record.datasetVersion || !same(a.answer.entity, record.payload.entity)
    || !same(a.answer.relations, record.payload.relations)) return unknown();
  if (artifact.tools.some(tool => !text(tool.callId) || !count(tool.callSeq) || !count(tool.resultSeq)
    || tool.callSeq <= i.turnSeq || tool.resultSeq <= tool.callSeq || tool.resultSeq >= i.publicationCallSeq)) return unknown();
  const candidates = artifact.tools.filter(tool => tool.name === 'query_edges')
    .flatMap(tool => { const coverage = queryCoverage(record, a.answer, tool); return coverage ? [coverage] : []; });
  return candidates.length === 1 ? candidates[0] : unknown();
}

const executionFields = ['projectId', 'nodeId', 'attemptId', 'sessionId', 'requestId', 'userMessageId', 'turn', 'turnSeq'] as const;
/** Same current card, project, request and attempt, including restored history.
 * Similar questions or matching dataset versions alone never authorize reuse. */
export function relationCoverageForCard(record: EvidenceRecord, nodes: readonly WorkbenchNode[], projectId: string | null,
  views: Readonly<Record<string, CanvasExecutionView>>, answerNodeId?: string): RelationCoverageReading {
  const fallback = unknownRelationCoverage(record);
  if (!projectId || record.kind !== 'entity_relations') return fallback;
  const owners = nodes.filter(node => (!answerNodeId || node.id === answerNodeId)
    && node.data.record?.id === record.id && node.data.record.raw === record.raw
    && same(node.data.record.payload, record.payload) && same(node.data.record.provenance, record.provenance));
  if (owners.length !== 1 || nodes.filter(node => node.id === owners[0].id).length !== 1) return fallback;
  const owner = owners[0], binding = owner.data.researchArtifact, research = record.provenance.research;
  if (!object(binding) || !research || binding.projectId !== projectId || binding.sourceId !== owner.id
    || owner.id !== `research-artifact:${encodeURIComponent(record.provenance.sessionId ?? '')}:${encodeURIComponent(research.publicationCallId)}`
    || !text(binding.requestNodeId) || !text(binding.attemptId)) return fallback;
  const requests = nodes.filter(node => node.id === binding.requestNodeId);
  const execution = requests.length === 1 ? requests[0].data.canvasExecution : undefined;
  const view = views[JSON.stringify([projectId, binding.requestNodeId])];
  if (!execution || !view || view.readError || view.orphaned || !view.log || !view.investigation
    || view.investigation.state === 'unknown' || execution.delivery !== 'accepted' || execution.observation === 'ambiguous'
    || view.execution.observation === 'ambiguous' || view.observation?.status === 'ambiguous'
    || execution.projectId !== projectId || execution.nodeId !== binding.requestNodeId || execution.attemptId !== binding.attemptId
    || executionFields.some(key => execution[key] !== view.execution[key])
    || execution.task?.protocol !== 'investigation.v1' || view.execution.task?.protocol !== 'investigation.v1'
    || execution.task.taskId !== research.taskId || view.execution.task.taskId !== research.taskId
    || execution.task.datasetVersion !== record.datasetVersion || view.execution.task.datasetVersion !== record.datasetVersion
    || !Array.isArray(requests[0].data.researchArtifactIds) || !requests[0].data.researchArtifactIds.includes(owner.id)) return fallback;
  const draft = requests[0].data.questionDraft;
  if (draft && (draft.projectId !== projectId || draft.requestId !== binding.requestNodeId)) return fallback;
  const artifacts = view.investigation.artifacts.filter(artifact => artifact.identity.publicationCallId === research.publicationCallId);
  if (artifacts.length !== 1) return fallback;
  const i = artifacts[0].identity;
  if (Object.entries(i).some(([key, value]) => !same(binding[key], value))
    || i.sessionId !== execution.sessionId || i.requestId !== execution.requestId || i.userMessageId !== execution.userMessageId
    || i.turn !== execution.turn || i.turnSeq !== execution.turnSeq) return fallback;
  const coverage = relationCoverageForArtifact(record, artifacts[0]);
  const scope = view.investigation.scope, params = coverage.source?.params;
  if (!params || !object(scope) || !object(scope.root) || scope.direction !== 'out'
    || view.investigation.scopeDigest !== artifacts[0].scopeDigest || scope.dataset_version !== record.datasetVersion
    || scope.root.type !== params.src_type || scope.root.id !== params.src_id || scope.condition !== params.condition
    || (scope.edge_type != null && scope.edge_type !== params.edge_type)
    || (count(scope.max_edges) && (!count(params.limit) || params.limit > scope.max_edges))
    || (count(scope.min_n_eff) && (typeof params.min_n_eff !== 'number' || params.min_n_eff < scope.min_n_eff))) return fallback;
  return coverage;
}
