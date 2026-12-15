import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  extractSessionArtifactCards,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  buildCitedReportsContextPrefix,
  buildIsolatedPanelInitPayload,
  buildReportCitationChip,
  buildStageContextChipPayload,
  buildStageContextPrefix,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
  createSessionStageStore,
  extractStageEventsFromSessionLog,
  isQueryablePresetCard,
  splitUserCitedPrefix,
  useSessionStageStore,
} from './session-stage-store.ts';
import { createPresentationModeStore } from './isolated-panel-coordinator.ts';
import { createWorkbenchPanelCoordinator } from './workbench-panel-coordinator.ts';
import { renderTsxToStaticMarkup } from './test-tsx-ssr.ts';
import {
  createHttpWorkspaceReportsTransport,
  type VariableDictionarySlice,
  type WorkspaceReportQueryRequest,
  type WorkspaceReportsTransport,
} from './workspace-reports-client.ts';

const PRESET_CARD: ReportStageCard = {
  id: 'throughput-trend',
  kind: 'preset',
  title: '批次吞吐与失败率趋势',
  badge: '预设报表 · WORKSPACE',
  source: 'workspace_local',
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

test('applyStageAction handles all 4 base actions cleanly and triggers single-card refresh on set_report_filters', async () => {
  const wsId = 'ws-perf';
  const queriedIds: string[] = [];
  const store = createSessionStageStore(
    createHttpWorkspaceReportsTransport({
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/query')) {
          const request = JSON.parse(String(init?.body ?? '{}')) as WorkspaceReportQueryRequest;
          queriedIds.push(request.reportId);
          return new Response(
            JSON.stringify({
              ok: true,
              fingerprint: 'fp-1',
              card: { ...PRESET_CARD, activeFilters: request.filters },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true, cards: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    }),
  );
  store.getState().seedCards(wsId, [PRESET_CARD]);

  // Move to artifacts tab so preset card is currently hidden
  store.getState().setCategory(wsId, 'artifacts');
  assert.equal(store.getState().getWorkspaceSlice(wsId).category, 'artifacts');

  // 1. focus_report switches category back to overview and focuses target
  const focusRes = store.getState().applyStageAction(wsId, {
    action: 'focus_report',
    reportId: 'throughput-trend',
  });
  assert.equal(focusRes.applied, true);
  assert.equal(store.getState().getWorkspaceSlice(wsId).focusedReportId, 'throughput-trend');
  assert.equal(store.getState().getWorkspaceSlice(wsId).category, 'overview');

  // 2. set_report_filters validates against declared filter schema and runs read-only query for target card only
  const filterRes = store.getState().applyStageAction(
    wsId,
    {
      schema_version: 'stage-action/1',
      action: 'set_report_filters',
      read_only: true,
      reportId: 'throughput-trend',
      filters: { window: '30d', only_errors: true },
    },
    { autoRefresh: true },
  );
  assert.equal(filterRes.applied, true);
  assert.equal(filterRes.needsQueryRefresh, true);
  assert.deepEqual(filterRes.filters, { window: '30d', only_errors: true });

  // Wait one microtask tick for async queryReportCard
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(queriedIds, ['throughput-trend']);
  const sliceAfterFilter = store.getState().getWorkspaceSlice(wsId);
  assert.equal(sliceAfterFilter.agentUpdatedFilterReportIds['throughput-trend'], true);
  assert.deepEqual(sliceAfterFilter.filtersByReportId['throughput-trend'], { window: '30d', only_errors: true });

  // 3. emit_composed_report normalizes and prepends live artifact card
  const emitRes = store.getState().applyStageAction(wsId, {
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
  assert.equal(store.getState().getWorkspaceSlice(wsId).cards[0]?.id, 'artifact:batch-comparison');

  // 4. pin_report pins and unpins cleanly
  const pinRes = store.getState().applyStageAction(wsId, {
    action: 'pin_report',
    reportId: 'throughput-trend',
    pinned: true,
  });
  assert.equal(pinRes.applied, true);
  assert.deepEqual(store.getState().getWorkspaceSlice(wsId).pinnedReportIds, ['throughput-trend']);
  assert.equal(
    store.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === 'throughput-trend')?.pinned,
    true,
  );

  const unpinRes = store.getState().applyStageAction(wsId, {
    action: 'pin_report',
    reportId: 'throughput-trend',
    pinned: false,
  });
  assert.equal(unpinRes.applied, true);
  assert.deepEqual(store.getState().getWorkspaceSlice(wsId).pinnedReportIds, []);
});

test('applyStageAction rejects retired namespaced pack actions, unknown actions, mutating flags, XSS, and out-of-schema payloads fail-closed', () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-pack';
  useSessionStageStore.getState().seedCards(wsId, [PRESET_CARD]);

  // Retired namespaced `<packId>:<actionName>` -> fail-closed
  const unregistered = useSessionStageStore.getState().applyStageAction(
    wsId,
    { action: 'metrics-pack:delete_rows', params: { all: true } },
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

test('selective cross-card subscription refresh queries ONLY visible ready non-stale subscribed cards', async () => {
  const wsId = 'ws-linked';
  const queriedBodies: WorkspaceReportQueryRequest[] = [];

  const transport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes('/list')) {
        return new Response(JSON.stringify({
          schemaVersion: 'workspace-report-stage/2',
          workspaceId: wsId,
          workspaceBound: true,
          stageViews: [
            {
              id: 'view-main',
              title: '主视角',
              sharedFilters: [
                {
                  key: 'site',
                  label: '中心',
                  type: 'select',
                  required: false,
                  defaultValue: 'all',
                  options: [
                    { value: 'all', label: '全部' },
                    { value: 'S1', label: 'S1' },
                    { value: 'S2', label: 'S2' },
                  ],
                },
                {
                  key: 'min_score',
                  label: '最低分',
                  type: 'number',
                  required: false,
                  min: 0,
                  max: 100,
                },
              ],
              focusEntityKey: 'record_id',
              excludeSemanticMissingDefault: true,
              cards: [
                { reportId: 'card-sub-site', span: 'wide', order: 1 },
                { reportId: 'card-sub-entity', span: 'compact', order: 2 },
                { reportId: 'card-unsubscribed', span: 'half', order: 3 },
                { reportId: 'card-stale', span: 'half', order: 4 },
                { reportId: 'card-degraded', span: 'half', order: 5 },
              ],
              readOnly: true,
            },
            {
              id: 'view-hidden',
              title: '后台视角',
              sharedFilters: [],
              cards: [{ reportId: 'card-bg-hidden', span: 'full', order: 1 }],
              readOnly: true,
            },
          ],
          defaultStageViewId: 'view-main',
          sharedFilters: [
            {
              key: 'site',
              label: '中心',
              type: 'select',
              required: false,
              defaultValue: 'all',
              options: [
                { value: 'all', label: '全部' },
                { value: 'S1', label: 'S1' },
                { value: 'S2', label: 'S2' },
              ],
            },
            {
              key: 'min_score',
              label: '最低分',
              type: 'number',
              required: false,
              min: 0,
              max: 100,
            },
          ],
          focusEntityKey: 'record_id',
          excludeSemanticMissingDefault: true,
          analysisIndexFingerprint: 'idx-fp-1',
          analysisIndexes: [
            {
              id: 'main-idx',
              title: '主分析索引',
              indexPath: '.phytory/index/main.duckdb',
              engine: 'duckdb',
              indexFingerprint: 'idx-fp-1',
              effectiveFingerprint: 'idx-fp-1',
              available: true,
              stale: false,
              staleReasons: [],
              sourceChecks: [],
            },
          ],
          variableDictionary: {
            id: 'dict-1',
            title: '变量字典',
            totalVariables: 1,
            matchedVariables: 1,
            returnedVariables: 1,
            offset: 0,
            limit: 100,
            truncated: false,
            defaultMissingCodes: [{ code: -4, label: '不适用' }],
            groups: ['基础'],
            variables: [{ name: 'SITE', label: '中心', group: '基础' }],
          },
          cards: [
            {
              id: 'card-sub-site',
              kind: 'preset',
              title: '订阅中心与缺失码卡片',
              badge: 'DUCKDB',
              source: 'workspace_local',
              stageViewId: 'view-main',
              span: 'wide',
              subscribesTo: { sharedFilters: ['site'], respectsSemanticMissing: true },
              status: 'ready',
              pinned: false,
              stale: false,
            },
            {
              id: 'card-sub-entity',
              kind: 'preset',
              title: '订阅实体卡片',
              badge: 'DUCKDB',
              source: 'workspace_local',
              stageViewId: 'view-main',
              span: 'compact',
              subscribesTo: { focusEntity: true, focusEntityKey: 'record_id', respectsSemanticMissing: false },
              status: 'ready',
              pinned: false,
              stale: false,
            },
            {
              id: 'card-unsubscribed',
              kind: 'preset',
              title: '未订阅卡片',
              badge: 'SQLITE',
              source: 'workspace_local',
              stageViewId: 'view-main',
              span: 'half',
              status: 'ready',
              pinned: false,
              stale: false,
            },
            {
              id: 'card-stale',
              kind: 'preset',
              title: '陈旧卡片',
              badge: 'DUCKDB',
              source: 'workspace_local',
              stageViewId: 'view-main',
              subscribesTo: { sharedFilters: ['site'], respectsSemanticMissing: true, focusEntity: true },
              status: 'ready',
              pinned: false,
              stale: true,
            },
            {
              id: 'card-degraded',
              kind: 'preset',
              title: '降级卡片',
              badge: 'pack-x',
              source: 'domain_pack',
              packId: 'pack-x',
              stageViewId: 'view-main',
              subscribesTo: { sharedFilters: ['site'] },
              status: 'degraded',
              pinned: false,
              stale: false,
            },
            {
              id: 'card-bg-hidden',
              kind: 'preset',
              title: '隐藏视角订阅卡片',
              badge: 'DUCKDB',
              source: 'workspace_local',
              stageViewId: 'view-hidden',
              subscribesTo: { sharedFilters: ['site'], respectsSemanticMissing: true, focusEntity: true },
              status: 'ready',
              pinned: false,
              stale: false,
            },
          ],
          presets: { domainPackCount: 1, workspaceLocalCount: 5 },
          warnings: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/query')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as WorkspaceReportQueryRequest;
        queriedBodies.push(parsed);
        const existing = store.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === parsed.reportId);
        return new Response(JSON.stringify({
          ok: true,
          cached: false,
          stale: false,
          fingerprint: 'fp-1',
          analysisIndexFingerprint: 'idx-fp-1',
          excludeSemanticMissing: parsed.excludeSemanticMissing !== false,
          card: existing ?? {
            id: String(parsed.reportId),
            kind: 'preset',
            title: String(parsed.reportId),
            badge: 'DUCKDB',
            source: 'workspace_local',
            status: 'ready',
            pinned: false,
            stale: false,
          },
          warnings: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    },
  });

  const store = createSessionStageStore(transport);
  await store.getState().loadWorkspaceStage(wsId);
  const initialSlice = store.getState().getWorkspaceSlice(wsId);
  assert.equal(initialSlice.activeStageViewId, 'view-main');
  assert.equal(initialSlice.excludeSemanticMissing, true);
  assert.equal(initialSlice.analysisIndexFingerprint, 'idx-fp-1');
  assert.equal(initialSlice.variableDictionary?.id, 'dict-1');

  // 1. Changing shared filter `site` queries ONLY `card-sub-site` (NOT unsubscribed, NOT stale, NOT degraded, NOT hidden view)
  await store.getState().setSharedFilters(wsId, { site: 'S1' }, { debounceMs: 0 });
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-site']);
  assert.deepEqual(queriedBodies[0]?.sharedFilters, { site: 'S1' });
  assert.equal(queriedBodies[0]?.excludeSemanticMissing, true);

  // 2. Toggling `excludeSemanticMissing` queries ONLY `card-sub-site`
  queriedBodies.splice(0);
  await store.getState().setExcludeSemanticMissing(wsId, false, { debounceMs: 0 });
  assert.equal(store.getState().getWorkspaceSlice(wsId).excludeSemanticMissing, false);
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-site']);
  assert.equal(queriedBodies[0]?.excludeSemanticMissing, false);

  // 3. Focusing an entity with matching key queries ONLY `card-sub-entity`
  queriedBodies.splice(0);
  await store.getState().setFocusedEntity(
    wsId,
    { key: 'record_id', value: 'R-42', label: '记录 R-42' },
    { debounceMs: 0 },
  );
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-entity']);
  assert.deepEqual(queriedBodies[0]?.focusedEntity, { key: 'record_id', value: 'R-42', label: '记录 R-42' });

  // 4. Focusing an entity with an UNMATCHED key triggers ZERO queries
  queriedBodies.splice(0);
  await store.getState().setFocusedEntity(
    wsId,
    { key: 'other_key', value: 'X-1' },
    { debounceMs: 0 },
  );
  assert.equal(queriedBodies.length, 0);

  // 5. Stage actions `set_shared_filters`, `focus_entity`, `switch_stage_view` mutate store & trigger selective refresh
  queriedBodies.splice(0);
  const actFilter = store.getState().applyStageAction(
    wsId,
    { action: 'set_shared_filters', filters: { site: 'S2' }, excludeSemanticMissing: true, readOnly: true },
    { autoRefresh: true },
  );
  assert.equal(actFilter.applied, true);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(store.getState().getWorkspaceSlice(wsId).sharedFilters.site, 'S2');
  assert.equal(store.getState().getWorkspaceSlice(wsId).excludeSemanticMissing, true);
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-site']);

  const actSwitch = store.getState().applyStageAction(
    wsId,
    { action: 'switch_stage_view', stageViewId: 'view-hidden', readOnly: true },
  );
  assert.equal(actSwitch.applied, true);
  assert.equal(store.getState().getWorkspaceSlice(wsId).activeStageViewId, 'view-hidden');

  // After switching to `view-hidden`, changing `site` now refreshes ONLY `card-bg-hidden`!
  queriedBodies.splice(0);
  await store.getState().setSharedFilters(wsId, { site: 'S1' }, { debounceMs: 0 });
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-bg-hidden']);

  // Resetting shared filters restores defaults and clears focused entity
  queriedBodies.splice(0);
  await store.getState().resetSharedFilters(wsId, { debounceMs: 0 });
  const afterReset = store.getState().getWorkspaceSlice(wsId);
  assert.equal(afterReset.focusedEntity, null);
  assert.equal(afterReset.excludeSemanticMissing, true);
  assert.equal(afterReset.sharedFilters.site, 'all');
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-bg-hidden']);
});

test('Stage Context chip payload & prompt prefix stay <= 1 KiB, exclude raw table rows, and honor turn/workspace dismissal', () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-ctx';
  const hugeRows = Array.from({ length: 120 }, (_, idx) => ({
    row_id: `ROW-${idx}`,
    secret_raw_cell: `RAW_TABLE_VALUE_SHOULD_NEVER_APPEAR_${idx}`,
  }));
  useSessionStageStore.getState().seedCards(wsId, [
    {
      id: 'cohort-summary',
      kind: 'preset',
      title: '队列概览',
      badge: 'DUCKDB',
      source: 'workspace_local',
      stageViewId: 'cohort-overview',
      status: 'ready',
      pinned: false,
      stale: false,
      table: { columns: ['row_id', 'secret_raw_cell'], rows: hugeRows, totalRows: 120, truncated: false },
    },
    {
      id: 'trajectory-trend',
      kind: 'preset',
      title: '纵向趋势',
      badge: 'DUCKDB',
      source: 'workspace_local',
      stageViewId: 'cohort-overview',
      status: 'ready',
      pinned: false,
      stale: false,
    },
  ]);
  useSessionStageStore.getState().seedStageState(wsId, {
    loadedOnce: true,
    activeStageViewId: 'cohort-overview',
    stageViews: [
      {
        id: 'cohort-overview',
        title: '纵向队列总览',
        sharedFilters: [
          {
            key: 'site',
            label: '中心',
            type: 'select',
            required: false,
            options: [{ value: 'S1', label: '中心一' }],
          },
        ],
        readOnly: true,
      },
    ],
    sharedFilters: { site: 'S1', note_kw: 'x'.repeat(240) },
    excludeSemanticMissing: true,
    focusedEntity: { key: 'subject_id', value: 'SUBJ-104', label: '受试者 SUBJ-104' },
    selectedVariable: { name: 'SCORE_RAW', label: '原始评分', group: '量表', missingCodes: [-4, 88, 99, 8888, 9999] },
    analysisIndexFingerprint: 'duckdb-fp-9988aabb',
  });
  useSessionStageStore.getState().focusReport(wsId, 'trajectory-trend');

  const slice = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  const payload = buildStageContextChipPayload(wsId, slice);
  assert.ok(payload);
  assert.equal(payload.workspaceId, wsId);
  assert.equal(payload.stageViewId, 'cohort-overview');
  assert.equal(payload.stageViewTitle, '纵向队列总览');
  assert.equal(payload.excludeSemanticMissing, true);
  assert.equal(payload.activeReportId, 'trajectory-trend');
  assert.equal(payload.focusedEntity?.value, 'SUBJ-104');
  assert.equal(payload.selectedVariable?.name, 'SCORE_RAW');
  assert.ok(Buffer.byteLength(JSON.stringify(payload), 'utf8') <= MAX_STAGE_CONTEXT_PREFIX_BYTES);

  const snapshot = buildStageContextSnapshot(wsId, slice);
  assert.ok(snapshot);
  assert.deepEqual(snapshot.visibleCardIds, ['cohort-summary', 'trajectory-trend']);
  assert.ok(snapshot.byteLength <= MAX_STAGE_CONTEXT_PREFIX_BYTES, `expected <= 1024 bytes, got ${snapshot.byteLength}`);
  assert.equal(Buffer.byteLength(snapshot.prefix, 'utf8'), snapshot.byteLength);
  assert.match(snapshot.prefix, /^\[当前工作区舞台上下文\]\n/);
  assert.match(snapshot.prefix, /\n\[\/当前工作区舞台上下文\]$/);
  assert.match(snapshot.prefix, /纵向队列总览/);
  assert.match(snapshot.prefix, /SUBJ-104/);
  assert.match(snapshot.prefix, /SCORE_RAW/);
  assert.match(snapshot.prefix, /trajectory-trend/);
  assert.match(snapshot.prefix, /duckdb-fp-9988aabb/);
  assert.doesNotMatch(snapshot.prefix, /RAW_TABLE_VALUE_SHOULD_NEVER_APPEAR/);

  // Composes cleanly alongside explicit cited reports
  useSessionStageStore.getState().citeReport(wsId, {
    reportId: 'cohort-summary',
    title: '队列概览',
    snapshotSummary: '共 120 行',
  });
  const composedBoth = composeSessionTurnPrompt({
    userText: '请对比异常受试者走势',
    workspaceId: wsId,
    slice: useSessionStageStore.getState().getWorkspaceSlice(wsId),
  });
  assert.match(composedBoth, /^\[当前工作区舞台上下文\][\s\S]*\[\/当前工作区舞台上下文\]\n\n\[已引用工作区报表上下文\][\s\S]*\[\/已引用工作区报表上下文\]\n\n请对比异常受试者走势$/);

  // Round-trip through shared Stage Context codec (`splitUserCitedPrefix` + `parseStageContextBlock`)
  const decodedBoth = splitUserCitedPrefix(composedBoth);
  assert.ok(decodedBoth.stageContext);
  assert.match(decodedBoth.stageContext.view ?? '', /纵向队列总览/);
  assert.equal(decodedBoth.citedCount, 1);
  assert.deepEqual(decodedBoth.citedTitles, ['队列概览']);
  assert.equal(decodedBoth.body, '请对比异常受试者走势');

  // One-click turn dismissal suppresses Stage Context only for current turn, then resets cleanly after send
  useSessionStageStore.getState().dismissStageContextForTurn(wsId);
  const dismissedSlice = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(dismissedSlice.stageContextDismissedForTurn, true);
  assert.equal(buildStageContextPrefix(wsId, dismissedSlice), '');
  const composedTurnDismissed = composeSessionTurnPrompt({
    userText: '本轮不附带舞台态',
    workspaceId: wsId,
    slice: dismissedSlice,
  });
  assert.doesNotMatch(composedTurnDismissed, /\[当前工作区舞台上下文\]/);
  assert.match(composedTurnDismissed, /\[已引用工作区报表上下文\]/);

  // Resetting turn dismissal restores default attachment when workspace toggle is enabled
  useSessionStageStore.getState().resetStageContextTurnDismissal(wsId);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).stageContextDismissedForTurn, false);
  assert.ok(buildStageContextPrefix(wsId, useSessionStageStore.getState().getWorkspaceSlice(wsId)).length > 0);

  // Explicit workspace-level disable stays disabled even after resetStageContextTurnDismissal
  useSessionStageStore.getState().setStageContextEnabled(wsId, false);
  useSessionStageStore.getState().resetStageContextTurnDismissal(wsId);
  assert.equal(buildStageContextPrefix(wsId, useSessionStageStore.getState().getWorkspaceSlice(wsId)), '');

  // Explicit restore re-enables both workspace and turn state
  useSessionStageStore.getState().restoreStageContextForTurn(wsId);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).stageContextEnabled, true);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).stageContextDismissedForTurn, false);
  assert.ok(buildStageContextPrefix(wsId, useSessionStageStore.getState().getWorkspaceSlice(wsId)).length > 0);

  // Unbound workspace returns null / empty prefix
  assert.equal(buildStageContextChipPayload(null, useSessionStageStore.getState().getWorkspaceSlice(null)), null);
  assert.equal(buildStageContextPrefix(null, useSessionStageStore.getState().getWorkspaceSlice(null)), '');
});

test('extractStageEventsFromSessionLog and applyStageAction handle extended actions with agent-updated badges and fail-closed rejection', async () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-ext-actions';
  useSessionStageStore.getState().seedStageState(wsId, {
    loadedOnce: true,
    activeStageViewId: 'overview-v1',
    stageViews: [
      {
        id: 'overview-v1',
        title: '基线总览',
        sharedFilters: [{ key: 'site', label: '中心', type: 'select', required: false, options: [{ value: 'S1', label: 'S1' }, { value: 'S2', label: 'S2' }] }],
        readOnly: true,
      },
      {
        id: 'detail-v2',
        title: '亚组细查',
        sharedFilters: [{ key: 'site', label: '中心', type: 'select', required: false, options: [{ value: 'S1', label: 'S1' }, { value: 'S2', label: 'S2' }] }],
        readOnly: true,
      },
    ],
  });

  const log = [
    JSON.stringify({ type: 'session', id: 'sess-ext' }),
    JSON.stringify({ type: 'user/message', seq: 1, data: { content: '切换到亚组细查并筛选 S2，聚焦 SUBJ-77' } }),
    JSON.stringify({
      type: 'tool/result',
      seq: 2,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'switch_stage_view',
          stageViewId: 'detail-v2',
          read_only: true,
        },
      },
    }),
    JSON.stringify({
      type: 'tool/result',
      seq: 3,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'set_shared_filters',
          filters: { site: 'S2' },
          excludeSemanticMissing: false,
          read_only: true,
        },
      },
    }),
    JSON.stringify({
      type: 'tool/result',
      seq: 4,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'focus_entity',
          entity: { key: 'subject_id', value: 'SUBJ-77', label: '受试者 SUBJ-77' },
          read_only: true,
        },
      },
    }),
    JSON.stringify({
      type: 'tool/result',
      seq: 5,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'set_shared_filters',
          filters: { site: 'S1' },
          writesTruth: true,
        },
      },
    }),
  ].join('\n');

  const extracted = extractStageEventsFromSessionLog(log);
  assert.equal(extracted.length, 4);
  assert.equal(extracted[0]?.action, 'switch_stage_view');
  assert.equal(extracted[0]?.stageViewId, 'detail-v2');
  assert.match(extracted[0]?.summary ?? '', /切换视角/);
  assert.equal(extracted[1]?.action, 'set_shared_filters');
  assert.match(extracted[1]?.summary ?? '', /共享筛选/);
  assert.equal(extracted[2]?.action, 'focus_entity');
  assert.match(extracted[2]?.summary ?? '', /SUBJ-77/);

  useSessionStageStore.getState().ingestSessionLogEvents(wsId, log, { autoRefresh: false });
  const sliceAfter = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(sliceAfter.activeStageViewId, 'detail-v2');
  assert.equal(sliceAfter.sharedFilters.site, 'S2');
  assert.equal(sliceAfter.excludeSemanticMissing, false);
  assert.equal(sliceAfter.focusedEntity?.value, 'SUBJ-77');
  assert.equal(sliceAfter.agentUpdatedSharedFilterKeys.site, true);
  assert.equal(sliceAfter.agentUpdatedSemanticMissing, true);
  assert.equal(sliceAfter.agentUpdatedFocusedEntity, true);
  // Malformed/mutating action (#5) was rejected fail-closed with a non-blocking notice and did NOT overwrite site=S2
  assert.equal(sliceAfter.fallbackNotices.length, 1);
  assert.equal(sliceAfter.actionLog.find((entry) => entry.id === 'sess-ext:stage:5')?.applied, false);

  // Manual user interactions clear corresponding agent-updated markers
  await useSessionStageStore.getState().setSharedFilters(wsId, { site: 'S1' }, { refresh: false });
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).agentUpdatedSharedFilterKeys.site, false);
  await useSessionStageStore.getState().setExcludeSemanticMissing(wsId, true, { refresh: false });
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).agentUpdatedSemanticMissing, false);
  await useSessionStageStore.getState().setFocusedEntity(wsId, null, { refresh: false });
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).agentUpdatedFocusedEntity, false);
});

test('composerPrefillDraft, handleIsolatedPanelReturn, and buildIsolatedPanelInitPayload preserve read-only contracts', () => {
  const wsId = 'ws-panel-helpers';
  const store = createSessionStageStore();
  store.getState().setComposerPrefillDraft(wsId, {
    text: '请解释候选实体 G-42 的排序依据',
    panelId: 'mini-panel-1',
  });
  const pending = store.getState().getWorkspaceSlice(wsId).composerPrefillDraft;
  assert.ok(pending);
  assert.equal(pending.text, '请解释候选实体 G-42 的排序依据');
  store.getState().consumeComposerPrefillDraft(wsId, pending.id);
  assert.equal(store.getState().getWorkspaceSlice(wsId).composerPrefillDraft, null);

  const panelCard: ReportStageCard = {
    id: 'mini-panel-1',
    kind: 'preset',
    title: '网络微面板',
    badge: 'WORKSPACE',
    source: 'workspace_local',
    status: 'ready',
    pinned: false,
    stale: false,
    isolatedPanelUrl: '/workspace-assets/ws-panel-helpers/panels/net.html',
  };
  const coordinator = createWorkbenchPanelCoordinator({
    stageStore: store,
    presentationStore: createPresentationModeStore(),
  });

  const citeResult = coordinator.handlePanelReturn(
    { kind: 'stage', workspaceId: wsId, card: panelCard },
    {
      type: 'phytory:stage-cite',
      panelId: 'mini-panel-1',
      citation: {
        title: '关键节点 G-42',
        summary: '连通度 18，显著富集于模块 M3',
        entityId: 'G-42',
        entityLabel: '节点 G-42',
        fields: { degree: 18, module: 'M3' },
      },
      draftPrompt: '请进一步分析 G-42',
      readOnly: true,
    },
  );
  assert.equal(citeResult.handled, true);
  const citedChip = store.getState().getWorkspaceSlice(wsId).citedReports[0];
  assert.ok(citedChip);
  assert.equal(citedChip.title, '关键节点 G-42');
  assert.match(citedChip.filterSummary ?? '', /degree=18/);
  assert.match(citedChip.snapshotSummary ?? '', /连通度 18/);
  assert.equal(store.getState().getWorkspaceSlice(wsId).composerPrefillDraft?.text, '请进一步分析 G-42');

  let handedOffCard: ReportStageCard | null = null;
  const sendResult = coordinator.handlePanelReturn(
    {
      kind: 'stage',
      workspaceId: wsId,
      card: panelCard,
      onSendReportToCanvas: (card) => {
        handedOffCard = card;
      },
    },
    {
      type: 'phytory:stage-send-canvas',
      panelId: 'mini-panel-1',
      report: {
        id: 'panel-snapshot-1',
        title: '模块 M3 拓扑快照',
        subtitle: '只读微面板投影',
        blocks: [{ id: 's1', kind: 'summary', title: '摘要', markdown: '共 12 个节点。' }],
        provenance: { module: 'M3' },
      },
      readOnly: true,
    },
  );
  assert.equal(sendResult.handled, true);
  assert.ok(handedOffCard);
  const card = handedOffCard as ReportStageCard;
  assert.equal(card.id, 'panel-snapshot-1');
  assert.equal(card.title, '模块 M3 拓扑快照');
  assert.equal(card.blocks?.length, 1);
  assert.equal(card.provenance?.panelId, 'mini-panel-1');
  assert.ok(card.fingerprint);

  const initPayload = buildIsolatedPanelInitPayload({
    reportId: 'mini-panel-1',
    filters: { window: '7d' },
    sharedFilters: { site: 'S1' },
    focusedEntity: { key: 'node', value: 'G-42' },
    excludeSemanticMissing: true,
    focused: true,
    compact: false,
    workspaceId: 'ws-case-01',
    artifactId: 'art-net-01',
  });
  assert.equal(initPayload.readOnly, true);
  assert.equal(initPayload.focused, true);
  assert.equal(initPayload.compact, false);
  assert.equal(initPayload.reportId, 'mini-panel-1');
  assert.equal(initPayload.workspaceId, 'ws-case-01');
  assert.deepEqual(initPayload.assetBases, {
    workspace: '/workspace-assets/ws-case-01/',
    artifact: '/workspace-assets/ws-case-01/.phytory/artifacts/art-net-01/',
  });

  const compactPayload = buildIsolatedPanelInitPayload({
    reportId: 'mini-panel-inline',
    compact: true,
    workspaceId: 'ws-case-01',
  });
  assert.equal(compactPayload.compact, true);
  assert.equal(compactPayload.readOnly, true);
  assert.deepEqual(compactPayload.assetBases, {
    workspace: '/workspace-assets/ws-case-01/',
    artifact: null,
  });

  // Never leak host absolute paths when workspaceId is unsafe
  const derivedPayload = buildIsolatedPanelInitPayload({
    reportId: 'mini-panel-2',
    isolatedPanelUrl: '/workspace-assets/ws-safe/panels/index.html',
    workspaceId: '/srv/host/secret-path',
  });
  assert.equal(derivedPayload.workspaceId, undefined);
  assert.equal('compact' in derivedPayload, false);
  assert.equal(derivedPayload.assetBases, undefined);

  // Empty stage guard (#F7): enterStagePresentation on an empty workspace without an explicit card refuses to enter
  const emptyWs = 'ws-empty-present-guard';
  assert.equal(coordinator.enterStagePresentation(emptyWs), false);
  assert.equal(coordinator.getPresentationState().active, false);
});

test('debounced selective refresh merges queued keys/flags, resolves all pending promises, and propagates rejections cleanly (Finding 7)', async () => {
  const wsId = 'ws-debounce-merge';

  const cardSite: ReportStageCard = {
    id: 'card-site',
    kind: 'preset',
    title: '中心订阅卡',
    badge: 'DUCKDB',
    source: 'workspace_local',
    subscribesTo: { sharedFilters: ['site'], respectsSemanticMissing: false },
    status: 'ready',
    pinned: false,
    stale: false,
  };
  const cardAge: ReportStageCard = {
    id: 'card-age',
    kind: 'preset',
    title: '年龄订阅卡',
    badge: 'DUCKDB',
    source: 'workspace_local',
    subscribesTo: { sharedFilters: ['age'], respectsSemanticMissing: false },
    status: 'ready',
    pinned: false,
    stale: false,
  };
  const cardMissing: ReportStageCard = {
    id: 'card-missing',
    kind: 'preset',
    title: '缺失码订阅卡',
    badge: 'DUCKDB',
    source: 'workspace_local',
    subscribesTo: { respectsSemanticMissing: true },
    status: 'ready',
    pinned: false,
    stale: false,
  };
  const cardEntity: ReportStageCard = {
    id: 'card-entity',
    kind: 'preset',
    title: '聚焦实体订阅卡',
    badge: 'DUCKDB',
    source: 'workspace_local',
    subscribesTo: { focusEntity: true, focusEntityKey: 'subject_id', respectsSemanticMissing: false },
    status: 'ready',
    pinned: false,
    stale: false,
  };

  const queriedIds: string[] = [];
  let shouldThrow = false;
  const baseDebounceTransport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (_input, init) => {
      const request = JSON.parse(String(init?.body ?? '{}')) as WorkspaceReportQueryRequest;
      queriedIds.push(request.reportId);
      const matched = [cardSite, cardAge, cardMissing, cardEntity].find((c) => c.id === request.reportId) ?? cardSite;
      return new Response(
        JSON.stringify({
          ok: true,
          fingerprint: 'fp-debounce',
          card: matched,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const debounceTransport: WorkspaceReportsTransport = {
    ...baseDebounceTransport,
    async fetchQuery(request, options) {
      if (shouldThrow) {
        throw new Error('simulated transport explosion');
      }
      return baseDebounceTransport.fetchQuery(request, options);
    },
  };
  const store = createSessionStageStore(debounceTransport);

  store.getState().seedCards(wsId, [cardSite, cardAge, cardMissing, cardEntity]);
  store.getState().seedStageState(wsId, {
    loadedOnce: true,
    excludeSemanticMissing: true,
  });

  // 1. Fire 4 rapid debounced updates before the 40ms window expires:
  //    site filter -> age filter -> semantic missing toggle -> focus entity
  const p1 = store.getState().setSharedFilters(wsId, { site: 'S2' }, { debounceMs: 40 });
  const p2 = store.getState().setSharedFilters(wsId, { age: { min: 50, max: 70 } }, { debounceMs: 40 });
  const p3 = store.getState().setExcludeSemanticMissing(wsId, false, { debounceMs: 40 });
  const p4 = store.getState().setFocusedEntity(wsId, { key: 'subject_id', value: 'SUBJ-1' }, { debounceMs: 40 });

  // Every single promise MUST resolve (none leaked/hung) within timeout
  const settled = await Promise.race([
    Promise.all([p1, p2, p3, p4]).then(() => 'all-settled'),
    new Promise<string>((resolve) => setTimeout(() => resolve('timed-out'), 500)),
  ]);
  assert.equal(settled, 'all-settled', 'All debounced refresh promises must settle without leaking');
  assert.deepEqual([...queriedIds].sort(), ['card-age', 'card-entity', 'card-missing', 'card-site']);

  // 2. Debounced call followed immediately by debounceMs: 0 flushes merged keys and settles both promises
  queriedIds.length = 0;
  const pDebounced = store.getState().setSharedFilters(wsId, { site: 'S1' }, { debounceMs: 120 });
  const pImmediate = store.getState().setSharedFilters(wsId, { age: { min: 40, max: 60 } }, { debounceMs: 0 });
  const immediateSettled = await Promise.race([
    Promise.all([pDebounced, pImmediate]).then(() => 'both-settled'),
    new Promise<string>((resolve) => setTimeout(() => resolve('timed-out'), 300)),
  ]);
  assert.equal(immediateSettled, 'both-settled');
  assert.deepEqual([...queriedIds].sort(), ['card-age', 'card-site']);

  // 3. Rejection inside underlying transport rejects ALL queued debounced promises cleanly (no unhandled rejections)
  shouldThrow = true;
  await store.getState().setSharedFilters(wsId, { site: 'S3', age: { min: 10, max: 20 } }, { refresh: false });
  const r1 = store.getState().refreshSubscribedVisibleCards(
    wsId,
    { kind: 'shared_filter', keys: ['site'] },
    { debounceMs: 25 },
  );
  const r2 = store.getState().refreshSubscribedVisibleCards(
    wsId,
    { kind: 'shared_filter', keys: ['age'] },
    { debounceMs: 25 },
  );
  const results = await Promise.allSettled([r1, r2]);
  assert.equal(results[0]?.status, 'rejected');
  assert.equal(results[1]?.status, 'rejected');
});

test('Variable Dictionary wires server-side search, group filtering, pagination append, and renders 加载更多 for >200 variables (Finding 9)', async () => {
  const wsId = 'ws-big-dict';

  // Build 1,050 variables across 2 groups so items beyond 200 are unreachable without server-side query/paging
  const allVars = Array.from({ length: 1050 }, (_, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    return {
      name: `VAR_${num}`,
      label: `指标 ${num}`,
      group: idx % 2 === 0 ? 'Group_A' : 'Group_B',
      dataType: 'number' as const,
    };
  });

  const requestedUrls: string[] = [];
  const store = createSessionStageStore(
    createHttpWorkspaceReportsTransport({
      fetchImpl: async (input) => {
        const urlStr = String(input);
        requestedUrls.push(urlStr);
        const parsedUrl = new URL(urlStr, 'http://127.0.0.1');
        const dictQuery = (parsedUrl.searchParams.get('dictQuery') ?? '').trim().toLowerCase();
        const dictGroup = (parsedUrl.searchParams.get('dictGroup') ?? '').trim().toLowerCase();
        const dictOffset = Number.parseInt(parsedUrl.searchParams.get('dictOffset') ?? '0', 10) || 0;
        const dictLimit = Number.parseInt(parsedUrl.searchParams.get('dictLimit') ?? '200', 10) || 200;

        const matched = allVars.filter((v) => {
          if (dictGroup && v.group.toLowerCase() !== dictGroup) return false;
          if (!dictQuery) return true;
          return v.name.toLowerCase().includes(dictQuery) || v.label.toLowerCase().includes(dictQuery);
        });
        const sliced = matched.slice(dictOffset, dictOffset + dictLimit);
        const truncated = dictOffset + sliced.length < matched.length;

        return new Response(JSON.stringify({
          schemaVersion: 'workspace-report-stage/2',
          workspaceId: wsId,
          workspaceBound: true,
          cards: [],
          presets: { domainPackCount: 0, workspaceLocalCount: 0 },
          stageViews: [],
          defaultStageViewId: null,
          sharedFilters: [],
          excludeSemanticMissingDefault: true,
          analysisIndexFingerprint: null,
          analysisIndexes: [],
          variableDictionary: {
            id: 'big-cohort-dict',
            title: '千变量研究字典',
            totalVariables: allVars.length,
            matchedVariables: matched.length,
            returnedVariables: sliced.length,
            offset: dictOffset,
            limit: dictLimit,
            truncated,
            defaultMissingCodes: [{ code: -4, label: '未采集' }],
            groups: ['Group_A', 'Group_B'],
            variables: sliced,
          },
          variableDictionaries: [{ id: 'big-cohort-dict', title: '千变量研究字典', totalVariables: allVars.length, defaultMissingCodeCount: 1 }],
          warnings: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    }),
  );

  // 1. Initial load gets first 200 of 1,050 variables with hasMore === true
  await store.getState().loadWorkspaceStage(wsId, { forceRefresh: true });
  const initialDict = store.getState().getWorkspaceSlice(wsId).variableDictionary;
  assert.ok(initialDict);
  assert.equal(initialDict.totalVariables, 1050);
  assert.equal(initialDict.variables.length, 200);
  assert.equal(initialDict.hasMore, true);

  // 2. Load more (append page 2: offset 200, limit 200) -> 400 variables in store, still hasMore === true
  const page2 = await store.getState().queryVariableDictionary(wsId, {
    dictOffset: 200,
    dictLimit: 200,
    append: true,
  });
  assert.ok(page2);
  assert.equal(page2.variables.length, 400);
  assert.equal(page2.variables[0]?.name, 'VAR_0001');
  assert.equal(page2.variables[399]?.name, 'VAR_0400');
  assert.equal(page2.hasMore, true);

  // 3. Server-side search finds VAR_0950 beyond initial 200-item slice
  const searchRes = await store.getState().queryVariableDictionary(wsId, {
    dictQuery: 'VAR_0950',
    dictOffset: 0,
    dictLimit: 200,
    append: false,
  });
  assert.ok(searchRes);
  assert.equal(searchRes.matchedVariables, 1);
  assert.deepEqual(searchRes.variables.map((v) => v.name), ['VAR_0950']);
  assert.equal(searchRes.hasMore, false);
  assert.ok(requestedUrls.some((u) => u.includes('dictQuery=VAR_0950')));

  // 4. Server-side search with 0 matches still preserves valid dictionary metadata (does not collapse to error fallback)
  const emptyRes = await store.getState().queryVariableDictionary(wsId, {
    dictQuery: 'DOES_NOT_EXIST_9999',
    dictOffset: 0,
    dictLimit: 200,
    append: false,
  });
  assert.ok(emptyRes);
  assert.equal(emptyRes.matchedVariables, 0);
  assert.equal(emptyRes.variables.length, 0);
  assert.equal(emptyRes.totalVariables, 1050);

  // 5. Render StageVariableDictionaryBlockView with truncated dictionary -> renders `加载更多` button;
  //    render with 0-match server slice -> keeps search input mounted instead of collapsing to fallback
  const React = await import('react');
  const { StageVariableDictionaryBlockView } = await import('../session/stage-blocks.tsx');
  const truncatedSlice: VariableDictionarySlice = initialDict;
  const htmlWithMore = await renderTsxToStaticMarkup(
    React.createElement(StageVariableDictionaryBlockView, {
      cardId: 'workspace-dictionary',
      payload: truncatedSlice,
      workspaceDictionary: truncatedSlice,
      focused: true,
      locale: 'zh',
      onQueryVariableDictionary: () => {},
    }),
  );
  assert.match(htmlWithMore, /data-dict-load-more=""/);
  assert.match(htmlWithMore, /加载更多/);

  const htmlZeroMatches = await renderTsxToStaticMarkup(
    React.createElement(StageVariableDictionaryBlockView, {
      cardId: 'workspace-dictionary',
      payload: emptyRes,
      workspaceDictionary: emptyRes,
      focused: true,
      locale: 'zh',
      onQueryVariableDictionary: () => {},
    }),
  );
  assert.match(htmlZeroMatches, /data-dict-search-input=""/);
  assert.doesNotMatch(htmlZeroMatches, /data-report-block-fallback=/);
});

test('live emit_composed_report card IDs match host /list extracted artifact IDs without duplicating cards on refresh', async () => {
  const wsId = 'ws-id-parity';

  const logText = [
    JSON.stringify({ type: 'session', id: 'sess-live-1', cwd: '/workspace/demo' }),
    JSON.stringify({ type: 'user/message', seq: 1, data: { content: '输出组合结论' } }),
    JSON.stringify({
      type: 'tool/result',
      seq: 2,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'emit_composed_report',
          read_only: true,
          report: {
            id: 'composed-1',
            title: '显式 ID 组合报表',
            blocks: [{ id: 's1', kind: 'summary', markdown: '结论一。' }],
          },
        },
      },
    }),
    JSON.stringify({
      type: 'tool/result',
      seq: 3,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'emit_composed_report',
          read_only: true,
          report: {
            title: '匿名组合报表',
            blocks: [{ id: 's2', kind: 'summary', markdown: '结论二。' }],
          },
        },
      },
    }),
  ].join('\n');

  const hostCards = extractSessionArtifactCards(logText, { updatedAt: 1700000000000 });
  const store = createSessionStageStore(
    createHttpWorkspaceReportsTransport({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            workspaceId: wsId,
            cards: hostCards,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    }),
  );

  // 1. Live ingestion produces canonical `artifact:...` IDs
  const events = store.getState().ingestSessionLogEvents(wsId, logText, { autoRefresh: false });
  assert.deepEqual(events.map((e) => e.reportId), ['artifact:composed-1', 'artifact:sess-live-1-composed-3']);
  const liveIds = store.getState().getWorkspaceSlice(wsId).cards.map((c) => c.id).sort();
  assert.deepEqual(liveIds, ['artifact:composed-1', 'artifact:sess-live-1-composed-3']);

  // 2. Host `/list` refresh returns artifacts extracted by the exact same protocol decoder -> zero duplicates
  assert.deepEqual(hostCards.map((c) => c.id).sort(), liveIds);

  await store.getState().loadWorkspaceStage(wsId, { forceRefresh: true });
  const afterRefreshCards = store.getState().getWorkspaceSlice(wsId).cards;
  assert.equal(afterRefreshCards.length, 2);
  assert.deepEqual(afterRefreshCards.map((c) => c.id).sort(), ['artifact:composed-1', 'artifact:sess-live-1-composed-3']);
});

async function createRealHostStageTransportBridge(wsId: string, wsDir: string, stateDir: string): Promise<{
  transport: WorkspaceReportsTransport;
  getSqlQueryCalls: () => number;
  getListCalls: () => number;
  dispose: () => Promise<void>;
}> {
  let sqlQueryCalls = 0;
  let listCalls = 0;
  const reportsMod = (await import(new URL('../../dsh/workspace-reports.mjs', import.meta.url).href)) as {
    createWorkspaceReportsHandler: (ctx: unknown, config?: Record<string, unknown>) => (req: unknown, res: unknown) => Promise<void>;
  };
  const genMod = (await import(new URL('../../dsh/generative-artifacts.mjs', import.meta.url).href)) as {
    createGenerativeArtifactsService: (ctx: unknown, config?: Record<string, unknown>) => { dispose: () => Promise<void> };
    createGenerativeArtifactsHandler: (ctx: unknown, config?: Record<string, unknown>, svc?: unknown) => (req: unknown, res: unknown) => Promise<void>;
  };
  const ctx = {
    workspaceRegistry: {
      get: (id: string) => (id === wsId ? { id, path: wsDir } : undefined),
    },
  };
  const artifactService = genMod.createGenerativeArtifactsService(ctx, { stateDir });
  const reportsHandler = reportsMod.createWorkspaceReportsHandler(ctx, {
    generativeArtifactsService: artifactService,
  });
  const artifactsHandler = genMod.createGenerativeArtifactsHandler(ctx, { stateDir }, artifactService);

  const transport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (input, init) => {
      const parsed = new URL(String(input), 'http://127.0.0.1:3080');
      const method = (init?.method ?? 'GET').toUpperCase();
      if (parsed.pathname.endsWith('/reports/query')) sqlQueryCalls += 1;
      if (parsed.pathname.endsWith('/reports/list')) listCalls += 1;
      const rawBody = typeof init?.body === 'string' ? init.body : null;
      const req = Readable.from(rawBody === null ? [] : [rawBody]) as Readable & {
        method: string;
        url: string;
        headers: Record<string, string>;
      };
      req.method = method;
      req.url = `${parsed.pathname}${parsed.search}`;
      req.headers = {
        host: '127.0.0.1:3080',
        ...(method !== 'GET' ? { origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' } : {}),
      };
      const chunks: Buffer[] = [];
      let status = 200;
      let headers: Record<string, string> = {};
      const res = {
        writeHead(s: number, h: Record<string, string> = {}) {
          status = s;
          headers = h;
        },
        end(chunk?: string | Buffer) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        },
      };
      const targetHandler = parsed.pathname.includes('/generative-artifacts/')
        ? artifactsHandler
        : reportsHandler;
      await targetHandler(req, res);
      return new Response(Buffer.concat(chunks).toString('utf8'), { status, headers });
    },
  });

  return {
    transport,
    getSqlQueryCalls: () => sqlQueryCalls,
    getListCalls: () => listCalls,
    dispose: () => artifactService.dispose(),
  };
}

test('Slice 5 (#249): viewId live creation focuses Stage, subsequent revisions update in place with bounded Undo/Redo stack, and Save to Workspace Views persists .phytory/views/<viewId>.json without triggering SQL /query', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'phytory-stage-slice5-'));
  try {
    const wsId = 'ws-view-evolution';
    const wsDir = join(rootDir, wsId);
    await mkdir(wsDir, { recursive: true });
    const bridge = await createRealHostStageTransportBridge(wsId, wsDir, join(rootDir, 'state'));

    const store = createSessionStageStore(bridge.transport);
    await store.getState().loadWorkspaceStage(wsId);

    // 1. Creating a new viewId adds and focuses it on Workspace Report Stage
    const v1Code = 'k = KpiStrip([{ label: "N", value: "120" }], "第一版")\nroot = Stack([k])';
    const r1 = store.getState().upsertGenerativeStageView(wsId, {
      viewId: 'cohort-overview',
      title: '队列总览 v1',
      code: v1Code,
      sessionId: 'sess-1',
      eventId: 'fence:sess-1:t0:b0',
    });
    assert.equal(r1.applied, true);
    let slice = store.getState().getWorkspaceSlice(wsId);
    assert.equal(slice.focusedReportId, 'cohort-overview');
    const idxBefore = slice.cards.findIndex((c) => c.id === 'cohort-overview');
    assert.ok(idxBefore >= 0);
    const fpV1 = slice.cards[idxBefore]!.fingerprint;
    assert.ok(fpV1);

    // Pin it and unfocus to verify in-place preservation on v2
    store.getState().togglePinReport(wsId, 'cohort-overview', true);
    store.getState().focusReport(wsId, null);

    // 2. Subsequent revision with the same viewId updates IN PLACE and pushes v1 onto undo stack
    const v2Code = 'k = KpiStrip([{ label: "N", value: "240" }], "第二版")\nroot = Stack([k])';
    const r2 = store.getState().upsertGenerativeStageView(wsId, {
      viewId: 'cohort-overview',
      title: '队列总览 v2',
      code: v2Code,
      sessionId: 'sess-1',
      eventId: 'fence:sess-1:t1:b0',
    });
    assert.equal(r2.applied, true);
    slice = store.getState().getWorkspaceSlice(wsId);
    const idxAfter = slice.cards.findIndex((c) => c.id === 'cohort-overview');
    assert.equal(idxAfter, idxBefore, 'viewId revision must update card in place');
    assert.equal(slice.cards[idxAfter]!.title, '队列总览 v2');
    assert.equal(slice.cards[idxAfter]!.pinned, true);
    assert.notEqual(slice.cards[idxAfter]!.fingerprint, fpV1);

    let meta = store.getState().getStageViewVersionMeta(wsId, 'cohort-overview');
    assert.deepEqual(
      { v: meta?.versionNumber, total: meta?.totalVersions, undo: meta?.canUndo, redo: meta?.canRedo },
      { v: 2, total: 2, undo: true, redo: false },
    );

    // 3. One-click Undo reverts to v1; re-ingesting same settled fence eventId does NOT clobber Undo
    assert.equal(store.getState().undoStageViewRevision(wsId, 'cohort-overview'), true);
    slice = store.getState().getWorkspaceSlice(wsId);
    assert.equal(slice.cards[idxAfter]!.title, '队列总览 v1');
    assert.equal(slice.cards[idxAfter]!.fingerprint, fpV1);

    store.getState().upsertGenerativeStageView(wsId, {
      viewId: 'cohort-overview',
      title: '队列总览 v2',
      code: v2Code,
      sessionId: 'sess-1',
      eventId: 'fence:sess-1:t1:b0',
    });
    assert.equal(
      store.getState().getWorkspaceSlice(wsId).cards[idxAfter]!.title,
      '队列总览 v1',
      'duplicate settled fence eventId must not clobber user Undo state',
    );

    // Redo restores v2
    assert.equal(store.getState().redoStageViewRevision(wsId, 'cohort-overview'), true);
    assert.equal(store.getState().getWorkspaceSlice(wsId).cards[idxAfter]!.title, '队列总览 v2');

    // 4. Bounded version stack cap (MAX_STAGE_VIEW_REVISIONS = 16)
    for (let i = 3; i <= 20; i++) {
      store.getState().applyStageAction(wsId, {
        action: 'emit_composed_report',
        viewId: 'cohort-overview',
        title: `队列总览 v${i}`,
        blocks: [
          {
            id: 'gen-1',
            kind: 'generative_layout',
            payload: { code: `k = KpiStrip([{ label: "Rev", value: "${i}" }])\nroot = Stack([k])` },
          },
        ],
      });
    }
    meta = store.getState().getStageViewVersionMeta(wsId, 'cohort-overview');
    assert.equal(meta?.totalVersions, 16);
    assert.equal(meta?.versionNumber, 16);

    // 5. Save to Workspace Views persists .phytory/views/cohort-overview.json on real mkdtemp host and reloads as non-SQL Preset
    const saveRes = await store.getState().saveStageViewToWorkspace(wsId, 'cohort-overview');
    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.relativePath, '.phytory/views/cohort-overview.json');
    const savedOnDisk = JSON.parse(await readFile(join(wsDir, '.phytory', 'views', 'cohort-overview.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(savedOnDisk.viewId, 'cohort-overview');
    assert.equal(savedOnDisk.readOnly, true);
    meta = store.getState().getStageViewVersionMeta(wsId, 'cohort-overview');
    assert.equal(meta?.isSaved, true);

    // Fresh store hydration loads saved view from real host /list without triggering SQL queryReport
    const freshStore = createSessionStageStore(bridge.transport);
    await freshStore.getState().loadWorkspaceStage(wsId);
    const reloadedCard = freshStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === 'cohort-overview');
    assert.ok(reloadedCard);
    assert.equal(reloadedCard.kind, 'preset');
    assert.equal(reloadedCard.source, 'workspace_view');
    assert.equal(isQueryablePresetCard(reloadedCard), false);
    assert.equal(bridge.getSqlQueryCalls(), 0);

    await bridge.dispose();
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('Ticket #257: saving a micro-app artifact view routes through session-stage-store & /reports/save-view, invalidates listCacheByWorkspace, updates saved state, and matches host /list ReportStageCard shape', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'phytory-stage-257-'));
  try {
    const wsId = 'ws-microapp-257';
    const wsDir = join(rootDir, wsId);
    const artifactDir = join(wsDir, '.phytory', 'artifacts', 'flow-field');
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      join(artifactDir, 'index.html'),
      '<!doctype html><html><head><title>二维流场微应用</title></head><body><canvas id="c"></canvas></body></html>',
      'utf8',
    );
    await writeFile(join(artifactDir, 'sim.js'), 'const DT = 0.02;\n', 'utf8');

    const bridge = await createRealHostStageTransportBridge(wsId, wsDir, join(rootDir, 'state'));
    const store = createSessionStageStore(bridge.transport);
    const { emitGenerativeArtifactToStage, subscribeGenerativeArtifactRevision } = await import('./generative-artifacts-client.ts');

    // 1. Prime listCacheByWorkspace with initial /list (0 saved views yet)
    await store.getState().loadWorkspaceStage(wsId);
    assert.equal(bridge.getListCalls(), 1);
    await store.getState().loadWorkspaceStage(wsId);
    assert.equal(bridge.getListCalls(), 1, 'TTL listCacheByWorkspace should serve cached list before save');

    // 2. Project micro-app onto stage via browser turn-end projection & verify store-backed revision tracking
    const revEvents: number[] = [];
    const unsub = subscribeGenerativeArtifactRevision(wsId, 'flow-field', (rev) => revEvents.push(rev), store);
    const emitted = emitGenerativeArtifactToStage({
      workspaceId: wsId,
      descriptor: {
        artifactId: 'flow-field',
        viewId: 'flow-field-view',
        title: '二维流场微应用',
        description: '实时切片与涡核追踪微应用',
        entry: 'index.html',
      },
      revision: 1,
      stageStore: store,
      pin: true,
      focus: true,
    });
    assert.equal(emitted.applied, true);
    assert.ok(emitted.card);
    assert.equal(emitted.card.viewId, 'flow-field-view');
    assert.equal(emitted.card.provenance?.artifactPath, '.phytory/artifacts/flow-field/index.html');
    assert.equal(
      emitted.card.provenance?.panelUrl,
      '/workspace-assets/ws-microapp-257/.phytory/artifacts/flow-field/index.html?rev=1',
    );
    assert.deepEqual(revEvents, [1]);

    // 3. Save micro-app view directly via session-stage-store (passes confirmed: true, rejects reserved slugs)
    const reservedAttempt = await store.getState().saveStageViewToWorkspace(wsId, 'stage', {
      artifactId: 'flow-field',
      viewId: 'stage',
      title: '试图覆盖 stage.json',
    });
    assert.equal(reservedAttempt.ok, false);

    const savedRes = await store.getState().saveStageViewToWorkspace(wsId, 'flow-field-view');
    assert.equal(savedRes.ok, true, savedRes.error);
    assert.equal(savedRes.relativePath, '.phytory/views/flow-field-view.json');

    // Saved card state & version meta update immediately inside session-stage-store
    const metaAfterSave = store.getState().getStageViewVersionMeta(wsId, 'flow-field-view');
    assert.equal(metaAfterSave?.isSaved, true);
    const liveSavedCard = store.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === 'flow-field-view')!;
    assert.equal(liveSavedCard.source, 'workspace_view');
    assert.equal(liveSavedCard.viewId, 'flow-field-view');

    // 4. listCacheByWorkspace was invalidated: loadWorkspaceStage() WITHOUT forceRefresh fetches fresh /list from host!
    await store.getState().loadWorkspaceStage(wsId);
    assert.equal(bridge.getListCalls(), 2, 'saveStageViewToWorkspace must invalidate listCacheByWorkspace');

    // 5. Fresh store hydrating from host /list emits identical ReportStageCard shape (top-level viewId & provenance)
    const freshStore = createSessionStageStore(bridge.transport);
    await freshStore.getState().loadWorkspaceStage(wsId);
    const hydratedCard = freshStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === 'flow-field-view')!;
    assert.ok(hydratedCard);
    assert.equal(hydratedCard.id, emitted.card.id);
    assert.equal(hydratedCard.viewId, emitted.card.viewId);
    assert.equal(hydratedCard.kind, emitted.card.kind);
    assert.equal(hydratedCard.isolatedPanelUrl, emitted.card.isolatedPanelUrl);
    assert.equal(hydratedCard.provenance?.artifactId, emitted.card.provenance?.artifactId);
    assert.equal(hydratedCard.provenance?.viewId, emitted.card.provenance?.viewId);
    assert.equal(hydratedCard.provenance?.artifactPath, emitted.card.provenance?.artifactPath);
    assert.equal(hydratedCard.provenance?.panelUrl, emitted.card.provenance?.panelUrl);
    assert.equal(hydratedCard.provenance?.entryUrl, emitted.card.provenance?.entryUrl);

    // 6. Store-owned inspect + rollback updates revision state & resets cleanly on store.reset()
    await writeFile(join(artifactDir, 'sim.js'), 'const DT = 0.005;\n', 'utf8');
    const inspectedV2 = await store.getState().inspectGenerativeArtifact({ workspaceId: wsId, artifactId: 'flow-field' });
    assert.equal(inspectedV2.ok, true);
    if (inspectedV2.ok) assert.equal(inspectedV2.artifact.revision, 2);
    const rolledBack = await store.getState().rollbackGenerativeArtifact({ workspaceId: wsId, artifactId: 'flow-field' });
    assert.equal(rolledBack.ok, true);
    if (rolledBack.ok) assert.equal(rolledBack.artifact.revision, 3);
    assert.deepEqual(revEvents, [1, 2, 3]);

    unsub();
    store.getState().reset();
    assert.deepEqual(store.getState().artifactRevisionsByKey, {});
    await bridge.dispose();
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
