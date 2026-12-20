import type { WorkbenchStoreInstance } from '../../store.ts';
import { canWriteGraph, type GraphWriteLockState } from '../canvas-graph-transaction.ts';
import type { CanvasViewReceipt } from '../canvas-composed-view.ts';
import type {
  BranchDispatchMode,
  CanvasQuestionDraft,
} from '../canvas-drafts.ts';
import type {
  CanvasExecution,
  ResearchQuestion,
  ResearchQuestionAnswer,
  ResearchQuestionReply,
} from '../canvas-execution-state.ts';
import type {
  CanvasPredictionReceipt,
  ExecutionObservation,
  ResearchInvestigationProjection,
  ResearchSubmissionAttachment,
  ResearchSubmissionSnapshot,
} from '../structured-research/index.ts';
import type { CanvasHostSnapshot, HostPromptImageAttachment } from '../host-bridge.ts';
import type { StorageLike } from '../host-environment-port.ts';
import type { HostTurnRuntimePort } from '../host-turn-runtime.ts';
import type { MaterialsHost } from '../materials/host.ts';
import type { ReferenceSourceGateReport } from '../materials/reference-submission-gate.ts';
import type { WorkbenchEdge, WorkbenchNode } from '../model.ts';
import type { DeliveryResult } from '../request-handoff.ts';
import type { ParsedSession, SessionTurn } from '../session-turns.ts';
import type { SessionQaRound } from '../session-qa-rounds.ts';
import type { DispatchableTurnStrategy, TurnProvenanceSnapshot } from '../turn-provenance.ts';

export type {
  ResearchQuestion,
  ResearchQuestionAnswer,
  ResearchQuestionReply,
};

export const DEFAULT_DSH_PRESET = 'standard';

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

export interface TurnGraphContextSnapshot extends GraphWriteLockState {
  ready: boolean;
  source: 'project' | 'corpus' | 'share' | null;
  projectId: string | null;
  projectName: string | null;
  readOnly: boolean;
  switchingProject: boolean;
  projectRecovery: 'missing' | 'unreadable' | null;
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  phytoryWorkspaceId: string | null;
  agentModel: string;
  agentReasoningEffort: string;
}

/**
 * Injectable runtime dependencies for canvas turn orchestration.
 * Defaults to `(defaultWorkbench, getDefaultHostTurnPort(), defaultMaterialsHost)`.
 */
export interface CanvasTurnDeps {
  store: WorkbenchStoreInstance;
  host: HostTurnRuntimePort;
  materials: MaterialsHost;
  executionJournal?: StorageLike;
}

/**
 * Single canonical per-turn dispatch contract flowing unchanged across immediate
 * sends, structured draft gate sends, and queued/branch follow-ups (`requestBranchSend`)
 * on both `dsh` and `structured` tracks.
 */
export interface TurnDispatchOptions {
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  workspaceSignals?: readonly string[];
  resumeSessionId?: string;
  preserveQuestion?: boolean;
  cwd?: string;
  sourceNodeIds?: readonly string[];
  screenInkAttachments?: readonly HostPromptImageAttachment[];
}

export type TurnExecutionOptions = TurnDispatchOptions & Partial<CanvasTurnDeps>;

export function extractTurnDispatchOptions(options?: TurnDispatchOptions): TurnDispatchOptions {
  if (!options) return {};
  const normalizedSignals = Array.isArray(options.workspaceSignals)
    ? options.workspaceSignals.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined;
  return {
    ...(options.preset !== undefined ? { preset: options.preset } : {}),
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(normalizedSignals && normalizedSignals.length > 0 ? { workspaceSignals: normalizedSignals } : {}),
    ...(options.resumeSessionId !== undefined ? { resumeSessionId: options.resumeSessionId } : {}),
    ...(options.preserveQuestion !== undefined ? { preserveQuestion: options.preserveQuestion } : {}),
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.sourceNodeIds !== undefined ? { sourceNodeIds: [...options.sourceNodeIds] } : {}),
    ...(Array.isArray(options.screenInkAttachments) && options.screenInkAttachments.length > 0
      ? { screenInkAttachments: [...options.screenInkAttachments] }
      : {}),
  };
}

export interface CanvasApprovalDecision {
  key: string;
  auditId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
  callId: string;
  toolName: string;
  reason: string | null;
  arguments: string;
  decision: 'allowed-once' | 'rejected';
  state: 'submitting' | 'waiting' | 'failed';
  error?: string;
}

export interface CanvasApprovalCard {
  key: string;
  auditId?: string;
  sessionId: string;
  callId: string | null;
  toolName: string;
  reason: string | null;
  arguments: string | null;
  answerable: boolean;
  decision?: CanvasApprovalDecision['decision'];
  state?: CanvasApprovalDecision['state'];
  error?: string;
}

export interface CanvasExecutionView {
  execution: CanvasExecution;
  host?: CanvasHostSnapshot;
  observation?: ExecutionObservation;
  log?: string;
  readError?: string;
  orphaned?: boolean;
  approval?: CanvasApprovalDecision;
  investigation?: ResearchInvestigationProjection;
}

export type BranchSendView = { state: 'waiting' | 'sending' | 'error'; error?: string };

export interface LiveSessionQaState {
  sessionId: string;
  interaction: CanvasHostSnapshot['interaction'];
  rounds: SessionQaRound[];
  replies: ResearchQuestionReply[];
}

export interface RunningTurnTrailEntry {
  seq: number;
  step: number;
  tool: string;
  detail?: string;
  status: 'running' | 'done';
}

export interface CanvasTurnStateSnapshot {
  execution: CanvasExecutionView | undefined;
  branchSend: BranchSendView | undefined;
  liveQa: LiveSessionQaState | null;
  runningTrail: readonly RunningTurnTrailEntry[];
  carryBlock: SessionCarryBlockedInfo | null;
}

export interface ReconciledReferencesSnapshot {
  effectiveNodes: WorkbenchNode[];
  driftedNodeIds: Set<string>;
  didAsyncPrep: boolean;
}

export interface PreparedUsedEdgePlan {
  shouldMarkEdges: boolean;
  consumedSourceIds: string[];
  mainParentTurnId: string | undefined;
}

export interface PreparedThoughtTurn {
  track: 'dsh' | 'structured';
  projectId: string;
  nodeId: string;
  otherProject: boolean;
  isResumingSession: boolean;
  resumeSessionId?: string;
  strategy: DispatchableTurnStrategy | null;
  workspaceId?: string;
  preset: string;
  model: string;
  reasoningEffort?: string;
  promptText: string;
  displayQuestion: string;
  turnProvenance: TurnProvenanceSnapshot;
  researchSendSnapshot?: ResearchSubmissionSnapshot;
  attachments: ResearchSubmissionAttachment[];
  materialNodePatches: ReadonlyMap<string, Partial<WorkbenchNode['data']>>;
  usedEdgePlan: PreparedUsedEdgePlan;
  snapshotNodes: WorkbenchNode[];
  reconciledReferences: ReconciledReferencesSnapshot;
}

export interface InternalPrepareThoughtTurnInput {
  track: 'dsh' | 'structured';
  projectId: string;
  nodeId: string;
  rawQuestion: string;
  sourceNodeIds: readonly string[];
  nodes?: WorkbenchNode[];
  edges?: WorkbenchEdge[];
  otherProject?: boolean;
  draft?: CanvasQuestionDraft;
  workspaceId?: string;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  resumeSessionId?: string;
  preserveQuestion?: boolean;
  cwd?: string;
  compiledSourceIds?: string[];
  initialMaterialSnapshot?: WorkbenchNode[];
}

export interface RequestBranchSendOptions extends TurnExecutionOptions {
  dispatchMode?: BranchDispatchMode;
}

export interface QueueSourceEvaluation {
  status: 'ready' | 'waiting' | 'revert';
  revertReason?: string;
  deletedSourceIds: string[];
}

export interface SubmitInlineCanvasDraftOptions extends TurnExecutionOptions {
  text?: string;
  fetchVersion?: () => Promise<string | null>;
}

export type SubmitInlineCanvasDraftResult =
  | { status: 'example' | 'waiting' | 'sent' }
  | { status: 'version-error'; error: string };

export interface DraftSubmitExecutionResult {
  status:
    | 'blocked-slash'
    | 'blocked-workspace'
    | 'blocked-reference'
    | 'direct-wait-what'
    | 'direct-handoff'
    | 'dispatched';
  error?: string;
  submitResult?: SubmitInlineCanvasDraftResult;
}

export interface ExecuteDraftSubmitWithGatesInput extends TurnExecutionOptions {
  nodeId: string;
  text: string;
  effectiveWorkspaceId?: string;
  referenceGate?: ReferenceSourceGateReport;
  forceOutputCitation?: boolean;
  fetchVersion?: () => Promise<string | null>;
}

export type ComposerCommitMode = 'save-only' | 'save-and-execute';

export interface CommitComposerDraftOptions extends TurnExecutionOptions {
  candidate: CanvasQuestionDraft;
  mode: ComposerCommitMode;
  position?: { x: number; y: number };
  hypothesisScope?: boolean;
  expectedText?: string;
  fetchVersion?: () => Promise<string | null>;
  onSaved?: (draft: CanvasQuestionDraft) => void;
}

export interface CommitComposerDraftResult {
  draft: CanvasQuestionDraft;
  dispatched: boolean;
  branchStatus?: 'waiting' | 'sent';
}

export interface InlineRetryResult {
  mode: 'inline-dsh' | 'legacy-direct';
  nodeId: string;
  sessionId: string | null;
  delivery?: DeliveryResult['delivery'];
  message: string;
}

export interface StopCanvasTurnForDeletionInput extends Partial<Pick<CanvasTurnDeps, 'store' | 'host'>> {
  projectId: string | null;
  nodeId: string;
  track: 'dsh' | 'structured';
  fallbackSessionId?: string;
  execution?: CanvasExecution;
}

export interface FinalizeDshTurnInput {
  projectId: string;
  nodeId: string;
  sessionId: string;
  workspaceId?: string;
  requestId?: string;
  turn: SessionTurn | null;
  status: 'completed' | 'ended';
  latestLiveText?: string;
  logText?: string;
  parsedSession?: ParsedSession | null;
  tokenCount?: number;
  fallbackBaseline?: WorkbenchNode['data']['revisionBaseline'];
  replies?: ResearchQuestionReply[];
}

export interface FinalizeStructuredTurnInput {
  execution: CanvasExecution;
  observed: ExecutionObservation;
  log?: string;
  liveAnswers?: CanvasHostSnapshot['liveAnswers'];
  investigation?: ResearchInvestigationProjection;
  declarations: CanvasViewReceipt[];
  predictions: CanvasPredictionReceipt[];
  completionHandled?: boolean;
  placeNodes: (nodes: WorkbenchNode[], edges: WorkbenchEdge[], additions: string[]) => WorkbenchNode[];
}

export function isTurnContextWritable(
  ctx: GraphWriteLockState,
  options: { targetProjectId?: string; allowOffscreenProject?: boolean; requireProjectId?: boolean } = {},
): boolean {
  if (!ctx.ready) return false;
  const requireProjectId = options.requireProjectId ?? true;
  const isTargetActive = !options.targetProjectId
    || (ctx.source === 'project' && ctx.projectId === options.targetProjectId);
  if (isTargetActive) {
    if (ctx.source !== 'project') return false;
    return canWriteGraph(
      ctx,
      'graph-edit',
      { requireReady: true, requireProject: requireProjectId },
    ).ok;
  }
  if (!options.allowOffscreenProject || ctx.source === 'share') return false;
  return canWriteGraph(
    { ...ctx },
    'graph-edit',
    { requireReady: false, requireProject: false },
  ).ok;
}

export function isTurnTargetWritable(
  ctx: GraphWriteLockState & { nodes: readonly WorkbenchNode[] },
  projectId: string,
  nodeId: string,
  options: { allowOffscreenProject?: boolean; allowArchived?: boolean } = {},
): boolean {
  if (!isTurnContextWritable(ctx, { targetProjectId: projectId, allowOffscreenProject: options.allowOffscreenProject })) {
    return false;
  }
  if (ctx.projectId !== projectId) return Boolean(options.allowOffscreenProject);
  const node = ctx.nodes.find(item => item.id === nodeId);
  if (!node) return false;
  if (!options.allowArchived && node.data.archived) return false;
  return true;
}
