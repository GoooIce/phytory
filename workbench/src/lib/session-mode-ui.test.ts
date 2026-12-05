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
    focusedViewHtml: string;
    chatWithReceiptsAndApprovalHtml: string;
    isolatedPanelUnsafeUrlHtml: string;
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
      import { SessionModeRoute } from '../session/SessionModeRoute.tsx';
      import { fetchSessionSkills } from '../session/SessionChatPane.tsx';
      import { IsolatedDomainPanel } from '../evidence/IsolatedDomainPanel.tsx';
      import { WorkbenchCopilotProvider } from './copilotkit-bridge.tsx';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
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
            React.createElement(
              WorkbenchCopilotProvider,
              null,
              React.createElement(SessionModeRoute, props),
            ),
          );
        } finally {
          Object.assign(init, prev);
          stageInit.byWorkspace = prevStageByWorkspace;
        }
      }

      export function renderScenarios() {
        return withSsrEnv(() => {
          clearDomainExtensions();
          useSessionStageStore.getState().reset();

          // Scenario 1: Bound workspace WITH domain pack (sidecar preset, isolated-panel preset, extension block, stale pill, pinned card)
          registerDomainExtension({
            id: 'metrics-pack',
            name: '指标扩展包',
            composedViewBlocks: [
              {
                extensionType: 'metrics-pack:kpi-strip',
                label: 'KPI 摘要带',
                component: ({ title, payload }) => React.createElement(
                  'div',
                  { 'data-custom-ext-kpi': 'true' },
                  title || 'KPI',
                  ' · ',
                  String(payload?.stageAction?.action ?? 'idle'),
                ),
              },
            ],
            reportPresets: [
              {
                id: 'throughput-trend',
                title: '批次吞吐与失败率趋势',
                mode: 'sidecar',
                endpoint: '/api/reports/throughput',
                description: '展示近 7 日吞吐与失败率',
                filters: [
                  {
                    key: 'window',
                    label: '时间窗口',
                    type: 'select',
                    required: false,
                    defaultValue: '7d',
                    options: [
                      { value: '7d', label: '近 7 天' },
                      { value: '30d', label: '近 30 天' },
                    ],
                  },
                  { key: 'only_errors', label: '仅看异常', type: 'boolean', required: false, defaultValue: false },
                  { key: 'min_qps', label: '最小吞吐', type: 'number', required: false, min: 0, max: 10000 },
                  { key: 'tag', label: '批次标签', type: 'text', required: false, placeholder: '输入标签' },
                ],
                readOnly: true,
              },
              {
                id: 'mini-panel-view',
                title: '拓扑微面板',
                mode: 'isolated-panel',
                isolatedPanelUrl: '/domain-packs/metrics-pack/mini.html',
                filters: [],
                readOnly: true,
              },
            ],
            stageActions: [
              {
                name: 'metrics-pack:highlight_window',
                packId: 'metrics-pack',
                actionName: 'highlight_window',
                description: '高亮异常窗口',
                targetReportId: 'throughput-trend',
                parameters: {
                  type: 'object',
                  properties: { windowId: { type: 'string' } },
                  required: ['windowId'],
                  additionalProperties: false,
                },
                readOnly: true,
              },
            ],
          });

          useSessionStageStore.getState().seedCards('ws-pack', [
            {
              id: 'throughput-trend',
              kind: 'preset',
              title: '批次吞吐与失败率趋势',
              badge: '预设报表 · metrics-pack',
              source: 'domain_pack',
              packId: 'metrics-pack',
              status: 'ready',
              pinned: true,
              stale: true,
              fingerprint: 'fp-changed-2',
              filters: [
                {
                  key: 'window',
                  label: '时间窗口',
                  type: 'select',
                  required: false,
                  defaultValue: '7d',
                  options: [
                    { value: '7d', label: '近 7 天' },
                    { value: '30d', label: '近 30 天' },
                  ],
                },
                { key: 'only_errors', label: '仅看异常', type: 'boolean', required: false, defaultValue: false },
                { key: 'min_qps', label: '最小吞吐', type: 'number', required: false, min: 0, max: 10000 },
                { key: 'tag', label: '批次标签', type: 'text', required: false, placeholder: '输入标签' },
              ],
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
              kind: 'preset',
              title: '实时延迟探针',
              badge: 'metrics-pack',
              source: 'domain_pack',
              packId: 'metrics-pack',
              status: 'degraded',
              statusReason: '领域包 sidecar 已熔断，已降级',
              pinned: false,
              stale: false,
            },
            {
              id: 'dataset-missing-pack-card',
              kind: 'preset',
              title: '需绑定数据集的预设报表',
              badge: 'metrics-pack',
              source: 'domain_pack',
              packId: 'metrics-pack',
              status: 'unavailable',
              statusReason: '需先在设置页完成数据集绑定（缺失槽位：core-kb）',
              provenance: {
                mode: 'sidecar',
                datasetRequirements: ['core-kb'],
                missingDatasetRequirements: ['core-kb'],
                guidanceRoute: 'settings',
              },
              pinned: false,
              stale: false,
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

          // Scenario 4: Focused single-card view with filter bar, agent-updated badge, and selected rows
          useSessionStageStore.getState().applyStageAction(
            'ws-pack',
            { action: 'set_report_filters', reportId: 'throughput-trend', filters: { window: '30d', only_errors: true } },
            { autoRefresh: false },
          );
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
              kind: 'preset',
              title: '本地 SQLite 汇总报表',
              badge: '本地预设 · 只读',
              source: 'workspace_local',
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [{ id: 's1', kind: 'summary', markdown: '本地 SQLite 查询结果就绪。' }],
              provenance: { presetPath: '.phytory/reports/local-sqlite.json', sourcePath: 'metrics.sqlite', engine: 'sqlite' },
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

          const chatWithReceiptsAndApprovalHtml = renderRoute(
            {
              initialSessionLog: sampleLog,
              initialApprovals: [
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
            },
            { sessionModeWorkspaceId: 'ws-neutral', sessionModeSessionId: 'sess-2' },
          );

          // Scenario 6: IsolatedDomainPanel rejects cross-origin URL fail-closed
          const isolatedPanelUnsafeUrlHtml = renderToStaticMarkup(
            React.createElement(IsolatedDomainPanel, {
              panelId: 'bad-panel',
              title: '非法面板',
              url: 'https://evil.example.com/steal.html',
              stageAction: { id: 'a1', action: 'metrics-pack:highlight_window', params: { windowId: 'w1' } },
              compact: true,
            }),
          );

          clearDomainExtensions();
          useSessionStageStore.getState().reset();
          resetWorkbenchStore();

          return {
            boundWithPackGridHtml,
            boundNeutralGridHtml,
            unboundWorkspaceHtml,
            focusedViewHtml,
            chatWithReceiptsAndApprovalHtml,
            isolatedPanelUnsafeUrlHtml,
          };
        });
      }
      export async function testFetchSessionSkills() {
        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(JSON.stringify({
          skills: [{ name: 'smoke-check', description: 'Smoke' }],
          workspaceSignals: ['git'],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
        try {
          return await fetchSessionSkills('sess-1', 'ws-pack');
        } finally {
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
    focusedViewHtml,
    chatWithReceiptsAndApprovalHtml,
    isolatedPanelUnsafeUrlHtml,
  } = harness.renderScenarios();

  // 1. Bound workspace WITH domain pack (grid state)
  assert.match(boundWithPackGridHtml, /data-report-stage-mode="grid"/);
  assert.match(boundWithPackGridHtml, /data-report-stage-grid=""/);
  assert.match(boundWithPackGridHtml, /data-report-preset-card="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /data-report-card-pinned="true"/);
  assert.match(boundWithPackGridHtml, /data-report-card-stale="true"/);
  assert.match(boundWithPackGridHtml, /data-report-card-stale-pill="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /数据已变更 · 刷新/);
  assert.match(boundWithPackGridHtml, /data-report-stage-stale-banner=""/);
  assert.match(boundWithPackGridHtml, /data-custom-ext-kpi="true"/);
  assert.match(boundWithPackGridHtml, /metrics-pack:highlight_window/);
  assert.match(boundWithPackGridHtml, /data-report-card-degraded="degraded-pack-card"/);
  assert.match(boundWithPackGridHtml, /data-report-card-bind-dataset="dataset-missing-pack-card"/);
  assert.match(boundWithPackGridHtml, /前往设置绑定数据集/);
  assert.match(boundWithPackGridHtml, /data-isolated-domain-panel="mini-panel-view"/);
  assert.match(boundWithPackGridHtml, /data-report-stage-tab="pack:metrics-pack"/);
  // Footer action buttons on cards (never jammed into Band 1)
  assert.match(boundWithPackGridHtml, /data-report-card-focus="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /data-report-card-cite="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /data-report-card-pin="throughput-trend"/);
  assert.match(boundWithPackGridHtml, /data-report-card-send-canvas="throughput-trend"/);

  // 2. Bound neutral workspace WITHOUT domain packs (MIT base)
  assert.match(boundNeutralGridHtml, /data-report-preset-card="local-sqlite-report"/);
  assert.match(boundNeutralGridHtml, /本地预设 · 只读/);
  assert.match(boundNeutralGridHtml, /data-report-stage-card="workspace-progress"/);
  assert.match(boundNeutralGridHtml, /data-report-card-view-canvas="workspace-progress"/);
  assert.match(boundNeutralGridHtml, /在画布查看/);
  assert.doesNotMatch(boundNeutralGridHtml, /data-report-stage-tab="pack:/);

  // 3. Unbound workspace shows bind prompt + recent session artifact still visible
  assert.match(unboundWorkspaceHtml, /data-session-unbound-banner=""/);
  assert.match(unboundWorkspaceHtml, /data-session-bind-workspace=""/);
  assert.match(unboundWorkspaceHtml, /data-report-stage-card="artifact:recent-chart-1"/);
  assert.match(unboundWorkspaceHtml, /data-report-chart-block="chart-primary"/);

  // 4. Single-card Focused View: breadcrumb, declarative filters, agent-updated badge, row selection, provenance footer
  assert.match(focusedViewHtml, /data-report-stage-mode="focused"/);
  assert.match(focusedViewHtml, /data-report-focused-view="throughput-trend"/);
  assert.match(focusedViewHtml, /data-report-focused-back=""/);
  assert.match(focusedViewHtml, /← 返回总览网格/);
  assert.match(focusedViewHtml, /data-report-filter-bar=""/);
  assert.match(focusedViewHtml, /data-report-filter="window"/);
  assert.match(focusedViewHtml, /data-report-filter="only_errors"/);
  assert.match(focusedViewHtml, /data-report-filter="min_qps"/);
  assert.match(focusedViewHtml, /data-report-filter="tag"/);
  assert.match(focusedViewHtml, /data-report-filter-agent-badge=""/);
  assert.match(focusedViewHtml, /由右侧会话舞台动作更新/);
  assert.match(focusedViewHtml, /data-report-selected-rows-count="2"/);
  assert.match(focusedViewHtml, /已选 2 行用于追问/);
  assert.match(focusedViewHtml, /data-report-provenance-footer=""/);
  assert.match(focusedViewHtml, /只读校验通过 · 与存证账本隔离/);

  // 5. Right linear chat pane: header controls, turns, collapsible Tool-Read Receipt, Stage Action chip, cited report chip, ExecutionChannelPicker, Runtime Host Approval
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-pane=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-new=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-fork=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-chat-more=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-title-locked=/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-turn-receipt="0"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /实读回执/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data\/metrics\.csv/);
  assert.match(chatWithReceiptsAndApprovalHtml, /external \/ not_evidence/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-preset-locked="true"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-new-to-switch-mode=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /新建会话切换模式/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-stage-chip="sess-2:stage:8"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-chat-send-canvas="0"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-cited-chips=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /已引用报表：本地 SQLite 汇总报表/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-remove-cited-report="local-sqlite-report"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-toolbar-channel-trigger=""/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-approval-card="appr-1"/);
  assert.match(chatWithReceiptsAndApprovalHtml, /运行时宿主审批 · 需要单次许可/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-approval-allow="appr-1"[^>]*>仅允许本次<\/button>/);
  assert.match(chatWithReceiptsAndApprovalHtml, /data-session-approval-reject="appr-1"[^>]*>拒绝本次<\/button>/);
  assert.match(chatWithReceiptsAndApprovalHtml, /python3 analyze\.py --readonly/);

  // 6. IsolatedDomainPanel rejects cross-origin URLs
  assert.match(isolatedPanelUnsafeUrlHtml, /无效或非同源的领域扩展面板地址/);

  // 7. Strict zero CopilotKit / A2UI brand strings in any rendered output
  for (const html of [
    boundWithPackGridHtml,
    boundNeutralGridHtml,
    unboundWorkspaceHtml,
    focusedViewHtml,
    chatWithReceiptsAndApprovalHtml,
    isolatedPanelUnsafeUrlHtml,
  ]) {
    assert.doesNotMatch(html, /CopilotKit|A2UI/i, 'rendered UI must never expose CopilotKit or A2UI brand strings');
  }

  // 8. SessionChatPane fetchSessionSkills preserves workspaceSignals for slash filtering
  const sessionSkillsRes = await harness.testFetchSessionSkills();
  assert.deepEqual(sessionSkillsRes.workspaceSignals, ['git']);
  assert.equal(sessionSkillsRes.skills.length, 1);
});
