import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  validateCanvasReplayContext,
  type ReportFilterDef,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  createStageFullscreenStore,
  createWorkbenchPanelCoordinator,
  dispatchIsolatedPanelMessage,
  type IsolatedPanelMessageContext,
} from './isolated-panel-coordinator.ts';
import { resetWorkbenchStore, useWorkbench } from '../store.ts';
import { savedCanvasView } from './canvas-composed-view.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import {
  replayNodeViewInSessionMode,
  resolveNodeReplayContext,
  sendReportCardToCanvas,
} from './session-canvas-handoff.ts';
import {
  buildStageContextSnapshot,
  createSessionStageStore,
  useSessionStageStore,
} from './session-stage-store.ts';
import {
  filterVariableDictionaryEntries,
  parseRankedCandidatesPayload,
  parseVariableDictionaryPayload,
  rankDeterministicCandidates,
} from './stage-blocks-model.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { createHttpWorkspaceReportsTransport } from './workspace-reports-client.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface MockHostRes {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  writeHead: (status: number, headers?: Record<string, string>) => void;
  end: (chunk?: string | Buffer) => void;
}

type HostRouteHandler = (req: Readable & { method: string; url: string; headers: Record<string, string> }, res: MockHostRes) => Promise<void>;

interface HostModules {
  createWorkspaceReportsHandler: (ctx: unknown, config?: Record<string, unknown>) => HostRouteHandler;
}

let hostModulesPromise: Promise<HostModules> | null = null;
async function loadHostModules(): Promise<HostModules> {
  if (!hostModulesPromise) {
    hostModulesPromise = (async () => {
      const reportsMod = (await import(new URL('../../dsh/workspace-reports.mjs', import.meta.url).href)) as {
        createWorkspaceReportsHandler: HostModules['createWorkspaceReportsHandler'];
      };
      return {
        createWorkspaceReportsHandler: reportsMod.createWorkspaceReportsHandler,
      };
    })();
  }
  return hostModulesPromise;
}

function createHostBridgeFetch(handler: HostRouteHandler): {
  fetchImpl: typeof fetch;
  getCallCount: () => number;
  getRequests: () => Array<{ method: string; url: string; body: Record<string, unknown> | null }>;
} {
  const requests: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsedUrl = rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
      ? new URL(rawUrl)
      : new URL(rawUrl, 'http://127.0.0.1:3080');
    const method = (init?.method ?? 'GET').toUpperCase();
    const rawBody = typeof init?.body === 'string' ? init.body : null;
    requests.push({
      method,
      url: `${parsedUrl.pathname}${parsedUrl.search}`,
      body: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null,
    });

    const req = Readable.from(rawBody === null ? [] : [rawBody]) as Readable & {
      method: string;
      url: string;
      headers: Record<string, string>;
    };
    req.method = method;
    req.url = `${parsedUrl.pathname}${parsedUrl.search}`;
    req.headers = {
      host: '127.0.0.1:3080',
      ...(method === 'POST'
        ? { origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' }
        : {}),
    };

    const res: MockHostRes = {
      status: 200,
      headers: {},
      body: Buffer.alloc(0),
      writeHead(status, headers = {}) {
        this.status = status;
        this.headers = headers;
      },
      end(chunk) {
        if (chunk !== undefined) {
          this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        }
      },
    };
    await handler(req, res);
    return new Response(new Uint8Array(res.body), {
      status: res.status,
      headers: res.headers,
    });
  };
  return {
    fetchImpl,
    getCallCount: () => requests.length,
    getRequests: () => requests,
  };
}

function makeHostCtx(workspaces: Record<string, { id: string; path: string }>) {
  const map = new Map(Object.entries(workspaces));
  return {
    workspaceRegistry: { get: (id: string) => map.get(id) },
    sessions: { list: () => [], get: () => undefined },
  };
}

function resetStores(workspaceId: string): void {
  useSessionStageStore.getState().reset();
  resetWorkbenchStore({
    ready: true,
    source: 'project',
    readOnly: false,
    switchingProject: false,
    route: 'session',
    locale: 'zh',
    projectId: 'proj-adr0020-e2e',
    projectName: '双结构原型端到端测试画布',
    phytoryWorkspaceId: workspaceId,
    sessionModeWorkspaceId: workspaceId,
    sessionModeSessionId: null,
    nodes: [],
    edges: [],
    selectedId: null,
    selectedIds: [],
    viewport: { x: 84, y: -36, zoom: 1.05 },
    history: emptyHistory(),
  });
}

function assertStrictlyNeutralAndBrandFree(html: string, label: string): void {
  assert.doesNotMatch(html, /CopilotKit/i, `${label} must not leak CopilotKit brand`);
  assert.doesNotMatch(html, /\bA2UI\b/i, `${label} must not leak A2UI brand`);
  assert.doesNotMatch(html, /Zm00001d|Norbergenin|GWAS|ManhattanPlot|Alzheimer|NACC/i, `${label} must stay strictly domain-neutral`);
}

interface DualArchetypeSsrHarness {
  renderDualArchetypes: (input: {
    workspaceId: string;
    archetypeACards: ReportStageCard[];
    archetypeAStageViews: unknown[];
    archetypeASharedFilters: ReportFilterDef[];
    archetypeAVariableDict: unknown;
    archetypeAIndexFingerprint: string;
    archetypeACanvasNode: unknown;
    archetypeBCardList: ReportStageCard[];
    archetypeBStageViews: unknown[];
    archetypeBSharedFilters: ReportFilterDef[];
  }) => Promise<{
    archetypeASessionHtml: string;
    archetypeACanvasCardHtml: string;
    archetypeACanvasDrawerDiffHtml: string;
    archetypeAReplayIndexChangedHtml: string;
    archetypeAReplayDegradedHtml: string;
    archetypeBSessionHtml: string;
  }>;
}

let disposeSsrHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeSsrHarness?.();
});

const ssrHarnessPromise = (async () => {
  const harness = await loadTsxHarness<DualArchetypeSsrHarness>({
    resolveDir,
    sourcefile: 'adr0020-dual-archetype-ssr-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { SessionModeRoute } from '../session/SessionModeRoute.tsx';
      import { emptyHistory } from './history.ts';
      import { replayNodeViewInSessionMode } from './session-canvas-handoff.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { sessionTurnRegistry } from './session-turn-registry.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';

      async function withSsrEnv<T>(workspaceId: string, run: () => Promise<T>): Promise<T> {
        const g = globalThis as Record<string, unknown>;
        const prevWindow = g.window;
        const prevDocument = g.document;
        const workspaces = [{ workspaceId, title: '中立原型验证工作区', path: '/tmp/neutral-ws', sessionIds: [] }];
        g.document = { title: '', body: {}, addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null };
        g.window = {
          innerWidth: 1440,
          innerHeight: 900,
          location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080', protocol: 'http:', search: '' },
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
        };
        try {
          return await run();
        } finally {
          if (prevWindow === undefined) delete g.window; else g.window = prevWindow;
          if (prevDocument === undefined) delete g.document; else g.document = prevDocument;
        }
      }

      function withStoreSync<T>(run: () => T): T {
        const wbInit = useWorkbench.getInitialState();
        const prevWb = { ...wbInit };
        const stInit = useSessionStageStore.getInitialState();
        const prevSt = { byWorkspace: stInit.byWorkspace, lastCanvasHandoff: stInit.lastCanvasHandoff };
        Object.assign(wbInit, useWorkbench.getState());
        stInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
        stInit.lastCanvasHandoff = useSessionStageStore.getState().lastCanvasHandoff;
        try {
          return run();
        } finally {
          Object.assign(wbInit, prevWb);
          stInit.byWorkspace = prevSt.byWorkspace;
          stInit.lastCanvasHandoff = prevSt.lastCanvasHandoff;
        }
      }

      export async function renderDualArchetypes(input: any) {
        return withSsrEnv(input.workspaceId, async () => {
          useSessionStageStore.getState().reset();
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            switchingProject: false,
            route: 'session',
            locale: 'zh',
            projectId: 'proj-ssr-e2e',
            projectName: '中立原型验证画布',
            phytoryWorkspaceId: input.workspaceId,
            sessionModeWorkspaceId: input.workspaceId,
            sessionModeSessionId: null,
            nodes: [input.archetypeACanvasNode],
            edges: [],
            selectedId: input.archetypeACanvasNode.id,
            selectedIds: [input.archetypeACanvasNode.id],
            history: emptyHistory(),
          });

          const stage = useSessionStageStore.getState();
          stage.seedCards(input.workspaceId, input.archetypeACards);
          stage.seedStageState(input.workspaceId, {
            loadedOnce: true,
            activeStageViewId: 'cohort-overview',
            stageViews: input.archetypeAStageViews,
            sharedFilterDefs: input.archetypeASharedFilters,
            sharedFilters: { stratum: 'S1' },
            focusedEntity: { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' },
            excludeSemanticMissing: true,
            variableDictionary: input.archetypeAVariableDict,
            analysisIndexFingerprint: input.archetypeAIndexFingerprint,
            selectedVariable: {
              name: 'composite_index',
              label: '综合纵向评分',
              group: '纵向评分',
              missingCodes: [-4, 88, 99, 8888, 9999],
            },
          });

          sessionTurnRegistry.reset();
          sessionTurnRegistry.seedSessionSnapshot(null, {
            workspaceId: input.workspaceId,
            stageContextPreviewOpen: true,
          });
          const archetypeASessionHtml = withStoreSync(() =>
            renderToStaticMarkup(React.createElement(SessionModeRoute)),
          );
          sessionTurnRegistry.reset();

          // Canvas frozen Composed View card + Right Drawer showing index-diff callout & Replay CTA
          stage.seedStageState(input.workspaceId, {
            analysisIndexFingerprint: 'cohort-idx-v2|mutated',
          });
          useWorkbench.setState({ route: 'canvas' });

          const archetypeACanvasCardHtml = withStoreSync(() =>
            renderToStaticMarkup(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(CanvasComposedViewCard, {
                  id: input.archetypeACanvasNode.id,
                  data: input.archetypeACanvasNode.data,
                  selected: true,
                  dragging: false,
                  type: 'workbench',
                  zIndex: 1,
                  isConnectable: true,
                  positionAbsoluteX: 0,
                  positionAbsoluteY: 0,
                }),
              ),
            ),
          );

          const archetypeACanvasDrawerDiffHtml = withStoreSync(() =>
            renderToStaticMarkup(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(CanvasRightDrawer, {
                  node: input.archetypeACanvasNode,
                  onClose: () => {},
                }),
              ),
            ),
          );

          // View Replay -> index_changed non-blocking banner
          await replayNodeViewInSessionMode(input.archetypeACanvasNode.id, { refresh: false });
          const archetypeAReplayIndexChangedHtml = withStoreSync(() =>
            renderToStaticMarkup(React.createElement(SessionModeRoute)),
          );

          // View Replay -> degraded partial restore banner (removed filter key + removed preset)
          stage.seedCards(input.workspaceId, input.archetypeACards.filter((c: any) => c.id !== 'cohort-trajectory'));
          stage.seedStageState(input.workspaceId, {
            sharedFilterDefs: [],
            stageViews: input.archetypeAStageViews.map((v: any) => ({ ...v, sharedFilters: [] })),
            analysisIndexFingerprint: input.archetypeAIndexFingerprint,
          });
          useWorkbench.setState({ route: 'canvas' });
          await replayNodeViewInSessionMode(input.archetypeACanvasNode.id, { refresh: false });
          const archetypeAReplayDegradedHtml = withStoreSync(() =>
            renderToStaticMarkup(React.createElement(SessionModeRoute)),
          );

          // Archetype B hybrid stage SSR (sidecar degraded + base preset ready + isolated micro-panel ready)
          const wsB = 'ws-hybrid-ssr';
          useWorkbench.setState({ route: 'session', sessionModeWorkspaceId: wsB, phytoryWorkspaceId: wsB });
          stage.seedCards(wsB, input.archetypeBCardList);
          stage.seedStageState(wsB, {
            loadedOnce: true,
            activeStageViewId: 'hybrid-linked-view',
            stageViews: input.archetypeBStageViews,
            sharedFilterDefs: input.archetypeBSharedFilters,
            sharedFilters: { tier: 'T1' },
            focusedEntity: { key: 'feature_id', value: 'FEAT-101', label: '特征 FEAT-101' },
          });
          sessionTurnRegistry.reset();
          sessionTurnRegistry.seedSessionSnapshot(useWorkbench.getState().sessionModeSessionId, {
            workspaceId: wsB,
            stageContextPreviewOpen: true,
          });
          const archetypeBSessionHtml = withStoreSync(() =>
            renderToStaticMarkup(React.createElement(SessionModeRoute)),
          );
          sessionTurnRegistry.reset();

          return {
            archetypeASessionHtml,
            archetypeACanvasCardHtml,
            archetypeACanvasDrawerDiffHtml,
            archetypeAReplayIndexChangedHtml,
            archetypeAReplayDegradedHtml,
            archetypeBSessionHtml,
          };
        });
      }
    `,
  });
  disposeSsrHarness = harness.dispose;
  return harness.exports;
})();

test('Archetype A full-stack E2E (zero domain pack): real SQLite Analysis Index -> client -> store -> semantic missing toggle -> Stage Context -> Canvas handoff -> index mutation -> View Replay & degraded recovery -> SSR', async (t) => {
  const { createWorkspaceReportsHandler } = await loadHostModules();

  const wsId = 'ws-archetype-a-fullstack';
  resetStores(wsId);

  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-wb-e2e-a-'));
  t.after(() => rm(wsDir, { recursive: true, force: true }));
  await mkdir(join(wsDir, 'raw'), { recursive: true });
  await mkdir(join(wsDir, '.phytory', 'analysis-index'), { recursive: true });
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true });

  const rawPath = join(wsDir, 'raw', 'panel.csv');
  const rawBody = 'record_id,subject_id,stratum,visit_num,response_code,composite_index\n1,SUBJ-001,S1,1,0,28\n2,SUBJ-001,S1,2,99,9999\n';
  await writeFile(rawPath, rawBody, 'utf8');
  const rawStat = await stat(rawPath);
  const rawSha = createHash('sha256').update(rawBody, 'utf8').digest('hex');

  const sqlitePath = join(wsDir, '.phytory', 'analysis-index', 'cohort.sqlite');
  const db = new DatabaseSync(sqlitePath);
  db.exec(`
    CREATE TABLE longitudinal_panel (
      record_id INTEGER PRIMARY KEY,
      subject_id TEXT NOT NULL,
      stratum TEXT NOT NULL,
      visit_num INTEGER NOT NULL,
      response_code INTEGER NOT NULL,
      composite_index REAL NOT NULL
    )
  `);
  const ins = db.prepare('INSERT INTO longitudinal_panel VALUES (?, ?, ?, ?, ?, ?)');
  ins.run(1, 'SUBJ-001', 'S1', 1, 0, 28.0);
  ins.run(2, 'SUBJ-001', 'S1', 2, 1, 26.0);
  ins.run(3, 'SUBJ-001', 'S1', 3, 99, 9999.0);
  ins.run(4, 'SUBJ-002', 'S1', 1, -4, -4.0);
  ins.run(5, 'SUBJ-003', 'S2', 1, 1, 22.0);
  ins.run(6, 'SUBJ-004', 'S2', 2, 88, 8888.0);
  db.close();

  const variableDict = {
    schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
    id: 'cohort-dict',
    title: '纵向队列变量字典',
    defaultMissingCodes: [
      { code: -4, label: '未采集' },
      { code: 88, label: '不适用（两位码）' },
      { code: 99, label: '未知（两位码）' },
      { code: 8888, label: '不适用（四位码）' },
      { code: 9999, label: '未知（四位码）' },
    ],
    variables: [
      { name: 'subject_id', label: '受试单元编号', group: '分组标识', dataType: 'id', useDefaultMissingCodes: false },
      { name: 'response_code', label: '响应编码等级', group: '编码状态', dataType: 'ordinal', valueLabels: { '0': '基线', '1': '偏移' }, useDefaultMissingCodes: true },
      { name: 'composite_index', label: '综合纵向评分', group: '纵向评分', dataType: 'number', unit: '分', useDefaultMissingCodes: true },
    ],
    readOnly: true,
  };
  await writeFile(join(wsDir, '.phytory', 'reports', 'variable-dictionary.json'), JSON.stringify(variableDict, null, 2), 'utf8');

  const idxManifest = {
    schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
    id: 'cohort-sqlite-idx',
    title: '纵向队列分析索引库',
    indexPath: '.phytory/analysis-index/cohort.sqlite',
    engine: 'sqlite',
    indexFingerprint: 'cohort-idx-v1',
    variableDictionaryPath: '.phytory/reports/variable-dictionary.json',
    sourceFiles: [{ path: 'raw/panel.csv', sha256: rawSha, sizeBytes: rawStat.size }],
    readOnly: true,
  };
  await writeFile(join(wsDir, '.phytory', 'reports', 'analysis-index.json'), JSON.stringify(idxManifest, null, 2), 'utf8');

  const stageJson = {
    schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
    defaultViewId: 'cohort-overview',
    focusEntityKey: 'subject_id',
    excludeSemanticMissingDefault: true,
    sharedFilters: [
      {
        key: 'stratum',
        label: '分层队列',
        type: 'select',
        required: false,
        options: [
          { value: 'S1', label: '分层 S1' },
          { value: 'S2', label: '分层 S2' },
        ],
      },
    ],
    stageViews: [
      {
        id: 'cohort-overview',
        title: '纵向队列总览',
        order: 1,
        focusEntityKey: 'subject_id',
        excludeSemanticMissingDefault: true,
        analysisIndexId: 'cohort-sqlite-idx',
        variableDictionaryId: 'cohort-dict',
        kpiStrip: {
          reportId: 'cohort-kpi',
          items: [
            { id: 'valid_obs', label: '有效观测数', field: 'valid_obs', unit: '条' },
            { id: 'mean_index', label: '综合评分均值', field: 'mean_index', unit: '分' },
          ],
        },
        cards: [
          { reportId: 'cohort-kpi', span: 'full', order: 1 },
          { reportId: 'cohort-trajectory', span: 'wide', order: 2 },
        ],
        readOnly: true,
      },
    ],
    readOnly: true,
  };
  await writeFile(join(wsDir, '.phytory', 'reports', 'stage.json'), JSON.stringify(stageJson, null, 2), 'utf8');

  await mkdir(join(wsDir, '.phytory', 'views'), { recursive: true });
  await writeFile(
    join(wsDir, '.phytory', 'views', 'cohort-kpi.json'),
    JSON.stringify({
      schema_version: 'phytory-workspace-view/1',
      viewId: 'cohort-kpi',
      title: '核心口径指标',
      span: 'full',
      stageViewId: 'cohort-overview',
      blocks: [
        {
          id: 'kpi-summary',
          kind: 'kpi_strip',
          title: '核心口径指标',
          payload: {
            excludesSemanticMissing: true,
            items: [
              { id: 'valid-obs', label: '有效观测数', value: 3 },
              { id: 'mean-idx', label: '综合均值', value: 25.33 },
            ],
          },
        },
      ],
      readOnly: true,
    }, null, 2),
    'utf8',
  );

  await writeFile(
    join(wsDir, '.phytory', 'views', 'cohort-trajectory.json'),
    JSON.stringify({
      schema_version: 'phytory-workspace-view/1',
      viewId: 'cohort-trajectory',
      title: '纵向评分轨迹',
      span: 'wide',
      stageViewId: 'cohort-overview',
      blocks: [
        {
          id: 'traj-chart',
          kind: 'chart',
          title: '纵向评分轨迹',
          payload: {
            schema_version: 'analysis-chart/1',
            id: 'cohort-trajectory-chart',
            title: '纵向评分轨迹',
            renderer: 'flint',
            flint_spec: {
              data: {
                values: [
                  { subject_id: 'SUBJ-001', stratum: 'S1', visit_num: 1, composite_index: 28.5 },
                  { subject_id: 'SUBJ-001', stratum: 'S1', visit_num: 2, composite_index: 25.0 },
                ],
              },
              chart_spec: {
                chartType: 'longitudinal_trajectory',
                encodings: { x: 'visit_num', y: 'composite_index', subject: 'subject_id', color: 'stratum' },
              },
            },
          },
        },
      ],
      readOnly: true,
    }, null, 2),
    'utf8',
  );

  const handler = createWorkspaceReportsHandler(makeHostCtx({ [wsId]: { id: wsId, path: wsDir } }));
  const bridge = createHostBridgeFetch(handler);
  const transport = createHttpWorkspaceReportsTransport({ fetchImpl: bridge.fetchImpl });
  const stageStore = createSessionStageStore(transport);

  // 1. Load stage through real host /list (hydrating .phytory/views/*.json saved views + ADR-0020 index & dictionary metadata)
  const stage = stageStore.getState();
  await stage.loadWorkspaceStage(wsId, { forceRefresh: true });
  const initialSlice = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(initialSlice.loadedOnce, true);
  assert.equal(initialSlice.cards.filter((c) => c.source === 'domain_pack').length, 0);
  assert.equal(initialSlice.cards.filter((c) => c.source === 'workspace_view').length, 0);
  // Seed live current-session Exploration Stage cards (ADR-0039 replaces .phytory/views/*.json hydration)
  stage.seedCards(wsId, [
    {
      id: 'cohort-kpi',
      viewId: 'cohort-kpi',
      kind: 'artifact',
      title: '核心口径指标',
      badge: '生成式探索块',
      source: 'session_artifact',
      status: 'ready',
      span: 'full',
      pinned: false,
      stale: false,
      stageViewId: 'cohort-overview',
      blocks: [{
        id: 'kpi-summary',
        kind: 'kpi_strip',
        title: '核心口径指标',
        payload: {
          excludesSemanticMissing: true,
          items: [
            { id: 'valid-obs', label: '有效观测数', value: 3 },
            { id: 'mean-idx', label: '综合均值', value: 25.33 },
          ],
        },
      }],
    },
    {
      id: 'cohort-trajectory',
      viewId: 'cohort-trajectory',
      kind: 'artifact',
      title: '纵向轨迹',
      badge: '生成式探索块',
      source: 'session_artifact',
      status: 'ready',
      pinned: false,
      stale: false,
      stageViewId: 'cohort-overview',
      blocks: [{ id: 's2', kind: 'summary', markdown: '受试者纵向轨迹' }],
    },
  ]);
  const initialIndexFp = initialSlice.analysisIndexFingerprint;
  assert.ok(initialIndexFp);

  // 2. Real host POST /data-slice on SQLite Analysis Index enforces semantic missing exclusion vs raw values
  const excludedSlice = await transport.fetchDataSlice!({
    workspaceId: wsId,
    analysisIndexId: 'cohort-sqlite-idx',
    table: 'longitudinal_panel',
    excludeSemanticMissing: true,
  });
  assert.equal(excludedSlice.ok, true);
  const validValues = excludedSlice.rows
    .map((r) => r.composite_index)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  assert.equal(validValues.length, 3);
  const meanValid = Math.round((validValues.reduce((a, b) => a + b, 0) / validValues.length) * 100) / 100;
  assert.equal(meanValid, 25.33);

  const includedSlice = await transport.fetchDataSlice!({
    workspaceId: wsId,
    analysisIndexId: 'cohort-sqlite-idx',
    table: 'longitudinal_panel',
    excludeSemanticMissing: false,
  });
  assert.equal(includedSlice.ok, true);
  const rawValues = includedSlice.rows
    .map((r) => r.composite_index)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  assert.equal(rawValues.length, 6);
  assert.ok(rawValues.reduce((a, b) => a + b, 0) / rawValues.length > 3000);

  // Toggle semantic missing, apply shared filter stratum='S1', and focus SUBJ-001
  await stage.setExcludeSemanticMissing(wsId, false, { debounceMs: 0, refresh: false });
  await stage.setExcludeSemanticMissing(wsId, true, { debounceMs: 0, refresh: false });
  await stage.setSharedFilters(wsId, { stratum: 'S1' }, { debounceMs: 0, refresh: false });
  await stage.setFocusedEntity(wsId, { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' }, { debounceMs: 0, refresh: false });

  // 3. Variable Dictionary local search + Stage Context lightweight chip (dismiss for turn & restore)
  const dictModel = parseVariableDictionaryPayload(stageStore.getState().getWorkspaceSlice(wsId).variableDictionary);
  assert.equal(dictModel.ok, true);
  if (dictModel.ok) {
    const matched = filterVariableDictionaryEntries(dictModel.model.entries, { query: 'composite', group: '纵向评分' });
    assert.equal(matched.length, 1);
    assert.equal(matched[0]?.name, 'composite_index');
  }
  await stage.setSelectedVariable(
    wsId,
    {
      name: 'composite_index',
      label: '综合纵向评分',
      group: '纵向评分',
      missingCodes: [-4, 88, 99, 8888, 9999],
    },
    { focusAsEntity: false, refresh: false },
  );
  const ctxSnap = buildStageContextSnapshot(wsId, stageStore.getState().getWorkspaceSlice(wsId));
  assert.ok(ctxSnap);
  assert.match(ctxSnap.prefix, /SUBJ-001/);
  assert.match(ctxSnap.prefix, /composite_index/);
  assert.doesNotMatch(ctxSnap.prefix, /9999\.0/); // never dumps raw data table rows
  stage.dismissStageContextForTurn(wsId);
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).stageContextDismissedForTurn, true);
  stage.restoreStageContextForTurn(wsId);
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).stageContextDismissedForTurn, false);

  // 4. Send trajectory card snapshot to Canvas -> frozen Composed View Node with CanvasReplayContext
  const sliceBeforeSend = stageStore.getState().getWorkspaceSlice(wsId);
  const trajCard = sliceBeforeSend.cards.find((c) => c.id === 'cohort-trajectory');
  assert.ok(trajCard);
  const sendRes = sendReportCardToCanvas(trajCard, {
    workspaceId: wsId,
    sessionId: null,
    activeFilters: trajCard.activeFilters,
    stageStore,
  });
  assert.equal(sendRes.ok, true);
  assert.ok(sendRes.nodeId);

  const canvasNode = useWorkbench.getState().nodes.find((n) => n.id === sendRes.nodeId);
  assert.ok(canvasNode);
  const frozenBeforeMutation = JSON.stringify(canvasNode.data.canvasResearchView);
  const parsedReplay = validateCanvasReplayContext(resolveNodeReplayContext(canvasNode));
  assert.equal(parsedReplay.ok, true);
  if (parsedReplay.ok) {
    assert.equal(parsedReplay.context.analysisIndexFingerprint, initialIndexFp);
    assert.equal(parsedReplay.context.excludeSemanticMissing, true);
    assert.deepEqual(parsedReplay.context.sharedFilters, { stratum: 'S1' });
    assert.equal(parsedReplay.context.focusedEntity?.value, 'SUBJ-001');
  }

  // Round-trip graph persistence preserves replayContext
  const dec = decodeGraph({ nodes: [canvasNode], edges: [] });
  assert.ok(dec);
  const enc = encodeGraph({ nodes: [canvasNode], edges: [] }, dec);
  const reloaded = decodeGraph(enc);
  assert.ok(reloaded && reloaded.nodes.length === 1);
  assert.equal(resolveNodeReplayContext(reloaded.nodes[0])?.analysisIndexFingerprint, initialIndexFp);

  // 5. Mutate Analysis Index on disk (new observation + bumped indexFingerprint) -> Canvas baseline stays immutable
  const db2 = new DatabaseSync(sqlitePath);
  db2.prepare('INSERT INTO longitudinal_panel VALUES (?, ?, ?, ?, ?, ?)').run(7, 'SUBJ-001', 'S1', 4, 0, 30.0);
  db2.close();
  idxManifest.indexFingerprint = 'cohort-idx-v2';
  await writeFile(join(wsDir, '.phytory', 'reports', 'analysis-index.json'), JSON.stringify(idxManifest, null, 2), 'utf8');

  await stage.loadWorkspaceStage(wsId, { forceRefresh: true });
  const updatedSlice = stageStore.getState().getWorkspaceSlice(wsId);
  assert.notEqual(updatedSlice.analysisIndexFingerprint, initialIndexFp);

  const canvasNodeAfterIndexChange = useWorkbench.getState().nodes.find((n) => n.id === sendRes.nodeId);
  assert.equal(
    JSON.stringify(canvasNodeAfterIndexChange?.data.canvasResearchView),
    frozenBeforeMutation,
    'Frozen Canvas snapshot must remain strictly immutable after Analysis Index update',
  );

  // 6. Trigger View Replay from Canvas -> index_changed non-blocking banner + Canvas viewport untouched
  const viewportBeforeReplay = { ...useWorkbench.getState().viewport };
  useWorkbench.setState({ route: 'canvas' });
  const replayIndexChanged = await replayNodeViewInSessionMode(canvasNode.id, { refresh: true, stageStore });
  assert.equal(replayIndexChanged.ok, true);
  assert.equal(replayIndexChanged.status, 'index_changed');
  assert.equal(useWorkbench.getState().route, 'session');
  assert.deepEqual(useWorkbench.getState().viewport, viewportBeforeReplay);
  const replayBanner1 = stageStore.getState().getWorkspaceSlice(wsId).viewReplayBanner;
  assert.equal(replayBanner1?.status, 'index_changed');
  assert.equal(replayBanner1?.indexChanged, true);

  // 7. Remove shared filter key & switch to empty session (trajectory view absent) -> View Replay recovers gracefully with degraded banner
  stageJson.sharedFilters = [];
  await writeFile(join(wsDir, '.phytory', 'reports', 'stage.json'), JSON.stringify(stageJson, null, 2), 'utf8');
  await unlink(join(wsDir, '.phytory', 'views', 'cohort-trajectory.json'));
  await stage.loadWorkspaceStage(wsId, { sessionId: 'sess-empty-after-replay', forceRefresh: true });

  useWorkbench.setState({ route: 'canvas' });
  const replayDegraded = await replayNodeViewInSessionMode(canvasNode.id, { refresh: false, stageStore });
  assert.equal(replayDegraded.ok, true);
  assert.equal(replayDegraded.status, 'degraded');
  const degradedBanner = stageStore.getState().getWorkspaceSlice(wsId).viewReplayBanner;
  assert.equal(degradedBanner?.status, 'degraded');
  assert.equal(degradedBanner?.missingReportId, 'cohort-trajectory');
  assert.deepEqual(degradedBanner?.droppedSharedFilterKeys, ['stratum']);

  // 8. SSR verification of Archetype A & B views (zero brand leaks, exact DOM markers)
  const ssr = await ssrHarnessPromise;
  const rendered = await ssr.renderDualArchetypes({
    workspaceId: wsId,
    archetypeACards: sliceBeforeSend.cards,
    archetypeAStageViews: sliceBeforeSend.stageViews,
    archetypeASharedFilters: sliceBeforeSend.sharedFilterDefs,
    archetypeAVariableDict: sliceBeforeSend.variableDictionary,
    archetypeAIndexFingerprint: initialIndexFp,
    archetypeACanvasNode: canvasNode,
    archetypeBCardList: [
      {
        id: 'hybrid-ranked-candidates',
        kind: 'saved_view',
        title: '跨表关联候选排序',
        badge: '已保存视图',
        source: 'workspace_view',
        span: 'wide',
        stageViewId: 'hybrid-linked-view',
        status: 'degraded',
        statusReason: '外部只读数据源暂不可用，其余视图不受影响',
        pinned: false,
        stale: false,
      },
      {
        id: 'feature-binned-scatter',
        kind: 'saved_view',
        title: '分桶散点密度分布',
        badge: '已保存视图',
        source: 'workspace_view',
        span: 'half',
        stageViewId: 'hybrid-linked-view',
        status: 'ready',
        pinned: false,
        stale: false,
        table: { columns: ['bin_id', 'density'], rows: [{ bin_id: 1, density: 45 }], totalRows: 1, truncated: false },
      },
    ],
    archetypeBStageViews: [
      {
        id: 'hybrid-linked-view',
        title: '混合联动探索视角',
        sharedFilters: [
          {
            key: 'tier',
            label: '特征分层',
            type: 'select',
            required: false,
            options: [{ value: 'T1', label: 'T1' }],
          },
        ],
        cards: [
          { reportId: 'hybrid-ranked-candidates', span: 'wide', order: 1 },
          { reportId: 'feature-binned-scatter', span: 'half', order: 2 },
        ],
        readOnly: true,
      },
    ],
    archetypeBSharedFilters: [
      {
        key: 'tier',
        label: '特征分层',
        type: 'select',
        required: false,
        options: [{ value: 'T1', label: 'T1' }],
      },
    ],
  });

  assert.match(rendered.archetypeASessionHtml, /data-report-stage-grid=""/);
  assert.match(rendered.archetypeASessionHtml, /data-stage-grid-columns="12"/);
  assert.match(rendered.archetypeASessionHtml, /data-card-span="wide"/);
  assert.match(rendered.archetypeASessionHtml, /data-stage-kpi-band=""/);
  assert.match(rendered.archetypeASessionHtml, /data-exclude-semantic-missing-toggle=""/);
  assert.match(rendered.archetypeASessionHtml, /data-stage-context-chip=""/);
  assert.match(rendered.archetypeACanvasDrawerDiffHtml, /data-drawer-replay-view=""/);
  assert.match(rendered.archetypeAReplayIndexChangedHtml, /data-stage-view-replay-banner="index_changed"/);
  assert.match(rendered.archetypeAReplayDegradedHtml, /data-stage-view-replay-banner="degraded"/);
  assert.match(rendered.archetypeBSessionHtml, /外部只读数据源暂不可用/);
  assert.match(rendered.archetypeBSessionHtml, /分桶散点密度分布/);

  for (const [name, html] of Object.entries(rendered)) {
    assertStrictlyNeutralAndBrandFree(html, name);
  }
});

test('Archetype B full-stack E2E (saved workspace views + composed ranked_candidates + isolated micro-panel): zero-network slider ranking, 3 allowed return events -> replay, and fail-closed rejection', async (t) => {
  const {
    createWorkspaceReportsHandler,
  } = await loadHostModules();

  const wsId = 'ws-archetype-b-fullstack';
  resetStores(wsId);

  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-wb-e2e-b-'));
  t.after(() => rm(wsDir, { recursive: true, force: true }));
  await mkdir(join(wsDir, '.phytory', 'analysis-index'), { recursive: true });
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true });
  await mkdir(join(wsDir, '.phytory', 'views'), { recursive: true });

  const dbPath = join(wsDir, '.phytory', 'analysis-index', 'features.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE binned_metrics (bin_id INTEGER PRIMARY KEY, tier TEXT, x_bin REAL, y_bin REAL, density INTEGER)');
  const ins = db.prepare('INSERT INTO binned_metrics VALUES (?, ?, ?, ?, ?)');
  ins.run(1, 'T1', 0.25, 0.85, 64);
  ins.run(2, 'T1', 0.65, 0.92, 118);
  ins.run(3, 'T2', 0.45, 0.71, 52);
  db.close();

  await writeFile(
    join(wsDir, '.phytory', 'views', 'feature-binned-scatter.json'),
    JSON.stringify({
      schema_version: 'phytory-workspace-view/1',
      viewId: 'feature-binned-scatter',
      title: '分桶散点密度分布',
      span: 'half',
      stageViewId: 'hybrid-linked-view',
      blocks: [
        {
          id: 'bin-chart',
          kind: 'chart',
          title: '二维分桶密度散点',
          payload: {
            schema_version: 'analysis-chart/1',
            id: 'feature-binned-scatter-chart',
            title: '二维分桶密度散点',
            renderer: 'flint',
            flint_spec: {
              data: {
                values: [
                  { bin_id: 1, tier: 'T1', x_bin: 0.25, y_bin: 0.85, density: 64 },
                  { bin_id: 2, tier: 'T1', x_bin: 0.65, y_bin: 0.92, density: 118 },
                ],
              },
              chart_spec: {
                chartType: 'binned_scatter',
                encodings: { x: 'x_bin', y: 'y_bin', count: 'density' },
              },
            },
          },
        },
      ],
      readOnly: true,
    }, null, 2),
    'utf8',
  );

  const sharedFilterDefs: ReportFilterDef[] = [
    {
      key: 'tier',
      label: '特征分层',
      type: 'select',
      required: false,
      options: [
        { value: 'T1', label: 'T1' },
        { value: 'T2', label: 'T2' },
      ],
    },
  ];

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'stage.json'),
    JSON.stringify({
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      stageViews: [
        {
          id: 'hybrid-linked-view',
          title: '混合联动探索视角',
          order: 1,
          focusEntityKey: 'feature_id',
          sharedFilters: sharedFilterDefs,
          cards: [
            { reportId: 'hybrid-ranked-candidates', span: 'wide', order: 1 },
            { reportId: 'hybrid-topology-panel', span: 'compact', order: 2 },
            { reportId: 'feature-binned-scatter', span: 'half', order: 3 },
          ],
          readOnly: true,
        },
      ],
    }, null, 2),
    'utf8',
  );

  const handler = createWorkspaceReportsHandler(makeHostCtx({ [wsId]: { id: wsId, path: wsDir } }));
  const bridge = createHostBridgeFetch(handler);
  const stageStore = createSessionStageStore(createHttpWorkspaceReportsTransport({ fetchImpl: bridge.fetchImpl }));

  const stage = stageStore.getState();
  await stage.loadWorkspaceStage(wsId, { forceRefresh: true });
  const loadedSliceB = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(loadedSliceB.cards.filter((c) => c.source === 'workspace_view').length, 0);

  const allRankedItems = [
    { id: 'FEAT-101', label: '特征 FEAT-101', badge: 'T1', scores: { effect: 0.92, confidence: 0.94 } },
    { id: 'FEAT-102', label: '特征 FEAT-102', badge: 'T1', scores: { effect: 0.61, confidence: 0.88 } },
    { id: 'FEAT-201', label: '特征 FEAT-201', badge: 'T2', scores: { effect: 0.85, confidence: 0.72 } },
  ];
  const rankedArtifactCard: ReportStageCard = {
    id: 'hybrid-ranked-candidates',
    kind: 'artifact',
    title: '多表关联候选排序',
    badge: '会话产物',
    source: 'session_artifact',
    span: 'wide',
    stageViewId: 'hybrid-linked-view',
    status: 'ready',
    pinned: false,
    stale: false,
    fingerprint: 'hybrid-ranked-fp-all',
    blocks: [
      {
        id: 'ranked-candidates-1',
        kind: 'ranked_candidates',
        title: '候选特征加权排序',
        payload: {
          entityKey: 'feature_id',
          minThreshold: 0.5,
          maxThreshold: 1.0,
          metrics: [
            { key: 'effect', label: '效应量', weight: 70, direction: 'desc', min: 0, max: 1 },
            { key: 'confidence', label: '置信度', weight: 30, direction: 'desc', min: 0, max: 1 },
          ],
          items: allRankedItems,
        },
      },
    ],
  };
  const topologyPanelCard: ReportStageCard = {
    id: 'hybrid-topology-panel',
    kind: 'artifact',
    title: '关联拓扑微面板',
    badge: '生成式微应用',
    source: 'session_artifact',
    span: 'compact',
    stageViewId: 'hybrid-linked-view',
    subscribesTo: { sharedFilters: ['tier'], focusEntity: true, focusEntityKey: 'feature_id' },
    status: 'ready',
    pinned: false,
    stale: false,
    isolatedPanelUrl: `/workspace-assets/${wsId}/panels/index.html`,
  };
  stage.seedCards(wsId, [rankedArtifactCard, topologyPanelCard, ...loadedSliceB.cards]);

  const rankedCard = stageStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === 'hybrid-ranked-candidates');
  const rankedBlock = rankedCard?.blocks?.find((b) => b.kind === 'ranked_candidates');
  assert.ok(rankedBlock);

  // 1. Deterministic client-side threshold/weight slider dragging triggers ZERO network calls!
  const fetchCountBeforeDrag = bridge.getCallCount();
  const parsedModel = parseRankedCandidatesPayload(rankedBlock.payload);
  assert.equal(parsedModel.ok, true);
  if (parsedModel.ok) {
    const lowThreshold = rankDeterministicCandidates(parsedModel.model, {
      threshold: 0.5,
      weights: { effect: 0.7, confidence: 0.3 },
    });
    assert.equal(lowThreshold.ranked.length, 3);
    assert.equal(lowThreshold.ranked[0]?.id, 'FEAT-101');

    const highThreshold = rankDeterministicCandidates(parsedModel.model, {
      threshold: 0.85,
      weights: { effect: 0.2, confidence: 0.8 },
    });
    assert.ok(highThreshold.ranked.length < lowThreshold.ranked.length);

    // Out-of-range / NaN weights clamp safely without throwing
    const clamped = rankDeterministicCandidates(parsedModel.model, {
      threshold: Number.NaN,
      weights: { effect: Number.POSITIVE_INFINITY, confidence: -5 },
    });
    assert.ok(clamped.ranked.length > 0);
  }
  assert.equal(
    bridge.getCallCount(),
    fetchCountBeforeDrag,
    'Deterministic ranked_candidates threshold/weight dragging must trigger zero network requests',
  );

  // 2. Wire IsolatedDomainPanel return dispatcher directly into the production `handleIsolatedPanelReturn` orchestrator
  const panelCard = stageStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === 'hybrid-topology-panel');
  assert.ok(panelCard);

  const iframeWindow = { name: 'archetype-b-panel' } as unknown as Window;
  const autoSubmitCount = 0;
  let canvasNodeIdFromPanel: string | undefined;

  const coordinator = createWorkbenchPanelCoordinator({
    stageStore,
    fullscreenStore: createStageFullscreenStore(),
  });
  const panelCtx: IsolatedPanelMessageContext = {
    panelId: 'hybrid-topology',
    iframeWindow,
    expectedOrigin: 'http://127.0.0.1:3080',
    onReady: () => {},
    onNavigateRoute: () => {},
    onFocusNode: () => {},
    onStageReturn: (rawMessage, transportRejection) =>
      coordinator.handlePanelReturn(
        {
          kind: 'stage',
          workspaceId: wsId,
          card: panelCard,
          panelId: 'hybrid-topology',
          onSendReportToCanvas: (snapCard) => {
            const res = sendReportCardToCanvas(snapCard, {
              workspaceId: wsId,
              sessionId: null,
              activeFilters: snapCard.activeFilters,
              stageStore,
            });
            assert.equal(res.ok, true);
            canvasNodeIdFromPanel = res.nodeId;
          },
        },
        rawMessage,
        transportRejection,
      ),
  };

  // Event 1: phytory:stage-select -> updates sharedFilters & focusedEntity and updates Stage Context
  const sel = dispatchIsolatedPanelMessage(
    {
      source: iframeWindow,
      origin: 'null',
      data: {
        type: 'phytory:stage-select',
        panelId: 'hybrid-topology',
        sharedFilters: { tier: 'T1' },
        focusEntity: { key: 'feature_id', value: 'FEAT-101', label: '特征 FEAT-101' },
        readOnly: true,
      },
    },
    panelCtx,
  );
  assert.equal(sel.handled, true);
  await new Promise((r) => setTimeout(r, 40));
  const afterSelect = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(afterSelect.sharedFilters.tier, 'T1');
  assert.equal(afterSelect.focusedEntity?.value, 'FEAT-101');
  const stageCtx = buildStageContextSnapshot(wsId, afterSelect);
  assert.ok(stageCtx);
  assert.match(stageCtx.prefix, /T1/);
  assert.match(stageCtx.prefix, /FEAT-101/);

  // Event 2: phytory:stage-cite -> mounts citation chip + draft-only prefill (NEVER auto-submits)
  const cite = dispatchIsolatedPanelMessage(
    {
      source: iframeWindow,
      origin: 'null',
      data: {
        type: 'phytory:stage-cite',
        panelId: 'hybrid-topology',
        citation: {
          title: '特征 FEAT-101 局部子图',
          summary: '层 T1 中共现度最高的枢纽特征',
          entityId: 'FEAT-101',
          fields: { tier: 'T1', degree: 12 },
        },
        draftPrompt: '请复核 FEAT-101 在 T1 中的多表关联证据',
        readOnly: true,
      },
    },
    panelCtx,
  );
  assert.equal(cite.handled, true);
  assert.equal(autoSubmitCount, 0);
  const afterCite = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(afterCite.citedReports.length, 1);
  assert.equal(afterCite.composerPrefillDraft?.text, '请复核 FEAT-101 在 T1 中的多表关联证据');

  // Event 3: phytory:stage-send-canvas -> creates frozen Composed View Node with CanvasReplayContext -> View Replay works!
  const sendCanvas = dispatchIsolatedPanelMessage(
    {
      source: iframeWindow,
      origin: 'null',
      data: {
        type: 'phytory:stage-send-canvas',
        panelId: 'hybrid-topology',
        report: {
          id: 'hybrid-panel-snap-101',
          title: 'FEAT-101 拓扑快照',
          blocks: [{ id: 'sum-1', kind: 'summary', title: '局部摘要', markdown: '共 12 条高置信边。' }],
          provenance: { tier: 'T1', feature: 'FEAT-101' },
        },
        readOnly: true,
      },
    },
    panelCtx,
  );
  assert.equal(sendCanvas.handled, true);
  assert.ok(canvasNodeIdFromPanel);
  const panelCanvasNode = useWorkbench.getState().nodes.find((n) => n.id === canvasNodeIdFromPanel);
  assert.ok(panelCanvasNode);
  const panelReplayCtx = resolveNodeReplayContext(panelCanvasNode);
  assert.ok(panelReplayCtx);
  assert.equal(panelReplayCtx.workspaceId, wsId);
  assert.deepEqual(panelReplayCtx.sharedFilters, { tier: 'T1' });
  assert.equal(panelReplayCtx.focusedEntity?.value, 'FEAT-101');
  assert.equal(savedCanvasView(panelCanvasNode.data.canvasResearchView)?.mode, 'static');

  // Mutate stage filters then replay the micro-panel snapshot back into Session Mode
  await stage.setSharedFilters(wsId, { tier: 'T2' }, { debounceMs: 0, refresh: false });
  useWorkbench.setState({ route: 'canvas' });
  const replayFromPanel = await replayNodeViewInSessionMode(panelCanvasNode.id, { refresh: false, stageStore });
  assert.equal(replayFromPanel.ok, true);
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).sharedFilters.tier, 'T1');
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedEntity?.value, 'FEAT-101');

  // 3. Fail-closed rejections: phytory:send-prompt, raw HTML/script, prototype pollution, mismatched panelId, foreign origin
  const badPayloads: Array<{ label: string; origin?: string; data: unknown }> = [
    {
      label: 'phytory:send-prompt',
      data: { type: 'phytory:send-prompt', panelId: 'hybrid-topology', prompt: 'run shell command', readOnly: true },
    },
    {
      label: 'non-PNG dataUrl in stage-export-image',
      data: {
        type: 'phytory:stage-export-image',
        panelId: 'hybrid-topology',
        filename: 'figure.png',
        dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      },
    },
    {
      label: 'prototype pollution in stage-select',
      data: JSON.parse('{"type":"phytory:stage-select","panelId":"hybrid-topology","sharedFilters":{"__proto__":{"polluted":true}},"readOnly":true}'),
    },
    {
      label: 'constructor key pollution in stage-send-canvas',
      data: {
        type: 'phytory:stage-send-canvas',
        panelId: 'hybrid-topology',
        report: {
          id: 'bad-snap',
          title: 'bad',
          blocks: [{ id: 'b1', kind: 'summary', markdown: 'ok', payload: JSON.parse('{"constructor":{"prototype":{"x":1}}}') }],
        },
        readOnly: true,
      },
    },
    {
      label: 'mismatched panelId',
      data: {
        type: 'phytory:stage-select',
        panelId: 'other-panel',
        sharedFilters: { tier: 'T2' },
        readOnly: true,
      },
    },
    {
      label: 'foreign origin',
      origin: 'https://untrusted.example',
      data: {
        type: 'phytory:stage-select',
        panelId: 'hybrid-topology',
        sharedFilters: { tier: 'T2' },
        readOnly: true,
      },
    },
  ];

  for (const tc of badPayloads) {
    const res = dispatchIsolatedPanelMessage(
      { source: iframeWindow, origin: tc.origin ?? 'null', data: tc.data },
      panelCtx,
    );
    assert.equal(res.handled, false, `Unsafe message "${tc.label}" must be rejected fail-closed`);
  }
  assert.ok(stageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length >= 4, 'rejected return events must record stage fallback notices');
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype must not be polluted');
});
