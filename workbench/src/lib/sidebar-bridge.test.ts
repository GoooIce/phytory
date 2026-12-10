import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface SidebarScopeHarness {
  runBidirectionalScopeScenario: () => Promise<{
    afterHeaderSelectCache: {
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
      notifications: number;
    };
    afterHeaderSelectUnbound: {
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
    };
    afterSidebarSelectCacheInCanvas: {
      route: string;
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
      canvasBoundBefore: string | undefined;
      canvasBoundAfter: string | undefined;
      livePhytoryWorkspaceId: string | null;
    };
    afterEnterSessionFromUnboundCanvasWithConcreteScope: {
      route: string;
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
    };
    afterSidebarAllInSession: {
      route: string;
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
    };
    afterEnterSessionFromBoundCanvasWithAllScope: {
      route: string;
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
    };
    afterClickWorkspaceSession: {
      route: string;
      sessionId: string | null;
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
    };
    afterSelectOwnedSessionInPane: {
      sessionId: string | null;
      sessionModeWorkspaceId: string | null;
      sidebarWorkspaceFilter: string;
    };
    afterOpenBoundCanvasUnderAllScope: {
      route: string;
      projectId: string | null;
      sidebarWorkspaceFilter: string;
      sessionModeWorkspaceId: string | null;
      boundProjectWorkspace: string | undefined;
    };
  }>;
  runCanvasInheritanceScenario: () => Promise<{
    newCanvasId: string | null;
    newCanvasBinding: string | undefined;
    newCanvasLiveWorkspace: string | null;
    newCanvasSnapshotWorkspace: string | null | undefined;
    existingCanvasBindingAfterCreate: string | undefined;
    newCanvasBindingAfterScopeChange: string | undefined;
    unmountedCanvasId: string | null;
    unmountedCanvasBinding: string | undefined;
    allScopeCanvasId: string | null;
    allScopeCanvasBinding: string | undefined;
  }>;
  runBridgeExtensionsAndHealthScenario: () => Promise<{
    openedInCanvas: boolean;
    promptInCanvas: { mode?: string; command: string; reason: string } | null;
    openedInSession: boolean;
    dialogRenderedInSession: boolean;
    openedInReadOnly: boolean;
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
    initialHealth: {
      hasDegradedOrMissingDatasets: boolean;
      degradedCount: number;
      missingDatasetCount: number;
    };
    healthAfterMissingExtensionSlots: {
      hasDegradedOrMissingDatasets: boolean;
      degradedCount: number;
      missingDatasetCount: number;
    };
    healthAfterDesktopDegraded: {
      hasDegradedOrMissingDatasets: boolean;
      degradedCount: number;
      missingDatasetCount: number;
    };
    healthAfterRecovery: {
      hasDegradedOrMissingDatasets: boolean;
      degradedCount: number;
      missingDatasetCount: number;
    };
    healthNotifications: number;
    modeNotificationsDeltaForHealth: number;
  }>;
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
      import { sidebarBridge } from './sidebar-bridge.ts';
      import {
        clearDomainExtensions,
        registerDomainExtension,
      } from './domain-extensions.ts';
      import {
        rememberCanvasWorkspace,
        resetWorkspaceOnboardingCache,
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

        resetWorkspaceOnboardingCache();
        return {
          restore() {
            resetWorkspaceOnboardingCache();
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

      export async function runBidirectionalScopeScenario() {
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
            sidebarWorkspaceFilter: '',
            projects: [
              { id: 'proj-bound', name: '延迟排查｜根因定位', archived: false, updatedAt: 200 },
              { id: 'proj-unbound', name: '临时草稿｜未绑定', archived: false, updatedAt: 100 },
            ],
            history: emptyHistory(),
          });

          rememberCanvasWorkspace('proj-bound', 'ws-perf');
          rememberCanvasWorkspace('proj-unbound', '');

          let notifications = 0;
          const off = sidebarBridge.subscribeWorkbenchMode(() => { notifications += 1; });

          // 1. Session Mode top header selects ws-cache -> syncs sidebarWorkspaceFilter
          useWorkbench.getState().setSessionModeWorkspace('ws-cache');
          const afterHeaderSelectCache = {
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
            notifications,
          };

          // 2. Session Mode top header selects unbound (null) -> syncs sidebarWorkspaceFilter to ''
          useWorkbench.getState().setSessionModeWorkspace(null);
          const afterHeaderSelectUnbound = {
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
          };

          // 3. In Canvas Mode, sidebar selects ws-cache -> updates both scope fields without mutating proj-bound binding
          sidebarBridge.openCanvas();
          const canvasBoundBefore = resolveCanvasWorkspaceBinding('proj-bound', [], []).workspaceId;
          sidebarBridge.setWorkspaceFilter('ws-cache');
          const canvasBoundAfter = resolveCanvasWorkspaceBinding('proj-bound', [], []).workspaceId;
          const afterSidebarSelectCacheInCanvas = {
            route: useWorkbench.getState().route,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
            canvasBoundBefore,
            canvasBoundAfter,
            livePhytoryWorkspaceId: useWorkbench.getState().phytoryWorkspaceId,
          };

          // 4. Entering Session Mode from an unbound canvas while sidebar scope is ws-cache respects ws-cache
          useWorkbench.setState({
            projectId: 'proj-unbound',
            phytoryWorkspaceId: null,
          });
          useWorkbench.getState().enterSessionMode();
          const afterEnterSessionFromUnboundCanvasWithConcreteScope = {
            route: useWorkbench.getState().route,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
          };

          // 5. Switching sidebar to 全部工作区 ('') while in Session Mode transitions to unbound overview (null)
          sidebarBridge.setWorkspaceFilter('');
          const afterSidebarAllInSession = {
            route: useWorkbench.getState().route,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
          };

          // 6. Entering Session Mode from a bound canvas while sidebar scope is 全部工作区 ('') stays unbound (null)
          useWorkbench.setState({
            route: 'canvas',
            projectId: 'proj-bound',
            phytoryWorkspaceId: 'ws-perf',
          });
          useWorkbench.getState().enterSessionMode();
          const afterEnterSessionFromBoundCanvasWithAllScope = {
            route: useWorkbench.getState().route,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
          };

          // 7. Clicking a session belonging to ws-cache aligns sidebar Workspace Scope to ws-cache
          sidebarBridge.openSessionMode('sess-cache-2', { workspaceId: 'ws-cache' });
          const afterClickWorkspaceSession = {
            route: useWorkbench.getState().route,
            sessionId: useWorkbench.getState().sessionModeSessionId,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
          };

          // 8. Selecting a session owned by ws-perf inside SessionChatPane aligns both to ws-perf
          useWorkbench.getState().setSessionModeSession('sess-perf-1');
          const afterSelectOwnedSessionInPane = {
            sessionId: useWorkbench.getState().sessionModeSessionId,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
          };

          // 9. Opening a bound canvas while browsing 全部工作区 keeps sidebar on 全部工作区 ('')
          sidebarBridge.openCanvas();
          sidebarBridge.setWorkspaceFilter('');
          useWorkbench.setState({
            source: 'project',
            projectId: 'proj-bound',
            phytoryWorkspaceId: 'ws-perf',
          });
          await sidebarBridge.switchProject('proj-bound');
          const afterOpenBoundCanvasUnderAllScope = {
            route: useWorkbench.getState().route,
            projectId: useWorkbench.getState().projectId,
            sidebarWorkspaceFilter: useWorkbench.getState().sidebarWorkspaceFilter,
            sessionModeWorkspaceId: useWorkbench.getState().sessionModeWorkspaceId,
            boundProjectWorkspace: resolveCanvasWorkspaceBinding('proj-bound', [], []).workspaceId,
          };

          off();
          resetWorkbenchStore();

          return {
            afterHeaderSelectCache,
            afterHeaderSelectUnbound,
            afterSidebarSelectCacheInCanvas,
            afterEnterSessionFromUnboundCanvasWithConcreteScope,
            afterSidebarAllInSession,
            afterEnterSessionFromBoundCanvasWithAllScope,
            afterClickWorkspaceSession,
            afterSelectOwnedSessionInPane,
            afterOpenBoundCanvasUnderAllScope,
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
          const { setDefaultWorkspaceId } = await import('./canvas-workspace-selection.ts');
          const { createWorkbenchProject } = await import('./graph-storage.ts');
          await setDefaultWorkspaceId('ws-perf');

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
            sidebarWorkspaceFilter: '',
            sessionModeWorkspaceId: null,
            projects: [
              { id: existingId, name: '已有性能画布', archived: false, updatedAt: 100 },
            ],
            history: emptyHistory(),
          });

          // 1. Select concrete Workspace Scope ws-cache (different from default ws-perf) and create canvas via sidebarBridge
          sidebarBridge.setWorkspaceFilter('ws-cache');
          const newCanvasId = await sidebarBridge.createProject('缓存对比画布');
          const newCanvasBinding = newCanvasId
            ? resolveCanvasWorkspaceBinding(newCanvasId, [], []).workspaceId
            : undefined;
          const newCanvasLiveWorkspace = useWorkbench.getState().phytoryWorkspaceId;
          const snap = await sidebarBridge.snapshot();
          const newCanvasSnapshotWorkspace = snap.projects.find((p) => p.id === newCanvasId)?.workspaceId;
          const existingCanvasBindingAfterCreate = resolveCanvasWorkspaceBinding(existingId, [], []).workspaceId;

          // 2. Switching Workspace Scope later never alters the created canvas's binding
          sidebarBridge.setWorkspaceFilter('');
          const newCanvasBindingAfterScopeChange = newCanvasId
            ? resolveCanvasWorkspaceBinding(newCanvasId, [], []).workspaceId
            : undefined;

          // 3. Unmounted workbench path (!state.ready) also inherits active Workspace Scope
          useWorkbench.setState({ ready: false, sidebarWorkspaceFilter: 'ws-cache', sessionModeWorkspaceId: 'ws-cache' });
          const unmountedCanvasId = await sidebarBridge.createProject('未挂载新建画布');
          const unmountedCanvasBinding = unmountedCanvasId
            ? resolveCanvasWorkspaceBinding(unmountedCanvasId, [], []).workspaceId
            : undefined;

          // 4. Under 全部工作区 ('') with no default workspace, new canvas stays unbound
          await setDefaultWorkspaceId(null);
          useWorkbench.setState({ ready: true, sidebarWorkspaceFilter: '', sessionModeWorkspaceId: null });
          const allScopeCanvasId = await sidebarBridge.createProject('全部视角新建画布');
          const allScopeCanvasBinding = allScopeCanvasId
            ? resolveCanvasWorkspaceBinding(allScopeCanvasId, [], []).workspaceId
            : undefined;

          resetWorkbenchStore();
          return {
            newCanvasId,
            newCanvasBinding,
            newCanvasLiveWorkspace,
            newCanvasSnapshotWorkspace,
            existingCanvasBindingAfterCreate,
            newCanvasBindingAfterScopeChange,
            unmountedCanvasId,
            unmountedCanvasBinding,
            allScopeCanvasId,
            allScopeCanvasBinding,
          };
        } finally {
          Object.defineProperty(globalThis, 'fetch', { configurable: true, value: origFetch });
          mock.restore();
          rmSync(tempRoot, { recursive: true, force: true });
        }
      }

      export async function runBridgeExtensionsAndHealthScenario() {
        const mock = setupBrowserMock([]);
        const statusListeners = new Set();
        let desktopPacksPayload = {
          ok: true,
          packs: [],
          banners: [],
        };
        window.phytoryDesktop = {
          domainPacks: {
            list: async () => desktopPacksPayload,
            onStatusChanged: (fn) => {
              statusListeners.add(fn);
              return () => statusListeners.delete(fn);
            },
          },
        };
        try {
          clearDomainExtensions();
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            presentation: false,
            switchingProject: false,
            projectId: 'proj-1',
            projectName: '测试画布',
            route: 'canvas',
            locale: 'zh',
            nodes: [],
            edges: [],
            history: emptyHistory(),
          });

          // 1. openWorkspaceInitDialog works in Canvas Mode, Session Mode, and respects readOnly guard
          const openedInCanvas = sidebarBridge.openWorkspaceInitDialog();
          const promptInCanvas = useWorkbench.getState().workspaceInitPrompt;
          useWorkbench.getState().closeWorkspaceInitPrompt();

          useWorkbench.getState().enterSessionMode();
          const openedInSession = sidebarBridge.openWorkspaceInitDialog({
            reason: '从侧栏统一创建工作区',
          });
          const initState = useWorkbench.getInitialState();
          const prevRoute = initState.route;
          const prevPrompt = initState.workspaceInitPrompt;
          const prevReady = initState.ready;
          initState.route = 'session';
          initState.workspaceInitPrompt = useWorkbench.getState().workspaceInitPrompt;
          initState.ready = true;
          let sessionHtml = '';
          try {
            sessionHtml = renderToStaticMarkup(React.createElement(WorkbenchApp));
          } finally {
            initState.route = prevRoute;
            initState.workspaceInitPrompt = prevPrompt;
            initState.ready = prevReady;
          }
          const dialogRenderedInSession = /data-workspace-init-dialog=""/.test(sessionHtml)
            && sessionHtml.includes('从侧栏统一创建工作区');
          useWorkbench.getState().closeWorkspaceInitPrompt();

          useWorkbench.setState({ readOnly: true });
          const openedInReadOnly = sidebarBridge.openWorkspaceInitDialog();
          useWorkbench.setState({ readOnly: false });

          // 2. openSettingsSection('desktop-domain-packs') sets aux/packs/desktop-domain-packs
          //    and preserves active section after SettingsRoute consumes one-shot settingsFocusSection
          const openSettingsResult = sidebarBridge.openSettingsSection('desktop-domain-packs');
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

          // 3. Domain Pack health summary reacts to missing extension dataset slots & desktop degraded packs
          let healthNotifications = 0;
          let modeNotifications = 0;
          const offHealth = sidebarBridge.subscribeDomainPackHealth(() => { healthNotifications += 1; });
          const offMode = sidebarBridge.subscribeWorkbenchMode(() => { modeNotifications += 1; });
          await new Promise((r) => setTimeout(r, 10));

          const initialHealth = { ...sidebarBridge.readDomainPackHealth() };
          const modeNotifsBeforeHealth = modeNotifications;

          registerDomainExtension({
            id: 'demo-pack',
            name: '示例领域包',
            requiredDatasetSlots: ['ref-atlas', 'cohort-index'],
            boundDatasetSlots: ['ref-atlas'],
            missingDatasetSlots: ['cohort-index'],
          });
          const healthAfterMissingExtensionSlots = { ...sidebarBridge.readWorkbenchMode().domainPackHealth };

          desktopPacksPayload = {
            ok: true,
            packs: [
              {
                packId: 'demo-pack',
                enabled: true,
                status: 'data_missing',
                dataRequirements: [{ id: 'cohort-index', required: true }],
                bindings: {},
              },
              {
                packId: 'sim-pack',
                enabled: true,
                status: 'circuit_open',
                sidecarStatus: 'degraded',
              },
            ],
            banners: [],
          };
          for (const fn of statusListeners) fn();
          await new Promise((r) => setTimeout(r, 10));
          const healthAfterDesktopDegraded = { ...sidebarBridge.readDomainPackHealth() };

          // Recover everything
          clearDomainExtensions();
          desktopPacksPayload = {
            ok: true,
            packs: [
              {
                packId: 'demo-pack',
                enabled: true,
                status: 'ready',
                dataRequirements: [{ id: 'cohort-index', required: true }],
                bindings: { 'cohort-index': { directoryPath: '/data/cohort' } },
              },
            ],
            banners: [],
          };
          for (const fn of statusListeners) fn();
          await new Promise((r) => setTimeout(r, 10));
          const healthAfterRecovery = { ...sidebarBridge.readWorkbenchMode().domainPackHealth };
          const modeNotificationsDeltaForHealth = modeNotifications - modeNotifsBeforeHealth;

          offHealth();
          offMode();
          clearDomainExtensions();
          resetWorkbenchStore();

          return {
            openedInCanvas,
            promptInCanvas,
            openedInSession,
            dialogRenderedInSession,
            openedInReadOnly,
            openSettingsResult,
            modeRightAfterOpenSettings,
            modeAfterClearFocusSection,
            modeAfterCategoryChange,
            modeAfterLeaveSettings,
            initialHealth,
            healthAfterMissingExtensionSlots,
            healthAfterDesktopDegraded,
            healthAfterRecovery,
            healthNotifications,
            modeNotificationsDeltaForHealth,
          };
        } finally {
          clearDomainExtensions();
          mock.restore();
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('Workspace Scope stays bidirectionally synced between sidebar and Session Mode without mutating per-canvas bindings (ADR-0025)', async () => {
  const harness = await harnessPromise;
  const res = await harness.runBidirectionalScopeScenario();

  assert.equal(res.afterHeaderSelectCache.sessionModeWorkspaceId, 'ws-cache');
  assert.equal(res.afterHeaderSelectCache.sidebarWorkspaceFilter, 'ws-cache');
  assert.equal(res.afterHeaderSelectCache.notifications, 1);

  assert.deepEqual(res.afterHeaderSelectUnbound, {
    sessionModeWorkspaceId: null,
    sidebarWorkspaceFilter: '',
  });

  assert.deepEqual(res.afterSidebarSelectCacheInCanvas, {
    route: 'canvas',
    sessionModeWorkspaceId: 'ws-cache',
    sidebarWorkspaceFilter: 'ws-cache',
    canvasBoundBefore: 'ws-perf',
    canvasBoundAfter: 'ws-perf',
    livePhytoryWorkspaceId: 'ws-perf',
  });

  assert.deepEqual(res.afterEnterSessionFromUnboundCanvasWithConcreteScope, {
    route: 'session',
    sessionModeWorkspaceId: 'ws-cache',
    sidebarWorkspaceFilter: 'ws-cache',
  });

  assert.deepEqual(res.afterSidebarAllInSession, {
    route: 'session',
    sessionModeWorkspaceId: null,
    sidebarWorkspaceFilter: '',
  });

  assert.deepEqual(res.afterEnterSessionFromBoundCanvasWithAllScope, {
    route: 'session',
    sessionModeWorkspaceId: null,
    sidebarWorkspaceFilter: '',
  });

  assert.deepEqual(res.afterClickWorkspaceSession, {
    route: 'session',
    sessionId: 'sess-cache-2',
    sessionModeWorkspaceId: 'ws-cache',
    sidebarWorkspaceFilter: 'ws-cache',
  });

  assert.deepEqual(res.afterSelectOwnedSessionInPane, {
    sessionId: 'sess-perf-1',
    sessionModeWorkspaceId: 'ws-perf',
    sidebarWorkspaceFilter: 'ws-perf',
  });

  assert.deepEqual(res.afterOpenBoundCanvasUnderAllScope, {
    route: 'canvas',
    projectId: 'proj-bound',
    sidebarWorkspaceFilter: '',
    sessionModeWorkspaceId: null,
    boundProjectWorkspace: 'ws-perf',
  });
});

test('creating a canvas via sidebarBridge under a concrete Workspace Scope inherits that workspace without mutating existing canvas bindings', async () => {
  const harness = await harnessPromise;
  const res = await harness.runCanvasInheritanceScenario();

  assert.ok(res.newCanvasId);
  assert.equal(res.newCanvasBinding, 'ws-cache');
  assert.equal(res.newCanvasLiveWorkspace, 'ws-cache');
  assert.equal(res.newCanvasSnapshotWorkspace, 'ws-cache');
  assert.equal(res.existingCanvasBindingAfterCreate, 'ws-perf');
  assert.equal(res.newCanvasBindingAfterScopeChange, 'ws-cache');

  assert.ok(res.unmountedCanvasId);
  assert.equal(res.unmountedCanvasBinding, 'ws-cache');

  assert.ok(res.allScopeCanvasId);
  assert.equal(res.allScopeCanvasBinding, undefined);
});

test('sidebarBridge exposes openWorkspaceInitDialog, openSettingsSection, active settings section, and reactive Domain Pack health summary', async () => {
  const harness = await harnessPromise;
  const res = await harness.runBridgeExtensionsAndHealthScenario();

  assert.equal(res.openedInCanvas, true);
  assert.equal(res.promptInCanvas?.mode, 'onboarding');
  assert.equal(res.promptInCanvas?.command, 'workspace-onboarding');
  assert.equal(res.openedInSession, true);
  assert.equal(res.dialogRenderedInSession, true);
  assert.equal(res.openedInReadOnly, false);

  assert.equal(res.openSettingsResult, true);
  assert.deepEqual(res.modeRightAfterOpenSettings, {
    route: 'aux',
    settingsCategory: 'packs',
    settingsSection: 'desktop-domain-packs',
  });
  assert.deepEqual(res.modeAfterClearFocusSection, {
    route: 'aux',
    settingsCategory: 'packs',
    settingsSection: 'desktop-domain-packs',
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

  assert.deepEqual(res.initialHealth, {
    hasDegradedOrMissingDatasets: false,
    degradedCount: 0,
    missingDatasetCount: 0,
  });
  assert.deepEqual(res.healthAfterMissingExtensionSlots, {
    hasDegradedOrMissingDatasets: true,
    degradedCount: 0,
    missingDatasetCount: 1,
  });
  assert.deepEqual(res.healthAfterDesktopDegraded, {
    hasDegradedOrMissingDatasets: true,
    degradedCount: 1,
    missingDatasetCount: 1,
  });
  assert.deepEqual(res.healthAfterRecovery, {
    hasDegradedOrMissingDatasets: false,
    degradedCount: 0,
    missingDatasetCount: 0,
  });
  assert.ok(res.healthNotifications >= 3);
  assert.ok(res.modeNotificationsDeltaForHealth >= 3);
});
