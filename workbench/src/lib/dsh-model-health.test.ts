import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyModelError,
  clearModelHealthForTests,
  countRunningNodesForModel,
  formatModelOptionLabel,
  getModelHealth,
  recordModelOutcome,
} from './dsh-model-health.ts';
import { decodeGraph } from './model.ts';

test('classifyModelError distinguishes rate limit, regional block, transport, and auth failures', () => {
  assert.equal(classifyModelError('HTTP 429 RateLimitExceeded.EndpointRPMExceeded').status, 'rate_limited');
  assert.match(classifyModelError('This model is hosted outside Europe and the United States').reason, /地域/);
  assert.match(classifyModelError('DeepSeek Messages transport failed (TRANSPORT)').reason, /传输/);
  assert.match(classifyModelError('HTTP 401 unauthorized token').reason, /鉴权/);
});

test('recordModelOutcome normalizes model IDs, formats labels, and expires after TTL', () => {
  clearModelHealthForTests();
  const t0 = 1_000_000;
  recordModelOutcome('harness/agent/magpie/sensenova/deepseek-flash', {
    status: 'rate_limited',
    reason: '近期触发限流（HTTP 429）',
  }, t0);

  const hit = getModelHealth('magpie::sensenova/deepseek-flash', t0 + 1000);
  assert.ok(hit);
  assert.equal(hit.status, 'rate_limited');
  assert.equal(formatModelOptionLabel('DeepSeek Flash', hit), 'DeepSeek Flash · 近期限流');

  // Recovery clears warning tag
  recordModelOutcome('magpie::sensenova/deepseek-flash', { status: 'ok' }, t0 + 2000);
  assert.equal(formatModelOptionLabel('DeepSeek Flash', getModelHealth('magpie::sensenova/deepseek-flash', t0 + 3000)), 'DeepSeek Flash');

  // Expiry drops stale error
  recordModelOutcome('deepseek-account::deepseek-flash', { status: 'error', reason: '近期通道传输异常' }, t0);
  assert.equal(getModelHealth('deepseek-account::deepseek-flash', t0 + 16 * 60 * 1000), null);
});

test('countRunningNodesForModel counts only active non-archived peer cards on the same model channel', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'n-self', position: { x: 0, y: 0 }, data: { kind: 'thought', dshModel: 'magpie::a/flash', dshTurnState: 'draft' } },
      { id: 'n-run-1', position: { x: 0, y: 0 }, data: { kind: 'thought', dshModel: 'harness/agent/magpie/a/flash', dshTurnState: 'running' } },
      { id: 'n-wait', position: { x: 0, y: 0 }, data: { kind: 'thought', dshModel: 'magpie::a/flash', dshTurnState: 'waiting' } },
      { id: 'n-done', position: { x: 0, y: 0 }, data: { kind: 'thought', dshModel: 'magpie::a/flash', dshTurnState: 'completed' } },
      { id: 'n-other', position: { x: 0, y: 0 }, data: { kind: 'thought', dshModel: 'deepseek-official::chat', dshTurnState: 'running' } },
      { id: 'n-arch', position: { x: 0, y: 0 }, data: { kind: 'thought', dshModel: 'magpie::a/flash', dshTurnState: 'running', archived: true } },
    ],
    edges: [],
  })!;

  assert.equal(countRunningNodesForModel(graph.nodes, 'magpie::a/flash', 'n-self'), 2);
  assert.equal(countRunningNodesForModel(graph.nodes, 'magpie::a/flash', 'n-run-1'), 1);
  assert.equal(countRunningNodesForModel(graph.nodes, 'deepseek-official::chat', 'n-self'), 1);
});
