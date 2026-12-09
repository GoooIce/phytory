import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BASE_STAGE_ACTIONS,
  PACK_STAGE_ACTION_NAME_RE,
  containsUnsafeHtmlOrScript,
  type IsolatedPanelReadOnlyReturnEvent,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type {
  HandleIsolatedPanelReturnResult,
  IsolatedPanelReturnRejectedInfo,
} from '../lib/session-stage/types.ts';
import { useWorkbench } from '../store.ts';
import {
  buildIsolatedPanelExportImageResultMessage,
  exportIsolatedPanelPngDataUrl,
  type IsolatedPanelExportImageResultMessage,
  type IsolatedPanelImageExportResult,
} from '../lib/isolated-panel-export.ts';
import { normalizeWorkbenchTheme, type WorkbenchTheme } from '../lib/settings.ts';
import { isWorkbenchRoute, type WorkbenchRoute } from '../lib/ui-slice.ts';

export type IsolatedPanelStageSelectEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-select' }
>;
export type IsolatedPanelStageCiteEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-cite' }
>;
export type IsolatedPanelStageSendCanvasEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-send-canvas' }
>;
export type IsolatedPanelStagePresentationEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-presentation' }
>;
export type IsolatedPanelStageExportImageEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-export-image' }
>;
export {
  buildIsolatedPanelExportImageResultMessage,
  exportIsolatedPanelPngDataUrl,
  type IsolatedPanelExportImageResultMessage,
  type IsolatedPanelImageExportResult,
};
export type { IsolatedPanelReturnRejectedInfo };

export interface IsolatedPanelStageAction {
  id: string;
  action: string;
  params?: Record<string, unknown>;
}

/**
 * Single stage-return sink wired by the Workspace Report Stage.
 * Receives raw iframe postMessage payloads (for protocol validation + store orchestration)
 * or a host-generated `transportRejection` when origin/envelope checks fail closed.
 */
export type IsolatedPanelStageReturnHandler = (
  rawMessage: unknown,
  transportRejection?: IsolatedPanelReturnRejectedInfo,
) => Pick<HandleIsolatedPanelReturnResult, 'handled'> & {
  event?: IsolatedPanelReadOnlyReturnEvent;
  exportResult?: IsolatedPanelImageExportResult;
  error?: string;
} | void;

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

interface RuntimeOrigin {
  readonly opaque: boolean;
  isSameOrigin(other: RuntimeOrigin): boolean;
}

interface RuntimeOriginCtor {
  new (): RuntimeOrigin;
  from(value: unknown): RuntimeOrigin;
}

function getRuntimeOriginCtor(): RuntimeOriginCtor | null {
  const ctor = (globalThis as Record<string, unknown>).Origin;
  if (typeof ctor === 'function' && typeof (ctor as unknown as RuntimeOriginCtor).from === 'function') {
    return ctor as RuntimeOriginCtor;
  }
  return null;
}

export interface IsolatedPanelMessageEventLike {
  source: MessageEventSource | null;
  origin: string;
  data: unknown;
}

export interface IsolatedPanelMessageContext {
  panelId: string;
  iframeWindow: Window | null;
  expectedOrigin: string;
  pinnedOpaqueOriginRef?: { current: RuntimeOrigin | null };
  onReady: () => void;
  onNavigateRoute: (route: WorkbenchRoute) => void;
  onFocusNode: (nodeId: string) => void;
  onStageReturn?: IsolatedPanelStageReturnHandler;
}

export type IsolatedPanelDispatchResult =
  | { handled: true; event: IsolatedPanelReadOnlyReturnEvent | { type: 'phytory:panel-ready' | 'phytory:navigate-route' | 'phytory:focus-node' } }
  | { handled: false; ignored: true; rejected?: false; reason: string }
  | { handled: false; ignored?: false; rejected: true; error: string };

const ALLOWED_BASE_STAGE_ACTION_SET = new Set<string>(BASE_STAGE_ACTIONS);
const HOST_SHELL_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  'phytory:panel-ready': new Set(['type', 'panelId', 'readOnly']),
  'phytory:navigate-route': new Set(['type', 'route', 'panelId', 'readOnly']),
  'phytory:focus-node': new Set(['type', 'nodeId', 'panelId', 'readOnly']),
};
const SUSPICIOUS_WRITE_FLAG_KEYS = new Set<string>([
  'writesTruth',
  'writesLedger',
  'mutatesWorkspace',
  'autoSend',
  'autoSubmit',
  'submit',
]);
const FORBIDDEN_PROTO_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function hasSuspiciousProtocolFlagsOrProto(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasSuspiciousProtocolFlagsOrProto(item, depth + 1));
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
    if (SUSPICIOUS_WRITE_FLAG_KEYS.has(key) && rec[key] !== undefined) return true;
    if (hasSuspiciousProtocolFlagsOrProto(rec[key], depth + 1)) return true;
  }
  return false;
}

function isIgnorableNonProtocolBroadcast(rawData: unknown): boolean {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return false;
  const proto = Object.getPrototypeOf(rawData);
  if (proto !== Object.prototype && proto !== null) return false;
  const msg = rawData as Record<string, unknown>;
  const type = typeof msg.type === 'string' ? msg.type.trim() : '';
  if (!type) return false;
  if (type.toLowerCase().startsWith('phytory:')) return false;
  if (hasSuspiciousProtocolFlagsOrProto(msg)) return false;
  return true;
}

function isSafeHostShellMessage(msg: Record<string, unknown>, type: string): boolean {
  const allowedKeys = HOST_SHELL_ALLOWED_KEYS[type];
  if (!allowedKeys) return false;
  if (msg.readOnly !== undefined && msg.readOnly !== true) return false;
  for (const key of Object.keys(msg)) {
    if (!allowedKeys.has(key)) return false;
  }
  return !containsUnsafeHtmlOrScript(msg);
}

function isValidReadOnlyStageAction(
  candidate: IsolatedPanelStageAction | null | undefined,
): candidate is IsolatedPanelStageAction {
  if (!candidate || typeof candidate !== 'object') return false;
  const action = typeof candidate.action === 'string' ? candidate.action.trim() : '';
  if (!action) return false;
  if (!ALLOWED_BASE_STAGE_ACTION_SET.has(action) && !PACK_STAGE_ACTION_NAME_RE.test(action)) {
    return false;
  }
  const params = candidate.params ?? {};
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return false;
  if (containsUnsafeHtmlOrScript(params)) return false;
  return true;
}

function isAllowedSandboxedPanelOrigin(
  event: IsolatedPanelMessageEventLike,
  expectedOrigin: string,
  pinnedOpaqueOriginRef?: { current: RuntimeOrigin | null },
): boolean {
  const OriginCtor = getRuntimeOriginCtor();
  // With `sandbox="allow-scripts"` (no `allow-same-origin`), child origin serializes to opaque `"null"`.
  // This branch is only reached AFTER verifying `event.source === iframeWindow`.
  if (event.origin === 'null') {
    if (OriginCtor && pinnedOpaqueOriginRef) {
      try {
        const senderOrigin = OriginCtor.from(event);
        if (senderOrigin.opaque) {
          if (!pinnedOpaqueOriginRef.current) {
            pinnedOpaqueOriginRef.current = senderOrigin;
          }
          return senderOrigin.isSameOrigin(pinnedOpaqueOriginRef.current);
        }
      } catch {
        // Synthetic MessageEvent in unit tests lacks an internal browser origin;
        // strict `event.source === iframeWindow` verification already anchors this iframe.
      }
    }
    return true;
  }

  if (!expectedOrigin || expectedOrigin === 'null') return false;

  if (OriginCtor) {
    try {
      const trusted = OriginCtor.from(expectedOrigin);
      let sender: RuntimeOrigin;
      try {
        sender = OriginCtor.from(event);
      } catch {
        sender = OriginCtor.from(event.origin);
      }
      return !sender.opaque && sender.isSameOrigin(trusted);
    } catch {
      return false;
    }
  }

  try {
    const candidateUrl = new URL(event.origin);
    const expectedUrl = new URL(expectedOrigin);
    if (expectedUrl.protocol === 'phytory-app:') {
      return candidateUrl.protocol === expectedUrl.protocol && candidateUrl.host === expectedUrl.host;
    }
    return candidateUrl.origin !== 'null' && candidateUrl.origin === expectedUrl.origin;
  } catch {
    return false;
  }
}

/**
 * Fail-closed sandboxed iframe postMessage adapter for `IsolatedDomainPanel` (ADR-0016 / ADR-0020).
 * Enforces `event.source === iframeWindow` and opaque-or-same-origin pinning, handles host-shell
 * lifecycle messages (`panel-ready`, `navigate-route`, `focus-node`), and delegates all stage-return
 * protocol validation + store orchestration to `onStageReturn`.
 */
export function dispatchIsolatedPanelMessage(
  event: IsolatedPanelMessageEventLike,
  context: IsolatedPanelMessageContext,
): IsolatedPanelDispatchResult {
  if (!context.iframeWindow || event.source !== context.iframeWindow) {
    return { handled: false, ignored: true, reason: 'source-mismatch' };
  }

  const rawData = event.data;
  const rawType = rawData && typeof rawData === 'object' && typeof (rawData as Record<string, unknown>).type === 'string'
    ? String((rawData as Record<string, unknown>).type).trim()
    : 'unknown';

  if (!isAllowedSandboxedPanelOrigin(event, context.expectedOrigin, context.pinnedOpaqueOriginRef)) {
    const error = `Blocked isolated panel message from unauthorized origin "${String(event.origin)}"`;
    context.onStageReturn?.(rawData, { panelId: context.panelId, type: rawType, error });
    return { handled: false, rejected: true, error };
  }

  // Silently ignore third-party browser/extension broadcasts (non-phytory:* messages without
  // hostile write/autoSend flags or prototype pollution keys) after source & origin validation.
  if (isIgnorableNonProtocolBroadcast(rawData)) {
    return { handled: false, ignored: true, reason: 'non-protocol-message' };
  }

  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    const msg = rawData as Record<string, unknown>;
    const type = typeof msg.type === 'string' ? msg.type.trim() : '';

    if (isSafeHostShellMessage(msg, type)) {
      if (type === 'phytory:panel-ready') {
        context.onReady();
        return { handled: true, event: { type: 'phytory:panel-ready' } };
      }
      if (type === 'phytory:navigate-route' && isWorkbenchRoute(msg.route)) {
        context.onNavigateRoute(msg.route);
        return { handled: true, event: { type: 'phytory:navigate-route' } };
      }
      if (type === 'phytory:focus-node' && typeof msg.nodeId === 'string' && msg.nodeId.trim()) {
        context.onFocusNode(msg.nodeId.trim());
        return { handled: true, event: { type: 'phytory:focus-node' } };
      }
    }
  }

  if (!context.onStageReturn) {
    const error = `Stage return channel is unavailable for isolated panel "${context.panelId}" (${rawType})`;
    return { handled: false, rejected: true, error };
  }

  const outcome = context.onStageReturn(rawData);
  if (outcome && outcome.handled && outcome.event) {
    if (outcome.event.type === 'phytory:stage-export-image' && typeof context.iframeWindow.postMessage === 'function') {
      const exportResult = outcome.exportResult ?? { ok: true, filename: outcome.event.filename };
      context.iframeWindow.postMessage(
        buildIsolatedPanelExportImageResultMessage(outcome.event.panelId, exportResult),
        '*',
      );
    }
    return { handled: true, event: outcome.event };
  }
  const rejectionError = outcome && !outcome.handled && outcome.error
    ? outcome.error
    : `Isolated panel return message "${rawType}" was rejected`;
  if (rawType === 'phytory:stage-export-image' && typeof context.iframeWindow.postMessage === 'function') {
    const rawRec = rawData && typeof rawData === 'object' ? (rawData as Record<string, unknown>) : null;
    const rawFilename = typeof rawRec?.filename === 'string' ? rawRec.filename.slice(0, 128) : '';
    context.iframeWindow.postMessage(
      buildIsolatedPanelExportImageResultMessage(context.panelId, {
        ok: false,
        filename: rawFilename,
        error: rejectionError,
      }),
      '*',
    );
  }
  return {
    handled: false,
    rejected: true,
    error: rejectionError,
  };
}

export interface IsolatedPanelBridgeWindow {
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

export interface IsolatedPanelBridgeOptions {
  expectedOrigin: string;
  getIframeWindow: () => Window | null;
  panelIdRef: { current: string };
  pinnedOpaqueOriginRef: { current: RuntimeOrigin | null };
  onReady: () => void;
  onNavigateRoute: (route: WorkbenchRoute) => void;
  onFocusNode: (nodeId: string) => void;
  onStageReturnRef: { current?: IsolatedPanelStageReturnHandler };
}

/**
 * Attach a single window `message` bridge anchored to an iframe origin.
 * Reads changing `panelId` and `onStageReturn` from refs so parent re-renders
 * never tear down the listener, reset `ready`, or drop `pinnedOpaqueOriginRef`.
 */
export function attachIsolatedPanelBridge(
  hostWindow: IsolatedPanelBridgeWindow,
  options: IsolatedPanelBridgeOptions,
): () => void {
  const onMessage = (event: MessageEvent<unknown>) => {
    dispatchIsolatedPanelMessage(event, {
      panelId: options.panelIdRef.current,
      iframeWindow: options.getIframeWindow(),
      expectedOrigin: options.expectedOrigin,
      pinnedOpaqueOriginRef: options.pinnedOpaqueOriginRef,
      onReady: options.onReady,
      onNavigateRoute: options.onNavigateRoute,
      onFocusNode: options.onFocusNode,
      onStageReturn: options.onStageReturnRef.current,
    });
  };
  hostWindow.addEventListener('message', onMessage);
  return () => hostWindow.removeEventListener('message', onMessage);
}

export interface IsolatedPanelThemeChangedMessage {
  type: 'phytory:theme-changed';
  panelId: string;
  theme: WorkbenchTheme;
  readOnly: true;
}

export function buildIsolatedPanelThemeMessage(
  panelId: string,
  theme: WorkbenchTheme,
): IsolatedPanelThemeChangedMessage {
  return {
    type: 'phytory:theme-changed',
    panelId,
    theme: normalizeWorkbenchTheme(theme),
    readOnly: true,
  };
}

/**
 * ADR 0041 / ADR-0016 / ADR-0020 isolated domain panel container: mounts a domain-pack static page
 * inside a sandboxed iframe (`sandbox="allow-scripts"`, no `allow-same-origin`) and communicates
 * strictly over a narrow typed postMessage whitelist without sharing React/Zustand internals or credentials.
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

  const safePanel = useMemo(() => {
    const trimmed = typeof url === 'string' ? url.trim() : '';
    if (!trimmed) return { src: null as string | null, origin: '' };
    if (typeof window === 'undefined') {
      return /^\/(?!\/)/.test(trimmed) ? { src: trimmed, origin: '' } : { src: null, origin: '' };
    }
    try {
      const parsed = new URL(trimmed, window.location.origin);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'phytory-app:') && parsed.origin === window.location.origin) {
        return { src: parsed.href, origin: parsed.origin };
      }
    } catch { /* reject malformed or dangerous schemes */ }
    return { src: null, origin: '' };
  }, [url]);

  const sendInit = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !safePanel.origin) return;
    const currentTheme = normalizeWorkbenchTheme(themeRef.current);
    lastSentThemeRef.current = currentTheme;
    // With sandbox="allow-scripts" (no allow-same-origin), child origin is opaque ('null');
    // targetOrigin '*' is restricted strictly to the validated child WindowProxy ref.
    win.postMessage(
      {
        type: 'phytory:panel-init',
        panelId,
        locale,
        theme: currentTheme,
        projectId,
        payload: payload ?? null,
      },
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
    if (!isValidReadOnlyStageAction(action)) return;
    if (lastForwardedActionIdRef.current === action.id) return;
    const win = iframeRef.current?.contentWindow;
    if (!win || !safePanel.origin) return;
    lastForwardedActionIdRef.current = action.id;
    win.postMessage(
      {
        type: 'phytory:stage-action',
        panelId,
        action: action.action.trim(),
        params: action.params ?? {},
        readOnly: true,
      },
      '*',
    );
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
    win.postMessage(buildIsolatedPanelThemeMessage(panelId, nextTheme), '*');
  }, [ready, theme, panelId, safePanel.origin]);

  useEffect(() => {
    if (!ready || !stageAction) return;
    forwardStageAction(stageAction);
  }, [ready, stageAction, forwardStageAction]);

  if (!safePanel.src) {
    return (
      <section className="wb-isolated-domain-panel" data-isolated-domain-panel={panelId} aria-label={title}>
        <div className="wb-index-warning" role="alert" data-isolated-panel-invalid-url={panelId}>
          {isEn ? 'Invalid or cross-origin domain extension panel URL' : '无效或非同源的领域扩展面板地址'}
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
            {isEn ? 'Loading domain panel…' : '正在加载领域面板…'}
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
                  ? (isEn ? 'Domain panel timed out' : '领域面板加载超时')
                  : (isEn ? 'Domain panel failed to load' : '领域面板加载失败')}
              </span>
            </div>
            <p className="wb-report-degraded-reason">
              {loadFailed === 'timeout'
                ? (isEn
                  ? 'The isolated panel did not finish initializing within the time limit. Other workspace views remain unaffected.'
                  : '隔离领域面板未在限定时间内完成初始化响应（画布与会话视图不受影响）。')
                : (isEn
                  ? 'The isolated panel failed to load. Verify that the domain pack assets are available and try reloading.'
                  : '隔离领域面板未能成功加载，请确认领域包资源可用后尝试重新加载。')}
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
