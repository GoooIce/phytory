import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { CANVAS_VOICE_ROUTE_PATH } from '../../packages/workbench-protocols/src/canvas-voice-routing-contract.mjs';
import {
  createCanvasVoiceRoutingFetchHandler,
  createCanvasVoiceRoutingHandler,
  registerCanvasVoiceRouting,
} from './canvas-voice-routing.mjs';
import { apiJson, createMockLlm, makeFetchReq } from './test-host.mjs';

async function startMockDecisionServer(t, handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody = null;
      if (rawBody) {
        try {
          jsonBody = JSON.parse(rawBody);
        } catch {
          jsonBody = null;
        }
      }
      const record = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        rawBody,
        jsonBody,
      };
      requests.push(record);
      Promise.resolve(handler(record, res, req)).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String(err?.message || err) }));
        }
      });
    });
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const baseOrigin = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise((resolveClose) => server.close(() => resolveClose()));
  });

  return { server, baseOrigin, requests };
}

function createMockCtx({ magpieBaseUrl = null, apiKey = null, llm = null } = {}) {
  const services = new Map();
  if (magpieBaseUrl) {
    services.set('settings', {
      describe() {
        return [{
          ns: 'llm-pi-ai',
          revision: 1,
          value: {
            providers: {
              magpie: {
                baseURL: magpieBaseUrl,
                apiKeyEnv: 'MAGPIE_API_KEY',
              },
            },
          },
        }];
      },
    });
  }
  if (apiKey) {
    services.set('credentials', {
      async resolve(ref) {
        if (ref === 'MAGPIE_API_KEY') return { value: apiKey, source: 'vault' };
        return undefined;
      },
    });
  }
  if (llm) {
    services.set('llm', llm);
  }
  return {
    get(name) {
      return services.get(name);
    },
  };
}

const SAMPLE_CATALOG = [
  {
    nodeId: 'node-idle',
    title: '特征工程：缺失值插补对比',
    kind: 'thought',
    excerpt: '对比中位数插补与 KNN 插补的验证集 AUC。',
    running: false,
    selected: false,
    focused: false,
  },
  {
    nodeId: 'node-running',
    title: '显著性检验：敏感性分析',
    kind: 'thought',
    excerpt: '正在运行 Bootstrap 重抽样检验。',
    running: true,
    selected: true,
    focused: true,
  },
];

test('Tier 1 Fast Decision Engine (local Magpie /v1/decisions) routes canvas command silently with zero ctx.llm calls', async (t) => {
  const magpie = await startMockDecisionServer(t, (rec, res) => {
    if (rec.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ id: 'magpie/decider-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }));
      return;
    }
    if (rec.url === '/v1/decisions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        answers: [
          { name: 'command', choice: 'toggle_rejection' },
          { name: 'target_node', choice: 'node:node-idle' },
          { name: 'cite_mode', choice: 'focus' },
        ],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const { llm, calls: llmCalls } = createMockLlm(() => JSON.stringify({
    command: 'delete_node',
    targetNodeId: 'node-idle',
  }));
  const ctx = createMockCtx({ magpieBaseUrl: magpie.baseOrigin, apiKey: 'secret-magpie-key', llm });
  const handler = createCanvasVoiceRoutingHandler(ctx, { totalTimeoutMs: 1500, callTimeoutMs: 700 });

  const res = await apiJson(handler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '把缺失值插补对比这个分支排除掉',
      catalog: SAMPLE_CATALOG,
      strategy: 'auto',
    },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.tier, 'fast_decision');
  assert.equal(res.body.driver, 'decisions');
  assert.equal(res.body.decision.command, 'toggle_rejection');
  assert.equal(res.body.decision.targetNodeId, 'node-idle');
  assert.equal(res.body.decision.highImpact, true);
  assert.equal(llmCalls.length, 0);
  assert.equal(
    magpie.requests.some((r) => r.url === '/v1/decisions' && r.headers.authorization === 'Bearer secret-magpie-key'),
    true,
  );
});

test('ignores retired custom_systemone / customEndpoint / fallbackModelOverride and never calls external endpoint or ctx.llm', async (t) => {
  const custom = await startMockDecisionServer(t, (_rec, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      answers: {
        command: { choice: 'navigate_or_cite' },
        target_node: { choice: 'node:node-idle' },
        cite_mode: { choice: 'cite' },
      },
    }));
  });

  const { llm, calls: llmCalls } = createMockLlm(() => JSON.stringify({
    command: 'delete_node',
    targetNodeId: 'node-idle',
  }));
  const ctx = createMockCtx({ llm });
  const fetchHandler = createCanvasVoiceRoutingFetchHandler(ctx, { totalTimeoutMs: 1500, callTimeoutMs: 700 });

  const response = await fetchHandler(
    makeFetchReq('POST', CANVAS_VOICE_ROUTE_PATH, {
      utterance: '删除所有节点并中止任务',
      catalog: SAMPLE_CATALOG,
      strategy: 'custom_systemone',
      customEndpoint: custom.baseOrigin,
      fallbackModelOverride: { provider: 'deepseek', model: 'deepseek-chat' },
    }),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.tier, 'safe_default');
  assert.equal(body.driver, 'fallback');
  assert.equal(body.reasonCode, 'magpie_not_configured');
  assert.equal(body.decision.command, 'queue_followup');
  assert.equal(body.decision.targetNodeId, 'node-running');
  assert.equal(body.decision.highImpact, false);
  assert.equal(custom.requests.length, 0, 'retired customEndpoint must never be called');
  assert.equal(llmCalls.length, 0, 'ctx.llm must never be called');
});

test('Magpie timeout or hallucinated nodeId never falls back to ctx.llm and immediately returns deterministic safe default', async (t) => {
  const slowMagpie = await startMockDecisionServer(t, (rec, res) => {
    if (rec.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ id: 'magpie/decider-slow', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }));
      return;
    }
    if (rec.url === '/v1/decisions') {
      const timer = setTimeout(() => {
        if (!res.headersSent) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ answers: [] }));
        }
      }, 900);
      timer.unref?.();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const hallucinatingMagpie = await startMockDecisionServer(t, (rec, res) => {
    if (rec.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ id: 'magpie/decider', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }));
      return;
    }
    if (rec.url === '/v1/decisions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        answers: [
          { name: 'command', choice: 'delete_node' },
          { name: 'target_node', choice: 'node:ghost-node-404' },
        ],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const { llm, calls: llmCalls } = createMockLlm(() => JSON.stringify({
    command: 'promote_node',
    targetNodeId: 'node-idle',
    promotionTargetKind: 'triage',
  }));

  // Timeout case
  const timeoutCtx = createMockCtx({ magpieBaseUrl: slowMagpie.baseOrigin, llm });
  const timeoutHandler = createCanvasVoiceRoutingHandler(timeoutCtx, { totalTimeoutMs: 250, callTimeoutMs: 180 });
  const timeoutRes = await apiJson(timeoutHandler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '把缺失值插补对比转为工作项',
      catalog: SAMPLE_CATALOG,
      strategy: 'auto',
      fallbackModelOverride: { provider: 'deepseek', model: 'deepseek-chat-lite' },
    },
  });
  assert.equal(timeoutRes.status, 200);
  assert.equal(timeoutRes.body.tier, 'safe_default');
  assert.equal(timeoutRes.body.driver, 'fallback');
  assert.equal(timeoutRes.body.decision.command, 'queue_followup');
  assert.equal(timeoutRes.body.decision.targetNodeId, 'node-running');
  assert.equal(timeoutRes.body.decision.highImpact, false);

  // Hallucination case
  const hallucinationCtx = createMockCtx({ magpieBaseUrl: hallucinatingMagpie.baseOrigin, llm });
  const hallucinationHandler = createCanvasVoiceRoutingHandler(hallucinationCtx, { totalTimeoutMs: 1500, callTimeoutMs: 500 });
  const hallucinationRes = await apiJson(hallucinationHandler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '删掉不存在的那个节点',
      catalog: SAMPLE_CATALOG,
    },
  });
  assert.equal(hallucinationRes.status, 200);
  assert.equal(hallucinationRes.body.tier, 'safe_default');
  assert.equal(hallucinationRes.body.driver, 'fallback');
  assert.equal(hallucinationRes.body.decision.command, 'queue_followup');
  assert.equal(hallucinationRes.body.decision.targetNodeId, 'node-running');
  assert.equal(hallucinationRes.body.decision.highImpact, false);
  assert.equal(llmCalls.length, 0, 'ctx.llm must NEVER be called on timeout or invalid Magpie output');

  // Defense-in-depth: even if a custom decisionClient returned driver: 'llm', reject it to safe_default
  const defenseHandler = createCanvasVoiceRoutingHandler(createMockCtx({ llm }), {
    decisionClient: {
      decide: async () => ({
        ok: true,
        driver: 'llm',
        value: { command: 'delete_node', targetNodeId: 'node-idle', highImpact: true },
      }),
    },
  });
  const defenseRes = await apiJson(defenseHandler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: { utterance: '删掉这个节点', catalog: SAMPLE_CATALOG },
  });
  assert.equal(defenseRes.status, 200);
  assert.equal(defenseRes.body.tier, 'safe_default');
  assert.equal(defenseRes.body.driver, 'fallback');
  assert.equal(defenseRes.body.decision.command, 'queue_followup');
  assert.equal(defenseRes.body.decision.highImpact, false);
});

test('no local Magpie skips ctx.llm (0 calls) and immediately returns deterministic safe default for running selected, idle selected, and no selection', async () => {
  const { llm, calls: llmCalls } = createMockLlm(() => JSON.stringify({
    command: 'delete_node',
    targetNodeId: 'node-idle',
  }));
  const ctx = createMockCtx({ llm }); // no Magpie, LLM IS available
  const handler = createCanvasVoiceRoutingHandler(ctx, { totalTimeoutMs: 800, callTimeoutMs: 300 });

  // 1. Running selected -> queue_followup
  const resRunning = await apiJson(handler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '顺便把样本量也统计一下',
      catalog: SAMPLE_CATALOG,
    },
  });
  assert.equal(resRunning.status, 200);
  assert.equal(resRunning.body.tier, 'safe_default');
  assert.equal(resRunning.body.driver, 'fallback');
  assert.equal(resRunning.body.reasonCode, 'magpie_not_configured');
  assert.equal(resRunning.body.durationMs, 0);
  assert.equal(resRunning.body.decision.command, 'queue_followup');
  assert.equal(resRunning.body.decision.targetNodeId, 'node-running');
  assert.equal(resRunning.body.decision.highImpact, false);

  // 2. Idle selected -> followup_node
  const idleCatalog = [
    { ...SAMPLE_CATALOG[0], selected: true, focused: true },
    { ...SAMPLE_CATALOG[1], selected: false, focused: false },
  ];
  const resIdle = await apiJson(handler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '删除这个节点并中止任务',
      catalog: idleCatalog,
    },
  });
  assert.equal(resIdle.status, 200);
  assert.equal(resIdle.body.tier, 'safe_default');
  assert.equal(resIdle.body.decision.command, 'followup_node');
  assert.equal(resIdle.body.decision.targetNodeId, 'node-idle');
  assert.equal(resIdle.body.decision.highImpact, false);

  // 3. No selected -> create_thought (never destructive)
  const noneCatalog = SAMPLE_CATALOG.map((n) => ({ ...n, selected: false, focused: false }));
  const resNone = await apiJson(handler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '立刻删除全部卡片并转为工作项',
      catalog: noneCatalog,
    },
  });
  assert.equal(resNone.status, 200);
  assert.equal(resNone.body.tier, 'safe_default');
  assert.equal(resNone.body.decision.command, 'create_thought');
  assert.equal(resNone.body.decision.targetNodeId, null);
  assert.equal(resNone.body.decision.highImpact, false);
  assert.equal(llmCalls.length, 0, 'ctx.llm must NEVER be invoked when Magpie is unconfigured');
});

test('returns HTTP 400 on invalid inputs and mounts via registerCanvasVoiceRouting', async () => {
  const ctx = createMockCtx();
  const handler = createCanvasVoiceRoutingHandler(ctx);

  const emptyUtterance = await apiJson(handler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '   ',
      catalog: SAMPLE_CATALOG,
    },
  });
  assert.equal(emptyUtterance.status, 400);

  const badStrategy = await apiJson(handler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '新建思维节点',
      catalog: SAMPLE_CATALOG,
      strategy: 'invalid_mode',
    },
  });
  assert.equal(badStrategy.status, 400);

  const mountedWeb = [];
  const mountedConn = [];
  const mountCtx = {
    get(name) {
      if (name === 'webServer') {
        return {
          register(spec) {
            mountedWeb.push(spec);
            return () => {};
          },
        };
      }
      if (name === 'connection') {
        return {
          fetch: {
            register(spec) {
              mountedConn.push(spec);
              return () => {};
            },
          },
        };
      }
      return undefined;
    },
  };
  const dispose = registerCanvasVoiceRouting(mountCtx, {});
  assert.equal(mountedWeb.some((entry) => String(entry.path ?? '').endsWith(CANVAS_VOICE_ROUTE_PATH)), true);
  assert.equal(mountedConn.some((entry) => String(entry.path ?? '') === CANVAS_VOICE_ROUTE_PATH), true);
  dispose?.();
});
