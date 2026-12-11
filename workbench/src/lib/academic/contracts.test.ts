import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LITERATURE_AUDIT_SCHEMA_VERSION,
  PAPER_REVIEW_SCHEMA_VERSION,
  compileSelectedLiteraturePrompt,
  extractAcademicCardsFromTurn,
  filterStandaloneAcademicArtifacts,
  validateLiteratureAudit,
  validateLiteratureSelectionForTarget,
  validatePaperReview,
  type LiteratureAuditPayload,
  type PaperReviewPayload,
} from './contracts.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import type { SessionTurn } from '../session-turns.ts';

function sampleLiteratureAudit(overrides: Partial<LiteratureAuditPayload> = {}): LiteratureAuditPayload {
  return {
    schema_version: LITERATURE_AUDIT_SCHEMA_VERSION,
    topic: 'Maize nitrogen uptake transporter NRT1.1B',
    query_summary: 'maize AND nitrogen AND NRT1 (2020-2026)',
    sources_queried: ['openalex', 'crossref', 'europe_pmc', 'pubmed', 'arxiv'],
    sources_unavailable: [{ source: 'pubmed', reason: 'HTTP 429 rate limited' }],
    prisma: { identified: 42, deduplicated: 30, screened: 12, included: 4 },
    items: [
      {
        id: 'lit-1',
        title: 'Nitrate transporter ZmNRT1.1B improves nitrogen use efficiency',
        authors: ['Zhang W', 'Li M'],
        year: 2024,
        venue: 'Nature Plants',
        doi: '10.1038/s41477-024-00001-x',
        url: 'https://doi.org/10.1038/s41477-024-00001-x',
        source: 'user_pdf_local',
        status: 'verified_fulltext',
        abstract_snippet: 'Full-text confirmed field nitrogen uptake gain of 18% under low-N.',
        local_pdf_path: 'papers/zhang 2024 zmnrt1.pdf',
      },
      {
        id: 'lit-2',
        title: 'Root architectural plasticity under low nitrogen availability',
        authors: ['Chen Q'],
        year: 2023,
        venue: 'Plant Physiology',
        doi: '10.1093/plphys/kiad002',
        source: 'openalex',
        status: 'abstract_only',
        abstract_snippet: 'Summary of lateral root angle changes under nitrogen starvation.',
      },
      {
        id: 'lit-3',
        title: 'Retracted study on putative maize nitrogen fixer',
        authors: ['Doe J'],
        year: 2022,
        venue: 'Journal of Example Science',
        doi: '10.1000/retracted-003',
        source: 'crossref',
        status: 'retracted',
        retraction_note: 'Retracted 2024-05 due to image duplication.',
        abstract_snippet: 'Original claim subsequently retracted.',
      },
      {
        id: 'lit-4',
        title: 'Unverified preprint mention without DOI resolution',
        authors: ['Unknown A'],
        year: null,
        source: 'arxiv',
        status: 'unverified',
        abstract_snippet: 'Metadata not yet verified against Crossref.',
      },
    ],
    artifacts: [
      { kind: 'markdown', workspace_path: 'lit-reviews/nrt1/review.md' },
      { kind: 'bibtex', workspace_path: 'lit-reviews/nrt1/references.bib' },
    ],
    provenance: {
      evidence_boundary: 'external_not_evidence',
      fetched_at: '2026-11-27T12:00:00Z',
      script_ref: '.dsh/skills/lit-review/scripts/lit_search.py',
    },
    ...overrides,
  };
}

function samplePaperReview(overrides: Partial<PaperReviewPayload> = {}): PaperReviewPayload {
  return {
    schema_version: PAPER_REVIEW_SCHEMA_VERSION,
    draft_path: 'drafts/maize-n-draft.md',
    audit_source_path: 'research/paper-audits/maize-n-dsh.md',
    review_scope: 'four_dimension',
    read_only: true,
    summary: { major: 1, minor: 1, polish: 0 },
    items: [
      {
        id: 'rev-1',
        dimension: 'evidence_boundary',
        severity: 'major',
        location: 'Results §2.1, L42-48',
        issue: 'Causal claim exceeds correlational cohort_summary evidence level.',
        claim_boundary_flag: true,
        suggestion: 'Downgrade to association language and cite audit verdict.',
      },
      {
        id: 'rev-2',
        dimension: 'prose_humanizer',
        severity: 'minor',
        location: 'Discussion §4.2, L110',
        issue: 'Overused AI transition phrase.',
        claim_boundary_flag: false,
        suggestion: 'Replace with direct contrast sentence.',
      },
    ],
    artifacts: [
      { kind: 'review_memo', workspace_path: 'drafts/maize-n-review-memo.md' },
    ],
    ...overrides,
  };
}

test('validateLiteratureAudit accepts valid literature-review/1 payload and fails closed on invalid boundary or schema', () => {
  const valid = validateLiteratureAudit(sampleLiteratureAudit());
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.schema_version, 'literature-review/1');
    assert.equal(valid.value.items.length, 4);
    assert.equal(valid.value.provenance.evidence_boundary, 'external_not_evidence');
  }

  const badBoundary = validateLiteratureAudit({
    ...sampleLiteratureAudit(),
    provenance: {
      evidence_boundary: 'frozen_evidence',
      fetched_at: '2026-11-27T12:00:00Z',
      script_ref: '.dsh/skills/lit-review/scripts/lit_search.py',
    },
  });
  assert.equal(badBoundary.ok, false);
  if (!badBoundary.ok) {
    assert.ok(badBoundary.errors.some(msg => /evidence_boundary/i.test(msg)));
  }

  const badPath = validateLiteratureAudit(sampleLiteratureAudit({
    artifacts: [{ kind: 'markdown', workspace_path: '../escape.md' }],
  }));
  assert.equal(badPath.ok, false);

  const freeMarkdown = validateLiteratureAudit('# Literature Review\n- Paper 1 (2024)');
  assert.equal(freeMarkdown.ok, false);
});

test('validatePaperReview validates paper-review/1 and rejects read_only=false or mismatched summary counts', () => {
  const valid = validatePaperReview(samplePaperReview());
  assert.equal(valid.ok, true);

  const mutable = validatePaperReview({ ...samplePaperReview(), read_only: false });
  assert.equal(mutable.ok, false);

  const badSummary = validatePaperReview(samplePaperReview({ summary: { major: 2, minor: 0, polish: 0 } }));
  assert.equal(badSummary.ok, false);
  if (!badSummary.ok) {
    assert.ok(badSummary.errors.some(msg => /summary/i.test(msg)));
  }
});

test('extractAcademicCardsFromTurn extracts structured tool payloads, preserves malformed tool results fail-closed, aggregates artifacts, and ignores prose Markdown', () => {
  const audit = sampleLiteratureAudit();
  const review = samplePaperReview();
  const malformedAudit = { schema_version: 'literature-review/1', topic: 'Broken' };

  const turn: SessionTurn = {
    index: 0,
    turn: 1,
    question: '/lit-review maize nitrogen',
    response: '```json\n{"schema_version":"literature-review/1","topic":"Prose injection"}\n```',
    itemIds: ['u1', 'a1'],
    tools: [
      {
        name: 'emit_literature_audit',
        call: '{}',
        result: JSON.stringify(audit),
        resultMessage: { isError: false },
      },
      {
        name: 'emit_literature_audit',
        call: '{}',
        result: JSON.stringify(malformedAudit),
        resultMessage: { isError: false },
      },
      {
        name: 'emit_literature_audit',
        call: '{}',
        result: JSON.stringify({ error: 'tool failed' }),
        resultMessage: { isError: true },
      },
      {
        name: 'emit_paper_review',
        call: '{}',
        result: JSON.stringify(review),
        resultMessage: { isError: false },
      },
      {
        name: 'emit_publication_figure',
        call: '{}',
        result: JSON.stringify({
          schema_version: 'analysis-chart/1',
          renderer: 'publication_asset',
          publication_asset: { svg_path: 'figures/fig1.svg' },
          provenance: {
            stat_engine: 'python',
            script_ref: 'figures/fig1.py',
            data_sha256: 'abc123',
            dataset_source: 'workspace',
            packages: ['matplotlib'],
          },
          artifacts: [
            { kind: 'svg', workspace_path: 'figures/fig1.svg' },
            { kind: 'markdown', workspace_path: 'lit-reviews/nrt1/review.md' },
          ],
        }),
        resultMessage: { isError: false },
      },
    ],
  };

  const extracted = extractAcademicCardsFromTurn(turn);
  assert.equal(extracted.literatureAudits.length, 2);
  assert.equal(extracted.paperReviews.length, 1);
  // Deduplicated across audit + review + publication figure
  assert.deepEqual(
    extracted.academicArtifacts.map(a => a.workspace_path),
    [
      'lit-reviews/nrt1/review.md',
      'lit-reviews/nrt1/references.bib',
      'drafts/maize-n-review-memo.md',
      'figures/fig1.svg',
    ],
  );
  // Prose JSON block was never extracted
  assert.ok(!extracted.literatureAudits.some(item => item.topic === 'Prose injection'));
});

test('validateLiteratureSelectionForTarget enforces retracted second confirmation and blocks unverified from /paper-draft', () => {
  const payload = sampleLiteratureAudit();

  // Retracted without confirmation is rejected
  const unconfirmedRetracted = validateLiteratureSelectionForTarget(payload, ['lit-1', 'lit-3'], []);
  assert.equal(unconfirmedRetracted.ok, false);
  assert.deepEqual(unconfirmedRetracted.unconfirmedRetractedIds, ['lit-3']);
  assert.deepEqual(unconfirmedRetracted.acceptedItems.map(i => i.id), ['lit-1']);

  // Retracted with confirmation is allowed
  const confirmedRetracted = validateLiteratureSelectionForTarget(payload, ['lit-1', 'lit-3'], ['lit-3'], '/paper-draft');
  assert.equal(confirmedRetracted.ok, true);
  assert.equal(confirmedRetracted.blockedForDraft, false);
  assert.deepEqual(confirmedRetracted.acceptedItems.map(i => i.id), ['lit-1', 'lit-3']);

  // Unverified blocks /paper-draft
  const unverifiedDraft = validateLiteratureSelectionForTarget(payload, ['lit-1', 'lit-4'], [], '/paper-draft');
  assert.equal(unverifiedDraft.ok, false);
  assert.equal(unverifiedDraft.hasUnverified, true);
  assert.equal(unverifiedDraft.blockedForDraft, true);
  assert.match(unverifiedDraft.reason ?? '', /unverified|未核验|paper-draft/i);

  // Unverified is allowed for verification follow-up (/lit-review)
  const unverifiedFollowup = validateLiteratureSelectionForTarget(payload, ['lit-4'], [], '/lit-review');
  assert.equal(unverifiedFollowup.ok, true);
  assert.equal(unverifiedFollowup.blockedForDraft, true);
});

test('compileSelectedLiteraturePrompt emits boundary header, @path mentions, and mandatory tiered risk tags', () => {
  const payload = sampleLiteratureAudit();

  const prompt = compileSelectedLiteraturePrompt(payload, ['lit-1', 'lit-2', 'lit-3'], ['lit-3']);
  assert.match(prompt, /外部文献参考 · 非冻结证据库记录/);
  assert.match(prompt, /@"papers\/zhang 2024 zmnrt1\.pdf"/);
  assert.match(prompt, /10\.1038\/s41477-024-00001-x/);
  assert.match(prompt, /\[ABSTRACT_ONLY — 仅限主题综述，不得引用具体实验数值或方法细节\]/);
  assert.match(prompt, /\[RETRACTED — 禁止作为正面支持引文\]/);
  assert.match(prompt, /Retracted 2024-05/);

  // Retracted without confirmation throws fail-closed
  assert.throws(() => compileSelectedLiteraturePrompt(payload, ['lit-3'], []));

  // Unverified defaults to /lit-review follow-up and refuses /paper-draft
  const verifyPrompt = compileSelectedLiteraturePrompt(payload, ['lit-1', 'lit-4'], []);
  assert.match(verifyPrompt, /^\/lit-review 补核验以下未核实文献：/);
  assert.match(verifyPrompt, /\[UNVERIFIED — 仅限派生补核验分支，禁止直通写作\]/);

  assert.throws(() => compileSelectedLiteraturePrompt(payload, ['lit-4'], [], { targetSkill: '/paper-draft' }));
});

test('decodeGraph / encodeGraph preserves academic card payloads and user selection state losslessly without calling /api/human-records', () => {
  const audit = sampleLiteratureAudit();
  const review = samplePaperReview();
  const litState = { '0:Maize nitrogen uptake transporter NRT1.1B': { selectedIds: ['lit-1', 'lit-3'], retractedConfirmedIds: ['lit-3'] } };
  const reviewState = { '0:drafts/maize-n-draft.md': { 'rev-1': { decision: 'partial', note: '降级为相关性表述' } } };
  const invariance = { checked_at: '2026-11-27T13:00:00Z', changed: false, diffs: [] };
  const revisionBaseline = {
    beforeText: 'Draft text with n = 48 and 18.5%.',
    draftPath: 'drafts/maize-n-draft.md',
    auditText: 'verdict: inconclusive',
    reviewNodeId: 'node-review-1',
  };

  const rawEnvelope = {
    version: 1,
    state: {
      nodes: [
        {
          id: 'node-academic-1',
          position: { x: 120, y: 160 },
          data: {
            question: '/lit-review maize nitrogen',
            response: '已完成文献检索与核验。',
            literatureAudits: [audit],
            literatureAuditState: litState,
            paperReviews: [review],
            paperReviewState: reviewState,
            revisionInvarianceCheck: invariance,
            forceFork: true,
            revisionBaseline,
            academicArtifacts: [
              { kind: 'markdown', workspace_path: 'lit-reviews/nrt1/review.md' },
            ],
            unknownPreserve: { tag: 'keep-me' },
          },
        },
        {
          id: 'node-legacy-1',
          position: { x: 580, y: 160 },
          data: {
            question: '旧画布普通节点',
            response: '无学术字段',
          },
        },
      ],
      edges: [],
    },
  };

  const decoded = decodeGraph(rawEnvelope);
  assert.ok(decoded);
  const academicNode = decoded.nodes.find(n => n.id === 'node-academic-1');
  const legacyNode = decoded.nodes.find(n => n.id === 'node-legacy-1');
  assert.ok(academicNode);
  assert.ok(legacyNode);
  assert.deepEqual(academicNode.data.literatureAudits, [audit]);
  assert.deepEqual(academicNode.data.literatureAuditState, litState);
  assert.deepEqual(academicNode.data.paperReviews, [review]);
  assert.deepEqual(academicNode.data.paperReviewState, reviewState);
  assert.deepEqual(academicNode.data.revisionInvarianceCheck, invariance);
  assert.equal(academicNode.data.forceFork, true);
  assert.deepEqual(academicNode.data.revisionBaseline, revisionBaseline);
  assert.equal(legacyNode.data.literatureAudits, undefined);
  assert.equal(legacyNode.data.literatureAuditState, undefined);
  assert.equal(legacyNode.data.paperReviews, undefined);
  assert.equal(legacyNode.data.paperReviewState, undefined);
  assert.equal(legacyNode.data.revisionInvarianceCheck, undefined);
  assert.equal(legacyNode.data.forceFork, undefined);
  assert.equal(legacyNode.data.revisionBaseline, undefined);

  const reencoded = encodeGraph({ nodes: decoded.nodes, edges: decoded.edges }, decoded) as {
    state: { nodes: Array<{ id: string; data: Record<string, unknown> }> };
  };
  const savedNode = reencoded.state.nodes.find(n => n.id === 'node-academic-1');
  assert.ok(savedNode);
  assert.deepEqual(savedNode.data.unknownPreserve, { tag: 'keep-me' });
  assert.deepEqual(savedNode.data.literatureAudits, [audit]);
  assert.deepEqual(savedNode.data.literatureAuditState, litState);
  assert.deepEqual(savedNode.data.paperReviews, [review]);
  assert.deepEqual(savedNode.data.paperReviewState, reviewState);
  assert.deepEqual(savedNode.data.revisionInvarianceCheck, invariance);
  assert.equal(savedNode.data.forceFork, true);
  assert.deepEqual(savedNode.data.revisionBaseline, revisionBaseline);

  const reloaded = decodeGraph(reencoded);
  assert.ok(reloaded);
  assert.deepEqual(reloaded.nodes.find(n => n.id === 'node-academic-1')?.data.literatureAuditState, litState);
  assert.deepEqual(reloaded.nodes.find(n => n.id === 'node-academic-1')?.data.paperReviewState, reviewState);
  assert.equal(reloaded.nodes.find(n => n.id === 'node-academic-1')?.data.forceFork, true);
  assert.deepEqual(reloaded.nodes.find(n => n.id === 'node-academic-1')?.data.revisionBaseline, revisionBaseline);
});

test('extractAcademicCardsFromTurn extracts /paper-draft markdown file-write calls and explicit [artifact: kind | path] markers while rejecting unsafe paths', () => {
  const turn: SessionTurn = {
    index: 0,
    turn: 1,
    question: '/paper-draft 基于上游审计起草玉米低氮初稿',
    response: [
      '已完成内部草稿与去 AI 腔版本。',
      '[artifact: draft | drafts/maize-n-draft.md]',
      '[artifact: humanized_draft | drafts/maize-n-draft.humanized.md]',
      '[artifact: bibtex | drafts/maize-n.bib]',
      '[artifact: markdown | ../outside-escape.md]',
      '[artifact: markdown | /abs/escape.md]',
    ].join('\n'),
    itemIds: ['u-draft', 'a-draft'],
    tools: [
      {
        name: 'write_file',
        call: JSON.stringify({ path: 'drafts/maize-n-draft.md', content: '# Draft' }),
        result: 'ok',
        resultMessage: { isError: false },
      },
      {
        name: 'edit_file',
        call: JSON.stringify({ file_path: 'drafts/maize-n-draft.humanized.md' }),
        result: 'ok',
        resultMessage: { isError: false },
      },
      {
        name: 'create_file',
        call: JSON.stringify({ path: 'drafts/ignore.py' }),
        result: 'ok',
        resultMessage: { isError: false },
      },
      {
        name: 'write_file',
        call: JSON.stringify({ path: '../../escape.md' }),
        result: 'ok',
        resultMessage: { isError: false },
      },
      {
        name: 'write_file',
        call: JSON.stringify({ path: 'drafts/failed-write.md' }),
        result: 'error',
        resultMessage: { isError: true },
      },
    ],
  };

  const extracted = extractAcademicCardsFromTurn(turn);
  assert.deepEqual(
    extracted.academicArtifacts,
    [
      { kind: 'markdown', workspace_path: 'drafts/maize-n-draft.md' },
      { kind: 'humanized_draft', workspace_path: 'drafts/maize-n-draft.humanized.md' },
      { kind: 'bibtex', workspace_path: 'drafts/maize-n.bib' },
    ],
  );
});

test('filterStandaloneAcademicArtifacts hides artifact paths already owned by literatureAudits, paperReviews, or analysisCharts', () => {
  const audit = sampleLiteratureAudit();
  const review = samplePaperReview();
  const filtered = filterStandaloneAcademicArtifacts({
    academicArtifacts: [
      { kind: 'markdown', workspace_path: 'lit-reviews/nrt1/review.md' },
      { kind: 'review_memo', workspace_path: 'drafts/maize-n-review-memo.md' },
      { kind: 'svg', workspace_path: 'figures/fig1.svg' },
      { kind: 'markdown', workspace_path: 'drafts/maize-n-draft.md' },
    ],
    literatureAudits: [audit],
    paperReviews: [review],
    analysisCharts: [
      {
        schema_version: 'analysis-chart/1',
        renderer: 'publication_asset',
        artifacts: [{ kind: 'svg', workspace_path: 'figures/fig1.svg' }],
      },
    ],
  });

  assert.deepEqual(filtered, [
    { kind: 'markdown', workspace_path: 'drafts/maize-n-draft.md' },
  ]);
});

test('LiteratureAuditPayloadSchema and PaperReviewPayloadSchema stay strictly aligned with shared pure-ESM protocol validators', async () => {
  const { validateLiteratureAuditPayload, validatePaperReviewPayload } = await import('../../../../packages/workbench-protocols/src/academic-artifact-contract.mjs');
  const lit = sampleLiteratureAudit();
  const rev = samplePaperReview();
  assert.deepEqual(validateLiteratureAudit(lit), validateLiteratureAuditPayload(lit));
  assert.deepEqual(validatePaperReview(rev), validatePaperReviewPayload(rev));

  const badLit = { ...lit, unexpectedKey: true };
  assert.equal(validateLiteratureAudit(badLit).ok, false);
  assert.equal(validateLiteratureAuditPayload(badLit).ok, false);

  const badRev = { ...rev, unexpectedKey: true };
  assert.equal(validatePaperReview(badRev).ok, false);
  assert.equal(validatePaperReviewPayload(badRev).ok, false);
});
