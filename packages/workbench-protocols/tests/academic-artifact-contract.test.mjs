import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CITATION_AUDIT_STATUSES,
  LITERATURE_ARTIFACT_KINDS,
  LITERATURE_AUDIT_SCHEMA_VERSION,
  LITERATURE_EVIDENCE_BOUNDARY,
  MAX_ACADEMIC_WORKSPACE_PATH_LENGTH,
  PAPER_REVIEW_ARTIFACT_KINDS,
  PAPER_REVIEW_SCHEMA_VERSION,
  REVIEW_DECISION_STATES,
  REVIEW_DIMENSIONS,
  REVIEW_SCOPES,
  REVIEW_SEVERITIES,
  isSafeRelativeWorkspacePath,
  validateLiteratureAuditPayload,
  validatePaperReviewPayload,
  validateSafeRelativeWorkspacePath,
} from '../src/academic-artifact-contract.mjs';

function validLiteratureAudit(overrides = {}) {
  return {
    schema_version: LITERATURE_AUDIT_SCHEMA_VERSION,
    topic: 'Longitudinal cohort calibration methods',
    query_summary: 'OpenAlex + Crossref 2020-2026 calibration',
    sources_queried: ['openalex', 'crossref'],
    sources_unavailable: [{ source: 'pubmed', reason: 'HTTP 429 rate limited' }],
    prisma: { identified: 40, deduplicated: 28, screened: 12, included: 2 },
    items: [
      {
        id: 'lit-1',
        title: 'Calibration curves in multi-center cohorts',
        authors: ['A. Researcher', 'B. Scientist'],
        year: 2024,
        venue: 'Journal of Applied Statistics',
        doi: '10.1000/example-001',
        url: 'https://doi.org/10.1000/example-001',
        source: 'openalex',
        status: 'verified_fulltext',
        abstract_snippet: 'Evaluates out-of-fold calibration stability.',
        local_pdf_path: 'papers/calibration-2024.pdf',
      },
      {
        id: 'lit-2',
        title: 'Retracted note on unverified metrics',
        authors: ['C. Author'],
        year: null,
        source: 'crossref',
        status: 'retracted',
        retraction_note: 'Retracted due to data integrity issues.',
      },
    ],
    artifacts: [
      { kind: 'markdown', workspace_path: 'research/reviews/calibration.md' },
      { kind: 'bibtex', workspace_path: 'research/reviews/calibration.bib' },
      { kind: 'json', workspace_path: 'research/reviews/calibration.json' },
    ],
    provenance: {
      evidence_boundary: LITERATURE_EVIDENCE_BOUNDARY,
      fetched_at: '2026-12-01T10:00:00Z',
      script_ref: '.dsh/skills/lit-review/scripts/lit_search.py',
    },
    ...overrides,
  };
}

function validPaperReview(overrides = {}) {
  return {
    schema_version: PAPER_REVIEW_SCHEMA_VERSION,
    draft_path: 'docs/manuscript-draft.md',
    audit_source_path: 'research/audits/cohort-audit.md',
    review_scope: 'four_dimension',
    read_only: true,
    summary: { major: 1, minor: 1, polish: 1 },
    items: [
      {
        id: 'rev-1',
        dimension: 'evidence_boundary',
        severity: 'major',
        location: 'Results §2.1, L40-L48',
        issue: 'Causal phrasing exceeds observational evidence.',
        claim_boundary_flag: true,
        suggestion: 'Reframe as observational association.',
      },
      {
        id: 'rev-2',
        dimension: 'methods_stats',
        severity: 'minor',
        location: 'Methods §1.3, L19',
        issue: 'Missing confidence interval reporting method.',
        claim_boundary_flag: false,
        suggestion: 'Specify bootstrap resample count.',
      },
      {
        id: 'rev-3',
        dimension: 'prose_humanizer',
        severity: 'polish',
        location: 'Discussion §4, L102',
        issue: 'Formulaic transition phrase.',
        claim_boundary_flag: false,
        suggestion: 'Use direct domain phrasing.',
      },
    ],
    artifacts: [
      { kind: 'review_memo', workspace_path: 'docs/reviews/manuscript-memo.md' },
    ],
    ...overrides,
  };
}

test('academic-artifact-contract constants match ADR 0038 schema', () => {
  assert.equal(LITERATURE_AUDIT_SCHEMA_VERSION, 'literature-review/1');
  assert.equal(PAPER_REVIEW_SCHEMA_VERSION, 'paper-review/1');
  assert.equal(LITERATURE_EVIDENCE_BOUNDARY, 'external_not_evidence');
  assert.deepEqual(CITATION_AUDIT_STATUSES, ['verified_fulltext', 'abstract_only', 'retracted', 'unverified']);
  assert.deepEqual(LITERATURE_ARTIFACT_KINDS, ['markdown', 'bibtex', 'json']);
  assert.deepEqual(REVIEW_DIMENSIONS, ['evidence_boundary', 'methods_stats', 'narrative_structure', 'prose_humanizer']);
  assert.deepEqual(REVIEW_SCOPES, ['four_dimension', 'evidence_boundary', 'methods_stats', 'narrative_structure', 'prose_humanizer']);
  assert.deepEqual(REVIEW_SEVERITIES, ['major', 'minor', 'polish']);
  assert.deepEqual(REVIEW_DECISION_STATES, ['pending', 'accept', 'partial', 'reject']);
  assert.deepEqual(PAPER_REVIEW_ARTIFACT_KINDS, ['review_memo']);
  assert.equal(MAX_ACADEMIC_WORKSPACE_PATH_LENGTH, 1024);
});

test('isSafeRelativeWorkspacePath & validateSafeRelativeWorkspacePath enforce POSIX relative path safety', () => {
  assert.equal(isSafeRelativeWorkspacePath('docs/draft.md'), true);
  assert.equal(isSafeRelativeWorkspacePath('papers/smith 2024.pdf'), true);
  assert.equal(validateSafeRelativeWorkspacePath('  docs/draft.md  ', 'draft_path').path, 'docs/draft.md');

  for (const bad of ['', '   ', '../escape.md', 'a/../../b.md', '/etc/passwd', 'a\\b.md', 'C:/win.md', 'a/./b.md', 'a//b.md', 'bad\npath.md', 'bad\0path.md', 'a'.repeat(1025)]) {
    assert.equal(isSafeRelativeWorkspacePath(bad), false, `Expected unsafe path rejected: ${JSON.stringify(bad)}`);
    assert.equal(validateSafeRelativeWorkspacePath(bad, 'workspace_path').ok, false);
  }
});

test('validateLiteratureAuditPayload accepts valid literature-review/1 and fails closed on violations', () => {
  const ok = validateLiteratureAuditPayload(validLiteratureAudit());
  assert.equal(ok.ok, true, ok.ok ? '' : ok.errors.join('; '));
  assert.equal(ok.value.items.length, 2);
  assert.equal(ok.value.items[1].year, null);
  assert.equal(ok.value.provenance.evidence_boundary, 'external_not_evidence');

  const badCases = [
    null,
    '# Free Markdown text',
    validLiteratureAudit({ schema_version: 'literature-review/2' }),
    validLiteratureAudit({ extraField: 123 }),
    validLiteratureAudit({ topic: '   ' }),
    validLiteratureAudit({ prisma: { identified: -1, deduplicated: 0, screened: 0, included: 0 } }),
    validLiteratureAudit({ prisma: { identified: 1.5, deduplicated: 0, screened: 0, included: 0 } }),
    validLiteratureAudit({
      provenance: { evidence_boundary: 'frozen_evidence', fetched_at: '2026-12-01', script_ref: 's.py' },
    }),
    validLiteratureAudit({
      items: [{ id: '1', title: 'T', authors: ['A'], year: 2024.5, source: 'openalex', status: 'verified_fulltext' }],
    }),
    validLiteratureAudit({
      items: [{ id: '1', title: 'T', authors: ['A'], year: 2024, source: 'openalex', status: 'guessed' }],
    }),
    validLiteratureAudit({
      items: [{ id: '1', title: 'T', authors: ['A'], year: 2024, source: 'openalex', status: 'verified_fulltext', local_pdf_path: '../secret.pdf' }],
    }),
    validLiteratureAudit({
      artifacts: [{ kind: 'markdown', workspace_path: '/etc/passwd' }],
    }),
    validLiteratureAudit({
      artifacts: [{ kind: 'docx', workspace_path: 'docs/out.docx' }],
    }),
    JSON.parse(`{"__proto__":{"polluted":true},"schema_version":"literature-review/1","topic":"x"}`),
  ];

  for (const bad of badCases) {
    const res = validateLiteratureAuditPayload(bad);
    assert.equal(res.ok, false, `Expected invalid literature-review/1 rejected: ${JSON.stringify(bad)?.slice(0, 120)}`);
    assert.ok(res.errors.length > 0);
  }
});

test('validatePaperReviewPayload enforces read_only, severity tally cross-check, paths, and strict keys', () => {
  const ok = validatePaperReviewPayload(validPaperReview());
  assert.equal(ok.ok, true, ok.ok ? '' : ok.errors.join('; '));
  assert.equal(ok.value.read_only, true);
  assert.equal(ok.value.items.length, 3);

  const badCases = [
    null,
    'Free markdown review',
    validPaperReview({ schema_version: 'paper-review/0' }),
    validPaperReview({ read_only: false }),
    validPaperReview({ read_only: undefined }),
    validPaperReview({ extraField: true }),
    validPaperReview({ draft_path: '../outside.md' }),
    validPaperReview({ audit_source_path: '/abs/audit.md' }),
    validPaperReview({ review_scope: 'rewrite_all' }),
    validPaperReview({ summary: { major: 9, minor: 1, polish: 1 } }),
    validPaperReview({
      items: [{ id: 'r1', dimension: 'unknown', severity: 'major', location: 'L1', issue: 'i', claim_boundary_flag: false, suggestion: 's' }],
      summary: { major: 1, minor: 0, polish: 0 },
    }),
    validPaperReview({
      items: [{ id: 'r1', dimension: 'methods_stats', severity: 'major', location: 'L1', issue: 'i', claim_boundary_flag: 'yes', suggestion: 's' }],
      summary: { major: 1, minor: 0, polish: 0 },
    }),
    validPaperReview({
      artifacts: [{ kind: 'other', workspace_path: 'docs/memo.md' }],
    }),
    validPaperReview({
      artifacts: [{ kind: 'review_memo', workspace_path: '..\\evil.md' }],
    }),
    JSON.parse(`{"__proto__":{"polluted":true},"schema_version":"paper-review/1"}`),
  ];

  for (const bad of badCases) {
    const res = validatePaperReviewPayload(bad);
    assert.equal(res.ok, false, `Expected invalid paper-review/1 rejected: ${JSON.stringify(bad)?.slice(0, 120)}`);
    assert.ok(res.errors.length > 0);
  }
});
