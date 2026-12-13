import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseMarkdownFrontmatter,
  serializeMarkdownFrontmatter,
} from '../src/frontmatter.mjs'
import {
  PHYTORY_GITIGNORE_CONTENT,
  PHYTORY_WORK_API_BASE,
  PHYTORY_WORK_SCHEMA_VERSION,
  SLUG_RE,
  ARTIFACT_CATEGORIES,
  computeAttentionIds,
  computeBlockedMap,
  computeFrontierIds,
  deriveDependencyEdges,
  detectDependencyCycle,
  getWorkItemDomain,
  isValidWorkItemState,
  slugifyWorkItemTitle,
  validateWorkItemFrontmatter,
} from '../src/phytory-work-contract.mjs'

test('frontmatter round-trips scalars, arrays, nested extensions.<packId>, and body losslessly', () => {
  const input = {
    frontmatter: {
      id: 'dec-7f3a91',
      schema_version: 1,
      kind: 'decision',
      title: '确定表型批处理口径: 跨年份归一',
      state: 'open',
      parent_id: 'eff-102a00',
      blocked_by: ['dec-001aaa', 'dec-002bbb'],
      claimed_by: null,
      claimed_at: null,
      require_human_gate: true,
      custom_unknown_flag: 'keep-me',
      extensions: {
        'bio-lab': {
          cohort: 'F2-2026',
          thresholds: [0.01, 0.05],
          nested: { strict: true, note: 'line: with colon' },
        },
        'custom-pack': {
          tags: ['alpha', 'beta'],
        },
      },
    },
    body: '# 背景\n\n保持纯 Markdown 正文。\n\n- 第一条\n- 第二条\n',
  }

  const serialized = serializeMarkdownFrontmatter(input.frontmatter, input.body)
  assert.match(serialized, /^---\n/)
  const parsed = parseMarkdownFrontmatter(serialized)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.frontmatter, input.frontmatter)
  assert.equal(parsed.body, input.body)
})

test('malformed YAML frontmatter fails closed with accurate line number', () => {
  const broken = [
    '---',
    'id: dec-bad001',
    'title: "unclosed quote',
    'state: open',
    '---',
    '',
    'Body text',
  ].join('\n')

  const parsed = parseMarkdownFrontmatter(broken)
  assert.equal(parsed.ok, false)
  assert.equal(parsed.error.line, 3)
  assert.ok(parsed.error.message.length > 0)

  const missingClose = [
    '---',
    'id: dec-bad002',
    'state: open',
  ].join('\n')
  const parsedMissing = parseMarkdownFrontmatter(missingClose)
  assert.equal(parsedMissing.ok, false)
  assert.ok(parsedMissing.error.line >= 1)
})

test('three-domain state machine enforces strict domain boundaries', () => {
  assert.equal(PHYTORY_WORK_SCHEMA_VERSION, 1)
  assert.equal(PHYTORY_WORK_API_BASE, '/thoughtdag/api/phytory')
  assert.match(PHYTORY_GITIGNORE_CONTENT, /^runtime\/$/m)
  assert.deepEqual(ARTIFACT_CATEGORIES, ['deliveries', 'retros', 'wizards', 'handoffs'])

  assert.equal(getWorkItemDomain('effort'), 'planning')
  assert.equal(getWorkItemDomain('decision'), 'planning')
  assert.equal(getWorkItemDomain('triage'), 'triage')
  assert.equal(getWorkItemDomain('spec'), 'execution')
  assert.equal(getWorkItemDomain('slice'), 'execution')
  assert.equal(getWorkItemDomain('diagnostic'), 'execution')

  // Planning domain
  assert.equal(isValidWorkItemState('decision', 'open'), true)
  assert.equal(isValidWorkItemState('decision', 'resolved'), true)
  assert.equal(isValidWorkItemState('decision', 'out_of_scope'), true)
  assert.equal(isValidWorkItemState('decision', 'needs-triage'), false)
  assert.equal(isValidWorkItemState('decision', 'in_progress'), false)

  // Triage domain
  for (const state of ['needs-triage', 'needs-info', 'ready-for-agent', 'ready-for-human', 'wontfix']) {
    assert.equal(isValidWorkItemState('triage', state), true)
    assert.equal(isValidWorkItemState('slice', state), false)
    assert.equal(isValidWorkItemState('decision', state), false)
  }
  assert.equal(isValidWorkItemState('triage', 'open'), false)
  assert.equal(isValidWorkItemState('triage', 'done'), false)

  // Execution & diagnostic domain
  for (const state of ['draft', 'locked', 'completed', 'superseded']) {
    assert.equal(isValidWorkItemState('spec', state), true)
  }
  assert.equal(isValidWorkItemState('spec', 'open'), false)

  for (const state of ['open', 'in_progress', 'verifying', 'done', 'cancelled']) {
    assert.equal(isValidWorkItemState('slice', state), true)
    assert.equal(isValidWorkItemState('diagnostic', state), true)
  }
  assert.equal(isValidWorkItemState('slice', 'resolved'), false)

  const invalidSlice = validateWorkItemFrontmatter({
    id: 'slc-001',
    kind: 'slice',
    title: 'Bad slice',
    state: 'ready-for-agent',
  })
  assert.equal(invalidSlice.ok, false)
})

test('blocked map, frontier, attention set, and cycle detection match Spec #33 rules', () => {
  const workItems = {
    'dec-1': { id: 'dec-1', kind: 'decision', state: 'resolved', claimedBy: null, blockedBy: [] },
    'dec-2': { id: 'dec-2', kind: 'decision', state: 'open', claimedBy: null, blockedBy: ['dec-1'] },
    'dec-3': { id: 'dec-3', kind: 'decision', state: 'open', claimedBy: 'agent-a', blockedBy: ['dec-1'] },
    'dec-4': { id: 'dec-4', kind: 'decision', state: 'open', claimedBy: null, blockedBy: ['dec-2'] },
    'slc-1': { id: 'slc-1', kind: 'slice', state: 'open', claimedBy: null, blockedBy: [] },
    'slc-2': { id: 'slc-2', kind: 'slice', state: 'in_progress', claimedBy: 'agent-b', blockedBy: [], pauseReason: 'retry_fuse' },
    'slc-3': { id: 'slc-3', kind: 'slice', state: 'verifying', claimedBy: 'agent-c', blockedBy: [], brakeStage: 'brake3' },
    'slc-4': { id: 'slc-4', kind: 'slice', state: 'open', claimedBy: null, blockedBy: ['slc-1'] },
    'tri-1': { id: 'tri-1', kind: 'triage', state: 'needs-triage', claimedBy: null, blockedBy: [] },
    'dia-1': { id: 'dia-1', kind: 'diagnostic', state: 'open', claimedBy: null, blockedBy: [], redReproRecorded: false },
    'dia-2': { id: 'dia-2', kind: 'diagnostic', state: 'open', claimedBy: null, blockedBy: [], redReproRecorded: true },
  }

  const edges = deriveDependencyEdges(Object.values(workItems))
  const blockedMap = computeBlockedMap(workItems, edges)
  assert.deepEqual(blockedMap, {
    'dec-4': ['dec-2'],
    'slc-4': ['slc-1'],
  })

  const frontier = computeFrontierIds(workItems, blockedMap)
  assert.deepEqual(frontier.sort(), ['dec-2', 'slc-1'])

  const attention = computeAttentionIds(workItems)
  assert.deepEqual(attention.sort(), ['dia-1', 'slc-2', 'slc-3'])

  // Cycle detection: dec-1 -> dec-2 -> dec-4 exists; adding dec-4 -> dec-1 creates cycle.
  assert.equal(detectDependencyCycle(Object.values(workItems), 'dec-4', 'dec-1'), true)
  assert.equal(detectDependencyCycle(Object.values(workItems), 'dec-2', 'dec-2'), true)
  assert.equal(detectDependencyCycle(Object.values(workItems), 'dec-1', 'dec-4'), false)

  assert.equal(slugifyWorkItemTitle('Establish .phytory/ Truth Store & Index!'), 'establish-phytory-truth-store-index')
  assert.equal(slugifyWorkItemTitle('RNA-seq 质控方案', 'spec'), 'rna-seq')

  // Pure-Chinese / non-ASCII titles produce deterministic, distinct, SLUG_RE-compliant hash slugs
  const zhDefault = slugifyWorkItemTitle('中文标题测试')
  assert.match(zhDefault, /^item-[0-9a-f]{8}$/)
  assert.match(zhDefault, SLUG_RE)
  assert.equal(slugifyWorkItemTitle('中文标题测试'), zhDefault, 'slugify must be deterministic')
  assert.equal(slugifyWorkItemTitle('  中文标题测试  '), zhDefault, 'leading/trailing whitespace must normalize')

  const zhSpecA = slugifyWorkItemTitle('介绍一下这个数据 — 规格', 'spec')
  const zhSpecB = slugifyWorkItemTitle('数据质量核查 — 规格', 'spec')
  assert.match(zhSpecA, /^spec-[0-9a-f]{8}$/)
  assert.match(zhSpecB, /^spec-[0-9a-f]{8}$/)
  assert.notEqual(zhSpecA, 'spec')
  assert.notEqual(zhSpecB, 'spec')
  assert.notEqual(zhSpecA, zhSpecB, 'distinct pure-Chinese titles must not collide')

  // Other non-ASCII scripts (Japanese / Korean / Cyrillic) also hash deterministically without collapsing
  const jpSlug = slugifyWorkItemTitle('データ品質検証', 'spec')
  const krSlug = slugifyWorkItemTitle('데이터 품질 검증', 'spec')
  assert.match(jpSlug, /^spec-[0-9a-f]{8}$/)
  assert.match(krSlug, /^spec-[0-9a-f]{8}$/)
  assert.notEqual(jpSlug, krSlug)

  // Empty fallback (e.g. delivery-brief slug normalization): returns bare hash without leading hyphen
  const zhNoFallback = slugifyWorkItemTitle('中文审查简报', '')
  assert.match(zhNoFallback, /^[0-9a-f]{8}$/)
  assert.match(zhNoFallback, SLUG_RE)

  // Whitespace / punctuation / empty titles without alphanumeric/word chars return fallback unchanged
  assert.equal(slugifyWorkItemTitle('', 'spec'), 'spec')
  assert.equal(slugifyWorkItemTitle('   --- !!! —  ', 'spec'), 'spec')
  assert.equal(slugifyWorkItemTitle('', ''), '')
  assert.equal(slugifyWorkItemTitle('   ---  ', ''), '')
})
