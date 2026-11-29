import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import { TRIAGE_STATES } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import { createWorkItem, initPhytoryWorkspace } from './phytory-store.mjs'
import { createPhytoryTriageHandler } from './phytory-triage.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

async function startTriageServer(workspaceRoot, workspaceId = 'ws-triage') {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => (id === workspaceId ? { id: workspaceId, path: workspaceRoot, title: 'Triage Test WS' } : undefined),
          list: () => [{ id: workspaceId, path: workspaceRoot, title: 'Triage Test WS' }],
        }
      }
      return undefined
    },
  }
  const triage = createPhytoryTriageHandler(ctx, { mountPrefix: '/thoughtdag' })
  const server = createServer((req, res) => {
    void triage.handler(req, res)
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}/thoughtdag/api/phytory-triage`

  const post = async (path, body) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        origin: `http://127.0.0.1:${port}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    const payload = await res.json()
    return { status: res.status, payload }
  }

  return {
    post,
    close: () => new Promise(resolveClose => server.close(resolveClose)),
  }
}

test('triage HTTP intake assigns sequential filenames under .phytory/work/triage/ and enforces strict 5-state domain', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'phytory-triage-intake-'))
  const srv = await startTriageServer(ws)
  try {
    const first = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '审稿人要求核对批次归一化脚本',
      body: '合作者反馈批次 3 的中位数偏移明显，希望先核对。',
    })
    assert.equal(first.status, 201)
    assert.equal(first.payload.item.kind, 'triage')
    assert.equal(first.payload.item.state, 'needs-triage')
    assert.match(first.payload.item.relativePath, /^\.phytory\/work\/triage\/01-/)

    const second = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: 'CSV 导入缺少 UTF-8 BOM 兼容导致报错',
      body: '复现命令：node scripts/import.mjs sample-bom.csv，报 TypeError。',
      category: 'bug',
      state: 'ready-for-agent',
    })
    assert.equal(second.status, 201)
    assert.match(second.payload.item.relativePath, /^\.phytory\/work\/triage\/02-/)
    assert.equal(second.payload.item.state, 'ready-for-agent')
    assert.equal(second.payload.item.triageMeta?.category, 'bug')

    // Reject planning/execution states in triage domain
    const invalid = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '非法状态测试',
      state: 'open',
    })
    assert.equal(invalid.status, 400)
  } finally {
    await srv.close()
    await rm(ws, { recursive: true, force: true })
  }
})

test('POST /analyze deduplicates simultaneously across codebase, active work items, out-of-scope memory, and out_of_scope decisions', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'phytory-triage-dedup-'))
  const srv = await startTriageServer(ws)
  try {
    await initPhytoryWorkspace(ws)

    // 1. Existing codebase file
    await mkdir(join(ws, 'pipeline'), { recursive: true })
    await writeFile(
      join(ws, 'pipeline', 'batch_normalizer.py'),
      'def normalize_batch_quantile(matrix):\n    """Quantile batch normalization for cohort matrices."""\n    return matrix\n',
      'utf8',
    )

    // 2. Active work item
    const activeSlice = await createWorkItem(ws, {
      kind: 'effort',
      title: '批处理归一化探索',
      slug: 'batch-norm',
      destination: '统一跨批次矩阵口径',
    })
    const activeDecision = await createWorkItem(ws, {
      kind: 'decision',
      title: '批处理 quantile 归一化基线评估',
      parentSlug: 'batch-norm',
      parentId: activeSlice.id,
      state: 'open',
      body: '比较 quantile normalization 与 z-score 在多批次样本上的表现。',
    })

    // 3. Decision ticket with state: out_of_scope
    const oosDecision = await createWorkItem(ws, {
      kind: 'decision',
      title: '云端多人实时协同同步画布',
      parentSlug: 'batch-norm',
      parentId: activeSlice.id,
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

    // Query 1: hits codebase + active work item
    const codeAndWork = await srv.post('/analyze', {
      workspaceId: 'ws-triage',
      title: '批处理 quantile 归一化脚本与评估',
      body: '希望在 pipeline 里新增 normalize_batch_quantile 批处理归一化分析。',
    })
    assert.equal(codeAndWork.status, 200)
    assert.ok(codeAndWork.payload.hits.codebase.some(h => h.relativePath === 'pipeline/batch_normalizer.py'))
    assert.ok(codeAndWork.payload.hits.workItems.some(h => h.id === activeDecision.id))

    // Query 2: hits out-of-scope memory
    const oosMemRes = await srv.post('/analyze', {
      workspaceId: 'ws-triage',
      title: '外部聊天群机器人自动推送周报',
      body: '想每天自动往外部聊天群推送科研进展。',
    })
    assert.equal(oosMemRes.status, 200)
    assert.ok(oosMemRes.payload.hits.outOfScopeMemory.some(h => h.slug === 'external-im-bot'))
    assert.equal(oosMemRes.payload.classification.recommendedState, 'wontfix')
    assert.equal(oosMemRes.payload.classification.recommendedWontfixReason, 'out-of-scope')

    // Query 3: hits out_of_scope decision ticket
    const oosDecRes = await srv.post('/analyze', {
      workspaceId: 'ws-triage',
      title: '增加云端多人实时协同同步画布',
      body: '多人通过云端实时协同同步画布节点。',
    })
    assert.equal(oosDecRes.status, 200)
    assert.ok(oosDecRes.payload.hits.outOfScopeDecisions.some(h => h.id === oosDecision.id))
    assert.equal(oosDecRes.payload.classification.recommendedState, 'wontfix')
    assert.equal(oosDecRes.payload.classification.recommendedWontfixReason, 'out-of-scope')
  } finally {
    await srv.close()
    await rm(ws, { recursive: true, force: true })
  }
})

test('wontfix rejection creates/appends .phytory/out-of-scope/<concept>.md while already-implemented closure NEVER writes out-of-scope memory', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'phytory-triage-oos-'))
  const srv = await startTriageServer(ws)
  try {
    // 1. Reject enhancement as out-of-scope -> creates concept file
    const t1 = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '增加内置社交动态流页面',
      body: '希望在工作台里加入团队社交动态流。',
    })
    const fin1 = await srv.post('/finalize', {
      workspaceId: 'ws-triage',
      workItemId: t1.payload.item.id,
      expectedEtag: t1.payload.item.etag,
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
    assert.equal(fin1.status, 200)
    assert.equal(fin1.payload.outOfScopeWritten, true)
    assert.equal(fin1.payload.outOfScopePath, '.phytory/out-of-scope/social-feed.md')
    assert.equal(existsSync(join(ws, '.phytory', 'out-of-scope', 'social-feed.md')), true)

    // 2. Reject a related research-lead under the same concept -> appends Prior requests
    const t2 = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '合作者希望在工作台增加课题组动态流订阅',
      body: '方便刷课题组每日动态。',
    })
    const fin2 = await srv.post('/finalize', {
      workspaceId: 'ws-triage',
      workItemId: t2.payload.item.id,
      expectedEtag: t2.payload.item.etag,
      category: 'research-lead',
      state: 'wontfix',
      wontfixReason: 'out-of-scope',
      conceptSlug: 'social-feed',
      conceptTitle: '内置团队社交动态流',
      rationale: '重复触及社交动态流边界，维持不纳入决定。',
    })
    assert.equal(fin2.status, 200)
    assert.equal(fin2.payload.outOfScopeWritten, true)
    const oosRaw = await readFile(join(ws, '.phytory', 'out-of-scope', 'social-feed.md'), 'utf8')
    const oosParsed = parseMarkdownFrontmatter(oosRaw)
    assert.equal(oosParsed.ok, true)
    assert.deepEqual(oosParsed.frontmatter.related_triage_ids, [t1.payload.item.id, t2.payload.item.id])
    assert.match(oosRaw, new RegExp(t1.payload.item.id))
    assert.match(oosRaw, new RegExp(t2.payload.item.id))
    assert.match(oosRaw, /## Prior requests/)

    // 3. Close enhancement as already-implemented -> MUST NOT write out-of-scope memory
    const oosFilesBefore = (await readdir(join(ws, '.phytory', 'out-of-scope'))).sort()
    const t3 = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '支持导出带 SHA-256 溯源的统计图表',
      body: '希望图表包含数据校验摘要。',
    })
    const fin3 = await srv.post('/finalize', {
      workspaceId: 'ws-triage',
      workItemId: t3.payload.item.id,
      expectedEtag: t3.payload.item.etag,
      category: 'enhancement',
      state: 'wontfix',
      wontfixReason: 'already-implemented',
      existingImplementationRef: 'pipeline/stat_charts.py',
      rationale: '现行 stat_charts.py 已经输出带 data_sha256 的 analysis-chart/1 信封。',
    })
    assert.equal(fin3.status, 200)
    assert.equal(fin3.payload.outOfScopeWritten, false)
    assert.equal(fin3.payload.outOfScopePath, null)
    const oosFilesAfter = (await readdir(join(ws, '.phytory', 'out-of-scope'))).sort()
    assert.deepEqual(oosFilesAfter, oosFilesBefore)
    assert.match(fin3.payload.item.body, /pipeline\/stat_charts\.py/)
    assert.match(fin3.payload.item.body, /不写入排除记忆/)
    assert.equal(fin3.payload.item.triageMeta?.wontfixReason, 'already-implemented')
    assert.equal(fin3.payload.item.triageMeta?.existingImplementationRef, 'pipeline/stat_charts.py')
  } finally {
    await srv.close()
    await rm(ws, { recursive: true, force: true })
  }
})

test('needs-info appends structured Triage Notes and derives a Discovery Questionnaire linked to the triage item', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'phytory-triage-notes-'))
  const srv = await startTriageServer(ws)
  try {
    const t1 = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '合作者要求补跑对照组检验但未说明分组口径',
      body: '邮件里只提到补跑对照组，缺少具体的剔除条件。',
    })
    const fin = await srv.post('/finalize', {
      workspaceId: 'ws-triage',
      workItemId: t1.payload.item.id,
      expectedEtag: t1.payload.item.etag,
      category: 'research-lead',
      state: 'needs-info',
      triageNotes: {
        confirmedFacts: ['当前数据表位于 data/cohort_v2.csv', '主实验沿用双侧检验'],
        openQuestions: ['低质量样本的剔除阈值是 5% 还是 10%？', '是否需要保留批次 1 作为对照？'],
      },
    })
    assert.equal(fin.status, 200)
    assert.equal(fin.payload.item.state, 'needs-info')
    assert.match(fin.payload.item.body, /## Triage Notes/)
    assert.match(fin.payload.item.body, /### 已确认事实/)
    assert.match(fin.payload.item.body, /### 待补充问题/)
    assert.match(fin.payload.item.body, /低质量样本的剔除阈值/)

    const qRes = await srv.post('/questionnaire', {
      workspaceId: 'ws-triage',
      workItemId: t1.payload.item.id,
      confirmedFacts: ['当前数据表位于 data/cohort_v2.csv'],
      openQuestions: ['低质量样本的剔除阈值是 5% 还是 10%？', '是否需要保留批次 1 作为对照？'],
    })
    assert.equal(qRes.status, 201)
    assert.equal(qRes.payload.artifact.category, 'questionnaires')
    assert.deepEqual(qRes.payload.artifact.workItemIds, [t1.payload.item.id])
    assert.equal(existsSync(join(ws, qRes.payload.artifact.relativePath)), true)
    assert.ok(qRes.payload.snapshot.artifacts.some(a => a.relativePath === qRes.payload.artifact.relativePath))
  } finally {
    await srv.close()
    await rm(ws, { recursive: true, force: true })
  }
})

test('exit transitions support direct /implement, /diagnosing-bugs conversion, /wayfinder promotion, and /grill-with-docs while keeping triage state strictly in 5-state domain', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'phytory-triage-exit-'))
  const srv = await startTriageServer(ws)
  try {
    // Path 1: Direct /implement (no empty shell spec created!)
    const tImpl = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '给工作项卡片标题增加复制 ID 按钮',
      body: '## Brief\n\n- **分类**：enhancement\n- **背景与范围**：单点 UI 小改进。',
      category: 'enhancement',
      state: 'ready-for-agent',
    })
    const implExit = await srv.post('/transition', {
      workspaceId: 'ws-triage',
      workItemId: tImpl.payload.item.id,
      expectedEtag: tImpl.payload.item.etag,
      target: 'implement',
    })
    assert.equal(implExit.status, 200)
    assert.equal(implExit.payload.target, 'implement')
    assert.equal(implExit.payload.createdItem, null)
    assert.match(implExit.payload.prefillPrompt, /^\/implement\b/)
    assert.equal(implExit.payload.snapshot.workItems.filter(w => w.kind === 'spec').length, 0)
    assert.equal(TRIAGE_STATES.includes(implExit.payload.triageItem.state), true)

    // Path 2: One-click convert to Diagnostic Loop (/diagnosing-bugs)
    const tBug = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '分析脚本在空值列上触发 ZeroDivisionError',
      body: '## Brief\n\n- **分类**：bug\n- **复现**：输入全空列触发除零异常。',
      category: 'bug',
      state: 'ready-for-agent',
    })
    const diagExit = await srv.post('/transition', {
      workspaceId: 'ws-triage',
      workItemId: tBug.payload.item.id,
      expectedEtag: tBug.payload.item.etag,
      target: 'diagnosing-bugs',
    })
    assert.equal(diagExit.status, 200)
    assert.equal(diagExit.payload.createdItem.kind, 'diagnostic')
    assert.equal(diagExit.payload.createdItem.state, 'open')
    assert.equal(diagExit.payload.createdItem.redReproRecorded, false)
    assert.match(diagExit.payload.createdItem.relativePath, /^\.phytory\/work\/diagnostics\/01-/)
    assert.equal(diagExit.payload.triageItem.triageMeta?.closed, true)
    assert.equal(diagExit.payload.triageItem.triageMeta?.exitTarget, 'diagnosing-bugs')
    assert.equal(diagExit.payload.triageItem.triageMeta?.exitRef, diagExit.payload.createdItem.id)
    assert.equal(TRIAGE_STATES.includes(diagExit.payload.triageItem.state), true)

    // Path 3: Explicit promotion to Wayfinder Map (/wayfinder)
    const tWay = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '探索多组学跨队列整合分析框架',
      body: '涉及多个未知实验口径与数据源选型，需要分阶段破雾。',
      category: 'research-lead',
      state: 'ready-for-human',
    })
    const wayExit = await srv.post('/transition', {
      workspaceId: 'ws-triage',
      workItemId: tWay.payload.item.id,
      expectedEtag: tWay.payload.item.etag,
      target: 'wayfinder',
      destination: '确定多组学跨队列整合口径并产出冻结规格',
      initialFogItems: ['跨队列标准化方法选型', '缺失组学模态处理边界'],
    })
    assert.equal(wayExit.status, 200)
    assert.equal(wayExit.payload.createdItem.kind, 'effort')
    assert.equal(wayExit.payload.createdItem.state, 'open')
    assert.match(wayExit.payload.createdItem.relativePath, /^\.phytory\/work\/efforts\/.+\/map\.md$/)
    assert.equal(wayExit.payload.createdItem.fogItems?.length, 2)
    assert.equal(wayExit.payload.triageItem.triageMeta?.closed, true)
    assert.equal(wayExit.payload.triageItem.triageMeta?.exitTarget, 'wayfinder')
    assert.equal(wayExit.payload.triageItem.triageMeta?.exitRef, wayExit.payload.createdItem.id)
    assert.equal(TRIAGE_STATES.includes(wayExit.payload.triageItem.state), true)

    // Path 4: Explicit promotion to /grill-with-docs
    const tGrill = await srv.post('/intake', {
      workspaceId: 'ws-triage',
      title: '重新界定术语表里的批次校正与对照基线',
      body: '需要在单次深度立题中同步更新 GLOSSARY.md 与 ADR。',
      category: 'research-lead',
      state: 'ready-for-human',
    })
    const grillExit = await srv.post('/transition', {
      workspaceId: 'ws-triage',
      workItemId: tGrill.payload.item.id,
      expectedEtag: tGrill.payload.item.etag,
      target: 'grill-with-docs',
    })
    assert.equal(grillExit.status, 200)
    assert.equal(grillExit.payload.createdItem, null)
    assert.match(grillExit.payload.prefillPrompt, /^\/grill-with-docs\b/)
    assert.equal(grillExit.payload.triageItem.triageMeta?.closed, true)
    assert.equal(grillExit.payload.triageItem.triageMeta?.exitTarget, 'grill-with-docs')
    assert.equal(TRIAGE_STATES.includes(grillExit.payload.triageItem.state), true)
  } finally {
    await srv.close()
    await rm(ws, { recursive: true, force: true })
  }
})

test('.dsh/skills/triage/SKILL.md meets Phytory Skills catalog constraints and progressive disclosure', async () => {
  const skillPath = join(REPO_ROOT, '.dsh', 'skills', 'triage', 'SKILL.md')
  const refPath = join(REPO_ROOT, '.dsh', 'skills', 'triage', 'references', 'triage-workflow.md')
  assert.equal(existsSync(skillPath), true, 'SKILL.md must exist')
  assert.equal(existsSync(refPath), true, 'references/triage-workflow.md must exist')
  assert.ok(statSync(skillPath).size < 5120, 'SKILL.md must stay under 5120 bytes')

  const raw = await readFile(skillPath, 'utf8')
  const parsed = parseMarkdownFrontmatter(raw)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.frontmatter.name, 'triage')
  assert.equal(parsed.frontmatter['disable-model-invocation'], true)
  assert.equal(parsed.frontmatter['user-invocable'], true)
  assert.ok(typeof parsed.frontmatter.description === 'string' && parsed.frontmatter.description.length <= 500)
  assert.match(parsed.frontmatter.description, /[\u4e00-\u9fff]/)
  assert.match(parsed.frontmatter.description, /[A-Za-z]/)
  assert.match(parsed.body, /references\/triage-workflow\.md/)
})
