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
import { PROJECT_KEY_PREFIX, type WorkbenchNode } from './model.ts';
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

test('controller gates import-reference-sources strictly to writable active Canvas Mode and suppresses when blocked (T3)', async () => {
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

test('controller handles import-domain-pack by mounting workbench, auto-exiting guided tutorial, and navigating to Settings desktop-domain-packs (T3)', async () => {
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

test('controller handles export-canvas-json and export-canvas-html across routes/readOnly, blocks tutorial/recovery, and gates sensitive paths behind workbench requestConfirm (T3)', async () => {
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
