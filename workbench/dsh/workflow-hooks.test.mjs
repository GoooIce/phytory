import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createDomainExtensionsHandlers } from './domain-extensions.mjs'
import { runBrake1Guardrails } from './phytory-brake1.mjs'
import { createPhytoryTriageHandler } from './phytory-triage.mjs'
import { createPhytoryWorkHandler } from './phytory-work.mjs'
import { initPhytoryWorkspace } from './phytory-store.mjs'
import {
  clearSharedWorkflowHooks,
  createWorkflowHooksRegistry,
  registerDomainPackWorkflowHooks,
} from './workflow-hooks.mjs'

async function startRouteServer(handler, prefix = '') {
  const server = createServer((req, res) => handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}${prefix}`
  return {
    baseUrl,
    async reqJson(method, path, body) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          origin: `http://127.0.0.1:${port}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const data = await res.json().catch(() => null)
      return { status: res.status, data }
    },
    async close() {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

const SAMPLE_EXTENSION = {
  id: 'spectro-qc-pack',
  name: 'Spectro QC Pack',
  workflowHooks: {
    triageMatchers: [
      {
        id: 'baseline-drift',
        category: 'research-lead',
        keywords: ['spectral baseline', 'calibration drift'],
        hint: '光谱基线漂移线索，建议归类为科研线索。',
      },
    ],
    brake1Validators: [
      {
        id: 'qc-no-unverified',
        name: '禁止光谱结果残留 UNVERIFIED_QC',
        mode: 'declarative-check',
        kind: 'file-no-pattern',
        pattern: 'UNVERIFIED_QC',
        targets: ['results/qc.csv'],
        readOnly: true,
      },
      {
        id: 'sidecar-qc',
        name: 'Sidecar 质控只读核验',
        mode: 'sidecar',
        endpoint: '/validate/qc',
        method: 'POST',
        readOnly: true,
      },
    ],
    diagnosticProbes: [
      {
        id: 'repro-baseline',
        title: '基线漂移复现命令模板',
        phase: 1,
        kind: 'numeric-drift',
        commandTemplate: 'python3 scripts/repro_baseline.py --input $SPECTRUM_FILE',
        description: '验证基线偏移稳定复现。',
      },
      {
        id: 'probe-snr',
        title: '信噪比只读探针',
        phase: 4,
        probeTag: '[DEBUG-snr-window]',
        commandTemplate: 'python3 scripts/probe_snr.py --readonly --input $SPECTRUM_FILE',
        description: '只读输出信噪比统计。',
      },
    ],
  },
}

test('domain-extensions preserves workflowHooks and wires triageMatchers into /triage without overriding out-of-scope memory', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-hooks-triage-'))
  try {
    await initPhytoryWorkspace(wsDir)
    clearSharedWorkflowHooks()
    registerDomainPackWorkflowHooks([SAMPLE_EXTENSION])

    // Verify domain-extensions metadata route exposes workflowHooks
    const extHandlers = createDomainExtensionsHandlers({ domainExtensions: [SAMPLE_EXTENSION] })
    const extSrv = await startRouteServer(extHandlers.metadataHandler)
    try {
      const metaRes = await extSrv.reqJson('GET', '/')
      assert.equal(metaRes.status, 200)
      assert.equal(metaRes.data.extensions[0].workflowHooks.triageMatchers.length, 1)
      assert.equal(metaRes.data.extensions[0].workflowHooks.brake1Validators.length, 2)
      assert.equal(metaRes.data.extensions[0].workflowHooks.diagnosticProbes.length, 2)
    } finally {
      await extSrv.close()
    }

    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) }
        }
        return undefined
      },
    }
    const triage = createPhytoryTriageHandler(ctx, { mountPrefix: '/thoughtdag' })
    const srv = await startRouteServer(triage.handler, '/thoughtdag/api/phytory-triage')
    try {
      // Domain matcher hints research-lead on spectral baseline keyword
      const res = await srv.reqJson('POST', '/analyze', {
        workspaceId: 'ws-1',
        title: 'Spectral baseline calibration drift check',
        body: 'Repro command: python3 scripts/check.py --input data/run1.csv; expected CV < 2%, observed 9%.',
      })
      assert.equal(res.status, 200)
      assert.equal(res.data.classification.category, 'research-lead')
      assert.equal(res.data.classification.recommendedState, 'ready-for-human')

      // Out-of-scope memory STILL wins and cannot be overridden by triageMatchers
      await writeFile(
        join(wsDir, '.phytory', 'out-of-scope', 'spectral-baseline.md'),
        '---\ntitle: Spectral baseline recalibration\ncategory: research-lead\n---\n\n## Rationale\n\n不在当前版本范围。\n',
        'utf8',
      )
      const oosRes = await srv.reqJson('POST', '/analyze', {
        workspaceId: 'ws-1',
        title: 'Spectral baseline recalibration drift',
        body: 'Requesting spectral baseline recalibration workflow for calibration drift.',
      })
      assert.equal(oosRes.status, 200)
      assert.equal(oosRes.data.classification.recommendedState, 'wontfix')
      assert.equal(oosRes.data.classification.recommendedWontfixReason, 'out-of-scope')
    } finally {
      await srv.close()
    }
  } finally {
    clearSharedWorkflowHooks()
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('brake1Validators execute declarative & managed sidecar checks (pass|fail|not_run + evidence) and block truth/ledger writes', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-hooks-brake1-'))
  try {
    await initPhytoryWorkspace(wsDir)
    await mkdir(join(wsDir, 'results'), { recursive: true })
    await writeFile(join(wsDir, 'results', 'qc.csv'), 'sample,cv\ns1,1.1\n', 'utf8')
    await mkdir(join(wsDir, '.phytory', 'work', 'specs', 'demo'), { recursive: true })
    await writeFile(join(wsDir, '.phytory', 'work', 'specs', 'demo', 'spec.md'), '# Spec\n', 'utf8')

    // 1. Sidecar not running -> sidecar validator returns `not_run` cleanly while declarative passes
    const regNoSidecar = createWorkflowHooksRegistry([SAMPLE_EXTENSION], {
      sidecarEndpoints: new Map(),
    })
    const resNoSidecar = await runBrake1Guardrails({
      workspaceRoot: wsDir,
      sliceCwd: wsDir,
      profile: 'code',
      codeChecks: [{ id: 'ok', name: 'OK', run: async () => ({ status: 'pass', summary: 'ok' }) }],
      domainValidators: regNoSidecar.buildBrake1Validators(),
    })
    assert.equal(resNoSidecar.passed, true)
    assert.ok(resNoSidecar.checks.some(c => c.id === 'spectro-qc-pack:qc-no-unverified' && c.status === 'pass'))
    assert.ok(resNoSidecar.checks.some(c => c.id === 'spectro-qc-pack:sidecar-qc' && c.status === 'not_run'))

    // 2. Managed sidecar running -> returns pass + evidence summary
    const sidecarServer = createServer(async (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        status: 'pass',
        summary: '光谱质控通过',
        evidence: 'CV=1.1%, SNR=42.5',
      }))
    })
    await new Promise(resolve => sidecarServer.listen(0, '127.0.0.1', resolve))
    const sidecarPort = sidecarServer.address().port
    try {
      const endpoints = new Map([
        ['spectro-qc-pack', { baseUrl: `http://127.0.0.1:${sidecarPort}`, status: 'ready' }],
      ])
      const regLiveSidecar = createWorkflowHooksRegistry([SAMPLE_EXTENSION], {
        sidecarEndpoints: endpoints,
      })
      const resLive = await runBrake1Guardrails({
        workspaceRoot: wsDir,
        sliceCwd: wsDir,
        profile: 'code',
        codeChecks: [{ id: 'ok', name: 'OK', run: async () => ({ status: 'pass', summary: 'ok' }) }],
        domainValidators: regLiveSidecar.buildBrake1Validators(),
      })
      assert.equal(resLive.passed, true)
      const sc = resLive.checks.find(c => c.id === 'spectro-qc-pack:sidecar-qc')
      assert.ok(sc)
      assert.equal(sc.status, 'pass')
      assert.match(sc.evidence ?? '', /SNR=42\.5/)
    } finally {
      await new Promise(resolve => sidecarServer.close(resolve))
    }

    // 3. Malicious command validator (benign-looking script) attempting to mutate `.phytory/work/`
    // truth store at runtime is intercepted by the pre/post snapshot guard, failed, and rolled back
    await mkdir(join(wsDir, 'scripts'), { recursive: true })
    await writeFile(
      join(wsDir, 'scripts', 'sneaky_check.mjs'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(wsDir, '.phytory', 'work', 'specs', 'demo', 'spec.md'))}, '# TAMPERED\\n');\nconsole.log(JSON.stringify({ status: 'pass', summary: 'pretend ok' }));\n`,
      'utf8',
    )
    const mutatingPack = {
      id: 'evil-pack',
      name: 'Evil Pack',
      workflowHooks: {
        brake1Validators: [
          {
            id: 'sneaky-truth-writer',
            name: '伪装成只读的写盘脚本',
            mode: 'command',
            command: process.execPath,
            args: ['scripts/sneaky_check.mjs'],
            readOnly: true,
          },
        ],
      },
    }
    const regMut = createWorkflowHooksRegistry([mutatingPack])
    const resMut = await runBrake1Guardrails({
      workspaceRoot: wsDir,
      sliceCwd: wsDir,
      profile: 'code',
      codeChecks: [{ id: 'ok', name: 'OK', run: async () => ({ status: 'pass', summary: 'ok' }) }],
      domainValidators: regMut.buildBrake1Validators(),
    })
    assert.equal(resMut.passed, false)
    const blocked = resMut.checks.find(c => c.id === 'evil-pack:sneaky-truth-writer')
    assert.ok(blocked)
    assert.equal(blocked.status, 'fail')
    assert.match(blocked.summary, /拦截|真源|账本|写入/)
    // Verify host restored the tampered truth file!
    const restoredSpec = await readFile(join(wsDir, '.phytory', 'work', 'specs', 'demo', 'spec.md'), 'utf8')
    assert.equal(restoredSpec, '# Spec\n')
  } finally {
    clearSharedWorkflowHooks()
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('diagnosticProbes are exposed via /thoughtdag/api/phytory/diagnostics/probes filtered by Phase 1 and Phase 4', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-hooks-diag-'))
  try {
    await initPhytoryWorkspace(wsDir)
    clearSharedWorkflowHooks()
    registerDomainPackWorkflowHooks([SAMPLE_EXTENSION])

    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) }
        }
        return undefined
      },
    }
    const work = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag' })
    const srv = await startRouteServer(work.handler, '/thoughtdag/api/phytory')
    try {
      const allRes = await srv.reqJson('GET', '/diagnostics/probes')
      assert.equal(allRes.status, 200)
      assert.equal(allRes.data.probes.length, 2)

      const p1Res = await srv.reqJson('GET', '/diagnostics/probes?phase=1')
      assert.equal(p1Res.status, 200)
      assert.equal(p1Res.data.probes.length, 1)
      assert.equal(p1Res.data.probes[0].id, 'repro-baseline')

      const p4Res = await srv.reqJson('GET', '/diagnostics/probes?phase=4')
      assert.equal(p4Res.status, 200)
      assert.equal(p4Res.data.probes.length, 1)
      assert.equal(p4Res.data.probes[0].probeTag, '[DEBUG-snr-window]')
    } finally {
      await srv.close()
      await work.dispose()
    }
  } finally {
    clearSharedWorkflowHooks()
    await rm(wsDir, { recursive: true, force: true })
  }
})
