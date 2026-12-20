import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CanvasExecutionView } from './canvas-turn/index.ts';
import {
  rememberCanvasWorkspace,
  resolveCanvasWorkspaceBinding,
} from './canvas-workspace-selection.ts';
import {
  createInMemoryHostEnvironmentPort,
  withHostEnvironmentPortAsync,
} from './host-environment-port.ts';
import { emptyHistory } from './history.ts';
import {
  createSessionTurnRegistry,
  type SessionTurnActivityEntry,
} from './session-turn-registry.ts';
import { createInMemoryHostTurnPort } from './host-turn-runtime.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import {
  formatUnifiedActivityPillLabel,
  navigateToUnifiedActivity,
  projectUnifiedAgentActivity,
} from './unified-agent-activity.ts';
import { resetWorkbenchStore, useWorkbench } from '../store.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

function makeCanvasView(overrides: {
  projectId: string;
  nodeId: string;
  startedAt: string;
  running?: boolean;
  answerable?: boolean;
  toolName?: string | null;
  orphaned?: boolean;
}): CanvasExecutionView {
  return {
    execution: {
      version: 1,
      projectId: overrides.projectId,
      nodeId: overrides.nodeId,
      attemptId: `att-${overrides.nodeId}`,
      startedAt: overrides.startedAt,
      delivery: 'accepted',
      observation: overrides.running === false ? 'completed' : 'running',
    },
    ...(overrides.orphaned ? { orphaned: true } : {}),
    host: {
      openState: 'open',
      running: overrides.running ?? true,
      removed: false,
      error: null,
      interaction: overrides.answerable
        ? {
            key: `int-${overrides.nodeId}`,
            kind: 'approval',
            sessionId: `sess-${overrides.nodeId}`,
            toolName: overrides.toolName ?? 'run_python',
            callId: `call-${overrides.nodeId}`,
            reason: '需要确认',
            answerable: true,
          }
        : null,
    },
  };
}

test('Q8=A: projectUnifiedAgentActivity merges Canvas + Session turns, prioritizes approvals over running (earliest first), and filters orphans', () => {
  const canvasViews: Record<string, CanvasExecutionView> = {
    'p1:n-running-early': makeCanvasView({
      projectId: 'p1',
      nodeId: 'n-running-early',
      startedAt: '2026-01-01T00:00:05.000Z',
      running: true,
    }),
    'p1:n-approval-late': makeCanvasView({
      projectId: 'p1',
      nodeId: 'n-approval-late',
      startedAt: '2026-01-01T00:00:30.000Z',
      running: true,
      answerable: true,
      toolName: 'bash',
    }),
    'p1:n-orphan': makeCanvasView({
      projectId: 'p1',
      nodeId: 'n-orphan',
      startedAt: '2026-01-01T00:00:01.000Z',
      running: true,
      answerable: true,
      orphaned: true,
    }),
  };

  const sessionEntries: SessionTurnActivityEntry[] = [
    {
      sessionKey: 'sess-approval-early',
      sessionId: 'sess-approval-early',
      originWorkspaceId: 'ws-1',
      status: 'attention',
      createdAt: Date.parse('2026-01-01T00:00:10.000Z'),
      title: '会话 A（待审批）',
      approvalCount: 1,
      toolName: 'write_file',
    },
    {
      sessionKey: 'sess-running-mid',
      sessionId: 'sess-running-mid',
      originWorkspaceId: 'ws-2',
      status: 'running',
      createdAt: Date.parse('2026-01-01T00:00:15.000Z'),
      title: '会话 B（运行中）',
      approvalCount: 0,
      toolName: null,
    },
  ];

  const snap = projectUnifiedAgentActivity(canvasViews, sessionEntries, 'zh');
  assert.equal(snap.attentionCount, 2);
  assert.equal(snap.runningCount, 2);
  assert.equal(snap.totalCount, 4);
  assert.deepEqual(
    snap.items.map((item) => item.id),
    [
      'session:sess-approval-early',
      'canvas:p1:n-approval-late',
      'canvas:p1:n-running-early',
      'session:sess-running-mid',
    ],
  );
  assert.equal(snap.firstTarget?.id, 'session:sess-approval-early');
  assert.equal(formatUnifiedActivityPillLabel(snap, 'zh'), '2 项待你确认 · 2 运行中');
  assert.equal(formatUnifiedActivityPillLabel(snap, 'en'), '2 awaiting approval · 2 running');

  // Running-only pill label
  const runningOnly = projectUnifiedAgentActivity(
    { 'p1:n-running-early': canvasViews['p1:n-running-early'] },
    [],
    'zh',
  );
  assert.equal(formatUnifiedActivityPillLabel(runningOnly, 'zh'), '1 个 Agent 运行中');
  assert.equal(formatUnifiedActivityPillLabel(runningOnly, 'en'), '1 agent running');
});

test('Q8=A: clicking a Session target switches route, selects sessionId, and syncs Workspace Scope without altering Canvas Workspace Binding (ADR-0025)', async () => {
  await withHostEnvironmentPortAsync(createInMemoryHostEnvironmentPort(), async () => {
    rememberCanvasWorkspace('proj-canvas-q8-1', 'ws-canvas');

    resetWorkbenchStore({
      ready: true,
      source: 'project',
      readOnly: false,
      route: 'canvas',
      projectId: 'proj-canvas-q8-1',
      projectName: '画布一',
      phytoryWorkspaceId: 'ws-canvas',
      sessionModeWorkspaceId: 'ws-canvas',
      sessionModeSessionId: null,
      history: emptyHistory(),
    });

    const registry = createSessionTurnRegistry({ host: createInMemoryHostTurnPort() });
    registry.seedSessionSnapshot('sess-bg-w2', {
      workspaceId: 'ws-session-origin',
      sending: true,
      approvals: [
        {
          id: 'appr-bg-1',
          kind: 'confirm',
          name: 'run_python',
          toolName: 'run_python',
          callId: 'call-bg-1',
          reason: '需要单次许可',
          query: 'python3 check.py',
          arguments: null,
        },
      ],
    });

    const projected = projectUnifiedAgentActivity({}, registry.getActiveActivities(), 'zh');
    assert.equal(projected.firstTarget?.kind, 'session');

    const jumped = await navigateToUnifiedActivity(projected.firstTarget);
    assert.equal(jumped, true);

    const wb = useWorkbench.getState();
    assert.equal(wb.route, 'session');
    assert.equal(wb.sessionModeSessionId, 'sess-bg-w2');
    assert.equal(wb.sessionModeWorkspaceId, 'ws-session-origin');
    // ADR-0038 invariant: active canvas's workspace ownership MUST remain untouched!
    assert.equal(wb.phytoryWorkspaceId, 'ws-canvas');
    assert.equal(resolveCanvasWorkspaceBinding('proj-canvas-q8-1', [], []).workspaceId, 'ws-canvas');

    // Unbound session target clears Workspace Scope without touching Canvas Workspace Binding
    registry.seedSessionSnapshot('sess-unbound', {
      workspaceId: null,
      sending: true,
    });
    const unboundTarget = projectUnifiedAgentActivity({}, registry.getActiveActivities(), 'zh')
      .sessionItems.find((item) => item.sessionId === 'sess-unbound') ?? null;
    assert.ok(unboundTarget);
    await navigateToUnifiedActivity(unboundTarget);
    const wbUnbound = useWorkbench.getState();
    assert.equal(wbUnbound.route, 'session');
    assert.equal(wbUnbound.sessionModeSessionId, 'sess-unbound');
    assert.equal(wbUnbound.sessionModeWorkspaceId, null);
    assert.equal(wbUnbound.phytoryWorkspaceId, 'ws-canvas');

    // Canvas target switches project when needed, enters canvas route, focuses node, and opens execution drawer
    const calls: string[] = [];
    await navigateToUnifiedActivity(
      {
        kind: 'canvas',
        id: 'canvas:proj-canvas-2:node-99',
        status: 'attention',
        createdAt: 100,
        projectId: 'proj-canvas-2',
        nodeId: 'node-99',
        sessionId: 'sess-99',
        toolName: 'bash',
        label: '画布节点 node-99',
      },
      {
        getWorkbenchState: () => ({
          projectId: 'proj-canvas-1',
          switchProject: async (id: string) => {
            calls.push(`switch:${id}`);
            return true;
          },
          setRoute: (route) => {
            calls.push(`route:${route}`);
          },
          focusNode: (nodeId) => {
            calls.push(`focus:${nodeId}`);
          },
          enterSessionMode: () => {
            calls.push('enterSession');
          },
        }),
        openExecutionDrawer: (nodeId) => {
          calls.push(`drawer:${nodeId}`);
        },
      },
    );
    assert.deepEqual(calls, [
      'switch:proj-canvas-2',
      'route:canvas',
      'focus:node-99',
      'drawer:node-99',
    ]);

    registry.reset();
    resetWorkbenchStore();
  });
});

interface AppPillHarness {
  renderUnifiedHeaderPill: () => {
    singleSessionApprovalHtml: string;
    multiActivityHtml: string;
    idleCanvasHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = loadTsxHarness<AppPillHarness>({
  resolveDir,
  sourcefile: 'unified-activity-pill-harness.tsx',
  portalInline: true,
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { WorkbenchApp } from '../App.tsx';
    import { useCanvasExecutions } from './canvas-turn/index.ts';
    import {
  createInMemoryHostEnvironmentPort,
  withHostEnvironmentPortAsync,
} from './host-environment-port.ts';
import { emptyHistory } from './history.ts';
    import { sessionTurnRegistry } from './session-turn-registry.ts';
    import { resetWorkbenchStore, useWorkbench } from '../store.ts';

    function withSsrEnv<T>(run: () => T): T {
      const g = globalThis as Record<string, unknown>;
      const prevWindow = g.window;
      const prevDocument = g.document;
      g.document = { title: '', body: {}, addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null };
      g.window = {
        innerWidth: 1440,
        innerHeight: 900,
        location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080', protocol: 'http:', search: '' },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
      };
      try {
        return run();
      } finally {
        if (prevWindow === undefined) delete g.window; else g.window = prevWindow;
        if (prevDocument === undefined) delete g.document; else g.document = prevDocument;
      }
    }

    function renderApp(): string {
      const wbInit = useWorkbench.getInitialState() as Record<string, unknown>;
      const wbCur = useWorkbench.getState() as Record<string, unknown>;
      const prevWb: Record<string, unknown> = {};
      for (const k of ['ready', 'source', 'route', 'locale', 'projectId', 'projectName', 'readOnly', 'presentation']) {
        prevWb[k] = wbInit[k];
        wbInit[k] = wbCur[k];
      }
      const exInit = useCanvasExecutions.getInitialState() as Record<string, unknown>;
      const prevViews = exInit.views;
      exInit.views = useCanvasExecutions.getState().views;
      try {
        return renderToStaticMarkup(React.createElement(WorkbenchApp));
      } finally {
        Object.assign(wbInit, prevWb);
        exInit.views = prevViews;
      }
    }

    export function renderUnifiedHeaderPill() {
      return withSsrEnv(() => {
        try {
          sessionTurnRegistry.reset();
          useCanvasExecutions.setState({ views: {} });
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            route: 'canvas',
            locale: 'zh',
            projectId: 'proj-1',
            projectName: '测试画布',
            readOnly: false,
            history: emptyHistory(),
          });

          const idleCanvasHtml = renderApp();

          sessionTurnRegistry.seedSessionSnapshot('sess-appr-1', {
            workspaceId: 'ws-1',
            sending: true,
            hostSessionMeta: { id: 'sess-appr-1', title: '纵向检验对话' },
            approvals: [
              {
                id: 'a1',
                kind: 'confirm',
                name: 'run_python',
                toolName: 'run_python',
                query: 'python3 check.py',
                arguments: null,
              },
            ],
          });
          const singleSessionApprovalHtml = renderApp();

          useCanvasExecutions.setState({
            views: {
              'proj-1:node-7': {
                execution: {
                  version: 1,
                  projectId: 'proj-1',
                  nodeId: 'node-7',
                  attemptId: 'att-7',
                  startedAt: '2026-01-01T00:00:20.000Z',
                  delivery: 'accepted',
                  observation: 'running',
                },
                host: { openState: 'open', running: true, removed: false, error: null, interaction: null },
              },
            },
          });
          const multiActivityHtml = renderApp();

          return { singleSessionApprovalHtml, multiActivityHtml, idleCanvasHtml };
        } finally {
          sessionTurnRegistry.reset();
          useCanvasExecutions.setState({ views: {} });
          resetWorkbenchStore();
        }
      });
    }
  `,
}).then((loaded) => {
  disposeHarness = loaded.dispose;
  return loaded.exports;
});

test('Q8=A: WorkbenchApp header pill renders unified Canvas + Session counts and multi-activity toggle', async () => {
  const harness = await harnessPromise;
  const out = harness.renderUnifiedHeaderPill();

  assert.doesNotMatch(out.idleCanvasHtml, /data-agent-activity-pill=""/);

  // Single Session Mode approval renders in Canvas Mode header with attention class & session target kind
  assert.match(out.singleSessionApprovalHtml, /data-agent-activity-pill=""/);
  assert.match(out.singleSessionApprovalHtml, /wb-agent-activity-pill is-attention/);
  assert.match(out.singleSessionApprovalHtml, /data-agent-activity-attention="1"/);
  assert.match(out.singleSessionApprovalHtml, /data-agent-activity-running="0"/);
  assert.match(out.singleSessionApprovalHtml, /data-agent-activity-target-kind="session"/);
  assert.match(out.singleSessionApprovalHtml, /1 项待你确认/);
  assert.doesNotMatch(out.singleSessionApprovalHtml, /data-agent-activity-menu-toggle=""/);

  // Multiple activities (1 Session approval + 1 Canvas running) show unified count + menu toggle
  assert.match(out.multiActivityHtml, /data-agent-activity-attention="1"/);
  assert.match(out.multiActivityHtml, /data-agent-activity-running="1"/);
  assert.match(out.multiActivityHtml, /data-agent-activity-total="2"/);
  assert.match(out.multiActivityHtml, /1 项待你确认 · 1 运行中/);
  assert.match(out.multiActivityHtml, /data-agent-activity-menu-toggle=""/);
});

test('#311: projectUnifiedAgentActivity integrates CUA active apps & pending approvals (both cua-app-access form and standard approval), preserves attention > running priority, deduplicates session CUA approval, and jumps directly to owning session', async () => {
  const runningCanvas: Record<string, CanvasExecutionView> = {
    'p1:n-early': makeCanvasView({
      projectId: 'p1',
      nodeId: 'n-early',
      startedAt: '2026-01-01T00:00:01.000Z',
      running: true,
    }),
  };

  // Session entry already mirroring the same cua-app-access approval for sess-cua-appr (must not double-count!)
  const sessionEntries: SessionTurnActivityEntry[] = [
    {
      sessionKey: 'sess-cua-appr',
      sessionId: 'sess-cua-appr',
      originWorkspaceId: 'ws-cua',
      status: 'attention',
      createdAt: Date.parse('2026-01-01T00:00:20.000Z'),
      title: '操控 Zotero 会话',
      approvalCount: 1,
      toolName: 'cua-app-access',
    },
  ];

  const cuaInput = {
    pendingApprovals: [
      {
        key: 'question:sess-cua-appr:call-cua-1',
        kind: 'question' as const,
        approvalType: 'cua-app-access' as const,
        sessionId: 'sess-cua-appr',
        appName: 'Zotero',
        toolName: 'cua-app-access',
        callId: 'call-cua-1',
        reason: 'Allow computer use to control Zotero?',
        createdAt: Date.parse('2026-01-01T00:00:20.000Z'),
        originWorkspaceId: 'ws-cua',
      },
      {
        key: 'approval:sess-cua-std:call-cua-2',
        kind: 'approval' as const,
        approvalType: 'cua-approval' as const,
        sessionId: 'sess-cua-std',
        appName: 'Microsoft Excel',
        toolName: 'cua_run_code',
        callId: 'call-cua-2',
        reason: 'Run CUA action',
        createdAt: Date.parse('2026-01-01T00:00:25.000Z'),
        originWorkspaceId: null,
      },
    ],
    activeApps: [
      {
        sessionId: 'sess-cua-run',
        appId: 'app-preview',
        appName: 'Preview',
        status: 'running' as const,
        lastUsedAt: Date.parse('2026-01-01T00:00:02.000Z'),
        originWorkspaceId: 'ws-cua',
      },
      {
        sessionId: 'sess-cua-done',
        appId: 'app-finder',
        appName: 'Finder',
        status: 'done' as const,
        lastUsedAt: Date.parse('2026-01-01T00:00:03.000Z'),
      },
    ],
  };

  const snap = projectUnifiedAgentActivity(runningCanvas, sessionEntries, 'zh', cuaInput);
  // Deduplicated: 2 CUA approvals (not 3!), 2 running (1 canvas + 1 running CUA app; 'done' Finder ignored)
  assert.equal(snap.attentionCount, 2);
  assert.equal(snap.runningCount, 2);
  assert.equal(snap.totalCount, 4);
  assert.equal(snap.cuaItems.length, 3);
  assert.equal(snap.cuaPendingApprovalCount, 2);
  assert.equal(snap.cuaActiveAppCount, 1);
  // Attention items ALWAYS precede running items even though running items have earlier timestamps!
  assert.deepEqual(
    snap.items.map((item) => (
      `${item.kind}:${item.status}:${item.kind === 'cua' ? item.appName : item.kind === 'canvas' ? item.nodeId : item.sessionKey}`
    )),
    [
      'cua:attention:Zotero',
      'cua:attention:Microsoft Excel',
      'canvas:running:n-early',
      'cua:running:Preview',
    ],
  );
  assert.equal(snap.firstTarget?.kind, 'cua');
  assert.equal(snap.firstTarget?.status, 'attention');

  // Jumping to CUA target switches to Session Mode with owning sessionId & workspaceId
  const calls: unknown[] = [];
  const jumped = await navigateToUnifiedActivity(snap.firstTarget, {
    getWorkbenchState: () => ({
      projectId: 'p1',
      switchProject: async () => true,
      setRoute: () => {},
      focusNode: () => {},
      enterSessionMode: (opts) => { calls.push(opts); },
    }),
  });
  assert.equal(jumped, true);
  assert.deepEqual(calls, [{ sessionId: 'sess-cua-appr', workspaceId: 'ws-cua' }]);
});
