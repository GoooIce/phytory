import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CANVAS_TITLE, decodeGraph, type WorkbenchNode } from './model.ts';
import {
  createSidebarCanvas,
  readSidebarProjects,
  renameSidebarCanvas,
  unlockSidebarCanvasTitle,
} from './sidebar-bridge.ts';
import {
  buildDeterministicCanvasTitleFallback,
  buildDeterministicFrameTitleSuggestion,
  registerTitleActionHandlers,
  resolveThoughtNodeSemanticTitle,
} from './title-actions.ts';
import { useWorkbench } from '../store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = resolve(LIB_DIR, '..');
const WORKBENCH_ROOT = resolve(SRC_ROOT, '..');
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

beforeEach(() => {
  database.clear();
  installMemoryIndexedDB();
  useWorkbench.setState({
    ready: false,
    source: null,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: null,
    projectName: null,
    projectTitleSource: null,
    projectTitleLocked: false,
    projects: [],
    nodes: [],
    edges: [],
    menu: null,
  });
});

after(() => {
  Object.defineProperty(globalThis, 'indexedDB', { value: originalIndexedDB, configurable: true, writable: true });
});

function buildNode(id: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}): WorkbenchNode {
  const decoded = decodeGraph({
    nodes: [{ id, position: { x: 40, y: 80 }, ...extra, data }],
  });
  assert.ok(decoded?.nodes[0]);
  return decoded.nodes[0];
}

test('sidebar-bridge & store synchronize canvas title inline rename, default non-lock, Title Lock, unlock, and regeneration hooks', async () => {
  // 1. Creating default '未命名画布' does NOT lock
  const defaultId = await createSidebarCanvas();
  assert.ok(defaultId);
  let snap = await readSidebarProjects();
  assert.equal(snap.projects.find((p) => p.id === defaultId)?.name, DEFAULT_CANVAS_TITLE);
  assert.equal(snap.projects.find((p) => p.id === defaultId)?.titleLocked, false);

  // 2. Creating with explicit custom name immediately sets user source & Title Lock
  const customId = await createSidebarCanvas('耐盐队列｜批次效应校正');
  assert.ok(customId);
  snap = await readSidebarProjects();
  const customRow = snap.projects.find((p) => p.id === customId);
  assert.equal(customRow?.name, '耐盐队列｜批次效应校正');
  assert.equal(customRow?.titleSource, 'user');
  assert.equal(customRow?.titleLocked, true);

  // 3. Hydrate store onto defaultId and test live bidirectional sync with top header state
  useWorkbench.setState({
    ready: true,
    source: 'project',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: defaultId,
    projectName: DEFAULT_CANVAS_TITLE,
    projectTitleSource: null,
    projectTitleLocked: false,
    projects: snap.projects.map((p) => ({
      id: p.id,
      name: p.name,
      archived: p.archived,
      updatedAt: p.updatedAt,
      ...(p.titleSource ? { titleSource: p.titleSource } : {}),
      titleLocked: p.titleLocked,
    })),
    nodes: [
      buildNode('t1', {
        kind: 'thought',
        isRoot: true,
        question: '请对比 ComBat 与 Harmony 在多队列单细胞批次校正上的效果',
        response: 'Harmony 在保留亚群结构上更稳健。',
        dshTurnState: 'completed',
      }),
    ],
  });

  // Manual rename from sidebar immediately locks & updates store reactive header fields
  const renamed = await renameSidebarCanvas(defaultId, '单细胞队列｜批次校正方案');
  assert.equal(renamed, true);
  assert.equal(useWorkbench.getState().projectName, '单细胞队列｜批次校正方案');
  assert.equal(useWorkbench.getState().projectTitleSource, 'user');
  assert.equal(useWorkbench.getState().projectTitleLocked, true);

  snap = await readSidebarProjects();
  assert.equal(snap.activeName, '单细胞队列｜批次校正方案');
  assert.equal(snap.activeTitleSource, 'user');
  assert.equal(snap.activeTitleLocked, true);

  // Empty rename is rejected and retains previous title
  const emptyOk = await useWorkbench.getState().renameCanvas(defaultId, '   ');
  assert.equal(emptyOk, false);
  assert.equal(useWorkbench.getState().projectName, '单细胞队列｜批次校正方案');

  // Unlocking via sidebar bridge updates both catalog and reactive store state
  const unlocked = await unlockSidebarCanvasTitle(defaultId);
  assert.equal(unlocked, true);
  assert.equal(useWorkbench.getState().projectTitleLocked, false);
  snap = await readSidebarProjects();
  assert.equal(snap.activeTitleLocked, false);

  // Deterministic regeneration fallback updates title and keeps unlocked
  const regenOk = await useWorkbench.getState().regenerateCanvasTitle(defaultId);
  assert.equal(regenOk, true);
  assert.notEqual(useWorkbench.getState().projectName, '单细胞队列｜批次校正方案');
  assert.equal(useWorkbench.getState().projectTitleLocked, false);

  // Injectable handler for Slice 4 (#130) intercepts regenerateCanvasTitle cleanly
  let invokedFor: string | null = null;
  const unregister = registerTitleActionHandlers({
    regenerateCanvasTitle: async (pid) => {
      invokedFor = pid;
      return true;
    },
  });
  try {
    const customRegen = await useWorkbench.getState().regenerateCanvasTitle(defaultId);
    assert.equal(customRegen, true);
    assert.equal(invokedFor, defaultId);
  } finally {
    unregister();
  }
});

test('CanvasTitlePill, ThoughtNodeCard 408px layered header, ContentNodeCard/ComposedView aliases, FrameNodeCard truth guard, and NodeContextMenu SSR contracts', async () => {
  const harness = await loadTsxHarness<{
    renderAll: () => Record<string, string>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
      import { CanvasTitlePill } from '../canvas/CanvasTitlePill.tsx';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { ContentNodeCard } from '../canvas/nodes/ContentNodeCard.tsx';
      import { FrameNodeCard } from '../canvas/nodes/FrameNodeCard.tsx';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { computePremiseDriftMap } from './premise-drift.ts';

      function withStoreState(patch: Record<string, unknown>, fn: () => string): string {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState() as Record<string, unknown>;
        const prev: Record<string, unknown> = {};
        for (const key of Object.keys(patch)) prev[key] = init[key];
        Object.assign(init, patch);
        try {
          return fn();
        } finally {
          Object.assign(init, prev);
        }
      }

      function SeedZoom({ zoom, children }: { zoom: number; children: React.ReactNode }) {
        const store = useStoreApi();
        store.getState().transform[2] = zoom;
        return React.createElement(React.Fragment, null, children);
      }

      export function renderAll() {
        const wrap = (el: React.ReactElement, zoom = 1) => renderToStaticMarkup(
          React.createElement(ReactFlowProvider, null, React.createElement(SeedZoom, { zoom }, el)),
        );

        // 1. CanvasTitlePill states (unlocked, locked, readonly, tutorial)
        const headerUnlocked = withStoreState({
          ready: true, source: 'project', projectId: 'p1', projectName: '双层标题｜前端交互',
          projectTitleSource: 'auto', projectTitleLocked: false, readOnly: false,
          tutorialActive: false, presentation: false, projectRecovery: null, switchingProject: false, locale: 'zh',
        }, () => wrap(React.createElement(CanvasTitlePill, { currentTitle: '双层标题｜前端交互' })));

        const headerLocked = withStoreState({
          ready: true, source: 'project', projectId: 'p1', projectName: '双层标题｜人工定稿',
          projectTitleSource: 'user', projectTitleLocked: true, readOnly: false,
          tutorialActive: false, presentation: false, projectRecovery: null, switchingProject: false, locale: 'zh',
        }, () => wrap(React.createElement(CanvasTitlePill, { currentTitle: '双层标题｜人工定稿' })));

        const headerReadOnly = withStoreState({
          ready: true, source: 'share', projectId: null, projectName: '只读快照',
          projectTitleSource: null, projectTitleLocked: false, readOnly: true,
          tutorialActive: false, presentation: false, projectRecovery: null, switchingProject: false, locale: 'zh',
        }, () => wrap(React.createElement(CanvasTitlePill, { currentTitle: '只读快照' })));

        const headerTutorial = withStoreState({
          ready: true, source: 'corpus', projectId: null, projectName: '使用教程',
          projectTitleSource: null, projectTitleLocked: false, readOnly: true,
          tutorialActive: true, presentation: false, projectRecovery: null, switchingProject: false, locale: 'zh',
        }, () => wrap(React.createElement(CanvasTitlePill, { currentTitle: '使用教程' })));

        // 2. ThoughtNodeCard: clean expanded, badged expanded, collapsed with status, overview
        const graph = decodeGraph({
          nodes: [
            {
              id: 't-clean',
              position: { x: 0, y: 0 },
              data: {
                kind: 'thought',
                isRoot: true,
                question: '请详细解释多组学批次校正中的协变量保护机制与残差诊断要点',
                response: '在设计矩阵中显式纳入生物分组协变量可避免过校正。',
                summary: '纳入生物协变量可避免过校正',
                displayTitle: '分析：协变量保护与残差诊断',
                titleSource: 'auto',
                titleLocked: false,
                dshTurnState: 'completed',
              },
            },
            {
              id: 't-upstream',
              position: { x: 0, y: 200 },
              data: {
                kind: 'thought',
                question: '上游基线实验',
                response: '基线结论',
                dshTurnState: 'completed',
                rejectedExploration: { rejectedAt: '2026-12-03T01:00:00.000Z', reason: '样本污染' },
              },
            },
            {
              id: 't-badged',
              position: { x: 480, y: 0 },
              data: {
                kind: 'thought',
                question: '基于上游结论对比不同标准化方法的假阳性率',
                response: 'DESeq2 中位数比值法假阳性率最低。',
                displayTitle: '对比：标准化方法假阳性率',
                titleSource: 'user',
                titleLocked: true,
                dshModel: 'deepseek-account::deepseek-r1',
                dshTurnState: 'completed',
                replayOf: 't-clean',
                tokenCount: 140000,
                importSessionId: 'sess-import-1',
                importTurn: 3,
                rejectedExploration: { rejectedAt: '2026-12-03T02:00:00.000Z', reason: '模型假设不成立' },
                turnProvenance: {
                  version: 1,
                  capturedAt: '2026-12-03T00:30:00.000Z',
                  strategyKind: 'fresh',
                  nodes: [{ nodeId: 't-upstream', passMode: 'output-citation', title: '上游基线实验' }],
                  materials: [],
                  inlineWorkspaceMentions: [],
                },
              },
            },
            {
              id: 't-collapsed',
              position: { x: 960, y: 0 },
              data: {
                kind: 'thought',
                question: '验证低表达基因过滤阈值对差异基因检出的敏感性',
                response: 'CPM >= 1 阈值最稳定。',
                displayTitle: '验证：低表达过滤阈值敏感性',
                titleSource: 'auto',
                titleLocked: false,
                isCollapsed: true,
                dshTurnState: 'running',
              },
            },
            {
              id: 'file-aliased',
              position: { x: 0, y: 400 },
              data: {
                stepKind: 'file',
                question: 'cohort_2026_v3.pdf',
                attachmentNames: ['cohort_2026_v3.pdf'],
                workspacePath: 'papers/cohort_2026_v3.pdf',
                workspacePathStatus: 'matched',
                sourceOrigin: 'workspace-ref',
                displayTitle: '主队列基线论文',
                titleSource: 'user',
                titleLocked: true,
              },
            },
            {
              id: 'link-aliased',
              position: { x: 480, y: 400 },
              data: {
                stepKind: 'link',
                linkTitle: 'Original Benchmark Page',
                linkUrl: 'https://example.org/bench',
                displayTitle: '基准评测官网',
                titleSource: 'user',
                titleLocked: true,
              },
            },
            {
              id: 'note-aliased',
              position: { x: 960, y: 400 },
              data: {
                stepKind: 'note',
                question: '便签原始第一行正文\\n第二行细节',
                displayTitle: '实验约束备忘',
                titleSource: 'user',
                titleLocked: true,
              },
            },
            {
              id: 'composed-aliased',
              position: { x: 0, y: 680 },
              data: {
                stepKind: 'thought',
                question: '原始组合视图名',
                displayTitle: '组合视图自定义别名',
                titleSource: 'user',
                titleLocked: true,
                canvasResearchView: {
                  version: 1,
                  projectId: 'p1',
                  ownerNodeId: 't-clean',
                  viewId: 'view-alias',
                  mode: 'static',
                  declarations: [{
                    nodeId: 't-clean',
                    attemptId: 'a1',
                    sessionId: 's1',
                    requestId: 't-clean',
                    userMessageId: 'm1',
                    turn: 1,
                    turnSeq: 1,
                    callId: 'c1',
                    callSeq: 1,
                    resultSeq: 2,
                    declaration: {
                      view_id: 'view-alias',
                      layout: 'column',
                      components: [{ id: 's1', kind: 'summary', source: { type: 'inline' }, title: '摘要', markdown: '测试内容' }],
                    },
                  }],
                },
              },
            },
            {
              id: 'frame-free',
              position: { x: 0, y: 900 },
              width: 520,
              height: 360,
              data: { stepKind: 'frame', question: '自由探索区' },
            },
            {
              id: 'frame-region',
              position: { x: 600, y: 900 },
              width: 520,
              height: 360,
              data: {
                stepKind: 'frame',
                question: '规格真源区域',
                phytoryRegionId: 'region-spec-126',
                phytoryRegion: {
                  kind: 'spec',
                  slug: 'dual-title',
                  title: '规格真源区域',
                  totalCount: 2,
                  frontierCount: 1,
                  specState: 'locked',
                },
              },
            },
            {
              id: 'work-item-1',
              position: { x: 1200, y: 900 },
              data: {
                stepKind: 'thought',
                workItemId: 'WI-129',
                question: '真源工作项',
                workItemProjection: {
                  item: {
                    id: 'WI-129',
                    kind: 'slice',
                    domain: 'workflow',
                    state: 'in_progress',
                    title: '真源工作项',
                    body: '正文',
                    relativePath: '.phytory/work/WI-129.md',
                    etag: 'etag-129',
                  },
                  blockers: [],
                  isFrontier: true,
                  isAttention: false,
                  linkedArtifacts: [],
                },
              },
            },
          ],
          edges: [
            { id: 'e-up-badged', source: 't-upstream', target: 't-badged', data: { contextPassMode: 'output-citation' } },
          ],
        })!;

        const driftMap = computePremiseDriftMap(graph.nodes, graph.edges);
        const byId = new Map(graph.nodes.map((n) => [n.id, n]));
        const renderWithContexts = (el: React.ReactElement, zoom = 1) => wrap(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage: null, premiseDriftMap: driftMap },
            el,
          ),
          zoom,
        );

        const commonWork = {
          ready: true, source: 'project', projectId: 'p1', projectName: '双层标题｜主线',
          readOnly: false, presentation: false, switchingProject: false,
          nodes: graph.nodes, edges: graph.edges, zoomTier: 'work', viewport: { x: 0, y: 0, zoom: 1 },
        };

        const thoughtCleanWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(ThoughtNodeCard, { id: 't-clean', data: byId.get('t-clean')!.data, selected: false })),
        );
        const thoughtBadgedWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(ThoughtNodeCard, { id: 't-badged', data: byId.get('t-badged')!.data, selected: false })),
        );
        const thoughtCollapsedWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(ThoughtNodeCard, { id: 't-collapsed', data: byId.get('t-collapsed')!.data, selected: false })),
        );
        const thoughtOverview = withStoreState({ ...commonWork, zoomTier: 'overview', viewport: { x: 0, y: 0, zoom: 0.35 } }, () =>
          renderWithContexts(React.createElement(ThoughtNodeCard, { id: 't-clean', data: byId.get('t-clean')!.data, selected: false }), 0.35),
        );

        const fileAliasedWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(ContentNodeCard, { id: 'file-aliased', data: byId.get('file-aliased')!.data, selected: false })),
        );
        const fileAliasedOverview = withStoreState({ ...commonWork, zoomTier: 'overview', viewport: { x: 0, y: 0, zoom: 0.35 } }, () =>
          renderWithContexts(React.createElement(ContentNodeCard, { id: 'file-aliased', data: byId.get('file-aliased')!.data, selected: false }), 0.35),
        );
        const linkAliasedWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(ContentNodeCard, { id: 'link-aliased', data: byId.get('link-aliased')!.data, selected: false })),
        );
        const noteAliasedWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(ContentNodeCard, { id: 'note-aliased', data: byId.get('note-aliased')!.data, selected: false })),
        );
        const composedAliasedWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(CanvasComposedViewCard, { id: 'composed-aliased', data: byId.get('composed-aliased')!.data, selected: false })),
        );
        const frameFreeWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(FrameNodeCard, { id: 'frame-free', data: byId.get('frame-free')!.data, selected: false })),
        );
        const frameRegionWork = withStoreState(commonWork, () =>
          renderWithContexts(React.createElement(FrameNodeCard, { id: 'frame-region', data: byId.get('frame-region')!.data, selected: false })),
        );

        const renderMenuFor = (nodeId: string, extraState: Record<string, unknown> = {}) =>
          withStoreState({ ...commonWork, ...extraState, menu: { kind: 'node', x: 100, y: 100, nodeId } }, () =>
            wrap(React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
          );

        return {
          headerUnlocked,
          headerLocked,
          headerReadOnly,
          headerTutorial,
          thoughtCleanWork,
          thoughtBadgedWork,
          thoughtCollapsedWork,
          thoughtOverview,
          fileAliasedWork,
          fileAliasedOverview,
          linkAliasedWork,
          noteAliasedWork,
          composedAliasedWork,
          frameFreeWork,
          frameRegionWork,
          menuThoughtUnlocked: renderMenuFor('t-clean'),
          menuThoughtLocked: renderMenuFor('t-badged'),
          menuFileAliased: renderMenuFor('file-aliased'),
          menuComposedAliased: renderMenuFor('composed-aliased'),
          menuFreeFrame: renderMenuFor('frame-free'),
          menuRegionFrame: renderMenuFor('frame-region'),
          menuWorkItem: renderMenuFor('work-item-1'),
          menuThoughtReadOnly: renderMenuFor('t-badged', { readOnly: true }),
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderAll();

    // 1. Header CanvasTitlePill
    assert.match(out.headerUnlocked, /data-workbench-canvas-title=""/);
    assert.match(out.headerUnlocked, /data-canvas-title-editable="true"/);
    assert.match(out.headerUnlocked, /data-canvas-title-locked="false"/);
    assert.doesNotMatch(out.headerUnlocked, /data-canvas-title-lock-indicator=""/);
    assert.doesNotMatch(out.headerUnlocked, /重新生成标题/, 'no permanent refresh button in header pill');

    assert.match(out.headerLocked, /data-canvas-title-locked="true"/);
    assert.match(out.headerLocked, /data-canvas-title-lock-indicator=""/);

    assert.match(out.headerReadOnly, /data-canvas-title-editable="false"/);
    assert.doesNotMatch(out.headerReadOnly, /<button|<input/);
    assert.match(out.headerTutorial, /data-canvas-title-editable="false"/);
    assert.doesNotMatch(out.headerTutorial, /<button|<input/);

    // 2. ThoughtNodeCard clean expanded: primary title + right controls, ZERO meta strip, full original question preserved
    assert.match(out.thoughtCleanWork, /data-thought-head-primary=""/);
    assert.match(out.thoughtCleanWork, /data-thought-semantic-title="t-clean"[^>]*>分析：协变量保护与残差诊断</);
    assert.match(out.thoughtCleanWork, /data-card-open-drawer="t-clean"/);
    assert.match(out.thoughtCleanWork, /data-card-fullscreen=""/);
    assert.doesNotMatch(out.thoughtCleanWork, /data-node-meta-strip=/, 'clean thought node must omit meta strip for zero extra height');
    assert.match(out.thoughtCleanWork, /请详细解释多组学批次校正中的协变量保护机制与残差诊断要点/, 'card body must preserve full original question');

    // 3. ThoughtNodeCard badged expanded: badges live in conditional meta strip below primary head, never inside primary head
    const primaryHeadMatch = out.thoughtBadgedWork.match(/data-thought-head-primary=""[\s\S]*?(?=<div class="wb-node-meta-strip")/);
    assert.ok(primaryHeadMatch, 'badged thought node must separate primary head from conditional .wb-node-meta-strip');
    const primaryHeadHtml = primaryHeadMatch[0];
    assert.match(primaryHeadHtml, /data-thought-semantic-title="t-badged"[^>]*>对比：标准化方法假阳性率</);
    assert.match(primaryHeadHtml, /data-node-title-lock="t-badged"/);
    assert.doesNotMatch(primaryHeadHtml, /data-node-override-badge|data-comparative-replay-badge|data-rejected-exploration-badge|data-premise-drift-pill|data-smart-zone|data-session-copy-origin/);

    const metaStripMatch = out.thoughtBadgedWork.match(/<div class="wb-node-meta-strip"[\s\S]*?(?=<div class="wb-node-body")/);
    assert.ok(metaStripMatch, 'badged thought node must render .wb-node-meta-strip above .wb-node-body');
    const metaStripHtml = metaStripMatch[0];
    assert.match(metaStripHtml, /data-node-override-badge=""/);
    assert.match(metaStripHtml, /data-comparative-replay-badge="t-clean"/);
    assert.match(metaStripHtml, /data-rejected-exploration-badge=""/);
    assert.match(metaStripHtml, /data-premise-drift-pill="t-badged"/);
    assert.match(metaStripHtml, /data-smart-zone=/);
    assert.match(metaStripHtml, /data-session-copy-origin=""/);
    assert.match(metaStripHtml, /查看原会话 · 第 3 轮/);

    // 4. ThoughtNodeCard collapsed: title clearly visible + compact status dot, NO meta strip or body
    assert.match(out.thoughtCollapsedWork, /data-thought-semantic-title="t-collapsed"[^>]*>验证：低表达过滤阈值敏感性</);
    assert.match(out.thoughtCollapsedWork, /data-collapsed-status-indicator="t-collapsed"/);
    assert.match(out.thoughtCollapsedWork, /data-collapsed-status-dot="running"/);
    assert.doesNotMatch(out.thoughtCollapsedWork, /data-node-meta-strip=/);
    assert.doesNotMatch(out.thoughtCollapsedWork, /wb-node-body/);

    // 5. ThoughtNodeCard overview: title uses Node Semantic Title, summary prefers answer summary without duplicating title
    assert.match(out.thoughtOverview, /data-overview-title=""[^>]*>分析：协变量保护与残差诊断</);
    assert.match(out.thoughtOverview, /data-overview-summary=""[^>]*>纳入生物协变量可避免过校正</);

    // 6. Display Aliases on file, link, note, composed view (disk filename / original title untouched)
    assert.match(out.fileAliasedWork, /data-node-display-title="file-aliased"[^>]*data-has-display-alias="true"[^>]*>主队列基线论文</);
    assert.match(out.fileAliasedWork, /data-source-original-name=""[^>]*>原件：cohort_2026_v3\.pdf</);
    assert.match(out.fileAliasedOverview, /data-overview-title=""[^>]*>主队列基线论文</);

    assert.match(out.linkAliasedWork, /data-node-display-title="link-aliased"[^>]*>基准评测官网</);
    assert.match(out.linkAliasedWork, /data-alias-original-title=""[^>]*>原标题：Original Benchmark Page</);

    assert.match(out.noteAliasedWork, /data-node-display-title="note-aliased"[^>]*>实验约束备忘</);
    assert.match(out.noteAliasedWork, /便签原始第一行正文/);

    assert.match(out.composedAliasedWork, /data-node-display-title="composed-aliased"[^>]*>组合视图自定义别名</);

    // 7. FrameNodeCard phytoryRegion truth guard
    assert.match(out.frameFreeWork, /data-frame-title=""[^>]*data-frame-title-editable="true"/);
    assert.match(out.frameRegionWork, /data-frame-title=""[^>]*data-frame-title-editable="false"/);
    assert.match(out.frameRegionWork, /右侧抽屉编辑回写/);

    // 8. NodeContextMenu capability gating
    assert.match(out.menuThoughtUnlocked, /data-workbench-menu-rename-title=""/);
    assert.match(out.menuThoughtUnlocked, /data-workbench-menu-regenerate-title=""/);
    assert.doesNotMatch(out.menuThoughtUnlocked, /data-workbench-menu-unlock-title=""/);

    assert.match(out.menuThoughtLocked, /data-workbench-menu-rename-title=""/);
    assert.match(out.menuThoughtLocked, /data-workbench-menu-regenerate-title=""/);
    assert.match(out.menuThoughtLocked, /data-workbench-menu-unlock-title=""/);

    assert.match(out.menuFileAliased, /data-workbench-menu-edit-alias=""/);
    assert.match(out.menuFileAliased, /data-workbench-menu-clear-alias=""/);
    assert.match(out.menuComposedAliased, /data-workbench-menu-edit-alias=""/);
    assert.match(out.menuComposedAliased, /data-workbench-menu-clear-alias=""/);

    assert.match(out.menuFreeFrame, /data-workbench-menu-rename-frame=""/);
    assert.match(out.menuFreeFrame, /data-workbench-menu-suggest-frame-title=""/);

    for (const forbidden of [
      /data-workbench-menu-rename-title=/,
      /data-workbench-menu-regenerate-title=/,
      /data-workbench-menu-unlock-title=/,
      /data-workbench-menu-edit-alias=/,
      /data-workbench-menu-clear-alias=/,
      /data-workbench-menu-rename-frame=/,
      /data-workbench-menu-suggest-frame-title=/,
    ]) {
      assert.doesNotMatch(out.menuRegionFrame, forbidden, 'phytoryRegion frame menu must not expose local rename/suggest actions');
      assert.doesNotMatch(out.menuWorkItem, forbidden, 'Work-Item projection menu must not expose local rename/alias actions');
      assert.doesNotMatch(out.menuThoughtReadOnly, forbidden, 'read-only thought menu must not expose title mutations');
    }
  } finally {
    await harness.dispose();
  }
});

test('deterministic title-actions helpers and host dsh sidebar client expose lock/regenerate/unlock hooks', () => {
  const frame = buildNode('f1', { stepKind: 'frame', question: '未命名区域' }, {
    position: { x: 0, y: 0 },
    width: 600,
    height: 400,
  });
  const child = buildNode('n1', {
    kind: 'thought',
    question: '请对比水稻耐盐基因在不同盐浓度下的转录组表达差异',
    displayTitle: '对比：耐盐基因转录组表达',
  }, {
    position: { x: 40, y: 60 },
  });
  const suggestion = buildDeterministicFrameTitleSuggestion(frame, [frame, child]);
  assert.ok(suggestion && suggestion.includes('：'), `expected 短词：说明 suggestion, got ${suggestion}`);

  const canvasTitle = buildDeterministicCanvasTitleFallback([child], { workspaceName: '水稻研究' });
  assert.ok(canvasTitle.includes('｜'), `expected 对象｜目标 fallback, got ${canvasTitle}`);

  const resolvedFallback = resolveThoughtNodeSemanticTitle(child.data);
  assert.equal(resolvedFallback.title, '对比：耐盐基因转录组表达');

  const dshClientSrc = readFileSync(resolve(WORKBENCH_ROOT, 'dsh/client.js'), 'utf8');
  assert.match(dshClientSrc, /data-td-canvas-lock-indicator/);
  assert.match(dshClientSrc, /canvas-regenerate-title/);
  assert.match(dshClientSrc, /canvas-unlock-title/);
  assert.match(dshClientSrc, /unlockProjectTitle/);
  assert.match(dshClientSrc, /regenerateProjectTitle/);
});
