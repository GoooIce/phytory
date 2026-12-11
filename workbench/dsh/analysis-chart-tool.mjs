/**
 * dsh tool for emitting validated `analysis-chart/1` Flint chart payloads (ADR 0036).
 *
 * Registered for general dsh turns (`standard` preset), ensuring exploratory
 * statistical charts stay separate from validated domain evidence ledgers.
 */
import { createHash } from 'node:crypto'
import {
  ANALYSIS_CHART_DATASET_SOURCES,
  ANALYSIS_CHART_SCHEMA_VERSION,
  ANALYSIS_CHART_STAT_ENGINES,
  validateAnalysisChartPayload,
} from '../../packages/workbench-protocols/src/analysis-chart-contract.mjs'

const ALLOWED_ENGINES = [...ANALYSIS_CHART_STAT_ENGINES]
const ALLOWED_SOURCES = [...ANALYSIS_CHART_DATASET_SOURCES]

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sha256OfData(flintSpec) {
  const serialized = JSON.stringify(flintSpec?.data?.values ?? flintSpec?.data ?? {})
  return createHash('sha256').update(serialized, 'utf8').digest('hex')
}

export function buildAnalysisChartTool() {
  return {
    name: 'emit_analysis_chart',
    description: [
      'Emit a validated `analysis-chart/1` declarative scientific chart payload for the',
      'CopilotKit FlintChartCard (Vega-Lite backend). Use this for descriptive and',
      'pre-computed curve charts (Scatter Plot, Regression, Line Chart, Range Area Chart,',
      'Grouped/Stacked/Waterfall/Rose Bar Chart, Histogram, Density Plot, ECDF Plot,',
      'Boxplot, Violin Plot, Heatmap, Radar Chart, Choropleth, Map). Always provide inline',
      '`flint_spec.data.values` and honest provenance (`dataset_source`, `script_ref`).',
      'This tool never writes to any frozen EvidenceRecord ledger.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional stable chart id.' },
        title: { type: 'string', description: 'Human-readable chart title.' },
        subtitle: { type: 'string', description: 'Optional subtitle or sample size note.' },
        flint_spec: {
          type: 'object',
          description: 'Flint ChartAssemblyInput with inline data.values and chart_spec.',
          properties: {
            data: { type: 'object', additionalProperties: true },
            chart_spec: { type: 'object', additionalProperties: true },
            semantic_types: { type: 'object', additionalProperties: true },
            theme_spec: {},
            interaction_spec: { type: 'object', additionalProperties: true },
            updates: { type: 'array', items: { type: 'object', additionalProperties: true } },
            options: { type: 'object', additionalProperties: true },
            field_display_names: { type: 'object', additionalProperties: true },
          },
          required: ['data', 'chart_spec'],
          additionalProperties: true,
        },
        stat_engine: {
          type: 'string',
          enum: ALLOWED_ENGINES,
          default: 'none',
          description: 'Statistical engine that computed the chart table (`python`, `r`, or `none`).',
        },
        script_ref: {
          type: 'string',
          description: 'Path or reference to the script/query that produced the chart data.',
        },
        data_sha256: {
          type: 'string',
          description: 'SHA-256 hex digest of the input data; computed automatically from inline rows if omitted.',
        },
        dataset_source: {
          type: 'string',
          enum: ALLOWED_SOURCES,
          default: 'workspace',
          description: 'Origin of the underlying data (`user_file`, `workspace`, or `frozen_dataset`).',
        },
        packages: {
          type: 'array',
          items: { type: 'string' },
          description: 'Statistical packages and versions used to generate the plotted data.',
        },
        map_attribution: {
          type: 'object',
          properties: {
            mapApprovalNo: { type: 'string' },
            source: { type: 'string' },
            version: { type: 'string' },
          },
          additionalProperties: false,
        },
      },
      required: ['flint_spec'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      if (!isRecord(args) || !isRecord(args.flint_spec)) {
        throw new Error('flint_spec must be an object with data and chart_spec')
      }
      const { flint_spec: flintSpec } = args
      const statEngine = args.stat_engine === undefined ? 'none' : args.stat_engine
      const datasetSource = args.dataset_source === undefined ? 'workspace' : args.dataset_source
      const scriptRef = typeof args.script_ref === 'string' && args.script_ref.trim()
        ? args.script_ref.trim()
        : 'inline:flint-spec'
      const dataSha256 = typeof args.data_sha256 === 'string' && args.data_sha256.trim()
        ? args.data_sha256.trim()
        : sha256OfData(flintSpec)
      const packages = args.packages === undefined
        ? ['flint-chart/vegalite']
        : (Array.isArray(args.packages)
          ? args.packages.filter(item => typeof item === 'string' && item.trim().length > 0)
          : args.packages)

      const candidate = {
        schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
        ...(typeof args.id === 'string' && args.id.trim() ? { id: args.id.trim() } : {}),
        ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
        ...(typeof args.subtitle === 'string' && args.subtitle.trim() ? { subtitle: args.subtitle.trim() } : {}),
        renderer: 'flint',
        flint_spec: flintSpec,
        provenance: {
          stat_engine: statEngine,
          script_ref: scriptRef,
          data_sha256: dataSha256,
          dataset_source: datasetSource,
          packages,
        },
        ...(args.map_attribution !== undefined ? { map_attribution: args.map_attribution } : {}),
      }

      const validated = validateAnalysisChartPayload(candidate, {
        requireInlineFlintData: true,
        requirePackages: true,
      })
      if (!validated.ok) {
        throw new Error(`Invalid analysis-chart/1 payload: ${validated.errors.join('; ')}`)
      }
      return validated.value
    },
  }
}
