/**
 * Browser HTTP client & pure canvas projection helpers for `/software-factory`
 * Factory Blueprints (Spec #33, Ticket #51, ADR-0004, ADR-0006).
 *
 * Strictly communicates with `/thoughtdag/api/phytory-factory/*`, projects an
 * independent Factory Pipeline region frame outside the blocking work-item DAG,
 * and connects to source nodes or Chief of Staff via non-blocking `provenance` edges.
 */
import type { BackgroundGuardState } from '../../../packages/workbench-protocols/src/phytory-bg-guard-contract.mjs';
import {
  isChiefOfStaffNodeId,
  workspaceChiefNodeId,
  type DecisionBrief,
} from '../../../packages/workbench-protocols/src/phytory-chief-contract.mjs';
import {
  PHYTORY_FACTORY_API_BASE,
  isFactoryBlueprintNodeId,
  type DomainPackFactoryTemplate,
  type ExportedExternalExecutorTemplate,
  type FactoryActivationBoundarySummary,
  type FactoryActivationStage,
  type FactoryBlueprintCardState,
  type FactoryEntrySourceSpec,
  type FactoryFiveQuestions,
  type FactoryFiveQuestionsGateResult,
  type FactoryRunRecord,
  type FactoryThreeBrakesSpec,
  type FactoryWriteTarget,
} from '../../../packages/workbench-protocols/src/phytory-factory-contract.mjs';
import type { WizardExternalExecutorKind } from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import { applyBgGuardSnapshot } from './phytory-bg-guard-client.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export interface FactoryWorkspaceStateResponse {
  workspaceId: string;
  factories: FactoryBlueprintCardState[];
  parseErrors: Array<{ relativePath: string; message: string }>;
  packTemplates: Array<{
    packId: string;
    packName: string;
    template: DomainPackFactoryTemplate;
  }>;
  bgGuardState: BackgroundGuardState;
}

export interface FactoryRouteRejectionError extends Error {
  status: number;
  code?: string;
  gate?: FactoryFiveQuestionsGateResult;
  boundarySummary?: FactoryActivationBoundarySummary;
}

export function detectDirectSoftwareFactoryCommand(
  text: string,
): { command: 'software-factory'; arg: string } | null {
  const trimmed = text.trim();
  const match = /^\/software-factory(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  return {
    command: 'software-factory',
    arg: (match[1] ?? '').trim(),
  };
}

async function requestFactoryJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_FACTORY_API_BASE}${path}`, {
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
      : `自动化工厂请求失败（HTTP ${response.status}）`;
    const err = new Error(message) as FactoryRouteRejectionError;
    err.status = response.status;
    if (typeof payload?.code === 'string') err.code = payload.code;
    if (payload?.gate && typeof payload.gate === 'object') {
      err.gate = payload.gate as FactoryFiveQuestionsGateResult;
    }
    if (payload?.boundarySummary && typeof payload.boundarySummary === 'object') {
      err.boundarySummary = payload.boundarySummary as FactoryActivationBoundarySummary;
    }
    throw err;
  }
  if (payload && typeof payload === 'object' && 'bgGuardState' in payload && payload.bgGuardState) {
    applyBgGuardSnapshot(payload.bgGuardState as BackgroundGuardState);
  }
  return payload as T;
}

export async function fetchFactoriesStateApi(workspaceId: string): Promise<FactoryWorkspaceStateResponse> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestFactoryJson<FactoryWorkspaceStateResponse>(`/state?${qs}`);
}

export async function createFactoryBlueprintApi(input: {
  workspaceId: string;
  title: string;
  slug?: string;
  description?: string;
  fromLoopId?: string;
  five_questions?: Partial<FactoryFiveQuestions>;
  entry_sources?: Array<Partial<FactoryEntrySourceSpec>>;
  three_brakes?: Partial<FactoryThreeBrakesSpec>;
  retry_limit?: number;
  target_skills?: string[];
  extensions?: Record<string, unknown>;
}): Promise<{
  factory: FactoryBlueprintCardState;
  boundarySummary: FactoryActivationBoundarySummary;
  bgGuardState: BackgroundGuardState;
}> {
  return requestFactoryJson('/create', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateFactoryBlueprintApi(input: {
  workspaceId: string;
  factoryId: string;
  title?: string;
  five_questions?: Partial<FactoryFiveQuestions>;
  entry_sources?: Array<Partial<FactoryEntrySourceSpec>>;
  three_brakes?: Partial<FactoryThreeBrakesSpec>;
  retry_limit?: number;
  target_skills?: string[];
}): Promise<{ factory: FactoryBlueprintCardState; bgGuardState: BackgroundGuardState }> {
  return requestFactoryJson(`/${encodeURIComponent(input.factoryId)}/update`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function validateFactoryBlueprintApi(input: {
  workspaceId: string;
  factoryId: string;
}): Promise<{
  factory: FactoryBlueprintCardState;
  gate: FactoryFiveQuestionsGateResult;
  boundarySummary: FactoryActivationBoundarySummary;
  bgGuardState: BackgroundGuardState;
}> {
  return requestFactoryJson(`/${encodeURIComponent(input.factoryId)}/validate`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId: input.workspaceId }),
  });
}

export async function activateFactoryBlueprintApi(input: {
  workspaceId: string;
  factoryId: string;
  targetStage: Exclude<FactoryActivationStage, 'draft'>;
  boundaryConfirmed: boolean;
  humanConfirmed?: boolean;
}): Promise<{
  factory: FactoryBlueprintCardState;
  boundarySummary: FactoryActivationBoundarySummary;
  bgGuardState: BackgroundGuardState;
}> {
  return requestFactoryJson(`/${encodeURIComponent(input.factoryId)}/activate`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      targetStage: input.targetStage,
      boundaryConfirmed: input.boundaryConfirmed,
      humanConfirmed: input.humanConfirmed ?? input.boundaryConfirmed,
    }),
  });
}

export async function pauseFactoryBlueprintApi(input: {
  workspaceId: string;
  factoryId: string;
}): Promise<{ factory: FactoryBlueprintCardState; bgGuardState: BackgroundGuardState }> {
  return requestFactoryJson(`/${encodeURIComponent(input.factoryId)}/pause`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId: input.workspaceId }),
  });
}

export async function runFactorySandboxApi(input: {
  workspaceId: string;
  factoryId: string;
  writeTarget?: FactoryWriteTarget;
  entrySourceId?: string;
  dedupKey?: string;
  skipBrakes?: boolean;
  simulateFailure?: string;
}): Promise<{
  runId: string | null;
  deduplicated: boolean;
  status: string;
  run: FactoryRunRecord | null;
  brief?: DecisionBrief | null;
  alertBrief?: DecisionBrief | null;
  circuitBreakerTripped: boolean;
  error?: string | null;
  factory: FactoryBlueprintCardState;
  bgGuardState: BackgroundGuardState;
}> {
  return requestFactoryJson(`/${encodeURIComponent(input.factoryId)}/run`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function decideFactoryBrake3Api(input: {
  workspaceId: string;
  factoryId: string;
  runId: string;
  decision: 'approve' | 'reject';
  humanConfirmed: boolean;
}): Promise<{
  run: FactoryRunRecord;
  factory: FactoryBlueprintCardState;
  bgGuardState: BackgroundGuardState;
}> {
  return requestFactoryJson(
    `/${encodeURIComponent(input.factoryId)}/runs/${encodeURIComponent(input.runId)}/brake3`,
    {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: input.workspaceId,
        decision: input.decision,
        humanConfirmed: input.humanConfirmed,
      }),
    },
  );
}

export async function exportFactoryExternalExecutorApi(input: {
  workspaceId: string;
  factoryId: string;
  executorKind: WizardExternalExecutorKind;
}): Promise<{
  exported: ExportedExternalExecutorTemplate;
  relativePath: string;
  factory: FactoryBlueprintCardState;
  bgGuardState: BackgroundGuardState;
}> {
  return requestFactoryJson(`/${encodeURIComponent(input.factoryId)}/export-executor`, {
    method: 'POST',
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      executorKind: input.executorKind,
    }),
  });
}

export async function instantiatePackFactoryTemplateApi(input: {
  workspaceId: string;
  packId: string;
  template: DomainPackFactoryTemplate;
  overrides?: Record<string, unknown>;
}): Promise<{
  factory: FactoryBlueprintCardState;
  autoActivated: false;
  boundarySummary: FactoryActivationBoundarySummary;
  bgGuardState: BackgroundGuardState;
}> {
  return requestFactoryJson('/templates/instantiate', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function isFactoryPipelineCanvasNode(node: WorkbenchNode): boolean {
  return Boolean(node.data.factoryPipeline || isFactoryBlueprintNodeId(node.id));
}

/**
 * Construct an independent Factory Pipeline region frame node strictly outside
 * the ordinary work-item blocking DAG.
 */
export function buildFactoryPipelineCanvasNode(
  factory: FactoryBlueprintCardState,
  existingNodes: readonly WorkbenchNode[],
  positionOverride?: { x: number; y: number },
): WorkbenchNode {
  const existing = existingNodes.find((n) => n.id === factory.nodeId);
  let position = positionOverride ?? existing?.position;
  if (!position) {
    const existingFactories = existingNodes.filter(isFactoryPipelineCanvasNode);
    const chief = existingNodes.find((n) => isChiefOfStaffNodeId(n.id));
    if (chief) {
      position = {
        x: chief.position.x + 480,
        y: chief.position.y + 40 + existingFactories.length * 460,
      };
    } else {
      position = {
        x: 540,
        y: 60 + existingFactories.length * 460,
      };
    }
  }

  const nowIso = new Date().toISOString();
  return {
    id: factory.nodeId,
    position: { ...position },
    width: existing?.width ?? 760,
    ...(existing?.height !== undefined ? { height: existing.height } : {}),
    data: {
      kind: 'thought',
      question: factory.spec.title,
      response: factory.latestRun?.brief?.headline
        ?? '独立工厂流水线区域框：默认草稿态（draft），需通过五问与三道刹车校验并按 Start slow 分级激活。',
      summary: factory.spec.title,
      topic: 'factory-pipeline',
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
      frameColor: 'indigo',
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
      factoryPipeline: factory,
    },
  };
}

export function upsertFactoryPipelineCanvasNode(
  nodes: readonly WorkbenchNode[],
  factory: FactoryBlueprintCardState,
  positionOverride?: { x: number; y: number },
): WorkbenchNode[] {
  const nextNode = buildFactoryPipelineCanvasNode(factory, nodes, positionOverride);
  const exists = nodes.some((n) => n.id === nextNode.id);
  if (exists) {
    return nodes.map((n) => (n.id === nextNode.id ? nextNode : n));
  }
  return [...nodes, nextNode];
}

/**
 * Connect a Factory Pipeline region frame to its source node (e.g., escalated `/loop-me` card
 * or workspace Chief of Staff) with a non-blocking `provenance` edge only.
 */
export function linkFactoryToSourceProvenanceEdge(
  edges: readonly WorkbenchEdge[],
  nodes: readonly WorkbenchNode[],
  factory: FactoryBlueprintCardState,
  sourceNodeId?: string | null,
): WorkbenchEdge[] {
  const explicitSource = sourceNodeId ? nodes.find((n) => n.id === sourceNodeId) : undefined;
  const wsChiefId = workspaceChiefNodeId(factory.workspaceId);
  const anchor = explicitSource
    ?? nodes.find((n) => n.id === wsChiefId)
    ?? nodes.find((n) => isChiefOfStaffNodeId(n.id));
  if (!anchor || anchor.id === factory.nodeId) return [...edges];

  const edgeId = `prov:${anchor.id}->${factory.nodeId}`;
  if (edges.some((e) => e.id === edgeId || (e.source === anchor.id && e.target === factory.nodeId))) {
    return [...edges];
  }

  return [
    ...edges,
    {
      id: edgeId,
      source: anchor.id,
      target: factory.nodeId,
      data: {
        edgeRole: 'provenance',
        isCrossLink: true,
        createdAt: new Date().toISOString(),
      },
    },
  ];
}
