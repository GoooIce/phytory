/**
 * Generic Workbench dsh academic tools (ADR 0038).
 *
 * Owned by `workbench/dsh/` with zero coupling to domain plugins.
 * Delegates `literature-review/1`, `paper-review/1`, and `analysis-chart/1`
 * structural contract validation to single-source pure-ESM modules under
 * `packages/workbench-protocols/src/`, keeping only host-local file I/O and
 * cryptographic SHA-256 verification here.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  CITATION_AUDIT_STATUSES,
  LITERATURE_ARTIFACT_KINDS,
  LITERATURE_AUDIT_SCHEMA_VERSION,
  LITERATURE_EVIDENCE_BOUNDARY,
  PAPER_REVIEW_ARTIFACT_KINDS,
  PAPER_REVIEW_SCHEMA_VERSION,
  REVIEW_DIMENSIONS,
  REVIEW_SCOPES,
  REVIEW_SEVERITIES,
  validateLiteratureAuditPayload,
  validatePaperReviewPayload,
} from '../../packages/workbench-protocols/src/academic-artifact-contract.mjs'
import {
  ANALYSIS_CHART_DATA_MODES,
  ANALYSIS_CHART_SCHEMA_VERSION,
  ANALYSIS_CHART_STAT_ENGINES,
  validateAnalysisChartPayload,
} from '../../packages/workbench-protocols/src/analysis-chart-contract.mjs'
import { SYMLINK_POLICIES } from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  resolveSafeWorkspaceFile,
  safeService,
} from './host-utils.mjs'

const PUBLICATION_FIGURE_ALLOWED_TOOL_KEYS = new Set([
  'schema_version',
  'renderer',
  'id',
  'title',
  'subtitle',
  'publication_asset',
  'provenance',
  'journal_profile',
  'reference_excerpt_ref',
  'data_mode',
  'source_data_sha256',
  'expected_data_sha256',
  'data_file_path',
  'data_payload',
  'artifacts',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalNonEmptyString(value, fieldName) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`)
  }
  return value.trim()
}

function sha256Hex(bufferOrText) {
  return createHash('sha256').update(bufferOrText).digest('hex')
}

function normalizeSha256(value) {
  return value.trim().toLowerCase()
}

export function buildLiteratureAuditTool() {
  return {
    name: 'emit_literature_audit',
    description: [
      'Emit a strictly validated `literature-review/1` structured citation audit payload for the',
      'Workbench LiteratureAuditCard. All entries are marked `external_not_evidence` and never',
      'enter the frozen scientific evidence ledger.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        schema_version: { type: 'string', enum: [LITERATURE_AUDIT_SCHEMA_VERSION] },
        topic: { type: 'string' },
        query_summary: { type: 'string' },
        sources_queried: { type: 'array', items: { type: 'string' } },
        sources_unavailable: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              source: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['source', 'reason'],
            additionalProperties: false,
          },
        },
        prisma: {
          type: 'object',
          properties: {
            identified: { type: 'integer', minimum: 0 },
            deduplicated: { type: 'integer', minimum: 0 },
            screened: { type: 'integer', minimum: 0 },
            included: { type: 'integer', minimum: 0 },
          },
          required: ['identified', 'deduplicated', 'screened', 'included'],
          additionalProperties: false,
        },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              authors: { type: 'array', items: { type: 'string' } },
              year: { type: ['integer', 'null'] },
              venue: { type: 'string' },
              doi: { type: 'string' },
              url: { type: 'string' },
              source: { type: 'string' },
              status: { type: 'string', enum: [...CITATION_AUDIT_STATUSES] },
              retraction_note: { type: 'string' },
              abstract_snippet: { type: 'string' },
              local_pdf_path: { type: 'string' },
            },
            required: ['id', 'title', 'authors', 'year', 'source', 'status'],
            additionalProperties: false,
          },
        },
        artifacts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: [...LITERATURE_ARTIFACT_KINDS] },
              workspace_path: { type: 'string' },
            },
            required: ['kind', 'workspace_path'],
            additionalProperties: false,
          },
        },
        provenance: {
          type: 'object',
          properties: {
            evidence_boundary: { type: 'string', enum: [LITERATURE_EVIDENCE_BOUNDARY] },
            fetched_at: { type: 'string' },
            script_ref: { type: 'string' },
          },
          required: ['evidence_boundary', 'fetched_at', 'script_ref'],
          additionalProperties: false,
        },
      },
      required: [
        'schema_version',
        'topic',
        'query_summary',
        'sources_queried',
        'sources_unavailable',
        'prisma',
        'items',
        'artifacts',
        'provenance',
      ],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const res = validateLiteratureAuditPayload(args)
      if (!res.ok) {
        throw new Error(res.errors.join('; '))
      }
      return res.value
    },
  }
}

export function buildPublicationFigureTool(options = {}) {
  return {
    name: 'emit_publication_figure',
    description: [
      'Emit a validated `analysis-chart/1` publication figure payload (`renderer: "publication_asset"`)',
      'for the Workbench PublicationFigureViewer. Enforces tamper-proof SHA-256 verification for',
      '`verified_data` mode and explicit `MOCK_PLACEHOLDER` labeling for `mock_placeholder` templates.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        schema_version: { type: 'string', enum: [ANALYSIS_CHART_SCHEMA_VERSION] },
        renderer: { type: 'string', enum: ['publication_asset'] },
        id: { type: 'string' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        publication_asset: {
          type: 'object',
          properties: {
            svg_path: { type: 'string' },
            pdf_path: { type: 'string' },
            svg_content: { type: 'string' },
            pdf_data_base64: { type: 'string' },
            dpi: { type: 'number' },
            aspect_ratio: { type: 'number' },
            width_mm: { type: 'number' },
            height_mm: { type: 'number' },
          },
          additionalProperties: false,
        },
        provenance: {
          type: 'object',
          properties: {
            stat_engine: { type: 'string', enum: [...ANALYSIS_CHART_STAT_ENGINES] },
            script_ref: { type: 'string' },
            data_sha256: { type: 'string' },
            dataset_source: { type: 'string' },
            packages: { type: 'array', items: { type: 'string' } },
            engine_version: { type: 'string' },
            runtime_note: { type: 'string' },
            script_content: { type: 'string' },
          },
          required: ['stat_engine', 'script_ref', 'data_sha256', 'dataset_source', 'packages'],
          additionalProperties: false,
        },
        journal_profile: { type: 'string' },
        reference_excerpt_ref: { type: 'string' },
        data_mode: { type: 'string', enum: [...ANALYSIS_CHART_DATA_MODES] },
        source_data_sha256: { type: 'string' },
        expected_data_sha256: { type: 'string' },
        data_file_path: { type: 'string' },
        data_payload: {},
        artifacts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string' },
              workspace_path: { type: 'string' },
            },
            required: ['kind', 'workspace_path'],
            additionalProperties: false,
          },
        },
      },
      required: ['publication_asset', 'provenance'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, context) {
      if (!isRecord(args)) {
        throw new Error('emit_publication_figure arguments must be an object')
      }
      for (const key of Object.keys(args)) {
        if (!PUBLICATION_FIGURE_ALLOWED_TOOL_KEYS.has(key)) {
          throw new Error(`Unsupported emit_publication_figure argument "${key}"`)
        }
      }
      if (args.renderer !== undefined && args.renderer !== 'publication_asset') {
        throw new Error('renderer must be "publication_asset"')
      }

      const candidate = {
        schema_version: args.schema_version === undefined ? ANALYSIS_CHART_SCHEMA_VERSION : args.schema_version,
        ...(args.id !== undefined ? { id: args.id } : {}),
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.subtitle !== undefined ? { subtitle: args.subtitle } : {}),
        renderer: 'publication_asset',
        publication_asset: args.publication_asset,
        provenance: args.provenance,
        data_mode: args.data_mode === undefined ? 'verified_data' : args.data_mode,
        ...(args.journal_profile !== undefined ? { journal_profile: args.journal_profile } : {}),
        ...(args.reference_excerpt_ref !== undefined ? { reference_excerpt_ref: args.reference_excerpt_ref } : {}),
        ...(args.source_data_sha256 !== undefined ? { source_data_sha256: args.source_data_sha256 } : {}),
        ...(args.artifacts !== undefined ? { artifacts: args.artifacts } : {}),
      }

      const validated = validateAnalysisChartPayload(candidate, {
        requirePackages: true,
        requireRelativeAssetPaths: true,
        requireMockPlaceholderScriptToken: true,
      })
      if (!validated.ok) {
        throw new Error(validated.errors.join('; '))
      }

      const payload = validated.value
      const expectedDataSha256 = optionalNonEmptyString(args.expected_data_sha256, 'expected_data_sha256')

      if (payload.data_mode === 'verified_data') {
        const dataSha256 = payload.provenance.data_sha256
        const sourceDataSha256 = payload.source_data_sha256
        if (expectedDataSha256 && normalizeSha256(dataSha256) !== normalizeSha256(expectedDataSha256)) {
          throw new Error(
            `data_sha256 mismatch: provenance.data_sha256 (${dataSha256}) does not match expected_data_sha256 (${expectedDataSha256})`,
          )
        }
        if (expectedDataSha256 && sourceDataSha256 && normalizeSha256(expectedDataSha256) !== normalizeSha256(sourceDataSha256)) {
          throw new Error(
            `data_sha256 mismatch: expected_data_sha256 (${expectedDataSha256}) does not match source_data_sha256 (${sourceDataSha256})`,
          )
        }

        const assertMatchesAllHashes = (computed, label) => {
          const targets = [
            ['provenance.data_sha256', dataSha256],
            ...(sourceDataSha256 ? [['source_data_sha256', sourceDataSha256]] : []),
            ...(expectedDataSha256 ? [['expected_data_sha256', expectedDataSha256]] : []),
          ]
          for (const [targetName, targetHash] of targets) {
            if (normalizeSha256(computed) !== normalizeSha256(targetHash)) {
              throw new Error(
                `SHA-256 mismatch for ${label}: computed ${computed} does not match ${targetName} (${targetHash})`,
              )
            }
          }
        }

        if (args.data_file_path !== undefined) {
          const workspaceRoot = (typeof options.resolveWorkspaceRoot === 'function'
            ? options.resolveWorkspaceRoot(context, args)
            : undefined) ?? options.defaultWorkspaceRoot ?? process.cwd()
          const { targetReal } = await resolveSafeWorkspaceFile(workspaceRoot, args.data_file_path, {
            fieldName: 'data_file_path',
            symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
          })
          const bytes = await readFile(targetReal)
          assertMatchesAllHashes(sha256Hex(bytes), `data_file_path "${args.data_file_path}"`)
        }

        if (args.data_payload !== undefined) {
          const serialized = typeof args.data_payload === 'string'
            ? Buffer.from(args.data_payload, 'utf8')
            : Buffer.from(JSON.stringify(args.data_payload), 'utf8')
          assertMatchesAllHashes(sha256Hex(serialized), 'data_payload')
        }
      }

      return payload
    },
  }
}

export function buildPaperReviewTool() {
  return {
    name: 'emit_paper_review',
    description: [
      'Emit a strictly validated read-only `paper-review/1` structured review checklist payload',
      'for the Workbench PeerReviewChecklistCard. Never modifies the manuscript draft directly.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        schema_version: { type: 'string', enum: [PAPER_REVIEW_SCHEMA_VERSION] },
        draft_path: { type: 'string' },
        audit_source_path: { type: 'string' },
        review_scope: { type: 'string', enum: [...REVIEW_SCOPES] },
        read_only: { type: 'boolean', enum: [true] },
        summary: {
          type: 'object',
          properties: {
            major: { type: 'integer', minimum: 0 },
            minor: { type: 'integer', minimum: 0 },
            polish: { type: 'integer', minimum: 0 },
          },
          required: ['major', 'minor', 'polish'],
          additionalProperties: false,
        },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              dimension: { type: 'string', enum: [...REVIEW_DIMENSIONS] },
              severity: { type: 'string', enum: [...REVIEW_SEVERITIES] },
              location: { type: 'string' },
              issue: { type: 'string' },
              claim_boundary_flag: { type: 'boolean' },
              suggestion: { type: 'string' },
            },
            required: ['id', 'dimension', 'severity', 'location', 'issue', 'claim_boundary_flag', 'suggestion'],
            additionalProperties: false,
          },
        },
        artifacts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: [...PAPER_REVIEW_ARTIFACT_KINDS] },
              workspace_path: { type: 'string' },
            },
            required: ['kind', 'workspace_path'],
            additionalProperties: false,
          },
        },
      },
      required: ['schema_version', 'draft_path', 'review_scope', 'read_only', 'summary', 'items', 'artifacts'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const res = validatePaperReviewPayload(args)
      if (!res.ok) {
        throw new Error(res.errors.join('; '))
      }
      return res.value
    },
  }
}

export function registerAcademicTools(ctx, config = {}) {
  const tools = safeService(ctx, 'tools')
  if (!tools || typeof tools.register !== 'function') {
    return () => {}
  }

  const resolveWorkspaceRoot = (context) => {
    if (typeof context?.cwd === 'string' && context.cwd.trim()) {
      return context.cwd.trim()
    }
    const workingDir = safeService(ctx, 'workingDirectory')
    if (typeof workingDir?.defaultDirectory === 'string' && workingDir.defaultDirectory.trim()) {
      return workingDir.defaultDirectory.trim()
    }
    if (typeof config?.defaultCwd === 'string' && config.defaultCwd.trim()) {
      return config.defaultCwd.trim()
    }
    return process.cwd()
  }

  const definitions = [
    buildLiteratureAuditTool(),
    buildPublicationFigureTool({ resolveWorkspaceRoot }),
    buildPaperReviewTool(),
  ]

  const mount = () => {
    const disposers = definitions.map(def => tools.register(def))
    return () => {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }

  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench academic tools')
  }
  return mount()
}
