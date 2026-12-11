import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

type ChannelHarness = Record<string, unknown> & {
  renderToolbarSingleMode: () => string;
  renderToolbarMultiMode: () => string;
  renderToolbarFullChrome: () => string;
  verifyDefaultChangePreservesHistory: () => {
    nextPreset: string;
    nextModel: string;
    catalogRoundTripSettingsModel: string;
    catalogRoundTripCanvasModel: string;
    nestedCatalogRoundTripSettingsModel: string;
    defaultNodePreset: string | undefined;
    overrideNodeModel: string | undefined;
  };
  renderThoughtOverrideStates: () => {
    defaultHtml: string;
    overrideHtml: string;
    effortOverrideHtml: string;
  };
};

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = loadTsxHarness<ChannelHarness>({
  resolveDir,
  prefix: 'phytory-channel-control-',
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ReactFlowProvider } from '@xyflow/react';
    import { CanvasToolbar } from '../canvas/CanvasToolbar.tsx';
    import { CanvasDraftNodeCard } from '../canvas/CanvasDraftNodeCard.tsx';
    import { useWorkbench } from '../store.ts';
    import { toCanvasModelId } from './dsh-model-id.ts';
    import { emptyHistory } from './history.ts';
    import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';

    function makeBaseData(overrides = {}) {
      return {
        kind: 'thought',
        question: '测试问题',
        response: '测试回答',
        summary: '',
        topic: '',
        branchContext: '',
        instruction: '',
        linkTitle: '',
        linkUrl: '',
        attachmentNames: [],
        tokenCount: 10,
        highlightCount: 0,
        isRoot: true,
        isBranch: false,
        isEvaluator: false,
        isCollapsed: false,
        archived: false,
        frameColor: 'neutral',
        frameCarry: false,
        evidence: null,
        evidenceSummary: '',
        createdAt: '2026-01-01T00:00:00Z',
        modifiedAt: '2026-01-01T00:00:00Z',
        ...overrides,
      };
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

    export function renderToolbarSingleMode() {
      clearDomainExtensions();
      return withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-channel-toolbar',
        projectName: '通道测试',
        recordPresentation: false,
        readOnly: false,
        locale: 'zh',
        agentPreset: 'standard',
        agentModel: 'harness/agent',
        agentReasoningEffort: '',
        phytoryWorkspaceId: null,
        phytorySnapshot: null,
        hiddenWorkItemIds: [],
        nodes: [],
        edges: [],
        history: emptyHistory(),
      }, () => renderToStaticMarkup(
        React.createElement(ReactFlowProvider, null, React.createElement(CanvasToolbar, {})),
      ));
    }

    export function renderToolbarMultiMode() {
      clearDomainExtensions();
      registerDomainExtension({
        id: 'test-pack-multi-mode',
        presets: [{ id: 'scientific', name: '科研证据模式', description: '带证据校验', scientific: true }],
      });
      try {
        return withWorkbenchSsrState({
          ready: true,
          source: 'project',
          projectId: 'proj-channel-toolbar',
          projectName: '通道测试',
          recordPresentation: false,
          readOnly: false,
          locale: 'zh',
          agentPreset: 'standard',
          agentModel: 'harness/agent',
          agentReasoningEffort: '',
          phytoryWorkspaceId: null,
          phytorySnapshot: null,
          hiddenWorkItemIds: [],
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(
          React.createElement(ReactFlowProvider, null, React.createElement(CanvasToolbar, {})),
        ));
      } finally {
        clearDomainExtensions();
      }
    }

    export function renderToolbarFullChrome() {
      clearDomainExtensions();
      registerDomainExtension({
        id: 'test-pack-full-chrome',
        presets: [{ id: 'scientific', name: '科研证据模式', description: '带证据校验', scientific: true }],
      });
      try {
        return withWorkbenchSsrState({
          ready: true,
          source: 'project',
          projectId: 'proj-chrome-toolbar',
          projectName: '工具栏瘦身测试',
          recordPresentation: false,
          readOnly: false,
          locale: 'zh',
          selectedId: 'n1',
          agentPreset: 'standard',
          agentModel: 'harness/agent/deepseek-account/deepseek-chat',
          agentReasoningEffort: 'high',
          phytoryWorkspaceId: 'ws-chrome',
          phytorySnapshot: { initialized: true },
          hiddenWorkItemIds: ['wi-1', 'wi-2'],
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(CanvasToolbar, {
              lineageActive: false,
              onToggleLineage: () => {},
              onNewQuestion: () => {},
              onImportMaterials: () => {},
              onQuickSearch: () => {},
            }),
          ),
        ));
      } finally {
        clearDomainExtensions();
      }
    }

    export function verifyDefaultChangePreservesHistory() {
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-channel-test',
        projectName: '通道测试',
        agentPreset: 'standard',
        agentModel: 'harness/agent',
        agentReasoningEffort: '',
        nodes: [
          { id: 'node-default', position: { x: 0, y: 0 }, data: makeBaseData({ question: '默认节点' }) },
          { id: 'node-overridden', position: { x: 100, y: 100 }, data: makeBaseData({ question: '覆盖节点', dshPreset: 'research', dshModel: 'harness/agent/deepseek-r1' }) },
        ],
        edges: [],
        history: emptyHistory(),
      });
      const state = useWorkbench.getState();
      state.setAgentPreset('research');
      state.setAgentModel('deepseek-account::deepseek-chat');
      const catalogRoundTripSettingsModel = useWorkbench.getState().agentModel;
      const catalogRoundTripCanvasModel = toCanvasModelId(catalogRoundTripSettingsModel);
      state.setAgentModel('magpie::auto/deepseek-v4.1-flash');
      const nestedCatalogRoundTripSettingsModel = useWorkbench.getState().agentModel;
      state.setAgentModel('harness/agent/claude-3.7');
      const updated = useWorkbench.getState();
      return {
        nextPreset: updated.agentPreset,
        nextModel: updated.agentModel,
        catalogRoundTripSettingsModel,
        catalogRoundTripCanvasModel,
        nestedCatalogRoundTripSettingsModel,
        defaultNodePreset: updated.nodes.find((n) => n.id === 'node-default')?.data.dshPreset,
        overrideNodeModel: updated.nodes.find((n) => n.id === 'node-overridden')?.data.dshModel,
      };
    }

    export function renderThoughtOverrideStates() {
      const draftBase = {
        version: 1,
        requestId: 'n-def',
        projectId: 'proj-override-badge',
        intent: 'root',
        sourceNodeIds: [],
        sourceSnapshots: [],
        question: '测试草稿',
        branchDraftText: '测试草稿',
        composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-override-badge',
        projectName: '覆盖标签测试',
        locale: 'zh',
        agentPreset: 'standard',
        agentModel: 'harness/agent',
        agentReasoningEffort: '',
        nodes: [],
        edges: [],
        history: emptyHistory(),
      });
      const wrap = (id, data) => renderToStaticMarkup(
        React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(CanvasDraftNodeCard, {
            id,
            data,
            selected: false,
            type: 'workbench',
            dragging: false,
            zIndex: 0,
            isConnectable: true,
            positionAbsoluteX: 0,
            positionAbsoluteY: 0,
          }),
        ),
      );
      return {
        defaultHtml: wrap('n-def', makeBaseData({ questionDraft: { ...draftBase, requestId: 'n-def' }, dshPreset: 'standard', dshModel: 'harness/agent' })),
        overrideHtml: wrap('n-ovr', makeBaseData({ questionDraft: { ...draftBase, requestId: 'n-ovr' }, dshModel: 'deepseek/r1' })),
        effortOverrideHtml: wrap('n-eff', makeBaseData({ questionDraft: { ...draftBase, requestId: 'n-eff' }, dshReasoningEffort: 'high' })),
      };
    }
  `,
}).then((loaded) => {
  disposeHarness = loaded.dispose;
  return loaded.exports;
});

test('CanvasToolbar renders Variant A grouped mode selector with localized preset + ExecutionChannelPicker and hides quick tasks on builtin modes', async () => {
  const harness = await harnessPromise;
  const singleModeHtml = harness.renderToolbarSingleMode();
  assert.match(singleModeHtml, /data-canvas-default-channel-group=""/);
  assert.match(singleModeHtml, /data-toolbar-channel-trigger=""/);
  assert.match(singleModeHtml, /data-toolbar-model-trigger=""/);
  assert.match(singleModeHtml, /data-toolbar-preset-select=""/);
  assert.match(singleModeHtml, /data-domain-mode-trigger="toolbar"/);
  assert.match(singleModeHtml, /标准模式/);
  assert.doesNotMatch(singleModeHtml, /data-toolbar-model-select=""/);
  assert.doesNotMatch(singleModeHtml, /data-quick-tasks-trigger=/);

  const multiModeHtml = harness.renderToolbarMultiMode();
  assert.match(multiModeHtml, /data-toolbar-preset-select=""/);
  assert.match(multiModeHtml, /data-domain-mode-active="standard"/);
  assert.match(multiModeHtml, /标准模式/);
  assert.doesNotMatch(multiModeHtml, /dsh 通用模式/);
  assert.match(multiModeHtml, /data-toolbar-channel-trigger=""/);
});

test('CanvasToolbar ADR-0010 slimming: single CTA, icon+tooltip buttons without duplicate title, removed legacy items, and More menu badge', async () => {
  const harness = await harnessPromise;
  const html = harness.renderToolbarFullChrome();

  // Single green CTA anchor
  assert.match(html, /class="wb-toolbar-btn wb-toolbar-btn--accent"[^>]*data-canvas-new-question=""[^>]*>[\s\S]*?<span>新建对话<\/span>/);

  // Icon buttons use data-tooltip and never duplicate native title on any [data-tooltip] element
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-workbench-action="undo"[^>]*data-tooltip="撤销（⌘Z）"/);
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-workbench-action="redo"[^>]*data-tooltip="重做（⇧⌘Z）"/);
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-research-materials-trigger=""[^>]*data-tooltip="添加引用资料"/);
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-canvas-new-triage=""[^>]*data-tooltip="新建接诊单（或启动 \/triage 分诊）"/);
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-workbench-action="layout"[^>]*data-tooltip="整理布局（自动横向排布）"/);
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-canvas-lens-toggle=""[^>]*data-tooltip=/);
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-highlight-lineage=""[^>]*data-tooltip=/);
  assert.match(html, /class="wb-toolbar-icon-btn"[^>]*data-canvas-quick-search-trigger=""[^>]*data-tooltip="速查节点或命令（⌘K）"/);

  const tooltipTags = html.match(/<[^>]+data-tooltip="[^"]*"[^>]*>/g) ?? [];
  assert.ok(tooltipTags.length >= 9, `expected at least 9 [data-tooltip] elements in toolbar, got ${tooltipTags.length}`);
  for (const tag of tooltipTags) {
    assert.equal(/\btitle=/.test(tag), false, `element with data-tooltip must not duplicate native title: ${tag}`);
  }

  // Removed legacy toolbar entries
  assert.doesNotMatch(html, /合并提问/);
  assert.doesNotMatch(html, /data-workspace-convention-trigger/);
  assert.doesNotMatch(html, /wb-toolbar-tier/);
  assert.doesNotMatch(html, /data-workbench-tier=/);

  // ExecutionChannelPicker capsule displays selected model + localized reasoning effort
  assert.match(html, /data-toolbar-channel-trigger=""/);
  assert.match(html, /deepseek-chat · 高/);

  // More menu trigger with hidden work items badge
  assert.match(html, /data-toolbar-more-trigger=""/);
  assert.match(html, /<span class="wb-toolbar-badge">2<\/span>/);
});

test('Canvas channel control: default model/preset updates round-trip provider::model without mutating historic nodes', async () => {
  const harness = await harnessPromise;
  const result = harness.verifyDefaultChangePreservesHistory();
  assert.equal(result.nextPreset, 'research');
  assert.equal(result.catalogRoundTripSettingsModel, 'harness/agent/deepseek-account/deepseek-chat');
  assert.equal(result.catalogRoundTripCanvasModel, 'deepseek-account::deepseek-chat');
  assert.equal(result.nestedCatalogRoundTripSettingsModel, 'harness/agent/magpie/auto/deepseek-v4.1-flash');
  assert.equal(result.nextModel, 'harness/agent/claude-3.7');
  assert.equal(result.defaultNodePreset, undefined);
  assert.equal(result.overrideNodeModel, 'harness/agent/deepseek-r1');
});

test('ThoughtNodeCard renders override badge only when node deviates from canvas defaults (model or reasoning effort)', async () => {
  const harness = await harnessPromise;
  const { defaultHtml, overrideHtml, effortOverrideHtml } = harness.renderThoughtOverrideStates();
  assert.doesNotMatch(defaultHtml, /data-node-override-badge=""/);
  assert.match(overrideHtml, /data-node-override-badge=""/);
  assert.match(overrideHtml, /deepseek\/r1/);
  assert.match(effortOverrideHtml, /data-node-override-badge=""/);
  assert.match(effortOverrideHtml, /高/);
});
