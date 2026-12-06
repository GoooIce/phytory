import test from 'node:test';
import assert from 'node:assert/strict';
import { researchLookups } from './research-observation.ts';
import { parseSessionJsonl } from './session-turns.ts';
import type { CanvasExecutionView } from './canvas-turn/index.ts';

const view: CanvasExecutionView = { execution: { version: 1, projectId: 'p', nodeId: 'q', attemptId: 'a', startedAt: 'now',
  delivery: 'accepted', observation: 'running', sessionId: 's', requestId: 'rpc', userMessageId: 'u' },
  observation: { sessionId: 's', status: 'running', userMessageId: 'u', approvals: [], turn: { index: 0, turn: 1,
    question: 'raw goal', response: 'Agent interpretation', itemIds: [], requestId: 'rpc', userMessageId: 'u', tools: [] } } };
const lookup = (payload: unknown, wrapper = {}) => {
  const log = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u', source: { kind: 'user', rpcId: 'rpc' }, content: [{ type: 'text', text: 'raw goal' }] } },
    { type: 'tool/call', seq: 3, data: { callId: 'lookup-1', name: 'search_entities', arguments: '{"entity_type":"metabolite","query":"Norbergenin"}' } },
    { type: 'tool/result', seq: 4, data: { message: { toolCallId: 'lookup-1', source: { kind: 'tool', callId: 'lookup-1' },
      content: [{ type: 'text', text: JSON.stringify(payload) }], isError: false, ...wrapper } } },
  ].map(event => JSON.stringify(event)).join('\n');
  return { ...view, log, observation: { ...view.observation!, turn: parseSessionJsonl(log).turns[0] } };
};

test('native search projections distinguish no match, ambiguity and truncation without selecting an entity', () => {
  const item = { type: 'metabolite', id: 'M313T788', label: 'Norbergenin' };
  assert.equal(researchLookups(lookup({ dataset_version: 'frozen', items: [], truncated: false }))[0].state, 'not_found');
  assert.equal(researchLookups(lookup({ dataset_version: 'frozen', items: [item], truncated: false }))[0].state, 'one_candidate');
  assert.equal(researchLookups(lookup({ dataset_version: 'frozen', items: [item, { ...item, id: 'other' }], truncated: false }))[0].state, 'ambiguous');
  assert.equal(researchLookups(lookup({ dataset_version: 'frozen', items: [item], truncated: true }))[0].state, 'truncated');
  assert.equal(researchLookups(lookup({ error: 'timeout' }))[0].state, 'failed');
});

test('native lookup failure wrappers outrank valid-shaped absence or candidate bodies', () => {
  for (const items of [[], [{ type: 'metabolite', id: 'M313T788', label: 'Norbergenin' }]]) for (const isError of [true, undefined]) {
    const source = lookup({ dataset_version: 'frozen', items, truncated: false }, { isError });
    assert.deepEqual(researchLookups(source), [{ query: 'Norbergenin', entityType: 'metabolite',
      datasetVersion: null, state: 'failed', items: [] }]);
  }
});

test('equal lookup bodies retain each native result status and reject conflicting attribution', () => {
  const payload = { dataset_version: 'frozen', items: [], truncated: false };
  const source = lookup(payload, { isError: true });
  const later = [
    { type: 'tool/call', seq: 5, data: { callId: 'lookup-2', name: 'search_entities', arguments: '{"entity_type":"metabolite","query":"Norbergenin"}' } },
    { type: 'tool/result', seq: 6, data: { message: { toolCallId: 'lookup-2', source: { kind: 'tool', callId: 'lookup-2' },
      content: [{ type: 'text', text: JSON.stringify(payload) }], isError: false } } },
  ].map(event => JSON.stringify(event)).join('\n');
  const log = `${source.log}\n${later}`;
  assert.deepEqual(researchLookups({ ...source, log, observation: { ...source.observation, turn: parseSessionJsonl(log).turns[0] } }).map(item => item.state), ['failed', 'not_found']);
  for (const wrapper of [{ source: { kind: 'user', callId: 'lookup-1' } }, { toolCallId: 'other' }]) {
    assert.equal(researchLookups(lookup(payload, wrapper))[0].state, 'failed');
  }
  assert.deepEqual(researchLookups(lookup(payload, { source: { kind: 'tool', callId: 'other' } })), []);
  const valid = lookup(payload);
  assert.equal(researchLookups({ ...valid, log: '' })[0]?.state, 'not_found', 'the turn projection retains the authoritative native wrapper');
  const tool = valid.observation.turn.tools[0];
  const projected = (patch: Partial<typeof tool>) => ({ ...valid, observation: { ...valid.observation,
    turn: { ...valid.observation.turn, tools: [{ ...tool, ...patch }] } } });
  assert.equal(researchLookups(projected({ resultMessage: undefined }))[0].state, 'failed', 'lossy legacy bodies cannot establish success');
  assert.equal(researchLookups(projected({ callId: 'other' }))[0].state, 'failed');
  assert.equal(researchLookups(projected({ result: '{"dataset_version":"other","items":[{"id":"invented","type":"gene"}],"truncated":false}' }))[0].state,
    'not_found', 'a stray body cannot override the native wrapper payload');
});

test('a lookup can display only candidates read in the exact admitted request', () => {
  const source = lookup({ dataset_version: 'frozen', items: [{ type: 'metabolite', id: 'M313T788', label: 'Norbergenin' }], truncated: false });
  assert.deepEqual(researchLookups(source)[0].items, [{ type: 'metabolite', id: 'M313T788', label: 'Norbergenin' }]);
  for (const patch of [{ sessionId: 'other' }, { requestId: 'other' }, { userMessageId: 'other' }]) {
    assert.deepEqual(researchLookups({ ...source, execution: { ...source.execution, ...patch } }), []);
  }
});
