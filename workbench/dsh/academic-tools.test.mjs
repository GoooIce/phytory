import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildLiteratureAuditTool,
  buildPaperReviewTool,
  buildPublicationFigureTool,
  registerAcademicTools,
} from './academic-tools.mjs'
import { beginTask, finishTask } from '../../packages/workbench-protocols/src/task-control.mjs'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function installedHarness() {
  const npx = join(homedir(), '.npm', '_npx')
  if (!existsSync(npx)) return null
  for (const directory of readdirSync(npx)) {
    const pkg = join(npx, directory, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).version === '0.2.1-rc.2') return pkg
    } catch { /* not this install */ }
  }
  return null
}

function validLiteraturePayload(overrides = {}) {
  return {
    schema_version: 'literature-review/1',
    topic: 'Maize nitrogen-use efficiency root architecture',
    query_summary: 'OpenAlex + Crossref 2020-2026 maize NUE root angle',
    sources_queried: ['openalex', 'crossref'],
    sources_unavailable: [{ source: 'pubmed', reason: 'HTTP 429 rate limited' }],
    prisma: { identified: 42, deduplicated: 30, screened: 15, included: 2 },
    items: [
      {
        id: 'lit-1',
        title: 'Root angle regulates nitrogen capture in maize',
        authors: ['A. Researcher', 'B. Scientist'],
        year: 2024,
        venue: 'Plant Physiology',
        doi: '10.1093/plphys/example1',
        url: 'https://doi.org/10.1093/plphys/example1',
        source: 'openalex',
        status: 'verified_fulltext',
        abstract_snippet: 'Steeper crown root angles improved N uptake under low N.',
        local_pdf_path: 'papers/root-angle-2024.pdf',
      },
      {
        id: 'lit-2',
        title: 'Retracted study on synthetic nitrogen response',
        authors: ['C. Author'],
        year: 2022,
        source: 'crossref',
        status: 'retracted',
        retraction_note: 'Retracted due to duplicated western blot panels.',
      },
    ],
    artifacts: [
      { kind: 'markdown', workspace_path: 'research/literature-reviews/maize-nue.md' },
      { kind: 'bibtex', workspace_path: 'research/literature-reviews/maize-nue.bib' },
    ],
    provenance: {
      evidence_boundary: 'external_not_evidence',
      fetched_at: '2026-11-27T12:00:00Z',
      script_ref: '.dsh/skills/lit-review/scripts/lit_search.py',
    },
    ...overrides,
  }
}

function validPaperReviewPayload(overrides = {}) {
  return {
    schema_version: 'paper-review/1',
    draft_path: 'docs/draft-maize-nue.md',
    audit_source_path: 'research/paper-audits/maize-nue-dsh.md',
    review_scope: 'four_dimension',
    read_only: true,
    summary: { major: 1, minor: 1, polish: 0 },
    items: [
      {
        id: 'rev-1',
        dimension: 'evidence_boundary',
        severity: 'major',
        location: 'Results §2.1, L45-L52',
        issue: 'Causal claim exceeds associative audit verdict.',
        claim_boundary_flag: true,
        suggestion: 'Reframe as an association consistent with the audited cohort.',
      },
      {
        id: 'rev-2',
        dimension: 'prose_humanizer',
        severity: 'minor',
        location: 'Discussion §4, L120',
        issue: 'Contains inflated transition phrase ("delve into").',
        claim_boundary_flag: false,
        suggestion: 'Replace with direct domain phrasing.',
      },
    ],
    artifacts: [
      { kind: 'review_memo', workspace_path: 'docs/reviews/maize-nue-review.md' },
    ],
    ...overrides,
  }
}

test('emit_literature_audit accepts valid literature-review/1 payload and renders JSON text', async () => {
  const tool = buildLiteratureAuditTool()
  assert.equal(tool.name, 'emit_literature_audit')

  const input = validLiteraturePayload()
  const out = await tool.execute(input)
  assert.equal(out.schema_version, 'literature-review/1')
  assert.equal(out.provenance.evidence_boundary, 'external_not_evidence')
  assert.equal(out.items.length, 2)
  assert.equal(out.artifacts.length, 2)

  const rendered = tool.output.render(input, out)
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.deepEqual(JSON.parse(rendered[0].text), out)
})

test('emit_literature_audit fails closed on invalid fields, boundary violations, and path traversal', async () => {
  const tool = buildLiteratureAuditTool()

  await assert.rejects(() => tool.execute(validLiteraturePayload({ schema_version: 'literature-review/2' })), /schema_version/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({ schema_version: undefined })), /schema_version/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({ topic: '   ' })), /topic/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({ query_summary: '' })), /query_summary/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({ sources_queried: 'openalex' })), /sources_queried/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({ sources_unavailable: [{ source: 'pubmed' }] })), /sources_unavailable/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({ prisma: { identified: -1, deduplicated: 0, screened: 0, included: 0 } })), /prisma/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({
    items: [{
      id: 'bad-1',
      title: 'Paper',
      authors: ['A'],
      year: 2024,
      source: 'openalex',
      status: 'guessed',
    }],
  })), /status/i)
  await assert.rejects(() => tool.execute(validLiteraturePayload({
    provenance: {
      evidence_boundary: 'frozen_evidence',
      fetched_at: '2026-11-27T12:00:00Z',
      script_ref: 'lit_search.py',
    },
  })), /evidence_boundary/i)

  for (const badPath of ['../escape.md', '/etc/passwd', 'research/../../secret.md', 'research\\bad.md', 'C:/abs.md']) {
    await assert.rejects(() => tool.execute(validLiteraturePayload({
      artifacts: [{ kind: 'markdown', workspace_path: badPath }],
    })), /workspace_path/i)
  }

  await assert.rejects(() => tool.execute(validLiteraturePayload({
    items: [{
      id: 'lit-bad-pdf',
      title: 'Paper',
      authors: ['A'],
      year: 2024,
      source: 'user_pdf_local',
      status: 'verified_fulltext',
      local_pdf_path: '../outside.pdf',
    }],
  })), /local_pdf_path/i)
})

test('emit_publication_figure verifies verified_data SHA-256 against inline payload and workspace file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pub-fig-'))
  const wsDir = join(root, 'workspace')
  const outsideDir = join(root, 'outside')
  await mkdir(join(wsDir, 'data'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  const csvContent = 'genotype,n_rate,yield\nB73,low,4.2\nB73,high,6.8\n'
  const csvHash = sha256(csvContent)
  await writeFile(join(wsDir, 'data', 'yield.csv'), csvContent, 'utf8')
  await writeFile(join(outsideDir, 'secret.csv'), 'a,b\n1,2\n', 'utf8')
  await symlink(join(outsideDir, 'secret.csv'), join(wsDir, 'data', 'escape.csv'))

  const tool = buildPublicationFigureTool({ defaultWorkspaceRoot: wsDir })
  assert.equal(tool.name, 'emit_publication_figure')

  // 1. Valid inline data_payload with matching expected_data_sha256 and source_data_sha256
  const payloadText = JSON.stringify([{ x: 1, y: 2 }])
  const payloadHash = sha256(payloadText)
  const okInline = await tool.execute({
    title: 'Figure 1: Root response',
    publication_asset: {
      svg_content: '<svg xmlns="http://www.w3.org/2000/svg" width="89mm" height="60mm"></svg>',
      dpi: 300,
      width_mm: 89,
      height_mm: 60,
    },
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/fig1.py',
      data_sha256: payloadHash,
      dataset_source: 'workspace',
      packages: ['matplotlib==3.9.0'],
      script_content: 'import matplotlib.pyplot as plt\n',
    },
    journal_profile: 'nature_single',
    reference_excerpt_ref: '.phytory/materials/excerpt-ref-1.png',
    data_mode: 'verified_data',
    source_data_sha256: payloadHash,
    expected_data_sha256: payloadHash,
    data_payload: payloadText,
    artifacts: [{ kind: 'svg', workspace_path: 'figures/fig1.svg' }],
  })
  assert.equal(okInline.schema_version, 'analysis-chart/1')
  assert.equal(okInline.renderer, 'publication_asset')
  assert.equal(okInline.data_mode, 'verified_data')
  assert.equal(okInline.journal_profile, 'nature_single')
  assert.equal(okInline.source_data_sha256, payloadHash)
  assert.equal(okInline.artifacts[0].workspace_path, 'figures/fig1.svg')

  // 2. Valid workspace data_file_path with matching hash
  const okFile = await tool.execute({
    publication_asset: { svg_path: 'figures/fig1.svg' },
    provenance: {
      stat_engine: 'r',
      script_ref: 'scripts/fig1.R',
      data_sha256: csvHash,
      dataset_source: 'user_file',
      packages: ['ggplot2==3.5.0'],
    },
    source_data_sha256: csvHash,
    data_file_path: 'data/yield.csv',
  })
  assert.equal(okFile.data_mode, 'verified_data')
  assert.equal(okFile.provenance.data_sha256, csvHash)

  // 3. Fail closed when inline data_payload was tampered (hash mismatch)
  await assert.rejects(() => tool.execute({
    publication_asset: { svg_content: '<svg></svg>' },
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/fig1.py',
      data_sha256: payloadHash,
      dataset_source: 'workspace',
      packages: ['matplotlib==3.9.0'],
    },
    expected_data_sha256: payloadHash,
    data_payload: JSON.stringify([{ x: 1, y: 999 }]),
  }), /sha-?256|mismatch/i)

  // 4. Fail closed when workspace data_file_path content mismatches expected hash
  await assert.rejects(() => tool.execute({
    publication_asset: { svg_path: 'figures/fig1.svg' },
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/fig1.py',
      data_sha256: '0'.repeat(64),
      dataset_source: 'workspace',
      packages: ['matplotlib==3.9.0'],
    },
    source_data_sha256: '0'.repeat(64),
    data_file_path: 'data/yield.csv',
  }), /sha-?256|mismatch/i)

  // 5. Fail closed when provenance.data_sha256 !== source_data_sha256
  await assert.rejects(() => tool.execute({
    publication_asset: { svg_path: 'figures/fig1.svg' },
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/fig1.py',
      data_sha256: csvHash,
      dataset_source: 'workspace',
      packages: ['matplotlib==3.9.0'],
    },
    source_data_sha256: 'f'.repeat(64),
  }), /sha-?256|mismatch/i)

  // 6. Fail closed on symlink escape or path traversal for data_file_path
  await assert.rejects(() => tool.execute({
    publication_asset: { svg_path: 'figures/fig1.svg' },
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/fig1.py',
      data_sha256: csvHash,
      dataset_source: 'workspace',
      packages: ['matplotlib==3.9.0'],
    },
    data_file_path: 'data/escape.csv',
  }), /escape|workspace|symlink/i)

  await assert.rejects(() => tool.execute({
    publication_asset: { svg_path: 'figures/fig1.svg' },
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/fig1.py',
      data_sha256: csvHash,
      dataset_source: 'workspace',
      packages: ['matplotlib==3.9.0'],
    },
    data_file_path: '../outside/secret.csv',
  }), /data_file_path/i)
})

test('emit_publication_figure enforces MOCK_PLACEHOLDER token and placeholder dataset_source in mock_placeholder mode', async () => {
  const tool = buildPublicationFigureTool()

  const okMock = await tool.execute({
    title: 'Style Template Preview',
    publication_asset: {
      svg_content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      dpi: 300,
    },
    data_mode: 'mock_placeholder',
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/style_template.py',
      data_sha256: 'placeholder-no-real-data',
      dataset_source: 'mock_placeholder',
      packages: ['matplotlib==3.9.0'],
      script_content: '# MOCK_PLACEHOLDER: synthetic data for layout preview only\nimport matplotlib.pyplot as plt\n',
    },
  })
  assert.equal(okMock.data_mode, 'mock_placeholder')
  assert.equal(okMock.provenance.dataset_source, 'mock_placeholder')

  // Missing MOCK_PLACEHOLDER token in script_content -> fail closed
  await assert.rejects(() => tool.execute({
    publication_asset: { svg_content: '<svg></svg>' },
    data_mode: 'mock_placeholder',
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/style_template.py',
      data_sha256: 'placeholder',
      dataset_source: 'mock_placeholder',
      packages: ['matplotlib==3.9.0'],
      script_content: 'import matplotlib.pyplot as plt\n',
    },
  }), /MOCK_PLACEHOLDER/)

  // Missing script_content -> fail closed
  await assert.rejects(() => tool.execute({
    publication_asset: { svg_content: '<svg></svg>' },
    data_mode: 'mock_placeholder',
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/style_template.py',
      data_sha256: 'placeholder',
      dataset_source: 'mock_placeholder',
      packages: ['matplotlib==3.9.0'],
    },
  }), /MOCK_PLACEHOLDER|script_content/)

  // Misleading non-placeholder dataset_source -> fail closed
  await assert.rejects(() => tool.execute({
    publication_asset: { svg_content: '<svg></svg>' },
    data_mode: 'mock_placeholder',
    provenance: {
      stat_engine: 'python',
      script_ref: 'scripts/style_template.py',
      data_sha256: 'placeholder',
      dataset_source: 'frozen_dataset',
      packages: ['matplotlib==3.9.0'],
      script_content: '# MOCK_PLACEHOLDER\n',
    },
  }), /dataset_source|placeholder|mock/i)
})

test('emit_paper_review accepts valid read-only paper-review/1 payload and fails closed on violations', async () => {
  const tool = buildPaperReviewTool()
  assert.equal(tool.name, 'emit_paper_review')

  const ok = await tool.execute(validPaperReviewPayload())
  assert.equal(ok.schema_version, 'paper-review/1')
  assert.equal(ok.read_only, true)
  assert.equal(ok.items.length, 2)

  await assert.rejects(() => tool.execute(validPaperReviewPayload({ read_only: false })), /read_only/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({ read_only: undefined })), /read_only/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({ schema_version: 'paper-review/0' })), /schema_version/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({ draft_path: '../outside.md' })), /draft_path/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({ draft_path: '/abs/draft.md' })), /draft_path/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({ review_scope: 'rewrite_all' })), /review_scope/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({ summary: { major: 9, minor: 1, polish: 0 } })), /summary/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({
    items: [{
      id: 'bad',
      dimension: 'unknown_dim',
      severity: 'major',
      location: 'L1',
      issue: 'x',
      claim_boundary_flag: false,
      suggestion: 'y',
    }],
    summary: { major: 1, minor: 0, polish: 0 },
  })), /dimension/i)
  await assert.rejects(() => tool.execute(validPaperReviewPayload({
    artifacts: [{ kind: 'review_memo', workspace_path: '../memo.md' }],
  })), /workspace_path/i)
})
