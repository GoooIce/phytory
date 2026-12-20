/**
 * Persistent renderer-side Desktop Menu command receiver & read-only menuState
 * publisher (ADR-0031).
 *
 * Mounted at the host shell / workbench bridge boundary (`entry.mjs` -> `main.tsx`)
 * so native menu commands continue operating even when `NativeWorkbenchPage` is
 * unmounted behind another native host panel.
 */
import {
  areDesktopMenuStatesEqual,
  isValidDesktopMenuCommandId,
  resolveDesktopMenuEnablement,
  type DesktopMenuCommandId,
  type DesktopMenuRoute,
  type DesktopMenuState,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { useWorkbench } from '../store.ts';
import {
  getDeepActiveElement,
  hasOpenModalDialog,
  isNativeEditFocusTarget,
} from './a11y.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import {
  createSessionInMode,
  createSidebarCanvas,
  triggerWorkbenchQuickSearch,
} from './sidebar-bridge.ts';
import { cuaActivityStore, type CuaActivityStore } from './cua-activity-slice.ts';
import {
  executeEmergencyPauseAllPerception,
  syncEmergencyPauseFromHost,
} from './perception-emergency-stop.ts';
import { liveVoiceController, type LiveVoiceController } from './live-voice-controller.ts';
import { exportCanvasWithSensitivePathGuard } from './settings-slices/canvas-backup-slice.ts';

export type WorkbenchStoreState = ReturnType<typeof useWorkbench.getState>;

export interface DesktopMenuHostAdapter {
  /** Select the Phytory native workbench panel in the host layout (recovers unmounted workbench). */
  openWorkbench?: () => void;
  /** Whether the Phytory native workbench panel is currently active/mounted. */
  isWorkbenchPanelActive?: () => boolean;
  /** Toggle the shared left sidebar via host layout. */
  toggleSidebar?: () => void;
  /** Create a new session scoped to workspaceId in Session Mode (reuses host shell createNewSessionInScope). */
  createSessionInScope?: (
    options?: { workspaceId?: string | null },
  ) => Promise<string | null | void> | string | null | void;
}

export interface DesktopMenuControllerOptions {
  env?: HostEnvironmentPort;
  store?: Pick<typeof useWorkbench, 'getState' | 'subscribe'>;
  hostAdapter?: DesktopMenuHostAdapter;
  hasOpenModal?: () => boolean;
  getActiveElement?: () => unknown;
  createCanvas?: (name?: string, options?: { workspaceId?: string | null }) => Promise<string | null>;
  voiceController?: LiveVoiceController;
  cuaStore?: CuaActivityStore;
}

export interface DesktopMenuController {
  start(): () => void;
  stop(): void;
  getMenuState(): DesktopMenuState;
  syncNow(): boolean;
  handleCommand(commandId: DesktopMenuCommandId): Promise<boolean>;
  updateHostAdapter(adapter: DesktopMenuHostAdapter): void;
}

export function normalizeDesktopMenuRoute(route: unknown): DesktopMenuRoute {
  if (route === 'session' || route === 'sessions') return 'session';
  if (route === 'aux') return 'aux';
  return 'canvas';
}

/**
 * Compute the canonical 6-field read-only `DesktopMenuState` snapshot from the
 * workbench store (ADR-0031 §1 & §4, ADR-0035, ADR-0039).
 */
export function computeDesktopMenuState(
  state: Pick<
    WorkbenchStoreState,
    | 'locale'
    | 'route'
    | 'readOnly'
    | 'ready'
    | 'source'
    | 'projectId'
    | 'projectRecovery'
    | 'switchingProject'
    | 'sidebarCollapsed'
  >,
): DesktopMenuState {
  const hasActiveCanvas = Boolean(
    state.ready
    && state.source !== null
    && state.projectRecovery === null
    && (state.source !== 'project' || state.projectId !== null),
  );
  const canWriteCanvas = canWriteGraph(state, 'graph-edit', { requireReady: true }).ok;

  return Object.freeze({
    locale: state.locale === 'en' ? 'en' : 'zh',
    route: normalizeDesktopMenuRoute(state.route),
    readOnly: Boolean(state.readOnly),
    hasActiveCanvas,
    canWriteCanvas,
    sidebarCollapsed: Boolean(state.sidebarCollapsed),
  });
}

function defaultHasOpenModal(): boolean {
  return hasOpenModalDialog(typeof document !== 'undefined' ? document : null);
}

function defaultGetActiveElement(): Element | null {
  return getDeepActiveElement(typeof document !== 'undefined' ? document : null);
}

function invokeDefaultOpenWorkbench(): void {
  if (typeof window !== 'undefined') {
    const host = (window as unknown as { __dshThoughtDagHost?: { openWorkbench?: () => void } }).__dshThoughtDagHost;
    host?.openWorkbench?.();
  }
}

export function createDesktopMenuController(
  options: DesktopMenuControllerOptions = {},
): DesktopMenuController {
  const env = options.env ?? getDefaultHostEnvironmentPort();
  const store = options.store ?? useWorkbench;
  const hasOpenModal = options.hasOpenModal ?? defaultHasOpenModal;
  const getActiveElement = options.getActiveElement ?? defaultGetActiveElement;
  const createCanvas = options.createCanvas ?? createSidebarCanvas;
  const voiceController = options.voiceController ?? liveVoiceController;
  const cuaStore = options.cuaStore ?? cuaActivityStore;
  const hasExplicitVoiceController = Boolean(options.voiceController);
  let hostAdapter: DesktopMenuHostAdapter = { ...(options.hostAdapter ?? {}) };

  let started = false;
  let lastSynced: DesktopMenuState | null = null;
  let offStore: (() => void) | null = null;
  let offCommand: (() => void) | null = null;

  const getMenuState = (): DesktopMenuState => computeDesktopMenuState(store.getState());

  const syncNow = (): boolean => {
    const menuBridge = env.getDesktopBridge()?.menu;
    if (!menuBridge || typeof menuBridge.syncState !== 'function') return false;
    const next = getMenuState();
    if (lastSynced !== null && areDesktopMenuStatesEqual(lastSynced, next)) {
      return false;
    }
    lastSynced = next;
    void Promise.resolve(menuBridge.syncState(next)).catch(() => {
      /* ignore transient IPC failure during reload/shutdown */
    });
    return true;
  };

  const openWorkbench = (): void => {
    if (typeof hostAdapter.openWorkbench === 'function') {
      hostAdapter.openWorkbench();
      return;
    }
    invokeDefaultOpenWorkbench();
  };

  const isWorkbenchActive = (): boolean => {
    if (typeof hostAdapter.isWorkbenchPanelActive === 'function') {
      return Boolean(hostAdapter.isWorkbenchPanelActive());
    }
    return true;
  };

  const handleCommand = async (commandId: DesktopMenuCommandId): Promise<boolean> => {
    if (!isValidDesktopMenuCommandId(commandId)) return false;

    const modalOpen = Boolean(hasOpenModal()) || store.getState().confirmRequest !== null;
    // Blocking <dialog open> silently suppresses all navigation/creation/search/import/export/
    // sidebar commands; undo/redo delegate to native webContents fallback.
    if (modalOpen && commandId !== 'undo' && commandId !== 'redo') {
      return false;
    }

    const state = store.getState();
    const menuState = computeDesktopMenuState(state);
    const enablement = resolveDesktopMenuEnablement({ surface: 'app', menuState });
    if (!enablement.commands[commandId]) {
      return false;
    }
    const workbenchActive = isWorkbenchActive();

    switch (commandId) {
      case 'switch-canvas-mode': {
        openWorkbench();
        store.getState().enterCanvasMode();
        return true;
      }
      case 'switch-session-mode': {
        openWorkbench();
        store.getState().enterSessionMode();
        return true;
      }
      case 'new-canvas': {
        openWorkbench();
        const createdId = await createCanvas();
        return createdId !== null;
      }
      case 'new-session': {
        const resolvedWorkspaceId = (
          state.route === 'canvas'
            ? (state.phytoryWorkspaceId?.trim() || state.sessionModeWorkspaceId?.trim())
            : (state.sessionModeWorkspaceId?.trim() || state.phytoryWorkspaceId?.trim())
        ) || null;
        openWorkbench();
        if (typeof hostAdapter.createSessionInScope === 'function') {
          await hostAdapter.createSessionInScope({ workspaceId: resolvedWorkspaceId });
          return true;
        }
        createSessionInMode(resolvedWorkspaceId);
        return true;
      }
      case 'import-reference-sources': {
        if (!workbenchActive) return false;
        env.events.emitOpenImportMaterials({ position: { x: 160, y: 120 } });
        return true;
      }
      case 'export-canvas-json':
      case 'export-canvas-html': {
        if (!workbenchActive) {
          openWorkbench();
        }
        const format = commandId === 'export-canvas-json' ? 'json' : 'html';
        const result = await exportCanvasWithSensitivePathGuard({
          format,
          context: {
            source: state.source,
            projectId: state.projectId,
            projectName: state.projectName,
            nodes: state.nodes,
            edges: state.edges,
          },
          locale: state.locale,
          env,
          requestConfirm: (confirmOptions) => store.getState().requestConfirm(confirmOptions),
        });
        store.getState().notify(result.toast.kind, result.toast.message);
        return result.ok;
      }
      case 'open-settings': {
        openWorkbench();
        store.getState().setRoute('aux');
        return true;
      }
      case 'undo':
      case 'redo': {
        const activeEl = getActiveElement();
        const canCanvasEdit = !modalOpen
          && workbenchActive
          && menuState.route === 'canvas'
          && menuState.canWriteCanvas
          && !isNativeEditFocusTarget(activeEl);
        if (canCanvasEdit) {
          if (commandId === 'undo') {
            store.getState().undo();
          } else {
            store.getState().redo();
          }
          return true;
        }
        const menuBridge = env.getDesktopBridge()?.menu;
        if (menuBridge && typeof menuBridge.fallbackEditAction === 'function') {
          return Boolean(await menuBridge.fallbackEditAction(commandId));
        }
        return false;
      }
      case 'quick-search': {
        return triggerWorkbenchQuickSearch({
          route: state.route,
          isWorkbenchActive: workbenchActive,
        });
      }
      case 'toggle-sidebar': {
        if (typeof hostAdapter.toggleSidebar === 'function') {
          hostAdapter.toggleSidebar();
          return true;
        }
        return false;
      }
      case 'fit-canvas-view': {
        openWorkbench();
        store.getState().requestFit();
        return true;
      }
      case 'toggle-voice-listening': {
        const capBridge = env.getDesktopBridge()?.capabilities;
        if (!capBridge || typeof capBridge.get !== 'function' || typeof capBridge.update !== 'function') {
          return false;
        }
        const current = await capBridge.get();
        if (current.safeMode || !current.prefs.experimentalDesktopCapabilitiesEnabled) {
          openWorkbench();
          store.getState().openSettingsSection('desktop-capabilities');
          store.getState().notify(
            'info',
            state.locale === 'en'
              ? 'Enable experimental desktop capabilities in Settings before starting Live Voice Listening.'
              : '请先在「设置 → 桌面感知与受控操控」中开启实验总开关后再启用实时语音监听。',
          );
          return true;
        }
        if (hasExplicitVoiceController || voiceController.isMounted()) {
          const currentlyActive = voiceController.isCapturing();
          const nextEnabled = !currentlyActive;
          const res = await voiceController.setVoiceListeningEnabled(nextEnabled, { env });
          store.getState().notify(
            res.ok ? 'info' : 'error',
            res.ok
              ? (state.locale === 'en'
                ? (nextEnabled ? 'Live Voice Listening enabled.' : 'Live Voice Listening paused.')
                : (nextEnabled ? '已开启实时语音监听。' : '已暂停实时语音监听。'))
              : (('message' in res && res.message)
                || (state.locale === 'en' ? 'Unable to start Live Voice Listening.' : '无法启动实时语音监听。')),
          );
          return true;
        }
        const nextEnabled = !current.effective.voiceListeningEnabled;
        await capBridge.update({ voiceListeningEnabled: nextEnabled });
        if (!nextEnabled) {
          await voiceController.stopCapture({ env });
        }
        store.getState().notify(
          'info',
          state.locale === 'en'
            ? (nextEnabled ? 'Live Voice Listening enabled.' : 'Live Voice Listening paused.')
            : (nextEnabled ? '已开启实时语音监听。' : '已暂停实时语音监听。'),
        );
        return true;
      }
      case 'start-screen-ink': {
        const capBridge = env.getDesktopBridge()?.capabilities;
        if (capBridge && typeof capBridge.get === 'function') {
          const current = await capBridge.get();
          if (current.safeMode || !current.prefs.experimentalDesktopCapabilitiesEnabled) {
            openWorkbench();
            store.getState().openSettingsSection('desktop-capabilities');
            store.getState().notify(
              'info',
              state.locale === 'en'
                ? 'Enable experimental desktop capabilities in Settings before using Screen Ink.'
                : '请先在「设置 → 桌面感知与受控操控」中开启实验总开关后再使用屏幕标注。',
            );
            return true;
          }
        }
        const overlays = env.getDesktopBridge()?.overlays;
        if (overlays && typeof overlays.dispatchScreenInk === 'function') {
          await overlays.dispatchScreenInk({ action: 'start-capture', source: 'desktop-menu' });
        }
        return true;
      }
      case 'pause-all-perception': {
        await executeEmergencyPauseAllPerception({
          env,
          reason: 'desktop-menu',
        });
        store.getState().notify(
          'info',
          state.locale === 'en'
            ? 'Paused desktop perception and controlled CUA.'
            : '已暂停全部桌面感知与受控桌面操控。',
        );
        return true;
      }
      default:
        return false;
    }
  };

  const stop = (): void => {
    if (!started) return;
    started = false;
    lastSynced = null;
    try { offStore?.(); } catch { /* ignore */ }
    try { offCommand?.(); } catch { /* ignore */ }
    offStore = null;
    offCommand = null;
  };

  const start = (): (() => void) => {
    if (started) {
      syncNow();
      return stop;
    }
    started = true;
    lastSynced = null;
    syncNow();
    offStore = store.subscribe(() => {
      syncNow();
    });
    const menuBridge = env.getDesktopBridge()?.menu;
    if (menuBridge && typeof menuBridge.onCommand === 'function') {
      offCommand = menuBridge.onCommand((commandId) => {
        // Electron main is the single authoritative executor for native menu/tray
        // `pause-all-perception`; renderer only runs local cleanup, CUA refresh & toast.
        if (commandId === 'pause-all-perception') {
          void syncEmergencyPauseFromHost({
            cuaStore,
            reason: 'desktop-menu',
          }).then(() => {
            const locale = store.getState().locale;
            store.getState().notify(
              'info',
              locale === 'en'
                ? 'Paused desktop perception and controlled CUA.'
                : '已暂停全部桌面感知与受控桌面操控。',
            );
          });
          return;
        }
        void handleCommand(commandId);
      });
    }
    return stop;
  };

  const updateHostAdapter = (adapter: DesktopMenuHostAdapter): void => {
    hostAdapter = { ...hostAdapter, ...adapter };
  };

  return {
    start,
    stop,
    getMenuState,
    syncNow,
    handleCommand,
    updateHostAdapter,
  };
}

let defaultController: DesktopMenuController | null = null;

export function getDefaultDesktopMenuController(): DesktopMenuController {
  if (defaultController === null) {
    defaultController = createDesktopMenuController();
  }
  return defaultController;
}

/**
 * Start (or attach host adapter hooks to) the singleton renderer desktop menu
 * controller. Safe to call persistently from `workbench/dsh/client-src/entry.mjs`.
 */
export function startDesktopMenuController(hostAdapter?: DesktopMenuHostAdapter): () => void {
  const controller = getDefaultDesktopMenuController();
  if (hostAdapter) {
    controller.updateHostAdapter(hostAdapter);
  }
  return controller.start();
}
