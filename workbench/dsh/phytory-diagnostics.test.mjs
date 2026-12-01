import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createPhytoryWorkHandler } from './phytory-work.mjs'
import { initPhytoryWorkspace } from './phytory-store.mjs'
import { buildPhytoryDiagnosticsTool } from './phytory-diagnostics.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

async function createHostFixture() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-diag-host-'))
  await initPhytoryWorkspace(wsDir)
  const workspaceId = 'ws-diag-1'
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => (id === workspaceId ? { id: workspaceId, path: wsDir, title: 'Diag Test WS' } : undefined),
          list: () => [{ id: workspaceId, path: wsDir, title: 'Diag Test WS' }],
        }
      }
      return undefined
    },
  }
  const phytory = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 30 })
  const server = createServer((req, res) => {
    void phytory.handler(req, res)
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        origin: baseUrl,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const json = await res.json().catch(() => null)
    return { status: res.status, json }
  }

  return {
    wsDir,
    workspaceId,
    ctx,
    api,
    async close() {
      await phytory.dispose()
      server.closeAllConnections?.()
      await new Promise(resolveClose => server.close(resolveClose))
      await rm(wsDir, { recursive: true, force: true })
    },
  }
}

test('Phase 1 hard gate blocks Phase 2/3 until a real failing red repro is recorded, and dual redaction scrubs disk writes', async () => {
  const fixture = await createHostFixture()
  try {
    // 1. Create diagnostic loop containing raw secrets, auth header, private IP, and local absolute path
    const created = await fixture.api('/thoughtdag/api/phytory/diagnostics', {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        title: '排查 log2FC NaN 漂移（主机 192.168.4.12 密钥 sk-proj-secret1234567890abcd）',
        symptom: '调用 Authorization: Bearer tok-very-secret-value 访问 /Users/alice/private/run.py 时失败',
      },
    })
    assert.equal(created.status, 201)
    const item = created.json.item
    assert.equal(item.kind, 'diagnostic')
    assert.equal(item.state, 'open')
    assert.equal(item.redReproRecorded, false)
    assert.equal(item.diagnostic.phase, 1)
    assert.ok(created.json.snapshot.attentionIds.includes(item.id))

    // Single truth file created under .phytory/work/diagnostics/
    const diagDir = join(fixture.wsDir, '.phytory', 'work', 'diagnostics')
    const diagFiles = await readdir(diagDir)
    assert.equal(diagFiles.length, 1)
    assert.match(diagFiles[0], /^01-.*\.md$/)

    // Disk file must contain ZERO raw secrets, auth headers, private IPs, or local absolute paths
    const diskRaw = await readFile(join(diagDir, diagFiles[0]), 'utf8')
    assert.doesNotMatch(diskRaw, /192\.168\.4\.12/)
    assert.doesNotMatch(diskRaw, /sk-proj-secret1234567890abcd/)
    assert.doesNotMatch(diskRaw, /tok-very-secret-value/)
    assert.doesNotMatch(diskRaw, /\/Users\/alice\/private/)
    assert.match(diskRaw, /<REDACTED>/)

    // 2. Host hard gate blocks advancing to Phase 2 or Phase 3 before red repro is recorded
    const blockP2 = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${item.id}/actions`, {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, action: 'advance-phase', targetPhase: 2 },
    })
    assert.equal(blockP2.status, 409)
    assert.equal(blockP2.json.code, 'DIAGNOSTIC_PHASE1_RED_GATE')

    const blockP3 = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${item.id}/actions`, {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, action: 'advance-phase', targetPhase: 3 },
    })
    assert.equal(blockP3.status, 409)
    assert.equal(blockP3.json.code, 'DIAGNOSTIC_PHASE1_RED_GATE')

    // Direct PATCH /work-items/:id cannot bypass the Phase 1 hard gate either
    const bypassAttempt = await fixture.api(`/thoughtdag/api/phytory/work-items/${item.id}`, {
      method: 'PATCH',
      body: { workspaceId: fixture.workspaceId, state: 'in_progress' },
    })
    assert.equal(bypassAttempt.status, 409)
    assert.equal(bypassAttempt.json.code, 'DIAGNOSTIC_PHASE1_RED_GATE')

    // Reject exitCode 0 (green) as a Phase 1 red repro
    const rejectGreen = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${item.id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'record-red-repro',
        kind: 'unit-test',
        command: 'pytest -k test_norm',
        exitCode: 0,
        output: '1 passed',
      },
    })
    assert.equal(rejectGreen.status, 400)

    // 3. Record a real failing red repro with embedded secret & path -> redacted before disk write & unlocks Phase 2/3
    const recorded = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${item.id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'record-red-repro',
        kind: 'numeric-drift',
        command: 'API_KEY=sk-live-abcdef1234567890abcd python /Users/alice/code/diff_norm.py --host 10.0.1.9',
        exitCode: 1,
        output: 'AssertionError: sample S04 log2FC=NaN (Authorization: Bearer supersecret987654)',
        advanceToPhase2: true,
      },
    })
    assert.equal(recorded.status, 200)
    assert.equal(recorded.json.item.redReproRecorded, true)
    assert.equal(recorded.json.item.diagnostic.phase, 2)
    assert.equal(recorded.json.item.state, 'in_progress')
    assert.ok(!recorded.json.snapshot.attentionIds.includes(item.id))

    const diskAfterRepro = await readFile(join(diagDir, diagFiles[0]), 'utf8')
    assert.doesNotMatch(diskAfterRepro, /sk-live-abcdef1234567890abcd|\/Users\/alice|10\.0\.1\.9|supersecret987654/)
    assert.ok(recorded.json.redaction.redactedCount >= 4)
  } finally {
    await fixture.close()
  }
})

test('drives full 6-phase loop: hypotheses reorder/exclude, [DEBUG-<tag>] probe enforcement, missing-seam finding, and Phase 6 cleanup gate', async () => {
  const fixture = await createHostFixture()
  try {
    const created = await fixture.api('/thoughtdag/api/phytory/diagnostics', {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, title: '低深度样本归一化漂移排查' },
    })
    const id = created.json.item.id

    // Phase 1: record red repro
    await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'record-red-repro',
        kind: 'unit-test',
        command: 'pytest tests/test_norm.py -k low_depth',
        exitCode: 1,
        output: 'FAILED test_low_depth_nan - AssertionError: got NaN',
        advanceToPhase2: true,
      },
    })

    // Phase 2: minimize & advance to Phase 3
    const minRes = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'update-minimization',
        command: 'pytest tests/test_norm.py::test_single_zero_row',
        inputSummary: '仅 1 行全零计数矩阵',
        notes: '剥离批次加载后单行即复现',
      },
    })
    assert.equal(minRes.status, 200)

    const p3Res = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, action: 'advance-phase', targetPhase: 3 },
    })
    assert.equal(p3Res.status, 200)
    assert.equal(p3Res.json.item.diagnostic.phase, 3)

    // Phase 3: set 3 hypotheses, reorder, and exclude one
    const setHyp = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'set-hypotheses',
        hypotheses: [
          { id: 'h1', statement: 'H1：伪计数归零后触发 log(0)', falsificationTest: '检查 log 输入最小值' },
          { id: 'h2', statement: 'H2：样本权重含 NA', falsificationTest: '断言权重数组无 NA' },
          { id: 'h3', statement: 'H3：多线程归约舍入顺序', falsificationTest: '单线程对比输出' },
        ],
      },
    })
    assert.equal(setHyp.status, 200)

    const reorderRes = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'reorder-hypotheses',
        orderedIds: ['h2', 'h1', 'h3'],
      },
    })
    assert.equal(reorderRes.status, 200)
    assert.deepEqual(reorderRes.json.item.diagnostic.hypotheses.map(h => h.id), ['h2', 'h1', 'h3'])

    const excludeRes = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'toggle-hypothesis-excluded',
        hypothesisId: 'h3',
        excluded: true,
      },
    })
    assert.equal(excludeRes.status, 200)
    assert.equal(excludeRes.json.item.diagnostic.hypotheses.find(h => h.id === 'h3').excluded, true)

    // Phase 4: invalid probe tag rejected, valid [DEBUG-<tag>] accepted
    const badProbe = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'record-probe',
        tag: 'missing-debug-prefix',
        variable: 'pseudo_count',
        observation: 'print value',
        verdict: 'inconclusive',
      },
    })
    assert.equal(badProbe.status, 400)
    assert.equal(badProbe.json.code, 'DIAGNOSTIC_INVALID_PROBE_TAG')

    const goodProbe = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'record-probe',
        tag: '[DEBUG-pseudo-zero]',
        hypothesisId: 'h1',
        variable: '仅固定 pseudo_count=1e-6',
        observation: 'NaN 消失，证实 H1 为根因',
        verdict: 'supported',
      },
    })
    assert.equal(goodProbe.status, 200)
    assert.equal(goodProbe.json.item.diagnostic.probes.length, 1)
    assert.equal(goodProbe.json.item.diagnostic.hypotheses.find(h => h.id === 'h1').status, 'confirmed')

    // Phase 5: block entering Phase 6 before regression or missing-seam finding
    const blockP6 = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, action: 'advance-phase', targetPhase: 6 },
    })
    assert.equal(blockP6.status, 409)
    assert.equal(blockP6.json.code, 'DIAGNOSTIC_PHASE5_VERIFICATION_REQUIRED')

    // Record missing verification seam architecture finding
    const seamRes = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: {
        workspaceId: fixture.workspaceId,
        action: 'record-missing-seam',
        summary: '归一化脚本把原始矩阵读取与核心计算耦合在顶层脚本，缺乏独立验证接缝。',
        targetPath: 'pipeline/norm.py',
      },
    })
    assert.equal(seamRes.status, 200)
    assert.equal(seamRes.json.item.diagnostic.missingSeamFinding.recorded, true)

    // Advance to Phase 6 now succeeds
    const p6Res = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, action: 'advance-phase', targetPhase: 6 },
    })
    assert.equal(p6Res.status, 200)
    assert.equal(p6Res.json.item.diagnostic.phase, 6)

    // Phase 6: complete-loop blocked until all mandatory cleanup items are checked
    const blockComplete = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, action: 'complete-loop' },
    })
    assert.equal(blockComplete.status, 409)
    assert.equal(blockComplete.json.code, 'DIAGNOSTIC_CLEANUP_INCOMPLETE')

    for (const checkItem of p6Res.json.item.diagnostic.cleanupChecklist) {
      const toggled = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
        method: 'POST',
        body: {
          workspaceId: fixture.workspaceId,
          action: 'toggle-cleanup-item',
          itemId: checkItem.id,
          checked: true,
        },
      })
      assert.equal(toggled.status, 200)
    }

    const completed = await fixture.api(`/thoughtdag/api/phytory/diagnostics/${id}/actions`, {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, action: 'complete-loop' },
    })
    assert.equal(completed.status, 200)
    assert.equal(completed.json.item.state, 'done')

    // Still only 1 diagnostic file on disk (never auto-split into 6 child nodes)
    const diagFiles = await readdir(join(fixture.wsDir, '.phytory', 'work', 'diagnostics'))
    assert.equal(diagFiles.length, 1)
  } finally {
    await fixture.close()
  }
})

test('redacts sensitive patterns on read/snapshot even when an external editor writes raw secrets directly to disk', async () => {
  const fixture = await createHostFixture()
  try {
    const created = await fixture.api('/thoughtdag/api/phytory/diagnostics', {
      method: 'POST',
      body: { workspaceId: fixture.workspaceId, title: '外部编辑防泄漏测试' },
    })
    const relPath = created.json.item.relativePath
    const fullPath = join(fixture.wsDir, relPath)
    const existing = await readFile(fullPath, 'utf8')
    // Simulate an external editor bypassing host write facade and injecting raw secrets directly
    await writeFile(
      fullPath,
      `${existing}\nRaw leak: Authorization: Bearer ext-secret-777777 at http://192.168.88.9/debug /Users/bob/secret/key.txt\n`,
      'utf8',
    )

    const snapRes = await fixture.api(`/thoughtdag/api/phytory/snapshot?workspaceId=${fixture.workspaceId}`)
    assert.equal(snapRes.status, 200)
    const projected = snapRes.json.workItems.find(w => w.id === created.json.item.id)
    assert.ok(projected)
    assert.doesNotMatch(projected.body, /ext-secret-777777|192\.168\.88\.9|\/Users\/bob\/secret/)
    assert.match(projected.body, /<REDACTED>/)
  } finally {
    await fixture.close()
  }
})

test('dsh tool record_diagnostic_step enforces the same Phase 1 red-repro hard gate and redaction', async () => {
  const fixture = await createHostFixture()
  try {
    const tool = buildPhytoryDiagnosticsTool(fixture.ctx)
    assert.equal(tool.name, 'record_diagnostic_step')
    assert.equal(typeof tool.output?.render, 'function')

    const createdParsed = await tool.execute({
      workspaceId: fixture.workspaceId,
      action: 'create',
      title: '工具调用新建诊断环',
    })
    assert.equal(createdParsed.ok, true)
    const id = createdParsed.item.id

    const blockedParsed = await tool.execute({
      workspaceId: fixture.workspaceId,
      workItemId: id,
      action: 'advance-phase',
      targetPhase: 2,
    })
    assert.equal(blockedParsed.ok, false)
    assert.equal(blockedParsed.code, 'DIAGNOSTIC_PHASE1_RED_GATE')
    const rendered = tool.output.render({}, blockedParsed)
    assert.equal(rendered[0].type, 'text')
    assert.match(rendered[0].text, /DIAGNOSTIC_PHASE1_RED_GATE/)
  } finally {
    await fixture.close()
  }
})

test('.dsh/skills/diagnosing-bugs/SKILL.md exists, stays compact, disables model invocation, and enforces dual-side discipline', async () => {
  const skillPath = join(REPO_ROOT, '.dsh', 'skills', 'diagnosing-bugs', 'SKILL.md')
  const refPath = join(REPO_ROOT, '.dsh', 'skills', 'diagnosing-bugs', 'references', 'six-phase-discipline.md')
  assert.equal(existsSync(skillPath), true)
  assert.equal(existsSync(refPath), true)

  const skillText = await readFile(skillPath, 'utf8')
  assert.ok(Buffer.byteLength(skillText, 'utf8') < 5120, 'SKILL.md must stay under 5120 bytes')
  assert.match(skillText, /name:\s*diagnosing-bugs/)
  assert.match(skillText, /disable-model-invocation:\s*true/)
  assert.match(skillText, /<REDACTED>/)
  assert.match(skillText, /\[DEBUG-<tag>\]/)
  assert.match(skillText, /补齐验证接缝|执行切片/)
  assert.match(skillText, /references\/six-phase-discipline\.md/)
})
