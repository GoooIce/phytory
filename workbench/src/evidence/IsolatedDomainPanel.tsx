import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BASE_STAGE_ACTIONS,
  PACK_STAGE_ACTION_NAME_RE,
  containsUnsafeHtmlOrScript,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { useWorkbench } from '../store.ts';
import { isWorkbenchRoute } from '../lib/ui-slice.ts';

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
  /** Compact height variant for inline Workspace Report Stage mini-panels. */
  compact?: boolean;
}

const ALLOWED_BASE_STAGE_ACTION_SET = new Set<string>(BASE_STAGE_ACTIONS);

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

type BridgeMessage =
  | { type: 'phytory:panel-ready'; panelId?: string }
  | { type: 'phytory:navigate-route'; route?: unknown }
  | { type: 'phytory:focus-node'; nodeId?: unknown }
  | { type: 'phytory:open-hypothesis'; hypothesisId?: unknown };

/**
 * ADR 0041 / ADR-0016 isolated domain panel container: mounts a domain-pack static page
 * inside a sandboxed iframe and communicates strictly over a narrow typed
 * postMessage bridge without sharing React/Zustand internals or credentials.
 */
export function IsolatedDomainPanel({
  panelId,
  title,
  url,
  payload,
  stageAction = null,
  compact = false,
}: IsolatedDomainPanelProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const lastForwardedActionIdRef = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const locale = useWorkbench((state) => state.locale);
  const projectId = useWorkbench((state) => state.projectId);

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
    if (typeof window === 'undefined' || !safePanel.origin) return undefined;
    const onMessage = (event: MessageEvent<unknown>) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;
      if (event.origin !== 'null' && event.origin !== safePanel.origin) return;
      const msg = event.data as BridgeMessage | null;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
      if (msg.type === 'phytory:panel-ready') {
        setReady(true);
        sendInit();
        return;
      }
      if (msg.type === 'phytory:navigate-route' && isWorkbenchRoute(msg.route)) {
        useWorkbench.getState().setRoute(msg.route);
        return;
      }
      if (msg.type === 'phytory:focus-node' && typeof msg.nodeId === 'string' && msg.nodeId.trim()) {
        useWorkbench.getState().setRoute('canvas');
        useWorkbench.getState().focusNode(msg.nodeId.trim());
        return;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [safePanel.origin, sendInit]);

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

  return (
    <section
      className={`wb-isolated-domain-panel${compact ? ' is-compact' : ''}`}
      data-isolated-domain-panel={panelId}
      data-isolated-panel-ready={ready ? 'true' : 'false'}
      data-isolated-stage-action={isValidReadOnlyStageAction(stageAction) ? stageAction.action : ''}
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
