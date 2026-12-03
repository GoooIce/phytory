import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import { TRIAGE_STATES } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import { HostRouteError } from './host-utils.mjs'
import { createWorkItem, scanPhytoryTruth } from './phytory-store.mjs'
import {
  finalizeTriageItem,
  intakeTriageItem,
  runTriageDeduplication,
  transitionTriageExit,
  upsertOutOfScopeMemory,
} from './phytory-triage-store.mjs'
import { withTempWorkspace } from './test-host.mjs'

test('intakeTriageItem assigns sequential filenames, enforces 5-state domain & category validation, and supports optional analysis', async (t) => {
  const ws = await withTempWorkspace(t, { prefix: 'phytory-triage-store-intake-' })

  const first = await intakeTriageItem(ws, {
    title: '审稿人要求核对批次归一化脚本',
    body: '合作者反馈批次 3 的中位数偏移明显，希望先核对。',
  })
  assert.equal(first.item.kind, 'triage')
  assert.equal(first.item.state, 'needs-triage')
  assert.match(first.item.relativePath, /^\.phytory\/work\/triage\/01-/)
  assert.equal(first.analysis, null)

  const second = await intakeTriageItem(ws, {
    title: 'CSV 导入缺少 UTF-8 BOM 兼容导致报错',
    body: '复现命令：node scripts/import.mjs sample-bom.csv，报 TypeError。',
    category: 'bug',
    state: 'ready-for-agent',
    runAnalysis: true,
  })
  assert.match(second.item.relativePath, /^\.phytory\/work\/triage\/02-/)
  assert.equal(second.item.state, 'ready-for-agent')
  assert.equal(second.item.triageMeta?.category, 'bug')
  assert.ok(second.analysis)
  assert.equal(second.analysis.hits.workItems.some(h => h.id === second.item.id), false, 'dedup must exclude self')

  await assert.rejects(
    () => intakeTriageItem(ws, { title: '   ' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    () => intakeTriageItem(ws, { title: '非法状态测试', state: 'open' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    () => intakeTriageItem(ws, { title: '非法分类测试', category: 'unknown-kind' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
})

test('runTriageDeduplication scans codebase, active work items, out-of-scope memory, and out_of_scope decisions & effort entries', async (t) => {
  const ws = await withTempWorkspace(t, { prefix: 'phytory-triage-store-dedup-', initPhytory: true })

  // 1. Existing codebase file
  await mkdir(join(ws, 'pipeline'), { recursive: true })
  await writeFile(
    join(ws, 'pipeline', 'batch_normalizer.py'),
    'def normalize_batch_quantile(matrix):\n    """Quantile batch normalization for cohort matrices."""\n    return matrix\n',
    'utf8',
  )

  // 2. Active work item + effort with outOfScopeItems
  const activeEffort = await createWorkItem(ws, {
    kind: 'effort',
    title: '批处理归一化探索',
    slug: 'batch-norm',
    destination: '统一跨批次矩阵口径',
    outOfScopeItems: [{ id: 'oos-1', text: '移动端离线语音转录插件' }],
  })
  const activeDecision = await createWorkItem(ws, {
    kind: 'decision',
    title: '批处理 quantile 归一化基线评估',
    parentSlug: 'batch-norm',
    parentId: activeEffort.id,
    state: 'open',
    body: '比较 quantile normalization 与 z-score 在多批次样本上的表现。',
  })

  // 3. Decision ticket with state: out_of_scope
  const oosDecision = await createWorkItem(ws, {
    kind: 'decision',
    title: '云端多人实时协同同步画布',
    parentSlug: 'batch-norm',
    parentId: activeEffort.id,
    state: 'out_of_scope',
    body: '已明确本地优先，不纳入云端实时协同同步。',
  })

  // 4. Out-of-scope memory file
  await writeFile(
    join(ws, '.phytory', 'out-of-scope', 'external-im-bot.md'),
    [
      '---',
      'title: 外部聊天群机器人自动推送',
      'concept_slug: external-im-bot',
      'category: enhancement',
      'status: active',
      'related_triage_ids:',
      '  - tri-old01',
      '---',
      '',
      '# 外部聊天群机器人自动推送',
      '',
      '## Rationale',
      '',
      '不在本地离线科研工作台内内置外部聊天群自动发消息机器人。',
      '',
      '## Prior requests',
      '',
      '- 2026-11-01 `tri-old01` 增加微信群自动推送周报',
      '',
    ].join('\n'),
    'utf8',
  )

  // Reject empty query
  await assert.rejects(
    () => runTriageDeduplication(ws, { title: '', body: '   ' }),
    err => err instanceof HostRouteError && err.status === 400,
  )

  // Query 1: hits codebase + active work item
  const codeAndWork = await runTriageDeduplication(ws, {
    title: '批处理 quantile 归一化脚本与评估',
    body: '希望在 pipeline 里新增 normalize_batch_quantile 批处理归一化分析。',
  })
  assert.ok(codeAndWork.hits.codebase.some(h => h.relativePath === 'pipeline/batch_normalizer.py'))
  assert.ok(codeAndWork.hits.workItems.some(h => h.id === activeDecision.id))

  // Query 2: hits out-of-scope memory
  const oosMemRes = await runTriageDeduplication(ws, {
    title: '外部聊天群机器人自动推送周报',
    body: '想每天自动往外部聊天群推送科研进展。',
  })
  assert.ok(oosMemRes.hits.outOfScopeMemory.some(h => h.slug === 'external-im-bot'))
  assert.equal(oosMemRes.classification.recommendedState, 'wontfix')
  assert.equal(oosMemRes.classification.recommendedWontfixReason, 'out-of-scope')

  // Query 3: hits out_of_scope decision ticket
  const oosDecRes = await runTriageDeduplication(ws, {
    title: '增加云端多人实时协同同步画布',
    body: '多人通过云端实时协同同步画布节点。',
  })
  assert.ok(oosDecRes.hits.outOfScopeDecisions.some(h => h.id === oosDecision.id))
  assert.equal(oosDecRes.classification.recommendedState, 'wontfix')
  assert.equal(oosDecRes.classification.recommendedWontfixReason, 'out-of-scope')

  // Query 4: hits effort.outOfScopeItems
  const effortOosRes = await runTriageDeduplication(ws, {
    title: '移动端离线语音转录插件支持',
    body: '希望支持移动端离线语音转录插件能力。',
  })
  assert.ok(effortOosRes.hits.outOfScopeDecisions.some(h => h.id === `${activeEffort.id}:oos-1`))

  // Hydrates title/body from workItemId when omitted
  const { item: seeded } = await intakeTriageItem(ws, {
    title: '外部聊天群机器人自动推送周报',
    body: '想每天自动往外部聊天群推送科研进展。',
  })
  const byId = await runTriageDeduplication(ws, { workItemId: seeded.id })
  assert.equal(byId.query.title, seeded.title)
  assert.ok(byId.hits.outOfScopeMemory.some(h => h.slug === 'external-im-bot'))
})

test('finalizeTriageItem & upsertOutOfScopeMemory aggregate out-of-scope rejections, skip memory on already-implemented, and append Triage Notes', async (t) => {
  const ws = await withTempWorkspace(t, { prefix: 'phytory-triage-store-finalize-' })

  // Direct upsertOutOfScopeMemory creates then appends cleanly
  const createdOos = await upsertOutOfScopeMemory(ws, {
    conceptSlug: 'direct-concept',
    conceptTitle: '直接写入排除概念',
    category: 'enhancement',
    rationale: '超出本地范围',
    triageItem: { id: 'tri-dir1', title: '初始请求', relativePath: '.phytory/work/triage/00-init.md' },
  })
  assert.equal(createdOos.appended, false)
  assert.equal(createdOos.relativePath, '.phytory/out-of-scope/direct-concept.md')

  const appendedOos = await upsertOutOfScopeMemory(ws, {
    conceptSlug: 'direct-concept',
    conceptTitle: '直接写入排除概念',
    category: 'enhancement',
    rationale: '再次请求',
    triageItem: { id: 'tri-dir2', title: '二次请求', relativePath: '.phytory/work/triage/00-second.md' },
  })
  assert.equal(appendedOos.appended, true)

  // 1. Reject enhancement as out-of-scope -> creates concept file & structured Brief
  const { item: t1 } = await intakeTriageItem(ws, {
    title: '增加内置社交动态流页面',
    body: '希望在工作台里加入团队社交动态流。',
  })
  const fin1 = await finalizeTriageItem(ws, t1.id, {
    expectedEtag: t1.etag,
    category: 'enhancement',
    state: 'wontfix',
    wontfixReason: 'out-of-scope',
    conceptSlug: 'social-feed',
    conceptTitle: '内置团队社交动态流',
    rationale: 'Phytory 聚焦本地科研思维画布与工作项真源，不建设社交信息流功能。',
    brief: {
      background: '用户提议在工作台内建社交动态流。',
      verification: '对照产品边界确认超出本地优先工作台范围。',
      nextStep: '关闭并写入排除记忆。',
    },
  })
  assert.equal(fin1.outOfScopeWritten, true)
  assert.equal(fin1.outOfScopePath, '.phytory/out-of-scope/social-feed.md')
  assert.equal(existsSync(join(ws, '.phytory', 'out-of-scope', 'social-feed.md')), true)
  assert.equal(fin1.item.triageMeta?.briefComplete, true)

  // 2. Reject related research-lead under same concept -> appends Prior requests
  const { item: t2 } = await intakeTriageItem(ws, {
    title: '合作者希望在工作台增加课题组动态流订阅',
    body: '方便刷课题组每日动态。',
  })
  const fin2 = await finalizeTriageItem(ws, t2.id, {
    expectedEtag: t2.etag,
    category: 'research-lead',
    state: 'wontfix',
    wontfixReason: 'out-of-scope',
    conceptSlug: 'social-feed',
    conceptTitle: '内置团队社交动态流',
    rationale: '重复触及社交动态流边界，维持不纳入决定。',
  })
  assert.equal(fin2.outOfScopeWritten, true)
  const oosRaw = await readFile(join(ws, '.phytory', 'out-of-scope', 'social-feed.md'), 'utf8')
  const oosParsed = parseMarkdownFrontmatter(oosRaw)
  assert.equal(oosParsed.ok, true)
  assert.deepEqual(oosParsed.frontmatter.related_triage_ids, [t1.id, t2.id])
  assert.match(oosRaw, /## Prior requests/)

  // 3. Close enhancement as already-implemented -> NEVER writes out-of-scope memory
  const oosFilesBefore = (await readdir(join(ws, '.phytory', 'out-of-scope'))).sort()
  const { item: t3 } = await intakeTriageItem(ws, {
    title: '支持导出带 SHA-256 溯源的统计图表',
    body: '希望图表包含数据校验摘要。',
  })
  const fin3 = await finalizeTriageItem(ws, t3.id, {
    expectedEtag: t3.etag,
    category: 'enhancement',
    state: 'wontfix',
    wontfixReason: 'already-implemented',
    existingImplementationRef: 'pipeline/stat_charts.py',
    rationale: '现行 stat_charts.py 已经输出带 data_sha256 的 analysis-chart/1 信封。',
  })
  assert.equal(fin3.outOfScopeWritten, false)
  assert.equal(fin3.outOfScopePath, null)
  assert.deepEqual((await readdir(join(ws, '.phytory', 'out-of-scope'))).sort(), oosFilesBefore)
  assert.match(fin3.item.body, /pipeline\/stat_charts\.py/)
  assert.match(fin3.item.body, /不写入排除记忆/)
  assert.equal(fin3.item.triageMeta?.wontfixReason, 'already-implemented')

  // 4. needs-info appends structured Triage Notes without creating questionnaire artifacts
  const { item: t4 } = await intakeTriageItem(ws, {
    title: '合作者要求补跑对照组检验但未说明分组口径',
    body: '邮件里只提到补跑对照组，缺少具体的剔除条件。',
  })
  const fin4 = await finalizeTriageItem(ws, t4.id, {
    expectedEtag: t4.etag,
    category: 'research-lead',
    state: 'needs-info',
    triageNotes: {
      confirmedFacts: ['当前数据表位于 data/cohort_v2.csv', '主实验沿用双侧检验'],
      openQuestions: ['低质量样本的剔除阈值是 5% 还是 10%？', '是否需要保留批次 1 作为对照？'],
    },
  })
  assert.equal(fin4.item.state, 'needs-info')
  assert.match(fin4.item.body, /## Triage Notes/)
  assert.match(fin4.item.body, /### 已确认事实/)
  assert.match(fin4.item.body, /### 待补充问题/)
  assert.match(fin4.item.body, /低质量样本的剔除阈值/)
  assert.equal(existsSync(join(ws, '.phytory', 'artifacts', 'questionnaires')), false)

  // Validation guards: 404 missing, 400 non-triage item, 400 invalid state/wontfixReason
  const effort = await createWorkItem(ws, { kind: 'effort', title: 'Not Triage', slug: 'not-triage' })
  await assert.rejects(
    () => finalizeTriageItem(ws, 'tri-missing', { state: 'ready-for-agent' }),
    err => err instanceof HostRouteError && err.status === 404,
  )
  await assert.rejects(
    () => finalizeTriageItem(ws, effort.id, { state: 'ready-for-agent' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    () => finalizeTriageItem(ws, t4.id, { state: 'done' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    () => finalizeTriageItem(ws, t4.id, { state: 'wontfix', wontfixReason: 'invalid-reason' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
})

test('transitionTriageExit handles all four exits, avoids effort slug collisions, and enforces 5-state isolation', async (t) => {
  const ws = await withTempWorkspace(t, { prefix: 'phytory-triage-store-exit-' })

  // Path 1: Direct /implement (no empty shell spec created)
  const { item: tImpl } = await intakeTriageItem(ws, {
    title: '给工作项卡片标题增加复制 ID 按钮',
    body: '## Brief\n\n- **分类**：enhancement\n- **背景与范围**：单点 UI 小改进。',
    category: 'enhancement',
    state: 'ready-for-agent',
  })
  const implExit = await transitionTriageExit(ws, tImpl.id, { expectedEtag: tImpl.etag, target: 'implement' })
  assert.equal(implExit.target, 'implement')
  assert.equal(implExit.createdItem, null)
  assert.match(implExit.prefillPrompt, /^\/implement\b/)
  assert.equal((await scanPhytoryTruth(ws)).workItems.filter(w => w.kind === 'spec').length, 0)
  assert.equal(TRIAGE_STATES.includes(implExit.triageItem.state), true)

  // Path 2: Convert to Diagnostic Loop (/diagnosing-bugs)
  const { item: tBug } = await intakeTriageItem(ws, {
    title: '分析脚本在空值列上触发 ZeroDivisionError',
    body: '## Brief\n\n- **分类**：bug\n- **复现**：输入全空列触发除零异常。',
    category: 'bug',
    state: 'ready-for-agent',
  })
  const diagExit = await transitionTriageExit(ws, tBug.id, { expectedEtag: tBug.etag, target: 'diagnosing-bugs' })
  assert.equal(diagExit.createdItem.kind, 'diagnostic')
  assert.equal(diagExit.createdItem.state, 'open')
  assert.equal(diagExit.createdItem.redReproRecorded, false)
  assert.match(diagExit.createdItem.relativePath, /^\.phytory\/work\/diagnostics\/01-/)
  assert.equal(diagExit.triageItem.triageMeta?.closed, true)
  assert.equal(diagExit.triageItem.triageMeta?.exitTarget, 'diagnosing-bugs')
  assert.equal(diagExit.triageItem.triageMeta?.exitRef, diagExit.createdItem.id)
  assert.equal(TRIAGE_STATES.includes(diagExit.triageItem.state), true)

  // Path 3: Promote to Wayfinder Map (/wayfinder) + slug collision avoidance
  const { item: tWay1 } = await intakeTriageItem(ws, {
    title: '探索多组学跨队列整合分析框架',
    body: '涉及多个未知实验口径与数据源选型，需要分阶段破雾。',
    category: 'research-lead',
    state: 'ready-for-human',
  })
  const wayExit1 = await transitionTriageExit(ws, tWay1.id, {
    expectedEtag: tWay1.etag,
    target: 'wayfinder',
    effortSlug: 'multi-omics-map',
    destination: '确定多组学跨队列整合口径并产出冻结规格',
    initialFogItems: ['跨队列标准化方法选型', '缺失组学模态处理边界'],
  })
  assert.equal(wayExit1.createdItem.kind, 'effort')
  assert.equal(wayExit1.createdItem.slug, 'multi-omics-map')
  assert.equal(wayExit1.createdItem.fogItems?.length, 2)
  assert.equal(wayExit1.triageItem.triageMeta?.closed, true)
  assert.equal(TRIAGE_STATES.includes(wayExit1.triageItem.state), true)

  const { item: tWay2 } = await intakeTriageItem(ws, { title: '同类多组学二次探索' })
  const wayExit2 = await transitionTriageExit(ws, tWay2.id, {
    target: 'wayfinder',
    effortSlug: 'multi-omics-map',
  })
  assert.equal(wayExit2.createdItem.slug, 'multi-omics-map-2')
  assert.equal(wayExit2.triageItem.state, 'ready-for-human')

  // Path 4: Promote to /grill-with-docs
  const { item: tGrill } = await intakeTriageItem(ws, {
    title: '重新界定术语表里的批次校正与对照基线',
    body: '需要在单次深度立题中同步更新 GLOSSARY.md 与 ADR。',
    category: 'research-lead',
    state: 'ready-for-human',
  })
  const grillExit = await transitionTriageExit(ws, tGrill.id, {
    expectedEtag: tGrill.etag,
    target: 'grill-with-docs',
  })
  assert.equal(grillExit.createdItem, null)
  assert.match(grillExit.prefillPrompt, /^\/grill-with-docs\b/)
  assert.equal(grillExit.triageItem.triageMeta?.closed, true)
  assert.equal(grillExit.triageItem.triageMeta?.exitTarget, 'grill-with-docs')
  assert.equal(TRIAGE_STATES.includes(grillExit.triageItem.state), true)

  // Validation guards
  await assert.rejects(
    () => transitionTriageExit(ws, tGrill.id, { target: 'nonexistent-exit' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    () => transitionTriageExit(ws, 'tri-missing', { target: 'implement' }),
    err => err instanceof HostRouteError && err.status === 404,
  )
  await assert.rejects(
    () => transitionTriageExit(ws, wayExit1.createdItem.id, { target: 'implement' }),
    err => err instanceof HostRouteError && err.status === 400,
  )
})
