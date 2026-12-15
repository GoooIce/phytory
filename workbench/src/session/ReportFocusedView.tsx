import { useCallback, useEffect, useMemo, useState } from 'react';
import { isSessionArtifactScopeId } from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import type {
  FocusedEntityRef,
  ReportFilterDef,
  ReportFilterRangeValue,
  ReportFilterValue,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { Icon } from '../canvas/icons.tsx';
import { GenerativeArtifactSurface } from '../components/generative/GenerativeArtifactSurface.tsx';
import { IsolatedDomainPanel } from '../evidence/IsolatedDomainPanel.tsx';
import {
  extractGenerativeArtifactRefFromCard,
  type GenerativeArtifactInspection,
} from '../lib/generative-artifacts-client.ts';
import type {
  IsolatedPanelReturnRejectedInfo,
  IsolatedPanelReturnResult,
  IsolatedPanelStageReturnHandler,
} from '../lib/isolated-panel-coordinator.ts';
import {
  buildIsolatedPanelInitPayload,
  isIsolatedPanelCard,
  isQueryablePresetCard,
  useSessionStageStore,
  type SelectedVariableRef,
  type SessionStageStoreApi,
  type StageViewVersionMeta,
  type VariableDictionaryQueryOptions,
} from '../lib/session-stage-store.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import type { VariableDictionarySlice } from '../lib/workspace-reports-client.ts';
import { useWorkbench } from '../store.ts';
import type { StageEntityCitePayload } from './stage-blocks.tsx';
import {
  ReportStageBlocksSurface,
  ReportStageDataTable,
  badgeTextForCard,
  isSavableGenerativeViewCard,
  resolveCardBlocks,
} from './ReportStageCard.tsx';

export interface ReportFocusedViewProps {
  card: ReportStageCard;
  pinned: boolean;
  cited: boolean;
  canSendToCanvas?: boolean;
  sentCanvasNodeId?: string | null;
  loading?: boolean;
  error?: string | null;
  activeFilters: Record<string, ReportFilterValue>;
  sharedFilters?: Record<string, ReportFilterValue>;
  updatedByAgent: boolean;
  selectedRows: readonly number[];
  focusedEntity?: FocusedEntityRef | null;
  selectedVariable?: SelectedVariableRef | null;
  excludeSemanticMissing?: boolean;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: VariableDictionaryQueryOptions) => void;
  entityKeyHint?: string | null;
  workspaceId?: string | null;
  presentationMode?: boolean;
  locale: WorkbenchLocale;
  viewVersionMeta?: StageViewVersionMeta | null;
  stageStore?: SessionStageStoreApi;
  onUndoViewRevision?: (viewId: string) => void;
  onRedoViewRevision?: (viewId: string) => void;
  onSaveToWorkspaceViews?: (card: ReportStageCard) => void;
  onBack: () => void;
  onTogglePin: () => void;
  onCite: () => void;
  onOpenAudienceExport?: () => void;
  onSendToCanvas: () => void;
  onOpenCanvasNode?: (nodeId: string) => void;
  onRefresh: () => void;
  onApplyFilters: (nextFilters: Record<string, ReportFilterValue>) => void;
  onToggleRow: (rowIndex: number) => void;
  onClearRows: () => void;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  onSelectVariable?: (variable: SelectedVariableRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  onIsolatedPanelReturn?: (
    card: ReportStageCard,
    rawMessage: unknown,
    transportRejection?: IsolatedPanelReturnRejectedInfo,
  ) => IsolatedPanelReturnResult | void;
}

function resolveInitialFilterValues(
  defs: readonly ReportFilterDef[],
  active: Record<string, ReportFilterValue>,
): Record<string, ReportFilterValue> {
  const out: Record<string, ReportFilterValue> = {};
  for (const def of defs) {
    if (Object.prototype.hasOwnProperty.call(active, def.key) && active[def.key] !== undefined) {
      out[def.key] = active[def.key];
    } else if (def.defaultValue !== undefined) {
      out[def.key] = def.defaultValue;
    } else if (def.type === 'boolean') {
      out[def.key] = false;
    } else if (def.type === 'multiselect') {
      out[def.key] = [];
    } else if (def.type === 'range') {
      out[def.key] = {};
    } else if (def.type === 'select' && def.options && def.options.length > 0) {
      out[def.key] = def.options[0].value;
    } else {
      out[def.key] = '';
    }
  }
  return out;
}

function formatProvenanceText(card: ReportStageCard, locale: WorkbenchLocale): string {
  const isEn = locale === 'en';
  const prov = card.provenance ?? {};
  const parts: string[] = [];
  if (typeof prov.presetPath === 'string') parts.push(prov.presetPath);
  if (typeof prov.sourcePath === 'string') parts.push(prov.sourcePath);
  if (typeof prov.endpoint === 'string') parts.push(prov.endpoint);
  if (typeof prov.engine === 'string') parts.push(prov.engine.toUpperCase());
  if (typeof prov.sessionId === 'string') parts.push(`${isEn ? 'session' : '会话'} ${prov.sessionId}`);
  if (parts.length === 0) {
    parts.push(card.source);
  }
  return parts.join(' · ');
}

const EMPTY_FOCUSED_SHARED_FILTERS: Record<string, ReportFilterValue> = Object.freeze({});

export function ReportFocusedView({
  card,
  pinned,
  cited,
  canSendToCanvas = true,
  sentCanvasNodeId = null,
  loading = false,
  error = null,
  activeFilters,
  sharedFilters,
  updatedByAgent,
  selectedRows,
  focusedEntity = null,
  selectedVariable = null,
  excludeSemanticMissing,
  workspaceDictionary = null,
  dictionaryLoading = false,
  onQueryVariableDictionary,
  entityKeyHint = null,
  workspaceId = null,
  presentationMode = false,
  locale,
  viewVersionMeta = null,
  stageStore: propStageStore,
  onUndoViewRevision,
  onRedoViewRevision,
  onSaveToWorkspaceViews,
  onBack,
  onTogglePin,
  onCite,
  onOpenAudienceExport,
  onSendToCanvas,
  onOpenCanvasNode,
  onRefresh,
  onApplyFilters,
  onToggleRow,
  onClearRows,
  onFocusEntity,
  onSelectVariable,
  onCiteEntity,
  onIsolatedPanelReturn,
}: ReportFocusedViewProps) {
  const activeStageStore = propStageStore ?? useSessionStageStore;
  const isEn = locale === 'en';
  const filterDefs = useMemo(() => card.filters ?? [], [card.filters]);
  const [draftFilters, setDraftFilters] = useState<Record<string, ReportFilterValue>>(() =>
    resolveInitialFilterValues(filterDefs, activeFilters),
  );

  const activeFiltersKey = JSON.stringify(activeFilters);
  useEffect(() => {
    setDraftFilters(resolveInitialFilterValues(filterDefs, activeFilters));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id, activeFiltersKey, filterDefs]);

  const generativeArtifactRef = useMemo(() => extractGenerativeArtifactRefFromCard(card), [card]);
  const [artifactInspection, setArtifactInspection] = useState<GenerativeArtifactInspection | null>(null);
  const [showArtifactSource, setShowArtifactSource] = useState(false);
  const [artifactBusyAction, setArtifactBusyAction] = useState<'rollback' | 'save' | null>(null);

  useEffect(() => {
    setArtifactInspection(null);
    setShowArtifactSource(false);
    setArtifactBusyAction(null);
  }, [card.id]);

  const artifactStoreKey = generativeArtifactRef
    ? `${generativeArtifactRef.scopeId}::${generativeArtifactRef.artifactId}`
    : '';
  const knownStoreArtifactRevision = activeStageStore((s) =>
    artifactStoreKey ? s.artifactRevisionsByKey[artifactStoreKey] : undefined,
  );
  const cachedStoreArtifactInspection = activeStageStore((s) =>
    artifactStoreKey ? (s.artifactInspectionsByKey[artifactStoreKey] ?? null) : null,
  );
  const effectiveArtifactInspection = artifactInspection ?? cachedStoreArtifactInspection;
  const effectiveArtifactRevision = effectiveArtifactInspection?.revision
    ?? knownStoreArtifactRevision
    ?? generativeArtifactRef?.revision
    ?? 1;
  const effectiveArtifactViewId = card.viewId || generativeArtifactRef?.viewId || card.id;
  const isArtifactSessionSandbox = Boolean(generativeArtifactRef?.isSessionSandbox);
  const effectiveSaveWorkspaceId = workspaceId && !isSessionArtifactScopeId(workspaceId)
    ? workspaceId
    : (generativeArtifactRef && !generativeArtifactRef.isSessionSandbox
        ? generativeArtifactRef.scopeId
        : null);
  const storeArtifactViewMeta = activeStageStore((s) => {
    if (!generativeArtifactRef || !effectiveSaveWorkspaceId) return null;
    void s.byWorkspace;
    return s.getStageViewVersionMeta(effectiveSaveWorkspaceId, effectiveArtifactViewId);
  });
  const effectiveViewVersionMeta = viewVersionMeta ?? storeArtifactViewMeta;
  const primaryArtifactHygieneWarning = effectiveArtifactInspection?.hygiene.warnings[0] ?? null;
  const canRollbackArtifact = Boolean(
    generativeArtifactRef
      && !presentationMode
      && artifactBusyAction === null
      && (effectiveArtifactInspection?.revisions.length ?? 0) > 1,
  );
  const isSavingArtifactView = artifactBusyAction === 'save' || effectiveViewVersionMeta?.saving === true;
  const canSaveArtifactView = Boolean(
    generativeArtifactRef
      && !presentationMode
      && artifactBusyAction === null
      && !isSavingArtifactView
      && effectiveSaveWorkspaceId
      && !isArtifactSessionSandbox,
  );

  const handleArtifactRollback = useCallback(async () => {
    if (!generativeArtifactRef || !canRollbackArtifact) return;
    setArtifactBusyAction('rollback');
    try {
      const res = await activeStageStore.getState().rollbackGenerativeArtifact({
        scopeId: generativeArtifactRef.scopeId,
        workspaceId: generativeArtifactRef.isSessionSandbox ? null : generativeArtifactRef.scopeId,
        artifactId: generativeArtifactRef.artifactId,
      });
      if (res.ok) {
        setArtifactInspection(res.artifact);
        useWorkbench.getState().notify(
          'success',
          isEn
            ? `Rolled back "${card.title}" to revision v${res.restoredFromRevision}.`
            : `已将微应用「${card.title}」回退至修订 v${res.restoredFromRevision}。`,
        );
      } else {
        useWorkbench.getState().notify(
          'error',
          res.error || (isEn ? 'Could not roll back artifact revision.' : '无法回退微应用修订版本。'),
        );
      }
    } finally {
      setArtifactBusyAction(null);
    }
  }, [generativeArtifactRef, canRollbackArtifact, activeStageStore, isEn, card.title]);

  const handleArtifactSaveView = useCallback(async () => {
    if (!generativeArtifactRef || !canSaveArtifactView || !effectiveSaveWorkspaceId) return;
    if (onSaveToWorkspaceViews) {
      onSaveToWorkspaceViews(card);
      return;
    }
    setArtifactBusyAction('save');
    try {
      const res = await activeStageStore.getState().saveStageViewToWorkspace(
        effectiveSaveWorkspaceId,
        effectiveArtifactViewId,
        {
          artifactId: generativeArtifactRef.artifactId,
          viewId: effectiveArtifactViewId,
          title: card.title,
          subtitle: card.subtitle,
          description: card.description,
          entry: generativeArtifactRef.entry,
          revision: effectiveArtifactRevision,
          hash: effectiveArtifactInspection?.hash,
        },
      );
      if (res.ok) {
        const relPath = res.relativePath ?? `.phytory/views/${res.viewId ?? effectiveArtifactViewId}.json`;
        useWorkbench.getState().notify(
          'success',
          isEn
            ? `Saved view to ${relPath}`
            : `已保存为工作区视图（${relPath}）`,
        );
      } else {
        useWorkbench.getState().notify(
          'error',
          res.error || (isEn ? 'Failed to save workspace view.' : '保存工作区视图失败。'),
        );
      }
    } finally {
      setArtifactBusyAction(null);
    }
  }, [
    generativeArtifactRef,
    canSaveArtifactView,
    effectiveSaveWorkspaceId,
    onSaveToWorkspaceViews,
    card,
    activeStageStore,
    effectiveArtifactViewId,
    effectiveArtifactRevision,
    effectiveArtifactInspection?.hash,
    isEn,
  ]);
  const isolated = isIsolatedPanelCard(card);
  const queryable = isQueryablePresetCard(card);
  const isDegraded = card.status === 'degraded' || card.status === 'unavailable' || card.status === 'error';
  const hasCompanionTable = Boolean(card.table && card.table.columns.length > 0);
  const resolvedEntityKey = card.subscribesTo?.focusEntityKey ?? entityKeyHint ?? null;
  const effectiveExcludeMissing = typeof card.excludeSemanticMissing === 'boolean'
    ? card.excludeSemanticMissing
    : excludeSemanticMissing;
  const resolvedSharedFilters = sharedFilters ?? EMPTY_FOCUSED_SHARED_FILTERS;
  const isolatedPanelPayload = useMemo(
    () => buildIsolatedPanelInitPayload({
      reportId: card.id,
      filters: activeFilters,
      sharedFilters: resolvedSharedFilters,
      focusedEntity,
      excludeSemanticMissing: effectiveExcludeMissing,
      focused: true,
      compact: false,
      presentationMode,
      workspaceId,
      isolatedPanelUrl: card.isolatedPanelUrl,
    }),
    [
      card.id,
      card.isolatedPanelUrl,
      activeFilters,
      resolvedSharedFilters,
      focusedEntity,
      effectiveExcludeMissing,
      presentationMode,
      workspaceId,
    ],
  );
  const handlePanelReturn = useCallback<IsolatedPanelStageReturnHandler>(
    (rawMessage, transportRejection) => onIsolatedPanelReturn?.(card, rawMessage, transportRejection),
    [onIsolatedPanelReturn, card],
  );
  const blocks = useMemo(
    () => resolveCardBlocks(card, { omitTableBlock: hasCompanionTable }),
    [card, hasCompanionTable],
  );

  const commitFilters = (next: Record<string, ReportFilterValue>) => {
    const cleaned: Record<string, ReportFilterValue> = {};
    for (const def of filterDefs) {
      const val = next[def.key];
      if (def.type === 'number') {
        if (val === '' || val === undefined) continue;
        const num = typeof val === 'number' ? val : Number(val);
        if (Number.isFinite(num)) cleaned[def.key] = num;
      } else if (def.type === 'boolean') {
        cleaned[def.key] = Boolean(val);
      } else if (def.type === 'multiselect') {
        if (Array.isArray(val) && val.length > 0) {
          cleaned[def.key] = val.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
        }
      } else if (def.type === 'range') {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          const r = val as ReportFilterRangeValue;
          const outRange: ReportFilterRangeValue = {
            ...(typeof r.min === 'number' && Number.isFinite(r.min) ? { min: r.min } : {}),
            ...(typeof r.max === 'number' && Number.isFinite(r.max) ? { max: r.max } : {}),
          };
          if (outRange.min !== undefined || outRange.max !== undefined) {
            cleaned[def.key] = outRange;
          }
        }
      } else if (typeof val === 'string') {
        if (val.trim() !== '' || def.required) cleaned[def.key] = val.trim();
      }
    }
    onApplyFilters(cleaned);
  };

  const badgeLabel = badgeTextForCard(card, locale);
  const provenanceLabel = formatProvenanceText(card, locale);
  const citeLabel = selectedRows.length > 0
    ? (isEn ? `Cite in chat (${selectedRows.length} rows)` : `引用到右侧追问（含 ${selectedRows.length} 行）`)
    : cited
      ? (isEn ? 'Cited in chat' : '已引用到右侧')
      : (isEn ? 'Cite in chat' : '引用到右侧追问');

  return (
    <section
      className={`wb-report-focused${presentationMode ? ' is-stage-presenting' : ''}`}
      data-report-focused-view={card.id}
      data-stage-presentation={presentationMode ? 'on' : 'off'}
      aria-label={card.title}
    >
      {/* Breadcrumb & title header */}
      <header className="wb-report-focused-head">
        <div className="wb-report-focused-nav">
          <button
            type="button"
            className="wb-toolbar-btn wb-report-focused-back"
            data-report-focused-back=""
            onClick={onBack}
          >
            {isEn ? '← Back to overview grid' : '← 返回总览网格'}
          </button>
          <span className="wb-report-stage-chip">{badgeLabel}</span>
          {generativeArtifactRef ? (
            <>
              <span
                className="wb-gen-artifact-rev-pill wb-tabular"
                data-artifact-rev-pill={effectiveArtifactRevision}
                data-report-view-id={effectiveArtifactViewId}
              >
                {isEn
                  ? `v${effectiveArtifactRevision} · ${effectiveArtifactViewId}`
                  : `修订 v${effectiveArtifactRevision} · ${effectiveArtifactViewId}`}
              </span>
              {isArtifactSessionSandbox ? (
                <span className="wb-gen-artifact-sandbox-pill">
                  {isEn ? 'Session Sandbox' : '会话临时沙箱'}
                </span>
              ) : null}
              {primaryArtifactHygieneWarning ? (
                <span
                  className="wb-gen-artifact-hygiene-pill"
                  role="status"
                  data-artifact-hygiene-warning={primaryArtifactHygieneWarning.code}
                  title={primaryArtifactHygieneWarning.message}
                >
                  {primaryArtifactHygieneWarning.code === 'duplicate_host_chrome'
                    ? (isEn ? 'Hygiene: inner bar detected' : '规范提示：检测到内层重复操作栏')
                    : (isEn ? 'Hygiene: external URL blocked by CSP' : '规范提示：外链已被离线 CSP 阻断')}
                </span>
              ) : null}
            </>
          ) : card.viewId ? (
            <span
              className="wb-report-stage-chip wb-report-view-version-pill"
              data-report-view-id={card.viewId}
              data-report-view-version={
                effectiveViewVersionMeta
                  ? `${effectiveViewVersionMeta.versionNumber}/${effectiveViewVersionMeta.totalVersions}`
                  : '1/1'
              }
            >
              {`v${effectiveViewVersionMeta ? `${effectiveViewVersionMeta.versionNumber}/${effectiveViewVersionMeta.totalVersions}` : '1/1'} · ${card.viewId}`}
            </span>
          ) : null}
          {effectiveExcludeMissing !== undefined && (card.subscribesTo || typeof card.excludeSemanticMissing === 'boolean') ? (
            <span
              className={`wb-report-missing-pill${effectiveExcludeMissing ? ' is-excluded' : ' is-included'}`}
              data-report-focused-missing-mode={effectiveExcludeMissing ? 'excluded' : 'included'}
            >
              {effectiveExcludeMissing
                ? (isEn ? 'Semantic missing excluded' : '口径：已排除语义缺失码')
                : (isEn ? 'Raw sentinel codes included' : '口径：含语义缺失码')}
            </span>
          ) : null}
          {card.stale ? (
            <button
              type="button"
              className="wb-report-stale-pill"
              data-report-focused-stale=""
              disabled={loading}
              onClick={onRefresh}
            >
              {isEn ? 'Data changed · Refresh' : '数据已变更 · 刷新'}
            </button>
          ) : null}
        </div>

        <div className="wb-report-focused-title-bar">
          <div className="wb-report-focused-title-group">
            <h2 className="wb-report-focused-title">{card.title}</h2>
            {card.subtitle || card.description ? (
              <p className="wb-report-focused-desc">{card.subtitle || card.description}</p>
            ) : null}
          </div>
          <div className="wb-report-focused-actions">
            {generativeArtifactRef ? (
              <>
                {!presentationMode ? (
                  <>
                    <button
                      type="button"
                      className={`wb-toolbar-btn${effectiveViewVersionMeta?.isSaved ? ' is-pressed' : ''}`}
                      data-report-save-view={effectiveArtifactViewId}
                      data-artifact-save-view={generativeArtifactRef.artifactId}
                      disabled={!canSaveArtifactView}
                      title={
                        isArtifactSessionSandbox
                          ? (isEn ? 'Bind a workspace to persist preset views to .phytory/views/' : '绑定本地工作区后可保存至 .phytory/views/')
                          : (isEn ? 'Save to workspace .phytory/views/' : '保存为工作区预设视图（.phytory/views/）')
                      }
                      onClick={() => { void handleArtifactSaveView(); }}
                    >
                      {isSavingArtifactView
                        ? (isEn ? 'Saving…' : '保存中…')
                        : effectiveViewVersionMeta?.isSaved
                          ? (isEn ? 'Saved View' : '已保存视图')
                          : effectiveViewVersionMeta?.hasSavedBefore
                            ? (isEn ? 'Update Workspace View' : '更新工作区视图')
                            : (isEn ? 'Save to Workspace Views' : '保存为工作区视图')}
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-artifact-rollback={generativeArtifactRef.artifactId}
                      disabled={!canRollbackArtifact}
                      onClick={() => { void handleArtifactRollback(); }}
                    >
                      {artifactBusyAction === 'rollback'
                        ? (isEn ? 'Rolling back…' : '回退中…')
                        : (isEn ? 'Rollback' : '版本回退')}
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className={`wb-toolbar-btn${showArtifactSource ? ' is-pressed' : ''}`}
                  data-artifact-view-source={generativeArtifactRef.artifactId}
                  aria-pressed={showArtifactSource}
                  onClick={() => setShowArtifactSource((prev) => !prev)}
                >
                  {showArtifactSource
                    ? (isEn ? 'Hide Source' : '收起源码')
                    : (isEn ? 'View Source' : '查看源码')}
                </button>
              </>
            ) : (
              <>
                {!presentationMode && card.viewId && effectiveViewVersionMeta && (effectiveViewVersionMeta.totalVersions > 1 || effectiveViewVersionMeta.canUndo || effectiveViewVersionMeta.canRedo) ? (
                  <>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-report-view-undo={card.viewId}
                      disabled={!effectiveViewVersionMeta.canUndo || !onUndoViewRevision}
                      onClick={() => card.viewId && onUndoViewRevision?.(card.viewId)}
                    >
                      {isEn ? 'Undo' : '回退上一版'}
                    </button>
                    {effectiveViewVersionMeta.canRedo && onRedoViewRevision ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-report-view-redo={card.viewId}
                        onClick={() => card.viewId && onRedoViewRevision(card.viewId)}
                      >
                        {isEn ? 'Redo' : '下一版'}
                      </button>
                    ) : null}
                  </>
                ) : null}
                {!presentationMode && isSavableGenerativeViewCard(card) && onSaveToWorkspaceViews ? (
                  <button
                    type="button"
                    className={`wb-toolbar-btn${effectiveViewVersionMeta?.isSaved ? ' is-pressed' : ''}`}
                    data-report-save-view={card.viewId ?? card.id}
                    disabled={!workspaceId || effectiveViewVersionMeta?.saving === true}
                    onClick={() => onSaveToWorkspaceViews(card)}
                  >
                    {effectiveViewVersionMeta?.saving
                      ? (isEn ? 'Saving…' : '保存中…')
                      : effectiveViewVersionMeta?.isSaved
                        ? (isEn ? 'Saved View' : '已保存视图')
                        : effectiveViewVersionMeta?.hasSavedBefore
                          ? (isEn ? 'Update Workspace View' : '更新工作区视图')
                          : (isEn ? 'Save to Workspace Views' : '保存为工作区视图')}
                  </button>
                ) : null}
              </>
            )}
            <button
              type="button"
              className={`wb-toolbar-btn${pinned ? ' is-pressed' : ''}`}
              data-report-focused-pin=""
              aria-pressed={pinned}
              onClick={onTogglePin}
            >
              {pinned
                ? (isEn ? 'Unpin' : '取消置顶')
                : (isEn ? 'Pin to compare' : '置顶对比')}
            </button>
            <button
              type="button"
              className={`wb-toolbar-btn wb-toolbar-btn--accent${cited ? ' is-pressed' : ''}`}
              data-report-focused-cite=""
              onClick={onCite}
            >
              {citeLabel}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-report-focused-audience-export=""
              onClick={() => onOpenAudienceExport?.()}
            >
              <span>{isEn ? 'Export Brief' : '导出受众摘要'}</span>
            </button>
            <button
              type="button"
              className={`wb-toolbar-btn${sentCanvasNodeId ? ' is-pressed' : ''}`}
              data-report-focused-send-canvas=""
              data-report-focused-sent-node={sentCanvasNodeId ?? undefined}
              disabled={!canSendToCanvas}
              onClick={() => {
                if (sentCanvasNodeId && onOpenCanvasNode) {
                  onOpenCanvasNode(sentCanvasNodeId);
                  return;
                }
                onSendToCanvas();
              }}
            >
              {sentCanvasNodeId
                ? (isEn ? 'On Canvas · View' : '已在画布 · 查看')
                : (isEn ? 'Send to Canvas' : '发送到画布')}
            </button>
          </div>
        </div>
      </header>

      {/* Declarative read-only filter bar */}
      {filterDefs.length > 0 ? (
        <form
          className="wb-report-filter-bar"
          data-report-filter-bar=""
          onSubmit={(event) => {
            event.preventDefault();
            commitFilters(draftFilters);
          }}
        >
          <div className="wb-report-filter-controls">
            {filterDefs.map((def) => {
              const currentValue = draftFilters[def.key];
              if (def.type === 'select') {
                return (
                  <label key={def.key} className="wb-report-filter-field">
                    <span className="wb-report-filter-label">{def.label}</span>
                    <select
                      className="wb-report-filter-input"
                      data-report-filter={def.key}
                      value={typeof currentValue === 'string' ? currentValue : ''}
                      disabled={loading}
                      onChange={(event) => {
                        const next = { ...draftFilters, [def.key]: event.currentTarget.value };
                        setDraftFilters(next);
                        commitFilters(next);
                      }}
                    >
                      {!def.required ? (
                        <option value="">{isEn ? 'All' : '全部'}</option>
                      ) : null}
                      {(def.options ?? []).map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                );
              }
              if (def.type === 'multiselect') {
                const selectedList = Array.isArray(currentValue) ? currentValue : [];
                return (
                  <div key={def.key} className="wb-report-filter-field" data-report-filter={def.key}>
                    <span className="wb-report-filter-label">{def.label}</span>
                    <div className="wb-report-multiselect-pills">
                      {(def.options ?? []).map((opt) => {
                        const checked = selectedList.includes(opt.value);
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            className={`wb-report-mini-btn${checked ? ' is-active' : ''}`}
                            aria-pressed={checked}
                            disabled={loading}
                            onClick={() => {
                              const nextList = checked
                                ? selectedList.filter((v) => v !== opt.value)
                                : [...selectedList, opt.value];
                              const next = { ...draftFilters, [def.key]: nextList };
                              setDraftFilters(next);
                              commitFilters(next);
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              }
              if (def.type === 'range') {
                const rangeVal = currentValue && typeof currentValue === 'object' && !Array.isArray(currentValue)
                  ? (currentValue as ReportFilterRangeValue)
                  : {};
                return (
                  <div key={def.key} className="wb-report-filter-field" data-report-filter={def.key}>
                    <span className="wb-report-filter-label">{def.label}</span>
                    <div className="wb-report-range-inputs">
                      <input
                        type="number"
                        className="wb-report-filter-input wb-report-filter-input--range"
                        aria-label={`${def.label} ${isEn ? 'min' : '下限'}`}
                        placeholder={def.min !== undefined ? String(def.min) : 'min'}
                        min={def.min}
                        max={def.max}
                        step={def.step}
                        disabled={loading}
                        value={rangeVal.min === undefined ? '' : String(rangeVal.min)}
                        onChange={(event) => {
                          const raw = event.currentTarget.value;
                          const nextRange: ReportFilterRangeValue = {
                            ...rangeVal,
                            ...(raw === '' ? { min: undefined } : { min: Number(raw) }),
                          };
                          setDraftFilters((prev) => ({ ...prev, [def.key]: nextRange }));
                        }}
                      />
                      <span className="wb-report-range-sep">–</span>
                      <input
                        type="number"
                        className="wb-report-filter-input wb-report-filter-input--range"
                        aria-label={`${def.label} ${isEn ? 'max' : '上限'}`}
                        placeholder={def.max !== undefined ? String(def.max) : 'max'}
                        min={def.min}
                        max={def.max}
                        step={def.step}
                        disabled={loading}
                        value={rangeVal.max === undefined ? '' : String(rangeVal.max)}
                        onChange={(event) => {
                          const raw = event.currentTarget.value;
                          const nextRange: ReportFilterRangeValue = {
                            ...rangeVal,
                            ...(raw === '' ? { max: undefined } : { max: Number(raw) }),
                          };
                          setDraftFilters((prev) => ({ ...prev, [def.key]: nextRange }));
                        }}
                      />
                    </div>
                  </div>
                );
              }
              if (def.type === 'boolean') {
                return (
                  <label key={def.key} className="wb-report-filter-field wb-report-filter-field--check">
                    <input
                      type="checkbox"
                      data-report-filter={def.key}
                      checked={Boolean(currentValue)}
                      disabled={loading}
                      onChange={(event) => {
                        const next = { ...draftFilters, [def.key]: event.currentTarget.checked };
                        setDraftFilters(next);
                        commitFilters(next);
                      }}
                    />
                    <span className="wb-report-filter-label">{def.label}</span>
                  </label>
                );
              }
              if (def.type === 'number') {
                return (
                  <label key={def.key} className="wb-report-filter-field">
                    <span className="wb-report-filter-label">{def.label}</span>
                    <input
                      type="number"
                      className="wb-report-filter-input wb-report-filter-input--num"
                      data-report-filter={def.key}
                      min={def.min}
                      max={def.max}
                      step={def.step}
                      disabled={loading}
                      value={currentValue === '' || currentValue === undefined ? '' : String(currentValue)}
                      onChange={(event) => {
                        const raw = event.currentTarget.value;
                        setDraftFilters((prev) => ({ ...prev, [def.key]: raw === '' ? '' : Number(raw) }));
                      }}
                    />
                  </label>
                );
              }
              return (
                <label key={def.key} className="wb-report-filter-field">
                  <span className="wb-report-filter-label">{def.label}</span>
                  <input
                    type="text"
                    className="wb-report-filter-input"
                    data-report-filter={def.key}
                    maxLength={def.maxLength}
                    placeholder={def.placeholder ?? ''}
                    disabled={loading}
                    value={typeof currentValue === 'string' ? currentValue : ''}
                    onChange={(event) => {
                      const raw = event.currentTarget.value;
                      setDraftFilters((prev) => ({ ...prev, [def.key]: raw }));
                    }}
                  />
                </label>
              );
            })}
            {filterDefs.some((f) => f.type === 'text' || f.type === 'number' || f.type === 'range') ? (
              <button
                type="submit"
                className="wb-toolbar-btn"
                data-report-filter-apply=""
                disabled={loading}
              >
                {isEn ? 'Apply' : '应用筛选'}
              </button>
            ) : null}
          </div>
          {updatedByAgent ? (
            <span className="wb-report-filter-agent-badge" data-report-filter-agent-badge="">
              {isEn ? 'Updated by right-pane Stage Action' : '由右侧会话舞台动作更新'}
            </span>
          ) : null}
        </form>
      ) : null}

      {/* Main expanded report body */}
      <div className="wb-report-focused-body">
        {loading ? (
          <div className="wb-report-loading-well" role="status" data-report-focused-loading="">
            <div className="wb-report-linear-bar" aria-hidden="true" />
            <div className="wb-report-skeleton-line" />
            <div className="wb-report-skeleton-line is-short" />
          </div>
        ) : isDegraded ? (
          <div className="wb-report-degraded-well" role="status" data-report-focused-degraded="">
            <div className="wb-report-degraded-title">
              <Icon name="alert" size={14} />
              <span>
                {isEn ? 'Read-only report unavailable' : '只读报表当前不可用（已隔离降级）'}
              </span>
            </div>
            <p className="wb-report-degraded-reason">
              {card.statusReason || error || (isEn ? 'Local data source unavailable.' : '本地数据文件暂不可用。')}
            </p>
            {queryable ? (
              <button type="button" className="wb-toolbar-btn" onClick={onRefresh}>
                {isEn ? 'Retry query' : '重试只读查询'}
              </button>
            ) : null}
          </div>
        ) : generativeArtifactRef ? (
          <GenerativeArtifactSurface
            artifactId={generativeArtifactRef.artifactId}
            scopeId={generativeArtifactRef.scopeId}
            workspaceId={workspaceId}
            viewId={generativeArtifactRef.viewId}
            title={card.title}
            subtitle={card.subtitle}
            description={card.description}
            entry={generativeArtifactRef.entry}
            revision={effectiveArtifactRevision}
            panelId={card.id}
            locale={locale}
            chromeMode="headless"
            stageStore={activeStageStore}
            showSource={showArtifactSource}
            onToggleSource={() => setShowArtifactSource((prev) => !prev)}
            onInspectionChange={setArtifactInspection}
            compact={false}
            presentationMode={presentationMode}
            pinned={pinned}
            initPayload={isolatedPanelPayload as unknown as Record<string, unknown>}
            onStageReturn={onIsolatedPanelReturn ? handlePanelReturn : undefined}
          />
        ) : isolated && card.isolatedPanelUrl ? (
          <IsolatedDomainPanel
            panelId={card.id}
            title={card.title}
            url={card.isolatedPanelUrl}
            payload={isolatedPanelPayload}
            onStageReturn={onIsolatedPanelReturn ? handlePanelReturn : undefined}
            compact={false}
            presentationMode={presentationMode}
          />
        ) : (
          <>
            {blocks.length > 0 ? (
              <ReportStageBlocksSurface
                cardId={card.id}
                blocks={blocks}
                focused
                locale={locale}
                readOnly={presentationMode}
                workspaceId={workspaceId}
                selectedRows={selectedRows}
                onToggleRow={onToggleRow}
                focusedEntity={focusedEntity}
                onFocusEntity={onFocusEntity}
                selectedVariable={selectedVariable}
                onSelectVariable={onSelectVariable}
                onCiteEntity={onCiteEntity}
                excludeSemanticMissing={effectiveExcludeMissing}
                workspaceDictionary={workspaceDictionary}
                dictionaryLoading={dictionaryLoading}
                onQueryVariableDictionary={onQueryVariableDictionary}
                entityKeyHint={resolvedEntityKey}
              />
            ) : null}

            {hasCompanionTable && card.table ? (
              <section className="wb-report-focused-table-section" data-report-focused-table="">
                <div className="wb-report-focused-table-head">
                  <h3 className="wb-report-block-title">
                    {isEn ? 'Read-only data rows' : '明细数据表（点击行可勾选用于追问）'}
                  </h3>
                  <div className="wb-report-focused-table-selection">
                    <span
                      className="wb-report-selected-count"
                      data-report-selected-rows-count={selectedRows.length}
                    >
                      {isEn
                        ? `${selectedRows.length} rows selected for follow-up`
                        : `已选 ${selectedRows.length} 行用于追问`}
                    </span>
                    {selectedRows.length > 0 ? (
                      <button
                        type="button"
                        className="wb-report-foot-btn"
                        data-report-clear-rows=""
                        onClick={onClearRows}
                      >
                        {isEn ? 'Clear' : '清空选择'}
                      </button>
                    ) : null}
                  </div>
                </div>
                <ReportStageDataTable
                  table={card.table}
                  selectable
                  selectedRows={selectedRows}
                  onToggleRow={onToggleRow}
                  entityKeyHint={resolvedEntityKey}
                  focusedEntity={focusedEntity}
                  onFocusEntity={onFocusEntity}
                  locale={locale}
                />
              </section>
            ) : null}

            {blocks.length === 0 && !hasCompanionTable ? (
              <div className="wb-report-preset-idle">
                <p className="wb-report-stage-card-desc">
                  {card.description || (isEn ? 'Click Refresh to execute the read-only preset query.' : '点击上方「刷新」执行只读预设查询并加载结果。')}
                </p>
              </div>
            ) : null}
          </>
        )}

        {error && !isDegraded ? (
          <p className="wb-report-inline-error" role="alert">{error}</p>
        ) : null}
      </div>

      {/* Read-only provenance footer */}
      <footer className="wb-report-provenance-footer" data-report-provenance-footer="">
        <span>
          {isEn
            ? `Source: ${provenanceLabel} · Read-only verified · Isolated from evidence ledgers`
            : `来源：${provenanceLabel} · 只读校验通过 · 与存证账本隔离`}
        </span>
        {card.fingerprint ? (
          <code className="wb-report-provenance-fp">fp:{card.fingerprint.slice(0, 18)}</code>
        ) : null}
      </footer>
    </section>
  );
}
