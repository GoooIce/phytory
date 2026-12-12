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
import { canWriteGraph, isRecordPresentationActive } from './canvas-graph-transaction.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import {
  defaultPresentationModeStore,
  isPresentationActiveForContext,
  type IsolatedPanelCoordinator,
  type PresentationModeState,
} from './isolated-panel-coordinator.ts';
import {
  createSessionInMode,
  createSidebarCanvas,
  triggerWorkbenchQuickSearch,
} from './sidebar-bridge.ts';
import { exportCanvasWithSensitivePathGuard } from './settings-slices/canvas-backup-slice.ts';
import { isLedgerWorkbenchRoute } from './ui-slice.ts';
import {
  createWorkbenchPanelCoordinator,
  workbenchPanelCoordinator,
} from './workbench-panel-coordinator.ts';

export type WorkbenchStoreState = ReturnType<typeof useWorkbench.getState>;

export interface DesktopMenuHostAdapter {
  /** Select the Phytory native workbench panel in the host layout (recovers unmounted workbench). */
  openWorkbench?: () => void;
  /** Whether the Phytory native workbench panel is currently active/mounted. */
  isWorkbenchPanelActive?: () => boolean;
  /** Toggle the shared left sidebar via host layout (used by T2). */
  toggleSidebar?: () => void;
  /** Create a new session scoped to workspaceId in Session Mode (reuses host shell createNewSessionInScope). */
  createSessionInScope?: (
    options?: { workspaceId?: string | null },
  ) => Promise<string | null | void> | string | null | void;
}

export interface DesktopMenuCommandContext {
  readonly state: WorkbenchStoreState;
  readonly effectiveReadOnly: boolean;
  readonly isWorkbenchActive: boolean;
  readonly hostAdapter: DesktopMenuHostAdapter;
  readonly env: HostEnvironmentPort;
  readonly openWorkbench: () => void;
  readonly exitTutorialIfNeeded: (options?: {
    skipProjectRestore?: boolean;
    preserveRoute?: boolean;
  }) => void;
}

export type DesktopMenuCommandHandler = (
  ctx: DesktopMenuCommandContext,
) => void | boolean | Promise<void | boolean>;

export interface DesktopMenuControllerOptions {
  env?: HostEnvironmentPort;
  store?: Pick<typeof useWorkbench, 'getState' | 'subscribe'>;
  presentationStore?: Pick<typeof defaultPresentationModeStore, 'getSnapshot' | 'subscribe'>;
  panelCoordinator?: Pick<
    IsolatedPanelCoordinator,
    'enterStagePresentation' | 'enterLedgerPresentation' | 'exitPresentation'
  >;
  hostAdapter?: DesktopMenuHostAdapter;
  hasOpenModal?: () => boolean;
  getActiveElement?: () => unknown;
  createCanvas?: (name?: string, options?: { workspaceId?: string | null }) => Promise<string | null>;
  commandHandlers?: Partial<Record<DesktopMenuCommandId, DesktopMenuCommandHandler>>;
}

export interface DesktopMenuController {
  start(): () => void;
  stop(): void;
  getMenuState(): DesktopMenuState;
  syncNow(): boolean;
  handleCommand(commandId: DesktopMenuCommandId): Promise<boolean>;
  updateHostAdapter(adapter: DesktopMenuHostAdapter): void;
  registerCommandHandler(commandId: DesktopMenuCommandId, handler: DesktopMenuCommandHandler): () => void;
}

export function normalizeDesktopMenuRoute(route: unknown): DesktopMenuRoute {
  if (route === 'canvas') return 'canvas';
  if (route === 'session' || route === 'sessions') return 'session';
  if (route === 'aux') return 'aux';
  return 'ledger';
}

/**
 * Compute the canonical 9-field read-only `DesktopMenuState` snapshot from the
 * workbench store and presentation coordinator (ADR-0031 §1 & §4).
 */
export function computeDesktopMenuState(
  state: Pick<
    WorkbenchStoreState,
    | 'locale'
    | 'route'
    | 'readOnly'
    | 'recordPresentation'
    | 'tutorialActive'
    | 'ready'
    | 'source'
    | 'projectId'
    | 'projectRecovery'
    | 'switchingProject'
    | 'sidebarCollapsed'
    | 'sessionModeWorkspaceId'
  >,
  presentationSnapshot: PresentationModeState,
): DesktopMenuState {
  const hasActiveCanvas = Boolean(
    state.ready
    && state.source !== null
    && state.projectRecovery === null
    && !state.tutorialActive
    && (state.source !== 'project' || state.projectId !== null),
  );
  const canWriteCanvas = canWriteGraph(state, 'graph-edit', { requireReady: true }).ok;
  const stagePresentation = isPresentationActiveForContext(presentationSnapshot, {
    route: state.route,
    workspaceId: state.sessionModeWorkspaceId,
  });

  return Object.freeze({
    locale: state.locale === 'en' ? 'en' : 'zh',
    route: normalizeDesktopMenuRoute(state.route),
    readOnly: Boolean(state.readOnly),
    recordPresentation: isRecordPresentationActive(state),
    stagePresentation,
    tutorialActive: Boolean(state.tutorialActive),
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
  const presentationStore = options.presentationStore ?? defaultPresentationModeStore;
  const panelCoordinator = options.panelCoordinator
    ?? (presentationStore === defaultPresentationModeStore && store === useWorkbench
      ? workbenchPanelCoordinator
      : createWorkbenchPanelCoordinator({
          presentationStore: presentationStore as typeof defaultPresentationModeStore,
          workbenchStore: store as typeof useWorkbench,
        }));
  const hasOpenModal = options.hasOpenModal ?? defaultHasOpenModal;
  const getActiveElement = options.getActiveElement ?? defaultGetActiveElement;
  const createCanvas = options.createCanvas ?? createSidebarCanvas;
  let hostAdapter: DesktopMenuHostAdapter = { ...(options.hostAdapter ?? {}) };
  const customHandlers = new Map<DesktopMenuCommandId, DesktopMenuCommandHandler>();

  if (options.commandHandlers) {
    for (const [id, handler] of Object.entries(options.commandHandlers)) {
      if (isValidDesktopMenuCommandId(id) && typeof handler === 'function') {
        customHandlers.set(id, handler);
      }
    }
  }

  let started = false;
  let lastSynced: DesktopMenuState | null = null;
  let offStore: (() => void) | null = null;
  let offPresentation: (() => void) | null = null;
  let offCommand: (() => void) | null = null;

  const getMenuState = (): DesktopMenuState => (
    computeDesktopMenuState(store.getState(), presentationStore.getSnapshot())
  );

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
    // presentation/tutorial/sidebar commands; undo/redo delegate to native fallback in T2.
    if (modalOpen && commandId !== 'undo' && commandId !== 'redo') {
      return false;
    }

    const state = store.getState();
    const effectiveReadOnly = Boolean(state.readOnly) && !state.tutorialActive;

    const exitTutorialIfNeeded = (exitOpts?: {
      skipProjectRestore?: boolean;
      preserveRoute?: boolean;
    }): void => {
      if (store.getState().tutorialActive) {
        store.getState().exitGuidedTutorial(exitOpts);
      }
    };

    const ctx: DesktopMenuCommandContext = {
      state,
      effectiveReadOnly,
      isWorkbenchActive: isWorkbenchActive(),
      hostAdapter,
      env,
      openWorkbench,
      exitTutorialIfNeeded,
    };

    const custom = customHandlers.get(commandId);
    if (custom) {
      const outcome = await custom(ctx);
      return outcome !== false;
    }

    switch (commandId) {
      case 'switch-canvas-mode': {
        openWorkbench();
        store.getState().enterCanvasMode();
        return true;
      }
      case 'switch-session-mode': {
        if (effectiveReadOnly) return false;
        exitTutorialIfNeeded({ preserveRoute: true });
        openWorkbench();
        store.getState().enterSessionMode();
        return true;
      }
      case 'new-canvas': {
        if (effectiveReadOnly) return false;
        // Skip restoring previous project so createCanvas -> switchProject never collides
        // with an in-flight tutorial exit switchProject().
        exitTutorialIfNeeded({ skipProjectRestore: true });
        openWorkbench();
        const createdId = await createCanvas();
        return createdId !== null;
      }
      case 'new-session': {
        if (effectiveReadOnly) return false;
        const resolvedWorkspaceId = state.sidebarWorkspaceFilter.trim()
          || state.sessionModeWorkspaceId?.trim()
          || null;
        exitTutorialIfNeeded({ preserveRoute: true });
        openWorkbench();
        if (typeof hostAdapter.createSessionInScope === 'function') {
          await hostAdapter.createSessionInScope({ workspaceId: resolvedWorkspaceId });
          return true;
        }
        createSessionInMode(resolvedWorkspaceId);
        return true;
      }
      case 'import-reference-sources': {
        if (!ctx.isWorkbenchActive) return false;
        if (state.route !== 'canvas') return false;
        if (!canWriteGraph(state, 'graph-edit', { requireReady: true }).ok) return false;
        env.events.emitOpenImportMaterials({ position: { x: 160, y: 120 } });
        return true;
      }
      case 'import-domain-pack': {
        if (effectiveReadOnly) return false;
        exitTutorialIfNeeded({ preserveRoute: true });
        openWorkbench();
        store.getState().openSettingsSection('desktop-domain-packs');
        return true;
      }
      case 'export-canvas-json':
      case 'export-canvas-html': {
        const snapshot = computeDesktopMenuState(state, presentationStore.getSnapshot());
        if (!snapshot.hasActiveCanvas || snapshot.tutorialActive) return false;
        if (!ctx.isWorkbenchActive) {
          openWorkbench();
        }
        const format = commandId === 'export-canvas-json' ? 'json' : 'html';
        const result = await exportCanvasWithSensitivePathGuard({
          format,
          context: {
            source: state.source,
            projectId: state.projectId,
            projectName: state.projectName,
            tutorialActive: state.tutorialActive,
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
        if (effectiveReadOnly) return false;
        exitTutorialIfNeeded({ preserveRoute: true });
        openWorkbench();
        store.getState().setRoute('aux');
        return true;
      }
      case 'open-guided-tutorial': {
        openWorkbench();
        store.getState().openGuidedTutorial();
        return true;
      }
      case 'undo':
      case 'redo': {
        const activeEl = getActiveElement();
        const canCanvasEdit = !modalOpen
          && ctx.isWorkbenchActive
          && state.route === 'canvas'
          && canWriteGraph(state, 'graph-edit', { requireReady: true }).ok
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
          isWorkbenchActive: ctx.isWorkbenchActive,
        });
      }
      case 'toggle-sidebar': {
        const menuState = getMenuState();
        if (menuState.stagePresentation || menuState.recordPresentation) return false;
        if (typeof hostAdapter.toggleSidebar === 'function') {
          hostAdapter.toggleSidebar();
          return true;
        }
        return false;
      }
      case 'fit-canvas-view': {
        if (state.route !== 'canvas') return false;
        openWorkbench();
        store.getState().requestFit();
        return true;
      }
      case 'toggle-presentation': {
        if (state.tutorialActive) return false;
        const normalizedRoute = normalizeDesktopMenuRoute(state.route);
        if (normalizedRoute === 'aux') return false;

        if (normalizedRoute === 'canvas') {
          const nextOn = !isRecordPresentationActive(state);
          openWorkbench();
          store.getState().setRecordPresentation(nextOn);
          if (nextOn) {
            store.getState().requestFit();
          }
          return true;
        }

        const isPresenting = isPresentationActiveForContext(presentationStore.getSnapshot(), {
          route: state.route,
          workspaceId: state.sessionModeWorkspaceId,
        });
        if (isPresenting) {
          openWorkbench();
          return panelCoordinator.exitPresentation();
        }

        if (normalizedRoute === 'session') {
          openWorkbench();
          return panelCoordinator.enterStagePresentation(state.sessionModeWorkspaceId);
        }

        if (isLedgerWorkbenchRoute(state.route)) {
          openWorkbench();
          return panelCoordinator.enterLedgerPresentation(state.route);
        }

        return false;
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
    try { offPresentation?.(); } catch { /* ignore */ }
    try { offCommand?.(); } catch { /* ignore */ }
    offStore = null;
    offPresentation = null;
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
    offPresentation = presentationStore.subscribe(() => {
      syncNow();
    });
    const menuBridge = env.getDesktopBridge()?.menu;
    if (menuBridge && typeof menuBridge.onCommand === 'function') {
      offCommand = menuBridge.onCommand((commandId) => {
        void handleCommand(commandId);
      });
    }
    return stop;
  };

  const updateHostAdapter = (adapter: DesktopMenuHostAdapter): void => {
    hostAdapter = { ...hostAdapter, ...adapter };
  };

  const registerCommandHandler = (
    commandId: DesktopMenuCommandId,
    handler: DesktopMenuCommandHandler,
  ): (() => void) => {
    customHandlers.set(commandId, handler);
    return () => {
      if (customHandlers.get(commandId) === handler) {
        customHandlers.delete(commandId);
      }
    };
  };

  return {
    start,
    stop,
    getMenuState,
    syncNow,
    handleCommand,
    updateHostAdapter,
    registerCommandHandler,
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
