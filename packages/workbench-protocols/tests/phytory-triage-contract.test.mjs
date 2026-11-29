import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PHYTORY_TRIAGE_API_BASE,
  TRIAGE_CATEGORIES,
  TRIAGE_EXIT_TARGETS,
  TRIAGE_STEPS,
  TRIAGE_WONTFIX_REASONS,
  appendTriageNotesMarkdown,
  buildDiscoveryQuestionnaireMarkdown,
  buildOutOfScopeConceptMarkdown,
  buildStructuredTriageBriefMarkdown,
  buildTriageClosureNoteMarkdown,
  classifyTriageLead,
  hasStructuredTriageBrief,
  isTriageCategory,
  isTriageExitTarget,
  isTriageWontfixReason,
  phytoryTriageBasePath,
  shouldWriteOutOfScopeMemory,
} from '../src/phytory-triage-contract.mjs'
import { parseMarkdownFrontmatter } from '../src/frontmatter.mjs'

test('triage contract defines canonical categories, steps, wontfix reasons, exit targets, and base path', () => {
  assert.deepEqual(TRIAGE_CATEGORIES, ['bug', 'enhancement', 'research-lead'])
  assert.deepEqual(TRIAGE_STEPS, ['collect-dedup', 'classify', 'verify', 'refine', 'finalize'])
  assert.deepEqual(TRIAGE_WONTFIX_REASONS, [
    'out-of-scope',
    'already-implemented',
    'duplicate',
    'cannot-reproduce',
  ])
  assert.deepEqual(TRIAGE_EXIT_TARGETS, ['implement', 'diagnosing-bugs', 'wayfinder', 'grill-with-docs'])
  assert.equal(PHYTORY_TRIAGE_API_BASE, '/thoughtdag/api/phytory-triage')
  assert.equal(phytoryTriageBasePath('/thoughtdag'), '/thoughtdag/api/phytory-triage')
  assert.equal(phytoryTriageBasePath('/custom/'), '/custom/api/phytory-triage')
  assert.equal(isTriageCategory('bug'), true)
  assert.equal(isTriageCategory('research-lead'), true)
  assert.equal(isTriageCategory('feature'), false)
  assert.equal(isTriageWontfixReason('already-implemented'), true)
  assert.equal(isTriageWontfixReason('unknown'), false)
  assert.equal(isTriageExitTarget('wayfinder'), true)
  assert.equal(isTriageExitTarget('other'), false)
})

test('classifyTriageLead classifies dual-domain leads into bug, enhancement, and research-lead with state recommendations', () => {
  const bugResult = classifyTriageLead({
    title: '导出统计图表时脚本报错 TypeError 并导致数值 NaN 漂移',
    body: '复现步骤：运行 pipeline/stat_charts.py --input sample.csv，稳定出现 TypeError 和 NaN。',
  })
  assert.equal(bugResult.category, 'bug')
  assert.equal(bugResult.recommendedState, 'ready-for-agent')

  const missingInfoBug = classifyTriageLead({
    title: '导出偶尔报错',
    body: '昨天好像卡了一下，没有日志。',
  })
  assert.equal(missingInfoBug.category, 'bug')
  assert.equal(missingInfoBug.recommendedState, 'needs-info')

  const researchResult = classifyTriageLead({
    title: '审稿人建议补做跨批次效应对照实验与假说敏感性分析',
    body: '合作者发来审稿意见，需要评估是否把批次校正纳入主实验设计。',
  })
  assert.equal(researchResult.category, 'research-lead')
  assert.equal(researchResult.recommendedState, 'ready-for-human')

  const enhancementResult = classifyTriageLead({
    title: '为画布工具栏增加快捷筛选与快捷键支持',
    body: '希望在顶部工具栏支持按状态筛选节点，并补充快捷键说明与验收测试。',
  })
  assert.equal(enhancementResult.category, 'enhancement')
  assert.equal(enhancementResult.recommendedState, 'ready-for-agent')
})

test('classifyTriageLead prioritizes out-of-scope memory and out_of_scope decision hits over new intake', () => {
  const oosHit = classifyTriageLead({
    title: '支持自动定时推送周报到外部群聊',
    body: '希望每天早上自动发消息给合作者。',
    dedupHits: {
      workItems: [],
      outOfScopeMemory: [
        { slug: 'external-im-push', title: '外部群聊自动推送', relativePath: '.phytory/out-of-scope/external-im-push.md', score: 0.9 },
      ],
      outOfScopeDecisions: [],
      codebase: [],
    },
  })
  assert.equal(oosHit.recommendedState, 'wontfix')
  assert.equal(oosHit.recommendedWontfixReason, 'out-of-scope')

  const decisionOosHit = classifyTriageLead({
    title: '云端多人实时协同编辑画布',
    body: '讨论是否引入云端 CRDT 协同。',
    dedupHits: {
      workItems: [],
      outOfScopeMemory: [],
      outOfScopeDecisions: [
        { id: 'dec-1234', title: '云端实时协同编辑', relativePath: '.phytory/work/efforts/arch/issues/02-cloud-sync.md', score: 0.85 },
      ],
      codebase: [],
    },
  })
  assert.equal(decisionOosHit.recommendedState, 'wontfix')
  assert.equal(decisionOosHit.recommendedWontfixReason, 'out-of-scope')

  const alreadyDoneHit = classifyTriageLead({
    title: '增加 YAML Frontmatter 解析器',
    body: '需要一个解析和序列化 Frontmatter 的模块。',
    dedupHits: {
      workItems: [
        { id: 'slc-done01', kind: 'slice', state: 'done', title: 'YAML Frontmatter 解析器', relativePath: '.phytory/work/specs/truth/issues/01-frontmatter.md', score: 0.9 },
      ],
      outOfScopeMemory: [],
      outOfScopeDecisions: [],
      codebase: [
        { relativePath: 'packages/workbench-protocols/src/frontmatter.mjs', snippet: 'parseMarkdownFrontmatter', score: 0.85 },
      ],
    },
  })
  assert.equal(alreadyDoneHit.recommendedState, 'wontfix')
  assert.equal(alreadyDoneHit.recommendedWontfixReason, 'already-implemented')
})

test('shouldWriteOutOfScopeMemory enforces strict write-on-wontfix vs never-write-on-already-implemented rule', () => {
  assert.equal(
    shouldWriteOutOfScopeMemory({ category: 'enhancement', state: 'wontfix', wontfixReason: 'out-of-scope' }),
    true,
  )
  assert.equal(
    shouldWriteOutOfScopeMemory({ category: 'research-lead', state: 'wontfix', wontfixReason: 'out-of-scope' }),
    true,
  )
  // NEVER write out-of-scope memory when closed because already implemented/covered
  assert.equal(
    shouldWriteOutOfScopeMemory({ category: 'enhancement', state: 'wontfix', wontfixReason: 'already-implemented' }),
    false,
  )
  assert.equal(
    shouldWriteOutOfScopeMemory({ category: 'research-lead', state: 'wontfix', wontfixReason: 'already-implemented' }),
    false,
  )
  // Bugs and non-wontfix states do not write out-of-scope memory
  assert.equal(
    shouldWriteOutOfScopeMemory({ category: 'bug', state: 'wontfix', wontfixReason: 'out-of-scope' }),
    false,
  )
  assert.equal(
    shouldWriteOutOfScopeMemory({ category: 'enhancement', state: 'ready-for-agent', wontfixReason: 'out-of-scope' }),
    false,
  )
})

test('buildOutOfScopeConceptMarkdown creates and appends Prior requests without losing history', () => {
  const first = buildOutOfScopeConceptMarkdown({
    existingContent: null,
    conceptSlug: 'cloud-realtime-sync',
    conceptTitle: '云端实时多人协同',
    category: 'enhancement',
    rationale: 'Phytory 定位为本地优先科研工作台，不引入强依赖云端的实时协同服务。',
    request: {
      triageId: 'tri-0001',
      title: '增加云端协同编辑模式',
      relativePath: '.phytory/work/triage/01-cloud-sync.md',
      summary: '合作者希望浏览器直接多人同屏编辑。',
      recordedAt: '2026-11-29T10:00:00.000Z',
    },
  })
  const parsedFirst = parseMarkdownFrontmatter(first)
  assert.equal(parsedFirst.ok, true)
  assert.equal(parsedFirst.frontmatter.concept_slug, 'cloud-realtime-sync')
  assert.deepEqual(parsedFirst.frontmatter.related_triage_ids, ['tri-0001'])
  assert.match(parsedFirst.body, /## Prior requests/)
  assert.match(parsedFirst.body, /tri-0001/)

  const second = buildOutOfScopeConceptMarkdown({
    existingContent: first,
    conceptSlug: 'cloud-realtime-sync',
    conceptTitle: '云端实时多人协同',
    category: 'research-lead',
    rationale: '本次依然超出本地优先边界。',
    request: {
      triageId: 'tri-0002',
      title: '合作者再次提出在线同步需求',
      relativePath: '.phytory/work/triage/02-online-sync.md',
      summary: '希望免 Git 直接实时同步画布。',
      recordedAt: '2026-11-30T08:00:00.000Z',
    },
  })
  const parsedSecond = parseMarkdownFrontmatter(second)
  assert.equal(parsedSecond.ok, true)
  assert.deepEqual(parsedSecond.frontmatter.related_triage_ids, ['tri-0001', 'tri-0002'])
  assert.match(parsedSecond.body, /tri-0001/)
  assert.match(parsedSecond.body, /tri-0002/)
  assert.match(parsedSecond.body, /本次依然超出本地优先边界/)
})

test('hasStructuredTriageBrief, buildStructuredTriageBriefMarkdown, appendTriageNotesMarkdown, and questionnaire/closure builders work cleanly', () => {
  assert.equal(hasStructuredTriageBrief({ body: '只有一句简短描述', triageMeta: null }), false)

  const brief = buildStructuredTriageBriefMarkdown({
    category: 'bug',
    state: 'ready-for-agent',
    background: '导入 CSV 时编码检测失败。',
    verification: '已在最小夹具复现 UTF-8 BOM 报错。',
    nextStep: '交给 /implement 修复并补充回归测试。',
  })
  assert.equal(hasStructuredTriageBrief({ body: brief, triageMeta: null }), true)
  assert.equal(hasStructuredTriageBrief({ body: '简短文本', triageMeta: { briefComplete: true } }), true)

  const withNotes = appendTriageNotesMarkdown('原始线索正文。', {
    confirmedFacts: ['发生在 macOS 桌面端', '输入文件大小 12 MB'],
    openQuestions: ['样本表格是否包含合并单元格？', '期望的缺失值填充口径是什么？'],
    recordedAt: '2026-11-30T09:00:00.000Z',
  })
  assert.match(withNotes, /## Triage Notes/)
  assert.match(withNotes, /### 已确认事实/)
  assert.match(withNotes, /发生在 macOS 桌面端/)
  assert.match(withNotes, /### 待补充问题/)
  assert.match(withNotes, /样本表格是否包含合并单元格？/)

  const questionnaire = buildDiscoveryQuestionnaireMarkdown({
    triageItem: {
      id: 'tri-0099',
      title: '合作者数据口径不明确',
      relativePath: '.phytory/work/triage/03-data-spec.md',
    },
    confirmedFacts: ['原始表包含 4 个批次'],
    openQuestions: ['批次 4 是否纳入主分析？'],
  })
  const parsedQ = parseMarkdownFrontmatter(questionnaire)
  assert.equal(parsedQ.ok, true)
  assert.deepEqual(parsedQ.frontmatter.work_item_ids, ['tri-0099'])
  assert.equal(parsedQ.frontmatter.source_triage_id, 'tri-0099')
  assert.match(parsedQ.body, /批次 4 是否纳入主分析？/)

  const closureAlreadyDone = buildTriageClosureNoteMarkdown({
    reason: 'already-implemented',
    existingRef: 'packages/workbench-protocols/src/frontmatter.mjs',
    summary: '仓内已有完整的 Frontmatter 解析模块。',
  })
  assert.match(closureAlreadyDone, /## 结案说明/)
  assert.match(closureAlreadyDone, /packages\/workbench-protocols\/src\/frontmatter\.mjs/)
  assert.match(closureAlreadyDone, /不写入排除记忆/)
})
