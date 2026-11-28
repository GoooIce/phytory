// Browser client for the local review bridge. The bridge is enabled only in
// local review mode; a disabled bridge answers REVIEW_DISABLED and the UI says
// so instead of hiding the entry.

import type { CanvasReviewDraft } from './canvas-snapshot.ts';

const API = '/review-bridge/api';

export interface ReviewErrorShape {
  status: number;
  code: string;
  message: string;
  issues?: Array<Record<string, any>>;
}

export class ReviewClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues: Array<Record<string, any>>;

  constructor(shape: ReviewErrorShape) {
    super(shape.message);
    this.name = 'ReviewClientError';
    this.status = shape.status;
    this.code = shape.code;
    this.issues = shape.issues ?? [];
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(API + path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    let shape: ReviewErrorShape = { status: response.status, code: 'REVIEW_FAILED', message: `HTTP ${response.status}` };
    try {
      const payload = await response.json() as Record<string, any>;
      shape = {
        status: response.status,
        code: typeof payload.code === 'string' ? payload.code : shape.code,
        message: typeof payload.error === 'string' ? payload.error : shape.message,
        issues: Array.isArray(payload.issues) ? payload.issues : [],
      };
    } catch { /* keep HTTP message */ }
    throw new ReviewClientError(shape);
  }
  return response.json() as Promise<T>;
}

export interface FrozenSnapshotResponse {
  id: string;
  hash: string;
  hashAlgorithm: 'sha256';
  createdAt: string;
  actor: Record<string, any>;
  dataset: Record<string, any>;
  scope: Record<string, any>;
  bytes: number;
  previewUrl: string;
}

export async function freezeSnapshot(
  draft: CanvasReviewDraft,
  actor: { signedAs?: string | null; role?: string | null } = {},
): Promise<FrozenSnapshotResponse> {
  return request<FrozenSnapshotResponse>('/snapshots', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ draft, actor }),
  });
}

export interface ReviewListItem {
  id: string;
  createdAt: string;
  actor: Record<string, any>;
  dataset: Record<string, any>;
  hash: string;
  hashAlgorithm: string;
  scope: Record<string, any>;
  project: Record<string, any>;
  frozen: boolean;
  shared: boolean;
  activeLinkCount: number;
  accessRevision: string;
  revoked: boolean;
  submission: Record<string, any> | null;
}

export async function listReviewSnapshots(projectId: string): Promise<ReviewListItem[]> {
  const payload = await request<{ items: ReviewListItem[] }>(`/snapshots?project=${encodeURIComponent(projectId)}`);
  return payload.items ?? [];
}

export async function shareSnapshot(
  id: string,
  input: { signedAs?: string | null; role?: string | null; note?: string | null;
    mode?: 'append' | 'rotate'; expectedActiveCount?: number; expectedAccessRevision?: string } = {},
): Promise<{ token: string; url: string; submission: Record<string, any> }> {
  return request(`/snapshots/${encodeURIComponent(id)}/share`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      actor: { signedAs: input.signedAs ?? null, role: input.role ?? null },
      note: input.note ?? null,
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      ...(input.expectedActiveCount === undefined ? {} : { expectedActiveCount: input.expectedActiveCount }),
      ...(input.expectedAccessRevision === undefined ? {} : { expectedAccessRevision: input.expectedAccessRevision }),
    }),
  });
}

export async function revokeSnapshot(id: string, confirmation: { expectedActiveCount?: number; expectedAccessRevision?: string } = {}): Promise<void> {
  await request(`/snapshots/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(confirmation),
  });
}

export function previewUrl(id: string): string {
  return `${API}/snapshots/${encodeURIComponent(id)}/preview`;
}

export function absoluteUrl(url: string): string {
  return url.startsWith('http') ? url : `${window.location.origin}${url}`;
}

export type ReviewArtifact = 'snapshot.json' | 'manifest.json' | 'evidence.csv' | 'diff';

export function reviewHtmlUrl(id: string, token: string): string {
  return `${API}/reviews/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
}

export function artifactUrl(id: string, artifact: ReviewArtifact, token: string): string {
  return `${API}/reviews/${encodeURIComponent(id)}/${artifact}?token=${encodeURIComponent(token)}`;
}
