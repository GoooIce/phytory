/**
 * Browser HTTP client for Writing Trilogy host facade (`/thoughtdag/api/phytory/writing/*`).
 *
 * All pure Markdown writes go through this facade so disk re-read + `etag` checking
 * is enforced on every append or targeted paragraph replacement.
 */
import {
  PHYTORY_WRITING_API_BASE,
  type CandidateBeat,
  type CandidateBeatRound,
  type ConceptGroundingLedger,
  type PaperDraftGateVerdict,
  type PaperDraftUpstreamSource,
  type WritingParagraph,
  type WritingRuntimeState,
} from '../../../packages/workbench-protocols/src/phytory-writing-contract.mjs';

export interface WritingDocumentSnapshot {
  relativePath: string;
  exists: boolean;
  etag: string | null;
  content: string;
  fragmentCount: number;
  leadingWord: string;
  paragraphs: WritingParagraph[];
}

export interface WritingConflictDetails {
  code: string;
  relativePath?: string;
  expectedEtag?: string | null;
  diskEtag?: string | null;
  diskContent?: string;
  diskParagraphs?: WritingParagraph[];
}

export class PhytoryWritingApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: WritingConflictDetails & Record<string, unknown>;

  constructor(
    status: number,
    message: string,
    code?: string,
    details?: WritingConflictDetails & Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PhytoryWritingApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestWritingJson<T>(subpath: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_WRITING_API_BASE}${subpath}`, {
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
    const message = typeof payload?.error === 'string' ? payload.error : `写作请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryWritingApiError(
      response.status,
      message,
      code,
      (payload ?? undefined) as (WritingConflictDetails & Record<string, unknown>) | undefined,
    );
  }
  return payload as T;
}

export async function fetchWritingState(
  workspaceId: string,
  slug: string,
): Promise<{
  workspaceId: string;
  runtimeState: WritingRuntimeState;
  fragments: WritingDocumentSnapshot;
  draft: WritingDocumentSnapshot;
}> {
  const qs = new URLSearchParams({ workspaceId, slug }).toString();
  return requestWritingJson(`/state?${qs}`);
}

export async function initWritingProjectApi(input: {
  workspaceId: string;
  slug: string;
  title?: string;
  fragmentsPath?: string;
  draftPath?: string;
  prerequisites?: string[];
  introduced?: string[];
  leadingWord?: string;
  initialFragment?: string;
  initialDraft?: string;
}): Promise<{
  workspaceId: string;
  runtimeState: WritingRuntimeState;
  fragments: WritingDocumentSnapshot;
  draft: WritingDocumentSnapshot;
}> {
  return requestWritingJson('/init', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function writeWritingDocumentApi(input: {
  workspaceId: string;
  slug: string;
  target: 'fragments' | 'draft';
  mode: 'create' | 'append' | 'replace_paragraph';
  expectedEtag?: string | null;
  content: string;
  paragraphIndex?: number;
  expectedParagraphText?: string;
  relativePath?: string;
}): Promise<{
  workspaceId: string;
  document: WritingDocumentSnapshot;
  runtimeState: WritingRuntimeState;
}> {
  return requestWritingJson('/write', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function gatherWritingFragmentsApi(input: {
  workspaceId: string;
  slug: string;
  expectedEtag?: string | null;
  fragments: Array<{ sourceNodeId: string; title: string; text: string }>;
}): Promise<{
  workspaceId: string;
  fragments: WritingDocumentSnapshot;
  runtimeState: WritingRuntimeState;
}> {
  return requestWritingJson('/gather', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function proposeWritingBeatsApi(input: {
  workspaceId: string;
  slug: string;
  conceptGrounding?: ConceptGroundingLedger;
  candidates: Array<Partial<CandidateBeat>>;
}): Promise<{
  workspaceId: string;
  round: CandidateBeatRound;
  runtimeState: WritingRuntimeState;
}> {
  return requestWritingJson('/beats/propose', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function selectWritingBeatApi(input: {
  workspaceId: string;
  slug: string;
  roundId: string;
  beatId: string;
  expectedEtag?: string | null;
}): Promise<{
  workspaceId: string;
  selectedBeat: CandidateBeat;
  round: CandidateBeatRound;
  draft: WritingDocumentSnapshot;
  runtimeState: WritingRuntimeState;
}> {
  return requestWritingJson('/beats/select', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateWritingGroundingApi(input: {
  workspaceId: string;
  slug: string;
  title?: string;
  fragmentsPath?: string;
  draftPath?: string;
  leadingWord?: string;
  conceptGrounding?: ConceptGroundingLedger;
}): Promise<{
  workspaceId: string;
  runtimeState: WritingRuntimeState;
  fragments: WritingDocumentSnapshot;
  draft: WritingDocumentSnapshot;
}> {
  return requestWritingJson('/grounding', {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function checkPaperDraftGateApi(input: {
  workspaceId: string;
  claimSensitive?: boolean;
  upstreamSources: PaperDraftUpstreamSource[];
  draftMarkdown?: string;
  humanizedMarkdown?: string;
}): Promise<{
  workspaceId: string;
  gate: PaperDraftGateVerdict;
  deliverables: { ok: boolean; missingGates: string[]; enforcedGates: string[] } | null;
}> {
  return requestWritingJson('/paper-draft-gate', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
