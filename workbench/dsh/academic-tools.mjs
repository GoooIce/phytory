/**
 * Generic Workbench dsh academic tools (ADR 0038).
 *
 * Owned by `workbench/dsh/` with zero coupling to domain plugins.
 * Available in general `standard` turns and automatically excluded/blocked by
 * domain preset whitelist filtering when a domain plugin defines its own tool filter.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { SYMLINK_POLICIES } from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  normalizeRelativeWorkspacePath,
  resolveSafeWorkspaceFile,
  safeService,
} from './host-utils.mjs'

const LITERATURE_SCHEMA_VERSION = 'literature-review/1'
const ANALYSIS_CHART_SCHEMA_VERSION = 'analysis-chart/1'
const PAPER_REVIEW_SCHEMA_VERSION = 'paper-review/1'

const CITATION_AUDIT_STATUSES = new Set([
  'verified_fulltext',
  'abstract_only',
  'retracted',
  'unverified',
])
const LITERATURE_ARTIFACT_KINDS = new Set(['markdown', 'bibtex', 'json'])
const STAT_ENGINES = new Set(['python', 'r', 'none'])
const VERIFIED_DATASET_SOURCES = new Set(['user_file', 'workspace', 'frozen_dataset'])
const DATA_MODES = new Set(['verified_data', 'mock_placeholder'])
const REVIEW_DIMENSIONS = new Set([
  'evidence_boundary',
  'methods_stats',
  'narrative_structure',
  'prose_humanizer',
])
const REVIEW_SCOPES = new Set(['four_dimension', ...REVIEW_DIMENSIONS])
const REVIEW_SEVERITIES = new Set(['major', 'minor', 'polish'])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`)
  }
  return value.trim()
}

function optionalString(value, fieldName) {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string`)
  }
  return value
}

function optionalNonEmptyString(value, fieldName) {
  if (value === undefined) return undefined
  return requireNonEmptyString(value, fieldName)
}

function requireNonNegativeInt(value, fieldName) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`)
  }
  return value
}

function optionalPositiveFiniteNumber(value, fieldName) {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive finite number`)
  }
  return value
}

function requireStringArray(value, fieldName, { allowEmpty = true } = {}) {
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array of strings`)
  }
  if (!allowEmpty && value.length === 0) {
    throw new Error(`${fieldName} must not be empty`)
  }
  return value.map((item, idx) => requireNonEmptyString(item, `${fieldName}[${idx}]`))
}

function validateRelativeWorkspacePath(rawPath, fieldName) {
  return normalizeRelativeWorkspacePath(rawPath, { fieldName }).normalizedPath
}

function sha256Hex(bufferOrText) {
  return createHash('sha256').update(bufferOrText).digest('hex')
}

function normalizeSha256(value) {
  return value.trim().toLowerCase()
}

function validateLiteratureAuditArgs(args) {
  if (!isRecord(args)) {
    throw new Error('emit_literature_audit arguments must be an object')
  }
  if (args.schema_version !== LITERATURE_SCHEMA_VERSION) {
    throw new Error(`schema_version must be "${LITERATURE_SCHEMA_VERSION}"`)
  }
  const topic = requireNonEmptyString(args.topic, 'topic')
  const querySummary = requireNonEmptyString(args.query_summary, 'query_summary')
  const sourcesQueried = requireStringArray(args.sources_queried, 'sources_queried')

  if (!Array.isArray(args.sources_unavailable)) {
    throw new Error('sources_unavailable must be an array')
  }
  const sourcesUnavailable = args.sources_unavailable.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new Error(`sources_unavailable[${idx}] must be an object`)
    }
    return {
      source: requireNonEmptyString(entry.source, `sources_unavailable[${idx}].source`),
      reason: requireNonEmptyString(entry.reason, `sources_unavailable[${idx}].reason`),
    }
  })

  if (!isRecord(args.prisma)) {
    throw new Error('prisma must be an object')
  }
  const prisma = {
    identified: requireNonNegativeInt(args.prisma.identified, 'prisma.identified'),
    deduplicated: requireNonNegativeInt(args.prisma.deduplicated, 'prisma.deduplicated'),
    screened: requireNonNegativeInt(args.prisma.screened, 'prisma.screened'),
    included: requireNonNegativeInt(args.prisma.included, 'prisma.included'),
  }

  if (!Array.isArray(args.items)) {
    throw new Error('items must be an array')
  }
  const items = args.items.map((item, idx) => {
    if (!isRecord(item)) {
      throw new Error(`items[${idx}] must be an object`)
    }
    const id = requireNonEmptyString(item.id, `items[${idx}].id`)
    const title = requireNonEmptyString(item.title, `items[${idx}].title`)
    const authors = requireStringArray(item.authors, `items[${idx}].authors`)
    let year = null
    if (item.year !== null) {
      if (typeof item.year !== 'number' || !Number.isInteger(item.year)) {
        throw new Error(`items[${idx}].year must be an integer or null`)
      }
      year = item.year
    }
    const source = requireNonEmptyString(item.source, `items[${idx}].source`)
    if (typeof item.status !== 'string' || !CITATION_AUDIT_STATUSES.has(item.status)) {
      throw new Error(`items[${idx}].status must be one of: ${[...CITATION_AUDIT_STATUSES].join(', ')}`)
    }
    const venue = optionalString(item.venue, `items[${idx}].venue`)
    const doi = optionalString(item.doi, `items[${idx}].doi`)
    const url = optionalString(item.url, `items[${idx}].url`)
    const retractionNote = optionalString(item.retraction_note, `items[${idx}].retraction_note`)
    const abstractSnippet = optionalString(item.abstract_snippet, `items[${idx}].abstract_snippet`)
    const localPdfPath = item.local_pdf_path === undefined
      ? undefined
      : validateRelativeWorkspacePath(item.local_pdf_path, `items[${idx}].local_pdf_path`)

    return {
      id,
      title,
      authors,
      year,
      ...(venue !== undefined ? { venue } : {}),
      ...(doi !== undefined ? { doi } : {}),
      ...(url !== undefined ? { url } : {}),
      source,
      status: item.status,
      ...(retractionNote !== undefined ? { retraction_note: retractionNote } : {}),
      ...(abstractSnippet !== undefined ? { abstract_snippet: abstractSnippet } : {}),
      ...(localPdfPath !== undefined ? { local_pdf_path: localPdfPath } : {}),
    }
  })

  if (!Array.isArray(args.artifacts)) {
    throw new Error('artifacts must be an array')
  }
  const artifacts = args.artifacts.map((artifact, idx) => {
    if (!isRecord(artifact)) {
      throw new Error(`artifacts[${idx}] must be an object`)
    }
    if (typeof artifact.kind !== 'string' || !LITERATURE_ARTIFACT_KINDS.has(artifact.kind)) {
      throw new Error(`artifacts[${idx}].kind must be one of: ${[...LITERATURE_ARTIFACT_KINDS].join(', ')}`)
    }
    const workspacePath = validateRelativeWorkspacePath(
      artifact.workspace_path,
      `artifacts[${idx}].workspace_path`,
    )
    return { kind: artifact.kind, workspace_path: workspacePath }
  })

  if (!isRecord(args.provenance)) {
    throw new Error('provenance must be an object')
  }
  if (args.provenance.evidence_boundary !== 'external_not_evidence') {
    throw new Error('provenance.evidence_boundary must strictly equal "external_not_evidence"')
  }
  const provenance = {
    evidence_boundary: 'external_not_evidence',
    fetched_at: requireNonEmptyString(args.provenance.fetched_at, 'provenance.fetched_at'),
    script_ref: requireNonEmptyString(args.provenance.script_ref, 'provenance.script_ref'),
  }

  return {
    schema_version: LITERATURE_SCHEMA_VERSION,
    topic,
    query_summary: querySummary,
    sources_queried: sourcesQueried,
    sources_unavailable: sourcesUnavailable,
    prisma,
    items,
    artifacts,
    provenance,
  }
}

export function buildLiteratureAuditTool() {
  return {
    name: 'emit_literature_audit',
    description: [
      'Emit a strictly validated `literature-review/1` structured citation audit payload for the',
      'Workbench LiteratureAuditCard. All entries are marked `external_not_evidence` and never',
      'enter the frozen Relation Agent EvidenceRecord ledger.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        schema_version: { type: 'string', enum: [LITERATURE_SCHEMA_VERSION] },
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
            evidence_boundary: { type: 'string', enum: ['external_not_evidence'] },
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
      return validateLiteratureAuditArgs(args)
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
            stat_engine: { type: 'string', enum: [...STAT_ENGINES] },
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
        data_mode: { type: 'string', enum: [...DATA_MODES] },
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
      if (args.schema_version !== undefined && args.schema_version !== ANALYSIS_CHART_SCHEMA_VERSION) {
        throw new Error(`schema_version must be "${ANALYSIS_CHART_SCHEMA_VERSION}"`)
      }
      if (args.renderer !== undefined && args.renderer !== 'publication_asset') {
        throw new Error('renderer must be "publication_asset"')
      }

      const dataMode = args.data_mode === undefined ? 'verified_data' : args.data_mode
      if (typeof dataMode !== 'string' || !DATA_MODES.has(dataMode)) {
        throw new Error(`data_mode must be one of: ${[...DATA_MODES].join(', ')}`)
      }

      if (!isRecord(args.publication_asset)) {
        throw new Error('publication_asset must be an object')
      }
      const rawAsset = args.publication_asset
      const svgPath = rawAsset.svg_path === undefined
        ? undefined
        : validateRelativeWorkspacePath(rawAsset.svg_path, 'publication_asset.svg_path')
      const pdfPath = rawAsset.pdf_path === undefined
        ? undefined
        : validateRelativeWorkspacePath(rawAsset.pdf_path, 'publication_asset.pdf_path')
      const svgContent = optionalNonEmptyString(rawAsset.svg_content, 'publication_asset.svg_content')
      const pdfDataBase64 = optionalNonEmptyString(rawAsset.pdf_data_base64, 'publication_asset.pdf_data_base64')
      if (!svgPath && !pdfPath && !svgContent && !pdfDataBase64) {
        throw new Error('publication_asset must provide at least one of svg_path, pdf_path, svg_content, or pdf_data_base64')
      }
      const dpi = optionalPositiveFiniteNumber(rawAsset.dpi, 'publication_asset.dpi')
      const aspectRatio = optionalPositiveFiniteNumber(rawAsset.aspect_ratio, 'publication_asset.aspect_ratio')
      const widthMm = optionalPositiveFiniteNumber(rawAsset.width_mm, 'publication_asset.width_mm')
      const heightMm = optionalPositiveFiniteNumber(rawAsset.height_mm, 'publication_asset.height_mm')

      const publicationAsset = {
        ...(svgPath !== undefined ? { svg_path: svgPath } : {}),
        ...(pdfPath !== undefined ? { pdf_path: pdfPath } : {}),
        ...(svgContent !== undefined ? { svg_content: svgContent } : {}),
        ...(pdfDataBase64 !== undefined ? { pdf_data_base64: pdfDataBase64 } : {}),
        ...(dpi !== undefined ? { dpi } : {}),
        ...(aspectRatio !== undefined ? { aspect_ratio: aspectRatio } : {}),
        ...(widthMm !== undefined ? { width_mm: widthMm } : {}),
        ...(heightMm !== undefined ? { height_mm: heightMm } : {}),
      }

      if (!isRecord(args.provenance)) {
        throw new Error('provenance must be an object')
      }
      const rawProv = args.provenance
      if (typeof rawProv.stat_engine !== 'string' || !STAT_ENGINES.has(rawProv.stat_engine)) {
        throw new Error(`provenance.stat_engine must be one of: ${[...STAT_ENGINES].join(', ')}`)
      }
      const scriptRef = requireNonEmptyString(rawProv.script_ref, 'provenance.script_ref')
      const dataSha256 = requireNonEmptyString(rawProv.data_sha256, 'provenance.data_sha256')
      const datasetSource = requireNonEmptyString(rawProv.dataset_source, 'provenance.dataset_source')
      const packages = requireStringArray(rawProv.packages, 'provenance.packages')
      const engineVersion = optionalNonEmptyString(rawProv.engine_version, 'provenance.engine_version')
      const runtimeNote = optionalNonEmptyString(rawProv.runtime_note, 'provenance.runtime_note')
      const scriptContent = optionalString(rawProv.script_content, 'provenance.script_content')

      const sourceDataSha256 = optionalNonEmptyString(args.source_data_sha256, 'source_data_sha256')
      const expectedDataSha256 = optionalNonEmptyString(args.expected_data_sha256, 'expected_data_sha256')

      if (dataMode === 'verified_data') {
        if (!VERIFIED_DATASET_SOURCES.has(datasetSource)) {
          throw new Error(`provenance.dataset_source must be one of: ${[...VERIFIED_DATASET_SOURCES].join(', ')} in verified_data mode`)
        }
        if (sourceDataSha256 && normalizeSha256(dataSha256) !== normalizeSha256(sourceDataSha256)) {
          throw new Error(
            `data_sha256 mismatch: provenance.data_sha256 (${dataSha256}) does not match source_data_sha256 (${sourceDataSha256})`,
          )
        }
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
      } else {
        // mock_placeholder mode: fail closed unless explicit MOCK_PLACEHOLDER token and mock/placeholder dataset_source
        if (typeof scriptContent !== 'string' || !scriptContent.includes('MOCK_PLACEHOLDER')) {
          throw new Error('mock_placeholder mode requires provenance.script_content containing the explicit MOCK_PLACEHOLDER token')
        }
        if (!/mock|placeholder/i.test(datasetSource)) {
          throw new Error('mock_placeholder mode requires provenance.dataset_source to explicitly indicate mock or placeholder')
        }
      }

      const id = optionalNonEmptyString(args.id, 'id')
      const title = optionalNonEmptyString(args.title, 'title')
      const subtitle = optionalNonEmptyString(args.subtitle, 'subtitle')
      const journalProfile = optionalNonEmptyString(args.journal_profile, 'journal_profile')
      const referenceExcerptRef = args.reference_excerpt_ref === undefined
        ? undefined
        : validateRelativeWorkspacePath(args.reference_excerpt_ref, 'reference_excerpt_ref')

      let artifacts
      if (args.artifacts !== undefined) {
        if (!Array.isArray(args.artifacts)) {
          throw new Error('artifacts must be an array')
        }
        artifacts = args.artifacts.map((artifact, idx) => {
          if (!isRecord(artifact)) {
            throw new Error(`artifacts[${idx}] must be an object`)
          }
          return {
            kind: requireNonEmptyString(artifact.kind, `artifacts[${idx}].kind`),
            workspace_path: validateRelativeWorkspacePath(
              artifact.workspace_path,
              `artifacts[${idx}].workspace_path`,
            ),
          }
        })
      }

      return {
        schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
        ...(id !== undefined ? { id } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(subtitle !== undefined ? { subtitle } : {}),
        renderer: 'publication_asset',
        publication_asset: publicationAsset,
        provenance: {
          stat_engine: rawProv.stat_engine,
          script_ref: scriptRef,
          data_sha256: dataSha256,
          dataset_source: datasetSource,
          packages,
          ...(engineVersion !== undefined ? { engine_version: engineVersion } : {}),
          ...(runtimeNote !== undefined ? { runtime_note: runtimeNote } : {}),
          ...(scriptContent !== undefined ? { script_content: scriptContent } : {}),
        },
        data_mode: dataMode,
        ...(journalProfile !== undefined ? { journal_profile: journalProfile } : {}),
        ...(referenceExcerptRef !== undefined ? { reference_excerpt_ref: referenceExcerptRef } : {}),
        ...(sourceDataSha256 !== undefined ? { source_data_sha256: sourceDataSha256 } : {}),
        ...(artifacts !== undefined ? { artifacts } : {}),
      }
    },
  }
}

function validatePaperReviewArgs(args) {
  if (!isRecord(args)) {
    throw new Error('emit_paper_review arguments must be an object')
  }
  if (args.schema_version !== PAPER_REVIEW_SCHEMA_VERSION) {
    throw new Error(`schema_version must be "${PAPER_REVIEW_SCHEMA_VERSION}"`)
  }
  if (args.read_only !== true) {
    throw new Error('read_only must strictly equal true')
  }
  const draftPath = validateRelativeWorkspacePath(args.draft_path, 'draft_path')
  const auditSourcePath = args.audit_source_path === undefined
    ? undefined
    : validateRelativeWorkspacePath(args.audit_source_path, 'audit_source_path')

  if (typeof args.review_scope !== 'string' || !REVIEW_SCOPES.has(args.review_scope)) {
    throw new Error(`review_scope must be one of: ${[...REVIEW_SCOPES].join(', ')}`)
  }

  if (!Array.isArray(args.items)) {
    throw new Error('items must be an array')
  }
  const counts = { major: 0, minor: 0, polish: 0 }
  const items = args.items.map((item, idx) => {
    if (!isRecord(item)) {
      throw new Error(`items[${idx}] must be an object`)
    }
    const id = requireNonEmptyString(item.id, `items[${idx}].id`)
    if (typeof item.dimension !== 'string' || !REVIEW_DIMENSIONS.has(item.dimension)) {
      throw new Error(`items[${idx}].dimension must be one of: ${[...REVIEW_DIMENSIONS].join(', ')}`)
    }
    if (typeof item.severity !== 'string' || !REVIEW_SEVERITIES.has(item.severity)) {
      throw new Error(`items[${idx}].severity must be one of: ${[...REVIEW_SEVERITIES].join(', ')}`)
    }
    const location = requireNonEmptyString(item.location, `items[${idx}].location`)
    const issue = requireNonEmptyString(item.issue, `items[${idx}].issue`)
    if (typeof item.claim_boundary_flag !== 'boolean') {
      throw new Error(`items[${idx}].claim_boundary_flag must be a boolean`)
    }
    const suggestion = requireNonEmptyString(item.suggestion, `items[${idx}].suggestion`)
    counts[item.severity] += 1
    return {
      id,
      dimension: item.dimension,
      severity: item.severity,
      location,
      issue,
      claim_boundary_flag: item.claim_boundary_flag,
      suggestion,
    }
  })

  if (!isRecord(args.summary)) {
    throw new Error('summary must be an object')
  }
  const summary = {
    major: requireNonNegativeInt(args.summary.major, 'summary.major'),
    minor: requireNonNegativeInt(args.summary.minor, 'summary.minor'),
    polish: requireNonNegativeInt(args.summary.polish, 'summary.polish'),
  }
  if (
    summary.major !== counts.major
    || summary.minor !== counts.minor
    || summary.polish !== counts.polish
  ) {
    throw new Error(
      `summary counts (${JSON.stringify(summary)}) do not match items severity counts (${JSON.stringify(counts)})`,
    )
  }

  if (!Array.isArray(args.artifacts)) {
    throw new Error('artifacts must be an array')
  }
  const artifacts = args.artifacts.map((artifact, idx) => {
    if (!isRecord(artifact)) {
      throw new Error(`artifacts[${idx}] must be an object`)
    }
    if (artifact.kind !== 'review_memo') {
      throw new Error(`artifacts[${idx}].kind must be "review_memo"`)
    }
    return {
      kind: 'review_memo',
      workspace_path: validateRelativeWorkspacePath(
        artifact.workspace_path,
        `artifacts[${idx}].workspace_path`,
      ),
    }
  })

  return {
    schema_version: PAPER_REVIEW_SCHEMA_VERSION,
    draft_path: draftPath,
    ...(auditSourcePath !== undefined ? { audit_source_path: auditSourcePath } : {}),
    review_scope: args.review_scope,
    read_only: true,
    summary,
    items,
    artifacts,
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
              kind: { type: 'string', enum: ['review_memo'] },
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
      return validatePaperReviewArgs(args)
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
