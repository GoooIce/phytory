import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_EXTERNAL_SET_STATE_CALLS,
  scanGraphWriteSeam,
} from '../../../scripts/check_graph_write_seam.mjs';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const GATED_LOCK_MODES = ['readOnly', 'recordPresentation', 'switchingProject', 'archived'] as const;
const CANVAS_LOCK_MODES = ['readOnly', 'recordPresentation', 'switchingProject'] as const;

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
            recordPresentation: false,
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
    assert.ok(editableMenuButtons.includes('恢复此分支'));
    assert.ok(editableDrawerButtons.includes('按新前提重跑此分支'));
    assert.ok(editableDrawerButtons.includes('保存说明'));
    assert.ok(countFormControls(out.editable.drawerHtml) > 0);

    // Strictly allowlisted controls for archived nodes on a writable canvas (inspection + archive lifecycle only).
    const ARCHIVED_MENU_ALLOWLIST = new Set([
      '在右侧查看详情',
      '查看原始会话',
      '居中聚焦',
      '复制内容',
      '取消归档',
      '删除节点',
    ]);
    // Strictly allowlisted controls for any node on a read-only or presentation canvas (zero canvas mutations).
    const READONLY_MENU_ALLOWLIST = new Set([
      '在右侧查看详情',
      '查看原始会话',
      '居中聚焦',
      '复制内容',
    ]);
    // Strictly allowlisted controls inside CanvasRightDrawer when archived or read-only.
    const READONLY_DRAWER_ALLOWLIST = new Set([
      '固定',
      '已固定',
      '全屏',
      '加宽',
      '收窄',
      '关闭',
      '完整内容',
      '复制回答',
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

test('CanvasRightDrawer, NodeContextMenu, ContentNodeCard, and SourceReaderPanel enforce uniform readOnly, presentation, switchingProject, and archived gating', async () => {
  const harness = await loadTsxHarness<{
    renderMatrix: () => Record<string, {
      menuHtml: string;
      runningDrawerHtml: string;
      errorDrawerHtml: string;
      chartsLinkedDrawerHtml: string;
      chartsUnlinkedDrawerHtml: string;
      workDrawerHtml: string;
      composedDrawerHtml: string;
      fileCardHtml: string;
      stickyNoteCardHtml: string;
      linkCardHtml: string;
      chartExcerptCardHtml: string;
      readerHtml: string;
      folderEntryReaderHtml: string;
    }>;
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { ContentNodeCard } from '../canvas/nodes/ContentNodeCard.tsx';
      import { SourceReaderPanel } from '../canvas/SourceReaderPanel.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';

      export function renderMatrix() {
        const chartA = { version: 1, kind: 'bar', title: 'A', spec: {}, dataSha256: 'a'.repeat(64), runtime: 'python' };
        const chartB = { version: 1, kind: 'line', title: 'B', spec: {}, dataSha256: 'b'.repeat(64), runtime: 'python' };

        const buildNodes = (archived: boolean) => {
          const graph = decodeGraph({
            nodes: [
              {
                id: 'n-running',
                position: { x: 0, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '运行中节点',
                  dshSessionId: 'sess-run',
                  dshTurnState: 'running',
                  archived,
                },
              },
              {
                id: 'n-error',
                position: { x: 200, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '出错节点',
                  dshSessionId: 'sess-err',
                  dshTurnState: 'error',
                  dshTurnError: 'failed',
                  archived,
                },
              },
              {
                id: 'n-charts',
                position: { x: 400, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '带已引出图表节点',
                  response: '已完成结论',
                  summary: '已完成摘要',
                  dshSessionId: 'sess-done',
                  dshTurnState: 'completed',
                  analysisCharts: [chartA, chartB],
                  archived,
                },
              },
              {
                id: 'n-charts-unlinked',
                position: { x: 500, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '带未引出图表节点',
                  response: '已完成结论',
                  summary: '已完成摘要',
                  dshSessionId: 'sess-done-2',
                  dshTurnState: 'completed',
                  analysisCharts: [chartA, chartB],
                  archived,
                },
              },
              {
                id: 'n-work',
                position: { x: 600, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '接诊单节点',
                  archived,
                },
              },
              {
                id: 'n-composed',
                position: { x: 800, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '组合视图节点',
                  archived,
                  canvasResearchView: {
                    version: 1,
                    projectId: 'proj-matrix',
                    ownerNodeId: 'n-charts',
                    viewId: 'view-matrix-1',
                    mode: 'static',
                    declarations: [
                      {
                        nodeId: 'n-charts',
                        attemptId: 'att-1',
                        sessionId: 'sess-done',
                        requestId: 'n-charts',
                        userMessageId: 'msg-1',
                        turn: 1,
                        turnSeq: 1,
                        callId: 'call-1',
                        callSeq: 1,
                        resultSeq: 2,
                        declaration: {
                          view_id: 'view-matrix-1',
                          layout: 'column',
                          components: [
                            { id: 'b1', kind: 'summary', source: { type: 'inline' }, title: '摘要', markdown: 'A' },
                            { id: 'b2', kind: 'checklist', source: { type: 'inline' }, title: '清单', markdown: '- B' },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
              {
                id: 'n-file',
                position: { x: 1000, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'paper.pdf',
                  attachmentNames: ['paper.pdf'],
                  sourceOrigin: 'imported-copy',
                  workspacePath: '.phytory/runtime/imports/paper.pdf',
                  workspacePathStatus: 'missing',
                  archived,
                },
              },
              {
                id: 'n-folder',
                position: { x: 1100, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'protocols',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'lab/protocols',
                  workspacePathStatus: 'matched',
                  materialPreview: { kind: 'folder', title: 'protocols' },
                  entries: [
                    { id: 'e1', name: 'a.md', path: 'protocols/a.md', kind: 'markdown', size: 128 },
                  ],
                  reader: { entryId: 'e1' },
                  archived,
                },
              },
              {
                id: 'n-sticky-note',
                position: { x: 1150, y: 0 },
                data: {
                  stepKind: 'note',
                  question: '实验便签标题\\n补充正文',
                  archived,
                },
              },
              {
                id: 'n-link',
                position: { x: 1180, y: 0 },
                data: {
                  stepKind: 'link',
                  linkUrl: 'https://example.org',
                  linkTitle: '外部链接',
                  archived,
                },
              },
              {
                id: 'n-chart-viewer-active',
                position: { x: 1200, y: 0 },
                data: {
                  stepKind: 'note',
                  question: '活跃图表查看器',
                  analysisCharts: [chartA, chartB],
                  researchExcerpt: {
                    version: 1,
                    kind: 'answer-chart',
                    sourceNodeId: 'n-charts',
                    origin: 'manual',
                    activeIndex: 0,
                  },
                  archived: false,
                },
              },
              {
                id: 'n-chart-excerpt',
                position: { x: 1300, y: 0 },
                data: {
                  stepKind: 'note',
                  question: '图表查看器',
                  analysisCharts: [chartA, chartB],
                  researchExcerpt: {
                    version: 1,
                    kind: 'answer-chart',
                    sourceNodeId: 'n-charts',
                    origin: 'manual',
                    activeIndex: 0,
                  },
                  archived,
                },
              },
            ],
            edges: [],
          })!;
          const workNode = graph.nodes.find((n) => n.id === 'n-work')!;
          workNode.data.workItemProjection = {
            item: {
              id: 'WI-99',
              kind: 'triage',
              domain: 'workflow',
              state: 'open',
              title: '接诊单标题',
              body: '接诊单正文',
              relativePath: '.phytory/work/WI-99.md',
              etag: 'etag-99',
            },
            blockers: [],
            isFrontier: true,
            isAttention: false,
            linkedArtifacts: [],
          };
          return graph;
        };

        const runCase = (opts: { readOnly: boolean; presentation: boolean; switchingProject: boolean; archived: boolean }) => {
          const graph = buildNodes(opts.archived);
          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-matrix',
            phytoryWorkspaceId: 'ws-matrix',
            phytorySnapshot: { initialized: true, workspaceId: 'ws-matrix', items: [], edges: [], regions: [], artifacts: [] } as never,
            readOnly: opts.readOnly,
            recordPresentation: opts.recordPresentation,
            switchingProject: opts.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            viewport: { x: 0, y: 0, zoom: 1 },
          });
          const init = useWorkbench.getInitialState();
          const prev = {
            nodes: init.nodes,
            edges: init.edges,
            menu: init.menu,
            readOnly: init.readOnly,
            presentation: init.recordPresentation,
            switchingProject: init.switchingProject,
            projectId: init.projectId,
            phytoryWorkspaceId: init.phytoryWorkspaceId,
            phytorySnapshot: init.phytorySnapshot,
            viewport: init.viewport,
          };
          try {
            init.nodes = graph.nodes;
            init.edges = graph.edges;
            init.readOnly = opts.readOnly;
            init.recordPresentation = opts.recordPresentation;
            init.switchingProject = opts.switchingProject;
            init.projectId = 'proj-matrix';
            init.phytoryWorkspaceId = 'ws-matrix';
            init.phytorySnapshot = useWorkbench.getState().phytorySnapshot;
            init.viewport = { x: 0, y: 0, zoom: 1 };
            init.menu = { kind: 'node', x: 80, y: 80, nodeId: 'n-charts' };

            const wrap = (el: React.ReactElement) => renderToString(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(
                  CanvasSemanticContextsProvider,
                  { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                  el,
                ),
              ),
            );
            const byId = (id: string) => graph.nodes.find((n) => n.id === id)!;

            return {
              menuHtml: wrap(React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
              runningDrawerHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('n-running'), onClose: () => {} })),
              errorDrawerHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('n-error'), onClose: () => {} })),
              chartsLinkedDrawerHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('n-charts'), initialTab: 'charts', onClose: () => {} })),
              chartsUnlinkedDrawerHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('n-charts-unlinked'), initialTab: 'charts', onClose: () => {} })),
              workDrawerHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('n-work'), onClose: () => {} })),
              composedDrawerHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('n-composed'), onClose: () => {} })),
              fileCardHtml: wrap(React.createElement(ContentNodeCard, { id: 'n-file', data: byId('n-file').data as never, selected: false })),
              stickyNoteCardHtml: wrap(React.createElement(ContentNodeCard, { id: 'n-sticky-note', data: byId('n-sticky-note').data as never, selected: false })),
              linkCardHtml: wrap(React.createElement(ContentNodeCard, { id: 'n-link', data: byId('n-link').data as never, selected: false })),
              chartExcerptCardHtml: wrap(React.createElement(ContentNodeCard, { id: 'n-chart-excerpt', data: byId('n-chart-excerpt').data as never, selected: false })),
              readerHtml: renderToString(React.createElement(SourceReaderPanel, {
                node: byId('n-file'),
                mode: 'drawer',
                highlight: null,
                projectId: 'proj-matrix',
                workspaceId: 'ws-matrix',
                onSetMode: () => {},
                onClose: () => {},
                onClearHighlight: () => {},
              })),
              folderEntryReaderHtml: renderToString(React.createElement(SourceReaderPanel, {
                node: byId('n-folder'),
                mode: 'drawer',
                highlight: null,
                projectId: 'proj-matrix',
                workspaceId: 'ws-matrix',
                onSetMode: () => {},
                onClose: () => {},
                onClearHighlight: () => {},
              })),
            };
          } finally {
            init.nodes = prev.nodes;
            init.edges = prev.edges;
            init.menu = prev.menu;
            init.readOnly = prev.readOnly;
            init.recordPresentation = prev.recordPresentation;
            init.switchingProject = prev.switchingProject;
            init.projectId = prev.projectId;
            init.phytoryWorkspaceId = prev.phytoryWorkspaceId;
            init.phytorySnapshot = prev.phytorySnapshot;
            init.viewport = prev.viewport;
          }
        };

        return {
          writable: runCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: false }),
          readOnly: runCase({ readOnly: true, recordPresentation: false, switchingProject: false, archived: false }),
          presentation: runCase({ readOnly: false, recordPresentation: true, switchingProject: false, archived: false }),
          switchingProject: runCase({ readOnly: false, recordPresentation: false, switchingProject: true, archived: false }),
          archived: runCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: true }),
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderMatrix();

    // Writable baseline sanity checks: expected mutation controls DO render.
    assert.match(out.writable.menuHtml, /折叠节点/);
    assert.match(out.writable.menuHtml, /删除节点/);
    assert.match(out.writable.runningDrawerHtml, /data-drawer-dsh-sync=""/);
    assert.match(out.writable.runningDrawerHtml, /data-drawer-dsh-cancel=""/);
    assert.match(out.writable.errorDrawerHtml, /data-drawer-dsh-sync=""/);
    assert.match(out.writable.errorDrawerHtml, /data-drawer-dsh-resume=""/);
    assert.match(out.writable.errorDrawerHtml, /data-drawer-dsh-edit-retry=""/);
    assert.match(out.writable.chartsUnlinkedDrawerHtml, /data-drawer-extract-viewer-btn=""/);
    assert.match(out.writable.chartsLinkedDrawerHtml, /data-drawer-locate-viewer-btn=""/);
    assert.doesNotMatch(out.writable.chartsLinkedDrawerHtml, /data-drawer-extract-viewer-btn/);
    assert.match(out.writable.workDrawerHtml, /data-drawer-work-meta=""/);
    assert.match(out.writable.workDrawerHtml, /data-drawer-work-body=""/);
    assert.match(out.writable.workDrawerHtml, /编辑标题与正文/);
    assert.match(out.writable.workDrawerHtml, /data-work-wizard-btn="WI-99"/);
    assert.match(out.writable.workDrawerHtml, /data-triage-to-diagnostic="WI-99"/);
    assert.match(out.writable.composedDrawerHtml, /data-drawer-composed-controls=""/);
    assert.match(out.writable.fileCardHtml, /data-workspace-path-pill=""/);
    assert.match(out.writable.fileCardHtml, /data-material-ask-btn=""/);
    assert.doesNotMatch(out.writable.fileCardHtml, /aria-label="删除节点"/);
    assert.match(out.writable.stickyNoteCardHtml, /<button[^>]*data-note-body="n-sticky-note"/);
    assert.doesNotMatch(out.writable.stickyNoteCardHtml, /aria-label="删除节点"/);
    assert.doesNotMatch(out.writable.linkCardHtml, /aria-label="删除节点"/);
    assert.match(out.writable.chartExcerptCardHtml, /data-chart-ask-btn=""/);
    assert.match(out.writable.chartExcerptCardHtml, /data-chart-viewer-popout=""/);
    assert.match(out.writable.readerHtml, /data-reader-replace-file=""/);
    assert.match(out.writable.readerHtml, /data-reader-subbar-relocate=""/);
    assert.match(out.writable.readerHtml, /data-reader-open-system=""/);
    assert.match(out.writable.folderEntryReaderHtml, /data-reader-folder-back=""/);
    assert.match(out.writable.folderEntryReaderHtml, /data-reader-detach-entry=""/);

    // Gated states: readOnly, presentation, switchingProject, and archived MUST suppress every mutation/host trigger.
    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      const sample = out[key];
      assert.doesNotMatch(sample.menuHtml, /继续追问|对照重跑|排除此分支|恢复此分支|转为工作项|标记为探索否定|显式升格为工作项|覆盖本节点执行通道|折叠节点|展开节点|复制节点/, `${key} menu leaked mutation`);
      assert.doesNotMatch(sample.runningDrawerHtml, /data-drawer-dsh-sync|data-drawer-dsh-cancel/, `${key} running drawer leaked sync/cancel`);
      assert.doesNotMatch(sample.errorDrawerHtml, /data-drawer-dsh-sync|data-drawer-dsh-resume|data-drawer-dsh-retry|data-drawer-dsh-edit-retry/, `${key} error drawer leaked recovery/sync`);
      assert.doesNotMatch(sample.chartsUnlinkedDrawerHtml, /data-drawer-extract-viewer-btn|引出为画布查看器/, `${key} unlinked charts drawer leaked viewer extract`);
      assert.match(sample.chartsLinkedDrawerHtml, /data-drawer-locate-viewer-btn=""/, `${key} linked charts drawer must preserve locate viewer navigation`);
      assert.doesNotMatch(sample.chartsLinkedDrawerHtml, /data-drawer-extract-viewer-btn|引出为画布查看器/, `${key} linked charts drawer leaked viewer extract`);
      assert.match(sample.workDrawerHtml, /data-drawer-work-meta=""/, `${key} work drawer must preserve read-only metadata`);
      assert.match(sample.workDrawerHtml, /data-drawer-work-body=""/, `${key} work drawer must preserve read-only body`);
      assert.doesNotMatch(sample.workDrawerHtml, /编辑标题与正文|data-work-wizard-btn|data-triage-to-diagnostic|data-pin-artifact/, `${key} work drawer leaked edit/wizard/convert/pin`);
      assert.doesNotMatch(sample.composedDrawerHtml, /data-drawer-composed-controls/, `${key} composed drawer leaked edit controls`);
      assert.doesNotMatch(sample.fileCardHtml, /data-workspace-path-pill|data-material-ask-btn/, `${key} file card leaked edit/ask`);
      assert.doesNotMatch(sample.stickyNoteCardHtml, /<button[^>]*data-note-body/, `${key} sticky note leaked button editor`);
      assert.match(sample.stickyNoteCardHtml, /<div[^>]*data-note-body="n-sticky-note"/, `${key} sticky note must render static div`);
      assert.doesNotMatch(sample.chartExcerptCardHtml, /data-chart-ask-btn|data-chart-viewer-popout/, `${key} chart excerpt card leaked ask/popout`);
      assert.doesNotMatch(sample.readerHtml, /data-reader-replace-file|data-reader-subbar-relocate|data-reader-open-system/, `${key} reader leaked host/mutation controls`);
      assert.match(sample.folderEntryReaderHtml, /data-reader-folder-back=""/, `${key} folder reader must preserve back navigation`);
      assert.doesNotMatch(sample.folderEntryReaderHtml, /data-reader-detach-entry/, `${key} folder reader leaked detach entry`);
    }

    // Read-only, presentation, and switchingProject block archive/delete; archived on writable canvas keeps unarchive/delete.
    for (const key of ['readOnly', 'presentation', 'switchingProject'] as const) {
      assert.doesNotMatch(out[key].menuHtml, /归档节点|取消归档|删除节点/);
      assert.doesNotMatch(out[key].fileCardHtml, /aria-label="删除节点"/);
      assert.doesNotMatch(out[key].stickyNoteCardHtml, /aria-label="删除节点"/);
      assert.doesNotMatch(out[key].linkCardHtml, /aria-label="删除节点"/);
    }
    assert.match(out.archived.menuHtml, /取消归档/);
    assert.match(out.archived.menuHtml, /删除节点/);
    assert.doesNotMatch(out.archived.fileCardHtml, /aria-label="删除节点"/);
    assert.doesNotMatch(out.archived.stickyNoteCardHtml, /aria-label="删除节点"/);
    assert.doesNotMatch(out.archived.linkCardHtml, /aria-label="删除节点"/);
  } finally {
    await harness.dispose();
  }
});

test('Drawer sub-panels, ThoughtNodeCard, FrameNodeCard, and Guided Tutorial Canvas enforce readOnly, presentation, switchingProject, and archived gating', async () => {
  const harness = await loadTsxHarness<{
    renderSubPanelsAndCards: () => Record<string, {
      composedControlsHtml: string;
      forkBarHtml: string;
      routerCardHtml: string;
      chartSummaryUnlinkedHtml: string;
      chartSummaryLinkedHtml: string;
      artifactChipsHtml: string;
      invarianceBannerHtml: string;
      litCardHtml: string;
      reviewCardHtml: string;
      inspectorHtml: string;
      executionPanelHtml: string;
      questionPanelHtml: string;
      thoughtRunningHtml: string;
      thoughtErrorHtml: string;
      frameHtml: string;
    }>;
    renderGuidedTutorial: () => {
      menuHtml: string;
      drawerBranchHtml: string;
      drawerNoteHtml: string;
      drawerComposedHtml: string;
      noteCardHtml: string;
      thoughtRootHtml: string;
      thought4Html: string;
      frameHtmls: string[];
    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { corpusGraph } from '../lib/corpus.ts';
      import { buildGuidedTutorialGraph } from '../lib/guided-tutorial.ts';
      import { CanvasComposedViewControls } from '../canvas/CanvasComposedViewControls.tsx';
      import { DraftPerspectiveForkBar } from '../academic/DraftPerspectiveForkBar.tsx';
      import { PhytoryRouterCard } from '../canvas/PhytoryRouterCard.tsx';
      import { AnalysisChartSummaryBar } from '../figures/AnalysisChartSummaryBar.tsx';
      import { ArtifactPathChips } from '../academic/ArtifactPathChips.tsx';
      import { RevisionInvarianceBanner } from '../academic/RevisionInvarianceBanner.tsx';
      import { LiteratureAuditCard } from '../academic/LiteratureAuditCard.tsx';
      import { PeerReviewChecklistCard } from '../academic/PeerReviewChecklistCard.tsx';
      import { InspectorPanel } from '../evidence/InspectorPanel.tsx';
      import { CanvasExecutionPanel } from '../canvas/CanvasExecutionPanel.tsx';
      import { ResearchQuestionPanel } from '../canvas/ResearchQuestionPanel.tsx';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { FrameNodeCard } from '../canvas/nodes/FrameNodeCard.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { ContentNodeCard } from '../canvas/nodes/ContentNodeCard.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';
      import { executionKey, useCanvasExecutions } from '../lib/canvas-turn/index.ts';
      import { savedCanvasView } from '../lib/canvas-composed-view.ts';

      export function renderSubPanelsAndCards() {
        const chartA = { version: 1, kind: 'bar', title: 'A', spec: {}, dataSha256: 'a'.repeat(64), runtime: 'python' };
        const chartB = { version: 1, kind: 'line', title: 'B', spec: {}, dataSha256: 'b'.repeat(64), runtime: 'python' };
        const routeCard = {
          schema_version: 'phytory-route/1',
          summary: '路由建议',
          entries: [
            {
              skill: 'research',
              role: 'research-action',
              actionKind: 'research-action',
              label: '发起调研',
              rationale: '补充证据',
              prefillPrompt: '查证机制',
              contextPointers: [],
            },
          ],
        };
        const litAudit = {
          schema_version: 'literature-review/1',
          topic: '文献主题',
          query_summary: 'query',
          sources_queried: ['crossref'],
          sources_unavailable: [],
          prisma: { identified: 1, deduplicated: 1, screened: 1, included: 1 },
          items: [
            {
              id: 'lit-1',
              title: 'Paper One',
              authors: ['Alice'],
              year: 2025,
              status: 'verified_fulltext',
              source: 'crossref',
              doi: '10.1000/test',
            },
          ],
          artifacts: [],
          provenance: {
            evidence_boundary: 'external_not_evidence',
            script_ref: 'lit.py',
            fetched_at: '2026-12-02T00:00:00Z',
          },
        };
        const paperReview = {
          schema_version: 'paper-review/1',
          draft_path: 'drafts/paper.md',
          review_scope: 'four_dimension',
          read_only: true,
          summary: { major: 1, minor: 0, polish: 0 },
          items: [
            {
              id: 'rev-1',
              dimension: 'methods_stats',
              severity: 'major',
              location: 'Section 2',
              issue: '样本量未标明',
              suggestion: '补充说明',
              claim_boundary_flag: false,
            },
          ],
          artifacts: [],
        };
        const invariance = {
          ok: false,
          checkedAt: '2026-12-02T00:00:00Z',
          acknowledged: false,
          summary: '发现 1 处数字变动',
          changedAuditFields: [],
          changedDois: [],
          changedNumbers: [{ token: '0.05', beforeCount: 1, afterCount: 0 }],
        };
        const qaRound = {
          key: 'qa-key-1',
          roundIndex: 1,
          callId: 'call-qa-1',
          status: 'open',
          answerable: true,
          questions: [
            {
              id: 'q1',
              question: '确认实验分组？',
              recommendedOption: '是',
              options: [{ label: '是', recommended: true }, { label: '否' }],
            },
          ],
        };
        const handoffPacket = {
          schema_version: 'phytory-handoff/1',
          storageTier: 'runtime',
          relativePath: '.phytory/runtime/handoffs/h1.json',
          summary: '交接摘要',
          pointers: [],
          suggestedSkills: [{ skill: 'ask-phytory', reason: '继续' }],
          redactionSummary: { totalRedacted: 0 },
        };
        const waitWhatResult = {
          query: 'TTL',
          explanation: 'TTL 是生存时间。',
          zeroDiskWrite: true,
        };

        const runCase = (opts: { readOnly: boolean; presentation: boolean; switchingProject: boolean; archived: boolean }) => {
          const graph = decodeGraph({
            nodes: [
              {
                id: 'n-sub-1',
                position: { x: 0, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '子面板宿主节点',
                  response: '已完成回答正文',
                  summary: '摘要',
                  dshSessionId: 'sess-sub-1',
                  dshTurnState: 'running',
                  analysisCharts: [chartA, chartB],
                  phytoryRouteCards: [routeCard],
                  sessionQaRounds: [qaRound],
                  waitWhatResult,
                  handoffPacket,
                  handoffMarkdown: '# Handoff',
                  revisionInvarianceCheck: invariance,
                  archived: opts.archived,
                  canvasResearchView: {
                    version: 1,
                    projectId: 'proj-sub',
                    ownerNodeId: 'n-sub-1',
                    viewId: 'view-sub-1',
                    mode: 'live',
                    declarations: [
                      {
                        nodeId: 'n-sub-1',
                        attemptId: 'att-1',
                        sessionId: 'sess-sub-1',
                        requestId: 'n-sub-1',
                        userMessageId: 'msg-1',
                        turn: 1,
                        turnSeq: 1,
                        callId: 'call-1',
                        callSeq: 1,
                        resultSeq: 2,
                        declaration: {
                          view_id: 'view-sub-1',
                          layout: 'column',
                          components: [
                            { id: 'c1', kind: 'summary', source: { type: 'inline' }, title: 'A', markdown: 'A' },
                            { id: 'c2', kind: 'checklist', source: { type: 'inline' }, title: 'B', markdown: '- B' },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
              {
                id: 'n-sub-linked',
                position: { x: 200, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '带查看器的图表节点',
                  analysisCharts: [chartA, chartB],
                  archived: opts.archived,
                },
              },
              {
                id: 'n-sub-viewer',
                position: { x: 400, y: 0 },
                data: {
                  stepKind: 'note',
                  question: '图表查看器',
                  analysisCharts: [chartA, chartB],
                  researchExcerpt: {
                    version: 1,
                    kind: 'answer-chart',
                    sourceNodeId: 'n-sub-linked',
                    origin: 'manual',
                    activeIndex: 0,
                  },
                  archived: false,
                },
              },
              {
                id: 'n-sub-err',
                position: { x: 600, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '错误节点',
                  dshSessionId: 'sess-err',
                  dshTurnState: 'error',
                  dshTurnError: 'boom',
                  researchPending: true,
                  researchDelivery: 'failed',
                  archived: opts.archived,
                },
              },
              {
                id: 'n-sub-insp',
                position: { x: 700, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '证据验证节点',
                  archived: opts.archived,
                },
              },
              {
                id: 'n-sub-exec',
                position: { x: 800, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '执行面板节点',
                  archived: opts.archived,
                  questionDraft: {
                    version: 1,
                    requestId: 'n-sub-exec',
                    projectId: 'proj-sub',
                    question: '执行研究',
                    contextText: '上下文',
                    sourceNodeIds: [],
                    sourceSnapshots: [],
                    intent: 'root',
                    composition: { mode: 'entity', src: { type: 'gene', id: 'G1', label: 'G1' }, condition: 'ln', direction: 'both', datasetVersion: 'v1' },
                    researchGoal: { text: '目标', protocol: 'investigation.v1', maxCalls: 3, deadlineMs: 30000 },
                    createdAt: '2026-12-02T00:00:00Z',
                    updatedAt: '2026-12-02T00:00:00Z',
                  },
                  canvasExecution: {
                    projectId: 'proj-sub',
                    nodeId: 'n-sub-exec',
                    attemptId: 'att-exec-1',
                    sessionId: 'sess-exec-1',
                    requestId: 'n-sub-exec',
                    userMessageId: 'umsg-1',
                    startedAt: '2026-12-02T00:00:00Z',
                    delivery: 'accepted',
                    observation: 'active',
                    turn: 1,
                    turnSeq: 1,
                    task: { taskId: 'task-1', protocol: 'investigation.v1', maxCalls: 3, deadlineMs: 30000, datasetVersion: 'v1' },
                    taskStatus: { status: 'active', calls: 1, taskId: 'task-1', sessionId: 'sess-exec-1', requestId: 'n-sub-exec' },
                  },
                },
              },
              {
                id: 'n-sub-frame',
                position: { x: 0, y: 300 },
                data: {
                  kind: 'frame',
                  stepKind: 'frame',
                  question: '测试区域框',
                  frameColor: 'blue',
                  frameCarry: true,
                  archived: opts.archived,
                },
              },
            ],
            edges: [],
          })!;
          const frameNode = graph.nodes.find((n) => n.id === 'n-sub-frame')!;
          frameNode.data.phytoryRegion = {
            kind: 'triage',
            regionId: 'n-sub-frame',
            slug: 'triage-box',
            title: '接诊单区域',
            totalCount: 1,
            resolvedCount: 0,
            frontierCount: 1,
            fogItems: [],
            outOfScopeItems: [],
          } as never;
          const demoRecord = corpusGraph('evidence-kinds').nodes.find((n) => n.data.record)?.data.record;
          if (demoRecord) {
            const inspNode = graph.nodes.find((n) => n.id === 'n-sub-insp')!;
            inspNode.data.record = {
              ...demoRecord,
              fixture: false,
              provenance: { ...demoRecord.provenance, fixture: false },
            };
          }
          const execNode = graph.nodes.find((n) => n.id === 'n-sub-exec')!;
          execNode.data.canvasExecution = {
            projectId: 'proj-sub',
            nodeId: 'n-sub-exec',
            attemptId: 'att-exec-1',
            sessionId: 'sess-exec-1',
            requestId: 'n-sub-exec',
            userMessageId: 'umsg-1',
            startedAt: '2026-12-02T00:00:00Z',
            delivery: 'accepted',
            observation: 'active',
            turn: 1,
            turnSeq: 1,
            task: { taskId: 'task-1', protocol: 'investigation.v1', maxCalls: 3, deadlineMs: 30000, datasetVersion: 'v1' },
            taskStatus: { status: 'active', calls: 1, taskId: 'task-1', sessionId: 'sess-exec-1', requestId: 'n-sub-exec' },
          } as never;
          const execKey = executionKey('proj-sub', 'n-sub-exec');
          const execView = {
            execution: graph.nodes.find((n) => n.id === 'n-sub-exec')!.data.canvasExecution!,
            host: {
              interaction: {
                kind: 'approval' as const,
                key: 'app-key-1',
                sessionId: 'sess-exec-1',
                callId: 'call-app-1',
                toolName: 'run_script',
                reason: '需要运行脚本',
                answerable: true,
              },
            },
            observation: {
              sessionId: 'sess-exec-1',
              userMessageId: 'umsg-1',
              status: 'active' as const,
              turn: { requestId: 'n-sub-exec', userMessageId: 'umsg-1', turn: 1, startSeq: 1, tools: [] },
              approvals: [{ id: 'aud-1', callId: 'call-app-1', toolName: 'run_script', arguments: '{}', outcome: null }],
            },
          };
          useCanvasExecutions.setState({ views: { [execKey]: execView as never } });
          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-sub',
            selectedId: 'n-sub-1',
            selectedIds: ['n-sub-1'],
            phytoryWorkspaceId: 'ws-sub',
            phytorySnapshot: { initialized: true, workspaceId: 'ws-sub', workItems: [], edges: [], regions: [], artifacts: [] } as never,
            readOnly: opts.readOnly,
            recordPresentation: opts.recordPresentation,
            switchingProject: opts.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            viewport: { x: 0, y: 0, zoom: 1 },
          });
          const execInit = useCanvasExecutions.getInitialState();
          const prevExecViews = execInit.views;
          const init = useWorkbench.getInitialState();
          const prev = {
            source: init.source,
            projectId: init.projectId,
            selectedId: init.selectedId,
            selectedIds: init.selectedIds,
            phytoryWorkspaceId: init.phytoryWorkspaceId,
            phytorySnapshot: init.phytorySnapshot,
            readOnly: init.readOnly,
            presentation: init.recordPresentation,
            switchingProject: init.switchingProject,
            nodes: init.nodes,
            edges: init.edges,
            viewport: init.viewport,
          };
          try {
            execInit.views = { [execKey]: execView as never };
            init.source = 'project';
            init.projectId = 'proj-sub';
            init.selectedId = 'n-sub-1';
            init.selectedIds = ['n-sub-1'];
            init.phytoryWorkspaceId = 'ws-sub';
            init.phytorySnapshot = useWorkbench.getState().phytorySnapshot;
            init.readOnly = opts.readOnly;
            init.recordPresentation = opts.recordPresentation;
            init.switchingProject = opts.switchingProject;
            init.nodes = graph.nodes;
            init.edges = graph.edges;
            init.viewport = { x: 0, y: 0, zoom: 1 };

            const wrap = (el: React.ReactElement) => renderToString(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(
                  CanvasSemanticContextsProvider,
                  { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                  el,
                ),
              ),
            );
            const byId = (id: string) => graph.nodes.find((n) => n.id === id)!;
            const n1 = byId('n-sub-1');
            const nLinked = byId('n-sub-linked');
            const nErr = byId('n-sub-err');
            const nFrame = byId('n-sub-frame');
            const savedView = savedCanvasView(n1.data.canvasResearchView)!;

            const composedControlsHtml = wrap(React.createElement(CanvasComposedViewControls, { nodeId: 'n-sub-1', view: savedView, node: n1 }));
            const forkBarHtml = wrap(React.createElement(DraftPerspectiveForkBar, { nodeId: 'n-sub-1', data: n1.data }));
            const routerCardHtml = wrap(React.createElement(PhytoryRouterCard, { nodeId: 'n-sub-1', card: routeCard as never }));
            const chartSummaryUnlinkedHtml = wrap(React.createElement(AnalysisChartSummaryBar, { nodeId: 'n-sub-1', charts: n1.data.analysisCharts! }));
            const chartSummaryLinkedHtml = wrap(React.createElement(AnalysisChartSummaryBar, { nodeId: 'n-sub-linked', charts: nLinked.data.analysisCharts! }));
            const artifactChipsHtml = wrap(React.createElement(ArtifactPathChips, { sourceNodeId: 'n-sub-1', artifacts: [{ kind: 'report', workspace_path: 'reports/out.md', label: '报告' }] }));
            const invarianceBannerHtml = wrap(React.createElement(RevisionInvarianceBanner, { nodeId: 'n-sub-1', check: invariance }));
            const litCardHtml = wrap(React.createElement(LiteratureAuditCard, { nodeId: 'n-sub-1', auditIndex: 0, payload: litAudit, variant: 'drawer' }));
            const reviewCardHtml = wrap(React.createElement(PeerReviewChecklistCard, { nodeId: 'n-sub-1', reviewIndex: 0, payload: paperReview, variant: 'drawer' }));
            useWorkbench.setState({ selectedId: 'n-sub-insp', selectedIds: ['n-sub-insp'] });
            init.selectedId = 'n-sub-insp';
            init.selectedIds = ['n-sub-insp'];
            const inspectorHtml = wrap(React.createElement(InspectorPanel, { onClose: () => {} }));

            useWorkbench.setState({ selectedId: 'n-sub-exec', selectedIds: ['n-sub-exec'] });
            init.selectedId = 'n-sub-exec';
            init.selectedIds = ['n-sub-exec'];
            const executionPanelHtml = wrap(React.createElement(CanvasExecutionPanel));
            useWorkbench.setState({ selectedId: 'n-sub-1', selectedIds: ['n-sub-1'] });
            init.selectedId = 'n-sub-1';
            init.selectedIds = ['n-sub-1'];
            const questionPanelHtml = wrap(React.createElement(ResearchQuestionPanel, {
              card: {
                key: 'q-key-1',
                callId: 'call-q-1',
                answerable: true,
                questionState: 'open',
                questions: [{ id: 'q1', question: '确认？', options: [{ label: '是' }], recommendedOption: '是' }],
              } as never,
              projectId: 'proj-sub',
              nodeId: 'n-sub-1',
            }));

            const thoughtRunningHtml = wrap(React.createElement(ThoughtNodeCard, { id: 'n-sub-1', data: n1.data as never, selected: true }));
            const thoughtErrorHtml = wrap(React.createElement(ThoughtNodeCard, { id: 'n-sub-err', data: nErr.data as never, selected: false }));
            const frameHtml = wrap(React.createElement(FrameNodeCard, { id: 'n-sub-frame', data: nFrame.data as never, selected: true }));

            return {
              composedControlsHtml,
              forkBarHtml,
              routerCardHtml,
              chartSummaryUnlinkedHtml,
              chartSummaryLinkedHtml,
              artifactChipsHtml,
              invarianceBannerHtml,
              litCardHtml,
              reviewCardHtml,
              inspectorHtml,
              executionPanelHtml,
              questionPanelHtml,
              thoughtRunningHtml,
              thoughtErrorHtml,
              frameHtml,
            };
          } finally {
            execInit.views = prevExecViews;
            init.source = prev.source;
            init.projectId = prev.projectId;
            init.selectedId = prev.selectedId;
            init.selectedIds = prev.selectedIds;
            init.phytoryWorkspaceId = prev.phytoryWorkspaceId;
            init.phytorySnapshot = prev.phytorySnapshot;
            init.readOnly = prev.readOnly;
            init.recordPresentation = prev.recordPresentation;
            init.switchingProject = prev.switchingProject;
            init.nodes = prev.nodes;
            init.edges = prev.edges;
            init.viewport = prev.viewport;
          }
        };

        return {
          writable: runCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: false }),
          readOnly: runCase({ readOnly: true, recordPresentation: false, switchingProject: false, archived: false }),
          presentation: runCase({ readOnly: false, recordPresentation: true, switchingProject: false, archived: false }),
          switchingProject: runCase({ readOnly: false, recordPresentation: false, switchingProject: true, archived: false }),
          archived: runCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: true }),
        };
      }

      export function renderGuidedTutorial() {
        const graph = buildGuidedTutorialGraph();
        useWorkbench.setState({
          ready: true,
          source: 'corpus',
          corpusId: 'guided-tutorial',
          tutorialActive: true,
          projectId: null,
          readOnly: true,
          recordPresentation: false,
          switchingProject: false,
          nodes: graph.nodes,
          edges: graph.edges,
          viewport: { x: 0, y: 0, zoom: 1 },
        });
        const init = useWorkbench.getInitialState();
        const prev = { nodes: init.nodes, edges: init.edges, menu: init.menu, readOnly: init.readOnly, projectId: init.projectId, viewport: init.viewport };
        try {
          init.nodes = graph.nodes;
          init.edges = graph.edges;
          init.readOnly = true;
          init.projectId = null;
          init.viewport = { x: 0, y: 0, zoom: 1 };
          init.menu = { kind: 'node', x: 80, y: 80, nodeId: 'tut-node-1-branch' };

          const wrap = (el: React.ReactElement) => renderToString(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(
                CanvasSemanticContextsProvider,
                { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                el,
              ),
            ),
          );
          const byId = (id: string) => graph.nodes.find((n) => n.id === id)!;

          return {
            menuHtml: wrap(React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
            drawerBranchHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('tut-node-1-branch'), onClose: () => {} })),
            drawerNoteHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('tut-node-2-note'), onClose: () => {} })),
            drawerComposedHtml: wrap(React.createElement(CanvasRightDrawer, { node: byId('tut-node-4-composed'), onClose: () => {} })),
            noteCardHtml: wrap(React.createElement(ContentNodeCard, { id: 'tut-node-2-note', data: byId('tut-node-2-note').data as never, selected: true })),
            thoughtRootHtml: wrap(React.createElement(ThoughtNodeCard, { id: 'tut-node-1-root', data: byId('tut-node-1-root').data as never, selected: true })),
            thought4Html: wrap(React.createElement(ThoughtNodeCard, { id: 'tut-node-4-thought', data: byId('tut-node-4-thought').data as never, selected: true })),
            frameHtmls: ['tut-frame-1', 'tut-frame-2', 'tut-frame-3', 'tut-frame-4'].map((fid) =>
              wrap(React.createElement(FrameNodeCard, { id: fid, data: byId(fid).data as never, selected: true })),
            ),
          };
        } finally {
          init.nodes = prev.nodes;
          init.edges = prev.edges;
          init.menu = prev.menu;
          init.readOnly = prev.readOnly;
          init.projectId = prev.projectId;
          init.viewport = prev.viewport;
        }
      }
    `,
  });

  try {
    const out = harness.exports.renderSubPanelsAndCards();

    // Writable baseline sanity checks
    assert.match(out.writable.composedControlsHtml, /data-drawer-composed-controls=""/);
    assert.match(out.writable.chartSummaryUnlinkedHtml, /data-chart-extract-viewer-btn=""/);
    assert.match(out.writable.chartSummaryUnlinkedHtml, /data-chart-extract-single-btn="0"/);
    assert.match(out.writable.chartSummaryLinkedHtml, /data-chart-locate-viewer-btn=""/);
    assert.doesNotMatch(out.writable.chartSummaryLinkedHtml, /data-chart-extract-viewer-btn/);
    assert.match(out.writable.thoughtRunningHtml, /data-dsh-cancel-btn=""/);
    assert.match(out.writable.thoughtRunningHtml, /aria-label="折叠节点"/);
    assert.match(out.writable.thoughtErrorHtml, /data-dsh-resume-btn=""/);
    assert.match(out.writable.questionPanelHtml, /data-research-question-answer=""/);
    assert.match(out.writable.frameHtml, /aria-label="删除区域"/);
    assert.match(out.writable.frameHtml, /data-triage-region-create=""/);

    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      const sample = out[key];
      assert.equal(sample.composedControlsHtml, '', `${key} CanvasComposedViewControls must render empty`);
      for (const btnMatch of sample.forkBarHtml.matchAll(/<button\b[^>]*>/gi)) {
        assert.match(btnMatch[0], /\bdisabled(?:=""|(?=\s|>))/, `${key} DraftPerspectiveForkBar button not disabled: ${btnMatch[0]}`);
      }
      for (const btnMatch of sample.routerCardHtml.matchAll(/<button\b[^>]*>/gi)) {
        assert.match(btnMatch[0], /\bdisabled(?:=""|(?=\s|>))/, `${key} PhytoryRouterCard button not disabled: ${btnMatch[0]}`);
      }
      assert.doesNotMatch(sample.chartSummaryUnlinkedHtml, /data-chart-extract-viewer-btn|data-chart-extract-single-btn/, `${key} AnalysisChartSummaryBar leaked extract`);
      assert.match(sample.chartSummaryLinkedHtml, /data-chart-locate-viewer-btn=""/, `${key} AnalysisChartSummaryBar must keep locate viewer`);
      assert.doesNotMatch(sample.chartSummaryLinkedHtml, /data-chart-extract-viewer-btn/, `${key} AnalysisChartSummaryBar linked leaked extract`);
      assert.match(sample.artifactChipsHtml, /<button\b(?=[^>]*data-mount-artifact-btn="reports\/out\.md")(?=[^>]*\bdisabled\b)/, `${key} ArtifactPathChips mount button not disabled`);
      assert.match(sample.invarianceBannerHtml, /<button\b(?=[^>]*data-revision-invariance-ack-btn="")(?=[^>]*\bdisabled\b)/, `${key} RevisionInvarianceBanner ack button not disabled`);
      assert.match(sample.litCardHtml, /<input\b(?=[^>]*data-lit-item-checkbox="lit-1")(?=[^>]*\bdisabled\b)/, `${key} LiteratureAuditCard checkbox not disabled`);
      assert.match(sample.litCardHtml, /<button\b(?=[^>]*data-lit-create-child-btn="")(?=[^>]*\bdisabled\b)/, `${key} LiteratureAuditCard create button not disabled`);
      assert.match(sample.reviewCardHtml, /<button\b(?=[^>]*data-review-decision-btn="accept")(?=[^>]*\bdisabled\b)/, `${key} PeerReviewChecklistCard decision button not disabled`);
      assert.match(sample.reviewCardHtml, /<button\b(?=[^>]*data-review-create-revision-btn="")(?=[^>]*\bdisabled\b)/, `${key} PeerReviewChecklistCard create button not disabled`);
      assert.match(sample.inspectorHtml, /<button\b(?=[^>]*data-inspector-check="")(?=[^>]*\bdisabled\b)/, `${key} InspectorPanel check not disabled`);
      assert.match(sample.inspectorHtml, /<button\b(?=[^>]*data-inspector-replay="")(?=[^>]*\bdisabled\b)/, `${key} InspectorPanel replay not disabled`);
      assert.doesNotMatch(sample.executionPanelHtml, /data-canvas-panel-new-branch/, `${key} CanvasExecutionPanel leaked new branch`);
      assert.match(sample.executionPanelHtml, /<button\b(?=[^>]*data-research-task-cancel="")(?=[^>]*\bdisabled\b)/, `${key} CanvasExecutionPanel cancel not disabled`);
      assert.match(sample.executionPanelHtml, /<button\b(?=[^>]*data-research-prepare-revision="")(?=[^>]*\bdisabled\b)/, `${key} CanvasExecutionPanel revise not disabled`);
      for (const approvalBtn of sample.executionPanelHtml.matchAll(/<button\b[^>]*>(?:拒绝本次|仅允许本次)<\/button>/gi)) {
        assert.match(approvalBtn[0], /\bdisabled(?:=""|(?=\s|>))/, `${key} CanvasExecutionPanel approval button not disabled: ${approvalBtn[0]}`);
      }
      assert.doesNotMatch(sample.questionPanelHtml, /data-research-question-accept-recommended|data-research-question-cancel|data-research-question-skip|data-research-question-answer/, `${key} ResearchQuestionPanel leaked actions`);
      assert.match(sample.questionPanelHtml, /<fieldset\b[^>]*\bdisabled\b/, `${key} ResearchQuestionPanel fieldset not disabled`);
      assert.doesNotMatch(sample.thoughtRunningHtml, /data-dsh-cancel-btn/, `${key} ThoughtNodeCard leaked dsh cancel`);
      assert.doesNotMatch(sample.thoughtRunningHtml, /aria-label="(?:折叠|展开)节点"/, `${key} ThoughtNodeCard leaked collapse toggle`);
      assert.doesNotMatch(sample.thoughtRunningHtml, /data-prototype-follow-up-bar|data-comparative-replay-btn/, `${key} ThoughtNodeCard leaked follow-up/replay`);
      assert.doesNotMatch(sample.thoughtRunningHtml, /data-qa-submit-round|data-qa-cancel-round|data-qa-accept-recommended/, `${key} ThoughtNodeCard leaked inline Q&A action`);
      assert.doesNotMatch(sample.thoughtRunningHtml, /data-wait-what-close|data-handoff-close/, `${key} ThoughtNodeCard leaked wait-what/handoff close mutation`);
      assert.match(sample.thoughtRunningHtml, /<button\b(?=[^>]*data-handoff-continue-btn="n-sub-1")(?=[^>]*\bdisabled\b)/, `${key} HandoffPanel continue not disabled`);
      assert.match(sample.thoughtRunningHtml, /<button\b(?=[^>]*data-handoff-archive-btn="n-sub-1")(?=[^>]*\bdisabled\b)/, `${key} HandoffPanel archive not disabled`);
      assert.match(sample.thoughtRunningHtml, /<input\b(?=[^>]*data-wait-what-input="n-sub-1")(?=[^>]*\bdisabled\b)/, `${key} WaitWhatInlineBox input not disabled`);
      assert.doesNotMatch(sample.thoughtErrorHtml, /data-dsh-resume-btn|data-dsh-retry-btn|data-dsh-edit-retry-btn|data-request-reselect/, `${key} ThoughtNodeCard error leaked retry/reselect`);
      assert.doesNotMatch(sample.frameHtml, /wb-resize-handle|wb-frame-palette|data-triage-region-create|拖动区域时/, `${key} FrameNodeCard leaked frame mutation`);
      if (key !== 'archived') {
        assert.doesNotMatch(sample.frameHtml, /aria-label="删除区域"/, `${key} FrameNodeCard leaked delete`);
      }
    }

    const tut = harness.exports.renderGuidedTutorial();
    assert.doesNotMatch(tut.menuHtml, /继续追问|对照重跑|排除此分支|恢复此分支|转为工作项|标记为探索否定|显式升格为工作项|覆盖本节点执行通道|折叠节点|展开节点|复制节点|归档节点|删除节点/);
    for (const drawerHtml of [tut.drawerBranchHtml, tut.drawerNoteHtml, tut.drawerComposedHtml]) {
      assert.equal(countFormControls(drawerHtml), 0, 'Guided Tutorial drawer must not render form controls');
      assert.doesNotMatch(drawerHtml, /data-drawer-composed-controls|data-drawer-comparative-replay|data-drawer-reject-toggle|data-drawer-wait-what|data-drawer-handoff|data-session-to-spec-open|转为工作项|显式升格|白话解释|交接续跑/);
    }
    assert.doesNotMatch(tut.noteCardHtml, /<button[^>]*data-note-body|aria-label="删除节点"/);
    for (const thoughtHtml of [tut.thoughtRootHtml, tut.thought4Html]) {
      assert.doesNotMatch(thoughtHtml, /data-prototype-follow-up-bar|data-comparative-replay-btn|aria-label="(?:折叠|展开)节点"/);
      assert.equal(countFormControls(thoughtHtml), 0);
    }
    for (const frameHtml of tut.frameHtmls) {
      assert.doesNotMatch(frameHtml, /wb-resize-handle|wb-frame-palette|aria-label="删除区域"|拖动区域时/);
      assert.equal(countFormControls(frameHtml), 0);
    }
  } finally {
    await harness.dispose();
  }
});


test('ThoughtNodeCard turnsAhead/excerpt/questions, FrameNodeCard effort/spec regions, and fail-closed readOnly props gate readOnly, recordPresentation, switchingProject, and archived', async () => {
  const harness = await loadTsxHarness<{
    runIteration2Probes: () => {
      cards: Record<string, {
        thoughtSentHtml: string;
        thoughtCompletedHtml: string;
        thoughtFullscreenAnswerHtml: string;
        questionsHtml: string;
        effortHtml: string;
        specDraftHtml: string;
        specLockedHtml: string;
        wayfinderToSpecHtml: string;
        specExecHtml: string;
        specReviewHtml: string;
        sliceReviewHtml: string;
        deliveryDrawerPinPresent: boolean;
        inspectorFailClosedHtml: string;
        execPanelFailClosedHtml: string;
        chartSummaryFailClosedHtml: string;
        readerFailClosedHtml: string;
      }>;

    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { corpusGraph } from '../lib/corpus.ts';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { FrameNodeCard } from '../canvas/nodes/FrameNodeCard.tsx';
      import { ResearchAnswerExcerpt } from '../canvas/ResearchAnswerExcerpt.tsx';
      import { ResearchCanvasQuestions } from '../canvas/ResearchCanvasQuestions.tsx';
      import { WayfinderToSpecInlinePanel } from '../canvas/PhytorySpecHandoffPanel.tsx';
      import { SpecExecutionBar } from '../canvas/PhytoryExecutionPanel.tsx';
      import { SpecReviewDeliveryPanel, SliceReviewDeliveryPanel, DeliveryBriefDrawerPanel } from '../canvas/PhytoryReviewDeliveryPanel.tsx';
      import { InspectorPanel } from '../evidence/InspectorPanel.tsx';
      import { CanvasExecutionPanel } from '../canvas/CanvasExecutionPanel.tsx';
      import { AnalysisChartSummaryBar } from '../figures/AnalysisChartSummaryBar.tsx';
      import { SourceReaderPanel } from '../canvas/SourceReaderPanel.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';
      import { registerDomainExtension, clearDomainExtensions } from '../lib/domain-extensions.ts';
      import { usePhytoryReviewDeliveryStore } from '../lib/phytory-review-delivery.ts';
      import { useCanvasExecutions, executionKey } from '../lib/canvas-turn/index.ts';

      export function runIteration2Probes() {
        registerDomainExtension({
          id: 'iter2-test-ext',
          canvasExamples: [{
            id: 'iter2-ex',
            optionLabel: 'Test',
            canvasTitle: 'Test',
            initialNode: () => ({ question: 'Q', response: 'R', step: 's1' }),
            questions: () => [{ key: 'q-iter2', label: '追问待决项', question: '请展开说明', step: 's1' }],
            resolveQuestion: (_n, _ns, key) => key === 'q-iter2'
              ? { key: 'q-iter2', label: '追问待决项', question: '请展开说明', step: 's1' }
              : undefined,
            playReply: () => 'ok',
          }],
        });

        try {
          const demoRecord = corpusGraph('evidence-kinds').nodes.find((n) => n.data.record)?.data.record;
          const runCardCase = (opts: { readOnly: boolean; presentation: boolean; switchingProject: boolean; archived: boolean }) => {
            const graph = decodeGraph({
              nodes: [
                {
                  id: 'n-sent',
                  position: { x: 0, y: 0 },
                  data: {
                    stepKind: 'thought',
                    question: '已送达会话节点',
                    researchPending: true,
                    researchDelivery: 'sent',
                    researchSessionId: 'sess-ahead-1',
                    archived: opts.archived,
                  },
                },
                {
                  id: 'n-done',
                  position: { x: 400, y: 0 },
                  data: {
                    stepKind: 'thought',
                    question: '已完成带图表与示例追问节点',
                    response: '完整回答正文内容，用于摘录测试。',
                    summary: '摘要',
                    archived: opts.archived,
                    researchCanvasExample: { version: 1, id: 'iter2-ex', step: 's1', fixture: true, completed: true },
                    analysisCharts: [
                      {
                        version: 1,
                        kind: 'analysis-chart',
                        title: '图表 1',
                        chartType: 'bar',
                        xField: 'x',
                        yField: 'y',
                        series: [],
                        data: [],
                        provenance: { sha256: 'abc', runtime: 'python' },
                      },
                    ],
                  },
                },
                {
                  id: 'n-exec-fc',
                  position: { x: 800, y: 0 },
                  data: {
                    stepKind: 'thought',
                    question: '执行面板FailClosed',
                    archived: opts.archived,
                  },
                },
                {
                  id: 'n-file-fc',
                  position: { x: 1200, y: 0 },
                  data: {
                    stepKind: 'file',
                    question: 'lost.pdf',
                    sourceOrigin: 'workspace-ref',
                    workspacePath: 'docs/lost.pdf',
                    workspacePathStatus: 'missing',
                    archived: opts.archived,
                  },
                },
                {
                  id: 'f-effort',
                  position: { x: 0, y: 400 },
                  data: {
                    kind: 'frame',
                    stepKind: 'frame',
                    question: '探索地图',
                    frameColor: 'blue',
                    frameCarry: true,
                    archived: opts.archived,
                  },
                },
                {
                  id: 'f-spec-draft',
                  position: { x: 400, y: 400 },
                  data: {
                    kind: 'frame',
                    stepKind: 'frame',
                    question: '规格草稿',
                    frameColor: 'green',
                    frameCarry: true,
                    archived: opts.archived,
                  },
                },
                {
                  id: 'f-spec-locked',
                  position: { x: 800, y: 400 },
                  data: {
                    kind: 'frame',
                    stepKind: 'frame',
                    question: '已锁定规格',
                    frameColor: 'green',
                    frameCarry: true,
                    archived: opts.archived,
                  },
                },
                {
                  id: 'work-item:SLICE-1',
                  position: { x: 1200, y: 400 },
                  data: {
                    stepKind: 'thought',
                    question: '切片 1',
                    archived: opts.archived,
                  },
                },
              ],
              edges: [],
            })!;
            const doneNode = graph.nodes.find((n) => n.id === 'n-done')!;
            if (demoRecord) {
              doneNode.data.record = {
                ...demoRecord,
                fixture: false,
                provenance: { ...demoRecord.provenance, fixture: false },
              };
            }
            const effortRegion = {
              kind: 'effort' as const,
              regionId: 'f-effort',
              slug: 'effort-1',
              workItemId: 'EFF-1',
              title: '探索地图',
              destination: '完成验证',
              totalCount: 1,
              resolvedCount: 0,
              frontierCount: 1,
              fogItems: [{ id: 'fog-1', text: '待澄清边界' }],
              outOfScopeItems: [],
              decisionsSoFar: [],
              handedOffSpecs: [],
            };
            const specDraftRegion = {
              kind: 'spec' as const,
              regionId: 'f-spec-draft',
              slug: 'spec-draft-1',
              workItemId: 'SPEC-D1',
              title: '草稿规格',
              specState: 'draft' as const,
              totalCount: 0,
              resolvedCount: 0,
              frontierCount: 0,
              fogItems: [],
              outOfScopeItems: [],
            };
            const specLockedRegion = {
              kind: 'spec' as const,
              regionId: 'f-spec-locked',
              slug: 'spec-locked-1',
              workItemId: 'SPEC-L1',
              title: '锁定规格',
              specState: 'locked' as const,
              totalCount: 2,
              resolvedCount: 0,
              frontierCount: 1,
              fogItems: [],
              outOfScopeItems: [],
            };
            graph.nodes.find((n) => n.id === 'f-effort')!.data.phytoryRegion = effortRegion as never;
            graph.nodes.find((n) => n.id === 'f-spec-draft')!.data.phytoryRegion = specDraftRegion as never;
            graph.nodes.find((n) => n.id === 'f-spec-locked')!.data.phytoryRegion = specLockedRegion as never;

            const sliceItem = {
              id: 'SLICE-1',
              slug: 'slice-1',
              kind: 'slice' as const,
              title: '切片 1',
              state: 'done' as const,
              brakeStage: 'brake2' as const,
              relativePath: '.phytory/work/SLICE-1.md',
            };
            const briefRecord = {
              slug: 'brief-l1',
              relativePath: '.phytory/artifacts/deliveries/brief-l1.md',
              rawMarkdown: '# Delivery',
              signedOff: false,
              payload: {
                schema_version: 'delivery-brief/1',
                title: '交付摘要',
                target_kind: 'spec',
                target_id: 'SPEC-L1',
                brake_status: { brake1: 'pass', brake2: 'pass', brake2_rounds: 1 },
                git_delivery: { is_git_repo: false, base_branch: null, integration_branch: null },
                merge_danger: {
                  door_type: 'two-way',
                  rationale: 'ok',
                  rollback_plan: 'git revert',
                  blast_radius: {
                    summary: 'low',
                    engineering_consumers: [],
                    downstream_claims: [],
                    downstream_charts: [],
                    analysis_scripts: [],
                  },
                },
                summary: { view_kind: 'diff', headline: 'head', content: 'body', key_points: [] },
                evidence: { grade_s: [], grade_a: [], pointers: [] },
              },
            };
            usePhytoryReviewDeliveryStore.setState({
              briefsBySlug: { 'brief-l1': briefRecord as never },
              latestBriefSlugByTarget: { 'SPEC-L1': 'brief-l1' },
              reviewsByTarget: {},
            });
            doneNode.data.phytoryPinnedArtifactPath = briefRecord.relativePath;

            const execKey = executionKey('proj-i2', 'n-exec-fc');
            const execView = {
              execution: {
                projectId: 'proj-i2',
                nodeId: 'n-exec-fc',
                attemptId: 'att-1',
                sessionId: 'sess-1',
                requestId: 'n-exec-fc',
                userMessageId: 'u-1',
                startedAt: '2026-12-02T00:00:00Z',
                delivery: 'accepted',
                observation: 'active',
                turn: 1,
                turnSeq: 1,
                task: { taskId: 't-1', protocol: 'investigation.v1', maxCalls: 3, deadlineMs: 30000, datasetVersion: 'v1' },
                taskStatus: { status: 'active', calls: 1, taskId: 't-1', sessionId: 'sess-1', requestId: 'n-exec-fc' },
              },
              host: {},
              observation: { sessionId: 'sess-1', userMessageId: 'u-1', status: 'active', turn: { requestId: 'n-exec-fc', userMessageId: 'u-1', turn: 1, startSeq: 1, tools: [] }, approvals: [] },
            };
            useCanvasExecutions.setState({ views: { [execKey]: execView as never } });
            useWorkbench.setState({
              ready: true,
              source: 'project',
              projectId: 'proj-i2',
              phytoryWorkspaceId: 'ws-i2',
              phytorySnapshot: { initialized: true, workspaceId: 'ws-i2', workItems: [sliceItem], edges: [], regions: [], artifacts: [], frontierIds: ['SLICE-1'] } as never,
              selectedId: 'n-done',
              selectedIds: ['n-done'],
              readOnly: opts.readOnly,
              recordPresentation: opts.recordPresentation,
              switchingProject: opts.switchingProject,
              sessionProbe: { 'sess-ahead-1': { turns: 4, imported: 1, at: 1000 } },
              nodes: graph.nodes,
              edges: graph.edges,
              viewport: { x: 0, y: 0, zoom: 1 },
            });

            const execInit = useCanvasExecutions.getInitialState();
            const prevExecViews = execInit.views;
            const init = useWorkbench.getInitialState();
            const prev = { ...init };
            const revInit = usePhytoryReviewDeliveryStore.getInitialState();
            const prevRev = { ...revInit };
            try {
              execInit.views = { [execKey]: execView as never };
              revInit.briefsBySlug = { 'brief-l1': briefRecord as never };
              revInit.latestBriefSlugByTarget = { 'SPEC-L1': 'brief-l1' };
              Object.assign(init, useWorkbench.getState());

              const wrap = (el: React.ReactElement) => renderToString(
                React.createElement(
                  ReactFlowProvider,
                  null,
                  React.createElement(
                    CanvasSemanticContextsProvider,
                    { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                    el,
                  ),
                ),
              );

              const sentNode = graph.nodes.find((n) => n.id === 'n-sent')!;
              const effortNode = graph.nodes.find((n) => n.id === 'f-effort')!;
              const specDraftNode = graph.nodes.find((n) => n.id === 'f-spec-draft')!;
              const specLockedNode = graph.nodes.find((n) => n.id === 'f-spec-locked')!;
              const fileNode = graph.nodes.find((n) => n.id === 'n-file-fc')!;

              const thoughtSentHtml = wrap(React.createElement(ThoughtNodeCard, { id: 'n-sent', data: sentNode.data as never, selected: true }));
              const thoughtCompletedHtml = wrap(React.createElement(ThoughtNodeCard, { id: 'n-done', data: doneNode.data as never, selected: true }));
              const thoughtFullscreenAnswerHtml = wrap(React.createElement(ResearchAnswerExcerpt, { sourceNodeId: 'n-done', response: doneNode.data.response }));
              const questionsHtml = wrap(React.createElement(ResearchCanvasQuestions, { nodeId: 'n-done' }));
              const effortHtml = wrap(React.createElement(FrameNodeCard, { id: 'f-effort', data: effortNode.data as never, selected: true }));
              const specDraftHtml = wrap(React.createElement(FrameNodeCard, { id: 'f-spec-draft', data: specDraftNode.data as never, selected: true }));
              const specLockedHtml = wrap(React.createElement(FrameNodeCard, { id: 'f-spec-locked', data: specLockedNode.data as never, selected: true }));
              const wayfinderToSpecHtml = wrap(React.createElement(WayfinderToSpecInlinePanel, { region: effortRegion as never, onClose: () => {} }));
              const specExecHtml = wrap(React.createElement(SpecExecutionBar, { region: specLockedRegion as never }));
              const specReviewHtml = wrap(React.createElement(SpecReviewDeliveryPanel, { region: specLockedRegion as never, activeRun: null }));
              const sliceReviewHtml = wrap(React.createElement(SliceReviewDeliveryPanel, { item: sliceItem as never, readOnly: false }));

              let deliveryDrawerPinPresent = false;
              const CaptureDeliveryDrawer = () => {
                const drawerEl = DeliveryBriefDrawerPanel({ node: doneNode as never, workspaceId: 'ws-i2' }) as unknown as React.ReactElement<{ children?: React.ReactElement<{ onPinToCanvas?: unknown }> }>;
                deliveryDrawerPinPresent = Boolean(drawerEl?.props?.children?.props?.onPinToCanvas);
                return null;
              };
              wrap(React.createElement(CaptureDeliveryDrawer));

              const inspectorFailClosedHtml = wrap(React.createElement(InspectorPanel, { onClose: () => {}, readOnly: false }));
              useWorkbench.setState({ selectedId: 'n-exec-fc', selectedIds: ['n-exec-fc'] });
              init.selectedId = 'n-exec-fc';
              init.selectedIds = ['n-exec-fc'];
              const execPanelFailClosedHtml = wrap(React.createElement(CanvasExecutionPanel, { readOnly: false }));
              const chartSummaryFailClosedHtml = wrap(React.createElement(AnalysisChartSummaryBar, { nodeId: 'n-done', charts: doneNode.data.analysisCharts!, readOnly: false }));
              const readerFailClosedHtml = wrap(React.createElement(SourceReaderPanel, {
                node: fileNode as never,
                mode: 'drawer',
                highlight: null,
                projectId: 'proj-i2',
                readOnly: false,
                workspaceId: 'ws-i2',
                onSetMode: () => {},
                onClose: () => {},
                onClearHighlight: () => {},
              }));

              return {
                thoughtSentHtml,
                thoughtCompletedHtml,
                thoughtFullscreenAnswerHtml,
                questionsHtml,
                effortHtml,
                specDraftHtml,
                specLockedHtml,
                wayfinderToSpecHtml,
                specExecHtml,
                specReviewHtml,
                sliceReviewHtml,
                deliveryDrawerPinPresent,
                inspectorFailClosedHtml,
                execPanelFailClosedHtml,
                chartSummaryFailClosedHtml,
                readerFailClosedHtml,
              };
            } finally {
              execInit.views = prevExecViews;
              Object.assign(revInit, prevRev);
              Object.assign(init, prev);
            }
          };

          const cards = {
            writable: runCardCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: false }),
            readOnly: runCardCase({ readOnly: true, recordPresentation: false, switchingProject: false, archived: false }),
            presentation: runCardCase({ readOnly: false, recordPresentation: true, switchingProject: false, archived: false }),
            switchingProject: runCardCase({ readOnly: false, recordPresentation: false, switchingProject: true, archived: false }),
            archived: runCardCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: true }),
          };

          return { cards };
        } finally {
          clearDomainExtensions();
        }
      }
    `,
  });

  try {
    const out = harness.exports.runIteration2Probes();
    // Writable baseline sanity (ADR-0030: answer excerpt lives in drawer & fullscreen modal, not dynamically injected on ThoughtNodeCard face)
    assert.match(out.cards.writable.thoughtSentHtml, /data-request-import=""/);
    assert.doesNotMatch(out.cards.writable.thoughtCompletedHtml, /data-research-answer-excerpt|摘录回答原文/);
    assert.match(out.cards.writable.thoughtCompletedHtml, /摘整张图/);
    assert.match(out.cards.writable.thoughtFullscreenAnswerHtml, /data-research-answer-excerpt=""/);
    assert.match(out.cards.writable.questionsHtml, /data-research-canvas-question-key="q-iter2"/);
    assert.match(out.cards.writable.effortHtml, /data-wayfinder-to-spec-open="effort-1"/);
    assert.match(out.cards.writable.effortHtml, /data-fog-graduate="fog-1"/);
    assert.match(out.cards.writable.specDraftHtml, /data-spec-seam-input="spec-draft-1"/);
    assert.match(out.cards.writable.specLockedHtml, /data-spec-open-to-tickets="spec-locked-1"/);
    assert.match(out.cards.writable.specLockedHtml, /data-exec-start-spec="spec-locked-1"/);
    assert.match(out.cards.writable.specLockedHtml, /data-brake2-run="spec-locked-1"/);
    assert.equal(out.cards.writable.deliveryDrawerPinPresent, true);

    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      const c = out.cards[key];
      assert.doesNotMatch(c.thoughtSentHtml, /data-request-import/, `${key} ThoughtNodeCard leaked data-request-import`);
      assert.doesNotMatch(c.thoughtCompletedHtml, /data-research-answer-excerpt|摘录回答原文|摘整张图/, `${key} ThoughtNodeCard expanded leaked excerpt`);
      assert.equal(c.thoughtFullscreenAnswerHtml, '', `${key} fullscreen ResearchAnswerExcerpt must render empty`);
      assert.match(c.questionsHtml, /<button\b(?=[^>]*data-research-canvas-question-key="q-iter2")(?=[^>]*\bdisabled\b)/, `${key} ResearchCanvasQuestions button not disabled`);
      assert.doesNotMatch(c.effortHtml, /data-wayfinder-to-spec-open|data-fog-graduate|data-fog-out-of-scope/, `${key} FrameNodeCard effort leaked controls`);
      assert.doesNotMatch(c.specDraftHtml, /data-spec-seam-input|data-spec-confirm-lock/, `${key} FrameNodeCard spec draft leaked controls`);
      assert.doesNotMatch(c.specLockedHtml, /data-spec-open-to-tickets|data-spec-implement-all|data-exec-start-spec|data-brake2-run/, `${key} FrameNodeCard spec locked leaked controls`);
      assert.equal(c.wayfinderToSpecHtml, '', `${key} WayfinderToSpecInlinePanel must render empty`);
      assert.doesNotMatch(c.specExecHtml, /data-exec-start-spec/, `${key} SpecExecutionBar leaked start`);
      assert.doesNotMatch(c.specReviewHtml, /data-brake2-run/, `${key} SpecReviewDeliveryPanel leaked brake2`);
      assert.doesNotMatch(c.sliceReviewHtml, /data-slice-run-brake2/, `${key} SliceReviewDeliveryPanel leaked brake2`);
      assert.equal(c.deliveryDrawerPinPresent, false, `${key} DeliveryBriefDrawerPanel must omit onPinToCanvas`);
    }

    // Fail-closed readOnly={false} prop when store.readOnly === true
    assert.match(out.cards.readOnly.inspectorFailClosedHtml, /<button\b(?=[^>]*data-inspector-check="")(?=[^>]*\bdisabled\b)/);
    assert.doesNotMatch(out.cards.readOnly.execPanelFailClosedHtml, /data-canvas-panel-new-branch/);
    assert.doesNotMatch(out.cards.readOnly.chartSummaryFailClosedHtml, /data-chart-extract-viewer-btn|data-chart-extract-single-btn/);
    assert.doesNotMatch(out.cards.readOnly.readerFailClosedHtml, /data-reader-subbar-relocate/);

  } finally {
    await harness.dispose();
  }
});

test('WorkItemNodeCard and child panels (WayfinderDecisionControls, PhytorySliceControls, TriageWorkPanel) enforce readOnly, presentation, switchingProject, and archived gating', async () => {
  const harness = await loadTsxHarness<{
    renderWorkItemCases: () => Record<string, {
      decisionHtml: string;
      sliceHtml: string;
      triageHtml: string;
      triageFailClosedHtml: string;
      decisionFailClosedHtml: string;
      sliceFailClosedHtml: string;
    }>;
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { WorkItemNodeCard } from '../canvas/nodes/WorkItemNodeCard.tsx';
      import { WayfinderDecisionControls } from '../canvas/WayfinderDecisionControls.tsx';
      import { PhytorySliceControls } from '../canvas/PhytorySliceControls.tsx';
      import { TriageWorkPanel } from '../canvas/TriageWorkPanel.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';

      export function renderWorkItemCases() {
        const makeCase = (opts: { readOnly: boolean; presentation: boolean; switchingProject: boolean; archived: boolean }) => {
          const graph = decodeGraph({
            nodes: [
              { id: 'wi-dec', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: '决策票', archived: opts.archived } },
              { id: 'wi-slice', position: { x: 400, y: 0 }, data: { stepKind: 'thought', question: '切片', archived: opts.archived } },
              { id: 'wi-triage', position: { x: 800, y: 0 }, data: { stepKind: 'thought', question: '接诊单', archived: opts.archived } },
            ],
            edges: [],
          })!;

          const decItem = {
            id: 'DEC-1',
            kind: 'decision' as const,
            domain: 'workflow' as const,
            state: 'open' as const,
            title: '决策标题',
            body: '决策正文',
            relativePath: '.phytory/work/DEC-1.md',
            etag: 'etag-dec-1',
            decisionType: 'research' as const,
            executionMode: 'afk' as const,
            researchPath: '.phytory/work/research-dec-1.md',
          };
          const sliceItem = {
            id: 'SLICE-1',
            kind: 'slice' as const,
            domain: 'workflow' as const,
            state: 'open' as const,
            title: '切片标题',
            body: '切片正文',
            relativePath: '.phytory/work/SLICE-1.md',
            etag: 'etag-slice-1',
            slicePattern: 'vertical' as const,
          };
          const triageItem = {
            id: 'TRIAGE-1',
            kind: 'triage' as const,
            domain: 'workflow' as const,
            state: 'ready-for-agent' as const,
            title: '接诊单标题',
            body: '接诊单正文',
            relativePath: '.phytory/work/TRIAGE-1.md',
            etag: 'etag-triage-1',
            triageMeta: { category: 'enhancement' as const, closed: false },
          };
          const linkedArt = {
            id: 'art-dec-1',
            category: 'deliveries' as const,
            packId: null,
            title: '交付物 1',
            relativePath: '.phytory/artifacts/deliveries/art-dec-1.md',
            workItemIds: ['DEC-1'],
            mtimeMs: 1,
          };

          graph.nodes[0].data.workItemProjection = {
            item: decItem as never,
            blockers: [],
            isFrontier: true,
            isAttention: false,
            linkedArtifacts: [linkedArt as never],
          };
          graph.nodes[1].data.workItemProjection = {
            item: sliceItem as never,
            blockers: [],
            isFrontier: true,
            isAttention: false,
            linkedArtifacts: [],
          };
          graph.nodes[2].data.workItemProjection = {
            item: triageItem as never,
            blockers: [],
            isFrontier: true,
            isAttention: false,
            linkedArtifacts: [],
          };

          const conflicts = {
            'DEC-1': {
              workItemId: 'DEC-1',
              relativePath: '.phytory/work/DEC-1.md',
              diskTitle: 'Disk',
              diskBody: 'Disk body',
              localTitle: 'Local',
              localBody: 'Local body',
              detectedAt: '2026-12-02T00:00:00Z',
            },
          };

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-wi',
            phytoryWorkspaceId: 'ws-wi',
            phytorySnapshot: { initialized: true, workspaceId: 'ws-wi', workItems: [decItem, sliceItem, triageItem], edges: [], regions: [], artifacts: [linkedArt] } as never,
            workItemConflicts: conflicts as never,
            readOnly: opts.readOnly,
            recordPresentation: opts.recordPresentation,
            switchingProject: opts.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            viewport: { x: 0, y: 0, zoom: 1 },
          });

          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            const wrap = (el: React.ReactElement) => renderToString(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(
                  CanvasSemanticContextsProvider,
                  { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                  el,
                ),
              ),
            );
            return {
              decisionHtml: wrap(React.createElement(WorkItemNodeCard, { id: 'wi-dec', data: graph.nodes[0].data as never, selected: false })),
              sliceHtml: wrap(React.createElement(WorkItemNodeCard, { id: 'wi-slice', data: graph.nodes[1].data as never, selected: false })),
              triageHtml: wrap(React.createElement(WorkItemNodeCard, { id: 'wi-triage', data: graph.nodes[2].data as never, selected: false })),
              decisionFailClosedHtml: wrap(React.createElement(WayfinderDecisionControls, {
                nodeId: 'wi-dec',
                item: decItem as never,
                readOnly: false,
              })),
              sliceFailClosedHtml: wrap(React.createElement(PhytorySliceControls, {
                nodeId: 'wi-slice',
                item: sliceItem as never,
                isBlocked: false,
                isFrontier: true,
                readOnly: false,
              })),
              triageFailClosedHtml: wrap(React.createElement(TriageWorkPanel, {
                nodeId: 'wi-triage',
                item: triageItem as never,
                readOnly: false,
                missingBriefHint: '缺少结构化 Brief',
                onDismissMissingBriefHint: () => {},
              })),
            };
          } finally {
            Object.assign(init, prev);
          }
        };

        return {
          writable: makeCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: false }),
          readOnly: makeCase({ readOnly: true, recordPresentation: false, switchingProject: false, archived: false }),
          presentation: makeCase({ readOnly: false, recordPresentation: true, switchingProject: false, archived: false }),
          switchingProject: makeCase({ readOnly: false, recordPresentation: false, switchingProject: true, archived: false }),
          archived: makeCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: true }),
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderWorkItemCases();
    // Writable baseline sanity checks
    assert.match(out.writable.decisionHtml, /data-work-state-select="DEC-1"/);
    assert.match(out.writable.decisionHtml, /data-work-claim-btn="DEC-1"/);
    assert.match(out.writable.decisionHtml, /data-pin-artifact=/);
    assert.match(out.writable.decisionHtml, /data-conflict-action="adopt-disk"/);
    assert.match(out.writable.decisionHtml, /data-conflict-action="overwrite-local"/);
    assert.match(out.writable.decisionHtml, /data-decision-dispatch-research="DEC-1"/);
    assert.match(out.writable.decisionHtml, /data-decision-open-research="DEC-1"/);
    assert.match(out.writable.decisionHtml, /折叠工作项卡片/);
    assert.match(out.writable.sliceHtml, /data-slice-implement="SLICE-1"/);
    assert.match(out.writable.triageHtml, /data-triage-open-workflow="TRIAGE-1"/);
    assert.match(out.writable.triageHtml, /data-triage-exit="implement"/);
    assert.match(out.writable.triageFailClosedHtml, /data-triage-fill-brief="TRIAGE-1"/);

    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      const c = out[key];
      assert.doesNotMatch(
        c.decisionHtml,
        /data-work-state-select|data-work-claim-btn|data-pin-artifact|data-conflict-action="adopt-disk"|data-conflict-action="overwrite-local"|data-decision-dispatch-research|data-decision-claim-fresh|data-decision-open-research|折叠工作项卡片|展开工作项卡片/,
        `${key} WorkItemNodeCard (decision) leaked mutating or host controls`,
      );
      assert.match(c.decisionHtml, /data-conflict-action="toggle-diff"/, `${key} WorkItemNodeCard must preserve read-only diff inspection`);
      assert.doesNotMatch(
        c.sliceHtml,
        /data-work-state-select|data-work-claim-btn|data-slice-implement/,
        `${key} WorkItemNodeCard (slice) leaked mutating controls`,
      );
      assert.doesNotMatch(
        c.triageHtml,
        /data-work-state-select|data-work-claim-btn|data-triage-open-workflow|data-triage-exit/,
        `${key} WorkItemNodeCard (triage) leaked mutating controls`,
      );
      assert.doesNotMatch(
        c.decisionFailClosedHtml,
        /data-decision-dispatch-research|data-decision-claim-fresh|data-decision-open-research/,
        `${key} WayfinderDecisionControls failed open when readOnly={false}`,
      );
      assert.doesNotMatch(
        c.sliceFailClosedHtml,
        /data-slice-implement/,
        `${key} PhytorySliceControls failed open when readOnly={false}`,
      );
      assert.doesNotMatch(
        c.triageFailClosedHtml,
        /data-triage-fill-brief|data-triage-dismiss-brief-hint|data-triage-open-workflow|data-triage-exit/,
        `${key} TriageWorkPanel failed open when readOnly={false}`,
      );
    }
  } finally {
    await harness.dispose();
  }
});

test('ParadigmNodeCard and CanvasDraftNodeCard enforce readOnly, presentation, switchingProject, and archived gating', async () => {
  const harness = await loadTsxHarness<{
    renderParadigmAndDraft: () => Record<string, {
      paradigmHtml: string;
      draftHtml: string;
    }>;
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { ParadigmNodeCard } from '../canvas/nodes/ParadigmNodeCard.tsx';
      import { CanvasDraftNodeCard } from '../canvas/CanvasDraftNodeCard.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';

      export function renderParadigmAndDraft() {
        const now = '2026-12-02T12:00:00.000Z';
        const makeCase = (opts: { readOnly: boolean; presentation: boolean; switchingProject: boolean; archived: boolean }) => {
          const graph = decodeGraph({
            nodes: [
              {
                id: 'p-1',
                position: { x: 0, y: 0 },
                data: {
                  stepKind: 'prompt',
                  question: '步骤标题',
                  instruction: '步骤指令',
                  archived: opts.archived,
                },
              },
              {
                id: 'd-src',
                position: { x: 200, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '原调查',
                  response: '结论',
                  archived: false,
                },
              },
              {
                id: 'd-1',
                position: { x: 400, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '草稿问题',
                  dshOverridePrompt: '覆盖提示词',
                  archived: opts.archived,
                  questionDraft: {
                    version: 1,
                    requestId: 'd-1',
                    projectId: 'proj-pd',
                    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                    question: '草稿问题',
                    intent: 'branch',
                    branchParentNodeId: 'd-src',
                    sourceNodeIds: ['d-src'],
                    sourceSnapshots: [],
                    contextText: '草稿问题',
                    researchRevision: {
                      version: 1,
                      projectId: 'proj-pd',
                      nodeId: 'd-src',
                      taskId: 'task-1',
                      attemptId: 'att-1',
                      sessionId: 'sess-1',
                      requestId: 'd-src',
                      at: now,
                      verification: { sourceNodeId: 'd-src', gap: 'gap-1', statement: '核验结论' },
                    },
                    createdAt: now,
                    updatedAt: now,
                  },
                },
              },
            ],
            edges: [],
          })!;
          graph.nodes[2].data.dshOverridePrompt = '覆盖提示词';
          graph.nodes[2].data.questionDraft!.researchRevision = {
            version: 1,
            projectId: 'proj-pd',
            nodeId: 'd-src',
            taskId: 'task-1',
            attemptId: 'att-1',
            sessionId: 'sess-1',
            requestId: 'd-src',
            at: now,
            verification: { sourceNodeId: 'd-src', gap: 'gap-1', statement: '核验结论' },
          };

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-pd',
            readOnly: opts.readOnly,
            recordPresentation: opts.recordPresentation,
            switchingProject: opts.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            viewport: { x: 0, y: 0, zoom: 1 },
          });
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            const wrap = (el: React.ReactElement) => renderToString(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(
                  CanvasSemanticContextsProvider,
                  { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                  el,
                ),
              ),
            );
            return {
              paradigmHtml: wrap(React.createElement(ParadigmNodeCard, { id: 'p-1', data: graph.nodes[0].data as never, selected: false })),
              draftHtml: wrap(React.createElement(CanvasDraftNodeCard, { id: 'd-1', data: graph.nodes[2].data as never, selected: false })),
            };
          } finally {
            Object.assign(init, prev);
          }
        };

        return {
          writable: makeCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: false }),
          readOnly: makeCase({ readOnly: true, recordPresentation: false, switchingProject: false, archived: false }),
          presentation: makeCase({ readOnly: false, recordPresentation: true, switchingProject: false, archived: false }),
          switchingProject: makeCase({ readOnly: false, recordPresentation: false, switchingProject: true, archived: false }),
          archived: makeCase({ readOnly: false, recordPresentation: false, switchingProject: false, archived: true }),
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderParadigmAndDraft();
    // Writable baseline sanity
    assert.match(out.writable.paradigmHtml, /class="wb-kind-switch/);
    assert.match(out.writable.paradigmHtml, /aria-label="删除节点"/);
    assert.match(out.writable.paradigmHtml, /<input[^>]*class="wb-paradigm-title[^>]*>/);
    assert.doesNotMatch(out.writable.paradigmHtml, /<input[^>]*class="wb-paradigm-title[^>]*\b(disabled|readonly)\b/);
    assert.match(out.writable.draftHtml, /aria-label="移除未发送卡片"/);
    assert.match(out.writable.draftHtml, /data-draft-retry-channel-strip="d-1"/);
    assert.match(out.writable.draftHtml, /data-verification-reprepare=""/);

    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      const c = out[key];
      assert.doesNotMatch(c.paradigmHtml, /wb-kind-switch/, `${key} ParadigmNodeCard leaked kind switch`);
      assert.match(
        c.paradigmHtml,
        /<input\b(?=[^>]*class="wb-paradigm-title)(?=[^>]*\bdisabled\b)/,
        `${key} ParadigmNodeCard title input must be disabled`,
      );
      assert.match(
        c.paradigmHtml,
        /<textarea\b(?=[^>]*class="wb-paradigm-instruction)(?=[^>]*\bdisabled\b)/,
        `${key} ParadigmNodeCard instruction textarea must be disabled`,
      );
      if (key === 'archived') {
        assert.match(c.paradigmHtml, /aria-label="删除节点"/, 'archived ParadigmNodeCard on writable canvas keeps delete');
      } else {
        assert.doesNotMatch(c.paradigmHtml, /aria-label="删除节点"/, `${key} ParadigmNodeCard leaked delete button`);
      }

      assert.doesNotMatch(
        c.draftHtml,
        /移除未发送卡片|data-draft-retry-channel-strip|data-verification-reprepare/,
        `${key} CanvasDraftNodeCard leaked delete/retry/recovery controls`,
      );
    }
  } finally {
    await harness.dispose();
  }
});


test('CanvasToolbar enforces readOnly, recordPresentation, and switchingProject gating', async () => {
  const harness = await loadTsxHarness<{
    runToolbarProbes: () => Record<string, { html: string }>;
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { CanvasToolbar } from '../canvas/CanvasToolbar.tsx';

      export function runToolbarProbes() {
        const modes = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false },
          { key: 'recordPresentation', readOnly: false, recordPresentation: true, switchingProject: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true },
        ] as const;
        const out: Record<string, { html: string }> = {};
        for (const opts of modes) {
          const graph = decodeGraph({
            nodes: [
              { id: 't-1', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Q1' } },
              { id: 't-2', position: { x: 200, y: 0 }, data: { stepKind: 'thought', question: 'Q2' } },
            ],
            edges: [],
          })!;
          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-tb',
            phytoryWorkspaceId: 'ws-tb',
            phytorySnapshot: { initialized: true, workspaceId: 'ws-tb', workItems: [], edges: [], regions: [], artifacts: [] } as never,
            hiddenWorkItemIds: ['WI-HIDDEN-1'],
            readOnly: opts.readOnly,
            recordPresentation: opts.recordPresentation,
            switchingProject: opts.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            history: {
              undoStack: [{ nodes: graph.nodes, edges: graph.edges }],
              redoStack: [{ nodes: graph.nodes, edges: graph.edges }],
            },
          });
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            out[opts.key] = {
              html: renderToString(React.createElement(CanvasToolbar, {
                lineageActive: false,
                onToggleLineage: () => {},
                onNewQuestion: () => {},
                onImportMaterials: () => {},
                onQuickSearch: () => {},
              })),
            };
          } finally {
            Object.assign(init, prev);
          }
        }
        return out;
      }
    `,
  });

  try {
    const out = harness.exports.runToolbarProbes();
    assert.match(out.writable.html, /<button\b(?=[^>]*data-workbench-action="undo")(?![^>]*\bdisabled\b)/);
    assert.match(out.writable.html, /<button\b(?=[^>]*data-workbench-action="redo")(?![^>]*\bdisabled\b)/);
    assert.match(out.writable.html, /<button\b(?=[^>]*data-workbench-action="layout")(?![^>]*\bdisabled\b)/);
    assert.match(out.writable.html, /data-canvas-new-question=""/);
    assert.match(out.writable.html, /data-canvas-new-triage=""/);
    assert.match(out.writable.html, /data-toolbar-more-trigger=""/);

    for (const key of CANVAS_LOCK_MODES) {
      const html = out[key].html;
      assert.match(html, /<button\b(?=[^>]*data-workbench-action="undo")(?=[^>]*\bdisabled\b)/, `${key} CanvasToolbar undo must be disabled`);
      assert.match(html, /<button\b(?=[^>]*data-workbench-action="redo")(?=[^>]*\bdisabled\b)/, `${key} CanvasToolbar redo must be disabled`);
      assert.match(html, /<button\b(?=[^>]*data-workbench-action="layout")(?=[^>]*\bdisabled\b)/, `${key} CanvasToolbar layout must be disabled`);
      assert.doesNotMatch(
        html,
        /data-canvas-new-question|data-research-materials-trigger|data-canvas-new-triage|data-canvas-default-channel-group|data-toolbar-more-trigger/,
        `${key} CanvasToolbar leaked mutating controls`,
      );
    }
  } finally {
    await harness.dispose();
  }
});

test('PhytoryRouterCard, DraftPerspectiveForkBar, PhaseBoundaryBar, and CanvasComposedViewCard ExtensionBlock fail closed across modes', async () => {
  const harness = await loadTsxHarness<{
    runDefenseInDepthProbes: () => {
      routerHtmls: Record<string, string>;
      forkBarHtmls: Record<string, string>;
      phaseBoundaryHtml: Record<string, string>;
      extensionReadOnlySeen: Record<string, boolean>;
    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { PhytoryRouterCard } from '../canvas/PhytoryRouterCard.tsx';
      import { DraftPerspectiveForkBar } from '../academic/DraftPerspectiveForkBar.tsx';
      import { PhaseBoundaryBar } from '../canvas/PhaseBoundaryBar.tsx';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { registerDomainExtension, clearDomainExtensions } from '../lib/domain-extensions.ts';

      export function runDefenseInDepthProbes() {
        const seenExtReadOnly: Record<string, boolean> = {};
        let currentCaseKey = 'writable';
        registerDomainExtension({
          id: 'did-ext',
          composedViewBlocks: [{
            extensionType: 'probe-block',
            label: 'Probe Block',
            component: (props: { readOnly?: boolean }) => {
              seenExtReadOnly[currentCaseKey] = Boolean(props.readOnly);
              return React.createElement('div', { 'data-probe-ext-ro': String(Boolean(props.readOnly)) }, 'ext');
            },
          }],
        });

        try {
          const routeCard = {
            schema_version: 'phytory-route/1',
            summary: '路由',
            entries: [{
              skill: 'research',
              role: 'research-action',
              actionKind: 'research-action',
              label: '调研',
              rationale: '补充',
              prefillPrompt: '查证',
              contextPointers: [],
            }],
          };

          const routerHtmls: Record<string, string> = {};
          const forkBarHtmls: Record<string, string> = {};
          const phaseBoundaryHtml: Record<string, string> = {};

          const cases = [
            { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
            { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
            { key: 'presentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
            { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
            { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
          ];

          for (const c of cases) {
            currentCaseKey = c.key;
            const graph = decodeGraph({
              nodes: [
                {
                  id: 'n-did-thought',
                  position: { x: 0, y: 0 },
                  data: {
                    stepKind: 'thought',
                    question: '/paper-draft @paper/draft.md',
                    response: '已生成 @paper/draft.md',
                    dshTurnState: 'completed',
                    archived: c.archived,
                  },
                },
                {
                  id: 'n-did-composed',
                  position: { x: 300, y: 0 },
                  data: {
                    stepKind: 'thought',
                    question: '扩展视图',
                    archived: c.archived,
                    canvasResearchView: {
                      version: 1,
                      projectId: 'proj-did',
                      ownerNodeId: 'n-did-thought',
                      viewId: 'view-did',
                      mode: 'static',
                      declarations: [{
                        nodeId: 'n-did-thought',
                        attemptId: 'att-1',
                        sessionId: 'sess-1',
                        requestId: 'n-did-thought',
                        userMessageId: 'u-1',
                        turn: 1,
                        turnSeq: 1,
                        callId: 'c-1',
                        callSeq: 1,
                        resultSeq: 2,
                        declaration: {
                          view_id: 'view-did',
                          layout: 'column',
                          components: [{ id: 'b-ext', kind: 'extension', extension_type: 'probe-block', source: { type: 'inline' }, title: 'Probe' }],
                        },
                      }],
                    },
                  },
                },
              ],
              edges: [],
            })!;

            useWorkbench.setState({
              ready: true,
              source: 'project',
              projectId: 'proj-did',
              readOnly: c.readOnly,
              recordPresentation: c.recordPresentation,
              switchingProject: c.switchingProject,
              nodes: graph.nodes,
              edges: graph.edges,
              viewport: { x: 0, y: 0, zoom: 1 },
            });
            const init = useWorkbench.getInitialState();
            const prev = { ...init };
            try {
              Object.assign(init, useWorkbench.getState());
              routerHtmls[c.key] = renderToString(React.createElement(PhytoryRouterCard, {
                nodeId: 'n-did-thought',
                card: routeCard as never,
                readOnly: false,
              }));

              forkBarHtmls[c.key] = renderToString(React.createElement(DraftPerspectiveForkBar, {
                nodeId: 'n-did-thought',
                data: graph.nodes[0].data as never,
                readOnly: false,
              }));

              phaseBoundaryHtml[c.key] = renderToString(React.createElement(PhaseBoundaryBar, {
                nodeId: 'n-did-thought',
                tokens: 100,
                visible: true,
              }));

              renderToString(React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(CanvasComposedViewCard, {
                  id: 'n-did-composed',
                  data: graph.nodes[1].data as never,
                  selected: false,
                }),
              ));
            } finally {
              Object.assign(init, prev);
            }
          }

          return {
            routerHtmls,
            forkBarHtmls,
            phaseBoundaryHtml,
            extensionReadOnlySeen: seenExtReadOnly,
          };
        } finally {
          clearDomainExtensions();
        }
      }
    `,
  });

  try {
    const out = harness.exports.runDefenseInDepthProbes();
    assert.match(out.routerHtmls.writable, /<button\b(?=[^>]*data-route-trigger="research")(?![^>]*\bdisabled\b)/, 'writable PhytoryRouterCard should be enabled');
    assert.match(out.forkBarHtmls.writable, /<button\b(?=[^>]*data-draft-fork-dimension="methods_stats")(?![^>]*\bdisabled\b)/, 'writable DraftPerspectiveForkBar should be enabled');
    assert.match(out.phaseBoundaryHtml.writable, /data-phase-boundary-bar="n-did-thought"/);
    assert.equal(out.extensionReadOnlySeen.writable, false, 'writable ExtensionBlock should receive readOnly=false');

    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      assert.match(out.routerHtmls[key], /<button\b(?=[^>]*data-route-trigger="research")(?=[^>]*\bdisabled\b)/, `${key} PhytoryRouterCard failed open when readOnly={false}`);
      assert.match(out.forkBarHtmls[key], /<button\b(?=[^>]*data-draft-fork-dimension="methods_stats")(?=[^>]*\bdisabled\b)/, `${key} DraftPerspectiveForkBar failed open when readOnly={false}`);
      assert.equal(out.phaseBoundaryHtml[key], '', `${key} PhaseBoundaryBar must render empty`);
      assert.equal(out.extensionReadOnlySeen[key], true, `${key} CanvasComposedViewCard ExtensionBlock must receive readOnly=true`);
    }
  } finally {
    await harness.dispose();
  }
});

test('RetroProposalCard gates proposal/secondary/glossary checkboxes, apply button, and syncReport across readOnly, presentation, switchingProject, and archived', async () => {
  const harness = await loadTsxHarness<{
    runRetroProbes: () => Record<string, string>;
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { RetroProposalCard } from '../canvas/RetroProposalCard.tsx';

      export function runRetroProbes() {
        const htmls: Record<string, string> = {};
        const cases = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'presentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
          { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
        ];

        const report = {
          schema_version: 'phytory-retro/1' as const,
          id: 'retro-gate-1',
          slug: 'gate-1',
          title: '复盘门禁测试',
          createdAt: '2026-12-02T00:00:00.000Z',
          freshReadOnly: true,
          isGitRepo: true,
          artifactPath: '.phytory/artifacts/retros/gate-1.md',
          logCount: 1,
          redaction: { redactedCount: 0, matches: [] },
          appliedIds: [],
          proposals: [
            {
              id: 'p-check',
              severity: 'critical' as const,
              kind: 'guardrail' as const,
              targetKind: 'check' as const,
              targetPath: '.phytory/checks/c.json',
              title: '检查条目',
              rationale: '门禁',
              beforeContent: '',
              afterContent: '{}\\n',
              diff: { addedCount: 1, removedCount: 0, lines: [{ kind: 'added' as const, text: '{}' }] },
              checked: false,
              applied: false,
              requiresSecondaryConfirmation: false,
              secondaryConfirmed: false,
            },
            {
              id: 'p-hook',
              severity: 'low' as const,
              kind: 'git-hook' as const,
              targetKind: 'git-hook' as const,
              targetPath: '.git/hooks/pre-commit',
              title: '钩子条目',
              rationale: '二次确认',
              beforeContent: '',
              afterContent: 'exit 0\\n',
              diff: { addedCount: 1, removedCount: 0, lines: [{ kind: 'added' as const, text: 'exit 0' }] },
              checked: false,
              applied: false,
              requiresSecondaryConfirmation: true,
              secondaryConfirmed: false,
            },
          ],
        };

        for (const c of cases) {
          const graph = decodeGraph({
            nodes: [{
              id: 'retro:gate-1',
              position: { x: 0, y: 0 },
              data: { stepKind: 'note', question: '复盘', archived: c.archived },
            }],
            edges: [],
          })!;
          graph.nodes[0].data.retroProposal = { workspaceId: 'ws-retro', report };

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-retro',
            phytoryWorkspaceId: 'ws-retro',
            readOnly: c.readOnly,
            recordPresentation: c.recordPresentation,
            switchingProject: c.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
          });
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            htmls[c.key] = renderToString(React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(RetroProposalCard, {
                id: 'retro:gate-1',
                data: graph.nodes[0].data as never,
                selected: false,
              }),
            ));
          } finally {
            Object.assign(init, prev);
          }
        }
        return htmls;
      }
    `,
  });

  try {
    const htmls = harness.exports.runRetroProbes();
    assert.match(htmls.writable, /<input\b(?=[^>]*data-retro-proposal-check="p-check")(?![^>]*\bdisabled\b)/, 'writable RetroProposalCard check should be enabled');
    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      assert.match(htmls[key], /<input\b(?=[^>]*data-retro-proposal-check="p-check")(?=[^>]*\bdisabled\b)/, `${key} RetroProposalCard check must be disabled`);
      assert.match(htmls[key], /<input\b(?=[^>]*data-retro-secondary-confirm="p-hook")(?=[^>]*\bdisabled\b)/, `${key} RetroProposalCard secondary confirm must be disabled`);
      assert.match(htmls[key], /<button\b(?=[^>]*data-retro-apply-btn="")(?=[^>]*\bdisabled\b)/, `${key} RetroProposalCard apply button must be disabled`);
    }
  } finally {
    await harness.dispose();
  }
});


test('CanvasComposedViewCard and CanvasViewComparison block mutations on archived nodes and readOnly/recordPresentation/switchingProject modes', async () => {
  const harness = await loadTsxHarness<{
    runComposedArchivedProbes: () => {
      cardHtmls: Record<string, string>;
      standaloneComparisonHtmls: Record<string, string>;

    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { canvasViewNodeId } from '../lib/canvas-composed-view.ts';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { CanvasViewComparison } from '../canvas/CanvasViewComparison.tsx';

      export function runComposedArchivedProbes() {
        const cvId = canvasViewNodeId('req-cv', 'view-cv');
        const makeView = () => ({
          version: 1 as const,
          projectId: 'proj-cv',
          ownerNodeId: 'req-cv',
          viewId: 'view-cv',
          mode: 'live' as const,
          declarations: [{
            nodeId: 'req-cv',
            attemptId: 'att-cv-1',
            sessionId: 'sess-cv-1',
            requestId: 'req-cv',
            userMessageId: 'u-cv-1',
            turn: 1,
            turnSeq: 1,
            callId: 'call-cv-1',
            callSeq: 1,
            resultSeq: 2,
            declaration: {
              view_id: 'view-cv',
              layout: 'column' as const,
              components: [{ id: 'answer', kind: 'answer' as const, source: { type: 'verification' as const } }],
            },
          }],
        });

        const cases = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'presentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
          { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
        ];

        const cardHtmls: Record<string, string> = {};
        const standaloneComparisonHtmls: Record<string, string> = {};

        for (const c of cases) {
          const view = makeView();
          const graph = decodeGraph({
            nodes: [
              {
                id: 'req-cv',
                position: { x: 0, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '原请求',
                  response: '已完成',
                  answeredByNodeId: 'ans-cv',
                  questionDraft: {
                    version: 1,
                    requestId: 'req-cv',
                    projectId: 'proj-cv',
                    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                    question: '原请求',
                    intent: 'root',
                    sourceNodeIds: [],
                    sourceSnapshots: [],
                    contextText: '原请求',
                    createdAt: '2026-12-02T00:00:00.000Z',
                    updatedAt: '2026-12-02T00:00:00.000Z',
                  },
                  canvasExecution: {
                    version: 1,
                    projectId: 'proj-cv',
                    nodeId: 'req-cv',
                    requestId: 'req-cv',
                    attemptId: 'att-cv-1',
                    sessionId: 'sess-cv-1',
                    userMessageId: 'u-cv-1',
                    turn: 1,
                    turnSeq: 1,
                    startedAt: '2026-12-02T00:00:00.000Z',
                    delivery: 'accepted',
                    observation: 'completed',
                  },
                },
              },
              {
                id: 'ans-cv',
                position: { x: 160, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '原请求',
                  response: '已接收原文',
                },
              },
              {
                id: cvId,
                position: { x: 320, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '动态组合视图',
                  archived: c.archived,
                  canvasResearchView: view,
                },
              },
            ],
            edges: [],
          })!;

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-cv',
            projectRecovery: null,
            readOnly: c.readOnly,
            recordPresentation: c.recordPresentation,
            switchingProject: c.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            viewport: { x: 0, y: 0, zoom: 1 },
          });
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            cardHtmls[c.key] = renderToString(React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(CanvasComposedViewCard, {
                id: cvId,
                data: graph.nodes[2].data as never,
                selected: false,
              }),
            ));
            standaloneComparisonHtmls[c.key] = renderToString(
              React.createElement(CanvasViewComparison, {
                nodeId: cvId,
                view,
              }),
            );
          } finally {
            Object.assign(init, prev);
          }
        }

        return { cardHtmls, standaloneComparisonHtmls };
      }
    `,
  });

  try {
    const out = harness.exports.runComposedArchivedProbes();
    assert.match(out.cardHtmls.writable, /aria-label="折叠节点"/);
    assert.match(out.cardHtmls.writable, /data-canvas-comparison-picker=""/);
    assert.match(out.cardHtmls.writable, /data-canvas-comparison-draft=""/);

    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      assert.doesNotMatch(out.cardHtmls[key], /aria-label="(折叠节点|展开节点)"/, `${key} CanvasComposedViewCard must omit collapse button`);
      assert.doesNotMatch(out.cardHtmls[key], /data-canvas-comparison-picker=/, `${key} CanvasComposedViewCard must omit comparison picker`);
      assert.doesNotMatch(out.cardHtmls[key], /data-canvas-comparison-draft=/, `${key} CanvasComposedViewCard must omit comparison draft button`);
      assert.doesNotMatch(out.standaloneComparisonHtmls[key], /data-canvas-comparison-picker=/, `${key} standalone CanvasViewComparison must omit comparison picker`);
      assert.doesNotMatch(out.standaloneComparisonHtmls[key], /data-canvas-comparison-draft=/, `${key} standalone CanvasViewComparison must omit comparison draft button`);
    }
  } finally {
    await harness.dispose();
  }
});

test('CanvasQuestionComposer gates save, send-now, create-project, and goal buffer writes across readOnly, presentation, switchingProject, and archived', async () => {
  const harness = await loadTsxHarness<{
    runComposerProbes: () => {
      htmls: Record<string, string>;
      createProjectHtmls: Record<string, string>;
    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { CanvasQuestionComposer } from '../canvas/CanvasQuestionComposer.tsx';

      export function runComposerProbes() {
        const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
        const mem = new Map<string, string>();
        (globalThis as { localStorage?: unknown }).localStorage = {
          getItem: (k: string) => mem.get(k) ?? null,
          setItem: (k: string, v: string) => { mem.set(k, String(v)); },
          removeItem: (k: string) => { mem.delete(k); },
          clear: () => { mem.clear(); },
        };

        const cases = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'presentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
          { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
        ];

        const htmls: Record<string, string> = {};
        const createProjectHtmls: Record<string, string> = {};

        try {
          for (const c of cases) {
            const graph = decodeGraph({
              nodes: [{
                id: 'draft-qc',
                position: { x: 0, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '待编辑问题',
                  archived: c.archived,
                  questionDraft: {
                    version: 1,
                    requestId: 'draft-qc',
                    projectId: 'proj-qc',
                    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                    question: '待编辑问题',
                    researchGoal: { text: '待编辑研究目标', maxCalls: 8, deadlineMs: 120000 },
                    intent: 'root',
                    sourceNodeIds: [],
                    sourceSnapshots: [],
                    contextText: '待编辑研究目标',
                    createdAt: '2026-12-02T00:00:00.000Z',
                    updatedAt: '2026-12-02T00:00:00.000Z',
                  },
                },
              }],
              edges: [],
            })!;

            useWorkbench.setState({
              ready: true,
              source: 'project',
              projectId: 'proj-qc',
              readOnly: c.readOnly,
              recordPresentation: c.recordPresentation,
              switchingProject: c.switchingProject,
              nodes: graph.nodes,
              edges: graph.edges,
              saveError: null,
            });
            const init = useWorkbench.getInitialState();
            const prev = { ...init };
            try {
              Object.assign(init, useWorkbench.getState());
              htmls[c.key] = renderToString(React.createElement(CanvasQuestionComposer, {
                entry: { draftId: 'draft-qc', entryPoint: 'node', researchMode: 'evidence', initialGoal: '待编辑研究目标' },
                onClose: () => {},
              }));

              useWorkbench.setState({ source: null, projectId: null, nodes: c.archived ? graph.nodes : [], edges: [] });
              Object.assign(init, useWorkbench.getState());
              createProjectHtmls[c.key] = renderToString(React.createElement(CanvasQuestionComposer, {
                entry: { ...(c.archived ? { draftId: 'draft-qc' } : {}), entryPoint: 'toolbar', researchMode: 'evidence', initialGoal: '新目标' },
                onClose: () => {},
              }));
            } finally {
              Object.assign(init, prev);
            }
          }
          return { htmls, createProjectHtmls };
        } finally {
          if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
          else (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
        }
      }
    `,
  });

  try {
    const out = harness.exports.runComposerProbes();
    assert.match(out.htmls.writable, /<button\b(?=[^>]*data-canvas-draft-save="")(?![^>]*\bdisabled\b)/, 'writable composer save button must be enabled');
    assert.match(out.htmls.writable, /<button\b(?=[^>]*data-canvas-draft-send-now="")(?![^>]*\bdisabled\b)/, 'writable composer send-now button must be enabled');
    assert.match(out.createProjectHtmls.writable, /data-canvas-draft-create-project=""/, 'writable unbound composer should show create-project button');

    for (const key of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      assert.match(out.htmls[key], /<button\b(?=[^>]*data-canvas-draft-save="")(?=[^>]*\bdisabled\b)/, `${key} composer save button must be disabled`);
      assert.match(out.htmls[key], /<button\b(?=[^>]*data-canvas-draft-send-now="")(?=[^>]*\bdisabled\b)/, `${key} composer send-now button must be disabled`);
      assert.doesNotMatch(out.createProjectHtmls[key], /data-canvas-draft-create-project=/, `${key} composer must omit create-project button`);
    }
  } finally {
    await harness.dispose();
  }
});


test('CanvasQuickSearch and CanvasImportDialog enforce readOnly, recordPresentation, and switchingProject gating', async () => {
  const harness = await loadTsxHarness<{
    runQuickSearchAndImportProbes: () => {
      quickSearchWritableIds: string[];
      quickSearchBlockedIds: string[];
      importDialogHtmls: Record<string, string>;
    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { buildCanvasQuickSearchCommands } from '../canvas/CanvasQuickSearch.tsx';
      import { CanvasImportDialog } from '../canvas/CanvasImportDialog.tsx';

      export function runQuickSearchAndImportProbes() {
        const quickSearchWritableIds = buildCanvasQuickSearchCommands({
          readOnly: false,
          onClose: () => {},
          onNewNode: () => {},
          onImport: () => {},
          autoLayoutGraph: () => {},
          requestFit: () => {},
        }).map(c => c.id);
        const quickSearchBlockedIds = buildCanvasQuickSearchCommands({
          readOnly: true,
          onClose: () => {},
          onNewNode: () => {},
          onImport: () => {},
          autoLayoutGraph: () => {},
          requestFit: () => {},
        }).map(c => c.id);

        const importDialogHtmls: Record<string, string> = {};
        for (const c of [
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false },
          { key: 'recordPresentation', readOnly: false, recordPresentation: true, switchingProject: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true },
        ]) {
          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-ex',
            readOnly: c.readOnly,
            recordPresentation: c.recordPresentation,
            switchingProject: c.switchingProject,
          });
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            importDialogHtmls[c.key] = renderToString(React.createElement(CanvasImportDialog, {
              open: true,
              position: { x: 0, y: 0 },
              root: {} as ShadowRoot,
              onClose: () => {},
            }));
          } finally {
            Object.assign(init, prev);
          }
        }
        return { quickSearchWritableIds, quickSearchBlockedIds, importDialogHtmls };
      }
    `,
  });

  try {
    const out = harness.exports.runQuickSearchAndImportProbes();
    for (const mode of CANVAS_LOCK_MODES) {
      assert.equal(out.importDialogHtmls[mode], '', `${mode}: CanvasImportDialog must render empty`);
    }
    assert.deepEqual(out.quickSearchWritableIds, ['cmd:new', 'cmd:note', 'cmd:frame', 'cmd:import', 'cmd:layout', 'cmd:fit']);
    assert.deepEqual(out.quickSearchBlockedIds, ['cmd:fit']);
  } finally {
    await harness.dispose();
  }
});

test('SelectionToolbar, WorkspaceBindingChip, WorkspacePathRelocateDialog, standalone DiagnosticLoopCard, and CanvasRoute/radial-wheel fail closed across modes', async () => {
  const harness = await loadTsxHarness<{
    runSiblingProbes: () => {
      selectionToolbar: Record<string, string>;
      workspaceChip: Record<string, string>;
      relocateDialog: Record<string, string>;
      diagnosticStandalone: Record<string, string>;
      radialWheelAllowed: Record<string, boolean>;
    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { canOpenRadialWheel } from '../lib/radial-wheel.ts';
      import { SelectionToolbar } from '../canvas/SelectionToolbar.tsx';
      import { WorkspaceBindingChip } from '../canvas/WorkspaceBindingChip.tsx';
      import { WorkspacePathRelocateDialog } from '../canvas/WorkspacePathRelocateDialog.tsx';
      import { DiagnosticLoopCard } from '../canvas/nodes/DiagnosticLoopCard.tsx';

      export function runSiblingProbes() {
        const selectionToolbar: Record<string, string> = {};
        const workspaceChip: Record<string, string> = {};
        const relocateDialog: Record<string, string> = {};
        const diagnosticStandalone: Record<string, string> = {};
        const radialWheelAllowed: Record<string, boolean> = {};

        const diagItem = {
          id: 'DIAG-1',
          kind: 'diagnostic' as const,
          domain: 'workflow' as const,
          state: 'open' as const,
          title: '诊断环测试',
          body: '',
          relativePath: '.phytory/work/DIAG-1.md',
          etag: 'etag-diag-1',
          diagnostic: {
            phase: 1 as const,
            redRepros: [],
            minimization: { command: '', inputSummary: '', notes: '' },
            hypotheses: [],
            probes: [],
            regressionFix: { status: 'not_run' as const, command: '', exitCode: null, output: '', summary: '' },
            missingSeamFinding: { recorded: false, summary: '', targetPath: '' },
            cleanupChecklist: [],
            redactionCount: 0,
          },
        };

        const cases = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'presentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
          { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
        ];

        for (const c of cases) {
          const graph = decodeGraph({
            nodes: [
              { id: 'n-sel-1', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'A', archived: c.archived } },
              { id: 'n-sel-2', position: { x: 200, y: 0 }, data: { stepKind: 'thought', question: 'B', archived: c.archived } },
              {
                id: 'n-reloc',
                position: { x: 400, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'missing.csv',
                  sourceOrigin: 'local-preview',
                  workspacePath: 'data/missing.csv',
                  workspacePathStatus: 'missing',
                  archived: c.archived,
                },
              },
              { id: 'n-diag', position: { x: 600, y: 0 }, data: { stepKind: 'thought', question: '诊断', archived: c.archived } },
            ],
            edges: [],
          })!;

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-sib',
            phytoryWorkspaceId: 'ws-sib',
            readOnly: c.readOnly,
            recordPresentation: c.recordPresentation,
            switchingProject: c.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            selectedIds: ['n-sel-1', 'n-sel-2'],
            selectedId: 'n-sel-1',
            relocateSourceNodeId: 'n-reloc',
          });
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            if (!c.archived) {
              selectionToolbar[c.key] = renderToString(React.createElement(SelectionToolbar, { onFanIn: () => {} }));
              workspaceChip[c.key] = renderToString(React.createElement(WorkspaceBindingChip));
              radialWheelAllowed[c.key] = canOpenRadialWheel({
                readOnly: c.readOnly,
                recordPresentation: c.recordPresentation,
                switchingProject: c.switchingProject,
              });
            }
            relocateDialog[c.key] = renderToString(React.createElement(WorkspacePathRelocateDialog, { workspaceId: 'ws-sib' }));
            diagnosticStandalone[c.key] = renderToString(React.createElement(DiagnosticLoopCard, {
              nodeId: 'n-diag',
              item: diagItem as never,
              readOnly: false,
            }));
          } finally {
            Object.assign(init, prev);
          }
        }

        return {
          selectionToolbar,
          workspaceChip,
          relocateDialog,
          diagnosticStandalone,
          radialWheelAllowed,
        };
      }
    `,
  });

  try {
    const out = harness.exports.runSiblingProbes();

    assert.match(out.selectionToolbar.writable, /data-selection-toolbar=""/);
    assert.match(out.selectionToolbar.writable, /data-selection-fan-in=""/);
    assert.match(out.workspaceChip.writable, /data-header-workspace-chip=""/);
    assert.equal(out.radialWheelAllowed.writable, true);

    assert.match(out.relocateDialog.writable, /<button\b(?=[^>]*data-relocate-confirm="")(?![^>]*\bdisabled\b)/);
    assert.match(out.relocateDialog.writable, /data-relocate-recheck=""/);
    assert.match(out.relocateDialog.writable, /data-relocate-replace-file=""/);

    assert.match(out.diagnosticStandalone.writable, /data-diag-record-red=""/);
    assert.match(out.diagnosticStandalone.writable, /<button\b(?=[^>]*data-diag-phase-step="1")(?![^>]*\bdisabled\b)/);

    for (const mode of ['readOnly', 'presentation', 'switchingProject'] as const) {
      assert.equal(out.selectionToolbar[mode], '', `${mode}: SelectionToolbar must render empty`);
      assert.equal(out.workspaceChip[mode], '', `${mode}: WorkspaceBindingChip must render empty`);
      assert.equal(out.radialWheelAllowed[mode], false, `${mode}: canOpenRadialWheel must return false`);
    }

    for (const mode of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      if (mode === 'archived') {
        assert.equal(out.relocateDialog.archived, '', 'archived: WorkspacePathRelocateDialog must render empty');
      } else {
        assert.match(out.relocateDialog[mode], /<button\b(?=[^>]*data-relocate-confirm="")(?=[^>]*\bdisabled\b)/, `${mode}: relocate confirm must be disabled`);
        assert.doesNotMatch(out.relocateDialog[mode], /data-relocate-recheck=/, `${mode}: relocate recheck must be omitted`);
        assert.doesNotMatch(out.relocateDialog[mode], /data-relocate-replace-file=/, `${mode}: relocate replace-file must be omitted`);
      }
      assert.doesNotMatch(out.diagnosticStandalone[mode], /data-diag-record-red=/, `${mode}: standalone DiagnosticLoopCard must omit record-red`);
      assert.doesNotMatch(out.diagnosticStandalone[mode], /data-diag-advance-next=/, `${mode}: standalone DiagnosticLoopCard must omit advance-next`);
      assert.match(out.diagnosticStandalone[mode], /<button\b(?=[^>]*data-diag-phase-step="1")(?=[^>]*\bdisabled\b)/, `${mode}: standalone DiagnosticLoopCard phase step must be disabled`);
      assert.match(out.diagnosticStandalone[mode], /<button\b(?=[^>]*data-diag-pull-side-thought="DIAG-1")(?=[^>]*\bdisabled\b)/, `${mode}: standalone DiagnosticLoopCard pull-side-thought must be disabled`);
    }
  } finally {
    await harness.dispose();
  }
});

test('dialogs, wizard drawer, routes, edges, ports, examples, QuoteReading, and WorkspacePathRelocatePicker enforce readOnly, presentation, switchingProject, and archived gating', async () => {
  const harness = await loadTsxHarness<{
    runSlice2Probes: () => {
      triageHtml: Record<string, string>;
      promoHtml: Record<string, string>;
      wizardHtml: Record<string, string>;
      initHtml: Record<string, string>;
      convHtml: Record<string, string>;
      sessionsHtml: Record<string, string>;
      settingsHtml: Record<string, string>;
      edgeHtml: Record<string, string>;
      portsHtml: Record<string, string>;
      examplesHtml: Record<string, string>;
      pdfViewerHtml: Record<string, string>;
      composedQuoteHtml: Record<string, string>;
      standaloneRelocateReadOnlyHtml: string;
    };
  }>({
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { usePhytoryCollabUi } from '../lib/phytory-collab-ui-store.ts';
      import { canvasViewNodeId } from '../lib/canvas-composed-view.ts';
      import { TriageCreateDialog } from '../canvas/TriageCreateDialog.tsx';
      import { WorkItemPromotionDialog } from '../canvas/WorkItemPromotionDialog.tsx';
      import { PhytoryWizardDrawer } from '../canvas/PhytoryWizardDrawer.tsx';
      import { WorkspaceInitDialog } from '../canvas/WorkspaceInitDialog.tsx';
      import { WorkspaceConventionDialog } from '../canvas/WorkspaceConventionDialog.tsx';
      import { SessionModeRoute } from '../session/SessionModeRoute.tsx';
      import { useSessionStageStore } from '../lib/session-stage-store.ts';
      import { sessionTurnRegistry } from '../lib/session-turn-registry.ts';
      import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
      import { ThoughtEdgeView } from '../canvas/ThoughtEdgeView.tsx';
      import { NodePorts } from '../canvas/NodePorts.tsx';
      import { ResearchCanvasExamples } from '../canvas/ResearchCanvasExamples.tsx';
      import { ResearchPdfViewer } from '../canvas/ResearchPdfViewer.tsx';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { WorkspacePathRelocatePicker } from '../canvas/WorkspacePathRelocateDialog.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';

      export function runSlice2Probes() {
        const triageHtml: Record<string, string> = {};
        const promoHtml: Record<string, string> = {};
        const wizardHtml: Record<string, string> = {};
        const initHtml: Record<string, string> = {};
        const convHtml: Record<string, string> = {};
        const sessionsHtml: Record<string, string> = {};
        const settingsHtml: Record<string, string> = {};
        const edgeHtml: Record<string, string> = {};
        const portsHtml: Record<string, string> = {};
        const examplesHtml: Record<string, string> = {};
        const pdfViewerHtml: Record<string, string> = {};
        const composedQuoteHtml: Record<string, string> = {};

        const cases = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'presentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
          { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
        ];

        const sessionLogText = [
          JSON.stringify({ seq: 1, type: 'turn/start', data: { turn: 1 } }),
          JSON.stringify({ seq: 2, type: 'user/message', data: { content: 'Q', id: 'u1' } }),
          JSON.stringify({ seq: 3, type: 'assistant/message', data: { message: { content: 'A', id: 'a1' } } }),
          JSON.stringify({ seq: 4, type: 'turn/end', data: { turn: 1, reason: 'completed' } }),
        ].join('\\n');

        const cvId = canvasViewNodeId('req-q', 'view-q');

        for (const c of cases) {
          const view = {
            version: 1 as const,
            projectId: 'proj-s2',
            ownerNodeId: 'req-q',
            viewId: 'view-q',
            mode: 'live' as const,
            declarations: [{
              nodeId: 'req-q',
              attemptId: 'att-q-1',
              sessionId: 'sess-q-1',
              requestId: 'req-q',
              userMessageId: 'u-q-1',
              turn: 1,
              turnSeq: 1,
              callId: 'call-q-1',
              callSeq: 1,
              resultSeq: 2,
              declaration: {
                view_id: 'view-q',
                layout: 'column' as const,
                components: [{ id: 'crit-1', kind: 'criterion' as const, source: { type: 'request' as const } }],
              },
            }],
          };

          const graph = decodeGraph({
            nodes: [
              {
                id: 'n-prom',
                position: { x: 0, y: 0 },
                data: { stepKind: 'thought', question: '可升格', response: '结论', archived: c.archived },
              },
              {
                id: 'n-wiz',
                position: { x: 200, y: 0 },
                data: { stepKind: 'thought', question: '向导节点', workItemId: 'WI-WIZ', archived: c.archived },
              },
              {
                id: 'n-pdf',
                position: { x: 400, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'paper.pdf',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'papers/paper.pdf',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                },
              },
              {
                id: 'req-q',
                position: { x: 600, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '原请求',
                  response: '已完成',
                  questionDraft: {
                    version: 1,
                    requestId: 'req-q',
                    projectId: 'proj-s2',
                    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                    question: '原请求',
                    intent: 'root',
                    sourceNodeIds: [],
                    sourceSnapshots: [],
                    contextText: '原请求',
                    researchRevision: {
                      nodeId: 'req-q',
                      projectId: 'proj-s2',
                      attemptId: 'att-q-1',
                      sessionId: 'sess-q-1',
                      requestId: 'req-q',
                      taskId: 'task-q-1',
                      verification: {
                        statement: '待核验预测陈述',
                        criterion: {
                          version: 1,
                          kind: 'public-statement',
                          text: '待核验预测陈述',
                          start: 0,
                          end: 7,
                          turn: 1,
                          turnSeq: 1,
                          endSeq: 2,
                          selectedByResearcher: true,
                        },
                      },
                    },
                    createdAt: '2026-12-02T00:00:00.000Z',
                    updatedAt: '2026-12-02T00:00:00.000Z',
                  },
                  canvasExecution: {
                    version: 1,
                    projectId: 'proj-s2',
                    nodeId: 'req-q',
                    requestId: 'req-q',
                    attemptId: 'att-q-1',
                    sessionId: 'sess-q-1',
                    userMessageId: 'u-q-1',
                    turn: 1,
                    turnSeq: 1,
                    endSeq: 2,
                    task: { taskId: 'task-q-1', protocol: 'investigation.v1', maxCalls: 3, deadlineMs: 30000, datasetVersion: 'v1' },
                    startedAt: '2026-12-02T00:00:00.000Z',
                    delivery: 'accepted',
                    observation: 'completed',
                  },
                },
              },
              {
                id: cvId,
                position: { x: 900, y: 0 },
                data: {
                  stepKind: 'thought',
                  question: '组合视图',
                  archived: c.archived,
                  canvasResearchView: view,
                },
              },
            ],
            edges: [
              { id: 'e-s2', source: 'n-prom', target: 'n-wiz', data: {} },
            ],
          })!;

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-s2',
            projectRecovery: null,
            phytoryWorkspaceId: 'ws-s2',
            readOnly: c.readOnly,
            recordPresentation: c.recordPresentation,
            switchingProject: c.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            viewport: { x: 0, y: 0, zoom: 1 },
            triageCreatePromptOpen: true,
            promotionPrompt: { sourceNodeId: 'n-prom' },
            workspaceInitPrompt: { command: 'init', reason: '需要绑定工作区' },
            reading: { session: { id: 'sess-ssr' } },
            sessionModeWorkspaceId: 'ws-s2',
            sessionModeSessionId: 'sess-ssr',
          });

          const stageInit = useSessionStageStore.getInitialState();
          const prevStageByWorkspace = stageInit.byWorkspace;
          useSessionStageStore.getState().reset();
          useSessionStageStore.getState().seedCards('ws-s2', [
            {
              id: 'rep-s2',
              kind: 'preset',
              title: 'S2 只读门禁测试报表',
              badge: '本地预设 · 只读',
              source: 'workspace_local',
              status: 'ready',
              pinned: false,
              stale: false,
              blocks: [{ id: 's1', kind: 'summary', markdown: '只读报表正文' }],
            },
          ]);
          stageInit.byWorkspace = useSessionStageStore.getState().byWorkspace;

          const collabInit = usePhytoryCollabUi.getInitialState();
          const prevCollab = { ...collabInit };
          usePhytoryCollabUi.setState({ wizardTarget: { workItemId: 'WI-WIZ', workItemTitle: '向导' } });
          Object.assign(collabInit, usePhytoryCollabUi.getState());

          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());

            if (!c.archived) {
              triageHtml[c.key] = renderToString(React.createElement(TriageCreateDialog));
              initHtml[c.key] = renderToString(React.createElement(WorkspaceInitDialog));
              convHtml[c.key] = renderToString(React.createElement(WorkspaceConventionDialog, {
                open: true,
                workspaceId: 'ws-s2',
                workspaceTitle: 'W2',
                projectId: 'proj-s2',
                portalTarget: {} as HTMLElement,
                onClose: () => {},
              }));
              sessionTurnRegistry.seedSessionSnapshot('sess-ssr', {
                workspaceId: 'ws-s2',
                logText: sessionLogText,
              });
              sessionsHtml[c.key] = renderToString(React.createElement(SessionModeRoute));
              settingsHtml[c.key] = renderToString(React.createElement(SettingsRoute));
              edgeHtml[c.key] = renderToString(React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(
                  CanvasSemanticContextsProvider,
                  { semanticLineage: null, premiseDriftMap: computePremiseDriftMap(graph.nodes, graph.edges) },
                  React.createElement('svg', null, React.createElement(ThoughtEdgeView, {
                    id: 'e-s2',
                    source: 'n-prom',
                    target: 'n-wiz',
                    sourceX: 0,
                    sourceY: 0,
                    targetX: 200,
                    targetY: 0,
                    sourcePosition: 'right' as never,
                    targetPosition: 'left' as never,
                    selected: true,
                    data: {},
                  } as never)),
                ),
              ));
              portsHtml[c.key] = renderToString(React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(NodePorts, { input: true }),
              ));
              examplesHtml[c.key] = renderToString(React.createElement(ResearchCanvasExamples));
            }

            promoHtml[c.key] = renderToString(React.createElement(WorkItemPromotionDialog));
            wizardHtml[c.key] = renderToString(React.createElement(PhytoryWizardDrawer));
            pdfViewerHtml[c.key] = renderToString(React.createElement(ResearchPdfViewer, {
              sourceId: 'n-pdf',
              node: graph.nodes[2],
              workspaceId: 'ws-s2',
              reference: { name: 'paper.pdf', mode: 'reference' } as never,
              close: () => {},
            }));
            composedQuoteHtml[c.key] = renderToString(React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(CanvasComposedViewCard, {
                id: cvId,
                data: graph.nodes[4].data as never,
                selected: false,
              }),
            ));
          } finally {
            Object.assign(init, prev);
            Object.assign(collabInit, prevCollab);
            stageInit.byWorkspace = prevStageByWorkspace;
            useSessionStageStore.getState().reset();
            sessionTurnRegistry.reset();
          }
        }

        const relocNode = decodeGraph({
          nodes: [{
            id: 'n-reloc-standalone',
            position: { x: 0, y: 0 },
            data: {
              stepKind: 'file',
              question: 'missing.csv',
              sourceOrigin: 'local-preview',
              workspacePath: 'data/missing.csv',
              workspacePathStatus: 'missing',
            },
          }],
          edges: [],
        })!.nodes[0];
        const standaloneRelocateReadOnlyHtml = renderToString(React.createElement(WorkspacePathRelocatePicker, {
          node: relocNode,
          projectId: 'proj-s2',
          workspaceId: 'ws-s2',
          readOnly: true,
        }));

        return {
          triageHtml,
          promoHtml,
          wizardHtml,
          initHtml,
          convHtml,
          sessionsHtml,
          settingsHtml,
          edgeHtml,
          portsHtml,
          examplesHtml,
          pdfViewerHtml,
          composedQuoteHtml,
          standaloneRelocateReadOnlyHtml,
        };
      }
    `,
  });

  try {
    const out = harness.exports.runSlice2Probes();

    // Writable baselines
    assert.match(out.triageHtml.writable, /data-triage-create-interactive=""/);
    assert.match(out.promoHtml.writable, /data-promote-submit=""/);
    assert.match(out.wizardHtml.writable, /data-wizard-drawer=""/);
    assert.match(out.initHtml.writable, /data-workspace-init-confirm=""/);
    assert.doesNotMatch(out.convHtml.writable, /\breadonly\b/i);
    assert.match(out.sessionsHtml.writable, /<button\b(?=[^>]*data-report-card-send-canvas="rep-s2")(?![^>]*\bdisabled\b)/);
    assert.match(out.sessionsHtml.writable, /<button\b(?=[^>]*data-chat-send-canvas="0")(?![^>]*\bdisabled\b)/);
    assert.match(out.sessionsHtml.writable, /<button\b(?=[^>]*data-session-chat-send-canvas="")(?![^>]*\bdisabled\b)/);
    assert.match(out.settingsHtml.writable, /<button\b(?=[^>]*data-settings-convention-create="")(?![^>]*\bdisabled\b)/);
    assert.match(out.edgeHtml.writable, /data-edge-editable="true"/);
    assert.match(out.portsHtml.writable, /aria-disabled="false"/);
    assert.match(out.examplesHtml.writable, /<select\b(?=[^>]*data-research-canvas-example-select="")(?![^>]*\bdisabled\b)/);
    assert.doesNotMatch(out.pdfViewerHtml.writable, /data-inline-pdf-readonly="true"/);
    assert.match(out.composedQuoteHtml.writable, /data-view-draft-verification=""/);

    for (const mode of ['readOnly', 'presentation', 'switchingProject'] as const) {
      assert.doesNotMatch(out.triageHtml[mode], /data-triage-create-interactive|data-triage-create-manual/, `${mode}: TriageCreateDialog leaked`);
      assert.doesNotMatch(out.initHtml[mode], /data-workspace-init-confirm|data-workspace-init-cancel/, `${mode}: WorkspaceInitDialog leaked`);
      assert.match(out.convHtml[mode], /<textarea\b(?=[^>]*data-workspace-convention-textarea="")(?=[^>]*\breadonly\b)/i, `${mode}: WorkspaceConventionDialog textarea must be readonly`);
      assert.match(out.sessionsHtml[mode], /<button\b(?=[^>]*data-report-card-send-canvas="rep-s2")(?=[^>]*\bdisabled\b)/, `${mode}: SessionModeRoute data-report-card-send-canvas must be disabled`);
      assert.match(out.sessionsHtml[mode], /<button\b(?=[^>]*data-chat-send-canvas="0")(?=[^>]*\bdisabled\b)/, `${mode}: SessionModeRoute data-chat-send-canvas must be disabled`);
      assert.match(out.sessionsHtml[mode], /<button\b(?=[^>]*data-session-chat-send-canvas="")(?=[^>]*\bdisabled\b)/, `${mode}: SessionModeRoute data-session-chat-send-canvas must be disabled`);
      assert.match(out.sessionsHtml[mode], /<button\b(?=[^>]*data-session-chat-new="")(?=[^>]*\bdisabled\b)/, `${mode}: SessionModeRoute data-session-chat-new must be disabled`);
      assert.match(out.settingsHtml[mode], /<button\b(?=[^>]*data-settings-convention-create="")(?=[^>]*\bdisabled\b)/, `${mode}: SettingsRoute convention-create must be disabled`);
      assert.doesNotMatch(out.edgeHtml[mode], /data-edge-editable="true"/, `${mode}: ThoughtEdgeView leaked editable state`);
      assert.doesNotMatch(out.portsHtml[mode], /aria-disabled="false"/, `${mode}: NodePorts leaked enabled handle`);
      assert.match(out.examplesHtml[mode], /<select\b(?=[^>]*data-research-canvas-example-select="")(?=[^>]*\bdisabled\b)/, `${mode}: ResearchCanvasExamples must be disabled`);
    }

    for (const mode of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      assert.doesNotMatch(out.promoHtml[mode], /data-promote-submit|data-promote-title/, `${mode}: WorkItemPromotionDialog leaked`);
      assert.equal(out.wizardHtml[mode], '', `${mode}: PhytoryWizardDrawer must render empty`);
      assert.match(out.pdfViewerHtml[mode], /data-inline-pdf-readonly="true"/, `${mode}: ResearchPdfViewer must pass readOnly=true`);
      assert.doesNotMatch(out.composedQuoteHtml[mode], /data-view-draft-verification/, `${mode}: QuoteReading leaked draft verification`);
    }

    assert.match(out.standaloneRelocateReadOnlyHtml, /<button\b(?=[^>]*data-relocate-recheck="")(?=[^>]*\bdisabled\b)/, 'WorkspacePathRelocatePicker recheck must be disabled when readOnly');
  } finally {
    await harness.dispose();
  }
});

test('standalone Material preview/reader views (readOnly={false}) fail closed across readOnly, presentation, switchingProject, and archived', async () => {
  const harness = await loadTsxHarness<{
    runMaterialViewsMatrix: () => {
      dbHtml: Record<string, string>;
      tableHtml: Record<string, string>;
      pptxHtml: Record<string, string>;
      docxHtml: Record<string, string>;
      mdHtml: Record<string, string>;
      txtHtml: Record<string, string>;
      htmlHtml: Record<string, string>;
      folderHtml: Record<string, string>;
      pdfHtml: Record<string, string>;
      genericHtml: Record<string, string>;
    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { rememberCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
      import { renderMaterialPreview } from '../canvas/materials/plugin-views.tsx';
      import { DatabasePreviewView } from '../canvas/materials/DatabasePreviewView.tsx';
      import { TablePreviewView } from '../canvas/materials/TablePreviewView.tsx';
      import { PptxPreviewView } from '../canvas/materials/PptxPreviewView.tsx';
      import { DocxPreviewView } from '../canvas/materials/DocxPreviewView.tsx';
      import { MarkdownReaderView } from '../canvas/materials/MarkdownReaderView.tsx';
      import { TextReaderView } from '../canvas/materials/TextReaderView.tsx';
      import { HtmlPreviewView } from '../canvas/materials/HtmlPreviewView.tsx';

      export function runMaterialViewsMatrix() {
        const dbHtml: Record<string, string> = {};
        const tableHtml: Record<string, string> = {};
        const pptxHtml: Record<string, string> = {};
        const docxHtml: Record<string, string> = {};
        const mdHtml: Record<string, string> = {};
        const txtHtml: Record<string, string> = {};
        const htmlHtml: Record<string, string> = {};
        const folderHtml: Record<string, string> = {};
        const pdfHtml: Record<string, string> = {};
        const genericHtml: Record<string, string> = {};

        const cases = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'presentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
          { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
        ];

        const baseReaderContext = {
          workspaceId: 'ws-mat',
          readerMemory: undefined,
          sourceHighlight: null,
          versionDrifted: false,
          onUpdateReaderMemory: () => {},
          onRefreshMetadata: () => {},
          onOpenSystemApp: () => {},
          onDetachFolderEntry: () => {},
        };

        const lsMap = new Map<string, string>();
        const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: {
            getItem: (k: string) => lsMap.get(k) ?? null,
            setItem: (k: string, v: string) => { lsMap.set(k, String(v)); },
            removeItem: (k: string) => { lsMap.delete(k); },
          },
        });
        try {
        for (const c of cases) {
          const graph = decodeGraph({
            nodes: [
              {
                id: 'm-db',
                position: { x: 0, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'lab.sqlite',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'db/lab.sqlite',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                  materialPreview: {
                    kind: 'database',
                    title: 'lab.sqlite',
                    database: {
                      format: 'sqlite',
                      engine: 'sqlite',
                      probedPath: 'db/lab.sqlite',
                      tables: [{ name: 'samples', kind: 'table', rowCount: 10, columns: [{ name: 'id', type: 'INTEGER' }] }],
                    },
                  },
                },
              },
              {
                id: 'm-tbl',
                position: { x: 100, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'cohort.csv',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'data/cohort.csv',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                  materialPreview: {
                    kind: 'table',
                    title: 'cohort.csv',
                    profile: { headerVersion: 1, header: ['Gene', 'Expr'], columns: 2, rows: [['Zm1', '1.0']], rowCount: 1, warnings: 0 },
                  },
                },
              },
              {
                id: 'm-ppt',
                position: { x: 200, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'legacy.ppt',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'slides/legacy.ppt',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                  materialPreview: { kind: 'pptx', title: 'legacy.ppt', legacyFormat: 'ppt' },
                },
              },
              {
                id: 'm-doc',
                position: { x: 300, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'legacy.doc',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'docs/legacy.doc',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                  materialPreview: { kind: 'docx', title: 'legacy.doc', legacyFormat: 'doc' },
                },
              },
              {
                id: 'm-md',
                position: { x: 400, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'notes.md',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'docs/notes.md',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                },
              },
              {
                id: 'm-txt',
                position: { x: 500, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'raw.txt',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'docs/raw.txt',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                },
              },
              {
                id: 'm-html',
                position: { x: 600, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'report.html',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'docs/report.html',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                },
              },
              {
                id: 'm-folder',
                position: { x: 700, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'bundle',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'bundle',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                  materialPreview: {
                    kind: 'folder',
                    title: 'bundle',
                    entries: [{ id: 'ent-1', name: 'a.csv', path: 'bundle/a.csv', kind: 'table', size: 120 }],
                  },
                },
              },
              {
                id: 'm-pdf',
                position: { x: 800, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'paper.pdf',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'papers/paper.pdf',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                },
              },
              {
                id: 'm-bin',
                position: { x: 900, y: 0 },
                data: {
                  stepKind: 'file',
                  question: 'blob.bin',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'data/blob.bin',
                  workspacePathStatus: 'matched',
                  archived: c.archived,
                },
              },
            ],
            edges: [],
          })!;
          rememberCanvasWorkspace('proj-mat', 'ws-mat');

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-mat',
            phytoryWorkspaceId: 'ws-mat',
            readOnly: c.readOnly,
            recordPresentation: c.recordPresentation,
            switchingProject: c.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
          });
          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            const mkProps = (node: typeof graph.nodes[number], extra: Record<string, unknown> = {}) => ({
              nodeId: node.id,
              node,
              projectId: 'proj-mat',
              workspaceId: 'ws-mat',
              viewMode: 'reader' as const,
              paused: false,
              readOnly: false,
              readerContext: baseReaderContext as never,
              ...extra,
            });

            dbHtml[c.key] = renderToString(React.createElement(DatabasePreviewView, mkProps(graph.nodes[0]) as never));
            tableHtml[c.key] = renderToString(React.createElement(TablePreviewView, mkProps(graph.nodes[1]) as never));
            pptxHtml[c.key] = renderToString(React.createElement(PptxPreviewView, mkProps(graph.nodes[2]) as never));
            docxHtml[c.key] = renderToString(React.createElement(DocxPreviewView, mkProps(graph.nodes[3]) as never));
            mdHtml[c.key] = renderToString(React.createElement(MarkdownReaderView, mkProps(graph.nodes[4]) as never));
            txtHtml[c.key] = renderToString(React.createElement(TextReaderView, mkProps(graph.nodes[5]) as never));
            htmlHtml[c.key] = renderToString(React.createElement(HtmlPreviewView, mkProps(graph.nodes[6]) as never));
            folderHtml[c.key] = renderToString(React.createElement(
              React.Fragment,
              null,
              renderMaterialPreview('folder', mkProps(graph.nodes[7], {
                entries: [{ id: 'ent-1', name: 'a.csv', path: 'bundle/a.csv', kind: 'table', size: 120 }],
              }) as never),
            ));
            pdfHtml[c.key] = renderToString(React.createElement(
              React.Fragment,
              null,
              renderMaterialPreview('pdf', mkProps(graph.nodes[8]) as never),
            ));
            genericHtml[c.key] = renderToString(React.createElement(
              React.Fragment,
              null,
              renderMaterialPreview('file', mkProps(graph.nodes[9]) as never),
            ));
          } finally {
            Object.assign(init, prev);
          }
        }

        return { dbHtml, tableHtml, pptxHtml, docxHtml, mdHtml, txtHtml, htmlHtml, folderHtml, pdfHtml, genericHtml };
        } finally {
          if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs);
          else delete (globalThis as { localStorage?: unknown }).localStorage;
        }
      }
    `,
  });

  try {
    const out = harness.exports.runMaterialViewsMatrix();

    // Writable baselines
    assert.match(out.dbHtml.writable, /<input\b(?=[^>]*aria-label="引用数据表 samples")(?![^>]*\bdisabled\b)/);
    assert.match(out.tableHtml.writable, /<input\b(?=[^>]*aria-label="引用第 1 列 Gene")(?![^>]*\bdisabled\b)/);
    assert.match(out.pptxHtml.writable, /data-open-system-app=""/);
    assert.match(out.docxHtml.writable, /data-open-system-app=""/);
    assert.doesNotMatch(out.mdHtml.writable, /data-reader-readonly="true"/);
    assert.doesNotMatch(out.txtHtml.writable, /data-reader-readonly="true"/);
    assert.match(out.htmlHtml.writable, /data-html-open-browser=""/);
    assert.match(out.folderHtml.writable, /data-folder-detach-entry="ent-1"/);
    assert.doesNotMatch(out.pdfHtml.writable, /data-inline-pdf-readonly="true"/);
    assert.match(out.genericHtml.writable, /data-open-system-app=""/);

    for (const mode of ['readOnly', 'presentation', 'switchingProject', 'archived'] as const) {
      assert.match(out.dbHtml[mode], /<input\b(?=[^>]*aria-label="引用数据表 samples")(?=[^>]*\bdisabled\b)/, `${mode}: DatabasePreviewView must disable checkbox`);
      assert.match(out.tableHtml[mode], /<input\b(?=[^>]*aria-label="引用第 1 列 Gene")(?=[^>]*\bdisabled\b)/, `${mode}: TablePreviewView must disable checkbox`);
      assert.doesNotMatch(out.pptxHtml[mode], /data-open-system-app/, `${mode}: PptxPreviewView leaked open-system-app`);
      assert.doesNotMatch(out.docxHtml[mode], /data-open-system-app/, `${mode}: DocxPreviewView leaked open-system-app`);
      assert.match(out.mdHtml[mode], /data-reader-readonly="true"/, `${mode}: MarkdownReaderView must mark readOnly`);
      assert.match(out.txtHtml[mode], /data-reader-readonly="true"/, `${mode}: TextReaderView must mark readOnly`);
      assert.doesNotMatch(out.htmlHtml[mode], /data-html-open-browser/, `${mode}: HtmlPreviewView leaked open-browser`);
      assert.doesNotMatch(out.folderHtml[mode], /data-folder-detach-entry/, `${mode}: FolderPreviewView leaked detach button`);
      assert.match(out.pdfHtml[mode], /data-inline-pdf-readonly="true"/, `${mode}: PdfPreviewView must pass readOnly=true`);
      assert.doesNotMatch(out.genericHtml[mode], /data-open-system-app/, `${mode}: GenericFilePreviewView leaked open-system-app`);
    }
  } finally {
    await harness.dispose();
  }
});


test('standalone WorkspacePathRelocatePicker and ResearchPdfViewer (omitted node) fail closed across gated states', async () => {
  const harness = await loadTsxHarness<{
    runStandaloneUiProbes: () => {
      pickerHtml: Record<string, string>;
      pdfViewerNoNodeHtml: { writable: string; archived: string };
    };
  }>({
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { emptyHistory } from '../lib/history.ts';
      import { WorkspacePathRelocatePicker } from '../canvas/WorkspacePathRelocateDialog.tsx';
      import { ResearchPdfViewer } from '../canvas/ResearchPdfViewer.tsx';

      export function runStandaloneUiProbes() {
        const pickerHtml: Record<string, string> = {};
        let pdfWritable = '';
        let pdfArchived = '';

        const modes = [
          { key: 'writable', readOnly: false, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'readOnly', readOnly: true, recordPresentation: false, switchingProject: false, archived: false },
          { key: 'recordPresentation', readOnly: false, recordPresentation: true, switchingProject: false, archived: false },
          { key: 'switchingProject', readOnly: false, recordPresentation: false, switchingProject: true, archived: false },
          { key: 'archived', readOnly: false, recordPresentation: false, switchingProject: false, archived: true },
        ] as const;

        for (const m of modes) {
          const graph = decodeGraph({
            nodes: [
              {
                id: 'f-reloc',
                position: { x: 0, y: 0 },
                data: {
                  kind: 'file',
                  question: 'missing.csv',
                  sourceOrigin: 'local-preview',
                  workspacePath: 'data/missing.csv',
                  workspacePathStatus: 'missing',
                  archived: m.archived,
                },
              },
              {
                id: 'f-pdf',
                position: { x: 200, y: 0 },
                data: {
                  kind: 'file',
                  question: 'paper.pdf',
                  sourceOrigin: 'workspace-ref',
                  workspacePath: 'papers/paper.pdf',
                  workspacePathStatus: 'matched',
                  archived: m.archived,
                },
              },
            ],
            edges: [],
          })!;

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'p-b5',
            phytoryWorkspaceId: 'ws-b5',
            projectRecovery: null,
            readOnly: m.readOnly,
            recordPresentation: m.recordPresentation,
            switchingProject: m.switchingProject,
            nodes: graph.nodes,
            edges: graph.edges,
            history: emptyHistory(),
            revision: 0,
            dirty: false,
          });

          const init = useWorkbench.getInitialState();
          const prev = { ...init };
          try {
            Object.assign(init, useWorkbench.getState());
            pickerHtml[m.key] = renderToString(React.createElement(WorkspacePathRelocatePicker, {
              node: graph.nodes[0],
              workspaceId: 'ws-b5',
              projectId: 'p-b5',
              readOnly: false,
            }));

            if (m.key === 'writable') {
              pdfWritable = renderToString(React.createElement(ResearchPdfViewer, {
                sourceId: 'f-pdf',
                workspaceId: 'ws-b5',
                reference: { version: 1, kind: 'local-pdf', handleId: '', name: 'paper.pdf', mode: 'reference' },
                close: () => {},
              }));
            } else if (m.key === 'archived') {
              pdfArchived = renderToString(React.createElement(ResearchPdfViewer, {
                sourceId: 'f-pdf',
                workspaceId: 'ws-b5',
                reference: { version: 1, kind: 'local-pdf', handleId: '', name: 'paper.pdf', mode: 'reference' },
                close: () => {},
              }));
            }
          } finally {
            Object.assign(init, prev);
          }
        }
        return { pickerHtml, pdfViewerNoNodeHtml: { writable: pdfWritable, archived: pdfArchived } };
      }
    `,
  });

  try {
    const out = harness.exports.runStandaloneUiProbes();
    assert.match(out.pickerHtml.writable, /<button\b(?=[^>]*data-relocate-recheck="")(?![^>]*\bdisabled\b)/);
    assert.match(out.pickerHtml.writable, /<input\b(?=[^>]*data-relocate-input="")(?![^>]*\bdisabled\b)/);
    assert.match(out.pickerHtml.writable, /<button\b(?=[^>]*data-relocate-confirm="")(?![^>]*\bdisabled\b)/);
    assert.match(out.pickerHtml.writable, /data-relocate-replace-file=""/);

    for (const mode of GATED_LOCK_MODES) {
      assert.match(out.pickerHtml[mode], /<button\b(?=[^>]*data-relocate-recheck="")(?=[^>]*\bdisabled\b)/, `${mode}: standalone picker recheck must be disabled`);
      assert.match(out.pickerHtml[mode], /<input\b(?=[^>]*data-relocate-input="")(?=[^>]*\bdisabled\b)/, `${mode}: standalone picker input must be disabled`);
      assert.match(out.pickerHtml[mode], /<button\b(?=[^>]*data-relocate-confirm="")(?=[^>]*\bdisabled\b)/, `${mode}: standalone picker confirm must be disabled`);
      assert.doesNotMatch(out.pickerHtml[mode], /data-relocate-replace-file=/, `${mode}: standalone picker replace-file must be omitted`);
    }

    assert.doesNotMatch(out.pdfViewerNoNodeHtml.writable, /data-inline-pdf-readonly="true"/);
    assert.match(out.pdfViewerNoNodeHtml.archived, /data-inline-pdf-readonly="true"/);
  } finally {
    await harness.dispose();
  }
});

test('Q15/Q17/Q18=A: transactGraph seam matrix and pre-side-effect guards fail closed across readOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, and archived', async () => {
  const harness = await loadTsxHarness<{
    runSeamMatrix: () => Promise<{
      modeResults: Record<string, Record<string, boolean>>;
      networkCallsDuringBlockedModes: number;
      hostCancelCallsDuringBlockedModes: number;
      hostStatCallsDuringBlockedModes: number;
      archivedGuards: Record<string, boolean>;
      writableUnarchiveAllowed: boolean;
      writableToggleCollapseAllowed: boolean;
      writableRelocateAllowed: boolean;
    }>;
  }>({
    contents: `
      import { useWorkbench, updateCanvasProject } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { cancelDshTurn, syncDshTurnFromSession } from '../lib/canvas-turn/index.ts';
      import { createInMemoryMaterialsHost } from '../lib/materials/host.ts';
      import { relocateWorkspaceReferencePath } from '../lib/materials/workspace-reference.ts';
      import { openPhytoryWizardDrawer, usePhytoryCollabUi } from '../lib/phytory-collab-ui-store.ts';

      export async function runSeamMatrix() {
        let fetchCalls = 0;
        let hostCancelCalls = 0;
        let hostStatCalls = 0;
        const prevFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
        const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

        Object.defineProperty(globalThis, 'fetch', {
          configurable: true,
          value: async () => {
            fetchCalls += 1;
            return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
          },
        });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            __dshThoughtDagHost: {
              canvasExecution: {
                cancel: async () => {
                  hostCancelCalls += 1;
                  return { ok: true };
                },
              },
            },
          },
        });

        const sliceItem = {
          id: 'WI-1',
          slug: 'wi-1',
          kind: 'slice' as const,
          domain: 'workflow' as const,
          state: 'open' as const,
          title: '切片 1',
          body: '',
          relativePath: '.phytory/work/WI-1.md',
          etag: 'e1',
          mtimeMs: 1,
          parentSlug: null,
          parentId: null,
          blockedBy: [],
          claimedBy: null,
          extensions: {},
        };
        const snapshot = {
          schemaVersion: 1 as const,
          initialized: true,
          workspaceId: 'ws-seam',
          workspacePath: '/tmp/ws-seam',
          isGitRepo: false,
          gitHead: null,
          hasGlossary: false,
          hasAdrDir: false,
          revision: 1,
          workItems: [sliceItem],
          dependencyEdges: [],
          blockedMap: {},
          frontierIds: [],
          attentionIds: [],
          wikiPages: [],
          artifacts: [],
          outOfScope: [],
          parseErrors: [],
          activeLeases: {},
          recoverableIds: [],
        };

        try {
          const baseGraph = decodeGraph({
            nodes: [
              { id: 'n-t', position: { x: 10, y: 20 }, width: 300, height: 180, data: { stepKind: 'thought', question: 'Q', response: 'R', dshSessionId: 'sess-1', dshTurnState: 'running', workItemId: 'WI-1' } },
              { id: 'n-f', position: { x: 400, y: 200 }, width: 300, height: 180, data: { kind: 'file', stepKind: 'file', question: 'doc.csv', sourceOrigin: 'local-preview', workspacePath: 'data/missing.csv', workspacePathStatus: 'missing' } },
              { id: 'work-item:WI-1', position: { x: 700, y: 20 }, data: { stepKind: 'thought', question: '切片 1', workItemId: 'WI-1' } },
            ],
            edges: [{ id: 'e-1', source: 'n-t', target: 'n-f', data: { isCrossLink: true } }],
          })!;
          baseGraph.nodes[2].data.workItemProjection = { item: sliceItem, blockers: [], isBlocked: false, isFrontier: false, isAttention: false, activeLease: null, isRecoverable: false, linkedArtifacts: [] };
          const altGraph = decodeGraph({
            nodes: [{ id: 'n-alt', position: { x: 0, y: 0 }, data: { stepKind: 'note', question: 'ALT' } }],
            edges: [],
          })!;

          const lockModes = [
            { name: 'readOnly', patch: { readOnly: true } },
            { name: 'recordPresentation', patch: { recordPresentation: true } },
            { name: 'switchingProject', patch: { switchingProject: true } },
            { name: 'projectRecovery', patch: { projectRecovery: 'unreadable' as const } },
            { name: 'tutorialActive', patch: { tutorialActive: true } },
          ];

          const modeResults: Record<string, Record<string, boolean>> = {};
          for (const mode of lockModes) {
            const reset = () => {
              usePhytoryCollabUi.getState().closeWizardDrawer();
              useWorkbench.setState({
                ready: true,
                source: 'project',
                projectId: 'proj-seam',
                phytoryWorkspaceId: 'ws-seam',
                phytorySnapshot: snapshot as never,
                readOnly: false,
                recordPresentation: false,
                switchingProject: false,
                projectRecovery: null,
                tutorialActive: false,
                ...mode.patch,
                nodes: structuredClone(baseGraph.nodes),
                edges: structuredClone(baseGraph.edges),
                selectedId: 'n-t',
                selectedIds: ['n-t'],
                selectedEdgeId: 'e-1',
                hiddenWorkItemIds: ['WI-H'],
                relocateSourceNodeId: null,
                promotionPrompt: null,
                triageCreatePromptOpen: false,
                workspaceInitPrompt: null,
                history: {
                  undoStack: [{ nodes: structuredClone(altGraph.nodes), edges: [] }],
                  redoStack: [{ nodes: structuredClone(altGraph.nodes), edges: [] }],
                },
                workItemConflicts: {
                  'WI-1': {
                    workItemId: 'WI-1',
                    relativePath: '.phytory/work/WI-1.md',
                    localTitle: 'L',
                    localBody: '',
                    diskEtag: 'e1',
                    diskTitle: 'D',
                    diskBody: '',
                    diskState: 'open',
                    diskClaimedBy: null,
                    diskContent: '',
                    detectedAt: '2026-12-11T00:00:00.000Z',
                  },
                },
              });
            };

            reset();
            const txRes = useWorkbench.getState().transactGraph('graph-edit', { projectId: 'proj-seam' }, (s) => ({
              nodes: s.nodes.map((n) => (n.id === 'n-t' ? { ...n, data: { ...n.data, question: 'MUTATED' } } : n)),
            }));
            const transactBlocked = txRes.ok === false && useWorkbench.getState().nodes[0].data.question === 'Q';

            reset();
            const wb = useWorkbench.getState();
            wb.toggleCollapse('n-t');
            wb.setArchived(['n-t'], true);
            wb.updateNodeData('n-t', { question: 'MUTATED' });
            wb.duplicateNodes(['n-t']);
            wb.deleteNodes(['n-t']);
            wb.deleteEdges(['e-1']);
            wb.setNodeRejectedExploration('n-t', true, 'no');
            wb.setNodeKind('n-t', 'note');
            wb.resizeNode('n-t', 640, 480);
            wb.moveNode('n-t', { x: 999, y: 888 });
            wb.alignNodes(['n-t', 'n-f']);
            wb.autoLayoutGraph();
            wb.addProvenanceEdge('n-t', 'n-f');
            wb.undo();
            wb.redo();
            wb.pinArtifactToCanvas({ id: 'a1', category: 'deliveries', packId: null, title: 'A', relativePath: '.phytory/artifacts/deliveries/a.md', workItemIds: [], mtimeMs: 1 }, 'n-t');
            wb.hideWorkItemsInView(['WI-1']);
            wb.restoreHiddenWorkItems();
            wb.rememberSourceReaderState('n-f', { pages: { '__root__': 4 } }, true);
            wb.openSourceRelocateDialog('n-f');
            wb.openPromotionPrompt('n-t');
            wb.openTriageCreatePrompt();
            wb.openWorkspaceInitPrompt({ command: 'init', reason: 'test', sourceNodeId: 'n-t' });
            const createdId = wb.createRequestNode('Blocked');
            const batchIds = wb.createRequestBatch([{ question: 'B1' }]);
            const syncRes = wb.syncSessionTurns('sess-1', [{ index: 0, turn: 1, question: 'Q2', response: 'A2', itemIds: [], tools: [] }]);
            const after = useWorkbench.getState();
            const storeMutatorsBlocked = after.nodes.length === 3
              && after.edges.length === 1
              && after.nodes[0].data.question === 'Q'
              && after.nodes[0].data.isCollapsed === false
              && after.nodes[0].data.archived === false
              && after.nodes[0].position.x === 10
              && after.nodes[0].width === 300
              && after.nodes[1].data.reader === undefined
              && after.relocateSourceNodeId === null
              && after.promotionPrompt === null
              && after.triageCreatePromptOpen === false
              && after.workspaceInitPrompt === null
              && !after.hiddenWorkItemIds.includes('WI-1')
              && after.hiddenWorkItemIds.includes('WI-H')
              && createdId === ''
              && batchIds.length === 0
              && syncRes.added === 0;

            const truthBlocked = (await wb.updateWorkItemTruth('WI-1', { title: 'X' })).ok === false;
            const conflictBlocked = (await wb.resolveWorkItemConflict('WI-1', 'adopt-disk')) === false;
            const promoteBlocked = (await wb.promoteThoughtNode({ sourceNodeId: 'n-t', targetKind: 'triage', title: 'X', body: '' })).ok === false;
            let projectTransformCalled = false;
            const updateProjectBlocked = (await updateCanvasProject('proj-seam', (g) => { projectTransformCalled = true; return g; })) === false && !projectTransformCalled;

            // Pre-side-effect host/UI guards
            const syncTurnBlocked = (await syncDshTurnFromSession('n-t')) === 'missing';
            const cancelTurnBlocked = (await cancelDshTurn('n-t')).ok === false;
            openPhytoryWizardDrawer({ workItemId: 'WI-1', workItemTitle: '向导' });
            const wizardBlocked = usePhytoryCollabUi.getState().wizardTarget === null;

            const relocateHost = createInMemoryMaterialsHost({
              workspaces: [{ workspaceId: 'ws-seam', files: { 'data/found.csv': 'a,b\\n1,2\\n' } }],
            });
            const relocRes = await relocateWorkspaceReferencePath('n-f', 'data/found.csv', 'ws-seam', { host: relocateHost });
            hostStatCalls += relocateHost.calls.statWorkspacePaths + relocateHost.calls.listWorkspaceTree;
            const relocateBlocked = relocRes.ok === false && useWorkbench.getState().nodes[1].data.workspacePath === 'data/missing.csv';

            modeResults[mode.name] = {
              transactBlocked,
              storeMutatorsBlocked,
              truthBlocked,
              conflictBlocked,
              promoteBlocked,
              updateProjectBlocked,
              syncTurnBlocked,
              cancelTurnBlocked,
              wizardBlocked,
              relocateBlocked,
            };
          }

          const networkCallsDuringBlockedModes = fetchCalls;
          const hostCancelCallsDuringBlockedModes = hostCancelCalls;
          const hostStatCallsDuringBlockedModes = hostStatCalls;

          // Archived node guards on a writable canvas (plus allowed unarchive & writable sanity checks)
          const archGraph = decodeGraph({
            nodes: [
              { id: 'n-arch', position: { x: 0, y: 0 }, width: 280, height: 140, data: { stepKind: 'thought', question: 'Q', dshSessionId: 'sess-arch', dshTurnState: 'running', archived: true } },
              { id: 'n-open', position: { x: 600, y: 0 }, data: { stepKind: 'thought', question: 'Open', archived: false, isCollapsed: false } },
              { id: 'f-carry', position: { x: -40, y: -40 }, width: 400, height: 300, data: { kind: 'frame', stepKind: 'frame', question: 'Carry', frameCarry: true, archived: false } },
              { id: 'n-file-arch', position: { x: 200, y: 0 }, data: { kind: 'file', stepKind: 'file', question: 'missing.csv', sourceOrigin: 'local-preview', workspacePath: 'data/missing.csv', workspacePathStatus: 'missing', archived: true } },
              { id: 'n-file-open', position: { x: 900, y: 0 }, data: { kind: 'file', stepKind: 'file', question: 'open.csv', sourceOrigin: 'local-preview', workspacePath: 'data/missing.csv', workspacePathStatus: 'missing', archived: false } },
              { id: 'work-item:WI-1', position: { x: 400, y: 0 }, data: { stepKind: 'thought', question: '归档工作项', workItemId: 'WI-1', archived: true } },
              { id: 'work-artifact:.phytory/artifacts/deliveries/arch-target.md', position: { x: 500, y: 0 }, data: { stepKind: 'file', question: '归档产物', archived: true } },
            ],
            edges: [],
          })!;
          archGraph.nodes.find((n) => n.id === 'work-item:WI-1')!.data.workItemProjection = { item: sliceItem, blockers: [], isBlocked: false, isFrontier: false, isAttention: false, activeLease: null, isRecoverable: false, linkedArtifacts: [] };

          useWorkbench.setState({
            ready: true,
            source: 'project',
            projectId: 'proj-seam',
            phytoryWorkspaceId: 'ws-seam',
            phytorySnapshot: snapshot as never,
            readOnly: false,
            recordPresentation: false,
            switchingProject: false,
            projectRecovery: null,
            tutorialActive: false,
            nodes: archGraph.nodes,
            edges: [],
            selectedId: null,
            selectedIds: [],
            promotionPrompt: null,
            workspaceInitPrompt: null,
          });
          usePhytoryCollabUi.getState().closeWizardDrawer();

          const wb = useWorkbench.getState();
          wb.toggleCollapse('n-arch');
          wb.moveNode('n-arch', { x: 250, y: 260 });
          wb.moveNode('f-carry', { x: 10, y: 10 });
          wb.resizeNode('n-arch', 500, 400);
          wb.updateNodeData('n-arch', { question: 'Mutated' });
          wb.setNodeKind('n-arch', 'note');
          wb.rememberSourceReaderState('n-file-arch', { pages: { '__root__': 5 } }, true);
          wb.openPromotionPrompt('n-arch');
          wb.openWorkspaceInitPrompt({ command: 'init', reason: 'test', sourceNodeId: 'n-arch' });
          wb.pinArtifactToCanvas({ id: 'art-1', category: 'deliveries', packId: null, title: 'B', relativePath: '.phytory/artifacts/deliveries/b.md', workItemIds: [], mtimeMs: 1 }, 'n-arch');
          wb.pinArtifactToCanvas({ id: 'art-2', category: 'deliveries', packId: null, title: 'T', relativePath: '.phytory/artifacts/deliveries/arch-target.md', workItemIds: [], mtimeMs: 1 });
          openPhytoryWizardDrawer({ workItemId: 'WI-1', workItemTitle: '归档' });
          const archTruth = await wb.updateWorkItemTruth('WI-1', { title: 'X' });
          const archPromote = await wb.promoteThoughtNode({ sourceNodeId: 'n-arch', targetKind: 'triage', title: 'T', body: '' });
          const archSyncTurn = await syncDshTurnFromSession('n-arch');
          const archCancelTurn = await cancelDshTurn('n-arch');
          const archRelocHost = createInMemoryMaterialsHost({
            workspaces: [{ workspaceId: 'ws-seam', files: { 'data/found.csv': 'a,b\\n1,2\\n' } }],
          });
          const archReloc = await relocateWorkspaceReferencePath('n-file-arch', 'data/found.csv', 'ws-seam', { host: archRelocHost });

          const afterArch = useWorkbench.getState();
          const nArch = afterArch.nodes.find((n) => n.id === 'n-arch')!;
          const fCarry = afterArch.nodes.find((n) => n.id === 'f-carry')!;
          const nFileArch = afterArch.nodes.find((n) => n.id === 'n-file-arch')!;
          const archivedGuards = {
            toggleCollapseBlocked: nArch.data.isCollapsed === false,
            moveBlocked: nArch.position.x === 0 && nArch.position.y === 0,
            frameCarryExcludedArchived: fCarry.position.x === 10 && nArch.position.x === 0,
            resizeBlocked: nArch.width === 280 && nArch.height === 140,
            updateDataBlocked: nArch.data.question === 'Q',
            setKindBlocked: nArch.data.kind === 'thought',
            readerPersistBlocked: nFileArch.data.reader === undefined,
            promoPromptBlocked: afterArch.promotionPrompt === null,
            initPromptBlocked: afterArch.workspaceInitPrompt === null,
            pinBlocked: afterArch.nodes.length === 7 && afterArch.selectedId === null,
            wizardBlocked: usePhytoryCollabUi.getState().wizardTarget === null,
            truthBlocked: archTruth.ok === false && archTruth.error === '已归档工作项只读',
            promoteBlocked: archPromote.ok === false && archPromote.error === '已归档节点只读',
            syncTurnBlocked: archSyncTurn === 'missing',
            cancelTurnBlocked: archCancelTurn.ok === false && archCancelTurn.error === '已归档节点不可停止生成',
            relocateBlocked: archReloc.ok === false && archRelocHost.calls.statWorkspacePaths === 0,
          };

          // Writable positive sanity checks: unarchive, toggleCollapse, and relocate all work when unlocked
          wb.setArchived(['n-arch'], false);
          const writableUnarchiveAllowed = useWorkbench.getState().nodes.find((n) => n.id === 'n-arch')!.data.archived === false;
          wb.toggleCollapse('n-open');
          const writableToggleCollapseAllowed = useWorkbench.getState().nodes.find((n) => n.id === 'n-open')!.data.isCollapsed === true;
          const okReloc = await relocateWorkspaceReferencePath('n-file-open', 'data/found.csv', 'ws-seam', { host: archRelocHost });
          const writableRelocateAllowed = okReloc.ok === true
            && useWorkbench.getState().nodes.find((n) => n.id === 'n-file-open')!.data.workspacePath === 'data/found.csv';

          return {
            modeResults,
            networkCallsDuringBlockedModes,
            hostCancelCallsDuringBlockedModes,
            hostStatCallsDuringBlockedModes,
            archivedGuards,
            writableUnarchiveAllowed,
            writableToggleCollapseAllowed,
            writableRelocateAllowed,
          };
        } finally {
          if (prevFetch) Object.defineProperty(globalThis, 'fetch', prevFetch);
          else delete (globalThis as { fetch?: unknown }).fetch;
          if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
          else delete (globalThis as { window?: unknown }).window;
        }
      }
    `,
  });

  try {
    const out = await harness.exports.runSeamMatrix();
    assert.equal(out.networkCallsDuringBlockedModes, 0, 'blocked modes must never trigger network fetch');
    assert.equal(out.hostCancelCallsDuringBlockedModes, 0, 'blocked modes must never trigger host cancel');
    assert.equal(out.hostStatCallsDuringBlockedModes, 0, 'blocked modes must never trigger host stat/listTree');
    for (const [mode, checks] of Object.entries(out.modeResults)) {
      for (const [check, passed] of Object.entries(checks)) {
        assert.equal(passed, true, `${mode}: ${check} must fail closed`);
      }
    }
    for (const [check, passed] of Object.entries(out.archivedGuards)) {
      assert.equal(passed, true, `archived: ${check} must fail closed`);
    }
    assert.equal(out.writableUnarchiveAllowed, true, 'setArchived(false) must still unarchive on writable canvas');
    assert.equal(out.writableToggleCollapseAllowed, true, 'writable toggleCollapse must collapse node');
    assert.equal(out.writableRelocateAllowed, true, 'writable relocateWorkspaceReferencePath must update path');
  } finally {
    await harness.dispose();
  }
});

test('Q16=A & Q18=A: graph write seam static ratchet guarantees zero external direct graph mutations and zero legacy lock helpers', () => {
  const report = scanGraphWriteSeam();
  assert.equal(report.ok, true, `graph write seam violations:\n${report.violations.join('\n')}`);
  assert.equal(report.directGraphWrites.length, 0, 'zero direct external nodes/edges writes via useWorkbench.setState');
  assert.ok(
    report.externalSetStateCalls.length <= MAX_EXTERNAL_SET_STATE_CALLS,
    `external non-test useWorkbench.setState calls (${report.externalSetStateCalls.length}) must stay <= ${MAX_EXTERNAL_SET_STATE_CALLS}`,
  );
  assert.equal(report.forbiddenApplySnapshots.length, 0, 'zero legacy applyPhytorySnapshot calls in production code');
  assert.equal(report.unauthorizedProjectionRefreshes.length, 0, 'projection-refresh is exclusive to WorkspaceBindingCoordinator');
  assert.equal(report.legacyLockHelpers.length, 0, 'zero legacy private write-lock helper definitions');
});
