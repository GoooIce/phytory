/**
 * Dedicated Zustand store for Brake 2 dual-axis review records, persisted
 * `delivery-brief/1` Show-Me records, and Brake 3 sign-off state
 * (Spec #33, Ticket #42, ADR-0004).
 *
 * Kept strictly separate from `workbench/src/store.ts` to minimize shared-store coupling.
 */
import { create } from 'zustand';
import type {
  Brake2ReviewRecord,
  PersistedDeliveryBriefRecord,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import {
  fetchDeliveryBriefApi,
  fetchReviewDeliveryStatusApi,
} from './phytory-review-delivery-client.ts';

interface PhytoryReviewDeliveryStoreState {
  reviewsByTarget: Record<string, Brake2ReviewRecord>;
  briefsBySlug: Record<string, PersistedDeliveryBriefRecord>;
  latestBriefSlugByTarget: Record<string, string>;
  loadingTargets: Record<string, boolean>;
  refreshTarget: (workspaceId: string, targetId: string, runId?: string | null) => Promise<void>;
  loadBriefBySlug: (workspaceId: string, slug: string) => Promise<PersistedDeliveryBriefRecord | null>;
  upsertReview: (review: Brake2ReviewRecord) => void;
  upsertBrief: (brief: PersistedDeliveryBriefRecord) => void;
}

export const usePhytoryReviewDeliveryStore = create<PhytoryReviewDeliveryStoreState>((set) => ({
  reviewsByTarget: {},
  briefsBySlug: {},
  latestBriefSlugByTarget: {},
  loadingTargets: {},

  async refreshTarget(workspaceId, targetId, runId) {
    if (!workspaceId || !targetId) return;
    set((state) => ({
      loadingTargets: { ...state.loadingTargets, [targetId]: true },
    }));
    try {
      const res = await fetchReviewDeliveryStatusApi(workspaceId, { targetId, runId });
      set((state) => {
        const nextReviews = { ...state.reviewsByTarget };
        if (res.latestReview) {
          nextReviews[targetId] = res.latestReview;
          if (res.latestReview.targetId) nextReviews[res.latestReview.targetId] = res.latestReview;
          if (res.latestReview.slug) nextReviews[res.latestReview.slug] = res.latestReview;
        }
        const nextBriefs = { ...state.briefsBySlug };
        const nextLatestBrief = { ...state.latestBriefSlugByTarget };
        for (const brief of res.briefs) {
          nextBriefs[brief.slug] = brief;
        }
        if (res.latestBrief) {
          nextLatestBrief[targetId] = res.latestBrief.slug;
          if (res.latestBrief.payload?.target_id) {
            nextLatestBrief[res.latestBrief.payload.target_id] = res.latestBrief.slug;
          }
          const fmTarget = typeof res.latestBrief.frontmatter?.target_id === 'string'
            ? res.latestBrief.frontmatter.target_id
            : null;
          if (fmTarget) nextLatestBrief[fmTarget] = res.latestBrief.slug;
        }
        return {
          reviewsByTarget: nextReviews,
          briefsBySlug: nextBriefs,
          latestBriefSlugByTarget: nextLatestBrief,
          loadingTargets: { ...state.loadingTargets, [targetId]: false },
        };
      });
    } catch {
      set((state) => ({
        loadingTargets: { ...state.loadingTargets, [targetId]: false },
      }));
    }
  },

  async loadBriefBySlug(workspaceId, slug) {
    if (!workspaceId || !slug) return null;
    try {
      const res = await fetchDeliveryBriefApi(workspaceId, slug);
      set((state) => {
        const nextLatest = { ...state.latestBriefSlugByTarget };
        if (res.brief.payload?.target_id) {
          nextLatest[res.brief.payload.target_id] = res.brief.slug;
        }
        return {
          briefsBySlug: { ...state.briefsBySlug, [res.brief.slug]: res.brief },
          latestBriefSlugByTarget: nextLatest,
        };
      });
      return res.brief;
    } catch {
      return null;
    }
  },

  upsertReview(review) {
    set((state) => ({
      reviewsByTarget: {
        ...state.reviewsByTarget,
        [review.targetId]: review,
        [review.slug]: review,
      },
    }));
  },

  upsertBrief(brief) {
    set((state) => {
      const nextLatest = { ...state.latestBriefSlugByTarget };
      if (brief.payload?.target_id) {
        nextLatest[brief.payload.target_id] = brief.slug;
      }
      const fmTarget = typeof brief.frontmatter?.target_id === 'string'
        ? brief.frontmatter.target_id
        : null;
      if (fmTarget) nextLatest[fmTarget] = brief.slug;
      nextLatest[brief.slug] = brief.slug;
      return {
        briefsBySlug: { ...state.briefsBySlug, [brief.slug]: brief },
        latestBriefSlugByTarget: nextLatest,
      };
    });
  },
}));
