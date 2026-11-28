import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbench } from '../store.ts';
import { isWorkbenchRoute } from '../lib/ui-slice.ts';

export interface IsolatedDomainPanelProps {
  panelId: string;
  title: string;
  url: string;
  payload?: unknown;
}

type BridgeMessage =
  | { type: 'phytory:panel-ready'; panelId?: string }
  | { type: 'phytory:navigate-route'; route?: unknown }
  | { type: 'phytory:focus-node'; nodeId?: unknown }
  | { type: 'phytory:open-hypothesis'; hypothesisId?: unknown };

/**
 * ADR 0041 isolated domain panel container: mounts a domain-pack static page
 * inside a sandboxed iframe and communicates strictly over a narrow typed
 * postMessage bridge without sharing React/Zustand internals or credentials.
 */
export function IsolatedDomainPanel({ panelId, title, url, payload }: IsolatedDomainPanelProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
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

  const sendInit = () => {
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
  };

  useEffect(() => {
    setReady(false);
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
      if (msg.type === 'phytory:open-hypothesis' && typeof msg.hypothesisId === 'string' && msg.hypothesisId.trim()) {
        useWorkbench.getState().openHypothesis(msg.hypothesisId.trim());
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [panelId, safePanel.origin, locale, projectId, payload]);

  if (!safePanel.src) {
    return (
      <section className="wb-isolated-domain-panel" data-isolated-domain-panel={panelId} aria-label={title}>
        <div className="wb-index-warning" role="alert">无效或非同源的领域扩展面板地址</div>
      </section>
    );
  }

  return (
    <section
      className="wb-isolated-domain-panel"
      data-isolated-domain-panel={panelId}
      data-isolated-panel-ready={ready ? 'true' : 'false'}
      aria-label={title}
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: '640px' }}
    >
      <iframe
        ref={iframeRef}
        src={safePanel.src}
        title={title}
        sandbox="allow-scripts"
        onLoad={() => sendInit()}
        style={{ border: 'none', width: '100%', flex: 1, minHeight: '640px' }}
      />
    </section>
  );
}
