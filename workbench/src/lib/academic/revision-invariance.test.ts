import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareRevisionInvariance,
  compilePeerReviewRevisionPrompt,
  compilePerspectiveForkPrompt,
  paperReviewStateKey,
  parseRevisionInvarianceCheck,
  resolveRevisionBaseline,
} from './revision-invariance.ts';
import { PAPER_REVIEW_SCHEMA_VERSION, type PaperReviewPayload } from './contracts.ts';
import { decodeGraph } from '../model.ts';

function sampleReviewPayload(overrides: Partial<PaperReviewPayload> = {}): PaperReviewPayload {
  return {
    schema_version: PAPER_REVIEW_SCHEMA_VERSION,
    draft_path: 'docs/drafts/maize nitrogen draft.md',
    audit_source_path: 'research/paper-audits/maize-n.md',
    review_scope: 'four_dimension',
    read_only: true,
    summary: { major: 1, minor: 1, polish: 1 },
    items: [
      {
        id: 'rev-1',
        dimension: 'evidence_boundary',
        severity: 'major',
        location: 'Results §2.1, L42-48',
        issue: '将 cohort_summary 相关性表述为直接因果调控。',
        claim_boundary_flag: true,
        suggestion: '降级为与低氮响应显著相关，并引用审计边界。',
      },
      {
        id: 'rev-2',
        dimension: 'methods_stats',
        severity: 'minor',
        location: 'Methods §3.2, L88',
        issue: '未注明多重检验校正方法。',
        claim_boundary_flag: false,
        suggestion: '补充 Benjamini-Hochberg FDR 校正说明。',
      },
      {
        id: 'rev-3',
        dimension: 'prose_humanizer',
        severity: 'polish',
        location: 'Discussion §4.1, L115',
        issue: '存在样板强调语 It is worth noting that。',
        claim_boundary_flag: false,
        suggestion: '删去样板强调语，直接陈述主结果。',
      },
    ],
    artifacts: [
      { kind: 'review_memo', workspace_path: 'docs/drafts/maize-n-review-memo.md' },
    ],
    ...overrides,
  };
}

test('compareRevisionInvariance passes when prose is rewritten while all numbers, DOIs, and audit fields remain invariant', () => {
  const beforeText = [
    'It is worth noting that ZmNRT1.1B expression increased by 18.5% (n = 48, p < 0.01, 1.2e-5) across 3 field trials.',
    'See Zhang et al. (DOI: 10.1038/s41477-024-00001-x).',
    'verdict: supported',
    'claim_level: correlational',
    'export_tier: internal_draft',
  ].join('\n');

  const afterText = [
    'ZmNRT1.1B expression rose by 18.5% across 3 field trials (n=48; p<0.01; 1.2e-5), as reported in 10.1038/s41477-024-00001-x.',
    'verdict: supported | claim_level: correlational | export_tier: internal_draft',
  ].join('\n');

  const result = compareRevisionInvariance({
    beforeText,
    afterText,
    checkedAt: '2026-11-27T15:00:00Z',
  });

  assert.equal(result.ok, true);
  assert.equal(result.checkedAt, '2026-11-27T15:00:00Z');
  assert.deepEqual(result.changedNumbers, []);
  assert.deepEqual(result.changedDois, []);
  assert.deepEqual(result.changedAuditFields, []);
  assert.match(result.summary, /通过|无变动/);
});

test('compareRevisionInvariance flags modified, added, or removed numbers, p-values, sample sizes, and scientific notation', () => {
  const beforeText = 'Yield gain was 18.5% (n = 48, p < 0.01, effect = 1.2e-5, N = 120).';
  const afterText = 'Yield gain was 19.5% (n = 50, p < 0.05, effect = 1.2e-4, N = 120, extra 99).';

  const result = compareRevisionInvariance({ beforeText, afterText });

  assert.equal(result.ok, false);
  const tokens = new Map(result.changedNumbers.map(d => [d.token, d]));
  assert.deepEqual(tokens.get('18.5%'), { token: '18.5%', beforeCount: 1, afterCount: 0 });
  assert.deepEqual(tokens.get('19.5%'), { token: '19.5%', beforeCount: 0, afterCount: 1 });
  assert.deepEqual(tokens.get('n=48'), { token: 'n=48', beforeCount: 1, afterCount: 0 });
  assert.deepEqual(tokens.get('n=50'), { token: 'n=50', beforeCount: 0, afterCount: 1 });
  assert.deepEqual(tokens.get('p<0.01'), { token: 'p<0.01', beforeCount: 1, afterCount: 0 });
  assert.deepEqual(tokens.get('p<0.05'), { token: 'p<0.05', beforeCount: 0, afterCount: 1 });
  assert.deepEqual(tokens.get('1.2e-5'), { token: '1.2e-5', beforeCount: 1, afterCount: 0 });
  assert.deepEqual(tokens.get('1.2e-4'), { token: '1.2e-4', beforeCount: 0, afterCount: 1 });
  assert.deepEqual(tokens.get('99'), { token: '99', beforeCount: 0, afterCount: 1 });
  assert.equal(tokens.has('n=120'), false, 'unchanged sample size must not be flagged');
});

test('compareRevisionInvariance flags added or removed DOIs without double-reporting DOI digits as numeric diffs', () => {
  const beforeText = 'Supported by 10.1038/s41477-024-00001-x and 10.1093/plphys/kiad002.';
  const afterText = 'Supported by 10.1038/s41477-024-00001-x and 10.1126/science.abc9999.';

  const result = compareRevisionInvariance({ beforeText, afterText });

  assert.equal(result.ok, false);
  assert.deepEqual(result.changedDois, [
    { doi: '10.1093/plphys/kiad002', status: 'removed' },
    { doi: '10.1126/science.abc9999', status: 'added' },
  ]);
  assert.deepEqual(result.changedNumbers, []);
});

test('compareRevisionInvariance flags changes to verdict, claim_level, and export_tier against beforeText or auditText', () => {
  const beforeText = 'Draft summary: verdict: inconclusive; claim_level: associative; export_tier: internal_draft.';
  const afterText = 'Revised summary: verdict: supported; claim_level: causal; export_tier: manuscript_export.';
  const auditText = 'verdict: inconclusive\nclaim_level: associative\nexport_tier: internal_draft';

  const result = compareRevisionInvariance({ beforeText, afterText, auditText });

  assert.equal(result.ok, false);
  assert.deepEqual(result.changedAuditFields, [
    { field: 'verdict', before: 'inconclusive', after: 'supported' },
    { field: 'claim_level', before: 'associative', after: 'causal' },
    { field: 'export_tier', before: 'internal_draft', after: 'manuscript_export' },
  ]);

  // Also catches divergence from authoritative auditText even if beforeText omitted the field
  const auditOnlyDrift = compareRevisionInvariance({
    beforeText: 'Draft without explicit audit tags.',
    afterText: 'Draft claiming export_tier: manuscript_export.',
    auditText: 'export_tier: internal_draft',
  });
  assert.equal(auditOnlyDrift.ok, false);
  assert.deepEqual(auditOnlyDrift.changedAuditFields, [
    { field: 'export_tier', before: 'internal_draft', after: 'manuscript_export' },
  ]);
});

test('paperReviewStateKey produces deterministic index + draft_path key', () => {
  assert.equal(paperReviewStateKey({ draft_path: 'drafts/maize-n-draft.md' }, 0), '0:drafts/maize-n-draft.md');
  assert.equal(paperReviewStateKey({}, 2), '2:review');
});

test('compilePeerReviewRevisionPrompt rejects zero decisions and compiles accept/partial/reject decisions with mandatory table and invariance rules', () => {
  const payload = sampleReviewPayload();

  assert.throws(
    () => compilePeerReviewRevisionPrompt(payload, { 'rev-1': { decision: 'pending' } }),
    /至少.*决策|采纳/,
  );

  const prompt = compilePeerReviewRevisionPrompt(payload, {
    'rev-1': { decision: 'accept' },
    'rev-2': { decision: 'partial', note: '仅补充 FDR 名称，暂不重跑敏感性分析' },
    'rev-3': { decision: 'reject', note: '该句已由 PI 确认保留' },
  });

  assert.match(prompt, /@"docs\/drafts\/maize nitrogen draft\.md"/);
  assert.match(prompt, /@research\/paper-audits\/maize-n\.md/);
  assert.match(prompt, /rev-1/);
  assert.match(prompt, /采纳/);
  assert.match(prompt, /部分采纳/);
  assert.match(prompt, /仅补充 FDR 名称，暂不重跑敏感性分析/);
  assert.match(prompt, /驳回/);
  assert.match(prompt, /该句已由 PI 确认保留/);
  assert.match(prompt, /Reviewer Point → Exact Change → Evidence\/Citation/);
  assert.match(prompt, /数字.*DOI.*verdict.*claim_level/s);
});

test('compilePerspectiveForkPrompt targets a single read-only /paper-review dimension with @path mention', () => {
  const payload = sampleReviewPayload();
  const prompt = compilePerspectiveForkPrompt(payload, 'methods_stats');

  assert.match(prompt, /^\/paper-review\b/);
  assert.match(prompt, /methods_stats/);
  assert.match(prompt, /@"docs\/drafts\/maize nitrogen draft\.md"/);
  assert.match(prompt, /@research\/paper-audits\/maize-n\.md/);
  assert.match(prompt, /只读|read_only/);

  // Also supports minimal { draft_path } input from /paper-draft cards (US-34)
  const draftOnlyPrompt = compilePerspectiveForkPrompt({ draft_path: 'drafts/maize-v1.md' }, 'evidence_boundary');
  assert.match(draftOnlyPrompt, /^\/paper-review\b/);
  assert.match(draftOnlyPrompt, /evidence_boundary/);
  assert.match(draftOnlyPrompt, /@drafts\/maize-v1\.md/);
});

test('resolveRevisionBaseline resolves beforeText and auditText from upstream draft and audit nodes', () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'audit-1',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: 'audit',
          response: 'verdict: inconclusive\nclaim_level: associative\nexport_tier: internal_draft',
        },
      },
      {
        id: 'draft-1',
        position: { x: 400, y: 0 },
        data: {
          kind: 'thought',
          question: '/paper-draft',
          response: 'Draft text with 18.5% and n = 48 and 10.1038/s41477-024-00001-x.',
        },
      },
      {
        id: 'review-1',
        position: { x: 800, y: 0 },
        data: {
          kind: 'thought',
          question: '/paper-review',
          response: 'Review completed.',
        },
      },
    ],
    edges: [
      { id: 'e0', source: 'audit-1', target: 'draft-1', data: {} },
      { id: 'e1', source: 'draft-1', target: 'review-1', data: {} },
    ],
  })!;

  const baseline = resolveRevisionBaseline({
    reviewNodeId: 'review-1',
    payload: sampleReviewPayload(),
    nodes: graph.nodes,
    edges: graph.edges,
  });

  assert.ok(baseline);
  assert.equal(baseline.draftPath, 'docs/drafts/maize nitrogen draft.md');
  assert.equal(baseline.reviewNodeId, 'review-1');
  assert.match(baseline.beforeText, /18\.5%/);
  assert.match(baseline.auditText ?? '', /verdict: inconclusive/);
});

test('parseRevisionInvarianceCheck validates structured check objects and fails closed on malformed data', () => {
  const valid = compareRevisionInvariance({ beforeText: 'n = 10', afterText: 'n = 12' });
  const parsed = parseRevisionInvarianceCheck(valid);
  assert.ok(parsed);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.changedNumbers.length, 2);

  assert.equal(parseRevisionInvarianceCheck(null), null);
  assert.equal(parseRevisionInvarianceCheck({ ok: 'yes' }), null);
});
