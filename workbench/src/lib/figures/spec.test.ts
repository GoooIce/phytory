import assert from 'node:assert/strict'
import test from 'node:test'

import { figureSpecFromAnswer, validateFigureSpec } from './spec.ts'

const HASH = '0'.repeat(64)

function spec(overrides: Record<string, any> = {}) {
  return {
    schema_version: 'figure-spec/1',
    fig_id: 'fig_test',
    chart_type: 'evidence_matrix',
    data_ref: {
      dataset_version: 'ds20261017.0',
      evidence_ids: ['e1'],
      analysis_id: null,
      as_of: '2026-10-28T12:00:00+00:00',
      coverage: 'significant_only',
      content_sha256: HASH,
      p_distribution: false,
      ld_panel: false,
      gene_track: 'not_recorded',
      node_count: 0,
    },
    encoding: { x: 'environment', y: 'candidate', color: 'decision' },
    stat: { n: 205, threshold: null, threshold_method: 'none' },
    uncertainty: {
      status: 'inconclusive', level: 'medium', reason: 'one edge', missing: [],
    },
    read_hint: 'Gray cells are not tested.',
    alt_text: 'Evidence matrix.',
    spec_hash: HASH,
    caveats: [],
    ...overrides,
  }
}

test('accepts a valid evidence matrix', () => {
  assert.deepEqual(validateFigureSpec(spec(), 'ds20261017.0'), { ok: true, errors: [] })
})

test('accepts p on a Manhattan position axis', () => {
  const value = spec({
    chart_type: 'manhattan',
    data_ref: {
      ...spec().data_ref,
      evidence_ids: [],
      analysis_id: 'query_gwas:root_trait:TRL:ln:100kb',
      coverage: 'scan_summary',
      p_distribution: true,
    },
    encoding: { x: 'position', y: 'neg_log10_p', aggregation: 'min_p' },
    stat: { n: 412, threshold: 7.3, threshold_method: 'bonferroni_meff' },
  })
  assert.deepEqual(validateFigureSpec(value), { ok: true, errors: [] })
})

test('rejects a Manhattan on significant-only data', () => {
  const value = spec({
    chart_type: 'manhattan',
    encoding: { x: 'position', y: 'neg_log10_p', aggregation: 'min_p' },
  })
  assert.deepEqual(validateFigureSpec(value), {
    ok: false, errors: ['FIGURE_DATA_INCOMPLETE'],
  })
})

test('rejects p in a color channel', () => {
  const value = spec({
    encoding: { x: 'environment', y: 'candidate', color: 'p_adj' },
  })
  assert.deepEqual(validateFigureSpec(value), {
    ok: false, errors: ['FIGURE_CHANNEL_NOT_ALLOWED'],
  })
})

test('rejects an unknown chart', () => {
  const value = spec({ chart_type: 'pie' })
  assert.deepEqual(validateFigureSpec(value), {
    ok: false, errors: ['FIGURE_CHART_NOT_ALLOWED'],
  })
})

test('rejects a dataset version mismatch', () => {
  assert.deepEqual(validateFigureSpec(spec(), 'ds20990101.1'), {
    ok: false, errors: ['DATASET_VERSION_MISMATCH'],
  })
})

test('rejects a forest without effect', () => {
  const value = spec({
    chart_type: 'forest',
    encoding: { x: 'effect', x2: 'ci_high', y: 'candidate' },
  })
  assert.deepEqual(validateFigureSpec(value), {
    ok: false, errors: ['FIGURE_DATA_INCOMPLETE'],
  })
})

test('rejects a QQ without a p distribution', () => {
  const value = spec({
    chart_type: 'qq',
    data_ref: {
      ...spec().data_ref,
      evidence_ids: [],
      analysis_id: 'query_gwas:root_trait:TRL:ln:100kb',
      coverage: 'scan_summary',
      p_distribution: false,
    },
    encoding: { x: 'expected_neg_log10_p', y: 'observed_neg_log10_p' },
    stat: { n: 412, threshold: 7.3, threshold_method: 'bonferroni_meff' },
  })
  assert.deepEqual(validateFigureSpec(value), {
    ok: false, errors: ['FIGURE_DATA_INCOMPLETE'],
  })
})

test('rejects locuszoom without an LD panel', () => {
  const value = spec({
    chart_type: 'locuszoom',
    data_ref: { ...spec().data_ref, ld_panel: false, gene_track: 'not_recorded' },
    encoding: { x: 'position', y: 'neg_log10_p' },
    stat: { n: 205, threshold: 7.3, threshold_method: 'bonferroni_meff' },
  })
  assert.deepEqual(validateFigureSpec(value), {
    ok: false, errors: ['FIGURE_DATA_INCOMPLETE'],
  })
})

test('rejects an inline data key', () => {
  assert.deepEqual(validateFigureSpec(spec({ data: [1, 2, 3] })), {
    ok: false, errors: ['FIGURE_SHAPE_INVALID'],
  })
})

test('figureSpecFromAnswer returns the declaration or null', () => {
  assert.equal(figureSpecFromAnswer({ figure_spec: spec() })?.fig_id, 'fig_test')
  assert.equal(figureSpecFromAnswer({}), null)
  assert.equal(figureSpecFromAnswer({ figure_spec: null }), null)
})
