// ADR 0035: Native dsh session routing & single-card Q+A turn execution.
// Canvas nodes can select any dsh host preset (with domain scientific presets
// registered via domain-extensions). Same-mode mainline follow-ups continue
// the parent dsh session; branches fork natively; mode switches or fan-in
// merges create a fresh session with explicit wired context.

import { useWorkbench, updateCanvasProject } from '../store.ts';
import type { ContextPassMode, WorkbenchEdge, WorkbenchNode } from './model.ts';
import { isCompletedThoughtNode, resolveEdgeContextPassMode } from './model.ts';
import { isCarryableThoughtNode } from './draft-wire-sync.ts';
import { openComparativeReplayDraft } from './comparative-replay.ts';
import { compileExecutionContext } from './execution-context.ts';
import { markUsedReferenceEdges } from './materials/context-summary.ts';
import { prepareResearchSubmission, type ResearchSubmissionSnapshot } from './research-submission.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { resolveArtifactWorkspaceId } from './materials/mount-workspace-artifact.ts';
import { readCanvasExecutionLog } from './canvas-execution.ts';
import { observeExecution } from './execution-observation.ts';
import {
  createSessionLogDecoder,
  evidenceForTurn,
  identityForTurn,
  parseSessionJsonl,
  type ParsedSession,
  type SessionActivitySummary,
  type SessionTurn,
} from './session-turns.ts';
import { extractAnalysisChartsFromTurn } from './figures/analysis-chart.ts';
import {
  detectChartExtractionIntent,
  projectAnswerChartsToGraph,
} from './figures/chart-node-projection.ts';
import { extractAcademicCardsFromTurn, mergeAcademicArtifacts } from './academic/contracts.ts';
import { compareRevisionInvariance } from './academic/revision-invariance.ts';
import { toCanvasModelId } from './dsh-model-id.ts';
import { classifyModelError, recordModelOutcome } from './dsh-model-health.ts';
import {
  listModels,
  readSessionEventsSince,
  type CanvasHostObserver,
  type CanvasHostSnapshot,
  type DshPresetOption,
  type HostModel,
  type HostModelCatalog,
} from './host-bridge.ts';
import {
  localizePresetLabel,
  localizePresetOption,
  localizeReasoningEffortLabel,
} from './execution-channel.ts';
import type { WorkbenchLocale } from './settings.ts';
import { getDomainApiBase, getDomainPresets, isScientificPreset } from './domain-extensions.ts';
import { extractPhytoryRouteCardsFromToolCalls } from '../../../packages/workbench-protocols/src/phytory-route-contract.mjs';
import { extractDomainReceiptsFromLog, mergeDomainReceipts } from './domain-model-session.ts';
import { extractSessionQaRounds, type SessionQaRound } from './session-qa-rounds.ts';
import type { ResearchQuestionAnswer, ResearchQuestionReply } from './canvas-question.ts';
import { estimateSessionTokensFromLog } from './smart-zone.ts';
import { extractToolReadReceiptFromLog } from './tool-read-receipt.ts';
import { buildTurnProvenanceSnapshot, type DispatchableTurnStrategy } from './turn-provenance.ts';
import { appendShortCodeLegendToPrompt } from './inline-citations.ts';

export const DEFAULT_DSH_PRESET = 'standard';

export const FALLBACK_DSH_PRESETS: ReadonlyArray<DshPresetOption> = [
  {
    id: 'standard',
    name: '标准模式',
    description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
    isDefault: true,
  },
];

export function getFallbackDshPresets(locale: WorkbenchLocale = 'zh'): DshPresetOption[] {
  const seen = new Set<string>();
  const merged: DshPresetOption[] = [];
  for (const preset of [...FALLBACK_DSH_PRESETS, ...getDomainPresets()]) {
    if (seen.has(preset.id)) continue;
    seen.add(preset.id);
    merged.push(localizePresetOption(preset, locale));
  }
  return merged;
}

export { isScientificPreset };

export type SessionCarryBlockReasonCode =
  | 'preset-mismatch'
  | 'parent-session-missing'
  | 'parent-session-unreadable'
  | 'fork-failed';

export interface SessionCarryBlockedInfo {
  reasonCode: SessionCarryBlockReasonCode;
  reason: string;
  carryParentId: string;
  canFallbackToOutputCitation: true;
}

export class SessionCarryBlockedError extends Error {
  readonly code = 'SESSION_CARRY_BLOCKED' as const;
  readonly info: SessionCarryBlockedInfo;

  constructor(info: SessionCarryBlockedInfo) {
    super(info.reason);
    this.name = 'SessionCarryBlockedError';
    this.info = info;
  }
}

const carryBlockByNode = new Map<string, SessionCarryBlockedInfo>();
const carryBlockListeners = new Set<() => void>();

function emitCarryBlockChange(): void {
  for (const listener of carryBlockListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function setSessionCarryBlock(nodeId: string, info: SessionCarryBlockedInfo): void {
  carryBlockByNode.set(nodeId, info);
  emitCarryBlockChange();
}

export function clearSessionCarryBlock(nodeId: string): void {
  if (!carryBlockByNode.has(nodeId)) return;
  carryBlockByNode.delete(nodeId);
  emitCarryBlockChange();
}

export function getSessionCarryBlock(nodeId: string): SessionCarryBlockedInfo | null {
  return carryBlockByNode.get(nodeId) ?? null;
}

export function subscribeSessionCarryBlock(listener: () => void): () => void {
  carryBlockListeners.add(listener);
  return () => { carryBlockListeners.delete(listener); };
}

export type TurnSessionStrategy =
  | {
      kind: 'continue';
      sessionId: string;
      preset: string;
      carryParentId: string;
      compileContext: false;
      extraSourceIds: string[];
    }
  | {
      kind: 'fork';
      parentSessionId: string;
      atSeq?: number;
      preset: string;
      carryParentId: string;
      compileContext: false;
      extraSourceIds: string[];
    }
  | {
      kind: 'create';
      preset: string;
      compileContext: boolean;
      passMode: 'output-citation' | 'root';
    }
  | {
      kind: 'blocked';
      preset: string;
      compileContext: false;
      reasonCode: SessionCarryBlockReasonCode;
      reason: string;
      carryParentId: string;
      canFallbackToOutputCitation: true;
    };

function isThoughtContextEdge(edge: WorkbenchEdge): boolean {
  return edge.data.isWatch !== true
    && edge.data.isEvidenceLineage !== true
    && edge.data.isRelationOverlay !== true
    && edge.data.edgeRole !== 'dependency'
    && edge.data.edgeRole !== 'provenance';
}

/**
 * Pure explicit dual-track routing law (ADR-0012 §1):
 * - Root node (no sources) -> `create` (`passMode: 'root'`, `compileContext: false`).
 * - Explicit `output-citation` draft, multi-source peer fan-in, cross-branch wire, or content/excerpt parent ->
 *   `create` (`passMode: 'output-citation'`, `compileContext: true`) using strict single-node Output Citation.
 * - Single carry-eligible thought parent in `session-carry` mode:
 *   - Additional attached Reference Sources or cross-node Output Citations are kept in `extraSourceIds`
 *     and injected incrementally instead of silently dropping parent session history!
 *   - Missing parent host session or incompatible preset switch -> `blocked` (never silently degrades to `create`).
 *   - Sibling occupation counts ONLY siblings that actually carried the parent session (never `output-citation` siblings).
 *   - First child -> `continue`; subsequent siblings or `forceFork` -> native `fork`.
 */
export function resolveTurnSessionStrategy(input: {
  nodeId: string;
  targetPreset: string;
  sourceNodeIds: string[];
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  forceFork?: boolean;
  branchParentNodeId?: string;
  contextPassMode?: ContextPassMode;
}): TurnSessionStrategy {
  const { nodeId, targetPreset, sourceNodeIds, nodes, edges, forceFork } = input;
  const preset = targetPreset.trim() || DEFAULT_DSH_PRESET;
  const uniqueSources = [...new Set(sourceNodeIds)].filter(id => id !== nodeId);
  if (uniqueSources.length === 0) {
    return { kind: 'create', preset, compileContext: false, passMode: 'root' };
  }

  const targetNode = nodes.find(node => node.id === nodeId);
  const draft = targetNode?.data.questionDraft;
  const draftPassMode = input.contextPassMode ?? draft?.contextPassMode;
  const branchParentId = input.branchParentNodeId ?? draft?.branchParentNodeId;

  if (draftPassMode === 'output-citation') {
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  }

  const incomingContextEdges = edges.filter(edge => edge.target === nodeId && isThoughtContextEdge(edge));
  const explicitCarryEdges = incomingContextEdges.filter(
    edge => edge.data.contextPassMode === 'session-carry' && uniqueSources.includes(edge.source),
  );

  let carryParentId: string | undefined;
  if (explicitCarryEdges.length === 1) {
    carryParentId = explicitCarryEdges[0].source;
  } else if (explicitCarryEdges.length > 1) {
    // Cannot natively carry multiple sessions simultaneously -> Output Citation fan-in.
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  } else if (branchParentId && uniqueSources.includes(branchParentId)) {
    const parentEdge = incomingContextEdges.find(edge => edge.source === branchParentId);
    if (parentEdge?.data.contextPassMode === 'output-citation' || parentEdge?.data.isCrossLink === true) {
      return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
    }
    carryParentId = branchParentId;
  } else if (uniqueSources.length === 1) {
    const soleSource = uniqueSources[0];
    const soleEdge = incomingContextEdges.find(edge => edge.source === soleSource);
    const resolvedSoleMode = soleEdge
      ? resolveEdgeContextPassMode(soleEdge, nodes, edges)
      : 'session-carry';
    if (resolvedSoleMode === 'output-citation') {
      return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
    }
    carryParentId = soleSource;
  } else {
    // Multi-source peer fan-in (no single carry parent) -> Output Citation.
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  }

  const parent = nodes.find(node => node.id === carryParentId);
  if (!isCarryableThoughtNode(parent)) {
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  }

  const parentSessionId = parent.data.dshSessionId
    ?? parent.data.canvasExecution?.sessionId
    ?? parent.data.importSessionId
    ?? parent.data.researchSessionId;
  if (!parentSessionId) {
    return {
      kind: 'blocked',
      preset,
      compileContext: false,
      reasonCode: 'parent-session-missing',
      reason: '父节点缺少可延续的宿主会话，无法以「会话延续」发送；请改用「仅引输出」发送。',
      carryParentId: parent.id,
      canFallbackToOutputCitation: true,
    };
  }

  const defaultScientificPreset = getDomainPresets().find((entry) => entry.scientific)?.id ?? DEFAULT_DSH_PRESET;
  const parentPreset = parent.data.dshPreset
    ?? (parent.data.questionDraft?.researchGoal
      ? defaultScientificPreset
      : DEFAULT_DSH_PRESET);
  if (parentPreset !== preset) {
    return {
      kind: 'blocked',
      preset,
      compileContext: false,
      reasonCode: 'preset-mismatch',
      reason: `当前执行模式（${localizePresetLabel(preset)}）与父节点会话模式（${localizePresetLabel(parentPreset)}）不兼容，无法原生延续会话；请切回原模式或改用「仅引输出」发送。`,
      carryParentId: parent.id,
      canFallbackToOutputCitation: true,
    };
  }

  // Collect extra directly wired sources (Reference Sources & cross-node Output Citations) for incremental injection.
  const extraSourceIds: string[] = [];
  const extraSeen = new Set<string>([nodeId, parent.id]);
  for (const id of uniqueSources) {
    if (extraSeen.has(id)) continue;
    extraSeen.add(id);
    extraSourceIds.push(id);
  }
  for (const edge of incomingContextEdges) {
    if (extraSeen.has(edge.source)) continue;
    extraSeen.add(edge.source);
    extraSourceIds.push(edge.source);
  }

  // Sibling occupation counts ONLY siblings that actually carried the parent session (never Output Citation siblings).
  const otherChildUsingSession = nodes.some(candidate => {
    if (candidate.id === nodeId || candidate.id === parent.id || candidate.data.archived) return false;
    if (candidate.data.dshSessionId === parentSessionId) return true;
    const hasExecuted = Boolean(candidate.data.dshSessionId || candidate.data.canvasExecution || candidate.data.response);
    if (!hasExecuted) return false;
    return edges.some(edge =>
      edge.source === parent.id
      && edge.target === candidate.id
      && resolveEdgeContextPassMode(edge, nodes, edges) === 'session-carry',
    );
  });

  if (forceFork === true || otherChildUsingSession) {
    const atSeq = parent.data.dshTurnSeq ?? parent.data.canvasExecution?.endSeq;
    return {
      kind: 'fork',
      parentSessionId,
      ...(typeof atSeq === 'number' ? { atSeq } : {}),
      preset,
      carryParentId: parent.id,
      compileContext: false,
      extraSourceIds,
    };
  }
  return {
    kind: 'continue',
    sessionId: parentSessionId,
    preset,
    carryParentId: parent.id,
    compileContext: false,
    extraSourceIds,
  };
}

const HOST_DEFAULT_MODEL_OPTION: HostModel = {
  id: 'harness/agent',
  name: '宿主默认模型',
  provider: 'dsh',
};

function withHostDefaultModel(models: readonly HostModel[]): HostModel[] {
  const filtered = models.filter((entry) => entry && entry.id !== HOST_DEFAULT_MODEL_OPTION.id);
  return [HOST_DEFAULT_MODEL_OPTION, ...filtered];
}

export async function listAvailableDshPresets(locale: WorkbenchLocale = 'zh'): Promise<DshPresetOption[]> {
  const host = typeof window !== 'undefined' ? window.__dshThoughtDagHost?.canvasExecution : undefined;
  if (host?.listPresets) {
    try {
      const list = await host.listPresets();
      if (Array.isArray(list) && list.length > 0) {
        // Put general dsh mode and registered scientific modes first for clear discovery.
        const rank = (id: string) => id === 'standard' ? 0 : isScientificPreset(id) ? 1 : 2;
        return [...list]
          .map((preset) => localizePresetOption(preset, locale))
          .sort((a, b) => rank(a.id) - rank(b.id));
      }
    } catch { /* fallback below */ }
  }
  return getFallbackDshPresets(locale);
}

export async function getAvailableDshModelCatalog(): Promise<HostModelCatalog> {
  const host = typeof window !== 'undefined' ? window.__dshThoughtDagHost?.canvasExecution : undefined;
  if (host?.getModelCatalog) {
    try {
      const catalog = await host.getModelCatalog();
      if (catalog && Array.isArray(catalog.models)) {
        const defaultSelection = catalog.defaultSelection ?? catalog.default ?? null;
        if (catalog.models.length > 0 || defaultSelection !== null) {
          return {
            models: withHostDefaultModel(catalog.models),
            defaultSelection,
          };
        }
      }
    } catch { /* fallback below */ }
  }
  if (host?.listModels) {
    try {
      const catalog = await host.listModels();
      if (Array.isArray(catalog) && catalog.length > 0) {
        return {
          models: withHostDefaultModel(catalog),
          defaultSelection: null,
        };
      }
    } catch { /* fallback below */ }
  }
  try {
    const result = await listModels();
    if (result.models.length > 0 || result.defaultSelection !== null) {
      return {
        models: withHostDefaultModel(result.models),
        defaultSelection: result.defaultSelection ?? null,
      };
    }
  } catch { /* fallback */ }
  return {
    models: [HOST_DEFAULT_MODEL_OPTION],
    defaultSelection: null,
  };
}

export async function listAvailableDshModels(): Promise<HostModel[]> {
  const catalog = await getAvailableDshModelCatalog();
  return catalog.models;
}

async function fetchActiveDatasetVersion(): Promise<string | null> {
  const apiBase = getDomainApiBase();
  if (!apiBase) return null;
  try {
    const res = await fetch(`${apiBase}/dataset/version`, { credentials: 'same-origin', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const payload = await res.json() as { dataset_version?: string };
    return typeof payload.dataset_version === 'string' && payload.dataset_version.trim() ? payload.dataset_version.trim() : null;
  } catch {
    return null;
  }
}

const inFlightTurns = new Set<string>();
const activeTurnControls = new Map<string, { cancel: () => Promise<{ ok: boolean; error?: string }>; stopPolling: () => void }>();
const MAX_OBSERVE_WALL_MS = 20 * 60 * 1000; // 20 min ceiling for long scientific / ML runs

export interface LiveSessionQaState {
  sessionId: string;
  interaction: CanvasHostSnapshot['interaction'];
  rounds: SessionQaRound[];
  replies: ResearchQuestionReply[];
}

const liveQaByNode = new Map<string, {
  state: LiveSessionQaState;
  observer?: CanvasHostObserver;
  logText: string;
  parsedSession?: ParsedSession | null;
}>();
const liveQaListeners = new Set<() => void>();

function emitLiveQaChange(): void {
  for (const listener of liveQaListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function getLiveSessionQaState(nodeId: string): LiveSessionQaState | null {
  return liveQaByNode.get(nodeId)?.state ?? null;
}

export function subscribeLiveSessionQaState(listener: () => void): () => void {
  liveQaListeners.add(listener);
  return () => { liveQaListeners.delete(listener); };
}

function updateLiveQaForNode(
  nodeId: string,
  patch: {
    sessionId?: string;
    observer?: CanvasHostObserver;
    interaction?: CanvasHostSnapshot['interaction'];
    logText?: string;
    parsedSession?: ParsedSession | null;
    replies?: ResearchQuestionReply[];
  },
): SessionQaRound[] {
  const prev = liveQaByNode.get(nodeId);
  const sessionId = patch.sessionId ?? prev?.state.sessionId ?? '';
  const interaction = patch.interaction !== undefined ? patch.interaction : (prev?.state.interaction ?? null);
  const logText = patch.logText !== undefined ? patch.logText : (prev?.logText ?? '');
  const parsedSession = patch.parsedSession !== undefined ? patch.parsedSession : (prev?.parsedSession ?? null);
  const replies = patch.replies ?? prev?.state.replies ?? [];
  const rounds = extractSessionQaRounds({
    parsed: parsedSession,
    log: logText,
    activeInteraction: interaction,
    replies,
    sessionId,
  });
  liveQaByNode.set(nodeId, {
    observer: patch.observer ?? prev?.observer,
    logText,
    parsedSession,
    state: { sessionId, interaction, rounds, replies },
  });
  emitLiveQaChange();
  return rounds;
}

export async function answerLiveSessionQuestion(
  nodeId: string,
  key: string,
  callId: string,
  answers: ResearchQuestionAnswer[],
): Promise<void> {
  const wb = useWorkbench.getState();
  const target = wb.nodes.find(item => item.id === nodeId);
  if (
    wb.readOnly
    || wb.presentation
    || wb.switchingProject
    || wb.source !== 'project'
    || !wb.projectId
    || !target
    || target.data.archived
  ) {
    throw new Error('当前画布或节点不可编辑，无法提交提问回复。');
  }
  const entry = liveQaByNode.get(nodeId);
  if (!entry?.observer?.answerQuestion) {
    throw new Error('当前会话未连接实时提问通道，请先刷新或打开宿主会话。');
  }
  const reply: ResearchQuestionReply = {
    key,
    sessionId: entry.state.sessionId,
    requestId: nodeId,
    callId,
    answers: structuredClone(answers),
    state: 'submitting',
  };
  const nextReplies = [...entry.state.replies.filter(r => r.callId !== callId), reply];
  updateLiveQaForNode(nodeId, { replies: nextReplies });
  try {
    await entry.observer.answerQuestion(key, callId, answers);
    const submittedReplies = nextReplies.map(r => r.callId === callId ? { ...r, state: 'recorded' as const } : r);
    const rounds = updateLiveQaForNode(nodeId, { replies: submittedReplies, interaction: null });
    const latestWb = useWorkbench.getState();
    const latestTarget = latestWb.nodes.find(item => item.id === nodeId);
    if (
      !latestWb.readOnly
      && !latestWb.presentation
      && !latestWb.switchingProject
      && latestWb.source === 'project'
      && latestWb.projectId === wb.projectId
      && latestTarget
      && !latestTarget.data.archived
    ) {
      latestWb.updateNodeData(nodeId, { sessionQaRounds: rounds, dshTurnState: 'running' }, false);
    }
  } catch (error) {
    const failedReplies = nextReplies.filter(r => r.callId !== callId);
    updateLiveQaForNode(nodeId, { replies: failedReplies });
    throw error;
  }
}

export async function cancelLiveSessionQuestion(
  nodeId: string,
  key: string,
  callId: string,
): Promise<void> {
  const wb = useWorkbench.getState();
  const target = wb.nodes.find(item => item.id === nodeId);
  if (
    wb.readOnly
    || wb.presentation
    || wb.switchingProject
    || wb.source !== 'project'
    || !wb.projectId
    || !target
    || target.data.archived
  ) {
    throw new Error('当前画布或节点不可编辑，无法取消提问。');
  }
  const entry = liveQaByNode.get(nodeId);
  if (!entry?.observer) {
    throw new Error('当前会话未连接实时提问通道，无法取消提问。');
  }
  const reply: ResearchQuestionReply = {
    key,
    sessionId: entry.state.sessionId,
    requestId: nodeId,
    callId,
    answers: [],
    state: 'cancelled',
  };
  const nextReplies = [...entry.state.replies.filter(r => r.callId !== callId), reply];
  updateLiveQaForNode(nodeId, { replies: nextReplies });
  try {
    if (typeof entry.observer.cancelQuestion === 'function') {
      await entry.observer.cancelQuestion(key, callId);
    } else if (typeof entry.observer.answerQuestion === 'function') {
      const qs = entry.state.interaction?.questions ?? [];
      await entry.observer.answerQuestion(key, callId, qs.map(q => ({ id: q.id, selected: [] })));
    }
    const rounds = updateLiveQaForNode(nodeId, { replies: nextReplies, interaction: null });
    const latestWb = useWorkbench.getState();
    const latestTarget = latestWb.nodes.find(item => item.id === nodeId);
    if (
      !latestWb.readOnly
      && !latestWb.presentation
      && !latestWb.switchingProject
      && latestWb.source === 'project'
      && latestWb.projectId === wb.projectId
      && latestTarget
      && !latestTarget.data.archived
    ) {
      latestWb.updateNodeData(nodeId, { sessionQaRounds: rounds, dshTurnState: 'running' }, false);
    }
  } catch (error) {
    const revertedReplies = nextReplies.filter(r => r.callId !== callId);
    updateLiveQaForNode(nodeId, { replies: revertedReplies });
    throw error;
  }
}

export interface RunningTurnTrailEntry {
  seq: number;
  step: number;
  tool: string;
  detail?: string;
  status: 'running' | 'done';
}

const EMPTY_TRAIL: RunningTurnTrailEntry[] = [];
const trailByNode = new Map<string, RunningTurnTrailEntry[]>();
const trailListeners = new Set<() => void>();

function setNodeTurnTrail(nodeId: string, entries: RunningTurnTrailEntry[]): void {
  if (entries.length === 0) {
    if (!trailByNode.has(nodeId)) return;
    trailByNode.delete(nodeId);
  } else {
    const prev = trailByNode.get(nodeId);
    const same = prev && prev.length === entries.length && prev.every((item, idx) =>
      item.seq === entries[idx].seq
      && item.status === entries[idx].status
      && item.tool === entries[idx].tool
      && item.detail === entries[idx].detail);
    if (same) return;
    trailByNode.set(nodeId, entries);
  }
  for (const listener of trailListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function getRunningTurnTrail(nodeId: string): RunningTurnTrailEntry[] {
  return trailByNode.get(nodeId) ?? EMPTY_TRAIL;
}

export function subscribeRunningTurnTrail(listener: () => void): () => void {
  trailListeners.add(listener);
  return () => { trailListeners.delete(listener); };
}

function isParsedSessionInput(value: unknown): value is ParsedSession {
  return value !== null && typeof value === 'object' && Array.isArray((value as ParsedSession).turns);
}

function resolveTurnActivitySource(
  logOrParsed: string | ParsedSession | null | undefined,
  turn?: SessionTurn | null,
): SessionTurn | SessionActivitySummary | null {
  if (turn && turn.toolTimeline !== undefined && turn.stepCount !== undefined) {
    return turn;
  }
  let parsed: ParsedSession | null = null;
  if (isParsedSessionInput(logOrParsed)) {
    parsed = logOrParsed;
  } else if (typeof logOrParsed === 'string' && logOrParsed.trim() !== '') {
    parsed = parseSessionJsonl(logOrParsed);
  }
  if (!parsed) return turn ?? null;
  if (turn) {
    const matched = parsed.turns.find((candidate) => (
      (turn.requestId && candidate.requestId === turn.requestId)
      || (turn.startSeq !== undefined && candidate.startSeq === turn.startSeq)
      || candidate.index === turn.index
    ));
    if (matched) return matched;
  }
  return parsed.sessionActivity ?? null;
}

/** Extract the latest tool calls from an already-decoded turn or session. */
export function extractRunningTurnTrailFromTurn(
  turnOrParsed: SessionTurn | ParsedSession | null | undefined,
  limit = 6,
): RunningTurnTrailEntry[] {
  const timeline = !turnOrParsed
    ? []
    : isParsedSessionInput(turnOrParsed)
      ? (turnOrParsed.sessionActivity?.toolTimeline ?? [])
      : (turnOrParsed.toolTimeline ?? []);
  return timeline
    .slice(-Math.max(1, limit))
    .map(({ seq, step, tool, detail, status }) => ({
      seq,
      step,
      tool,
      ...(detail ? { detail } : {}),
      status,
    }));
}

/** Extract the latest tool calls for the active turn so users can see recent steps without leaving the canvas. */
export function extractRunningTurnTrail(
  logOrParsed: string | ParsedSession | null | undefined,
  turn?: SessionTurn | null,
  limit = 6,
): RunningTurnTrailEntry[] {
  const source = resolveTurnActivitySource(logOrParsed, turn);
  if (!source) return [];
  const timeline = source.toolTimeline ?? [];
  return timeline
    .slice(-Math.max(1, limit))
    .map(({ seq, step, tool, detail, status }) => ({
      seq,
      step,
      tool,
      ...(detail ? { detail } : {}),
      status,
    }));
}

/** Summarize the latest live tool/step activity from an already-decoded turn or session. */
export function summarizeRunningTurnActivityFromTurn(
  turnOrParsed: SessionTurn | ParsedSession | null | undefined,
): string | null {
  if (!turnOrParsed) return null;
  const source: SessionTurn | SessionActivitySummary | null = isParsedSessionInput(turnOrParsed)
    ? (turnOrParsed.sessionActivity ?? null)
    : turnOrParsed;
  if (!source) return null;
  const step = source.stepCount ?? 0;
  const completedTools = source.completedToolCount ?? 0;
  const lastTool = source.lastTool ?? null;
  const lastToolDetail = source.lastToolDetail ?? null;
  const pendingTool = source.pendingTool ?? null;
  const pendingToolDetail = source.pendingToolDetail ?? null;
  const activeRetry = source.activeRetry ?? null;
  if (activeRetry !== null) {
    const hint = activeRetry.hint ? `（${activeRetry.hint}）` : '';
    return `第 ${Math.max(1, step)} 步 · 模型请求波动${hint}，正在第 ${activeRetry.attempt} 次自动重试…`;
  }
  if (pendingTool) {
    const detail = pendingToolDetail ? `：${pendingToolDetail}` : '';
    return `第 ${Math.max(1, step)} 步 · 正在执行工具 ${pendingTool}${detail}（已完成 ${completedTools} 次工具调用）`;
  }
  if (lastTool) {
    const detail = lastToolDetail ? `（${lastToolDetail}）` : '';
    return `第 ${Math.max(1, step)} 步 · 模型正在综合 ${lastTool}${detail} 结果（已完成 ${completedTools} 次工具调用）`;
  }
  if (step > 0) return `第 ${step} 步 · 模型正在推理…`;
  return null;
}

/** Summarize the latest live tool/step activity from a running dsh JSONL log or decoded session. */
export function summarizeRunningTurnActivity(
  logOrParsed: string | ParsedSession | null | undefined,
  turn?: SessionTurn | null,
): string | null {
  const source = resolveTurnActivitySource(logOrParsed, turn);
  if (!source) return null;
  const step = source.stepCount ?? 0;
  const completedTools = source.completedToolCount ?? 0;
  const lastTool = source.lastTool ?? null;
  const lastToolDetail = source.lastToolDetail ?? null;
  const pendingTool = source.pendingTool ?? null;
  const pendingToolDetail = source.pendingToolDetail ?? null;
  const activeRetry = source.activeRetry ?? null;
  if (activeRetry !== null) {
    const hint = activeRetry.hint ? `（${activeRetry.hint}）` : '';
    return `第 ${Math.max(1, step)} 步 · 模型请求波动${hint}，正在第 ${activeRetry.attempt} 次自动重试…`;
  }
  if (pendingTool) {
    const detail = pendingToolDetail ? `：${pendingToolDetail}` : '';
    return `第 ${Math.max(1, step)} 步 · 正在执行工具 ${pendingTool}${detail}（已完成 ${completedTools} 次工具调用）`;
  }
  if (lastTool) {
    const detail = lastToolDetail ? `（${lastToolDetail}）` : '';
    return `第 ${Math.max(1, step)} 步 · 模型正在综合 ${lastTool}${detail} 结果（已完成 ${completedTools} 次工具调用）`;
  }
  if (step > 0) return `第 ${step} 步 · 模型正在推理…`;
  return null;
}

function nextPollDelayMs(elapsedMs: number): number {
  if (elapsedMs < 20_000) return 600;
  if (elapsedMs < 120_000) return 1500;
  return 2500;
}

async function applyCompletedTurnToNode(input: {
  projectId: string;
  nodeId: string;
  sessionId: string;
  workspaceId?: string;
  turn: SessionTurn | null;
  status: 'completed' | 'ended';
  latestLiveText?: string;
  logText?: string;
  parsedSession?: ParsedSession | null;
  tokenCount?: number;
  fallbackBaseline?: WorkbenchNode['data']['revisionBaseline'];
  patchNode: (patch: Partial<WorkbenchNode['data']>, markEdges?: boolean) => Promise<void>;
}): Promise<void> {
  const { projectId, nodeId, sessionId, workspaceId, turn, status, latestLiveText = '', logText, parsedSession, tokenCount, fallbackBaseline, patchNode } = input;
  const projected = turn ? evidenceForTurn(turn, sessionId) : null;
  const analysisCharts = turn ? extractAnalysisChartsFromTurn(turn) : [];
  const phytoryRouteCards = turn ? extractPhytoryRouteCardsFromToolCalls(turn.tools) : [];
  const qaEntry = liveQaByNode.get(nodeId);
  const effectiveParsed = parsedSession ?? qaEntry?.parsedSession ?? null;
  const effectiveLogText = logText ?? qaEntry?.logText ?? '';
  const completedRounds = effectiveParsed || effectiveLogText || qaEntry
    ? extractSessionQaRounds({
      parsed: effectiveParsed,
      log: effectiveLogText,
      activeInteraction: null,
      replies: qaEntry?.state.replies ?? [],
      sessionId,
    })
    : [];
  const computedTokens = Math.max(
    tokenCount ?? 0,
    estimateSessionTokensFromLog(effectiveParsed ?? logText),
  );
  const academic = turn
    ? extractAcademicCardsFromTurn(turn)
    : { literatureAudits: [], paperReviews: [], academicArtifacts: [] };
  const currentNodeData = useWorkbench.getState().nodes.find(item => item.id === nodeId)?.data;
  const existingArtifacts = currentNodeData?.academicArtifacts;
  const mergedArtifacts = mergeAcademicArtifacts(existingArtifacts, academic.academicArtifacts);
  const logDomainReceipts = extractDomainReceiptsFromLog(effectiveParsed ?? effectiveLogText);
  const mergedDomainReceipts = logDomainReceipts.length > 0
    ? mergeDomainReceipts(currentNodeData?.domainDocReceipts, logDomainReceipts)
    : currentNodeData?.domainDocReceipts;
  const toolReadReceipt = (turn !== null || effectiveParsed !== null || effectiveLogText.trim() !== '')
    ? extractToolReadReceiptFromLog(effectiveParsed ?? effectiveLogText, {
      parsed: effectiveParsed,
      sessionId,
      turn,
      requestId: turn?.requestId ?? currentNodeData?.importIdentity?.requestId,
      turnNumber: turn?.turn ?? currentNodeData?.importTurn,
      endSeq: turn?.endSeq ?? currentNodeData?.dshTurnSeq,
    })
    : undefined;
  const finalAnswerText = turn?.response || latestLiveText;
  const baseline = currentNodeData?.revisionBaseline ?? fallbackBaseline;
  let afterTextForInvariance = finalAnswerText;
  if (baseline?.draftPath && typeof window !== 'undefined') {
    const readWorkspaceText = window.__dshThoughtDagHost?.researchMaterials?.readWorkspaceText;
    if (typeof readWorkspaceText === 'function') {
      try {
        const targetWorkspaceId = workspaceId
          ?? resolveArtifactWorkspaceId(projectId, nodeId, useWorkbench.getState().nodes);
        const diskRes = await readWorkspaceText({
          ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
          path: baseline.draftPath,
        });
        if (diskRes?.ok && typeof diskRes.content === 'string' && diskRes.content.trim()) {
          afterTextForInvariance = diskRes.content;
        }
      } catch {
        /* fall back to completedAnswerText when workspace read is unavailable */
      }
    }
  }
  const revisionInvarianceCheck = baseline?.beforeText && afterTextForInvariance.trim()
    ? compareRevisionInvariance({
      beforeText: baseline.beforeText,
      afterText: afterTextForInvariance,
      auditText: baseline.auditText,
    })
    : undefined;
  const validation = projected?.validation;
  const record = validation?.state === 'validated' || validation?.state === 'repaired' ? projected?.record : undefined;
  const admission = turn ? identityForTurn(turn, sessionId) : null;
  const modelForHealth = currentNodeData?.dshModel;
  if (status === 'completed') {
    recordModelOutcome(modelForHealth, { status: 'ok' });
  } else {
    const errDetail = turn?.endError ?? turn?.endReason ?? '执行异常结束';
    recordModelOutcome(modelForHealth, classifyModelError(errDetail));
  }
  const parentEdge = useWorkbench.getState().edges.find(
    edge => edge.target === nodeId && !edge.data.isCrossLink && !edge.data.isWatch,
  );
  const parentQuestion = parentEdge
    ? useWorkbench.getState().nodes.find(item => item.id === parentEdge.source)?.data.question
    : undefined;
  const chartIntent = status === 'completed' && analysisCharts.length > 0
    ? detectChartExtractionIntent({
      question: currentNodeData?.question,
      parentQuestion,
      response: finalAnswerText,
      draftSkill: typeof currentNodeData?.draftSkill === 'string' ? currentNodeData.draftSkill : undefined,
      charts: analysisCharts,
    })
    : null;
  const projectionSeq = turn?.endSeq ?? Date.now();
  const shouldAutoProjectCharts = Boolean(
    chartIntent?.shouldExtract
    && (turn?.endSeq === undefined || currentNodeData?.chartProjectionTurnSeq !== turn.endSeq),
  );
  setNodeTurnTrail(nodeId, []);
  await patchNode({
    response: finalAnswerText,
    summary: record?.summary ?? '',
    record: record ?? null,
    evidence: record ? {
      kind: record.kind,
      finding: record.summary,
      validation: validation?.state ?? 'validated',
      fixture: false,
      staleness: 'current',
    } : null,
    validationRecord: validation ?? null,
    validation: validation?.state,
    ...(analysisCharts.length > 0 ? { analysisCharts: analysisCharts as Record<string, unknown>[] } : {}),
    ...(shouldAutoProjectCharts ? { chartProjectionTurnSeq: projectionSeq } : {}),
    ...(academic.literatureAudits.length > 0 ? { literatureAudits: academic.literatureAudits } : {}),
    ...(academic.paperReviews.length > 0 ? { paperReviews: academic.paperReviews } : {}),
    ...(revisionInvarianceCheck
      ? { revisionInvarianceCheck: revisionInvarianceCheck as unknown as Record<string, unknown> }
      : {}),
    ...(mergedArtifacts.length > 0 ? { academicArtifacts: mergedArtifacts } : {}),
    ...(phytoryRouteCards.length > 0 ? { phytoryRouteCards } : {}),
    ...(completedRounds.length > 0 ? { sessionQaRounds: completedRounds } : {}),
    ...(mergedDomainReceipts && mergedDomainReceipts.length > 0 ? { domainDocReceipts: mergedDomainReceipts } : {}),
    ...(toolReadReceipt ? { toolReadReceipt } : {}),
    ...(computedTokens > 0 ? { tokenCount: computedTokens } : {}),
    importIdentity: admission ?? undefined,
    importTurn: turn?.turn ?? undefined,
    dshTurnSeq: turn?.endSeq,
    dshTurnState: status === 'completed' ? 'completed' : 'error',
    dshTurnError: status === 'ended' ? (turn?.endError ?? turn?.endReason ?? '执行异常结束') : undefined,
    canvasAnswerLive: false,
    phaseBoundaryReady: status === 'completed',
    phaseBoundaryDismissed: false,
  });
  if (shouldAutoProjectCharts && chartIntent) {
    await updateCanvasProject(projectId, graph => {
      const projected = projectAnswerChartsToGraph(graph, nodeId, {
        mode: 'viewer',
        origin: 'auto-intent',
        intentReason: chartIntent.reason,
        chartsOverride: analysisCharts as Record<string, unknown>[],
      });
      if (!projected.nodeId) return null;
      return {
        ...graph,
        nodes: projected.nodes,
        edges: projected.edges,
      };
    });
  }
}

/** One-step native dsh turn execution directly on the card (Q+A unified). */
export async function sendDshTurn(
  nodeId: string,
  rawQuestion: string,
  options?: {
    preset?: string;
    model?: string;
    reasoningEffort?: string;
    resumeSessionId?: string;
    preserveQuestion?: boolean;
    cwd?: string;
  },
): Promise<void> {
  const question = rawQuestion.trim();
  if (!question) throw new Error('请输入问题内容');
  if (inFlightTurns.has(nodeId)) {
    throw new Error('该节点正在执行中，请勿重复提交');
  }
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开可编辑画布');
  }
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived) throw new Error(node?.data.archived ? '已归档节点不可继续运行' : '目标节点已不存在');
  if (node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') {
    throw new Error('该节点正在执行中，请勿重复提交');
  }
  if (isCompletedThoughtNode(node)) {
    throw new Error('已完成思维节点不可原地重跑，请使用「对照重跑」派生新节点');
  }

  const adapter = window.__dshThoughtDagHost?.canvasExecution;
  if (!adapter) throw new Error('当前宿主不支持原生画布执行');

  inFlightTurns.add(nodeId);
  try {
    const preset = (options?.preset ?? node.data.dshPreset ?? state.agentPreset ?? DEFAULT_DSH_PRESET).trim() || DEFAULT_DSH_PRESET;
    const model = toCanvasModelId(options?.model ?? node.data.dshModel ?? state.agentModel ?? 'harness/agent');
    const resolvedEffortRaw = options?.reasoningEffort !== undefined
      ? options.reasoningEffort
      : (node.data.dshReasoningEffort !== undefined
        ? node.data.dshReasoningEffort
        : state.agentReasoningEffort);
    const reasoningEffort = typeof resolvedEffortRaw === 'string' && resolvedEffortRaw.trim() !== ''
      ? resolvedEffortRaw.trim()
      : undefined;
    const role = state.agentRole;
    const sourceNodeIds = node.data.questionDraft?.sourceNodeIds ?? state.edges
      .filter(edge => edge.target === nodeId && !edge.data.isWatch && !edge.data.isEvidenceLineage)
      .map(edge => edge.source);

    const resumeSid = options?.resumeSessionId?.trim();
    const isResumingSession = Boolean(resumeSid);
    const strategy: TurnSessionStrategy | null = isResumingSession
      ? null
      : resolveTurnSessionStrategy({
        nodeId,
        targetPreset: preset,
        sourceNodeIds,
        nodes: state.nodes,
        edges: state.edges,
        forceFork: node.data.forceFork,
        branchParentNodeId: node.data.questionDraft?.branchParentNodeId,
        contextPassMode: node.data.questionDraft?.contextPassMode,
      });

    if (strategy?.kind === 'blocked') {
      const info: SessionCarryBlockedInfo = {
        reasonCode: strategy.reasonCode,
        reason: strategy.reason,
        carryParentId: strategy.carryParentId,
        canFallbackToOutputCitation: true,
      };
      setSessionCarryBlock(nodeId, info);
      throw new SessionCarryBlockedError(info);
    }

    const workspaceId = node.data.questionDraft?.workspaceId
      ?? inheritedCanvasWorkspace(projectId, sourceNodeIds, state.nodes)
      ?? (state.phytoryWorkspaceId || undefined);

    const applyUpdatedMaterialNodes = (materialNodes: WorkbenchNode[], updatedNodes: WorkbenchNode[]) => {
      const wb = useWorkbench.getState();
      if (wb.projectId !== projectId) return;
      const origById = new Map(materialNodes.map(item => [item.id, item]));
      for (const updated of updatedNodes) {
        const orig = origById.get(updated.id);
        if (!orig) continue;
        const patch: Partial<WorkbenchNode['data']> = {};
        if (updated.data.researchExcerpt !== orig.data.researchExcerpt) {
          patch.researchExcerpt = updated.data.researchExcerpt;
        }
        if (updated.data.workspacePath !== orig.data.workspacePath) {
          patch.workspacePath = updated.data.workspacePath;
          patch.workspacePathCandidates = updated.data.workspacePathCandidates;
        }
        if (updated.data.sourceOrigin !== orig.data.sourceOrigin) {
          patch.sourceOrigin = updated.data.sourceOrigin;
        }
        if (updated.data.workspacePathStatus !== orig.data.workspacePathStatus) {
          patch.workspacePathStatus = updated.data.workspacePathStatus;
        }
        if (updated.data.fileVersion !== orig.data.fileVersion) {
          patch.fileVersion = updated.data.fileVersion;
        }
        if (updated.data.companionCachePath !== orig.data.companionCachePath) {
          patch.companionCachePath = updated.data.companionCachePath;
        }
        if (updated.data.outline !== orig.data.outline) {
          patch.outline = updated.data.outline;
        }
        if (updated.data.encoding !== orig.data.encoding) {
          patch.encoding = updated.data.encoding;
        }
        if (updated.data.lineCount !== orig.data.lineCount) {
          patch.lineCount = updated.data.lineCount;
        }
        if (updated.data.pageCount !== orig.data.pageCount) {
          patch.pageCount = updated.data.pageCount;
        }
        if (updated.data.slideCount !== orig.data.slideCount) {
          patch.slideCount = updated.data.slideCount;
        }
        if (updated.data.materialPreview !== orig.data.materialPreview) {
          patch.materialPreview = updated.data.materialPreview;
        }
        if (updated.data.columnSelections !== orig.data.columnSelections) {
          patch.columnSelections = updated.data.columnSelections;
        }
        if (updated.data.staleColumns !== orig.data.staleColumns) {
          patch.staleColumns = updated.data.staleColumns;
        }
        if (updated.data.entries !== orig.data.entries) {
          patch.entries = updated.data.entries;
        }
        if (Object.keys(patch).length > 0) {
          wb.updateNodeData(updated.id, patch, false);
        }
      }
    };

    // Prepare prompt text:
    // - Output Citation (`strategy.kind === 'create' && strategy.compileContext`): compile all wired sources (strict single-node boundary).
    // - Session Carry (`continue` / `fork`) with extra attached Reference Sources or cross-node Output Citations:
    //   incrementally compile & inject ONLY `strategy.extraSourceIds` without re-packing parent history.
    let promptText = question;
    let researchSendSnapshot: ResearchSubmissionSnapshot | undefined;
    let consumedSourceIds: string[] = [];
    let snapshotNodes: WorkbenchNode[] = state.nodes;
    const mergeUpdatedSnapshotNodes = (updatedNodes: WorkbenchNode[]) => {
      if (updatedNodes.length === 0) return;
      const byId = new Map(updatedNodes.map(item => [item.id, item]));
      snapshotNodes = snapshotNodes.map(item => byId.get(item.id) ?? item);
    };
    if (strategy && strategy.kind === 'create' && strategy.compileContext && sourceNodeIds.length > 0) {
      const datasetVersion = isScientificPreset(preset) ? await fetchActiveDatasetVersion() : undefined;
      const compiled = compileExecutionContext({
        projectId,
        requestId: nodeId,
        question,
        datasetVersion,
        intent: sourceNodeIds.length > 1 ? 'fan-in' : 'branch',
        sourceNodeIds,
        nodes: state.nodes,
        edges: state.edges,
        omitMaterials: true,
      });
      promptText = compiled.text || question;
      consumedSourceIds = compiled.sources.map(src => src.nodeId);
      const materialIds = compiled.sources.filter(src => src.layer === 'material').map(src => src.nodeId);
      const materialNodes = state.nodes.filter(item => materialIds.includes(item.id));
      if (materialNodes.length > 0 || workspaceId) {
        const prepared = await prepareResearchSubmission(promptText, materialNodes, materialIds, workspaceId, undefined, { projectId });
        promptText = prepared.text;
        researchSendSnapshot = prepared.snapshot;
        applyUpdatedMaterialNodes(materialNodes, prepared.updatedNodes);
        mergeUpdatedSnapshotNodes(prepared.updatedNodes);
      }
    } else if (strategy && (strategy.kind === 'continue' || strategy.kind === 'fork') && strategy.extraSourceIds.length > 0) {
      const extraIds = strategy.extraSourceIds;
      const compiled = compileExecutionContext({
        projectId,
        requestId: nodeId,
        question,
        intent: extraIds.length > 1 ? 'fan-in' : 'branch',
        sourceNodeIds: extraIds,
        nodes: state.nodes,
        edges: state.edges,
        omitMaterials: true,
        incremental: true,
      });
      promptText = compiled.text || question;
      consumedSourceIds = compiled.sources.map(src => src.nodeId);
      const materialIds = compiled.sources.filter(src => src.layer === 'material').map(src => src.nodeId);
      const materialNodes = state.nodes.filter(item => materialIds.includes(item.id));
      if (materialNodes.length > 0) {
        const prepared = await prepareResearchSubmission(promptText, materialNodes, materialIds, workspaceId, undefined, {
          projectId,
          includeConvention: false,
        });
        promptText = prepared.text;
        researchSendSnapshot = prepared.snapshot;
        applyUpdatedMaterialNodes(materialNodes, prepared.updatedNodes);
        mergeUpdatedSnapshotNodes(prepared.updatedNodes);
      }
    } else if (workspaceId && strategy?.kind === 'create') {
      const prepared = await prepareResearchSubmission(promptText, [], [], workspaceId, undefined, { projectId });
      promptText = prepared.text;
      researchSendSnapshot = prepared.snapshot;
    }

    let turnProvenance = isResumingSession ? node.data.turnProvenance : undefined;
    if (!turnProvenance) {
      let provenanceStrategy: DispatchableTurnStrategy;
      if (strategy) {
        provenanceStrategy = strategy;
      } else {
        const incomingContextEdges = state.edges.filter(
          edge => edge.target === nodeId && isThoughtContextEdge(edge),
        );
        const realCarryEdges = incomingContextEdges.filter(
          edge => resolveEdgeContextPassMode(edge, state.nodes, state.edges) === 'session-carry',
        );
        const carryCandidate = realCarryEdges.length === 1
          ? state.nodes.find(item => item.id === realCarryEdges[0].source)
          : undefined;
        if (carryCandidate && isCarryableThoughtNode(carryCandidate) && resumeSid) {
          const extraSourceIds = sourceNodeIds.filter(id => id !== nodeId && id !== carryCandidate.id);
          provenanceStrategy = {
            kind: 'continue',
            sessionId: resumeSid,
            preset,
            carryParentId: carryCandidate.id,
            compileContext: false,
            extraSourceIds,
          };
        } else {
          provenanceStrategy = {
            kind: 'create',
            preset,
            compileContext: false,
            passMode: sourceNodeIds.length > 0 ? 'output-citation' : 'root',
          };
        }
      }
      const provenanceQuestion = options?.preserveQuestion && node.data.question.trim()
        ? node.data.question
        : question;
      turnProvenance = buildTurnProvenanceSnapshot({
        requestNodeId: nodeId,
        question: provenanceQuestion,
        strategy: provenanceStrategy,
        sourceNodeIds,
        nodes: snapshotNodes,
        materials: researchSendSnapshot?.materials,
      });
    }

    if (!isResumingSession && turnProvenance.shortCodeIndex && turnProvenance.shortCodeIndex.length > 0) {
      promptText = appendShortCodeLegendToPrompt(
        promptText,
        turnProvenance.shortCodeIndex,
        turnProvenance.nodes,
      );
    }

    if (role && strategy?.kind === 'create') {
      promptText = `[角色设定：${role.name}]\n${role.prompt}\n\n${promptText}`;
    }

    // Fast in-memory patch for 60fps streaming deltas (avoids async storage contention).
    const patchNodeLive = (patch: Partial<WorkbenchNode['data']>) => {
      const current = useWorkbench.getState();
      if (current.projectId !== projectId) return;
      useWorkbench.setState({
        nodes: current.nodes.map(item => item.id === nodeId
          ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
          : item),
        revision: current.revision + 1,
      });
    };

    // Durable persisted patch for turn lifecycle transitions (start / waiting / completed / error).
    const mainParentTurnId = (strategy?.kind === 'continue' || strategy?.kind === 'fork')
      ? strategy.carryParentId
      : undefined;
    const patchNode = async (patch: Partial<WorkbenchNode['data']>, markEdges = false) => {
      await updateCanvasProject(projectId, graph => ({
        ...graph,
        nodes: graph.nodes.map(item => item.id === nodeId
          ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
          : item),
        ...(markEdges && !isResumingSession ? {
          edges: markUsedReferenceEdges(graph.edges, graph.nodes, nodeId, [...new Set([...sourceNodeIds, ...consumedSourceIds])], mainParentTurnId),
        } : {}),
      }));
    };

    const displayQuestion = options?.preserveQuestion && node.data.question.trim()
      ? node.data.question
      : question;
    await patchNode({
      question: displayQuestion,
      dshPreset: preset,
      dshModel: model,
      dshReasoningEffort: reasoningEffort,
      dshTurnState: 'running',
      dshTurnError: undefined,
      dshOverridePrompt: undefined,
      canvasAnswerLive: true,
      phaseBoundaryReady: false,
      turnProvenance,
      toolReadReceipt: undefined,
      ...(researchSendSnapshot ? { researchSendSnapshot } : {}),
    }, false);

    let sessionId: string;
    let accepted = false;
    let observerOwnedByPoll = false;
    let settled = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let observer: Awaited<ReturnType<typeof adapter.observe>> | undefined;
    const releaseObserver = () => {
      settled = true;
      activeTurnControls.delete(nodeId);
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = undefined;
      }
      const activeObserver = observer;
      observer = undefined;
      if (activeObserver) {
        try { activeObserver.release(); } catch { /* ignore */ }
      }
    };

    try {
      const customCwd = typeof options?.cwd === 'string' && options.cwd.trim() ? options.cwd.trim() : undefined;
      if (resumeSid) {
        sessionId = resumeSid;
      } else if (strategy?.kind === 'continue') {
        sessionId = strategy.sessionId;
      } else if (strategy?.kind === 'fork') {
        if (!adapter.fork) {
          throw new SessionCarryBlockedError({
            reasonCode: 'fork-failed',
            reason: '当前宿主不支持原生会话分叉（fork），未静默新建空会话；请改用「仅引输出」发送。',
            carryParentId: strategy.carryParentId,
            canFallbackToOutputCitation: true,
          });
        }
        try {
          sessionId = await adapter.fork({ sessionId: strategy.parentSessionId, atSeq: strategy.atSeq });
        } catch (forkErr) {
          const detail = forkErr instanceof Error ? forkErr.message : String(forkErr);
          throw new SessionCarryBlockedError({
            reasonCode: 'fork-failed',
            reason: `原生会话分叉（fork）失败（${detail}），未静默新建空会话；请重试或改用「仅引输出」发送。`,
            carryParentId: strategy.carryParentId,
            canFallbackToOutputCitation: true,
          });
        }
      } else {
        sessionId = await adapter.create({ agentPreset: preset, workspaceId, ...(customCwd ? { cwd: customCwd } : {}) });
      }

      await patchNode({ dshSessionId: sessionId });

      let activeRequestId = '';
      let latestLiveText = '';
      let latestTokenCount = node.data.tokenCount ?? 0;
      let sawRunning = false;
      let triggerImmediatePoll: (() => void) | null = null;

      try {
        observer = await adapter.observe(sessionId, snapshot => {
          if (settled) return;
          if (snapshot.running) sawRunning = true;
          if (typeof snapshot.tokenCount === 'number' && snapshot.tokenCount > latestTokenCount) {
            latestTokenCount = snapshot.tokenCount;
          }
          const waiting = Boolean(snapshot.interaction?.answerable);
          const liveText = snapshot.liveAnswers?.at(-1)?.text ?? '';
          const qaRounds = snapshot.interaction?.kind === 'question'
            ? updateLiveQaForNode(nodeId, {
              sessionId,
              observer,
              interaction: snapshot.interaction,
            })
            : null;
          if (liveText && liveText !== latestLiveText) {
            latestLiveText = liveText;
            patchNodeLive({
              response: liveText,
              dshTurnState: waiting ? 'waiting' : 'running',
              canvasAnswerLive: true,
              ...(latestTokenCount > 0 ? { tokenCount: latestTokenCount } : {}),
              ...(qaRounds ? { sessionQaRounds: qaRounds } : {}),
            });
          } else if (waiting || qaRounds) {
            patchNodeLive({
              dshTurnState: waiting ? 'waiting' : 'running',
              ...(latestTokenCount > 0 ? { tokenCount: latestTokenCount } : {}),
              ...(qaRounds ? { sessionQaRounds: qaRounds } : {}),
            });
          } else if (latestTokenCount > 0) {
            patchNodeLive({ tokenCount: latestTokenCount });
          }
          if (sawRunning && !snapshot.running && activeRequestId) {
            triggerImmediatePoll?.();
          }
        });
      } catch (observeErr) {
        if (!isResumingSession && strategy?.kind === 'continue') {
          const detail = observeErr instanceof Error ? observeErr.message : String(observeErr);
          throw new SessionCarryBlockedError({
            reasonCode: 'parent-session-unreadable',
            reason: `父会话无法读取或连接（${detail}），未静默新建空会话；请改用「仅引输出」发送。`,
            carryParentId: strategy.carryParentId,
            canFallbackToOutputCitation: true,
          });
        }
        throw observeErr;
      }
      updateLiveQaForNode(nodeId, { sessionId, observer });

      const result = await observer.submit(
        promptText,
        async (requestId) => { activeRequestId = requestId; },
        undefined,
        [],
        {
          agentPreset: preset,
          model,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          skipPresetCheck: true,
        },
      );

      if (!result.accepted) {
        releaseObserver();
        const errMsg = result.error ?? '宿主拒绝了本次请求';
        if (!isResumingSession && strategy?.kind === 'continue' && /not\s*found|missing|enoent|unreadable|不存在|找不到|不可读|损坏/i.test(errMsg)) {
          throw new SessionCarryBlockedError({
            reasonCode: 'parent-session-unreadable',
            reason: `父会话不可读（${errMsg}），未静默新建空会话；请改用「仅引输出」发送。`,
            carryParentId: strategy.carryParentId,
            canFallbackToOutputCitation: true,
          });
        }
        throw new Error(errMsg);
      }

      accepted = true;
      clearSessionCarryBlock(nodeId);
      await patchNode({
        questionDraft: undefined,
        researchPending: undefined,
        researchDelivery: undefined,
      }, true);
      activeTurnControls.set(nodeId, {
        cancel: async () => {
          if (observer?.cancel) return observer.cancel();
          if (adapter.cancel) return adapter.cancel(sessionId);
          return { ok: false, error: '当前禾络引擎版本暂不支持画布直停，请在对话会话页点击停止（重启应用后生效）' };
        },
        stopPolling: releaseObserver,
      });

      // Observe turn completion using incremental session event cursor when available,
      // falling back to full log read only if the host incremental route is unavailable.
      const startedAt = Date.now();
      let lastLogLen = 0;
      let lastActivityAt = startedAt;
      let incrementalSeq = 0;
      let headerFed = false;
      let incrementalSupported = true;
      const decoder = createSessionLogDecoder();
      const pollCompletion = async () => {
        if (settled) return;
        try {
          let parsedSession: ParsedSession;
          let fallbackLogText: string | undefined;
          if (incrementalSupported) {
            const delta = await readSessionEventsSince(sessionId, incrementalSeq).catch(() => null);
            if (delta?.ok) {
              let gotNewEvents = false;
              if (!headerFed && delta.header) {
                decoder.appendEvent(delta.header as Record<string, unknown>);
                headerFed = true;
                gotNewEvents = true;
              }
              if (delta.events.length > 0) {
                decoder.appendEvents(delta.events as Array<Record<string, unknown>>);
                gotNewEvents = true;
              }
              incrementalSeq = Math.max(incrementalSeq, delta.nextSeq);
              if (delta.totalTokens > latestTokenCount) {
                latestTokenCount = delta.totalTokens;
              }
              if (gotNewEvents) {
                lastActivityAt = Date.now();
              }
              parsedSession = decoder.snapshot();
            } else {
              incrementalSupported = false;
              headerFed = false;
              decoder.reset();
              const fullLog = await readCanvasExecutionLog(sessionId);
              if (fullLog.length !== lastLogLen) {
                lastLogLen = fullLog.length;
                lastActivityAt = Date.now();
              }
              fallbackLogText = fullLog;
              parsedSession = parseSessionJsonl(fullLog);
            }
          } else {
            const fullLog = await readCanvasExecutionLog(sessionId);
            if (fullLog.length !== lastLogLen) {
              lastLogLen = fullLog.length;
              lastActivityAt = Date.now();
            }
            fallbackLogText = fullLog;
            parsedSession = parseSessionJsonl(fullLog);
          }

          const logTokens = estimateSessionTokensFromLog(parsedSession);
          if (logTokens > latestTokenCount) latestTokenCount = logTokens;

          const qaRounds = updateLiveQaForNode(nodeId, {
            sessionId,
            parsedSession,
            ...(fallbackLogText !== undefined ? { logText: fallbackLogText } : {}),
          });
          const obs = observeExecution(parsedSession, activeRequestId);
          const turn = obs.turn;
          if (obs.status === 'completed' || obs.status === 'ended') {
            releaseObserver();
            await applyCompletedTurnToNode({
              projectId,
              nodeId,
              sessionId,
              workspaceId,
              turn,
              status: obs.status,
              latestLiveText,
              ...(fallbackLogText !== undefined ? { logText: fallbackLogText } : {}),
              parsedSession,
              tokenCount: latestTokenCount,
              fallbackBaseline: node.data.revisionBaseline,
              patchNode,
            });
            return;
          }
          const liveActivity = summarizeRunningTurnActivity(parsedSession, turn);
          const trail = extractRunningTurnTrail(parsedSession, turn, 6);
          setNodeTurnTrail(nodeId, trail);
          if (liveActivity || latestTokenCount > 0 || qaRounds.length > 0) {
            if (liveActivity?.includes('HTTP 429')) {
              recordModelOutcome(model, { status: 'rate_limited', reason: '近期触发限流（HTTP 429）' });
            }
            patchNodeLive({
              ...(liveActivity ? { summary: liveActivity } : {}),
              ...(latestTokenCount > 0 ? { tokenCount: latestTokenCount } : {}),
              ...(qaRounds.length > 0 ? { sessionQaRounds: qaRounds } : {}),
            });
          }
        } catch { /* retry transiently */ }
        const elapsedMs = Date.now() - startedAt;
        const idleMs = Date.now() - lastActivityAt;
        if (elapsedMs < MAX_OBSERVE_WALL_MS && idleMs < 8 * 60 * 1000) {
          pollTimer = setTimeout(() => void pollCompletion(), nextPollDelayMs(elapsedMs));
        } else {
          releaseObserver();
          await patchNode({
            dshTurnState: 'error',
            dshTurnError: '回合耗时较长，已暂停自动轮询；可点击「同步会话结果」拉取最新输出。',
            canvasAnswerLive: false,
          });
        }
      };
      triggerImmediatePoll = () => {
        if (pollTimer) clearTimeout(pollTimer);
        void pollCompletion();
      };
      observerOwnedByPoll = true;
      void pollCompletion();
    } catch (caught) {
      settled = true;
      if (!observerOwnedByPoll) {
        releaseObserver();
      }
      const errText = caught instanceof Error ? caught.message : String(caught);
      if (caught instanceof SessionCarryBlockedError) {
        setSessionCarryBlock(nodeId, caught.info);
      } else {
        recordModelOutcome(model, classifyModelError(errText));
      }
      setNodeTurnTrail(nodeId, []);
      await patchNode({
        dshTurnState: accepted || isResumingSession ? 'error' : 'draft',
        dshTurnError: errText,
        canvasAnswerLive: false,
        ...(!accepted && !isResumingSession ? { dshSessionId: undefined, turnProvenance: undefined } : {}),
      }, false);
      throw caught;
    }
  } finally {
    inFlightTurns.delete(nodeId);
  }
}

export function getNodeChannelOverride(
  data: Pick<WorkbenchNode['data'], 'dshPreset' | 'dshModel' | 'dshReasoningEffort'>,
  defaultPreset: string,
  defaultModel: string,
  defaultReasoningEffort = '',
  locale: WorkbenchLocale = 'zh',
): {
  hasPresetOverride: boolean;
  hasModelOverride: boolean;
  hasReasoningEffortOverride: boolean;
  isOverridden: boolean;
  label: string | null;
} {
  const normalizedDefaultModel = toCanvasModelId(defaultModel);
  const normalizedNodeModel = data.dshModel ? toCanvasModelId(data.dshModel) : undefined;
  const normalizedDefaultEffort = defaultReasoningEffort.trim();
  const normalizedNodeEffort = typeof data.dshReasoningEffort === 'string'
    ? data.dshReasoningEffort.trim()
    : '';
  const hasPresetOverride = Boolean(data.dshPreset && data.dshPreset !== defaultPreset);
  const hasModelOverride = Boolean(normalizedNodeModel && normalizedNodeModel !== normalizedDefaultModel);
  const hasReasoningEffortOverride = Boolean(
    normalizedNodeEffort && normalizedNodeEffort !== normalizedDefaultEffort,
  );
  const isOverridden = hasPresetOverride || hasModelOverride || hasReasoningEffortOverride;
  const presetLabel = hasPresetOverride && data.dshPreset
    ? localizePresetLabel(data.dshPreset, undefined, locale)
    : null;
  const effortLabel = hasReasoningEffortOverride
    ? localizeReasoningEffortLabel(normalizedNodeEffort, undefined, locale)
    : null;
  const label = isOverridden
    ? [presetLabel, hasModelOverride ? normalizedNodeModel : null, effortLabel].filter(Boolean).join(' · ')
    : null;
  return {
    hasPresetOverride,
    hasModelOverride,
    hasReasoningEffortOverride,
    isOverridden,
    label,
  };
}

/**
 * Restore an incomplete/errored/cancelled native dsh node back into an editable draft
 * preserving prompt, preset, model, and incoming edges.
 * Completed Thought Nodes are strictly immutable and always derive a Comparative Replay
 * sibling (`replayOf`) instead of mutating in place.
 */
export function reopenFailedDshDraft(
  nodeId: string,
  options: { openChannelOverride?: boolean } = {},
): string | null {
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject) return null;
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived || node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') return null;
  if (isCompletedThoughtNode(node)) {
    return openComparativeReplayDraft(nodeId, { openChannelOverride: options.openChannelOverride });
  }
  const incomingSources = state.edges
    .filter(edge => edge.target === nodeId && !edge.data.isWatch && !edge.data.isEvidenceLineage)
    .map(edge => edge.source);
  const question = node.data.question || '';
  const now = new Date().toISOString();
  const existingDraft = node.data.questionDraft;
  const restoredDraft = existingDraft
    ? {
      ...existingDraft,
      question,
      branchDraftText: question,
      sourceNodeIds: existingDraft.sourceNodeIds.length > 0 ? existingDraft.sourceNodeIds : incomingSources,
      updatedAt: now,
    }
    : {
      version: 1 as const,
      requestId: nodeId,
      projectId: state.projectId,
      composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
      question,
      branchDraftText: question,
      intent: incomingSources.length > 0 ? 'branch' as const : 'root' as const,
      ...(incomingSources.length > 0
        ? { branchParentNodeId: incomingSources[0] }
        : { branchQuestionText: question }),
      sourceNodeIds: incomingSources,
      sourceSnapshots: [],
      contextText: '',
      createdAt: now,
      updatedAt: now,
    };
  state.updateNodeData(nodeId, {
    questionDraft: restoredDraft,
    dshTurnState: 'draft',
    dshTurnError: undefined,
    dshOverridePrompt: options.openChannelOverride ? true : undefined,
    dshSessionId: undefined,
    dshTurnSeq: undefined,
    importIdentity: undefined,
    importTurn: undefined,
    turnProvenance: undefined,
    toolReadReceipt: undefined,
    canvasAnswerLive: false,
  }, false);
  state.focusNode(nodeId, { draftInput: true });
  return nodeId;
}

/**
 * Pull the latest durable turn state from a node's bound dsh session.
 * Recovers completed answers/charts/artifacts after long runs or reloads without re-sending.
 */
export async function syncDshTurnFromSession(nodeId: string): Promise<'completed' | 'running' | 'ended' | 'missing'> {
  if (inFlightTurns.has(nodeId)) return 'running';
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject) return 'missing';
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  const sessionId = node?.data.dshSessionId;
  if (!node || node.data.archived || !sessionId) return 'missing';

  const log = await readCanvasExecutionLog(sessionId);
  const parsed = parseSessionJsonl(log);
  const targetTurn = (node.data.importIdentity?.requestId
    ? parsed.turns.find(t => t.requestId === node.data.importIdentity?.requestId)
    : undefined)
    ?? (node.data.importTurn
      ? parsed.turns.find(t => t.turn === node.data.importTurn)
      : undefined)
    ?? (typeof node.data.dshTurnSeq === 'number'
      ? parsed.turns.find(t => t.endSeq === node.data.dshTurnSeq)
      : undefined)
    ?? parsed.turns.at(-1)
    ?? null;

  const patchNode = async (patch: Partial<WorkbenchNode['data']>) => {
    await updateCanvasProject(projectId, graph => ({
      ...graph,
      nodes: graph.nodes.map(item => item.id === nodeId
        ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
        : item),
    }));
  };

  if (!targetTurn) return 'missing';
  if (targetTurn.endSeq !== undefined || targetTurn.finished === true) {
    const status = targetTurn.endReason === 'completed' ? 'completed' : 'ended';
    await applyCompletedTurnToNode({
      projectId,
      nodeId,
      sessionId,
      turn: targetTurn,
      status,
      logText: log,
      parsedSession: parsed,
      fallbackBaseline: node.data.revisionBaseline,
      patchNode,
    });
    return status;
  }

  const liveActivity = summarizeRunningTurnActivity(parsed, targetTurn);
  setNodeTurnTrail(nodeId, extractRunningTurnTrail(parsed, targetTurn, 6));
  if (liveActivity?.includes('HTTP 429')) {
    recordModelOutcome(node.data.dshModel, { status: 'rate_limited', reason: '近期触发限流（HTTP 429）' });
  }
  await patchNode({
    dshTurnState: 'running',
    dshTurnError: undefined,
    ...(liveActivity ? { summary: liveActivity } : {}),
    ...(targetTurn.response ? { response: targetTurn.response } : {}),
    canvasAnswerLive: true,
  });
  return 'running';
}

export function canCancelDshTurn(nodeId: string): boolean {
  if (activeTurnControls.has(nodeId)) return true;
  return typeof window !== 'undefined' && typeof window.__dshThoughtDagHost?.canvasExecution?.cancel === 'function';
}

/** Stop an in-flight dsh turn during boundary-confirmed node deletion without writing an error state first. */
export async function stopDshTurnForDeletion(
  nodeId: string,
  fallbackSessionId?: string,
): Promise<{ ok: boolean; error?: string }> {
  const state = useWorkbench.getState();
  const node = state.nodes.find((item) => item.id === nodeId);
  const sessionId = node?.data.dshSessionId ?? fallbackSessionId;
  const active = activeTurnControls.get(nodeId);
  if (active) {
    const res = await active.cancel();
    if (!res.ok) return res;
    active.stopPolling();
    activeTurnControls.delete(nodeId);
    setNodeTurnTrail(nodeId, []);
    return { ok: true };
  }
  if (!sessionId) {
    setNodeTurnTrail(nodeId, []);
    return { ok: true };
  }
  if (typeof window !== 'undefined' && typeof window.__dshThoughtDagHost?.canvasExecution?.cancel === 'function') {
    const res = await window.__dshThoughtDagHost.canvasExecution.cancel(sessionId);
    if (!res.ok) return res;
    setNodeTurnTrail(nodeId, []);
    return { ok: true };
  }
  return { ok: false, error: '当前禾络引擎版本暂不支持画布直停，请先在对话会话停止后再删除' };
}

/** Stop an in-flight dsh turn from the canvas without discarding prior completed tool outputs. */
export async function cancelDshTurn(nodeId: string): Promise<{ ok: boolean; error?: string }> {
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject) {
    return { ok: false, error: '当前画布不可编辑' };
  }
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  const sessionId = node?.data.dshSessionId;
  if (!node || node.data.archived || !sessionId) {
    return { ok: false, error: node?.data.archived ? '已归档节点不可停止生成' : '当前节点尚未绑定运行中的 dsh 会话' };
  }
  const active = activeTurnControls.get(nodeId);
  let res: { ok: boolean; error?: string };
  if (active) {
    res = await active.cancel();
  } else if (typeof window !== 'undefined' && typeof window.__dshThoughtDagHost?.canvasExecution?.cancel === 'function') {
    res = await window.__dshThoughtDagHost.canvasExecution.cancel(sessionId);
  } else {
    return { ok: false, error: '当前禾络引擎版本暂不支持画布直停，请点击「在对话中打开」停止（重启应用后生效）' };
  }
  if (!res.ok) return res;
  active?.stopPolling();
  activeTurnControls.delete(nodeId);
  setNodeTurnTrail(nodeId, []);
  await updateCanvasProject(projectId, graph => ({
    ...graph,
    nodes: graph.nodes.map(item => item.id === nodeId
      ? {
        ...item,
        data: {
          ...item.data,
          dshTurnState: 'error',
          dshTurnError: '已手动停止生成；可点击「继续当前会话」接续，或「重开新会话」。',
          canvasAnswerLive: false,
          modifiedAt: new Date().toISOString(),
        },
      }
      : item),
  }));
  return { ok: true };
}
