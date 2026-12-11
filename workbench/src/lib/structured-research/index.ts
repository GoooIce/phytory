/**
 * Structured Research Engine — single deep in-process module for:
 * 1. Structured research / revision draft composition, limits, goal buffer, & submission preparation
 * 2. Unified execution observation, `investigation.v1`, & Scientific Prediction projection
 * 3. Verbatim-criterion verification branch evaluation, request building, & interrupted-branch recovery
 * 4. Evidence & source navigation target resolution & validated preview surfaces
 */

export {
  // Constants
  CONDITION_LABEL,
  DIRECTION_LABEL,
  DEFAULT_RESEARCH_LIMITS,
  INVESTIGATION_PREVIEW_STATES,
  INVESTIGATION_STEP_STATES,
  SAME_CONDITION_SEMANTIC_BADGE,
  VERIFICATION_GOAL,
  researchPreviewVersion,
  ChildListSchema,
  // Draft & Submission Types
  type ResearchMode,
  type ResearchCondition,
  type ResearchDirection,
  type ResearchEntity,
  type ResearchGoal,
  type ResearchEntryMode,
  type GoalBuffer,
  type GoalBufferOwner,
  type ResearchSubmissionSnapshot,
  type ResearchSubmissionAttachment,
  type PrepareResearchSubmissionOptions,
  // Execution, Investigation, Explanations & Scientific Prediction Types
  type ObservedApproval,
  type ExecutionObservation,
  type ResearchLookup,
  type ResearchExplanationChoice,
  type ResearchExplanationsProjection,
  type InvestigationView,
  type InvestigationTool,
  type InvestigationPublicationAttempt,
  type InvestigationArtifactCandidate,
  type InvestigationStep,
  type ResearchInvestigationProjection,
  type CanvasPredictionReceipt,
  // Preview & Surface Types
  type ResearchScope,
  type ResearchPreviewEntry,
  type ResearchPreviewQuestion,
  type ResearchPreviewFigureRef,
  type ResearchPreviewData,
  type ResearchPreviewFigure,
  type ResearchPreviewProjection,
  type SurfaceComponentApi,
  type SurfaceComponentNode,
  type CreateSurfacePayload,
  type UpdateDataModelPayload,
  type ProcessableMessage,
  // Verification & Revision Types
  type VerificationScope,
  type VerificationCriterion,
  type ResearchRevision,
  type VerificationCriterionSourceInput,
  type VerificationPickedRange,
  type VerificationScopeDisplay,
  type VerificationPredictionTarget,
  type VerificationPredictionRequest,
  type VerificationQuotedMaterial,
  type ResearchRevisionEvaluation,
  type VerificationSource,
  type VerificationVisit,
  type VerificationComposerDraftInput,
  // Evidence & Navigation Types
  type NativeBinding,
  type ResearchEvidenceRow,
  type ResearchLocatorOwner,
  type ResearchEvidenceLocator,
  type ResearchLocatorNavigation,
  type ResearchRecordContext,
  type SavedResearchRecord,
  type ResearchLocatorResult,
  type StructuredRecordTargetInput,
} from './types.ts';

// 1. Draft composition, limits, goal buffer & submission preparation
export {
  entityText,
  composeQuestion,
  researchIdentityIssues,
  researchQuestionIdentityIssues,
  getResearchExampleLabel,
  resolveResearchExample,
  validateResearchGoal,
  resolveResearchEntryMode,
  goalBufferKey,
  readGoalBuffer,
  writeGoalBuffer,
  clearGoalBuffer,
  prepareResearchSubmission,
  formatExcerptProvenance,
  ReferenceSourceGateError,
} from './draft-composition.ts';

// 2. Execution observation, task status, investigation & Scientific Prediction projection
export {
  observeExecution,
  reconcileResearchTaskStatus,
  projectStructuredTurnArtifacts,
  savedCanvasPredictions,
  attachCanvasPredictions,
  canvasPredictionLocation,
  comparisonReadState,
  comparisonNextStep,
} from './execution-projection.ts';

export {
  inspectStructuredResearchNode,
  projectComposedViewResearchPreview,
  type InspectStructuredResearchNodeInput,
  type StructuredResearchNodeInspection,
  type ComposedViewResearchPreviewResult,
} from './inspection.ts';

// 3. Verbatim-criterion verification branch, revision & interrupted-branch recovery
export {
  mapNormalizedOffsetToOriginal,
  resolveTextareaCriterionSelection,
  isVerificationCondition,
  createVerificationScope,
  researchRevisionShape,
  evaluateResearchRevision,
  verificationSummary,
  verificationContext,
  verificationCriterionIssue,
  verificationCriterionLabel,
  buildImplicitVerificationCriterion,
  resolveVerificationScopeDisplay,
  investigationVerification,
  resolveVerificationPrefill,
  evaluateVerificationBranch,
  buildVerificationBranchSubmission,
  prepareVerificationPredictionRevision,
  inspectVerificationRecoveryTarget,
  resolveVerificationRecovery,
  loadVerificationRecovery,
  verificationRecoveryNeedsCriterion,
  verificationSources,
  matchesVerificationVisit,
  verificationPathEdges,
  acceptedAnswerReading,
  savedAnswerRequest,
  verificationReference,
  verificationNodeSummary,
  researchNodeIdentity,
  type InvestigationVerificationSource,
  type VerificationCriterionSourceOption,
  type VerificationBranchEvaluation,
  type VerificationBranchSubmissionResult,
  type VerificationPredictionRevisionResult,
  type VerificationRecoveryTarget,
  type VerificationRecoveryResult,
  type ResearchNodeIdentity,
} from './verification.ts';

// 4. Evidence & source navigation target resolution
export {
  resolveResearchRecord,
  resolveResearchRecordSession,
  resolveCurrentResearchLocator,
  resolveResearchLocatorOrigin,
} from './navigation.ts';

// 5. Validated Generative UI surface runtime
export {
  SurfaceDataModel,
  SurfaceCatalog,
  SurfaceProcessor,
  createResearchPreviewSurface,
  researchPreviewKey,
  type SurfaceModel,
} from './surface.ts';
