import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { resolveTablistArrowTarget } from '../lib/a11y.ts';
import type {
  FocusedEntityRef,
  IsolatedPanelReadOnlyReturnEvent,
  ReportFilterDef,
  ReportFilterRangeValue,
  ReportFilterValue,
  ReportStageCard as ReportStageCardModel,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { IsolatedPanelImageExportResult } from '../lib/isolated-panel-export.ts';
import { Icon } from '../canvas/icons.tsx';
import { AudienceExportDialog } from '../components/AudienceExportDialog.tsx';
import {
  useDomainExtensions,
  useDomainReportPresets,
  useDomainStageViews,
} from '../lib/domain-extensions.ts';
import { findExistingReportHandoffNode } from '../lib/session-canvas-handoff.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  buildReportCitationChip,
  defaultSharedFilterValues,
  hasRenderedPayload,
  isQueryablePresetCard,
  resolveActiveStageView,
  resolveEffectiveSharedFilterDefs,
  resolveVisibleStageCards,
  selectPrimaryPresentationCardId,
  stageWorkspaceKey,
  synthesizeCardFromDomainPreset,
  useSessionStageStore,
  type IsolatedPanelReturnRejectedInfo,
  type SelectedVariableRef,
  type StageCategory,
  type VariableDictionaryQueryOptions,
} from '../lib/session-stage-store.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import type { HydratedStageViewDef } from '../lib/workspace-reports-client.ts';
import { useWorkbench } from '../store.ts';
import { ReportFocusedView } from './ReportFocusedView.tsx';
import { ReportStageCard } from './ReportStageCard.tsx';
import {
  StageKpiStripBlockView,
  StageVariableDictionaryBlockView,
  type StageEntityCitePayload,
} from './stage-blocks.tsx';

export interface WorkspaceReportStageHandoffBanner {
  kind: 'report' | 'turn';
  title: string;
  nodeId: string;
}

export interface WorkspaceReportStageProps {
  workspaceId: string | null;
  locale: WorkbenchLocale;
  canSendToCanvas?: boolean;
  handoffBanner?: WorkspaceReportStageHandoffBanner | null;
  onSendReportToCanvas: (card: ReportStageCardModel) => void;
  onExportIsolatedPanelImage?: (
    event: Extract<IsolatedPanelReadOnlyReturnEvent, { type: 'phytory:stage-export-image' }>,
  ) => IsolatedPanelImageExportResult;
  onOpenCanvasNode?: (nodeId: string) => void;
  onReturnToSnapshotNode?: (nodeId: string) => void;
  onDismissHandoffBanner?: () => void;
  onEnterCanvasMode: () => void;
  onBindWorkspace: () => void;
  /** Optional initial open state for the single AudienceExportDialog (SSR/UI testing). */
  initialAudienceExportOpen?: boolean;
  /** Optional initial redacted-media opt-in override (SSR/UI testing). */
  initialIncludeRedactedMedia?: boolean;
}

const INLINE_SHARED_FILTER_LIMIT = 3;

function shortFingerprint(fp: string | null | undefined): string {
  if (!fp) return '';
  const pipeIdx = fp.indexOf('|');
  const logical = pipeIdx > 0 ? fp.slice(0, pipeIdx) : fp;
  if (logical.length <= 20) return logical;
  return `${logical.slice(0, 18)}…`;
}

function resolveStageViewKpiPayload(
  activeView: HydratedStageViewDef | null,
  cards: readonly ReportStageCardModel[],
  excludeSemanticMissing: boolean,
): Record<string, unknown> | null {
  const kpiDef = activeView?.kpiStrip;
  if (!kpiDef) return null;

  if (kpiDef.reportId) {
    const refCard = cards.find((c) => c.id === kpiDef.reportId);
    const kpiBlock = refCard?.blocks?.find((b) => b.kind === 'kpi_strip');
    if (kpiBlock?.payload && typeof kpiBlock.payload === 'object' && !Array.isArray(kpiBlock.payload)) {
      return {
        ...(kpiBlock.payload as Record<string, unknown>),
        excludesSemanticMissing: excludeSemanticMissing,
      };
    }
  }

  if (Array.isArray(kpiDef.items) && kpiDef.items.length > 0) {
    const resolvedItems: Array<Record<string, unknown>> = [];
    for (const item of kpiDef.items) {
      const targetReportId = item.reportId ?? kpiDef.reportId;
      const refCard = targetReportId ? cards.find((c) => c.id === targetReportId) : undefined;
      let val: string | number | undefined;
      if (refCard?.table && refCard.table.rows.length > 0 && item.field) {
        const firstRow = refCard.table.rows[0];
        let rawCell: unknown;
        if (Array.isArray(firstRow)) {
          const colIdx = refCard.table.columns.indexOf(item.field);
          if (colIdx >= 0) rawCell = firstRow[colIdx];
        } else if (firstRow && typeof firstRow === 'object') {
          rawCell = (firstRow as Record<string, unknown>)[item.field];
        }
        if (typeof rawCell === 'number' && Number.isFinite(rawCell)) {
          val = rawCell;
        } else if (typeof rawCell === 'string' && rawCell.trim()) {
          val = rawCell.trim();
        }
      }
      if (val !== undefined) {
        resolvedItems.push({
          id: item.id,
          label: item.label,
          value: val,
          ...(item.unit ? { unit: item.unit } : {}),
          ...(item.note ? { note: item.note } : {}),
        });
      }
    }
    if (resolvedItems.length > 0) {
      return {
        items: resolvedItems,
        excludesSemanticMissing: excludeSemanticMissing,
      };
    }
  }
  return null;
}

function SharedFilterControl({
  def,
  value,
  updatedByAgent = false,
  locale,
  onChange,
}: {
  def: ReportFilterDef;
  value: ReportFilterValue | undefined;
  updatedByAgent?: boolean;
  locale: WorkbenchLocale;
  onChange: (nextVal: ReportFilterValue | null, debounceMs: number) => void;
}) {
  const isEn = locale === 'en';
  const agentBadge = updatedByAgent ? (
    <span className="wb-report-agent-mini-badge" data-shared-filter-agent-badge={def.key}>
      {isEn ? 'Agent' : 'Agent 已调参'}
    </span>
  ) : null;

  if (def.type === 'select') {
    const currentStr = typeof value === 'string' ? value : '';
    return (
      <label
        className={`wb-report-shared-field${updatedByAgent ? ' is-agent-updated' : ''}`}
        data-shared-filter-field={def.key}
      >
        <span className="wb-report-shared-label">{def.label}</span>
        <select
          className="wb-report-shared-input"
          data-shared-filter={def.key}
          value={currentStr}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            onChange(raw === '' ? null : raw, 0);
          }}
        >
          {!def.required ? <option value="">{isEn ? 'All' : '全部'}</option> : null}
          {(def.options ?? []).map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
        {agentBadge}
      </label>
    );
  }

  if (def.type === 'multiselect') {
    const selected = Array.isArray(value) ? value : [];
    const options = def.options ?? [];
    return (
      <div
        className={`wb-report-shared-field wb-report-shared-field--multi${updatedByAgent ? ' is-agent-updated' : ''}`}
        data-shared-filter={def.key}
      >
        <span className="wb-report-shared-label">{def.label}</span>
        <div className="wb-report-multiselect-pills" role="group" aria-label={def.label}>
          {options.slice(0, 6).map((opt) => {
            const active = selected.includes(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                className={`wb-report-mini-btn${active ? ' is-active' : ''}`}
                data-shared-filter-opt={`${def.key}:${opt.value}`}
                aria-pressed={active}
                onClick={() => {
                  const next = active
                    ? selected.filter((item) => item !== opt.value)
                    : [...selected, opt.value];
                  onChange(next.length > 0 ? next : null, 0);
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {agentBadge}
      </div>
    );
  }

  if (def.type === 'range') {
    const rangeVal: ReportFilterRangeValue = value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : {};
    return (
      <div
        className={`wb-report-shared-field${updatedByAgent ? ' is-agent-updated' : ''}`}
        data-shared-filter={def.key}
      >
        <span className="wb-report-shared-label">{def.label}</span>
        <div className="wb-report-range-inputs">
          <input
            type="number"
            className="wb-report-shared-input wb-report-shared-input--range"
            data-shared-filter-min={def.key}
            aria-label={`${def.label} ${isEn ? 'min' : '下限'}`}
            placeholder={def.min !== undefined ? String(def.min) : 'min'}
            min={def.min}
            max={def.max}
            step={def.step}
            value={rangeVal.min === undefined ? '' : String(rangeVal.min)}
            onChange={(event) => {
              const raw = event.currentTarget.value;
              const next: ReportFilterRangeValue = {
                ...rangeVal,
                ...(raw === '' ? { min: undefined } : { min: Number(raw) }),
              };
              onChange(next.min === undefined && next.max === undefined ? null : next, 180);
            }}
          />
          <span className="wb-report-range-sep">–</span>
          <input
            type="number"
            className="wb-report-shared-input wb-report-shared-input--range"
            data-shared-filter-max={def.key}
            aria-label={`${def.label} ${isEn ? 'max' : '上限'}`}
            placeholder={def.max !== undefined ? String(def.max) : 'max'}
            min={def.min}
            max={def.max}
            step={def.step}
            value={rangeVal.max === undefined ? '' : String(rangeVal.max)}
            onChange={(event) => {
              const raw = event.currentTarget.value;
              const next: ReportFilterRangeValue = {
                ...rangeVal,
                ...(raw === '' ? { max: undefined } : { max: Number(raw) }),
              };
              onChange(next.min === undefined && next.max === undefined ? null : next, 180);
            }}
          />
        </div>
        {agentBadge}
      </div>
    );
  }

  if (def.type === 'boolean') {
    return (
      <label
        className={`wb-report-shared-check${updatedByAgent ? ' is-agent-updated' : ''}`}
        data-shared-filter-field={def.key}
      >
        <input
          type="checkbox"
          data-shared-filter={def.key}
          checked={Boolean(value)}
          onChange={(event) => onChange(event.currentTarget.checked, 0)}
        />
        <span>{def.label}</span>
        {agentBadge}
      </label>
    );
  }

  if (def.type === 'number') {
    return (
      <label
        className={`wb-report-shared-field${updatedByAgent ? ' is-agent-updated' : ''}`}
        data-shared-filter-field={def.key}
      >
        <span className="wb-report-shared-label">{def.label}</span>
        <input
          type="number"
          className="wb-report-shared-input wb-report-shared-input--num"
          data-shared-filter={def.key}
          min={def.min}
          max={def.max}
          step={def.step}
          placeholder={def.placeholder ?? ''}
          value={typeof value === 'number' ? String(value) : ''}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            onChange(raw === '' ? null : Number(raw), 180);
          }}
        />
        {agentBadge}
      </label>
    );
  }

  return (
    <label
      className={`wb-report-shared-field${updatedByAgent ? ' is-agent-updated' : ''}`}
      data-shared-filter-field={def.key}
    >
      <span className="wb-report-shared-label">{def.label}</span>
      <input
        type="text"
        className="wb-report-shared-input"
        data-shared-filter={def.key}
        maxLength={def.maxLength}
        placeholder={def.placeholder ?? ''}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          onChange(raw.trim() === '' ? null : raw, 220);
        }}
      />
      {agentBadge}
    </label>
  );
}

export function WorkspaceReportStage({
  workspaceId,
  locale,
  canSendToCanvas = true,
  handoffBanner = null,
  onSendReportToCanvas,
  onExportIsolatedPanelImage,
  onOpenCanvasNode,
  onReturnToSnapshotNode,
  onDismissHandoffBanner,
  onEnterCanvasMode,
  onBindWorkspace,
  initialAudienceExportOpen = false,
  initialIncludeRedactedMedia,
}: WorkspaceReportStageProps) {
  const isEn = locale === 'en';
  const wsKey = stageWorkspaceKey(workspaceId);
  const canvasNodes = useWorkbench((state) => state.nodes);
  const slice = useSessionStageStore((state) => state.byWorkspace[wsKey] ?? EMPTY_WORKSPACE_STAGE_SLICE);
  const loadWorkspaceStage = useSessionStageStore((state) => state.loadWorkspaceStage);
  const queryVariableDictionary = useSessionStageStore((state) => state.queryVariableDictionary);
  const queryReportCard = useSessionStageStore((state) => state.queryReportCard);
  const setCategory = useSessionStageStore((state) => state.setCategory);
  const setActiveStageView = useSessionStageStore((state) => state.setActiveStageView);
  const setSharedFilters = useSessionStageStore((state) => state.setSharedFilters);
  const handleStageIsolatedPanelReturn = useSessionStageStore((state) => state.handleIsolatedPanelReturn);
  const setExcludeSemanticMissing = useSessionStageStore((state) => state.setExcludeSemanticMissing);
  const setFocusedEntity = useSessionStageStore((state) => state.setFocusedEntity);
  const setSelectedVariable = useSessionStageStore((state) => state.setSelectedVariable);
  const resetSharedFilters = useSessionStageStore((state) => state.resetSharedFilters);
  const focusReport = useSessionStageStore((state) => state.focusReport);
  const setPresentationMode = useSessionStageStore((state) => state.setPresentationMode);
  const togglePinReport = useSessionStageStore((state) => state.togglePinReport);
  const setReportFilters = useSessionStageStore((state) => state.setReportFilters);
  const toggleSelectedRow = useSessionStageStore((state) => state.toggleSelectedRow);
  const clearSelectedRows = useSessionStageStore((state) => state.clearSelectedRows);
  const citeReport = useSessionStageStore((state) => state.citeReport);
  const dismissFallbackNotice = useSessionStageStore((state) => state.dismissFallbackNotice);
  const dismissViewReplayBanner = useSessionStageStore((state) => state.dismissViewReplayBanner);

  const domainExtensions = useDomainExtensions();
  const domainReportPresets = useDomainReportPresets();
  const domainStageViews = useDomainStageViews();
  const [dictDrawerOpen, setDictDrawerOpen] = useState(false);
  const [audienceExportOpen, setAudienceExportOpen] = useState(initialAudienceExportOpen);
  const presentToggleBtnRef = useRef<HTMLButtonElement>(null);
  const presentExitBtnRef = useRef<HTMLButtonElement>(null);
  const pendingPresentationFocusRef = useRef<'exit' | 'toggle' | null>(null);
  const presentationMode = slice.presentationMode === true;
  const presentationNotice = slice.presentationNotice;

  useEffect(() => {
    const pending = pendingPresentationFocusRef.current;
    if (!pending) return;
    pendingPresentationFocusRef.current = null;
    if (presentationMode && pending === 'exit') {
      presentExitBtnRef.current?.focus();
    } else if (!presentationMode && pending === 'toggle') {
      presentToggleBtnRef.current?.focus();
    }
  }, [presentationMode]);

  useEffect(() => {
    void loadWorkspaceStage(workspaceId);
  }, [workspaceId, loadWorkspaceStage]);

  // Merge hydrated stageViews with registered domain stageViews before `/list` settles
  const stageViews = useMemo<HydratedStageViewDef[]>(() => {
    const out: HydratedStageViewDef[] = [...slice.stageViews];
    const seen = new Set(out.map((v) => v.id));
    if (!slice.loadedOnce) {
      for (const view of domainStageViews) {
        if (seen.has(view.id)) continue;
        seen.add(view.id);
        out.push(view);
      }
    }
    return out;
  }, [slice.stageViews, slice.loadedOnce, domainStageViews]);

  const effectiveSlice = useMemo(
    () => (stageViews === slice.stageViews ? slice : { ...slice, stageViews }),
    [slice, stageViews],
  );

  // Synchronously merge registered domain presets so SSR and initial render immediately
  // show domain-pack presets before `/list` settles, while `/list` cards override them cleanly.
  const allCards = useMemo<ReportStageCardModel[]>(() => {
    const pinnedSet = new Set(slice.pinnedReportIds);
    const byId = new Map<string, ReportStageCardModel>();

    for (const card of slice.cards) {
      byId.set(card.id, {
        ...card,
        pinned: pinnedSet.has(card.id) || card.pinned === true,
      });
    }

    if (!slice.loadedOnce) {
      for (const preset of domainReportPresets) {
        if (byId.has(preset.id)) continue;
        const synth = synthesizeCardFromDomainPreset(preset);
        if (synth) {
          byId.set(synth.id, {
            ...synth,
            pinned: pinnedSet.has(synth.id),
          });
        }
      }
    }

    return [...byId.values()];
  }, [slice.cards, slice.loadedOnce, slice.pinnedReportIds, domainReportPresets]);

  const packFilterEntries = useMemo(() => {
    const seen = new Set<string>();
    const entries: Array<{ packId: string; label: string; count: number }> = [];
    for (const card of allCards) {
      if (!card.packId || seen.has(card.packId)) continue;
      seen.add(card.packId);
      const ext = domainExtensions.find((item) => item.id === card.packId);
      entries.push({
        packId: card.packId,
        label: ext?.name?.trim() || card.packId,
        count: allCards.filter((item) => item.packId === card.packId).length,
      });
    }
    return entries;
  }, [allCards, domainExtensions]);

  const activeStageView = useMemo(
    () => resolveActiveStageView(effectiveSlice),
    [effectiveSlice],
  );

  const visibleCards = useMemo(
    () => resolveVisibleStageCards(effectiveSlice, allCards),
    [effectiveSlice, allCards],
  );
  const hasPresentableContent = visibleCards.length > 0;

  const effectiveSharedFilterDefs = useMemo(
    () => resolveEffectiveSharedFilterDefs(effectiveSlice),
    [effectiveSlice],
  );

  const focusedCard = useMemo(
    () => (slice.focusedReportId ? allCards.find((card) => card.id === slice.focusedReportId) ?? null : null),
    [allCards, slice.focusedReportId],
  );

  const autoQueriedRef = useRef<Set<string>>(new Set());

  // Auto-load initial visible queryable presets once per (workspace, view) so the grid
  // immediately renders live read-only data without auto-rerunning stale or background cards.
  useEffect(() => {
    if (!workspaceId || slice.loading) return;
    let launched = 0;
    const viewScope = slice.activeStageViewId ?? slice.category;
    for (const card of visibleCards) {
      if (launched >= 6) break;
      const key = `${wsKey}:${viewScope}:${card.id}`;
      if (autoQueriedRef.current.has(key)) continue;
      if (
        isQueryablePresetCard(card)
        && !hasRenderedPayload(card)
        && card.status === 'ready'
        && !card.stale
        && !slice.queryLoadingByReportId[card.id]
      ) {
        autoQueriedRef.current.add(key);
        launched += 1;
        void queryReportCard(workspaceId, card.id);
      }
    }
  }, [workspaceId, wsKey, slice.loading, slice.activeStageViewId, slice.category, visibleCards, slice.queryLoadingByReportId, queryReportCard]);

  // Lazy-load queryable preset data when focusing a card that hasn't been queried yet
  useEffect(() => {
    if (!focusedCard) return;
    if (
      isQueryablePresetCard(focusedCard)
      && !hasRenderedPayload(focusedCard)
      && focusedCard.status === 'ready'
      && !slice.queryLoadingByReportId[focusedCard.id]
    ) {
      void queryReportCard(workspaceId, focusedCard.id);
    }
  }, [focusedCard, workspaceId, queryReportCard, slice.queryLoadingByReportId]);

  const staleCards = useMemo(() => allCards.filter((card) => card.stale), [allCards]);
  const presetCount = useMemo(
    () => allCards.filter((card) => card.kind === 'preset').length,
    [allCards],
  );
  const citedIdSet = useMemo(
    () => new Set(slice.citedReports.map((chip) => chip.reportId)),
    [slice.citedReports],
  );

  const primaryIndex = slice.analysisIndexes[0] ?? null;
  const staleIndexes = useMemo(
    () => slice.analysisIndexes.filter((idx) => idx.stale || !idx.available),
    [slice.analysisIndexes],
  );
  const indexStatusState = slice.analysisIndexes.length === 0
    ? null
    : staleIndexes.some((idx) => !idx.available)
      ? 'unavailable'
      : staleIndexes.length > 0
        ? 'stale'
        : 'ready';
  const indexStaleTooltip = staleIndexes.flatMap((idx) => idx.staleReasons).slice(0, 3).join('；');

  const hasSemanticMissingControl = useMemo(() => {
    if (slice.variableDictionary && slice.variableDictionary.defaultMissingCodes.length > 0) return true;
    if (slice.variableDictionary?.variables.some((v) => (v.missingCodes?.length ?? 0) > 0)) return true;
    if (activeStageView?.excludeSemanticMissingDefault !== undefined) return true;
    if (effectiveSharedFilterDefs.length > 0) return true;
    return allCards.some((card) => card.subscribesTo && card.subscribesTo.respectsSemanticMissing !== false);
  }, [slice.variableDictionary, activeStageView, effectiveSharedFilterDefs.length, allCards]);

  const showSharedBar = Boolean(
    effectiveSharedFilterDefs.length > 0
    || hasSemanticMissingControl
    || slice.focusedEntity !== null
    || slice.selectedVariable !== null
    || slice.variableDictionary !== null,
  );

  const inlineSharedFilters = effectiveSharedFilterDefs.slice(0, INLINE_SHARED_FILTER_LIMIT);
  const overflowSharedFilters = effectiveSharedFilterDefs.slice(INLINE_SHARED_FILTER_LIMIT);

  const hasActiveFilterOverrides = useMemo(() => {
    if (slice.focusedEntity !== null || slice.selectedVariable !== null) return true;
    if (slice.excludeSemanticMissing !== slice.excludeSemanticMissingDefault) return true;
    const defaults = defaultSharedFilterValues(effectiveSharedFilterDefs);
    const allKeys = new Set([...Object.keys(defaults), ...Object.keys(slice.sharedFilters)]);
    for (const key of allKeys) {
      if (JSON.stringify(defaults[key] ?? null) !== JSON.stringify(slice.sharedFilters[key] ?? null)) {
        return true;
      }
    }
    return false;
  }, [slice.focusedEntity, slice.selectedVariable, slice.excludeSemanticMissing, slice.excludeSemanticMissingDefault, slice.sharedFilters, effectiveSharedFilterDefs]);

  const stageEntityKeyHint = activeStageView?.focusEntityKey ?? slice.focusEntityKey ?? null;

  const topKpiPayload = useMemo(
    () => resolveStageViewKpiPayload(activeStageView, allCards, slice.excludeSemanticMissing),
    [activeStageView, allCards, slice.excludeSemanticMissing],
  );

  const hasInlineDictionaryCard = useMemo(
    () => visibleCards.some((card) => card.blocks?.some((b) => b.kind === 'variable_dictionary')),
    [visibleCards],
  );

  const staleBannerTarget = staleCards[0];
  const staleSourceName = typeof staleBannerTarget?.provenance?.sourcePath === 'string'
    ? staleBannerTarget.provenance.sourcePath
    : staleBannerTarget?.title;

  const handleCiteCard = (card: ReportStageCardModel) => {
    const activeFilters = slice.filtersByReportId[card.id] ?? card.activeFilters;
    const selectedRows = slice.selectedRowsByReportId[card.id] ?? [];
    citeReport(
      workspaceId,
      buildReportCitationChip(card, {
        activeFilters,
        selectedRowIndices: selectedRows,
        ...(Object.keys(slice.sharedFilters).length > 0 ? { sharedFilters: slice.sharedFilters } : {}),
        ...(slice.focusedEntity ? { focusedEntity: slice.focusedEntity } : {}),
        ...(hasSemanticMissingControl ? { excludeSemanticMissing: slice.excludeSemanticMissing } : {}),
      }),
    );
  };

  const handleCiteEntity = (chip: StageEntityCitePayload) => {
    citeReport(workspaceId, chip);
  };

  const handleFocusEntity = (entity: FocusedEntityRef) => {
    void setFocusedEntity(workspaceId, entity, { debounceMs: 0 });
  };

  const handleSelectVariable = (variable: SelectedVariableRef) => {
    void setSelectedVariable(workspaceId, variable, { focusAsEntity: true, debounceMs: 0 });
  };

  const handleQueryVariableDictionary = useCallback(
    (options: VariableDictionaryQueryOptions) => {
      void queryVariableDictionary(workspaceId, options);
    },
    [queryVariableDictionary, workspaceId],
  );

  const handleIsolatedPanelReturn = useCallback(
    (
      card: ReportStageCardModel,
      rawMessage: unknown,
      transportRejection?: IsolatedPanelReturnRejectedInfo,
    ) => handleStageIsolatedPanelReturn(workspaceId, card, rawMessage, {
      locale,
      sharedFilterDefs: effectiveSharedFilterDefs,
      onSendReportToCanvas,
      onExportImage: onExportIsolatedPanelImage,
      transportRejection,
    }),
    [handleStageIsolatedPanelReturn, workspaceId, locale, effectiveSharedFilterDefs, onSendReportToCanvas, onExportIsolatedPanelImage],
  );

  const handleFocusCard = (card: ReportStageCardModel) => {
    focusReport(workspaceId, card.id);
  };

  const handleEnterPresentation = useCallback((targetCardId?: string) => {
    if (!hasPresentableContent && !targetCardId) return;
    const resolvedReportId = targetCardId
      ?? focusedCard?.id
      ?? selectPrimaryPresentationCardId(visibleCards);
    if (!resolvedReportId) return;
    setPresentationMode(workspaceId, true, {
      reportId: resolvedReportId,
    });
  }, [hasPresentableContent, focusedCard, visibleCards, setPresentationMode, workspaceId]);

  const handleExitPresentation = useCallback(() => {
    setPresentationMode(workspaceId, false);
  }, [setPresentationMode, workspaceId]);

  const handleRefreshSingleCard = (card: ReportStageCardModel) => {
    if (isQueryablePresetCard(card)) {
      void queryReportCard(workspaceId, card.id, { forceRefresh: true });
    } else {
      void loadWorkspaceStage(workspaceId, { forceRefresh: true });
    }
  };

  const handleRefreshStaleOrList = () => {
    if (focusedCard && isQueryablePresetCard(focusedCard)) {
      void queryReportCard(workspaceId, focusedCard.id, { forceRefresh: true });
      return;
    }
    if (staleBannerTarget && isQueryablePresetCard(staleBannerTarget)) {
      void queryReportCard(workspaceId, staleBannerTarget.id, { forceRefresh: true });
      return;
    }
    void loadWorkspaceStage(workspaceId, { forceRefresh: true });
  };

  const presentationTitle = focusedCard?.title
    ?? activeStageView?.title
    ?? (isEn ? 'Workspace Report Stage' : '工作区报表台');
  const presentationNoticeText = presentationNotice
    || (isEn ? 'Presentation Mode · For demonstration reference only' : '演示态 · 仅供展示参考');

  return (
    <section
      className={`wb-report-stage${presentationMode ? ' is-stage-presenting' : ''}`}
      data-workspace-report-stage=""
      data-report-stage-mode={focusedCard ? 'focused' : 'grid'}
      data-report-stage-view={slice.activeStageViewId ?? slice.category}
      data-stage-presentation={presentationMode ? 'on' : 'off'}
      aria-label={isEn ? 'Workspace Report Stage' : '工作区报表台'}
    >
      {/* Compact Presentation Mode Top Strip (ADR-0022; sibling slot preserves ReportFocusedView / iframe mount) */}
      {presentationMode ? (
        <div
          className="wb-stage-presentation-bar"
          role="toolbar"
          aria-label={isEn ? 'Presentation mode controls' : '演示态控制条'}
          data-stage-presentation-bar=""
        >
          <div className="wb-stage-presentation-identity">
            <h2 className="wb-stage-presentation-title" data-stage-presentation-title="">
              {presentationTitle}
            </h2>
            <span className="wb-stage-presentation-notice" data-stage-presentation-notice="">
              {presentationNoticeText}
            </span>
          </div>
          <div className="wb-stage-presentation-actions">
            {focusedCard ?? visibleCards[0] ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-stage-presentation-export=""
                onClick={() => setAudienceExportOpen(true)}
              >
                {isEn ? 'Export Brief' : '导出受众摘要'}
              </button>
            ) : null}
            <button
              ref={presentExitBtnRef}
              type="button"
              className="wb-toolbar-btn wb-stage-presentation-exit-btn"
              data-stage-presentation-exit=""
              onClick={() => {
                pendingPresentationFocusRef.current = 'toggle';
                handleExitPresentation();
              }}
            >
              {isEn ? 'Exit Presentation Mode (Esc)' : '退出演示态 (Esc)'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Top stage toolbar: Stage View Switcher + Analysis Index badge + actions */}
      <div className="wb-report-stage-bar">
        <div
          className="wb-report-stage-tabs"
          role="tablist"
          aria-label={isEn ? 'Report stage views and categories' : '报表台视角与分类'}
          onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
            const orderedTabs: Array<
              | { kind: 'view'; id: string }
              | { kind: 'category'; id: StageCategory }
            > = [
              ...stageViews.map((view) => ({ kind: 'view' as const, id: view.id })),
              { kind: 'category', id: 'overview' },
              { kind: 'category', id: 'presets' },
              { kind: 'category', id: 'artifacts' },
              ...packFilterEntries.map((pack) => ({ kind: 'category' as const, id: `pack:${pack.packId}` as StageCategory })),
            ];
            const targetEl = event.target as HTMLElement;
            const currentViewId = targetEl.dataset.reportStageViewTab;
            const currentCatId = targetEl.dataset.reportStageTab;
            const currentIndex = orderedTabs.findIndex((item) => (
              item.kind === 'view' ? item.id === currentViewId : item.id === currentCatId
            ));
            const nextIndex = resolveTablistArrowTarget(event.key, currentIndex, orderedTabs.length);
            if (nextIndex === null) return;
            event.preventDefault();
            const nextItem = orderedTabs[nextIndex];
            if (nextItem.kind === 'view') {
              setActiveStageView(workspaceId, nextItem.id);
            } else {
              setCategory(workspaceId, nextItem.id);
            }
            const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
              ? CSS.escape(nextItem.id)
              : nextItem.id.replace(/["\\]/g, '\\$&');
            const selector = nextItem.kind === 'view'
              ? `[data-report-stage-view-tab="${escaped}"]`
              : `[data-report-stage-tab="${escaped}"]`;
            const nextBtn = event.currentTarget.querySelector<HTMLButtonElement>(selector);
            nextBtn?.focus();
            nextBtn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
          }}
        >
          <span className="wb-report-stage-kicker">
            {isEn ? 'Workspace Report Stage' : '工作区报表台'}
          </span>

          {stageViews.map((view) => {
            const isActive = slice.activeStageViewId === view.id;
            return (
              <button
                key={view.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                className={`wb-report-stage-tab wb-report-stage-tab--view${isActive ? ' is-active' : ''}`}
                data-report-stage-view-tab={view.id}
                onClick={() => setActiveStageView(workspaceId, view.id)}
              >
                {view.title}
              </button>
            );
          })}

          {(
            [
              ['overview', isEn ? 'Overview' : '总览'],
              ['presets', isEn ? 'Preset Reports' : '预设报表'],
              ['artifacts', isEn ? 'Session Artifacts' : '会话产物'],
            ] as const
          ).map(([key, label]) => {
            const isActive = slice.activeStageViewId === null && slice.category === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                className={`wb-report-stage-tab${isActive ? ' is-active' : ''}`}
                data-report-stage-tab={key}
                onClick={() => setCategory(workspaceId, key)}
              >
                {label}
              </button>
            );
          })}

          {packFilterEntries.map((pack) => {
            const key: StageCategory = `pack:${pack.packId}`;
            const isActive = slice.activeStageViewId === null && slice.category === key;
            return (
              <button
                key={pack.packId}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                className={`wb-report-stage-tab${isActive ? ' is-active' : ''}`}
                data-report-stage-tab={key}
                onClick={() => setCategory(workspaceId, key)}
              >
                {pack.label}
              </button>
            );
          })}
        </div>

        <div className="wb-report-stage-actions">
          {indexStatusState && primaryIndex ? (
            indexStatusState === 'ready' ? (
              <span
                className="wb-report-index-badge is-ready"
                data-analysis-index-badge=""
                data-analysis-index-state="ready"
                title={`${primaryIndex.title || primaryIndex.id} (${primaryIndex.indexPath}) · fp:${slice.analysisIndexFingerprint ?? primaryIndex.effectiveFingerprint}`}
              >
                {isEn
                  ? `Index ready · ${shortFingerprint(slice.analysisIndexFingerprint ?? primaryIndex.effectiveFingerprint)}`
                  : `分析索引就绪 · ${shortFingerprint(slice.analysisIndexFingerprint ?? primaryIndex.effectiveFingerprint)}`}
              </span>
            ) : (
              <button
                type="button"
                className="wb-report-stale-pill"
                data-analysis-index-badge=""
                data-analysis-index-state={indexStatusState}
                title={indexStaleTooltip || (isEn ? 'Source files changed; click to refresh status' : '原始文件已变更，点击刷新索引状态（不自动重建分析索引）')}
                onClick={() => { void loadWorkspaceStage(workspaceId, { forceRefresh: true }); }}
              >
                {indexStatusState === 'unavailable'
                  ? (isEn ? 'Index unavailable · Check' : '分析索引不可用 · 检查')
                  : (isEn ? 'Source changed · Index stale' : '源件已变 · 索引待更新')}
              </button>
            )
          ) : null}

          {staleCards.length > 0 ? (
            <button
              type="button"
              className="wb-report-stale-pill"
              data-report-stage-stale-banner=""
              onClick={handleRefreshStaleOrList}
            >
              {isEn
                ? `${staleSourceName || 'Data'} updated · Refresh`
                : `${staleSourceName || '数据'} 已更新 · 刷新`}
            </button>
          ) : null}

          <span className="wb-report-stage-meta" data-report-stage-preset-count={presetCount}>
            {isEn ? `${presetCount} presets` : `${presetCount} 预设报表`}
          </span>
          <button
            type="button"
            className="wb-toolbar-icon-btn"
            data-report-stage-refresh=""
            aria-label={isEn ? 'Refresh report stage' : '刷新工作区报表台'}
            title={isEn ? 'Refresh report stage' : '刷新工作区报表台'}
            disabled={slice.loading}
            onClick={() => { void loadWorkspaceStage(workspaceId, { forceRefresh: true }); }}
          >
            <Icon name="refresh" size={14} />
          </button>
          <button
            ref={presentToggleBtnRef}
            type="button"
            className={`wb-toolbar-btn wb-report-stage-present-btn${presentationMode ? ' is-pressed' : ''}`}
            data-stage-presentation-toggle=""
            aria-pressed={presentationMode}
            disabled={!presentationMode && !hasPresentableContent}
            title={
              !presentationMode && !hasPresentableContent
                ? (isEn ? 'No reports or artifacts available to present' : '暂无可演示报表或产物')
                : (isEn ? 'Presentation Mode' : '演示态')
            }
            onClick={() => {
              if (presentationMode) {
                pendingPresentationFocusRef.current = 'toggle';
                handleExitPresentation();
              } else if (hasPresentableContent) {
                pendingPresentationFocusRef.current = 'exit';
                handleEnterPresentation();
              }
            }}
          >
            <Icon name="fit" size={13} />
            <span>{isEn ? 'Presentation Mode' : '演示态'}</span>
          </button>
        </div>
      </div>

      {/* Compact Shared Stage Filter & Active Entity Bar */}
      {showSharedBar ? (
        <div className="wb-report-shared-bar" data-report-shared-filter-bar="">
          <div className="wb-report-shared-controls">
            {inlineSharedFilters.map((def) => (
              <SharedFilterControl
                key={def.key}
                def={def}
                value={slice.sharedFilters[def.key]}
                updatedByAgent={slice.agentUpdatedSharedFilterKeys[def.key] === true}
                locale={locale}
                onChange={(nextVal, debounceMs) => {
                  void setSharedFilters(workspaceId, { [def.key]: nextVal }, { debounceMs });
                }}
              />
            ))}

            {overflowSharedFilters.length > 0 ? (
              <details className="wb-report-more-filters" data-shared-filter-more="">
                <summary className="wb-toolbar-btn wb-report-more-filters-btn" data-shared-filter-more-btn="">
                  {isEn
                    ? `More filters (${overflowSharedFilters.length})`
                    : `更多筛选 (${overflowSharedFilters.length})`}
                </summary>
                <div className="wb-report-more-filters-panel" data-shared-filter-more-panel="">
                  {overflowSharedFilters.map((def) => (
                    <SharedFilterControl
                      key={def.key}
                      def={def}
                      value={slice.sharedFilters[def.key]}
                      updatedByAgent={slice.agentUpdatedSharedFilterKeys[def.key] === true}
                      locale={locale}
                      onChange={(nextVal, debounceMs) => {
                        void setSharedFilters(workspaceId, { [def.key]: nextVal }, { debounceMs });
                      }}
                    />
                  ))}
                </div>
              </details>
            ) : null}

            {hasSemanticMissingControl ? (
              <label
                className={`wb-report-missing-toggle${slice.excludeSemanticMissing ? ' is-active' : ' is-raw'}${slice.agentUpdatedSemanticMissing ? ' is-agent-updated' : ''}`}
                data-exclude-semantic-missing-wrap=""
              >
                <input
                  type="checkbox"
                  data-exclude-semantic-missing-toggle=""
                  checked={slice.excludeSemanticMissing}
                  onChange={(event) => {
                    void setExcludeSemanticMissing(workspaceId, event.currentTarget.checked, { debounceMs: 0 });
                  }}
                />
                <span>
                  {isEn ? 'Exclude semantic missing codes' : '排除语义缺失码'}
                </span>
                {slice.agentUpdatedSemanticMissing ? (
                  <span className="wb-report-agent-mini-badge" data-missing-mode-agent-badge="">
                    {isEn ? 'Agent' : 'Agent 已调参'}
                  </span>
                ) : null}
              </label>
            ) : null}

            {slice.variableDictionary && !hasInlineDictionaryCard ? (
              <button
                type="button"
                className={`wb-report-mini-btn${dictDrawerOpen ? ' is-active' : ''}`}
                data-stage-dict-drawer-toggle=""
                aria-expanded={dictDrawerOpen}
                onClick={() => setDictDrawerOpen((prev) => !prev)}
              >
                {isEn
                  ? `Dictionary (${slice.variableDictionary.totalVariables})`
                  : `变量字典 (${slice.variableDictionary.totalVariables})`}
              </button>
            ) : null}
          </div>

          <div className="wb-report-shared-meta">
            {slice.focusedEntity ? (
              <span
                className={`wb-report-entity-pill${slice.agentUpdatedFocusedEntity ? ' is-agent-updated' : ''}`}
                data-focused-entity-pill={slice.focusedEntity.value}
              >
                <span className="wb-report-entity-pill-label">
                  {isEn ? 'Focused:' : '聚焦：'}
                  {slice.focusedEntity.label || `${slice.focusedEntity.key}=${slice.focusedEntity.value}`}
                </span>
                {slice.agentUpdatedFocusedEntity ? (
                  <span className="wb-report-agent-mini-badge" data-focused-entity-agent-badge="">
                    {isEn ? 'Agent' : 'Agent 已调参'}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="wb-report-entity-pill-clear"
                  data-focused-entity-clear=""
                  aria-label={isEn ? 'Clear focused entity' : '清除聚焦实体'}
                  onClick={() => { void setFocusedEntity(workspaceId, null, { debounceMs: 0 }); }}
                >
                  ×
                </button>
              </span>
            ) : null}

            {hasActiveFilterOverrides ? (
              <button
                type="button"
                className="wb-report-mini-btn"
                data-shared-filter-reset=""
                onClick={() => { void resetSharedFilters(workspaceId, { debounceMs: 0 }); }}
              >
                {isEn ? 'Reset' : '重置口径'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* On-demand workspace Variable Dictionary panel when toggled from the shared bar */}
      {dictDrawerOpen && slice.variableDictionary && !hasInlineDictionaryCard ? (
        <section className="wb-report-stage-dict-panel" data-stage-dict-panel="">
          <div className="wb-report-stage-dict-head">
            <h3 className="wb-report-block-title">{slice.variableDictionary.title}</h3>
            <button
              type="button"
              className="wb-report-mini-btn"
              onClick={() => setDictDrawerOpen(false)}
            >
              {isEn ? 'Close' : '收起'}
            </button>
          </div>
          <StageVariableDictionaryBlockView
            cardId="workspace-dictionary"
            payload={slice.variableDictionary}
            workspaceDictionary={slice.variableDictionary}
            dictionaryLoading={slice.variableDictionaryLoading}
            onQueryVariableDictionary={handleQueryVariableDictionary}
            focused
            locale={locale}
            selectedVariable={slice.selectedVariable}
            focusedEntity={slice.focusedEntity}
            onSelectVariable={handleSelectVariable}
            onFocusEntity={handleFocusEntity}
            onCiteEntity={handleCiteEntity}
          />
        </section>
      ) : null}

      {/* Non-blocking View Replay comparison / degraded-restore top amber banner (ADR-0020) */}
      {slice.viewReplayBanner ? (() => {
        const banner = slice.viewReplayBanner;
        const snapFp = shortFingerprint(banner.snapshotIndexFingerprint);
        const currFp = shortFingerprint(banner.currentIndexFingerprint);
        const degradedItems: string[] = [];
        if (banner.missingStageViewId) {
          degradedItems.push(
            isEn
              ? `Stage view "${banner.missingStageViewId}" was removed or renamed; restored to available view.`
              : `原视角「${banner.missingStageViewId}」已不存在，已回退至可用视角`,
          );
        }
        if (banner.missingReportId) {
          degradedItems.push(
            isEn
              ? `Preset card "${banner.missingReportId}" is no longer present; showing overview.`
              : `原预设卡片「${banner.missingReportId}」已不存在，已保持当前视角总览`,
          );
        }
        if (banner.droppedSharedFilterKeys.length > 0) {
          degradedItems.push(
            isEn
              ? `Ignored unavailable shared filter keys: ${banner.droppedSharedFilterKeys.join(', ')}`
              : `已忽略失效共享筛选键：${banner.droppedSharedFilterKeys.join('、')}`,
          );
        }
        if (banner.droppedCardFilterKeys.length > 0) {
          degradedItems.push(
            isEn
              ? `Ignored unavailable card filter keys: ${banner.droppedCardFilterKeys.join(', ')}`
              : `已忽略失效单卡筛选键：${banner.droppedCardFilterKeys.join('、')}`,
          );
        }
        for (const reason of banner.invalidFilterReasons) {
          degradedItems.push(reason);
        }
        return (
          <div
            className="wb-report-replay-banner"
            role="status"
            data-stage-view-replay-banner={banner.status}
            data-replay-source-node={banner.sourceNodeId}
            data-replay-index-changed={banner.indexChanged ? 'true' : 'false'}
          >
            <div className="wb-report-replay-banner-body">
              <div className="wb-report-replay-banner-title">
                {banner.status === 'index_changed'
                  ? (isEn
                      ? 'View Replay · Analysis Index Updated'
                      : '视角回放对照提示 · 底层分析索引库已更新')
                  : (isEn
                      ? 'View Replay · Partial Restore Notice'
                      : '视角回放降级提示 · 部分原配置已变更或移除')}
              </div>
              {banner.indexChanged ? (
                <p className="wb-report-replay-banner-text">
                  {isEn ? (
                    <>
                      Queried latest read-only index (
                      <code title={banner.snapshotIndexFingerprint ?? ''}>{snapFp || 'snapshot'}</code>
                      {' → '}
                      <code title={banner.currentIndexFingerprint ?? ''}>{currFp || 'unavailable'}</code>
                      ). Original Canvas frozen snapshot remains untouched.
                    </>
                  ) : (
                    <>
                      已按当前最新只读分析索引库重查（快照指纹{' '}
                      <code title={banner.snapshotIndexFingerprint ?? ''}>{snapFp || '未记录'}</code>
                      {' → '}
                      当前最新索引{' '}
                      <code title={banner.currentIndexFingerprint ?? ''}>{currFp || '不可用'}</code>
                      ），原画布冻结快照基线保持不变。
                    </>
                  )}
                </p>
              ) : null}
              {degradedItems.length > 0 ? (
                <ul className="wb-report-replay-banner-list">
                  {degradedItems.map((item, idx) => (
                    <li key={`${banner.id}-deg-${idx}`}>{item}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div className="wb-report-replay-banner-actions">
              <button
                type="button"
                className="wb-toolbar-btn"
                data-replay-return-canvas={banner.sourceNodeId}
                onClick={() => {
                  if (onReturnToSnapshotNode) onReturnToSnapshotNode(banner.sourceNodeId);
                  else if (onOpenCanvasNode) onOpenCanvasNode(banner.sourceNodeId);
                  else onEnterCanvasMode();
                }}
              >
                {isEn ? 'Return to Canvas Snapshot' : '返回原画布快照对照'}
              </button>
              <button
                type="button"
                className="wb-report-foot-btn"
                data-replay-banner-dismiss=""
                onClick={() => dismissViewReplayBanner(workspaceId)}
              >
                {isEn ? 'Dismiss' : '知道了'}
              </button>
            </div>
          </div>
        );
      })() : null}

      {/* Explicit canvas handoff confirmation banner with direct jump-to-canvas button */}
      {handoffBanner ? (
        <div
          className="wb-session-handoff-banner"
          role="status"
          data-session-handoff-banner=""
        >
          <span className="wb-session-handoff-text">
            {isEn
              ? `Sent ${handoffBanner.kind === 'report' ? 'report' : 'turn'} "${handoffBanner.title}" to the canvas.`
              : `已将${handoffBanner.kind === 'report' ? '报表' : '本轮结论'}「${handoffBanner.title}」发送到画布。`}
          </span>
          <div className="wb-session-handoff-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--accent"
              data-handoff-open-canvas={handoffBanner.nodeId}
              onClick={() => {
                if (onOpenCanvasNode) onOpenCanvasNode(handoffBanner.nodeId);
                else onEnterCanvasMode();
              }}
            >
              {isEn ? 'View on Canvas' : '去画布查看'}
            </button>
            {onDismissHandoffBanner ? (
              <button
                type="button"
                className="wb-report-foot-btn"
                data-handoff-dismiss=""
                onClick={onDismissHandoffBanner}
              >
                {isEn ? 'Dismiss' : '知道了'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Non-blocking fail-closed Stage Action notices (deduplicated visually by notice key/message) */}
      {slice.fallbackNotices.length > 0 ? (() => {
        const uniqueNotices: typeof slice.fallbackNotices = [];
        const seenNoticeKeys = new Map<string, number>();
        for (const notice of slice.fallbackNotices) {
          const key = notice.dedupeKey || `${notice.action ?? ''}::${notice.message}`;
          const existingIdx = seenNoticeKeys.get(key);
          if (existingIdx !== undefined) {
            const existing = uniqueNotices[existingIdx];
            uniqueNotices[existingIdx] = {
              ...notice,
              id: existing.id,
              count: (existing.count ?? 1) + (notice.count ?? 1),
            };
          } else {
            seenNoticeKeys.set(key, uniqueNotices.length);
            uniqueNotices.push(notice);
          }
        }
        return (
          <div className="wb-report-fallback-notices" role="status" data-stage-fallback-notices="">
            {uniqueNotices.map((notice) => (
              <div key={notice.id} className="wb-report-fallback-notice" data-stage-fallback-notice="">
                <span className="wb-report-fallback-message">
                  <span>{notice.message}</span>
                  {(notice.count ?? 1) > 1 ? (
                    <span className="wb-report-fallback-count" data-stage-fallback-count={notice.count}>
                      ×{notice.count}
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  className="wb-report-foot-btn"
                  onClick={() => dismissFallbackNotice(workspaceId, notice.id)}
                >
                  {isEn ? 'Dismiss' : '知道了'}
                </button>
              </div>
            ))}
          </div>
        );
      })() : null}

      {/* Unbound workspace prompt */}
      {!workspaceId ? (
        <div className="wb-report-stage-unbound" role="status" data-session-unbound-banner="">
          <div className="wb-report-stage-unbound-row">
            <div>
              <div className="wb-report-stage-unbound-title">
                {isEn ? 'No workspace bound for Session Mode' : '当前会话模式未绑定工作区'}
              </div>
              <p className="wb-report-stage-unbound-desc">
                {isEn
                  ? 'Bind a local workspace to load read-only preset reports and datasets, or inspect recent session artifacts below and chat on the right.'
                  : '绑定本地工作区即可加载只读预设报表与本地数据概览；未绑定时仍可查看下方近期会话产物，并在右侧直接对话。'}
              </p>
            </div>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--accent"
              data-session-bind-workspace=""
              onClick={onBindWorkspace}
            >
              {isEn ? 'Bind workspace' : '绑定工作区'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Non-blocking load error */}
      {slice.error ? (
        <div className="wb-warning" role="alert" data-report-stage-error="">
          <span>{slice.error}</span>
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => { void loadWorkspaceStage(workspaceId, { forceRefresh: true }); }}
          >
            {isEn ? 'Retry' : '重试'}
          </button>
        </div>
      ) : null}

      {/* Optional Top KPI Strip Band for active StageView */}
      {!focusedCard && topKpiPayload ? (
        <section className="wb-report-stage-kpi-band" data-stage-kpi-band="">
          {activeStageView?.kpiStrip?.title ? (
            <h3 className="wb-report-block-title">{activeStageView.kpiStrip.title}</h3>
          ) : null}
          <StageKpiStripBlockView
            payload={topKpiPayload}
            locale={locale}
            excludeSemanticMissing={slice.excludeSemanticMissing}
            focusedEntity={slice.focusedEntity}
            onFocusEntity={handleFocusEntity}
          />
        </section>
      ) : null}

      {/* Dual state: Single-Card Focused View vs Declarative 12-Column Linked Grid */}
      {focusedCard ? (() => {
        const focusedFilters = slice.filtersByReportId[focusedCard.id]
          ?? (focusedCard.activeFilters as Record<string, ReportFilterValue> | undefined)
          ?? {};
        const focusedSentNodeId = findExistingReportHandoffNode(canvasNodes, focusedCard, {
          workspaceId,
          activeFilters: focusedFilters,
          stageViewId: slice.activeStageViewId ?? focusedCard.stageViewId,
          sharedFilters: slice.sharedFilters,
          focusedEntity: slice.focusedEntity ?? focusedCard.focusedEntity,
          excludeSemanticMissing: hasSemanticMissingControl ? slice.excludeSemanticMissing : focusedCard.excludeSemanticMissing,
          analysisIndexFingerprint: focusedCard.analysisIndexFingerprint ?? slice.analysisIndexFingerprint,
        })?.id ?? null;
        return (
          <ReportFocusedView
            card={focusedCard}
            pinned={focusedCard.pinned}
            cited={citedIdSet.has(focusedCard.id)}
            canSendToCanvas={canSendToCanvas}
            sentCanvasNodeId={focusedSentNodeId}
            loading={slice.queryLoadingByReportId[focusedCard.id] === true}
            error={slice.queryErrorByReportId[focusedCard.id] ?? null}
            activeFilters={focusedFilters}
            sharedFilters={slice.sharedFilters}
            updatedByAgent={slice.agentUpdatedFilterReportIds[focusedCard.id] === true}
            selectedRows={slice.selectedRowsByReportId[focusedCard.id] ?? []}
            packAction={
              slice.packActionByReportId[focusedCard.id]
              ?? (focusedCard.packId ? slice.packActionByPackId[focusedCard.packId] : null)
              ?? null
            }
            focusedEntity={slice.focusedEntity}
            selectedVariable={slice.selectedVariable}
            excludeSemanticMissing={hasSemanticMissingControl ? slice.excludeSemanticMissing : undefined}
            workspaceDictionary={slice.variableDictionary}
            dictionaryLoading={slice.variableDictionaryLoading}
            onQueryVariableDictionary={handleQueryVariableDictionary}
            entityKeyHint={stageEntityKeyHint}
            workspaceId={workspaceId}
            presentationMode={presentationMode}
            locale={locale}
            onBack={() => focusReport(workspaceId, null)}
            onTogglePin={() => togglePinReport(workspaceId, focusedCard.id)}
            onCite={() => handleCiteCard(focusedCard)}
            onOpenAudienceExport={() => setAudienceExportOpen(true)}
            onSendToCanvas={() => onSendReportToCanvas(focusedCard)}
            onOpenCanvasNode={onOpenCanvasNode}
            onRefresh={() => handleRefreshSingleCard(focusedCard)}
            onApplyFilters={(nextFilters) => {
              void setReportFilters(workspaceId, focusedCard.id, nextFilters, {
                byAgent: false,
                refresh: true,
              });
            }}
            onToggleRow={(rowIdx) => toggleSelectedRow(workspaceId, focusedCard.id, rowIdx)}
            onClearRows={() => clearSelectedRows(workspaceId, focusedCard.id)}
            onFocusEntity={handleFocusEntity}
            onSelectVariable={handleSelectVariable}
            onCiteEntity={handleCiteEntity}
            onIsolatedPanelReturn={handleIsolatedPanelReturn}
          />
        );
      })() : (
        <div
          className="wb-report-stage-grid"
          data-report-stage-grid=""
          data-stage-grid-columns="12"
        >
          {visibleCards.map((card) => {
            const cardFilters = slice.filtersByReportId[card.id] ?? card.activeFilters;
            const sentNodeId = findExistingReportHandoffNode(canvasNodes, card, {
              workspaceId,
              activeFilters: cardFilters,
              stageViewId: slice.activeStageViewId ?? card.stageViewId,
              sharedFilters: slice.sharedFilters,
              focusedEntity: slice.focusedEntity ?? card.focusedEntity,
              excludeSemanticMissing: hasSemanticMissingControl ? slice.excludeSemanticMissing : card.excludeSemanticMissing,
              analysisIndexFingerprint: card.analysisIndexFingerprint ?? slice.analysisIndexFingerprint,
            })?.id ?? null;
            return (
              <ReportStageCard
                key={card.id}
                card={card}
                pinned={card.pinned}
                cited={citedIdSet.has(card.id)}
                canSendToCanvas={canSendToCanvas}
                sentCanvasNodeId={sentNodeId}
                loading={slice.queryLoadingByReportId[card.id] === true}
                error={slice.queryErrorByReportId[card.id] ?? null}
                activeFilters={cardFilters}
                sharedFilters={slice.sharedFilters}
                packAction={
                  slice.packActionByReportId[card.id]
                  ?? (card.packId ? slice.packActionByPackId[card.packId] : null)
                  ?? null
                }
                focusedEntity={slice.focusedEntity}
                selectedVariable={slice.selectedVariable}
                excludeSemanticMissing={hasSemanticMissingControl ? slice.excludeSemanticMissing : undefined}
                workspaceDictionary={slice.variableDictionary}
                dictionaryLoading={slice.variableDictionaryLoading}
                onQueryVariableDictionary={handleQueryVariableDictionary}
                entityKeyHint={stageEntityKeyHint}
                workspaceId={workspaceId}
                locale={locale}
                onFocus={handleFocusCard}
                onCite={handleCiteCard}
                onTogglePin={(target) => togglePinReport(workspaceId, target.id)}
                onRefresh={handleRefreshSingleCard}
                onSendToCanvas={onSendReportToCanvas}
                onOpenCanvasNode={onOpenCanvasNode}
                onViewInCanvas={onEnterCanvasMode}
                onFocusEntity={handleFocusEntity}
                onSelectVariable={handleSelectVariable}
                onCiteEntity={handleCiteEntity}
                onIsolatedPanelReturn={handleIsolatedPanelReturn}
              />
            );
          })}

          {visibleCards.length === 0 ? (
            <article className="wb-report-stage-card wb-report-span-full wb-report-stage-card--empty" data-report-stage-placeholder="">
              <div className="wb-report-stage-card-head">
                <span className="wb-report-stage-chip">
                  {workspaceId
                    ? (isEn ? 'Workspace Stage Ready' : '工作区报表台就绪')
                    : (isEn ? 'MIT Base Stage' : '通用底座视图')}
                </span>
              </div>
              <h2 className="wb-report-stage-card-title">
                {workspaceId
                  ? (isEn ? `Workspace: ${workspaceId}` : `当前工作区：${workspaceId}`)
                  : (isEn ? 'Session artifacts & read-only presets' : '预设报表与会话产物舞台')}
              </h2>
              <p className="wb-report-stage-card-desc">
                {isEn
                  ? 'Domain-pack presets, local .phytory/reports/*.json read-only queries, and live session charts appear here without modifying canvas layout.'
                  : '此处将统一汇聚已启用领域包的预设报表、工作区 .phytory/reports/*.json 只读查询与当前会话产出的受控图表及组合视图。可在右侧让助手起草只读报表配置，经确认后落盘。'}
              </p>
            </article>
          ) : null}
        </div>
      )}

      <AudienceExportDialog
        open={audienceExportOpen}
        card={focusedCard ?? visibleCards[0] ?? null}
        locale={locale}
        workspaceId={workspaceId}
        focusedEntity={slice.focusedEntity}
        activeFilters={focusedCard ? (slice.filtersByReportId[focusedCard.id] ?? focusedCard.activeFilters) : slice.sharedFilters}
        initialIncludeRedactedMedia={initialIncludeRedactedMedia}
        onClose={() => setAudienceExportOpen(false)}
      />
    </section>
  );
}
