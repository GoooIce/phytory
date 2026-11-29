import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs';
import { createPhytoryBgGuardHandler } from './phytory-bg-guard.mjs';
import { createPhytoryFactoryHandler } from './phytory-factory.mjs';
import { createPhytoryLoopsHandler } from './phytory-loops.mjs';
import { initPhytoryWorkspace } from './phytory-store.mjs';
import { createSubagentsHandler } from './subagents.mjs';

function defer() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

async function startFactoryTestServer(wsDir, { factoryRunner, loopRunner } = {}) {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === 'ws-factory' ? { id: 'ws-factory', path: wsDir, title: 'Factory Workspace' } : undefined),
          list: () => [{ id: 'ws-factory', path: wsDir, title: 'Factory Workspace' }],
        };
      }
      return undefined;
    },
  };

  const subagents = createSubagentsHandler(ctx, {
    runner: async (job) => ({ sessionId: `sub-${job.id}` }),
  });
  const bgGuard = createPhytoryBgGuardHandler(ctx, {
    mountPrefix: '/thoughtdag',
    subagentCoordinator: subagents.coordinator,
  });
  const loops = createPhytoryLoopsHandler(ctx, {
    mountPrefix: '/thoughtdag',
    guard: bgGuard.guard,
    readOnlyRunner: loopRunner,
  });
  const factory = createPhytoryFactoryHandler(ctx, {
    mountPrefix: '/thoughtdag',
    guard: bgGuard.guard,
    sandboxRunner: factoryRunner,
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/thoughtdag/api/phytory-bg-guard')) {
      return void bgGuard.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-loops')) {
      return void loops.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-factory')) {
      return void factory.handler(req, res);
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const reqJson = async (path, method = 'GET', body = null) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        origin: baseUrl,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await res.json().catch(() => null);
    return { status: res.status, payload };
  };

  return {
    baseUrl,
    bgGuard,
    loops,
    factory,
    reqJson,
    close: async () => {
      factory.dispose();
      loops.dispose();
      bgGuard.dispose();
      bgGuard.guard.dispose();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function fullFactoryUpdateBody() {
  return {
    workspaceId: 'ws-factory',
    five_questions: {
      trigger_source: '收到新批次样本表并校验通过后触发',
      read_write_boundary: 'data/raw 只读；临时计算落 .phytory/runtime/runs/；产物输出至草案分支',
      downstream_outputs: '输出质控报告与指标汇总 JSON',
      human_reentry_point: '刹车 3 决策简报处由研究者人工签收后再合入主干',
      idempotency_key: 'batch_id+manifest_sha256',
    },
    entry_sources: [
      {
        id: 'manifest-drop',
        kind: 'event',
        source: 'data/incoming/manifest.json',
        dedup_key: 'batch_id+manifest_sha256',
        duplicate_prevention: '按 batch_id+manifest_sha256 查重，避免重复建单',
      },
    ],
    three_brakes: {
      brake1: { enabled: true, profile: 'research', checks: ['data_sha256 校验', '产物非空且零 MOCK_PLACEHOLDER'] },
      brake2: { enabled: true, dual_axis_review: true },
      brake3: { enabled: true, human_reentry_brief: true },
    },
    retry_limit: 2,
  };
}

test('factory blueprint full lifecycle: draft -> 5-question gate -> validated -> Start slow -> Brake 3 re-entry -> external executor export', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-factory-host-'));
  const srv = await startFactoryTestServer(wsDir);
  try {
    await initPhytoryWorkspace(wsDir);

    // 1. Create defaults to draft + local single-machine slots + lossless extensions
    const created = await srv.reqJson('/thoughtdag/api/phytory-factory/create', 'POST', {
      workspaceId: 'ws-factory',
      title: '单细胞质控批量流水线',
      slug: 'sc-qc-pipeline',
      status: 'active',
      activation_stage: 'gated_write_brake3',
      extensions: { 'bio-pack': { assay: 'scRNA', version: 2 } },
    });
    assert.equal(created.status, 201);
    const bp = created.payload.factory;
    assert.equal(bp.spec.status, 'draft');
    assert.equal(bp.spec.activation_stage, 'draft');
    assert.equal(bp.spec.local_slots.tracker, '.phytory/work/');
    assert.equal(bp.spec.local_slots.runner, 'dsh-fresh-sandbox');
    assert.equal(bp.spec.local_slots.observability, '.phytory/runtime/runs/');
    assert.equal(bp.relativePath, '.phytory/artifacts/factories/sc-qc-pipeline.md');
    assert.equal(existsSync(join(wsDir, bp.relativePath)), true);

    const diskRaw = await readFile(join(wsDir, bp.relativePath), 'utf8');
    const diskParsed = parseMarkdownFrontmatter(diskRaw);
    assert.equal(diskParsed.ok, true);
    assert.deepEqual(diskParsed.frontmatter.extensions['bio-pack'], { assay: 'scRNA', version: 2 });

    // 2. Incomplete blueprint is blocked from marking validated or activating
    const blockedValidate = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/validate`,
      'POST',
      { workspaceId: 'ws-factory' },
    );
    assert.equal(blockedValidate.status, 409);
    assert.equal(blockedValidate.payload.code, 'FACTORY_GATE_INCOMPLETE');
    assert.equal(blockedValidate.payload.gate.missingQuestions.length, 5);

    // 3. Complete five questions + entry dedup + Three Brakes -> validate succeeds
    const updated = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/update`,
      'POST',
      fullFactoryUpdateBody(),
    );
    assert.equal(updated.status, 200);
    assert.equal(updated.payload.factory.gate.passed, true);

    const validated = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/validate`,
      'POST',
      { workspaceId: 'ws-factory' },
    );
    assert.equal(validated.status, 200);
    assert.equal(validated.payload.factory.spec.status, 'validated');

    // 4. Start slow: direct jump to gated_write_brake3 is blocked
    const directStage2 = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/activate`,
      'POST',
      {
        workspaceId: 'ws-factory',
        targetStage: 'gated_write_brake3',
        boundaryConfirmed: true,
        humanConfirmed: true,
      },
    );
    assert.equal(directStage2.status, 409);
    assert.equal(directStage2.payload.code, 'START_SLOW_STAGE_REQUIRED');

    // Stage 1 activation succeeds with Boundary Confirmation
    const stage1 = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/activate`,
      'POST',
      {
        workspaceId: 'ws-factory',
        targetStage: 'readonly_or_draft_branch',
        boundaryConfirmed: true,
        humanConfirmed: true,
      },
    );
    assert.equal(stage1.status, 200);
    assert.equal(stage1.payload.factory.spec.status, 'active');
    assert.equal(stage1.payload.factory.spec.activation_stage, 'readonly_or_draft_branch');

    // Sensitive write in Stage 1 is blocked
    const stage1WriteBlocked = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/run`,
      'POST',
      { workspaceId: 'ws-factory', writeTarget: 'base_branch', entrySourceId: 'manifest-drop', dedupKey: 'b-001' },
    );
    assert.equal(stage1WriteBlocked.status, 409);
    assert.equal(stage1WriteBlocked.payload.code, 'START_SLOW_READONLY_STAGE_BLOCKED');

    // Stage 1 readonly/draft_branch trial run completes inside `.phytory/runtime/runs/`
    const trialRun = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/run`,
      'POST',
      { workspaceId: 'ws-factory', writeTarget: 'draft_branch', entrySourceId: 'manifest-drop', dedupKey: 'batch-001' },
    );
    assert.equal(trialRun.status, 200);
    assert.equal(trialRun.payload.run.status, 'completed');
    assert.equal(trialRun.payload.run.sandboxDir.startsWith('.phytory/runtime/runs/'), true);
    assert.equal(trialRun.payload.factory.completedReadonlyRuns, 1);

    // Duplicate-ticket prevention: repeating same entrySourceId + dedupKey deduplicates
    const dupRun = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/run`,
      'POST',
      { workspaceId: 'ws-factory', writeTarget: 'draft_branch', entrySourceId: 'manifest-drop', dedupKey: 'batch-001' },
    );
    assert.equal(dupRun.status, 200);
    assert.equal(dupRun.payload.deduplicated, true);
    assert.equal(dupRun.payload.factory.completedReadonlyRuns, 1);

    // Stage 2 activation now allowed after Stage 1 trial
    const stage2 = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/activate`,
      'POST',
      {
        workspaceId: 'ws-factory',
        targetStage: 'gated_write_brake3',
        boundaryConfirmed: true,
        humanConfirmed: true,
      },
    );
    assert.equal(stage2.status, 200);
    assert.equal(stage2.payload.factory.spec.activation_stage, 'gated_write_brake3');

    // Brakeless direct write is ALWAYS forbidden
    const brakeless = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/run`,
      'POST',
      { workspaceId: 'ws-factory', writeTarget: 'base_branch', skipBrakes: true },
    );
    assert.equal(brakeless.status, 403);
    assert.equal(brakeless.payload.code, 'BRAKELESS_WRITE_FORBIDDEN');

    // Sensitive write in Stage 2 ALWAYS pauses at Brake 3 with Decision Brief
    const gatedWrite = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/run`,
      'POST',
      { workspaceId: 'ws-factory', writeTarget: 'base_branch', entrySourceId: 'manifest-drop', dedupKey: 'batch-002' },
    );
    assert.equal(gatedWrite.status, 200);
    assert.equal(gatedWrite.payload.run.status, 'awaiting_brake3');
    assert.equal(Boolean(gatedWrite.payload.run.brief), true);
    assert.equal(gatedWrite.payload.factory.pendingBrake3Run?.runId, gatedWrite.payload.run.runId);

    // Human re-entry approval at Brake 3 requires humanConfirmed: true
    const noHumanApprove = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/runs/${encodeURIComponent(gatedWrite.payload.run.runId)}/brake3`,
      'POST',
      { workspaceId: 'ws-factory', decision: 'approve', humanConfirmed: false },
    );
    assert.equal(noHumanApprove.status, 403);

    const approved = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/runs/${encodeURIComponent(gatedWrite.payload.run.runId)}/brake3`,
      'POST',
      { workspaceId: 'ws-factory', decision: 'approve', humanConfirmed: true },
    );
    assert.equal(approved.status, 200);
    assert.equal(approved.payload.run.status, 'approved');
    assert.equal(approved.payload.factory.pendingBrake3Run, null);

    // 5. External executor declarative template & wizard preset export (Snakemake + GitHub Actions)
    const expSnake = await srv.reqJson(
      `/thoughtdag/api/phytory-factory/${encodeURIComponent(bp.id)}/export-executor`,
      'POST',
      { workspaceId: 'ws-factory', executorKind: 'snakemake' },
    );
    assert.equal(expSnake.status, 200);
    assert.equal(expSnake.payload.exported.declarativeOnly, true);
    assert.equal(expSnake.payload.exported.hostActsAsClusterScheduler, false);
    assert.equal(existsSync(join(wsDir, expSnake.payload.relativePath)), true);
    assert.equal(expSnake.payload.exported.wizardPreset.steps.length >= 3, true);
  } finally {
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
});

test('shared background concurrency cap <= 2 with /loop-me, 2-failure auto-pause circuit breaker, global emergency stop, and domain-pack template zero silent activation', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-factory-guard-'));
  const holdLoop = defer();
  const holdFactory = defer();
  const startedOrder = [];
  let maxConcurrent = 0;
  let currentConcurrent = 0;

  const srv = await startFactoryTestServer(wsDir, {
    loopRunner: async ({ loop }) => {
      startedOrder.push(`loop:${loop.slug}`);
      currentConcurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, currentConcurrent);
      try {
        await holdLoop.promise;
        return {
          id: `brief-loop-${Date.now()}`,
          schemaVersion: 'decision-brief/1',
          source: 'periodic-loop',
          sourceId: loop.id,
          title: loop.title,
          status: 'ready',
          headline: '只读巡检完成',
          findings: ['ok'],
          decisionsNeeded: [],
          pointers: [],
          createdAt: new Date().toISOString(),
        };
      } finally {
        currentConcurrent -= 1;
      }
    },
    factoryRunner: async ({ blueprint, triggerInput }) => {
      if (triggerInput.holdForConcurrencyTest) {
        startedOrder.push(`factory:${blueprint.slug}:${triggerInput.dedupKey}`);
        currentConcurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, currentConcurrent);
        try {
          await holdFactory.promise;
          return { brake1Summary: 'ok', brake2Summary: 'ok' };
        } finally {
          currentConcurrent -= 1;
        }
      }
      if (triggerInput.simulateFailure) {
        throw new Error(String(triggerInput.simulateFailure));
      }
      return { brake1Summary: 'ok', brake2Summary: 'ok' };
    },
  });

  try {
    await initPhytoryWorkspace(wsDir);

    // Setup 1 active periodic loop + 2 active factories
    const loopRes = await srv.reqJson('/thoughtdag/api/phytory-loops/create', 'POST', {
      workspaceId: 'ws-factory',
      title: '共享并发巡检循环',
      slug: 'shared-cap-loop',
      trigger_type: 'manual',
    });
    assert.equal(loopRes.status, 201);
    await srv.reqJson(`/thoughtdag/api/phytory-loops/${encodeURIComponent(loopRes.payload.loop.id)}/activate`, 'POST', {
      workspaceId: 'ws-factory',
      boundaryConfirmed: true,
    });

    const f1Create = await srv.reqJson('/thoughtdag/api/phytory-factory/create', 'POST', {
      workspaceId: 'ws-factory',
      title: '共享并发工厂 A',
      slug: 'shared-cap-factory-a',
      ...fullFactoryUpdateBody(),
    });
    const f1Id = f1Create.payload.factory.id;
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f1Id)}/validate`, 'POST', { workspaceId: 'ws-factory' });
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f1Id)}/activate`, 'POST', {
      workspaceId: 'ws-factory',
      targetStage: 'readonly_or_draft_branch',
      boundaryConfirmed: true,
      humanConfirmed: true,
    });

    const f2Create = await srv.reqJson('/thoughtdag/api/phytory-factory/create', 'POST', {
      workspaceId: 'ws-factory',
      title: '共享并发工厂 B',
      slug: 'shared-cap-factory-b',
      ...fullFactoryUpdateBody(),
    });
    const f2Id = f2Create.payload.factory.id;
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f2Id)}/validate`, 'POST', { workspaceId: 'ws-factory' });
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f2Id)}/activate`, 'POST', {
      workspaceId: 'ws-factory',
      targetStage: 'readonly_or_draft_branch',
      boundaryConfirmed: true,
      humanConfirmed: true,
    });

    // Launch 1 loop + 2 factory runs concurrently -> shared pool caps active <= 2!
    const pLoop = srv.reqJson(`/thoughtdag/api/phytory-loops/${encodeURIComponent(loopRes.payload.loop.id)}/trigger`, 'POST', {
      workspaceId: 'ws-factory',
    });
    const pF1 = srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f1Id)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
      entrySourceId: 'manifest-drop',
      dedupKey: 'conc-1',
      holdForConcurrencyTest: true,
    });
    const pF2 = srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f2Id)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
      entrySourceId: 'manifest-drop',
      dedupKey: 'conc-2',
      holdForConcurrencyTest: true,
    });

    await new Promise((r) => setTimeout(r, 80));
    const guardMid = srv.bgGuard.guard.getState();
    assert.equal(guardMid.activeCount, 2);
    assert.equal(guardMid.queuedCount, 1);

    holdLoop.resolve();
    holdFactory.resolve();
    const [rLoop, rF1, rF2] = await Promise.all([pLoop, pF1, pF2]);
    assert.equal(rLoop.status, 200);
    assert.equal(rF1.status, 200);
    assert.equal(rF2.status, 200);
    assert.equal(maxConcurrent <= 2, true);

    // 2 consecutive failures on f1 auto-pause on disk + emit bottom-left Decision Brief alert
    const fail1 = await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f1Id)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
      entrySourceId: 'manifest-drop',
      dedupKey: 'fail-1',
      simulateFailure: '沙箱校验超时 1',
    });
    assert.equal(fail1.status, 200);
    assert.equal(fail1.payload.circuitBreakerTripped, false);

    const fail2 = await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f1Id)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
      entrySourceId: 'manifest-drop',
      dedupKey: 'fail-2',
      simulateFailure: '沙箱校验超时 2',
    });
    assert.equal(fail2.status, 200);
    assert.equal(fail2.payload.circuitBreakerTripped, true);
    assert.equal(fail2.payload.factory.spec.status, 'paused');
    assert.equal(fail2.payload.factory.circuitBreakerOpen, true);
    assert.equal(
      srv.bgGuard.guard.getState().alerts.some((a) => a.kind === 'circuit-breaker' && a.sourceId === f1Id),
      true,
    );

    // Global emergency stop immediately pauses remaining active factory f2 on disk and blocks runs
    const stopRes = await srv.reqJson('/thoughtdag/api/phytory-bg-guard/emergency-stop', 'POST', {
      reason: '演练全局急停',
    });
    assert.equal(stopRes.status, 200);

    const afterStopState = await srv.reqJson('/thoughtdag/api/phytory-factory/state?workspaceId=ws-factory');
    const f2AfterStop = afterStopState.payload.factories.find((f) => f.id === f2Id);
    assert.equal(f2AfterStop.spec.status, 'paused');

    const blockedByStop = await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(f2Id)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
    });
    assert.equal(blockedByStop.status, 409);

    // Domain-pack template instantiation -> forced draft + lossless extensions + zero silent activation
    const inst = await srv.reqJson('/thoughtdag/api/phytory-factory/templates/instantiate', 'POST', {
      workspaceId: 'ws-factory',
      packId: 'omics-pack',
      template: {
        id: 'variant-qc',
        title: '变异检测质控工厂模板',
        executor_kind: 'nextflow',
        extensions: { 'omics-pack': { caller: 'bcftools', minQual: 30 } },
      },
      overrides: { status: 'active', activation_stage: 'gated_write_brake3' },
    });
    assert.equal(inst.status, 201);
    assert.equal(inst.payload.autoActivated, false);
    assert.equal(inst.payload.factory.spec.status, 'draft');
    assert.equal(inst.payload.factory.spec.activation_stage, 'draft');
    assert.deepEqual(inst.payload.factory.spec.extensions['omics-pack'], { caller: 'bcftools', minQual: 30 });
  } finally {
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
});

test('default local factory sandbox runner executes real Brake 1 guardrails and Brake 2 dual-axis checks, failing closed and tripping the 2-failure circuit breaker', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-factory-real-brakes-'));
  // Use defaultLocalFactorySandboxRunner (no custom factoryRunner override!)
  const srv = await startFactoryTestServer(wsDir);
  try {
    await initPhytoryWorkspace(wsDir);

    // Install a real workspace Brake 1 declarative check under .phytory/checks/
    const checksDir = join(wsDir, '.phytory', 'checks');
    await mkdir(checksDir, { recursive: true });
    await writeFile(
      join(checksDir, 'forbid-mock-token.json'),
      JSON.stringify({
        id: 'forbid-mock-token',
        name: '禁止沙箱产物残留占位标记',
        kind: 'file-no-pattern',
        pattern: 'FORBIDDEN_SYNTHETIC_MARKER',
        targets: ['sandbox-result.json'],
      }, null, 2),
      'utf8',
    );

    const created = await srv.reqJson('/thoughtdag/api/phytory-factory/create', 'POST', {
      workspaceId: 'ws-factory',
      title: '真实双刹车沙箱流水线',
      slug: 'real-brakes-factory',
    });
    const factoryId = created.payload.factory.id;
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(factoryId)}/update`, 'POST', fullFactoryUpdateBody());
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(factoryId)}/validate`, 'POST', {
      workspaceId: 'ws-factory',
    });
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(factoryId)}/activate`, 'POST', {
      workspaceId: 'ws-factory',
      targetStage: 'readonly_or_draft_branch',
      boundaryConfirmed: true,
      humanConfirmed: true,
    });

    // 1. Trigger a run whose sandbox payload contains a real Brake 1 violation (FORBIDDEN_SYNTHETIC_MARKER + MOCK_PLACEHOLDER)
    const fail1 = await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(factoryId)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
      entrySourceId: 'manifest-drop',
      dedupKey: 'bad-batch-1',
      artifactNote: 'contains FORBIDDEN_SYNTHETIC_MARKER and MOCK_PLACEHOLDER',
    });
    assert.equal(fail1.status, 200);
    assert.equal(fail1.payload.run.status, 'failed');
    assert.equal(fail1.payload.run.brakes.brake1.status, 'failed');
    assert.equal(fail1.payload.run.brakes.brake2.status, 'skipped');
    assert.equal(fail1.payload.circuitBreakerTripped, false);

    // 2. Second consecutive real Brake 1 violation trips the 2-failure circuit breaker and pauses factory on disk
    const fail2 = await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(factoryId)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
      entrySourceId: 'manifest-drop',
      dedupKey: 'bad-batch-2',
      artifactNote: 'second FORBIDDEN_SYNTHETIC_MARKER violation',
    });
    assert.equal(fail2.status, 200);
    assert.equal(fail2.payload.run.status, 'failed');
    assert.equal(fail2.payload.run.brakes.brake1.status, 'failed');
    assert.equal(fail2.payload.circuitBreakerTripped, true);
    assert.equal(fail2.payload.factory.spec.status, 'paused');
    assert.equal(fail2.payload.factory.circuitBreakerOpen, true);

    // 3. Reset circuit breaker, re-activate, and prove Brake 2 fails closed when Standards axis detects an unredacted secret
    await srv.reqJson('/thoughtdag/api/phytory-bg-guard/reset-breaker', 'POST', {
      sourceId: factoryId,
      humanConfirmed: true,
    });
    await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(factoryId)}/activate`, 'POST', {
      workspaceId: 'ws-factory',
      targetStage: 'readonly_or_draft_branch',
      boundaryConfirmed: true,
      humanConfirmed: true,
    });
    const brake2Fail = await srv.reqJson(`/thoughtdag/api/phytory-factory/${encodeURIComponent(factoryId)}/run`, 'POST', {
      workspaceId: 'ws-factory',
      writeTarget: 'readonly',
      entrySourceId: 'manifest-drop',
      dedupKey: 'leak-batch-3',
      artifactNote: 'leaked key sk-proj-abcdefghijklmnopqrstuvwxyz1234',
    });
    assert.equal(brake2Fail.status, 200);
    assert.equal(brake2Fail.payload.run.status, 'failed');
    assert.equal(brake2Fail.payload.run.brakes.brake1.status, 'passed');
    assert.equal(brake2Fail.payload.run.brakes.brake2.status, 'failed');
  } finally {
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
});
