import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface DualModeHarness {
  runStoreAndBridgeScenario: () => Promise<{
    afterEnterBound: {
      route: string;
      sessionModeWorkspaceId: string | null;
      sessionModeSessionId: string | null;
      readingSessionId: string | null;
      projectId: string | null;
      selectedId: string | null;
      selectedIds: string[];
      viewport: { x: number; y: number; zoom: number };
    };
    afterReturnCanvas: {
      route: string;
      projectId: string | null;
      selectedId: string | null;
      selectedIds: string[];
      viewport: { x: number; y: number; zoom: number };
    };
    afterEnterUnbound: {
      route: string;
      sessionModeWorkspaceId: string | null;
      sessionModeSessionId: string | null;
    };
    afterLegacySetRoute: {
      route: string;
    };
    bridgeChecks: {
      projectWorkspaces: Array<{ id: string; workspaceId?: string | null }>;
      modeNotifications: number;
      modeAfterOpenSession: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeAfterFilterInSession: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeAfterFilterInCanvas: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeAfterCreateNew: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeDuringEmptyStageAttempt: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeDuringPresentation: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeAfterLeaveSession: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeDuringLedgerPresentation: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      modeAfterExitLedgerPresentation: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
        domainPackHealth: {
          hasDegradedOrMissingDatasets: boolean;
          degradedCount: number;
          missingDatasetCount: number;
        };
      };
      presentNotificationsDelta: number;
      ledgerPresentNotificationsDelta: number;
    };
    shortcutChecks: {
      cmd2Route: string;
      cmd2Prevented: boolean;
      cmd1Route: string;
      cmd1Prevented: boolean;
      viewportPreserved: { x: number; y: number; zoom: number };
      cmd2BlockedReadOnly: boolean;
      readOnlyRoute: string;
    };
    primaryTabMapping: Record<string, string>;
  }>;
  renderHeaderAndSessionViews: () => {
    canvasHtml: string;
    sessionBoundBaseHtml: string;
    sessionBoundWithPackHtml: string;
    sessionUnboundHtml: string;
    sessionCollapsedBoundHtml: string;
    sessionCollapsedAllHtml: string;
    sessionCollapsedAllEnHtml: string;
    withLedgerExtensionHtml: string;
    ledgerPresentationHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<DualModeHarness>({
    resolveDir,
    sourcefile: 'dual-mode-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import {
        WorkbenchApp,
        handleWorkbenchGlobalShortcut,
        primaryOfRoute,
      } from '../App.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { sidebarBridge } from './sidebar-bridge.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import {
        rememberCanvasWorkspace,
        resetWorkspaceOnboardingCache,
        setDefaultWorkspaceId,
      } from './canvas-workspace-selection.ts';
      import { referenceCanvasSession } from './session-associations.ts';
      import {
        clearDomainExtensions,
        registerDomainExtension,
      } from './domain-extensions.ts';
      import { emptyHistory } from './history.ts';
      import { workbenchPanelCoordinator } from './workbench-panel-coordinator.ts';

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
            location: { href: 'http://localhost:3080/', search: '' },
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => true,
            setTimeout: (cb) => { cb(); return 1; },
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
          storage,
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

      function withBrowserMock(workspaces, fn) {
        const mock = setupBrowserMock(workspaces);
        try {
          return fn(mock.storage);
        } finally {
          mock.restore();
        }
      }

      async function withBrowserMockAsync(workspaces, fn) {
        const mock = setupBrowserMock(workspaces);
        try {
          return await fn(mock.storage);
        } finally {
          mock.restore();
        }
      }

      function withWorkbenchSsrState(patch, fn) {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState();
        const prev = {};
        for (const key of Object.keys(patch)) {
          prev[key] = init[key];
        }
        Object.assign(init, patch);
        try {
          return fn();
        } finally {
          Object.assign(init, prev);
        }
      }

      export async function runStoreAndBridgeScenario() {
        const workspaces = [
          { workspaceId: 'ws-perf', title: '实验性能分析', path: '/tmp/ws-perf', sessionIds: ['sess-1'] },
          { workspaceId: 'ws-cache', title: '缓存预热对照', path: '/tmp/ws-cache', sessionIds: ['sess-2'] },
        ];
        return await withBrowserMockAsync(workspaces, async () => {
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            projectId: 'proj-bound',
            projectName: '延迟突增排查｜根因定位',
            phytoryWorkspaceId: 'ws-perf',
            route: 'canvas',
            selectedId: 'node-alpha',
            selectedIds: ['node-alpha', 'node-beta'],
            viewport: { x: 145, y: -62, zoom: 1.35 },
            projects: [
              { id: 'proj-bound', name: '延迟突增排查｜根因定位', archived: false, updatedAt: 200 },
              { id: 'proj-unbound', name: '本地吞吐基线｜未绑定', archived: false, updatedAt: 100 },
            ],
            history: emptyHistory(),
          });

          await setDefaultWorkspaceId('ws-perf');
          rememberCanvasWorkspace('proj-bound', 'ws-perf');
          rememberCanvasWorkspace('proj-unbound', '');
          referenceCanvasSession('proj-bound', '延迟突增排查｜根因定位', 'sess-associated-1');

          // 1. Canvas -> Session respects active concrete Workspace Scope (ADR-0025) and latest associated session without resetting viewport/selection
          sidebarBridge.setWorkspaceFilter('ws-perf');
          useWorkbench.getState().enterSessionMode();
          const s1 = useWorkbench.getState();
          const afterEnterBound = {
            route: s1.route,
            sessionModeWorkspaceId: s1.sessionModeWorkspaceId,
            sessionModeSessionId: s1.sessionModeSessionId,
            readingSessionId: s1.reading.session?.id ?? null,
            projectId: s1.projectId,
            selectedId: s1.selectedId,
            selectedIds: [...s1.selectedIds],
            viewport: { ...s1.viewport },
          };

          // 2. Session -> Canvas restores canvas cleanly without touching viewport or selection
          useWorkbench.getState().enterCanvasMode();
          const s2 = useWorkbench.getState();
          const afterReturnCanvas = {
            route: s2.route,
            projectId: s2.projectId,
            selectedId: s2.selectedId,
            selectedIds: [...s2.selectedIds],
            viewport: { ...s2.viewport },
          };

          // 3. Switching Workspace Scope to 全部工作区 ('') and entering Session Mode stays unbound (null) even when defaultWorkspaceId exists
          sidebarBridge.setWorkspaceFilter('');
          useWorkbench.setState({
            projectId: 'proj-unbound',
            projectName: '本地吞吐基线｜未绑定',
            phytoryWorkspaceId: null,
            reading: { session: { id: 'sess-fallback-reading' } },
          });
          useWorkbench.getState().enterSessionMode();
          const s3 = useWorkbench.getState();
          const afterEnterUnbound = {
            route: s3.route,
            sessionModeWorkspaceId: s3.sessionModeWorkspaceId,
            sessionModeSessionId: s3.sessionModeSessionId,
          };

          // 4. Legacy dynamic setRoute('sessions') normalizes to 'session'
          useWorkbench.getState().enterCanvasMode();
          useWorkbench.getState().setRoute('sessions');
          const afterLegacySetRoute = { route: useWorkbench.getState().route };

          // 5. sidebarBridge APIs
          const snapshot = await sidebarBridge.snapshot();
          const projectWorkspaces = snapshot.projects.map((p) => ({ id: p.id, workspaceId: p.workspaceId }));
          let modeNotifications = 0;
          const offMode = sidebarBridge.subscribeWorkbenchMode(() => { modeNotifications += 1; });

          sidebarBridge.openSessionMode('sess-from-sidebar', { workspaceId: 'ws-cache' });
          const modeAfterOpenSession = sidebarBridge.readWorkbenchMode();

          sidebarBridge.setWorkspaceFilter('ws-perf');
          const modeAfterFilterInSession = sidebarBridge.readWorkbenchMode();

          sidebarBridge.openCanvas();
          sidebarBridge.setWorkspaceFilter('ws-cache');
          const modeAfterFilterInCanvas = sidebarBridge.readWorkbenchMode();

          sidebarBridge.createSessionInMode('ws-cache');
          const modeAfterCreateNew = sidebarBridge.readWorkbenchMode();

          // Empty stage refuses to enter Presentation Mode (#F7)
          workbenchPanelCoordinator.enterStagePresentation('ws-cache');
          const modeDuringEmptyStageAttempt = sidebarBridge.readWorkbenchMode();

          // Stage Presentation Mode updates WorkbenchModeSnapshot.stagePresentation and triggers subscribeWorkbenchMode
          const notificationsBeforePresent = modeNotifications;
          workbenchPanelCoordinator.enterStagePresentation('ws-cache', { reportId: 'report-1' });
          const modeDuringPresentation = sidebarBridge.readWorkbenchMode();
          const notificationsAfterEnterPresent = modeNotifications;

          // Switching route away from session immediately drops stagePresentation to false
          sidebarBridge.openCanvas();
          const modeAfterLeaveSession = sidebarBridge.readWorkbenchMode();
          workbenchPanelCoordinator.exitPresentation();

          // Extension Panel Presentation Mode (#F7) propagates through sidebarBridge so outer dsh sidebar collapses
          useWorkbench.getState().setRoute('panel-ledger' as any);
          const notificationsBeforeLedgerPresent = modeNotifications;
          workbenchPanelCoordinator.enterLedgerPresentation('panel-ledger');
          const modeDuringLedgerPresentation = sidebarBridge.readWorkbenchMode();
          const notificationsAfterLedgerPresent = modeNotifications;
          useWorkbench.getState().enterCanvasMode();
          const modeAfterExitLedgerPresentation = sidebarBridge.readWorkbenchMode();
          offMode();

          // 6. Global keyboard shortcuts Cmd/Ctrl+1 & Cmd/Ctrl+2
          useWorkbench.setState({
            route: 'canvas',
            readOnly: false,
            viewport: { x: 222, y: -88, zoom: 1.15 },
          });
          let cmd2Prevented = false;
          handleWorkbenchGlobalShortcut({
            key: '2', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
            preventDefault() { cmd2Prevented = true; },
          });
          const cmd2Route = useWorkbench.getState().route;

          let cmd1Prevented = false;
          handleWorkbenchGlobalShortcut({
            key: '1', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false,
            preventDefault() { cmd1Prevented = true; },
          });
          const cmd1Route = useWorkbench.getState().route;
          const viewportPreserved = { ...useWorkbench.getState().viewport };

          useWorkbench.setState({ readOnly: true, route: 'canvas' });
          let cmd2ReadOnlyPrevented = false;
          const cmd2ReadOnlyHandled = handleWorkbenchGlobalShortcut({
            key: '2', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
            preventDefault() { cmd2ReadOnlyPrevented = true; },
          });
          const readOnlyRoute = useWorkbench.getState().route;

          const primaryTabMapping = {
            canvas: primaryOfRoute('canvas'),
            session: primaryOfRoute('session'),
            sessions: primaryOfRoute('sessions'),
            aux: primaryOfRoute('aux'),
            customPack: primaryOfRoute('custom-ledger'),
          };

          resetWorkbenchStore();

          return {
            afterEnterBound,
            afterReturnCanvas,
            afterEnterUnbound,
            afterLegacySetRoute,
            bridgeChecks: {
              projectWorkspaces,
              modeNotifications,
              modeAfterOpenSession,
              modeAfterFilterInSession,
              modeAfterFilterInCanvas,
              modeAfterCreateNew,
              modeDuringEmptyStageAttempt,
              modeDuringPresentation,
              modeAfterLeaveSession,
              modeDuringLedgerPresentation,
              modeAfterExitLedgerPresentation,
              presentNotificationsDelta: notificationsAfterEnterPresent - notificationsBeforePresent,
              ledgerPresentNotificationsDelta: notificationsAfterLedgerPresent - notificationsBeforeLedgerPresent,
            },
            shortcutChecks: {
              cmd2Route,
              cmd2Prevented,
              cmd1Route,
              cmd1Prevented,
              viewportPreserved,
              cmd2BlockedReadOnly: !cmd2ReadOnlyHandled && !cmd2ReadOnlyPrevented,
              readOnlyRoute,
            },
            primaryTabMapping,
          };
        });
      }

      export function renderHeaderAndSessionViews() {
        const workspaces = [
          { workspaceId: 'ws-perf', title: '实验性能分析', path: '/tmp/ws-perf', sessionIds: ['sess-1'] },
        ];
        return withBrowserMock(workspaces, () => {
          clearDomainExtensions();
          rememberCanvasWorkspace('proj-1', 'ws-perf');

          const baseState = {
            ready: true,
            error: null,
            projectRecovery: null,
            source: 'project',
            projectId: 'proj-1',
            projectName: '延迟突增排查｜根因定位',
            readOnly: false,
            tutorialActive: false,
            presentation: false,
            locale: 'zh',
            nodes: [],
            edges: [],
            history: emptyHistory(),
          };

          // 1. Canvas mode (no domain packs)
          const canvasHtml = withWorkbenchSsrState(
            { ...baseState, route: 'canvas', phytoryWorkspaceId: 'ws-perf' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 2. Session mode bound workspace, no domain packs (MIT 通用底座)
          const sessionBoundBaseHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sessionModeWorkspaceId: 'ws-perf', sessionModeSessionId: 'sess-1' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 3. Session mode bound workspace + domain pack with reportPresets
          registerDomainExtension({
            id: 'metrics-pack',
            name: '指标分析扩展包',
            reportPresets: [
              {
                id: 'throughput-trend',
                title: '批次吞吐与失败率趋势',
                mode: 'sidecar',
                endpoint: '/api/reports/throughput',
                description: '展示近 7 日批次吞吐与 P99 延迟趋势',
                filters: [],
                readOnly: true,
              },
              {
                id: 'tail-latency',
                title: '长尾延迟分布',
                mode: 'sidecar',
                endpoint: '/api/reports/latency',
                filters: [],
                readOnly: true,
              },
            ],
          });
          const sessionBoundWithPackHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sessionModeWorkspaceId: 'ws-perf', sessionModeSessionId: 'sess-1' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 4. Session mode All workspaces scope (expanded sidebar)
          clearDomainExtensions();
          const sessionUnboundHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sidebarCollapsed: false, sessionModeWorkspaceId: null, sessionModeSessionId: null },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 4b. Session mode collapsed sidebar (56px rail): surfaces compact Workspace Scope chip
          const sessionCollapsedBoundHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sidebarCollapsed: true, sessionModeWorkspaceId: 'ws-perf', sessionModeSessionId: 'sess-1' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const sessionCollapsedAllHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sidebarCollapsed: true, sessionModeWorkspaceId: null, sessionModeSessionId: null },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const sessionCollapsedAllEnHtml = withWorkbenchSsrState(
            { ...baseState, locale: 'en', route: 'session', sidebarCollapsed: true, sessionModeWorkspaceId: null, sessionModeSessionId: null },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 5. With domain ledger extension (shows 扩展面板)
          registerDomainExtension({
            id: 'panel-pack',
            name: '隔离面板包',
            ledgerRoutes: [
              { id: 'panel-ledger', labelZh: '隔离视图', labelEn: 'Isolated View', isolatedPanelUrl: '/panel/index.html' },
            ],
          });
          const withLedgerExtensionHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sessionModeWorkspaceId: 'ws-perf', sessionModeSessionId: 'sess-1' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          workbenchPanelCoordinator.enterLedgerPresentation('panel-ledger');
          const ledgerPresentationHtml = withWorkbenchSsrState(
            {
              ...baseState,
              route: 'panel-ledger',
              sessionModeWorkspaceId: 'ws-perf',
              sessionModeSessionId: 'sess-1',
            },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          workbenchPanelCoordinator.exitPresentation();

          clearDomainExtensions();
          return {
            canvasHtml,
            sessionBoundBaseHtml,
            sessionBoundWithPackHtml,
            sessionUnboundHtml,
            sessionCollapsedBoundHtml,
            sessionCollapsedAllHtml,
            sessionCollapsedAllEnHtml,
            withLedgerExtensionHtml,
            ledgerPresentationHtml,
          };
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('dual-mode store actions, cross-mode context sync, sidebarBridge, and Cmd/Ctrl+1/2 shortcuts', async () => {
  const harness = await harnessPromise;
  const result = await harness.runStoreAndBridgeScenario();

  assert.deepEqual(result.afterEnterBound, {
    route: 'session',
    sessionModeWorkspaceId: 'ws-perf',
    sessionModeSessionId: 'sess-associated-1',
    readingSessionId: 'sess-associated-1',
    projectId: 'proj-bound',
    selectedId: 'node-alpha',
    selectedIds: ['node-alpha', 'node-beta'],
    viewport: { x: 145, y: -62, zoom: 1.35 },
  });

  assert.deepEqual(result.afterReturnCanvas, {
    route: 'canvas',
    projectId: 'proj-bound',
    selectedId: 'node-alpha',
    selectedIds: ['node-alpha', 'node-beta'],
    viewport: { x: 145, y: -62, zoom: 1.35 },
  });

  assert.deepEqual(result.afterEnterUnbound, {
    route: 'session',
    sessionModeWorkspaceId: null,
    sessionModeSessionId: 'sess-fallback-reading',
  });

  assert.equal(result.afterLegacySetRoute.route, 'session');

  assert.deepEqual(result.bridgeChecks.projectWorkspaces, [
    { id: 'proj-bound', workspaceId: 'ws-perf' },
    { id: 'proj-unbound', workspaceId: null },
  ]);
  const healthyPacks = {
    hasDegradedOrMissingDatasets: false,
    degradedCount: 0,
    missingDatasetCount: 0,
  };
  assert.ok(result.bridgeChecks.modeNotifications >= 4);
  assert.deepEqual(result.bridgeChecks.modeAfterOpenSession, {
    route: 'session',
    sessionId: 'sess-from-sidebar',
    workspaceId: 'ws-cache',
    workspaceFilter: 'ws-cache',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
    domainPackHealth: healthyPacks,
  });
  assert.deepEqual(result.bridgeChecks.modeAfterFilterInSession, {
    route: 'session',
    sessionId: 'sess-from-sidebar',
    workspaceId: 'ws-perf',
    workspaceFilter: 'ws-perf',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
    domainPackHealth: healthyPacks,
  });
  assert.deepEqual(result.bridgeChecks.modeAfterFilterInCanvas, {
    route: 'canvas',
    sessionId: 'sess-from-sidebar',
    workspaceId: 'ws-cache',
    workspaceFilter: 'ws-cache',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
    domainPackHealth: healthyPacks,
  });
  assert.deepEqual(result.bridgeChecks.modeAfterCreateNew, {
    route: 'session',
    sessionId: null,
    workspaceId: 'ws-cache',
    workspaceFilter: 'ws-cache',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
    domainPackHealth: healthyPacks,
  });
  assert.equal(result.bridgeChecks.modeDuringEmptyStageAttempt.stagePresentation, false);
  assert.equal(result.bridgeChecks.presentNotificationsDelta, 1);
  assert.deepEqual(result.bridgeChecks.modeDuringPresentation, {
    route: 'session',
    sessionId: null,
    workspaceId: 'ws-cache',
    workspaceFilter: 'ws-cache',
    stagePresentation: true,
    settingsCategory: null,
    settingsSection: null,
    domainPackHealth: healthyPacks,
  });
  assert.equal(result.bridgeChecks.modeAfterLeaveSession.route, 'canvas');
  assert.equal(result.bridgeChecks.modeAfterLeaveSession.stagePresentation, false);
  assert.equal(result.bridgeChecks.ledgerPresentNotificationsDelta, 1);
  assert.equal(result.bridgeChecks.modeDuringLedgerPresentation.route, 'panel-ledger');
  assert.equal(result.bridgeChecks.modeDuringLedgerPresentation.stagePresentation, true);
  assert.equal(result.bridgeChecks.modeAfterExitLedgerPresentation.route, 'canvas');
  assert.equal(result.bridgeChecks.modeAfterExitLedgerPresentation.stagePresentation, false);

  assert.equal(result.shortcutChecks.cmd2Route, 'session');
  assert.equal(result.shortcutChecks.cmd2Prevented, true);
  assert.equal(result.shortcutChecks.cmd1Route, 'canvas');
  assert.equal(result.shortcutChecks.cmd1Prevented, true);
  assert.deepEqual(result.shortcutChecks.viewportPreserved, { x: 222, y: -88, zoom: 1.15 });
  assert.equal(result.shortcutChecks.cmd2BlockedReadOnly, true);
  assert.equal(result.shortcutChecks.readOnlyRoute, 'canvas');

  assert.deepEqual(result.primaryTabMapping, {
    canvas: 'canvas',
    session: 'session',
    sessions: 'session',
    aux: 'aux',
    customPack: 'ledger',
  });
});

test('WorkbenchApp top header segmented switcher, Session Mode identity strip, and zero CopilotKit leakage', async () => {
  const harness = await harnessPromise;
  const {
    canvasHtml,
    sessionBoundBaseHtml,
    sessionBoundWithPackHtml,
    sessionUnboundHtml,
    sessionCollapsedBoundHtml,
    sessionCollapsedAllHtml,
    sessionCollapsedAllEnHtml,
    withLedgerExtensionHtml,
    ledgerPresentationHtml,
  } = harness.renderHeaderAndSessionViews();

  const headerOf = (html: string) => html.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';

  // 1. Canvas mode header: segmented 画布 ⌘1 | 会话 ⌘2, conditional 扩展面板 absent, 设置 present, no user avatar
  const canvasHeader = headerOf(canvasHtml);
  assert.match(canvasHeader, /data-workbench-mode-switch=""/);
  assert.match(canvasHeader, /data-workbench-primary-tab="canvas"[^>]*data-workbench-route-tab="canvas"[^>]*><span>画布<\/span><kbd[^>]*>⌘1<\/kbd>/);
  assert.match(canvasHeader, /data-workbench-primary-tab="session"[^>]*data-workbench-route-tab="session"[^>]*><span>会话<\/span><kbd[^>]*>⌘2<\/kbd>/);
  assert.match(canvasHeader, /data-workbench-primary-tab="aux"/);
  assert.doesNotMatch(canvasHeader, /data-workbench-primary-tab="ledger"/, '扩展面板 must stay hidden when no domain ledger routes exist');
  assert.match(canvasHeader, /data-header-workspace-chip=""/);
  assert.doesNotMatch(canvasHeader, /avatar|person/i, 'header must not render a far-right user avatar placeholder');

  // 2. Session mode header (sidebar expanded, 0 domain packs): zero duplicate workspace chip, zero static 通用工作台 placeholder, zero duplicate index pill
  const sessionBaseHeader = headerOf(sessionBoundBaseHtml);
  assert.doesNotMatch(sessionBaseHeader, /data-session-header-workspace-chip=""/, 'expanded sidebar owns Workspace Scope; header must not duplicate workspace chip');
  assert.doesNotMatch(sessionBaseHeader, /data-session-header-pack-pill=""/, '0 domain packs must not render static 通用工作台 placeholder pill');
  assert.doesNotMatch(sessionBaseHeader, /通用工作台|General Workbench/, 'must not render static General Workbench placeholder in header');
  assert.doesNotMatch(sessionBaseHeader, /data-session-header-index-pill=""/, 'Analysis Index pill belongs solely to WorkspaceReportStage');
  assert.doesNotMatch(sessionBaseHeader, /data-header-workspace-chip=""/, 'Canvas WorkspaceBindingChip must swap out in Session Mode');
  assert.match(sessionBoundBaseHtml, /data-session-mode-route=""/);
  assert.match(sessionBoundBaseHtml, /data-workspace-report-stage=""/);
  assert.match(sessionBoundBaseHtml, /data-session-chat-pane=""/);
  assert.match(sessionBoundBaseHtml, /data-session-chat-active-id="sess-1"/);

  // 3. Session mode header + stage with domain pack reportPresets (#F6 + ADR-0026 deduplicated chrome)
  const sessionPackHeader = headerOf(sessionBoundWithPackHtml);
  assert.doesNotMatch(sessionPackHeader, /data-session-header-workspace-chip=""/, 'expanded sidebar must suppress header workspace chip even with active domain pack');
  assert.match(sessionPackHeader, /data-session-header-pack-pill=""[^>]*>指标分析扩展包<\/span>/);
  assert.doesNotMatch(sessionPackHeader, /预设报表|preset reports/i, 'header must not repeat preset report counts');
  assert.doesNotMatch(sessionPackHeader, /wb-status--on-session/, 'duplicate wb-status--on-session block must be removed');
  assert.doesNotMatch(sessionBoundWithPackHtml, /data-session-return-canvas=""/, 'redundant 返回画布 button must be removed from report stage');
  assert.equal((sessionBoundWithPackHtml.match(/data-report-stage-preset-count="2"/g) ?? []).length, 1, 'exactly one authoritative preset count badge');
  assert.match(sessionBoundWithPackHtml, /data-report-preset-card="throughput-trend"/);
  assert.match(sessionBoundWithPackHtml, /批次吞吐与失败率趋势/);
  assert.match(sessionBoundWithPackHtml, /data-report-preset-card="tail-latency"/);

  // 4. Session mode All workspaces scope: expanded sidebar has no header workspace chip; collapsed sidebar surfaces 全部工作区 / All workspaces chip
  const sessionUnboundHeader = headerOf(sessionUnboundHtml);
  assert.doesNotMatch(sessionUnboundHeader, /data-session-header-workspace-chip=""/);
  assert.doesNotMatch(sessionUnboundHeader, /未绑定工作区/);
  assert.match(sessionUnboundHtml, /data-session-unbound-banner=""/);
  assert.match(sessionUnboundHtml, /data-session-scope-banner="all"/);
  assert.match(sessionUnboundHtml, /当前为全部工作区视角/);
  assert.doesNotMatch(sessionUnboundHtml, /当前会话模式未绑定工作区/);

  const sessionCollapsedBoundHeader = headerOf(sessionCollapsedBoundHtml);
  assert.match(sessionCollapsedBoundHeader, /data-session-header-identity=""/);
  assert.match(sessionCollapsedBoundHeader, /data-session-header-workspace-chip=""[^>]*data-session-workspace-state="bound"/);
  assert.match(sessionCollapsedBoundHeader, /aria-haspopup="menu"/);
  assert.match(sessionCollapsedBoundHeader, /<span class="wb-workspace-chip-label">实验性能分析<\/span>/);
  assert.match(sessionCollapsedBoundHeader, /aria-label="工作区：实验性能分析，切换工作区视角"/);
  assert.doesNotMatch(sessionCollapsedBoundHeader, /data-session-header-pack-pill=""/);

  const sessionCollapsedAllHeader = headerOf(sessionCollapsedAllHtml);
  assert.match(sessionCollapsedAllHeader, /data-session-header-workspace-chip=""[^>]*data-session-workspace-state="all"/);
  assert.match(sessionCollapsedAllHeader, /全部工作区/);
  assert.doesNotMatch(sessionCollapsedAllHeader, /未绑定工作区|is-unbound/, 'Session Mode All workspaces scope must never use 未绑定工作区 or is-unbound');

  const sessionCollapsedAllEnHeader = headerOf(sessionCollapsedAllEnHtml);
  assert.match(sessionCollapsedAllEnHeader, /data-session-header-workspace-chip=""[^>]*data-session-workspace-state="all"/);
  assert.match(sessionCollapsedAllEnHeader, /All workspaces/);
  assert.doesNotMatch(sessionCollapsedAllEnHeader, /Unbound workspace|is-unbound/);
  assert.match(sessionCollapsedAllEnHtml, /Viewing all workspaces/);
  assert.doesNotMatch(sessionCollapsedAllEnHtml, /No workspace bound for Session Mode/);

  // 5. Conditional 扩展面板 appears only when domain pack registers ledgerRoutes
  const ledgerHeader = headerOf(withLedgerExtensionHtml);
  assert.match(ledgerHeader, /data-workbench-primary-tab="ledger"[^>]*>扩展面板<\/button>/);

  // 5b. Extension Panel Presentation Mode renders non-overlapping top strip (#F7)
  assert.match(ledgerPresentationHtml, /class="wb-shell is-stage-presenting"/);
  assert.match(ledgerPresentationHtml, /data-ledger-presentation-bar=""/);
  assert.match(ledgerPresentationHtml, /演示态 · 仅用于结构展示/);
  assert.match(ledgerPresentationHtml, /data-ledger-presentation-exit=""[^>]*>退出全幅演示 \(Esc\)</);
  assert.doesNotMatch(ledgerPresentationHtml, /class="wb-presentation-exit"/, 'floating overlay exit button must be replaced by non-overlapping top bar');

  // 6. Strict zero CopilotKit / A2UI brand leakage across all rendered views
  for (const html of [
    canvasHtml,
    sessionBoundBaseHtml,
    sessionBoundWithPackHtml,
    sessionUnboundHtml,
    sessionCollapsedBoundHtml,
    sessionCollapsedAllHtml,
    sessionCollapsedAllEnHtml,
    withLedgerExtensionHtml,
    ledgerPresentationHtml,
  ]) {
    assert.doesNotMatch(html, /CopilotKit|A2UI/i, 'rendered workbench UI must never expose CopilotKit or A2UI brand strings');
  }
});
