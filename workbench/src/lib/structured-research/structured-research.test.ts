import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { z } from 'zod';
import { useWorkbench } from '../../store.ts';
import { inspectCanvasDraft, prepareCanvasDraft, type ResearchComposition } from '../canvas-drafts.ts';
import type { CanvasExecution } from '../canvas-execution-state.ts';
import { evidenceForInvestigation, investigationArtifactId } from '../canvas-investigation.ts';
import type { CanvasExecutionView } from '../canvas-turn/index.ts';
import { clearDomainExtensions, registerDomainExtension } from '../domain-extensions.ts';
import { evidenceFromTools } from '../evidence/record.ts';
import { decodeGraph, encodeGraph, type WorkbenchNode } from '../model.ts';
import { createSessionLogDecoder, identityForTurn, parseSessionJsonl } from '../session-turns.ts';
import { collectTimeline } from '../timeline.ts';
import {
  CONDITION_LABEL,
  SAME_CONDITION_SEMANTIC_BADGE,
  SurfaceCatalog,
  SurfaceProcessor,
  VERIFICATION_GOAL,
  attachCanvasPredictions,
  buildImplicitVerificationCriterion,
  buildVerificationBranchSubmission,
  canvasPredictionLocation,
  clearGoalBuffer,
  comparisonNextStep,
  comparisonReadState,
  composeQuestion,
  createResearchPreviewSurface,
  createVerificationScope,
  entityText,
  evaluateResearchRevision,
  evaluateVerificationBranch,
  goalBufferKey,
  getResearchExampleLabel,
  inspectStructuredResearchNode,
  inspectVerificationRecoveryTarget,
  investigationVerification,
  loadVerificationRecovery,
  mapNormalizedOffsetToOriginal,
  matchesVerificationVisit,
  observeExecution,
  prepareVerificationPredictionRevision,
  projectComposedViewResearchPreview,
  projectStructuredTurnArtifacts,
  readGoalBuffer,
  reconcileResearchTaskStatus,
  researchIdentityIssues,
  researchNodeIdentity,
  researchPreviewVersion,
  researchQuestionIdentityIssues,
  researchRevisionShape,
  resolveCurrentResearchLocator,
  resolveResearchEntryMode,
  resolveResearchLocatorOrigin,
  resolveResearchRecord,
  resolveResearchRecordSession,
  resolveTextareaCriterionSelection,
  resolveVerificationPrefill,
  resolveVerificationRecovery,
  resolveVerificationScopeDisplay,
  savedCanvasPredictions,
  validateResearchGoal,
  verificationContext,
  verificationNodeSummary,
  verificationPathEdges,
  verificationRecoveryNeedsCriterion,
  verificationReference,
  verificationSources,
  verificationSummary,
  writeGoalBuffer,
  type InvestigationArtifactCandidate,
  type ProcessableMessage,
  type ResearchCondition,
  type ResearchEntryMode,
  type ResearchInvestigationProjection,
  type ResearchRevision,
} from './index.ts';
import type { ResearchTaskStatus } from '../host-bridge.ts';

// ---------------------------------------------------------------------------
// Shared Fixtures & Helpers
// ---------------------------------------------------------------------------

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : value;

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

const jsonlEvent = (type: string, seq: number, data: unknown) => JSON.stringify({ type, seq, data });

const turnStartEvents = (turn: number, rpcId: string, userId: string) => [
  jsonlEvent('turn/start', turn * 10, { turn }),
  jsonlEvent('user/message', turn * 10 + 1, {
    id: userId,
    source: { kind: 'user', rpcId },
    content: [{ type: 'text', text: 'identical question' }],
  }),
];

const invScope = {
  version: 1,
  dataset_version: 'ds1',
  root: { type: 'gene', id: 'G1', label: 'Gene 1' },
  condition: 'ln',
  direction: 'out',
  edge_type: 'assoc',
  max_edges: 5,
  min_n_eff: 1,
  pair_reads: 1,
};
const invDigest = sha256(invScope);
const invQuestion = {
  timeout: -1,
  questions: [{
    id: 'scope-confirm:proposal',
    header: '确认调查范围',
    question: '确认 G1 ln 范围？',
    multi_select: false,
    options: [
      { label: '确认此范围', description: '继续' },
      { label: '停止并修改', description: '停止' },
    ],
  }],
};
const invAnswer1 = { answer_type: 'entity_relations', narration: 'first', relations: [] };
const invAnswer2 = { answer_type: 'evidence_bundle', narration: 'second', direct: { status: 'not_found' } };
const invExecution: CanvasExecution = {
  version: 1,
  projectId: 'p',
  nodeId: 'req-1',
  attemptId: 'att-1',
  startedAt: '2026-11-24T00:00:00Z',
  delivery: 'accepted',
  observation: 'completed',
  sessionId: 'session-1',
  requestId: 'request-1',
  userMessageId: 'user-1',
  turn: 1,
  turnSeq: 1,
  task: { protocol: 'investigation.v1', taskId: 'task-1', datasetVersion: 'ds1', maxCalls: 12, deadlineMs: 180000 },
  taskStatus: { taskId: 'task-1', sessionId: 'session-1', requestId: 'request-1', status: 'active' },
};

function buildInvestigationEvents() {
  const events: Array<Record<string, any>> = [];
  const add = (type: string, data: unknown) => events.push({ type, seq: events.length, data });
  add('session', undefined);
  events[0].id = 'session-1';
  add('turn/start', { turn: 1 });
  add('user/message', { id: 'user-1', source: { kind: 'user', rpcId: 'request-1' }, content: [{ type: 'text', text: 'goal' }] });
  const pair = (callId: string, name: string, args: unknown, value: unknown, isError = false) => {
    add('tool/call', { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) });
    add('tool/result', {
      turn: 1,
      step: 1,
      message: {
        source: { kind: 'tool', callId },
        toolCallId: callId,
        isError,
        content: [{ type: 'text', text: isError ? String(value) : JSON.stringify(value) }],
      },
    });
  };
  pair('version', 'dataset_versions', {}, { dataset_version: 'ds1' });
  pair(
    'search',
    'search_entities',
    { entity_type: 'gene', query: 'G1', limit: 5 },
    { dataset_version: 'ds1', type: 'gene', query: 'G1', truncated: false, items: [{ type: 'gene', id: 'G1', label: 'Gene 1' }] },
  );
  pair(
    'proposal',
    'propose_research_scope',
    { scope: invScope },
    { ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', proposal_call_id: 'proposal', scope: invScope, scope_digest: invDigest, question: invQuestion },
  );
  pair('confirm', 'ask_user_question', invQuestion, { answers: [{ id: 'scope-confirm:proposal', selected: ['确认此范围'] }] });
  const start = (id: string, ordinal: number, purpose: string, depends_on: string[]) =>
    pair(id, 'start_research_step', { purpose, depends_on }, {
      ok: true,
      task_id: 'task-1',
      request_id: 'request-1',
      step_id: `step:${id}`,
      start_call_id: id,
      ordinal,
      purpose,
      depends_on,
      status: 'running',
      errors: [],
    });
  const publish = (id: string, step: string, ids: string[], answer: object) =>
    pair(id, 'publish_research_answer', { answer }, {
      ok: true,
      artifact: {
        protocol: 'investigation.v1',
        task_id: 'task-1',
        request_id: 'request-1',
        session_id: 'session-1',
        user_message_id: 'user-1',
        turn: 1,
        turn_seq: 1,
        step_id: `step:${step}`,
        publication_call_id: id,
        input_call_ids: ids,
        scope_digest: invDigest,
        answer,
        validation: { ok: true },
      },
    });
  start('start-1', 1, 'first', []);
  pair('edges', 'query_edges', { src_id: 'G1', condition: 'ln' }, { dataset_version: 'ds1', edges: [] });
  publish('publication-1', 'start-1', ['edges'], invAnswer1);
  start('start-2', 2, 'second', ['step:start-1']);
  pair('bundle', 'evidence_bundle', { src_id: 'G1', dst_id: 'M1', condition: 'ln' }, { dataset_version: 'ds1', direct: { status: 'not_found' } });
  publish('publication-2', 'start-2', ['bundle'], invAnswer2);
  pair(
    'end',
    'end_research',
    { outcome: 'completed', remaining_gaps: ['Not run'] },
    { ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome: 'completed', artifact_count: 2, remaining_gaps: ['Not run'] },
  );
  add('turn/end', { turn: 1, reason: { kind: 'completed' } });
  return events;
}

const invViewOf = (events: Array<Record<string, any>>, executionPatch: Partial<CanvasExecution> = {}) => ({
  execution: { ...invExecution, ...executionPatch },
  log: events.map(event => JSON.stringify(event)).join('\n'),
});

// ---------------------------------------------------------------------------
// 1. Draft Composition, Limits, Entry Mode, & Scoped Goal Buffer
// ---------------------------------------------------------------------------

test('structured question composition switches across entity directions, pairs, and entity labels', () => {
  const src = { type: 'gene', id: 'Zm00001d047204', label: 'M313T' };
  const dst = { type: 'metabolite', id: 'M129T231', label: 'Norbergenin' };

  const out = composeQuestion({ mode: 'entity', src, condition: 'ln', direction: 'out' });
  assert.match(out, /query_edges/);
  assert.match(out, /仅出边/);
  assert.match(out, /M313T（gene:Zm00001d047204）/);

  const both = composeQuestion({ mode: 'entity', src, condition: 'paired_response', direction: 'both' });
  assert.match(both, /query_neighborhood/);
  assert.match(both, /1 跳双向/);

  const incoming = composeQuestion({ mode: 'entity', src, condition: 'nn', direction: 'in' });
  assert.match(incoming, /只报告指向该实体的入边/);

  const pairText = composeQuestion({ mode: 'pair', src, dst, condition: 'ln', direction: 'both' });
  assert.match(pairText, /evidence_bundle/);
  assert.match(pairText, /Norbergenin（metabolite:M129T231）/);
  assert.match(pairText, /低氮/);

  assert.equal(composeQuestion({ mode: 'pair', src, condition: 'ln', direction: 'both' }), '');
  assert.equal(entityText(src), 'M313T（gene:Zm00001d047204）');
  assert.equal(entityText({ type: 'gene', id: 'g1' }), 'gene:g1');

  clearDomainExtensions();
  registerDomainExtension({
    id: 'test-identity-and-example',
    researchExample: { label: '样例实体对', endpoints: [{ type: 'gene', id: 'G1' }, { type: 'metabolite', id: 'M1' }] },
    legacyEntityAliases: [{ type: 'gene', id: 'Zm00001d047204', forbiddenLabel: 'M313T' }],
  });
  try {
    assert.equal(getResearchExampleLabel(), '样例实体对');
    assert.equal(researchIdentityIssues({ mode: 'entity', src }).length, 1);
    assert.equal(researchQuestionIdentityIssues(out).length, 1);
    assert.deepEqual(researchQuestionIdentityIssues('自由文本提到 M313T（gene:Zm00001d047204）'), []);
  } finally {
    clearDomainExtensions();
  }
});

test('research goal limits, explanation comparison gating, and draft codec round-trip preserve extension fields', () => {
  const goal = { text: '比较已有结果的不同解释', maxCalls: 24, deadlineMs: 180000, protocol: 'investigation.v1' as const, compareExplanations: true };
  assert.throws(() => validateResearchGoal({ ...goal, protocol: undefined }), /调查|解释/);
  assert.throws(() => validateResearchGoal({ ...goal, compareExplanations: 'true' } as unknown as typeof goal), /解释/);
  assert.throws(() => validateResearchGoal({ ...goal, text: '   ' }), /研究目标/);

  const draft = prepareCanvasDraft({
    requestId: 'r',
    projectId: 'p',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'frozen' },
    researchGoal: goal,
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    now: 'today',
  });
  const graph = decodeGraph({ nodes: [{ id: 'r', data: { questionDraft: draft } }] })!;
  assert.equal(decodeGraph(encodeGraph(graph, graph))!.nodes[0].data.questionDraft!.researchGoal!.compareExplanations, true);

  const naturalInput = {
    requestId: 'r',
    projectId: 'p',
    composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: 'frozen' },
    intent: 'root' as const,
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    now: 'today',
    researchGoal: { text: '研究 Norbergenin 的关联；缺少条件时先询问我。', maxCalls: 12, deadlineMs: 180000 },
  };
  const naturalDraft = prepareCanvasDraft(naturalInput);
  assert.equal(naturalDraft.question, naturalInput.researchGoal.text);
  assert.doesNotMatch(naturalDraft.contextText, /evidence_bundle|query_neighborhood/);
  assert.deepEqual(inspectCanvasDraft(naturalDraft, naturalInput).reconciliation, []);
  for (const maxCalls of [0, Infinity, 1.5]) {
    assert.throws(() => prepareCanvasDraft({ ...naturalInput, researchGoal: { ...naturalInput.researchGoal, maxCalls } }));
  }

  const composition = { mode: 'entity' as const, src: { type: 'gene', id: 'GENE-A' }, condition: 'ln' as const, direction: 'both' as const, datasetVersion: 'frozen' };
  const baseInput = { requestId: 'r', projectId: 'p', composition, intent: 'root' as const, sourceNodeIds: [], nodes: [], edges: [], now: 'first' };
  const original = {
    ...prepareCanvasDraft({ ...baseInput, researchGoal: { text: '研究这个名称', maxCalls: 12, deadlineMs: 180000 } }),
    futureField: { keep: true },
    composition: { ...composition, futureComposition: 'KEEP' },
  };
  const edited = prepareCanvasDraft({ ...baseInput, baseDraft: original, now: 'second' });
  assert.equal(edited.researchGoal, undefined);
  assert.equal(edited.createdAt, 'first');
  assert.deepEqual((edited as typeof original).futureField, { keep: true });
  assert.equal((edited.composition as typeof original.composition).futureComposition, 'KEEP');
});

test('entry mode resolution and scoped goal buffer preserve raw data on corrupt/retired inputs and filter auxiliary goals', () => {
  const goal = { text: '保存的目标', maxCalls: 12, deadlineMs: 180000 };
  for (const original of [{ researchGoal: goal }, {}] as const) {
    for (const entryMode of ['evidence', 'precise'] as const) {
      assert.equal(resolveResearchEntryMode({ original, buffer: { goal, entryMode } }), entryMode);
    }
  }
  assert.equal(resolveResearchEntryMode({}), 'evidence');
  assert.equal(resolveResearchEntryMode({ original: {} }), 'precise');
  assert.equal(resolveResearchEntryMode({ original: { researchGoal: goal } }), 'evidence');
  const explicit: Exclude<ResearchEntryMode, 'precise'> = 'evidence';
  assert.equal(resolveResearchEntryMode({ explicit, buffer: { goal, entryMode: 'precise' }, original: {} }), explicit);

  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const owner = { projectId: 'p', intent: 'continue' as const, sourceNodeIds: ['evidence-a'] };
  const key = goalBufferKey(owner);
  const buffer = { version: 1 as const, goal: { text: '比较这张证据的已知与未知', maxCalls: 12, deadlineMs: 180000 }, intent: 'continue' as const, sourceNodeIds: ['evidence-a'] };
  writeGoalBuffer(storage, key, buffer);
  assert.deepEqual(readGoalBuffer(storage, key), buffer);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ ...owner, projectId: 'other' })), null);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ ...owner, draftId: 'already-saved' })), null);
  assert.equal(readGoalBuffer(storage, key, { entryPoint: 'research', initialGoal: 'new primary goal' }), null);
  assert.deepEqual(readGoalBuffer(storage, key, { entryPoint: 'research', initialGoal: buffer.goal.text }), buffer);
  assert.deepEqual(readGoalBuffer(storage, key, { entryPoint: 'canvas', initialGoal: 'different' }), buffer);

  values.set('bad', '{unreadable');
  assert.throws(() => readGoalBuffer(storage, 'bad'));
  assert.equal(values.get('bad'), '{unreadable');

  for (const retiredMode of ['consultation', 'opportunity']) {
    const retired = JSON.stringify({ ...buffer, entryMode: retiredMode });
    values.set(key, retired);
    assert.throws(() => readGoalBuffer(storage, key), /无法恢复/);
    assert.equal(values.get(key), retired);
  }
  clearGoalBuffer(storage, key);
  assert.equal(readGoalBuffer(storage, key), null);
});

// ---------------------------------------------------------------------------
// 2. Execution Observation, Task Status Monotonicity & Turn Artifacts
// ---------------------------------------------------------------------------

test('execution observation isolates admitted turns, handles partial logs, and gates approvals on startSeq', () => {
  const log = [
    ...turnStartEvents(1, 'rpc-a', 'user-a'),
    jsonlEvent('assistant/message', 12, { turn: 1, message: { id: 'a', content: [{ type: 'text', text: 'answer A' }] } }),
    jsonlEvent('turn/end', 13, { turn: 1, reason: { kind: 'completed' } }),
    ...turnStartEvents(2, 'rpc-b', 'user-b'),
    jsonlEvent('assistant/message', 22, { turn: 2, message: { id: 'b', content: [{ type: 'text', text: 'answer B' }] } }),
  ].join('\n');
  const a = observeExecution(log, 'rpc-a');
  assert.equal(a.status, 'completed');
  assert.equal(a.turn?.response, 'answer A');
  assert.equal(a.userMessageId, 'user-a');
  assert.equal(a.turnSeq, 10);
  assert.equal(observeExecution(log, 'rpc-b').status, 'running');
  assert.equal(observeExecution(log, 'rpc-missing').status, 'unobserved');

  for (const kind of ['aborted', 'error', 'interrupted']) {
    const endedLog = [...turnStartEvents(1, 'rpc', 'user'), jsonlEvent('turn/end', 19, { turn: 1, reason: { kind } })].join('\n');
    const obs = observeExecution(endedLog, 'rpc');
    assert.equal(obs.status, 'ended');
    assert.equal(obs.turn?.endReason, kind);
  }

  const approvalLines = [
    ...turnStartEvents(1, 'rpc', 'user'),
    jsonlEvent('tool/call', 12, { turn: 1, callId: 'call', name: 'write', arguments: '{"target":"/tmp/a"}' }),
    jsonlEvent('approval/asked', 13, { id: 'ask', toolName: 'write', callId: 'call' }),
    jsonlEvent('approval/decided', 14, { id: 'other', outcome: 'allowed-once' }),
  ];
  const torn = observeExecution(`${approvalLines.join('\n')}\n{"type":`, 'rpc');
  assert.equal(torn.status, 'running');
  assert.deepEqual(torn.approvals, [{ id: 'ask', toolName: 'write', callId: 'call', arguments: '{"target":"/tmp/a"}', outcome: null }]);
  const decided = observeExecution([...approvalLines, jsonlEvent('approval/decided', 15, { id: 'ask', outcome: 'rejected' })].join('\n'), 'rpc');
  assert.equal(decided.approvals[0].outcome, 'rejected');

  const decoder = createSessionLogDecoder();
  decoder.appendEvents([
    { type: 'session', seq: 1, id: 'sess-obs' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: 'Turn 1' } },
    { type: 'tool/call', seq: 4, data: { turn: 1, callId: 'shared-call', name: 'write', arguments: '{"target":"/old"}' } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 6, data: { turn: 2 } },
    { type: 'user/message', seq: 7, data: { id: 'u2', source: { kind: 'user', rpcId: 'rpc-2' }, content: 'Turn 2' } },
    { type: 'approval/asked', seq: 8, data: { id: 'ask-2', toolName: 'write', callId: 'shared-call', reason: 'confirm' } },
  ]);
  const fromParsed = observeExecution(decoder.snapshot(), 'rpc-2');
  assert.equal(fromParsed.sessionId, 'sess-obs');
  assert.deepEqual(fromParsed.approvals, [{ id: 'ask-2', toolName: 'write', callId: 'shared-call', reason: 'confirm', arguments: null, outcome: null }]);

  // Turn 2 omitting turn/start must not inherit prior approvals or turn metadata
  const omittedStart = observeExecution([
    jsonlEvent('turn/start', 1, { turn: 1 }),
    jsonlEvent('user/message', 2, { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: 'T1' }] }),
    jsonlEvent('turn/end', 3, { turn: 1, reason: { kind: 'completed' } }),
    jsonlEvent('user/message', 4, { id: 'u2', source: { kind: 'user', rpcId: 'rpc-2' }, content: [{ type: 'text', text: 'T2' }] }),
    jsonlEvent('approval/asked', 5, { id: 'ask-2', toolName: 'bash', callId: 'c-2' }),
  ].join('\n'), 'rpc-2');
  assert.equal(omittedStart.turnSeq, undefined);
  assert.deepEqual(omittedStart.approvals, []);
});

test('reconcileResearchTaskStatus is monotonic against delayed active/unknown responses and rejects identity mismatches', async () => {
  const active: ResearchTaskStatus = { taskId: 't', sessionId: 's', requestId: 'r', status: 'active', calls: 5, maxCalls: 12, deadlineMs: 180000 };
  let release!: (status: ResearchTaskStatus) => void;
  const delayed = new Promise<ResearchTaskStatus>(resolve => { release = resolve; });
  let current: ResearchTaskStatus = active;
  const reading = delayed.then(status => { current = reconcileResearchTaskStatus(current, status); });
  current = reconcileResearchTaskStatus(current, { ...active, status: 'cancelled', reason: 'cancelled by user' });
  release(active);
  await reading;
  assert.equal(current.status, 'cancelled');
  assert.equal(reconcileResearchTaskStatus(current, { ...active, status: 'unknown' }).status, 'cancelled');
  assert.throws(() => reconcileResearchTaskStatus(current, { ...active, sessionId: 'other' }), /identity/i);
});

test('projectStructuredTurnArtifacts enforces investigation.v1 step pairing, fail-closed guards, post-end fences, and repair attempts', async () => {
  const { investigation } = await projectStructuredTurnArtifacts(invViewOf(buildInvestigationEvents()));
  assert.equal(investigation?.state, 'completed');
  assert.equal(investigation?.artifacts.length, 2);
  assert.deepEqual(investigation?.artifacts.map(item => item.answer), [invAnswer1, invAnswer2]);
  assert.deepEqual(investigation?.artifacts.map(item => item.identity.inputCallIds), [['edges'], ['bundle']]);
  assert.deepEqual(investigation?.steps[1].dependsOn, ['step:start-1']);

  // Tampering fails closed
  const changeResult = (events: Array<Record<string, any>>, callId: string, edit: (v: Record<string, any>) => void) => {
    const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === callId)!;
    const payload = JSON.parse(result.data.message.content[0].text);
    edit(payload);
    result.data.message.content[0].text = JSON.stringify(payload);
  };
  const mutations: Array<(events: Array<Record<string, any>>) => void> = [
    events => changeResult(events, 'publication-2', v => { v.artifact.input_call_ids = ['edges']; }),
    events => changeResult(events, 'publication-2', v => { v.artifact.answer.narration = 'rewritten'; }),
    events => changeResult(events, 'publication-2', v => { v.artifact.scope_digest = '0'.repeat(64); }),
    events => changeResult(events, 'confirm', v => { v.answers[0].custom = 'extra'; }),
    events => { events.find(event => event.type === 'user/message')!.data.source.rpcId = 'other'; },
  ];
  for (const mutate of mutations) {
    const events = buildInvestigationEvents();
    mutate(events);
    const projected = (await projectStructuredTurnArtifacts(invViewOf(events))).investigation!;
    assert.notEqual(projected.state, 'completed');
    assert.equal(projected.artifacts.length, 0);
  }

  // Prior verified publication survives torn tail & exhaustion
  const events = buildInvestigationEvents();
  const secondIdx = events.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === 'publication-2');
  const tornView = invViewOf(events.slice(0, secondIdx));
  const tornRes = (await projectStructuredTurnArtifacts({ ...tornView, log: `${tornView.log}\n{"type":` })).investigation!;
  assert.equal(tornRes.state, 'unknown');
  assert.deepEqual(tornRes.artifacts.map(item => item.identity.publicationCallId), ['publication-1']);

  const firstOnly = events.slice(0, events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'start-2'));
  const exhausted = (await projectStructuredTurnArtifacts(
    invViewOf(firstOnly, { taskStatus: { ...invExecution.taskStatus!, status: 'exhausted', reason: 'budget exhausted' } }),
  )).investigation!;
  assert.equal(exhausted.state, 'exhausted');
  assert.equal(exhausted.artifacts.length, 1);

  // Explicit pre-scope no_result / unsupported endings
  for (const outcome of ['no_result', 'unsupported'] as const) {
    const early = buildInvestigationEvents().slice(0, 3);
    early.push(
      { type: 'tool/call', seq: 3, data: { turn: 1, callId: 'end-early', name: 'end_research', arguments: JSON.stringify({ outcome, remaining_gaps: ['Gap'] }) } },
      { type: 'tool/result', seq: 4, data: { turn: 1, message: { source: { callId: 'end-early' }, toolCallId: 'end-early', content: [{ type: 'text', text: JSON.stringify({ ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome, artifact_count: 0, remaining_gaps: ['Gap'] }) }] } } },
      { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    );
    const res = (await projectStructuredTurnArtifacts(invViewOf(early))).investigation!;
    assert.equal(res.state, outcome);
    assert.equal(res.artifacts.length, 0);
  }

  // Denied post-end call preserves completion; successful post-end call fails closed
  const makePostEnd = (denied: boolean) => {
    const list = buildInvestigationEvents();
    const endResultIdx = list.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === 'end');
    list.splice(endResultIdx + 1, 0,
      { type: 'tool/call', data: { turn: 1, callId: 'after-end', name: 'query_edges', arguments: '{}' } },
      { type: 'tool/result', data: { turn: 1, message: { source: { callId: 'after-end' }, toolCallId: 'after-end', isError: denied, content: [{ type: 'text', text: denied ? 'Error: terminal fence closed' : '{}' }] } } },
    );
    list.forEach((ev, idx) => { ev.seq = idx; });
    return list;
  };
  const deniedPost = (await projectStructuredTurnArtifacts(invViewOf(makePostEnd(true)))).investigation!;
  assert.equal(deniedPost.state, 'completed');
  assert.ok(deniedPost.issues.includes('追加调用已拒绝'));
  const allowedPost = (await projectStructuredTurnArtifacts(invViewOf(makePostEnd(false)))).investigation!;
  assert.equal(allowedPost.state, 'unknown');
  assert.equal(allowedPost.artifacts.length, 0);
});

test('explanation comparisons project through investigation.v1 logs and separate mismatch/failure from scientific refutation', async () => {
  const pair = { src: { type: 'gene', id: 'G1' }, dst: { type: 'metabolite', id: 'M1' } };
  const explanationQuestion = {
    timeout: -1,
    questions: [{
      id: 'explanation-choice:propose-exp',
      multi_select: false,
      options: [
        { label: '关注调整稳健' },
        { label: '关注调整敏感' },
        { label: '否定调整稳健，关注调整敏感' },
        { label: '否定调整敏感，关注调整稳健' },
        { label: '均不采用' },
      ],
    }],
  };
  const sourceRef = { step_id: 'step:start-1', publication_call_id: 'publication-1', data_call_id: 'edges' };
  const choice = {
    proposal_call_id: 'propose-exp',
    question_call_id: 'choice-exp',
    focus: 'adjustment_robust',
    rejected: 'adjustment_sensitive',
    reason: 'human reason',
    source: sourceRef,
    pair,
  };

  function buildExplanationLog(confounder: Record<string, unknown>, options: { failedBundle?: boolean; selectedOption?: string } = {}) {
    const events: Array<Record<string, any>> = [];
    const add = (type: string, data: unknown) => events.push({ type, seq: events.length, data });
    add('session', undefined);
    events[0].id = 'session-1';
    add('turn/start', { turn: 1 });
    add('user/message', { id: 'user-1', source: { kind: 'user', rpcId: 'request-1' }, content: [{ type: 'text', text: 'goal' }] });
    const call = (callId: string, name: string, args: unknown, value: unknown, isError = false) => {
      add('tool/call', { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) });
      add('tool/result', {
        turn: 1,
        step: 1,
        message: { source: { kind: 'tool', callId }, toolCallId: callId, isError, content: [{ type: 'text', text: isError ? String(value) : JSON.stringify(value) }] },
      });
    };
    call('version', 'dataset_versions', {}, { dataset_version: 'ds1' });
    call('search', 'search_entities', { entity_type: 'gene', query: 'G1', limit: 5 }, { dataset_version: 'ds1', truncated: false, items: [{ type: 'gene', id: 'G1', label: 'Gene 1' }] });
    call('proposal', 'propose_research_scope', { scope: invScope }, { ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', proposal_call_id: 'proposal', scope: invScope, scope_digest: invDigest, question: invQuestion });
    call('confirm', 'ask_user_question', invQuestion, { answers: [{ id: 'scope-confirm:proposal', selected: ['确认此范围'] }] });
    call('start-1', 'start_research_step', { purpose: 'edges', depends_on: [] }, { ok: true, task_id: 'task-1', request_id: 'request-1', step_id: 'step:start-1', start_call_id: 'start-1', ordinal: 1, purpose: 'edges', depends_on: [], status: 'running', errors: [] });
    call('edges', 'query_edges', { src_type: 'gene', src_id: 'G1', condition: 'ln' }, { dataset_version: 'ds1', edges: [pair] });
    const pub1Answer = { answer_type: 'entity_relations', dataset_version: 'ds1', relations: [] };
    call('publication-1', 'publish_research_answer', { answer: pub1Answer }, {
      ok: true,
      artifact: { protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', session_id: 'session-1', user_message_id: 'user-1', turn: 1, turn_seq: 1, step_id: 'step:start-1', publication_call_id: 'publication-1', input_call_ids: ['edges'], scope_digest: invDigest, answer: pub1Answer, validation: { ok: true } },
    });
    call(
      'propose-exp',
      'propose_research_explanations',
      { source_publication_call_id: 'publication-1', source_data_call_id: 'edges', pair, candidates: { adjustment_robust: 'robust desc', adjustment_sensitive: 'sensitive desc' } },
      {
        ok: true,
        protocol: 'investigation.v1',
        kind: 'research-explanations.v1',
        task_id: 'task-1',
        request_id: 'request-1',
        session_id: 'session-1',
        user_message_id: 'user-1',
        turn: 1,
        turn_seq: 1,
        proposal_call_id: 'propose-exp',
        scope_digest: invDigest,
        dataset_version: 'ds1',
        condition: 'ln',
        pair,
        source: sourceRef,
        candidates: [
          { id: 'adjustment_robust', text: 'robust desc', expected_outcome: 'supported' },
          { id: 'adjustment_sensitive', text: 'sensitive desc', expected_outcome: 'refuted' },
        ],
        rule: { discriminator: 'persisted_partial_correlation_outcome', supported: 'adjustment_robust', refuted: 'adjustment_sensitive', unknown: ['inconclusive', 'not_run', 'failed', 'unknown'] },
        unrun: ['new control', 'holdout', 'experiment'],
        question: explanationQuestion,
      },
    );
    call('choice-exp', 'ask_user_question', explanationQuestion, {
      answers: [{ id: 'explanation-choice:propose-exp', selected: [options.selectedOption ?? '否定调整敏感，关注调整稳健'], custom: 'human reason' }],
    });
    if (options.selectedOption === '均不采用') return events;
    call('start-2', 'start_research_step', { purpose: 'check', depends_on: ['step:start-1'] }, {
      ok: true,
      task_id: 'task-1',
      request_id: 'request-1',
      step_id: 'step:start-2',
      start_call_id: 'start-2',
      ordinal: 2,
      purpose: 'check',
      depends_on: ['step:start-1'],
      status: 'running',
      errors: [],
      explanation: choice,
    });
    if (options.failedBundle) {
      call('bundle', 'evidence_bundle', { src_type: 'gene', src_id: 'G1', dst_type: 'metabolite', dst_id: 'M1', condition: 'ln' }, 'timeout', true);
      return events;
    }
    call('bundle', 'evidence_bundle', { src_type: 'gene', src_id: 'G1', dst_type: 'metabolite', dst_id: 'M1', condition: 'ln' }, { dataset_version: 'ds1' });
    const pub2Answer = {
      answer_type: 'evidence_bundle',
      dataset_version: 'ds1',
      condition: 'ln',
      pair,
      confounder,
      family: { status: 'available', q_value: 0.2, q_batch: 'b', q_outcome: 'inconclusive' },
    };
    call('publication-2', 'publish_research_answer', { answer: pub2Answer }, {
      ok: true,
      artifact: { protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', session_id: 'session-1', user_message_id: 'user-1', turn: 1, turn_seq: 1, step_id: 'step:start-2', publication_call_id: 'publication-2', input_call_ids: ['bundle'], scope_digest: invDigest, answer: pub2Answer, validation: { ok: true } },
    });
    return events;
  }

  const supported = (await projectStructuredTurnArtifacts(invViewOf(buildExplanationLog({ status: 'available', task_type: 'partial_correlation', outcome: 'supported', n: 12 })))).investigation!.explanations!;
  assert.equal(supported.status, 'observed');
  assert.deepEqual(comparisonReadState(supported), { kind: 'available', mismatch: false });
  assert.equal(supported.discriminator?.q, 0.2);

  const refuted = (await projectStructuredTurnArtifacts(invViewOf(buildExplanationLog({ status: 'available', task_type: 'partial_correlation', outcome: 'refuted' })))).investigation!.explanations!;
  assert.deepEqual(comparisonReadState(refuted), { kind: 'available', mismatch: true });
  assert.equal(refuted.discriminator?.n, undefined);

  const notRun = (await projectStructuredTurnArtifacts(invViewOf(buildExplanationLog({ status: 'not_run', reason: 'unrun' })))).investigation!.explanations!;
  assert.deepEqual(comparisonReadState(notRun), { kind: 'not_run', mismatch: false });

  const failedBundle = (await projectStructuredTurnArtifacts(invViewOf(buildExplanationLog({}, { failedBundle: true })))).investigation!.explanations!;
  assert.equal(failedBundle.discriminator?.outcome, 'failed');
  assert.match(failedBundle.discriminator?.reason ?? '', /不是科学反驳/);

  const neither = (await projectStructuredTurnArtifacts(invViewOf(buildExplanationLog({}, { selectedOption: '均不采用' })))).investigation!.explanations!;
  assert.equal(neither.status, 'neither');
  assert.match(comparisonNextStep(neither), /不追加/);
  assert.match(comparisonNextStep({ ...neither, taskEnded: true }), /已停止/);
  assert.match(comparisonNextStep({ ...neither, taskState: 'unknown' }), /未知/);
});

test('Scientific Prediction receipts track read precedence, attach to graph nodes, and format location labels', async () => {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'test-prediction-policy',
    predictionPolicy: {
      conditions: ['ln', 'nn', 'paired_response'],
      readTools: ['evidence_bundle', 'query_edges'],
      pairedTools: ['evidence_bundle'],
      conditionLabels: { ln: '低氮', nn: '正常氮', paired_response: '配对响应' },
    },
  });
  try {
    const prediction = {
      prediction_id: 'pred-1',
      target_condition: 'nn',
      text: '在正常氮条件下该配对效应为正。',
    };
    const execution: CanvasExecution = {
      version: 1,
      projectId: 'p',
      nodeId: 'req-pred',
      attemptId: 'att-pred',
      startedAt: 'now',
      delivery: 'accepted',
      observation: 'completed',
      sessionId: 'sess-pred',
      requestId: 'rpc-pred',
      userMessageId: 'u-pred',
      turn: 1,
      turnSeq: 1,
      endSeq: 9,
    };
    const log = [
      { type: 'session', seq: 0, id: 'sess-pred' },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'u-pred', source: { kind: 'user', rpcId: 'rpc-pred' }, content: 'predict' } },
      { type: 'tool/call', seq: 3, data: { turn: 1, callId: 'pred-call-1', name: 'publish_canvas_prediction', arguments: JSON.stringify(prediction) } },
      { type: 'tool/result', seq: 4, data: { turn: 1, message: { source: { kind: 'tool', callId: 'pred-call-1' }, toolCallId: 'pred-call-1', isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, protocol: 'canvas-prediction.v1', call_id: 'pred-call-1', call_seq: 3, request_id: 'rpc-pred', session_id: 'sess-pred', user_message_id: 'u-pred', turn: 1, turn_seq: 1, prediction, first_science_read_seq: null }) }] } } },
      { type: 'tool/call', seq: 5, data: { turn: 1, callId: 'read-nn', name: 'evidence_bundle', arguments: JSON.stringify({ condition: 'nn' }) } },
      { type: 'tool/result', seq: 6, data: { turn: 1, message: { source: { kind: 'tool', callId: 'read-nn' }, toolCallId: 'read-nn', isError: false, content: [{ type: 'text', text: '{}' }] } } },
      { type: 'turn/end', seq: 9, data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(item => JSON.stringify(item)).join('\n');

    const observation = observeExecution(log, 'rpc-pred');
    const { predictions } = await projectStructuredTurnArtifacts({ execution, log, observation });
    assert.equal(predictions.length, 1);
    assert.equal(predictions[0].firstReadSeq, 5);
    assert.match(canvasPredictionLocation(predictions[0]), /先于本回合首次目标读取 5/);

    const draft = prepareCanvasDraft({
      projectId: 'p',
      requestId: 'req-pred',
      intent: 'root',
      sourceNodeIds: [],
      nodes: [],
      edges: [],
      composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
      now: 'now',
    });
    const baseGraph = decodeGraph({
      source: 'project',
      projectId: 'p',
      nodes: [{ id: 'req-pred', data: { questionDraft: draft, canvasExecution: execution } }],
      edges: [],
    })!;
    const attached = attachCanvasPredictions({ ...baseGraph, source: 'project', projectId: 'p' }, execution, predictions);
    const saved = savedCanvasPredictions(attached.nodes[0]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].callId, 'pred-call-1');
  } finally {
    clearDomainExtensions();
  }
});

// ---------------------------------------------------------------------------
// 3. Unified Node Inspection, Composed View Preview & Validated Surfaces
// ---------------------------------------------------------------------------

test('inspectStructuredResearchNode reconciles lookups, observation loss, investigation preview, figures, and stopped-before-read state', () => {
  const identity: InvestigationArtifactCandidate['identity'] = {
    protocol: 'investigation.v1',
    taskId: 'task',
    sessionId: 'session',
    requestId: 'rpc',
    userMessageId: 'user',
    turn: 1,
    turnSeq: 1,
    stepId: 'step:check',
    startCallId: 'check',
    publicationCallId: 'publish',
    publicationCallSeq: 15,
    publicationResultSeq: 16,
    inputCallIds: ['bundle'],
  };
  const answer = {
    answer_type: 'evidence_bundle',
    dataset_version: 'ds-example',
    condition: 'ln',
    confounder: { status: 'not_run', reason: 'no_hypothesis_for_pair_at_this_version' },
    direct: {
      edges: [
        { edge_id: 'e1', dst: { id: 'example' }, evidence: { stat_name: 'lmm_beta', stat_value: 0.4, ci_low: 0.1, ci_high: 0.7, n_eff: 50 } },
      ],
    },
    figure_spec: {
      schema_version: 'figure-spec/1',
      fig_id: 'forest-example',
      chart_type: 'forest',
      data_ref: { dataset_version: 'ds-example', evidence_ids: ['e1'], as_of: '2026-01-01', coverage: 'significant_only', content_sha256: '1'.repeat(64) },
      encoding: { x: 'effect', x2: 'ci_high', y: 'candidate' },
      stat: { n: 50, threshold: null, threshold_method: 'none', effect: { value: 0.4, ci_low: 0.1, ci_high: 0.7, unit: 'lmm_beta' } },
      uncertainty: { status: 'supported', level: 'medium', reason: 'controlled example', missing: [] },
      read_hint: 'Compare the interval with zero',
      alt_text: 'One example effect',
      spec_hash: '2'.repeat(64),
      caveats: [],
    },
  };
  const artifact: InvestigationArtifactCandidate = {
    identity,
    answer,
    validation: { ok: true },
    scopeDigest: 'scope',
    tools: [],
    publications: [{
      name: 'publish_research_answer',
      callId: 'publish',
      call: JSON.stringify({ answer }),
      callSeq: 15,
      resultSeq: 16,
      isError: false,
      result: JSON.stringify({ ok: true, artifact: { publication_call_id: 'publish', validation: { ok: true }, answer } }),
    }],
  };
  const lookupLog = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'user', source: { kind: 'user', rpcId: 'rpc' }, content: [{ type: 'text', text: 'raw goal' }] } },
    { type: 'tool/call', seq: 3, data: { callId: 'l1', name: 'search_entities', arguments: '{"entity_type":"metabolite","query":"Norbergenin"}' } },
    { type: 'tool/result', seq: 4, data: { message: { toolCallId: 'l1', source: { kind: 'tool', callId: 'l1' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ dataset_version: 'ds-example', items: [{ type: 'metabolite', id: 'M1', label: 'Norbergenin' }], truncated: false }) }] } } },
    { type: 'tool/call', seq: 5, data: { callId: 'l2', name: 'search_entities', arguments: '{"entity_type":"metabolite","query":"Dup"}' } },
    { type: 'tool/result', seq: 6, data: { message: { toolCallId: 'l2', source: { kind: 'tool', callId: 'l2' }, isError: true, content: [{ type: 'text', text: JSON.stringify({ dataset_version: 'ds-example', items: [], truncated: false }) }] } } },
  ].map(ev => JSON.stringify(ev)).join('\n');

  const execution: CanvasExecution = {
    version: 1,
    projectId: 'canvas',
    nodeId: 'original',
    attemptId: 'attempt',
    startedAt: 'today',
    delivery: 'accepted',
    observation: 'completed',
    sessionId: 'session',
    requestId: 'rpc',
    userMessageId: 'user',
    turn: 1,
    turnSeq: 1,
    task: { protocol: 'investigation.v1', taskId: 'task', datasetVersion: 'ds-example', maxCalls: 4, deadlineMs: 20000 },
  };
  const draft = prepareCanvasDraft({
    projectId: 'canvas',
    requestId: 'original',
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'ds-example' },
    researchGoal: { text: '调查目标', maxCalls: 4, deadlineMs: 20000, protocol: 'investigation.v1' },
    now: 'today',
  });
  const evidence = evidenceForInvestigation(artifact)!;
  const artifactNodeId = investigationArtifactId(artifact);
  const nodes = decodeGraph({
    nodes: [
      { id: 'original', data: { questionDraft: draft, canvasExecution: execution } },
      {
        id: artifactNodeId,
        data: {
          evidence,
          validation: evidence.validation,
          researchArtifact: { ...identity, projectId: 'canvas', requestNodeId: 'original', attemptId: 'attempt', sourceId: artifactNodeId },
        },
      },
    ],
    edges: [],
  })!.nodes;
  const investigation: ResearchInvestigationProjection = {
    state: 'completed',
    issues: [],
    raw: {},
    scope: { dataset_version: 'ds-example', condition: 'ln', root: { type: 'gene', id: 'Zm1', label: 'Gene 1' }, min_n_eff: 30 },
    steps: [{ id: 'step:check', startCallId: 'check', ordinal: 2, purpose: '检查已登记证据和缺口', dependsOn: [], status: 'published', errors: [] }],
    artifacts: [artifact],
    end: { callId: 'end-inv', resultSeq: 31, outcome: 'completed', remainingGaps: ['未登记分析保持未运行'] },
  };
  const view: CanvasExecutionView = {
    execution,
    log: lookupLog,
    observation: { sessionId: 'session', status: 'completed', userMessageId: 'user', turnSeq: 1, approvals: [], turn: parseSessionJsonl(lookupLog).turns[0] },
    investigation,
  };
  const key = JSON.stringify(['canvas', 'original']);

  const inspected = inspectStructuredResearchNode({
    node: nodes[0],
    nodes,
    projectId: 'canvas',
    selectedId: 'original',
    views: { [key]: view },
    reconciliationIssuesCount: 0,
  })!;
  assert.deepEqual(inspected.lookups.map(item => item.state), ['one_candidate', 'failed']);
  assert.equal(inspected.requestAvailable, true);
  assert.equal(inspected.preview?.data.questions.length, 1);
  assert.equal(inspected.preview?.figures[0]?.chartType, 'forest');
  assert.equal(inspected.recordTargets.get('publish')?.nodeId, artifactNodeId);

  // Lost observation flips investigation state to unknown while keeping original object immutable
  const lost = inspectStructuredResearchNode({
    node: nodes[0],
    nodes,
    projectId: 'canvas',
    selectedId: 'original',
    views: { [key]: { ...view, readError: 'disconnected' } },
    reconciliationIssuesCount: 0,
  })!;
  assert.equal(lost.investigation?.state, 'unknown');
  assert.equal(investigation.state, 'completed');
  assert.ok(lost.locatorIssues.length > 0);

  // Composed View Node preview binds to underlying request node even while another card is selected
  const composedPreview = projectComposedViewResearchPreview({
    projectId: 'canvas',
    view,
    nodes,
    allowSourceLinks: true,
  });
  assert.equal(composedPreview.ok, true);
  if (composedPreview.ok) {
    assert.equal(composedPreview.recordTargets.get('publish')?.nodeId, artifactNodeId);
    assert.equal(composedPreview.preview.figures.length, 1);
  }
  const composedNoLinks = projectComposedViewResearchPreview({
    projectId: 'canvas',
    view,
    nodes,
    allowSourceLinks: false,
  });
  assert.ok(composedNoLinks.ok && composedNoLinks.recordTargets.size === 0);

  // Surface processor & bound preview surface enforce schema, version, and locator immutability
  const catalogId = 'urn:genieyumi:bound-location-test:1';
  const catalog = new SurfaceCatalog(catalogId, researchPreviewVersion, [{ name: 'Scope', schema: z.object({}).strict() }]);
  const processor = new SurfaceProcessor([catalog]);
  const createMsg: ProcessableMessage = {
    version: researchPreviewVersion,
    createSurface: { surfaceId: 'view', catalogId, components: [{ id: 'root', component: 'Scope' }] },
  };
  try {
    assert.throws(() => processor.processMessages({ ...createMsg, version: 'v0.9' }));
    processor.processMessages([createMsg, { version: researchPreviewVersion, updateDataModel: { surfaceId: 'view', path: '/status', value: 'ok' } }]);
    assert.throws(() => processor.processMessages({ version: researchPreviewVersion, deleteSurface: { surfaceId: 'view' } }));
    assert.equal(processor.getSurface('view')?.dataModel.get('/status'), 'ok');
  } finally {
    processor.dispose();
  }

  const previewData = inspected.preview!.data;
  const surface = createResearchPreviewSurface(
    catalog,
    { surfaceId: 'view', catalogId, components: [{ id: 'root', component: 'Scope' }] },
    () => ({ owner: 'selected', data: previewData }),
  );
  try {
    surface.publish('selected', previewData);
    assert.throws(() => surface.publish('other', previewData), /归属/);
    assert.throws(() => surface.publish('selected', { ...previewData, steps: [{ ...previewData.steps[0], id: 'changed' }] }), /证据定位/);
    assert.deepEqual(surface.surface.dataModel.get('/preview/steps'), previewData.steps);
  } finally {
    surface.dispose();
  }
});

// ---------------------------------------------------------------------------
// 4. UTF-16 CRLF Criterion Slicing, Verification Branch, Revision, Recovery & Navigation
// ---------------------------------------------------------------------------

test('CRLF-to-LF UTF-16 offset normalization preserves exact native slices across CRLF, CR, CJK, and emoji', () => {
  const raw = '第一行\r\n第二行 🧪 预测：正相关\r\n第三行\r第四行';
  const normalized = raw.replace(/\r\n?/g, '\n');
  const startNorm = normalized.indexOf('🧪 预测：正相关');
  const endNorm = startNorm + '🧪 预测：正相关'.length;

  assert.equal(mapNormalizedOffsetToOriginal(raw, startNorm), raw.indexOf('🧪 预测：正相关'));
  const selected = resolveTextareaCriterionSelection(raw, normalized, startNorm, endNorm);
  assert.ok(selected);
  assert.equal(selected.excerpt, '🧪 预测：正相关');
  assert.equal(raw.slice(selected.start, selected.end), '🧪 预测：正相关');

  const thirdNorm = normalized.indexOf('第三行');
  const thirdSel = resolveTextareaCriterionSelection(raw, normalized, thirdNorm, thirdNorm + '第三行\n第四行'.length);
  assert.equal(thirdSel?.excerpt, '第三行\r第四行');
  assert.equal(resolveTextareaCriterionSelection(raw, 'mutated', 0, 2), null);
  assert.equal(resolveTextareaCriterionSelection(raw, normalized, 3, 3), null);
});

test('verification revision, scope, criterion, branch submission (including Composed View Node origin override), and answer provenance work end-to-end', () => {
  const pair = { src: { type: 'gene', id: 'G' }, dst: { type: 'metabolite', id: 'M' } };
  const now = '2026-11-24T00:00:00Z';
  const makeEvidence = (condition: ResearchCondition, sessionId = 'source-session', itemIds: string[] = []) => {
    const answer = {
      answer_type: 'evidence_bundle',
      dataset_version: 'v1',
      condition,
      pair,
      direct: { status: 'not_found', reason: 'no_direct_edge_for_pair', total: 0, returned: 0, edges: [] },
      confounder: { status: 'not_run' },
      family: { status: 'not_run' },
      narration: '证据不足。',
      caveats: ['未核对原缺口。'],
    };
    return evidenceFromTools(
      [{ name: 'submit_answer', call: JSON.stringify({ answer }), result: JSON.stringify({ ok: true, answer }) }],
      { sessionId, itemIds, turn: 1 },
    ).record!;
  };

  // Revision waits for exact source native end
  const baseRevision: ResearchRevision = {
    version: 1,
    projectId: 'p',
    nodeId: 'origin',
    taskId: 'original-task',
    attemptId: 'original-attempt',
    sessionId: 'source-session',
    requestId: 'original-request',
    at: now,
    verification: { sourceNodeId: 'source', gap: '原跨条件缺口。', statement: '  原判据：预测、反驳和证据不足。\n不得改写。\n' },
  };
  const runningSource: CanvasExecution = {
    version: 1,
    projectId: 'p',
    nodeId: 'origin',
    attemptId: 'original-attempt',
    sessionId: 'source-session',
    requestId: 'original-request',
    startedAt: now,
    delivery: 'accepted',
    observation: 'running',
    task: { taskId: 'original-task', maxCalls: 8, deadlineMs: 60000 },
  };
  assert.match(evaluateResearchRevision(baseRevision, { priorExecution: undefined }).issue!, /身份/);
  assert.match(
    evaluateResearchRevision(baseRevision, { priorExecution: { ...runningSource, taskStatus: { taskId: 'original-task', sessionId: 'source-session', status: 'cancelled' } } }).issue!,
    /停止回合/,
  );
  assert.equal(evaluateResearchRevision(baseRevision, { priorExecution: { ...runningSource, endSeq: 4, observation: 'ended' } }).issue, null);

  // Condition comparison reads structured record only, never prose
  const record = makeEvidence('ln');
  record.provenance.research = {
    protocol: 'investigation.v1',
    taskId: baseRevision.taskId,
    requestId: baseRevision.requestId,
    userMessageId: 'original-user',
    stepId: 'step',
    publicationCallId: 'published-pair',
    inputCallIds: ['read'],
    scopeDigest: 'digest',
    turnSeq: 1,
    publicationCallSeq: 2,
    publicationResultSeq: 3,
  };
  const originalRun: CanvasExecution = {
    ...runningSource,
    userMessageId: 'original-user',
    turn: 1,
    turnSeq: 1,
    endSeq: 4,
    observation: 'completed',
    task: { protocol: 'investigation.v1', taskId: baseRevision.taskId, datasetVersion: 'v1', maxCalls: 8, deadlineMs: 60000 },
  };
  const graph = decodeGraph({
    nodes: [
      { id: 'origin', data: { canvasExecution: originalRun } },
      { id: 'source', data: { evidence: record } },
    ],
    edges: [],
  })!;
  const sameComp: ResearchComposition = { mode: 'pair', ...pair, direction: 'out', condition: 'ln', datasetVersion: 'v1' };
  const crossComp: ResearchComposition = { mode: 'pair', ...pair, direction: 'out', condition: 'nn', datasetVersion: 'v1' };

  assert.equal(createVerificationScope('ln', 'ln'), null);
  const sameScope = createVerificationScope('ln', 'ln', true)!;
  assert.equal(researchRevisionShape({ ...baseRevision, verification: { ...baseRevision.verification!, scope: sameScope } }), true);
  assert.equal(resolveVerificationScopeDisplay(baseRevision, sameComp, graph.nodes)?.semanticBadge, SAME_CONDITION_SEMANTIC_BADGE);
  assert.match(verificationContext(baseRevision, sameComp, graph.nodes, ['source']).issue!, /尚未明确确认/);
  assert.equal(verificationSummary(baseRevision, crossComp, graph.nodes)?.purpose, '跨条件核验');

  // Accepted answer verification provenance + timeline label
  const text = baseRevision.verification!.statement;
  const selectedCriterion = buildImplicitVerificationCriterion(
    { kind: 'public-statement', text, turn: 1, turnSeq: 1, endSeq: 4 },
    text,
    { sourceKey: 'public', text, start: 0 },
    'public',
  )!;
  const scoped: ResearchRevision = {
    ...baseRevision,
    verification: { ...baseRevision.verification!, scope: createVerificationScope('ln', 'nn', true)!, criterion: selectedCriterion },
  };
  const draft = prepareCanvasDraft({
    projectId: 'p',
    requestId: 'branch-1',
    composition: crossComp,
    researchRevision: scoped,
    intent: 'branch',
    sourceNodeIds: ['source'],
    nodes: graph.nodes,
    edges: [],
    now,
    researchGoal: { text: '同一核验目标', maxCalls: 5, deadlineMs: 90000 },
  });
  const branchRun: CanvasExecution = {
    version: 1,
    projectId: 'p',
    nodeId: draft.requestId,
    attemptId: 'branch-run',
    sessionId: 'branch-session',
    requestId: 'branch-rpc',
    userMessageId: 'branch-user',
    endSeq: 8,
    startedAt: now,
    delivery: 'accepted',
    observation: 'completed',
  };
  const answerIdentity = { ...identityForTurn(branchRun, branchRun.sessionId!)!, requestNodeId: draft.requestId };
  const answerRecord = makeEvidence('nn', branchRun.sessionId, [branchRun.userMessageId!]);
  const branchNodes = decodeGraph({
    nodes: [
      { id: draft.requestId, data: { questionDraft: draft, canvasExecution: branchRun, answeredByNodeId: answerIdentity.sourceId } },
      { id: answerIdentity.sourceId, data: { evidence: answerRecord, canvasAnswer: answerIdentity } },
    ],
  })!.nodes;
  const allNodes = [...graph.nodes, ...branchNodes];
  assert.deepEqual(verificationReference(allNodes, 'p', answerIdentity.sourceId, branchNodes[1].data.record!), scoped);
  const expectedSummary = verificationSummary(scoped, crossComp, graph.nodes)!;
  assert.equal(verificationNodeSummary(branchNodes[1], allNodes, 'p')?.label, expectedSummary.label);
  assert.equal(researchNodeIdentity(branchNodes[1], allNodes, 'p').identityLabel, '核验回答');
  assert.equal(collectTimeline(allNodes, Date.now(), 'p').find(entry => entry.id === answerIdentity.sourceId)?.label, expectedSummary.label);
  assert.equal(CONDITION_LABEL.nn, '正常氮');

  // Embedded Composed View Node branch evaluation, prefill & submission with origin override
  const originDraft = prepareCanvasDraft({
    projectId: 'p',
    requestId: 'origin',
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: { text: '原调查', maxCalls: 8, deadlineMs: 60000, protocol: 'investigation.v1' },
    now,
  });
  const artifactId: InvestigationArtifactCandidate['identity'] = {
    protocol: 'investigation.v1',
    taskId: baseRevision.taskId,
    sessionId: baseRevision.sessionId,
    requestId: baseRevision.requestId,
    userMessageId: 'original-user',
    turn: 1,
    turnSeq: 1,
    stepId: 'step:s1',
    startCallId: 's1',
    publicationCallId: 'published-pair',
    publicationCallSeq: 2,
    publicationResultSeq: 3,
    inputCallIds: ['read'],
  };
  const invAnswer = {
    answer_type: 'evidence_bundle',
    dataset_version: 'v1',
    condition: 'ln',
    pair,
    direct: { status: 'not_found', reason: 'no_direct_edge_for_pair', total: 0, returned: 0, edges: [] },
    confounder: { status: 'not_run' },
    family: { status: 'not_run' },
    narration: '公开陈述与配对判读。',
    caveats: [],
  };
  const invArtifact: InvestigationArtifactCandidate = {
    identity: artifactId,
    answer: invAnswer,
    validation: { ok: true },
    scopeDigest: 'digest',
    tools: [],
    publications: [{
      name: 'publish_research_answer',
      callId: 'published-pair',
      call: JSON.stringify({ answer: invAnswer }),
      callSeq: 2,
      resultSeq: 3,
      isError: false,
      result: JSON.stringify({ ok: true, artifact: { publication_call_id: 'published-pair', validation: { ok: true }, answer: invAnswer } }),
    }],
  };
  const invEvidence = evidenceForInvestigation(invArtifact)!;
  const invArtifactNodeId = investigationArtifactId(invArtifact);
  const invGraph = decodeGraph({
    nodes: [
      { id: 'origin', data: { question: originDraft.question, questionDraft: originDraft, canvasExecution: originalRun, researchArtifactIds: [invArtifactNodeId] } },
      {
        id: invArtifactNodeId,
        data: {
          response: invAnswer.narration,
          evidence: invEvidence,
          validation: invEvidence.validation,
          researchArtifact: { ...artifactId, projectId: 'p', requestNodeId: 'origin', attemptId: originalRun.attemptId, sourceId: invArtifactNodeId },
        },
      },
      { id: 'composed-view-card', data: { question: '组合视图' } },
    ],
    edges: [{ id: `${invArtifactNodeId}:request`, source: 'origin', target: invArtifactNodeId, data: {} }],
  })!;
  const publicStatementText = '预测在正常氮条件下该配对效应为正。';
  const originView: CanvasExecutionView = {
    execution: originalRun,
    observation: {
      sessionId: originalRun.sessionId,
      status: 'completed',
      userMessageId: 'original-user',
      turnSeq: 1,
      approvals: [],
      turn: {
        index: 0,
        turn: 1,
        question: originDraft.contextText,
        response: publicStatementText,
        itemIds: [],
        requestId: originalRun.requestId,
        userMessageId: 'original-user',
        startSeq: 1,
        endSeq: 4,
        endReason: 'completed',
        tools: [],
      },
    },
    investigation: {
      state: 'completed',
      issues: [],
      raw: {},
      steps: [{ id: 'step:s1', startCallId: 's1', ordinal: 1, purpose: 'check', dependsOn: [], status: 'published', errors: [] }],
      artifacts: [invArtifact],
      end: { callId: 'end-1', resultSeq: 4, outcome: 'completed', remainingGaps: ['原跨条件缺口。'] },
    },
  };
  const invSource = investigationVerification(originView, { projectId: 'p', selectedId: 'origin', nodes: invGraph.nodes })!;
  assert.ok(invSource);

  const prefill = resolveVerificationPrefill(invSource, {
    text: publicStatementText,
    start: 0,
    end: publicStatementText.length,
    pairNodeId: invArtifactNodeId,
  })!;
  assert.equal(prefill.sourceKey, 'public');

  const branchEval = evaluateVerificationBranch({
    source: invSource,
    pairNodeId: prefill.pairNodeId!,
    condition: 'nn',
    gapValue: '原跨条件缺口。',
    sourceKey: prefill.sourceKey,
    excerpt: prefill.excerpt,
    pickedRange: prefill.pickedRange,
    canMutate: true,
    recoveryBlocked: false,
  });
  assert.equal(branchEval.canSubmit, true);
  assert.equal(branchEval.statement, publicStatementText);

  // Embedded inside Composed View Node: canvas selectedId is 'composed-view-card', NOT 'origin'
  const viewsMap = { [JSON.stringify(['p', 'origin'])]: originView };
  const embeddedSubmit = buildVerificationBranchSubmission({
    state: { source: 'project', projectId: 'p', readOnly: false, presentation: false, switchingProject: false, selectedId: 'composed-view-card', nodes: invGraph.nodes, focusRequest: null },
    views: viewsMap,
    origin: invSource.origin,
    selectedPair: branchEval.selectedPair,
    formValues: { pairNodeId: invArtifactNodeId, condition: 'nn', gap: '原跨条件缺口。' },
    criterion: branchEval.criterion,
    statement: branchEval.statement,
    embeddedInComposedView: true,
    recoveryRequested: false,
    now,
  });
  assert.equal(embeddedSubmit.ok, true);
  if (embeddedSubmit.ok) {
    assert.equal(embeddedSubmit.composerInput.initialGoal, VERIFICATION_GOAL);
    assert.equal(embeddedSubmit.composerInput.researchRevision.verification?.criterion?.kind, 'public-statement');
  }

  // Without Composed View Node override, selecting another card fails closed
  const nonEmbeddedSubmit = buildVerificationBranchSubmission({
    state: { source: 'project', projectId: 'p', readOnly: false, presentation: false, switchingProject: false, selectedId: 'composed-view-card', nodes: invGraph.nodes, focusRequest: null },
    views: viewsMap,
    origin: invSource.origin,
    selectedPair: branchEval.selectedPair,
    formValues: { pairNodeId: invArtifactNodeId, condition: 'nn', gap: '原跨条件缺口。' },
    criterion: branchEval.criterion,
    statement: branchEval.statement,
    embeddedInComposedView: false,
    recoveryRequested: false,
    now,
  });
  assert.equal(nonEmbeddedSubmit.ok, false);

  // Prediction supplement revision builder validates context edges and generates goal + limits
  const predRev = prepareVerificationPredictionRevision({
    request: {
      src: invSource.pairs[0].src,
      dst: invSource.pairs[0].dst,
      sourceCondition: 'ln',
      condition: 'nn',
      datasetVersion: 'v1',
      source: invSource.pairs[0].source,
      gap: '原跨条件缺口。',
    },
    view: originView,
    context: { projectId: 'p', selectedId: 'origin', nodes: invGraph.nodes },
    edges: invGraph.edges,
    originalGoal: originDraft.researchGoal,
    expectedOriginNodeId: 'origin',
    now,
  });
  assert.equal(predRev.ok, true);
  if (predRev.ok) {
    assert.match(predRev.composerInput!.initialGoal, /关联方向预测/);
    assert.deepEqual(predRev.composerInput!.initialLimits, { maxCalls: 8, deadlineMs: 60000 });
  }
});

test('interrupted verification recovery loads bound native logs read-only, verifies exact input, and highlights only proven path edges', async () => {
  const pair = { src: { type: 'gene', id: 'G1' }, dst: { type: 'metabolite', id: 'M1' } };
  const now = '2026-11-24T00:00:00Z';
  const originDraft = prepareCanvasDraft({
    projectId: 'p',
    requestId: 'origin',
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'ds1' },
    researchGoal: { text: '原调查', maxCalls: 8, deadlineMs: 60000, protocol: 'investigation.v1' },
    now,
  });
  const originEvents = buildInvestigationEvents();
  // Replace user/message content with exact originDraft.contextText and bundle answer with valid pair/dataset
  originEvents[2].data.content = [{ type: 'text', text: originDraft.contextText }];
  const pub2Answer = {
    answer_type: 'evidence_bundle',
    dataset_version: 'ds1',
    condition: 'ln',
    pair,
    direct: { status: 'not_found', reason: 'no_direct_edge', total: 0, returned: 0, edges: [] },
    confounder: { status: 'not_run' },
    family: { status: 'not_run' },
    narration: '原证据说明',
    caveats: [],
  };
  const pub2Call = originEvents.find(ev => ev.type === 'tool/call' && ev.data.callId === 'publication-2')!;
  pub2Call.data.arguments = JSON.stringify({ answer: pub2Answer });
  const pub2Res = originEvents.find(ev => ev.type === 'tool/result' && ev.data.message.toolCallId === 'publication-2')!;
  const pub2Payload = JSON.parse(pub2Res.data.message.content[0].text);
  pub2Payload.artifact.answer = pub2Answer;
  pub2Res.data.message.content[0].text = JSON.stringify(pub2Payload);
  const originLog = originEvents.map(ev => JSON.stringify(ev)).join('\n');
  const originEndSeq = originEvents.at(-1)!.seq;

  const originRun: CanvasExecution = {
    version: 1,
    projectId: 'p',
    nodeId: 'origin',
    attemptId: 'origin-att',
    startedAt: now,
    delivery: 'accepted',
    observation: 'completed',
    sessionId: 'session-1',
    requestId: 'request-1',
    userMessageId: 'user-1',
    turn: 1,
    turnSeq: 1,
    endSeq: originEndSeq,
    endReason: 'completed',
    task: { protocol: 'investigation.v1', taskId: 'task-1', datasetVersion: 'ds1', maxCalls: 8, deadlineMs: 60000 },
    taskStatus: { taskId: 'task-1', sessionId: 'session-1', requestId: 'request-1', status: 'finished' },
  };
  const originProjected = (await projectStructuredTurnArtifacts({ execution: originRun, log: originLog, observation: observeExecution(originLog, 'request-1') })).investigation!;
  const pub2Artifact = originProjected.artifacts[1];
  const pub2Evidence = evidenceForInvestigation(pub2Artifact)!;
  const pub2NodeId = investigationArtifactId(pub2Artifact);

  const preNodes = decodeGraph({
    nodes: [
      { id: 'origin', data: { questionDraft: originDraft, canvasExecution: originRun, researchArtifactIds: [pub2NodeId] } },
      {
        id: pub2NodeId,
        data: {
          evidence: pub2Evidence,
          validation: pub2Evidence.validation,
          researchArtifact: { ...pub2Artifact.identity, projectId: 'p', requestNodeId: 'origin', attemptId: originRun.attemptId, sourceId: pub2NodeId },
        },
      },
    ],
    edges: [{ id: `${pub2NodeId}:request`, source: 'origin', target: pub2NodeId, data: {} }],
  })!;

  const legacyRevision: ResearchRevision = {
    version: 1,
    projectId: 'p',
    nodeId: 'origin',
    taskId: 'task-1',
    attemptId: 'origin-att',
    sessionId: 'session-1',
    requestId: 'request-1',
    at: now,
    verification: { sourceNodeId: pub2NodeId, gap: 'Not run', statement: '旧判据文字', scope: createVerificationScope('ln', 'nn', true)! },
  };
  const branchDraft = prepareCanvasDraft({
    projectId: 'p',
    requestId: 'branch-interrupted',
    composition: { mode: 'pair', ...pair, direction: 'out', condition: 'nn', datasetVersion: 'ds1' },
    researchRevision: legacyRevision,
    intent: 'branch',
    sourceNodeIds: [pub2NodeId],
    nodes: preNodes.nodes,
    edges: preNodes.edges,
    now,
    researchGoal: { text: VERIFICATION_GOAL, maxCalls: 5, deadlineMs: 90000 },
  });
  const branchRun: CanvasExecution = {
    version: 1,
    projectId: 'p',
    nodeId: 'branch-interrupted',
    attemptId: 'branch-att',
    startedAt: now,
    delivery: 'accepted',
    observation: 'ended',
    endReason: 'error',
    sessionId: 'branch-sess',
    requestId: 'branch-rpc',
    userMessageId: 'branch-user',
    turn: 1,
    turnSeq: 1,
    endSeq: 3,
    task: { taskId: 'branch-task', datasetVersion: 'ds1', maxCalls: 5, deadlineMs: 90000 },
    taskStatus: { taskId: 'branch-task', sessionId: 'branch-sess', requestId: 'branch-rpc', status: 'no_result' },
  };
  const branchLog = [
    { type: 'session', seq: 0, id: 'branch-sess' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'branch-user', source: { kind: 'user', rpcId: 'branch-rpc' }, content: [{ type: 'text', text: branchDraft.contextText }] } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'error' } } },
  ].map(ev => JSON.stringify(ev)).join('\n');

  const fullGraph = decodeGraph({
    nodes: [
      ...preNodes.nodes,
      { id: 'branch-interrupted', data: { questionDraft: branchDraft, canvasExecution: branchRun } },
    ],
    edges: [
      ...preNodes.edges,
      { id: `branch-interrupted:context:${pub2NodeId}`, source: pub2NodeId, target: 'branch-interrupted', data: { contextOrder: 0 } },
    ],
  })!;
  const canvas = { source: 'project' as const, projectId: 'p', readOnly: false, switchingProject: false, nodes: fullGraph.nodes };

  const sources = verificationSources(canvas, 'branch-interrupted')!;
  assert.equal(sources.investigation?.id, 'origin');
  assert.equal(sources.evidence?.id, pub2NodeId);
  assert.deepEqual(
    verificationPathEdges(canvas, fullGraph.edges, 'branch-interrupted'),
    [`${pub2NodeId}:request`, `branch-interrupted:context:${pub2NodeId}`],
  );
  assert.equal(matchesVerificationVisit({ projectId: 'p', branchId: 'branch-interrupted', targetId: 'origin', source: 'investigation', key: sources.key }, sources), true);

  const target = inspectVerificationRecoveryTarget(canvas, 'branch-interrupted')!;
  assert.ok(target);
  const loadedViews = await loadVerificationRecovery(target, {
    signal: new AbortController().signal,
    isCurrent: () => true,
    onProgress: () => {},
    fetchFn: (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes('/sessions/branch-sess/log')) return new Response('', { status: 404 });
      if (s.includes('/disksessions/branch-sess/log')) return new Response(branchLog, { status: 200 });
      if (s.includes('/sessions/session-1/log')) return new Response(originLog, { status: 200 });
      if (s.includes('/research-tasks/branch-task')) {
        // Restarted host returns unknown -> monotonic reconciliation keeps saved closed no_result
        return new Response(JSON.stringify({ taskId: 'branch-task', sessionId: 'branch-sess', requestId: 'branch-rpc', status: 'unknown' }), { status: 200 });
      }
      if (s.includes('/research-tasks/task-1')) {
        return new Response(JSON.stringify({ taskId: 'task-1', sessionId: 'session-1', requestId: 'request-1', status: 'finished' }), { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch,
  });

  const recovered = resolveVerificationRecovery(canvas, loadedViews, 'branch-interrupted')!;
  assert.ok(recovered);
  assert.equal(recovered.condition, 'nn');
  assert.equal(recovered.gap, 'Not run');
  assert.ok(resolveVerificationRecovery(canvas, loadedViews, 'branch-interrupted', { visit: recovered.visit, originAttemptId: 'origin-att' }));
  assert.equal(resolveVerificationRecovery(canvas, loadedViews, 'branch-interrupted', { visit: recovered.visit, originAttemptId: 'wrong' }), null);
  assert.equal(verificationRecoveryNeedsCriterion(target, fullGraph.nodes, loadedViews[JSON.stringify(['p', 'origin'])]), true);
});

test('evidence navigation resolves whole cards vs exact rows, rejects stale/tampered targets, and never invokes fetch', t => {
  const fetchSpy = t.mock.method(globalThis, 'fetch', () => { throw new Error('navigation must not fetch'); });
  const identity: InvestigationArtifactCandidate['identity'] = {
    protocol: 'investigation.v1',
    taskId: 'task',
    sessionId: 'session',
    requestId: 'rpc',
    userMessageId: 'user',
    turn: 1,
    turnSeq: 4,
    stepId: 'step',
    startCallId: 'start',
    publicationCallId: 'publish',
    publicationCallSeq: 15,
    publicationResultSeq: 16,
    inputCallIds: ['bundle'],
  };
  const answer = { answer_type: 'evidence_bundle', dataset_version: 'ds-example', condition: 'ln', confounder: { status: 'not_run', reason: 'recorded gap' } };
  const artifact: InvestigationArtifactCandidate = {
    identity,
    answer,
    validation: { ok: true },
    scopeDigest: 'scope',
    tools: [],
    publications: [{
      name: 'publish_research_answer',
      callId: 'publish',
      call: JSON.stringify({ answer }),
      callSeq: 15,
      resultSeq: 16,
      isError: false,
      result: JSON.stringify({ ok: true, artifact: { publication_call_id: 'publish', validation: { ok: true }, answer } }),
    }],
  };
  const execution: CanvasExecution = {
    version: 1,
    projectId: 'canvas',
    nodeId: 'request',
    attemptId: 'attempt',
    startedAt: 'today',
    delivery: 'accepted',
    observation: 'completed',
    sessionId: 'session',
    requestId: 'rpc',
    userMessageId: 'user',
    turn: 1,
    turnSeq: 4,
    task: { protocol: 'investigation.v1', taskId: 'task', datasetVersion: 'ds-example', maxCalls: 4, deadlineMs: 20000 },
  };
  const evidence = evidenceForInvestigation(artifact)!;
  const nodeId = investigationArtifactId(artifact);
  const draft = prepareCanvasDraft({
    projectId: 'canvas',
    requestId: 'request',
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'ds-example' },
    now: 'today',
  });
  const nodes: WorkbenchNode[] = decodeGraph({
    nodes: [
      { id: 'request', data: { questionDraft: draft, canvasExecution: execution } },
      { id: nodeId, data: { evidence, validation: evidence.validation, researchArtifact: { ...identity, projectId: 'canvas', requestNodeId: 'request', attemptId: 'attempt', sourceId: nodeId } } },
    ],
    edges: [],
  })!.nodes;
  const investigation: ResearchInvestigationProjection = { state: 'completed', artifacts: [artifact], steps: [], issues: [], raw: {} };
  const view: CanvasExecutionView = { execution, investigation };
  const context = { projectId: 'canvas', selectedId: 'request', nodes };

  const inspected = inspectStructuredResearchNode({
    node: nodes[0],
    nodes,
    projectId: 'canvas',
    selectedId: 'request',
    views: { [JSON.stringify(['canvas', 'request'])]: view },
    reconciliationIssuesCount: 0,
  })!;
  const savedTarget = inspected.recordTargets.get('publish')!;
  const confounderLocator = inspected.preview!.locators!.find(item => item.target.kind === 'evidence-row')!;

  assert.equal(resolveResearchRecord(savedTarget, execution, view, context).ok, true);
  assert.equal(resolveResearchRecord({ owner: { projectId: 'canvas', requestNodeId: 'request', attemptId: 'attempt' }, artifact }, execution, view, context).ok, true);
  assert.equal(resolveResearchRecordSession(execution, view, context).ok, true);
  assert.equal(resolveCurrentResearchLocator(confounderLocator, view, context).ok, true);

  // Read error still allows whole-card navigation & return to origin, while blocking exact-row verification
  const unreadableView = { ...view, readError: 'unreadable' };
  assert.equal(resolveResearchRecord(savedTarget, execution, unreadableView, context).ok, true);
  assert.equal(resolveResearchLocatorOrigin(confounderLocator, unreadableView, context).ok, true);
  assert.equal(resolveCurrentResearchLocator(confounderLocator, unreadableView, context).ok, false);

  // Tampered evidence content is rejected by exact locator
  const tamperedContext = {
    ...context,
    nodes: nodes.map(item => (item.id === nodeId
      ? { ...item, data: { ...item.data, record: { ...evidence, provenance: { ...evidence.provenance, analysisId: 'changed' } } } }
      : item)),
  };
  const rejected = resolveCurrentResearchLocator(confounderLocator, view, tamperedContext);
  assert.ok(!rejected.ok && rejected.reason === 'record_mismatch');

  // Record-side navigation requires target node selected; switching project fails closed
  const locatedContext = { ...context, selectedId: nodeId };
  assert.equal(resolveCurrentResearchLocator(confounderLocator, view, locatedContext, 'record').ok, true);
  assert.equal(resolveCurrentResearchLocator(confounderLocator, view, context, 'record').ok, false);
  useWorkbench.setState(locatedContext);
  assert.equal(resolveCurrentResearchLocator(confounderLocator, view, { ...locatedContext, projectId: 'other' }, 'record').ok, false);
  assert.equal(fetchSpy.mock.callCount(), 0);
});
