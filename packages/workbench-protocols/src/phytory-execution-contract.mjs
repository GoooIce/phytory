/**
 * Pure protocol contract for dual-track execution isolation (`/implement` & `/implement-spec`),
 * interactive vs AFK subagent dispatch classification, `user-only` skill hard pause gating,
 * Brake 1 deterministic guardrail evaluation (2-round auto-repair fuse), and pluggable validator
 * result validation (Spec #33, Ticket #41, ADR-0004).
 *
 * Shared by:
 *   - Host Brake 1 guardrail runner (`workbench/dsh/phytory-brake1.mjs`)
 *   - Host dual-track execution orchestrator (`workbench/dsh/phytory-execution.mjs`)
 *   - Workbench execution client & UI (`workbench/src/lib/phytory-execution-*`, `workbench/src/canvas/PhytoryExecutionPanel.tsx`)
 *   - Downstream Ticket #42 (Brake 2/3 & delivery brief) and Ticket #44 (`/retro` `.phytory/checks/`)
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { assertSkillInvocationAllowed, getPhytorySkillMetadata } from './phytory-skills-catalog.mjs';
import { slugifyWorkItemTitle } from './phytory-work-contract.mjs';

export const EXECUTION_API_BASE = '/thoughtdag/api/phytory/execution';

export const EXECUTION_TRACK_MODES = Object.freeze(['auto', 'git-worktree', 'non-git-sandbox']);
export const RESOLVED_EXECUTION_TRACKS = Object.freeze(['git-worktree', 'non-git-sandbox']);
export const EXECUTION_DISPATCH_MODES = Object.freeze(['top-level-fresh', 'afk-subagent']);
export const SINGLE_SLICE_BRANCH_MODES = Object.freeze(['current', 'slice-branch']);
export const BRAKE1_PROFILES = Object.freeze(['code', 'research', 'hybrid']);
export const BRAKE1_CHECK_STATUSES = Object.freeze(['pass', 'fail', 'not_run']);
export const CONFLICT_RESOLUTION_ACTIONS = Object.freeze([
  'top-level-session',
  'external-editor-reverify',
  'rerun',
]);

export const BRAKE1_MAX_REPAIR_ROUNDS = 2;
export const DEFAULT_EXECUTION_CONCURRENCY = 3;
export const HARD_DSH_SUBAGENT_CAP = 8;

export const PAUSE_REASONS = Object.freeze([
  'retry_fuse',
  'merge_conflict',
  'awaiting_user_skill',
  'unexpected_block',
  'awaiting_human_gate',
]);

export const WINDOWS_SANDBOX_BOUNDARY_NOTICE =
  '当前位于 Windows 平台：无 Git 沙箱模式底层使用 dsh-sandbox-local ACL 隔离，隔离强度属于 partial 级别；父工作区只读约定和目标路径碰撞校验仍会执行，但系统级文件写入边界不如 macOS/Linux 严格。';

const VALID_BRAKE1_STATUS_SET = new Set(BRAKE1_CHECK_STATUSES);

/**
 * Resolve effective execution track (`git-worktree` vs `non-git-sandbox`) and platform
 * Windows `dsh-sandbox-local` ACL `partial` boundary metadata.
 */
export function resolveExecutionTrack({
  isGitRepo = false,
  requestedTrack = 'auto',
  platform = 'darwin',
} = {}) {
  const mode = typeof requestedTrack === 'string' && EXECUTION_TRACK_MODES.includes(requestedTrack)
    ? requestedTrack
    : 'auto';

  if (mode === 'git-worktree' && !isGitRepo) {
    throw new Error('当前工作区不是 Git 仓库，无法切换到 Git worktree 隔离模式；请改用非 Git 沙箱模式。');
  }

  const track = mode === 'auto'
    ? (isGitRepo ? 'git-worktree' : 'non-git-sandbox')
    : mode;

  const isWindows = String(platform || '').toLowerCase() === 'win32';
  const showWindowsWarning = track === 'non-git-sandbox' && isWindows;

  return {
    track,
    requestedTrack: mode,
    isGitRepo: Boolean(isGitRepo),
    platform: String(platform || 'unknown'),
    windowsSandboxBoundary: {
      active: showWindowsWarning,
      showWarning: showWindowsWarning,
      aclIsolationLevel: isWindows ? 'partial' : 'full',
      notice: showWindowsWarning ? WINDOWS_SANDBOX_BOUNDARY_NOTICE : null,
    },
  };
}

/**
 * Build the canonical Git integration branch name `phytory/spec-<slug>`.
 */
export function buildIntegrationBranchName(specSlug) {
  const clean = slugifyWorkItemTitle(String(specSlug ?? ''), 'spec');
  return `phytory/spec-${clean}`;
}

/**
 * Build the optional single-ticket branch name `phytory/slice-<id>`.
 */
export function buildSingleSliceBranchName(sliceId, fallbackSlug = 'slice') {
  const raw = typeof sliceId === 'string' && sliceId.trim() ? sliceId.trim() : fallbackSlug;
  const clean = slugifyWorkItemTitle(raw, 'slice');
  return `phytory/slice-${clean}`;
}

/**
 * Build the canonical shared exploration note relative path for a spec run.
 */
export function buildSharedExplorationNotePath(specSlug) {
  const clean = slugifyWorkItemTitle(String(specSlug ?? ''), 'spec');
  return `.phytory/runtime/runs/spec-${clean}/exploration.md`;
}

/**
 * Classify how a slice should be dispatched:
 *   - Enforces the `user-only` research/methodology skill hard pause redline
 *   - Routes single-ticket `/implement`, unconfirmed verification seams, runtime-approval
 *     or manual-step slices to `top-level-fresh`
 *   - Routes eligible `/implement-spec` AFK slices to `afk-subagent`
 */
export function classifySliceDispatchMode(slice, options = {}) {
  const entrypoint = options.entrypoint === 'implement' ? 'implement' : 'implement-spec';
  const specHasConfirmedSeam = Boolean(options.specHasConfirmedSeam);
  const catalog = options.catalog;

  const rawBoundSkill = typeof slice?.boundSkill === 'string' && slice.boundSkill.trim()
    ? slice.boundSkill.trim().replace(/^\/+/, '').toLowerCase()
    : (typeof options.boundSkill === 'string' && options.boundSkill.trim()
      ? options.boundSkill.trim().replace(/^\/+/, '').toLowerCase()
      : null);

  let boundSkillMeta = null;
  let boundSkillAllowedInAuto = true;

  if (rawBoundSkill) {
    boundSkillMeta = getPhytorySkillMetadata(rawBoundSkill) ?? null;
    const check = assertSkillInvocationAllowed({
      targetSkill: rawBoundSkill,
      callerSkill: entrypoint,
      invokedBy: 'subagent',
      ...(catalog ? { catalog } : {}),
    });
    if (!check.allowed && check.code === 'USER_ONLY_SKILL_FORBIDDEN') {
      boundSkillAllowedInAuto = false;
      return {
        dispatchMode: 'top-level-fresh',
        hardPause: true,
        pauseReason: 'awaiting_user_skill',
        awaitingUserSkill: rawBoundSkill,
        boundSkill: rawBoundSkill,
        boundSkillPolicy: 'user-only',
        boundSkillAllowedInAuto: false,
        requiresUserClick: true,
        reason: `切片绑定了仅人工触发技能 /${rawBoundSkill}，执行前必须停在可点击启动态，等待用户亲自点击触发。`,
      };
    }
  }

  if (entrypoint === 'implement') {
    return {
      dispatchMode: 'top-level-fresh',
      hardPause: false,
      pauseReason: null,
      awaitingUserSkill: null,
      boundSkill: rawBoundSkill,
      boundSkillPolicy: boundSkillMeta?.invocationPolicy ?? (rawBoundSkill ? 'composable' : null),
      boundSkillAllowedInAuto,
      requiresUserClick: false,
      reason: '单票 /implement 默认在顶层 Fresh 会话中推进。',
    };
  }

  const hasSliceSeam = typeof slice?.verificationSeam === 'string' && slice.verificationSeam.trim().length > 0;
  const seamLocked = hasSliceSeam || specHasConfirmedSeam;
  const requiresApproval = Boolean(slice?.requiresRuntimeApproval || options.requiresRuntimeApproval);
  const hasManualSteps = Boolean(slice?.hasManualSteps || options.hasManualSteps);
  const explicitHitl = slice?.executionMode === 'hitl' || options.executionMode === 'hitl';

  if (!seamLocked || requiresApproval || hasManualSteps || explicitHitl) {
    const reasons = [];
    if (!seamLocked) reasons.push('尚未预锁验证接缝');
    if (requiresApproval) reasons.push('需要运行时宿主审批');
    if (hasManualSteps) reasons.push('包含人工操作步骤');
    if (explicitHitl) reasons.push('标记为人工交互模式');
    return {
      dispatchMode: 'top-level-fresh',
      hardPause: false,
      pauseReason: null,
      awaitingUserSkill: null,
      boundSkill: rawBoundSkill,
      boundSkillPolicy: boundSkillMeta?.invocationPolicy ?? (rawBoundSkill ? 'composable' : null),
      boundSkillAllowedInAuto,
      requiresUserClick: false,
      reason: `该切片${reasons.join('、')}，改走顶层 Fresh 会话以便交互确认。`,
    };
  }

  return {
    dispatchMode: 'afk-subagent',
    hardPause: false,
    pauseReason: null,
    awaitingUserSkill: null,
    boundSkill: rawBoundSkill,
    boundSkillPolicy: boundSkillMeta?.invocationPolicy ?? (rawBoundSkill ? 'composable' : null),
    boundSkillAllowedInAuto,
    requiresUserClick: false,
    reason: rawBoundSkill
      ? `AFK 切片（可组合调用 /${rawBoundSkill}），经宿主排队器派发 Fresh 子代理执行。`
      : 'AFK 切片已锁定验证接缝，经宿主排队器派发 Fresh 子代理执行。',
  };
}

/**
 * Evaluate Brake 1 deterministic guardrail outcome with a strict 2-round auto-repair fuse.
 * Never silently skips failed or timed-out checks.
 */
export function evaluateBrake1Decision({
  round = 1,
  maxRounds = BRAKE1_MAX_REPAIR_ROUNDS,
  checks = [],
  timedOut = false,
} = {}) {
  const effectiveRound = Math.max(1, Math.floor(Number(round) || 1));
  const effectiveMax = Math.max(1, Math.min(BRAKE1_MAX_REPAIR_ROUNDS, Math.floor(Number(maxRounds) || BRAKE1_MAX_REPAIR_ROUNDS)));
  const list = Array.isArray(checks) ? checks : [];

  const failedChecks = list.filter((c) => c && c.status === 'fail');
  const passedChecks = list.filter((c) => c && c.status === 'pass');
  const notRunChecks = list.filter((c) => c && c.status === 'not_run');

  const hasFailure = Boolean(timedOut) || failedChecks.length > 0 || (list.length > 0 && passedChecks.length === 0);

  if (!hasFailure) {
    return {
      passed: true,
      status: 'pass',
      round: effectiveRound,
      maxRounds: effectiveMax,
      nextRound: null,
      fused: false,
      pauseReason: null,
      failedCount: 0,
      passedCount: passedChecks.length,
      notRunCount: notRunChecks.length,
      summary: `刹车 1 确定性门禁通过（${passedChecks.length} 项通过${notRunChecks.length > 0 ? `，${notRunChecks.length} 项未触发` : ''}）。`,
    };
  }

  if (effectiveRound < effectiveMax) {
    return {
      passed: false,
      status: 'retry_available',
      round: effectiveRound,
      maxRounds: effectiveMax,
      nextRound: effectiveRound + 1,
      fused: false,
      pauseReason: null,
      failedCount: failedChecks.length,
      passedCount: passedChecks.length,
      notRunCount: notRunChecks.length,
      summary: timedOut
        ? `刹车 1 第 ${effectiveRound}/${effectiveMax} 轮校验超时，进入第 ${effectiveRound + 1} 轮自动返修。`
        : `刹车 1 第 ${effectiveRound}/${effectiveMax} 轮有 ${failedChecks.length || 1} 项未通过，进入第 ${effectiveRound + 1} 轮自动返修。`,
    };
  }

  return {
    passed: false,
    status: 'fused_human_intervention',
    round: effectiveRound,
    maxRounds: effectiveMax,
    nextRound: null,
    fused: true,
    pauseReason: 'retry_fuse',
    failedCount: failedChecks.length,
    passedCount: passedChecks.length,
    notRunCount: notRunChecks.length,
    summary: timedOut
      ? `刹车 1 校验连续 ${effectiveRound}/${effectiveMax} 轮超时，已触发 2 轮熔断并停在「待人工介入」态。`
      : `刹车 1 自动返修已达 ${effectiveRound}/${effectiveMax} 轮上限，已熔断并停在「待人工介入」态，请查看失败日志后再继续。`,
  };
}

/**
 * Normalize and validate a relative target/sandbox path in non-Git sandbox mode.
 * Rejects absolute paths, traversal (`..`), NUL bytes, and `.git/` writes.
 */
export function normalizeSandboxRelativePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('目标路径不能为空');
  }
  if (rawPath.includes('\0')) {
    throw new Error('目标路径包含非法空字节');
  }
  const slashNormalized = rawPath.trim().replaceAll('\\', '/');
  if (slashNormalized.startsWith('/') || /^[a-zA-Z]:\//.test(slashNormalized)) {
    throw new Error(`目标路径不允许使用绝对路径：${rawPath}`);
  }
  const segments = slashNormalized.split('/').filter((seg) => seg !== '' && seg !== '.');
  if (segments.length === 0) {
    throw new Error(`目标路径非法：${rawPath}`);
  }
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`目标路径越界，禁止使用上级目录跳转：${rawPath}`);
    }
  }
  const normalized = segments.join('/');
  if (normalized === '.git' || normalized.startsWith('.git/')) {
    throw new Error(`禁止修改 .git 目录内的文件：${rawPath}`);
  }
  return normalized;
}

/**
 * Detect target output path collisions across concurrent non-Git slices
 * and unexpected on-disk drift before atomic `fsync + rename` merge.
 */
export function detectTargetPathCollisions({
  sliceId,
  declaredTargets = [],
  otherSliceTargets = [],
  diskMismatches = [],
} = {}) {
  const conflicts = [];
  const normalizedSelf = new Set();

  for (const rawTarget of Array.isArray(declaredTargets) ? declaredTargets : []) {
    const targetPath = normalizeSandboxRelativePath(rawTarget);
    normalizedSelf.add(targetPath);
  }

  for (const other of Array.isArray(otherSliceTargets) ? otherSliceTargets : []) {
    if (!other || other.sliceId === sliceId) continue;
    const otherPath = normalizeSandboxRelativePath(other.targetPath);
    if (normalizedSelf.has(otherPath)) {
      conflicts.push({
        kind: 'cross_slice_collision',
        targetPath: otherPath,
        otherSliceId: other.sliceId,
        reason: `目标路径 ${otherPath} 与并发切片 ${other.sliceId} 声明的产出路径发生碰撞。`,
      });
    }
  }

  for (const drift of Array.isArray(diskMismatches) ? diskMismatches : []) {
    if (!drift || !drift.targetPath) continue;
    const targetPath = normalizeSandboxRelativePath(drift.targetPath);
    conflicts.push({
      kind: 'disk_drift_conflict',
      targetPath,
      expectedSha256: drift.expectedSha256 ?? null,
      actualSha256: drift.actualSha256 ?? null,
      reason: `主工作区文件 ${targetPath} 在切片执行期间发生外部改动，合入前需人工确认。`,
    });
  }

  return {
    hasConflict: conflicts.length > 0,
    conflictFiles: [...new Set(conflicts.map((c) => c.targetPath))].sort(),
    conflicts,
  };
}

/**
 * Validate the return value of a pluggable Brake 1 validator
 * (`.phytory/checks/` from #44 or domain pack `brake1Validators` from #51).
 */
export function validateBrake1ValidatorResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '刹车 1 插件校验器必须返回对象结果' };
  }
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  if (!id) {
    return { ok: false, error: '刹车 1 插件校验器缺少有效 id' };
  }
  const status = typeof raw.status === 'string' ? raw.status.trim() : '';
  if (!VALID_BRAKE1_STATUS_SET.has(status)) {
    return {
      ok: false,
      error: `刹车 1 插件校验器状态非法：${String(raw.status)}（仅允许 pass | fail | not_run）`,
    };
  }
  const summary = typeof raw.summary === 'string' && raw.summary.trim()
    ? raw.summary.trim()
    : (status === 'pass' ? '校验通过' : status === 'not_run' ? '未触发校验' : '校验未通过');

  return {
    ok: true,
    result: {
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
      source: typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : 'plugin',
      status,
      summary,
      ...(typeof raw.evidence === 'string' && raw.evidence.trim() ? { evidence: raw.evidence.trim() } : {}),
      ...(typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) ? { durationMs: raw.durationMs } : {}),
      readOnly: true,
    },
  };
}

/**
 * Summarize a spec execution run for UI badges and downstream Brake 2/3 handoff (#42).
 */
export function summarizeSpecExecutionRun(run) {
  const sliceList = Object.values(run?.slices ?? {});
  const counts = {
    total: sliceList.length,
    running: 0,
    queued: 0,
    merged: 0,
    pausedConflict: 0,
    pausedFuse: 0,
    pausedUserSkill: 0,
    pausedTakeover: 0,
    readyForBrake2: 0,
  };

  for (const s of sliceList) {
    if (!s) continue;
    if (s.status === 'running' || s.status === 'verifying') counts.running += 1;
    else if (s.status === 'queued') counts.queued += 1;
    else if (s.status === 'merged' || s.status === 'done') {
      counts.merged += 1;
      counts.readyForBrake2 += 1;
    } else if (s.pauseReason === 'merge_conflict') counts.pausedConflict += 1;
    else if (s.pauseReason === 'retry_fuse') counts.pausedFuse += 1;
    else if (s.pauseReason === 'awaiting_user_skill') counts.pausedUserSkill += 1;
    else if (s.pauseReason === 'unexpected_block') counts.pausedTakeover += 1;
  }

  return counts;
}
