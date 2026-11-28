import assert from 'node:assert/strict'
import test from 'node:test'

import { recordFromAnswer } from '../evidence/record.ts'
import { declaredForest, forestRowsFromRecord, negativeSummary } from './forest.ts'
import type { FigureSpec } from './types.ts'

const HASH = '0'.repeat(64)
const VERSION = 'ds20261017.0'

function figureSpec(overrides: Record<string, any> = {}): FigureSpec {
  return {
    schema_version: 'figure-spec/1',
    fig_id: 'fig_test',
    chart_type: 'evidence_matrix',
    data_ref: {
      dataset_version: VERSION,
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
      status: 'inconclusive', level: 'medium', reason: 'one edge', missing: ['E2'],
    },
    read_hint: 'Read the figure with the threshold line.',
    alt_text: 'A figure.',
    spec_hash: HASH,
    caveats: [],
    ...overrides,
  }
}

function edge(overrides: Record<string, any> = {}) {
  return {
    edge_id: 'e1',
    edge_type: 'assoc',
    src: { type: 'gene', id: 'Zm1' },
    dst: { type: 'metabolite', id: 'M1' },
    evidence: {
      condition: 'ln', stat_name: 'spearman_rho', stat_value: 0.5,
      p_raw: 0.008, p_adj: 0.01, n_eff: 205, direction: '+',
    },
    dataset_version: VERSION,
    ...overrides,
  }
}

function entityRecord() {
  return recordFromAnswer({
    answer_type: 'entity_relations',
    entity: { type: 'gene', id: 'Zm1' },
    relations: [{ edge: edge(), narration: '低氮下正相关。' }],
    caveats: [],
    dataset_version: VERSION,
    tool_trace: [{ tool: 'query_edges', params: { src_type: 'gene', src_id: 'Zm1' } }],
    figure_spec: figureSpec(),
  }, '{}')
}

test('projects entity relations into forest rows', () => {
  const projection = forestRowsFromRecord(entityRecord())
  assert.equal(projection.source, 'entity_relations')
  assert.equal(projection.coverage, 'significant_only')
  assert.equal(projection.rows.length, 1)
  const row = projection.rows[0]
  assert.equal(row.candidate, 'M1')
  assert.equal(row.effect, 0.5)
  assert.equal(row.n, 205)
  assert.equal(row.decision, 'unknown')
  assert.equal(row.ciLow, null)
})

test('direct effect never borrows mediation uncertainty; declared forest accepts only its own CI', () => {
  const record = entityRecord()
  record.condition = 'ln'
  record.payload.relations[0].edge.mediation = { indirect_effect: 0.2, indirect_ci_low: 0.4, indirect_ci_high: 0.6 }
  record.figureSpec = figureSpec({ chart_type: 'forest', encoding: { x: 'effect', x2: 'ci_high', y: 'candidate' },
    stat: { n: 205, threshold: null, threshold_method: 'none', effect: { value: 0.5, ci_low: 0.4, ci_high: 0.6, unit: 'spearman_rho' } } })
  assert.deepEqual(forestRowsFromRecord(record).rows.map(row => [row.effect, row.ciLow, row.ciHigh]), [[0.5, null, null]])
  assert.match(declaredForest(record).issue ?? '', /置信区间/)
  record.payload.relations[0].edge.evidence.ci_low = 0.4
  record.payload.relations[0].edge.evidence.ci_high = 0.6
  assert.deepEqual(declaredForest(record).plot?.rows.map(row => [row.effect, row.ciLow, row.ciHigh]), [[0.5, 0.4, 0.6]])
})

test('projects bundle direct and confounder rows', () => {
  const record = recordFromAnswer({
    answer_type: 'evidence_bundle',
    pair: { src: { type: 'gene', id: 'Zm1' }, dst: { type: 'metabolite', id: 'M1' } },
    condition: 'ln',
    direct: { status: 'available', total: 1, returned: 1, edges: [edge()] },
    confounder: {
      status: 'available', hypothesis_id: 'hyp1', investigation_id: 'inv1',
      outcome: 'supported', rho: 0.4, ci_low: 0.2, ci_high: 0.6, n: 80, p: 0.001,
    },
    family: { status: 'not_run', reason: 'no_confounder_run' },
    narration: '配对证据。',
    caveats: [],
    dataset_version: VERSION,
    tool_trace: [{ tool: 'evidence_bundle', params: {} }],
    figure_spec: figureSpec(),
  }, '{}')
  const projection = forestRowsFromRecord(record)
  assert.equal(projection.source, 'evidence_bundle')
  assert.equal(projection.rows.length, 2)
  const confounder = projection.rows.find((row) => row.note === 'confounder-controlled')
  assert.ok(confounder)
  assert.equal(confounder.effect, 0.4)
  assert.equal(confounder.ciLow, 0.2)
  assert.equal(confounder.ciHigh, 0.6)
  assert.equal(confounder.decision, 'keep')
})

test('projects GWAS variants and keeps missing CI explicit', () => {
  const record = recordFromAnswer({
    answer_type: 'tool_result',
    tool: 'query_gwas',
    data: {
      dataset_version: VERSION,
      phenotype: { type: 'root_trait', id: 'TRL' },
      condition: 'ln',
      n_eff: 412,
      variants: [{
        entity: { type: 'variant', id: 'chr1_1000' },
        evidence: {
          condition: 'ln', stat_name: 'lmm_beta', stat_value: 0.42,
          p_raw: 3e-9, p_adj: 0.02, n_eff: 233, direction: '+',
        },
        confidence: { level: 'normal', reasons: [] },
      }],
      power_notice: 'power',
      qc_params: { maf_min: 0.05 },
    },
    narration: '显著位点。',
    caveats: [],
    dataset_version: VERSION,
    tool_trace: [{ tool: 'query_gwas', params: {} }],
    figure_spec: figureSpec({ stat: { n: 412, threshold: 7.3, threshold_method: 'bonferroni_meff' } }),
  }, '{}')
  const projection = forestRowsFromRecord(record)
  assert.equal(projection.source, 'query_gwas')
  assert.equal(projection.rows.length, 1)
  assert.equal(projection.rows[0].candidate, 'chr1_1000')
  assert.equal(projection.rows[0].ciLow, null)
  assert.equal(projection.rows[0].decision, 'keep')
})

test('direct edges with small or large p_adj retain their unrecorded decision', () => {
  const record = recordFromAnswer({
    answer_type: 'entity_relations',
    entity: { type: 'gene', id: 'Zm1' },
    relations: [
      { edge: edge(), narration: '正相关。' },
      { edge: edge({ edge_id: 'e2', dst: { type: 'metabolite', id: 'M2' },
        evidence: { condition: 'ln', stat_name: 'spearman_rho', stat_value: 0.01,
          p_raw: 0.8, p_adj: 0.9, n_eff: 205, direction: '+' } }), narration: '无关联。' },
    ],
    caveats: [],
    dataset_version: VERSION,
    tool_trace: [{ tool: 'query_edges', params: {} }],
    figure_spec: figureSpec(),
  }, '{}')
  const summary = negativeSummary(forestRowsFromRecord(record))
  assert.equal(summary.dropped, 0)
  assert.equal(summary.verify, 0)
  assert.equal(summary.unrecorded, 2)
  assert.equal(summary.rows.length, 0)
  assert.deepEqual(summary.missing, ['E2'])
})

test('recordFromAnswer keeps the figure declaration', () => {
  assert.equal(entityRecord().figureSpec?.chart_type, 'evidence_matrix')
})

test('recordFromAnswer drops an invalid figure declaration', () => {
  const record = recordFromAnswer({
    answer_type: 'entity_relations',
    entity: { type: 'gene', id: 'Zm1' },
    relations: [{ edge: edge(), narration: '低氮下正相关。' }],
    caveats: [],
    dataset_version: VERSION,
    tool_trace: [{ tool: 'query_edges', params: {} }],
    figure_spec: { schema_version: 'figure-spec/1', chart_type: 'manhattan' },
  }, '{}')
  assert.equal(record.figureSpec, null)
})
