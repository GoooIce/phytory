import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

type ComposedSurfaceHarness = Record<string, unknown> & {
  renderStaticComposedViewCard: () => string;
  renderDrawerComposedControls: () => string;
};

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = loadTsxHarness<ComposedSurfaceHarness>({
  resolveDir,
  prefix: 'phytory-composed-surface-',
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ReactFlowProvider } from '@xyflow/react';
    import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
    import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
    import { useWorkbench } from '../store.ts';
    import { emptyHistory } from './history.ts';

    function makeStaticView() {
      return {
        version: 1,
        mode: 'static',
        projectId: 'proj-composed-test',
        ownerNodeId: 'owner-1',
        viewId: 'view-generic-1',
        declarations: [
          {
            nodeId: 'owner-1',
            attemptId: 'static-attempt',
            sessionId: 'static-session',
            requestId: 'owner-1',
            userMessageId: 'msg-1',
            turn: 1,
            turnSeq: 1,
            callId: 'call-static-1',
            callSeq: 1,
            resultSeq: 2,
            declaration: {
              view_id: 'view-generic-1',
              layout: 'column',
              components: [
                { id: 'b-sum', kind: 'summary', source: { type: 'inline' }, title: '架构结论', markdown: '所有核心路径均保持低延迟。' },
                { id: 'b-tbl', kind: 'table', source: { type: 'inline' }, title: '压测数据', markdown: '| 指标 | 数值 |\\n| --- | --- |\\n| P99 | 3.18ms |' },
                { id: 'b-cht', kind: 'chart', source: { type: 'inline' }, title: '趋势图', markdown: '吞吐趋势平稳。' },
                { id: 'b-chk', kind: 'checklist', source: { type: 'inline' }, title: '核验清单', markdown: '- 已通过回归测试' },
                { id: 'b-src', kind: 'source', source: { type: 'inline' }, title: '引用出处', markdown: '来源：architecture.md' },
                { id: 'b-dlv', kind: 'delivery_brief', source: { type: 'inline' }, title: '交付摘要', markdown: '可直接合入主分支。' },
                { id: 'b-ext', kind: 'extension', extension_type: 'unregistered.custom.block', source: { type: 'inline' }, title: '自定义扩展', markdown: '扩展回退说明。' },
              ],
            },
          },
        ],
      };
    }

    function makeComposedNode() {
      return {
        id: 'composed-node-1',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '架构评审汇总',
          response: '',
          summary: '',
          topic: '',
          branchContext: '',
          instruction: '',
          linkTitle: '',
          linkUrl: '',
          attachmentNames: [],
          tokenCount: 120,
          highlightCount: 0,
          isRoot: false,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          frameColor: 'neutral',
          frameCarry: false,
          evidence: null,
          evidenceSummary: '',
          canvasResearchView: makeStaticView(),
          createdAt: '2026-01-01T00:00:00Z',
          modifiedAt: '2026-01-01T00:00:00Z',
        },
      };
    }

    export function renderStaticComposedViewCard() {
      const node = makeComposedNode();
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-composed-test',
        projectName: '组合视图测试',
        readOnly: false,
        presentation: false,
        nodes: [node],
        edges: [],
        history: emptyHistory(),
      });
      return renderToStaticMarkup(
        React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(CanvasComposedViewCard, {
            id: node.id,
            data: node.data,
            selected: true,
            type: 'workbench',
            dragging: false,
            zIndex: 0,
            isConnectable: true,
            positionAbsoluteX: 0,
            positionAbsoluteY: 0,
          }),
        ),
      );
    }

    export function renderDrawerComposedControls() {
      const node = makeComposedNode();
      useWorkbench.setState({
        ready: true,
        source: 'project',
        projectId: 'proj-composed-test',
        projectName: '组合视图测试',
        readOnly: false,
        presentation: false,
        nodes: [node],
        edges: [],
        history: emptyHistory(),
      });
      return renderToStaticMarkup(
        React.createElement(CanvasRightDrawer, {
          node,
          onClose: () => {},
        }),
      );
    }
  `,
}).then((loaded) => {
  disposeHarness = loaded.dispose;
  return loaded.exports;
});

test('UI source contains zero user-facing CopilotKit branding in plugin-views and ComposedViewCard', async () => {
  const pluginViewsSrc = readFileSync(resolve(resolveDir, '../canvas/materials/plugin-views.tsx'), 'utf8');
  assert.doesNotMatch(pluginViewsSrc, /CopilotKit/);

  const harness = await harnessPromise;
  const html = harness.renderStaticComposedViewCard();
  assert.doesNotMatch(html, /CopilotKit/i);
  assert.doesNotMatch(html, /禾络研究视图/);
});

test('CanvasComposedViewCard renders unified 详情/全屏/折叠 header without inline 整理视图 details', async () => {
  const harness = await harnessPromise;
  const html = harness.renderStaticComposedViewCard();
  assert.match(html, /data-card-open-drawer="composed-node-1"/);
  assert.match(html, /data-card-fullscreen=""/);
  assert.match(html, /aria-expanded="true"/);
  assert.doesNotMatch(html, /<summary>整理视图<\/summary>/);
  assert.doesNotMatch(html, /data-view-move-up=/);
});

test('CanvasComposedViewCard renders all 6 domain-neutral blocks and fails closed on unregistered extension', async () => {
  const harness = await harnessPromise;
  const html = harness.renderStaticComposedViewCard();
  for (const kind of ['summary', 'table', 'chart', 'checklist', 'source', 'delivery_brief', 'extension']) {
    assert.match(html, new RegExp(`data-composed-block-kind="${kind}"`), `expected block kind ${kind}`);
  }
  assert.match(html, /data-composed-fallback="markdown"/);
  assert.match(html, /扩展回退说明/);
});

test('CanvasRightDrawer hosts Composed View reorder and hide controls', async () => {
  const harness = await harnessPromise;
  const drawerHtml = harness.renderDrawerComposedControls();
  assert.match(drawerHtml, /data-drawer-composed-controls=""/);
  assert.match(drawerHtml, /data-view-move-up="b-sum"/);
  assert.match(drawerHtml, /data-view-move-down="b-sum"/);
  assert.match(drawerHtml, /data-hide-composed-view=""/);
});
