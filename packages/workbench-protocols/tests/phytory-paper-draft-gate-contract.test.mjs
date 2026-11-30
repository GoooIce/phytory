import assert from 'node:assert/strict'
import test from 'node:test'
import {
  evaluatePaperDraftAcademicGate,
  PAPER_DRAFT_REDLINE_HEADER,
  validatePaperDraftDeliverables,
} from '../src/phytory-paper-draft-gate-contract.mjs'

test('claim-sensitive drafting requires authoritative evidence even with upstream context', () => {
  for (const upstreamSources of [[], [{ sourceId: 'notes', kind: 'thought', path: 'docs/notes.md' }]]) {
    const verdict = evaluatePaperDraftAcademicGate({ upstreamSources })
    assert.equal(verdict.allowed, false)
    assert.equal(verdict.code, 'MISSING_AUTHORITATIVE_EVIDENCE')
    assert.match(verdict.reason, /缺少权威证据源/)
    assert.equal(verdict.authoritativeEvidenceSources.length, 0)
    assert.equal(verdict.otherContextSources.length, upstreamSources.length)
  }
})

test('draft and humanized deliverables retain all academic checks', () => {
  // Deliverable validator enforces redline header, Non-Claims Table, and .humanized.md counterpart
  const weakDeliverable = validatePaperDraftDeliverables({
    draftMarkdown: '# Results\n\nSome text without redline or non-claims.',
    humanizedMarkdown: '',
  })
  assert.equal(weakDeliverable.ok, false)
  assert.ok(weakDeliverable.missingGates.includes('internal_draft_redline_header'))
  assert.ok(weakDeliverable.missingGates.includes('non_claims_table'))
  assert.ok(weakDeliverable.missingGates.includes('six_layer_academic_humanizer'))

  const compliantDeliverable = validatePaperDraftDeliverables({
    draftMarkdown: [
      PAPER_DRAFT_REDLINE_HEADER,
      '',
      '# Results',
      '',
      'Observed correlation under low-nitrogen treatment (n = 24, p = 0.012).',
      '',
      '## 非主张边界表（Non-Claims & Scope Limits）',
      '',
      '| 议题 / 维度 | 当前证据允许的表述 | 明确禁止的越界主张 | 依据来源 |',
      '| --- | --- | --- | --- |',
      '| 机制 | 条件特异性相关 | 不可声称直接因果 | ev-frozen-001 |',
    ].join('\n'),
    humanizedMarkdown: [
      PAPER_DRAFT_REDLINE_HEADER,
      '',
      '# Results',
      '',
      'Under low-nitrogen treatment, expression correlated with trait variance (n = 24, p = 0.012).',
    ].join('\n'),
  })
  assert.equal(compliantDeliverable.ok, true)
  assert.deepEqual(compliantDeliverable.missingGates, [])
})

test('frozen evidence and paper audits satisfy the evidence gate; fixtures and uncitable records do not', () => {
  const evidence = { sourceId: 'e1', kind: 'evidence-record', recordId: 'ev-frozen-001', citable: true }
  const audit = { sourceId: 'a1', kind: 'paper-audit', path: 'research/paper-audits/study-1.md' }
  for (const source of [evidence, audit, { path: audit.path }]) {
    const verdict = evaluatePaperDraftAcademicGate({ upstreamSources: [source, { kind: 'thought' }] })
    assert.equal(verdict.allowed, true)
    assert.equal(verdict.code, 'OK')
    assert.equal(verdict.authoritativeEvidenceSources.length, 1)
    assert.equal(verdict.otherContextSources.length, 1)
    assert.deepEqual(verdict.enforcedGates, ['authoritative_evidence', 'non_claims_table', 'internal_draft_redline_header', 'six_layer_academic_humanizer'])
  }
  for (const source of [{ ...evidence, fixture: true }, { ...evidence, citable: false }, { kind: 'evidence-record' }, { ...audit, path: 'docs/notes.md' }]) {
    assert.equal(evaluatePaperDraftAcademicGate({ upstreamSources: [source] }).allowed, false)
  }
  assert.equal(evaluatePaperDraftAcademicGate({ claimSensitive: false }).allowed, true)
})
