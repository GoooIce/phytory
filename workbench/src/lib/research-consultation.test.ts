import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConsultationReceipt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { projectResearchConsultation } from './research-consultation.ts';

function scenario() {
  const receipt: ConsultationReceipt = { ok: true, protocol: 'research-consultation.v1', kind: 'research-consultation-receipt.v1',
    binding: { taskId: 'attempt', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1, publicationCallId: 'finish' },
    result: { summary: '先明确衡水品种选择的目标与限制。', limitations: ['本轮未检索数据库或网络。'],
      nextSteps: [{ kind: 'consultation', label: '补充条件', goal: '明确种植条件和目标。' }] },
    validation: { schema: 'consultation-control-validation.v1', ok: true } };
  const execution: CanvasExecution = { version: 1, projectId: 'project', nodeId: 'request', attemptId: 'attempt', startedAt: 'today',
    delivery: 'accepted', observation: 'completed', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1,
    task: { taskId: 'attempt', protocol: 'research-consultation.v1', maxCalls: 12, deadlineMs: 180000 } };
  const events: Record<string, any>[] = [
    { type: 'session', id: 'session' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'user', source: { kind: 'user', rpcId: 'rpc' }, content: [{ type: 'text', text: '解释选中的研究目标' }] } },
    { type: 'tool/call', seq: 3, data: { callId: 'finish', name: 'finish_consultation', arguments: JSON.stringify({ result: receipt.result }) } },
    { type: 'tool/result', seq: 4, data: { message: { toolCallId: 'finish', source: { kind: 'tool', callId: 'finish' }, isError: false,
      content: [{ type: 'text', text: JSON.stringify(receipt) }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const project = (overrides: { log?: string; readError?: string; orphaned?: boolean } = {}) => projectResearchConsultation({
    execution, log: events.map(event => JSON.stringify(event)).join('\n'), ...overrides,
  });
  const changeReceipt = (edit: (value: Record<string, any>) => void) => {
    const value = JSON.parse(events[4].data.message.content[0].text);
    edit(value);
    events[4].data.message.content[0].text = JSON.stringify(value);
  };
  return { receipt, execution, events, project, changeReceipt };
}

function assertUnknown(projection: ReturnType<typeof projectResearchConsultation>) {
  assert.equal(projection.state, 'unknown');
  assert.equal(projection.receipt, undefined);
  assert.ok(projection.issues.length);
}

test('only the exact completed native consultation exposes its receipt and prompt', () => {
  const { project, receipt } = scenario();
  assert.deepEqual(project(), { state: 'completed', issues: [], promptText: '解释选中的研究目标', receipt });
});

test('a receipt waits for completion even if the cached execution says completed', () => {
  const { project, events } = scenario();
  events.pop();
  assert.equal(project().state, 'running');
  assert.equal(project().receipt, undefined);
});

test('no log is unobserved, but read failure and orphaning are unknown', () => {
  const { project } = scenario();
  assert.deepEqual(project({ log: '' }), { state: 'unobserved', issues: [] });
  assertUnknown(project({ log: '', readError: '读取失败' }));
  assertUnknown(project({ orphaned: true }));
  assertUnknown(project({ readError: '读取失败' }));
});

test('receipt binding mismatches fail closed for every native identity', () => {
  for (const key of ['taskId', 'sessionId', 'requestId', 'userMessageId', 'turn', 'turnSeq', 'publicationCallId']) {
    const { project, changeReceipt } = scenario();
    changeReceipt(value => { value.binding[key] = typeof value.binding[key] === 'number' ? 9 : 'foreign'; });
    assertUnknown(project());
  }
});

test('header, turn, request and native user mismatches fail closed', () => {
  const edits = [
    (events: Record<string, any>[]) => { events[0].id = 'foreign'; },
    (events: Record<string, any>[]) => { events[1].data.turn = 2; },
    (events: Record<string, any>[]) => { events[1].seq = 0; },
    (events: Record<string, any>[]) => { events[2].data.id = 'foreign'; },
    (events: Record<string, any>[]) => { events[2].data.source.rpcId = 'foreign'; },
    (events: Record<string, any>[]) => { events[5].data.turn = 2; },
    (events: Record<string, any>[]) => { events[4].data.turn = 2; },
  ];
  for (const edit of edits) {
    const { project, events } = scenario();
    edit(events);
    assertUnknown(project());
  }
});

test('strict result schema and exact submitted value are both required', () => {
  const edits = [
    (value: Record<string, any>) => { value.result.summary = ' '; },
    (value: Record<string, any>) => { value.result.evidence = {}; },
    (value: Record<string, any>) => { value.result.nextSteps[0].kind = 'execute'; },
    (value: Record<string, any>) => { value.result.summary = 'Different but structurally valid'; },
    (value: Record<string, any>) => { value.validation.ok = false; },
    (value: Record<string, any>) => { value.binding.extra = 'unknown'; },
  ];
  for (const edit of edits) {
    const { project, changeReceipt } = scenario();
    changeReceipt(edit);
    assertUnknown(project());
  }
  const { events, project, receipt } = scenario();
  events[3].data.arguments = JSON.stringify({ result: { nextSteps: receipt.result.nextSteps, limitations: receipt.result.limitations, summary: receipt.result.summary } });
  assert.equal(project().state, 'completed', 'object key order is not a value mismatch');
  events[3].data.arguments = JSON.stringify({ result: receipt.result, extra: true });
  assertUnknown(project());
});

test('tool results require a unique matching tool call, source and monotonic sequence', () => {
  const edits = [
    (events: Record<string, any>[]) => { events[4].data.message.toolCallId = 'foreign'; },
    (events: Record<string, any>[]) => { events[4].data.message.source.callId = 'foreign'; },
    (events: Record<string, any>[]) => { events[4].data.message.source.kind = 'model'; },
    (events: Record<string, any>[]) => { events[4].seq = 3; },
    (events: Record<string, any>[]) => { events[4].seq = 2; },
    (events: Record<string, any>[]) => { events.splice(4, 0, { ...structuredClone(events[3]), seq: 3.5 }); },
    (events: Record<string, any>[]) => { const result = structuredClone(events[4]); result.seq = 5; events.splice(5, 0, result); events.at(-1)!.seq = 6; },
  ];
  for (const edit of edits) {
    const { events, project } = scenario();
    edit(events);
    assertUnknown(project());
  }
});

test('late tool records before or after native completion invalidate publication', () => {
  for (const afterEnd of [false, true]) {
    const { events, project } = scenario();
    const call = { type: 'tool/call', seq: afterEnd ? 6 : 5, data: { callId: 'late', name: 'ask_user_question', arguments: '{}' } };
    if (afterEnd) events.push(call);
    else { events.at(-1)!.seq = 6; events.splice(5, 0, call); }
    assertUnknown(project());
  }
});

test('a second publication or duplicate native call id cannot create a consultation', () => {
  for (const afterSuccess of [false, true]) {
    const { events, project } = scenario();
    const duplicate = structuredClone(events[3]);
    duplicate.seq = afterSuccess ? 5 : 4;
    if (afterSuccess) duplicate.data.callId = 'second-finish';
    events.splice(afterSuccess ? 5 : 4, 0, duplicate);
    events.forEach((event, index) => { if (index > 0) event.seq = index; });
    assertUnknown(project());
  }
});

test('a pending earlier tool result prevents completion even with a final receipt', () => {
  const { events, project } = scenario();
  events.splice(3, 0, { type: 'tool/call', seq: 3, data: { callId: 'pending-question', name: 'ask_user_question', arguments: '{}' } });
  events.forEach((event, index) => { if (index > 0) event.seq = index; });
  assertUnknown(project());
});

test('unauthorized tools cannot hide behind a valid final receipt', () => {
  const { events, project } = scenario();
  events[3].data.name = 'query_edges';
  assertUnknown(project());
});

test('cancelled, exhausted and aborted turns never expose a successful-looking receipt', () => {
  for (const status of ['cancelled', 'exhausted'] as const) {
    const { execution, project } = scenario();
    execution.taskStatus = { taskId: 'attempt', sessionId: 'session', requestId: 'rpc', status };
    assert.equal(project().state, status);
    assert.equal(project().receipt, undefined);
    assertUnknown(project({ readError: '读回失败' }));
  }
  const { events, project } = scenario();
  events[5].data.reason.kind = 'aborted';
  assertUnknown(project());
});

test('torn success, corrupt middle records and missing results remain unknown', () => {
  const { events, project } = scenario();
  assertUnknown(project({ log: events.map(event => JSON.stringify(event)).join('\n') + '\n{"type":' }));
  assertUnknown(project({ log: events.map(event => JSON.stringify(event)).join('\n') + '\n{"type":\n' }));
  assertUnknown(project({ log: events.map(event => JSON.stringify(event)).join('\n').replace('"seq":3', 'broken') }));
  events.splice(4, 1);
  assertUnknown(project());
});

test('native clarification is allowed before submission without promoting its prose', () => {
  const { events, project } = scenario();
  for (const event of events.slice(3)) event.seq += 2;
  events.splice(3, 0,
    { type: 'tool/call', seq: 3, data: { callId: 'question', name: 'ask_user_question', arguments: '{"question":"种植条件？"}' } },
    { type: 'tool/result', seq: 4, data: { message: { toolCallId: 'question', source: { kind: 'tool', callId: 'question' }, isError: false,
      content: [{ type: 'text', text: '用户补充的普通文字，不是回执' }] } } });
  assert.equal(project().state, 'completed');
});

test('failed finish or model prose cannot substitute for a validated receipt', () => {
  for (const isError of [true, false]) {
    const { events, project } = scenario();
    events[4].data.message.isError = isError;
    events[4].data.message.content[0].text = isError ? '失败' : JSON.stringify({ ok: false, error: 'INVALID_RESULT' });
    assertUnknown(project());
  }
  const { events, project } = scenario();
  events[4].data.message.content[0].text = '研究咨询已完成';
  assertUnknown(project());
});

test('a completed native receipt survives loss of process-local task status; unknown status alone proves nothing', () => {
  for (const status of ['unknown', 'disposed'] as const) {
    const { execution, project, events } = scenario();
    execution.taskStatus = { taskId: 'attempt', sessionId: 'session', requestId: 'rpc', status };
    assert.equal(project().state, 'completed', 'native completed turn and exact receipt are durable authority');
    events.pop();
    assertUnknown(project());
  }
  const { execution, project } = scenario();
  execution.taskStatus = { taskId: 'foreign', sessionId: 'session', requestId: 'rpc', status: 'finished' };
  assertUnknown(project());
});
