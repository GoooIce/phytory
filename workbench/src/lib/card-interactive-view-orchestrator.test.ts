import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeCardViewResponseFingerprint,
  sliceMarkdownForCardView,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import {
  CARD_VIEW_AUDIT_PATH,
  CARD_VIEW_DECIDE_PATH,
  CARD_VIEW_MODELS_PATH,
  createCardInteractiveViewClient,
  type CardInteractiveViewClient,
  type CardViewAuditSummary,
  type CardViewDecideRequest,
  type CardViewDecideResponse,
  type CardViewFetchResult,
  type CardViewModelsSnapshot,
} from './card-interactive-view-client.ts';
import {
  CARD_VIEW_REGENERATE_EVENT,
  createCardInteractiveViewOrchestrator,
} from './card-interactive-view-orchestrator.ts';
import { createWorkbenchProject, listPersistedProjects } from './graph-storage.ts';
import { DEFAULT_CANVAS_TITLE, decodeGraph, type WorkbenchNode } from './model.ts';
import { useWorkbench } from '../store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const originalIndexedDB = globalThis.indexedDB;
const database = new Map<unknown, unknown>();

const STRUCTURED_LONG_RESPONSE = [
  '基于重复测量设计、缺失机制与样本量分布，建议先按以下三种主流分析方案对比适用前提与统计功效。',
  '',
  '| 分析方案 | 适用前提 | 优势 | 局限 |',
  '| --- | --- | --- | --- |',
  '| 线性混合效应模型 (LMM) | 随机缺失 (MAR)、不平衡时间点 | 直接建模个体随机斜率与截距 | 需检验残差正态性 |',
  '| 广义估计方程 (GEE) | 关注群体平均效应 | 对工作相关矩阵误设较稳健 | 仅对完全随机缺失一致 |',
  '| 重复测量方差分析 | 完整平衡设计、球形假设 | 计算直观易于汇报 | 任一时间点缺失即整例剔除 |',
  '',
  '### 推荐执行步骤',
  '1. 先绘制各组随访轨迹与缺失比例热图，核查是否存在非随机脱落。',
  '2. 拟合包含随机截距与随机斜率的 LMM 主模型，并用似然比检验确认随机效应结构。',
  '3. 用多重插补或 GEE 做敏感性分析，核对主效应置信区间方向一致。',
  '',
  '如果你愿意，我可以继续帮你：先写一段 R `lme4` 建模代码，还是先检查你的缺失机制与样本量？',
].join('\n');

const SHORT_PLAIN_RESPONSE = '建议优先使用线性混合效应模型处理不平衡纵向随访数据，能够直接纳入随机截距和缺失时间点。';

function installMemoryIndexedDB(): void {
  const open = () => {
    const request: {
      result?: unknown;
      error?: unknown;
      onupgradeneeded?: () => void;
      onsuccess?: () => void;
      onerror?: () => void;
    } = {};
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({}),
      transaction: (_names: unknown, _mode?: IDBTransactionMode) => {
        const tx: {
          error?: unknown;
          oncomplete?: () => void;
          onabort?: () => void;
          onerror?: () => void;
          abort: () => void;
          objectStore: () => unknown;
        } = {
          abort() {
            queueMicrotask(() => tx.onabort?.());
          },
          objectStore() {
            let pending = 0;
            const settle = () => {
              if (pending === 0) queueMicrotask(() => tx.oncomplete?.());
            };
            return {
              transaction: tx,
              get(key: IDBValidKey) {
                pending += 1;
                const req: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
                queueMicrotask(() => {
                  req.result = structuredClone(database.get(key));
                  req.onsuccess?.();
                  pending -= 1;
                  settle();
                });
                return req;
              },
              put(value: unknown, key: IDBValidKey) {
                database.set(key, structuredClone(value));
                return {};
              },
              delete(key: IDBValidKey) {
                database.delete(key);
                return {};
              },
            };
          },
        };
        return tx;
      },
    };
    queueMicrotask(() => {
      request.result = db;
      request.onsuccess?.();
    });
    return request;
  };
  Object.defineProperty(globalThis, 'indexedDB', { value: { open }, configurable: true, writable: true });
}

function buildNode(id: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}): WorkbenchNode {
  const decoded = decodeGraph({
    nodes: [{ id, position: { x: 40, y: 80 }, ...extra, data }],
  });
  assert.ok(decoded?.nodes[0]);
  return decoded.nodes[0];
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function createMockEventTarget() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (!listener) return;
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (!listener) return;
      listeners.get(type)?.delete(listener);
    },
    dispatch(event: Event) {
      for (const listener of listeners.get(event.type) ?? []) {
        if (typeof listener === 'function') listener(event);
        else listener.handleEvent(event);
      }
    },
  };
}

function makeStubClient(handlers: {
  onDecide?: (req: CardViewDecideRequest) => Promise<CardViewFetchResult<CardViewDecideResponse>> | CardViewFetchResult<CardViewDecideResponse>;
  onModels?: () => Promise<CardViewFetchResult<CardViewModelsSnapshot>> | CardViewFetchResult<CardViewModelsSnapshot>;
  onAudit?: () => Promise<CardViewFetchResult<CardViewAuditSummary>> | CardViewFetchResult<CardViewAuditSummary>;
} = {}) {
  const decideCalls: CardViewDecideRequest[] = [];
  const client: CardInteractiveViewClient = {
    async fetchModels() {
      if (handlers.onModels) return handlers.onModels();
      return {
        ok: true,
        data: {
          ok: true,
          magpieConnected: true,
          magpieOrigin: 'http://127.0.0.1:3425',
          decisionModels: [
            { id: 'clef-flash', name: 'clef-flash', provider: 'magpie', isGroup: false, endpoints: ['/v1/decisions'] },
          ],
          llmFallbackAvailable: true,
        },
      };
    },
    async requestDecision(request) {
      decideCalls.push(structuredClone(request));
      if (handlers.onDecide) return handlers.onDecide(request);
      const sliced = sliceMarkdownForCardView(request.response);
      const tableBlock = sliced.blocks.find((b) => b.rawKind === 'table');
      const checklistBlock = sliced.blocks.find((b) => b.rawKind === 'checklist');
      const selectedBlocks = [
        ...(tableBlock ? [{ blockId: tableBlock.id, widgetKind: 'option_matrix' as const }] : []),
        ...(checklistBlock ? [{ blockId: checklistBlock.id, widgetKind: 'action_checklist' as const }] : []),
      ].slice(0, 2);
      return {
        ok: true,
        data: {
          ok: true,
          status: selectedBlocks.length > 0 ? 'upgraded' : 'kept_compact',
          mode: selectedBlocks.length > 0 ? 'interactive' : 'compact_text',
          driver: 'decisions',
          model: request.decisionModel || 'clef-flash',
          reason: selectedBlocks.length > 0 ? 'ok' : 'no_structured_blocks',
          responseFingerprint: sliced.responseFingerprint,
          selectedBlocks,
          upgradeProbability: 0.91,
          usage: { inputTokens: 420, outputTokens: 0 },
          durationMs: 148,
        },
      };
    },
    async fetchAudit() {
      if (handlers.onAudit) return handlers.onAudit();
      return {
        ok: true,
        data: {
          ok: true,
          totalCalls: 0,
          upgradedCount: 0,
          keptCompactCount: 0,
          fallbackCount: 0,
          errorCount: 0,
          driverCounts: { decisions: 0, systemone: 0, llm: 0, fallback: 0 },
          avgDurationMs: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          recentEvents: [],
        },
      };
    },
  };
  return { client, decideCalls };
}

async function seedProjectInStore(options: {
  name?: string;
  nodes?: WorkbenchNode[];
  cardInteractiveViewEnabled?: boolean;
  cardViewDecisionStrategy?: 'auto' | 'magpie_only' | 'custom_systemone';
  cardViewDecisionModel?: string;
  cardViewFallbackModel?: string;
  cardViewCustomEndpoint?: string;
  autoTitleModel?: string;
} = {}): Promise<string> {
  const projectId = await createWorkbenchProject(options.name ?? DEFAULT_CANVAS_TITLE);
  const projects = await listPersistedProjects();
  const meta = projects.find((entry) => entry.id === projectId);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    readOnly: false,
    recordPresentation: false,
    tutorialActive: false,
    switchingProject: false,
    projectRecovery: null,
    projectId,
    projectName: meta?.name ?? DEFAULT_CANVAS_TITLE,
    projects,
    nodes: options.nodes ?? [],
    edges: [],
    toasts: [],
    cardInteractiveViewEnabled: options.cardInteractiveViewEnabled ?? true,
    cardViewDecisionStrategy: options.cardViewDecisionStrategy ?? 'auto',
    cardViewDecisionModel: options.cardViewDecisionModel ?? '',
    cardViewFallbackModel: options.cardViewFallbackModel ?? '',
    cardViewCustomEndpoint: options.cardViewCustomEndpoint ?? '',
    autoTitleModel: options.autoTitleModel ?? '',
  });
  return projectId;
}

beforeEach(() => {
  database.clear();
  installMemoryIndexedDB();
  useWorkbench.setState({
    ready: false,
    source: null,
    readOnly: false,
    recordPresentation: false,
    tutorialActive: false,
    switchingProject: false,
    projectRecovery: null,
    projectId: null,
    projectName: null,
    projects: [],
    nodes: [],
    edges: [],
    toasts: [],
    cardInteractiveViewEnabled: true,
    cardViewDecisionStrategy: 'auto',
    cardViewDecisionModel: '',
    cardViewFallbackModel: '',
    cardViewCustomEndpoint: '',
    autoTitleModel: '',
  });
});

after(() => {
  Object.defineProperty(globalThis, 'indexedDB', { value: originalIndexedDB, configurable: true, writable: true });
});

test('card-interactive-view HTTP client targets exact routes with same-origin credentials and degrades gracefully offline', async () => {
  const seen: Array<{ url: string; method?: string; credentials?: RequestCredentials; body?: unknown }> = [];
  const fingerprint = computeCardViewResponseFingerprint(STRUCTURED_LONG_RESPONSE);
  const client = createCardInteractiveViewClient({
    baseUrl: 'http://127.0.0.1:3092',
    fetchImpl: async (input, init) => {
      seen.push({
        url: input,
        method: init?.method,
        credentials: init?.credentials,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (input.includes(CARD_VIEW_MODELS_PATH)) {
        return new Response(JSON.stringify({
          ok: true,
          magpieConnected: true,
          magpieOrigin: 'http://127.0.0.1:3425',
          decisionModels: [
            { id: 'clef-flash', name: 'clef-flash', provider: 'magpie', isGroup: false, endpoints: ['/v1/decisions'] },
            { id: 'default-decider', name: 'default-decider', provider: 'magpie', isGroup: true, endpoints: ['/v1/decisions'] },
          ],
          llmFallbackAvailable: true,
        }), { status: 200 });
      }
      if (input.includes(CARD_VIEW_DECIDE_PATH)) {
        return new Response(JSON.stringify({
          ok: true,
          status: 'upgraded',
          mode: 'interactive',
          driver: 'decisions',
          model: 'clef-flash',
          reason: 'ok',
          responseFingerprint: fingerprint,
          selectedBlocks: [{ blockId: 'B0', widgetKind: 'option_matrix' }],
          upgradeProbability: 0.88,
          usage: { inputTokens: 512, outputTokens: 0 },
          durationMs: 132,
        }), { status: 200 });
      }
      if (input.includes(CARD_VIEW_AUDIT_PATH)) {
        return new Response(JSON.stringify({
          ok: true,
          totalCalls: 5,
          upgradedCount: 4,
          keptCompactCount: 1,
          fallbackCount: 0,
          errorCount: 0,
          driverCounts: { decisions: 4, systemone: 0, llm: 1, fallback: 0 },
          avgDurationMs: 165,
          totalInputTokens: 2100,
          totalOutputTokens: 48,
          recentEvents: [
            {
              timestamp: '2026-12-03T08:30:00.000Z',
              status: 'upgraded',
              driver: 'decisions',
              model: 'clef-flash',
              durationMs: 132,
              inputTokens: 512,
              outputTokens: 0,
              selectedWidgets: ['option_matrix'],
              reason: 'ok',
            },
          ],
        }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const modelsRes = await client.fetchModels({ refresh: true });
  assert.equal(modelsRes.ok, true);
  assert.equal(modelsRes.data.decisionModels.length, 2);
  assert.equal(modelsRes.data.decisionModels[1].isGroup, true);

  const decideRes = await client.requestDecision({
    question: '纵向随访数据该如何选分析方法？',
    response: STRUCTURED_LONG_RESPONSE,
    strategy: 'auto',
    decisionModel: 'clef-flash',
    fallbackModelOverride: { provider: 'deepseek-account', model: 'deepseek-chat' },
  });
  assert.equal(decideRes.ok, true);
  assert.equal(decideRes.data.status, 'upgraded');
  assert.equal(decideRes.data.driver, 'decisions');
  assert.deepEqual(decideRes.data.selectedBlocks, [{ blockId: 'B0', widgetKind: 'option_matrix' }]);

  const auditRes = await client.fetchAudit({ limit: 16 });
  assert.equal(auditRes.ok, true);
  assert.equal(auditRes.data.totalCalls, 5);
  assert.equal(auditRes.data.avgDurationMs, 165);

  assert.equal(seen.length, 3);
  assert.equal(seen[0].url, `http://127.0.0.1:3092${CARD_VIEW_MODELS_PATH}?refresh=1`);
  assert.equal(seen[0].credentials, 'same-origin');
  assert.equal(seen[1].url, `http://127.0.0.1:3092${CARD_VIEW_DECIDE_PATH}`);
  assert.equal(seen[1].method, 'POST');
  assert.equal(seen[1].credentials, 'same-origin');
  assert.equal(seen[2].url, `http://127.0.0.1:3092${CARD_VIEW_AUDIT_PATH}?limit=16`);

  // Graceful offline degradation (no unhandled rejections)
  const offlineClient = createCardInteractiveViewClient({
    baseUrl: 'http://127.0.0.1:3092',
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  const offlineModels = await offlineClient.fetchModels();
  const offlineDecide = await offlineClient.requestDecision({ response: STRUCTURED_LONG_RESPONSE });
  const offlineAudit = await offlineClient.fetchAudit();
  assert.equal(offlineModels.ok, false);
  assert.equal(offlineDecide.ok, false);
  assert.equal(offlineAudit.ok, false);
});

test('Zero streaming calls and single async upgrade on running -> completed without mutating response or history', async () => {
  const fixedNow = new Date('2026-12-03T10:15:00.000Z');
  await seedProjectInStore({
    autoTitleModel: 'harness/agent/deepseek-account/deepseek-chat',
    cardViewDecisionModel: 'clef-flash',
  });
  const { client, decideCalls } = makeStubClient();
  const orchestrator = createCardInteractiveViewOrchestrator({
    client,
    now: () => fixedNow,
    eventTarget: null,
  });
  orchestrator.start();
  try {
    // 1. Streaming / waiting / draft / error / cancelled states produce ZERO calls
    const streamingNode = buildNode('n-stream', {
      kind: 'thought',
      isRoot: true,
      question: '纵向随访数据该如何选择统计方法？',
      response: STRUCTURED_LONG_RESPONSE.slice(0, 180),
      dshTurnState: 'running',
      canvasAnswerLive: true,
    });
    const erroredNode = buildNode('n-err', {
      kind: 'thought',
      question: '异常节点',
      response: STRUCTURED_LONG_RESPONSE,
      dshTurnState: 'error',
    });
    const cancelledNode = buildNode('n-cancel', {
      kind: 'thought',
      question: '已取消节点',
      response: STRUCTURED_LONG_RESPONSE,
      dshTurnState: 'cancelled',
    });
    useWorkbench.setState((state) => ({
      nodes: [...state.nodes, streamingNode, erroredNode, cancelledNode],
    }));
    await orchestrator.waitForIdle();
    assert.equal(decideCalls.length, 0, 'streaming/error/cancelled nodes must make zero calls');

    // Update streaming chunks while still running -> still ZERO calls
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'n-stream'
        ? { ...n, data: { ...n.data, response: STRUCTURED_LONG_RESPONSE, dshTurnState: 'running', canvasAnswerLive: true } }
        : n)),
    }));
    await orchestrator.waitForIdle();
    assert.equal(decideCalls.length, 0, 'streaming updates while running must make zero calls');

    // 2. Transition running -> completed fires exactly 1 decision call
    const historyUndoBefore = useWorkbench.getState().history.undoStack.length;
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'n-stream'
        ? { ...n, data: { ...n.data, response: STRUCTURED_LONG_RESPONSE, dshTurnState: 'completed', canvasAnswerLive: false } }
        : n)),
    }));
    await orchestrator.waitForIdle();

    assert.equal(decideCalls.length, 1, 'completed transition must fire exactly 1 call');
    assert.equal(decideCalls[0].strategy, 'auto');
    assert.equal(decideCalls[0].decisionModel, 'clef-flash');
    assert.deepEqual(decideCalls[0].fallbackModelOverride, {
      provider: 'deepseek-account',
      model: 'deepseek-chat',
    });

    const liveNode = useWorkbench.getState().nodes.find((n) => n.id === 'n-stream');
    assert.ok(liveNode);
    assert.equal(liveNode.data.response, STRUCTURED_LONG_RESPONSE, 'response must remain completely untouched');
    assert.equal(useWorkbench.getState().history.undoStack.length, historyUndoBefore, 'cardInteractiveView write must not pollute undo history');
    assert.ok(liveNode.data.cardInteractiveView);
    assert.equal(liveNode.data.cardInteractiveView.version, 1);
    assert.equal(liveNode.data.cardInteractiveView.mode, 'interactive');
    assert.equal(liveNode.data.cardInteractiveView.driver, 'decisions');
    assert.equal(liveNode.data.cardInteractiveView.model, 'clef-flash');
    assert.equal(liveNode.data.cardInteractiveView.decidedAt, fixedNow.toISOString());
    assert.equal(
      liveNode.data.cardInteractiveView.responseFingerprint,
      computeCardViewResponseFingerprint(STRUCTURED_LONG_RESPONSE),
    );
    assert.equal(liveNode.data.cardInteractiveView.selectedBlocks.length, 2);

    // Unrelated node update does NOT re-fire decision for already-decided node
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'n-stream' ? { ...n, position: { x: 120, y: 160 } } : n)),
    }));
    await orchestrator.waitForIdle();
    assert.equal(decideCalls.length, 1);
  } finally {
    orchestrator.stop();
  }
});

test('Short plain response (direct_text) and disabled toggle produce ZERO calls', async () => {
  await seedProjectInStore({ cardInteractiveViewEnabled: true });
  const { client, decideCalls } = makeStubClient();
  const orchestrator = createCardInteractiveViewOrchestrator({ client, eventTarget: null });
  orchestrator.start();
  try {
    const shortRunning = buildNode('n-short', {
      kind: 'thought',
      question: '一句话建议',
      response: '',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, shortRunning] }));
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'n-short'
        ? { ...n, data: { ...n.data, response: SHORT_PLAIN_RESPONSE, dshTurnState: 'completed' } }
        : n)),
    }));
    await orchestrator.waitForIdle();
    assert.equal(decideCalls.length, 0, 'direct_text short response must make zero calls');

    // Disable master toggle -> long structured completion makes zero calls
    useWorkbench.setState({ cardInteractiveViewEnabled: false });
    const longRunning = buildNode('n-disabled', {
      kind: 'thought',
      question: '关闭开关后的长回答',
      response: '',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, longRunning] }));
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'n-disabled'
        ? { ...n, data: { ...n.data, response: STRUCTURED_LONG_RESPONSE, dshTurnState: 'completed' } }
        : n)),
    }));
    await orchestrator.waitForIdle();
    assert.equal(decideCalls.length, 0, 'disabled cardInteractiveViewEnabled must suppress automatic calls');
  } finally {
    orchestrator.stop();
  }
});

test('Zero historical backfill: loading and switching canvases with pre-existing completed long nodes fires ZERO calls', async () => {
  const { client, decideCalls } = makeStubClient();
  const orchestrator = createCardInteractiveViewOrchestrator({ client, eventTarget: null });
  orchestrator.start();
  try {
    await seedProjectInStore({
      name: '历史画布一',
      nodes: [
        buildNode('hist-1', {
          kind: 'thought',
          isRoot: true,
          question: '历史问题一',
          response: STRUCTURED_LONG_RESPONSE,
          dshTurnState: 'completed',
        }),
      ],
    });
    await orchestrator.waitForIdle();
    assert.equal(decideCalls.length, 0, 'initial load of historical completed nodes must fire zero calls');

    // Switch to another canvas containing pre-existing completed long nodes
    useWorkbench.setState({ switchingProject: true });
    await seedProjectInStore({
      name: '历史画布二',
      nodes: [
        buildNode('hist-2', {
          kind: 'thought',
          isRoot: true,
          question: '历史问题二',
          response: STRUCTURED_LONG_RESPONSE,
          dshTurnState: 'completed',
        }),
      ],
    });
    await orchestrator.waitForIdle();
    assert.equal(decideCalls.length, 0, 'switching projects with historical completed nodes must fire zero calls');
  } finally {
    orchestrator.stop();
  }
});

test('Anti-race guard drops stale writes when response mutates or project switches in-flight', async () => {
  await seedProjectInStore({ name: '画布 A' });
  const d1 = createDeferred<CardViewFetchResult<CardViewDecideResponse>>();
  const d2 = createDeferred<CardViewFetchResult<CardViewDecideResponse>>();
  let callIndex = 0;
  const { client } = makeStubClient({
    onDecide: () => {
      callIndex += 1;
      return callIndex === 1 ? d1.promise : d2.promise;
    },
  });
  const orchestrator = createCardInteractiveViewOrchestrator({ client, eventTarget: null });
  orchestrator.start();
  try {
    // Case 1: response mutates while request is in-flight
    const n1 = buildNode('race-resp', {
      kind: 'thought',
      question: '竞态正文测试',
      response: '',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, n1] }));
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'race-resp'
        ? { ...n, data: { ...n.data, response: STRUCTURED_LONG_RESPONSE, dshTurnState: 'completed' } }
        : n)),
    }));

    const sliced1 = sliceMarkdownForCardView(STRUCTURED_LONG_RESPONSE);
    const mutatedResponse = `${STRUCTURED_LONG_RESPONSE}\n\n补充说明：正文已变化。`;
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'race-resp'
        ? { ...n, data: { ...n.data, response: mutatedResponse } }
        : n)),
    }));
    d1.resolve({
      ok: true,
      data: {
        ok: true,
        status: 'upgraded',
        mode: 'interactive',
        driver: 'decisions',
        model: 'clef-flash',
        reason: 'ok',
        responseFingerprint: sliced1.responseFingerprint,
        selectedBlocks: [{ blockId: sliced1.blocks[0].id, widgetKind: sliced1.blocks[0].compatibleWidgets[0] }],
        durationMs: 120,
      },
    });
    await orchestrator.waitForIdle();
    assert.equal(
      useWorkbench.getState().nodes.find((n) => n.id === 'race-resp')?.data.cardInteractiveView,
      undefined,
      'stale response write must be aborted when response fingerprint changed in-flight',
    );

    // Case 2: project switches while request is in-flight
    const n2 = buildNode('race-proj', {
      kind: 'thought',
      question: '竞态切画布测试',
      response: '',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, n2] }));
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === 'race-proj'
        ? { ...n, data: { ...n.data, response: STRUCTURED_LONG_RESPONSE, dshTurnState: 'completed' } }
        : n)),
    }));

    useWorkbench.setState({ switchingProject: true });
    await seedProjectInStore({
      name: '画布 B',
      nodes: [
        buildNode('race-proj', {
          kind: 'thought',
          question: '画布 B 同 ID 节点',
          response: STRUCTURED_LONG_RESPONSE,
          dshTurnState: 'completed',
        }),
      ],
    });
    d2.resolve({
      ok: true,
      data: {
        ok: true,
        status: 'upgraded',
        mode: 'interactive',
        driver: 'decisions',
        model: 'clef-flash',
        reason: 'ok',
        responseFingerprint: sliced1.responseFingerprint,
        selectedBlocks: [{ blockId: sliced1.blocks[0].id, widgetKind: sliced1.blocks[0].compatibleWidgets[0] }],
        durationMs: 110,
      },
    });
    await orchestrator.waitForIdle();
    assert.equal(
      useWorkbench.getState().nodes.find((n) => n.id === 'race-proj')?.data.cardInteractiveView,
      undefined,
      'late response from previous project must never write into newly switched project',
    );
  } finally {
    orchestrator.stop();
  }
});

test('Manual wb-regenerate-card-view regenerates historical nodes, preserves localState, and emits crisp toasts', async () => {
  const histNode = buildNode('hist-regen', {
    kind: 'thought',
    isRoot: true,
    question: '历史长文节点手动触发卡面决策',
    response: STRUCTURED_LONG_RESPONSE,
    dshTurnState: 'completed',
    cardInteractiveView: {
      version: 1,
      mode: 'compact_text',
      responseFingerprint: computeCardViewResponseFingerprint(STRUCTURED_LONG_RESPONSE),
      selectedBlocks: [{ blockId: 'B0', widgetKind: 'option_matrix' }],
      driver: 'llm',
      model: 'deepseek-account/deepseek-chat',
      localState: {
        checkedStepIndices: [0, 1],
      },
    },
  });
  await seedProjectInStore({
    nodes: [histNode],
    cardViewDecisionStrategy: 'magpie_only',
    cardViewDecisionModel: 'bailian/decision-model-preview',
  });
  const eventTarget = createMockEventTarget();
  const { client, decideCalls } = makeStubClient();
  const orchestrator = createCardInteractiveViewOrchestrator({
    client,
    eventTarget,
  });
  orchestrator.start();
  try {
    // Baseline load fired zero calls
    assert.equal(decideCalls.length, 0);

    // Dispatch manual regenerate event from context menu
    eventTarget.dispatch(new CustomEvent(CARD_VIEW_REGENERATE_EVENT, {
      detail: { nodeId: 'hist-regen' },
    }));
    await orchestrator.waitForIdle();

    assert.equal(decideCalls.length, 1);
    assert.equal(decideCalls[0].strategy, 'magpie_only');
    assert.equal(decideCalls[0].decisionModel, 'bailian/decision-model-preview');

    const updated = useWorkbench.getState().nodes.find((n) => n.id === 'hist-regen');
    assert.ok(updated?.data.cardInteractiveView);
    assert.equal(updated.data.cardInteractiveView.mode, 'interactive');
    assert.equal(updated.data.cardInteractiveView.driver, 'decisions');
    assert.equal(updated.data.cardInteractiveView.model, 'bailian/decision-model-preview');
    assert.deepEqual(updated.data.cardInteractiveView.localState, { checkedStepIndices: [0, 1] });

    const toasts = useWorkbench.getState().toasts;
    assert.ok(toasts.some((t) => t.kind === 'success' && t.text.includes('已更新卡面交互视图')));
  } finally {
    orchestrator.stop();
  }
});

test('SettingsRoute CardInteractiveViewSettingsCard SSR renders routing chain, models, strategy, manual override, audit well, and zero brand/IP leaks', async () => {
  const harness = await loadTsxHarness<{
    renderStates: () => Record<string, string>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { CardInteractiveViewSettingsCard } from '../evidence/SettingsRoute.tsx';
      import { createInMemoryHostEnvironmentPort } from './host-environment-port.ts';
      import { useWorkbench } from '../store.ts';

      function withStore(patch: Record<string, unknown>, fn: () => string): string {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState() as Record<string, unknown>;
        const prev: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) prev[k] = init[k];
        Object.assign(init, patch);
        try { return fn(); } finally { Object.assign(init, prev); }
      }

      const catalog = {
        models: [
          { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
          { id: 'deepseek-account::deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek-account', providerName: 'DeepSeek' },
        ],
        defaultSelection: { provider: 'deepseek-account', model: 'deepseek-chat' },
      };
      const resolvedDefault = {
        canonicalId: 'harness/agent',
        provider: 'deepseek-account',
        model: 'deepseek-chat',
        supportsReasoning: false,
        efforts: [],
        defaultEffort: null,
      };

      export function renderStates() {
        const connectedNative = withStore({
          cardInteractiveViewEnabled: true,
          cardViewDecisionStrategy: 'auto',
          cardViewDecisionModel: '',
          cardViewFallbackModel: '',
          cardViewCustomEndpoint: '',
        }, () => renderToStaticMarkup(React.createElement(CardInteractiveViewSettingsCard, {
          modelCatalog: catalog,
          resolvedHostDefault: resolvedDefault,
          modelsLoading: false,
          locale: 'zh',
          env: createInMemoryHostEnvironmentPort({
            initialCardViewModels: {
              ok: true,
              data: {
                ok: true,
                magpieConnected: true,
                magpieOrigin: 'http://127.0.0.1:3425',
                decisionModels: [
                  { id: 'clef-flash', name: 'clef-flash', provider: 'magpie', isGroup: false, endpoints: ['/v1/decisions'] },
                  { id: 'bailian/decision-model-preview', name: 'decision-model-preview', provider: 'bailian', isGroup: false, endpoints: ['/v1/decisions'] },
                  { id: 'default-decider', name: 'default-decider', provider: 'magpie', isGroup: true, endpoints: ['/v1/decisions'] },
                ],
                llmFallbackAvailable: true,
              },
            },
            initialCardViewAudit: {
              ok: true,
              data: {
                ok: true,
                totalCalls: 42,
                upgradedCount: 28,
                keptCompactCount: 14,
                fallbackCount: 3,
                errorCount: 0,
                driverCounts: { decisions: 35, systemone: 0, llm: 4, fallback: 3 },
                avgDurationMs: 185,
                totalInputTokens: 612,
                totalOutputTokens: 0,
                recentEvents: [
                  {
                    timestamp: '2026-12-03T08:31:00.000Z',
                    status: 'upgraded',
                    driver: 'decisions',
                    model: 'clef-flash',
                    durationMs: 164,
                    inputTokens: 480,
                    outputTokens: 0,
                    selectedWidgets: ['option_matrix', 'followup_choices'],
                    reason: 'ok',
                  },
                  {
                    timestamp: '2026-12-03T08:18:00.000Z',
                    status: 'kept_compact',
                    driver: 'decisions',
                    model: 'clef-flash',
                    durationMs: 142,
                    inputTokens: 320,
                    outputTokens: 0,
                    selectedWidgets: [],
                    reason: 'model_kept_compact',
                  },
                  {
                    timestamp: '2026-12-03T07:52:00.000Z',
                    status: 'upgraded',
                    driver: 'llm',
                    model: 'deepseek-account/deepseek-chat',
                    durationMs: 890,
                    inputTokens: 540,
                    outputTokens: 42,
                    selectedWidgets: ['action_checklist'],
                    reason: 'ok',
                  },
                ],
              },
            },
          }),
        })));

        const fallbackAndManual = withStore({
          cardInteractiveViewEnabled: true,
          cardViewDecisionStrategy: 'auto',
          cardViewDecisionModel: 'custom-decider-v1',
          cardViewFallbackModel: 'harness/agent/deepseek-account/deepseek-chat',
          cardViewCustomEndpoint: '',
        }, () => renderToStaticMarkup(React.createElement(CardInteractiveViewSettingsCard, {
          modelCatalog: catalog,
          resolvedHostDefault: resolvedDefault,
          modelsLoading: false,
          locale: 'zh',
          env: createInMemoryHostEnvironmentPort({
            initialCardViewModels: {
              ok: true,
              data: {
                ok: true,
                magpieConnected: false,
                magpieOrigin: null,
                decisionModels: [],
                llmFallbackAvailable: true,
              },
            },
            initialCardViewAudit: {
              ok: true,
              data: {
                ok: true,
                totalCalls: 0,
                upgradedCount: 0,
                keptCompactCount: 0,
                fallbackCount: 0,
                errorCount: 0,
                driverCounts: { decisions: 0, systemone: 0, llm: 0, fallback: 0 },
                avgDurationMs: 0,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                recentEvents: [],
              },
            },
          }),
        })));

        const customSystemOne = withStore({
          cardInteractiveViewEnabled: true,
          cardViewDecisionStrategy: 'custom_systemone',
          cardViewDecisionModel: '',
          cardViewFallbackModel: '',
          cardViewCustomEndpoint: 'http://127.0.0.1:8094',
        }, () => renderToStaticMarkup(React.createElement(CardInteractiveViewSettingsCard, {
          modelCatalog: catalog,
          resolvedHostDefault: resolvedDefault,
          modelsLoading: false,
          locale: 'zh',
          env: createInMemoryHostEnvironmentPort({
            initialCardViewModels: {
              ok: true,
              data: {
                ok: true,
                magpieConnected: true,
                magpieOrigin: 'http://127.0.0.1:3425',
                decisionModels: [],
                llmFallbackAvailable: true,
              },
            },
            initialCardViewAudit: {
              ok: false,
              offline: true,
              error: 'Failed to fetch',
            },
          }),
        })));

        const disabledLocalOnly = withStore({
          cardInteractiveViewEnabled: false,
          cardViewDecisionStrategy: 'magpie_only',
          cardViewDecisionModel: '',
          cardViewFallbackModel: '',
          cardViewCustomEndpoint: '',
        }, () => renderToStaticMarkup(React.createElement(CardInteractiveViewSettingsCard, {
          modelCatalog: catalog,
          resolvedHostDefault: resolvedDefault,
          modelsLoading: false,
          locale: 'zh',
          env: createInMemoryHostEnvironmentPort({
            initialCardViewModels: {
              ok: false,
              offline: true,
              error: 'offline',
            },
            initialCardViewAudit: {
              ok: false,
              offline: true,
              error: 'offline',
            },
          }),
        })));

        return { connectedNative, fallbackAndManual, customSystemOne, disabledLocalOnly };
      }
    `,
  });

  try {
    const out = harness.exports.renderStates();

    // 1. Connected Magpie native state
    assert.match(out.connectedNative, /data-settings-section="card-interactive-view"/);
    assert.match(out.connectedNative, /卡面交互视图与决策模型/);
    assert.match(out.connectedNative, /data-card-view-models-refresh=""/);
    assert.match(out.connectedNative, /data-card-view-audit-refresh=""/);
    assert.match(out.connectedNative, /data-card-view-toggle=""[^>]*checked=""/);
    assert.match(out.connectedNative, /data-card-view-routing-chain=""/);
    assert.match(out.connectedNative, /已就绪 · 3 个模型/);
    assert.match(out.connectedNative, /待命/);
    assert.match(out.connectedNative, /data-card-view-strategy-group=""/);
    assert.match(out.connectedNative, /data-card-view-model-option="clef-flash"/);
    assert.match(out.connectedNative, /data-card-view-model-option="bailian\/decision-model-preview"/);
    assert.match(out.connectedNative, /data-card-view-model-option="default-decider"/);
    assert.match(out.connectedNative, /决策路由组/);
    assert.match(out.connectedNative, /零生成单次前向 · 推荐/);
    assert.match(out.connectedNative, /data-card-view-manual-model-toggle=""/);
    assert.match(out.connectedNative, /data-card-view-fallback-model-select=""/);
    assert.match(out.connectedNative, /跟随自动命名轻量模型（未配置决策模型时自动启用）/);
    assert.match(out.connectedNative, /placeholder="http:\/\/127\.0\.0\.1:8094"/);
    assert.match(out.connectedNative, /原生决策已激活/);
    assert.match(out.connectedNative, /data-card-view-stat="calls"[^>]*>[\s\S]*42/);
    assert.match(out.connectedNative, /data-card-view-stat="upgraded-compact"[^>]*>[\s\S]*28 \/ 14/);
    assert.match(out.connectedNative, /data-card-view-stat="fallback-error"[^>]*>[\s\S]*3 \/ 0/);
    assert.match(out.connectedNative, /data-card-view-stat="latency-tokens"[^>]*>[\s\S]*185 ms · 612/);
    assert.match(out.connectedNative, /option_matrix \+ followup_choices/);
    assert.doesNotMatch(out.connectedNative, /data-card-view-disabled-notice=/);

    // 2. Disconnected Magpie + manual override + active fallback
    assert.match(out.fallbackAndManual, /未连接/);
    assert.match(out.fallbackAndManual, /当前生效/);
    assert.match(out.fallbackAndManual, /data-card-view-model-empty=""/);
    assert.match(out.fallbackAndManual, /data-card-view-manual-model-active=""/);
    assert.match(out.fallbackAndManual, /custom-decider-v1/);
    assert.match(out.fallbackAndManual, /轻量兜底待命/);
    assert.match(out.fallbackAndManual, /data-card-view-audit-empty=""/);

    // 3. Custom System One auto-expands disclosure and shows configured origin
    assert.match(out.customSystemOne, /open=""[^>]*data-card-view-custom-endpoint-disclosure=""|data-card-view-custom-endpoint-disclosure=""[^>]*open=""/);
    assert.match(out.customSystemOne, /已配置 · http:\/\/127\.0\.0\.1:8094/);
    assert.match(out.customSystemOne, /未启用/);
    assert.match(out.customSystemOne, /未探测到决策模型/);

    // 4. Disabled master toggle + offline audit
    assert.match(out.disabledLocalOnly, /data-card-view-disabled-notice=""/);
    assert.match(out.disabledLocalOnly, /已关闭后台卡面交互决策；长回答在画布仅启用本地确定性限高预览，零后台模型开销。/);
    assert.match(out.disabledLocalOnly, /data-card-view-audit-offline=""/);
    assert.match(out.disabledLocalOnly, /仅本地限高预览/);

    // 5. Hard compliance checks across every rendered state
    for (const [name, html] of Object.entries(out)) {
      assert.doesNotMatch(html, /copilotkit/i, `${name} must never leak CopilotKit brand text`);
      assert.doesNotMatch(html, /\bjev\b/i, `${name} must never leak Jev brand text`);
      assert.doesNotMatch(html, /192\.168\./, `${name} must never embed RFC1918 private IPs`);
    }
  } finally {
    await harness.dispose();
  }
});
