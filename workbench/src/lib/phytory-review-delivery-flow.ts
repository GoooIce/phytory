/**
 * Pure view-model helpers for Brake 2 dual-axis review display (Standards vs Spec
 * strictly separate columns, 2-round fuse) and Brake 3 human sign-off options
 * (Spec #33, Ticket #42, ADR-0004).
 */
import {
  BRAKE2_MAX_REPAIR_ROUNDS,
  type Brake2AxisColumn,
  type Brake2PaperReviewSummary,
  type Brake2ReviewRecord,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';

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

export function deriveBrake2DisplayModel(review: Brake2ReviewRecord | null): Brake2DisplayModel {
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
    roundLabel: `第 ${round}/${maxRounds} 轮`,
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

export function deriveBrake3SignoffOptions(input: {
  isGitRepo: boolean;
  baseBranch: string | null;
  integrationBranch?: string | null;
  sliceBranch?: string | null;
  signedOff: boolean;
}): Brake3SignoffOptionsModel {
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
        ? '已完成刹车 3 人类签收，临时 worktree 与运行目录已清理。'
        : `Git 仓默认不自动改写基础分支 ${input.baseBranch ?? 'main'}；请显式选择「合并至基础分支」或「保留集成分支并复制 PR 正文」。`,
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
      ? '已完成刹车 3 人类签收，临时沙箱运行目录已清理。'
      : '非 Git 科研工作区签收后会正式结案并清理 `.phytory/runtime/runs/` 临时目录。',
  };
}
