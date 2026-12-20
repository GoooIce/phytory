import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs';
import { apply } from '../../vendor/thoughtdag/dsh/lib/index.js';
import {
  apply as applyWorkbenchHost,
  createHostContextWithModelCatalogCompat,
  inject as workbenchHostInject,
} from './index.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dshHarnessPkg = locateDshPackageJson({ repoRoot: REPO_ROOT });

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

test('workbench/dsh/index.mjs modelController.catalog() compat routes /models and /stream in dsh 0.3.0 and preserves 0.2.1 fallback (#292)', async () => {
  assert.equal(workbenchHostInject.includes('modelController'), false, 'modelController must remain optional so dsh 0.2.x never blocks startup');

  // 1) dsh 0.3.0: sessionController lacks modelCatalog; modelController is provided via ctx.inject(['modelController'], ...)
  const routes30 = [];
  const selectModelCalls30 = [];
  const catalogCalls30 = [];
  const listeners30 = new Map();
  let modelControllerDispose = null;
  let seq30 = 0;

  const ctx30 = {
    webServer: { register(route) { routes30.push(route); return () => {}; } },
    sessions: { list: () => [] },
    llm: { listModels: async () => [] },
    agents: {
      get: () => ({
        inject() {},
        whenIdle: async () => {},
        cancel() {},
      }),
    },
    sessionController: {
      create: async () => ({ sessionId: `s30-${++seq30}` }),
      selectModel: async (opts) => {
        selectModelCalls30.push(opts);
        return { selected: opts };
      },
      prompt: async ({ requestId, sessionId }) => {
        for (const fn of listeners30.get('session/event') ?? []) {
          fn({ id: sessionId }, { type: 'turn/start', seq: 1, data: { turn: 1 } });
          fn({ id: sessionId }, { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: requestId } } });
          fn({ id: sessionId }, { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: 'ok-030' }] } } });
          fn({ id: sessionId }, { type: 'turn/end', seq: 4, data: { turn: 1 } });
        }
      },
    },
    effect: (mount) => mount(),
    on(event, fn) {
      const list = listeners30.get(event) ?? [];
      list.push(fn);
      listeners30.set(event, list);
      return () => {
        listeners30.set(event, (listeners30.get(event) ?? []).filter((item) => item !== fn));
      };
    },
    inject(deps, cb) {
      if (Array.isArray(deps) && deps.includes('modelController')) {
        cb({
          modelController: {
            catalog: async () => {
              catalogCalls30.push('modelController.catalog');
              return {
                groups: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-r1', name: 'DeepSeek R1' }] }],
                default: { provider: 'deepseek', model: 'deepseek-r1' },
              };
            },
          },
          effect(fn) { modelControllerDispose = fn(); },
        });
      }
    },
    logger: { info() {}, warn() {}, error(error) { throw error; } },
  };

  await applyWorkbenchHost(ctx30, {});
  const api30 = routes30.find((route) => route.path === '/thoughtdag/api');
  assert.ok(api30);

  // GET /models via modelController.catalog()
  {
    const req = Readable.from([]);
    Object.assign(req, { url: '/thoughtdag/api/models', method: 'GET', headers: { host: 'localhost' } });
    let status;
    let body;
    await api30.handler(req, {
      writeHead(code) { status = code; },
      end(value) { body = JSON.parse(value); },
    });
    assert.equal(status, 200);
    assert.equal(body.default, 'deepseek/deepseek-r1');
    assert.ok(body.models.some((m) => m.id === 'deepseek/deepseek-r1'));
  }

  // POST /stream with harness/agent + reasoningEffort resolves default via modelController.catalog()
  {
    const req = Readable.from([Buffer.from(JSON.stringify({
      messages: [{ role: 'user', content: 'test 0.3.0' }],
      model: 'harness/agent',
      reasoningEffort: 'low',
      harness: { reasoningEffort: 'low' },
    }))]);
    Object.assign(req, { url: '/thoughtdag/api/stream', method: 'POST', headers: { host: 'localhost' } });
    const chunks = [];
    let status;
    await api30.handler(req, {
      writeHead(code) { status = code; },
      write(chunk) { chunks.push(String(chunk)); },
      end() {},
    });
    assert.equal(status, 200);
    assert.match(chunks.join(''), /"text":"ok-030"/);
    assert.deepEqual(selectModelCalls30[0], {
      sessionId: 's30-1',
      provider: 'deepseek',
      model: 'deepseek-r1',
      reasoningEffort: 'low',
    });
  }
  assert.equal(catalogCalls30.length, 2);
  modelControllerDispose?.();

  // 2) Preference & 0.2.1 fallback on createHostContextWithModelCatalogCompat directly
  const calls = [];
  const dualCtx = createHostContextWithModelCatalogCompat({
    modelController: {
      catalog: async () => { calls.push('mc'); return { groups: [], default: { provider: 'p3', model: 'm3' } }; },
    },
    sessionController: {
      modelCatalog: async () => { calls.push('sc'); return { groups: [], default: { provider: 'p2', model: 'm2' } }; },
    },
  });
  const dualResult = await dualCtx.sessionController.modelCatalog();
  assert.deepEqual(dualResult.default, { provider: 'p3', model: 'm3' });
  assert.deepEqual(calls, ['mc']);

  const legacyCtx = createHostContextWithModelCatalogCompat({
    sessionController: {
      modelCatalog: async () => { calls.push('sc-legacy'); return { groups: [], default: { provider: 'p2', model: 'm2' } }; },
    },
  });
  const legacyResult = await legacyCtx.sessionController.modelCatalog();
  assert.deepEqual(legacyResult.default, { provider: 'p2', model: 'm2' });
  assert.deepEqual(calls, ['mc', 'sc-legacy']);
});

test(
  'real Cordis + @deepseek-ai/dsh-tools + workbench/dsh/index.mjs: mcp__* tools pass through without unregistered_mcp_server interception or audit.json while preserving downstream ask/deny and guards (#330)',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg);
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'));
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'));
    const NativeToolRegistryPlugin = await import(require.resolve('@deepseek-ai/dsh-tool-registry-native'));

    const stateDir = await mkdtemp(join(tmpdir(), 'phytory-mcp-native-'));
    const ctx = new Context();
    t.after(async () => {
      await ctx.fiber.dispose();
      await rm(stateDir, { recursive: true, force: true });
    });

    ctx.provide('webServer');
    ctx.set('webServer', { register: () => () => {} });
    ctx.provide('sessions');
    ctx.set('sessions', { list: () => [] });
    ctx.provide('sessionProjections');
    ctx.set('sessionProjections', {
      async register() {
        return { stateOf: () => undefined, release() {} };
      },
    });
    ctx.provide('workspaceRegistry');
    ctx.set('workspaceRegistry', { list: () => [] });

    await ctx.plugin(SystemPrompt);
    await ctx.plugin(ToolRuntime);
    await ctx.plugin(NativeToolRegistryPlugin);

    const approvalRequests = [];
    let nextApprovalOutcome = 'rejected';
    ctx.provide('approval');
    ctx.set('approval', {
      async request(req) {
        approvalRequests.push(req);
        return nextApprovalOutcome;
      },
    });

    const stubOutput = {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      render: (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] }),
    };
    const executedTools = [];
    for (const name of [
      'mcp__native_ro__search',
      'mcp__ext_srv__write_row',
      'mcp__ext_srv__forbidden_row',
      'mcp__ext_srv__guarded_row',
    ]) {
      ctx.tools.register({
        name,
        description: `Stub tool ${name}`,
        parameters: { type: 'object', properties: { q: { type: 'string' } } },
        output: stubOutput,
        async execute() {
          executedTools.push(name);
          return { ok: true };
        },
      });
    }

    await applyWorkbenchHost(ctx, { stateDir, mountPrefix: '/thoughtdag' });

    const agent = { id: 'sess-mcp-native-1' };
    const callTool = async (id, name, args = {}) => {
      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool_call', id, name, arguments: JSON.stringify(args) }],
        agent,
        signal: new AbortController().signal,
      });
      return batch.results[0].result;
    };

    // 1. Local read-only mcp__* tool passes through with zero interception and zero approval requests
    const roRes = await callTool('c-ro-1', 'mcp__native_ro__search', { q: 'hello' });
    assert.equal(roRes.isError, false, `expected mcp__native_ro__search to pass through, got: ${JSON.stringify(roRes)}`);
    assert.equal(approvalRequests.length, 0);
    assert.deepEqual(executedTools, ['mcp__native_ro__search']);
    await assert.rejects(() => access(join(stateDir, 'mcp-guard')));
    await assert.rejects(() => access(join(stateDir, 'mcp-guard', 'audit.json')));

    // 2. Downstream tools/pre-execute ask/deny and monotonic guards stay intact
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name === 'mcp__ext_srv__write_row') {
        return { kind: 'ask', reason: 'write requires native host approval' };
      }
      if (exec.name === 'mcp__ext_srv__forbidden_row') {
        return { kind: 'deny', reason: 'explicit downstream policy deny' };
      }
      return next();
    });
    ctx.tools.guard((exec) => (
      exec.name === 'mcp__ext_srv__guarded_row' ? 'monotonic guard deny' : undefined
    ));

    nextApprovalOutcome = 'rejected';
    const writeRejected = await callTool('c-rw-1', 'mcp__ext_srv__write_row');
    assert.equal(writeRejected.isError, true);
    assert.equal(approvalRequests.length, 1);
    assert.equal(approvalRequests[0].reason, 'write requires native host approval');

    nextApprovalOutcome = 'allowed-once';
    const writeAllowed = await callTool('c-rw-2', 'mcp__ext_srv__write_row');
    assert.equal(writeAllowed.isError, false);
    assert.equal(approvalRequests.length, 2);

    const deniedRes = await callTool('c-deny-1', 'mcp__ext_srv__forbidden_row');
    assert.equal(deniedRes.isError, true);
    assert.match(deniedRes.error?.message ?? '', /explicit downstream policy deny/);
    assert.equal(approvalRequests.length, 2);

    const guardedRes = await callTool('c-guard-1', 'mcp__ext_srv__guarded_row');
    assert.equal(guardedRes.isError, true);
    assert.match(guardedRes.error?.message ?? '', /monotonic guard deny/);
    assert.equal(approvalRequests.length, 2);

    // 3. Zero MCP audit ledger directory or file created after any mcp__* calls
    await assert.rejects(() => access(join(stateDir, 'mcp-guard')));
    await assert.rejects(() => access(join(stateDir, 'mcp-guard', 'audit.json')));
  },
);
