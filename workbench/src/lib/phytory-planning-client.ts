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
  type DomainDocProposal,
  type DomainDocReceipt,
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
import {
  HostApiError,
  hostRequestJson,
  type HostJsonErrorMapper,
  type HostTransportOption,
} from './host-json-transport.ts';

export class DomainDocConflictError extends HostApiError {
  override readonly status = 409;
  override readonly code = 'DOMAIN_DOC_CONFLICT';
  readonly target: 'glossary' | 'adr';
  readonly conflicts: DomainDocConflict[];
  readonly requiresAuthorization: 'authorizeRevision' | 'authorizeSupersede';

  constructor(
    message: string,
    target: 'glossary' | 'adr',
    conflicts: DomainDocConflict[],
    requiresAuthorization: 'authorizeRevision' | 'authorizeSupersede',
    details?: Record<string, unknown>,
  ) {
    super(409, message, 'DOMAIN_DOC_CONFLICT', details);
    this.name = 'DomainDocConflictError';
    this.target = target;
    this.conflicts = conflicts;
    this.requiresAuthorization = requiresAuthorization;
  }
}

const mapDomainDocError: HostJsonErrorMapper = ({ status, code, message, payload }) => {
  if (status === 409 && code === 'DOMAIN_DOC_CONFLICT') {
    const target = payload?.target === 'adr' ? 'adr' : 'glossary';
    const conflicts = Array.isArray(payload?.conflicts) ? (payload.conflicts as DomainDocConflict[]) : [];
    const reqAuth = payload?.requiresAuthorization === 'authorizeSupersede'
      ? 'authorizeSupersede'
      : 'authorizeRevision';
    return new DomainDocConflictError(message, target, conflicts, reqAuth, payload ?? undefined);
  }
  return null;
};

// ── Domain Docs API (`/thoughtdag/api/phytory/domain-docs/*`) ─────────

export async function applyDomainDocProposalApi(
  workspaceId: string,
  proposal: DomainDocProposal,
  options?: {
    authorizeRevision?: boolean;
    authorizeSupersede?: boolean;
    nodeId?: string;
    sessionId?: string;
  } & HostTransportOption,
): Promise<{ receipt: DomainDocReceipt }> {
  return hostRequestJson<{ receipt: DomainDocReceipt }>(`${DOMAIN_DOC_API_BASE}/apply`, {
    method: 'POST',
    json: {
      workspaceId,
      proposal,
      ...(options?.authorizeRevision ? { authorizeRevision: true } : {}),
      ...(options?.authorizeSupersede ? { authorizeSupersede: true } : {}),
      ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
    },
    mapError: mapDomainDocError,
    transport: options?.transport,
  });
}

export async function undoDomainDocReceiptApi(
  workspaceId: string,
  receiptId: string,
  options?: HostTransportOption,
): Promise<{ receipt: DomainDocReceipt; restoredPaths: string[] }> {
  return hostRequestJson<{ receipt: DomainDocReceipt; restoredPaths: string[] }>(`${DOMAIN_DOC_API_BASE}/undo`, {
    method: 'POST',
    json: { workspaceId, receiptId },
    mapError: mapDomainDocError,
    transport: options?.transport,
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
  expectedEtag?: string;
}

export async function graduateFogItemApi(
  workspaceId: string,
  input: GraduateFogInput,
  options?: HostTransportOption,
): Promise<{
  effort: WorkItemRecord;
  ticket: WorkItemRecord;
  dispatchedJob: { id: string; status: string } | null;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return hostRequestJson(`${WAYFINDER_API_BASE}/fog/graduate`, {
    method: 'POST',
    json: { workspaceId, ...input },
    transport: options?.transport,
  });
}

export async function moveFogItemToOutOfScopeApi(
  workspaceId: string,
  input: { effortId: string; fogItemId: string; reason?: string; expectedEtag?: string },
  options?: HostTransportOption,
): Promise<{
  effort: WorkItemRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return hostRequestJson(`${WAYFINDER_API_BASE}/fog/out-of-scope`, {
    method: 'POST',
    json: { workspaceId, ...input },
    transport: options?.transport,
  });
}

export async function claimWayfinderTicketApi(
  workspaceId: string,
  workItemId: string,
  sessionId: string,
  options?: HostTransportOption & { expectedEtag?: string },
): Promise<{
  ticket: WorkItemRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return hostRequestJson(`${WAYFINDER_API_BASE}/tickets/${encodeURIComponent(workItemId)}/claim`, {
    method: 'POST',
    json: {
      workspaceId,
      sessionId,
      ...(options?.expectedEtag ? { expectedEtag: options.expectedEtag } : {}),
    },
    transport: options?.transport,
  });
}

export async function dispatchWayfinderResearchApi(
  workspaceId: string,
  workItemId: string,
  prompt?: string,
  options?: HostTransportOption & { expectedEtag?: string },
): Promise<{
  job: { id: string; status: string };
  ticketId: string;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return hostRequestJson(`${WAYFINDER_API_BASE}/tickets/${encodeURIComponent(workItemId)}/dispatch`, {
    method: 'POST',
    json: {
      workspaceId,
      ...(prompt ? { prompt } : {}),
      ...(options?.expectedEtag ? { expectedEtag: options.expectedEtag } : {}),
    },
    transport: options?.transport,
  });
}
