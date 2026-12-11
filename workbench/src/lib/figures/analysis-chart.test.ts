import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANALYSIS_CHART_SCHEMA_VERSION,
  analysisChartProvenanceLabel,
  extractAnalysisChartsFromTurn,
  extractSelectedDatumFromFlintEvent,
  normalizeFlintSpecAliases,
  validateAnalysisChart,
  type AnalysisChartPayload,
} from './analysis-chart.ts';
import { decodeGraph, encodeGraph } from '../model.ts';

function sampleProvenance(overrides: Record<string, unknown> = {}) {
  return {
    stat_engine: 'python',
    script_ref: 'processed/stat-charts/scatter_001.py',
    data_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    dataset_source: 'user_file',
    packages: ['pandas==3.0.0', 'scipy==1.15.0'],
    ...overrides,
  };
}

function sampleScatterPayload(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'chart-scatter-1',
    title: '氮素处理与根系表型回归散点图',
    subtitle: '用户上传样本表 (n = 6)',
    renderer: 'flint',
    flint_spec: {
      data: {
        values: [
          { nitrogen: 10, root_length: 12.4, group: 'LN' },
          { nitrogen: 20, root_length: 18.1, group: 'LN' },
          { nitrogen: 30, root_length: 23.8, group: 'LN' },
          { nitrogen: 40, root_length: 29.0, group: 'NN' },
          { nitrogen: 50, root_length: 35.2, group: 'NN' },
          { nitrogen: 60, root_length: 41.5, group: 'NN' },
        ],
      },
      chart_spec: {
        chartType: 'Regression',
        title: '氮素浓度与根长回归',
        encodings: {
          x: { field: 'nitrogen' },
          y: { field: 'root_length' },
          color: { field: 'group' },
        },
        canvasSize: { width: 360, height: 240 },
      },
      options: { addTooltips: true },
    },
    provenance: sampleProvenance(),
    ...overrides,
  };
}

test('validateAnalysisChart accepts representative valid Flint scientific specs', () => {
  const cases: Array<{ name: string; flint_spec: Record<string, unknown> }> = [
    {
      name: 'Regression',
      flint_spec: sampleScatterPayload().flint_spec as Record<string, unknown>,
    },
    {
      name: 'Grouped Bar Chart',
      flint_spec: {
        data: {
          values: [
            { treatment: 'LN', tissue: 'Root', value: 14.2 },
            { treatment: 'LN', tissue: 'Shoot', value: 21.5 },
            { treatment: 'NN', tissue: 'Root', value: 19.8 },
            { treatment: 'NN', tissue: 'Shoot', value: 33.4 },
          ],
        },
        chart_spec: {
          chartType: 'Grouped Bar Chart',
          encodings: { x: 'treatment', y: 'value', group: 'tissue', color: 'tissue' },
        },
      },
    },
    {
      name: 'Boxplot',
      flint_spec: {
        data: {
          values: [
            { group: 'Control', expr: 2.1 },
            { group: 'Control', expr: 2.5 },
            { group: 'Control', expr: 3.0 },
            { group: 'Treated', expr: 4.2 },
            { group: 'Treated', expr: 4.8 },
            { group: 'Treated', expr: 5.3 },
          ],
        },
        chart_spec: {
          chartType: 'Boxplot',
          encodings: { x: 'group', y: 'expr', color: 'group' },
        },
      },
    },
    {
      name: 'Violin Plot',
      flint_spec: {
        data: {
          values: [
            { group: 'A', score: 1.2 },
            { group: 'A', score: 1.8 },
            { group: 'A', score: 2.4 },
            { group: 'B', score: 3.1 },
            { group: 'B', score: 3.9 },
            { group: 'B', score: 4.5 },
          ],
        },
        chart_spec: {
          chartType: 'Violin Plot',
          encodings: { x: 'group', y: 'score', color: 'group' },
        },
      },
    },
    {
      name: 'Heatmap',
      flint_spec: {
        data: {
          values: [
            { var1: 'G1', var2: 'G1', r: 1.0 },
            { var1: 'G1', var2: 'G2', r: 0.72 },
            { var1: 'G2', var2: 'G1', r: 0.72 },
            { var1: 'G2', var2: 'G2', r: 1.0 },
          ],
        },
        chart_spec: {
          chartType: 'Heatmap',
          encodings: { x: 'var1', y: 'var2', color: 'r' },
        },
      },
    },
    {
      name: 'Range Area Chart',
      flint_spec: {
        data: {
          values: [
            { time: 0, low: 0.95, high: 1.0, group: 'High Risk' },
            { time: 12, low: 0.78, high: 0.91, group: 'High Risk' },
            { time: 24, low: 0.61, high: 0.79, group: 'High Risk' },
          ],
        },
        chart_spec: {
          chartType: 'Range Area Chart',
          encodings: { x: 'time', y: 'low', y2: 'high', color: 'group' },
        },
      },
    },
  ];

  for (const item of cases) {
    const result = validateAnalysisChart(sampleScatterPayload({ flint_spec: item.flint_spec }));
    assert.equal(result.ok, true, `expected ${item.name} to validate, got: ${result.ok ? '' : result.errors.join('; ')}`);
    if (result.ok) {
      assert.equal(result.value.schema_version, 'analysis-chart/1');
      assert.equal(result.value.renderer, 'flint');
      assert.ok(result.computedSize && result.computedSize.width > 0);
    }
  }
});

test('validateAnalysisChart fails closed without throwing on unknown chartType or bad spec', () => {
  const unknownType = validateAnalysisChart(sampleScatterPayload({
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }] },
      chart_spec: { chartType: 'NonExistent3DChart', encodings: { x: 'x', y: 'y' } },
    },
  }));
  assert.equal(unknownType.ok, false);
  if (!unknownType.ok) {
    assert.ok(unknownType.errors.some(msg => /NonExistent3DChart|Unknown chart type/i.test(msg)));
    assert.equal(unknownType.provenance?.stat_engine, 'python');
  }

  const missingField = validateAnalysisChart(sampleScatterPayload({
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }] },
      chart_spec: { chartType: 'Scatter Plot', encodings: { x: 'x', y: 'missing_col' } },
    },
  }));
  assert.equal(missingField.ok, false);
  if (!missingField.ok) {
    assert.ok(missingField.errors.length > 0);
  }
});

test('validateAnalysisChart rejects missing provenance or wrong schema_version', () => {
  const noProv = sampleScatterPayload();
  delete (noProv as Record<string, unknown>).provenance;
  const res1 = validateAnalysisChart(noProv);
  assert.equal(res1.ok, false);
  if (!res1.ok) {
    assert.ok(res1.errors.some(msg => /provenance/i.test(msg)));
  }

  const wrongVer = validateAnalysisChart(sampleScatterPayload({ schema_version: 'figure-spec/1' }));
  assert.equal(wrongVer.ok, false);
});

test('analysisChartProvenanceLabel distinguishes user/workspace analysis from frozen evidence records', () => {
  const userLabel = analysisChartProvenanceLabel(sampleProvenance({ dataset_source: 'user_file', stat_engine: 'python' }) as AnalysisChartPayload['provenance']);
  assert.match(userLabel.badge, /统计分析图表/);
  assert.match(userLabel.badge, /非冻结证据库校验记录/);
  assert.match(userLabel.engineLabel, /Python/);

  const frozenLabel = analysisChartProvenanceLabel(sampleProvenance({ dataset_source: 'frozen_dataset', stat_engine: 'r' }) as AnalysisChartPayload['provenance']);
  assert.match(frozenLabel.badge, /非 EvidenceRecord/);
  assert.match(frozenLabel.engineLabel, /R/);
});

test('extractAnalysisChartsFromTurn extracts valid and invalid payloads from tool calls without touching EvidenceRecord', () => {
  const validPayload = sampleScatterPayload();
  const charts = extractAnalysisChartsFromTurn({
    index: 0,
    turn: 1,
    question: '画散点回归图',
    response: '已完成回归分析，图表见附带卡片。',
    itemIds: ['u1', 'a1'],
    tools: [
      {
        name: 'emit_analysis_chart',
        call: '{}',
        result: JSON.stringify(validPayload),
        resultMessage: { isError: false },
      },
      {
        name: 'emit_analysis_chart',
        call: '{}',
        result: JSON.stringify({ error: 'failed' }),
        resultMessage: { isError: true },
      },
    ],
  });
  assert.equal(charts.length, 1);
  assert.equal((charts[0] as AnalysisChartPayload).id, 'chart-scatter-1');
});

test('decodeGraph / encodeGraph round-trip preserves analysisCharts and malformed entries cleanly', () => {
  const validChart = sampleScatterPayload();
  const malformedChart = { schema_version: 'analysis-chart/1', renderer: 'flint', broken: true };
  const rawEnvelope = {
    version: 1,
    state: {
      extraState: 'keep-me',
      nodes: [
        {
          id: 'node-chart-1',
          position: { x: 100, y: 120 },
          data: {
            question: '做探索性回归分析',
            response: '已生成散点回归图。',
            analysisCharts: [validChart, malformedChart],
            unknownField: 'preserve-byte-for-byte',
          },
        },
        {
          id: 'node-legacy-plain',
          position: { x: 560, y: 120 },
          data: {
            question: '普通旧节点',
            response: '无图表字段',
          },
        },
      ],
      edges: [],
    },
  };

  const decoded = decodeGraph(rawEnvelope);
  assert.ok(decoded);
  const chartNode = decoded.nodes.find(n => n.id === 'node-chart-1');
  assert.ok(chartNode);
  assert.equal(chartNode.data.analysisCharts?.length, 2);
  assert.equal(decoded.nodes.find(n => n.id === 'node-legacy-plain')?.data.analysisCharts, undefined);

  const reencoded = encodeGraph({ nodes: decoded.nodes, edges: decoded.edges }, decoded) as {
    state: { extraState: string; nodes: Array<{ id: string; data: Record<string, unknown> }> };
  };
  assert.equal(reencoded.state.extraState, 'keep-me');
  const savedNode = reencoded.state.nodes.find(n => n.id === 'node-chart-1');
  assert.ok(savedNode);
  assert.equal(savedNode.data.unknownField, 'preserve-byte-for-byte');
  assert.deepEqual(savedNode.data.analysisCharts, [validChart, malformedChart]);

  const reloaded = decodeGraph(reencoded);
  assert.ok(reloaded);
  assert.deepEqual(reloaded.nodes.find(n => n.id === 'node-chart-1')?.data.analysisCharts, [validChart, malformedChart]);
});

test('validateAnalysisChart and extractAnalysisChartsFromTurn support emit_publication_figure additive fields and mock_placeholder mode', () => {
  const verifiedPub = {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'pub-fig-1',
    title: 'Nature 单栏表型对比图',
    renderer: 'publication_asset',
    publication_asset: {
      svg_content: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"></svg>',
      svg_path: 'figures/fig1.svg',
      dpi: 300,
      width_mm: 89,
      height_mm: 65,
    },
    provenance: sampleProvenance({ dataset_source: 'workspace' }),
    journal_profile: 'nature_single',
    reference_excerpt_ref: 'excerpts/ref-panel-a.png',
    data_mode: 'verified_data',
    source_data_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    artifacts: [
      { kind: 'svg', workspace_path: 'figures/fig1.svg' },
      { kind: 'script', workspace_path: 'processed/stat-charts/scatter_001.py' },
    ],
  };

  const resVerified = validateAnalysisChart(verifiedPub);
  assert.equal(resVerified.ok, true);
  if (resVerified.ok) {
    assert.equal(resVerified.value.journal_profile, 'nature_single');
    assert.equal(resVerified.value.data_mode, 'verified_data');
    assert.equal(resVerified.value.artifacts?.length, 2);
  }

  const mockPub = {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'pub-fig-mock',
    title: '参考图样式模板（占位数据）',
    renderer: 'publication_asset',
    publication_asset: {
      svg_content: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"></svg>',
      dpi: 300,
    },
    provenance: sampleProvenance({
      dataset_source: 'mock_placeholder',
      script_content: '# MOCK_PLACEHOLDER template\nimport matplotlib.pyplot as plt\n',
    }),
    journal_profile: 'science_single',
    data_mode: 'mock_placeholder',
  };

  const resMock = validateAnalysisChart(mockPub);
  assert.equal(resMock.ok, true);
  if (resMock.ok) {
    assert.equal(resMock.value.data_mode, 'mock_placeholder');
    const provLabel = analysisChartProvenanceLabel(resMock.value.provenance);
    assert.match(provLabel.badge, /占位数据|样式模板/);
  }

  // Verified mode must NOT accept mock_placeholder dataset_source
  const leakedMockSource = validateAnalysisChart({
    ...verifiedPub,
    provenance: sampleProvenance({ dataset_source: 'mock_placeholder' }),
  });
  assert.equal(leakedMockSource.ok, false);

  // Extract from emit_publication_figure tool
  const extracted = extractAnalysisChartsFromTurn({
    index: 0,
    turn: 1,
    question: '/paper-plot Nature 单栏',
    response: '已生成期刊图。',
    itemIds: ['u1', 'a1'],
    tools: [
      {
        name: 'emit_publication_figure',
        call: '{}',
        result: JSON.stringify(verifiedPub),
        resultMessage: { isError: false },
      },
    ],
  });
  assert.equal(extracted.length, 1);
  assert.equal((extracted[0] as AnalysisChartPayload).journal_profile, 'nature_single');
});

test('validateAnalysisChart supports ADR-0020 extended Flint chart aliases (heatmap, binned_scatter, longitudinal_trajectory) and datum extraction', () => {
  const heatmapRes = validateAnalysisChart(sampleScatterPayload({
    id: 'ext-heatmap',
    title: '相关矩阵热图',
    flint_spec: {
      data: {
        values: [
          { row_var: 'M1', col_var: 'M1', corr: 1.0 },
          { row_var: 'M1', col_var: 'M2', corr: 0.64 },
          { row_var: 'M2', col_var: 'M1', corr: 0.64 },
          { row_var: 'M2', col_var: 'M2', corr: 1.0 },
        ],
      },
      chart_spec: {
        chartType: 'heatmap',
        encodings: { x: 'row_var', y: 'col_var', color: 'corr' },
      },
    },
  }));
  assert.equal(heatmapRes.ok, true, `heatmap failed: ${heatmapRes.ok ? '' : heatmapRes.errors.join('; ')}`);

  const binnedRes = validateAnalysisChart(sampleScatterPayload({
    id: 'ext-binned',
    title: '分桶散点分布',
    flint_spec: {
      data: {
        values: [
          { x_bin: 10, y_bin: 20, count: 14, cluster: 'A' },
          { x_bin: 20, y_bin: 35, count: 29, cluster: 'B' },
          { x_bin: 30, y_bin: 42, count: 8, cluster: 'A' },
        ],
      },
      chart_spec: {
        chartType: 'binned_scatter',
        encodings: { x: 'x_bin', y: 'y_bin', count: 'count', color: 'cluster' },
      },
    },
  }));
  assert.equal(binnedRes.ok, true, `binned_scatter failed: ${binnedRes.ok ? '' : binnedRes.errors.join('; ')}`);

  const trajRes = validateAnalysisChart(sampleScatterPayload({
    id: 'ext-trajectory',
    title: '纵向轨迹变化',
    flint_spec: {
      data: {
        values: [
          { visit: 0, score: 28, subject_id: 'S01', arm: 'G1' },
          { visit: 12, score: 26, subject_id: 'S01', arm: 'G1' },
          { visit: 0, score: 29, subject_id: 'S02', arm: 'G2' },
          { visit: 12, score: 22, subject_id: 'S02', arm: 'G2' },
        ],
      },
      chart_spec: {
        chartType: 'longitudinal_trajectory',
        encodings: { x: 'visit', y: 'score', subject: 'subject_id', color: 'arm' },
      },
    },
  }));
  assert.equal(trajRes.ok, true, `longitudinal_trajectory failed: ${trajRes.ok ? '' : trajRes.errors.join('; ')}`);

  // Alias normalization maps cleanly to canonical Flint template names
  const normHeat = normalizeFlintSpecAliases({
    data: { values: [] },
    chart_spec: { chartType: 'heatmap', encodings: { x: 'a', y: 'b', color: 'c' } },
  });
  assert.equal((normHeat.chart_spec as { chartType: string }).chartType, 'Heatmap');

  // Datum extraction picks committed click record cleanly and ignores hover preview
  const clicked = extractSelectedDatumFromFlintEvent({
    chartId: 'c1',
    interactionId: 'select',
    timestamp: 1,
    event: {
      action: 'select',
      phase: 'commit',
      geometry: {},
      target: {
        visual: { kind: 'mark', role: 'point' },
        elements: [{ value: { x_bin: 20 }, records: [{ subject_id: 'S01', visit: 12, score: 26 }] }],
      },
    },
  });
  assert.deepEqual(clicked, { subject_id: 'S01', visit: 12, score: 26 });

  const hoverIgnored = extractSelectedDatumFromFlintEvent({
    chartId: 'c1',
    interactionId: 'hover',
    timestamp: 2,
    event: {
      action: 'inspect',
      phase: 'preview',
      geometry: {},
      target: {
        visual: { kind: 'mark', role: 'point' },
        elements: [{ value: { x_bin: 20 }, records: [{ subject_id: 'S01' }] }],
      },
    },
  });
  assert.equal(hoverIgnored, null);
});

test('validateAnalysisChart supports meta_forest/nomogram/publication_asset and rejects unsafe SVG or script injection via shared contract', () => {
  const metaOk = validateAnalysisChart({
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'meta-check',
    title: 'Pooled Forest',
    renderer: 'meta_forest',
    model_payload: {
      kind: 'meta_forest',
      mode: 'two_arm_rate',
      effectMeasure: 'OR',
      nullValue: 1,
      logScale: true,
      rows: [{ label: 'Study 1', effect: 0.7, ciLow: 0.5, ciHigh: 0.98, weight: 100 }],
      pooled: { effect: 0.7, ciLow: 0.5, ciHigh: 0.98, model: 'random', i2: 0, qStat: 0, qP: 1 },
    },
    provenance: sampleProvenance(),
  });
  assert.equal(metaOk.ok, true);

  const nomoOk = validateAnalysisChart({
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'nomo-check',
    title: 'Risk Nomogram',
    renderer: 'nomogram',
    model_payload: {
      kind: 'nomogram',
      modelType: 'logistic',
      outcomeLabel: '风险概率',
      intercept: -2,
      predictors: [
        { name: 'age', label: '年龄', kind: 'continuous', min: 20, max: 80, coefficient: 0.05, reference: 20 },
      ],
      maxAxisPoints: 100,
    },
    provenance: sampleProvenance(),
  });
  assert.equal(nomoOk.ok, true);

  // Unsafe SVG with script/onload fails closed
  const unsafeSvg = validateAnalysisChart({
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    renderer: 'publication_asset',
    publication_asset: { svg_content: '<svg onload="alert(1)"><script>alert(1)</script></svg>' },
    provenance: sampleProvenance(),
  });
  assert.equal(unsafeSvg.ok, false);
});
