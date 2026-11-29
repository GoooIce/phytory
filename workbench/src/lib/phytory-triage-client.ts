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
  CollaborationArtifactRecord,
  PhytoryWorkspaceSnapshot,
  TriageState,
  WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { PhytoryApiError } from './phytory-work-client.ts';

async function postTriageJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${PHYTORY_TRIAGE_API_BASE}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : `接诊请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryApiError(response.status, message, code, payload ?? undefined);
  }
  return payload as T;
}

export interface TriageAnalysisResponse {
  query: { title: string; tokens: string[] };
  hits: TriageDedupHits;
  classification: TriageClassificationResult;
}

export async function analyzeTriageApi(
  workspaceId: string,
  input: { workItemId?: string; title?: string; body?: string },
): Promise<TriageAnalysisResponse> {
  return postTriageJson<TriageAnalysisResponse>('/analyze', { workspaceId, ...input });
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
): Promise<TriageIntakeResponse> {
  return postTriageJson<TriageIntakeResponse>('/intake', { workspaceId, ...input });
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
): Promise<TriageFinalizeResponse> {
  return postTriageJson<TriageFinalizeResponse>('/finalize', { workspaceId, ...input });
}

export interface TriageQuestionnaireResponse {
  triageItem: WorkItemRecord;
  artifact: CollaborationArtifactRecord;
  snapshot: PhytoryWorkspaceSnapshot;
}

export async function deriveTriageQuestionnaireApi(
  workspaceId: string,
  input: {
    workItemId: string;
    title?: string;
    confirmedFacts?: string[];
    openQuestions?: string[];
  },
): Promise<TriageQuestionnaireResponse> {
  return postTriageJson<TriageQuestionnaireResponse>('/questionnaire', { workspaceId, ...input });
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
): Promise<TriageTransitionResponse> {
  return postTriageJson<TriageTransitionResponse>('/transition', { workspaceId, ...input });
}
