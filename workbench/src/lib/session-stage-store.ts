/**
 * Deterministic Zustand state store & read-only Stage Action reducer/dispatcher
 * for Session Mode's Workspace Report Stage (ADR-0016).
 *
 * Guarantees:
 * - Strictly fail-closed validation via `validateStageAction` & `normalizeReportStageCard`.
 * - Zero write/mutation side effects: Stage Actions only adjust read-only view state or
 *   trigger single-card read-only `/query` refreshes.
 * - Explicit report citation chips build a concise incremental prompt prefix (never dumping
 *   the whole stage page silently).
 */
import { create } from 'zustand';
import {
  BASE_STAGE_VIEWS,
  PACK_STAGE_ACTION_NAME_RE,
  REPORT_ID_RE,
  STAGE_ACTION_SCHEMA_VERSION,
  STAGE_ACTION_TOOL_NAME,
  canonicalizeReportFilters,
  normalizeReportStageCard,
  validateCanvasReplayContext,
  validateReportFilterValues,
  validateStageAction,
  validateStageContextChipPayload,
  type CanvasReplayContext,
  type DomainReportPresetDef,
  type DomainStageActionDef,
  type FocusedEntityRef,
  type IsolatedPanelReadOnlyReturnEvent,
  type ReportFilterDef,
  type ReportFilterValue,
  type ReportStageCard,
  type StageContextChipPayload,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  getDomainReportPresets,
  getDomainStageActions,
} from './domain-extensions.ts';
import {
  workspaceReportsClient,
  type EvaluatedAnalysisIndex,
  type HydratedStageViewDef,
  type VariableDictionarySlice,
  type VariableDictionarySummary,
  type WorkspaceReportsClient,
  type WorkspaceReportsListResult,
} from './workspace-reports-client.ts';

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
  | { kind: 'reset'; keys: string[]; includeSemanticMissing: boolean; includeFocusEntity: boolean };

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
  at: number;
}

export type ViewReplayStatus = 'exact' | 'index_changed' | 'degraded';

export interface PendingCanvasViewReplay {
  sourceNodeId: string;
  sourceNodeTitle?: string;
  replayContext: CanvasReplayContext;
  refresh?: boolean;
  requestedAt: number;
}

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
  client?: WorkspaceReportsClient;
}

export interface ApplyCanvasViewReplayResult {
  status: ViewReplayStatus | 'pending';
  banner: StageViewReplayBanner | null;
  restoredStageViewId: string | null;
  restoredCategory: StageCategory;
  restoredReportId: string | null;
  restoredSharedFilters: Record<string, ReportFilterValue>;
  restoredCardFilters: Record<string, ReportFilterValue>;
}

export interface ApplyStageActionOptions {
  registeredPackActions?: readonly DomainStageActionDef[];
  turnIndex?: number;
  seq?: number;
  eventId?: string;
  autoRefresh?: boolean;
  focusEmitted?: boolean;
  pinEmitted?: boolean;
  client?: WorkspaceReportsClient;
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
  client?: WorkspaceReportsClient;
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
  pendingViewReplay: PendingCanvasViewReplay | null;
  viewReplayBanner: StageViewReplayBanner | null;
}

const UNBOUND_KEY = '__unbound__';
const MAX_ACTION_LOG = 60;
const MAX_FALLBACK_NOTICES = 6;
const MAX_CITED_REPORTS = 8;
export const MAX_STAGE_CONTEXT_PREFIX_BYTES = 1024;

const utf8Encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (utf8ByteLength(text) <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const len = utf8ByteLength(ch);
    if (used + len > maxBytes) break;
    out += ch;
    used += len;
  }
  return out;
}

const CHART_TOOL_NAMES = new Set([
  'emit_analysis_chart',
  'emit_publication_figure',
  'run_statistical_chart',
  'render_analysis_chart',
  'flint_chart',
  'flint_render_chart',
]);

let actionSeqCounter = 0;

function nextId(prefix: string): string {
  actionSeqCounter += 1;
  return `${prefix}-${Date.now()}-${actionSeqCounter}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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
    pendingViewReplay: null,
    viewReplayBanner: null,
  };
}

export const EMPTY_WORKSPACE_STAGE_SLICE: WorkspaceStageSlice = Object.freeze(createEmptyWorkspaceStageSlice());

/** Convert a registered `DomainReportPresetDef` into a normalized placeholder card for instant/SSR rendering. */
export function synthesizeCardFromDomainPreset(
  preset: DomainReportPresetDef & { packId?: string },
): ReportStageCard | null {
  return normalizeReportStageCard({
    id: preset.id,
    kind: 'preset',
    title: preset.title,
    ...(preset.description ? { description: preset.description } : {}),
    badge: preset.badge || (preset.packId ? `预设报表 · ${preset.packId}` : '预设报表'),
    source: 'domain_pack',
    ...(preset.packId ? { packId: preset.packId } : {}),
    ...(preset.span ? { span: preset.span } : {}),
    ...(preset.stageViewId ? { stageViewId: preset.stageViewId } : {}),
    ...(preset.subscribesTo ? { subscribesTo: preset.subscribesTo } : {}),
    status: 'ready',
    stale: false,
    filters: preset.filters,
    ...(preset.isolatedPanelUrl ? { isolatedPanelUrl: preset.isolatedPanelUrl } : {}),
    provenance: {
      mode: preset.mode,
      ...(preset.endpoint ? { endpoint: preset.endpoint } : {}),
      ...(preset.workspaceSignals ? { workspaceSignals: preset.workspaceSignals } : {}),
    },
  });
}

function isIsolatedCardInternal(card: ReportStageCard): boolean {
  if (typeof card.isolatedPanelUrl === 'string' && card.isolatedPanelUrl.trim() !== '') {
    return true;
  }
  const mode = card.provenance?.mode;
  return mode === 'isolated-panel' || mode === 'isolated_panel';
}

function isQueryableCardInternal(card: ReportStageCard): boolean {
  return card.kind === 'preset' && !isIsolatedCardInternal(card);
}

/** Check whether a card belongs to the selected stage category tab. */
export function cardMatchesStageCategory(card: ReportStageCard, category: StageCategory): boolean {
  if (category === 'overview') return true;
  if (category === 'presets') {
    return card.kind === 'preset' || card.kind === 'db_probe' || card.kind === 'workspace_progress';
  }
  if (category === 'artifacts') {
    return card.kind === 'artifact';
  }
  if (category.startsWith('pack:')) {
    const packId = category.slice(5);
    return card.packId === packId;
  }
  return true;
}

/** Resolve the active declared `StageViewDef`, or `null` when browsing a base category tab. */
export function resolveActiveStageView(slice: WorkspaceStageSlice): HydratedStageViewDef | null {
  if (!slice.activeStageViewId) return null;
  return slice.stageViews.find((view) => view.id === slice.activeStageViewId) ?? null;
}

/** Resolve active shared filter definitions (merging active view filters first, then workspace-level defs). */
export function resolveEffectiveSharedFilterDefs(slice: WorkspaceStageSlice): ReportFilterDef[] {
  const byKey = new Map<string, ReportFilterDef>();
  const activeView = resolveActiveStageView(slice);
  if (activeView) {
    for (const def of activeView.sharedFilters ?? []) {
      byKey.set(def.key, def);
    }
  }
  for (const def of slice.sharedFilterDefs ?? []) {
    if (!byKey.has(def.key)) byKey.set(def.key, def);
  }
  return [...byKey.values()];
}

/** Compute default shared filter values from a list of filter definitions. */
export function defaultSharedFilterValues(
  defs: readonly ReportFilterDef[],
): Record<string, ReportFilterValue> {
  const out: Record<string, ReportFilterValue> = {};
  for (const def of defs) {
    if (def.defaultValue !== undefined) {
      out[def.key] = def.defaultValue;
    }
  }
  return out;
}

/**
 * Resolve ordered visible cards for the active `StageViewDef` (if any) or base `StageCategory`,
 * applying per-view placement `span`/`order`/`hidden` overrides and always keeping pinned cards first.
 */
export function resolveVisibleStageCards(
  slice: WorkspaceStageSlice,
  cardsOverride?: readonly ReportStageCard[],
): ReportStageCard[] {
  const sourceCards = cardsOverride ?? slice.cards;
  const activeView = resolveActiveStageView(slice);
  const pinnedOrder = new Map(slice.pinnedReportIds.map((id, idx) => [id, idx]));

  if (!activeView) {
    const filtered = sourceCards.filter((card) => cardMatchesStageCategory(card, slice.category));
    return [...filtered].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) {
        const ai = pinnedOrder.get(a.id) ?? 999;
        const bi = pinnedOrder.get(b.id) ?? 999;
        if (ai !== bi) return ai - bi;
      }
      return 0;
    });
  }

  const placements = activeView.cards ?? [];
  const placementById = new Map(placements.map((p, idx) => [p.reportId, { ...p, idx }]));
  const hasExplicitPlacements = placements.length > 0;
  const hasTaggedCardsForView = sourceCards.some((c) => c.stageViewId === activeView.id);

  const visibleWithOrder: Array<{ card: ReportStageCard; order: number; origIdx: number }> = [];
  sourceCards.forEach((card, origIdx) => {
    const placement = placementById.get(card.id);
    if (placement?.hidden === true) return;
    const matchesByPlacement = Boolean(placement);
    const matchesByTag = card.stageViewId === activeView.id;
    const fallbackMatch = !hasExplicitPlacements && !hasTaggedCardsForView && (!card.stageViewId || card.stageViewId === activeView.id);
    if (!matchesByPlacement && !matchesByTag && !fallbackMatch) return;

    const effectiveCard: ReportStageCard = placement?.span
      ? { ...card, span: placement.span }
      : card;
    const order = placement?.order !== undefined
      ? placement.order
      : (placement ? placement.idx : 1000 + origIdx);
    visibleWithOrder.push({ card: effectiveCard, order, origIdx });
  });

  visibleWithOrder.sort((a, b) => {
    if (a.card.pinned !== b.card.pinned) return a.card.pinned ? -1 : 1;
    if (a.card.pinned && b.card.pinned) {
      const ai = pinnedOrder.get(a.card.id) ?? 999;
      const bi = pinnedOrder.get(b.card.id) ?? 999;
      if (ai !== bi) return ai - bi;
    }
    if (a.order !== b.order) return a.order - b.order;
    return a.origIdx - b.origIdx;
  });

  return visibleWithOrder.map((item) => item.card);
}

/**
 * Determine whether a visible card explicitly subscribes to a stage parameter change
 * and is eligible for automatic read-only linked refresh (ready, queryable, non-stale).
 */
export function cardSubscribesToChange(
  card: ReportStageCard,
  change: StageRefreshChange,
): boolean {
  if (!isQueryableCardInternal(card) || card.status !== 'ready' || card.stale) {
    return false;
  }
  const sub = card.subscribesTo;
  if (!sub) return false;

  if (change.kind === 'shared_filter') {
    const subKeys = sub.sharedFilters ?? [];
    if (subKeys.length === 0 || change.keys.length === 0) return false;
    return change.keys.some((k) => subKeys.includes(k));
  }
  if (change.kind === 'semantic_missing') {
    if (sub.respectsSemanticMissing === false) return false;
    return sub.respectsSemanticMissing === true
      || (Array.isArray(sub.missingCodeColumns) && sub.missingCodeColumns.length > 0);
  }
  if (change.kind === 'focus_entity') {
    if (sub.focusEntity !== true) return false;
    if (!sub.focusEntityKey || !change.key) return true;
    return sub.focusEntityKey === change.key;
  }
  if (change.kind === 'reset') {
    const subKeys = sub.sharedFilters ?? [];
    if (change.keys.some((k) => subKeys.includes(k))) return true;
    if (
      change.includeSemanticMissing
      && sub.respectsSemanticMissing !== false
      && (sub.respectsSemanticMissing === true || (Array.isArray(sub.missingCodeColumns) && sub.missingCodeColumns.length > 0))
    ) {
      return true;
    }
    if (change.includeFocusEntity && sub.focusEntity === true) return true;
    return false;
  }
  return false;
}

function areFilterValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return canonicalizeReportFilters({ v: a ?? null }) === canonicalizeReportFilters({ v: b ?? null });
}

function sanitizeSharedFilterPatchValue(val: unknown): ReportFilterValue | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (Array.isArray(val)) {
    const clean = val
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim());
    return clean.length > 0 ? clean : null;
  }
  const rec = asRecord(val);
  if (rec) {
    const hasMin = typeof rec.min === 'number' && Number.isFinite(rec.min);
    const hasMax = typeof rec.max === 'number' && Number.isFinite(rec.max);
    if (!hasMin && !hasMax) return null;
    return {
      ...(hasMin ? { min: rec.min as number } : {}),
      ...(hasMax ? { max: rec.max as number } : {}),
    };
  }
  return null;
}

/**
 * Unwrap the `emit_stage_action` tool output envelope (`{ schema_version: 'stage-action/1', read_only: true, ... }`)
 * strictly without stripping unknown/unsafe keys or mutation flags.
 */
function unwrapStageActionEnvelope(raw: unknown): unknown {
  const rec = asRecord(raw);
  if (!rec) return raw;
  if (rec.schema_version !== STAGE_ACTION_SCHEMA_VERSION) {
    return raw;
  }
  const copy: Record<string, unknown> = { ...rec };
  delete copy.schema_version;

  // `emit_stage_action` echoes `packId` and `actionName` for validated namespaced pack actions;
  // strip only if they strictly match the `<packId>:<actionName>` namespace in `copy.action`.
  const actionStr = typeof copy.action === 'string' ? copy.action.trim() : '';
  const packMatch = PACK_STAGE_ACTION_NAME_RE.exec(actionStr);
  if (packMatch) {
    if (copy.packId === packMatch[1]) delete copy.packId;
    if (copy.actionName === packMatch[2]) delete copy.actionName;
  }
  return copy;
}

/** Convert an `analysis-chart/1` chart payload into an `emit_composed_report` stage action payload. */
export function normalizeChartToComposedReportAction(
  chartPayload: unknown,
  meta?: { sessionId?: string | null; toolName?: string; seq?: number },
): Record<string, unknown> | null {
  const rec = asRecord(chartPayload);
  if (!rec || rec.schema_version !== 'analysis-chart/1') return null;

  const rawId = typeof rec.id === 'string' && rec.id.trim()
    ? rec.id.trim()
    : `${meta?.sessionId || 'session'}-chart-${meta?.seq ?? 1}`;
  const cleanId = `artifact:${rawId}`.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 128);
  const flintSpec = asRecord(rec.flint_spec);
  const chartSpec = asRecord(flintSpec?.chart_spec);
  const title = typeof rec.title === 'string' && rec.title.trim()
    ? rec.title.trim()
    : String(chartSpec?.chartType || '统计图表');

  const baseProvenance = asRecord(rec.provenance) ?? {};
  return {
    action: 'emit_composed_report',
    report: {
      id: cleanId,
      title,
      ...(typeof rec.subtitle === 'string' && rec.subtitle.trim() ? { subtitle: rec.subtitle.trim() } : {}),
      badge: meta?.toolName === 'run_statistical_chart' ? '统计模型图表' : '会话图表产物',
      blocks: [
        {
          id: 'chart-1',
          kind: 'chart',
          title,
          payload: rec,
        },
      ],
      chart: rec,
      provenance: {
        ...baseProvenance,
        ...(meta?.sessionId ? { sessionId: meta.sessionId } : {}),
        ...(meta?.toolName ? { toolName: meta.toolName } : {}),
        ...(meta?.seq !== undefined ? { seq: meta.seq } : {}),
      },
    },
    readOnly: true,
  };
}

function summarizeStageAction(
  actionName: string,
  details: {
    reportId?: string;
    title?: string;
    pinned?: boolean;
    filters?: Record<string, unknown>;
    stageViewId?: string;
    stageViewTitle?: string;
    entity?: FocusedEntityRef | null;
    excludeSemanticMissing?: boolean;
  },
): string {
  switch (actionName) {
    case 'focus_report':
      return `聚焦报表「${details.title || details.reportId || ''}」`;
    case 'pin_report':
      return `${details.pinned === false ? '取消置顶' : '置顶'}报表「${details.title || details.reportId || ''}」`;
    case 'set_report_filters': {
      const pairs = Object.entries(details.filters ?? {})
        .slice(0, 3)
        .map(([k, v]) => `${k}=${formatFilterDisplayValue(v)}`)
        .join(', ');
      return `更新报表「${details.title || details.reportId || ''}」筛选${pairs ? `（${pairs}）` : ''}`;
    }
    case 'set_shared_filters': {
      const parts = Object.entries(details.filters ?? {})
        .slice(0, 3)
        .map(([k, v]) => `${k}=${v === null ? '重置' : formatFilterDisplayValue(v)}`);
      if (typeof details.excludeSemanticMissing === 'boolean') {
        parts.push(details.excludeSemanticMissing ? '排除语义缺失码' : '含原始缺失码');
      }
      return `更新共享筛选${parts.length > 0 ? `（${parts.join(' · ')}）` : ''}`;
    }
    case 'switch_stage_view':
      return `切换视角「${details.stageViewTitle || details.stageViewId || ''}」`;
    case 'focus_entity':
      return details.entity
        ? `聚焦实体「${details.entity.label || `${details.entity.key}=${details.entity.value}`}」`
        : '清除当前聚焦实体';
    case 'emit_composed_report':
      return `推送会话产物「${details.title || details.reportId || '组合报表'}」`;
    default:
      return `执行领域舞台动作 ${actionName}`;
  }
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      const rec = asRecord(part);
      if (!rec) return '';
      if (rec.type === 'text' && typeof rec.text === 'string') return rec.text;
      if (typeof rec.text === 'string') return rec.text;
      if (rec.content !== undefined) return extractTextFromContent(rec.content);
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function tryParseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (asRecord(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

/**
 * Deterministically parse a `dsh` JSONL session log to extract both
 * `emit_analysis_chart` / `run_statistical_chart` (`analysis-chart/1`) artifacts
 * and `emit_stage_action` (`stage-action/1`) tool results with per-turn attribution.
 */
export function extractStageEventsFromSessionLog(logText: string): ExtractedSessionStageEvent[] {
  if (typeof logText !== 'string' || !logText.trim()) return [];
  const callNameById = new Map<string, string>();
  const events: ExtractedSessionStageEvent[] = [];
  let sessionId: string | null = null;
  let currentTurnIndex = -1;
  let lineIndex = 0;

  for (const rawLine of logText.split(/\r?\n/)) {
    lineIndex += 1;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let ev: Record<string, unknown> | null = null;
    try {
      ev = asRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!ev) continue;

    const type = typeof ev.type === 'string' ? ev.type : '';
    const data = asRecord(ev.data) ?? ev;
    const seq = typeof ev.seq === 'number' && Number.isFinite(ev.seq) ? ev.seq : lineIndex;

    if (type === 'session' && typeof ev.id === 'string') {
      sessionId = sessionId ?? ev.id;
      continue;
    }

    if (type === 'user/message' || type === 'user_message') {
      const source = asRecord(data.source);
      const kind = typeof source?.kind === 'string' ? source.kind : 'user';
      if (kind === 'user') {
        const text = extractTextFromContent(data.content ?? data.text ?? '').trim();
        if (text) currentTurnIndex += 1;
      }
      continue;
    }

    if (type === 'tool/call' || type === 'tool_call' || type === 'tool/use' || type === 'tool_use') {
      const msg = asRecord(data.message);
      const msgSrc = asRecord(msg?.source);
      const name = String(data.name ?? data.tool ?? data.toolName ?? msg?.name ?? '');
      const callId = data.callId ?? data.id ?? data.tool_use_id ?? msgSrc?.callId;
      if (callId && name) callNameById.set(String(callId), name);
      continue;
    }

    if (type === 'assistant/message' || type === 'assistant_message') {
      const msg = asRecord(data.message);
      const blocks = msg?.content ?? data.content;
      if (Array.isArray(blocks)) {
        for (const block of blocks) {
          const bRec = asRecord(block);
          if (bRec && (bRec.type === 'tool_use' || bRec.type === 'tool-call')) {
            const callId = bRec.id ?? bRec.callId;
            const name = bRec.name ?? bRec.tool;
            if (callId && name) callNameById.set(String(callId), String(name));
          }
        }
      }
      continue;
    }

    if (type !== 'tool/result' && type !== 'tool_result') continue;

    const msg = asRecord(data.message);
    const msgSrc = asRecord(msg?.source);
    const callId = data.callId ?? data.tool_use_id ?? msgSrc?.callId;
    const isError = data.isError === true || data.is_error === true || msg?.isError === true || data.error !== undefined;
    if (isError) continue;

    const directName = data.name ?? data.tool ?? data.toolName;
    const toolName = directName
      ? String(directName)
      : (callId && callNameById.has(String(callId)) ? callNameById.get(String(callId))! : '');

    let rawPayload: unknown = data.output ?? data.result ?? null;
    if (rawPayload === null) {
      const msgContent = msg?.content ?? data.content;
      if (Array.isArray(msgContent)) {
        for (const block of msgContent) {
          const bRec = asRecord(block);
          if (bRec && bRec.type === 'tool_result') {
            if (bRec.is_error === true || bRec.isError === true) {
              rawPayload = null;
              break;
            }
            const extracted = extractTextFromContent(bRec.content);
            if (extracted) {
              rawPayload = extracted;
              break;
            }
          }
        }
      }
      if (rawPayload === null) {
        const text = extractTextFromContent(msgContent);
        if (text) rawPayload = text;
      }
    }

    const parsed = tryParseJsonObject(rawPayload);
    if (!parsed) continue;
    const turnIndex = Math.max(0, currentTurnIndex);

    // 1. `analysis-chart/1` chart output
    const isDirectChart = parsed.schema_version === 'analysis-chart/1';
    const nestedChart = CHART_TOOL_NAMES.has(toolName) ? asRecord(parsed.chart) : null;
    if (isDirectChart || nestedChart?.schema_version === 'analysis-chart/1') {
      const chartObj = isDirectChart ? parsed : nestedChart!;
      const composedAction = normalizeChartToComposedReportAction(chartObj, {
        sessionId,
        toolName: toolName || 'emit_analysis_chart',
        seq,
      });
      if (composedAction) {
        const report = asRecord(composedAction.report);
        const reportId = typeof report?.id === 'string' ? report.id : undefined;
        const title = typeof report?.title === 'string' ? report.title : '统计图表';
        events.push({
          id: `${sessionId || 'log'}:chart:${seq}`,
          kind: 'analysis_chart',
          turnIndex,
          seq,
          toolName: toolName || 'emit_analysis_chart',
          rawAction: composedAction,
          summary: `推送图表「${title}」`,
          ...(reportId ? { reportId } : {}),
        });
      }
      continue;
    }

    // 2. `emit_stage_action` / `stage-action/1`
    if (toolName === STAGE_ACTION_TOOL_NAME || parsed.schema_version === STAGE_ACTION_SCHEMA_VERSION) {
      const actionName = typeof parsed.action === 'string' ? parsed.action.trim() : '';
      if (!actionName) continue;
      const reportObj = asRecord(parsed.report);
      const reportId = typeof parsed.reportId === 'string'
        ? parsed.reportId.trim()
        : (typeof reportObj?.id === 'string' ? reportObj.id.trim() : undefined);
      const title = typeof reportObj?.title === 'string' ? reportObj.title.trim() : undefined;
      const stageViewId = typeof parsed.stageViewId === 'string' && parsed.stageViewId.trim()
        ? parsed.stageViewId.trim()
        : undefined;
      const rawEntity = parsed.entity === null ? null : asRecord(parsed.entity);
      const focusedEntity: FocusedEntityRef | null | undefined = rawEntity === null
        ? null
        : (rawEntity && typeof rawEntity.key === 'string' && rawEntity.value !== undefined
            ? {
                key: rawEntity.key.trim(),
                value: String(rawEntity.value).trim(),
                ...(typeof rawEntity.label === 'string' && rawEntity.label.trim()
                  ? { label: rawEntity.label.trim() }
                  : {}),
              }
            : undefined);
      events.push({
        id: `${sessionId || 'log'}:stage:${seq}`,
        kind: 'stage_action',
        action: actionName,
        turnIndex,
        seq,
        toolName: toolName || STAGE_ACTION_TOOL_NAME,
        rawAction: parsed,
        summary: summarizeStageAction(actionName, {
          reportId,
          title,
          pinned: typeof parsed.pinned === 'boolean' ? parsed.pinned : undefined,
          filters: asRecord(parsed.filters) ?? undefined,
          stageViewId,
          entity: focusedEntity,
          excludeSemanticMissing: typeof parsed.excludeSemanticMissing === 'boolean'
            ? parsed.excludeSemanticMissing
            : undefined,
        }),
        ...(reportId ? { reportId } : {}),
        ...(stageViewId ? { stageViewId } : {}),
        ...(focusedEntity !== undefined ? { focusedEntity } : {}),
      });
    }
  }

  return events;
}

/**
 * Format explicitly attached report citation chips into a concise, deterministic
 * incremental context prefix injected into the user's outgoing prompt.
 * Never silently dumps full tables or the entire report stage.
 */
export function buildCitedReportsContextPrefix(
  citedReports: readonly Pick<
    CitedReportChip,
    'reportId' | 'title' | 'filterSummary' | 'selectedRowSummary' | 'snapshotSummary'
  >[],
): string {
  if (!Array.isArray(citedReports) || citedReports.length === 0) return '';

  const lines: string[] = ['[已引用工作区报表上下文]'];
  for (const chip of citedReports.slice(0, MAX_CITED_REPORTS)) {
    const cleanTitle = chip.title.replace(/\s+/g, ' ').trim();
    const cleanId = chip.reportId.trim();
    if (!cleanId) continue;
    lines.push(`- 报表「${cleanTitle || cleanId}」（ID: ${cleanId}）`);
    if (chip.filterSummary?.trim()) {
      lines.push(`  - 当前筛选：${chip.filterSummary.replace(/\s+/g, ' ').trim().slice(0, 200)}`);
    }
    if (chip.selectedRowSummary?.trim()) {
      lines.push(`  - 已选数据行：${chip.selectedRowSummary.replace(/\s+/g, ' ').trim().slice(0, 320)}`);
    }
    if (chip.snapshotSummary?.trim()) {
      lines.push(`  - 摘要：${chip.snapshotSummary.replace(/\s+/g, ' ').trim().slice(0, 240)}`);
    }
  }
  if (lines.length <= 1) return '';
  lines.push('[/已引用工作区报表上下文]');
  return lines.join('\n');
}

function formatFilterDisplayValue(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join(',');
  const rec = asRecord(v);
  if (rec && (rec.min !== undefined || rec.max !== undefined)) {
    return `${rec.min ?? ''}..${rec.max ?? ''}`;
  }
  return String(v);
}

/** Build a concise `CitedReportChip` from a `ReportStageCard`, active filters, and optional selected rows. */
export function buildReportCitationChip(
  card: ReportStageCard,
  options?: {
    activeFilters?: Record<string, unknown>;
    selectedRowIndices?: readonly number[];
    sharedFilters?: Record<string, unknown>;
    focusedEntity?: FocusedEntityRef | null;
    excludeSemanticMissing?: boolean;
  },
): Omit<CitedReportChip, 'citedAt'> {
  const filters = options?.activeFilters ?? card.activeFilters ?? {};
  const filterParts = Object.entries(filters)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .slice(0, 6)
    .map(([k, v]) => {
      const def = card.filters?.find((f) => f.key === k);
      const label = def?.label || k;
      return `${label}=${formatFilterDisplayValue(v)}`;
    });
  if (options?.sharedFilters) {
    for (const [k, v] of Object.entries(options.sharedFilters).slice(0, 4)) {
      if (v === undefined || v === null || v === '' || Object.prototype.hasOwnProperty.call(filters, k)) continue;
      filterParts.push(`${k}=${formatFilterDisplayValue(v)}`);
    }
  }
  if (options?.focusedEntity) {
    filterParts.push(`聚焦=${options.focusedEntity.label || `${options.focusedEntity.key}:${options.focusedEntity.value}`}`);
  }
  if (typeof options?.excludeSemanticMissing === 'boolean') {
    filterParts.push(options.excludeSemanticMissing ? '排除语义缺失码' : '含语义缺失码');
  }
  const filterSummary = filterParts.length > 0 ? filterParts.join(' · ') : undefined;

  let selectedRowSummary: string | undefined;
  const indices = options?.selectedRowIndices ?? [];
  if (indices.length > 0 && card.table && card.table.rows.length > 0) {
    const cols = card.table.columns.slice(0, 4);
    const snippets: string[] = [];
    for (const idx of indices.slice(0, 5)) {
      const row = card.table.rows[idx];
      if (!row) continue;
      if (Array.isArray(row)) {
        snippets.push(`#${idx + 1}(${cols.map((c, cIdx) => `${c}:${String(row[cIdx] ?? '')}`).join(', ')})`);
      } else {
        snippets.push(`#${idx + 1}(${cols.map((c) => `${c}:${String((row as Record<string, unknown>)[c] ?? '')}`).join(', ')})`);
      }
    }
    if (snippets.length > 0) {
      const extra = indices.length > 5 ? ` 等共 ${indices.length} 行` : '';
      selectedRowSummary = `${snippets.join('；')}${extra}`;
    }
  }

  let snapshotSummary: string | undefined;
  const summaryBlock = card.blocks?.find((b) => b.kind === 'summary' && b.markdown);
  if (summaryBlock?.markdown) {
    snapshotSummary = summaryBlock.markdown.replace(/\s+/g, ' ').trim().slice(0, 200);
  } else if (card.description) {
    snapshotSummary = card.description.replace(/\s+/g, ' ').trim().slice(0, 200);
  } else if (card.table) {
    snapshotSummary = `共 ${card.table.totalRows} 行 · 字段：${card.table.columns.slice(0, 6).join(', ')}`;
  }

  return {
    reportId: card.id,
    title: card.title,
    badge: card.badge,
    ...(filterSummary ? { filterSummary } : {}),
    ...(selectedRowSummary ? { selectedRowSummary } : {}),
    ...(snapshotSummary ? { snapshotSummary } : {}),
  };
}

function stageCategoryDisplayTitle(category: StageCategory, locale: 'zh' | 'en' = 'zh'): string {
  if (category === 'overview') return locale === 'en' ? 'Overview' : '总览';
  if (category === 'presets') return locale === 'en' ? 'Preset Reports' : '预设报表';
  if (category === 'artifacts') return locale === 'en' ? 'Session Artifacts' : '会话产物';
  if (category.startsWith('pack:')) {
    return locale === 'en' ? `Pack · ${category.slice(5)}` : `领域包 · ${category.slice(5)}`;
  }
  return category;
}

/** Determine whether active workspace stage metadata exists to mount the lightweight Stage Context chip. */
export function hasActiveStageContextMetadata(
  workspaceId: string | null | undefined,
  slice: WorkspaceStageSlice,
): boolean {
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) return false;
  return (
    slice.cards.length > 0
    || slice.stageViews.length > 0
    || slice.activeStageViewId !== null
    || slice.sharedFilterDefs.length > 0
    || Object.keys(slice.sharedFilters).length > 0
    || slice.focusedEntity !== null
    || slice.selectedVariable !== null
    || slice.analysisIndexFingerprint !== null
    || slice.variableDictionary !== null
    || slice.focusedReportId !== null
  );
}

function compactSharedFiltersForChip(
  sharedFilters: Record<string, ReportFilterValue>,
  maxEntries: number,
  maxStringLen: number,
): Record<string, ReportFilterValue> {
  const out: Record<string, ReportFilterValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(sharedFilters)) {
    if (count >= maxEntries) break;
    if (typeof value === 'string') {
      const trimmed = value.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;
      out[key] = trimmed.length > maxStringLen ? `${trimmed.slice(0, Math.max(1, maxStringLen - 1))}…` : trimmed;
      count += 1;
    } else if (Array.isArray(value)) {
      const clean = value
        .slice(0, 6)
        .map((item) => item.replace(/\s+/g, ' ').trim().slice(0, maxStringLen))
        .filter(Boolean);
      if (clean.length === 0) continue;
      out[key] = clean;
      count += 1;
    } else {
      out[key] = value;
      count += 1;
    }
  }
  return out;
}

/**
 * Synthesize a strictly protocol-validated, lightweight `StageContextChipPayload` (`<= 1 KiB`).
 * Contains ONLY view, shared filter state, semantic missing-code mode, focused entity / selected
 * variable definition, active card ID, and index fingerprint — NEVER raw tables or full rows.
 */
export function buildStageContextChipPayload(
  workspaceId: string | null | undefined,
  slice: WorkspaceStageSlice,
): StageContextChipPayload | null {
  if (!hasActiveStageContextMetadata(workspaceId, slice)) return null;
  const cleanWorkspaceId = workspaceId!.trim();
  const activeView = resolveActiveStageView(slice);
  const visibleCards = resolveVisibleStageCards(slice);
  const rawViewId = activeView?.id ?? slice.activeStageViewId ?? slice.category;
  const safeViewId = typeof rawViewId === 'string' && REPORT_ID_RE.test(rawViewId) ? rawViewId : undefined;
  const rawViewTitle = activeView?.title ?? stageCategoryDisplayTitle(slice.category, 'zh');
  const safeActiveReportId = (
    slice.focusedReportId && REPORT_ID_RE.test(slice.focusedReportId)
      ? slice.focusedReportId
      : (visibleCards[0]?.id && REPORT_ID_RE.test(visibleCards[0].id) ? visibleCards[0].id : null)
  );
  const safeFingerprint = typeof slice.analysisIndexFingerprint === 'string' && slice.analysisIndexFingerprint.trim()
    ? slice.analysisIndexFingerprint.trim().slice(0, 96)
    : undefined;

  const tiers: Array<{
    maxFilters: number;
    maxFilterStrLen: number;
    includeSelectedVar: boolean;
    maxMissingCodes: number;
    includeFingerprint: boolean;
  }> = [
    { maxFilters: 8, maxFilterStrLen: 48, includeSelectedVar: true, maxMissingCodes: 8, includeFingerprint: true },
    { maxFilters: 5, maxFilterStrLen: 24, includeSelectedVar: true, maxMissingCodes: 4, includeFingerprint: true },
    { maxFilters: 3, maxFilterStrLen: 16, includeSelectedVar: false, maxMissingCodes: 0, includeFingerprint: true },
    { maxFilters: 0, maxFilterStrLen: 0, includeSelectedVar: false, maxMissingCodes: 0, includeFingerprint: false },
  ];

  for (const tier of tiers) {
    const candidate: Record<string, unknown> = {
      workspaceId: cleanWorkspaceId,
      ...(safeViewId ? { stageViewId: safeViewId } : {}),
      ...(rawViewTitle ? { stageViewTitle: rawViewTitle.slice(0, 80) } : {}),
      ...(tier.includeFingerprint && safeFingerprint ? { analysisIndexFingerprint: safeFingerprint } : {}),
      excludeSemanticMissing: slice.excludeSemanticMissing,
      sharedFilters: tier.maxFilters > 0
        ? compactSharedFiltersForChip(slice.sharedFilters, tier.maxFilters, tier.maxFilterStrLen)
        : {},
      focusedEntity: slice.focusedEntity
        ? {
            key: slice.focusedEntity.key,
            value: slice.focusedEntity.value.slice(0, 80),
            ...(slice.focusedEntity.label ? { label: slice.focusedEntity.label.slice(0, 80) } : {}),
          }
        : null,
      selectedVariable: tier.includeSelectedVar && slice.selectedVariable
        ? {
            name: slice.selectedVariable.name,
            label: slice.selectedVariable.label.slice(0, 80),
            ...(slice.selectedVariable.group ? { group: slice.selectedVariable.group.slice(0, 48) } : {}),
            ...(slice.selectedVariable.missingCodes && slice.selectedVariable.missingCodes.length > 0 && tier.maxMissingCodes > 0
              ? { missingCodes: slice.selectedVariable.missingCodes.slice(0, tier.maxMissingCodes) }
              : {}),
          }
        : null,
      activeReportId: safeActiveReportId,
    };

    const checked = validateStageContextChipPayload(candidate);
    if (checked.ok && utf8ByteLength(JSON.stringify(checked.payload)) <= MAX_STAGE_CONTEXT_PREFIX_BYTES) {
      return checked.payload;
    }
  }

  return null;
}

const STAGE_CONTEXT_OPEN_TAG = '[当前工作区舞台上下文]';
const STAGE_CONTEXT_CLOSE_TAG = '[/当前工作区舞台上下文]';

/**
 * Synthesize both the validated lightweight `StageContextChipPayload` and the concise
 * bounded (`<= 1 KiB`) structured prompt prefix + display summary fields.
 */
export function buildStageContextSnapshot(
  workspaceId: string | null | undefined,
  slice: WorkspaceStageSlice,
  locale: 'zh' | 'en' = 'zh',
): SynthesizedStageContext | null {
  const payload = buildStageContextChipPayload(workspaceId, slice);
  if (!payload) return null;

  const isEn = locale === 'en';
  const activeView = resolveActiveStageView(slice);
  const activeViewLabel = activeView?.title
    ?? (slice.activeStageViewId ? slice.activeStageViewId : stageCategoryDisplayTitle(slice.category, locale));
  const filterDefs = resolveEffectiveSharedFilterDefs(slice);

  const filterParts = Object.entries(payload.sharedFilters)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => {
      const label = filterDefs.find((d) => d.key === k)?.label || k;
      return `${label}=${formatFilterDisplayValue(v)}`;
    });
  const sharedFilterSummary = filterParts.join(' · ');

  const missingModeLabel = payload.excludeSemanticMissing
    ? (isEn ? 'Semantic missing excluded' : '已排除语义缺失码')
    : (isEn ? 'Raw missing included' : '含原始语义缺失码');

  const focusedEntityLabel = payload.focusedEntity
    ? (payload.focusedEntity.label || `${payload.focusedEntity.key}=${payload.focusedEntity.value}`)
    : null;

  const selectedVariableLabel = payload.selectedVariable
    ? `${payload.selectedVariable.name}（${payload.selectedVariable.label}${
        payload.selectedVariable.missingCodes && payload.selectedVariable.missingCodes.length > 0
          ? `；缺失码：${payload.selectedVariable.missingCodes.slice(0, 6).join(', ')}`
          : ''
      }）`
    : null;

  const visibleCardIds = resolveVisibleStageCards(slice)
    .map((c) => c.id)
    .filter((id) => REPORT_ID_RE.test(id))
    .slice(0, 8);

  const viewPrefixText = payload.stageViewTitle
    ? `${payload.stageViewTitle}${payload.stageViewId && payload.stageViewId !== payload.stageViewTitle ? ` (${payload.stageViewId})` : ''}`
    : (payload.stageViewId ?? stageCategoryDisplayTitle(slice.category, 'zh'));

  const candidateLines: string[] = [
    `- 视角：${viewPrefixText}`,
    `- 语义缺失码：${payload.excludeSemanticMissing ? '已排除' : '含原始语义缺失码'}`,
  ];
  if (sharedFilterSummary) {
    candidateLines.push(`- 共享筛选：${sharedFilterSummary}`);
  }
  if (focusedEntityLabel) {
    candidateLines.push(`- 聚焦实体：${focusedEntityLabel}`);
  }
  if (selectedVariableLabel) {
    candidateLines.push(`- 当前变量：${selectedVariableLabel}`);
  }
  if (payload.activeReportId) {
    candidateLines.push(`- 活跃卡片：${payload.activeReportId}`);
  }
  if (visibleCardIds.length > 0) {
    candidateLines.push(`- 可见卡片：${visibleCardIds.join(', ')}`);
  }
  if (payload.analysisIndexFingerprint) {
    candidateLines.push(`- 索引指纹：${payload.analysisIndexFingerprint}`);
  }

  // Strictly enforce `<= MAX_STAGE_CONTEXT_PREFIX_BYTES` (1 KiB) while keeping closing tag intact
  const frameOverhead = utf8ByteLength(`${STAGE_CONTEXT_OPEN_TAG}\n\n${STAGE_CONTEXT_CLOSE_TAG}`);
  const maxBodyBytes = Math.max(0, MAX_STAGE_CONTEXT_PREFIX_BYTES - frameOverhead);
  const keptLines: string[] = [];
  let usedBytes = 0;

  for (const rawLine of candidateLines) {
    const cleanLine = rawLine.replace(/[\r\n]+/g, ' ').trim();
    const separatorBytes = keptLines.length > 0 ? 1 : 0;
    const remaining = maxBodyBytes - usedBytes - separatorBytes;
    if (remaining <= 0) break;
    const lineBytes = utf8ByteLength(cleanLine);
    if (lineBytes <= remaining) {
      keptLines.push(cleanLine);
      usedBytes += separatorBytes + lineBytes;
    } else if (remaining >= 16) {
      const clamped = `${truncateUtf8(cleanLine, remaining - 3)}…`;
      keptLines.push(clamped);
      usedBytes += separatorBytes + utf8ByteLength(clamped);
      break;
    } else {
      break;
    }
  }

  const prefix = `${STAGE_CONTEXT_OPEN_TAG}\n${keptLines.join('\n')}\n${STAGE_CONTEXT_CLOSE_TAG}`;
  const byteLength = utf8ByteLength(prefix);

  return {
    payload,
    visibleCardIds,
    activeViewLabel,
    sharedFilterSummary,
    missingModeLabel,
    focusedEntityLabel,
    selectedVariableLabel,
    prefix,
    byteLength,
  };
}

/**
 * Format active lightweight Stage Context metadata into a bounded (`<= 1 KiB`) prompt prefix.
 * Returns `''` when disabled at workspace level, dismissed for the current turn, or unbound.
 */
export function buildStageContextPrefix(
  workspaceId: string | null | undefined,
  slice: WorkspaceStageSlice,
): string {
  if (!slice.stageContextEnabled || slice.stageContextDismissedForTurn) return '';
  return buildStageContextSnapshot(workspaceId, slice)?.prefix ?? '';
}

/**
 * Compose an outgoing user turn prompt with optional lightweight Stage Context prefix
 * and optional explicit cited-report context prefix cleanly separated above the user text.
 */
export function composeSessionTurnPrompt(options: {
  userText: string;
  workspaceId: string | null | undefined;
  slice: WorkspaceStageSlice;
}): string {
  const trimmed = options.userText.trim();
  const stagePrefix = buildStageContextPrefix(options.workspaceId, options.slice);
  const citedPrefix = buildCitedReportsContextPrefix(options.slice.citedReports);
  return [stagePrefix, citedPrefix, trimmed].filter(Boolean).join('\n\n');
}

/** Build a `CitedReportChip` from a validated `phytory:stage-cite` isolated panel return event. */
export function buildIsolatedPanelCitationChip(
  sourceCard: Pick<ReportStageCard, 'id' | 'title' | 'badge'>,
  event: Extract<IsolatedPanelReadOnlyReturnEvent, { type: 'phytory:stage-cite' }>,
): Omit<CitedReportChip, 'citedAt'> {
  const cit = event.citation;
  const chipId = cit.entityId
    ? `panel:${event.panelId}:${cit.entityId}`.slice(0, 128)
    : `panel:${event.panelId}`;
  const filterParts: string[] = [];
  if (cit.entityLabel) {
    filterParts.push(`实体=${cit.entityLabel}`);
  } else if (cit.entityId) {
    filterParts.push(`实体=${cit.entityId}`);
  }
  if (cit.fields) {
    for (const [k, v] of Object.entries(cit.fields).slice(0, 6)) {
      filterParts.push(`${k}=${String(v)}`);
    }
  }
  return {
    reportId: chipId,
    title: cit.title || sourceCard.title,
    badge: sourceCard.badge,
    ...(filterParts.length > 0 ? { filterSummary: filterParts.join(' · ') } : {}),
    snapshotSummary: cit.summary,
  };
}

/**
 * Construct a protocol-normalized read-only `ReportStageCard` snapshot from a validated
 * `phytory:stage-send-canvas` isolated panel return event for handoff via `onSendReportToCanvas`.
 */
export function buildCardFromIsolatedPanelSendCanvas(
  sourceCard: Pick<ReportStageCard, 'id' | 'badge' | 'source' | 'packId' | 'fingerprint' | 'activeFilters'>,
  event: Extract<IsolatedPanelReadOnlyReturnEvent, { type: 'phytory:stage-send-canvas' }>,
  slice: WorkspaceStageSlice,
): ReportStageCard | null {
  const rep = event.report;
  const provKey = canonicalizeReportFilters(rep.provenance ?? {});
  const blocksSig = rep.blocks.map((b) => `${b.id}:${b.kind}`).join(',');
  const fingerprint = sourceCard.fingerprint
    ? `${sourceCard.fingerprint}:${event.panelId}:${rep.id}`
    : `panel:${event.panelId}:${rep.id}:${blocksSig}:${provKey}`.slice(0, 160);
  const effectiveActiveFilters = Object.keys(slice.sharedFilters).length > 0
    ? { ...slice.sharedFilters }
    : sourceCard.activeFilters;

  return normalizeReportStageCard({
    id: rep.id,
    kind: 'preset',
    title: rep.title,
    ...(rep.subtitle ? { subtitle: rep.subtitle } : {}),
    badge: rep.badge || sourceCard.badge || '领域微面板快照',
    source: sourceCard.source || 'domain_pack',
    ...(sourceCard.packId ? { packId: sourceCard.packId } : {}),
    status: 'ready',
    pinned: false,
    stale: false,
    fingerprint,
    ...(effectiveActiveFilters ? { activeFilters: effectiveActiveFilters } : {}),
    blocks: rep.blocks,
    provenance: {
      ...(rep.provenance ?? {}),
      panelId: event.panelId,
      sourceCardId: sourceCard.id,
      mode: 'isolated-panel',
    },
    updatedAt: Date.now(),
  });
}

export interface SessionStageStoreState {
  byWorkspace: Record<string, WorkspaceStageSlice>;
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
    options?: { forceRefresh?: boolean; client?: WorkspaceReportsClient },
  ) => Promise<void>;
  probeWorkspaceStageIndex: (
    workspaceId: string | null,
    options?: { forceRefresh?: boolean; client?: WorkspaceReportsClient },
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
      client?: WorkspaceReportsClient;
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
      client?: WorkspaceReportsClient;
    },
  ) => Promise<void>;
  setExcludeSemanticMissing: (
    workspaceId: string | null,
    exclude: boolean,
    options?: { byAgent?: boolean; refresh?: boolean; debounceMs?: number; client?: WorkspaceReportsClient },
  ) => Promise<void>;
  setFocusedEntity: (
    workspaceId: string | null,
    entity: FocusedEntityRef | null,
    options?: { byAgent?: boolean; refresh?: boolean; debounceMs?: number; client?: WorkspaceReportsClient },
  ) => Promise<void>;
  setSelectedVariable: (
    workspaceId: string | null,
    variable: SelectedVariableRef | null,
    options?: { focusAsEntity?: boolean; refresh?: boolean; debounceMs?: number; client?: WorkspaceReportsClient },
  ) => Promise<void>;
  resetSharedFilters: (
    workspaceId: string | null,
    options?: { refresh?: boolean; debounceMs?: number; client?: WorkspaceReportsClient },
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
    notice: { message: string; action?: string },
  ) => StageFallbackNotice;
  refreshSubscribedVisibleCards: (
    workspaceId: string | null,
    change: StageRefreshChange,
    options?: { debounceMs?: number; client?: WorkspaceReportsClient },
  ) => Promise<string[]>;
  focusReport: (workspaceId: string | null, reportId: string | null) => void;
  togglePinReport: (workspaceId: string | null, reportId: string, pinned?: boolean) => void;
  setReportFilters: (
    workspaceId: string | null,
    reportId: string,
    filters: Record<string, ReportFilterValue>,
    options?: { byAgent?: boolean; refresh?: boolean; client?: WorkspaceReportsClient },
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
  ) => ApplyCanvasViewReplayResult;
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
    logText: string,
    options?: {
      registeredPackActions?: readonly DomainStageActionDef[];
      autoRefresh?: boolean;
      client?: WorkspaceReportsClient;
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
  reset: () => void;
}

function updateSlice(
  state: SessionStageStoreState,
  workspaceId: string | null,
  updater: (prev: WorkspaceStageSlice) => WorkspaceStageSlice,
): Pick<SessionStageStoreState, 'byWorkspace'> {
  const key = stageWorkspaceKey(workspaceId);
  const prev = state.byWorkspace[key] ?? createEmptyWorkspaceStageSlice();
  return {
    byWorkspace: {
      ...state.byWorkspace,
      [key]: updater(prev),
    },
  };
}

function mergeCardsPreservingState(
  incoming: readonly ReportStageCard[],
  prevSlice: WorkspaceStageSlice,
): ReportStageCard[] {
  const pinnedSet = new Set(prevSlice.pinnedReportIds);
  const incomingIds = new Set(incoming.map((c) => c.id));
  const mergedIncoming = incoming.map((card) => {
    const existing = prevSlice.cards.find((c) => c.id === card.id);
    const activeFilters = prevSlice.filtersByReportId[card.id] ?? card.activeFilters ?? existing?.activeFilters;
    return {
      ...card,
      pinned: pinnedSet.has(card.id) || card.pinned === true,
      ...(activeFilters ? { activeFilters } : {}),
    };
  });
  // Keep live in-session emitted artifact cards that haven't been flushed to host `/list` yet
  const liveOnlyArtifacts = prevSlice.cards.filter(
    (card) => card.kind === 'artifact' && card.source === 'session_artifact' && !incomingIds.has(card.id),
  );
  return [...liveOnlyArtifacts, ...mergedIncoming];
}

function resolveFilterDefsForReport(
  slice: WorkspaceStageSlice,
  reportId: string,
): ReportFilterDef[] | undefined {
  const fromCard = slice.cards.find((c) => c.id === reportId)?.filters;
  if (Array.isArray(fromCard)) return fromCard;
  const fromDomainPreset = getDomainReportPresets().find((p) => p.id === reportId)?.filters;
  if (Array.isArray(fromDomainPreset)) return fromDomainPreset;
  return undefined;
}

interface PendingRefreshBatch {
  timer: ReturnType<typeof setTimeout> | null;
  keys: Set<string>;
  semanticMissingChanged: boolean;
  focusedEntityChanged: boolean;
  focusEntityKeys: Set<string>;
  anyFocusEntityKey: boolean;
  client?: WorkspaceReportsClient;
  waiters: Array<{
    resolve: (ids: string[]) => void;
    reject: (err: unknown) => void;
  }>;
}

const pendingRefreshBatches = new Map<string, PendingRefreshBatch>();
const inFlightIndexProbes = new Map<string, Promise<WorkspaceReportsListResult>>();
const replayGenerationByWorkspace = new Map<string, number>();
const dictQueryGenerationByWorkspace = new Map<string, number>();

function createPendingRefreshBatch(client?: WorkspaceReportsClient): PendingRefreshBatch {
  return {
    timer: null,
    keys: new Set<string>(),
    semanticMissingChanged: false,
    focusedEntityChanged: false,
    focusEntityKeys: new Set<string>(),
    anyFocusEntityKey: false,
    ...(client ? { client } : {}),
    waiters: [],
  };
}

function mergeStageRefreshChange(batch: PendingRefreshBatch, change: StageRefreshChange): void {
  if (change.kind === 'shared_filter') {
    for (const k of change.keys) batch.keys.add(k);
  } else if (change.kind === 'semantic_missing') {
    batch.semanticMissingChanged = true;
  } else if (change.kind === 'focus_entity') {
    batch.focusedEntityChanged = true;
    if (change.key) {
      batch.focusEntityKeys.add(change.key);
    } else {
      batch.anyFocusEntityKey = true;
    }
  } else if (change.kind === 'reset') {
    for (const k of change.keys) batch.keys.add(k);
    if (change.includeSemanticMissing) batch.semanticMissingChanged = true;
    if (change.includeFocusEntity) {
      batch.focusedEntityChanged = true;
      batch.anyFocusEntityKey = true;
    }
  }
}

function cardMatchesRefreshBatch(card: ReportStageCard, batch: PendingRefreshBatch): boolean {
  if (batch.keys.size > 0 && cardSubscribesToChange(card, { kind: 'shared_filter', keys: [...batch.keys] })) {
    return true;
  }
  if (batch.semanticMissingChanged && cardSubscribesToChange(card, { kind: 'semantic_missing' })) {
    return true;
  }
  if (batch.focusedEntityChanged) {
    if (batch.anyFocusEntityKey && cardSubscribesToChange(card, { kind: 'focus_entity', key: null })) {
      return true;
    }
    for (const key of batch.focusEntityKeys) {
      if (cardSubscribesToChange(card, { kind: 'focus_entity', key })) {
        return true;
      }
    }
  }
  return false;
}

export const useSessionStageStore = create<SessionStageStoreState>((set, get) => ({
  byWorkspace: {},
  lastCanvasHandoff: null,

  getWorkspaceSlice(workspaceId) {
    return get().byWorkspace[stageWorkspaceKey(workspaceId)] ?? EMPTY_WORKSPACE_STAGE_SLICE;
  },

  async loadWorkspaceStage(workspaceId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      loading: true,
      error: null,
    })));

    const result = await client.listReports(workspaceId, { forceRefresh: options.forceRefresh });
    set((state) => updateSlice(state, workspaceId, (prev) => {
      if (!result.ok) {
        return {
          ...prev,
          loading: false,
          loadedOnce: true,
          error: result.error ?? '加载工作区报表失败',
          warnings: result.warnings,
        };
      }
      const nextStageViews = result.stageViews ?? [];
      const currentViewStillExists = Boolean(
        prev.activeStageViewId && nextStageViews.some((view) => view.id === prev.activeStageViewId),
      );
      const nextActiveViewId = prev.loadedOnce
        ? (currentViewStillExists ? prev.activeStageViewId : (prev.activeStageViewId ? (result.defaultStageViewId ?? null) : null))
        : (prev.activeStageViewId ?? result.defaultStageViewId ?? null);

      const nextSharedFilterDefs = result.sharedFilters ?? [];
      const activeViewForDefaults = nextActiveViewId
        ? nextStageViews.find((v) => v.id === nextActiveViewId) ?? null
        : null;
      const defaultFilters = defaultSharedFilterValues([
        ...(activeViewForDefaults?.sharedFilters ?? []),
        ...nextSharedFilterDefs,
      ]);
      const nextSharedFilters = prev.loadedOnce
        ? prev.sharedFilters
        : { ...defaultFilters, ...prev.sharedFilters };

      const nextDefaultExclude = typeof result.excludeSemanticMissingDefault === 'boolean'
        ? result.excludeSemanticMissingDefault
        : true;
      const nextExclude = prev.loadedOnce ? prev.excludeSemanticMissing : nextDefaultExclude;

      return {
        ...prev,
        loading: false,
        loadedOnce: true,
        error: null,
        warnings: result.warnings,
        cards: mergeCardsPreservingState(result.cards, prev),
        stageViews: nextStageViews,
        activeStageViewId: nextActiveViewId,
        sharedFilterDefs: nextSharedFilterDefs,
        sharedFilters: nextSharedFilters,
        focusEntityKey: result.focusEntityKey ?? prev.focusEntityKey,
        excludeSemanticMissing: nextExclude,
        excludeSemanticMissingDefault: nextDefaultExclude,
        analysisIndexFingerprint: result.analysisIndexFingerprint ?? null,
        analysisIndexes: result.analysisIndexes ?? [],
        variableDictionary: result.variableDictionary ?? null,
        variableDictionaries: result.variableDictionaries ?? [],
      };
    }));

    if (result.ok) {
      const pending = get().getWorkspaceSlice(workspaceId).pendingViewReplay;
      if (pending) {
        get().applyCanvasViewReplay(workspaceId, pending.replayContext, {
          sourceNodeId: pending.sourceNodeId,
          sourceNodeTitle: pending.sourceNodeTitle,
          refresh: pending.refresh,
          probeLiveIndex: false,
          client,
        });
      }
    }
  },

  async probeWorkspaceStageIndex(workspaceId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    const wsKey = stageWorkspaceKey(workspaceId);
    const useDefaultDedupe = client === workspaceReportsClient;
    if (useDefaultDedupe) {
      const existing = inFlightIndexProbes.get(wsKey);
      if (existing) return existing;
    }

    const runProbe = async (): Promise<WorkspaceReportsListResult> => {
      const result = await client.listReports(workspaceId, {
        forceRefresh: options.forceRefresh !== false,
      });
      const workspaceMatches = !workspaceId || !result.workspaceId || result.workspaceId === workspaceId;
      if (result.ok && !workspaceMatches) {
        return {
          ...result,
          ok: false,
          error: `Workspace mismatch: expected ${workspaceId}, received ${result.workspaceId}`,
        };
      }
      if (result.ok) {
        set((state) => updateSlice(state, workspaceId, (prev) => {
          const nextStageViews = result.stageViews ?? [];
          const currentViewStillExists = Boolean(
            prev.activeStageViewId && nextStageViews.some((view) => view.id === prev.activeStageViewId),
          );
          const nextActiveViewId = prev.loadedOnce
            ? (currentViewStillExists ? prev.activeStageViewId : (prev.activeStageViewId ? (result.defaultStageViewId ?? null) : null))
            : (prev.activeStageViewId ?? result.defaultStageViewId ?? null);

          const nextSharedFilterDefs = result.sharedFilters ?? [];
          const activeViewForDefaults = nextActiveViewId
            ? nextStageViews.find((v) => v.id === nextActiveViewId) ?? null
            : null;
          const defaultFilters = defaultSharedFilterValues([
            ...(activeViewForDefaults?.sharedFilters ?? []),
            ...nextSharedFilterDefs,
          ]);
          const nextSharedFilters = prev.loadedOnce
            ? prev.sharedFilters
            : { ...defaultFilters, ...prev.sharedFilters };
          const nextDefaultExclude = typeof result.excludeSemanticMissingDefault === 'boolean'
            ? result.excludeSemanticMissingDefault
            : prev.excludeSemanticMissingDefault;
          const nextExclude = prev.loadedOnce ? prev.excludeSemanticMissing : nextDefaultExclude;

          return {
            ...prev,
            loadedOnce: true,
            warnings: result.warnings,
            cards: mergeCardsPreservingState(result.cards, prev),
            stageViews: nextStageViews,
            activeStageViewId: nextActiveViewId,
            sharedFilterDefs: nextSharedFilterDefs,
            sharedFilters: nextSharedFilters,
            focusEntityKey: result.focusEntityKey ?? prev.focusEntityKey,
            excludeSemanticMissing: nextExclude,
            excludeSemanticMissingDefault: nextDefaultExclude,
            analysisIndexFingerprint: result.analysisIndexFingerprint ?? null,
            analysisIndexes: result.analysisIndexes ?? [],
            variableDictionary: result.variableDictionary ?? prev.variableDictionary,
            variableDictionaries: result.variableDictionaries ?? prev.variableDictionaries,
          };
        }));
      }
      return result;
    };

    const promise = runProbe().finally(() => {
      if (useDefaultDedupe && inFlightIndexProbes.get(wsKey) === promise) {
        inFlightIndexProbes.delete(wsKey);
      }
    });
    if (useDefaultDedupe) {
      inFlightIndexProbes.set(wsKey, promise);
    }
    return promise;
  },

  async queryVariableDictionary(workspaceId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    const wsKey = stageWorkspaceKey(workspaceId);
    const gen = (dictQueryGenerationByWorkspace.get(wsKey) ?? 0) + 1;
    dictQueryGenerationByWorkspace.set(wsKey, gen);

    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      variableDictionaryLoading: true,
    })));

    const result = await client.listReports(workspaceId, {
      forceRefresh: true,
      ...(options.dictQuery ? { dictQuery: options.dictQuery } : {}),
      ...(options.dictGroup ? { dictGroup: options.dictGroup } : {}),
      dictOffset: typeof options.dictOffset === 'number' && Number.isFinite(options.dictOffset)
        ? Math.max(0, Math.trunc(options.dictOffset))
        : 0,
      dictLimit: typeof options.dictLimit === 'number' && Number.isFinite(options.dictLimit)
        ? Math.max(1, Math.trunc(options.dictLimit))
        : 200,
    });

    if (dictQueryGenerationByWorkspace.get(wsKey) !== gen) {
      return null;
    }

    if (!result.ok || !result.variableDictionary) {
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        variableDictionaryLoading: false,
      })));
      return null;
    }

    const incoming = result.variableDictionary;
    let nextDict: VariableDictionarySlice = incoming;

    set((state) => updateSlice(state, workspaceId, (prev) => {
      if (
        options.append === true
        && prev.variableDictionary
        && prev.variableDictionary.id === incoming.id
      ) {
        const seen = new Set(prev.variableDictionary.variables.map((v) => v.name));
        const mergedVars = [...prev.variableDictionary.variables];
        for (const entry of incoming.variables) {
          if (seen.has(entry.name)) continue;
          seen.add(entry.name);
          mergedVars.push(entry);
        }
        const hasMore = incoming.hasMore && mergedVars.length < incoming.matchedVariables;
        nextDict = {
          ...incoming,
          offset: 0,
          returnedVariables: mergedVars.length,
          truncated: hasMore,
          hasMore,
          variables: mergedVars,
        };
      } else {
        nextDict = incoming;
      }

      return {
        ...prev,
        variableDictionary: nextDict,
        variableDictionaryLoading: false,
        ...(result.variableDictionaries.length > 0
          ? { variableDictionaries: result.variableDictionaries }
          : {}),
      };
    }));

    return nextDict;
  },

  async queryReportCard(workspaceId, reportId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const targetCard = prevSlice.cards.find((c) => c.id === reportId);
    const effectiveFilters = options.filters ?? prevSlice.filtersByReportId[reportId];

    const sub = targetCard?.subscribesTo;
    const hasLinkedContext = Boolean(
      sub
      || prevSlice.stageViews.length > 0
      || prevSlice.sharedFilterDefs.length > 0
      || prevSlice.variableDictionary !== null
      || prevSlice.analysisIndexFingerprint !== null,
    );

    let querySharedFilters: Record<string, ReportFilterValue | null> | undefined;
    if (sub?.sharedFilters && sub.sharedFilters.length > 0) {
      const picked: Record<string, ReportFilterValue | null> = {};
      for (const key of sub.sharedFilters) {
        if (Object.prototype.hasOwnProperty.call(prevSlice.sharedFilters, key)) {
          picked[key] = prevSlice.sharedFilters[key];
        }
      }
      if (Object.keys(picked).length > 0) {
        querySharedFilters = picked;
      }
    }

    let queryFocusedEntity: FocusedEntityRef | null | undefined;
    if (sub?.focusEntity === true) {
      const expectedKey = sub.focusEntityKey;
      if (prevSlice.focusedEntity && (!expectedKey || prevSlice.focusedEntity.key === expectedKey)) {
        queryFocusedEntity = prevSlice.focusedEntity;
      } else {
        queryFocusedEntity = null;
      }
    }

    const queryExcludeSemanticMissing = sub?.respectsSemanticMissing === false
      ? false
      : hasLinkedContext
        ? prevSlice.excludeSemanticMissing
        : undefined;

    const queryIndexFingerprint = targetCard?.analysisIndexFingerprint
      ?? prevSlice.analysisIndexFingerprint
      ?? undefined;

    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      queryLoadingByReportId: { ...prev.queryLoadingByReportId, [reportId]: true },
      queryErrorByReportId: { ...prev.queryErrorByReportId, [reportId]: null },
    })));

    const result = await client.queryReport({
      workspaceId,
      reportId,
      ...(effectiveFilters !== undefined ? { filters: effectiveFilters } : {}),
      ...(querySharedFilters !== undefined ? { sharedFilters: querySharedFilters } : {}),
      ...(queryFocusedEntity !== undefined ? { focusedEntity: queryFocusedEntity } : {}),
      ...(queryExcludeSemanticMissing !== undefined ? { excludeSemanticMissing: queryExcludeSemanticMissing } : {}),
      ...(queryIndexFingerprint ? { analysisIndexFingerprint: queryIndexFingerprint } : {}),
      forceRefresh: options.forceRefresh === true,
    });

    set((state) => updateSlice(state, workspaceId, (prev) => {
      const nextLoading = { ...prev.queryLoadingByReportId, [reportId]: false };
      const nextErrors = {
        ...prev.queryErrorByReportId,
        [reportId]: result.ok ? null : (result.error ?? '报表查询失败'),
      };

      if (!result.card) {
        return {
          ...prev,
          queryLoadingByReportId: nextLoading,
          queryErrorByReportId: nextErrors,
        };
      }

      const pinned = prev.pinnedReportIds.includes(reportId) || result.card.pinned;
      const updatedCard: ReportStageCard = {
        ...result.card,
        pinned,
        stale: result.ok ? false : result.card.stale,
      };
      const idx = prev.cards.findIndex((c) => c.id === updatedCard.id);
      const nextCards = idx >= 0
        ? prev.cards.map((c, i) => (i === idx ? updatedCard : c))
        : [...prev.cards, updatedCard];

      const nextFiltersByReportId = updatedCard.activeFilters
        ? {
            ...prev.filtersByReportId,
            [reportId]: updatedCard.activeFilters as Record<string, ReportFilterValue>,
          }
        : prev.filtersByReportId;

      return {
        ...prev,
        cards: nextCards,
        filtersByReportId: nextFiltersByReportId,
        agentUpdatedFilterReportIds: options.byAgent === true
          ? { ...prev.agentUpdatedFilterReportIds, [reportId]: true }
          : (options.byAgent === false
            ? { ...prev.agentUpdatedFilterReportIds, [reportId]: false }
            : prev.agentUpdatedFilterReportIds),
        queryLoadingByReportId: nextLoading,
        queryErrorByReportId: nextErrors,
      };
    }));
  },

  setCategory(workspaceId, category) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      category,
      activeStageViewId: null,
      focusedReportId: null,
      agentUpdatedStageView: false,
    })));
  },

  setActiveStageView(workspaceId, stageViewId, options = {}) {
    const byAgent = options.byAgent === true;
    set((state) => updateSlice(state, workspaceId, (prev) => {
      if (stageViewId === null) {
        return { ...prev, activeStageViewId: null, focusedReportId: null, agentUpdatedStageView: byAgent };
      }
      if ((BASE_STAGE_VIEWS as readonly string[]).includes(stageViewId) || stageViewId.startsWith('pack:')) {
        return {
          ...prev,
          category: stageViewId as StageCategory,
          activeStageViewId: null,
          focusedReportId: null,
          agentUpdatedStageView: byAgent,
        };
      }
      const matched = prev.stageViews.find((v) => v.id === stageViewId);
      const viewDefaults = matched ? defaultSharedFilterValues(matched.sharedFilters ?? []) : {};
      const mergedShared = { ...viewDefaults, ...prev.sharedFilters };
      return {
        ...prev,
        activeStageViewId: stageViewId,
        focusedReportId: null,
        sharedFilters: mergedShared,
        agentUpdatedStageView: byAgent,
      };
    }));
  },

  async refreshSubscribedVisibleCards(workspaceId, change, options = {}) {
    const wsKey = stageWorkspaceKey(workspaceId);
    const debounceMs = typeof options.debounceMs === 'number' && options.debounceMs > 0
      ? options.debounceMs
      : 0;

    const executeBatchRefresh = async (batch: PendingRefreshBatch): Promise<string[]> => {
      const slice = get().getWorkspaceSlice(workspaceId);
      const visible = resolveVisibleStageCards(slice);
      const targets = visible.filter((card) => cardMatchesRefreshBatch(card, batch));
      if (targets.length === 0) return [];
      await Promise.all(
        targets.map((card) => get().queryReportCard(workspaceId, card.id, {
          forceRefresh: false,
          client: batch.client,
        })),
      );
      return targets.map((card) => card.id);
    };

    const existing = pendingRefreshBatches.get(wsKey);
    const batch = existing ?? createPendingRefreshBatch(options.client);
    if (options.client) {
      batch.client = options.client;
    }
    mergeStageRefreshChange(batch, change);

    if (batch.timer !== null) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }

    if (debounceMs === 0) {
      pendingRefreshBatches.delete(wsKey);
      const waiters = batch.waiters.splice(0);
      try {
        const ids = await executeBatchRefresh(batch);
        for (const w of waiters) w.resolve(ids);
        return ids;
      } catch (err) {
        for (const w of waiters) w.reject(err);
        throw err;
      }
    }

    pendingRefreshBatches.set(wsKey, batch);
    return new Promise<string[]>((resolve, reject) => {
      batch.waiters.push({ resolve, reject });
      batch.timer = setTimeout(() => {
        batch.timer = null;
        if (pendingRefreshBatches.get(wsKey) === batch) {
          pendingRefreshBatches.delete(wsKey);
        }
        const waiters = batch.waiters.splice(0);
        void executeBatchRefresh(batch).then(
          (ids) => {
            for (const w of waiters) w.resolve(ids);
          },
          (err) => {
            for (const w of waiters) w.reject(err);
          },
        );
      }, debounceMs);
    });
  },

  async setSharedFilters(workspaceId, patch, options = {}) {
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const nextFilters: Record<string, ReportFilterValue> = options.replace === true
      ? {}
      : { ...prevSlice.sharedFilters };
    const changedKeys = new Set<string>();

    if (options.replace === true) {
      for (const oldKey of Object.keys(prevSlice.sharedFilters)) {
        changedKeys.add(oldKey);
      }
    }

    for (const [key, rawVal] of Object.entries(patch)) {
      const cleaned = sanitizeSharedFilterPatchValue(rawVal);
      const prevVal = prevSlice.sharedFilters[key];
      if (cleaned === null) {
        if (Object.prototype.hasOwnProperty.call(nextFilters, key)) {
          delete nextFilters[key];
          changedKeys.add(key);
        }
      } else {
        nextFilters[key] = cleaned;
        if (!areFilterValuesEqual(prevVal, cleaned)) {
          changedKeys.add(key);
        }
      }
    }

    const nextExclude = typeof options.excludeSemanticMissing === 'boolean'
      ? options.excludeSemanticMissing
      : prevSlice.excludeSemanticMissing;
    const semanticMissingChanged = nextExclude !== prevSlice.excludeSemanticMissing;
    const byAgent = options.byAgent === true;

    set((state) => updateSlice(state, workspaceId, (prev) => {
      const nextAgentKeys: Record<string, boolean> = options.replace === true
        ? {}
        : { ...prev.agentUpdatedSharedFilterKeys };
      for (const key of Object.keys(patch)) {
        nextAgentKeys[key] = byAgent;
      }
      return {
        ...prev,
        sharedFilters: nextFilters,
        excludeSemanticMissing: nextExclude,
        agentUpdatedSharedFilterKeys: nextAgentKeys,
        ...(typeof options.excludeSemanticMissing === 'boolean'
          ? { agentUpdatedSemanticMissing: byAgent }
          : {}),
      };
    }));

    if (options.refresh !== false) {
      const keys = [...changedKeys];
      if (keys.length > 0 && semanticMissingChanged) {
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          { kind: 'reset', keys, includeSemanticMissing: true, includeFocusEntity: false },
          { debounceMs: options.debounceMs ?? 0, client: options.client },
        );
      } else if (keys.length > 0) {
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          { kind: 'shared_filter', keys },
          { debounceMs: options.debounceMs ?? 0, client: options.client },
        );
      } else if (semanticMissingChanged) {
        await get().refreshSubscribedVisibleCards(
          workspaceId,
          { kind: 'semantic_missing' },
          { debounceMs: options.debounceMs ?? 0, client: options.client },
        );
      }
    }
  },

  async setExcludeSemanticMissing(workspaceId, exclude, options = {}) {
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const changed = prevSlice.excludeSemanticMissing !== exclude;
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      excludeSemanticMissing: exclude,
      agentUpdatedSemanticMissing: options.byAgent === true,
    })));
    if (changed && options.refresh !== false) {
      await get().refreshSubscribedVisibleCards(
        workspaceId,
        { kind: 'semantic_missing' },
        { debounceMs: options.debounceMs ?? 0, client: options.client },
      );
    }
  },

  async setFocusedEntity(workspaceId, entity, options = {}) {
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const normalized: FocusedEntityRef | null = entity && entity.key.trim() && String(entity.value).trim()
      ? {
          key: entity.key.trim(),
          value: String(entity.value).trim(),
          ...(entity.label?.trim() ? { label: entity.label.trim() } : {}),
        }
      : null;

    const same = prevSlice.focusedEntity?.key === normalized?.key
      && prevSlice.focusedEntity?.value === normalized?.value;

    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      focusedEntity: normalized,
      agentUpdatedFocusedEntity: options.byAgent === true && normalized !== null,
      ...(normalized === null ? { selectedVariable: null } : {}),
    })));

    if (!same && options.refresh !== false) {
      const affectedKey = normalized?.key ?? prevSlice.focusedEntity?.key ?? null;
      await get().refreshSubscribedVisibleCards(
        workspaceId,
        { kind: 'focus_entity', key: affectedKey },
        { debounceMs: options.debounceMs ?? 0, client: options.client },
      );
    }
  },

  async setSelectedVariable(workspaceId, variable, options = {}) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      selectedVariable: variable,
    })));
    if (options.focusAsEntity !== false) {
      await get().setFocusedEntity(
        workspaceId,
        variable
          ? { key: 'variable', value: variable.name, label: `${variable.name} · ${variable.label}` }
          : null,
        { refresh: options.refresh, debounceMs: options.debounceMs, client: options.client },
      );
    }
  },

  async resetSharedFilters(workspaceId, options = {}) {
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const effectiveDefs = resolveEffectiveSharedFilterDefs(prevSlice);
    const nextFilters = defaultSharedFilterValues(effectiveDefs);
    const nextExclude = prevSlice.excludeSemanticMissingDefault;
    const affectedKeys = new Set<string>([
      ...Object.keys(prevSlice.sharedFilters),
      ...Object.keys(nextFilters),
    ]);
    const changedKeys = [...affectedKeys].filter(
      (k) => !areFilterValuesEqual(prevSlice.sharedFilters[k], nextFilters[k]),
    );
    const includeSemanticMissing = prevSlice.excludeSemanticMissing !== nextExclude;
    const includeFocusEntity = prevSlice.focusedEntity !== null;

    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      sharedFilters: nextFilters,
      focusedEntity: null,
      selectedVariable: null,
      excludeSemanticMissing: nextExclude,
      agentUpdatedSharedFilterKeys: {},
      agentUpdatedSemanticMissing: false,
      agentUpdatedFocusedEntity: false,
    })));

    if (options.refresh !== false && (changedKeys.length > 0 || includeSemanticMissing || includeFocusEntity)) {
      await get().refreshSubscribedVisibleCards(
        workspaceId,
        {
          kind: 'reset',
          keys: changedKeys,
          includeSemanticMissing,
          includeFocusEntity,
        },
        { debounceMs: options.debounceMs ?? 0, client: options.client },
      );
    }
  },

  setStageContextEnabled(workspaceId, enabled) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      stageContextEnabled: enabled,
      ...(enabled ? { stageContextDismissedForTurn: false } : {}),
    })));
  },

  dismissStageContextForTurn(workspaceId) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      stageContextDismissedForTurn: true,
    })));
  },

  restoreStageContextForTurn(workspaceId) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      stageContextEnabled: true,
      stageContextDismissedForTurn: false,
    })));
  },

  resetStageContextTurnDismissal(workspaceId) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      stageContextDismissedForTurn: false,
    })));
  },

  setComposerPrefillDraft(workspaceId, draft) {
    const cleanText = draft && typeof draft.text === 'string' ? draft.text.trim() : '';
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      composerPrefillDraft: cleanText
        ? {
            id: nextId('prefill'),
            text: cleanText,
            ...(draft?.panelId ? { panelId: draft.panelId } : {}),
            createdAt: Date.now(),
          }
        : null,
    })));
  },

  consumeComposerPrefillDraft(workspaceId, id) {
    set((state) => updateSlice(state, workspaceId, (prev) => {
      if (!prev.composerPrefillDraft) return prev;
      if (id && prev.composerPrefillDraft.id !== id) return prev;
      return {
        ...prev,
        composerPrefillDraft: null,
      };
    }));
  },

  recordFallbackNotice(workspaceId, notice) {
    const entry: StageFallbackNotice = {
      id: nextId('stage-notice'),
      message: notice.message,
      ...(notice.action ? { action: notice.action } : {}),
      at: Date.now(),
    };
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      fallbackNotices: [...prev.fallbackNotices, entry].slice(-MAX_FALLBACK_NOTICES),
    })));
    return entry;
  },

  focusReport(workspaceId, reportId) {
    set((state) => updateSlice(state, workspaceId, (prev) => {
      if (reportId === null) {
        return { ...prev, focusedReportId: null };
      }
      const target = prev.cards.find((c) => c.id === reportId);
      const shouldResetCategory = target ? !cardMatchesStageCategory(target, prev.category) : false;
      return {
        ...prev,
        focusedReportId: reportId,
        ...(shouldResetCategory ? { category: 'overview' as const } : {}),
      };
    }));
  },

  togglePinReport(workspaceId, reportId, pinned) {
    set((state) => updateSlice(state, workspaceId, (prev) => {
      const currentlyPinned = prev.pinnedReportIds.includes(reportId);
      const nextPinned = pinned !== undefined ? pinned : !currentlyPinned;
      const nextIds = nextPinned
        ? [reportId, ...prev.pinnedReportIds.filter((id) => id !== reportId)]
        : prev.pinnedReportIds.filter((id) => id !== reportId);
      return {
        ...prev,
        pinnedReportIds: nextIds,
        cards: prev.cards.map((card) => (card.id === reportId ? { ...card, pinned: nextPinned } : card)),
      };
    }));
  },

  async setReportFilters(workspaceId, reportId, filters, options = {}) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      filtersByReportId: { ...prev.filtersByReportId, [reportId]: { ...filters } },
      agentUpdatedFilterReportIds: {
        ...prev.agentUpdatedFilterReportIds,
        [reportId]: options.byAgent === true,
      },
      cards: prev.cards.map((card) => (
        card.id === reportId ? { ...card, activeFilters: { ...filters } } : card
      )),
    })));
    if (options.refresh !== false) {
      await get().queryReportCard(workspaceId, reportId, {
        filters,
        forceRefresh: true,
        byAgent: options.byAgent ?? false,
        client: options.client,
      });
    }
  },

  toggleSelectedRow(workspaceId, reportId, rowIndex) {
    set((state) => updateSlice(state, workspaceId, (prev) => {
      const current = prev.selectedRowsByReportId[reportId] ?? [];
      const exists = current.includes(rowIndex);
      const next = exists
        ? current.filter((idx) => idx !== rowIndex)
        : [...current, rowIndex].sort((a, b) => a - b);
      return {
        ...prev,
        selectedRowsByReportId: { ...prev.selectedRowsByReportId, [reportId]: next },
      };
    }));
  },

  clearSelectedRows(workspaceId, reportId) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      selectedRowsByReportId: { ...prev.selectedRowsByReportId, [reportId]: [] },
    })));
  },

  citeReport(workspaceId, chip) {
    set((state) => updateSlice(state, workspaceId, (prev) => {
      const entry: CitedReportChip = { ...chip, citedAt: Date.now() };
      const filtered = prev.citedReports.filter((item) => item.reportId !== chip.reportId);
      return {
        ...prev,
        citedReports: [...filtered, entry].slice(-MAX_CITED_REPORTS),
      };
    }));
  },

  removeCitedReport(workspaceId, reportId) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      citedReports: prev.citedReports.filter((item) => item.reportId !== reportId),
    })));
  },

  clearCitedReports(workspaceId) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      citedReports: [],
    })));
  },

  dismissFallbackNotice(workspaceId, id) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      fallbackNotices: prev.fallbackNotices.filter((n) => n.id !== id),
    })));
  },

  applyCanvasViewReplay(workspaceId, rawReplayContext, options): ApplyCanvasViewReplayResult {
    const validated = validateCanvasReplayContext(rawReplayContext);
    const replayContext = validated.ok ? validated.context : rawReplayContext;
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const wsKey = stageWorkspaceKey(workspaceId);
    const replayGen = (replayGenerationByWorkspace.get(wsKey) ?? 0) + 1;
    replayGenerationByWorkspace.set(wsKey, replayGen);
    const now = Date.now();

    const workspaceHasMetadata = Boolean(
      prevSlice.loadedOnce
      || prevSlice.cards.length > 0
      || prevSlice.stageViews.length > 0
      || prevSlice.sharedFilterDefs.length > 0
      || prevSlice.analysisIndexFingerprint !== null
      || prevSlice.analysisIndexes.length > 0,
    );

    if (!workspaceHasMetadata) {
      const optimisticShared: Record<string, ReportFilterValue> = {};
      for (const [k, v] of Object.entries(replayContext.sharedFilters ?? {})) {
        if (v !== null && v !== undefined) optimisticShared[k] = v;
      }
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        ...(typeof replayContext.excludeSemanticMissing === 'boolean'
          ? { excludeSemanticMissing: replayContext.excludeSemanticMissing }
          : {}),
        ...(replayContext.focusedEntity !== undefined ? { focusedEntity: replayContext.focusedEntity } : {}),
        sharedFilters: optimisticShared,
        pendingViewReplay: {
          sourceNodeId: options.sourceNodeId,
          ...(options.sourceNodeTitle ? { sourceNodeTitle: options.sourceNodeTitle } : {}),
          replayContext,
          ...(options.refresh !== undefined ? { refresh: options.refresh } : {}),
          requestedAt: now,
        },
        viewReplayBanner: null,
      })));
      return {
        status: 'pending',
        banner: null,
        restoredStageViewId: null,
        restoredCategory: 'overview',
        restoredReportId: null,
        restoredSharedFilters: optimisticShared,
        restoredCardFilters: {},
      };
    }

    // 1. Resolve stage view or category tab
    let resolvedViewId: string | null = null;
    let resolvedCategory: StageCategory = 'overview';
    let missingStageViewId: string | undefined;

    if (replayContext.stageViewId) {
      const requestedView = replayContext.stageViewId;
      if ((BASE_STAGE_VIEWS as readonly string[]).includes(requestedView)) {
        resolvedViewId = null;
        resolvedCategory = requestedView as StageCategory;
      } else if (requestedView.startsWith('pack:')) {
        const packId = requestedView.slice(5);
        if (prevSlice.cards.some((card) => card.packId === packId)) {
          resolvedViewId = null;
          resolvedCategory = requestedView as StageCategory;
        } else {
          missingStageViewId = requestedView;
          resolvedViewId = null;
          resolvedCategory = 'overview';
        }
      } else {
        const matchedView = prevSlice.stageViews.find((view) => view.id === requestedView);
        if (matchedView) {
          resolvedViewId = matchedView.id;
          resolvedCategory = 'overview';
        } else {
          missingStageViewId = requestedView;
          resolvedViewId = null;
          resolvedCategory = 'overview';
        }
      }
    }

    // 2. Validate and restore shared filters against active definitions
    const effectiveSharedDefs = resolveEffectiveSharedFilterDefs({
      ...prevSlice,
      activeStageViewId: resolvedViewId,
    });
    const restoredSharedFilters: Record<string, ReportFilterValue> = {};
    const droppedSharedFilterKeys: string[] = [];
    const invalidFilterReasons: string[] = [];

    for (const [key, val] of Object.entries(replayContext.sharedFilters ?? {})) {
      if (val === null || val === undefined) continue;
      const def = effectiveSharedDefs.find((item) => item.key === key);
      if (!def) {
        droppedSharedFilterKeys.push(key);
        continue;
      }
      const checked = validateReportFilterValues([def], { [key]: val });
      if (checked.ok && Object.prototype.hasOwnProperty.call(checked.values, key)) {
        restoredSharedFilters[key] = checked.values[key];
      } else {
        droppedSharedFilterKeys.push(key);
        invalidFilterReasons.push(
          `${def.label || key} (${key}): ${checked.ok ? '取值已不在当前可选范围内' : checked.error}`,
        );
      }
    }

    // 3. Restore semantic missing code toggle & focused entity / variable
    const nextExcludeSemanticMissing = typeof replayContext.excludeSemanticMissing === 'boolean'
      ? replayContext.excludeSemanticMissing
      : prevSlice.excludeSemanticMissingDefault;
    const nextFocusedEntity = replayContext.focusedEntity !== undefined
      ? replayContext.focusedEntity
      : null;
    let nextSelectedVariable: SelectedVariableRef | null = null;
    if (nextFocusedEntity?.key === 'variable' && prevSlice.variableDictionary) {
      const matchedVar = prevSlice.variableDictionary.variables.find(
        (entry) => entry.name === nextFocusedEntity.value,
      );
      if (matchedVar) {
        nextSelectedVariable = {
          name: matchedVar.name,
          label: matchedVar.label,
          ...(matchedVar.group ? { group: matchedVar.group } : {}),
          ...(matchedVar.missingCodes
            ? { missingCodes: matchedVar.missingCodes.map((code) => code.code) }
            : {}),
        };
      }
    }

    // 4. Validate and restore target report card & card-level filters
    let targetCard: ReportStageCard | null = null;
    let missingReportId: string | undefined;
    let restoredReportId: string | null = null;
    const restoredCardFilters: Record<string, ReportFilterValue> = {};
    const droppedCardFilterKeys: string[] = [];

    if (replayContext.reportId) {
      targetCard = prevSlice.cards.find((card) => card.id === replayContext.reportId) ?? null;
      if (!targetCard) {
        missingReportId = replayContext.reportId;
        restoredReportId = null;
      } else {
        restoredReportId = targetCard.id;
        const cardDefs = Array.isArray(targetCard.filters) ? targetCard.filters : [];
        const subscribedSharedSet = new Set(targetCard.subscribesTo?.sharedFilters ?? []);
        const replaySharedMap = replayContext.sharedFilters ?? {};
        for (const [key, val] of Object.entries(replayContext.cardFilters ?? {})) {
          if (val === null || val === undefined) continue;
          const def = cardDefs.find((item) => item.key === key);
          if (!def) {
            if (
              subscribedSharedSet.has(key)
              && Object.prototype.hasOwnProperty.call(replaySharedMap, key)
            ) {
              continue;
            }
            droppedCardFilterKeys.push(key);
            continue;
          }
          const checked = validateReportFilterValues([def], { [key]: val });
          if (checked.ok && Object.prototype.hasOwnProperty.call(checked.values, key)) {
            restoredCardFilters[key] = checked.values[key];
          } else {
            droppedCardFilterKeys.push(key);
            invalidFilterReasons.push(
              `${targetCard.title} · ${def.label || key} (${key}): ${checked.ok ? '取值已失效' : checked.error}`,
            );
          }
        }
      }
    }

    // 5. Compare Analysis Index fingerprint
    const snapshotIndexFingerprint = replayContext.analysisIndexFingerprint ?? undefined;
    const currentIndexFingerprint = (
      (targetCard?.analysisIndexId
        ? prevSlice.analysisIndexes.find((idx) => idx.id === targetCard!.analysisIndexId)?.effectiveFingerprint
        : undefined)
      ?? prevSlice.analysisIndexFingerprint
      ?? prevSlice.analysisIndexes[0]?.effectiveFingerprint
      ?? targetCard?.analysisIndexFingerprint
      ?? null
    );
    const indexChanged = Boolean(
      snapshotIndexFingerprint
      && (
        (currentIndexFingerprint !== null && snapshotIndexFingerprint !== currentIndexFingerprint)
        || (currentIndexFingerprint === null && prevSlice.loadedOnce)
      ),
    );

    const hasDegradation = Boolean(
      missingStageViewId
      || missingReportId
      || droppedSharedFilterKeys.length > 0
      || droppedCardFilterKeys.length > 0
      || invalidFilterReasons.length > 0,
    );

    const restoredSummary: string[] = [];
    if (resolvedViewId) {
      const viewTitle = prevSlice.stageViews.find((v) => v.id === resolvedViewId)?.title ?? resolvedViewId;
      restoredSummary.push(`视角：${viewTitle}`);
    } else {
      restoredSummary.push(`分类：${resolvedCategory}`);
    }
    if (Object.keys(restoredSharedFilters).length > 0) {
      restoredSummary.push(`已恢复 ${Object.keys(restoredSharedFilters).length} 项共享筛选`);
    }
    if (nextFocusedEntity) {
      restoredSummary.push(`聚焦实体：${nextFocusedEntity.label ?? `${nextFocusedEntity.key}=${nextFocusedEntity.value}`}`);
    }
    if (restoredReportId && targetCard) {
      restoredSummary.push(`聚焦报表：${targetCard.title}`);
    }

    const status: ViewReplayStatus = hasDegradation
      ? 'degraded'
      : indexChanged
        ? 'index_changed'
        : 'exact';

    const banner: StageViewReplayBanner | null = status === 'exact'
      ? null
      : {
          id: nextId('view-replay'),
          status,
          sourceNodeId: options.sourceNodeId,
          ...(options.sourceNodeTitle ? { sourceNodeTitle: options.sourceNodeTitle } : {}),
          ...(snapshotIndexFingerprint ? { snapshotIndexFingerprint } : {}),
          currentIndexFingerprint,
          indexChanged,
          ...(missingStageViewId ? { missingStageViewId } : {}),
          ...(missingReportId ? { missingReportId } : {}),
          droppedSharedFilterKeys,
          droppedCardFilterKeys,
          invalidFilterReasons,
          restoredSummary,
          appliedAt: now,
        };

    const hasRestoredCardFilters = Object.keys(restoredCardFilters).length > 0;
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      activeStageViewId: resolvedViewId,
      category: resolvedCategory,
      sharedFilters: restoredSharedFilters,
      excludeSemanticMissing: nextExcludeSemanticMissing,
      focusedEntity: nextFocusedEntity,
      selectedVariable: nextSelectedVariable,
      focusedReportId: restoredReportId,
      ...(restoredReportId && hasRestoredCardFilters
        ? {
            filtersByReportId: {
              ...prev.filtersByReportId,
              [restoredReportId]: restoredCardFilters,
            },
            cards: prev.cards.map((card) => (
              card.id === restoredReportId ? { ...card, activeFilters: restoredCardFilters } : card
            )),
          }
        : {}),
      pendingViewReplay: null,
      viewReplayBanner: banner,
    })));

    const runReplayCardQueries = () => {
      if (options.refresh === false) return;
      const updatedSlice = get().getWorkspaceSlice(workspaceId);
      const queried = new Set<string>();
      if (restoredReportId && targetCard && isQueryableCardInternal(targetCard)) {
        queried.add(restoredReportId);
        void get().queryReportCard(workspaceId, restoredReportId, {
          ...(hasRestoredCardFilters ? { filters: restoredCardFilters } : {}),
          forceRefresh: indexChanged,
          client: options.client,
        });
      }
      const visible = resolveVisibleStageCards(updatedSlice);
      for (const card of visible) {
        if (queried.size >= 6) break;
        if (queried.has(card.id) || !isQueryableCardInternal(card) || card.status !== 'ready') continue;
        if (indexChanged || card.subscribesTo) {
          queried.add(card.id);
          void get().queryReportCard(workspaceId, card.id, {
            forceRefresh: indexChanged,
            client: options.client,
          });
        }
      }
    };

    const shouldProbeLiveIndex = options.probeLiveIndex === true
      || (options.probeLiveIndex !== false && options.refresh !== false);

    if (shouldProbeLiveIndex) {
      void get().probeWorkspaceStageIndex(workspaceId, {
        forceRefresh: true,
        client: options.client,
      }).then(
        (probeResult) => {
          if (replayGenerationByWorkspace.get(wsKey) !== replayGen) return;
          if (probeResult.ok) {
            get().applyCanvasViewReplay(workspaceId, replayContext, {
              ...options,
              probeLiveIndex: false,
            });
          } else {
            runReplayCardQueries();
          }
        },
        () => {
          if (replayGenerationByWorkspace.get(wsKey) !== replayGen) return;
          runReplayCardQueries();
        },
      );
    } else {
      runReplayCardQueries();
    }

    return {
      status,
      banner,
      restoredStageViewId: resolvedViewId,
      restoredCategory: resolvedCategory,
      restoredReportId,
      restoredSharedFilters,
      restoredCardFilters,
    };
  },

  dismissViewReplayBanner(workspaceId) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      viewReplayBanner: null,
    })));
  },

  seedCards(workspaceId, cards) {
    const normalized = cards
      .map((card) => normalizeReportStageCard(card))
      .filter((card): card is ReportStageCard => card !== null);
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      cards: mergeCardsPreservingState(normalized, prev),
    })));
  },

  seedStageState(workspaceId, patch) {
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      ...patch,
    })));
  },

  applyStageAction(workspaceId, rawAction, options = {}): ApplyStageActionResult {
    const now = Date.now();
    const slice = get().getWorkspaceSlice(workspaceId);

    if (options.eventId && slice.appliedEventIds[options.eventId]) {
      const existing = slice.actionLog.find((entry) => entry.id === options.eventId);
      return {
        applied: existing?.applied ?? true,
        duplicate: true,
        action: existing?.action,
        reportId: existing?.reportId,
        logEntry: existing ?? {
          id: options.eventId,
          action: 'duplicate',
          applied: true,
          summary: '已处理过该舞台动作',
          at: now,
        },
      };
    }

    // Allow direct `analysis-chart/1` chart payloads to normalize into `emit_composed_report`
    const rawRec = asRecord(rawAction);
    const candidate = rawRec?.schema_version === 'analysis-chart/1'
      ? normalizeChartToComposedReportAction(rawRec, { seq: options.seq })
      : unwrapStageActionEnvelope(rawAction);

    const registeredPackActions = options.registeredPackActions ?? getDomainStageActions();
    const candRec = asRecord(candidate);
    const targetReportIdForFilter = candRec?.action === 'set_report_filters' && typeof candRec.reportId === 'string'
      ? candRec.reportId.trim()
      : undefined;
    const filterDefs = targetReportIdForFilter
      ? resolveFilterDefsForReport(slice, targetReportIdForFilter)
      : undefined;
    const sharedFilterDefs = candRec?.action === 'set_shared_filters'
      ? resolveEffectiveSharedFilterDefs(slice)
      : undefined;

    const checked = validateStageAction(candidate, {
      registeredPackActions,
      ...(filterDefs ? { filterDefs } : {}),
      ...(sharedFilterDefs && sharedFilterDefs.length > 0 ? { sharedFilterDefs } : {}),
    });

    if (!checked.ok) {
      const actionLabel = typeof rawRec?.action === 'string' ? rawRec.action.trim() : 'unknown';
      const fallbackNotice = `舞台动作未通过只读安全校验（已降级为普通消息提示）：${checked.error}`;
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-fail'),
        action: actionLabel || 'invalid',
        applied: false,
        summary: `已拦截非法舞台动作（${actionLabel || 'unknown'}）`,
        fallbackNotice,
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
      };
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        fallbackNotices: [
          ...prev.fallbackNotices,
          { id: logEntry.id, message: fallbackNotice, action: actionLabel, at: now },
        ].slice(-MAX_FALLBACK_NOTICES),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      })));
      return { applied: false, action: actionLabel, fallbackNotice, logEntry };
    }

    const validated = checked.action;

    // Narrow namespaced domain-pack action (`<packId>:<actionName>`) first so TypeScript
    // narrows the remaining 4 discriminated base action variants cleanly.
    if ('packId' in validated) {
      const actionDef = registeredPackActions.find((def) => def.name === validated.action);
      const resolvedReportId = validated.reportId ?? actionDef?.targetReportId;
      const envelopeId = options.eventId ?? nextId('stage-pack');
      const envelope: PackStageActionEnvelope = {
        id: envelopeId,
        packId: validated.packId,
        action: validated.action,
        actionName: validated.actionName,
        ...(resolvedReportId ? { reportId: resolvedReportId } : {}),
        params: validated.params,
        receivedAt: now,
      };
      const logEntry: StageActionLogEntry = {
        id: envelopeId,
        action: validated.action,
        packId: validated.packId,
        ...(resolvedReportId ? { reportId: resolvedReportId } : {}),
        applied: true,
        summary: actionDef?.title
          ? `${actionDef.title}（${validated.action}）`
          : summarizeStageAction(validated.action, { reportId: resolvedReportId }),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
        params: validated.params,
      };

      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        packActionByPackId: { ...prev.packActionByPackId, [validated.packId]: envelope },
        ...(resolvedReportId
          ? { packActionByReportId: { ...prev.packActionByReportId, [resolvedReportId]: envelope } }
          : {}),
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      })));

      return {
        applied: true,
        action: validated.action,
        packId: validated.packId,
        ...(resolvedReportId ? { reportId: resolvedReportId } : {}),
        logEntry,
      };
    }

    if (validated.action === 'focus_report') {
      const targetCard = slice.cards.find((c) => c.id === validated.reportId);
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-focus'),
        action: validated.action,
        reportId: validated.reportId,
        applied: true,
        summary: summarizeStageAction(validated.action, {
          reportId: validated.reportId,
          title: targetCard?.title,
        }),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
      };
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const card = prev.cards.find((c) => c.id === validated.reportId);
        const hiddenByTab = card ? !cardMatchesStageCategory(card, prev.category) : prev.category !== 'overview';
        return {
          ...prev,
          focusedReportId: validated.reportId,
          ...(hiddenByTab ? { category: 'overview' as const } : {}),
          actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
          ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
        };
      }));
      return {
        applied: true,
        action: validated.action,
        reportId: validated.reportId,
        logEntry,
      };
    }

    if (validated.action === 'pin_report') {
      const targetCard = slice.cards.find((c) => c.id === validated.reportId);
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-pin'),
        action: validated.action,
        reportId: validated.reportId,
        applied: true,
        summary: summarizeStageAction(validated.action, {
          reportId: validated.reportId,
          title: targetCard?.title,
          pinned: validated.pinned,
        }),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
      };
      set((state) => updateSlice(state, workspaceId, (prev) => {
        const nextPinnedIds = validated.pinned
          ? [validated.reportId, ...prev.pinnedReportIds.filter((id) => id !== validated.reportId)]
          : prev.pinnedReportIds.filter((id) => id !== validated.reportId);
        return {
          ...prev,
          pinnedReportIds: nextPinnedIds,
          cards: prev.cards.map((c) => (c.id === validated.reportId ? { ...c, pinned: validated.pinned } : c)),
          actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
          ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
        };
      }));
      return {
        applied: true,
        action: validated.action,
        reportId: validated.reportId,
        logEntry,
      };
    }

    if (validated.action === 'set_report_filters') {
      const cleanFilters: Record<string, ReportFilterValue> = {};
      for (const [k, v] of Object.entries(validated.filters)) {
        if (v !== null && v !== undefined) {
          cleanFilters[k] = v;
        }
      }
      const targetCard = slice.cards.find((c) => c.id === validated.reportId);
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-filters'),
        action: validated.action,
        reportId: validated.reportId,
        applied: true,
        summary: summarizeStageAction(validated.action, {
          reportId: validated.reportId,
          title: targetCard?.title,
          filters: cleanFilters,
        }),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
        params: cleanFilters,
      };
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        filtersByReportId: { ...prev.filtersByReportId, [validated.reportId]: cleanFilters },
        agentUpdatedFilterReportIds: { ...prev.agentUpdatedFilterReportIds, [validated.reportId]: true },
        cards: prev.cards.map((c) => (
          c.id === validated.reportId ? { ...c, activeFilters: cleanFilters } : c
        )),
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      })));

      if (options.autoRefresh !== false) {
        void get().queryReportCard(workspaceId, validated.reportId, {
          filters: cleanFilters,
          forceRefresh: true,
          byAgent: true,
          client: options.client,
        });
      }

      return {
        applied: true,
        action: validated.action,
        reportId: validated.reportId,
        needsQueryRefresh: true,
        filters: cleanFilters,
        logEntry,
      };
    }

    if (validated.action === 'set_shared_filters') {
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-shared-filters'),
        action: validated.action,
        applied: true,
        summary: summarizeStageAction(validated.action, {
          filters: validated.filters,
          excludeSemanticMissing: validated.excludeSemanticMissing,
        }),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
        params: {
          ...validated.filters,
          ...(validated.excludeSemanticMissing !== undefined
            ? { excludeSemanticMissing: validated.excludeSemanticMissing }
            : {}),
        },
      };
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      })));
      void get().setSharedFilters(workspaceId, validated.filters, {
        replace: validated.replace === true,
        byAgent: true,
        ...(validated.excludeSemanticMissing !== undefined
          ? { excludeSemanticMissing: validated.excludeSemanticMissing }
          : {}),
        refresh: options.autoRefresh !== false,
        debounceMs: 0,
        client: options.client,
      });
      return {
        applied: true,
        action: validated.action,
        needsQueryRefresh: true,
        logEntry,
      };
    }

    if (validated.action === 'switch_stage_view') {
      const isBaseCategory = (BASE_STAGE_VIEWS as readonly string[]).includes(validated.stageViewId)
        || validated.stageViewId.startsWith('pack:');
      const matchedView = slice.stageViews.find((v) => v.id === validated.stageViewId);
      if (slice.loadedOnce && slice.stageViews.length > 0 && !isBaseCategory && !matchedView) {
        const fallbackNotice = `未找到声明的工作区视角「${validated.stageViewId}」，已忽略视角切换。`;
        const logEntry: StageActionLogEntry = {
          id: options.eventId ?? nextId('stage-view-miss'),
          action: validated.action,
          applied: false,
          summary: `未找到视角「${validated.stageViewId}」`,
          fallbackNotice,
          ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
          ...(options.seq !== undefined ? { seq: options.seq } : {}),
          at: now,
        };
        set((state) => updateSlice(state, workspaceId, (prev) => ({
          ...prev,
          actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
          fallbackNotices: [
            ...prev.fallbackNotices,
            { id: logEntry.id, message: fallbackNotice, action: validated.action, at: now },
          ].slice(-MAX_FALLBACK_NOTICES),
          ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
        })));
        return { applied: false, action: validated.action, fallbackNotice, logEntry };
      }

      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-view'),
        action: validated.action,
        applied: true,
        summary: summarizeStageAction(validated.action, {
          stageViewId: validated.stageViewId,
          stageViewTitle: matchedView?.title,
        }),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
        params: { stageViewId: validated.stageViewId },
      };
      get().setActiveStageView(workspaceId, validated.stageViewId, { byAgent: true });
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      })));
      return {
        applied: true,
        action: validated.action,
        logEntry,
      };
    }

    if (validated.action === 'focus_entity') {
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-entity'),
        action: validated.action,
        applied: true,
        summary: summarizeStageAction(validated.action, { entity: validated.entity }),
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
        ...(validated.entity ? { params: { key: validated.entity.key, value: validated.entity.value } } : {}),
      };
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      })));
      void get().setFocusedEntity(workspaceId, validated.entity, {
        byAgent: true,
        refresh: options.autoRefresh !== false,
        debounceMs: 0,
        client: options.client,
      });
      return {
        applied: true,
        action: validated.action,
        needsQueryRefresh: true,
        logEntry,
      };
    }

    // Remaining variant: `emit_composed_report`
    const report = validated.report;
    const reportId = report.id && REPORT_ID_RE.test(report.id)
      ? report.id
      : `artifact:composed-${options.seq ?? actionSeqCounter + 1}`;
    const normalizedCard = normalizeReportStageCard({
      id: reportId,
      kind: 'artifact',
      title: report.title,
      ...(report.subtitle ? { subtitle: report.subtitle } : {}),
      badge: report.badge || '会话产物',
      source: 'session_artifact',
      status: 'ready',
      pinned: options.pinEmitted === true,
      stale: false,
      blocks: report.blocks,
      ...(report.chart ? { chart: report.chart } : {}),
      ...(report.table ? { table: report.table } : {}),
      ...(report.provenance ? { provenance: report.provenance } : {}),
      updatedAt: now,
    });

    if (!normalizedCard) {
      const fallbackNotice = '会话组合报表卡片未通过安全归一化校验（已按 fail-closed 拦截）';
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-emit-fail'),
        action: validated.action,
        applied: false,
        summary: '已拦截非法组合报表载荷',
        fallbackNotice,
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
      };
      set((state) => updateSlice(state, workspaceId, (prev) => ({
        ...prev,
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        fallbackNotices: [
          ...prev.fallbackNotices,
          { id: logEntry.id, message: fallbackNotice, action: validated.action, at: now },
        ].slice(-MAX_FALLBACK_NOTICES),
      })));
      return { applied: false, action: validated.action, fallbackNotice, logEntry };
    }

    const logEntry: StageActionLogEntry = {
      id: options.eventId ?? nextId('stage-emit'),
      action: validated.action,
      reportId: normalizedCard.id,
      applied: true,
      summary: summarizeStageAction(validated.action, {
        reportId: normalizedCard.id,
        title: normalizedCard.title,
      }),
      ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
      ...(options.seq !== undefined ? { seq: options.seq } : {}),
      at: now,
    };

    set((state) => updateSlice(state, workspaceId, (prev) => {
      const existingPinned = prev.pinnedReportIds.includes(normalizedCard.id);
      const shouldPin = options.pinEmitted === true || existingPinned;
      const cardWithPin: ReportStageCard = { ...normalizedCard, pinned: shouldPin };
      const rest = prev.cards.filter((c) => c.id !== cardWithPin.id);
      const nextPinnedIds = shouldPin
        ? [cardWithPin.id, ...prev.pinnedReportIds.filter((id) => id !== cardWithPin.id)]
        : prev.pinnedReportIds;
      const hiddenByTab = !cardMatchesStageCategory(cardWithPin, prev.category);
      return {
        ...prev,
        cards: [cardWithPin, ...rest],
        pinnedReportIds: nextPinnedIds,
        ...(options.focusEmitted === true ? { focusedReportId: cardWithPin.id } : {}),
        ...(hiddenByTab && options.focusEmitted === true ? { category: 'overview' as const } : {}),
        actionLog: [...prev.actionLog, logEntry].slice(-MAX_ACTION_LOG),
        ...(options.eventId ? { appliedEventIds: { ...prev.appliedEventIds, [options.eventId]: true } } : {}),
      };
    }));

    return {
      applied: true,
      action: validated.action,
      reportId: normalizedCard.id,
      logEntry,
    };
  },

  ingestSessionLogEvents(workspaceId, logText, options = {}) {
    const events = extractStageEventsFromSessionLog(logText);
    for (const evt of events) {
      get().applyStageAction(workspaceId, evt.rawAction, {
        registeredPackActions: options.registeredPackActions,
        turnIndex: evt.turnIndex,
        seq: evt.seq,
        eventId: evt.id,
        autoRefresh: options.autoRefresh ?? false,
        client: options.client,
      });
    }
    return events;
  },

  recordCanvasHandoff(handoff) {
    set({
      lastCanvasHandoff: {
        ...handoff,
        at: Date.now(),
      },
    });
  },

  clearCanvasHandoff() {
    set({ lastCanvasHandoff: null });
  },

  reset() {
    for (const batch of pendingRefreshBatches.values()) {
      if (batch.timer !== null) {
        clearTimeout(batch.timer);
        batch.timer = null;
      }
      for (const w of batch.waiters.splice(0)) {
        w.resolve([]);
      }
    }
    pendingRefreshBatches.clear();
    inFlightIndexProbes.clear();
    replayGenerationByWorkspace.clear();
    dictQueryGenerationByWorkspace.clear();
    set({ byWorkspace: {}, lastCanvasHandoff: null });
  },
}));
