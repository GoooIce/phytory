import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frameMembers, nodeRect } from './graph.ts';
import { decodeGraph, type WorkbenchNode } from './model.ts';
import { resolveNodeActionCapabilities } from './node-action-policy.ts';
import { emptyHistory } from './history.ts';
import { rememberCanvasCardSize, resetWorkbenchStore, useWorkbench } from '../store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_SRC_DIR = resolve(LIB_DIR, '..');

function makeNode(
  id: string,
  data: Record<string, unknown>,
  extra: Partial<Pick<WorkbenchNode, 'position' | 'width' | 'height'>> = {},
): WorkbenchNode {
  const decoded = decodeGraph({
    nodes: [{
      id,
      position: extra.position ?? { x: 100, y: 120 },
      ...(extra.width !== undefined ? { width: extra.width } : {}),
      ...(extra.height !== undefined ? { height: extra.height } : {}),
      data,
    }],
  });
  assert.ok(decoded?.nodes[0]);
  return decoded.nodes[0];
}

function seedEditableStore(nodes: WorkbenchNode[] = [], selectedIds: string[] = []): void {
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-t2-test',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    nodes,
    edges: [],
    selectedId: selectedIds[0] ?? null,
    selectedIds,
    selectedEdgeId: null,
    menu: null,
    history: emptyHistory(),
    dirty: false,
  });
}

beforeEach(() => {
  resetWorkbenchStore();
});

after(() => {
  resetWorkbenchStore();
});

test('F2 store.createFrame spawns an editable, undoable free frame with frameCarry enabled and fails closed when read-only', () => {
  const existingThought = makeNode('t-1', { kind: 'thought', question: '现有思维节点', response: '回答' });
  const existingRegion = makeNode('r-1', {
    kind: 'frame',
    question: '真源规格区域',
    phytoryRegionId: 'spec:demo',
    phytoryRegion: { kind: 'spec', slug: 'demo', title: '真源规格区域', totalCount: 1, frontierCount: 1 },
  });
  seedEditableStore([existingThought, existingRegion]);

  const createdId = useWorkbench.getState().createFrame({ x: 320, y: 240 });
  assert.ok(typeof createdId === 'string' && createdId.length > 0, 'createFrame must return the new frame id');

  const afterCreate = useWorkbench.getState();
  const created = afterCreate.nodes.find((n) => n.id === createdId);
  assert.ok(created, 'created frame must exist in store.nodes');
  assert.equal(created.data.kind, 'frame');
  assert.equal(created.data.question, '未命名区域');
  assert.equal(created.data.frameCarry, true);
  assert.equal(created.data.frameColor, 'gray');
  assert.equal(created.data.phytoryRegion, undefined);
  assert.equal(created.data.phytoryRegionId, undefined);
  assert.deepEqual(created.position, { x: 320, y: 240 });
  assert.equal(afterCreate.selectedId, createdId);
  assert.deepEqual(afterCreate.selectedIds, [createdId]);
  assert.equal(afterCreate.dirty, true);

  // Free frame is editable while truth-projected work-item region remains strictly protected
  const freeCaps = resolveNodeActionCapabilities(created, { readOnly: false, projectId: 'proj-t2-test' });
  assert.equal(freeCaps.canEditFrameTitle, true);
  assert.equal(freeCaps.canSuggestFrameTitle, true);
  const regionCaps = resolveNodeActionCapabilities(existingRegion, { readOnly: false, projectId: 'proj-t2-test' });
  assert.equal(regionCaps.canEditFrameTitle, false);
  assert.equal(regionCaps.canSuggestFrameTitle, false);

  // Single-step undo removes the created frame cleanly; redo brings it back
  useWorkbench.getState().undo();
  assert.equal(useWorkbench.getState().nodes.some((n) => n.id === createdId), false);
  useWorkbench.getState().redo();
  assert.equal(useWorkbench.getState().nodes.some((n) => n.id === createdId), true);

  // Fail closed across readOnly, recordPresentation, switchingProject, tutorialActive, and projectRecovery (ADR-0027)
  for (const mode of [
    { readOnly: true, recordPresentation: false, switchingProject: false, tutorialActive: false, projectRecovery: null },
    { readOnly: false, recordPresentation: true, switchingProject: false, tutorialActive: false, projectRecovery: null },
    { readOnly: false, recordPresentation: false, switchingProject: true, tutorialActive: false, projectRecovery: null },
    { readOnly: false, recordPresentation: false, switchingProject: false, tutorialActive: true, projectRecovery: null },
    { readOnly: false, recordPresentation: false, switchingProject: false, tutorialActive: false, projectRecovery: 'unreadable' as const },
  ]) {
    const beforeCount = useWorkbench.getState().nodes.length;
    useWorkbench.setState(mode);
    assert.equal(useWorkbench.getState().createFrame({ x: 50, y: 50 }), null);
    assert.equal(useWorkbench.getState().nodes.length, beforeCount);
  }
});

test('F2 store.wrapNodesInFrame encloses >= 2 non-frame nodes with balanced padding, frameCarry, undo, and guards', () => {
  const n1 = makeNode('n-1', { kind: 'thought', question: '节点 A', response: '回答 A' }, {
    position: { x: 200, y: 180 },
    width: 408,
    height: 220,
  });
  const n2 = makeNode('n-2', { kind: 'note', question: '便签 B' }, {
    position: { x: 680, y: 340 },
    width: 320,
    height: 180,
  });
  const existingFrame = makeNode('f-existing', { kind: 'frame', question: '既有区域' }, {
    position: { x: 0, y: 0 },
    width: 480,
    height: 320,
  });
  seedEditableStore([existingFrame, n1, n2], ['n-1', 'n-2']);

  // Fewer than 2 non-frame nodes (including 1 non-frame + 1 frame) must be a no-op
  assert.equal(useWorkbench.getState().wrapNodesInFrame(['n-1']), null);
  assert.equal(useWorkbench.getState().wrapNodesInFrame(['n-1', 'f-existing']), null);

  const frameId = useWorkbench.getState().wrapNodesInFrame(['n-1', 'n-2', 'f-existing']);
  assert.ok(typeof frameId === 'string' && frameId.length > 0);

  const state = useWorkbench.getState();
  const frame = state.nodes.find((n) => n.id === frameId);
  assert.ok(frame);
  assert.equal(frame.data.kind, 'frame');
  assert.equal(frame.data.frameCarry, true);
  assert.equal(frame.data.frameColor, 'gray');
  assert.equal(state.selectedId, frameId);
  assert.deepEqual(state.selectedIds, [frameId]);

  const frameBox = nodeRect(frame);
  const box1 = nodeRect(n1);
  const box2 = nodeRect(n2);
  const minX = Math.min(box1.x, box2.x);
  const minY = Math.min(box1.y, box2.y);
  const maxX = Math.max(box1.x + box1.width, box2.x + box2.width);
  const maxY = Math.max(box1.y + box1.height, box2.y + box2.height);

  // Balanced padding: generous top padding for frame header (>= 56px), side/bottom padding (>= 24px)
  assert.ok(minX - frameBox.x >= 24, 'left padding must be >= 24px');
  assert.ok(minY - frameBox.y >= 56, 'top padding must reserve >= 56px for frame header');
  assert.ok((frameBox.x + frameBox.width) - maxX >= 24, 'right padding must be >= 24px');
  assert.ok((frameBox.y + frameBox.height) - maxY >= 24, 'bottom padding must be >= 24px');

  // frameMembers must own both wrapped nodes so dragging carries them together
  const memberIds = frameMembers(frame, state.nodes).map((n) => n.id);
  assert.ok(memberIds.includes('n-1'));
  assert.ok(memberIds.includes('n-2'));

  // Moving the new frame carries wrapped members
  useWorkbench.getState().moveNode(frameId, { x: frame.position.x + 50, y: frame.position.y + 30 });
  const movedN1 = useWorkbench.getState().nodes.find((n) => n.id === 'n-1')!;
  const movedN2 = useWorkbench.getState().nodes.find((n) => n.id === 'n-2')!;
  assert.deepEqual(movedN1.position, { x: 250, y: 210 });
  assert.deepEqual(movedN2.position, { x: 730, y: 370 });

  // Undo restores graph cleanly (remove frame)
  useWorkbench.getState().undo();
  assert.equal(useWorkbench.getState().nodes.some((n) => n.id === frameId), false);
  assert.deepEqual(useWorkbench.getState().nodes.find((n) => n.id === 'n-1')!.position, { x: 200, y: 180 });

  // Fail closed when readOnly / recordPresentation / switchingProject / tutorialActive / projectRecovery (ADR-0027)
  for (const mode of [
    { readOnly: true, recordPresentation: false, switchingProject: false, tutorialActive: false, projectRecovery: null },
    { readOnly: false, recordPresentation: true, switchingProject: false, tutorialActive: false, projectRecovery: null },
    { readOnly: false, recordPresentation: false, switchingProject: true, tutorialActive: false, projectRecovery: null },
    { readOnly: false, recordPresentation: false, switchingProject: false, tutorialActive: true, projectRecovery: null },
    { readOnly: false, recordPresentation: false, switchingProject: false, tutorialActive: false, projectRecovery: 'missing' as const },
  ]) {
    useWorkbench.setState(mode);
    assert.equal(useWorkbench.getState().wrapNodesInFrame(['n-1', 'n-2']), null);
  }
});

test('F2 store.wrapNodesInFrame respects measured cardSizes so tall work-tier cards are never clipped at the bottom', () => {
  // Tall work-tier cards typically do not persist `node.height`; their real height lives in `cardSizes`.
  const tallA = makeNode('tall-a', { kind: 'thought', question: '长回答节点 A', response: '详尽分析结果' }, {
    position: { x: 120, y: 140 },
  });
  const tallB = makeNode('tall-b', { kind: 'thought', question: '长回答节点 B', response: '对照实验结论' }, {
    position: { x: 600, y: 200 },
  });
  rememberCanvasCardSize(tallA.data, { width: 408, height: 520 });
  rememberCanvasCardSize(tallB.data, { width: 440, height: 480 });
  seedEditableStore([tallA, tallB], ['tall-a', 'tall-b']);

  const frameId = useWorkbench.getState().wrapNodesInFrame(['tall-a', 'tall-b']);
  assert.ok(typeof frameId === 'string' && frameId.length > 0);
  const frame = useWorkbench.getState().nodes.find((n) => n.id === frameId);
  assert.ok(frame);

  const frameBox = nodeRect(frame);
  const expectedRight = Math.max(120 + 408, 600 + 440); // 1040
  const expectedBottom = Math.max(140 + 520, 200 + 480); // 680

  assert.equal(frameBox.x, 120 - 28, 'left edge uses FRAME_ENCLOSE_PAD_X = 28');
  assert.equal(frameBox.y, 140 - 64, 'top edge uses FRAME_ENCLOSE_PAD_TOP = 64');
  assert.equal(frameBox.x + frameBox.width, expectedRight + 28, 'right edge encloses wider measured card + 28px padding');
  assert.equal(
    frameBox.y + frameBox.height,
    expectedBottom + 28,
    'bottom edge encloses tall 520px/480px cards + 28px bottom padding with zero clipping',
  );
});

test('F2 CanvasQuickSearch exposes 新建便签 and 新建区域框 only when editable, and SelectionToolbar exposes 框选为区域 for >= 2 non-frame nodes', async () => {
  const harness = await loadTsxHarness<{
    runChecks: () => {
      editableCommandIds: string[];
      editableCommandLabels: string[];
      readOnlyCommandIds: string[];
      noteTriggered: number;
      frameTriggered: number;
      closedCount: number;
      quickSearchEditableHtml: string;
      quickSearchReadOnlyHtml: string;
      toolbarTwoNonFramesHtml: string;
      toolbarOneFrameOneThoughtHtml: string;
      toolbarTwoFramesHtml: string;
      toolbarReadOnlyHtml: string;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 't2-quicksearch-selection-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { CanvasQuickSearch, buildCanvasQuickSearchCommands } from '../canvas/CanvasQuickSearch.tsx';
      import { SelectionToolbar } from '../canvas/SelectionToolbar.tsx';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';

      function withStore(patch: Record<string, unknown>, fn: () => string): string {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState() as Record<string, unknown>;
        const prev: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) prev[k] = init[k];
        Object.assign(init, patch);
        try {
          return fn();
        } finally {
          Object.assign(init, prev);
        }
      }

      export function runChecks() {
        let noteTriggered = 0;
        let frameTriggered = 0;
        let closedCount = 0;
        const editableCommands = buildCanvasQuickSearchCommands({
          readOnly: false,
          onClose: () => { closedCount += 1; },
          onNewNode: () => {},
          onNewNote: () => { noteTriggered += 1; },
          onNewFrame: () => { frameTriggered += 1; },
          onImport: () => {},
          autoLayoutGraph: () => {},
          requestFit: () => {},
        });
        const readOnlyCommands = buildCanvasQuickSearchCommands({
          readOnly: true,
          onClose: () => {},
          onNewNode: () => {},
          onNewNote: () => { noteTriggered += 100; },
          onNewFrame: () => { frameTriggered += 100; },
          onImport: () => {},
          autoLayoutGraph: () => {},
          requestFit: () => {},
        });

        editableCommands.find((c) => c.id === 'cmd:note')?.run();
        editableCommands.find((c) => c.id === 'cmd:frame')?.run();

        const graph = decodeGraph({
          nodes: [
            { id: 't1', position: { x: 100, y: 100 }, data: { kind: 'thought', question: '节点 1', response: '回答 1' } },
            { id: 'n1', position: { x: 560, y: 100 }, data: { kind: 'note', question: '便签 1' } },
            { id: 'f1', position: { x: 50, y: 50 }, width: 480, height: 320, data: { kind: 'frame', question: '区域 1' } },
            { id: 'f2', position: { x: 600, y: 50 }, width: 480, height: 320, data: { kind: 'frame', question: '区域 2' } },
          ],
          edges: [],
        })!;

        // Render CanvasQuickSearch body via build commands & SelectionToolbar SSR
        const toolbarTwoNonFramesHtml = withStore(
          { readOnly: false, presentation: false, switchingProject: false, nodes: graph.nodes, selectedIds: ['t1', 'n1'] },
          () => renderToStaticMarkup(React.createElement(SelectionToolbar, { onFanIn: () => {} })),
        );
        const toolbarOneFrameOneThoughtHtml = withStore(
          { readOnly: false, presentation: false, switchingProject: false, nodes: graph.nodes, selectedIds: ['t1', 'f1'] },
          () => renderToStaticMarkup(React.createElement(SelectionToolbar, { onFanIn: () => {} })),
        );
        const toolbarTwoFramesHtml = withStore(
          { readOnly: false, presentation: false, switchingProject: false, nodes: graph.nodes, selectedIds: ['f1', 'f2'] },
          () => renderToStaticMarkup(React.createElement(SelectionToolbar, { onFanIn: () => {} })),
        );
        const toolbarReadOnlyHtml = withStore(
          { readOnly: true, presentation: false, switchingProject: false, nodes: graph.nodes, selectedIds: ['t1', 'n1'] },
          () => renderToStaticMarkup(React.createElement(SelectionToolbar, { onFanIn: () => {} })),
        );

        return {
          editableCommandIds: editableCommands.map((c) => c.id),
          editableCommandLabels: editableCommands.map((c) => c.label),
          readOnlyCommandIds: readOnlyCommands.map((c) => c.id),
          noteTriggered,
          frameTriggered,
          closedCount,
          quickSearchEditableHtml: editableCommands.map((c) => c.label).join('|'),
          quickSearchReadOnlyHtml: readOnlyCommands.map((c) => c.label).join('|'),
          toolbarTwoNonFramesHtml,
          toolbarOneFrameOneThoughtHtml,
          toolbarTwoFramesHtml,
          toolbarReadOnlyHtml,
        };
      }
    `,
  });

  try {
    const out = harness.exports.runChecks();
    assert.ok(out.editableCommandIds.includes('cmd:note'));
    assert.ok(out.editableCommandIds.includes('cmd:frame'));
    assert.ok(out.editableCommandLabels.includes('新建便签'));
    assert.ok(out.editableCommandLabels.includes('新建区域框'));
    assert.deepEqual(out.readOnlyCommandIds, ['cmd:fit']);
    assert.equal(out.noteTriggered, 1);
    assert.equal(out.frameTriggered, 1);
    assert.equal(out.closedCount, 2);

    // SelectionToolbar: >= 2 non-frame nodes shows 框选为区域; frame combinations & readOnly hide it
    assert.match(out.toolbarTwoNonFramesHtml, /data-selection-wrap-frame=""/);
    assert.match(out.toolbarTwoNonFramesHtml, /框选为区域/);
    assert.doesNotMatch(out.toolbarOneFrameOneThoughtHtml, /data-selection-wrap-frame|框选为区域/);
    assert.doesNotMatch(out.toolbarTwoFramesHtml, /data-selection-wrap-frame|框选为区域/);
    assert.equal(out.toolbarReadOnlyHtml, '');
  } finally {
    await harness.dispose();
  }
});

test('F2 CanvasRoute wires 4-petal frame action and QuickSearch note/frame commands without bloating CanvasToolbar', () => {
  const routeSrc = readFileSync(resolve(WORKBENCH_SRC_DIR, 'canvas/CanvasRoute.tsx'), 'utf8');
  assert.match(routeSrc, /action === 'frame'/);
  assert.match(routeSrc, /onNewNote=/);
  assert.match(routeSrc, /onNewFrame=/);
});

test('F3 context-menu-layout flips submenus cleanly at viewport edges and resolves nested keyboard navigation', async () => {
  const layout = await import('./context-menu-layout.ts');

  // 1. Default right placement when space is abundant
  const rightPos = layout.computeSubmenuPosition(
    { left: 200, right: 420, top: 300, bottom: 332 },
    210,
    240,
    1440,
    900,
  );
  assert.equal(rightPos.side, 'right');
  assert.equal(rightPos.left, 424);
  assert.equal(rightPos.top, 294);

  // 2. Flip to left side when right side would overflow viewport
  const leftPos = layout.computeSubmenuPosition(
    { left: 1180, right: 1400, top: 300, bottom: 332 },
    210,
    240,
    1440,
    900,
  );
  assert.equal(leftPos.side, 'left');
  assert.equal(leftPos.left, 966);
  assert.equal(leftPos.top, 294);

  // 3. Clamp vertically near bottom edge so submenu never clips offscreen
  const bottomClamped = layout.computeSubmenuPosition(
    { left: 300, right: 520, top: 760, bottom: 792 },
    210,
    240,
    1440,
    900,
  );
  assert.equal(bottomClamped.side, 'right');
  assert.equal(bottomClamped.top, 900 - 240 - 8);

  // 4. Narrow viewport fallback places submenu below trigger without covering trigger
  const narrowFallback = layout.computeSubmenuPosition(
    { left: 80, right: 290, top: 180, bottom: 212 },
    220,
    180,
    375,
    700,
  );
  assert.equal(narrowFallback.side, 'below');
  assert.ok(narrowFallback.top >= 212, 'narrow fallback must sit below trigger');
  assert.ok(narrowFallback.left >= 8 && narrowFallback.left + 220 <= 375 - 8);

  // 5. Keyboard navigation state machine: ArrowRight opens & focuses submenu; ArrowLeft/Escape close one level at a time
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: null, inSubmenu: false, hasInlinePanel: false, isSubmenuTrigger: 'more' },
      'ArrowRight',
    ),
    { type: 'open-submenu', submenu: 'more', focusFirst: true },
  );
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: null, inSubmenu: false, hasInlinePanel: false, isSubmenuTrigger: 'copy' },
      'Enter',
    ),
    { type: 'open-submenu', submenu: 'copy', focusFirst: true },
  );
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: 'more', inSubmenu: true, hasInlinePanel: false, isSubmenuTrigger: null },
      'ArrowLeft',
    ),
    { type: 'close-submenu', focusTrigger: 'more' },
  );
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: 'more', inSubmenu: true, hasInlinePanel: false, isSubmenuTrigger: null },
      'Escape',
    ),
    { type: 'close-submenu', focusTrigger: 'more' },
  );
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: 'more', inSubmenu: true, hasInlinePanel: true, isSubmenuTrigger: null },
      'Escape',
    ),
    { type: 'close-inline-panel' },
  );
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: null, inSubmenu: false, hasInlinePanel: false, isSubmenuTrigger: null },
      'Escape',
    ),
    { type: 'close-menu' },
  );
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: 'more', inSubmenu: true, hasInlinePanel: false, isSubmenuTrigger: null },
      'ArrowDown',
    ),
    { type: 'move-focus', direction: 'next', scope: 'submenu' },
  );
  assert.deepEqual(
    layout.resolveContextMenuKeyAction(
      { activeSubmenu: null, inSubmenu: false, hasInlinePanel: false, isSubmenuTrigger: null },
      'Tab',
    ),
    { type: 'close-menu-no-focus' },
  );
});

test('F3 NodeContextMenu groups Thought, File, Note, Composed View, and Frame menus into <= 10 top-level items with accessible 复制/更多 submenus and visible cleanup', async () => {
  const harness = await loadTsxHarness<{
    renderMenus: () => Record<string, string>;
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 't2-context-menu-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';

      function renderForNode(
        nodeDef: Record<string, unknown>,
        options: { readOnly?: boolean } = {},
      ): string {
        const graph = decodeGraph({ nodes: [nodeDef], edges: [] })!;
        const node = graph.nodes[0];
        const patch: Record<string, unknown> = {
          ready: true,
          source: 'project',
          projectId: 'proj-menu',
          phytoryWorkspaceId: 'ws-menu',
          readOnly: options.readOnly ?? false,
          presentation: false,
          switchingProject: false,
          nodes: graph.nodes,
          edges: [],
          menu: { kind: 'node', x: 320, y: 200, nodeId: node.id },
        };
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState() as Record<string, unknown>;
        const prev: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) prev[k] = init[k];
        Object.assign(init, patch);
        try {
          return renderToStaticMarkup(
            React.createElement(ReactFlowProvider, null, React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
          );
        } finally {
          Object.assign(init, prev);
        }
      }

      export function renderMenus() {
        return {
          thoughtRich: renderForNode({
            id: 't-rich',
            position: { x: 100, y: 100 },
            data: {
              kind: 'thought',
              question: '分析耐盐基因表达差异',
              response: '差异分析显示基因 A 上调显著。',
              dshTurnState: 'completed',
              dshSessionId: 'sess-rich-1',
              displayTitle: '耐盐差异：基因A上调',
              titleLocked: true,
              replayContext: {
                version: 1,
                workspaceId: 'ws-menu',
                filters: [],
                pinnedBlockIds: [],
                activeReportId: null,
              },
            },
          }),
          fileNode: renderForNode({
            id: 'f-src',
            position: { x: 100, y: 100 },
            data: {
              kind: 'file',
              question: 'cohort.pdf',
              workspacePath: 'papers/cohort.pdf',
              displayTitle: '队列论文',
            },
          }),
          noteNode: renderForNode({
            id: 'n-sticky',
            position: { x: 100, y: 100 },
            data: {
              kind: 'note',
              question: '# 观察便签\\n记录口径',
            },
          }),
          composedNode: renderForNode({
            id: 'c-view',
            position: { x: 100, y: 100 },
            data: {
              kind: 'thought',
              question: '组合视图',
              dshSessionId: 'sess-comp-1',
              canvasResearchView: {
                version: 1,
                projectId: 'proj-menu',
                ownerNodeId: 'c-view',
                viewId: 'view-t2-1',
                mode: 'static',
                sourceSessionId: 'sess-comp-1',
                handoffProvenance: {
                  kind: 'workspace-report-stage',
                  reportId: 'r-1',
                  reportKind: 'summary',
                  reportSource: 'preset',
                  workspaceId: 'ws-menu',
                  sessionId: 'sess-comp-1',
                  dedupeKey: 'dk-1',
                  sentAt: '2026-12-10T00:00:00.000Z',
                },
                declarations: [{
                  nodeId: 'c-view',
                  attemptId: 'att-1',
                  sessionId: 'sess-comp-1',
                  requestId: 'req-1',
                  userMessageId: 'msg-1',
                  turn: 1,
                  turnSeq: 1,
                  callId: 'call-1',
                  callSeq: 1,
                  resultSeq: 2,
                  declaration: {
                    view_id: 'view-t2-1',
                    layout: 'column',
                    components: [
                      { id: 'b1', kind: 'summary', source: { type: 'inline' }, title: '结论', markdown: 'ok' },
                      { id: 'b2', kind: 'checklist', source: { type: 'inline' }, title: '备注', markdown: '- ok' },
                    ],
                  },
                }],
              },
            },
          }),
          freeFrame: renderForNode({
            id: 'fr-free',
            position: { x: 80, y: 80 },
            width: 480,
            height: 320,
            data: {
              kind: 'frame',
              question: '方法对比区',
              frameCarry: true,
            },
          }),
          regionFrame: renderForNode({
            id: 'fr-region',
            position: { x: 80, y: 80 },
            width: 480,
            height: 320,
            data: {
              kind: 'frame',
              question: '规格区域',
              phytoryRegionId: 'spec:s1',
              phytoryRegion: { kind: 'spec', slug: 's1', title: '规格区域', totalCount: 2, frontierCount: 1 },
            },
          }),
        };
      }
    `,
  });

  try {
    const out = harness.exports.renderMenus();

    const countTopItems = (html: string) => (html.match(/data-menu-top-item=""/g) ?? []).length;

    // 1. Thought Node (even with locked title + session + replay): <= 10 top-level items across 3 separated sections
    const thoughtTopCount = countTopItems(out.thoughtRich);
    assert.ok(thoughtTopCount > 0 && thoughtTopCount <= 10, `Thought Node top-level items must be <= 10, got ${thoughtTopCount}`);
    assert.match(out.thoughtRich, /data-menu-section="explore"/);
    assert.match(out.thoughtRich, /data-menu-section="organize"/);
    assert.match(out.thoughtRich, /data-menu-section="cleanup"/);
    assert.equal((out.thoughtRich.match(/<hr[^>]*class="wb-menu-sep"/g) ?? []).length, 2, '3 sections must be separated by 2 <hr> dividers');

    // Top-level cleanup actions always visible at bottom without scrolling
    assert.match(out.thoughtRich, /data-menu-top-item=""[^>]*data-workbench-menu-archive=""|data-workbench-menu-archive=""[^>]*data-menu-top-item=""/);
    assert.match(out.thoughtRich, /data-menu-top-item=""[^>]*data-workbench-menu-delete=""|data-workbench-menu-delete=""[^>]*data-menu-top-item=""/);

    // Submenus exist with proper ARIA triggers and preserve all consolidated capabilities
    assert.match(out.thoughtRich, /data-menu-submenu-trigger="copy"[^>]*aria-haspopup="menu"|aria-haspopup="menu"[^>]*data-menu-submenu-trigger="copy"/);
    assert.match(out.thoughtRich, /data-menu-submenu-trigger="more"[^>]*aria-haspopup="menu"|aria-haspopup="menu"[^>]*data-menu-submenu-trigger="more"/);
    const copySubmenu = out.thoughtRich.match(/data-menu-submenu="copy"[\s\S]*?<\/div>/)?.[0] ?? '';
    assert.match(copySubmenu, /复制节点/);
    assert.match(copySubmenu, /复制内容/);
    const moreSubmenu = out.thoughtRich.match(/data-menu-submenu="more"[\s\S]*?<\/div>/)?.[0] ?? '';
    for (const expected of [
      '重命名标题',
      '重新生成标题',
      '解锁自动命名',
      '重新决策卡面视图',
      '覆盖本节点执行通道…',
      '居中聚焦',
      '查看原始会话',
    ]) {
      assert.ok(moreSubmenu.includes(expected), `更多 submenu must preserve "${expected}"`);
    }

    // 2. All other node kinds stay <= 10 top-level items with zero dropped capabilities
    for (const [kind, html] of Object.entries(out)) {
      const topCount = countTopItems(html);
      assert.ok(topCount > 0 && topCount <= 10, `${kind} top-level menu items must be <= 10, got ${topCount}`);
    }
    assert.match(out.fileNode, /在资料阅读器中打开/);
    assert.match(out.fileNode, /data-workbench-menu-edit-alias=""/);
    assert.match(out.fileNode, /data-workbench-menu-clear-alias=""/);
    assert.doesNotMatch(out.fileNode, /data-workbench-menu-collapse=""/);
    assert.doesNotMatch(out.noteNode, /data-workbench-menu-collapse=""/);
    assert.doesNotMatch(out.noteNode, /data-workbench-menu-override-channel=""/);
    assert.match(out.composedNode, /在右侧整理视图/);
    assert.match(out.composedNode, /data-workbench-menu-move-composed-block-up=""/);
    assert.match(out.composedNode, /data-workbench-menu-hide-composed-view=""/);
    assert.match(out.freeFrame, /data-workbench-menu-rename-frame=""/);
    assert.match(out.freeFrame, /data-workbench-menu-suggest-frame-title=""/);
    assert.doesNotMatch(out.regionFrame, /data-workbench-menu-rename-frame|data-workbench-menu-suggest-frame-title/);
  } finally {
    await harness.dispose();
  }
});

