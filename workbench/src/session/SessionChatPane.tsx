import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ExecutionChannelPicker } from '../canvas/ExecutionChannelPicker.tsx';
import { isImeComposing, preferredScrollBehavior } from '../lib/a11y.ts';
import { Icon } from '../canvas/icons.tsx';
import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
import { DomainModePresetSelector } from '../components/DomainModePresetSelector.tsx';
import { DomainQuickTasksPopover } from '../components/DomainQuickTasksPopover.tsx';
import { DynamicSkillMountStrip } from '../components/DynamicSkillMountStrip.tsx';
import {
  LocalRedactionGatePreview,
  LocalRedactionGateToggle,
} from '../components/LocalRedactionGatePreview.tsx';
import {
  createPendingLocalRedactionState,
  useLocalRedactionGate,
} from '../components/useLocalRedactionGate.ts';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { evaluateLocalRedactionGate } from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import {
  isBuiltinPresetId,
  reconcilePendingQuickTask,
  type DomainModeTurnMountState,
} from '../lib/domain-mode-mounting.ts';
import {
  answerRuntimeApproval,
  forkRuntimeSession,
  getAvailableHostModelCatalog,
  getFallbackDshPresets,
  listAvailableHostPresets,
  loadHostSkillsCatalog,
  loadSessionLogWithMeta,
  openRuntimeNativeSession,
  parseSessionEventsFromLogText,
  renameRuntimeSession,
  runSessionModeTurn,
  type AgentApproval,
  type SessionTurnController,
} from '../lib/host-turn-runtime.ts';
import {
  applyMentionSelection,
  buildWorkspaceMentionItems,
  detectMentionQuery,
  type WorkspaceMentionCandidate,
} from '../lib/canvas-mention-autocomplete.ts';
import {
  applySlashSkillSelection,
  detectSlashQuery,
  groupAndFilterSlashSkills,
  slashSkillInvocationError,
} from '../lib/canvas-slash-skills.ts';
import { toCanvasModelId, toSettingsModelId } from '../lib/dsh-model-id.ts';
import { useDomainExtensions, useDomainModes } from '../lib/domain-extensions.ts';
import {
  defaultMaterialsHost,
  hostRejected,
  searchWorkspaceFiles,
  type DshPresetOption,
  type DshSkillOption,
  type HostModelCatalog,
  type HostSession,
  type WorkspaceTreeEntry,
} from '../lib/host-bridge.ts';
import { sessionLabel } from '../lib/session-label.ts';
import { findExistingTurnHandoffNode } from '../lib/session-canvas-handoff.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  buildStageContextSnapshot,
  composeSessionTurnPrompt,
  extractStageEventsFromSessionLog,
  splitUserCitedPrefix,
  stageWorkspaceKey,
  useSessionStageStore,
  type ExtractedSessionStageEvent,
  type StageActionLogEntry,
} from '../lib/session-stage-store.ts';
import type { ParsedSession, SessionTurn } from '../lib/session-turns.ts';
import { DEFAULT_AGENT_MODEL, type WorkbenchLocale } from '../lib/settings.ts';
import { extractToolReadReceiptFromLog, type TurnToolReadReceipt } from '../lib/tool-read-receipt.ts';
import { useWorkbench } from '../store.ts';

export interface SessionChatPaneProps {
  workspaceId: string | null;
  sessionId: string | null;
  locale: WorkbenchLocale;
  onSelectSession: (sessionId: string | null) => void;
  onSendTurnToCanvas: (turn: SessionTurn, sessionId: string | null) => void;
  onOpenCanvasNode?: (nodeId: string) => void;
  /** Optional initial JSONL log used by deterministic SSR / UI tests. */
  initialLogText?: string;
  /** Optional active inline Runtime Host Approval cards for live or SSR rendering. */
  initialApprovals?: readonly AgentApproval[];
  /** Optional initial streaming dynamic skill mount state for deterministic SSR / UI tests. */
  initialStreamingMount?: DomainModeTurnMountState | null;
  /** Optional initial composer draft text (SSR / UI tests). */
  initialDraft?: string;
  /** Optional initial slash skill list (SSR / UI tests). */
  initialSkills?: readonly DshSkillOption[];
  /** Optional initial expanded state for the Stage Context preview panel (SSR / UI tests). */
  initialStageContextPreviewOpen?: boolean;
  /** Optional initial manual pre-redaction toggle state (SSR / UI tests). */
  initialRedactionGateEnabled?: boolean;
  /** Optional initial pending quick task ID (SSR / UI tests). */
  initialQuickTaskId?: string | null;
  /** Optional initial open state for the Local Redaction Gate preview modal (SSR / UI tests). */
  initialPendingRedactionOpen?: boolean;
  /** Optional initial streaming state (SSR / UI tests). */
  initialSending?: boolean;
  /** Optional initial streaming new-session confirmation state (SSR / UI tests). */
  initialConfirmNewWhileStreaming?: boolean;
  /** Optional initial overflow menu open state (SSR / UI tests). */
  initialMoreOpen?: boolean;
}

interface PendingSessionRedactionMeta {
  rawDraft: string;
  activeQuickTaskId: string | null;
}

interface SessionViewData {
  parsed: ParsedSession;
  stageEvents: ExtractedSessionStageEvent[];
  rawEvents: ReadonlyArray<Record<string, unknown>>;
  lastSeq: number;
}

function buildSessionViewData(logText: string, sessionId: string | null): SessionViewData {
  const { events, parsed, lastSeq } = parseSessionEventsFromLogText(logText, sessionId);
  const stageEvents = events.length > 0
    ? extractStageEventsFromSessionLog(events, { sessionId: parsed.sessionId ?? sessionId })
    : [];
  return { parsed, stageEvents, rawEvents: events, lastSeq };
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

function resolveWorkspaceCwd(workspaceId: string | null): string | null {
  if (!workspaceId) return null;
  try {
    const list = defaultMaterialsHost.listWorkspaces();
    const matched = list.find((item) => item.workspaceId === workspaceId);
    return typeof matched?.path === 'string' && matched.path.trim() ? matched.path.trim() : null;
  } catch {
    return null;
  }
}

function summarizeReceiptCounts(receipt: TurnToolReadReceipt, locale: WorkbenchLocale): string {
  const isEn = locale === 'en';
  let reads = 0;
  let cmds = 0;
  let writes = 0;
  let mcpReads = 0;
  let errors = 0;
  for (const entry of receipt.entries) {
    if (entry.status === 'error') errors += 1;
    if (entry.kind === 'file-read') reads += 1;
    else if (entry.kind === 'command') cmds += 1;
    else if (entry.kind === 'artifact-write') writes += 1;
    else if (entry.kind === 'mcp-read') mcpReads += 1;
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

export interface SessionTurnErrorRecoveryInput {
  currentDraft: string;
  restoreDraftOnError: string;
  currentPendingQuickTaskId: string | null;
  activeQuickTaskId: string | null;
  currentManualRedactionGate: boolean;
  redactionGateRequired: boolean;
}

export interface SessionTurnErrorRecoveryResult {
  draft: string;
  pendingQuickTaskId: string | null;
  manualRedactionGate: boolean;
}

/**
 * Restore Session Mode composer state after a failed turn dispatch.
 * When a redaction-gated turn fails and restores raw draft text, the manual
 * redaction gate MUST stay armed (`true`) and any active quick task ID is
 * restored so retrying Send always re-opens `LocalRedactionGatePreview`
 * rather than leaking unredacted text (ADR-0022).
 */
export function recoverSessionComposerAfterTurnError(
  input: SessionTurnErrorRecoveryInput,
): SessionTurnErrorRecoveryResult {
  return {
    draft: input.currentDraft || input.restoreDraftOnError,
    pendingQuickTaskId: input.currentPendingQuickTaskId ?? input.activeQuickTaskId ?? null,
    manualRedactionGate: input.redactionGateRequired ? true : input.currentManualRedactionGate,
  };
}

export function resolveSessionSendRedactionRequirement({
  manualRedactionGate,
  pendingQuickTaskId,
  trimmedDraft,
  effectiveAgentPreset,
  activeQuickTasks,
}: {
  manualRedactionGate: boolean;
  pendingQuickTaskId: string | null;
  trimmedDraft: string;
  effectiveAgentPreset: string;
  activeQuickTasks: readonly DomainQuickTaskDef[];
}): {
  activeQuickTaskId: string | null;
  matchedQuickTask: DomainQuickTaskDef | null;
  triggeredByQuickTask: boolean;
  redactionRequired: boolean;
} {
  const activeQuickTaskId = reconcilePendingQuickTask(
    pendingQuickTaskId,
    trimmedDraft,
    effectiveAgentPreset,
    activeQuickTasks,
  );
  const matchedQuickTask = activeQuickTaskId
    ? activeQuickTasks.find((t) => t.id === activeQuickTaskId) ?? null
    : null;
  const triggeredByQuickTask = matchedQuickTask?.redactionGate === true;
  return {
    activeQuickTaskId,
    matchedQuickTask,
    triggeredByQuickTask,
    redactionRequired: manualRedactionGate || triggeredByQuickTask,
  };
}

export function SessionChatPane({
  workspaceId,
  sessionId,
  locale,
  onSelectSession,
  onSendTurnToCanvas,
  onOpenCanvasNode,
  initialLogText = '',
  initialApprovals = [],
  initialStreamingMount = null,
  initialDraft = '',
  initialSkills,
  initialStageContextPreviewOpen = false,
  initialRedactionGateEnabled = false,
  initialQuickTaskId = null,
  initialPendingRedactionOpen = false,
  initialSending = false,
  initialConfirmNewWhileStreaming = false,
  initialMoreOpen = false,
}: SessionChatPaneProps) {
  const isEn = locale === 'en';
  const wsKey = stageWorkspaceKey(workspaceId);
  const slice = useSessionStageStore((state) => state.byWorkspace[wsKey] ?? EMPTY_WORKSPACE_STAGE_SLICE);
  const lockedTitleBySession = useSessionStageStore((state) => state.lockedTitleBySession);
  const setSessionTitleLocked = useSessionStageStore((state) => state.setSessionTitleLocked);
  const toggleSessionTitleLocked = useSessionStageStore((state) => state.toggleSessionTitleLocked);
  const focusReport = useSessionStageStore((state) => state.focusReport);
  const setActiveStageView = useSessionStageStore((state) => state.setActiveStageView);
  const removeCitedReport = useSessionStageStore((state) => state.removeCitedReport);
  const clearCitedReports = useSessionStageStore((state) => state.clearCitedReports);
  const dismissStageContextForTurn = useSessionStageStore((state) => state.dismissStageContextForTurn);
  const restoreStageContextForTurn = useSessionStageStore((state) => state.restoreStageContextForTurn);
  const setStageContextEnabled = useSessionStageStore((state) => state.setStageContextEnabled);
  const resetStageContextTurnDismissal = useSessionStageStore((state) => state.resetStageContextTurnDismissal);
  const consumeComposerPrefillDraft = useSessionStageStore((state) => state.consumeComposerPrefillDraft);
  const ingestSessionLogEvents = useSessionStageStore((state) => state.ingestSessionLogEvents);
  const loadWorkspaceStage = useSessionStageStore((state) => state.loadWorkspaceStage);

  const agentPreset = useWorkbench((state) => state.agentPreset);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentReasoningEffort = useWorkbench((state) => state.agentReasoningEffort);
  const setAgentPreset = useWorkbench((state) => state.setAgentPreset);
  const setAgentModel = useWorkbench((state) => state.setAgentModel);
  const setAgentReasoningEffort = useWorkbench((state) => state.setAgentReasoningEffort);
  const readOnly = useWorkbench((state) => state.readOnly);
  const presentation = useWorkbench((state) => state.presentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const canvasNodes = useWorkbench((state) => state.nodes);
  const notify = useWorkbench((state) => state.notify);
  const domainExtensions = useDomainExtensions();
  const domainModes = useDomainModes();
  const writeBlocked = readOnly || presentation || switchingProject;

  const [sessionData, setSessionData] = useState<SessionViewData>(() => buildSessionViewData(initialLogText, sessionId));
  const [hostSessionMeta, setHostSessionMeta] = useState<HostSession | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Editable session title & title lock (lock state persists in useSessionStageStore across Canvas ⇄ Session switches)
  const [customTitleBySession, setCustomTitleBySession] = useState<Record<string, string>>({});
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [moreOpen, setMoreOpen] = useState(initialMoreOpen);
  const [confirmNewWhileStreaming, setConfirmNewWhileStreaming] = useState(initialConfirmNewWhileStreaming);

  // Live streaming & Runtime Host Approval state
  const [draft, setDraft] = useState(initialDraft);
  const [stageCtxPreviewOpen, setStageCtxPreviewOpen] = useState(initialStageContextPreviewOpen);
  const [pendingQuickTaskId, setPendingQuickTaskId] = useState<string | null>(initialQuickTaskId);
  const [manualRedactionGate, setManualRedactionGate] = useState(initialRedactionGateEnabled);
  const [sending, setSending] = useState(initialSending);
  const [streamText, setStreamText] = useState('');
  const [activeToolHint, setActiveToolHint] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<AgentApproval[]>([...initialApprovals]);
  const [turnMountsByIndex, setTurnMountsByIndex] = useState<Record<number, DomainModeTurnMountState>>({});
  const [streamingMount, setStreamingMount] = useState<DomainModeTurnMountState | null>(initialStreamingMount);

  // Execution channel state synced with host catalog
  const [presets, setPresets] = useState<DshPresetOption[]>(() => getFallbackDshPresets(locale));
  const [catalog, setCatalog] = useState<HostModelCatalog>(() => ({
    models: [
      {
        id: DEFAULT_AGENT_MODEL,
        name: locale === 'en' ? 'Host default model' : '宿主默认模型',
        provider: 'dsh',
      },
    ],
    defaultSelection: null,
  }));

  // Slash `/` & `@` file mention autocomplete state
  const [cursorPos, setCursorPos] = useState(() => initialDraft.length);
  const [hostSkills, setHostSkills] = useState<DshSkillOption[]>(() => (initialSkills ? [...initialSkills] : []));
  const [workspaceSignals, setWorkspaceSignals] = useState<string[]>([]);
  const [mentionEntries, setMentionEntries] = useState<WorkspaceTreeEntry[]>([]);
  const [popupIndex, setPopupIndex] = useState(0);
  const [popupDismissed, setPopupDismissed] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const titleComposingRef = useRef(false);
  const activeTurnRef = useRef<SessionTurnController | null>(null);

  // Load presets & model catalog (matching CanvasToolbar ADR-0010 channel sync)
  useEffect(() => {
    let active = true;
    setPresets(getFallbackDshPresets(locale));
    void listAvailableHostPresets(locale).then((list) => {
      if (active && list.length > 0) setPresets(list);
    });
    void getAvailableHostModelCatalog().then((nextCatalog) => {
      if (active && (nextCatalog.models.length > 0 || nextCatalog.defaultSelection !== null)) {
        setCatalog(nextCatalog);
      }
    });
    return () => { active = false; };
  }, [domainExtensions, locale]);

  const parsedSession = sessionData.parsed;
  const extractedStageEvents = sessionData.stageEvents;

  // Follow dsh-agent-preset-registry semantics: lock preset after the first turn to protect KV Cache.
  const isPresetLocked = Boolean(sessionId && parsedSession.turns.length > 0);
  const effectiveAgentPreset = isPresetLocked && parsedSession.agentPreset
    ? parsedSession.agentPreset
    : agentPreset;
  const activeDomainMode = useMemo(
    () => domainModes.find((mode) => mode.presetId === effectiveAgentPreset) ?? null,
    [domainModes, effectiveAgentPreset],
  );
  const activeQuickTasks = useMemo(
    () => activeDomainMode?.quickTasks ?? [],
    [activeDomainMode],
  );
  const activeQuickTask = useMemo(
    () => (pendingQuickTaskId ? activeQuickTasks.find((t) => t.id === pendingQuickTaskId) ?? null : null),
    [activeQuickTasks, pendingQuickTaskId],
  );
  const quickTaskRequiresRedaction = activeQuickTask?.redactionGate === true;
  const effectiveRedactionGate = manualRedactionGate || quickTaskRequiresRedaction;

  const focusSessionTextarea = useCallback(() => {
    textareaRef.current?.focus();
  }, []);
  const redactionGateUi = useLocalRedactionGate<PendingSessionRedactionMeta>({
    initialPending: () => {
      if (!initialPendingRedactionOpen || !initialDraft.trim()) return null;
      const initialTrimmed = initialDraft.trim();
      const initialOutgoing = composeSessionTurnPrompt({
        userText: initialTrimmed,
        workspaceId,
        slice,
      });
      const initialCwd = resolveWorkspaceCwd(workspaceId);
      const matchedTask = initialQuickTaskId
        ? activeQuickTasks.find((t) => t.id === initialQuickTaskId) ?? null
        : null;
      return createPendingLocalRedactionState({
        sourceText: initialOutgoing,
        workspacePath: initialCwd,
        triggeredByQuickTask: matchedTask?.redactionGate === true,
        quickTaskTitle: matchedTask?.title ?? null,
        meta: {
          rawDraft: initialTrimmed,
          activeQuickTaskId: matchedTask?.id ?? null,
        },
      });
    },
    onAfterCancel: focusSessionTextarea,
  });
  const pendingRedactionGate = redactionGateUi.pending;

  // Clear pendingQuickTaskId immediately when switching back to builtin mode or leaving the pack.
  useEffect(() => {
    if (!pendingQuickTaskId) return;
    if (isBuiltinPresetId(effectiveAgentPreset) || !activeQuickTasks.some((t) => t.id === pendingQuickTaskId)) {
      setPendingQuickTaskId(null);
    }
  }, [effectiveAgentPreset, activeQuickTasks, pendingQuickTaskId]);

  // Load slash skills and workspace signals via shared 30s TTL cached loader
  useEffect(() => {
    let active = true;
    void loadHostSkillsCatalog({
      sessionId,
      workspaceId,
      agentPreset: effectiveAgentPreset,
    }).then((result) => {
      if (active) {
        setHostSkills(result.skills);
        setWorkspaceSignals(result.workspaceSignals);
      }
    });
    return () => { active = false; };
  }, [sessionId, workspaceId, effectiveAgentPreset, domainExtensions]);

  const stageContextSnapshot = useMemo(
    () => buildStageContextSnapshot(workspaceId, slice, locale),
    [workspaceId, slice, locale],
  );
  const isStageContextAttached = Boolean(
    stageContextSnapshot && slice.stageContextEnabled && !slice.stageContextDismissedForTurn,
  );
  const actionLogById = useMemo(() => {
    const map = new Map<string, StageActionLogEntry>();
    for (const entry of slice.actionLog) {
      map.set(entry.id, entry);
    }
    return map;
  }, [slice.actionLog]);

  // Apply draft-only prefill from `phytory:stage-cite` ONLY when the composer draft is empty
  // (never silently overwrite existing user draft; NEVER auto-submit).
  useEffect(() => {
    const pending = slice.composerPrefillDraft;
    if (!pending) return;
    if (draft.trim() !== '') return;
    setDraft(pending.text);
    setCursorPos(pending.text.length);
    setPopupDismissed(false);
    consumeComposerPrefillDraft(workspaceId, pending.id);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(pending.text.length, pending.text.length);
    });
  }, [slice.composerPrefillDraft, draft, workspaceId, consumeComposerPrefillDraft]);

  const stageEventsByTurn = useMemo(() => {
    const map = new Map<number, ExtractedSessionStageEvent[]>();
    for (const evt of extractedStageEvents) {
      const bucket = map.get(evt.turnIndex);
      if (bucket) bucket.push(evt);
      else map.set(evt.turnIndex, [evt]);
    }
    return map;
  }, [extractedStageEvents]);

  const workspaceRoot = parsedSession.cwd ?? resolveWorkspaceCwd(workspaceId);

  const receiptsByTurn = useMemo(() => {
    const map = new Map<number, TurnToolReadReceipt>();
    for (const turn of parsedSession.turns) {
      const receipt = extractToolReadReceiptFromLog(parsedSession, {
        sessionId: sessionId ?? parsedSession.sessionId ?? '',
        turn,
        workspaceRoot,
      });
      if (receipt.entries.length > 0) {
        map.set(turn.index, receipt);
      }
    }
    return map;
  }, [parsedSession, sessionId, workspaceRoot]);

  const refreshActiveSessionLog = useCallback(async (targetSessionId: string) => {
    setLoadingLog(true);
    setLoadError(null);
    try {
      const { logText: fetched, session } = await loadSessionLogWithMeta(targetSessionId);
      const nextData = buildSessionViewData(fetched, targetSessionId);
      setSessionData(nextData);
      if (session) setHostSessionMeta(session);
      if (nextData.rawEvents.length > 0) {
        ingestSessionLogEvents(workspaceId, nextData.rawEvents, {
          autoRefresh: false,
          sessionId: nextData.parsed.sessionId ?? targetSessionId,
        });
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '读取会话记录失败');
    } finally {
      setLoadingLog(false);
    }
  }, [workspaceId, ingestSessionLogEvents]);

  useEffect(() => {
    setEditingTitle(false);
    setMoreOpen(false);
    setSendError(null);
    if (!sessionId) {
      if (!initialLogText) setSessionData(buildSessionViewData('', null));
      setHostSessionMeta(null);
      return;
    }
    if (initialLogText) {
      const initialData = buildSessionViewData(initialLogText, sessionId);
      setSessionData(initialData);
      ingestSessionLogEvents(workspaceId, initialData.rawEvents, {
        autoRefresh: false,
        sessionId: initialData.parsed.sessionId ?? sessionId,
      });
      return;
    }
    void refreshActiveSessionLog(sessionId);
  }, [sessionId, initialLogText, workspaceId, refreshActiveSessionLog, ingestSessionLogEvents]);

  // Cleanup active turn controller on unmount
  useEffect(() => () => {
    void activeTurnRef.current?.cancel();
    activeTurnRef.current = null;
  }, []);

  // Slash & mention popup calculations
  const slashMatch = useMemo(
    () => (popupDismissed ? null : detectSlashQuery(draft, cursorPos)),
    [draft, cursorPos, popupDismissed],
  );
  const mentionMatch = useMemo(
    () => (popupDismissed || slashMatch || !workspaceId ? null : detectMentionQuery(draft, cursorPos)),
    [draft, cursorPos, popupDismissed, slashMatch, workspaceId],
  );

  const slashSkillsGrouped = useMemo(() => {
    if (!slashMatch) return null;
    return groupAndFilterSlashSkills(hostSkills, slashMatch.query, {
      workspaceSignals,
      includeCatalogDefaults: true,
      agentPreset: effectiveAgentPreset,
    });
  }, [hostSkills, slashMatch, workspaceSignals, effectiveAgentPreset]);

  const slashFlatItems = useMemo<DshSkillOption[]>(() => {
    if (!slashSkillsGrouped) return [];
    return [
      ...slashSkillsGrouped.methodologyGroup.items,
      ...slashSkillsGrouped.researchActionGroup.items,
      ...slashSkillsGrouped.globalGroup.items,
    ].slice(0, 12);
  }, [slashSkillsGrouped]);

  // Search workspace files when `@` popup is active
  useEffect(() => {
    if (!mentionMatch || !workspaceId) {
      setMentionEntries([]);
      return;
    }
    let active = true;
    const query = mentionMatch.query;
    void (async () => {
      try {
        const listed = await defaultMaterialsHost.listFileReferences(workspaceId, query);
        if (active && listed.available && listed.items.length > 0) {
          setMentionEntries(listed.items.slice(0, 12).map((item) => ({
            name: item.path.split('/').pop() || item.path,
            path: item.path,
            kind: item.kind,
            size: 0,
            mtimeMs: 0,
          })));
          return;
        }
      } catch {
        /* fall back to HTTP search */
      }
      const searched = await searchWorkspaceFiles(workspaceId, query, { limit: 12 });
      if (active) {
        setMentionEntries(searched.ok ? searched.items : []);
      }
    })();
    return () => { active = false; };
  }, [mentionMatch, workspaceId]);

  const mentionCandidates = useMemo<WorkspaceMentionCandidate[]>(
    () => buildWorkspaceMentionItems(mentionEntries, [], 12),
    [mentionEntries],
  );

  const popupKind: 'slash' | 'mention' | null = slashMatch && slashFlatItems.length > 0
    ? 'slash'
    : mentionMatch && mentionCandidates.length > 0
      ? 'mention'
      : null;

  useEffect(() => {
    setPopupIndex(0);
  }, [popupKind, slashMatch?.query, mentionMatch?.query]);

  // Title computation
  const activeSessionKey = sessionId ?? '__new__';
  const isTitleLocked = lockedTitleBySession[activeSessionKey] === true;
  const resolvedTitle = customTitleBySession[activeSessionKey]
    ?? parsedSession.title
    ?? hostSessionMeta?.title
    ?? (sessionId
      ? sessionLabel({
          id: sessionId,
          title: hostSessionMeta?.title ?? parsedSession.title,
          cwd: hostSessionMeta?.cwd ?? parsedSession.cwd,
          createdAt: hostSessionMeta?.createdAt,
          mtime: hostSessionMeta?.mtime,
        }, locale)
      : (isEn ? 'New session' : '新会话'));

  const handleSaveTitle = async () => {
    const clean = titleDraft.trim();
    setEditingTitle(false);
    if (!clean) return;
    setCustomTitleBySession((prev) => ({ ...prev, [activeSessionKey]: clean }));
    setSessionTitleLocked(activeSessionKey, true);
    if (sessionId) {
      try {
        await renameRuntimeSession(sessionId, clean);
      } catch { /* keep local title */ }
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
    if (!sending) {
      setConfirmNewWhileStreaming(false);
    }
  }, [sending]);

  useEffect(() => {
    if (!confirmNewWhileStreaming) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setConfirmNewWhileStreaming(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmNewWhileStreaming]);

  const executeResetNewSession = () => {
    setConfirmNewWhileStreaming(false);
    void activeTurnRef.current?.cancel();
    activeTurnRef.current = null;
    setSending(false);
    setStreamText('');
    setActiveToolHint(null);
    setApprovals([]);
    setSendError(null);
    setPendingQuickTaskId(null);
    setStreamingMount(null);
    setTurnMountsByIndex({});
    setSessionData(buildSessionViewData('', null));
    setHostSessionMeta(null);
    onSelectSession(null);
  };

  const handleNewSession = () => {
    if (sending && !confirmNewWhileStreaming) {
      setConfirmNewWhileStreaming(true);
      return;
    }
    executeResetNewSession();
  };

  const handleSelectSessionPreset = (nextPresetId: string) => {
    if (writeBlocked || isPresetLocked) return;
    setAgentPreset(nextPresetId);
    if (isBuiltinPresetId(nextPresetId)) {
      setPendingQuickTaskId(null);
    }
  };

  const handlePickSessionQuickTask = (task: DomainQuickTaskDef) => {
    if (writeBlocked) return;
    setDraft(task.displayPrompt);
    setPendingQuickTaskId(task.id);
    setCursorPos(task.displayPrompt.length);
    setPopupDismissed(false);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(task.displayPrompt.length, task.displayPrompt.length);
    });
  };

  const handleForkSession = async () => {
    if (!sessionId || sending) return;
    try {
      const forkedId = await forkRuntimeSession(sessionId);
      if (forkedId) {
        onSelectSession(forkedId);
        notify('success', isEn ? `Forked session ${forkedId}` : `已分叉新会话 ${forkedId}`);
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '会话分叉失败');
    }
  };

  const handleStopStream = async () => {
    await activeTurnRef.current?.cancel();
    activeTurnRef.current = null;
    setSending(false);
    setActiveToolHint(null);
  };

  const handleAnswerApproval = async (
    approval: AgentApproval,
    decision: 'allowed-once' | 'rejected',
  ) => {
    if (activeTurnRef.current) {
      await activeTurnRef.current.answerApproval(approval, decision);
      return;
    }
    await answerRuntimeApproval({ approval, decision });
    setApprovals((prev) => prev.filter((item) => item.id !== approval.id));
  };

  const handleAnswerApprovalForm = async (
    approval: AgentApproval,
    answers: Array<{ id: string; selected: string[]; custom?: string }>,
  ) => {
    if (activeTurnRef.current) {
      await activeTurnRef.current.answerApprovalForm(approval, answers);
      return;
    }
    await answerRuntimeApproval({ approval, answers });
    setApprovals((prev) => prev.filter((item) => item.id !== approval.id));
  };

  const dispatchSessionTurn = async ({
    displayPrompt,
    outgoingPrompt,
    activeQuickTaskId,
    cwd,
    redactionGateRequired,
    redactionConfirmed,
    restoreDraftOnError,
  }: {
    displayPrompt: string;
    outgoingPrompt: string;
    activeQuickTaskId: string | null;
    cwd: string | null;
    redactionGateRequired: boolean;
    redactionConfirmed: boolean;
    restoreDraftOnError: string;
  }) => {
    const expectedTurnIndex = parsedSession.turns.length;

    setSendError(null);
    setSending(true);
    setStreamText('');
    setActiveToolHint(null);
    setDraft('');
    setPendingQuickTaskId(null);
    setPopupDismissed(false);

    try {
      const turnResult = await runSessionModeTurn({
        sessionId,
        turnsCount: parsedSession.turns.length,
        recordedAgentPreset: parsedSession.agentPreset,
        displayPrompt,
        outgoingPrompt,
        agentPreset: effectiveAgentPreset,
        model: agentModel,
        reasoningEffort: agentReasoningEffort,
        workspaceId,
        cwd,
        quickTaskId: activeQuickTaskId,
        workspaceSignals,
        knownSkills: hostSkills,
        activePackId: activeDomainMode?.packId,
        redactionGateRequired,
        redactionConfirmed,
        attachments: [],
        initialEvents: sessionData.rawEvents,
        initialSeq: sessionData.lastSeq,
        onControllerReady: (controller) => {
          activeTurnRef.current = controller;
        },
        onSelectSession: (nextSid) => onSelectSession(nextSid),
        onBeforeSubmit: () => {
          clearCitedReports(workspaceId);
          resetStageContextTurnDismissal(workspaceId);
        },
        onMountStateChange: (mountState) => {
          setStreamingMount(mountState);
        },
        onStreamText: (fullText) => setStreamText(fullText),
        onToolHint: (hint) => setActiveToolHint(hint),
        onApprovalsChange: (updater) => setApprovals(updater),
        onSessionSnapshot: (snap) => {
          if (snap.sessionMeta) setHostSessionMeta(snap.sessionMeta);
          const stageSource = snap.events ?? snap.logText ?? '';
          const nextStageEvents = stageSource
            ? extractStageEventsFromSessionLog(stageSource, {
              sessionId: snap.parsedSession.sessionId ?? snap.sessionId,
            })
            : [];
          setSessionData((prev) => ({
            parsed: snap.parsedSession,
            stageEvents: nextStageEvents,
            rawEvents: snap.events ?? prev.rawEvents,
            lastSeq: snap.nextSeq,
          }));
          if (stageSource) {
            ingestSessionLogEvents(workspaceId, stageSource, {
              autoRefresh: snap.autoRefresh,
              sessionId: snap.parsedSession.sessionId ?? snap.sessionId,
            });
          }
        },
      });

      if (!turnResult.cancelled) {
        if (turnResult.resolvedMount.phase !== 'idle' && turnResult.resolvedMount.phase !== 'skipped') {
          setTurnMountsByIndex((prev) => ({ ...prev, [expectedTurnIndex]: turnResult.resolvedMount }));
        }
        // Non-blocking stage metadata refresh (marks changed data files stale without auto-rerunning)
        void loadWorkspaceStage(workspaceId, { forceRefresh: true });
      }
    } catch (error) {
      setSendError(error instanceof Error ? error.message : '发送消息失败');
      const recovered = recoverSessionComposerAfterTurnError({
        currentDraft: '',
        restoreDraftOnError,
        currentPendingQuickTaskId: null,
        activeQuickTaskId,
        currentManualRedactionGate: manualRedactionGate,
        redactionGateRequired,
      });
      setDraft((prev) => prev || recovered.draft);
      if (recovered.manualRedactionGate) {
        setManualRedactionGate(true);
      }
      if (recovered.pendingQuickTaskId) {
        setPendingQuickTaskId((prev) => prev ?? recovered.pendingQuickTaskId);
      }
    } finally {
      activeTurnRef.current = null;
      setSending(false);
      setStreamText('');
      setStreamingMount(null);
      setActiveToolHint(null);
      feedEndRef.current?.scrollIntoView?.({ behavior: preferredScrollBehavior(), block: 'end' });
    }
  };

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending || writeBlocked || pendingRedactionGate) return;

    const skillErr = slashSkillInvocationError(trimmed);
    if (skillErr) {
      setSendError(skillErr);
      return;
    }

    const outgoingPrompt = composeSessionTurnPrompt({
      userText: trimmed,
      workspaceId,
      slice,
    });
    const cwd = resolveWorkspaceCwd(workspaceId);
    const {
      activeQuickTaskId,
      matchedQuickTask,
      triggeredByQuickTask,
      redactionRequired,
    } = resolveSessionSendRedactionRequirement({
      manualRedactionGate,
      pendingQuickTaskId,
      trimmedDraft: trimmed,
      effectiveAgentPreset,
      activeQuickTasks,
    });

    // ADR-0022 Local Redaction Gate: execute strictly BEFORE Dynamic Skill Mounting & host dispatch.
    if (redactionRequired) {
      setSendError(null);
      redactionGateUi.open({
        sourceText: outgoingPrompt,
        workspacePath: cwd,
        triggeredByQuickTask,
        quickTaskTitle: matchedQuickTask?.title ?? null,
        meta: {
          rawDraft: trimmed,
          activeQuickTaskId,
        },
      });
      return;
    }

    await dispatchSessionTurn({
      displayPrompt: trimmed,
      outgoingPrompt,
      activeQuickTaskId,
      cwd,
      redactionGateRequired: false,
      redactionConfirmed: false,
      restoreDraftOnError: trimmed,
    });
  };

  const handleConfirmSessionRedaction = async () => {
    const pending = pendingRedactionGate;
    if (!pending || sending || writeBlocked) return;
    redactionGateUi.clear();
    const redactedDisplay = evaluateLocalRedactionGate({
      text: pending.meta.rawDraft,
      workspacePath: pending.workspacePath,
      extraTerms: pending.extraTerms,
    }).redactedText;
    await dispatchSessionTurn({
      displayPrompt: redactedDisplay,
      outgoingPrompt: pending.evaluation.redactedText,
      activeQuickTaskId: pending.meta.activeQuickTaskId,
      cwd: pending.workspacePath,
      redactionGateRequired: true,
      redactionConfirmed: true,
      restoreDraftOnError: pending.meta.rawDraft,
    });
  };

  const applySelectedPopupItem = (idx: number) => {
    if (popupKind === 'slash' && slashMatch) {
      const item = slashFlatItems[idx];
      if (!item || item.datasetReady === false || item.disabled === true) return;
      const { nextText, nextCursor } = applySlashSkillSelection(draft, slashMatch, item.name);
      setDraft(nextText);
      setPendingQuickTaskId(null);
      setCursorPos(nextCursor);
      setPopupDismissed(false);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
      });
      return;
    }
    if (popupKind === 'mention' && mentionMatch) {
      const item = mentionCandidates[idx];
      if (!item) return;
      const { nextText, nextCursor } = applyMentionSelection(draft, mentionMatch, item.insertText);
      setDraft(nextText);
      setCursorPos(nextCursor);
      setPopupDismissed(false);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
      });
    }
  };

  const handleTextareaKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event, composingRef.current)) return;
    const itemCount = popupKind === 'slash' ? slashFlatItems.length : popupKind === 'mention' ? mentionCandidates.length : 0;

    if (popupKind && itemCount > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setPopupIndex((prev) => (prev + 1) % itemCount);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setPopupIndex((prev) => (prev - 1 + itemCount) % itemCount);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        applySelectedPopupItem(popupIndex);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setPopupDismissed(true);
        return;
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  };

  const insertComposerTrigger = (char: '/' | '@') => {
    const el = textareaRef.current;
    const start = el ? el.selectionStart : draft.length;
    const before = draft.slice(0, start);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const inserted = `${needsSpace ? ' ' : ''}${char}`;
    const next = `${before}${inserted}${draft.slice(start)}`;
    const nextCursor = start + inserted.length;
    setDraft(next);
    setCursorPos(nextCursor);
    setPopupDismissed(false);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const effectiveSessionId = sessionId ?? parsedSession.sessionId ?? null;
  const latestTurn = parsedSession.turns.at(-1) ?? null;
  const latestTurnSentNodeId = latestTurn
    ? (findExistingTurnHandoffNode(canvasNodes, effectiveSessionId, latestTurn)?.id ?? null)
    : null;
  const normalizedModel = toCanvasModelId(agentModel);

  return (
    <aside
      className="wb-session-chat-pane"
      data-session-chat-pane=""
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
                <button
                  type="button"
                  className="wb-session-title-lock-btn"
                  data-session-title-locked={isTitleLocked ? 'true' : 'false'}
                  aria-label={isTitleLocked
                    ? (isEn ? 'Title locked (click to unlock)' : '标题已锁定（点击解锁）')
                    : (isEn ? 'Title unlocked (click to lock)' : '标题未锁定（点击锁定）')}
                  title={isTitleLocked ? '标题锁定：阻止自动命名覆盖' : '点击锁定当前标题'}
                  onClick={() => toggleSessionTitleLocked(activeSessionKey)}
                >
                  <Icon name={isTitleLocked ? 'lock' : 'unlock'} size={12} />
                </button>
              </div>
            )}
          </div>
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
            disabled={writeBlocked || !latestTurn}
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
                  data-session-open-host=""
                  disabled={!sessionId}
                  onClick={() => {
                    setMoreOpen(false);
                    if (sessionId && !openRuntimeNativeSession(sessionId)) {
                      notify('info', isEn ? 'Host session view unavailable in this runtime.' : '当前运行环境不支持直接打开宿主原会话。');
                    }
                  }}
                >
                  {isEn ? 'Open in host native session' : '在宿主原会话中打开'}
                </button>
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
                onClick={executeResetNewSession}
              >
                {isEn ? 'Confirm stop & new' : '确认中断并新建'}
              </button>
              <button
                type="button"
                className="wb-report-foot-btn"
                data-session-new-streaming-cancel=""
                onClick={() => setConfirmNewWhileStreaming(false)}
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

        {!loadingLog && parsedSession.turns.length === 0 && !sending ? (
          <div className="wb-session-chat-empty" data-session-chat-empty="">
            <p className="wb-session-chat-empty-title">
              {sessionId
                ? (isEn ? `Session ${sessionId} ready` : `会话 ${sessionId} 已就绪`)
                : (isEn ? 'Start a linear conversation alongside the Report Stage' : '在右侧展开线性对话，实时联动中栏报表台')}
            </p>
            <p className="wb-session-chat-empty-desc">
              {isEn
                ? 'Cite any report card from the center stage, invoke / Phytory Skills, or reference @ workspace files.'
                : '可点击中栏卡片「引用到右侧」带入筛选与明细行，也可使用 / 禾络技能或 @ 工作区文件。新图表与筛选指令将实时推送到中栏。'}
            </p>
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
                        ? `Cited ${userParts.citedCount} report(s): ${userParts.citedTitles.join(', ')}`
                        : `已引用 ${userParts.citedCount} 份报表：${userParts.citedTitles.join('、')}`}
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
                      <SafeMarkdownView text={turn.response} />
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
                      disabled={writeBlocked}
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
                <SafeMarkdownView text={streamText} />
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
                  onClick={() => setStageCtxPreviewOpen((prev) => !prev)}
                >
                  <span className="wb-session-stage-ctx-kicker">
                    {isEn ? 'Stage' : '当前舞台态'}
                  </span>
                  <span className="wb-session-stage-ctx-summary">
                    {[
                      stageContextSnapshot.activeViewLabel,
                      stageContextSnapshot.sharedFilterSummary || null,
                      stageContextSnapshot.payload.excludeSemanticMissing
                        ? (isEn ? 'Missing excl.' : '排除缺失码')
                        : (isEn ? 'Raw missing' : '含缺失码'),
                      stageContextSnapshot.focusedEntityLabel
                        ? `${isEn ? 'Focus' : '聚焦'}:${stageContextSnapshot.focusedEntityLabel}`
                        : null,
                    ].filter(Boolean).join(' · ')}
                  </span>
                </button>
                <button
                  type="button"
                  className="wb-session-stage-ctx-dismiss"
                  data-stage-context-dismiss=""
                  aria-label={isEn ? 'Dismiss stage context for this turn' : '本轮关闭当前舞台态'}
                  title={isEn ? 'Dismiss for this turn (restores after send)' : '本轮移除（发送后自动恢复）'}
                  onClick={() => {
                    setStageCtxPreviewOpen(false);
                    dismissStageContextForTurn(workspaceId);
                  }}
                >
                  ×
                </button>
              </div>
              {stageCtxPreviewOpen ? (
                <div className="wb-session-stage-ctx-preview" data-stage-context-preview="">
                  <div className="wb-session-stage-ctx-preview-row">
                    <span className="wb-session-stage-ctx-preview-key">{isEn ? 'View' : '当前视角'}</span>
                    <span>
                      {stageContextSnapshot.activeViewLabel}
                      {stageContextSnapshot.payload.stageViewId ? ` (${stageContextSnapshot.payload.stageViewId})` : ''}
                    </span>
                  </div>
                  <div className="wb-session-stage-ctx-preview-row">
                    <span className="wb-session-stage-ctx-preview-key">{isEn ? 'Missing mode' : '语义缺失码'}</span>
                    <span>{stageContextSnapshot.missingModeLabel}</span>
                  </div>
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
                        setStageCtxPreviewOpen(false);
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

        {/* Non-overwriting draft suggestion from isolated panel `phytory:stage-cite` when user has unsent text */}
        {slice.composerPrefillDraft && draft.trim() !== '' ? (
          <div className="wb-session-prefill-bar" role="status" data-composer-prefill-pending="">
            <span className="wb-session-prefill-text">
              {isEn ? 'Suggested draft from panel: ' : '微面板建议追问草稿（未覆盖当前输入）：'}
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
                  setDraft(nextText);
                  setCursorPos(nextText.length);
                  consumeComposerPrefillDraft(workspaceId, pending.id);
                  requestAnimationFrame(() => {
                    textareaRef.current?.focus();
                    textareaRef.current?.setSelectionRange(nextText.length, nextText.length);
                  });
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

        {/* Removable cited report chips */}
        {slice.citedReports.length > 0 ? (
          <div className="wb-session-cited-chips" data-session-cited-chips="">
            {slice.citedReports.map((chip) => (
              <span
                key={chip.reportId}
                className="wb-session-cited-chip"
                data-cited-report-chip={chip.reportId}
              >
                <span className="wb-session-cited-chip-label">
                  {isEn ? `Cited report: ${chip.title}` : `已引用报表：${chip.title}`}
                  {chip.selectedRowSummary ? (isEn ? ' · rows' : ' · 含选定行') : ''}
                </span>
                <button
                  type="button"
                  className="wb-session-cited-chip-remove"
                  data-remove-cited-report={chip.reportId}
                  aria-label={isEn ? `Remove citation ${chip.title}` : `移除引用报表 ${chip.title}`}
                  onClick={() => removeCitedReport(workspaceId, chip.reportId)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {sendError ? (
          <p className="wb-report-inline-error" role="alert" data-session-chat-send-error="">
            {sendError}
          </p>
        ) : null}

        {/* Slash `/` or `@` mention autocomplete popup */}
        {popupKind === 'slash' ? (
          <div className="wb-session-composer-popup" role="listbox" data-session-slash-popup="">
            <div className="wb-session-popup-head">
              {isEn ? 'Phytory Skills (/)' : '禾络技能 (/)'}
            </div>
            {slashFlatItems.map((skill, idx) => {
              const isDatasetUnready = skill.datasetReady === false || skill.disabled === true;
              const missingSlots = skill.missingDatasetSlots?.join('、') ?? '';
              if (isDatasetUnready) {
                return (
                  <div
                    key={skill.name}
                    className="wb-skill-option-row is-unready"
                    data-session-slash-unready-row={skill.name}
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={idx === popupIndex}
                      aria-disabled="true"
                      disabled
                      data-session-slash-option={skill.name}
                      data-slash-dataset-ready="false"
                      data-skill-unready="true"
                      title={isEn
                        ? `Bind dataset in Settings first (missing: ${missingSlots || 'unbound'})`
                        : `需先在设置页完成数据集绑定（缺失槽位：${missingSlots || '未绑定'}）`}
                      className={`wb-session-popup-item${idx === popupIndex ? ' is-active' : ''} is-disabled`}
                    >
                      <code className="wb-session-popup-code">/{skill.name}</code>
                      <span className="wb-session-popup-desc">
                        {isEn
                          ? `Dataset required · bind in Settings${missingSlots ? ` (${missingSlots})` : ''}`
                          : `未就绪 · 请前往设置页绑定数据集${missingSlots ? `（${missingSlots}）` : ''}`}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wb-slash-bind-btn"
                      data-slash-open-settings={skill.name}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => useWorkbench.getState().openSettingsSection('desktop-domain-packs')}
                    >
                      {isEn ? 'Bind dataset' : '数据集绑定'}
                    </button>
                  </div>
                );
              }
              return (
                <button
                  key={skill.name}
                  type="button"
                  role="option"
                  aria-selected={idx === popupIndex}
                  data-session-slash-option={skill.name}
                  data-slash-dataset-ready="true"
                  title={skill.description}
                  className={`wb-session-popup-item${idx === popupIndex ? ' is-active' : ''}`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applySelectedPopupItem(idx);
                  }}
                >
                  <code className="wb-session-popup-code">/{skill.name}</code>
                  <span className="wb-session-popup-desc">
                    {skill.titleZh || skill.description || ''}
                  </span>
                </button>
              );
            })}
          </div>
        ) : popupKind === 'mention' ? (
          <div className="wb-session-composer-popup" role="listbox" data-session-mention-popup="">
            <div className="wb-session-popup-head">
              {isEn ? 'Workspace files (@)' : '工作区文件引用 (@)'}
            </div>
            {mentionCandidates.map((item, idx) => (
              <button
                key={`${item.kind}:${item.path}`}
                type="button"
                role="option"
                aria-selected={idx === popupIndex}
                className={`wb-session-popup-item${idx === popupIndex ? ' is-active' : ''}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applySelectedPopupItem(idx);
                }}
              >
                <code className="wb-session-popup-code">@{item.path}</code>
                {item.sizeLabel ? <span className="wb-session-popup-desc">{item.sizeLabel}</span> : null}
              </button>
            ))}
          </div>
        ) : null}

        <div className="wb-session-composer-box">
          <textarea
            ref={textareaRef}
            className="wb-session-composer-input"
            data-session-chat-input=""
            rows={3}
            disabled={writeBlocked}
            value={draft}
            placeholder={
              isEn
                ? 'Ask a question, use / skills or @ files… (Enter to send, Shift+Enter for newline)'
                : '输入追问，支持 / 禾络技能与 @ 工作区文件…（Enter 发送，Shift+Enter 换行）'
            }
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onChange={(event) => {
              const nextText = event.currentTarget.value;
              setDraft(nextText);
              setCursorPos(event.currentTarget.selectionStart ?? nextText.length);
              setPopupDismissed(false);
              setPendingQuickTaskId((prev) => reconcilePendingQuickTask(
                prev,
                nextText,
                effectiveAgentPreset,
                activeQuickTasks,
              ));
            }}
            onClick={(event) => {
              setCursorPos(event.currentTarget.selectionStart ?? draft.length);
            }}
            onKeyUp={(event) => {
              setCursorPos(event.currentTarget.selectionStart ?? draft.length);
            }}
            onKeyDown={handleTextareaKeyDown}
          />

          <div className="wb-session-composer-toolbar" data-session-composer-toolbar="">
            <div className="wb-session-composer-row wb-session-composer-row--primary" data-session-composer-row="primary">
              <button
                type="button"
                className="wb-session-trigger-btn"
                data-session-trigger-slash=""
                title={isEn ? 'Insert / Phytory Skill' : '插入 / 禾络技能'}
                disabled={writeBlocked}
                onClick={() => insertComposerTrigger('/')}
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
                onClick={() => insertComposerTrigger('@')}
              >
                @
              </button>

              <DomainModePresetSelector
                scope="session"
                value={effectiveAgentPreset}
                presets={presets}
                domainModes={domainModes}
                locale={locale}
                disabled={writeBlocked}
                locked={isPresetLocked}
                compact
                openUp
                onSelect={handleSelectSessionPreset}
                onStartNewSession={handleNewSession}
              />

              {activeDomainMode && activeQuickTasks.length > 0 ? (
                <DomainQuickTasksPopover
                  scope="session"
                  modeName={activeDomainMode.name}
                  capabilities={activeDomainMode.capabilities}
                  quickTasks={activeQuickTasks}
                  locale={locale}
                  disabled={writeBlocked}
                  compact
                  openUp
                  onSelectQuickTask={handlePickSessionQuickTask}
                />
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

              <LocalRedactionGateToggle
                scope="session"
                locale={locale}
                enabled={effectiveRedactionGate}
                autoArmed={quickTaskRequiresRedaction}
                disabled={writeBlocked}
                onToggle={() => setManualRedactionGate((prev) => !prev)}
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
                  disabled={writeBlocked || !draft.trim()}
                  onClick={() => { void handleSend(); }}
                >
                  {isEn ? 'Send' : '发送'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <LocalRedactionGatePreview
        open={pendingRedactionGate !== null}
        scope="session"
        locale={locale}
        evaluation={pendingRedactionGate?.evaluation ?? null}
        extraTerms={pendingRedactionGate?.extraTerms ?? []}
        triggeredByQuickTask={pendingRedactionGate?.triggeredByQuickTask ?? false}
        quickTaskTitle={pendingRedactionGate?.quickTaskTitle ?? null}
        busy={sending}
        onAddExtraTerm={redactionGateUi.addExtraTerm}
        onRemoveExtraTerm={redactionGateUi.removeExtraTerm}
        onCancel={redactionGateUi.cancel}
        onConfirm={() => { void handleConfirmSessionRedaction(); }}
      />
    </aside>
  );
}
