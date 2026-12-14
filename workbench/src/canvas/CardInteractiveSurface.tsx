/**
 * Direct typed renderer for Thought Node **Card Interactive View**
 * (`卡面交互视图`, ADR-0015 / ADR-0032 / Ticket #136).
 *
 * Architectural boundaries:
 * - Zero external runtime URL and zero framework brand text in user-facing UI.
 * - All rendered labels, table cells, steps, caveats, and chips come verbatim from the
 *   deterministic AST slice (`sliceMarkdownForCardView`).
 * - Strictly enforces max 2 blocks via `validateCardViewDecision` and fails closed
 *   (returning `fallback` or `null`) on any mismatch or invalid block.
 * - All card-local interactions (`selectedOptionKeys`, `checkedStepIndices`,
 *   `expandedCalloutIds`) persist locally without mutating `response` or triggering
 *   Premise Drift; follow-up clicks only prefill an independent child branch draft.
 */
import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from 'react';
import {
  CARD_VIEW_MAX_BLOCKS,
  validateCardViewDecision,
  type CardCalloutCandidateBlock,
  type CardCandidateBlock,
  type CardChecklistCandidateBlock,
  type CardChecklistItem,
  type CardFollowupCandidateBlock,
  type CardInteractiveViewLocalState,
  type CardInteractiveViewRecord,
  type CardTableCandidateBlock,
  type CardTableRow,
  type CardWidgetKind,
  type SlicedCardMarkdown,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import { Icon } from './icons.tsx';
import type { WorkbenchLocale } from '../lib/settings.ts';

const MAX_SELECTED_OPTIONS = 2;
export const CARD_VIEW_MAX_VISIBLE_ITEMS = 4;
const HAN_CHAR_RE = /\p{Script=Han}/u;

interface ResolvedCardBlockSlot {
  widgetKind: CardWidgetKind;
  block: CardCandidateBlock;
}

interface CardInteractiveHostContextValue {
  nodeId: string;
  locale: WorkbenchLocale;
  leadText: string;
  localState: CardInteractiveViewLocalState;
  readOnly: boolean;
  optionMatrixCount: number;
  onFollowupDraft: (promptText: string, label: string) => void;
  onJumpAnchor: (anchorId: string) => void;
  onUpdateLocalState: (nextLocalState: CardInteractiveViewLocalState | undefined) => void;
}

const CardInteractiveHostContext = createContext<CardInteractiveHostContextValue | null>(null);

// --- Pure interaction helpers (exported for deterministic unit tests) ---

export function optionRowSelectionKey(blockId: string, rowKey: string, optionMatrixCount: number): string {
  return optionMatrixCount > 1 ? `${blockId}:${rowKey}` : rowKey;
}

export function toggleSelectedOptionKeys(
  currentKeys: readonly string[] | undefined,
  targetKey: string,
  allowedKeys?: ReadonlySet<string>,
): string[] {
  const base = (currentKeys ?? []).filter((key) => !allowedKeys || allowedKeys.has(key));
  if (base.includes(targetKey)) {
    return base.filter((key) => key !== targetKey);
  }
  const appended = [...base, targetKey];
  return appended.length > MAX_SELECTED_OPTIONS
    ? appended.slice(appended.length - MAX_SELECTED_OPTIONS)
    : appended;
}

export function toggleCheckedStepIndices(
  currentIndices: readonly number[] | undefined,
  stepIndex: number,
): number[] {
  const set = new Set(currentIndices ?? []);
  if (set.has(stepIndex)) {
    set.delete(stepIndex);
  } else {
    set.add(stepIndex);
  }
  return [...set].sort((a, b) => a - b);
}

export function toggleExpandedCalloutIds(
  currentIds: readonly string[] | undefined,
  blockId: string,
): string[] {
  const base = currentIds ?? [];
  if (base.includes(blockId)) {
    return base.filter((id) => id !== blockId);
  }
  return [...base, blockId];
}

export function toggleExpandedSecondaryBlockIds(
  currentIds: readonly string[] | undefined,
  blockId: string,
): string[] {
  const base = currentIds ?? [];
  if (base.includes(blockId)) {
    return base.filter((id) => id !== blockId);
  }
  return [...base, blockId];
}

export interface ChecklistFollowupTarget {
  item: CardChecklistItem;
  mode: 'selected' | 'next';
}

function normalizeLeadTitleText(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:\.{2,}|…)+$/u, '')
    .replace(/[:：。.;；!！?？]+$/u, '')
    .trim()
    .toLowerCase();
}

export function isBlockTitleRedundantWithLead(
  blockTitle: string | undefined,
  leadText: string | undefined,
): boolean {
  const normTitle = normalizeLeadTitleText(blockTitle);
  const normLead = normalizeLeadTitleText(leadText);
  if (!normTitle || !normLead) return false;
  if (normTitle === normLead) return true;
  if (normLead.includes(normTitle)) return true;
  if (normLead.length >= 6 && normTitle.startsWith(normLead)) return true;
  return false;
}

export function resolveChecklistFollowupTarget(
  items: readonly CardChecklistItem[],
  checkedIndices: readonly number[] | undefined,
  focusedStepIndex: number | null,
): ChecklistFollowupTarget | null {
  if (items.length === 0) return null;
  if (focusedStepIndex !== null) {
    const focused = items.find((item) => item.index === focusedStepIndex);
    if (focused) {
      return { item: focused, mode: 'selected' };
    }
  }
  const checkedSet = new Set(checkedIndices ?? []);
  const firstUnchecked = items.find((item) => !checkedSet.has(item.index));
  if (firstUnchecked) {
    return { item: firstUnchecked, mode: 'next' };
  }
  return { item: items[items.length - 1], mode: 'next' };
}

export function cleanCardLocalState(
  state: CardInteractiveViewLocalState,
): CardInteractiveViewLocalState | undefined {
  const selectedOptionKeys = state.selectedOptionKeys && state.selectedOptionKeys.length > 0
    ? state.selectedOptionKeys
    : undefined;
  const checkedStepIndices = state.checkedStepIndices && state.checkedStepIndices.length > 0
    ? state.checkedStepIndices
    : undefined;
  const expandedCalloutIds = state.expandedCalloutIds && state.expandedCalloutIds.length > 0
    ? state.expandedCalloutIds
    : undefined;
  if (!selectedOptionKeys && !checkedStepIndices && !expandedCalloutIds) {
    return undefined;
  }
  return {
    ...(selectedOptionKeys ? { selectedOptionKeys } : {}),
    ...(checkedStepIndices ? { checkedStepIndices } : {}),
    ...(expandedCalloutIds ? { expandedCalloutIds } : {}),
  };
}

export function buildOptionSingleFollowupPrompt(row: CardTableRow): string {
  const label = row.label.trim();
  const detail = row.detail.trim();
  const isZh = HAN_CHAR_RE.test(label) || HAN_CHAR_RE.test(detail);
  if (isZh) {
    if (detail) {
      return `沿着「${detail}」深入展开「${label}」：请给出具体分析步骤、变量设定与注意事项。`;
    }
    return `围绕「${label}」深入展开：请给出具体分析步骤、关键前提与注意事项。`;
  }
  if (detail) {
    return `Elaborate on "${label}" using "${detail}": outline concrete steps, key assumptions, and caveats.`;
  }
  return `Elaborate on "${label}": outline concrete steps, key assumptions, and caveats.`;
}

export function buildOptionCompareFollowupPrompt(rows: readonly CardTableRow[]): string {
  if (rows.length === 0) return '';
  if (rows.length === 1) return buildOptionSingleFollowupPrompt(rows[0]);
  const [first, second] = rows;
  const isZh = HAN_CHAR_RE.test(first.label)
    || HAN_CHAR_RE.test(first.detail)
    || HAN_CHAR_RE.test(second.label)
    || HAN_CHAR_RE.test(second.detail);
  const describe = (row: CardTableRow) => {
    const label = row.label.trim();
    const detail = row.detail.trim();
    if (!detail) return label;
    return isZh ? `${label}（${detail}）` : `${label} (${detail})`;
  };
  if (isZh) {
    return `对比「${describe(first)}」与「${describe(second)}」：请说明两者的适用条件、核心差异与优先选择建议。`;
  }
  return `Compare "${describe(first)}" vs "${describe(second)}": clarify when each applies, key trade-offs, and recommended next steps.`;
}

export function buildChecklistStepFollowupPrompt(item: CardChecklistItem): string {
  const text = item.text.trim();
  const stepNo = item.index + 1;
  if (HAN_CHAR_RE.test(text)) {
    return `从第 ${stepNo} 步继续展开：「${text}」——请给出这一步的具体操作细节与核查要点。`;
  }
  return `Expand on step ${stepNo} ("${text}"): provide concrete execution details and verification checks.`;
}

export function resolveCardInteractiveSlots(
  record: Pick<CardInteractiveViewRecord, 'responseFingerprint' | 'selectedBlocks'> | null | undefined,
  sliced: SlicedCardMarkdown | null | undefined,
): ResolvedCardBlockSlot[] | null {
  if (!record || !sliced) return null;
  if (record.responseFingerprint !== sliced.responseFingerprint) return null;
  const validated = validateCardViewDecision(
    { shouldUpgrade: true, blocks: record.selectedBlocks },
    sliced,
  );
  if (!validated || !validated.shouldUpgrade || validated.blocks.length === 0) {
    return null;
  }
  if (validated.blocks.length > CARD_VIEW_MAX_BLOCKS) {
    return null;
  }
  const byId = new Map<string, CardCandidateBlock>();
  for (const block of sliced.blocks) {
    byId.set(block.id, block);
  }
  const slots: ResolvedCardBlockSlot[] = [];
  for (const entry of validated.blocks) {
    const block = byId.get(entry.blockId);
    if (!block) return null;
    if (!block.compatibleWidgets.includes(entry.widgetKind)) return null;
    slots.push({ widgetKind: entry.widgetKind, block });
  }
  return slots.length > 0 ? slots : null;
}

// --- 4 Domain-Neutral Interactive Widgets (calibrated for 408px Thought Nodes) ---

function stopCanvasPropagation(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

function CardOptionMatrixView({ block }: { block: CardTableCandidateBlock }) {
  const host = useContext(CardInteractiveHostContext);
  if (!host) return null;

  const rowKeySet = new Set(
    block.data.rows.map((row) => optionRowSelectionKey(block.id, row.key, host.optionMatrixCount)),
  );
  const blockSelectedKeys = (host.localState.selectedOptionKeys ?? []).filter((key) => rowKeySet.has(key));
  const selectedRows = block.data.rows.filter((row) => (
    blockSelectedKeys.includes(optionRowSelectionKey(block.id, row.key, host.optionMatrixCount))
  ));
  const selectedCount = selectedRows.length;

  const handleToggleRow = (rowKey: string) => {
    if (host.readOnly) return;
    const scopedKey = optionRowSelectionKey(block.id, rowKey, host.optionMatrixCount);
    const otherBlockKeys = (host.localState.selectedOptionKeys ?? []).filter((key) => !rowKeySet.has(key));
    const nextBlockKeys = toggleSelectedOptionKeys(blockSelectedKeys, scopedKey, rowKeySet);
    host.onUpdateLocalState(cleanCardLocalState({
      ...host.localState,
      selectedOptionKeys: [...otherBlockKeys, ...nextBlockKeys],
    }));
  };

  const isEn = host.locale === 'en';
  const visibleRows = block.data.rows.slice(0, CARD_VIEW_MAX_VISIBLE_ITEMS);
  const hiddenCount = Math.max(0, block.data.rows.length - visibleRows.length);
  const omitBlockTitle = isBlockTitleRedundantWithLead(block.title, host.leadText);
  const deriveButtonLabel = selectedCount >= 2
    ? (isEn ? 'Compare 2 selected' : '对比已选 2 项派生追问')
    : (isEn ? 'Follow up on selected' : '基于已选 1 项派生追问');

  return (
    <section
      className="wb-card-option-matrix nodrag nopan"
      data-card-widget="option_matrix"
      data-card-block-id={block.id}
      aria-label={block.title || (isEn ? 'Candidate options' : '候选方案对比')}
    >
      <div className={`wb-card-block-head${omitBlockTitle ? ' is-title-omitted' : ''}`}>
        {omitBlockTitle ? null : (
          <span className="wb-card-block-title">{block.title || (isEn ? 'Candidate options' : '候选方案对比')}</span>
        )}
        <span className="wb-card-block-hint">{isEn ? 'Pick 1 to ask · 2 to compare' : '单选追问 · 多选 2 项对比'}</span>
      </div>
      <div className="wb-card-option-list" role="group" aria-label={isEn ? 'Option list' : '可选项列表'}>
        {visibleRows.map((row) => {
          const scopedKey = optionRowSelectionKey(block.id, row.key, host.optionMatrixCount);
          const isSelected = blockSelectedKeys.includes(scopedKey);
          return (
            <div
              key={row.key}
              className={`wb-card-option-row nodrag nopan${isSelected ? ' is-selected' : ''}`}
              data-card-option-row={row.key}
              data-selected={isSelected ? 'true' : 'false'}
              onPointerDown={stopCanvasPropagation}
              onMouseDown={stopCanvasPropagation}
            >
              <label
                className="wb-card-option-main nodrag nopan"
                onClick={stopCanvasPropagation}
              >
                <input
                  type="checkbox"
                  className="wb-card-option-checkbox nodrag nopan"
                  data-card-option-checkbox={row.key}
                  checked={isSelected}
                  disabled={host.readOnly}
                  aria-label={isEn ? `Select option: ${row.label}` : `选择方案：${row.label}`}
                  onChange={() => handleToggleRow(row.key)}
                />
                <span className="wb-card-option-text">
                  <span className="wb-card-option-label">{row.label}</span>
                  {row.detail ? <span className="wb-card-option-detail">{row.detail}</span> : null}
                </span>
              </label>
            </div>
          );
        })}
      </div>
      {hiddenCount > 0 ? (
        <button
          type="button"
          className="wb-card-overflow-cue nodrag nopan"
          data-card-overflow-cue={block.id}
          data-card-overflow-count={hiddenCount}
          data-card-jump-anchor={block.anchorId}
          onPointerDown={stopCanvasPropagation}
          onMouseDown={stopCanvasPropagation}
          onClick={(event) => {
            event.stopPropagation();
            host.onJumpAnchor(block.anchorId);
          }}
        >
          {isEn
            ? `+${hiddenCount} more · View full content`
            : `还有 ${hiddenCount} 项 · 查看完整内容`}
        </button>
      ) : null}
      <div className="wb-card-option-actions">
        {selectedCount > 0 ? (
          <button
            type="button"
            className="wb-card-action-primary nodrag nopan"
            data-card-option-derive=""
            data-selected-count={selectedCount}
            disabled={host.readOnly}
            onPointerDown={stopCanvasPropagation}
            onMouseDown={stopCanvasPropagation}
            onClick={(event) => {
              event.stopPropagation();
              if (host.readOnly || selectedCount === 0) return;
              const promptText = buildOptionCompareFollowupPrompt(selectedRows);
              const label = selectedRows.map((row) => row.label).join(' / ');
              host.onFollowupDraft(promptText, label);
            }}
          >
            {deriveButtonLabel}
          </button>
        ) : (
          <span className="wb-card-option-hint" data-card-option-derive-hint="">
            {isEn ? 'Select 1 to follow up or 2 to compare' : '勾选 1 项追问或 2 项对比'}
          </span>
        )}
        <button
          type="button"
          className="wb-card-action-secondary nodrag nopan"
          data-card-jump-anchor={block.anchorId}
          onPointerDown={stopCanvasPropagation}
          onMouseDown={stopCanvasPropagation}
          onClick={(event) => {
            event.stopPropagation();
            host.onJumpAnchor(block.anchorId);
          }}
        >
          {isEn ? 'Locate table in drawer' : '定位右侧对照表'}
        </button>
      </div>
    </section>
  );
}

function CardActionChecklistView({ block }: { block: CardChecklistCandidateBlock }) {
  const host = useContext(CardInteractiveHostContext);
  const [focusedStepIndex, setFocusedStepIndex] = useState<number | null>(null);
  if (!host) return null;

  const isEn = host.locale === 'en';
  const validIndices = new Set(block.data.items.map((item) => item.index));
  const checkedSet = new Set((host.localState.checkedStepIndices ?? []).filter((idx) => validIndices.has(idx)));
  const total = block.data.items.length;
  const visibleItems = block.data.items.slice(0, CARD_VIEW_MAX_VISIBLE_ITEMS);
  const hiddenCount = Math.max(0, total - visibleItems.length);
  const omitBlockTitle = isBlockTitleRedundantWithLead(block.title, host.leadText);
  const checkedCount = checkedSet.size;
  const followupTarget = resolveChecklistFollowupTarget(
    block.data.items,
    host.localState.checkedStepIndices,
    focusedStepIndex,
  );

  const handleToggleStep = (stepIndex: number) => {
    if (host.readOnly) return;
    const nextIndices = toggleCheckedStepIndices(host.localState.checkedStepIndices, stepIndex);
    host.onUpdateLocalState(cleanCardLocalState({
      ...host.localState,
      checkedStepIndices: nextIndices,
    }));
  };

  return (
    <section
      className="wb-card-checklist nodrag nopan"
      data-card-widget="action_checklist"
      data-card-block-id={block.id}
      aria-label={block.title || (isEn ? 'Action steps' : '推进路线与步骤')}
    >
      <div className={`wb-card-block-head${omitBlockTitle ? ' is-title-omitted' : ''}`}>
        {omitBlockTitle ? null : (
          <span className="wb-card-block-title">{block.title || (isEn ? 'Action steps' : '推进路线与步骤')}</span>
        )}
        <span className="wb-card-block-hint wb-tabular" data-card-checklist-progress="">
          {isEn ? `${checkedCount} / ${total} done` : `已勾选 ${checkedCount} / ${total}`}
        </span>
      </div>
      <div className="wb-card-checklist-list" role="group" aria-label={isEn ? 'Step checklist' : '步骤清单'}>
        {visibleItems.map((item) => {
          const isChecked = checkedSet.has(item.index);
          const isFocused = focusedStepIndex === item.index;
          return (
            <div
              key={item.index}
              className={`wb-card-checklist-row nodrag nopan${isChecked ? ' is-checked' : ''}${isFocused ? ' is-focused' : ''}`}
              data-card-checklist-row={item.index}
              data-checked={isChecked ? 'true' : 'false'}
              data-focused={isFocused ? 'true' : 'false'}
              onPointerDown={stopCanvasPropagation}
              onMouseDown={stopCanvasPropagation}
            >
              <input
                type="checkbox"
                className="wb-card-option-checkbox nodrag nopan"
                data-card-checklist-checkbox={item.index}
                checked={isChecked}
                disabled={host.readOnly}
                aria-label={isEn ? `Mark step ${item.index + 1}: ${item.text}` : `标记步骤 ${item.index + 1}：${item.text}`}
                onClick={stopCanvasPropagation}
                onChange={() => handleToggleStep(item.index)}
              />
              <button
                type="button"
                className="wb-card-checklist-main wb-card-checklist-select nodrag nopan"
                data-card-checklist-select={item.index}
                aria-pressed={isFocused}
                onPointerDown={stopCanvasPropagation}
                onMouseDown={stopCanvasPropagation}
                onClick={(event) => {
                  event.stopPropagation();
                  setFocusedStepIndex((prev) => (prev === item.index ? null : item.index));
                }}
              >
                {item.ordered ? (
                  <span className="wb-card-checklist-step-num" aria-hidden="true">
                    {item.index + 1}
                  </span>
                ) : null}
                <span className="wb-card-checklist-text">{item.text}</span>
              </button>
            </div>
          );
        })}
      </div>
      {hiddenCount > 0 ? (
        <button
          type="button"
          className="wb-card-overflow-cue nodrag nopan"
          data-card-overflow-cue={block.id}
          data-card-overflow-count={hiddenCount}
          data-card-jump-anchor={block.anchorId}
          onPointerDown={stopCanvasPropagation}
          onMouseDown={stopCanvasPropagation}
          onClick={(event) => {
            event.stopPropagation();
            host.onJumpAnchor(block.anchorId);
          }}
        >
          {isEn
            ? `+${hiddenCount} more · View full content`
            : `还有 ${hiddenCount} 项 · 查看完整内容`}
        </button>
      ) : null}
      <div className="wb-card-checklist-footer">
        {followupTarget ? (
          <button
            type="button"
            className="wb-card-action-primary nodrag nopan"
            data-card-checklist-followup=""
            data-target-step-index={followupTarget.item.index}
            disabled={host.readOnly}
            aria-label={
              isEn
                ? `Follow up from step ${followupTarget.item.index + 1}: ${followupTarget.item.text}`
                : `从第 ${followupTarget.item.index + 1} 步追问：${followupTarget.item.text}`
            }
            onPointerDown={stopCanvasPropagation}
            onMouseDown={stopCanvasPropagation}
            onClick={(event) => {
              event.stopPropagation();
              if (host.readOnly) return;
              host.onFollowupDraft(
                buildChecklistStepFollowupPrompt(followupTarget.item),
                followupTarget.item.text,
              );
            }}
          >
            {followupTarget.mode === 'selected'
              ? (isEn ? 'Follow up selected step' : '从选中步骤追问')
              : (isEn ? 'Follow up next step' : '从下一步追问')}
          </button>
        ) : null}
        <button
          type="button"
          className="wb-card-action-secondary nodrag nopan"
          data-card-jump-anchor={block.anchorId}
          onPointerDown={stopCanvasPropagation}
          onMouseDown={stopCanvasPropagation}
          onClick={(event) => {
            event.stopPropagation();
            host.onJumpAnchor(block.anchorId);
          }}
        >
          {isEn ? 'Locate steps in drawer' : '定位右侧步骤'}
        </button>
      </div>
    </section>
  );
}

function CardFollowupChoicesView({ block }: { block: CardFollowupCandidateBlock }) {
  const host = useContext(CardInteractiveHostContext);
  if (!host) return null;

  const isEn = host.locale === 'en';
  const fallbackTitle = isEn ? 'Clarify premises' : '快速明确研究前提';
  const omitBlockTitle = isBlockTitleRedundantWithLead(block.title, host.leadText);

  return (
    <section
      className="wb-card-followup-block nodrag nopan"
      data-card-widget="followup_choices"
      data-card-block-id={block.id}
      aria-label={block.title || fallbackTitle}
    >
      {omitBlockTitle ? null : (
        <div className="wb-card-block-head">
          <span className="wb-card-block-title">{block.title || fallbackTitle}</span>
        </div>
      )}
      <div className="wb-card-followup-chips">
        {block.data.choices.map((choice) => (
          <button
            key={choice.key}
            type="button"
            className="wb-card-followup-chip nodrag nopan"
            data-card-followup-chip={choice.key}
            disabled={host.readOnly}
            onPointerDown={stopCanvasPropagation}
            onMouseDown={stopCanvasPropagation}
            onClick={(event) => {
              event.stopPropagation();
              if (host.readOnly) return;
              host.onFollowupDraft(choice.draftPrompt, choice.label);
            }}
          >
            {choice.label}
          </button>
        ))}
      </div>
    </section>
  );
}

function CardCalloutBlockView({ block }: { block: CardCalloutCandidateBlock }) {
  const host = useContext(CardInteractiveHostContext);
  const [ephemeralExpanded, setEphemeralExpanded] = useState<boolean | null>(null);
  if (!host) return null;

  const isEn = host.locale === 'en';
  const persistedExpanded = (host.localState.expandedCalloutIds ?? []).includes(block.id);
  const isExpanded = host.readOnly && ephemeralExpanded !== null ? ephemeralExpanded : persistedExpanded;
  const title = block.data.title || block.title || (isEn ? 'Caveat' : '注意事项');

  const handleToggle = (event: { stopPropagation: () => void }) => {
    event.stopPropagation();
    if (host.readOnly) {
      setEphemeralExpanded(!isExpanded);
      return;
    }
    const nextIds = toggleExpandedCalloutIds(host.localState.expandedCalloutIds, block.id);
    host.onUpdateLocalState(cleanCardLocalState({
      ...host.localState,
      expandedCalloutIds: nextIds,
    }));
  };

  return (
    <section
      className={`wb-card-callout nodrag nopan${isExpanded ? ' is-expanded' : ''}`}
      data-card-widget="callout"
      data-card-block-id={block.id}
      data-expanded={isExpanded ? 'true' : 'false'}
      aria-label={title}
    >
      <div className="wb-card-callout-head">
        <button
          type="button"
          className="wb-card-callout-toggle nodrag nopan"
          data-card-callout-toggle={block.id}
          aria-expanded={isExpanded}
          onPointerDown={stopCanvasPropagation}
          onMouseDown={stopCanvasPropagation}
          onClick={handleToggle}
        >
          <span className="wb-card-callout-icon" aria-hidden="true">
            <Icon name="alert" size={13} />
          </span>
          <span className="wb-card-callout-title">{title}</span>
          {!isExpanded ? (
            <span className="wb-card-callout-summary">{block.data.summary}</span>
          ) : null}
          <span className="wb-card-callout-chevron" aria-hidden="true">
            <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size={12} />
          </span>
        </button>
        <button
          type="button"
          className="wb-card-callout-jump nodrag nopan"
          data-card-jump-anchor={block.anchorId}
          onPointerDown={stopCanvasPropagation}
          onMouseDown={stopCanvasPropagation}
          onClick={(event) => {
            event.stopPropagation();
            host.onJumpAnchor(block.anchorId);
          }}
        >
          {isEn ? 'Locate section in drawer' : '定位右侧段落'}
        </button>
      </div>
      {isExpanded ? (
        <p className="wb-card-callout-body" data-card-callout-body={block.id}>
          {block.data.body}
        </p>
      ) : null}
    </section>
  );
}

// --- Headless SurfaceCatalog definition (zero external runtime) ---

function renderResolvedCardSlot(slot: ResolvedCardBlockSlot): ReactNode {
  if (slot.widgetKind === 'option_matrix' && slot.block.rawKind === 'table') {
    return <CardOptionMatrixView block={slot.block} />;
  }
  if (slot.widgetKind === 'action_checklist' && slot.block.rawKind === 'checklist') {
    return <CardActionChecklistView block={slot.block} />;
  }
  if (slot.widgetKind === 'followup_choices' && slot.block.rawKind === 'followup_prompt') {
    return <CardFollowupChoicesView block={slot.block} />;
  }
  if (slot.widgetKind === 'callout' && slot.block.rawKind === 'callout') {
    return <CardCalloutBlockView block={slot.block} />;
  }
  return null;
}

function describeSecondarySlot(
  slot: ResolvedCardBlockSlot,
  locale: WorkbenchLocale,
): { kindLabel: string; title: string; countLabel: string } {
  const isEn = locale === 'en';
  if (slot.widgetKind === 'option_matrix' && slot.block.rawKind === 'table') {
    const n = slot.block.data.rows.length;
    return {
      kindLabel: isEn ? 'Options' : '方案对比',
      title: slot.block.title || (isEn ? 'Candidate options' : '候选方案对比'),
      countLabel: isEn ? `${n} items` : `${n} 项`,
    };
  }
  if (slot.widgetKind === 'action_checklist' && slot.block.rawKind === 'checklist') {
    const n = slot.block.data.items.length;
    return {
      kindLabel: isEn ? 'Steps' : '推进步骤',
      title: slot.block.title || (isEn ? 'Action steps' : '推进路线与步骤'),
      countLabel: isEn ? `${n} steps` : `${n} 步`,
    };
  }
  if (slot.widgetKind === 'followup_choices' && slot.block.rawKind === 'followup_prompt') {
    const n = slot.block.data.choices.length;
    return {
      kindLabel: isEn ? 'Follow-up' : '快捷追问',
      title: slot.block.title || (isEn ? 'Clarify premises' : '快速明确研究前提'),
      countLabel: isEn ? `${n} choices` : `${n} 项`,
    };
  }
  if (slot.widgetKind === 'callout' && slot.block.rawKind === 'callout') {
    return {
      kindLabel: isEn ? 'Note' : '注意事项',
      title: slot.block.data.title || slot.block.title || (isEn ? 'Caveat' : '注意事项'),
      countLabel: isEn ? '1 note' : '1 条',
    };
  }
  return {
    kindLabel: isEn ? 'Block' : '交互块',
    title: slot.block.title || slot.block.id,
    countLabel: '',
  };
}

function CardSecondaryBlockDisclosure({
  slot,
  expanded,
  locale,
  onToggle,
}: {
  slot: ResolvedCardBlockSlot;
  expanded: boolean;
  locale: WorkbenchLocale;
  onToggle: () => void;
}) {
  const meta = describeSecondarySlot(slot, locale);
  return (
    <div
      className={`wb-card-disclosure nodrag nopan${expanded ? ' is-expanded' : ''}`}
      data-card-block-disclosure-wrap={slot.block.id}
    >
      <button
        type="button"
        className="wb-card-disclosure-toggle nodrag nopan"
        data-card-block-disclosure={slot.block.id}
        data-card-block-kind={slot.widgetKind}
        aria-expanded={expanded}
        onPointerDown={stopCanvasPropagation}
        onMouseDown={stopCanvasPropagation}
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
      >
        <span className="wb-card-disclosure-kind">{meta.kindLabel}</span>
        <span className="wb-card-disclosure-title">{meta.title}</span>
        {meta.countLabel ? (
          <span className="wb-card-disclosure-count wb-tabular">{meta.countLabel}</span>
        ) : null}
        <span className="wb-card-disclosure-chevron" aria-hidden="true">
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
        </span>
      </button>
      {expanded ? (
        <div className="wb-card-disclosure-body">
          {renderResolvedCardSlot(slot)}
        </div>
      ) : null}
    </div>
  );
}

export interface CardInteractiveSurfaceProps {
  nodeId: string;
  record: CardInteractiveViewRecord;
  sliced: SlicedCardMarkdown;
  locale?: WorkbenchLocale;
  readOnly?: boolean;
  defaultExpandedSecondaryBlockIds?: readonly string[];
  fallback?: ReactNode;
  onFollowupDraft: (promptText: string, label: string) => void;
  onJumpAnchor: (anchorId: string) => void;
  onUpdateLocalState: (nextLocalState: CardInteractiveViewLocalState | undefined) => void;
}

export function CardInteractiveSurface({
  nodeId,
  record,
  sliced,
  locale = 'zh',
  readOnly = false,
  defaultExpandedSecondaryBlockIds,
  fallback = null,
  onFollowupDraft,
  onJumpAnchor,
  onUpdateLocalState,
}: CardInteractiveSurfaceProps) {
  const [expandedSecondaryBlockIds, setExpandedSecondaryBlockIds] = useState<string[]>(
    () => [...(defaultExpandedSecondaryBlockIds ?? [])],
  );

  const resolvedSlots = useMemo(
    () => resolveCardInteractiveSlots(record, sliced),
    [record, sliced],
  );

  const optionMatrixCount = useMemo(
    () => (resolvedSlots ?? []).filter((slot) => slot.widgetKind === 'option_matrix').length,
    [resolvedSlots],
  );

  const hostValue = useMemo<CardInteractiveHostContextValue>(() => ({
    nodeId,
    locale,
    leadText: sliced.leadText,
    localState: record.localState ?? {},
    readOnly,
    optionMatrixCount,
    onFollowupDraft,
    onJumpAnchor,
    onUpdateLocalState,
  }), [nodeId, locale, sliced.leadText, record.localState, readOnly, optionMatrixCount, onFollowupDraft, onJumpAnchor, onUpdateLocalState]);

  if (!resolvedSlots) {
    return <>{fallback}</>;
  }

  return (
    <CardInteractiveHostContext.Provider value={hostValue}>
      <div
        className="wb-card-view-surface nodrag nopan"
        data-card-interactive-surface=""
        data-card-block-count={resolvedSlots.length}
      >
        {resolvedSlots.map((slot, index) => (
          <Fragment key={`${slot.block.id}:${slot.widgetKind}:${index}`}>
            {index === 0 ? (
              renderResolvedCardSlot(slot)
            ) : (
              <CardSecondaryBlockDisclosure
                slot={slot}
                expanded={expandedSecondaryBlockIds.includes(slot.block.id)}
                locale={locale}
                onToggle={() => setExpandedSecondaryBlockIds((prev) => toggleExpandedSecondaryBlockIds(prev, slot.block.id))}
              />
            )}
          </Fragment>
        ))}
      </div>
    </CardInteractiveHostContext.Provider>
  );
}
