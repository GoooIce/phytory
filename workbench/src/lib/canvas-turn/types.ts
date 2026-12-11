import { canWriteGraph, isRecordPresentationActive } from '../canvas-graph-transaction.ts';
import type { CanvasViewReceipt } from '../canvas-composed-view.ts';
import type {
  BranchDispatchMode,
  CanvasDraftCommand,
  CanvasQuestionDraft,
  DraftTransitionResult,
} from '../canvas-drafts.ts';
import type {
  CanvasExecution,
  ResearchQuestion,
  ResearchQuestionAnswer,
  ResearchQuestionReply,
} from '../canvas-execution-state.ts';
import type { CanvasPredictionReceipt, ExecutionObservation, ResearchInvestigationProjection, ResearchSubmissionAttachment, ResearchSubmissionSnapshot } from '../structured-research/index.ts';
import type {
  CanvasHostObserver,
  CanvasHostSnapshot,
  ResearchTaskStatus,
} from '../host-bridge.ts';
import type { HostTurnRuntimePort } from '../host-turn-runtime.ts';
import type { LocalRedactionGateToken } from '../local-redaction-policy.ts';
import type { MaterialsHost } from '../materials/host.ts';
import type { ReferenceSourceGateReport } from '../materials/reference-submission-gate.ts';
import type { WorkbenchEdge, WorkbenchGraph, WorkbenchNode } from '../model.ts';
import type { DeliveryResult } from '../request-handoff.ts';
import type { ParsedSession, SessionTurn } from '../session-turns.ts';
import type { SessionQaRound } from '../session-qa-rounds.ts';
import type { AgentRoleChoice } from '../settings.ts';
import type { DispatchableTurnStrategy, TurnProvenanceSnapshot } from '../turn-provenance.ts';
import type { WorkspaceConvention } from '../workspace-conventions.ts';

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

export interface TurnExecutionHostPort extends HostTurnRuntimePort {
  fetchDatasetVersion?(): Promise<string | null>;
  readResearchTaskStatus?(taskId: string, sessionId: string): Promise<ResearchTaskStatus>;
  cancelResearchTask?(taskId: string, body: { sessionId: string; requestId: string }): Promise<ResearchTaskStatus>;
}

export interface TurnGraphContextSnapshot {
  ready: boolean;
  source: 'project' | 'corpus' | 'share' | null;
  projectId: string | null;
  projectName: string | null;
  readOnly: boolean;
  recordPresentation?: boolean;
  /** @deprecated Use `recordPresentation` (Q17=A). */
  presentation?: boolean;
  switchingProject: boolean;
  projectRecovery: 'missing' | 'unreadable' | null;
  tutorialActive?: boolean;
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  phytoryWorkspaceId: string | null;
  agentPreset: string;
  agentModel: string;
  agentReasoningEffort: string;
  agentRole: AgentRoleChoice | null;
}

export interface TurnGraphPersistencePort {
  getActiveContext(): TurnGraphContextSnapshot;
  readProjectCatalog(options?: { strict?: boolean }): Promise<{ projects: Array<{ id: string; name?: string }> }>;
  loadProjectGraph(projectId: string, projectName?: string): Promise<{ graph: WorkbenchGraph; error: string | null }>;
  updateProjectGraph(
    projectId: string,
    transform: (graph: WorkbenchGraph) => WorkbenchGraph | null,
  ): Promise<boolean>;
  patchNodeDataLive(
    projectId: string,
    nodeId: string,
    patch: Partial<WorkbenchNode['data']>,
  ): boolean;
  persistActiveCanvas(): Promise<void>;
  flushPendingExcerpts(
    projectId: string,
    workspaceId: string,
    nodes: WorkbenchNode[],
    host: MaterialsHost,
  ): Promise<Map<string, string>>;
  flushPendingImportedCopies(
    projectId: string,
    workspaceId: string,
    nodes: WorkbenchNode[],
    host: MaterialsHost,
  ): Promise<{ flushed: Map<string, string>; patches: Map<string, Partial<WorkbenchNode['data']>> }>;
  readWorkspaceConvention(workspaceId: string): Promise<WorkspaceConvention | null>;
  listExecutionJournal(): CanvasExecution[];
  persistExecution(execution: CanvasExecution): Promise<boolean>;
  recordCanvasSession(execution: CanvasExecution): CanvasExecution;
  applyDraftCommand(
    command: CanvasDraftCommand,
    options?: { recordHistory?: boolean; focusDraftInput?: boolean; selectDraft?: boolean; now?: string },
  ): DraftTransitionResult;
  createRequestNode(
    question: string,
    options?: { fromNodeId?: string | null; replayOf?: string | null; hypothesisId?: string | null },
  ): string;
  focusNode(nodeId: string, options?: { draftInput?: boolean }): void;
}

export interface TurnLifecyclePorts {
  host: TurnExecutionHostPort;
  materials: MaterialsHost;
  graph: TurnGraphPersistencePort;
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

export type CanvasRedactionGateOptions = LocalRedactionGateToken;

export interface InternalPrepareThoughtTurnInput {
  track: 'dsh' | 'structured';
  projectId: string;
  nodeId: string;
  rawQuestion: string;
  sourceNodeIds: string[];
  excludeSourceNodeIds?: readonly string[];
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

export interface SendDshTurnOptions {
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  quickTaskId?: string | null;
  workspaceSignals?: readonly string[];
  redactionGate?: CanvasRedactionGateOptions;
  resumeSessionId?: string;
  preserveQuestion?: boolean;
  cwd?: string;
  materialsHost?: MaterialsHost;
  ports?: TurnLifecyclePorts;
  sourceNodeIds?: string[];
}

export interface DispatchCanvasRequestOptions {
  ports?: TurnLifecyclePorts;
  materialsHost?: MaterialsHost;
  quickTaskId?: string | null;
  redactionGate?: CanvasRedactionGateOptions;
}

export interface RequestBranchSendOptions {
  dispatchMode?: BranchDispatchMode;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  quickTaskId?: string | null;
  workspaceSignals?: readonly string[];
  redactionGate?: CanvasRedactionGateOptions;
  materialsHost?: MaterialsHost;
  ports?: TurnLifecyclePorts;
}

export interface QueueSourceEvaluation {
  status: 'ready' | 'waiting' | 'revert';
  revertReason?: string;
  deletedSourceIds: string[];
}

export interface SubmitInlineCanvasDraftOptions {
  text?: string;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  quickTaskId?: string | null;
  workspaceSignals?: readonly string[];
  redactionGate?: CanvasRedactionGateOptions;
  fetchVersion?: () => Promise<string | null>;
  host?: MaterialsHost;
  ports?: TurnLifecyclePorts;
}

export type SubmitInlineCanvasDraftResult =
  | { status: 'example' | 'waiting' | 'sent' }
  | { status: 'version-error'; error: string };

export interface DraftSubmitExecutionResult {
  status:
    | 'blocked-slash'
    | 'blocked-workspace'
    | 'blocked-reference'
    | 'blocked-redaction'
    | 'direct-wait-what'
    | 'direct-handoff'
    | 'dispatched';
  error?: string;
  submitResult?: SubmitInlineCanvasDraftResult;
}

export interface ExecuteDraftSubmitWithGatesInput {
  nodeId: string;
  text: string;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  quickTaskId?: string | null;
  workspaceSignals?: readonly string[];
  redactionGate?: CanvasRedactionGateOptions;
  effectiveWorkspaceId?: string;
  referenceGate?: ReferenceSourceGateReport;
  forceOutputCitation?: boolean;
  fetchVersion?: () => Promise<string | null>;
  host?: MaterialsHost;
  ports?: TurnLifecyclePorts;
}

export type ComposerCommitMode = 'save-only' | 'save-and-execute';

export interface CommitComposerDraftOptions {
  candidate: CanvasQuestionDraft;
  mode: ComposerCommitMode;
  position?: { x: number; y: number };
  hypothesisScope?: boolean;
  expectedText?: string;
  fetchVersion?: () => Promise<string | null>;
  onSaved?: (draft: CanvasQuestionDraft) => void;
  ports?: TurnLifecyclePorts;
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

export interface StopCanvasTurnForDeletionInput {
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

export interface LiveQuestionTarget {
  projectId: string;
  nodeId: string;
  sessionId: string;
  key: string;
  callId: string;
  observer: CanvasHostObserver;
  existingReplies?: readonly ResearchQuestionReply[];
  parsedSession?: ParsedSession | null;
  logText?: string;
  activeInteraction?: CanvasHostSnapshot['interaction'] | null;
}

export function isTurnContextWritable(
  ctx: TurnGraphContextSnapshot,
  options: { targetProjectId?: string; allowOffscreenProject?: boolean; requireProjectId?: boolean } = {},
): boolean {
  if (!ctx.ready) return false;
  const requireProjectId = options.requireProjectId ?? true;
  const isTargetActive = !options.targetProjectId
    || (ctx.source === 'project' && ctx.projectId === options.targetProjectId);
  if (isTargetActive) {
    if (ctx.source !== 'project') return false;
    return canWriteGraph(
      {
        ready: ctx.ready,
        source: ctx.source,
        projectId: ctx.projectId,
        readOnly: ctx.readOnly,
        recordPresentation: isRecordPresentationActive(ctx),
        switchingProject: ctx.switchingProject,
        projectRecovery: ctx.projectRecovery,
        tutorialActive: Boolean(ctx.tutorialActive),
      },
      'graph-edit',
      { requireReady: true, requireProject: requireProjectId },
    ).ok;
  }
  if (!options.allowOffscreenProject || ctx.source === 'share') return false;
  return !ctx.readOnly && !ctx.switchingProject && ctx.projectRecovery === null;
}

export function isTurnTargetWritable(
  ctx: TurnGraphContextSnapshot,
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
