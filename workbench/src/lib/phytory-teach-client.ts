/**
 * Browser-side HTTP client & pure non-blocking canvas projection helpers for `/teach`
 * Stateful Learning Workspaces (Spec #33, ADR-0003, ADR-0005, Ticket #46).
 *
 * Strictly communicates with `/thoughtdag/api/phytory/teach/*`:
 *   - Spawns lightweight learning workspace cards connected via non-blocking `provenance` edges
 *     (never enters work-item blocking DAG or Frontier calculation).
 *   - Keeps local learning glossary strictly isolated from root `GLOSSARY.md` until explicit promotion.
 */
import type {
  DomainDocConflict,
  DomainDocDiff,
  DomainDocProposal,
  DomainDocReceipt,
} from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import type { TeachSubmitQuizSummaryMessage } from '../../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs';
import {
  PHYTORY_TEACH_API_BASE,
  isLearningTrackNodeId,
  type LearningTrackSummary,
  type LocalGlossaryTermEntry,
  type QuizTutorFollowupDraft,
  type ZeroImplCheckResult,
} from '../../../packages/workbench-protocols/src/phytory-teach-contract.mjs';
import { DomainDocConflictError } from './phytory-planning-client.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export class TeachApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly violations?: Array<{ code: string; match?: string; message: string }>;

  constructor(
    status: number,
    message: string,
    code?: string,
    violations?: Array<{ code: string; match?: string; message: string }>,
  ) {
    super(message);
    this.name = 'TeachApiError';
    this.status = status;
    this.code = code;
    this.violations = violations;
  }
}

export function detectDirectTeachCommand(text: string): { command: 'teach'; arg: string } | null {
  const trimmed = text.trim();
  const match = /^\/teach(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  return {
    command: 'teach',
    arg: (match[1] ?? '').trim(),
  };
}

async function requestTeachJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_TEACH_API_BASE}${path}`, {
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
      : `学习工作区请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    if (response.status === 409 && code === 'DOMAIN_DOC_CONFLICT') {
      const target = payload?.target === 'adr' ? 'adr' : 'glossary';
      const conflicts = Array.isArray(payload?.conflicts) ? (payload.conflicts as DomainDocConflict[]) : [];
      const reqAuth = payload?.requiresAuthorization === 'authorizeSupersede' ? 'authorizeSupersede' : 'authorizeRevision';
      throw new DomainDocConflictError(message, target, conflicts, reqAuth);
    }
    const violations = Array.isArray(payload?.violations)
      ? (payload.violations as Array<{ code: string; match?: string; message: string }>)
      : undefined;
    throw new TeachApiError(response.status, message, code, violations);
  }
  return payload as T;
}

export interface RenderedTeachPageResponse {
  ok: boolean;
  workspaceId: string;
  trackSlug: string;
  targetPath: string;
  relativePath: string;
  html: string;
  csp: string;
  bridgeNonce: string;
  strippedCdnCount: number;
  inlinedAssetCount: number;
}

export interface TeachPromotionCheckResponse {
  ok: boolean;
  hasConflict: boolean;
  conflicts: DomainDocConflict[];
  targetPath: string;
  previewDiff: DomainDocDiff;
  proposal: DomainDocProposal;
  zeroImplCheck: ZeroImplCheckResult;
  localTerm: LocalGlossaryTermEntry;
}

export async function listLearningTracksApi(workspaceId: string): Promise<{ workspaceId: string; tracks: LearningTrackSummary[] }> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestTeachJson(`/tracks?${qs}`);
}

export async function createLearningTrackApi(input: {
  workspaceId: string;
  title: string;
  slug?: string;
  mission?: string;
  sourceNodeId?: string | null;
  sourceContext?: string;
}): Promise<{ track: LearningTrackSummary; createdFiles: string[] }> {
  return requestTeachJson('/tracks', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getLearningTrackApi(workspaceId: string, trackSlug: string): Promise<{ track: LearningTrackSummary }> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestTeachJson(`/tracks/${encodeURIComponent(trackSlug)}?${qs}`);
}

export async function renderLearningLessonApi(input: {
  workspaceId: string;
  trackSlug: string;
  targetPath: string;
}): Promise<RenderedTeachPageResponse> {
  return requestTeachJson(`/tracks/${encodeURIComponent(input.trackSlug)}/render`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      targetPath: input.targetPath,
    }),
  });
}

export async function submitQuizHandoffApi(input: {
  workspaceId: string;
  trackSlug: string;
  quizSummary: TeachSubmitQuizSummaryMessage;
}): Promise<{ ok: boolean; followup: QuizTutorFollowupDraft; track: LearningTrackSummary }> {
  return requestTeachJson(`/tracks/${encodeURIComponent(input.trackSlug)}/quiz-handoff`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      quizSummary: input.quizSummary,
    }),
  });
}

export async function commitLearningRecordApi(input: {
  workspaceId: string;
  trackSlug: string;
  lessonId: string;
  score?: number;
  total?: number;
  masteredTerms?: string[];
  missedTopics?: string[];
  nextLessonSuggestion?: string;
  notes?: string;
  confirmed: boolean;
}): Promise<{ recordRelativePath: string; track: LearningTrackSummary }> {
  return requestTeachJson(`/tracks/${encodeURIComponent(input.trackSlug)}/records`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      lessonId: input.lessonId,
      ...(input.score !== undefined ? { score: input.score } : {}),
      ...(input.total !== undefined ? { total: input.total } : {}),
      ...(input.masteredTerms ? { masteredTerms: input.masteredTerms } : {}),
      ...(input.missedTopics ? { missedTopics: input.missedTopics } : {}),
      ...(input.nextLessonSuggestion ? { nextLessonSuggestion: input.nextLessonSuggestion } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
      confirmed: input.confirmed,
    }),
  });
}

export async function upsertLocalGlossaryTermApi(input: {
  workspaceId: string;
  trackSlug: string;
  id?: string;
  term: string;
  definition?: string;
  avoid?: string[];
  mastered?: boolean;
  sourceLessonId?: string;
}): Promise<{ track: LearningTrackSummary }> {
  return requestTeachJson(`/tracks/${encodeURIComponent(input.trackSlug)}/glossary/terms`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      ...(input.id ? { id: input.id } : {}),
      term: input.term,
      ...(input.definition !== undefined ? { definition: input.definition } : {}),
      ...(input.avoid !== undefined ? { avoid: input.avoid } : {}),
      ...(input.mastered !== undefined ? { mastered: input.mastered } : {}),
      ...(input.sourceLessonId ? { sourceLessonId: input.sourceLessonId } : {}),
    }),
  });
}

export async function checkPromoteLocalTermApi(input: {
  workspaceId: string;
  trackSlug: string;
  termId?: string;
  term?: string;
  definition?: string;
  avoid?: string[] | string;
  section?: string;
}): Promise<TeachPromotionCheckResponse> {
  return requestTeachJson(`/tracks/${encodeURIComponent(input.trackSlug)}/glossary/promote-check`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      ...(input.termId ? { termId: input.termId } : {}),
      ...(input.term ? { term: input.term } : {}),
      ...(input.definition ? { definition: input.definition } : {}),
      ...(input.avoid ? { avoid: input.avoid } : {}),
      ...(input.section ? { section: input.section } : {}),
    }),
  });
}

export async function promoteLocalTermApi(input: {
  workspaceId: string;
  trackSlug: string;
  termId?: string;
  term?: string;
  definition?: string;
  avoid?: string[] | string;
  section?: string;
  confirmed: boolean;
  authorizeRevision?: boolean;
  nodeId?: string;
}): Promise<{ receipt: DomainDocReceipt; track: LearningTrackSummary }> {
  return requestTeachJson(`/tracks/${encodeURIComponent(input.trackSlug)}/glossary/promote`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      ...(input.termId ? { termId: input.termId } : {}),
      ...(input.term ? { term: input.term } : {}),
      ...(input.definition ? { definition: input.definition } : {}),
      ...(input.avoid ? { avoid: input.avoid } : {}),
      ...(input.section ? { section: input.section } : {}),
      confirmed: input.confirmed,
      ...(input.authorizeRevision ? { authorizeRevision: true } : {}),
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    }),
  });
}

export function isLearningTrackCanvasNode(node: WorkbenchNode): boolean {
  return Boolean(node.data.learningTrack || isLearningTrackNodeId(node.id));
}

/**
 * Construct a lightweight, non-blocking Learning Track canvas card outside the work-item DAG.
 * Never sets `workItemId` or `workItemProjection` so it never enters blocking dependencies or Frontier.
 */
export function buildLearningTrackCanvasNode(
  track: LearningTrackSummary,
  existingNodes: readonly WorkbenchNode[],
  sourceNode?: WorkbenchNode | null,
  positionOverride?: { x: number; y: number },
): WorkbenchNode {
  const existing = existingNodes.find((n) => n.id === track.nodeId);
  let position = positionOverride ?? existing?.position;
  if (!position) {
    const existingTracks = existingNodes.filter(isLearningTrackCanvasNode);
    if (sourceNode) {
      position = {
        x: Math.round(sourceNode.position.x + 504),
        y: Math.round(sourceNode.position.y + existingTracks.length * 140),
      };
    } else {
      position = {
        x: 520,
        y: 80 + existingTracks.length * 380,
      };
    }
  }

  const nowIso = new Date().toISOString();
  return {
    id: track.nodeId,
    position: { ...position },
    ...(existing?.width !== undefined ? { width: existing.width } : {}),
    ...(existing?.height !== undefined ? { height: existing.height } : {}),
    data: {
      ...(existing?.data ?? {}),
      kind: 'thought',
      question: track.title,
      response: track.mission,
      summary: track.title,
      topic: 'learning-track',
      isCollapsed: existing?.data.isCollapsed ?? false,
      archived: false,
      tokenCount: existing?.data.tokenCount ?? 0,
      branchContext: track.mission,
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      createdAt: existing?.data.createdAt ?? track.createdAt ?? nowIso,
      modifiedAt: track.updatedAt ?? nowIso,
      highlights: existing?.data.highlights ?? [],
      highlightCount: existing?.data.highlightCount ?? 0,
      isRoot: !track.sourceNodeId,
      isBranch: Boolean(track.sourceNodeId),
      isEvaluator: false,
      importSource: false,
      dshPreset: 'standard',
      dshTurnState: 'completed',
      learningTrackSlug: track.slug,
      learningTrack: track,
      teachActiveTargetPath: existing?.data.teachActiveTargetPath ?? track.lessons[0]?.targetPath ?? 'lessons/0001-foundations.html',
    },
  };
}

export function upsertLearningTrackCanvasNode(
  nodes: readonly WorkbenchNode[],
  track: LearningTrackSummary,
  sourceNode?: WorkbenchNode | null,
  positionOverride?: { x: number; y: number },
): WorkbenchNode[] {
  const nextNode = buildLearningTrackCanvasNode(track, nodes, sourceNode, positionOverride);
  const exists = nodes.some((n) => n.id === nextNode.id);
  if (exists) {
    return nodes.map((n) => (n.id === nextNode.id ? nextNode : n));
  }
  return [...nodes, nextNode];
}

/**
 * Connect any canvas node to a spawned Learning Track card via a non-blocking `provenance` edge.
 * Strictly NEVER creates a blocking `dependency` edge.
 */
export function linkLearningTrackProvenanceEdge(
  edges: readonly WorkbenchEdge[],
  sourceNodeId: string | null | undefined,
  trackNodeId: string,
): WorkbenchEdge[] {
  if (!sourceNodeId || sourceNodeId === trackNodeId) return [...edges];
  const edgeId = `prov-teach:${sourceNodeId}->${trackNodeId}`;
  if (
    edges.some(
      (e) => e.id === edgeId || (e.source === sourceNodeId && e.target === trackNodeId && e.data.edgeRole === 'provenance'),
    )
  ) {
    return [...edges];
  }
  return [
    ...edges,
    {
      id: edgeId,
      source: sourceNodeId,
      target: trackNodeId,
      data: {
        edgeRole: 'provenance',
        isCrossLink: true,
        createdAt: new Date().toISOString(),
      },
    },
  ];
}
