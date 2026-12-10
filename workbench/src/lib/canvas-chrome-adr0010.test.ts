import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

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
    overviewTierFromZoom: string;
    overviewTierLabel: string;
  };
  renderExecutionChannelTriggerStates: () => {
    hostDefaultHtml: string;
    hostDefaultHighHtml: string;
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
  import { ExecutionChannelPicker } from '../canvas/ExecutionChannelPicker.tsx';
  import { WorkspaceBindingChip } from '../canvas/WorkspaceBindingChip.tsx';
  import { WorkspaceConventionDialog } from '../canvas/WorkspaceConventionDialog.tsx';
  import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
  import { useWorkbench } from '../store.ts';
  import { executionKey, useCanvasExecutions } from './canvas-turn/index.ts';
  import { rememberCanvasWorkspace } from './canvas-workspace-selection.ts';
  import { emptyHistory } from './history.ts';
  import {
    createInMemoryHostEnvironmentPort,
    withHostEnvironmentPort,
  } from './host-environment-port.ts';
  import { createInMemoryMaterialsHost } from './materials/host.ts';
  import { computeNextZoomTier, tierLabel } from './zoom.ts';

  function withBrowserMock(workspaces, fn) {
    const store = new Map();
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
      key: (i) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    };

    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { title: '', body: {} } });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: storage,
        location: { href: 'http://localhost:3080/', search: '' },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
        __dshThoughtDagHost: {
          researchMaterials: {
            getWorkspacesState: () => ({ items: workspaces, activeWorkspaceId: workspaces[0]?.workspaceId ?? '' }),
            subscribeWorkspaces: () => () => {},
          },
        },
      },
    });

    try {
      return fn(storage);
    } finally {
      if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
      if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
      else Reflect.deleteProperty(globalThis, 'document');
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
      tutorialActive: false,
      presentation: false,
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
      const unboundHtml = renderToStaticMarkup(React.createElement(WorkbenchApp));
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
          tutorialActive: false,
          presentation: false,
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
      const prevViews = useCanvasExecutions.getState().views;
      const execInit = useCanvasExecutions.getInitialState();
      const prevInitViews = execInit.views;
      const liveViews = {
        [execKey]: {
          orphaned: false,
          execution: { projectId: 'proj-header-chip', nodeId: 'node-live-1', observation: 'running', delivery: 'submitted' },
          host: { running: true, interaction: { answerable: true } },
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
        presentation: false,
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

      const overviewTierFromZoom = computeNextZoomTier('work', 0.35);
      return {
        workHtml,
        workEnHtml,
        overviewTierFromZoom,
        overviewTierLabel: tierLabel(overviewTierFromZoom),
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
`);

test('WorkbenchApp header mounts WorkspaceBindingChip with distinct bound and explicit unbound states and clickable list popover', async () => {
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
  assert.match(unboundHeader, /data-workspace-binding-state="unbound"/);
  assert.match(unboundHeader, /wb-workspace-chip is-unbound/);
  assert.match(unboundHeader, /未绑定工作区/);

  const activeAgentHeader = activeAgentHtml.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.match(activeAgentHeader, /data-agent-activity-pill=""/);
  assert.match(activeAgentHeader, /class="wb-agent-activity-label">1 项待你确认 · 1 运行中<\/span>/);
  assert.doesNotMatch(activeAgentHeader, /data-workbench-status=""|wb-status--on-canvas/);

  // Open binding popover uses clickable list rows, zero <select>, zero Close button, preserves convention footer
  assert.match(boundOpenPopoverZhHtml, /data-workspace-binding-popover=""/);
  assert.match(boundOpenPopoverZhHtml, /role="menu"/);
  assert.doesNotMatch(boundOpenPopoverZhHtml, /<select\b/i);
  assert.doesNotMatch(boundOpenPopoverZhHtml, /data-workspace-binding-select=""/);
  assert.doesNotMatch(boundOpenPopoverZhHtml, />关闭<\/button>|>Close<\/button>/);
  assert.match(boundOpenPopoverZhHtml, /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-workspace-option="ws-rice"/);
  assert.match(boundOpenPopoverZhHtml, /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-workspace-option=""/);
  assert.match(boundOpenPopoverZhHtml, /未绑定工作区/);
  assert.match(boundOpenPopoverZhHtml, /data-workspace-binding-create=""[^>]*>\+ 建立或选择本地工作区<\/button>/);
  assert.match(boundOpenPopoverZhHtml, /data-workspace-open-convention=""/);
  assert.match(boundOpenPopoverZhHtml, /编辑「水稻耐盐工作区」共享约定…/);

  // English locale renders fully localized unbound list popover with zero hardcoded Chinese
  assert.match(unboundOpenPopoverEnHtml, /data-workspace-binding-popover=""/);
  assert.match(unboundOpenPopoverEnHtml, /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-workspace-option=""/);
  assert.match(unboundOpenPopoverEnHtml, /Unbound workspace/);
  assert.match(unboundOpenPopoverEnHtml, /data-workspace-binding-create=""[^>]*>\+ Create or select local workspace<\/button>/);
  assert.match(unboundOpenPopoverEnHtml, /Bind a workspace to edit shared convention/);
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
  const { workHtml, workEnHtml, overviewTierFromZoom, overviewTierLabel } = harness.renderCanvasZoomPillStates();

  const workZoomPill = workHtml.match(/<div class="wb-zoom-pill[^"]*"[^>]*data-workbench-zoom-pill=""[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
  assert.ok(workZoomPill.length > 0, 'CanvasRoute must render .wb-zoom-pill');
  assert.match(workZoomPill, /class="wb-zoom-pill-sep"/);
  assert.match(workZoomPill, /class="wb-zoom-pill-tier"[^>]*data-workbench-tier="work"/);
  assert.match(workZoomPill, />工作</);
  assert.doesNotMatch(workZoomPill, /\btitle=/, 'zoom pill tooltip buttons must not duplicate native title');
  assert.match(workHtml, /class="wb-canvas-stats-pill[^"]*"[^>]*data-workbench-status=""[^>]*data-canvas-stats-pill=""[^>]*><span>0 节点 · 0 边<\/span><\/div>/);
  assert.match(workEnHtml, /class="wb-canvas-stats-pill[^"]*"[^>]*data-workbench-status=""[^>]*data-canvas-stats-pill=""[^>]*><span>0 nodes · 0 edges<\/span><\/div>/);

  assert.equal(overviewTierFromZoom, 'overview');
  assert.equal(overviewTierLabel, '概览');
});

test('ExecutionChannelPicker formats host default model and overridden reasoning effort in compact capsule', async () => {
  const harness = await harnessPromise;
  const { hostDefaultHtml, hostDefaultHighHtml } = harness.renderExecutionChannelTriggerStates();

  assert.match(hostDefaultHtml, /data-toolbar-channel-trigger=""/);
  assert.match(hostDefaultHtml, />DeepSeek R1（默认） · 中</);
  assert.match(hostDefaultHighHtml, />DeepSeek R1（默认） · 高</);
});
