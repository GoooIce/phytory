import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import { createSubagentQueueCoordinator } from './subagents.mjs'
import { initPhytoryWorkspace } from './phytory-store.mjs'
import { createPhytoryChiefHandler } from './phytory-chief.mjs'

const execFileAsync = promisify(execFile)

async function initRealGitRepo(dir) {
  await execFileAsync('git', ['init'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.name', 'Phytory Test'], { cwd: dir })
  await writeFile(join(dir, 'README.md'), '# Test Workspace\n', 'utf8')
  await execFileAsync('git', ['add', 'README.md'], { cwd: dir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir })
}

async function startChiefTestServer(wsDir, { subagentFail = false } = {}) {
  const createdSessions = []
  const dispatchedSubagents = []
  const coordinator = createSubagentQueueCoordinator({
    runner: async (job) => {
      dispatchedSubagents.push(job)
      if (subagentFail) throw new Error('simulated subagent failure')
      return { sessionId: `sub-chief-${dispatchedSubagents.length}`, summary: `completed:${job.prompt.slice(0, 30)}` }
    },
  })

  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === 'ws-chief' ? { id: 'ws-chief', path: wsDir, title: 'Chief WS' } : undefined),
          list: () => [{ id: 'ws-chief', path: wsDir, title: 'Chief WS' }],
        }
      }
      if (name === 'sessionController') {
        return {
          async create(opts) {
            const sessionId = `chief-fresh-${createdSessions.length + 1}`
            createdSessions.push({ sessionId, ...opts })
            return { sessionId }
          },
          async prompt() {
            return { accepted: true }
          },
        }
      }
      return undefined
    },
  }

  const { handler } = createPhytoryChiefHandler(ctx, { subagentCoordinator: coordinator })
  const server = createServer((req, res) => handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}/thoughtdag/api/phytory-chief`

  async function reqJson(method, path, body) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        origin: `http://127.0.0.1:${port}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    return { status: res.status, data: await res.json() }
  }

  return {
    reqJson,
    createdSessions,
    dispatchedSubagents,
    async close() {
      coordinator.dispose()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

test('Chief of Staff enforces workspace singleton + optional per-map topic chief sharing .phytory/wiki/', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-chief-single-'))
  try {
    await initPhytoryWorkspace(wsDir)
    const srv = await startChiefTestServer(wsDir)
    try {
      const first = await srv.reqJson('POST', '/ensure', { workspaceId: 'ws-chief', scope: 'workspace' })
      assert.equal(first.status, 200)
      assert.equal(first.data.chief.scope, 'workspace')
      assert.equal(first.data.chief.nodeId, 'chief-of-staff:workspace:ws-chief')
      assert.equal(first.data.chief.wikiIndexPath, '.phytory/wiki/index.md')

      // Ensuring workspace chief again returns the exact same singleton
      const second = await srv.reqJson('POST', '/ensure', { workspaceId: 'ws-chief', scope: 'workspace' })
      assert.equal(second.status, 200)
      assert.equal(second.data.chief.chiefId, first.data.chief.chiefId)
      assert.equal(second.data.chief.nodeId, first.data.chief.nodeId)

      // Deriving an explicit per-map topic chief shares `.phytory/wiki/`
      const mapChief = await srv.reqJson('POST', '/ensure', {
        workspaceId: 'ws-chief',
        scope: 'map',
        effortSlug: 'batch-drift',
        title: '课题主控 · 批次漂移治理',
      })
      assert.equal(mapChief.status, 200)
      assert.equal(mapChief.data.chief.scope, 'map')
      assert.equal(mapChief.data.chief.effortSlug, 'batch-drift')
      assert.equal(mapChief.data.chief.nodeId, 'chief-of-staff:map:ws-chief:batch-drift')
      assert.equal(mapChief.data.chief.wikiIndexPath, '.phytory/wiki/index.md')

      const stateRes = await srv.reqJson('GET', '/state?workspaceId=ws-chief')
      assert.equal(stateRes.status, 200)
      assert.equal(stateRes.data.workspaceChief.nodeId, 'chief-of-staff:workspace:ws-chief')
      assert.equal(stateRes.data.mapChiefs.length, 1)
      assert.equal(stateRes.data.mapChiefs[0].effortSlug, 'batch-drift')
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('Chief of Staff requires wiki/index.md read, auto-delegates only read-only AFK tasks, and gates writes/user-only/schedules behind human click', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-chief-policy-'))
  try {
    await initPhytoryWorkspace(wsDir)
    await writeFile(join(wsDir, '.phytory', 'wiki', 'architecture.md'), [
      '---',
      'title: 架构备忘',
      'status: stale',
      'anchors:',
      '  work_item_ids: [dec-missing]',
      '---',
      '',
      '## 2026-03-01 — 初始记录',
      '',
      '- 需要巡检的旧锚点。',
    ].join('\n'), 'utf8')

    const srv = await startChiefTestServer(wsDir)
    try {
      await srv.reqJson('POST', '/ensure', { workspaceId: 'ws-chief', scope: 'workspace' })

      // 1. Strict wiki/index.md read guard when caller requests explicit check before reading
      const unreadBlocked = await srv.reqJson('POST', '/delegate', {
        workspaceId: 'ws-chief',
        kind: 'wiki-lint',
        readOnly: true,
        requireExplicitWikiRead: true,
        prompt: '巡检工作区百科过期锚点',
      })
      assert.equal(unreadBlocked.status, 412)
      assert.equal(unreadBlocked.data.code, 'WIKI_INDEX_NOT_READ')

      // 2. Read .phytory/wiki/index.md explicitly
      const readRes = await srv.reqJson('POST', '/wiki/read-index', { workspaceId: 'ws-chief' })
      assert.equal(readRes.status, 200)
      assert.equal(readRes.data.indexPath, '.phytory/wiki/index.md')
      assert.match(readRes.data.content, /工作区百科索引/)
      assert.ok(readRes.data.readAt)

      // 3. Auto-delegate read-only Wiki Lint -> returns compact Decision Brief (`decision-brief/1`)
      const lintRes = await srv.reqJson('POST', '/delegate', {
        workspaceId: 'ws-chief',
        kind: 'wiki-lint',
        readOnly: true,
        prompt: '巡检工作区百科过期锚点',
      })
      assert.equal(lintRes.status, 200)
      assert.equal(lintRes.data.status, 'delegated')
      assert.equal(lintRes.data.brief.schemaVersion, 'decision-brief/1')
      assert.equal(lintRes.data.brief.source, 'chief-of-staff')
      assert.ok(lintRes.data.brief.wikiIndexReadAt)
      assert.ok(lintRes.data.brief.findings.some(line => line.includes('architecture.md')))

      // 4. Write-state / user-only `/to-spec` MUST NOT silently execute; creates Approval Proposal Card
      const blockedWrite = await srv.reqJson('POST', '/delegate', {
        workspaceId: 'ws-chief',
        kind: 'workflow-advance',
        targetSkill: 'to-spec',
        readOnly: false,
        title: '推进规格定稿 /to-spec',
        prompt: '把当前决策票折叠成冻结规格',
      })
      assert.equal(blockedWrite.status, 202)
      assert.equal(blockedWrite.data.status, 'proposal_required')
      assert.equal(blockedWrite.data.proposal.status, 'pending')
      assert.equal(blockedWrite.data.proposal.targetSkill, 'to-spec')

      // 5. After friction environment improvement MUST NOT silently execute
      const friction = await srv.reqJson('POST', '/delegate', {
        workspaceId: 'ws-chief',
        kind: 'after-friction',
        readOnly: false,
        title: 'After friction：补充测试夹具路径说明',
        prompt: '更新 AGENTS.md 导航说明',
      })
      assert.equal(friction.status, 202)
      assert.equal(friction.data.status, 'proposal_required')
      assert.equal(friction.data.proposal.kind, 'after-friction')

      // 6. Recurring work proposal routes to /loop-me or /software-factory (never builds scheduler inside Chief)
      const recurringLoop = await srv.reqJson('POST', '/delegate', {
        workspaceId: 'ws-chief',
        kind: 'schedule-loop',
        readOnly: true,
        recurring: true,
        title: '每周一巡检百科过期锚点',
        prompt: '定时执行只读 Wiki Lint',
      })
      assert.equal(recurringLoop.status, 202)
      assert.equal(recurringLoop.data.status, 'proposal_required')
      assert.equal(recurringLoop.data.proposal.routeSuggestion.targetSkill, 'loop-me')

      // 7. Proposal approval requires explicit humanConfirmed === true
      const propId = blockedWrite.data.proposal.id
      const unconfirmed = await srv.reqJson('POST', `/proposals/${encodeURIComponent(propId)}/decide`, {
        workspaceId: 'ws-chief',
        decision: 'approve',
        humanConfirmed: false,
      })
      assert.equal(unconfirmed.status, 403)
      assert.equal(unconfirmed.data.code, 'HUMAN_APPROVAL_REQUIRED')

      const approved = await srv.reqJson('POST', `/proposals/${encodeURIComponent(propId)}/decide`, {
        workspaceId: 'ws-chief',
        decision: 'approve',
        humanConfirmed: true,
      })
      assert.equal(approved.status, 200)
      assert.equal(approved.data.proposal.status, 'approved')
      assert.equal(approved.data.brief.schemaVersion, 'decision-brief/1')
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('Chief of Staff Smart Zone over-threshold (>= 150k) rollover writes dated anchored Wiki digest, creates redacted handoff, and swaps in Fresh session in-place', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-chief-rollover-'))
  try {
    await initRealGitRepo(wsDir)
    await initPhytoryWorkspace(wsDir)
    const srv = await startChiefTestServer(wsDir)
    try {
      await srv.reqJson('POST', '/ensure', { workspaceId: 'ws-chief', scope: 'workspace' })

      const rollover = await srv.reqJson('POST', '/rollover', {
        workspaceId: 'ws-chief',
        currentSessionId: 'chief-old-156k',
        tokensAtRollover: 156_000,
        topicSlug: 'coordination-consensus',
        topicTitle: '阶段统筹共识',
        summary: '超区滚动接续：已收口 3 项核心决策，清理了 /Users/alice/.env 里的 sk-secret-1111222233334444。',
        bullets: [
          '统一使用工作区百科记录跨会话共识',
          '写态与 user-only 技能由人工点击批准',
        ],
        nextSteps: ['在干净窗口先读 .phytory/wiki/index.md 再推进下一阶段'],
        suggestedSkills: [{ skill: 'to-spec', reason: '决策已齐，等待人类启动规格定稿' }],
      })

      assert.equal(rollover.status, 200)
      assert.equal(rollover.data.chief.tokenCount, 0)
      assert.equal(rollover.data.freshSessionId, 'chief-fresh-1')
      assert.equal(rollover.data.chief.sessionId, 'chief-fresh-1')
      assert.equal(rollover.data.chief.sessionHistory.length, 1)
      assert.equal(rollover.data.chief.sessionHistory[0].sessionId, 'chief-old-156k')
      assert.equal(rollover.data.chief.sessionHistory[0].tokensAtRollover, 156_000)

      // Durable Wiki page written with date & git_commit anchor + index updated
      const wikiPagePath = join(wsDir, '.phytory', 'wiki', 'coordination-consensus.md')
      assert.equal(existsSync(wikiPagePath), true)
      const wikiText = await readFile(wikiPagePath, 'utf8')
      assert.match(wikiText, /git_commit:/)
      assert.match(wikiText, /## \d{4}-\d{2}-\d{2} — /)
      assert.doesNotMatch(wikiText, /sk-secret-1111/)
      assert.doesNotMatch(wikiText, /\/Users\/alice\//)

      const indexText = await readFile(join(wsDir, '.phytory', 'wiki', 'index.md'), 'utf8')
      assert.match(indexText, /coordination-consensus\.md/)

      // Redacted handoff packet written in `.phytory/runtime/handoffs/`
      assert.match(rollover.data.handoff.relativePath, /^\.phytory\/runtime\/handoffs\/.+\.md$/)
      assert.equal(existsSync(join(wsDir, rollover.data.handoff.relativePath)), true)
      assert.doesNotMatch(rollover.data.handoff.markdown, /sk-secret-1111/)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})
