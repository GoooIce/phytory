import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorkItem, initPhytoryWorkspace } from './phytory-store.mjs'
import { createPhytoryArchAuditHandler } from './phytory-arch-audit.mjs'

async function createSampleWorkspace({ withGit = false, withTs = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-arch-audit-test-'))
  await initPhytoryWorkspace(dir)

  // Write sample pipeline scripts with shallow wrappers and repeated parsing
  await mkdir(join(dir, 'pipeline'), { recursive: true })
  await writeFile(
    join(dir, 'pipeline', 'load_cohort.py'),
    [
      'import csv, json',
      'def load_raw(path):',
      '    return open(path).read()',
      'def parse_row(line):',
      '    return line.split(",")',
      'def run_step1(path):',
      '    raw = load_raw(path)',
      '    return [parse_row(l) for l in raw.splitlines()]',
    ].join('\n'),
    'utf8',
  )
  await writeFile(
    join(dir, 'pipeline', 'qc_cohort.py'),
    [
      'from load_cohort import load_raw, parse_row',
      'def run_qc(path):',
      '    raw = load_raw(path)',
      '    return [parse_row(l) for l in raw.splitlines() if l]',
    ].join('\n'),
    'utf8',
  )

  // Large raw scientific data file + runtime scratch file (must be excluded from audit scan)
  await mkdir(join(dir, 'data', 'raw'), { recursive: true })
  await writeFile(join(dir, 'data', 'raw', 'reads.fastq'), 'A'.repeat(20000), 'utf8')
  await writeFile(join(dir, '.phytory', 'runtime', 'scratch.py'), 'print("runtime-secret-marker")\n', 'utf8')
  await writeFile(join(dir, '.gitignore'), 'ignored_dump/\n', 'utf8')
  await mkdir(join(dir, 'ignored_dump'), { recursive: true })
  await writeFile(join(dir, 'ignored_dump', 'skip_me.py'), 'print("ignored")\n', 'utf8')

  if (withTs) {
    await writeFile(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n', 'utf8')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(
      join(dir, 'src', 'adapter.ts'),
      'export function wrapA(x: string) { return wrapB(x); }\nexport function wrapB(x: string) { return x.trim(); }\n',
      'utf8',
    )
  }

  // Add an active work item so non-Git fallback has recent task context
  await createWorkItem(dir, {
    kind: 'triage',
    title: 'pipeline/load_cohort.py 重复解析导致 QC 失败',
    body: '定位在 pipeline/load_cohort.py 与 pipeline/qc_cohort.py 之间缺少统一接口边界。',
  })

  if (withGit) {
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['add', 'pipeline/load_cohort.py', 'pipeline/qc_cohort.py', '.gitignore', '.phytory/.gitignore'], {
      cwd: dir,
      stdio: 'ignore',
    })
    execFileSync('git', ['commit', '-m', 'init pipeline'], { cwd: dir, stdio: 'ignore' })
  }

  return dir
}

async function withAuditServer(wsDir, fn) {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return { get: (id) => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) }
      }
      return undefined
    },
  }
  const { handler } = createPhytoryArchAuditHandler(ctx)
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    return await fn(baseUrl)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('enforces user-only invocation, excludes .phytory/runtime & large raw data, supports non-Git fallback, and defaults reports to runtime with one-click archive', async () => {
  const wsDir = await createSampleWorkspace({ withGit: false, withTs: false })
  try {
    await withAuditServer(wsDir, async (baseUrl) => {
      // 1. Subagent / skill silent trigger must be blocked (403 user-only)
      const blocked = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ workspaceId: 'ws-1', invokedBy: 'subagent', callerSkill: 'diagnosing-bugs' }),
      })
      assert.equal(blocked.status, 403)

      // 2. Pure Python workspace hides TS deep modules
      const statusRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit?workspaceId=ws-1`)
      assert.equal(statusRes.status, 200)
      const status = await statusRes.json()
      assert.equal(status.tsDeepModulesAvailable, false)

      const tsBlocked = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/setup-ts-deep-modules`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ workspaceId: 'ws-1', invokedBy: 'user', confirmedByHuman: true }),
      })
      assert.equal(tsBlocked.status, 400)

      // 3. Explicit user invocation runs Fresh read-only scan with non-Git fallback & optional Canvas Topology Lens
      const runRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          invokedBy: 'user',
          includeCanvasTopologyLens: true,
          canvasTopologySnapshot: {
            nodes: [
              { id: 'n1', kind: 'thought', title: '想法 1' },
              { id: 'n2', kind: 'thought', title: '想法 2' },
              { id: 'n3', kind: 'thought', title: '想法 3' },
              { id: 'n4', kind: 'thought', title: '想法 4' },
            ],
            edges: [],
          },
        }),
      })
      assert.equal(runRes.status, 200)
      const runData = await runRes.json()
      assert.equal(runData.audit.hotspotSource, 'non-git-fallback')
      assert.equal(runData.audit.storageTier, 'runtime')
      assert.match(runData.audit.reportPath, /^\.phytory\/runtime\/audits\/.+\.html$/)
      assert.equal(existsSync(join(wsDir, runData.audit.reportPath)), true)
      assert.equal(runData.audit.excludedSummary.runtimeExcluded, true)
      assert.ok(runData.audit.candidates.length >= 1)
      assert.equal(runData.audit.canvasTopologySuggestions.length >= 1, true)
      assert.equal(runData.audit.canvasTopologySuggestions[0].autoMutatesCanvas, false)

      // Excluded files must never appear in scanned candidate files
      const allCandFiles = runData.audit.candidates.flatMap((c) => c.files)
      assert.equal(allCandFiles.some((f) => f.includes('.phytory/runtime')), false)
      assert.equal(allCandFiles.some((f) => f.includes('reads.fastq')), false)
      assert.equal(allCandFiles.some((f) => f.includes('ignored_dump')), false)

      // Assembled HTML is offline zero-CDN with Mermaid
      assert.equal(runData.assembledHtml.includes('phytoryMermaid'), true)
      assert.equal(runData.assembledHtml.includes('cdn.jsdelivr.net'), false)

      // 4. One-click archive to .phytory/artifacts/audits/
      const archRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/archive`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ workspaceId: 'ws-1', reportId: runData.audit.reportId }),
      })
      assert.equal(archRes.status, 200)
      const archived = await archRes.json()
      assert.match(archived.archivedPath, /^\.phytory\/artifacts\/audits\/.+\.html$/)
      assert.equal(existsSync(join(wsDir, archived.archivedPath)), true)

      // 5. Promote candidate to spec and to slice
      const cand = runData.audit.candidates[0]
      const specRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/promote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          reportId: runData.audit.reportId,
          candidateId: cand.id,
          target: 'spec',
          selectedOption: 'optionA',
          discussionNotes: '采用深模块收口数据读取接口。',
        }),
      })
      assert.equal(specRes.status, 201)
      const specData = await specRes.json()
      assert.equal(specData.item.kind, 'spec')
      assert.equal(specData.item.state, 'draft')

      const sliceRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/promote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          reportId: runData.audit.reportId,
          candidateId: cand.id,
          target: 'slice',
          parentSlug: specData.item.slug,
          selectedOption: 'optionA',
        }),
      })
      assert.equal(sliceRes.status, 201)
      const sliceData = await sliceRes.json()
      assert.equal(sliceData.item.kind, 'slice')
      assert.equal(sliceData.item.state, 'open')
      assert.equal(sliceData.item.claimedBy, null)

      // 6. Reject candidate with 3-condition ADR check -> writes docs/adr/0001-*.md
      const rejectIncomplete = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/reject-adr`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          reportId: runData.audit.reportId,
          candidateId: cand.id,
          conditions: {
            hasRealAlternatives: true,
            crossModuleLongTermConstraint: false,
            worthRecordingRationale: true,
          },
          adrTitle: '保留双脚本并行结构',
          adrDecision: '暂不合并。',
        }),
      })
      assert.equal(rejectIncomplete.status, 200)
      const incompleteData = await rejectIncomplete.json()
      assert.equal(incompleteData.adrQualified, false)
      assert.equal(incompleteData.applied, false)

      const rejectQualified = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/reject-adr`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          reportId: runData.audit.reportId,
          candidateId: cand.id,
          conditions: {
            hasRealAlternatives: true,
            crossModuleLongTermConstraint: true,
            worthRecordingRationale: true,
          },
          apply: true,
          adrTitle: '保留独立 QC 校验入口以满足上游合作方脚本契约',
          adrDecision: '受外部合作方批处理约定约束，维持 qc_cohort.py 独立入口，不强行并入主加载器。',
          consideredOptions: ['合并为单一加载模块', '维持独立入口并共享只读校验函数'],
          consequences: ['避免后续架构审计反复提议合并两份入口脚本'],
        }),
      })
      assert.equal(rejectQualified.status, 200)
      const adrData = await rejectQualified.json()
      assert.equal(adrData.adrQualified, true)
      assert.equal(adrData.applied, true)
      assert.match(adrData.receipt.relativePath, /^docs\/adr\/0001-/)
      assert.equal(existsSync(join(wsDir, adrData.receipt.relativePath)), true)
    })
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('Git + TypeScript workspace uses git-log hotspots, keeps Git clean on runtime audit, and gates setup-ts-deep-modules on human confirmation + Brake 1', async () => {
  const wsDir = await createSampleWorkspace({ withGit: true, withTs: true })
  try {
    await withAuditServer(wsDir, async (baseUrl) => {
      const statusRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit?workspaceId=ws-1`)
      const status = await statusRes.json()
      assert.equal(status.isGitRepo, true)
      assert.equal(status.tsDeepModulesAvailable, true)

      const runRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ workspaceId: 'ws-1', invokedBy: 'user' }),
      })
      assert.equal(runRes.status, 200)
      const runData = await runRes.json()
      assert.equal(runData.audit.hotspotSource, 'git-log')

      // .phytory/runtime/audits/* is ignored by .phytory/.gitignore
      const gitStatus = execFileSync('git', ['status', '--short', '.phytory/runtime'], {
        cwd: wsDir,
        encoding: 'utf8',
      }).trim()
      assert.equal(gitStatus, '')

      // Preview setup-ts-deep-modules without confirmation does not write disk
      const previewRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/setup-ts-deep-modules`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ workspaceId: 'ws-1', invokedBy: 'user', confirmedByHuman: false }),
      })
      assert.equal(previewRes.status, 200)
      const preview = await previewRes.json()
      assert.equal(preview.mode, 'preview')
      assert.equal(existsSync(join(wsDir, '.dependency-cruiser.cjs')), false)

      // Confirmed write creates .dependency-cruiser.cjs and Brake 1 check under .phytory/checks/, never touching .git/hooks
      const applyRes = await fetch(`${baseUrl}/thoughtdag/api/phytory/arch-audit/setup-ts-deep-modules`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ workspaceId: 'ws-1', invokedBy: 'user', confirmedByHuman: true, hookIntoBrake1: true }),
      })
      assert.equal(applyRes.status, 200)
      const applied = await applyRes.json()
      assert.equal(applied.mode, 'applied')
      assert.equal(existsSync(join(wsDir, '.dependency-cruiser.cjs')), true)
      assert.equal(existsSync(join(wsDir, '.phytory', 'checks', 'ts-deep-modules-check.mjs')), true)
      const cruiserRaw = await readFile(join(wsDir, '.dependency-cruiser.cjs'), 'utf8')
      assert.match(cruiserRaw, /no-circular/)
    })
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})
