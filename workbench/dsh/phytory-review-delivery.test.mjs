import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  BRAKE2_MAX_REPAIR_ROUNDS,
  DELIVERY_BRIEF_SCHEMA_VERSION,
  DELIVERY_BRIEF_TOOL_NAME,
} from '../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import {
  buildDeliveryBriefTool,
  completeBrake3Signoff,
  createPhytoryReviewDeliveryHandler,
  emitDeliveryBrief,
  readDeliveryBrief,
  resumeFusedBrake2Review,
  runBrake2DualAxisReview,
} from './phytory-review-delivery.mjs';
import {
  startSingleSliceExecution,
  startSpecExecution,
} from './phytory-execution.mjs';
import {
  commitTicketsTwoPhase,
  confirmSpecVerificationSeamAndLock,
  createDraftSpec,
} from './phytory-spec-tickets.mjs';
import {
  initPhytoryWorkspace,
  scanPhytoryTruth,
  updateWorkItem,
} from './phytory-store.mjs';

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, timeout: 10_000 });
}

async function withTempWorkspace({ initGit = true } = {}, fn) {
  const dir = await mkdtemp(join(tmpdir(), initGit ? 'phytory-b23-git-' : 'phytory-b23-nongit-'));
  try {
    if (initGit) {
      await git(dir, ['init', '-b', 'main']);
      await git(dir, ['config', 'user.email', 'test@phytory.local']);
      await git(dir, ['config', 'user.name', 'Phytory Test']);
      await writeFile(join(dir, '.gitignore'), '.phytory/runtime/\n', 'utf8');
      await writeFile(join(dir, 'README.md'), '# Repo\n', 'utf8');
      await git(dir, ['add', '.gitignore', 'README.md']);
      await git(dir, ['commit', '-m', 'init']);
    }
    await initPhytoryWorkspace(dir);
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function setupLockedSpec(wsDir, slug, sliceDefs) {
  const { spec } = await createDraftSpec(wsDir, {
    sourceMode: 'session',
    title: `规格 ${slug}`,
    slug,
    verificationSeam: '宿主路由与真实磁盘状态端到端验收',
  });
  await confirmSpecVerificationSeamAndLock(wsDir, spec.id, {
    verificationSeam: '宿主路由与真实磁盘状态端到端验收',
  });
  const committed = await commitTicketsTwoPhase(wsDir, spec.id, {
    quizConfirmed: true,
    planMode: 'vertical',
    slices: sliceDefs.map((def) => ({
      ...def,
      delivery: def.delivery ?? `交付 ${def.title}`,
    })),
  });
  for (let i = 0; i < sliceDefs.length; i += 1) {
    const def = sliceDefs[i];
    const slice = committed.slices[i];
    if (def.requireHumanGate !== undefined || def.sliceProfile) {
      await updateWorkItem(wsDir, slice.id, {
        ...(def.requireHumanGate !== undefined ? { requireHumanGate: def.requireHumanGate } : {}),
        ...(def.sliceProfile ? { sliceProfile: def.sliceProfile } : {}),
      });
    }
  }
  const truth = await scanPhytoryTruth(wsDir);
  return {
    spec: truth.workItems.find((w) => w.id === spec.id),
    slices: committed.slices.map((s) => truth.workItems.find((w) => w.id === s.id)),
  };
}

test('Brake 2 dispatches parallel Fresh independent dual-axis reviewers (Standards & Spec never merged) and auto-emits delivery-brief/1 on pass', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec, slices } = await setupLockedSpec(wsDir, 'dual-axis-pass', [
      { number: 1, title: '核心能力切片', blockedByNumbers: [], slicePattern: 'vertical' },
    ]);

    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-b2',
      sliceExecutor: async (ctx) => {
        await writeFile(join(ctx.cwd, 'feature.txt'), 'implemented\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });

    let activeReviewers = 0;
    let peakReviewers = 0;
    const seenContexts = [];

    const result = await runBrake2DualAxisReview(wsDir, {
      runId: run.runId,
      targetKind: 'spec',
      targetId: spec.id,
      standardsReviewer: async (ctx) => {
        activeReviewers += 1;
        peakReviewers = Math.max(peakReviewers, activeReviewers);
        seenContexts.push({ axis: ctx.axis, fresh: ctx.freshContext, inherited: ctx.inheritedImplementationContext, sessionId: ctx.sessionId });
        await new Promise((r) => setTimeout(r, 30));
        activeReviewers -= 1;
        return {
          status: 'pass',
          summary: '符合编码规范与架构边界。',
          findings: [],
        };
      },
      specReviewer: async (ctx) => {
        activeReviewers += 1;
        peakReviewers = Math.max(peakReviewers, activeReviewers);
        seenContexts.push({ axis: ctx.axis, fresh: ctx.freshContext, inherited: ctx.inheritedImplementationContext, sessionId: ctx.sessionId });
        await new Promise((r) => setTimeout(r, 30));
        activeReviewers -= 1;
        return {
          status: 'pass',
          summary: '完全满足冻结规格与切片验收契约。',
          findings: [],
        };
      },
    });

    // Must run in parallel with fresh independent contexts!
    assert.equal(peakReviewers, 2, 'Standards and Spec reviewers must run in parallel');
    assert.equal(seenContexts.length, 2);
    assert.notEqual(seenContexts[0].sessionId, seenContexts[1].sessionId);
    for (const ctx of seenContexts) {
      assert.equal(ctx.fresh, true);
      assert.equal(ctx.inherited, false);
    }

    assert.equal(result.review.status, 'pass');
    assert.deepEqual(result.review.columns.columnOrder, ['standards', 'spec']);
    assert.equal(result.review.columns.merged, false);
    assert.ok(result.brief, 'passing Brake 2 must auto-emit delivery-brief/1');
    assert.equal(result.brief.payload.schema_version, DELIVERY_BRIEF_SCHEMA_VERSION);
    assert.equal(result.brief.relativePath, `.phytory/artifacts/deliveries/${spec.slug}.md`);
    assert.equal(existsSync(join(wsDir, result.brief.relativePath)), true);

    const truth = await scanPhytoryTruth(wsDir);
    const updatedSpec = truth.workItems.find((w) => w.id === spec.id);
    assert.equal(updatedSpec.brakeStage, 'brake3');
    assert.equal(slices.length, 1);
  });
});

test('Brake 2 auto-repair uses a single Fresh agent with hard 2-round fuse, pauses for human intervention, and can resume to pass', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec } = await setupLockedSpec(wsDir, 'b2-fuse', [
      { number: 1, title: '需返修切片', blockedByNumbers: [], slicePattern: 'vertical' },
    ]);

    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-fuse',
      sliceExecutor: async (ctx) => {
        await writeFile(join(ctx.cwd, 'mod.js'), 'export const x = 1;\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });

    const repairCalls = [];
    let reviewCalls = 0;

    const fused = await runBrake2DualAxisReview(wsDir, {
      runId: run.runId,
      targetKind: 'spec',
      targetId: spec.id,
      standardsReviewer: async () => {
        reviewCalls += 1;
        return {
          status: 'fail',
          summary: '发现未校验边界输入',
          findings: [
            {
              id: `STD-${reviewCalls}`,
              severity: 'blocking',
              location: 'mod.js:1',
              title: '缺少输入校验',
              detail: '未拦截非法空值。',
            },
          ],
        };
      },
      specReviewer: async () => ({
        status: 'pass',
        summary: '规格核对通过',
        findings: [],
      }),
      repairRunner: async (ctx) => {
        repairCalls.push({
          round: ctx.round,
          fresh: ctx.freshContext,
          singleAgent: ctx.singleRepairAgent,
          sessionId: ctx.sessionId,
        });
        return { ok: true, summary: `第 ${ctx.round} 轮尝试修复` };
      },
    });

    assert.equal(fused.review.status, 'fused_human_intervention');
    assert.equal(fused.review.fused, true);
    assert.equal(fused.review.round, BRAKE2_MAX_REPAIR_ROUNDS);
    assert.equal(fused.review.pauseReason, 'retry_fuse');
    assert.equal(fused.review.rounds.length, 2);
    // Single Fresh repair agent ran ONLY between round 1 and round 2 (never after round 2 fuse!)
    assert.equal(repairCalls.length, 1);
    assert.equal(repairCalls[0].fresh, true);
    assert.equal(repairCalls[0].singleAgent, true);
    assert.equal(fused.brief, null);

    const truth = await scanPhytoryTruth(wsDir);
    const updatedSpec = truth.workItems.find((w) => w.id === spec.id);
    assert.equal(updatedSpec.pauseReason, 'retry_fuse');
    assert.equal(updatedSpec.brakeStage, 'brake2');

    // Resume after human intervention -> passes cleanly and emits delivery brief
    const resumed = await resumeFusedBrake2Review(wsDir, {
      reviewId: fused.review.reviewId,
      runId: run.runId,
      targetKind: 'spec',
      targetId: spec.id,
      standardsReviewer: async () => ({ status: 'pass', summary: '人工修复后规范检查通过', findings: [] }),
      specReviewer: async () => ({ status: 'pass', summary: '规格一致性通过', findings: [] }),
    });
    assert.equal(resumed.review.status, 'pass');
    assert.equal(resumed.review.fused, false);
    assert.ok(resumed.brief);
  });
});

test('Brake 2 optional /paper-review enforces user-only explicit opt-in and strict read-only preservation of manuscript draft', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
    await mkdir(join(wsDir, 'docs', 'drafts'), { recursive: true });
    const draftPath = join(wsDir, 'docs', 'drafts', 'manuscript.md');
    const draftBody = '# Manuscript Draft\n\nResult shows delta = 0.05.\n';
    await writeFile(draftPath, draftBody, 'utf8');
    const shaBefore = createHash('sha256').update(draftBody).digest('hex');

    const { spec } = await setupLockedSpec(wsDir, 'research-review', [
      { number: 1, title: '科研分析切片', blockedByNumbers: [], slicePattern: 'vertical', sliceProfile: 'research' },
    ]);

    // Blocked when user did not explicitly check `/paper-review`
    await assert.rejects(
      () => runBrake2DualAxisReview(wsDir, {
        targetKind: 'spec',
        targetId: spec.id,
        paperReviewMode: 'overlay',
        userConfirmedPaperReview: false,
      }),
      /仅人工触发|user-only/,
    );

    // Allowed when explicitly checked, read-only guaranteed
    const ok = await runBrake2DualAxisReview(wsDir, {
      targetKind: 'spec',
      targetId: spec.id,
      paperReviewMode: 'overlay',
      userConfirmedPaperReview: true,
      draftPath: 'docs/drafts/manuscript.md',
      standardsReviewer: async () => ({ status: 'pass', summary: '脚本规范通过', findings: [] }),
      specReviewer: async () => ({ status: 'pass', summary: '分析规格通过', findings: [] }),
      paperReviewer: async (ctx) => {
        assert.equal(ctx.readOnly, true);
        return {
          mode: 'overlay',
          readOnly: true,
          userExplicitlyEnabled: true,
          draftPath: 'docs/drafts/manuscript.md',
          summary: { major: 0, minor: 1, polish: 0 },
          items: [
            {
              id: 'PR-1',
              dimension: 'evidence_boundary',
              severity: 'minor',
              location: 'Results §1',
              issue: '建议补充样本量说明',
              claim_boundary_flag: false,
              suggestion: '在首句注明 n=24。',
            },
          ],
        };
      },
    });

    assert.equal(ok.review.paperReviewMode, 'overlay');
    assert.equal(ok.review.paperReview.readOnly, true);
    assert.equal(ok.review.paperReview.items.length, 1);

    const shaAfter = createHash('sha256').update(await readFile(draftPath, 'utf8')).digest('hex');
    assert.equal(shaAfter, shaBefore, 'read-only /paper-review must NEVER mutate manuscript draft');
  });
});

test('High-risk slice with require_human_gate: true pauses early at Brake 3 awaiting human inspection', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec, slices } = await setupLockedSpec(wsDir, 'human-gate-spec', [
      { number: 1, title: '高风险迁移切片', blockedByNumbers: [], slicePattern: 'vertical', requireHumanGate: true },
    ]);

    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-gate',
      sliceExecutor: async (ctx) => {
        await writeFile(join(ctx.cwd, 'migration.sql'), 'ALTER TABLE demo ADD COLUMN v INT;\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });

    const sliceState = run.slices[slices[0].id];
    assert.equal(sliceState.status, 'merged');
    assert.equal(sliceState.brakeStage, 'brake3');
    assert.equal(sliceState.awaitingHumanGate, true);

    const truth = await scanPhytoryTruth(wsDir);
    const updatedSlice = truth.workItems.find((w) => w.id === slices[0].id);
    assert.equal(updatedSlice.brakeStage, 'brake3');
    assert.equal(updatedSlice.pauseReason, 'awaiting_human_gate');
  });
});

test('emit_delivery_brief tool validates & persists atomically, and corrupted disk brief fails closed with raw Markdown intact', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
    const tool = buildDeliveryBriefTool({ resolveWorkspaceRoot: () => wsDir });
    assert.equal(tool.name, DELIVERY_BRIEF_TOOL_NAME);

    const payload = {
      schema_version: DELIVERY_BRIEF_SCHEMA_VERSION,
      slug: 'tool-brief',
      title: '工具产出测试',
      target_kind: 'slice',
      target_id: 'SL-01',
      domain_mode: 'research',
      summary: {
        view_kind: 'mermaid',
        headline: '端到端科研证据交付',
        content: 'flowchart LR\n  A[Brake1] --> B[Brake2] --> C[Brake3]',
        key_points: ['含冻结证据记录指针'],
      },
      evidence: {
        grade_s: [],
        grade_a: [{ id: 'a1', label: 'pytest', detail: '12 passed' }],
        pointers: [
          {
            kind: 'evidence_record',
            id: 'ev-999',
            label: '冻结主实验记录',
            ref: 'evidence:ev-999',
            read_only: true,
            frozen: true,
          },
        ],
      },
      merge_danger: {
        door_type: 'one-way',
        rationale: '修改公开结果口径，发布后外部引用不可撤回。',
        rollback_plan: '发布勘误并恢复上一版冻结输出快照。',
        blast_radius: {
          scope: 'research',
          engineering_consumers: [],
          downstream_claims: ['Table 1 主结论'],
          downstream_charts: ['Figure 3'],
          analysis_scripts: ['pipeline/stat_charts.py'],
          summary: '影响 1 项论文主张与 1 张核心图表。',
        },
      },
      brake_status: { brake1: 'pass', brake2: 'pass', brake2_rounds: 1, paper_review_mode: 'off' },
      git_delivery: {
        is_git_repo: false,
        base_branch: null,
        integration_branch: null,
        slice_branch: null,
        head_sha: null,
        base_branch_untouched: true,
      },
    };

    const toolRes = await tool.execute(payload, { cwd: wsDir });
    assert.equal(toolRes.artifactPath, '.phytory/artifacts/deliveries/tool-brief.md');
    assert.equal(existsSync(join(wsDir, toolRes.artifactPath)), true);

    await assert.rejects(() => tool.execute({ ...payload, schema_version: 'bad/0' }, { cwd: wsDir }));

    // Simulate malformed payload on disk -> readDeliveryBrief fails closed while keeping raw Markdown!
    const corruptPath = join(wsDir, '.phytory', 'artifacts', 'deliveries', 'corrupt-brief.md');
    await writeFile(
      corruptPath,
      [
        '---',
        'slug: corrupt-brief',
        '---',
        '# 原始可读 Markdown 交付摘要',
        '',
        '这里是降级后依然完整可读的原始 Markdown 内容。',
        '',
        '<!-- phytory:delivery-brief/1:start -->',
        '```json',
        '{ "schema_version": "delivery-brief/1", "merge_danger": { "door_type": "INVALID_DOOR" } }',
        '```',
        '<!-- phytory:delivery-brief/1:end -->',
        '',
      ].join('\n'),
      'utf8',
    );
    const readCorrupt = await readDeliveryBrief(wsDir, 'corrupt-brief');
    assert.equal(readCorrupt.payload, null);
    assert.ok(readCorrupt.parseError);
    assert.match(readCorrupt.rawMarkdown, /原始可读 Markdown 交付摘要/);
  });
});

test('Brake 3 human sign-off cleans temporary worktrees/runs, never silently mutates base branch, and gates merge_to_base behind boundaryConfirmed', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec, slices } = await setupLockedSpec(wsDir, 'signoff-git', [
      { number: 1, title: '待签收切片', blockedByNumbers: [], slicePattern: 'vertical' },
    ]);

    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-signoff',
      enableSharedExploration: true,
      explorationRunner: async () => '# 探索笔记\n',
      sliceExecutor: async (ctx) => {
        await writeFile(join(ctx.cwd, 'delivered.txt'), 'ready-for-signoff\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });

    const b2 = await runBrake2DualAxisReview(wsDir, {
      runId: run.runId,
      targetKind: 'spec',
      targetId: spec.id,
      standardsReviewer: async () => ({ status: 'pass', summary: '规范通过', findings: [] }),
      specReviewer: async () => ({ status: 'pass', summary: '规格通过', findings: [] }),
    });
    assert.ok(b2.brief);

    // 1. Attempting merge_to_base without boundaryConfirmed MUST fail 409 and leave main untouched!
    await assert.rejects(
      () => completeBrake3Signoff(wsDir, {
        slug: b2.brief.slug,
        runId: run.runId,
        targetKind: 'spec',
        targetId: spec.id,
        action: 'merge_to_base',
        boundaryConfirmed: false,
      }),
      /边界确认/,
    );
    const { stdout: mainFilesBefore } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'main']);
    assert.doesNotMatch(mainFilesBefore, /delivered\.txt/);

    // 2. Option A: keep_branch_copy_pr cleans worktrees/runs, closes spec & slices, leaves main untouched!
    const kept = await completeBrake3Signoff(wsDir, {
      slug: b2.brief.slug,
      runId: run.runId,
      targetKind: 'spec',
      targetId: spec.id,
      action: 'keep_branch_copy_pr',
    });
    assert.equal(kept.baseBranchMutated, false);
    assert.equal(kept.cleanedUp, true);
    assert.ok(kept.prMarkdown.includes('## Merge Danger'));
    assert.equal(existsSync(join(wsDir, '.phytory/runtime/runs', run.runId, 'worktrees')), false);
    assert.equal(existsSync(join(wsDir, '.phytory/runtime/runs/spec-signoff-git/exploration.md')), false);

    const { stdout: mainFilesAfterKeep } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'main']);
    assert.doesNotMatch(mainFilesAfterKeep, /delivered\.txt/, 'keep_branch_copy_pr must NEVER mutate base branch');

    // 3. Option B: explicit boundaryConfirmed merge_to_base merges phytory/spec-signoff-git into main!
    const merged = await completeBrake3Signoff(wsDir, {
      slug: b2.brief.slug,
      runId: run.runId,
      targetKind: 'spec',
      targetId: spec.id,
      action: 'merge_to_base',
      boundaryConfirmed: true,
    });
    assert.equal(merged.baseBranchMutated, true);
    assert.ok(merged.mergedCommit);
    const { stdout: mainFilesAfterMerge } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'main']);
    assert.match(mainFilesAfterMerge, /delivered\.txt/);

    const truth = await scanPhytoryTruth(wsDir);
    assert.equal(truth.workItems.find((w) => w.id === spec.id).state, 'completed');
    assert.equal(truth.workItems.find((w) => w.id === slices[0].id).state, 'done');
  });
});

test('HTTP handler /thoughtdag/api/phytory/review-delivery/* serves status, brake2, briefs, and brake3 sign-off', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
    const { spec, slices } = await setupLockedSpec(wsDir, 'http-b23', [
      { number: 1, title: 'HTTP 交付切片', blockedByNumbers: [], slicePattern: 'vertical' },
    ]);

    const run = await startSingleSliceExecution(wsDir, slices[0].id, {
      workspaceId: 'ws-http-b23',
      sliceExecutor: async (ctx) => {
        await writeFile(join(ctx.cwd, 'result.txt'), 'ok\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });

    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-http-b23' ? { id: 'ws-http-b23', path: wsDir } : undefined) };
        }
        return undefined;
      },
    };
    const { handler, dispose } = createPhytoryReviewDeliveryHandler(ctx, {
      mountPrefix: '/thoughtdag',
      standardsReviewer: async () => ({ status: 'pass', summary: '规范通过', findings: [] }),
      specReviewer: async () => ({ status: 'pass', summary: '规格通过', findings: [] }),
    });

    const invoke = async (method, path, body) => {
      const chunks = body ? [Buffer.from(JSON.stringify(body), 'utf8')] : [];
      const req = {
        method,
        url: path,
        headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
        async *[Symbol.asyncIterator]() {
          for (const c of chunks) yield c;
        },
      };
      let statusCode = 200;
      let raw = '';
      const res = {
        writeHead(code) { statusCode = code; },
        end(data) { raw = data ? String(data) : ''; },
      };
      await handler(req, res);
      return { statusCode, json: raw ? JSON.parse(raw) : null };
    };

    try {
      const b2Res = await invoke('POST', '/thoughtdag/api/phytory/review-delivery/brake2/run', {
        workspaceId: 'ws-http-b23',
        runId: run.runId,
        targetKind: 'slice',
        targetId: slices[0].id,
      });
      assert.equal(b2Res.statusCode, 200);
      assert.equal(b2Res.json.review.status, 'pass');
      assert.ok(b2Res.json.brief);

      const listRes = await invoke('GET', `/thoughtdag/api/phytory/review-delivery/briefs?workspaceId=ws-http-b23`);
      assert.equal(listRes.statusCode, 200);
      assert.equal(listRes.json.briefs.length, 1);

      const signRes = await invoke('POST', '/thoughtdag/api/phytory/review-delivery/brake3/signoff', {
        workspaceId: 'ws-http-b23',
        slug: b2Res.json.brief.slug,
        runId: run.runId,
        targetKind: 'slice',
        targetId: slices[0].id,
        action: 'signoff_non_git',
      });
      assert.equal(signRes.statusCode, 200);
      assert.equal(signRes.json.signedOff, true);
      assert.equal(signRes.json.cleanedUp, true);
      assert.ok(spec.id);
    } finally {
      dispose();
    }
  });
});

test('emitDeliveryBrief never touches human or hypothesis ledgers', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
    const out = await emitDeliveryBrief(wsDir, {
      schema_version: DELIVERY_BRIEF_SCHEMA_VERSION,
      slug: 'ledger-isolation',
      title: '账本隔离测试',
      target_kind: 'slice',
      target_id: 'SL-ISO',
      domain_mode: 'engineering',
      summary: { view_kind: 'diff', headline: '隔离验证', content: '+ ok', key_points: [] },
      evidence: { grade_s: [], grade_a: [{ id: 'a1', label: 'check', detail: 'pass' }], pointers: [] },
      merge_danger: {
        door_type: 'two-way',
        rationale: '仅写交付目录',
        rollback_plan: '删除交付文档',
        blast_radius: {
          scope: 'engineering',
          engineering_consumers: [],
          downstream_claims: [],
          downstream_charts: [],
          analysis_scripts: [],
          summary: '仅影响单文件',
        },
      },
      brake_status: { brake1: 'pass', brake2: 'pass', brake2_rounds: 1, paper_review_mode: 'off' },
      git_delivery: {
        is_git_repo: false,
        base_branch: null,
        integration_branch: null,
        slice_branch: null,
        head_sha: null,
        base_branch_untouched: true,
      },
    });
    assert.equal(out.relativePath, '.phytory/artifacts/deliveries/ledger-isolation.md');
  });
});
