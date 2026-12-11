/**
 * Deep vertical module for Brake 2 dual-axis `/code-review`, persisted `delivery-brief/1`
 * Show-Me records, and Brake 3 human sign-off (Spec #33, Ticket #42, ADR-0004).
 *
 * Owns host JSON transport calls (`/thoughtdag/api/phytory/review-delivery/*`), reactive
 * Zustand store state with automatic post-mutation updates and explicit error surfacing,
 * referentially stable selectors, and derived display/sign-off view models.
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { create } from 'zustand';
import {
  BRAKE2_MAX_REPAIR_ROUNDS,
  REVIEW_DELIVERY_API_BASE,
  type Brake2AxisColumn,
  type Brake2PaperReviewSummary,
  type Brake2ReviewRecord,
  type Brake3SignoffAction,
  type PaperReviewMode,
  type PersistedDeliveryBriefRecord,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  defaultHostJsonTransport,
  type HostJsonTransport,
} from './host-json-transport.ts';
import type { WorkbenchLocale } from './settings.ts';

const REVIEW_DELIVERY_ERROR_PREFIX = '复核与交付请求失败';

export interface ReviewDeliveryStatusResponse {
  reviews: Brake2ReviewRecord[];
  latestReview: Brake2ReviewRecord | null;
  briefs: PersistedDeliveryBriefRecord[];
  latestBrief: PersistedDeliveryBriefRecord | null;
  git: {
    isGitRepo: boolean;
    currentBranch: string | null;
  };
}

export interface Brake2RunResponse {
  review: Brake2ReviewRecord;
  brief: PersistedDeliveryBriefRecord | null;
  snapshot: PhytoryWorkspaceSnapshot;
}

export interface Brake3SignoffResponse {
  signedOff: boolean;
  action: Brake3SignoffAction;
  signedOffAt: string;
  cleanedUp: boolean;
  baseBranch: string | null;
  sourceBranch: string | null;
  baseBranchMutated: boolean;
  mergedCommit: string | null;
  closedWorkItemIds: string[];
  prMarkdown: string;
  brief: PersistedDeliveryBriefRecord | null;
  snapshot: PhytoryWorkspaceSnapshot;
}

export interface RunBrake2ReviewOptions {
  runId?: string | null;
  targetKind: 'spec' | 'slice';
  targetId: string;
  paperReviewMode?: PaperReviewMode;
  userConfirmedPaperReview?: boolean;
  draftPath?: string;
  autoEmitBrief?: boolean;
}

export interface ResumeBrake2ReviewOptions {
  reviewId?: string | null;
  runId?: string | null;
  targetKind: 'spec' | 'slice';
  targetId: string;
  paperReviewMode?: PaperReviewMode;
  userConfirmedPaperReview?: boolean;
}

export interface CompleteBrake3SignoffOptions {
  slug?: string | null;
  runId?: string | null;
  targetKind: 'spec' | 'slice';
  targetId: string;
  action: Brake3SignoffAction;
  boundaryConfirmed?: boolean;
  baseBranch?: string | null;
  sourceBranch?: string | null;
}

export interface Brake2DisplayModel {
  reviewId: string | null;
  status: Brake2ReviewRecord['status'] | 'idle';
  roundLabel: string | null;
  isFused: boolean;
  isPassed: boolean;
  standardsColumn: Brake2AxisColumn | null;
  specColumn: Brake2AxisColumn | null;
  paperReview: Brake2PaperReviewSummary | null;
  paperReviewMode: Brake2ReviewRecord['paperReviewMode'];
  roundsCount: number;
  summaryText: string | null;
}

export interface Brake3SignoffOptionsModel {
  isGitRepo: boolean;
  signedOff: boolean;
  baseBranch: string | null;
  sourceBranch: string | null;
  canMergeToBase: boolean;
  mergeRequiresBoundaryConfirm: boolean;
  canKeepBranchAndCopyPr: boolean;
  canSignoffNonGit: boolean;
  baseBranchNotice: string;
}

export interface PhytoryReviewDeliveryStoreState {
  reviewsByTarget: Record<string, Brake2ReviewRecord>;
  briefsBySlug: Record<string, PersistedDeliveryBriefRecord>;
  latestBriefSlugByTarget: Record<string, string>;
  loadingTargets: Record<string, boolean>;
  errorByTarget: Record<string, string>;
  errorByBriefSlug: Record<string, string>;
  lastError: string | null;

  refreshTarget: (
    workspaceId: string,
    targetId: string,
    runId?: string | null,
  ) => Promise<ReviewDeliveryStatusResponse | null>;
  loadBriefBySlug: (
    workspaceId: string,
    slug: string,
  ) => Promise<PersistedDeliveryBriefRecord | null>;
  runBrake2Review: (
    workspaceId: string,
    options: RunBrake2ReviewOptions,
  ) => Promise<Brake2RunResponse>;
  resumeBrake2Review: (
    workspaceId: string,
    options: ResumeBrake2ReviewOptions,
  ) => Promise<Brake2RunResponse>;
  completeBrake3Signoff: (
    workspaceId: string,
    options: CompleteBrake3SignoffOptions,
  ) => Promise<Brake3SignoffResponse>;
  clearTargetError: (targetId: string) => void;
  clearBriefError: (slug: string) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function applyReviewToMap(
  reviewsByTarget: Record<string, Brake2ReviewRecord>,
  review: Brake2ReviewRecord,
  extraTargetKey?: string,
): Record<string, Brake2ReviewRecord> {
  const next = { ...reviewsByTarget };
  if (extraTargetKey) next[extraTargetKey] = review;
  if (review.targetId) next[review.targetId] = review;
  if (review.slug) next[review.slug] = review;
  return next;
}

function applyBriefToMaps(
  briefsBySlug: Record<string, PersistedDeliveryBriefRecord>,
  latestBriefSlugByTarget: Record<string, string>,
  brief: PersistedDeliveryBriefRecord,
  extraTargetKey?: string,
): {
  briefsBySlug: Record<string, PersistedDeliveryBriefRecord>;
  latestBriefSlugByTarget: Record<string, string>;
} {
  const nextBriefs = { ...briefsBySlug, [brief.slug]: brief };
  const nextLatest = { ...latestBriefSlugByTarget, [brief.slug]: brief.slug };
  if (extraTargetKey) nextLatest[extraTargetKey] = brief.slug;
  if (brief.payload?.target_id) {
    nextLatest[brief.payload.target_id] = brief.slug;
  }
  const fmTarget = typeof brief.frontmatter?.target_id === 'string'
    ? brief.frontmatter.target_id
    : null;
  if (fmTarget) nextLatest[fmTarget] = brief.slug;
  return { briefsBySlug: nextBriefs, latestBriefSlugByTarget: nextLatest };
}

export function createPhytoryReviewDeliveryStore(
  transport: HostJsonTransport = defaultHostJsonTransport,
) {
  return create<PhytoryReviewDeliveryStoreState>((set) => ({
    reviewsByTarget: {},
    briefsBySlug: {},
    latestBriefSlugByTarget: {},
    loadingTargets: {},
    errorByTarget: {},
    errorByBriefSlug: {},
    lastError: null,

    async refreshTarget(workspaceId, targetId, runId) {
      if (!workspaceId || !targetId) return null;
      set((state) => ({
        loadingTargets: { ...state.loadingTargets, [targetId]: true },
        errorByTarget: omitKey(state.errorByTarget, targetId),
      }));
      try {
        const params = new URLSearchParams({ workspaceId, targetId });
        if (runId) params.set('runId', runId);
        const res = await transport.requestJson<ReviewDeliveryStatusResponse>(
          `${REVIEW_DELIVERY_API_BASE}/status?${params.toString()}`,
          { fallbackErrorPrefix: REVIEW_DELIVERY_ERROR_PREFIX },
        );
        set((state) => {
          let nextReviews = state.reviewsByTarget;
          if (res.latestReview) {
            nextReviews = applyReviewToMap(nextReviews, res.latestReview, targetId);
          }
          let nextBriefs = { ...state.briefsBySlug };
          for (const brief of res.briefs) {
            nextBriefs[brief.slug] = brief;
          }
          let nextLatestBrief = state.latestBriefSlugByTarget;
          if (res.latestBrief) {
            const merged = applyBriefToMaps(nextBriefs, nextLatestBrief, res.latestBrief, targetId);
            nextBriefs = merged.briefsBySlug;
            nextLatestBrief = merged.latestBriefSlugByTarget;
          }
          return {
            reviewsByTarget: nextReviews,
            briefsBySlug: nextBriefs,
            latestBriefSlugByTarget: nextLatestBrief,
            loadingTargets: { ...state.loadingTargets, [targetId]: false },
            errorByTarget: omitKey(state.errorByTarget, targetId),
            lastError: null,
          };
        });
        return res;
      } catch (error) {
        const message = errorMessage(error);
        set((state) => ({
          loadingTargets: { ...state.loadingTargets, [targetId]: false },
          errorByTarget: { ...state.errorByTarget, [targetId]: message },
          lastError: message,
        }));
        return null;
      }
    },

    async loadBriefBySlug(workspaceId, slug) {
      if (!workspaceId || !slug) return null;
      set((state) => ({
        errorByBriefSlug: omitKey(state.errorByBriefSlug, slug),
      }));
      try {
        const params = new URLSearchParams({ workspaceId });
        const res = await transport.requestJson<{ brief: PersistedDeliveryBriefRecord }>(
          `${REVIEW_DELIVERY_API_BASE}/briefs/${encodeURIComponent(slug)}?${params.toString()}`,
          { fallbackErrorPrefix: REVIEW_DELIVERY_ERROR_PREFIX },
        );
        set((state) => {
          const merged = applyBriefToMaps(state.briefsBySlug, state.latestBriefSlugByTarget, res.brief);
          return {
            ...merged,
            errorByBriefSlug: omitKey(state.errorByBriefSlug, slug),
            lastError: null,
          };
        });
        return res.brief;
      } catch (error) {
        const message = errorMessage(error);
        set((state) => ({
          errorByBriefSlug: { ...state.errorByBriefSlug, [slug]: message },
          lastError: message,
        }));
        return null;
      }
    },

    async runBrake2Review(workspaceId, options) {
      set((state) => ({
        errorByTarget: omitKey(state.errorByTarget, options.targetId),
        lastError: null,
      }));
      try {
        const res = await transport.requestJson<Brake2RunResponse>(
          `${REVIEW_DELIVERY_API_BASE}/brake2/run`,
          {
            method: 'POST',
            json: { workspaceId, ...options },
            fallbackErrorPrefix: REVIEW_DELIVERY_ERROR_PREFIX,
          },
        );
        set((state) => {
          const nextReviews = applyReviewToMap(state.reviewsByTarget, res.review, options.targetId);
          const briefUpdate = res.brief
            ? applyBriefToMaps(state.briefsBySlug, state.latestBriefSlugByTarget, res.brief, options.targetId)
            : { briefsBySlug: state.briefsBySlug, latestBriefSlugByTarget: state.latestBriefSlugByTarget };
          return {
            reviewsByTarget: nextReviews,
            ...briefUpdate,
            errorByTarget: omitKey(state.errorByTarget, options.targetId),
            lastError: null,
          };
        });
        return res;
      } catch (error) {
        const message = errorMessage(error);
        set((state) => ({
          errorByTarget: { ...state.errorByTarget, [options.targetId]: message },
          lastError: message,
        }));
        throw error;
      }
    },

    async resumeBrake2Review(workspaceId, options) {
      set((state) => ({
        errorByTarget: omitKey(state.errorByTarget, options.targetId),
        lastError: null,
      }));
      try {
        const res = await transport.requestJson<Brake2RunResponse>(
          `${REVIEW_DELIVERY_API_BASE}/brake2/resume`,
          {
            method: 'POST',
            json: { workspaceId, ...options },
            fallbackErrorPrefix: REVIEW_DELIVERY_ERROR_PREFIX,
          },
        );
        set((state) => {
          const nextReviews = applyReviewToMap(state.reviewsByTarget, res.review, options.targetId);
          const briefUpdate = res.brief
            ? applyBriefToMaps(state.briefsBySlug, state.latestBriefSlugByTarget, res.brief, options.targetId)
            : { briefsBySlug: state.briefsBySlug, latestBriefSlugByTarget: state.latestBriefSlugByTarget };
          return {
            reviewsByTarget: nextReviews,
            ...briefUpdate,
            errorByTarget: omitKey(state.errorByTarget, options.targetId),
            lastError: null,
          };
        });
        return res;
      } catch (error) {
        const message = errorMessage(error);
        set((state) => ({
          errorByTarget: { ...state.errorByTarget, [options.targetId]: message },
          lastError: message,
        }));
        throw error;
      }
    },

    async completeBrake3Signoff(workspaceId, options) {
      set((state) => ({
        errorByTarget: omitKey(state.errorByTarget, options.targetId),
        lastError: null,
      }));
      try {
        const res = await transport.requestJson<Brake3SignoffResponse>(
          `${REVIEW_DELIVERY_API_BASE}/brake3/signoff`,
          {
            method: 'POST',
            json: { workspaceId, ...options },
            fallbackErrorPrefix: REVIEW_DELIVERY_ERROR_PREFIX,
          },
        );
        set((state) => {
          const briefUpdate = res.brief
            ? applyBriefToMaps(state.briefsBySlug, state.latestBriefSlugByTarget, res.brief, options.targetId)
            : { briefsBySlug: state.briefsBySlug, latestBriefSlugByTarget: state.latestBriefSlugByTarget };
          return {
            ...briefUpdate,
            errorByTarget: omitKey(state.errorByTarget, options.targetId),
            lastError: null,
          };
        });
        return res;
      } catch (error) {
        const message = errorMessage(error);
        set((state) => ({
          errorByTarget: { ...state.errorByTarget, [options.targetId]: message },
          lastError: message,
        }));
        throw error;
      }
    },

    clearTargetError(targetId) {
      set((state) => ({
        errorByTarget: omitKey(state.errorByTarget, targetId),
      }));
    },

    clearBriefError(slug) {
      set((state) => ({
        errorByBriefSlug: omitKey(state.errorByBriefSlug, slug),
      }));
    },
  }));
}

export const usePhytoryReviewDeliveryStore = createPhytoryReviewDeliveryStore();

// ── Referentially stable store selectors (React 19 `useSyncExternalStore`-safe) ─

export function selectReviewForTarget(
  state: Pick<PhytoryReviewDeliveryStoreState, 'reviewsByTarget'>,
  targetId: string,
  fallbackSlug?: string | null,
): Brake2ReviewRecord | null {
  return state.reviewsByTarget[targetId]
    ?? (fallbackSlug ? state.reviewsByTarget[fallbackSlug] : undefined)
    ?? null;
}

export function selectBriefSlugForTarget(
  state: Pick<PhytoryReviewDeliveryStoreState, 'latestBriefSlugByTarget'>,
  targetId: string,
  fallbackSlug?: string | null,
): string | null {
  return state.latestBriefSlugByTarget[targetId]
    ?? (fallbackSlug ? state.latestBriefSlugByTarget[fallbackSlug] : undefined)
    ?? null;
}

export function selectBriefForTarget(
  state: Pick<PhytoryReviewDeliveryStoreState, 'briefsBySlug' | 'latestBriefSlugByTarget'>,
  targetId: string,
  fallbackSlug?: string | null,
): PersistedDeliveryBriefRecord | null {
  const slug = selectBriefSlugForTarget(state, targetId, fallbackSlug);
  return slug ? (state.briefsBySlug[slug] ?? null) : null;
}

export function selectBriefBySlug(
  state: Pick<PhytoryReviewDeliveryStoreState, 'briefsBySlug'>,
  slug: string | null | undefined,
): PersistedDeliveryBriefRecord | null {
  return slug ? (state.briefsBySlug[slug] ?? null) : null;
}

export function selectTargetError(
  state: Pick<PhytoryReviewDeliveryStoreState, 'errorByTarget'>,
  targetId: string,
  fallbackSlug?: string | null,
): string | null {
  return state.errorByTarget[targetId]
    ?? (fallbackSlug ? state.errorByTarget[fallbackSlug] : undefined)
    ?? null;
}

export function selectBriefError(
  state: Pick<PhytoryReviewDeliveryStoreState, 'errorByBriefSlug'>,
  slug: string | null | undefined,
): string | null {
  return slug ? (state.errorByBriefSlug[slug] ?? null) : null;
}

// ── Derived view-model formatters ────────────────────────────────────────────

export function deriveBrake2DisplayModel(
  review: Brake2ReviewRecord | null,
  locale: WorkbenchLocale = 'zh',
): Brake2DisplayModel {
  if (!review) {
    return {
      reviewId: null,
      status: 'idle',
      roundLabel: null,
      isFused: false,
      isPassed: false,
      standardsColumn: null,
      specColumn: null,
      paperReview: null,
      paperReviewMode: 'off',
      roundsCount: 0,
      summaryText: null,
    };
  }

  const maxRounds = review.maxRounds || BRAKE2_MAX_REPAIR_ROUNDS;
  const round = Math.max(1, review.round || 1);
  const latestRound = review.rounds?.[review.rounds.length - 1] ?? null;

  return {
    reviewId: review.reviewId,
    status: review.status,
    roundLabel: locale === 'en' ? `Round ${round}/${maxRounds}` : `第 ${round}/${maxRounds} 轮`,
    isFused: review.fused || review.status === 'fused_human_intervention',
    isPassed: review.status === 'pass',
    // Strictly preserve separate non-merged Standards (left) and Spec (right) columns
    standardsColumn: review.columns?.standardsAxis ?? null,
    specColumn: review.columns?.specAxis ?? null,
    paperReview: review.paperReview ?? null,
    paperReviewMode: review.paperReviewMode ?? 'off',
    roundsCount: review.rounds?.length ?? 0,
    summaryText: latestRound?.decision?.summary ?? null,
  };
}

export function deriveBrake3SignoffOptions(input: {
  isGitRepo: boolean;
  baseBranch: string | null;
  integrationBranch?: string | null;
  sliceBranch?: string | null;
  signedOff: boolean;
}, locale: WorkbenchLocale = 'zh'): Brake3SignoffOptionsModel {
  const en = locale === 'en';
  const sourceBranch = input.integrationBranch || input.sliceBranch || null;
  const canGitBranches = Boolean(input.isGitRepo && input.baseBranch && sourceBranch && sourceBranch !== input.baseBranch);

  if (input.isGitRepo) {
    return {
      isGitRepo: true,
      signedOff: input.signedOff,
      baseBranch: input.baseBranch,
      sourceBranch,
      canMergeToBase: !input.signedOff && canGitBranches,
      mergeRequiresBoundaryConfirm: true,
      canKeepBranchAndCopyPr: !input.signedOff,
      canSignoffNonGit: false,
      baseBranchNotice: input.signedOff
        ? (en
          ? 'Brake 3 human sign-off completed; temporary worktree and run directories cleaned up.'
          : '已完成刹车 3 人类签收，临时 worktree 与运行目录已清理。')
        : (en
          ? `Base branch ${input.baseBranch ?? 'main'} is never auto-mutated; choose "Merge into base branch" or "Keep integration branch & copy PR body".`
          : `Git 仓默认不自动改写基础分支 ${input.baseBranch ?? 'main'}；请显式选择「合并至基础分支」或「保留集成分支并复制 PR 正文」。`),
    };
  }

  return {
    isGitRepo: false,
    signedOff: input.signedOff,
    baseBranch: null,
    sourceBranch: null,
    canMergeToBase: false,
    mergeRequiresBoundaryConfirm: false,
    canKeepBranchAndCopyPr: false,
    canSignoffNonGit: !input.signedOff,
    baseBranchNotice: input.signedOff
      ? (en
        ? 'Brake 3 human sign-off completed; temporary sandbox run directory cleaned up.'
        : '已完成刹车 3 人类签收，临时沙箱运行目录已清理。')
      : (en
        ? 'Signing off in a non-Git workspace closes the work item and cleans up temporary `.phytory/runtime/runs/` directories.'
        : '非 Git 科研工作区签收后会正式结案并清理 `.phytory/runtime/runs/` 临时目录。'),
  };
}
