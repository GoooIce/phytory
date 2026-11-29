/**
 * Typed browser HTTP client for Ticket #42 Brake 2 dual-axis review,
 * `delivery-brief/1` emission/loading, and Brake 3 human sign-off routes
 * (`/thoughtdag/api/phytory/review-delivery/*`).
 *
 * Strictly isolated from `/api/human-records` and `/api/human-decisions` (ADR-0002).
 */
import {
  REVIEW_DELIVERY_API_BASE,
  type Brake2ReviewRecord,
  type Brake3SignoffAction,
  type DeliveryBriefPayload,
  type PaperReviewMode,
  type PersistedDeliveryBriefRecord,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';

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

export class PhytoryReviewDeliveryApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string'
      ? payload.error
      : `复核与交付请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryReviewDeliveryApiError(response.status, message, code);
  }
  return payload as T;
}

export function fetchReviewDeliveryStatusApi(
  workspaceId: string,
  options?: { runId?: string | null; targetId?: string | null },
): Promise<ReviewDeliveryStatusResponse> {
  const params = new URLSearchParams({ workspaceId });
  if (options?.runId) params.set('runId', options.runId);
  if (options?.targetId) params.set('targetId', options.targetId);
  return requestJson<ReviewDeliveryStatusResponse>(`${REVIEW_DELIVERY_API_BASE}/status?${params.toString()}`);
}

export function runBrake2ReviewApi(
  workspaceId: string,
  options: {
    runId?: string | null;
    targetKind: 'spec' | 'slice';
    targetId: string;
    paperReviewMode?: PaperReviewMode;
    userConfirmedPaperReview?: boolean;
    draftPath?: string;
    autoEmitBrief?: boolean;
  },
): Promise<Brake2RunResponse> {
  return requestJson<Brake2RunResponse>(`${REVIEW_DELIVERY_API_BASE}/brake2/run`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId,
      ...options,
    }),
  });
}

export function resumeBrake2ReviewApi(
  workspaceId: string,
  options: {
    reviewId?: string | null;
    runId?: string | null;
    targetKind: 'spec' | 'slice';
    targetId: string;
    paperReviewMode?: PaperReviewMode;
    userConfirmedPaperReview?: boolean;
  },
): Promise<Brake2RunResponse> {
  return requestJson<Brake2RunResponse>(`${REVIEW_DELIVERY_API_BASE}/brake2/resume`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId,
      ...options,
    }),
  });
}

export function emitDeliveryBriefApi(
  workspaceId: string,
  payload: DeliveryBriefPayload,
): Promise<{ brief: PersistedDeliveryBriefRecord; snapshot: PhytoryWorkspaceSnapshot }> {
  return requestJson(`${REVIEW_DELIVERY_API_BASE}/brief/emit`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId, payload }),
  });
}

export function fetchDeliveryBriefApi(
  workspaceId: string,
  slug: string,
): Promise<{ brief: PersistedDeliveryBriefRecord }> {
  const params = new URLSearchParams({ workspaceId });
  return requestJson(`${REVIEW_DELIVERY_API_BASE}/briefs/${encodeURIComponent(slug)}?${params.toString()}`);
}

export function completeBrake3SignoffApi(
  workspaceId: string,
  options: {
    slug?: string | null;
    runId?: string | null;
    targetKind: 'spec' | 'slice';
    targetId: string;
    action: Brake3SignoffAction;
    boundaryConfirmed?: boolean;
    baseBranch?: string | null;
    sourceBranch?: string | null;
  },
): Promise<Brake3SignoffResponse> {
  return requestJson<Brake3SignoffResponse>(`${REVIEW_DELIVERY_API_BASE}/brake3/signoff`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId,
      ...options,
    }),
  });
}
