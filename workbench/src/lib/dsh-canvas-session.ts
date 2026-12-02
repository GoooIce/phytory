// ADR 0035: Native dsh session routing & single-card Q+A turn execution.
// Canvas nodes can select any dsh host preset (with domain scientific presets
// registered via domain-extensions). Same-mode mainline follow-ups continue
// the parent dsh session; branches fork natively; mode switches or fan-in
// merges create a fresh session with explicit wired context.

import { useWorkbench, updateCanvasProject } from '../store.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import { isContentKind } from './model.ts';
import { compileExecutionContext } from './execution-context.ts';
import { markUsedReferenceEdges } from './materials/context-summary.ts';
import { prepareResearchSubmission, type ResearchSubmissionSnapshot } from './research-submission.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { resolveArtifactWorkspaceId } from './materials/mount-workspace-artifact.ts';
import { readCanvasExecutionLog } from './canvas-execution.ts';
import { observeExecution } from './execution-observation.ts';
import { evidenceForTurn, identityForTurn, parseSessionJsonl, type SessionTurn } from './session-turns.ts';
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

export type TurnSessionStrategy =
  | { kind: 'continue'; sessionId: string; preset: string; compileContext: false }
  | { kind: 'fork'; parentSessionId: string; atSeq?: number; preset: string; compileContext: false }
  | { kind: 'create'; preset: string; compileContext: boolean };

/** Pure routing law (ADR 0035 §2.2):
 *  - Single parent turn with same preset, no extra cross-references, and no
 *    earlier sibling continuing that same session -> continue parent session.
 *  - Same as above, but parent already has another child using that session ->
 *    fork natively at parent turn seq.
 *  - Root node, mode switch, material-only parent, or multi-source fan-in ->
 *    create a fresh dsh session (compiling wired context when sources exist). */
export function resolveTurnSessionStrategy(input: {
  nodeId: string;
  targetPreset: string;
  sourceNodeIds: string[];
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  forceFork?: boolean;
}): TurnSessionStrategy {
  const { nodeId, targetPreset, sourceNodeIds, nodes, edges, forceFork } = input;
  const preset = targetPreset.trim() || DEFAULT_DSH_PRESET;
  const uniqueSources = [...new Set(sourceNodeIds)].filter(id => id !== nodeId);
  if (uniqueSources.length === 0) {
    return { kind: 'create', preset, compileContext: false };
  }
  if (uniqueSources.length > 1) {
    return { kind: 'create', preset, compileContext: true };
  }
  const parent = nodes.find(node => node.id === uniqueSources[0] && !node.data.archived);
  if (!parent || isContentKind(parent.data.kind)) {
    return { kind: 'create', preset, compileContext: true };
  }
  const parentSessionId = parent.data.dshSessionId
    ?? parent.data.canvasExecution?.sessionId
    ?? parent.data.importSessionId
    ?? parent.data.researchSessionId;
  const defaultScientificPreset = getDomainPresets().find((entry) => entry.scientific)?.id ?? DEFAULT_DSH_PRESET;
  const parentPreset = parent.data.dshPreset
    ?? (parent.data.questionDraft?.researchGoal
      ? defaultScientificPreset
      : undefined);
  if (!parentSessionId || !parentPreset || parentPreset !== preset) {
    return { kind: 'create', preset, compileContext: true };
  }
  // Check whether any extra cross-link reference enters this node.
  const hasExtraRef = edges.some(edge => edge.target === nodeId && edge.data.isCrossLink === true && edge.source !== parent.id);
  if (hasExtraRef) {
    return { kind: 'create', preset, compileContext: true };
  }
  // If another sibling already continued this parent's session, fork instead of colliding.
  const otherChildUsingSession = nodes.some(candidate =>
    candidate.id !== nodeId
    && candidate.id !== parent.id
    && !candidate.data.archived
    && (candidate.data.dshSessionId === parentSessionId
      || edges.some(edge => edge.source === parent.id && edge.target === candidate.id && !edge.data.isCrossLink && !edge.data.isWatch
        && Boolean(candidate.data.dshSessionId || candidate.data.canvasExecution || candidate.data.response))),
  );
  if (forceFork === true || otherChildUsingSession) {
    const atSeq = parent.data.dshTurnSeq ?? parent.data.canvasExecution?.endSeq;
    return { kind: 'fork', parentSessionId, ...(typeof atSeq === 'number' ? { atSeq } : {}), preset, compileContext: false };
  }
  return { kind: 'continue', sessionId: parentSessionId, preset, compileContext: false };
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
    replies?: ResearchQuestionReply[];
  },
): SessionQaRound[] {
  const prev = liveQaByNode.get(nodeId);
  const sessionId = patch.sessionId ?? prev?.state.sessionId ?? '';
  const interaction = patch.interaction !== undefined ? patch.interaction : (prev?.state.interaction ?? null);
  const logText = patch.logText !== undefined ? patch.logText : (prev?.logText ?? '');
  const replies = patch.replies ?? prev?.state.replies ?? [];
  const rounds = extractSessionQaRounds({
    log: logText,
    activeInteraction: interaction,
    replies,
    sessionId,
  });
  liveQaByNode.set(nodeId, {
    observer: patch.observer ?? prev?.observer,
    logText,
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
    const wb = useWorkbench.getState();
    wb.updateNodeData(nodeId, { sessionQaRounds: rounds, dshTurnState: 'running' }, false);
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
    const wb = useWorkbench.getState();
    wb.updateNodeData(nodeId, { sessionQaRounds: rounds, dshTurnState: 'running' }, false);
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

/** Extract the latest tool calls for the active turn so users can see recent steps without leaving the canvas. */
export function extractRunningTurnTrail(log: string, turn?: SessionTurn | null, limit = 6): RunningTurnTrailEntry[] {
  let step = 0;
  const startSeq = turn?.startSeq ?? 0;
  const entries: RunningTurnTrailEntry[] = [];
  const byCallId = new Map<string, RunningTurnTrailEntry>();
  for (const rawLine of log.split('\n')) {
    if (!rawLine.trim()) continue;
    let ev: { seq?: number; type?: string; data?: Record<string, unknown> };
    try { ev = JSON.parse(rawLine); } catch { continue; }
    if (typeof ev.seq === 'number' && ev.seq < startSeq) continue;
    if (ev.type === 'step/start') {
      step += 1;
    } else if (ev.type === 'tool/call' && typeof ev.data?.name === 'string') {
      const detail = extractToolDetail(ev.data) ?? undefined;
      const entry: RunningTurnTrailEntry = {
        seq: typeof ev.seq === 'number' ? ev.seq : entries.length + 1,
        step: Math.max(1, step),
        tool: ev.data.name,
        ...(detail ? { detail } : {}),
        status: 'running',
      };
      entries.push(entry);
      if (typeof ev.data.callId === 'string' && ev.data.callId) {
        byCallId.set(ev.data.callId, entry);
      }
    } else if (ev.type === 'tool/result') {
      const msg = ev.data?.message as { source?: { callId?: unknown } } | undefined;
      const callId = typeof ev.data?.callId === 'string'
        ? ev.data.callId
        : (typeof msg?.source?.callId === 'string' ? msg.source.callId : null);
      const matched = callId ? byCallId.get(callId) : undefined;
      if (matched) {
        matched.status = 'done';
      } else {
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          if (entries[i].status === 'running') {
            entries[i].status = 'done';
            break;
          }
        }
      }
    }
  }
  return entries.slice(-Math.max(1, limit));
}

function extractToolDetail(data: Record<string, unknown>): string | null {
  const rawArgs = data.arguments ?? data.args ?? data.input;
  let parsed: Record<string, unknown> | null = null;
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    parsed = rawArgs as Record<string, unknown>;
  } else if (typeof rawArgs === 'string' && rawArgs.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(rawArgs);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj as Record<string, unknown>;
    } catch { /* ignore malformed partial JSON */ }
  }
  const candidate = (typeof data.description === 'string' && data.description.trim())
    || (typeof parsed?.description === 'string' && parsed.description.trim())
    || (typeof parsed?.path === 'string' && parsed.path.trim().split('/').pop())
    || (typeof parsed?.file_path === 'string' && parsed.file_path.trim().split('/').pop())
    || null;
  if (!candidate) return null;
  const clean = candidate.replace(/\s+/g, ' ').trim();
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean;
}

function extractRetryHint(data?: Record<string, unknown>): string | null {
  if (!data) return null;
  const errObj = data.error && typeof data.error === 'object' ? data.error as Record<string, unknown> : null;
  const raw = (typeof data.error === 'string' ? data.error : null)
    ?? (typeof errObj?.message === 'string' ? errObj.message : null)
    ?? (typeof data.message === 'string' ? data.message : null)
    ?? (typeof data.reason === 'string' ? data.reason : null);
  if (!raw) return null;
  const httpMatch = raw.match(/\bHTTP\s*(\d{3})\b/i);
  if (httpMatch) return `HTTP ${httpMatch[1]}`;
  const clean = raw.replace(/\s+/g, ' ').trim();
  return clean.length > 40 ? `${clean.slice(0, 39)}…` : clean;
}

/** Summarize the latest live tool/step activity from a running dsh JSONL log. */
export function summarizeRunningTurnActivity(log: string, turn?: SessionTurn | null): string | null {
  let step = 0;
  let lastTool: string | null = null;
  let lastToolDetail: string | null = null;
  let completedTools = 0;
  let pendingTool: string | null = null;
  let pendingToolDetail: string | null = null;
  let activeRetry: number | null = null;
  let activeRetryHint: string | null = null;
  const startSeq = turn?.startSeq ?? 0;
  for (const rawLine of log.split('\n')) {
    if (!rawLine.trim()) continue;
    let ev: { seq?: number; type?: string; data?: Record<string, unknown> };
    try { ev = JSON.parse(rawLine); } catch { continue; }
    if (typeof ev.seq === 'number' && ev.seq < startSeq) continue;
    if (ev.type === 'step/start') {
      step += 1;
      activeRetry = null;
      activeRetryHint = null;
    } else if (ev.type === 'tool/call' && typeof ev.data?.name === 'string') {
      lastTool = ev.data.name;
      lastToolDetail = extractToolDetail(ev.data);
      pendingTool = ev.data.name;
      pendingToolDetail = lastToolDetail;
      activeRetry = null;
      activeRetryHint = null;
    } else if (ev.type === 'tool/result') {
      pendingTool = null;
      pendingToolDetail = null;
      completedTools += 1;
      activeRetry = null;
      activeRetryHint = null;
    } else if (ev.type === 'assistant/message') {
      activeRetry = null;
      activeRetryHint = null;
    } else if (ev.type === 'llm/retry') {
      activeRetry = typeof ev.data?.retry === 'number' ? ev.data.retry : 1;
      activeRetryHint = extractRetryHint(ev.data);
    }
  }
  if (activeRetry !== null) {
    const hint = activeRetryHint ? `（${activeRetryHint}）` : '';
    return `第 ${Math.max(1, step)} 步 · 模型请求波动${hint}，正在第 ${activeRetry} 次自动重试…`;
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
  tokenCount?: number;
  fallbackBaseline?: WorkbenchNode['data']['revisionBaseline'];
  patchNode: (patch: Partial<WorkbenchNode['data']>, markEdges?: boolean) => Promise<void>;
}): Promise<void> {
  const { projectId, nodeId, sessionId, workspaceId, turn, status, latestLiveText = '', logText, tokenCount, fallbackBaseline, patchNode } = input;
  const projected = turn ? evidenceForTurn(turn, sessionId) : null;
  const analysisCharts = turn ? extractAnalysisChartsFromTurn(turn) : [];
  const phytoryRouteCards = turn ? extractPhytoryRouteCardsFromToolCalls(turn.tools) : [];
  const qaEntry = liveQaByNode.get(nodeId);
  const completedRounds = logText || qaEntry
    ? extractSessionQaRounds({
      log: logText ?? qaEntry?.logText ?? '',
      activeInteraction: null,
      replies: qaEntry?.state.replies ?? [],
      sessionId,
    })
    : [];
  const computedTokens = Math.max(
    tokenCount ?? 0,
    estimateSessionTokensFromLog(logText),
  );
  const academic = turn
    ? extractAcademicCardsFromTurn(turn)
    : { literatureAudits: [], paperReviews: [], academicArtifacts: [] };
  const currentNodeData = useWorkbench.getState().nodes.find(item => item.id === nodeId)?.data;
  const existingArtifacts = currentNodeData?.academicArtifacts;
  const mergedArtifacts = mergeAcademicArtifacts(existingArtifacts, academic.academicArtifacts);
  const logDomainReceipts = extractDomainReceiptsFromLog(logText ?? qaEntry?.logText ?? '');
  const mergedDomainReceipts = logDomainReceipts.length > 0
    ? mergeDomainReceipts(currentNodeData?.domainDocReceipts, logDomainReceipts)
    : currentNodeData?.domainDocReceipts;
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
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.switchingProject) {
    throw new Error('请先打开可编辑画布');
  }
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node) throw new Error('目标节点已不存在');
  if (node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') {
    throw new Error('该节点正在执行中，请勿重复提交');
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
    const strategy: TurnSessionStrategy = resumeSid
      ? { kind: 'continue', sessionId: resumeSid, preset, compileContext: false }
      : resolveTurnSessionStrategy({
        nodeId,
        targetPreset: preset,
        sourceNodeIds,
        nodes: state.nodes,
        edges: state.edges,
        forceFork: node.data.forceFork,
      });

    const workspaceId = node.data.questionDraft?.workspaceId
      ?? inheritedCanvasWorkspace(projectId, sourceNodeIds, state.nodes)
      ?? undefined;

    // Prepare prompt text: only compile wired context when creating a new session
    // (continuing/forking natively preserves session history).
    let promptText = question;
    let researchSendSnapshot: ResearchSubmissionSnapshot | undefined;
    let consumedSourceIds: string[] = [];
    if (strategy.compileContext && sourceNodeIds.length > 0) {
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
        const wb = useWorkbench.getState();
        if (wb.projectId === projectId) {
          const origById = new Map(materialNodes.map(item => [item.id, item]));
          for (const updated of prepared.updatedNodes) {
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
        }
      }
    } else if (workspaceId && strategy.kind === 'create') {
      const prepared = await prepareResearchSubmission(promptText, [], [], workspaceId, undefined, { projectId });
      promptText = prepared.text;
      researchSendSnapshot = prepared.snapshot;
    }

    if (role && strategy.kind === 'create') {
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
    const mainParentTurnId = node.data.questionDraft?.branchParentNodeId ?? sourceNodeIds[0];
    const patchNode = async (patch: Partial<WorkbenchNode['data']>, markEdges = false) => {
      await updateCanvasProject(projectId, graph => ({
        ...graph,
        nodes: graph.nodes.map(item => item.id === nodeId
          ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
          : item),
        ...(markEdges ? {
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
      if (strategy.kind === 'continue') {
        sessionId = strategy.sessionId;
      } else if (strategy.kind === 'fork' && adapter.fork) {
        try {
          sessionId = await adapter.fork({ sessionId: strategy.parentSessionId, atSeq: strategy.atSeq });
        } catch {
          // Fallback cleanly to a fresh session with compiled context if host fork rejects.
          sessionId = await adapter.create({ agentPreset: preset, workspaceId, ...(customCwd ? { cwd: customCwd } : {}) });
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
        throw new Error(result.error ?? '宿主拒绝了本次请求');
      }

      accepted = true;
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
      let incrementalLines: string[] = [];
      let incrementalSupported = true;
      const pollCompletion = async () => {
        if (settled) return;
        try {
          let log = '';
          if (incrementalSupported) {
            const delta = await readSessionEventsSince(sessionId, incrementalSeq).catch(() => null);
            if (delta?.ok) {
              if (incrementalLines.length === 0 && delta.header) {
                incrementalLines.push(JSON.stringify(delta.header));
              }
              for (const ev of delta.events) {
                incrementalLines.push(JSON.stringify(ev));
              }
              incrementalSeq = Math.max(incrementalSeq, delta.nextSeq);
              if (delta.totalTokens > latestTokenCount) {
                latestTokenCount = delta.totalTokens;
              }
              log = incrementalLines.join('\n');
            } else {
              incrementalSupported = false;
              incrementalLines = [];
              log = await readCanvasExecutionLog(sessionId);
            }
          } else {
            log = await readCanvasExecutionLog(sessionId);
          }

          const logTokens = estimateSessionTokensFromLog(log);
          if (logTokens > latestTokenCount) latestTokenCount = logTokens;

          if (log.length !== lastLogLen) {
            lastLogLen = log.length;
            lastActivityAt = Date.now();
          }
          const qaRounds = updateLiveQaForNode(nodeId, { sessionId, logText: log });
          const obs = observeExecution(log, activeRequestId);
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
              logText: log,
              tokenCount: latestTokenCount,
              fallbackBaseline: node.data.revisionBaseline,
              patchNode,
            });
            return;
          }
          const liveActivity = summarizeRunningTurnActivity(log, turn);
          const trail = extractRunningTurnTrail(log, turn, 6);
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
      recordModelOutcome(model, classifyModelError(errText));
      setNodeTurnTrail(nodeId, []);
      await patchNode({
        dshTurnState: accepted ? 'error' : 'draft',
        dshTurnError: errText,
        canvasAnswerLive: false,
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

/** Restore an errored native dsh node back into an editable draft preserving prompt, preset, model, and incoming edges. */
export function reopenFailedDshDraft(
  nodeId: string,
  options: { openChannelOverride?: boolean } = {},
): void {
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.switchingProject) return;
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') return;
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
    canvasAnswerLive: false,
  }, false);
  state.focusNode(nodeId, { draftInput: true });
}

/**
 * Pull the latest durable turn state from a node's bound dsh session.
 * Recovers completed answers/charts/artifacts after long runs or reloads without re-sending.
 */
export async function syncDshTurnFromSession(nodeId: string): Promise<'completed' | 'running' | 'ended' | 'missing'> {
  if (inFlightTurns.has(nodeId)) return 'running';
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly) return 'missing';
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  const sessionId = node?.data.dshSessionId;
  if (!node || !sessionId) return 'missing';

  const log = await readCanvasExecutionLog(sessionId);
  const parsed = parseSessionJsonl(log);
  const targetTurn = (node.data.importTurn
    ? parsed.turns.find(t => t.turn === node.data.importTurn)
    : undefined) ?? parsed.turns.at(-1) ?? null;

  const patchNode = async (patch: Partial<WorkbenchNode['data']>) => {
    await updateCanvasProject(projectId, graph => ({
      ...graph,
      nodes: graph.nodes.map(item => item.id === nodeId
        ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
        : item),
    }));
  };

  if (!targetTurn) return 'missing';
  if (targetTurn.endSeq !== undefined) {
    const status = targetTurn.endReason === 'completed' ? 'completed' : 'ended';
    await applyCompletedTurnToNode({
      projectId,
      nodeId,
      sessionId,
      turn: targetTurn,
      status,
      logText: log,
      fallbackBaseline: node.data.revisionBaseline,
      patchNode,
    });
    return status;
  }

  const liveActivity = summarizeRunningTurnActivity(log, targetTurn);
  setNodeTurnTrail(nodeId, extractRunningTurnTrail(log, targetTurn, 6));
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
  if (!state.projectId || state.source !== 'project' || state.readOnly) {
    return { ok: false, error: '当前画布不可编辑' };
  }
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  const sessionId = node?.data.dshSessionId;
  if (!node || !sessionId) {
    return { ok: false, error: '当前节点尚未绑定运行中的 dsh 会话' };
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
