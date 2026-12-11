import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildSanitizedPythonEnv } from './active-tasks-registry.mjs'
import { buildStatChartTool } from './stat-chart-tool.mjs'

function sampleFlintEnvelope() {
  return {
    schema_version: 'analysis-chart/1',
    id: 'stat-mock-1',
    title: 'Mock Statistical Chart',
    renderer: 'flint',
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }] },
      chart_spec: { chartType: 'Scatter Plot', encodings: { x: 'x', y: 'y' } },
    },
    provenance: {
      stat_engine: 'python',
      script_ref: '/tmp/mock_repro.py',
      data_sha256: 'a'.repeat(64),
      dataset_source: 'user_file',
      packages: ['scipy==1.15.0'],
    },
  }
}

test('run_statistical_chart prioritizes options.pythonBin over PHYTORY_PYTHON_BIN and strips API key secrets', async () => {
  const prevEnv = {
    PHYTORY_PYTHON_BIN: process.env.PHYTORY_PYTHON_BIN,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    CUSTOM_API_KEY: process.env.CUSTOM_API_KEY,
  }
  const calls = []
  const fakeExecFile = async (bin, argv, execOpts) => {
    calls.push({ bin, argv, execOpts })
    return {
      stdout: JSON.stringify({
        analysis_chart: sampleFlintEnvelope(),
        bin,
        argv,
        env: {
          PATH: execOpts.env?.PATH ?? null,
          HOME: execOpts.env?.HOME ?? null,
          LANG: execOpts.env?.LANG ?? null,
          LC_ALL: execOpts.env?.LC_ALL ?? null,
          TMPDIR: execOpts.env?.TMPDIR ?? null,
          DEEPSEEK_API_KEY: execOpts.env?.DEEPSEEK_API_KEY ?? null,
          OPENAI_API_KEY: execOpts.env?.OPENAI_API_KEY ?? null,
          ANTHROPIC_API_KEY: execOpts.env?.ANTHROPIC_API_KEY ?? null,
          CUSTOM_API_KEY: execOpts.env?.CUSTOM_API_KEY ?? null,
          TEST_MARKER: execOpts.env?.TEST_MARKER ?? null,
        },
      }),
      stderr: '',
    }
  }
  try {
    const optBin = '/virtual/opt-python'
    const envBin = '/virtual/env-python'
    process.env.PHYTORY_PYTHON_BIN = envBin
    process.env.DEEPSEEK_API_KEY = 'secret-deepseek'
    process.env.OPENAI_API_KEY = 'secret-openai'
    process.env.ANTHROPIC_API_KEY = 'secret-anthropic'
    process.env.CUSTOM_API_KEY = 'secret-custom'

    const optTool = buildStatChartTool({
      pythonBin: optBin,
      pythonArgs: ['-I', '-B'],
      env: { TEST_MARKER: 'from-options', OPENAI_API_KEY: 'should-strip' },
      execFileFn: fakeExecFile,
    })
    const optOut = await optTool.execute({
      chart_family: 'bland_altman',
      data_path: '/virtual/data.csv',
    })
    assert.equal(optOut.analysis_chart.schema_version, 'analysis-chart/1')
    assert.equal(optOut.bin, optBin)
    assert.deepEqual(optOut.argv.slice(0, 4), ['-I', '-B', '-m', 'pipeline.stat_charts'])
    assert.equal(calls[0].execOpts.shell, false)
    assert.equal(optOut.env.DEEPSEEK_API_KEY, null)
    assert.equal(optOut.env.OPENAI_API_KEY, null)
    assert.equal(optOut.env.ANTHROPIC_API_KEY, null)
    assert.equal(optOut.env.CUSTOM_API_KEY, null)
    assert.equal(optOut.env.TEST_MARKER, 'from-options')

    const envTool = buildStatChartTool({ execFileFn: fakeExecFile })
    const envOut = await envTool.execute({
      chart_family: 'roc_curve',
      data_path: '/virtual/data.csv',
      output_dir: '/virtual/out',
    })
    assert.equal(envOut.bin, envBin)
    assert.deepEqual(envOut.argv.slice(0, 4), ['-E', '-s', '-m', 'pipeline.stat_charts'])
    assert.equal(envOut.argv.includes('--output-dir'), true)
    assert.equal(envOut.env.DEEPSEEK_API_KEY, null)
    assert.equal(envOut.env.CUSTOM_API_KEY, null)
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

test('run_statistical_chart fails closed when subprocess stdout is invalid JSON or violates analysis-chart/1 contract', async () => {
  const invalidJsonTool = buildStatChartTool({
    execFileFn: async () => ({ stdout: 'not valid json', stderr: '' }),
  })
  await assert.rejects(
    () => invalidJsonTool.execute({ chart_family: 'bland_altman', data_path: '/virtual/data.csv' }),
    /invalid JSON/i,
  )

  const missingEnvelopeTool = buildStatChartTool({
    execFileFn: async () => ({ stdout: JSON.stringify({ summary: { ok: true } }), stderr: '' }),
  })
  await assert.rejects(
    () => missingEnvelopeTool.execute({ chart_family: 'bland_altman', data_path: '/virtual/data.csv' }),
    /analysis-chart\/1/i,
  )

  const malformedChartTool = buildStatChartTool({
    execFileFn: async () => ({
      stdout: JSON.stringify({
        analysis_chart: {
          schema_version: 'analysis-chart/1',
          renderer: 'meta_forest',
          provenance: sampleFlintEnvelope().provenance,
        },
      }),
      stderr: '',
    }),
  })
  await assert.rejects(
    () => malformedChartTool.execute({ chart_family: 'meta_forest', data_path: '/virtual/data.csv' }),
    /model_payload|invalid analysis_chart/i,
  )
})

test('run_statistical_chart invokes real Python stat_charts engine and validates flint + meta_forest envelopes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stat-tool-real-'))
  try {
    const baCsv = join(dir, 'ba.csv')
    writeFileSync(baCsv, 'method_a,method_b\n10.2,10.0\n12.4,12.1\n14.1,13.9\n15.8,15.5\n', 'utf8')
    const tool = buildStatChartTool()
    const baOut = await tool.execute({
      chart_family: 'bland_altman',
      data_path: baCsv,
      dataset_source: 'user_file',
      output_dir: join(dir, 'out-ba'),
    })
    assert.equal(baOut.analysis_chart.schema_version, 'analysis-chart/1')
    assert.equal(baOut.analysis_chart.renderer, 'flint')
    assert.equal(baOut.analysis_chart.provenance.stat_engine, 'python')
    assert.equal(baOut.analysis_chart.provenance.data_sha256.length, 64)

    const metaCsv = join(dir, 'meta.csv')
    writeFileSync(
      metaCsv,
      'study,events_t,n_t,events_c,n_c\nS1,12,50,20,50\nS2,18,60,28,60\nS3,9,40,16,40\n',
      'utf8',
    )
    const metaOut = await tool.execute({
      chart_family: 'meta_forest',
      mode: 'two_arm_rate',
      model: 'random',
      data_path: metaCsv,
      dataset_source: 'user_file',
      output_dir: join(dir, 'out-meta'),
    })
    assert.equal(metaOut.analysis_chart.schema_version, 'analysis-chart/1')
    assert.equal(metaOut.analysis_chart.renderer, 'meta_forest')
    assert.equal(metaOut.analysis_chart.model_payload.kind, 'meta_forest')
    assert.equal(metaOut.analysis_chart.model_payload.rows.length, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildSanitizedPythonEnv preserves PHYTORY_FORMA_BIN without mutating PATH while stripping secrets', () => {
  const prevForma = process.env.PHYTORY_FORMA_BIN
  const prevSecret = process.env.OPENAI_API_KEY
  try {
    process.env.PHYTORY_FORMA_BIN = '/opt/phytory/runtime/forma/forma'
    process.env.OPENAI_API_KEY = 'sk-should-not-leak'

    const env = buildSanitizedPythonEnv()
    assert.equal(env.PHYTORY_FORMA_BIN, '/opt/phytory/runtime/forma/forma')
    assert.equal(env.PATH, process.env.PATH ?? '')
    assert.equal(env.OPENAI_API_KEY, undefined)

    const cleared = buildSanitizedPythonEnv({ PHYTORY_FORMA_BIN: undefined })
    assert.equal(cleared.PHYTORY_FORMA_BIN, undefined)
  } finally {
    if (prevForma === undefined) delete process.env.PHYTORY_FORMA_BIN
    else process.env.PHYTORY_FORMA_BIN = prevForma
    if (prevSecret === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prevSecret
  }
})
