import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
  buildReportCitationChip,
  buildStageContextChipPayload,
  buildStageContextPrefix,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
  createSessionStageStore,
  extractStageEventsFromSessionLog,
  splitUserCitedPrefix,
  useSessionStageStore,
} from './session-stage-store.ts';
import {
  buildIsolatedPanelInitPayload,
  createStageFullscreenStore,
  createWorkbenchPanelCoordinator,
} from './isolated-panel-coordinator.ts';
import { renderTsxToStaticMarkup } from './test-tsx-ssr.ts';
import {
  createHttpWorkspaceReportsTransport,
  type VariableDictionarySlice,
  type WorkspaceReportsTransport,
} from './workspace-reports-client.ts';

const SAVED_VIEW_CARD: ReportStageCard = {
  id: 'throughput-trend',
  kind: 'saved_view',
  title: '批次吞吐与失败率趋势',
  badge: '已保存视图',
  source: 'workspace_view',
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

test('applyStageAction handles base actions cleanly and rejects retired set_report_filters fail-closed', async () => {
  const wsId = 'ws-perf';
  const store = createSessionStageStore(
    createHttpWorkspaceReportsTransport({
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, cards: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    }),
  );
  store.getState().seedCards(wsId, [SAVED_VIEW_CARD]);

  // Move to artifacts tab so saved_view card is currently hidden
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

  // 2. Retired set_report_filters fails closed
  const retiredFilterRes = store.getState().applyStageAction(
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
  assert.equal(retiredFilterRes.applied, false);
  assert.ok(retiredFilterRes.fallbackNotice);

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
  useSessionStageStore.getState().seedCards(wsId, [SAVED_VIEW_CARD]);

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

  // Retired set_report_filters -> fail-closed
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

  const chip = buildReportCitationChip(SAVED_VIEW_CARD, {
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

test('shared filters, semantic missing toggle, focus entity, and stage view switching update store state cleanly', async () => {
  const wsId = 'ws-linked';

  const transport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (input) => {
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
              kind: 'saved_view',
              title: '订阅中心与缺失码卡片',
              badge: '已保存视图',
              source: 'workspace_view',
              stageViewId: 'view-main',
              span: 'wide',
              subscribesTo: { sharedFilters: ['site'], respectsSemanticMissing: true },
              status: 'ready',
              pinned: false,
              stale: false,
            },
            {
              id: 'card-sub-entity',
              kind: 'saved_view',
              title: '订阅实体卡片',
              badge: '已保存视图',
              source: 'workspace_view',
              stageViewId: 'view-main',
              span: 'compact',
              subscribesTo: { focusEntity: true, focusEntityKey: 'record_id', respectsSemanticMissing: false },
              status: 'ready',
              pinned: false,
              stale: false,
            },
            {
              id: 'card-bg-hidden',
              kind: 'saved_view',
              title: '隐藏视角订阅卡片',
              badge: '已保存视图',
              source: 'workspace_view',
              stageViewId: 'view-hidden',
              subscribesTo: { sharedFilters: ['site'], respectsSemanticMissing: true, focusEntity: true },
              status: 'ready',
              pinned: false,
              stale: false,
            },
          ],
          savedViews: { count: 3 },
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

  // 1. Shared filters, semantic missing toggle, and focused entity update stage slice
  await store.getState().setSharedFilters(wsId, { site: 'S1' });
  assert.equal(store.getState().getWorkspaceSlice(wsId).sharedFilters.site, 'S1');

  await store.getState().setExcludeSemanticMissing(wsId, false);
  assert.equal(store.getState().getWorkspaceSlice(wsId).excludeSemanticMissing, false);

  await store.getState().setFocusedEntity(wsId, { key: 'record_id', value: 'R-42', label: '记录 R-42' });
  assert.deepEqual(store.getState().getWorkspaceSlice(wsId).focusedEntity, { key: 'record_id', value: 'R-42', label: '记录 R-42' });

  // 2. Stage actions `set_shared_filters`, `focus_entity` mutate store cleanly; retired `switch_stage_view` is rejected fail-closed
  const actFilter = store.getState().applyStageAction(
    wsId,
    { action: 'set_shared_filters', filters: { site: 'S2' }, excludeSemanticMissing: true, readOnly: true },
  );
  assert.equal(actFilter.applied, true);
  assert.equal(store.getState().getWorkspaceSlice(wsId).sharedFilters.site, 'S2');
  assert.equal(store.getState().getWorkspaceSlice(wsId).excludeSemanticMissing, true);

  const prevViewId = store.getState().getWorkspaceSlice(wsId).activeStageViewId;
  const actSwitch = store.getState().applyStageAction(
    wsId,
    { action: 'switch_stage_view', stageViewId: 'view-hidden', readOnly: true },
  );
  assert.equal(actSwitch.applied, false);
  assert.equal(store.getState().getWorkspaceSlice(wsId).activeStageViewId, prevViewId);

  // 3. Resetting shared filters restores defaults and clears focused entity
  await store.getState().resetSharedFilters(wsId);
  const afterReset = store.getState().getWorkspaceSlice(wsId);
  assert.equal(afterReset.focusedEntity, null);
  assert.equal(afterReset.excludeSemanticMissing, true);
  assert.equal(afterReset.sharedFilters.site, 'all');
});

test('Stage Context chip payload & prompt prefix stay <= 1 KiB, exclude raw table rows, and honor turn/workspace dismissal', async () => {
  useSessionStageStore.getState().reset();
  const wsId = 'ws-ctx';
  const hugeRows = Array.from({ length: 120 }, (_, idx) => ({
    row_id: `ROW-${idx}`,
    secret_raw_cell: `RAW_TABLE_VALUE_SHOULD_NEVER_APPEAR_${idx}`,
  }));
  useSessionStageStore.getState().seedCards(wsId, [
    {
      id: 'cohort-summary',
      kind: 'saved_view',
      title: '队列概览',
      badge: '已保存视图',
      source: 'workspace_view',
      stageViewId: 'cohort-overview',
      status: 'ready',
      pinned: false,
      stale: false,
      table: { columns: ['row_id', 'secret_raw_cell'], rows: hugeRows, totalRows: 120, truncated: false },
    },
    {
      id: 'trajectory-trend',
      kind: 'saved_view',
      title: '纵向趋势',
      badge: '已保存视图',
      source: 'workspace_view',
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

  // UI display formatting strips internal IDs (stageViewId, analysisIndexFingerprint, card IDs) and localizes EN labels (#328)
  const { formatStageContextDisplay } = await import('./session-stage/stage-context.ts');
  const enDisplay = formatStageContextDisplay(
    {
      summaryLine: 'raw',
      view: 'Cohort Overview (cohort_overview_v2)',
      missingMode: '已排除',
      sharedFilters: 'cohort=all',
      focusedEntity: 'subj-1',
      selectedVariable: 'BMI (Body Mass Index; missing codes: -99)',
      activeReport: 'rep-internal-99',
      visibleCards: 'rep-a, rep-b',
      indexFingerprint: 'sha256:abcdef',
      rawLines: ['视角：Cohort Overview (cohort_overview_v2)', '活跃卡片：rep-internal-99', '索引指纹：sha256:abcdef'],
    },
    'en',
  );
  const joinedEn = [enDisplay.summaryLine, ...enDisplay.lines].join('\n');
  assert.doesNotMatch(joinedEn, /cohort_overview_v2|rep-internal-99|rep-a|rep-b|sha256:abcdef|活跃卡片|可见卡片/);
  assert.match(joinedEn, /View: Cohort Overview/);
  assert.match(joinedEn, /Missing values: Semantic missing excluded/);
  assert.match(joinedEn, /Variable: BMI/);

  // Persistent off/on toggle suppresses Stage Context until explicitly re-enabled
  useSessionStageStore.getState().setStageContextEnabled(wsId, false);
  const disabledSlice = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(disabledSlice.stageContextEnabled, false);
  assert.equal('stageContextDismissedForTurn' in disabledSlice, false);
  assert.equal(buildStageContextPrefix(wsId, disabledSlice), '');
  const composedDisabled = composeSessionTurnPrompt({
    userText: '不附带舞台态',
    workspaceId: wsId,
    slice: disabledSlice,
  });
  assert.doesNotMatch(composedDisabled, /\[当前工作区舞台上下文\]/);
  assert.match(composedDisabled, /\[已引用工作区报表上下文\]/);

  // Deprecated per-turn dismissal actions are removed so dismissal cannot split into two states
  const storeApi = useSessionStageStore.getState() as unknown as Record<string, unknown>;
  assert.equal(storeApi.dismissStageContextForTurn, undefined);
  assert.equal(storeApi.resetStageContextTurnDismissal, undefined);
  assert.equal(storeApi.restoreStageContextForTurn, undefined);

  // Explicit re-enable restores prefix injection
  useSessionStageStore.getState().setStageContextEnabled(wsId, true);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice(wsId).stageContextEnabled, true);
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
  assert.equal(extracted[1]?.action, 'set_shared_filters');
  assert.match(extracted[1]?.summary ?? '', /共享筛选/);
  assert.equal(extracted[2]?.action, 'focus_entity');
  assert.match(extracted[2]?.summary ?? '', /SUBJ-77/);

  const prevActiveView = useSessionStageStore.getState().getWorkspaceSlice(wsId).activeStageViewId;
  useSessionStageStore.getState().ingestSessionLogEvents(wsId, log, { autoRefresh: false });
  const sliceAfter = useSessionStageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(sliceAfter.activeStageViewId, prevActiveView);
  assert.equal(sliceAfter.sharedFilters.site, 'S2');
  assert.equal(sliceAfter.excludeSemanticMissing, false);
  assert.equal(sliceAfter.focusedEntity?.value, 'SUBJ-77');
  assert.equal(sliceAfter.agentUpdatedSharedFilterKeys.site, true);
  assert.equal(sliceAfter.agentUpdatedSemanticMissing, true);
  assert.equal(sliceAfter.agentUpdatedFocusedEntity, true);
  // Retired switch_stage_view (#2) and malformed/mutating action (#5) are rejected fail-closed
  assert.equal(sliceAfter.fallbackNotices.length, 2);
  assert.equal(sliceAfter.actionLog.find((entry) => entry.id === 'sess-ext:stage:2')?.applied, false);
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
    kind: 'artifact',
    title: '网络微面板',
    badge: '生成式微应用',
    source: 'session_artifact',
    status: 'ready',
    pinned: false,
    stale: false,
    isolatedPanelUrl: '/workspace-assets/ws-panel-helpers/panels/net.html',
  };
  const coordinator = createWorkbenchPanelCoordinator({
    stageStore: store,
    fullscreenStore: createStageFullscreenStore(),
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

  // Empty stage guard: enterStageFullscreen on an empty workspace without an explicit card refuses to enter
  const emptyWs = 'ws-empty-present-guard';
  assert.equal(coordinator.enterStageFullscreen(emptyWs), false);
  assert.equal(coordinator.getFullscreenState().active, false);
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

    // 5. Saved view persistence is retired (ADR-0039): saveStageViewToWorkspace is removed
    assert.equal('saveStageViewToWorkspace' in store.getState(), false);
    assert.equal('isSaved' in (meta ?? {}), false);
    assert.equal(bridge.getSqlQueryCalls(), 0);

    await bridge.dispose();
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('ADR-0039: session switching isolates stage cards, caches per sessionId, drops stale responses, and omits retired context labels when no missing codes exist', async () => {
  const seenSessions: Array<string | null> = [];
  let resolveSlowA: (() => void) | null = null;
  const slowAGate = new Promise<void>((resolve) => { resolveSlowA = resolve; });
  let slowMode = false;
  const cardsBySession = new Map<string, ReportStageCard[]>([
    ['sess-a', [{
      id: 'card-a',
      viewId: 'view-a',
      kind: 'artifact',
      title: '会话 A 指标视图',
      badge: '生成式探索块',
      source: 'session_artifact',
      status: 'ready',
      pinned: false,
      stale: false,
      provenance: { sessionId: 'sess-a' },
      blocks: [{ id: 'b1', kind: 'summary', markdown: 'A summary' }],
    }]],
    ['sess-b', []],
  ]);

  const transport: WorkspaceReportsTransport = {
    async fetchList(workspaceId, options) {
      const sid = options?.sessionId ?? null;
      seenSessions.push(sid);
      if (slowMode && sid === 'sess-a') {
        await slowAGate;
      }
      return {
        ok: true,
        schemaVersion: 'workspace-report-stage/2',
        workspaceId,
        workspaceBound: Boolean(workspaceId),
        cards: sid ? (cardsBySession.get(sid) ?? []) : [],
        stageViews: [],
        defaultStageViewId: null,
        sharedFilters: [],
        focusEntityKey: null,
        excludeSemanticMissingDefault: true,
        analysisIndexFingerprint: null,
        analysisIndex: null,
        analysisIndexes: [],
        variableDictionary: null,
        variableDictionaries: [],
        warnings: [],
        cached: false,
      };
    },
  };

  const store = createSessionStageStore(transport);
  const wsId = 'ws-scoped';

  // Load sess-a and add a live un-flushed card bound to sess-a
  await store.getState().loadWorkspaceStage(wsId, { sessionId: 'sess-a' });
  store.getState().upsertGenerativeStageView(wsId, {
    viewId: 'live-a',
    title: '会话 A 实时块',
    code: 'k = KpiStrip([{ label: "N", value: "10" }])\nroot = Stack([k])',
    sessionId: 'sess-a',
    focus: true,
  });
  store.getState().citeReport(wsId, { reportId: 'card-a', title: '会话 A 指标视图' });
  assert.ok(store.getState().getWorkspaceSlice(wsId).cards.some((c) => c.id === 'live-a'));

  // Plain workspace without variable dictionary / missing codes omits missing-code & category noise in Stage Context
  const plainCtx = buildStageContextSnapshot(wsId, store.getState().getWorkspaceSlice(wsId), 'zh');
  assert.ok(plainCtx);
  assert.equal(plainCtx.hasSemanticMissing, false);
  assert.equal(plainCtx.missingModeLabel, '');
  assert.equal(plainCtx.activeViewLabel, '');
  assert.doesNotMatch(plainCtx.prefix, /总览|已保存视图|会话产物|排除缺失码|语义缺失码/);

  // Switch to fresh sess-b: sess-a cards (including live-a), focus, and citations clear immediately
  await store.getState().loadWorkspaceStage(wsId, { sessionId: 'sess-b' });
  const sliceB = store.getState().getWorkspaceSlice(wsId);
  assert.equal(sliceB.activeSessionId, 'sess-b');
  assert.deepEqual(sliceB.cards, []);
  assert.equal(sliceB.focusedReportId, null);
  assert.deepEqual(sliceB.citedReports, []);
  assert.deepEqual(seenSessions, ['sess-a', 'sess-b']);

  // Stale slow response from sess-a resolving after switching back to sess-b must not overwrite sess-b
  slowMode = true;
  const inflightA = store.getState().loadWorkspaceStage(wsId, { sessionId: 'sess-a', forceRefresh: true });
  await store.getState().loadWorkspaceStage(wsId, { sessionId: 'sess-b', forceRefresh: true });
  resolveSlowA!();
  await inflightA;
  assert.equal(store.getState().getWorkspaceSlice(wsId).activeSessionId, 'sess-b');
  assert.deepEqual(store.getState().getWorkspaceSlice(wsId).cards, []);

  // Switching to null (new blank session) stays clean; switching back to sess-a restores sess-a's card
  slowMode = false;
  await store.getState().loadWorkspaceStage(wsId, { sessionId: null });
  assert.deepEqual(store.getState().getWorkspaceSlice(wsId).cards, []);
  await store.getState().loadWorkspaceStage(wsId, { sessionId: 'sess-a', forceRefresh: true });
  assert.deepEqual(store.getState().getWorkspaceSlice(wsId).cards.map((c) => c.id), ['card-a']);
});

test('Ticket #257: micro-app artifact projection tracks store-backed revisions and matches host /list ReportStageCard shape without save-view', async () => {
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

    // 1. Prime listCacheByWorkspace with initial /list
    await store.getState().loadWorkspaceStage(wsId, { sessionId: 'sess-257' });
    assert.equal(bridge.getListCalls(), 1);
    await store.getState().loadWorkspaceStage(wsId, { sessionId: 'sess-257' });
    assert.equal(bridge.getListCalls(), 1, 'TTL cache should serve cached list for the same session');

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
    assert.equal('saveStageViewToWorkspace' in store.getState(), false);

    // 6. Store-owned inspect + rollback updates revision state & resets cleanly on store.reset()
    const inspectedV1 = await store.getState().inspectGenerativeArtifact({ workspaceId: wsId, artifactId: 'flow-field' });
    assert.equal(inspectedV1.ok, true);
    if (inspectedV1.ok) assert.equal(inspectedV1.artifact.revision, 1);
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

test('ADR-0037 T1 (#276): Route A streaming upsert projects unclosed phytory-ui in-place with stable viewId, clean v1/1 settle, and cancel rollback', () => {
  const store = createSessionStageStore();
  const wsId = 'ws-stream-a';

  // 1. Streaming partial phytory-ui with unresolved child and trailing half-written line
  const partial1 = [
    'm1 = Metric("样本量", 128, "例")',
    'root = Stack([m1, pendingNote])',
    'pendingNote = Callout("tip", "分层',
  ].join('\n');
  const s1 = store.getState().upsertGenerativeStageView(wsId, {
    viewId: 'cohort-stream',
    title: '流式队列对比',
    code: partial1,
    badge: '生成式探索块',
    sessionId: 'sess-s1',
    isStreaming: true,
    streamTurnId: 'turn-1',
  });
  assert.equal(s1.applied, true);
  assert.equal(s1.viewId, 'cohort-stream');
  let slice = store.getState().getWorkspaceSlice(wsId);
  assert.equal(slice.cards.length, 1);
  assert.equal(slice.cards[0]?.id, 'cohort-stream');
  assert.equal(slice.streamingCardsById['cohort-stream']?.turnId, 'turn-1');
  assert.equal(slice.viewHistoryByViewId['cohort-stream'], undefined, 'streaming updates must not pollute settled revision history');

  // 2. Second streaming update updates same card in-place (still 1 card, still 0 settled snapshots)
  const partial2 = [
    'm1 = Metric("样本量", 128, "例")',
    'pendingNote = Callout("tip", "分层一致", "主效应稳健")',
    'root = Stack([m1, pendingNote])',
  ].join('\n');
  const s2 = store.getState().upsertGenerativeStageView(wsId, {
    viewId: 'cohort-stream',
    title: '流式队列对比',
    code: partial2,
    badge: '生成式探索块',
    sessionId: 'sess-s1',
    isStreaming: true,
    streamTurnId: 'turn-1',
  });
  assert.equal(s2.applied, true);
  slice = store.getState().getWorkspaceSlice(wsId);
  assert.equal(slice.cards.length, 1);

  // 3. Settled projection replaces in-place: 1 card, streaming flag cleared, exactly v1/1
  const settled = store.getState().upsertGenerativeStageView(wsId, {
    viewId: 'cohort-stream',
    title: '流式队列对比',
    code: partial2,
    badge: '生成式探索块',
    sessionId: 'sess-s1',
    eventId: 'fence-view:sess-s1:t0:b0',
  });
  assert.equal(settled.applied, true);
  slice = store.getState().getWorkspaceSlice(wsId);
  assert.equal(slice.cards.length, 1);
  assert.equal(slice.streamingCardsById['cohort-stream'], undefined);
  const meta1 = store.getState().getStageViewVersionMeta(wsId, 'cohort-stream');
  assert.equal(meta1?.versionNumber, 1);
  assert.equal(meta1?.totalVersions, 1);

  // 4. Streaming Turn 2 edit, then cancelling mid-stream restores settled v1 cleanly
  const abortedEdit = store.getState().upsertGenerativeStageView(wsId, {
    viewId: 'cohort-stream',
    title: '流式队列对比 v2-draft',
    code: 'm1 = Metric("样本量", 999)\nroot = Stack([m1, broken',
    badge: '生成式探索块',
    sessionId: 'sess-s1',
    isStreaming: true,
    streamTurnId: 'turn-2',
  });
  assert.equal(abortedEdit.applied, true);
  assert.equal(store.getState().getWorkspaceSlice(wsId).cards[0]?.title, '流式队列对比 v2-draft');

  store.getState().clearActiveTurnStreaming(wsId, 'turn-2');
  slice = store.getState().getWorkspaceSlice(wsId);
  assert.equal(slice.cards.length, 1);
  assert.equal(slice.cards[0]?.title, '流式队列对比');
  assert.equal(slice.streamingCardsById['cohort-stream'], undefined);

  // 5. Cancelling a brand-new never-settled streaming card removes it cleanly
  store.getState().upsertGenerativeStageView(wsId, {
    viewId: 'aborted-new',
    title: '未完成新卡',
    code: 'm1 = Metric("N", 1)\nroot = Stack([m1])',
    isStreaming: true,
    streamTurnId: 'turn-3',
  });
  assert.equal(store.getState().getWorkspaceSlice(wsId).cards.length, 2);
  store.getState().clearActiveTurnStreaming(wsId, 'turn-3');
  assert.equal(store.getState().getWorkspaceSlice(wsId).cards.length, 1);
});

test('ADR-0037 T2 (#277): buildReportCitationChip populates structured viewId/surface, formats viewId in prefix, and resolves primary cited target view without composer prefill', async () => {
  const { buildReportStageCardFromArtifact } = await import('./generative-artifacts-client.ts');
  const { resolvePrimaryCitedStageViewId } = await import('./session-stage/stage-context.ts');

  const store = createSessionStageStore();
  const wsId = 'ws-cite-277';
  store.getState().upsertGenerativeStageView(wsId, {
    viewId: 'cohort-volcano',
    title: '火山图差异表达',
    code: 'm = Metric("显著基因", 42)\nroot = Stack([m])',
    badge: '生成式探索块',
    sessionId: 'sess-277',
  });

  const uiCard = store.getState().getWorkspaceSlice(wsId).cards.find((c) => c.viewId === 'cohort-volcano');
  assert.ok(uiCard);

  const uiChip = buildReportCitationChip(uiCard);
  assert.equal(uiChip.reportId, uiCard.id);
  assert.equal(uiChip.viewId, 'cohort-volcano');
  assert.equal(uiChip.surface, 'phytory_ui');

  const artifactCard = buildReportStageCardFromArtifact({
    scopeId: wsId,
    artifactId: 'flow-field-sim',
    viewId: 'view-flow-field',
    title: '流场微应用',
    entry: 'index.html',
    revision: 1,
    sessionId: 'sess-277',
  });
  assert.ok(artifactCard);
  const artifactChip = buildReportCitationChip(artifactCard);
  assert.equal(artifactChip.viewId, 'view-flow-field');
  assert.equal(artifactChip.surface, 'artifact');

  // Citing structured view chip populates stage context without setting composerPrefillDraft
  store.getState().citeReport(wsId, uiChip);
  assert.equal(store.getState().getWorkspaceSlice(wsId).composerPrefillDraft, null);
  assert.equal(resolvePrimaryCitedStageViewId(store.getState().getWorkspaceSlice(wsId)), 'cohort-volcano');

  // Trailing @CiteEntity chip without viewId must not clobber cited target viewId
  store.getState().citeReport(wsId, {
    reportId: 'cohort-volcano:entity:gene:TP53',
    title: 'TP53',
    snapshotSummary: 'gene: TP53',
  });
  assert.equal(resolvePrimaryCitedStageViewId(store.getState().getWorkspaceSlice(wsId)), 'cohort-volcano');

  // Serialized cited prefix includes structured viewId and round-trips through splitUserCitedPrefix
  const prefix = buildCitedReportsContextPrefix([uiChip, artifactChip]);
  assert.match(prefix, /viewId: cohort-volcano/);
  assert.match(prefix, /viewId: view-flow-field/);
  const parsed = splitUserCitedPrefix(`${prefix}\n\n请帮我把火山图阈值改成 0.01`);
  assert.equal(parsed.citedCount, 2);
  assert.deepEqual(parsed.citedTitles, ['火山图差异表达', '流场微应用']);
  assert.equal(parsed.body, '请帮我把火山图阈值改成 0.01');

  // Removing cited view chip clears primary cited viewId
  store.getState().removeCitedReport(wsId, uiCard.id);
  assert.equal(resolvePrimaryCitedStageViewId(store.getState().getWorkspaceSlice(wsId)), null);
});

test('sandbox micro-app on uninitialized concrete workspace stays visible on that workspace stage with __session__ scope (#297 / ADR-0039)', async () => {
  const mockTransport: WorkspaceReportsTransport = {
    async fetchList(workspaceId) {
      return {
        ok: true,
        schemaVersion: 'workspace-report-stage/2',
        workspaceId,
        workspaceBound: Boolean(workspaceId),
        cards: [],
        stageViews: [],
        defaultStageViewId: null,
        sharedFilters: [],
        focusEntityKey: null,
        excludeSemanticMissingDefault: false,
        analysisIndexFingerprint: null,
        analysisIndex: null,
        analysisIndexes: [],
        variableDictionary: null,
        variableDictionaries: [],
        warnings: [],
        cached: false,
      };
    },
    async fetchDataSlice() {
      return {
        ok: true,
        fingerprint: null,
        columns: [],
        schema: [],
        rows: [],
        totalRows: 0,
        returnedRows: 0,
        offset: 0,
        limit: 200,
        truncated: false,
        warnings: [],
      };
    },
  };

  const store = createSessionStageStore(mockTransport);
  const wsId = 'ws-ext-uninit';
  const sessionId = 'sess-ext-99';

  // 1. Tool touch in per-session sandbox projects onto the active concrete workspace slice (NOT null)
  // while preserving `__session__:sess-ext-99` scopeId for confined preview!
  store.getState().syncArtifactTouchPaths(
    wsId,
    [`/tmp/state/generative-session-sandboxes/${sessionId}/.phytory/artifacts/phase-lab/index.html`],
    { sessionId, eventIdPrefix: 'turn:1' },
  );
  const wsSliceAfterTouch = store.getState().getWorkspaceSlice(wsId);
  assert.equal(wsSliceAfterTouch.cards.length, 1, 'sandbox artifact touch must appear on active concrete workspace stage');
  assert.equal(wsSliceAfterTouch.cards[0]?.isolatedPanelUrl, `/workspace-assets/${encodeURIComponent(`__session__:${sessionId}`)}/.phytory/artifacts/phase-lab/index.html?rev=1001`);

  // 2. Subsequent phytory-artifact descriptor in the same session preserves the __session__ sandbox scopeId
  store.getState().upsertGenerativeArtifactCard(wsId, {
    sessionId,
    artifactId: 'phase-lab',
    viewId: 'artifact-phase-lab',
    title: '相空间实验台',
    entry: 'index.html',
  });
  const afterDesc = store.getState().getWorkspaceSlice(wsId).cards[0]!;
  assert.match(afterDesc.isolatedPanelUrl ?? '', /__session__%3Asess-ext-99/);
  assert.equal('saveStageViewToWorkspace' in store.getState(), false);
});
