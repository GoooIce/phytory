/**
 * Browser-side HTTP client for host `/triage` routes (`/thoughtdag/api/phytory-triage/*`).
 * Strictly isolated from append-only human & hypothesis ledgers (ADR-0002).
 */
import {
  PHYTORY_TRIAGE_API_BASE,
  type TriageCategory,
  type TriageClassificationResult,
  type TriageDedupHits,
  type TriageExitTarget,
  type TriageStep,
  type TriageVerificationStatus,
  type TriageWontfixReason,
} from '../../../packages/workbench-protocols/src/phytory-triage-contract.mjs';
import type {
  PhytoryWorkspaceSnapshot,
  TriageState,
  WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { hostRequestJson, type HostTransportOption } from './host-json-transport.ts';

const TRIAGE_ERROR_PREFIX = '接诊请求失败';

export interface TriageAnalysisResponse {
  query: { title: string; tokens: string[] };
  hits: TriageDedupHits;
  classification: TriageClassificationResult;
}

export async function analyzeTriageApi(
  workspaceId: string,
  input: { workItemId?: string; title?: string; body?: string },
  options?: HostTransportOption,
): Promise<TriageAnalysisResponse> {
  return hostRequestJson<TriageAnalysisResponse>(`${PHYTORY_TRIAGE_API_BASE}/analyze`, {
    method: 'POST',
    json: { workspaceId, ...input },
    fallbackErrorPrefix: TRIAGE_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export interface TriageIntakeResponse {
  item: WorkItemRecord;
  analysis: TriageAnalysisResponse | null;
  snapshot: PhytoryWorkspaceSnapshot;
}

export async function intakeTriageApi(
  workspaceId: string,
  input: {
    title: string;
    body?: string;
    category?: TriageCategory;
    state?: TriageState;
    runAnalysis?: boolean;
  },
  options?: HostTransportOption,
): Promise<TriageIntakeResponse> {
  return hostRequestJson<TriageIntakeResponse>(`${PHYTORY_TRIAGE_API_BASE}/intake`, {
    method: 'POST',
    json: { workspaceId, ...input },
    fallbackErrorPrefix: TRIAGE_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export interface TriageFinalizeInput {
  workItemId: string;
  expectedEtag?: string;
  title?: string;
  body?: string;
  category?: TriageCategory | null;
  state: TriageState;
  step?: TriageStep;
  wontfixReason?: TriageWontfixReason | null;
  conceptSlug?: string;
  conceptTitle?: string;
  existingImplementationRef?: string;
  rationale?: string;
  verificationStatus?: TriageVerificationStatus;
  verificationSummary?: string;
  brief?: {
    background?: string;
    verification?: string;
    nextStep?: string;
  };
  triageNotes?: {
    confirmedFacts?: string[];
    openQuestions?: string[];
  };
}

export interface TriageFinalizeResponse {
  item: WorkItemRecord;
  outOfScopeWritten: boolean;
  outOfScopePath: string | null;
  snapshot: PhytoryWorkspaceSnapshot;
}

export async function finalizeTriageApi(
  workspaceId: string,
  input: TriageFinalizeInput,
  options?: HostTransportOption,
): Promise<TriageFinalizeResponse> {
  return hostRequestJson<TriageFinalizeResponse>(`${PHYTORY_TRIAGE_API_BASE}/finalize`, {
    method: 'POST',
    json: { workspaceId, ...input },
    fallbackErrorPrefix: TRIAGE_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export interface TriageTransitionResponse {
  target: TriageExitTarget;
  triageItem: WorkItemRecord;
  createdItem: WorkItemRecord | null;
  prefillPrompt: string;
  contextPointers: Array<{ label: string; ref: string; kind: string }>;
  snapshot: PhytoryWorkspaceSnapshot;
}

export async function transitionTriageExitApi(
  workspaceId: string,
  input: {
    workItemId: string;
    expectedEtag?: string;
    target: TriageExitTarget;
    title?: string;
    destination?: string;
    initialFogItems?: string[];
  },
  options?: HostTransportOption,
): Promise<TriageTransitionResponse> {
  return hostRequestJson<TriageTransitionResponse>(`${PHYTORY_TRIAGE_API_BASE}/transition`, {
    method: 'POST',
    json: { workspaceId, ...input },
    fallbackErrorPrefix: TRIAGE_ERROR_PREFIX,
    transport: options?.transport,
  });
}
