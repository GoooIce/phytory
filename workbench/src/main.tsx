import { createRoot, type Root } from 'react-dom/client';
import xyflowCss from '@xyflow/react/dist/style.css?inline';
import workbenchCss from './styles/workbench.css?inline';
import { WorkbenchApp } from './App.tsx';
import { workbenchPerf } from './lib/perf.ts';
import { startCanvasExecutions } from './lib/canvas-turn/index.ts';
import { startBranchSendQueue } from './lib/canvas-turn/index.ts';
import { startSessionCopies } from './lib/session-copy-runtime.ts';
import { cleanInvitationUrl, installUuidFallback } from './lib/browser-compat.ts';
import { composeShadowStylesheet, hoistShadowProperties } from './lib/shadow-tailwind.ts';
import { loadSettings } from './lib/settings.ts';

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
  if (current !== null && current.host === host) return { unmount: unmountWorkbench };
  if (current !== null) unmountWorkbench();

  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.replaceChildren();

  const style = document.createElement('style');
  style.setAttribute('data-workbench-style', '');
  style.textContent = hoistShadowProperties(composeShadowStylesheet(xyflowCss, workbenchCss));

  const initialTheme = loadSettings().theme;
  host.setAttribute('data-theme', initialTheme);

  const mount = document.createElement('div');
  mount.className = 'wb-root';
  mount.setAttribute('data-workbench-root', '');
  mount.setAttribute('data-theme', initialTheme);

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
export {
  computeDesktopMenuState,
  createDesktopMenuController,
  getDefaultDesktopMenuController,
  startDesktopMenuController,
  type DesktopMenuCommandContext,
  type DesktopMenuCommandHandler,
  type DesktopMenuController,
  type DesktopMenuControllerOptions,
  type DesktopMenuHostAdapter,
} from './lib/desktop-menu-controller.ts';
export { BRAND } from './lib/brand.ts';
export type {
  DomainPackHealthSummary,
  OpenWorkspaceInitDialogOptions,
  SidebarProject,
  SidebarProjectsSnapshot,
  WorkbenchModeSnapshot,
} from './lib/sidebar-bridge.ts';
