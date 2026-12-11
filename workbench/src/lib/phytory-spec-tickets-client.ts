/**
 * Browser HTTP client for Ticket #40 `/to-spec` & `/to-tickets` host routes
 * (`/thoughtdag/api/phytory/spec-tickets/*`).
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import {
  SPEC_TICKETS_API_BASE,
  type NumberedSliceDraft,
  type SliceDraftInput,
  type SlicePlanMode,
  type SpecEntryMode,
  type TopologicalLayersResult,
} from '../../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs';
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

export interface OpenDecisionSummary {
  id: string;
  title: string;
  decisionType: string;
  claimedBy: string | null;
}

export class OpenDecisionsBlockError extends HostApiError {
  override readonly status = 409;
  override readonly code = 'OPEN_DECISIONS_REMAIN';
  readonly effortId: string;
  readonly effortSlug: string;
  readonly effortTitle: string;
  readonly openTickets: OpenDecisionSummary[];
  readonly fogItems: Array<{ id: string; text: string }>;
  readonly resolvedCount: number;

  constructor(
    message: string,
    payload: {
      effortId?: string;
      effortSlug?: string;
      effortTitle?: string;
      openTickets?: OpenDecisionSummary[];
      fogItems?: Array<{ id: string; text: string }>;
      resolvedCount?: number;
    },
    details?: Record<string, unknown>,
  ) {
    super(409, message, 'OPEN_DECISIONS_REMAIN', details);
    this.name = 'OpenDecisionsBlockError';
    this.effortId = payload.effortId ?? '';
    this.effortSlug = payload.effortSlug ?? '';
    this.effortTitle = payload.effortTitle ?? '';
    this.openTickets = Array.isArray(payload.openTickets) ? payload.openTickets : [];
    this.fogItems = Array.isArray(payload.fogItems) ? payload.fogItems : [];
    this.resolvedCount = typeof payload.resolvedCount === 'number' ? payload.resolvedCount : 0;
  }
}

const mapSpecTicketsError: HostJsonErrorMapper = ({ status, code, message, payload }) => {
  if (status === 409 && code === 'OPEN_DECISIONS_REMAIN') {
    return new OpenDecisionsBlockError(
      message,
      {
        effortId: typeof payload?.effortId === 'string' ? payload.effortId : '',
        effortSlug: typeof payload?.effortSlug === 'string' ? payload.effortSlug : '',
        effortTitle: typeof payload?.effortTitle === 'string' ? payload.effortTitle : '',
        openTickets: Array.isArray(payload?.openTickets) ? (payload.openTickets as OpenDecisionSummary[]) : [],
        fogItems: Array.isArray(payload?.fogItems) ? (payload.fogItems as Array<{ id: string; text: string }>) : [],
        resolvedCount: typeof payload?.resolvedCount === 'number' ? payload.resolvedCount : 0,
      },
      payload ?? undefined,
    );
  }
  return null;
};

export interface PreparedEffortSpecPayload {
  effort: WorkItemRecord;
  isPartialSpec: boolean;
  openTickets: OpenDecisionSummary[];
  fogItems: Array<{ id: string; text: string }>;
  outOfScopeItems: Array<{ id: string; text: string }>;
  deferredOutOfScope: string[];
  resolvedDecisions: Array<{
    id: string;
    title: string;
    decisionType: string;
    relativePath?: string;
    body: string;
    researchPath?: string | null;
  }>;
  researchReports: Array<{ relativePath: string; title: string; content: string }>;
  prototypeExcerpts: Array<{ title: string; summary: string; relativePath?: string }>;
  suggestedTitle: string;
  suggestedSlug: string;
  suggestedVerificationSeam: string;
}

export async function inspectEffortForSpecApi(
  workspaceId: string,
  input: {
    effortIdOrSlug: string;
    allowPartial?: boolean;
    prototypeExcerpts?: Array<string | { title?: string; summary?: string; relativePath?: string }>;
  },
  options?: HostTransportOption,
): Promise<PreparedEffortSpecPayload> {
  return hostRequestJson<PreparedEffortSpecPayload>(`${SPEC_TICKETS_API_BASE}/inspect-effort`, {
    method: 'POST',
    json: { workspaceId, ...input },
    mapError: mapSpecTicketsError,
    transport: options?.transport,
  });
}

export interface CreateDraftSpecInput {
  sourceMode: SpecEntryMode;
  effortIdOrSlug?: string;
  allowPartial?: boolean;
  sourceNodeId?: string;
  title?: string;
  slug?: string;
  problemStatement?: string;
  verificationSeam?: string;
  sessionDecisions?: Array<{ id?: string; title?: string; body?: string; summary?: string }>;
  prototypeExcerpts?: Array<string | { title?: string; summary?: string; relativePath?: string }>;
  outOfScopeItems?: string[];
}

export interface CreateDraftSpecResponse {
  spec: WorkItemRecord;
  sourceEffort: WorkItemRecord | null;
  isPartialSpec: boolean;
  deferredOutOfScope: string[];
  ingestedDecisionCount: number;
  ingestedResearchPaths: string[];
  prototypeExcerptCount: number;
  snapshot: PhytoryWorkspaceSnapshot;
}

export async function createDraftSpecApi(
  workspaceId: string,
  input: CreateDraftSpecInput,
  options?: HostTransportOption,
): Promise<CreateDraftSpecResponse> {
  return hostRequestJson<CreateDraftSpecResponse>(`${SPEC_TICKETS_API_BASE}/specs/draft`, {
    method: 'POST',
    json: { workspaceId, ...input },
    mapError: mapSpecTicketsError,
    transport: options?.transport,
  });
}

export async function lockSpecVerificationSeamApi(
  workspaceId: string,
  specIdOrSlug: string,
  input: {
    verificationSeam: string;
    verificationNotes?: string;
    expectedEtag?: string;
  },
  options?: HostTransportOption,
): Promise<{
  spec: WorkItemRecord;
  sourceEffort: WorkItemRecord | null;
  snapshot: PhytoryWorkspaceSnapshot;
}> {
  return hostRequestJson(`${SPEC_TICKETS_API_BASE}/specs/${encodeURIComponent(specIdOrSlug)}/lock`, {
    method: 'POST',
    json: { workspaceId, ...input },
    mapError: mapSpecTicketsError,
    transport: options?.transport,
  });
}

export interface TicketsQuizPreviewResponse {
  quiz: {
    quizId: string;
    specId: string;
    specSlug: string;
    specTitle: string;
    verificationSeam: string;
    planMode: SlicePlanMode;
    maxLayer: number;
    orderedSlices: NumberedSliceDraft[];
    diskWritesPerformed: 0;
  };
}

export async function previewTicketsQuizApi(
  workspaceId: string,
  specIdOrSlug: string,
  input: {
    planMode: SlicePlanMode;
    slices: SliceDraftInput[];
  },
  options?: HostTransportOption,
): Promise<TicketsQuizPreviewResponse> {
  return hostRequestJson<TicketsQuizPreviewResponse>(
    `${SPEC_TICKETS_API_BASE}/specs/${encodeURIComponent(specIdOrSlug)}/tickets/preview`,
    {
      method: 'POST',
      json: { workspaceId, ...input },
      mapError: mapSpecTicketsError,
      transport: options?.transport,
    },
  );
}

export interface CommitTicketsTwoPhaseResponse {
  spec: WorkItemRecord;
  planMode: SlicePlanMode;
  slices: WorkItemRecord[];
  phase1FilePaths: string[];
  phase2Edges: Array<{ from: string; to: string }>;
  layers: TopologicalLayersResult;
  snapshot: PhytoryWorkspaceSnapshot;
}

export async function commitTicketsTwoPhaseApi(
  workspaceId: string,
  specIdOrSlug: string,
  input: {
    quizConfirmed: boolean;
    planMode: SlicePlanMode;
    slices: SliceDraftInput[];
    expectedEtag?: string;
  },
  options?: HostTransportOption,
): Promise<CommitTicketsTwoPhaseResponse> {
  return hostRequestJson<CommitTicketsTwoPhaseResponse>(
    `${SPEC_TICKETS_API_BASE}/specs/${encodeURIComponent(specIdOrSlug)}/tickets/commit`,
    {
      method: 'POST',
      json: { workspaceId, ...input },
      mapError: mapSpecTicketsError,
      transport: options?.transport,
    },
  );
}
