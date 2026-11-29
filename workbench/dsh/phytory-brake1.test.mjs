import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  discoverWorkspaceChecks,
  runBrake1Guardrails,
} from './phytory-brake1.mjs';

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-brake1-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('Brake 1 code profile runs TDD verification seam and lint/typecheck commands and captures failure logs', async () => {
  await withTempDir(async (dir) => {
    const passResult = await runBrake1Guardrails({
      workspaceRoot: dir,
      sliceCwd: dir,
      profile: 'code',
      round: 1,
      codeChecks: [
        { id: 'tdd-seam', name: 'TDD 验证接缝测试', command: process.execPath, args: ['-e', 'console.log("seam ok")'] },
        { id: 'lint-check', name: '静态检查', command: process.execPath, args: ['-e', 'console.log("lint ok")'] },
      ],
    });
    assert.equal(passResult.passed, true);
    assert.equal(passResult.fused, false);
    assert.equal(passResult.checks.length, 2);
    assert.equal(passResult.checks[0].status, 'pass');

    // Round 1 fail -> retry_available; Round 2 fail -> fused_human_intervention
    const failRound1 = await runBrake1Guardrails({
      workspaceRoot: dir,
      sliceCwd: dir,
      profile: 'code',
      round: 1,
      codeChecks: [
        { id: 'tdd-seam', name: 'TDD 验证接缝测试', command: process.execPath, args: ['-e', 'console.error("AssertionError: expected 200"); process.exit(1)'] },
      ],
    });
    assert.equal(failRound1.passed, false);
    assert.equal(failRound1.status, 'retry_available');
    assert.equal(failRound1.fused, false);
    assert.match(failRound1.failureLogs.join('\n'), /AssertionError/);

    const failRound2 = await runBrake1Guardrails({
      workspaceRoot: dir,
      sliceCwd: dir,
      profile: 'code',
      round: 2,
      codeChecks: [
        { id: 'tdd-seam', name: 'TDD 验证接缝测试', command: process.execPath, args: ['-e', 'console.error("Still failing"); process.exit(1)'] },
      ],
    });
    assert.equal(failRound2.passed, false);
    assert.equal(failRound2.status, 'fused_human_intervention');
    assert.equal(failRound2.fused, true);
    assert.equal(failRound2.pauseReason, 'retry_fuse');
  });
});

test('Brake 1 research profile verifies data_sha256, non-empty outputs, zero MOCK_PLACEHOLDER, and scientific prediction pre-registration', async () => {
  await withTempDir(async (dir) => {
    const dataDir = join(dir, 'data');
    const sliceDir = join(dir, 'slice-cwd');
    await mkdir(dataDir, { recursive: true });
    await mkdir(join(sliceDir, 'outputs'), { recursive: true });

    const rawCsv = 'sample,value\ns1,1.42\ns2,2.18\n';
    await writeFile(join(dataDir, 'raw.csv'), rawCsv, 'utf8');
    const expectedSha = createHash('sha256').update(rawCsv, 'utf8').digest('hex');

    await writeFile(join(sliceDir, 'outputs', 'summary.csv'), 'metric,val\nlisi,0.91\n', 'utf8');

    const okResult = await runBrake1Guardrails({
      workspaceRoot: dir,
      sliceCwd: sliceDir,
      profile: 'research',
      round: 1,
      researchChecks: {
        dataChecksums: [{ path: 'data/raw.csv', expectedSha256: expectedSha, base: 'workspace' }],
        outputPaths: ['outputs/summary.csv'],
        scientificPrediction: {
          required: true,
          record: {
            schema: 'canvas-prediction.v1',
            hypothesis: '校准后批次间 LISI >= 0.85',
            registeredAt: '2026-01-01T00:00:00.000Z',
          },
          analysisExecutedAt: '2026-01-01T00:05:00.000Z',
        },
      },
    });
    assert.equal(okResult.passed, true);
    assert.ok(okResult.checks.every((c) => c.status === 'pass'));

    // Tamper data, add MOCK_PLACEHOLDER, and leave empty file -> all caught deterministically
    await writeFile(join(dataDir, 'raw.csv'), `${rawCsv}s3,9.99\n`, 'utf8');
    await writeFile(join(sliceDir, 'outputs', 'summary.csv'), 'metric,val\nlisi,MOCK_PLACEHOLDER\n', 'utf8');
    await writeFile(join(sliceDir, 'outputs', 'empty.svg'), '', 'utf8');

    const failResult = await runBrake1Guardrails({
      workspaceRoot: dir,
      sliceCwd: sliceDir,
      profile: 'research',
      round: 2,
      researchChecks: {
        dataChecksums: [{ path: 'data/raw.csv', expectedSha256: expectedSha, base: 'workspace' }],
        outputPaths: ['outputs/summary.csv', 'outputs/empty.svg'],
        scientificPrediction: {
          required: true,
          record: {
            schema: 'canvas-prediction.v1',
            hypothesis: '事后补录',
            registeredAt: '2026-01-01T01:00:00.000Z',
          },
          analysisExecutedAt: '2026-01-01T00:05:00.000Z',
        },
      },
    });
    assert.equal(failResult.passed, false);
    assert.equal(failResult.fused, true);
    const byId = Object.fromEntries(failResult.checks.map((c) => [c.id, c]));
    assert.equal(byId['research:data_sha256'].status, 'fail');
    assert.equal(byId['research:artifact_non_empty'].status, 'fail');
    assert.equal(byId['research:no_mock_placeholder'].status, 'fail');
    assert.equal(byId['research:scientific_prediction'].status, 'fail');
  });
});

test('Brake 1 supports pluggable .phytory/checks/ definitions and read-only domain-pack brake1Validators (#44/#51 seam)', async () => {
  await withTempDir(async (dir) => {
    const checksDir = join(dir, '.phytory', 'checks');
    const sliceDir = join(dir, 'sandbox');
    await mkdir(checksDir, { recursive: true });
    await mkdir(sliceDir, { recursive: true });

    await writeFile(join(sliceDir, 'report.md'), '# Clean Report\nReal measurement: 0.92\n', 'utf8');
    await writeFile(
      join(checksDir, '01-no-todo-hack.check.json'),
      JSON.stringify({
        id: 'retro-no-hack',
        name: '禁止遗留 HACK_SKIP 标记',
        kind: 'file-no-pattern',
        pattern: 'HACK_SKIP',
        targets: ['report.md'],
      }),
      'utf8',
    );

    const discovered = await discoverWorkspaceChecks(dir);
    assert.equal(discovered.length, 1);
    assert.equal(discovered[0].id, 'retro-no-hack');

    let receivedReadOnly = false;
    const domainValidators = [
      {
        id: 'pack-bio-schema',
        name: '领域包只读契约校验',
        source: 'domain-pack:demo',
        async run(ctx) {
          receivedReadOnly = ctx.readOnly === true && Object.isFrozen(ctx);
          return {
            id: 'pack-bio-schema',
            name: '领域包只读契约校验',
            source: 'domain-pack:demo',
            status: 'pass',
            summary: '字段口径符合领域包声明',
          };
        },
      },
    ];

    const res = await runBrake1Guardrails({
      workspaceRoot: dir,
      sliceCwd: sliceDir,
      profile: 'research',
      round: 1,
      researchChecks: { outputPaths: ['report.md'] },
      workspaceChecksEnabled: true,
      domainValidators,
    });
    assert.equal(receivedReadOnly, true);
    assert.equal(res.passed, true);
    assert.ok(res.checks.some((c) => c.id === 'retro-no-hack' && c.status === 'pass'));
    assert.ok(res.checks.some((c) => c.id === 'pack-bio-schema' && c.status === 'pass'));

    // Now inject forbidden pattern into report.md -> workspace check fails deterministically
    await writeFile(join(sliceDir, 'report.md'), 'HACK_SKIP temporary\n', 'utf8');
    const resFail = await runBrake1Guardrails({
      workspaceRoot: dir,
      sliceCwd: sliceDir,
      profile: 'research',
      round: 1,
      researchChecks: { outputPaths: ['report.md'] },
      workspaceChecksEnabled: true,
      domainValidators,
    });
    assert.equal(resFail.passed, false);
    assert.ok(resFail.checks.some((c) => c.id === 'retro-no-hack' && c.status === 'fail'));
  });
});
