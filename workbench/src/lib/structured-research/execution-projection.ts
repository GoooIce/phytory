import {
  createPredictionPolicy,
  type CanvasPredictionCondition,
} from '../../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import { contentSha256 } from '../browser-compat.ts';
import {
  canvasViewAdmissionMatches,
  canvasViewRequest,
  readDisplayControl,
  uniqueCanvasViewNode,
} from '../canvas-composed-view.ts';
import type { CanvasExecution } from '../canvas-execution-state.ts';
import { evidenceForInvestigation } from '../canvas-investigation.ts';
import type { CanvasExecutionView } from '../canvas-turn/types.ts';
import { getDomainPredictionPolicy } from '../domain-extensions.ts';
import { evidenceAnatomy } from '../evidence/anatomy.ts';
import { canonicalJson } from '../evidence/audit.ts';
import { declaredForest } from '../figures/forest.ts';
import type { ResearchTaskStatus } from '../host-bridge.ts';
import type { WorkbenchGraph, WorkbenchNode } from '../model.ts';
import { parseSessionJsonl, type ParsedSession } from '../session-turns.ts';
import { buildResearchEvidenceLocator } from './navigation.ts';
import { createResearchScope } from './surface.ts';
import {
  CONDITION_LABEL,
  INVESTIGATION_PREVIEW_STATES,
  INVESTIGATION_STEP_STATES,
  type CanvasPredictionReceipt,
  type ExecutionObservation,
  type InvestigationPublicationAttempt,
  type InvestigationStep,
  type InvestigationView,
  type ObservedApproval,
  type ResearchCondition,
  type ResearchEvidenceLocator,
  type ResearchEvidenceRow,
  type ResearchExplanationChoice,
  type ResearchExplanationsProjection,
  type ResearchInvestigationProjection,
  type ResearchLookup,
  type ResearchPreviewData,
  type ResearchPreviewEntry,
  type ResearchPreviewFigure,
  type ResearchPreviewFigureRef,
  type ResearchPreviewProjection,
  type ResearchPreviewQuestion,
  type ResearchScope,
} from './types.ts';

// ---------------------------------------------------------------------------
// 1. Durable Host Log Observation & Monotonic Task Status Reconciliation
// ---------------------------------------------------------------------------

/** Read one admitted request from the durable host log or decoded session. EOF is not an end event. */
export function observeExecution(input: string | ParsedSession, requestId: string): ExecutionObservation {
  const parsed = typeof input === 'string' ? parseSessionJsonl(input) : input;
  const rawLog = typeof input === 'string' ? input : undefined;
  const matches = parsed.turns.filter((turn) => turn.requestId === requestId);
  if (matches.length !== 1) {
    return {
      sessionId: parsed.sessionId,
      status: matches.length ? 'ambiguous' : 'unobserved',
      turn: null,
      approvals: [],
      session: parsed,
      ...(rawLog !== undefined ? { rawLog } : {}),
    };
  }
  const turn = matches[0];
  const approvals: ObservedApproval[] = turn.startSeq === undefined
    ? []
    : (turn.approvals ?? []).map((item) => ({ ...item }));
  return {
    sessionId: parsed.sessionId,
    status: turn.endSeq === undefined ? 'running' : turn.endReason === 'completed' ? 'completed' : 'ended',
    turn,
    userMessageId: turn.userMessageId,
    turnSeq: turn.startSeq,
    approvals,
    session: parsed,
    ...(rawLog !== undefined ? { rawLog } : {}),
  };
}

const CLOSED_TASK_STATUSES = new Set(['finished', 'partial', 'no_result', 'cancelled', 'exhausted', 'disposed']);

/** Reconcile at response time, against the latest state rather than the
 * snapshot taken before an asynchronous GET or cancellation request. */
export function reconcileResearchTaskStatus(
  previous: ResearchTaskStatus | undefined,
  incoming: ResearchTaskStatus,
): ResearchTaskStatus {
  if (!previous) return incoming;
  if (
    previous.taskId !== incoming.taskId
    || previous.sessionId !== incoming.sessionId
    || (previous.requestId !== undefined && incoming.requestId !== undefined && previous.requestId !== incoming.requestId)
  ) {
    throw new Error('Research task status identity mismatch');
  }
  if (CLOSED_TASK_STATUSES.has(previous.status) && (incoming.status === 'active' || incoming.status === 'unknown')) {
    return previous;
  }
  return incoming;
}

// ---------------------------------------------------------------------------
// 2. Native Discovery Lookup Projection (Internal)
// ---------------------------------------------------------------------------

/** A read projection of native discovery, never a second resolver or an agent
 * decision. Exactly one candidate still needs the agent's scientific read. */
export function researchLookupsInternal(view: CanvasExecutionView | undefined): ResearchLookup[] {
  const execution = view?.execution;
  const observed = view?.observation;
  const turn = observed?.turn;
  if (
    !execution?.sessionId
    || !execution.requestId
    || !execution.userMessageId
    || observed?.sessionId !== execution.sessionId
    || turn?.requestId !== execution.requestId
    || turn.userMessageId !== execution.userMessageId
    || observed.userMessageId !== execution.userMessageId
  ) {
    return [];
  }
  return turn.tools.filter(tool => tool.name === 'search_entities').flatMap(tool => {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(tool.call);
    } catch {
      return [];
    }
    if (!args || typeof args.query !== 'string' || typeof args.entity_type !== 'string') return [];
    const message = tool.resultMessage;
    const successful = typeof tool.callId === 'string'
      && message?.source?.kind === 'tool'
      && message.source.callId === tool.callId
      && message.toolCallId === tool.callId
      && message.isError === false;
    let result: Record<string, any> | null;
    // Read the preserved native wrapper and payload together. Legacy body-only
    // tools remain readable in the trace, but cannot establish lookup success.
    try {
      const content = message?.content;
      result = JSON.parse(
        Array.isArray(content)
          ? content.filter(part => part?.type === 'text').map(part => part.text).join('')
          : '',
      );
    } catch {
      result = null;
    }
    const valid = successful
      && result
      && !result.error
      && result.ok !== false
      && typeof result.dataset_version === 'string'
      && typeof result.truncated === 'boolean'
      && Array.isArray(result.items)
      && result.items.every((item: Record<string, unknown>) => item && typeof item.id === 'string' && typeof item.type === 'string');
    const items = valid
      ? result!.items.map((item: Record<string, unknown>) => ({
          id: item.id as string,
          type: item.type as string,
          label: typeof item.label === 'string' ? item.label : null,
        }))
      : [];
    return [{
      query: args.query,
      entityType: args.entity_type,
      datasetVersion: valid ? result!.dataset_version : null,
      state: !valid
        ? 'failed'
        : result!.truncated
          ? 'truncated'
          : items.length === 0
            ? 'not_found'
            : items.length === 1
              ? 'one_candidate'
              : 'ambiguous',
      items,
    }];
  });
}

// ---------------------------------------------------------------------------
// 3. Explanation Comparison Projection & Display Semantics
// ---------------------------------------------------------------------------

type Obj = Record<string, any>;
const isPlainObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonicalEqual = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

const EXPLANATION_CHOICES: Record<string, { focus: string | null; rejected: string | null }> = {
  '关注调整稳健': { focus: 'adjustment_robust', rejected: null },
  '关注调整敏感': { focus: 'adjustment_sensitive', rejected: null },
  '否定调整稳健，关注调整敏感': { focus: 'adjustment_sensitive', rejected: 'adjustment_robust' },
  '否定调整敏感，关注调整稳健': { focus: 'adjustment_robust', rejected: 'adjustment_sensitive' },
  '均不采用': { focus: null, rejected: null },
};

const unknownExplanation = (issue: string): ResearchExplanationsProjection => ({ status: 'unknown', issue });

/** The progress and comparison readers share the same current observation.
 * Recorded candidates, choices and artifacts remain historical facts. */
export function investigationForObservationInternal(
  projection: ResearchInvestigationProjection,
  observation: { readError?: string; orphaned?: boolean },
): ResearchInvestigationProjection {
  if (!observation.readError && !observation.orphaned) return projection;
  return {
    ...projection,
    state: 'unknown',
    issues: [...projection.issues, '当前观察或原画布不可用；已保留产物仍可从原记录读取。'],
    ...(projection.explanations ? { explanations: { ...projection.explanations, taskState: 'unknown' } } : {}),
  };
}

/** Inputs must come from the exact identity-checked native investigation projection.
 * Untrusted or incomplete control records never create scientific provenance. */
function projectResearchExplanationsInternal(
  nativePairs: unknown[],
  nativeArtifacts: unknown[],
): ResearchExplanationsProjection | undefined {
  const pairs = nativePairs.filter(isPlainObject);
  const artifacts = nativeArtifacts.filter(isPlainObject);
  const proposals = pairs.filter(
    item => item.name === 'propose_research_explanations' && item.resultSeq !== undefined && !item.isError && item.value?.ok === true,
  );
  if (!proposals.length) return undefined;
  if (proposals.length !== 1) return unknownExplanation('解释提案身份不唯一');
  const proposal = proposals[0];
  const v = proposal.value;
  const input = proposal.input;
  if (
    !isPlainObject(v)
    || !isPlainObject(input)
    || v.kind !== 'research-explanations.v1'
    || v.protocol !== 'investigation.v1'
    || v.proposal_call_id !== proposal.id
    || !isPlainObject(v.source)
    || !isPlainObject(v.pair)
    || !isPlainObject(v.question)
    || v.source.publication_call_id !== input.source_publication_call_id
    || v.source.data_call_id !== input.source_data_call_id
    || !canonicalEqual(v.pair, input.pair)
    || !isPlainObject(input.candidates)
    || !Array.isArray(v.candidates)
    || v.candidates.length !== 2
    || v.candidates[0]?.id !== 'adjustment_robust'
    || v.candidates[0]?.expected_outcome !== 'supported'
    || v.candidates[1]?.id !== 'adjustment_sensitive'
    || v.candidates[1]?.expected_outcome !== 'refuted'
    || v.candidates.some((c: Obj) => typeof c.text !== 'string' || !c.text.trim() || c.text !== input.candidates[c.id])
    || v.rule?.discriminator !== 'persisted_partial_correlation_outcome'
    || v.rule?.supported !== 'adjustment_robust'
    || v.rule?.refuted !== 'adjustment_sensitive'
    || !canonicalEqual(v.rule?.unknown, ['inconclusive', 'not_run', 'failed', 'unknown'])
    || !canonicalEqual(v.unrun, ['new control', 'holdout', 'experiment'])
    || !['step_id', 'publication_call_id', 'data_call_id'].every(key => typeof v.source[key] === 'string' && v.source[key])
    || !isPlainObject(v.pair.src)
    || !isPlainObject(v.pair.dst)
    || !['type', 'id'].every(key => typeof v.pair.src[key] === 'string' && v.pair.src[key] && typeof v.pair.dst[key] === 'string' && v.pair.dst[key])
  ) {
    return unknownExplanation('解释提案格式或来源不匹配');
  }
  const sourceInfo: ResearchExplanationChoice['source'] = {
    step_id: v.source.step_id,
    publication_call_id: v.source.publication_call_id,
    data_call_id: v.source.data_call_id,
  };
  const pairInfo: ResearchExplanationChoice['pair'] = {
    src: { type: v.pair.src.type, id: v.pair.src.id },
    dst: { type: v.pair.dst.type, id: v.pair.dst.id },
  };
  const source = artifacts.find(item => item.identity?.publicationCallId === v.source.publication_call_id);
  if (
    !source
    || source.identity.taskId !== v.task_id
    || source.identity.requestId !== v.request_id
    || source.identity.sessionId !== v.session_id
    || source.identity.userMessageId !== v.user_message_id
    || source.identity.turn !== v.turn
    || source.identity.turnSeq !== v.turn_seq
    || source.identity.stepId !== v.source.step_id
    || source.scopeDigest !== v.scope_digest
    || source.answer?.dataset_version !== v.dataset_version
    || !Array.isArray(source.identity.inputCallIds)
    || !source.identity.inputCallIds.includes(v.source.data_call_id)
    || source.identity.publicationResultSeq >= proposal.callSeq
  ) {
    return unknownExplanation('解释未绑定已验证的来源产物与实体对');
  }
  const sourceTool = Array.isArray(source.tools)
    ? source.tools.find((item: Obj) => item.name === 'query_edges' && item.callId === v.source.data_call_id)
    : undefined;
  let sourceParams: Obj;
  try {
    sourceParams = JSON.parse(sourceTool?.call);
  } catch {
    return unknownExplanation('解释来源查询不可读取');
  }
  if (sourceParams.src_type !== v.pair.src.type || sourceParams.src_id !== v.pair.src.id || sourceParams.condition !== v.condition) {
    return unknownExplanation('解释来源条件或实体不匹配');
  }
  let sourceResult: Obj;
  try {
    sourceResult = JSON.parse(sourceTool.result);
  } catch {
    return unknownExplanation('解释来源查询结果不可读取');
  }
  if (
    sourceResult.dataset_version !== v.dataset_version
    || !Array.isArray(sourceResult.edges)
    || !sourceResult.edges.some((edge: Obj) => canonicalEqual(edge?.src, v.pair.src) && canonicalEqual(edge?.dst, v.pair.dst))
  ) {
    return unknownExplanation('解释实体对不在来源查询结果中');
  }
  const q = v.question;
  if (
    q.timeout !== -1
    || !Array.isArray(q.questions)
    || q.questions.length !== 1
    || q.questions[0]?.id !== `explanation-choice:${proposal.id}`
    || q.questions[0]?.multi_select !== false
    || !Array.isArray(q.questions[0].options)
    || !canonicalEqual(q.questions[0].options.map((option: Obj) => option.label), Object.keys(EXPLANATION_CHOICES))
  ) {
    return unknownExplanation('解释选择问题无效');
  }
  const result: ResearchExplanationsProjection = {
    status: 'waiting_choice',
    proposalCallId: proposal.id,
    source: sourceInfo,
    pair: pairInfo,
    condition: v.condition,
    datasetVersion: v.dataset_version,
    scopeDigest: v.scope_digest,
    candidates: v.candidates.map((candidate: Obj) => ({
      id: candidate.id,
      text: candidate.text,
      expectedOutcome: candidate.expected_outcome,
    })),
    unrun: v.unrun,
  };
  const asks = pairs.filter(item => item.name === 'ask_user_question' && canonicalEqual(item.input, q));
  if (asks.length > 1) return unknownExplanation('解释选择调用不唯一');
  const ask = asks[0];
  if (!ask || ask.resultSeq === undefined) return result;
  const answer = ask.value?.answers?.[0];
  if (
    ask.isError
    || ask.callSeq <= proposal.resultSeq
    || !isPlainObject(ask.value)
    || Object.keys(ask.value).some(key => key !== 'answers')
    || !Array.isArray(ask.value.answers)
    || ask.value.answers.length !== 1
    || !isPlainObject(answer)
    || Object.keys(answer).some(key => !['id', 'selected', 'custom'].includes(key))
    || answer.id !== q.questions[0].id
    || !Array.isArray(answer.selected)
    || answer.selected.length !== 1
    || !Object.hasOwn(EXPLANATION_CHOICES, answer.selected[0])
    || (answer.custom !== undefined && (typeof answer.custom !== 'string' || answer.custom.length > 1000))
  ) {
    return unknownExplanation('解释选择未获得有效原生回复');
  }
  const selected = EXPLANATION_CHOICES[answer.selected[0]];
  const choice: ResearchExplanationChoice = {
    proposal_call_id: proposal.id,
    question_call_id: ask.id,
    ...selected,
    reason: answer.custom ?? '',
    source: sourceInfo,
    pair: pairInfo,
  };
  result.choice = choice;
  result.status = choice.focus ? 'selected' : 'neither';
  const starts = pairs.filter(
    item => item.name === 'start_research_step' && !item.isError && item.value?.ok === true && item.callSeq > ask.resultSeq,
  );
  if (!starts.length) return result;
  if (
    !choice.focus
    || starts.length !== 1
    || starts[0].value.step_id !== `step:${starts[0].id}`
    || !canonicalEqual(starts[0].value.explanation, choice)
    || !Array.isArray(starts[0].input?.depends_on)
    || !starts[0].input.depends_on.includes(v.source.step_id)
  ) {
    return unknownExplanation('后续步骤与解释选择不匹配');
  }
  result.stepId = starts[0].value.step_id;
  const bundle = artifacts.find(item => item.identity?.stepId === result.stepId);
  if (!bundle) {
    const boundary = pairs.find(
      item => item.callSeq > starts[0].callSeq && ['start_research_step', 'end_research'].includes(item.name),
    );
    const failed = pairs.find(
      item => item.name === 'evidence_bundle'
        && item.callSeq > starts[0].resultSeq
        && (!boundary || item.callSeq < boundary.callSeq)
        && item.isError === true
        && item.resultSeq !== undefined
        && item.input?.src_type === v.pair.src.type
        && item.input?.src_id === v.pair.src.id
        && item.input?.dst_type === v.pair.dst.type
        && item.input?.dst_id === v.pair.dst.id
        && item.input?.condition === v.condition,
    );
    if (failed) {
      result.discriminator = { outcome: 'failed', availability: 'failed', reason: '读取失败；不是科学反驳' };
    }
    return result;
  }
  if (
    !Array.isArray(bundle.tools)
    || bundle.tools.length !== 1
    || bundle.tools[0].name !== 'evidence_bundle'
    || bundle.answer?.dataset_version !== v.dataset_version
    || bundle.answer?.condition !== v.condition
    || !canonicalEqual(bundle.answer?.pair, v.pair)
  ) {
    return unknownExplanation('判别读取与解释实体对或范围不匹配');
  }
  let params: Obj;
  try {
    params = JSON.parse(bundle.tools[0].call);
  } catch {
    return unknownExplanation('判别读取参数无效');
  }
  if (
    params.src_type !== v.pair.src.type
    || params.src_id !== v.pair.src.id
    || params.dst_type !== v.pair.dst.type
    || params.dst_id !== v.pair.dst.id
    || params.condition !== v.condition
  ) {
    return unknownExplanation('判别读取参数与选择不匹配');
  }
  const conf = bundle.answer.confounder;
  const family = bundle.answer.family;
  let outcome: NonNullable<ResearchExplanationsProjection['discriminator']>['outcome'] = 'unknown';
  if (conf?.status === 'not_run') outcome = 'not_run';
  else if (
    conf?.status === 'available'
    && conf.task_type === 'partial_correlation'
    && ['supported', 'refuted', 'inconclusive'].includes(conf.outcome)
  ) {
    outcome = conf.outcome;
  }
  const availability = conf?.status === 'available' ? 'available' : conf?.status === 'not_run' ? 'not_run' : 'unknown';
  result.discriminator = {
    outcome,
    availability,
    n: conf?.n,
    condition: v.condition,
    familyStatus: family?.status,
    ...(family?.status === 'available' ? { q: family.q_value, qBatch: family.q_batch, qOutcome: family.q_outcome } : {}),
    ...(typeof conf?.reason === 'string' ? { reason: conf.reason } : {}),
  };
  result.publicationCallId = bundle.identity.publicationCallId;
  result.status = 'observed';
  return result;
}

/** Display semantics for the recorded outcome, separate from scientific validation. */
export function comparisonReadState(
  projection: ResearchExplanationsProjection,
): { kind: 'not_read' | 'available' | 'not_run' | 'failed' | 'unknown'; mismatch: boolean } {
  const d = projection.discriminator;
  if (!d) return { kind: 'not_read', mismatch: false };
  const kind = d.availability ?? (
    d.outcome === 'not_run'
      ? 'not_run'
      : d.outcome === 'failed'
        ? 'failed'
        : ['supported', 'refuted', 'inconclusive'].includes(d.outcome)
          ? 'available'
          : 'unknown'
  );
  const expected = d.outcome === 'supported'
    ? 'adjustment_robust'
    : d.outcome === 'refuted'
      ? 'adjustment_sensitive'
      : null;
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

// ---------------------------------------------------------------------------
// 4. investigation.v1 Native Log Projection (Internal)
// ---------------------------------------------------------------------------

type NativePair = {
  id: string;
  name: string;
  input: Obj;
  call: string;
  callSeq: number;
  result?: string;
  value?: Obj;
  resultSeq?: number;
  isError?: boolean;
};

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const nonNegativeInt = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const textList = (value: unknown): value is string[] => Array.isArray(value) && value.every(nonEmptyString);
const uniqueStrings = (value: unknown): value is string[] => textList(value) && new Set(value).size === value.length;

function canonicalSort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSort);
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalSort(value[key])]));
  }
  return value;
}

const strictEqual = (a: unknown, b: unknown) => JSON.stringify(canonicalSort(a)) === JSON.stringify(canonicalSort(b));

async function sha256Canonical(value: unknown): Promise<string> {
  return contentSha256(JSON.stringify(canonicalSort(value)));
}

function textContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || !content.every(item => isPlainObject(item) && item.type === 'text' && typeof item.text === 'string')) {
    return undefined;
  }
  return content.map(item => item.text).join('\n');
}

function isScopeConfirmation(value: unknown, questionId: string): boolean {
  if (!isPlainObject(value) || Object.keys(value).some(key => key !== 'answers') || !Array.isArray(value.answers) || value.answers.length !== 1) {
    return false;
  }
  const answer: unknown = value.answers[0];
  return isPlainObject(answer)
    && Object.keys(answer).every(key => ['id', 'selected', 'custom'].includes(key))
    && answer.id === questionId
    && strictEqual(answer.selected, ['确认此范围'])
    && (!Object.hasOwn(answer, 'custom') || answer.custom === '');
}

function fail(reason: string): never {
  throw new Error(reason);
}

const parseObject = (value: unknown, reason: string): Obj => {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      fail(reason);
    }
  }
  if (!isPlainObject(parsed)) fail(reason);
  return parsed;
};

const emptyInvestigationProjection = (): ResearchInvestigationProjection => ({
  state: 'unobserved',
  issues: [],
  steps: [],
  artifacts: [],
  raw: {},
});

/** Read-only projection of the native investigation.v1 log; never creates evidence. */
export async function projectResearchInvestigationInternal(
  view: InvestigationView,
): Promise<ResearchInvestigationProjection> {
  const out = emptyInvestigationProjection();
  const e = view.execution;
  if (!view.log) {
    if (view.readError || view.orphaned) {
      out.state = 'unknown';
      out.issues.push('执行记录不可读取');
    }
    return out;
  }
  if (
    !nonEmptyString(e.sessionId)
    || !nonEmptyString(e.requestId)
    || !nonEmptyString(e.userMessageId)
    || !nonNegativeInt(e.turn)
    || !nonNegativeInt(e.turnSeq)
    || !nonEmptyString(e.task?.taskId)
  ) {
    out.state = 'unknown';
    out.issues.push('执行回执身份不完整');
    return out;
  }
  const taskId = e.task.taskId;
  const sessionId = e.sessionId;
  const requestId = e.requestId;
  const userMessageId = e.userMessageId;
  const turn = e.turn;
  const turnSeq = e.turnSeq;
  try {
    if (
      e.taskStatus
      && (e.taskStatus.taskId !== taskId || e.taskStatus.sessionId !== sessionId || (e.taskStatus.requestId !== undefined && e.taskStatus.requestId !== requestId))
    ) {
      fail('任务状态身份不匹配');
    }
    if (
      view.observation
      && ((view.observation.sessionId != null && view.observation.sessionId !== sessionId)
        || (view.observation.userMessageId !== undefined && view.observation.userMessageId !== userMessageId)
        || (view.observation.turnSeq !== undefined && view.observation.turnSeq !== turnSeq)
        || view.observation.status === 'ambiguous')
    ) {
      fail('观察身份不匹配');
    }
    const events: Obj[] = [];
    let torn = false;
    const lines = view.log.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      try {
        const event = JSON.parse(lines[i]);
        if (!isPlainObject(event)) fail('日志事件无效');
        events.push(event);
      } catch {
        if (i === lines.length - 1) {
          torn = true;
          break;
        }
        fail('日志包含损坏事件');
      }
    }
    const headers = events.filter(event => event.type === 'session');
    if (headers.length !== 1 || headers[0].id !== sessionId) fail('会话身份不匹配');
    let lastSeq = -1;
    for (const event of events) {
      if (event.type === 'session' && event.seq === undefined) continue;
      if (!nonNegativeInt(event.seq) || event.seq <= lastSeq) fail('日志序号重复或乱序');
      lastSeq = event.seq;
    }
    const starts = events.filter(event => event.type === 'turn/start');
    const users = events.filter(event => event.type === 'user/message' && (event.data?.source?.kind ?? 'user') === 'user');
    if (
      starts.length !== 1
      || starts[0].seq !== turnSeq
      || starts[0].data?.turn !== turn
      || users.length !== 1
      || users[0].seq <= turnSeq
      || users[0].data?.id !== userMessageId
      || users[0].data?.source?.rpcId !== requestId
    ) {
      fail('请求或回合身份不匹配');
    }
    const pairs = new Map<string, NativePair>();
    let nativeEnd: Obj | undefined;
    for (const event of events) {
      if (event.seq <= turnSeq) continue;
      const data = event.data;
      if (event.type === 'turn/end') {
        if (nativeEnd || data?.turn !== turn) fail('回合结束身份不匹配');
        nativeEnd = event;
        continue;
      }
      if (nativeEnd && ['tool/call', 'tool/result', 'user/message'].includes(event.type)) fail('回合结束后存在冲突事件');
      if (!['tool/call', 'tool/result'].includes(event.type)) continue;
      if (!isPlainObject(data) || (data.turn !== undefined && data.turn !== turn)) fail('工具回合身份不匹配');
      if (event.type === 'tool/call') {
        if (!nonEmptyString(data.callId) || !nonEmptyString(data.name) || pairs.has(data.callId)) fail('工具调用标识重复或缺失');
        const input = parseObject(data.arguments, '工具调用参数损坏');
        pairs.set(data.callId, {
          id: data.callId,
          name: data.name,
          input,
          call: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(input),
          callSeq: event.seq,
        });
      } else {
        const message = data.message;
        if (!isPlainObject(message)) fail('工具结果损坏');
        const sourceId = message.source?.callId;
        const toolId = message.toolCallId;
        if ((sourceId !== undefined && toolId !== undefined && sourceId !== toolId) || !nonEmptyString(sourceId ?? toolId)) {
          fail('工具结果标识冲突');
        }
        const pair = pairs.get(sourceId ?? toolId);
        if (!pair || pair.resultSeq !== undefined) fail('工具结果重复或没有调用');
        const raw = textContent(message.content);
        if (raw === undefined || (message.isError !== undefined && typeof message.isError !== 'boolean')) fail('工具结果内容损坏');
        pair.result = raw;
        pair.resultSeq = event.seq;
        pair.isError = message.isError === true;
        if (!pair.isError) pair.value = parseObject(raw, '工具结果不是有效 JSON 对象');
      }
    }
    const all = [...pairs.values()];
    const checkAfterEnd = (pair: NativePair, endResultSeq: number) => {
      if (pair.resultSeq === undefined) {
        torn = true;
        out.issues.push('追加调用结果未知');
        return;
      }
      if (pair.isError === true && pair.resultSeq > endResultSeq) {
        out.issues.push('追加调用已拒绝');
        return;
      }
      fail('研究结束后出现未拒绝或顺序不明的工具调用');
    };
    const pendingState = (normal: 'running' | 'waiting_confirmation') => {
      const ends = all.filter(pair => pair.name === 'end_research' && !pair.isError && pair.value?.ok === true);
      if (ends.length > 1) fail('结束控制存在歧义');
      const end = ends[0];
      if (end) {
        const v = end.value!;
        if (
          v.protocol !== 'investigation.v1'
          || v.task_id !== taskId
          || v.request_id !== requestId
          || v.outcome !== end.input.outcome
          || !['no_result', 'unsupported', 'stopped'].includes(v.outcome)
          || v.artifact_count !== 0
          || !textList(v.remaining_gaps)
          || !strictEqual(v.remaining_gaps, end.input.remaining_gaps)
          || all.some(
            pair => pair.callSeq < end.callSeq
              && ['query_edges', 'evidence_bundle', 'publish_research_answer'].includes(pair.name)
              && !pair.isError
              && pair.resultSeq !== undefined,
          )
        ) {
          fail('结束控制记录不匹配');
        }
        for (const pair of all) {
          if (pair.callSeq > end.callSeq) checkAfterEnd(pair, end.resultSeq!);
        }
        out.end = { callId: end.id, resultSeq: end.resultSeq!, outcome: v.outcome, remainingGaps: v.remaining_gaps };
        out.raw.end = v;
      }
      if (view.readError || view.orphaned || torn || e.taskStatus?.status === 'unknown' || e.taskStatus?.status === 'disposed') {
        out.state = 'unknown';
        out.issues.push('执行或日志状态未知');
      } else if (e.taskStatus?.status === 'cancelled') out.state = 'cancelled';
      else if (e.taskStatus?.status === 'exhausted') out.state = 'exhausted';
      else if (out.end && nativeEnd?.data?.reason?.kind === 'completed') {
        out.state = out.end.outcome === 'no_result'
          ? 'no_result'
          : out.end.outcome === 'unsupported'
            ? 'unsupported'
            : out.end.outcome === 'stopped'
              ? 'stopped'
              : 'partial';
      } else if (nativeEnd || ['finished', 'no_result'].includes(e.taskStatus?.status ?? '')) {
        out.state = 'unknown';
        out.issues.push('执行已结束，但没有匹配的成功结束控制与回合记录');
      } else {
        out.state = normal;
      }
      if (e.taskStatus?.reason) out.issues.push(e.taskStatus.reason);
      return out;
    };
    const proposals = all.filter(pair => pair.name === 'propose_research_scope' && !pair.isError && pair.value?.ok === true);
    if (proposals.length > 1) fail('范围提案存在歧义');
    const proposal = proposals[0];
    if (!proposal) return pendingState('running');
    const p = proposal.value!;
    if (
      p.protocol !== 'investigation.v1'
      || p.task_id !== taskId
      || p.request_id !== requestId
      || p.proposal_call_id !== proposal.id
      || !isPlainObject(p.scope)
      || !isPlainObject(proposal.input.scope)
      || !isPlainObject(p.scope.root)
      || !isPlainObject(proposal.input.scope.root)
      || !isPlainObject(p.question)
      || !nonEmptyString(p.scope_digest)
      || !/^[a-f0-9]{64}$/.test(p.scope_digest)
      || await sha256Canonical(p.scope) !== p.scope_digest
    ) {
      fail('范围提案身份或摘要不匹配');
    }
    const inputScope = structuredClone(proposal.input.scope);
    const returnedScope = structuredClone(p.scope);
    if (inputScope.root.label === undefined) delete returnedScope.root.label;
    if (!strictEqual(inputScope, returnedScope)) fail('范围提案与返回范围不一致');
    const version = all.find(
      pair => pair.name === 'dataset_versions'
        && !pair.isError
        && pair.resultSeq !== undefined
        && pair.resultSeq < proposal.callSeq
        && pair.value?.dataset_version === p.scope.dataset_version,
    );
    const search = all.find(
      pair => pair.name === 'search_entities'
        && !pair.isError
        && pair.resultSeq !== undefined
        && pair.resultSeq < proposal.callSeq
        && pair.value?.dataset_version === p.scope.dataset_version
        && pair.value?.truncated === false
        && Array.isArray(pair.value?.items)
        && pair.value.items.some(
          (item: unknown) => isPlainObject(item)
            && item.type === p.scope.root.type
            && item.id === p.scope.root.id
            && (item.label ?? item.id) === p.scope.root.label,
        ),
    );
    if (!version || !search) fail('范围缺少匹配的版本或实体检索');
    const question = p.question;
    if (
      question.timeout !== -1
      || !Array.isArray(question.questions)
      || question.questions.length !== 1
      || question.questions[0]?.id !== `scope-confirm:${proposal.id}`
      || question.questions[0]?.multi_select !== false
      || !Array.isArray(question.questions[0]?.options)
      || question.questions[0].options.filter((item: Obj) => item?.label === '确认此范围').length !== 1
    ) {
      fail('范围确认问题无效');
    }
    out.scope = p.scope;
    out.scopeDigest = p.scope_digest;
    out.raw.proposal = p;
    out.raw.question = question;
    const asks = all.filter(pair => pair.name === 'ask_user_question' && strictEqual(pair.input, question));
    if (asks.length > 1) fail('范围确认调用存在歧义');
    const ask = asks[0];
    if (!ask || ask.resultSeq === undefined) return pendingState('waiting_confirmation');
    if (ask.callSeq <= proposal.resultSeq!) fail('范围确认顺序不匹配');
    if (ask.isError || !isScopeConfirmation(ask.value, question.questions[0].id)) {
      out.issues.push('范围未获得匹配的原生确认');
      return pendingState('waiting_confirmation');
    }
    if (
      all.some(
        pair => ['query_edges', 'evidence_bundle', 'publish_research_answer'].includes(pair.name)
          && pair.callSeq < ask.resultSeq!
          && !pair.isError
          && pair.resultSeq !== undefined,
      )
    ) {
      fail('确认前出现科学读取或产物');
    }
    out.raw.confirmation = ask.value;
    let open: InvestigationStep | undefined;
    const published = new Set<string>();
    let ended = false;
    for (const pair of all) {
      if (pair.callSeq <= ask.resultSeq) continue;
      if (ended) {
        checkAfterEnd(pair, out.end!.resultSeq);
        continue;
      }
      if (
        ['query_edges', 'evidence_bundle'].includes(pair.name)
        && !pair.isError
        && (!open || pair.callSeq <= pairs.get(open.startCallId)!.resultSeq!)
      ) {
        fail('科学读取不在开放步骤内');
      }
      if (pair.resultSeq === undefined) {
        torn = true;
        continue;
      }
      if (open && pair.isError && ['query_edges', 'evidence_bundle'].includes(pair.name)) {
        open.errors.push(pair.result ?? '科学读取失败');
      }
      if (pair.name === 'start_research_step') {
        if (pair.isError || pair.value?.ok !== true) continue;
        const v = pair.value;
        if (
          open
          || v.task_id !== taskId
          || v.request_id !== requestId
          || v.step_id !== `step:${pair.id}`
          || v.start_call_id !== pair.id
          || v.ordinal !== out.steps.length + 1
          || !nonEmptyString(v.purpose)
          || v.purpose !== pair.input.purpose
          || !uniqueStrings(v.depends_on)
          || !strictEqual(v.depends_on, pair.input.depends_on)
          || !v.depends_on.every((id: string) => published.has(id))
          || v.status !== 'running'
        ) {
          fail('步骤身份或依赖不匹配');
        }
        open = {
          id: v.step_id,
          startCallId: pair.id,
          ordinal: v.ordinal,
          purpose: v.purpose,
          dependsOn: v.depends_on,
          status: 'running',
          errors: [],
        };
        out.steps.push(open);
      } else if (pair.name === 'publish_research_answer') {
        if (!open) fail('产物没有对应的开放步骤');
        if (pair.isError || pair.value?.ok !== true) {
          open.errors.push(pair.isError ? pair.result! : JSON.stringify(pair.value));
          continue;
        }
        const a = pair.value.artifact;
        const start = pairs.get(open.startCallId)!;
        if (
          all.some(
            item => ['query_edges', 'evidence_bundle'].includes(item.name)
              && item.callSeq > start.resultSeq!
              && item.callSeq < pair.callSeq
              && (item.resultSeq === undefined || item.resultSeq >= pair.callSeq),
          )
        ) {
          fail('步骤工具结果尚未完成');
        }
        const window = all.filter(
          item => ['query_edges', 'evidence_bundle'].includes(item.name)
            && item.callSeq > start.resultSeq!
            && item.callSeq < pair.callSeq
            && !item.isError
            && item.resultSeq !== undefined
            && item.resultSeq < pair.callSeq,
        );
        if (
          !isPlainObject(a)
          || a.protocol !== 'investigation.v1'
          || a.task_id !== taskId
          || a.request_id !== requestId
          || a.session_id !== sessionId
          || a.user_message_id !== userMessageId
          || a.turn !== turn
          || a.turn_seq !== turnSeq
          || a.step_id !== open.id
          || a.publication_call_id !== pair.id
          || a.scope_digest !== p.scope_digest
          || !isPlainObject(a.answer)
          || !isPlainObject(pair.input.answer)
          || !strictEqual(a.answer, pair.input.answer)
          || !isPlainObject(a.validation)
          || a.validation.ok !== true
          || !uniqueStrings(a.input_call_ids)
          || !a.input_call_ids.length
          || !strictEqual(a.input_call_ids, window.map(item => item.id))
        ) {
          fail('产物身份、校验或步骤工具范围不匹配');
        }
        const tools = window.map(item => ({
          name: item.name,
          callId: item.id,
          call: item.call,
          result: item.result!,
          callSeq: item.callSeq,
          resultSeq: item.resultSeq!,
        }));
        const attempts = all.filter(
          item => item.name === 'publish_research_answer' && item.callSeq > start.resultSeq! && item.callSeq <= pair.callSeq,
        );
        if (attempts.some(item => item.resultSeq === undefined || (item.id !== pair.id && item.resultSeq >= pair.callSeq))) {
          fail('步骤产物提交结果尚未完成');
        }
        const publications: InvestigationPublicationAttempt[] = attempts.map(item => ({
          name: 'publish_research_answer',
          callId: item.id,
          call: item.call,
          result: item.result!,
          callSeq: item.callSeq,
          resultSeq: item.resultSeq!,
          isError: item.isError === true,
        }));
        out.artifacts.push({
          answer: a.answer,
          validation: a.validation,
          tools,
          publications,
          scopeDigest: p.scope_digest,
          identity: {
            protocol: 'investigation.v1',
            taskId,
            sessionId,
            requestId,
            userMessageId,
            turn,
            turnSeq,
            stepId: open.id,
            startCallId: open.startCallId,
            publicationCallId: pair.id,
            publicationCallSeq: pair.callSeq,
            publicationResultSeq: pair.resultSeq,
            inputCallIds: a.input_call_ids,
          },
        });
        open.status = 'published';
        published.add(open.id);
        open = undefined;
      } else if (pair.name === 'end_research' && !pair.isError && pair.value?.ok === true) {
        const v = pair.value;
        if (
          v.protocol !== 'investigation.v1'
          || v.task_id !== taskId
          || v.request_id !== requestId
          || v.outcome !== pair.input.outcome
          || !['completed', 'partial', 'no_result', 'unsupported', 'stopped'].includes(v.outcome)
          || !textList(v.remaining_gaps)
          || !strictEqual(v.remaining_gaps, pair.input.remaining_gaps)
          || v.artifact_count !== out.artifacts.length
          || (v.outcome === 'completed' && Boolean(open))
          || (['completed', 'partial'].includes(v.outcome) && out.artifacts.length === 0)
          || (v.outcome === 'no_result' && out.artifacts.length !== 0)
        ) {
          fail('结束控制记录不匹配');
        }
        if (open) open.status = open.errors.length ? 'failed' : 'unpublished';
        out.end = { callId: pair.id, resultSeq: pair.resultSeq, outcome: v.outcome, remainingGaps: v.remaining_gaps };
        out.raw.end = v;
        ended = true;
      }
    }
    out.explanations = projectResearchExplanationsInternal(all, out.artifacts);
    if (out.explanations?.status === 'observed' && out.explanations.choice && out.explanations.publicationCallId) {
      const linked = out.artifacts.find(artifact => artifact.identity.publicationCallId === out.explanations?.publicationCallId);
      if (linked) linked.explanation = out.explanations.choice;
    }
    if (view.readError || view.orphaned || torn) {
      out.state = 'unknown';
      out.issues.push(view.orphaned ? '原请求已删除' : view.readError ? '执行观察中断' : '日志末尾或工具结果不完整');
    } else if (e.taskStatus?.status === 'cancelled') out.state = 'cancelled';
    else if (e.taskStatus?.status === 'exhausted') out.state = 'exhausted';
    else if (e.taskStatus?.status === 'unknown' || e.taskStatus?.status === 'disposed') out.state = 'unknown';
    else if (out.end && nativeEnd?.data?.reason?.kind === 'completed') {
      out.state = out.end.outcome === 'completed'
        ? 'completed'
        : out.end.outcome === 'no_result'
          ? 'no_result'
          : out.end.outcome === 'unsupported'
            ? 'unsupported'
            : out.end.outcome === 'stopped'
              ? 'stopped'
              : 'partial';
    } else if (nativeEnd || ['finished', 'no_result'].includes(e.taskStatus?.status ?? '')) {
      out.state = 'unknown';
      out.issues.push('执行已结束，但没有匹配的成功结束控制与回合记录');
    } else {
      out.state = out.artifacts.length ? 'partial' : 'running';
    }
    if (e.taskStatus?.reason) out.issues.push(e.taskStatus.reason);
    if (out.explanations) {
      out.explanations.taskState = out.state;
      out.explanations.taskEnded = Boolean(nativeEnd)
        || ['finished', 'partial', 'no_result', 'cancelled', 'exhausted', 'disposed'].includes(e.taskStatus?.status ?? '');
    }
    return out;
  } catch (error) {
    out.state = 'unknown';
    out.issues.push(error instanceof Error ? error.message : '日志无效');
    out.artifacts = [];
    out.end = undefined;
    return out;
  }
}

// ---------------------------------------------------------------------------
// 5. Scientific Prediction Provenance & Graph Attachment
// ---------------------------------------------------------------------------

function activePredictionPolicy() {
  const descriptor = getDomainPredictionPolicy();
  if (!descriptor) return null;
  return {
    descriptor,
    policy: createPredictionPolicy({
      conditions: [...descriptor.conditions],
      readTools: [...descriptor.readTools],
      pairedTools: [...descriptor.pairedTools],
    }),
  };
}

export function readCanvasPredictionsInternal(
  log: string,
  execution: CanvasExecution,
  observation: ExecutionObservation,
): CanvasPredictionReceipt[] {
  const active = activePredictionPolicy();
  if (!active) return [];
  const { policy } = active;
  const toolName = 'publish_canvas_prediction';
  const paired = readDisplayControl(log, execution, observation, toolName, 'canvas-prediction.v1');
  if (!paired.length) return [];
  const conditions: readonly CanvasPredictionCondition[] = policy.conditions;
  const firstReads = new Map<CanvasPredictionCondition, number>();
  const turn = observation.turn!;
  for (const line of log.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (
        event?.type !== 'tool/call'
        || !Number.isSafeInteger(event.seq)
        || event.seq <= execution.turnSeq!
        || (turn.endSeq !== undefined && event.seq >= turn.endSeq)
      ) {
        continue;
      }
      let args = event.data?.arguments;
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args);
        } catch {
          args = undefined;
        }
      }
      for (const condition of conditions) {
        if (
          policy.canvasPredictionReadsCondition(event.data?.name, args, condition)
          && (!firstReads.has(condition) || event.seq < firstReads.get(condition)!)
        ) {
          firstReads.set(condition, event.seq);
        }
      }
    } catch {
      /* An unreadable event supplies no read identity. */
    }
  }
  const predictions: CanvasPredictionReceipt[] = [];
  for (const { receipt, input, result } of paired) {
    const prediction = policy.readCanvasPrediction(input);
    if (!prediction || canonicalJson(prediction) !== canonicalJson(result.prediction)) continue;
    const firstReadSeq = firstReads.get(prediction.target_condition) ?? null;
    // The publisher can attest only to reads known at its own dispatch.
    if (result.first_science_read_seq !== (firstReadSeq !== null && firstReadSeq < receipt.callSeq ? firstReadSeq : null)) {
      continue;
    }
    const previous = predictions.filter(item => item.prediction.prediction_id === prediction.prediction_id).at(-1);
    if (
      prediction.supersedes_call_id !== previous?.callId
      || (previous && (previous.resultSeq >= receipt.callSeq || previous.prediction.target_condition !== prediction.target_condition))
    ) {
      continue;
    }
    predictions.push({ ...receipt, prediction, firstReadSeq });
  }
  return predictions;
}

export function savedCanvasPredictions(node: WorkbenchNode | undefined): CanvasPredictionReceipt[] {
  const active = activePredictionPolicy();
  if (!active) return [];
  const value = node?.data.canvasPublicPredictions;
  if (!Array.isArray(value)) return [];
  return value.filter(
    (receipt): receipt is CanvasPredictionReceipt =>
      receipt
      && active.policy.readCanvasPrediction(receipt.prediction)
      && ['nodeId', 'attemptId', 'sessionId', 'requestId', 'userMessageId', 'callId'].every(
        key => typeof receipt[key] === 'string' && receipt[key],
      )
      && ['turn', 'turnSeq', 'callSeq', 'resultSeq'].every(key => Number.isSafeInteger(receipt[key]))
      && (receipt.firstReadSeq === null || Number.isSafeInteger(receipt.firstReadSeq))
      && receipt.turnSeq < receipt.callSeq
      && receipt.callSeq < receipt.resultSeq,
  );
}

export function attachCanvasPredictions(
  graph: WorkbenchGraph,
  execution: CanvasExecution,
  receipts: CanvasPredictionReceipt[],
): WorkbenchGraph {
  const anchor = uniqueCanvasViewNode(graph.nodes, execution.nodeId);
  if (!anchor || graph.source !== 'project' || graph.projectId !== execution.projectId || !receipts.length) return graph;
  const saved = savedCanvasPredictions(anchor);
  if (
    anchor.data.canvasPublicPredictions !== undefined
    && (!Array.isArray(anchor.data.canvasPublicPredictions) || saved.length !== anchor.data.canvasPublicPredictions.length)
  ) {
    return graph;
  }
  const next = [...saved];
  for (const receipt of receipts) {
    if (!canvasViewAdmissionMatches(execution, receipt) || canvasViewRequest(graph.nodes, execution.projectId, receipt) !== anchor) {
      continue;
    }
    const index = next.findIndex(item => item.callId === receipt.callId);
    if (index !== -1) {
      const prior = next[index];
      if (
        prior.firstReadSeq === null
        && receipt.firstReadSeq !== null
        && canonicalJson({ ...prior, firstReadSeq: null }) === canonicalJson({ ...receipt, firstReadSeq: null })
      ) {
        next[index] = receipt;
      }
      continue;
    }
    if (next.some(item => item.resultSeq >= receipt.resultSeq)) continue;
    next.push(receipt);
  }
  if (next.length === saved.length && next.every((item, index) => item === saved[index])) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map(node => (node === anchor ? { ...node, data: { ...node.data, canvasPublicPredictions: next } } : node)),
  };
}

export function canvasPredictionLocation(receipt: CanvasPredictionReceipt): string {
  const condKey = String(receipt.prediction.target_condition);
  const condition = getDomainPredictionPolicy()?.conditionLabels?.[condKey]
    ?? CONDITION_LABEL[condKey as ResearchCondition]
    ?? condKey;
  const timing = receipt.firstReadSeq === null
    ? '本回合目标条件待核验'
    : receipt.resultSeq < receipt.firstReadSeq
      ? `先于本回合首次目标读取 ${receipt.firstReadSeq}`
      : `晚于本回合首次目标读取 ${receipt.firstReadSeq}`;
  return `公开预测 · ${condition}（${receipt.prediction.target_condition}） · 请求 ${receipt.requestId} · 第 ${receipt.turn} 回合 · 原生发表事件 ${receipt.resultSeq} · ${timing}`;
}

/** Unified structured turn projection: computes `investigation.v1` and Scientific Prediction
 * receipts together from one durable execution view. */
export async function projectStructuredTurnArtifacts(view: {
  execution: CanvasExecution;
  log?: string;
  observation?: ExecutionObservation;
  readError?: string;
  orphaned?: boolean;
}): Promise<{
  investigation: ResearchInvestigationProjection | undefined;
  predictions: CanvasPredictionReceipt[];
}> {
  const investigation = view.execution.task?.protocol === 'investigation.v1'
    ? await projectResearchInvestigationInternal(view)
    : undefined;
  const predictions = view.log && view.observation?.turn && !view.orphaned
    ? readCanvasPredictionsInternal(view.log, view.execution, view.observation)
    : [];
  return { investigation, predictions };
}

// ---------------------------------------------------------------------------
// 6. Research Preview Projection (Internal)
// ---------------------------------------------------------------------------

export interface ResearchTaskSelectionInternal {
  task: NonNullable<ResearchScope['task']>;
  owner?: { projectId: string; requestNodeId: string };
  datasetVersion?: string;
  revision?: string;
  sourceUrl?: string;
  readFailed?: boolean;
}

function recordedText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

const MAX_PREVIEW_QUESTIONS = 3;

function visibleQuestions(state: string, questions: ResearchPreviewQuestion[]): ResearchPreviewQuestion[] {
  if (state === 'unknown' || state === 'unobserved') return [];
  return [...new Map(questions.map(question => [question.prompt, question])).values()].slice(0, MAX_PREVIEW_QUESTIONS);
}

function versionMismatch(kind: ResearchPreviewData['kind'], task: ResearchTaskSelectionInternal | undefined): ResearchPreviewData {
  return {
    kind,
    status: '原记录与当前数据版本不匹配',
    steps: [],
    sources: [],
    questions: [],
    scope: createResearchScope({
      task: task?.task ?? null,
      revision: task?.revision ?? null,
      absences: [{ cause: 'version_mismatch', subject: '研究记录' }],
    }),
  };
}

export function previewInvestigationInternal(
  projection: ResearchInvestigationProjection,
  selection?: ResearchTaskSelectionInternal,
): ResearchPreviewProjection {
  const { scope, steps, artifacts, end, state } = projection;
  const root = scope?.root as { type?: unknown; id?: unknown; label?: unknown } | undefined;
  const datasetVersion = recordedText(scope?.dataset_version);
  const expectedVersion = selection?.datasetVersion ?? datasetVersion;
  if (
    expectedVersion
    && (
      (datasetVersion && datasetVersion !== expectedVersion)
      || artifacts.some(({ answer }) => {
        const version = recordedText(answer.dataset_version);
        return version !== null && version !== expectedVersion;
      })
    )
  ) {
    return { data: versionMismatch('investigation', selection), figures: [] };
  }
  const filters = [
    ['方向', recordedText(scope?.direction)],
    ['关系类型', recordedText(scope?.edge_type)],
    ['最多关系数', scope?.max_edges],
    ['最小有效 n', scope?.min_n_eff],
    ['实体对读取上限', scope?.pair_reads],
  ].flatMap(([label, value]) =>
    typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value)) ? [`${label} ${value}`] : [],
  );
  const selected = createResearchScope({
    target: { type: recordedText(root?.type), id: recordedText(root?.id), label: recordedText(root?.label) },
    task: selection?.task ?? null,
    condition: recordedText(scope?.condition),
    datasetVersion,
    revision: selection?.revision ?? null,
    confirmed: scope ? Boolean(projection.raw.confirmation) : null,
    filters,
    counts: {
      unit: '发表产物',
      loaded: end || artifacts.length ? artifacts.length : null,
      total: end ? artifacts.length : null,
      effectiveN: null,
    },
  });
  if (selection?.readFailed) selected.absences.push({ cause: 'api_error', subject: '原生调查记录' });
  else if (!scope) selected.absences.push({ cause: 'no_record', subject: '调查范围' });
  if (state === 'waiting_confirmation') selected.absences.push({ cause: 'not_run', subject: '范围内的科学读取' });
  if (state === 'no_result') selected.absences.push({ cause: 'recorded_empty', subject: '本次调查的发表产物' });
  const progress: ResearchPreviewEntry[] = steps.map(step => ({
    id: step.startCallId,
    label: `步骤 ${step.ordinal} · ${step.purpose}`,
    notes: [
      INVESTIGATION_STEP_STATES[step.status],
      ...(step.dependsOn.length ? [`依赖 ${step.dependsOn.join('、')}`] : []),
      ...step.errors,
    ],
  }));
  const sources: ResearchPreviewEntry[] = [];
  const questions: ResearchPreviewQuestion[] = [];
  const figures: ResearchPreviewFigure[] = [];
  const figureRefs: ResearchPreviewFigureRef[] = [];
  const locators: ResearchEvidenceLocator[] = [];
  const analysisIds = new Set<string | null>();
  for (const [index, step] of steps.entries()) {
    if ((step.status === 'failed' || step.status === 'unpublished') && step.errors.length) {
      sources.push(progress[index]);
      questions.push({
        prompt: `第 ${step.ordinal} 步「${step.purpose}」还缺哪项可核对的证据？`,
        reason: step.errors[0],
        sourceId: step.startCallId,
      });
    }
  }
  for (const artifact of artifacts) {
    const { identity, answer } = artifact;
    const sourceId = identity.publicationCallId;
    const stepIndex = steps.findIndex(item => item.id === identity.stepId && item.startCallId === identity.startCallId);
    const step = steps[stepIndex];
    const stepLabel = `步骤 ${step?.ordinal ?? identity.stepId}`;
    const evidence = evidenceForInvestigation(artifact);
    analysisIds.add(recordedText(evidence?.provenance?.analysisId));
    const confounder = evidence?.kind === 'evidence_bundle' ? evidence.payload.confounder : null;
    const unrun = confounder?.status === 'not_run';
    const gap = unrun ? recordedText(confounder.reason) : null;
    const reason = gap ? `混杂分析未运行（${gap}）` : null;
    let locatorIds: string[] | undefined;
    if (
      evidence
      && selection?.owner
      && selection.task.taskId === identity.taskId
      && selection.task.requestId === identity.requestId
      && state !== 'unknown'
    ) {
      const owner = { ...selection.owner, attemptId: selection.task.attemptId };
      const version = recordedText(evidence.datasetVersion);
      const anatomy = evidenceAnatomy(evidence);
      const relation = anatomy.relations[anatomy.primaryRelationIndex];
      const row: ResearchEvidenceRow | null = unrun
        ? { kind: 'confounder' }
        : relation?.edgeId
          ? { kind: 'relation', index: relation.index, edgeId: relation.edgeId }
          : null;
      const references = [buildResearchEvidenceLocator(owner, identity, { kind: 'publication', datasetVersion: version })];
      if (row) references.push(buildResearchEvidenceLocator(owner, identity, { kind: 'evidence-row', datasetVersion: version, row }));
      locators.push(...references);
      locatorIds = references.map(reference => reference.id);
      if (step) progress[stepIndex].locatorIds = locatorIds;
    }
    sources.push({
      id: sourceId,
      label: `${stepLabel}的独立校验产物`,
      notes: [`原生发表 ${sourceId}`, `输入调用 ${identity.inputCallIds.join('、')}`, ...(reason ? [reason] : [])],
      ...(locatorIds ? { locatorIds } : {}),
    });
    if (step && reason) {
      questions.push({
        prompt: `第 ${step.ordinal} 步「${step.purpose}」有哪些已留存资料可用于核对混杂因素？`,
        reason,
        sourceId,
        ...(locatorIds ? { locatorIds } : {}),
      });
    }
    if (unrun && !selected.absences.some(item => item.subject === '混杂分析')) {
      selected.absences.push({ cause: 'not_run', subject: '混杂分析' });
    }

    const figureRef: ResearchPreviewFigureRef = { sourceId, label: `查看${stepLabel}的产物图` };
    figureRefs.push(figureRef);
    const spec = evidence?.figureSpec;
    if (answer.figure_spec === null || answer.figure_spec === undefined) {
      figureRef.issue = '该产物没有图形声明。';
    } else if (!spec || evidence.datasetVersion !== scope?.dataset_version || evidence.condition !== scope?.condition) {
      figureRef.issue = '无法核对图形声明与当前调查范围。';
    } else {
      const { plot, issue } = declaredForest(evidence);
      if (issue || !plot) {
        figureRef.issue = issue;
      } else {
        const { rows } = plot;
        const rowLocators = new Map<string, string>();
        if (locatorIds && selection?.owner) {
          for (const row of rows) {
            const locator = buildResearchEvidenceLocator(
              { ...selection.owner, attemptId: selection.task.attemptId },
              identity,
              { kind: 'evidence-row', datasetVersion: recordedText(evidence.datasetVersion), row: { kind: 'effect', id: row.id } },
            );
            locators.push(locator);
            rowLocators.set(row.id, locator.id);
          }
        }
        figures.push({
          sourceId,
          chartType: 'forest',
          plot: { title: plot.title, rows },
          rowLocators,
          details: [
            evidence.condition,
            evidence.datasetVersion,
            spec.data_ref.coverage,
            `n ${spec.stat.n ?? '未记录'}`,
            `阈值 ${spec.stat.threshold ?? '未记录'}`,
          ].join(' · '),
        });
      }
    }
  }
  if (end) {
    sources.push({ id: end.callId, label: '原生结束记录', notes: [`结束结果 ${end.outcome}`, ...end.remainingGaps] });
  }
  if (analysisIds.size === 1) selected.analysisId = analysisIds.values().next().value ?? null;
  return {
    data: {
      kind: 'investigation',
      scope: selected,
      status: INVESTIGATION_PREVIEW_STATES[state],
      steps: [
        ...progress,
        ...projection.issues.map((note, index) => ({ id: `issue-${index}`, label: '原生记录说明', notes: [note] })),
      ],
      sources,
      questions: visibleQuestions(state, questions),
      figures: figureRefs,
    },
    figures,
    locators,
  };
}
