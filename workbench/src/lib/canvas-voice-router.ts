/**
 * Canvas Mode Live Voice Intent Routing Client & Full 9-Command Guarded Executor
 * (ADR-0040 §2 / ADR-0027 / #312).
 *
 * Architectural invariants:
 *   1. ZERO external `useWorkbench.setState` calls (strictly preserves `MAX_EXTERNAL_SET_STATE_CALLS <= 2`).
 *   2. Every canvas write flows through `canWriteGraph` + `transactGraph(..., { recordHistory: true })`
 *      carrying captured async `(projectId, workspaceId, bindingEpoch)` expectations.
 *   3. Zero hallucinated `targetNodeId`: every routed decision is re-validated against the live
 *      compact canvas node catalog before entering the `1.2 s` countdown bar.
 *   4. Read-only (`readOnly`, `ungroupedReadOnly`, `projectRecovery`, `switchingProject`) blocks
 *      all write commands (including `navigate_or_cite` `cite` mode) with a clear notice, permitting
 *      only pure focus navigation (`navigate_or_cite` with `citeMode: 'focus'`).
 *   5. Strictly isolated from Runtime Host Approval answering (`approval` / `question` / `cua-app-access`).
 */
import {
  CANVAS_VOICE_ROUTE_PATH,
  CANVAS_VOICE_ROUTING_TIMEOUT_MS,
  computeSafeDefaultCanvasVoiceDecision,
  isHighImpactCanvasVoiceCommand,
  isReadOnlyCanvasVoiceCommand,
  normalizeCanvasVoiceCatalog,
  normalizeCanvasVoiceDecision,
  type CanvasVoiceCatalogEntry,
  type CanvasVoiceCommandKind,
  type CanvasVoiceRoutingDecision,
} from '../../../packages/workbench-protocols/src/canvas-voice-routing-contract.mjs';
import { hasPendingRuntimeHostApproval } from '../../../packages/workbench-protocols/src/voice-runtime-contract.mjs';
import {
  defaultWorkbench,
  type WorkbenchState,
  type WorkbenchStoreInstance,
} from '../store.ts';
import { savedCanvasView } from './canvas-composed-view.ts';
import {
  addBranchReference,
  addDraftCitedEntity,
  citeEntityToCanvasDraft,
  openBranchDraft,
  openThoughtDraft,
} from './canvas-draft-store.ts';
import {
  canWriteGraph,
  type GraphWriteExpectation,
} from './canvas-graph-transaction.ts';
import {
  cancelCanvasTask,
  cancelDshTurn,
  classifySourceStatus,
  getLiveSessionQaState,
  requestBranchSend,
  stopCanvasTurnForDeletion,
  submitInlineCanvasDraft,
  useCanvasExecutions,
  type CanvasExecutionView,
  type CanvasTurnDeps,
} from './canvas-turn/index.ts';
import {
  cuaActivityStore,
  type CuaPendingApprovalEntry,
} from './cua-activity-slice.ts';
import {
  nodeDisplayTitle,
  type WorkbenchEdge,
  type WorkbenchNode,
} from './model.ts';
import { buildPromotionDraftFromNode } from './phytory-writeback.ts';
import { resolveFastDecisionEngineConfig } from './pre-turn-routing.ts';
import { screenInkStore, type PendingScreenInkSnapshot, type ScreenInkStore } from './screen-ink-store.ts';
import { sessionTurnRegistry } from './session-turn-registry.ts';
import type { HostEnvironmentPort } from './host-environment-port.ts';
import type { WorkbenchLocale } from './settings.ts';
import type {
  VoiceCanvasApprovalCheck,
  VoiceOrchestrator,
  VoicePendingAction,
} from './voice-orchestrator-store.ts';

const DEFAULT_API_BASE = '/thoughtdag/api';

const NOTE_PREFIX_RE = /^(?:(?:请|帮我)?(?:新建|创建|记|加|写)(?:一条|一个|张)?便签|便签|note|add a note|create a note)\s*[:：，,\-\s]*/i;

export type CanvasVoiceRouteTier = 'fast_decision' | 'llm_fallback' | 'safe_default';
export type CanvasVoiceRouteDriver = 'decisions' | 'systemone' | 'llm' | 'fallback';

export interface CanvasVoiceActionPayload {
  readonly decision: CanvasVoiceRoutingDecision;
  readonly tier: CanvasVoiceRouteTier;
  readonly driver: CanvasVoiceRouteDriver;
  readonly reasonCode: string;
  readonly expect: GraphWriteExpectation;
  readonly resolvedSourceNodeId?: string | null;
}

export interface RouteCanvasVoiceResult {
  readonly decision: CanvasVoiceRoutingDecision;
  readonly tier: CanvasVoiceRouteTier;
  readonly driver: CanvasVoiceRouteDriver;
  readonly reasonCode: string;
  readonly catalog: readonly CanvasVoiceCatalogEntry[];
  readonly targetNode: CanvasVoiceCatalogEntry | null;
  readonly targetSemanticTitle: string | null;
  readonly pendingAction: VoicePendingAction;
}

export interface CanvasVoiceRouterDeps {
  store?: WorkbenchStoreInstance;
  host?: CanvasTurnDeps['host'];
  materials?: CanvasTurnDeps['materials'];
  executionJournal?: CanvasTurnDeps['executionJournal'];
  fetchImpl?: typeof fetch;
  apiBase?: string;
  timeoutMs?: number;
  resolveViewportAnchor?: () => { x: number; y: number } | undefined;
  stopTurn?: typeof stopCanvasTurnForDeletion;
  onInterruptNotice?: (sessionId: string | null) => void;
  approvalInspector?: () => VoiceCanvasApprovalCheck;
  inkStore?: ScreenInkStore;
  env?: HostEnvironmentPort;
}

export interface ExecuteCanvasVoiceActionResult {
  readonly ok: boolean;
  readonly command: CanvasVoiceCommandKind | string;
  readonly createdNodeId?: string | null;
  readonly targetNodeId?: string | null;
  readonly blockedReason?: string;
  readonly error?: string;
}

function isCanvasExecutionRunning(node: WorkbenchNode): boolean {
  if (node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') {
    return true;
  }
  const exec = node.data.canvasExecution;
  if (!exec || exec.endSeq !== undefined) return false;
  const terminal = new Set(['finished', 'partial', 'no_result', 'cancelled', 'exhausted', 'disposed']);
  if (terminal.has(exec.taskStatus?.status ?? '')) return false;
  return exec.observation === 'running'
    || (exec.delivery === 'accepted' && exec.observation === 'unobserved')
    || exec.delivery === 'preparing'
    || exec.delivery === 'submitting';
}

/**
 * Resolve the canonical human-readable Node Semantic Title for any canvas node.
 */
export function resolveCanvasNodeSemanticTitle(node: WorkbenchNode): string {
  if (node.data.workItemProjection?.item.title) {
    return node.data.workItemProjection.item.title.trim();
  }
  const semantic = nodeDisplayTitle(node.data);
  if (semantic) return semantic;
  const composed = savedCanvasView(node.data.canvasResearchView);
  const composedComponentTitle = composed?.declarations.at(-1)?.declaration.components
    .find((comp) => typeof comp.title === 'string' && comp.title.trim())?.title;
  if (typeof composedComponentTitle === 'string' && composedComponentTitle.trim()) {
    return composedComponentTitle.trim();
  }
  const fallback = (node.data.topic || node.data.question || node.data.linkTitle || node.data.summary || node.id)
    .split('\n')[0]
    .trim();
  return fallback || node.id;
}

/**
 * Trace a Composed View Node (`canvasResearchView !== undefined`) back to its underlying
 * non-archived source node (`ownerNodeId` or incoming provenance/thought edge source).
 */
export function resolveComposedViewSourceNodeId(
  nodeId: string,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): string | null {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const target = byId.get(nodeId);
  if (!target || target.data.archived || target.data.canvasResearchView === undefined) {
    return null;
  }
  const saved = savedCanvasView(target.data.canvasResearchView);
  const rawOwnerId = saved?.ownerNodeId
    ?? (target.data.canvasResearchView
      && typeof target.data.canvasResearchView === 'object'
      && typeof (target.data.canvasResearchView as { ownerNodeId?: unknown }).ownerNodeId === 'string'
      ? (target.data.canvasResearchView as { ownerNodeId: string }).ownerNodeId
      : null);
  if (rawOwnerId) {
    const owner = byId.get(rawOwnerId);
    if (owner && !owner.data.archived && owner.data.canvasResearchView === undefined) {
      return owner.id;
    }
  }
  for (const edge of edges) {
    if (edge.target !== nodeId) continue;
    const candidate = byId.get(edge.source);
    if (
      candidate
      && !candidate.data.archived
      && candidate.data.kind !== 'frame'
      && candidate.data.canvasResearchView === undefined
    ) {
      return candidate.id;
    }
  }
  return null;
}

/**
 * Build a compact semantic node catalog from the active canvas state.
 * Never dumps full node prose (titles & excerpts are strictly bounded by protocol contract).
 */
export function buildCanvasVoiceCatalog(
  state: Pick<WorkbenchState, 'nodes' | 'edges' | 'selectedIds' | 'selectedId' | 'focusRequest'>,
): readonly CanvasVoiceCatalogEntry[] {
  const selectedIds = state.selectedIds.length > 0
    ? state.selectedIds
    : (state.selectedId ? [state.selectedId] : []);
  const focusedNodeId = state.focusRequest?.id ?? state.selectedId ?? null;

  const rawEntries = state.nodes
    .filter((node) => !node.data.archived)
    .map((node) => {
      const isComposedView = node.data.canvasResearchView !== undefined;
      const isWorkItem = Boolean(node.data.workItemProjection);
      const kind = isComposedView
        ? 'composed_view'
        : (isWorkItem ? 'work_item' : node.data.kind);
      const sourceNodeId = isComposedView
        ? resolveComposedViewSourceNodeId(node.id, state.nodes, state.edges)
        : null;
      const excerpt = (node.data.summary || node.data.response || node.data.question || '')
        .slice(0, 200);
      return {
        nodeId: node.id,
        title: resolveCanvasNodeSemanticTitle(node),
        kind,
        excerpt,
        running: isCanvasExecutionRunning(node),
        selected: selectedIds.includes(node.id),
        focused: focusedNodeId === node.id,
        archived: node.data.archived,
        rejected: Boolean(node.data.rejectedExploration),
        isComposedView,
        ...(sourceNodeId ? { sourceNodeId } : {}),
      };
    });

  return normalizeCanvasVoiceCatalog(rawEntries, {
    selectedNodeIds: selectedIds,
    focusedNodeId,
  });
}

/**
 * Inspect pending Runtime Host Approvals across active canvas nodes & sessions.
 * Covers BOTH standard `approval`/`confirm` AND interactive `question`/`form` (including `cua-app-access`).
 */
export function inspectCanvasPendingApprovals(
  state: Pick<WorkbenchState, 'projectId' | 'nodes'>,
  overrides?: {
    executionViews?: Readonly<Record<string, CanvasExecutionView>>;
    cuaPendingApprovals?: readonly CuaPendingApprovalEntry[];
  },
): VoiceCanvasApprovalCheck {
  const projectId = state.projectId;
  const activeNodeIds = new Set(state.nodes.filter((n) => !n.data.archived).map((n) => n.id));
  const activeSessionIds = new Set(
    state.nodes
      .filter((n) => !n.data.archived)
      .flatMap((n) => [n.data.dshSessionId, n.data.canvasExecution?.sessionId, n.data.researchSessionId])
      .filter((sid): sid is string => typeof sid === 'string' && sid.trim() !== ''),
  );

  let count = 0;
  let includesCuaAppAccess = false;
  let firstSessionId: string | null = null;

  const executionViews = overrides?.executionViews ?? useCanvasExecutions.getState().views;
  for (const view of Object.values(executionViews)) {
    if (!view || view.orphaned) continue;
    if (projectId && view.execution.projectId !== projectId) continue;
    if (!activeNodeIds.has(view.execution.nodeId)) continue;
    const interaction = view.host?.interaction;
    if (!interaction?.answerable) continue;
    if (interaction.kind === 'approval' || interaction.kind === 'question') {
      count += 1;
      firstSessionId = firstSessionId ?? interaction.sessionId ?? view.execution.sessionId ?? null;
      if (
        interaction.toolName === 'cua-app-access'
        || (Array.isArray(interaction.questions)
          && interaction.questions.some((q) => q && q.id === 'cua-app-access'))
      ) {
        includesCuaAppAccess = true;
      }
    }
  }

  // Check live session QA questions/approvals on active canvas nodes (only when using live store state)
  if (!overrides?.executionViews) {
    for (const nodeId of activeNodeIds) {
      const qa = getLiveSessionQaState(nodeId, projectId ?? undefined);
      const interaction = qa?.interaction;
      if (interaction?.answerable && (interaction.kind === 'approval' || interaction.kind === 'question')) {
        count += 1;
        firstSessionId = firstSessionId ?? interaction.sessionId ?? qa?.sessionId ?? null;
        if (
          interaction.toolName === 'cua-app-access'
          || (Array.isArray(interaction.questions)
            && interaction.questions.some((q) => q && q.id === 'cua-app-access'))
        ) {
          includesCuaAppAccess = true;
        }
      }
    }
    for (const sid of activeSessionIds) {
      const snap = sessionTurnRegistry.getSessionSnapshot(sid);
      const check = hasPendingRuntimeHostApproval(snap.approvals);
      if (check.pending) {
        count += check.count;
        firstSessionId = firstSessionId ?? sid;
        if (check.includesCuaAppAccess) includesCuaAppAccess = true;
      }
    }
  }

  // Check CUA per-app pending approvals (`cua-app-access` / `cua-system-input` / `cua-approval`)
  const cuaPending = overrides?.cuaPendingApprovals ?? cuaActivityStore.getSnapshot().pendingApprovals;
  for (const pending of cuaPending) {
    if (!pending) continue;
    if (activeSessionIds.size > 0 && pending.sessionId && !activeSessionIds.has(pending.sessionId)) {
      continue;
    }
    count += 1;
    firstSessionId = firstSessionId ?? pending.sessionId ?? null;
    if (pending.approvalType === 'cua-app-access' || pending.toolName === 'cua-app-access') {
      includesCuaAppAccess = true;
    }
  }

  return Object.freeze({
    pending: count > 0,
    count,
    includesCuaAppAccess,
    sessionId: firstSessionId,
  });
}

export function formatCanvasVoiceActionLabel(
  decision: CanvasVoiceRoutingDecision,
  targetNode: CanvasVoiceCatalogEntry | null,
  locale: WorkbenchLocale = 'zh',
): string {
  const isEn = locale === 'en';
  switch (decision.command) {
    case 'followup_node':
      return isEn ? 'Follow up (Session Carry)' : '追问（会话延续）';
    case 'queue_followup':
      return isEn ? 'Queued Follow-up' : '排队追问';
    case 'interrupt_node':
      return isEn ? 'Interrupt & stop running node' : '打断并停止运行中节点';
    case 'create_thought':
      return isEn ? 'New Thought Node' : '新建独立思维节点';
    case 'create_note':
      return isEn ? 'New Note (no model turn)' : '新建便签（不触发对话）';
    case 'navigate_or_cite':
      return decision.citeMode === 'cite'
        ? (isEn ? 'Add Output Citation to draft' : '加入草稿输出引用')
        : (isEn ? 'Focus & navigate to node' : '聚焦定位到节点');
    case 'delete_node':
      return isEn ? 'Delete node' : '删除节点';
    case 'toggle_rejection': {
      const willRestore = decision.rejected === false || (decision.rejected === undefined && targetNode?.rejected === true);
      if (willRestore) {
        return isEn ? 'Restore branch' : '恢复此分支';
      }
      return isEn ? 'Exclude branch' : '排除此分支';
    }
    case 'promote_node':
      return isEn ? 'Convert to work item' : '转为工作项';
    default:
      return isEn ? 'Canvas voice action' : '画布语音操作';
  }
}

export function cleanVoiceNoteText(utterance: string, modelNoteText?: string): string {
  if (typeof modelNoteText === 'string' && modelNoteText.trim()) {
    return modelNoteText.trim();
  }
  const stripped = utterance.trim().replace(NOTE_PREFIX_RE, '').trim();
  return stripped || utterance.trim();
}

function makeTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (typeof AbortController !== 'function') {
    return { signal: externalSignal, cleanup: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('Canvas voice routing timed out', 'TimeoutError'));
  }, timeoutMs);
  (timer as { unref?: () => void }).unref?.();

  const onExternalAbort = () => {
    clearTimeout(timer);
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason);
      return { signal: controller.signal, cleanup: () => {} };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const cleanup = () => {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  };
  controller.signal.addEventListener('abort', cleanup, { once: true });
  return { signal: controller.signal, cleanup };
}

/**
 * Route a confirmed final Canvas Mode voice utterance through the host 3-tier fallback endpoint
 * (`POST /thoughtdag/api/voice/route-canvas`) with strict zero-hallucination validation and
 * client-side deterministic safe default fallback.
 */
export async function routeCanvasVoiceUtterance(
  input: {
    utterance: string;
    signal?: AbortSignal;
  },
  deps: CanvasVoiceRouterDeps = {},
): Promise<RouteCanvasVoiceResult> {
  const wb = deps.store ?? defaultWorkbench;
  const state = wb.store.getState();
  const locale = state.locale;
  const catalog = buildCanvasVoiceCatalog(state);
  const selectedIds = state.selectedIds.length > 0
    ? state.selectedIds
    : (state.selectedId ? [state.selectedId] : []);
  const focusedNodeId = state.focusRequest?.id ?? state.selectedId ?? null;
  const capturedExpect: GraphWriteExpectation = {
    projectId: state.projectId,
    workspaceId: state.phytoryWorkspaceId,
    bindingEpoch: state.bindingEpoch,
  };

  const fastDecisionConfig = resolveFastDecisionEngineConfig(state);
  const fetchFn = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  const apiBase = deps.apiBase ?? DEFAULT_API_BASE;
  const endpoint = `${apiBase}${CANVAS_VOICE_ROUTE_PATH.replace(/^\/api/, '')}`;
  const timeoutMs = deps.timeoutMs ?? (CANVAS_VOICE_ROUTING_TIMEOUT_MS + 800);

  let decision: CanvasVoiceRoutingDecision | null = null;
  let tier: CanvasVoiceRouteTier = 'safe_default';
  let driver: CanvasVoiceRouteDriver = 'fallback';
  let reasonCode = 'host_unavailable';

  if (typeof fetchFn === 'function') {
    const { signal, cleanup } = makeTimeoutSignal(timeoutMs, input.signal);
    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          utterance: input.utterance,
          catalog,
          selectedNodeIds: selectedIds,
          focusedNodeId,
          strategy: fastDecisionConfig.strategy,
          ...(fastDecisionConfig.decisionModel ? { decisionModel: fastDecisionConfig.decisionModel } : {}),
          ...(fastDecisionConfig.customEndpoint ? { customEndpoint: fastDecisionConfig.customEndpoint } : {}),
          ...(fastDecisionConfig.fallbackModelOverride
            ? { fallbackModelOverride: fastDecisionConfig.fallbackModelOverride }
            : {}),
        }),
        ...(signal ? { signal } : {}),
      });
      if (response.ok) {
        const body = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (body && body.ok === true && body.decision) {
          const validated = normalizeCanvasVoiceDecision(body.decision, catalog);
          if (validated) {
            decision = validated;
            tier = body.tier === 'fast_decision' || body.tier === 'llm_fallback'
              ? body.tier
              : 'safe_default';
            driver = body.driver === 'decisions' || body.driver === 'systemone' || body.driver === 'llm'
              ? body.driver
              : 'fallback';
            reasonCode = typeof body.reasonCode === 'string' && body.reasonCode.trim()
              ? body.reasonCode.trim()
              : 'ok';
          } else {
            reasonCode = 'hallucinated_target_node_id';
          }
        } else {
          reasonCode = 'invalid_payload';
        }
      } else {
        reasonCode = `host_http_${response.status}`;
      }
    } catch {
      reasonCode = 'host_unreachable';
    } finally {
      cleanup();
    }
  }

  if (!decision) {
    decision = computeSafeDefaultCanvasVoiceDecision(catalog, input.utterance, {
      selectedNodeIds: selectedIds,
      focusedNodeId,
    });
    tier = 'safe_default';
    driver = 'fallback';
  }

  const targetNode = decision.targetNodeId
    ? (catalog.find((entry) => entry.nodeId === decision!.targetNodeId) ?? null)
    : null;
  const targetSemanticTitle = targetNode?.title ?? null;
  const label = formatCanvasVoiceActionLabel(decision, targetNode, locale);
  const payload: CanvasVoiceActionPayload = Object.freeze({
    decision,
    tier,
    driver,
    reasonCode,
    expect: capturedExpect,
    ...(targetNode?.sourceNodeId ? { resolvedSourceNodeId: targetNode.sourceNodeId } : {}),
  });

  const pendingAction: VoicePendingAction = Object.freeze({
    id: `canvas-va-${Date.now().toString(36)}`,
    kind: decision.command,
    label,
    targetLabel: targetSemanticTitle,
    targetNodeId: decision.targetNodeId,
    sessionId: null,
    workspaceId: state.phytoryWorkspaceId,
    text: input.utterance,
    mode: 'canvas',
    highImpact: isHighImpactCanvasVoiceCommand(decision.command),
    payload: payload as unknown as Readonly<Record<string, unknown>>,
  });

  return {
    decision,
    tier,
    driver,
    reasonCode,
    catalog,
    targetNode,
    targetSemanticTitle,
    pendingAction,
  };
}

function readActionPayload(action: VoicePendingAction): {
  decision: CanvasVoiceRoutingDecision;
  expect?: GraphWriteExpectation;
} {
  const rawPayload = action.payload as Partial<CanvasVoiceActionPayload> | undefined;
  const rawDecision = rawPayload?.decision;
  const command = (rawDecision?.command ?? action.kind) as CanvasVoiceCommandKind;
  const targetNodeId = action.targetNodeId !== undefined
    ? action.targetNodeId
    : (rawDecision?.targetNodeId ?? null);
  const decision: CanvasVoiceRoutingDecision = {
    command,
    targetNodeId,
    highImpact: isHighImpactCanvasVoiceCommand(command),
    reasonCode: rawDecision?.reasonCode ?? 'ok',
    ...(rawDecision?.citeMode ? { citeMode: rawDecision.citeMode } : {}),
    ...(rawDecision?.promotionTargetKind ? { promotionTargetKind: rawDecision.promotionTargetKind } : {}),
    ...(rawDecision?.noteText ? { noteText: rawDecision.noteText } : {}),
    ...(rawDecision?.rejectionReason ? { rejectionReason: rawDecision.rejectionReason } : {}),
    ...(rawDecision?.rejected !== undefined ? { rejected: rawDecision.rejected } : {}),
  };
  return {
    decision,
    expect: rawPayload?.expect,
  };
}

function findReusableSelectedUnsentDraft(state: WorkbenchState): WorkbenchNode | null {
  const candidateId = state.selectedId ?? state.selectedIds[0] ?? null;
  if (!candidateId) return null;
  const node = state.nodes.find((item) => item.id === candidateId);
  if (
    !node
    || node.data.archived
    || !node.data.questionDraft
    || node.data.canvasExecution
    || node.data.researchDelivery
    || node.data.dshTurnState === 'running'
    || node.data.dshTurnState === 'waiting'
  ) {
    return null;
  }
  return node;
}

/**
 * Execute any of the 9 validated Canvas Mode voice commands through `canWriteGraph` and
 * `transactGraph` (undoable via `Cmd+Z` / `Ctrl+Z`, with async cross-canvas expectation checks).
 */
export async function executeCanvasVoiceAction(
  action: VoicePendingAction,
  deps: CanvasVoiceRouterDeps = {},
): Promise<ExecuteCanvasVoiceActionResult> {
  const wb = deps.store ?? defaultWorkbench;
  const state = wb.store.getState();
  const isEn = state.locale === 'en';
  const { decision, expect } = readActionPayload(action);
  const command = decision.command;

  // Read-only navigation (`navigate_or_cite` with `citeMode: 'focus'`) is permitted even on
  // read-only, ungrouped, or recovery canvases (with zero graph mutations).
  if (isReadOnlyCanvasVoiceCommand(decision)) {
    const target = decision.targetNodeId
      ? state.nodes.find((node) => node.id === decision.targetNodeId && !node.data.archived)
      : null;
    if (!target) {
      const msg = isEn ? 'Target canvas node no longer exists.' : '目标画布节点已不存在。';
      state.notify('info', msg);
      return { ok: false, command, error: msg };
    }
    state.focusNode(target.id);
    return { ok: true, command, targetNodeId: target.id };
  }

  // All write commands MUST pass `canWriteGraph` + captured async expectation `(projectId, workspaceId, bindingEpoch)`
  const writeGuard = canWriteGraph(state, 'graph-edit', {
    requireProject: true,
    expect,
    ...(decision.targetNodeId && command !== 'delete_node' ? { targetNodeIds: [decision.targetNodeId] } : {}),
  });
  if (!writeGuard.ok) {
    state.notify('info', writeGuard.message);
    return {
      ok: false,
      command,
      blockedReason: writeGuard.reason,
      error: writeGuard.message,
    };
  }

  const turnDeps: Partial<CanvasTurnDeps> = {
    store: wb,
    ...(deps.host ? { host: deps.host } : {}),
    ...(deps.materials ? { materials: deps.materials } : {}),
    ...(deps.executionJournal ? { executionJournal: deps.executionJournal } : {}),
  };
  const activeInkStore = deps.inkStore ?? screenInkStore;
  let consumedInkSnapshots: readonly PendingScreenInkSnapshot[] = [];
  const consumeInkForVoiceTurn = (): readonly PendingScreenInkSnapshot[] => {
    consumedInkSnapshots = activeInkStore.consumePendingSnapshots();
    return consumedInkSnapshots;
  };
  const finalizeConsumedInk = () => {
    if (consumedInkSnapshots.length > 0) {
      consumedInkSnapshots = [];
      void activeInkStore.clearOverlay('voice-submitted', deps.env);
    }
  };

  try {
    // 1 & 2. `followup_node` & `queue_followup`
    if (command === 'followup_node' || command === 'queue_followup') {
      const target = decision.targetNodeId
        ? state.nodes.find((node) => node.id === decision.targetNodeId && !node.data.archived)
        : null;
      if (!target) {
        return { ok: false, command, error: isEn ? 'Target node not found.' : '未找到目标节点。' };
      }

      const pendingInk = consumeInkForVoiceTurn();
      const inkOpts = pendingInk.length > 0 ? { screenInkAttachments: pendingInk } : {};

      // Trace Composed View Node back to its underlying source node
      let effectiveSourceId = target.id;
      if (target.data.canvasResearchView !== undefined) {
        const traced = resolveComposedViewSourceNodeId(target.id, state.nodes, state.edges);
        if (traced) {
          effectiveSourceId = traced;
        } else {
          // Standalone Composed View without an underlying Thought Node -> create Thought Node + provenance edge
          const draftId = openThoughtDraft({
            initialText: action.text,
            position: deps.resolveViewportAnchor?.(),
            store: wb,
          });
          wb.store.getState().addProvenanceEdge(target.id, draftId);
          await submitInlineCanvasDraft(draftId, { text: action.text, ...inkOpts, ...turnDeps });
          finalizeConsumedInk();
          return { ok: true, command, createdNodeId: draftId, targetNodeId: target.id };
        }
      }

      const sourceRunning = classifySourceStatus(effectiveSourceId, state.nodes) === 'waiting'
        || command === 'queue_followup';

      const draftId = openBranchDraft(effectiveSourceId, {
        initialGoal: action.text,
        contextPassMode: 'session-carry',
        store: wb,
      });

      if (sourceRunning) {
        await requestBranchSend(draftId, {
          dispatchMode: 'dsh',
          ...inkOpts,
          ...turnDeps,
        });
      } else {
        await submitInlineCanvasDraft(draftId, {
          text: action.text,
          ...inkOpts,
          ...turnDeps,
        });
      }
      finalizeConsumedInk();
      return { ok: true, command, createdNodeId: draftId, targetNodeId: effectiveSourceId };
    }

    // 3. `interrupt_node` (Stage 2 confirmed interrupt + explicit external-no-rollback notice)
    if (command === 'interrupt_node') {
      const target = decision.targetNodeId
        ? state.nodes.find((node) => node.id === decision.targetNodeId && !node.data.archived)
        : null;
      if (!target) {
        return { ok: false, command, error: isEn ? 'Target node not found.' : '未找到需要中止的目标节点。' };
      }
      const targetTitle = resolveCanvasNodeSemanticTitle(target);
      const isDshRunning = target.data.dshTurnState === 'running' || target.data.dshTurnState === 'waiting';
      const hasStructuredExec = Boolean(target.data.canvasExecution && state.projectId);
      let cancelRes: { ok: boolean; error?: string } = { ok: false, error: isEn ? 'Target node is not running.' : '目标节点当前未在运行中。' };

      if (isDshRunning) {
        cancelRes = await cancelDshTurn(target.id, turnDeps);
      } else if (hasStructuredExec && state.projectId) {
        await cancelCanvasTask(state.projectId, target.id, turnDeps);
        cancelRes = { ok: true };
      }
      if (!cancelRes.ok) {
        const msg = cancelRes.error ?? (isEn ? 'Failed to interrupt node turn.' : '中止运行中节点失败。');
        wb.store.getState().notify('error', msg);
        return { ok: false, command, targetNodeId: target.id, error: msg };
      }

      deps.onInterruptNotice?.(target.data.dshSessionId ?? target.data.canvasExecution?.sessionId ?? null);
      wb.store.getState().notify(
        'info',
        isEn
          ? `Interrupted "${targetTitle}". Already-dispatched external actions cannot roll back automatically.`
          : `已中断节点「${targetTitle}」的当前回合；已派发的外部动作无法自动回滚。`,
      );
      return { ok: true, command, targetNodeId: target.id };
    }

    // 4. `create_thought`
    if (command === 'create_thought') {
      const pendingInk = consumeInkForVoiceTurn();
      const inkOpts = pendingInk.length > 0 ? { screenInkAttachments: pendingInk } : {};
      const position = deps.resolveViewportAnchor?.();
      const draftId = openThoughtDraft({
        initialText: action.text,
        ...(position ? { position } : {}),
        store: wb,
      });
      await submitInlineCanvasDraft(draftId, {
        text: action.text,
        ...inkOpts,
        ...turnDeps,
      });
      finalizeConsumedInk();
      return { ok: true, command, createdNodeId: draftId, targetNodeId: null };
    }

    // 5. `create_note` (zero model turn, undoable via `transactGraph`)
    if (command === 'create_note') {
      const noteText = cleanVoiceNoteText(action.text, decision.noteText);
      const noteId = wb.store.getState().createNoteNode(noteText, {
        nearNodeId: decision.targetNodeId,
        position: decision.targetNodeId ? undefined : deps.resolveViewportAnchor?.(),
        expect,
      });
      if (!noteId) {
        return { ok: false, command, error: isEn ? 'Could not create note.' : '未能创建便签。' };
      }
      return { ok: true, command, createdNodeId: noteId, targetNodeId: decision.targetNodeId };
    }

    // 6. `navigate_or_cite` with `citeMode === 'cite'` (Output Citation -> Citation Items)
    if (command === 'navigate_or_cite') {
      const target = decision.targetNodeId
        ? state.nodes.find((node) => node.id === decision.targetNodeId && !node.data.archived)
        : null;
      if (!target) {
        return { ok: false, command, error: isEn ? 'Target node not found.' : '未找到可引用的目标节点。' };
      }
      const targetTitle = resolveCanvasNodeSemanticTitle(target);
      const entity = {
        key: 'output-citation',
        label: targetTitle,
        value: target.id,
        sourceNodeId: target.id,
      };
      const existingDraft = findReusableSelectedUnsentDraft(state);
      if (existingDraft && existingDraft.id !== target.id) {
        if (target.data.canvasResearchView === undefined) {
          addBranchReference(existingDraft.id, target.id, { store: wb });
        }
        addDraftCitedEntity(existingDraft.id, entity, {
          selectDraft: true,
          focusDraftInput: true,
          store: wb,
        });
        return { ok: true, command, createdNodeId: existingDraft.id, targetNodeId: target.id };
      }

      if (target.data.canvasResearchView !== undefined) {
        const cited = citeEntityToCanvasDraft(target.id, entity, {
          selectDraft: true,
          store: wb,
        });
        return { ok: true, command, createdNodeId: cited.draftId, targetNodeId: target.id };
      }

      const draftId = openBranchDraft(target.id, {
        initialGoal: '',
        researchMode: 'thought',
        contextPassMode: 'output-citation',
        citedEntities: [entity],
        selectDraft: true,
        store: wb,
      });
      return { ok: true, command, createdNodeId: draftId, targetNodeId: target.id };
    }

    // 7. `delete_node` (replaces modal Boundary Confirmation via 1.2s countdown; stops running turn first; undoable)
    if (command === 'delete_node') {
      if (!decision.targetNodeId) {
        return { ok: false, command, error: isEn ? 'Target node not specified.' : '未指定待删除节点。' };
      }
      const delRes = await wb.store.getState().deleteNodesFromVoice([decision.targetNodeId], {
        expect,
        ...(deps.stopTurn ? { stopTurn: deps.stopTurn } : {}),
      });
      return {
        ok: delRes.ok,
        command,
        targetNodeId: decision.targetNodeId,
        ...(delRes.error ? { error: delRes.error } : {}),
      };
    }

    // 8. `toggle_rejection` (Rejected Exploration 「排除此分支 / 恢复此分支」 + Premise Drift + undoable)
    if (command === 'toggle_rejection') {
      const target = decision.targetNodeId
        ? state.nodes.find((node) => node.id === decision.targetNodeId && !node.data.archived)
        : null;
      if (!target || target.data.kind !== 'thought' || target.data.workItemProjection || target.data.canvasResearchView !== undefined) {
        const msg = isEn
          ? 'Only Thought Nodes can be marked as Rejected Exploration.'
          : '仅思维节点支持切换「排除此分支 / 恢复此分支」。';
        state.notify('info', msg);
        return { ok: false, command, error: msg };
      }
      const wasRejected = Boolean(target.data.rejectedExploration);
      const nextRejected = decision.rejected !== undefined ? decision.rejected : !wasRejected;
      const changed = wb.store.getState().setNodeRejectedExploration(
        target.id,
        nextRejected,
        decision.rejectionReason,
      );
      if (!changed) {
        return { ok: false, command, targetNodeId: target.id, error: isEn ? 'No branch state change.' : '未产生状态变更。' };
      }
      wb.store.getState().notify(
        'info',
        nextRejected
          ? (isEn ? 'Branch excluded (Cmd+Z to undo)' : '已排除此分支（可 ⌘Z 撤销）')
          : (isEn ? 'Branch restored' : '已恢复此分支'),
        { undoable: nextRejected },
      );
      return { ok: true, command, targetNodeId: target.id };
    }

    // 9. `promote_node` (Explicit Promotion 「转为工作项」 — non-destructive + provenance edge)
    if (command === 'promote_node') {
      const target = decision.targetNodeId
        ? state.nodes.find((node) => node.id === decision.targetNodeId && !node.data.archived)
        : null;
      if (!target || target.data.workItemProjection) {
        const msg = isEn ? 'Target node cannot be promoted.' : '目标节点不支持「转为工作项」。';
        state.notify('info', msg);
        return { ok: false, command, error: msg };
      }
      const draft = buildPromotionDraftFromNode(target);
      const semanticTitle = resolveCanvasNodeSemanticTitle(target);
      const targetKind = decision.promotionTargetKind ?? 'triage';
      const firstEffort = state.phytorySnapshot?.workItems.find((item) => item.kind === 'effort');
      const effectiveKind = (targetKind === 'decision' || targetKind === 'fog') && !firstEffort
        ? 'triage'
        : targetKind;

      const promoted = await wb.store.getState().promoteThoughtNode({
        sourceNodeId: target.id,
        targetKind: effectiveKind,
        title: semanticTitle || draft.title,
        body: draft.body || target.data.question || semanticTitle,
        ...(firstEffort && (effectiveKind === 'decision' || effectiveKind === 'fog')
          ? { targetEffortSlug: firstEffort.slug, targetEffortId: firstEffort.id }
          : {}),
      });
      return {
        ok: promoted.ok,
        command,
        createdNodeId: promoted.targetNodeId ?? null,
        targetNodeId: target.id,
        ...(promoted.error ? { error: promoted.error } : {}),
      };
    }

    return { ok: false, command, error: isEn ? 'Unsupported canvas voice command.' : '不支持的画布语音命令。' };
  } catch (error) {
    if (consumedInkSnapshots.length > 0) {
      activeInkStore.restorePendingSnapshots(consumedInkSnapshots);
      consumedInkSnapshots = [];
    }
    const message = error instanceof Error ? error.message : String(error);
    wb.store.getState().notify('error', message);
    return { ok: false, command, error: message };
  }
}

/**
 * Shared Canvas Mode 1.2 s countdown target override helper used by both
 * `CanvasRoute` (InlineVoiceBar) and `floatingSubtitleBridge` (Floating Subtitle Bar).
 */
export function overrideCanvasVoiceCountdownTarget(
  orchestrator: VoiceOrchestrator,
  wb: WorkbenchStoreInstance,
  nextNodeId: string,
): boolean {
  const live = wb.store.getState();
  const catalog = buildCanvasVoiceCatalog(live);
  const nextNode = catalog.find((item) => item.nodeId === nextNodeId);
  const current = orchestrator.getSnapshot().countdownAction;
  if (!nextNode || !current) return false;
  const currentPayload = (current.payload ?? {}) as { decision?: Record<string, unknown>; expect?: unknown };
  const prevCommand = typeof currentPayload.decision?.command === 'string'
    ? currentPayload.decision.command
    : current.kind;
  const effectiveCommand = (prevCommand === 'create_thought'
    ? (nextNode.running ? 'queue_followup' : 'followup_node')
    : (prevCommand === 'followup_node' && nextNode.running ? 'queue_followup' : prevCommand)) as CanvasVoiceCommandKind;
  const nextDecision: CanvasVoiceRoutingDecision = {
    ...(currentPayload.decision as Partial<CanvasVoiceRoutingDecision> | undefined),
    command: effectiveCommand,
    targetNodeId: nextNode.nodeId,
    highImpact: isHighImpactCanvasVoiceCommand(effectiveCommand),
    reasonCode: 'user_override_target',
  };
  orchestrator.overrideCountdownAction({
    kind: effectiveCommand,
    label: formatCanvasVoiceActionLabel(nextDecision, nextNode, live.locale),
    targetLabel: nextNode.title,
    targetNodeId: nextNode.nodeId,
    highImpact: nextDecision.highImpact,
    payload: {
      ...currentPayload,
      decision: nextDecision,
    },
  });
  return true;
}

export function overrideCanvasVoiceCountdownToThought(
  orchestrator: VoiceOrchestrator,
  wb: WorkbenchStoreInstance,
): boolean {
  const live = wb.store.getState();
  const current = orchestrator.getSnapshot().countdownAction;
  if (!current) return false;
  const currentPayload = (current.payload ?? {}) as { expect?: unknown };
  const nextDecision: CanvasVoiceRoutingDecision = {
    command: 'create_thought',
    targetNodeId: null,
    highImpact: false,
    reasonCode: 'user_override_create_thought',
  };
  orchestrator.overrideCountdownAction({
    kind: 'create_thought',
    label: formatCanvasVoiceActionLabel(nextDecision, null, live.locale),
    targetLabel: null,
    targetNodeId: null,
    highImpact: false,
    payload: {
      ...currentPayload,
      decision: nextDecision,
    },
  });
  return true;
}

export function overrideCanvasVoiceCountdownToNote(
  orchestrator: VoiceOrchestrator,
  wb: WorkbenchStoreInstance,
): boolean {
  const live = wb.store.getState();
  const current = orchestrator.getSnapshot().countdownAction;
  if (!current) return false;
  const currentPayload = (current.payload ?? {}) as { expect?: unknown };
  const nextDecision: CanvasVoiceRoutingDecision = {
    command: 'create_note',
    targetNodeId: current.targetNodeId ?? null,
    highImpact: false,
    reasonCode: 'user_override_create_note',
  };
  orchestrator.overrideCountdownAction({
    kind: 'create_note',
    label: formatCanvasVoiceActionLabel(nextDecision, null, live.locale),
    targetLabel: current.targetLabel,
    targetNodeId: current.targetNodeId ?? null,
    highImpact: false,
    payload: {
      ...currentPayload,
      decision: nextDecision,
    },
  });
  return true;
}

/**
 * Bind Canvas Mode routing, guarded execution, Runtime Host Approval isolation, and
 * Stage 1 soft-pause running inspection onto a `VoiceOrchestrator` instance.
 */
export function bindCanvasVoiceToOrchestrator(
  orchestrator: VoiceOrchestrator,
  deps: CanvasVoiceRouterDeps = {},
): () => void {
  const wb = deps.store ?? defaultWorkbench;
  orchestrator.setCanvasHooks({
    router: async ({ text }) => {
      const routed = await routeCanvasVoiceUtterance({ utterance: text }, deps);
      return {
        kind: routed.pendingAction.kind,
        label: routed.pendingAction.label,
        targetLabel: routed.pendingAction.targetLabel,
        targetNodeId: routed.pendingAction.targetNodeId,
        highImpact: routed.pendingAction.highImpact,
        payload: routed.pendingAction.payload,
      };
    },
    executor: async (action) => {
      await executeCanvasVoiceAction(action, {
        ...deps,
        onInterruptNotice: (sid) => {
          orchestrator.recordInterruptNotice(sid);
          deps.onInterruptNotice?.(sid);
        },
      });
    },
    approvalInspector: deps.approvalInspector ?? (() => inspectCanvasPendingApprovals(wb.store.getState())),
    hasRunningTurn: () => wb.store.getState().nodes.some((node) => !node.data.archived && isCanvasExecutionRunning(node)),
  });

  return () => {
    orchestrator.setCanvasHooks({
      router: null,
      executor: null,
      approvalInspector: null,
      hasRunningTurn: null,
    });
  };
}
