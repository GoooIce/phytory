import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  notifySidebarSessionRenamed,
  readSidebarSessionActivities,
  subscribeSidebarSessionActivities,
} from './sidebar-bridge.ts';
import {
  resolveSessionDisplayTitle,
  sessionTurnRegistry,
} from './session-turn-registry.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface SidebarScopeHarness {
  runDerivedWorkspaceContextScenario: () => Promise<{
    bridgeRetiredWorkspaceFilter: boolean;
    modeHasWorkspaceFilter: boolean;
    afterHeaderSelectCache: {
      sessionModeWorkspaceId: string | null;
      modeWorkspaceId: string | null;
      notifications: number;
    };
    afterEnterSessionFromBoundCanvas: {
      route: string;
      sessionModeWorkspaceId: string | null;
      modeWorkspaceId: string | null;
      canvasBoundBefore: string | undefined;
      canvasBoundAfter: string | undefined;
      livePhytoryWorkspaceId: string | null;
    };
    afterEnterSessionFromUnboundCanvasWithLastSessionWs: {
      route: string;
      sessionModeWorkspaceId: string | null;
    };
    afterClickWorkspaceSession: {
      route: string;
      sessionId: string | null;
      sessionModeWorkspaceId: string | null;
      modeWorkspaceId: string | null;
    };
    afterSelectOwnedSessionInPane: {
      sessionId: string | null;
      sessionModeWorkspaceId: string | null;
    };
    afterSwitchToBoundCanvas: {
      route: string;
      projectId: string | null;
      modeWorkspaceId: string | null;
      boundProjectWorkspace: string | undefined;
    };
  }>;
  runCanvasInheritanceScenario: () => Promise<{
    newCanvasId: string | null;
    newCanvasBinding: string | undefined;
    newCanvasLiveWorkspace: string | null;
    newCanvasSnapshotWorkspace: string | null | undefined;
    existingCanvasBindingAfterCreate: string | undefined;
    newCanvasBindingAfterSessionSwitch: string | undefined;
    unmountedCanvasId: string | null;
    unmountedCanvasBinding: string | undefined;
    defaultFallbackCanvasId: string | null;
    defaultFallbackCanvasBinding: string | undefined;
    createdSessionWorkspaceId: string | null;
  }>;
  runMoveCanvasToWorkspaceScenario: () => Promise<{
    rejectEmptyOk: boolean;
    rejectUnregisteredOk: boolean;
    moveActiveOk: boolean;
    moveActiveChanged: boolean;
    liveWsAfterMove: string | null;
    epochBumped: boolean;
    moveInactiveOk: boolean;
    epochStableOnInactive: boolean;
    notifyCount: number;
    activeSnapWs: string | null | undefined;
    inactiveSnapWs: string | null | undefined;
  }>;
  runBridgeExtensionsAndSettingsScenario: () => Promise<{
    openSettingsResult: boolean;
    modeRightAfterOpenSettings: {
      route: string;
      settingsCategory: string | null;
      settingsSection: string | null;
    };
    modeAfterClearFocusSection: {
      route: string;
      settingsCategory: string | null;
      settingsSection: string | null;
    };
    modeAfterCategoryChange: {
      route: string;
      settingsCategory: string | null;
      settingsSection: string | null;
    };
    modeAfterLeaveSettings: {
      route: string;
      settingsCategory: string | null;
      settingsSection: string | null;
    };
    domainPackHealthRetired: boolean;
  }>;
  runSidebarWorkspaceInitPreserveBindingScenario: () => Promise<{
    afterSidebarCreate: {
      status: string;
      createdWorkspaceId: string | null;
      sessionModeWorkspaceId: string | null;
      canvasBinding: string | undefined;
      phytoryWorkspaceId: string | null;
      projectCount: number;
    };
    afterSidebarCreateOnEmptyCorpus: {
      status: string;
      createdWorkspaceId: string | null;
      sessionModeWorkspaceId: string | null;
      projectCount: number;
      source: string | null;
    };
    afterSidebarReadOnly: {
      status: string;
    };
    afterHeaderCreate: {
      status: string;
      createdWorkspaceId: string | null;
      canvasBinding: string | undefined;
      phytoryWorkspaceId: string | null;
    };
    afterUngroupedAdopt: {
      status: string;
      createdWorkspaceId: string | null;
      canvasBinding: string | undefined;
      phytoryWorkspaceId: string | null;
      ungroupedReadOnly: boolean;
    };
  }>;
  runSidebarCollapsedBridgeScenario: () => {
    initialBridge: boolean;
    initialStore: boolean;
    afterRedundantFalse: boolean[];
    collapsedBridge: boolean;
    collapsedStore: boolean;
    afterRedundantTrue: boolean[];
    expandedBridge: boolean;
    expandedStore: boolean;
    afterUnsubscribeObserved: boolean[];
    finalCollapsed: boolean;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<SidebarScopeHarness>({
    resolveDir,
    sourcefile: 'sidebar-bridge-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { WorkbenchApp } from '../App.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { addLocalWorkspaceViaNativePicker, sidebarBridge } from './sidebar-bridge.ts';
      import {
        clearDomainExtensions,
        registerDomainExtension,
      } from './domain-extensions.ts';
      import {
        rememberCanvasWorkspace,
        resolveCanvasWorkspaceBinding,
      } from './canvas-workspace-selection.ts';
      import { emptyHistory } from './history.ts';
      import { createSharedCanvasesHandler } from '../../dsh/shared-canvases.mjs';
      import { mkdtempSync, rmSync } from 'node:fs';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';

      function setupBrowserMock(workspaces) {
        const store = new Map();
        const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        const origFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');

        const storage = {
          getItem: (k) => store.get(k) ?? null,
          setItem: (k, v) => { store.set(k, String(v)); },
          removeItem: (k) => { store.delete(k); },
          key: (i) => [...store.keys()][i] ?? null,
          get length() { return store.size; },
        };

        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { title: '', body: {} } });
        Object.defineProperty(globalThis, 'fetch', {
          configurable: true,
          value: async () => ({ ok: true, status: 200, async json() { return {}; } }),
        });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            localStorage: storage,
            location: { href: 'http://127.0.0.1:3089/', origin: 'http://127.0.0.1:3089', search: '', hash: '' },
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => true,
            __dshThoughtDagHost: {
              researchMaterials: {
                listWorkspaces: () => workspaces,
                getWorkspacesState: () => ({ phase: 'ready', items: workspaces }),
                subscribeWorkspaces: () => () => {},
              },
            },
          },
        });

        return {
          restore() {
            if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
            else Reflect.deleteProperty(globalThis, 'window');
            if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
            else Reflect.deleteProperty(globalThis, 'localStorage');
            if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
            else Reflect.deleteProperty(globalThis, 'document');
            if (origFetch) Object.defineProperty(globalThis, 'fetch', origFetch);
            else Reflect.deleteProperty(globalThis, 'fetch');
          },
        };
      }

      export async function runDerivedWorkspaceContextScenario() {
        const workspaces = [
          { workspaceId: 'ws-perf', title: '实验性能分析', path: '/tmp/ws-perf', sessionIds: ['sess-perf-1'] },
          { workspaceId: 'ws-cache', title: '缓存预热对照', path: '/tmp/ws-cache', sessionIds: ['sess-cache-2'] },
        ];
        const mock = setupBrowserMock(workspaces);
        try {
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            projectId: 'proj-bound',
            projectName: '延迟排查｜根因定位',
            phytoryWorkspaceId: 'ws-perf',
            route: 'session',
            sessionModeWorkspaceId: null,
            projects: [
              { id: 'proj-bound', name: '延迟排查｜根因定位', archived: false, updatedAt: 200 },
              { id: 'proj-unbound', name: '临时草稿｜未绑定', archived: false, updatedAt: 100 },
            ],
            history: emptyHistory(),
          });

          rememberCanvasWorkspace('proj-bound', 'ws-perf');
          rememberCanvasWorkspace('proj-unbound', '');

          const bridgeRetiredWorkspaceFilter = !('setWorkspaceFilter' in sidebarBridge);
          const modeHasWorkspaceFilter = 'workspaceFilter' in sidebarBridge.readWorkbenchMode();

          let notifications = 0;
          const off = sidebarBridge.subscribeWorkbenchMode(() => { notifications += 1; });

          // 1. Session Mode header selects ws-cache -> updates sessionModeWorkspaceId and notifies sidebar
          useWorkbench.getState().setSessionModeWorkspace('ws-cache');
          const afterHeaderSelectCache = {
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            modeWorkspaceId: sidebarBridge.readWorkbenchMode().workspaceId,
            notifications,
          };

          // 2. Entering Session Mode from a canvas owned by ws-perf derives ws-perf directly from the canvas without mutating bindings
          sidebarBridge.openCanvas();
          const canvasBoundBefore = resolveCanvasWorkspaceBinding('proj-bound', [], []).workspaceId;
          useWorkbench.getState().enterSessionMode();
          const canvasBoundAfter = resolveCanvasWorkspaceBinding('proj-bound', [], []).workspaceId;
          const afterEnterSessionFromBoundCanvas = {
            route: useWorkbench.getState().route,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            modeWorkspaceId: sidebarBridge.readWorkbenchMode().workspaceId,
            canvasBoundBefore,
            canvasBoundAfter,
            livePhytoryWorkspaceId: useWorkbench.getState().phytoryWorkspaceId,
          };

          // 3. Entering Session Mode from an ungrouped canvas falls back to last active session workspace
          useWorkbench.setState({
            route: 'canvas',
            projectId: 'proj-unbound',
            phytoryWorkspaceId: null,
            sessionModeWorkspaceId: 'ws-cache',
          });
          useWorkbench.getState().enterSessionMode();
          const afterEnterSessionFromUnboundCanvasWithLastSessionWs = {
            route: useWorkbench.getState().route,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
          };

          // 4. Clicking a session belonging to ws-cache sets active session workspace to ws-cache
          sidebarBridge.openSessionMode('sess-cache-2', { workspaceId: 'ws-cache' });
          const afterClickWorkspaceSession = {
            route: useWorkbench.getState().route,
            sessionId: useWorkbench.getState().sessionModeSessionId,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            modeWorkspaceId: sidebarBridge.readWorkbenchMode().workspaceId,
          };

          // 5. Selecting a session owned by ws-perf inside SessionChatPane derives ws-perf
          useWorkbench.getState().setSessionModeSession('sess-perf-1');
          const afterSelectOwnedSessionInPane = {
            sessionId: useWorkbench.getState().sessionModeSessionId,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
          };

          // 6. Opening a bound canvas exposes that canvas's owning workspace via readWorkbenchMode().workspaceId
          useWorkbench.setState({
            source: 'project',
            projectId: 'proj-bound',
            phytoryWorkspaceId: 'ws-perf',
            sessionModeWorkspaceId: 'ws-cache',
          });
          await sidebarBridge.switchProject('proj-bound');
          const afterSwitchToBoundCanvas = {
            route: useWorkbench.getState().route,
            projectId: useWorkbench.getState().projectId,
            modeWorkspaceId: sidebarBridge.readWorkbenchMode().workspaceId,
            boundProjectWorkspace: resolveCanvasWorkspaceBinding('proj-bound', [], []).workspaceId,
          };

          off();
          resetWorkbenchStore();

          return {
            bridgeRetiredWorkspaceFilter,
            modeHasWorkspaceFilter,
            afterHeaderSelectCache,
            afterEnterSessionFromBoundCanvas,
            afterEnterSessionFromUnboundCanvasWithLastSessionWs,
            afterClickWorkspaceSession,
            afterSelectOwnedSessionInPane,
            afterSwitchToBoundCanvas,
          };
        } finally {
          mock.restore();
        }
      }

      export async function runCanvasInheritanceScenario() {
        const tempRoot = mkdtempSync(join(tmpdir(), 'sidebar-canvas-inherit-'));
        const sharedFile = join(tempRoot, 'canvases.json');
        const sharedHandler = createSharedCanvasesHandler({ file: sharedFile });
        const workspaces = [
          { workspaceId: 'ws-perf', title: '实验性能分析', path: '/tmp/ws-perf', sessionIds: [] },
          { workspaceId: 'ws-cache', title: '缓存预热对照', path: '/tmp/ws-cache', sessionIds: [] },
        ];
        const mock = setupBrowserMock(workspaces);
        const origFetch = globalThis.fetch;
        Object.defineProperty(globalThis, 'fetch', {
          configurable: true,
          value: async (input, init) => {
            const url = String(input);
            if (url.includes('/api/workbench/canvases')) {
              return sharedHandler(new Request('http://127.0.0.1:3089' + (url.startsWith('http') ? new URL(url).pathname : url), init));
            }
            return { ok: true, status: 200, async json() { return {}; } };
          },
        });
        try {
          const { createWorkbenchProject } = await import('./graph-storage.ts');

          const existingId = await createWorkbenchProject('已有性能画布');
          rememberCanvasWorkspace(existingId, 'ws-perf');

          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            projectId: existingId,
            projectName: '已有性能画布',
            phytoryWorkspaceId: 'ws-perf',
            route: 'canvas',
            sessionModeWorkspaceId: 'ws-cache',
            projects: [
              { id: existingId, name: '已有性能画布', archived: false, updatedAt: 100 },
            ],
            history: emptyHistory(),
          });

          // 1. Explicit workspaceId (e.g. from workspace group header) creates canvas owned by ws-cache without mutating existing canvas
          const newCanvasId = await sidebarBridge.createProject('缓存对比画布', { workspaceId: 'ws-cache' });
          const newCanvasBinding = newCanvasId
            ? resolveCanvasWorkspaceBinding(newCanvasId, [], []).workspaceId
            : undefined;
          const newCanvasLiveWorkspace = useWorkbench.getState().phytoryWorkspaceId;
          const snap = await sidebarBridge.snapshot();
          const newCanvasSnapshotWorkspace = snap.projects.find((p) => p.id === newCanvasId)?.workspaceId;
          const existingCanvasBindingAfterCreate = resolveCanvasWorkspaceBinding(existingId, [], []).workspaceId;

          // 2. Switching Session Mode workspace later never alters the created canvas's ownership
          useWorkbench.getState().setSessionModeWorkspace('ws-perf');
          const newCanvasBindingAfterSessionSwitch = newCanvasId
            ? resolveCanvasWorkspaceBinding(newCanvasId, [], []).workspaceId
            : undefined;

          // 3. Unmounted workbench path (!state.ready) derives active workspace from sessionModeWorkspaceId / phytoryWorkspaceId
          useWorkbench.setState({ ready: false, phytoryWorkspaceId: 'ws-cache', sessionModeWorkspaceId: 'ws-cache' });
          const unmountedCanvasId = await sidebarBridge.createProject('未挂载新建画布');
          const unmountedCanvasBinding = unmountedCanvasId
            ? resolveCanvasWorkspaceBinding(unmountedCanvasId, [], []).workspaceId
            : undefined;

          // 4. Even when active canvas & session workspaces are null, creating a canvas resolves a concrete host workspace (ADR-0038)
          useWorkbench.setState({ ready: true, sessionModeWorkspaceId: null, phytoryWorkspaceId: null });
          const defaultFallbackCanvasId = await sidebarBridge.createProject('兜底具体工作区新建画布');
          const defaultFallbackCanvasBinding = defaultFallbackCanvasId
            ? resolveCanvasWorkspaceBinding(defaultFallbackCanvasId, [], []).workspaceId
            : undefined;

          // 5. Creating a new session without explicit workspaceId assigns a concrete workspace
          sidebarBridge.createSessionInMode();
          const createdSessionWorkspaceId = useWorkbench.getState().sessionModeWorkspaceId;

          resetWorkbenchStore();
          return {
            newCanvasId,
            newCanvasBinding,
            newCanvasLiveWorkspace,
            newCanvasSnapshotWorkspace,
            existingCanvasBindingAfterCreate,
            newCanvasBindingAfterSessionSwitch,
            unmountedCanvasId,
            unmountedCanvasBinding,
            defaultFallbackCanvasId,
            defaultFallbackCanvasBinding,
            createdSessionWorkspaceId,
          };
        } finally {
          Object.defineProperty(globalThis, 'fetch', { configurable: true, value: origFetch });
          mock.restore();
          rmSync(tempRoot, { recursive: true, force: true });
        }
      }

      export async function runMoveCanvasToWorkspaceScenario() {
        const workspaces = [
          { workspaceId: 'ws-perf', title: '实验性能分析', path: '/tmp/ws-perf', sessionIds: [] },
          { workspaceId: 'ws-cache', title: '缓存预热对照', path: '/tmp/ws-cache', sessionIds: [] },
        ];
        const mock = setupBrowserMock(workspaces);
        try {
          rememberCanvasWorkspace('proj-active', 'ws-perf');
          rememberCanvasWorkspace('proj-inactive', 'ws-perf');
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            projectId: 'proj-active',
            projectName: '活跃画布',
            phytoryWorkspaceId: 'ws-perf',
            route: 'canvas',
            projects: [
              { id: 'proj-active', name: '活跃画布', archived: false, updatedAt: 200 },
              { id: 'proj-inactive', name: '非活跃画布', archived: false, updatedAt: 100 },
            ],
            history: emptyHistory(),
          });

          let notifyCount = 0;
          const off = sidebarBridge.subscribe(() => { notifyCount += 1; });

          // Reject unbind attempts
          const rejectEmpty = await sidebarBridge.moveCanvasToWorkspace('proj-active', '');
          const rejectUnregistered = await sidebarBridge.moveCanvasToWorkspace('proj-active', 'ws-missing');

          // Move active canvas to ws-cache
          const epochBefore = useWorkbench.getState().bindingEpoch;
          const moveActive = await sidebarBridge.moveCanvasToWorkspace('proj-active', 'ws-cache');
          const liveWsAfterMove = useWorkbench.getState().phytoryWorkspaceId;
          const epochAfter = useWorkbench.getState().bindingEpoch;

          // Move inactive canvas to ws-cache without altering active canvas epoch
          const moveInactive = await sidebarBridge.moveCanvasToWorkspace('proj-inactive', 'ws-cache');
          const epochAfterInactive = useWorkbench.getState().bindingEpoch;

          const snap = await sidebarBridge.snapshot();
          off();
          resetWorkbenchStore();

          return {
            rejectEmptyOk: rejectEmpty.ok,
            rejectUnregisteredOk: rejectUnregistered.ok,
            moveActiveOk: moveActive.ok,
            moveActiveChanged: moveActive.changed,
            liveWsAfterMove,
            epochBumped: epochAfter > epochBefore,
            moveInactiveOk: moveInactive.ok,
            epochStableOnInactive: epochAfterInactive === epochAfter,
            notifyCount,
            activeSnapWs: snap.projects.find((p) => p.id === 'proj-active')?.workspaceId,
            inactiveSnapWs: snap.projects.find((p) => p.id === 'proj-inactive')?.workspaceId,
          };
        } finally {
          mock.restore();
        }
      }

      export async function runBridgeExtensionsAndSettingsScenario() {
        const mock = setupBrowserMock([]);
        try {
          clearDomainExtensions();
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            switchingProject: false,
            projectId: 'proj-1',
            projectName: '测试画布',
            route: 'canvas',
            locale: 'zh',
            nodes: [],
            edges: [],
            history: emptyHistory(),
          });

          // 1. openSettingsSection('desktop-release') sets aux/advanced/desktop-release
          //    and preserves active section after SettingsRoute consumes one-shot settingsFocusSection
          const openSettingsResult = sidebarBridge.openSettingsSection('desktop-release');
          const m1 = sidebarBridge.readWorkbenchMode();
          const modeRightAfterOpenSettings = {
            route: m1.route,
            settingsCategory: m1.settingsCategory,
            settingsSection: m1.settingsSection,
          };

          useWorkbench.getState().clearSettingsFocusSection();
          const m2 = sidebarBridge.readWorkbenchMode();
          const modeAfterClearFocusSection = {
            route: m2.route,
            settingsCategory: m2.settingsCategory,
            settingsSection: m2.settingsSection,
          };

          useWorkbench.getState().setSettingsCategory('appearance');
          const m3 = sidebarBridge.readWorkbenchMode();
          const modeAfterCategoryChange = {
            route: m3.route,
            settingsCategory: m3.settingsCategory,
            settingsSection: m3.settingsSection,
          };

          sidebarBridge.openCanvas();
          const m4 = sidebarBridge.readWorkbenchMode();
          const modeAfterLeaveSettings = {
            route: m4.route,
            settingsCategory: m4.settingsCategory,
            settingsSection: m4.settingsSection,
          };

          const domainPackHealthRetired = !('domainPackHealth' in m4)
            && !('readDomainPackHealth' in sidebarBridge)
            && !('subscribeDomainPackHealth' in sidebarBridge);

          clearDomainExtensions();
          resetWorkbenchStore();

          return {
            openSettingsResult,
            modeRightAfterOpenSettings,
            modeAfterClearFocusSection,
            modeAfterCategoryChange,
            modeAfterLeaveSettings,
            domainPackHealthRetired,
          };
        } finally {
          clearDomainExtensions();
          mock.restore();
        }
      }

      export async function runSidebarWorkspaceInitPreserveBindingScenario() {
        const workspaces = [
          { workspaceId: 'ws-existing', title: '已有画布工作区', path: '/Users/dev/ws-existing', sessionIds: [] },
          { workspaceId: 'ws-other', title: '其他工作区', path: '/Users/dev/ws-other', sessionIds: [] },
        ];
        const mock = setupBrowserMock(workspaces);
        let nextCreatedIdx = 0;
        const origFetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
          const url = String(input);
          if (url.includes('/workspace-directory')) {
            const body = init?.body ? JSON.parse(String(init.body)) : {};
            const name = body.name || 'new-ws';
            return {
              ok: true,
              status: 200,
              async json() { return { ok: true, path: '/Users/dev/' + name, existed: false, name }; },
            };
          }
          return origFetch(input, init);
        };
        window.__dshThoughtDagHost.researchMaterials.createWorkspace = async ({ path, title }) => {
          nextCreatedIdx += 1;
          const ws = { workspaceId: 'ws-created-' + nextCreatedIdx, title, path, sessionIds: [] };
          workspaces.push(ws);
          return ws;
        };

        try {
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            switchingProject: false,
            projectId: 'proj-open',
            projectName: '正在研究的画布',
            phytoryWorkspaceId: 'ws-existing',
            route: 'canvas',
            sessionModeWorkspaceId: 'ws-existing',
            projects: [
              { id: 'proj-open', name: '正在研究的画布', archived: false, updatedAt: 100 },
            ],
            nodes: [],
            edges: [],
            history: emptyHistory(),
          });
          rememberCanvasWorkspace('proj-open', 'ws-existing');

          const makeAddHost = (path) => ({
            canPickDirectory: () => false,
            pickDirectory: async () => null,
            canCreateWorkspace: () => true,
            createWorkspace: async () => ({ workspaceId: 'unused' }),
            addWorkspace: async () => {
              nextCreatedIdx += 1;
              const ws = { workspaceId: 'ws-created-' + nextCreatedIdx, title: path.split('/').pop(), path, sessionIds: [] };
              workspaces.push(ws);
              return ws;
            },
          });

          // 1. Session-mode / preserveActiveCanvasBinding add updates session workspace without rebinding open canvas
          const r1 = await addLocalWorkspaceViaNativePicker({
            preserveActiveCanvasBinding: true,
            host: makeAddHost('/Users/dev/scope-ws'),
          });
          const afterSidebarCreate = {
            status: r1.status,
            createdWorkspaceId: r1.status === 'added' ? r1.workspaceId : null,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            canvasBinding: resolveCanvasWorkspaceBinding('proj-open', [], []).workspaceId,
            phytoryWorkspaceId: useWorkbench.getState().phytoryWorkspaceId,
            projectCount: useWorkbench.getState().projects.length,
          };

          // 2. Preserve binding on empty corpus must NOT auto-create a canvas
          useWorkbench.setState({
            source: 'corpus',
            projectId: null,
            projects: [],
            phytoryWorkspaceId: null,
            route: 'canvas',
          });
          const r2 = await addLocalWorkspaceViaNativePicker({
            preserveActiveCanvasBinding: true,
            host: makeAddHost('/Users/dev/corpus-scope-ws'),
          });
          const afterSidebarCreateOnEmptyCorpus = {
            status: r2.status,
            createdWorkspaceId: r2.status === 'added' ? r2.workspaceId : null,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            projectCount: useWorkbench.getState().projects.length,
            source: useWorkbench.getState().source,
          };

          // 3. Read-only mode blocks addLocalWorkspaceViaNativePicker
          useWorkbench.setState({ readOnly: true });
          const rRo = await addLocalWorkspaceViaNativePicker({ host: makeAddHost('/Users/dev/blocked') });
          useWorkbench.setState({ readOnly: false });
          const afterSidebarReadOnly = { status: rRo.status };

          // 4. Canvas-binding add binds the active canvas with zero .phytory/ initialization
          useWorkbench.setState({
            source: 'project',
            projectId: 'proj-open',
            projects: [{ id: 'proj-open', name: '正在研究的画布', archived: false, updatedAt: 100 }],
            phytoryWorkspaceId: 'ws-existing',
            route: 'canvas',
          });
          const r3 = await addLocalWorkspaceViaNativePicker({
            host: makeAddHost('/Users/dev/header-bind-ws'),
          });
          const afterHeaderCreate = {
            status: r3.status,
            createdWorkspaceId: r3.status === 'added' ? r3.workspaceId : null,
            canvasBinding: resolveCanvasWorkspaceBinding('proj-open', [], []).workspaceId,
            phytoryWorkspaceId: useWorkbench.getState().phytoryWorkspaceId,
          };

          // 5. Ungrouped read-only canvas (+ Add workspace) allows native add and binding
          useWorkbench.setState({
            source: 'project',
            projectId: 'proj-ungrouped',
            projects: [{ id: 'proj-ungrouped', name: '未分组旧画布', archived: false, updatedAt: 100 }],
            readOnly: false,
            ungroupedReadOnly: true,
            phytoryWorkspaceId: null,
            route: 'canvas',
          });
          const r4 = await addLocalWorkspaceViaNativePicker({
            host: makeAddHost('/Users/dev/adopted-ungrouped'),
          });
          const afterUngroupedAdopt = {
            status: r4.status,
            createdWorkspaceId: r4.status === 'added' ? r4.workspaceId : null,
            canvasBinding: resolveCanvasWorkspaceBinding('proj-ungrouped', [], []).workspaceId,
            phytoryWorkspaceId: useWorkbench.getState().phytoryWorkspaceId,
            ungroupedReadOnly: useWorkbench.getState().ungroupedReadOnly,
          };

          resetWorkbenchStore();
          return {
            afterSidebarCreate,
            afterSidebarCreateOnEmptyCorpus,
            afterSidebarReadOnly,
            afterHeaderCreate,
            afterUngroupedAdopt,
          };
        } finally {
          mock.restore();
        }
      }

      export function runSidebarCollapsedBridgeScenario() {
        resetWorkbenchStore();
        const initialBridge = sidebarBridge.readSidebarCollapsed();
        const initialStore = useWorkbench.getState().sidebarCollapsed;

        const observed: boolean[] = [];
        const off = sidebarBridge.subscribeSidebarCollapsed((collapsed) => {
          observed.push(collapsed);
        });

        // Idempotent false -> false emits zero notifications
        sidebarBridge.setSidebarCollapsed(false);
        const afterRedundantFalse = [...observed];

        // Collapse transition updates both bridge reader and store reactively
        sidebarBridge.setSidebarCollapsed(true);
        const collapsedBridge = sidebarBridge.readSidebarCollapsed();
        const collapsedStore = useWorkbench.getState().sidebarCollapsed;

        // Idempotent true -> true emits zero duplicate notifications
        sidebarBridge.setSidebarCollapsed(true);
        const afterRedundantTrue = [...observed];

        // Store-side direct update propagates back to bridge subscribers
        useWorkbench.getState().setSidebarCollapsed(false);
        const expandedBridge = sidebarBridge.readSidebarCollapsed();
        const expandedStore = useWorkbench.getState().sidebarCollapsed;

        // Unsubscribe stops further notifications
        off();
        sidebarBridge.setSidebarCollapsed(true);
        const afterUnsubscribeObserved = [...observed];
        const finalCollapsed = sidebarBridge.readSidebarCollapsed();

        resetWorkbenchStore();
        return {
          initialBridge,
          initialStore,
          afterRedundantFalse,
          collapsedBridge,
          collapsedStore,
          afterRedundantTrue,
          expandedBridge,
          expandedStore,
          afterUnsubscribeObserved,
          finalCollapsed,
        };
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('sidebarBridge retires global workspaceFilter and derives active workspace directly from active canvas, active session, or default workspace (#298)', async () => {
  const harness = await harnessPromise;
  const res = await harness.runDerivedWorkspaceContextScenario();

  assert.equal(res.bridgeRetiredWorkspaceFilter, true, 'sidebarBridge must retire setWorkspaceFilter');
  assert.equal(res.modeHasWorkspaceFilter, false, 'readWorkbenchMode() must not expose workspaceFilter');

  assert.equal(res.afterHeaderSelectCache.sessionModeWorkspaceId, 'ws-cache');
  assert.equal(res.afterHeaderSelectCache.modeWorkspaceId, 'ws-cache');
  assert.equal(res.afterHeaderSelectCache.notifications, 1);

  assert.deepEqual(res.afterEnterSessionFromBoundCanvas, {
    route: 'session',
    sessionModeWorkspaceId: 'ws-perf',
    modeWorkspaceId: 'ws-perf',
    canvasBoundBefore: 'ws-perf',
    canvasBoundAfter: 'ws-perf',
    livePhytoryWorkspaceId: 'ws-perf',
  });

  assert.deepEqual(res.afterEnterSessionFromUnboundCanvasWithLastSessionWs, {
    route: 'session',
    sessionModeWorkspaceId: 'ws-cache',
  });

  assert.deepEqual(res.afterClickWorkspaceSession, {
    route: 'session',
    sessionId: 'sess-cache-2',
    sessionModeWorkspaceId: 'ws-cache',
    modeWorkspaceId: 'ws-cache',
  });

  assert.deepEqual(res.afterSelectOwnedSessionInPane, {
    sessionId: 'sess-perf-1',
    sessionModeWorkspaceId: 'ws-perf',
  });

  assert.deepEqual(res.afterSwitchToBoundCanvas, {
    route: 'canvas',
    projectId: 'proj-bound',
    modeWorkspaceId: 'ws-perf',
    boundProjectWorkspace: 'ws-perf',
  });
});

test('creating a canvas via sidebarBridge assigns explicit or derived active workspace without mutating existing canvas ownership (#298)', async () => {
  const harness = await harnessPromise;
  const res = await harness.runCanvasInheritanceScenario();

  assert.ok(res.newCanvasId);
  assert.equal(res.newCanvasBinding, 'ws-cache');
  assert.equal(res.newCanvasLiveWorkspace, 'ws-cache');
  assert.equal(res.newCanvasSnapshotWorkspace, 'ws-cache');
  assert.equal(res.existingCanvasBindingAfterCreate, 'ws-perf');
  assert.equal(res.newCanvasBindingAfterSessionSwitch, 'ws-cache');

  assert.ok(res.unmountedCanvasId);
  assert.equal(res.unmountedCanvasBinding, 'ws-cache');

  assert.ok(res.defaultFallbackCanvasId);
  assert.equal(res.defaultFallbackCanvasBinding, 'ws-perf');
  assert.equal(res.createdSessionWorkspaceId, 'ws-perf');
});

test('sidebarBridge exposes openSettingsSection, active settings section, and retires openWorkspaceInitDialog & Domain Pack health summary (#326)', async () => {
  const harness = await harnessPromise;
  const res = await harness.runBridgeExtensionsAndSettingsScenario();

  assert.equal(res.openSettingsResult, true);
  assert.deepEqual(res.modeRightAfterOpenSettings, {
    route: 'aux',
    settingsCategory: 'advanced',
    settingsSection: 'desktop-release',
  });
  assert.deepEqual(res.modeAfterClearFocusSection, {
    route: 'aux',
    settingsCategory: 'advanced',
    settingsSection: 'desktop-release',
  });
  assert.deepEqual(res.modeAfterCategoryChange, {
    route: 'aux',
    settingsCategory: 'appearance',
    settingsSection: null,
  });
  assert.deepEqual(res.modeAfterLeaveSettings, {
    route: 'canvas',
    settingsCategory: null,
    settingsSection: null,
  });
  assert.equal(res.domainPackHealthRetired, true);
});

test('addLocalWorkspaceViaNativePicker preserves canvas binding when requested, respects readOnly, and unlocks ungrouped canvases (#326)', async () => {
  const harness = await harnessPromise;
  const res = await harness.runSidebarWorkspaceInitPreserveBindingScenario();

  assert.deepEqual(res.afterSidebarCreate, {
    status: 'added',
    createdWorkspaceId: 'ws-created-1',
    sessionModeWorkspaceId: 'ws-created-1',
    canvasBinding: 'ws-existing',
    phytoryWorkspaceId: 'ws-existing',
    projectCount: 1,
  });
  assert.deepEqual(res.afterSidebarCreateOnEmptyCorpus, {
    status: 'added',
    createdWorkspaceId: 'ws-created-2',
    sessionModeWorkspaceId: 'ws-created-2',
    projectCount: 0,
    source: 'corpus',
  });
  assert.equal(res.afterSidebarReadOnly.status, 'blocked');
  assert.deepEqual(res.afterHeaderCreate, {
    status: 'added',
    createdWorkspaceId: 'ws-created-3',
    canvasBinding: 'ws-created-3',
    phytoryWorkspaceId: 'ws-created-3',
  });
  assert.deepEqual(res.afterUngroupedAdopt, {
    status: 'added',
    createdWorkspaceId: 'ws-created-4',
    canvasBinding: 'ws-created-4',
    phytoryWorkspaceId: 'ws-created-4',
    ungroupedReadOnly: false,
  });
});

test('Q8=A & Q10=A: sidebar-bridge exposes reactive sessionActivities channel and syncs sidebar session renames', async () => {
  sessionTurnRegistry.reset();
  try {
    assert.deepEqual(readSidebarSessionActivities(), {});

    let activityNotifies = 0;
    const offActivity = subscribeSidebarSessionActivities(() => { activityNotifies += 1; });

    // Running turn updates sessionActivities & notifies subscriber
    sessionTurnRegistry.seedSessionSnapshot('sess-run-1', { workspaceId: 'ws-1', sending: true, streamText: 'a' });
    assert.deepEqual(readSidebarSessionActivities(), { 'sess-run-1': 'running' });
    assert.equal(activityNotifies, 1);

    // Pure stream-text update on same running session does NOT spam sidebar notifications
    sessionTurnRegistry.seedSessionSnapshot('sess-run-1', { workspaceId: 'ws-1', sending: true, streamText: 'ab' });
    assert.equal(activityNotifies, 1);

    // Approval upgrades badge from running -> approval and notifies
    sessionTurnRegistry.seedSessionSnapshot('sess-run-1', {
      workspaceId: 'ws-1',
      sending: true,
      approvals: [
        {
          id: 'appr-sb-1',
          kind: 'confirm',
          name: 'bash',
          toolName: 'bash',
          callId: 'call-sb-1',
          reason: '需要确认命令',
          query: 'ls',
          arguments: null,
        },
      ],
    });
    assert.deepEqual(readSidebarSessionActivities(), { 'sess-run-1': 'approval' });
    assert.equal(activityNotifies, 2);

    // Sidebar session rename syncs host-truth title in sessionTurnRegistry
    sessionTurnRegistry.seedSessionSnapshot('sess-rename-1', {
      workspaceId: 'ws-1',
      localFallbackTitle: '旧未同步名',
      titleSyncStatus: 'local-only',
    });
    await notifySidebarSessionRenamed('sess-rename-1', '侧边栏最新标题');
    const renamedSnap = sessionTurnRegistry.getSessionSnapshot('sess-rename-1');
    assert.equal(renamedSnap.titleSyncStatus, 'synced');
    assert.equal(resolveSessionDisplayTitle(renamedSnap, 'sess-rename-1', 'zh'), '侧边栏最新标题');

    offActivity();
  } finally {
    sessionTurnRegistry.reset();
  }
});

test('sidebarBridge exposes reactive sidebar collapsed state synced with useWorkbench store (ADR-0029 T1)', async () => {
  const harness = await harnessPromise;
  const res = harness.runSidebarCollapsedBridgeScenario();

  assert.equal(res.initialBridge, false, 'standalone default must assume expanded sidebar (false)');
  assert.equal(res.initialStore, false);
  assert.deepEqual(res.afterRedundantFalse, []);
  assert.equal(res.collapsedBridge, true);
  assert.equal(res.collapsedStore, true);
  assert.deepEqual(res.afterRedundantTrue, [true]);
  assert.equal(res.expandedBridge, false);
  assert.equal(res.expandedStore, false);
  assert.deepEqual(res.afterUnsubscribeObserved, [true, false]);
  assert.equal(res.finalCollapsed, true);
});

test('sidebarBridge.moveCanvasToWorkspace migrates active and inactive canvases and rejects unbind/missing targets (#296)', async () => {
  const harness = await harnessPromise;
  const res = await harness.runMoveCanvasToWorkspaceScenario();

  assert.equal(res.rejectEmptyOk, false);
  assert.equal(res.rejectUnregisteredOk, false);
  assert.equal(res.moveActiveOk, true);
  assert.equal(res.moveActiveChanged, true);
  assert.equal(res.liveWsAfterMove, 'ws-cache');
  assert.equal(res.epochBumped, true);
  assert.equal(res.moveInactiveOk, true);
  assert.equal(res.epochStableOnInactive, true);
  assert.ok(res.notifyCount >= 2, 'sidebar subscribers must be notified on canvas workspace moves');
  assert.equal(res.activeSnapWs, 'ws-cache');
  assert.equal(res.inactiveSnapWs, 'ws-cache');
});
