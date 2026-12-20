/**
 * Bounded Stage Context chip/prompt synthesis and report citation formatting for Session Mode.
 */
import { extractGenerativeArtifactRefFromCard } from '../generative-artifacts-client.ts';
import {
  extractGenerativeViewsFromMarkdown,
  summarizeActiveStageViewsForRouting,
} from '../pre-turn-routing.ts';
import {
  BASE_STAGE_VIEWS,
  REPORT_ID_RE,
  validateStageContextChipPayload,
  type FocusedEntityRef,
  type ReportFilterValue,
  type ReportStageCard,
  type StageContextChipPayload,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  MAX_CITED_REPORTS,
  MAX_STAGE_CONTEXT_PREFIX_BYTES,
  formatFilterDisplayValue,
  type CitedReportChip,
  type ParsedStageContextHeader,
  type ParsedUserPromptParts,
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

/**
 * Format explicitly attached report citation chips into a concise, deterministic
 * incremental context prefix injected into the user's outgoing prompt.
 * Never silently dumps full tables or the entire report stage.
 */
export function buildCitedReportsContextPrefix(
  citedReports: readonly Pick<
    CitedReportChip,
    'reportId' | 'viewId' | 'surface' | 'title' | 'filterSummary' | 'selectedRowSummary' | 'snapshotSummary'
  >[],
): string {
  if (!Array.isArray(citedReports) || citedReports.length === 0) return '';

  const lines: string[] = [CITED_REPORTS_OPEN_TAG];
  for (const chip of citedReports.slice(0, MAX_CITED_REPORTS)) {
    const cleanTitle = chip.title.replace(/\s+/g, ' ').trim();
    const cleanId = chip.reportId.trim();
    if (!cleanId) continue;
    const cleanViewId = typeof chip.viewId === 'string' ? chip.viewId.trim() : '';
    const idParts = [`ID: ${cleanId}`];
    if (cleanViewId) {
      idParts.push(`viewId: ${cleanViewId}`);
    }
    if (chip.surface === 'phytory_ui' || chip.surface === 'artifact') {
      idParts.push(`surface: ${chip.surface}`);
    }
    lines.push(`- 报表「${cleanTitle || cleanId}」（${idParts.join(', ')}）`);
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

  const artifactRef = extractGenerativeArtifactRefFromCard(card);
  const hasGenerativeLayout = Array.isArray(card.blocks)
    && card.blocks.some((b) => b.kind === 'generative_layout');
  const surface: 'phytory_ui' | 'artifact' | undefined = artifactRef
    ? 'artifact'
    : hasGenerativeLayout
      ? 'phytory_ui'
      : undefined;
  const rawViewId = card.viewId || artifactRef?.viewId || card.id;
  const cleanViewId = typeof rawViewId === 'string' && rawViewId.trim() ? rawViewId.trim() : undefined;

  return {
    reportId: card.id,
    ...(cleanViewId ? { viewId: cleanViewId } : {}),
    ...(surface ? { surface } : {}),
    title: card.title,
    badge: card.badge,
    ...(filterSummary ? { filterSummary } : {}),
    ...(selectedRowSummary ? { selectedRowSummary } : {}),
    ...(snapshotSummary ? { snapshotSummary } : {}),
  };
}

function resolveGenerativeCardViewId(card: ReportStageCard): string | null {
  const artifactRef = extractGenerativeArtifactRefFromCard(card);
  if (artifactRef) {
    const id = card.viewId || artifactRef.viewId || card.id;
    return typeof id === 'string' && id.trim() ? id.trim() : null;
  }
  const hasGenerativeLayout = Array.isArray(card.blocks)
    && card.blocks.some((b) => b.kind === 'generative_layout');
  if (hasGenerativeLayout) {
    const id = card.viewId || card.id;
    return typeof id === 'string' && id.trim() ? id.trim() : null;
  }
  return null;
}

/**
 * Resolve the highest-priority cited Exploration Stage target `viewId` from attached chips.
 * Walks from newest to oldest so trailing `@CiteEntity` chips (which omit `viewId`) do not
 * clobber an attached target-view chip.
 */
export function resolvePrimaryCitedStageViewId(
  slice: Pick<WorkspaceStageSlice, 'cards' | 'citedReports'> | null | undefined,
): string | null {
  if (!slice || !Array.isArray(slice.citedReports) || slice.citedReports.length === 0) return null;
  const cards = Array.isArray(slice.cards) ? slice.cards : [];
  for (let idx = slice.citedReports.length - 1; idx >= 0; idx -= 1) {
    const chip = slice.citedReports[idx];
    if (!chip) continue;
    const explicitViewId = typeof chip.viewId === 'string' ? chip.viewId.trim() : '';
    if (explicitViewId) return explicitViewId;
    const chipReportId = typeof chip.reportId === 'string' ? chip.reportId.trim() : '';
    if (!chipReportId) continue;
    for (const card of cards) {
      const cardViewId = resolveGenerativeCardViewId(card);
      if (!cardViewId) continue;
      if (chipReportId === card.id || chipReportId === card.viewId || chipReportId === cardViewId) {
        return cardViewId;
      }
    }
  }
  return null;
}

/** Resolve the currently focused Exploration Stage generative `viewId`, if any. */
export function resolveFocusedStageViewId(
  slice: Pick<WorkspaceStageSlice, 'cards' | 'focusedReportId'> | null | undefined,
): string | null {
  const focusedId = typeof slice?.focusedReportId === 'string' ? slice.focusedReportId.trim() : '';
  if (!focusedId || !slice || !Array.isArray(slice.cards)) return null;
  for (const card of slice.cards) {
    const cardViewId = resolveGenerativeCardViewId(card);
    if (!cardViewId) continue;
    if (focusedId === card.id || focusedId === card.viewId || focusedId === cardViewId) {
      return cardViewId;
    }
  }
  return null;
}

/** Determine whether the workspace defines a variable dictionary with semantic missing codes or a variable carrying missing codes. */
export function hasWorkspaceSemanticMissingDefinition(
  slice: Pick<WorkspaceStageSlice, 'variableDictionary' | 'variableDictionaries' | 'selectedVariable'>,
): boolean {
  if (slice.variableDictionary && slice.variableDictionary.defaultMissingCodes.length > 0) return true;
  if (slice.variableDictionary?.variables.some((v) => (v.missingCodes?.length ?? 0) > 0)) return true;
  if (Array.isArray(slice.variableDictionaries) && slice.variableDictionaries.some((d) => d.defaultMissingCodeCount > 0)) return true;
  if (slice.selectedVariable?.missingCodes && slice.selectedVariable.missingCodes.length > 0) return true;
  return false;
}

function resolveNonCategoryStageViewId(stageViewId: string | null | undefined): string | null {
  if (typeof stageViewId !== 'string') return null;
  const trimmed = stageViewId.trim();
  if (!trimmed) return null;
  if ((BASE_STAGE_VIEWS as readonly string[]).includes(trimmed)) return null;
  return trimmed;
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
  const explicitStageViewId = activeView?.id ?? resolveNonCategoryStageViewId(slice.activeStageViewId);
  const safeViewId = explicitStageViewId && REPORT_ID_RE.test(explicitStageViewId) ? explicitStageViewId : undefined;
  const rawViewTitle = activeView?.title;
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
  const activeViewLabel = activeView?.title?.trim() ?? '';
  const filterDefs = resolveEffectiveSharedFilterDefs(slice);

  const filterParts = Object.entries(payload.sharedFilters)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => {
      const label = filterDefs.find((d) => d.key === k)?.label || k;
      return `${label}=${formatFilterDisplayValue(v)}`;
    });
  const sharedFilterSummary = filterParts.join(' · ');

  const hasSemanticMissing = hasWorkspaceSemanticMissingDefinition(slice);
  const missingModeLabel = hasSemanticMissing
    ? (payload.excludeSemanticMissing
        ? (isEn ? 'Semantic missing excluded' : '已排除语义缺失码')
        : (isEn ? 'Raw missing included' : '含原始语义缺失码'))
    : '';

  const focusedEntityLabel = payload.focusedEntity
    ? (payload.focusedEntity.label || `${payload.focusedEntity.key}=${payload.focusedEntity.value}`)
    : null;

  const selectedVariableLabel = payload.selectedVariable
    ? (isEn
        ? `${payload.selectedVariable.name} (${payload.selectedVariable.label}${
            payload.selectedVariable.missingCodes && payload.selectedVariable.missingCodes.length > 0
              ? `; missing codes: ${payload.selectedVariable.missingCodes.slice(0, 6).join(', ')}`
              : ''
          })`
        : `${payload.selectedVariable.name}（${payload.selectedVariable.label}${
            payload.selectedVariable.missingCodes && payload.selectedVariable.missingCodes.length > 0
              ? `；缺失码：${payload.selectedVariable.missingCodes.slice(0, 6).join(', ')}`
              : ''
          }）`)
    : null;

  const visibleCardIds = resolveVisibleStageCards(slice)
    .map((c) => c.id)
    .filter((id) => REPORT_ID_RE.test(id))
    .slice(0, 8);

  const viewPrefixText = payload.stageViewTitle
    ? `${payload.stageViewTitle}${payload.stageViewId && payload.stageViewId !== payload.stageViewTitle ? ` (${payload.stageViewId})` : ''}`
    : (payload.stageViewId ?? '');

  const candidateLines: string[] = [];
  if (viewPrefixText) {
    candidateLines.push(`- 视角：${viewPrefixText}`);
  }
  if (hasSemanticMissing) {
    candidateLines.push(`- 语义缺失码：${payload.excludeSemanticMissing ? '已排除' : '含原始语义缺失码'}`);
  }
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
    hasSemanticMissing,
    missingModeLabel,
    focusedEntityLabel,
    selectedVariableLabel,
    prefix,
    byteLength,
  };
}

/**
 * Format active lightweight Stage Context metadata into a bounded (`<= 1 KiB`) prompt prefix.
 * Returns `''` when disabled or unbound.
 */
export function buildStageContextPrefix(
  workspaceId: string | null | undefined,
  slice: WorkspaceStageSlice,
): string {
  if (!slice.stageContextEnabled) return '';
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
 * Format a parsed Stage Context header into clean, localized UI summary lines,
 * omitting internal identifiers (`stageViewId`, `analysisIndexFingerprint`, and
 * internal card IDs) from the rendered `<details>` block.
 */
export function formatStageContextDisplay(
  header: ParsedStageContextHeader,
  locale: 'zh' | 'en' = 'zh',
): { summaryLine: string; lines: string[] } {
  const isEn = locale === 'en';
  const cleanView = header.view
    ? header.view.replace(/\s*\([a-z0-9][a-z0-9_.:/-]*\)\s*$/i, '').trim()
    : '';
  const missingDisplay = header.missingMode
    ? (header.missingMode.includes('排除')
        ? (isEn ? 'Semantic missing excluded' : '已排除语义缺失码')
        : (isEn ? 'Raw missing included' : '含原始语义缺失码'))
    : '';
  const summaryParts = [
    cleanView,
    header.sharedFilters,
    missingDisplay
      ? (header.missingMode?.includes('排除')
          ? (isEn ? 'missing excluded' : '排除缺失码')
          : (isEn ? 'missing included' : '含缺失码'))
      : undefined,
    header.focusedEntity
      ? (isEn ? `Focus: ${header.focusedEntity}` : `聚焦 ${header.focusedEntity}`)
      : undefined,
  ].filter(Boolean);

  const lines: string[] = [];
  if (cleanView) lines.push(isEn ? `View: ${cleanView}` : `视角：${cleanView}`);
  if (missingDisplay) lines.push(isEn ? `Missing values: ${missingDisplay}` : `语义缺失码：${missingDisplay}`);
  if (header.sharedFilters) lines.push(isEn ? `Shared filters: ${header.sharedFilters}` : `共享筛选：${header.sharedFilters}`);
  if (header.focusedEntity) lines.push(isEn ? `Focused entity: ${header.focusedEntity}` : `聚焦实体：${header.focusedEntity}`);
  if (header.selectedVariable) lines.push(isEn ? `Variable: ${header.selectedVariable}` : `当前变量：${header.selectedVariable}`);

  return {
    summaryLine: summaryParts.join(' · ') || (isEn ? 'Stage context' : '舞台上下文'),
    lines,
  };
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

export {
  extractGenerativeViewsFromMarkdown,
  summarizeActiveStageViewsForRouting,
};
