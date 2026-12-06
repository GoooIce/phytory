import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BASE_STAGE_ACTIONS,
  PACK_STAGE_ACTION_NAME_RE,
  containsUnsafeHtmlOrScript,
  validateIsolatedPanelReturnMessage,
  type IsolatedPanelReadOnlyReturnEvent,
  type ReportFilterDef,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { useWorkbench } from '../store.ts';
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

export interface IsolatedPanelReturnRejectedInfo {
  panelId: string;
  type: string;
  error: string;
}

export interface IsolatedPanelStageAction {
  id: string;
  action: string;
  params?: Record<string, unknown>;
}

export interface IsolatedDomainPanelProps {
  panelId: string;
  title: string;
  url: string;
  payload?: unknown;
  /** Optional strictly read-only Stage Action forwarded over the typed postMessage whitelist (ADR-0016). */
  stageAction?: IsolatedPanelStageAction | null;
  /** Active workspace shared filter definitions for fail-closed `phytory:stage-select` validation (ADR-0020). */
  sharedFilterDefs?: readonly ReportFilterDef[];
  /** Validated `phytory:stage-select` callback (updates shared filters / focused entity). */
  onStageSelect?: (event: IsolatedPanelStageSelectEvent) => void;
  /** Validated `phytory:stage-cite` callback (attaches citation chip + optional draft-only prefill, never auto-submits). */
  onStageCite?: (event: IsolatedPanelStageCiteEvent) => void;
  /** Validated `phytory:stage-send-canvas` callback (submits controlled read-only blocks to canvas). */
  onStageSendCanvas?: (event: IsolatedPanelStageSendCanvasEvent) => void;
  /** Fail-closed rejection observer (for non-blocking stage notice; never executes rejected payloads). */
  onReturnRejected?: (info: IsolatedPanelReturnRejectedInfo) => void;
  /** Compact height variant for inline Workspace Report Stage mini-panels. */
  compact?: boolean;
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
  sharedFilterDefs?: readonly ReportFilterDef[];
  pinnedOpaqueOriginRef?: { current: RuntimeOrigin | null };
  onReady: () => void;
  onNavigateRoute: (route: WorkbenchRoute) => void;
  onFocusNode: (nodeId: string) => void;
  onStageSelect?: (event: IsolatedPanelStageSelectEvent) => void;
  onStageCite?: (event: IsolatedPanelStageCiteEvent) => void;
  onStageSendCanvas?: (event: IsolatedPanelStageSendCanvasEvent) => void;
  onReturnRejected?: (info: IsolatedPanelReturnRejectedInfo) => void;
}

export type IsolatedPanelDispatchResult =
  | { handled: true; event: IsolatedPanelReadOnlyReturnEvent | { type: 'phytory:panel-ready' | 'phytory:navigate-route' | 'phytory:focus-node' } }
  | { handled: false; ignored: true; rejected?: false; reason: string }
  | { handled: false; ignored?: false; rejected: true; error: string };

const ALLOWED_BASE_STAGE_ACTION_SET = new Set<string>(BASE_STAGE_ACTIONS);
const EMPTY_SHARED_FILTER_DEFS: readonly ReportFilterDef[] = Object.freeze([]);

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

function hasForbiddenMutationFlags(rec: Record<string, unknown>): boolean {
  return (
    rec.readOnly === false
    || rec.read_only === false
    || rec.writesTruth === true
    || rec.writesLedger === true
    || rec.mutatesWorkspace === true
    || rec.autoSend === true
    || rec.autoSubmit === true
    || rec.submit === true
  );
}

/**
 * Fail-closed postMessage dispatcher for `IsolatedDomainPanel` (ADR-0016 / ADR-0020).
 * Enforces `event.source === iframeWindow`, opaque-or-same-origin verification, and protocol
 * `validateIsolatedPanelReturnMessage` for the 3-event read-only return whitelist.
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
    context.onReturnRejected?.({ panelId: context.panelId, type: rawType, error });
    return { handled: false, rejected: true, error };
  }

  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    const error = 'Isolated panel message must be a plain object';
    context.onReturnRejected?.({ panelId: context.panelId, type: rawType, error });
    return { handled: false, rejected: true, error };
  }

  const msg = rawData as Record<string, unknown>;
  const type = typeof msg.type === 'string' ? msg.type.trim() : '';

  if (
    (type === 'phytory:panel-ready' || type === 'phytory:navigate-route' || type === 'phytory:focus-node')
    && !hasForbiddenMutationFlags(msg)
    && !containsUnsafeHtmlOrScript(msg)
  ) {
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

  // All ADR-0020 return events (and any unknown/mutating/send-prompt events) MUST pass fail-closed protocol validation.
  // Always pass `sharedFilterDefs` (including `[]`) so undeclared `sharedFilters` keys fail closed instead of leaking.
  const checked = validateIsolatedPanelReturnMessage(rawData, {
    expectedPanelId: context.panelId,
    sharedFilterDefs: context.sharedFilterDefs ?? EMPTY_SHARED_FILTER_DEFS,
  });

  if (!checked.ok) {
    context.onReturnRejected?.({
      panelId: context.panelId,
      type: type || 'unknown',
      error: checked.error,
    });
    return { handled: false, rejected: true, error: checked.error };
  }

  const verified = checked.event;
  if (verified.type === 'phytory:stage-select') {
    context.onStageSelect?.(verified);
  } else if (verified.type === 'phytory:stage-cite') {
    context.onStageCite?.(verified);
  } else if (verified.type === 'phytory:stage-send-canvas') {
    context.onStageSendCanvas?.(verified);
  }
  return { handled: true, event: verified };
}

export interface IsolatedPanelBridgeWindow {
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

export interface IsolatedPanelBridgeOptions {
  expectedOrigin: string;
  getIframeWindow: () => Window | null;
  panelIdRef: { current: string };
  sharedFilterDefsRef: { current: readonly ReportFilterDef[] };
  pinnedOpaqueOriginRef: { current: RuntimeOrigin | null };
  onReady: () => void;
  onNavigateRoute: (route: WorkbenchRoute) => void;
  onFocusNode: (nodeId: string) => void;
  onStageSelectRef: { current?: (event: IsolatedPanelStageSelectEvent) => void };
  onStageCiteRef: { current?: (event: IsolatedPanelStageCiteEvent) => void };
  onStageSendCanvasRef: { current?: (event: IsolatedPanelStageSendCanvasEvent) => void };
  onReturnRejectedRef: { current?: (info: IsolatedPanelReturnRejectedInfo) => void };
}

/**
 * Attach a single window `message` bridge anchored to an iframe origin.
 * Reads changing callbacks, `panelId`, and `sharedFilterDefs` from refs so parent re-renders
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
      sharedFilterDefs: options.sharedFilterDefsRef.current,
      pinnedOpaqueOriginRef: options.pinnedOpaqueOriginRef,
      onReady: options.onReady,
      onNavigateRoute: options.onNavigateRoute,
      onFocusNode: options.onFocusNode,
      onStageSelect: (evt) => {
        options.onStageSelectRef.current?.(evt);
      },
      onStageCite: (evt) => {
        options.onStageCiteRef.current?.(evt);
      },
      onStageSendCanvas: (evt) => {
        options.onStageSendCanvasRef.current?.(evt);
      },
      onReturnRejected: (info) => {
        options.onReturnRejectedRef.current?.(info);
      },
    });
  };
  hostWindow.addEventListener('message', onMessage);
  return () => hostWindow.removeEventListener('message', onMessage);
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
  sharedFilterDefs = EMPTY_SHARED_FILTER_DEFS,
  onStageSelect,
  onStageCite,
  onStageSendCanvas,
  onReturnRejected,
  compact = false,
}: IsolatedDomainPanelProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const lastForwardedActionIdRef = useRef<string | null>(null);
  const pinnedOpaqueOriginRef = useRef<RuntimeOrigin | null>(null);
  const panelIdRef = useRef(panelId);
  const sharedFilterDefsRef = useRef<readonly ReportFilterDef[]>(sharedFilterDefs);
  const onStageSelectRef = useRef(onStageSelect);
  const onStageCiteRef = useRef(onStageCite);
  const onStageSendCanvasRef = useRef(onStageSendCanvas);
  const onReturnRejectedRef = useRef(onReturnRejected);
  const [ready, setReady] = useState(false);
  const locale = useWorkbench((state) => state.locale);
  const projectId = useWorkbench((state) => state.projectId);

  useEffect(() => {
    panelIdRef.current = panelId;
    sharedFilterDefsRef.current = sharedFilterDefs;
    onStageSelectRef.current = onStageSelect;
    onStageCiteRef.current = onStageCite;
    onStageSendCanvasRef.current = onStageSendCanvas;
    onReturnRejectedRef.current = onReturnRejected;
  }, [panelId, sharedFilterDefs, onStageSelect, onStageCite, onStageSendCanvas, onReturnRejected]);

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
    // With sandbox="allow-scripts" (no allow-same-origin), child origin is opaque ('null');
    // targetOrigin '*' is restricted strictly to the validated child WindowProxy ref.
    win.postMessage(
      {
        type: 'phytory:panel-init',
        panelId,
        locale,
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
    lastForwardedActionIdRef.current = null;
    pinnedOpaqueOriginRef.current = null;
    lastSentInitRef.current = null;
    if (typeof window === 'undefined' || !safePanel.src || !safePanel.origin) return undefined;
    return attachIsolatedPanelBridge(window, {
      expectedOrigin: safePanel.origin,
      getIframeWindow: () => iframeRef.current?.contentWindow ?? null,
      panelIdRef,
      sharedFilterDefsRef,
      pinnedOpaqueOriginRef,
      onReady: () => {
        setReady(true);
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
      onStageSelectRef,
      onStageCiteRef,
      onStageSendCanvasRef,
      onReturnRejectedRef,
    });
  }, [safePanel.src, safePanel.origin]);

  useEffect(() => {
    if (!ready || !stageAction) return;
    forwardStageAction(stageAction);
  }, [ready, stageAction, forwardStageAction]);

  if (!safePanel.src) {
    return (
      <section className="wb-isolated-domain-panel" data-isolated-domain-panel={panelId} aria-label={title}>
        <div className="wb-index-warning" role="alert">无效或非同源的领域扩展面板地址</div>
      </section>
    );
  }

  const minHeight = compact ? '260px' : '640px';
  const hasReturnBridge = Boolean(onStageSelect || onStageCite || onStageSendCanvas);

  return (
    <section
      className={`wb-isolated-domain-panel${compact ? ' is-compact' : ''}`}
      data-isolated-domain-panel={panelId}
      data-isolated-panel-ready={ready ? 'true' : 'false'}
      data-isolated-stage-action={isValidReadOnlyStageAction(stageAction) ? stageAction.action : ''}
      data-isolated-return-bridge={hasReturnBridge ? 'stage-select,stage-cite,stage-send-canvas' : undefined}
      aria-label={title}
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight }}
    >
      <iframe
        ref={iframeRef}
        src={safePanel.src}
        title={title}
        sandbox="allow-scripts"
        onLoad={() => sendInit()}
        style={{ border: 'none', width: '100%', flex: 1, minHeight }}
      />
    </section>
  );
}
