// The workbench's graph model. It is a display projection of the canvas's
// persisted ThoughtDAG graph, plus the raw records needed to write an edit
// back without dropping fields the workbench does not render.
//
// W1 boundary: the workbench owns arrangement (position, dimensions,
// collapse, archive), wiring, deletion and the paradigm title/instruction.
// Everything else in `data` is preserved byte-for-byte from the stored
// project. A node edited only by drag never loses its evidence payload.

import type { EvidenceRecord, EvidenceValidation } from './evidence/types.ts';
import type { CanvasQuestionDraft } from './canvas-drafts.ts';
import { readHypothesisDraftGoal } from './hypothesis-goal-scope.ts';
import { decodeCanvasExecution, type CanvasExecution } from './canvas-execution-state.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';
import { summaryFor } from './evidence/record.ts';
import { identityForTurn, type SessionTurnIdentity } from './session-turns.ts';
import type {
  CollaborationArtifactRecord,
  ExecutionLeaseRecord,
  WorkItemParseError,
  WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type { PhytoryRouteCardPayload } from '../../../packages/workbench-protocols/src/phytory-route-contract.mjs';
import type {
  HandoffPacket,
  WaitWhatExplanationResult,
} from '../../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import type { DomainDocReceipt } from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import type { DecisionSoFarEntry } from '../../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs';
import type { HandedOffSpecPointer } from '../../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs';
import type { DomainDocConflictBlockState } from './domain-model-session.ts';
import type { SessionQaRound } from './session-qa-rounds.ts';
import type { RetroProposalCardData } from './phytory-retro-client.ts';
import {
  DEFAULT_CANVAS_TITLE,
  isValidTitleSource,
  type CanvasTitleAutoState,
  type TitleSource,
} from '../../../packages/workbench-protocols/src/canvas-title-contract.mjs';
import {
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
  type CardInteractiveViewRecord,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import {
  validateCanvasReplayContext,
  type CanvasReplayContext,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  sanitizeToolReadReceipt,
  sanitizeTurnProvenanceSnapshot,
  type TurnProvenanceSnapshot,
  type TurnToolReadReceipt,
} from './provenance-types.ts';
import {
  sanitizeDynamicSkillMountRecord,
  type DynamicSkillMountRecord,
} from './domain-mode-mounting.ts';

export { DEFAULT_CANVAS_TITLE };
export type {
  CanvasTitleAutoState,
  CardInteractiveViewRecord,
  DynamicSkillMountRecord,
  TitleSource,
  TurnProvenanceSnapshot,
  TurnToolReadReceipt,
};

export interface WorkItemProjectionPayload {
  item: WorkItemRecord;
  blockers: string[];
  isBlocked: boolean;
  isFrontier: boolean;
  isAttention: boolean;
  activeLease: ExecutionLeaseRecord | null;
  isRecoverable: boolean;
  linkedArtifacts: CollaborationArtifactRecord[];
}

export interface PhytoryRegionFrameMeta {
  regionId: string;
  kind: 'effort' | 'spec' | 'triage' | 'diagnostic';
  slug: string;
  title: string;
  workItemId?: string | null;
  destination?: string | null;
  specState?: string | null;
  verificationSeam?: string | null;
  verificationSeamConfirmed?: boolean;
  sourceMode?: 'session' | 'map' | null;
  sourceEffortId?: string | null;
  sourceEffortSlug?: string | null;
  sourceNodeId?: string | null;
  partialSpec?: boolean;
  handedOffSpecs?: HandedOffSpecPointer[];
  resolvedCount: number;
  totalCount: number;
  frontierCount: number;
  decisionsSoFar?: DecisionSoFarEntry[];
  fogItems: Array<{ id: string; text: string }>;
  outOfScopeItems: Array<{ id: string; text: string }>;
}

export const PROJECTS_KEY = 'thoughtdag:projects';
export const PROJECT_KEY_PREFIX = 'thoughtdag:project:';
export const STAGING_KEY = 'thoughtdag:workbench:graph';
export const CORPUS_FLAG_KEY = 'thoughtdag.workbenchCorpus';

export type GraphSource = 'project' | 'corpus' | 'share';

export type StepKind = 'thought' | 'human' | 'prompt' | 'note' | 'file' | 'link' | 'frame';

export type ValidationState = 'validated' | 'repaired' | 'failed';
export type Staleness = 'current' | 'stale' | 'unknown';

export interface WorkbenchEvidence {
  kind?: string;
  /** The one-line finding the node's title must show. */
  finding?: string;
  fixture: boolean;
  validation?: ValidationState;
  staleness?: Staleness;
}

export interface WorkbenchHighlight {
  id: string;
  text: string;
  at?: string;
}

/** Exact host admission behind an answer, separate from its scientific record. */
export interface CanvasAnswerIdentity extends SessionTurnIdentity {
  requestNodeId: string;
}

/** Unvalidated `analysis-chart/1` candidate preserved across graph round-trips. */
export type AnalysisChartCandidate = Record<string, unknown>;

export interface WorkbenchNodeData {
  [key: string]: unknown;
  kind: StepKind;
  question: string;
  response: string;
  /** Takeaway for the active answer version. */
  summary: string;
  /** Micro topic, when the judge wrote one. */
  topic: string;
  /** ADR-0013 / Ticket #127: independent organization title metadata (never mutates question/response). */
  displayTitle?: string;
  titleSource?: TitleSource;
  titleLocked?: boolean;
  /** ADR-0015 / Ticket #134: node-local Card Interactive View projection & interaction state (free Thought Nodes only; never mutates response or triggers Premise Drift). */
  cardInteractiveView?: CardInteractiveViewRecord;
  /** ADR-0020 / Ticket #173: immutable stage exploration snapshot for one-click View Replay (never auto-mutated). */
  replayContext?: CanvasReplayContext;
  summaryType?: string;
  isCollapsed: boolean;
  archived: boolean;
  tokenCount: number;
  branchContext: string;
  evidence: WorkbenchEvidence | null;
  /** The full primary evidence record, when the node carries one. This is the
   *  input to the shared anatomy/index/inspector projections. */
  record?: EvidenceRecord | null;
  validationRecord?: EvidenceValidation | null;
  evidenceSummary: string;
  validation?: ValidationState;
  instruction: string;
  linkUrl: string;
  linkTitle: string;
  attachmentNames: string[];
  frameColor: string;
  frameCarry: boolean;
  createdAt?: string;
  modifiedAt?: string;
  /** User-marked passages, in the order they were read. */
  highlights: WorkbenchHighlight[];
  highlightMode?: 'off' | 'filter' | 'tag';
  highlightCount: number;
  isRoot: boolean;
  isBranch: boolean;
  isEvaluator: boolean;
  importSource: boolean;
  /** A research/replay request waiting for the dsh agent; not evidence. */
  researchPending?: boolean;
  /** Local unsent composition; independent of agent delivery and evidence. */
  questionDraft?: CanvasQuestionDraft;
  canvasExecution?: CanvasExecution;
  canvasAnswer?: CanvasAnswerIdentity;
  /** The attributed answer is still being assembled from its native turn. */
  canvasAnswerLive?: boolean;
  /** Whether the request actually reached a dsh session. Only `sent` may claim
   *  the question is waiting on an answer; `failed` means it never left. */
  researchDelivery?: 'sent' | 'failed' | 'pending' | 'unknown' | 'manual';
  /** The dsh session that accepted the question, when delivery was `sent`. */
  researchSessionId?: string;
  /** Replay lineage: the old node this request supersedes. */
  replayOf?: string;
  /** Spec #109 / ADR-0012: lightweight canvas-only negative-result marker (never written to ledgers). */
  rejectedExploration?: RejectedExplorationState;
  /** A session this node was imported from (idempotence key). */
  importSessionId?: string;
  /** Exact admission even when the imported turn has no accepted evidence. */
  importIdentity?: SessionTurnIdentity;
  /** Zero-based turn index inside that session. */
  importTurnIndex?: number;
  /** Harness turn number of that session; lets a trace row find its node. */
  importTurn?: number;
  /** A removed session copy retains its context and provenance as an invisible anchor. */
  sessionCopyRemoved?: boolean;
  /** The hypothesis this node was opened to verify; the ledger reads it back. */
  hypothesisId?: string;
  /** For a request node: the canvas node that imported its answer, when the
   *  import happened from this node. */
  answeredByNodeId?: string;
  /** ADR 0035: native dsh mode / model / session binding for single-card Q+A turns. */
  dshPreset?: string;
  dshModel?: string;
  dshReasoningEffort?: string;
  dshSessionId?: string;
  dshTurnSeq?: number;
  dshTurnState?: 'draft' | 'running' | 'waiting' | 'completed' | 'cancelled' | 'error';
  dshTurnError?: string;
  /** Transient flag set when reopening a failed turn via「修改重试」so inline channel override opens directly. */
  dshOverridePrompt?: boolean;
  /** ADR 0036: additive `analysis-chart/1` payloads, strictly separate from `record`. */
  analysisCharts?: AnalysisChartCandidate[];
  /** Last completed turn seq for which chart-intent auto-projection ran (prevents resurrection on re-sync). */
  chartProjectionTurnSeq?: number;
  /** ADR 0038: structured academic card payloads & interactive node-local state (never `/api/human-records`). */
  literatureAudits?: Record<string, unknown>[];
  literatureAuditState?: Record<string, { selectedIds: string[]; retractedConfirmedIds: string[] }>;
  paperReviews?: Record<string, unknown>[];
  paperReviewState?: Record<string, Record<string, { decision: 'pending' | 'accept' | 'partial' | 'reject'; note?: string }>>;
  revisionInvarianceCheck?: Record<string, unknown>;
  /** ADR 0038 Phase 2: force native `sessions.fork` on first branch (e.g. perspective deep-review). */
  forceFork?: boolean;
  /** ADR 0038 Phase 2: pre-revision baseline text & audit context for automatic post-revision fact-invariance checks. */
  revisionBaseline?: { beforeText: string; draftPath?: string; auditText?: string; reviewNodeId?: string };
  /** ADR 0038: workspace artifact paths emitted by academic skills (zero-upload mountable). */
  academicArtifacts?: Array<{ kind: string; workspace_path: string; label?: string }>;
  /** ADR 0037 / ADR 0011: dual-track Reference Source & Source Reader metadata. */
  sourceOrigin?: 'workspace-ref' | 'imported-copy' | 'local-preview';
  workspacePath?: string;
  workspacePathStatus?: 'matched' | 'ambiguous' | 'unmatched' | 'missing';
  workspacePathCandidates?: string[];
  fileVersion?: string;
  encoding?: string;
  companionCachePath?: string;
  structuralRange?: {
    pageRanges?: Array<{ start: number; end: number }>;
    activeSheet?: string;
  };
  outline?: Array<{ id: string; title: string; level: number; page?: number; slide?: number; line?: number }>;
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  staleColumns?: Array<{ sheet: string; missingColumns: string[]; detectedAt: string }>;
  entries?: Array<{
    id: string;
    name: string;
    path: string;
    kind: string;
    size: number;
    mimeType?: string;
    handleId?: string;
    fileVersion?: string;
    encoding?: string;
    companionCachePath?: string;
    pageCount?: number;
    structuralRange?: {
      pageRanges?: Array<{ start: number; end: number }>;
      activeSheet?: string;
    };
    legacyFormat?: 'xls' | 'doc' | 'ppt';
    profile?: unknown;
    sheets?: unknown[];
    columnSelections?: Array<{ sheet: string; indices: number[]; headers?: string[] }>;
    staleColumns?: Array<{ sheet: string; missingColumns: string[]; detectedAt: string }>;
    model3d?: unknown;
    database?: unknown;
    dbSelections?: Array<{ table: string; columns?: string[] }>;
  }>;
  reader?: { entryId?: string | null; pages?: Record<string, number>; activeSheet?: string; scrollTop?: number };
  columnSelections?: Array<{ sheet: string; indices: number[]; headers?: string[] }>;
  dbSelections?: Array<{ table: string; columns?: string[] }>;
  /** Spec #109 / Ticket #111: deterministic frozen input snapshot captured before turn dispatch. */
  turnProvenance?: TurnProvenanceSnapshot;
  /** Spec #109 / Ticket #111: deterministic host JSONL tool-read receipt extracted for this turn. */
  toolReadReceipt?: TurnToolReadReceipt;
  /** Spec #158 / Ticket #165: ADR-0018/0019 per-turn Domain Mode dynamic skill mounting metadata (read-only). */
  dynamicSkillMount?: DynamicSkillMountRecord;
  /** Spec #33 / Ticket #37: structured `/ask-phytory` route action cards, multi-turn Q&A history, and Phase Boundary state. */
  phytoryRouteCards?: PhytoryRouteCardPayload[];
  sessionQaRounds?: SessionQaRound[];
  domainDocReceipts?: DomainDocReceipt[];
  domainDocConflict?: DomainDocConflictBlockState | null;
  phaseBoundaryReady?: boolean;
  phaseBoundaryDismissed?: boolean;
  /** Spec #33 / Ticket #48: zero-disk `/wait-what` and redacted `/handoff` state. */
  waitWhatResult?: WaitWhatExplanationResult;
  handoffPacket?: HandoffPacket;
  handoffMarkdown?: string;
  /** Spec #33 / Ticket #44 / ADR-0004: non-blocking `/retro` diff proposal card state (outside work-item DAG). */
  retroProposal?: RetroProposalCardData;
  /** Spec #33 / ADR-0003: persisted view-only foreign keys (never Markdown truth). */
  workItemId?: string;
  phytoryRegionId?: string;
  phytoryPinnedArtifactPath?: string;
  /** Spec #33 / ADR-0003: in-memory hydrated projections stripped on snapshot persistence. */
  workItemProjection?: WorkItemProjectionPayload;
  workItemAutoPos?: { x: number; y: number };
  phytoryRegion?: PhytoryRegionFrameMeta;
  workItemParseError?: WorkItemParseError;
  phytoryPinnedArtifact?: CollaborationArtifactRecord;
}

export interface WorkbenchNode {
  id: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  data: WorkbenchNodeData;
}

export interface RejectedExplorationState {
  rejectedAt: string;
  reason?: string;
}

export type ContextPassMode = 'session-carry' | 'output-citation';

export interface WorkbenchEdgeData {
  [key: string]: unknown;
  isCrossLink?: boolean;
  isWatch?: boolean;
  isBranchFromSelection?: boolean;
  contextOrder?: number;
  contextDepth?: 'full';
  createdAt?: string;
  /** Evidence lineage: a new replay request pointing at the old node. */
  isEvidenceLineage?: boolean;
  isRelationOverlay?: boolean;
  supersedesNodeId?: string;
  usedRefKind?: 'usedNote' | 'usedClip' | 'usedTable' | 'usedFile' | 'usedTurn';
  isUsedReference?: boolean;
  /** Spec #33 / ADR-0001: strict edge separation across thought, dependency, and non-blocking provenance edges. */
  edgeRole?: 'thought' | 'dependency' | 'provenance';
  dependencySatisfied?: boolean;
  /** Spec #109 / ADR-0012: explicit dual-track context passing semantics on Thought Edges. */
  contextPassMode?: ContextPassMode;
}

export interface WorkbenchEdge {
  id: string;
  source: string;
  target: string;
  data: WorkbenchEdgeData;
}

export interface WorkbenchGraph {
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  source: GraphSource;
  projectId?: string;
  projectName?: string;
  corpusId?: string;
}

export interface ActiveProject {
  id: string;
  name?: string;
}

export type RawRecord = Record<string, unknown>;

export interface DecodedGraph {
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  /** The untouched persisted node/edge objects, by id. */
  rawNodes: Map<string, RawRecord>;
  rawEdges: Map<string, RawRecord>;
  /** The object under `thoughtdag:project:<id>` (or a staging record). */
  envelope: RawRecord;
  /** The object that holds `nodes`/`edges` (usually `envelope.state`). */
  graphRecord: RawRecord;
}

export function asRecord(value: unknown): RawRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RawRecord)
    : null;
}

export function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function decode(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function activeIndex(data: RawRecord): number {
  const raw = finite(data.responseIndex);
  if (raw === null) return 0;
  return Math.max(0, Math.floor(raw));
}

function at(value: unknown, index: number): unknown {
  return arrayOf(value)[index];
}

function lastTimestamp(data: RawRecord): string | undefined {
  const candidates = [
    text(data.askedAt),
    ...arrayOf(data.generatedAts).map(text),
    ...arrayOf(data.editedAts).map(text),
  ].filter((value): value is string => value !== null);
  if (candidates.length === 0) return undefined;
  return candidates.sort().pop();
}

const STEP_KINDS = new Set<StepKind>(['thought', 'human', 'prompt', 'note', 'file', 'link', 'frame']);

function stepKindOf(data: RawRecord): StepKind {
  const raw = text(data.stepKind) ?? text(data.kind);
  if (raw !== null && STEP_KINDS.has(raw as StepKind)) return raw as StepKind;
  // Legacy v1 kinds still render as ordinary conversation cards.
  return 'thought';
}

function isValidationRecord(value: RawRecord | null): value is RawRecord & EvidenceValidation {
  return value !== null
    && typeof value.state === 'string'
    && Array.isArray(value.attempts);
}

function validationRecordOf(data: RawRecord, record: EvidenceRecord | null): EvidenceValidation | null {
  const direct = asRecord(data.validation);
  if (isValidationRecord(direct)) return direct as unknown as EvidenceValidation;
  return record?.validation ?? null;
}

function validationOf(data: RawRecord, evidence: RawRecord | null, record: EvidenceRecord | null): ValidationState | undefined {
  const direct = text(asRecord(data.validation)?.state);
  const nested = text(asRecord(evidence?.validation)?.state);
  const state = record?.validation?.state ?? direct ?? nested;
  return state === 'validated' || state === 'repaired' || state === 'failed' ? state : undefined;
}

function stalenessOf(evidence: RawRecord | null): Staleness | undefined {
  const staleness = text(asRecord(evidence?.provenance)?.staleness);
  return staleness === 'current' || staleness === 'stale' || staleness === 'unknown' ? staleness : undefined;
}

function isEvidenceRecord(value: RawRecord | null): value is RawRecord & EvidenceRecord {
  return value !== null
    && typeof value.id === 'string'
    && typeof value.kind === 'string'
    && asRecord(value.payload) !== null;
}

/** The full record a node carries (project data) or the workbench staging
 *  copy. A compact display marker alone is not a record. */
function evidenceRecordOf(data: RawRecord): EvidenceRecord | null {
  const candidate = asRecord(data.evidenceRecord) ?? asRecord(data.record) ?? asRecord(data.evidence);
  return isEvidenceRecord(candidate) ? candidate as unknown as EvidenceRecord : null;
}

function evidenceOf(data: RawRecord, record: EvidenceRecord | null): WorkbenchEvidence | null {
  if (record !== null) {
    const provenance = asRecord(record.provenance);
    return {
      kind: record.kind,
      finding: text(record.summary) ?? text(data.evidenceSummary) ?? undefined,
      fixture: record.fixture === true || provenance?.fixture === true,
      validation: record.validation?.state,
      staleness: text(provenance?.staleness) as WorkbenchEvidence['staleness'],
    };
  }
  const evidence = asRecord(data.evidence);
  if (evidence === null || !text(evidence.kind)) return null;
  const provenance = asRecord(evidence.provenance);
  const finding = text(evidence.summary) ?? text(evidence.finding) ?? text(data.evidenceSummary) ?? undefined;
  return {
    kind: text(evidence.kind) ?? undefined,
    finding,
    fixture: evidence.fixture === true || provenance?.fixture === true,
    validation: validationOf(data, evidence, record),
    staleness: stalenessOf(evidence),
  };
}

function highlightsOf(raw: unknown): WorkbenchHighlight[] {
  return arrayOf(raw).flatMap((entry, index) => {
    const record = asRecord(entry);
    const textValue = text(record?.text);
    if (textValue === null || textValue.trim() === '') return [];
    const at = text(record?.at);
    return [{
      id: text(record?.id) ?? `highlight-${index}`,
      text: textValue,
      ...(at === null ? {} : { at }),
    }];
  });
}

function questionDraftOf(value: unknown): CanvasQuestionDraft | undefined {
  const draft = asRecord(value);
  const composition = asRecord(draft?.composition);
  if (!draft || draft.version !== 1 || !composition) return undefined;
  if (!['requestId', 'projectId', 'question', 'createdAt', 'updatedAt', 'contextText'].every(key => typeof draft[key] === 'string')) return undefined;
  if (draft.workspaceId !== undefined && (typeof draft.workspaceId !== 'string' || draft.workspaceId.trim() === '')) return undefined;
  if (draft.contextPassMode !== undefined && draft.contextPassMode !== 'session-carry' && draft.contextPassMode !== 'output-citation') return undefined;
  if (draft.draftOrigin !== undefined && !['thought', 'branch', 'fan-in', 'panel-revision', 'replay'].includes(String(draft.draftOrigin))) return undefined;
  if (!['root', 'continue', 'branch', 'fan-in'].includes(String(draft.intent))) return undefined;
  if (!Array.isArray(draft.sourceNodeIds) || !draft.sourceNodeIds.every(id => typeof id === 'string')) return undefined;
  if (!Array.isArray(draft.sourceSnapshots) || !draft.sourceSnapshots.every(source => {
    const item = asRecord(source);
    return item && typeof item.nodeId === 'string' && typeof item.text === 'string' && asRecord(item.identity)
      && ['material', 'chain', 'reference', 'trail'].includes(String(item.layer));
  })) return undefined;
  if (!['entity', 'pair'].includes(String(composition.mode)) || !['ln', 'nn', 'paired_response'].includes(String(composition.condition))
    || !['both', 'in', 'out'].includes(String(composition.direction))) return undefined;
  if (composition.datasetVersion !== null && typeof composition.datasetVersion !== 'string') return undefined;
  for (const endpoint of [composition.src, composition.dst]) {
    if (endpoint === undefined) continue;
    const entity = asRecord(endpoint);
    if (!entity || typeof entity.id !== 'string' || typeof entity.type !== 'string') return undefined;
  }
  if (draft.researchGoal !== undefined) {
    const goal = asRecord(draft.researchGoal);
    if (!goal || (goal.protocol !== undefined && goal.protocol !== 'investigation.v1')
      || typeof goal.text !== 'string' || !goal.text.trim() || goal.text.length > 24000
      || [goal.maxCalls, goal.deadlineMs].some(value => !Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 2_147_483_647)) return undefined;
  }
  return draft as unknown as CanvasQuestionDraft;
}

function canvasAnswerOf(value: unknown): CanvasAnswerIdentity | undefined {
  const identity = asRecord(value);
  if (!identity || ['sourceId', 'requestNodeId', 'requestId', 'sessionId', 'userMessageId']
    .some(key => typeof identity[key] !== 'string' || identity[key] === '')) return undefined;
  return identity as unknown as CanvasAnswerIdentity;
}

function importIdentityOf(value: unknown): SessionTurnIdentity | undefined {
  const raw = asRecord(value);
  if (!raw || ['sessionId', 'requestId', 'userMessageId'].some(key => typeof raw[key] !== 'string')) return undefined;
  const identity = identityForTurn(raw as unknown as SessionTurnIdentity, raw.sessionId as string);
  return identity !== null && identity.sourceId === raw.sourceId ? identity : undefined;
}

function rejectedExplorationOf(value: unknown): RejectedExplorationState | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const rejectedAt = text(raw.rejectedAt);
  if (rejectedAt === null || rejectedAt.trim() === '') return undefined;
  const reason = text(raw.reason);
  return {
    rejectedAt: rejectedAt.trim(),
    ...(reason !== null && reason.trim() !== '' ? { reason: reason.trim() } : {}),
  };
}

function revisionBaselineOf(value: unknown): WorkbenchNodeData['revisionBaseline'] | undefined {
  const raw = asRecord(value);
  if (!raw || typeof raw.beforeText !== 'string' || raw.beforeText === '') return undefined;
  return {
    beforeText: raw.beforeText,
    ...(typeof raw.draftPath === 'string' && raw.draftPath !== '' ? { draftPath: raw.draftPath } : {}),
    ...(typeof raw.auditText === 'string' && raw.auditText !== '' ? { auditText: raw.auditText } : {}),
    ...(typeof raw.reviewNodeId === 'string' && raw.reviewNodeId !== '' ? { reviewNodeId: raw.reviewNodeId } : {}),
  };
}

function titleSourceOf(value: unknown): TitleSource | undefined {
  return isValidTitleSource(value) ? value : undefined;
}

export function sanitizeCanvasTitleAutoState(value: unknown): CanvasTitleAutoState | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const out: CanvasTitleAutoState = {};
  if (typeof raw.evaluatedNodeCount === 'number' && Number.isInteger(raw.evaluatedNodeCount) && raw.evaluatedNodeCount >= 0) {
    out.evaluatedNodeCount = raw.evaluatedNodeCount;
  }
  const lastFingerprint = text(raw.lastFingerprint);
  if (lastFingerprint !== null) {
    out.lastFingerprint = lastFingerprint;
  }
  const evaluatedAt = text(raw.evaluatedAt);
  if (evaluatedAt !== null) {
    out.evaluatedAt = evaluatedAt;
  }
  if (typeof raw.confirmationSkips === 'number' && Number.isInteger(raw.confirmationSkips) && raw.confirmationSkips >= 0) {
    out.confirmationSkips = raw.confirmationSkips;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function isTruthProjectedNodeData(
  data: Pick<
    WorkbenchNodeData,
    'workItemId' | 'workItemProjection' | 'phytoryRegionId' | 'phytoryRegion' | 'phytoryPinnedArtifactPath' | 'phytoryPinnedArtifact'
  > | undefined,
): boolean {
  if (!data) return false;
  return Boolean(
    data.workItemId
    || data.workItemProjection
    || data.phytoryRegionId
    || data.phytoryRegion
    || data.phytoryPinnedArtifactPath
    || data.phytoryPinnedArtifact,
  );
}

/** Return the node's independent semantic title / display alias, never overriding disk truth projections. */
export function nodeDisplayTitle(
  data: Pick<
    WorkbenchNodeData,
    'displayTitle' | 'workItemId' | 'workItemProjection' | 'phytoryRegionId' | 'phytoryRegion' | 'phytoryPinnedArtifactPath' | 'phytoryPinnedArtifact'
  > | undefined,
): string | null {
  if (!data || isTruthProjectedNodeData(data)) return null;
  return text(data.displayTitle);
}

function sanitizeCanvasReplayContext(value: unknown): CanvasReplayContext | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const checked = validateCanvasReplayContext(value);
  return checked.ok ? checked.context : undefined;
}

function nodeData(data: RawRecord): WorkbenchNodeData {
  const kind = stepKindOf(data);
  const index = activeIndex(data);
  const control = Object.hasOwn(data, 'canvasResearchView');
  const record = control ? null : evidenceRecordOf(data);
  const evidence = control ? null : evidenceOf(data, record);
  const response = text(at(data.responses, index)) ?? text(data.response) ?? '';
  const summary = text(at(data.summaries, index)) ?? text(data.summary) ?? '';
  const topic = text(at(data.summaryTopics, index)) ?? '';
  const question = text(data.question) ?? text(data.label) ?? text(data.title) ?? '';
  const highlights = highlightsOf(data.highlights);
  const workItemId = text(data.workItemId);
  const phytoryRegionId = text(data.phytoryRegionId);
  const phytoryPinnedArtifactPath = text(data.phytoryPinnedArtifactPath);
  const isTruthProjected = workItemId !== null
    || phytoryRegionId !== null
    || phytoryPinnedArtifactPath !== null;
  const displayTitle = isTruthProjected ? null : text(data.displayTitle);
  const titleSource = isTruthProjected ? undefined : titleSourceOf(data.titleSource);
  const titleLocked = isTruthProjected ? undefined : (typeof data.titleLocked === 'boolean' ? data.titleLocked : undefined);
  const cardInteractiveView = isCardInteractiveViewAllowedForNode({
    kind,
    ...(workItemId === null ? {} : { workItemId }),
    ...(phytoryRegionId === null ? {} : { phytoryRegionId }),
    ...(phytoryPinnedArtifactPath === null ? {} : { phytoryPinnedArtifactPath }),
    ...(control ? { canvasResearchView: data.canvasResearchView } : {}),
  })
    ? normalizeCardInteractiveViewRecord(data.cardInteractiveView)
    : undefined;
  return {
    kind,
    question,
    response,
    summary,
    topic,
    ...(displayTitle === null ? {} : { displayTitle }),
    ...(titleSource === undefined ? {} : { titleSource }),
    ...(titleLocked === undefined ? {} : { titleLocked }),
    ...(cardInteractiveView === undefined ? {} : { cardInteractiveView }),
    summaryType: text(at(data.summaryTypes, index)) ?? undefined,
    isCollapsed: data.isCollapsed === true,
    archived: data.archived === true,
    tokenCount: finite(data.tokenCount) ?? 0,
    branchContext: text(data.branchContext) ?? '',
    evidence,
    record,
    validationRecord: control ? null : validationRecordOf(data, record),
    evidenceSummary: control ? '' : text(data.evidenceSummary) ?? record?.summary ?? evidence?.finding ?? '',
    validation: control ? undefined : validationOf(data, asRecord(data.evidence), record),
    instruction: text(data.instruction) ?? '',
    linkUrl: text(data.linkUrl) ?? '',
    linkTitle: text(data.linkTitle) ?? '',
    attachmentNames: arrayOf(data.attachments)
      .map((entry) => text(asRecord(entry)?.name))
      .filter((name): name is string => name !== null),
    frameColor: text(data.frameColor) ?? 'gray',
    frameCarry: data.frameCarry !== false,
    createdAt: text(data.createdAt) ?? text(data.askedAt) ?? text(at(data.generatedAts, 0)) ?? text(data.lastGeneratedAt) ?? undefined,
    modifiedAt: lastTimestamp(data),
    highlights,
    ...(['off', 'filter', 'tag'].includes(String(data.highlightMode)) ? { highlightMode: data.highlightMode as WorkbenchNodeData['highlightMode'] } : {}),
    highlightCount: highlights.length,
    isRoot: data.isRoot === true,
    isBranch: data.isBranch === true,
    isEvaluator: data.isEvaluator === true,
    // Older envelopes used an object here; the current writer stores a boolean.
    importSource: data.importSource === true || asRecord(data.importSource) !== null,
    ...(decodeCanvasExecution(data.canvasExecution) === undefined ? {} : { canvasExecution: decodeCanvasExecution(data.canvasExecution) }),
    ...(Object.hasOwn(data, 'researchExcerpt') ? { researchExcerpt: data.researchExcerpt } : {}),
    ...(Object.hasOwn(data, 'researchFile') ? { researchFile: data.researchFile } : {}),
    ...(Object.hasOwn(data, 'materialPreview') ? { materialPreview: data.materialPreview } : {}),
    ...(['workspace-ref', 'imported-copy', 'local-preview'].includes(String(data.sourceOrigin))
      ? { sourceOrigin: data.sourceOrigin as WorkbenchNodeData['sourceOrigin'] } : {}),
    ...(typeof data.workspacePath === 'string' && data.workspacePath !== '' ? { workspacePath: data.workspacePath } : {}),
    ...(['matched', 'ambiguous', 'unmatched', 'missing'].includes(String(data.workspacePathStatus))
      ? { workspacePathStatus: data.workspacePathStatus as WorkbenchNodeData['workspacePathStatus'] } : {}),
    ...(Array.isArray(data.workspacePathCandidates)
      ? { workspacePathCandidates: data.workspacePathCandidates.filter((item): item is string => typeof item === 'string') } : {}),
    ...(typeof data.fileVersion === 'string' && data.fileVersion !== '' ? { fileVersion: data.fileVersion } : {}),
    ...(typeof data.encoding === 'string' && data.encoding !== '' ? { encoding: data.encoding } : {}),
    ...(typeof data.companionCachePath === 'string' && data.companionCachePath !== ''
      ? { companionCachePath: data.companionCachePath } : {}),
    ...(asRecord(data.structuralRange) !== null ? { structuralRange: data.structuralRange as WorkbenchNodeData['structuralRange'] } : {}),
    ...(Array.isArray(data.outline) ? { outline: data.outline as WorkbenchNodeData['outline'] } : {}),
    ...(typeof data.lineCount === 'number' && Number.isFinite(data.lineCount) ? { lineCount: data.lineCount } : {}),
    ...(typeof data.pageCount === 'number' && Number.isFinite(data.pageCount) ? { pageCount: data.pageCount } : {}),
    ...(typeof data.slideCount === 'number' && Number.isFinite(data.slideCount) ? { slideCount: data.slideCount } : {}),
    ...(Array.isArray(data.staleColumns) ? { staleColumns: data.staleColumns as WorkbenchNodeData['staleColumns'] } : {}),
    ...(Array.isArray(data.entries) ? { entries: data.entries as WorkbenchNodeData['entries'] } : {}),
    ...(asRecord(data.reader) !== null ? { reader: data.reader as WorkbenchNodeData['reader'] } : {}),
    ...(Array.isArray(data.columnSelections) ? { columnSelections: data.columnSelections as WorkbenchNodeData['columnSelections'] } : {}),
    ...(Array.isArray(data.dbSelections) ? { dbSelections: data.dbSelections as WorkbenchNodeData['dbSelections'] } : {}),
    ...(typeof data.noteVersion === 'number' ? { noteVersion: data.noteVersion } : {}),
    ...(Array.isArray(data.noteHistory) ? { noteHistory: data.noteHistory } : {}),
    ...(typeof data.draftSkill === 'string' ? { draftSkill: data.draftSkill } : {}),
    ...(typeof data.dshPreset === 'string' ? { dshPreset: data.dshPreset } : {}),
    ...(typeof data.dshModel === 'string' ? { dshModel: data.dshModel } : {}),
    ...(typeof data.dshReasoningEffort === 'string' && data.dshReasoningEffort.trim() !== ''
      ? { dshReasoningEffort: data.dshReasoningEffort.trim() } : {}),
    ...(typeof data.dshSessionId === 'string' ? { dshSessionId: data.dshSessionId } : {}),
    ...(typeof data.dshTurnSeq === 'number' ? { dshTurnSeq: data.dshTurnSeq } : {}),
    ...(['draft', 'running', 'waiting', 'completed', 'cancelled', 'error'].includes(String(data.dshTurnState))
      ? { dshTurnState: data.dshTurnState as WorkbenchNodeData['dshTurnState'] } : {}),
    ...(typeof data.dshTurnError === 'string' ? { dshTurnError: data.dshTurnError } : {}),
    ...(Array.isArray(data.analysisCharts) ? { analysisCharts: data.analysisCharts as AnalysisChartCandidate[] } : {}),
    ...(typeof data.chartProjectionTurnSeq === 'number' && Number.isFinite(data.chartProjectionTurnSeq)
      ? { chartProjectionTurnSeq: data.chartProjectionTurnSeq } : {}),
    ...(Array.isArray(data.literatureAudits) ? { literatureAudits: data.literatureAudits as Record<string, unknown>[] } : {}),
    ...(asRecord(data.literatureAuditState) !== null
      ? { literatureAuditState: data.literatureAuditState as WorkbenchNodeData['literatureAuditState'] } : {}),
    ...(Array.isArray(data.paperReviews) ? { paperReviews: data.paperReviews as Record<string, unknown>[] } : {}),
    ...(asRecord(data.paperReviewState) !== null
      ? { paperReviewState: data.paperReviewState as WorkbenchNodeData['paperReviewState'] } : {}),
    ...(asRecord(data.revisionInvarianceCheck) !== null
      ? { revisionInvarianceCheck: data.revisionInvarianceCheck as Record<string, unknown> } : {}),
    ...(typeof data.forceFork === 'boolean' ? { forceFork: data.forceFork } : {}),
    ...(revisionBaselineOf(data.revisionBaseline) ? { revisionBaseline: revisionBaselineOf(data.revisionBaseline) } : {}),
    ...(Array.isArray(data.academicArtifacts)
      ? {
          academicArtifacts: data.academicArtifacts
            .map(item => asRecord(item))
            .filter((item): item is RawRecord => item !== null && typeof item.workspace_path === 'string' && item.workspace_path.trim() !== '')
            .map(item => ({
              kind: typeof item.kind === 'string' && item.kind.trim() ? item.kind.trim() : 'file',
              workspace_path: String(item.workspace_path).trim(),
              ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim() } : {}),
            })),
        }
      : {}),
    ...(Object.hasOwn(data, 'researchSendSnapshot') ? { researchSendSnapshot: data.researchSendSnapshot } : {}),
    ...(sanitizeTurnProvenanceSnapshot(data.turnProvenance) ? { turnProvenance: sanitizeTurnProvenanceSnapshot(data.turnProvenance) } : {}),
    ...(sanitizeToolReadReceipt(data.toolReadReceipt) ? { toolReadReceipt: sanitizeToolReadReceipt(data.toolReadReceipt) } : {}),
    ...(sanitizeDynamicSkillMountRecord(data.dynamicSkillMount) ? { dynamicSkillMount: sanitizeDynamicSkillMountRecord(data.dynamicSkillMount) } : {}),
    ...(sanitizeCanvasReplayContext(data.replayContext) ? { replayContext: sanitizeCanvasReplayContext(data.replayContext) } : {}),
    ...(canvasAnswerOf(data.canvasAnswer) === undefined ? {} : { canvasAnswer: canvasAnswerOf(data.canvasAnswer) }),
    ...(data.canvasAnswerLive === true ? { canvasAnswerLive: true } : {}),
    // Opaque capture/deletion metadata is validated by its projection owner.
    // Retain invalid raw values so that owner can fail closed, not recreate.
    ...(Object.hasOwn(data, 'researchArtifact') ? { researchArtifact: data.researchArtifact } : {}),
    ...(Object.hasOwn(data, 'researchArtifactIds') ? { researchArtifactIds: data.researchArtifactIds } : {}),
    ...(Object.hasOwn(data, 'canvasResearchView') ? { canvasResearchView: data.canvasResearchView } : {}),
    ...(Object.hasOwn(data, 'canvasResearchViewIds') ? { canvasResearchViewIds: data.canvasResearchViewIds } : {}),
    ...(Object.hasOwn(data, 'canvasPublicPredictions') ? { canvasPublicPredictions: data.canvasPublicPredictions } : {}),
    ...(Object.hasOwn(data, 'researchCanvasExample') ? { researchCanvasExample: data.researchCanvasExample } : {}),
    ...(Object.hasOwn(data, 'researchCanvasFollowUp') ? { researchCanvasFollowUp: data.researchCanvasFollowUp } : {}),
    ...(data.researchPending === true ? { researchPending: true } : {}),
    ...(questionDraftOf(data.questionDraft) ? { questionDraft: questionDraftOf(data.questionDraft) } : {}),
    ...(['sent', 'failed', 'pending', 'unknown', 'manual'].includes(String(data.researchDelivery))
      ? { researchDelivery: (data.researchDelivery === 'pending' ? 'unknown' : data.researchDelivery) as WorkbenchNodeData['researchDelivery'] }
      : {}),
    ...(text(data.researchSessionId) === null ? {} : { researchSessionId: text(data.researchSessionId) as string }),
    ...(text(data.replayOf) === null ? {} : { replayOf: text(data.replayOf) as string }),
    ...(rejectedExplorationOf(data.rejectedExploration) ? { rejectedExploration: rejectedExplorationOf(data.rejectedExploration) } : {}),
    ...(text(data.importSessionId) === null ? {} : { importSessionId: text(data.importSessionId) as string }),
    ...(importIdentityOf(data.importIdentity) === undefined ? {} : { importIdentity: importIdentityOf(data.importIdentity) }),
    ...(finite(data.importTurnIndex) === null ? {} : { importTurnIndex: finite(data.importTurnIndex) as number }),
    ...(finite(data.importTurn) === null ? {} : { importTurn: finite(data.importTurn) as number }),
    ...(typeof data.sessionCopyRemoved === 'boolean' ? { sessionCopyRemoved: data.sessionCopyRemoved } : {}),
    ...(text(data.hypothesisId) === null ? {} : { hypothesisId: text(data.hypothesisId) as string }),
    ...(text(data.answeredByNodeId) === null ? {} : { answeredByNodeId: text(data.answeredByNodeId) as string }),
    ...(Array.isArray(data.phytoryRouteCards) ? { phytoryRouteCards: data.phytoryRouteCards as PhytoryRouteCardPayload[] } : {}),
    ...(Array.isArray(data.sessionQaRounds) ? { sessionQaRounds: data.sessionQaRounds as SessionQaRound[] } : {}),
    ...(typeof data.phaseBoundaryReady === 'boolean' ? { phaseBoundaryReady: data.phaseBoundaryReady } : {}),
    ...(typeof data.phaseBoundaryDismissed === 'boolean' ? { phaseBoundaryDismissed: data.phaseBoundaryDismissed } : {}),
    ...(asRecord(data.waitWhatResult) !== null ? { waitWhatResult: data.waitWhatResult as unknown as WaitWhatExplanationResult } : {}),
    ...(asRecord(data.handoffPacket) !== null ? { handoffPacket: data.handoffPacket as unknown as HandoffPacket } : {}),
    ...(typeof data.handoffMarkdown === 'string' ? { handoffMarkdown: data.handoffMarkdown } : {}),
    ...(text(data.workItemId) === null ? {} : { workItemId: text(data.workItemId) as string }),
    ...(text(data.phytoryRegionId) === null ? {} : { phytoryRegionId: text(data.phytoryRegionId) as string }),
    ...(text(data.phytoryPinnedArtifactPath) === null ? {} : { phytoryPinnedArtifactPath: text(data.phytoryPinnedArtifactPath) as string }),
  };
}

// Retired feature payloads are the only discarded legacy fields. Keep the
// remaining raw record intact so moving and saving a thought node is lossless.
function withoutRetiredNodeMetadata(value: unknown): unknown {
  const record = asRecord(value);
  const data = asRecord(record?.data);
  const retired = ['chiefOfStaff', 'periodicLoop', 'factoryPipeline', 'writingTrilogy'];
  if (!data || !retired.some(key => Object.hasOwn(data, key))) return value;
  const next: RawRecord = { ...data, stepKind: 'thought' };
  for (const key of retired) delete next[key];
  if (Object.hasOwn(next, 'kind')) next.kind = 'thought';
  return { ...record, data: next };
}

function parseNode(value: unknown): WorkbenchNode | null {
  const record = asRecord(value);
  if (record === null || typeof record.id !== 'string' || record.id === '') return null;
  const position = asRecord(record.position);
  const x = finite(position?.x) ?? 0;
  const y = finite(position?.y) ?? 0;
  const width = finite(record.width);
  const height = finite(record.height);
  return {
    id: record.id,
    position: { x, y },
    ...(width === null ? {} : { width }),
    ...(height === null ? {} : { height }),
    data: nodeData(asRecord(record.data) ?? {}),
  };
}

function parseEdge(value: unknown): WorkbenchEdge | null {
  const record = asRecord(value);
  if (record === null) return null;
  const source = text(record.source);
  const target = text(record.target);
  if (source === null || target === null || source === target) return null;
  const id = text(record.id) ?? `${source}->${target}`;
  const data = asRecord(record.data) ?? {};
  const contextOrder = finite(data.contextOrder);
  return {
    id,
    source,
    target,
    data: {
      isCrossLink: data.isCrossLink === true,
      isWatch: data.isWatch === true,
      isBranchFromSelection: data.isBranchFromSelection === true,
      ...(contextOrder === null ? {} : { contextOrder }),
      ...(data.contextDepth === 'full' ? { contextDepth: 'full' as const } : {}),
      ...(text(data.createdAt) === null ? {} : { createdAt: text(data.createdAt) as string }),
      ...(data.isEvidenceLineage === true ? { isEvidenceLineage: true } : {}),
      ...(data.isRelationOverlay === true ? { isRelationOverlay: true } : {}),
      ...(text(data.supersedesNodeId) === null ? {} : { supersedesNodeId: text(data.supersedesNodeId) as string }),
      ...(['usedNote', 'usedClip', 'usedTable', 'usedFile', 'usedTurn'].includes(String(data.usedRefKind))
        ? { usedRefKind: data.usedRefKind as WorkbenchEdgeData['usedRefKind'] } : {}),
      ...(data.isUsedReference === true ? { isUsedReference: true } : {}),
      ...(['thought', 'dependency', 'provenance'].includes(String(data.edgeRole))
        ? { edgeRole: data.edgeRole as WorkbenchEdgeData['edgeRole'] } : {}),
      ...(typeof data.dependencySatisfied === 'boolean' ? { dependencySatisfied: data.dependencySatisfied } : {}),
      ...(data.contextPassMode === 'session-carry' || data.contextPassMode === 'output-citation'
        ? { contextPassMode: data.contextPassMode as ContextPassMode } : {}),
    },
  };
}

function dedupe<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

/**
 * Decode a stored canvas. Accepted shapes:
 *   - zustand object: `{ state: { nodes, edges, ... }, version }`
 *   - raw object:     `{ nodes, edges }`
 *   - legacy JSON string of either
 * Invalid nodes and edges are dropped rather than guessed at; the raw
 * records stay available for a lossless write-back.
 */
export function decodeGraph(value: unknown): DecodedGraph | null {
  const decoded = decode(value);
  const envelope = asRecord(decoded);
  if (envelope === null) return null;
  const state = asRecord(envelope.state);
  const graphRecord = state ?? envelope;
  if (!Array.isArray(graphRecord.nodes)) return null;
  const nodeRecords = graphRecord.nodes.map(withoutRetiredNodeMetadata);
  const nodes = dedupe(nodeRecords.map(parseNode).filter((node): node is WorkbenchNode => node !== null));
  const edges = Array.isArray(graphRecord.edges)
    ? dedupe(graphRecord.edges.map(parseEdge).filter((edge): edge is WorkbenchEdge => edge !== null))
    : [];
  const nodeIds = new Set(nodes.map((node) => node.id));
  const connected = edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target));
  const rawNodes = new Map<string, RawRecord>();
  for (const entry of nodeRecords) {
    const record = asRecord(entry);
    if (record !== null && typeof record.id === 'string') rawNodes.set(record.id, record);
  }
  const rawEdges = new Map<string, RawRecord>();
  for (const entry of arrayOf(graphRecord.edges)) {
    const record = asRecord(entry);
    if (record !== null && typeof record.id === 'string') rawEdges.set(record.id, record);
  }
  return { nodes, edges: connected, rawNodes, rawEdges, envelope, graphRecord };
}

/** The text a node's card leads with. Evidence leads with its finding, not
 *  the query instruction that produced it. */
export function nodeFinding(data: WorkbenchNodeData): string {
  if (data.record) {
    const sentence = evidenceAnatomy(data.record).finding.sentence;
    if (sentence.trim() !== '') return sentence.trim();
  }
  const candidates = [
    data.evidence?.finding,
    data.evidenceSummary,
    data.summary,
    data.topic,
    stripMarkdown(data.response).slice(0, 160),
    data.question,
    data.linkTitle,
    data.linkUrl,
    data.attachmentNames[0],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
  }
  return '未命名节点';
}

/** Short label for a timeline entry or a picker. Markdown markers are
 *  presentation syntax, not the label the reader needs. */
export function nodeLabel(data: WorkbenchNodeData): string {
  const customTitle = nodeDisplayTitle(data);
  if (customTitle !== null) {
    return stripMarkdown(customTitle).slice(0, 120) || '未命名节点';
  }
  // Historical publications often stored the old generated count as the
  // node title. Refresh that display projection while preserving custom titles.
  const record = data.record;
  const published = record?.kind === 'entity_relations' && (!data.summary || data.summary === record.summary)
    ? summaryFor(record) : null;
  const candidate = readHypothesisDraftGoal(data.questionDraft)?.goal
    ?? published ?? (data.summary || data.topic || data.evidence?.finding || data.question || data.linkTitle || data.attachmentNames[0] || '');
  return stripMarkdown(candidate).slice(0, 120) || '未命名节点';
}

/** Note material keeps its paragraphs, but not heading/bullet syntax. */
export function noteText(value: string): string {
  return value
    .split('\n')
    .map((line) => line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*]\s+/, '• ')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1'))
    .join('\n')
    .trim();
}

/** The @-mention title, matching the canvas's own 40-character convention. */
export function mentionTitle(node: WorkbenchNode): string {
  const customTitle = nodeDisplayTitle(node.data);
  const value = customTitle ?? (node.data.question || nodeFinding(node.data));
  return value.replace(/\s+/g, ' ').trim().slice(0, 40) || '—';
}

const GFM_TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const GFM_SINGLE_COL_SEP_RE = /^\s*\|\s*:?-{2,}:?\s*\|\s*$/;
const FENCE_LINE_RE = /^[ \t]*(`{3,}|~{3,})/;

function stripInlineMarkdown(value: string): string {
  return value
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])(\*{1,2}|~~)(?=\S)([^\n]*?\S)\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function isMarkdownTableSeparatorLine(line: string): boolean {
  return GFM_TABLE_SEP_RE.test(line) || GFM_SINGLE_COL_SEP_RE.test(line);
}

/** Concise plain-text summary for a Markdown table in compact card previews. */
export function summarizeMarkdownTable(
  headers: readonly string[],
  rowCount: number,
  locale: 'zh' | 'en' = 'zh',
): string {
  const cleanHeaders = headers
    .map(cell => stripInlineMarkdown(cell))
    .filter(Boolean);
  const maxCols = 4;
  const headerPreview = cleanHeaders.length > maxCols
    ? `${cleanHeaders.slice(0, maxCols).join(' / ')} …`
    : cleanHeaders.join(' / ');
  if (locale === 'en') {
    const rowsText = rowCount === 1 ? '1 row' : `${rowCount} rows`;
    if (headerPreview && rowCount > 0) return `Table (${headerPreview}, ${rowsText})`;
    if (headerPreview) return `Table (${headerPreview})`;
    if (rowCount > 0) return `Table (${rowsText})`;
    return 'Table';
  }
  if (headerPreview && rowCount > 0) return `表格（${headerPreview}，共 ${rowCount} 行）`;
  if (headerPreview) return `表格（${headerPreview}）`;
  if (rowCount > 0) return `表格（共 ${rowCount} 行）`;
  return '表格';
}

function replaceMarkdownTablesWithSummaries(value: string, locale: 'zh' | 'en' = 'zh'): string {
  if (!value.includes('|')) return value;
  const lines = value.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const fenceMatch = FENCE_LINE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      out.push(line);
      i += 1;
      continue;
    }

    if (!inFence && line.includes('|') && i + 1 < lines.length && isMarkdownTableSeparatorLine(lines[i + 1])) {
      const headers = splitMarkdownTableRow(line);
      let j = i + 2;
      let rowCount = 0;
      while (j < lines.length) {
        const bodyLine = lines[j];
        if (!bodyLine.trim() || !bodyLine.includes('|') || FENCE_LINE_RE.test(bodyLine)) break;
        if (!isMarkdownTableSeparatorLine(bodyLine)) rowCount += 1;
        j += 1;
      }
      out.push(summarizeMarkdownTable(headers, rowCount, locale));
      i = j;
      continue;
    }

    if (!inFence && isMarkdownTableSeparatorLine(line)) {
      i += 1;
      continue;
    }

    out.push(line);
    i += 1;
  }

  return out.join('\n');
}

function replacePhytoryUiFencesWithSummaries(value: string, locale: 'zh' | 'en' = 'zh'): string {
  if (!value.includes('phytory-ui')) return value;
  const lines = value.split(/\r?\n/);
  const out: string[] = [];
  let skipMarker: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (skipMarker !== null) {
      const closeMatch = FENCE_LINE_RE.exec(line);
      if (closeMatch && closeMatch[1][0] === skipMarker[0] && closeMatch[1].length >= skipMarker.length) {
        skipMarker = null;
      }
      continue;
    }
    const openMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*phytory-ui(?:\s.*)?$/i.exec(line);
    if (openMatch) {
      skipMarker = openMatch[1];
      out.push(locale === 'en' ? 'Generative exploration block' : '生成式探索块');
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

export function stripMarkdown(value: string, locale: 'zh' | 'en' = 'zh'): string {
  return replaceMarkdownTablesWithSummaries(replacePhytoryUiFencesWithSummaries(value, locale), locale)
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\r\n]*$/gm, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    // Keep signs, comparisons and identifier underscores as data. Only
    // unwrap paired emphasis at word boundaries, never arbitrary punctuation.
    .replace(/(?<![\p{L}\p{N}_])(\*{1,2}|~~)(?=\S)([^\n]*?\S)\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isContentKind(kind: StepKind): boolean {
  return kind === 'note' || kind === 'file' || kind === 'link';
}

/**
 * True when a Thought Node has reached a completed terminal result and MUST remain
 * immutable (any retry/edit-retry routes through Comparative Replay `replayOf` instead
 * of mutating the node in place). Incomplete `error`, `cancelled`, `draft`, `running`,
 * or `waiting` nodes return `false` so failed/stopped recovery continues to work in place.
 */
export function isCompletedThoughtNode(node: Pick<WorkbenchNode, 'data'> | undefined): boolean {
  if (!node || node.data.kind !== 'thought') return false;
  if (node.data.workItemProjection || node.data.canvasResearchView !== undefined) return false;
  const turnState = node.data.dshTurnState;
  if (turnState === 'completed') return true;
  if (
    turnState === 'error'
    || turnState === 'cancelled'
    || turnState === 'draft'
    || turnState === 'running'
    || turnState === 'waiting'
  ) {
    return false;
  }
  if (
    node.data.canvasExecution?.endReason === 'cancelled'
    || node.data.canvasExecution?.endReason === 'error'
    || node.data.canvasExecution?.taskStatus?.status === 'cancelled'
    || node.data.researchDelivery === 'failed'
  ) {
    return false;
  }
  if (node.data.record) return true;
  if (node.data.canvasAnswer && node.data.canvasAnswerLive !== true) return true;
  if (node.data.response.trim() !== '') return true;
  if (node.data.summary.trim() !== '' && node.data.researchPending !== true) return true;
  return false;
}

export function isStructuralEdge(edge: WorkbenchEdge): boolean {
  return edge.data.isCrossLink !== true
    && edge.data.isWatch !== true
    && edge.data.edgeRole !== 'dependency'
    && edge.data.edgeRole !== 'provenance';
}

export function edgeKind(edge: WorkbenchEdge): 'structural' | 'reference' | 'watch' | 'dependency' | 'provenance' {
  if (edge.data.edgeRole === 'dependency') return 'dependency';
  if (edge.data.edgeRole === 'provenance') return 'provenance';
  if (edge.data.isWatch === true) return 'watch';
  return edge.data.isCrossLink === true ? 'reference' : 'structural';
}

export function isContextEdge(edge: Pick<WorkbenchEdge, 'data'>): boolean {
  return edge.data?.isWatch !== true
    && edge.data?.isEvidenceLineage !== true
    && edge.data?.isRelationOverlay !== true
    && edge.data?.edgeRole !== 'dependency'
    && edge.data?.edgeRole !== 'provenance';
}

/**
 * Resolve effective dual-track context passing mode for a Thought Edge (ADR-0012):
 * - Non-context edges (watch, dependency, provenance, evidence lineage, relation overlay) -> `null`
 * - Content / excerpt sources (`file`, `note`, `link`, `researchExcerpt`) -> always `'output-citation'`
 * - Explicit `edge.data.contextPassMode` -> honored verbatim
 * - Backward-compatible inference for legacy graphs lacking `contextPassMode`:
 *   - `isCrossLink`, `isUsedReference`, or `usedRefKind` -> `'output-citation'`
 *   - Unsent target draft: primary carry parent follows `draft.contextPassMode ?? 'session-carry'`,
 *     extra attached sources and peer fan-in edges infer `'output-citation'`
 *   - Multi-parent legacy structural fan-in (>1 incoming structural thought edges) -> `'output-citation'`
 *   - Single-parent thought structural edge -> `'session-carry'`
 */
export function resolveEdgeContextPassMode(
  edge: Pick<WorkbenchEdge, 'source' | 'target' | 'data'>,
  nodes: readonly Pick<WorkbenchNode, 'id' | 'data'>[],
  edges?: readonly Pick<WorkbenchEdge, 'source' | 'target' | 'data'>[],
): ContextPassMode | null {
  if (!isContextEdge(edge)) return null;
  const sourceNode = nodes.find(node => node.id === edge.source);
  if (sourceNode && (isContentKind(sourceNode.data.kind) || Boolean(sourceNode.data.researchExcerpt))) {
    return 'output-citation';
  }
  if (edge.data.contextPassMode === 'session-carry' || edge.data.contextPassMode === 'output-citation') {
    return edge.data.contextPassMode;
  }
  if (edge.data.isCrossLink === true || edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind)) {
    return 'output-citation';
  }
  const targetNode = nodes.find(node => node.id === edge.target);
  const draft = targetNode?.data.questionDraft;
  if (draft && !targetNode?.data.canvasExecution && !targetNode?.data.researchDelivery) {
    const isPeerFanIn = draft.intent === 'fan-in' && !draft.branchParentNodeId;
    if (isPeerFanIn) return 'output-citation';
    const primaryParentId = draft.branchParentNodeId ?? (draft.sourceNodeIds.length === 1 ? draft.sourceNodeIds[0] : undefined);
    if (primaryParentId && edge.source === primaryParentId) {
      return draft.contextPassMode ?? 'session-carry';
    }
    return 'output-citation';
  }
  if (edges) {
    const incomingThoughtStructural = edges.filter(candidate => {
      if (candidate.target !== edge.target || !isContextEdge(candidate)) return false;
      if (candidate.data.isCrossLink === true || candidate.data.isUsedReference === true || Boolean(candidate.data.usedRefKind)) {
        return false;
      }
      if (candidate.data.contextPassMode === 'output-citation') return false;
      const src = nodes.find(node => node.id === candidate.source);
      if (src && (isContentKind(src.data.kind) || Boolean(src.data.researchExcerpt))) return false;
      return true;
    });
    if (incomingThoughtStructural.length > 1) return 'output-citation';
  }
  return 'session-carry';
}

export interface ProjectMeta {
  id: string;
  name?: string;
  archived: boolean;
  updatedAt: number;
  titleSource?: TitleSource;
  titleLocked?: boolean;
  titleAutoState?: CanvasTitleAutoState;
}

export function projectListFromMeta(value: unknown): ProjectMeta[] {
  const decoded = decode(value);
  const record = asRecord(decoded);
  const list = arrayOf(record?.projects);
  return list
    .map(asRecord)
    .filter((entry): entry is RawRecord => entry !== null)
    .filter((entry) => typeof entry.id === 'string' && entry.id !== '')
    .map((entry) => {
      const name = text(entry.name);
      const titleSource = titleSourceOf(entry.titleSource);
      const titleLocked = typeof entry.titleLocked === 'boolean' ? entry.titleLocked : undefined;
      const titleAutoState = sanitizeCanvasTitleAutoState(entry.titleAutoState);
      return {
        id: entry.id as string,
        ...(name === null ? {} : { name }),
        archived: entry.archived === true,
        updatedAt: finite(entry.updatedAt) ?? 0,
        ...(titleSource === undefined ? {} : { titleSource }),
        ...(titleLocked === undefined ? {} : { titleLocked }),
        ...(titleAutoState === undefined ? {} : { titleAutoState }),
      };
    });
}

export function lastProjectFromMeta(value: unknown): ActiveProject | null {
  const projects = projectListFromMeta(value).filter((entry) => !entry.archived);
  if (projects.length === 0) return null;
  const decoded = decode(value);
  const record = asRecord(decoded);
  const activeId = text(record?.activeId);
  const active = activeId === null ? undefined : projects.find((entry) => entry.id === activeId);
  const chosen = active ?? [...projects].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return { id: chosen.id, ...(chosen.name === undefined ? {} : { name: chosen.name }) };
}

function defaultNodeData(kind: StepKind): RawRecord {
  const base: RawRecord = {
    question: '',
    response: '',
    responses: [],
    responseIndex: 0,
    isCollapsed: false,
    isEditing: false,
    isEditingResponse: false,
    isLoading: false,
    tokenCount: 0,
    highlights: [],
    highlightMode: 'off',
    roleMode: 'inherit',
    attachments: [],
    excludedAttachmentIds: [],
    includedAttachmentIds: [],
    isRoot: false,
    isBranch: false,
  };
  if (kind !== 'thought') base.stepKind = kind;
  if (kind === 'frame') {
    base.frameColor = 'gray';
    base.frameCarry = false;
  }
  return base;
}

const MAX_PERSISTED_SAMPLE_ROWS = 5;

function sanitizeTableProfileForPersistence(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const profile = raw as Record<string, unknown>;
  if (!Array.isArray(profile.rows) || profile.rows.length <= MAX_PERSISTED_SAMPLE_ROWS) return raw;
  return {
    ...profile,
    rows: profile.rows.slice(0, MAX_PERSISTED_SAMPLE_ROWS),
  };
}

/**
 * ADR-0011: Canvas graph JSON must never persist full file body text or full table rows.
 * Only lightweight structural skeletons (title, size, outline, line/page/slide counts,
 * encoding, headers, and at most 5 sample rows) are serialized.
 */
function sanitizeMaterialPreviewForPersistence(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const src = raw as Record<string, unknown>;
  const next: Record<string, unknown> = { ...src };
  if ('text' in next) delete next.text;
  if (next.table && typeof next.table === 'object' && !Array.isArray(next.table)) {
    const tbl = next.table as Record<string, unknown>;
    if (Array.isArray(tbl.rows) && tbl.rows.length > MAX_PERSISTED_SAMPLE_ROWS) {
      next.table = { ...tbl, rows: tbl.rows.slice(0, MAX_PERSISTED_SAMPLE_ROWS), truncated: true };
    }
  }
  if (next.profile) next.profile = sanitizeTableProfileForPersistence(next.profile);
  if (Array.isArray(next.sheets)) {
    next.sheets = next.sheets.map(sanitizeTableProfileForPersistence);
  }
  return next;
}

function sanitizeEntriesForPersistence(entries: NonNullable<WorkbenchNodeData['entries']>): NonNullable<WorkbenchNodeData['entries']> {
  return entries.map((entry) => {
    const hasBigProfile = Boolean(entry.profile && typeof entry.profile === 'object' && Array.isArray((entry.profile as { rows?: unknown }).rows) && ((entry.profile as { rows: unknown[] }).rows.length > MAX_PERSISTED_SAMPLE_ROWS));
    const hasBigSheets = Array.isArray(entry.sheets) && entry.sheets.some((s) => Boolean(s && typeof s === 'object' && Array.isArray((s as { rows?: unknown }).rows) && ((s as { rows: unknown[] }).rows.length > MAX_PERSISTED_SAMPLE_ROWS)));
    if (!hasBigProfile && !hasBigSheets) return entry;
    return {
      ...entry,
      ...(entry.profile ? { profile: sanitizeTableProfileForPersistence(entry.profile) } : {}),
      ...(Array.isArray(entry.sheets) ? { sheets: entry.sheets.map(sanitizeTableProfileForPersistence) } : {}),
    };
  });
}

function encodeNode(node: WorkbenchNode, raw: RawRecord | undefined): RawRecord {
  // ADR-0003 view separation: projected work-item nodes and spatial region frames
  // persist ONLY coordinates, dimensions, collapse state, and immutable foreign keys.
  // Markdown truth (title, body, state, blocked_by, claimed_by, extensions) never enters IndexedDB.
  if (node.data.workItemId || node.data.workItemProjection) {
    const workItemId = node.data.workItemId ?? node.data.workItemProjection?.item.id;
    return {
      id: node.id,
      position: { x: node.position.x, y: node.position.y },
      ...(node.width === undefined ? {} : { width: node.width }),
      ...(node.height === undefined ? {} : { height: node.height }),
      selected: false,
      data: {
        stepKind: 'thought',
        question: '',
        response: '',
        isCollapsed: node.data.isCollapsed,
        archived: node.data.archived,
        ...(workItemId ? { workItemId } : {}),
      },
    };
  }
  if (node.data.phytoryRegionId || node.data.phytoryRegion) {
    const phytoryRegionId = node.data.phytoryRegionId ?? node.data.phytoryRegion?.regionId;
    return {
      id: node.id,
      position: { x: node.position.x, y: node.position.y },
      ...(node.width === undefined ? {} : { width: node.width }),
      ...(node.height === undefined ? {} : { height: node.height }),
      selected: false,
      data: {
        stepKind: 'frame',
        question: '',
        frameColor: node.data.frameColor,
        frameCarry: node.data.frameCarry,
        isCollapsed: node.data.isCollapsed,
        archived: node.data.archived,
        ...(phytoryRegionId ? { phytoryRegionId } : {}),
      },
    };
  }
  if (node.data.phytoryPinnedArtifactPath || node.data.phytoryPinnedArtifact) {
    const artifactPath = node.data.phytoryPinnedArtifactPath ?? node.data.phytoryPinnedArtifact?.relativePath;
    return {
      id: node.id,
      position: { x: node.position.x, y: node.position.y },
      ...(node.width === undefined ? {} : { width: node.width }),
      ...(node.height === undefined ? {} : { height: node.height }),
      selected: false,
      data: {
        stepKind: 'file',
        question: '',
        isCollapsed: node.data.isCollapsed,
        archived: node.data.archived,
        ...(artifactPath ? { phytoryPinnedArtifactPath: artifactPath } : {}),
      },
    };
  }
  const rawData = asRecord(raw?.data) ?? defaultNodeData(node.data.kind);
  const data: RawRecord = { ...rawData };
  data.isCollapsed = node.data.isCollapsed;
  data.archived = node.data.archived;
  if (node.data.kind === 'frame') {
    data.stepKind = 'frame';
    data.frameColor = node.data.frameColor;
    data.frameCarry = node.data.frameCarry;
    data.question = node.data.question;
  } else if (node.data.kind === 'note') {
    data.stepKind = 'note';
    data.question = node.data.question;
  } else if (node.data.kind === 'human' || node.data.kind === 'prompt') {
    data.stepKind = node.data.kind;
    data.question = node.data.question;
    data.instruction = node.data.instruction;
  } else if (raw === undefined) {
    // A new thought node has no stored record to preserve; write the fields
    // the canvas needs to show a real request (not an empty placeholder).
    data.question = node.data.question;
    data.response = node.data.response;
    data.responses = node.data.response === '' ? [] : [node.data.response];
    data.summaries = node.data.summary === '' ? [] : [node.data.summary];
    data.summary = node.data.summary;
    data.createdAt = node.data.createdAt;
    data.isRoot = node.data.isRoot;
    data.isBranch = node.data.isBranch;
    if (node.data.researchPending === true) data.researchPending = true;
    if (node.data.researchDelivery !== undefined) data.researchDelivery = node.data.researchDelivery;
    if (node.data.researchSessionId !== undefined) data.researchSessionId = node.data.researchSessionId;
    if (node.data.replayOf !== undefined) data.replayOf = node.data.replayOf;
    if (node.data.importSessionId !== undefined) data.importSessionId = node.data.importSessionId;
    if (node.data.importTurnIndex !== undefined) data.importTurnIndex = node.data.importTurnIndex;
    if (node.data.importTurn !== undefined) data.importTurn = node.data.importTurn;
    if (node.data.hypothesisId !== undefined) data.hypothesisId = node.data.hypothesisId;
    if (node.data.answeredByNodeId !== undefined) data.answeredByNodeId = node.data.answeredByNodeId;
  }
  // A duplicated legacy note may still carry the staging-only `kind` marker.
  if (node.data.questionDraft !== undefined) {
    data.questionDraft = node.data.questionDraft;
    data.question = node.data.question;
    data.researchPending = node.data.researchPending === true;
    data.isRoot = node.data.isRoot;
    data.isBranch = node.data.isBranch;
    data.modifiedAt = node.data.modifiedAt;
  } else if (node.data.dshTurnState && node.data.dshTurnState !== 'draft') {
    delete data.questionDraft;
    if (node.data.researchPending !== true && rawData.researchPending === true) data.researchPending = false;
    if (node.data.researchDelivery === undefined && rawData.researchDelivery !== undefined) data.researchDelivery = null;
    data.question = node.data.question;
    data.modifiedAt = node.data.modifiedAt;
    if (evidenceRecordOf(rawData) === null) {
      data.response = node.data.response;
      data.responses = node.data.response === '' ? [] : [node.data.response];
      data.responseIndex = 0;
      data.summary = node.data.summary;
      data.summaries = node.data.summary === '' ? [] : [node.data.summary];
    }
  }
  if (node.data.canvasExecution !== undefined) data.canvasExecution = node.data.canvasExecution;
  if (node.data.researchCanvasExample !== undefined) data.researchCanvasExample = node.data.researchCanvasExample;
  if (node.data.researchCanvasFollowUp !== undefined) data.researchCanvasFollowUp = node.data.researchCanvasFollowUp;
  // Only the explicit offline example owns these mutable playback fields.
  if ((node.data.researchCanvasExample as { fixture?: boolean; completed?: boolean } | undefined)?.fixture === true
    && (node.data.researchCanvasExample as { completed?: boolean }).completed === true && !node.data.canvasExecution) {
    data.response = node.data.response;
    data.responses = [node.data.response];
    data.responseIndex = 0;
    data.evidence = node.data.evidence;
  }
  if (node.data.researchExcerpt !== undefined) data.researchExcerpt = node.data.researchExcerpt;
  if (node.data.researchFile !== undefined) data.researchFile = node.data.researchFile;
  if (node.data.materialPreview !== undefined) {
    data.materialPreview = node.data.kind === 'file'
      ? sanitizeMaterialPreviewForPersistence(node.data.materialPreview)
      : node.data.materialPreview;
  }
  if (node.data.sourceOrigin !== undefined) data.sourceOrigin = node.data.sourceOrigin;
  else delete data.sourceOrigin;
  if (node.data.workspacePath !== undefined) data.workspacePath = node.data.workspacePath;
  else delete data.workspacePath;
  if (node.data.workspacePathStatus !== undefined) data.workspacePathStatus = node.data.workspacePathStatus;
  else delete data.workspacePathStatus;
  if (node.data.workspacePathCandidates !== undefined) data.workspacePathCandidates = node.data.workspacePathCandidates;
  else delete data.workspacePathCandidates;
  if (node.data.fileVersion !== undefined) data.fileVersion = node.data.fileVersion;
  else delete data.fileVersion;
  if (node.data.encoding !== undefined) data.encoding = node.data.encoding;
  else delete data.encoding;
  if (node.data.companionCachePath !== undefined) data.companionCachePath = node.data.companionCachePath;
  else delete data.companionCachePath;
  if (node.data.structuralRange !== undefined) data.structuralRange = node.data.structuralRange;
  else delete data.structuralRange;
  if (node.data.outline !== undefined) data.outline = node.data.outline;
  else delete data.outline;
  if (node.data.lineCount !== undefined) data.lineCount = node.data.lineCount;
  else delete data.lineCount;
  if (node.data.pageCount !== undefined) data.pageCount = node.data.pageCount;
  else delete data.pageCount;
  if (node.data.slideCount !== undefined) data.slideCount = node.data.slideCount;
  else delete data.slideCount;
  if (node.data.staleColumns !== undefined) data.staleColumns = node.data.staleColumns;
  else delete data.staleColumns;
  if (node.data.entries !== undefined) data.entries = sanitizeEntriesForPersistence(node.data.entries);
  else delete data.entries;
  if (node.data.reader !== undefined) data.reader = node.data.reader;
  else delete data.reader;
  if (node.data.columnSelections !== undefined) data.columnSelections = node.data.columnSelections;
  else delete data.columnSelections;
  if (node.data.dbSelections !== undefined) data.dbSelections = node.data.dbSelections;
  else delete data.dbSelections;
  if (node.data.noteVersion !== undefined) data.noteVersion = node.data.noteVersion;
  if (node.data.noteHistory !== undefined) data.noteHistory = node.data.noteHistory;
  if (node.data.draftSkill !== undefined) data.draftSkill = node.data.draftSkill;
  else delete data.draftSkill;
  if (node.data.dshPreset !== undefined) data.dshPreset = node.data.dshPreset;
  else delete data.dshPreset;
  if (node.data.dshModel !== undefined) data.dshModel = node.data.dshModel;
  else delete data.dshModel;
  if (typeof node.data.dshReasoningEffort === 'string' && node.data.dshReasoningEffort.trim() !== '') {
    data.dshReasoningEffort = node.data.dshReasoningEffort.trim();
  } else {
    delete data.dshReasoningEffort;
  }
  if (node.data.dshSessionId !== undefined) data.dshSessionId = node.data.dshSessionId;
  else delete data.dshSessionId;
  if (node.data.dshTurnSeq !== undefined) data.dshTurnSeq = node.data.dshTurnSeq;
  else delete data.dshTurnSeq;
  if (node.data.dshTurnState !== undefined) data.dshTurnState = node.data.dshTurnState;
  else delete data.dshTurnState;
  if (node.data.dshTurnError !== undefined) data.dshTurnError = node.data.dshTurnError;
  else delete data.dshTurnError;
  if (Array.isArray(node.data.analysisCharts)) data.analysisCharts = node.data.analysisCharts;
  else delete data.analysisCharts;
  if (typeof node.data.chartProjectionTurnSeq === 'number' && Number.isFinite(node.data.chartProjectionTurnSeq)) {
    data.chartProjectionTurnSeq = node.data.chartProjectionTurnSeq;
  } else {
    delete data.chartProjectionTurnSeq;
  }
  if (Array.isArray(node.data.literatureAudits)) data.literatureAudits = node.data.literatureAudits;
  else delete data.literatureAudits;
  if (node.data.literatureAuditState !== undefined) data.literatureAuditState = node.data.literatureAuditState;
  else delete data.literatureAuditState;
  if (Array.isArray(node.data.paperReviews)) data.paperReviews = node.data.paperReviews;
  else delete data.paperReviews;
  if (node.data.paperReviewState !== undefined) data.paperReviewState = node.data.paperReviewState;
  else delete data.paperReviewState;
  if (node.data.revisionInvarianceCheck !== undefined) data.revisionInvarianceCheck = node.data.revisionInvarianceCheck;
  else delete data.revisionInvarianceCheck;
  if (typeof node.data.forceFork === 'boolean') data.forceFork = node.data.forceFork;
  else delete data.forceFork;
  if (node.data.revisionBaseline !== undefined) data.revisionBaseline = node.data.revisionBaseline;
  else delete data.revisionBaseline;
  if (Array.isArray(node.data.academicArtifacts) && node.data.academicArtifacts.length > 0) {
    data.academicArtifacts = node.data.academicArtifacts;
  } else {
    delete data.academicArtifacts;
  }
  if (node.data.kind === 'file' && node.data.attachmentNames.length > 0 && (!Array.isArray(data.attachments) || data.attachments.length === 0)) {
    data.attachments = node.data.attachmentNames.map(name => ({ name }));
  }
  if (typeof node.data.replayOf === 'string' && node.data.replayOf.trim() !== '') {
    data.replayOf = node.data.replayOf.trim();
  } else {
    delete data.replayOf;
  }
  const rejectedExploration = rejectedExplorationOf(node.data.rejectedExploration);
  if (rejectedExploration) {
    data.rejectedExploration = rejectedExploration;
  } else {
    delete data.rejectedExploration;
  }
  const encodedDisplayTitle = text(node.data.displayTitle);
  if (encodedDisplayTitle !== null) {
    data.displayTitle = encodedDisplayTitle;
  } else {
    delete data.displayTitle;
  }
  const encodedTitleSource = titleSourceOf(node.data.titleSource);
  if (encodedTitleSource !== undefined) {
    data.titleSource = encodedTitleSource;
  } else {
    delete data.titleSource;
  }
  if (typeof node.data.titleLocked === 'boolean') {
    data.titleLocked = node.data.titleLocked;
  } else {
    delete data.titleLocked;
  }
  const encodedCardInteractiveView = isCardInteractiveViewAllowedForNode(node.data)
    ? normalizeCardInteractiveViewRecord(node.data.cardInteractiveView)
    : undefined;
  if (encodedCardInteractiveView !== undefined) {
    data.cardInteractiveView = encodedCardInteractiveView;
  } else {
    delete data.cardInteractiveView;
  }
  if (node.data.researchSendSnapshot !== undefined) data.researchSendSnapshot = node.data.researchSendSnapshot;
  const sanitizedTurnProvenance = sanitizeTurnProvenanceSnapshot(node.data.turnProvenance);
  if (sanitizedTurnProvenance !== undefined) data.turnProvenance = sanitizedTurnProvenance;
  else delete data.turnProvenance;
  const sanitizedToolReadReceipt = sanitizeToolReadReceipt(node.data.toolReadReceipt);
  if (sanitizedToolReadReceipt !== undefined) data.toolReadReceipt = sanitizedToolReadReceipt;
  else delete data.toolReadReceipt;
  const sanitizedDynamicSkillMount = sanitizeDynamicSkillMountRecord(node.data.dynamicSkillMount);
  if (sanitizedDynamicSkillMount !== undefined) data.dynamicSkillMount = sanitizedDynamicSkillMount;
  else delete data.dynamicSkillMount;
  const sanitizedReplayContext = sanitizeCanvasReplayContext(node.data.replayContext);
  if (sanitizedReplayContext !== undefined) data.replayContext = sanitizedReplayContext;
  else delete data.replayContext;
  if (node.data.sessionCopyRemoved !== undefined) data.sessionCopyRemoved = node.data.sessionCopyRemoved;
  if (node.data.answeredByNodeId !== undefined) data.answeredByNodeId = node.data.answeredByNodeId;
  if (node.data.researchArtifactIds !== undefined) data.researchArtifactIds = node.data.researchArtifactIds;
  if (node.data.canvasResearchView !== undefined) data.canvasResearchView = node.data.canvasResearchView;
  if (node.data.canvasResearchViewIds !== undefined) data.canvasResearchViewIds = node.data.canvasResearchViewIds;
  if (node.data.canvasPublicPredictions !== undefined) data.canvasPublicPredictions = node.data.canvasPublicPredictions;
  if (node.data.researchArtifact !== undefined && rawData.researchArtifact === undefined) data.researchArtifact = node.data.researchArtifact;
  if (node.data.importIdentity !== undefined && importIdentityOf(rawData.importIdentity) === undefined) {
    data.importIdentity = node.data.importIdentity;
  }
  if (node.data.canvasAnswer !== undefined || node.data.importIdentity !== undefined || node.data.researchArtifact !== undefined) {
    // Admission identity and accepted evidence are immutable. A raw/failed
    // observation can acquire its first accepted record on a later read.
    if (node.data.canvasAnswer !== undefined && canvasAnswerOf(rawData.canvasAnswer) === undefined) data.canvasAnswer = node.data.canvasAnswer;
    if (node.data.canvasAnswer !== undefined) {
      data.canvasAnswerLive = node.data.canvasAnswerLive === true;
      if (rawData.canvasAnswerLive === true && evidenceRecordOf(rawData) !== null) {
        data.response = node.data.response;
        data.responses = node.data.response === '' ? [] : [node.data.response];
        data.responseIndex = 0;
      }
    }
    if (evidenceRecordOf(rawData) === null) {
      data.response = node.data.response;
      data.responses = node.data.response === '' ? [] : [node.data.response];
      data.responseIndex = 0;
      data.summary = node.data.summary;
      data.summaries = node.data.summary === '' ? [] : [node.data.summary];
      data.evidence = node.data.record ?? null;
      data.validation = node.data.validationRecord ?? null;
      data.evidenceSummary = node.data.evidenceSummary;
    }
    data.importSource = true;
    data.importSessionId = node.data.importSessionId;
    data.importTurnIndex = node.data.importTurnIndex;
    if (node.data.importTurn !== undefined) data.importTurn = node.data.importTurn;
  }
  if (typeof data.kind === 'string') data.kind = node.data.kind;
  return {
    ...(raw ?? {}),
    id: node.id,
    position: { x: node.position.x, y: node.position.y },
    ...(node.width === undefined ? {} : { width: node.width }),
    ...(node.height === undefined ? {} : { height: node.height }),
    selected: false,
    data,
  };
}

function encodeEdge(edge: WorkbenchEdge, raw: RawRecord | undefined): RawRecord {
  const data: RawRecord = {
    ...(asRecord(raw?.data) ?? {}),
    ...(edge.data.isCrossLink === true ? { isCrossLink: true } : {}),
    ...(edge.data.isWatch === true ? { isWatch: true } : {}),
    ...(edge.data.isBranchFromSelection === true ? { isBranchFromSelection: true } : {}),
    ...(edge.data.contextOrder === undefined ? {} : { contextOrder: edge.data.contextOrder }),
    ...(edge.data.contextDepth === undefined ? {} : { contextDepth: edge.data.contextDepth }),
    ...(edge.data.createdAt === undefined ? {} : { createdAt: edge.data.createdAt }),
    ...(edge.data.isEvidenceLineage === true ? { isEvidenceLineage: true } : {}),
    ...(edge.data.supersedesNodeId === undefined ? {} : { supersedesNodeId: edge.data.supersedesNodeId }),
    ...(edge.data.usedRefKind === undefined ? {} : { usedRefKind: edge.data.usedRefKind }),
    ...(edge.data.isUsedReference === true ? { isUsedReference: true } : {}),
    ...(edge.data.edgeRole === undefined ? {} : { edgeRole: edge.data.edgeRole }),
  };
  if (edge.data.contextPassMode === 'session-carry' || edge.data.contextPassMode === 'output-citation') {
    data.contextPassMode = edge.data.contextPassMode;
  } else {
    delete data.contextPassMode;
  }
  return {
    ...(raw ?? {}),
    id: edge.id,
    source: edge.source,
    target: edge.target,
    ...(raw === undefined ? { type: 'smoothstep' } : {}),
    data,
  };
}

/**
 * Rebuild the stored envelope with only the fields the workbench owns
 * changed. Returns a new object; the decoded raw records are never mutated.
 */
export function encodeGraph(graph: Pick<WorkbenchGraph, 'nodes' | 'edges'>, decoded: DecodedGraph): RawRecord {
  const envelope: RawRecord = { ...decoded.envelope };
  const graphRecord: RawRecord = { ...decoded.graphRecord };
  // Parse-error cards and derived dependency edges come exclusively from disk truth
  // and are never persisted into the canvas project snapshot.
  const persistableNodes = graph.nodes.filter((node) => node.data.workItemParseError === undefined);
  const persistableEdges = graph.edges.filter((edge) => edge.data.edgeRole !== 'dependency');
  graphRecord.nodes = persistableNodes.map((node) => encodeNode(node, decoded.rawNodes.get(node.id)));
  graphRecord.edges = persistableEdges.map((edge) => encodeEdge(edge, decoded.rawEdges.get(edge.id)));
  if (asRecord(envelope.state) !== null) envelope.state = graphRecord;
  else Object.assign(envelope, graphRecord);
  return envelope;
}

/** Staging records use the workbench's own display shape; decodeGraph reads
 *  them through the same tolerant node parser. */
export function encodeStagingGraph(graph: WorkbenchGraph): RawRecord {
  return {
    version: 1,
    source: 'corpus',
    corpusId: graph.corpusId ?? 'parity',
    updatedAt: Date.now(),
    state: {
      nodes: graph.nodes,
      edges: graph.edges,
    },
  };
}

export function stagingSource(value: unknown): { corpusId?: string } | null {
  const record = asRecord(decode(value));
  if (record === null) return null;
  const corpusId = text(record.corpusId) ?? undefined;
  return { ...(corpusId === undefined ? {} : { corpusId }) };
}

/** Read the local corpus override (a test/dev hook, never a product menu). */
export function corpusOverride(): string | null {
  try {
    return text(window.localStorage.getItem(CORPUS_FLAG_KEY));
  } catch {
    return null;
  }
}
