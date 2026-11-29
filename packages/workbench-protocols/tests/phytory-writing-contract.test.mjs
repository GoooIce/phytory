import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PAPER_DRAFT_REDLINE_HEADER,
  PHYTORY_WRITING_API_BASE,
  WRITING_TRILOGY_SKILLS,
  applyPureMarkdownWrite,
  assertPureWritingMarkdown,
  defaultDraftPath,
  defaultFragmentsPath,
  evaluateCandidateBeatReachability,
  evaluatePaperDraftAcademicGate,
  parseWritingFragments,
  phytoryWritingBasePath,
  selectCandidateBeat,
  validateCandidateBeatSet,
  validatePaperDraftDeliverables,
  validateWritingDocumentPath,
} from '../src/phytory-writing-contract.mjs'

test('phytory writing path contract defaults to user content dir and forbids .phytory/work/', () => {
  assert.equal(PHYTORY_WRITING_API_BASE, '/thoughtdag/api/phytory/writing')
  assert.equal(phytoryWritingBasePath('/thoughtdag'), '/thoughtdag/api/phytory/writing')
  assert.deepEqual(WRITING_TRILOGY_SKILLS, ['writing-fragments', 'writing-beats', 'writing-shape'])
  assert.equal(defaultFragmentsPath('field-notes'), 'docs/writing/field-notes/fragments.md')
  assert.equal(defaultDraftPath('field-notes'), 'docs/writing/field-notes/draft.md')

  // Custom user content paths are allowed on first round
  const custom = validateWritingDocumentPath('essays/2026/my-story.md')
  assert.equal(custom.ok, true)
  assert.equal(custom.normalizedPath, 'essays/2026/my-story.md')

  // Strictly forbids .phytory/work/ and any .phytory/ internal path
  for (const forbidden of [
    '.phytory/work/writing/fragments.md',
    '.phytory/work/specs/demo/draft.md',
    '.phytory/runtime/writing/draft.md',
    '../outside.md',
    '/abs/path/draft.md',
    'docs/writing/no-ext.txt',
  ]) {
    const res = validateWritingDocumentPath(forbidden)
    assert.equal(res.ok, false, `expected forbidden path to fail: ${forbidden}`)
  }
})

test('pure writing Markdown guard rejects YAML frontmatter and auto-TOC markers while preserving normal prose', () => {
  const pure = [
    '# 为什么实验可复现需要写清前置条件',
    '',
    '很多长文让人中途跟丢，并不是因为术语难，而是前面缺了铺垫。',
    '',
    '先把读者已知的经验摆出来，再引入新概念，整段话就会顺得多。',
  ].join('\n')
  assert.equal(assertPureWritingMarkdown(pure).ok, true)

  const withFrontmatter = '---\ntitle: demo\nid: w-1\n---\n\n正文段落。'
  const fmResult = assertPureWritingMarkdown(withFrontmatter)
  assert.equal(fmResult.ok, false)
  assert.equal(fmResult.code, 'FRONTMATTER_FORBIDDEN')

  const withToc = '# 标题\n\n<!-- toc -->\n\n正文段落。'
  const tocResult = assertPureWritingMarkdown(withToc)
  assert.equal(tocResult.ok, false)
  assert.equal(tocResult.code, 'AUTO_TOC_FORBIDDEN')
})

test('parseWritingFragments counts fragments, paragraphs, and extracts leading word', () => {
  const md = [
    '观察：样本在低温下依然保持稳定活性。',
    '',
    '对照：常温对照组在第 3 天出现明显衰减。',
    '',
    '追问：这种差异是否来自膜脂成分改变？',
  ].join('\n')

  const stats = parseWritingFragments(md)
  assert.equal(stats.fragmentCount, 3)
  assert.equal(stats.leadingWord, '观察')
  assert.equal(stats.paragraphs.length, 3)
  assert.equal(stats.paragraphs[1].index, 1)
  assert.match(stats.paragraphs[1].text, /常温对照组/)
})

test('applyPureMarkdownWrite supports append and targeted paragraph replacement without touching external edits', () => {
  const disk = [
    '第一段：作者在外部编辑器亲手润色过的开头。',
    '',
    '第二段：待改写的旧草稿段落。',
    '',
    '第三段：作者刚刚补充的收尾。',
  ].join('\n')

  const appended = applyPureMarkdownWrite(disk, {
    mode: 'append',
    content: '第四段：按节拍追加的新段落。',
  })
  assert.equal(appended.ok, true)
  assert.ok(appended.content.startsWith('第一段：作者在外部编辑器亲手润色过的开头。'))
  assert.ok(appended.content.includes('第三段：作者刚刚补充的收尾。'))
  assert.ok(appended.content.endsWith('第四段：按节拍追加的新段落。\n'))

  const replaced = applyPureMarkdownWrite(disk, {
    mode: 'replace_paragraph',
    paragraphIndex: 1,
    expectedParagraphText: '第二段：待改写的旧草稿段落。',
    content: '第二段：精准原地替换后的段落。',
  })
  assert.equal(replaced.ok, true)
  assert.ok(replaced.content.includes('第一段：作者在外部编辑器亲手润色过的开头。'))
  assert.ok(replaced.content.includes('第二段：精准原地替换后的段落。'))
  assert.ok(replaced.content.includes('第三段：作者刚刚补充的收尾。'))

  // If external editor already edited the target paragraph, targeted replacement refuses to clobber
  const conflict = applyPureMarkdownWrite(disk, {
    mode: 'replace_paragraph',
    paragraphIndex: 1,
    expectedParagraphText: '第二段：过期文本。',
    content: '第二段：尝试覆写。',
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'PARAGRAPH_MISMATCH')
})

test('Concept Grounding reachability enforces prerequisites + introduced and 2-3 reachable candidate beats', () => {
  const ledger = {
    prerequisites: ['对照组', '样本批次'],
    introduced: ['温度漂移'],
  }

  const reachableBeat = evaluateCandidateBeatReachability(
    {
      id: 'beat-1',
      title: '解释批次温度漂移的观测现象',
      summary: '从已知对照组切入，说明温度漂移如何影响读数。',
      requiredConcepts: ['对照组', '温度漂移'],
      introducesConcepts: ['基线校正'],
      unlocksDirections: ['进入校正算法对比'],
      markdownAppend: '在相同对照组下，温度漂移会先拉高基线，因此需要先做基线校正。',
    },
    ledger,
  )
  assert.equal(reachableBeat.reachable, true)
  assert.deepEqual(reachableBeat.missingConcepts, [])

  const unreachableBeat = evaluateCandidateBeatReachability(
    {
      id: 'beat-bad',
      title: '直接跳讲贝叶斯层级模型',
      summary: '跳过了前置概念。',
      requiredConcepts: ['基线校正', '后验分布'],
      introducesConcepts: ['层级收缩'],
      unlocksDirections: ['给出公式'],
      markdownAppend: '直接引入后验分布。',
    },
    ledger,
  )
  assert.equal(unreachableBeat.reachable, false)
  assert.deepEqual(unreachableBeat.missingConcepts, ['基线校正', '后验分布'])

  // Candidate set must have 2-3 reachable beats
  const tooFew = validateCandidateBeatSet([reachableBeat.beat], ledger)
  assert.equal(tooFew.ok, false)
  assert.equal(tooFew.code, 'INVALID_CANDIDATE_COUNT')

  const validSet = validateCandidateBeatSet(
    [
      reachableBeat.beat,
      {
        id: 'beat-2',
        title: '用样本批次反例引出误差来源',
        summary: '通过异常批次说明为何不能直接取均值。',
        requiredConcepts: ['样本批次'],
        introducesConcepts: ['批次效应'],
        unlocksDirections: ['展开实验复核'],
        markdownAppend: '拆开看单个样本批次，就能发现均值掩盖了批次效应。',
      },
    ],
    ledger,
  )
  assert.equal(validSet.ok, true)
  assert.equal(validSet.candidates.length, 2)

  // Selecting beat-1 grounds '基线校正' and dims/collapses sibling beat-2
  const selected = selectCandidateBeat({
    ledger,
    round: {
      roundId: 'round-1',
      candidates: validSet.candidates,
      selectedBeatId: null,
    },
    beatId: 'beat-1',
  })
  assert.equal(selected.ok, true)
  assert.ok(selected.ledger.introduced.includes('基线校正'))
  assert.equal(selected.round.selectedBeatId, 'beat-1')
  assert.equal(selected.round.candidates.find((b) => b.id === 'beat-1')?.status, 'selected')
  assert.equal(selected.round.candidates.find((b) => b.id === 'beat-2')?.status, 'dimmed')
  assert.equal(selected.round.candidates.find((b) => b.id === 'beat-2')?.collapsed, true)
})

test('/paper-draft academic gate strictly isolates writing-trilogy fan-in and never weakens evidence or humanizer gates', () => {
  // Only writing-trilogy outputs wired via fan-in -> MUST BLOCK claim-sensitive drafting
  const writingOnlyGate = evaluatePaperDraftAcademicGate({
    claimSensitive: true,
    upstreamSources: [
      {
        sourceId: 'n-fragments',
        kind: 'writing-fragments',
        path: 'docs/writing/essay/fragments.md',
        edgeRole: 'provenance',
      },
      {
        sourceId: 'n-shape',
        kind: 'writing-shape',
        path: 'docs/writing/essay/draft.md',
        edgeRole: 'provenance',
      },
    ],
  })
  assert.equal(writingOnlyGate.allowed, false)
  assert.equal(writingOnlyGate.code, 'MISSING_AUTHORITATIVE_EVIDENCE')
  assert.equal(writingOnlyGate.writingBackgroundSources.length, 2)
  assert.equal(writingOnlyGate.authoritativeEvidenceSources.length, 0)
  assert.equal(writingOnlyGate.writingBackgroundSources.every((s) => s.countsAsAuthoritativeEvidence === false), true)

  // Adding a frozen EvidenceRecord alongside writing background reference -> ALLOWED,
  // while writing source stays background-only and all 4 academic gates remain required
  const withFrozenEvidence = evaluatePaperDraftAcademicGate({
    claimSensitive: true,
    upstreamSources: [
      {
        sourceId: 'n-shape',
        kind: 'writing-shape',
        path: 'docs/writing/essay/draft.md',
        edgeRole: 'provenance',
      },
      {
        sourceId: 'n-ev-1',
        kind: 'evidence-record',
        recordId: 'ev-frozen-001',
        citable: true,
      },
    ],
  })
  assert.equal(withFrozenEvidence.allowed, true)
  assert.equal(withFrozenEvidence.authoritativeEvidenceSources.length, 1)
  assert.equal(withFrozenEvidence.writingBackgroundSources.length, 1)
  assert.deepEqual(withFrozenEvidence.enforcedGates, [
    'authoritative_evidence',
    'non_claims_table',
    'internal_draft_redline_header',
    'six_layer_academic_humanizer',
  ])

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
