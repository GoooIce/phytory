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
import { createInMemoryHostEnvironmentPort } from './host-environment-port.ts';
import { createPresentationModeStore } from './isolated-panel-coordinator.ts';
import { useWorkbench } from '../store.ts';
import { emptyHistory } from './history.ts';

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
