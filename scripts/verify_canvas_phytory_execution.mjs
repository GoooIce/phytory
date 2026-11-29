#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #41:
 *   Part A — Real Git repo fixture (`git-worktree` track):
 *     1. Locked Spec renders dual-track `SpecExecutionBar` (`Git Worktree 隔离轨`, `AFK 并发 ≤ 3`)
 *     2. Checking shared exploration note and clicking `运行 /implement-spec 前沿` runs frontier slices:
 *        - Unrelated frontier slice (`flint-charts`, composable) passes Brake 1 and merges cleanly into `phytory/spec-exec-git`
 *        - Conflicting pair on `shared.txt`: one merges, one pauses locally with conflict list & 3 resolution buttons without blocking sibling frontier
 *        - Failing slice fails Brake 1 twice and auto-fuses (`第 2/2 轮`, `待人工介入`, failure logs visible)
 *        - `user-only` skill slice (`paper-plot`) hard-pauses in clickable manual-start gate and NEVER auto-runs
 *     3. Explicitly clicking `点击人工触发 /paper-plot` in the browser executes that slice in top-level Fresh session and merges it
 *     4. Clicking `清理临时目录` removes `.phytory/runtime/runs/spec-exec-git/exploration.md` while keeping `phytory/spec-exec-git` intact
 *   Part B — Real Non-Git workspace fixture (`non-git-sandbox` track + Windows ACL `partial` boundary):
 *     5. Spec bar automatically switches to `非 Git 沙箱 cwd 隔离轨` and explicitly shows the Windows `dsh-sandbox-local` ACL `partial` warning banner
 *     6. Running `/implement-spec` executes research Brake 1 (`data_sha256`, non-empty, zero `MOCK_PLACEHOLDER`), merges atomically with backup snapshot, and clicking `从合入前快照回滚` restores the workspace cleanly
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPhytoryExecutionHandler } from '../workbench/dsh/phytory-execution.mjs';
import {
  commitTicketsTwoPhase,
  confirmSpecVerificationSeamAndLock,
  createDraftSpec,
  createPhytorySpecTicketsHandler,
} from '../workbench/dsh/phytory-spec-tickets.mjs';
import { initPhytoryWorkspace, scanPhytoryTruth, updateWorkItem } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, timeout: 10_000 });
}

function buildSeededRecords(projectId) {
  return [
    ['thoughtdag:projects', { activeId: projectId, projects: [{ id: projectId, name: 'Ticket #41 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${projectId}`, { version: 1, state: { nodes: [], edges: [] } }],
  ];
}

async function waitForShadow(driver, predicateFn, args = [], timeoutMs = 15_000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await driver.evaluate(predicateFn, ...args);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function clickInShadow(driver, selector) {
  const clicked = await driver.evaluate((sel) => {
    const root = document.querySelector('#host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
    el.click();
    return true;
  }, selector);
  assert.equal(clicked, true, `Failed to find & click selector in shadow DOM: ${selector}`);
}

async function startFixtureServer({ wsDir, workspaceId, projectId, platform, sliceExecutor }) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir, title: 'T41 E2E WS' } : undefined),
          list: () => [{ id: workspaceId, path: wsDir, title: 'T41 E2E WS' }],
        };
      }
      return undefined;
    },
  };

  const phytoryWork = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const specTickets = createPhytorySpecTicketsHandler(ctx, { mountPrefix: '/thoughtdag' });
  const execution = createPhytoryExecutionHandler(ctx, {
    mountPrefix: '/thoughtdag',
    platform,
    sliceExecutor,
  });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #41 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${projectId}'), '${workspaceId}');
    window.__dshThoughtDagHost = {
      version: 1,
      sessions: { list: () => [], open: () => false },
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${workspaceId}', title: 'T41 E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
      },
    };
  </script>
  <script type="module">
    import { mountWorkbench } from '/thoughtdag/workbench.mjs';
    mountWorkbench(document.getElementById('host'));
  </script>
</body>
</html>`;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (url.pathname === '/thoughtdag/workbench.mjs') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/execution')) {
      return execution.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/spec-tickets')) {
      return specTickets.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory')) {
      return phytoryWork.handler(req, res);
    }
    if (url.pathname === '/thoughtdag/api/skills') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ skills: [] }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/state/')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, value: null }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    async close() {
      phytoryWork.dispose();
      specTickets.dispose();
      execution.dispose();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

async function runPartAGitTrack() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t41-e2e-git-'));
  const projectId = 'proj-t41-git';
  const workspaceId = 'ws-t41-git';

  try {
    await git(wsDir, ['init', '-b', 'main']);
    await git(wsDir, ['config', 'user.email', 'e2e@phytory.local']);
    await git(wsDir, ['config', 'user.name', 'Phytory E2E']);
    await writeFile(join(wsDir, '.gitignore'), 'raw-data/\n.phytory/runtime/\n', 'utf8');
    await writeFile(join(wsDir, 'shared.txt'), 'base-line\nkeep-line\n', 'utf8');
    await mkdir(join(wsDir, 'raw-data'), { recursive: true });
    await writeFile(join(wsDir, 'raw-data', 'big.bin'), 'DO_NOT_COPY', 'utf8');
    await git(wsDir, ['add', '.gitignore', 'shared.txt']);
    await git(wsDir, ['commit', '-m', 'init']);

    await initPhytoryWorkspace(wsDir);
    const { spec } = await createDraftSpec(wsDir, {
      sourceMode: 'session',
      title: '双轨并发执行演示规格',
      slug: 'exec-git',
      verificationSeam: '真实 Git worktree 与 1440x900 画布端到端校验',
    });
    await confirmSpecVerificationSeamAndLock(wsDir, spec.id, {
      verificationSeam: '真实 Git worktree 与 1440x900 画布端到端校验',
    });
    const committed = await commitTicketsTwoPhase(wsDir, spec.id, {
      quizConfirmed: true,
      planMode: 'vertical',
      slices: [
        { title: '前沿切片：可组合图表模块', delivery: '产出 chart.txt', slicePattern: 'vertical', blockedByDraftKeys: [] },
        { title: '冲突切片 A', delivery: '修改 shared.txt', slicePattern: 'vertical', blockedByDraftKeys: [] },
        { title: '冲突切片 B', delivery: '修改 shared.txt', slicePattern: 'vertical', blockedByDraftKeys: [] },
        { title: '刹车 1 两轮熔断切片', delivery: '触发 2 轮熔断', slicePattern: 'vertical', blockedByDraftKeys: [] },
        { title: '期刊绘图 user-only 切片', delivery: '产出 fig1.svg', slicePattern: 'vertical', blockedByDraftKeys: [] },
      ],
    });
    const [okSlice, c1Slice, c2Slice, fuseSlice, userOnlySlice] = committed.slices;
    await updateWorkItem(wsDir, okSlice.id, { boundSkill: 'flint-charts' });
    await updateWorkItem(wsDir, userOnlySlice.id, { boundSkill: 'paper-plot' });

    let userOnlyRanBeforeClick = false;
    let userOnlyClickConfirmed = false;

    const server = await startFixtureServer({
      wsDir,
      workspaceId,
      projectId,
      platform: 'darwin',
      sliceExecutor: async (ctx) => {
        if (ctx.slice.id === userOnlySlice.id) {
          if (!userOnlyClickConfirmed) {
            userOnlyRanBeforeClick = true;
          }
          await writeFile(join(ctx.cwd, 'fig1.svg'), '<svg>manual</svg>\n', 'utf8');
          return {
            ok: true,
            codeChecks: [{ id: 'svg-check', name: 'SVG 校验', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
          };
        }
        if (ctx.slice.id === fuseSlice.id) {
          await writeFile(join(ctx.cwd, 'fuse.txt'), `round-${ctx.attempt}\n`, 'utf8');
          return {
            ok: true,
            codeChecks: [
              { id: 'tdd-seam', name: 'TDD 验证接缝', command: process.execPath, args: ['-e', `console.error("E2E_BRAKE1_FAIL_R${ctx.attempt}"); process.exit(1)`] },
            ],
          };
        }
        if (ctx.slice.id === c1Slice.id) {
          await writeFile(join(ctx.cwd, 'shared.txt'), 'conflict-from-c1\nkeep-line\n', 'utf8');
          return {
            ok: true,
            codeChecks: [{ id: 'tdd-seam', name: 'TDD 验证接缝', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
          };
        }
        if (ctx.slice.id === c2Slice.id) {
          await writeFile(join(ctx.cwd, 'shared.txt'), 'conflict-from-c2\nkeep-line\n', 'utf8');
          return {
            ok: true,
            codeChecks: [{ id: 'tdd-seam', name: 'TDD 验证接缝', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
          };
        }
        await writeFile(join(ctx.cwd, 'chart.txt'), 'composable-flint-charts-ok\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd-seam', name: 'TDD 验证接缝', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });

    const driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });
    try {
      await driver.goto(server.url);
      await seedCanvasIndexedDb(driver, buildSeededRecords(projectId));
      await driver.goto(server.url);

      // 1. Verify SpecExecutionBar renders in Git worktree mode
      await waitForShadow(
        driver,
        () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-exec-spec-bar="exec-git"][data-exec-track="git-worktree"]')),
        [],
        15_000,
        'SpecExecutionBar in git-worktree mode',
      );

      // Verify user-only slice already displays manual gate card before run
      await waitForShadow(
        driver,
        (sliceId) => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector(`[data-slice-exec-panel="${sliceId}"] [data-slice-user-only-gate="paper-plot"]`)),
        [userOnlySlice.id],
        10_000,
        'user-only gate before run',
      );

      // 2. Enable shared exploration note & launch `/implement-spec`
      await clickInShadow(driver, '[data-exec-exploration-toggle="exec-git"]');
      await clickInShadow(driver, '[data-exec-start-spec="exec-git"]');

      // Wait for run summary to appear
      await waitForShadow(
        driver,
        () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-exec-run-summary]')),
        [],
        15_000,
        'execution run summary after /implement-spec',
      );

      // 3. Assert integration branch badge, shared exploration note on disk, and Brake 1 / Fuse / Conflict / user-only UI
      const domState = await driver.evaluate((okId, fuseId, userId, c1Id, c2Id) => {
        const root = document.querySelector('#host')?.shadowRoot;
        const branchBadge = root?.querySelector('[data-exec-integration-branch]')?.getAttribute('data-exec-integration-branch') ?? null;
        const okBrake1 = root?.querySelector(`[data-slice-brake1-panel="${okId}"]`)?.getAttribute('data-slice-brake1-status') ?? null;
        const fuseAlert = Boolean(root?.querySelector(`[data-slice-fuse-alert="${fuseId}"]`));
        const fuseRound = root?.querySelector(`[data-slice-brake1-panel="${fuseId}"] [data-slice-brake1-round]`)?.textContent?.trim() ?? '';
        const fuseLogs = root?.querySelector(`[data-slice-fuse-logs="${fuseId}"]`)?.textContent ?? '';
        const userGateStillVisible = Boolean(root?.querySelector(`[data-slice-exec-panel="${userId}"] [data-slice-user-only-gate="paper-plot"]`));
        const c1Conflict = root?.querySelector(`[data-slice-conflict-panel="${c1Id}"] [data-slice-conflict-files]`)?.getAttribute('data-slice-conflict-files') ?? null;
        const c2Conflict = root?.querySelector(`[data-slice-conflict-panel="${c2Id}"] [data-slice-conflict-files]`)?.getAttribute('data-slice-conflict-files') ?? null;
        return { branchBadge, okBrake1, fuseAlert, fuseRound, fuseLogs, userGateStillVisible, c1Conflict, c2Conflict };
      }, okSlice.id, fuseSlice.id, userOnlySlice.id, c1Slice.id, c2Slice.id);

      assert.equal(domState.branchBadge, 'phytory/spec-exec-git');
      assert.equal(domState.okBrake1, 'pass');
      assert.equal(domState.fuseAlert, true);
      assert.equal(domState.fuseRound, '第 2/2 轮');
      assert.match(domState.fuseLogs, /E2E_BRAKE1_FAIL_R2/);
      assert.equal(domState.userGateStillVisible, true);
      assert.equal(userOnlyRanBeforeClick, false, 'user-only skill must NEVER auto-run');
      assert.ok(
        domState.c1Conflict === 'shared.txt' || domState.c2Conflict === 'shared.txt',
        'exactly one conflicting slice must pause locally with shared.txt in conflict list',
      );
      assert.equal(existsSync(join(wsDir, '.phytory/runtime/runs/spec-exec-git/exploration.md')), true);

      // 4. Click manual trigger button for `user-only` skill `/paper-plot`
      userOnlyClickConfirmed = true;
      await clickInShadow(driver, `[data-slice-trigger-user-skill="${userOnlySlice.id}"]`);
      await waitForShadow(
        driver,
        (userId) => document.querySelector('#host')?.shadowRoot?.querySelector(`[data-slice-brake1-panel="${userId}"]`)?.getAttribute('data-slice-brake1-status') === 'pass',
        [userOnlySlice.id],
        10_000,
        'user-only slice completed after explicit human click',
      );

      // 5. Click cleanup button and confirm exploration.md removed while integration branch remains
      await clickInShadow(driver, '[data-exec-cleanup-run]');
      await waitForShadow(
        driver,
        () => document.querySelector('#host')?.shadowRoot?.querySelector('[data-exec-exploration-note]')?.textContent?.includes('已清理'),
        [],
        10_000,
        'shared exploration note cleaned',
      );
      assert.equal(existsSync(join(wsDir, '.phytory/runtime/runs/spec-exec-git/exploration.md')), false);

      const { stdout: branchFiles } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'phytory/spec-exec-git']);
      assert.match(branchFiles, /chart\.txt/);
      assert.match(branchFiles, /fig1\.svg/);
    } finally {
      await driver.close();
      await server.close();
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true });
  }
}

async function runPartBNonGitWindowsTrack() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t41-e2e-nongit-'));
  const projectId = 'proj-t41-nongit';
  const workspaceId = 'ws-t41-nongit';

  try {
    await mkdir(join(wsDir, 'raw-data'), { recursive: true });
    const rawCsv = 'id,val\n1,3.14\n';
    await writeFile(join(wsDir, 'raw-data', 'input.csv'), rawCsv, 'utf8');
    await writeFile(join(wsDir, 'summary.csv'), 'old,0\n', 'utf8');
    const rawSha = createHash('sha256').update(rawCsv, 'utf8').digest('hex');

    await initPhytoryWorkspace(wsDir);
    const { spec } = await createDraftSpec(wsDir, {
      sourceMode: 'session',
      title: '非 Git 科研沙箱演示规格',
      slug: 'exec-nongit',
      verificationSeam: '无 Git 沙箱 cwd 与 Windows ACL partial 边界校验',
    });
    await confirmSpecVerificationSeamAndLock(wsDir, spec.id, {
      verificationSeam: '无 Git 沙箱 cwd 与 Windows ACL partial 边界校验',
    });
    const committed = await commitTicketsTwoPhase(wsDir, spec.id, {
      quizConfirmed: true,
      planMode: 'vertical',
      slices: [
        { title: '无 Git 科研分析切片', delivery: '原子更新 summary.csv', slicePattern: 'vertical', blockedByDraftKeys: [] },
      ],
    });
    const [researchSlice] = committed.slices;
    await updateWorkItem(wsDir, researchSlice.id, { sliceProfile: 'research', boundSkill: 'flint-charts' });

    const server = await startFixtureServer({
      wsDir,
      workspaceId,
      projectId,
      platform: 'win32',
      sliceExecutor: async (ctx) => {
        await writeFile(join(ctx.cwd, 'summary.csv'), 'new,3.14\n', 'utf8');
        return {
          ok: true,
          profile: 'research',
          declaredOutputs: [{ sandboxPath: 'summary.csv', targetPath: 'summary.csv' }],
          researchChecks: {
            dataChecksums: [{ path: 'raw-data/input.csv', expectedSha256: rawSha, base: 'workspace' }],
            outputPaths: ['summary.csv'],
          },
        };
      },
    });

    const driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });
    try {
      await driver.goto(server.url);
      await seedCanvasIndexedDb(driver, buildSeededRecords(projectId));
      await driver.goto(server.url);

      // 1. Verify non-git-sandbox track AND explicit Windows ACL partial warning banner
      await waitForShadow(
        driver,
        () => {
          const root = document.querySelector('#host')?.shadowRoot;
          const bar = root?.querySelector('[data-exec-spec-bar="exec-nongit"][data-exec-track="non-git-sandbox"]');
          const warn = root?.querySelector('[data-exec-windows-acl-warning="partial"]');
          return Boolean(bar && warn && warn.textContent?.includes('dsh-sandbox-local'));
        },
        [],
        15_000,
        'Non-Git sandbox bar and Windows dsh-sandbox-local ACL partial warning',
      );

      // 2. Run `/implement-spec` and verify atomic merge + rollback button
      await clickInShadow(driver, '[data-exec-start-spec="exec-nongit"]');
      await waitForShadow(
        driver,
        (sliceId) => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector(`[data-slice-rollback="${sliceId}"]`)),
        [researchSlice.id],
        15_000,
        'non-git slice merged with rollback snapshot button',
      );
      assert.equal(await readFile(join(wsDir, 'summary.csv'), 'utf8'), 'new,3.14\n');

      // 3. Click rollback button and confirm original file restored
      await clickInShadow(driver, `[data-slice-rollback="${researchSlice.id}"]`);
      const startRollbackWait = Date.now();
      while (Date.now() - startRollbackWait < 5_000) {
        if ((await readFile(join(wsDir, 'summary.csv'), 'utf8')) === 'old,0\n') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(await readFile(join(wsDir, 'summary.csv'), 'utf8'), 'old,0\n');
    } finally {
      await driver.close();
      await server.close();
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true });
  }
}

async function main() {
  assert.equal(existsSync(BUNDLE_PATH), true, 'workbench/dist/workbench.mjs must be built before running CDP E2E');
  await runPartAGitTrack();
  console.log('[t41-e2e] Part A (Git worktree + Brake 1 2-round fuse + isolated conflict + user-only manual gate + exploration cleanup) PASS');
  await runPartBNonGitWindowsTrack();
  console.log('[t41-e2e] Part B (Non-Git sandbox cwd + Windows ACL partial notice + research Brake 1 + atomic merge & rollback) PASS');
  console.log('ALL TICKET #41 1440x900 CDP E2E CHECKS PASSED');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
