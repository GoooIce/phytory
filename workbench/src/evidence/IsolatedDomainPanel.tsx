import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  extractRawUrlPathname,
  parseConfinedAssetPathname,
} from '../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  attachIsolatedPanelBridge,
  buildIsolatedPanelInitMessage,
  buildIsolatedPanelStageActionMessage,
  buildIsolatedPanelThemeMessage,
  isValidReadOnlyStageAction,
  resolveSafeIsolatedPanelUrl,
  type IsolatedPanelStageAction,
  type IsolatedPanelStageReturnHandler,
  type RuntimeOrigin,
} from '../lib/isolated-panel-coordinator.ts';
import { normalizeWorkbenchTheme, type WorkbenchTheme } from '../lib/settings.ts';
import { useWorkbench } from '../store.ts';

export const ISOLATED_PANEL_BOOT_TIMEOUT_MS = 12_000;

export interface IsolatedDomainPanelProps {
  panelId: string;
  title: string;
  url: string;
  payload?: unknown;
  /** Optional strictly read-only Stage Action forwarded over the typed postMessage whitelist (ADR-0016). */
  stageAction?: IsolatedPanelStageAction | null;
  /** Optional stage-return handler for ADR-0020 read-only return messages and transport rejections. */
  onStageReturn?: IsolatedPanelStageReturnHandler;
  /** Compact height variant for inline Workspace Report Stage mini-panels. */
  compact?: boolean;
  /** Full-viewport height adjustment when Presentation Mode is active (preserves iframe mount). */
  presentationMode?: boolean;
  /** Optional bounded boot timeout (ms) before showing a recoverable reload fallback. */
  bootTimeoutMs?: number;
}

/**
 * Thin sandboxed iframe view container (`sandbox="allow-scripts"`, no `allow-same-origin`).
 * All protocol dispatch, origin pinning, theme synchronization, stage action validation,
 * and PNG export acks live in `isolated-panel-coordinator.ts`.
 *
 * Strictly scopes `window` `message` listener attachment and `ready` / pinned-origin resets
 * to `[safePanel.src, safePanel.origin, reloadNonce]` with ref-stored callbacks and init payloads
 * so parent re-renders preserve host -> iframe forwarding (CODING_STANDARDS.md).
 */
export function IsolatedDomainPanel({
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
