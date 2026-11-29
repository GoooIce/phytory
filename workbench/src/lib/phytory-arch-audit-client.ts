/**
 * Browser HTTP client for `/thoughtdag/api/phytory/arch-audit/*`
 * (Spec #33, Ticket #45).
 *
 * Never writes to `/api/human-records` or `/api/human-decisions` (ADR-0002).
 */
import {
  ARCH_AUDIT_API_BASE,
  type AdrThreeConditionsInput,
  type ArchAuditReport,
} from '../../../packages/workbench-protocols/src/phytory-arch-audit-contract.mjs';
import type {
  DomainDocConflict,
  DomainDocReceipt,
} from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import type {
  PhytoryWorkspaceSnapshot,
  WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { DomainDocConflictError } from './phytory-planning-client.ts';

export class ArchAuditApiError extends Error {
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

async function requestJson<T>(subpath: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${ARCH_AUDIT_API_BASE}${subpath}`, {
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
    const message = typeof payload?.error === 'string' ? payload.error : `架构审计请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    if (response.status === 409 && code === 'DOMAIN_DOC_CONFLICT') {
      const target = payload?.target === 'adr' ? 'adr' : 'glossary';
      const conflicts = Array.isArray(payload?.conflicts) ? (payload.conflicts as DomainDocConflict[]) : [];
      const reqAuth = payload?.requiresAuthorization === 'authorizeSupersede' ? 'authorizeSupersede' : 'authorizeRevision';
      throw new DomainDocConflictError(message, target, conflicts, reqAuth);
    }
    throw new ArchAuditApiError(response.status, message, code, payload ?? undefined);
  }
  return payload as T;
}

export interface ArchAuditWorkspaceStatus {
  workspaceId: string;
  isGitRepo: boolean;
  gitHead: string | null;
  workspaceSignals: string[];
  tsDeepModulesAvailable: boolean;
  hasDependencyCruiserConfig: boolean;
  audits: ArchAuditReport[];
}

export interface RunArchAuditResponse {
  workspaceId: string;
  audit: ArchAuditReport;
  reportPath: string;
  jsonPath: string;
  assembledHtml: string;
  bridgeNonce: string;
  csp: string;
  workspaceSignals: string[];
  tsDeepModulesAvailable: boolean;
  subagentJobId?: string;
}

export async function listArchAuditsApi(workspaceId: string): Promise<ArchAuditWorkspaceStatus> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestJson<ArchAuditWorkspaceStatus>(`?${qs}`);
}

export async function runArchAuditApi(
  workspaceId: string,
  options?: {
    includeCanvasTopologyLens?: boolean;
    canvasTopologySnapshot?: {
      nodes: Array<{ id: string; kind: string; title: string }>;
      edges: Array<{ source: string; target: string; role?: string }>;
    };
  },
): Promise<RunArchAuditResponse> {
  return requestJson<RunArchAuditResponse>('/run', {
    method: 'POST',
    body: JSON.stringify({
      workspaceId,
      invokedBy: 'user',
      includeCanvasTopologyLens: options?.includeCanvasTopologyLens === true,
      ...(options?.canvasTopologySnapshot ? { canvasTopologySnapshot: options.canvasTopologySnapshot } : {}),
    }),
  });
}

export async function fetchArchAuditReportApi(
  workspaceId: string,
  reportId: string,
): Promise<{
  audit: ArchAuditReport;
  assembledHtml: string;
  bridgeNonce: string;
  csp: string;
}> {
  const qs = new URLSearchParams({ workspaceId, reportId }).toString();
  return requestJson(`/report?${qs}`);
}

export async function archiveArchAuditApi(
  workspaceId: string,
  reportId: string,
): Promise<{ ok: boolean; audit: ArchAuditReport; archivedPath: string }> {
  return requestJson('/archive', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, reportId }),
  });
}

export async function promoteArchAuditCandidateApi(
  workspaceId: string,
  input: {
    reportId: string;
    candidateId: string;
    target: 'spec' | 'slice';
    parentSlug?: string;
    selectedOption?: 'optionA' | 'optionB';
    title?: string;
    discussionNotes?: string;
  },
): Promise<{
  ok: boolean;
  target: 'spec' | 'slice';
  candidateId: string;
  item: WorkItemRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return requestJson('/promote', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...input }),
  });
}

export async function proposeArchAuditRejectAdrApi(
  workspaceId: string,
  input: {
    reportId: string;
    candidateId: string;
    conditions: AdrThreeConditionsInput;
    apply?: boolean;
    authorizeSupersede?: boolean;
    adrTitle?: string;
    adrDecision?: string;
    consideredOptions?: string[];
    consequences?: string[];
    nodeId?: string;
  },
): Promise<{
  ok: boolean;
  adrQualified: boolean;
  applied: boolean;
  missingConditions?: string[];
  message?: string;
  receipt?: DomainDocReceipt;
}> {
  return requestJson('/reject-adr', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...input }),
  });
}

export async function setupTsDeepModulesApi(
  workspaceId: string,
  input: { confirmedByHuman: boolean; hookIntoBrake1?: boolean },
): Promise<{
  ok: boolean;
  mode: 'preview' | 'applied';
  workspaceSignals: string[];
  files?: Array<{ relativePath: string; content: string }>;
  writtenPaths?: string[];
  brake1Hooked?: boolean;
  touchesGitHooks: false;
}> {
  return requestJson('/setup-ts-deep-modules', {
    method: 'POST',
    body: JSON.stringify({
      workspaceId,
      invokedBy: 'user',
      confirmedByHuman: input.confirmedByHuman,
      hookIntoBrake1: input.hookIntoBrake1 !== false,
    }),
  });
}
