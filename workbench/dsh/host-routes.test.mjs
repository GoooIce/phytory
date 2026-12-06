import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { apply } from '../../vendor/thoughtdag/dsh/lib/index.js';

async function hostApi() {
  const routes = [];
  await apply({
    webServer: { register(route) { routes.push(route); return () => {}; } },
    sessions: { list: () => [] },
    effect: (mount) => mount(),
    on() {},
    inject() {},
    logger: { info() {}, error(error) { throw error; } },
  }, {});
  const api = routes.find((route) => route.path === '/thoughtdag/api');
  assert.ok(api);
  return async (path, method = 'GET', host = 'localhost') => {
    const req = Readable.from(method === 'POST' ? ['{}'] : []);
    Object.assign(req, { url: `/thoughtdag/api${path}`, method, headers: { host } });
    let status;
    let body;
    await api.handler(req, {
      writeHead(code) { status = code; },
      end(value) { body = JSON.parse(value); },
    });
    return { status, body };
  };
}

test('retired history endpoints return not found', async () => {
  const request = await hostApi();
  for (const [path, method] of [['/why/status', 'GET'], ['/why/memories', 'GET'], ['/why/topics', 'POST']]) {
    assert.deepEqual(await request(path, method), { status: 404, body: { error: 'not found' } });
  }
});

test('retired parallel-agent endpoints return not found', async () => {
  const request = await hostApi();
  assert.deepEqual(await request('/agents/models'), { status: 404, body: { error: 'not found' } });
});

test('core session route remains available and rejects untrusted hosts', async () => {
  const request = await hostApi();
  assert.deepEqual(await request('/sessions'), { status: 200, body: { sessions: [] } });
  assert.deepEqual(await request('/sessions', 'GET', 'untrusted.example'), {
    status: 403, body: { error: 'untrusted Host header' },
  });
});

test('core version diagnostics remain available offline', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const request = await hostApi();
  const response = await request('/version');
  assert.equal(response.status, 200);
  assert.equal(response.body.version, '0.5.22');
  assert.equal(response.body.latest, null);
});

test('/stream forwards agentPreset and reasoningEffort to sessionController.create and selectModel for explicit and default models', async () => {
  const routes = [];
  const createCalls = [];
  const selectModelCalls = [];
  const listeners = new Map();
  let seq = 0;

  await apply({
    webServer: { register(route) { routes.push(route); return () => {}; } },
    sessions: { list: () => [] },
    agents: {
      get: () => ({
        inject() {},
        whenIdle: async () => {},
        cancel() {},
      }),
    },
    sessionController: {
      create: async (opts) => {
        createCalls.push(opts);
        return { sessionId: `sess-${++seq}` };
      },
      modelCatalog: async () => ({
        groups: [{ id: 'deepseek', models: [{ id: 'deepseek-reasoner', name: 'Reasoner' }] }],
        default: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'medium' },
      }),
      selectModel: async (opts) => {
        selectModelCalls.push(opts);
        return { selected: opts };
      },
      prompt: async ({ requestId, sessionId }) => {
        const onEvent = listeners.get('session/event') ?? [];
        for (const fn of onEvent) {
          fn({ id: sessionId }, { type: 'turn/start', seq: 1, data: { turn: 1 } });
          fn({ id: sessionId }, { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: requestId } } });
          fn({ id: sessionId }, { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: 'ok' }] } } });
          fn({ id: sessionId }, { type: 'turn/end', seq: 4, data: { turn: 1 } });
        }
      },
    },
    effect: (mount) => mount(),
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const cur = listeners.get(event) ?? [];
        listeners.set(event, cur.filter((item) => item !== fn));
      };
    },
    inject() {},
    logger: { info() {}, error(error) { throw error; } },
  }, {});

  const api = routes.find((route) => route.path === '/thoughtdag/api');
  assert.ok(api);

  const postStream = async (payload) => {
    const req = Readable.from([Buffer.from(JSON.stringify(payload))]);
    Object.assign(req, { url: '/thoughtdag/api/stream', method: 'POST', headers: { host: 'localhost' } });
    const chunks = [];
    let status;
    await api.handler(req, {
      writeHead(code) { status = code; },
      write(chunk) { chunks.push(String(chunk)); },
      end() {},
    });
    return { status, body: chunks.join('') };
  };

  // 1) Explicit agent model + reasoningEffort + agentPreset
  const r1 = await postStream({
    messages: [{ role: 'user', content: 'hi' }],
    model: 'harness/agent/deepseek/deepseek-reasoner',
    agentPreset: 'neutral-lab-mode',
    reasoningEffort: 'high',
    harness: { cwd: '/repo', agentPreset: 'neutral-lab-mode', reasoningEffort: 'high' },
  });
  assert.equal(r1.status, 200);
  assert.match(r1.body, /"text":"ok"/);
  assert.deepEqual(createCalls[0], { cwd: '/repo', agentPreset: 'neutral-lab-mode' });
  assert.deepEqual(selectModelCalls[0], {
    sessionId: 'sess-1',
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  });

  // 2) Host-default 'harness/agent' + explicit reasoningEffort resolves catalog default
  const r2 = await postStream({
    messages: [{ role: 'user', content: 'hi default' }],
    model: 'harness/agent',
    reasoningEffort: 'low',
    harness: { reasoningEffort: 'low' },
  });
  assert.equal(r2.status, 200);
  assert.deepEqual(selectModelCalls[1], {
    sessionId: 'sess-2',
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'low',
  });
});
