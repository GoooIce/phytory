// ADR 0035: Native dsh session routing & single-card Q+A turn execution.
// Canvas nodes can select any dsh host preset (with domain scientific presets
// registered via domain-extensions). Same-mode mainline follow-ups continue
// the parent dsh session; branches fork natively; mode switches or fan-in
// merges create a fresh session with explicit wired context.

import { useWorkbench } from '../store.ts';
import type { WorkbenchNode } from './model.ts';
import { isCompletedThoughtNode, isContextEdge } from './model.ts';
import { openComparativeReplayDraft } from './canvas-draft-store.ts';
import type { MaterialsHost } from './materials/host.ts';
import {
  createSessionLogDecoder,
  parseSessionJsonl,
  type ParsedSession,
  type SessionActivitySummary,
  type SessionTurn,
} from './session-turns.ts';
import { toCanvasModelId } from './dsh-model-id.ts';
import { classifyModelError, recordModelOutcome } from './dsh-model-health.ts';
import {
  listModels,
  mountDynamicDomainSkills,
  type CanvasHostObserver,
  type CanvasHostSnapshot,
  type DshPresetOption,
  type HostModel,
  type HostModelCatalog,
} from './host-bridge.ts';
import {
  classifyLocalPreMount,
  isBuiltinPresetId,
  toDynamicSkillMountRecord,
  turnMountStateFromResult,
} from './domain-mode-mounting.ts';
import {
  localizePresetLabel,
  localizePresetOption,
  localizeReasoningEffortLabel,
} from './execution-channel.ts';
import type { WorkbenchLocale } from './settings.ts';
import { getDomainPresets, isScientificPreset } from './domain-extensions.ts';
import { extractSessionQaRounds, type SessionQaRound } from './session-qa-rounds.ts';
import type { ResearchQuestionAnswer, ResearchQuestionReply } from './canvas-question.ts';
import { estimateSessionTokensFromLog } from './smart-zone.ts';
import { observeExecution } from './execution-observation.ts';
import { createDefaultTurnLifecyclePorts } from './thought-turn-adapters.ts';
import {
  answerTurnLiveQuestion,
  applyPreparedMaterialPatches,
  applyPreparedUsedEdgePlan,
  cancelTurnLiveQuestion,
  DEFAULT_DSH_PRESET,
  finalizeDshTurnCompletion,
  isTurnContextWritable,
  isTurnTargetWritable,
  prepareThoughtTurnDispatch,
  resolveTurnSessionStrategy,
  SessionCarryBlockedError,
  type PrepareThoughtTurnInput,
  type PreparedThoughtTurn,
  type SessionCarryBlockedInfo,
  type SessionCarryBlockReasonCode,
  type TurnLifecyclePorts,
  type TurnSessionStrategy,
} from './thought-turn-lifecycle.ts';

export {
  DEFAULT_DSH_PRESET,
  resolveTurnSessionStrategy,
  SessionCarryBlockedError,
  type SessionCarryBlockedInfo,
  type SessionCarryBlockReasonCode,
  type TurnSessionStrategy,
};

export const FALLBACK_DSH_PRESETS: ReadonlyArray<DshPresetOption> = [
  {
    id: 'standard',
    name: '标准模式',
    description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
    isDefault: true,
  },
  {
    id: 'ptc',
    name: 'PTC 模式',
    description: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  },
  {
    id: 'minimal',
    name: '极简模式',
    description: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  },
  {
    id: 'cordis',
    name: '创造模式',
    description: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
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
        const seen = new Set<string>();
        const merged: DshPresetOption[] = [];
        for (const preset of [...list, ...getDomainPresets()]) {
          if (!preset || typeof preset.id !== 'string' || !preset.id.trim() || seen.has(preset.id)) continue;
          seen.add(preset.id);
          merged.push(localizePresetOption(preset, locale));
        }
        // Keep canonical built-in ordering, followed by domain modes.
        const builtinOrder = ['standard', 'ptc', 'minimal', 'cordis'];
        const rank = (id: string) => {
          const idx = builtinOrder.indexOf(id);
          if (idx >= 0) return idx;
          return isScientificPreset(id) ? 10 : 20;
        };
        return merged.sort((a, b) => rank(a.id) - rank(b.id));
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
  options?: { ports?: TurnLifecyclePorts },
): Promise<void> {
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(ctx, ctx.projectId ?? '', nodeId)) {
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
    const res = await answerTurnLiveQuestion(
      {
        projectId: ctx.projectId!,
        nodeId,
        sessionId: entry.state.sessionId,
        key,
        callId,
        observer: entry.observer,
        existingReplies: entry.state.replies,
        parsedSession: entry.parsedSession,
        logText: entry.logText,
        activeInteraction: entry.state.interaction,
      },
      answers,
      { graph: ports.graph },
    );
    updateLiveQaForNode(nodeId, { replies: res.replies, interaction: null });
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
  options?: { ports?: TurnLifecyclePorts },
): Promise<void> {
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(ctx, ctx.projectId ?? '', nodeId)) {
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
    const qs = entry.state.interaction?.questions ?? [];
    const res = await cancelTurnLiveQuestion(
      {
        projectId: ctx.projectId!,
        nodeId,
        sessionId: entry.state.sessionId,
        key,
        callId,
        observer: entry.observer,
        existingReplies: entry.state.replies,
        parsedSession: entry.parsedSession,
        logText: entry.logText,
        activeInteraction: entry.state.interaction,
      },
      qs,
      { graph: ports.graph },
    );
    updateLiveQaForNode(nodeId, { replies: res.replies, interaction: null });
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

class TurnTargetNotWritableError extends Error {
  constructor(message = '当前画布或节点不可编辑，未发送') {
    super(message);
    this.name = 'TurnTargetNotWritableError';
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
    quickTaskId?: string | null;
    workspaceSignals?: readonly string[];
    resumeSessionId?: string;
    preserveQuestion?: boolean;
    cwd?: string;
    materialsHost?: MaterialsHost;
    ports?: TurnLifecyclePorts;
    preprepared?: PreparedThoughtTurn;
    sourceNodeIds?: string[];
    preReconciledReferences?: PrepareThoughtTurnInput['preReconciledReferences'];
  },
): Promise<void> {
  const question = rawQuestion.trim();
  if (!question) throw new Error('请输入问题内容');
  if (inFlightTurns.has(nodeId)) {
    throw new Error('该节点正在执行中，请勿重复提交');
  }

  const basePorts = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ports: TurnLifecyclePorts = options?.materialsHost
    ? { ...basePorts, materials: options.materialsHost }
    : basePorts;

  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) {
    throw new Error('请先打开可编辑画布');
  }
  const projectId = ctx.projectId!;
  const node = ctx.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived) throw new Error(node?.data.archived ? '已归档节点不可继续运行' : '目标节点已不存在');
  if (node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') {
    throw new Error('该节点正在执行中，请勿重复提交');
  }
  if (isCompletedThoughtNode(node)) {
    throw new Error('已完成思维节点不可原地重跑，请使用「对照重跑」派生新节点');
  }

  inFlightTurns.add(nodeId);
  try {
    const sourceNodeIds = options?.sourceNodeIds ?? (node.data.questionDraft?.sourceNodeIds ?? ctx.edges
      .filter(edge => edge.target === nodeId && isContextEdge(edge))
      .map(edge => edge.source));

    let prepared: PreparedThoughtTurn;
    try {
      prepared = options?.preprepared ?? await prepareThoughtTurnDispatch(
        {
          track: 'dsh',
          projectId,
          nodeId,
          rawQuestion,
          sourceNodeIds,
          preset: options?.preset,
          model: options?.model,
          reasoningEffort: options?.reasoningEffort,
          resumeSessionId: options?.resumeSessionId,
          preserveQuestion: options?.preserveQuestion,
          cwd: options?.cwd,
          ...(options?.preReconciledReferences ? { preReconciledReferences: options.preReconciledReferences } : {}),
        },
        ports,
      );
    } catch (prepErr) {
      if (prepErr instanceof SessionCarryBlockedError) {
        setSessionCarryBlock(nodeId, prepErr.info);
      }
      throw prepErr;
    }

    if (ports.host.isAvailable && !ports.host.isAvailable()) {
      throw new Error('当前宿主不支持原生画布执行');
    }

    const {
      isResumingSession,
      resumeSessionId: resumeSid,
      strategy,
      workspaceId,
      preset,
      model,
      reasoningEffort,
      promptText,
      displayQuestion,
      turnProvenance,
      researchSendSnapshot,
    } = prepared;

    // Fast in-memory patch for 60fps streaming deltas (#118 TOCTOU guarded in port).
    const patchNodeLive = (patch: Partial<WorkbenchNode['data']>) => {
      ports.graph.patchNodeDataLive(projectId, nodeId, patch);
    };

    // Durable persisted patch for turn lifecycle transitions (start / waiting / completed / error).
    let appliedMaterialPatches = false;
    const patchNode = async (patch: Partial<WorkbenchNode['data']>, markEdges = false): Promise<boolean> => {
      return ports.graph.updateProjectGraph(projectId, graph => {
        const target = graph.nodes.find(item => item.id === nodeId);
        if (!target || target.data.archived) return null;
        let nextNodes = !appliedMaterialPatches && prepared.materialNodePatches.size > 0
          ? applyPreparedMaterialPatches(graph.nodes, prepared.materialNodePatches)
          : graph.nodes;
        appliedMaterialPatches = true;
        const now = new Date().toISOString();
        nextNodes = nextNodes.map(item => (item.id === nodeId
          ? { ...item, data: { ...item.data, ...patch, modifiedAt: now } }
          : item));
        const nextEdges = markEdges
          ? applyPreparedUsedEdgePlan(graph.edges, nextNodes, nodeId, prepared.usedEdgePlan)
          : graph.edges;
        return {
          ...graph,
          nodes: nextNodes,
          edges: nextEdges,
        };
      });
    };

    const startedPatch = await patchNode({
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
      ...(isResumingSession ? {} : { dynamicSkillMount: undefined }),
      ...(researchSendSnapshot ? { researchSendSnapshot } : {}),
    }, false);
    if (!startedPatch) {
      throw new TurnTargetNotWritableError('当前画布或节点不可编辑，未发送');
    }

    let sessionId: string;
    let accepted = false;
    let observerOwnedByPoll = false;
    let settled = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let observer: CanvasHostObserver | undefined;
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
      const createdFreshSession = !resumeSid && strategy?.kind !== 'continue';
      if (resumeSid) {
        sessionId = resumeSid;
      } else if (strategy?.kind === 'continue') {
        sessionId = strategy.sessionId;
      } else if (strategy?.kind === 'fork') {
        const canFork = ports.host.supportsFork ? ports.host.supportsFork() : Boolean(ports.host.forkSession);
        if (!canFork || !ports.host.forkSession) {
          throw new SessionCarryBlockedError({
            reasonCode: 'fork-failed',
            reason: '当前宿主不支持原生会话分叉（fork），未静默新建空会话；请改用「仅引输出」发送。',
            carryParentId: strategy.carryParentId,
            canFallbackToOutputCitation: true,
          });
        }
        try {
          sessionId = await ports.host.forkSession({ sessionId: strategy.parentSessionId, atSeq: strategy.atSeq });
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
        sessionId = await ports.host.createSession({
          track: 'dsh',
          agentPreset: preset,
          workspaceId,
          ...(customCwd ? { cwd: customCwd } : {}),
        });
      }

      const abortIfNotWritable = async () => {
        if (isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) return;
        if (createdFreshSession) {
          try { await ports.host.cancelSession?.(sessionId); } catch { /* best-effort */ }
        }
        throw new TurnTargetNotWritableError('当前画布或节点状态已变更，未发送');
      };

      await abortIfNotWritable();

      let activeRequestId = '';
      let latestLiveText = '';
      let latestTokenCount = node.data.tokenCount ?? 0;
      let sawRunning = false;
      let triggerImmediatePoll: (() => void) | null = null;

      try {
        observer = await ports.host.observeSession(sessionId, snapshot => {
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
      await abortIfNotWritable();
      if (!(await patchNode({ dshSessionId: sessionId }))) {
        if (createdFreshSession) {
          try { await ports.host.cancelSession?.(sessionId); } catch { /* best-effort */ }
        }
        throw new TurnTargetNotWritableError('当前画布或节点状态已变更，未发送');
      }
      updateLiveQaForNode(nodeId, { sessionId, observer });

      // ADR-0018/0019: Per-turn Domain Mode dynamic skill mounting (strictly fail-open;
      // builtin presets skip with 0ms and zero network calls).
      const preMount = classifyLocalPreMount({
        agentPreset: preset,
        prompt: displayQuestion,
        quickTaskId: options?.quickTaskId,
      });
      const abortOnUnwritableMountPatch = async () => {
        if (createdFreshSession) {
          try { await ports.host.cancelSession?.(sessionId); } catch { /* best-effort */ }
        }
        throw new TurnTargetNotWritableError('当前画布或节点状态已变更，未发送');
      };
      if (preMount.immediate) {
        if (preMount.turn.phase !== 'idle') {
          if (!(await patchNode({ dynamicSkillMount: toDynamicSkillMountRecord(preMount.turn) }, false))) {
            await abortOnUnwritableMountPatch();
          }
        }
        if (preMount.turn.routeKind === 'explicit_slash' && !isBuiltinPresetId(preset)) {
          const explicitRes = await mountDynamicDomainSkills({
            agentPreset: preset,
            prompt: promptText,
            sessionId,
            workspaceId,
            ...(options?.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
          });
          await abortIfNotWritable();
          // Always reconcile optimistic /cmd capsule with the host's authoritative outcome
          // (so skipped/none/fail_open clears stale optimistic capsules cleanly).
          if (!(await patchNode({
            dynamicSkillMount: toDynamicSkillMountRecord(turnMountStateFromResult(explicitRes)),
          }, false))) {
            await abortOnUnwritableMountPatch();
          }
        }
      } else {
        patchNodeLive({ dynamicSkillMount: toDynamicSkillMountRecord(preMount.turn) });
        const mountRes = await mountDynamicDomainSkills({
          agentPreset: preset,
          prompt: promptText,
          sessionId,
          quickTaskId: preMount.turn.quickTaskId,
          workspaceId,
          ...(options?.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
        });
        await abortIfNotWritable();
        const nextMountRecord = (isResumingSession && mountRes.phase === 'fail_open' && node.data.dynamicSkillMount)
          ? node.data.dynamicSkillMount
          : toDynamicSkillMountRecord(turnMountStateFromResult(mountRes));
        if (!(await patchNode({
          dynamicSkillMount: nextMountRecord,
        }, false))) {
          await abortOnUnwritableMountPatch();
        }
      }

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
          if (ports.host.cancelSession) return ports.host.cancelSession(sessionId);
          return { ok: false, error: '当前禾络引擎版本暂不支持画布直停，请在对话会话页点击停止（重启应用后生效）' };
        },
        stopPolling: releaseObserver,
      });

      const startedAt = Date.now();
      let lastLogLen = 0;
      let lastActivityAt = startedAt;
      let incrementalSeq = 0;
      let headerFed = false;
      let incrementalSupported = Boolean(ports.host.readSessionEventsSince);
      const decoder = createSessionLogDecoder();
      const pollCompletion = async () => {
        if (settled) return;
        try {
          let parsedSession: ParsedSession;
          let fallbackLogText: string | undefined;
          if (incrementalSupported && ports.host.readSessionEventsSince) {
            const delta = await ports.host.readSessionEventsSince(sessionId, incrementalSeq).catch(() => null);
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
              const fullLog = await ports.host.readSessionLog(sessionId);
              if (fullLog.length !== lastLogLen) {
                lastLogLen = fullLog.length;
                lastActivityAt = Date.now();
              }
              fallbackLogText = fullLog;
              parsedSession = parseSessionJsonl(fullLog);
            }
          } else {
            const fullLog = await ports.host.readSessionLog(sessionId);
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
            setNodeTurnTrail(nodeId, []);
            const qaEntry = liveQaByNode.get(nodeId);
            await finalizeDshTurnCompletion(
              {
                projectId,
                nodeId,
                sessionId,
                workspaceId,
                requestId: activeRequestId || turn?.requestId,
                turn,
                status: obs.status,
                latestLiveText,
                logText: fallbackLogText ?? qaEntry?.logText,
                parsedSession: parsedSession ?? qaEntry?.parsedSession ?? null,
                tokenCount: latestTokenCount,
                fallbackBaseline: node.data.revisionBaseline,
                replies: qaEntry?.state.replies,
              },
              ports,
            );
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
          if (isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
            await patchNode({
              dshTurnState: 'error',
              dshTurnError: '回合耗时较长，已暂停自动轮询；可点击「同步会话结果」拉取最新输出。',
              canvasAnswerLive: false,
            });
          }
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
      } else if (!(caught instanceof TurnTargetNotWritableError)) {
        recordModelOutcome(model, classifyModelError(errText));
      }
      setNodeTurnTrail(nodeId, []);
      if (isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
        await patchNode({
          dshTurnState: accepted || isResumingSession ? 'error' : 'draft',
          dshTurnError: errText,
          canvasAnswerLive: false,
          ...(!accepted && !isResumingSession ? { dshSessionId: undefined, turnProvenance: undefined } : {}),
        }, false);
      }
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
  if (!state.ready || !state.projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject || state.projectRecovery !== null) return null;
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived || node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') return null;
  if (isCompletedThoughtNode(node)) {
    return openComparativeReplayDraft(nodeId, { openChannelOverride: options.openChannelOverride });
  }
  const incomingSources = state.edges
    .filter(edge => edge.target === nodeId && isContextEdge(edge))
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
export async function syncDshTurnFromSession(
  nodeId: string,
  options?: { ports?: TurnLifecyclePorts },
): Promise<'completed' | 'running' | 'ended' | 'missing'> {
  if (inFlightTurns.has(nodeId)) return 'running';
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) return 'missing';
  const projectId = ctx.projectId!;
  const node = ctx.nodes.find(item => item.id === nodeId);
  const sessionId = node?.data.dshSessionId;
  if (!node || node.data.archived || !sessionId) return 'missing';

  const log = await ports.host.readSessionLog(sessionId);
  const latestCtx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(latestCtx, projectId, nodeId)) return 'missing';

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

  if (!targetTurn) return 'missing';
  if (targetTurn.endSeq !== undefined || targetTurn.finished === true) {
    const status = targetTurn.endReason === 'completed' ? 'completed' : 'ended';
    setNodeTurnTrail(nodeId, []);
    await finalizeDshTurnCompletion(
      {
        projectId,
        nodeId,
        sessionId,
        turn: targetTurn,
        status,
        logText: log,
        parsedSession: parsed,
        fallbackBaseline: node.data.revisionBaseline,
        replies: liveQaByNode.get(nodeId)?.state.replies,
      },
      ports,
    );
    return status;
  }

  const liveActivity = summarizeRunningTurnActivity(parsed, targetTurn);
  setNodeTurnTrail(nodeId, extractRunningTurnTrail(parsed, targetTurn, 6));
  if (liveActivity?.includes('HTTP 429')) {
    recordModelOutcome(node.data.dshModel, { status: 'rate_limited', reason: '近期触发限流（HTTP 429）' });
  }
  await ports.graph.updateProjectGraph(projectId, graph => {
    const target = graph.nodes.find(item => item.id === nodeId);
    if (!target || target.data.archived) return null;
    return {
      ...graph,
      nodes: graph.nodes.map(item => (item.id === nodeId
        ? {
          ...item,
          data: {
            ...item.data,
            dshTurnState: 'running',
            dshTurnError: undefined,
            ...(liveActivity ? { summary: liveActivity } : {}),
            ...(targetTurn.response ? { response: targetTurn.response } : {}),
            canvasAnswerLive: true,
            modifiedAt: new Date().toISOString(),
          },
        }
        : item)),
    };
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
export async function cancelDshTurn(
  nodeId: string,
  options?: { ports?: TurnLifecyclePorts },
): Promise<{ ok: boolean; error?: string }> {
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) {
    return { ok: false, error: '当前画布不可编辑' };
  }
  const projectId = ctx.projectId!;
  const node = ctx.nodes.find(item => item.id === nodeId);
  const sessionId = node?.data.dshSessionId;
  if (!node || node.data.archived || !sessionId) {
    return { ok: false, error: node?.data.archived ? '已归档节点不可停止生成' : '当前节点尚未绑定运行中的 dsh 会话' };
  }
  const active = activeTurnControls.get(nodeId);
  let res: { ok: boolean; error?: string };
  if (active) {
    res = await active.cancel();
  } else if (ports.host.cancelSession) {
    res = await ports.host.cancelSession(sessionId);
  } else {
    return { ok: false, error: '当前禾络引擎版本暂不支持画布直停，请点击「在对话中打开」停止（重启应用后生效）' };
  }
  if (!res.ok) return res;
  active?.stopPolling();
  activeTurnControls.delete(nodeId);
  setNodeTurnTrail(nodeId, []);

  // Post-await #118 TOCTOU check before graph mutation
  const latestCtx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(latestCtx, projectId, nodeId)) {
    return { ok: true };
  }
  await ports.graph.updateProjectGraph(projectId, graph => {
    const target = graph.nodes.find(item => item.id === nodeId);
    if (!target || target.data.archived) return null;
    return {
      ...graph,
      nodes: graph.nodes.map(item => (item.id === nodeId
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
        : item)),
    };
  });
  return { ok: true };
}
