import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CANVAS_TITLE_AUDIT_PATH,
  CANVAS_TITLE_CANVAS_PATH,
  CANVAS_TITLE_FRAME_PATH,
  CANVAS_TITLE_NODE_PATH,
  createCanvasTitleClient,
  type CanvasTitleClient,
  type CanvasTitleRequest,
  type CanvasTitleResponse,
  type FrameTitleRequest,
  type FrameTitleResponse,
  type NodeTitleRequest,
  type NodeTitleResponse,
  type TitleAuditFetchResult,
} from './canvas-title-client.ts';
import { createCanvasTitleOrchestrator } from './canvas-title-orchestrator.ts';
import { createWorkbenchProject, listPersistedProjects } from './graph-storage.ts';
import { DEFAULT_CANVAS_TITLE, decodeGraph, type WorkbenchNode } from './model.ts';
import { clearImportedSessionTitleHints } from './session-copies.ts';
import { useWorkbench } from '../store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const originalIndexedDB = globalThis.indexedDB;
const database = new Map<unknown, unknown>();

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

function makeStubClient(handlers: {
  onNode?: (req: NodeTitleRequest) => Promise<NodeTitleResponse | null> | NodeTitleResponse | null;
  onCanvas?: (req: CanvasTitleRequest) => Promise<CanvasTitleResponse | null> | CanvasTitleResponse | null;
  onFrame?: (req: FrameTitleRequest) => Promise<FrameTitleResponse | null> | FrameTitleResponse | null;
  onAudit?: (limit?: number) => Promise<TitleAuditFetchResult> | TitleAuditFetchResult;
} = {}) {
  const calls = {
    node: [] as NodeTitleRequest[],
    canvas: [] as CanvasTitleRequest[],
    frame: [] as FrameTitleRequest[],
  };
  const client: CanvasTitleClient = {
    async requestNodeTitle(payload) {
      calls.node.push(structuredClone(payload));
      if (handlers.onNode) return handlers.onNode(payload);
      return {
        ok: true,
        status: 'renamed',
        title: '对比：批次校正方法表现',
        source: 'auto',
        reason: 'ok',
        durationMs: 42,
      };
    },
    async requestCanvasTitle(payload) {
      calls.canvas.push(structuredClone(payload));
      if (handlers.onCanvas) return handlers.onCanvas(payload);
      return {
        ok: true,
        status: 'renamed',
        action: 'rename',
        title: '单细胞队列｜批次校正评估',
        source: 'auto',
        reason: 'ok',
        durationMs: 55,
      };
    },
    async requestFrameTitle(payload) {
      calls.frame.push(structuredClone(payload));
      if (handlers.onFrame) return handlers.onFrame(payload);
      return {
        ok: true,
        status: 'renamed',
        title: '对比：批次校正核心实验',
        source: 'auto',
        reason: 'ok',
        durationMs: 38,
      };
    },
    async fetchAuditSummary(limit) {
      if (handlers.onAudit) return handlers.onAudit(limit);
      return {
        ok: true,
        data: {
          ok: true,
          totalCalls: 0,
          renamedCount: 0,
          keptCount: 0,
          lockedCount: 0,
          fallbackCount: 0,
          errorCount: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          recentEvents: [],
        },
      };
    },
  };
  return { client, calls };
}

async function seedProjectInStore(options: {
  name?: string;
  titleSource?: 'fallback' | 'auto' | 'user';
  titleLocked?: boolean;
  nodes?: WorkbenchNode[];
  autoTitleEnabled?: boolean;
  autoTitleModel?: string;
} = {}): Promise<string> {
  const projectId = await createWorkbenchProject(options.name ?? DEFAULT_CANVAS_TITLE, {
    ...(options.titleSource ? { source: options.titleSource } : {}),
    ...(typeof options.titleLocked === 'boolean' ? { locked: options.titleLocked } : {}),
  });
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
    projectTitleSource: meta?.titleSource ?? null,
    projectTitleLocked: meta?.titleLocked === true,
    projects,
    nodes: options.nodes ?? [],
    edges: [],
    autoTitleEnabled: options.autoTitleEnabled ?? true,
    autoTitleModel: options.autoTitleModel ?? '',
  });
  return projectId;
}

beforeEach(() => {
  database.clear();
  clearImportedSessionTitleHints();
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
    projectTitleSource: null,
    projectTitleLocked: false,
    projects: [],
    nodes: [],
    edges: [],
    autoTitleEnabled: true,
    autoTitleModel: '',
  });
});

after(() => {
  Object.defineProperty(globalThis, 'indexedDB', { value: originalIndexedDB, configurable: true, writable: true });
});

test('canvas-title HTTP client targets exact host routes with same-origin credentials and degrades gracefully offline', async () => {
  const seen: Array<{ url: string; method?: string; credentials?: RequestCredentials; body?: unknown }> = [];
  const client = createCanvasTitleClient({
    baseUrl: 'http://127.0.0.1:3092',
    fetcher: async (input, init) => {
      seen.push({
        url: input,
        method: init?.method,
        credentials: init?.credentials,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (input.includes(CANVAS_TITLE_NODE_PATH)) {
        return new Response(JSON.stringify({ ok: true, status: 'renamed', title: '分析：差异表达检验', source: 'auto', reason: 'ok', durationMs: 25 }), { status: 200 });
      }
      if (input.includes(CANVAS_TITLE_CANVAS_PATH)) {
        return new Response(JSON.stringify({ ok: true, status: 'kept', action: 'keep', title: '耐盐研究｜主线验证', source: 'auto', reason: 'model_kept', durationMs: 31 }), { status: 200 });
      }
      if (input.includes(CANVAS_TITLE_FRAME_PATH)) {
        return new Response(JSON.stringify({ ok: true, status: 'renamed', title: '实验：对照分组评估', source: 'auto', reason: 'ok', durationMs: 19 }), { status: 200 });
      }
      if (input.includes(CANVAS_TITLE_AUDIT_PATH)) {
        return new Response(JSON.stringify({
          ok: true,
          totalCalls: 3,
          renamedCount: 2,
          keptCount: 1,
          lockedCount: 0,
          fallbackCount: 0,
          errorCount: 0,
          totalInputTokens: 420,
          totalOutputTokens: 64,
          recentEvents: [],
        }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const nodeRes = await client.requestNodeTitle({ question: '测试问题', modelOverride: null });
  assert.equal(nodeRes?.title, '分析：差异表达检验');
  assert.equal((seen[0].body as Record<string, unknown>).modelOverride, undefined);
  assert.equal(seen[0].url, `http://127.0.0.1:3092${CANVAS_TITLE_NODE_PATH}`);
  assert.equal(seen[0].credentials, 'same-origin');

  const canvasRes = await client.requestCanvasTitle({
    currentTitle: '耐盐研究｜主线验证',
    nodesSummary: [{ title: '分析：差异表达检验' }],
    modelOverride: { provider: 'deepseek-account', model: 'deepseek-chat' },
  });
  assert.equal(canvasRes?.action, 'keep');
  assert.deepEqual((seen[1].body as Record<string, unknown>).modelOverride, {
    provider: 'deepseek-account',
    model: 'deepseek-chat',
  });

  const frameRes = await client.requestFrameTitle({ nodeTitles: ['分析：差异表达检验'] });
  assert.equal(frameRes?.title, '实验：对照分组评估');

  const auditRes = await client.fetchAuditSummary(10);
  assert.equal(auditRes.ok, true);
  if (auditRes.ok) {
    assert.equal(auditRes.data.totalInputTokens, 420);
  }

  // Offline / network throw / non-JSON degradation must never throw unhandled errors
  const offlineClient = createCanvasTitleClient({
    baseUrl: 'http://127.0.0.1:3092',
    fetcher: async () => { throw new TypeError('Failed to fetch'); },
  });
  assert.equal(await offlineClient.requestNodeTitle({ question: 'offline' }), null);
  assert.equal(await offlineClient.requestCanvasTitle({ nodesSummary: [{ title: 'x' }] }), null);
  assert.equal(await offlineClient.requestFrameTitle({ nodeTitles: ['x'] }), null);
  const offlineAudit = await offlineClient.fetchAuditSummary();
  assert.equal(offlineAudit.ok, false);
  if (!offlineAudit.ok) assert.equal(offlineAudit.offline, true);

  const badJsonClient = createCanvasTitleClient({
    baseUrl: 'http://127.0.0.1:3092',
    fetcher: async () => new Response('<html>502 Bad Gateway</html>', { status: 200 }),
  });
  assert.equal(await badJsonClient.requestNodeTitle({ question: 'bad-json' }), null);
  assert.equal((await badJsonClient.fetchAuditSummary()).ok, false);
});

test('Thought Node lifecycle: instant deterministic fallback on send, 1 LLM call ONLY on completed, zero on error/cancelled, replayOf baseline forwarding', async () => {
  await seedProjectInStore();
  const { client, calls } = makeStubClient({
    onNode: async (req) => ({
      ok: true,
      status: 'renamed',
      title: req.replayBaseTitle ? `${req.replayBaseTitle} V2` : '对比：ComBat与Harmony批次校正',
      source: 'auto',
      reason: 'ok',
      durationMs: 30,
    }),
  });
  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();
  try {
    // 1. Sending question -> immediate deterministic fallback, ZERO LLM calls
    const runningNode = buildNode('t1', {
      kind: 'thought',
      isRoot: true,
      question: '请对比 ComBat 与 Harmony 在多队列单细胞批次校正上的效果',
      response: '',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, runningNode] }));
    const afterSend = useWorkbench.getState().nodes.find((n) => n.id === 't1');
    assert.ok(afterSend?.data.displayTitle && afterSend.data.displayTitle.includes('：'), 'instant fallback applied on send');
    assert.equal(afterSend?.data.titleSource, 'fallback');
    assert.equal(afterSend?.data.titleLocked, false);
    assert.equal(calls.node.length, 0, 'zero LLM calls while running');

    // 2. Error & cancelled nodes -> zero LLM calls, fallback preserved
    const errNode = buildNode('t-err', {
      kind: 'thought',
      question: '验证低质量样本过滤脚本',
      dshTurnState: 'running',
    });
    const cancelNode = buildNode('t-cancel', {
      kind: 'thought',
      question: '整理差异基因富集通路表',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, errNode, cancelNode] }));
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (
        n.id === 't-err'
          ? { ...n, data: { ...n.data, dshTurnState: 'error' as const } }
          : n.id === 't-cancel'
            ? { ...n, data: { ...n.data, dshTurnState: 'cancelled' as const } }
            : n
      )),
    }));
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 0, 'error and cancelled turns must fire zero LLM calls');
    assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 't-err')?.data.titleSource, 'fallback');
    assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 't-cancel')?.data.titleSource, 'fallback');

    // 3. t1 transitions to completed -> 1 LLM call upgrades to auto title without mutating question/response
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (
        n.id === 't1'
          ? {
              ...n,
              data: {
                ...n.data,
                dshTurnState: 'completed' as const,
                response: 'Harmony 在保留亚群结构上更稳健，ComBat 在小样本批次线性校正更快。',
                summary: 'Harmony 保留亚群结构更稳健',
              },
            }
          : n
      )),
    }));
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 1);
    const completedT1 = useWorkbench.getState().nodes.find((n) => n.id === 't1');
    assert.equal(completedT1?.data.displayTitle, '对比：ComBat与Harmony批次校正');
    assert.equal(completedT1?.data.titleSource, 'auto');
    assert.equal(completedT1?.data.titleLocked, false);
    assert.equal(completedT1?.data.question, '请对比 ComBat 与 Harmony 在多队列单细胞批次校正上的效果');

    // Subsequent UI edits (collapse) do NOT re-trigger LLM call
    useWorkbench.getState().toggleCollapse('t1');
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 1, 'completed node must not re-fire LLM call on collapse');

    // 4. Comparative Replay (`replayOf`) forwards baseline title & existing sibling titles
    const siblingReplay = buildNode('t1-r1', {
      kind: 'thought',
      question: '改用更高分辨率参数重跑批次校正',
      displayTitle: '对比：ComBat与Harmony批次校正（高分辨率）',
      titleSource: 'auto',
      replayOf: 't1',
      dshTurnState: 'completed',
      response: '已完成',
    });
    // Add existing sibling directly as auto-titled, then trigger new replay node
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, siblingReplay] }));
    const replayNode = buildNode('t1-r2', {
      kind: 'thought',
      question: '请对比 ComBat 与 Harmony 在多队列单细胞批次校正上的效果',
      replayOf: 't1',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, replayNode] }));
    const replayFallback = useWorkbench.getState().nodes.find((n) => n.id === 't1-r2')?.data.displayTitle;
    assert.match(replayFallback ?? '', /V2$/, 'replay deterministic fallback uses V2 suffix');

    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (
        n.id === 't1-r2'
          ? { ...n, data: { ...n.data, dshTurnState: 'completed' as const, response: '使用新模型得到一致排序。' } }
          : n
      )),
    }));
    await orchestrator.waitForIdle();
    const replayCall = calls.node.at(-1);
    assert.equal(replayCall?.replayBaseTitle, '对比：ComBat与Harmony批次校正');
    assert.deepEqual(replayCall?.existingSiblingTitles, ['对比：ComBat与Harmony批次校正（高分辨率）']);
    assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 't1-r2')?.data.displayTitle, '对比：ComBat与Harmony批次校正 V2');
  } finally {
    orchestrator.stop();
  }
});

test('Canvas Title lifecycle: first naming, workspace dedup, confirmation/greeting skip, 3-node threshold, keep/rename, root branch / frame / work item triggers, imported session clue', async () => {
  // Create peer canvases in same workspace and different workspace to verify conflictingTitles scoping
  const sameWsPeerId = await createWorkbenchProject('耐盐队列｜基因表达筛选', { source: 'auto', locked: false });
  const otherWsPeerId = await createWorkbenchProject('蛋白折叠｜结构预测基准', { source: 'auto', locked: false });
  const projectId = await seedProjectInStore();

  const workspaceMap = new Map<string, string>([
    [projectId, 'ws-rice'],
    [sameWsPeerId, 'ws-rice'],
    [otherWsPeerId, 'ws-protein'],
  ]);

  let canvasCallIndex = 0;
  const { client, calls } = makeStubClient({
    onCanvas: async (req) => {
      canvasCallIndex += 1;
      if (canvasCallIndex === 1) {
        return {
          ok: true,
          status: 'renamed',
          action: 'rename',
          title: '水稻耐盐｜转录组批次校正',
          source: 'auto',
          reason: 'ok',
          durationMs: 44,
        };
      }
      if (canvasCallIndex === 2) {
        return {
          ok: true,
          status: 'kept',
          action: 'keep',
          title: req.currentTitle ?? '水稻耐盐｜转录组批次校正',
          source: 'auto',
          reason: 'model_kept',
          durationMs: 36,
        };
      }
      return {
        ok: true,
        status: 'renamed',
        action: 'rename',
        title: '水稻耐盐｜批次校正与耐盐靶点',
        source: 'auto',
        reason: 'ok',
        durationMs: 49,
      };
    },
  });

  const orchestrator = createCanvasTitleOrchestrator({
    client,
    resolveWorkspaceContext: () => ({ workspaceId: 'ws-rice', workspaceName: '水稻实验室' }),
    resolveProjectWorkspaceId: (pid) => workspaceMap.get(pid),
  });
  orchestrator.start();

  try {
    // 1. Greeting & confirmation-only turns must NOT trigger canvas naming
    const greet = buildNode('g1', { kind: 'thought', question: '你好', response: '你好，请问研究什么？', dshTurnState: 'completed' });
    const ack = buildNode('g2', { kind: 'thought', question: '好的', response: '明白。', dshTurnState: 'completed' });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, greet, ack] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 0, 'greeting and confirmation turns must not name canvas');
    assert.equal(useWorkbench.getState().projectName, DEFAULT_CANVAS_TITLE);

    // 2. First substantive completed node triggers first canvas naming with workspaceName & same-workspace conflictingTitles
    const first = buildNode('n1', {
      kind: 'thought',
      isRoot: true,
      question: '分析水稻耐盐转录组样本在三批测序中的批次偏移',
      response: 'PCA 显示第一主成分主要由测序批次贡献。',
      dshTurnState: 'completed',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, first] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 1);
    assert.equal(calls.canvas[0].workspaceName, '水稻实验室');
    assert.deepEqual(calls.canvas[0].conflictingTitles, ['耐盐队列｜基因表达筛选']);
    assert.equal(useWorkbench.getState().projectName, '水稻耐盐｜转录组批次校正');
    assert.equal(useWorkbench.getState().projectTitleSource, 'auto');
    assert.equal(useWorkbench.getState().projectTitleLocked, false);

    // 3. Subsequent child nodes: 1st & 2nd substantive + confirmation-only -> ZERO re-eval calls
    const child1 = buildNode('c1', { kind: 'thought', isRoot: false, question: '检查 ComBat 校正后的主成分方差解释率', response: '批次贡献降至 4%。', dshTurnState: 'completed' });
    const child2 = buildNode('c2', { kind: 'thought', isRoot: false, question: '核对盐胁迫阳性标记基因的表达保留情况', response: 'OsHKT1 保持显著上调。', dshTurnState: 'completed' });
    const childAck = buildNode('c-ack', { kind: 'thought', isRoot: false, question: '继续', response: '已继续。', dshTurnState: 'completed' });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, child1] }));
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, child2] }));
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, childAck] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 1, 'fewer than 3 new substantive nodes must not trigger re-evaluation');

    // 4. Typing a draft root branch must NOT trigger re-evaluation mid-typing
    const draftRoot = buildNode('r-draft', {
      kind: 'thought',
      isRoot: true,
      question: '探索耐盐候选',
      dshTurnState: 'draft',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, draftRoot] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 1, 'draft root node must not trigger re-evaluation before completion');

    // 5. 3rd new substantive completed node crosses threshold -> triggers re-eval -> `keep` preserves title & persists titleAutoState
    const child3 = buildNode('c3', { kind: 'thought', isRoot: false, question: '评估 DESeq2 差异基因在校正前后的重叠率', response: '重叠率达 86%。', dshTurnState: 'completed' });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, child3] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 2);
    assert.equal(useWorkbench.getState().projectName, '水稻耐盐｜转录组批次校正', 'keep must preserve existing canvas name');
    const persistedAfterKeep = (await listPersistedProjects()).find((p) => p.id === projectId);
    assert.ok(persistedAfterKeep?.titleAutoState?.evaluatedAt);
    assert.equal(persistedAfterKeep?.titleAutoState?.evaluatedNodeCount, 4);
    assert.ok((persistedAfterKeep?.titleAutoState?.confirmationSkips ?? 0) >= 1);

    // 6. New free Frame triggers immediate threshold re-evaluation -> `rename` updates store & catalog
    const freeFrame = buildNode('frame-1', { stepKind: 'frame', question: '耐盐候选靶点对照区' }, { width: 520, height: 320 });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, freeFrame] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 3);
    assert.equal(useWorkbench.getState().projectName, '水稻耐盐｜批次校正与耐盐靶点');

    // 7. New completed independent root branch triggers threshold re-evaluation
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (
        n.id === 'r-draft'
          ? { ...n, data: { ...n.data, question: '排查耐盐转录因子启动子甲基化差异', response: '发现 3 个差异甲基化区。', dshTurnState: 'completed' as const } }
          : n
      )),
    }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 4);

    // 8. Promoted core work item (`spec`) triggers threshold re-evaluation
    const specNode = buildNode('work-item:WI-1', {
      kind: 'thought',
      workItemId: 'WI-1',
      question: '耐盐靶点验证规格',
    });
    specNode.data.workItemProjection = {
      item: {
        id: 'WI-1',
        schemaVersion: 1,
        kind: 'spec',
        domain: 'planning',
        state: 'in_progress',
        title: '耐盐靶点验证规格',
        body: 'qPCR 复核 6 个候选基因',
        relativePath: '.phytory/work/WI-1.md',
        slug: 'wi-1',
        parentSlug: null,
        parentId: null,
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        extensions: {},
        etag: 'e1',
        mtimeMs: Date.now(),
      },
      blockers: [],
      isBlocked: false,
      isFrontier: true,
      isAttention: false,
      activeLease: null,
      isRecoverable: false,
      linkedArtifacts: [],
    };
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, specNode] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 5);
  } finally {
    orchestrator.stop();
  }
});

test('First newly projected core work item names an unnamed canvas; unlocking a locked canvas resumes future auto-naming', async () => {
  const projectId = await seedProjectInStore();
  let callNum = 0;
  const { client, calls } = makeStubClient({
    onCanvas: async () => {
      callNum += 1;
      return {
        ok: true,
        status: 'renamed',
        action: 'rename',
        title: callNum === 1 ? '探索地图｜耐盐候选筛选' : '探索地图｜解锁后演化主线',
        source: 'auto',
        reason: 'ok',
        durationMs: 25,
      };
    },
  });
  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();
  try {
    const effortNode = buildNode('work-item:EF-1', {
      kind: 'thought',
      workItemId: 'EF-1',
      question: '耐盐候选基因探索地图',
    });
    effortNode.data.workItemProjection = {
      item: {
        id: 'EF-1',
        schemaVersion: 1,
        kind: 'effort',
        domain: 'planning',
        state: 'in_progress',
        title: '耐盐候选基因探索地图',
        body: '梳理候选基因验证路径',
        relativePath: '.phytory/work/EF-1.md',
        slug: 'ef-1',
        parentSlug: null,
        parentId: null,
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        extensions: {},
        etag: 'ef1',
        mtimeMs: Date.now(),
      },
      blockers: [],
      isBlocked: false,
      isFrontier: true,
      isAttention: false,
      activeLease: null,
      isRecoverable: false,
      linkedArtifacts: [],
    };
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, effortNode] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 1);
    assert.equal(useWorkbench.getState().projectName, '探索地图｜耐盐候选筛选');

    // Manually rename & lock -> adding free frame does NOT trigger auto-naming
    await useWorkbench.getState().renameCanvas(projectId, '人工锁定｜暂停自动改名', { source: 'user', locked: true });
    const lockedFrame = buildNode('frame-locked', { stepKind: 'frame', question: '锁定期间区域' }, { width: 480, height: 320 });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, lockedFrame] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 1, 'locked canvas must block background auto-naming');

    // Unlock -> next structural event resumes auto-naming cleanly
    await useWorkbench.getState().unlockCanvasTitle(projectId);
    const unlockedFrame = buildNode('frame-unlocked', { stepKind: 'frame', question: '解锁后新增实验区' }, { width: 480, height: 320 });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, unlockedFrame] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.canvas.length, 2, 'unlocked canvas resumes auto-naming on next threshold event');
    assert.equal(useWorkbench.getState().projectName, '探索地图｜解锁后演化主线');
  } finally {
    orchestrator.stop();
  }
});

test('Race guard discards late async results on in-flight archive/delete/project-switch and offline manual actions degrade cleanly', async () => {
  const projectId = await seedProjectInStore();
  const nodeDeferred = createDeferred<NodeTitleResponse | null>();
  const canvasDeferred = createDeferred<CanvasTitleResponse | null>();
  const { client } = makeStubClient({
    onNode: () => nodeDeferred.promise,
    onCanvas: () => canvasDeferred.promise,
  });
  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();
  try {
    const t1 = buildNode('t-arch', {
      kind: 'thought',
      isRoot: true,
      question: '检查样本异常批次漂移问题',
      dshTurnState: 'completed',
      response: '发现第 2 批测序深度偏低。',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, t1] }));

    // Archive node AND archive canvas while both requests are in-flight
    useWorkbench.getState().setArchived(['t-arch'], true);
    await useWorkbench.getState().archiveCanvas(projectId, true);

    nodeDeferred.resolve({ ok: true, status: 'renamed', title: '排查：不应写入归档节点', source: 'auto', reason: 'ok', durationMs: 50 });
    canvasDeferred.resolve({ ok: true, status: 'renamed', action: 'rename', title: '归档画布｜不应写入', source: 'auto', reason: 'ok', durationMs: 60 });
    await orchestrator.waitForIdle();

    const persisted = (await listPersistedProjects()).find((p) => p.id === projectId);
    assert.equal(persisted?.name, DEFAULT_CANVAS_TITLE, 'archived canvas must not be overwritten by late async response');
  } finally {
    orchestrator.stop();
  }

  // Offline manual actions fall back to deterministic titles
  const offlineProjectId = await seedProjectInStore({
    nodes: [
      buildNode('f-off', { stepKind: 'frame', question: '未命名区域' }, { position: { x: 0, y: 0 }, width: 600, height: 400 }),
      buildNode('t-off', {
        kind: 'thought',
        isRoot: true,
        question: '请对比不同降维算法在单细胞聚类上的可重复性',
        response: 'UMAP 在局部邻域保持较好。',
        dshTurnState: 'completed',
      }, { position: { x: 40, y: 60 } }),
    ],
  });
  const offlineClient = makeStubClient({
    onNode: async () => null,
    onCanvas: async () => null,
    onFrame: async () => null,
  }).client;
  const offlineOrch = createCanvasTitleOrchestrator({ client: offlineClient });
  offlineOrch.start();
  try {
    assert.equal(await useWorkbench.getState().regenerateNodeTitle('t-off'), true);
    assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 't-off')?.data.titleSource, 'fallback');
    assert.equal(await useWorkbench.getState().regenerateCanvasTitle(offlineProjectId), true);
    assert.notEqual(useWorkbench.getState().projectName, DEFAULT_CANVAS_TITLE);
    assert.equal(useWorkbench.getState().projectTitleSource, 'fallback');
    assert.equal(await useWorkbench.getState().suggestFrameTitle('f-off'), true);
    assert.match(useWorkbench.getState().nodes.find((n) => n.id === 'f-off')?.data.question ?? '', /：/);
  } finally {
    offlineOrch.stop();
  }
});

test('External dsh session import into empty canvas forwards importedSessionTitle weak clue without bulk node LLM spam', async () => {
  await seedProjectInStore();
  const { client, calls } = makeStubClient({
    onCanvas: async () => ({
      ok: true,
      status: 'renamed',
      action: 'rename',
      title: '单细胞质控｜线粒体阈值排查',
      source: 'auto',
      reason: 'ok',
      durationMs: 32,
    }),
  });
  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();
  try {
    useWorkbench.getState().importSessionTurns(
      'sess-external-1',
      [
        {
          index: 0,
          turn: 1,
          question: '排查单细胞质控阶段线粒体基因占比过高的原因',
          response: '解离时间偏长导致高线粒体细胞富集。',
          itemIds: ['u1'],
          tools: [],
        },
        {
          index: 1,
          turn: 2,
          question: '对比 10% 与 15% 过滤阈值对 T 细胞亚群的影响',
          response: '15% 阈值保留了更多活化 T 细胞。',
          itemIds: ['u2'],
          tools: [],
        },
      ],
      { sessionTitle: '单细胞质控会话原名' },
    );
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 0, 'imported historical session turns must not spam node LLM naming');
    assert.equal(calls.canvas.length, 1);
    assert.equal(calls.canvas[0].importedSessionTitle, '单细胞质控会话原名');
    assert.equal(useWorkbench.getState().projectName, '单细胞质控｜线粒体阈值排查');
  } finally {
    orchestrator.stop();
  }
});

test('Zero historical backfill: loading or switching to existing historical canvases/nodes fires ZERO automatic naming requests', async () => {
  const histNodes = [
    buildNode('h1', {
      kind: 'thought',
      isRoot: true,
      question: '历史问题一：对比旧版统计模型参数',
      response: '历史回答一。',
      dshTurnState: 'completed',
    }),
    buildNode('h2', {
      kind: 'thought',
      question: '历史问题二：复核显著性阈值',
      response: '历史回答二。',
      dshTurnState: 'completed',
    }),
  ];
  const { client, calls } = makeStubClient();
  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();
  try {
    // Hydrate historical unnamed canvas containing pre-existing completed nodes
    await seedProjectInStore({ name: DEFAULT_CANVAS_TITLE, nodes: histNodes });
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 0, 'loading historical nodes must fire zero node title calls');
    assert.equal(calls.canvas.length, 0, 'loading historical canvas must fire zero canvas title calls');

    // Switch to a second historical canvas with pre-existing completed nodes
    useWorkbench.setState({ switchingProject: true });
    await seedProjectInStore({
      name: '历史项目｜早期分析',
      nodes: [
        buildNode('h3', { kind: 'thought', isRoot: true, question: '另一画布的旧问题', response: '旧回答', dshTurnState: 'completed' }),
      ],
    });
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 0);
    assert.equal(calls.canvas.length, 0);
  } finally {
    orchestrator.stop();
  }
});

test('Pre-write race guard (stale_result): discards late async LLM responses when user manually edits/locks node or canvas in-flight', async () => {
  const projectId = await seedProjectInStore();
  const nodeDeferred = createDeferred<NodeTitleResponse | null>();
  const canvasDeferred = createDeferred<CanvasTitleResponse | null>();

  const { client } = makeStubClient({
    onNode: () => nodeDeferred.promise,
    onCanvas: () => canvasDeferred.promise,
  });
  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();

  try {
    const t1 = buildNode('race-t1', {
      kind: 'thought',
      isRoot: true,
      question: '对比两套转录组标准化流水线的假阳性率',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, t1] }));
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (
        n.id === 'race-t1'
          ? { ...n, data: { ...n.data, dshTurnState: 'completed' as const, response: 'DESeq2 更稳健。' } }
          : n
      )),
    }));

    // While BOTH node & canvas requests are in-flight, user manually renames & locks both!
    useWorkbench.getState().setNodeDisplayTitle('race-t1', '人工定稿：标准化假阳性复核', { source: 'user', locked: true });
    await useWorkbench.getState().renameCanvas(projectId, '人工命名｜核心基线画布', { source: 'user', locked: true });

    // Late async LLM responses now arrive
    nodeDeferred.resolve({
      ok: true,
      status: 'renamed',
      title: '对比：迟到的模型节点标题',
      source: 'auto',
      reason: 'ok',
      durationMs: 220,
    });
    canvasDeferred.resolve({
      ok: true,
      status: 'renamed',
      action: 'rename',
      title: '迟到的画布｜绝不能覆盖',
      source: 'auto',
      reason: 'ok',
      durationMs: 260,
    });
    await orchestrator.waitForIdle();

    const finalNode = useWorkbench.getState().nodes.find((n) => n.id === 'race-t1');
    assert.equal(finalNode?.data.displayTitle, '人工定稿：标准化假阳性复核');
    assert.equal(finalNode?.data.titleSource, 'user');
    assert.equal(finalNode?.data.titleLocked, true);

    assert.equal(useWorkbench.getState().projectName, '人工命名｜核心基线画布');
    assert.equal(useWorkbench.getState().projectTitleSource, 'user');
    assert.equal(useWorkbench.getState().projectTitleLocked, true);
  } finally {
    orchestrator.stop();
  }
});

test('Manual regenerate (canvas & node), unlock resumption, and free-frame on-demand suggestion work end-to-end', async () => {
  const freeFrame = buildNode('frame-free', { stepKind: 'frame', question: '未命名区域' }, {
    position: { x: 0, y: 0 },
    width: 600,
    height: 400,
  });
  const regionFrame = buildNode('frame-region', {
    stepKind: 'frame',
    question: '真源区域',
    phytoryRegionId: 'region-spec-1',
    phytoryRegion: { kind: 'spec', slug: 's1', title: '真源区域', totalCount: 1, frontierCount: 1 },
  }, {
    position: { x: 700, y: 0 },
    width: 600,
    height: 400,
  });
  const child = buildNode('t-inside', {
    kind: 'thought',
    isRoot: true,
    question: '验证不同归一化策略在低表达基因过滤上的敏感性',
    response: 'CPM >= 1 最稳健。',
    displayTitle: '人工锁定的旧标题',
    titleSource: 'user',
    titleLocked: true,
    dshTurnState: 'completed',
  }, {
    position: { x: 40, y: 60 },
  });

  const projectId = await seedProjectInStore({
    name: '手工锁定｜旧画布名',
    titleSource: 'user',
    titleLocked: true,
    nodes: [freeFrame, regionFrame, child],
  });

  const { client, calls } = makeStubClient({
    onCanvas: async () => ({
      ok: true,
      status: 'renamed',
      action: 'rename',
      title: '低表达过滤｜归一化敏感性验证',
      source: 'auto',
      reason: 'ok',
      durationMs: 41,
    }),
    onNode: async () => ({
      ok: true,
      status: 'renamed',
      title: '验证：低表达过滤阈值敏感性',
      source: 'auto',
      reason: 'ok',
      durationMs: 28,
    }),
    onFrame: async () => ({
      ok: true,
      status: 'renamed',
      title: '验证：归一化敏感性实验区',
      source: 'auto',
      reason: 'ok',
      durationMs: 26,
    }),
  });

  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();
  try {
    // 1. Manual regenerate canvas title overrides lock, omits currentTitle, and unlocks auto-maintenance
    const canvasOk = await useWorkbench.getState().regenerateCanvasTitle(projectId);
    assert.equal(canvasOk, true);
    assert.equal(calls.canvas.length, 1);
    assert.equal(calls.canvas[0].currentTitle, undefined);
    assert.equal(useWorkbench.getState().projectName, '低表达过滤｜归一化敏感性验证');
    assert.equal(useWorkbench.getState().projectTitleSource, 'auto');
    assert.equal(useWorkbench.getState().projectTitleLocked, false);

    // 2. Manual regenerate node title updates locked thought node and unlocks it
    const nodeOk = await useWorkbench.getState().regenerateNodeTitle('t-inside');
    assert.equal(nodeOk, true);
    assert.equal(calls.node.length, 1);
    const updatedNode = useWorkbench.getState().nodes.find((n) => n.id === 't-inside');
    assert.equal(updatedNode?.data.displayTitle, '验证：低表达过滤阈值敏感性');
    assert.equal(updatedNode?.data.titleSource, 'auto');
    assert.equal(updatedNode?.data.titleLocked, false);

    // 3. Free Frame on-demand suggestion forwards contained node titles and updates free Frame only
    const frameOk = await useWorkbench.getState().suggestFrameTitle('frame-free');
    assert.equal(frameOk, true);
    assert.equal(calls.frame.length, 1);
    assert.deepEqual(calls.frame[0].nodeTitles, ['验证：低表达过滤阈值敏感性']);
    assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 'frame-free')?.data.question, '验证：归一化敏感性实验区');

    // 4. phytoryRegion frame is strictly rejected with zero requests
    const regionOk = await useWorkbench.getState().suggestFrameTitle('frame-region');
    assert.equal(regionOk, false);
    assert.equal(calls.frame.length, 1);
  } finally {
    orchestrator.stop();
  }
});

test('Master toggle OFF stops all background LLM calls while preserving deterministic fallbacks; model override is forwarded when ON', async () => {
  await seedProjectInStore({ autoTitleEnabled: false });
  const { client, calls } = makeStubClient();
  const orchestrator = createCanvasTitleOrchestrator({ client });
  orchestrator.start();
  try {
    const n1 = buildNode('off-1', {
      kind: 'thought',
      isRoot: true,
      question: '分析高通量筛选实验中假阴性来源与校正策略',
      dshTurnState: 'running',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, n1] }));
    useWorkbench.setState((state) => ({
      nodes: state.nodes.map((n) => (
        n.id === 'off-1'
          ? { ...n, data: { ...n.data, dshTurnState: 'completed' as const, response: '主要由边缘孔蒸发导致。' } }
          : n
      )),
    }));
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 0, 'master toggle OFF must fire zero node LLM calls');
    assert.equal(calls.canvas.length, 0, 'master toggle OFF must fire zero canvas LLM calls');
    const offNode = useWorkbench.getState().nodes.find((n) => n.id === 'off-1');
    assert.equal(offNode?.data.titleSource, 'fallback');
    assert.ok(offNode?.data.displayTitle && offNode.data.displayTitle.includes('：'));
    assert.notEqual(useWorkbench.getState().projectName, DEFAULT_CANVAS_TITLE, 'unnamed canvas degrades to deterministic fallback');
    assert.equal(useWorkbench.getState().projectTitleSource, 'fallback');

    // Now turn master toggle ON and set lightweight model override
    useWorkbench.setState({
      autoTitleEnabled: true,
      autoTitleModel: 'harness/agent/deepseek-account/deepseek-chat',
    });
    const n2 = buildNode('on-1', {
      kind: 'thought',
      isRoot: true,
      question: '验证边缘孔封膜方案对板间变异系数的影响',
      response: '变异系数从 14% 降至 3.2%。',
      dshTurnState: 'completed',
    });
    useWorkbench.setState((state) => ({ nodes: [...state.nodes, n2] }));
    await orchestrator.waitForIdle();
    assert.equal(calls.node.length, 1);
    assert.deepEqual(calls.node[0].modelOverride, { provider: 'deepseek-account', model: 'deepseek-chat' });
    assert.equal(calls.canvas.length, 1);
    assert.deepEqual(calls.canvas[0].modelOverride, { provider: 'deepseek-account', model: 'deepseek-chat' });
  } finally {
    orchestrator.stop();
  }
});

test('SettingsRoute Auto-Titling card SSR renders toggle, model override selector, redacted audit/token summary, offline notice, and zero raw conversation text', async () => {
  const harness = await loadTsxHarness<{
    renderStates: () => Record<string, string>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { AutoTitlingSettingsCard } from '../evidence/SettingsRoute.tsx';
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
        const enabledWithAudit = withStore({ autoTitleEnabled: true, autoTitleModel: '' }, () =>
          renderToStaticMarkup(React.createElement(AutoTitlingSettingsCard, {
            modelCatalog: catalog,
            resolvedHostDefault: resolvedDefault,
            modelsLoading: false,
            locale: 'zh',
            env: createInMemoryHostEnvironmentPort({
              initialTitleAudit: {
                ok: true,
                data: {
                  ok: true,
                  totalCalls: 12,
                  renamedCount: 8,
                  keptCount: 3,
                  lockedCount: 0,
                  fallbackCount: 1,
                  errorCount: 0,
                  totalInputTokens: 5420,
                  totalOutputTokens: 318,
                  recentEvents: [
                    {
                      timestamp: '2026-12-03T04:20:00.000Z',
                      targetKind: 'canvas',
                      status: 'renamed',
                      model: 'deepseek-account/deepseek-chat',
                      durationMs: 412,
                      inputTokens: 610,
                      outputTokens: 28,
                      reason: 'ok',
                      candidateLength: 14,
                    },
                    {
                      timestamp: '2026-12-03T04:21:00.000Z',
                      targetKind: 'node',
                      status: 'kept',
                      model: 'deepseek-account/deepseek-chat',
                      durationMs: 280,
                      inputTokens: 430,
                      outputTokens: 19,
                      reason: 'model_kept',
                      candidateLength: 12,
                    },
                  ],
                },
              },
            }),
          })),
        );

        const disabledOffline = withStore({ autoTitleEnabled: false, autoTitleModel: 'harness/agent/deepseek-account/deepseek-chat' }, () =>
          renderToStaticMarkup(React.createElement(AutoTitlingSettingsCard, {
            modelCatalog: catalog,
            resolvedHostDefault: resolvedDefault,
            modelsLoading: false,
            locale: 'zh',
            env: createInMemoryHostEnvironmentPort({
              initialTitleAudit: {
                ok: false,
                offline: true,
                error: 'Failed to fetch',
              },
            }),
          })),
        );

        const emptyLedger = withStore({ autoTitleEnabled: true, autoTitleModel: '' }, () =>
          renderToStaticMarkup(React.createElement(AutoTitlingSettingsCard, {
            modelCatalog: catalog,
            resolvedHostDefault: resolvedDefault,
            modelsLoading: false,
            locale: 'zh',
            env: createInMemoryHostEnvironmentPort({
              initialTitleAudit: {
                ok: true,
                data: {
                  ok: true,
                  totalCalls: 0,
                  renamedCount: 0,
                  keptCount: 0,
                  lockedCount: 0,
                  fallbackCount: 0,
                  errorCount: 0,
                  totalInputTokens: 0,
                  totalOutputTokens: 0,
                  recentEvents: [],
                },
              },
            }),
          })),
        );

        return { enabledWithAudit, disabledOffline, emptyLedger };
      }
    `,
  });

  try {
    const out = harness.exports.renderStates();
    assert.match(out.enabledWithAudit, /data-settings-section="auto-titling"/);
    assert.match(out.enabledWithAudit, /data-auto-title-toggle=""[^>]*checked=""/);
    assert.match(out.enabledWithAudit, /data-auto-title-model-select=""/);
    assert.match(out.enabledWithAudit, /跟随宿主默认模型（最低推理强度/);
    assert.match(out.enabledWithAudit, /DeepSeek Chat/);
    assert.match(out.enabledWithAudit, /data-auto-title-stat="calls"[^>]*>[\s\S]*12/);
    assert.match(out.enabledWithAudit, /data-auto-title-stat="tokens"[^>]*>[\s\S]*5,420 \/ 318/);
    assert.match(out.enabledWithAudit, /data-auto-title-audit-events=""/);
    assert.match(out.enabledWithAudit, /deepseek-account\/deepseek-chat/);
    assert.match(out.enabledWithAudit, /model_kept/);
    assert.doesNotMatch(out.enabledWithAudit, /data-auto-title-disabled-notice=/);

    assert.match(out.disabledOffline, /data-auto-title-disabled-notice=""/);
    assert.match(out.disabledOffline, /仅启用本地确定性占位标题/);
    assert.match(out.disabledOffline, /data-auto-title-audit-offline=""/);
    assert.match(out.disabledOffline, /selected=""[^>]*data-auto-title-model-option="deepseek-account::deepseek-chat"|data-auto-title-model-option="deepseek-account::deepseek-chat"[^>]*selected=""/);

    assert.match(out.emptyLedger, /data-auto-title-audit-empty=""/);
    assert.match(out.emptyLedger, /不保存对话原文/);
  } finally {
    await harness.dispose();
  }
});
