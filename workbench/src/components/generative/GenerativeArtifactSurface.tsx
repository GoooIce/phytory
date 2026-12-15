import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildGenerativeArtifactEntryUrl,
  isSessionArtifactScopeId,
  normalizeArtifactEntryPath,
  resolveArtifactScopeId,
  validateGenerativeArtifactReturnMessage,
} from '../../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import { buildConfinedAssetBases } from '../../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import { IsolatedDomainPanel } from '../../evidence/IsolatedDomainPanel.tsx';
import {
  buildReportStageCardFromArtifact,
  type GenerativeArtifactInspection,
} from '../../lib/generative-artifacts-client.ts';
import type {
  IsolatedPanelCoordinator,
  IsolatedPanelStageAction,
  IsolatedPanelStageReturnHandler,
} from '../../lib/isolated-panel-coordinator.ts';
import {
  useSessionStageStore,
  type SessionStageStoreApi,
} from '../../lib/session-stage-store.ts';
import { buildIsolatedPanelInitPayload } from '../../lib/session-stage/stage-context.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import { workbenchPanelCoordinator } from '../../lib/workbench-panel-coordinator.ts';
import { useWorkbench } from '../../store.ts';

export type GenerativeArtifactChromeMode =
  | 'full'
  | 'embedded-controls'
  | 'headless'
  | 'compact-canvas-card';

export interface GenerativeArtifactSurfaceProps {
  artifactId: string;
  scopeId?: string | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  viewId?: string | null;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  entry?: string | null;
  revision?: number | null;
  panelId?: string | null;
  locale?: WorkbenchLocale;
  readOnly?: boolean;
  compact?: boolean;
  presentationMode?: boolean;
  pinned?: boolean;
  sentCanvasNodeId?: string | null;
  chromeMode?: GenerativeArtifactChromeMode;
  stageStore?: SessionStageStoreApi;
  initialInspection?: GenerativeArtifactInspection | null;
  initialShowSource?: boolean;
  showSource?: boolean;
  onToggleSource?: () => void;
  initialSelectedFilePath?: string | null;
  stageAction?: IsolatedPanelStageAction | null;
  initPayload?: Record<string, unknown> | null;
  onStageReturn?: IsolatedPanelStageReturnHandler;
  onPrefillFollowup?: (draftPrompt: string, meta: { panelId: string }) => boolean | void;
  onPinToStage?: () => void;
  onSendToCanvas?: () => void;
  onViewInCanvas?: (nodeId: string) => void;
  onTogglePresentation?: () => void;
  onFocusExpand?: () => void;
  onCiteInChat?: () => void;
  citedInChat?: boolean;
  onOpenDetails?: () => void;
  onOpenFullscreen?: () => void;
  onInspectionChange?: (inspection: GenerativeArtifactInspection) => void;
}

/**
 * Route B File-Backed Offline Generative Micro-App Artifact Container (ADR-0034 Clause 3 Route B).
 *
 * Enforces:
 *   - Single-layer host card header chrome (Pin to Stage, Save to Workspace Views `.phytory/views/`,
 *     Send to Canvas Composed View Node, Revision Rollback, Presentation Mode / Fullscreen, View Source).
 *   - Automated hygiene check warning when inner artifact HTML attempts duplicate outer host bars or CDN links.
 *   - `<iframe sandbox="allow-scripts">` (`Origin: null`) via `IsolatedDomainPanel` + 3-theme real-time sync
 *     and read-only `PhytoryArtifactBridge` return routing (`citeEntity`, `prefillFollowup`, `dispatchStageAction`,
 *     `requestPresentationMode`).
 *   - Bounded `408px` Canvas work-card launch mode (`chromeMode="compact-canvas-card"`) so multiple canvas nodes
 *     never blow the single-screen WebGL context budget.
 */
export function GenerativeArtifactSurface({
  artifactId,
  scopeId: explicitScopeId = null,
  workspaceId = null,
  sessionId = null,
  viewId = null,
  title: propTitle = null,
  subtitle: propSubtitle = null,
  description: propDescription = null,
  entry: propEntry = null,
  revision: propRevision = null,
  panelId: explicitPanelId = null,
  locale: propLocale,
  readOnly = false,
  compact = false,
  presentationMode = false,
  pinned = false,
  sentCanvasNodeId = null,
  chromeMode = 'full',
  stageStore: propStageStore,
  initialInspection = null,
  initialShowSource = false,
  showSource: controlledShowSource,
  onToggleSource,
  initialSelectedFilePath = null,
  stageAction = null,
  initPayload = null,
  onStageReturn,
  onPrefillFollowup,
  onPinToStage,
  onSendToCanvas,
  onViewInCanvas,
  onTogglePresentation,
  onFocusExpand,
  onCiteInChat,
  citedInChat = false,
  onOpenDetails,
  onOpenFullscreen,
  onInspectionChange,
}: GenerativeArtifactSurfaceProps) {
  const activeStageStore = propStageStore ?? useSessionStageStore;
  const storeLocale = useWorkbench((s) => s.locale);
  const locale = propLocale ?? storeLocale;
  const isEn = locale === 'en';

  const resolvedScopeId = useMemo(
    () => (
      typeof explicitScopeId === 'string' && explicitScopeId.trim()
        ? resolveArtifactScopeId({ workspaceId: explicitScopeId.trim(), sessionId })
        : resolveArtifactScopeId({ workspaceId, sessionId })
    ),
    [explicitScopeId, workspaceId, sessionId],
  );
  const isSessionSandbox = isSessionArtifactScopeId(resolvedScopeId);
  const artifactStoreKey = `${resolvedScopeId}::${artifactId}`;
  const knownStoreRevision = activeStageStore((s) => s.artifactRevisionsByKey[artifactStoreKey]);
  const cachedStoreInspection = activeStageStore((s) => s.artifactInspectionsByKey[artifactStoreKey] ?? null);

  const [localInspection, setLocalInspection] = useState<GenerativeArtifactInspection | null>(initialInspection);
  const inspection = localInspection ?? cachedStoreInspection;
  const [busyAction, setBusyAction] = useState<'rollback' | 'save' | null>(null);
  const [uncontrolledShowSource, setUncontrolledShowSource] = useState(initialShowSource);
  const showSource = controlledShowSource !== undefined ? controlledShowSource : uncontrolledShowSource;
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(
    initialSelectedFilePath ?? initialInspection?.files[0]?.path ?? null,
  );
  const [inlineCanvasPreviewActive, setInlineCanvasPreviewActive] = useState(false);

  useEffect(() => {
    if (initialInspection) {
      setLocalInspection(initialInspection);
      onInspectionChange?.(initialInspection);
      if (!selectedFilePath && initialInspection.files.length > 0) {
        setSelectedFilePath(initialInspection.files[0]?.path ?? null);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInspection]);

  useEffect(() => {
    if (chromeMode === 'compact-canvas-card' && !inlineCanvasPreviewActive && initialInspection) {
      return undefined;
    }
    let cancelled = false;
    void activeStageStore
      .getState()
      .inspectGenerativeArtifact({
        scopeId: resolvedScopeId,
        workspaceId: isSessionSandbox ? null : resolvedScopeId,
        sessionId,
        artifactId,
        includeSource: true,
      })
      .then((res) => {
        if (cancelled || !res.ok) return;
        setLocalInspection(res.artifact);
        onInspectionChange?.(res.artifact);
        setSelectedFilePath((prev) => (
          prev && res.artifact.files.some((f) => f.path === prev)
            ? prev
            : (res.artifact.files[0]?.path ?? null)
        ));
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeStageStore,
    resolvedScopeId,
    isSessionSandbox,
    sessionId,
    artifactId,
    propRevision,
    knownStoreRevision,
    chromeMode,
    inlineCanvasPreviewActive,
    initialInspection,
    onInspectionChange,
  ]);

  const effectiveTitle = inspection?.title || propTitle || artifactId;
  const effectiveSubtitle = inspection?.subtitle ?? propSubtitle ?? undefined;
  const effectiveDescription = inspection?.description ?? propDescription ?? undefined;
  const effectiveViewId = inspection?.viewId || viewId || `artifact-${artifactId}`;
  const effectiveEntry = normalizeArtifactEntryPath(inspection?.entry ?? propEntry) || 'index.html';
  const effectiveRevision = inspection?.revision ?? knownStoreRevision ?? propRevision ?? 1;
  const effectivePanelId = explicitPanelId || effectiveViewId;
  const savedViewMeta = activeStageStore((s) => {
    if (isSessionSandbox) return null;
    // Subscribe to workspace slice so saved state updates reactively after saveStageViewToWorkspace
    void s.byWorkspace;
    return s.getStageViewVersionMeta(resolvedScopeId, effectiveViewId);
  });

  const entryUrl = useMemo(
    () => (
      buildGenerativeArtifactEntryUrl({
        scopeId: resolvedScopeId,
        artifactId,
        entry: effectiveEntry,
        revision: effectiveRevision,
      }) ?? inspection?.entryUrl ?? null
    ),
    [resolvedScopeId, artifactId, effectiveEntry, effectiveRevision, inspection?.entryUrl],
  );

  const syntheticStageCard = useMemo(
    () => buildReportStageCardFromArtifact({
      scopeId: resolvedScopeId,
      sessionId,
      artifactId,
      viewId: effectiveViewId,
      title: effectiveTitle,
      subtitle: effectiveSubtitle,
      description: effectiveDescription,
      entry: effectiveEntry,
      revision: effectiveRevision,
      pinned,
    }),
    [
      resolvedScopeId,
      sessionId,
      artifactId,
      effectiveViewId,
      effectiveTitle,
      effectiveSubtitle,
      effectiveDescription,
      effectiveEntry,
      effectiveRevision,
      pinned,
    ],
  );

  const defaultReturnHandler = useCallback<IsolatedPanelStageReturnHandler>(
    (rawMessage, transportRejection) =>
      createGenerativeArtifactReturnHandler({
        onStageReturn,
        onPrefillFollowup,
        readOnly,
        syntheticStageCard,
        isSessionSandbox,
        resolvedScopeId,
        effectivePanelId,
        locale,
        coordinator: workbenchPanelCoordinator,
      })(rawMessage, transportRejection),
    [
      onStageReturn,
      onPrefillFollowup,
      readOnly,
      syntheticStageCard,
      isSessionSandbox,
      resolvedScopeId,
      effectivePanelId,
      locale,
    ],
  );

  const effectivePayload = useMemo(() => {
    const assetBases = buildConfinedAssetBases({
      workspaceId: resolvedScopeId,
      artifactId,
    });
    if (initPayload) {
      return {
        ...initPayload,
        artifactId,
        scopeId: resolvedScopeId,
        revision: effectiveRevision,
        ...(assetBases ? { assetBases } : {}),
      };
    }
    return {
      ...buildIsolatedPanelInitPayload({
        reportId: effectivePanelId,
        compact,
        presentationMode,
        workspaceId: resolvedScopeId,
        artifactId,
        isolatedPanelUrl: entryUrl,
      }),
      artifactId,
      scopeId: resolvedScopeId,
      revision: effectiveRevision,
    };
  }, [
    initPayload,
    resolvedScopeId,
    artifactId,
    effectiveRevision,
    effectivePanelId,
    compact,
    presentationMode,
    entryUrl,
  ]);

  const isSavingView = busyAction === 'save' || savedViewMeta?.saving === true;
  const canRollback = !readOnly && busyAction === null && (inspection?.revisions.length ?? 0) > 1;
  const canSaveToWorkspaceViews = !readOnly && busyAction === null && !isSavingView && !isSessionSandbox;
  const hygieneWarnings = inspection?.hygiene.warnings ?? [];
  const primaryHygieneWarning = hygieneWarnings[0] ?? null;

  const handleToggleSource = useCallback(() => {
    if (onToggleSource) {
      onToggleSource();
      return;
    }
    setUncontrolledShowSource((prev) => !prev);
  }, [onToggleSource]);

  const handleRollback = useCallback(async () => {
    if (!canRollback) return;
    setBusyAction('rollback');
    try {
      const res = await activeStageStore.getState().rollbackGenerativeArtifact({
        scopeId: resolvedScopeId,
        workspaceId: isSessionSandbox ? null : resolvedScopeId,
        sessionId,
        artifactId,
      });
      if (res.ok) {
        setLocalInspection(res.artifact);
        onInspectionChange?.(res.artifact);
        useWorkbench.getState().notify(
          'success',
          isEn
            ? `Rolled back "${effectiveTitle}" to revision v${res.restoredFromRevision}.`
            : `已将微应用「${effectiveTitle}」回退至修订 v${res.restoredFromRevision}。`,
        );
      } else {
        useWorkbench.getState().notify(
          'error',
          res.error || (isEn ? 'Could not roll back artifact revision.' : '无法回退微应用修订版本。'),
        );
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canRollback,
    activeStageStore,
    resolvedScopeId,
    isSessionSandbox,
    sessionId,
    artifactId,
    onInspectionChange,
    isEn,
    effectiveTitle,
  ]);

  const handleSaveView = useCallback(async () => {
    if (!canSaveToWorkspaceViews) return;
    setBusyAction('save');
    try {
      const res = await activeStageStore.getState().saveStageViewToWorkspace(
        resolvedScopeId,
        effectiveViewId,
        {
          artifactId,
          viewId: effectiveViewId,
          title: effectiveTitle,
          subtitle: effectiveSubtitle,
          description: effectiveDescription,
          entry: effectiveEntry,
          revision: effectiveRevision,
          hash: inspection?.hash,
        },
      );
      if (res.ok) {
        const relPath = res.relativePath ?? `.phytory/views/${res.viewId ?? effectiveViewId}.json`;
        useWorkbench.getState().notify(
          'success',
          isEn
            ? `Saved view to ${relPath}`
            : `已保存为工作区预设视图（${relPath}）`,
        );
      } else {
        useWorkbench.getState().notify(
          'error',
          res.error || (isEn ? 'Could not save artifact view.' : '无法保存工作区预设视图。'),
        );
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canSaveToWorkspaceViews,
    activeStageStore,
    resolvedScopeId,
    artifactId,
    effectiveViewId,
    effectiveTitle,
    effectiveSubtitle,
    effectiveDescription,
    effectiveEntry,
    effectiveRevision,
    inspection?.hash,
    isEn,
  ]);

  // ── Mode A: Bounded 408px Canvas Composed View Work Card (protects WebGL budget) ──
  if (chromeMode === 'compact-canvas-card' && !inlineCanvasPreviewActive) {
    return (
      <section
        className="wb-gen-artifact-compact-card nodrag nopan"
        data-generative-artifact-surface={artifactId}
        data-artifact-chrome-mode="compact-canvas-card"
        data-artifact-prefill-route={onPrefillFollowup ? 'surface-intent' : 'stage-composer'}
        data-artifact-revision={String(effectiveRevision)}
        aria-label={effectiveTitle}
      >
        <div className="wb-gen-artifact-compact-head">
          <span className="wb-report-stage-chip">
            {isEn ? 'Micro-App Artifact' : '生成式微应用'}
          </span>
          <span className="wb-gen-artifact-rev-pill wb-tabular">
            {isEn ? `Rev v${effectiveRevision}` : `修订 v${effectiveRevision}`}
          </span>
        </div>
        <div className="wb-gen-artifact-compact-title">{effectiveTitle}</div>
        {effectiveDescription ? (
          <p className="wb-gen-artifact-compact-desc">{effectiveDescription}</p>
        ) : null}
        <div className="wb-gen-artifact-compact-actions">
          {onOpenDetails ? (
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-artifact-open-details={artifactId}
              onClick={(event) => {
                event.stopPropagation();
                onOpenDetails();
              }}
            >
              {isEn ? 'Interact in Drawer' : '在详情抽屉交互'}
            </button>
          ) : null}
          {onOpenFullscreen ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-artifact-open-fullscreen={artifactId}
              onClick={(event) => {
                event.stopPropagation();
                onOpenFullscreen();
              }}
            >
              {isEn ? 'Fullscreen' : '全屏交互'}
            </button>
          ) : null}
          <button
            type="button"
            className="wb-toolbar-btn"
            data-artifact-inline-activate={artifactId}
            onClick={(event) => {
              event.stopPropagation();
              setInlineCanvasPreviewActive(true);
            }}
          >
            {isEn ? 'Mount inline' : '在此加载沙箱'}
          </button>
        </div>
      </section>
    );
  }

  const textFiles = (inspection?.files ?? []).filter((f) => f.isText);
  const activeSourceFile = textFiles.find((f) => f.path === selectedFilePath) ?? textFiles[0] ?? null;

  return (
    <section
      className={[
        'wb-gen-artifact-surface',
        compact ? 'is-compact' : '',
        presentationMode ? 'is-presenting' : '',
        chromeMode === 'embedded-controls' ? 'is-embedded-controls' : '',
        chromeMode === 'headless' ? 'is-headless' : '',
      ].filter(Boolean).join(' ')}
      data-generative-artifact-surface={artifactId}
      data-artifact-chrome-mode={chromeMode}
      data-artifact-scope={resolvedScopeId}
      data-artifact-session-sandbox={isSessionSandbox ? 'true' : 'false'}
      data-artifact-prefill-route={onPrefillFollowup ? 'surface-intent' : 'stage-composer'}
      data-artifact-revision={String(effectiveRevision)}
      aria-label={effectiveTitle}
    >
      {/* Single-Layer Host Card Header Chrome (omitted in `headless` mode when outer ReportFocusedView owns the single header bar) */}
      {chromeMode !== 'headless' ? (
        <header
          className="wb-gen-artifact-head nodrag nopan"
          data-generative-artifact-header="single-layer"
        >
          <div className="wb-gen-artifact-identity">
            <div className="wb-gen-artifact-badges">
              <span className="wb-report-stage-chip">
                {isEn ? 'Generative Micro-App' : '生成式微应用'}
              </span>
              <span className="wb-gen-artifact-rev-pill wb-tabular" data-artifact-rev-pill={effectiveRevision}>
                {isEn ? `v${effectiveRevision}` : `修订 v${effectiveRevision}`}
              </span>
              {pinned ? (
                <span className="wb-report-pin-pill" data-report-pin-indicator="">
                  {isEn ? 'Pinned' : '已置顶'}
                </span>
              ) : null}
              {isSessionSandbox ? (
                <span className="wb-gen-artifact-sandbox-pill">
                  {isEn ? 'Session Sandbox' : '会话临时沙箱'}
                </span>
              ) : null}
              {primaryHygieneWarning ? (
                <span
                  className="wb-gen-artifact-hygiene-pill"
                  role="status"
                  data-artifact-hygiene-warning={primaryHygieneWarning.code}
                  title={primaryHygieneWarning.message}
                >
                  {primaryHygieneWarning.code === 'duplicate_host_chrome'
                    ? (isEn ? 'Hygiene: inner bar detected' : '规范提示：检测到内层重复操作栏')
                    : (isEn ? 'Hygiene: external URL blocked by CSP' : '规范提示：外链已被离线 CSP 阻断')}
                </span>
              ) : null}
            </div>
            {chromeMode === 'full' ? (
              <div className="wb-gen-artifact-titles">
                <h3 className="wb-gen-artifact-title">{effectiveTitle}</h3>
                {effectiveSubtitle ? (
                  <p className="wb-gen-artifact-subtitle">{effectiveSubtitle}</p>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="wb-gen-artifact-actions">
            {onFocusExpand ? (
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-artifact-focus-expand={artifactId}
                onClick={(event) => {
                  event.stopPropagation();
                  onFocusExpand();
                }}
              >
                {isEn ? 'Focus' : '聚焦展开'}
              </button>
            ) : null}

            {onCiteInChat ? (
              <button
                type="button"
                className={`wb-gen-mini-btn${citedInChat ? ' is-active' : ''}`}
                data-artifact-cite-chat={artifactId}
                aria-pressed={citedInChat}
                onClick={(event) => {
                  event.stopPropagation();
                  onCiteInChat();
                }}
              >
                {citedInChat ? (isEn ? 'Cited' : '已引用') : (isEn ? 'Cite' : '引用到对话')}
              </button>
            ) : null}

            {onPinToStage ? (
              <button
                type="button"
                className={`wb-gen-mini-btn${pinned ? ' is-active' : ''}`}
                data-artifact-pin-stage={artifactId}
                aria-pressed={pinned}
                disabled={readOnly}
                onClick={(event) => {
                  event.stopPropagation();
                  onPinToStage();
                }}
              >
                {pinned ? (isEn ? 'Unpin' : '取消置顶') : (isEn ? 'Pin to Stage' : '固定到报表台')}
              </button>
            ) : null}

            <button
              type="button"
              className={`wb-gen-mini-btn${savedViewMeta?.isSaved ? ' is-active' : ''}`}
              data-artifact-save-view={artifactId}
              disabled={!canSaveToWorkspaceViews}
              title={
                isSessionSandbox
                  ? (isEn ? 'Bind a workspace to persist preset views to .phytory/views/' : '绑定本地工作区后可保存至 .phytory/views/')
                  : (isEn ? 'Save to workspace .phytory/views/' : '保存为工作区预设视图（.phytory/views/）')
              }
              onClick={(event) => {
                event.stopPropagation();
                void handleSaveView();
              }}
            >
              {isSavingView
                ? (isEn ? 'Saving…' : '保存中…')
                : savedViewMeta?.isSaved
                  ? (isEn ? 'Saved View' : '已保存视图')
                  : (isEn ? 'Save View' : '保存视图')}
            </button>

            {sentCanvasNodeId && onViewInCanvas ? (
              <button
                type="button"
                className="wb-gen-mini-btn is-active"
                data-artifact-view-canvas={artifactId}
                onClick={(event) => {
                  event.stopPropagation();
                  onViewInCanvas(sentCanvasNodeId);
                }}
              >
                {isEn ? 'On Canvas' : '在画布查看'}
              </button>
            ) : onSendToCanvas ? (
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-artifact-send-canvas={artifactId}
                disabled={readOnly}
                onClick={(event) => {
                  event.stopPropagation();
                  onSendToCanvas();
                }}
              >
                {isEn ? 'Send to Canvas' : '发送到画布'}
              </button>
            ) : null}

            <button
              type="button"
              className="wb-gen-mini-btn"
              data-artifact-rollback={artifactId}
              disabled={!canRollback}
              onClick={(event) => {
                event.stopPropagation();
                void handleRollback();
              }}
            >
              {busyAction === 'rollback'
                ? (isEn ? 'Rolling back…' : '回退中…')
                : (isEn ? 'Rollback' : '版本回退')}
            </button>

            {onTogglePresentation ? (
              <button
                type="button"
                className={`wb-gen-mini-btn${presentationMode ? ' is-active' : ''}`}
                data-artifact-presentation={artifactId}
                aria-pressed={presentationMode}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePresentation();
                }}
              >
                {presentationMode
                  ? (isEn ? 'Exit Presentation' : '退出演示态')
                  : (isEn ? 'Presentation' : '演示态')}
              </button>
            ) : null}

            <button
              type="button"
              className={`wb-gen-mini-btn${showSource ? ' is-active' : ''}`}
              data-artifact-view-source={artifactId}
              aria-pressed={showSource}
              onClick={(event) => {
                event.stopPropagation();
                handleToggleSource();
              }}
            >
              {showSource
                ? (isEn ? 'Hide Source' : '收起源码')
                : (isEn ? 'View Source' : '查看源码')}
            </button>
          </div>
        </header>
      ) : null}

      {/* Optional collapsible read-only workspace source file inspector */}
      {showSource ? (
        <div
          className="wb-gen-artifact-source nodrag nopan"
          data-artifact-source-panel={artifactId}
        >
          <div className="wb-gen-artifact-source-tabs" role="tablist" aria-label={isEn ? 'Artifact source files' : '微应用源码文件'}>
            {textFiles.length > 0 ? textFiles.map((file) => {
              const selected = activeSourceFile?.path === file.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  role="tab"
                  className={`wb-gen-mini-btn${selected ? ' is-active' : ''}`}
                  aria-selected={selected}
                  data-artifact-source-tab={file.path}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedFilePath(file.path);
                  }}
                >
                  <code>{file.path}</code>
                </button>
              );
            }) : (
              <span className="wb-gen-artifact-source-path">
                <code>{`.phytory/artifacts/${artifactId}/${effectiveEntry}`}</code>
              </span>
            )}
          </div>
          <pre className="wb-gen-artifact-source-code" tabIndex={0}>
            <code>
              {activeSourceFile?.content ?? (
                isEn
                  ? `// Workspace file: .phytory/artifacts/${artifactId}/${effectiveEntry}`
                  : `// 工作区源码路径：.phytory/artifacts/${artifactId}/${effectiveEntry}`
              )}
            </code>
          </pre>
        </div>
      ) : null}

      {/* Sandboxed opaque-origin iframe (`sandbox="allow-scripts"`, no `allow-same-origin`) */}
      <div className="wb-gen-artifact-frame-wrap">
        {entryUrl ? (
          <IsolatedDomainPanel
            panelId={effectivePanelId}
            title={effectiveTitle}
            url={entryUrl}
            payload={effectivePayload}
            stageAction={stageAction}
            onStageReturn={defaultReturnHandler}
            compact={compact}
            presentationMode={presentationMode}
          />
        ) : (
          <div className="wb-index-warning" role="alert" data-artifact-invalid-entry={artifactId}>
            {isEn ? 'Invalid confined artifact route' : '无效的受控微应用资源路径'}
          </div>
        )}
      </div>
    </section>
  );
}

export function createGenerativeArtifactReturnHandler(params: {
  onStageReturn?: IsolatedPanelStageReturnHandler;
  onPrefillFollowup?: (draftPrompt: string, meta: { panelId: string }) => boolean | void;
  readOnly?: boolean;
  syntheticStageCard: ReturnType<typeof buildReportStageCardFromArtifact>;
  isSessionSandbox: boolean;
  resolvedScopeId: string;
  effectivePanelId: string;
  locale: WorkbenchLocale;
  coordinator?: Pick<IsolatedPanelCoordinator, 'handlePanelReturn'>;
}): IsolatedPanelStageReturnHandler {
  const coordinator = params.coordinator ?? workbenchPanelCoordinator;
  return (rawMessage, transportRejection) => {
    if (params.onStageReturn) {
      return params.onStageReturn(rawMessage, transportRejection);
    }
    if (!transportRejection && params.onPrefillFollowup) {
      const rawRec =
        rawMessage !== null && typeof rawMessage === 'object' && !Array.isArray(rawMessage)
          ? (rawMessage as Record<string, unknown>)
          : null;
      const rawType = typeof rawRec?.type === 'string' ? rawRec.type.trim() : '';
      if (rawType === 'phytory:stage-prefill') {
        const checked = validateGenerativeArtifactReturnMessage(rawMessage, {
          expectedPanelId: params.effectivePanelId,
        });
        if (!checked.ok || checked.event.type !== 'phytory:stage-prefill') {
          if (!params.syntheticStageCard) {
            return {
              handled: false,
              rejected: true,
              type: 'phytory:stage-prefill',
              error: !checked.ok ? checked.error : 'Invalid prefill event',
            };
          }
          return coordinator.handlePanelReturn(
            {
              kind: 'stage',
              workspaceId: params.isSessionSandbox ? null : params.resolvedScopeId,
              card: params.syntheticStageCard,
              panelId: params.effectivePanelId,
              locale: params.locale,
            },
            rawMessage,
            transportRejection,
          );
        }
        if (params.readOnly) {
          return {
            handled: false,
            rejected: true,
            type: 'phytory:stage-prefill',
            error: 'Artifact surface is read-only',
          };
        }
        const accepted = params.onPrefillFollowup(checked.event.draftPrompt, {
          panelId: checked.event.panelId,
        });
        if (accepted === false) {
          return {
            handled: false,
            rejected: true,
            type: 'phytory:stage-prefill',
            error: 'Prefill followup blocked by surface permissions',
          };
        }
        return { handled: true, event: checked.event };
      }
    }
    if (!params.syntheticStageCard) return undefined;
    return coordinator.handlePanelReturn(
      {
        kind: 'stage',
        workspaceId: params.isSessionSandbox ? null : params.resolvedScopeId,
        card: params.syntheticStageCard,
        panelId: params.effectivePanelId,
        locale: params.locale,
      },
      rawMessage,
      transportRejection,
    );
  };
}
