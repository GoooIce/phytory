import assert from 'node:assert/strict';
import test from 'node:test';
import { useWorkbench } from '../store.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import {
  answerCanvasApproval,
  answerCanvasQuestion,
  canvasApprovalCard,
  canvasExecutionReading,
  canvasQuestionCard,
  clearSessionCarryBlock,
  dispatchCanvasRequest,
  executionKey,
  getCanvasTurnSnapshot,
  getSessionCarryBlock,
  journalCanvasExecution,
  listCanvasExecutions,
  refreshCanvasExecution,
  setSessionCarryBlock,
  startBranchSendQueue,
  useBranchSendState,
  useCanvasExecutions,
} from './canvas-turn/index.ts';
import { isCitable } from './evidence/record.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { evidenceForTurn, parseSessionJsonl } from './session-turns.ts';
import { createInMemoryTurnLifecycleEnv } from './thought-turn-test-adapters.ts';

const AT = '2026-11-01T00:00:00Z';
const SAMPLE_ANSWER = {
  answer_type: 'tool_result',
  tool: 'dataset_overview',
  dataset_version: 'dataset-frozen',
  data: { dataset_version: 'dataset-frozen', entity_types: 6 },
  provenance: { fixture: true },
};

function makeJsonl(events: ReadonlyArray<Record<string, unknown>>): string {
  return events.map(e => JSON.stringify(e)).join('\n');
}

async function flushRefresh(projectId: string, nodeId: string): Promise<void> {
  for (let i = 0; i < 50 && canvasExecutionReading(projectId, nodeId); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await refreshCanvasExecution(projectId, nodeId);
}

function makeStructuredNodeAndDraft(projectId: string, nodeId: string) {
  const draft = prepareCanvasDraft({
    requestId: nodeId,
    projectId,
    composition: {
      mode: 'entity',
      src: { type: 'gene', id: 'GENE-A' },
      condition: 'ln',
      direction: 'both',
      datasetVersion: 'dataset-frozen',
    },
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    now: AT,
    source: { hypothesisId: 'hyp-a', revision: 4, condition: 'ln', datasetVersion: 'dataset-frozen' },
  });
  const node = decodeGraph({
    nodes: [{ id: nodeId, position: { x: 20, y: 30 }, data: { question: draft.question, questionDraft: draft } }],
    edges: [],
  })!.nodes[0];
  return { draft, node };
}

// ===========================================================================
// 1. Regression: Waiting-key eviction bug (executionKey JSON vs `${pid}:` prefix)
// ===========================================================================

test('regression: startBranchSendQueue evicts stale waiting views keyed by JSON executionKey for active project without touching other projects', () => {
  startBranchSendQueue();
  const activeProjectId = 'proj-evict-active';
  const otherProjectId = 'proj-evict-other';
  const staleActiveKey = executionKey(activeProjectId, 'reverted-node');
  const errorActiveKey = executionKey(activeProjectId, 'errored-node');
  const otherWaitingKey = executionKey(otherProjectId, 'still-waiting-elsewhere');

  // Seed stale waiting state directly into useBranchSendState (simulating reverted/deleted node absent from `pending`).
  useBranchSendState.setState({
    views: {
      ...useBranchSendState.getState().views,
      [staleActiveKey]: { state: 'waiting' },
      [errorActiveKey]: { state: 'error', error: 'retain error state' },
      [otherWaitingKey]: { state: 'waiting' },
    },
  });

  // Trigger workbench observation on activeProjectId where `reverted-node` is gone / no longer waiting.
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: activeProjectId,
    projectName: 'Eviction Regression',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: decodeGraph({
      nodes: [{ id: 'unrelated-node', data: { kind: 'thought', question: 'still here' } }],
      edges: [],
    })!.nodes,
    edges: [],
    history: emptyHistory(),
  });

  const views = useBranchSendState.getState().views;
  assert.equal(views[staleActiveKey], undefined, 'stale waiting view for active project MUST be evicted');
  assert.deepEqual(views[errorActiveKey], { state: 'error', error: 'retain error state' }, 'error views must not be evicted as waiting');
  assert.deepEqual(views[otherWaitingKey], { state: 'waiting' }, 'waiting views belonging to another project must remain intact');

  // Clean up test keys
  useBranchSendState.setState(state => {
    const next = { ...state.views };
    delete next[errorActiveKey];
    delete next[otherWaitingKey];
    return { views: next };
  });
});

// ===========================================================================
// 2. Unified reactive turn-state snapshot stability & (projectId, nodeId) isolation
// ===========================================================================

test('unified getCanvasTurnSnapshot is referentially stable for React 19 useSyncExternalStore and isolates per-(projectId, nodeId)', () => {
  const projA = 'proj-snap-a';
  const projB = 'proj-snap-b';
  const nodeId = 'shared-node-id';

  const snapEmpty1 = getCanvasTurnSnapshot(projA, nodeId);
  const snapEmpty2 = getCanvasTurnSnapshot(projA, nodeId);
  assert.strictEqual(snapEmpty1, snapEmpty2, 'empty snapshots must be referentially identical');

  setSessionCarryBlock(nodeId, {
    reasonCode: 'preset-mismatch',
    reason: '模式不一致',
    carryParentId: 'p1',
    canFallbackToOutputCitation: true,
  }, projA);

  const snapA1 = getCanvasTurnSnapshot(projA, nodeId);
  const snapA2 = getCanvasTurnSnapshot(projA, nodeId);
  assert.strictEqual(snapA1, snapA2, 'cached non-empty snapshots must be referentially identical across reads');
  assert.equal(snapA1.carryBlock?.reasonCode, 'preset-mismatch');
  assert.equal(getCanvasTurnSnapshot(projB, nodeId).carryBlock, null, 'project B must not observe project A carry block');
  assert.equal(getSessionCarryBlock(nodeId, projA)?.reasonCode, 'preset-mismatch');
  assert.equal(getSessionCarryBlock(nodeId, projB), null);

  clearSessionCarryBlock(nodeId, projA);
  assert.equal(getCanvasTurnSnapshot(projA, nodeId).carryBlock, null);
});

// ===========================================================================
// 3. Synchronous receipt journal durability & redaction (from canvas-execution-store.test.ts)
// ===========================================================================

const sampleReceipt: CanvasExecution = {
  version: 1,
  projectId: 'project-a',
  nodeId: 'question-a',
  attemptId: 'attempt-a',
  startedAt: AT,
  delivery: 'submitting',
  observation: 'unobserved',
  sessionId: 'session-a',
  requestId: 'request-a',
  userMessageId: 'message-a',
  turnSeq: 4,
};

test('receipt journal recovers exact identities with uncertain in-flight delivery, strips secrets/diagnostics, and ignores retired legacy key', t => {
  const values = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  journalCanvasExecution({
    ...sampleReceipt,
    error: 'prompt and provider secret',
    endReason: 'arbitrary host text',
    prompt: 'full private question',
    credentials: 'secret',
  } as CanvasExecution);
  assert.deepEqual(listCanvasExecutions(), [{ ...sampleReceipt, delivery: 'unknown' }]);
  assert.equal(values.size, 1);
  assert.ok(values.has('phytory.canvas-executions.v1'));
  assert.doesNotMatch(values.values().next().value!, /private|secret|arbitrary|prompt|credentials/);

  // Legacy genieyumi.canvas-executions.v1 key is retired and must not be read.
  values.clear();
  values.set('genieyumi.canvas-executions.v1', JSON.stringify([{ ...sampleReceipt }]));
  assert.deepEqual(listCanvasExecutions(), []);
});

test('journal updates one attempt without merging owners, and storage failure throws synchronously leaving index intact', t => {
  let raw: string | null = null;
  let fail = false;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => raw,
      setItem: (_key: string, value: string) => {
        if (fail) throw new Error('storage unavailable');
        raw = value;
      },
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  journalCanvasExecution(sampleReceipt);
  journalCanvasExecution({ ...sampleReceipt, projectId: 'project-b', sessionId: 'session-b' });
  journalCanvasExecution({ ...sampleReceipt, delivery: 'accepted', observation: 'completed', endSeq: 17 });
  assert.deepEqual(listCanvasExecutions(), [
    { ...sampleReceipt, delivery: 'accepted', observation: 'completed', endSeq: 17 },
    { ...sampleReceipt, projectId: 'project-b', sessionId: 'session-b', delivery: 'unknown' },
  ]);
  const saved = raw;
  fail = true;
  assert.throws(() => journalCanvasExecution({ ...sampleReceipt, attemptId: 'new-attempt' }), /storage unavailable/);
  assert.equal(raw, saved, 'failed receipt write leaves the recoverable index intact');
});

test('private task options and invalid association intents never leak into or survive receipt journal reload', t => {
  let raw: string | null = null;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => raw,
      setItem: (_key: string, value: string) => { raw = value; },
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  journalCanvasExecution({
    ...sampleReceipt,
    task: {
      taskId: 'task',
      protocol: 'investigation.v1',
      maxCalls: 12,
      deadlineMs: 180000,
      goal: 'private research goal',
    } as CanvasExecution['task'],
    error: 'sensitive diagnostic',
    associationIntent: {
      version: 1,
      projectName: 'Captured origin',
      state: 'pending',
      error: 'private diagnostic',
      prompt: 'private question',
    } as CanvasExecution['associationIntent'],
  });
  assert.deepEqual(listCanvasExecutions()[0].task, { taskId: 'task', protocol: 'investigation.v1', maxCalls: 12, deadlineMs: 180000 });
  assert.deepEqual(listCanvasExecutions()[0].associationIntent, { version: 1, projectName: 'Captured origin', state: 'pending' });
  assert.doesNotMatch(raw!, /private|"goal"|diagnostic|prompt|error/);

  journalCanvasExecution({ ...sampleReceipt, associationIntent: { version: 1, projectName: 'Captured origin', state: 'recorded' } });
  assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'recorded');

  const good = raw;
  for (const associationIntent of [
    null,
    [],
    { version: 2, projectName: 'p', state: 'pending' },
    { version: 1, projectName: '', state: 'pending' },
    { version: 1, projectName: 'p', state: ['pending'] },
  ]) {
    raw = JSON.stringify([{ ...sampleReceipt, associationIntent }]);
    assert.throws(() => listCanvasExecutions(), /无效记录/);
    assert.throws(() => journalCanvasExecution({ ...sampleReceipt, associationIntent } as CanvasExecution), /回执无效/);
  }
  raw = good;
  journalCanvasExecution({ ...sampleReceipt, projectId: 'legacy' });
  assert.equal(listCanvasExecutions()[1].associationIntent, undefined, 'historical receipts acquire no repair authorization');
});

// ===========================================================================
// 4. Runtime Host Approval behavioral flows (from canvas-approval.test.ts)
// ===========================================================================

test('Runtime Host Approval: submitted decision persists across vanished pending until exact durable ACK, permits explicit retry on re-presentation, and rejects mismatched actions', async t => {
  const projectId = 'proj-approval-flow';
  const nodeId = 'q-approval';
  const sessionId = 'sess-appr-1';
  const requestId = 'rpc-appr-1';
  const { draft, node } = makeStructuredNodeAndDraft(projectId, nodeId);

  const runningApprovalLog = makeJsonl([
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u-appr', source: { kind: 'user', rpcId: requestId }, content: 'Q' } },
    { type: 'tool/call', seq: 4, data: { callId: 'call-1', name: 'write_file', arguments: '{"path":"report.txt","content":"fixture"}' } },
    { type: 'approval/asked', seq: 5, data: { id: 'audit-1', callId: 'call-1', toolName: 'write_file', reason: 'Write a report', arguments: '{"path":"report.txt","content":"fixture"}' } },
  ]);

  let failFirstAnswer = false;
  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => sessionId,
      resolveRpcId: () => requestId,
      sessionLogs: { [sessionId]: runningApprovalLog },
      onAnswerApproval: async () => {
        if (failFirstAnswer) {
          failFirstAnswer = false;
          throw new Error('transport lost');
        }
      },
    },
    graph: { projectId, nodes: [node], edges: [] },
  });
  t.after(async () => {
    env.host.setSessionLog(sessionId, [
      runningApprovalLog,
      JSON.stringify({ type: 'turn/end', seq: 99, data: { turn: 1, reason: { kind: 'completed' } } }),
    ].join('\n'));
    await flushRefresh(projectId, nodeId);
  });

  await dispatchCanvasRequest(nodeId, draft.contextText, draft, undefined, { ports: env.ports });
  await flushRefresh(projectId, nodeId);

  const pendingInteraction = {
    key: 'native-1',
    kind: 'approval',
    sessionId,
    toolName: 'write_file',
    callId: 'call-1',
    reason: 'Write a report',
    answerable: true,
  };
  env.host.emitSnapshot(sessionId, {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: pendingInteraction,
  });

  const viewKey = executionKey(projectId, nodeId);
  const initialCard = canvasApprovalCard(useCanvasExecutions.getState().views[viewKey])!;
  assert.equal(initialCard.answerable, true);
  assert.equal(initialCard.toolName, 'write_file');
  assert.equal(initialCard.arguments, '{"path":"report.txt","content":"fixture"}');

  // 1) Submit rejection, then drop native pending — retained decision must stay visible & non-answerable until exact ACK
  await answerCanvasApproval(projectId, nodeId, 'native-1', 'audit-1', 'rejected');
  env.host.emitSnapshot(sessionId, { openState: 'open', running: true, removed: false, error: null, interaction: null });

  const waitingView = useCanvasExecutions.getState().views[viewKey]!;
  const waitingCard = canvasApprovalCard(waitingView)!;
  assert.equal(waitingCard.decision, 'rejected');
  assert.equal(waitingCard.answerable, false);
  assert.equal(waitingCard.arguments, '{"path":"report.txt","content":"fixture"}');

  // Mismatched ACKs must NOT retire the retained decision
  const baseAck = { ...waitingView.observation!, approvals: [{ ...waitingView.observation!.approvals[0], outcome: 'rejected' }] };
  for (const mismatch of [
    { ...baseAck, sessionId: 'other' },
    { ...baseAck, turn: { ...baseAck.turn!, requestId: 'other' } },
    { ...baseAck, userMessageId: 'other' },
    ...[{ id: 'other' }, { callId: 'other' }, { outcome: 'allowed-once' }].map(patch => ({
      ...baseAck,
      approvals: [{ ...baseAck.approvals[0], ...patch }],
    })),
  ]) {
    assert.equal(canvasApprovalCard({ ...waitingView, observation: mismatch })?.decision, 'rejected');
  }

  // Re-presentation under a new native key (`native-2`) reconciles to failed & retryable
  env.host.emitSnapshot(sessionId, {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: { ...pendingInteraction, key: 'native-2' },
  });
  await flushRefresh(projectId, nodeId);
  const retryView = useCanvasExecutions.getState().views[viewKey]!;
  const retryCard = canvasApprovalCard(retryView)!;
  assert.equal(retryCard.key, 'native-2');
  assert.equal(retryCard.state, 'failed');
  assert.equal(retryCard.answerable, true);
  assert.equal(canvasApprovalCard({ ...retryView, readError: 'Disconnected' })!.answerable, false);

  // Retained failed decision cannot authorize a different action reusing the same presentation key
  for (const patch of [{ sessionId: 'other' }, { callId: 'other' }, { toolName: 'other' }, { kind: 'unknown' }, { answerable: false }]) {
    const mutated = {
      ...retryView,
      host: { ...retryView.host!, interaction: { ...retryView.host!.interaction!, ...patch } },
    };
    assert.equal(canvasApprovalCard(mutated)!.answerable, false);
  }

  // Explicit retry under `native-2` succeeds and durable ACK retires the card even if stale native pending stays
  await answerCanvasApproval(projectId, nodeId, 'native-2', 'audit-1', 'rejected');
  assert.equal(env.host.approvalCalls.length, 2);

  env.host.setSessionLog(sessionId, [
    runningApprovalLog,
    JSON.stringify({ type: 'approval/decided', seq: 6, data: { id: 'audit-1', callId: 'call-1', toolName: 'write_file', outcome: 'rejected' } }),
    JSON.stringify({ type: 'turn/end', seq: 7, data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\n'));
  await flushRefresh(projectId, nodeId);
  const ackedView = useCanvasExecutions.getState().views[viewKey]!;
  assert.equal(canvasApprovalCard(ackedView), null);
  assert.equal(
    canvasApprovalCard({ ...ackedView, host: { ...ackedView.host!, interaction: pendingInteraction } }),
    null,
    'stale native presentation cannot keep an acknowledged approval alive',
  );
});

// ===========================================================================
// 5. Native ask_user_question behavioral flows (from canvas-question.test.ts)
// ===========================================================================

test('Native ask_user_question: enforces exact log ownership, validates scope/length/option rules locally, supports explicit skip & multi-turn callIds, and reconciles strict tool/result ACKs', async t => {
  const projectId = 'proj-question-flow';
  const nodeId = 'q-clarify';
  const sessionId = 'sess-q-1';
  const requestId = 'rpc-q-1';
  const { draft, node } = makeStructuredNodeAndDraft(projectId, nodeId);

  const q1 = [{ id: 'condition', question: '选择哪种条件？', options: [{ label: 'ln' }, { label: 'nn' }] }];
  const baseHeader = [
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u-q', source: { kind: 'user', rpcId: requestId }, content: 'Q' } },
  ];
  const q1Call = { type: 'tool/call', seq: 4, data: { callId: 'c1', name: 'ask_user_question', arguments: JSON.stringify({ questions: q1 }) } };

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => sessionId,
      resolveRpcId: () => requestId,
      sessionLogs: { [sessionId]: makeJsonl([...baseHeader, q1Call]) },
    },
    graph: { projectId, nodes: [node], edges: [] },
  });
  t.after(async () => {
    env.host.setSessionLog(sessionId, makeJsonl([
      ...baseHeader,
      { type: 'turn/end', seq: 99, data: { turn: 1, reason: { kind: 'completed' } } },
    ]));
    await flushRefresh(projectId, nodeId);
  });

  await dispatchCanvasRequest(nodeId, draft.contextText, draft, undefined, { ports: env.ports });
  await flushRefresh(projectId, nodeId);

  const openQ1 = {
    key: 'question:sess-q-1:c1',
    kind: 'question',
    sessionId,
    callId: 'c1',
    toolName: null,
    reason: null,
    answerable: true,
    questions: q1,
    questionState: 'open',
  };
  env.host.emitSnapshot(sessionId, { openState: 'open', running: true, removed: false, error: null, interaction: openQ1 });

  const viewKey = executionKey(projectId, nodeId);
  const view1 = useCanvasExecutions.getState().views[viewKey]!;
  assert.equal(canvasQuestionCard(view1)?.answerable, true);

  // Mismatched presentation/view fields make card non-answerable
  for (const patch of [{ sessionId: 'other' }, { callId: 'other' }, { kind: 'plan-review' }, { answerable: false }, { questionState: 'continued' }]) {
    const changed = { ...view1, host: { ...view1.host!, interaction: { ...view1.host!.interaction!, ...patch } } };
    assert.equal(canvasQuestionCard(changed)?.answerable ?? false, false);
  }
  for (const patch of [{ log: '' }, { readError: 'disconnected' }, { observation: undefined }, { execution: { ...view1.execution, requestId: 'other' } }, { orphaned: true }]) {
    assert.equal(canvasQuestionCard({ ...view1, ...patch })?.answerable ?? false, false);
  }

  // Malformed / invalid answers fail locally before reaching observer
  for (const badAnswers of [
    [],
    [{ id: 'wrong', selected: [] }],
    [{ id: 'condition', selected: ['invented'] }],
    [{ id: 'condition', selected: ['ln', 'nn'] }],
    [{ id: 'condition', selected: ['ln', 'ln'] }],
  ]) {
    await assert.rejects(answerCanvasQuestion(projectId, nodeId, 'question:sess-q-1:c1', badAnswers));
  }
  await assert.rejects(answerCanvasQuestion(projectId, nodeId, 'stale-key', [{ id: 'condition', selected: ['ln'] }]));
  assert.equal(env.host.approvalCalls.length, 0, 'invalid local answers must never reach observer');

  // Scope-confirm custom text and explanation-choice > 1000 chars fail locally
  const scopeQs = [{ id: 'scope-confirm:proposal', question: '核对范围', options: [{ label: '确认此范围' }, { label: '停止并修改' }] }];
  const choiceQs = [{ id: 'explanation-choice:proposal', question: '选择解释', options: [{ label: '关注调整稳健' }] }];
  env.host.setSessionLog(sessionId, makeJsonl([
    ...baseHeader,
    { type: 'tool/call', seq: 4, data: { callId: 'c-scope', name: 'ask_user_question', arguments: JSON.stringify({ questions: scopeQs }) } },
  ]));
  await flushRefresh(projectId, nodeId);
  env.host.emitSnapshot(sessionId, {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: { ...openQ1, key: 'k-scope', callId: 'c-scope', questions: scopeQs },
  });
  await assert.rejects(
    answerCanvasQuestion(projectId, nodeId, 'k-scope', [{ id: 'scope-confirm:proposal', selected: ['确认此范围'], custom: '改变范围' }]),
    /范围/,
  );

  env.host.setSessionLog(sessionId, makeJsonl([
    ...baseHeader,
    { type: 'tool/call', seq: 4, data: { callId: 'c-choice', name: 'ask_user_question', arguments: JSON.stringify({ questions: choiceQs }) } },
  ]));
  await flushRefresh(projectId, nodeId);
  env.host.emitSnapshot(sessionId, {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: { ...openQ1, key: 'k-choice', callId: 'c-choice', questions: choiceQs },
  });
  await assert.rejects(
    answerCanvasQuestion(projectId, nodeId, 'k-choice', [{ id: 'explanation-choice:proposal', selected: ['关注调整稳健'], custom: '理'.repeat(1001) }]),
    /无效|内容/,
  );
  assert.equal(env.host.approvalCalls.length, 0);

  // Restore round 1 (`c1`), submit explicit skip (`selected: []`) — allowed!
  env.host.setSessionLog(sessionId, makeJsonl([...baseHeader, q1Call]));
  await flushRefresh(projectId, nodeId);
  env.host.emitSnapshot(sessionId, { openState: 'open', running: true, removed: false, error: null, interaction: openQ1 });
  await answerCanvasQuestion(projectId, nodeId, 'question:sess-q-1:c1', [{ id: 'condition', selected: [] }]);
  assert.equal(env.host.approvalCalls.length, 1);
  // Already-replied callId is immediately non-answerable
  assert.equal(canvasQuestionCard(useCanvasExecutions.getState().views[viewKey])?.answerable, false);

  // Result for another callId keeps reply unrecorded (`submitted`), while missing `isError: false` marks `unknown`
  const otherResult = {
    type: 'tool/result',
    seq: 5,
    data: { message: { toolCallId: 'other', source: { kind: 'tool', callId: 'other' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'condition', selected: [] }] }) }] } },
  };
  env.host.setSessionLog(sessionId, makeJsonl([...baseHeader, q1Call, otherResult]));
  await flushRefresh(projectId, nodeId);
  assert.equal(useCanvasExecutions.getState().views[viewKey]?.execution.questionReply?.state, 'submitted');

  const missingIsErrorResult = {
    type: 'tool/result',
    seq: 5,
    data: { message: { toolCallId: 'c1', source: { kind: 'tool', callId: 'c1' }, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'condition', selected: [] }] }) }] } },
  };
  env.host.setSessionLog(sessionId, makeJsonl([...baseHeader, q1Call, missingIsErrorResult]));
  await flushRefresh(projectId, nodeId);
  assert.equal(useCanvasExecutions.getState().views[viewKey]?.execution.questionReply?.state, 'unknown');

  // Exact valid native tool/result reconciles round 1 to `recorded`, then round 2 (`c2`) is answerable on the same session!
  const q1Result = {
    type: 'tool/result',
    seq: 5,
    data: { message: { toolCallId: 'c1', source: { kind: 'tool', callId: 'c1' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'condition', selected: [] }] }) }] } },
  };
  const q2 = [{ id: 'depth', question: '第 2 轮：是否同时验证边界？', options: [{ label: '是' }, { label: '否' }] }];
  const q2Call = { type: 'tool/call', seq: 6, data: { callId: 'c2', name: 'ask_user_question', arguments: JSON.stringify({ questions: q2 }) } };
  env.host.setSessionLog(sessionId, makeJsonl([...baseHeader, q1Call, q1Result, q2Call]));
  env.host.emitSnapshot(sessionId, {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: { ...openQ1, key: 'question:sess-q-1:c2', callId: 'c2', questions: q2 },
  });
  await flushRefresh(projectId, nodeId);
  assert.equal(useCanvasExecutions.getState().views[viewKey]?.execution.questionReplies?.[0]?.state, 'recorded');
  assert.equal(canvasQuestionCard(useCanvasExecutions.getState().views[viewKey])?.answerable, true);

  await answerCanvasQuestion(projectId, nodeId, 'question:sess-q-1:c2', [{ id: 'depth', selected: ['是'] }]);
  const q2Result = {
    type: 'tool/result',
    seq: 7,
    data: { message: { toolCallId: 'c2', source: { kind: 'tool', callId: 'c2' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'depth', selected: ['是'] }] }) }] } },
  };
  env.host.setSessionLog(sessionId, makeJsonl([
    ...baseHeader,
    q1Call,
    q1Result,
    q2Call,
    q2Result,
    { type: 'turn/end', seq: 8, data: { turn: 1, reason: { kind: 'completed' } } },
  ]));
  env.host.emitSnapshot(sessionId, { openState: 'open', running: false, removed: false, error: null, interaction: null });
  await flushRefresh(projectId, nodeId);

  const finalView = useCanvasExecutions.getState().views[viewKey]!;
  assert.deepEqual(finalView.execution.questionReplies?.map(r => r.state), ['recorded', 'recorded']);
  // Vanished native presentation keeps historical question readable without an answer channel
  const recordedCard = canvasQuestionCard(finalView)!;
  assert.equal(recordedCard.questions[0].question, '第 2 轮：是否同时验证边界？');
  assert.equal(recordedCard.answerable, false);
  await assert.rejects(answerCanvasQuestion(projectId, nodeId, recordedCard.key, [{ id: 'depth', selected: ['是'] }]));
});

// ===========================================================================
// 6. Structured answer projection, validation & immutability (from canvas-answer.test.ts)
// ===========================================================================

test('structured projection: clarification prose cannot supply evidence, validated records stay immutable across reload & later logs, and streaming live answers finalize from durable log', async () => {
  const projectId = 'proj-answer-proj';
  const nodeId = 'question-a';
  const sessionId = 'session-ans-a';
  const requestId = 'rpc-ans-a';
  const { draft, node } = makeStructuredNodeAndDraft(projectId, nodeId);

  // Add a future unknown field to verify lossless graph encoding/decoding across projection
  const rawEnvelope = {
    version: 8,
    unknown: ['keep'],
    state: {
      eventLog: [{ seq: 12 }],
      nodes: [{ ...node, futureNode: true, data: { ...node.data, futureData: { keep: 7 } } }],
      edges: [],
    },
  };
  const decoded = decodeGraph(rawEnvelope)!;

  // Start running turn with empty response (admission without output waits)
  const runningEmptyLog = makeJsonl([
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'user-a', source: { kind: 'user', rpcId: requestId }, content: 'Identical question' } },
  ]);

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => sessionId,
      resolveRpcId: () => requestId,
      sessionLogs: { [sessionId]: runningEmptyLog },
    },
    graph: { projectId, nodes: decoded.nodes, edges: [] },
  });

  await dispatchCanvasRequest(nodeId, draft.contextText, draft, undefined, { ports: env.ports });
  await refreshCanvasExecution(projectId, nodeId);
  assert.equal(env.graph.getProjectGraph(projectId)!.nodes.length, 1, 'admission without output waits before projecting answer card');

  // Conflicting transient live attempts fail closed; single matching attempt streams into one answer card
  const liveA = { sessionId, turn: 1, step: 1, attemptId: 'att-1', text: '首段原文' };
  env.host.emitSnapshot(sessionId, {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: null,
    liveAnswers: [liveA, { ...liveA, attemptId: 'att-2', text: '冲突尝试' }],
  });
  await refreshCanvasExecution(projectId, nodeId);
  assert.equal(env.graph.getProjectGraph(projectId)!.nodes.length, 1, 'ambiguous live attempts must fail closed');

  env.host.emitSnapshot(sessionId, {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: null,
    liveAnswers: [liveA],
  });
  await refreshCanvasExecution(projectId, nodeId);
  const streamedGraph = env.graph.getProjectGraph(projectId)!;
  assert.equal(streamedGraph.nodes.length, 2);
  const answerId = streamedGraph.nodes.find(n => n.id === nodeId)!.data.answeredByNodeId!;
  const streamedCard = streamedGraph.nodes.find(n => n.id === answerId)!;
  const initialPos = { ...streamedCard.position };
  assert.equal(streamedCard.data.response, '首段原文');
  assert.equal(streamedCard.data.canvasAnswerLive, true);
  assert.equal(streamedCard.data.record, null);

  // Prose or ask_user_question echoing JSON answer stays non-citable
  const proseLog = makeJsonl([
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'user-a', source: { kind: 'user', rpcId: requestId }, content: 'Identical question' } },
    { type: 'tool/call', seq: 4, data: { callId: 'q-call', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 's', question: '继续？' }] }) } },
    { type: 'tool/result', seq: 5, data: { message: { source: { callId: 'q-call' }, content: JSON.stringify({ answers: [{ id: 's', selected: [], custom: JSON.stringify({ ok: true, answer: SAMPLE_ANSWER }) }] }) } } },
    { type: 'assistant/message', seq: 6, data: { message: { id: 'a1', content: JSON.stringify({ ok: true, answer: SAMPLE_ANSWER }) } } },
  ]);
  env.host.setSessionLog(sessionId, proseLog);
  await refreshCanvasExecution(projectId, nodeId);
  const afterProse = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === answerId)!;
  assert.equal(afterProse.data.record, null);
  assert.equal(isCitable(afterProse.data.record ?? undefined), false);

  // Failed validation stays non-citable, then repaired attempt validates cleanly and keeps card position
  const failedCall = { type: 'tool/call', seq: 7, data: { callId: 'sub-fail', name: 'submit_answer', arguments: { answer: SAMPLE_ANSWER } } };
  const failedRes = { type: 'tool/result', seq: 8, data: { message: { source: { callId: 'sub-fail' }, content: JSON.stringify({ ok: false, errors: [{ code: 'GROUNDING', message: 'Not grounded' }] }) } } };
  env.host.setSessionLog(sessionId, makeJsonl([
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'user-a', source: { kind: 'user', rpcId: requestId }, content: 'Identical question' } },
    failedCall,
    failedRes,
  ]));
  await refreshCanvasExecution(projectId, nodeId);
  const afterFail = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === answerId)!;
  assert.equal(afterFail.data.validationRecord?.state, 'failed');
  assert.equal(afterFail.data.record, null);

  // Stale empty read cannot erase recorded validation failure
  env.host.setSessionLog(sessionId, runningEmptyLog);
  await refreshCanvasExecution(projectId, nodeId);
  assert.equal(env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === answerId)!.data.validationRecord?.state, 'failed');

  // Repaired validated turn finalizes from durable log and preserves initial placement
  const completedLog = makeJsonl([
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'user-a', source: { kind: 'user', rpcId: requestId }, content: 'Identical question' } },
    failedCall,
    failedRes,
    { type: 'tool/call', seq: 9, data: { callId: 'sub-ok', name: 'submit_answer', arguments: { answer: SAMPLE_ANSWER } } },
    { type: 'tool/result', seq: 10, data: { message: { source: { callId: 'sub-ok' }, content: JSON.stringify({ ok: true, answer: SAMPLE_ANSWER }) } } },
    { type: 'assistant/message', seq: 11, data: { message: { id: 'a2', content: '首段原文\n最终原文' } } },
    { type: 'turn/end', seq: 12, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  env.host.setSessionLog(sessionId, completedLog);
  await refreshCanvasExecution(projectId, nodeId);

  const completedGraph = env.graph.getProjectGraph(projectId)!;
  const finalizedCard = completedGraph.nodes.find(n => n.id === answerId)!;
  assert.equal(finalizedCard.data.response, '首段原文\n最终原文');
  assert.equal(finalizedCard.data.canvasAnswerLive, false);
  assert.equal(finalizedCard.data.validationRecord?.state, 'repaired');
  assert.equal(finalizedCard.data.record?.validation?.attempts.length, 2);
  assert.equal(finalizedCard.data.record?.datasetVersion, 'dataset-frozen');
  assert.equal(finalizedCard.data.record?.provenance.sessionId, sessionId);
  assert.deepEqual(finalizedCard.position, initialPos, 'live updates and finalization must never move card position');

  // Reload preserves unknown fields and accepted record stays immutable on later reads
  const encoded = encodeGraph(completedGraph, decoded);
  const reloaded = decodeGraph(encoded)!;
  assert.deepEqual(encoded.unknown, ['keep']);
  assert.deepEqual(reloaded.graphRecord.eventLog, [{ seq: 12 }]);
  assert.equal(reloaded.rawNodes.get(nodeId)!.futureNode, true);
  assert.deepEqual((reloaded.rawNodes.get(nodeId)!.data as Record<string, unknown>).futureData, { keep: 7 });

  const mutatedLog = makeJsonl([
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'user-a', source: { kind: 'user', rpcId: requestId }, content: 'Identical question' } },
    { type: 'tool/call', seq: 4, data: { callId: 'sub-ok', name: 'submit_answer', arguments: { answer: { ...SAMPLE_ANSWER, data: { ...SAMPLE_ANSWER.data, entity_types: 999 } } } } },
    { type: 'tool/result', seq: 5, data: { message: { source: { callId: 'sub-ok' }, content: JSON.stringify({ ok: true, answer: { ...SAMPLE_ANSWER, data: { ...SAMPLE_ANSWER.data, entity_types: 999 } } }) } } },
    { type: 'assistant/message', seq: 6, data: { message: { id: 'a3', content: 'Later text cannot rewrite accepted evidence' } } },
    { type: 'turn/end', seq: 7, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  env.host.setSessionLog(sessionId, mutatedLog);
  await refreshCanvasExecution(projectId, nodeId);
  const afterRepeat = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === answerId)!;
  assert.equal(afterRepeat.data.record?.payload.data.entity_types, 6, 'accepted evidence must never be overwritten');
  assert.equal(afterRepeat.data.response, '首段原文\n最终原文');
});

test('structured projection reuses an earlier session import only by exact userMessageId provenance and never resurrects a deleted answer', async () => {
  const projectId = 'proj-import-reuse';
  const nodeId = 'question-reuse';
  const sessionId = 'session-reuse';
  const requestId = 'rpc-reuse';
  const { draft, node } = makeStructuredNodeAndDraft(projectId, nodeId);

  const completedLog = makeJsonl([
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'user-reuse', source: { kind: 'user', rpcId: requestId }, content: 'Identical question' } },
    { type: 'assistant/message', seq: 4, data: { message: { id: 'a-reuse', content: 'Fresh response' } } },
    { type: 'tool/call', seq: 5, data: { callId: 'sub-reuse', name: 'submit_answer', arguments: { answer: SAMPLE_ANSWER } } },
    { type: 'tool/result', seq: 6, data: { message: { source: { callId: 'sub-reuse' }, content: JSON.stringify({ ok: true, answer: SAMPLE_ANSWER }) } } },
    { type: 'turn/end', seq: 7, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  const parsedTurn = parseSessionJsonl(completedLog).turns[0]!;
  const record = evidenceForTurn(parsedTurn, sessionId).record!;

  const preNodes = decodeGraph({
    nodes: [
      { id: 'same-index-wrong-message', position: { x: 400, y: 400 }, data: {
        question: draft.question, response: 'Unrelated', evidence: { ...record, provenance: { ...record.provenance, itemIds: ['another-user'] } },
        importSessionId: sessionId, importTurnIndex: 0, importTurn: 1,
      } },
      { id: 'imported-first', position: { x: 500, y: 600 }, data: {
        question: draft.question, response: 'Saved imported answer', evidence: record,
        importSessionId: sessionId, importTurnIndex: 9, importTurn: 1,
      } },
    ],
    edges: [],
  })!.nodes;

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => sessionId,
      resolveRpcId: () => requestId,
      sessionLogs: { [sessionId]: completedLog },
    },
    graph: { projectId, nodes: [node, ...preNodes], edges: [] },
  });

  await dispatchCanvasRequest(nodeId, draft.contextText, draft, undefined, { ports: env.ports });
  await refreshCanvasExecution(projectId, nodeId);

  const after = env.graph.getProjectGraph(projectId)!;
  assert.equal(after.nodes.length, 3, 'exact matching imported node must be reused without duplicating');
  assert.equal(after.nodes.find(n => n.id === nodeId)!.data.answeredByNodeId, 'imported-first');
  const reused = after.nodes.find(n => n.id === 'imported-first')!;
  assert.equal(reused.data.response, 'Saved imported answer');
  assert.deepEqual(reused.position, { x: 500, y: 600 });

  // Deleting the attached answer must never resurrect it on subsequent refresh
  env.graph.setProjectGraph(projectId, {
    ...after,
    nodes: after.nodes.filter(n => n.id !== 'imported-first'),
    edges: [],
  });
  await refreshCanvasExecution(projectId, nodeId);
  assert.equal(env.graph.getProjectGraph(projectId)!.nodes.some(n => n.id === 'imported-first'), false);
  assert.equal(env.graph.getProjectGraph(projectId)!.nodes.length, 2);
});
