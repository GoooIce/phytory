import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_CSP,
} from '../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs'
import { PHYTORY_TEACH_API_BASE } from '../../packages/workbench-protocols/src/phytory-teach-contract.mjs'
import { undoDomainDocReceipt } from './phytory-domain-docs.mjs'
import { runWaitWhatReadOnly } from './phytory-handoff.mjs'
import { initPhytoryWorkspace, scanPhytoryTruth } from './phytory-store.mjs'
import { createPhytoryTeachHandler } from './phytory-teach.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

async function withTempWorkspace(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-teach-host-'))
  try {
    await initPhytoryWorkspace(dir)
    await writeFile(
      join(dir, 'GLOSSARY.md'),
      [
        '# 项目术语表',
        '',
        '## Language',
        '',
        '### 核心概念',
        '',
        '**前沿（Frontier）**:',
        '所有前置依赖均已结案、尚未认领且当前可直接推进的开放项集合。',
        '_Avoid_: 待办列表',
        '',
      ].join('\n'),
      'utf8',
    )
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function withTeachServer(wsDir, fn) {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return { get: (id) => (id === 'ws-teach' ? { id: 'ws-teach', path: wsDir } : undefined) }
      }
      return undefined
    },
  }
  const { handler } = createPhytoryTeachHandler(ctx)
  const server = createServer(handler)
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  const reqJson = async (method, subpath, body) => {
    const res = await fetch(`${baseUrl}${PHYTORY_TEACH_API_BASE}${subpath}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        origin: baseUrl,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const data = await res.json().catch(() => null)
    return { status: res.status, data }
  }
  try {
    return await fn({ baseUrl, reqJson })
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose))
  }
}

test('.dsh/skills/teach/SKILL.md exists with valid user-only metadata, oil-tone bilingual copy, and strict boundaries', () => {
  const filePath = join(REPO_ROOT, '.dsh', 'skills', 'teach', 'SKILL.md')
  assert.equal(existsSync(filePath), true, `Missing skill file: ${filePath}`)
  const sizeBytes = statSync(filePath).size
  assert.ok(sizeBytes < 5120, `teach SKILL.md is ${sizeBytes} bytes (limit 5120)`)

  const raw = readFileSync(filePath, 'utf8')
  const parsed = parseMarkdownFrontmatter(raw)
  assert.equal(parsed.ok, true)
  const fm = parsed.frontmatter

  assert.equal(fm.name, 'teach')
  assert.equal(fm['user-invocable'], true)
  assert.equal(fm['disable-model-invocation'], true)
  assert.match(fm.description, /[\u4e00-\u9fff]/)
  assert.match(fm.description, /[A-Za-z]/)

  for (const phrase of [
    '.phytory/artifacts/learning/',
    'MISSION.md',
    'teach:navigate-local',
    'teach:submit-quiz-summary',
    'GLOSSARY.md',
    '升格入项目术语表',
  ]) {
    assert.ok(parsed.body.includes(phrase), `teach SKILL.md must document "${phrase}"`)
  }
  assert.doesNotMatch(raw, /\/ask-hl\b/i)
  assert.doesNotMatch(raw, /cdn\.jsdelivr\.net|unpkg\.com|cdn\.tailwindcss\.com/i)
})

test('host /teach initializes full learning workspace, isolates from work DAG and root GLOSSARY.md, renders offline lessons, and guards paths', async () => {
  await withTempWorkspace(async (wsDir) => {
    const initialGlossary = await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8')

    await withTeachServer(wsDir, async ({ reqJson }) => {
      // 1. Initialize learning track
      const createRes = await reqJson('POST', '/tracks', {
        workspaceId: 'ws-teach',
        title: '贝叶斯 MCMC 采样',
        slug: 'bayesian-mcmc',
        mission: '从零理解后验分布、马尔可夫链收敛诊断与有效样本量',
        sourceNodeId: 'n-thought-root',
        sourceContext: '节点讨论：为什么采样链路需要预热期？',
      })
      assert.equal(createRes.status, 201)
      const track = createRes.data.track
      assert.equal(track.slug, 'bayesian-mcmc')
      assert.equal(track.sourceNodeId, 'n-thought-root')
      assert.equal(track.lessons.length, 2)
      assert.equal(track.references.length, 1)
      assert.equal(track.records.length, 1)
      assert.ok(track.localGlossary.length >= 2)

      // Verify full directory layout exists on disk
      const rootDir = join(wsDir, '.phytory', 'artifacts', 'learning', 'bayesian-mcmc')
      for (const rel of [
        'MISSION.md',
        'RESOURCES.md',
        'NOTES.md',
        'glossary.md',
        'learning-records/0001-baseline.md',
        'lessons/0001-foundations.html',
        'lessons/0002-practice.html',
        'reference/cheat-sheet.html',
        'assets/teach-theme.css',
        'assets/teach-widgets.js',
        'assets/zpd-diagram.svg',
      ]) {
        assert.equal(existsSync(join(rootDir, rel)), true, `Missing ${rel}`)
      }

      // Verify ZERO work items created, zero parse errors, and root GLOSSARY.md untouched
      const truth = await scanPhytoryTruth(wsDir, 'ws-teach')
      assert.equal(truth.workItems.length, 0)
      assert.equal(truth.parseErrors.length, 0)
      assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), initialGlossary)

      // 2. Render offline lesson with host ./assets/ assembly
      const renderRes = await reqJson('POST', '/tracks/bayesian-mcmc/render', {
        workspaceId: 'ws-teach',
        targetPath: 'lessons/0001-foundations.html',
      })
      assert.equal(renderRes.status, 200)
      assert.equal(renderRes.data.ok, true)
      assert.equal(renderRes.data.inlinedAssetCount, 3)
      assert.equal(renderRes.data.html.includes(OFFLINE_SANDBOX_CSP), true)
      assert.equal(renderRes.data.html.includes('phytoryTeachWidgets'), true)
      assert.equal(renderRes.data.html.includes('.teach-banner'), true)
      assert.equal(renderRes.data.html.includes('data:image/svg+xml;base64,'), true)

      // 3. Controlled navigation to reference/cheat-sheet.html works
      const refRes = await reqJson('POST', '/tracks/bayesian-mcmc/render', {
        workspaceId: 'ws-teach',
        targetPath: 'reference/cheat-sheet.html',
      })
      assert.equal(refRes.status, 200)
      assert.equal(refRes.data.targetPath, 'reference/cheat-sheet.html')

      // 4. Out-of-bounds navigation is strictly blocked with 403
      for (const badPath of ['../other/lessons/0001.html', '../../GLOSSARY.md', 'MISSION.md', 'assets/teach-widgets.js']) {
        const blockedRes = await reqJson('POST', '/tracks/bayesian-mcmc/render', {
          workspaceId: 'ws-teach',
          targetPath: badPath,
        })
        assert.equal(blockedRes.status, 403, `Expected 403 for ${badPath}`)
        assert.equal(blockedRes.data.code, 'TEACH_PATH_OUT_OF_BOUNDS')
      }

      // 5. Quiz summary handoff NEVER writes to disk silently
      const recordsBefore = await readdir(join(rootDir, 'learning-records'))
      const missionBefore = await readFile(join(rootDir, 'MISSION.md'), 'utf8')
      const quizHandoffRes = await reqJson('POST', '/tracks/bayesian-mcmc/quiz-handoff', {
        workspaceId: 'ws-teach',
        quizSummary: {
          channel: OFFLINE_SANDBOX_CHANNEL,
          type: 'teach:submit-quiz-summary',
          trackSlug: 'bayesian-mcmc',
          lessonId: '0001-foundations',
          score: 2,
          total: 2,
          masteredTerms: ['贝叶斯 MCMC 采样核心模型'],
          missedTopics: [],
          completedAt: '2026-11-29T13:00:00.000Z',
        },
      })
      assert.equal(quizHandoffRes.status, 200)
      assert.equal(quizHandoffRes.data.followup.wroteDisk, false)
      assert.deepEqual(await readdir(join(rootDir, 'learning-records')), recordsBefore)
      assert.equal(await readFile(join(rootDir, 'MISSION.md'), 'utf8'), missionBefore)

      // 6. Commit learning record requires explicit confirmed: true
      const unconfirmedRecord = await reqJson('POST', '/tracks/bayesian-mcmc/records', {
        workspaceId: 'ws-teach',
        lessonId: '0001-foundations',
        score: 2,
        total: 2,
        masteredTerms: ['贝叶斯 MCMC 采样核心模型'],
        confirmed: false,
      })
      assert.equal(unconfirmedRecord.status, 400)

      const confirmedRecord = await reqJson('POST', '/tracks/bayesian-mcmc/records', {
        workspaceId: 'ws-teach',
        lessonId: '0001-foundations',
        score: 2,
        total: 2,
        masteredTerms: ['贝叶斯 MCMC 采样核心模型'],
        nextLessonSuggestion: '进入第 2 课《实战边界与常见误区》并重点练习收敛诊断。',
        confirmed: true,
      })
      assert.equal(confirmedRecord.status, 201)
      assert.equal(confirmedRecord.data.track.records.length, 2)
      assert.equal(
        confirmedRecord.data.track.localGlossary.find((t) => t.term === '贝叶斯 MCMC 采样核心模型')?.mastered,
        true,
      )
      // Root GLOSSARY.md is STILL completely untouched
      assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), initialGlossary)
    })
  })
})

test('local glossary explicit promotion runs zero-impl check, conflict hard-block, atomic root GLOSSARY.md write, and aligns with #48 /wait-what', async () => {
  await withTempWorkspace(async (wsDir) => {
    const initialGlossary = await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8')

    await withTeachServer(wsDir, async ({ reqJson }) => {
      await reqJson('POST', '/tracks', {
        workspaceId: 'ws-teach',
        title: '统计诊断',
        slug: 'stat-diag',
      })

      // Add 3 local terms: (1) unmastered, (2) mastered with implementation detail, (3) mastered conflicting with root `前沿`, (4) mastered clean new term
      await reqJson('POST', '/tracks/stat-diag/glossary/terms', {
        workspaceId: 'ws-teach',
        term: '未掌握概念',
        definition: '用于验证尚未掌握时不允许直接升格入项目术语表的边界概念。',
        avoid: ['半成品术语'],
        mastered: false,
      })
      await reqJson('POST', '/tracks/stat-diag/glossary/terms', {
        workspaceId: 'ws-teach',
        term: '实现泄漏词条',
        definition: '调用 workbench/dsh/phytory-teach.mjs 里的 fetch() 并通过 SQLite 缓存。',
        avoid: [],
        mastered: true,
      })
      await reqJson('POST', '/tracks/stat-diag/glossary/terms', {
        workspaceId: 'ws-teach',
        term: '前沿（Frontier）',
        definition: '学习工作区里对前沿的局部学习口径，用来和主项目术语做对照。',
        avoid: ['随手列表'],
        mastered: true,
      })
      await reqJson('POST', '/tracks/stat-diag/glossary/terms', {
        workspaceId: 'ws-teach',
        term: '有效样本量（Effective Sample Size）',
        definition: '扣除自相关影响后，采样序列等价于独立样本的有效数量，用来判断估计误差是否达标。',
        avoid: ['总采样步数'],
        mastered: true,
      })

      // Verify adding local terms NEVER touched root GLOSSARY.md
      assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), initialGlossary)

      // Verify #48 `/wait-what` prioritizes local glossary and flags diff vs root GLOSSARY.md!
      const waitWhat = await runWaitWhatReadOnly({
        workspacePath: wsDir,
        query: '前沿是什么意思？',
        learningTrackSlug: 'stat-diag',
      })
      assert.equal(waitWhat.zeroDiskWrite, true)
      assert.equal(waitWhat.matchedTerms[0].source, 'learning-glossary')
      assert.equal(waitWhat.localDiffs.length, 1)

      // 1. Unmastered term rejected
      const unmasteredCheck = await reqJson('POST', '/tracks/stat-diag/glossary/promote-check', {
        workspaceId: 'ws-teach',
        term: '未掌握概念',
      })
      assert.equal(unmasteredCheck.status, 400)

      // 2. Implementation detail leaked definition rejected by zero-impl check
      const implCheck = await reqJson('POST', '/tracks/stat-diag/glossary/promote-check', {
        workspaceId: 'ws-teach',
        term: '实现泄漏词条',
      })
      assert.equal(implCheck.status, 422)
      assert.equal(implCheck.data.code, 'IMPLEMENTATION_DETAIL_REJECTED')

      // 3. Conflicting term with root GLOSSARY.md hard-blocks with 409 DOMAIN_DOC_CONFLICT
      const conflictPromote = await reqJson('POST', '/tracks/stat-diag/glossary/promote', {
        workspaceId: 'ws-teach',
        term: '前沿（Frontier）',
        confirmed: true,
      })
      assert.equal(conflictPromote.status, 409)
      assert.equal(conflictPromote.data.code, 'DOMAIN_DOC_CONFLICT')
      assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), initialGlossary)

      // Authorizing revision succeeds atomically and returns undoable receipt
      const authorizedPromote = await reqJson('POST', '/tracks/stat-diag/glossary/promote', {
        workspaceId: 'ws-teach',
        term: '前沿（Frontier）',
        confirmed: true,
        authorizeRevision: true,
      })
      assert.equal(authorizedPromote.status, 200)
      assert.equal(authorizedPromote.data.receipt.target, 'glossary')
      assert.equal(authorizedPromote.data.receipt.action, 'revise')
      const afterRevise = await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8')
      assert.match(afterRevise, /学习工作区里对前沿的局部学习口径/)

      // One-click undo via #39 restores root GLOSSARY.md exactly
      await undoDomainDocReceipt(wsDir, authorizedPromote.data.receipt.receiptId)
      assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), initialGlossary)

      // 4. Clean new mastered term passes check & promotes atomically when confirmed: true
      const cleanCheck = await reqJson('POST', '/tracks/stat-diag/glossary/promote-check', {
        workspaceId: 'ws-teach',
        term: '有效样本量（Effective Sample Size）',
      })
      assert.equal(cleanCheck.status, 200)
      assert.equal(cleanCheck.data.ok, true)
      assert.equal(cleanCheck.data.hasConflict, false)

      const cleanPromote = await reqJson('POST', '/tracks/stat-diag/glossary/promote', {
        workspaceId: 'ws-teach',
        term: '有效样本量（Effective Sample Size）',
        confirmed: true,
      })
      assert.equal(cleanPromote.status, 200)
      assert.equal(cleanPromote.data.receipt.target, 'glossary')
      assert.equal(cleanPromote.data.receipt.action, 'add')
      const finalGlossary = await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8')
      assert.match(finalGlossary, /有效样本量（Effective Sample Size）/)
      assert.equal(
        cleanPromote.data.track.localGlossary.find((t) => t.term === '有效样本量（Effective Sample Size）')?.promoted,
        true,
      )
    })
  })
})
