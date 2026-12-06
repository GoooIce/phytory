/**
 * Dual-track execution isolation & frontier orchestrator (`/implement` & `/implement-spec`)
 * with Brake 1 deterministic guardrails, sequential frontier execution, `user-only` skill
 * hard pause gate, unexpected-block top-level takeover, and isolated single-slice conflict pause
 * (Spec #33, Ticket #41, ADR-0004).
 *
 * Mounts `/thoughtdag/api/phytory/execution/*`:
 *   - GET  /thoughtdag/api/phytory/execution/runs
 *   - GET  /thoughtdag/api/phytory/execution/runs/:runId
 *   - POST /thoughtdag/api/phytory/execution/spec/:specId/start
 *   - POST /thoughtdag/api/phytory/execution/slice/:sliceId/start
 *   - POST /thoughtdag/api/phytory/execution/runs/:runId/slices/:sliceId/trigger-user-skill
 *   - POST /thoughtdag/api/phytory/execution/runs/:runId/slices/:sliceId/resolve-conflict
 *   - POST /thoughtdag/api/phytory/execution/runs/:runId/slices/:sliceId/resume
 *   - POST /thoughtdag/api/phytory/execution/runs/:runId/slices/:sliceId/takeover
 *   - POST /thoughtdag/api/phytory/execution/runs/:runId/slices/:sliceId/rollback
 *   - POST /thoughtdag/api/phytory/execution/runs/:runId/cleanup
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  BRAKE1_MAX_REPAIR_ROUNDS,
  CONFLICT_RESOLUTION_ACTIONS,
  EXECUTION_API_BASE,
  buildIntegrationBranchName,
  buildSingleSliceBranchName,
  classifySliceDispatchMode,
  detectTargetPathCollisions,
  normalizeSandboxRelativePath,
  resolveExecutionTrack,
  summarizeSpecExecutionRun,
} from '../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  readJsonBody as readHostJsonBody,
  resolveWorkspace,
  safeService,
  sendJson as send,
  trustedHostSet,
  validateWorkspaceId,
} from './host-utils.mjs';
import { runBrake1Guardrails } from './phytory-brake1.mjs';
import { rebuildPhytoryIndex } from './phytory-index.mjs';
import {
  acquireExecutionLease,
  heartbeatExecutionLease,
  releaseExecutionLease,
} from './phytory-locks.mjs';
import { inspectSpecExecutionReadiness } from './phytory-spec-tickets.mjs';
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  updateWorkItem,
  withSerialLock,
} from './phytory-store.mjs';

const execFileAsync = promisify(execFile);
const MAX_JSON_BODY = 1024 * 1024;
const GIT_TIMEOUT_MS = 20_000;
const GIT_COMMIT_ENV = {
  GIT_AUTHOR_NAME: 'Phytory Execution',
  GIT_AUTHOR_EMAIL: 'phytory-execution@localhost',
  GIT_COMMITTER_NAME: 'Phytory Execution',
  GIT_COMMITTER_EMAIL: 'phytory-execution@localhost',
};

function toPosix(relPath) {
  return relPath.split(sep).join('/');
}

async function gitExec(cwd, args, { env, gitExecFn, execFileFn } = {}) {
  if (typeof gitExecFn === 'function') {
    return gitExecFn(cwd, args, { env });
  }
  const runner = typeof execFileFn === 'function' ? execFileFn : execFileAsync;
  return runner('git', args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    env: env ? { ...process.env, ...env } : process.env,
  });
}

async function atomicWriteBuffer(workspaceReal, relativeParts, buffer) {
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, relativeParts);
  const parent = dirname(targetPath);
  await mkdir(parent, { recursive: true, mode: 0o755 });
  const tempPath = join(parent, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(tempPath, 'wx', 0o644);
    await handle.writeFile(buffer);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, targetPath);
    const dirHandle = await open(parent, 'r');
    try {
      await dirHandle.sync();
    } catch {
      // Directory fsync may be unsupported on virtual filesystems.
    } finally {
      await dirHandle.close().catch(() => {});
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(tempPath).catch(() => {});
  }
  return targetPath;
}

async function computeBufferSha256(filePath) {
  const buf = await readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

function sanitizeRunForPublic(run) {
  if (!run || typeof run !== 'object') return null;
  const copy = structuredClone(run);
  delete copy._claimedTargets;
  return copy;
}

async function persistRunState(workspaceReal, run) {
  run.updatedAt = new Date().toISOString();
  const relParts = ['.phytory', 'runtime', 'runs', run.runId, 'state.json'];
  await atomicWriteText(workspaceReal, relParts, JSON.stringify(run, null, 2) + '\n');
  return sanitizeRunForPublic(run);
}

export async function getExecutionRunState(workspaceRoot, runId) {
  if (typeof runId !== 'string' || !/^[a-z0-9][a-z0-9_-]{2,63}$/i.test(runId.trim())) {
    throw new HostRouteError(400, '无效的 runId');
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const statePath = join(workspaceReal, '.phytory', 'runtime', 'runs', runId.trim(), 'state.json');
  if (!existsSync(statePath)) {
    throw new HostRouteError(404, `未找到执行记录：${runId}`);
  }
  const raw = JSON.parse(await readFile(statePath, 'utf8'));
  return sanitizeRunForPublic(raw);
}

async function readRawRunState(workspaceReal, runId) {
  const statePath = join(workspaceReal, '.phytory', 'runtime', 'runs', runId.trim(), 'state.json');
  if (!existsSync(statePath)) {
    throw new HostRouteError(404, `未找到执行记录：${runId}`);
  }
  return JSON.parse(await readFile(statePath, 'utf8'));
}

export async function listExecutionRuns(workspaceRoot, { specIdOrSlug = null } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const runsDir = join(workspaceReal, '.phytory', 'runtime', 'runs');
  if (!existsSync(runsDir)) return [];
  const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  const runs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const statePath = join(runsDir, entry.name, 'state.json');
    if (!existsSync(statePath)) continue;
    try {
      const parsed = JSON.parse(await readFile(statePath, 'utf8'));
      if (specIdOrSlug) {
        if (parsed.specId !== specIdOrSlug && parsed.specSlug !== specIdOrSlug) continue;
      }
      runs.push(sanitizeRunForPublic(parsed));
    } catch {
      // Skip unreadable run state fragments
    }
  }
  runs.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
  return runs;
}

async function getCurrentGitBranch(workspaceReal, adapters = {}) {
  try {
    const { stdout } = await gitExec(workspaceReal, ['rev-parse', '--abbrev-ref', 'HEAD'], adapters);
    return stdout.trim() || 'HEAD';
  } catch {
    return null;
  }
}

async function ensureGitBranch(workspaceReal, branchName, startPoint = 'HEAD', adapters = {}) {
  try {
    await gitExec(workspaceReal, ['rev-parse', '--verify', `refs/heads/${branchName}`], adapters);
    return { created: false, branchName };
  } catch {
    await gitExec(workspaceReal, ['branch', branchName, startPoint], adapters);
    return { created: true, branchName };
  }
}

async function createIsolatedGitWorktree(workspaceReal, runId, sliceId, baseBranch, branchName, adapters = {}) {
  const worktreesRoot = join(workspaceReal, '.phytory', 'runtime', 'runs', runId, 'worktrees');
  await mkdir(worktreesRoot, { recursive: true, mode: 0o755 });
  const wtDir = join(worktreesRoot, sliceId);
  if (existsSync(wtDir)) {
    await gitExec(workspaceReal, ['worktree', 'remove', '--force', wtDir], adapters).catch(() => {});
    await rm(wtDir, { recursive: true, force: true }).catch(() => {});
  }
  // Delete stale slice branch if reusing
  await gitExec(workspaceReal, ['branch', '-D', branchName], adapters).catch(() => {});
  await gitExec(workspaceReal, ['worktree', 'add', '-b', branchName, wtDir, baseBranch], adapters);
  return { worktreePath: wtDir, branchName };
}

async function commitWorktreeChangesIfNeeded(worktreePath, message, adapters = {}) {
  const { stdout: status } = await gitExec(worktreePath, ['status', '--porcelain'], adapters);
  if (!status.trim()) {
    const { stdout: head } = await gitExec(worktreePath, ['rev-parse', 'HEAD'], adapters);
    return { committed: false, commitSha: head.trim() };
  }
  await gitExec(worktreePath, ['add', '-A'], adapters);
  await gitExec(worktreePath, ['commit', '-m', message], { ...adapters, env: GIT_COMMIT_ENV });
  const { stdout: head } = await gitExec(worktreePath, ['rev-parse', 'HEAD'], adapters);
  return { committed: true, commitSha: head.trim() };
}

/**
 * Isolated Fresh `merger` into the single integration branch `phytory/spec-<slug>`.
 * Uses a dedicated temporary worktree checked out on `integrationBranch` so the user's
 * main workspace checkout and base branch are NEVER switched or mutated!
 */
async function mergeGitSliceIntoIntegration({
  workspaceReal,
  runId,
  slice,
  sliceWorktreePath,
  sliceBranch,
  integrationBranch,
  gitExecFn,
  execFileFn,
}) {
  const adapters = { gitExecFn, execFileFn };
  return withSerialLock(`git-merge:${workspaceReal}:${integrationBranch}`, async () => {
    await commitWorktreeChangesIfNeeded(
      sliceWorktreePath,
      `phytory(slice): ${slice.id} ${slice.title}`,
      adapters,
    );

    const mergerDir = join(
      workspaceReal,
      '.phytory',
      'runtime',
      'runs',
      runId,
      `merger-${slice.id}-${randomUUID().slice(0, 6)}`,
    );
    await mkdir(dirname(mergerDir), { recursive: true, mode: 0o755 });

    try {
      await gitExec(workspaceReal, ['worktree', 'add', mergerDir, integrationBranch], adapters);
      try {
        await gitExec(
          mergerDir,
          ['merge', '--no-ff', '--no-edit', sliceBranch, '-m', `phytory(merge): ${slice.id} -> ${integrationBranch}`],
          { ...adapters, env: GIT_COMMIT_ENV },
        );
        const { stdout: head } = await gitExec(mergerDir, ['rev-parse', 'HEAD'], adapters);
        return { merged: true, mergedCommit: head.trim(), conflictFiles: [] };
      } catch {
        const { stdout: unmerged } = await gitExec(mergerDir, ['diff', '--name-only', '--diff-filter=U'], adapters).catch(() => ({ stdout: '' }));
        const conflictFiles = unmerged
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .sort();
        await gitExec(mergerDir, ['merge', '--abort'], adapters).catch(() => {});
        return {
          merged: false,
          mergedCommit: null,
          conflictFiles: conflictFiles.length > 0 ? conflictFiles : ['(未解析的 Git 合并冲突)'],
        };
      }
    } finally {
      await gitExec(workspaceReal, ['worktree', 'remove', '--force', mergerDir], adapters).catch(() => {});
      await rm(mergerDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

async function discoverSandboxFiles(sandboxCwd, base = sandboxCwd, out = []) {
  const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === '.git' || entry.isSymbolicLink()) continue;
    const full = join(base, entry.name);
    if (entry.isDirectory()) {
      await discoverSandboxFiles(sandboxCwd, full, out);
    } else if (entry.isFile()) {
      const rel = toPosix(relative(sandboxCwd, full));
      out.push({ sandboxPath: rel, targetPath: rel });
    }
  }
  return out;
}

/**
 * Atomic non-Git merge with target path collision check, pre-merge rollback backup snapshot,
 * and `fsync + rename` writes into the main workspace.
 */
async function mergeNonGitSliceIntoWorkspace({
  workspaceReal,
  run,
  slice,
  sandboxCwd,
  declaredOutputs,
}) {
  return withSerialLock(`nongit-merge:${workspaceReal}`, async () => {
    const rawOutputs = Array.isArray(declaredOutputs) && declaredOutputs.length > 0
      ? declaredOutputs
      : await discoverSandboxFiles(sandboxCwd);

    const normalizedOutputs = [];
    for (const item of rawOutputs) {
      if (!item || typeof item !== 'object') continue;
      const sandboxRel = normalizeSandboxRelativePath(item.sandboxPath ?? item.targetPath);
      const targetRel = normalizeSandboxRelativePath(item.targetPath ?? item.sandboxPath);
      const sandboxAbs = resolve(sandboxCwd, sandboxRel);
      if (!sandboxAbs.startsWith(`${resolve(sandboxCwd)}${sep}`)) {
        throw new HostRouteError(403, `沙箱产出路径越界：${sandboxRel}`);
      }
      if (!existsSync(sandboxAbs)) {
        throw new HostRouteError(400, `沙箱中未找到声明的产出文件：${sandboxRel}`);
      }
      normalizedOutputs.push({
        sandboxRel,
        sandboxAbs,
        targetRel,
        expectedBaseSha256: typeof item.expectedBaseSha256 === 'string' ? item.expectedBaseSha256.trim().toLowerCase() : null,
      });
    }

    const diskMismatches = [];
    for (const out of normalizedOutputs) {
      if (!out.expectedBaseSha256) continue;
      const targetParts = out.targetRel.split('/');
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, targetParts);
      const actualSha = existsSync(targetPath) ? await computeBufferSha256(targetPath) : null;
      if (actualSha !== out.expectedBaseSha256) {
        diskMismatches.push({
          targetPath: out.targetRel,
          expectedSha256: out.expectedBaseSha256,
          actualSha256: actualSha,
        });
      }
    }

    const collision = detectTargetPathCollisions({
      sliceId: slice.id,
      declaredTargets: normalizedOutputs.map((o) => o.targetRel),
      // Sequential successors may intentionally rewrite earlier merged outputs.
      otherSliceTargets: [],
      diskMismatches,
    });

    if (collision.hasConflict) {
      return {
        merged: false,
        conflictFiles: collision.conflictFiles,
        conflictDetails: collision.conflicts,
        backupDir: null,
        mergedOutputs: [],
      };
    }

    // Create pre-merge rollback backup snapshot before touching any workspace file
    const backupRelParts = ['.phytory', 'runtime', 'runs', run.runId, 'backups', slice.id];
    const backupDirAbs = join(workspaceReal, ...backupRelParts);
    await mkdir(backupDirAbs, { recursive: true, mode: 0o755 });
    const manifestEntries = [];

    for (let i = 0; i < normalizedOutputs.length; i += 1) {
      const out = normalizedOutputs[i];
      const targetParts = out.targetRel.split('/');
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, targetParts);
      const existed = existsSync(targetPath);
      if (existed) {
        const originalBuf = await readFile(targetPath);
        const originalSha = createHash('sha256').update(originalBuf).digest('hex');
        const backupFileName = `bkp-${String(i + 1).padStart(2, '0')}-${randomUUID().slice(0, 6)}.bin`;
        await atomicWriteBuffer(workspaceReal, [...backupRelParts, backupFileName], originalBuf);
        manifestEntries.push({
          targetPath: out.targetRel,
          existed: true,
          backupFile: backupFileName,
          originalSha256: originalSha,
        });
      } else {
        manifestEntries.push({
          targetPath: out.targetRel,
          existed: false,
          backupFile: null,
          originalSha256: null,
        });
      }
    }

    await atomicWriteText(
      workspaceReal,
      [...backupRelParts, 'manifest.json'],
      JSON.stringify({ runId: run.runId, sliceId: slice.id, createdAt: new Date().toISOString(), entries: manifestEntries }, null, 2) + '\n',
    );

    // Atomic `fsync + rename` merge into main workspace
    const mergedOutputs = [];
    for (const out of normalizedOutputs) {
      const content = await readFile(out.sandboxAbs);
      await atomicWriteBuffer(workspaceReal, out.targetRel.split('/'), content);
      mergedOutputs.push(out.targetRel);
    }

    return {
      merged: true,
      conflictFiles: [],
      conflictDetails: [],
      backupDir: backupRelParts.join('/'),
      mergedOutputs,
    };
  });
}

/**
 * Roll back a non-Git merged slice using its pre-merge backup snapshot.
 */
export async function rollbackNonGitSliceMerge(workspaceRoot, runId, sliceId) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  return withSerialLock(`nongit-merge:${workspaceReal}`, async () => {
    const backupRelParts = ['.phytory', 'runtime', 'runs', runId, 'backups', sliceId];
    const manifestPath = join(workspaceReal, ...backupRelParts, 'manifest.json');
    if (!existsSync(manifestPath)) {
      throw new HostRouteError(404, `未找到切片 ${sliceId} 的合入前回滚备份快照`);
    }
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    let restoredCount = 0;
    let removedCount = 0;

    for (const entry of manifest.entries ?? []) {
      const targetRel = normalizeSandboxRelativePath(entry.targetPath);
      const targetParts = targetRel.split('/');
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, targetParts);
      if (entry.existed && entry.backupFile) {
        const backupBuf = await readFile(join(workspaceReal, ...backupRelParts, entry.backupFile));
        await atomicWriteBuffer(workspaceReal, targetParts, backupBuf);
        restoredCount += 1;
      } else if (!entry.existed && existsSync(targetPath)) {
        await unlink(targetPath).catch(() => {});
        removedCount += 1;
      }
    }

    const rawRun = await readRawRunState(workspaceReal, runId).catch(() => null);
    if (rawRun?.slices?.[sliceId]) {
      rawRun.slices[sliceId].status = 'paused';
      rawRun.slices[sliceId].pauseReason = 'awaiting_human_gate';
      rawRun.slices[sliceId].updatedAt = new Date().toISOString();
      await persistRunState(workspaceReal, rawRun);
    }

    return { ok: true, runId, sliceId, restoredCount, removedCount };
  });
}

const DEFAULT_SLICE_SESSION_TIMEOUT_MS = 20 * 60 * 1000;

function matchesDisposedSession(payload, targetSessionId) {
  if (!payload || !targetSessionId) return false;
  if (typeof payload === 'string') return payload === targetSessionId;
  return (
    payload.sessionId === targetSessionId
    || payload.id === targetSessionId
    || payload.session?.id === targetSessionId
    || payload.agent?.session?.id === targetSessionId
    || payload.agent?.sessionId === targetSessionId
  );
}

function defaultProductionSliceExecutor(ctx, { timeoutMs } = {}) {
  const resolvedTimeoutMs = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_SLICE_SESSION_TIMEOUT_MS;
  return async ({ slice, cwd, parentWorkspaceRoot, dispatchMode, attempt, boundSkill, previousBrake1 }) => {
    const controller = safeService(ctx, 'sessionController');
    if (typeof controller?.create !== 'function' || typeof controller?.prompt !== 'function' || typeof ctx?.on !== 'function') {
      throw new Error('缺少 sessionController 会话创建、执行或完成事件服务，无法执行切片。');
    }
    // dsh rejects cwd + workspaceId. Each isolated directory owns its Fresh session.
    const created = await controller.create({ cwd });
    const sessionId = created?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('会话创建未返回有效 sessionId');
    const requestId = 'phytory-slice-' + randomUUID();
    const promptLines = [
      '执行切片 [' + slice.id + '] ' + slice.title,
      '工作目录（cwd）：' + cwd,
      '父工作区（只读参考）：' + parentWorkspaceRoot,
      '执行模式：' + dispatchMode + '（第 ' + attempt + ' 轮）',
      ...(boundSkill ? ['可调用技能：/' + boundSkill] : []),
      '验证接缝：' + (slice.verificationSeam || '沿规格验证接缝验收'),
      slice.body || '',
      ...(previousBrake1 ? ['上轮刹车 1 结果：' + JSON.stringify(previousBrake1)] : []),
      '完成后最后一条回复仅输出 JSON：{ "ok": true, "codeChecks": [{ "id": "seam", "command": "可执行命令", "args": [] }], "declaredOutputs": [{ "sandboxPath": "产物相对路径", "targetPath": "目标相对路径", "expectedBaseSha256": "覆盖前目标文件哈希" }] }。',
      '科研切片需返回 researchChecks：{ "dataChecksums": [{ "path": "原始数据相对路径", "expectedSha256": "哈希", "base": "workspace" }], "outputPaths": ["产物相对路径"] }。',
      '检查命令必须只读，宿主会在刹车 1 实际执行；不得以文字声明 pass 代替检查。无法完成时返回 { "ok": false, "error": "原因" }。',
    ];

    // prompt() only acknowledges admission. Match this request's turn, not an
    // unrelated user turn or an idle agent, before reading the final report.
    let currentTurn = null;
    let ourTurn = null;
    let pendingMessage = false;
    let reportText = '';
    let settled = false;
    let finish;
    const finished = new Promise((resolveFinish) => {
      finish = (reason) => {
        if (settled) return;
        settled = true;
        resolveFinish(reason);
      };
    });
    const offSessionEvent = ctx.on('session/event', (session, event) => {
      if (session?.id !== sessionId || !event) return;
      if (event.type === 'agent/disposed' || event.type === 'session/disposed') {
        finish({ kind: 'disposed', error: { message: `切片会话异常销毁（${event.type}）` } });
        return;
      }
      if (event.type === 'turn/start') {
        currentTurn = event.data?.turn ?? null;
        if (pendingMessage) { ourTurn = currentTurn; pendingMessage = false; }
      } else if (event.type === 'user/message' && event.data?.source?.rpcId === requestId) {
        if (currentTurn === null) pendingMessage = true;
        else ourTurn = currentTurn;
      } else if (ourTurn !== null && (event.data?.turn ?? currentTurn) === ourTurn) {
        if (event.type === 'assistant/message') {
          reportText = (event.data?.message?.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('');
        } else if (event.type === 'turn/end') {
          finish(event.data?.reason);
        }
      }
      if (event.type === 'turn/end') currentTurn = null;
    });
    const offAgentDisposed = ctx.on('agent/disposed', (payload) => {
      if (matchesDisposedSession(payload, sessionId)) {
        finish({ kind: 'disposed', error: { message: '切片会话代理已销毁（agent/disposed）' } });
      }
    });
    const offSessionDisposed = ctx.on('session/disposed', (payload) => {
      if (matchesDisposedSession(payload, sessionId)) {
        finish({ kind: 'disposed', error: { message: '切片会话已销毁（session/disposed）' } });
      }
    });
    const timer = setTimeout(() => finish({ kind: 'timeout' }), resolvedTimeoutMs);
    try {
      const admitted = await controller.prompt({
        requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: promptLines.join('\n') }],
      }, AbortSignal.timeout(30_000));
      if (admitted?.accepted !== true) throw new Error('会话未接受切片执行请求');
      const reason = await finished;
      if (reason?.kind !== 'completed') {
        throw new Error('切片会话未成功完成：' + (reason?.error?.message ?? reason?.kind ?? 'missing completion reason'));
      }
      let report;
      try {
        report = JSON.parse(reportText.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
      } catch {
        throw new Error('切片会话未返回有效的 JSON 验证报告');
      }
      if (report?.ok !== true) throw new Error(report?.error || '切片执行报告未确认成功');
      const profile = slice.sliceProfile ?? 'code';
      if (profile !== 'research' && (!Array.isArray(report.codeChecks) || !report.codeChecks.length
        || report.codeChecks.some((check) => typeof check?.command !== 'string' || !check.command.trim()))) {
        throw new Error('切片验证报告缺少可执行的 codeChecks，禁止将未运行检查视为通过');
      }
      if (profile !== 'code' && (!report.researchChecks || !Array.isArray(report.researchChecks.outputPaths)
        || !report.researchChecks.outputPaths.length)) {
        throw new Error('科研切片验证报告缺少 researchChecks 产物检查');
      }
      return { ok: true, sessionId, profile, codeChecks: report.codeChecks, researchChecks: report.researchChecks, declaredOutputs: report.declaredOutputs };
    } finally {
      clearTimeout(timer);
      if (typeof offSessionEvent === 'function') offSessionEvent();
      if (typeof offAgentDisposed === 'function') offAgentDisposed();
      if (typeof offSessionDisposed === 'function') offSessionDisposed();
    }
  };
}

function createInitialSliceState(slice, { dispatchMode, track, boundSkill }) {
  return {
    sliceId: slice.id,
    title: slice.title,
    status: 'queued',
    dispatchMode,
    track,
    branchName: null,
    worktreePath: null,
    sandboxCwd: null,
    subagentJobId: null,
    sessionId: null,
    leaseRunId: null,
    boundSkill: boundSkill ?? slice.boundSkill ?? null,
    awaitingUserSkill: null,
    manualStartReady: false,
    pauseReason: null,
    brakeStage: null,
    brake1Round: 0,
    brake1MaxRounds: BRAKE1_MAX_REPAIR_ROUNDS,
    brake1History: [],
    latestBrake1: null,
    conflictFiles: [],
    conflictTrack: null,
    conflictDetails: [],
    conflictResolutionOptions: [],
    takeoverActive: false,
    takeoverReason: null,
    backupDir: null,
    mergedCommit: null,
    mergedOutputs: [],
    updatedAt: new Date().toISOString(),
  };
}

async function syncSliceWorkItemTruth(workspaceReal, sliceId, patch) {
  try {
    await updateWorkItem(workspaceReal, sliceId, patch);
  } catch {
    // Preserve run continuity if an external editor momentarily locked the file
  }
}

async function executePreparedSlice({
  workspaceReal,
  run,
  slice,
  sliceState,
  cwd,
  sliceBranch,
  dispatchMode,
  sliceExecutor,
  domainValidators,
  workspaceChecksEnabled,
  branchMode,
  execFileFn,
  gitExecFn,
}) {
  const leaseRunId = `${run.runId}-${slice.id}`;
  const sessionId = `sess-${slice.id}-${randomUUID().slice(0, 6)}`;
  let leaseAcquired = false;

  try {
    await acquireExecutionLease(workspaceReal, {
      workItemId: slice.id,
      sessionId,
      runId: leaseRunId,
    });
    leaseAcquired = true;
    // A resumed legacy run executes with the same sequential policy as new runs.
    run.concurrencyLimit = 1;
    sliceState.dispatchMode = dispatchMode;
    sliceState.leaseRunId = leaseRunId;
    sliceState.sessionId = sessionId;
    sliceState.status = 'running';
    sliceState.pauseReason = null;
    sliceState.takeoverActive = false;
    sliceState.takeoverReason = null;
    sliceState.updatedAt = new Date().toISOString();

    await syncSliceWorkItemTruth(workspaceReal, slice.id, {
      state: 'in_progress',
      claimedBy: `top-level:${run.runId}`,
      pauseReason: null,
      brakeStage: 'brake1',
    });
    await persistRunState(workspaceReal, run);

    let finalExecResult = null;
    let brake1Passed = false;

    for (let round = 1; round <= BRAKE1_MAX_REPAIR_ROUNDS; round += 1) {
      await heartbeatExecutionLease(workspaceReal, { workItemId: slice.id, runId: leaseRunId }).catch(() => {});

      let execOut;
      try {
        execOut = await sliceExecutor({
          runId: run.runId,
          workspaceId: run.workspaceId,
          parentWorkspaceRoot: workspaceReal,
          cwd,
          slice,
          dispatchMode,
          track: run.track,
          attempt: round,
          maxRounds: BRAKE1_MAX_REPAIR_ROUNDS,
          boundSkill: sliceState.boundSkill,
          previousBrake1: sliceState.latestBrake1,
        });
      } catch (error) {
        if (error?.code === 'UNEXPECTED_BLOCK' || error?.code === 'ASK_USER_QUESTION_REQUIRED') {
          execOut = {
            unexpectedBlock: true,
            blockReason: error instanceof Error ? error.message : String(error),
          };
        } else {
          throw error;
        }
      }

      if (execOut?.sessionId) {
        sliceState.sessionId = execOut.sessionId;
      }

      // Unexpected blocks pause the current top-level session for human takeover.
      if (execOut?.unexpectedBlock) {
        sliceState.dispatchMode = 'top-level-fresh';
        sliceState.status = 'paused';
        sliceState.pauseReason = 'unexpected_block';
        sliceState.takeoverActive = true;
        sliceState.takeoverReason = typeof execOut.blockReason === 'string' && execOut.blockReason.trim()
          ? execOut.blockReason.trim()
          : '当前切片遇到未预期阻断，已暂停并等待人类在顶层交互会话接管。';
        sliceState.updatedAt = new Date().toISOString();

        await syncSliceWorkItemTruth(workspaceReal, slice.id, {
          state: 'in_progress',
          pauseReason: 'unexpected_block',
          brakeStage: 'brake1',
        });
        await persistRunState(workspaceReal, run);
        return sliceState;
      }

      if (!execOut || execOut.ok === false) {
        throw new Error(execOut?.error || '切片执行器未返回成功结果');
      }
      finalExecResult = execOut;
      sliceState.status = 'verifying';
      sliceState.brakeStage = 'brake1';
      sliceState.brake1Round = round;

      const profile = finalExecResult.profile ?? slice.sliceProfile ?? (finalExecResult.researchChecks ? 'research' : 'code');
      const brake1 = await runBrake1Guardrails({
        workspaceRoot: workspaceReal,
        sliceCwd: cwd,
        slice,
        profile,
        round,
        maxRounds: BRAKE1_MAX_REPAIR_ROUNDS,
        codeChecks: finalExecResult.codeChecks ?? [],
        researchChecks: finalExecResult.researchChecks ?? null,
        workspaceChecksEnabled: workspaceChecksEnabled !== false,
        domainValidators: domainValidators ?? [],
        ...(typeof execFileFn === 'function' ? { execFileFn } : {}),
      });

      sliceState.brake1History.push(brake1);
      sliceState.latestBrake1 = brake1;
      sliceState.updatedAt = new Date().toISOString();
      await persistRunState(workspaceReal, run);

      if (brake1.passed) {
        brake1Passed = true;
        break;
      }

      if (brake1.fused) {
        sliceState.status = 'paused';
        sliceState.pauseReason = 'retry_fuse';
        sliceState.brakeStage = 'brake1';
        await syncSliceWorkItemTruth(workspaceReal, slice.id, {
          state: 'verifying',
          pauseReason: 'retry_fuse',
          brakeStage: 'brake1',
        });
        await persistRunState(workspaceReal, run);
        return sliceState;
      }
    }

    if (!brake1Passed) {
      sliceState.status = 'paused';
      sliceState.pauseReason = 'retry_fuse';
      await persistRunState(workspaceReal, run);
      return sliceState;
    }

    // Brake 1 passed -> merge according to active execution track!
    if (run.track === 'git-worktree') {
      if (run.entrypoint === 'implement') {
        if (branchMode === 'slice-branch' && sliceBranch) {
          const committed = await commitWorktreeChangesIfNeeded(
            cwd,
            `phytory(slice): ${slice.id} ${slice.title}`,
            { gitExecFn, execFileFn },
          );
          sliceState.mergedCommit = committed.commitSha;
        }
        sliceState.status = 'merged';
        const needsEarlyGate = slice.requireHumanGate === true;
        sliceState.pauseReason = needsEarlyGate ? 'awaiting_human_gate' : null;
        sliceState.brakeStage = needsEarlyGate ? 'brake3' : 'brake2';
        sliceState.awaitingHumanGate = needsEarlyGate;
        await syncSliceWorkItemTruth(workspaceReal, slice.id, {
          state: needsEarlyGate ? 'verifying' : 'done',
          pauseReason: needsEarlyGate ? 'awaiting_human_gate' : null,
          brakeStage: needsEarlyGate ? 'brake3' : 'brake2',
        });
        await persistRunState(workspaceReal, run);
        return sliceState;
      }

      const mergeResult = await mergeGitSliceIntoIntegration({
        workspaceReal,
        runId: run.runId,
        slice,
        sliceWorktreePath: cwd,
        sliceBranch,
        integrationBranch: run.integrationBranch,
        gitExecFn,
        execFileFn,
      });

      if (!mergeResult.merged) {
        sliceState.status = 'paused';
        sliceState.pauseReason = 'merge_conflict';
        sliceState.conflictFiles = mergeResult.conflictFiles;
        sliceState.conflictTrack = 'git-worktree';
        sliceState.conflictResolutionOptions = [...CONFLICT_RESOLUTION_ACTIONS];
        await syncSliceWorkItemTruth(workspaceReal, slice.id, {
          state: 'verifying',
          pauseReason: 'merge_conflict',
          brakeStage: 'brake1',
        });
        await persistRunState(workspaceReal, run);
        return sliceState;
      }

      const needsEarlyGate = slice.requireHumanGate === true;
      sliceState.status = 'merged';
      sliceState.mergedCommit = mergeResult.mergedCommit;
      sliceState.conflictFiles = [];
      sliceState.pauseReason = needsEarlyGate ? 'awaiting_human_gate' : null;
      sliceState.brakeStage = needsEarlyGate ? 'brake3' : 'brake1';
      sliceState.awaitingHumanGate = needsEarlyGate;
      await syncSliceWorkItemTruth(workspaceReal, slice.id, {
        state: needsEarlyGate ? 'verifying' : 'done',
        pauseReason: needsEarlyGate ? 'awaiting_human_gate' : null,
        brakeStage: needsEarlyGate ? 'brake3' : 'brake1',
      });
      await persistRunState(workspaceReal, run);
      return sliceState;
    }

    // Non-Git sandbox track: target path collision check + pre-merge backup + atomic `fsync + rename`
    const nonGitMerge = await mergeNonGitSliceIntoWorkspace({
      workspaceReal,
      run,
      slice,
      sandboxCwd: cwd,
      declaredOutputs: finalExecResult?.declaredOutputs,
    });

    if (!nonGitMerge.merged) {
      sliceState.status = 'paused';
      sliceState.pauseReason = 'merge_conflict';
      sliceState.conflictFiles = nonGitMerge.conflictFiles;
      sliceState.conflictTrack = 'non-git-sandbox';
      sliceState.conflictDetails = nonGitMerge.conflictDetails;
      sliceState.conflictResolutionOptions = [...CONFLICT_RESOLUTION_ACTIONS];
      await syncSliceWorkItemTruth(workspaceReal, slice.id, {
        state: 'verifying',
        pauseReason: 'merge_conflict',
        brakeStage: 'brake1',
      });
      await persistRunState(workspaceReal, run);
      return sliceState;
    }

    const needsEarlyGateNonGit = slice.requireHumanGate === true;
    sliceState.status = 'merged';
    sliceState.backupDir = nonGitMerge.backupDir;
    sliceState.mergedOutputs = nonGitMerge.mergedOutputs;
    sliceState.conflictFiles = [];
    sliceState.conflictDetails = [];
    sliceState.pauseReason = needsEarlyGateNonGit ? 'awaiting_human_gate' : null;
    sliceState.brakeStage = needsEarlyGateNonGit ? 'brake3' : (run.entrypoint === 'implement' ? 'brake2' : 'brake1');
    sliceState.awaitingHumanGate = needsEarlyGateNonGit;
    await syncSliceWorkItemTruth(workspaceReal, slice.id, {
      state: needsEarlyGateNonGit ? 'verifying' : 'done',
      pauseReason: needsEarlyGateNonGit ? 'awaiting_human_gate' : null,
      brakeStage: needsEarlyGateNonGit ? 'brake3' : (run.entrypoint === 'implement' ? 'brake2' : 'brake1'),
    });
    await persistRunState(workspaceReal, run);
    return sliceState;
  } catch (error) {
    sliceState.status = 'failed';
    sliceState.pauseReason = 'retry_fuse';
    sliceState.updatedAt = new Date().toISOString();
    if (!sliceState.latestBrake1) {
      sliceState.latestBrake1 = {
        profile: slice.sliceProfile ?? 'code',
        round: 1,
        maxRounds: BRAKE1_MAX_REPAIR_ROUNDS,
        passed: false,
        fused: true,
        timedOut: false,
        status: 'fused_human_intervention',
        summary: error instanceof Error ? error.message : String(error),
        checks: [],
        failureLogs: [error instanceof Error ? error.message : String(error)],
        finishedAt: new Date().toISOString(),
      };
    }
    await persistRunState(workspaceReal, run);
    return sliceState;
  } finally {
    if (leaseAcquired) {
      await releaseExecutionLease(workspaceReal, { workItemId: slice.id, runId: leaseRunId }).catch(() => {});
    }
  }
}

function computeRunOverallStatus(run) {
  const list = Object.values(run.slices ?? {});
  if (list.length === 0) return 'completed';
  if (list.some((s) => s.status === 'running' || s.status === 'verifying')) return 'running';
  if (list.some((s) => s.status === 'paused' || s.status === 'failed' || s.status === 'queued' || s.pauseReason)) return 'paused';
  return 'completed';
}

async function advanceSpecExecutionFrontier({
  workspaceReal,
  run,
  specId,
  selectedIds = null,
  sliceExecutor,
  options = {},
}) {
  const effectiveSelectedIds = selectedIds
    ?? (Array.isArray(run.selectedSliceIds) && run.selectedSliceIds.length > 0 ? new Set(run.selectedSliceIds) : null);

  while (true) {
    // Markdown truth is re-read after each merge so newly unblocked dependencies
    // enter the frontier. Never prepare worktrees for slices that have not started.
    const current = await inspectSpecExecutionReadiness(workspaceReal, specId);
    const nextId = current.frontierIds.find((id) => run.slices[id]?.status === 'queued'
      && (!effectiveSelectedIds || effectiveSelectedIds.has(id)));
    if (!nextId) break;
    const slice = current.slices.find((item) => item.id === nextId);
    const sliceState = run.slices[nextId];
    const classification = classifySliceDispatchMode(slice, { entrypoint: 'implement-spec' });
    sliceState.boundSkill = classification.boundSkill;
    if (classification.hardPause) {
      sliceState.status = 'paused';
      sliceState.pauseReason = 'awaiting_user_skill';
      sliceState.awaitingUserSkill = classification.awaitingUserSkill;
      sliceState.manualStartReady = true;
      await syncSliceWorkItemTruth(workspaceReal, slice.id, { pauseReason: 'awaiting_user_skill' });
      break;
    }

    let cwd;
    let sliceBranch = null;
    if (run.track === 'git-worktree') {
      const branchName = 'phytory/run-' + run.runId.slice(-6) + '-' + slice.id;
      const wt = await createIsolatedGitWorktree(workspaceReal, run.runId, slice.id, run.integrationBranch || run.baseBranch || 'HEAD', branchName, {
        gitExecFn: options.gitExecFn,
        execFileFn: options.execFileFn,
      });
      cwd = wt.worktreePath;
      sliceBranch = wt.branchName;
      sliceState.worktreePath = toPosix(relative(workspaceReal, cwd));
      sliceState.branchName = sliceBranch;
    } else {
      cwd = join(workspaceReal, '.phytory', 'runtime', 'runs', run.runId, 'slices', slice.id);
      await mkdir(cwd, { recursive: true, mode: 0o755 });
      sliceState.sandboxCwd = toPosix(relative(workspaceReal, cwd));
    }
    await executePreparedSlice({
      workspaceReal, run, slice, sliceState, cwd, sliceBranch,
      dispatchMode: 'top-level-fresh', sliceExecutor,
      domainValidators: options.domainValidators,
      workspaceChecksEnabled: options.workspaceChecksEnabled,
      execFileFn: options.execFileFn,
      gitExecFn: options.gitExecFn,
    });
    if (sliceState.status !== 'merged' || sliceState.pauseReason) break;
  }

  run.status = computeRunOverallStatus(run);
  await persistRunState(workspaceReal, run);

  const finalReadiness = await inspectSpecExecutionReadiness(workspaceReal, specId);
  const sliceStates = Object.values(run.slices ?? {});
  const allSpecSlicesMerged =
    run.status === 'completed'
    && sliceStates.length > 0
    && sliceStates.length === finalReadiness.slices.length
    && sliceStates.every((s) => s.status === 'merged');

  if (allSpecSlicesMerged && !run.brake2ReviewId && options.autoTriggerBrake2 !== false) {
    const brake2Invoker = typeof options.brake2Runner === 'function'
      ? options.brake2Runner
      : (async (ws, opts) => {
          const mod = await import('./phytory-review-delivery.mjs');
          return mod.runBrake2DualAxisReview(ws, opts);
        });
    const brake2Result = await brake2Invoker(workspaceReal, {
      targetId: specId,
      targetKind: 'spec',
      runId: run.runId,
      workspaceId: run.workspaceId,
      ...(typeof options.standardsReviewer === 'function' ? { standardsReviewer: options.standardsReviewer } : {}),
      ...(typeof options.specReviewer === 'function' ? { specReviewer: options.specReviewer } : {}),
      ...(typeof options.repairRunner === 'function' ? { repairRunner: options.repairRunner } : {}),
      paperReviewMode: options.paperReviewMode ?? 'off',
      userConfirmedPaperReview: options.userConfirmedPaperReview === true,
    });
    const review = brake2Result?.review ?? brake2Result ?? {};
    run.brake2ReviewId = review.reviewId ?? null;
    run.brake2Status = review.status ?? null;
    run.brakeStage = review.brakeStage ?? (review.status === 'pass' ? 'brake3' : 'brake2');
    run.updatedAt = new Date().toISOString();
    return persistRunState(workspaceReal, run);
  }

  return run;
}

/**
 * Start whole-spec frontier-driven dual-track execution (`/implement-spec`).
 */
export async function startSpecExecution(workspaceRoot, specIdOrSlug, options = {}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const readiness = await inspectSpecExecutionReadiness(workspaceReal, specIdOrSlug);

  if (readiness.spec.state !== 'locked') {
    throw new HostRouteError(409, `规格「${readiness.spec.title}」当前为 ${readiness.spec.state}，必须先锁定规格后才能启动 /implement-spec。`);
  }
  if (readiness.slices.length === 0) {
    throw new HostRouteError(409, `规格「${readiness.spec.title}」尚未切分出执行切片，请先运行 /to-tickets。`);
  }
  if (readiness.layers.hasCycle) {
    throw new HostRouteError(409, '切片依赖图存在循环依赖，已拒绝启动顺序执行。');
  }

  const gitAdapters = { gitExecFn: options.gitExecFn, execFileFn: options.execFileFn };
  const gitInfo = await getWorkspaceGitInfo(workspaceReal, options.execFileFn ? { execFileFn: options.execFileFn } : undefined);
  const platform = options.platform ?? process.platform;
  let trackResolved;
  try {
    trackResolved = resolveExecutionTrack({
      isGitRepo: gitInfo.isGitRepo,
      requestedTrack: options.trackMode ?? 'auto',
      platform,
    });
  } catch (error) {
    throw new HostRouteError(400, error instanceof Error ? error.message : String(error));
  }

  const runId = typeof options.runId === 'string' && options.runId.trim()
    ? options.runId.trim()
    : `run-${randomUUID().slice(0, 10)}`;

  let baseBranch = null;
  let integrationBranch = null;
  if (trackResolved.track === 'git-worktree') {
    baseBranch = await getCurrentGitBranch(workspaceReal, gitAdapters);
    integrationBranch = buildIntegrationBranchName(readiness.spec.slug);
    await ensureGitBranch(workspaceReal, integrationBranch, 'HEAD', gitAdapters);
  }

  const sliceExecutor = typeof options.sliceExecutor === 'function'
    ? options.sliceExecutor
    : defaultProductionSliceExecutor(options.ctx, { timeoutMs: options.sessionTimeoutMs });

  const selectedIds = Array.isArray(options.sliceIds) && options.sliceIds.length > 0
    ? new Set(options.sliceIds) : null;

  const nowIso = new Date().toISOString();
  const run = {
    runId,
    entrypoint: 'implement-spec',
    workspaceId: options.workspaceId ?? 'local',
    specId: readiness.spec.id,
    specSlug: readiness.spec.slug,
    specTitle: readiness.spec.title,
    track: trackResolved.track,
    isGitRepo: gitInfo.isGitRepo,
    baseBranch,
    integrationBranch,
    concurrencyLimit: 1,
    ...(selectedIds ? { selectedSliceIds: [...selectedIds] } : {}),
    windowsSandboxBoundary: trackResolved.windowsSandboxBoundary,
    brake2ReviewId: null,
    brake2Status: null,
    brakeStage: null,
    status: 'running',
    slices: {},
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  for (const slice of readiness.slices) {
    run.slices[slice.id] = createInitialSliceState(slice, {
      dispatchMode: 'top-level-fresh', track: run.track, boundSkill: slice.boundSkill,
    });
    if (slice.state === 'done') run.slices[slice.id].status = 'merged';
  }
  await persistRunState(workspaceReal, run);

  return advanceSpecExecutionFrontier({
    workspaceReal,
    run,
    specId: readiness.spec.id,
    selectedIds,
    sliceExecutor,
    options,
  });
}

/**
 * Start single-ticket Fresh execution (`/implement`).
 * Always runs in `top-level-fresh` mode; supports `branchMode: 'current'` (default)
 * and optional `branchMode: 'slice-branch'` (`phytory/slice-<id>`).
 */
export async function startSingleSliceExecution(workspaceRoot, sliceId, options = {}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const truth = await scanPhytoryTruth(workspaceReal);
  const slice = truth.workItems.find((w) => w.kind === 'slice' && w.id === sliceId);
  if (!slice) {
    throw new HostRouteError(404, `未找到执行切片：${sliceId}`);
  }
  const parentSpec = truth.workItems.find(
    (w) => w.kind === 'spec' && (w.id === slice.parentId || w.slug === slice.parentSlug),
  ) ?? null;

  const gitAdapters = { gitExecFn: options.gitExecFn, execFileFn: options.execFileFn };
  const gitInfo = await getWorkspaceGitInfo(workspaceReal, options.execFileFn ? { execFileFn: options.execFileFn } : undefined);
  const platform = options.platform ?? process.platform;
  const trackResolved = resolveExecutionTrack({
    isGitRepo: gitInfo.isGitRepo,
    requestedTrack: options.trackMode ?? 'auto',
    platform,
  });

  const branchMode = options.branchMode === 'slice-branch' ? 'slice-branch' : 'current';
  const runId = typeof options.runId === 'string' && options.runId.trim()
    ? options.runId.trim()
    : `run-${randomUUID().slice(0, 10)}`;

  const baseBranch = trackResolved.track === 'git-worktree' ? await getCurrentGitBranch(workspaceReal, gitAdapters) : null;
  const nowIso = new Date().toISOString();

  const classification = classifySliceDispatchMode(slice, {
    entrypoint: 'implement',
    specHasConfirmedSeam: Boolean(parentSpec?.verificationSeamConfirmed || parentSpec?.verificationSeam),
    boundSkill: options.boundSkill ?? slice.boundSkill,
  });

  const sliceState = createInitialSliceState(slice, {
    dispatchMode: 'top-level-fresh',
    track: trackResolved.track,
    boundSkill: classification.boundSkill,
  });

  const run = {
    runId,
    entrypoint: 'implement',
    workspaceId: options.workspaceId ?? 'local',
    specId: parentSpec?.id ?? null,
    specSlug: parentSpec?.slug ?? slice.parentSlug ?? null,
    specTitle: parentSpec?.title ?? null,
    track: trackResolved.track,
    isGitRepo: gitInfo.isGitRepo,
    baseBranch,
    integrationBranch: null,
    branchMode,
    concurrencyLimit: 1,
    windowsSandboxBoundary: trackResolved.windowsSandboxBoundary,
    status: 'running',
    slices: { [slice.id]: sliceState },
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  // Even on single-ticket `/implement`, `user-only` skill requires explicit user confirmation click!
  if (classification.hardPause && options.userConfirmed !== true) {
    sliceState.status = 'paused';
    sliceState.pauseReason = 'awaiting_user_skill';
    sliceState.awaitingUserSkill = classification.awaitingUserSkill;
    sliceState.manualStartReady = true;
    run.status = 'paused';
    await syncSliceWorkItemTruth(workspaceReal, slice.id, { pauseReason: 'awaiting_user_skill' });
    return persistRunState(workspaceReal, run);
  }

  let cwd;
  let sliceBranch = null;
  if (trackResolved.track === 'git-worktree') {
    if (branchMode === 'slice-branch') {
      sliceBranch = buildSingleSliceBranchName(slice.id, slice.slug);
      const wt = await createIsolatedGitWorktree(workspaceReal, runId, slice.id, baseBranch || 'HEAD', sliceBranch, gitAdapters);
      cwd = wt.worktreePath;
      sliceState.worktreePath = toPosix(relative(workspaceReal, wt.worktreePath));
      sliceState.branchName = sliceBranch;
    } else {
      cwd = workspaceReal;
      sliceState.branchName = baseBranch;
    }
  } else {
    const sandboxAbs = join(workspaceReal, '.phytory', 'runtime', 'runs', runId, 'slices', slice.id);
    await mkdir(sandboxAbs, { recursive: true, mode: 0o755 });
    cwd = sandboxAbs;
    sliceState.sandboxCwd = toPosix(relative(workspaceReal, sandboxAbs));
  }

  const sliceExecutor = typeof options.sliceExecutor === 'function'
    ? options.sliceExecutor
    : defaultProductionSliceExecutor(options.ctx, { timeoutMs: options.sessionTimeoutMs });

  await persistRunState(workspaceReal, run);
  await executePreparedSlice({
    workspaceReal,
    run,
    slice,
    sliceState,
    cwd,
    sliceBranch,
    dispatchMode: 'top-level-fresh',
    sliceExecutor,
    domainValidators: options.domainValidators,
    workspaceChecksEnabled: options.workspaceChecksEnabled,
    branchMode,
    execFileFn: options.execFileFn,
    gitExecFn: options.gitExecFn,
  });

  run.status = computeRunOverallStatus(run);
  return persistRunState(workspaceReal, run);
}

/**
 * Explicitly launch a slice paused on a `user-only` research skill after the user clicks the
 * manual-start control (`userConfirmed === true`). Never runs silently!
 */
export async function triggerUserOnlySliceSkill(workspaceRoot, runId, sliceId, options = {}) {
  if (options.userConfirmed !== true) {
    const err = new HostRouteError(403, '该切片绑定了仅人工触发技能，必须由用户在界面显式人工点击确认后才能启动。');
    err.code = 'USER_ONLY_SKILL_CONFIRMATION_REQUIRED';
    throw err;
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const run = await readRawRunState(workspaceReal, runId);
  const sliceState = run.slices?.[sliceId];
  if (!sliceState) {
    throw new HostRouteError(404, `执行记录 ${runId} 中未找到切片 ${sliceId}`);
  }
  const truth = await scanPhytoryTruth(workspaceReal);
  const slice = truth.workItems.find((w) => w.id === sliceId);
  if (!slice) {
    throw new HostRouteError(404, `未找到工作项切片：${sliceId}`);
  }

  sliceState.dispatchMode = 'top-level-fresh';
  sliceState.manualStartReady = false;
  sliceState.awaitingUserSkill = null;
  sliceState.pauseReason = null;

  const gitAdapters = { gitExecFn: options.gitExecFn, execFileFn: options.execFileFn };
  let cwd;
  let sliceBranch = sliceState.branchName;
  if (run.track === 'git-worktree') {
    if (!sliceState.worktreePath) {
      const branchName = `phytory/run-${runId.slice(-6)}-${slice.id}`;
      const wt = await createIsolatedGitWorktree(workspaceReal, runId, slice.id, run.integrationBranch || run.baseBranch || 'HEAD', branchName, gitAdapters);
      cwd = wt.worktreePath;
      sliceBranch = wt.branchName;
      sliceState.worktreePath = toPosix(relative(workspaceReal, wt.worktreePath));
      sliceState.branchName = wt.branchName;
    } else {
      cwd = join(workspaceReal, sliceState.worktreePath);
    }
  } else {
    const sandboxAbs = sliceState.sandboxCwd
      ? join(workspaceReal, sliceState.sandboxCwd)
      : join(workspaceReal, '.phytory', 'runtime', 'runs', runId, 'slices', slice.id);
    await mkdir(sandboxAbs, { recursive: true, mode: 0o755 });
    cwd = sandboxAbs;
    sliceState.sandboxCwd = toPosix(relative(workspaceReal, sandboxAbs));
  }

  const sliceExecutor = typeof options.sliceExecutor === 'function'
    ? options.sliceExecutor
    : defaultProductionSliceExecutor(options.ctx, { timeoutMs: options.sessionTimeoutMs });

  await executePreparedSlice({
    workspaceReal,
    run,
    slice,
    sliceState,
    cwd,
    sliceBranch,
    dispatchMode: 'top-level-fresh',
    sliceExecutor,
    domainValidators: options.domainValidators,
    workspaceChecksEnabled: options.workspaceChecksEnabled,
    branchMode: run.branchMode,
    execFileFn: options.execFileFn,
    gitExecFn: options.gitExecFn,
  });

  if (run.entrypoint === 'implement-spec' && run.specId && sliceState.status === 'merged' && !sliceState.pauseReason) {
    return advanceSpecExecutionFrontier({
      workspaceReal,
      run,
      specId: run.specId,
      sliceExecutor,
      options,
    });
  }

  run.status = computeRunOverallStatus(run);
  return persistRunState(workspaceReal, run);
}

/**
 * Resolve an isolated single-slice merge/path conflict without touching unrelated frontier slices:
 *   - `top-level-session`: hands off conflict list into a top-level Fresh interactive session
 *   - `external-editor-reverify`: re-runs Brake 1 + merge after external manual resolution
 *   - `rerun`: cleans slice worktree/sandbox and restarts cleanly
 */
export async function resolveSliceConflict(workspaceRoot, runId, sliceId, options = {}) {
  const action = typeof options.action === 'string' ? options.action.trim() : '';
  if (!CONFLICT_RESOLUTION_ACTIONS.includes(action)) {
    throw new HostRouteError(400, `无效的冲突处理动作：${action}（支持 ${CONFLICT_RESOLUTION_ACTIONS.join(', ')}）`);
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const run = await readRawRunState(workspaceReal, runId);
  const sliceState = run.slices?.[sliceId];
  if (!sliceState) {
    throw new HostRouteError(404, `执行记录 ${runId} 中未找到切片 ${sliceId}`);
  }
  const truth = await scanPhytoryTruth(workspaceReal);
  const slice = truth.workItems.find((w) => w.id === sliceId);
  if (!slice) {
    throw new HostRouteError(404, `未找到工作项切片：${sliceId}`);
  }

  if (action === 'top-level-session') {
    sliceState.dispatchMode = 'top-level-fresh';
    sliceState.takeoverActive = true;
    sliceState.takeoverReason = `已为冲突文件（${sliceState.conflictFiles.join('、') || '见列表'}）开启顶层 Fresh 会话消解。`;
    sliceState.updatedAt = new Date().toISOString();
    return persistRunState(workspaceReal, run);
  }

  if (action === 'external-editor-reverify') {
    // Re-verify Brake 1 and retry the merge against the current workspace.
    const cwd = run.track === 'git-worktree'
      ? (sliceState.worktreePath ? join(workspaceReal, sliceState.worktreePath) : workspaceReal)
      : (sliceState.sandboxCwd ? join(workspaceReal, sliceState.sandboxCwd) : workspaceReal);

    const profile = slice.sliceProfile ?? 'code';
    const hasExecutableCodeChecks = Array.isArray(options.codeChecks)
      && options.codeChecks.length > 0
      && options.codeChecks.every((check) => (typeof check?.command === 'string' && check.command.trim().length > 0) || typeof check?.run === 'function');
    const hasResearchChecks = Boolean(
      options.researchChecks
      && Array.isArray(options.researchChecks.outputPaths)
      && options.researchChecks.outputPaths.length > 0,
    );
    const hasExplicitRealChecks = profile === 'research'
      ? hasResearchChecks
      : profile === 'hybrid'
        ? (hasExecutableCodeChecks && hasResearchChecks)
        : hasExecutableCodeChecks;

    let sliceExecutor;
    if (typeof options.sliceExecutor === 'function') {
      sliceExecutor = options.sliceExecutor;
    } else if (hasExplicitRealChecks) {
      sliceExecutor = async () => ({
        ok: true,
        profile,
        codeChecks: options.codeChecks ?? null,
        researchChecks: options.researchChecks ?? null,
        declaredOutputs: options.declaredOutputs,
      });
    } else if (typeof safeService(options.ctx, 'sessionController')?.create === 'function') {
      sliceExecutor = defaultProductionSliceExecutor(options.ctx, { timeoutMs: options.sessionTimeoutMs });
    } else {
      throw new HostRouteError(400, 'external-editor-reverify 缺少真实可执行检查命令或验证执行器，禁止跳过刹车 1 直接放行。');
    }

    await executePreparedSlice({
      workspaceReal,
      run,
      slice,
      sliceState,
      cwd,
      sliceBranch: sliceState.branchName,
      dispatchMode: 'top-level-fresh',
      sliceExecutor,
      domainValidators: options.domainValidators,
      workspaceChecksEnabled: options.workspaceChecksEnabled,
      branchMode: run.branchMode,
      execFileFn: options.execFileFn,
      gitExecFn: options.gitExecFn,
    });
    if (run.entrypoint === 'implement-spec' && run.specId && sliceState.status === 'merged' && !sliceState.pauseReason) {
      const nextExecutor = typeof options.sliceExecutor === 'function'
        ? options.sliceExecutor
        : defaultProductionSliceExecutor(options.ctx, { timeoutMs: options.sessionTimeoutMs });
      return advanceSpecExecutionFrontier({
        workspaceReal,
        run,
        specId: run.specId,
        sliceExecutor: nextExecutor,
        options,
      });
    }
    run.status = computeRunOverallStatus(run);
    return persistRunState(workspaceReal, run);
  }

  // `rerun`: reset isolated worktree / sandbox and run from scratch
  const gitAdapters = { gitExecFn: options.gitExecFn, execFileFn: options.execFileFn };
  let cwd;
  let sliceBranch = null;
  if (run.track === 'git-worktree') {
    if (sliceState.worktreePath) {
      await gitExec(workspaceReal, ['worktree', 'remove', '--force', join(workspaceReal, sliceState.worktreePath)], gitAdapters).catch(() => {});
    }
    const branchName = `phytory/run-${runId.slice(-6)}-${slice.id}-r${randomUUID().slice(0, 4)}`;
    const wt = await createIsolatedGitWorktree(workspaceReal, runId, slice.id, run.integrationBranch || run.baseBranch || 'HEAD', branchName, gitAdapters);
    cwd = wt.worktreePath;
    sliceBranch = wt.branchName;
    sliceState.worktreePath = toPosix(relative(workspaceReal, wt.worktreePath));
    sliceState.branchName = wt.branchName;
  } else {
    const sandboxAbs = join(workspaceReal, '.phytory', 'runtime', 'runs', runId, 'slices', slice.id);
    await rm(sandboxAbs, { recursive: true, force: true }).catch(() => {});
    await mkdir(sandboxAbs, { recursive: true, mode: 0o755 });
    cwd = sandboxAbs;
    sliceState.sandboxCwd = toPosix(relative(workspaceReal, sandboxAbs));
  }

  sliceState.conflictFiles = [];
  sliceState.conflictDetails = [];
  sliceState.brake1Round = 0;

  const sliceExecutor = typeof options.sliceExecutor === 'function'
    ? options.sliceExecutor
    : defaultProductionSliceExecutor(options.ctx, { timeoutMs: options.sessionTimeoutMs });

  await executePreparedSlice({
    workspaceReal,
    run,
    slice,
    sliceState,
    cwd,
    sliceBranch,
    dispatchMode: 'top-level-fresh',
    sliceExecutor,
    domainValidators: options.domainValidators,
    workspaceChecksEnabled: options.workspaceChecksEnabled,
    branchMode: run.branchMode,
    execFileFn: options.execFileFn,
    gitExecFn: options.gitExecFn,
  });

  if (run.entrypoint === 'implement-spec' && run.specId && sliceState.status === 'merged' && !sliceState.pauseReason) {
    return advanceSpecExecutionFrontier({
      workspaceReal,
      run,
      specId: run.specId,
      sliceExecutor,
      options,
    });
  }

  run.status = computeRunOverallStatus(run);
  return persistRunState(workspaceReal, run);
}

/**
 * Resume a fused (`retry_fuse`) or takeover-paused (`unexpected_block`) slice after human intervention.
 */
export async function resumePausedSlice(workspaceRoot, runId, sliceId, options = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const run = await readRawRunState(workspaceReal, runId);
  const sliceState = run.slices?.[sliceId];
  if (!sliceState) {
    throw new HostRouteError(404, `执行记录 ${runId} 中未找到切片 ${sliceId}`);
  }
  const truth = await scanPhytoryTruth(workspaceReal);
  const slice = truth.workItems.find((w) => w.id === sliceId);
  if (!slice) {
    throw new HostRouteError(404, `未找到工作项切片：${sliceId}`);
  }

  const cwd = run.track === 'git-worktree'
    ? (sliceState.worktreePath ? join(workspaceReal, sliceState.worktreePath) : workspaceReal)
    : (sliceState.sandboxCwd ? join(workspaceReal, sliceState.sandboxCwd) : join(workspaceReal, '.phytory', 'runtime', 'runs', runId, 'slices', slice.id));
  if (run.track === 'non-git-sandbox') {
    await mkdir(cwd, { recursive: true, mode: 0o755 });
  }

  sliceState.pauseReason = null;
  sliceState.takeoverActive = false;
  sliceState.takeoverReason = null;
  sliceState.brake1Round = 0;

  const sliceExecutor = typeof options.sliceExecutor === 'function'
    ? options.sliceExecutor
    : defaultProductionSliceExecutor(options.ctx, { timeoutMs: options.sessionTimeoutMs });

  await executePreparedSlice({
    workspaceReal,
    run,
    slice,
    sliceState,
    cwd,
    sliceBranch: sliceState.branchName,
    dispatchMode: 'top-level-fresh',
    sliceExecutor,
    domainValidators: options.domainValidators,
    workspaceChecksEnabled: options.workspaceChecksEnabled,
    branchMode: run.branchMode,
    execFileFn: options.execFileFn,
    gitExecFn: options.gitExecFn,
  });

  if (run.entrypoint === 'implement-spec' && run.specId && sliceState.status === 'merged' && !sliceState.pauseReason) {
    return advanceSpecExecutionFrontier({
      workspaceReal,
      run,
      specId: run.specId,
      sliceExecutor,
      options,
    });
  }

  run.status = computeRunOverallStatus(run);
  return persistRunState(workspaceReal, run);
}

/**
 * Clean up temporary worktrees, temporary slice branches, and sandbox `cwd` dirs.
 * Preserves the Git integration branch `phytory/spec-<slug>` and `.phytory/work/` truth
 * for downstream Brake 2 / Brake 3 sign-off (Ticket #42).
 */
export async function cleanupSpecExecutionRun(workspaceRoot, runId, options = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const run = await readRawRunState(workspaceReal, runId);
  const gitAdapters = { gitExecFn: options.gitExecFn, execFileFn: options.execFileFn };

  if (run.track === 'git-worktree') {
    for (const sliceState of Object.values(run.slices ?? {})) {
      if (sliceState?.worktreePath) {
        const wtAbs = join(workspaceReal, sliceState.worktreePath);
        await gitExec(workspaceReal, ['worktree', 'remove', '--force', wtAbs], gitAdapters).catch(() => {});
        await rm(wtAbs, { recursive: true, force: true }).catch(() => {});
      }
      if (sliceState?.branchName && sliceState.branchName.startsWith('phytory/run-')) {
        await gitExec(workspaceReal, ['branch', '-D', sliceState.branchName], gitAdapters).catch(() => {});
      }
    }
    await gitExec(workspaceReal, ['worktree', 'prune'], gitAdapters).catch(() => {});
  } else {
    const slicesDir = join(workspaceReal, '.phytory', 'runtime', 'runs', runId, 'slices');
    await rm(slicesDir, { recursive: true, force: true }).catch(() => {});
  }

  run.status = 'cleaned_up';
  return persistRunState(workspaceReal, run);
}

const readJsonBody = req => readHostJsonBody(req, MAX_JSON_BODY);

export function createPhytoryExecutionHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag';
  const prefix = `${mountPrefix}/api/phytory/execution`;
  const trusted = trustedHostSet(config.trustedHosts);
  const platform = config.platform ?? process.platform;
  const defaultExecutor = typeof config.sliceExecutor === 'function' ? config.sliceExecutor : undefined;
  const explicitDomainValidators = Array.isArray(config.domainValidators) ? config.domainValidators : [];
  const workflowHooks = config.workflowHooks ?? config.domainRuntime?.workflowHooks ?? null;
  const resolveDomainValidators = () => {
    const runtimeValidators = workflowHooks && typeof workflowHooks.buildBrake1Validators === 'function'
      ? workflowHooks.buildBrake1Validators()
      : [];
    if (runtimeValidators.length === 0) return explicitDomainValidators;
    const explicitIds = new Set(explicitDomainValidators.map((v) => v?.id).filter(Boolean));
    return [
      ...runtimeValidators.filter((v) => !explicitIds.has(v.id)),
      ...explicitDomainValidators,
    ];
  };
  const domainValidators = resolveDomainValidators();
  const execFileFn = typeof config.execFileFn === 'function' ? config.execFileFn : undefined;
  const gitExecFn = typeof config.gitExecFn === 'function' ? config.gitExecFn : undefined;

  const handler = async function handlePhytoryExecution(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname;
      fence(req, trusted, { requireOriginForNonGet: true });

      // GET /runs?workspaceId=...&specId=...&trackMode=...
      if (req.method === 'GET' && subpath === '/runs') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const specId = url.searchParams.get('specId') || null;
        const requestedTrack = url.searchParams.get('trackMode') || 'auto';
        const gitInfo = await getWorkspaceGitInfo(workspace.path, execFileFn ? { execFileFn } : undefined);
        const trackInfo = resolveExecutionTrack({
          isGitRepo: gitInfo.isGitRepo,
          requestedTrack: requestedTrack === 'git-worktree' && !gitInfo.isGitRepo ? 'auto' : requestedTrack,
          platform,
        });
        const runs = await listExecutionRuns(workspace.path, { specIdOrSlug: specId });
        return send(res, 200, {
          runs,
          trackInfo,
        });
      }

      // GET /runs/:runId?workspaceId=...
      const getRunMatch = /^\/runs\/([^/]+)$/.exec(subpath);
      if (req.method === 'GET' && getRunMatch) {
        const runId = decodeURIComponent(getRunMatch[1]);
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const run = await getExecutionRunState(workspace.path, runId);
        return send(res, 200, { run, summary: summarizeSpecExecutionRun(run) });
      }

      // POST /spec/:specId/start
      const specStartMatch = /^\/spec\/([^/]+)\/start$/.exec(subpath);
      if (req.method === 'POST' && specStartMatch) {
        const specId = decodeURIComponent(specStartMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const run = await startSpecExecution(workspace.path, specId, {
          ctx,
          workspaceId,
          platform: body.platform ?? platform,
          trackMode: body.trackMode ?? 'auto',
          sliceIds: body.sliceIds,
          sliceExecutor: defaultExecutor,
          domainValidators,
          execFileFn,
          gitExecFn,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 201, { run, summary: summarizeSpecExecutionRun(run), snapshot });
      }

      // POST /slice/:sliceId/start
      const sliceStartMatch = /^\/slice\/([^/]+)\/start$/.exec(subpath);
      if (req.method === 'POST' && sliceStartMatch) {
        const sliceId = decodeURIComponent(sliceStartMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const run = await startSingleSliceExecution(workspace.path, sliceId, {
          ctx,
          workspaceId,
          platform: body.platform ?? platform,
          trackMode: body.trackMode ?? 'auto',
          branchMode: body.branchMode ?? 'current',
          boundSkill: body.boundSkill,
          userConfirmed: body.userConfirmed === true,
          sliceExecutor: defaultExecutor,
          domainValidators,
          execFileFn,
          gitExecFn,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 201, { run, summary: summarizeSpecExecutionRun(run), snapshot });
      }

      // POST /runs/:runId/slices/:sliceId/trigger-user-skill
      const triggerSkillMatch = /^\/runs\/([^/]+)\/slices\/([^/]+)\/trigger-user-skill$/.exec(subpath);
      if (req.method === 'POST' && triggerSkillMatch) {
        const runId = decodeURIComponent(triggerSkillMatch[1]);
        const sliceId = decodeURIComponent(triggerSkillMatch[2]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const run = await triggerUserOnlySliceSkill(workspace.path, runId, sliceId, {
          ctx,
          userConfirmed: body.userConfirmed === true,
          sliceExecutor: defaultExecutor,
          domainValidators,
          execFileFn,
          gitExecFn,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { run, summary: summarizeSpecExecutionRun(run), snapshot });
      }

      // POST /runs/:runId/slices/:sliceId/resolve-conflict
      const resolveConflictMatch = /^\/runs\/([^/]+)\/slices\/([^/]+)\/resolve-conflict$/.exec(subpath);
      if (req.method === 'POST' && resolveConflictMatch) {
        const runId = decodeURIComponent(resolveConflictMatch[1]);
        const sliceId = decodeURIComponent(resolveConflictMatch[2]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const run = await resolveSliceConflict(workspace.path, runId, sliceId, {
          ctx,
          action: body.action,
          codeChecks: body.codeChecks,
          researchChecks: body.researchChecks,
          declaredOutputs: body.declaredOutputs,
          sliceExecutor: defaultExecutor,
          domainValidators,
          execFileFn,
          gitExecFn,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { run, summary: summarizeSpecExecutionRun(run), snapshot });
      }

      // POST /runs/:runId/slices/:sliceId/resume
      const resumeMatch = /^\/runs\/([^/]+)\/slices\/([^/]+)\/resume$/.exec(subpath);
      if (req.method === 'POST' && resumeMatch) {
        const runId = decodeURIComponent(resumeMatch[1]);
        const sliceId = decodeURIComponent(resumeMatch[2]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const run = await resumePausedSlice(workspace.path, runId, sliceId, {
          ctx,
          sliceExecutor: defaultExecutor,
          domainValidators,
          execFileFn,
          gitExecFn,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { run, summary: summarizeSpecExecutionRun(run), snapshot });
      }

      // POST /runs/:runId/slices/:sliceId/rollback
      const rollbackMatch = /^\/runs\/([^/]+)\/slices\/([^/]+)\/rollback$/.exec(subpath);
      if (req.method === 'POST' && rollbackMatch) {
        const runId = decodeURIComponent(rollbackMatch[1]);
        const sliceId = decodeURIComponent(rollbackMatch[2]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const result = await rollbackNonGitSliceMerge(workspace.path, runId, sliceId);
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { ...result, snapshot });
      }

      // POST /runs/:runId/cleanup
      const cleanupMatch = /^\/runs\/([^/]+)\/cleanup$/.exec(subpath);
      if (req.method === 'POST' && cleanupMatch) {
        const runId = decodeURIComponent(cleanupMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const run = await cleanupSpecExecutionRun(workspace.path, runId, { execFileFn, gitExecFn });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { run, snapshot });
      }

      fail(404, '未找到对应的双轨执行接口');
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details ? error.details : {}),
          },
          error.headers,
        );
      }
      return send(res, 500, { error: error instanceof Error ? error.message : '双轨执行编排服务处理失败' });
    }
  };

  return {
    handler,
    prefix,
    dispose() {},
  };
}

export function registerPhytoryExecution(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {};
  }
  const { handler, prefix, dispose } = createPhytoryExecutionHandler(ctx, config);
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler });
    return () => {
      dispose();
      if (typeof unregister === 'function') unregister();
    };
  };
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory dual-track execution orchestrator');
  }
  return mount();
}

export { EXECUTION_API_BASE };
