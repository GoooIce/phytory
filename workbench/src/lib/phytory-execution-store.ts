/**
 * Dedicated reactive Zustand store for dual-track execution runs & Brake 1 status
 * across Spec region frames and Execution Slice cards (Spec #33, Ticket #41).
 *
 * Kept separate from `workbench/src/store.ts` to keep shared-store edits zero.
 */
import { create } from 'zustand';
import type {
  ExecutionRunRecord,
  ResolvedExecutionTrackResult,
  SliceExecutionState,
} from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import { fetchExecutionRunsApi } from './phytory-execution-client.ts';

interface PhytoryExecutionStoreState {
  workspaceId: string | null;
  trackInfo: ResolvedExecutionTrackResult | null;
  runsById: Record<string, ExecutionRunRecord>;
  latestRunIdBySpec: Record<string, string>;
  latestRunIdBySlice: Record<string, string>;
  loading: boolean;
  refreshWorkspaceRuns: (workspaceId: string, specId?: string | null) => Promise<void>;
  upsertRun: (run: ExecutionRunRecord) => void;
  getSliceExecution: (sliceId: string) => { run: ExecutionRunRecord | null; sliceState: SliceExecutionState | null };
  getSpecLatestRun: (specIdOrSlug: string) => ExecutionRunRecord | null;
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

export const usePhytoryExecutionStore = create<PhytoryExecutionStoreState>((set, get) => ({
  workspaceId: null,
  trackInfo: null,
  runsById: {},
  latestRunIdBySpec: {},
  latestRunIdBySlice: {},
  loading: false,

  async refreshWorkspaceRuns(workspaceId, specId) {
    if (!workspaceId) return;
    set({ loading: true, workspaceId });
    try {
      const res = await fetchExecutionRunsApi(workspaceId, { specId });
      const current = get();
      const mergedRuns = [
        ...res.runs,
        ...Object.values(current.runsById).filter(
          (existing) => !res.runs.some((r) => r.runId === existing.runId),
        ),
      ].sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));

      const indexed = indexRunMappings(mergedRuns);
      set({
        workspaceId,
        trackInfo: res.trackInfo,
        ...indexed,
        loading: false,
      });
    } catch {
      set({ loading: false });
    }
  },

  upsertRun(run) {
    set((state) => {
      const nextRunsById = { ...state.runsById, [run.runId]: run };
      const sorted = Object.values(nextRunsById).sort((a, b) =>
        a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0,
      );
      const indexed = indexRunMappings(sorted);
      return {
        ...indexed,
        trackInfo: state.trackInfo
          ? { ...state.trackInfo, track: run.track, windowsSandboxBoundary: run.windowsSandboxBoundary }
          : {
              track: run.track,
              requestedTrack: run.track,
              isGitRepo: run.isGitRepo,
              platform: 'unknown',
              windowsSandboxBoundary: run.windowsSandboxBoundary,
            },
      };
    });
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
}));
