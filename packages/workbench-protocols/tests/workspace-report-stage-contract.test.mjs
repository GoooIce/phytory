import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BASE_STAGE_ACTIONS,
  CHART_TOOL_NAMES,
  DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT,
  ISOLATED_PANEL_RETURN_EVENT_TYPES,
  MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES,
  MAX_ISOLATED_PANEL_MESSAGE_BYTES,
  MAX_REPORT_QUERY_ROWS,
  MAX_SQL_IN_LIST_ITEMS,
  MAX_VARIABLE_DICTIONARY_SLICE_LIMIT,
  REPORT_CARD_SPANS,
  REPORT_CARD_SPAN_COLS,
  REPORT_FILTER_TYPES,
  REPORT_STAGE_BLOCK_KINDS,
  REPORT_STAGE_EXTENDED_CHART_TYPES,
  WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  bindReadOnlyReportSql,
  buildChartArtifactCard,
  buildComposedReportArtifactCard,
  canonicalArtifactCardId,
  extractSessionArtifactCards,
  extractSessionStageOutputs,
  extractSessionToolOutputs,
  extractTextFromContent,
  filterMissingCodesForSqlColType,
  filterVariableDictionaryEntries,
  matchesVariableDictionaryQuery,
  normalizeChartToComposedReportAction,
  normalizeReportStageCard,
  normalizeVariableDictionarySlice,
  parseSessionLogJsonl,
  resolveVariableMissingCodeDefs,
  resolveVariableMissingCodes,
  sliceVariableDictionary,
  tryParseJsonObject,
  unwrapStageActionEnvelope,
  validateAnalysisIndexManifest,
  validateCanvasReplayContext,
  validateFocusEntityObject,
  validateIsolatedPanelReturnMessage,
  validateKpiStripPayload,
  validateRankedCandidatesPayload,
  validateReadOnlyReportSql,
  validateReportFilterDefs,
  validateReportFilterValues,
  validateReportSlug,
  validateSharedFiltersMap,
  validateStageAction,
  validateStageContextChipPayload,
  validateStageViewDef,
  validateVariableDictionary,
  validateVariableDictionaryBlockPayload,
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
    'phytory:stage-presentation',
    'phytory:stage-export-image',
  ]);
  assert.equal(MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES, 4 * 1024 * 1024);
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

test('bindReadOnlyReportSql shares the single SQL lexer, rewrites :key/$key & IN (:key), enforces 100-item cap & element types, and dialect-coerces booleans', () => {
  assert.equal(MAX_SQL_IN_LIST_ITEMS, 100);

  // Positive: named :key & $key, IN (:list) with comment, NOT IN (:empty), string literals & :: cast preserved
  const generic = bindReadOnlyReportSql(
    "SELECT score::DOUBLE AS s, ':ignored' AS tag, \"col:x\" FROM obs WHERE cohort IN ( :cohorts /* allowed */ ) AND grp NOT IN (:empty_list) AND active = $active AND min_v >= :min_v AND missing_param = :unset;",
    { cohorts: ['A', 'B'], empty_list: [], active: true, min_v: 12.5 },
  );
  assert.equal(generic.ok, true);
  assert.equal(
    generic.sql,
    "SELECT score::DOUBLE AS s, ':ignored' AS tag, \"col:x\" FROM obs WHERE cohort IN ( ?, ?   ) AND grp NOT IN (?) AND active = ? AND min_v >= ? AND missing_param = ?",
  );
  assert.deepEqual(generic.boundValues, ['A', 'B', null, true, 12.5, null]);
  assert.deepEqual(generic.params, ['cohorts', 'empty_list', 'active', 'min_v', 'unset']);

  // Positive: sqlite dialect coerces booleans (scalar and IN list) to 1/0 and serializes range objects
  const sqliteBound = bindReadOnlyReportSql(
    'SELECT id FROM obs WHERE flag = :flag AND flags IN (:flags) AND meta = :meta',
    { flag: false, flags: [true, false], meta: { min: 1, max: 5 } },
    { dialect: 'sqlite' },
  );
  assert.equal(sqliteBound.ok, true);
  assert.deepEqual(sqliteBound.boundValues, [0, 1, 0, '{"min":1,"max":5}']);

  // Positive: exact 100-item list succeeds
  const max100 = bindReadOnlyReportSql(
    'SELECT id FROM obs WHERE id IN (:ids)',
    { ids: Array.from({ length: 100 }, (_, i) => i) },
  );
  assert.equal(max100.ok, true);
  assert.equal(max100.boundValues.length, 100);

  // Negative / fail-closed: 101-item list, invalid element types, non-finite numbers, positional ?, mutating SQL, non-object params
  const overCap = bindReadOnlyReportSql(
    'SELECT id FROM obs WHERE id IN (:ids)',
    { ids: Array.from({ length: 101 }, (_, i) => i) },
  );
  assert.equal(overCap.ok, false);
  assert.match(overCap.error, /100/);

  for (const badList of [[null], [undefined], [{ a: 1 }], [[1]], [Number.NaN], [Number.POSITIVE_INFINITY]]) {
    const res = bindReadOnlyReportSql('SELECT id FROM obs WHERE id IN (:ids)', { ids: badList });
    assert.equal(res.ok, false, `Expected bad list element to be rejected: ${JSON.stringify(badList)}`);
  }

  assert.equal(bindReadOnlyReportSql('SELECT id FROM obs WHERE x = ?', {}).ok, false);
  assert.equal(bindReadOnlyReportSql('SELECT id FROM obs WHERE x = :x', { x: Number.NaN }).ok, false);
  assert.equal(bindReadOnlyReportSql('SELECT id FROM obs WHERE x = :x', { x: Number.POSITIVE_INFINITY }).ok, false);
  assert.equal(bindReadOnlyReportSql('SELECT id FROM obs WHERE x = :x', ['not-an-object']).ok, false);
  assert.equal(bindReadOnlyReportSql('DELETE FROM obs WHERE id = :id', { id: 1 }).ok, false);
  assert.equal(bindReadOnlyReportSql('SELECT 1 /* DROP TABLE x */ WHERE id = :id', { id: 1 }).ok, false);
});

test('filterMissingCodesForSqlColType reconciles numeric/text SQL type families (HUGEINT, STRING, DOUB, FLOA, INTERVAL) across JS and Python', () => {
  const mixed = [-4, 9999, 'NA', 'UNK', Number.NaN, 'bad\0code'];

  for (const numType of ['INTEGER', 'HUGEINT', 'BIGINT', 'DOUBLE', 'DOUB', 'FLOAT', 'FLOA', 'REAL', 'DECIMAL(10,2)', 'NUMERIC']) {
    assert.deepEqual(filterMissingCodesForSqlColType(mixed, numType), [-4, 9999], `numeric mismatch for ${numType}`);
  }
  for (const txtType of ['VARCHAR', 'CHAR(8)', 'TEXT', 'STRING', 'CLOB']) {
    assert.deepEqual(filterMissingCodesForSqlColType(mixed, txtType), ['NA', 'UNK'], `text mismatch for ${txtType}`);
  }

  // Non-numeric / non-text types (e.g., INTERVAL, DATE, BOOLEAN, untyped)
  assert.deepEqual(filterMissingCodesForSqlColType(mixed, 'INTERVAL', { strictTyped: true }), []);
  assert.deepEqual(filterMissingCodesForSqlColType(mixed, 'DATE', { strictTyped: true }), []);
  assert.deepEqual(filterMissingCodesForSqlColType(mixed, '', { strictTyped: false }), [-4, 9999, 'NA', 'UNK']);
  assert.deepEqual(filterMissingCodesForSqlColType(null, 'INTEGER'), []);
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

test('validateStageAction validates base read-only actions, blocks HTML/script, and rejects unknown or retired pack actions fail-closed', () => {
  // Validate base actions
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
        { id: 'b3', kind: 'extension', extensionType: 'custom:qc-strip', payload: { status: 'pass' } },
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

  // Retired namespaced pack actions fail closed
  assert.equal(
    validateStageAction({ action: 'retired-pack:highlight_locus', params: { region: 'R1' } }).ok,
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
      source: 'workspace_local',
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

test('validateIsolatedPanelReturnMessage whitelists only 4 read-only events and rejects send-prompt, HTML, prototype pollution, and oversized payloads', () => {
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

  const presentEnterOk = validateIsolatedPanelReturnMessage(
    {
      type: 'phytory:stage-presentation',
      panelId: 'network-mini',
      active: true,
      notice: '演示态 · 仅供展示参考',
      readOnly: true,
    },
    { expectedPanelId: 'network-mini' },
  );
  assert.equal(presentEnterOk.ok, true, presentEnterOk.ok ? '' : presentEnterOk.error);
  if (presentEnterOk.ok) {
    assert.deepEqual(presentEnterOk.event, {
      type: 'phytory:stage-presentation',
      panelId: 'network-mini',
      active: true,
      notice: '演示态 · 仅供展示参考',
      readOnly: true,
    });
  }

  const presentExitOk = validateIsolatedPanelReturnMessage(
    {
      type: 'phytory:stage-presentation',
      panelId: 'network-mini',
      active: false,
    },
    { expectedPanelId: 'network-mini' },
  );
  assert.equal(presentExitOk.ok, true, presentExitOk.ok ? '' : presentExitOk.error);
  if (presentExitOk.ok) {
    assert.deepEqual(presentExitOk.event, {
      type: 'phytory:stage-presentation',
      panelId: 'network-mini',
      active: false,
      readOnly: true,
    });
  }

  // Fail-closed rejections for phytory:stage-presentation
  const badPresentationCases = [
    { type: 'phytory:stage-presentation', panelId: 'network-mini' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: 'true' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: 1 },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: null },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, notice: '<script>alert(1)</script>' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, notice: '<img src=x onerror=alert(1)>' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, notice: 'javascript:alert(1)' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, notice: '   ' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, notice: 'x'.repeat(201) },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, notice: 'line1\nline2' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, notice: null },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, extraField: 'nope' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, readOnly: false },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, readOnly: 'true' },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, writesTruth: true },
    { type: 'phytory:stage-presentation', panelId: 'network-mini', active: true, autoSend: true },
    JSON.parse('{"type":"phytory:stage-presentation","panelId":"network-mini","active":true,"__proto__":{"polluted":true}}'),
  ];
  for (const bad of badPresentationCases) {
    assert.equal(
      validateIsolatedPanelReturnMessage(bad, { expectedPanelId: 'network-mini' }).ok,
      false,
      `should reject malformed phytory:stage-presentation payload: ${JSON.stringify(bad)}`,
    );
  }
  assert.equal(
    validateIsolatedPanelReturnMessage(
      { type: 'phytory:stage-presentation', panelId: 'other-panel', active: true, readOnly: true },
      { expectedPanelId: 'network-mini' },
    ).ok,
    false,
  );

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

test('validateIsolatedPanelReturnMessage validates phytory:stage-export-image up to 4MB and fails closed on unsafe payloads', () => {
  const smallPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const smallPngUrl = `data:image/png;base64,${smallPngBase64}`;

  const validSmall = validateIsolatedPanelReturnMessage(
    {
      type: 'phytory:stage-export-image',
      panelId: 'figure-panel',
      filename: 'volcano_plot-2026.png',
      dataUrl: smallPngUrl,
      mimeType: 'image/png',
      readOnly: true,
    },
    { expectedPanelId: 'figure-panel' },
  );
  assert.equal(validSmall.ok, true, validSmall.ok ? '' : validSmall.error);
  if (validSmall.ok) {
    assert.deepEqual(validSmall.event, {
      type: 'phytory:stage-export-image',
      panelId: 'figure-panel',
      filename: 'volcano_plot-2026.png',
      mimeType: 'image/png',
      dataUrl: smallPngUrl,
      readOnly: true,
    });
  }

  // Larger than 128KB general cap but under 4MB export cap succeeds cleanly
  const largePngUrl = `data:image/png;base64,${'A'.repeat(MAX_ISOLATED_PANEL_MESSAGE_BYTES + 65_536)}`;
  const validLarge = validateIsolatedPanelReturnMessage(
    {
      type: 'phytory:stage-export-image',
      panelId: 'figure-panel',
      filename: 'highres_chart.png',
      dataUrl: largePngUrl,
    },
    { expectedPanelId: 'figure-panel' },
  );
  assert.equal(validLarge.ok, true, validLarge.ok ? '' : validLarge.error);
  if (validLarge.ok) {
    assert.equal(validLarge.event.mimeType, 'image/png');
    assert.equal(validLarge.event.readOnly, true);
  }

  // Exceeds 4MB cap -> fail-closed
  const oversizedPngUrl = `data:image/png;base64,${'A'.repeat(MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES + 64)}`;
  assert.equal(
    validateIsolatedPanelReturnMessage(
      {
        type: 'phytory:stage-export-image',
        panelId: 'figure-panel',
        filename: 'too_big.png',
        dataUrl: oversizedPngUrl,
        readOnly: true,
      },
      { expectedPanelId: 'figure-panel' },
    ).ok,
    false,
  );

  // Non-PNG, path traversal, bad filename, short base64, readOnly: false, extra fields, HTML/script, proto pollution
  const invalidCases = [
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.jpg', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: '../escape.png', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'sub/dir.png', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'sub\\dir.png', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'a..b.png', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: '.hidden.png', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: `${'a'.repeat(121)}.png`, dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: '<script>.png', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', mimeType: 'image/jpeg', dataUrl: smallPngUrl },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: `data:image/jpeg;base64,${smallPngBase64}` },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: `data:image/svg+xml;base64,${smallPngBase64}` },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: 'data:image/png;base64,short' },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: '<script>alert(1)</script>' },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: smallPngUrl, readOnly: false },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: smallPngUrl, readOnly: 'true' },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: smallPngUrl, writesTruth: true },
    { type: 'phytory:stage-export-image', panelId: 'figure-panel', filename: 'plot.png', dataUrl: smallPngUrl, extraKey: 'bad' },
    { type: 'phytory:stage-export-image', panelId: 'other-panel', filename: 'plot.png', dataUrl: smallPngUrl },
    JSON.parse(`{"type":"phytory:stage-export-image","panelId":"figure-panel","filename":"plot.png","dataUrl":"${smallPngUrl}","__proto__":{"polluted":true}}`),
  ];
  for (const bad of invalidCases) {
    assert.equal(
      validateIsolatedPanelReturnMessage(bad, { expectedPanelId: 'figure-panel' }).ok,
      false,
      `should reject invalid phytory:stage-export-image payload: ${JSON.stringify(bad).slice(0, 140)}`,
    );
  }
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

test('canonical Universal Stage Block validators accept reconciled .d.mts interactive fields and reject malformed/unknown keys fail-closed', () => {
  // 1. kpi_strip positive (all interactive/display fields)
  const kpiOk = validateKpiStripPayload({
    subtitle: '基线队列统计',
    note: '口径说明：已隔离缺失码',
    excludesSemanticMissing: true,
    items: [
      {
        id: 'n-total',
        label: '纳入样本数',
        value: 12480,
        unit: '例',
        delta: 120,
        deltaLabel: '较基线',
        trend: 'up',
        tone: 'ok',
        excludesSemanticMissing: true,
        note: '有效观测',
        entityKey: 'cohort_id',
        entityValue: 42,
      },
      {
        id: 'rate-1',
        label: '完整率',
        value: '96.4%',
        delta: '-0.2%',
        trend: 'down',
        tone: 'warn',
        entityKey: 'metric',
        entityValue: 'completeness',
      },
    ],
  });
  assert.equal(kpiOk.ok, true, kpiOk.ok ? '' : kpiOk.error);
  assert.equal(kpiOk.payload.excludesSemanticMissing, true);
  assert.equal(kpiOk.payload.note, '口径说明：已隔离缺失码');
  assert.equal(kpiOk.payload.items[0].trend, 'up');
  assert.equal(kpiOk.payload.items[0].entityKey, 'cohort_id');
  assert.equal(kpiOk.payload.items[0].entityValue, '42');
  assert.equal(kpiOk.payload.items[1].entityValue, 'completeness');

  // kpi_strip fail-closed cases
  const kpiBadCases = [
    { items: [{ label: 'A', value: 1 }], excludeSemanticMissing: true }, // singular dialect rejected
    { items: [{ label: 'A', value: 1, status: 'ok' }] }, // status dialect rejected
    { items: [{ label: 'A', value: 1, trend: 'sideways' }] },
    { items: [{ label: 'A', value: 1, tone: 'good' }] },
    { items: [{ label: 'A', value: 1, entityKey: 'metric' }] }, // missing entityValue
    { items: [{ label: 'A', value: 1, entityValue: 'm1' }] }, // missing entityKey
    { items: [{ label: 'A', value: 1, entityKey: 'bad key!', entityValue: 'm1' }] },
    { items: [{ label: 'A', value: 1, entityKey: 'metric', entityValue: '<script>x</script>' }] },
    { items: [{ label: 'A', value: 1 }], note: '<img src=x onerror=alert(1)>' },
    { items: [{ label: 'A', value: 1 }], excludesSemanticMissing: 'yes' },
    { items: [] },
  ];
  for (const bad of kpiBadCases) {
    assert.equal(validateKpiStripPayload(bad).ok, false, `Expected bad kpi_strip rejected: ${JSON.stringify(bad)}`);
  }

  // 2. ranked_candidates positive (threshold, higherIsBetter, defaultWeight, tags, entityKey/entityValue, maxDisplay, note)
  const rankedOk = validateRankedCandidatesPayload({
    entityKey: 'candidate_id',
    threshold: {
      metric: 'effect',
      label: '效应阈值',
      direction: 'desc',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: 0.3,
    },
    thresholdMetric: 'effect',
    thresholdDirection: 'desc',
    minThreshold: 0,
    maxThreshold: 1,
    maxDisplay: 20,
    defaultWeights: { effect: 70, stability: 30 },
    metrics: [
      { key: 'effect', label: '效应强度', defaultWeight: 0.7, min: 0, max: 1, higherIsBetter: true, direction: 'desc', unit: 'sd' },
      { key: 'p_val', label: 'P 值', weight: 0.3, min: 0, max: 1, higherIsBetter: false, direction: 'asc' },
    ],
    items: [
      {
        id: 'C-01',
        label: '候选 Alpha',
        subtitle: '队列一',
        entityKey: 'feature_id',
        entityValue: 101,
        score: 0.88,
        scores: { effect: 0.9, p_val: 0.01 },
        badge: '优先',
        tags: ['Tier-1', 'Verified'],
        note: '稳定复现',
        metadata: { cohort: 'A', valid: true, n: 42 },
      },
    ],
    deterministic: true,
  });
  assert.equal(rankedOk.ok, true, rankedOk.ok ? '' : rankedOk.error);
  assert.equal(rankedOk.payload.maxDisplay, 20);
  assert.equal(rankedOk.payload.threshold.label, '效应阈值');
  assert.equal(rankedOk.payload.metrics[0].defaultWeight, 0.7);
  assert.equal(rankedOk.payload.metrics[1].higherIsBetter, false);
  assert.equal(rankedOk.payload.items[0].entityKey, 'feature_id');
  assert.equal(rankedOk.payload.items[0].entityValue, '101');
  assert.deepEqual(rankedOk.payload.items[0].tags, ['Tier-1', 'Verified']);
  assert.equal(rankedOk.payload.items[0].note, '稳定复现');
  assert.equal(rankedOk.payload.deterministic, true);

  // ranked_candidates fail-closed cases
  const rankedBadCases = [
    { items: [] }, // empty items rejected
    { items: [{ id: 'C1', score: 0.5 }], deterministic: false },
    { candidates: [{ id: 'C1', score: 0.5 }] }, // legacy dialect rejected
    { items: [{ id: 'C1', metrics: { a: 0.5 } }] }, // item.metrics dialect rejected
    { items: [{ id: 'C1', score: 0.5 }], threshold: { min: 1, max: 0 } },
    { items: [{ id: 'C1', score: 0.5 }], threshold: { step: 0 } },
    { items: [{ id: 'C1', score: 0.5 }], threshold: { direction: 'up' } },
    { items: [{ id: 'C1', score: 0.5 }], threshold: { extra: 1 } },
    { items: [{ id: 'C1', score: 0.5 }], minThreshold: 2, maxThreshold: 1 },
    { items: [{ id: 'C1', score: 0.5 }], thresholdDirection: 'sideways' },
    { items: [{ id: 'C1', score: 0.5 }], maxDisplay: 0 },
    { items: [{ id: 'C1', score: 0.5 }], maxDisplay: MAX_REPORT_QUERY_ROWS + 1 },
    { items: [{ id: 'C1', score: 0.5 }], metrics: [{ key: 'a', label: 'A', defaultWeight: -1 }] },
    { items: [{ id: 'C1', score: 0.5 }], metrics: [{ key: 'a', label: 'A', direction: 'asc', higherIsBetter: true }] },
    { items: [{ id: 'C1', score: 0.5 }], metrics: [{ key: 'a', label: 'A', min: 10, max: 2 }] },
    { items: [{ id: 'C1', score: 0.5 }], metrics: [{ key: 'a', label: 'A' }, { key: 'a', label: 'Dup' }] },
    { items: [{ id: 'C1', score: 0.5, tags: ['<script>x</script>'] }] },
    { items: [{ id: 'C1', score: 0.5, entityKey: 'bad key!' }] },
    { items: [{ id: 'C1', score: 0.5, entityValue: '' }] },
    { items: [{ id: 'C1', score: 0.5, note: '' }] },
    { items: [{ id: 'C1', score: 0.5, note: '<div onclick=alert(1)>html</div>' }] },
  ];
  for (const bad of rankedBadCases) {
    assert.equal(validateRankedCandidatesPayload(bad).ok, false, `Expected bad ranked_candidates rejected: ${JSON.stringify(bad)}`);
  }

  // 3. variable_dictionary block payload + completeness + slice metadata parity
  const dictBlockOk = validateVariableDictionaryBlockPayload({
    id: 'cohort-dict',
    title: '队列变量字典',
    description: '标准纵向字段元数据',
    version: '2.1.0',
    useWorkspaceDictionary: true,
    totalVariables: 120,
    matchedVariables: 2,
    returnedVariables: 1,
    offset: 0,
    limit: 1,
    truncated: true,
    hasMore: true,
    defaultMissingCodes: [{ code: -4, label: '未收集' }],
    groups: ['人口学'],
    variables: [
      {
        name: 'VISIT_AGE',
        label: '访视年龄',
        group: '人口学',
        dataType: 'integer',
        completeness: 0.985,
      },
    ],
  });
  assert.equal(dictBlockOk.ok, true, dictBlockOk.ok ? '' : dictBlockOk.error);
  assert.equal(dictBlockOk.payload.version, '2.1.0');
  assert.equal(dictBlockOk.payload.useWorkspaceDictionary, true);
  assert.equal(dictBlockOk.payload.totalVariables, 120);
  assert.equal(dictBlockOk.payload.totalCount, 120);
  assert.equal(dictBlockOk.payload.hasMore, true);
  assert.equal(dictBlockOk.payload.variables[0].completeness, 0.985);

  // useWorkspaceDictionary: true allows omitting variables array
  const dictRefOnly = validateVariableDictionaryBlockPayload({ useWorkspaceDictionary: true });
  assert.equal(dictRefOnly.ok, true, dictRefOnly.ok ? '' : dictRefOnly.error);
  assert.deepEqual(dictRefOnly.payload.variables, []);

  // variable_dictionary fail-closed cases
  const dictBadCases = [
    { variables: [{ name: 'A', label: 'A', completeness: 1.2 }] },
    { variables: [{ name: 'A', label: 'A', completeness: -0.1 }] },
    { variables: [{ name: 'A', label: 'A', completeness: Number.NaN }] },
    { variables: [], totalCount: 10, totalVariables: 20 },
    { variables: [], totalVariables: -1 },
    { variables: [], matchedVariables: -1 },
    { variables: [], returnedVariables: 1.5 },
    { variables: [], offset: -1 },
    { variables: [], limit: 0 },
    { variables: [], hasMore: 'yes' },
    { variables: [], useWorkspaceDictionary: 'true' },
    { variables: [], version: { bad: true } },
    { variables: [], description: '<script>alert(1)</script>' },
    { variables: [], groups: ['<svg onload=1>'] },
    { variables: [], unknownKey: 1 },
  ];
  for (const bad of dictBadCases) {
    assert.equal(validateVariableDictionaryBlockPayload(bad).ok, false, `Expected bad variable_dictionary rejected: ${JSON.stringify(bad)}`);
  }
});

test('canonical Variable Dictionary slicing, normalization, and missing-code search parity across host and client', () => {
  assert.equal(DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT, 200);
  assert.equal(MAX_VARIABLE_DICTIONARY_SLICE_LIMIT, MAX_REPORT_QUERY_ROWS);

  const dictRes = validateVariableDictionary({
    id: 'parity-dict',
    title: '一致性测试字典',
    description: '用于验证宿主与前端检索口径一致',
    version: '1.0',
    defaultMissingCodes: [
      { code: -4, label: '未收集' },
      { code: 99, label: '未知' },
    ],
    variables: [
      {
        name: 'VISIT_AGE',
        label: '访视年龄',
        labelEn: 'Age at Visit',
        group: '人口学',
        dataType: 'integer',
        completeness: 0.99,
      },
      {
        name: 'STATUS_CODE',
        label: '状态编码',
        form: '随访表单',
        dataType: 'categorical',
        valueLabels: { '0': '基线稳定', '2': '显著进展' },
        missingCodes: [{ code: 88, label: '未评估' }],
        useDefaultMissingCodes: true,
      },
      {
        name: 'RECORD_ID',
        label: '记录编号',
        group: '标识',
        dataType: 'id',
      },
    ],
  });
  assert.equal(dictRes.ok, true, dictRes.ok ? '' : dictRes.error);

  // Explicit missing code takes precedence ahead of inherited defaults; ID column omits defaults automatically
  const statusDefs = resolveVariableMissingCodeDefs(dictRes.dictionary.variables[1], dictRes.dictionary.defaultMissingCodes);
  assert.deepEqual(statusDefs.map((c) => c.code), [88, -4, 99]);
  const idDefs = resolveVariableMissingCodeDefs(dictRes.dictionary.variables[2], dictRes.dictionary.defaultMissingCodes);
  assert.deepEqual(idDefs, []);
  assert.deepEqual(resolveVariableMissingCodes(dictRes.dictionary, 'STATUS_CODE'), [88, -4, 99]);
  assert.deepEqual(resolveVariableMissingCodes(dictRes.dictionary, 'RECORD_ID'), []);

  // Host sliceVariableDictionary & client filterVariableDictionaryEntries match resolvedMissingCodes codes and labels identically
  const byMissingCodeHost = sliceVariableDictionary(dictRes.dictionary, { query: '88' });
  const byMissingCodeClient = filterVariableDictionaryEntries(dictRes.dictionary.variables, {
    query: '88',
    defaultMissingCodes: dictRes.dictionary.defaultMissingCodes,
  });
  assert.deepEqual(byMissingCodeHost.variables.map((v) => v.name), ['STATUS_CODE']);
  assert.deepEqual(byMissingCodeClient.map((v) => v.name), ['STATUS_CODE']);

  const byDefaultLabelHost = sliceVariableDictionary(dictRes.dictionary, { query: '未收集' });
  const byDefaultLabelClient = filterVariableDictionaryEntries(dictRes.dictionary.variables, {
    query: '未收集',
    defaultMissingCodes: dictRes.dictionary.defaultMissingCodes,
  });
  // RECORD_ID (dataType: 'id') does NOT inherit -4/未收集
  assert.deepEqual(byDefaultLabelHost.variables.map((v) => v.name), ['VISIT_AGE', 'STATUS_CODE']);
  assert.deepEqual(byDefaultLabelClient.map((v) => v.name), ['VISIT_AGE', 'STATUS_CODE']);

  // Form-only grouping is included in groups[] and matched by group filter
  assert.ok(byDefaultLabelHost.groups.includes('随访表单'));
  const byFormGroup = sliceVariableDictionary(dictRes.dictionary, { group: '随访表单' });
  assert.deepEqual(byFormGroup.variables.map((v) => v.name), ['STATUS_CODE']);
  assert.equal(
    matchesVariableDictionaryQuery(dictRes.dictionary.variables[1], {
      query: '未评估',
      group: '随访表单',
      defaultMissingCodes: dictRes.dictionary.defaultMissingCodes,
    }),
    true,
  );

  // Slice pagination and fail-closed normalizeVariableDictionarySlice
  const page1 = sliceVariableDictionary(dictRes.dictionary, { offset: 0, limit: 2 });
  assert.equal(page1.totalVariables, 3);
  assert.equal(page1.matchedVariables, 3);
  assert.equal(page1.returnedVariables, 2);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.truncated, true);

  const normalized = normalizeVariableDictionarySlice(page1);
  assert.ok(normalized);
  assert.equal(normalized.id, 'parity-dict');
  assert.equal(normalized.version, '1.0');
  assert.equal(normalized.hasMore, true);
  assert.equal(normalized.variables[0].completeness, 0.99);

  // normalizeVariableDictionarySlice fails closed on missing id/title, unknown fields, useWorkspaceDictionary, or XSS
  assert.equal(normalizeVariableDictionarySlice({ title: 'No ID', variables: [] }), null);
  assert.equal(normalizeVariableDictionarySlice({ id: 'x', variables: [] }), null);
  assert.equal(normalizeVariableDictionarySlice({ ...page1, useWorkspaceDictionary: true }), null);
  assert.equal(normalizeVariableDictionarySlice({ ...page1, extraField: 1 }), null);
  assert.equal(normalizeVariableDictionarySlice({ ...page1, title: '<script>x</script>' }), null);
});

test('canonical session-log decoder unifies host/live artifact card IDs and fails closed on errors/mutations', () => {
  assert.equal(Object.isFrozen(CHART_TOOL_NAMES), true);
  assert.ok(CHART_TOOL_NAMES.includes('emit_analysis_chart'));
  assert.equal(extractTextFromContent([{ type: 'text', text: 'hello' }, { content: ['world'] }]), 'hello\nworld');
  assert.deepEqual(tryParseJsonObject('{"a":1}'), { a: 1 });
  assert.equal(tryParseJsonObject('[1,2]'), null);

  // Canonical ID rule never double-prefixes `artifact:` and aligns bare vs anonymous IDs
  assert.equal(canonicalArtifactCardId('composed-1', { sessionId: 'sess-1', kind: 'composed', seq: 4 }), 'artifact:composed-1');
  assert.equal(canonicalArtifactCardId('artifact:composed-1', { sessionId: 'sess-1', kind: 'composed', seq: 4 }), 'artifact:composed-1');
  assert.equal(canonicalArtifactCardId(undefined, { sessionId: 'sess-1', kind: 'composed', seq: 4 }), 'artifact:sess-1-composed-4');
  assert.equal(canonicalArtifactCardId(undefined, { sessionId: 'sess-1', kind: 'chart', seq: 2 }), 'artifact:sess-1-chart-2');

  // unwrapStageActionEnvelope strips schema_version while preserving mutating flags
  const unwrappedSafe = unwrapStageActionEnvelope({
    schema_version: 'stage-action/1',
    action: 'focus_report',
    reportId: 'r1',
    read_only: true,
  });
  assert.equal(Object.hasOwn(unwrappedSafe, 'schema_version'), false);
  assert.equal(validateStageAction(unwrappedSafe).ok, true);
  const unwrappedMut = unwrapStageActionEnvelope({
    schema_version: 'stage-action/1',
    action: 'focus_report',
    reportId: 'r1',
    writesTruth: true,
  });
  assert.equal(unwrappedMut.writesTruth, true);
  assert.equal(validateStageAction(unwrappedMut).ok, false);

  const chartPayload = {
    schema_version: 'analysis-chart/1',
    id: 'trend-chart-1',
    title: '趋势图',
    renderer: 'flint',
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }] },
      chart_spec: { chartType: 'line', encodings: { x: 'x', y: 'y' } },
    },
    provenance: { stat_engine: 'none', script_ref: 'session', data_sha256: 'abc', dataset_source: 'workspace' },
  };
  const composedAction = normalizeChartToComposedReportAction(chartPayload, {
    sessionId: 'sess-parity',
    toolName: 'run_statistical_chart',
    seq: 3,
  });
  assert.equal(composedAction.report.id, 'artifact:trend-chart-1');
  assert.equal(buildChartArtifactCard(chartPayload, { sessionId: 'sess-parity', seq: 3 }).id, 'artifact:trend-chart-1');

  const logText = [
    JSON.stringify({ type: 'session', id: 'sess-parity', cwd: '/workspace/demo' }),
    JSON.stringify({ type: 'user/message', seq: 1, data: { content: '生成图表和组合结论' } }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 2,
      data: { message: { content: [{ type: 'tool_use', id: 'call-chart', name: 'emit_analysis_chart' }] } },
    }),
    JSON.stringify({
      type: 'tool/result',
      seq: 3,
      data: {
        message: {
          source: { callId: 'call-chart' },
          content: [{ type: 'tool_result', content: JSON.stringify({ chart: chartPayload }) }],
        },
      },
    }),
    // Bare report.id ("composed-1") — previously mismatched between live ("composed-1") and host ("artifact:composed-1")
    JSON.stringify({
      type: 'tool/result',
      seq: 4,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'emit_composed_report',
          read_only: true,
          report: {
            id: 'composed-1',
            title: '组合结论一',
            blocks: [{ id: 'b1', kind: 'summary', markdown: '结论 A。' }],
          },
        },
      },
    }),
    // Anonymous emit_composed_report (no report.id, no explicit seq)
    JSON.stringify({
      type: 'tool/result',
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'emit_composed_report',
          read_only: true,
          report: {
            title: '匿名组合结论',
            blocks: [{ id: 'b1', kind: 'summary', markdown: '结论 B。' }],
          },
        },
      },
    }),
    // Already-prefixed report.id must not be double-prefixed
    JSON.stringify({
      type: 'tool/result',
      seq: 7,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'emit_composed_report',
          read_only: true,
          report: {
            id: 'artifact:prefixed-1',
            title: '已带前缀结论',
            blocks: [{ id: 'b1', kind: 'summary', markdown: '结论 C。' }],
          },
        },
      },
    }),
    // Errored tool_result block alongside sibling text block must still be skipped
    JSON.stringify({
      type: 'tool/result',
      seq: 8,
      data: {
        name: 'emit_stage_action',
        message: {
          content: [
            { type: 'tool_result', is_error: true, content: 'failed' },
            {
              type: 'text',
              text: JSON.stringify({
                schema_version: 'stage-action/1',
                action: 'emit_composed_report',
                read_only: true,
                report: { id: 'should-ignore-err', title: 'Should Ignore', blocks: [{ id: 'b1', kind: 'summary', markdown: 'x' }] },
              }),
            },
          ],
        },
      },
    }),
    // Mutating emit_composed_report (read_only: false) must be rejected fail-closed
    JSON.stringify({
      type: 'tool/result',
      seq: 9,
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'emit_composed_report',
          read_only: false,
          report: {
            id: 'mutating-1',
            title: '非法写入结论',
            blocks: [{ id: 'b1', kind: 'summary', markdown: 'blocked' }],
          },
        },
      },
    }),
  ].join('\n');

  const parsedJsonl = parseSessionLogJsonl(logText);
  assert.equal(parsedJsonl.sessionId, 'sess-parity');
  assert.equal(parsedJsonl.cwd, '/workspace/demo');

  const toolOutputs = extractSessionToolOutputs(logText);
  assert.equal(toolOutputs.sessionId, 'sess-parity');
  assert.equal(toolOutputs.outputs.length, 5); // seq 8 errored block excluded

  // Host path: extractSessionArtifactCards on parsed events
  const hostCards = extractSessionArtifactCards(parsedJsonl.events, { sessionId: parsedJsonl.sessionId });
  // Live path: extractSessionStageOutputs on raw logText -> validate & build cards
  const liveEvents = extractSessionStageOutputs(logText);
  const liveCards = liveEvents.flatMap((evt) => {
    const validated = validateStageAction(unwrapStageActionEnvelope(evt.rawAction));
    if (!validated.ok || validated.action.action !== 'emit_composed_report') return [];
    const card = buildComposedReportArtifactCard(validated.action.report, {
      sessionId: evt.sessionId,
      kind: evt.kind === 'analysis_chart' ? 'chart' : 'composed',
      toolName: evt.toolName,
      seq: evt.seq,
    });
    return card ? [card] : [];
  });

  // 100% identical canonical card IDs across host and live paths (mutating-1 rejected fail-closed)
  assert.deepEqual(
    hostCards.map((c) => c.id),
    [
      'artifact:trend-chart-1',
      'artifact:composed-1',
      'artifact:sess-parity-composed-5',
      'artifact:prefixed-1',
    ],
  );
  assert.deepEqual(
    liveCards.map((c) => c.id),
    hostCards.map((c) => c.id),
  );
});

test('Workspace Report Stage preserves all 4 analysis-chart/1 renderers (flint, meta_forest, nomogram, publication_asset) and rejects unsafe/malformed charts', () => {
  const baseProv = {
    stat_engine: 'python',
    script_ref: 'scripts/model.py',
    data_sha256: 'b'.repeat(64),
    dataset_source: 'workspace',
    packages: ['scipy==1.15.0'],
  };
  const safeSvg = '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="720" height="440"><rect width="720" height="440" fill="#fff"/></svg>';

  const flintChart = {
    schema_version: 'analysis-chart/1',
    id: 'stage-flint-1',
    title: 'Flint 趋势图',
    renderer: 'flint',
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }, { x: 2, y: 4 }] },
      chart_spec: { chartType: 'Line Chart', encodings: { x: 'x', y: 'y' } },
    },
    provenance: baseProv,
  };

  const metaForestChart = {
    schema_version: 'analysis-chart/1',
    id: 'stage-meta-1',
    title: '随机效应森林图',
    renderer: 'meta_forest',
    model_payload: {
      kind: 'meta_forest',
      mode: 'two_arm_rate',
      effectMeasure: 'OR',
      nullValue: 1,
      logScale: true,
      rows: [
        { label: 'Trial A', effect: 0.72, ciLow: 0.51, ciHigh: 1.02, weight: 48 },
        { label: 'Trial B', effect: 0.65, ciLow: 0.45, ciHigh: 0.94, weight: 52 },
      ],
      pooled: {
        label: 'Pooled (Random)',
        effect: 0.68,
        ciLow: 0.54,
        ciHigh: 0.86,
        model: 'random',
        i2: 14.2,
        qStat: 1.17,
        qP: 0.28,
      },
    },
    publication_asset: { svg_path: '/tmp/stat/meta_forest.svg', svg_content: safeSvg, dpi: 300 },
    provenance: { ...baseProv, script_content: 'if a < b:\n    print("ok")\n' },
  };

  const nomogramChart = {
    schema_version: 'analysis-chart/1',
    id: 'stage-nomogram-1',
    title: 'Cox 生存列线图',
    renderer: 'nomogram',
    model_payload: {
      kind: 'nomogram',
      modelType: 'cox',
      outcomeLabel: '总生存概率',
      intercept: 0,
      baselineSurvivals: [
        { label: '1 年生存率', time: 12, baselineSurvival: 0.9 },
      ],
      predictors: [
        { name: 'age', label: '年龄', kind: 'continuous', min: 30, max: 80, coefficient: 0.04, reference: 30 },
        {
          name: 'arm',
          label: '分组',
          kind: 'categorical',
          levels: [
            { value: 'ctrl', label: '对照', coefficient: 0 },
            { value: 'trt', label: '干预', coefficient: -0.5 },
          ],
        },
      ],
      maxAxisPoints: 100,
    },
    publication_asset: { svg_path: '/tmp/stat/nomogram.svg', svg_content: safeSvg, dpi: 300 },
    provenance: baseProv,
  };

  const publicationChart = {
    schema_version: 'analysis-chart/1',
    id: 'stage-pub-1',
    title: '期刊单栏矢量图',
    renderer: 'publication_asset',
    publication_asset: {
      svg_path: 'figures/fig1.svg',
      svg_content: safeSvg,
      dpi: 300,
      width_mm: 89,
      height_mm: 60,
    },
    data_mode: 'verified_data',
    journal_profile: 'nature_single',
    provenance: baseProv,
  };

  // Malformed & unsafe charts that MUST be dropped fail-closed on both host and live paths
  const unsafeSvgPub = {
    ...publicationChart,
    id: 'stage-bad-svg',
    publication_asset: { svg_content: '<svg onload="alert(1)"><script>alert(1)</script></svg>' },
  };
  const malformedMeta = {
    schema_version: 'analysis-chart/1',
    id: 'stage-bad-meta',
    title: 'Broken Meta',
    renderer: 'meta_forest',
    provenance: baseProv,
  };
  const xssNomogram = {
    ...nomogramChart,
    id: 'stage-bad-xss',
    title: '<script>alert(1)</script>',
  };

  const logText = [
    JSON.stringify({ type: 'session', id: 'sess-renderers', cwd: '/workspace/demo' }),
    JSON.stringify({ type: 'user/message', seq: 1, data: { content: '运行四种图表渲染' } }),
    JSON.stringify({ type: 'tool/result', seq: 2, data: { name: 'emit_analysis_chart', output: flintChart } }),
    // `run_statistical_chart` wraps output as `{ analysis_chart, summary, script_path, svg_path }`
    JSON.stringify({ type: 'tool/result', seq: 3, data: { name: 'run_statistical_chart', output: { analysis_chart: metaForestChart, summary: {} } } }),
    JSON.stringify({ type: 'tool/result', seq: 4, data: { name: 'run_statistical_chart', output: { analysis_chart: nomogramChart, summary: {} } } }),
    JSON.stringify({ type: 'tool/result', seq: 5, data: { name: 'emit_publication_figure', output: publicationChart } }),
    JSON.stringify({ type: 'tool/result', seq: 6, data: { name: 'emit_publication_figure', output: unsafeSvgPub } }),
    JSON.stringify({ type: 'tool/result', seq: 7, data: { name: 'run_statistical_chart', output: { analysis_chart: malformedMeta } } }),
    JSON.stringify({ type: 'tool/result', seq: 8, data: { name: 'run_statistical_chart', output: { analysis_chart: xssNomogram } } }),
  ].join('\n');

  const hostCards = extractSessionArtifactCards(logText);
  assert.deepEqual(
    hostCards.map((c) => c.id),
    [
      'artifact:stage-flint-1',
      'artifact:stage-meta-1',
      'artifact:stage-nomogram-1',
      'artifact:stage-pub-1',
    ],
  );
  assert.deepEqual(
    hostCards.map((c) => c.chart?.renderer),
    ['flint', 'meta_forest', 'nomogram', 'publication_asset'],
  );

  // Live path parity: extractSessionStageOutputs -> validateStageAction -> buildComposedReportArtifactCard
  const liveEvents = extractSessionStageOutputs(logText);
  const liveCards = liveEvents.flatMap((evt) => {
    const validated = validateStageAction(unwrapStageActionEnvelope(evt.rawAction));
    if (!validated.ok || validated.action.action !== 'emit_composed_report') return [];
    const card = buildComposedReportArtifactCard(validated.action.report, {
      sessionId: evt.sessionId,
      kind: 'chart',
      toolName: evt.toolName,
      seq: evt.seq,
    });
    return card ? [card] : [];
  });

  assert.deepEqual(
    liveCards.map((c) => c.id),
    hostCards.map((c) => c.id),
  );
  assert.deepEqual(
    liveCards.map((c) => c.chart?.renderer),
    ['flint', 'meta_forest', 'nomogram', 'publication_asset'],
  );

  // Direct normalizeReportStageCard check for non-flint & unsafe charts
  assert.ok(buildChartArtifactCard(metaForestChart, { sessionId: 's1', toolName: 'run_statistical_chart', seq: 1 }));
  assert.ok(buildChartArtifactCard(nomogramChart, { sessionId: 's1', toolName: 'run_statistical_chart', seq: 2 }));
  assert.ok(buildChartArtifactCard(publicationChart, { sessionId: 's1', toolName: 'emit_publication_figure', seq: 3 }));
  assert.equal(buildChartArtifactCard(unsafeSvgPub, { sessionId: 's1', toolName: 'emit_publication_figure', seq: 4 }), null);
  assert.equal(buildChartArtifactCard(malformedMeta, { sessionId: 's1', toolName: 'run_statistical_chart', seq: 5 }), null);
  assert.equal(buildChartArtifactCard(xssNomogram, { sessionId: 's1', toolName: 'run_statistical_chart', seq: 6 }), null);
});

test('validateWorkspaceSavedView, normalizeReportStageCard, and validateStageAction support viewId-addressed generative stage views (.phytory/views/<viewId>.json)', async () => {
  const {
    buildComposedReportArtifactCard: buildArtifactCard,
    normalizeReportStageCard: normCard,
    validateStageAction: checkStageAction,
    validateWorkspaceSavedView,
  } = await import('../src/workspace-report-stage-contract.mjs');

  const validCode = [
    'd = WorkspaceData("data/metrics.csv", { limit: 100 })',
    'tbl = DataTable(["metric", "value"], d, "指标明细")',
    'root = Stack([tbl])',
  ].join('\n');

  // 1. emit_composed_report with viewId preserves viewId and span cleanly
  const actionRes = checkStageAction({
    action: 'emit_composed_report',
    viewId: 'cohort-overview',
    span: 'wide',
    title: '队列探索总览',
    blocks: [
      {
        id: 'gen-1',
        kind: 'generative_layout',
        title: '探索表',
        payload: { code: validCode },
      },
    ],
  });
  assert.equal(actionRes.ok, true, actionRes.ok ? '' : actionRes.error);
  if (actionRes.ok && actionRes.action.action === 'emit_composed_report') {
    assert.equal(actionRes.action.report.viewId, 'cohort-overview');
    assert.equal(actionRes.action.report.span, 'wide');
    const built = buildArtifactCard(actionRes.action.report, { sessionId: 's-view' });
    assert.ok(built);
    assert.equal(built.viewId, 'cohort-overview');
    assert.equal(built.id, 'cohort-overview');
    assert.equal(built.span, 'wide');
  }

  // 2. validateWorkspaceSavedView validates .phytory/views/<viewId>.json and rejects traversal/writes/XSS
  const savedOk = validateWorkspaceSavedView({
    schemaVersion: 'workspace-report-stage/2',
    viewId: 'cohort-overview',
    title: '队列探索总览',
    subtitle: '含本地只读数据切片',
    span: 'wide',
    blocks: [
      {
        id: 'gen-1',
        kind: 'generative_layout',
        title: '探索表',
        payload: { code: validCode },
      },
    ],
    readOnly: true,
  });
  assert.equal(savedOk.ok, true, savedOk.ok ? '' : savedOk.error);
  if (savedOk.ok) {
    assert.equal(savedOk.view.viewId, 'cohort-overview');
    assert.equal(savedOk.view.id, 'cohort-overview');
    assert.equal(savedOk.view.readOnly, true);
  }

  // Route A payload shape emitted by saveStageViewToWorkspace (schema_version + updatedAt)
  const routeASaved = validateWorkspaceSavedView({
    schema_version: 'phytory-workspace-view/1',
    viewId: 'cohort-route-a',
    title: '队列探索视图 Route A',
    blocks: [{ id: 'gen-1', kind: 'generative_layout', payload: { code: validCode } }],
    updatedAt: '2026-12-14T22:00:00.000Z',
  });
  assert.equal(routeASaved.ok, true, routeASaved.ok ? '' : routeASaved.error);
  if (routeASaved.ok) {
    assert.equal(routeASaved.view.schemaVersion, 'phytory-workspace-view/1');
    assert.equal(routeASaved.view.savedAt, '2026-12-14T22:00:00.000Z');
    assert.equal(routeASaved.view.updatedAt, '2026-12-14T22:00:00.000Z');
  }
  assert.equal(
    validateWorkspaceSavedView({
      schemaVersion: 'workspace-report-stage/2',
      schema_version: 'phytory-workspace-view/1',
      viewId: 'conflict-schema',
      title: 'Conflicting Schema',
      blocks: [{ id: 's1', kind: 'summary', markdown: 'ok' }],
    }).ok,
    false,
  );

  // Route B micro-app artifact saved view (.phytory/views/<viewId>.json)
  const routeBSaved = validateWorkspaceSavedView({
    schemaVersion: 'generative-artifact-view/1',
    viewId: 'flow-field-saved',
    kind: 'generative-artifact',
    artifactId: 'flow-field',
    title: '已保存涡量场微应用',
    entry: 'index.html',
    artifactPath: '.phytory/artifacts/flow-field/index.html',
    savedRevision: 3,
    savedHash: 'sha256-deadbeef',
    description: '离线涡量场三维交互探索器',
    savedAt: '2026-12-14T22:10:00.000Z',
    readOnly: true,
  });
  assert.equal(routeBSaved.ok, true, routeBSaved.ok ? '' : routeBSaved.error);
  if (routeBSaved.ok) {
    assert.equal(routeBSaved.view.kind, 'generative_artifact');
    assert.equal(routeBSaved.view.artifactId, 'flow-field');
    assert.equal(routeBSaved.view.entry, 'index.html');
    assert.equal(routeBSaved.view.artifactPath, '.phytory/artifacts/flow-field/index.html');
    assert.equal(routeBSaved.view.savedRevision, 3);
    assert.equal(routeBSaved.view.savedHash, 'sha256-deadbeef');
  }
  assert.equal(
    validateWorkspaceSavedView({
      schemaVersion: 'generative-artifact-view/1',
      viewId: 'bad-entry',
      kind: 'generative_artifact',
      artifactId: 'flow-field',
      title: 'Bad Entry',
      entry: '../escape.html',
    }).ok,
    false,
  );
  assert.equal(
    validateWorkspaceSavedView({
      schemaVersion: 'generative-artifact-view/1',
      viewId: 'bad-reserved',
      kind: 'generative_artifact',
      artifactId: 'deliveries',
      title: 'Reserved Dir',
      entry: 'index.html',
    }).ok,
    false,
  );
  assert.equal(
    validateWorkspaceSavedView({
      schemaVersion: 'generative-artifact-view/1',
      viewId: 'bad-path-mismatch',
      kind: 'generative_artifact',
      artifactId: 'flow-field',
      title: 'Path Mismatch',
      entry: 'index.html',
      artifactPath: '.phytory/artifacts/other/index.html',
    }).ok,
    false,
  );

  // Reject unsafe viewIds, mutating flags, empty blocks, or banned Query() inside saved view
  assert.equal(validateWorkspaceSavedView({ viewId: '../escape', title: 'Bad', blocks: [] }).ok, false);
  assert.equal(
    validateWorkspaceSavedView({
      viewId: 'cohort-overview',
      title: 'Mutating',
      writesTruth: true,
      blocks: [{ id: 's1', kind: 'summary', markdown: 'hi' }],
    }).ok,
    false,
  );
  assert.equal(
    validateWorkspaceSavedView({
      viewId: 'cohort-overview',
      title: 'Banned Query',
      blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: 'q = Query("x")\nroot = Stack([q])' } }],
    }).ok,
    false,
  );

  // normalizeReportStageCard preserves valid viewId and rejects traversal viewId
  const cardOk = normCard({
    id: 'cohort-overview',
    viewId: 'cohort-overview',
    kind: 'preset',
    title: '队列探索总览',
    source: 'workspace_view',
    blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: validCode } }],
  });
  assert.ok(cardOk);
  assert.equal(cardOk.viewId, 'cohort-overview');
  assert.equal(
    normCard({
      id: 'cohort-overview',
      viewId: '../bad',
      kind: 'preset',
      title: 'Bad',
      source: 'workspace_view',
    }),
    null,
  );
});
