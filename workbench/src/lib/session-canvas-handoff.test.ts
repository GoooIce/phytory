import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  continueNodeInSessionMode,
  replayNodeViewInSessionMode,
  sendReportCardToCanvas,
} from './session-canvas-handoff.ts';
import { createSessionStageStore, useSessionStageStore } from './session-stage-store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { createHttpWorkspaceReportsTransport } from './workspace-reports-client.ts';
import { useWorkbench, type WorkbenchState } from '../store.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface HandoffTestHarness {
  runReportHandoffScenario: () => {
    first: { ok: boolean; deduplicated?: boolean; nodeId?: string; kind?: string };
    repeat: { ok: boolean; deduplicated?: boolean; nodeId?: string };
    changedFp: { ok: boolean; deduplicated?: boolean; nodeId?: string };
    afterArchive: { ok: boolean; deduplicated?: boolean; nodeId?: string };
    presetNoSession: { ok: boolean; nodeId?: string; resolvedSessionId: string | null };
    nodeCountAfterFirst: number;
    nodeCountAfterRepeat: number;
    nodeCountAfterChangedFp: number;
    nonOverlapping: boolean;
    savedViewValid: boolean;
    declarationValid: boolean;
    editReorderAccepted: boolean;
    provenanceReportId: string | undefined;
    provenanceWorkspaceId: string | undefined;
    provenanceSessionId: string | undefined;
    provenanceFingerprint: string | undefined;
    composedCardHtml: string;
    guardResults: Record<string, { ok: boolean; reason?: string; mutated: boolean }>;
  };
  runTurnHandoffScenario: () => {
    nodesAfterOrdinarySessionActivity: number;
    first: { ok: boolean; deduplicated?: boolean; nodeId?: string; kind?: string };
    repeat: { ok: boolean; deduplicated?: boolean; nodeId?: string };
    restored: { ok: boolean; deduplicated?: boolean; restored?: boolean; nodeId?: string };
    secondTurn: { ok: boolean; deduplicated?: boolean; nodeId?: string };
    nodeCountAfterFirst: number;
    nodeCountAfterRepeat: number;
    nodeCountAfterSecond: number;
    firstNodeMeta: {
      kind: string;
      question: string;
      response: string;
      importSessionId?: string;
      importTurn?: number;
      importTurnIndex?: number;
      dshSessionId?: string;
      dshTurnState?: string;
      importSource: boolean;
    };
    nonOverlapping: boolean;
    guardResults: Record<string, { ok: boolean; reason?: string; mutated: boolean }>;
  };
  runContinueInSessionScenario: () => {
    thoughtDirect: {
      result: { ok: boolean; sessionId: string | null; workspaceId: string | null };
      route: string;
      sessionModeWorkspaceId: string | null;
      sessionModeSessionId: string | null;
      preservedInSession: { projectId: string | null; selectedId: string | null; selectedIds: string[]; viewport: { x: number; y: number; zoom: number } };
      restoredInCanvas: { route: string; projectId: string | null; selectedId: string | null; selectedIds: string[]; viewport: { x: number; y: number; zoom: number } };
    };
    thoughtImported: { ok: boolean; sessionId: string | null; workspaceId: string | null };
    thoughtExecution: { ok: boolean; sessionId: string | null; workspaceId: string | null };
    composedWithSession: { ok: boolean; sessionId: string | null; workspaceId: string | null; focusedReportId: string | null };
    composedWithoutSession: { ok: boolean; reason?: string; routeAfter: string };
    blockedStates: Record<string, { ok: boolean; reason?: string; routeAfter: string }>;
  };
  runUiIntegrationSsr: () => {
    sessionModeWithHandoffHtml: string;
    reportNodeId: string;
    turnNodeId: string;
    thoughtMenuWritableHtml: string;
    thoughtMenuReadOnlyHtml: string;
    thoughtMenuArchivedHtml: string;
    composedWithSessionMenuHtml: string;
    composedWithoutSessionMenuHtml: string;
    thoughtDrawerWritableHtml: string;
    thoughtDrawerReadOnlyHtml: string;
    composedWithSessionDrawerHtml: string;
    composedWithoutSessionDrawerHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<HandoffTestHarness>({
    resolveDir,
    sourcefile: 'session-canvas-handoff-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { readCanvasViewDeclaration } from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { SessionModeRoute } from '../session/SessionModeRoute.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { editCanvasView, savedCanvasView } from './canvas-composed-view.ts';
      import { emptyHistory } from './history.ts';
      import { decodeGraph } from './model.ts';
      import {
        continueNodeInSessionMode,
        resolveNodeSessionIdForHandoff,
        sendReportCardToCanvas,
        sendSessionTurnToCanvas,
      } from './session-canvas-handoff.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { sessionTurnRegistry } from './session-turn-registry.ts';

      function makeRichReportCard(overrides = {}) {
        return {
          id: 'throughput-trend',
          kind: 'saved_view',
          title: '批次吞吐与失败率趋势',
          subtitle: '近 7 天核心批次聚合指标',
          badge: '已保存视图 · metrics-pack',
          source: 'workspace_view',
          packId: 'metrics-pack',
          status: 'ready',
          pinned: false,
          stale: false,
          fingerprint: 'fp-batch-v1',
          activeFilters: { window: '7d', only_errors: false },
          blocks: [
            { id: 'b-sum', kind: 'summary', title: '核心结论', markdown: '平均吞吐维持在 **1240 req/s**。' },
            { id: 'b-chk', kind: 'checklist', title: '核验清单', payload: { items: [{ id: 'c1', label: '延迟达标', checked: true }, { id: 'c2', label: '复查离群批次', checked: false }] } },
            { id: 'b-dlv', kind: 'delivery_brief', title: '交付摘要', markdown: '所有只读查询通过门禁校验。' },
            { id: 'b-src', kind: 'source', title: '数据说明', source: { table: 'batch_metrics', engine: 'sqlite' } },
            { id: 'b-ext', kind: 'extension', extensionType: 'metrics-pack:custom-unregistered', title: '扩展指标卡', markdown: '只读扩展摘要回退正文。' },
          ],
          chart: {
            schema_version: 'analysis-chart/1',
            id: 'chart-qps-1',
            title: '吞吐趋势图',
            renderer: 'flint',
            flint_spec: {
              data: { values: [{ batch: 'B-01', qps: 1200 }, { batch: 'B-02', qps: 1280 }] },
              chart_spec: { chartType: 'bar', encodings: { x: 'batch', y: 'qps' } },
            },
          },
          table: {
            columns: ['batch_id', 'qps', 'error_rate'],
            rows: [
              { batch_id: 'B-01', qps: 1200, error_rate: 0.01 },
              { batch_id: 'B-02', qps: 1280, error_rate: 0.02 },
            ],
            totalRows: 2,
            truncated: false,
          },
          provenance: {
            presetPath: '.phytory/reports/throughput.json',
            sourcePath: 'data/metrics.sqlite',
            sessionId: 'sess-report-origin-1',
          },
          ...overrides,
        };
      }

      function withSsrGlobals(fn) {
        const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        const workspaces = [
          { workspaceId: 'ws-bound-1', title: '性能分析工作区', path: '/tmp/ws-bound-1', sessionIds: ['sess-1'] },
        ];
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { title: '', body: {} } });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            location: { href: 'http://localhost:3080/', origin: 'http://localhost:3080', search: '' },
            innerWidth: 1440,
            innerHeight: 900,
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => true,
            __dshThoughtDagHost: {
              researchMaterials: {
                listWorkspaces: () => workspaces,
                getWorkspacesState: () => ({ phase: 'ready', items: workspaces }),
                subscribeWorkspaces: () => () => {},
              },
            },
          },
        });
        try {
          return fn();
        } finally {
          if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
          else Reflect.deleteProperty(globalThis, 'window');
          if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
          else Reflect.deleteProperty(globalThis, 'document');
        }
      }

      function withStoreSsrSync(fn) {
        const wbInit = useWorkbench.getInitialState();
        const prevWb = { ...wbInit };
        const stInit = useSessionStageStore.getInitialState();
        const prevSt = { byWorkspace: stInit.byWorkspace, lastCanvasHandoff: stInit.lastCanvasHandoff };
        Object.assign(wbInit, useWorkbench.getState());
        stInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
        stInit.lastCanvasHandoff = useSessionStageStore.getState().lastCanvasHandoff;
        try {
          return fn();
        } finally {
          Object.assign(wbInit, prevWb);
          stInit.byWorkspace = prevSt.byWorkspace;
          stInit.lastCanvasHandoff = prevSt.lastCanvasHandoff;
        }
      }

      export function runReportHandoffScenario() {
        const seedGraph = decodeGraph({
          nodes: [
            {
              id: 'existing-thought-1',
              position: { x: 0, y: 0 },
              width: 420,
              height: 260,
              data: { stepKind: 'thought', question: '现有思维节点', response: '已有结论', dshSessionId: 'sess-existing' },
            },
          ],
          edges: [],
        });

        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          projectId: 'proj-handoff',
          projectName: '性能分析｜主画布',
          phytoryWorkspaceId: 'ws-bound-1',
          sessionModeWorkspaceId: 'ws-bound-1',
          sessionModeSessionId: 'sess-active-1',
          route: 'session',
          nodes: seedGraph.nodes,
          edges: [],
          history: emptyHistory(),
        });

        const card = makeRichReportCard();
        const first = sendReportCardToCanvas(card, { workspaceId: 'ws-bound-1' });
        const stateAfterFirst = useWorkbench.getState();
        const createdNode = stateAfterFirst.nodes.find((n) => n.id === first.nodeId);
        const existingNode = stateAfterFirst.nodes.find((n) => n.id === 'existing-thought-1');
        const nonOverlapping = Boolean(
          createdNode
          && existingNode
          && (createdNode.position.x >= existingNode.position.x + 420 || createdNode.position.y >= existingNode.position.y + 260),
        );

        const view = createdNode ? savedCanvasView(createdNode.data.canvasResearchView) : null;
        const receipt = view?.declarations.at(-1) ?? null;
        const declarationValid = Boolean(receipt && readCanvasViewDeclaration(receipt.declaration));
        const componentIds = receipt ? receipt.declaration.components.map((c) => c.id) : [];
        const reorderedIds = componentIds.length >= 2
          ? [componentIds[1], componentIds[0], ...componentIds.slice(2)]
          : componentIds;
        const editGraph = editCanvasView(
          { nodes: stateAfterFirst.nodes, edges: stateAfterFirst.edges, source: 'project', projectId: 'proj-handoff' },
          first.nodeId,
          { order: reorderedIds },
          view,
        );
        const editReorderAccepted = editGraph !== null;

        const composedCardHtml = withSsrGlobals(() => withStoreSsrSync(() => renderToStaticMarkup(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(CanvasComposedViewCard, {
              id: createdNode.id,
              data: createdNode.data,
              selected: false,
              type: 'workbench',
              dragging: false,
              zIndex: 0,
              isConnectable: true,
              positionAbsoluteX: createdNode.position.x,
              positionAbsoluteY: createdNode.position.y,
            }),
          ),
        )));

        // Repeat identical send -> deduplicated!
        const repeat = sendReportCardToCanvas(card, { workspaceId: 'ws-bound-1' });
        const nodeCountAfterRepeat = useWorkbench.getState().nodes.length;

        // Changed fingerprint -> creates new snapshot node!
        const changedFp = sendReportCardToCanvas(makeRichReportCard({ fingerprint: 'fp-batch-v2' }), { workspaceId: 'ws-bound-1' });
        const nodeCountAfterChangedFp = useWorkbench.getState().nodes.length;

        // Archiving first node allows sending original fingerprint again without ID collision
        useWorkbench.getState().setArchived([first.nodeId], true);
        const afterArchive = sendReportCardToCanvas(card, { workspaceId: 'ws-bound-1' });

        // Preset report with NO sessionId does not leak a fake session ID
        useWorkbench.setState({ sessionModeSessionId: null });
        const presetNoSessionCard = makeRichReportCard({
          id: 'local-sqlite-preset',
          source: 'workspace_local',
          provenance: { presetPath: '.phytory/reports/local.json', sourcePath: 'data/metrics.sqlite' },
        });
        const presetNoSessionRes = sendReportCardToCanvas(presetNoSessionCard, { workspaceId: 'ws-bound-1', sessionId: null });
        const presetNode = useWorkbench.getState().nodes.find((n) => n.id === presetNoSessionRes.nodeId);
        const presetNoSession = {
          ok: presetNoSessionRes.ok,
          nodeId: presetNoSessionRes.nodeId,
          resolvedSessionId: presetNode ? resolveNodeSessionIdForHandoff(presetNode) : null,
        };

        // Read-only / presentation / switching / missing-project guards
        const guardCases = [
          ['readOnly', { readOnly: true, recordPresentation: false, switchingProject: false, source: 'project', projectId: 'proj-handoff' }],
          ['presentation', { readOnly: false, recordPresentation: true, switchingProject: false, source: 'project', projectId: 'proj-handoff' }],
          ['switchingProject', { readOnly: false, recordPresentation: false, switchingProject: true, source: 'project', projectId: 'proj-handoff' }],
          ['noProject', { readOnly: false, recordPresentation: false, switchingProject: false, source: 'corpus', projectId: null }],
        ];
        const guardResults = {};
        for (const [label, patch] of guardCases) {
          useWorkbench.setState(patch);
          const beforeCount = useWorkbench.getState().nodes.length;
          const beforeRev = useWorkbench.getState().revision;
          const res = sendReportCardToCanvas(makeRichReportCard({ id: 'guard-card-' + label }));
          guardResults[label] = {
            ok: res.ok,
            reason: res.reason,
            mutated: useWorkbench.getState().nodes.length !== beforeCount || useWorkbench.getState().revision !== beforeRev,
          };
        }

        resetWorkbenchStore();
        return {
          first,
          repeat,
          changedFp,
          afterArchive,
          presetNoSession,
          nodeCountAfterFirst: stateAfterFirst.nodes.length,
          nodeCountAfterRepeat,
          nodeCountAfterChangedFp,
          nonOverlapping,
          savedViewValid: view !== null,
          declarationValid,
          editReorderAccepted,
          provenanceReportId: view?.handoffProvenance?.reportId,
          provenanceWorkspaceId: view?.handoffProvenance?.workspaceId,
          provenanceSessionId: view?.handoffProvenance?.sessionId,
          provenanceFingerprint: view?.handoffProvenance?.fingerprint,
          composedCardHtml,
          guardResults,
        };
      }

      export function runTurnHandoffScenario() {
        useSessionStageStore.getState().reset();
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          projectId: 'proj-turns',
          projectName: '会话互导测试画布',
          phytoryWorkspaceId: 'ws-bound-1',
          sessionModeWorkspaceId: 'ws-bound-1',
          sessionModeSessionId: 'sess-chat-42',
          route: 'session',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });

        // Ordinary Session Mode log ingestion, citations, and stage actions MUST NOT mutate canvas nodes!
        const sampleLog = [
          JSON.stringify({ type: 'session', id: 'sess-chat-42', cwd: '/tmp/ws-bound-1' }),
          JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
          JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: '随便试一下改配色' } }),
          JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: '已调整配色。' } } }),
          JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: 'completed' } }),
          JSON.stringify({ type: 'turn/start', seq: 5, data: { turn: 2 } }),
          JSON.stringify({ type: 'user/message', seq: 6, data: { id: 'u2', content: '总结一下缓存失效根因' } }),
          JSON.stringify({ type: 'assistant/message', seq: 7, data: { message: { id: 'a2', content: '根因是冷启动并发击穿本地 WAL 锁。' } } }),
          JSON.stringify({ type: 'turn/end', seq: 8, data: { turn: 2, reason: 'completed' } }),
        ].join('\\n');

        useSessionStageStore.getState().ingestSessionLogEvents('ws-bound-1', sampleLog, { autoRefresh: false });
        useSessionStageStore.getState().citeReport('ws-bound-1', { reportId: 'r1', title: '报表 1' });
        useSessionStageStore.getState().applyStageAction('ws-bound-1', { action: 'pin_report', reportId: 'r1', pinned: true });
        const nodesAfterOrdinarySessionActivity = useWorkbench.getState().nodes.length;

        const turn0 = { index: 0, turn: 1, question: '随便试一下改配色', response: '已调整配色。', itemIds: [], tools: [], startSeq: 2, endSeq: 4, finished: true };
        const turn1 = { index: 1, turn: 2, question: '总结一下缓存失效根因', response: '根因是冷启动并发击穿本地 WAL 锁。', itemIds: [], tools: [], startSeq: 6, endSeq: 8, finished: true };

        const first = sendSessionTurnToCanvas(turn1, 'sess-chat-42', { sessionTitle: '缓存排查会话' });
        const nodeCountAfterFirst = useWorkbench.getState().nodes.length;
        const created = useWorkbench.getState().nodes.find((n) => n.id === first.nodeId);

        // Repeat send deduplicates
        const repeat = sendSessionTurnToCanvas(turn1, 'sess-chat-42');
        const nodeCountAfterRepeat = useWorkbench.getState().nodes.length;

        // Soft-removing and re-sending restores without duplicating
        useWorkbench.setState({
          nodes: useWorkbench.getState().nodes.map((n) => (
            n.id === first.nodeId ? { ...n, data: { ...n.data, sessionCopyRemoved: true } } : n
          )),
        });
        const restored = sendSessionTurnToCanvas(turn1, 'sess-chat-42');

        // Sending a second turn creates a distinct non-overlapping node
        const secondTurn = sendSessionTurnToCanvas(turn0, 'sess-chat-42');
        const nodesAfterSecond = useWorkbench.getState().nodes;
        const firstNodeNow = nodesAfterSecond.find((n) => n.id === first.nodeId);
        const secondNodeNow = nodesAfterSecond.find((n) => n.id === secondTurn.nodeId);
        const nonOverlapping = Boolean(
          firstNodeNow
          && secondNodeNow
          && (secondNodeNow.position.x !== firstNodeNow.position.x || secondNodeNow.position.y !== firstNodeNow.position.y),
        );

        const guardCases = [
          ['readOnly', { readOnly: true, recordPresentation: false, switchingProject: false, source: 'project', projectId: 'proj-turns' }],
          ['presentation', { readOnly: false, recordPresentation: true, switchingProject: false, source: 'project', projectId: 'proj-turns' }],
          ['switchingProject', { readOnly: false, recordPresentation: false, switchingProject: true, source: 'project', projectId: 'proj-turns' }],
          ['noProject', { readOnly: false, recordPresentation: false, switchingProject: false, source: 'corpus', projectId: null }],
        ];
        const guardResults = {};
        for (const [label, patch] of guardCases) {
          useWorkbench.setState(patch);
          const beforeCount = useWorkbench.getState().nodes.length;
          const res = sendSessionTurnToCanvas({ index: 9, turn: 10, question: 'Q', response: 'A', itemIds: [], tools: [] }, 'sess-guard');
          guardResults[label] = {
            ok: res.ok,
            reason: res.reason,
            mutated: useWorkbench.getState().nodes.length !== beforeCount,
          };
        }

        useSessionStageStore.getState().reset();
        resetWorkbenchStore();
        return {
          nodesAfterOrdinarySessionActivity,
          first,
          repeat,
          restored,
          secondTurn,
          nodeCountAfterFirst,
          nodeCountAfterRepeat,
          nodeCountAfterSecond: nodesAfterSecond.length,
          firstNodeMeta: {
            kind: created.data.kind,
            question: created.data.question,
            response: created.data.response,
            importSessionId: created.data.importSessionId,
            importTurn: created.data.importTurn,
            importTurnIndex: created.data.importTurnIndex,
            dshSessionId: created.data.dshSessionId,
            dshTurnState: created.data.dshTurnState,
            importSource: created.data.importSource,
          },
          nonOverlapping,
          guardResults,
        };
      }

      export function runContinueInSessionScenario() {
        useSessionStageStore.getState().reset();
        useSessionStageStore.getState().seedCards('ws-bound-1', [makeRichReportCard()]);

        const graph = decodeGraph({
          nodes: [
            {
              id: 't-dsh',
              position: { x: 40, y: 80 },
              data: { stepKind: 'thought', question: 'Q1', response: 'A1', dshSessionId: 'sess-dsh-1', dshTurnState: 'completed' },
            },
            {
              id: 't-import',
              position: { x: 520, y: 80 },
              data: { stepKind: 'thought', question: 'Q2', response: 'A2', importSessionId: 'sess-import-2', importTurn: 3 },
            },
            {
              id: 't-exec',
              position: { x: 1000, y: 80 },
              data: {
                stepKind: 'thought',
                question: 'Q3',
                response: 'A3',
                canvasExecution: {
                  version: 1,
                  projectId: 'proj-canvas-1',
                  nodeId: 't-exec',
                  requestId: 't-exec',
                  attemptId: 'att-1',
                  sessionId: 'sess-exec-3',
                  startedAt: '2026-12-03T00:00:00.000Z',
                  delivery: 'accepted',
                  observation: 'completed',
                },
              },
            },
            {
              id: 't-archived',
              position: { x: 40, y: 400 },
              data: { stepKind: 'thought', question: 'Archived', response: 'Old', dshSessionId: 'sess-arch', archived: true },
            },
          ],
          edges: [],
        });

        const initialViewport = { x: 312, y: -144, zoom: 1.25 };
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          projectId: 'proj-canvas-1',
          projectName: 'Canvas Primary',
          phytoryWorkspaceId: 'ws-bound-1',
          route: 'canvas',
          selectedId: 't-dsh',
          selectedIds: ['t-dsh'],
          viewport: { ...initialViewport },
          nodes: graph.nodes,
          edges: [],
          history: emptyHistory(),
        });

        // Create two composed views: one with source session and one without
        const withSessionRes = sendReportCardToCanvas(makeRichReportCard(), {
          workspaceId: 'ws-bound-1',
          sessionId: 'sess-report-origin-1',
        });
        const withoutSessionRes = sendReportCardToCanvas(
          makeRichReportCard({
            id: 'preset-no-sess',
            provenance: { presetPath: '.phytory/reports/p.json' },
          }),
          { workspaceId: 'ws-bound-1', sessionId: null },
        );

        // 1. Continue Thought Node (dshSessionId) -> Session Mode -> Back to Canvas
        useWorkbench.setState({ route: 'canvas', selectedId: 't-dsh', selectedIds: ['t-dsh'], viewport: { ...initialViewport } });
        const r1 = continueNodeInSessionMode('t-dsh');
        const inSession = useWorkbench.getState();
        const preservedInSession = {
          projectId: inSession.projectId,
          selectedId: inSession.selectedId,
          selectedIds: [...inSession.selectedIds],
          viewport: { ...inSession.viewport },
        };
        useWorkbench.getState().enterCanvasMode();
        const backCanvas = useWorkbench.getState();
        const restoredInCanvas = {
          route: backCanvas.route,
          projectId: backCanvas.projectId,
          selectedId: backCanvas.selectedId,
          selectedIds: [...backCanvas.selectedIds],
          viewport: { ...backCanvas.viewport },
        };

        // 2. Imported Thought Node
        useWorkbench.setState({ route: 'canvas' });
        const thoughtImported = continueNodeInSessionMode('t-import');

        // 3. Execution Thought Node
        useWorkbench.setState({ route: 'canvas' });
        const thoughtExecution = continueNodeInSessionMode('t-exec');

        // 4. Composed View Node with source session -> aligns session + focuses report card
        useWorkbench.setState({ route: 'canvas' });
        const rComposed = continueNodeInSessionMode(withSessionRes.nodeId);
        const focusedReportId = useSessionStageStore.getState().getWorkspaceSlice('ws-bound-1').focusedReportId;

        // 5. Composed View Node WITHOUT source session -> blocked cleanly
        useWorkbench.setState({ route: 'canvas' });
        const rNoSess = continueNodeInSessionMode(withoutSessionRes.nodeId);
        const composedWithoutSession = {
          ok: rNoSess.ok,
          reason: rNoSess.reason,
          routeAfter: useWorkbench.getState().route,
        };

        // 6. Blocked states: archived, readOnly, presentation, switchingProject
        const blockedStates = {};
        useWorkbench.setState({ route: 'canvas', readOnly: false, recordPresentation: false, switchingProject: false });
        const rArch = continueNodeInSessionMode('t-archived');
        blockedStates.archived = { ok: rArch.ok, reason: rArch.reason, routeAfter: useWorkbench.getState().route };

        for (const [label, patch] of [
          ['readOnly', { readOnly: true, recordPresentation: false, switchingProject: false }],
          ['presentation', { readOnly: false, recordPresentation: true, switchingProject: false }],
          ['switchingProject', { readOnly: false, recordPresentation: false, switchingProject: true }],
        ]) {
          useWorkbench.setState({ route: 'canvas', ...patch });
          const r = continueNodeInSessionMode('t-dsh');
          blockedStates[label] = { ok: r.ok, reason: r.reason, routeAfter: useWorkbench.getState().route };
        }

        useSessionStageStore.getState().reset();
        resetWorkbenchStore();
        return {
          thoughtDirect: {
            result: { ok: r1.ok, sessionId: r1.sessionId, workspaceId: r1.workspaceId },
            route: inSession.route,
            sessionModeWorkspaceId: inSession.sessionModeWorkspaceId,
            sessionModeSessionId: inSession.sessionModeSessionId,
            preservedInSession,
            restoredInCanvas,
          },
          thoughtImported: { ok: thoughtImported.ok, sessionId: thoughtImported.sessionId, workspaceId: thoughtImported.workspaceId },
          thoughtExecution: { ok: thoughtExecution.ok, sessionId: thoughtExecution.sessionId, workspaceId: thoughtExecution.workspaceId },
          composedWithSession: { ok: rComposed.ok, sessionId: rComposed.sessionId, workspaceId: rComposed.workspaceId, focusedReportId },
          composedWithoutSession,
          blockedStates,
        };
      }

      export function runUiIntegrationSsr() {
        return withSsrGlobals(() => {
          useSessionStageStore.getState().reset();
          const card = makeRichReportCard();
          useSessionStageStore.getState().seedCards('ws-bound-1', [card]);

          const seedGraph = decodeGraph({
            nodes: [
              {
                id: 'n-thought-ui',
                position: { x: 0, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '分析批次吞吐',
                  response: '吞吐稳定在 1240 req/s。',
                  dshSessionId: 'sess-ui-1',
                  dshTurnState: 'completed',
                },
              },
              {
                id: 'n-thought-archived',
                position: { x: 400, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '已归档节点',
                  response: '归档内容',
                  dshSessionId: 'sess-arch-1',
                  dshTurnState: 'completed',
                  archived: true,
                },
              },
            ],
            edges: [],
          });

          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            recordPresentation: false,
            switchingProject: false,
            projectId: 'proj-ui',
            projectName: 'UI 集成画布',
            phytoryWorkspaceId: 'ws-bound-1',
            sessionModeWorkspaceId: 'ws-bound-1',
            sessionModeSessionId: 'sess-ui-1',
            route: 'session',
            nodes: seedGraph.nodes,
            edges: [],
            history: emptyHistory(),
          });

          // Send both a report card and turn 0 to the canvas so SessionModeRoute reflects sent badges + banner
          const reportRes = sendReportCardToCanvas(card, { workspaceId: 'ws-bound-1', sessionId: 'sess-ui-1' });
          const noSessionReportRes = sendReportCardToCanvas(
            makeRichReportCard({
              id: 'preset-no-sess-ui',
              provenance: { presetPath: '.phytory/reports/static.json' },
            }),
            { workspaceId: 'ws-bound-1', sessionId: null },
          );
          const turn0 = { index: 0, turn: 1, question: '列出关键指标', response: 'P99 延迟 3.18ms。', itemIds: [], tools: [], startSeq: 2, endSeq: 4, finished: true };
          const turnRes = sendSessionTurnToCanvas(turn0, 'sess-ui-1');

          useSessionStageStore.getState().recordCanvasHandoff({
            kind: 'report',
            workspaceId: 'ws-bound-1',
            id: card.id,
            title: card.title,
            nodeId: reportRes.nodeId,
            deduplicated: false,
          });

          const sessionLog = [
            JSON.stringify({ type: 'session', id: 'sess-ui-1', cwd: '/tmp/ws-bound-1' }),
            JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
            JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: '列出关键指标' } }),
            JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: 'P99 延迟 3.18ms。' } } }),
            JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: 'completed' } }),
            JSON.stringify({ type: 'turn/start', seq: 5, data: { turn: 2 } }),
            JSON.stringify({ type: 'user/message', seq: 6, data: { id: 'u2', content: '第二轮未发送问题' } }),
            JSON.stringify({ type: 'assistant/message', seq: 7, data: { message: { id: 'a2', content: '第二轮回答。' } } }),
            JSON.stringify({ type: 'turn/end', seq: 8, data: { turn: 2, reason: 'completed' } }),
          ].join('\\n');

          sessionTurnRegistry.reset();
          sessionTurnRegistry.seedSessionSnapshot('sess-ui-1', {
            workspaceId: 'ws-bound-1',
            logText: sessionLog,
            approvals: [
              {
                id: 'auto-appr-1',
                kind: 'confirm',
                auto: true,
                name: 'read_file',
                toolName: 'read_file',
                query: 'read data/metrics.csv',
                arguments: null,
              },
            ],
          });
          const sessionModeWithHandoffHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(SessionModeRoute),
          ));
          sessionTurnRegistry.reset();

          const renderMenuFor = (nodeId, wbPatch = {}) => {
            useWorkbench.setState({
              readOnly: false,
              recordPresentation: false,
              switchingProject: false,
              menu: { kind: 'node', x: 100, y: 100, nodeId },
              ...wbPatch,
            });
            return withStoreSsrSync(() => renderToStaticMarkup(
              React.createElement(ReactFlowProvider, null, React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
            ));
          };

          const renderDrawerFor = (nodeId, wbPatch = {}) => {
            useWorkbench.setState({
              readOnly: false,
              recordPresentation: false,
              switchingProject: false,
              ...wbPatch,
            });
            const node = useWorkbench.getState().nodes.find((n) => n.id === nodeId);
            return withStoreSsrSync(() => renderToStaticMarkup(
              React.createElement(ReactFlowProvider, null, React.createElement(CanvasRightDrawer, { node, onClose: () => {} })),
            ));
          };

          const thoughtMenuWritableHtml = renderMenuFor('n-thought-ui');
          const thoughtMenuReadOnlyHtml = renderMenuFor('n-thought-ui', { readOnly: true });
          const thoughtMenuArchivedHtml = renderMenuFor('n-thought-archived');
          const composedWithSessionMenuHtml = renderMenuFor(reportRes.nodeId);
          const composedWithoutSessionMenuHtml = renderMenuFor(noSessionReportRes.nodeId);

          const thoughtDrawerWritableHtml = renderDrawerFor('n-thought-ui');
          const thoughtDrawerReadOnlyHtml = renderDrawerFor('n-thought-ui', { readOnly: true });
          const composedWithSessionDrawerHtml = renderDrawerFor(reportRes.nodeId);
          const composedWithoutSessionDrawerHtml = renderDrawerFor(noSessionReportRes.nodeId);

          useSessionStageStore.getState().reset();
          resetWorkbenchStore();

          return {
            sessionModeWithHandoffHtml,
            reportNodeId: reportRes.nodeId,
            turnNodeId: turnRes.nodeId,
            thoughtMenuWritableHtml,
            thoughtMenuReadOnlyHtml,
            thoughtMenuArchivedHtml,
            composedWithSessionMenuHtml,
            composedWithoutSessionMenuHtml,
            thoughtDrawerWritableHtml,
            thoughtDrawerReadOnlyHtml,
            composedWithSessionDrawerHtml,
            composedWithoutSessionDrawerHtml,
          };
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('sendReportCardToCanvas creates schema-compliant Composed View Node rendered via headless CopilotSurface and deduplicates repeats', async () => {
  const harness = await harnessPromise;
  const out = harness.runReportHandoffScenario();

  assert.equal(out.first.ok, true);
  assert.equal(out.first.deduplicated, false);
  assert.equal(out.first.kind, 'composed-view');
  assert.ok(out.first.nodeId);
  assert.equal(out.nodeCountAfterFirst, 2);
  assert.equal(out.nonOverlapping, true, 'new Composed View Node must be placed collision-free');
  assert.equal(out.savedViewValid, true, 'SavedCanvasView schema check must pass');
  assert.equal(out.declarationValid, true, 'readCanvasViewDeclaration must accept generated declaration');
  assert.equal(out.editReorderAccepted, true, 'editCanvasView reorder must accept generated composed view');

  assert.equal(out.provenanceReportId, 'throughput-trend');
  assert.equal(out.provenanceWorkspaceId, 'ws-bound-1');
  assert.equal(out.provenanceSessionId, 'sess-report-origin-1');
  assert.equal(out.provenanceFingerprint, 'fp-batch-v1');

  // Rendered Composed View Card covers all generic blocks + object-row table + analysis-chart/1 + fail-closed extension, with zero CopilotKit brand
  for (const kind of ['summary', 'table', 'chart', 'checklist', 'source', 'delivery_brief', 'extension']) {
    assert.match(out.composedCardHtml, new RegExp(`data-composed-block-kind="${kind}"`), `expected block kind ${kind}`);
  }
  assert.match(out.composedCardHtml, /data-composed-table=""/);
  assert.match(out.composedCardHtml, /B-01/);
  assert.match(out.composedCardHtml, /data-composed-chart-type="bar"/);
  assert.match(out.composedCardHtml, /data-composed-fallback="markdown"/);
  assert.match(out.composedCardHtml, /只读来源与溯源/);
  assert.doesNotMatch(out.composedCardHtml, /CopilotKit|A2UI/i);
  // ADR-0009 clean card header: no inline Continue-in-Session button on card header
  assert.doesNotMatch(out.composedCardHtml, /data-context-continue-in-session|data-drawer-continue-in-session/);

  // Deduplication on identical repeat send
  assert.equal(out.repeat.ok, true);
  assert.equal(out.repeat.deduplicated, true);
  assert.equal(out.repeat.nodeId, out.first.nodeId);
  assert.equal(out.nodeCountAfterRepeat, 2);

  // Changed fingerprint creates a new node
  assert.equal(out.changedFp.ok, true);
  assert.equal(out.changedFp.deduplicated, false);
  assert.notEqual(out.changedFp.nodeId, out.first.nodeId);
  assert.equal(out.nodeCountAfterChangedFp, 3);

  // Archiving original allows clean re-send without ID collision
  assert.equal(out.afterArchive.ok, true);
  assert.equal(out.afterArchive.deduplicated, false);
  assert.notEqual(out.afterArchive.nodeId, out.first.nodeId);

  // Preset report without session never leaks a synthetic session ID
  assert.equal(out.presetNoSession.ok, true);
  assert.equal(out.presetNoSession.resolvedSessionId, null);

  // Read-only / presentation / switching / missing-project guards do not mutate state
  for (const [label, expectedReason] of [
    ['readOnly', 'read-only'],
    ['presentation', 'presentation'],
    ['switchingProject', 'switching-project'],
    ['noProject', 'no-project'],
  ]) {
    assert.equal(out.guardResults[label].ok, false, `${label} must reject handoff`);
    assert.equal(out.guardResults[label].reason, expectedReason);
    assert.equal(out.guardResults[label].mutated, false, `${label} must not mutate canvas state`);
  }
});

test('sendSessionTurnToCanvas creates deduplicated Thought Node with dsh provenance and ordinary Session Mode activity never writes to canvas', async () => {
  const harness = await harnessPromise;
  const out = harness.runTurnHandoffScenario();

  assert.equal(out.nodesAfterOrdinarySessionActivity, 0, 'ordinary Session Mode turns/actions must NEVER write to canvas');

  assert.equal(out.first.ok, true);
  assert.equal(out.first.deduplicated, false);
  assert.equal(out.first.kind, 'thought');
  assert.equal(out.nodeCountAfterFirst, 1, 'only the single explicitly chosen turn is added');
  assert.equal(out.firstNodeMeta.kind, 'thought');
  assert.equal(out.firstNodeMeta.question, '总结一下缓存失效根因');
  assert.equal(out.firstNodeMeta.response, '根因是冷启动并发击穿本地 WAL 锁。');
  assert.equal(out.firstNodeMeta.importSessionId, 'sess-chat-42');
  assert.equal(out.firstNodeMeta.importTurn, 2);
  assert.equal(out.firstNodeMeta.importTurnIndex, 1);
  assert.equal(out.firstNodeMeta.dshSessionId, 'sess-chat-42');
  assert.equal(out.firstNodeMeta.dshTurnState, 'completed');
  assert.equal(out.firstNodeMeta.importSource, true);

  // Repeat send deduplicates
  assert.equal(out.repeat.ok, true);
  assert.equal(out.repeat.deduplicated, true);
  assert.equal(out.repeat.nodeId, out.first.nodeId);
  assert.equal(out.nodeCountAfterRepeat, 1);

  // Soft-removed turn restores in place without duplicating
  assert.equal(out.restored.ok, true);
  assert.equal(out.restored.restored, true);
  assert.equal(out.restored.nodeId, out.first.nodeId);

  // Second explicit turn adds a distinct non-overlapping node
  assert.equal(out.secondTurn.ok, true);
  assert.equal(out.secondTurn.deduplicated, false);
  assert.notEqual(out.secondTurn.nodeId, out.first.nodeId);
  assert.equal(out.nodeCountAfterSecond, 2);
  assert.equal(out.nonOverlapping, true);

  for (const [label, expectedReason] of [
    ['readOnly', 'read-only'],
    ['presentation', 'presentation'],
    ['switchingProject', 'switching-project'],
    ['noProject', 'no-project'],
  ]) {
    assert.equal(out.guardResults[label].ok, false);
    assert.equal(out.guardResults[label].reason, expectedReason);
    assert.equal(out.guardResults[label].mutated, false);
  }
});

test('continueNodeInSessionMode aligns workspace and session ID while preserving canvas project, selection, and viewport', async () => {
  const harness = await harnessPromise;
  const out = harness.runContinueInSessionScenario();

  assert.equal(out.thoughtDirect.result.ok, true);
  assert.equal(out.thoughtDirect.route, 'session');
  assert.equal(out.thoughtDirect.sessionModeWorkspaceId, 'ws-bound-1');
  assert.equal(out.thoughtDirect.sessionModeSessionId, 'sess-dsh-1');
  assert.deepEqual(out.thoughtDirect.preservedInSession, {
    projectId: 'proj-canvas-1',
    selectedId: 't-dsh',
    selectedIds: ['t-dsh'],
    viewport: { x: 312, y: -144, zoom: 1.25 },
  });
  assert.deepEqual(out.thoughtDirect.restoredInCanvas, {
    route: 'canvas',
    projectId: 'proj-canvas-1',
    selectedId: 't-dsh',
    selectedIds: ['t-dsh'],
    viewport: { x: 312, y: -144, zoom: 1.25 },
  });

  assert.equal(out.thoughtImported.ok, true);
  assert.equal(out.thoughtImported.sessionId, 'sess-import-2');
  assert.equal(out.thoughtImported.workspaceId, 'ws-bound-1');

  assert.equal(out.thoughtExecution.ok, true);
  assert.equal(out.thoughtExecution.sessionId, 'sess-exec-3');
  assert.equal(out.thoughtExecution.workspaceId, 'ws-bound-1');

  assert.equal(out.composedWithSession.ok, true);
  assert.equal(out.composedWithSession.sessionId, 'sess-report-origin-1');
  assert.equal(out.composedWithSession.workspaceId, 'ws-bound-1');
  assert.equal(out.composedWithSession.focusedReportId, 'throughput-trend');

  assert.equal(out.composedWithoutSession.ok, false);
  assert.equal(out.composedWithoutSession.reason, 'no-session');
  assert.equal(out.composedWithoutSession.routeAfter, 'canvas');

  for (const [label, expectedReason] of [
    ['archived', 'archived'],
    ['readOnly', 'read-only'],
    ['presentation', 'presentation'],
    ['switchingProject', 'switching-project'],
  ]) {
    assert.equal(out.blockedStates[label].ok, false);
    assert.equal(out.blockedStates[label].reason, expectedReason);
    assert.equal(out.blockedStates[label].routeAfter, 'canvas');
  }
});

test('SessionModeRoute, NodeContextMenu, and CanvasRightDrawer expose explicit bidirectional handoff controls cleanly', async () => {
  const harness = await harnessPromise;
  const out = harness.runUiIntegrationSsr();

  // SessionModeRoute inline handoff banner with clickable 去画布查看 button
  assert.match(out.sessionModeWithHandoffHtml, /data-session-handoff-banner=""/);
  assert.match(out.sessionModeWithHandoffHtml, new RegExp(`data-handoff-open-canvas="${out.reportNodeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.match(out.sessionModeWithHandoffHtml, /去画布查看/);
  // Already-sent report card and turn 0 marked cleanly, while turn 1 stays unsent
  assert.match(out.sessionModeWithHandoffHtml, new RegExp(`data-report-card-sent-node="${out.reportNodeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.match(out.sessionModeWithHandoffHtml, new RegExp(`data-chat-sent-node="${out.turnNodeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.match(out.sessionModeWithHandoffHtml, /已在画布 · 查看/);
  assert.match(out.sessionModeWithHandoffHtml, /data-chat-send-canvas="1"[^>]*>发送到画布<\/button>/);
  // Migrated approval safety guard: auto policy event renders read-only without allow/reject buttons
  assert.match(out.sessionModeWithHandoffHtml, /data-session-approval-readonly=""/);
  assert.doesNotMatch(out.sessionModeWithHandoffHtml, /data-session-approval-allow="auto-appr-1"/);

  // NodeContextMenu: Thought Node + Composed View with source session expose 在会话模式继续
  assert.match(out.thoughtMenuWritableHtml, /data-context-continue-in-session=""[^>]*>.*在会话模式继续/);
  assert.match(out.composedWithSessionMenuHtml, /data-context-continue-in-session=""[^>]*>.*在会话模式继续/);
  assert.doesNotMatch(out.composedWithoutSessionMenuHtml, /data-context-continue-in-session/);
  assert.doesNotMatch(out.thoughtMenuReadOnlyHtml, /data-context-continue-in-session/);
  assert.doesNotMatch(out.thoughtMenuArchivedHtml, /data-context-continue-in-session/);

  // CanvasRightDrawer: Thought Node + Composed View with source session expose 在会话模式继续
  assert.match(out.thoughtDrawerWritableHtml, /data-drawer-continue-in-session=""[^>]*>在会话模式继续<\/button>/);
  assert.match(out.composedWithSessionDrawerHtml, /data-drawer-continue-in-session=""[^>]*>在会话模式继续<\/button>/);
  assert.doesNotMatch(out.composedWithoutSessionDrawerHtml, /data-drawer-continue-in-session/);
  assert.doesNotMatch(out.thoughtDrawerReadOnlyHtml, /data-drawer-continue-in-session/);
});

test('session-canvas-handoff supports injected workbenchStore and stageStore ports without mutating global singletons', async () => {
  const globalNodesBefore = useWorkbench.getState().nodes;
  const globalByWsBefore = useSessionStageStore.getState().byWorkspace;

  const injectedStageStore = createSessionStageStore(
    createHttpWorkspaceReportsTransport({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            workspaceId: 'ws-injected',
            stageViews: [{ id: 'v-main', title: '主视角', sharedFilters: [{ key: 'env', label: '环境', type: 'select', required: false, options: [{ value: 'prod', label: '生产' }] }], readOnly: true }],
            defaultStageViewId: 'v-main',
            sharedFilters: [{ key: 'env', label: '环境', type: 'select', required: false, options: [{ value: 'prod', label: '生产' }] }],
            analysisIndexFingerprint: 'idx-injected-v1',
            cards: [
              {
                id: 'rep-injected',
                kind: 'saved_view',
                title: '注入测试报表',
                badge: '已保存视图',
                source: 'workspace_view',
                stageViewId: 'v-main',
                status: 'ready',
                pinned: false,
                stale: false,
                provenance: { sessionId: 'sess-injected' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    }),
  );
  await injectedStageStore.getState().loadWorkspaceStage('ws-injected');
  await injectedStageStore.getState().setSharedFilters('ws-injected', { env: 'prod' }, { refresh: false });

  let fakeState = {
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    source: 'project' as const,
    projectId: 'proj-injected',
    projectName: '注入画布',
    phytoryWorkspaceId: 'ws-injected',
    sessionModeWorkspaceId: 'ws-injected',
    sessionModeSessionId: 'sess-injected',
    route: 'canvas' as const,
    nodes: [] as WorkbenchState['nodes'],
    edges: [] as WorkbenchState['edges'],
    revision: 0,
    dirty: false,
    menu: null,
    record: () => {},
    enterSessionMode: (opts?: { workspaceId?: string | null; sessionId?: string | null }) => {
      fakeState = {
        ...fakeState,
        route: 'session' as unknown as 'canvas',
        sessionModeWorkspaceId: opts?.workspaceId ?? fakeState.sessionModeWorkspaceId,
        sessionModeSessionId: opts?.sessionId ?? fakeState.sessionModeSessionId,
      };
    },
  };
  const fakeWorkbenchStore = {
    getState: () => fakeState as unknown as WorkbenchState,
    setState: (partial: Partial<WorkbenchState> | ((s: WorkbenchState) => Partial<WorkbenchState>)) => {
      const next = typeof partial === 'function' ? partial(fakeState as unknown as WorkbenchState) : partial;
      fakeState = { ...fakeState, ...(next as Partial<typeof fakeState>) };
    },
  };

  const sent = sendReportCardToCanvas(
    injectedStageStore.getState().getWorkspaceSlice('ws-injected').cards[0]!,
    {
      workspaceId: 'ws-injected',
      sessionId: 'sess-injected',
      workbenchStore: fakeWorkbenchStore,
      stageStore: injectedStageStore,
    },
  );
  assert.equal(sent.ok, true);
  assert.equal(fakeState.nodes.length, 1);

  const cont = continueNodeInSessionMode(sent.nodeId!, {
    workbenchStore: fakeWorkbenchStore,
    stageStore: injectedStageStore,
  });
  assert.equal(cont.ok, true);
  assert.equal(injectedStageStore.getState().getWorkspaceSlice('ws-injected').focusedReportId, 'rep-injected');

  const replayed = await replayNodeViewInSessionMode(sent.nodeId!, {
    refresh: false,
    workbenchStore: fakeWorkbenchStore,
    stageStore: injectedStageStore,
  });
  assert.equal(replayed.ok, true);
  assert.equal(replayed.status, 'exact');

  // Live singletons remained completely untouched
  assert.equal(useWorkbench.getState().nodes, globalNodesBefore);
  assert.equal(useSessionStageStore.getState().byWorkspace, globalByWsBefore);
});
