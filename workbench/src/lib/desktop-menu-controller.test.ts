import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  DesktopMenuCommandId,
  DesktopMenuState,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  computeDesktopMenuState,
  createDesktopMenuController,
} from './desktop-menu-controller.ts';
import {
  createInMemoryHostEnvironmentPort,
  type OpenImportMaterialsEventDetail,
} from './host-environment-port.ts';
import { createPresentationModeStore } from './isolated-panel-coordinator.ts';
import { createSessionStageStore, stageWorkspaceKey } from './session-stage-store.ts';
import { createEmptyWorkspaceStageSlice } from './session-stage/types.ts';
import { createWorkbenchPanelCoordinator } from './workbench-panel-coordinator.ts';
import { PROJECT_KEY_PREFIX, type WorkbenchNode } from './model.ts';
import { applyCanvasCameraInit } from '../canvas/CanvasRoute.tsx';
import { useWorkbench } from '../store.ts';
import { emptyHistory, recordHistory } from './history.ts';
import { subscribeSidebarSearchFocus } from './sidebar-bridge.ts';

function resetWorkbenchForMenuTest(overrides: Record<string, unknown> = {}) {
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-1',
    projectName: 'Test Canvas',
    projectRecovery: null,
    readOnly: false,
    recordPresentation: false,
    tutorialActive: false,
    tutorialStep: 0,
    tutorialReturnSnapshot: null,
    switchingProject: false,
    route: 'canvas',
    locale: 'zh',
    sidebarCollapsed: false,
    sidebarWorkspaceFilter: '',
    sessionModeWorkspaceId: null,
    sessionModeSessionId: null,
    projects: [{ id: 'proj-1', name: 'Test Canvas', archived: false, updatedAt: 1, titleLocked: false }],
    nodes: [],
    edges: [],
    history: emptyHistory(),
    fitRequest: 0,
    fitHandledNonce: 0,
    confirmRequest: null,
    toasts: [],
    settingsCategory: 'all',
    settingsActiveSection: null,
    settingsFocusSection: null,
    ...overrides,
  });
}

function makeFakeDesktopMenuBridge() {
  const listeners = new Set<(commandId: DesktopMenuCommandId) => void>();
  const syncedStates: DesktopMenuState[] = [];
  const fallbackActions: Array<'undo' | 'redo'> = [];
  return {
    syncedStates,
    fallbackActions,
    emit(commandId: DesktopMenuCommandId) {
      for (const listener of [...listeners]) {
        listener(commandId);
      }
    },
    get listenerCount() {
      return listeners.size;
    },
    bridge: {
      onCommand: (listener: (commandId: DesktopMenuCommandId) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      syncState: async (state: DesktopMenuState) => {
        syncedStates.push(state);
        return true;
      },
      fallbackEditAction: async (action: 'undo' | 'redo') => {
        fallbackActions.push(action);
        return true;
      },
    },
  };
}

test('computeDesktopMenuState derives all 9 fields including canWriteGraph, hasActiveCanvas, and dual presentations', () => {
  const presentationStore = createPresentationModeStore();
  resetWorkbenchForMenuTest({
    locale: 'en',
    route: 'canvas',
    readOnly: false,
    recordPresentation: true,
    sidebarCollapsed: true,
  });

  const canvasSnap = computeDesktopMenuState(useWorkbench.getState(), presentationStore.getSnapshot());
  assert.deepEqual(canvasSnap, {
    locale: 'en',
    route: 'canvas',
    readOnly: false,
    recordPresentation: true,
    stagePresentation: false,
    tutorialActive: false,
    hasActiveCanvas: true,
    canWriteCanvas: false, // recordPresentation locks canWriteGraph
    sidebarCollapsed: true,
  });
  assert.equal('presentation' in canvasSnap, false);

  // projectRecovery disables hasActiveCanvas and canWriteCanvas
  resetWorkbenchForMenuTest({ projectRecovery: 'unreadable' });
  const recoverySnap = computeDesktopMenuState(useWorkbench.getState(), presentationStore.getSnapshot());
  assert.equal(recoverySnap.hasActiveCanvas, false);
  assert.equal(recoverySnap.canWriteCanvas, false);

  // Session Mode + Stage Presentation Mode (ADR-0022)
  resetWorkbenchForMenuTest({ route: 'session', sessionModeWorkspaceId: 'ws-1', recordPresentation: false });
  presentationStore.enterStage('ws-1', 'report-1');
  const stageSnap = computeDesktopMenuState(useWorkbench.getState(), presentationStore.getSnapshot());
  assert.equal(stageSnap.route, 'session');
  assert.equal(stageSnap.stagePresentation, true);
  assert.equal(stageSnap.recordPresentation, false);

  // Domain ledger extension route normalizes to 'ledger'
  resetWorkbenchForMenuTest({ route: 'domain:custom-ledger' as unknown as 'canvas' });
  presentationStore.enterLedger('domain:custom-ledger');
  const ledgerSnap = computeDesktopMenuState(useWorkbench.getState(), presentationStore.getSnapshot());
  assert.equal(ledgerSnap.route, 'ledger');
  assert.equal(ledgerSnap.stagePresentation, true);
});

test('controller publishes deduplicated menuState and recovers unmounted workbench panel via openWorkbench()', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let workbenchActive = false;
  let openWorkbenchCalls = 0;

  resetWorkbenchForMenuTest({ locale: 'zh', route: 'canvas' });

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      isWorkbenchPanelActive: () => workbenchActive,
      openWorkbench: () => {
        openWorkbenchCalls += 1;
        workbenchActive = true;
      },
    },
    hasOpenModal: () => false,
  });

  const stop = controller.start();
  try {
    assert.equal(fakeMenu.syncedStates.length, 1);
    assert.equal(fakeMenu.syncedStates[0].locale, 'zh');
    assert.equal(fakeMenu.syncedStates[0].route, 'canvas');

    // Unrelated store updates do NOT trigger duplicate menuState syncs
    useWorkbench.setState({ selectedId: 'n-1' });
    assert.equal(fakeMenu.syncedStates.length, 1);

    // Locale and sidebarCollapsed changes trigger synced updates
    useWorkbench.getState().setLocale('en');
    assert.equal(fakeMenu.syncedStates.length, 2);
    assert.equal(fakeMenu.syncedStates[1].locale, 'en');

    useWorkbench.getState().setSidebarCollapsed(true);
    assert.equal(fakeMenu.syncedStates.length, 3);
    assert.equal(fakeMenu.syncedStates[2].sidebarCollapsed, true);

    // Command arriving while workbench panel is unmounted calls openWorkbench() first
    workbenchActive = false;
    await controller.handleCommand('switch-session-mode');
    assert.equal(openWorkbenchCalls, 1);
    assert.equal(workbenchActive, true);
    assert.equal(useWorkbench.getState().route, 'session');

    // Switch back to Canvas Mode and Settings
    await controller.handleCommand('switch-canvas-mode');
    assert.equal(useWorkbench.getState().route, 'canvas');
    await controller.handleCommand('open-settings');
    assert.equal(useWorkbench.getState().route, 'aux');
  } finally {
    stop();
  }
  assert.equal(fakeMenu.listenerCount, 0);
});

test('controller silently suppresses navigation and creation commands when a blocking modal <dialog open> is active', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let modalOpen = true;
  let openWorkbenchCalls = 0;
  let createCanvasCalls = 0;
  let createSessionCalls = 0;

  resetWorkbenchForMenuTest({ route: 'canvas' });

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      openWorkbench: () => { openWorkbenchCalls += 1; },
      createSessionInScope: async () => { createSessionCalls += 1; return 'sess-1'; },
    },
    createCanvas: async () => { createCanvasCalls += 1; return 'proj-new'; },
    hasOpenModal: () => modalOpen,
  });

  for (const cmd of [
    'new-canvas',
    'new-session',
    'import-reference-sources',
    'import-domain-pack',
    'export-canvas-json',
    'export-canvas-html',
    'switch-canvas-mode',
    'switch-session-mode',
    'open-settings',
    'open-guided-tutorial',
  ] as const) {
    assert.equal(await controller.handleCommand(cmd), false, `expected ${cmd} suppressed while modal is open`);
  }
  assert.equal(openWorkbenchCalls, 0);
  assert.equal(createCanvasCalls, 0);
  assert.equal(createSessionCalls, 0);
  assert.equal(useWorkbench.getState().route, 'canvas');

  // Once modal closes, commands execute normally
  modalOpen = false;
  assert.equal(await controller.handleCommand('open-guided-tutorial'), true);
  assert.equal(useWorkbench.getState().tutorialActive, true);
});

test('controller default modal guard inspects light DOM and workbench ShadowRoot for <dialog open>', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  resetWorkbenchForMenuTest({ route: 'canvas' });

  let shadowDialogOpen = true;
  const origDocument = globalThis.document;
  (globalThis as Record<string, unknown>).document = {
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: (selector: string) => (
      selector.includes('data-native-workbench')
        ? [{ shadowRoot: { querySelector: (sel: string) => (sel === 'dialog[open]' && shadowDialogOpen ? {} : null) } }]
        : []
    ),
  };

  try {
    const controller = createDesktopMenuController({
      env,
      store: useWorkbench,
      presentationStore,
      hostAdapter: { openWorkbench: () => {} },
    });
    assert.equal(await controller.handleCommand('open-settings'), false);
    assert.equal(useWorkbench.getState().route, 'canvas');

    shadowDialogOpen = false;
    assert.equal(await controller.handleCommand('open-settings'), true);
    assert.equal(useWorkbench.getState().route, 'aux');
  } finally {
    if (origDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = origDocument;
    }
  }
});

test('controller enforces genuine readOnly vs guided-tutorial auto-exit on new-canvas, new-session, switch-session-mode, and open-settings', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });

  const createdCanvases: Array<{ switchingDuringCreate: boolean; tutorialDuringCreate: boolean }> = [];
  const createdSessions: Array<{ workspaceId: string | null | undefined; tutorialDuringCreate: boolean }> = [];

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      openWorkbench: () => {},
      createSessionInScope: async (opts) => {
        createdSessions.push({
          workspaceId: opts?.workspaceId,
          tutorialDuringCreate: useWorkbench.getState().tutorialActive,
        });
        useWorkbench.getState().enterSessionMode({
          sessionId: 'sess-new',
          workspaceId: opts?.workspaceId ?? null,
        });
        return 'sess-new';
      },
    },
    createCanvas: async () => {
      const s = useWorkbench.getState();
      createdCanvases.push({
        switchingDuringCreate: s.switchingProject,
        tutorialDuringCreate: s.tutorialActive,
      });
      useWorkbench.setState({ projectId: 'proj-fresh', source: 'project', route: 'canvas', readOnly: false });
      return 'proj-fresh';
    },
    hasOpenModal: () => false,
  });

  // 1. Genuine readOnly snapshot (readOnly: true, tutorialActive: false) blocks mutating/nav commands
  resetWorkbenchForMenuTest({ readOnly: true, tutorialActive: false, route: 'canvas', source: 'share' });
  assert.equal(await controller.handleCommand('new-canvas'), false);
  assert.equal(await controller.handleCommand('new-session'), false);
  assert.equal(await controller.handleCommand('switch-session-mode'), false);
  assert.equal(await controller.handleCommand('open-settings'), false);
  assert.equal(await controller.handleCommand('switch-canvas-mode'), true);
  assert.equal(await controller.handleCommand('open-guided-tutorial'), true);
  assert.equal(useWorkbench.getState().tutorialActive, true);

  // 2. Guided tutorial auto-exit for new-canvas (must NOT trigger async switchProject race)
  resetWorkbenchForMenuTest({
    projectId: 'proj-existing',
    readOnly: false,
    route: 'canvas',
    sidebarWorkspaceFilter: 'ws-bio',
  });
  useWorkbench.getState().openGuidedTutorial();
  assert.equal(useWorkbench.getState().tutorialActive, true);
  assert.equal(useWorkbench.getState().readOnly, true);

  assert.equal(await controller.handleCommand('new-canvas'), true);
  assert.equal(useWorkbench.getState().tutorialActive, false);
  assert.equal(useWorkbench.getState().projectId, 'proj-fresh');
  assert.deepEqual(createdCanvases, [{ switchingDuringCreate: false, tutorialDuringCreate: false }]);

  // 3. Guided tutorial auto-exit for new-session (preserves workspace scope & route)
  resetWorkbenchForMenuTest({
    projectId: null,
    readOnly: false,
    route: 'aux',
    sidebarWorkspaceFilter: 'ws-lab',
  });
  useWorkbench.getState().openGuidedTutorial();
  assert.equal(await controller.handleCommand('new-session'), true);
  assert.equal(useWorkbench.getState().tutorialActive, false);
  assert.equal(useWorkbench.getState().route, 'session');
  assert.deepEqual(createdSessions, [{ workspaceId: 'ws-lab', tutorialDuringCreate: false }]);

  // 4. Guided tutorial auto-exit for switch-session-mode
  resetWorkbenchForMenuTest({ projectId: null, readOnly: false, route: 'aux' });
  useWorkbench.getState().openGuidedTutorial();
  assert.equal(await controller.handleCommand('switch-session-mode'), true);
  assert.equal(useWorkbench.getState().tutorialActive, false);
  assert.equal(useWorkbench.getState().route, 'session');

  // 5. Guided tutorial auto-exit for open-settings
  resetWorkbenchForMenuTest({ projectId: null, readOnly: false, route: 'canvas' });
  useWorkbench.getState().openGuidedTutorial();
  assert.equal(await controller.handleCommand('open-settings'), true);
  assert.equal(useWorkbench.getState().tutorialActive, false);
  assert.equal(useWorkbench.getState().route, 'aux');
});

function makeTestCanvasNode(id: string): WorkbenchNode {
  return {
    id,
    type: 'card',
    position: { x: 100, y: 120 },
    data: {
      kind: 'note',
      title: `Node ${id}`,
      body: 'Test content',
      archived: false,
    },
  } as unknown as WorkbenchNode;
}

test('undo/redo mutates canvas graph history only on active writable Canvas Mode with non-editable non-iframe focus, otherwise delegates to native webContents fallback', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let workbenchActive = true;
  let openWorkbenchCalls = 0;

  const nodeA = makeTestCanvasNode('n-undo-1');
  const seedUndoableCanvas = (overrides: Record<string, unknown> = {}) => {
    resetWorkbenchForMenuTest({
      route: 'canvas',
      readOnly: false,
      recordPresentation: false,
      tutorialActive: false,
      nodes: [nodeA],
      edges: [],
      history: recordHistory(emptyHistory(), { nodes: [], edges: [] }),
      ...overrides,
    });
  };

  let activeEl: unknown = null;
  let shadowDialogOpen = false;
  const origDocument = globalThis.document;
  (globalThis as Record<string, unknown>).document = {
    get activeElement() {
      return activeEl;
    },
    querySelector: () => null,
    querySelectorAll: (selector: string) => (
      selector.includes('data-native-workbench')
        ? [{ shadowRoot: { querySelector: (sel: string) => (sel === 'dialog[open]' && shadowDialogOpen ? {} : null) } }]
        : []
    ),
  };

  try {
    const controller = createDesktopMenuController({
      env,
      store: useWorkbench,
      presentationStore,
      hostAdapter: {
        isWorkbenchPanelActive: () => workbenchActive,
        openWorkbench: () => { openWorkbenchCalls += 1; },
      },
    });

    // 1. Active writable Canvas Mode + non-editable canvas node focus inside Shadow DOM -> canvas undo/redo
    seedUndoableCanvas();
    const canvasCardDiv = { tagName: 'DIV', isContentEditable: false, getAttribute: () => null };
    activeEl = { tagName: 'DIV', shadowRoot: { activeElement: canvasCardDiv } };

    assert.equal(await controller.handleCommand('undo'), true);
    assert.equal(useWorkbench.getState().nodes.length, 0);
    assert.equal(useWorkbench.getState().history.redoStack.length, 1);
    assert.deepEqual(fakeMenu.fallbackActions, []);

    assert.equal(await controller.handleCommand('redo'), true);
    assert.equal(useWorkbench.getState().nodes.length, 1);
    assert.equal(useWorkbench.getState().nodes[0].id, 'n-undo-1');
    assert.deepEqual(fakeMenu.fallbackActions, []);

    // 2. Editable controls across light DOM and nested Shadow DOM -> native fallback, canvas untouched
    const editableTargets: Array<[string, unknown]> = [
      ['light INPUT', { tagName: 'INPUT', getAttribute: () => null }],
      ['shadow TEXTAREA', { tagName: 'DIV', shadowRoot: { activeElement: { tagName: 'TEXTAREA', getAttribute: () => null } } }],
      ['shadow SELECT', { tagName: 'DIV', shadowRoot: { activeElement: { tagName: 'SELECT', getAttribute: () => null } } }],
      ['contenteditable=true', { tagName: 'DIV', isContentEditable: false, getAttribute: (n: string) => (n === 'contenteditable' ? 'true' : null) }],
      ['contenteditable=plaintext-only', { tagName: 'DIV', isContentEditable: false, getAttribute: (n: string) => (n === 'contenteditable' ? 'plaintext-only' : null) }],
      ['role=textbox inside nested shadow', {
        tagName: 'DIV',
        shadowRoot: {
          activeElement: {
            tagName: 'SECTION',
            shadowRoot: {
              activeElement: { tagName: 'DIV', getAttribute: (n: string) => (n === 'role' ? 'textbox' : null) },
            },
          },
        },
      }],
    ];

    for (const [label, target] of editableTargets) {
      seedUndoableCanvas();
      fakeMenu.fallbackActions.length = 0;
      activeEl = target;
      assert.equal(await controller.handleCommand('undo'), true, `expected undo fallback for ${label}`);
      assert.equal(await controller.handleCommand('redo'), true, `expected redo fallback for ${label}`);
      assert.equal(useWorkbench.getState().nodes.length, 1, `canvas must stay untouched for ${label}`);
      assert.deepEqual(fakeMenu.fallbackActions, ['undo', 'redo'], `expected native fallback for ${label}`);
    }

    // 3. Opaque-origin Domain Pack isolated panel <iframe sandbox="allow-scripts"> inside ShadowRoot -> native fallback
    seedUndoableCanvas();
    fakeMenu.fallbackActions.length = 0;
    const opaqueIframe = {
      tagName: 'IFRAME',
      getAttribute: (name: string) => (name === 'sandbox' ? 'allow-scripts' : null),
      get contentDocument() {
        throw new Error('SecurityError: opaque origin');
      },
    };
    activeEl = { tagName: 'DIV', shadowRoot: { activeElement: opaqueIframe } };
    assert.equal(await controller.handleCommand('undo'), true);
    assert.equal(await controller.handleCommand('redo'), true);
    assert.equal(useWorkbench.getState().nodes.length, 1);
    assert.deepEqual(fakeMenu.fallbackActions, ['undo', 'redo']);

    // 4. Open blocking modal <dialog open> -> native fallback even when non-editable button is focused
    seedUndoableCanvas();
    fakeMenu.fallbackActions.length = 0;
    activeEl = { tagName: 'BUTTON', getAttribute: () => null };
    shadowDialogOpen = true;
    assert.equal(await controller.handleCommand('undo'), true);
    assert.equal(await controller.handleCommand('redo'), true);
    assert.equal(useWorkbench.getState().nodes.length, 1);
    assert.deepEqual(fakeMenu.fallbackActions, ['undo', 'redo']);
    shadowDialogOpen = false;

    // 5. Non-canvas routes (session / aux / extension ledger) -> native fallback, canvas untouched
    activeEl = canvasCardDiv;
    for (const route of ['session', 'aux', 'domain:custom-ledger'] as const) {
      seedUndoableCanvas({ route });
      fakeMenu.fallbackActions.length = 0;
      assert.equal(await controller.handleCommand('undo'), true, `expected undo fallback on route ${route}`);
      assert.equal(await controller.handleCommand('redo'), true, `expected redo fallback on route ${route}`);
      assert.equal(useWorkbench.getState().nodes.length, 1);
      assert.deepEqual(fakeMenu.fallbackActions, ['undo', 'redo']);
    }

    // 6. Non-workbench host panel active -> native fallback without calling openWorkbench()
    seedUndoableCanvas({ route: 'canvas' });
    fakeMenu.fallbackActions.length = 0;
    workbenchActive = false;
    assert.equal(await controller.handleCommand('undo'), true);
    assert.equal(useWorkbench.getState().nodes.length, 1);
    assert.deepEqual(fakeMenu.fallbackActions, ['undo']);
    assert.equal(openWorkbenchCalls, 0);
    workbenchActive = true;

    // 7. Canvas write-locked states (readOnly, recordPresentation, tutorialActive, projectRecovery) -> native fallback
    for (const lockedOverrides of [
      { readOnly: true },
      { recordPresentation: true },
      { tutorialActive: true, readOnly: true },
      { projectRecovery: 'unreadable' },
    ]) {
      seedUndoableCanvas(lockedOverrides);
      fakeMenu.fallbackActions.length = 0;
      assert.equal(await controller.handleCommand('undo'), true);
      assert.equal(useWorkbench.getState().nodes.length, 1);
      assert.deepEqual(fakeMenu.fallbackActions, ['undo']);
    }
  } finally {
    if (origDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = origDocument;
    }
  }
});

test('quick-search reuses single cross-mode semantics (Canvas quick search vs sidebar search) and suppresses on blocking modal', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let workbenchActive = true;
  let openWorkbenchCalls = 0;
  let modalOpen = false;
  let sidebarSearchCalls = 0;
  const dispatchedEvents: string[] = [];

  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      dispatchEvent(event: { type?: string }) {
        dispatchedEvents.push(String(event?.type ?? ''));
        return true;
      },
    },
  });
  const offSearch = subscribeSidebarSearchFocus(() => {
    sidebarSearchCalls += 1;
  });

  try {
    const controller = createDesktopMenuController({
      env,
      store: useWorkbench,
      presentationStore,
      hostAdapter: {
        isWorkbenchPanelActive: () => workbenchActive,
        openWorkbench: () => { openWorkbenchCalls += 1; },
      },
      hasOpenModal: () => modalOpen,
    });

    // 1. Canvas Mode + active workbench -> dispatches wb-open-quick-search
    resetWorkbenchForMenuTest({ route: 'canvas' });
    assert.equal(await controller.handleCommand('quick-search'), true);
    assert.deepEqual(dispatchedEvents, ['wb-open-quick-search']);
    assert.equal(sidebarSearchCalls, 0);
    assert.equal(useWorkbench.getState().route, 'canvas');

    // 2. Session Mode, Settings, and Extension Panel -> focuses sidebar search without changing route
    for (const route of ['session', 'aux', 'domain:custom-ledger'] as const) {
      resetWorkbenchForMenuTest({ route });
      const beforeSidebar: number = sidebarSearchCalls;
      const beforeEvents = dispatchedEvents.length;
      assert.equal(await controller.handleCommand('quick-search'), true, `expected quick-search handled on ${route}`);
      assert.equal(sidebarSearchCalls, beforeSidebar + 1);
      assert.equal(dispatchedEvents.length, beforeEvents);
      assert.equal(useWorkbench.getState().route, route);
    }

    // 3. Inactive workbench panel (even if stored route is canvas) -> focuses shared sidebar search without yanking panel
    resetWorkbenchForMenuTest({ route: 'canvas' });
    workbenchActive = false;
    const beforeInactiveSidebar: number = sidebarSearchCalls;
    const beforeInactiveEvents = dispatchedEvents.length;
    assert.equal(await controller.handleCommand('quick-search'), true);
    assert.equal(sidebarSearchCalls, beforeInactiveSidebar + 1);
    assert.equal(dispatchedEvents.length, beforeInactiveEvents);
    assert.equal(openWorkbenchCalls, 0);
    workbenchActive = true;

    // 4. Blocking modal <dialog open> silently suppresses quick-search on both Canvas and Session routes
    modalOpen = true;
    const eventsBeforeModal = dispatchedEvents.length;
    const sidebarBeforeModal: number = sidebarSearchCalls;
    resetWorkbenchForMenuTest({ route: 'canvas' });
    assert.equal(await controller.handleCommand('quick-search'), false);
    resetWorkbenchForMenuTest({ route: 'session' });
    assert.equal(await controller.handleCommand('quick-search'), false);
    assert.equal(dispatchedEvents.length, eventsBeforeModal);
    assert.equal(sidebarSearchCalls, sidebarBeforeModal);
  } finally {
    offSearch();
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('toggle-sidebar calls hostAdapter.toggleSidebar and blocks during stagePresentation, recordPresentation, or blocking modal', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let toggleCalls = 0;
  let openWorkbenchCalls = 0;
  let modalOpen = false;

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      isWorkbenchPanelActive: () => false,
      openWorkbench: () => { openWorkbenchCalls += 1; },
      toggleSidebar: () => { toggleCalls += 1; },
    },
    hasOpenModal: () => modalOpen,
  });

  // 1. Normal Canvas/Session/Settings routes toggle sidebar without forcing openWorkbench()
  for (const route of ['canvas', 'session', 'aux'] as const) {
    resetWorkbenchForMenuTest({ route, recordPresentation: false });
    presentationStore.reset();
    const before = toggleCalls;
    assert.equal(await controller.handleCommand('toggle-sidebar'), true);
    assert.equal(toggleCalls, before + 1);
  }
  assert.equal(openWorkbenchCalls, 0);

  // 2. Guarded during recordPresentation (Canvas Read-Only Presentation)
  resetWorkbenchForMenuTest({ route: 'canvas', recordPresentation: true });
  assert.equal(await controller.handleCommand('toggle-sidebar'), false);
  assert.equal(toggleCalls, 3);

  // 3. Guarded during ADR-0022 stagePresentation (Session Mode & Extension Panel)
  resetWorkbenchForMenuTest({ route: 'session', sessionModeWorkspaceId: 'ws-1', recordPresentation: false });
  presentationStore.enterStage('ws-1', 'report-1');
  assert.equal(await controller.handleCommand('toggle-sidebar'), false);
  assert.equal(toggleCalls, 3);

  resetWorkbenchForMenuTest({ route: 'domain:custom-ledger' as unknown as 'canvas', recordPresentation: false });
  presentationStore.enterLedger('domain:custom-ledger');
  assert.equal(await controller.handleCommand('toggle-sidebar'), false);
  assert.equal(toggleCalls, 3);
  presentationStore.reset();

  // 4. Suppressed during blocking modal <dialog open>
  resetWorkbenchForMenuTest({ route: 'canvas', recordPresentation: false });
  modalOpen = true;
  assert.equal(await controller.handleCommand('toggle-sidebar'), false);
  assert.equal(toggleCalls, 3);
});

test('fit-canvas-view fits viewport only on Canvas Mode and respects blocking modals', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let openWorkbenchCalls = 0;
  let modalOpen = false;

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      isWorkbenchPanelActive: () => false,
      openWorkbench: () => { openWorkbenchCalls += 1; },
    },
    hasOpenModal: () => modalOpen,
  });

  // Canvas Mode -> brings workbench into view and increments fitRequest
  resetWorkbenchForMenuTest({ route: 'canvas', fitRequest: 5 });
  assert.equal(await controller.handleCommand('fit-canvas-view'), true);
  assert.equal(useWorkbench.getState().fitRequest, 6);
  assert.equal(openWorkbenchCalls, 1);

  // Non-canvas routes -> disabled no-op
  for (const route of ['session', 'aux', 'domain:custom-ledger'] as const) {
    resetWorkbenchForMenuTest({ route, fitRequest: 6 });
    assert.equal(await controller.handleCommand('fit-canvas-view'), false, `expected fit-canvas-view disabled on ${route}`);
    assert.equal(useWorkbench.getState().fitRequest, 6);
  }
  assert.equal(openWorkbenchCalls, 1);

  // Blocking modal suppresses fit-canvas-view on Canvas Mode
  resetWorkbenchForMenuTest({ route: 'canvas', fitRequest: 6 });
  modalOpen = true;
  assert.equal(await controller.handleCommand('fit-canvas-view'), false);
  assert.equal(useWorkbench.getState().fitRequest, 6);
});

test('toggle-presentation independently toggles Canvas recordPresentation (with fit on enter) vs Session/Extension ADR-0022 Presentation Mode, and disables on Settings/Tutorial', async () => {
  const presentationStore = createPresentationModeStore();
  const stageStore = createSessionStageStore();
  const panelCoordinator = createWorkbenchPanelCoordinator({
    workbenchStore: useWorkbench,
    stageStore,
    presentationStore,
  });
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let modalOpen = false;
  let openWorkbenchCalls = 0;

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    panelCoordinator,
    hostAdapter: {
      openWorkbench: () => { openWorkbenchCalls += 1; },
    },
    hasOpenModal: () => modalOpen,
  });

  const stop = controller.start();
  try {
    // 1. Canvas Mode: toggles recordPresentation and calls requestFit() on enter only
    resetWorkbenchForMenuTest({ route: 'canvas', recordPresentation: false, fitRequest: 2 });
    assert.equal(await controller.handleCommand('toggle-presentation'), true);
    assert.equal(useWorkbench.getState().recordPresentation, true);
    assert.equal(useWorkbench.getState().fitRequest, 3);
    assert.equal(presentationStore.getSnapshot().active, false);
    assert.equal(fakeMenu.syncedStates.at(-1)?.recordPresentation, true);
    assert.equal(fakeMenu.syncedStates.at(-1)?.stagePresentation, false);
    assert.equal(openWorkbenchCalls, 1);

    assert.equal(await controller.handleCommand('toggle-presentation'), true);
    assert.equal(useWorkbench.getState().recordPresentation, false);
    assert.equal(useWorkbench.getState().fitRequest, 3, 'exiting recordPresentation must not trigger extra fit');
    assert.equal(fakeMenu.syncedStates.at(-1)?.recordPresentation, false);

    // Works on genuine read-only canvas snapshot (non-tutorial)
    resetWorkbenchForMenuTest({ route: 'canvas', readOnly: true, tutorialActive: false, recordPresentation: false, fitRequest: 3 });
    assert.equal(await controller.handleCommand('toggle-presentation'), true);
    assert.equal(useWorkbench.getState().recordPresentation, true);
    assert.equal(useWorkbench.getState().fitRequest, 4);
    useWorkbench.getState().setRecordPresentation(false);

    // 2. Session Mode: respects empty-stage guard before entering ADR-0022 Stage Presentation Mode
    resetWorkbenchForMenuTest({ route: 'session', sessionModeWorkspaceId: 'ws-stage', recordPresentation: false });
    assert.equal(await controller.handleCommand('toggle-presentation'), false, 'empty stage must refuse Stage Presentation entry');
    assert.equal(presentationStore.getSnapshot().active, false);
    assert.equal(useWorkbench.getState().recordPresentation, false);

    // Populate a ready report card on ws-stage -> enter and exit Stage Presentation Mode
    const wsKey = stageWorkspaceKey('ws-stage');
    const slice = createEmptyWorkspaceStageSlice();
    slice.cards = [
      {
        id: 'report-1',
        title: 'Summary Report',
        category: 'summary',
        source: 'builtin',
        status: 'ready',
        activeFilters: {},
      } as unknown as (typeof slice.cards)[number],
    ];
    stageStore.setState({ byWorkspace: { [wsKey]: slice } });

    assert.equal(await controller.handleCommand('toggle-presentation'), true);
    assert.equal(presentationStore.getSnapshot().active, true);
    assert.equal(presentationStore.getSnapshot().kind, 'stage');
    assert.equal(presentationStore.getSnapshot().reportId, 'report-1');
    assert.equal(useWorkbench.getState().recordPresentation, false);
    assert.equal(fakeMenu.syncedStates.at(-1)?.stagePresentation, true);
    assert.equal(fakeMenu.syncedStates.at(-1)?.recordPresentation, false);

    assert.equal(await controller.handleCommand('toggle-presentation'), true);
    assert.equal(presentationStore.getSnapshot().active, false);
    assert.equal(fakeMenu.syncedStates.at(-1)?.stagePresentation, false);

    // 3. Domain Pack Extension Panel route: toggles ledger presentation independently
    resetWorkbenchForMenuTest({ route: 'domain:custom-ledger' as unknown as 'canvas', recordPresentation: false });
    assert.equal(await controller.handleCommand('toggle-presentation'), true);
    assert.equal(presentationStore.getSnapshot().active, true);
    assert.equal(presentationStore.getSnapshot().kind, 'ledger');
    assert.equal(presentationStore.getSnapshot().route, 'domain:custom-ledger');
    assert.equal(useWorkbench.getState().recordPresentation, false);
    assert.equal(fakeMenu.syncedStates.at(-1)?.route, 'ledger');
    assert.equal(fakeMenu.syncedStates.at(-1)?.stagePresentation, true);

    assert.equal(await controller.handleCommand('toggle-presentation'), true);
    assert.equal(presentationStore.getSnapshot().active, false);
    assert.equal(fakeMenu.syncedStates.at(-1)?.stagePresentation, false);

    // 4. Settings (aux) route -> disabled
    resetWorkbenchForMenuTest({ route: 'aux', recordPresentation: false });
    assert.equal(await controller.handleCommand('toggle-presentation'), false);
    assert.equal(useWorkbench.getState().recordPresentation, false);
    assert.equal(presentationStore.getSnapshot().active, false);

    // 5. Guided Tutorial -> disabled
    resetWorkbenchForMenuTest({ route: 'canvas', readOnly: false, tutorialActive: false, recordPresentation: false });
    useWorkbench.getState().openGuidedTutorial();
    assert.equal(await controller.handleCommand('toggle-presentation'), false);
    assert.equal(useWorkbench.getState().tutorialActive, true);
    assert.equal(useWorkbench.getState().recordPresentation, false);

    // 6. Blocking modal suppresses toggle-presentation
    resetWorkbenchForMenuTest({ route: 'canvas', recordPresentation: false });
    modalOpen = true;
    assert.equal(await controller.handleCommand('toggle-presentation'), false);
    assert.equal(useWorkbench.getState().recordPresentation, false);
  } finally {
    stop();
  }
});

test('controller gates import-reference-sources strictly to writable active Canvas Mode and suppresses when blocked', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  const emitted: OpenImportMaterialsEventDetail[] = [];
  const offImport = env.events.onOpenImportMaterials((detail) => emitted.push(detail));

  let workbenchActive = true;
  let openWorkbenchCalls = 0;
  let modalOpen = false;

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      isWorkbenchPanelActive: () => workbenchActive,
      openWorkbench: () => {
        openWorkbenchCalls += 1;
        workbenchActive = true;
      },
    },
    hasOpenModal: () => modalOpen,
  });

  try {
    // Writable active Canvas Mode emits typed import-materials event
    resetWorkbenchForMenuTest({ route: 'canvas', readOnly: false, recordPresentation: false });
    assert.equal(await controller.handleCommand('import-reference-sources'), true);
    assert.deepEqual(emitted, [{ position: { x: 160, y: 120 } }]);
    assert.equal(openWorkbenchCalls, 0);

    // Non-canvas routes must NEVER trigger import or yank user back to Canvas
    for (const route of ['session', 'aux', 'domain:custom-ledger'] as const) {
      resetWorkbenchForMenuTest({ route: route as unknown as 'canvas', readOnly: false });
      assert.equal(await controller.handleCommand('import-reference-sources'), false);
      assert.equal(useWorkbench.getState().route, route);
    }

    // Unmounted workbench panel must NOT yank user back to Canvas
    resetWorkbenchForMenuTest({ route: 'canvas', readOnly: false });
    workbenchActive = false;
    assert.equal(await controller.handleCommand('import-reference-sources'), false);
    assert.equal(openWorkbenchCalls, 0);
    workbenchActive = true;

    // Read-only, recordPresentation, tutorialActive, projectRecovery, not-ready, and open modal all block
    for (const overrides of [
      { readOnly: true, tutorialActive: false, source: 'share' },
      { recordPresentation: true },
      { tutorialActive: true, readOnly: true },
      { projectRecovery: 'unreadable' },
      { ready: false },
    ]) {
      resetWorkbenchForMenuTest({ route: 'canvas', ...overrides });
      assert.equal(await controller.handleCommand('import-reference-sources'), false);
    }

    resetWorkbenchForMenuTest({ route: 'canvas', readOnly: false });
    modalOpen = true;
    assert.equal(await controller.handleCommand('import-reference-sources'), false);

    assert.equal(emitted.length, 1, 'blocked invocations must never emit open-import-materials');
  } finally {
    offImport();
  }
});

test('controller handles import-domain-pack by mounting workbench, auto-exiting guided tutorial, and navigating to Settings desktop-domain-packs', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let workbenchActive = false;
  let openWorkbenchCalls = 0;

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      isWorkbenchPanelActive: () => workbenchActive,
      openWorkbench: () => {
        openWorkbenchCalls += 1;
        workbenchActive = true;
      },
    },
    hasOpenModal: () => false,
  });

  // 1. Unmounted workbench -> opens workbench and navigates to Settings -> desktop-domain-packs
  resetWorkbenchForMenuTest({ route: 'session', readOnly: false });
  assert.equal(await controller.handleCommand('import-domain-pack'), true);
  assert.equal(openWorkbenchCalls, 1);
  assert.equal(workbenchActive, true);
  assert.equal(useWorkbench.getState().route, 'aux');
  assert.equal(useWorkbench.getState().settingsCategory, 'packs');
  assert.equal(useWorkbench.getState().settingsActiveSection, 'desktop-domain-packs');
  assert.equal(useWorkbench.getState().settingsFocusSection, 'desktop-domain-packs');

  // 2. Guided tutorial active -> auto-exits tutorial cleanly and navigates to desktop-domain-packs
  resetWorkbenchForMenuTest({ projectId: null, route: 'canvas', readOnly: false });
  useWorkbench.getState().openGuidedTutorial();
  assert.equal(useWorkbench.getState().tutorialActive, true);
  assert.equal(useWorkbench.getState().readOnly, true);
  assert.equal(await controller.handleCommand('import-domain-pack'), true);
  assert.equal(useWorkbench.getState().tutorialActive, false);
  assert.equal(useWorkbench.getState().route, 'aux');
  assert.equal(useWorkbench.getState().settingsCategory, 'packs');
  assert.equal(useWorkbench.getState().settingsActiveSection, 'desktop-domain-packs');
  assert.equal(useWorkbench.getState().settingsFocusSection, 'desktop-domain-packs');

  // 3. Genuine readOnly snapshot -> blocked cleanly without navigating
  resetWorkbenchForMenuTest({ route: 'canvas', readOnly: true, tutorialActive: false, source: 'share' });
  const callsBeforeReadOnly = openWorkbenchCalls;
  assert.equal(await controller.handleCommand('import-domain-pack'), false);
  assert.equal(openWorkbenchCalls, callsBeforeReadOnly);
  assert.equal(useWorkbench.getState().route, 'canvas');
});

test('controller handles export-canvas-json and export-canvas-html across routes/readOnly, blocks tutorial/recovery, and gates sensitive paths behind workbench requestConfirm', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const cleanNodes: WorkbenchNode[] = [
    {
      id: 'n-clean',
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: 'Summarize RNA-seq QC',
        response: 'Relative path results/qc.tsv',
        summary: 'QC summary',
        record: null,
      } as unknown as WorkbenchNode['data'],
    },
  ];
  const env = createInMemoryHostEnvironmentPort({
    desktop: { menu: fakeMenu.bridge },
    canvasSnapshots: {
      [`${PROJECT_KEY_PREFIX}proj-1`]: { version: 2, persisted: true, state: { nodes: cleanNodes, edges: [] } },
    },
    now: () => new Date('2026-12-12T10:00:00.000Z'),
  });
  let workbenchActive = false;
  let openWorkbenchCalls = 0;

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      isWorkbenchPanelActive: () => workbenchActive,
      openWorkbench: () => {
        openWorkbenchCalls += 1;
        workbenchActive = true;
      },
    },
    hasOpenModal: () => false,
  });

  // 1. Export allowed in Session Mode (even when workbench panel starts unmounted) without changing route
  resetWorkbenchForMenuTest({ route: 'session', locale: 'zh', nodes: cleanNodes, edges: [] });
  assert.equal(await controller.handleCommand('export-canvas-json'), true);
  assert.equal(openWorkbenchCalls, 1);
  assert.equal(useWorkbench.getState().route, 'session');
  assert.equal(env.downloads.length, 1);
  assert.equal(env.downloads[0].filename, 'phytory-canvas-2026-12-12.json');
  assert.equal((JSON.parse(env.downloads[0].text) as { graph: { persisted?: boolean } }).graph.persisted, true);
  assert.equal(useWorkbench.getState().toasts[0]?.kind, 'success');
  assert.match(useWorkbench.getState().toasts[0]?.text ?? '', /JSON/);

  // 2. Export allowed in genuine readOnly snapshot and in English locale
  resetWorkbenchForMenuTest({
    route: 'canvas',
    locale: 'en',
    readOnly: true,
    tutorialActive: false,
    source: 'share',
    projectId: null,
    projectName: 'Shared Snapshot',
    nodes: cleanNodes,
    edges: [],
  });
  assert.equal(await controller.handleCommand('export-canvas-html'), true);
  assert.equal(env.downloads.length, 2);
  assert.equal(env.downloads[1].filename, 'phytory-canvas-2026-12-12.html');
  assert.equal(env.downloads[1].mimeType, 'text/html');
  assert.equal(useWorkbench.getState().toasts[0]?.kind, 'success');
  assert.match(useWorkbench.getState().toasts[0]?.text ?? '', /Exported canvas HTML/i);

  // 3. Export blocked in tutorialActive, projectRecovery, or unloaded/no active canvas
  for (const blockedState of [
    { tutorialActive: true, readOnly: true },
    { projectRecovery: 'unreadable' },
    { source: null, projectId: null },
    { source: 'project', projectId: null },
    { ready: false },
  ]) {
    resetWorkbenchForMenuTest({ route: 'canvas', nodes: cleanNodes, edges: [], ...blockedState });
    assert.equal(await controller.handleCommand('export-canvas-json'), false);
    assert.equal(await controller.handleCommand('export-canvas-html'), false);
  }
  assert.equal(env.downloads.length, 2);

  // 4. Sensitive local path triggers standard workbench requestConfirm boundary confirmation
  const leakyNodes: WorkbenchNode[] = [
    {
      id: 'n-sensitive',
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: 'Inspect /Users/operator/lab/raw.csv',
        response: 'Parsed from /Users/operator/lab/raw.csv',
        summary: 'From /Users/operator/lab/raw.csv',
        record: null,
      } as unknown as WorkbenchNode['data'],
    },
  ];
  resetWorkbenchForMenuTest({
    route: 'aux',
    locale: 'zh',
    source: 'share',
    readOnly: true,
    projectId: null,
    projectName: 'Leaky Canvas',
    nodes: leakyNodes,
    edges: [],
  });

  // 4a. JSON export -> cancel aborts download and notifies user
  const cancelJsonPromise = controller.handleCommand('export-canvas-json');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.notEqual(useWorkbench.getState().confirmRequest, null);
  assert.equal(useWorkbench.getState().confirmRequest?.defaultFocus, 'cancel');
  assert.match(useWorkbench.getState().confirmRequest?.title ?? '', /JSON/);
  // While confirmRequest is open, another menu command is suppressed
  assert.equal(await controller.handleCommand('open-settings'), false);
  useWorkbench.getState().resolveConfirm(false);
  assert.equal(await cancelJsonPromise, false);
  assert.equal(env.downloads.length, 2, 'canceling boundary confirmation must abort JSON download');
  assert.equal(useWorkbench.getState().toasts[0]?.kind, 'info');

  // 4b. JSON export -> confirm downloads unrewritten JSON and shows success toast
  const confirmJsonPromise = controller.handleCommand('export-canvas-json');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.notEqual(useWorkbench.getState().confirmRequest, null);
  useWorkbench.getState().resolveConfirm(true);
  assert.equal(await confirmJsonPromise, true);
  assert.equal(env.downloads.length, 3);
  assert.match(env.downloads[2].text, /\/Users\/operator\/lab\/raw\.csv/);
  assert.equal(useWorkbench.getState().toasts[0]?.kind, 'success');

  // 4c. HTML export -> cancel blocks download, confirm completes HTML download
  const cancelHtmlPromise = controller.handleCommand('export-canvas-html');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.notEqual(useWorkbench.getState().confirmRequest, null);
  assert.match(useWorkbench.getState().confirmRequest?.title ?? '', /HTML/);
  useWorkbench.getState().resolveConfirm(false);
  assert.equal(await cancelHtmlPromise, false);
  assert.equal(env.downloads.length, 3);

  const confirmHtmlPromise = controller.handleCommand('export-canvas-html');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.notEqual(useWorkbench.getState().confirmRequest, null);
  useWorkbench.getState().resolveConfirm(true);
  assert.equal(await confirmHtmlPromise, true);
  assert.equal(env.downloads.length, 4);
  assert.equal(env.downloads[3].mimeType, 'text/html');
  assert.match(env.downloads[3].text, /\/Users\/operator\/lab\/raw\.csv/);
  assert.equal(useWorkbench.getState().toasts[0]?.kind, 'success');
});

test('unmounted fit-canvas-view and canvas toggle-presentation preserve unhandled fitRequest across CanvasRoute mount/init without re-fitting on unrelated remounts', async () => {
  const presentationStore = createPresentationModeStore();
  const fakeMenu = makeFakeDesktopMenuBridge();
  const env = createInMemoryHostEnvironmentPort({ desktop: { menu: fakeMenu.bridge } });
  let workbenchActive = false;
  let openWorkbenchCalls = 0;

  const controller = createDesktopMenuController({
    env,
    store: useWorkbench,
    presentationStore,
    hostAdapter: {
      isWorkbenchPanelActive: () => workbenchActive,
      openWorkbench: () => {
        openWorkbenchCalls += 1;
        workbenchActive = true;
      },
    },
    hasOpenModal: () => false,
  });

  // 1. Trigger fit-canvas-view while workbench panel is unmounted and viewport was previously restored
  resetWorkbenchForMenuTest({
    route: 'canvas',
    restoredViewport: true,
    recordPresentation: false,
    fitRequest: 5,
    fitHandledNonce: 5,
  });
  assert.equal(await controller.handleCommand('fit-canvas-view'), true);
  assert.equal(openWorkbenchCalls, 1);
  assert.equal(useWorkbench.getState().fitRequest, 6);
  assert.equal(useWorkbench.getState().fitHandledNonce, 5);

  // Simulate CanvasRoute mounting and initializing React Flow with restoredViewport: true
  let fitCalls = 0;
  let cameraReadyCalls = 0;
  applyCanvasCameraInit({
    state: useWorkbench.getState(),
    restoredViewport: true,
    markFitHandled: useWorkbench.getState().markFitHandled,
    fitAll: () => { fitCalls += 1; },
    setCameraReady: () => { cameraReadyCalls += 1; },
  });
  assert.equal(fitCalls, 1, 'pending pre-mount fit-canvas-view must execute on CanvasRoute init even with restoredViewport');
  assert.equal(cameraReadyCalls, 0);
  assert.equal(useWorkbench.getState().fitHandledNonce, 6);

  // Unrelated remount after fit was already handled must NOT re-trigger fitAll
  applyCanvasCameraInit({
    state: useWorkbench.getState(),
    restoredViewport: true,
    markFitHandled: useWorkbench.getState().markFitHandled,
    fitAll: () => { fitCalls += 1; },
    setCameraReady: () => { cameraReadyCalls += 1; },
  });
  assert.equal(fitCalls, 1, 'already-handled fitRequest must not re-fire on unrelated remount');
  assert.equal(cameraReadyCalls, 1);

  // 2. Trigger canvas toggle-presentation (entering recordPresentation) while unmounted
  workbenchActive = false;
  assert.equal(await controller.handleCommand('toggle-presentation'), true);
  assert.equal(openWorkbenchCalls, 2);
  assert.equal(useWorkbench.getState().recordPresentation, true);
  assert.equal(useWorkbench.getState().fitRequest, 7);
  assert.equal(useWorkbench.getState().fitHandledNonce, 6);

  applyCanvasCameraInit({
    state: useWorkbench.getState(),
    restoredViewport: true,
    markFitHandled: useWorkbench.getState().markFitHandled,
    fitAll: () => { fitCalls += 1; },
    setCameraReady: () => { cameraReadyCalls += 1; },
  });
  assert.equal(fitCalls, 2, 'pending pre-mount recordPresentation fit must execute on CanvasRoute init');
  assert.equal(useWorkbench.getState().fitHandledNonce, 7);

  // markFitHandled is monotonic and ignores older nonces
  useWorkbench.getState().markFitHandled(2);
  assert.equal(useWorkbench.getState().fitHandledNonce, 7);

  // Exiting recordPresentation leaves no pending fit, so subsequent remount keeps restoredViewport
  assert.equal(await controller.handleCommand('toggle-presentation'), true);
  assert.equal(useWorkbench.getState().recordPresentation, false);
  assert.equal(useWorkbench.getState().fitRequest, 7);
  applyCanvasCameraInit({
    state: useWorkbench.getState(),
    restoredViewport: true,
    markFitHandled: useWorkbench.getState().markFitHandled,
    fitAll: () => { fitCalls += 1; },
    setCameraReady: () => { cameraReadyCalls += 1; },
  });
  assert.equal(fitCalls, 2);
  assert.equal(cameraReadyCalls, 2);
});
