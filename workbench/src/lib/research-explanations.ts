/** Read-only comparison of already recorded controls and independent artifacts. */
import { canonicalJson } from './evidence/audit.ts';
import type { ResearchInvestigationProjection } from './research-investigation.ts';

type Obj = Record<string, any>;
const object = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const choices: Record<string, { focus: string | null; rejected: string | null }> = {
  '关注调整稳健': { focus: 'adjustment_robust', rejected: null },
  '关注调整敏感': { focus: 'adjustment_sensitive', rejected: null },
  '否定调整稳健，关注调整敏感': { focus: 'adjustment_sensitive', rejected: 'adjustment_robust' },
  '否定调整敏感，关注调整稳健': { focus: 'adjustment_robust', rejected: 'adjustment_sensitive' },
  '均不采用': { focus: null, rejected: null },
};
export interface ResearchExplanationChoice {
  proposal_call_id: string; question_call_id: string; focus: string | null; rejected: string | null; reason: string;
  source: { step_id: string; publication_call_id: string; data_call_id: string };
  pair: { src: { type: string; id: string }; dst: { type: string; id: string } };
}
export interface ResearchExplanationsProjection {
  status: 'waiting_choice' | 'selected' | 'neither' | 'observed' | 'unknown';
  taskState?: string; taskEnded?: boolean;
  issue?: string;
  proposalCallId?: string;
  source?: ResearchExplanationChoice['source'];
  pair?: ResearchExplanationChoice['pair'];
  condition?: string;
  datasetVersion?: string;
  scopeDigest?: string;
  candidates?: Array<{ id: string; text: string; expectedOutcome: string }>;
  choice?: ResearchExplanationChoice;
  stepId?: string;
  publicationCallId?: string;
  discriminator?: { outcome: 'supported' | 'refuted' | 'inconclusive' | 'not_run' | 'failed' | 'unknown';
    availability?: 'available' | 'not_run' | 'failed' | 'unknown'; n?: unknown; condition?: string; familyStatus?: string; q?: unknown; qBatch?: unknown; qOutcome?: unknown; reason?: string };
  unrun?: string[];
}
const unknown = (issue: string): ResearchExplanationsProjection => ({ status: 'unknown', issue });

/** The progress and comparison readers share the same current observation.
 * Recorded candidates, choices and artifacts remain historical facts. */
export function investigationForObservation(projection: ResearchInvestigationProjection,
  observation: { readError?: string; orphaned?: boolean }): ResearchInvestigationProjection {
  if (!observation.readError && !observation.orphaned) return projection;
  return { ...projection, state: 'unknown',
    issues: [...projection.issues, '当前观察或原画布不可用；已保留产物仍可从原记录读取。'],
    ...(projection.explanations ? { explanations: { ...projection.explanations, taskState: 'unknown' } } : {}),
  };
}
/** Inputs must come from the exact identity-checked native investigation projection.
 * Untrusted or incomplete control records never create scientific provenance. */
export function projectResearchExplanations(nativePairs: unknown[], nativeArtifacts: unknown[]): ResearchExplanationsProjection | undefined {
  const pairs = nativePairs.filter(object), artifacts = nativeArtifacts.filter(object);
  const proposals = pairs.filter(item => item.name === 'propose_research_explanations' && item.resultSeq !== undefined && !item.isError && item.value?.ok === true);
  if (!proposals.length) return undefined;
  if (proposals.length !== 1) return unknown('解释提案身份不唯一');
  const proposal = proposals[0], v = proposal.value, input = proposal.input;
  if (!object(v) || !object(input) || v.kind !== 'research-explanations.v1' || v.protocol !== 'investigation.v1'
    || v.proposal_call_id !== proposal.id || !object(v.source) || !object(v.pair) || !object(v.question)
    || v.source.publication_call_id !== input.source_publication_call_id || v.source.data_call_id !== input.source_data_call_id
    || !equal(v.pair, input.pair) || !object(input.candidates) || !Array.isArray(v.candidates) || v.candidates.length !== 2
    || v.candidates[0]?.id !== 'adjustment_robust' || v.candidates[0]?.expected_outcome !== 'supported'
    || v.candidates[1]?.id !== 'adjustment_sensitive' || v.candidates[1]?.expected_outcome !== 'refuted'
    || v.candidates.some((c: Obj) => typeof c.text !== 'string' || !c.text.trim() || c.text !== input.candidates[c.id])
    || v.rule?.discriminator !== 'persisted_partial_correlation_outcome' || v.rule?.supported !== 'adjustment_robust'
    || v.rule?.refuted !== 'adjustment_sensitive' || !equal(v.rule?.unknown, ['inconclusive', 'not_run', 'failed', 'unknown'])
    || !equal(v.unrun, ['new control', 'holdout', 'experiment'])
    || !['step_id', 'publication_call_id', 'data_call_id'].every(key => typeof v.source[key] === 'string' && v.source[key])
    || !object(v.pair.src) || !object(v.pair.dst) || !['type', 'id'].every(key => typeof v.pair.src[key] === 'string' && v.pair.src[key] && typeof v.pair.dst[key] === 'string' && v.pair.dst[key])) return unknown('解释提案格式或来源不匹配');
  const sourceInfo: ResearchExplanationChoice['source'] = { step_id: v.source.step_id, publication_call_id: v.source.publication_call_id, data_call_id: v.source.data_call_id };
  const pairInfo: ResearchExplanationChoice['pair'] = { src: { type: v.pair.src.type, id: v.pair.src.id }, dst: { type: v.pair.dst.type, id: v.pair.dst.id } };
  const source = artifacts.find(item => item.identity?.publicationCallId === v.source.publication_call_id);
  if (!source || source.identity.taskId !== v.task_id || source.identity.requestId !== v.request_id || source.identity.sessionId !== v.session_id
    || source.identity.userMessageId !== v.user_message_id || source.identity.turn !== v.turn || source.identity.turnSeq !== v.turn_seq
    || source.identity.stepId !== v.source.step_id || source.scopeDigest !== v.scope_digest || source.answer?.dataset_version !== v.dataset_version
    || !Array.isArray(source.identity.inputCallIds) || !source.identity.inputCallIds.includes(v.source.data_call_id) || source.identity.publicationResultSeq >= proposal.callSeq
) return unknown('解释未绑定已验证的来源产物与实体对');
  const sourceTool = Array.isArray(source.tools) ? source.tools.find((item: Obj) => item.name === 'query_edges' && item.callId === v.source.data_call_id) : undefined;
  let sourceParams: Obj;
  try { sourceParams = JSON.parse(sourceTool?.call); } catch { return unknown('解释来源查询不可读取'); }
  if (sourceParams.src_type !== v.pair.src.type || sourceParams.src_id !== v.pair.src.id || sourceParams.condition !== v.condition) return unknown('解释来源条件或实体不匹配');
  let sourceResult: Obj;
  try { sourceResult = JSON.parse(sourceTool.result); } catch { return unknown('解释来源查询结果不可读取'); }
  if (sourceResult.dataset_version !== v.dataset_version || !Array.isArray(sourceResult.edges)
    || !sourceResult.edges.some((edge: Obj) => equal(edge?.src, v.pair.src) && equal(edge?.dst, v.pair.dst))) return unknown('解释实体对不在来源查询结果中');
  const q = v.question;
  if (q.timeout !== -1 || !Array.isArray(q.questions) || q.questions.length !== 1 || q.questions[0]?.id !== `explanation-choice:${proposal.id}` || q.questions[0]?.multi_select !== false
    || !Array.isArray(q.questions[0].options) || !equal(q.questions[0].options.map((option: Obj) => option.label), Object.keys(choices))) return unknown('解释选择问题无效');
  const result: ResearchExplanationsProjection = { status: 'waiting_choice', proposalCallId: proposal.id, source: sourceInfo, pair: pairInfo,
    condition: v.condition, datasetVersion: v.dataset_version, scopeDigest: v.scope_digest,
    candidates: v.candidates.map((candidate: Obj) => ({ id: candidate.id, text: candidate.text, expectedOutcome: candidate.expected_outcome })), unrun: v.unrun };
  const asks = pairs.filter(item => item.name === 'ask_user_question' && equal(item.input, q));
  if (asks.length > 1) return unknown('解释选择调用不唯一');
  const ask = asks[0];
  if (!ask || ask.resultSeq === undefined) return result;
  const answer = ask.value?.answers?.[0];
  if (ask.isError || ask.callSeq <= proposal.resultSeq || !object(ask.value) || Object.keys(ask.value).some(key => key !== 'answers')
    || !Array.isArray(ask.value.answers) || ask.value.answers.length !== 1 || !object(answer)
    || Object.keys(answer).some(key => !['id', 'selected', 'custom'].includes(key)) || answer.id !== q.questions[0].id
    || !Array.isArray(answer.selected) || answer.selected.length !== 1 || !Object.hasOwn(choices, answer.selected[0])
    || (answer.custom !== undefined && (typeof answer.custom !== 'string' || answer.custom.length > 1000))) return unknown('解释选择未获得有效原生回复');
  const selected = choices[answer.selected[0]];
  const choice: ResearchExplanationChoice = { proposal_call_id: proposal.id, question_call_id: ask.id, ...selected, reason: answer.custom ?? '', source: sourceInfo, pair: pairInfo };
  result.choice = choice;
  result.status = choice.focus ? 'selected' : 'neither';
  const starts = pairs.filter(item => item.name === 'start_research_step' && !item.isError && item.value?.ok === true && item.callSeq > ask.resultSeq);
  if (!starts.length) return result;
  if (!choice.focus || starts.length !== 1 || starts[0].value.step_id !== `step:${starts[0].id}` || !equal(starts[0].value.explanation, choice)
    || !Array.isArray(starts[0].input?.depends_on) || !starts[0].input.depends_on.includes(v.source.step_id)) return unknown('后续步骤与解释选择不匹配');
  result.stepId = starts[0].value.step_id;
  const bundle = artifacts.find(item => item.identity?.stepId === result.stepId);
  if (!bundle) {
    const boundary = pairs.find(item => item.callSeq > starts[0].callSeq && ['start_research_step', 'end_research'].includes(item.name));
    const failed = pairs.find(item => item.name === 'evidence_bundle' && item.callSeq > starts[0].resultSeq && (!boundary || item.callSeq < boundary.callSeq)
      && item.isError === true && item.resultSeq !== undefined && item.input?.src_type === v.pair.src.type && item.input?.src_id === v.pair.src.id
      && item.input?.dst_type === v.pair.dst.type && item.input?.dst_id === v.pair.dst.id && item.input?.condition === v.condition);
    if (failed) result.discriminator = { outcome: 'failed', availability: 'failed', reason: '读取失败；不是科学反驳' };
    return result;
  }
  if (!Array.isArray(bundle.tools) || bundle.tools.length !== 1 || bundle.tools[0].name !== 'evidence_bundle'
    || bundle.answer?.dataset_version !== v.dataset_version || bundle.answer?.condition !== v.condition || !equal(bundle.answer?.pair, v.pair)) return unknown('判别读取与解释实体对或范围不匹配');
  let params: Obj;
  try { params = JSON.parse(bundle.tools[0].call); } catch { return unknown('判别读取参数无效'); }
  if (params.src_type !== v.pair.src.type || params.src_id !== v.pair.src.id || params.dst_type !== v.pair.dst.type || params.dst_id !== v.pair.dst.id || params.condition !== v.condition) return unknown('判别读取参数与选择不匹配');
  const conf = bundle.answer.confounder, family = bundle.answer.family;
  let outcome: NonNullable<ResearchExplanationsProjection['discriminator']>['outcome'] = 'unknown';
  if (conf?.status === 'not_run') outcome = 'not_run';
  else if (conf?.status === 'available' && conf.task_type === 'partial_correlation' && ['supported', 'refuted', 'inconclusive'].includes(conf.outcome)) outcome = conf.outcome;
  const availability = conf?.status === 'available' ? 'available' : conf?.status === 'not_run' ? 'not_run' : 'unknown';
  result.discriminator = { outcome, availability, n: conf?.n, condition: v.condition, familyStatus: family?.status,
    ...(family?.status === 'available' ? { q: family.q_value, qBatch: family.q_batch, qOutcome: family.q_outcome } : {}),
    ...(typeof conf?.reason === 'string' ? { reason: conf.reason } : {}) };
  result.publicationCallId = bundle.identity.publicationCallId;
  result.status = 'observed';
  return result;
}

/** Display semantics for the recorded outcome, separate from scientific validation. */
export function comparisonReadState(projection: ResearchExplanationsProjection): { kind: 'not_read' | 'available' | 'not_run' | 'failed' | 'unknown'; mismatch: boolean } {
  const d = projection.discriminator;
  if (!d) return { kind: 'not_read', mismatch: false };
  const kind = d.availability ?? (d.outcome === 'not_run' ? 'not_run' : d.outcome === 'failed' ? 'failed'
    : ['supported', 'refuted', 'inconclusive'].includes(d.outcome) ? 'available' : 'unknown');
  const expected = d.outcome === 'supported' ? 'adjustment_robust' : d.outcome === 'refuted' ? 'adjustment_sensitive' : null;
  return { kind, mismatch: Boolean(expected && projection.choice?.focus && expected !== projection.choice.focus) };
}

/** Preserve the distinction between a selected direction and work still running. */
export function comparisonNextStep(projection: ResearchExplanationsProjection): string {
  if (projection.taskState === 'unknown') return '执行状态未知；无法确认后续读取是否会运行。';
  if (projection.taskEnded) return '本次任务已停止；未观察到后续判别读取。';
  if (projection.choice?.focus) return '按已选择的实体对读取现有三层记录。';
  if (projection.choice) return '不追加判别读取。';
  return '先选择方向，再决定是否读取现有记录。';
}
