import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildStatChartTool } from './stat-chart-tool.mjs'

function makeFakePython(dir, name = 'fake-python.mjs') {
  const script = join(dir, name)
  writeFileSync(
    script,
    `#!${process.execPath}
process.stdout.write(JSON.stringify({
  argv: process.argv.slice(2),
  env: {
    PATH: process.env.PATH ?? null,
    HOME: process.env.HOME ?? null,
    LANG: process.env.LANG ?? null,
    LC_ALL: process.env.LC_ALL ?? null,
    PHYTORY_RSCRIPT_BIN: process.env.PHYTORY_RSCRIPT_BIN ?? null,
    TMPDIR: process.env.TMPDIR ?? null,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY ?? null,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? null,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null,
    CUSTOM_API_KEY: process.env.CUSTOM_API_KEY ?? null,
    TEST_MARKER: process.env.TEST_MARKER ?? null,
  },
}))
`,
    'utf8',
  )
  chmodSync(script, 0o755)
  return script
}

test('run_statistical_chart prioritizes options.pythonBin over PHYTORY_PYTHON_BIN and strips API key secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stat-tool-env-'))
  const prevEnv = {
    PHYTORY_PYTHON_BIN: process.env.PHYTORY_PYTHON_BIN,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    CUSTOM_API_KEY: process.env.CUSTOM_API_KEY,
    PHYTORY_RSCRIPT_BIN: process.env.PHYTORY_RSCRIPT_BIN,
  }
  try {
    const optBin = makeFakePython(dir, 'opt-python.mjs')
    const envBin = makeFakePython(dir, 'env-python.mjs')
    process.env.PHYTORY_PYTHON_BIN = envBin
    process.env.DEEPSEEK_API_KEY = 'secret-deepseek'
    process.env.OPENAI_API_KEY = 'secret-openai'
    process.env.ANTHROPIC_API_KEY = 'secret-anthropic'
    process.env.CUSTOM_API_KEY = 'secret-custom'
    process.env.PHYTORY_RSCRIPT_BIN = '/usr/local/bin/Rscript'

    const optTool = buildStatChartTool({
      pythonBin: optBin,
      pythonArgs: ['-I', '-B'],
      env: { TEST_MARKER: 'from-options', OPENAI_API_KEY: 'should-strip' },
    })
    const optOut = await optTool.execute({
      chart_family: 'bland_altman',
      data_path: join(dir, 'data.csv'),
    })
    assert.deepEqual(optOut.argv.slice(0, 4), ['-I', '-B', '-m', 'pipeline.stat_charts'])
    assert.equal(optOut.env.DEEPSEEK_API_KEY, null)
    assert.equal(optOut.env.OPENAI_API_KEY, null)
    assert.equal(optOut.env.ANTHROPIC_API_KEY, null)
    assert.equal(optOut.env.CUSTOM_API_KEY, null)
    assert.equal(optOut.env.PHYTORY_RSCRIPT_BIN, '/usr/local/bin/Rscript')
    assert.equal(optOut.env.TEST_MARKER, 'from-options')

    const envTool = buildStatChartTool()
    const envOut = await envTool.execute({
      chart_family: 'roc_curve',
      data_path: join(dir, 'data.csv'),
      output_dir: join(dir, 'out'),
    })
    assert.deepEqual(envOut.argv.slice(0, 4), ['-E', '-s', '-m', 'pipeline.stat_charts'])
    assert.equal(envOut.argv.includes('--output-dir'), true)
    assert.equal(envOut.env.DEEPSEEK_API_KEY, null)
    assert.equal(envOut.env.CUSTOM_API_KEY, null)
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('run_statistical_chart invokes real Python stat_charts engine and returns analysis-chart/1 payload', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stat-tool-real-'))
  try {
    const csv = join(dir, 'ba.csv')
    writeFileSync(csv, 'method_a,method_b\n10.2,10.0\n12.4,12.1\n14.1,13.9\n15.8,15.5\n', 'utf8')
    const tool = buildStatChartTool()
    const out = await tool.execute({
      chart_family: 'bland_altman',
      data_path: csv,
      dataset_source: 'user_file',
      output_dir: join(dir, 'out'),
    })
    assert.equal(out.analysis_chart.schema_version, 'analysis-chart/1')
    assert.equal(out.analysis_chart.renderer, 'flint')
    assert.equal(out.analysis_chart.provenance.stat_engine, 'python')
    assert.equal(out.analysis_chart.provenance.data_sha256.length, 64)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
