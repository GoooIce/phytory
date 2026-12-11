import { z } from 'zod';
import type { CanvasPrediction } from '../../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import type { ResearchComposition } from '../canvas-drafts.ts';
import type { CanvasExecutionView } from '../canvas-turn/types.ts';
import type { AbsenceCause } from '../evidence/absence.ts';
import type { EvidenceRecord } from '../evidence/types.ts';
import type { ExecutionIntent } from '../execution-context.ts';
import type { ForestProjection } from '../figures/types.ts';
import type { MaterialsHost } from '../materials/host.ts';
import type { WorkbenchEdge, WorkbenchNode } from '../model.ts';
import type { ResearchMaterialSnapshot } from '../research-material-snapshot.ts';
import type { ParsedSession, SessionObservedApproval, SessionTurn } from '../session-turns.ts';
import type { WorkbenchState } from '../../store.ts';
import type { WorkspaceConvention } from '../workspace-conventions.ts';

// ---------------------------------------------------------------------------
// 1. Draft Composition, Limits, Goal Buffer, & Submission Types
// ---------------------------------------------------------------------------

export type ResearchMode = 'entity' | 'pair';
export type ResearchCondition = 'ln' | 'nn' | 'paired_response';
export type ResearchDirection = 'both' | 'out' | 'in';

export interface ResearchEntity {
  type: string;
  id: string;
  label?: string | null;
}

export const CONDITION_LABEL: Record<ResearchCondition, string> = {
  paired_response: '配对响应',
  ln: '低氮',
  nn: '正常氮',
};

export const CONDITION_NOTE: Record<ResearchCondition, string> = {
  paired_response: '同一材料的 ln − nn 配对响应',
  ln: '低氮条件',
  nn: '正常氮条件',
};

export const DIRECTION_LABEL: Record<ResearchDirection, string> = {
  both: '双向',
  out: '仅出边',
  in: '仅入边',
};

/** Control limits are declared before admission and enforced by the dsh host. */
export interface ResearchGoal {
  text: string;
  maxCalls: number;
  deadlineMs: number;
  protocol?: 'investigation.v1';
  compareExplanations?: boolean;
}

export const DEFAULT_RESEARCH_LIMITS = { maxCalls: 12, deadlineMs: 180000 };

export type ResearchEntryMode = 'evidence' | 'precise';

export interface GoalBuffer {
  version: 1;
  goal: ResearchGoal;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  entryMode?: ResearchEntryMode;
}

export interface GoalBufferOwner {
  projectId: string | null;
  draftId?: string;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  entryPoint?: 'canvas' | 'research' | 'wire' | 'hypothesis';
  verificationScope?: readonly string[];
  hypothesisScope?: readonly string[];
}

export interface ResearchSubmissionSnapshot {
  version: 1;
  materials: ResearchMaterialSnapshot[];
  convention: WorkspaceConvention | null;
  conventionApplied: boolean;
}

export type ResearchSubmissionAttachment = never;

export interface PrepareResearchSubmissionOptions {
  projectId?: string;
  includeConvention?: boolean;
  host?: MaterialsHost;
  edges?: readonly WorkbenchEdge[];
  requestId?: string;
  skipFlushAndReconcile?: boolean;
  skipGate?: boolean;
  driftedNodeIds?: ReadonlySet<string>;
  readConvention?: (workspaceId: string) => Promise<WorkspaceConvention | null>;
}

// ---------------------------------------------------------------------------
// 2. Execution Observation, Investigation, Explanations & Prediction Types
// ---------------------------------------------------------------------------

export type ObservedApproval = SessionObservedApproval;

export interface ExecutionObservation {
  sessionId?: string | null;
  status: 'unobserved' | 'ambiguous' | 'running' | 'completed' | 'ended';
  turn: SessionTurn | null;
  userMessageId?: string;
  turnSeq?: number;
  approvals: ObservedApproval[];
  session?: ParsedSession;
}

export interface ResearchLookup {
  query: string;
  entityType: string;
  datasetVersion: string | null;
  state: 'not_found' | 'one_candidate' | 'ambiguous' | 'truncated' | 'failed';
  items: { type: string; id: string; label: string | null }[];
}

export interface ResearchExplanationChoice {
  proposal_call_id: string;
  question_call_id: string;
  focus: string | null;
  rejected: string | null;
  reason: string;
  source: { step_id: string; publication_call_id: string; data_call_id: string };
  pair: { src: { type: string; id: string }; dst: { type: string; id: string } };
}

export interface ResearchExplanationsProjection {
  status: 'waiting_choice' | 'selected' | 'neither' | 'observed' | 'unknown';
  taskState?: string;
  taskEnded?: boolean;
  issue?: string;
  proposalCallId?: string;
  source?: ResearchExplanationChoice['source'];
  pair?: ResearchExplanationChoice['pair'];
  condition?: string;
  datasetVersion?: string;
  scopeDigest?: string;
  candidates?: Array<{ id: string; text: string; expectedOutcome: string }>;
  choice?: ResearchExplanationChoice;
  stepId?: string;
  publicationCallId?: string;
  discriminator?: {
    outcome: 'supported' | 'refuted' | 'inconclusive' | 'not_run' | 'failed' | 'unknown';
    availability?: 'available' | 'not_run' | 'failed' | 'unknown';
    n?: unknown;
    condition?: string;
    familyStatus?: string;
    q?: unknown;
    qBatch?: unknown;
    qOutcome?: unknown;
    reason?: string;
  };
  unrun?: string[];
}

export interface InvestigationView {
  log?: string;
  readError?: string;
  orphaned?: boolean;
  execution: {
    sessionId?: string;
    requestId?: string;
    userMessageId?: string;
    turn?: number;
    turnSeq?: number;
    task?: { taskId: string };
    taskStatus?: { taskId: string; sessionId: string; requestId?: string; status: string; reason?: string | null };
  };
  observation?: { sessionId?: string | null; userMessageId?: string; turnSeq?: number; status?: string };
}

export interface InvestigationTool {
  name: string;
  callId: string;
  call: string;
  result: string;
  callSeq: number;
  resultSeq: number;
}

export interface InvestigationPublicationAttempt extends InvestigationTool {
  name: 'publish_research_answer';
  isError: boolean;
}

export interface InvestigationArtifactCandidate {
  answer: Record<string, unknown>;
  validation: Record<string, unknown>;
  tools: InvestigationTool[];
  publications: InvestigationPublicationAttempt[];
  scopeDigest: string;
  explanation?: ResearchExplanationChoice;
  identity: {
    protocol: 'investigation.v1';
    taskId: string;
    sessionId: string;
    requestId: string;
    userMessageId: string;
    turn: number;
    turnSeq: number;
    stepId: string;
    startCallId: string;
    publicationCallId: string;
    publicationCallSeq: number;
    publicationResultSeq: number;
    inputCallIds: string[];
  };
}

export interface InvestigationStep {
  id: string;
  startCallId: string;
  ordinal: number;
  purpose: string;
  dependsOn: string[];
  status: 'running' | 'published' | 'failed' | 'unpublished';
  errors: string[];
}

export interface ResearchInvestigationProjection {
  state:
    | 'unobserved'
    | 'waiting_confirmation'
    | 'running'
    | 'completed'
    | 'partial'
    | 'no_result'
    | 'unsupported'
    | 'stopped'
    | 'cancelled'
    | 'exhausted'
    | 'unknown';
  issues: string[];
  scope?: Record<string, unknown>;
  scopeDigest?: string;
  steps: InvestigationStep[];
  artifacts: InvestigationArtifactCandidate[];
  explanations?: ResearchExplanationsProjection;
  end?: { callId: string; resultSeq: number; outcome: string; remainingGaps: string[] };
  raw: { proposal?: unknown; question?: unknown; confirmation?: unknown; end?: unknown };
}

export const INVESTIGATION_PREVIEW_STATES = {
  unobserved: '尚未观察到调查记录',
  waiting_confirmation: '等待确认调查范围',
  running: '调查进行中',
  completed: '调查已结束',
  partial: '已有部分产物',
  no_result: '已结束，未产生科学产物',
  unsupported: '调查范围暂不支持',
  stopped: '调查已停止',
  cancelled: '任务已取消',
  exhausted: '任务预算已耗尽',
  unknown: '执行或记录状态未知',
} satisfies Record<ResearchInvestigationProjection['state'], string>;

export const INVESTIGATION_STEP_STATES = {
  running: '进行中',
  published: '已有独立产物',
  failed: '步骤失败',
  unpublished: '步骤未产出',
};

export interface CanvasPredictionReceipt {
  nodeId: string;
  attemptId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
  turn: number;
  turnSeq: number;
  callId: string;
  callSeq: number;
  resultSeq: number;
  prediction: CanvasPrediction;
  firstReadSeq: number | null;
}

// ---------------------------------------------------------------------------
// 3. Research Scope, Preview Data, & Validated Surface Types
// ---------------------------------------------------------------------------

export interface ResearchScope {
  target: { type: string | null; id: string | null; label: string | null };
  task: { taskId: string; requestId: string; attemptId: string } | null;
  condition: string | null;
  datasetVersion: string | null;
  material: string | null;
  analysisId: string | null;
  revision: string | null;
  confirmed: boolean | null;
  filters: string[];
  coverage: string | null;
  thresholdP: number | null;
  counts: { unit: string | null; loaded: number | null; total: number | null; effectiveN: number | null };
  absences: Array<{ cause: AbsenceCause; subject: string }>;
}

export interface ResearchPreviewEntry {
  id: string;
  label: string;
  notes: string[];
  locatorIds?: string[];
}

export interface ResearchPreviewQuestion {
  prompt: string;
  reason: string;
  sourceId: string;
  locatorIds?: string[];
}

export interface ResearchPreviewFigureRef {
  sourceId: string;
  label: string;
  issue?: string;
}

export interface ResearchPreviewData {
  kind: 'investigation';
  scope: ResearchScope;
  status: string;
  steps: ResearchPreviewEntry[];
  sources: ResearchPreviewEntry[];
  questions: ResearchPreviewQuestion[];
  figures?: ResearchPreviewFigureRef[];
}

export interface ResearchPreviewFigure {
  sourceId: string;
  chartType: 'forest';
  plot: Pick<ForestProjection, 'rows' | 'title'>;
  details: string;
  rowLocators: ReadonlyMap<string, string>;
}

export interface ResearchPreviewProjection {
  data: ResearchPreviewData;
  figures: ResearchPreviewFigure[];
  locators?: ResearchEvidenceLocator[];
}

export const researchPreviewVersion = 'v1.0' as const;

export const ChildListSchema = z.array(z.string().min(1));

export interface SurfaceComponentApi {
  name: string;
  schema: z.ZodTypeAny;
}

export interface SurfaceComponentNode {
  id: string;
  component: string;
  properties: Record<string, unknown>;
}

export type CreateSurfacePayload = {
  surfaceId: string;
  catalogId: string;
  components: Array<{ id: string; component: string } & Record<string, unknown>>;
};

export type UpdateDataModelPayload = {
  surfaceId: string;
  path: string;
  value: unknown;
};

export type ProcessableMessage =
  | { version: string; createSurface: CreateSurfacePayload }
  | { version: string; updateDataModel: UpdateDataModelPayload }
  | { version: string; deleteSurface: { surfaceId: string } }
  | ({ version: string } & Record<string, unknown>);

// ---------------------------------------------------------------------------
// 4. Verification, Revision, Criterion, & Recovery Types
// ---------------------------------------------------------------------------

/** Local intent only. It neither closes the original gap nor changes evidence. */
export interface VerificationScope {
  version: 1;
  sourceCondition: ResearchCondition;
  targetCondition: ResearchCondition;
  purpose: 'cross-condition' | 'same-condition-recheck';
  sameConditionConfirmed?: true;
}

/** A local, verbatim selection of public text. It does not validate the
 * prediction's scientific meaning or register a hypothesis. */
export type VerificationCriterion = {
  version: 1;
  text: string;
  start: number;
  end: number;
} & (
  | { kind: 'public-statement'; turn?: number; turnSeq: number; endSeq: number; selectedByResearcher?: true }
  | { kind: 'canvas-prediction'; callId: string; resultSeq: number; targetCondition: string; selectedByResearcher: true }
  | {
      kind: 'publication';
      nodeId: string;
      publicationCallId: string;
      field: 'narration' | 'caveat';
      caveatIndex?: number;
      selectedByResearcher: true;
    }
);

/** A new local delegation derived from an immutable sent request. */
export interface ResearchRevision {
  version: 1;
  projectId: string;
  nodeId: string;
  taskId: string;
  attemptId: string;
  sessionId: string;
  requestId: string;
  at: string;
  verification?: {
    sourceNodeId: string;
    gap: string;
    statement: string;
    scope?: VerificationScope;
    criterion?: VerificationCriterion;
  };
}

export const SAME_CONDITION_SEMANTIC_BADGE = '同条件复查 · 不填补跨条件缺口';

export const VERIFICATION_GOAL =
  '请读取冻结版本中该有序配对在目标条件下的 evidence_bundle。按选定的逐字判据解释结果、依据与局限，在 narration 留下中文判读，并通过 submit_answer 提交本次回答。';

export type VerificationCriterionSourceInput =
  | { kind: 'public-statement'; text: string; turn?: number; turnSeq: number; endSeq: number }
  | { kind: 'canvas-prediction'; text: string; callId: string; resultSeq: number; targetCondition: string }
  | {
      kind: 'publication';
      text: string;
      nodeId: string;
      publicationCallId: string;
      field: 'narration' | 'caveat';
      caveatIndex?: number;
    };

export interface VerificationPickedRange {
  sourceKey: string;
  text: string;
  start: number;
}

export interface VerificationScopeDisplay {
  label: string;
  note: string;
  sameCondition: boolean | undefined;
  pairVerified: boolean;
  semanticBadge: string | null;
  scope: VerificationScope | null;
}

export interface VerificationPredictionTarget {
  src: ResearchEntity;
  dst: ResearchEntity;
  sourceCondition: ResearchCondition;
  condition: ResearchCondition;
  datasetVersion: string;
}

export interface VerificationPredictionRequest extends VerificationPredictionTarget {
  source: { nodeId: string; recordId: string; stepId: string; locator: ResearchEvidenceLocator };
  gap: string;
}

export interface VerificationQuotedMaterial {
  predictionCallId?: string;
  publicationCallId?: string;
  text: string;
  start: number;
  end: number;
  pairNodeId?: string;
}

export interface ResearchRevisionEvaluation {
  issue: string | null;
  revisionIssue: string | null;
  replayIssue: string | null;
}

export type VerificationSource = 'investigation' | 'evidence';

/** Transient return address for one explicit visit on this canvas. */
export interface VerificationVisit {
  projectId: string;
  branchId: string;
  targetId: string;
  source: VerificationSource;
  key: string;
  /** Explicit, transient recovery of one interrupted native attempt. */
  recoveryKey?: string;
}

export type VerificationCanvasSlice = Pick<WorkbenchState, 'nodes' | 'projectId' | 'source' | 'switchingProject'>;
export type RecoveryCanvasSlice = Pick<WorkbenchState, 'source' | 'projectId' | 'readOnly' | 'switchingProject' | 'nodes'>;

// ---------------------------------------------------------------------------
// 5. Evidence & Source Navigation Types
// ---------------------------------------------------------------------------

export interface NativeBinding {
  taskId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
  turn: number;
  turnSeq: number;
  publicationCallId: string;
}

export type ResearchEvidenceRow =
  | { kind: 'confounder' }
  | { kind: 'relation'; index: number; edgeId: string }
  | { kind: 'effect'; id: string };

export type ResearchLocatorTarget =
  | { kind: 'publication'; datasetVersion: string | null }
  | { kind: 'evidence-row'; datasetVersion: string | null; row: ResearchEvidenceRow };

export interface ResearchLocatorOwner {
  projectId: string;
  requestNodeId: string;
  attemptId: string;
}

export interface ResearchEvidenceLocator extends ResearchLocatorOwner {
  id: string;
  binding: NativeBinding;
  target: ResearchLocatorTarget;
}

export interface ResearchLocatorNavigation {
  locator: ResearchEvidenceLocator;
  placement: string;
}

export interface ResearchRecordContext {
  projectId: string | null;
  selectedId: string | null;
  nodes: readonly WorkbenchNode[];
}

export type SavedResearchRecord = {
  kind: 'scientific';
  nodeId: string;
  identity: InvestigationArtifactCandidate['identity'] & ResearchLocatorOwner & { sourceId: string };
};

export type ResearchLocatorFailureReason =
  | 'missing_target'
  | 'version_mismatch'
  | 'scope_mismatch'
  | 'unavailable'
  | 'record_mismatch';

export type ResearchLocatorFailure = {
  ok: false;
  reason: ResearchLocatorFailureReason;
  message: string;
};

export type ResearchLocatorResult =
  | ResearchLocatorFailure
  | {
      ok: true;
      nodeId: string;
      kind: 'scientific';
      evidence: EvidenceRecord;
      artifact: InvestigationArtifactCandidate;
    };

export type StructuredRecordTargetInput =
  | SavedResearchRecord
  | { owner: ResearchLocatorOwner; artifact: InvestigationArtifactCandidate }
  | undefined;

export interface VerificationComposerDraftInput {
  intent: 'branch';
  researchMode: 'evidence';
  sourceNodeIds: string[];
  initialGoal: string;
  initialComposition: ResearchComposition;
  initialLimits?: { maxCalls: number; deadlineMs: number };
  verificationRecoveryScope?: string;
  researchRevision: ResearchRevision;
}

/** Pure canonical key matching `canvas-turn/state.ts`'s `executionKey` without importing store state. */
export function structuredExecutionViewKey(projectId: string, nodeId: string): string {
  return JSON.stringify([projectId, nodeId]);
}

export type StructuredExecutionViews = Readonly<Record<string, CanvasExecutionView>>;
