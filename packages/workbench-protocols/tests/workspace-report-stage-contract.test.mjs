import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BASE_STAGE_ACTIONS,
  MAX_REPORT_QUERY_ROWS,
  normalizeReportStageCard,
  validateDomainReportPreset,
  validateDomainStageActionDef,
  validateReadOnlyReportSql,
  validateReportFilterDefs,
  validateReportFilterValues,
  validateReportSlug,
  validateStageAction,
  validateWorkspaceLocalReportPreset,
} from '../src/workspace-report-stage-contract.mjs';

test('BASE_STAGE_ACTIONS exposes frozen 4 canonical base actions', () => {
  assert.deepEqual(BASE_STAGE_ACTIONS, [
    'focus_report',
    'set_report_filters',
    'emit_composed_report',
    'pin_report',
  ]);
  assert.equal(Object.isFrozen(BASE_STAGE_ACTIONS), true);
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
