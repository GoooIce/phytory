import { createRoot, type Root } from 'react-dom/client';
import xyflowCss from '@xyflow/react/dist/style.css?inline';
import workbenchCss from './styles.css?inline';
import redesignCss from './canvas/canvas-redesign.css?inline';
import analysisChartsCss from './canvas/analysis-charts.css?inline';
import diagnosticsCss from './canvas/phytory-diagnostics.css?inline';
import handoffChiefCss from './canvas/phytory-handoff-chief.css?inline';
import phytoryCollaborationCss from './canvas/phytory-collaboration.css?inline';
import phytoryWritingCss from './canvas/phytory-writing.css?inline';
import phytoryLoopsCss from './canvas/phytory-loops.css?inline';
import phytoryFactoryCss from './canvas/phytory-factory.css?inline';
import phytoryTeachCss from './canvas/phytory-teach.css?inline';
import phytoryReviewDeliveryCss from './canvas/phytory-review-delivery.css?inline';
import phytoryRetroCss from './canvas/phytory-retro.css?inline';
import { WorkbenchApp } from './App.tsx';
import { workbenchPerf } from './lib/perf.ts';
import { startCanvasExecutions } from './lib/canvas-execution.ts';
import { startBranchSendQueue } from './lib/canvas-branch-send.ts';
import { startSessionCopies } from './lib/session-copy-runtime.ts';
import { flushDirtyDrafts } from './lib/shared-canvas-client.ts';
import { cleanInvitationUrl, installUuidFallback } from './lib/browser-compat.ts';

installUuidFallback();
if (typeof window !== 'undefined') {
  const invitationUrl = cleanInvitationUrl(window.location.href);
  if (invitationUrl !== window.location.href) window.history.replaceState(window.history.state, '', invitationUrl);
}
export { writeClipboardText } from './lib/browser-compat.ts';

export interface WorkbenchHandle {
  unmount: () => void;
}

let current: { host: HTMLElement; shadow: ShadowRoot; root: Root } | null = null;
let flushBridgeInstalled = false;

/**
 * Mount the native workbench into its own shadow root. The shadow boundary is
 * the G0 CSS isolation decision: host selectors cannot reach the workbench and
 * workbench selectors cannot leak into dsh chrome. React Flow's stylesheet and
 * ours are injected inside the same root.
 */
export function mountWorkbench(host: HTMLElement): WorkbenchHandle {
  startCanvasExecutions();
  startBranchSendQueue();
  startSessionCopies();
  if (!flushBridgeInstalled && typeof window !== 'undefined') {
    const bridge = (window as unknown as {
      phytoryDesktop?: {
        onFlushDirtyDraftsRequest?: (handler: () => Promise<{ ok: boolean; error?: string }>) => () => void;
      };
    }).phytoryDesktop;
    if (bridge?.onFlushDirtyDraftsRequest) {
      bridge.onFlushDirtyDraftsRequest(() => flushDirtyDrafts());
      flushBridgeInstalled = true;
    }
  }
  if (current !== null && current.host === host) return { unmount: unmountWorkbench };
  if (current !== null) unmountWorkbench();

  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.replaceChildren();

  const style = document.createElement('style');
  style.setAttribute('data-workbench-style', '');
  style.textContent = `${xyflowCss}\n${workbenchCss}\n${redesignCss}\n${analysisChartsCss}\n${diagnosticsCss}\n${handoffChiefCss}\n${phytoryCollaborationCss}\n${phytoryWritingCss}\n${phytoryLoopsCss}\n${phytoryFactoryCss}\n${phytoryTeachCss}\n${phytoryReviewDeliveryCss}\n${phytoryRetroCss}`;

  const mount = document.createElement('div');
  mount.className = 'wb-root';
  mount.setAttribute('data-workbench-root', '');

  shadow.append(style, mount);
  const root = createRoot(mount);
  const perf = workbenchPerf();
  perf.mountStart = performance.now();
  root.render(<WorkbenchApp />);
  window.requestAnimationFrame(() => {
    perf.mounted = performance.now();
  });
  current = { host, shadow, root };

  return { unmount: unmountWorkbench };
}

export function unmountWorkbench(): void {
  if (current === null) return;
  const { root, shadow } = current;
  current = null;
  root.unmount();
  shadow.replaceChildren();
}

/** Host-side sidebar bridge: projects only, no graph or evidence payloads. */
export { sidebarBridge } from './lib/sidebar-bridge.ts';
export { BRAND } from './lib/brand.ts';
export type { SidebarProject, SidebarProjectsSnapshot } from './lib/sidebar-bridge.ts';
