/**
 * Bounded Stage Context chip/prompt synthesis, report citation formatting,
 * and isolated-panel return payload helpers for Session Mode.
 */
import {
  buildConfinedAssetBases,
  normalizeConfinedWorkspaceId,
} from '../../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  PHYTORY_ARTIFACT_FENCE_LANG,
  parsePhytoryArtifactDescriptor,
} from '../../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  parsePhytoryUiFenceInfo,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  normalizeActiveStageViews,
  type ActiveStageViewInput,
  type ActiveStageViewSummary,
} from '../../../../packages/workbench-protocols/src/turn-ui-routing-contract.mjs';
import { extractGenerativeArtifactRefFromCard } from '../generative-artifacts-client.ts';
import {
  REPORT_ID_RE,
  canonicalizeReportFilters,
  normalizeReportStageCard,
  validateStageContextChipPayload,
  type FocusedEntityRef,
  type IsolatedPanelReadOnlyReturnEvent,
  type ReportFilterValue,
  type ReportStageCard,
  type StageContextChipPayload,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  MAX_CITED_REPORTS,
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  formatFilterDisplayValue,
  type CitedReportChip,
  type IsolatedPanelInitPayload,
  type ParsedStageContextHeader,
  type ParsedUserPromptParts,
  type StageCategory,
  type SynthesizedStageContext,
  type WorkspaceStageSlice,
} from './types.ts';
import {
  resolveActiveStageView,
  resolveEffectiveSharedFilterDefs,
  resolveVisibleStageCards,
} from './stage-filtering.ts';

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

const STAGE_CONTEXT_OPEN_TAG = '[当前工作区舞台上下文]';
const STAGE_CONTEXT_CLOSE_TAG = '[/当前工作区舞台上下文]';
const CITED_REPORTS_OPEN_TAG = '[已引用工作区报表上下文]';
const CITED_REPORTS_CLOSE_TAG = '[/已引用工作区报表上下文]';
const STAGE_CONTEXT_PREFIX_RE = /^\[当前工作区舞台上下文\]\n([\s\S]*?)\n\[\/当前工作区舞台上下文\]\s*/;
const CITED_PREFIX_RE = /^\[已引用工作区报表上下文\]\n([\s\S]*?)\n\[\/已引用工作区报表上下文\]\s*/;
const EMPTY_PANEL_FILTER_MAP: Record<string, unknown> = Object.freeze({});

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

  const lines: string[] = [CITED_REPORTS_OPEN_TAG];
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
  lines.push(CITED_REPORTS_CLOSE_TAG);
  return lines.join('\n');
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

/** Parse a serialized `[当前工作区舞台上下文]` block back into structured header fields. */
export function parseStageContextBlock(block: string): ParsedStageContextHeader {
  const header: ParsedStageContextHeader = {
    summaryLine: '',
    rawLines: [],
  };
  for (const rawLine of block.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const clean = trimmed.startsWith('- ') ? trimmed.slice(2).trim() : trimmed;
    header.rawLines.push(clean);
    if (clean.startsWith('视角：')) header.view = clean.slice(3).trim();
    else if (clean.startsWith('共享筛选：')) header.sharedFilters = clean.slice(5).trim();
    else if (clean.startsWith('语义缺失码：')) header.missingMode = clean.slice(6).trim();
    else if (clean.startsWith('聚焦实体：')) header.focusedEntity = clean.slice(5).trim();
    else if (clean.startsWith('当前变量：')) header.selectedVariable = clean.slice(5).trim();
    else if (clean.startsWith('活跃卡片：')) header.activeReport = clean.slice(5).trim();
    else if (clean.startsWith('可见卡片：')) header.visibleCards = clean.slice(5).trim();
    else if (clean.startsWith('索引指纹：')) header.indexFingerprint = clean.slice(5).trim();
  }
  const summaryParts = [
    header.view,
    header.sharedFilters,
    header.missingMode ? (header.missingMode.includes('排除') ? '排除缺失码' : '含缺失码') : undefined,
    header.focusedEntity ? `聚焦 ${header.focusedEntity}` : undefined,
  ].filter(Boolean);
  header.summaryLine = summaryParts.join(' · ') || header.rawLines[0] || '舞台上下文';
  return header;
}

/**
 * Split serialized Stage Context and Cited Reports prefixes emitted by `composeSessionTurnPrompt`
 * back into structured metadata + the clean user prompt body.
 */
export function splitUserCitedPrefix(rawQuestion: string): ParsedUserPromptParts {
  let remaining = rawQuestion;
  let stageContext: ParsedStageContextHeader | null = null;
  const citedTitles: string[] = [];

  for (let pass = 0; pass < 2; pass += 1) {
    if (!stageContext) {
      const stageMatch = STAGE_CONTEXT_PREFIX_RE.exec(remaining);
      if (stageMatch) {
        stageContext = parseStageContextBlock(stageMatch[1] ?? '');
        remaining = remaining.slice(stageMatch[0].length);
        continue;
      }
    }
    if (citedTitles.length === 0) {
      const citedMatch = CITED_PREFIX_RE.exec(remaining);
      if (citedMatch) {
        const block = citedMatch[1] ?? '';
        for (const line of block.split('\n')) {
          const titleMatch = /^- 报表「([^」]+)」/.exec(line.trim());
          if (titleMatch?.[1]) citedTitles.push(titleMatch[1]);
        }
        remaining = remaining.slice(citedMatch[0].length);
        continue;
      }
    }
    break;
  }

  return {
    stageContext,
    citedCount: citedTitles.length,
    citedTitles,
    body: remaining.trim() || rawQuestion,
  };
}

/** Build a strictly read-only, memoizable `phytory:panel-init` payload for `IsolatedDomainPanel`. */
export function buildIsolatedPanelInitPayload(params: {
  reportId: string;
  filters?: Record<string, unknown>;
  sharedFilters?: Record<string, unknown>;
  focusedEntity?: FocusedEntityRef | null;
  excludeSemanticMissing?: boolean;
  focused?: boolean;
  compact?: boolean;
  presentationMode?: boolean;
  workspaceId?: string | null;
  artifactId?: string | null;
  isolatedPanelUrl?: string | null;
}): IsolatedPanelInitPayload {
  const normalizedWorkspaceId = normalizeConfinedWorkspaceId(params.workspaceId);
  const assetBases = normalizedWorkspaceId
    ? buildConfinedAssetBases({
        workspaceId: normalizedWorkspaceId,
        artifactId: params.artifactId ?? null,
      })
    : null;
  return {
    reportId: params.reportId,
    filters: params.filters ?? EMPTY_PANEL_FILTER_MAP,
    sharedFilters: params.sharedFilters ?? EMPTY_PANEL_FILTER_MAP,
    focusedEntity: params.focusedEntity ?? null,
    excludeSemanticMissing: params.excludeSemanticMissing,
    readOnly: true as const,
    ...(params.focused ? { focused: true as const } : {}),
    ...(typeof params.compact === 'boolean' ? { compact: params.compact } : {}),
    ...(typeof params.presentationMode === 'boolean' ? { presentationMode: params.presentationMode } : {}),
    ...(normalizedWorkspaceId !== null ? { workspaceId: normalizedWorkspaceId } : {}),
    ...(assetBases ? { assetBases } : {}),
  };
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
  sourceCard: Pick<ReportStageCard, 'id' | 'badge' | 'source' | 'fingerprint' | 'activeFilters'>,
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
    badge: rep.badge || sourceCard.badge || '隔离微面板快照',
    source: sourceCard.source || 'session_artifact',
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

const FENCED_CODE_BLOCK_RE = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;

/**
 * Extract lightweight generative view summaries (`phytory_ui` with explicit `viewId`
 * and `phytory-artifact` descriptors) from markdown response text (newest-first).
 */
export function extractGenerativeViewsFromMarkdown(
  markdown: string | null | undefined,
): ActiveStageViewInput[] {
  if (typeof markdown !== 'string' || !markdown.includes('```')) return [];
  const found: ActiveStageViewInput[] = [];
  FENCED_CODE_BLOCK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCED_CODE_BLOCK_RE.exec(markdown)) !== null) {
    const infoLine = (match[1] ?? '').trim();
    const body = match[2] ?? '';
    if (!infoLine) continue;
    const lowerInfo = infoLine.toLowerCase();
    if (lowerInfo === PHYTORY_ARTIFACT_FENCE_LANG || lowerInfo.startsWith(`${PHYTORY_ARTIFACT_FENCE_LANG} `)) {
      const parsed = parsePhytoryArtifactDescriptor(body);
      if (parsed.ok) {
        found.push({
          viewId: parsed.descriptor.viewId,
          artifactId: parsed.descriptor.artifactId,
          title: parsed.descriptor.title,
          surface: 'artifact',
        });
      }
      continue;
    }
    const fenceInfo = parsePhytoryUiFenceInfo(infoLine);
    if (fenceInfo.isPhytoryUi && fenceInfo.viewId) {
      found.push({
        viewId: fenceInfo.viewId,
        title: fenceInfo.title ?? fenceInfo.viewId,
        surface: 'phytory_ui',
      });
    }
  }
  return found.reverse();
}

/**
 * Summarize active Workspace Report Stage generative views (`phytory_ui` & `artifact`)
 * and currently focused stage `viewId` for pre-turn `System One` UI routing (`#251`).
 */
export function summarizeActiveStageViewsForRouting(
  slice: WorkspaceStageSlice | null | undefined,
  extraViews: readonly ActiveStageViewInput[] = [],
): {
  activeStageViews: ActiveStageViewSummary[];
  focusedStageViewId: string | null;
} {
  const candidates: ActiveStageViewInput[] = [];
  let resolvedFocusedViewId: string | null = null;

  if (slice && slice.cards.length > 0) {
    const visible = resolveVisibleStageCards(slice);
    const visibleIds = new Set(visible.map((c) => c.id));
    const orderedCards = [
      ...visible,
      ...slice.cards.filter((c) => !visibleIds.has(c.id)),
    ];
    const focusedReportId = typeof slice.focusedReportId === 'string' && slice.focusedReportId.trim()
      ? slice.focusedReportId.trim()
      : null;

    for (const card of orderedCards) {
      const artifactRef = extractGenerativeArtifactRefFromCard(card);
      if (artifactRef) {
        const viewId = card.viewId || artifactRef.viewId || card.id;
        const isFocused = Boolean(
          focusedReportId
          && (focusedReportId === card.id || focusedReportId === card.viewId || focusedReportId === viewId),
        );
        if (isFocused && !resolvedFocusedViewId) {
          resolvedFocusedViewId = viewId;
        }
        candidates.push({
          viewId,
          artifactId: artifactRef.artifactId,
          title: card.title || artifactRef.title,
          surface: 'artifact',
          focused: isFocused,
        });
        continue;
      }

      const hasGenerativeLayout = Array.isArray(card.blocks)
        && card.blocks.some((b) => b.kind === 'generative_layout');
      if (hasGenerativeLayout) {
        const viewId = card.viewId || card.id;
        const isFocused = Boolean(
          focusedReportId
          && (focusedReportId === card.id || focusedReportId === card.viewId || focusedReportId === viewId),
        );
        if (isFocused && !resolvedFocusedViewId) {
          resolvedFocusedViewId = viewId;
        }
        candidates.push({
          viewId,
          title: card.title || viewId,
          surface: 'phytory_ui',
          focused: isFocused,
        });
      }
    }
  }

  for (const extra of extraViews) {
    if (!extra) continue;
    if (extra.focused && !resolvedFocusedViewId && typeof extra.viewId === 'string' && extra.viewId.trim()) {
      resolvedFocusedViewId = extra.viewId.trim();
    }
    candidates.push(extra);
  }

  const activeStageViews = normalizeActiveStageViews(candidates, {
    focusedStageViewId: resolvedFocusedViewId,
  });
  const focusedStageViewId = activeStageViews.find((v) => v.focused)?.viewId ?? null;
  return {
    activeStageViews,
    focusedStageViewId,
  };
}
