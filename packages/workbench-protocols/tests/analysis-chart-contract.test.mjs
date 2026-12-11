import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANALYSIS_CHART_DATA_MODES,
  ANALYSIS_CHART_DATASET_SOURCES,
  ANALYSIS_CHART_RENDERERS,
  ANALYSIS_CHART_SCHEMA_VERSION,
  ANALYSIS_CHART_STAT_ENGINES,
  ANALYSIS_CHART_TOOL_NAMES,
  FLINT_CHART_TYPE_ALIASES,
  MAX_CANVAS_DIM,
  MAX_INLINE_DATA_ROWS,
  META_FOREST_MODELS,
  META_FOREST_MODES,
  NOMOGRAM_MODEL_TYPES,
  extractAnalysisChartCandidates,
  isAnalysisChartCandidate,
  isSafePublicationSvg,
  normalizeFlintSpecAliases,
  validateAnalysisChartPayload,
} from '../src/analysis-chart-contract.mjs';

function baseProvenance(overrides = {}) {
  return {
    stat_engine: 'python',
    script_ref: 'scripts/analysis.py',
    data_sha256: 'a'.repeat(64),
    dataset_source: 'workspace',
    packages: ['pandas==2.3.0', 'scipy==1.15.0'],
    engine_version: '3.12.1',
    runtime_note: 'deterministic offline run',
    script_content: 'import pandas as pd\nprint("ok")\n',
    ...overrides,
  };
}

function validFlintChart(overrides = {}) {
  return {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'flint-1',
    title: 'Regression Plot',
    subtitle: 'n = 4',
    renderer: 'flint',
    flint_spec: {
      data: {
        values: [
          { x: 1, y: 2.1, group: 'A' },
          { x: 2, y: 3.9, group: 'B' },
        ],
      },
      chart_spec: {
        chartType: 'Scatter Plot',
        title: 'Inner Title',
        subtitle: 'Inner Subtitle',
        label: 'Fig 1',
        source: { text: 'Workspace Table', href: '/local/table' },
        encodings: { x: { field: 'x' }, y: { field: 'y' }, color: 'group' },
        baseSize: { width: 400, height: 280 },
        canvasSize: { width: 480, height: 320 },
        chartProperties: { interactive: true },
      },
      semantic_types: { x: 'quantitative', y: 'quantitative' },
      theme_spec: { fontFamily: 'sans-serif' },
      interaction_spec: { tooltip: true },
      updates: [{ type: 'highlight' }],
      options: { addTooltips: true },
      field_display_names: { x: 'Dose', y: 'Response' },
    },
    provenance: baseProvenance(),
    map_attribution: {
      mapApprovalNo: 'LOCAL-SCHEMATIC-01',
      source: 'Offline Registry',
      version: '1.0',
    },
    artifacts: [{ kind: 'json', workspace_path: 'figures/flint-1.json' }],
    ...overrides,
  };
}

function validMetaForestChart(overrides = {}) {
  return {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'meta-1',
    title: 'Pooled Odds Ratio',
    renderer: 'meta_forest',
    model_payload: {
      kind: 'meta_forest',
      mode: 'two_arm_rate',
      effectMeasure: 'OR',
      nullValue: 1,
      logScale: true,
      rows: [
        {
          id: 's1',
          label: 'Study A (2023)',
          effect: 0.72,
          ciLow: 0.51,
          ciHigh: 1.02,
          weight: 45.5,
          events: 24,
          n: 100,
          eventsControl: 32,
          nControl: 100,
          mean: 1.2,
          sd: 0.4,
          meanControl: 1.5,
          sdControl: 0.5,
          subgroup: 'Cohort 1',
          pValue: 0.06,
        },
        {
          label: 'Study B (2024)',
          effect: 0.64,
          ciLow: 0.44,
          ciHigh: 0.93,
          weight: 54.5,
          subgroup: 'Cohort 1',
        },
      ],
      subgroups: [
        {
          subgroup: 'Cohort 1',
          label: 'Cohort 1 Subtotal',
          effect: 0.68,
          ciLow: 0.53,
          ciHigh: 0.88,
          model: 'random',
          i2: 12.5,
          qStat: 1.14,
          qP: 0.28,
          tau2: 0.01,
          zStat: -2.9,
          pValue: 0.004,
        },
      ],
      pooled: {
        label: 'Overall Pooled (Random)',
        effect: 0.68,
        ciLow: 0.53,
        ciHigh: 0.88,
        model: 'random',
        i2: 12.5,
        qStat: 1.14,
        qP: 0.28,
        tau2: 0.01,
        zStat: -2.9,
        pValue: 0.004,
      },
    },
    publication_asset: {
      svg_path: '/tmp/phytory-stat-test/meta_forest.svg',
      svg_content: '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="720" height="440"><rect width="720" height="440" fill="#fff"/></svg>',
      dpi: 300,
      width_mm: 180,
      height_mm: 105,
    },
    provenance: baseProvenance({ stat_engine: 'r', packages: ['meta==7.0-0'] }),
    ...overrides,
  };
}

function validNomogramChart(modelType = 'cox', overrides = {}) {
  return {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: `nomogram-${modelType}`,
    title: 'Clinical Risk Nomogram',
    renderer: 'nomogram',
    model_payload: {
      kind: 'nomogram',
      modelType,
      outcomeLabel: modelType === 'cox' ? 'Survival Probability' : 'Event Probability',
      intercept: modelType === 'cox' ? 0 : -2.4,
      ...(modelType === 'cox'
        ? {
            baselineSurvivals: [
              { label: '1-Year Survival', time: 12, baselineSurvival: 0.88 },
              { label: '3-Year Survival', time: 36, baselineSurvival: 0.71 },
            ],
          }
        : {}),
      predictors: [
        {
          name: 'age',
          label: 'Age',
          kind: 'continuous',
          min: 20,
          max: 85,
          step: 1,
          defaultValue: 55,
          unit: 'yr',
          coefficient: 0.04,
          reference: 20,
        },
        {
          name: 'stage',
          label: 'Stage',
          kind: 'categorical',
          defaultValue: 'II',
          levels: [
            { value: 'I', label: 'Stage I', coefficient: 0 },
            { value: 'II', label: 'Stage II', coefficient: 0.9 },
          ],
        },
      ],
      maxAxisPoints: 100,
    },
    provenance: baseProvenance(),
    ...overrides,
  };
}

function validPublicationAssetChart(overrides = {}) {
  return {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id: 'pub-1',
    title: 'Journal Single-Column Figure',
    subtitle: '300 DPI vector asset',
    renderer: 'publication_asset',
    publication_asset: {
      svg_path: 'figures/fig1.svg',
      pdf_path: 'figures/fig1.pdf',
      svg_content: '<svg xmlns="http://www.w3.org/2000/svg" width="89mm" height="60mm"><text x="10" y="20">Panel A</text></svg>',
      pdf_data_base64: 'JVBERi0xLjQK',
      dpi: 300,
      aspect_ratio: 1.48,
      width_mm: 89,
      height_mm: 60,
    },
    provenance: baseProvenance(),
    journal_profile: 'nature_single',
    reference_excerpt_ref: '.phytory/materials/ref-1.png',
    data_mode: 'verified_data',
    source_data_sha256: 'a'.repeat(64),
    artifacts: [
      { kind: 'svg', workspace_path: 'figures/fig1.svg' },
      { kind: 'pdf', workspace_path: 'figures/fig1.pdf' },
    ],
    ...overrides,
  };
}

test('exported constants and enum arrays are frozen and match protocol schema', () => {
  assert.equal(ANALYSIS_CHART_SCHEMA_VERSION, 'analysis-chart/1');
  assert.equal(Object.isFrozen(ANALYSIS_CHART_RENDERERS), true);
  assert.deepEqual(ANALYSIS_CHART_RENDERERS, ['flint', 'meta_forest', 'nomogram', 'publication_asset']);
  assert.deepEqual(ANALYSIS_CHART_STAT_ENGINES, ['python', 'r', 'none']);
  assert.deepEqual(ANALYSIS_CHART_DATASET_SOURCES, ['user_file', 'workspace', 'frozen_dataset']);
  assert.deepEqual(ANALYSIS_CHART_DATA_MODES, ['verified_data', 'mock_placeholder']);
  assert.deepEqual(META_FOREST_MODELS, ['fixed', 'random']);
  assert.ok(META_FOREST_MODES.includes('stratified_regression'));
  assert.deepEqual(NOMOGRAM_MODEL_TYPES, ['logistic', 'cox']);
  assert.ok(ANALYSIS_CHART_TOOL_NAMES.includes('run_statistical_chart'));
  assert.equal(FLINT_CHART_TYPE_ALIASES.heatmap, 'Heatmap');
  assert.equal(MAX_INLINE_DATA_ROWS, 100_000);
  assert.equal(MAX_CANVAS_DIM, 4_000);
});

test('validateAnalysisChartPayload accepts all 4 renderers with full field coverage and defaults', () => {
  const flintRes = validateAnalysisChartPayload(validFlintChart());
  assert.equal(flintRes.ok, true, flintRes.ok ? '' : flintRes.errors.join('; '));
  assert.equal(flintRes.value.renderer, 'flint');
  assert.equal(flintRes.value.map_attribution?.mapApprovalNo, 'LOCAL-SCHEMATIC-01');

  const metaRes = validateAnalysisChartPayload(validMetaForestChart());
  assert.equal(metaRes.ok, true, metaRes.ok ? '' : metaRes.errors.join('; '));
  assert.equal(metaRes.value.renderer, 'meta_forest');
  assert.equal(metaRes.value.model_payload?.kind, 'meta_forest');
  assert.equal(metaRes.value.publication_asset?.dpi, 300);

  // MetaForest defaults (omitted kind/mode/effectMeasure/nullValue/logScale + omitted provenance.packages)
  const metaMin = validateAnalysisChartPayload({
    schema_version: 'analysis-chart/1',
    renderer: 'meta_forest',
    model_payload: {
      rows: [{ label: 'S1', effect: 1.2, ciLow: 0.9, ciHigh: 1.6, weight: 100 }],
      pooled: { effect: 1.2, ciLow: 0.9, ciHigh: 1.6, model: 'fixed', i2: 0, qStat: 0, qP: 1 },
    },
    provenance: { stat_engine: 'python', script_ref: 's.py', data_sha256: 'abc', dataset_source: 'user_file' },
  });
  assert.equal(metaMin.ok, true, metaMin.ok ? '' : metaMin.errors.join('; '));
  assert.equal(metaMin.value.model_payload?.kind, 'meta_forest');
  assert.equal(metaMin.value.model_payload?.mode, 'two_arm_rate');
  assert.equal(metaMin.value.model_payload?.effectMeasure, 'OR');
  assert.deepEqual(metaMin.value.provenance.packages, []);

  const coxRes = validateAnalysisChartPayload(validNomogramChart('cox'));
  assert.equal(coxRes.ok, true, coxRes.ok ? '' : coxRes.errors.join('; '));
  assert.equal(coxRes.value.model_payload?.kind, 'nomogram');

  const logRes = validateAnalysisChartPayload(validNomogramChart('logistic'));
  assert.equal(logRes.ok, true, logRes.ok ? '' : logRes.errors.join('; '));

  const pubRes = validateAnalysisChartPayload(validPublicationAssetChart(), {
    requirePackages: true,
    requireRelativeAssetPaths: true,
  });
  assert.equal(pubRes.ok, true, pubRes.ok ? '' : pubRes.errors.join('; '));
  assert.equal(pubRes.value.publication_asset?.width_mm, 89);

  // mock_placeholder mode with MOCK_PLACEHOLDER script token
  const mockRes = validateAnalysisChartPayload(
    validPublicationAssetChart({
      data_mode: 'mock_placeholder',
      source_data_sha256: undefined,
      provenance: baseProvenance({
        dataset_source: 'mock_placeholder_template',
        script_content: '# MOCK_PLACEHOLDER\nimport matplotlib.pyplot as plt\n',
      }),
    }),
    { requireMockPlaceholderScriptToken: true, requireRelativeAssetPaths: true },
  );
  assert.equal(mockRes.ok, true, mockRes.ok ? '' : mockRes.errors.join('; '));
});

test('validateAnalysisChartPayload fails closed on malformed fields across all 4 renderers', () => {
  const badCases = [
    null,
    'not-an-object',
    validFlintChart({ schema_version: 'figure-spec/1' }),
    validFlintChart({ renderer: 'plotly' }),
    validFlintChart({ unexpectedTopKey: true }),
    validFlintChart({ flint_spec: undefined }),
    validFlintChart({
      flint_spec: {
        data: { url: 'https://evil.example/data.json' },
        chart_spec: { chartType: 'Scatter Plot', encodings: {} },
      },
    }),
    validFlintChart({
      flint_spec: {
        data: { values: [{ x: 1 }] },
        chart_spec: { chartType: 'Scatter Plot', encodings: {}, canvasSize: { width: MAX_CANVAS_DIM + 1, height: 300 } },
      },
    }),
    validFlintChart({
      provenance: baseProvenance({ dataset_source: 'mock_placeholder' }),
    }),
    validPublicationAssetChart({
      source_data_sha256: 'f'.repeat(64),
    }),
    validPublicationAssetChart({
      publication_asset: { dpi: 300 },
    }),
    validPublicationAssetChart({
      artifacts: [{ kind: 'svg', workspace_path: '../escape.svg' }],
    }),
    validMetaForestChart({ model_payload: undefined }),
    validMetaForestChart({
      model_payload: {
        ...validMetaForestChart().model_payload,
        rows: [{ label: 'Bad CI', effect: 1, ciLow: 2.0, ciHigh: 0.5, weight: 50 }],
      },
    }),
    validMetaForestChart({
      model_payload: {
        ...validMetaForestChart().model_payload,
        pooled: { ...validMetaForestChart().model_payload.pooled, i2: 120 },
      },
    }),
    validNomogramChart('cox', {
      model_payload: {
        ...validNomogramChart('cox').model_payload,
        baselineSurvivals: [],
      },
    }),
    validNomogramChart('logistic', {
      model_payload: {
        ...validNomogramChart('logistic').model_payload,
        predictors: [{ name: 'age', label: 'Age', kind: 'continuous', min: 80, max: 20, coefficient: 0.1 }],
      },
    }),
    validNomogramChart('logistic', {
      model_payload: {
        ...validNomogramChart('logistic').model_payload,
        predictors: [{ name: 's', label: 'Stage', kind: 'categorical', levels: [{ value: 'I', label: 'I', coefficient: 0 }] }],
      },
    }),
  ];

  for (const bad of badCases) {
    const res = validateAnalysisChartPayload(bad);
    assert.equal(res.ok, false, `Expected malformed payload to fail: ${JSON.stringify(bad)?.slice(0, 120)}`);
    assert.ok(res.errors.length > 0);
  }

  // Strict options: requirePackages, requireRelativeAssetPaths, requireMockPlaceholderScriptToken
  assert.equal(
    validateAnalysisChartPayload(
      validFlintChart({
        provenance: { stat_engine: 'none', script_ref: 's', data_sha256: 'x', dataset_source: 'workspace' },
      }),
      { requirePackages: true },
    ).ok,
    false,
  );
  assert.equal(
    validateAnalysisChartPayload(
      validPublicationAssetChart({
        publication_asset: { svg_path: '/abs/path.svg' },
      }),
      { requireRelativeAssetPaths: true },
    ).ok,
    false,
  );
  assert.equal(
    validateAnalysisChartPayload(
      validPublicationAssetChart({
        data_mode: 'mock_placeholder',
        source_data_sha256: undefined,
        provenance: baseProvenance({ dataset_source: 'mock_placeholder', script_content: 'print(1)' }),
      }),
      { requireMockPlaceholderScriptToken: true },
    ).ok,
    false,
  );
});

test('security guards block HTML/script injection, unsafe SVG payloads, dynamic keys, and prototype pollution', () => {
  assert.equal(isSafePublicationSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'), true);
  assert.equal(isSafePublicationSvg('<svg onload="alert(1)"></svg>'), false);
  assert.equal(isSafePublicationSvg('<svg><script>alert(1)</script></svg>'), false);
  assert.equal(isSafePublicationSvg('<svg><foreignObject><div>hi</div></foreignObject></svg>'), false);
  assert.equal(isSafePublicationSvg('<svg><a href="javascript:alert(1)">x</a></svg>'), false);
  assert.equal(isSafePublicationSvg('<div>not svg</div>'), false);

  // Unsafe SVG in publication_asset is rejected
  assert.equal(
    validateAnalysisChartPayload(validPublicationAssetChart({
      publication_asset: { svg_content: '<svg onload="alert(1)"><rect width="10" height="10"/></svg>' },
    })).ok,
    false,
  );

  // Script injection in meta_forest row label & flint title & script_content
  assert.equal(
    validateAnalysisChartPayload(validFlintChart({ title: '<script>alert(1)</script>' })).ok,
    false,
  );
  assert.equal(
    validateAnalysisChartPayload(validMetaForestChart({
      model_payload: {
        ...validMetaForestChart().model_payload,
        rows: [{ label: '<img src=x onerror=alert(1)>', effect: 1, ciLow: 0.5, ciHigh: 1.5, weight: 50 }],
      },
    })).ok,
    false,
  );
  assert.equal(
    validateAnalysisChartPayload(validFlintChart({
      provenance: baseProvenance({ script_content: '<script>alert(1)</script>' }),
    })).ok,
    false,
  );

  // Prototype pollution and forbidden dynamic keys
  const protoPayload = JSON.parse(
    `{"__proto__":{"polluted":true},"schema_version":"analysis-chart/1","renderer":"flint","flint_spec":{"data":{"values":[]},"chart_spec":{"chartType":"Bar Chart","encodings":{}}},"provenance":{"stat_engine":"none","script_ref":"s","data_sha256":"a","dataset_source":"workspace","packages":[]}}`,
  );
  assert.equal(validateAnalysisChartPayload(protoPayload).ok, false);

  const dynamicKeyPayload = validFlintChart({
    flint_spec: {
      data: { values: [{ x: 1 }] },
      chart_spec: { chartType: 'Bar Chart', encodings: {}, rawHtml: '<b>hi</b>' },
    },
  });
  assert.equal(validateAnalysisChartPayload(dynamicKeyPayload).ok, false);
});

test('normalizeFlintSpecAliases and extractAnalysisChartCandidates handle extended aliases and tool wrappers', () => {
  const input = {
    data: { values: [{ t: 0, y: 1, s: 'S1' }] },
    chart_spec: { chartType: 'longitudinal_trajectory', encodings: { time: 't', y: 'y', subject: 's' } },
  };
  const norm = normalizeFlintSpecAliases(input);
  assert.equal(norm.chart_spec.chartType, 'Line Chart');
  assert.deepEqual(norm.chart_spec.encodings, { x: 't', y: 'y', detail: 's' });
  // Non-mutating
  assert.equal(input.chart_spec.chartType, 'longitudinal_trajectory');

  const chart = validMetaForestChart();
  assert.equal(isAnalysisChartCandidate(chart), true);
  assert.equal(isAnalysisChartCandidate({ schema_version: 'other/1' }), false);
  assert.equal(extractAnalysisChartCandidates(chart).length, 1);
  assert.equal(extractAnalysisChartCandidates({ analysis_chart: chart, summary: {} }).length, 1);
  assert.equal(extractAnalysisChartCandidates({ chart }).length, 1);
  assert.equal(extractAnalysisChartCandidates({ analysis_charts: [chart, validNomogramChart('logistic')] }).length, 2);
  assert.equal(extractAnalysisChartCandidates({ analysis_chart: chart }, { allowWrapped: false }).length, 0);
});
