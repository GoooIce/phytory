import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ExecutionChannelPicker } from '../canvas/ExecutionChannelPicker.tsx';
import { isImeComposing, preferredScrollBehavior } from '../lib/a11y.ts';
import { Icon } from '../canvas/icons.tsx';
import {
  extractGenerativeArtifactRefFromCard,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  validateGenerativeLayoutPayload,
} from '../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  SafeMarkdownView,
  type MarkdownStageAnchorPolicy,
} from '../canvas/materials/SafeMarkdownView.tsx';
import type { SurfaceIntent } from '../lib/generative-surface/index.ts';
import { DynamicSkillMountStrip } from '../components/DynamicSkillMountStrip.tsx';
import { InlineVoiceBar, type VoiceBoundSessionOption } from '../components/InlineVoiceBar.tsx';
import { ScreenInkAttachmentChips } from '../components/ScreenInkAttachmentChips.tsx';
import {
  floatingSubtitleBridge,
  useFloatingSubtitleVisible,
} from '../lib/floating-subtitle-bridge.ts';
import {
  liveVoiceController,
  useLiveVoiceControllerSnapshot,
} from '../lib/live-voice-controller.ts';
import {
  screenInkStore,
  useScreenInkSnapshot,
  type PendingScreenInkSnapshot,
} from '../lib/screen-ink-store.ts';
import type { AgentApproval } from '../lib/host-turn-runtime.ts';
import { getDefaultHostEnvironmentPort, useHostModelCatalog } from '../lib/host-environment-port.ts';
import {
  useVoiceOrchestratorSnapshot,
  voiceOrchestrator,
} from '../lib/voice-orchestrator-store.ts';
import {
  ComposerMentionPopup,
  ComposerSlashSkillPopup,
} from '../lib/ComposerAutocompletePopups.tsx';
import { useDualModeComposer } from '../lib/useDualModeComposer.ts';
import {
  getSessionComposerDraft,
  setSessionComposerDraft,
  useSessionComposerDraft,
} from '../lib/session-draft-store.ts';
import { toCanvasModelId, toSettingsModelId } from '../lib/dsh-model-id.ts';
import { hostRejected, listSessions } from '../lib/host-bridge.ts';
import { sessionLabel } from '../lib/session-label.ts';
import { findExistingTurnHandoffNode } from '../lib/session-canvas-handoff.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
  deterministicSessionUiViewId,
  resolveFocusedStageViewId,
  resolvePrimaryCitedStageViewId,
  splitUserCitedPrefix,
  stageTurnUiProjectionKey,
  stageWorkspaceKey,
  useSessionStageStore,
  type ExtractedSessionStageEvent,
  type StageActionLogEntry,
} from '../lib/session-stage-store.ts';
import {
  extractSessionReceiptsByTurn,
  resolveSessionDisplayTitle,
  sessionTurnRegistry,
  useSessionTurnSnapshot,
} from '../lib/session-turn-registry.ts';
import type { SessionTurn } from '../lib/session-turns.ts';
import { DEFAULT_AGENT_PRESET, type WorkbenchLocale } from '../lib/settings.ts';
import type { TurnToolReadReceipt } from '../lib/tool-read-receipt.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { useWorkbench } from '../store.ts';
import { dispatchGenerativeSurfaceIntent } from '../lib/generative-surface-host.ts';

export interface SessionChatPaneProps {
  id?: string;
  workspaceId: string | null;
  sessionId: string | null;
  locale: WorkbenchLocale;
  collapsed?: boolean;
  onCollapseChat?: () => void;
  onSelectSession: (sessionId: string | null) => void;
  onSendTurnToCanvas: (turn: SessionTurn, sessionId: string | null) => void;
  onOpenCanvasNode?: (nodeId: string) => void;
  availableSessions?: readonly VoiceBoundSessionOption[];
}

function hasUnsafeStageActionMutationFlag(raw: Record<string, unknown>): boolean {
  return (
    raw.readOnly === false
    || raw.read_only === false
    || raw.writesTruth === true
    || raw.writesLedger === true
    || raw.mutatesWorkspace === true
  );
}

function summarizeReceiptCounts(receipt: TurnToolReadReceipt, locale: WorkbenchLocale): string {
  const isEn = locale === 'en';
  let reads = 0;
  let cmds = 0;
  let writes = 0;
  let mcpReads = 0;
  let memoryReads = 0;
  let screenInkSnapshots = 0;
  let errors = 0;
  for (const entry of receipt.entries) {
    if (entry.status === 'error') errors += 1;
    if (entry.kind === 'file-read') reads += 1;
    else if (entry.kind === 'command') cmds += 1;
    else if (entry.kind === 'artifact-write') writes += 1;
    else if (entry.kind === 'mcp-read') mcpReads += 1;
    else if (entry.kind === 'memory-read') memoryReads += 1;
    else if (entry.kind === 'screen-ink-snapshot') screenInkSnapshots += 1;
  }
  const parts: string[] = [];
  if (reads > 0) parts.push(isEn ? `${reads} read` : `${reads} 文件读取`);
  if (cmds > 0) parts.push(isEn ? `${cmds} cmd` : `${cmds} 命令`);
  if (writes > 0) parts.push(isEn ? `${writes} write` : `${writes} 写入`);
  if (mcpReads > 0) {
    parts.push(isEn
      ? `${mcpReads} external lookup (external / not_evidence)`
      : `${mcpReads} 外部查库（非科研存证）`);
  }
  if (memoryReads > 0) parts.push(isEn ? `${memoryReads} timeline memory` : `${memoryReads} 时间轴记忆`);
  if (screenInkSnapshots > 0) parts.push(isEn ? `${screenInkSnapshots} screen ink` : `${screenInkSnapshots} 屏幕标注`);
  if (errors > 0) parts.push(isEn ? `${errors} failed` : `${errors} 失败`);
  if (parts.length === 0) {
    parts.push(isEn ? `${receipt.entries.length} receipts` : `${receipt.entries.length} 条记录`);
  }
  return parts.join(' · ');
}

function InlineRuntimeApprovalCard({
  approval,
  locale,
  disabled,
  onAllowOnce,
  onRejectOnce,
  onSubmitAnswers,
}: {
  approval: AgentApproval;
  locale: WorkbenchLocale;
  disabled: boolean;
  onAllowOnce: (approval: AgentApproval) => Promise<void>;
  onRejectOnce: (approval: AgentApproval) => Promise<void>;
  onSubmitAnswers?: (approval: AgentApproval, answers: Array<{ id: string; selected: string[]; custom?: string }>) => Promise<void>;
}) {
  const isEn = locale === 'en';
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const lockedRef = useRef(false);

  const runDecision = async (fn: () => Promise<void>) => {
    if (lockedRef.current || busy || uncertain || disabled) return;
    lockedRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (caught) {
      const rejected = hostRejected(caught);
      setUncertain(!rejected);
      const detail = caught instanceof Error ? caught.message : String(caught);
      setError(
        rejected
          ? (isEn ? `Host rejected approval decision: ${detail}` : `宿主拒绝了本次审批提交：${detail}`)
          : (isEn ? `Approval status uncertain; check host session (auto-retry disabled): ${detail}` : `审批结果未知，请在宿主会话核对（已禁止重复自动提交）：${detail}`),
      );
    } finally {
      lockedRef.current = false;
      setBusy(false);
    }
  };

  const questions = approval.questions ?? [];
  const toolTitle = approval.toolName || approval.name || 'tool';
  const supported = approval.kind === undefined || approval.kind === 'confirm' || (approval.kind === 'form' && questions.length > 0);
  const controlsDisabled = busy || uncertain || disabled;

  if (!supported || approval.auto === true) {
    return (
      <section
        className="wb-session-approval-card"
        data-session-approval-card={approval.id}
        data-session-approval-kind={approval.kind ?? 'unknown'}
        data-session-approval-readonly=""
        aria-label={isEn ? 'Runtime Host Approval (read-only)' : '运行时宿主审批（只读）'}
      >
        <div className="wb-session-approval-head">
          <span className="wb-session-approval-badge">
            {approval.auto
              ? (isEn ? 'Auto policy event (read-only)' : '自动策略事件 · 非人工许可')
              : (isEn ? `Unsupported approval (${approval.kind ?? 'unknown'})` : `不支持的审批类型（${approval.kind ?? 'unknown'}）`)}
          </span>
          <code className="wb-session-approval-tool">{toolTitle}</code>
        </div>
        {approval.query ? <pre className="wb-session-approval-query">{approval.query}</pre> : null}
      </section>
    );
  }

  if (approval.kind === 'form' && questions.length > 0 && onSubmitAnswers) {
    return (
      <section
        className="wb-session-approval-card"
        data-session-approval-card={approval.id}
        data-session-approval-kind="form"
        aria-label={isEn ? 'Runtime Host Approval' : '运行时宿主审批'}
      >
        <div className="wb-session-approval-head">
          <span className="wb-session-approval-badge">
            {isEn ? 'Runtime Host Approval · Input needed' : '运行时宿主审批 · 需要单次许可'}
          </span>
          <code className="wb-session-approval-tool">{toolTitle}</code>
        </div>
        {questions.map((q) => (
          <div key={q.id} className="wb-session-approval-q">
            <div className="wb-session-approval-q-title">{q.question}</div>
            <div className="wb-session-approval-options">
              {q.options.map((opt) => {
                const active = (picked[q.id] ?? []).includes(opt.label);
                return (
                  <button
                    key={opt.label}
                    type="button"
                    className={`wb-toolbar-btn${active ? ' is-pressed' : ''}`}
                    disabled={controlsDisabled}
                    onClick={() => setPicked((prev) => {
                      const cur = prev[q.id] ?? [];
                      const next = q.multiSelect
                        ? (cur.includes(opt.label) ? cur.filter((x) => x !== opt.label) : [...cur, opt.label])
                        : [opt.label];
                      return { ...prev, [q.id]: next };
                    })}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {q.custom ? (
              <input
                type={q.secret ? 'password' : 'text'}
                className="wb-report-filter-input"
                value={custom[q.id] ?? ''}
                placeholder={isEn ? 'Or enter custom answer…' : '也可输入自定义回答…'}
                disabled={controlsDisabled}
                onChange={(e) => setCustom((prev) => ({ ...prev, [q.id]: e.currentTarget.value }))}
              />
            ) : null}
          </div>
        ))}
        {error ? <p className="wb-report-inline-error" role="alert">{error}</p> : null}
        <div className="wb-session-approval-actions">
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--accent"
            data-session-approval-allow={approval.id}
            disabled={controlsDisabled}
            onClick={() => {
              void runDecision(() => onSubmitAnswers(
                approval,
                questions.map((q) => ({
                  id: q.id,
                  selected: picked[q.id] ?? [],
                  ...(custom[q.id] ? { custom: custom[q.id] } : {}),
                })),
              ));
            }}
          >
            {isEn ? 'Submit' : '提交回答'}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-session-approval-reject={approval.id}
            disabled={controlsDisabled}
            onClick={() => { void runDecision(() => onRejectOnce(approval)); }}
          >
            {isEn ? 'Reject once' : '拒绝本次'}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      className="wb-session-approval-card"
      data-session-approval-card={approval.id}
      data-session-approval-kind="confirm"
      aria-label={isEn ? 'Runtime Host Approval' : '运行时宿主审批'}
    >
      <div className="wb-session-approval-head">
        <span className="wb-session-approval-badge">
          {isEn ? 'Runtime Host Approval · Single-use permission' : '运行时宿主审批 · 需要单次许可'}
        </span>
        <code className="wb-session-approval-tool">{toolTitle}</code>
      </div>
      {approval.reason ? <p className="wb-session-approval-reason">{approval.reason}</p> : null}
      {approval.query ? <pre className="wb-session-approval-query">{approval.query}</pre> : null}
      {approval.arguments ? (
        <details className="wb-session-approval-details">
          <summary>{isEn ? 'Inspect parameters' : '查看调用参数'}</summary>
          <pre className="wb-session-approval-args">{approval.arguments}</pre>
        </details>
      ) : null}
      {error ? <p className="wb-report-inline-error" role="alert">{error}</p> : null}
      <div className="wb-session-approval-actions">
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--accent"
          data-session-approval-allow={approval.id}
          disabled={controlsDisabled}
          onClick={() => { void runDecision(() => onAllowOnce(approval)); }}
        >
          {isEn ? 'Allow once' : '仅允许本次'}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--danger"
          data-session-approval-reject={approval.id}
          disabled={controlsDisabled}
          onClick={() => { void runDecision(() => onRejectOnce(approval)); }}
        >
          {isEn ? 'Reject once' : '拒绝本次'}
        </button>
      </div>
    </section>
  );
}

export function applySessionChatGenerativeIntent(
  intent: Exclude<SurfaceIntent, { type: 'local_state' }>,
  options: {
    workspaceId: string | null;
    sessionId: string | null;
    writeBlocked: boolean;
    onDraftApplied?: (prompt: string) => void;
  },
): 'blocked' | 'applied' | 'queued_prefill' {
  const result = dispatchGenerativeSurfaceIntent(intent, {
    kind: 'session-chat',
    workspaceId: options.workspaceId,
    sessionId: options.sessionId,
    writeBlocked: options.writeBlocked,
    onDraftApplied: options.onDraftApplied,
  });
  if (result.status === 'blocked') return 'blocked';
  if (result.status === 'queued_prefill') return 'queued_prefill';
  return 'applied';
}

export function SessionChatPane({
  id,
  workspaceId,
  sessionId,
  locale,
  collapsed = false,
  onCollapseChat,
  onSelectSession,
  onSendTurnToCanvas,
  onOpenCanvasNode,
  availableSessions: providedAvailableSessions,
}: SessionChatPaneProps) {
  const isEn = locale === 'en';
  const wsKey = stageWorkspaceKey(workspaceId);
  const slice = useSessionStageStore((state) => state.byWorkspace[wsKey] ?? EMPTY_WORKSPACE_STAGE_SLICE);
  const focusReport = useSessionStageStore((state) => state.focusReport);
  const setActiveStageView = useSessionStageStore((state) => state.setActiveStageView);
  const removeCitedReport = useSessionStageStore((state) => state.removeCitedReport);
  const dismissStageContextForTurn = useSessionStageStore((state) => state.dismissStageContextForTurn);
  const restoreStageContextForTurn = useSessionStageStore((state) => state.restoreStageContextForTurn);
  const setStageContextEnabled = useSessionStageStore((state) => state.setStageContextEnabled);
  const consumeComposerPrefillDraft = useSessionStageStore((state) => state.consumeComposerPrefillDraft);

  const agentModel = useWorkbench((state) => state.agentModel);
  const agentReasoningEffort = useWorkbench((state) => state.agentReasoningEffort);
  const setAgentModel = useWorkbench((state) => state.setAgentModel);
  const setAgentReasoningEffort = useWorkbench((state) => state.setAgentReasoningEffort);
  // Decouple Session Mode composing/sending from inactive background canvas `ungroupedReadOnly` (ADR-0039);
  // keep blocking global read-only, non-project read-only sources, project switches, and recovery states.
  const writeBlocked = useWorkbench((state) => (
    state.readOnly
    || state.source === 'corpus'
    || state.source === 'share'
    || state.switchingProject
    || (state.projectRecovery !== null && state.projectRecovery !== undefined)
  ));
  // Sending a session turn back to Canvas mutates the graph, so honor full canvas write locks.
  const canvasWriteBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const canvasNodes = useWorkbench((state) => state.nodes);
  const notify = useWorkbench((state) => state.notify);

  // Headless per-session turn state (Q6=A, Q7=A, Q9=A, Q10=A): survives unmounts & route/session switches.
  const turnSnap = useSessionTurnSnapshot(sessionId);
  const {
    sessionData,
    loadingLog,
    loadError,
    sending,
    streamText,
    activeToolHint,
    sendError,
    approvals,
    turnMountsByIndex,
    streamingMount,
    stageContextPreviewOpen: stageCtxPreviewOpen,
    confirmNewWhileStreaming,
    titleSyncStatus,
    titleSyncError,
  } = turnSnap;

  // Purely local transient UI state (never holds turn/session truth)
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [localValidationError, setLocalValidationError] = useState<string | null>(null);
  const [hostAvailableSessions, setHostAvailableSessions] = useState<readonly VoiceBoundSessionOption[]>([]);
  const hasDesktopCapabilities = Boolean(getDefaultHostEnvironmentPort().getDesktopBridge()?.capabilities);
  const liveVoiceSnap = useLiveVoiceControllerSnapshot(liveVoiceController);
  const voiceSnap = useVoiceOrchestratorSnapshot(voiceOrchestrator);
  const screenInkSnap = useScreenInkSnapshot(screenInkStore);
  const floatingSubtitleVisible = useFloatingSubtitleVisible(floatingSubtitleBridge);
  const workbenchTheme = useWorkbench((state) => state.theme);

  // Store-backed draft scoped by (workspaceId, sessionId)
  const draft = useSessionComposerDraft(workspaceId, sessionId);
  const updateDraft = useCallback(
    (nextText: string) => setSessionComposerDraft(workspaceId, sessionId, nextText),
    [workspaceId, sessionId],
  );

  // Execution channel state synced with cached host catalog
  const catalog = useHostModelCatalog().catalog;

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);
  const titleComposingRef = useRef(false);
  const draftScopeRef = useRef({ workspaceId, sessionId });
  useEffect(() => {
    draftScopeRef.current = { workspaceId, sessionId };
  }, [workspaceId, sessionId]);

  const parsedSession = sessionData.parsed;
  const extractedStageEvents = sessionData.stageEvents;
  const visibleSendError = localValidationError ?? sendError;

  const composer = useDualModeComposer({
    draftText: draft,
    onDraftTextChange: updateDraft,
    textareaRef,
    locked: writeBlocked,
    workspaceId,
    sessionId,
    activePreset: DEFAULT_AGENT_PRESET,
    focusPreventScroll: false,
    locale,
  });

  const { syncCursor: syncComposerCursor, restoreFocusAndCaret: restoreComposerFocusAndCaret } = composer;

  const stageContextSnapshot = useMemo(
    () => buildStageContextSnapshot(workspaceId, slice, locale),
    [workspaceId, slice, locale],
  );
  const isStageContextAttached = Boolean(
    stageContextSnapshot && slice.stageContextEnabled && !slice.stageContextDismissedForTurn,
  );
  const createTurnStageAnchorPolicy = useCallback(
    (turnIndex: number, isLiveStreamingTurn = false): MarkdownStageAnchorPolicy => ({
      resolveUiFence: ({ code, viewId, title, uiBlockIndex, isStreaming }) => {
        const deterministicId = deterministicSessionUiViewId(turnIndex, uiBlockIndex);
        const editTargetId = (isStreaming || isLiveStreamingTurn)
          && uiBlockIndex === 0
          && slice.activeRouting?.targetMode === 'edit'
          ? (slice.activeRouting.targetViewId ?? null)
          : null;
        const activeSessionScope = parsedSession.sessionId ?? sessionId ?? null;
        const settledProjectedId = !isLiveStreamingTurn
          ? (
              slice.turnProjectedViewIds[stageTurnUiProjectionKey(activeSessionScope, turnIndex, uiBlockIndex)]
              ?? (activeSessionScope
                ? slice.turnProjectedViewIds[stageTurnUiProjectionKey(null, turnIndex, uiBlockIndex)]
                : undefined)
              ?? (uiBlockIndex === 0 && turnMountsByIndex[turnIndex]?.turnUiHint?.target.mode === 'edit'
                ? (turnMountsByIndex[turnIndex]?.turnUiHint?.target.viewId ?? null)
                : null)
            )
          : null;
        const candidateIds = [viewId, editTargetId, settledProjectedId, deterministicId].filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0,
        );
        const matchedCard = slice.cards.find((card) =>
          candidateIds.some((id) => card.id === id || card.viewId === id),
        );
        if (matchedCard) {
          const cardIsStreaming = Boolean(slice.streamingCardsById[matchedCard.id]) || isStreaming;
          return {
            reportId: matchedCard.id,
            viewId: matchedCard.viewId ?? matchedCard.id,
            title: matchedCard.title || title || (isEn ? 'Exploration View' : '生成式探索块'),
            status: cardIsStreaming ? 'streaming' : 'ready',
            focused: slice.focusedReportId === matchedCard.id,
          };
        }
        if (isStreaming || isLiveStreamingTurn) {
          const fallbackId = viewId ?? editTargetId ?? settledProjectedId ?? deterministicId;
          return {
            reportId: fallbackId,
            viewId: fallbackId,
            title: title || (isEn ? 'Exploration View' : '生成式探索块'),
            status: 'streaming',
            focused: slice.focusedReportId === fallbackId,
            pendingProjection: true,
          };
        }
        if (viewId || editTargetId || settledProjectedId) {
          if (typeof code === 'string' && !validateGenerativeLayoutPayload({ code }).ok) {
            return null;
          }
          const fallbackId = viewId ?? editTargetId ?? settledProjectedId ?? deterministicId;
          return {
            reportId: fallbackId,
            viewId: fallbackId,
            title: title || (isEn ? 'Exploration View' : '生成式探索块'),
            status: 'ready',
            focused: slice.focusedReportId === fallbackId,
            pendingProjection: true,
          };
        }
        return null;
      },
      resolveArtifactFence: ({ artifactId, viewId, title, isStreaming }) => {
        if (isStreaming) {
          const skel = slice.streamingArtifactSkeletons.find(
            (s) => !artifactId || s.artifactId === artifactId,
          ) ?? slice.streamingArtifactSkeletons[0];
          const reportId = skel?.viewId ?? skel?.artifactId ?? viewId ?? artifactId ?? 'pending-artifact';
          return {
            reportId,
            viewId: skel?.viewId ?? viewId ?? null,
            artifactId: skel?.artifactId ?? artifactId ?? null,
            title: skel?.title || title || (isEn ? 'Generative Micro-App' : '生成式微应用'),
            status: 'streaming',
            focused: false,
            pendingProjection: true,
          };
        }
        const matchedCard = slice.cards.find((card) => {
          const ref = extractGenerativeArtifactRefFromCard(card);
          if (artifactId && ref?.artifactId === artifactId) return true;
          if (viewId && (card.viewId === viewId || card.id === viewId)) return true;
          return false;
        });
        const isSkeletonActive = Boolean(
          artifactId && slice.streamingArtifactSkeletons.some((s) => s.artifactId === artifactId),
        );
        const resolvedReportId = matchedCard?.id ?? viewId ?? artifactId ?? 'artifact';
        return {
          reportId: resolvedReportId,
          viewId: matchedCard?.viewId ?? viewId ?? null,
          artifactId: artifactId ?? null,
          title: matchedCard?.title || title || artifactId || (isEn ? 'Generative Micro-App' : '生成式微应用'),
          status: isSkeletonActive ? 'streaming' : 'ready',
          focused: Boolean(matchedCard && slice.focusedReportId === matchedCard.id),
          pendingProjection: !matchedCard,
        };
      },
      onFocusStageTarget: (target, fallbackEmit) => {
        if (target.pendingProjection && fallbackEmit) {
          fallbackEmit();
          return;
        }
        focusReport(workspaceId, target.reportId);
      },
    }),
    [
      slice.cards,
      slice.streamingCardsById,
      slice.streamingArtifactSkeletons,
      slice.activeRouting,
      slice.turnProjectedViewIds,
      slice.focusedReportId,
      parsedSession.sessionId,
      sessionId,
      turnMountsByIndex,
      focusReport,
      workspaceId,
      isEn,
    ],
  );

  const streamingStageAnchorPolicy = useMemo(
    () => createTurnStageAnchorPolicy(parsedSession.turns.length, true),
    [createTurnStageAnchorPolicy, parsedSession.turns.length],
  );

  const actionLogById = useMemo(() => {
    const map = new Map<string, StageActionLogEntry>();
    for (const entry of slice.actionLog) {
      map.set(entry.id, entry);
    }
    return map;
  }, [slice.actionLog]);

  // Apply draft-only prefill from `phytory:stage-cite` / Report Stage ONLY when writable
  // and the composer draft is empty (never silently overwrite existing user draft; NEVER auto-submit).
  useEffect(() => {
    if (writeBlocked) return;
    const pending = slice.composerPrefillDraft;
    if (!pending) return;
    if (draft.trim() !== '') return;
    updateDraft(pending.text);
    syncComposerCursor(pending.text.length);
    consumeComposerPrefillDraft(workspaceId, pending.id);
    restoreComposerFocusAndCaret(pending.text.length);
  }, [
    writeBlocked,
    slice.composerPrefillDraft,
    draft,
    workspaceId,
    consumeComposerPrefillDraft,
    updateDraft,
    syncComposerCursor,
    restoreComposerFocusAndCaret,
  ]);

  const stageEventsByTurn = useMemo(() => {
    const map = new Map<number, ExtractedSessionStageEvent[]>();
    for (const evt of extractedStageEvents) {
      const bucket = map.get(evt.turnIndex);
      if (bucket) bucket.push(evt);
      else map.set(evt.turnIndex, [evt]);
    }
    return map;
  }, [extractedStageEvents]);

  const workspaceRoot = parsedSession.cwd ?? composer.resolveWorkspaceCwd(workspaceId);

  const receiptsByTurn = useMemo(
    () => extractSessionReceiptsByTurn(parsedSession, sessionId, workspaceRoot),
    [parsedSession, sessionId, workspaceRoot],
  );

  const refreshActiveSessionLog = useCallback(async (targetSessionId: string) => {
    await sessionTurnRegistry.refreshSessionLog(targetSessionId, {
      fallbackWorkspaceId: workspaceId,
    });
  }, [workspaceId]);

  useEffect(() => {
    setEditingTitle(false);
    setMoreOpen(false);
    setLocalValidationError(null);
    if (!sessionId) return;
    const current = sessionTurnRegistry.getSessionSnapshot(sessionId);
    if (
      !current.sending
      && !current.loadingLog
      && current.sessionData.rawEvents.length === 0
      && current.hostSessionMeta === null
    ) {
      void sessionTurnRegistry.refreshSessionLog(sessionId, {
        fallbackWorkspaceId: workspaceId,
      });
    }
  }, [sessionId, workspaceId]);

  // Host metadata is the single source of truth for session titles (Q10=A).
  const resolvedTitle = resolveSessionDisplayTitle(turnSnap, sessionId, locale);

  const handleSaveTitle = async () => {
    const clean = titleDraft.trim();
    setEditingTitle(false);
    if (!clean || clean === resolvedTitle) return;
    const outcome = await sessionTurnRegistry.renameSessionTitle(sessionId, clean);
    if (!outcome.synced) {
      if (outcome.ok && !sessionId) {
        notify(
          'info',
          isEn
            ? 'Title saved locally and will sync once the first message creates the session.'
            : '标题已暂存，发送首条消息创建会话后将自动同步至宿主。',
        );
        return;
      }
      notify(
        'info',
        outcome.unsupported
          ? (isEn ? 'Title shown locally only (host rename unavailable).' : '仅本机显示 · 未同步（当前宿主不支持会话重命名）')
          : (isEn
            ? `Title shown locally only (sync failed: ${outcome.error ?? 'unknown'}).`
            : `仅本机显示 · 未同步（${outcome.error ?? '宿主保存失败'}）`),
      );
    }
  };

  useEffect(() => {
    if (!moreOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const wrap = moreWrapRef.current;
      if (!wrap) return;
      if (!event.composedPath().includes(wrap)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setMoreOpen(false);
      moreTriggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!confirmNewWhileStreaming) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      sessionTurnRegistry.setConfirmNewWhileStreaming(sessionId, false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmNewWhileStreaming, sessionId]);

  const executeResetNewSession = async () => {
    sessionTurnRegistry.setConfirmNewWhileStreaming(sessionId, false);
    if (sending) {
      await sessionTurnRegistry.cancelTurn(sessionId);
    }
    if (!sessionId) {
      sessionTurnRegistry.resetNewSessionEntry();
    }
    setLocalValidationError(null);
    composer.resetTransientAfterSubmit();
    onSelectSession(null);
  };

  const handleNewSession = () => {
    if (sending && !confirmNewWhileStreaming) {
      sessionTurnRegistry.setConfirmNewWhileStreaming(sessionId, true);
      return;
    }
    void executeResetNewSession();
  };

  const handleForkSession = async () => {
    if (!sessionId || sending) return;
    try {
      const forkedId = await sessionTurnRegistry.forkSession(sessionId);
      if (forkedId) {
        onSelectSession(forkedId);
        notify('success', isEn ? `Forked session ${forkedId}` : `已分叉新会话 ${forkedId}`);
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '会话分叉失败');
    }
  };

  const handleStopStream = async () => {
    await sessionTurnRegistry.cancelTurn(sessionId);
  };

  const handleAnswerApproval = async (
    approval: AgentApproval,
    decision: 'allowed-once' | 'rejected',
  ) => {
    await sessionTurnRegistry.answerApproval(sessionId, approval, decision);
  };

  const handleAnswerApprovalForm = async (
    approval: AgentApproval,
    answers: Array<{ id: string; selected: string[]; custom?: string }>,
  ) => {
    await sessionTurnRegistry.answerApprovalForm(sessionId, approval, answers);
  };

  const dispatchSessionTurn = async ({
    displayPrompt,
    outgoingPrompt,
    cwd,
    focusedStageViewId,
    citedStageViewId,
    restoreDraftOnError,
    screenInkAttachments,
  }: {
    displayPrompt: string;
    outgoingPrompt: string;
    cwd: string | null;
    focusedStageViewId?: string | null;
    citedStageViewId?: string | null;
    restoreDraftOnError: string;
    screenInkAttachments?: readonly PendingScreenInkSnapshot[];
  }) => {
    const sendScope = { workspaceId, sessionId };
    setLocalValidationError(null);
    composer.resetTransientAfterSubmit();

    await sessionTurnRegistry.sendTurn({
      sessionId,
      workspaceId,
      displayPrompt,
      outgoingPrompt,
      agentPreset: DEFAULT_AGENT_PRESET,
      model: agentModel,
      reasoningEffort: agentReasoningEffort,
      cwd,
      focusedStageViewId,
      citedStageViewId,
      workspaceSignals: [...composer.view.workspaceSignals],
      knownSkills: [...composer.view.skills],
      ...(screenInkAttachments && screenInkAttachments.length > 0 ? { screenInkAttachments } : {}),
      restoreDraftOnError,
      onSelectSession: (nextSid) => onSelectSession(nextSid),
      onErrorRecovery: ({ sessionId: failedSid, originWorkspaceId }) => {
        if (screenInkAttachments && screenInkAttachments.length > 0) {
          screenInkStore.restorePendingSnapshots(screenInkAttachments);
        }
        const liveScope = draftScopeRef.current;
        const stillOnSendScope =
          liveScope.workspaceId === originWorkspaceId
          && (liveScope.sessionId === sendScope.sessionId || liveScope.sessionId === failedSid);
        if (!stillOnSendScope) return;
        const sendScopeCurrentDraft =
          textareaRef.current?.value
          ?? getSessionComposerDraft(originWorkspaceId, failedSid ?? sendScope.sessionId);
        const recovered = composer.recoverAfterError({
          currentDraft: sendScopeCurrentDraft,
          restoreDraftOnError,
        });
        const targetSid = failedSid ?? sendScope.sessionId;
        if (!getSessionComposerDraft(originWorkspaceId, targetSid) && recovered.draft) {
          setSessionComposerDraft(originWorkspaceId, targetSid, recovered.draft);
        }
      },
      onTurnSettled: ({ sessionId: settledSid }) => {
        const liveScope = draftScopeRef.current;
        if (liveScope.sessionId === settledSid || (sendScope.sessionId === null && liveScope.sessionId === null)) {
          feedEndRef.current?.scrollIntoView?.({ behavior: preferredScrollBehavior(), block: 'end' });
        }
      },
    });
  };

  const handleSend = async () => {
    const trimmed = draft.trim();
    const hasPendingInk = screenInkStore.getSnapshot().pendingSnapshots.length > 0;
    if ((!trimmed && !hasPendingInk) || sending || writeBlocked) return;

    const effectiveText = trimmed || (
      isEn
        ? 'Please inspect the attached Screen Ink snapshot.'
        : '请结合我圈出的屏幕标注快照进行分析。'
    );

    const skillErr = composer.validateSlashInvocation(effectiveText);
    if (skillErr) {
      setLocalValidationError(skillErr);
      return;
    }

    const screenInkAttachments = screenInkStore.consumePendingSnapshots();
    const outgoingPrompt = composeSessionTurnPrompt({
      userText: effectiveText,
      workspaceId,
      slice,
    });
    const cwd = composer.resolveWorkspaceCwd(workspaceId);
    const citedStageViewId = resolvePrimaryCitedStageViewId(slice);
    const focusedStageViewId = resolveFocusedStageViewId(slice);

    await dispatchSessionTurn({
      displayPrompt: effectiveText,
      outgoingPrompt,
      cwd,
      focusedStageViewId,
      citedStageViewId,
      restoreDraftOnError: trimmed,
      screenInkAttachments,
    });
  };

  const effectiveSessionId = sessionId ?? parsedSession.sessionId ?? null;
  const handleChatDraftApplied = useCallback(
    (prompt: string) => {
      syncComposerCursor(prompt.length);
      restoreComposerFocusAndCaret(prompt.length);
    },
    [restoreComposerFocusAndCaret, syncComposerCursor],
  );

  // Sync Session Mode turn context & draft-restore handlers onto the independent voice orchestrator
  useEffect(() => {
    voiceOrchestrator.setTurnContextResolver(({ sessionId: targetSid, workspaceId: targetWsId, text }) => {
      const clean = text.trim();
      if (!clean || writeBlocked) return null;
      const pendingInkSnapshots = screenInkStore.consumePendingSnapshots();
      if (pendingInkSnapshots.length > 0) {
        void screenInkStore.clearOverlay('voice-submitted');
      }
      const outgoingPrompt = composeSessionTurnPrompt({
        userText: clean,
        workspaceId: targetWsId ?? workspaceId,
        slice,
      });
      const cwd = composer.resolveWorkspaceCwd(targetWsId ?? workspaceId);
      return {
        sessionId: targetSid,
        workspaceId: targetWsId ?? workspaceId,
        displayPrompt: clean,
        outgoingPrompt,
        agentPreset: DEFAULT_AGENT_PRESET,
        model: agentModel,
        reasoningEffort: agentReasoningEffort,
        cwd,
        focusedStageViewId: resolveFocusedStageViewId(slice),
        citedStageViewId: resolvePrimaryCitedStageViewId(slice),
        workspaceSignals: [...composer.view.workspaceSignals],
        knownSkills: [...composer.view.skills],
        ...(pendingInkSnapshots.length > 0 ? { screenInkAttachments: pendingInkSnapshots } : {}),
        restoreDraftOnError: clean,
        onErrorRecovery: () => {
          if (pendingInkSnapshots.length > 0) {
            screenInkStore.restorePendingSnapshots(pendingInkSnapshots);
          }
        },
        onSelectSession: (nextSid) => onSelectSession(nextSid),
      };
    });
    voiceOrchestrator.setDraftAppliedHandler(({ sessionId: targetSid, text }) => {
      if (targetSid === sessionId || (!targetSid && !sessionId)) {
        composer.applyVoiceDraft(text);
      }
    });
    return () => {
      voiceOrchestrator.setTurnContextResolver(null);
      voiceOrchestrator.setDraftAppliedHandler(null);
    };
  }, [
    writeBlocked,
    workspaceId,
    sessionId,
    slice,
    composer,
    agentModel,
    agentReasoningEffort,
    onSelectSession,
  ]);

  useEffect(() => {
    let cancelled = false;
    const targetCwd = composer.resolveWorkspaceCwd(workspaceId);
    void listSessions()
      .then((res) => {
        if (cancelled || !Array.isArray(res.sessions)) return;
        const filtered = targetCwd
          ? res.sessions.filter((item) => !item.cwd || item.cwd === targetCwd)
          : res.sessions;
        const source = filtered.length > 0 ? filtered : res.sessions;
        setHostAvailableSessions(
          source.slice(0, 24).map((item) => ({
            id: item.id,
            title: sessionLabel(item),
          })),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [composer, workspaceId, effectiveSessionId, voiceSnap.listening]);

  const availableVoiceSessions = useMemo<VoiceBoundSessionOption[]>(() => {
    const out: VoiceBoundSessionOption[] = [];
    const seen = new Set<string>();
    const pushOpt = (opt: VoiceBoundSessionOption) => {
      const key = opt.id ?? '__new__';
      if (seen.has(key)) return;
      seen.add(key);
      out.push(opt);
    };
    if (effectiveSessionId) {
      pushOpt({ id: effectiveSessionId, title: resolvedTitle });
    }
    if (Array.isArray(providedAvailableSessions)) {
      for (const item of providedAvailableSessions) {
        if (item.id) pushOpt(item);
      }
    }
    for (const item of hostAvailableSessions) {
      if (item.id) pushOpt(item);
    }
    return out;
  }, [effectiveSessionId, resolvedTitle, providedAvailableSessions, hostAvailableSessions]);

  useEffect(() => {
    floatingSubtitleBridge.setBoundSessionTitleResolver((sid) => {
      const matched = sid ? availableVoiceSessions.find((s) => s.id === sid) : undefined;
      return matched?.title || resolvedTitle;
    });
    floatingSubtitleBridge.setAvailableSessions(
      availableVoiceSessions
        .filter((s): s is { id: string; title: string } => typeof s.id === 'string' && s.id.length > 0),
    );
    return () => {
      floatingSubtitleBridge.setBoundSessionTitleResolver(null);
    };
  }, [resolvedTitle, availableVoiceSessions]);

  const handleToggleLiveVoice = useCallback(async () => {
    if (writeBlocked) return;
    await liveVoiceController.toggleCapture({
      mode: 'session',
      sessionId: effectiveSessionId,
      workspaceId,
    });
  }, [writeBlocked, effectiveSessionId, workspaceId]);

  const handleOpenVoiceMicSettings = useCallback(() => {
    const permBridge = getDefaultHostEnvironmentPort().getDesktopBridge()?.permissions;
    if (permBridge && typeof permBridge.openSystemSettings === 'function') {
      void permBridge.openSystemSettings('microphone');
    }
  }, []);
  const latestTurn = parsedSession.turns.at(-1) ?? null;
  const latestTurnSentNodeId = latestTurn
    ? (findExistingTurnHandoffNode(canvasNodes, effectiveSessionId, latestTurn)?.id ?? null)
    : null;
  const normalizedModel = toCanvasModelId(agentModel);

  return (
    <aside
      id={id}
      className="wb-session-chat-pane"
      data-session-chat-pane=""
      hidden={collapsed || undefined}
      aria-label={isEn ? 'Session Chat' : '会话栏'}
    >
      {/* Chat Pane Header */}
      <header className="wb-session-chat-head">
        <div className="wb-session-chat-title-row">
          <div className="wb-session-chat-title-group">
            <span className="wb-session-chat-kicker">{isEn ? 'Session' : '当前会话'}</span>
            {editingTitle ? (
              <form
                className="wb-session-chat-title-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSaveTitle();
                }}
              >
                <input
                  type="text"
                  className="wb-session-chat-title-input"
                  data-session-title-input=""
                  aria-label={isEn ? 'Edit session title' : '编辑会话标题'}
                  value={titleDraft}
                  autoFocus
                  onChange={(e) => setTitleDraft(e.currentTarget.value)}
                  onCompositionStart={() => { titleComposingRef.current = true; }}
                  onCompositionEnd={() => { titleComposingRef.current = false; }}
                  onBlur={() => { void handleSaveTitle(); }}
                  onKeyDown={(e) => {
                    if (isImeComposing(e, titleComposingRef.current)) {
                      if (e.key === 'Enter') e.preventDefault();
                      return;
                    }
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveTitle();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingTitle(false);
                    }
                  }}
                />
              </form>
            ) : (
              <div className="wb-session-chat-title-display">
                <button
                  type="button"
                  className="wb-session-chat-title-btn"
                  data-session-chat-active-id={sessionId ?? ''}
                  title={resolvedTitle}
                  disabled={writeBlocked}
                  onClick={() => {
                    setTitleDraft(resolvedTitle);
                    setEditingTitle(true);
                  }}
                >
                  <span className="wb-session-chat-title">{resolvedTitle}</span>
                </button>
                {titleSyncStatus !== 'synced' ? (
                  <span
                    className="wb-badge"
                    data-session-title-sync-status={titleSyncStatus}
                    role="status"
                    title={titleSyncError ?? undefined}
                  >
                    {isEn ? 'Local only · Not synced' : '仅本机显示 · 未同步'}
                  </span>
                ) : null}
              </div>
            )}
          </div>
          {onCollapseChat ? (
            <button
              type="button"
              className="wb-report-foot-btn wb-session-chat-collapse-btn"
              data-session-chat-collapse=""
              aria-label={isEn ? 'Collapse chat pane' : '折叠对话栏'}
              title={isEn ? 'Collapse chat pane' : '折叠对话栏'}
              onClick={onCollapseChat}
            >
              <Icon name="chevron-right" size={13} />
              <span>{isEn ? 'Hide' : '收起'}</span>
            </button>
          ) : null}
        </div>

        <div className="wb-session-chat-head-actions">
          <button
            type="button"
            className={`wb-report-foot-btn${sending && confirmNewWhileStreaming ? ' is-danger' : ''}`}
            data-session-chat-new=""
            data-session-chat-new-confirming={sending && confirmNewWhileStreaming ? 'true' : undefined}
            disabled={writeBlocked}
            onClick={handleNewSession}
          >
            {sending && confirmNewWhileStreaming
              ? (isEn ? 'Confirm stop & new' : '确认中断并新建')
              : (isEn ? '+ New' : '+ 新会话')}
          </button>
          <button
            type="button"
            className="wb-report-foot-btn"
            data-session-chat-fork=""
            disabled={writeBlocked || !sessionId || sending}
            onClick={() => { void handleForkSession(); }}
          >
            {isEn ? 'Fork' : '分叉'}
          </button>
          <button
            type="button"
            className={`wb-report-foot-btn${latestTurnSentNodeId ? ' is-active' : ''}`}
            data-session-chat-send-canvas=""
            data-session-chat-sent-node={latestTurnSentNodeId ?? undefined}
            disabled={canvasWriteBlocked || !latestTurn}
            onClick={() => {
              if (!latestTurn) return;
              if (latestTurnSentNodeId && onOpenCanvasNode) {
                onOpenCanvasNode(latestTurnSentNodeId);
                return;
              }
              onSendTurnToCanvas(latestTurn, effectiveSessionId);
            }}
          >
            {latestTurnSentNodeId
              ? (isEn ? 'On Canvas · View' : '已在画布 · 查看')
              : (isEn ? 'To Canvas' : '发送到画布')}
          </button>
          <div ref={moreWrapRef} className="wb-session-chat-more-wrap">
            <button
              ref={moreTriggerRef}
              type="button"
              className="wb-report-foot-btn"
              data-session-chat-more=""
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              aria-label={isEn ? 'More session actions' : '更多会话操作'}
              onClick={() => setMoreOpen((prev) => !prev)}
            >
              ⋯
            </button>
            {moreOpen ? (
              <div className="wb-session-chat-menu" role="menu" data-session-chat-menu="">
                <button
                  type="button"
                  role="menuitem"
                  className="wb-session-chat-menu-item"
                  data-session-chat-reload=""
                  disabled={!sessionId || loadingLog}
                  onClick={() => {
                    setMoreOpen(false);
                    if (sessionId) void refreshActiveSessionLog(sessionId);
                  }}
                >
                  {isEn ? 'Reload session log' : '刷新会话记录'}
                </button>
              </div>
            ) : null}
          </div>
        </div>
        {sending && confirmNewWhileStreaming ? (
          <div
            className="wb-session-stream-guard"
            role="alertdialog"
            aria-label={isEn ? 'Confirm interrupting active reply' : '边界确认：中断正在生成的回复'}
            data-session-new-streaming-guard=""
          >
            <span className="wb-session-stream-guard-copy">
              {isEn
                ? 'A reply is still streaming. Interrupt it and start a new session?'
                : '当前回复仍在流式生成，确认中断并开启新会话？'}
            </span>
            <div className="wb-session-stream-guard-actions">
              <button
                type="button"
                className="wb-report-foot-btn is-danger"
                data-session-new-streaming-confirm=""
                onClick={() => { void executeResetNewSession(); }}
              >
                {isEn ? 'Confirm stop & new' : '确认中断并新建'}
              </button>
              <button
                type="button"
                className="wb-report-foot-btn"
                data-session-new-streaming-cancel=""
                onClick={() => sessionTurnRegistry.setConfirmNewWhileStreaming(sessionId, false)}
              >
                {isEn ? 'Keep streaming' : '继续生成'}
              </button>
            </div>
          </div>
        ) : null}
      </header>

      {/* Linear message feed */}
      <div className="wb-session-chat-body" data-session-chat-body="">
        {loadError ? (
          <div className="wb-warning" role="alert" data-session-chat-load-error="">
            <span>{loadError}</span>
          </div>
        ) : null}

        {loadingLog && parsedSession.turns.length === 0 ? (
          <div className="wb-report-loading-well" role="status">
            <div className="wb-report-linear-bar" aria-hidden="true" />
            <div className="wb-report-skeleton-line" />
          </div>
        ) : null}

        {parsedSession.turns.map((turn) => {
          const userParts = splitUserCitedPrefix(turn.question);
          const turnReceipt = receiptsByTurn.get(turn.index);
          const turnStageEvents = stageEventsByTurn.get(turn.index) ?? [];
          const sentTurnNodeId = findExistingTurnHandoffNode(canvasNodes, effectiveSessionId, turn)?.id ?? null;

          return (
            <div
              key={`${turn.index}-${turn.userMessageId ?? turn.startSeq ?? 't'}`}
              className="wb-session-turn"
              data-session-turn={turn.index}
            >
              {turn.question ? (
                <article className="wb-session-msg is-user" data-session-msg-role="user">
                  {userParts.stageContext ? (
                    <details className="wb-session-msg-stage-pill" data-session-msg-stage-context="">
                      <summary className="wb-session-msg-stage-summary">
                        <span>
                          {isEn ? 'Stage' : '当前舞台态'} · {userParts.stageContext.summaryLine}
                        </span>
                      </summary>
                      <ul className="wb-session-msg-stage-list">
                        {userParts.stageContext.rawLines.map((line, idx) => (
                          <li key={idx}>{line}</li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  {userParts.citedCount > 0 ? (
                    <div className="wb-session-msg-cited-note">
                      {isEn
                        ? `Cited ${userParts.citedCount} view(s): ${userParts.citedTitles.join(', ')}`
                        : `已引用 ${userParts.citedCount} 个视图：${userParts.citedTitles.join('、')}`}
                    </div>
                  ) : null}
                  <div className="wb-session-msg-text">{userParts.body}</div>
                </article>
              ) : null}

              {(turn.response || turnReceipt || turnStageEvents.length > 0 || turnMountsByIndex[turn.index]) ? (
                <article className="wb-session-msg is-assistant" data-session-msg-role="assistant">
                  <DynamicSkillMountStrip
                    state={turnMountsByIndex[turn.index]}
                    surface="session"
                    locale={locale}
                  />
                  {turn.response ? (
                    <div className="wb-session-msg-markdown">
                      <SafeMarkdownView
                        text={turn.response}
                        generativeUi={{
                          mode: 'interactive',
                          isStreaming: false,
                          stageAnchor: createTurnStageAnchorPolicy(turn.index),
                          host: {
                            kind: 'session-chat',
                            workspaceId,
                            sessionId: effectiveSessionId,
                            turnIndex: turn.index,
                            turnQuestion: turn.question,
                            locale,
                            writeBlocked,
                            onDraftApplied: handleChatDraftApplied,
                          },
                        }}
                      />
                    </div>
                  ) : null}

                  {/* Clickable Stage Action status chips */}
                  {turnStageEvents.length > 0 ? (
                    <div className="wb-session-stage-chips" data-session-turn-stage-chips={turn.index}>
                      {turnStageEvents.map((evt) => {
                        const logged = actionLogById.get(evt.id);
                        const isBlocked = logged
                          ? !logged.applied
                          : (evt.kind === 'stage_action' && hasUnsafeStageActionMutationFlag(evt.rawAction));
                        const canNavigate = !isBlocked && Boolean(evt.reportId || evt.stageViewId);
                        const labelText = logged?.summary || evt.summary;
                        return (
                          <button
                            key={evt.id}
                            type="button"
                            className={`wb-session-stage-chip${isBlocked ? ' is-blocked' : ''}`}
                            data-session-stage-chip={evt.id}
                            data-session-stage-action={evt.action ?? evt.kind}
                            data-session-stage-chip-status={isBlocked ? 'blocked' : 'applied'}
                            data-session-stage-target={evt.reportId ?? evt.stageViewId ?? ''}
                            disabled={!canNavigate}
                            title={isBlocked ? (logged?.fallbackNotice || labelText) : labelText}
                            onClick={() => {
                              if (isBlocked) return;
                              if (evt.reportId) {
                                focusReport(workspaceId, evt.reportId);
                              } else if (evt.stageViewId) {
                                setActiveStageView(workspaceId, evt.stageViewId);
                              }
                            }}
                          >
                            <Icon name={isBlocked ? 'alert' : 'chart'} size={11} />
                            <span>{labelText}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {/* Collapsible Tool-Read Receipt strip */}
                  {turnReceipt && turnReceipt.entries.length > 0 ? (
                    <details
                      className="wb-session-receipt-strip"
                      data-session-turn-receipt={turn.index}
                    >
                      <summary className="wb-session-receipt-summary">
                        <span>
                          {isEn ? 'Tool-Read Receipt' : '实读回执'} · {summarizeReceiptCounts(turnReceipt, locale)}
                        </span>
                      </summary>
                      <ul className="wb-session-receipt-list">
                        {turnReceipt.entries.map((entry) => (
                          <li
                            key={entry.id}
                            className={`wb-session-receipt-item${entry.status === 'error' ? ' is-error' : ''}`}
                            data-receipt-provenance={entry.provenance ?? (entry.kind === 'mcp-read' ? 'external/not_evidence' : undefined)}
                          >
                            <code className="wb-session-receipt-tool">{entry.tool}</code>
                            {entry.provenance === 'external/not_evidence' || entry.kind === 'mcp-read' ? (
                              <code className="wb-session-receipt-provenance">external / not_evidence</code>
                            ) : null}
                            <span className="wb-session-receipt-detail">
                              {entry.path ?? entry.summary ?? entry.evidenceRecordId ?? entry.kind}
                              {entry.lineRange ? ` (L${entry.lineRange.start}–${entry.lineRange.end})` : ''}
                              {entry.pageRange ? ` (p.${entry.pageRange.start}–${entry.pageRange.end})` : ''}
                            </span>
                            <span className="wb-session-receipt-status">
                              {entry.status === 'ok' ? 'OK' : (entry.errorDetail || 'ERR')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}

                  <div className="wb-session-turn-foot">
                    <button
                      type="button"
                      className={`wb-report-foot-btn${sentTurnNodeId ? ' is-active' : ''}`}
                      data-chat-send-canvas={turn.index}
                      data-chat-sent-node={sentTurnNodeId ?? undefined}
                      disabled={canvasWriteBlocked}
                      onClick={() => {
                        if (sentTurnNodeId && onOpenCanvasNode) {
                          onOpenCanvasNode(sentTurnNodeId);
                          return;
                        }
                        onSendTurnToCanvas(turn, effectiveSessionId);
                      }}
                    >
                      {sentTurnNodeId
                        ? (isEn ? 'On Canvas · View' : '已在画布 · 查看')
                        : (isEn ? 'Send to Canvas' : '发送到画布')}
                    </button>
                  </div>
                </article>
              ) : null}
            </div>
          );
        })}

        {/* Inline Runtime Host Approval cards */}
        {approvals.map((approval) => (
          <InlineRuntimeApprovalCard
            key={approval.id}
            approval={approval}
            locale={locale}
            disabled={writeBlocked}
            onAllowOnce={(item) => handleAnswerApproval(item, 'allowed-once')}
            onRejectOnce={(item) => handleAnswerApproval(item, 'rejected')}
            onSubmitAnswers={handleAnswerApprovalForm}
          />
        ))}

        {/* Live streaming assistant reply */}
        {(sending || streamingMount) ? (
          <article className="wb-session-msg is-assistant is-streaming" data-session-chat-streaming="">
            <DynamicSkillMountStrip
              state={streamingMount}
              surface="session"
              locale={locale}
            />
            {sending ? <div className="wb-report-linear-bar" aria-hidden="true" /> : null}
            {activeToolHint ? (
              <div className="wb-session-tool-hint">
                <code>{activeToolHint}</code>
              </div>
            ) : null}
            {streamText ? (
              <div className="wb-session-msg-markdown">
                <SafeMarkdownView
                  text={streamText}
                  generativeUi={{
                    mode: 'interactive',
                    isStreaming: true,
                    stageAnchor: streamingStageAnchorPolicy,
                    host: {
                      kind: 'session-chat',
                      workspaceId,
                      sessionId: effectiveSessionId,
                      locale,
                      readOnly: true,
                    },
                  }}
                />
              </div>
            ) : sending ? (
              <p className="wb-report-empty-note" role="status">
                {isEn ? 'Running in host session…' : '正在宿主会话中生成回复…'}
              </p>
            ) : null}
          </article>
        ) : null}

        <div ref={feedEndRef} />
      </div>

      {/* Docked Composer */}
      <div className="wb-session-chat-foot" data-session-chat-composer-shell="">
        {/* Default-mounted compact Stage Context chip (single-turn dismissible + expandable metadata preview) */}
        {stageContextSnapshot ? (
          isStageContextAttached ? (
            <div
              className="wb-session-stage-ctx-wrap"
              data-stage-context-chip=""
              data-stage-context-state="attached"
            >
              <div className="wb-session-stage-ctx-row">
                <button
                  type="button"
                  className="wb-session-stage-ctx-trigger"
                  data-stage-context-preview-toggle=""
                  aria-expanded={stageCtxPreviewOpen}
                  onClick={() => sessionTurnRegistry.setStageContextPreviewOpen(sessionId, !stageCtxPreviewOpen)}
                >
                  <span className="wb-session-stage-ctx-kicker">
                    {isEn ? 'Stage' : '当前舞台态'}
                  </span>
                  <span className="wb-session-stage-ctx-summary">
                    {(() => {
                      const summaryParts = [
                        stageContextSnapshot.activeViewLabel || null,
                        stageContextSnapshot.sharedFilterSummary || null,
                        stageContextSnapshot.hasSemanticMissing
                          ? (stageContextSnapshot.payload.excludeSemanticMissing
                              ? (isEn ? 'Missing excl.' : '排除缺失码')
                              : (isEn ? 'Raw missing' : '含缺失码'))
                          : null,
                        stageContextSnapshot.focusedEntityLabel
                          ? `${isEn ? 'Focus' : '聚焦'}:${stageContextSnapshot.focusedEntityLabel}`
                          : null,
                      ].filter(Boolean);
                      if (summaryParts.length > 0) return summaryParts.join(' · ');
                      const count = stageContextSnapshot.visibleCardIds.length;
                      if (count > 0) {
                        return isEn ? `${count} active view(s)` : `${count} 个探索视图`;
                      }
                      return isEn ? 'Current stage' : '当前舞台';
                    })()}
                  </span>
                </button>
                <button
                  type="button"
                  className="wb-session-stage-ctx-dismiss"
                  data-stage-context-dismiss=""
                  aria-label={isEn ? 'Dismiss stage context for this turn' : '本轮关闭当前舞台态'}
                  title={isEn ? 'Dismiss for this turn (restores after send)' : '本轮移除（发送后自动恢复）'}
                  onClick={() => {
                    sessionTurnRegistry.setStageContextPreviewOpen(sessionId, false);
                    dismissStageContextForTurn(workspaceId);
                  }}
                >
                  ×
                </button>
              </div>
              {stageCtxPreviewOpen ? (
                <div className="wb-session-stage-ctx-preview" data-stage-context-preview="">
                  {stageContextSnapshot.activeViewLabel ? (
                    <div className="wb-session-stage-ctx-preview-row">
                      <span className="wb-session-stage-ctx-preview-key">{isEn ? 'View' : '当前视角'}</span>
                      <span>
                        {stageContextSnapshot.activeViewLabel}
                        {stageContextSnapshot.payload.stageViewId ? ` (${stageContextSnapshot.payload.stageViewId})` : ''}
                      </span>
                    </div>
                  ) : null}
                  {stageContextSnapshot.hasSemanticMissing ? (
                    <div className="wb-session-stage-ctx-preview-row">
                      <span className="wb-session-stage-ctx-preview-key">{isEn ? 'Missing mode' : '语义缺失码'}</span>
                      <span>{stageContextSnapshot.missingModeLabel}</span>
                    </div>
                  ) : null}
                  {stageContextSnapshot.sharedFilterSummary ? (
                    <div className="wb-session-stage-ctx-preview-row">
                      <span className="wb-session-stage-ctx-preview-key">{isEn ? 'Shared filters' : '共享筛选'}</span>
                      <span>{stageContextSnapshot.sharedFilterSummary}</span>
                    </div>
                  ) : null}
                  {stageContextSnapshot.focusedEntityLabel ? (
                    <div className="wb-session-stage-ctx-preview-row">
                      <span className="wb-session-stage-ctx-preview-key">{isEn ? 'Focused' : '聚焦实体'}</span>
                      <span>{stageContextSnapshot.focusedEntityLabel}</span>
                    </div>
                  ) : null}
                  {stageContextSnapshot.selectedVariableLabel ? (
                    <div className="wb-session-stage-ctx-preview-row">
                      <span className="wb-session-stage-ctx-preview-key">{isEn ? 'Variable' : '当前变量'}</span>
                      <span>{stageContextSnapshot.selectedVariableLabel}</span>
                    </div>
                  ) : null}
                  {stageContextSnapshot.visibleCardIds.length > 0 ? (
                    <div className="wb-session-stage-ctx-preview-row">
                      <span className="wb-session-stage-ctx-preview-key">{isEn ? 'Visible cards' : '活跃/可见卡片'}</span>
                      <code>
                        {stageContextSnapshot.payload.activeReportId
                          ? `${stageContextSnapshot.payload.activeReportId} · `
                          : ''}
                        {stageContextSnapshot.visibleCardIds.join(', ')}
                      </code>
                    </div>
                  ) : null}
                  {stageContextSnapshot.payload.analysisIndexFingerprint ? (
                    <div className="wb-session-stage-ctx-preview-row">
                      <span className="wb-session-stage-ctx-preview-key">{isEn ? 'Index fp' : '索引指纹'}</span>
                      <code>{stageContextSnapshot.payload.analysisIndexFingerprint}</code>
                    </div>
                  ) : null}
                  <div className="wb-session-stage-ctx-preview-foot">
                    <span className="wb-session-stage-ctx-budget">
                      {isEn
                        ? `Metadata only (no raw tables) · ${stageContextSnapshot.byteLength} / ${MAX_STAGE_CONTEXT_PREFIX_BYTES} B`
                        : `仅透传轻量元数据（不含原始数据表）· ${stageContextSnapshot.byteLength} / ${MAX_STAGE_CONTEXT_PREFIX_BYTES} B`}
                    </span>
                    <button
                      type="button"
                      className="wb-session-stage-ctx-disable"
                      data-stage-context-disable=""
                      onClick={() => {
                        sessionTurnRegistry.setStageContextPreviewOpen(sessionId, false);
                        setStageContextEnabled(workspaceId, false);
                      }}
                    >
                      {isEn ? 'Pause for workspace' : '暂停本工作区自动附带'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div
              className="wb-session-stage-ctx-wrap is-dismissed"
              data-stage-context-chip=""
              data-stage-context-state={slice.stageContextEnabled ? 'dismissed-turn' : 'disabled'}
            >
              <span className="wb-session-stage-ctx-muted">
                {slice.stageContextEnabled
                  ? (isEn
                      ? 'Stage context dismissed for this turn'
                      : '当前舞台态：本轮已移除（发送后自动恢复）')
                  : (isEn
                      ? 'Stage context paused for this workspace'
                      : '当前舞台态：已关闭（不会随消息附带）')}
              </span>
              <button
                type="button"
                className="wb-session-stage-ctx-restore"
                data-stage-context-restore=""
                onClick={() => restoreStageContextForTurn(workspaceId)}
              >
                {isEn ? 'Re-attach' : '重新附带'}
              </button>
            </div>
          )
        ) : null}

        {/* Non-overwriting draft suggestion from isolated panel or phytory-ui when user has unsent text */}
        {!writeBlocked && slice.composerPrefillDraft && draft.trim() !== '' ? (
          <div className="wb-session-prefill-bar" role="status" data-composer-prefill-pending="">
            <span className="wb-session-prefill-text">
              {slice.composerPrefillDraft.panelId
                ? (isEn ? 'Suggested draft from panel: ' : '微面板建议追问草稿（未覆盖当前输入）：')
                : (isEn ? 'Suggested follow-up draft (current input preserved): ' : '建议追问草稿（未覆盖当前输入）：')}
              {slice.composerPrefillDraft.text}
            </span>
            <div className="wb-session-prefill-actions">
              <button
                type="button"
                className="wb-report-foot-btn"
                data-composer-prefill-apply=""
                onClick={() => {
                  const pending = slice.composerPrefillDraft;
                  if (!pending) return;
                  const nextText = draft.trim() ? `${draft.trim()}\n${pending.text}` : pending.text;
                  updateDraft(nextText);
                  composer.syncCursor(nextText.length);
                  consumeComposerPrefillDraft(workspaceId, pending.id);
                  composer.restoreFocusAndCaret(nextText.length);
                }}
              >
                {isEn ? 'Insert draft' : '追加到草稿'}
              </button>
              <button
                type="button"
                className="wb-report-foot-btn"
                data-composer-prefill-dismiss=""
                onClick={() => consumeComposerPrefillDraft(workspaceId, slice.composerPrefillDraft?.id)}
              >
                {isEn ? 'Dismiss' : '忽略'}
              </button>
            </div>
          </div>
        ) : null}

        {/* Removable Screen Ink composite snapshot chips */}
        <ScreenInkAttachmentChips
          snapshots={screenInkSnap.pendingSnapshots}
          locale={locale}
          disabled={writeBlocked}
          error={screenInkSnap.lastError}
          onRemove={(snapshotId) => screenInkStore.removePendingSnapshot(snapshotId)}
          onDismissError={() => screenInkStore.dismissError()}
        />

        {/* Removable cited view chips */}
        {slice.citedReports.length > 0 ? (
          <div className="wb-session-cited-chips" data-session-cited-chips="">
            {slice.citedReports.map((chip) => (
              <span
                key={chip.reportId}
                className="wb-session-cited-chip"
                data-cited-report-chip={chip.reportId}
                data-cited-view-id={chip.viewId ?? undefined}
                data-cited-surface={chip.surface ?? undefined}
              >
                <span className="wb-session-cited-chip-label">
                  {isEn ? `Cited view: ${chip.title}` : `已引用视图：${chip.title}`}
                  {chip.selectedRowSummary ? (isEn ? ' · rows' : ' · 含选定行') : ''}
                </span>
                {chip.viewId ? (
                  <code className="wb-session-cited-chip-id" data-cited-view-id-badge="">
                    {chip.viewId}
                  </code>
                ) : null}
                <button
                  type="button"
                  className="wb-session-cited-chip-remove"
                  data-remove-cited-report={chip.reportId}
                  aria-label={isEn ? `Remove cited view ${chip.title}` : `移除引用视图 ${chip.title}`}
                  onClick={() => removeCitedReport(workspaceId, chip.reportId)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {visibleSendError ? (
          <p className="wb-report-inline-error" role="alert" data-session-chat-send-error="">
            {visibleSendError}
          </p>
        ) : null}

        {/* Shared `/` skill & `@` workspace file autocomplete popups */}
        {composer.view.slashMenuOpen ? (
          <ComposerSlashSkillPopup
            scope="session"
            ownerId="session"
            menuId={composer.slashMenuId}
            locale={locale}
            groupedSkills={composer.view.groupedSkills}
            skillsCount={composer.view.skills.length}
            skillsStatus={composer.view.skillsStatus}
            slashQuery={composer.view.slashMatch?.query ?? ''}
            globalExpanded={composer.view.globalExpanded}
            safeActiveSkillIndex={composer.view.safeActiveSkillIndex}
            onHoverIndex={composer.hoverSlashSkill}
            onSelectSkill={composer.selectSlashSkill}
            onToggleGlobal={composer.toggleGlobalSkills}
            onRetryLoad={composer.retryLoadSkills}
          />
        ) : composer.view.mentionMenuOpen ? (
          <ComposerMentionPopup
            scope="session"
            ownerId="session"
            menuId={composer.mentionMenuId}
            locale={locale}
            workspaceId={workspaceId}
            mentionQuery={composer.view.mentionMatch?.query ?? ''}
            extraMentionOptions={composer.view.extraMentionOptions}
            workspaceMentionOptions={composer.view.workspaceMentionOptions}
            workspaceLoading={composer.view.workspaceMentionLoading}
            safeActiveMentionIndex={composer.view.safeActiveMentionIndex}
            onHoverIndex={composer.hoverMentionOption}
            onSelectOption={composer.selectMentionOption}
          />
        ) : null}

        <InlineVoiceBar
          snapshot={voiceSnap}
          locale={locale}
          boundSessionTitle={
            (voiceSnap.boundSessionId
              ? availableVoiceSessions.find((s) => s.id === voiceSnap.boundSessionId)?.title
              : undefined) || resolvedTitle
          }
          availableSessions={availableVoiceSessions}
          micPermissionDenied={liveVoiceSnap.micPermissionDenied}
          disabled={writeBlocked}
          suppressedByFloatingBar={floatingSubtitleVisible}
          onToggleListening={() => { void handleToggleLiveVoice(); }}
          onSwitchBoundSession={(nextSid) => voiceOrchestrator.bindSession(nextSid, workspaceId)}
          onCancelCountdown={() => voiceOrchestrator.cancelCountdown()}
          onSendNow={() => { void voiceOrchestrator.commitCountdownNow(); }}
          onToggleSubmitMode={() => {
            const nextMode = voiceSnap.submitMode === 'draft-only' ? 'auto-countdown' : 'draft-only';
            void liveVoiceController.setSubmitMode(nextMode);
          }}
          onOpenMicSettings={handleOpenVoiceMicSettings}
          onDismissNotices={() => {
            liveVoiceController.clearMicPermissionDenied();
            voiceOrchestrator.dismissNotices();
          }}
        />

        <div className="wb-session-composer-box">
          <textarea
            ref={textareaRef}
            className="wb-session-composer-input"
            data-session-chat-input=""
            aria-label={isEn ? 'Session message input' : '会话提问内容'}
            {...composer.comboboxAria}
            rows={3}
            disabled={writeBlocked}
            value={draft}
            placeholder={
              isEn
                ? 'Ask a question, use / skills or @ files… (Enter to send, Shift+Enter for newline)'
                : '输入追问，支持 / 禾络技能与 @ 工作区文件…（Enter 发送，Shift+Enter 换行）'
            }
            {...composer.textareaHandlers}
            onKeyDown={(event) => composer.handleTextareaKeyDown(event, handleSend)}
          />

          <div className="wb-session-composer-toolbar" data-session-composer-toolbar="">
            <div className="wb-session-composer-row wb-session-composer-row--primary" data-session-composer-row="primary">
              <button
                type="button"
                className="wb-session-trigger-btn"
                data-session-trigger-slash=""
                title={isEn ? 'Insert / Phytory Skill' : '插入 / 禾络技能'}
                disabled={writeBlocked}
                onClick={() => composer.insertTriggerChar('/')}
              >
                /
              </button>
              <button
                type="button"
                className="wb-session-trigger-btn"
                data-session-trigger-mention=""
                title={workspaceId
                  ? (isEn ? 'Reference @ workspace file' : '引用 @ 工作区文件')
                  : (isEn ? 'Bind a workspace to reference files' : '绑定工作区后可引用 @ 文件')}
                disabled={writeBlocked || !workspaceId}
                onClick={() => composer.insertTriggerChar('@')}
              >
                @
              </button>
              {hasDesktopCapabilities ? (
                <>
                  <button
                    type="button"
                    className={`wb-session-trigger-btn${voiceSnap.listening ? ' is-voice-active' : ''}`}
                    data-session-trigger-voice=""
                    aria-pressed={voiceSnap.listening}
                    aria-label={voiceSnap.listening
                      ? (isEn ? 'Stop Live Voice Listening' : '停止实时语音监听')
                      : (isEn ? 'Start Live Voice Listening' : '开启实时语音监听')}
                    title={voiceSnap.listening
                      ? (isEn ? 'Stop Live Voice Listening' : '停止实时语音监听')
                      : (isEn ? 'Start Live Voice Listening' : '开启实时语音监听')}
                    disabled={writeBlocked}
                    onClick={() => { void handleToggleLiveVoice(); }}
                  >
                    <Icon name={voiceSnap.listening ? 'mic-off' : 'mic'} size={13} />
                  </button>
                  <button
                    type="button"
                    className={`wb-session-trigger-btn${screenInkSnap.activeMode === 'capture' ? ' is-voice-active' : ''}`}
                    data-session-trigger-screen-ink=""
                    aria-label={isEn ? 'Start Screen Ink capture' : '开始屏幕圈图'}
                    title={isEn ? 'Start Screen Ink capture' : '开始屏幕圈图'}
                    disabled={writeBlocked}
                    onClick={() => {
                      void screenInkStore.startCapture({
                        source: 'session-composer',
                        theme: workbenchTheme,
                        locale,
                        sessionId: effectiveSessionId,
                      });
                    }}
                  >
                    <Icon name="pen" size={13} />
                  </button>
                </>
              ) : null}
            </div>

            <div className="wb-session-composer-row wb-session-composer-row--secondary" data-session-composer-row="secondary">
              <ExecutionChannelPicker
                catalog={catalog}
                modelId={normalizedModel}
                reasoningEffort={agentReasoningEffort}
                locale={locale}
                disabled={writeBlocked}
                onSelectModel={(nextModel, nextEffort) => {
                  setAgentModel(toSettingsModelId(nextModel));
                  if (nextEffort !== agentReasoningEffort) {
                    setAgentReasoningEffort(nextEffort);
                  }
                }}
                onSelectReasoningEffort={(nextEffort) => {
                  setAgentReasoningEffort(nextEffort);
                }}
              />

              {sending ? (
                <button
                  type="button"
                  className="wb-session-send-btn is-stop wb-session-send-btn--end"
                  data-session-chat-stop=""
                  onClick={() => { void handleStopStream(); }}
                >
                  {isEn ? 'Stop' : '停止'}
                </button>
              ) : (
                <button
                  type="button"
                  className="wb-session-send-btn wb-session-send-btn--end"
                  data-session-chat-send=""
                  disabled={writeBlocked || (!draft.trim() && screenInkSnap.pendingSnapshots.length === 0)}
                  onClick={() => { void handleSend(); }}
                >
                  {isEn ? 'Send' : '发送'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
