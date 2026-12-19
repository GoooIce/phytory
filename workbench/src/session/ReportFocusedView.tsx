import { useCallback, useEffect, useMemo, useState } from 'react';
import { isSessionArtifactScopeId } from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import type {
  FocusedEntityRef,
  ReportFilterValue,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { Icon } from '../canvas/icons.tsx';
import {
  StageActionOverflowMenu,
  getStageActionLabels,
  getStageOverflowItemRole,
} from '../components/StageActionOverflowMenu.tsx';
import { GenerativeArtifactSurface } from '../components/generative/GenerativeArtifactSurface.tsx';
import {
  extractGenerativeArtifactRefFromCard,
  type GenerativeArtifactInspection,
} from '../lib/generative-artifacts-client.ts';
import {
  buildIsolatedPanelInitPayload,
  type IsolatedPanelReturnRejectedInfo,
  type IsolatedPanelReturnResult,
  type IsolatedPanelStageReturnHandler,
} from '../lib/isolated-panel-coordinator.ts';
import {
  useSessionStageStore,
  type SelectedVariableRef,
  type SessionStageStoreApi,
  type StageViewVersionMeta,
  type VariableDictionaryQueryOptions,
} from '../lib/session-stage-store.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { ensureWorkspacePhytoryInitialized } from '../lib/phytory-init-gate.ts';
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
  isStreaming?: boolean;
  error?: string | null;
  activeFilters: Record<string, ReportFilterValue>;
  sharedFilters?: Record<string, ReportFilterValue>;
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
  onEnterPresentation?: () => void;
  onBack: () => void;
  onTogglePin: () => void;
  onCite: () => void;
  onOpenAudienceExport?: () => void;
  onSendToCanvas: () => void;
  onOpenCanvasNode?: (nodeId: string) => void;
  onRefresh: () => void;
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

const PROVENANCE_SOURCE_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  session_artifact: { zh: '会话探索产物', en: 'Session exploration artifact' },
  workspace_view: { zh: '工作区已保存视图', en: 'Saved workspace view' },
  saved_view: { zh: '已保存视图', en: 'Saved view' },
  db_probe: { zh: '只读数据探测', en: 'Read-only data probe' },
  phytory_work: { zh: '工作区进度', en: 'Workspace progress' },
  analysis_index: { zh: '分析索引库', en: 'Analysis index' },
  live_stage: { zh: '探索舞台视图', en: 'Exploration stage view' },
};

export function formatProvenanceSourceLabel(source: string, locale: WorkbenchLocale): string {
  const mapped = PROVENANCE_SOURCE_LABELS[source];
  if (mapped) return locale === 'en' ? mapped.en : mapped.zh;
  return source;
}

export function formatProvenanceText(card: ReportStageCard, locale: WorkbenchLocale): string {
  const isEn = locale === 'en';
  const prov = card.provenance ?? {};
  const parts: string[] = [];
  if (typeof prov.viewPath === 'string') parts.push(prov.viewPath);
  if (typeof prov.artifactPath === 'string') parts.push(prov.artifactPath);
  if (typeof prov.sourcePath === 'string') parts.push(prov.sourcePath);
  if (typeof prov.endpoint === 'string') parts.push(prov.endpoint);
  if (typeof prov.engine === 'string') parts.push(prov.engine.toUpperCase());
  if (typeof prov.sessionId === 'string') parts.push(`${isEn ? 'session' : '会话'} ${prov.sessionId}`);
  if (parts.length === 0) {
    parts.push(formatProvenanceSourceLabel(card.source, locale));
  }
  return parts.join(' · ');
}

interface ProvenanceDetailEntry {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly title?: string;
  readonly code?: boolean;
}

function buildProvenanceDetailEntries(card: ReportStageCard, locale: WorkbenchLocale): ProvenanceDetailEntry[] {
  const isEn = locale === 'en';
  const prov = card.provenance ?? {};
  const entries: ProvenanceDetailEntry[] = [];
  if (card.fingerprint) {
    entries.push({
      key: 'fingerprint',
      label: isEn ? 'Fingerprint' : '视图指纹',
      value: `fp:${card.fingerprint.slice(0, 18)}`,
      title: card.fingerprint,
      code: true,
    });
  }
  if (card.viewId) {
    entries.push({
      key: 'viewId',
      label: isEn ? 'View ID' : '视图标识',
      value: card.viewId,
      code: true,
    });
  }
  if (typeof prov.viewPath === 'string' && prov.viewPath.trim()) {
    entries.push({ key: 'viewPath', label: isEn ? 'View file' : '视图文件', value: prov.viewPath, code: true });
  }
  if (typeof prov.artifactPath === 'string' && prov.artifactPath.trim()) {
    entries.push({ key: 'artifactPath', label: isEn ? 'Artifact path' : '产物路径', value: prov.artifactPath, code: true });
  }
  if (typeof prov.sourcePath === 'string' && prov.sourcePath.trim()) {
    entries.push({ key: 'sourcePath', label: isEn ? 'Data source' : '数据源路径', value: prov.sourcePath, code: true });
  }
  if (typeof prov.endpoint === 'string' && prov.endpoint.trim()) {
    entries.push({ key: 'endpoint', label: isEn ? 'Endpoint' : '查询端点', value: prov.endpoint, code: true });
  }
  if (typeof prov.engine === 'string' && prov.engine.trim()) {
    entries.push({ key: 'engine', label: isEn ? 'Engine' : '查询引擎', value: prov.engine.toUpperCase() });
  }
  if (typeof prov.sessionId === 'string' && prov.sessionId.trim()) {
    entries.push({ key: 'sessionId', label: isEn ? 'Session' : '关联会话', value: prov.sessionId, code: true });
  }
  return entries;
}

const EMPTY_FOCUSED_SHARED_FILTERS: Record<string, ReportFilterValue> = Object.freeze({});

export function ReportFocusedView({
  card,
  pinned,
  cited,
  canSendToCanvas = true,
  sentCanvasNodeId = null,
  loading = false,
  isStreaming = false,
  error = null,
  activeFilters,
  sharedFilters,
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
  onEnterPresentation,
  onBack,
  onTogglePin,
  onCite,
  onOpenAudienceExport,
  onSendToCanvas,
  onOpenCanvasNode,
  onRefresh,
  onToggleRow,
  onClearRows,
  onFocusEntity,
  onSelectVariable,
  onCiteEntity,
  onIsolatedPanelReturn,
}: ReportFocusedViewProps) {
  const activeStageStore = propStageStore ?? useSessionStageStore;
  const isEn = locale === 'en';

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
      && effectiveSaveWorkspaceId,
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
      const initGate = await ensureWorkspacePhytoryInitialized({
        workspaceId: effectiveSaveWorkspaceId,
        action: 'save-view',
      });
      if (!initGate.ok) {
        if (initGate.status === 'error' && initGate.error) {
          useWorkbench.getState().notify('error', initGate.error);
        }
        return;
      }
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
          ...(isArtifactSessionSandbox ? { sourceScopeId: generativeArtifactRef.scopeId } : {}),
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
    isArtifactSessionSandbox,
    onSaveToWorkspaceViews,
    card,
    activeStageStore,
    effectiveArtifactViewId,
    effectiveArtifactRevision,
    effectiveArtifactInspection?.hash,
    isEn,
  ]);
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

  const badgeLabel = badgeTextForCard(card, locale);
  const provenanceLabel = formatProvenanceText(card, locale);
  const provenanceDetails = useMemo(() => buildProvenanceDetailEntries(card, locale), [card, locale]);
  const actionLabels = getStageActionLabels(locale);
  const overflowItemRole = getStageOverflowItemRole();
  const citeLabel = actionLabels.cite({
    cited,
    selectedRowsCount: selectedRows.length,
  });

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
          {isStreaming ? (
            <span className="wb-report-streaming-pill" data-report-streaming-pill="">
              {isEn ? 'Streaming…' : '流式生成中…'}
            </span>
          ) : null}
          {generativeArtifactRef ? (
            <>
              <span
                className="wb-gen-artifact-rev-pill wb-tabular"
                data-artifact-rev-pill={effectiveArtifactRevision}
                data-report-view-id={effectiveArtifactViewId}
              >
                {isEn
                  ? `v${effectiveArtifactRevision}`
                  : `修订 v${effectiveArtifactRevision}`}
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
              {`v${effectiveViewVersionMeta ? `${effectiveViewVersionMeta.versionNumber}/${effectiveViewVersionMeta.totalVersions}` : '1/1'}`}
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
            <button
              type="button"
              className={`wb-toolbar-btn wb-toolbar-btn--accent${cited ? ' is-pressed' : ''}`}
              data-stage-primary-action="cite"
              data-report-focused-cite=""
              aria-pressed={cited}
              onClick={onCite}
            >
              {citeLabel}
            </button>
            <StageActionOverflowMenu
              menuKey={`focused:${card.id}`}
              locale={locale}
              triggerClassName="wb-toolbar-btn wb-report-foot-more"
              triggerDataProps={{ 'data-report-focused-more': card.id }}
            >
              <button
                type="button"
                role={overflowItemRole}
                className={`wb-stage-overflow-item${pinned ? ' is-active' : ''}`}
                data-report-focused-pin=""
                aria-pressed={pinned}
                onClick={onTogglePin}
              >
                {actionLabels.pin(pinned)}
              </button>
              {generativeArtifactRef ? (
                <>
                  {!presentationMode ? (
                    <>
                      <button
                        type="button"
                        role={overflowItemRole}
                        className={`wb-stage-overflow-item${effectiveViewVersionMeta?.isSaved ? ' is-active' : ''}`}
                        data-report-save-view={effectiveArtifactViewId}
                        data-artifact-save-view={generativeArtifactRef.artifactId}
                        disabled={!canSaveArtifactView}
                        title={
                          !effectiveSaveWorkspaceId
                            ? (isEn ? 'Assign a workspace to persist saved views to .phytory/views/' : '先归属工作区后可保存至 .phytory/views/')
                            : (isEn ? 'Save to workspace views (.phytory/views/)' : '保存为工作区视图（.phytory/views/）')
                        }
                        onClick={() => { void handleArtifactSaveView(); }}
                      >
                        {actionLabels.saveView({
                          saving: isSavingArtifactView,
                          isSaved: effectiveViewVersionMeta?.isSaved === true,
                          hasSavedBefore: effectiveViewVersionMeta?.hasSavedBefore === true,
                        })}
                      </button>
                      <button
                        type="button"
                        role={overflowItemRole}
                        className="wb-stage-overflow-item"
                        data-artifact-rollback={generativeArtifactRef.artifactId}
                        disabled={!canRollbackArtifact}
                        onClick={() => { void handleArtifactRollback(); }}
                      >
                        {actionLabels.rollback(artifactBusyAction === 'rollback')}
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    role={overflowItemRole}
                    className={`wb-stage-overflow-item${showArtifactSource ? ' is-active' : ''}`}
                    data-artifact-view-source={generativeArtifactRef.artifactId}
                    aria-pressed={showArtifactSource}
                    onClick={() => setShowArtifactSource((prev) => !prev)}
                  >
                    {actionLabels.viewSource(showArtifactSource)}
                  </button>
                </>
              ) : (
                <>
                  {!presentationMode && isSavableGenerativeViewCard(card) && onSaveToWorkspaceViews ? (
                    <button
                      type="button"
                      role={overflowItemRole}
                      className={`wb-stage-overflow-item${effectiveViewVersionMeta?.isSaved ? ' is-active' : ''}`}
                      data-report-save-view={card.viewId ?? card.id}
                      disabled={!workspaceId || effectiveViewVersionMeta?.saving === true}
                      onClick={() => onSaveToWorkspaceViews(card)}
                    >
                      {actionLabels.saveView({
                        saving: effectiveViewVersionMeta?.saving === true,
                        isSaved: effectiveViewVersionMeta?.isSaved === true,
                        hasSavedBefore: effectiveViewVersionMeta?.hasSavedBefore === true,
                      })}
                    </button>
                  ) : null}
                  {!presentationMode && card.viewId && effectiveViewVersionMeta && (effectiveViewVersionMeta.totalVersions > 1 || effectiveViewVersionMeta.canUndo || effectiveViewVersionMeta.canRedo) ? (
                    <>
                      <button
                        type="button"
                        role={overflowItemRole}
                        className="wb-stage-overflow-item"
                        data-report-view-undo={card.viewId}
                        disabled={!effectiveViewVersionMeta.canUndo || !onUndoViewRevision}
                        onClick={() => card.viewId && onUndoViewRevision?.(card.viewId)}
                      >
                        {actionLabels.rollback(false)}
                      </button>
                      {effectiveViewVersionMeta.canRedo && onRedoViewRevision ? (
                        <button
                          type="button"
                          role={overflowItemRole}
                          className="wb-stage-overflow-item"
                          data-report-view-redo={card.viewId}
                          onClick={() => card.viewId && onRedoViewRevision(card.viewId)}
                        >
                          {actionLabels.redo}
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </>
              )}
              <button
                type="button"
                role={overflowItemRole}
                className={`wb-stage-overflow-item${sentCanvasNodeId ? ' is-active' : ''}`}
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
                {actionLabels.sendToCanvas(Boolean(sentCanvasNodeId))}
              </button>
              {onEnterPresentation ? (
                <button
                  type="button"
                  role={overflowItemRole}
                  className={`wb-stage-overflow-item${presentationMode ? ' is-active' : ''}`}
                  data-report-focused-presentation=""
                  aria-pressed={presentationMode}
                  onClick={onEnterPresentation}
                >
                  {actionLabels.presentation(presentationMode)}
                </button>
              ) : null}
              {onOpenAudienceExport ? (
                <button
                  type="button"
                  role={overflowItemRole}
                  className="wb-stage-overflow-item"
                  data-report-focused-audience-export=""
                  onClick={() => onOpenAudienceExport()}
                >
                  {actionLabels.exportBrief}
                </button>
              ) : null}
            </StageActionOverflowMenu>
          </div>
        </div>
      </header>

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
        ) : (
          <>
            {blocks.length > 0 ? (
              <ReportStageBlocksSurface
                cardId={card.id}
                cardTitle={card.title}
                blocks={blocks}
                focused
                locale={locale}
                readOnly={presentationMode || isStreaming}
                isStreaming={isStreaming}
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
              <div className="wb-report-card-empty">
                <p className="wb-report-stage-card-desc">
                  {card.description || (isEn ? 'No content blocks in this exploration view yet.' : '当前探索视图暂无可展示内容块。')}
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
        <span className="wb-report-provenance-summary">
          {isEn
            ? `Source: ${provenanceLabel} · Read-only verified · Isolated from evidence ledgers`
            : `来源：${provenanceLabel} · 只读校验通过 · 与存证账本隔离`}
        </span>
        {provenanceDetails.length > 0 ? (
          <details className="wb-report-provenance-details" data-report-provenance-details="">
            <summary
              className="wb-report-provenance-details-summary"
              data-report-provenance-details-toggle=""
            >
              {isEn ? 'Verification details' : '核验详情'}
            </summary>
            <div className="wb-report-provenance-details-body" data-report-provenance-details-body="">
              {provenanceDetails.map((entry) => (
                <span
                  key={entry.key}
                  className="wb-report-provenance-meta-item"
                  data-report-provenance-meta={entry.key}
                >
                  <span className="wb-report-provenance-meta-key">{entry.label}</span>
                  {entry.code ? (
                    <code
                      className="wb-report-provenance-fp"
                      data-report-provenance-fp={entry.key === 'fingerprint' ? '' : undefined}
                      title={entry.title}
                    >
                      {entry.value}
                    </code>
                  ) : (
                    <span className="wb-report-provenance-meta-val">{entry.value}</span>
                  )}
                </span>
              ))}
            </div>
          </details>
        ) : null}
      </footer>
    </section>
  );
}
