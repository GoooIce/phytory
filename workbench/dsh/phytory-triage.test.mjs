import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import { createPhytoryTriageHandler } from './phytory-triage.mjs'
import { createInMemoryHost, createWorkspaceCtx, registerLifoAfter, withTempWorkspace } from './test-host.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

function createTriageHost(workspaceRoot, workspaceId = 'ws-triage') {
  const ctx = createWorkspaceCtx([workspaceId, workspaceRoot, 'Triage Test WS'])
  const triage = createPhytoryTriageHandler(ctx, { mountPrefix: '/thoughtdag' })
  return createInMemoryHost(triage.handler, { prefix: '/thoughtdag/api/phytory-triage' })
}

test('triage HTTP routes serve /intake, /analyze, /finalize, and /transition with refreshed snapshots', async (t) => {
  const ws = await withTempWorkspace(t, { prefix: 'phytory-triage-http-' })
  const host = createTriageHost(ws)
  registerLifoAfter(t, () => host.close())

  // 1. POST /intake -> 201 + refreshed snapshot
  const intake = await host.post('/intake', {
    workspaceId: 'ws-triage',
    title: '审稿人要求核对批次归一化脚本',
    body: '合作者反馈批次 3 的中位数偏移明显，希望先核对。',
    category: 'research-lead',
  })
  assert.equal(intake.status, 201)
  assert.equal(intake.json.item.kind, 'triage')
  assert.equal(intake.json.item.state, 'needs-triage')
  assert.ok(intake.json.snapshot.workItems.some(w => w.id === intake.json.item.id))

  // 2. POST /analyze -> 200 with 4-source hit buckets & classification
  const analyze = await host.post('/analyze', {
    workspaceId: 'ws-triage',
    title: '核对批次归一化脚本',
    body: '检查批次 3 中位数偏移。',
  })
  assert.equal(analyze.status, 200)
  assert.ok(analyze.json.hits && Array.isArray(analyze.json.hits.workItems))
  assert.ok(analyze.json.hits.workItems.some(h => h.id === intake.json.item.id))
  assert.ok(analyze.json.classification?.category)

  // 3. POST /finalize -> 200 + snapshot update
  const finalized = await host.post('/finalize', {
    workspaceId: 'ws-triage',
    workItemId: intake.json.item.id,
    expectedEtag: intake.json.item.etag,
    category: 'research-lead',
    state: 'ready-for-human',
    brief: {
      background: '批次 3 中位数偏移核查。',
      verification: '待复跑对照组。',
      nextStep: '推进至 /grill-with-docs。',
    },
  })
  assert.equal(finalized.status, 200)
  assert.equal(finalized.json.item.state, 'ready-for-human')
  assert.ok(finalized.json.snapshot)

  // Stale ETag on /finalize -> 409 ETAG_CONFLICT
  const conflict = await host.post('/finalize', {
    workspaceId: 'ws-triage',
    workItemId: intake.json.item.id,
    expectedEtag: intake.json.item.etag,
    state: 'needs-info',
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.json.code, 'ETAG_CONFLICT')

  // 4. POST /transition -> 200 + snapshot update
  const exitRes = await host.post('/transition', {
    workspaceId: 'ws-triage',
    workItemId: intake.json.item.id,
    expectedEtag: finalized.json.item.etag,
    target: 'grill-with-docs',
  })
  assert.equal(exitRes.status, 200)
  assert.equal(exitRes.json.target, 'grill-with-docs')
  assert.equal(exitRes.json.triageItem.triageMeta?.closed, true)
  assert.ok(exitRes.json.snapshot)
})

test('triage HTTP handler enforces security fence, parameter validation, and 404 on unknown/removed routes', async (t) => {
  const ws = await withTempWorkspace(t, { prefix: 'phytory-triage-http-err-' })
  const host = createTriageHost(ws)
  registerLifoAfter(t, () => host.close())

  // Missing Origin on POST -> 403
  const noOrigin = await host.request('/intake', {
    method: 'POST',
    omitOrigin: true,
    body: { workspaceId: 'ws-triage', title: 'Blocked' },
  })
  assert.equal(noOrigin.status, 403)

  // Unknown workspace -> 404
  const unknownWs = await host.post('/intake', {
    workspaceId: 'ws-does-not-exist',
    title: 'Unknown WS',
  })
  assert.equal(unknownWs.status, 404)

  // Invalid state -> 400
  const badState = await host.post('/intake', {
    workspaceId: 'ws-triage',
    title: '非法状态测试',
    state: 'open',
  })
  assert.equal(badState.status, 400)

  // Missing workItemId on /finalize and /transition -> 400
  const missingFinId = await host.post('/finalize', { workspaceId: 'ws-triage', state: 'needs-info' })
  assert.equal(missingFinId.status, 400)
  const missingTransId = await host.post('/transition', { workspaceId: 'ws-triage', target: 'implement' })
  assert.equal(missingTransId.status, 400)

  // Removed /questionnaire route and unknown routes -> 404
  const removedRoute = await host.post('/questionnaire', {
    workspaceId: 'ws-triage',
    workItemId: 'tri-01',
  })
  assert.equal(removedRoute.status, 404)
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
