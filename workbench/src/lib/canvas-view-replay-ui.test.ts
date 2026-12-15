import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface ViewReplayUiHarness {
  runUiSuite: () => Promise<{
    composedCardHtml: string;
    drawerMatchHtml: string;
    drawerIndexDiffHtml: string;
    drawerReadOnlyHtml: string;
    thoughtDrawerWithReplayHtml: string;
    composedNoSessionMenuHtml: string;
    thoughtWithReplayMenuHtml: string;
    plainThoughtMenuHtml: string;
    readOnlyMenuHtml: string;
    archivedMenuHtml: string;
    stageExactHtml: string;
    stageIndexChangedHtml: string;
    stageDegradedHtml: string;
    composedNodeId: string;
  }>;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<ViewReplayUiHarness>({
    resolveDir,
    sourcefile: 'canvas-view-replay-ui-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { SessionModeRoute } from '../session/SessionModeRoute.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';
      import { decodeGraph } from './model.ts';
      import {
        replayNodeViewInSessionMode,
        sendReportCardToCanvas,
        sendSessionTurnToCanvas,
      } from './session-canvas-handoff.ts';
      import { useSessionStageStore } from './session-stage-store.ts';

      async function withSsrEnv<T>(run: () => Promise<T>): Promise<T> {
        const g = globalThis as Record<string, unknown>;
        const prevWindow = g.window;
        const prevDocument = g.document;
        const prevHost = g.__dshThoughtDagHost;
        g.window = {
          innerWidth: 1440,
          innerHeight: 900,
          location: { origin: 'http://127.0.0.1:4173', protocol: 'http:' },
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => true,
        };
        g.document = {
          body: {},
          addEventListener: () => {},
          removeEventListener: () => {},
          querySelector: () => null,
        };
        g.__dshThoughtDagHost = {
          fetch: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
          stream: () => Promise.resolve(new Response('', { status: 200 })),
        };
        try {
          return await run();
        } finally {
          if (prevWindow === undefined) delete g.window; else g.window = prevWindow;
          if (prevDocument === undefined) delete g.document; else g.document = prevDocument;
          if (prevHost === undefined) delete g.__dshThoughtDagHost; else g.__dshThoughtDagHost = prevHost;
        }
      }

      function withStoreSsrSync<T>(render: () => T): T {
        const wbInit = useWorkbench.getInitialState();
        const prevWb = { ...wbInit };
        const stInit = useSessionStageStore.getInitialState();
        const prevSt = { byWorkspace: stInit.byWorkspace, lastCanvasHandoff: stInit.lastCanvasHandoff };
        Object.assign(wbInit, useWorkbench.getState());
        stInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
        stInit.lastCanvasHandoff = useSessionStageStore.getState().lastCanvasHandoff;
        try {
          return render();
        } finally {
          Object.assign(wbInit, prevWb);
          stInit.byWorkspace = prevSt.byWorkspace;
          stInit.lastCanvasHandoff = prevSt.lastCanvasHandoff;
        }
      }

      function sampleCard(overrides = {}) {
        return {
          id: 'cohort-summary',
          kind: 'saved_view',
          title: '队列核心分布与排序',
          subtitle: '只读分析索引库汇总',
          badge: '已保存视图',
          source: 'workspace_view',
          span: 'wide',
          stageViewId: 'cohort-overview',
          analysisIndexId: 'cohort-idx',
          analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
          excludeSemanticMissing: true,
          focusedEntity: { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' },
          status: 'ready',
          pinned: false,
          stale: false,
          fingerprint: 'file-fp-1',
          filters: [
            {
              key: 'visit_window',
              label: '访视窗口',
              type: 'select',
              required: false,
              options: [{ value: 'baseline', label: '基线' }],
            },
          ],
          activeFilters: { visit_window: 'baseline' },
          blocks: [
            {
              id: 'kpi-1',
              kind: 'kpi_strip',
              title: '核心口径指标',
              payload: {
                items: [{ id: 'n', label: '有效样本', value: 1248, unit: '例' }],
                excludesSemanticMissing: true,
              },
            },
            {
              id: 'rank-1',
              kind: 'ranked_candidates',
              title: '候选特征排序',
              payload: {
                entityKey: 'feature_id',
                items: [{ id: 'F-01', label: '特征 A', score: 0.92, badge: '正向' }],
              },
            },
            {
              id: 'dict-1',
              kind: 'variable_dictionary',
              title: '变量字典',
              payload: {
                id: 'dict-main',
                title: '队列变量字典',
                defaultMissingCodes: [{ code: -4, label: '未采集' }],
                variables: [{ name: 'AGE_BAND', label: '年龄分层', group: '人口学', dataType: 'categorical' }],
              },
            },
          ],
          provenance: {
            sourcePath: '.phytory/analysis-index/cohort.duckdb',
          },
          ...overrides,
        };
      }

      export async function runUiSuite() {
        return withSsrEnv(async () => {
          resetWorkbenchStore();
          useSessionStageStore.getState().reset();

          const sharedFilterDefs = [
            {
              key: 'site',
              label: '中心',
              type: 'select',
              required: false,
              options: [{ value: 'SITE-01', label: '一号中心' }],
            },
            {
              key: 'age_band',
              label: '年龄段',
              type: 'multiselect',
              required: false,
              options: [{ value: '60-69', label: '60-69 岁' }],
            },
          ];
          const stageViewDef = {
            id: 'cohort-overview',
            title: '队列总览',
            sharedFilters: sharedFilterDefs,
            readOnly: true,
          };

          const stage = useSessionStageStore.getState();
          stage.seedStageState('ws-cohort-alpha', {
            loadedOnce: true,
            stageViews: [stageViewDef],
            activeStageViewId: 'cohort-overview',
            sharedFilterDefs,
            sharedFilters: { site: 'SITE-01', age_band: ['60-69'] },
            focusedEntity: { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' },
            excludeSemanticMissing: true,
            analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
          });
          stage.seedCards('ws-cohort-alpha', [sampleCard()]);

          const plainThought = decodeGraph({
            nodes: [
              { id: 'n-plain', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: '普通画布问题', response: '普通回答' } },
              { id: 'n-archived', position: { x: 0, y: 200 }, data: { stepKind: 'thought', question: '已归档', response: '归档', archived: true, replayContext: { version: 1, workspaceId: 'ws-cohort-alpha', capturedAt: '2026-12-06T03:00:00.000Z' } } },
            ],
            edges: [],
          })!.nodes;

          useWorkbench.setState({
            route: 'canvas',
            source: 'project',
            projectId: 'proj-ui-1',
            projectName: '视角回放 UI 画布',
            phytoryWorkspaceId: 'ws-canvas-default',
            sessionModeWorkspaceId: 'ws-cohort-alpha',
            sessionModeSessionId: 'sess-alpha-1',
            nodes: plainThought,
            edges: [],
            history: emptyHistory(),
            readOnly: false,
            recordPresentation: false,
            switchingProject: false,
          });

          // Send Composed View WITHOUT sessionId
          const cvRes = sendReportCardToCanvas(sampleCard(), {
            workspaceId: 'ws-cohort-alpha',
            sessionId: null,
            activeFilters: { visit_window: 'baseline' },
          });
          const composedNode = useWorkbench.getState().nodes.find((n) => n.id === cvRes.nodeId)!;

          // Send Thought Node WITH replayContext
          const turnRes = sendSessionTurnToCanvas(
            {
              index: 0,
              turn: 1,
              question: '验证基线缺失码排除口径',
              response: '排除 -4 和 99 后中位数稳定。',
              startSeq: 4,
              requestId: 'req-ui-1',
              userMessageId: 'msg-ui-1',
              at: '2026-12-06T03:00:00.000Z',
              tools: [],
            },
            'sess-alpha-1',
            { workspaceId: 'ws-cohort-alpha' },
          );
          const thoughtWithReplay = useWorkbench.getState().nodes.find((n) => n.id === turnRes.nodeId)!;

          const composedCardHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(CanvasComposedViewCard, {
                id: composedNode.id,
                data: composedNode.data,
                selected: true,
                dragging: false,
                type: 'workbench',
                zIndex: 1,
                isConnectable: true,
                positionAbsoluteX: 0,
                positionAbsoluteY: 0,
              }),
            ),
          ));

          const renderDrawer = (node: typeof composedNode, opts: { readOnly?: boolean } = {}) => {
            useWorkbench.setState({ readOnly: opts.readOnly === true });
            return withStoreSsrSync(() => renderToStaticMarkup(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(CanvasRightDrawer, { node, onClose: () => {} }),
              ),
            ));
          };

          const renderMenu = (nodeId: string, opts: { readOnly?: boolean } = {}) => {
            useWorkbench.setState({
              readOnly: opts.readOnly === true,
              menu: { kind: 'node', nodeId, x: 120, y: 120 },
            });
            return withStoreSsrSync(() => renderToStaticMarkup(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(NodeContextMenu, { onOpenDrawer: () => {} }),
              ),
            ));
          };

          // 1) Drawer when index matches
          const drawerMatchHtml = renderDrawer(composedNode);

          // 2) Drawer when current workspace Analysis Index updated
          stage.seedStageState('ws-cohort-alpha', { analysisIndexFingerprint: 'idx-fp-v2-e5f6g7h8' });
          const drawerIndexDiffHtml = renderDrawer(composedNode);
          const thoughtDrawerWithReplayHtml = renderDrawer(thoughtWithReplay);

          // 3) Drawer in readOnly mode
          const drawerReadOnlyHtml = renderDrawer(composedNode, { readOnly: true });
          useWorkbench.setState({ readOnly: false });

          // 4) Context Menus
          const composedNoSessionMenuHtml = renderMenu(composedNode.id);
          const thoughtWithReplayMenuHtml = renderMenu(thoughtWithReplay.id);
          const plainThoughtMenuHtml = renderMenu('n-plain');
          const readOnlyMenuHtml = renderMenu(composedNode.id, { readOnly: true });
          const archivedMenuHtml = renderMenu('n-archived', { readOnly: false });
          useWorkbench.setState({ readOnly: false, menu: null });

          // 5) WorkspaceReportStage 3-state banners
          // Exact
          stage.seedStageState('ws-cohort-alpha', { analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4' });
          stage.seedCards('ws-cohort-alpha', [sampleCard({ analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4' })]);
          await replayNodeViewInSessionMode(composedNode.id, { refresh: false });
          const stageExactHtml = withStoreSsrSync(() => renderToStaticMarkup(React.createElement(SessionModeRoute)));

          // Index changed
          useWorkbench.getState().enterCanvasMode();
          stage.seedStageState('ws-cohort-alpha', { analysisIndexFingerprint: 'idx-fp-v2-e5f6g7h8' });
          stage.seedCards('ws-cohort-alpha', [sampleCard({ analysisIndexFingerprint: 'idx-fp-v2-e5f6g7h8' })]);
          await replayNodeViewInSessionMode(composedNode.id, { refresh: false });
          const stageIndexChangedHtml = withStoreSsrSync(() => renderToStaticMarkup(React.createElement(SessionModeRoute)));

          // Degraded
          useWorkbench.getState().enterCanvasMode();
          stage.seedStageState('ws-cohort-alpha', {
            stageViews: [],
            sharedFilterDefs: [sharedFilterDefs[0]],
            analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
          });
          useSessionStageStore.setState((prev) => ({
            ...prev,
            byWorkspace: {
              ...prev.byWorkspace,
              'ws-cohort-alpha': { ...prev.byWorkspace['ws-cohort-alpha'], cards: [] },
            },
          }));
          await replayNodeViewInSessionMode(composedNode.id, { refresh: false });
          const stageDegradedHtml = withStoreSsrSync(() => renderToStaticMarkup(React.createElement(SessionModeRoute)));

          useSessionStageStore.getState().reset();
          resetWorkbenchStore();

          return {
            composedCardHtml,
            drawerMatchHtml,
            drawerIndexDiffHtml,
            drawerReadOnlyHtml,
            thoughtDrawerWithReplayHtml,
            composedNoSessionMenuHtml,
            thoughtWithReplayMenuHtml,
            plainThoughtMenuHtml,
            readOnlyMenuHtml,
            archivedMenuHtml,
            stageExactHtml,
            stageIndexChangedHtml,
            stageDegradedHtml,
            composedNodeId: composedNode.id,
          };
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('Slice 3: ComposedViewCard, CanvasRightDrawer, NodeContextMenu, and WorkspaceReportStage render replay provenance, index diff callout, CTA, and 3-state banners cleanly', async () => {
  const harness = await harnessPromise;
  const out = await harness.runUiSuite();

  // 1) ComposedViewCard: static rendering of kpi_strip / ranked_candidates / variable_dictionary, zero brand, clean ADR-0009 header
  for (const kind of ['kpi_strip', 'ranked_candidates', 'variable_dictionary']) {
    assert.match(out.composedCardHtml, new RegExp(`data-composed-block-kind="${kind}"`), `expected ${kind} block in static Composed View Card`);
  }
  assert.doesNotMatch(out.composedCardHtml, /CopilotKit|A2UI/i);
  assert.doesNotMatch(
    out.composedCardHtml,
    /data-context-replay-view|data-drawer-replay-view|data-context-continue-in-session|data-drawer-continue-in-session/,
    'ADR-0009: Card header must stay clean without replay/continue buttons',
  );

  // 2) CanvasRightDrawer: frozen provenance summary + conditional amber index-diff + primary CTA (even without sessionId)
  assert.match(out.drawerMatchHtml, /data-drawer-replay-provenance=/);
  assert.match(out.drawerMatchHtml, /ws-cohort-alpha/);
  assert.match(out.drawerMatchHtml, /cohort-overview/);
  assert.match(out.drawerMatchHtml, /idx-fp-v1-a1b2/);
  assert.doesNotMatch(out.drawerMatchHtml, /data-drawer-index-diff=/, 'No index diff callout when fingerprint matches');
  assert.match(out.drawerMatchHtml, /data-drawer-replay-view=""[^>]*>在会话模式恢复此视角<\/button>/);
  assert.doesNotMatch(out.drawerMatchHtml, /data-drawer-continue-in-session/, 'ADR-0016: Composed View without sessionId must NOT show Continue-in-Session');

  // Index diff callout shown when workspace index fingerprint differs
  assert.match(out.drawerIndexDiffHtml, /data-drawer-index-diff=/);
  assert.match(out.drawerIndexDiffHtml, /分析索引库已更新/);
  assert.match(out.drawerIndexDiffHtml, /idx-fp-v1-a1b2/);
  assert.match(out.drawerIndexDiffHtml, /idx-fp-v2-e5f6/);
  assert.doesNotMatch(out.drawerIndexDiffHtml, /data-drawer-premise-drift=/, 'Index diff callout is distinct from ADR-0012 Premise Drift');

  // Thought Node with replayContext also displays provenance, index diff, and replay CTA
  assert.match(out.thoughtDrawerWithReplayHtml, /data-drawer-replay-provenance=/);
  assert.match(out.thoughtDrawerWithReplayHtml, /data-drawer-index-diff=/);
  assert.match(out.thoughtDrawerWithReplayHtml, /data-drawer-replay-view=""[^>]*>在会话模式恢复此视角<\/button>/);

  // Read-only drawer keeps provenance readable while hiding the replay CTA
  assert.match(out.drawerReadOnlyHtml, /data-drawer-replay-provenance=/);
  assert.doesNotMatch(out.drawerReadOnlyHtml, /data-drawer-replay-view/);

  // 3) NodeContextMenu: View Replay item for Composed View (no sessionId) & Thought Node with replayContext; hidden otherwise
  assert.match(out.composedNoSessionMenuHtml, /data-context-replay-view=""[^>]*>.*在会话模式恢复此视角/);
  assert.doesNotMatch(out.composedNoSessionMenuHtml, /data-context-continue-in-session/);
  assert.match(out.thoughtWithReplayMenuHtml, /data-context-replay-view=""[^>]*>.*在会话模式恢复此视角/);
  assert.doesNotMatch(out.plainThoughtMenuHtml, /data-context-replay-view/);
  assert.doesNotMatch(out.readOnlyMenuHtml, /data-context-replay-view/);
  assert.doesNotMatch(out.archivedMenuHtml, /data-context-replay-view/);

  // 4) WorkspaceReportStage top non-blocking amber banner across 3 replay states
  assert.doesNotMatch(out.stageExactHtml, /data-stage-view-replay-banner=/, 'Exact replay must show zero warning banner');

  assert.match(out.stageIndexChangedHtml, /data-stage-view-replay-banner="index_changed"/);
  assert.match(out.stageIndexChangedHtml, /idx-fp-v1-a1b2/);
  assert.match(out.stageIndexChangedHtml, /idx-fp-v2-e5f6/);
  assert.match(out.stageIndexChangedHtml, /返回原画布快照对照/);
  assert.match(out.stageIndexChangedHtml, /data-replay-banner-dismiss=""/);

  assert.match(out.stageDegradedHtml, /data-stage-view-replay-banner="degraded"/);
  assert.match(out.stageDegradedHtml, /cohort-overview/);
  assert.match(out.stageDegradedHtml, /cohort-summary/);
  assert.match(out.stageDegradedHtml, /age_band/);
  assert.match(out.stageDegradedHtml, /返回原画布快照对照/);
  assert.match(out.stageDegradedHtml, /data-replay-banner-dismiss=""/);
});
