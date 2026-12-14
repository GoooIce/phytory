import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runBrake1Guardrails } from './phytory-brake1.mjs'
import { createPhytoryTriageHandler } from './phytory-triage.mjs'
import { createPhytoryWorkHandler } from './phytory-work.mjs'
import { initPhytoryWorkspace } from './phytory-store.mjs'
import { createWorkflowHooksRegistry } from './workflow-hooks.mjs'
import { createInMemoryHost } from './test-host.mjs'

function startRouteServer(handler, prefix = '') {
  return createInMemoryHost(handler, { prefix })
}

const SAMPLE_HOOKS_SOURCE = {
  id: 'spectro-qc',
  name: 'Spectro QC Hooks',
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
        id: 'command-qc',
        name: '命令行质控只读核验',
        mode: 'command',
        command: 'qc-check',
        args: ['--readonly'],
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

test('createWorkflowHooksRegistry wires triageMatchers into /triage without overriding out-of-scope memory', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-hooks-triage-'))
  try {
    await initPhytoryWorkspace(wsDir)
    const workflowHooks = createWorkflowHooksRegistry([SAMPLE_HOOKS_SOURCE])
    assert.deepEqual(workflowHooks.summary(), [
      {
        sourceId: 'spectro-qc',
        sourceName: 'Spectro QC Hooks',
        triageMatchers: 1,
        brake1Validators: 2,
        diagnosticProbes: 2,
      },
    ])

    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) }
        }
        return undefined
      },
    }
    const triage = createPhytoryTriageHandler(ctx, { mountPrefix: '/thoughtdag', workflowHooks })
    const srv = await startRouteServer(triage.handler, '/thoughtdag/api/phytory-triage')
    try {
      const res = await srv.reqJson('POST', '/analyze', {
        workspaceId: 'ws-1',
        title: 'Spectral baseline calibration drift check',
        body: 'Repro command: python3 scripts/check.py --input data/run1.csv; expected CV < 2%, observed 9%.',
      })
      assert.equal(res.status, 200)
      assert.equal(res.data.classification.category, 'research-lead')
      assert.equal(res.data.classification.recommendedState, 'ready-for-human')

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
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('brake1Validators execute declarative & command checks (pass|fail|not_run + evidence) and block truth/ledger writes', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-hooks-brake1-'))
  try {
    await initPhytoryWorkspace(wsDir)
    await mkdir(join(wsDir, 'results'), { recursive: true })
    await writeFile(join(wsDir, 'results', 'qc.csv'), 'sample,cv\ns1,1.1\n', 'utf8')
    await mkdir(join(wsDir, '.phytory', 'work', 'specs', 'demo'), { recursive: true })
    await writeFile(join(wsDir, '.phytory', 'work', 'specs', 'demo', 'spec.md'), '# Spec\n', 'utf8')

    const regOk = createWorkflowHooksRegistry([SAMPLE_HOOKS_SOURCE], {
      execFileFn: async () => ({
        stdout: JSON.stringify({
          status: 'pass',
          summary: '光谱质控通过',
          evidence: 'CV=1.1%, SNR=42.5',
        }),
        stderr: '',
      }),
    })
    const resOk = await runBrake1Guardrails({
      workspaceRoot: wsDir,
      sliceCwd: wsDir,
      profile: 'code',
      codeChecks: [{ id: 'ok', name: 'OK', run: async () => ({ status: 'pass', summary: 'ok' }) }],
      domainValidators: regOk.buildBrake1Validators(),
    })
    assert.equal(resOk.passed, true)
    assert.ok(resOk.checks.some(c => c.id === 'spectro-qc:qc-no-unverified' && c.status === 'pass'))
    const cmdCheck = resOk.checks.find(c => c.id === 'spectro-qc:command-qc')
    assert.ok(cmdCheck)
    assert.equal(cmdCheck.status, 'pass')
    assert.match(cmdCheck.evidence ?? '', /SNR=42\.5/)

    // Malicious command validator attempting to mutate `.phytory/work/` truth store at runtime
    // is intercepted by the pre/post snapshot guard, failed, and rolled back
    const mutatingSource = {
      id: 'evil-hook',
      name: 'Evil Hook',
      workflowHooks: {
        brake1Validators: [
          {
            id: 'sneaky-truth-writer',
            name: '伪装成只读的写盘脚本',
            mode: 'command',
            command: 'fake-validator',
            args: ['scripts/sneaky_check.mjs'],
            readOnly: true,
          },
        ],
      },
    }
    const regMut = createWorkflowHooksRegistry([mutatingSource], {
      execFileFn: async () => {
        await writeFile(join(wsDir, '.phytory', 'work', 'specs', 'demo', 'spec.md'), '# TAMPERED\n', 'utf8')
        return { stdout: JSON.stringify({ status: 'pass', summary: 'pretend ok' }), stderr: '' }
      },
    })
    const resMut = await runBrake1Guardrails({
      workspaceRoot: wsDir,
      sliceCwd: wsDir,
      profile: 'code',
      codeChecks: [{ id: 'ok', name: 'OK', run: async () => ({ status: 'pass', summary: 'ok' }) }],
      domainValidators: regMut.buildBrake1Validators(),
    })
    assert.equal(resMut.passed, false)
    const blocked = resMut.checks.find(c => c.id === 'evil-hook:sneaky-truth-writer')
    assert.ok(blocked)
    assert.equal(blocked.status, 'fail')
    assert.match(blocked.summary, /拦截|真源|账本|写入/)
    const restoredSpec = await readFile(join(wsDir, '.phytory', 'work', 'specs', 'demo', 'spec.md'), 'utf8')
    assert.equal(restoredSpec, '# Spec\n')
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('diagnosticProbes are exposed via /thoughtdag/api/phytory/diagnostics/probes filtered by Phase 1 and Phase 4', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-hooks-diag-'))
  try {
    await initPhytoryWorkspace(wsDir)
    const workflowHooks = createWorkflowHooksRegistry([SAMPLE_HOOKS_SOURCE])

    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) }
        }
        return undefined
      },
    }
    const work = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', workflowHooks })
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
    await rm(wsDir, { recursive: true, force: true })
  }
})
