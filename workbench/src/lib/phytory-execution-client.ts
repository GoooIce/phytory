/**
 * Typed browser HTTP client for Ticket #41 dual-track execution & Brake 1 routes
 * (`/thoughtdag/api/phytory/execution/*`).
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import {
  EXECUTION_API_BASE,
  type ConflictResolutionAction,
  type ExecutionRunRecord,
  type ExecutionTrackMode,
  type ResolvedExecutionTrackResult,
  type SingleSliceBranchMode,
} from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';

export interface ExecutionRunListResponse {
  runs: ExecutionRunRecord[];
  trackInfo: ResolvedExecutionTrackResult;
  coordinatorStats: {
    maxActive: number;
    foregroundLimit: number;
    backgroundLimit: number;
    activeForeground: number;
    activeBackground: number;
    activeTotal: number;
    queuedTotal: number;
    backgroundPaused: boolean;
  };
}

export interface ExecutionMutationResponse {
  run: ExecutionRunRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}

export class PhytoryExecutionApiError extends Error {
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
      : `执行请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryExecutionApiError(response.status, message, code);
  }
  return payload as T;
}

export function fetchExecutionRunsApi(
  workspaceId: string,
  options?: { specId?: string | null; trackMode?: ExecutionTrackMode },
): Promise<ExecutionRunListResponse> {
  const params = new URLSearchParams({ workspaceId });
  if (options?.specId) params.set('specId', options.specId);
  if (options?.trackMode) params.set('trackMode', options.trackMode);
  return requestJson<ExecutionRunListResponse>(`${EXECUTION_API_BASE}/runs?${params.toString()}`);
}

export function startSpecExecutionApi(
  workspaceId: string,
  specId: string,
  options?: {
    trackMode?: ExecutionTrackMode;
    concurrencyLimit?: number;
    enableSharedExploration?: boolean;
    sliceIds?: string[];
  },
): Promise<ExecutionMutationResponse> {
  return requestJson<ExecutionMutationResponse>(
    `${EXECUTION_API_BASE}/spec/${encodeURIComponent(specId)}/start`,
    {
      method: 'POST',
      body: JSON.stringify({
        workspaceId,
        ...(options ?? {}),
      }),
    },
  );
}

export function startSingleSliceExecutionApi(
  workspaceId: string,
  sliceId: string,
  options?: {
    trackMode?: ExecutionTrackMode;
    branchMode?: SingleSliceBranchMode;
    boundSkill?: string;
    userConfirmed?: boolean;
  },
): Promise<ExecutionMutationResponse> {
  return requestJson<ExecutionMutationResponse>(
    `${EXECUTION_API_BASE}/slice/${encodeURIComponent(sliceId)}/start`,
    {
      method: 'POST',
      body: JSON.stringify({
        workspaceId,
        ...(options ?? {}),
      }),
    },
  );
}

export function triggerUserOnlySkillApi(
  workspaceId: string,
  runId: string,
  sliceId: string,
): Promise<ExecutionMutationResponse> {
  return requestJson<ExecutionMutationResponse>(
    `${EXECUTION_API_BASE}/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/trigger-user-skill`,
    {
      method: 'POST',
      body: JSON.stringify({
        workspaceId,
        userConfirmed: true,
      }),
    },
  );
}

export function resolveSliceConflictApi(
  workspaceId: string,
  runId: string,
  sliceId: string,
  action: ConflictResolutionAction,
): Promise<ExecutionMutationResponse> {
  return requestJson<ExecutionMutationResponse>(
    `${EXECUTION_API_BASE}/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/resolve-conflict`,
    {
      method: 'POST',
      body: JSON.stringify({
        workspaceId,
        action,
      }),
    },
  );
}

export function resumePausedSliceApi(
  workspaceId: string,
  runId: string,
  sliceId: string,
): Promise<ExecutionMutationResponse> {
  return requestJson<ExecutionMutationResponse>(
    `${EXECUTION_API_BASE}/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/resume`,
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId }),
    },
  );
}

export function rollbackNonGitSliceApi(
  workspaceId: string,
  runId: string,
  sliceId: string,
): Promise<{ ok: boolean; restoredCount: number; removedCount: number; snapshot: PhytoryWorkspaceSnapshot }> {
  return requestJson(
    `${EXECUTION_API_BASE}/runs/${encodeURIComponent(runId)}/slices/${encodeURIComponent(sliceId)}/rollback`,
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId }),
    },
  );
}

export function cleanupExecutionRunApi(
  workspaceId: string,
  runId: string,
): Promise<ExecutionMutationResponse> {
  return requestJson<ExecutionMutationResponse>(
    `${EXECUTION_API_BASE}/runs/${encodeURIComponent(runId)}/cleanup`,
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId }),
    },
  );
}
