/**
 * Pure view-model helpers for dual-track execution (`/implement` & `/implement-spec`),
 * inline Brake 1 progress, 2-round retry fuse, isolated single-slice conflicts, and
 * `user-only` research skill hard pause gating (Spec #33, Ticket #41).
 */
import {
  BRAKE1_MAX_REPAIR_ROUNDS,
  DEFAULT_EXECUTION_CONCURRENCY,
  summarizeSpecExecutionRun,
  type Brake1CheckResult,
  type ConflictResolutionAction,
  type ExecutionRunRecord,
  type ResolvedExecutionTrackResult,
  type SliceExecutionState,
} from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import { getPhytorySkillMetadata } from '../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';

export interface SpecExecutionBannerModel {
  track: 'git-worktree' | 'non-git-sandbox';
  trackLabel: string;
  integrationBranch: string | null;
  concurrencyLimit: number;
  showWindowsAclWarning: boolean;
  windowsAclNotice: string | null;
  sharedExplorationPath: string | null;
  sharedExplorationCleaned: boolean;
  runId: string | null;
  runStatus: ExecutionRunRecord['status'] | null;
  counts: {
    total: number;
    running: number;
    queued: number;
    merged: number;
    pausedConflict: number;
    pausedFuse: number;
    pausedUserSkill: number;
    pausedTakeover: number;
    readyForBrake2: number;
  };
}

export interface SliceExecutionViewModel {
  runId: string | null;
  status: SliceExecutionState['status'] | null;
  dispatchMode: SliceExecutionState['dispatchMode'] | null;
  dispatchLabel: string | null;
  boundSkill: string | null;
  isUserOnlySkill: boolean;
  showUserOnlyGate: boolean;
  awaitingUserSkill: string | null;
  brake1Visible: boolean;
  brake1RoundLabel: string | null;
  brake1Status: 'pass' | 'retry_available' | 'fused_human_intervention' | 'running' | null;
  brake1Summary: string | null;
  brake1Checks: Brake1CheckResult[];
  showFuseAlert: boolean;
  failureLogs: string[];
  showConflictAlert: boolean;
  conflictTitle: string | null;
  conflictFiles: string[];
  conflictActions: ConflictResolutionAction[];
  showTakeoverBanner: boolean;
  takeoverReason: string | null;
  showRollbackButton: boolean;
  mergedCommit: string | null;
  sandboxCwd: string | null;
  branchName: string | null;
}

export function deriveSpecExecutionBannerModel(
  trackInfo: ResolvedExecutionTrackResult | null,
  activeRun: ExecutionRunRecord | null,
): SpecExecutionBannerModel {
  const track = activeRun?.track ?? trackInfo?.track ?? 'non-git-sandbox';
  const windowsBoundary = activeRun?.windowsSandboxBoundary ?? trackInfo?.windowsSandboxBoundary ?? {
    active: false,
    showWarning: false,
    aclIsolationLevel: 'full' as const,
    notice: null,
  };
  const counts = summarizeSpecExecutionRun(activeRun);

  return {
    track,
    trackLabel: track === 'git-worktree' ? 'Git Worktree 隔离轨' : '非 Git 沙箱 cwd 隔离轨',
    integrationBranch: activeRun?.integrationBranch ?? null,
    concurrencyLimit: activeRun?.concurrencyLimit ?? DEFAULT_EXECUTION_CONCURRENCY,
    showWindowsAclWarning: Boolean(windowsBoundary.showWarning),
    windowsAclNotice: windowsBoundary.notice ?? null,
    sharedExplorationPath: activeRun?.sharedExplorationPath ?? null,
    sharedExplorationCleaned: Boolean(activeRun?.sharedExplorationCleaned),
    runId: activeRun?.runId ?? null,
    runStatus: activeRun?.status ?? null,
    counts,
  };
}

export function deriveSliceExecutionViewModel(
  item: WorkItemRecord,
  sliceState: SliceExecutionState | null,
  run: ExecutionRunRecord | null,
): SliceExecutionViewModel {
  const boundSkill = sliceState?.boundSkill ?? item.boundSkill ?? null;
  const skillMeta = boundSkill ? getPhytorySkillMetadata(boundSkill) : undefined;
  const isUserOnlySkill = Boolean(
    skillMeta && (skillMeta.invocationPolicy === 'user-only' || skillMeta.modelInvocable === false),
  );
  const pauseReason = sliceState?.pauseReason ?? item.pauseReason ?? null;
  const awaitingUserSkill = sliceState?.awaitingUserSkill ?? (isUserOnlySkill ? boundSkill : null);
  const showUserOnlyGate = pauseReason === 'awaiting_user_skill' || (isUserOnlySkill && item.state !== 'done');

  const latestBrake1 = sliceState?.latestBrake1 ?? null;
  const brake1Round = sliceState?.brake1Round ?? latestBrake1?.round ?? 0;
  const brake1Max = sliceState?.brake1MaxRounds ?? latestBrake1?.maxRounds ?? BRAKE1_MAX_REPAIR_ROUNDS;
  const brake1Visible = Boolean(latestBrake1 || sliceState?.status === 'verifying' || pauseReason === 'retry_fuse');

  const brake1Status: SliceExecutionViewModel['brake1Status'] = latestBrake1
    ? latestBrake1.status
    : (pauseReason === 'retry_fuse'
      ? 'fused_human_intervention'
      : (sliceState?.status === 'verifying' ? 'running' : null));

  const showFuseAlert = pauseReason === 'retry_fuse' || Boolean(latestBrake1?.fused);
  const showConflictAlert = pauseReason === 'merge_conflict';
  const conflictTrack = sliceState?.conflictTrack ?? run?.track ?? 'git-worktree';
  const conflictTitle = showConflictAlert
    ? (conflictTrack === 'non-git-sandbox'
      ? '无 Git 目标路径碰撞（仅局部暂停当前切片）'
      : 'Git 合并冲突（仅局部暂停当前切片）')
    : null;

  const showTakeoverBanner = Boolean(sliceState?.takeoverActive || pauseReason === 'unexpected_block');
  const dispatchMode = sliceState?.dispatchMode ?? null;
  const dispatchLabel = dispatchMode === 'afk-subagent'
    ? 'AFK 子代理'
    : (dispatchMode === 'top-level-fresh' ? '顶层 Fresh 会话' : null);

  return {
    runId: run?.runId ?? null,
    status: sliceState?.status ?? null,
    dispatchMode,
    dispatchLabel,
    boundSkill,
    isUserOnlySkill,
    showUserOnlyGate,
    awaitingUserSkill,
    brake1Visible,
    brake1RoundLabel: brake1Round > 0 ? `第 ${brake1Round}/${brake1Max} 轮` : null,
    brake1Status,
    brake1Summary: latestBrake1?.summary ?? (showFuseAlert ? '刹车 1 已达到 2 轮自动返修上限，停在「待人工介入」态。' : null),
    brake1Checks: latestBrake1?.checks ?? [],
    showFuseAlert,
    failureLogs: latestBrake1?.failureLogs ?? [],
    showConflictAlert,
    conflictTitle,
    conflictFiles: sliceState?.conflictFiles ?? [],
    conflictActions: sliceState?.conflictResolutionOptions?.length
      ? sliceState.conflictResolutionOptions
      : ['top-level-session', 'external-editor-reverify', 'rerun'],
    showTakeoverBanner,
    takeoverReason: sliceState?.takeoverReason ?? (pauseReason === 'unexpected_block' ? 'AFK 子代理遇阻，已释放并切回顶层交互会话。' : null),
    showRollbackButton: Boolean(
      run?.track === 'non-git-sandbox'
      && sliceState?.status === 'merged'
      && sliceState?.backupDir,
    ),
    mergedCommit: sliceState?.mergedCommit ?? null,
    sandboxCwd: sliceState?.sandboxCwd ?? null,
    branchName: sliceState?.branchName ?? null,
  };
}
