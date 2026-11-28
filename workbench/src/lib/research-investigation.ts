import { contentSha256 } from './browser-compat.ts';
import { projectResearchExplanations, type ResearchExplanationChoice, type ResearchExplanationsProjection } from './research-explanations.ts';
/** Read-only projection of the native investigation.v1 log; never creates evidence. */
export interface InvestigationView {
  log?: string;
  readError?: string;
  orphaned?: boolean;
  execution: {
    sessionId?: string; requestId?: string; userMessageId?: string; turn?: number; turnSeq?: number;
    task?: { taskId: string };
    taskStatus?: { taskId: string; sessionId: string; requestId?: string; status: string; reason?: string | null };
  };
  observation?: { sessionId?: string | null; userMessageId?: string; turnSeq?: number; status?: string };
}
export interface InvestigationTool {
  name: string; callId: string; call: string; result: string; callSeq: number; resultSeq: number;
}
export interface InvestigationPublicationAttempt extends InvestigationTool {
  name: 'publish_research_answer'; isError: boolean;
}
export interface InvestigationArtifactCandidate {
  answer: Record<string, unknown>; validation: Record<string, unknown>; tools: InvestigationTool[];
  publications: InvestigationPublicationAttempt[]; scopeDigest: string; explanation?: ResearchExplanationChoice;
  identity: { protocol: 'investigation.v1'; taskId: string; sessionId: string; requestId: string; userMessageId: string;
    turn: number; turnSeq: number; stepId: string; startCallId: string; publicationCallId: string;
    publicationCallSeq: number; publicationResultSeq: number; inputCallIds: string[] };
}
export interface InvestigationStep {
  id: string; startCallId: string; ordinal: number; purpose: string; dependsOn: string[];
  status: 'running' | 'published' | 'failed' | 'unpublished'; errors: string[];
}
export interface ResearchInvestigationProjection {
  state: 'unobserved' | 'waiting_confirmation' | 'running' | 'completed' | 'partial' | 'no_result' | 'unsupported' | 'stopped' | 'cancelled' | 'exhausted' | 'unknown';
  issues: string[]; scope?: Record<string, unknown>; scopeDigest?: string; steps: InvestigationStep[];
  artifacts: InvestigationArtifactCandidate[];
  explanations?: ResearchExplanationsProjection;
  end?: { callId: string; resultSeq: number; outcome: string; remainingGaps: string[] };
  raw: { proposal?: unknown; question?: unknown; confirmation?: unknown; end?: unknown };
}
type Obj = Record<string, any>;
type Pair = { id: string; name: string; input: Obj; call: string; callSeq: number; result?: string; value?: Obj; resultSeq?: number; isError?: boolean };
const object = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const textList = (value: unknown): value is string[] => Array.isArray(value) && value.every(string);
const strings = (value: unknown): value is string[] => textList(value) && new Set(value).size === value.length;
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const equal = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
async function sha256(value: unknown): Promise<string> {
  return contentSha256(JSON.stringify(canonical(value)));
}
function textContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || !content.every(item => object(item) && item.type === 'text' && typeof item.text === 'string')) return;
  return content.map(item => item.text).join('\n');
}
function isScopeConfirmation(value: unknown, questionId: string): boolean {
  if (!object(value) || Object.keys(value).some(key => key !== 'answers') || !Array.isArray(value.answers) || value.answers.length !== 1) return false;
  const answer: unknown = value.answers[0];
  return object(answer) && Object.keys(answer).every(key => ['id', 'selected', 'custom'].includes(key))
    && answer.id === questionId && equal(answer.selected, ['确认此范围'])
    && (!Object.hasOwn(answer, 'custom') || answer.custom === '');
}
function fail(reason: string): never { throw new Error(reason); }
const parseObject = (value: unknown, reason: string): Obj => {
  let parsed = value;
  if (typeof value === 'string') { try { parsed = JSON.parse(value); } catch { fail(reason); } }
  if (!object(parsed)) fail(reason);
  return parsed;
};
const initial = (): ResearchInvestigationProjection => ({ state: 'unobserved', issues: [], steps: [], artifacts: [], raw: {} });

export async function projectResearchInvestigation(view: InvestigationView): Promise<ResearchInvestigationProjection> {
  const out = initial();
  const e = view.execution;
  if (!view.log) { if (view.readError || view.orphaned) { out.state = 'unknown'; out.issues.push('执行记录不可读取'); } return out; }
  if (!string(e.sessionId) || !string(e.requestId) || !string(e.userMessageId) || !integer(e.turn) || !integer(e.turnSeq) || !string(e.task?.taskId)) {
    out.state = 'unknown'; out.issues.push('执行回执身份不完整'); return out;
  }
  const taskId = e.task.taskId, sessionId = e.sessionId, requestId = e.requestId, userMessageId = e.userMessageId, turn = e.turn, turnSeq = e.turnSeq;
  try {
    if (e.taskStatus && (e.taskStatus.taskId !== taskId || e.taskStatus.sessionId !== sessionId || (e.taskStatus.requestId !== undefined && e.taskStatus.requestId !== requestId))) fail('任务状态身份不匹配');
    if (view.observation && ((view.observation.sessionId != null && view.observation.sessionId !== sessionId)
      || (view.observation.userMessageId !== undefined && view.observation.userMessageId !== userMessageId)
      || (view.observation.turnSeq !== undefined && view.observation.turnSeq !== turnSeq) || view.observation.status === 'ambiguous')) fail('观察身份不匹配');
    const events: Obj[] = [];
    let torn = false;
    const lines = view.log.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      try { const event = JSON.parse(lines[i]); if (!object(event)) fail('日志事件无效'); events.push(event); }
      catch { if (i === lines.length - 1) { torn = true; break; } fail('日志包含损坏事件'); }
    }
    const headers = events.filter(event => event.type === 'session');
    if (headers.length !== 1 || headers[0].id !== sessionId) fail('会话身份不匹配');
    let lastSeq = -1;
    for (const event of events) {
      if (event.type === 'session' && event.seq === undefined) continue;
      if (!integer(event.seq) || event.seq <= lastSeq) fail('日志序号重复或乱序');
      lastSeq = event.seq;
    }
    const starts = events.filter(event => event.type === 'turn/start');
    const users = events.filter(event => event.type === 'user/message' && (event.data?.source?.kind ?? 'user') === 'user');
    if (starts.length !== 1 || starts[0].seq !== turnSeq || starts[0].data?.turn !== turn
      || users.length !== 1 || users[0].seq <= turnSeq || users[0].data?.id !== userMessageId || users[0].data?.source?.rpcId !== requestId) fail('请求或回合身份不匹配');
    const pairs = new Map<string, Pair>();
    let nativeEnd: Obj | undefined;
    for (const event of events) {
      if (event.seq <= turnSeq) continue;
      const data = event.data;
      if (event.type === 'turn/end') { if (nativeEnd || data?.turn !== turn) fail('回合结束身份不匹配'); nativeEnd = event; continue; }
      if (nativeEnd && ['tool/call', 'tool/result', 'user/message'].includes(event.type)) fail('回合结束后存在冲突事件');
      if (!['tool/call', 'tool/result'].includes(event.type)) continue;
      if (!object(data) || (data.turn !== undefined && data.turn !== turn)) fail('工具回合身份不匹配');
      if (event.type === 'tool/call') {
        if (!string(data.callId) || !string(data.name) || pairs.has(data.callId)) fail('工具调用标识重复或缺失');
        const input = parseObject(data.arguments, '工具调用参数损坏');
        pairs.set(data.callId, { id: data.callId, name: data.name, input, call: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(input), callSeq: event.seq });
      } else {
        const message = data.message;
        if (!object(message)) fail('工具结果损坏');
        const sourceId = message.source?.callId, toolId = message.toolCallId;
        if ((sourceId !== undefined && toolId !== undefined && sourceId !== toolId) || !string(sourceId ?? toolId)) fail('工具结果标识冲突');
        const pair = pairs.get(sourceId ?? toolId);
        if (!pair || pair.resultSeq !== undefined) fail('工具结果重复或没有调用');
        const raw = textContent(message.content);
        if (raw === undefined || (message.isError !== undefined && typeof message.isError !== 'boolean')) fail('工具结果内容损坏');
        pair.result = raw; pair.resultSeq = event.seq; pair.isError = message.isError === true;
        if (!pair.isError) pair.value = parseObject(raw, '工具结果不是有效 JSON 对象');
      }
    }
    const all = [...pairs.values()];
    const checkAfterEnd = (pair: Pair, endResultSeq: number) => {
      if (pair.resultSeq === undefined) { torn = true; out.issues.push('追加调用结果未知'); return; }
      if (pair.isError === true && pair.resultSeq > endResultSeq) { out.issues.push('追加调用已拒绝'); return; }
      fail('研究结束后出现未拒绝或顺序不明的工具调用');
    };
    const pendingState = (normal: 'running' | 'waiting_confirmation') => {
      const ends = all.filter(pair => pair.name === 'end_research' && !pair.isError && pair.value?.ok === true);
      if (ends.length > 1) fail('结束控制存在歧义');
      const end = ends[0];
      if (end) {
        const v = end.value!;
        if (v.protocol !== 'investigation.v1' || v.task_id !== taskId || v.request_id !== requestId || v.outcome !== end.input.outcome
          || !['no_result', 'unsupported', 'stopped'].includes(v.outcome) || v.artifact_count !== 0
          || !textList(v.remaining_gaps) || !equal(v.remaining_gaps, end.input.remaining_gaps)
          || all.some(pair => pair.callSeq < end.callSeq && ['query_edges', 'evidence_bundle', 'publish_research_answer'].includes(pair.name) && !pair.isError && pair.resultSeq !== undefined)) fail('结束控制记录不匹配');
        for (const pair of all) if (pair.callSeq > end.callSeq) checkAfterEnd(pair, end.resultSeq!);
        out.end = { callId: end.id, resultSeq: end.resultSeq!, outcome: v.outcome, remainingGaps: v.remaining_gaps }; out.raw.end = v;
      }
      if (view.readError || view.orphaned || torn || e.taskStatus?.status === 'unknown' || e.taskStatus?.status === 'disposed') {
        out.state = 'unknown'; out.issues.push('执行或日志状态未知');
      } else if (e.taskStatus?.status === 'cancelled') out.state = 'cancelled';
      else if (e.taskStatus?.status === 'exhausted') out.state = 'exhausted';
      else if (out.end && nativeEnd?.data?.reason?.kind === 'completed') out.state = out.end.outcome === 'no_result' ? 'no_result' : out.end.outcome === 'unsupported' ? 'unsupported' : out.end.outcome === 'stopped' ? 'stopped' : 'partial';
      else if (nativeEnd || ['finished', 'no_result'].includes(e.taskStatus?.status ?? '')) { out.state = 'unknown'; out.issues.push('执行已结束，但没有匹配的成功结束控制与回合记录'); }
      else out.state = normal;
      if (e.taskStatus?.reason) out.issues.push(e.taskStatus.reason);
      return out;
    };
    const proposals = all.filter(pair => pair.name === 'propose_research_scope' && !pair.isError && pair.value?.ok === true);
    if (proposals.length > 1) fail('范围提案存在歧义');
    const proposal = proposals[0];
    if (!proposal) return pendingState('running');
    const p = proposal.value!;
    if (p.protocol !== 'investigation.v1' || p.task_id !== taskId || p.request_id !== requestId || p.proposal_call_id !== proposal.id
      || !object(p.scope) || !object(proposal.input.scope) || !object(p.scope.root) || !object(proposal.input.scope.root)
      || !object(p.question) || !string(p.scope_digest) || !/^[a-f0-9]{64}$/.test(p.scope_digest) || await sha256(p.scope) !== p.scope_digest) fail('范围提案身份或摘要不匹配');
    const inputScope = structuredClone(proposal.input.scope), returnedScope = structuredClone(p.scope);
    if (inputScope.root.label === undefined) delete returnedScope.root.label;
    if (!equal(inputScope, returnedScope)) fail('范围提案与返回范围不一致');
    const version = all.find(pair => pair.name === 'dataset_versions' && !pair.isError && pair.resultSeq !== undefined && pair.resultSeq < proposal.callSeq && pair.value?.dataset_version === p.scope.dataset_version);
    const search = all.find(pair => pair.name === 'search_entities' && !pair.isError && pair.resultSeq !== undefined && pair.resultSeq < proposal.callSeq
      && pair.value?.dataset_version === p.scope.dataset_version && pair.value?.truncated === false && Array.isArray(pair.value?.items)
      && pair.value.items.some((item: unknown) => object(item) && item.type === p.scope.root.type && item.id === p.scope.root.id && (item.label ?? item.id) === p.scope.root.label));
    if (!version || !search) fail('范围缺少匹配的版本或实体检索');
    const question = p.question;
    if (question.timeout !== -1 || !Array.isArray(question.questions) || question.questions.length !== 1
      || question.questions[0]?.id !== `scope-confirm:${proposal.id}` || question.questions[0]?.multi_select !== false
      || !Array.isArray(question.questions[0]?.options) || question.questions[0].options.filter((item: Obj) => item?.label === '确认此范围').length !== 1) fail('范围确认问题无效');
    out.scope = p.scope; out.scopeDigest = p.scope_digest; out.raw.proposal = p; out.raw.question = question;
    const asks = all.filter(pair => pair.name === 'ask_user_question' && equal(pair.input, question));
    if (asks.length > 1) fail('范围确认调用存在歧义');
    const ask = asks[0];
    if (!ask || ask.resultSeq === undefined) return pendingState('waiting_confirmation');
    if (ask.callSeq <= proposal.resultSeq!) fail('范围确认顺序不匹配');
    if (ask.isError || !isScopeConfirmation(ask.value, question.questions[0].id)) {
      out.issues.push('范围未获得匹配的原生确认');
      return pendingState('waiting_confirmation');
    }
    if (all.some(pair => ['query_edges', 'evidence_bundle', 'publish_research_answer'].includes(pair.name)
      && pair.callSeq < ask.resultSeq! && !pair.isError && pair.resultSeq !== undefined)) fail('确认前出现科学读取或产物');
    out.raw.confirmation = ask.value;
    let open: InvestigationStep | undefined;
    const published = new Set<string>();
    let ended = false;
    for (const pair of all) {
      if (pair.callSeq <= ask.resultSeq) continue;
      if (ended) { checkAfterEnd(pair, out.end!.resultSeq); continue; }
      if (['query_edges', 'evidence_bundle'].includes(pair.name) && !pair.isError
        && (!open || pair.callSeq <= pairs.get(open.startCallId)!.resultSeq!)) fail('科学读取不在开放步骤内');
      if (pair.resultSeq === undefined) { torn = true; continue; }
      if (open && pair.isError && ['query_edges', 'evidence_bundle'].includes(pair.name)) open.errors.push(pair.result ?? '科学读取失败');
      if (pair.name === 'start_research_step') {
        if (pair.isError || pair.value?.ok !== true) continue;
        const v = pair.value;
        if (open || v.task_id !== taskId || v.request_id !== requestId || v.step_id !== `step:${pair.id}` || v.start_call_id !== pair.id
          || v.ordinal !== out.steps.length + 1 || !string(v.purpose) || v.purpose !== pair.input.purpose || !strings(v.depends_on)
          || !equal(v.depends_on, pair.input.depends_on) || !v.depends_on.every((id: string) => published.has(id)) || v.status !== 'running') fail('步骤身份或依赖不匹配');
        open = { id: v.step_id, startCallId: pair.id, ordinal: v.ordinal, purpose: v.purpose, dependsOn: v.depends_on, status: 'running', errors: [] };
        out.steps.push(open);
      } else if (pair.name === 'publish_research_answer') {
        if (!open) fail('产物没有对应的开放步骤');
        if (pair.isError || pair.value?.ok !== true) { open.errors.push(pair.isError ? pair.result! : JSON.stringify(pair.value)); continue; }
        const a = pair.value.artifact;
        const start = pairs.get(open.startCallId)!;
        if (all.some(item => ['query_edges', 'evidence_bundle'].includes(item.name) && item.callSeq > start.resultSeq!
          && item.callSeq < pair.callSeq && (item.resultSeq === undefined || item.resultSeq >= pair.callSeq))) fail('步骤工具结果尚未完成');
        const window = all.filter(item => ['query_edges', 'evidence_bundle'].includes(item.name) && item.callSeq > start.resultSeq! && item.callSeq < pair.callSeq && !item.isError && item.resultSeq !== undefined && item.resultSeq < pair.callSeq);
        if (!object(a) || a.protocol !== 'investigation.v1' || a.task_id !== taskId || a.request_id !== requestId || a.session_id !== sessionId
          || a.user_message_id !== userMessageId || a.turn !== turn || a.turn_seq !== turnSeq || a.step_id !== open.id || a.publication_call_id !== pair.id
          || a.scope_digest !== p.scope_digest || !object(a.answer) || !object(pair.input.answer) || !equal(a.answer, pair.input.answer)
          || !object(a.validation) || a.validation.ok !== true || !strings(a.input_call_ids) || !a.input_call_ids.length
          || !equal(a.input_call_ids, window.map(item => item.id))) fail('产物身份、校验或步骤工具范围不匹配');
        const tools = window.map(item => ({ name: item.name, callId: item.id, call: item.call, result: item.result!, callSeq: item.callSeq, resultSeq: item.resultSeq! }));
        const attempts = all.filter(item => item.name === 'publish_research_answer' && item.callSeq > start.resultSeq! && item.callSeq <= pair.callSeq);
        if (attempts.some(item => item.resultSeq === undefined || (item.id !== pair.id && item.resultSeq >= pair.callSeq))) fail('步骤产物提交结果尚未完成');
        const publications: InvestigationPublicationAttempt[] = attempts.map(item => ({ name: 'publish_research_answer', callId: item.id,
          call: item.call, result: item.result!, callSeq: item.callSeq, resultSeq: item.resultSeq!, isError: item.isError === true }));
        out.artifacts.push({ answer: a.answer, validation: a.validation, tools, publications, scopeDigest: p.scope_digest,
          identity: { protocol: 'investigation.v1', taskId, sessionId, requestId, userMessageId, turn, turnSeq, stepId: open.id,
            startCallId: open.startCallId, publicationCallId: pair.id, publicationCallSeq: pair.callSeq, publicationResultSeq: pair.resultSeq, inputCallIds: a.input_call_ids } });
        open.status = 'published'; published.add(open.id); open = undefined;
      } else if (pair.name === 'end_research' && !pair.isError && pair.value?.ok === true) {
        const v = pair.value;
        if (v.protocol !== 'investigation.v1' || v.task_id !== taskId || v.request_id !== requestId || v.outcome !== pair.input.outcome
          || !['completed', 'partial', 'no_result', 'unsupported', 'stopped'].includes(v.outcome) || !textList(v.remaining_gaps)
          || !equal(v.remaining_gaps, pair.input.remaining_gaps) || v.artifact_count !== out.artifacts.length
          || (v.outcome === 'completed' && Boolean(open))
          || (['completed', 'partial'].includes(v.outcome) && out.artifacts.length === 0)
          || (v.outcome === 'no_result' && out.artifacts.length !== 0)) fail('结束控制记录不匹配');
        if (open) open.status = open.errors.length ? 'failed' : 'unpublished';
        out.end = { callId: pair.id, resultSeq: pair.resultSeq, outcome: v.outcome, remainingGaps: v.remaining_gaps }; out.raw.end = v; ended = true;
      }
    }
    out.explanations = projectResearchExplanations(all, out.artifacts);
    if (out.explanations?.status === 'observed' && out.explanations.choice && out.explanations.publicationCallId) {
      const linked = out.artifacts.find(artifact => artifact.identity.publicationCallId === out.explanations?.publicationCallId);
      if (linked) linked.explanation = out.explanations.choice;
    }
    if (view.readError || view.orphaned || torn) { out.state = 'unknown'; out.issues.push(view.orphaned ? '原请求已删除' : view.readError ? '执行观察中断' : '日志末尾或工具结果不完整'); }
    else if (e.taskStatus?.status === 'cancelled') out.state = 'cancelled';
    else if (e.taskStatus?.status === 'exhausted') out.state = 'exhausted';
    else if (e.taskStatus?.status === 'unknown' || e.taskStatus?.status === 'disposed') out.state = 'unknown';
    else if (out.end && nativeEnd?.data?.reason?.kind === 'completed') out.state = out.end.outcome === 'completed' ? 'completed' : out.end.outcome === 'no_result' ? 'no_result' : out.end.outcome === 'unsupported' ? 'unsupported' : out.end.outcome === 'stopped' ? 'stopped' : 'partial';
    else if (nativeEnd || ['finished', 'no_result'].includes(e.taskStatus?.status ?? '')) { out.state = 'unknown'; out.issues.push('执行已结束，但没有匹配的成功结束控制与回合记录'); }
    else out.state = out.artifacts.length ? 'partial' : 'running';
    if (e.taskStatus?.reason) out.issues.push(e.taskStatus.reason);
    if (out.explanations) {
      out.explanations.taskState = out.state;
      out.explanations.taskEnded = Boolean(nativeEnd) || ['finished', 'partial', 'no_result', 'cancelled', 'exhausted', 'disposed'].includes(e.taskStatus?.status ?? '');
    }
    return out;
  } catch (error) {
    out.state = 'unknown'; out.issues.push(error instanceof Error ? error.message : '日志无效'); out.artifacts = []; out.end = undefined; return out;
  }
}
