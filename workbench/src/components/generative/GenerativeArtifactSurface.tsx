import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildGenerativeArtifactEntryUrl,
  isSessionArtifactScopeId,
  normalizeArtifactEntryPath,
  resolveArtifactScopeId,
} from '../../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  buildConfinedAssetBases,
  extractRawUrlPathname,
  parseConfinedAssetPathname,
} from '../../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  buildReportStageCardFromArtifact,
  type GenerativeArtifactInspection,
} from '../../lib/generative-artifacts-client.ts';
import {
  attachIsolatedPanelBridge,
  buildIsolatedPanelInitMessage,
  buildIsolatedPanelInitPayload,
  buildIsolatedPanelStageActionMessage,
  buildIsolatedPanelThemeMessage,
  isValidReadOnlyStageAction,
  resolveSafeIsolatedPanelUrl,
  workbenchPanelCoordinator,
  type IsolatedPanelCoordinator,
  type IsolatedPanelReturnTarget,
  type IsolatedPanelStageAction,
  type IsolatedPanelStageReturnHandler,
  type RuntimeOrigin,
} from '../../lib/isolated-panel-coordinator.ts';
import {
  useSessionStageStore,
  type SessionStageStoreApi,
} from '../../lib/session-stage-store.ts';
import { ensureWorkspacePhytoryInitialized } from '../../lib/phytory-init-gate.ts';
import {
  normalizeWorkbenchTheme,
  type WorkbenchLocale,
  type WorkbenchTheme,
} from '../../lib/settings.ts';
import { useWorkbench } from '../../store.ts';
import {
  StageActionOverflowMenu,
  getStageActionLabels,
  getStageOverflowItemRole,
} from '../StageActionOverflowMenu.tsx';

const ISOLATED_PANEL_BOOT_TIMEOUT_MS = 12_000;

interface IsolatedDomainPanelProps {
  panelId: string;
  title: string;
  url: string;
  payload?: unknown;
  stageAction?: IsolatedPanelStageAction | null;
  onStageReturn?: IsolatedPanelStageReturnHandler;
  compact?: boolean;
  presentationMode?: boolean;
  bootTimeoutMs?: number;
}

/**
 * Internal sandboxed opaque-origin iframe engine (`sandbox="allow-scripts"`, no `allow-same-origin`).
 * Owned privately by `GenerativeArtifactSurface`; keeps JSX tag name `IsolatedDomainPanel` so the
 * workbench ESLint memoized-`payload` rule (`workbench/eslint.config.mjs`) actively guards the bridge.
 */
function IsolatedDomainPanel({
  panelId,
  title,
  url,
  payload,
  stageAction = null,
  onStageReturn,
  compact = false,
  presentationMode = false,
  bootTimeoutMs = ISOLATED_PANEL_BOOT_TIMEOUT_MS,
}: IsolatedDomainPanelProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const lastForwardedActionIdRef = useRef<string | null>(null);
  const pinnedOpaqueOriginRef = useRef<RuntimeOrigin | null>(null);
  const panelIdRef = useRef(panelId);
  const onStageReturnRef = useRef(onStageReturn);
  const [ready, setReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState<'timeout' | 'error' | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const locale = useWorkbench((state) => state.locale);
  const isEn = locale === 'en';
  const theme = useWorkbench((state) => state.theme);
  const projectId = useWorkbench((state) => state.projectId);
  const themeRef = useRef<WorkbenchTheme>(theme);
  const lastSentThemeRef = useRef<WorkbenchTheme | null>(null);

  useEffect(() => {
    panelIdRef.current = panelId;
    onStageReturnRef.current = onStageReturn;
    themeRef.current = theme;
  }, [panelId, onStageReturn, theme]);

  const safePanel = useMemo(
    () => resolveSafeIsolatedPanelUrl(url),
    [url],
  );

  const parsedConfinedUrl = useMemo(() => {
    const pathname = safePanel.src ? extractRawUrlPathname(safePanel.src) : null;
    if (!pathname) return null;
    const parsed = parseConfinedAssetPathname(pathname);
    return parsed.ok ? parsed : null;
  }, [safePanel.src]);

  const payloadRec = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  const resolvedAssetScopeId = useMemo(() => {
    if (parsedConfinedUrl && parsedConfinedUrl.workspaceId !== '__runtime__') {
      return parsedConfinedUrl.workspaceId;
    }
    const rawScope = typeof payloadRec?.scopeId === 'string' && payloadRec.scopeId.trim()
      ? payloadRec.scopeId.trim()
      : (typeof payloadRec?.workspaceId === 'string' && payloadRec.workspaceId.trim()
          ? payloadRec.workspaceId.trim()
          : null);
    return rawScope;
  }, [parsedConfinedUrl, payloadRec]);

  const resolvedArtifactId = useMemo(() => {
    if (parsedConfinedUrl && parsedConfinedUrl.kind === 'workspace-artifact') {
      return parsedConfinedUrl.artifactId;
    }
    return typeof payloadRec?.artifactId === 'string' && payloadRec.artifactId.trim()
      ? payloadRec.artifactId.trim()
      : null;
  }, [parsedConfinedUrl, payloadRec]);

  const assetScopeIdRef = useRef<string | null>(resolvedAssetScopeId);
  const artifactIdRef = useRef<string | null>(resolvedArtifactId);

  useEffect(() => {
    assetScopeIdRef.current = resolvedAssetScopeId;
    artifactIdRef.current = resolvedArtifactId;
  }, [resolvedAssetScopeId, resolvedArtifactId]);

  const sendInit = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !safePanel.origin) return;
    const currentTheme = normalizeWorkbenchTheme(themeRef.current);
    lastSentThemeRef.current = currentTheme;
    // With sandbox="allow-scripts" (no allow-same-origin), child origin is opaque ('null');
    // targetOrigin '*' is restricted strictly to the validated child WindowProxy ref.
    win.postMessage(
      buildIsolatedPanelInitMessage({
        panelId,
        locale,
        theme: currentTheme,
        projectId,
        payload,
        includeThemeTokens: true,
      }),
      '*',
    );
  }, [panelId, safePanel.origin, locale, projectId, payload]);

  const sendInitRef = useRef(sendInit);
  const lastSentInitRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    sendInitRef.current = sendInit;
    if (ready && lastSentInitRef.current !== sendInit) {
      lastSentInitRef.current = sendInit;
      sendInit();
    }
  }, [ready, sendInit]);

  const forwardStageAction = useCallback((action: IsolatedPanelStageAction | null | undefined) => {
    const message = buildIsolatedPanelStageActionMessage(panelId, action);
    if (!message || !action) return;
    if (lastForwardedActionIdRef.current === action.id) return;
    const win = iframeRef.current?.contentWindow;
    if (!win || !safePanel.origin) return;
    lastForwardedActionIdRef.current = action.id;
    win.postMessage(message, '*');
  }, [panelId, safePanel.origin]);

  useEffect(() => {
    setReady(false);
    setLoadFailed(null);
    lastForwardedActionIdRef.current = null;
    pinnedOpaqueOriginRef.current = null;
    lastSentInitRef.current = null;
    lastSentThemeRef.current = null;
    if (typeof window === 'undefined' || !safePanel.src || !safePanel.origin) return undefined;
    return attachIsolatedPanelBridge(window, {
      expectedOrigin: safePanel.origin,
      getIframeWindow: () => iframeRef.current?.contentWindow ?? null,
      panelIdRef,
      assetScopeIdRef,
      artifactIdRef,
      pinnedOpaqueOriginRef,
      onReady: () => {
        setReady(true);
        setLoadFailed(null);
        const latestInit = sendInitRef.current;
        lastSentInitRef.current = latestInit;
        latestInit();
      },
      onNavigateRoute: (route) => {
        useWorkbench.getState().setRoute(route);
      },
      onFocusNode: (nodeId) => {
        useWorkbench.getState().setRoute('canvas');
        useWorkbench.getState().focusNode(nodeId);
      },
      onStageReturnRef,
    });
  }, [safePanel.src, safePanel.origin, reloadNonce]);

  useEffect(() => {
    if (typeof window === 'undefined' || !safePanel.src || ready || loadFailed) return undefined;
    const effectiveTimeoutMs = typeof bootTimeoutMs === 'number' && Number.isFinite(bootTimeoutMs) && bootTimeoutMs > 0
      ? bootTimeoutMs
      : ISOLATED_PANEL_BOOT_TIMEOUT_MS;
    const timer = window.setTimeout(() => {
      setLoadFailed('timeout');
    }, effectiveTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [safePanel.src, ready, loadFailed, reloadNonce, bootTimeoutMs]);

  const handleReload = useCallback(() => {
    setReady(false);
    setLoadFailed(null);
    setReloadNonce((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const nextTheme = normalizeWorkbenchTheme(theme);
    if (lastSentThemeRef.current === nextTheme) return;
    const win = iframeRef.current?.contentWindow;
    if (!win || !safePanel.origin) return;
    lastSentThemeRef.current = nextTheme;
    win.postMessage(
      buildIsolatedPanelThemeMessage(panelId, nextTheme, { includeThemeTokens: true }),
      '*',
    );
  }, [ready, theme, panelId, safePanel.origin]);

  useEffect(() => {
    if (!ready || !stageAction) return;
    forwardStageAction(stageAction);
  }, [ready, stageAction, forwardStageAction]);

  if (!safePanel.src) {
    return (
      <section className="wb-isolated-domain-panel" data-isolated-domain-panel={panelId} aria-label={title}>
        <div className="wb-index-warning" role="alert" data-isolated-panel-invalid-url={panelId}>
          {isEn ? 'Invalid or cross-origin isolated panel URL' : '无效或非同源的隔离面板地址'}
        </div>
      </section>
    );
  }

  const minHeight = compact ? '260px' : presentationMode ? '360px' : '640px';
  const hasReturnBridge = Boolean(onStageReturn);
  const payloadRecord = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  const hasAssetBases = Boolean(payloadRecord && payloadRecord.assetBases && typeof payloadRecord.assetBases === 'object');
  const payloadWorkspaceId = typeof payloadRecord?.workspaceId === 'string' && payloadRecord.workspaceId.trim()
    ? payloadRecord.workspaceId.trim()
    : undefined;

  return (
    <section
      className={`wb-isolated-domain-panel${compact ? ' is-compact' : ''}${presentationMode ? ' is-stage-presenting' : ''}`}
      data-isolated-domain-panel={panelId}
      data-isolated-panel-ready={ready ? 'true' : 'false'}
      data-isolated-panel-theme={theme}
      data-isolated-theme-tokens="archival-light,precision-dark,command-dark"
      data-isolated-has-asset-bases={hasAssetBases ? 'true' : 'false'}
      data-isolated-workspace-id={payloadWorkspaceId}
      data-isolated-stage-action={isValidReadOnlyStageAction(stageAction) ? stageAction.action : ''}
      data-isolated-return-bridge={hasReturnBridge ? 'stage-select,stage-cite,stage-send-canvas,stage-presentation,stage-export-image' : undefined}
      aria-label={title}
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', minHeight }}
    >
      <iframe
        key={`${safePanel.src}::${reloadNonce}`}
        ref={iframeRef}
        src={safePanel.src}
        title={title}
        sandbox="allow-scripts"
        onLoad={() => sendInit()}
        onError={() => {
          if (!ready) setLoadFailed('error');
        }}
        style={{ border: 'none', width: '100%', flex: 1, minHeight }}
      />
      {!ready && !loadFailed ? (
        <div
          className="wb-isolated-panel-loading"
          role="status"
          aria-live="polite"
          data-isolated-panel-loading={panelId}
        >
          <div className="wb-isolated-panel-loading-bar" aria-hidden="true">
            <span className="wb-isolated-panel-loading-bar-fill" />
          </div>
          <span className="wb-isolated-panel-loading-label">
            {isEn ? 'Loading isolated panel…' : '正在加载隔离面板…'}
          </span>
        </div>
      ) : null}
      {!ready && loadFailed ? (
        <div
          className="wb-isolated-panel-error"
          role="alert"
          data-isolated-panel-error={panelId}
          data-isolated-panel-error-reason={loadFailed}
        >
          <div className="wb-report-degraded-well wb-isolated-panel-error-card">
            <div className="wb-report-degraded-title">
              <span>
                {loadFailed === 'timeout'
                  ? (isEn ? 'Isolated panel timed out' : '隔离面板加载超时')
                  : (isEn ? 'Isolated panel failed to load' : '隔离面板加载失败')}
              </span>
            </div>
            <p className="wb-report-degraded-reason">
              {loadFailed === 'timeout'
                ? (isEn
                  ? 'The isolated panel did not finish initializing within the time limit. Other workspace views remain unaffected.'
                  : '隔离面板未在限定时间内完成初始化响应（画布与会话视图不受影响）。')
                : (isEn
                  ? 'The isolated panel failed to load. Verify that the workspace artifact assets are available and try reloading.'
                  : '隔离面板未能成功加载，请确认工作区产物资源可用后尝试重新加载。')}
            </p>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-isolated-panel-reload={panelId}
              onClick={handleReload}
            >
              {isEn ? 'Reload panel' : '重新加载'}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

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
  onPrefillFollowup?: IsolatedPanelReturnTarget['onPrefillFollowup'];
  onCite?: IsolatedPanelReturnTarget['onCite'];
  onPinToStage?: () => void;
  onSendToCanvas?: () => void;
  onViewInCanvas?: (nodeId: string) => void;
  onTogglePresentation?: () => void;
  onFocusExpand?: () => void;
  onCiteInChat?: () => void;
  citedInChat?: boolean;
  onOpenDetails?: () => void;
  onOpenFullscreen?: (triggerEl?: HTMLElement) => void;
  onSendToExplorationStage?: () => void;
  onDetachToComposedNode?: () => void;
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
  onCite,
  onPinToStage,
  onSendToCanvas,
  onViewInCanvas,
  onTogglePresentation,
  onFocusExpand,
  onCiteInChat,
  citedInChat = false,
  onOpenDetails,
  onOpenFullscreen,
  onSendToExplorationStage,
  onDetachToComposedNode,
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
  const effectiveSaveWorkspaceId = workspaceId && !isSessionArtifactScopeId(workspaceId)
    ? workspaceId
    : (!isSessionSandbox ? resolvedScopeId : null);
  const savedViewMeta = activeStageStore((s) => {
    if (!effectiveSaveWorkspaceId) return null;
    // Subscribe to workspace slice so saved state updates reactively after saveStageViewToWorkspace
    void s.byWorkspace;
    return s.getStageViewVersionMeta(effectiveSaveWorkspaceId, effectiveViewId);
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
        onCite,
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
      onCite,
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
  const canSaveToWorkspaceViews = !readOnly && busyAction === null && !isSavingView && Boolean(effectiveSaveWorkspaceId);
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
    if (!canSaveToWorkspaceViews || !effectiveSaveWorkspaceId) return;
    setBusyAction('save');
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
          ...(isSessionSandbox ? { sourceScopeId: resolvedScopeId } : {}),
        },
      );
      if (res.ok) {
        const relPath = res.relativePath ?? `.phytory/views/${res.viewId ?? effectiveViewId}.json`;
        useWorkbench.getState().notify(
          'success',
          isEn
            ? `Saved view to ${relPath}`
            : `已保存为工作区视图（${relPath}）`,
        );
      } else {
        useWorkbench.getState().notify(
          'error',
          res.error || (isEn ? 'Could not save artifact view.' : '无法保存工作区视图。'),
        );
      }
    } finally {
      setBusyAction(null);
    }
  }, [
    canSaveToWorkspaceViews,
    effectiveSaveWorkspaceId,
    isSessionSandbox,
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
  const actionLabels = getStageActionLabels(locale);
  const overflowItemRole = getStageOverflowItemRole();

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
            {onCiteInChat ? (
              <button
                type="button"
                className={`wb-gen-mini-btn${citedInChat ? ' is-active' : ''}`}
                data-stage-primary-action="cite"
                data-artifact-cite-chat={artifactId}
                aria-pressed={citedInChat}
                onClick={(event) => {
                  event.stopPropagation();
                  onCiteInChat();
                }}
              >
                {actionLabels.cite({ cited: citedInChat })}
              </button>
            ) : null}

            {onFocusExpand ? (
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-stage-primary-action="focus"
                data-artifact-focus-expand={artifactId}
                onClick={(event) => {
                  event.stopPropagation();
                  onFocusExpand();
                }}
              >
                {actionLabels.focus}
              </button>
            ) : null}

            {chromeMode === 'full' && !presentationMode && onOpenFullscreen ? (
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-artifact-drawer-fullscreen={artifactId}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenFullscreen(event.currentTarget);
                }}
              >
                {isEn ? 'Fullscreen' : '全屏'}
              </button>
            ) : null}

            {!readOnly && onSendToExplorationStage ? (
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-artifact-send-exploration-stage={artifactId}
                onClick={(event) => {
                  event.stopPropagation();
                  onSendToExplorationStage();
                }}
              >
                {isEn ? 'Send to Exploration Stage' : '发送到探索舞台'}
              </button>
            ) : null}

            {!readOnly && onDetachToComposedNode ? (
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-artifact-detach-composed={artifactId}
                onClick={(event) => {
                  event.stopPropagation();
                  onDetachToComposedNode();
                }}
              >
                {isEn ? 'Detach to Composed View Node' : '拆为组合视图节点'}
              </button>
            ) : null}

            <StageActionOverflowMenu
              menuKey={`artifact:${artifactId}`}
              locale={locale}
              triggerClassName="wb-gen-mini-btn wb-report-foot-more"
              triggerDataProps={{ 'data-artifact-more': artifactId }}
            >
              {onPinToStage ? (
                <button
                  type="button"
                  role={overflowItemRole}
                  className={`wb-stage-overflow-item${pinned ? ' is-active' : ''}`}
                  data-artifact-pin-stage={artifactId}
                  aria-pressed={pinned}
                  disabled={readOnly}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPinToStage();
                  }}
                >
                  {actionLabels.pin(pinned)}
                </button>
              ) : null}

              <button
                type="button"
                role={overflowItemRole}
                className={`wb-stage-overflow-item${savedViewMeta?.isSaved ? ' is-active' : ''}`}
                data-artifact-save-view={artifactId}
                disabled={!canSaveToWorkspaceViews}
                title={
                  !effectiveSaveWorkspaceId
                    ? (isEn ? 'Assign a workspace to persist views to .phytory/views/' : '先归属工作区后可保存至 .phytory/views/')
                    : (isEn ? 'Save to workspace .phytory/views/' : '保存为工作区视图（.phytory/views/）')
                }
                onClick={(event) => {
                  event.stopPropagation();
                  void handleSaveView();
                }}
              >
                {actionLabels.saveView({
                  saving: isSavingView,
                  isSaved: savedViewMeta?.isSaved === true,
                  hasSavedBefore: savedViewMeta?.hasSavedBefore === true,
                })}
              </button>

              {sentCanvasNodeId && onViewInCanvas ? (
                <button
                  type="button"
                  role={overflowItemRole}
                  className="wb-stage-overflow-item is-active"
                  data-artifact-view-canvas={artifactId}
                  onClick={(event) => {
                    event.stopPropagation();
                    onViewInCanvas(sentCanvasNodeId);
                  }}
                >
                  {actionLabels.sendToCanvas(true)}
                </button>
              ) : onSendToCanvas ? (
                <button
                  type="button"
                  role={overflowItemRole}
                  className="wb-stage-overflow-item"
                  data-artifact-send-canvas={artifactId}
                  disabled={readOnly}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSendToCanvas();
                  }}
                >
                  {actionLabels.sendToCanvas(false)}
                </button>
              ) : null}

              <button
                type="button"
                role={overflowItemRole}
                className="wb-stage-overflow-item"
                data-artifact-rollback={artifactId}
                disabled={!canRollback}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleRollback();
                }}
              >
                {actionLabels.rollback(busyAction === 'rollback')}
              </button>

              <button
                type="button"
                role={overflowItemRole}
                className={`wb-stage-overflow-item${showSource ? ' is-active' : ''}`}
                data-artifact-view-source={artifactId}
                aria-pressed={showSource}
                onClick={(event) => {
                  event.stopPropagation();
                  handleToggleSource();
                }}
              >
                {actionLabels.viewSource(showSource)}
              </button>

              {onTogglePresentation ? (
                <button
                  type="button"
                  role={overflowItemRole}
                  className={`wb-stage-overflow-item${presentationMode ? ' is-active' : ''}`}
                  data-artifact-presentation={artifactId}
                  aria-pressed={presentationMode}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTogglePresentation();
                  }}
                >
                  {actionLabels.presentation(presentationMode)}
                </button>
              ) : null}
            </StageActionOverflowMenu>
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
  onPrefillFollowup?: IsolatedPanelReturnTarget['onPrefillFollowup'];
  onCite?: IsolatedPanelReturnTarget['onCite'];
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
    if (!params.syntheticStageCard) return undefined;
    return coordinator.handlePanelReturn(
      {
        kind: 'stage',
        workspaceId: params.isSessionSandbox ? null : params.resolvedScopeId,
        card: params.syntheticStageCard,
        panelId: params.effectivePanelId,
        locale: params.locale,
        readOnly: params.readOnly,
        onPrefillFollowup: params.onPrefillFollowup,
        onCite: params.onCite,
      },
      rawMessage,
      transportRejection,
    );
  };
}
