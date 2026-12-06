import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  DomainStageActionDef,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  buildCardFromIsolatedPanelSendCanvas,
  buildCitedReportsContextPrefix,
  buildIsolatedPanelCitationChip,
  buildReportCitationChip,
  buildStageContextChipPayload,
  buildStageContextPrefix,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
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

test('selective cross-card subscription refresh queries ONLY visible ready non-stale subscribed cards', async () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-linked';
  const queriedBodies: Array<Record<string, unknown>> = [];

  const mockClient = createWorkspaceReportsClient({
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
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        queriedBodies.push(parsed);
        const existing = useSessionStageStore.getState().getWorkspaceSlice(wsId).cards.find((c) => c.id === parsed.reportId);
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

  await useSessionStageStore.getState().loadWorkspaceStage(wsId, { client: mockClient });
  const initialSlice = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(initialSlice.activeStageViewId, 'view-main');
  assert.equal(initialSlice.excludeSemanticMissing, true);
  assert.equal(initialSlice.analysisIndexFingerprint, 'idx-fp-1');
  assert.equal(initialSlice.variableDictionary?.id, 'dict-1');

  // 1. Changing shared filter `site` queries ONLY `card-sub-site` (NOT unsubscribed, NOT stale, NOT degraded, NOT hidden view)
  await useSessionStageStore.getState().setSharedFilters(wsId, { site: 'S1' }, { client: mockClient, debounceMs: 0 });
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-site']);
  assert.deepEqual(queriedBodies[0]?.sharedFilters, { site: 'S1' });
  assert.equal(queriedBodies[0]?.excludeSemanticMissing, true);

  // 2. Toggling `excludeSemanticMissing` queries ONLY `card-sub-site`
  queriedBodies.splice(0);
  await useSessionStageStore.getState().setExcludeSemanticMissing(wsId, false, { client: mockClient, debounceMs: 0 });
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).excludeSemanticMissing, false);
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-site']);
  assert.equal(queriedBodies[0]?.excludeSemanticMissing, false);

  // 3. Focusing an entity with matching key queries ONLY `card-sub-entity`
  queriedBodies.splice(0);
  await useSessionStageStore.getState().setFocusedEntity(
    wsId,
    { key: 'record_id', value: 'R-42', label: '记录 R-42' },
    { client: mockClient, debounceMs: 0 },
  );
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-entity']);
  assert.deepEqual(queriedBodies[0]?.focusedEntity, { key: 'record_id', value: 'R-42', label: '记录 R-42' });

  // 4. Focusing an entity with an UNMATCHED key triggers ZERO queries
  queriedBodies.splice(0);
  await useSessionStageStore.getState().setFocusedEntity(
    wsId,
    { key: 'other_key', value: 'X-1' },
    { client: mockClient, debounceMs: 0 },
  );
  assert.equal(queriedBodies.length, 0);

  // 5. Stage actions `set_shared_filters`, `focus_entity`, `switch_stage_view` mutate store & trigger selective refresh
  queriedBodies.splice(0);
  const actFilter = useSessionStageStore.getState().applyStageAction(
    wsId,
    { action: 'set_shared_filters', filters: { site: 'S2' }, excludeSemanticMissing: true, readOnly: true },
    { autoRefresh: true, client: mockClient },
  );
  assert.equal(actFilter.applied, true);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).sharedFilters.site, 'S2');
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).excludeSemanticMissing, true);
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-sub-site']);

  const actSwitch = useSessionStageStore.getState().applyStageAction(
    wsId,
    { action: 'switch_stage_view', stageViewId: 'view-hidden', readOnly: true },
  );
  assert.equal(actSwitch.applied, true);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).activeStageViewId, 'view-hidden');

  // After switching to `view-hidden`, changing `site` now refreshes ONLY `card-bg-hidden`!
  queriedBodies.splice(0);
  await useSessionStageStore.getState().setSharedFilters(wsId, { site: 'S1' }, { client: mockClient, debounceMs: 0 });
  assert.deepEqual(queriedBodies.map((b) => b.reportId), ['card-bg-hidden']);

  // Resetting shared filters restores defaults and clears focused entity
  queriedBodies.splice(0);
  await useSessionStageStore.getState().resetSharedFilters(wsId, { client: mockClient, debounceMs: 0 });
  const afterReset = useSessionStageStore.getState().getWorkspaceSlice(wsId);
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

test('composerPrefillDraft and isolated panel snapshot/citation builders preserve read-only contracts', () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-panel-helpers';
  useSessionStageStore.getState().setComposerPrefillDraft(wsId, {
    text: '请解释候选实体 G-42 的排序依据',
    panelId: 'mini-panel-1',
  });
  const pending = useSessionStageStore.getState().getWorkspaceSlice(wsId).composerPrefillDraft;
  assert.ok(pending);
  assert.equal(pending.text, '请解释候选实体 G-42 的排序依据');
  useSessionStageStore.getState().consumeComposerPrefillDraft(wsId, pending.id);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).composerPrefillDraft, null);

  const chip = buildIsolatedPanelCitationChip(
    {
      id: 'mini-panel-1',
      title: '网络微面板',
      badge: 'metrics-pack',
    },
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
  assert.equal(chip.title, '关键节点 G-42');
  assert.match(chip.filterSummary ?? '', /degree=18/);
  assert.match(chip.snapshotSummary ?? '', /连通度 18/);

  const card = buildCardFromIsolatedPanelSendCanvas(
    {
      id: 'mini-panel-1',
      badge: 'metrics-pack',
      source: 'domain_pack',
      packId: 'metrics-pack',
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
    useSessionStageStore.getState().getWorkspaceSlice(wsId),
  );
  assert.ok(card);
  assert.equal(card.id, 'panel-snapshot-1');
  assert.equal(card.title, '模块 M3 拓扑快照');
  assert.equal(card.blocks?.length, 1);
  assert.equal(card.provenance?.panelId, 'mini-panel-1');
  assert.ok(card.fingerprint);
});
