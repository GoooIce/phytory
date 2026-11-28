import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { projectResearchInvestigation } from './research-investigation.ts';

const scope = { version: 1, dataset_version: 'ds1', root: { type: 'gene', id: 'G1', label: 'Gene 1' },
  condition: 'ln', direction: 'out', edge_type: 'assoc', max_edges: 5, min_n_eff: 1, pair_reads: 1 };
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)])) : value;
const digest = createHash('sha256').update(JSON.stringify(canonical(scope))).digest('hex');
const question = { timeout: -1, questions: [{ id: 'scope-confirm:proposal', header: '确认调查范围', question: '确认 G1 ln 范围？', multi_select: false,
  options: [{ label: '确认此范围', description: '继续' }, { label: '停止并修改', description: '停止' }] }] };
const answer1 = { answer_type: 'entity_relations', narration: 'first', relations: [] };
const answer2 = { answer_type: 'evidence_bundle', narration: 'second', direct: { status: 'not_found' } };
const execution = { sessionId: 'session-1', requestId: 'request-1', userMessageId: 'user-1', turn: 1, turnSeq: 1,
  task: { taskId: 'task-1' }, taskStatus: { taskId: 'task-1', sessionId: 'session-1', requestId: 'request-1', status: 'active' } };
function fixture() {
  const events: Array<Record<string, any>> = [];
  const add = (type: string, data: unknown) => events.push({ type, seq: events.length, data });
  add('session', undefined); events[0].id = 'session-1';
  add('turn/start', { turn: 1 });
  add('user/message', { id: 'user-1', source: { kind: 'user', rpcId: 'request-1' }, content: [{ type: 'text', text: 'goal' }] });
  const pair = (callId: string, name: string, args: unknown, value: unknown, isError = false) => {
    add('tool/call', { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) });
    add('tool/result', { turn: 1, step: 1, message: { source: { kind: 'tool', callId }, toolCallId: callId, isError,
      content: [{ type: 'text', text: isError ? String(value) : JSON.stringify(value) }] } });
  };
  pair('version', 'dataset_versions', {}, { dataset_version: 'ds1' });
  pair('search', 'search_entities', { entity_type: 'gene', query: 'G1', limit: 5 }, { dataset_version: 'ds1', type: 'gene', query: 'G1', truncated: false, items: [{ type: 'gene', id: 'G1', label: 'Gene 1' }] });
  pair('proposal', 'propose_research_scope', { scope }, { ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', proposal_call_id: 'proposal', scope, scope_digest: digest, question });
  pair('confirm', 'ask_user_question', question, { answers: [{ id: 'scope-confirm:proposal', selected: ['确认此范围'] }] });
  const start = (id: string, ordinal: number, purpose: string, depends_on: string[]) => pair(id, 'start_research_step', { purpose, depends_on },
    { ok: true, task_id: 'task-1', request_id: 'request-1', step_id: `step:${id}`, start_call_id: id, ordinal, purpose, depends_on, status: 'running', errors: [] });
  const publish = (id: string, step: string, ids: string[], answer: object) => pair(id, 'publish_research_answer', { answer }, { ok: true, artifact: {
    protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', session_id: 'session-1', user_message_id: 'user-1', turn: 1, turn_seq: 1,
    step_id: `step:${step}`, publication_call_id: id, input_call_ids: ids, scope_digest: digest, answer, validation: { ok: true } } });
  start('start-1', 1, 'first', []);
  pair('edges', 'query_edges', { src_id: 'G1', condition: 'ln' }, { dataset_version: 'ds1', edges: [] });
  publish('publication-1', 'start-1', ['edges'], answer1);
  start('start-2', 2, 'second', ['step:start-1']);
  pair('bundle', 'evidence_bundle', { src_id: 'G1', dst_id: 'M1', condition: 'ln' }, { dataset_version: 'ds1', direct: { status: 'not_found' } });
  publish('publication-2', 'start-2', ['bundle'], answer2);
  pair('end', 'end_research', { outcome: 'completed', remaining_gaps: ['Not run'] }, { ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome: 'completed', artifact_count: 2, remaining_gaps: ['Not run'] });
  add('turn/end', { turn: 1, reason: { kind: 'completed' } });
  return events;
}
const view = (events: Array<Record<string, any>>) => ({ execution, log: events.map(event => JSON.stringify(event)).join('\n') });

test('two native publications remain separate step-bound artifact candidates', async () => {
  const projection = await projectResearchInvestigation(view(fixture()));
  assert.equal(projection.state, 'completed');
  assert.equal(projection.artifacts.length, 2);
  assert.deepEqual(projection.artifacts.map(item => item.answer), [answer1, answer2]);
  assert.deepEqual(projection.artifacts.map(item => item.identity.inputCallIds), [['edges'], ['bundle']]);
  assert.deepEqual(projection.artifacts.map(item => item.tools.map(tool => tool.name)), [['query_edges'], ['evidence_bundle']]);
  assert.deepEqual(projection.steps[1].dependsOn, ['step:start-1']);
  assert.deepEqual(projection.end?.remainingGaps, ['Not run']);
});

test('foreign, cross-step, altered answer, digest and duplicate records never become artifacts', async () => {
  const change = (events: Array<Record<string, any>>, callId: string, edit: (value: Record<string, any>) => void) => {
    const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === callId)!;
    const payload = JSON.parse(result.data.message.content[0].text); edit(payload); result.data.message.content[0].text = JSON.stringify(payload);
  };
  const cases: Array<(events: Array<Record<string, any>>) => void> = [
    events => change(events, 'publication-2', value => { value.artifact.input_call_ids = ['edges']; }),
    events => change(events, 'publication-2', value => { value.artifact.answer.narration = 'rewritten'; }),
    events => change(events, 'publication-2', value => { value.artifact.task_id = 'foreign'; }),
    events => change(events, 'publication-2', value => { value.artifact.scope_digest = '0'.repeat(64); }),
    events => change(events, 'publication-2', value => { value.artifact.validation.ok = false; }),
    events => { const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'publication-2')!; result.data.message.source.callId = 'foreign'; },
    events => { const call = events.find(event => event.type === 'tool/call' && event.data.callId === 'publication-2')!; call.data.callId = 'publication-1'; },
    events => { events.find(event => event.type === 'user/message')!.data.source.rpcId = 'other'; },
  ];
  for (const mutate of cases) {
    const events = fixture(); mutate(events);
    const result = await projectResearchInvestigation(view(events));
    assert.equal(result.state, 'unknown'); assert.equal(result.artifacts.length, 0);
  }
});

test('a prior independently verified publication survives a torn later result and cancellation', async () => {
  const events = fixture();
  const second = events.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === 'publication-2');
  const projection = await projectResearchInvestigation({ ...view(events.slice(0, second)), log: `${view(events.slice(0, second)).log}\n{"type":` });
  assert.equal(projection.state, 'unknown');
  assert.deepEqual(projection.artifacts.map(item => item.identity.publicationCallId), ['publication-1']);
  const firstOnly = events.slice(0, events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'start-2'));
  const cancelled = await projectResearchInvestigation({ ...view(firstOnly), execution: { ...execution, taskStatus: { ...execution.taskStatus, status: 'cancelled' } } });
  assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.artifacts.length, 1);
});

test('native turn completion alone is not protocol completion and unconfirmed scope cannot yield an artifact', async () => {
  const events = fixture();
  const endCall = events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'end');
  const noEnd = [...events.slice(0, endCall), { type: 'turn/end', seq: events[endCall].seq, data: { turn: 1, reason: { kind: 'completed' } } }];
  const observed = await projectResearchInvestigation(view(noEnd));
  assert.equal(observed.state, 'unknown'); assert.equal(observed.artifacts.length, 2);
  for (const selected of [[], ['停止并修改']]) {
    const bad = fixture();
    const result = bad.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'confirm')!;
    result.data.message.content[0].text = JSON.stringify({ answers: [{ id: 'scope-confirm:proposal', selected }] });
    const projection = await projectResearchInvestigation(view(bad));
    assert.equal(projection.state, 'unknown'); assert.equal(projection.artifacts.length, 0);
  }
});

test('scientific data outside an open confirmed step cannot be attributed', async () => {
  const bad = fixture();
  const call = bad.find(event => event.type === 'tool/call' && event.data.callId === 'edges')!;
  const result = bad.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'edges')!;
  const before = bad.findIndex(event => event.type === 'tool/call' && event.data.callId === 'confirm');
  bad.splice(bad.indexOf(result), 1); bad.splice(bad.indexOf(call), 1);
  bad.splice(before, 0, call, result); bad.forEach((event, index) => { event.seq = index; });
  const projection = await projectResearchInvestigation(view(bad));
  assert.equal(projection.state, 'unknown'); assert.equal(projection.artifacts.length, 0);
});

test('native no-result ending before a scope proposal is observable without implying scientific absence', async () => {
  const events = fixture().slice(0, 3);
  events.push({ type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } });
  const result = await projectResearchInvestigation({ ...view(events), execution: { ...execution, taskStatus: { ...execution.taskStatus, status: 'no_result' } } });
  assert.equal(result.state, 'unknown');
  assert.equal(result.artifacts.length, 0);
  assert.ok(result.issues.length > 0);
});

test('a successful scientific call outside any open step invalidates attribution', async () => {
  const events = fixture();
  const boundary = events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'start-2');
  events.splice(boundary, 0,
    { type: 'tool/call', data: { turn: 1, callId: 'stray', name: 'query_edges', arguments: '{}' } },
    { type: 'tool/result', data: { turn: 1, message: { source: { callId: 'stray' }, toolCallId: 'stray', content: [{ type: 'text', text: '{}' }] } } });
  events.forEach((event, index) => { event.seq = index; });
  const projection = await projectResearchInvestigation(view(events));
  assert.equal(projection.state, 'unknown'); assert.equal(projection.artifacts.length, 0);
});

test('an explicit native no-result control before scope confirmation ends honestly', async () => {
  const events = fixture().slice(0, 3);
  events.push({ type: 'tool/call', seq: 3, data: { turn: 1, callId: 'end-early', name: 'end_research', arguments: JSON.stringify({ outcome: 'no_result', remaining_gaps: ['No match'] }) } });
  events.push({ type: 'tool/result', seq: 4, data: { turn: 1, message: { source: { callId: 'end-early' }, toolCallId: 'end-early', content: [{ type: 'text', text: JSON.stringify({ ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome: 'no_result', artifact_count: 0, remaining_gaps: ['No match'] }) }] } } });
  events.push({ type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } });
  const result = await projectResearchInvestigation(view(events));
  assert.equal(result.state, 'no_result'); assert.equal(result.artifacts.length, 0);
  assert.deepEqual(result.end?.remainingGaps, ['No match']);
});

test('unsupported end and failed data stay visible as control status without producing a refutation', async () => {
  const events = fixture().slice(0, 3);
  events.push({ type: 'tool/call', seq: 3, data: { turn: 1, callId: 'end-unsupported', name: 'end_research', arguments: JSON.stringify({ outcome: 'unsupported', remaining_gaps: ['No supported read'] }) } });
  events.push({ type: 'tool/result', seq: 4, data: { turn: 1, message: { source: { callId: 'end-unsupported' }, toolCallId: 'end-unsupported', content: [{ type: 'text', text: JSON.stringify({ ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome: 'unsupported', artifact_count: 0, remaining_gaps: ['No supported read'] }) }] } } });
  events.push({ type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } });
  const result = await projectResearchInvestigation(view(events));
  assert.equal(result.state, 'unsupported'); assert.equal(result.artifacts.length, 0);
  assert.deepEqual(result.end?.remainingGaps, ['No supported read']);
});

test('stale receipt, changed native question, extra reply text and duplicate result cannot grant scope', async () => {
  const cases: Array<(events: Array<Record<string, any>>) => void> = [
    events => { events[0].id = 'another-session'; },
    events => { const call = events.find(event => event.type === 'tool/call' && event.data.callId === 'confirm')!; const args = JSON.parse(call.data.arguments); args.questions[0].question = '确认？'; call.data.arguments = JSON.stringify(args); },
    events => { const event = events.find(item => item.type === 'tool/result' && item.data.message.toolCallId === 'confirm')!; const value = JSON.parse(event.data.message.content[0].text); value.answers[0].custom = 'anything'; event.data.message.content[0].text = JSON.stringify(value); },
    events => { const at = events.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === 'confirm'); events.splice(at + 1, 0, structuredClone(events[at])); events.forEach((event, index) => { event.seq = index; }); },
  ];
  for (const mutate of cases) {
    const events = fixture(); mutate(events);
    const projection = await projectResearchInvestigation(view(events));
    assert.notEqual(projection.state, 'completed'); assert.equal(projection.artifacts.length, 0);
  }
  const stale = await projectResearchInvestigation({ ...view(fixture()), execution: { ...execution, taskStatus: { ...execution.taskStatus, requestId: 'old-request' } } });
  assert.equal(stale.state, 'unknown'); assert.equal(stale.artifacts.length, 0);
});

test('exhaustion after a validated product preserves the product and its stop reason', async () => {
  const events = fixture();
  const firstOnly = events.slice(0, events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'start-2'));
  const projection = await projectResearchInvestigation({ ...view(firstOnly), execution: { ...execution, taskStatus: { ...execution.taskStatus, status: 'exhausted', reason: 'tool-call budget exhausted' } } });
  assert.equal(projection.state, 'exhausted'); assert.equal(projection.artifacts.length, 1);
  assert.ok(projection.issues.includes('tool-call budget exhausted'));
});

test('a failed scientific call leaves its step failed when the native task ends without a result', async () => {
  const events = fixture();
  const publish = events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'publication-1');
  const prefix = events.slice(0, publish);
  const failed = prefix.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'edges')!;
  failed.data.message.isError = true; failed.data.message.content = [{ type: 'text', text: 'read failed' }];
  const seq = prefix.length;
  prefix.push({ type: 'tool/call', seq, data: { turn: 1, callId: 'end-failed', name: 'end_research', arguments: JSON.stringify({ outcome: 'no_result', remaining_gaps: ['Read failed'] }) } });
  prefix.push({ type: 'tool/result', seq: seq + 1, data: { turn: 1, message: { source: { callId: 'end-failed' }, toolCallId: 'end-failed', content: [{ type: 'text', text: JSON.stringify({ ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome: 'no_result', artifact_count: 0, remaining_gaps: ['Read failed'] }) }] } } });
  prefix.push({ type: 'turn/end', seq: seq + 2, data: { turn: 1, reason: { kind: 'completed' } } });
  const projection = await projectResearchInvestigation(view(prefix));
  assert.equal(projection.state, 'no_result'); assert.equal(projection.steps[0].status, 'failed');
  assert.equal(projection.artifacts.length, 0);
});

test('host reporting a terminal state without a native end control remains unknown', async () => {
  const events = fixture();
  const noEnd = events.slice(0, events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'end'));
  const result = await projectResearchInvestigation({ ...view(noEnd), execution: { ...execution, taskStatus: { ...execution.taskStatus, status: 'finished' } } });
  assert.equal(result.state, 'unknown'); assert.equal(result.artifacts.length, 2);
});

test('each artifact carries only its own exact native publication attempts, including failed repair and success', async () => {
  const events = fixture();
  const at = events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'publication-1');
  const failedCall = '{"answer":{"answer_type":"entity_relations","narration":"invalid first"}}';
  const failedResult = '{"ok":false,"errors":[{"code":"NOT_GROUNDED","message":"try again"}]}';
  events.splice(at, 0,
    { type: 'tool/call', data: { turn: 1, callId: 'publication-failed', name: 'publish_research_answer', arguments: failedCall } },
    { type: 'tool/result', data: { turn: 1, message: { source: { callId: 'publication-failed' }, toolCallId: 'publication-failed', content: [{ type: 'text', text: failedResult }] } } },
    { type: 'tool/call', data: { turn: 1, callId: 'publication-error', name: 'publish_research_answer', arguments: '{"answer":{}}' } },
    { type: 'tool/result', data: { turn: 1, message: { source: { callId: 'publication-error' }, toolCallId: 'publication-error', isError: true, content: [{ type: 'text', text: 'Error: native failure' }] } } });
  events.forEach((event, index) => { event.seq = index; });
  const projection = await projectResearchInvestigation(view(events));
  assert.equal(projection.state, 'completed');
  const [first, second] = projection.artifacts;
  assert.deepEqual(first.publications.map(item => item.callId), ['publication-failed', 'publication-error', 'publication-1']);
  assert.deepEqual(second.publications.map(item => item.callId), ['publication-2']);
  assert.deepEqual(first.publications.map(item => item.isError), [false, true, false]);
  assert.equal(first.publications[0].call, failedCall); assert.equal(first.publications[0].result, failedResult);
  assert.equal(first.publications[1].result, 'Error: native failure');
  assert.equal(first.publications[2].result, events.find(item => item.type === 'tool/result' && item.data.message.toolCallId === 'publication-1')!.data.message.content[0].text);
  for (const item of [...first.publications, ...second.publications]) {
    assert.equal(item.name, 'publish_research_answer');
    assert.equal(item.callSeq, events.find(event => event.type === 'tool/call' && event.data.callId === item.callId)!.seq);
    assert.equal(item.resultSeq, events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === item.callId)!.seq);
  }
});

test('a successful publication cannot hide an earlier unpaired attempt in the same step', async () => {
  const events = fixture();
  const at = events.findIndex(event => event.type === 'tool/call' && event.data.callId === 'publication-1');
  events.splice(at, 0, { type: 'tool/call', data: { turn: 1, callId: 'attempt-unpaired', name: 'publish_research_answer', arguments: '{"answer":{}}' } });
  events.forEach((event, index) => { event.seq = index; });
  const projection = await projectResearchInvestigation(view(events));
  assert.equal(projection.state, 'unknown'); assert.equal(projection.artifacts.length, 0);
});

test('end outcomes enforce artifact counts and cannot complete with an open step', async () => {
  const makeEnd = (prefix: Array<Record<string, any>>, outcome: string, artifactCount: number) => {
    const seq = prefix.length;
    const args = { outcome, remaining_gaps: ['gap'] };
    return [...prefix,
      { type: 'tool/call', seq, data: { turn: 1, callId: 'end-check', name: 'end_research', arguments: JSON.stringify(args) } },
      { type: 'tool/result', seq: seq + 1, data: { turn: 1, message: { source: { callId: 'end-check' }, toolCallId: 'end-check', content: [{ type: 'text', text: JSON.stringify({ ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome, artifact_count: artifactCount, remaining_gaps: ['gap'] }) }] } } },
      { type: 'turn/end', seq: seq + 2, data: { turn: 1, reason: { kind: 'completed' } } }];
  };
  const base = fixture();
  const index = (id: string) => base.findIndex(event => event.type === 'tool/call' && event.data.callId === id);
  const oneProduct = base.slice(0, index('start-2'));
  const openStep = base.slice(0, index('bundle'));
  const noProduct = base.slice(0, index('publication-1'));
  const cases = [
    makeEnd(openStep, 'completed', 1),
    makeEnd(noProduct, 'partial', 0),
    makeEnd(base.slice(0, 3), 'partial', 0),
    makeEnd(oneProduct, 'no_result', 1),
    makeEnd(noProduct, 'completed', 0),
  ];
  for (const events of cases) {
    const projection = await projectResearchInvestigation(view(events));
    assert.equal(projection.state, 'unknown'); assert.equal(projection.end, undefined);
  }
  const validPartial = await projectResearchInvestigation(view(makeEnd(openStep, 'partial', 1)));
  assert.equal(validPartial.state, 'partial'); assert.equal(validPartial.artifacts.length, 1);
  assert.equal(validPartial.steps[1].status, 'unpublished');
});

test('native scope confirmation accepts only absent or strictly empty custom text and closed answer objects', async () => {
  const replaceAnswer = (value: unknown) => {
    const events = fixture();
    const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'confirm')!;
    result.data.message.content[0].text = JSON.stringify(value);
    return events;
  };
  const item = { id: 'scope-confirm:proposal', selected: ['确认此范围'] };
  for (const answer of [item, { ...item, custom: '' }]) {
    const projection = await projectResearchInvestigation(view(replaceAnswer({ answers: [answer] })));
    assert.equal(projection.state, 'completed'); assert.equal(projection.artifacts.length, 2);
    assert.deepEqual(projection.raw.confirmation, { answers: [answer] });
  }
  for (const invalid of [
    { answers: [{ ...item, custom: ' ' }] },
    { answers: [{ ...item, custom: 'other' }] },
    { answers: [{ ...item, custom: null }] },
    { answers: [{ ...item, custom: false }] },
    { answers: [{ ...item, extra: '' }] },
    { answers: [item], extra: '' },
    { answers: [item, item] },
    { answers: [{ ...item, selected: ['确认此范围', '停止并修改'] }] },
  ]) {
    const projection = await projectResearchInvestigation(view(replaceAnswer(invalid)));
    assert.notEqual(projection.state, 'completed'); assert.equal(projection.artifacts.length, 0);
  }
});

function afterEndAttempt(mode: 'denied' | 'success' | 'pending', preappend: boolean, zero = false) {
  let events: Array<Record<string, any>>;
  if (zero) {
    events = fixture().slice(0, 3);
    events.push({ type: 'tool/call', data: { turn: 1, callId: 'end-zero', name: 'end_research', arguments: JSON.stringify({ outcome: 'no_result', remaining_gaps: [] }) } });
    events.push({ type: 'tool/result', data: { turn: 1, message: { source: { callId: 'end-zero' }, toolCallId: 'end-zero', content: [{ type: 'text', text: JSON.stringify({ ok: true, protocol: 'investigation.v1', task_id: 'task-1', request_id: 'request-1', outcome: 'no_result', artifact_count: 0, remaining_gaps: [] }) }] } } });
    events.push({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  } else events = fixture();
  const endName = zero ? 'end-zero' : 'end';
  const endResult = events.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === endName);
  events.splice(preappend ? endResult : endResult + 1, 0,
    { type: 'tool/call', data: { turn: 1, callId: 'after-end', name: 'query_edges', arguments: '{}' } });
  if (mode !== 'pending') {
    const turnEnd = events.findIndex(event => event.type === 'turn/end');
    events.splice(turnEnd, 0, { type: 'tool/result', data: { turn: 1, message: { source: { callId: 'after-end' }, toolCallId: 'after-end',
      isError: mode === 'denied', content: [{ type: 'text', text: mode === 'denied' ? 'Error: terminal fence closed' : '{}' }] } } });
  }
  events.forEach((event, index) => { event.seq = index; });
  return events;
}

test('a denied post-end scientific attempt preserves the completed end and independent artifacts', async () => {
  for (const preappend of [false, true]) {
    const result = await projectResearchInvestigation(view(afterEndAttempt('denied', preappend)));
    assert.equal(result.state, 'completed'); assert.equal(result.artifacts.length, 2);
    assert.equal(result.end?.outcome, 'completed'); assert.ok(result.issues.includes('追加调用已拒绝'));
  }
});

test('pending post-end calls are unknown with earlier artifacts retained; successful calls fail closed', async () => {
  for (const preappend of [false, true]) {
    const pending = await projectResearchInvestigation(view(afterEndAttempt('pending', preappend)));
    assert.equal(pending.state, 'unknown'); assert.equal(pending.artifacts.length, 2);
    const success = await projectResearchInvestigation(view(afterEndAttempt('success', preappend)));
    assert.equal(success.state, 'unknown'); assert.equal(success.artifacts.length, 0);
  }
});

test('zero-product end tolerates only a denied post-end attempt; pending stays unknown and success fails closed', async () => {
  for (const preappend of [false, true]) {
    const denied = await projectResearchInvestigation(view(afterEndAttempt('denied', preappend, true)));
    assert.equal(denied.state, 'no_result'); assert.ok(denied.issues.includes('追加调用已拒绝'));
    const pending = await projectResearchInvestigation(view(afterEndAttempt('pending', preappend, true)));
    assert.equal(pending.state, 'unknown'); assert.equal(pending.end?.outcome, 'no_result');
    const success = await projectResearchInvestigation(view(afterEndAttempt('success', preappend, true)));
    assert.equal(success.state, 'unknown'); assert.equal(success.end, undefined);
  }
});

test('post-end denial must follow the end result and duplicate identities remain invalid', async () => {
  const early = afterEndAttempt('denied', true);
  const errorIndex = early.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === 'after-end');
  const [error] = early.splice(errorIndex, 1);
  const endIndex = early.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === 'end');
  early.splice(endIndex, 0, error);
  early.forEach((event, index) => { event.seq = index; });
  const earlyResult = await projectResearchInvestigation(view(early));
  assert.equal(earlyResult.state, 'unknown'); assert.equal(earlyResult.artifacts.length, 0);
  const duplicate = afterEndAttempt('denied', true);
  duplicate.find(event => event.type === 'tool/call' && event.data.callId === 'after-end')!.data.callId = 'publication-1';
  duplicate.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'after-end')!.data.message.toolCallId = 'publication-1';
  duplicate.find(event => event.type === 'tool/result' && event.data.message.source?.callId === 'after-end')!.data.message.source.callId = 'publication-1';
  const duplicateResult = await projectResearchInvestigation(view(duplicate));
  assert.equal(duplicateResult.state, 'unknown'); assert.equal(duplicateResult.artifacts.length, 0);
});
