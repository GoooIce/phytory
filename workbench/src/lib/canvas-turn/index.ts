/**
 * Deep Canvas Turn Orchestrator.
 *
 * Single public boundary for canvas turn submission, pre-submit gating,
 * queued follow-ups, native `dsh` & structured execution tracks, retry &
 * comparative replay, live Q&A / Runtime Host Approval interactions,
 * synchronous receipt journaling, and unified reactive turn-state subscriptions.
 *
 * All callers and tests MUST import exclusively from this barrel.
 */

export {
  DEFAULT_DSH_PRESET,
  SessionCarryBlockedError,
  type BranchSendView,
  type CanvasApprovalCard,
  type CanvasApprovalDecision,
  type CanvasExecutionView,
  type CanvasRedactionGateOptions,
  type CanvasTurnStateSnapshot,
  type CommitComposerDraftOptions,
  type CommitComposerDraftResult,
  type ComposerCommitMode,
  type DispatchCanvasRequestOptions,
  type DraftSubmitExecutionResult,
  type ExecuteDraftSubmitWithGatesInput,
  type InlineRetryResult,
  type LiveSessionQaState,
  type QueueSourceEvaluation,
  type RequestBranchSendOptions,
  type ResearchQuestion,
  type ResearchQuestionAnswer,
  type ResearchQuestionReply,
  type RunningTurnTrailEntry,
  type SendDshTurnOptions,
  type SessionCarryBlockedInfo,
  type SessionCarryBlockReasonCode,
  type StopCanvasTurnForDeletionInput,
  type SubmitInlineCanvasDraftOptions,
  type SubmitInlineCanvasDraftResult,
  type TurnExecutionHostPort,
  type TurnGraphContextSnapshot,
  type TurnGraphPersistencePort,
  type TurnLifecyclePorts,
  type TurnSessionStrategy,
} from './types.ts';

export {
  clearSessionCarryBlock,
  executionKey,
  getCanvasTurnSnapshot,
  getLiveSessionQaState,
  getRunningTurnTrail,
  getSessionCarryBlock,
  journalCanvasExecution,
  listCanvasExecutions,
  persistCanvasExecution,
  setSessionCarryBlock,
  subscribeCanvasExecutionReceipts,
  subscribeCanvasTurnState,
  subscribeLiveSessionQaState,
  subscribeRunningTurnTrail,
  subscribeSessionCarryBlock,
  useBranchSendState,
  useCanvasExecutions,
  useCanvasTurnState,
} from './state.ts';

export {
  createDefaultTurnLifecyclePorts,
  readSessionExecutionLog,
} from './adapters.ts';

export {
  canvasApprovalCard,
  canvasQuestionCard,
  researchQuestionReplyLimit,
} from './interactions.ts';

export {
  collectCanvasWiredRedactionSources,
  resolveTurnSessionStrategy,
} from './prepare.ts';

export {
  answerLiveSessionQuestion,
  canCancelDshTurn,
  cancelDshTurn,
  cancelLiveSessionQuestion,
  extractRunningTurnTrail,
  extractRunningTurnTrailFromTurn,
  FALLBACK_DSH_PRESETS,
  getAvailableDshModelCatalog,
  getFallbackDshPresets,
  getNodeChannelOverride,
  isScientificPreset,
  listAvailableDshModels,
  listAvailableDshPresets,
  reopenFailedDshDraft,
  sendDshTurn,
  summarizeRunningTurnActivity,
  syncDshTurnFromSession,
} from './dsh-track.ts';

export {
  answerCanvasApproval,
  answerCanvasQuestion,
  cancelCanvasQuestion,
  cancelCanvasTask,
  canvasExecutionReading,
  dispatchCanvasRequest,
  readCanvasExecutionLog,
  refreshCanvasExecution,
  repairCanvasSessionAssociation,
  startCanvasExecutions,
} from './structured-track.ts';

export {
  cancelBranchSend,
  classifySourceStatus,
  drainQueuedCanvasTurn,
  evaluateQueueSources,
  QUEUE_REVERT_REASONS,
  requestBranchSend,
  restoreBranchSendQueue,
  startBranchSendQueue,
  type SourceRunStatus,
} from './queue.ts';

export {
  commitComposerDraft,
  confirmedExampleVersion,
  editResearchCanvasDraft,
  executeDraftSubmitWithGates,
  gateDraftSubmissionForWorkspace,
  replayEvidenceNode,
  researchCanvasSubmitMode,
  resolveInlinePresetForNode,
  resolveNodeOriginalSessionId,
  retryThoughtNodeRequest,
  shouldUseStructuredDraftDispatch,
  stopCanvasTurnForDeletion,
  submitInlineCanvasDraft,
} from './gates.ts';
