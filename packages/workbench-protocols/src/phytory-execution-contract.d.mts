export const EXECUTION_API_BASE: '/thoughtdag/api/phytory/execution';
export const EXECUTION_TRACK_MODES: readonly ['auto', 'git-worktree', 'non-git-sandbox'];
export const RESOLVED_EXECUTION_TRACKS: readonly ['git-worktree', 'non-git-sandbox'];
export const EXECUTION_DISPATCH_MODES: readonly ['top-level-fresh', 'afk-subagent'];
export const SINGLE_SLICE_BRANCH_MODES: readonly ['current', 'slice-branch'];
export const BRAKE1_PROFILES: readonly ['code', 'research', 'hybrid'];
export const BRAKE1_CHECK_STATUSES: readonly ['pass', 'fail', 'not_run'];
export const CONFLICT_RESOLUTION_ACTIONS: readonly [
  'top-level-session',
  'external-editor-reverify',
  'rerun',
];
export const BRAKE1_MAX_REPAIR_ROUNDS: 2;
export const DEFAULT_EXECUTION_CONCURRENCY: 3;
export const HARD_DSH_SUBAGENT_CAP: 8;
export const PAUSE_REASONS: readonly [
  'retry_fuse',
  'merge_conflict',
  'awaiting_user_skill',
  'unexpected_block',
  'awaiting_human_gate',
];
export const WINDOWS_SANDBOX_BOUNDARY_NOTICE: string;

export type ExecutionTrackMode = 'auto' | 'git-worktree' | 'non-git-sandbox';
export type ResolvedExecutionTrack = 'git-worktree' | 'non-git-sandbox';
export type ExecutionDispatchMode = 'top-level-fresh' | 'afk-subagent';
export type SingleSliceBranchMode = 'current' | 'slice-branch';
export type Brake1Profile = 'code' | 'research' | 'hybrid';
export type Brake1CheckStatus = 'pass' | 'fail' | 'not_run';
export type ConflictResolutionAction = 'top-level-session' | 'external-editor-reverify' | 'rerun';
export type ExecutionPauseReason =
  | 'retry_fuse'
  | 'merge_conflict'
  | 'awaiting_user_skill'
  | 'unexpected_block'
  | 'awaiting_human_gate';

export interface WindowsSandboxBoundaryInfo {
  active: boolean;
  showWarning: boolean;
  aclIsolationLevel: 'partial' | 'full';
  notice: string | null;
}

export interface ResolvedExecutionTrackResult {
  track: ResolvedExecutionTrack;
  requestedTrack: ExecutionTrackMode;
  isGitRepo: boolean;
  platform: string;
  windowsSandboxBoundary: WindowsSandboxBoundaryInfo;
}

export interface SliceDispatchClassification {
  dispatchMode: ExecutionDispatchMode;
  hardPause: boolean;
  pauseReason: ExecutionPauseReason | null;
  awaitingUserSkill: string | null;
  boundSkill: string | null;
  boundSkillPolicy: 'user-only' | 'composable' | null;
  boundSkillAllowedInAuto: boolean;
  requiresUserClick: boolean;
  reason: string;
}

export interface Brake1CheckResult {
  id: string;
  name: string;
  source: string;
  status: Brake1CheckStatus;
  summary: string;
  evidence?: string;
  logs?: string;
  durationMs?: number;
  readOnly?: boolean;
}

export interface Brake1DecisionResult {
  passed: boolean;
  status: 'pass' | 'retry_available' | 'fused_human_intervention';
  round: number;
  maxRounds: number;
  nextRound: number | null;
  fused: boolean;
  pauseReason: 'retry_fuse' | null;
  failedCount: number;
  passedCount: number;
  notRunCount: number;
  summary: string;
}

export interface Brake1RunRecord {
  profile: Brake1Profile;
  round: number;
  maxRounds: number;
  passed: boolean;
  fused: boolean;
  timedOut: boolean;
  status: 'pass' | 'retry_available' | 'fused_human_intervention';
  summary: string;
  checks: Brake1CheckResult[];
  failureLogs: string[];
  finishedAt: string;
}

export interface PathCollisionEntry {
  kind: 'cross_slice_collision' | 'disk_drift_conflict';
  targetPath: string;
  otherSliceId?: string;
  expectedSha256?: string | null;
  actualSha256?: string | null;
  reason: string;
}

export interface TargetPathCollisionResult {
  hasConflict: boolean;
  conflictFiles: string[];
  conflicts: PathCollisionEntry[];
}

export interface SliceExecutionState {
  sliceId: string;
  title: string;
  status: 'queued' | 'running' | 'verifying' | 'merged' | 'paused' | 'failed';
  dispatchMode: ExecutionDispatchMode;
  track: ResolvedExecutionTrack;
  branchName?: string | null;
  worktreePath?: string | null;
  sandboxCwd?: string | null;
  subagentJobId?: string | null;
  sessionId?: string | null;
  leaseRunId?: string | null;
  boundSkill?: string | null;
  awaitingUserSkill?: string | null;
  manualStartReady?: boolean;
  pauseReason: ExecutionPauseReason | null;
  brakeStage: 'brake1' | 'brake2' | 'brake3' | null;
  brake1Round: number;
  brake1MaxRounds: number;
  brake1History: Brake1RunRecord[];
  latestBrake1: Brake1RunRecord | null;
  conflictFiles: string[];
  conflictTrack?: ResolvedExecutionTrack | null;
  conflictDetails?: PathCollisionEntry[];
  conflictResolutionOptions?: ConflictResolutionAction[];
  takeoverActive?: boolean;
  takeoverReason?: string | null;
  backupDir?: string | null;
  mergedCommit?: string | null;
  mergedOutputs?: string[];
  sharedExplorationPath?: string | null;
  updatedAt: string;
}

export interface ExecutionRunRecord {
  runId: string;
  entrypoint: 'implement' | 'implement-spec';
  workspaceId: string;
  specId: string | null;
  specSlug: string | null;
  specTitle: string | null;
  track: ResolvedExecutionTrack;
  isGitRepo: boolean;
  baseBranch: string | null;
  integrationBranch: string | null;
  branchMode?: SingleSliceBranchMode;
  concurrencyLimit: number;
  windowsSandboxBoundary: WindowsSandboxBoundaryInfo;
  sharedExplorationPath: string | null;
  sharedExplorationCleaned: boolean;
  status: 'running' | 'paused' | 'completed' | 'cleaned_up';
  slices: Record<string, SliceExecutionState>;
  createdAt: string;
  updatedAt: string;
}

export function resolveExecutionTrack(input?: {
  isGitRepo?: boolean;
  requestedTrack?: ExecutionTrackMode;
  platform?: string;
}): ResolvedExecutionTrackResult;

export function buildIntegrationBranchName(specSlug: string): string;
export function buildSingleSliceBranchName(sliceId: string, fallbackSlug?: string): string;
export function buildSharedExplorationNotePath(specSlug: string): string;

export function classifySliceDispatchMode(
  slice: {
    id?: string;
    boundSkill?: string | null;
    verificationSeam?: string | null;
    requiresRuntimeApproval?: boolean;
    hasManualSteps?: boolean;
    executionMode?: 'hitl' | 'afk' | null;
  },
  options?: {
    entrypoint?: 'implement' | 'implement-spec';
    specHasConfirmedSeam?: boolean;
    boundSkill?: string | null;
    requiresRuntimeApproval?: boolean;
    hasManualSteps?: boolean;
    executionMode?: 'hitl' | 'afk' | null;
    catalog?: readonly unknown[];
  },
): SliceDispatchClassification;

export function evaluateBrake1Decision(input?: {
  round?: number;
  maxRounds?: number;
  checks?: readonly Pick<Brake1CheckResult, 'id' | 'status' | 'summary'>[];
  timedOut?: boolean;
}): Brake1DecisionResult;

export function normalizeSandboxRelativePath(rawPath: string): string;

export function detectTargetPathCollisions(input?: {
  sliceId?: string;
  declaredTargets?: readonly string[];
  otherSliceTargets?: readonly { sliceId: string; targetPath: string }[];
  diskMismatches?: readonly { targetPath: string; expectedSha256?: string | null; actualSha256?: string | null }[];
}): TargetPathCollisionResult;

export function validateBrake1ValidatorResult(
  raw: unknown,
): { ok: true; result: Brake1CheckResult } | { ok: false; error: string };

export function summarizeSpecExecutionRun(run: Pick<ExecutionRunRecord, 'slices'> | null | undefined): {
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
