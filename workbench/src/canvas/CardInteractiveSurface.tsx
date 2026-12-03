/**
 * Headless `<CopilotSurface>` renderer for Thought Node **Card Interactive View**
 * (`卡面交互视图`, ADR-0015 / Ticket #136).
 *
 * Architectural boundaries:
 * - Strictly reuses `CopilotSurface` / `SurfaceCatalog` / `createResearchPreviewProcessor`
 *   with ZERO external runtime URL and ZERO framework brand text in user-facing UI.
 * - All rendered labels, table cells, steps, caveats, and chips come verbatim from the
 *   deterministic AST slice (`sliceMarkdownForCardView`).
 * - Strictly enforces max 2 blocks via `validateCardViewDecision` and fails closed
 *   (returning `fallback` or `null`) on any mismatch, invalid block, or surface assembly error.
 * - All card-local interactions (`selectedOptionKeys`, `checkedStepIndices`,
 *   `expandedCalloutIds`) persist locally without mutating `response` or triggering
 *   Premise Drift; follow-up clicks only prefill an independent child branch draft.
 */
import { createContext, Fragment, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { z } from 'zod';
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
import {
  CopilotSurface,
  createCopilotCatalogComponent,
  useSurfaceValue,
  type CopilotCatalogComponent,
} from '../lib/copilotkit-bridge.tsx';
import {
  ChildListSchema,
  SurfaceCatalog,
  createResearchPreviewProcessor,
  researchPreviewVersion,
} from '../lib/research-preview-surface.ts';
import { Icon } from './icons.tsx';

const CARD_VIEW_SURFACE_ID = 'card-interactive-view';
const CARD_VIEW_CATALOG_ID = 'urn:phytory:card-interactive-view:1';
const MAX_SELECTED_OPTIONS = 2;
const HAN_CHAR_RE = /\p{Script=Han}/u;

const WIDGET_COMPONENT_NAMES: Record<CardWidgetKind, string> = {
  option_matrix: 'CardOptionMatrix',
  action_checklist: 'CardActionChecklist',
  followup_choices: 'CardFollowupChoices',
  callout: 'CardCalloutBlock',
};

interface ResolvedCardBlockSlot {
  widgetKind: CardWidgetKind;
  block: CardCandidateBlock;
}

interface CardInteractiveHostContextValue {
  nodeId: string;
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

  const deriveButtonLabel = selectedCount >= 2
    ? '对比已选 2 项派生追问'
    : selectedCount === 1
      ? '基于已选 1 项派生追问'
      : '选择 1–2 项派生追问';

  return (
    <section
      className="wb-card-option-matrix nodrag nopan"
      data-card-widget="option_matrix"
      data-card-block-id={block.id}
      aria-label={block.title || '候选方案对比'}
    >
      <div className="wb-card-block-head">
        <span className="wb-card-block-title">{block.title || '候选方案对比'}</span>
        <span className="wb-card-block-hint">单选追问 · 多选 2 项对比</span>
      </div>
      <div className="wb-card-option-list" role="group" aria-label="可选项列表">
        {block.data.rows.map((row) => {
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
                  aria-label={`选择方案：${row.label}`}
                  onChange={() => handleToggleRow(row.key)}
                />
                <span className="wb-card-option-text">
                  <span className="wb-card-option-label">{row.label}</span>
                  {row.detail ? <span className="wb-card-option-detail">{row.detail}</span> : null}
                </span>
              </label>
              <button
                type="button"
                className="wb-card-option-ask nodrag nopan"
                data-card-option-ask={row.key}
                disabled={host.readOnly}
                aria-label={`针对「${row.label}」发起追问`}
                onPointerDown={stopCanvasPropagation}
                onMouseDown={stopCanvasPropagation}
                onClick={(event) => {
                  event.stopPropagation();
                  if (host.readOnly) return;
                  host.onFollowupDraft(buildOptionSingleFollowupPrompt(row), row.label);
                }}
              >
                追问
              </button>
            </div>
          );
        })}
      </div>
      <div className="wb-card-option-actions">
        <button
          type="button"
          className="wb-card-action-primary nodrag nopan"
          data-card-option-derive=""
          data-selected-count={selectedCount}
          disabled={host.readOnly || selectedCount === 0}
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
          定位右侧对照表
        </button>
      </div>
    </section>
  );
}

function CardActionChecklistView({ block }: { block: CardChecklistCandidateBlock }) {
  const host = useContext(CardInteractiveHostContext);
  if (!host) return null;

  const validIndices = new Set(block.data.items.map((item) => item.index));
  const checkedSet = new Set((host.localState.checkedStepIndices ?? []).filter((idx) => validIndices.has(idx)));
  const total = block.data.items.length;
  const checkedCount = checkedSet.size;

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
      aria-label={block.title || '推进路线与步骤'}
    >
      <div className="wb-card-block-head">
        <span className="wb-card-block-title">{block.title || '推进路线与步骤'}</span>
        <span className="wb-card-block-hint wb-tabular" data-card-checklist-progress="">
          已勾选 {checkedCount} / {total}
        </span>
      </div>
      <div className="wb-card-checklist-list" role="group" aria-label="步骤清单">
        {block.data.items.map((item) => {
          const isChecked = checkedSet.has(item.index);
          return (
            <div
              key={item.index}
              className={`wb-card-checklist-row nodrag nopan${isChecked ? ' is-checked' : ''}`}
              data-card-checklist-row={item.index}
              data-checked={isChecked ? 'true' : 'false'}
              onPointerDown={stopCanvasPropagation}
              onMouseDown={stopCanvasPropagation}
            >
              <label
                className="wb-card-checklist-main nodrag nopan"
                onClick={stopCanvasPropagation}
              >
                <input
                  type="checkbox"
                  className="wb-card-option-checkbox nodrag nopan"
                  data-card-checklist-checkbox={item.index}
                  checked={isChecked}
                  disabled={host.readOnly}
                  aria-label={`标记步骤 ${item.index + 1}：${item.text}`}
                  onChange={() => handleToggleStep(item.index)}
                />
                {item.ordered ? (
                  <span className="wb-card-checklist-step-num" aria-hidden="true">
                    {item.index + 1}
                  </span>
                ) : null}
                <span className="wb-card-checklist-text">{item.text}</span>
              </label>
              <button
                type="button"
                className="wb-card-step-ask nodrag nopan"
                data-card-step-ask={item.index}
                disabled={host.readOnly}
                aria-label={`从第 ${item.index + 1} 步追问`}
                onPointerDown={stopCanvasPropagation}
                onMouseDown={stopCanvasPropagation}
                onClick={(event) => {
                  event.stopPropagation();
                  if (host.readOnly) return;
                  host.onFollowupDraft(buildChecklistStepFollowupPrompt(item), item.text);
                }}
              >
                追问
              </button>
            </div>
          );
        })}
      </div>
      <div className="wb-card-checklist-footer">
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
          定位右侧步骤
        </button>
      </div>
    </section>
  );
}

function CardFollowupChoicesView({ block }: { block: CardFollowupCandidateBlock }) {
  const host = useContext(CardInteractiveHostContext);
  if (!host) return null;

  return (
    <section
      className="wb-card-followup-block nodrag nopan"
      data-card-widget="followup_choices"
      data-card-block-id={block.id}
      aria-label={block.title || '快速明确研究前提'}
    >
      <div className="wb-card-block-head">
        <span className="wb-card-block-title">{block.title || '快速明确研究前提'}</span>
      </div>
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

  const persistedExpanded = (host.localState.expandedCalloutIds ?? []).includes(block.id);
  const isExpanded = host.readOnly && ephemeralExpanded !== null ? ephemeralExpanded : persistedExpanded;
  const title = block.data.title || block.title || '注意事项';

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
          定位右侧段落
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

const slotPropSchema = z.object({
  slotPath: z.string().regex(/^\/slots\/slot[01]$/),
}).strict();

const cardInteractiveCatalog = new SurfaceCatalog<CopilotCatalogComponent>(
  CARD_VIEW_CATALOG_ID,
  researchPreviewVersion,
  [
    createCopilotCatalogComponent(
      {
        name: 'CardInteractiveRoot',
        schema: z.object({ children: ChildListSchema.min(1).max(CARD_VIEW_MAX_BLOCKS) }).strict(),
      },
      ({ context, buildChild }) => {
        const children = context.componentModel.properties.children as string[];
        return (
          <div
            className="wb-card-view-surface nodrag nopan"
            data-card-interactive-surface=""
            data-card-block-count={children.length}
          >
            {children.map((childId) => (
              <Fragment key={childId}>{buildChild(childId)}</Fragment>
            ))}
          </div>
        );
      },
    ),
    createCopilotCatalogComponent(
      { name: 'CardOptionMatrix', schema: slotPropSchema },
      ({ context }) => {
        const slot = useSurfaceValue<ResolvedCardBlockSlot>(
          context.dataModel,
          context.componentModel.properties.slotPath as string,
        );
        if (!slot || slot.widgetKind !== 'option_matrix' || slot.block.rawKind !== 'table') {
          return null;
        }
        return <CardOptionMatrixView block={slot.block} />;
      },
    ),
    createCopilotCatalogComponent(
      { name: 'CardActionChecklist', schema: slotPropSchema },
      ({ context }) => {
        const slot = useSurfaceValue<ResolvedCardBlockSlot>(
          context.dataModel,
          context.componentModel.properties.slotPath as string,
        );
        if (!slot || slot.widgetKind !== 'action_checklist' || slot.block.rawKind !== 'checklist') {
          return null;
        }
        return <CardActionChecklistView block={slot.block} />;
      },
    ),
    createCopilotCatalogComponent(
      { name: 'CardFollowupChoices', schema: slotPropSchema },
      ({ context }) => {
        const slot = useSurfaceValue<ResolvedCardBlockSlot>(
          context.dataModel,
          context.componentModel.properties.slotPath as string,
        );
        if (!slot || slot.widgetKind !== 'followup_choices' || slot.block.rawKind !== 'followup_prompt') {
          return null;
        }
        return <CardFollowupChoicesView block={slot.block} />;
      },
    ),
    createCopilotCatalogComponent(
      { name: 'CardCalloutBlock', schema: slotPropSchema },
      ({ context }) => {
        const slot = useSurfaceValue<ResolvedCardBlockSlot>(
          context.dataModel,
          context.componentModel.properties.slotPath as string,
        );
        if (!slot || slot.widgetKind !== 'callout' || slot.block.rawKind !== 'callout') {
          return null;
        }
        return <CardCalloutBlockView block={slot.block} />;
      },
    ),
  ],
);

export interface CardInteractiveSurfaceProps {
  nodeId: string;
  record: CardInteractiveViewRecord;
  sliced: SlicedCardMarkdown;
  readOnly?: boolean;
  fallback?: ReactNode;
  onFollowupDraft: (promptText: string, label: string) => void;
  onJumpAnchor: (anchorId: string) => void;
  onUpdateLocalState: (nextLocalState: CardInteractiveViewLocalState | undefined) => void;
}

export function CardInteractiveSurface({
  nodeId,
  record,
  sliced,
  readOnly = false,
  fallback = null,
  onFollowupDraft,
  onJumpAnchor,
  onUpdateLocalState,
}: CardInteractiveSurfaceProps) {
  const resolvedSlots = useMemo(
    () => resolveCardInteractiveSlots(record, sliced),
    [record, sliced],
  );

  const { processor, surface } = useMemo(() => {
    if (!resolvedSlots) {
      return { processor: null, surface: null };
    }
    const nextProcessor = createResearchPreviewProcessor(cardInteractiveCatalog);
    try {
      const slotIds = resolvedSlots.map((_, index) => `slot${index}`);
      nextProcessor.processMessages({
        version: researchPreviewVersion,
        createSurface: {
          surfaceId: CARD_VIEW_SURFACE_ID,
          catalogId: CARD_VIEW_CATALOG_ID,
          components: [
            { id: 'root', component: 'CardInteractiveRoot', children: slotIds },
            ...resolvedSlots.map((slot, index) => ({
              id: `slot${index}`,
              component: WIDGET_COMPONENT_NAMES[slot.widgetKind],
              slotPath: `/slots/slot${index}`,
            })),
          ],
        },
      });
      nextProcessor.processMessages({
        version: researchPreviewVersion,
        updateDataModel: {
          surfaceId: CARD_VIEW_SURFACE_ID,
          path: '/slots',
          value: Object.fromEntries(resolvedSlots.map((slot, index) => [`slot${index}`, slot])),
        },
      });
      return {
        processor: nextProcessor,
        surface: nextProcessor.getSurface(CARD_VIEW_SURFACE_ID) ?? null,
      };
    } catch {
      nextProcessor.dispose();
      return { processor: null, surface: null };
    }
  }, [resolvedSlots]);

  useEffect(() => () => {
    processor?.dispose();
  }, [processor]);

  const optionMatrixCount = useMemo(
    () => (resolvedSlots ?? []).filter((slot) => slot.widgetKind === 'option_matrix').length,
    [resolvedSlots],
  );

  const hostValue = useMemo<CardInteractiveHostContextValue>(() => ({
    nodeId,
    localState: record.localState ?? {},
    readOnly,
    optionMatrixCount,
    onFollowupDraft,
    onJumpAnchor,
    onUpdateLocalState,
  }), [nodeId, record.localState, readOnly, optionMatrixCount, onFollowupDraft, onJumpAnchor, onUpdateLocalState]);

  if (!surface) {
    return <>{fallback}</>;
  }

  return (
    <CardInteractiveHostContext.Provider value={hostValue}>
      <CopilotSurface surface={surface} />
    </CardInteractiveHostContext.Provider>
  );
}
