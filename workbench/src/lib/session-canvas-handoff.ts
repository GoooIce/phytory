/**
 * Bidirectional explicit handoff between 3-pane Session Mode and 2D Canvas Mode (ADR-0016, Slice 4).
 *
 * Guarantees:
 * - Session Mode linear turns NEVER auto-write to the canvas.
 * - Sending a Workspace Report Stage card creates a schema-compliant, deduplicated static
 *   Composed View Node (`组合视图节点`) rendered via headless `<CopilotSurface>` with read-only
 *   provenance metadata and zero third-party framework branding.
 * - Sending a Session Mode turn creates a deduplicated completed Thought Node (`思维节点`)
 *   carrying `dshSessionId` / `importSessionId` / `importTurn` provenance without importing
 *   unchosen turns.
 * - Continuing a Canvas node in Session Mode aligns workspace + session ID while leaving
 *   canvas `projectId`, `selectedId`, `selectedIds`, and `viewport` untouched.
 */
import {
  readCanvasViewDeclaration,
  type CanvasViewComponent,
  type CanvasViewDeclaration,
} from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import {
  PACK_ID_RE,
  REPORT_ID_RE,
  canonicalizeReportFilters,
  validateCanvasReplayContext,
  type CanvasReplayContext,
  type FocusedEntityRef,
  type ReportFilterValue,
  type ReportStageBlock,
  type ReportStageCard,
  type ReportStageTable,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  canvasViewNodeId,
  savedCanvasView,
  type SavedCanvasView,
  type SessionReportHandoffProvenance,
} from './canvas-composed-view.ts';
import { decodeGraph, type AnalysisChartCandidate, type WorkbenchNode } from './model.ts';
import { resolveNodeSessionId } from './node-action-policy.ts';
import { referenceCanvasSession } from './session-associations.ts';
import { rememberImportedSessionTitleForProject } from './session-copies.ts';
import {
  defaultPresentationModeStore,
  enterStagePresentationForSlice,
  type PresentationModeStore,
} from './isolated-panel-coordinator.ts';
import { sanitizeSharedFilterPatchValue } from './session-stage/stage-filtering.ts';
import {
  useSessionStageStore,
  type SessionStageStoreApi,
  type StageViewReplayBanner,
  type ViewReplayStatus,
  type WorkspaceStageSlice,
} from './session-stage-store.ts';
import { evidenceForTurn, identityForTurn, type SessionTurn } from './session-turns.ts';
import { placeCanvasNodes, useWorkbench } from '../store.ts';

export interface SessionCanvasHandoffPorts {
  workbenchStore?: Pick<typeof useWorkbench, 'getState' | 'setState'>;
  stageStore?: Pick<SessionStageStoreApi, 'getState'>;
}

export type CanvasHandoffFailureReason =
  | 'read-only'
  | 'presentation'
  | 'switching-project'
  | 'no-project'
  | 'invalid-report'
  | 'invalid-turn';

export interface CanvasHandoffResult {
  ok: boolean;
  reason?: CanvasHandoffFailureReason;
  message?: string;
  nodeId?: string;
  deduplicated?: boolean;
  restored?: boolean;
  kind?: 'composed-view' | 'thought';
}

export interface SendReportToCanvasOptions extends SessionCanvasHandoffPorts {
  sessionId?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  activeFilters?: Record<string, unknown>;
  stageViewId?: string | null;
  sharedFilters?: Record<string, unknown>;
  focusedEntity?: FocusedEntityRef | null;
  excludeSemanticMissing?: boolean;
  analysisIndexFingerprint?: string | null;
}

export interface SendTurnToCanvasOptions extends SessionCanvasHandoffPorts {
  sessionTitle?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  stageViewId?: string | null;
  reportId?: string | null;
  sharedFilters?: Record<string, unknown>;
  cardFilters?: Record<string, unknown>;
  focusedEntity?: FocusedEntityRef | null;
  excludeSemanticMissing?: boolean;
  analysisIndexFingerprint?: string | null;
}

export interface ReportHandoffDedupeOptions {
  workspaceId?: string | null;
  activeFilters?: Record<string, unknown>;
  stageViewId?: string | null;
  sharedFilters?: Record<string, unknown>;
  focusedEntity?: FocusedEntityRef | null;
  excludeSemanticMissing?: boolean;
  analysisIndexFingerprint?: string | null;
}

export type ContinueInSessionFailureReason =
  | 'read-only'
  | 'presentation'
  | 'switching-project'
  | 'not-found'
  | 'archived'
  | 'no-session';

export interface ContinueInSessionResult {
  ok: boolean;
  reason?: ContinueInSessionFailureReason;
  message?: string;
  nodeId?: string;
  sessionId: string | null;
  workspaceId: string | null;
}

export type ReplayNodeViewFailureReason =
  | 'read-only'
  | 'presentation'
  | 'switching-project'
  | 'not-found'
  | 'archived'
  | 'no-replay-context';

export interface ReplayNodeViewOptions extends SessionCanvasHandoffPorts {
  refresh?: boolean;
  probeLiveIndex?: boolean;
  /** Enter Workspace Report Stage Presentation Mode immediately after restoring replay context (ADR-0022). */
  presentationMode?: boolean;
  /** Optional sanitized notice shown in the Presentation Mode top strip. */
  presentationNotice?: string | null;
  /** Optional isolated Presentation Mode store for testing (defaults to `defaultPresentationModeStore`). */
  presentationStore?: PresentationModeStore;
}

export interface ReplayNodeViewResult {
  ok: boolean;
  reason?: ReplayNodeViewFailureReason;
  message?: string;
  nodeId?: string;
  workspaceId: string | null;
  sessionId: string | null;
  replayContext?: CanvasReplayContext;
  status?: ViewReplayStatus;
  banner?: StageViewReplayBanner | null;
  presentationMode?: boolean;
}

const MAX_COMPOSED_COMPONENTS = 64;
const MAX_COMPONENT_MARKDOWN = 16_000;
const MAX_COMPONENT_TITLE = 256;
const MAX_TABLE_PREVIEW_ROWS = 40;
const MAX_MD_TABLE_ROWS = 20;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeNonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeIdSegment(raw: string, fallback = 'item', maxLen = 64): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '');
  const base = cleaned || fallback;
  return base.slice(0, maxLen);
}

function shortStableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function cleanActiveFilters(filters: unknown): Record<string, unknown> | undefined {
  const rec = asRecord(filters);
  if (!rec) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(rec).sort()) {
    const val = rec[key];
    if (val === undefined || val === null || val === '') continue;
    out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeReplayFiltersMap(raw: unknown): Record<string, ReportFilterValue> | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const out: Record<string, ReportFilterValue> = {};
  for (const key of Object.keys(rec).sort()) {
    const cleaned = sanitizeSharedFilterPatchValue(rec[key]);
    if (cleaned !== null) out[key] = cleaned;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function stripSharedOnlyCardFilters(
  rawCardFilters: Record<string, unknown> | undefined,
  card: Pick<ReportStageCard, 'filters' | 'subscribesTo'> | undefined,
  sharedFilters: Record<string, ReportFilterValue> | undefined,
): Record<string, unknown> | undefined {
  if (!rawCardFilters) return undefined;
  const declaredCardFilterKeys = new Set(
    Array.isArray(card?.filters) ? card.filters.map((f) => f.key) : [],
  );
  const subscribedSharedKeys = new Set(card?.subscribesTo?.sharedFilters ?? []);
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawCardFilters)) {
    const isSharedOnly = !declaredCardFilterKeys.has(key)
      && (
        subscribedSharedKeys.has(key)
        || Boolean(sharedFilters && Object.prototype.hasOwnProperty.call(sharedFilters, key))
      );
    if (!isSharedOnly) {
      filtered[key] = value;
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

function sanitizeFocusedEntity(raw: unknown): FocusedEntityRef | null | undefined {
  if (raw === null) return null;
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const key = normalizeNonEmpty(rec.key);
  const value = normalizeNonEmpty(rec.value);
  if (!key || !value) return undefined;
  const label = normalizeNonEmpty(rec.label);
  return { key, value, ...(label ? { label } : {}) };
}

function resolveStageSliceForCapture(
  workspaceId: string | undefined,
  stageStore: Pick<SessionStageStoreApi, 'getState'> = useSessionStageStore,
): WorkspaceStageSlice | null {
  if (!workspaceId) return null;
  const store = stageStore.getState();
  const slice = store.getWorkspaceSlice(workspaceId);
  const hasState = Boolean(
    slice.loadedOnce
    || slice.activeStageViewId
    || slice.focusedReportId
    || slice.focusedEntity
    || slice.selectedVariable
    || slice.analysisIndexFingerprint
    || slice.analysisIndexes.length > 0
    || Object.keys(slice.sharedFilters).length > 0
    || Object.keys(slice.filtersByReportId).length > 0
    || slice.excludeSemanticMissing !== slice.excludeSemanticMissingDefault
    || slice.stageViews.length > 0
    || slice.category !== 'overview',
  );
  return hasState ? slice : null;
}

function buildCanvasReplayContext(params: {
  workspaceId?: string | null;
  stageSlice?: WorkspaceStageSlice | null;
  card?: ReportStageCard;
  stageViewId?: string | null;
  reportId?: string | null;
  packId?: string | null;
  analysisIndexFingerprint?: string | null;
  excludeSemanticMissing?: boolean;
  sharedFilters?: Record<string, unknown>;
  cardFilters?: Record<string, unknown>;
  focusedEntity?: FocusedEntityRef | null;
  sourceSessionId?: string | null;
  capturedAt: string;
}): CanvasReplayContext | undefined {
  const workspaceId = normalizeNonEmpty(params.workspaceId);
  if (!workspaceId) return undefined;

  const slice = params.stageSlice ?? null;
  const card = params.card;

  const rawStageViewId = normalizeNonEmpty(params.stageViewId)
    ?? normalizeNonEmpty(slice?.activeStageViewId)
    ?? normalizeNonEmpty(card?.stageViewId)
    ?? (slice && (slice.stageViews.length > 0 || slice.category !== 'overview')
      ? normalizeNonEmpty(slice.category)
      : undefined);
  const stageViewId = rawStageViewId && REPORT_ID_RE.test(rawStageViewId) ? rawStageViewId : undefined;

  const rawReportId = normalizeNonEmpty(params.reportId)
    ?? normalizeNonEmpty(card?.id)
    ?? normalizeNonEmpty(slice?.focusedReportId);
  const reportId = rawReportId && REPORT_ID_RE.test(rawReportId) ? rawReportId : undefined;

  const rawPackId = normalizeNonEmpty(params.packId) ?? normalizeNonEmpty(card?.packId);
  const packId = rawPackId && PACK_ID_RE.test(rawPackId) ? rawPackId : undefined;

  const analysisIndexFingerprint = normalizeNonEmpty(params.analysisIndexFingerprint)
    ?? normalizeNonEmpty(card?.analysisIndexFingerprint)
    ?? normalizeNonEmpty(slice?.analysisIndexFingerprint)
    ?? normalizeNonEmpty(slice?.analysisIndexes?.[0]?.effectiveFingerprint);

  const excludeSemanticMissing = typeof params.excludeSemanticMissing === 'boolean'
    ? params.excludeSemanticMissing
    : (typeof card?.excludeSemanticMissing === 'boolean'
      ? card.excludeSemanticMissing
      : (typeof slice?.excludeSemanticMissing === 'boolean' ? slice.excludeSemanticMissing : undefined));

  const sharedFilters = sanitizeReplayFiltersMap(
    params.sharedFilters !== undefined ? params.sharedFilters : slice?.sharedFilters,
  );
  const rawCardFilters = params.cardFilters !== undefined
    ? params.cardFilters
    : (reportId && slice?.filtersByReportId?.[reportId] ? slice.filtersByReportId[reportId] : card?.activeFilters);
  const cardFilters = sanitizeReplayFiltersMap(
    stripSharedOnlyCardFilters(rawCardFilters, card, sharedFilters),
  );

  const focusedEntity = sanitizeFocusedEntity(
    params.focusedEntity !== undefined
      ? params.focusedEntity
      : (slice?.focusedEntity
        ?? card?.focusedEntity
        ?? (slice?.selectedVariable
          ? {
              key: 'variable',
              value: slice.selectedVariable.name,
              label: `${slice.selectedVariable.name} · ${slice.selectedVariable.label}`,
            }
          : undefined)),
  );

  const sourceSessionId = normalizeNonEmpty(params.sourceSessionId);

  const candidate: Record<string, unknown> = {
    version: 1,
    workspaceId,
    capturedAt: params.capturedAt,
    ...(stageViewId ? { stageViewId } : {}),
    ...(reportId ? { reportId } : {}),
    ...(packId ? { packId } : {}),
    ...(analysisIndexFingerprint ? { analysisIndexFingerprint } : {}),
    ...(excludeSemanticMissing !== undefined ? { excludeSemanticMissing } : {}),
    ...(sharedFilters ? { sharedFilters } : {}),
    ...(cardFilters ? { cardFilters } : {}),
    ...(focusedEntity !== undefined && focusedEntity !== null ? { focusedEntity } : {}),
    ...(sourceSessionId ? { sourceSessionId } : {}),
  };

  const checked = validateCanvasReplayContext(candidate);
  return checked.ok ? checked.context : undefined;
}

/**
 * Resolve a validated immutable `CanvasReplayContext` from either a Composed View Node
 * (ADR-0020 `handoffProvenance.replayContext` or legacy ADR-0016 `handoffProvenance`)
 * or a Thought Node carrying `node.data.replayContext`.
 */
export function resolveNodeReplayContext(
  node: WorkbenchNode | null | undefined,
  fallbackWorkspaceId?: string | null,
): CanvasReplayContext | null {
  if (!node) return null;

  const view = node.data.canvasResearchView !== undefined
    ? savedCanvasView(node.data.canvasResearchView)
    : null;
  const prov = view?.handoffProvenance;
  if (prov?.replayContext) {
    const checked = validateCanvasReplayContext(prov.replayContext);
    if (checked.ok) return checked.context;
  }

  if (node.data.replayContext) {
    const checked = validateCanvasReplayContext(node.data.replayContext);
    if (checked.ok) return checked.context;
  }

  // Backward-compatible synthesis for legacy ADR-0016 Composed View Nodes
  if (prov && prov.kind === 'workspace-report-stage') {
    const ws = normalizeNonEmpty(prov.workspaceId) ?? normalizeNonEmpty(fallbackWorkspaceId);
    if (!ws) return null;
    const synthesized = buildCanvasReplayContext({
      workspaceId: ws,
      stageViewId: prov.stageViewId,
      reportId: prov.reportId,
      packId: prov.packId,
      analysisIndexFingerprint: prov.analysisIndexFingerprint,
      excludeSemanticMissing: prov.excludeSemanticMissing,
      sharedFilters: prov.sharedFilters,
      cardFilters: prov.activeFilters,
      focusedEntity: prov.focusedEntity,
      sourceSessionId: prov.sessionId ?? view?.sourceSessionId,
      capturedAt: normalizeNonEmpty(prov.sentAt) ?? normalizeNonEmpty(node.data.createdAt) ?? new Date(0).toISOString(),
    });
    return synthesized ?? null;
  }

  return null;
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.replace(/[\r\n]+/g, ' ').trim();
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|');
}

function normalizeTablePayload(raw: unknown): {
  columns: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
  markdown: string;
} | null {
  const rec = asRecord(raw);
  if (!rec || !Array.isArray(rec.columns) || !Array.isArray(rec.rows)) return null;
  const columns = rec.columns.map((col) => formatCell(col)).filter(Boolean);
  if (columns.length === 0) return null;

  const rawRows = rec.rows as ReportStageTable['rows'];
  const normalizedRows: string[][] = [];
  for (const row of rawRows.slice(0, MAX_TABLE_PREVIEW_ROWS)) {
    if (Array.isArray(row)) {
      normalizedRows.push(columns.map((_, idx) => formatCell(row[idx])));
    } else if (row && typeof row === 'object') {
      const rowRec = row as Record<string, unknown>;
      normalizedRows.push(columns.map((col) => formatCell(rowRec[col])));
    }
  }
  const totalRows = typeof rec.totalRows === 'number' && Number.isFinite(rec.totalRows)
    ? Math.max(normalizedRows.length, rec.totalRows)
    : rawRows.length;
  const truncated = rec.truncated === true || rawRows.length > normalizedRows.length;

  const mdRows = normalizedRows.slice(0, MAX_MD_TABLE_ROWS);
  const headerLine = `| ${columns.map(escapeMdCell).join(' | ')} |`;
  const sepLine = `| ${columns.map(() => '---').join(' | ')} |`;
  const bodyLines = mdRows.map((row) => `| ${row.map(escapeMdCell).join(' | ')} |`);
  const footer = totalRows > mdRows.length
    ? `\n\n_已截取前 ${mdRows.length} 行（共 ${totalRows} 行）_`
    : '';
  const markdown = `${[headerLine, sepLine, ...bodyLines].join('\n')}${footer}`.slice(0, MAX_COMPONENT_MARKDOWN);

  return {
    columns,
    rows: normalizedRows,
    totalRows,
    truncated,
    markdown,
  };
}

function summarizeChartPayload(payload: unknown, fallbackTitle: string): string {
  const rec = asRecord(payload);
  if (!rec) return fallbackTitle;
  const flintSpec = asRecord(rec.flint_spec);
  const chartSpec = asRecord(flintSpec?.chart_spec);
  const dataObj = asRecord(flintSpec?.data);
  const chartType = normalizeNonEmpty(chartSpec?.chartType) ?? 'chart';
  const title = normalizeNonEmpty(rec.title) ?? fallbackTitle;
  const subtitle = normalizeNonEmpty(rec.subtitle);
  const points = Array.isArray(dataObj?.values) ? dataObj.values.length : 0;
  const parts = [`**${title}**（${chartType}，${points} 条数据点）`];
  if (subtitle) parts.push(subtitle);
  return parts.join('\n\n').slice(0, MAX_COMPONENT_MARKDOWN);
}

function resolveBlocksForHandoff(card: ReportStageCard): ReportStageBlock[] {
  const existing = Array.isArray(card.blocks) ? [...card.blocks] : [];
  const hasChartBlock = existing.some((b) => b.kind === 'chart');
  const hasTableBlock = existing.some((b) => b.kind === 'table');

  if (card.chart && !hasChartBlock) {
    existing.unshift({
      id: 'chart-primary',
      kind: 'chart',
      title: card.title,
      payload: card.chart,
    });
  }
  if (card.table && !hasTableBlock) {
    existing.push({
      id: 'table-primary',
      kind: 'table',
      title: card.title,
      payload: card.table as unknown as Record<string, unknown>,
    });
  }
  return existing;
}

function uniqueComponentId(rawId: string, used: Set<string>, fallbackPrefix: string): string {
  const base = sanitizeIdSegment(rawId, fallbackPrefix, 120);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  const candidate = `${base}-${suffix}`;
  used.add(candidate);
  return candidate;
}

function buildProvenanceMarkdown(
  card: ReportStageCard,
  provenance: SessionReportHandoffProvenance,
): string {
  const lines: string[] = [
    `- 报表来源：${card.badge || card.source}（\`${card.id}\`）`,
  ];
  if (provenance.workspaceId) lines.push(`- 所属工作区：\`${provenance.workspaceId}\``);
  if (provenance.stageViewId ?? provenance.replayContext?.stageViewId) {
    lines.push(`- 激活视角：\`${provenance.stageViewId ?? provenance.replayContext?.stageViewId}\``);
  }
  if (provenance.packId) lines.push(`- 领域包：\`${provenance.packId}\``);
  if (provenance.presetPath) lines.push(`- 预设配置：\`${provenance.presetPath}\``);
  if (provenance.sourcePath) lines.push(`- 数据文件：\`${provenance.sourcePath}\``);
  if (provenance.endpoint) lines.push(`- 只读端点：\`${provenance.endpoint}\``);
  if (provenance.sessionId) lines.push(`- 来源会话：\`${provenance.sessionId}\``);
  const sharedFilters = provenance.sharedFilters ?? provenance.replayContext?.sharedFilters;
  if (sharedFilters && Object.keys(sharedFilters).length > 0) {
    const sharedSummary = Object.entries(sharedFilters)
      .slice(0, 8)
      .map(([k, v]) => `${k}=${formatCell(v)}`)
      .join(' · ');
    lines.push(`- 共享筛选口径：${sharedSummary}`);
  }
  const focusedEntity = provenance.focusedEntity ?? provenance.replayContext?.focusedEntity;
  if (focusedEntity) {
    lines.push(`- 聚焦实体：${focusedEntity.label ?? `${focusedEntity.key}=${focusedEntity.value}`}`);
  }
  const excludeMissing = provenance.excludeSemanticMissing ?? provenance.replayContext?.excludeSemanticMissing;
  if (typeof excludeMissing === 'boolean') {
    lines.push(`- 语义缺失码口径：${excludeMissing ? '已排除语义缺失码' : '保留原始语义缺失码'}`);
  }
  if (provenance.activeFilters && Object.keys(provenance.activeFilters).length > 0) {
    const filterSummary = Object.entries(provenance.activeFilters)
      .slice(0, 8)
      .map(([k, v]) => `${k}=${formatCell(v)}`)
      .join(' · ');
    lines.push(`- 筛选条件：${filterSummary}`);
  }
  const idxFp = provenance.analysisIndexFingerprint ?? provenance.replayContext?.analysisIndexFingerprint;
  if (idxFp) {
    lines.push(`- 分析索引库指纹：\`${idxFp.slice(0, 32)}\``);
  }
  if (provenance.fingerprint) {
    lines.push(`- 数据指纹：\`${provenance.fingerprint.slice(0, 32)}\``);
  }
  lines.push('- 投影边界：只读组合视图投影，不替代原始数据源或科研存证账本。');
  return lines.join('\n').slice(0, MAX_COMPONENT_MARKDOWN);
}

/** Build a deterministic deduplication key for a Workspace Report Stage card handoff. */
export function buildReportHandoffDedupeKey(
  card: Pick<
    ReportStageCard,
    'id' | 'fingerprint' | 'activeFilters' | 'stageViewId' | 'analysisIndexFingerprint' | 'excludeSemanticMissing' | 'focusedEntity'
  >,
  options?: ReportHandoffDedupeOptions,
): string {
  const ws = normalizeNonEmpty(options?.workspaceId) ?? '';
  const reportId = card.id.trim();
  const fp = normalizeNonEmpty(card.fingerprint) ?? '';
  const filters = cleanActiveFilters(options?.activeFilters ?? card.activeFilters);
  const filtersKey = filters ? canonicalizeReportFilters(filters) : '';

  const stageViewId = normalizeNonEmpty(options?.stageViewId ?? card.stageViewId);
  const idxFp = normalizeNonEmpty(options?.analysisIndexFingerprint ?? card.analysisIndexFingerprint);
  const shared = sanitizeReplayFiltersMap(options?.sharedFilters);
  const entity = sanitizeFocusedEntity(
    options?.focusedEntity !== undefined ? options.focusedEntity : card.focusedEntity,
  );
  const excludeMissing = typeof options?.excludeSemanticMissing === 'boolean'
    ? options.excludeSemanticMissing
    : card.excludeSemanticMissing;

  const hasLinkedDimensions = Boolean(
    stageViewId
    || idxFp
    || (shared && Object.keys(shared).length > 0)
    || entity
    || excludeMissing === false,
  );
  if (!hasLinkedDimensions) {
    return JSON.stringify([ws, reportId, fp, filtersKey]);
  }
  return JSON.stringify([
    ws,
    reportId,
    fp,
    filtersKey,
    stageViewId ?? '',
    idxFp ?? '',
    shared ? canonicalizeReportFilters(shared) : '',
    entity ? `${entity.key}=${entity.value}` : '',
    excludeMissing === false ? 'raw' : 'excl',
  ]);
}

/** Find an active (non-archived, non-hidden) Composed View Node already created from this report card. */
export function findExistingReportHandoffNode(
  nodes: readonly WorkbenchNode[],
  card: Pick<
    ReportStageCard,
    'id' | 'fingerprint' | 'activeFilters' | 'stageViewId' | 'analysisIndexFingerprint' | 'excludeSemanticMissing' | 'focusedEntity'
  >,
  options?: ReportHandoffDedupeOptions,
): WorkbenchNode | undefined {
  const dedupeKey = buildReportHandoffDedupeKey(card, options);
  const reportId = card.id.trim();
  const fp = normalizeNonEmpty(card.fingerprint);
  const targetWs = normalizeNonEmpty(options?.workspaceId);
  const targetIdxFp = normalizeNonEmpty(options?.analysisIndexFingerprint ?? card.analysisIndexFingerprint);
  const targetShared = sanitizeReplayFiltersMap(options?.sharedFilters);
  const targetEntity = sanitizeFocusedEntity(
    options?.focusedEntity !== undefined ? options.focusedEntity : card.focusedEntity,
  );

  return nodes.find((node) => {
    if (node.data.archived || node.data.canvasResearchView === undefined) return false;
    const view = savedCanvasView(node.data.canvasResearchView);
    if (!view || view.hidden === true) return false;
    const prov = view.handoffProvenance;
    if (!prov || prov.kind !== 'workspace-report-stage') return false;
    if (prov.dedupeKey === dedupeKey) return true;
    // Fallback match when both have no fingerprint/filters/linked context and match workspace + reportId
    if (
      !fp
      && !prov.fingerprint
      && !targetIdxFp
      && !prov.analysisIndexFingerprint
      && !targetShared
      && !prov.sharedFilters
      && !targetEntity
      && !prov.focusedEntity
      && !cleanActiveFilters(options?.activeFilters ?? card.activeFilters)
      && !cleanActiveFilters(prov.activeFilters)
      && prov.reportId === reportId
      && (prov.workspaceId ?? undefined) === targetWs
    ) {
      return true;
    }
    return false;
  });
}

/** Find an existing Thought Node on the canvas matching a given `dsh` session turn. */
export function findExistingTurnHandoffNode(
  nodes: readonly WorkbenchNode[],
  sessionId: string | null | undefined,
  turn: Pick<SessionTurn, 'index' | 'turn' | 'requestId' | 'userMessageId' | 'startSeq'>,
  options?: { includeRemoved?: boolean },
): WorkbenchNode | undefined {
  const sid = normalizeNonEmpty(sessionId);
  if (!sid) return undefined;
  const identity = identityForTurn(turn, sid);
  const expectedTurnNumber = turn.turn ?? turn.index;

  return nodes.find((node) => {
    if (node.data.archived || node.data.canvasResearchView !== undefined) return false;
    if (!options?.includeRemoved && node.data.sessionCopyRemoved === true) return false;

    if (identity) {
      const existingIdentity = node.data.canvasAnswer ?? node.data.importIdentity;
      if (existingIdentity?.sourceId === identity.sourceId) return true;
    }

    if (node.data.importSessionId === sid) {
      if (node.data.importTurn !== undefined && node.data.importTurn === expectedTurnNumber) return true;
      if (node.data.importTurnIndex !== undefined && node.data.importTurnIndex === turn.index) return true;
    }

    if (
      node.data.dshSessionId === sid
      && turn.startSeq !== undefined
      && node.data.dshTurnSeq === turn.startSeq
    ) {
      return true;
    }

    return false;
  });
}

/** Resolve the underlying `dsh` session ID of any canvas node for Canvas → Session Mode continuation. */
export function resolveNodeSessionIdForHandoff(node: WorkbenchNode): string | null {
  return resolveNodeSessionId(node.data) ?? null;
}

/** Build a validated static `SavedCanvasView` payload and node metadata from a `ReportStageCard`. */
export function buildComposedViewFromReportCard(
  card: ReportStageCard,
  options: {
    projectId: string;
    existingNodes: readonly WorkbenchNode[];
    workspaceId?: string | null;
    sessionId?: string | null;
    activeFilters?: Record<string, unknown>;
    stageViewId?: string | null;
    sharedFilters?: Record<string, unknown>;
    focusedEntity?: FocusedEntityRef | null;
    excludeSemanticMissing?: boolean;
    analysisIndexFingerprint?: string | null;
    stageSlice?: WorkspaceStageSlice | null;
    stageStore?: Pick<SessionStageStoreApi, 'getState'>;
  },
): {
  nodeId: string;
  view: SavedCanvasView;
  summary: string;
  analysisCharts: AnalysisChartCandidate[];
  sourceSessionId?: string;
  replayContext?: CanvasReplayContext;
} | null {
  const title = normalizeNonEmpty(card.title);
  const reportId = normalizeNonEmpty(card.id);
  const projectId = normalizeNonEmpty(options.projectId);
  if (!title || !reportId || !projectId) return null;

  const workspaceId = normalizeNonEmpty(options.workspaceId);
  const cardProv = asRecord(card.provenance) ?? {};
  const sourceSessionId = normalizeNonEmpty(cardProv.sessionId) ?? normalizeNonEmpty(options.sessionId);
  const activeFilters = cleanActiveFilters(options.activeFilters ?? card.activeFilters);
  const fingerprint = normalizeNonEmpty(card.fingerprint);
  const nowIso = new Date().toISOString();
  const stageSlice = options.stageSlice !== undefined
    ? options.stageSlice
    : resolveStageSliceForCapture(workspaceId, options.stageStore);

  const effectiveSharedForCapture = sanitizeReplayFiltersMap(
    options.sharedFilters !== undefined ? options.sharedFilters : stageSlice?.sharedFilters,
  );
  const cardOnlyActiveFilters = stripSharedOnlyCardFilters(activeFilters, card, effectiveSharedForCapture);

  const replayContext = buildCanvasReplayContext({
    workspaceId,
    stageSlice,
    card,
    stageViewId: options.stageViewId,
    reportId,
    packId: card.packId,
    analysisIndexFingerprint: options.analysisIndexFingerprint,
    excludeSemanticMissing: options.excludeSemanticMissing,
    sharedFilters: options.sharedFilters,
    cardFilters: cardOnlyActiveFilters ?? {},
    focusedEntity: options.focusedEntity,
    sourceSessionId,
    capturedAt: nowIso,
  });

  const dedupeKey = buildReportHandoffDedupeKey(card, {
    workspaceId,
    activeFilters,
    stageViewId: replayContext?.stageViewId ?? options.stageViewId,
    sharedFilters: replayContext?.sharedFilters ?? options.sharedFilters,
    focusedEntity: replayContext?.focusedEntity ?? options.focusedEntity,
    excludeSemanticMissing: replayContext?.excludeSemanticMissing ?? options.excludeSemanticMissing,
    analysisIndexFingerprint: replayContext?.analysisIndexFingerprint ?? options.analysisIndexFingerprint,
  });

  const handoffProvenance: SessionReportHandoffProvenance = {
    kind: 'workspace-report-stage',
    reportId,
    reportKind: card.kind,
    reportSource: card.source,
    ...(workspaceId ? { workspaceId } : {}),
    ...(normalizeNonEmpty(card.packId) ? { packId: normalizeNonEmpty(card.packId) } : {}),
    ...(sourceSessionId ? { sessionId: sourceSessionId } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    dedupeKey,
    ...(activeFilters ? { activeFilters } : {}),
    ...(normalizeNonEmpty(cardProv.sourcePath) ? { sourcePath: normalizeNonEmpty(cardProv.sourcePath) } : {}),
    ...(normalizeNonEmpty(cardProv.presetPath) ? { presetPath: normalizeNonEmpty(cardProv.presetPath) } : {}),
    ...(normalizeNonEmpty(cardProv.endpoint) ? { endpoint: normalizeNonEmpty(cardProv.endpoint) } : {}),
    sentAt: nowIso,
    ...(replayContext ? { replayContext } : {}),
    ...(replayContext?.stageViewId ? { stageViewId: replayContext.stageViewId } : {}),
    ...(replayContext?.analysisIndexFingerprint ? { analysisIndexFingerprint: replayContext.analysisIndexFingerprint } : {}),
    ...(replayContext?.excludeSemanticMissing !== undefined ? { excludeSemanticMissing: replayContext.excludeSemanticMissing } : {}),
    ...(replayContext?.sharedFilters ? { sharedFilters: replayContext.sharedFilters } : {}),
    ...(replayContext?.focusedEntity !== undefined ? { focusedEntity: replayContext.focusedEntity } : {}),
  };

  const rawBlocks = resolveBlocksForHandoff(card);
  const usedIds = new Set<string>();
  const components: CanvasViewComponent[] = [];
  const analysisCharts: AnalysisChartCandidate[] = [];

  for (const block of rawBlocks) {
    if (components.length >= MAX_COMPOSED_COMPONENTS - 1) break;
    const compId = uniqueComponentId(block.id || block.kind, usedIds, block.kind);
    const blockTitle = normalizeNonEmpty(block.title)?.slice(0, MAX_COMPONENT_TITLE);
    const blockMarkdown = typeof block.markdown === 'string' && block.markdown.trim().length > 0
      ? block.markdown.slice(0, MAX_COMPONENT_MARKDOWN)
      : undefined;

    if (block.kind === 'table') {
      const tableNorm = normalizeTablePayload(block.payload);
      components.push({
        id: compId,
        kind: 'table',
        source: { type: 'inline' },
        ...(blockTitle ? { title: blockTitle } : {}),
        ...(tableNorm
          ? {
              payload: {
                columns: tableNorm.columns,
                rows: tableNorm.rows,
                totalRows: tableNorm.totalRows,
                truncated: tableNorm.truncated,
              },
              markdown: blockMarkdown ?? tableNorm.markdown,
            }
          : blockMarkdown
            ? { markdown: blockMarkdown }
            : { markdown: '暂无可展示的表格数据。' }),
      });
      continue;
    }

    if (block.kind === 'chart') {
      const payloadRec = asRecord(block.payload);
      if (payloadRec?.schema_version === 'analysis-chart/1') {
        analysisCharts.push(payloadRec);
      }
      components.push({
        id: compId,
        kind: 'chart',
        source: { type: 'inline' },
        ...(blockTitle ? { title: blockTitle } : {}),
        ...(payloadRec ? { payload: payloadRec } : {}),
        markdown: blockMarkdown ?? summarizeChartPayload(payloadRec, blockTitle ?? title),
      });
      continue;
    }

    if (block.kind === 'checklist') {
      const payloadRec = asRecord(block.payload);
      const rawItems = Array.isArray(payloadRec?.items) ? payloadRec.items : [];
      const items = rawItems
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item.label === 'string' && item.label.trim()))
        .map((item) => ({
          label: String(item.label).trim(),
          checked: item.checked === true,
        }));
      const synthesizedMd = items.length > 0
        ? items.map((item) => `- [${item.checked ? 'x' : ' '}] ${item.label}`).join('\n').slice(0, MAX_COMPONENT_MARKDOWN)
        : undefined;
      components.push({
        id: compId,
        kind: 'checklist',
        source: { type: 'inline' },
        ...(blockTitle ? { title: blockTitle } : {}),
        ...(items.length > 0 ? { payload: { items } } : {}),
        ...(blockMarkdown || synthesizedMd ? { markdown: blockMarkdown ?? synthesizedMd } : {}),
      });
      continue;
    }

    if (block.kind === 'delivery_brief') {
      const payloadRec = asRecord(block.payload);
      const artifacts = Array.isArray(payloadRec?.artifacts)
        ? payloadRec.artifacts
            .map((art) => asRecord(art))
            .filter((art): art is Record<string, unknown> => art !== null)
        : [];
      const synthesizedMd = !blockMarkdown && artifacts.length > 0
        ? artifacts
            .slice(0, 12)
            .map((art, idx) => `- ${formatCell(art.title || art.relativePath || `产物 ${idx + 1}`)}${art.relativePath ? `（\`${formatCell(art.relativePath)}\`）` : ''}`)
            .join('\n')
            .slice(0, MAX_COMPONENT_MARKDOWN)
        : undefined;
      components.push({
        id: compId,
        kind: 'delivery_brief',
        source: { type: 'inline' },
        ...(blockTitle ? { title: blockTitle } : {}),
        ...(payloadRec ? { payload: payloadRec } : {}),
        ...(blockMarkdown || synthesizedMd ? { markdown: blockMarkdown ?? synthesizedMd } : {}),
      });
      continue;
    }

    if (block.kind === 'source') {
      const srcRec = asRecord(block.source) ?? asRecord(block.payload);
      const synthesizedMd = !blockMarkdown && srcRec
        ? Object.entries(srcRec)
            .slice(0, 8)
            .map(([k, v]) => `- ${k}: ${formatCell(v)}`)
            .join('\n')
            .slice(0, MAX_COMPONENT_MARKDOWN)
        : undefined;
      components.push({
        id: compId,
        kind: 'source',
        source: { type: 'inline' },
        ...(blockTitle ? { title: blockTitle } : {}),
        ...(srcRec ? { payload: srcRec } : {}),
        ...(blockMarkdown || synthesizedMd ? { markdown: blockMarkdown ?? synthesizedMd } : {}),
      });
      continue;
    }

    if (
      block.kind === 'kpi_strip'
      || block.kind === 'ranked_candidates'
      || block.kind === 'variable_dictionary'
      || block.kind === 'generative_layout'
    ) {
      const payloadRec = asRecord(block.payload);
      components.push({
        id: compId,
        kind: block.kind,
        source: { type: 'inline' },
        ...(blockTitle ? { title: blockTitle } : {}),
        ...(payloadRec ? { payload: payloadRec } : {}),
        ...(blockMarkdown ? { markdown: blockMarkdown } : {}),
      });
      continue;
    }

    if (block.kind === 'extension') {
      const extType = normalizeNonEmpty(block.extensionType);
      if (extType && /^\S+$/u.test(extType) && extType.length <= MAX_COMPONENT_TITLE) {
        components.push({
          id: compId,
          kind: 'extension',
          extension_type: extType,
          source: { type: 'inline' },
          ...(blockTitle ? { title: blockTitle } : {}),
          ...(blockMarkdown ? { markdown: blockMarkdown } : {}),
          ...(block.payload !== undefined && (asRecord(block.payload) !== null || Array.isArray(block.payload))
            ? { payload: block.payload }
            : {}),
        });
      } else {
        components.push({
          id: compId,
          kind: 'summary',
          source: { type: 'inline' },
          ...(blockTitle ? { title: blockTitle } : {}),
          markdown: blockMarkdown ?? '扩展区块已安全转为只读摘要。',
        });
      }
      continue;
    }

    // Default: `summary`
    components.push({
      id: compId,
      kind: 'summary',
      source: { type: 'inline' },
      ...(blockTitle ? { title: blockTitle } : {}),
      markdown: blockMarkdown ?? (card.description || card.subtitle || title).slice(0, MAX_COMPONENT_MARKDOWN),
    });
  }

  if (components.length === 0) {
    const fallbackBody = [
      normalizeNonEmpty(card.subtitle),
      normalizeNonEmpty(card.description),
      normalizeNonEmpty(card.isolatedPanelUrl)
        ? `只读隔离微面板预设（可在会话模式中交互查看完整面板）。`
        : undefined,
    ]
      .filter(Boolean)
      .join('\n\n') || title;
    components.push({
      id: uniqueComponentId('summary-primary', usedIds, 'summary'),
      kind: 'summary',
      source: { type: 'inline' },
      title: '报表摘要',
      markdown: fallbackBody.slice(0, MAX_COMPONENT_MARKDOWN),
    });
  }

  // Always append read-only provenance pointer back to preset or dsh session
  components.push({
    id: uniqueComponentId('report-provenance', usedIds, 'source'),
    kind: 'source',
    source: { type: 'inline' },
    title: '只读来源与溯源',
    markdown: buildProvenanceMarkdown(card, handoffProvenance),
  });

  const ownerNodeId = workspaceId
    ? `session-stage:${sanitizeIdSegment(workspaceId, 'ws', 48)}`
    : 'session-stage:unbound';
  const baseViewId = `report-${sanitizeIdSegment(reportId, 'report', 80)}-${shortStableHash(dedupeKey)}`;
  const existingIds = new Set(options.existingNodes.map((n) => n.id));
  let viewId = baseViewId;
  let suffix = 2;
  while (existingIds.has(canvasViewNodeId(ownerNodeId, viewId))) {
    viewId = `${baseViewId}-${suffix}`;
    suffix += 1;
  }
  const nodeId = canvasViewNodeId(ownerNodeId, viewId);

  const declaration: CanvasViewDeclaration = {
    view_id: viewId,
    layout: 'column',
    components,
  };
  const validatedDeclaration = readCanvasViewDeclaration(declaration);
  if (!validatedDeclaration) return null;

  const receiptSessionId = sourceSessionId ?? 'session-report-stage';
  const viewCandidate: SavedCanvasView = {
    version: 1,
    mode: 'static',
    projectId,
    ownerNodeId,
    viewId,
    declarations: [
      {
        nodeId: ownerNodeId,
        attemptId: `handoff-${shortStableHash(`${dedupeKey}:${nowIso}`)}`,
        sessionId: receiptSessionId,
        requestId: ownerNodeId,
        userMessageId: `report:${sanitizeIdSegment(reportId, 'r', 80)}`,
        turn: 1,
        turnSeq: 1,
        callId: `handoff-call-${shortStableHash(nodeId)}`,
        callSeq: 1,
        resultSeq: 2,
        declaration: validatedDeclaration,
      },
    ],
    ...(sourceSessionId ? { sourceSessionId } : {}),
    handoffProvenance,
  };

  const validatedView = savedCanvasView(viewCandidate);
  if (!validatedView) return null;

  const summary = normalizeNonEmpty(card.subtitle)
    ?? normalizeNonEmpty(card.description)
    ?? `${card.badge || '工作区报表'} · ${title}`;

  return {
    nodeId,
    view: validatedView,
    summary: summary.slice(0, 180),
    analysisCharts,
    ...(sourceSessionId ? { sourceSessionId } : {}),
    ...(replayContext ? { replayContext } : {}),
  };
}

/**
 * Explicitly send a Workspace Report Stage card from Session Mode to the active canvas
 * as a deduplicated, schema-compliant static **组合视图节点（Composed View Node）**.
 */
export function sendReportCardToCanvas(
  card: ReportStageCard,
  options: SendReportToCanvasOptions = {},
): CanvasHandoffResult {
  const workbenchStore = options.workbenchStore ?? useWorkbench;
  const stageStore = options.stageStore ?? useSessionStageStore;
  const state = workbenchStore.getState();
  if (state.readOnly) {
    return { ok: false, reason: 'read-only', message: '当前画布为只读模式，无法发送到画布。' };
  }
  if (state.recordPresentation) {
    return { ok: false, reason: 'presentation', message: '当前处于演示模式，无法发送到画布。' };
  }
  if (state.switchingProject) {
    return { ok: false, reason: 'switching-project', message: '正在切换画布，请稍后再试。' };
  }
  const projectId = normalizeNonEmpty(options.projectId) ?? normalizeNonEmpty(state.projectId);
  if (state.source !== 'project' || !projectId || (options.projectId && state.projectId !== projectId)) {
    return { ok: false, reason: 'no-project', message: '当前没有可写入的目标画布，请先打开或新建本地画布。' };
  }
  if (!card || !normalizeNonEmpty(card.id) || !normalizeNonEmpty(card.title)) {
    return { ok: false, reason: 'invalid-report', message: '报表卡片缺少必要信息，无法发送到画布。' };
  }

  const hasExplicitWorkspace = Object.prototype.hasOwnProperty.call(options, 'workspaceId');
  const workspaceId = hasExplicitWorkspace
    ? normalizeNonEmpty(options.workspaceId)
    : (normalizeNonEmpty(state.sessionModeWorkspaceId) ?? normalizeNonEmpty(state.phytoryWorkspaceId));
  const hasExplicitSession = Object.prototype.hasOwnProperty.call(options, 'sessionId');
  const effectiveSessionId = hasExplicitSession ? options.sessionId : state.sessionModeSessionId;
  const activeFilters = cleanActiveFilters(options.activeFilters ?? card.activeFilters);
  const stageSlice = resolveStageSliceForCapture(workspaceId, stageStore);

  const dedupeOptions: ReportHandoffDedupeOptions = {
    workspaceId,
    activeFilters,
    stageViewId: options.stageViewId ?? stageSlice?.activeStageViewId ?? card.stageViewId,
    sharedFilters: options.sharedFilters ?? stageSlice?.sharedFilters,
    focusedEntity: options.focusedEntity !== undefined
      ? options.focusedEntity
      : (stageSlice?.focusedEntity ?? card.focusedEntity),
    excludeSemanticMissing: options.excludeSemanticMissing !== undefined
      ? options.excludeSemanticMissing
      : (card.excludeSemanticMissing ?? stageSlice?.excludeSemanticMissing),
    analysisIndexFingerprint: options.analysisIndexFingerprint
      ?? card.analysisIndexFingerprint
      ?? stageSlice?.analysisIndexFingerprint
      ?? stageSlice?.analysisIndexes?.[0]?.effectiveFingerprint,
  };

  const existing = findExistingReportHandoffNode(state.nodes, card, dedupeOptions);
  if (existing) {
    return {
      ok: true,
      deduplicated: true,
      nodeId: existing.id,
      kind: 'composed-view',
    };
  }

  const built = buildComposedViewFromReportCard(card, {
    projectId,
    existingNodes: state.nodes,
    workspaceId,
    sessionId: effectiveSessionId,
    activeFilters,
    stageViewId: options.stageViewId,
    sharedFilters: options.sharedFilters,
    focusedEntity: options.focusedEntity,
    excludeSemanticMissing: options.excludeSemanticMissing,
    analysisIndexFingerprint: options.analysisIndexFingerprint,
    stageSlice,
  });
  if (!built) {
    return { ok: false, reason: 'invalid-report', message: '报表载荷未通过组合视图契约校验，已阻止落地。' };
  }

  const nowIso = new Date().toISOString();
  const decoded = decodeGraph({
    nodes: [
      {
        id: built.nodeId,
        position: { x: 0, y: 0 },
        data: {
          stepKind: 'thought',
          question: card.title.trim(),
          response: '',
          summary: built.summary,
          topic: card.badge || '工作区报表',
          isBranch: true,
          createdAt: nowIso,
          modifiedAt: nowIso,
          canvasResearchView: built.view,
          ...(built.sourceSessionId ? { dshSessionId: built.sourceSessionId } : {}),
          ...(built.analysisCharts.length > 0 ? { analysisCharts: built.analysisCharts } : {}),
        },
      },
    ],
    edges: [],
  });
  const created = decoded?.nodes[0];
  if (!created) {
    return { ok: false, reason: 'invalid-report', message: '组合视图节点构建失败。' };
  }

  const placedNodes = placeCanvasNodes([...state.nodes, created], state.edges, [created.id]);
  state.record();
  workbenchStore.setState({
    nodes: placedNodes,
    revision: state.revision + 1,
    dirty: true,
    menu: null,
  });

  if (built.sourceSessionId && state.projectName) {
    try {
      if (typeof globalThis.localStorage !== 'undefined') {
        referenceCanvasSession(projectId, state.projectName, built.sourceSessionId);
      }
    } catch {
      /* optional navigation reference */
    }
  }

  return {
    ok: true,
    deduplicated: false,
    nodeId: created.id,
    kind: 'composed-view',
  };
}

/**
 * Explicitly send a single chosen Session Mode turn to the active canvas as a completed,
 * deduplicated **思维节点（Thought Node）** carrying `dsh` session/turn provenance.
 * Never pulls in other unchosen turns from the same session.
 */
export function sendSessionTurnToCanvas(
  turn: SessionTurn,
  sessionId: string | null | undefined,
  options: SendTurnToCanvasOptions = {},
): CanvasHandoffResult {
  const workbenchStore = options.workbenchStore ?? useWorkbench;
  const stageStore = options.stageStore ?? useSessionStageStore;
  const state = workbenchStore.getState();
  if (state.readOnly) {
    return { ok: false, reason: 'read-only', message: '当前画布为只读模式，无法发送到画布。' };
  }
  if (state.recordPresentation) {
    return { ok: false, reason: 'presentation', message: '当前处于演示模式，无法发送到画布。' };
  }
  if (state.switchingProject) {
    return { ok: false, reason: 'switching-project', message: '正在切换画布，请稍后再试。' };
  }
  const projectId = normalizeNonEmpty(options.projectId) ?? normalizeNonEmpty(state.projectId);
  if (state.source !== 'project' || !projectId || (options.projectId && state.projectId !== projectId)) {
    return { ok: false, reason: 'no-project', message: '当前没有可写入的目标画布，请先打开或新建本地画布。' };
  }

  const resolvedSessionId = normalizeNonEmpty(sessionId) ?? normalizeNonEmpty(state.sessionModeSessionId);
  const question = typeof turn?.question === 'string' ? turn.question.trim() : '';
  const response = typeof turn?.response === 'string' ? turn.response.trim() : '';
  if (!resolvedSessionId || (!question && !response)) {
    return { ok: false, reason: 'invalid-turn', message: '当前对话回合缺少会话标识或正文内容，无法发送到画布。' };
  }

  const activeExisting = findExistingTurnHandoffNode(state.nodes, resolvedSessionId, turn, {
    includeRemoved: false,
  });
  if (activeExisting) {
    return {
      ok: true,
      deduplicated: true,
      nodeId: activeExisting.id,
      kind: 'thought',
    };
  }

  const removedExisting = findExistingTurnHandoffNode(state.nodes, resolvedSessionId, turn, {
    includeRemoved: true,
  });
  if (removedExisting && removedExisting.data.sessionCopyRemoved === true) {
    state.record();
    workbenchStore.setState({
      nodes: state.nodes.map((node) => (
        node.id === removedExisting.id
          ? {
              ...node,
              data: {
                ...node.data,
                sessionCopyRemoved: false,
                dshSessionId: node.data.dshSessionId ?? resolvedSessionId,
              },
            }
          : node
      )),
      revision: state.revision + 1,
      dirty: true,
      menu: null,
    });
    return {
      ok: true,
      deduplicated: false,
      restored: true,
      nodeId: removedExisting.id,
      kind: 'thought',
    };
  }

  const startedEmpty = state.nodes.filter((node) => !node.data.archived && node.data.sessionCopyRemoved !== true).length === 0;
  const identity = identityForTurn(turn, resolvedSessionId);
  const { record, validation } = evidenceForTurn(turn, resolvedSessionId);
  const importTurnNumber = turn.turn ?? turn.index;
  const existingIds = new Set(state.nodes.map((n) => n.id));
  const baseId = identity?.sourceId
    ?? `session-turn-${sanitizeIdSegment(resolvedSessionId, 'sess', 24)}-${importTurnNumber}`;
  let nodeId = baseId;
  let suffix = 2;
  while (existingIds.has(nodeId)) {
    nodeId = `${baseId}-${suffix}`;
    suffix += 1;
  }

  const nowIso = turn.at ?? new Date().toISOString();
  const hasExplicitWorkspace = Object.prototype.hasOwnProperty.call(options, 'workspaceId');
  const workspaceId = hasExplicitWorkspace
    ? normalizeNonEmpty(options.workspaceId)
    : (normalizeNonEmpty(state.sessionModeWorkspaceId) ?? normalizeNonEmpty(state.phytoryWorkspaceId));
  const stageSlice = resolveStageSliceForCapture(workspaceId, stageStore);
  const replayContext = buildCanvasReplayContext({
    workspaceId,
    stageSlice,
    stageViewId: options.stageViewId,
    reportId: options.reportId,
    analysisIndexFingerprint: options.analysisIndexFingerprint,
    excludeSemanticMissing: options.excludeSemanticMissing,
    sharedFilters: options.sharedFilters,
    cardFilters: options.cardFilters,
    focusedEntity: options.focusedEntity,
    sourceSessionId: resolvedSessionId,
    capturedAt: nowIso,
  });
  const summaryText = record?.summary
    ?? (response || question).replace(/\s+/g, ' ').trim().slice(0, 140);

  const decoded = decodeGraph({
    nodes: [
      {
        id: nodeId,
        position: { x: 0, y: 0 },
        data: {
          stepKind: 'thought',
          question: question || `会话回合 #${importTurnNumber + 1}`,
          response,
          summary: summaryText,
          tokenCount: Math.max(1, Math.ceil((question.length + response.length) / 4)),
          isBranch: true,
          importSource: true,
          importSessionId: resolvedSessionId,
          importTurn: importTurnNumber,
          importTurnIndex: turn.index,
          ...(identity ? { importIdentity: identity } : {}),
          dshSessionId: resolvedSessionId,
          dshTurnState: 'completed',
          ...(turn.startSeq !== undefined ? { dshTurnSeq: turn.startSeq } : {}),
          ...(record ? { evidence: record } : {}),
          ...(validation ? { validation } : {}),
          ...(replayContext ? { replayContext } : {}),
          createdAt: nowIso,
          modifiedAt: nowIso,
        },
      },
    ],
    edges: [],
  });
  const created = decoded?.nodes[0];
  if (!created) {
    return { ok: false, reason: 'invalid-turn', message: '思维节点构建失败。' };
  }

  const placedNodes = placeCanvasNodes([...state.nodes, created], state.edges, [created.id]);
  if (startedEmpty && options.sessionTitle) {
    rememberImportedSessionTitleForProject(projectId, options.sessionTitle);
  }
  state.record();
  workbenchStore.setState({
    nodes: placedNodes,
    revision: state.revision + 1,
    dirty: true,
    menu: null,
  });

  if (state.projectName) {
    try {
      if (typeof globalThis.localStorage !== 'undefined') {
        referenceCanvasSession(projectId, state.projectName, resolvedSessionId);
      }
    } catch {
      /* optional navigation reference */
    }
  }

  return {
    ok: true,
    deduplicated: false,
    nodeId: created.id,
    kind: 'thought',
  };
}

/**
 * Explicitly switch from a Canvas Thought Node (or Composed View Node with a source session)
 * into 3-pane Session Mode aligned to the canvas's bound workspace & node's `dsh` session,
 * preserving canvas `projectId`, `selectedId`, `selectedIds`, and `viewport` untouched.
 */
export function continueNodeInSessionMode(
  nodeOrId: string | WorkbenchNode,
  options: SessionCanvasHandoffPorts = {},
): ContinueInSessionResult {
  const workbenchStore = options.workbenchStore ?? useWorkbench;
  const stageStore = options.stageStore ?? useSessionStageStore;
  const state = workbenchStore.getState();
  const targetWorkspaceId = state.phytoryWorkspaceId ?? null;

  if (state.readOnly) {
    return {
      ok: false,
      reason: 'read-only',
      message: '只读画布无法进入会话模式继续对话。',
      sessionId: null,
      workspaceId: targetWorkspaceId,
    };
  }
  if (state.recordPresentation) {
    return {
      ok: false,
      reason: 'presentation',
      message: '演示模式下无法切换到会话模式。',
      sessionId: null,
      workspaceId: targetWorkspaceId,
    };
  }
  if (state.switchingProject) {
    return {
      ok: false,
      reason: 'switching-project',
      message: '正在切换画布，请稍后再试。',
      sessionId: null,
      workspaceId: targetWorkspaceId,
    };
  }

  const node = typeof nodeOrId === 'string'
    ? state.nodes.find((candidate) => candidate.id === nodeOrId)
    : nodeOrId;
  if (!node) {
    return {
      ok: false,
      reason: 'not-found',
      message: '未找到目标画布节点。',
      sessionId: null,
      workspaceId: targetWorkspaceId,
    };
  }
  if (node.data.archived) {
    return {
      ok: false,
      reason: 'archived',
      message: '已归档节点不可直接继续会话，请先取消归档。',
      nodeId: node.id,
      sessionId: null,
      workspaceId: targetWorkspaceId,
    };
  }

  const resolvedSessionId = resolveNodeSessionIdForHandoff(node);
  const isComposedView = node.data.canvasResearchView !== undefined;
  if (isComposedView && !resolvedSessionId) {
    return {
      ok: false,
      reason: 'no-session',
      message: '该组合视图节点未关联来源会话。',
      nodeId: node.id,
      sessionId: null,
      workspaceId: targetWorkspaceId,
    };
  }

  state.enterSessionMode({
    ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
    workspaceId: targetWorkspaceId,
  });

  if (isComposedView) {
    const view = savedCanvasView(node.data.canvasResearchView);
    const reportId = view?.handoffProvenance?.reportId;
    if (reportId) {
      const stage = stageStore.getState();
      const slice = stage.getWorkspaceSlice(targetWorkspaceId);
      if (slice.cards.some((card) => card.id === reportId)) {
        stage.focusReport(targetWorkspaceId, reportId);
      }
    }
  }

  const after = workbenchStore.getState();
  return {
    ok: true,
    nodeId: node.id,
    sessionId: after.sessionModeSessionId,
    workspaceId: after.sessionModeWorkspaceId,
  };
}

/**
 * One-click View Replay (`视角回放`, ADR-0020): switch from a frozen Canvas Composed View Node
 * or Session-origin Thought Node back into 3-pane Session Mode aligned to the snapshot's
 * recorded workspace, stage view, shared filters, semantic missing-code toggle, focused entity,
 * and report card, while leaving Canvas `projectId`, `selectedId`, `selectedIds`, `viewport`,
 * and frozen node payloads strictly untouched.
 */
export async function replayNodeViewInSessionMode(
  nodeOrId: string | WorkbenchNode,
  options: ReplayNodeViewOptions = {},
): Promise<ReplayNodeViewResult> {
  const workbenchStore = options.workbenchStore ?? useWorkbench;
  const stageStore = options.stageStore ?? useSessionStageStore;
  const state = workbenchStore.getState();
  const fallbackWorkspaceId = state.phytoryWorkspaceId ?? null;

  if (state.readOnly) {
    return {
      ok: false,
      reason: 'read-only',
      message: '只读画布无法触发视角回放。',
      workspaceId: fallbackWorkspaceId,
      sessionId: null,
    };
  }
  if (state.recordPresentation) {
    return {
      ok: false,
      reason: 'presentation',
      message: '演示模式下无法切换到会话模式。',
      workspaceId: fallbackWorkspaceId,
      sessionId: null,
    };
  }
  if (state.switchingProject) {
    return {
      ok: false,
      reason: 'switching-project',
      message: '正在切换画布，请稍后再试。',
      workspaceId: fallbackWorkspaceId,
      sessionId: null,
    };
  }

  const node = typeof nodeOrId === 'string'
    ? state.nodes.find((candidate) => candidate.id === nodeOrId)
    : nodeOrId;
  if (!node) {
    return {
      ok: false,
      reason: 'not-found',
      message: '未找到目标画布节点。',
      workspaceId: fallbackWorkspaceId,
      sessionId: null,
    };
  }
  if (node.data.archived) {
    return {
      ok: false,
      reason: 'archived',
      message: '已归档节点不可直接触发视角回放，请先取消归档。',
      nodeId: node.id,
      workspaceId: fallbackWorkspaceId,
      sessionId: null,
    };
  }

  const replayContext = resolveNodeReplayContext(node, fallbackWorkspaceId);
  if (!replayContext) {
    return {
      ok: false,
      reason: 'no-replay-context',
      message: '该画布节点未记录可回放的报表台视角快照。',
      nodeId: node.id,
      workspaceId: fallbackWorkspaceId,
      sessionId: null,
    };
  }

  // Prefer recorded replayContext.workspaceId / handoffProvenance.workspaceId over canvas default workspace
  const targetWorkspaceId = replayContext.workspaceId || fallbackWorkspaceId;
  const resolvedSessionId = replayContext.sourceSessionId ?? resolveNodeSessionIdForHandoff(node);

  state.enterSessionMode({
    workspaceId: targetWorkspaceId,
    ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
  });

  const sourceNodeTitle = normalizeNonEmpty(node.data.displayTitle)
    ?? normalizeNonEmpty(node.data.question?.split('\n')[0])
    ?? normalizeNonEmpty(node.data.summary);

  const replayResult = await stageStore.getState().applyCanvasViewReplay(
    targetWorkspaceId,
    replayContext,
    {
      sourceNodeId: node.id,
      ...(sourceNodeTitle ? { sourceNodeTitle } : {}),
      refresh: options.refresh,
      probeLiveIndex: options.probeLiveIndex,
    },
  );

  const presentationStore = options.presentationStore ?? defaultPresentationModeStore;
  const after = workbenchStore.getState();
  const stillInReplayedSession = after.route === 'session'
    && after.sessionModeWorkspaceId === targetWorkspaceId;
  if (options.presentationMode === true && stillInReplayedSession) {
    const hasNotice = Object.prototype.hasOwnProperty.call(options, 'presentationNotice');
    enterStagePresentationForSlice(
      presentationStore,
      targetWorkspaceId,
      stageStore.getState().getWorkspaceSlice(targetWorkspaceId),
      {
        focusReport: (reportId) => stageStore.getState().focusReport(targetWorkspaceId, reportId),
        ...(hasNotice ? { notice: options.presentationNotice } : {}),
      },
    );
  } else if (options.presentationMode !== true) {
    if (presentationStore.isActiveFor({ route: 'session', workspaceId: targetWorkspaceId })) {
      presentationStore.exit();
    }
  }

  return {
    ok: true,
    nodeId: node.id,
    workspaceId: after.sessionModeWorkspaceId,
    sessionId: after.sessionModeSessionId,
    replayContext,
    status: replayResult.status,
    banner: replayResult.banner,
    presentationMode: presentationStore.isActiveFor({
      route: after.route,
      workspaceId: targetWorkspaceId,
    }),
  };
}

/**
 * Convenience entry for ADR-0022: replay a frozen Canvas snapshot into Session Mode
 * and enter Workspace Report Stage Presentation Mode in one click without mutating
 * the original frozen Canvas node or mounting live WebGL contexts on Canvas.
 */
export function replayNodeViewInPresentationMode(
  nodeOrId: string | WorkbenchNode,
  options: Omit<ReplayNodeViewOptions, 'presentationMode'> = {},
): Promise<ReplayNodeViewResult> {
  return replayNodeViewInSessionMode(nodeOrId, {
    ...options,
    presentationMode: true,
  });
}
