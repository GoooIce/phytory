/**
 * dsh tool wrapping `pipeline.stat_charts` (Python baseline + optional R auto-detection)
 * to execute deterministic clinical statistical modeling and return `analysis-chart/1`
 * payloads + reproducible scripts (ADR 0036).
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  ANALYSIS_CHART_SCHEMA_VERSION,
  validateAnalysisChartPayload,
} from '../../packages/workbench-protocols/src/analysis-chart-contract.mjs'
import { buildSanitizedPythonEnv, getSharedActiveTasksRegistry } from './active-tasks-registry.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const CHART_FAMILIES = [
  'meta_forest',
  'km_survival',
  'roc_curve',
  'pr_curve',
  'calibration_curve',
  'dca_curve',
  'cic_curve',
  'rcs_curve',
  'bland_altman',
  'nomogram',
]

function resolvePythonBin(options = {}) {
  if (typeof options.pythonBin === 'string' && options.pythonBin.trim()) {
    return options.pythonBin.trim()
  }
  if (typeof process.env.PHYTORY_PYTHON_BIN === 'string' && process.env.PHYTORY_PYTHON_BIN.trim()) {
    return process.env.PHYTORY_PYTHON_BIN.trim()
  }
  const venvPy = resolve(REPO_ROOT, '.venv', 'bin', 'python')
  return existsSync(venvPy) ? venvPy : 'python3'
}

export function buildStatChartTool(options = {}) {
  const pythonBin = resolvePythonBin(options)
  const pythonArgs = Array.isArray(options.pythonArgs) ? [...options.pythonArgs] : ['-E', '-s']
  const cwd = options.cwd ?? REPO_ROOT
  const execFileFn = typeof options.execFileFn === 'function' ? options.execFileFn : execFileAsync

  return {
    name: 'run_statistical_chart',
    description: [
      'Run deterministic Python (or optional R) clinical statistical modeling on a local',
      'CSV/TSV/JSON table and return a validated `analysis-chart/1` payload with exact',
      'provenance (`stat_engine`, `data_sha256`, `script_ref`, `packages`) and a',
      'reproducible script. Supports: meta_forest (stratified_regression, single_rate,',
      'two_arm_rate, single_arm_mean, two_arm_mean), km_survival, roc_curve, pr_curve,',
      'calibration_curve, dca_curve, cic_curve, rcs_curve, bland_altman, and nomogram',
      '(logistic & cox). engine=auto always uses Python; engine=r supports only meta_forest.',
      'Fails closed for unsupported R families, missing required columns, or an unavailable explicit R runtime.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        chart_family: { type: 'string', enum: CHART_FAMILIES },
        data_path: { type: 'string', description: 'Local path to CSV/TSV/JSON input table.' },
        columns: { type: 'object', additionalProperties: true, description: 'Column mapping for the chosen chart family.' },
        mode: { type: 'string', description: 'Mode for meta_forest (e.g. two_arm_rate, single_rate, single_arm_mean, two_arm_mean, stratified_regression).' },
        model: { type: 'string', enum: ['fixed', 'random'], description: 'Meta-analysis pooling model.' },
        model_type: { type: 'string', enum: ['logistic', 'cox'], description: 'Model type for nomogram / rcs_curve.' },
        horizons: { type: 'array', items: { type: 'number' }, description: 'Time horizons for Cox nomogram baseline survivals.' },
        engine: { type: 'string', enum: ['auto', 'python', 'r'], default: 'auto' },
        dataset_source: { type: 'string', enum: ['user_file', 'workspace', 'frozen_dataset'], default: 'user_file' },
        title: { type: 'string' },
        id: { type: 'string' },
        output_dir: { type: 'string' },
      },
      required: ['chart_family', 'data_path'],
      additionalProperties: true,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      if (!args || typeof args !== 'object') {
        throw new Error('run_statistical_chart requires an object argument')
      }
      if (!CHART_FAMILIES.includes(args.chart_family)) {
        throw new Error(`Unsupported chart_family: ${String(args.chart_family)}`)
      }
      if (typeof args.data_path !== 'string' || !args.data_path.trim()) {
        throw new Error('data_path must be a non-empty local file path')
      }
      const cliArgs = [...pythonArgs, '-m', 'pipeline.stat_charts', '--request-json', JSON.stringify(args)]
      if (typeof args.output_dir === 'string' && args.output_dir.trim()) {
        cliArgs.push('--output-dir', args.output_dir.trim())
      }
      const registry = getSharedActiveTasksRegistry()
      const taskId = `stat-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
      registry.begin({ id: taskId, kind: 'python_tool', label: `stat_charts:${args.chart_family}` })
      try {
        const { stdout } = await execFileFn(pythonBin, cliArgs, {
          cwd,
          shell: false,
          timeout: 60_000,
          maxBuffer: 10 * 1024 * 1024,
          env: buildSanitizedPythonEnv(options.env),
        })
        let parsed
        try {
          parsed = JSON.parse(stdout)
        } catch (parseErr) {
          throw new Error(`run_statistical_chart returned invalid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`)
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('run_statistical_chart output must be a JSON object')
        }
        let result
        if (parsed.schema_version === ANALYSIS_CHART_SCHEMA_VERSION) {
          const checked = validateAnalysisChartPayload(parsed, { requirePackages: true })
          if (!checked.ok) {
            throw new Error(`run_statistical_chart returned invalid analysis-chart/1 payload: ${checked.errors.join('; ')}`)
          }
          result = checked.value
        } else if (parsed.analysis_chart !== undefined) {
          const checked = validateAnalysisChartPayload(parsed.analysis_chart, { requirePackages: true })
          if (!checked.ok) {
            throw new Error(`run_statistical_chart returned invalid analysis_chart payload: ${checked.errors.join('; ')}`)
          }
          result = { ...parsed, analysis_chart: checked.value }
        } else {
          throw new Error('run_statistical_chart output must include a valid analysis-chart/1 payload')
        }
        registry.finish(taskId, 'completed')
        return result
      } catch (error) {
        registry.finish(taskId, 'failed')
        throw error
      }
    },
  }
}
