import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { initPhytoryWorkspace, scanPhytoryTruth } from './phytory-store.mjs'
import { createPhytoryWayfinderHandler } from './phytory-wayfinder.mjs'
import { createSubagentQueueCoordinator } from './subagents.mjs'
import { apiJson, createInMemoryHost, createWorkspaceCtx, registerLifoAfter, withTempWorkspace } from './test-host.mjs'

async function startWayfinderHost(wsDir, { workspaceId = 'ws-wf-1', runner } = {}) {
  const ctx = createWorkspaceCtx([workspaceId, wsDir, 'Wayfinder WS'])
  const coordinator = createSubagentQueueCoordinator({
    foregroundLimit: 3,
    backgroundLimit: 2,
    runner: runner ?? (async (job) => ({
      sessionId: `fresh-sub-${job.id}`,
      summary: `已完成调研：${job.metadata?.ticketTitle ?? job.id}`,
      reportMarkdown: `# 调研报告：${job.metadata?.ticketTitle ?? job.id}\n\n## 核心发现\n\n- 实测结论与一手依据已核对。\n`,
    })),
  })
  const { handler, dispose } = createPhytoryWayfinderHandler(ctx, {
    mountPrefix: '/thoughtdag',
    coordinator,
  })
  const host = createInMemoryHost(handler, {
    dispose: () => {
      dispose()
      coordinator.dispose()
    },
  })
  return {
    baseUrl: host,
    workspaceId,
    coordinator,
    close: () => host.close(),
  }
}

async function waitFor(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error('Timed out waiting for condition')
}

test('atomically graduates a fog item into a numbered decision ticket and moves another fog item to out-of-scope', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-wf-fog-' })
  await initPhytoryWorkspace(dir)

  const host = await startWayfinderHost(dir)
  registerLifoAfter(t, () => host.close())

  const created = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/efforts', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      title: '单细胞批次校准探索',
      slug: 'batch-cal',
      destination: '确定单机 50 万细胞批校正基线规格',
      fogItems: [
        { id: 'fog-1', text: '确定跨批次基因名对齐策略' },
        { id: 'fog-2', text: '是否支持多节点集群作业' },
      ],
      outOfScopeItems: [
        { id: 'oos-0', text: '云端多租户计费' },
      ],
    },
  })
  assert.equal(created.status, 201)
  const effortId = created.data.effort.id

  // 1. Atomic graduation: creates 01-*.md decision ticket AND removes fog-1 from map.md
  const gradRes = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/fog/graduate', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      effortId,
      fogItemId: 'fog-1',
      decisionType: 'grilling',
    },
  })
  assert.equal(gradRes.status, 201)
  assert.equal(gradRes.data.ticket.kind, 'decision')
  assert.equal(gradRes.data.ticket.decisionType, 'grilling')
  assert.equal(gradRes.data.ticket.executionMode, 'hitl')
  assert.match(gradRes.data.ticket.relativePath, /^\.phytory\/work\/efforts\/batch-cal\/issues\/01-/)
  assert.equal(gradRes.data.effort.fogItems.length, 1)
  assert.equal(gradRes.data.effort.fogItems[0].id, 'fog-2')

  // 2. Move remaining fog-2 to out-of-scope atomically
  const oosRes = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/fog/out-of-scope', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      effortId,
      fogItemId: 'fog-2',
    },
  })
  assert.equal(oosRes.status, 200)
  assert.equal(oosRes.data.effort.fogItems.length, 0)
  assert.equal(oosRes.data.effort.outOfScopeItems.length, 2)
  assert.equal(oosRes.data.effort.outOfScopeItems[1].text, '是否支持多节点集群作业')

  const mapRaw = await readFile(join(dir, '.phytory', 'work', 'efforts', 'batch-cal', 'map.md'), 'utf8')
  assert.match(mapRaw, /## Out of scope[\s\S]*是否支持多节点集群作业/)
  assert.doesNotMatch(mapRaw, /## Not yet specified[\s\S]*确定跨批次基因名对齐策略/)
})

test('enforces single-ticket Fresh-session claim discipline for grilling/prototype/HITL task tickets', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-wf-claim-' })
  await initPhytoryWorkspace(dir)

  const host = await startWayfinderHost(dir)
  registerLifoAfter(t, () => host.close())

  const created = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/efforts', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      title: '协议收口地图',
      slug: 'proto-map',
      destination: '锁定两项核心交互设计',
      initialTickets: [
        { title: '拷问权限边界', decisionType: 'grilling' },
        { title: '搭建状态机原型', decisionType: 'prototype' },
      ],
    },
  })
  assert.equal(created.status, 201)
  const [ticketA, ticketB] = created.data.tickets

  // Claim ticketA in Fresh session sess-fresh-1 -> succeeds and persists claimed_by
  const claimA = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/wayfinder/tickets/${ticketA.id}/claim`, {
    method: 'POST',
    body: { workspaceId: host.workspaceId, sessionId: 'sess-fresh-1' },
  })
  assert.equal(claimA.status, 200)
  assert.equal(claimA.data.ticket.claimedBy, 'session:sess-fresh-1')

  // Attempting to claim a second non-research ticket in the SAME session MUST fail with 409 SESSION_TICKET_LIMIT
  const claimB = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/wayfinder/tickets/${ticketB.id}/claim`, {
    method: 'POST',
    body: { workspaceId: host.workspaceId, sessionId: 'sess-fresh-1' },
  })
  assert.equal(claimB.status, 409)
  assert.equal(claimB.data.code, 'SESSION_TICKET_LIMIT')

  // Attempting to dispatch a grilling or prototype ticket via background subagent MUST fail with 403
  const illegalSubagent = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/wayfinder/tickets/${ticketB.id}/dispatch`, {
    method: 'POST',
    body: { workspaceId: host.workspaceId },
  })
  assert.equal(illegalSubagent.status, 403)
  assert.equal(illegalSubagent.data.code, 'REQUIRES_FRESH_TOP_LEVEL_SESSION')

  // Claiming ticketB in a NEW Fresh session sess-fresh-2 succeeds
  const claimBFresh = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/wayfinder/tickets/${ticketB.id}/claim`, {
    method: 'POST',
    body: { workspaceId: host.workspaceId, sessionId: 'sess-fresh-2' },
  })
  assert.equal(claimBFresh.status, 200)
  assert.equal(claimBFresh.data.ticket.claimedBy, 'session:sess-fresh-2')
})

test('concurrently dispatches research and AFK task tickets via host subagent queue, writes research report, resolves ticket, and backfills map Decisions so far', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-wf-research-' })
  await initPhytoryWorkspace(dir)

  let active = 0
  let maxConcurrent = 0
  let releaseFirstWave
  const firstWaveGate = new Promise((resolve) => {
    releaseFirstWave = resolve
  })
  let enteredCount = 0
  const host = await startWayfinderHost(dir, {
    runner: async (job) => {
      active += 1
      enteredCount += 1
      maxConcurrent = Math.max(maxConcurrent, active)
      if (enteredCount <= 3) {
        if (active === 3) {
          releaseFirstWave()
        }
        await firstWaveGate
      }
      active -= 1
      return {
        sessionId: `sub-sess-${job.id}`,
        summary: `调研结论（${job.metadata?.ticketTitle}）：已完成一手核验`,
        reportMarkdown: `# 调研笔记：${job.metadata?.ticketTitle}\n\n一手源码核验结论已落盘。\n`,
      }
    },
  })
  registerLifoAfter(t, () => host.close())

  const created = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/efforts', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      title: '并发调研地图',
      slug: 'parallel-research',
      destination: '收集 4 项并行技术基线',
      autoDispatch: true,
      initialTickets: [
        { title: '调研一：DuckDB 零拷贝扫描', decisionType: 'research' },
        { title: '调研二：Parquet 列裁剪开销', decisionType: 'research' },
        { title: '调研三：SQLite WAL 并发读', decisionType: 'research' },
        { title: '自动任务四：汇总基线脚本', decisionType: 'task', executionMode: 'afk' },
      ],
    },
  })
  assert.equal(created.status, 201)
  assert.equal(created.data.dispatchedJobs.length, 4)

  // Wait until all 4 tickets are resolved and backfilled into map.md
  await waitFor(async () => {
    const truth = await scanPhytoryTruth(dir)
    const resolvedDecisions = truth.workItems.filter(i => i.kind === 'decision' && i.state === 'resolved')
    const effort = truth.workItems.find(i => i.kind === 'effort')
    return resolvedDecisions.length === 4 && (effort?.decisionsSoFar?.length ?? 0) === 4
  })

  // Foreground queue limit <= 3 respected while still running concurrently (>= 2)
  assert.ok(maxConcurrent >= 2 && maxConcurrent <= 3, `expected 2 <= maxConcurrent <= 3, got ${maxConcurrent}`)

  const truth = await scanPhytoryTruth(dir)
  const decisions = truth.workItems.filter(i => i.kind === 'decision')
  for (const dec of decisions) {
    assert.equal(dec.state, 'resolved')
    assert.ok(dec.researchPath, `decision ${dec.id} must have researchPath mounted`)
    assert.match(dec.researchPath, /^\.phytory\/work\/efforts\/parallel-research\/research\/.+\.md$/)
    assert.equal(existsSync(join(dir, dec.researchPath)), true)
  }

  const effort = truth.workItems.find(i => i.kind === 'effort')
  assert.equal(effort.decisionsSoFar.length, 4)
  const mapRaw = await readFile(join(dir, effort.relativePath), 'utf8')
  assert.match(mapRaw, /## Decisions so far/)
  assert.match(mapRaw, /DuckDB 零拷贝扫描/)
  assert.match(mapRaw, /research\//)
})

test('Q14=A: wayfinder fog and ticket mutations honor optional expectedEtag with 409 ETAG_CONFLICT on mismatch', async (t) => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-wf-etag-' })
  await initPhytoryWorkspace(dir)
  const host = await startWayfinderHost(dir)
  registerLifoAfter(t, () => host.close())

  const created = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/efforts', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      title: 'ETag 校验探索',
      slug: 'etag-check',
      destination: '验证乐观锁',
      fogItems: [{ id: 'fog-etag-1', text: '模糊项 A' }],
      initialTickets: [{ title: '决策票 1', decisionType: 'grilling' }],
    },
  })
  assert.equal(created.status, 201)
  const effort = created.data.effort
  const ticket = created.data.tickets[0]

  // Mismatched expectedEtag on fog graduation -> 409 ETAG_CONFLICT
  const staleGrad = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/fog/graduate', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      effortId: effort.id,
      fogItemId: 'fog-etag-1',
      decisionType: 'grilling',
      expectedEtag: 'stale-etag-000',
    },
  })
  assert.equal(staleGrad.status, 409)
  assert.equal(staleGrad.data.code, 'ETAG_CONFLICT')
  assert.equal(staleGrad.data.diskEtag, effort.etag)

  // Matching expectedEtag succeeds
  const okGrad = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/wayfinder/fog/graduate', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      effortId: effort.id,
      fogItemId: 'fog-etag-1',
      decisionType: 'grilling',
      expectedEtag: effort.etag,
    },
  })
  assert.equal(okGrad.status, 201)

  // Mismatched expectedEtag on ticket claim -> 409 ETAG_CONFLICT
  const staleClaim = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/wayfinder/tickets/${ticket.id}/claim`, {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      sessionId: 'sess-etag-1',
      expectedEtag: 'wrong-ticket-etag',
    },
  })
  assert.equal(staleClaim.status, 409)
  assert.equal(staleClaim.data.code, 'ETAG_CONFLICT')
  assert.equal(staleClaim.data.diskEtag, ticket.etag)

  // Matching expectedEtag claims ticket cleanly
  const okClaim = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/wayfinder/tickets/${ticket.id}/claim`, {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      sessionId: 'sess-etag-1',
      expectedEtag: ticket.etag,
    },
  })
  assert.equal(okClaim.status, 200)
})
