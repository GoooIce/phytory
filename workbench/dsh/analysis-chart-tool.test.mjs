import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAnalysisChartTool } from './analysis-chart-tool.mjs'

test('emit_analysis_chart returns a valid analysis-chart/1 payload with computed sha256', async () => {
  const tool = buildAnalysisChartTool()
  assert.equal(tool.name, 'emit_analysis_chart')
  const out = await tool.execute({
    id: 'test-scatter',
    title: '回归散点图',
    subtitle: 'n=2',
    dataset_source: 'user_file',
    stat_engine: 'none',
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }, { x: 2, y: 4 }] },
      chart_spec: { chartType: 'Scatter Plot', encodings: { x: 'x', y: 'y' } },
    },
  })
  assert.equal(out.schema_version, 'analysis-chart/1')
  assert.equal(out.id, 'test-scatter')
  assert.equal(out.title, '回归散点图')
  assert.equal(out.subtitle, 'n=2')
  assert.equal(out.renderer, 'flint')
  assert.equal(out.provenance.dataset_source, 'user_file')
  assert.equal(out.provenance.stat_engine, 'none')
  assert.equal(out.provenance.script_ref, 'inline:flint-spec')
  assert.deepEqual(out.provenance.packages, ['flint-chart/vegalite'])
  assert.equal(out.provenance.data_sha256.length, 64)
})

test('emit_analysis_chart preserves explicit provenance and map_attribution', async () => {
  const tool = buildAnalysisChartTool()
  const out = await tool.execute({
    dataset_source: 'workspace',
    stat_engine: 'python',
    script_ref: 'scripts/fit.py',
    data_sha256: 'a'.repeat(64),
    packages: ['scipy/1.14.0', ''],
    map_attribution: { mapApprovalNo: 'GS(2024)0001', source: 'official', version: 'v1' },
    flint_spec: {
      data: { values: [{ x: 1, y: 1 }] },
      chart_spec: { chartType: 'Choropleth' },
    },
  })
  assert.equal(out.provenance.script_ref, 'scripts/fit.py')
  assert.equal(out.provenance.data_sha256, 'a'.repeat(64))
  assert.deepEqual(out.provenance.packages, ['scipy/1.14.0'])
  assert.deepEqual(out.map_attribution, { mapApprovalNo: 'GS(2024)0001', source: 'official', version: 'v1' })
})

test('emit_analysis_chart rejects missing data.values, chartType, invalid engines, or HTML/script injection', async () => {
  const tool = buildAnalysisChartTool()
  await assert.rejects(() => tool.execute({ flint_spec: { data: {}, chart_spec: { chartType: 'Scatter Plot' } } }))
  await assert.rejects(() => tool.execute({ flint_spec: { data: { values: [] }, chart_spec: {} } }))
  await assert.rejects(() => tool.execute({
    stat_engine: 'invalid_engine',
    flint_spec: { data: { values: [{ x: 1 }] }, chart_spec: { chartType: 'Bar Chart' } },
  }))
  await assert.rejects(() => tool.execute({
    title: '<script>alert(1)</script>',
    flint_spec: { data: { values: [{ x: 1 }] }, chart_spec: { chartType: 'Bar Chart' } },
  }))
  await assert.rejects(() => tool.execute(null))
})
