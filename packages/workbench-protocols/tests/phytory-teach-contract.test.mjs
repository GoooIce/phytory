import assert from 'node:assert/strict'
import test from 'node:test'
import { parseGlossaryMarkdown as parseHandoffGlossaryMarkdown } from '../src/phytory-handoff-contract.mjs'
import {
  LEARNING_TRACK_NODE_PREFIX,
  LEARNING_TRACK_SCHEMA_VERSION,
  PHYTORY_TEACH_API_BASE,
  buildLearningTrackRelativePaths,
  buildLearningTrackScaffoldFiles,
  buildQuizTutorFollowup,
  checkGlossaryZeroImplementationDetails,
  isLearningTrackNodeId,
  learningTrackNodeId,
  parseLocalGlossaryMarkdown,
  serializeLocalGlossaryMarkdown,
  validateLearningTrackLocalPath,
} from '../src/phytory-teach-contract.mjs'

test('learning track node id & relative path contract stay strictly under .phytory/artifacts/learning/<slug>/', () => {
  assert.equal(PHYTORY_TEACH_API_BASE, '/thoughtdag/api/phytory/teach')
  assert.equal(LEARNING_TRACK_SCHEMA_VERSION, 'phytory-learning-track/1')
  const nodeId = learningTrackNodeId('bayesian-mcmc')
  assert.equal(nodeId, `${LEARNING_TRACK_NODE_PREFIX}bayesian-mcmc`)
  assert.equal(isLearningTrackNodeId(nodeId), true)
  assert.equal(isLearningTrackNodeId('work-item:abc'), false)

  const paths = buildLearningTrackRelativePaths('bayesian-mcmc')
  assert.equal(paths.root, '.phytory/artifacts/learning/bayesian-mcmc')
  assert.equal(paths.mission, '.phytory/artifacts/learning/bayesian-mcmc/MISSION.md')
  assert.equal(paths.resources, '.phytory/artifacts/learning/bayesian-mcmc/RESOURCES.md')
  assert.equal(paths.notes, '.phytory/artifacts/learning/bayesian-mcmc/NOTES.md')
  assert.equal(paths.glossary, '.phytory/artifacts/learning/bayesian-mcmc/glossary.md')
  assert.equal(paths.learningRecordsDir, '.phytory/artifacts/learning/bayesian-mcmc/learning-records')
  assert.equal(paths.lessonsDir, '.phytory/artifacts/learning/bayesian-mcmc/lessons')
  assert.equal(paths.referenceDir, '.phytory/artifacts/learning/bayesian-mcmc/reference')
  assert.equal(paths.assetsDir, '.phytory/artifacts/learning/bayesian-mcmc/assets')
})

test('validateLearningTrackLocalPath allows only same-track lessons/*.html and reference/*.html and blocks escapes', () => {
  const okLesson = validateLearningTrackLocalPath('bayesian-mcmc', 'lessons/0001-foundations.html')
  assert.equal(okLesson.ok, true)
  assert.equal(okLesson.normalizedTargetPath, 'lessons/0001-foundations.html')
  assert.equal(okLesson.workspaceRelativePath, '.phytory/artifacts/learning/bayesian-mcmc/lessons/0001-foundations.html')

  const okRef = validateLearningTrackLocalPath('bayesian-mcmc', './reference/cheat-sheet.html')
  assert.equal(okRef.ok, true)
  assert.equal(okRef.normalizedTargetPath, 'reference/cheat-sheet.html')

  const disallowed = [
    '../other-track/lessons/0001-foundations.html',
    'lessons/../MISSION.md',
    '../../GLOSSARY.md',
    '/etc/passwd',
    'lessons/0001-foundations.md',
    'assets/teach-widgets.js',
    'MISSION.md',
    'learning-records/0001-baseline.md',
    'lessons/nested/deep.html',
    'lessons\\0001-foundations.html',
    'https://example.com/lesson.html',
  ]
  for (const bad of disallowed) {
    const res = validateLearningTrackLocalPath('bayesian-mcmc', bad)
    assert.equal(res.ok, false, `Expected path to be blocked: ${bad}`)
  }
})

test('local glossary round-trips mastery/promoted state while staying 100% parseable by #48 /wait-what', () => {
  const markdown = serializeLocalGlossaryMarkdown({
    trackSlug: 'bayesian-mcmc',
    title: '贝叶斯 MCMC 采样',
    terms: [
      {
        id: 'term-posterior',
        term: '后验分布（Posterior Distribution）',
        definition: '在看到实验观测数据后，结合先验假设与似然函数更新得到的参数概率分布。',
        avoid: ['先验结果', '原始分布'],
        mastered: true,
        promoted: false,
        sourceLessonId: '0001-foundations',
      },
      {
        id: 'term-burn-in',
        term: '预热期（Burn-in）',
        definition: '马尔可夫链收敛到平稳分布之前丢弃的早期采样步，用来减少初始值偏差。',
        avoid: ['训练轮次'],
        mastered: false,
        promoted: false,
        sourceLessonId: '0002-practice',
      },
    ],
  })

  const parsedLocal = parseLocalGlossaryMarkdown(markdown)
  assert.equal(parsedLocal.length, 2)
  assert.equal(parsedLocal[0].term, '后验分布（Posterior Distribution）')
  assert.equal(parsedLocal[0].mastered, true)
  assert.equal(parsedLocal[0].promoted, false)
  assert.deepEqual(parsedLocal[0].avoid, ['先验结果', '原始分布'])
  assert.equal(parsedLocal[1].mastered, false)

  // Verify #48 `/wait-what` parser reads clean definitions with zero metadata noise
  const parsedByWaitWhat = parseHandoffGlossaryMarkdown(markdown)
  assert.equal(parsedByWaitWhat.length, 2)
  assert.equal(parsedByWaitWhat[0].termZh, '后验分布')
  assert.equal(parsedByWaitWhat[0].termEn, 'Posterior Distribution')
  assert.equal(
    parsedByWaitWhat[0].definition,
    '在看到实验观测数据后，结合先验假设与似然函数更新得到的参数概率分布。',
  )
  assert.deepEqual(parsedByWaitWhat[0].avoid, ['先验结果', '原始分布'])
})

test('checkGlossaryZeroImplementationDetails accepts pure domain concepts and rejects leaked code/implementation details', () => {
  const clean = checkGlossaryZeroImplementationDetails({
    term: '有效样本量（Effective Sample Size）',
    definition: '考虑链内自相关后，马尔可夫链采样等价于独立同分布样本的近似数量，用来判断估计精度是否足够。',
    avoid: ['总迭代步数'],
  })
  assert.equal(clean.ok, true)
  assert.deepEqual(clean.violations, [])

  const withFilePath = checkGlossaryZeroImplementationDetails({
    term: '后验缓存',
    definition: '存放在 workbench/dsh/phytory-teach.mjs 里并通过 SQLite 表落盘的缓存对象。',
    avoid: [],
  })
  assert.equal(withFilePath.ok, false)
  assert.ok(withFilePath.violations.length >= 1)

  const withCodeCall = checkGlossaryZeroImplementationDetails({
    term: '抽样触发器',
    definition: '点击按钮后调用 useState() 和 POST /api/phytory/teach 接口刷新 iframe。',
    avoid: [],
  })
  assert.equal(withCodeCall.ok, false)
  assert.ok(withCodeCall.violations.length >= 1)
})

test('buildLearningTrackScaffoldFiles generates complete offline-safe structure with zero CDN references', () => {
  const scaffold = buildLearningTrackScaffoldFiles({
    slug: 'bayesian-mcmc',
    title: '贝叶斯 MCMC 采样入门',
    mission: '理解马尔可夫链蒙特卡洛如何近似后验分布并判断收敛质量',
    sourceNodeId: 'n-thought-1',
    sourceContext: '节点讨论：为何后验采样需要预热期与收敛诊断？',
  })

  const relPaths = scaffold.files.map((f) => f.relativePath)
  for (const expected of [
    '.phytory/artifacts/learning/bayesian-mcmc/MISSION.md',
    '.phytory/artifacts/learning/bayesian-mcmc/RESOURCES.md',
    '.phytory/artifacts/learning/bayesian-mcmc/NOTES.md',
    '.phytory/artifacts/learning/bayesian-mcmc/glossary.md',
    '.phytory/artifacts/learning/bayesian-mcmc/learning-records/0001-baseline.md',
    '.phytory/artifacts/learning/bayesian-mcmc/lessons/0001-foundations.html',
    '.phytory/artifacts/learning/bayesian-mcmc/lessons/0002-practice.html',
    '.phytory/artifacts/learning/bayesian-mcmc/reference/cheat-sheet.html',
    '.phytory/artifacts/learning/bayesian-mcmc/assets/teach-theme.css',
    '.phytory/artifacts/learning/bayesian-mcmc/assets/teach-widgets.js',
    '.phytory/artifacts/learning/bayesian-mcmc/assets/zpd-diagram.svg',
  ]) {
    assert.ok(relPaths.includes(expected), `Missing scaffold file: ${expected}`)
  }

  for (const file of scaffold.files) {
    assert.doesNotMatch(file.content, /https?:\/\/(?:cdn\.|unpkg\.com|cdnjs\.|fonts\.googleapis)/i)
  }

  const lesson1 = scaffold.files.find((f) => f.relativePath.endsWith('lessons/0001-foundations.html'))
  const widgets = scaffold.files.find((f) => f.relativePath.endsWith('assets/teach-widgets.js'))
  assert.ok(lesson1.content.includes('../assets/teach-theme.css'))
  assert.ok(lesson1.content.includes('../assets/teach-widgets.js'))
  assert.ok(lesson1.content.includes('../assets/zpd-diagram.svg'))
  assert.ok(lesson1.content.includes('phytoryTeachWidgets.bindLocalNav'))
  assert.ok(lesson1.content.includes('phytoryTeachWidgets.bindQuizForm'))
  assert.ok(widgets.content.includes('phytorySandbox.navigateLocal'))
  assert.ok(widgets.content.includes('phytorySandbox.submitQuizSummary'))
})

test('buildQuizTutorFollowup prepares tutor prompt and next-lesson recommendation without writing disk', () => {
  const followup = buildQuizTutorFollowup({
    trackSlug: 'bayesian-mcmc',
    title: '贝叶斯 MCMC 采样入门',
    quizSummary: {
      channel: 'phytory-offline-sandbox/1',
      type: 'teach:submit-quiz-summary',
      trackSlug: 'bayesian-mcmc',
      lessonId: '0001-foundations',
      score: 2,
      total: 3,
      masteredTerms: ['后验分布（Posterior Distribution）'],
      missedTopics: ['预热期与收敛诊断'],
      completedAt: '2026-11-29T12:00:00.000Z',
    },
    availableLessons: [
      { id: '0001-foundations', path: 'lessons/0001-foundations.html', title: '第 1 课：基础框架' },
      { id: '0002-practice', path: 'lessons/0002-practice.html', title: '第 2 课：练习与诊断' },
    ],
  })

  assert.equal(followup.wroteDisk, false)
  assert.equal(followup.score, 2)
  assert.equal(followup.total, 3)
  assert.deepEqual(followup.masteredTerms, ['后验分布（Posterior Distribution）'])
  assert.deepEqual(followup.missedTopics, ['预热期与收敛诊断'])
  assert.match(followup.tutorPrompt, /2\/3/)
  assert.match(followup.proposedNextLesson, /预热期与收敛诊断|练习与诊断/)
})
