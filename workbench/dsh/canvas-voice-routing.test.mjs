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

test('Tier 1 Fast Decision Engine (Magpie /v1/decisions) routes canvas command with zero hallucination', async (t) => {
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

  const ctx = createMockCtx({ magpieBaseUrl: magpie.baseOrigin, apiKey: 'secret-magpie-key' });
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
  assert.equal(
    magpie.requests.some((r) => r.url === '/v1/decisions' && r.headers.authorization === 'Bearer secret-magpie-key'),
    true,
  );
});

test('Tier 1 custom /v1/systemone routes without forwarding Magpie host credentials', async (t) => {
  const custom = await startMockDecisionServer(t, (rec, res) => {
    if (rec.url === '/v1/systemone') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        answers: {
          command: { choice: 'navigate_or_cite' },
          target_node: { choice: 'node:node-idle' },
          cite_mode: { choice: 'cite' },
        },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const ctx = createMockCtx({ magpieBaseUrl: 'http://127.0.0.1:9', apiKey: 'must-never-leak' });
  const fetchHandler = createCanvasVoiceRoutingFetchHandler(ctx, { totalTimeoutMs: 1500, callTimeoutMs: 700 });

  const response = await fetchHandler(
    makeFetchReq('POST', CANVAS_VOICE_ROUTE_PATH, {
      utterance: '把缺失值插补对比加入当前草稿的引用项',
      catalog: SAMPLE_CATALOG,
      strategy: 'custom_systemone',
      customEndpoint: custom.baseOrigin,
    }),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.tier, 'fast_decision');
  assert.equal(body.driver, 'systemone');
  assert.equal(body.decision.command, 'navigate_or_cite');
  assert.equal(body.decision.targetNodeId, 'node-idle');
  assert.equal(body.decision.citeMode, 'cite');
  assert.equal(custom.requests.length, 1);
  assert.equal(custom.requests[0].headers.authorization, undefined);
});

test('Tier 1 timeout automatically falls back to Tier 2 lightweight ctx.llm (zero tools, lowest effort, honors fallbackModelOverride)', async (t) => {
  const slowMagpie = await startMockDecisionServer(t, (rec, res) => {
    if (rec.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ id: 'magpie/decider-slow', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }));
      return;
    }
    if (rec.url === '/v1/decisions') {
      // Deliberately stall beyond callTimeoutMs (180ms) so Tier 2 fallback runs within totalTimeoutMs (1500ms)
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

  const { llm, calls: llmCalls } = createMockLlm(
    () => JSON.stringify({
      command: 'promote_node',
      targetNodeId: 'node-idle',
      promotionTargetKind: 'triage',
      reasonCode: 'llm_promote_fallback',
    }),
    {
      modelsByProvider: {
        deepseek: [{ provider: 'deepseek', id: 'deepseek-chat-lite', name: 'DeepSeek Lite' }],
      },
    },
  );

  const ctx = createMockCtx({ magpieBaseUrl: slowMagpie.baseOrigin, llm });
  const handler = createCanvasVoiceRoutingHandler(ctx, { totalTimeoutMs: 1600, callTimeoutMs: 180 });

  const res = await apiJson(handler, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '把缺失值插补对比转为工作项',
      catalog: SAMPLE_CATALOG,
      strategy: 'auto',
      fallbackModelOverride: { provider: 'deepseek', model: 'deepseek-chat-lite' },
    },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.tier, 'llm_fallback');
  assert.equal(res.body.driver, 'llm');
  assert.equal(res.body.decision.command, 'promote_node');
  assert.equal(res.body.decision.targetNodeId, 'node-idle');
  assert.equal(res.body.decision.highImpact, true);
  assert.equal(llmCalls.length, 1);
  // Zero tools, lowest reasoningEffort, and respects fallbackModelOverride
  assert.equal(Array.isArray(llmCalls[0].options?.tools) ? llmCalls[0].options.tools.length : 0, 0);
  assert.equal(llmCalls[0].resolvedConfig.model, 'deepseek-chat-lite');
  assert.equal(llmCalls[0].resolvedConfig.reasoningEffort, 'minimal');
});

test('Tier 1 hallucinated nodeId is rejected and falls back to Tier 2 LLM; double hallucination falls back to Tier 3 safe default', async (t) => {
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

  // Case A: LLM returns valid nodeId -> Tier 2 succeeds
  const { llm: goodLlm } = createMockLlm(() => JSON.stringify({
    command: 'create_note',
    targetNodeId: 'node-idle',
    noteText: '核对插补方法参数',
    reasonCode: 'note_created',
  }));
  const ctxA = createMockCtx({ magpieBaseUrl: hallucinatingMagpie.baseOrigin, llm: goodLlm });
  const handlerA = createCanvasVoiceRoutingHandler(ctxA, { totalTimeoutMs: 1500, callTimeoutMs: 500 });
  const resA = await apiJson(handlerA, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '在特征工程旁边记一条便签核对插补参数',
      catalog: SAMPLE_CATALOG,
    },
  });
  assert.equal(resA.status, 200);
  assert.equal(resA.body.tier, 'llm_fallback');
  assert.equal(resA.body.decision.command, 'create_note');
  assert.equal(resA.body.decision.targetNodeId, 'node-idle');

  // Case B: LLM ALSO returns hallucinated nodeId on delete_node -> Tier 3 safe default (NEVER delete_node!)
  const { llm: badLlm } = createMockLlm(() => JSON.stringify({
    command: 'delete_node',
    targetNodeId: 'still-hallucinated-999',
    reasonCode: 'bad_delete',
  }));
  const ctxB = createMockCtx({ magpieBaseUrl: hallucinatingMagpie.baseOrigin, llm: badLlm });
  const handlerB = createCanvasVoiceRoutingHandler(ctxB, { totalTimeoutMs: 1500, callTimeoutMs: 500 });
  const resB = await apiJson(handlerB, `/thoughtdag${CANVAS_VOICE_ROUTE_PATH}`, {
    method: 'POST',
    body: {
      utterance: '删掉不存在的那个节点',
      catalog: SAMPLE_CATALOG,
    },
  });
  assert.equal(resB.status, 200);
  assert.equal(resB.body.ok, true);
  assert.equal(resB.body.tier, 'safe_default');
  assert.equal(resB.body.driver, 'fallback');
  // Unique selected node in SAMPLE_CATALOG is node-running (running: true) -> queue_followup
  assert.equal(resB.body.decision.command, 'queue_followup');
  assert.equal(resB.body.decision.targetNodeId, 'node-running');
  assert.equal(resB.body.decision.highImpact, false);
});

test('Tier 3 safe default when both Fast Decision and LLM are unavailable covers running selected, idle selected, and no selection safely', async () => {
  const ctx = createMockCtx(); // neither Magpie nor LLM available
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

  // Verify registerCanvasVoiceRouting registers route cleanly on both webServer and connection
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
