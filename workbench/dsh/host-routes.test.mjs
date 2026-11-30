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
