/**
 * Deep vertical module for dual-track execution (`/implement` & `/implement-spec`),
 * inline Brake 1 progress, 2-round retry fuse, isolated single-slice conflicts, and
 * `user-only` research skill hard pause gating (Spec #33, Ticket #41, ADR-0004).
 *
 * Owns host JSON transport calls (`/thoughtdag/api/phytory/execution/*`), reactive
 * Zustand store state with automatic post-mutation updates and explicit error surfacing,
 * referentially stable selectors, and derived view-model formatters.
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { create } from 'zustand';
import {
  BRAKE1_MAX_REPAIR_ROUNDS,
  EXECUTION_API_BASE,
  summarizeSpecExecutionRun,
  type Brake1CheckResult,
  type ConflictResolutionAction,
  type ExecutionRunRecord,
  type ExecutionTrackMode,
  type ResolvedExecutionTrackResult,
  type SingleSliceBranchMode,
  type SliceExecutionState,
} from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import { getPhytorySkillMetadata } from '../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import type {
  PhytoryWorkspaceSnapshot,
  WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  defaultHostJsonTransport,
  type HostJsonTransport,
} from './host-json-transport.ts';
import type { WorkbenchLocale } from './settings.ts';

const EXECUTION_ERROR_PREFIX = '执行请求失败';

export interface ExecutionRunListResponse {
  runs: ExecutionRunRecord[];
  trackInfo: ResolvedExecutionTrackResult;
}

export interface ExecutionMutationResponse {
  run: ExecutionRunRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}

export interface ExecutionRollbackResponse {
  ok: boolean;
  restoredCount: number;
  removedCount: number;
  snapshot: PhytoryWorkspaceSnapshot;
  run?: ExecutionRunRecord;
}

export interface StartSpecExecutionOptions {
  trackMode?: ExecutionTrackMode;
  sliceIds?: string[];
  expectedEtag?: string;
}

export interface StartSingleSliceExecutionOptions {
  trackMode?: ExecutionTrackMode;
  branchMode?: SingleSliceBranchMode;
  boundSkill?: string;
  userConfirmed?: boolean;
  expectedEtag?: string;
}

export interface SliceExecutionMutationOptions {
  expectedEtag?: string;
}

export interface RefreshWorkspaceRunsOptions {
  specId?: string | null;
  trackMode?: ExecutionTrackMode;
}

export interface SpecExecutionBannerModel {
  track: 'git-worktree' | 'non-git-sandbox';
  trackLabel: string;
  integrationBranch: string | null;
  showWindowsAclWarning: boolean;
  windowsAclNotice: string | null;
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

export interface PhytoryExecutionStoreState {
  workspaceId: string | null;
  trackInfo: ResolvedExecutionTrackResult | null;
  runsById: Record<string, ExecutionRunRecord>;
  latestRunIdBySpec: Record<string, string>;
  latestRunIdBySlice: Record<string, string>;
  loading: boolean;
  error: string | null;

  refreshWorkspaceRuns: (
    workspaceId: string,
    specIdOrOptions?: string | null | RefreshWorkspaceRunsOptions,
  ) => Promise<ExecutionRunListResponse | null>;
  startSpecExecution: (
    workspaceId: string,
    specId: string,
    options?: StartSpecExecutionOptions,
  ) => Promise<ExecutionMutationResponse>;
  startSingleSliceExecution: (
    workspaceId: string,
    sliceId: string,
    options?: StartSingleSliceExecutionOptions,
  ) => Promise<ExecutionMutationResponse>;
  triggerUserOnlySkill: (
    workspaceId: string,
    runId: string,
    sliceId: string,
    options?: SliceExecutionMutationOptions,
  ) => Promise<ExecutionMutationResponse>;
  resolveSliceConflict: (
    workspaceId: string,
    runId: string,
    sliceId: string,
    action: ConflictResolutionAction,
    options?: SliceExecutionMutationOptions,
  ) => Promise<ExecutionMutationResponse>;
  resumePausedSlice: (
    workspaceId: string,
    runId: string,
    sliceId: string,
    options?: SliceExecutionMutationOptions,
  ) => Promise<ExecutionMutationResponse>;
  rollbackNonGitSlice: (
    workspaceId: string,
    runId: string,
    sliceId: string,
    options?: SliceExecutionMutationOptions,
  ) => Promise<ExecutionRollbackResponse>;
  cleanupExecutionRun: (
    workspaceId: string,
    runId: string,
  ) => Promise<ExecutionMutationResponse>;
  clearError: () => void;

  /** Imperative snapshot read helpers (do not call inside `useSyncExternalStore` selectors). */
  getSliceExecution: (sliceId: string) => { run: ExecutionRunRecord | null; sliceState: SliceExecutionState | null };
  getSpecLatestRun: (specIdOrSlug: string) => ExecutionRunRecord | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sortRunsNewestFirst(runs: ExecutionRunRecord[]): ExecutionRunRecord[] {
  return [...runs].sort((a, b) =>
    a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0,
  );
}

function indexRunMappings(runs: ExecutionRunRecord[]) {
  const runsById: Record<string, ExecutionRunRecord> = {};
  const latestRunIdBySpec: Record<string, string> = {};
  const latestRunIdBySlice: Record<string, string> = {};

  // Runs arrive newest-first; only set first seen so newest wins
  for (const run of runs) {
    runsById[run.runId] = run;
    if (run.specId && !latestRunIdBySpec[run.specId]) {
      latestRunIdBySpec[run.specId] = run.runId;
    }
    if (run.specSlug && !latestRunIdBySpec[run.specSlug]) {
      latestRunIdBySpec[run.specSlug] = run.runId;
    }
    for (const sliceId of Object.keys(run.slices ?? {})) {
      if (!latestRunIdBySlice[sliceId]) {
        latestRunIdBySlice[sliceId] = run.runId;
      }
    }
  }
  return { runsById, latestRunIdBySpec, latestRunIdBySlice };
}

function mergeRunIntoState(
  state: PhytoryExecutionStoreState,
  workspaceId: string,
  run: ExecutionRunRecord,
): Partial<PhytoryExecutionStoreState> {
  const baseRuns = state.workspaceId === workspaceId ? state.runsById : {};
  const nextRunsById = { ...baseRuns, [run.runId]: run };
  const indexed = indexRunMappings(sortRunsNewestFirst(Object.values(nextRunsById)));
  const trackInfo: ResolvedExecutionTrackResult = state.trackInfo && state.workspaceId === workspaceId
    ? { ...state.trackInfo, track: run.track, windowsSandboxBoundary: run.windowsSandboxBoundary }
    : {
        track: run.track,
        requestedTrack: run.track,
        isGitRepo: run.isGitRepo,
        platform: 'unknown',
        windowsSandboxBoundary: run.windowsSandboxBoundary,
      };
  return {
    workspaceId,
    ...indexed,
    trackInfo,
    error: null,
  };
}

export function createPhytoryExecutionStore(
  transport: HostJsonTransport = defaultHostJsonTransport,
) {
  return create<PhytoryExecutionStoreState>((set, get) => {
    const runMutation = async (
      workspaceId: string,
      path: string,
      jsonBody: Record<string, unknown>,
    ): Promise<ExecutionMutationResponse> => {
      set({ error: null });
      try {
        const res = await transport.requestJson<ExecutionMutationResponse>(
          `${EXECUTION_API_BASE}${path}`,
          {
            method: 'POST',
            json: jsonBody,
            fallbackErrorPrefix: EXECUTION_ERROR_PREFIX,
          },
        );
        set((state) => mergeRunIntoState(state, workspaceId, res.run));
        return res;
      } catch (error) {
        set({ error: errorMessage(error) });
        throw error;
      }
    };

    return {
      workspaceId: null,
      trackInfo: null,
      runsById: {},
      latestRunIdBySpec: {},
      latestRunIdBySlice: {},
      loading: false,
      error: null,

      async refreshWorkspaceRuns(workspaceId, specIdOrOptions) {
        if (!workspaceId) return null;
        const normalized: RefreshWorkspaceRunsOptions = typeof specIdOrOptions === 'string'
          ? { specId: specIdOrOptions }
          : (specIdOrOptions ?? {});
        const sameWorkspace = get().workspaceId === workspaceId;
        set({
          loading: true,
          error: null,
          workspaceId,
          ...(sameWorkspace
            ? {}
            : {
                trackInfo: null,
                runsById: {},
                latestRunIdBySpec: {},
                latestRunIdBySlice: {},
              }),
        });
        try {
          const params = new URLSearchParams({ workspaceId });
          if (normalized.specId) params.set('specId', normalized.specId);
          if (normalized.trackMode) params.set('trackMode', normalized.trackMode);
          const res = await transport.requestJson<ExecutionRunListResponse>(
            `${EXECUTION_API_BASE}/runs?${params.toString()}`,
            { fallbackErrorPrefix: EXECUTION_ERROR_PREFIX },
          );
          const current = get();
          const existingRuns = current.workspaceId === workspaceId
            ? Object.values(current.runsById).filter(
                (existing) => !res.runs.some((r) => r.runId === existing.runId),
              )
            : [];
          const mergedRuns = sortRunsNewestFirst([...res.runs, ...existingRuns]);
          const indexed = indexRunMappings(mergedRuns);
          set({
            workspaceId,
            trackInfo: res.trackInfo,
            ...indexed,
            loading: false,
            error: null,
          });
          return res;
        } catch (error) {
          set({
            loading: false,
            error: errorMessage(error),
          });
          return null;
        }
      },

      startSpecExecution(workspaceId, specId, options) {
        return runMutation(
          workspaceId,
          `/spec/${encodeURIComponent(specId)}/start`,
          { workspaceId, ...(options ?? {}) },
        );
      },

      startSingleSliceExecution(workspaceId, sliceId, options) {
        return runMutation(
          workspaceId,
          `/slice/${encodeURIComponent(sliceId)}/start`,
          { workspaceId, ...(options ?? {}) },
        );
      },

      triggerUserOnlySkill(workspaceId, runId, sliceId, options) {
        return runMutation(
          workspaceId,
          `/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/trigger-user-skill`,
          { workspaceId, userConfirmed: true, ...(options?.expectedEtag ? { expectedEtag: options.expectedEtag } : {}) },
        );
      },

      resolveSliceConflict(workspaceId, runId, sliceId, action, options) {
        return runMutation(
          workspaceId,
          `/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/resolve-conflict`,
          { workspaceId, action, ...(options?.expectedEtag ? { expectedEtag: options.expectedEtag } : {}) },
        );
      },

      resumePausedSlice(workspaceId, runId, sliceId, options) {
        return runMutation(
          workspaceId,
          `/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/resume`,
          { workspaceId, ...(options?.expectedEtag ? { expectedEtag: options.expectedEtag } : {}) },
        );
      },

      async rollbackNonGitSlice(workspaceId, runId, sliceId, options) {
        set({ error: null });
        try {
          const res = await transport.requestJson<ExecutionRollbackResponse>(
            `${EXECUTION_API_BASE}/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/rollback`,
            {
              method: 'POST',
              json: { workspaceId, ...(options?.expectedEtag ? { expectedEtag: options.expectedEtag } : {}) },
              fallbackErrorPrefix: EXECUTION_ERROR_PREFIX,
            },
          );
          if (res.run) {
            const updatedRun = res.run;
            set((state) => mergeRunIntoState(state, workspaceId, updatedRun));
          } else {
            set({ error: null });
          }
          return res;
        } catch (error) {
          set({ error: errorMessage(error) });
          throw error;
        }
      },

      cleanupExecutionRun(workspaceId, runId) {
        return runMutation(
          workspaceId,
          `/runs/${encodeURIComponent(runId)}/cleanup`,
          { workspaceId },
        );
      },

      clearError() {
        set({ error: null });
      },

      getSliceExecution(sliceId) {
        const state = get();
        const runId = state.latestRunIdBySlice[sliceId];
        if (!runId) return { run: null, sliceState: null };
        const run = state.runsById[runId] ?? null;
        return { run, sliceState: run?.slices?.[sliceId] ?? null };
      },

      getSpecLatestRun(specIdOrSlug) {
        const state = get();
        const runId = state.latestRunIdBySpec[specIdOrSlug];
        return runId ? (state.runsById[runId] ?? null) : null;
      },
    };
  });
}

export const usePhytoryExecutionStore = createPhytoryExecutionStore();

// ── Referentially stable store selectors (React 19 `useSyncExternalStore`-safe) ─

export function selectSpecLatestRun(
  state: Pick<PhytoryExecutionStoreState, 'runsById' | 'latestRunIdBySpec'>,
  specIdOrSlug: string,
  fallbackSlug?: string | null,
): ExecutionRunRecord | null {
  const runId = state.latestRunIdBySpec[specIdOrSlug]
    ?? (fallbackSlug ? state.latestRunIdBySpec[fallbackSlug] : undefined);
  return runId ? (state.runsById[runId] ?? null) : null;
}

export function selectSliceRun(
  state: Pick<PhytoryExecutionStoreState, 'runsById' | 'latestRunIdBySlice'>,
  sliceId: string,
): ExecutionRunRecord | null {
  const runId = state.latestRunIdBySlice[sliceId];
  return runId ? (state.runsById[runId] ?? null) : null;
}

export function selectSliceExecutionState(
  state: Pick<PhytoryExecutionStoreState, 'runsById' | 'latestRunIdBySlice'>,
  sliceId: string,
): SliceExecutionState | null {
  const run = selectSliceRun(state, sliceId);
  return run?.slices?.[sliceId] ?? null;
}

// ── Derived view-model formatters ────────────────────────────────────────────

export function deriveSpecExecutionBannerModel(
  trackInfo: ResolvedExecutionTrackResult | null,
  activeRun: ExecutionRunRecord | null,
  locale: WorkbenchLocale = 'zh',
): SpecExecutionBannerModel {
  const en = locale === 'en';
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
    trackLabel: track === 'git-worktree'
      ? (en ? 'Git Worktree track' : 'Git Worktree 隔离轨')
      : (en ? 'Non-Git sandbox cwd track' : '非 Git 沙箱 cwd 隔离轨'),
    integrationBranch: activeRun?.integrationBranch ?? null,
    showWindowsAclWarning: Boolean(windowsBoundary.showWarning),
    windowsAclNotice: windowsBoundary.notice ?? null,
    runId: activeRun?.runId ?? null,
    runStatus: activeRun?.status ?? null,
    counts,
  };
}

export function deriveSliceExecutionViewModel(
  item: WorkItemRecord,
  sliceState: SliceExecutionState | null,
  run: ExecutionRunRecord | null,
  locale: WorkbenchLocale = 'zh',
): SliceExecutionViewModel {
  const en = locale === 'en';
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
      ? (en
        ? 'Non-Git target path collision (this slice paused; downstream waiting)'
        : '无 Git 目标路径碰撞（当前切片暂停，后续切片等待）')
      : (en
        ? 'Git merge conflict (this slice paused; downstream waiting)'
        : 'Git 合并冲突（当前切片暂停，后续切片等待）'))
    : null;

  const showTakeoverBanner = Boolean(sliceState?.takeoverActive || pauseReason === 'unexpected_block');
  const dispatchMode = sliceState?.dispatchMode ?? null;
  // Historical dispatch values remain readable without advertising a retired mode.
  const dispatchLabel = dispatchMode === 'top-level-fresh'
    ? (en ? 'Fresh top-level session' : '顶层 Fresh 会话')
    : null;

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
    brake1RoundLabel: brake1Round > 0
      ? (en ? `Round ${brake1Round}/${brake1Max}` : `第 ${brake1Round}/${brake1Max} 轮`)
      : null,
    brake1Status,
    brake1Summary: latestBrake1?.summary ?? (showFuseAlert
      ? (en
        ? 'Brake 1 reached the 2-round auto-repair fuse limit; paused for human intervention.'
        : '刹车 1 已达到 2 轮自动返修上限，停在「待人工介入」态。')
      : null),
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
    takeoverReason: sliceState?.takeoverReason ?? (pauseReason === 'unexpected_block'
      ? (en
        ? 'This slice hit a blocker and is waiting for top-level interactive takeover.'
        : '当前切片遇阻，等待顶层交互会话接管。')
      : null),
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
