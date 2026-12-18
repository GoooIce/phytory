/**
 * Shared types, constants, and core slice factories for Session Mode's
 * Workspace Report Stage (ADR-0016).
 */
import type { ConfinedAssetBases } from '../../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import type {
  CanvasReplayContext,
  FocusedEntityRef,
  ReportCardSpan,
  ReportFilterDef,
  ReportFilterValue,
  ReportStageCard,
  StageContextChipPayload,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type {
  EvaluatedAnalysisIndex,
  GenerativeArtifactInspection,
  HydratedStageViewDef,
  VariableDictionarySlice,
  VariableDictionarySummary,
  WorkspaceGenerativeArtifactInspectRequest,
  WorkspaceGenerativeArtifactInspectResult,
  WorkspaceGenerativeArtifactRollbackRequest,
  WorkspaceGenerativeArtifactRollbackResult,
  WorkspaceGenerativeArtifactsListRequest,
  WorkspaceGenerativeArtifactsListResult,
  WorkspaceReportsListResult,
} from '../workspace-reports-client.ts';

export type StageCategory = 'overview' | 'views' | 'artifacts';

export interface SelectedVariableRef {
  name: string;
  label: string;
  group?: string;
  missingCodes?: Array<string | number>;
}

export type StageRefreshChange =
  | { kind: 'shared_filter'; keys: string[] }
  | { kind: 'semantic_missing' }
  | { kind: 'focus_entity'; key: string | null }
  | {
      kind: 'reset';
      keys: string[];
      includeSemanticMissing: boolean;
      includeFocusEntity: boolean;
      focusEntityKey?: string | null;
    };

export interface CitedReportChip {
  reportId: string;
  /** Structured Exploration Stage generative view identifier (`viewId`) for pre-turn routing. */
  viewId?: string;
  /** Generative surface kind (`phytory_ui` or `artifact`) when citing an Exploration Stage view. */
  surface?: 'phytory_ui' | 'artifact';
  title: string;
  badge?: string;
  filterSummary?: string;
  selectedRowSummary?: string;
  snapshotSummary?: string;
  citedAt: number;
}

export interface StageActionLogEntry {
  id: string;
  action: string;
  reportId?: string;
  applied: boolean;
  summary: string;
  fallbackNotice?: string;
  turnIndex?: number;
  seq?: number;
  at: number;
  params?: Record<string, unknown>;
}

export interface StageFallbackNotice {
  id: string;
  message: string;
  action?: string;
  panelId?: string;
  dedupeKey?: string;
  count?: number;
  at: number;
}

export type ViewReplayStatus = 'exact' | 'index_changed' | 'degraded';

export interface StageViewReplayBanner {
  id: string;
  status: 'index_changed' | 'degraded';
  sourceNodeId: string;
  sourceNodeTitle?: string;
  snapshotIndexFingerprint?: string;
  currentIndexFingerprint?: string | null;
  indexChanged: boolean;
  missingStageViewId?: string;
  missingReportId?: string;
  droppedSharedFilterKeys: string[];
  droppedCardFilterKeys: string[];
  invalidFilterReasons: string[];
  restoredSummary: string[];
  appliedAt: number;
}

export interface ApplyCanvasViewReplayOptions {
  sourceNodeId: string;
  sourceNodeTitle?: string;
  refresh?: boolean;
  /** Re-verify live Analysis Index fingerprint via `forceRefresh: true` `/list` even when `loadedOnce` is already true. */
  probeLiveIndex?: boolean;
}

export interface ApplyCanvasViewReplayResult {
  status: ViewReplayStatus;
  banner: StageViewReplayBanner | null;
  restoredStageViewId: string | null;
  restoredCategory: StageCategory;
  restoredReportId: string | null;
  restoredSharedFilters: Record<string, ReportFilterValue>;
  restoredCardFilters: Record<string, ReportFilterValue>;
}

export interface ApplyStageActionOptions {
  sessionId?: string | null;
  turnIndex?: number;
  seq?: number;
  eventId?: string;
  autoRefresh?: boolean;
  /** When true (background turn targeting an off-screen workspace slice), apply view/filter state immediately but defer query execution until the slice becomes visible (Q9=A). */
  deferQueries?: boolean;
  focusEmitted?: boolean;
  pinEmitted?: boolean;
}

export interface ApplyStageActionResult {
  applied: boolean;
  duplicate?: boolean;
  action?: string;
  reportId?: string;
  needsQueryRefresh?: boolean;
  filters?: Record<string, ReportFilterValue>;
  fallbackNotice?: string;
  logEntry: StageActionLogEntry;
}

export interface ComposerPrefillDraft {
  id: string;
  text: string;
  panelId?: string;
  createdAt: number;
}

export interface SynthesizedStageContext {
  payload: StageContextChipPayload;
  visibleCardIds: string[];
  activeViewLabel: string;
  sharedFilterSummary: string;
  missingModeLabel: string;
  focusedEntityLabel: string | null;
  selectedVariableLabel: string | null;
  prefix: string;
  byteLength: number;
}

export interface ExtractedSessionStageEvent {
  id: string;
  kind: 'stage_action' | 'analysis_chart';
  action?: string;
  sessionId?: string | null;
  turnIndex: number;
  seq: number;
  toolName: string;
  rawAction: Record<string, unknown>;
  summary: string;
  reportId?: string;
  stageViewId?: string;
  focusedEntity?: FocusedEntityRef | null;
}

export interface VariableDictionaryQueryOptions {
  dictQuery?: string;
  dictGroup?: string;
  dictOffset?: number;
  dictLimit?: number;
  append?: boolean;
}

export interface ParsedStageContextHeader {
  view?: string;
  sharedFilters?: string;
  missingMode?: string;
  focusedEntity?: string;
  selectedVariable?: string;
  activeReport?: string;
  visibleCards?: string;
  indexFingerprint?: string;
  summaryLine: string;
  rawLines: string[];
}

export interface ParsedUserPromptParts {
  stageContext: ParsedStageContextHeader | null;
  citedCount: number;
  citedTitles: string[];
  body: string;
}

export interface IsolatedPanelInitPayload {
  reportId: string;
  filters: Record<string, unknown>;
  sharedFilters: Record<string, unknown>;
  focusedEntity: FocusedEntityRef | null;
  excludeSemanticMissing: boolean | undefined;
  readOnly: true;
  focused?: true;
  compact?: boolean;
  presentationMode?: boolean;
  workspaceId?: string;
  assetBases?: ConfinedAssetBases;
}

export interface StageViewHistoryEntry {
  viewId: string;
  snapshots: ReportStageCard[];
  currentIndex: number;
  savedFingerprint: string | null;
  saving?: boolean;
  saveError?: string | null;
}

export interface StageViewVersionMeta {
  viewId: string;
  versionNumber: number;
  totalVersions: number;
  canUndo: boolean;
  canRedo: boolean;
  isSaved: boolean;
  hasSavedBefore: boolean;
  saving: boolean;
  saveError: string | null;
}

export interface UpsertGenerativeStageViewInput {
  viewId?: string;
  id?: string;
  title: string;
  subtitle?: string;
  code: string;
  span?: ReportCardSpan;
  badge?: string;
  sessionId?: string | null;
  eventId?: string;
  focus?: boolean;
  pin?: boolean;
  /** When true, projects incremental streaming `phytory-ui` in-place without recording settled history revisions. */
  isStreaming?: boolean;
  /** Owning turn identifier for streaming rollback / cleanup on cancel or settle. */
  streamTurnId?: string;
  /** Settled turn index and UI block ordinal for post-settle Stage Anchor lookup (ADR-0037 #276). */
  turnIndex?: number;
  uiBlockIndex?: number;
}

export interface StageStreamingCardMeta {
  turnId: string;
  kind: 'phytory_ui' | 'artifact';
  viewId: string;
  startedAt: number;
}

export interface StageArtifactSkeletonEntry {
  id: string;
  turnId: string;
  sessionId: string | null;
  artifactId: string | null;
  viewId: string | null;
  title: string;
  mode: 'new' | 'edit';
  startedAt: number;
}

export interface UpsertGenerativeArtifactStageCardInput {
  scopeId?: string | null;
  sessionId?: string | null;
  artifactId: string;
  viewId?: string | null;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  badge?: string | null;
  entry?: string | null;
  revision?: number | null;
  eventId?: string;
  focus?: boolean;
  pin?: boolean;
}

export interface SaveStageArtifactOverride {
  artifactId: string;
  viewId?: string | null;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  badge?: string | null;
  entry?: string | null;
  revision?: number | null;
  hash?: string | null;
  sourceScopeId?: string | null;
}

export interface SaveStageViewResult {
  ok: boolean;
  viewId?: string;
  relativePath?: string | null;
  error?: string;
}

export interface StageActiveTurnRoutingState {
  turnId: string;
  sessionId: string | null;
  modality: 'phytory_ui' | 'artifact';
  targetMode: 'new' | 'edit';
  targetViewId?: string | null;
  targetTitle?: string | null;
  artifactId?: string | null;
  startedAt: number;
}

export interface WorkspaceStageSlice {
  cards: ReportStageCard[];
  loading: boolean;
  loadedOnce: boolean;
  error: string | null;
  warnings: string[];
  category: StageCategory;
  stageViews: HydratedStageViewDef[];
  activeStageViewId: string | null;
  sharedFilterDefs: ReportFilterDef[];
  sharedFilters: Record<string, ReportFilterValue>;
  focusEntityKey: string | null;
  focusedEntity: FocusedEntityRef | null;
  selectedVariable: SelectedVariableRef | null;
  excludeSemanticMissing: boolean;
  excludeSemanticMissingDefault: boolean;
  analysisIndexFingerprint: string | null;
  analysisIndexes: EvaluatedAnalysisIndex[];
  variableDictionary: VariableDictionarySlice | null;
  variableDictionaryLoading: boolean;
  variableDictionaries: VariableDictionarySummary[];
  stageContextEnabled: boolean;
  stageContextDismissedForTurn: boolean;
  composerPrefillDraft: ComposerPrefillDraft | null;
  focusedReportId: string | null;
  pinnedReportIds: string[];
  agentUpdatedSharedFilterKeys: Record<string, boolean>;
  agentUpdatedSemanticMissing: boolean;
  agentUpdatedFocusedEntity: boolean;
  agentUpdatedStageView: boolean;
  selectedRowsByReportId: Record<string, number[]>;
  citedReports: CitedReportChip[];
  actionLog: StageActionLogEntry[];
  fallbackNotices: StageFallbackNotice[];
  appliedEventIds: Record<string, boolean>;
  viewHistoryByViewId: Record<string, StageViewHistoryEntry>;
  viewReplayBanner: StageViewReplayBanner | null;
  /** Transient pre-turn UI routing indicator active while a non-prose stage turn runs (ADR-0037). */
  activeRouting: StageActiveTurnRoutingState | null;
  /** Active streaming stage cards keyed by `card.id` (ADR-0037 Route A incremental projection). */
  streamingCardsById: Record<string, StageStreamingCardMeta>;
  /** Lightweight Route B micro-app skeleton placeholders shown before files settle (ADR-0037). */
  streamingArtifactSkeletons: StageArtifactSkeletonEntry[];
  /** Settled `(sessionScope, turnIndex, uiBlockIndex) -> viewId/cardId` projection map for chat Stage Anchor collapse (ADR-0037 #276). */
  turnProjectedViewIds: Record<string, string>;
  /** True when background turn completions queued a deferred stage metadata reload while off-screen (Q9=A). */
  pendingRefresh: boolean;
  /** True when a non-blocking stage metadata reload was deferred while off-screen. */
  pendingStageReload: boolean;
}

export interface SessionStageStoreState {
  byWorkspace: Record<string, WorkspaceStageSlice>;
  artifactRevisionsByKey: Record<string, number>;
  artifactInspectionsByKey: Record<string, GenerativeArtifactInspection>;
  artifactRevisionSeq: number;
  lastCanvasHandoff: {
    kind: 'report' | 'turn';
    workspaceId: string | null;
    id: string;
    title: string;
    nodeId?: string;
    deduplicated?: boolean;
    at: number;
  } | null;

  getWorkspaceSlice: (workspaceId: string | null) => WorkspaceStageSlice;
  loadWorkspaceStage: (
    workspaceId: string | null,
    options?: { forceRefresh?: boolean },
  ) => Promise<void>;
  probeWorkspaceStageIndex: (
    workspaceId: string | null,
    options?: { forceRefresh?: boolean },
  ) => Promise<WorkspaceReportsListResult>;
  queryVariableDictionary: (
    workspaceId: string | null,
    options?: VariableDictionaryQueryOptions,
  ) => Promise<VariableDictionarySlice | null>;
  setCategory: (workspaceId: string | null, category: StageCategory) => void;
  setActiveStageView: (
    workspaceId: string | null,
    stageViewId: string | null,
    options?: { byAgent?: boolean },
  ) => void;
  setSharedFilters: (
    workspaceId: string | null,
    patch: Record<string, ReportFilterValue | null | undefined>,
    options?: {
      replace?: boolean;
      excludeSemanticMissing?: boolean;
      byAgent?: boolean;
      refresh?: boolean;
      debounceMs?: number;
    },
  ) => Promise<void>;
  setExcludeSemanticMissing: (
    workspaceId: string | null,
    exclude: boolean,
    options?: { byAgent?: boolean; refresh?: boolean; debounceMs?: number },
  ) => Promise<void>;
  setFocusedEntity: (
    workspaceId: string | null,
    entity: FocusedEntityRef | null,
    options?: { byAgent?: boolean; refresh?: boolean; debounceMs?: number },
  ) => Promise<void>;
  setSelectedVariable: (
    workspaceId: string | null,
    variable: SelectedVariableRef | null,
    options?: { focusAsEntity?: boolean; refresh?: boolean; debounceMs?: number },
  ) => Promise<void>;
  resetSharedFilters: (
    workspaceId: string | null,
    options?: { refresh?: boolean; debounceMs?: number },
  ) => Promise<void>;
  setStageContextEnabled: (workspaceId: string | null, enabled: boolean) => void;
  dismissStageContextForTurn: (workspaceId: string | null) => void;
  restoreStageContextForTurn: (workspaceId: string | null) => void;
  resetStageContextTurnDismissal: (workspaceId: string | null) => void;
  setComposerPrefillDraft: (
    workspaceId: string | null,
    draft: { text: string; panelId?: string } | null,
  ) => void;
  consumeComposerPrefillDraft: (workspaceId: string | null, id?: string) => void;
  recordFallbackNotice: (
    workspaceId: string | null,
    notice: { message: string; action?: string; panelId?: string; dedupeKey?: string },
  ) => StageFallbackNotice;
  focusReport: (workspaceId: string | null, reportId: string | null) => void;
  togglePinReport: (workspaceId: string | null, reportId: string, pinned?: boolean) => void;
  toggleSelectedRow: (workspaceId: string | null, reportId: string, rowIndex: number) => void;
  clearSelectedRows: (workspaceId: string | null, reportId: string) => void;
  citeReport: (workspaceId: string | null, chip: Omit<CitedReportChip, 'citedAt'>) => void;
  removeCitedReport: (workspaceId: string | null, reportId: string) => void;
  clearCitedReports: (workspaceId: string | null) => void;
  dismissFallbackNotice: (workspaceId: string | null, id: string) => void;
  applyCanvasViewReplay: (
    workspaceId: string | null,
    replayContext: CanvasReplayContext,
    options: ApplyCanvasViewReplayOptions,
  ) => Promise<ApplyCanvasViewReplayResult>;
  dismissViewReplayBanner: (workspaceId: string | null) => void;
  seedCards: (workspaceId: string | null, cards: readonly ReportStageCard[]) => void;
  seedStageState: (
    workspaceId: string | null,
    patch: Partial<
      Pick<
        WorkspaceStageSlice,
        | 'stageViews'
        | 'activeStageViewId'
        | 'sharedFilterDefs'
        | 'sharedFilters'
        | 'focusEntityKey'
        | 'focusedEntity'
        | 'selectedVariable'
        | 'excludeSemanticMissing'
        | 'excludeSemanticMissingDefault'
        | 'analysisIndexFingerprint'
        | 'analysisIndexes'
        | 'variableDictionary'
        | 'variableDictionaries'
        | 'stageContextEnabled'
        | 'stageContextDismissedForTurn'
        | 'composerPrefillDraft'
        | 'agentUpdatedSharedFilterKeys'
        | 'agentUpdatedSemanticMissing'
        | 'agentUpdatedFocusedEntity'
        | 'agentUpdatedStageView'
        | 'category'
        | 'loadedOnce'
        | 'activeRouting'
        | 'streamingCardsById'
        | 'streamingArtifactSkeletons'
        | 'turnProjectedViewIds'
      >
    >,
  ) => void;
  setActiveTurnRouting: (
    workspaceId: string | null,
    routing: StageActiveTurnRoutingState | null,
  ) => void;
  clearActiveTurnRouting: (
    workspaceId: string | null,
    turnId?: string,
  ) => void;
  upsertStreamingArtifactSkeleton: (
    workspaceId: string | null,
    input: {
      turnId: string;
      sessionId?: string | null;
      artifactId?: string | null;
      viewId?: string | null;
      title?: string | null;
      mode?: 'new' | 'edit';
    },
  ) => void;
  clearActiveTurnStreaming: (
    workspaceId: string | null,
    turnId: string,
  ) => void;
  applyStageAction: (
    workspaceId: string | null,
    rawAction: unknown,
    options?: ApplyStageActionOptions,
  ) => ApplyStageActionResult;
  upsertGenerativeStageView: (
    workspaceId: string | null,
    input: UpsertGenerativeStageViewInput,
  ) => { applied: boolean; duplicate?: boolean; reportId?: string; viewId?: string; error?: string };
  upsertGenerativeArtifactCard: (
    workspaceId: string | null,
    input: UpsertGenerativeArtifactStageCardInput,
  ) => {
    applied: boolean;
    reportId?: string;
    viewId?: string;
    card: ReportStageCard | null;
    fallbackNotice?: string;
  };
  getArtifactRevision: (scopeId: string, artifactId: string) => number | undefined;
  getArtifactInspection: (scopeId: string, artifactId: string) => GenerativeArtifactInspection | null;
  bumpArtifactRevision: (scopeId: string, artifactId: string, revision?: number) => number;
  syncArtifactTouchPaths: (
    workspaceId: string | null,
    paths: readonly (string | null | undefined)[],
    options?: {
      sessionId?: string | null;
      eventIdPrefix?: string;
    },
  ) => string[];
  listGenerativeArtifacts: (
    request: WorkspaceGenerativeArtifactsListRequest,
  ) => Promise<WorkspaceGenerativeArtifactsListResult>;
  inspectGenerativeArtifact: (
    request: WorkspaceGenerativeArtifactInspectRequest,
  ) => Promise<WorkspaceGenerativeArtifactInspectResult>;
  rollbackGenerativeArtifact: (
    request: WorkspaceGenerativeArtifactRollbackRequest,
  ) => Promise<WorkspaceGenerativeArtifactRollbackResult>;
  undoStageViewRevision: (workspaceId: string | null, viewId: string) => boolean;
  redoStageViewRevision: (workspaceId: string | null, viewId: string) => boolean;
  getStageViewVersionMeta: (workspaceId: string | null, viewId: string) => StageViewVersionMeta | null;
  saveStageViewToWorkspace: (
    workspaceId: string | null,
    cardIdOrViewId: string,
    artifactOverride?: SaveStageArtifactOverride,
  ) => Promise<SaveStageViewResult>;
  ingestSessionLogEvents: (
    workspaceId: string | null,
    eventsOrLogText: string | ReadonlyArray<Record<string, unknown>>,
    options?: {
      autoRefresh?: boolean;
      deferQueries?: boolean;
      sessionId?: string | null;
      includeTurnEndProjections?: boolean;
      turnUiEditViewId?: { turnIndex: number; viewId: string } | null;
    },
  ) => ExtractedSessionStageEvent[];
  markStagePendingRefresh: (
    workspaceId: string | null,
    options?: {
      reloadStage?: boolean;
    },
  ) => void;
  flushPendingRefresh: (workspaceId: string | null) => Promise<string[]>;
  recordCanvasHandoff: (handoff: {
    kind: 'report' | 'turn';
    workspaceId: string | null;
    id: string;
    title: string;
    nodeId?: string;
    deduplicated?: boolean;
  }) => void;
  clearCanvasHandoff: () => void;
  reset: () => void;
}

export const UNBOUND_KEY = '__unbound__';
export const MAX_ACTION_LOG = 60;
export const MAX_FALLBACK_NOTICES = 6;
export const MAX_CITED_REPORTS = 8;
export const MAX_STAGE_CONTEXT_PREFIX_BYTES = 1024;
export const MAX_STAGE_VIEW_REVISIONS = 16;

export function computeStageViewContentFingerprint(
  card: Pick<ReportStageCard, 'title' | 'subtitle' | 'span' | 'blocks'>,
): string {
  const payload = JSON.stringify({
    title: card.title ?? '',
    subtitle: card.subtitle ?? '',
    span: card.span ?? 'half',
    blocks: (card.blocks ?? []).map((b) => ({
      id: b.id,
      kind: b.kind,
      title: b.title ?? '',
      markdown: b.markdown ?? '',
      payload: b.payload ?? null,
    })),
  });
  let hash = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `viewfp:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

let actionSeqCounter = 0;

export function nextStageId(prefix: string): string {
  actionSeqCounter += 1;
  return `${prefix}-${Date.now()}-${actionSeqCounter}`;
}

export function peekNextStageSeq(): number {
  return actionSeqCounter + 1;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function formatFilterDisplayValue(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join(',');
  const rec = asRecord(v);
  if (rec && (rec.min !== undefined || rec.max !== undefined)) {
    return `${rec.min ?? ''}..${rec.max ?? ''}`;
  }
  return String(v);
}

export function stageWorkspaceKey(workspaceId: string | null | undefined): string {
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return trimmed || UNBOUND_KEY;
}

export function stageTurnUiProjectionKey(
  sessionId: string | null | undefined,
  turnIndex: number,
  uiBlockIndex: number,
): string {
  const scope = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : 'local';
  return `${scope}:t${turnIndex}:u${uiBlockIndex}`;
}

export function createEmptyWorkspaceStageSlice(): WorkspaceStageSlice {
  return {
    cards: [],
    loading: false,
    loadedOnce: false,
    error: null,
    warnings: [],
    category: 'overview',
    stageViews: [],
    activeStageViewId: null,
    sharedFilterDefs: [],
    sharedFilters: {},
    focusEntityKey: null,
    focusedEntity: null,
    selectedVariable: null,
    excludeSemanticMissing: true,
    excludeSemanticMissingDefault: true,
    analysisIndexFingerprint: null,
    analysisIndexes: [],
    variableDictionary: null,
    variableDictionaryLoading: false,
    variableDictionaries: [],
    stageContextEnabled: true,
    stageContextDismissedForTurn: false,
    composerPrefillDraft: null,
    focusedReportId: null,
    pinnedReportIds: [],
    agentUpdatedSharedFilterKeys: {},
    agentUpdatedSemanticMissing: false,
    agentUpdatedFocusedEntity: false,
    agentUpdatedStageView: false,
    selectedRowsByReportId: {},
    citedReports: [],
    actionLog: [],
    fallbackNotices: [],
    appliedEventIds: {},
    viewHistoryByViewId: {},
    viewReplayBanner: null,
    activeRouting: null,
    streamingCardsById: {},
    streamingArtifactSkeletons: [],
    turnProjectedViewIds: {},
    pendingRefresh: false,
    pendingStageReload: false,
  };
}

export const EMPTY_WORKSPACE_STAGE_SLICE: WorkspaceStageSlice = Object.freeze(createEmptyWorkspaceStageSlice());
