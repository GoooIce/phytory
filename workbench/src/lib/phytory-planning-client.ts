/**
 * Browser HTTP client for Ticket #39 host routes:
 *   - `/thoughtdag/api/phytory/domain-docs/*` (GLOSSARY.md & docs/adr/ atomic writeback, conflict guard, undo)
 *   - `/thoughtdag/api/phytory/wayfinder/*` (Exploration Map fog graduation, Fresh-session claim, subagent dispatch)
 *
 * Strictly isolated from `/api/human-records` and `/api/human-decisions` (ADR-0002).
 */
import {
  DOMAIN_DOC_API_BASE,
  type DomainDocConflict,
  type DomainDocDiff,
  type DomainDocProposal,
  type DomainDocReceipt,
  type GlossaryTermEntry,
} from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import {
  WAYFINDER_API_BASE,
  type DecisionExecutionMode,
  type DecisionTicketType,
} from '../../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs';
import type {
  PhytoryWorkspaceSnapshot,
  WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';

export class DomainDocConflictError extends Error {
  readonly status = 409;
  readonly code = 'DOMAIN_DOC_CONFLICT';
  readonly target: 'glossary' | 'adr';
  readonly conflicts: DomainDocConflict[];
  readonly requiresAuthorization: 'authorizeRevision' | 'authorizeSupersede';

  constructor(
    message: string,
    target: 'glossary' | 'adr',
    conflicts: DomainDocConflict[],
    requiresAuthorization: 'authorizeRevision' | 'authorizeSupersede',
  ) {
    super(message);
    this.target = target;
    this.conflicts = conflicts;
    this.requiresAuthorization = requiresAuthorization;
  }
}

export class WayfinderApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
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
    const message = typeof payload?.error === 'string' ? payload.error : `请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    if (response.status === 409 && code === 'DOMAIN_DOC_CONFLICT') {
      const target = payload?.target === 'adr' ? 'adr' : 'glossary';
      const conflicts = Array.isArray(payload?.conflicts) ? (payload.conflicts as DomainDocConflict[]) : [];
      const reqAuth = payload?.requiresAuthorization === 'authorizeSupersede' ? 'authorizeSupersede' : 'authorizeRevision';
      throw new DomainDocConflictError(message, target, conflicts, reqAuth);
    }
    throw new WayfinderApiError(response.status, message, code, payload ?? undefined);
  }
  return payload as T;
}

// ── Domain Docs API (`/thoughtdag/api/phytory/domain-docs/*`) ─────────

export interface DomainDocsInspection {
  workspaceId: string;
  workspacePath: string;
  hasGlossary: boolean;
  glossaryTerms: GlossaryTermEntry[];
  adrs: Array<{
    fileName: string;
    relativePath: string;
    number: number | null;
    slug: string;
    title: string;
    status: string;
    supersedes: string | null;
    supersededBy: string | null;
  }>;
  receipts: DomainDocReceipt[];
}

export async function inspectDomainDocsApi(
  workspaceId: string,
  filters?: { nodeId?: string; sessionId?: string },
): Promise<DomainDocsInspection> {
  const params = new URLSearchParams({ workspaceId });
  if (filters?.nodeId) params.set('nodeId', filters.nodeId);
  if (filters?.sessionId) params.set('sessionId', filters.sessionId);
  return requestJson<DomainDocsInspection>(`${DOMAIN_DOC_API_BASE}?${params.toString()}`);
}

export async function checkDomainDocProposalApi(
  workspaceId: string,
  proposal: DomainDocProposal,
): Promise<{
  ok: boolean;
  hasConflict: boolean;
  conflicts: DomainDocConflict[];
  targetPath: string;
  previewDiff: DomainDocDiff;
}> {
  return requestJson(`${DOMAIN_DOC_API_BASE}/check`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId, proposal }),
  });
}

export async function applyDomainDocProposalApi(
  workspaceId: string,
  proposal: DomainDocProposal,
  options?: {
    authorizeRevision?: boolean;
    authorizeSupersede?: boolean;
    nodeId?: string;
    sessionId?: string;
  },
): Promise<{ receipt: DomainDocReceipt }> {
  return requestJson<{ receipt: DomainDocReceipt }>(`${DOMAIN_DOC_API_BASE}/apply`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId,
      proposal,
      ...(options?.authorizeRevision ? { authorizeRevision: true } : {}),
      ...(options?.authorizeSupersede ? { authorizeSupersede: true } : {}),
      ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
    }),
  });
}

export async function undoDomainDocReceiptApi(
  workspaceId: string,
  receiptId: string,
): Promise<{ receipt: DomainDocReceipt; restoredPaths: string[] }> {
  return requestJson<{ receipt: DomainDocReceipt; restoredPaths: string[] }>(`${DOMAIN_DOC_API_BASE}/undo`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId, receiptId }),
  });
}

// ── Wayfinder Map API (`/thoughtdag/api/phytory/wayfinder/*`) ─────────

export interface GraduateFogInput {
  effortId: string;
  fogItemId: string;
  title?: string;
  decisionType?: DecisionTicketType;
  executionMode?: DecisionExecutionMode;
  blockedBy?: string[];
  autoDispatch?: boolean;
}

export async function graduateFogItemApi(
  workspaceId: string,
  input: GraduateFogInput,
): Promise<{
  effort: WorkItemRecord;
  ticket: WorkItemRecord;
  dispatchedJob: { id: string; status: string } | null;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return requestJson(`${WAYFINDER_API_BASE}/fog/graduate`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...input }),
  });
}

export async function moveFogItemToOutOfScopeApi(
  workspaceId: string,
  input: { effortId: string; fogItemId: string; reason?: string },
): Promise<{
  effort: WorkItemRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return requestJson(`${WAYFINDER_API_BASE}/fog/out-of-scope`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...input }),
  });
}

export async function claimWayfinderTicketApi(
  workspaceId: string,
  workItemId: string,
  sessionId: string,
): Promise<{
  ticket: WorkItemRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return requestJson(`${WAYFINDER_API_BASE}/tickets/${encodeURIComponent(workItemId)}/claim`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId, sessionId }),
  });
}

export async function dispatchWayfinderResearchApi(
  workspaceId: string,
  workItemId: string,
  prompt?: string,
): Promise<{
  job: { id: string; status: string };
  ticketId: string;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return requestJson(`${WAYFINDER_API_BASE}/tickets/${encodeURIComponent(workItemId)}/dispatch`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...(prompt ? { prompt } : {}) }),
  });
}

export interface WayfinderTrackedJob {
  jobId: string;
  workItemId: string;
  effortId: string | null;
  effortSlug: string;
  status: string;
  researchPath: string | null;
  error: string | null;
}

export async function fetchWayfinderJobsApi(
  effortSlug?: string,
): Promise<{ jobs: WayfinderTrackedJob[] }> {
  const qs = effortSlug ? `?${new URLSearchParams({ effortSlug }).toString()}` : '';
  return requestJson(`${WAYFINDER_API_BASE}/jobs${qs}`);
}
