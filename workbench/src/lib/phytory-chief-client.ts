/**
 * Browser-side HTTP client & pure canvas helpers for `/chief-of-staff`
 * (pinned workspace singleton + optional per-map topic chief sharing `.phytory/wiki/`,
 * strictly excluded from the work-item blocking DAG).
 *
 * Also exposes shared Decision Brief & Wiki client helpers for Ticket #50 (`/loop-me`, `/software-factory`).
 */
import {
  PHYTORY_CHIEF_API_BASE,
  isChiefOfStaffNodeId,
  type ChiefApprovalProposal,
  type ChiefArchivedSessionPointer,
  type ChiefOfStaffState,
  type DecisionBrief,
} from '../../../packages/workbench-protocols/src/phytory-chief-contract.mjs';
import type { HandoffPacket } from '../../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import type { WikiPageRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type { WorkbenchNode } from './model.ts';

export interface ChiefWorkspaceStateResponse {
  workspaceId: string;
  wikiIndexPath: string;
  wikiPages: WikiPageRecord[];
  workspaceChief: ChiefOfStaffState | null;
  mapChiefs: ChiefOfStaffState[];
}

export interface ChiefDelegateResponse {
  status: 'delegated' | 'proposal_required';
  code?: string;
  brief: DecisionBrief;
  proposal?: ChiefApprovalProposal;
  retroSuggested?: boolean;
  chief: ChiefOfStaffState;
}

export interface ChiefRolloverResponse {
  chief: ChiefOfStaffState;
  brief: DecisionBrief;
  wikiDigest: {
    topicSlug: string;
    relativePath: string;
    indexPath: string;
    updatedAt: string;
  };
  handoff: {
    packet: HandoffPacket;
    markdown: string;
    relativePath: string | null;
  };
  freshSessionId: string;
  archivedSessionPointer: ChiefArchivedSessionPointer;
}

async function requestChiefJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_CHIEF_API_BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string'
      ? payload.error
      : `请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return payload as T;
}

export async function fetchChiefStateApi(workspaceId: string): Promise<ChiefWorkspaceStateResponse> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestChiefJson<ChiefWorkspaceStateResponse>(`/state?${qs}`);
}

export async function ensureChiefOfStaffApi(input: {
  workspaceId: string;
  scope?: 'workspace' | 'map';
  effortSlug?: string | null;
  title?: string;
}): Promise<{ chief: ChiefOfStaffState; wikiPages: WikiPageRecord[] }> {
  return requestChiefJson<{ chief: ChiefOfStaffState; wikiPages: WikiPageRecord[] }>('/ensure', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function readChiefWikiIndexApi(input: {
  workspaceId: string;
  scope?: 'workspace' | 'map';
  effortSlug?: string | null;
}): Promise<{
  indexPath: string;
  content: string;
  pages: WikiPageRecord[];
  wikiPageCount: number;
  staleWikiCount: number;
  readAt: string;
  chief: ChiefOfStaffState;
}> {
  return requestChiefJson('/wiki/read-index', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function writeChiefWikiDigestApi(input: {
  workspaceId: string;
  topicSlug?: string;
  topicTitle?: string;
  summary: string;
  bullets?: string[];
  workItemIds?: string[];
  anchorFiles?: string[];
}): Promise<{ digest: { topicSlug: string; relativePath: string; indexPath: string; updatedAt: string }; wikiPages: WikiPageRecord[] }> {
  return requestChiefJson('/wiki/digest', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function delegateChiefTaskApi(input: {
  workspaceId: string;
  scope?: 'workspace' | 'map';
  effortSlug?: string | null;
  kind: string;
  title?: string;
  prompt?: string;
  targetSkill?: string | null;
  readOnly?: boolean;
  mutatesFiles?: boolean;
  recurring?: boolean;
  batch?: boolean;
  requireExplicitWikiRead?: boolean;
}): Promise<ChiefDelegateResponse> {
  return requestChiefJson<ChiefDelegateResponse>('/delegate', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function decideChiefProposalApi(input: {
  workspaceId: string;
  proposalId: string;
  decision: 'approve' | 'reject';
  humanConfirmed: true;
  scope?: 'workspace' | 'map';
  effortSlug?: string | null;
}): Promise<{ proposal: ChiefApprovalProposal; brief: DecisionBrief; chief: ChiefOfStaffState }> {
  return requestChiefJson(`/proposals/${encodeURIComponent(input.proposalId)}/decide`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      decision: input.decision,
      humanConfirmed: input.humanConfirmed,
      scope: input.scope,
      effortSlug: input.effortSlug,
    }),
  });
}

export async function rolloverChiefSessionApi(input: {
  workspaceId: string;
  scope?: 'workspace' | 'map';
  effortSlug?: string | null;
  currentSessionId?: string | null;
  tokensAtRollover: number;
  topicSlug?: string;
  topicTitle?: string;
  summary?: string;
  bullets?: string[];
  nextSteps?: string[];
}): Promise<ChiefRolloverResponse> {
  return requestChiefJson<ChiefRolloverResponse>('/rollover', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function isChiefCanvasNode(node: WorkbenchNode): boolean {
  return Boolean(node.data.chiefOfStaff || isChiefOfStaffNodeId(node.id));
}

/**
 * Construct a pinned Chief of Staff canvas node strictly outside the blocking work-item DAG.
 */
export function buildChiefCanvasNode(
  chief: ChiefOfStaffState,
  existingNodes: readonly WorkbenchNode[],
  positionOverride?: { x: number; y: number },
): WorkbenchNode {
  const existing = existingNodes.find(n => n.id === chief.nodeId);
  let position = positionOverride ?? existing?.position;
  if (!position) {
    if (chief.scope === 'workspace') {
      position = { x: 40, y: 40 };
    } else {
      const existingChiefs = existingNodes.filter(isChiefCanvasNode);
      position = { x: 40, y: 40 + existingChiefs.length * 420 };
    }
  }
  const prevChief = existing?.data.chiefOfStaff;
  const rolledOver = Boolean(
    prevChief && (
      chief.sessionHistory.length > prevChief.sessionHistory.length
      || (chief.sessionId && prevChief.sessionId && chief.sessionId !== prevChief.sessionId)
    ),
  );
  const effectiveTokenCount = rolledOver
    ? chief.tokenCount
    : Math.max(chief.tokenCount, existing?.data.tokenCount ?? 0);
  const effectiveSessionId = chief.sessionId ?? existing?.data.dshSessionId ?? prevChief?.sessionId ?? null;
  const syncedChief: ChiefOfStaffState = {
    ...chief,
    tokenCount: effectiveTokenCount,
    sessionId: effectiveSessionId,
  };
  const nowIso = new Date().toISOString();
  return {
    id: chief.nodeId,
    position: { ...position },
    ...(existing?.width !== undefined ? { width: existing.width } : {}),
    ...(existing?.height !== undefined ? { height: existing.height } : {}),
    data: {
      kind: 'thought',
      question: syncedChief.title,
      response: syncedChief.briefs[0]?.headline ?? '已绑定工作区百科，等待统筹指令或只读巡检。',
      summary: syncedChief.title,
      topic: 'chief-of-staff',
      isCollapsed: existing?.data.isCollapsed ?? false,
      archived: false,
      tokenCount: effectiveTokenCount,
      branchContext: '',
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      createdAt: existing?.data.createdAt ?? nowIso,
      modifiedAt: nowIso,
      highlights: [],
      highlightCount: 0,
      isRoot: true,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      dshPreset: 'standard',
      ...(effectiveSessionId ? { dshSessionId: effectiveSessionId } : {}),
      dshTurnState: 'completed',
      chiefOfStaff: syncedChief,
    },
  };
}

/**
 * Upsert a Chief of Staff node into the canvas nodes list, preserving workspace singleton
 * idempotency and existing canvas coordinates.
 */
export function upsertChiefCanvasNode(
  nodes: readonly WorkbenchNode[],
  chief: ChiefOfStaffState,
  positionOverride?: { x: number; y: number },
): WorkbenchNode[] {
  const nextNode = buildChiefCanvasNode(chief, nodes, positionOverride);
  const exists = nodes.some(n => n.id === nextNode.id);
  if (exists) {
    return nodes.map(n => (n.id === nextNode.id ? nextNode : n));
  }
  return [nextNode, ...nodes];
}
