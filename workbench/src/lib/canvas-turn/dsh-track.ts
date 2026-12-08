import {
  assertRedactionGateConfirmed,
  evaluateLocalRedactionGate,
} from '../../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import { useWorkbench } from '../../store.ts';
import { openComparativeReplayDraft } from '../canvas-draft-store.ts';
import type { ResearchQuestionAnswer, ResearchQuestionReply } from '../canvas-execution-state.ts';
import { isScientificPreset } from '../domain-extensions.ts';
import { toDynamicSkillMountRecord } from '../domain-mode-mounting.ts';
import { classifyModelError, recordModelOutcome } from '../dsh-model-health.ts';
import { toCanvasModelId } from '../dsh-model-id.ts';
import { localizePresetLabel, localizeReasoningEffortLabel } from '../execution-channel.ts';
import { observeExecution } from '../execution-observation.ts';
import type {
  CanvasHostObserver,
  DshPresetOption,
  HostModel,
  HostModelCatalog,
} from '../host-bridge.ts';
import {
  createIncrementalSessionPoller,
  FALLBACK_DSH_PRESETS,
  getAvailableHostModelCatalog,
  getDefaultHostTurnPort,
  getFallbackDshPresets,
  listAvailableHostPresets,
  nextTurnPollDelayMs,
  quickTaskRequiresRedactionGate,
  runDynamicSkillMountForTurn,
} from '../host-turn-runtime.ts';
import { isCompletedThoughtNode, isContextEdge, type WorkbenchNode } from '../model.ts';
import {
  parseSessionJsonl,
  type ParsedSession,
  type SessionActivitySummary,
  type SessionTurn,
} from '../session-turns.ts';
import type { WorkbenchLocale } from '../settings.ts';
import { estimateSessionTokensFromLog } from '../smart-zone.ts';
import { createDefaultTurnLifecyclePorts, snapshotWorkbenchContext } from './adapters.ts';
import { finalizeDshTurnCompletion } from './finalize.ts';
import { answerTurnLiveQuestion, cancelTurnLiveQuestion } from './interactions.ts';
import {
  applyPreparedMaterialPatches,
  applyPreparedUsedEdgePlan,
  collectCanvasWiredRedactionSources,
  prepareThoughtTurnInternal,
} from './prepare.ts';
import {
  clearSessionCarryBlock,
  executionKey,
  getLiveQaEntry,
  parseExecutionKey,
  setNodeTurnTrail,
  setSessionCarryBlock,
  updateLiveQaForNode,
} from './state.ts';
import {
  DEFAULT_DSH_PRESET,
  isTurnContextWritable,
  isTurnTargetWritable,
  SessionCarryBlockedError,
  type PreparedThoughtTurn,
  type ReconciledReferencesSnapshot,
  type RunningTurnTrailEntry,
  type SendDshTurnOptions,
  type TurnLifecyclePorts,
} from './types.ts';

export { FALLBACK_DSH_PRESETS, getFallbackDshPresets, isScientificPreset };

export async function listAvailableDshPresets(locale: WorkbenchLocale = 'zh'): Promise<DshPresetOption[]> {
  return listAvailableHostPresets(locale);
}

export async function getAvailableDshModelCatalog(): Promise<HostModelCatalog> {
  return getAvailableHostModelCatalog();
}

export async function listAvailableDshModels(): Promise<HostModel[]> {
  const catalog = await getAvailableHostModelCatalog();
  return catalog.models;
}

const inFlightTurns = new Set<string>();
const activeTurnControls = new Map<string, { cancel: () => Promise<{ ok: boolean; error?: string }>; stopPolling: () => void }>();
const MAX_OBSERVE_WALL_MS = 20 * 60 * 1000; // 20 min ceiling for long scientific / ML runs

function findActiveTurnControl(projectId: string, nodeId: string): { key: string; control: { cancel: () => Promise<{ ok: boolean; error?: string }>; stopPolling: () => void } } | null {
  const exactKey = executionKey(projectId, nodeId);
  const exact = activeTurnControls.get(exactKey);
  if (exact) return { key: exactKey, control: exact };
  for (const [key, control] of activeTurnControls.entries()) {
    const parsed = parseExecutionKey(key);
    if (parsed && parsed[1] === nodeId && (projectId === '' || parsed[0] === projectId)) {
      return { key, control };
    }
  }
  return null;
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
  const projectId = ctx.projectId!;
  const entry = getLiveQaEntry(nodeId, projectId) ?? getLiveQaEntry(nodeId);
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
  updateLiveQaForNode(nodeId, { projectId, replies: nextReplies });
  try {
    const res = await answerTurnLiveQuestion(
      {
        projectId,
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
    updateLiveQaForNode(nodeId, { projectId, replies: res.replies, interaction: null });
  } catch (error) {
    const failedReplies = nextReplies.filter(r => r.callId !== callId);
    updateLiveQaForNode(nodeId, { projectId, replies: failedReplies });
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
  const projectId = ctx.projectId!;
  const entry = getLiveQaEntry(nodeId, projectId) ?? getLiveQaEntry(nodeId);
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
  updateLiveQaForNode(nodeId, { projectId, replies: nextReplies });
  try {
    const qs = entry.state.interaction?.questions ?? [];
    const res = await cancelTurnLiveQuestion(
      {
        projectId,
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
    updateLiveQaForNode(nodeId, { projectId, replies: res.replies, interaction: null });
  } catch (error) {
    const revertedReplies = nextReplies.filter(r => r.callId !== callId);
    updateLiveQaForNode(nodeId, { projectId, replies: revertedReplies });
    throw error;
  }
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

class TurnTargetNotWritableError extends Error {
  constructor(message = '当前画布或节点不可编辑，未发送') {
    super(message);
    this.name = 'TurnTargetNotWritableError';
  }
}

export interface InternalDshDispatchCache {
  prepared?: PreparedThoughtTurn;
  reconciledReferences?: ReconciledReferencesSnapshot;
}

/** Internal execution entry allowing sibling submodules (`queue.ts`, `gates.ts`) to reuse single-pass preparation. */
export async function executeDshTurnInternal(
  nodeId: string,
  rawQuestion: string,
  options?: SendDshTurnOptions,
  internalCache?: InternalDshDispatchCache,
): Promise<void> {
  const question = rawQuestion.trim();
  if (!question) throw new Error('请输入问题内容');

  const basePorts = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ports: TurnLifecyclePorts = options?.materialsHost
    ? { ...basePorts, materials: options.materialsHost }
    : basePorts;

  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) {
    throw new Error('请先打开可编辑画布');
  }
  const projectId = ctx.projectId!;
  const turnKey = executionKey(projectId, nodeId);
  if (inFlightTurns.has(turnKey)) {
    throw new Error('该节点正在执行中，请勿重复提交');
  }
  const node = ctx.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived) throw new Error(node?.data.archived ? '已归档节点不可继续运行' : '目标节点已不存在');
  if (node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') {
    throw new Error('该节点正在执行中，请勿重复提交');
  }
  if (isCompletedThoughtNode(node)) {
    throw new Error('已完成思维节点不可原地重跑，请使用「对照重跑」派生新节点');
  }

  const effectivePreset = (options?.preset ?? node.data.dshPreset ?? ctx.agentPreset ?? DEFAULT_DSH_PRESET).trim()
    || DEFAULT_DSH_PRESET;
  const effectiveRedactionRequired = Boolean(
    options?.redactionGate?.required
    || quickTaskRequiresRedactionGate(effectivePreset, options?.quickTaskId),
  );
  // Defense-in-depth fail-closed guard BEFORE prepareThoughtTurnInternal, createSession,
  // Dynamic Skill Mounting, or observer.submit (ADR-0022).
  assertRedactionGateConfirmed({
    required: effectiveRedactionRequired,
    confirmed: options?.redactionGate?.confirmed === true,
    attachments: [],
  });

  inFlightTurns.add(turnKey);
  try {
    const sourceNodeIds = options?.sourceNodeIds ?? (node.data.questionDraft?.sourceNodeIds ?? ctx.edges
      .filter(edge => edge.target === nodeId && isContextEdge(edge))
      .map(edge => edge.source));

    let excludeSourceNodeIds: string[] = [];
    if (effectiveRedactionRequired) {
      const wiredSources = collectCanvasWiredRedactionSources(ctx.nodes, ctx.edges, sourceNodeIds, nodeId);
      const detected = evaluateLocalRedactionGate({
        text: rawQuestion,
        workspacePath: options?.redactionGate?.workspacePath,
        wiredSources,
        extraTerms: options?.redactionGate?.extraTerms,
      });
      excludeSourceNodeIds = [
        ...new Set([
          ...(options?.redactionGate?.blockedSourceNodeIds ?? []),
          ...detected.blockedSourceNodeIds,
        ]),
      ];
    }

    let prepared: PreparedThoughtTurn;
    try {
      prepared = internalCache?.prepared ?? await prepareThoughtTurnInternal(
        {
          track: 'dsh',
          projectId,
          nodeId,
          rawQuestion,
          sourceNodeIds,
          ...(excludeSourceNodeIds.length > 0 ? { excludeSourceNodeIds } : {}),
          preset: options?.preset,
          model: options?.model,
          reasoningEffort: options?.reasoningEffort,
          resumeSessionId: options?.resumeSessionId,
          preserveQuestion: options?.preserveQuestion,
          cwd: options?.cwd,
        },
        ports,
        internalCache?.reconciledReferences,
      );
    } catch (prepErr) {
      if (prepErr instanceof SessionCarryBlockedError) {
        setSessionCarryBlock(nodeId, prepErr.info, projectId);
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
      promptText: preparedPromptText,
      displayQuestion: preparedDisplayQuestion,
      turnProvenance,
      researchSendSnapshot,
    } = prepared;

    // Final deterministic idempotent scrub on composed promptText & displayQuestion so
    // neither Dynamic Skill Mounting nor observer.submit can ever see unredacted text or blocked media.
    const promptText = effectiveRedactionRequired
      ? evaluateLocalRedactionGate({
        text: preparedPromptText,
        workspacePath: options?.redactionGate?.workspacePath,
        extraTerms: options?.redactionGate?.extraTerms,
      }).redactedText
      : preparedPromptText;
    const displayQuestion = effectiveRedactionRequired
      ? evaluateLocalRedactionGate({
        text: preparedDisplayQuestion,
        workspacePath: options?.redactionGate?.workspacePath,
        extraTerms: options?.redactionGate?.extraTerms,
      }).redactedText
      : preparedDisplayQuestion;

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
      activeTurnControls.delete(turnKey);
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
              projectId,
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
      updateLiveQaForNode(nodeId, { projectId, sessionId, observer });

      // ADR-0018/0019: Per-turn Domain Mode dynamic skill mounting (strictly fail-open;
      // builtin presets skip with 0ms and zero network calls).
      const abortOnUnwritableMountPatch = async () => {
        if (createdFreshSession) {
          try { await ports.host.cancelSession?.(sessionId); } catch { /* best-effort */ }
        }
        throw new TurnTargetNotWritableError('当前画布或节点状态已变更，未发送');
      };
      await runDynamicSkillMountForTurn({
        agentPreset: preset,
        displayPrompt: displayQuestion,
        mountPrompt: promptText,
        sessionId,
        quickTaskId: options?.quickTaskId,
        workspaceId,
        workspaceSignals: options?.workspaceSignals,
        preserveOnFailOpen: isResumingSession ? node.data.dynamicSkillMount : undefined,
        host: ports.host,
        checkAbort: abortIfNotWritable,
        onStateChange: async (state, { stage }) => {
          const record = toDynamicSkillMountRecord(state);
          if (stage === 'deciding') {
            patchNodeLive({ dynamicSkillMount: record });
            return;
          }
          if (!(await patchNode({ dynamicSkillMount: record }, false))) {
            await abortOnUnwritableMountPatch();
          }
        },
      });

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
      clearSessionCarryBlock(nodeId, projectId);
      await patchNode({
        questionDraft: undefined,
        researchPending: undefined,
        researchDelivery: undefined,
      }, true);
      activeTurnControls.set(turnKey, {
        cancel: async () => {
          if (observer?.cancel) return observer.cancel();
          if (ports.host.cancelSession) return ports.host.cancelSession(sessionId);
          return { ok: false, error: '当前禾络引擎版本暂不支持画布直停，请在对话会话页点击停止（重启应用后生效）' };
        },
        stopPolling: releaseObserver,
      });

      const startedAt = Date.now();
      const poller = createIncrementalSessionPoller({
        sessionId,
        host: ports.host,
        initialTokenCount: latestTokenCount,
      });
      const pollCompletion = async () => {
        if (settled) return;
        try {
          poller.observeTokenCount(latestTokenCount);
          const update = await poller.pollOnce();
          const { parsedSession, fallbackLogText } = update;
          if (update.latestTokenCount > latestTokenCount) {
            latestTokenCount = update.latestTokenCount;
          }

          const logTokens = estimateSessionTokensFromLog(parsedSession);
          if (logTokens > latestTokenCount) latestTokenCount = logTokens;

          const qaRounds = updateLiveQaForNode(nodeId, {
            projectId,
            sessionId,
            parsedSession,
            ...(fallbackLogText !== undefined ? { logText: fallbackLogText } : {}),
          });
          const obs = observeExecution(parsedSession, activeRequestId);
          const turn = obs.turn;
          if (obs.status === 'completed' || obs.status === 'ended') {
            releaseObserver();
            setNodeTurnTrail(nodeId, [], projectId);
            const qaEntry = getLiveQaEntry(nodeId, projectId);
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
          setNodeTurnTrail(nodeId, trail, projectId);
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
        const idleMs = Date.now() - poller.getLastActivityAt();
        if (elapsedMs < MAX_OBSERVE_WALL_MS && idleMs < 8 * 60 * 1000) {
          pollTimer = setTimeout(() => void pollCompletion(), nextTurnPollDelayMs(elapsedMs));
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
        setSessionCarryBlock(nodeId, caught.info, projectId);
      } else if (!(caught instanceof TurnTargetNotWritableError)) {
        recordModelOutcome(model, classifyModelError(errText));
      }
      setNodeTurnTrail(nodeId, [], projectId);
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
    inFlightTurns.delete(turnKey);
  }
}

/** One-step native dsh turn execution directly on the card (Q+A unified). */
export async function sendDshTurn(
  nodeId: string,
  rawQuestion: string,
  options?: SendDshTurnOptions,
): Promise<void> {
  return executeDshTurnInternal(nodeId, rawQuestion, options);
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
  const ctx = snapshotWorkbenchContext();
  if (!isTurnContextWritable(ctx)) return null;
  const state = useWorkbench.getState();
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
      projectId: state.projectId!,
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
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) return 'missing';
  const projectId = ctx.projectId!;
  if (inFlightTurns.has(executionKey(projectId, nodeId))) return 'running';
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
    setNodeTurnTrail(nodeId, [], projectId);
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
        replies: getLiveQaEntry(nodeId, projectId)?.state.replies,
      },
      ports,
    );
    return status;
  }

  const liveActivity = summarizeRunningTurnActivity(parsed, targetTurn);
  setNodeTurnTrail(nodeId, extractRunningTurnTrail(parsed, targetTurn, 6), projectId);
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

export function canCancelDshTurn(nodeId: string, projectId?: string): boolean {
  const pid = projectId ?? useWorkbench.getState().projectId ?? '';
  if (findActiveTurnControl(pid, nodeId)) return true;
  return getDefaultHostTurnPort().supportsCancel?.() === true;
}

/** Stop an in-flight dsh turn during boundary-confirmed node deletion without writing an error state first. */
export async function stopDshTurnForDeletion(
  nodeId: string,
  fallbackSessionId?: string,
  projectId?: string,
): Promise<{ ok: boolean; error?: string }> {
  const state = useWorkbench.getState();
  const pid = projectId ?? state.projectId ?? '';
  const node = state.nodes.find(item => item.id === nodeId);
  const sessionId = node?.data.dshSessionId ?? fallbackSessionId;
  const active = findActiveTurnControl(pid, nodeId);
  if (active) {
    const res = await active.control.cancel();
    if (!res.ok) return res;
    active.control.stopPolling();
    activeTurnControls.delete(active.key);
    setNodeTurnTrail(nodeId, [], pid);
    return { ok: true };
  }
  if (!sessionId) {
    setNodeTurnTrail(nodeId, [], pid);
    return { ok: true };
  }
  const hostPort = getDefaultHostTurnPort();
  if (hostPort.supportsCancel?.() && hostPort.cancelSession) {
    const res = await hostPort.cancelSession(sessionId);
    if (!res.ok) return res;
    setNodeTurnTrail(nodeId, [], pid);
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
  const active = findActiveTurnControl(projectId, nodeId);
  let res: { ok: boolean; error?: string };
  if (active) {
    res = await active.control.cancel();
  } else if (ports.host.cancelSession) {
    res = await ports.host.cancelSession(sessionId);
  } else {
    return { ok: false, error: '当前禾络引擎版本暂不支持画布直停，请点击「在对话中打开」停止（重启应用后生效）' };
  }
  if (!res.ok) return res;
  if (active) {
    active.control.stopPolling();
    activeTurnControls.delete(active.key);
  }
  setNodeTurnTrail(nodeId, [], projectId);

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
