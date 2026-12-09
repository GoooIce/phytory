/**
 * Shared types, constants, and core slice factories for Session Mode's
 * Workspace Report Stage (ADR-0016).
 */
import type { ConfinedAssetBases } from '../../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import type {
  CanvasReplayContext,
  DomainStageActionDef,
  FocusedEntityRef,
  IsolatedPanelReadOnlyReturnEvent,
  ReportFilterDef,
  ReportFilterValue,
  ReportStageCard,
  StageContextChipPayload,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { IsolatedPanelImageExportResult } from '../isolated-panel-export.ts';
import type {
  EvaluatedAnalysisIndex,
  HydratedStageViewDef,
  VariableDictionarySlice,
  VariableDictionarySummary,
  WorkspaceReportsListResult,
} from '../workspace-reports-client.ts';

export type StageCategory = 'overview' | 'presets' | 'artifacts' | `pack:${string}`;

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
  packId?: string;
  applied: boolean;
  summary: string;
  fallbackNotice?: string;
  turnIndex?: number;
  seq?: number;
  at: number;
  params?: Record<string, unknown>;
}

export interface PackStageActionEnvelope {
  id: string;
  packId: string;
  action: string;
  actionName: string;
  reportId?: string;
  params: Record<string, unknown>;
  receivedAt: number;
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
  registeredPackActions?: readonly DomainStageActionDef[];
  sessionId?: string | null;
  turnIndex?: number;
  seq?: number;
  eventId?: string;
  autoRefresh?: boolean;
  focusEmitted?: boolean;
  pinEmitted?: boolean;
}

export interface ApplyStageActionResult {
  applied: boolean;
  duplicate?: boolean;
  action?: string;
  reportId?: string;
  packId?: string;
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

export interface IsolatedPanelReturnRejectedInfo {
  panelId: string;
  type: string;
  error: string;
}

export interface HandleIsolatedPanelReturnOptions {
  /** Expected panelId for protocol verification (defaults to `card.id`). */
  panelId?: string;
  locale?: 'zh' | 'en';
  /** Optional override for active shared filter definitions (defaults to live slice definitions). */
  sharedFilterDefs?: readonly ReportFilterDef[];
  /** Optional handoff callback invoked with the protocol-normalized card for `phytory:stage-send-canvas`. */
  onSendReportToCanvas?: (card: ReportStageCard) => void;
  /** Optional host-mediated PNG export callback invoked for `phytory:stage-export-image`. */
  onExportImage?: (
    event: Extract<IsolatedPanelReadOnlyReturnEvent, { type: 'phytory:stage-export-image' }>,
  ) => IsolatedPanelImageExportResult;
  /** Whether `phytory:stage-select` refreshes subscribed visible cards (defaults to `true`). */
  refresh?: boolean;
  /** Transport-level rejection reported by the iframe adapter (e.g., unauthorized origin). */
  transportRejection?: IsolatedPanelReturnRejectedInfo;
}

export type HandleIsolatedPanelReturnResult =
  | {
      handled: true;
      event: IsolatedPanelReadOnlyReturnEvent;
      snapshotCard?: ReportStageCard;
      exportResult?: IsolatedPanelImageExportResult;
    }
  | {
      handled: false;
      rejected: true;
      type: string;
      error: string;
      notice: StageFallbackNotice;
    };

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
  presentationMode: boolean;
  presentationNotice: string | null;
  pinnedReportIds: string[];
  filtersByReportId: Record<string, Record<string, ReportFilterValue>>;
  agentUpdatedFilterReportIds: Record<string, boolean>;
  agentUpdatedSharedFilterKeys: Record<string, boolean>;
  agentUpdatedSemanticMissing: boolean;
  agentUpdatedFocusedEntity: boolean;
  agentUpdatedStageView: boolean;
  selectedRowsByReportId: Record<string, number[]>;
  queryLoadingByReportId: Record<string, boolean>;
  queryErrorByReportId: Record<string, string | null>;
  packActionByReportId: Record<string, PackStageActionEnvelope>;
  packActionByPackId: Record<string, PackStageActionEnvelope>;
  citedReports: CitedReportChip[];
  actionLog: StageActionLogEntry[];
  fallbackNotices: StageFallbackNotice[];
  appliedEventIds: Record<string, boolean>;
  viewReplayBanner: StageViewReplayBanner | null;
}

export interface SessionStageStoreState {
  byWorkspace: Record<string, WorkspaceStageSlice>;
  lockedTitleBySession: Record<string, boolean>;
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
  queryReportCard: (
    workspaceId: string | null,
    reportId: string,
    options?: {
      filters?: Record<string, unknown>;
      forceRefresh?: boolean;
      byAgent?: boolean;
    },
  ) => Promise<void>;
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
  handleIsolatedPanelReturn: (
    workspaceId: string | null,
    card: ReportStageCard,
    rawMessage: unknown,
    options?: HandleIsolatedPanelReturnOptions,
  ) => HandleIsolatedPanelReturnResult;
  refreshSubscribedVisibleCards: (
    workspaceId: string | null,
    change: StageRefreshChange,
    options?: { debounceMs?: number },
  ) => Promise<string[]>;
  focusReport: (workspaceId: string | null, reportId: string | null) => void;
  setPresentationMode: (
    workspaceId: string | null,
    active: boolean,
    options?: { reportId?: string | null; notice?: string | null },
  ) => void;
  togglePresentationMode: (
    workspaceId: string | null,
    options?: { reportId?: string | null; notice?: string | null },
  ) => void;
  togglePinReport: (workspaceId: string | null, reportId: string, pinned?: boolean) => void;
  setReportFilters: (
    workspaceId: string | null,
    reportId: string,
    filters: Record<string, ReportFilterValue>,
    options?: { byAgent?: boolean; refresh?: boolean },
  ) => Promise<void>;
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
        | 'presentationMode'
        | 'presentationNotice'
      >
    >,
  ) => void;
  applyStageAction: (
    workspaceId: string | null,
    rawAction: unknown,
    options?: ApplyStageActionOptions,
  ) => ApplyStageActionResult;
  ingestSessionLogEvents: (
    workspaceId: string | null,
    eventsOrLogText: string | ReadonlyArray<Record<string, unknown>>,
    options?: {
      registeredPackActions?: readonly DomainStageActionDef[];
      autoRefresh?: boolean;
      sessionId?: string | null;
    },
  ) => ExtractedSessionStageEvent[];
  recordCanvasHandoff: (handoff: {
    kind: 'report' | 'turn';
    workspaceId: string | null;
    id: string;
    title: string;
    nodeId?: string;
    deduplicated?: boolean;
  }) => void;
  clearCanvasHandoff: () => void;
  setSessionTitleLocked: (sessionKey: string, locked: boolean) => void;
  toggleSessionTitleLocked: (sessionKey: string) => void;
  reset: () => void;
}

export const UNBOUND_KEY = '__unbound__';
export const MAX_ACTION_LOG = 60;
export const MAX_FALLBACK_NOTICES = 6;
export const MAX_CITED_REPORTS = 8;
export const MAX_STAGE_CONTEXT_PREFIX_BYTES = 1024;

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
    presentationMode: false,
    presentationNotice: null,
    pinnedReportIds: [],
    filtersByReportId: {},
    agentUpdatedFilterReportIds: {},
    agentUpdatedSharedFilterKeys: {},
    agentUpdatedSemanticMissing: false,
    agentUpdatedFocusedEntity: false,
    agentUpdatedStageView: false,
    selectedRowsByReportId: {},
    queryLoadingByReportId: {},
    queryErrorByReportId: {},
    packActionByReportId: {},
    packActionByPackId: {},
    citedReports: [],
    actionLog: [],
    fallbackNotices: [],
    appliedEventIds: {},
    viewReplayBanner: null,
  };
}

export const EMPTY_WORKSPACE_STAGE_SLICE: WorkspaceStageSlice = Object.freeze(createEmptyWorkspaceStageSlice());
