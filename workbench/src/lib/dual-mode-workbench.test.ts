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
      };
      modeAfterFilterInSession: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
      };
      modeAfterFilterInCanvas: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
      };
      modeAfterCreateNew: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
      };
      modeDuringEmptyStageAttempt: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
      };
      modeDuringPresentation: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
      };
      modeAfterLeaveSession: {
        route: string;
        sessionId: string | null;
        workspaceId: string | null;
        workspaceFilter: string;
        stagePresentation: boolean;
        settingsCategory: string | null;
        settingsSection: string | null;
      };
      presentNotificationsDelta: number;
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
    sessionBoundWithPresetsHtml: string;
    sessionUnboundHtml: string;
    sessionCollapsedBoundHtml: string;
    sessionCollapsedAllHtml: string;
    sessionCollapsedAllEnHtml: string;
    stagePresentationHtml: string;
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
      import { setupSsrBrowserMock } from './test-tsx-ssr.ts';
      import { workbenchPanelCoordinator } from './isolated-panel-coordinator.ts';

      function setupBrowserMock(workspaces) {
        const mock = setupSsrBrowserMock({
          workspaces,
          fetch: true,
          syncSetTimeout: true,
          onCleanup: resetWorkspaceOnboardingCache,
        });
        resetWorkspaceOnboardingCache();
        return mock;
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
            fallbackUnknown: primaryOfRoute('retired-ledger-route'),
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
              presentNotificationsDelta: notificationsAfterEnterPresent - notificationsBeforePresent,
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
          useSessionStageStore.getState().reset();
          rememberCanvasWorkspace('proj-1', 'ws-perf');

          const baseState = {
            ready: true,
            error: null,
            projectRecovery: null,
            source: 'project',
            projectId: 'proj-1',
            projectName: '延迟突增排查｜根因定位',
            readOnly: false,
            recordPresentation: false,
            locale: 'zh',
            nodes: [],
            edges: [],
            history: emptyHistory(),
          };

          // 1. Canvas mode
          const canvasHtml = withWorkbenchSsrState(
            { ...baseState, route: 'canvas', phytoryWorkspaceId: 'ws-perf' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 2. Session mode bound workspace, empty report stage
          const sessionBoundBaseHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sessionModeWorkspaceId: 'ws-perf', sessionModeSessionId: 'sess-1' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 3. Session mode bound workspace + workspace saved views
          const savedViewCards = [
            {
              id: 'throughput-trend',
              viewId: 'throughput-trend',
              kind: 'saved_view',
              title: '批次吞吐与失败率趋势',
              description: '展示近 7 日批次吞吐与 P99 延迟趋势',
              badge: '已保存视图',
              source: 'workspace_view',
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [{ id: 'b1', kind: 'summary', title: '吞吐摘要', markdown: '正常' }],
            },
            {
              id: 'tail-latency',
              viewId: 'tail-latency',
              kind: 'saved_view',
              title: '长尾延迟分布',
              badge: '已保存视图',
              source: 'workspace_view',
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [{ id: 'b2', kind: 'summary', title: '延迟摘要', markdown: 'P99 稳定' }],
            },
          ];
          useSessionStageStore.getState().seedStageState('ws-perf', { loadedOnce: true });
          useSessionStageStore.getState().seedCards('ws-perf', savedViewCards as any);
          const syncStageInitial = () => {
            const stInit = useSessionStageStore.getInitialState();
            stInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
          };
          syncStageInitial();
          const sessionBoundWithPresetsHtml = withWorkbenchSsrState(
            { ...baseState, route: 'session', sessionModeWorkspaceId: 'ws-perf', sessionModeSessionId: 'sess-1' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 4. Session mode All workspaces scope (expanded sidebar)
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
            { ...baseState, locale: 'en', route: 'session', sidebarCollapsed: true, sessionModeSessionId: null, sessionModeWorkspaceId: null },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // 5. Stage Presentation Mode renders non-overlapping presentation bar
          workbenchPanelCoordinator.enterStagePresentation('ws-perf', {
            reportId: 'throughput-trend',
            notice: '演示态 · 仅用于结构展示',
          });
          syncStageInitial();
          const stagePresentationHtml = withWorkbenchSsrState(
            {
              ...baseState,
              route: 'session',
              sessionModeWorkspaceId: 'ws-perf',
              sessionModeSessionId: 'sess-1',
            },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          workbenchPanelCoordinator.exitPresentation();
          useSessionStageStore.getState().reset();
          syncStageInitial();

          clearDomainExtensions();
          return {
            canvasHtml,
            sessionBoundBaseHtml,
            sessionBoundWithPresetsHtml,
            sessionUnboundHtml,
            sessionCollapsedBoundHtml,
            sessionCollapsedAllHtml,
            sessionCollapsedAllEnHtml,
            stagePresentationHtml,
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
  assert.ok(result.bridgeChecks.modeNotifications >= 4);
  assert.deepEqual(result.bridgeChecks.modeAfterOpenSession, {
    route: 'session',
    sessionId: 'sess-from-sidebar',
    workspaceId: 'ws-cache',
    workspaceFilter: 'ws-cache',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
  });
  assert.deepEqual(result.bridgeChecks.modeAfterFilterInSession, {
    route: 'session',
    sessionId: 'sess-from-sidebar',
    workspaceId: 'ws-perf',
    workspaceFilter: 'ws-perf',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
  });
  assert.deepEqual(result.bridgeChecks.modeAfterFilterInCanvas, {
    route: 'canvas',
    sessionId: 'sess-from-sidebar',
    workspaceId: 'ws-cache',
    workspaceFilter: 'ws-cache',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
  });
  assert.deepEqual(result.bridgeChecks.modeAfterCreateNew, {
    route: 'session',
    sessionId: null,
    workspaceId: 'ws-cache',
    workspaceFilter: 'ws-cache',
    stagePresentation: false,
    settingsCategory: null,
    settingsSection: null,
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
  });
  assert.equal(result.bridgeChecks.modeAfterLeaveSession.route, 'canvas');
  assert.equal(result.bridgeChecks.modeAfterLeaveSession.stagePresentation, false);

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
    fallbackUnknown: 'canvas',
  });
});

test('WorkbenchApp top header segmented switcher, Session Mode identity strip, workspace saved views, and zero CopilotKit leakage', async () => {
  const harness = await harnessPromise;
  const {
    canvasHtml,
    sessionBoundBaseHtml,
    sessionBoundWithPresetsHtml,
    sessionUnboundHtml,
    sessionCollapsedBoundHtml,
    sessionCollapsedAllHtml,
    sessionCollapsedAllEnHtml,
    stagePresentationHtml,
  } = harness.renderHeaderAndSessionViews();

  const headerOf = (html: string) => html.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';

  // 1. Canvas mode header: segmented 画布 ⌘1 | 会话 ⌘2, retired 扩展面板 absent, 设置 present, no user avatar
  const canvasHeader = headerOf(canvasHtml);
  assert.match(canvasHeader, /data-workbench-mode-switch=""/);
  assert.match(canvasHeader, /data-workbench-primary-tab="canvas"[^>]*data-workbench-route-tab="canvas"[^>]*><span>画布<\/span><kbd[^>]*>⌘1<\/kbd>/);
  assert.match(canvasHeader, /data-workbench-primary-tab="session"[^>]*data-workbench-route-tab="session"[^>]*><span>会话<\/span><kbd[^>]*>⌘2<\/kbd>/);
  assert.match(canvasHeader, /data-workbench-primary-tab="aux"/);
  assert.doesNotMatch(canvasHeader, /data-workbench-primary-tab="ledger"/);
  assert.match(canvasHeader, /data-header-workspace-chip=""/);
  assert.doesNotMatch(canvasHeader, /avatar|person/i, 'header must not render a far-right user avatar placeholder');

  // 2. Session mode header (sidebar expanded): zero duplicate workspace chip, zero static 通用工作台 placeholder, zero duplicate index pill
  const sessionBaseHeader = headerOf(sessionBoundBaseHtml);
  assert.doesNotMatch(sessionBaseHeader, /data-session-header-workspace-chip=""/, 'expanded sidebar owns Workspace Scope; header must not duplicate workspace chip');
  assert.doesNotMatch(sessionBaseHeader, /data-session-header-pack-pill=""/);
  assert.doesNotMatch(sessionBaseHeader, /通用工作台|General Workbench/, 'must not render static General Workbench placeholder in header');
  assert.doesNotMatch(sessionBaseHeader, /data-session-header-index-pill=""/, 'Analysis Index pill belongs solely to WorkspaceReportStage');
  assert.doesNotMatch(sessionBaseHeader, /data-header-workspace-chip=""/, 'Canvas WorkspaceBindingChip must swap out in Session Mode');
  assert.match(sessionBoundBaseHtml, /data-session-mode-route=""/);
  assert.match(sessionBoundBaseHtml, /data-workspace-report-stage=""/);
  assert.match(sessionBoundBaseHtml, /data-session-chat-pane=""/);
  assert.match(sessionBoundBaseHtml, /data-session-chat-active-id="sess-1"/);

  // 3. Session mode header + stage with workspace saved views (zero Preset Report chrome)
  const sessionPresetsHeader = headerOf(sessionBoundWithPresetsHtml);
  assert.doesNotMatch(sessionPresetsHeader, /data-session-header-workspace-chip=""/);
  assert.doesNotMatch(sessionPresetsHeader, /data-session-header-pack-pill=""/);
  assert.doesNotMatch(sessionBoundWithPresetsHtml, /预设报表|preset reports/i, 'retired Preset Reports copy must not appear anywhere in Session Mode');
  assert.doesNotMatch(sessionPresetsHeader, /wb-status--on-session/, 'duplicate wb-status--on-session block must be removed');
  assert.doesNotMatch(sessionBoundWithPresetsHtml, /data-session-return-canvas=""/, 'redundant 返回画布 button must be removed from report stage');
  assert.doesNotMatch(sessionBoundWithPresetsHtml, /data-report-stage-preset-count=/, 'retired preset count badge must not render');
  assert.match(sessionBoundWithPresetsHtml, /data-report-stage-tab="views"[^>]*>已保存视图<\/button>/);
  assert.match(sessionBoundWithPresetsHtml, /data-report-saved-view-card="throughput-trend"/);
  assert.match(sessionBoundWithPresetsHtml, /批次吞吐与失败率趋势/);
  assert.match(sessionBoundWithPresetsHtml, /data-report-saved-view-card="tail-latency"/);

  // 4. Session mode without concrete workspace: no persistent "Viewing all workspaces" stage banner (ADR-0038 Clause 5)
  const sessionUnboundHeader = headerOf(sessionUnboundHtml);
  assert.doesNotMatch(sessionUnboundHeader, /data-session-header-workspace-chip=""/);
  assert.doesNotMatch(sessionUnboundHeader, /未绑定工作区/);
  assert.doesNotMatch(sessionUnboundHtml, /data-session-unbound-banner=""/);
  assert.doesNotMatch(sessionUnboundHtml, /data-session-scope-banner="all"/);
  assert.doesNotMatch(sessionUnboundHtml, /当前为全部工作区视角/);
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
  assert.doesNotMatch(sessionCollapsedAllEnHtml, /Viewing all workspaces/);
  assert.doesNotMatch(sessionCollapsedAllEnHtml, /data-session-unbound-banner=/);
  assert.doesNotMatch(sessionCollapsedAllEnHtml, /No workspace bound for Session Mode/);

  // 5. Stage Presentation Mode renders non-overlapping top strip
  assert.match(stagePresentationHtml, /class="wb-shell is-stage-presenting"/);
  assert.match(stagePresentationHtml, /data-stage-presentation="on"/);
  assert.match(stagePresentationHtml, /data-stage-presentation-bar=""/);
  assert.match(stagePresentationHtml, /演示态 · 仅用于结构展示/);
  assert.match(stagePresentationHtml, /data-stage-presentation-exit=""/);

  // 6. Strict zero CopilotKit / A2UI brand leakage across all rendered views
  for (const html of [
    canvasHtml,
    sessionBoundBaseHtml,
    sessionBoundWithPresetsHtml,
    sessionUnboundHtml,
    sessionCollapsedBoundHtml,
    sessionCollapsedAllHtml,
    sessionCollapsedAllEnHtml,
    stagePresentationHtml,
  ]) {
    assert.doesNotMatch(html, /CopilotKit|A2UI|OpenUI/i, 'rendered workbench UI must never expose CopilotKit, A2UI, or OpenUI brand strings');
  }
});
