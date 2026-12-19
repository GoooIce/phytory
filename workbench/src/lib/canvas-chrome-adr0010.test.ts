import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));
const workbenchSrcDir = resolve(resolveDir, '..');

interface ChromeHarness {
  renderAppHeaderStates: () => {
    boundHtml: string;
    unboundHtml: string;
    activeAgentHtml: string;
    boundOpenPopoverZhHtml: string;
    unboundOpenPopoverEnHtml: string;
  };
  renderConventionDialogHtml: () => string;
  renderSettingsStates: () => {
    emptyWorkspacesHtml: string;
    populatedWorkspacesHtml: string;
  };
  renderCanvasZoomPillStates: () => {
    workHtml: string;
    workEnHtml: string;
    workEnWithNodeHtml: string;
    overviewTierFromZoom: string;
    overviewTierLabel: string;
    overviewTierEnLabel: string;
  };
  renderUngroupedCanvasStates: () => Promise<{
    ungroupedZhHtml: string;
    ungroupedEnHtml: string;
    assignOk: boolean;
    assignedWorkspaceId: string | null;
    ungroupedFlagAfterAssign: boolean;
    restoredZhHtml: string;
  }>;
  renderExecutionChannelTriggerStates: () => {
    hostDefaultHtml: string;
    hostDefaultHighHtml: string;
  };
  renderToolbarNarrowOverflowStates: () => {
    helperDecisions: {
      ssrNull: boolean;
      wide1184: boolean;
      wide1024: boolean;
      narrow712: boolean;
      narrow624: boolean;
      withQuickTasks840: boolean;
      withHostDrift840: boolean;
    };
    wideUnboundHtml: string;
    wideBoundInitializedHtml: string;
    wideWithHiddenOpenHtml: string;
    narrowUnboundClosedHtml: string;
    narrowUnboundOpenHtml: string;
    narrowActiveLensOpenHtml: string;
    narrowWithHiddenOpenHtml: string;
    wideEnWithDriftHtml: string;
    narrowEnClosedWithDriftHtml: string;
    narrowEnOpenAllToolsHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

async function loadPortalAwareTsxHarness(contents: string): Promise<ChromeHarness> {
  const harness = await loadTsxHarness<ChromeHarness>({
    contents,
    resolveDir,
    sourcefile: 'chrome-harness.tsx',
    portalInline: true,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
}

const harnessPromise = loadPortalAwareTsxHarness(`
  import React from 'react';
  import { renderToStaticMarkup } from 'react-dom/server';
  import { WorkbenchApp } from '../App.tsx';
  import { CanvasRoute } from '../canvas/CanvasRoute.tsx';
  import { CanvasToolbar, shouldCollapseCanvasToolbarHelpers } from '../canvas/CanvasToolbar.tsx';
  import { ExecutionChannelPicker } from '../canvas/ExecutionChannelPicker.tsx';
  import { WorkspaceBindingChip } from '../canvas/WorkspaceBindingChip.tsx';
  import { WorkspaceConventionDialog } from '../canvas/WorkspaceConventionDialog.tsx';
  import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
  import { useWorkbench } from '../store.ts';
  import { executionKey, useCanvasExecutions } from './canvas-turn/index.ts';
  import { rememberCanvasWorkspace } from './canvas-workspace-selection.ts';
  import { reportHostRouteDrift, resetHostDriftForTests } from './dsh-host-drift.ts';
  import { emptyHistory } from './history.ts';
  import {
    createInMemoryHostEnvironmentPort,
    withHostEnvironmentPort,
  } from './host-environment-port.ts';
  import { createInMemoryMaterialsHost } from './materials/host.ts';
  import { withSsrBrowserMock } from './test-tsx-ssr.ts';
  import { computeNextZoomTier, tierLabel } from './zoom.ts';

  function withBrowserMock(workspaces, fn) {
    return withSsrBrowserMock(
      {
        workspaces,
        workspacesState: { items: workspaces, activeWorkspaceId: workspaces[0]?.workspaceId ?? '' },
      },
      fn,
    );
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

  export function renderAppHeaderStates() {
    const workspaces = [
      { workspaceId: 'ws-rice', title: '水稻耐盐工作区', rootPath: '/tmp/ws-rice' },
    ];
    return withBrowserMock(workspaces, () => withWorkbenchSsrState({
      ready: true,
      error: null,
      projectRecovery: null,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-header-chip',
      projectName: '耐盐基因分析画布',
      readOnly: false,
      recordPresentation: false,
      locale: 'zh',
      nodes: [],
      edges: [],
      history: emptyHistory(),
    }, () => {
      rememberCanvasWorkspace('proj-header-chip', 'ws-rice');
      const boundHtml = renderToStaticMarkup(React.createElement(WorkbenchApp));
      const boundOpenPopoverZhHtml = renderToStaticMarkup(
        React.createElement(WorkspaceBindingChip, { defaultOpen: true }),
      );

      rememberCanvasWorkspace('proj-header-chip', '');
      const unboundHtml = withWorkbenchSsrState({
        ungroupedReadOnly: true,
        phytoryWorkspaceId: null,
      }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));
      const unboundOpenPopoverEnHtml = withBrowserMock(
        [{ workspaceId: 'ws-salt', title: 'Salt Tolerance Lab', rootPath: '/tmp/ws-salt' }],
        () => withWorkbenchSsrState({
          ready: true,
          error: null,
          projectRecovery: null,
          route: 'canvas',
          source: 'project',
          projectId: 'proj-header-chip',
          projectName: 'Salt Tolerance Canvas',
          readOnly: false,
          ungroupedReadOnly: true,
          phytoryWorkspaceId: null,
          recordPresentation: false,
          locale: 'en',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => {
          rememberCanvasWorkspace('proj-header-chip', '');
          return renderToStaticMarkup(
            React.createElement(WorkspaceBindingChip, { defaultOpen: true }),
          );
        }),
      );

      const execKey = executionKey('proj-header-chip', 'node-live-1');
      const execRunKey = executionKey('proj-header-chip', 'node-live-2');
      const prevViews = useCanvasExecutions.getState().views;
      const execInit = useCanvasExecutions.getInitialState();
      const prevInitViews = execInit.views;
      const liveViews = {
        [execKey]: {
          orphaned: false,
          execution: { projectId: 'proj-header-chip', nodeId: 'node-live-1', observation: 'running', delivery: 'submitted' },
          host: { running: true, interaction: { answerable: true } },
        },
        [execRunKey]: {
          orphaned: false,
          execution: { projectId: 'proj-header-chip', nodeId: 'node-live-2', observation: 'running', delivery: 'submitted' },
          host: { running: true },
        },
      };
      useCanvasExecutions.setState({ views: liveViews });
      execInit.views = liveViews;
      let activeAgentHtml = '';
      try {
        activeAgentHtml = renderToStaticMarkup(React.createElement(WorkbenchApp));
      } finally {
        execInit.views = prevInitViews;
        useCanvasExecutions.setState({ views: prevViews });
      }

      return { boundHtml, unboundHtml, activeAgentHtml, boundOpenPopoverZhHtml, unboundOpenPopoverEnHtml };
    }));
  }

  export function renderConventionDialogHtml() {
    return withBrowserMock([], () => renderToStaticMarkup(
      React.createElement(WorkspaceConventionDialog, {
        open: true,
        workspaceId: 'ws-rice',
        workspaceTitle: '水稻耐盐工作区',
        projectId: 'proj-header-chip',
        portalTarget: {},
        onClose: () => {},
      }),
    ));
  }

  export function renderSettingsStates() {
    const emptyEnv = createInMemoryHostEnvironmentPort({
      materialsHost: createInMemoryMaterialsHost({ workspaces: [] }),
    });
    const emptyWorkspacesHtml = withHostEnvironmentPort(emptyEnv, () => withWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'proj-settings',
      projectName: '设置页测试',
      locale: 'zh',
      agentModel: 'harness/agent',
      agentReasoningEffort: '',
      nodes: [],
      edges: [],
      history: emptyHistory(),
    }, () => renderToStaticMarkup(React.createElement(SettingsRoute, { env: emptyEnv }))));

    const populatedEnv = createInMemoryHostEnvironmentPort({
      materialsHost: createInMemoryMaterialsHost({
        workspaces: [{ workspaceId: 'ws-rice', title: '水稻耐盐工作区', path: '/tmp/ws-rice' }],
      }),
    });
    const populatedWorkspacesHtml = withHostEnvironmentPort(populatedEnv, () => {
      rememberCanvasWorkspace('proj-settings', 'ws-rice');
      return withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-settings',
        projectName: '设置页测试',
        locale: 'zh',
        agentModel: 'harness/agent',
        agentReasoningEffort: '',
        nodes: [],
        edges: [],
        history: emptyHistory(),
      }, () => renderToStaticMarkup(React.createElement(SettingsRoute, { env: populatedEnv })));
    });

    return { emptyWorkspacesHtml, populatedWorkspacesHtml };
  }

  export function renderCanvasZoomPillStates() {
    return withBrowserMock([], () => {
      const workHtml = withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-zoom-pill',
        projectName: '缩放胶囊测试',
        recordPresentation: false,
        readOnly: false,
        locale: 'zh',
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [],
        edges: [],
        history: emptyHistory(),
      }, () => renderToStaticMarkup(React.createElement(CanvasRoute)));

      const workEnHtml = withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-zoom-pill',
        projectName: 'Zoom pill test',
        presentation: false,
        readOnly: false,
        locale: 'en',
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [],
        edges: [],
        history: emptyHistory(),
      }, () => renderToStaticMarkup(React.createElement(CanvasRoute)));

      const workEnWithNodeHtml = withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-zoom-pill',
        projectName: 'Zoom pill test',
        presentation: false,
        readOnly: false,
        locale: 'en',
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [{ id: 'n-en-1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Q', response: 'A' } }],
        edges: [],
        history: emptyHistory(),
      }, () => renderToStaticMarkup(React.createElement(CanvasRoute)));

      const overviewTierFromZoom = computeNextZoomTier('work', 0.35);
      return {
        workHtml,
        workEnHtml,
        workEnWithNodeHtml,
        overviewTierFromZoom,
        overviewTierLabel: tierLabel(overviewTierFromZoom),
        overviewTierEnLabel: tierLabel(overviewTierFromZoom, 'en'),
      };
    });
  }

  export async function renderUngroupedCanvasStates() {
    const { defaultWorkspaceBindingCoordinator } = await import('../store.ts');
    const workspaces = [
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] },
      { workspaceId: 'ws-rice', title: '水稻耐盐工作区', path: '/tmp/ws-rice', sessionIds: [] },
    ];
    return withBrowserMock(workspaces, async () => {
      rememberCanvasWorkspace('proj-ungrouped-ssr', '');
      const ungroupedZhHtml = withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-ungrouped-ssr',
        projectName: '历史未分组画布',
        phytoryWorkspaceId: null,
        ungroupedReadOnly: true,
        recordPresentation: false,
        readOnly: false,
        switchingProject: false,
        projectRecovery: null,
        locale: 'zh',
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [{ id: 'n-1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '旧探索', response: '结论' } }],
        edges: [],
        history: emptyHistory(),
      }, () => renderToStaticMarkup(React.createElement(CanvasRoute)));

      const ungroupedEnHtml = withBrowserMock(
        [
          { workspaceId: 'ws-default', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] },
          { workspaceId: 'ws-lab', title: 'Genomics Lab', path: '/tmp/ws-lab', sessionIds: [] },
        ],
        () => withWorkbenchSsrState({
          ready: true,
          source: 'project',
          projectId: 'proj-ungrouped-ssr',
          projectName: 'Legacy Ungrouped Canvas',
          phytoryWorkspaceId: null,
          ungroupedReadOnly: true,
          recordPresentation: false,
          readOnly: false,
          switchingProject: false,
          projectRecovery: null,
          locale: 'en',
          viewport: { x: 0, y: 0, zoom: 1 },
          nodes: [{ id: 'n-1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Old Q', response: 'Old A' } }],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(CanvasRoute))),
      );

      // Simulate one-click assignment via coordinator.moveCanvasToWorkspace -> restores full read-write mode
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-ungrouped-ssr',
        projectName: '历史未分组画布',
        phytoryWorkspaceId: null,
        ungroupedReadOnly: true,
        recordPresentation: false,
        readOnly: false,
        switchingProject: false,
        projectRecovery: null,
        locale: 'zh',
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [{ id: 'n-1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '旧探索', response: '结论' } }],
        edges: [],
        history: emptyHistory(),
      });
      const assignRes = await defaultWorkspaceBindingCoordinator.moveCanvasToWorkspace('proj-ungrouped-ssr', 'ws-rice');
      const liveAfterAssign = useWorkbench.getState();
      const restoredZhHtml = withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-ungrouped-ssr',
        projectName: '历史未分组画布',
        phytoryWorkspaceId: liveAfterAssign.phytoryWorkspaceId,
        ungroupedReadOnly: liveAfterAssign.ungroupedReadOnly,
        recordPresentation: false,
        readOnly: false,
        switchingProject: false,
        projectRecovery: null,
        locale: 'zh',
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: liveAfterAssign.nodes,
        edges: liveAfterAssign.edges,
        history: emptyHistory(),
      }, () => renderToStaticMarkup(React.createElement(CanvasRoute)));

      return {
        ungroupedZhHtml,
        ungroupedEnHtml,
        assignOk: assignRes.ok,
        assignedWorkspaceId: liveAfterAssign.phytoryWorkspaceId,
        ungroupedFlagAfterAssign: liveAfterAssign.ungroupedReadOnly,
        restoredZhHtml,
      };
    });
  }

  export function renderExecutionChannelTriggerStates() {
    const catalog = {
      models: [
        { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
        {
          id: 'deepseek-account::deepseek-r1',
          name: 'DeepSeek R1',
          provider: 'deepseek-account',
          providerName: 'DeepSeek',
          reasoning: {
            defaultEffort: 'medium',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
            ],
          },
        },
      ],
      defaultSelection: { provider: 'deepseek-account', model: 'deepseek-r1', reasoningEffort: 'medium' },
    };
    const hostDefaultHtml = renderToStaticMarkup(
      React.createElement(ExecutionChannelPicker, {
        catalog,
        modelId: 'harness/agent',
        reasoningEffort: '',
        locale: 'zh',
        onSelectModel: () => {},
        onSelectReasoningEffort: () => {},
      }),
    );
    const hostDefaultHighHtml = renderToStaticMarkup(
      React.createElement(ExecutionChannelPicker, {
        catalog,
        modelId: 'harness/agent',
        reasoningEffort: 'high',
        locale: 'zh',
        onSelectModel: () => {},
        onSelectReasoningEffort: () => {},
      }),
    );
    return { hostDefaultHtml, hostDefaultHighHtml };
  }

  export function renderToolbarNarrowOverflowStates() {
    const helperDecisions = {
      ssrNull: shouldCollapseCanvasToolbarHelpers(null),
      wide1184: shouldCollapseCanvasToolbarHelpers(1184),
      wide1024: shouldCollapseCanvasToolbarHelpers(1024),
      narrow712: shouldCollapseCanvasToolbarHelpers(712),
      narrow624: shouldCollapseCanvasToolbarHelpers(624),
      withQuickTasks840: shouldCollapseCanvasToolbarHelpers(840, { hasQuickTasks: true }),
      withHostDrift840: shouldCollapseCanvasToolbarHelpers(840, { hasHostDrift: true }),
    };

    const baseState = {
      ready: true,
      source: 'project',
      projectId: 'proj-narrow-toolbar',
      projectName: 'Narrow Toolbar Canvas',
      presentation: false,
      readOnly: false,
      switchingProject: false,
      locale: 'zh',
      phytoryWorkspaceId: null,
      phytorySnapshot: null,
      hiddenWorkItemIds: [],
      canvasLens: 'frontier',
      selectedId: null,
      nodes: [{ id: 'n-1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Q', response: 'A' } }],
      edges: [],
      history: emptyHistory(),
    };

    const toolbarProps = {
      lineageActive: false,
      onToggleLineage: () => {},
      onNewQuestion: () => {},
      onImportMaterials: () => {},
      onQuickSearch: () => {},
    };

    return withBrowserMock([], () => {
      const wideUnboundHtml = withWorkbenchSsrState(baseState, () => renderToStaticMarkup(
        React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 1024, defaultMoreOpen: true }),
      ));
      const wideBoundInitializedHtml = withWorkbenchSsrState(
        {
          ...baseState,
          phytoryWorkspaceId: 'ws-wide',
          phytorySnapshot: { initialized: true },
        },
        () => renderToStaticMarkup(
          React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 1024, defaultMoreOpen: true }),
        ),
      );
      const wideWithHiddenOpenHtml = withWorkbenchSsrState(
        {
          ...baseState,
          phytoryWorkspaceId: 'ws-wide',
          phytorySnapshot: { initialized: true },
          hiddenWorkItemIds: ['wi-1'],
        },
        () => renderToStaticMarkup(
          React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 1024, defaultMoreOpen: true }),
        ),
      );
      const narrowUnboundClosedHtml = withWorkbenchSsrState(baseState, () => renderToStaticMarkup(
        React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 624 }),
      ));
      const narrowUnboundOpenHtml = withWorkbenchSsrState(baseState, () => renderToStaticMarkup(
        React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 624, defaultMoreOpen: true }),
      ));
      const narrowActiveLensOpenHtml = withWorkbenchSsrState(
        { ...baseState, canvasLens: 'all', selectedId: 'n-1' },
        () => renderToStaticMarkup(
          React.createElement(CanvasToolbar, {
            ...toolbarProps,
            lineageActive: true,
            initialToolbarWidth: 624,
            defaultMoreOpen: true,
          }),
        ),
      );
      const narrowWithHiddenOpenHtml = withWorkbenchSsrState(
        {
          ...baseState,
          phytoryWorkspaceId: 'ws-narrow',
          phytorySnapshot: { initialized: true },
          hiddenWorkItemIds: ['wi-1'],
        },
        () => renderToStaticMarkup(
          React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 712, defaultMoreOpen: true }),
        ),
      );

      let wideEnWithDriftHtml = '';
      let narrowEnClosedWithDriftHtml = '';
      let narrowEnOpenAllToolsHtml = '';
      try {
        reportHostRouteDrift('/thoughtdag/api/skills');
        wideEnWithDriftHtml = withWorkbenchSsrState(
          {
            ...baseState,
            locale: 'en',
            phytoryWorkspaceId: 'ws-en',
            phytorySnapshot: { initialized: true },
            hiddenWorkItemIds: ['wi-1'],
          },
          () => renderToStaticMarkup(
            React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 1184 }),
          ),
        );
        narrowEnClosedWithDriftHtml = withWorkbenchSsrState(
          {
            ...baseState,
            locale: 'en',
            phytoryWorkspaceId: null,
            phytorySnapshot: null,
            hiddenWorkItemIds: [],
          },
          () => renderToStaticMarkup(
            React.createElement(CanvasToolbar, { ...toolbarProps, initialToolbarWidth: 624 }),
          ),
        );
        narrowEnOpenAllToolsHtml = withWorkbenchSsrState(
          {
            ...baseState,
            locale: 'en',
            phytoryWorkspaceId: 'ws-en',
            phytorySnapshot: { initialized: true },
            hiddenWorkItemIds: ['wi-1'],
            canvasLens: 'all',
            selectedId: 'n-1',
          },
          () => renderToStaticMarkup(
            React.createElement(CanvasToolbar, {
              ...toolbarProps,
              lineageActive: true,
              initialToolbarWidth: 624,
              defaultMoreOpen: true,
            }),
          ),
        );
      } finally {
        resetHostDriftForTests();
      }

      return {
        helperDecisions,
        wideUnboundHtml,
        wideBoundInitializedHtml,
        wideWithHiddenOpenHtml,
        narrowUnboundClosedHtml,
        narrowUnboundOpenHtml,
        narrowActiveLensOpenHtml,
        narrowWithHiddenOpenHtml,
        wideEnWithDriftHtml,
        narrowEnClosedWithDriftHtml,
        narrowEnOpenAllToolsHtml,
      };
    });
  }
`);

test('WorkbenchApp header mounts WorkspaceBindingChip with clean ownership badge, Move-to-workspace menu (no unbind), and ungrouped fallback (#296)', async () => {
  const harness = await harnessPromise;
  const { boundHtml, unboundHtml, activeAgentHtml, boundOpenPopoverZhHtml, unboundOpenPopoverEnHtml } = harness.renderAppHeaderStates();

  const boundHeader = boundHtml.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.ok(boundHeader.length > 0, 'WorkbenchApp must render .wb-header');
  assert.match(boundHeader, /data-header-workspace-chip=""/);
  assert.match(boundHeader, /data-workspace-binding-state="bound"/);
  assert.match(boundHeader, /aria-haspopup="menu"/);
  assert.match(boundHeader, /水稻耐盐工作区/);
  assert.doesNotMatch(boundHeader, /wb-workspace-chip is-unbound/);
  assert.doesNotMatch(boundHeader, /data-workbench-status=""|wb-status--on-canvas/, 'static canvas node/edge count must live in bottom HUD, not top header');

  const unboundHeader = unboundHtml.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.match(unboundHeader, /data-header-workspace-chip=""/);
  assert.match(unboundHeader, /data-workspace-binding-state="ungrouped"/);
  assert.match(unboundHeader, /wb-workspace-chip is-unbound/);
  assert.match(unboundHeader, /未分组/);
  assert.doesNotMatch(unboundHeader, /未绑定工作区/, 'retired 未绑定工作区 label must not appear in header');

  const activeAgentHeader = activeAgentHtml.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.match(activeAgentHeader, /data-agent-activity-pill=""/);
  assert.match(activeAgentHeader, /class="wb-agent-activity-label">1 项待你确认 · 1 运行中<\/span>/);
  assert.doesNotMatch(activeAgentHeader, /data-workbench-status=""|wb-status--on-canvas/);

  // Open ownership popover exposes Move-to-another-workspace list, ZERO unbind option, ZERO <select>, ZERO Close button, preserves convention footer
  assert.match(boundOpenPopoverZhHtml, /data-workspace-binding-popover=""/);
  assert.match(boundOpenPopoverZhHtml, /role="menu"/);
  assert.doesNotMatch(boundOpenPopoverZhHtml, /<select\b/i);
  assert.doesNotMatch(boundOpenPopoverZhHtml, /data-workspace-binding-select=""/);
  assert.doesNotMatch(boundOpenPopoverZhHtml, />关闭<\/button>|>Close<\/button>/);
  assert.doesNotMatch(boundOpenPopoverZhHtml, /data-workspace-option=""/, 'must NOT offer an unbind workspace option');
  assert.doesNotMatch(boundOpenPopoverZhHtml, /画布工作区绑定|未绑定工作区/, 'must retire 画布工作区绑定 and 未绑定工作区 copy');
  assert.match(boundOpenPopoverZhHtml, /所属工作区/);
  assert.match(boundOpenPopoverZhHtml, /移动到其他工作区/);
  assert.match(boundOpenPopoverZhHtml, /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-workspace-option="ws-rice"/);
  assert.match(boundOpenPopoverZhHtml, /data-workspace-binding-create=""[^>]*>\+ 添加本地工作区<\/button>/);
  assert.match(boundOpenPopoverZhHtml, /data-workspace-open-convention=""/);
  assert.match(boundOpenPopoverZhHtml, /编辑「水稻耐盐工作区」共享约定…/);

  // English locale renders fully localized Ungrouped assign popover with zero unbind option and zero hardcoded Chinese
  assert.match(unboundOpenPopoverEnHtml, /data-workspace-binding-popover=""/);
  assert.doesNotMatch(unboundOpenPopoverEnHtml, /data-workspace-option=""/, 'ungrouped popover must NOT offer an unbind option');
  assert.doesNotMatch(unboundOpenPopoverEnHtml, /Unbound workspace|Canvas workspace binding/, 'must retire Unbound workspace and Canvas workspace binding');
  assert.match(unboundOpenPopoverEnHtml, /Ungrouped/);
  assert.match(unboundOpenPopoverEnHtml, /Assign to workspace/);
  assert.match(unboundOpenPopoverEnHtml, /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-workspace-option="ws-salt"/);
  assert.match(unboundOpenPopoverEnHtml, /data-workspace-binding-create=""[^>]*>\+ Add local workspace<\/button>/);
  assert.match(unboundOpenPopoverEnHtml, /Assign a workspace to edit shared convention/);
  assert.doesNotMatch(unboundOpenPopoverEnHtml, /[\u4e00-\u9fff]/, 'en WorkspaceBindingChip popover must not leak Chinese');
});

test('WorkspaceConventionDialog renders cross-canvas shared scope header and editor controls', async () => {
  const harness = await harnessPromise;
  const html = harness.renderConventionDialogHtml();

  assert.match(html, /class="wb-convention-backdrop[^"]*"/);
  assert.match(html, /data-workspace-convention-dialog=""/);
  assert.match(html, /data-workspace-convention-id="ws-rice"/);
  assert.match(html, /<h2[^>]*class="wb-convention-dialog-title">工作区「水稻耐盐工作区」共享约定<\/h2>/);
  assert.match(html, /<p[^>]*class="wb-convention-dialog-scope">跨画布共享 · 提交对话时快照注入，与科研存证隔离<\/p>/);
  assert.match(html, /data-workspace-convention-textarea=""/);
  assert.match(html, /data-workspace-convention-save=""/);
});

test('SettingsRoute renders reasoning effort controls and workspace-conventions card', async () => {
  const harness = await harnessPromise;
  const { emptyWorkspacesHtml, populatedWorkspacesHtml } = harness.renderSettingsStates();

  assert.match(emptyWorkspacesHtml, /data-settings-section="models"/);
  assert.match(emptyWorkspacesHtml, /默认推理强度/);
  assert.match(emptyWorkspacesHtml, /data-reasoning-effort-unsupported=""/);
  assert.match(emptyWorkspacesHtml, /data-settings-section="workspace-conventions"/);
  assert.match(emptyWorkspacesHtml, /data-settings-convention-empty=""/);

  assert.match(populatedWorkspacesHtml, /data-settings-section="workspace-conventions"/);
  assert.match(populatedWorkspacesHtml, /data-settings-convention-workspace-select=""/);
  assert.match(populatedWorkspacesHtml, /水稻耐盐工作区（当前画布已绑定）/);
  assert.match(populatedWorkspacesHtml, /data-settings-convention-textarea=""/);
  assert.match(populatedWorkspacesHtml, /data-settings-convention-save=""/);
});

test('CanvasRoute bottom-left HUD renders zoom pill with semantic zoom tier and localized static node/edge count pill', async () => {
  const harness = await harnessPromise;
  const { workHtml, workEnHtml, workEnWithNodeHtml, overviewTierFromZoom, overviewTierLabel, overviewTierEnLabel } = harness.renderCanvasZoomPillStates();

  const workZoomPill = workHtml.match(/<div class="wb-zoom-pill[^"]*"[^>]*data-workbench-zoom-pill=""[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
  assert.ok(workZoomPill.length > 0, 'CanvasRoute must render .wb-zoom-pill');
  assert.match(workZoomPill, /class="wb-zoom-pill-sep"/);
  assert.match(workZoomPill, /class="wb-zoom-pill-tier"[^>]*data-workbench-tier="work"/);
  assert.match(workZoomPill, />工作</);
  assert.doesNotMatch(workZoomPill, /\btitle=/, 'zoom pill tooltip buttons must not duplicate native title');
  assert.match(workHtml, /class="wb-canvas-stats-pill[^"]*"[^>]*data-workbench-status=""[^>]*data-canvas-stats-pill=""[^>]*><span>0 节点 · 0 边<\/span><\/div>/);
  assert.match(workEnHtml, /class="wb-canvas-stats-pill[^"]*"[^>]*data-workbench-status=""[^>]*data-canvas-stats-pill=""[^>]*><span>0 nodes · 0 edges<\/span><\/div>/);

  const enHud = workEnWithNodeHtml.match(/<div class="wb-canvas-bottom-hud[^"]*"[^>]*data-canvas-bottom-hud=""[^>]*>[\s\S]*?<\/div>\s*<\/div>/)?.[0] ?? '';
  assert.ok(enHud.length > 0, 'en CanvasRoute must render bottom HUD');
  assert.match(enHud, /aria-label="Canvas zoom"/);
  assert.match(enHud, />Work</);
  assert.match(enHud, />1 nodes · 0 edges</);
  assert.doesNotMatch(enHud, /[\u4e00-\u9fff]/, 'en bottom-left HUD must not leak Chinese');

  assert.equal(overviewTierFromZoom, 'overview');
  assert.equal(overviewTierLabel, '概览');
  assert.equal(overviewTierEnLabel, 'Overview');
});

test('ExecutionChannelPicker formats host default model and overridden reasoning effort in compact capsule', async () => {
  const harness = await harnessPromise;
  const { hostDefaultHtml, hostDefaultHighHtml } = harness.renderExecutionChannelTriggerStates();

  assert.match(hostDefaultHtml, /data-toolbar-channel-trigger=""/);
  assert.match(hostDefaultHtml, />DeepSeek R1（默认） · 中</);
  assert.match(hostDefaultHighHtml, />DeepSeek R1（默认） · 高</);
});

test('CanvasToolbar collapses view helpers into More menu at narrow widths and enforces single-row nowrap layout', async () => {
  const harness = await harnessPromise;
  const {
    helperDecisions,
    wideUnboundHtml,
    wideBoundInitializedHtml,
    wideWithHiddenOpenHtml,
    narrowUnboundClosedHtml,
    narrowUnboundOpenHtml,
    narrowActiveLensOpenHtml,
    narrowWithHiddenOpenHtml,
    wideEnWithDriftHtml,
    narrowEnClosedWithDriftHtml,
    narrowEnOpenAllToolsHtml,
  } = harness.renderToolbarNarrowOverflowStates();

  assert.equal(helperDecisions.ssrNull, false, 'SSR unmeasured width must default to uncollapsed inline helpers');
  assert.equal(helperDecisions.wide1184, false);
  assert.equal(helperDecisions.wide1024, false);
  assert.equal(helperDecisions.narrow712, true, '768px viewport with 56px sidebar (~712px) must collapse view helpers');
  assert.equal(helperDecisions.narrow624, true, '680px viewport with 56px sidebar (~624px) must collapse view helpers');
  assert.equal(helperDecisions.withHostDrift840, true, 'host drift notice widens threshold cleanly');

  // Wide clean toolbar (both unbound and initialized .phytory/) renders view helpers inline and omits More trigger (ADR-0039 / #303)
  for (const [label, html] of [
    ['wide unbound', wideUnboundHtml],
    ['wide initialized', wideBoundInitializedHtml],
  ] as const) {
    assert.match(html, /data-toolbar-overflow-collapsed="false"/, label);
    assert.match(html, /data-workbench-action="layout"/, label);
    assert.match(html, /data-canvas-lens-toggle=""/, label);
    assert.match(html, /data-highlight-lineage=""/, label);
    assert.doesNotMatch(html, /data-toolbar-more-trigger=""/, `${label} must omit empty-shell More trigger`);
    assert.doesNotMatch(html, /data-toolbar-more-menu=""/, `${label} must omit More menu even when defaultMoreOpen=true`);
    assert.doesNotMatch(html, /data-canvas-new-triage|data-canvas-open-retro|data-canvas-open-wizard/, label);
    assert.doesNotMatch(html, /新建接诊单|复盘提案|人工向导|更多工作区工具|更多画布与工作区工具/, label);
  }

  // Wide toolbar with hidden work items renders More trigger strictly on demand as "更多画布操作" with no dangling separator
  assert.match(wideWithHiddenOpenHtml, /data-toolbar-more-trigger=""[^>]*aria-label="更多画布操作"|aria-label="更多画布操作"[^>]*data-toolbar-more-trigger=""/);
  assert.match(wideWithHiddenOpenHtml, /<span class="wb-toolbar-badge">1<\/span>/);
  const wideHiddenMenu = wideWithHiddenOpenHtml.match(/<div[^>]*data-toolbar-more-menu=""[^>]*>([\s\S]*)$/)?.[0] ?? '';
  assert.match(wideHiddenMenu, /aria-label="更多画布操作"/);
  assert.match(wideHiddenMenu, /data-restore-hidden-work-items=""/);
  assert.doesNotMatch(wideHiddenMenu, /role="separator"/);
  assert.doesNotMatch(wideHiddenMenu, /data-canvas-new-triage|data-canvas-open-retro|data-canvas-open-wizard|更多工作区工具/);

  // Narrow unbound toolbar folds view helpers out of inline row and surfaces "更多画布操作" trigger even with 0 hidden items
  assert.match(narrowUnboundClosedHtml, /data-toolbar-overflow-collapsed="true"/);
  assert.doesNotMatch(narrowUnboundClosedHtml, /data-workbench-action="layout"/);
  assert.doesNotMatch(narrowUnboundClosedHtml, /data-canvas-lens-toggle=""/);
  assert.doesNotMatch(narrowUnboundClosedHtml, /data-highlight-lineage=""/);
  assert.match(narrowUnboundClosedHtml, /data-toolbar-more-trigger=""[^>]*aria-label="更多画布操作"|aria-label="更多画布操作"[^>]*data-toolbar-more-trigger=""/);
  assert.match(narrowUnboundClosedHtml, /data-canvas-new-question=""/);
  assert.match(narrowUnboundClosedHtml, /data-canvas-default-channel-group=""/);
  assert.match(narrowUnboundClosedHtml, /data-canvas-quick-search-trigger=""/);

  // Opening More menu exposes all 3 folded view helpers with preserved disabled/checked ARIA state and no dangling separator or workspace tools
  const openMenu = narrowUnboundOpenHtml.match(/<div[^>]*data-toolbar-more-menu=""[^>]*>([\s\S]*)$/)?.[0] ?? '';
  assert.ok(openMenu.length > 0, 'narrow More menu must render when opened');
  assert.match(openMenu, /aria-label="更多画布操作"/);
  assert.match(openMenu, /role="menuitem"[^>]*data-workbench-action="layout"|data-workbench-action="layout"[^>]*role="menuitem"/);
  assert.match(openMenu, /role="menuitemcheckbox"[^>]*aria-checked="false"[^>]*data-canvas-lens-toggle=""|data-canvas-lens-toggle=""[^>]*aria-checked="false"/);
  assert.match(openMenu, /role="menuitemcheckbox"[^>]*aria-checked="false"[^>]*disabled=""[^>]*data-highlight-lineage=""|disabled=""[^>]*data-highlight-lineage=""/);
  assert.doesNotMatch(openMenu, /role="separator"/, 'narrow menu with only view helpers must not render a trailing separator');
  assert.doesNotMatch(openMenu, /data-canvas-new-triage|data-canvas-open-retro|data-canvas-open-wizard/);
  assert.doesNotMatch(openMenu, /新建接诊单|复盘提案|人工向导|更多工作区工具|更多画布与工作区工具/);

  // Active overflow toggles surface an active indicator on the More trigger and aria-checked="true" inside the menu
  assert.match(narrowActiveLensOpenHtml, /data-toolbar-overflow-active=""/);
  assert.match(narrowActiveLensOpenHtml, /aria-checked="true"[^>]*data-canvas-lens-toggle=""|data-canvas-lens-toggle=""[^>]*aria-checked="true"/);
  assert.match(narrowActiveLensOpenHtml, /aria-checked="true"[^>]*data-highlight-lineage=""|data-highlight-lineage=""[^>]*aria-checked="true"/);

  // When hidden items also exist, More menu separates view helpers from restore action and never renders retired workspace tools
  assert.match(narrowWithHiddenOpenHtml, /<span class="wb-toolbar-badge">1<\/span>/);
  assert.match(narrowWithHiddenOpenHtml, /data-workbench-action="layout"/);
  assert.match(narrowWithHiddenOpenHtml, /role="separator"/);
  assert.match(narrowWithHiddenOpenHtml, /data-restore-hidden-work-items=""/);
  assert.doesNotMatch(narrowWithHiddenOpenHtml, /data-canvas-new-triage|data-canvas-open-retro|data-canvas-open-wizard/);
  assert.doesNotMatch(narrowWithHiddenOpenHtml, /新建接诊单|复盘提案|人工向导|更多工作区工具|更多画布与工作区工具/);

  // CSS contract: strictly single-row nowrap on .wb-canvas-toolbar and .wb-toolbar-channel-group
  const css = readFileSync(resolve(workbenchSrcDir, 'styles/workbench.css'), 'utf8');
  assert.match(css, /\.wb-canvas-toolbar\s*\{[^}]*flex-nowrap/);
  assert.doesNotMatch(css, /\.wb-canvas-toolbar\s*\{[^}]*flex-wrap/);
  const cqToolbarIdx = css.indexOf('@container wb-canvas-toolbar');
  assert.ok(cqToolbarIdx >= 0, 'expected @container wb-canvas-toolbar rules');
  const cqToolbarSlice = css.slice(cqToolbarIdx);
  assert.doesNotMatch(
    cqToolbarSlice,
    /\.wb-toolbar-channel-group\s*\{[^}]*flex-wrap:\s*wrap\s*;/,
    'narrow @container wb-canvas-toolbar must not wrap .wb-toolbar-channel-group onto a second row',
  );

  // Full English localization + zero CJK + zero native title= across CanvasToolbar (wide + host drift + narrow More menu)
  assert.match(wideEnWithDriftHtml, /aria-label="Canvas tools"/);
  assert.match(wideEnWithDriftHtml, /<span>New chat<\/span>/);
  assert.match(wideEnWithDriftHtml, /aria-label="More canvas actions"/);
  assert.match(wideEnWithDriftHtml, /data-host-drift-notice=""/);
  assert.doesNotMatch(wideEnWithDriftHtml, /More workspace tools|More canvas & workspace tools/);
  assert.doesNotMatch(wideEnWithDriftHtml, /[\u4e00-\u9fff]/, 'en wide CanvasToolbar + host drift pill must contain zero CJK');
  assert.doesNotMatch(wideEnWithDriftHtml, /\stitle=/, 'CanvasToolbar must use unified data-tooltip with zero native title=');

  assert.match(narrowEnOpenAllToolsHtml, /data-toolbar-more-menu=""[^>]*aria-label="More canvas actions"|aria-label="More canvas actions"[^>]*data-toolbar-more-menu=""/);
  assert.match(narrowEnOpenAllToolsHtml, /Auto-layout/);
  assert.match(narrowEnOpenAllToolsHtml, /Lineage path/);
  assert.match(narrowEnOpenAllToolsHtml, /Restore hidden \(1\)/);
  assert.doesNotMatch(narrowEnOpenAllToolsHtml, /New triage item|Retro proposal|Human wizard|More workspace tools|More canvas & workspace tools/);
  assert.doesNotMatch(narrowEnOpenAllToolsHtml, /data-canvas-new-triage|data-canvas-open-retro|data-canvas-open-wizard/);
  assert.doesNotMatch(narrowEnOpenAllToolsHtml, /class="wb-host-drift-pill"/, 'narrow toolbar must fold host drift into More menu instead of inline pill');
  assert.match(narrowEnOpenAllToolsHtml, /data-toolbar-overflow-drift=""/, 'narrow More trigger must expose warning drift indicator');
  assert.match(narrowEnOpenAllToolsHtml, /wb-toolbar-badge--warn/, 'narrow More trigger must style warning badge when host drift is folded');
  assert.match(narrowEnOpenAllToolsHtml, /data-host-drift-action=""/, 'narrow More menu must expose host drift restart action');
  assert.match(narrowEnOpenAllToolsHtml, /data-host-drift-dismiss=""/, 'narrow More menu must expose host drift dismiss action');
  assert.doesNotMatch(narrowEnOpenAllToolsHtml, /[\u4e00-\u9fff]/, 'en narrow CanvasToolbar + More menu must contain zero CJK');
  assert.doesNotMatch(narrowEnOpenAllToolsHtml, /\stitle=/, 'narrow CanvasToolbar + More menu must contain zero native title=');

  // Closed narrow toolbar with host drift: zero inline pill, warning dot on More trigger, Quick Search still intact
  assert.doesNotMatch(narrowEnClosedWithDriftHtml, /class="wb-host-drift-pill"/);
  assert.match(narrowEnClosedWithDriftHtml, /data-toolbar-overflow-drift=""/);
  assert.match(narrowEnClosedWithDriftHtml, /wb-toolbar-badge--dot wb-toolbar-badge--warn/);
  assert.match(narrowEnClosedWithDriftHtml, /data-canvas-quick-search-trigger=""/);

  // Narrow @container wb-canvas-toolbar (max-width: 780px) shrinks channel trigger cleanly without retired .wb-dm-trigger
  const cq780Idx = css.indexOf('@container wb-canvas-toolbar (max-width: 780px)');
  assert.ok(cq780Idx >= 0, 'expected @container wb-canvas-toolbar (max-width: 780px) rule');
  const cq780Slice = css.slice(cq780Idx);
  assert.doesNotMatch(css, /\.wb-dm-trigger\b/);
  assert.match(cq780Slice, /\.wb-qt-trigger\s*\{[^}]*min-width:\s*0;/);
  assert.match(cq780Slice, /\.wb-channel-trigger\s*\{[^}]*max-width:\s*128px;/);
});

test('CanvasRoute renders ungrouped canvas in safe read-only mode with inline one-click workspace assignment and restores read-write upon assignment (#296)', async () => {
  const harness = await harnessPromise;
  const {
    ungroupedZhHtml,
    ungroupedEnHtml,
    assignOk,
    assignedWorkspaceId,
    ungroupedFlagAfterAssign,
    restoredZhHtml,
  } = await harness.renderUngroupedCanvasStates();

  // zh ungrouped read-only state
  assert.match(ungroupedZhHtml, /data-workbench-readonly="on"/);
  assert.match(ungroupedZhHtml, /data-canvas-ungrouped="on"/);
  assert.match(ungroupedZhHtml, /data-ungrouped-canvas-bar=""/);
  assert.match(ungroupedZhHtml, /未分组/);
  assert.match(ungroupedZhHtml, /data-ungrouped-assign-workspace="ws-default"/);
  assert.match(ungroupedZhHtml, /默认工作区/, 'default-workspace must be localized in inline assign buttons');
  assert.match(ungroupedZhHtml, /data-ungrouped-assign-workspace="ws-rice"/);
  assert.match(ungroupedZhHtml, /水稻耐盐工作区/);
  assert.doesNotMatch(ungroupedZhHtml, /data-canvas-new-question=""/, 'edit toolbar must stay hidden while ungrouped canvas is read-only');
  assert.doesNotMatch(ungroupedZhHtml, /画布工作区绑定|未绑定工作区/);

  // en ungrouped read-only state (zero CJK)
  assert.match(ungroupedEnHtml, /data-workbench-readonly="on"/);
  assert.match(ungroupedEnHtml, /data-ungrouped-canvas-bar=""/);
  assert.match(ungroupedEnHtml, /Ungrouped/);
  assert.match(ungroupedEnHtml, /Default Workspace/);
  assert.match(ungroupedEnHtml, /Genomics Lab/);
  assert.doesNotMatch(ungroupedEnHtml, /[\u4e00-\u9fff]/, 'en ungrouped CanvasRoute bar must not leak Chinese');

  // After one-click assignment -> immediately restores full read-write mode
  assert.equal(assignOk, true);
  assert.equal(assignedWorkspaceId, 'ws-rice');
  assert.equal(ungroupedFlagAfterAssign, false);
  assert.match(restoredZhHtml, /data-workbench-readonly="off"/);
  assert.match(restoredZhHtml, /data-canvas-ungrouped="off"/);
  assert.doesNotMatch(restoredZhHtml, /data-ungrouped-canvas-bar=""/);
  assert.match(restoredZhHtml, /data-canvas-new-question=""/, 'edit toolbar must be restored immediately after assignment');
});
