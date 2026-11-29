import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionStreamHandler } from './session-stream.mjs';

function makeRes() {
  return {
    status: 0,
    headers: {},
    body: null,
    chunks: [],
    writeHead(status, hdrs) {
      this.status = status;
      this.headers = hdrs;
    },
    write(chunk) {
      this.chunks.push(String(chunk));
    },
    end(raw) {
      if (raw) this.body = JSON.parse(raw);
    },
  };
}

test('GET /thoughtdag/api/sessions/:id/events?since=<seq> returns only incremental events and computes token usage', async () => {
  const sessionEvents = [
    { seq: 1, type: 'user/message', data: { requestId: 'req-1', text: 'hello' } },
    { seq: 2, type: 'step/start', data: { step: 1 } },
    { seq: 3, type: 'assistant/message', data: { turn: 1, step: 1, usage: { input_tokens: 95_000, output_tokens: 28_000 } } },
    { seq: 4, type: 'tool/call', data: { callId: 'q-1', name: 'ask_user_question', arguments: '{}' } },
  ];

  const ctx = {
    get(name) {
      if (name === 'sessions') {
        return {
          get(id) {
            if (id !== 'sess-inc') return undefined;
            return {
              id: 'sess-inc',
              seq: 4,
              header: { createdAt: 1700000000000, meta: { cwd: '/tmp/ws' } },
              snapshotEvents: () => sessionEvents,
            };
          },
        };
      }
      return undefined;
    },
  };

  const handler = createSessionStreamHandler(ctx);

  // Full initial read (since=0)
  const res1 = makeRes();
  await handler({ method: 'GET', url: '/thoughtdag/api/session-events/sess-inc?since=0', headers: { host: 'localhost:3080' } }, res1);
  assert.equal(res1.status, 200);
  assert.equal(res1.body.sessionId, 'sess-inc');
  assert.equal(res1.body.events.length, 4);
  assert.equal(res1.body.nextSeq, 4);
  assert.equal(res1.body.totalTokens, 123_000);
  assert.equal(res1.body.smartZone, 'warn');

  // Incremental read since=2 returns ONLY events with seq > 2
  const res2 = makeRes();
  await handler({ method: 'GET', url: '/thoughtdag/api/session-events/sess-inc?since=2', headers: { host: 'localhost:3080' } }, res2);
  assert.equal(res2.status, 200);
  assert.deepEqual(res2.body.events.map((e) => e.seq), [3, 4]);
  assert.equal(res2.body.nextSeq, 4);

  // When a new event arrives with >= 150k tokens, since=4 returns ONLY seq=5 and smartZone='over'
  sessionEvents.push({ seq: 5, type: 'assistant/message', data: { turn: 2, usage: { total_tokens: 156_000 } } });
  const res3 = makeRes();
  await handler({ method: 'GET', url: '/thoughtdag/api/session-events/sess-inc?since=4', headers: { host: 'localhost:3080' } }, res3);
  assert.equal(res3.status, 200);
  assert.deepEqual(res3.body.events.map((e) => e.seq), [5]);
  assert.equal(res3.body.nextSeq, 5);
  assert.equal(res3.body.totalTokens, 156_000);
  assert.equal(res3.body.smartZone, 'over');
});
