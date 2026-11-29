/**
 * Browser-side HTTP client & pure canvas helpers for `/loop-me` Periodic Loops
 * (Spec #33, Ticket #50, ADR-0006).
 *
 * Strictly communicates with `/thoughtdag/api/phytory-loops/*`, projects non-blocking
 * Periodic Loop cards outside the work-item blocking DAG, and connects them to the
 * workspace Chief of Staff via non-blocking `provenance` edges.
 */
import type { BackgroundGuardState } from '../../../packages/workbench-protocols/src/phytory-bg-guard-contract.mjs';
import {
  isChiefOfStaffNodeId,
  workspaceChiefNodeId,
  type DecisionBrief,
} from '../../../packages/workbench-protocols/src/phytory-chief-contract.mjs';
import {
  PHYTORY_LOOPS_API_BASE,
  isPeriodicLoopNodeId,
  type DomainPackLoopTemplate,
  type LoopActivationBoundarySummary,
  type LoopMissedScheduleDigest,
  type PeriodicLoopCardState,
  type PeriodicLoopCheckpointPolicy,
  type PeriodicLoopTriggerType,
} from '../../../packages/workbench-protocols/src/phytory-loops-contract.mjs';
import { applyBgGuardSnapshot } from './phytory-bg-guard-client.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export interface LoopsWorkspaceStateResponse {
  workspaceId: string;
  loops: PeriodicLoopCardState[];
  parseErrors: Array<{ relativePath: string; message: string }>;
  loopContext: {
    relativePath: string;
    exists: boolean;
    content: string;
  };
  packTemplates: Array<{
    packId: string;
    packName: string;
    template: DomainPackLoopTemplate;
  }>;
  bgGuardState: BackgroundGuardState;
}

export interface LoopRouteRejectionError extends Error {
  status: number;
  code?: string;
  reasons?: string[];
  routeSuggestion?: { targetSkill: string; reason: string } | null;
  boundarySummary?: LoopActivationBoundarySummary;
}

export function detectDirectLoopMeCommand(text: string): { command: 'loop-me'; arg: string } | null {
  const trimmed = text.trim();
  const match = /^\/loop-me(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  return {
    command: 'loop-me',
    arg: (match[1] ?? '').trim(),
  };
}

async function requestLoopsJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_LOOPS_API_BASE}${path}`, {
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
      : `周期循环请求失败（HTTP ${response.status}）`;
    const err = new Error(message) as LoopRouteRejectionError;
    err.status = response.status;
    if (typeof payload?.code === 'string') err.code = payload.code;
    if (Array.isArray(payload?.reasons)) err.reasons = payload.reasons.map(String);
    if (payload?.routeSuggestion && typeof payload.routeSuggestion === 'object') {
      err.routeSuggestion = payload.routeSuggestion as { targetSkill: string; reason: string };
    }
    if (payload?.boundarySummary && typeof payload.boundarySummary === 'object') {
      err.boundarySummary = payload.boundarySummary as LoopActivationBoundarySummary;
    }
    throw err;
  }
  if (payload && typeof payload === 'object' && 'bgGuardState' in payload && payload.bgGuardState) {
    applyBgGuardSnapshot(payload.bgGuardState as BackgroundGuardState);
  }
  return payload as T;
}

export async function fetchLoopsStateApi(workspaceId: string): Promise<LoopsWorkspaceStateResponse> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestLoopsJson<LoopsWorkspaceStateResponse>(`/state?${qs}`);
}

export async function createLoopApi(input: {
  workspaceId: string;
  title: string;
  slug?: string;
  description?: string;
  trigger_type?: PeriodicLoopTriggerType;
  event_source?: string;
  schedule_expr?: string;
  interval_minutes?: number;
  debounce_ms?: number;
  max_runs_per_hour?: number;
  checkpoint_policy?: PeriodicLoopCheckpointPolicy;
  pre_steps?: string[];
  target_skills?: string[];
  check_kind?: string;
  writesCode?: boolean;
  writesData?: boolean;
  mutatesWorkItems?: boolean;
  batchRun?: boolean;
}): Promise<{ loop: PeriodicLoopCardState; boundarySummary: LoopActivationBoundarySummary }> {
  return requestLoopsJson('/create', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateLoopContextApi(input: {
  workspaceId: string;
  environment?: string;
  tools?: string[];
  channels?: string[];
  notes?: string;
}): Promise<{ loopContext: { relativePath: string; indexPath: string; updatedAt: string }; rootNotesCreated: false }> {
  return requestLoopsJson('/context', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function activateLoopApi(input: {
  workspaceId: string;
  loopId: string;
  boundaryConfirmed: boolean;
}): Promise<{ loop: PeriodicLoopCardState; boundarySummary: LoopActivationBoundarySummary }> {
  return requestLoopsJson(`/${encodeURIComponent(input.loopId)}/activate`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      boundaryConfirmed: input.boundaryConfirmed,
    }),
  });
}

export async function pauseLoopApi(input: {
  workspaceId: string;
  loopId: string;
}): Promise<{ loop: PeriodicLoopCardState }> {
  return requestLoopsJson(`/${encodeURIComponent(input.loopId)}/pause`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId: input.workspaceId }),
  });
}

export async function triggerLoopApi(input: {
  workspaceId: string;
  loopId: string;
  triggerKind?: 'event' | 'schedule' | 'manual' | 'catchup';
  simulatedAction?: string;
  simulateFailure?: string;
  idempotencyKey?: string;
}): Promise<{
  runId: string;
  status: string;
  brief: DecisionBrief | null;
  alertBrief: DecisionBrief | null;
  circuitBreakerTripped: boolean;
  error: string | null;
  loop: PeriodicLoopCardState;
  bgGuardState: BackgroundGuardState;
}> {
  return requestLoopsJson(`/${encodeURIComponent(input.loopId)}/trigger`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      triggerKind: input.triggerKind ?? 'manual',
      ...(input.simulatedAction ? { simulatedAction: input.simulatedAction } : {}),
      ...(input.simulateFailure ? { simulateFailure: input.simulateFailure } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    }),
  });
}

export async function reconcileMissedLoopsApi(input: {
  workspaceId: string;
  appClosedAtMs?: number;
  nowMs?: number;
}): Promise<{
  digests: LoopMissedScheduleDigest[];
  autoCatchUpTriggered: 0;
  loops: PeriodicLoopCardState[];
}> {
  return requestLoopsJson('/reconcile-missed', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function resolveMissedLoopDigestApi(input: {
  workspaceId: string;
  loopId: string;
  action: 'run-once' | 'dismiss';
}): Promise<{
  action: 'run-once' | 'dismiss';
  loop: PeriodicLoopCardState;
  brief?: DecisionBrief | null;
}> {
  return requestLoopsJson(`/${encodeURIComponent(input.loopId)}/missed/resolve`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      action: input.action,
    }),
  });
}

export async function instantiatePackLoopTemplateApi(input: {
  workspaceId: string;
  packId: string;
  template: DomainPackLoopTemplate;
  overrides?: Record<string, unknown>;
}): Promise<{
  loop: PeriodicLoopCardState;
  autoActivated: false;
  boundarySummary: LoopActivationBoundarySummary;
}> {
  return requestLoopsJson('/templates/instantiate', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function isPeriodicLoopCanvasNode(node: WorkbenchNode): boolean {
  return Boolean(node.data.periodicLoop || isPeriodicLoopNodeId(node.id));
}

/**
 * Construct a non-blocking Periodic Loop canvas node outside the work-item DAG.
 */
export function buildPeriodicLoopCanvasNode(
  loop: PeriodicLoopCardState,
  existingNodes: readonly WorkbenchNode[],
  positionOverride?: { x: number; y: number },
): WorkbenchNode {
  const existing = existingNodes.find((n) => n.id === loop.nodeId);
  let position = positionOverride ?? existing?.position;
  if (!position) {
    const chief = existingNodes.find((n) => isChiefOfStaffNodeId(n.id));
    const existingLoops = existingNodes.filter(isPeriodicLoopCanvasNode);
    if (chief) {
      position = {
        x: chief.position.x + 480,
        y: chief.position.y + existingLoops.length * 380,
      };
    } else {
      position = {
        x: 520,
        y: 60 + existingLoops.length * 380,
      };
    }
  }

  const nowIso = new Date().toISOString();
  return {
    id: loop.nodeId,
    position: { ...position },
    ...(existing?.width !== undefined ? { width: existing.width } : {}),
    ...(existing?.height !== undefined ? { height: existing.height } : {}),
    data: {
      kind: 'thought',
      question: loop.spec.title,
      response: loop.latestBrief?.headline ?? '默认草稿态（draft），需经边界确认后才启用只读巡检。',
      summary: loop.spec.title,
      topic: 'periodic-loop',
      isCollapsed: existing?.data.isCollapsed ?? false,
      archived: false,
      tokenCount: 0,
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
      dshTurnState: 'completed',
      periodicLoop: loop,
    },
  };
}

export function upsertPeriodicLoopCanvasNode(
  nodes: readonly WorkbenchNode[],
  loop: PeriodicLoopCardState,
  positionOverride?: { x: number; y: number },
): WorkbenchNode[] {
  const nextNode = buildPeriodicLoopCanvasNode(loop, nodes, positionOverride);
  const exists = nodes.some((n) => n.id === nextNode.id);
  if (exists) {
    return nodes.map((n) => (n.id === nextNode.id ? nextNode : n));
  }
  return [...nodes, nextNode];
}

/**
 * Connect a Periodic Loop card to the workspace Chief of Staff card (if present)
 * with a non-blocking `provenance` edge (never a blocking dependency edge).
 */
export function linkLoopToChiefProvenanceEdge(
  edges: readonly WorkbenchEdge[],
  nodes: readonly WorkbenchNode[],
  loop: PeriodicLoopCardState,
): WorkbenchEdge[] {
  const wsChiefId = workspaceChiefNodeId(loop.workspaceId);
  const chief = nodes.find((n) => n.id === wsChiefId) ?? nodes.find((n) => isChiefOfStaffNodeId(n.id));
  if (!chief) return [...edges];
  const edgeId = `prov:${chief.id}->${loop.nodeId}`;
  if (edges.some((e) => e.id === edgeId || (e.source === chief.id && e.target === loop.nodeId))) {
    return [...edges];
  }
  return [
    ...edges,
    {
      id: edgeId,
      source: chief.id,
      target: loop.nodeId,
      data: {
        edgeRole: 'provenance',
        isCrossLink: true,
        createdAt: new Date().toISOString(),
      },
    },
  ];
}
