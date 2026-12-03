import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  DomainStageActionDef,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  buildCitedReportsContextPrefix,
  buildReportCitationChip,
  extractStageEventsFromSessionLog,
  useSessionStageStore,
} from './session-stage-store.ts';
import { createWorkspaceReportsClient } from './workspace-reports-client.ts';

const PRESET_CARD: ReportStageCard = {
  id: 'throughput-trend',
  kind: 'preset',
  title: '批次吞吐与失败率趋势',
  badge: '预设报表 · metrics-pack',
  source: 'domain_pack',
  packId: 'metrics-pack',
  status: 'ready',
  pinned: false,
  stale: false,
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
    {
      key: 'only_errors',
      label: '仅看异常',
      type: 'boolean',
      required: false,
      defaultValue: false,
    },
  ],
  table: {
    columns: ['batch_id', 'throughput', 'error_rate'],
    rows: [
      { batch_id: 'B-01', throughput: 1200, error_rate: 0.01 },
      { batch_id: 'B-02', throughput: 980, error_rate: 0.08 },
      { batch_id: 'B-03', throughput: 1410, error_rate: 0.005 },
    ],
    totalRows: 3,
    truncated: false,
  },
};

const PACK_ACTION_DEF: DomainStageActionDef = {
  name: 'metrics-pack:highlight_window',
  packId: 'metrics-pack',
  actionName: 'highlight_window',
  title: '高亮异常时间窗口',
  description: '在指标扩展卡片或只读微面板中高亮指定时间窗',
  targetReportId: 'throughput-trend',
  parameters: {
    type: 'object',
    properties: {
      windowId: { type: 'string', minLength: 1, maxLength: 64 },
      severity: { type: 'string', enum: ['warn', 'critical'] },
    },
    required: ['windowId'],
    additionalProperties: false,
  },
  readOnly: true,
};

test('applyStageAction handles all 4 base actions cleanly and triggers single-card refresh on set_report_filters', async () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-perf';
  useSessionStageStore.getState().seedCards(wsId, [PRESET_CARD]);

  // Move to artifacts tab so preset card is currently hidden
  useSessionStageStore.getState().setCategory(wsId, 'artifacts');
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).category, 'artifacts');

  // 1. focus_report switches category back to overview and focuses target
  const focusRes = useSessionStageStore.getState().applyStageAction(wsId, {
    action: 'focus_report',
    reportId: 'throughput-trend',
  });
  assert.equal(focusRes.applied, true);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).focusedReportId, 'throughput-trend');
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).category, 'overview');

  // 2. set_report_filters validates against declared filter schema and runs read-only query for target card only
  const queriedIds: string[] = [];
  const mockClient = createWorkspaceReportsClient({
    fetchImpl: async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { reportId: string; filters?: Record<string, unknown> };
      queriedIds.push(parsed.reportId);
      return new Response(JSON.stringify({
        ok: true,
        cached: false,
        stale: false,
        fingerprint: 'fp-1',
        card: { ...PRESET_CARD, activeFilters: parsed.filters },
        warnings: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const filterRes = useSessionStageStore.getState().applyStageAction(
    wsId,
    {
      schema_version: 'stage-action/1',
      action: 'set_report_filters',
      read_only: true,
      reportId: 'throughput-trend',
      filters: { window: '30d', only_errors: true },
    },
    { autoRefresh: true, client: mockClient },
  );
  assert.equal(filterRes.applied, true);
  assert.equal(filterRes.needsQueryRefresh, true);
  assert.deepEqual(filterRes.filters, { window: '30d', only_errors: true });

  // Wait one microtask tick for async queryReportCard
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(queriedIds, ['throughput-trend']);
  const sliceAfterFilter = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(sliceAfterFilter.agentUpdatedFilterReportIds['throughput-trend'], true);
  assert.deepEqual(sliceAfterFilter.filtersByReportId['throughput-trend'], { window: '30d', only_errors: true });

  // 3. emit_composed_report normalizes and prepends live artifact card
  const emitRes = useSessionStageStore.getState().applyStageAction(wsId, {
    action: 'emit_composed_report',
    report: {
      id: 'artifact:batch-comparison',
      title: 'B-02 异常批次拆解',
      badge: '会话产物',
      blocks: [
        { id: 'sum-1', kind: 'summary', title: '结论', markdown: 'B-02 失败率上升至 **8%**。' },
      ],
    },
  });
  assert.equal(emitRes.applied, true);
  assert.equal(emitRes.reportId, 'artifact:batch-comparison');
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).cards[0]?.id, 'artifact:batch-comparison');

  // 4. pin_report pins and unpins cleanly
  const pinRes = useSessionStageStore.getState().applyStageAction(wsId, {
    action: 'pin_report',
    reportId: 'throughput-trend',
    pinned: true,
  });
  assert.equal(pinRes.applied, true);
  assert.deepEqual(useSessionStageStore.getState().getWorkspaceSlice(wsId).pinnedReportIds, ['throughput-trend']);
  assert.equal(
    useSessionStageStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === 'throughput-trend')?.pinned,
    true,
  );

  const unpinRes = useSessionStageStore.getState().applyStageAction(wsId, {
    action: 'pin_report',
    reportId: 'throughput-trend',
    pinned: false,
  });
  assert.equal(unpinRes.applied, true);
  assert.deepEqual(useSessionStageStore.getState().getWorkspaceSlice(wsId).pinnedReportIds, []);
});

test('applyStageAction dispatches registered namespaced pack action and rejects unknown/unsafe payloads fail-closed', () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-pack';
  useSessionStageStore.getState().seedCards(wsId, [PRESET_CARD]);

  // Valid registered `<packId>:<actionName>` via emit_stage_action envelope
  const okPack = useSessionStageStore.getState().applyStageAction(
    wsId,
    {
      schema_version: 'stage-action/1',
      action: 'metrics-pack:highlight_window',
      packId: 'metrics-pack',
      actionName: 'highlight_window',
      read_only: true,
      params: { windowId: 'win-2026-w48', severity: 'critical' },
    },
    { registeredPackActions: [PACK_ACTION_DEF] },
  );
  assert.equal(okPack.applied, true);
  assert.equal(okPack.packId, 'metrics-pack');
  assert.equal(okPack.reportId, 'throughput-trend');
  const slice = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(slice.packActionByReportId['throughput-trend']?.action, 'metrics-pack:highlight_window');
  assert.deepEqual(slice.packActionByPackId['metrics-pack']?.params, {
    windowId: 'win-2026-w48',
    severity: 'critical',
  });

  // Unregistered pack action -> fail-closed
  const unregistered = useSessionStageStore.getState().applyStageAction(
    wsId,
    { action: 'metrics-pack:delete_rows', params: { all: true } },
    { registeredPackActions: [PACK_ACTION_DEF] },
  );
  assert.equal(unregistered.applied, false);
  assert.ok(unregistered.fallbackNotice);

  // Unknown base action -> fail-closed
  const unknown = useSessionStageStore.getState().applyStageAction(wsId, {
    action: 'run_shell_command',
    cmd: 'rm -rf /',
  });
  assert.equal(unknown.applied, false);

  // Mutating flag -> fail-closed
  const mutating = useSessionStageStore.getState().applyStageAction(wsId, {
    action: 'focus_report',
    reportId: 'throughput-trend',
    readOnly: false,
  });
  assert.equal(mutating.applied, false);

  // Raw HTML/script payload -> fail-closed
  const xss = useSessionStageStore.getState().applyStageAction(wsId, {
    action: 'emit_composed_report',
    report: {
      title: '恶意报表',
      blocks: [
        { id: 'b1', kind: 'summary', markdown: '<script>alert(1)</script>' },
      ],
    },
  });
  assert.equal(xss.applied, false);

  // Invalid filter option against card filter schema -> fail-closed
  const badFilter = useSessionStageStore.getState().applyStageAction(
    wsId,
    {
      action: 'set_report_filters',
      reportId: 'throughput-trend',
      filters: { window: '999d' },
    },
    { autoRefresh: false },
  );
  assert.equal(badFilter.applied, false);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).cards.length, 1);
  assert.ok(useSessionStageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length >= 4);
});

test('buildReportCitationChip and buildCitedReportsContextPrefix format concise incremental context', () => {
  assert.equal(buildCitedReportsContextPrefix([]), '');

  const chip = buildReportCitationChip(PRESET_CARD, {
    activeFilters: { window: '30d', only_errors: true },
    selectedRowIndices: [1, 2],
  });
  assert.equal(chip.reportId, 'throughput-trend');
  assert.match(chip.filterSummary ?? '', /时间窗口=30d/);
  assert.match(chip.selectedRowSummary ?? '', /B-02/);
  assert.match(chip.selectedRowSummary ?? '', /B-03/);

  const prefix = buildCitedReportsContextPrefix([chip]);
  assert.match(prefix, /^\[已引用工作区报表上下文\]/);
  assert.match(prefix, /批次吞吐与失败率趋势/);
  assert.match(prefix, /ID: throughput-trend/);
  assert.match(prefix, /时间窗口=30d/);
  assert.match(prefix, /B-02/);
  assert.match(prefix, /\[\/已引用工作区报表上下文\]$/);
});

test('extractStageEventsFromSessionLog and ingestSessionLogEvents extract charts and stage actions idempotently', () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-log';
  const lines = [
    JSON.stringify({ type: 'session', id: 'sess-99', cwd: '/tmp/ws-log' }),
    JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: '画一下吞吐折线图并聚焦' } }),
    JSON.stringify({ type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'emit_analysis_chart', arguments: '{}' } }),
    JSON.stringify({
      type: 'tool/result',
      seq: 4,
      data: {
        callId: 'c1',
        name: 'emit_analysis_chart',
        message: {
          source: { callId: 'c1' },
          content: [{
            type: 'text',
            text: JSON.stringify({
              schema_version: 'analysis-chart/1',
              id: 'throughput-line-1',
              title: '近 7 天吞吐折线图',
              renderer: 'flint',
              flint_spec: {
                data: { values: [{ day: 'Mon', val: 120 }, { day: 'Tue', val: 145 }] },
                chart_spec: { chartType: 'line', encodings: { x: 'day', y: 'val' } },
              },
              provenance: {
                stat_engine: 'none',
                script_ref: 'session',
                data_sha256: 'abc123',
                dataset_source: 'workspace',
              },
            }),
          }],
        },
      },
    }),
    // Failed tool call must be ignored
    JSON.stringify({
      type: 'tool/result',
      seq: 5,
      data: {
        callId: 'c-err',
        name: 'emit_stage_action',
        isError: true,
        output: { schema_version: 'stage-action/1', action: 'pin_report', reportId: 'artifact:throughput-line-1', pinned: true },
      },
    }),
    // Valid emit_stage_action pin
    JSON.stringify({
      type: 'tool/result',
      seq: 6,
      data: {
        callId: 'c2',
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'pin_report',
          reportId: 'artifact:throughput-line-1',
          pinned: true,
          read_only: true,
        },
      },
    }),
  ].join('\n');

  const events = extractStageEventsFromSessionLog(lines);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.kind, 'analysis_chart');
  assert.equal(events[0]?.turnIndex, 0);
  assert.equal(events[0]?.reportId, 'artifact:throughput-line-1');
  assert.equal(events[1]?.kind, 'stage_action');
  assert.equal(events[1]?.reportId, 'artifact:throughput-line-1');

  useSessionStageStore.getState().ingestSessionLogEvents(wsId, lines, { autoRefresh: false });
  const slice1 = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(slice1.cards.length, 1);
  assert.equal(slice1.cards[0]?.id, 'artifact:throughput-line-1');
  assert.equal(slice1.cards[0]?.pinned, true);
  assert.equal(slice1.actionLog.length, 2);

  // Re-ingesting the exact same log is idempotent
  useSessionStageStore.getState().ingestSessionLogEvents(wsId, lines, { autoRefresh: false });
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).actionLog.length, 2);
});
