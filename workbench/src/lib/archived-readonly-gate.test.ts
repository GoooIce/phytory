import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTsxHarness } from './test-tsx-ssr.ts';

function extractTagTexts(html: string, tag: 'button'): string[] {
  const results: string[] = [];
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const label = match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    results.push(label);
  }
  return results;
}

function countFormControls(html: string): number {
  const matches = html.match(/<(input|textarea|select)\b/gi);
  return matches ? matches.length : 0;
}

/**
 * Exhaustive allowlist guardrail for CODING_STANDARDS.md ("Read-only gating across drawers and menus"):
 * any new mutation button, input, textarea, or select added to NodeContextMenu or CanvasRightDrawer
 * that omits `!readOnly` or `!node.data.archived` will fail this test deterministically.
 */
test('archived and read-only thought nodes expose only allowlisted inspection controls across NodeContextMenu and CanvasRightDrawer', async () => {
  const harness = await loadTsxHarness<{
    renderGateCases: () => Record<string, { menuHtml: string; drawerHtml: string }>;
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';

      export function renderGateCases() {
        const now = '2026-12-02T12:00:00.000Z';
        const makeFixture = (archived: boolean) => decodeGraph({
          nodes: [
            {
              id: 'src-file',
              position: { x: 0, y: 0 },
              data: {
                stepKind: 'file',
                question: 'cohort.pdf',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'papers/cohort.pdf',
                workspacePathStatus: 'matched',
                fileVersion: 'sha256-v2-live',
                pageCount: 10,
              },
            },
            {
              id: 'target-thought',
              position: { x: 320, y: 0 },
              data: {
                question: '已归档/只读测试节点',
                response: '引用工具实读 [S1:p2] 的结论，以及未实读推测 [S1:p99]。',
                summary: '已完成总结',
                dshPreset: 'standard',
                dshSessionId: 'sess-gate-1',
                dshTurnSeq: 3,
                dshTurnState: 'completed',
                archived,
                rejectedExploration: {
                  rejectedAt: now,
                  reason: '批次混杂排雷记录',
                },
                turnProvenance: {
                  version: 1,
                  capturedAt: now,
                  strategyKind: 'create',
                  nodes: [],
                  materials: [
                    {
                      nodeId: 'src-file',
                      kind: 'file-ref',
                      name: 'cohort.pdf',
                      resolvedPath: 'papers/cohort.pdf',
                      version: 'sha256-v1-frozen',
                      pageCount: 10,
                    },
                  ],
                  inlineWorkspaceMentions: [],
                  shortCodeIndex: [
                    {
                      code: 'S1',
                      kind: 'source',
                      nodeId: 'src-file',
                      label: 'cohort.pdf',
                      workspacePath: 'papers/cohort.pdf',
                      fileVersion: 'sha256-v1-frozen',
                      bounds: { pageCount: 10 },
                    },
                  ],
                },
                toolReadReceipt: {
                  version: 1,
                  sessionId: 'sess-gate-1',
                  turn: 1,
                  extractedAt: now,
                  entries: [
                    {
                      id: 'c1',
                      kind: 'file-read',
                      tool: 'read_pdf',
                      status: 'ok',
                      path: 'papers/cohort.pdf',
                      pageRange: { start: 1, end: 4 },
                    },
                  ],
                },
              },
            },
          ],
          edges: [
            {
              id: 'e-file-target',
              source: 'src-file',
              target: 'target-thought',
              data: { isCrossLink: true, isUsedReference: true, usedRefKind: 'usedFile', contextPassMode: 'output-citation' },
            },
          ],
        })!;

        const renderCase = (opts: { readOnly: boolean; archived: boolean }) => {
          const graph = makeFixture(opts.archived);
          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-gate',
            readOnly: opts.readOnly,
            presentation: false,
            switchingProject: false,
            nodes: graph.nodes,
            edges: graph.edges,
            viewport: { x: 0, y: 0, zoom: 1 },
          });
          const target = useWorkbench.getState().nodes.find((n) => n.id === 'target-thought')!;
          const init = useWorkbench.getInitialState();
          const prev = { nodes: init.nodes, edges: init.edges, menu: init.menu, readOnly: init.readOnly, viewport: init.viewport };
          try {
            init.nodes = graph.nodes;
            init.edges = graph.edges;
            init.readOnly = opts.readOnly;
            init.viewport = { x: 0, y: 0, zoom: 1 };
            init.menu = { kind: 'node', x: 120, y: 120, nodeId: 'target-thought' };

            const menuHtml = renderToString(
              React.createElement(ReactFlowProvider, null, React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
            );
            const drawerHtml = renderToString(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(
                  CanvasSemanticContextsProvider,
                  { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                  React.createElement(CanvasRightDrawer, { node: target, onClose: () => {}, onToggleExpand: () => {} }),
                ),
              ),
            );
            return { menuHtml, drawerHtml };
          } finally {
            init.nodes = prev.nodes;
            init.edges = prev.edges;
            init.menu = prev.menu;
            init.readOnly = prev.readOnly;
            init.viewport = prev.viewport;
          }
        };

        return {
          editable: renderCase({ readOnly: false, archived: false }),
          archivedWritableCanvas: renderCase({ readOnly: false, archived: true }),
          readOnlyCanvas: renderCase({ readOnly: true, archived: false }),
        };
      }
    `,
  });

  try {
    const out = (harness.exports.renderGateCases as () => Record<string, { menuHtml: string; drawerHtml: string }>)();

    // Control sanity check: editable non-archived node DOES render mutation controls.
    const editableMenuButtons = extractTagTexts(out.editable.menuHtml, 'button');
    const editableDrawerButtons = extractTagTexts(out.editable.drawerHtml, 'button');
    assert.ok(editableMenuButtons.includes('继续追问'));
    assert.ok(editableMenuButtons.includes('对照重跑'));
    assert.ok(editableMenuButtons.includes('取消探索否定'));
    assert.ok(editableDrawerButtons.includes('按新前提重跑此分支'));
    assert.ok(editableDrawerButtons.includes('保存说明'));
    assert.ok(countFormControls(out.editable.drawerHtml) > 0);

    // Strictly allowlisted controls for archived nodes on a writable canvas (inspection + archive lifecycle only).
    const ARCHIVED_MENU_ALLOWLIST = new Set([
      '在右侧查看详情',
      '在对话会话中打开',
      '居中聚焦',
      '折叠节点',
      '展开节点',
      '复制内容',
      '取消归档',
      '删除节点',
    ]);
    // Strictly allowlisted controls for any node on a read-only canvas (zero canvas mutations).
    const READONLY_MENU_ALLOWLIST = new Set([
      '在右侧查看详情',
      '在对话会话中打开',
      '居中聚焦',
      '折叠节点',
      '展开节点',
      '复制内容',
    ]);
    // Strictly allowlisted controls inside CanvasRightDrawer when archived or read-only.
    const READONLY_DRAWER_ALLOWLIST = new Set([
      '加宽',
      '收窄',
      '在对话中打开',
      '关闭',
      '完整内容',
      '定位源头',
      '查看重跑节点',
      '阅读器打开',
      '[ S1 ] cohort.pdf 阅读器打开',
      'papers/cohort.pdf 阅读器打开',
      '定位节点',
      '[S1:p2]',
      '[S1:p99]',
    ]);

    const archivedMenuButtons = extractTagTexts(out.archivedWritableCanvas.menuHtml, 'button');
    const unexpectedArchivedMenu = archivedMenuButtons.filter((label) => !ARCHIVED_MENU_ALLOWLIST.has(label));
    assert.deepEqual(
      unexpectedArchivedMenu,
      [],
      `Archived NodeContextMenu rendered un-gated controls: ${unexpectedArchivedMenu.join(', ')}`,
    );
    assert.equal(countFormControls(out.archivedWritableCanvas.menuHtml), 0);

    const archivedDrawerButtons = extractTagTexts(out.archivedWritableCanvas.drawerHtml, 'button');
    const unexpectedArchivedDrawer = archivedDrawerButtons.filter((label) => !READONLY_DRAWER_ALLOWLIST.has(label));
    assert.deepEqual(
      unexpectedArchivedDrawer,
      [],
      `Archived CanvasRightDrawer rendered un-gated mutation controls: ${unexpectedArchivedDrawer.join(', ')}`,
    );
    assert.equal(
      countFormControls(out.archivedWritableCanvas.drawerHtml),
      0,
      'Archived CanvasRightDrawer must not render editable input/textarea/select controls',
    );

    const readOnlyMenuButtons = extractTagTexts(out.readOnlyCanvas.menuHtml, 'button');
    const unexpectedReadOnlyMenu = readOnlyMenuButtons.filter((label) => !READONLY_MENU_ALLOWLIST.has(label));
    assert.deepEqual(
      unexpectedReadOnlyMenu,
      [],
      `Read-only NodeContextMenu rendered un-gated controls: ${unexpectedReadOnlyMenu.join(', ')}`,
    );
    assert.equal(countFormControls(out.readOnlyCanvas.menuHtml), 0);

    const readOnlyDrawerButtons = extractTagTexts(out.readOnlyCanvas.drawerHtml, 'button');
    const unexpectedReadOnlyDrawer = readOnlyDrawerButtons.filter((label) => !READONLY_DRAWER_ALLOWLIST.has(label));
    assert.deepEqual(
      unexpectedReadOnlyDrawer,
      [],
      `Read-only CanvasRightDrawer rendered un-gated mutation controls: ${unexpectedReadOnlyDrawer.join(', ')}`,
    );
    assert.equal(
      countFormControls(out.readOnlyCanvas.drawerHtml),
      0,
      'Read-only CanvasRightDrawer must not render editable input/textarea/select controls',
    );
  } finally {
    await harness.dispose();
  }
});
