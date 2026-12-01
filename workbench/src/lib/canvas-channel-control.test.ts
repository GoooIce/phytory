import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

type ChannelHarness = Record<string, unknown> & {
  renderToolbarSingleMode: () => string;
  renderToolbarMultiMode: () => string;
  verifyDefaultChangePreservesHistory: () => {
    nextPreset: string;
    nextModel: string;
    defaultNodePreset: string | undefined;
    overrideNodeModel: string | undefined;
  };
  renderThoughtOverrideStates: () => {
    defaultHtml: string;
    overrideHtml: string;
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

    export function renderToolbarSingleMode() {
      clearDomainExtensions();
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-channel-toolbar',
        projectName: '通道测试',
        presentation: false,
        readOnly: false,
        agentPreset: 'standard',
        agentModel: 'harness/agent',
        nodes: [],
        edges: [],
        history: emptyHistory(),
      });
      return renderToStaticMarkup(
        React.createElement(ReactFlowProvider, null, React.createElement(CanvasToolbar, {})),
      );
    }

    export function renderToolbarMultiMode() {
      clearDomainExtensions();
      registerDomainExtension({
        id: 'test-pack-multi-mode',
        presets: [{ id: 'scientific', name: '科研证据模式', description: '带证据校验', scientific: true }],
      });
      try {
        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'proj-channel-toolbar',
          projectName: '通道测试',
          presentation: false,
          readOnly: false,
          agentPreset: 'standard',
          agentModel: 'harness/agent',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });
        return renderToStaticMarkup(
          React.createElement(ReactFlowProvider, null, React.createElement(CanvasToolbar, {})),
        );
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
        nodes: [
          { id: 'node-default', position: { x: 0, y: 0 }, data: makeBaseData({ question: '默认节点' }) },
          { id: 'node-overridden', position: { x: 100, y: 100 }, data: makeBaseData({ question: '覆盖节点', dshPreset: 'research', dshModel: 'harness/agent/deepseek-r1' }) },
        ],
        edges: [],
        history: emptyHistory(),
      });
      const state = useWorkbench.getState();
      state.setAgentPreset('research');
      state.setAgentModel('harness/agent/claude-3.7');
      const updated = useWorkbench.getState();
      return {
        nextPreset: updated.agentPreset,
        nextModel: updated.agentModel,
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
        agentPreset: 'standard',
        agentModel: 'harness/agent',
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
      };
    }
  `,
}).then((loaded) => {
  disposeHarness = loaded.dispose;
  return loaded.exports;
});

test('CanvasToolbar hides preset select when only 1 mode exists and shows both when >=2 modes exist', async () => {
  const harness = await harnessPromise;
  const singleModeHtml = harness.renderToolbarSingleMode();
  assert.match(singleModeHtml, /data-canvas-default-channel-group=""/);
  assert.match(singleModeHtml, /data-toolbar-model-select=""/);
  assert.doesNotMatch(singleModeHtml, /data-toolbar-preset-select=""/);

  const multiModeHtml = harness.renderToolbarMultiMode();
  assert.match(multiModeHtml, /data-toolbar-preset-select=""/);
  assert.match(multiModeHtml, /data-toolbar-model-select=""/);
});

test('Canvas channel control: default model/preset updates affect new sends without mutating historic nodes', async () => {
  const harness = await harnessPromise;
  const result = harness.verifyDefaultChangePreservesHistory();
  assert.equal(result.nextPreset, 'research');
  assert.equal(result.nextModel, 'harness/agent/claude-3.7');
  assert.equal(result.defaultNodePreset, undefined);
  assert.equal(result.overrideNodeModel, 'harness/agent/deepseek-r1');
});

test('ThoughtNodeCard renders override badge only when node deviates from canvas defaults', async () => {
  const harness = await harnessPromise;
  const { defaultHtml, overrideHtml } = harness.renderThoughtOverrideStates();
  assert.doesNotMatch(defaultHtml, /data-node-override-badge=""/);
  assert.match(overrideHtml, /data-node-override-badge=""/);
  assert.match(overrideHtml, /deepseek\/r1/);
});
