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
  PACK_STAGE_ACTION_NAME_RE,
  REPORT_ID_RE,
  STAGE_ACTION_SCHEMA_VERSION,
  STAGE_ACTION_TOOL_NAME,
  normalizeReportStageCard,
  validateStageAction,
  type DomainReportPresetDef,
  type DomainStageActionDef,
  type ReportFilterDef,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  getDomainReportPresets,
  getDomainStageActions,
} from './domain-extensions.ts';
import {
  workspaceReportsClient,
  type WorkspaceReportsClient,
} from './workspace-reports-client.ts';

export type StageCategory = 'overview' | 'presets' | 'artifacts' | `pack:${string}`;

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
  filters?: Record<string, string | number | boolean>;
  fallbackNotice?: string;
  logEntry: StageActionLogEntry;
}

export interface ExtractedSessionStageEvent {
  id: string;
  kind: 'stage_action' | 'analysis_chart';
  turnIndex: number;
  seq: number;
  toolName: string;
  rawAction: Record<string, unknown>;
  summary: string;
  reportId?: string;
}

export interface WorkspaceStageSlice {
  cards: ReportStageCard[];
  loading: boolean;
  loadedOnce: boolean;
  error: string | null;
  warnings: string[];
  category: StageCategory;
  focusedReportId: string | null;
  pinnedReportIds: string[];
  filtersByReportId: Record<string, Record<string, string | number | boolean>>;
  agentUpdatedFilterReportIds: Record<string, boolean>;
  selectedRowsByReportId: Record<string, number[]>;
  queryLoadingByReportId: Record<string, boolean>;
  queryErrorByReportId: Record<string, string | null>;
  packActionByReportId: Record<string, PackStageActionEnvelope>;
  packActionByPackId: Record<string, PackStageActionEnvelope>;
  citedReports: CitedReportChip[];
  actionLog: StageActionLogEntry[];
  fallbackNotices: StageFallbackNotice[];
  appliedEventIds: Record<string, boolean>;
}

const UNBOUND_KEY = '__unbound__';
const MAX_ACTION_LOG = 60;
const MAX_FALLBACK_NOTICES = 6;
const MAX_CITED_REPORTS = 8;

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
    focusedReportId: null,
    pinnedReportIds: [],
    filtersByReportId: {},
    agentUpdatedFilterReportIds: {},
    selectedRowsByReportId: {},
    queryLoadingByReportId: {},
    queryErrorByReportId: {},
    packActionByReportId: {},
    packActionByPackId: {},
    citedReports: [],
    actionLog: [],
    fallbackNotices: [],
    appliedEventIds: {},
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
  details: { reportId?: string; title?: string; pinned?: boolean; filters?: Record<string, unknown> },
): string {
  switch (actionName) {
    case 'focus_report':
      return `聚焦报表「${details.title || details.reportId || ''}」`;
    case 'pin_report':
      return `${details.pinned === false ? '取消置顶' : '置顶'}报表「${details.title || details.reportId || ''}」`;
    case 'set_report_filters': {
      const pairs = Object.entries(details.filters ?? {})
        .slice(0, 3)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ');
      return `更新报表「${details.title || details.reportId || ''}」筛选${pairs ? `（${pairs}）` : ''}`;
    }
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
      events.push({
        id: `${sessionId || 'log'}:stage:${seq}`,
        kind: 'stage_action',
        turnIndex,
        seq,
        toolName: toolName || STAGE_ACTION_TOOL_NAME,
        rawAction: parsed,
        summary: summarizeStageAction(actionName, {
          reportId,
          title,
          pinned: typeof parsed.pinned === 'boolean' ? parsed.pinned : undefined,
          filters: asRecord(parsed.filters) ?? undefined,
        }),
        ...(reportId ? { reportId } : {}),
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

/** Build a concise `CitedReportChip` from a `ReportStageCard`, active filters, and optional selected rows. */
export function buildReportCitationChip(
  card: ReportStageCard,
  options?: {
    activeFilters?: Record<string, unknown>;
    selectedRowIndices?: readonly number[];
  },
): Omit<CitedReportChip, 'citedAt'> {
  const filters = options?.activeFilters ?? card.activeFilters ?? {};
  const filterParts = Object.entries(filters)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .slice(0, 6)
    .map(([k, v]) => {
      const def = card.filters?.find((f) => f.key === k);
      const label = def?.label || k;
      return `${label}=${String(v)}`;
    });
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
  focusReport: (workspaceId: string | null, reportId: string | null) => void;
  togglePinReport: (workspaceId: string | null, reportId: string, pinned?: boolean) => void;
  setReportFilters: (
    workspaceId: string | null,
    reportId: string,
    filters: Record<string, string | number | boolean>,
    options?: { byAgent?: boolean; refresh?: boolean; client?: WorkspaceReportsClient },
  ) => Promise<void>;
  toggleSelectedRow: (workspaceId: string | null, reportId: string, rowIndex: number) => void;
  clearSelectedRows: (workspaceId: string | null, reportId: string) => void;
  citeReport: (workspaceId: string | null, chip: Omit<CitedReportChip, 'citedAt'>) => void;
  removeCitedReport: (workspaceId: string | null, reportId: string) => void;
  clearCitedReports: (workspaceId: string | null) => void;
  dismissFallbackNotice: (workspaceId: string | null, id: string) => void;
  seedCards: (workspaceId: string | null, cards: readonly ReportStageCard[]) => void;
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
      return {
        ...prev,
        loading: false,
        loadedOnce: true,
        error: null,
        warnings: result.warnings,
        cards: mergeCardsPreservingState(result.cards, prev),
      };
    }));
  },

  async queryReportCard(workspaceId, reportId, options = {}) {
    const client = options.client ?? workspaceReportsClient;
    const prevSlice = get().getWorkspaceSlice(workspaceId);
    const effectiveFilters = options.filters ?? prevSlice.filtersByReportId[reportId];

    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      queryLoadingByReportId: { ...prev.queryLoadingByReportId, [reportId]: true },
      queryErrorByReportId: { ...prev.queryErrorByReportId, [reportId]: null },
    })));

    const result = await client.queryReport({
      workspaceId,
      reportId,
      ...(effectiveFilters !== undefined ? { filters: effectiveFilters } : {}),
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
            [reportId]: updatedCard.activeFilters as Record<string, string | number | boolean>,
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
      focusedReportId: null,
    })));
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

  seedCards(workspaceId, cards) {
    const normalized = cards
      .map((card) => normalizeReportStageCard(card))
      .filter((card): card is ReportStageCard => card !== null);
    set((state) => updateSlice(state, workspaceId, (prev) => ({
      ...prev,
      cards: mergeCardsPreservingState(normalized, prev),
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

    const checked = validateStageAction(candidate, {
      registeredPackActions,
      ...(filterDefs ? { filterDefs } : {}),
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
      const cleanFilters: Record<string, string | number | boolean> = {};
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
        summary: '已更新工作区共享舞台筛选口径',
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
      return {
        applied: true,
        action: validated.action,
        needsQueryRefresh: true,
        logEntry,
      };
    }

    if (validated.action === 'switch_stage_view') {
      const logEntry: StageActionLogEntry = {
        id: options.eventId ?? nextId('stage-view'),
        action: validated.action,
        applied: true,
        summary: `已切换工作区报表视角：${validated.stageViewId}`,
        ...(options.turnIndex !== undefined ? { turnIndex: options.turnIndex } : {}),
        ...(options.seq !== undefined ? { seq: options.seq } : {}),
        at: now,
        params: { stageViewId: validated.stageViewId },
      };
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
        summary: validated.entity
          ? `已聚焦实体：${validated.entity.label ?? `${validated.entity.key}=${validated.entity.value}`}`
          : '已清除当前聚焦实体',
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
    set({ byWorkspace: {}, lastCanvasHandoff: null });
  },
}));
