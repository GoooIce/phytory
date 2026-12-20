import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface SessionModeUiHarness {
  renderScenarios: () => {
    boundWithPackGridHtml: string;
    boundNeutralGridHtml: string;
    unboundWorkspaceHtml: string;
    emptyStageHtml: string;
    focusedViewHtml: string;
    chatWithReceiptsAndApprovalHtml: string;
    isolatedPanelUnsafeUrlHtml: string;
    linkedNeutral12ColHtml: string;
    linkedStaleIndexHtml: string;
    composedViewStructuredBlocksHtml: string;
    stageContextPreviewHtml: string;
    stageContextDisabledHtml: string;
    stageContextPreviewEnHtml: string;
    stageContextDisabledEnHtml: string;
    stageContextRawViewIdPreviewHtml: string;
    extendedStageActionsHtml: string;
    focusedIsolatedPanelHtml: string;
    nonOverwritingPrefillHtml: string;
    fullscreenModeHtml: string;
    fullscreenAppShellHtml: string;
  };
  testFullscreenEscape: () => {
    plainEscapeExited: boolean;
    plainEscapePrevented: boolean;
    composingExited: boolean;
    modifiedExited: boolean;
    otherKeyExited: boolean;
    openDetailsClosedOnly: boolean;
    openDetailsExited: boolean;
    openDialogTargetExited: boolean;
    openDialogTargetPrevented: boolean;
    openDialogPathExited: boolean;
    openDialogShadowRootExited: boolean;
    openDialogDocumentExited: boolean;
  };
  testSplitUserPrompt: () => {
    stageContext: { view?: string; missingMode?: string; focusedEntity?: string; summaryLine: string } | null;
    citedCount: number;
    citedTitles: string[];
    body: string;
  };
  testFetchSessionSkills: () => Promise<{ skills: Array<{ name: string }>; workspaceSignals: string[] }>;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<SessionModeUiHarness>({
    resolveDir,
    sourcefile: 'session-mode-ui-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { SessionModeRoute } from '../session/SessionModeRoute.tsx';
      import {
        handleStageFullscreenKeyDown,
        workbenchPanelCoordinator,
      } from './isolated-panel-coordinator.ts';
      import { WorkbenchApp } from '../App.tsx';
      import { SessionHeaderIdentity } from '../session/SessionHeaderIdentity.tsx';
      import { ReportStageBlocksSurface } from '../session/ReportStageCard.tsx';
      import { getDefaultHostEnvironmentPort } from './host-environment-port.ts';
      import { GenerativeArtifactSurface } from '../components/generative/GenerativeArtifactSurface.tsx';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { buildComposedViewFromReportCard } from './session-canvas-handoff.ts';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
      import {
        resetSessionComposerDrafts,
        setSessionComposerDraft,
      } from './session-draft-store.ts';
      import { splitUserCitedPrefix, useSessionStageStore } from './session-stage-store.ts';
      import { sessionTurnRegistry } from './session-turn-registry.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';

      function withSsrEnv(fn) {
        const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        const workspaces = [
          { workspaceId: 'ws-pack', title: '实验监控工作区', path: '/tmp/ws-pack', sessionIds: ['sess-1'] },
          { workspaceId: 'ws-neutral', title: '通用分析工作区', path: '/tmp/ws-neutral', sessionIds: ['sess-2'] },
        ];
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { title: '', body: {} } });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            location: { href: 'http://localhost:3080/', origin: 'http://localhost:3080', search: '' },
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

      function renderRoute(props, wbPatch) {
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'session',
          locale: 'zh',
          projectId: 'proj-1',
          projectName: '测试画布',
          history: emptyHistory(),
          ...wbPatch,
        });
        const init = useWorkbench.getInitialState();
        const prev = {};
        const current = useWorkbench.getState();
        for (const k of Object.keys(wbPatch)) {
          prev[k] = init[k];
          init[k] = current[k];
        }
        const stageInit = useSessionStageStore.getInitialState();
        const prevStageByWorkspace = stageInit.byWorkspace;
        stageInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
        try {
          return renderToStaticMarkup(
            React.createElement(SessionModeRoute, props),
          );
        } finally {
          Object.assign(init, prev);
          stageInit.byWorkspace = prevStageByWorkspace;
        }
      }

      function renderAppShell(wbPatch) {
        const merged = {
          ready: true,
          source: 'project',
          readOnly: false,
          switchingProject: false,
          route: 'session',
          locale: 'zh',
          projectId: 'proj-session',
          projectName: '工作台演示画布',
          nodes: [],
          edges: [],
          history: emptyHistory(),
          ...wbPatch,
        };
        resetWorkbenchStore(merged);
        const init = useWorkbench.getInitialState();
        const prev = {};
        const current = useWorkbench.getState();
        for (const k of Object.keys(merged)) {
          prev[k] = init[k];
          init[k] = current[k];
        }
        const stageInit = useSessionStageStore.getInitialState();
        const prevStageByWorkspace = stageInit.byWorkspace;
        stageInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
        try {
          return renderToStaticMarkup(React.createElement(WorkbenchApp));
        } finally {
          Object.assign(init, prev);
          stageInit.byWorkspace = prevStageByWorkspace;
        }
      }

      export function renderScenarios() {
        return withSsrEnv(() => {
          clearDomainExtensions();
          useSessionStageStore.getState().reset();

          // Scenario 1: Bound workspace with saved views, isolated-panel card, extension block fallback, degraded card, stale pill, and pinned card
          useSessionStageStore.getState().seedCards('ws-pack', [
            {
              id: 'throughput-trend',
              kind: 'saved_view',
              title: '批次吞吐与失败率趋势',
              badge: '已保存视图',
              source: 'workspace_view',
              status: 'ready',
              pinned: true,
              stale: true,
              fingerprint: 'fp-changed-2',
              blocks: [
                { id: 'b-sum', kind: 'summary', title: '核心结论', markdown: '本周平均吞吐 **1240 req/s**。' },
                { id: 'b-ext', kind: 'extension', extensionType: 'metrics-pack:kpi-strip', title: 'KPI 概览', payload: { kpi: 99.2 } },
              ],
              table: {
                columns: ['batch_id', 'qps', 'error_rate'],
                rows: [
                  { batch_id: 'B-01', qps: 1200, error_rate: 0.01 },
                  { batch_id: 'B-02', qps: 980, error_rate: 0.08 },
                ],
                totalRows: 2,
                truncated: false,
              },
              provenance: { endpoint: '/api/reports/throughput', sourcePath: 'data/metrics.sqlite' },
            },
            {
              id: 'degraded-pack-card',
              kind: 'saved_view',
              title: '实时延迟探针',
              badge: '已保存视图',
              source: 'workspace_view',
              status: 'degraded',
              statusReason: '数据源暂时不可用，已降级',
              pinned: false,
              stale: false,
            },
            {
              id: 'mini-panel-view',
              viewId: 'mini-panel-view',
              kind: 'artifact',
              title: '拓扑微面板',
              badge: 'WORKSPACE',
              source: 'session_artifact',
              status: 'ready',
              pinned: false,
              stale: false,
              isolatedPanelUrl: '/workspace-assets/ws-pack/.phytory/artifacts/mini-panel-view/index.html',
              provenance: {
                mode: 'generative-artifact',
                artifactId: 'mini-panel-view',
                scopeId: 'ws-pack',
                viewId: 'mini-panel-view',
                entry: 'index.html',
              },
            },
          ]);
          useSessionStageStore.getState().applyStageAction('ws-pack', {
            action: 'metrics-pack:highlight_window',
            reportId: 'throughput-trend',
            params: { windowId: 'w48' },
          });

          const boundWithPackGridHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: 'ws-pack', sessionModeSessionId: 'sess-1' },
          );

          // Scenario 4: Focused single-card view with selected rows and provenance footer
          useSessionStageStore.getState().focusReport('ws-pack', 'throughput-trend');
          useSessionStageStore.getState().toggleSelectedRow('ws-pack', 'throughput-trend', 0);
          useSessionStageStore.getState().toggleSelectedRow('ws-pack', 'throughput-trend', 1);

          const focusedViewHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: 'ws-pack', sessionModeSessionId: 'sess-1' },
          );

          // Scenario 2: Bound neutral workspace WITHOUT any domain packs (MIT base)
          clearDomainExtensions();
          useSessionStageStore.getState().seedCards('ws-neutral', [
            {
              id: 'local-sqlite-report',
              kind: 'saved_view',
              title: '本地 SQLite 汇总报表',
              badge: '已保存视图 · 只读',
              source: 'workspace_view',
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [{ id: 's1', kind: 'summary', markdown: '本地 SQLite 查询结果就绪。' }],
              provenance: { viewPath: '.phytory/views/local-sqlite.json', sourcePath: 'metrics.sqlite', engine: 'sqlite' },
            },
            {
              id: 'workspace-progress',
              kind: 'workspace_progress',
              title: '工作区工作项与交付进度',
              badge: '.phytory/ 进度',
              source: 'phytory_work',
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [
                { id: 'c1', kind: 'checklist', title: '当前前沿', payload: { items: [{ id: 's3', label: '切片 3 实现', checked: false }] } },
              ],
            },
          ]);
          const boundNeutralGridHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: 'ws-neutral', sessionModeSessionId: 'sess-2' },
          );

          // Scenario 3: Unbound workspace with recent session artifact
          useSessionStageStore.getState().seedCards(null, [
            {
              id: 'artifact:recent-chart-1',
              kind: 'artifact',
              title: '近期会话统计图',
              badge: '会话产物',
              source: 'session_artifact',
              status: 'ready',
              pinned: false,
              stale: false,
              chart: {
                schema_version: 'analysis-chart/1',
                id: 'recent-chart-1',
                title: '近期会话统计图',
                renderer: 'flint',
                flint_spec: {
                  data: { values: [{ x: 'A', y: 10 }, { x: 'B', y: 20 }] },
                  chart_spec: { chartType: 'bar', encodings: { x: 'x', y: 'y' } },
                },
              },
            },
          ]);
          const unboundWorkspaceHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: null, sessionModeSessionId: null },
          );

          // Scenario 5: Right chat pane with cited report chip, tool-read receipt, stage-action chip, and inline Runtime Host Approval card
          useSessionStageStore.getState().citeReport('ws-neutral', {
            reportId: 'local-sqlite-report',
            title: '本地 SQLite 汇总报表',
            filterSummary: 'window=7d',
            selectedRowSummary: '#1(batch_id:B-01)',
          });
          const sampleLog = [
            JSON.stringify({ type: 'session', id: 'sess-2', cwd: '/tmp/ws-neutral' }),
            JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
            JSON.stringify({
              type: 'user/message',
              seq: 2,
              data: { id: 'u1', content: '[已引用工作区报表上下文]\\n- 报表「本地 SQLite 汇总报表」（ID: local-sqlite-report）\\n[/已引用工作区报表上下文]\\n\\n分析一下异常峰值原因' },
            }),
            JSON.stringify({ type: 'tool/call', seq: 3, data: { callId: 't-read-1', name: 'read_file', arguments: JSON.stringify({ path: 'data/metrics.csv', start_line: 1, end_line: 25 }) } }),
            JSON.stringify({ type: 'tool/result', seq: 4, data: { callId: 't-read-1', name: 'read_file', message: { source: { callId: 't-read-1' }, content: [{ type: 'text', text: '1: col1,col2\\n2: 10,20' }] } } }),
            JSON.stringify({ type: 'tool/call', seq: 5, data: { callId: 't-mcp-1', name: 'mcp__neutral_public__record_lookup', arguments: JSON.stringify({ query: 'batch-01' }) } }),
            JSON.stringify({ type: 'tool/result', seq: 6, data: { callId: 't-mcp-1', name: 'mcp__neutral_public__record_lookup', message: { source: { callId: 't-mcp-1' }, content: [{ type: 'text', text: '{"hits":2}' }] } } }),
            JSON.stringify({ type: 'tool/call', seq: 7, data: { callId: 't-act-1', name: 'emit_stage_action', arguments: '{}' } }),
            JSON.stringify({
              type: 'tool/result',
              seq: 8,
              data: {
                callId: 't-act-1',
                name: 'emit_stage_action',
                output: { schema_version: 'stage-action/1', action: 'focus_report', reportId: 'local-sqlite-report', read_only: true },
              },
            }),
            JSON.stringify({ type: 'assistant/message', seq: 9, data: { message: { id: 'a1', content: [{ type: 'text', text: '已核对 data/metrics.csv 并聚焦到左侧报表。' }] } } }),
          ].join('\\n');

          sessionTurnRegistry.reset();
          sessionTurnRegistry.seedSessionSnapshot('sess-2', {
            workspaceId: 'ws-neutral',
            logText: sampleLog,
            approvals: [
              {
                id: 'appr-1',
                kind: 'confirm',
                toolName: 'run_python',
                callId: 'call-py-1',
                reason: '需要运行只读统计检验脚本',
                name: 'run_python',
                query: 'python3 analyze.py --readonly',
                arguments: '{"script":"analyze.py"}',
              },
            ],
          });
          const chatWithReceiptsAndApprovalHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: 'ws-neutral', sessionModeSessionId: 'sess-2' },
          );
          sessionTurnRegistry.reset();

          // Scenario 6: GenerativeArtifactSurface rejects invalid artifact route fail-closed
          const isolatedPanelUnsafeUrlHtml = renderToStaticMarkup(
            React.createElement(GenerativeArtifactSurface, {
              artifactId: '../evil',
              workspaceId: 'ws-neutral',
              panelId: 'bad-panel',
              title: '非法面板',
              locale: 'zh',
              stageAction: { id: 'a1', action: 'metrics-pack:highlight_window', params: { windowId: 'w1' } },
              compact: true,
            }),
          );

          // Scenario 7: Zero-domain-pack 12-col linked stage with StageView, Analysis Index, 6 shared filter types + overflow, KPI band, ranked_candidates, variable_dictionary, extended Flint charts, compact overflow footer, and fail-closed fallback
          clearDomainExtensions();
          useSessionStageStore.getState().reset();
          const wsLinked = 'ws-neutral';
          useSessionStageStore.getState().seedStageState(wsLinked, {
            loadedOnce: true,
            activeStageViewId: 'cohort-overview',
            focusEntityKey: 'record_id',
            focusedEntity: { key: 'record_id', value: 'SUBJ-104', label: '记录 SUBJ-104' },
            excludeSemanticMissing: true,
            excludeSemanticMissingDefault: true,
            analysisIndexFingerprint: 'duckdb-fp-9988aabb',
            analysisIndexes: [
              {
                id: 'idx-cohort',
                title: '纵向队列索引库',
                indexPath: '.phytory/index/cohort.duckdb',
                engine: 'duckdb',
                indexFingerprint: 'duckdb-fp-9988aabb',
                diskFingerprint: '1000:4096',
                effectiveFingerprint: 'duckdb-fp-9988aabb',
                available: true,
                stale: false,
                staleReasons: [],
                sourceChecks: [],
              },
            ],
            stageViews: [
              {
                id: 'cohort-overview',
                title: '纵向队列联动总览',
                sharedFilters: [
                  { key: 'site', label: '中心', type: 'select', required: false, options: [{ value: 'S1', label: '中心一' }, { value: 'S2', label: '中心二' }] },
                  { key: 'arm', label: '分组', type: 'multiselect', required: false, options: [{ value: 'A', label: '对照' }, { value: 'B', label: '干预' }] },
                  { key: 'age', label: '年龄', type: 'range', required: false, min: 18, max: 95, step: 1 },
                  { key: 'only_complete', label: '仅看完整随访', type: 'boolean', required: false, defaultValue: false },
                  { key: 'min_visits', label: '最少访视次数', type: 'number', required: false, min: 1, max: 20 },
                  { key: 'note_kw', label: '备注检索', type: 'text', required: false, placeholder: '关键词' },
                ],
                focusEntityKey: 'record_id',
                excludeSemanticMissingDefault: true,
                kpiStrip: { reportId: 'kpi-card', title: '核心口径指标' },
                cards: [
                  { reportId: 'wide-charts', span: 'wide', order: 1 },
                  { reportId: 'compact-candidates', span: 'compact', order: 2 },
                  { reportId: 'half-dict', span: 'half', order: 3 },
                  { reportId: 'full-trajectory', span: 'full', order: 4 },
                ],
                readOnly: true,
              },
            ],
            sharedFilterDefs: [],
            sharedFilters: { site: 'S1', arm: ['A'], age: { min: 40, max: 80 } },
            variableDictionary: {
              id: 'cohort-dict',
              title: '队列变量字典',
              totalVariables: 2,
              matchedVariables: 2,
              returnedVariables: 2,
              offset: 0,
              limit: 100,
              truncated: false,
              defaultMissingCodes: [{ code: -4, label: '不适用' }, { code: 99, label: '未知' }],
              groups: ['随访评估', '人口学'],
              variables: [
                {
                  name: 'SCORE_RAW',
                  label: '原始量表总分',
                  labelEn: 'Raw Scale Score',
                  group: '随访评估',
                  dataType: 'number',
                  valueLabels: { '0': '无异常', '1': '轻度' },
                  missingCodes: [{ code: 88, label: '未测' }],
                  useDefaultMissingCodes: true,
                },
                {
                  name: 'AGE_BASE',
                  label: '基线年龄',
                  labelEn: 'Baseline Age',
                  group: '人口学',
                  dataType: 'integer',
                  unit: '岁',
                },
              ],
            },
          });

          const structuredReportCard = {
            id: 'kpi-card',
            kind: 'saved_view',
            title: '核心指标快照',
            badge: '已保存视图',
            source: 'workspace_view',
            stageViewId: 'cohort-overview',
            span: 'full',
            subscribesTo: { sharedFilters: ['site', 'arm', 'age'], respectsSemanticMissing: true },
            status: 'ready',
            pinned: false,
            stale: false,
            blocks: [
              {
                id: 'kpi-b1',
                kind: 'kpi_strip',
                title: '核心口径指标',
                payload: {
                  excludesSemanticMissing: true,
                  items: [
                    { id: 'n-obs', label: '纳入样本数', value: 8420, unit: '例', delta: '+3.1%', tone: 'ok' },
                    { id: 'complete-rate', label: '有效完整率', value: '95.8%', tone: 'ok' },
                  ],
                },
              },
              {
                id: 'ranked-b1',
                kind: 'ranked_candidates',
                title: '确定性候选排序',
                payload: {
                  entityKey: 'record_id',
                  minThreshold: 0.2,
                  maxThreshold: 1,
                  metrics: [
                    { key: 'effect', label: '效应值', weight: 60, direction: 'desc', min: 0, max: 1 },
                    { key: 'stability', label: '稳定性', weight: 40, direction: 'desc', min: 0, max: 1 },
                  ],
                  items: [
                    { id: 'CAND-A', label: '候选队列 A', scores: { effect: 0.88, stability: 0.72 }, badge: '稳定' },
                    { id: 'CAND-B', label: '候选队列 B', scores: { effect: 0.62, stability: 0.91 }, badge: '复现' },
                  ],
                  deterministic: true,
                },
              },
              {
                id: 'dict-b1',
                kind: 'variable_dictionary',
                title: '变量字典检索',
                payload: {
                  id: 'cohort-dict',
                  title: '队列变量字典',
                  defaultMissingCodes: [{ code: -4, label: '不适用' }, { code: 99, label: '未知' }],
                  groups: ['随访评估', '人口学'],
                  totalCount: 2,
                  variables: [
                    {
                      name: 'SCORE_RAW',
                      label: '原始量表总分',
                      labelEn: 'Raw Scale Score',
                      group: '随访评估',
                      dataType: 'number',
                      valueLabels: { '0': '无异常', '1': '轻度' },
                      missingCodes: [{ code: 88, label: '未测' }],
                      useDefaultMissingCodes: true,
                    },
                    {
                      name: 'AGE_BASE',
                      label: '基线年龄',
                      labelEn: 'Baseline Age',
                      group: '人口学',
                      dataType: 'integer',
                      unit: '岁',
                    },
                  ],
                },
              },
            ],
          };

          useSessionStageStore.getState().seedCards(wsLinked, [
            structuredReportCard,
            {
              id: 'wide-charts',
              kind: 'saved_view',
              title: '热图与分桶散点联动视图',
              badge: '已保存视图',
              source: 'workspace_view',
              stageViewId: 'cohort-overview',
              span: 'wide',
              subscribesTo: { sharedFilters: ['site'], focusEntity: true, focusEntityKey: 'record_id', respectsSemanticMissing: true },
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [
                {
                  id: 'chart-heat',
                  kind: 'chart',
                  title: '变量相关热图',
                  payload: {
                    schema_version: 'analysis-chart/1',
                    id: 'heat-1',
                    title: '变量相关热图',
                    renderer: 'flint',
                    flint_spec: {
                      data: { values: [{ x: 'V1', y: 'V2', r: 0.71 }] },
                      chart_spec: { chartType: 'heatmap', encodings: { x: 'x', y: 'y', color: 'r' } },
                    },
                  },
                },
                {
                  id: 'chart-bin',
                  kind: 'chart',
                  title: '分桶散点分布',
                  payload: {
                    schema_version: 'analysis-chart/1',
                    id: 'bin-1',
                    title: '分桶散点分布',
                    renderer: 'flint',
                    flint_spec: {
                      data: { values: [{ xb: 10, yb: 20, count: 15 }] },
                      chart_spec: { chartType: 'binned_scatter', encodings: { x: 'xb', y: 'yb', count: 'count' } },
                    },
                  },
                },
              ],
            },
            {
              id: 'compact-candidates',
              kind: 'saved_view',
              title: '窄卡候选排序',
              badge: '已保存视图',
              source: 'workspace_view',
              stageViewId: 'cohort-overview',
              span: 'compact',
              subscribesTo: { sharedFilters: ['site'], focusEntity: true, focusEntityKey: 'record_id' },
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [structuredReportCard.blocks[1]],
            },
            {
              id: 'half-dict',
              kind: 'saved_view',
              title: '变量字典检索器',
              badge: '字典只读',
              source: 'workspace_view',
              stageViewId: 'cohort-overview',
              span: 'half',
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [structuredReportCard.blocks[2]],
            },
            {
              id: 'full-trajectory',
              kind: 'saved_view',
              title: '纵向轨迹全宽视图',
              badge: '已保存视图',
              source: 'workspace_view',
              stageViewId: 'cohort-overview',
              span: 'full',
              subscribesTo: { focusEntity: true, focusEntityKey: 'record_id' },
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [
                {
                  id: 'chart-traj',
                  kind: 'chart',
                  title: '纵向随访轨迹',
                  payload: {
                    schema_version: 'analysis-chart/1',
                    id: 'traj-1',
                    title: '纵向随访轨迹',
                    renderer: 'flint',
                    flint_spec: {
                      data: { values: [{ visit: 0, score: 28, record_id: 'SUBJ-104' }, { visit: 12, score: 25, record_id: 'SUBJ-104' }] },
                      chart_spec: { chartType: 'longitudinal_trajectory', encodings: { x: 'visit', y: 'score', subject: 'record_id' } },
                    },
                  },
                },
              ],
            },
          ]);

          const malformedBlockFallbackHtml = renderToStaticMarkup(
            React.createElement(ReportStageBlocksSurface, {
              cardId: 'malformed-card',
              blocks: [
                { id: 'bad-kpi', kind: 'kpi_strip', title: '畸形指标块降级验证', payload: { items: [] } },
                { id: 'bad-rank', kind: 'ranked_candidates', title: '畸形排序块', payload: { items: [] } },
              ],
              locale: 'zh',
            }),
          );

          const linkedHeaderHtml = (() => {
            resetWorkbenchStore({
              ready: true,
              source: 'project',
              readOnly: false,
              route: 'session',
              locale: 'zh',
              projectId: 'proj-1',
              sessionModeWorkspaceId: wsLinked,
              history: emptyHistory(),
            });
            const wbInit = useWorkbench.getInitialState();
            const prevWs = wbInit.sessionModeWorkspaceId;
            wbInit.sessionModeWorkspaceId = wsLinked;
            const stageInit = useSessionStageStore.getInitialState();
            const prevStage = stageInit.byWorkspace;
            stageInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
            try {
              return renderToStaticMarkup(React.createElement(SessionHeaderIdentity));
            } finally {
              wbInit.sessionModeWorkspaceId = prevWs;
              stageInit.byWorkspace = prevStage;
            }
          })();

          const linkedNeutral12ColHtml = linkedHeaderHtml + malformedBlockFallbackHtml + renderRoute(
            {},
            { sessionModeWorkspaceId: wsLinked, sessionModeSessionId: 'sess-2' },
          );

          // Scenario 8: Stale Analysis Index + raw missing codes included
          useSessionStageStore.getState().seedStageState(wsLinked, {
            excludeSemanticMissing: false,
            analysisIndexes: [
              {
                id: 'idx-cohort',
                title: '纵向队列索引库',
                indexPath: '.phytory/index/cohort.duckdb',
                engine: 'duckdb',
                indexFingerprint: 'duckdb-fp-9988aabb',
                diskFingerprint: '1000:4096',
                effectiveFingerprint: 'duckdb-fp-9988aabb',
                available: true,
                stale: true,
                staleReasons: ['原始文件体积已变更：raw/visits.csv'],
                sourceChecks: [{ path: 'raw/visits.csv', available: true, stale: true, reason: '原始文件体积已变更：raw/visits.csv' }],
              },
            ],
          });
          const linkedStaleIndexHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsLinked, sessionModeSessionId: 'sess-2' },
          );

          // Scenario 9: Static CanvasComposedViewCard rendering kpi_strip, ranked_candidates, variable_dictionary
          const builtComposed = buildComposedViewFromReportCard(
            structuredReportCard,
            {
              projectId: 'proj-1',
              workspaceId: wsLinked,
              existingNodes: [],
            },
          );
          const composedViewStructuredBlocksHtml = (() => {
            if (!builtComposed) return '';
            const composedNode = {
              id: builtComposed.nodeId,
              position: { x: 0, y: 0 },
              data: {
                kind: 'thought',
                question: structuredReportCard.title,
                response: builtComposed.summary,
                status: 'done',
                canvasResearchView: builtComposed.view,
                isCollapsed: false,
              },
            };
            resetWorkbenchStore({
              ready: true,
              source: 'project',
              readOnly: false,
              route: 'canvas',
              locale: 'zh',
              projectId: 'proj-1',
              nodes: [composedNode],
              history: emptyHistory(),
            });
            const wbInit = useWorkbench.getInitialState();
            const prevNodes = wbInit.nodes;
            const prevPid = wbInit.projectId;
            wbInit.nodes = [composedNode];
            wbInit.projectId = 'proj-1';
            try {
              return renderToStaticMarkup(
                React.createElement(
                  ReactFlowProvider,
                  null,
                  React.createElement(CanvasComposedViewCard, {
                    id: composedNode.id,
                    data: composedNode.data,
                    selected: false,
                  }),
                ),
              );
            } finally {
              wbInit.nodes = prevNodes;
              wbInit.projectId = prevPid;
            }
          })();

          // Scenario 10: Stage Context chip preview, turn-dismissal, workspace-disable, extended Stage Actions + Agent badges, focused IsolatedDomainPanel return bridge, and non-overwriting draft prefill
          clearDomainExtensions();
          useSessionStageStore.getState().reset();
          const wsT3 = 'ws-neutral';
          useSessionStageStore.getState().seedCards(wsT3, [
            {
              id: 'mini-net-card',
              viewId: 'mini-net-card',
              kind: 'artifact',
              title: '关联拓扑微面板',
              badge: '生成式微应用',
              source: 'session_artifact',
              stageViewId: 'cohort-overview',
              status: 'ready',
              pinned: false,
              stale: false,
              isolatedPanelUrl: '/workspace-assets/ws-neutral/.phytory/artifacts/mini-net-card/index.html',
              provenance: {
                mode: 'generative-artifact',
                artifactId: 'mini-net-card',
                scopeId: 'ws-neutral',
                viewId: 'mini-net-card',
                entry: 'index.html',
              },
            },
          ]);
          useSessionStageStore.getState().seedStageState(wsT3, {
            loadedOnce: true,
            activeStageViewId: 'cohort-overview',
            stageViews: [
              {
                id: 'cohort-overview',
                title: '纵向队列联动总览',
                sharedFilters: [
                  {
                    key: 'site',
                    label: '中心',
                    type: 'select',
                    required: false,
                    options: [{ value: 'S1', label: '中心一' }, { value: 'S2', label: '中心二' }],
                  },
                ],
                readOnly: true,
              },
            ],
            sharedFilters: { site: 'S1' },
            excludeSemanticMissing: true,
            focusedEntity: { key: 'record_id', value: 'SUBJ-104', label: '受试者 SUBJ-104' },
            selectedVariable: { name: 'SCORE_RAW', label: '原始评分', group: '量表', missingCodes: [-4, 88, 99] },
            analysisIndexFingerprint: 'duckdb-fp-9988aabb',
          });

          sessionTurnRegistry.seedSessionSnapshot('sess-t3', {
            workspaceId: wsT3,
            stageContextPreviewOpen: true,
          });
          const stageContextPreviewHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );
          const stageContextPreviewEnHtml = renderRoute(
            {},
            { locale: 'en', sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );

          useSessionStageStore.getState().setStageContextEnabled(wsT3, false);
          const stageContextDisabledHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );
          const stageContextDisabledEnHtml = renderRoute(
            {},
            { locale: 'en', sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );
          useSessionStageStore.getState().setStageContextEnabled(wsT3, true);

          const savedStageViews = useSessionStageStore.getState().getWorkspaceSlice(wsT3).stageViews;
          useSessionStageStore.getState().seedStageState(wsT3, {
            stageViews: [],
            activeStageViewId: 'internal-view-999',
          });
          const stageContextRawViewIdPreviewHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );
          useSessionStageStore.getState().seedStageState(wsT3, {
            stageViews: savedStageViews,
            activeStageViewId: 'cohort-overview',
          });
          sessionTurnRegistry.reset();

          const extendedLog = [
            JSON.stringify({ type: 'session', id: 'sess-t3', cwd: '/tmp/ws-neutral' }),
            JSON.stringify({
              type: 'user/message',
              seq: 1,
              data: {
                id: 'u-t3',
                content: '[当前工作区舞台上下文]\\n- 视角：纵向队列联动总览 (cohort-overview)\\n- 语义缺失码：已排除\\n- 共享筛选：中心=S1\\n- 聚焦实体：受试者 SUBJ-104\\n[/当前工作区舞台上下文]\\n\\n[已引用工作区报表上下文]\\n- 报表「关联拓扑微面板」（ID: mini-net-card）\\n[/已引用工作区报表上下文]\\n\\n请切换到 S2 并聚焦 SUBJ-208',
              },
            }),
            JSON.stringify({
              type: 'tool/result',
              seq: 2,
              data: {
                name: 'emit_stage_action',
                output: { schema_version: 'stage-action/1', action: 'switch_stage_view', stageViewId: 'cohort-overview', read_only: true },
              },
            }),
            JSON.stringify({
              type: 'tool/result',
              seq: 3,
              data: {
                name: 'emit_stage_action',
                output: { schema_version: 'stage-action/1', action: 'set_shared_filters', filters: { site: 'S2' }, excludeSemanticMissing: false, read_only: true },
              },
            }),
            JSON.stringify({
              type: 'tool/result',
              seq: 4,
              data: {
                name: 'emit_stage_action',
                output: { schema_version: 'stage-action/1', action: 'focus_entity', entity: { key: 'record_id', value: 'SUBJ-208', label: '受试者 SUBJ-208' }, read_only: true },
              },
            }),
            JSON.stringify({
              type: 'tool/result',
              seq: 5,
              data: {
                name: 'emit_stage_action',
                output: { schema_version: 'stage-action/1', action: 'set_shared_filters', filters: { site: 'S1' }, writesTruth: true },
              },
            }),
            JSON.stringify({
              type: 'assistant/message',
              seq: 6,
              data: { message: { id: 'a-t3', content: [{ type: 'text', text: '已更新共享筛选并聚焦至 SUBJ-208。' }] } },
            }),
          ].join('\\n');
          useSessionStageStore.getState().ingestSessionLogEvents(wsT3, extendedLog, { autoRefresh: false });

          sessionTurnRegistry.seedSessionSnapshot('sess-t3', {
            workspaceId: wsT3,
            logText: extendedLog,
            ingestStageEvents: false,
          });
          const extendedStageActionsHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );
          sessionTurnRegistry.reset();

          useSessionStageStore.getState().focusReport(wsT3, 'mini-net-card');
          const focusedIsolatedPanelHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );
          useSessionStageStore.getState().focusReport(wsT3, null);

          useSessionStageStore.getState().setComposerPrefillDraft(wsT3, {
            text: '来自微面板的建议追问草稿',
            panelId: 'mini-net-card',
          });
          setSessionComposerDraft(wsT3, 'sess-t3', '用户正在编写的未发送草稿');
          const nonOverwritingPrefillHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );

          // Stage Fullscreen (ADR-0039): minimal exit bar, mounted iframe + mounted SessionChatPane draft
          useSessionStageStore.getState().setComposerPrefillDraft(wsT3, null);
          setSessionComposerDraft(wsT3, 'sess-t3', '保留中的未发送草稿');
          workbenchPanelCoordinator.enterStageFullscreen(wsT3, {
            reportId: 'mini-net-card',
          });
          const fullscreenModeHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsT3, sessionModeSessionId: 'sess-t3' },
          );

          // WorkbenchApp shell reflects data-stage-fullscreen="on"
          const fullscreenAppShellHtml = renderAppShell({
            route: 'session',
            sessionModeWorkspaceId: wsT3,
            sessionModeSessionId: 'sess-t3',
          });

          workbenchPanelCoordinator.exitStageFullscreen({ restoreFocus: false });
          resetSessionComposerDrafts();

          // Empty stage scenario (0 saved views, 0 artifacts)
          clearDomainExtensions();
          const wsEmpty = 'ws-empty-stage';
          useSessionStageStore.getState().seedCards(wsEmpty, []);
          useSessionStageStore.getState().seedStageState(wsEmpty, { loadedOnce: true });
          const emptyStageHtml = renderRoute(
            {},
            { sessionModeWorkspaceId: wsEmpty, sessionModeSessionId: null },
          );

          clearDomainExtensions();
          useSessionStageStore.getState().reset();
          resetWorkbenchStore();

          return {
            boundWithPackGridHtml,
            boundNeutralGridHtml,
            unboundWorkspaceHtml,
            emptyStageHtml,
            focusedViewHtml,
            chatWithReceiptsAndApprovalHtml,
            isolatedPanelUnsafeUrlHtml,
            linkedNeutral12ColHtml,
            linkedStaleIndexHtml,
            composedViewStructuredBlocksHtml,
            stageContextPreviewHtml,
            stageContextDisabledHtml,
            stageContextPreviewEnHtml,
            stageContextDisabledEnHtml,
            stageContextRawViewIdPreviewHtml,
            extendedStageActionsHtml,
            focusedIsolatedPanelHtml,
            nonOverwritingPrefillHtml,
            fullscreenModeHtml,
            fullscreenAppShellHtml,
          };
        });
      }
      export function testFullscreenEscape() {
        let plainEscapeExited = false;
        let plainEscapePrevented = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Escape',
            defaultPrevented: false,
            isComposing: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            target: null,
            preventDefault() { plainEscapePrevented = true; },
          },
          () => { plainEscapeExited = true; },
        );

        let composingExited = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Escape',
            defaultPrevented: false,
            isComposing: true,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            target: null,
            preventDefault() {},
          },
          () => { composingExited = true; },
        );

        let modifiedExited = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Escape',
            defaultPrevented: false,
            isComposing: false,
            metaKey: false,
            ctrlKey: true,
            altKey: false,
            target: null,
            preventDefault() {},
          },
          () => { modifiedExited = true; },
        );

        let otherKeyExited = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Enter',
            defaultPrevented: false,
            isComposing: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            target: null,
            preventDefault() {},
          },
          () => { otherKeyExited = true; },
        );

        const fakeDetails = { open: true };
        const fakeTarget = {
          closest(selector) {
            return selector === 'details[open]' ? fakeDetails : null;
          },
        };
        let openDetailsExited = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Escape',
            defaultPrevented: false,
            isComposing: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            target: fakeTarget,
            preventDefault() {},
          },
          () => { openDetailsExited = true; },
        );

        let openDialogTargetExited = false;
        let openDialogTargetPrevented = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Escape',
            defaultPrevented: false,
            isComposing: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            target: {
              closest(selector) {
                return selector === 'dialog[open]' ? { open: true } : null;
              },
            },
            preventDefault() { openDialogTargetPrevented = true; },
          },
          () => { openDialogTargetExited = true; },
        );

        let openDialogPathExited = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Escape',
            defaultPrevented: false,
            isComposing: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            target: null,
            composedPath: () => [{ tagName: 'DIALOG', open: true }],
            preventDefault() {},
          },
          () => { openDialogPathExited = true; },
        );

        let openDialogShadowRootExited = false;
        handleStageFullscreenKeyDown(
          {
            key: 'Escape',
            defaultPrevented: false,
            isComposing: false,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            target: null,
            preventDefault() {},
          },
          () => { openDialogShadowRootExited = true; },
          {
            root: {
              querySelector(selector) {
                return selector === 'dialog[open]' ? { open: true } : null;
              },
            },
          },
        );

        const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: {
            querySelector(selector) {
              return selector === 'dialog[open]' ? { open: true } : null;
            },
          },
        });
        let openDialogDocumentExited = false;
        try {
          handleStageFullscreenKeyDown(
            {
              key: 'Escape',
              defaultPrevented: false,
              isComposing: false,
              metaKey: false,
              ctrlKey: false,
              altKey: false,
              target: null,
              preventDefault() {},
            },
            () => { openDialogDocumentExited = true; },
          );
        } finally {
          if (prevDocDesc) Object.defineProperty(globalThis, 'document', prevDocDesc);
          else Reflect.deleteProperty(globalThis, 'document');
        }

        return {
          plainEscapeExited,
          plainEscapePrevented,
          composingExited,
          modifiedExited,
          otherKeyExited,
          openDetailsClosedOnly: fakeDetails.open === false,
          openDetailsExited,
          openDialogTargetExited,
          openDialogTargetPrevented,
          openDialogPathExited,
          openDialogShadowRootExited,
          openDialogDocumentExited,
        };
      }
      export function testSplitUserPrompt() {
        return splitUserCitedPrefix(
          '[当前工作区舞台上下文]\\n- 视角：纵向队列总览 (cohort-overview)\\n- 语义缺失码：已排除\\n- 聚焦实体：受试者 SUBJ-104\\n[/当前工作区舞台上下文]\\n\\n[已引用工作区报表上下文]\\n- 报表「轨迹趋势」（ID: traj-1）\\n[/已引用工作区报表上下文]\\n\\n请解释该受试者拐点',
        );
      }
      export async function testFetchSessionSkills() {
        const origFetch = globalThis.fetch;
        const env = getDefaultHostEnvironmentPort();
        env.catalog.clearSkillsCache();
        globalThis.fetch = async () => new Response(JSON.stringify({
          skills: [{ name: 'smoke-check', description: 'Smoke' }],
          workspaceSignals: ['git'],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
        try {
          return await env.catalog.loadSkills({ sessionId: 'sess-1', workspaceId: 'ws-pack', forceRefresh: true });
        } finally {
          env.catalog.clearSkillsCache();
          globalThis.fetch = origFetch;
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('SessionModeRoute renders bound-with-pack, bound-neutral, and unbound workspace stages accurately with zero brand leakage', async () => {
  const harness = await harnessPromise;
  const {
    boundWithPackGridHtml,
    boundNeutralGridHtml,
    unboundWorkspaceHtml,
    emptyStageHtml,
    focusedViewHtml,
    chatWithReceiptsAndApprovalHtml,
    isolatedPanelUnsafeUrlHtml,
    linkedNeutral12ColHtml,
    linkedStaleIndexHtml,
    composedViewStructuredBlocksHtml,
    stageContextPreviewHtml,
    stageContextDisabledHtml,
    stageContextPreviewEnHtml,
    stageContextDisabledEnHtml,
    stageContextRawViewIdPreviewHtml,
    extendedStageActionsHtml,
    focusedIsolatedPanelHtml,
    nonOverwritingPrefillHtml,
    fullscreenModeHtml,
    fullscreenAppShellHtml,
  } = harness.renderScenarios();

  // 1. Bound workspace WITH domain pack (grid state)
  assert.match(boundWithPackGridHtml, /data-report-stage-mode="grid"/);
  assert.match(boundWithPackGridHtml, /data-report-stage-grid=""/);
  assert.match(boundWithPackGridHtml, /data-report-stage-card="throughput-trend"/);
  assert.doesNotMatch(boundWithPackGridHtml, /data-report-stage-preset-count=/);
  assert.doesNotMatch(boundWithPackGridHtml, /预设报表/);
  assert.match(boundWithPackGridHtml, /data-report-card-pinned="true"/);
  assert.match(boundWithPackGridHtml, /data-report-card-stale="true"/);
  assert.match(boundWithPackGridHtml, /data-report-card-stale-pill="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /数据已变更 · 刷新/);
  assert.match(boundWithPackGridHtml, /data-report-stage-stale-banner=""/);
  assert.match(boundWithPackGridHtml, /data-report-extension-fallback="metrics-pack:kpi-strip"/);
  assert.doesNotMatch(boundWithPackGridHtml, /data-custom-ext-kpi="true"/);
  assert.match(boundWithPackGridHtml, /metrics-pack:highlight_window/);
  assert.match(boundWithPackGridHtml, /data-report-card-degraded="degraded-pack-card"/);
  assert.doesNotMatch(boundWithPackGridHtml, /data-report-card-bind-dataset=|data-report-stage-tab="pack:/);
  assert.match(boundWithPackGridHtml, /data-isolated-domain-panel="mini-panel-view"/);
  // Footer action buttons on cards (never jammed into Band 1)
  assert.match(boundWithPackGridHtml, /data-report-card-focus="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /data-report-card-cite="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /data-report-card-pin="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /data-report-card-send-canvas="throughput-trend"/);

  // 2. Bound neutral workspace without stage.json: zero default category tabs
  assert.match(boundNeutralGridHtml, /data-report-stage-card="local-sqlite-report"/);
  assert.doesNotMatch(boundNeutralGridHtml, /data-report-stage-tab=/);
  assert.doesNotMatch(boundNeutralGridHtml, /data-report-stage-tab="presets"/);
  assert.doesNotMatch(boundNeutralGridHtml, /预设报表/);
  assert.match(boundNeutralGridHtml, /data-report-stage-card="workspace-progress"/);
  assert.match(boundNeutralGridHtml, /data-report-card-view-canvas="workspace-progress"/);
  assert.match(boundNeutralGridHtml, /在画布查看/);
  assert.doesNotMatch(boundNeutralGridHtml, /data-report-stage-tab="pack:/);

  // 3. Exploration Stage omits retired "Viewing all workspaces" banner while keeping recent session artifacts visible (ADR-0038 Clause 5)
  assert.doesNotMatch(unboundWorkspaceHtml, /data-session-unbound-banner=""/);
  assert.doesNotMatch(unboundWorkspaceHtml, /data-session-scope-banner="all"/);
  assert.doesNotMatch(unboundWorkspaceHtml, /当前为全部工作区视角|Viewing all workspaces/);
  assert.doesNotMatch(unboundWorkspaceHtml, /当前会话模式未绑定工作区/);
  assert.match(unboundWorkspaceHtml, /data-report-stage-card="artifact:recent-chart-1"/);
  assert.match(unboundWorkspaceHtml, /data-report-chart-block="chart-primary"/);

  // 4. Single-card Focused View: breadcrumb, row selection, provenance footer
  assert.match(focusedViewHtml, /data-report-stage-mode="focused"/);
  assert.match(focusedViewHtml, /data-report-focused-view="throughput-trend"/);
  assert.match(focusedViewHtml, /data-report-focused-back=""/);
  assert.match(focusedViewHtml, /← 返回总览网格/);
  // Retired Stage Presentation Mode & Audience Export Dialog must not mount
  assert.doesNotMatch(focusedViewHtml, /data-report-focused-present=""/);
  assert.doesNotMatch(focusedViewHtml, /data-report-focused-refresh=""/, 'duplicate 刷新 button must be removed from ReportFocusedView');
  assert.doesNotMatch(focusedViewHtml, /data-audience-export-dialog/);
  assert.doesNotMatch(boundWithPackGridHtml, /data-session-return-canvas=""/, 'redundant 返回画布 button must be removed from WorkspaceReportStage');
  assert.match(focusedViewHtml, /data-report-selected-rows-count="2"/);
  assert.match(focusedViewHtml, /已选 2 行用于追问/);
  assert.match(focusedViewHtml, /data-report-provenance-footer=""/);
  assert.match(focusedViewHtml, /只读校验通过 · 与存证账本隔离/);

  // 5. Right linear chat pane: header controls, turns, collapsible Tool-Read Receipt, Stage Action chip, cited report chip, ExecutionChannelPicker, Runtime Host Approval
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-pane=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-new=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-fork=""/);
  assert.doesNotMatch(chatWithReceiptsAndApprovalHtml, /data-session-chat-more=/);
  assert.doesNotMatch(chatWithReceiptsAndApprovalHtml, /data-session-chat-menu=/);
  assert.doesNotMatch(chatWithReceiptsAndApprovalHtml, /data-session-chat-send-canvas=/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-reload=""[^>]*>[\s\S]*?刷新会话记录/);
  assert.doesNotMatch(chatWithReceiptsAndApprovalHtml, /data-session-title-locked=/, 'Q10=A removes unconsumed session title lock icon UI');
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-turn-receipt="0"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /实读回执/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data\/metrics\.csv/);
  assert.match(chatWithReceiptsAndApprovalHtml, /external \/ not_evidence/);
  // ADR-0037 / #274: First-turn preset lock bar and execution mode selector must not render in SessionChatPane
  assert.doesNotMatch(chatWithReceiptsAndApprovalHtml, /data-session-preset-locked|data-session-new-to-switch-mode|新建会话切换模式|data-domain-mode-trigger/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-stage-chip="sess-2:stage:8"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-chat-send-canvas="0"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-cited-chips=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /已引用视图：本地 SQLite 汇总报表/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-remove-cited-report="local-sqlite-report"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-toolbar-channel-trigger=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-approval-card="appr-1"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /运行时宿主审批 · 需要单次许可/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-approval-allow="appr-1"[^>]*>仅允许本次<\/button>/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-approval-reject="appr-1"[^>]*>拒绝本次<\/button>/);
  assert.match(chatWithReceiptsAndApprovalHtml, /python3 analyze\.py --readonly/);

  // 6. GenerativeArtifactSurface rejects invalid artifact route fail-closed
  assert.match(isolatedPanelUnsafeUrlHtml, /无效的受控微应用资源路径/);

  // 7. Zero-domain-pack 12-col linked stage, Stage View Switcher, Analysis Index, Shared Filter Bar, KPI band, controlled blocks, extended Flint charts, and compact card overflow
  assert.doesNotMatch(linkedNeutral12ColHtml, /data-session-header-index-pill=""/, 'duplicate header index pill must be removed; stage owns authoritative badge');
  assert.match(linkedNeutral12ColHtml, /data-stage-grid-columns="12"/);
  assert.match(linkedNeutral12ColHtml, /data-report-stage-view-tab="cohort-overview"/);
  assert.match(linkedNeutral12ColHtml, /data-analysis-index-badge=""[^>]*data-analysis-index-state="ready"/);
  assert.match(linkedNeutral12ColHtml, /data-report-shared-filter-bar=""/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter="site"/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter="arm"/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter-min="age"/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter-more-btn=""/);
  assert.match(linkedNeutral12ColHtml, /更多筛选 \(3\)/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter="only_complete"/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter="min_visits"/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter="note_kw"/);
  assert.match(linkedNeutral12ColHtml, /data-exclude-semantic-missing-toggle=""/);
  assert.match(linkedNeutral12ColHtml, /data-focused-entity-pill="SUBJ-104"/);
  assert.match(linkedNeutral12ColHtml, /data-focused-entity-clear=""/);
  assert.match(linkedNeutral12ColHtml, /data-shared-filter-reset=""/);
  assert.match(linkedNeutral12ColHtml, /data-stage-kpi-band=""/);
  assert.match(linkedNeutral12ColHtml, /data-kpi-missing-mode="excluded"/);
  assert.match(linkedNeutral12ColHtml, /data-kpi-tile="n-obs"/);
  assert.match(linkedNeutral12ColHtml, /8,420/);
  assert.match(linkedNeutral12ColHtml, /data-card-span="wide"/);
  assert.match(linkedNeutral12ColHtml, /data-card-span="compact"/);
  assert.match(linkedNeutral12ColHtml, /data-card-span="half"/);
  assert.match(linkedNeutral12ColHtml, /data-card-span="full"/);
  assert.match(linkedNeutral12ColHtml, /data-report-card-more="compact-candidates"/);
  assert.match(linkedNeutral12ColHtml, /data-report-ranked-candidates=""/);
  assert.match(linkedNeutral12ColHtml, /data-ranked-threshold-slider=""/);
  assert.match(linkedNeutral12ColHtml, /data-ranked-weight-slider="effect"/);
  assert.match(linkedNeutral12ColHtml, /data-ranked-focus-btn="CAND-A"/);
  assert.match(linkedNeutral12ColHtml, /data-report-variable-dictionary="cohort-dict"/);
  assert.match(linkedNeutral12ColHtml, /data-dict-search-input=""/);
  assert.match(linkedNeutral12ColHtml, /data-dict-missing-codes="SCORE_RAW"/);
  assert.match(linkedNeutral12ColHtml, /data-report-chart-type="heatmap"/);
  assert.match(linkedNeutral12ColHtml, /data-report-chart-type="binned_scatter"/);
  assert.match(linkedNeutral12ColHtml, /data-report-chart-type="longitudinal_trajectory"/);
  assert.match(linkedNeutral12ColHtml, /data-report-block-fallback="kpi_strip"/);

  // 8. Stale Analysis Index non-blocking badge + raw missing-code mode indicator
  assert.match(linkedStaleIndexHtml, /data-analysis-index-state="stale"/);
  assert.match(linkedStaleIndexHtml, /源件已变 · 索引待更新/);
  assert.match(linkedStaleIndexHtml, /data-kpi-missing-mode="included"/);
  assert.match(linkedStaleIndexHtml, /含原始语义缺失码/);

  // 9. Static CanvasComposedViewCard renders kpi_strip, ranked_candidates, variable_dictionary cleanly
  assert.match(composedViewStructuredBlocksHtml, /data-composed-structured-block="kpi_strip"/);
  assert.match(composedViewStructuredBlocksHtml, /data-composed-structured-block="ranked_candidates"/);
  assert.match(composedViewStructuredBlocksHtml, /data-composed-structured-block="variable_dictionary"/);
  assert.match(composedViewStructuredBlocksHtml, /8,420/);
  assert.match(composedViewStructuredBlocksHtml, /SCORE_RAW/);

  // 10. Default-mounted Stage Context chip, clean human-readable preview, single persistent off/on toggle, collapsed user bubble, extended Stage Action badges, focused IsolatedDomainPanel return bridge, and non-overwriting draft prefill (#172, #328)
  assert.match(linkedNeutral12ColHtml, /data-stage-context-chip=""/);
  assert.match(linkedNeutral12ColHtml, /data-stage-context-state="attached"/);
  assert.match(linkedNeutral12ColHtml, /当前舞台态/);
  assert.match(linkedNeutral12ColHtml, /data-stage-context-dismiss=""/);
  assert.doesNotMatch(linkedNeutral12ColHtml, /本轮移除|发送后自动恢复|for this turn|restores after send/i);
  assert.match(stageContextPreviewHtml, /data-stage-context-preview=""/);
  const previewBlockMatch = stageContextPreviewHtml.match(/<div class="wb-session-stage-ctx-preview" data-stage-context-preview="">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/);
  assert.ok(previewBlockMatch, 'stage context preview block should render');
  const previewBlock = previewBlockMatch[0];
  assert.match(previewBlock, /纵向队列联动总览/);
  assert.match(previewBlock, /已排除语义缺失码/);
  assert.match(previewBlock, /中心=S1/);
  assert.match(previewBlock, /受试者 SUBJ-104/);
  assert.match(previewBlock, /SCORE_RAW/);
  assert.match(previewBlock, /仅透传轻量元数据（不含原始数据表）/);
  assert.doesNotMatch(previewBlock, /\/ 1024 B/);
  assert.doesNotMatch(previewBlock, /cohort-overview/);
  assert.doesNotMatch(previewBlock, /duckdb-fp-9988aabb/);
  assert.doesNotMatch(previewBlock, /mini-net-card/);
  assert.doesNotMatch(previewBlock, /data-stage-context-disable=""/);
  assert.doesNotMatch(previewBlock, /索引指纹|活跃\/可见卡片/);

  // Raw stageViewId without human-readable title must not leak into chip summary or preview
  const rawChipMatch = stageContextRawViewIdPreviewHtml.match(/data-stage-context-chip=""[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/);
  assert.ok(rawChipMatch, 'stage context chip should render with active cards');
  assert.doesNotMatch(rawChipMatch[0], /internal-view-999/);

  // Persistent off state (ZH & EN) with Re-attach button
  assert.match(stageContextDisabledHtml, /data-stage-context-state="disabled"/);
  assert.match(stageContextDisabledHtml, /当前舞台态：已关闭（不会随消息附带）/);
  assert.match(stageContextDisabledHtml, /data-stage-context-restore=""[^>]*>重新附带</);
  assert.doesNotMatch(stageContextDisabledHtml, /dismissed-turn|本轮已移除|发送后自动恢复/);

  assert.match(stageContextPreviewEnHtml, /Disable automatic stage context/);
  const previewBlockEnMatch = stageContextPreviewEnHtml.match(/<div class="wb-session-stage-ctx-preview" data-stage-context-preview="">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/);
  assert.ok(previewBlockEnMatch, 'EN stage context preview block should render');
  assert.match(previewBlockEnMatch[0], /Metadata only \(no raw tables\)/);
  assert.doesNotMatch(previewBlockEnMatch[0], /for this turn|restores after send|\/ 1024 B|cohort-overview|duckdb-fp-9988aabb|mini-net-card|Pause for workspace/i);
  assert.match(stageContextDisabledEnHtml, /data-stage-context-state="disabled"/);
  assert.match(stageContextDisabledEnHtml, /Stage context off \(not attached to messages\)/);
  assert.match(stageContextDisabledEnHtml, /data-stage-context-restore=""[^>]*>Re-attach</);
  assert.doesNotMatch(stageContextDisabledEnHtml, /dismissed-turn|for this turn/i);

  // User turn bubble collapses Stage Context + Cited Reports cleanly without leaking raw tags into body
  assert.match(extendedStageActionsHtml, /data-session-msg-stage-context=""/);
  assert.match(extendedStageActionsHtml, /请切换到 S2 并聚焦 SUBJ-208/);
  assert.doesNotMatch(extendedStageActionsHtml, /\[当前工作区舞台上下文\]/);
  assert.doesNotMatch(extendedStageActionsHtml, /\[已引用工作区报表上下文\]/);

  // Extended Stage Action badges + Agent 已调参 badges on shared controls + blocked mutating action notice
  assert.match(extendedStageActionsHtml, /data-session-stage-action="switch_stage_view"[^>]*data-session-stage-chip-status="blocked"/);
  assert.match(extendedStageActionsHtml, /data-session-stage-action="set_shared_filters"[^>]*data-session-stage-chip-status="applied"/);
  assert.match(extendedStageActionsHtml, /data-session-stage-action="focus_entity"[^>]*data-session-stage-chip-status="applied"/);
  assert.match(extendedStageActionsHtml, /data-session-stage-chip-status="blocked"/);
  assert.match(extendedStageActionsHtml, /data-shared-filter-agent-badge="site"/);
  assert.match(extendedStageActionsHtml, /data-missing-mode-agent-badge=""/);
  assert.match(extendedStageActionsHtml, /data-focused-entity-agent-badge=""/);
  assert.match(extendedStageActionsHtml, /data-stage-fallback-notices=""/);

  // Both grid card and focused view wire IsolatedDomainPanel 5-event return bridge with sandbox="allow-scripts"
  assert.match(boundWithPackGridHtml, /data-isolated-return-bridge="stage-select,stage-cite,stage-send-canvas,stage-presentation,stage-export-image"/);
  assert.match(focusedIsolatedPanelHtml, /data-isolated-domain-panel="mini-net-card"/);
  assert.match(focusedIsolatedPanelHtml, /data-isolated-return-bridge="stage-select,stage-cite,stage-send-canvas,stage-presentation,stage-export-image"/);
  assert.match(focusedIsolatedPanelHtml, /sandbox="allow-scripts"/);

  // 10b. Stage Fullscreen (ADR-0039): top-bar Presentation button & Audience Export retired; clean fullscreen strip keeps iframe & chat draft mounted
  assert.match(boundWithPackGridHtml, /data-stage-fullscreen="off"/);
  assert.doesNotMatch(boundWithPackGridHtml, /data-stage-presentation|演示态|导出受众摘要/);
  assert.doesNotMatch(boundWithPackGridHtml, /data-stage-fullscreen-bar=""/);

  assert.match(fullscreenModeHtml, /class="wb-session-stage-shell is-stage-fullscreen"/);
  assert.match(fullscreenModeHtml, /data-stage-fullscreen="on"/);
  assert.match(fullscreenModeHtml, /class="wb-report-stage is-stage-fullscreen"/);
  assert.match(fullscreenModeHtml, /data-stage-fullscreen-bar=""/);
  assert.match(fullscreenModeHtml, /role="toolbar"/);
  assert.match(fullscreenModeHtml, /data-stage-fullscreen-title=""[^>]*>关联拓扑微面板</);
  assert.match(fullscreenModeHtml, /data-stage-fullscreen-exit=""[^>]*>退出全屏 \(Esc\)</);
  assert.doesNotMatch(fullscreenModeHtml, /data-stage-presentation|演示态|导出受众摘要|仅供展示参考/);
  assert.match(fullscreenModeHtml, /data-report-shared-filter-bar=""/);
  assert.match(fullscreenModeHtml, /data-shared-filter="site"/);
  assert.match(fullscreenModeHtml, /data-isolated-domain-panel="mini-net-card"/);
  assert.match(fullscreenModeHtml, /data-session-chat-pane=""/);
  assert.match(fullscreenModeHtml, /保留中的未发送草稿/);

  assert.match(fullscreenAppShellHtml, /class="wb-shell is-stage-fullscreen"/);
  assert.match(fullscreenAppShellHtml, /data-stage-fullscreen="on"/);
  assert.doesNotMatch(fullscreenAppShellHtml, /data-workbench-presentation/);

  // Empty stage does not render any retired presentation toggle button
  assert.doesNotMatch(emptyStageHtml, /data-stage-presentation-toggle/);

  const escCheck = harness.testFullscreenEscape();
  assert.equal(escCheck.plainEscapeExited, true);
  assert.equal(escCheck.plainEscapePrevented, true);
  assert.equal(escCheck.composingExited, false);
  assert.equal(escCheck.modifiedExited, false);
  assert.equal(escCheck.otherKeyExited, false);
  assert.equal(escCheck.openDetailsClosedOnly, true);
  assert.equal(escCheck.openDetailsExited, false);
  assert.equal(escCheck.openDialogTargetExited, false);
  assert.equal(escCheck.openDialogTargetPrevented, false);
  assert.equal(escCheck.openDialogPathExited, false);
  assert.equal(escCheck.openDialogShadowRootExited, false);
  assert.equal(escCheck.openDialogDocumentExited, false);

  // Pending draftPrompt from phytory:stage-cite NEVER silently overwrites existing user draft
  assert.match(nonOverwritingPrefillHtml, /用户正在编写的未发送草稿/);
  assert.match(nonOverwritingPrefillHtml, /data-composer-prefill-pending=""/);
  assert.match(nonOverwritingPrefillHtml, /data-composer-prefill-apply=""/);
  assert.match(nonOverwritingPrefillHtml, /data-composer-prefill-dismiss=""/);
  assert.match(nonOverwritingPrefillHtml, /来自微面板的建议追问草稿/);

  // splitUserCitedPrefix pure seam test
  const parsedPrompt = harness.testSplitUserPrompt();
  assert.ok(parsedPrompt.stageContext);
  assert.match(parsedPrompt.stageContext.view ?? '', /纵向队列总览/);
  assert.equal(parsedPrompt.citedCount, 1);
  assert.deepEqual(parsedPrompt.citedTitles, ['轨迹趋势']);
  assert.equal(parsedPrompt.body, '请解释该受试者拐点');

  // 11. Strict zero CopilotKit / A2UI / CopilotReadable brand strings in any rendered output
  for (const html of [
    boundWithPackGridHtml,
    boundNeutralGridHtml,
    unboundWorkspaceHtml,
    emptyStageHtml,
    focusedViewHtml,
    chatWithReceiptsAndApprovalHtml,
    isolatedPanelUnsafeUrlHtml,
    linkedNeutral12ColHtml,
    linkedStaleIndexHtml,
    composedViewStructuredBlocksHtml,
    stageContextPreviewHtml,
    stageContextDisabledHtml,
    stageContextPreviewEnHtml,
    stageContextDisabledEnHtml,
    stageContextRawViewIdPreviewHtml,
    extendedStageActionsHtml,
    focusedIsolatedPanelHtml,
    nonOverwritingPrefillHtml,
    fullscreenModeHtml,
    fullscreenAppShellHtml,
  ]) {
    assert.doesNotMatch(html, /CopilotKit|A2UI|OpenUI|CopilotReadable/i, 'rendered UI must never expose CopilotKit, A2UI, OpenUI, or CopilotReadable brand strings');
    assert.doesNotMatch(
      html,
      /工作区报表台|工作区预设视图|原预设卡片|通用底座视图|在宿主原会话中打开|报表台视角与分类|中栏报表台|Workspace Report Stage/i,
      'ADR-0037 (#276): legacy Workspace Report Stage / preset-view copy must not appear in Session Mode UI',
    );
  }
  assert.match(boundWithPackGridHtml, /aria-label="探索舞台"/);
  assert.match(boundWithPackGridHtml, /<span class="wb-report-stage-kicker">探索舞台<\/span>/);
  assert.match(emptyStageHtml, /探索舞台/);

  // 8. HostEnvironmentPort.catalog.loadSkills preserves workspaceSignals for slash filtering
  const sessionSkillsRes = await harness.testFetchSessionSkills();
  assert.deepEqual(sessionSkillsRes.workspaceSignals, ['git']);
  assert.equal(sessionSkillsRes.skills.length, 1);
});

test('ADR-0037 T1 (#276): Exploration Stage routing banner, Route A streaming, Route B skeleton, and right chat Stage Anchor Card collapse (single live source of truth)', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { WorkspaceReportStage } = await import('../session/WorkspaceReportStage.tsx');
  const { SessionChatPane } = await import('../session/SessionChatPane.tsx');
  const { SafeMarkdownView } = await import('../canvas/materials/SafeMarkdownView.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const renderLive = (element: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(element);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  const prevWb = useWorkbench.getState();
  const wsId = 'ws-adr0037-276';
  const sessionId = 'sess-adr0037-276';

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessionId,
    });
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();

    // 1. On-demand routing indicator: visible on edit/phytory_ui/artifact, silent on null (prose)
    useSessionStageStore.getState().seedStageState(wsId, {
      loadedOnce: true,
      activeRouting: {
        turnId: 'turn-1',
        sessionId,
        modality: 'phytory_ui',
        targetMode: 'edit',
        targetViewId: 'cohort-overview',
        targetTitle: '队列亚组总览',
        startedAt: Date.now(),
      },
    });
    const editRoutingHtml = renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );
    assert.match(editRoutingHtml, /data-stage-routing-indicator="phytory_ui"/);
    assert.match(editRoutingHtml, /正在更新：队列亚组总览/);

    useSessionStageStore.getState().setActiveTurnRouting(wsId, {
      turnId: 'turn-2',
      sessionId,
      modality: 'artifact',
      targetMode: 'new',
      startedAt: Date.now(),
    });
    const artRoutingHtml = renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );
    assert.match(artRoutingHtml, /data-stage-routing-indicator="artifact"/);
    assert.match(artRoutingHtml, /正在生成微应用…/);

    useSessionStageStore.getState().clearActiveTurnRouting(wsId);
    const silentRoutingHtml = renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );
    assert.doesNotMatch(silentRoutingHtml, /data-stage-routing-indicator=/);

    // 2. Route A streaming incremental rendering on Exploration Stage (closed nodes render + unresolved skeleton, zero error fallback)
    useSessionStageStore.getState().upsertGenerativeStageView(wsId, {
      viewId: 'cohort-stream',
      title: '流式亚组概览',
      code: 'm1 = Metric("样本量", 128, "例")\nroot = Stack([m1, pendingChild])\npendingChild = Callout("tip", "生成',
      sessionId,
      isStreaming: true,
      streamTurnId: 'turn-stream-a',
    });
    const routeAStreamHtml = renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );
    assert.match(routeAStreamHtml, /data-report-card-streaming="true"/);
    assert.match(routeAStreamHtml, /流式生成中…/);
    assert.match(routeAStreamHtml, /128/);
    assert.match(routeAStreamHtml, /data-gen-skeleton="pendingChild"/);
    assert.doesNotMatch(routeAStreamHtml, /data-report-block-fallback=/);

    // 3. Route B skeleton placeholder on Exploration Stage (zero premature iframe, hides empty placeholder)
    useSessionStageStore.getState().reset();
    useSessionStageStore.getState().seedStageState(wsId, { loadedOnce: true });
    useSessionStageStore.getState().upsertStreamingArtifactSkeleton(wsId, {
      turnId: 'turn-stream-b',
      sessionId,
      artifactId: 'vortex-sim',
      viewId: 'view-vortex-sim',
      title: '二维涡旋流场',
      mode: 'new',
    });
    const routeBSkelHtml = renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );
    assert.match(routeBSkelHtml, /data-stage-artifact-skeleton="vortex-sim"/);
    assert.match(routeBSkelHtml, /二维涡旋流场/);
    assert.doesNotMatch(routeBSkelHtml, /data-report-stage-placeholder=""/);
    assert.doesNotMatch(routeBSkelHtml, /<iframe\b/);

    // 4. Settled Session Mode chat collapses projected phytory-ui AND phytory-artifact into compact Stage Anchor Cards (ZERO second GenerativeSurface or iframe in chat!)
    useSessionStageStore.getState().reset();
    const settledResponse = [
      '已为您同步探索视图与微应用：',
      '',
      '```phytory-ui viewId=cohort-overview title="队列亚组总览"',
      'm1 = Metric("样本量", 256, "例")',
      'root = Stack([m1])',
      '```',
      '',
      '```phytory-artifact',
      JSON.stringify({
        artifactId: 'vortex-sim',
        viewId: 'view-vortex-sim',
        title: '二维涡旋流场',
        entry: 'index.html',
      }),
      '```',
    ].join('\n');
    const logText = [
      JSON.stringify({ type: 'session', id: sessionId, cwd: '/ws-276' }),
      JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: '生成队列总览和流场仿真' } }),
      JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: settledResponse }] } } }),
      JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } }),
    ].join('\n');
    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText,
    });

    const settledChatHtml = renderLive(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.match(settledChatHtml, /data-stage-anchor-card="cohort-overview"/);
    assert.match(settledChatHtml, /data-stage-anchor-kind="phytory-ui"/);
    assert.match(settledChatHtml, /队列亚组总览/);
    assert.match(settledChatHtml, /data-stage-anchor-card="view-vortex-sim"/);
    assert.match(settledChatHtml, /data-stage-anchor-kind="phytory-artifact"/);
    assert.match(settledChatHtml, /二维涡旋流场/);
    assert.doesNotMatch(settledChatHtml, /data-generative-surface=/, 'SessionChatPane must NOT render a second live GenerativeSurface');
    assert.doesNotMatch(settledChatHtml, /<iframe\b/, 'SessionChatPane must NOT render a second live iframe');

    // Clicking / invoking focusReport by artifactId or viewId resolves and focuses the exact stage card
    useSessionStageStore.getState().focusReport(wsId, 'vortex-sim');
    assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).focusedReportId, 'view-vortex-sim');
    useSessionStageStore.getState().focusReport(wsId, 'cohort-overview');
    assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).focusedReportId, 'cohort-overview');

    // 5. Streaming SessionChatPane ALSO renders compact streaming Stage Anchor Cards (zero live GenerativeSurface / iframe)
    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText,
      sending: true,
      streamText: '正在流式生成：\n```phytory-ui viewId=live-trend title="趋势分析"\nm = Metric("R2", 0.94)\nroot = Stack([m])',
      ingestStageEvents: false,
    });
    const streamingChatHtml = renderLive(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.match(streamingChatHtml, /data-stage-anchor-card="live-trend"/);
    assert.match(streamingChatHtml, /data-stage-anchor-status="streaming"/);
    assert.doesNotMatch(streamingChatHtml, /data-generative-surface=/);
    assert.doesNotMatch(streamingChatHtml, /<iframe\b/);

    // 6. Canvas Drawer SafeMarkdownView (no stageAnchor) still renders full interactive GenerativeSurface & GenerativeArtifactSurface
    const canvasDrawerHtml = renderLive(
      React.createElement(SafeMarkdownView, {
        text: settledResponse,
        generativeUi: {
          mode: 'interactive',
          isStreaming: false,
          host: {
            kind: 'canvas-node',
            nodeId: 'n-canvas-1',
            workspaceId: wsId,
            sessionId,
            containerSurface: 'drawer',
            locale: 'zh',
          },
        },
      }),
    );
    assert.match(canvasDrawerHtml, /data-generative-surface="ready"/);
    assert.match(canvasDrawerHtml, /data-generative-artifact-surface="vortex-sim"/);
    assert.doesNotMatch(canvasDrawerHtml, /data-stage-anchor-card=/);
  } finally {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});


test('ADR-0037 #276 regression: unnamed phytory-ui edit routed via turnUiHint.target.viewId stays collapsed to Stage Anchor Card during streaming and after settle', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SessionChatPane } = await import('../session/SessionChatPane.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const wsId = 'ws-276-edit-settle';
  const sessionId = 'sess-276-edit-settle';
  const prevWb = useWorkbench.getState();

  const renderLive = (el: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(el);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  try {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState({
      ...prevWb,
      locale: 'zh',
      route: 'session',
      readOnly: false,
      switchingProject: false,
      projectRecovery: null,
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessionId,
    });

    const turn0Response = [
      '已创建初始探索视图：',
      '',
      '```phytory-ui viewId=cohort-overview title="队列总览"',
      'm1 = Metric("样本量", 128, "例")',
      'root = Stack([m1])',
      '```',
    ].join('\n');
    const turn0Log = [
      JSON.stringify({ type: 'session', id: sessionId, cwd: '/ws-276-edit' }),
      JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: '生成队列总览' } }),
      JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: turn0Response }] } } }),
      JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } }),
    ].join('\n');
    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText: turn0Log,
    });

    // Phase 1: Turn 1 streams an UNNAMED phytory-ui edit targeted to `cohort-overview` via turnUiHint
    useSessionStageStore.getState().setActiveTurnRouting(wsId, {
      turnId: 'turn-edit-1',
      sessionId,
      modality: 'phytory_ui',
      targetMode: 'edit',
      targetViewId: 'cohort-overview',
      targetTitle: '队列总览',
      startedAt: Date.now(),
    });
    useSessionStageStore.getState().upsertGenerativeStageView(wsId, {
      viewId: 'cohort-overview',
      title: '队列总览',
      code: 'm1 = Metric("样本量", 256, "例")\nroot = Stack([m1])',
      sessionId,
      isStreaming: true,
      streamTurnId: 'turn-edit-1',
    });

    // 1a. Mid-stream with unclosed unnamed fence
    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText: turn0Log,
      sending: true,
      streamText: '正在按你的要求更新：\n```phytory-ui\nm1 = Metric("样本量", 256, "例")\nroot = Stack([m1])',
      ingestStageEvents: false,
    });
    const streamingOpenHtml = renderLive(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.doesNotMatch(streamingOpenHtml, /data-generative-surface=/, 'Streaming unnamed edit must collapse to Stage Anchor Card');
    assert.equal(
      (streamingOpenHtml.match(/data-stage-anchor-card="cohort-overview"/g) ?? []).length,
      2,
      'Both turn 0 and live streaming turn 1 edit must anchor to cohort-overview',
    );

    // 1b. Mid-stream after unnamed fence closes and trailing prose streams
    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText: turn0Log,
      sending: true,
      streamText: '已更新指标：\n```phytory-ui\nm1 = Metric("样本量", 256, "例")\nroot = Stack([m1])\n```\n样本量已刷新为 256。',
      ingestStageEvents: false,
    });
    const streamingClosedHtml = renderLive(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.doesNotMatch(streamingClosedHtml, /data-generative-surface=/, 'Closed unnamed fence during active streaming must not flicker to live GenerativeSurface');
    assert.equal((streamingClosedHtml.match(/data-stage-anchor-card="cohort-overview"/g) ?? []).length, 2);

    // Phase 2: Turn 1 settles (`ingestSessionLogEvents` with `turnUiEditViewId` + `clearActiveTurnStreaming`)
    const turn1Response = [
      '已更新指标：',
      '',
      '```phytory-ui',
      'm1 = Metric("样本量", 256, "例")',
      'root = Stack([m1])',
      '```',
      '',
      '样本量已刷新为 256。',
    ].join('\n');
    const settledTwoTurnLog = [
      turn0Log,
      JSON.stringify({ type: 'turn/start', seq: 5, data: { turn: 2 } }),
      JSON.stringify({ type: 'user/message', seq: 6, data: { id: 'u2', content: '把样本量更新成 256' } }),
      JSON.stringify({ type: 'assistant/message', seq: 7, data: { message: { id: 'a2', content: [{ type: 'text', text: turn1Response }] } } }),
      JSON.stringify({ type: 'turn/end', seq: 8, data: { turn: 2, reason: { kind: 'completed' } } }),
    ].join('\n');

    useSessionStageStore.getState().ingestSessionLogEvents(wsId, settledTwoTurnLog, {
      sessionId,
      includeTurnEndProjections: true,
      turnUiEditViewId: { turnIndex: 1, viewId: 'cohort-overview' },
    });
    useSessionStageStore.getState().clearActiveTurnStreaming(wsId, 'turn-edit-1');

    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText: settledTwoTurnLog,
      sending: false,
      streamText: '',
      ingestStageEvents: false,
    });

    const settledHtml = renderLive(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.doesNotMatch(
      settledHtml,
      /data-generative-surface=/,
      'Post-settle unnamed phytory-ui edit must NOT render a second live GenerativeSurface in chat',
    );
    assert.equal(
      (settledHtml.match(/data-stage-anchor-card="cohort-overview"/g) ?? []).length,
      2,
      'Settled unnamed edit turn must collapse to a Stage Anchor Card pointing to cohort-overview',
    );
    assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).cards.length, 1);

    // Subsequent log reload without turnUiEditViewId must keep the settled projection intact (no duplicate card or uncollapse)
    useSessionStageStore.getState().ingestSessionLogEvents(wsId, settledTwoTurnLog, {
      sessionId,
      includeTurnEndProjections: true,
    });
    assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).cards.length, 1);
  } finally {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});


test('ADR-0037 T2 (#277): unified "引用到对话" / "Cite in chat" copy across stage surfaces and structured target viewId chip above composer without mutating textarea', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ReportStageCard } = await import('../session/ReportStageCard.tsx');
  const { ReportFocusedView } = await import('../session/ReportFocusedView.tsx');
  const { GenerativeArtifactSurface } = await import('../components/generative/GenerativeArtifactSurface.tsx');
  const { SessionChatPane } = await import('../session/SessionChatPane.tsx');
  const { buildReportCitationChip, useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { resetSessionComposerDrafts } = await import('./session-draft-store.ts');
  const { useWorkbench } = await import('../store.ts');
  const { normalizeReportStageCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');

  const wsId = 'ws-277-ui';
  const sessionId = 'sess-277-ui';
  const prevWb = useWorkbench.getState();

  const renderLive = (el: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(el);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  try {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    resetSessionComposerDrafts();
    useWorkbench.setState({
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessionId,
      readOnly: false,
      switchingProject: false,
      projectRecovery: null,
    });

    const cardWide = normalizeReportStageCard({
      id: 'cohort-277',
      viewId: 'cohort-277',
      title: '队列亚组分析',
      kind: 'artifact',
      source: 'session_artifact',
      status: 'ready',
      span: 'wide',
      blocks: [
        {
          id: 'gen-277',
          kind: 'generative_layout',
          title: '队列亚组分析',
          payload: { code: 'm = Metric("样本", 96)\nroot = Stack([m])' },
        },
      ],
    });
    assert.ok(cardWide);
    const cardCompact = { ...cardWide, span: 'compact' as const };

    // 1. ReportStageCard (wide + compact, zh + en) unifies button copy to "引用到对话" / "Cite in chat"
    const stageWideZh = renderLive(
      React.createElement(ReportStageCard, {
        card: cardWide,
        pinned: false,
        cited: false,
        workspaceId: wsId,
        locale: 'zh',
        onFocus: () => {},
        onCite: () => {},
        onTogglePin: () => {},
        onRefresh: () => {},
        onSendToCanvas: () => {},
      } as any),
    );
    const stageCompactZh = renderLive(
      React.createElement(ReportStageCard, {
        card: cardCompact,
        pinned: false,
        cited: false,
        workspaceId: wsId,
        locale: 'zh',
        onFocus: () => {},
        onCite: () => {},
        onTogglePin: () => {},
        onRefresh: () => {},
        onSendToCanvas: () => {},
      } as any),
    );
    const stageCompactEn = renderLive(
      React.createElement(ReportStageCard, {
        card: cardCompact,
        pinned: false,
        cited: false,
        workspaceId: wsId,
        locale: 'en',
        onFocus: () => {},
        onCite: () => {},
        onTogglePin: () => {},
        onRefresh: () => {},
        onSendToCanvas: () => {},
      } as any),
    );
    assert.match(stageWideZh, /data-report-card-cite="cohort-277"[^>]*>引用到对话<\/button>/);
    assert.match(stageCompactZh, /data-report-card-cite="cohort-277"[^>]*>引用到对话<\/button>/);
    assert.match(stageCompactEn, /data-report-card-cite="cohort-277"[^>]*>Cite in chat<\/button>/);
    assert.doesNotMatch(stageWideZh, /引用到右侧|微调此视图/);

    // 2. ReportFocusedView unifies button copy to "引用到对话" / "Cite in chat"
    const focusedZh = renderLive(
      React.createElement(ReportFocusedView, {
        card: cardWide,
        pinned: false,
        cited: false,
        activeFilters: {},
        updatedByAgent: false,
        selectedRows: [],
        workspaceId: wsId,
        locale: 'zh',
        onBack: () => {},
        onTogglePin: () => {},
        onCite: () => {},
        onSendToCanvas: () => {},
        onRefresh: () => {},
        onApplyFilters: () => {},
        onToggleRow: () => {},
        onClearRows: () => {},
      } as any),
    );
    const focusedRowsZh = renderLive(
      React.createElement(ReportFocusedView, {
        card: cardWide,
        pinned: false,
        cited: false,
        activeFilters: {},
        updatedByAgent: false,
        selectedRows: [0, 1],
        workspaceId: wsId,
        locale: 'zh',
        onBack: () => {},
        onTogglePin: () => {},
        onCite: () => {},
        onSendToCanvas: () => {},
        onRefresh: () => {},
        onApplyFilters: () => {},
        onToggleRow: () => {},
        onClearRows: () => {},
      } as any),
    );
    assert.match(focusedZh, /data-report-focused-cite=""[^>]*>引用到对话<\/button>/);
    assert.match(focusedRowsZh, /data-report-focused-cite=""[^>]*>引用到对话（2 行）<\/button>/);
    assert.doesNotMatch(focusedZh, /引用到右侧追问|微调此视图/);

    // 3. GenerativeArtifactSurface unifies English + Chinese copy to "Cite in chat" / "引用到对话"
    const artifactEn = renderLive(
      React.createElement(GenerativeArtifactSurface, {
        artifactId: 'flow-277',
        workspaceId: wsId,
        viewId: 'view-flow-277',
        title: 'Flow Explorer',
        entry: 'index.html',
        locale: 'en',
        onCiteInChat: () => {},
      }),
    );
    const artifactZh = renderLive(
      React.createElement(GenerativeArtifactSurface, {
        artifactId: 'flow-277',
        workspaceId: wsId,
        viewId: 'view-flow-277',
        title: '流场探索器',
        entry: 'index.html',
        locale: 'zh',
        onCiteInChat: () => {},
      }),
    );
    assert.match(artifactEn, /data-artifact-cite-chat="flow-277"[^>]*>Cite in chat<\/button>/);
    assert.match(artifactZh, /data-artifact-cite-chat="flow-277"[^>]*>引用到对话<\/button>/);
    assert.doesNotMatch(artifactZh, /微调此视图/);

    // 4. SessionChatPane renders removable structured target viewId chip without polluting composer textarea
    useSessionStageStore.getState().citeReport(wsId, buildReportCitationChip(cardWide));
    const chatHtml = renderLive(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.match(chatHtml, /data-cited-report-chip="cohort-277"/);
    assert.match(chatHtml, /data-cited-view-id="cohort-277"/);
    assert.match(chatHtml, /data-cited-surface="phytory_ui"/);
    assert.match(chatHtml, /已引用视图：队列亚组分析/);
    assert.match(chatHtml, /data-remove-cited-report="cohort-277"/);
    assert.match(chatHtml, /<textarea[^>]*><\/textarea>/, 'citing a stage view must NEVER inject text into the composer textarea');
  } finally {
    resetSessionComposerDrafts();
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});


test('ADR-0037 T3 (#278): 3-action stage card, focused view, and micro-app header slimdown with unified overflow menu', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ReportStageCard } = await import('../session/ReportStageCard.tsx');
  const { ReportFocusedView } = await import('../session/ReportFocusedView.tsx');
  const { GenerativeArtifactSurface } = await import('../components/generative/GenerativeArtifactSurface.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { useWorkbench } = await import('../store.ts');

  const renderLive = (element: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(element);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  const countPrimaryActions = (html: string): string[] =>
    Array.from(html.matchAll(/data-stage-primary-action="([^"]+)"/g), (m) => m[1]);

  const extractOverflowMenuHtml = (html: string): string => {
    const idx = html.indexOf('data-stage-overflow-menu=');
    return idx >= 0 ? html.slice(idx) : '';
  };

  const prevWb = useWorkbench.getState();
  const wsId = 'ws-adr0037-278';
  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: 'sess-278',
    });
    useSessionStageStore.getState().reset();

    const routeACard = {
      id: 'cohort-overview',
      viewId: 'cohort-overview',
      kind: 'saved_view' as const,
      title: '队列亚组总览',
      badge: '已保存视图',
      source: 'workspace_view' as const,
      span: 'wide' as const,
      status: 'ready' as const,
      pinned: false,
      stale: false,
      blocks: [
        {
          id: 'gen-1',
          kind: 'generative_layout' as const,
          payload: { code: 'm = Metric("样本量", 128)\nroot = Stack([m])' },
        },
      ],
    };

    const versionMeta = {
      viewId: 'cohort-overview',
      versionNumber: 2,
      totalVersions: 3,
      canUndo: true,
      canRedo: true,
      isSaved: false,
      hasSavedBefore: false,
      saving: false,
      saveError: null,
    };

    // 1. ReportStageCard (wide span): unified 3-action header, zero split footer bar, no unrequested Export Brief
    const stageCardHtml = renderLive(
      React.createElement(ReportStageCard, {
        card: routeACard,
        pinned: false,
        cited: false,
        workspaceId: wsId,
        locale: 'zh',
        viewVersionMeta: versionMeta,
        onUndoViewRevision: () => {},
        onRedoViewRevision: () => {},
        onEnterFullscreen: () => {},
        onFocus: () => {},
        onCite: () => {},
        onTogglePin: () => {},
        onRefresh: () => {},
        onSendToCanvas: () => {},
      }),
    );
    assert.deepEqual(countPrimaryActions(stageCardHtml), ['cite', 'focus', 'more']);
    assert.doesNotMatch(stageCardHtml, /wb-report-stage-card-foot/, 'ReportStageCard must unify actions into single-layer header without split Band 4 footer');
    assert.match(stageCardHtml, /data-report-card-cite="cohort-overview"[^>]*>引用到对话<\/button>/);
    assert.match(stageCardHtml, /data-report-card-focus="cohort-overview"[^>]*>聚焦展开<\/button>/);
    assert.match(stageCardHtml, /data-report-card-more="cohort-overview"[^>]*>更多 ⋯<\/button>/);
    const stageOverflow = extractOverflowMenuHtml(stageCardHtml);
    assert.match(stageOverflow, /data-report-card-pin="cohort-overview"[^>]*>置顶到探索舞台<\/button>/);
    assert.doesNotMatch(stageOverflow, /data-report-save-view=|保存为工作区视图/);
    assert.match(stageOverflow, /data-report-card-send-canvas="cohort-overview"[^>]*>发送到画布<\/button>/);
    assert.match(stageOverflow, /data-report-view-undo="cohort-overview"[^>]*>回退上一版<\/button>/);
    assert.match(stageOverflow, /data-report-view-redo="cohort-overview"/);
    assert.match(stageOverflow, /data-report-card-fullscreen="cohort-overview"[^>]*>全屏查看<\/button>/);
    assert.doesNotMatch(stageOverflow, /data-report-card-presentation|进入演示态|data-report-card-export-brief|导出受众摘要/);

    // 2. ReportFocusedView (Route A): single left breadcrumb Back (no duplicate right overview button), Fullscreen View in overflow menu (no Audience Export)
    const focusedHtml = renderLive(
      React.createElement(ReportFocusedView, {
        card: routeACard,
        pinned: false,
        cited: false,
        activeFilters: {},
        selectedRows: [],
        workspaceId: wsId,
        locale: 'zh',
        viewVersionMeta: versionMeta,
        onUndoViewRevision: () => {},
        onRedoViewRevision: () => {},
        onEnterFullscreen: () => {},
        onBack: () => {},
        onTogglePin: () => {},
        onCite: () => {},
        onSendToCanvas: () => {},
        onRefresh: () => {},
        onToggleRow: () => {},
        onClearRows: () => {},
      }),
    );
    assert.match(focusedHtml, /data-report-focused-back=""/);
    assert.doesNotMatch(focusedHtml, /data-report-focused-overview=/, 'ReportFocusedView must not render a duplicate second 返回总览 button');
    assert.deepEqual(countPrimaryActions(focusedHtml), ['cite', 'more']);
    assert.match(focusedHtml, /data-report-focused-cite=""[^>]*>引用到对话<\/button>/);
    assert.match(focusedHtml, /data-report-focused-more="cohort-overview"[^>]*>更多 ⋯<\/button>/);
    const focusedOverflow = extractOverflowMenuHtml(focusedHtml);
    assert.match(focusedOverflow, /data-report-focused-pin=""[^>]*>置顶到探索舞台<\/button>/);
    assert.doesNotMatch(focusedOverflow, /data-report-save-view=|data-artifact-save-view=|保存为工作区视图/);
    assert.match(focusedOverflow, /data-report-focused-send-canvas=""[^>]*>发送到画布<\/button>/);
    assert.match(focusedOverflow, /data-report-view-undo="cohort-overview"[^>]*>回退上一版<\/button>/);
    assert.match(focusedOverflow, /data-report-focused-fullscreen=""[^>]*>全屏查看<\/button>/);
    assert.doesNotMatch(focusedOverflow, /data-report-focused-presentation|进入演示态|data-report-focused-audience-export|导出受众摘要/);

    // 2b. WorkspaceReportStage wires Fullscreen View into ReportFocusedView overflow menu cleanly
    const { WorkspaceReportStage } = await import('../session/WorkspaceReportStage.tsx');
    useSessionStageStore.getState().seedCards(wsId, [routeACard]);
    useSessionStageStore.getState().focusReport(wsId, routeACard.id);
    const liveFocusedStageHtml = renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );
    assert.match(liveFocusedStageHtml, /data-report-focused-fullscreen=""[^>]*>全屏查看<\/button>/);
    assert.doesNotMatch(liveFocusedStageHtml, /data-report-focused-presentation|进入演示态|data-audience-export-dialog|data-report-focused-overview=/);

    // 3. GenerativeArtifactSurface: slimmed to 3 primary actions + unified overflow menu with Fullscreen View
    const artifactHtml = renderLive(
      React.createElement(GenerativeArtifactSurface, {
        artifactId: 'vortex-sim',
        scopeId: wsId,
        workspaceId: wsId,
        viewId: 'view-vortex-sim',
        title: '二维涡旋流场',
        entry: 'index.html',
        revision: 2,
        locale: 'zh',
        onCiteInChat: () => {},
        onFocusExpand: () => {},
        onPinToStage: () => {},
        onSendToCanvas: () => {},
        onToggleFullscreen: () => {},
      }),
    );
    assert.deepEqual(countPrimaryActions(artifactHtml), ['cite', 'focus', 'more']);
    assert.match(artifactHtml, /data-artifact-cite-chat="vortex-sim"[^>]*>引用到对话<\/button>/);
    assert.match(artifactHtml, /data-artifact-focus-expand="vortex-sim"[^>]*>聚焦展开<\/button>/);
    assert.match(artifactHtml, /data-artifact-more="vortex-sim"[^>]*>更多 ⋯<\/button>/);
    const artifactOverflow = extractOverflowMenuHtml(artifactHtml);
    assert.match(artifactOverflow, /data-artifact-pin-stage="vortex-sim"[^>]*>置顶到探索舞台<\/button>/);
    assert.doesNotMatch(artifactOverflow, /data-artifact-save-view=|保存为工作区视图/);
    assert.match(artifactOverflow, /data-artifact-send-canvas="vortex-sim"[^>]*>发送到画布<\/button>/);
    assert.match(artifactOverflow, /data-artifact-rollback="vortex-sim"[^>]*>回退上一版<\/button>/);
    assert.match(artifactOverflow, /data-artifact-view-source="vortex-sim"[^>]*>查看源码<\/button>/);
    assert.match(artifactOverflow, /data-artifact-fullscreen="vortex-sim"[^>]*>全屏查看<\/button>/);
    assert.doesNotMatch(artifactOverflow, /data-artifact-presentation|进入演示态|data-artifact-export-brief|导出受众摘要/);
  } finally {
    useSessionStageStore.getState().reset();
    useWorkbench.setState(prevWb);
  }
});


test('ADR-0037 T3 (#278): 3-in-1 blank Session empty state with clickable exploration starters and writeBlocked gating', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SessionModeRoute } = await import('../session/SessionModeRoute.tsx');
  const {
    STAGE_EXPLORATION_STARTERS,
    triggerStageStarterPrompt,
  } = await import('../session/WorkspaceReportStage.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const renderLive = (element: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(element);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  const prevWb = useWorkbench.getState();
  try {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();

    // 1. Blank ungrouped session: unified empty exploration card with clickable starters and zero retired "Viewing all workspaces" banner (ADR-0038 Clause 5)
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh',
      sessionModeWorkspaceId: null,
      sessionModeSessionId: null,
    });
    const blankUnboundHtml = renderLive(React.createElement(SessionModeRoute));
    assert.equal((blankUnboundHtml.match(/data-report-stage-placeholder=""/g) ?? []).length, 1);
    assert.doesNotMatch(blankUnboundHtml, /data-session-chat-empty=/, 'redundant chat empty box must be removed');
    assert.doesNotMatch(blankUnboundHtml, /class="wb-report-stage-unbound\b/);
    assert.doesNotMatch(blankUnboundHtml, /data-session-unbound-banner=""/);
    assert.doesNotMatch(blankUnboundHtml, /当前为全部工作区视角|Viewing all workspaces/);
    assert.match(blankUnboundHtml, /data-stage-starter-prompts=""/);
    const starterMatches = blankUnboundHtml.match(/data-stage-starter-prompt="[^"]+"/g) ?? [];
    assert.ok(starterMatches.length >= 3, 'unified empty state must expose clickable generative exploration starter chips');

    // 2. Blank bound writable session: clickable starters enabled, no unbound inline row
    useWorkbench.setState({ sessionModeWorkspaceId: 'ws-empty-278', sessionModeSessionId: 'sess-empty-278' });
    const blankBoundHtml = renderLive(React.createElement(SessionModeRoute));
    assert.equal((blankBoundHtml.match(/data-report-stage-placeholder=""/g) ?? []).length, 1);
    assert.doesNotMatch(blankBoundHtml, /data-session-unbound-banner=/);
    assert.doesNotMatch(blankBoundHtml, /data-session-chat-empty=/);
    assert.doesNotMatch(blankBoundHtml, /data-stage-starter-prompt="[^"]+"[^>]*disabled/);

    // 3. Background canvas write lock (e.g., ungroupedReadOnly / readOnly canvas) does NOT block Session Mode starter prompts (ADR-0039 F4)
    useWorkbench.setState({ readOnly: true });
    const withBackgroundCanvasReadOnlyHtml = renderLive(React.createElement(SessionModeRoute));
    assert.doesNotMatch(withBackgroundCanvasReadOnlyHtml, /data-stage-starter-prompt="[^"]+"[^>]*disabled/);
    assert.doesNotMatch(withBackgroundCanvasReadOnlyHtml, /data-report-stage-tab=/, 'plain workspace renders zero category tabs');
    assert.doesNotMatch(withBackgroundCanvasReadOnlyHtml, /已保存视图|会话产物/);

    const blockedResult = triggerStageStarterPrompt({
      workspaceId: 'ws-empty-278',
      prompt: STAGE_EXPLORATION_STARTERS[0].prompt.zh,
      writeBlocked: true,
    });
    assert.equal(blockedResult, false);
    assert.equal(useSessionStageStore.getState().getWorkspaceSlice('ws-empty-278').composerPrefillDraft, null);

    // 4. Writable starter click populates composerPrefillDraft and notifies onExpandChat callback
    let expanded = false;
    const applied = triggerStageStarterPrompt({
      workspaceId: 'ws-empty-278',
      prompt: STAGE_EXPLORATION_STARTERS[0].prompt.zh,
      writeBlocked: false,
      onApplied: () => { expanded = true; },
    });
    assert.equal(applied, true);
    assert.equal(expanded, true);
    assert.equal(
      useSessionStageStore.getState().getWorkspaceSlice('ws-empty-278').composerPrefillDraft?.text,
      STAGE_EXPLORATION_STARTERS[0].prompt.zh,
    );
  } finally {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});

test('ADR-0039 (#304): explicit stage.json stageViews render custom tabs only, ungrouped read-only canvas leaves starters enabled, and Stage Context chip omits missing-code/category noise', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SessionModeRoute } = await import('../session/SessionModeRoute.tsx');
  const { WorkspaceReportStage } = await import('../session/WorkspaceReportStage.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const renderLive = (element: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(element);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  const prevWb = useWorkbench.getState();
  try {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();

    // 1. Background canvas is ungrouped read-only legacy canvas -> Session starter prompts remain clickable
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      ungroupedReadOnly: true,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh',
      sessionModeWorkspaceId: 'ws-active-304',
      sessionModeSessionId: 'sess-active-304',
    });
    const ungroupedCanvasHtml = renderLive(React.createElement(SessionModeRoute));
    assert.doesNotMatch(ungroupedCanvasHtml, /data-stage-starter-prompt="[^"]+"[^>]*disabled/);
    assert.doesNotMatch(ungroupedCanvasHtml, /role="tablist"|data-report-stage-tab=/);

    // 2. Plain workspace with a live card and NO variable dictionary / missing codes -> Stage Context chip omits 排除缺失码 & category noise
    useSessionStageStore.getState().seedCards('ws-active-304', [{
      id: 'live-card-304',
      viewId: 'live-card-304',
      kind: 'artifact',
      title: '实时统计图',
      badge: '生成式探索块',
      source: 'session_artifact',
      status: 'ready',
      pinned: false,
      stale: false,
      blocks: [{ id: 'b1', kind: 'summary', markdown: '无字典普通工作区' }],
    }]);
    const plainCardSessionHtml = renderLive(React.createElement(SessionModeRoute));
    const chipMatch = plainCardSessionHtml.match(/data-stage-context-chip=""[\s\S]*?<\/div>\s*<\/div>/);
    assert.ok(chipMatch, 'Stage Context chip should mount when a live card is active');
    assert.doesNotMatch(chipMatch[0], /排除缺失码|含缺失码|Exclude missing|Missing excl\.|总览|已保存视图|会话产物/);

    // 3. Explicit `.phytory/reports/stage.json` stageViews -> renders custom stageViews tablist with roving tabIndex, still zero base category tabs
    useSessionStageStore.getState().seedStageState('ws-active-304', {
      stageViews: [
        { id: 'cohort-main', title: '队列主视角', sharedFilters: [], readOnly: true },
        { id: 'cohort-detail', title: '明细钻取', sharedFilters: [], readOnly: true },
      ],
      activeStageViewId: 'cohort-main',
    });
    const customViewStageHtml = renderLive(
      React.createElement(WorkspaceReportStage, {
        workspaceId: 'ws-active-304',
        sessionId: 'sess-active-304',
        locale: 'zh',
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
        onBindWorkspace: () => {},
      }),
    );
    assert.match(customViewStageHtml, /role="tablist"/);
    assert.match(customViewStageHtml, /role="tab"[^>]*aria-selected="true"[^>]*tabindex="0"[^>]*data-report-stage-view-tab="cohort-main"/);
    assert.match(customViewStageHtml, /role="tab"[^>]*aria-selected="false"[^>]*tabindex="-1"[^>]*data-report-stage-view-tab="cohort-detail"/);
    assert.doesNotMatch(customViewStageHtml, /data-report-stage-tab=/);
    assert.doesNotMatch(customViewStageHtml, /已保存视图|会话产物/);
  } finally {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});

test('ADR-0037 T3 (#278): resizable stage/chat splitter clamping & persistence, normal-mode chat collapse independent of presentation mode, and single-row narrow stage bar', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { readFileSync } = await import('node:fs');
  const {
    SESSION_CHAT_COLLAPSED_STORAGE_KEY,
    SESSION_CHAT_WIDTH_STORAGE_KEY,
    SESSION_SPLITTER_WIDTH,
    clampSessionChatWidth,
    computeSessionChatWidthBounds,
    readPersistedSessionChatCollapsed,
    readPersistedSessionChatWidth,
    resolveSessionSplitterKeyWidth,
    writePersistedSessionChatCollapsed,
    writePersistedSessionChatWidth,
  } = await import('./session-pane-layout.ts');
  const { SessionModeRoute } = await import('../session/SessionModeRoute.tsx');
  const { workbenchPanelCoordinator } = await import('./isolated-panel-coordinator.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const renderLive = (element: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(element);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  // 1. Clamping guarantees Exploration Stage stays noticeably wider than Chat Pane at both 1440x900 and 1024x768
  for (const shellWidth of [1180, 972, 760]) {
    const bounds = computeSessionChatWidthBounds(shellWidth);
    assert.ok(bounds.defaultChatWidth >= bounds.minChatWidth);
    assert.ok(bounds.defaultChatWidth <= bounds.maxChatWidth);
    const maxStageWidth = shellWidth - SESSION_SPLITTER_WIDTH - bounds.maxChatWidth;
    assert.ok(
      maxStageWidth > bounds.maxChatWidth,
      `at shellWidth=${shellWidth}, stage (${maxStageWidth}px) must remain wider than max chat (${bounds.maxChatWidth}px)`,
    );
    assert.equal(clampSessionChatWidth(9999, shellWidth), bounds.maxChatWidth);
    assert.equal(clampSessionChatWidth(50, shellWidth), bounds.minChatWidth);
  }

  // 2. Keyboard resizing (ArrowLeft widens chat, ArrowRight narrows chat, Home/End clamp, Enter resets)
  const narrowBounds = computeSessionChatWidthBounds(972);
  const widened = resolveSessionSplitterKeyWidth('ArrowLeft', 340, 972);
  assert.ok(widened !== null && widened > 340 && widened <= narrowBounds.maxChatWidth);
  const narrowed = resolveSessionSplitterKeyWidth('ArrowRight', 340, 972);
  assert.ok(narrowed !== null && narrowed < 340 && narrowed >= narrowBounds.minChatWidth);
  assert.equal(resolveSessionSplitterKeyWidth('Home', 340, 972), narrowBounds.minChatWidth);
  assert.equal(resolveSessionSplitterKeyWidth('End', 340, 972), narrowBounds.maxChatWidth);
  assert.equal(resolveSessionSplitterKeyWidth('Enter', 420, 972), narrowBounds.defaultChatWidth);
  assert.equal(resolveSessionSplitterKeyWidth('Tab', 340, 972), null);

  // 3. localStorage persistence helpers for width and normal-mode collapse
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
  };
  assert.equal(readPersistedSessionChatWidth(mockStorage), null);
  assert.equal(readPersistedSessionChatCollapsed(mockStorage), false);
  writePersistedSessionChatWidth(412, mockStorage);
  writePersistedSessionChatCollapsed(true, mockStorage);
  assert.equal(backing.get(SESSION_CHAT_WIDTH_STORAGE_KEY), '412');
  assert.equal(backing.get(SESSION_CHAT_COLLAPSED_STORAGE_KEY), 'true');
  assert.equal(readPersistedSessionChatWidth(mockStorage), 412);
  assert.equal(readPersistedSessionChatCollapsed(mockStorage), true);

  // 4. Rendered SessionModeRoute: expanded normal mode exposes separator + chat collapse toggle; collapsed normal mode hides separator & shows stage expand button (independent of fullscreen)
  const prevWb = useWorkbench.getState();
  const wsId = 'ws-layout-278';
  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: 'sess-layout-278',
    });
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    workbenchPanelCoordinator.exitStageFullscreen({ restoreFocus: false });

    const expandedHtml = renderLive(
      React.createElement(SessionModeRoute, { initialChatCollapsed: false, initialChatWidth: 360 }),
    );
    assert.match(expandedHtml, /data-session-chat-collapsed="false"/);
    assert.match(expandedHtml, /data-stage-fullscreen="off"/);
    assert.match(expandedHtml, /role="separator"[^>]*aria-orientation="vertical"[^>]*data-session-pane-splitter=""|data-session-pane-splitter=""/);
    assert.match(expandedHtml, /role="separator"/);
    assert.match(expandedHtml, /aria-orientation="vertical"/);
    assert.match(expandedHtml, /data-session-chat-collapse=""/);
    assert.doesNotMatch(expandedHtml, /data-session-chat-expand=""/);

    const collapsedNormalHtml = renderLive(
      React.createElement(SessionModeRoute, { initialChatCollapsed: true, initialChatWidth: 360 }),
    );
    assert.match(collapsedNormalHtml, /data-session-chat-collapsed="true"/);
    assert.match(collapsedNormalHtml, /data-stage-fullscreen="off"/);
    assert.match(collapsedNormalHtml, /is-chat-collapsed/);
    assert.doesNotMatch(collapsedNormalHtml, /data-session-pane-splitter=""/);
    assert.match(collapsedNormalHtml, /data-session-chat-expand=""/);

    // 5. CSS guardrails: single-row stage top bar (zero flex-wrap) and stage-wider-than-chat max-width cap
    const cssText = readFileSync(new URL('../styles/workbench.css', import.meta.url), 'utf8');
    const stageBarRule = cssText.match(/\.wb-report-stage-bar\s*\{([^}]*)\}/)?.[1] ?? '';
    assert.match(stageBarRule, /flex-nowrap/, '.wb-report-stage-bar must stay single-row (flex-nowrap)');
    assert.doesNotMatch(stageBarRule, /flex-wrap/, '.wb-report-stage-bar must not wrap orphaned buttons');
    assert.match(cssText, /\.wb-session-pane-splitter\b/, 'workbench.css must style .wb-session-pane-splitter');
    assert.match(cssText, /\.wb-session-stage-shell\.is-chat-collapsed\s*>\s*\.wb-session-chat-pane/, 'workbench.css must collapse chat pane in normal mode');
    assert.match(cssText, /max-width:\s*min\(560px,\s*44%\)/, 'chat pane max-width must ensure Exploration Stage stays wider than Chat Pane');
  } finally {
    workbenchPanelCoordinator.exitStageFullscreen({ restoreFocus: false });
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});


test('ADR-0037 (#276 regression): invalid settled phytory-ui fence with viewId does not collapse into a ghost Stage Anchor Card when absent from Exploration Stage', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SessionChatPane } = await import('../session/SessionChatPane.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const prevWb = useWorkbench.getState();
  const wsId = 'ws-ghost-anchor';
  const sessId = 'sess-ghost-anchor';
  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      locale: 'zh',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessId,
    });
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();

    const invalidSettledTurn = [
      '这是尝试生成的探索块：',
      '```phytory-ui viewId=broken-view title="损坏的视图"',
      'bad = UnknownWidget("nope")',
      '```',
    ].join('\n');

    const logText = [
      JSON.stringify({ type: 'session', id: sessId, cwd: '/ws-ghost-anchor' }),
      JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: '生成一个探索视图' } }),
      JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: invalidSettledTurn }] } } }),
      JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } }),
    ].join('\n');
    sessionTurnRegistry.seedSessionSnapshot(sessId, {
      workspaceId: wsId,
      logText,
    });

    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      const html = renderToStaticMarkup(
        React.createElement(SessionChatPane, {
          workspaceId: wsId,
          sessionId: sessId,
          locale: 'zh',
          onSelectSession: () => {},
          onSendTurnToCanvas: () => {},
        }),
      );
      assert.doesNotMatch(
        html,
        /data-stage-anchor-card="broken-view"/,
        'invalid settled phytory-ui absent from stage must not show a fake "Ready on Stage" Stage Anchor Card',
      );
      assert.match(
        html,
        /wb-gen-fallback|UnknownWidget/,
        'invalid settled phytory-ui must fall back transparently to validation error/raw source instead of hiding behind a dead anchor',
      );
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  } finally {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});


test('Issue #280 regression: Session Mode secondary composer row shrinks and truncates long ExecutionChannelPicker labels without clipping Send/Stop button', async () => {
  const { readFileSync } = await import('node:fs');
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SessionChatPane } = await import('../session/SessionChatPane.tsx');
  const { ExecutionChannelPicker } = await import('../canvas/ExecutionChannelPicker.tsx');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { recordModelOutcome, clearModelHealthForTests } = await import('./dsh-model-health.ts');
  const { useWorkbench } = await import('../store.ts');

  const longModelName = 'Qwen3.8 Flash Next · Dual Spark · DevNAS';
  const longModelId = `devnas::${longModelName}`;

  // 1. Rendered SessionChatPane secondary row preserves full DOM label inside truncatable trigger + non-shrinking Send button
  const prevWb = useWorkbench.getState();
  const wsId = 'ws-narrow-composer-280';
  const sessId = 'sess-narrow-composer-280';
  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      locale: 'zh',
      agentModel: longModelId,
      agentReasoningEffort: '',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessId,
    });
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();

    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      const paneHtml = renderToStaticMarkup(
        React.createElement(SessionChatPane, {
          workspaceId: wsId,
          sessionId: sessId,
          locale: 'zh',
          onSelectSession: () => {},
          onSendTurnToCanvas: () => {},
        }),
      );
      const secondaryMatch = paneHtml.match(
        /<div class="wb-session-composer-row wb-session-composer-row--secondary" data-session-composer-row="secondary">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/,
      );
      assert.ok(secondaryMatch, 'SessionChatPane must render .wb-session-composer-row--secondary');
      const secondaryHtml = secondaryMatch[1];
      assert.match(secondaryHtml, /class="wb-channel-picker\b/);
      assert.match(secondaryHtml, /class="wb-channel-trigger"/);
      assert.match(secondaryHtml, /class="wb-channel-trigger-label"[^>]*>[^<]*Qwen3\.8 Flash Next · Dual Spark · DevNAS/);
      assert.match(secondaryHtml, /class="[^"]*\bwb-channel-trigger-chevron\b/);
      assert.match(secondaryHtml, /class="wb-session-send-btn wb-session-send-btn--end"[^>]*data-session-chat-send=""/);

      // ExecutionChannelPicker with health dot + long catalog model name preserves dot, full label text, tooltip, and chevron
      recordModelOutcome(longModelId, { status: 'rate_limited', reason: '429' });
      const pickerWithHealthHtml = renderToStaticMarkup(
        React.createElement(ExecutionChannelPicker, {
          catalog: {
            models: [
              { id: longModelId, name: longModelName, provider: 'devnas', providerName: 'DevNAS' },
            ],
            defaultSelection: null,
          },
          modelId: longModelId,
          reasoningEffort: '',
          locale: 'zh',
          onSelectModel: () => {},
          onSelectReasoningEffort: () => {},
        }),
      );
      assert.match(pickerWithHealthHtml, /wb-channel-health-dot is-rate-limited/);
      assert.match(pickerWithHealthHtml, /class="wb-channel-trigger-label">Qwen3\.8 Flash Next · Dual Spark<\/span>/);
      assert.match(pickerWithHealthHtml, /data-tooltip="Qwen3\.8 Flash Next · Dual Spark · DevNAS · 429"/);
      assert.match(pickerWithHealthHtml, /wb-channel-trigger-chevron/);
    } finally {
      clearModelHealthForTests();
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  } finally {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }

  // 2. CSS flex containment & truncation guardrails (Session Mode narrow widths <= 340px down to 280px min pane)
  const cssText = readFileSync(new URL('../styles/workbench.css', import.meta.url), 'utf8');

  const footRule = cssText.match(/\.wb-session-chat-foot\s*\{([^}]*)\}/)?.[1] ?? '';
  const boxRule = cssText.match(/\.wb-session-composer-box\s*\{([^}]*)\}/)?.[1] ?? '';
  const toolbarRule = cssText.match(/\.wb-session-composer-toolbar\s*\{([^}]*)\}/)?.[1] ?? '';
  const rowRule = cssText.match(/\.wb-session-composer-row\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(footRule, /\bmin-w-0\b/, '.wb-session-chat-foot must allow shrinking with min-w-0');
  assert.match(boxRule, /\bmin-w-0\b/, '.wb-session-composer-box must allow shrinking with min-w-0');
  assert.match(toolbarRule, /\bmin-w-0\b/, '.wb-session-composer-toolbar must allow shrinking with min-w-0');
  assert.match(rowRule, /\bmin-w-0\b/, '.wb-session-composer-row must allow shrinking with min-w-0');
  assert.match(rowRule, /\bflex-nowrap\b/, '.wb-session-composer-row must stay single-row flex-nowrap');

  const secondaryPickerRule = cssText.match(
    /\.wb-session-composer-row--secondary\s+\.wb-channel-picker\s*\{([^}]*)\}/,
  )?.[1] ?? '';
  assert.match(secondaryPickerRule, /flex:\s*0\s+1\s+auto;/, 'Session composer channel picker must yield space via flex: 0 1 auto');
  assert.match(secondaryPickerRule, /min-width:\s*0;/, 'Session composer channel picker must set min-width: 0');
  assert.match(secondaryPickerRule, /max-width:\s*290px;/, 'Session composer channel picker must preserve 290px upper cap');

  const secondaryTriggerRule = cssText.match(
    /\.wb-session-composer-row--secondary\s+\.wb-channel-trigger\s*\{([^}]*)\}/,
  )?.[1] ?? '';
  assert.match(secondaryTriggerRule, /flex:\s*0\s+1\s+auto;/, 'Session composer channel trigger must yield space via flex: 0 1 auto');
  assert.match(secondaryTriggerRule, /min-width:\s*0;/, 'Session composer channel trigger must set min-width: 0');
  assert.match(secondaryTriggerRule, /max-width:\s*100%;/, 'Session composer channel trigger must cap to 100% of its shrunk picker wrapper');

  const labelRule = cssText.match(/\.wb-channel-trigger-label\s*\{([^}]*)\}/)?.[1] ?? '';
  const chevronRule = cssText.match(/\.wb-channel-trigger-chevron\s*\{([^}]*)\}/)?.[1] ?? '';
  const healthDotRule = cssText.match(/\.wb-channel-health-dot\s*\{([^}]*)\}/)?.[1] ?? '';
  const sendBtnRule = cssText.match(/\.wb-session-send-btn\s*\{([^}]*)\}/)?.[1] ?? '';
  const sendBtnEndRule = cssText.match(/\.wb-session-send-btn--end\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(labelRule, /\bmin-w-0\b/, '.wb-channel-trigger-label must keep min-w-0');
  assert.match(labelRule, /\btruncate\b/, '.wb-channel-trigger-label must keep single-line ellipsis truncation');
  assert.match(chevronRule, /\bshrink-0\b/, '.wb-channel-trigger-chevron must never shrink');
  assert.match(healthDotRule, /\bshrink-0\b/, '.wb-channel-health-dot must never shrink');
  assert.match(sendBtnRule, /\bshrink-0\b/, '.wb-session-send-btn must never shrink');
  assert.match(sendBtnRule, /\bwhitespace-nowrap\b/, '.wb-session-send-btn must stay single-line');
  assert.match(sendBtnEndRule, /margin-left:\s*auto;/, '.wb-session-send-btn--end must remain right-aligned');

  // 3. Base Canvas toolbar picker defaults remain intact
  const basePickerRule = cssText.match(/(?:^|\n)\s*\.wb-channel-picker\s*\{([^}]*)\}/)?.[1] ?? '';
  const baseTriggerRule = cssText.match(/(?:^|\n)\s*\.wb-channel-trigger\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(basePickerRule, /\bshrink-0\b/, 'base .wb-channel-picker must preserve shrink-0 for Canvas toolbar');
  assert.match(baseTriggerRule, /max-w-\[290px\]/, 'base .wb-channel-trigger must preserve max-w-[290px] for Canvas toolbar');
});

test('ADR-0039 (#305): SessionChatPane decouples composing/sending from inactive canvas ungroupedReadOnly while keeping Send to Canvas and global readOnly locked', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SessionChatPane } = await import('../session/SessionChatPane.tsx');
  const { getSessionComposerDraft, setSessionComposerDraft } = await import('./session-draft-store.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const renderLive = (element: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const stageInit = useSessionStageStore.getInitialState();
    const prevWbInit = { ...wbInit };
    const prevStageInit = { ...stageInit };
    Object.assign(wbInit, useWorkbench.getState());
    Object.assign(stageInit, useSessionStageStore.getState());
    try {
      return renderToStaticMarkup(element);
    } finally {
      Object.assign(wbInit, prevWbInit);
      Object.assign(stageInit, prevStageInit);
    }
  };

  const wsId = 'ws-ungrouped-305';
  const sessId = 'sess-ungrouped-305';
  const prevWb = useWorkbench.getState();
  const prevDraft = getSessionComposerDraft(wsId, sessId);
  try {
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    sessionTurnRegistry.seedSessionSnapshot(sessId, {
      workspaceId: wsId,
      logText: [
        JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
        JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: '查看分布' } }),
        JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: '分布已就绪。' }] } } }),
        JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } }),
      ].join('\n'),
    });
    setSessionComposerDraft(wsId, sessId, '探索当前工作区数据分布');

    const chatEl = React.createElement(SessionChatPane, {
      workspaceId: wsId,
      sessionId: sessId,
      locale: 'zh',
      onSelectSession: () => {},
      onSendTurnToCanvas: () => {},
    });

    // 1. Background canvas is ungroupedReadOnly (source: 'project', readOnly: false): Session composer/send stay ENABLED, Send to Canvas stays DISABLED
    useWorkbench.setState({
      ready: true,
      source: 'project',
      readOnly: false,
      ungroupedReadOnly: true,
      switchingProject: false,
      projectRecovery: null,
      locale: 'zh',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessId,
    });
    const ungroupedHtml = renderLive(chatEl);
    assert.doesNotMatch(ungroupedHtml, /<textarea[^>]*data-session-chat-input=""[^>]*disabled/);
    assert.doesNotMatch(ungroupedHtml, /<button[^>]*data-session-chat-send=""[^>]*disabled/);
    assert.doesNotMatch(ungroupedHtml, /<button[^>]*data-session-trigger-slash=""[^>]*disabled/);
    assert.doesNotMatch(ungroupedHtml, /<button[^>]*data-session-trigger-mention=""[^>]*disabled/);
    assert.doesNotMatch(ungroupedHtml, /<button[^>]*data-session-chat-new=""[^>]*disabled/);
    assert.doesNotMatch(ungroupedHtml, /data-session-chat-send-canvas=/);
    assert.match(ungroupedHtml, /<button[^>]*data-chat-send-canvas="0"[^>]*disabled/);
    assert.match(ungroupedHtml, /<button[^>]*data-session-chat-reload=""(?![^>]*\bdisabled\b)/);

    // EN label & disabled states for direct header reload button
    const enHtml = renderLive(React.createElement(SessionChatPane, {
      workspaceId: wsId,
      sessionId: sessId,
      locale: 'en',
      onSelectSession: () => {},
      onSendTurnToCanvas: () => {},
    }));
    assert.match(enHtml, /data-session-chat-reload=""[^>]*>[\s\S]*?Reload session log/);
    assert.doesNotMatch(enHtml, /data-session-chat-more=/);

    const noSessionHtml = renderLive(React.createElement(SessionChatPane, {
      workspaceId: wsId,
      sessionId: null,
      locale: 'en',
      onSelectSession: () => {},
      onSendTurnToCanvas: () => {},
    }));
    assert.match(noSessionHtml, /<button[^>]*data-session-chat-reload=""[^>]*disabled/);

    sessionTurnRegistry.seedSessionSnapshot(sessId, {
      workspaceId: wsId,
      loadingLog: true,
      logText: '',
    });
    const loadingHtml = renderLive(chatEl);
    assert.match(loadingHtml, /<button[^>]*data-session-chat-reload=""[^>]*disabled/);

    // 2. True global readOnly still blocks Session composer and Send button
    useWorkbench.setState({ readOnly: true, ungroupedReadOnly: false });
    const readOnlyHtml = renderLive(chatEl);
    assert.match(readOnlyHtml, /<textarea[^>]*data-session-chat-input=""[^>]*disabled/);
    assert.match(readOnlyHtml, /<button[^>]*data-session-chat-send=""[^>]*disabled/);

    // 3. Non-project read-only source ('corpus' / 'share') still blocks Session composer
    for (const roSource of ['corpus', 'share'] as const) {
      useWorkbench.setState({ readOnly: false, source: roSource, ungroupedReadOnly: false });
      const roSourceHtml = renderLive(chatEl);
      assert.match(roSourceHtml, /<textarea[^>]*data-session-chat-input=""[^>]*disabled/, `source=${roSource} must lock composer`);
    }
  } finally {
    setSessionComposerDraft(wsId, sessId, prevDraft);
    useSessionStageStore.getState().reset();
    sessionTurnRegistry.reset();
    useWorkbench.setState(prevWb);
  }
});

test('ADR-0039 (#305): switching sessionModeSessionId within the same workspace cleanly exits stage fullscreen and restores grid focus', async () => {
  const { defaultStageFullscreenStore, workbenchPanelCoordinator } = await import('./isolated-panel-coordinator.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { useWorkbench } = await import('../store.ts');

  const wsId = 'ws-fs-switch-305';
  const prevWb = useWorkbench.getState();
  try {
    useSessionStageStore.getState().reset();
    defaultStageFullscreenStore.reset();
    useWorkbench.setState({
      ready: true,
      route: 'session',
      readOnly: false,
      source: 'project',
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: 'sess-fs-1',
    });
    useSessionStageStore.getState().seedCards(wsId, [{
      id: 'card-fs-305',
      viewId: 'card-fs-305',
      kind: 'artifact',
      title: '全屏测试视图',
      badge: '生成式探索块',
      source: 'session_artifact',
      status: 'ready',
      pinned: false,
      stale: false,
      blocks: [{ id: 'b1', kind: 'summary', markdown: '测试内容' }],
    }]);

    // Enter fullscreen from grid mode (focusedReportId === null)
    const entered = workbenchPanelCoordinator.enterStageFullscreen(wsId, { reportId: 'card-fs-305' });
    assert.equal(entered, true);
    assert.equal(defaultStageFullscreenStore.getSnapshot().active, true);
    assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).focusedReportId, 'card-fs-305');

    // No-op re-selecting the same session keeps fullscreen active
    useWorkbench.getState().setSessionModeSession('sess-fs-1');
    assert.equal(defaultStageFullscreenStore.getSnapshot().active, true);

    // Switching to a different session inside the same workspace exits fullscreen & restores grid (null)
    useWorkbench.getState().setSessionModeSession('sess-fs-2');
    assert.equal(defaultStageFullscreenStore.getSnapshot().active, false);
    assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).focusedReportId, null);
  } finally {
    defaultStageFullscreenStore.reset();
    useSessionStageStore.getState().reset();
    useWorkbench.setState(prevWb);
  }
});
