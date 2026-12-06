import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BASE_STAGE_ACTIONS,
  ISOLATED_PANEL_RETURN_EVENT_TYPES,
  MAX_REPORT_QUERY_ROWS,
  REPORT_CARD_SPANS,
  REPORT_CARD_SPAN_COLS,
  REPORT_FILTER_TYPES,
  REPORT_STAGE_BLOCK_KINDS,
  REPORT_STAGE_EXTENDED_CHART_TYPES,
  WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  normalizeReportStageCard,
  resolveVariableMissingCodes,
  validateAnalysisIndexManifest,
  validateCanvasReplayContext,
  validateDomainReportPreset,
  validateDomainStageActionDef,
  validateIsolatedPanelReturnMessage,
  validateReadOnlyReportSql,
  validateReportFilterDefs,
  validateReportFilterValues,
  validateFocusEntityObject,
  validateSharedFiltersMap,
  validateReportSlug,
  validateStageAction,
  validateStageContextChipPayload,
  validateStageViewDef,
  validateVariableDictionary,
  validateWorkspaceLocalReportPreset,
  validateWorkspaceStageConfig,
} from '../src/workspace-report-stage-contract.mjs';

test('BASE_STAGE_ACTIONS and /2 protocol constants expose canonical frozen values', () => {
  assert.equal(WORKSPACE_REPORT_STAGE_SCHEMA_VERSION, 'workspace-report-stage/2');
  assert.deepEqual(WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS, [
    'workspace-report-stage/1',
    'workspace-report-stage/2',
  ]);
  assert.deepEqual(BASE_STAGE_ACTIONS, [
    'focus_report',
    'set_report_filters',
    'emit_composed_report',
    'pin_report',
    'set_shared_filters',
    'switch_stage_view',
    'focus_entity',
  ]);
  assert.equal(Object.isFrozen(BASE_STAGE_ACTIONS), true);
  assert.deepEqual(REPORT_CARD_SPANS, ['full', 'wide', 'half', 'compact']);
  assert.deepEqual(REPORT_CARD_SPAN_COLS, { full: 12, wide: 8, half: 6, compact: 4 });
  assert.deepEqual(REPORT_FILTER_TYPES, ['select', 'multiselect', 'boolean', 'text', 'number', 'range']);
  assert.ok(REPORT_STAGE_BLOCK_KINDS.includes('kpi_strip'));
  assert.ok(REPORT_STAGE_BLOCK_KINDS.includes('ranked_candidates'));
  assert.ok(REPORT_STAGE_BLOCK_KINDS.includes('variable_dictionary'));
  assert.deepEqual(REPORT_STAGE_EXTENDED_CHART_TYPES, [
    'heatmap',
    'binned_scatter',
    'longitudinal_trajectory',
  ]);
  assert.deepEqual(ISOLATED_PANEL_RETURN_EVENT_TYPES, [
    'phytory:stage-select',
    'phytory:stage-cite',
    'phytory:stage-send-canvas',
  ]);
});

test('validateReadOnlyReportSql allows single SELECT and WITH ... SELECT with named params and harmless literals', () => {
  const simple = validateReadOnlyReportSql(
    "SELECT id, updated_at, created_at FROM samples WHERE status = :status AND note != 'delete;me';",
  );
  assert.equal(simple.ok, true);
  assert.equal(simple.sql, "SELECT id, updated_at, created_at FROM samples WHERE status = :status AND note != 'delete;me'");
  assert.deepEqual(simple.params, ['status']);

  const cte = validateReadOnlyReportSql(`
    -- benign report note
    WITH filtered AS (
      SELECT cohort, score::DOUBLE AS score FROM measurements WHERE score >= :min_score
    )
    SELECT cohort, AVG(score) AS avg_score FROM filtered GROUP BY cohort ORDER BY avg_score DESC
  `);
  assert.equal(cte.ok, true);
  assert.deepEqual(cte.params, ['min_score']);
});

test('validateReadOnlyReportSql rejects multi-statement semicolons, comments hiding writes, and all mutating/privileged keywords', () => {
  const forbidden = [
    'SELECT 1; SELECT 2',
    'SELECT 1; DROP TABLE users',
    'SELECT 1;;',
    '; SELECT 1',
    'SELECT 1 /* DROP TABLE users */',
    'SELECT 1 -- ; DELETE FROM users',
    '/* INSERT INTO x VALUES (1) */ SELECT 1',
    'SELECT /*!50000 1 */',
    'SELECT 1 /* unclosed comment',
    "SELECT 'unclosed string",
    'INSERT INTO t VALUES (1)',
    'UPDATE t SET a = 1',
    'DELETE FROM t',
    'DROP TABLE t',
    'ALTER TABLE t ADD COLUMN c INT',
    'CREATE TABLE t (a INT)',
    'REPLACE INTO t VALUES (1)',
    "ATTACH DATABASE '/tmp/x.db' AS x",
    'DETACH DATABASE x',
    'PRAGMA table_info(t)',
    "COPY t TO '/tmp/out.csv'",
    'INSTALL httpfs',
    'LOAD httpfs',
    'VACUUM',
    'TRUNCATE TABLE t',
    'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
    'GRANT SELECT ON t TO u',
    'REVOKE SELECT ON t FROM u',
    'CALL some_proc()',
    "EXPORT DATABASE '/tmp/out'",
    "IMPORT DATABASE '/tmp/in'",
    'WITH cte AS (SELECT 1) DELETE FROM t',
    'WITH cte AS (SELECT 1) VALUES (1)',
    'SELECT load_extension("/tmp/evil.so")',
    'EXPLAIN SELECT 1',
  ];

  for (const sql of forbidden) {
    const res = validateReadOnlyReportSql(sql);
    assert.equal(res.ok, false, `Expected SQL to be rejected: ${sql}`);
  }
});

test('validateReportFilterDefs & validateReportFilterValues enforce typed fail-closed validation', () => {
  const defsRes = validateReportFilterDefs([
    { key: 'cohort', label: '队列', type: 'select', options: ['control', { value: 'treated', label: '处理组' }], defaultValue: 'control' },
    { key: 'only_qc_pass', label: '仅质控通过', type: 'boolean', defaultValue: true },
    { key: 'min_score', label: '最低分', type: 'number', min: 0, max: 100, required: true },
    { key: 'search', label: '搜索词', type: 'text', maxLength: 32 },
  ]);
  assert.equal(defsRes.ok, true);

  const okVals = validateReportFilterValues(defsRes.filters, { min_score: 42.5, search: 'alpha' });
  assert.equal(okVals.ok, true);
  assert.deepEqual(okVals.values, {
    cohort: 'control',
    only_qc_pass: true,
    min_score: 42.5,
    search: 'alpha',
  });

  // Fail-closed checks
  assert.equal(validateReportFilterValues(defsRes.filters, {}).ok, false); // missing required
  assert.equal(validateReportFilterValues(defsRes.filters, { min_score: 10, unknown_key: 1 }).ok, false);
  assert.equal(validateReportFilterValues(defsRes.filters, { min_score: 150 }).ok, false); // > max
  assert.equal(validateReportFilterValues(defsRes.filters, { min_score: '10' }).ok, false); // wrong type
  assert.equal(validateReportFilterValues(defsRes.filters, { min_score: 10, only_qc_pass: 'true' }).ok, false);
  assert.equal(validateReportFilterValues(defsRes.filters, { min_score: 10, cohort: 'other' }).ok, false);
  assert.equal(validateReportFilterValues(defsRes.filters, { min_score: 10, search: '<script>alert(1)</script>' }).ok, false);
});

test('validateDomainReportPreset validates sidecar & isolated-panel presets and rejects unsafe inputs', () => {
  const sidecarOk = validateDomainReportPreset(
    {
      id: 'cohort-qc',
      title: '队列质控总览',
      mode: 'sidecar',
      endpoint: '/reports/cohort-qc',
      method: 'POST',
      filters: [{ key: 'batch', label: '批次', type: 'text' }],
    },
    { packId: 'bio-qc-pack', hasSidecar: true, requireDeclaredSidecar: true },
  );
  assert.equal(sidecarOk.ok, true);
  assert.equal(sidecarOk.preset.readOnly, true);
  assert.equal(sidecarOk.preset.packId, 'bio-qc-pack');

  const panelOk = validateDomainReportPreset(
    {
      id: 'cohort-panel',
      title: '队列微面板',
      mode: 'isolated-panel',
      isolatedPanelUrl: '/domain-packs/bio-qc-pack/mini.html',
    },
    { packId: 'bio-qc-pack', hasSidecar: false, requireDeclaredSidecar: true },
  );
  assert.equal(panelOk.ok, true);

  // Rejects sidecar preset when pack declares no sidecar
  assert.equal(
    validateDomainReportPreset(
      { id: 'orphan', title: 'Orphan', endpoint: '/reports/x' },
      { packId: 'bio-qc-pack', hasSidecar: false, requireDeclaredSidecar: true },
    ).ok,
    false,
  );
  // Rejects readOnly: false, external URLs, path traversal, ledger endpoints
  assert.equal(
    validateDomainReportPreset({ id: 'mut', title: 'Mut', endpoint: '/reports/x', readOnly: false }, { packId: 'bio-qc-pack' }).ok,
    false,
  );
  assert.equal(
    validateDomainReportPreset({ id: 'ext', title: 'Ext', endpoint: 'https://evil.example/x' }, { packId: 'bio-qc-pack' }).ok,
    false,
  );
  assert.equal(
    validateDomainReportPreset({ id: 'cross', title: 'Cross', mode: 'isolated-panel', isolatedPanelUrl: '/domain-packs/other-pack/x.html' }, { packId: 'bio-qc-pack' }).ok,
    false,
  );
  assert.equal(
    validateDomainReportPreset({ id: 'ledger', title: 'Ledger', endpoint: '/api/human-records' }, { packId: 'bio-qc-pack' }).ok,
    false,
  );
});

test('validateWorkspaceLocalReportPreset enforces workspace-relative paths, declared SQL params, and maxRows <= 500', () => {
  const valid = validateWorkspaceLocalReportPreset({
    id: 'metric-summary',
    title: '实验指标汇总',
    sourcePath: 'data/metrics.sqlite',
    sql: 'SELECT group_name, AVG(score) AS mean_score FROM metrics WHERE score >= :min_score GROUP BY group_name',
    filters: [{ key: 'min_score', label: '最低分', type: 'number', defaultValue: 0 }],
    maxRows: 250,
    chart: { chartType: 'Bar Chart', encodings: { x: 'group_name', y: 'mean_score' } },
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.preset.engine, 'sqlite');
  assert.equal(valid.preset.maxRows, 250);

  // Path traversal & unsupported extension rejected
  assert.equal(
    validateWorkspaceLocalReportPreset({
      id: 'bad-path',
      title: 'Bad',
      sourcePath: '../outside.sqlite',
      sql: 'SELECT 1',
    }).ok,
    false,
  );
  assert.equal(
    validateWorkspaceLocalReportPreset({
      id: 'abs-path',
      title: 'Bad',
      sourcePath: '/tmp/data.sqlite',
      sql: 'SELECT 1',
    }).ok,
    false,
  );
  assert.equal(
    validateWorkspaceLocalReportPreset({
      id: 'bad-ext',
      title: 'Bad',
      sourcePath: 'data/secret.env',
      sql: 'SELECT 1',
    }).ok,
    false,
  );
  // maxRows > 500 rejected
  assert.equal(
    validateWorkspaceLocalReportPreset({
      id: 'too-many',
      title: 'Too Many',
      sourcePath: 'data/a.csv',
      sql: 'SELECT * FROM data',
      maxRows: MAX_REPORT_QUERY_ROWS + 1,
    }).ok,
    false,
  );
  // Undeclared SQL param rejected
  assert.equal(
    validateWorkspaceLocalReportPreset({
      id: 'undeclared-param',
      title: 'Undeclared',
      sourcePath: 'data/a.csv',
      sql: 'SELECT * FROM data WHERE x = :missing_param',
      filters: [],
    }).ok,
    false,
  );
});

test('validateDomainStageActionDef and validateStageAction enforce namespacing, schema, and HTML/script blocking', () => {
  const defRes = validateDomainStageActionDef(
    {
      name: 'bio-qc-pack:highlight_locus',
      description: '高亮指定区间',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          region: { type: 'string', maxLength: 64 },
          threshold: { type: 'number', minimum: 0, maximum: 1 },
          tags: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 32 } },
        },
        required: ['region'],
        additionalProperties: false,
      },
    },
    { packId: 'bio-qc-pack' },
  );
  assert.equal(defRes.ok, true);

  // Reject wrong namespace, readOnly: false, nested object schema, additionalProperties: true
  assert.equal(
    validateDomainStageActionDef(
      { ...defRes.actionDef, name: 'other-pack:highlight_locus' },
      { packId: 'bio-qc-pack' },
    ).ok,
    false,
  );
  assert.equal(
    validateDomainStageActionDef(
      { name: 'bio-qc-pack:write_back', description: 'bad', readOnly: false, parameters: { type: 'object', properties: {} } },
      { packId: 'bio-qc-pack' },
    ).ok,
    false,
  );
  assert.equal(
    validateDomainStageActionDef(
      {
        name: 'bio-qc-pack:nested',
        description: 'bad',
        parameters: { type: 'object', properties: { obj: { type: 'object' } }, additionalProperties: false },
      },
      { packId: 'bio-qc-pack' },
    ).ok,
    false,
  );

  // Validate 4 base actions
  assert.equal(validateStageAction({ action: 'focus_report', reportId: 'cohort-qc' }).ok, true);
  assert.equal(validateStageAction({ action: 'pin_report', reportId: 'cohort-qc', pinned: true }).ok, true);
  assert.equal(
    validateStageAction({ action: 'set_report_filters', reportId: 'cohort-qc', filters: { batch: 'B1', active: true } }).ok,
    true,
  );
  const composed = validateStageAction({
    action: 'emit_composed_report',
    report: {
      id: 'session-summary-1',
      title: '对比分析结论',
      blocks: [
        { id: 'b1', kind: 'summary', title: '结论', markdown: '组间差异显著（p < 0.05）。' },
        { id: 'b2', kind: 'checklist', title: '下一步', payload: { items: ['复核离群样本'] } },
        { id: 'b3', kind: 'extension', extensionType: 'bio-qc-pack:qc-strip', payload: { status: 'pass' } },
      ],
    },
  });
  assert.equal(composed.ok, true);

  // Reject unknown block kind & raw HTML/script payloads
  assert.equal(
    validateStageAction({
      action: 'emit_composed_report',
      report: { title: 'Bad', blocks: [{ id: 'b1', kind: 'html', markdown: '<div>hi</div>' }] },
    }).ok,
    false,
  );
  assert.equal(
    validateStageAction({
      action: 'emit_composed_report',
      report: {
        title: 'XSS',
        blocks: [{ id: 'b1', kind: 'summary', markdown: 'Result <script>alert(1)</script>' }],
      },
    }).ok,
    false,
  );
  assert.equal(
    validateStageAction({
      action: 'emit_composed_report',
      report: {
        title: 'XSS2',
        blocks: [{ id: 'b1', kind: 'summary', payload: { rawHtml: '<img src=x onerror=alert(1)>' } }],
      },
    }).ok,
    false,
  );

  // Registered namespaced pack action succeeds when valid, fails when unregistered or invalid params
  const packCallOk = validateStageAction(
    {
      action: 'bio-qc-pack:highlight_locus',
      reportId: 'cohort-qc',
      params: { region: 'R1:100-200', threshold: 0.05, tags: ['qc'] },
    },
    { registeredPackActions: [defRes.actionDef] },
  );
  assert.equal(packCallOk.ok, true);

  assert.equal(
    validateStageAction(
      { action: 'bio-qc-pack:highlight_locus', params: { region: 'R1' } },
      { registeredPackActions: [] },
    ).ok,
    false,
  );
  assert.equal(
    validateStageAction(
      { action: 'bio-qc-pack:highlight_locus', params: { region: 'R1', extra: 1 } },
      { registeredPackActions: [defRes.actionDef] },
    ).ok,
    false,
  );
  assert.equal(
    validateStageAction(
      { action: 'bio-qc-pack:highlight_locus', params: { region: '<svg onload=alert(1)>' } },
      { registeredPackActions: [defRes.actionDef] },
    ).ok,
    false,
  );
});

test('normalizeReportStageCard normalizes valid cards and returns null fail-closed for malformed/unsafe cards', () => {
  const card = normalizeReportStageCard({
    id: 'local-metrics',
    kind: 'preset',
    title: '实验指标',
    source: 'workspace_local',
    stale: true,
    fingerprint: '1700000000:4096',
    blocks: [{ id: 's1', kind: 'summary', markdown: '总样本 n = 42' }],
  });
  assert.ok(card);
  assert.equal(card.badge, '预设报表');
  assert.equal(card.pinned, false);
  assert.equal(card.stale, true);

  assert.equal(normalizeReportStageCard({ id: 'x', kind: 'unknown', title: 't', source: 's' }), null);
  assert.equal(normalizeReportStageCard({ id: 'x', kind: 'preset', title: '<script>x</script>', source: 's' }), null);
  assert.equal(
    normalizeReportStageCard({
      id: 'x',
      kind: 'preset',
      title: 'External Panel',
      source: 'domain_pack',
      isolatedPanelUrl: 'https://evil.example/panel.html',
    }),
    null,
  );

  assert.equal(validateReportSlug('my-report-1').ok, true);
  assert.equal(validateReportSlug('../escape').ok, false);
  assert.equal(validateReportSlug('Upper_Case').ok, false);
});

test('ADR-0020 /2 filter types (multiselect, range), span, subscribesTo, extended charts, and /1 backward compatibility', () => {
  const filterDefs = validateReportFilterDefs([
    {
      key: 'cohorts',
      label: '队列多选',
      type: 'multiselect',
      options: ['ctrl', { value: 'arm_a', label: '组 A' }, 'arm_b'],
      defaultValue: ['ctrl', 'arm_a'],
    },
    {
      key: 'age',
      label: '年龄范围',
      type: 'range',
      min: 0,
      max: 120,
      step: 1,
      defaultValue: [40, 80],
    },
  ]);
  assert.equal(filterDefs.ok, true);

  const valsOk = validateReportFilterValues(filterDefs.filters, {
    cohorts: ['arm_a', 'arm_b'],
    age: { min: 50, max: 75 },
  });
  assert.equal(valsOk.ok, true);
  assert.deepEqual(valsOk.values, {
    cohorts: ['arm_a', 'arm_b'],
    age: { min: 50, max: 75 },
  });

  // Tuple input normalizes to { min, max }
  const tupleOk = validateReportFilterValues(filterDefs.filters, { age: [45, 70] });
  assert.equal(tupleOk.ok, true);
  assert.deepEqual(tupleOk.values.age, { min: 45, max: 70 });

  // Fail-closed on invalid multiselect / inverted range / out-of-bounds range
  assert.equal(validateReportFilterValues(filterDefs.filters, { cohorts: ['unknown'] }).ok, false);
  assert.equal(validateReportFilterValues(filterDefs.filters, { cohorts: ['ctrl', 'ctrl'] }).ok, false);
  assert.equal(validateReportFilterValues(filterDefs.filters, { age: { min: 90, max: 50 } }).ok, false);
  assert.equal(validateReportFilterValues(filterDefs.filters, { age: { min: -5, max: 50 } }).ok, false);
  assert.equal(validateReportFilterValues(filterDefs.filters, { age: [50, 150] }).ok, false);

  // Local preset with /2 fields (span, stageViewId, subscribesTo, analysisIndexId, extended chart type)
  const localV2 = validateWorkspaceLocalReportPreset({
    schemaVersion: 'workspace-report-stage/2',
    id: 'trajectory-card',
    title: '纵向轨迹',
    span: 'wide',
    stageViewId: 'cohort-overview',
    analysisIndexId: 'cohort-idx',
    sourcePath: '.phytory/index/cohort.duckdb',
    sql: 'SELECT subject_id, visit_num, score FROM visits WHERE (:cohorts IS NULL OR cohort IN (:cohorts)) AND (:age_min IS NULL OR age >= :age_min) AND (:age_max IS NULL OR age <= :age_max) AND (:subject_id IS NULL OR subject_id = :subject_id)',
    subscribesTo: {
      sharedFilters: ['cohorts', 'age'],
      focusEntity: true,
      focusEntityKey: 'subject_id',
      respectsSemanticMissing: true,
    },
    chart: {
      chartType: 'longitudinal_trajectory',
      encodings: { x: 'visit_num', y: 'score', series: 'subject_id' },
    },
  });
  assert.equal(localV2.ok, true, localV2.ok ? '' : localV2.error);
  assert.equal(localV2.preset.span, 'wide');
  assert.equal(localV2.preset.stageViewId, 'cohort-overview');
  assert.deepEqual(localV2.preset.subscribesTo.sharedFilters, ['cohorts', 'age']);
  assert.equal(localV2.preset.subscribesTo.focusEntityKey, 'subject_id');
  assert.equal(localV2.preset.subscribesTo.respectsSemanticMissing, true);

  // /1 preset without schemaVersion or /2 fields stays 100% valid
  const localV1 = validateWorkspaceLocalReportPreset({
    schemaVersion: 'workspace-report-stage/1',
    id: 'legacy-v1',
    title: '旧版预设',
    sourcePath: 'data/legacy.sqlite',
    sql: 'SELECT id, score FROM metrics',
  });
  assert.equal(localV1.ok, true);

  // Invalid span or schemaVersion rejected
  assert.equal(
    validateWorkspaceLocalReportPreset({
      id: 'bad-span',
      title: 'Bad Span',
      span: 'quarter',
      sourcePath: 'data/a.sqlite',
      sql: 'SELECT 1',
    }).ok,
    false,
  );
  assert.equal(
    validateWorkspaceLocalReportPreset({
      schemaVersion: 'workspace-report-stage/99',
      id: 'bad-ver',
      title: 'Bad Ver',
      sourcePath: 'data/a.sqlite',
      sql: 'SELECT 1',
    }).ok,
    false,
  );

  // Domain preset accepts span, stageViewId, subscribesTo
  const domV2 = validateDomainReportPreset(
    {
      id: 'pack-linked-card',
      title: '联动微面板',
      mode: 'isolated-panel',
      isolatedPanelUrl: '/domain-packs/demo-pack/panel.html',
      span: 'compact',
      stageViewId: 'explore',
      subscribesTo: { sharedFilters: ['batch'], focusEntity: true, focusEntityKey: 'entity_id' },
    },
    { packId: 'demo-pack' },
  );
  assert.equal(domV2.ok, true);
  assert.equal(domV2.preset.span, 'compact');
  assert.equal(domV2.preset.stageViewId, 'explore');
  assert.deepEqual(domV2.preset.subscribesTo, {
    sharedFilters: ['batch'],
    focusEntity: true,
    focusEntityKey: 'entity_id',
    respectsSemanticMissing: true,
  });

  // normalizeReportStageCard preserves /2 fields and rejects invalid span
  const cardV2 = normalizeReportStageCard({
    id: 'trajectory-card',
    kind: 'preset',
    title: '纵向轨迹',
    source: 'workspace_local',
    span: 'wide',
    stageViewId: 'cohort-overview',
    subscribesTo: { sharedFilters: ['cohorts'], focusEntity: true, focusEntityKey: 'subject_id' },
    analysisIndexId: 'cohort-idx',
    analysisIndexFingerprint: 'idx-abc123',
    excludeSemanticMissing: true,
    focusedEntity: { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' },
  });
  assert.ok(cardV2);
  assert.equal(cardV2.span, 'wide');
  assert.equal(cardV2.stageViewId, 'cohort-overview');
  assert.equal(cardV2.analysisIndexFingerprint, 'idx-abc123');
  assert.equal(cardV2.excludeSemanticMissing, true);
  assert.deepEqual(cardV2.focusedEntity, { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' });

  assert.equal(
    normalizeReportStageCard({ id: 'bad', kind: 'preset', title: 'X', source: 'workspace_local', span: 'mega' }),
    null,
  );
});

test('validateStageViewDef, validateWorkspaceStageConfig, validateAnalysisIndexManifest, and validateVariableDictionary', () => {
  const viewRes = validateStageViewDef({
    id: 'cohort-overview',
    title: '队列总览',
    description: '按共享筛选联动对比指标',
    order: 1,
    focusEntityKey: 'subject_id',
    focusEntityLabel: '受试者',
    excludeSemanticMissingDefault: true,
    sharedFilters: [
      { key: 'cohort', label: '队列', type: 'multiselect', options: ['A', 'B'] },
      { key: 'age', label: '年龄', type: 'range', min: 18, max: 100 },
    ],
    kpiStrip: {
      reportId: 'kpi-summary',
      items: [
        { id: 'n-subj', label: '有效样本', field: 'n_subjects', unit: '人' },
      ],
    },
    cards: [
      { reportId: 'trajectory-card', span: 'wide', order: 1 },
      { reportId: 'dict-card', span: 'compact', order: 2 },
    ],
  });
  assert.equal(viewRes.ok, true, viewRes.ok ? '' : viewRes.error);
  assert.equal(viewRes.stageView.id, 'cohort-overview');
  assert.equal(viewRes.stageView.cards.length, 2);

  // Rejects readOnly: false or unknown keys in stageView
  assert.equal(validateStageViewDef({ id: 'bad', title: 'Bad', readOnly: false }).ok, false);
  assert.equal(validateStageViewDef({ id: 'bad', title: 'Bad', unknownProp: 1 }).ok, false);

  const stageCfg = validateWorkspaceStageConfig({
    schemaVersion: 'workspace-report-stage/2',
    defaultViewId: 'cohort-overview',
    excludeSemanticMissingDefault: true,
    stageViews: [viewRes.stageView],
  });
  assert.equal(stageCfg.ok, true, stageCfg.ok ? '' : stageCfg.error);

  const idxOk = validateAnalysisIndexManifest({
    schemaVersion: 'workspace-report-stage/2',
    id: 'cohort-idx',
    title: '队列只读分析索引库',
    indexPath: '.phytory/index/cohort.duckdb',
    indexFingerprint: 'sha256:0123456789abcdef',
    builtAt: '2026-12-06T00:00:00Z',
    builderScript: 'scripts/build_index.py',
    sourceFiles: [
      { path: 'raw/cohort_visits.csv', sha256: 'a'.repeat(64), sizeBytes: 102400 },
    ],
    tables: [{ name: 'visits', kind: 'table', rowCount: 200000 }],
  });
  assert.equal(idxOk.ok, true, idxOk.ok ? '' : idxOk.error);
  assert.equal(idxOk.index.engine, 'duckdb');
  assert.equal(idxOk.index.readOnly, true);

  // Analysis index fail-closed checks: traversal path, readOnly: false, bad sha256, HTML in title
  assert.equal(
    validateAnalysisIndexManifest({
      id: 'bad-idx',
      indexPath: '../outside.duckdb',
      indexFingerprint: 'fp1',
    }).ok,
    false,
  );
  assert.equal(
    validateAnalysisIndexManifest({
      id: 'bad-src',
      indexPath: 'data/idx.sqlite',
      indexFingerprint: 'fp1',
      sourceFiles: [{ path: '/etc/passwd', sha256: 'a'.repeat(64) }],
    }).ok,
    false,
  );
  assert.equal(
    validateAnalysisIndexManifest({
      id: 'bad-ro',
      indexPath: 'data/idx.sqlite',
      indexFingerprint: 'fp1',
      readOnly: false,
    }).ok,
    false,
  );

  // Variable dictionary & semantic missing codes
  const dictOk = validateVariableDictionary({
    schemaVersion: 'workspace-report-stage/2',
    id: 'cohort-dict',
    title: '队列变量字典',
    defaultMissingCodes: [
      { code: -4, label: '未收集' },
      { code: 88, label: '不适用' },
      { code: 99, label: '未知' },
      8888,
      9999,
    ],
    variables: [
      {
        name: 'score',
        label: '综合评分',
        labelEn: 'Composite Score',
        group: '评估量表',
        dataType: 'number',
        unit: '分',
        valueLabels: { '0': '无异常', '1': '轻度' },
      },
      {
        name: 'age',
        label: '年龄',
        group: '人口学',
        dataType: 'integer',
        missingCodes: [-4, 999],
        useDefaultMissingCodes: false,
      },
    ],
  });
  assert.equal(dictOk.ok, true, dictOk.ok ? '' : dictOk.error);
  assert.deepEqual(resolveVariableMissingCodes(dictOk.dictionary, 'score'), [-4, 88, 99, 8888, 9999]);
  assert.deepEqual(resolveVariableMissingCodes(dictOk.dictionary, 'age'), [-4, 999]);

  // Reject unsafe HTML or non-finite missing code in dictionary
  assert.equal(
    validateVariableDictionary({
      id: 'bad-dict',
      defaultMissingCodes: [Number.NaN],
      variables: [],
    }).ok,
    false,
  );
  assert.equal(
    validateVariableDictionary({
      id: 'xss-dict',
      variables: [{ name: 'score', label: '<script>alert(1)</script>' }],
    }).ok,
    false,
  );
});

test('validateStageAction supports 3 new base read-only actions and 3 new controlled blocks', () => {
  const sharedAct = validateStageAction({
    action: 'set_shared_filters',
    filters: { cohort: ['A', 'B'], age: { min: 40, max: 80 } },
    excludeSemanticMissing: true,
    reason: '按年龄区间与队列联动筛选',
  });
  assert.equal(sharedAct.ok, true, sharedAct.ok ? '' : sharedAct.error);
  assert.equal(sharedAct.action.action, 'set_shared_filters');
  assert.equal(sharedAct.action.excludeSemanticMissing, true);
  assert.equal(sharedAct.action.readOnly, true);

  const viewAct = validateStageAction({
    action: 'switch_stage_view',
    stageViewId: 'cohort-overview',
    reason: '切至总览视角',
  });
  assert.equal(viewAct.ok, true);
  assert.equal(viewAct.action.stageViewId, 'cohort-overview');

  const focusAct = validateStageAction({
    action: 'focus_entity',
    entity: { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' },
  });
  assert.equal(focusAct.ok, true);
  assert.deepEqual(focusAct.action.entity, { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' });

  const clearFocusAct = validateStageAction({ action: 'focus_entity', entity: null });
  assert.equal(clearFocusAct.ok, true);
  assert.equal(clearFocusAct.action.entity, null);

  // Domain pack cannot shadow new base actions
  for (const reserved of ['set_shared_filters', 'switch_stage_view', 'focus_entity']) {
    assert.equal(
      validateDomainStageActionDef(
        {
          name: `demo-pack:${reserved}`,
          description: 'shadow attempt',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
        { packId: 'demo-pack' },
      ).ok,
      false,
    );
  }

  // New controlled blocks pass validation when well-formed and fail-closed when malformed
  const composedNewBlocks = validateStageAction({
    action: 'emit_composed_report',
    report: {
      title: '联动指标与候选排序',
      blocks: [
        {
          id: 'kpi-1',
          kind: 'kpi_strip',
          title: '核心指标',
          payload: {
            items: [
              { id: 'n', label: '有效观测', value: 1842, unit: '例', excludesSemanticMissing: true },
              { id: 'mean', label: '均值', value: 24.6, delta: '+1.2', tone: 'ok' },
            ],
          },
        },
        {
          id: 'rank-1',
          kind: 'ranked_candidates',
          title: '候选排序',
          payload: {
            entityKey: 'entity_id',
            metrics: [{ key: 'score', label: '综合分', weight: 0.7 }],
            items: [{ id: 'E1', label: '候选 1', scores: { score: 0.91 } }],
          },
        },
        {
          id: 'dict-1',
          kind: 'variable_dictionary',
          title: '字段词典',
          payload: {
            defaultMissingCodes: [{ code: -4, label: '未收集' }],
            variables: [{ name: 'score', label: '综合分', dataType: 'number' }],
          },
        },
      ],
    },
  });
  assert.equal(composedNewBlocks.ok, true, composedNewBlocks.ok ? '' : composedNewBlocks.error);

  // Malformed kpi_strip (missing value / oversized / non-array items) fails closed
  assert.equal(
    validateStageAction({
      action: 'emit_composed_report',
      report: {
        title: 'Bad KPI',
        blocks: [{ id: 'k1', kind: 'kpi_strip', payload: { items: 'not-array' } }],
      },
    }).ok,
    false,
  );
  assert.equal(
    validateStageAction({
      action: 'emit_composed_report',
      report: {
        title: 'Bad Ranked',
        blocks: [{ id: 'r1', kind: 'ranked_candidates', payload: { items: [{ id: 'E1', score: Number.NaN }] } }],
      },
    }).ok,
    false,
  );
});

test('validateIsolatedPanelReturnMessage whitelists only 3 read-only events and rejects send-prompt, HTML, prototype pollution, and oversized payloads', () => {
  const selectOk = validateIsolatedPanelReturnMessage(
    {
      type: 'phytory:stage-select',
      panelId: 'network-mini',
      focusEntity: { key: 'node_id', value: 'N-42', label: 'Node 42' },
      sharedFilters: { cohort: ['A'], score: { min: 0.5, max: 1.0 } },
    },
    { expectedPanelId: 'network-mini' },
  );
  assert.equal(selectOk.ok, true, selectOk.ok ? '' : selectOk.error);
  assert.equal(selectOk.event.readOnly, true);

  const citeOk = validateIsolatedPanelReturnMessage({
    type: 'phytory:stage-cite',
    panelId: 'network-mini',
    citation: {
      title: '节点 N-42 邻域摘要',
      summary: '与 4 个高权重目标节点显著关联。',
      entityId: 'N-42',
      fields: { degree: 4, pValue: 0.002 },
    },
    draftPrompt: '请复核节点 N-42 在不同队列中的稳健性。',
  });
  assert.equal(citeOk.ok, true, citeOk.ok ? '' : citeOk.error);
  assert.equal(citeOk.event.draftPrompt, '请复核节点 N-42 在不同队列中的稳健性。');

  const sendCanvasOk = validateIsolatedPanelReturnMessage({
    type: 'phytory:stage-send-canvas',
    panelId: 'network-mini',
    report: {
      id: 'panel-snapshot-1',
      title: '网络子图快照',
      blocks: [
        { id: 's1', kind: 'summary', title: '结论', markdown: '共 4 条强关联边。' },
        { id: 'k1', kind: 'kpi_strip', payload: { items: [{ label: '边数', value: 4 }] } },
      ],
      provenance: { source: 'isolated-panel', version: 1 },
    },
  });
  assert.equal(sendCanvasOk.ok, true, sendCanvasOk.ok ? '' : sendCanvasOk.error);

  // Fail-closed rejections: phytory:send-prompt, write flags, HTML/JS, prototype pollution, oversized, mismatched panelId
  assert.equal(
    validateIsolatedPanelReturnMessage({
      type: 'phytory:send-prompt',
      panelId: 'network-mini',
      prompt: 'Run rm -rf',
    }).ok,
    false,
  );
  assert.equal(
    validateIsolatedPanelReturnMessage({
      type: 'phytory:stage-cite',
      panelId: 'network-mini',
      citation: { title: 'T', summary: 'S' },
      autoSend: true,
    }).ok,
    false,
  );
  assert.equal(
    validateIsolatedPanelReturnMessage({
      type: 'phytory:stage-select',
      panelId: 'network-mini',
      focusEntity: { key: 'id', value: '1' },
      readOnly: false,
    }).ok,
    false,
  );
  assert.equal(
    validateIsolatedPanelReturnMessage({
      type: 'phytory:stage-cite',
      panelId: 'network-mini',
      citation: { title: 'T', summary: '<img src=x onerror=alert(1)>' },
    }).ok,
    false,
  );
  const protoPayload = JSON.parse('{"type":"phytory:stage-select","panelId":"network-mini","sharedFilters":{"__proto__":{"polluted":true}}}');
  assert.equal(validateIsolatedPanelReturnMessage(protoPayload).ok, false);
  assert.equal(
    validateIsolatedPanelReturnMessage(
      {
        type: 'phytory:stage-select',
        panelId: 'other-panel',
        focusEntity: { key: 'id', value: '1' },
      },
      { expectedPanelId: 'network-mini' },
    ).ok,
    false,
  );
  assert.equal(
    validateIsolatedPanelReturnMessage({
      type: 'phytory:stage-send-canvas',
      panelId: 'network-mini',
      report: {
        id: 'oversized',
        title: 'Big',
        blocks: Array.from({ length: 12 }, (_, idx) => ({
          id: `b${idx}`,
          kind: 'summary',
          markdown: 'x'.repeat(15_000),
        })),
      },
    }).ok,
    false,
  );
});

test('validateStageContextChipPayload and validateCanvasReplayContext enforce lightweight metadata without raw table rows', () => {
  const chipOk = validateStageContextChipPayload({
    workspaceId: 'ws-cohort',
    stageViewId: 'cohort-overview',
    stageViewTitle: '队列总览',
    analysisIndexFingerprint: 'idx-v2-abcdef',
    excludeSemanticMissing: true,
    sharedFilters: { cohort: ['A'], age: { min: 45, max: 80 } },
    focusedEntity: { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' },
    selectedVariable: { name: 'score', label: '综合评分', group: '量表', missingCodes: [-4, 88, 99] },
    activeReportId: 'trajectory-card',
  });
  assert.equal(chipOk.ok, true, chipOk.ok ? '' : chipOk.error);

  // Raw rows / table keys must be rejected
  assert.equal(
    validateStageContextChipPayload({
      workspaceId: 'ws-cohort',
      excludeSemanticMissing: true,
      sharedFilters: {},
      rows: [{ id: 1, val: 2 }],
    }).ok,
    false,
  );
  assert.equal(
    validateStageContextChipPayload({
      workspaceId: 'ws-cohort',
      excludeSemanticMissing: true,
      sharedFilters: {},
      table: { columns: ['a'], rows: [] },
    }).ok,
    false,
  );

  const replayOk = validateCanvasReplayContext({
    version: 1,
    workspaceId: 'ws-cohort',
    stageViewId: 'cohort-overview',
    reportId: 'trajectory-card',
    analysisIndexFingerprint: 'idx-v2-abcdef',
    excludeSemanticMissing: true,
    sharedFilters: { cohort: ['A'] },
    cardFilters: { min_visits: 2 },
    focusedEntity: { key: 'subject_id', value: 'SUBJ-001' },
    sourceSessionId: 'sess-123',
    capturedAt: '2026-12-06T02:00:00Z',
  });
  assert.equal(replayOk.ok, true, replayOk.ok ? '' : replayOk.error);

  // Reject wrong version, raw table dump, HTML
  assert.equal(
    validateCanvasReplayContext({
      version: 2,
      workspaceId: 'ws-cohort',
      capturedAt: '2026-12-06T02:00:00Z',
    }).ok,
    false,
  );
  assert.equal(
    validateCanvasReplayContext({
      version: 1,
      workspaceId: 'ws-cohort',
      capturedAt: '2026-12-06T02:00:00Z',
      rows: [{ a: 1 }],
    }).ok,
    false,
  );
});

test('protocol filter parity: set_report_filters supports multiselect/range, partial mode preserves null without defaults/unrelated required, and empty sharedFilterDefs fails closed (Finding 3)', () => {
  const filterDefsRes = validateReportFilterDefs([
    {
      key: 'cohort',
      label: '队列',
      type: 'select',
      required: true,
      options: [
        { value: 'A', label: 'A' },
        { value: 'B', label: 'B' },
      ],
    },
    {
      key: 'sites',
      label: '中心',
      type: 'multiselect',
      required: false,
      defaultValue: ['S1'],
      options: [
        { value: 'S1', label: 'S1' },
        { value: 'S2', label: 'S2' },
      ],
    },
    {
      key: 'age',
      label: '年龄',
      type: 'range',
      required: false,
      defaultValue: { min: 40, max: 80 },
      min: 18,
      max: 100,
    },
  ]);
  assert.equal(filterDefsRes.ok, true);
  const defs = filterDefsRes.filters;

  // 1. set_report_filters supports string[] and { min, max } both WITHOUT and WITH filterDefs
  const looseReportFilters = validateStageAction({
    action: 'set_report_filters',
    reportId: 'cohort-qc',
    filters: {
      sites: ['S1', 'S2'],
      age: { min: 45, max: 75 },
      note: null,
    },
  });
  assert.equal(looseReportFilters.ok, true, looseReportFilters.ok ? '' : looseReportFilters.error);
  assert.deepEqual(looseReportFilters.action.filters, {
    sites: ['S1', 'S2'],
    age: { min: 45, max: 75 },
    note: null,
  });

  // Malformed range / non-string array still rejected without filterDefs
  assert.equal(
    validateStageAction({
      action: 'set_report_filters',
      reportId: 'cohort-qc',
      filters: { age: { min: 90, max: 40 } },
    }).ok,
    false,
  );
  assert.equal(
    validateStageAction({
      action: 'set_report_filters',
      reportId: 'cohort-qc',
      filters: { bad: { nested: true } },
    }).ok,
    false,
  );

  const typedReportFilters = validateStageAction(
    {
      action: 'set_report_filters',
      reportId: 'cohort-qc',
      filters: { cohort: 'A', sites: ['S2'], age: { min: 50, max: 70 } },
    },
    { filterDefs: defs },
  );
  assert.equal(typedReportFilters.ok, true, typedReportFilters.ok ? '' : typedReportFilters.error);
  assert.deepEqual(typedReportFilters.action.filters, {
    cohort: 'A',
    sites: ['S2'],
    age: { min: 50, max: 70 },
  });

  // 2. partial: true on validateReportFilterValues & validateSharedFiltersMap:
  //    - preserves explicit null to allow clearing
  //    - does NOT inject untouched defaults (sites, age)
  //    - does NOT fail because unrelated filter `cohort` is required: true
  const partialRes = validateReportFilterValues(defs, { age: null }, { partial: true });
  assert.equal(partialRes.ok, true, partialRes.ok ? '' : partialRes.error);
  assert.deepEqual(partialRes.values, { age: null });
  assert.equal(Object.hasOwn(partialRes.values, 'sites'), false);
  assert.equal(Object.hasOwn(partialRes.values, 'cohort'), false);

  const partialMapRes = validateSharedFiltersMap(
    { sites: ['S2'], age: null },
    { filterDefs: defs, partial: true },
  );
  assert.equal(partialMapRes.ok, true, partialMapRes.ok ? '' : partialMapRes.error);
  assert.deepEqual(partialMapRes.filters, { sites: ['S2'], age: null });

  // Clearing a required key itself with explicit null still fails
  assert.equal(validateReportFilterValues(defs, { cohort: null }, { partial: true }).ok, false);
  // Unknown key still fails in partial mode
  assert.equal(validateReportFilterValues(defs, { undeclared: 'x' }, { partial: true }).ok, false);

  // 3. set_shared_filters partial patch (replace !== true) preserves null & ignores unrelated required/defaults
  const sharedPatch = validateStageAction(
    {
      action: 'set_shared_filters',
      filters: { age: null },
    },
    { sharedFilterDefs: defs },
  );
  assert.equal(sharedPatch.ok, true, sharedPatch.ok ? '' : sharedPatch.error);
  assert.deepEqual(sharedPatch.action.filters, { age: null });

  // set_shared_filters with replace: true still requires full validation (cohort is required)
  const sharedReplaceMissingReq = validateStageAction(
    {
      action: 'set_shared_filters',
      replace: true,
      filters: { sites: ['S2'] },
    },
    { sharedFilterDefs: defs },
  );
  assert.equal(sharedReplaceMissingReq.ok, false);

  // 4. phytory:stage-select partial patch preserves null & ignores unrelated required/defaults
  const panelPatch = validateIsolatedPanelReturnMessage(
    {
      type: 'phytory:stage-select',
      panelId: 'network-mini',
      sharedFilters: { age: null, sites: ['S2'] },
    },
    { expectedPanelId: 'network-mini', sharedFilterDefs: defs },
  );
  assert.equal(panelPatch.ok, true, panelPatch.ok ? '' : panelPatch.error);
  assert.deepEqual(panelPatch.event.sharedFilters, { age: null, sites: ['S2'] });

  // 5. Explicit empty sharedFilterDefs: [] strictly rejects any undeclared sharedFilters keys (fail-closed!)
  assert.equal(
    validateSharedFiltersMap({ sneaky: 'x' }, { filterDefs: [], partial: true }).ok,
    false,
  );
  assert.equal(
    validateSharedFiltersMap({}, { filterDefs: [], partial: true }).ok,
    true,
  );
  assert.equal(
    validateIsolatedPanelReturnMessage(
      {
        type: 'phytory:stage-select',
        panelId: 'network-mini',
        sharedFilters: { sneaky: 'x' },
      },
      { expectedPanelId: 'network-mini', sharedFilterDefs: [] },
    ).ok,
    false,
  );
  assert.equal(
    validateStageAction(
      {
        action: 'set_shared_filters',
        filters: { sneaky: 'x' },
      },
      { sharedFilterDefs: [] },
    ).ok,
    false,
  );

  // 6. Exported validateFocusEntityObject validates clean entity and rejects bad fields
  const focusOk = validateFocusEntityObject({ key: 'subject_id', value: 'S-1', label: 'Subject 1' });
  assert.equal(focusOk.ok, true);
  assert.deepEqual(focusOk.entity, { key: 'subject_id', value: 'S-1', label: 'Subject 1' });
  assert.equal(validateFocusEntityObject({ key: 'subject_id', value: 'S-1', extra: 1 }).ok, false);
});
