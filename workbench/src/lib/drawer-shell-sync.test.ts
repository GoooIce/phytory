import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { decodeGraph } from './model.ts';
import {
  OPEN_CARD_FULLSCREEN_EVENT,
  emitOpenCardFullscreen,
  nodeSupportsCardFullscreenModal,
  resolveDrawerNodeIdentity,
  resolveDrawerSelectionFollowTarget,
} from './drawer-shell-sync.ts';
import { resetWorkbenchStore, syncWorkbenchSsrState } from './test-adapters.ts';
import { enableTsxSsrEnvironment } from './test-tsx-ssr.ts';

const restoreTsxEnv = enableTsxSsrEnvironment({ portalInline: true });
after(() => {
  resetWorkbenchStore();
  restoreTsxEnv();
});

function makeNode(id: string, data: Record<string, unknown>, runtimeOverlay?: Record<string, unknown>) {
  const graph = decodeGraph({
    nodes: [{ id, position: { x: 0, y: 0 }, data }],
    edges: [],
  })!;
  const node = graph.nodes[0];
  if (runtimeOverlay) {
    Object.assign(node.data, runtimeOverlay);
  }
  return node;
}

test('resolveDrawerNodeIdentity resolves kind badge and semantic title across node types (zh/en)', () => {
  const thoughtWithAlias = makeNode('n-thought-alias', {
    kind: 'thought',
    displayTitle: '批次校正结论',
    question: '长问题文本不应盖过语义标题',
    response: '结论正文',
  });
  const thoughtFallback = makeNode('n-thought-fallback', {
    kind: 'thought',
    question: '比较方案 A 与方案 B 的方差稳定性',
    response: '方案 A 更稳定',
  });
  const workItemNode = makeNode(
    'n-work',
    { kind: 'thought', question: '旧工作项占位问题' },
    {
      workItemProjection: {
        item: {
          id: 'TRI-12',
          kind: 'triage',
          domain: 'triage',
          title: '修复 CSV 编码导入异常',
          state: 'ready-for-agent',
          body: '详细说明',
          relativePath: '.phytory/work/triage/TRI-12.md',
          updatedAt: '2026-12-12T00:00:00Z',
        },
        linkedArtifacts: [],
        blockers: [],
        isFrontier: false,
        isAttention: false,
        isRecoverable: false,
        activeLease: null,
      },
    },
  );
  const composedNode = makeNode('n-composed', {
    kind: 'thought',
    question: '默认问题',
    displayTitle: '临床队列对照图板',
    canvasResearchView: {
      kind: 'saved',
      viewId: 'view-1',
      title: '原始视图标题',
      ownerNodeId: 'n-thought-alias',
      declarations: [],
    },
  });
  const noteNode = makeNode('n-note', {
    kind: 'note',
    question: '# 实验备忘\n记录采样时间窗口',
  });
  const linkNode = makeNode('n-link', {
    kind: 'link',
    linkTitle: 'Nature Methods 基准论文',
    linkUrl: 'https://example.org/paper',
  });

  assert.deepEqual(resolveDrawerNodeIdentity(thoughtWithAlias, 'zh'), {
    kindLabel: '思维节点',
    title: '批次校正结论',
    kindTone: 'thought',
  });
  assert.deepEqual(resolveDrawerNodeIdentity(thoughtWithAlias, 'en'), {
    kindLabel: 'Thought',
    title: '批次校正结论',
    kindTone: 'thought',
  });

  const fallbackZh = resolveDrawerNodeIdentity(thoughtFallback, 'zh');
  assert.equal(fallbackZh.kindLabel, '思维节点');
  assert.match(fallbackZh.title, /比较方案 A/);

  assert.deepEqual(resolveDrawerNodeIdentity(workItemNode, 'zh'), {
    kindLabel: '接诊单',
    title: '修复 CSV 编码导入异常',
    kindTone: 'work',
  });
  assert.deepEqual(resolveDrawerNodeIdentity(workItemNode, 'en'), {
    kindLabel: 'Triage item',
    title: '修复 CSV 编码导入异常',
    kindTone: 'work',
  });

  assert.deepEqual(resolveDrawerNodeIdentity(composedNode, 'zh'), {
    kindLabel: '组合视图',
    title: '临床队列对照图板',
    kindTone: 'composed',
  });
  assert.deepEqual(resolveDrawerNodeIdentity(composedNode, 'en'), {
    kindLabel: 'Composed View',
    title: '临床队列对照图板',
    kindTone: 'composed',
  });

  assert.deepEqual(resolveDrawerNodeIdentity(noteNode, 'zh'), {
    kindLabel: '便签',
    title: '实验备忘',
    kindTone: 'note',
  });
  assert.deepEqual(resolveDrawerNodeIdentity(noteNode, 'en'), {
    kindLabel: 'Note',
    title: '实验备忘',
    kindTone: 'note',
  });

  assert.deepEqual(resolveDrawerNodeIdentity(linkNode, 'zh'), {
    kindLabel: '链接',
    title: 'Nature Methods 基准论文',
    kindTone: 'link',
  });
});

test('resolveDrawerSelectionFollowTarget follows unpinned single non-file non-archived selection and preserves blank pane / pinned state', () => {
  const nThought1 = makeNode('n-1', { kind: 'thought', question: 'Q1' });
  const nThought2 = makeNode('n-2', { kind: 'thought', question: 'Q2' });
  const nFile = makeNode('n-file', { kind: 'file', attachmentNames: ['a.pdf'] });
  const nArchived = makeNode('n-arch', { kind: 'thought', question: 'Old', archived: true });
  const nodes = [nThought1, nThought2, nFile, nArchived];

  // Unpinned & open: switches to newly selected non-file, non-archived node
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: true,
      pinned: false,
      currentDrawerNodeId: 'n-1',
      selectedIds: ['n-2'],
      selectedId: 'n-2',
      nodes,
    }),
    'n-2',
  );

  // Pinned: ignores selection change
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: true,
      pinned: true,
      currentDrawerNodeId: 'n-1',
      selectedIds: ['n-2'],
      selectedId: 'n-2',
      nodes,
    }),
    null,
  );

  // Blank pane click (empty selection): returns null so open drawer remains intact
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: true,
      pinned: false,
      currentDrawerNodeId: 'n-1',
      selectedIds: [],
      selectedId: null,
      nodes,
    }),
    null,
  );

  // Multi-select: returns null
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: true,
      pinned: false,
      currentDrawerNodeId: 'n-1',
      selectedIds: ['n-1', 'n-2'],
      selectedId: 'n-2',
      nodes,
    }),
    null,
  );

  // Selecting a file node or archived node: does not hijack drawer
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: true,
      pinned: false,
      currentDrawerNodeId: 'n-1',
      selectedIds: ['n-file'],
      selectedId: 'n-file',
      nodes,
    }),
    null,
  );
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: true,
      pinned: false,
      currentDrawerNodeId: 'n-1',
      selectedIds: ['n-arch'],
      selectedId: 'n-arch',
      nodes,
    }),
    null,
  );

  // Drawer closed: never auto-opens on single click
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: false,
      pinned: false,
      currentDrawerNodeId: null,
      selectedIds: ['n-2'],
      selectedId: 'n-2',
      nodes,
    }),
    null,
  );

  // Selecting already-inspected node: no-op
  assert.equal(
    resolveDrawerSelectionFollowTarget({
      drawerOpen: true,
      pinned: false,
      currentDrawerNodeId: 'n-1',
      selectedIds: ['n-1'],
      selectedId: 'n-1',
      nodes,
    }),
    null,
  );
});

test('nodeSupportsCardFullscreenModal matches cards with CardFullscreenModal and emitOpenCardFullscreen dispatches event', () => {
  assert.equal(nodeSupportsCardFullscreenModal(makeNode('t1', { kind: 'thought', question: 'Q' })), true);
  assert.equal(nodeSupportsCardFullscreenModal(makeNode('n1', { kind: 'note', question: 'Note' })), true);
  assert.equal(nodeSupportsCardFullscreenModal(makeNode('l1', { kind: 'link', linkUrl: 'https://a.test' })), true);
  assert.equal(nodeSupportsCardFullscreenModal(makeNode('c1', {
    kind: 'thought',
    canvasResearchView: { kind: 'saved', viewId: 'v1', title: 'V', ownerNodeId: 't1', declarations: [] },
  })), true);
  assert.equal(nodeSupportsCardFullscreenModal(makeNode('f1', { kind: 'file' })), false);
  assert.equal(nodeSupportsCardFullscreenModal(makeNode('fr1', { kind: 'frame' })), false);
  assert.equal(nodeSupportsCardFullscreenModal(makeNode(
    'd1',
    { kind: 'thought', dshTurnState: 'draft' },
    { questionDraft: { goal: 'Draft' } },
  )), false);
  assert.equal(nodeSupportsCardFullscreenModal(makeNode(
    'w1',
    { kind: 'thought' },
    {
      workItemProjection: {
        item: {
          id: 'WI-1',
          kind: 'decision',
          domain: 'wayfinder',
          title: 'Dec',
          state: 'open',
          body: '',
          relativePath: '.phytory/work/x.md',
          updatedAt: '2026-12-12T00:00:00Z',
        },
        linkedArtifacts: [],
        blockers: [],
        isFrontier: false,
        isAttention: false,
        isRecoverable: false,
        activeLease: null,
      },
    },
  )), false);

  const dispatched: CustomEvent<{ nodeId: string }>[] = [];
  const fakeWindow = {
    dispatchEvent(event: Event) {
      dispatched.push(event as CustomEvent<{ nodeId: string }>);
      return true;
    },
  };
  emitOpenCardFullscreen('t1', { target: fakeWindow as unknown as Window });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, OPEN_CARD_FULLSCREEN_EVENT);
  assert.equal(dispatched[0].detail.nodeId, 't1');
});

test('ActiveDrawerNodeContext exposes activeDrawerNodeId and CanvasRoute wires selection-follow + pin', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const ctxMod = await import('../canvas/CanvasSemanticContexts.tsx') as Record<string, unknown>;

  assert.equal(typeof ctxMod.useActiveDrawerNodeId, 'function', 'useActiveDrawerNodeId must be exported');
  assert.equal(typeof ctxMod.useIsActiveDrawerNode, 'function', 'useIsActiveDrawerNode must be exported');

  const Provider = ctxMod.CanvasSemanticContextsProvider as React.ComponentType<{
    semanticLineage: null;
    premiseDriftMap: null;
    activeDrawerNodeId?: string | null;
    children?: React.ReactNode;
  }>;
  const useActiveDrawerNodeId = ctxMod.useActiveDrawerNodeId as () => string | null;
  const useIsActiveDrawerNode = ctxMod.useIsActiveDrawerNode as (nodeId: string) => boolean;

  function Probe({ id }: { id: string }) {
    const activeId = useActiveDrawerNodeId();
    const isInspecting = useIsActiveDrawerNode(id);
    return React.createElement('span', {
      'data-active': activeId ?? 'none',
      'data-inspecting': isInspecting ? 'yes' : 'no',
    });
  }

  const activeHtml = renderToStaticMarkup(
    React.createElement(
      Provider,
      { semanticLineage: null, premiseDriftMap: null, activeDrawerNodeId: 'n-1' },
      React.createElement(Probe, { id: 'n-1' }),
      React.createElement(Probe, { id: 'n-2' }),
    ),
  );
  assert.match(activeHtml, /data-active="n-1" data-inspecting="yes"/);
  assert.match(activeHtml, /data-active="n-1" data-inspecting="no"/);

  const defaultHtml = renderToStaticMarkup(React.createElement(Probe, { id: 'n-1' }));
  assert.match(defaultHtml, /data-active="none" data-inspecting="no"/);

  const canvasRouteSrc = readFileSync(resolve(import.meta.dirname, '../canvas/CanvasRoute.tsx'), 'utf8');
  assert.match(canvasRouteSrc, /drawerPinned/);
  assert.match(canvasRouteSrc, /resolveDrawerSelectionFollowTarget/);
  assert.match(canvasRouteSrc, /activeDrawerNodeId=\{drawerOpen/);
  assert.match(canvasRouteSrc, /pinned=\{drawerPinned\}/);
  assert.match(canvasRouteSrc, /onTogglePin=/);
  assert.match(
    canvasRouteSrc,
    /if\s*\(\s*sourceReader\s*!==\s*null\s*&&\s*drawerState\s*!==\s*null\s*\)\s*\{[\s\S]*?setDrawerPinned\(false\)[\s\S]*?setDrawerState\(null\)/,
    'Source Reader opening must reset drawerPinned along with drawerState',
  );
});

test('CanvasRightDrawer displays node identity, Pin toggle, Fullscreen bridge, hides expand on overlay, and removes host chat footer (zh/en)', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');
  const { useWorkbench } = await import('../store.ts');

  const thought = makeNode('t-drawer', {
    kind: 'thought',
    displayTitle: '代谢通路假设校验',
    question: '验证代谢通路 A 是否显著富集',
    response: '富集结果显著（FDR < 0.01）。',
    dshTurnState: 'completed',
    dshSessionId: 'sess-drawer-1',
    tokenCount: 135000,
  });
  const workItem = makeNode(
    'w-drawer',
    { kind: 'thought', question: 'placeholder' },
    {
      workItemProjection: {
        item: {
          id: 'DEC-7',
          kind: 'decision',
          domain: 'wayfinder',
          title: '确定批次校正阈值',
          state: 'open',
          body: '正文',
          relativePath: '.phytory/work/decisions/DEC-7.md',
          updatedAt: '2026-12-12T00:00:00Z',
        },
        linkedArtifacts: [],
        blockers: [],
        isFrontier: false,
        isAttention: false,
        isRecoverable: false,
        activeLease: null,
      },
    },
  );

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-t1-drawer',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [thought, workItem],
      edges: [],
    });

    const dockedZh = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, {
        node: thought,
        overlay: false,
        pinned: false,
        onTogglePin: () => {},
        onWidthChange: () => {},
        onToggleExpand: () => {},
        onClose: () => {},
      }),
    );
    assert.match(dockedZh, /data-drawer-node-kind="thought"[^>]*>思维节点</);
    assert.match(dockedZh, /data-drawer-node-title=""[^>]*>代谢通路假设校验</);
    assert.match(dockedZh, /data-smart-zone=/);
    assert.match(dockedZh, /data-drawer-pin=""[^>]*aria-pressed="false"[^>]*>固定</);
    assert.match(dockedZh, /data-drawer-fullscreen=""[^>]*>全屏</);
    assert.match(dockedZh, /data-drawer-expand=""/);
    assert.match(dockedZh, /data-drawer-resizer=""/);
    assert.doesNotMatch(dockedZh, /data-drawer-open-dsh|在原生宿主对话打开|data-drawer-secondary-actions/);

    const pinnedOverlayZh = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, {
        node: thought,
        overlay: true,
        pinned: true,
        onTogglePin: () => {},
        onWidthChange: () => {},
        onToggleExpand: () => {},
        onClose: () => {},
      }),
    );
    assert.match(pinnedOverlayZh, /data-drawer-pin=""[^>]*aria-pressed="true"[^>]*>已固定</);
    assert.doesNotMatch(pinnedOverlayZh, /data-drawer-expand=""/, 'narrow overlay drawer must hide dead widen button');
    assert.doesNotMatch(pinnedOverlayZh, /data-drawer-resizer/, 'narrow overlay drawer must hide resizer');

    const workItemZh = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, {
        node: workItem,
        overlay: false,
        pinned: false,
        onTogglePin: () => {},
        onClose: () => {},
      }),
    );
    assert.match(workItemZh, /data-drawer-node-kind="work"[^>]*>决策票</);
    assert.match(workItemZh, /data-drawer-node-title=""[^>]*>确定批次校正阈值</);
    assert.doesNotMatch(workItemZh, /data-drawer-fullscreen/, 'work item without fullscreen modal must not show dead fullscreen button');

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-t1-drawer',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'en',
      nodes: [thought, workItem],
      edges: [],
    });
    const enHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, {
        node: { ...thought, data: { ...thought.data, displayTitle: 'Batch effect check', question: 'Check batch effect', response: 'Significant.' } },
        overlay: false,
        pinned: true,
        onTogglePin: () => {},
        onToggleExpand: () => {},
        onClose: () => {},
      }),
    );
    assert.match(enHtml, /data-drawer-node-kind="thought"[^>]*>Thought</);
    assert.match(enHtml, /data-drawer-node-title=""[^>]*>Batch effect check</);
    assert.match(enHtml, /data-drawer-pin=""[^>]*aria-pressed="true"[^>]*>Pinned</);
    assert.match(enHtml, /data-drawer-fullscreen=""[^>]*>Fullscreen</);
    assert.doesNotMatch(enHtml, /[\u4e00-\u9fff]/, 'en drawer shell must not leak Chinese characters');
  } finally {
    void useWorkbench;
    resetWorkbenchStore();
  }
});

test('CardFullscreenModal renders optional headerActions alongside Exit Fullscreen', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CardFullscreenModal } = await import('../canvas/CardFullscreenModal.tsx');

  const fakeRoot = {} as unknown as ShadowRoot;
  const html = renderToStaticMarkup(
    React.createElement(
      CardFullscreenModal as never,
      {
        open: true,
        title: '全屏桥接测试',
        root: fakeRoot,
        onClose: () => {},
        headerActions: React.createElement(
          React.Fragment,
          null,
          React.createElement('button', { type: 'button', 'data-fullscreen-copy-response': '' }, '复制回答'),
          React.createElement('button', { type: 'button', 'data-fullscreen-open-drawer': '' }, '返回详情'),
        ),
      },
      React.createElement('div', null, 'Body'),
    ),
  );
  const head = html.match(/<header class="wb-card-fullscreen-head">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.match(head, /data-fullscreen-copy-response=""/);
  assert.match(head, /data-fullscreen-open-drawer=""/);
  assert.match(head, /data-card-fullscreen-close=""/);
});

test('ThoughtNodeCard, WorkItemNodeCard, and CanvasComposedViewCard highlight active inspecting state and wire fullscreen bridge', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ReactFlowProvider } = await import('@xyflow/react');
  const { CanvasSemanticContextsProvider } = await import('../canvas/CanvasSemanticContexts.tsx');
  const { ThoughtNodeCard } = await import('../canvas/nodes/ThoughtNodeCard.tsx');
  const { WorkItemNodeCard } = await import('../canvas/nodes/WorkItemNodeCard.tsx');
  const { CanvasComposedViewCard } = await import('../canvas/CanvasComposedViewCard.tsx');

  const thought = makeNode('t-inspect', {
    kind: 'thought',
    question: '验证指标',
    response: '结果正常',
    dshTurnState: 'completed',
  });
  const workItem = makeNode(
    'w-inspect',
    { kind: 'thought', question: 'placeholder' },
    {
      workItemProjection: {
        item: {
          id: 'TRI-9',
          kind: 'triage',
          domain: 'triage',
          title: '核对缺失值阈值',
          state: 'needs-triage',
          body: '说明正文',
          relativePath: '.phytory/work/triage/TRI-9.md',
          updatedAt: '2026-12-12T00:00:00Z',
        },
        linkedArtifacts: [],
        blockers: [],
        isFrontier: false,
        isAttention: false,
        isRecoverable: false,
        activeLease: null,
      },
    },
  );
  const composed = makeNode('c-inspect', {
    kind: 'thought',
    question: '对照视图',
    canvasResearchView: {
      kind: 'saved',
      viewId: 'view-inspect',
      title: '对照视图',
      ownerNodeId: 't-inspect',
      declarations: [],
    },
  });

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-inspect',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [thought, workItem, composed],
      edges: [],
    });

    const wrap = (activeId: string | null, el: React.ReactElement) =>
      renderToStaticMarkup(
        React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage: null, premiseDriftMap: null, activeDrawerNodeId: activeId, children: el },
          ),
        ),
      );

    const thoughtActive = wrap('t-inspect', React.createElement(ThoughtNodeCard, { id: 't-inspect', data: thought.data as never, selected: false } as never));
    const thoughtIdle = wrap('other', React.createElement(ThoughtNodeCard, { id: 't-inspect', data: thought.data as never, selected: false } as never));
    assert.match(thoughtActive, /is-inspecting/);
    assert.match(thoughtActive, /wb-toolbar-btn--primary[^>]*data-card-open-drawer="t-inspect"[^>]*>查看中</);
    assert.doesNotMatch(thoughtIdle, /is-inspecting/);
    assert.match(thoughtIdle, /data-card-open-drawer="t-inspect"[^>]*>详情</);

    const workActive = wrap('w-inspect', React.createElement(WorkItemNodeCard, { id: 'w-inspect', data: workItem.data as never, selected: false } as never));
    const workIdle = wrap(null, React.createElement(WorkItemNodeCard, { id: 'w-inspect', data: workItem.data as never, selected: false } as never));
    assert.match(workActive, /is-inspecting/);
    assert.match(workActive, /wb-toolbar-btn--primary[^>]*data-card-open-drawer="w-inspect"[^>]*>查看中</);
    assert.doesNotMatch(workIdle, /is-inspecting/);
    assert.match(workIdle, /data-card-open-drawer="w-inspect"[^>]*>详情</);

    const composedActive = wrap('c-inspect', React.createElement(CanvasComposedViewCard, { id: 'c-inspect', data: composed.data as never, selected: false } as never));
    const composedIdle = wrap(null, React.createElement(CanvasComposedViewCard, { id: 'c-inspect', data: composed.data as never, selected: false } as never));
    assert.match(composedActive, /is-inspecting/);
    assert.match(composedActive, /wb-toolbar-btn--primary[^>]*data-card-open-drawer="c-inspect"[^>]*>查看中</);
    assert.doesNotMatch(composedIdle, /is-inspecting/);
    assert.match(composedIdle, /data-card-open-drawer="c-inspect"[^>]*>详情</);

    // Non-file ContentNodeCard (note/link) and FrameNodeCard show inspecting ring + 查看中 / Viewing header pill; file cards do not
    const { ContentNodeCard } = await import('../canvas/nodes/ContentNodeCard.tsx');
    const { FrameNodeCard } = await import('../canvas/nodes/FrameNodeCard.tsx');
    const noteNode = makeNode('n-inspect', { kind: 'note', question: '实验便签' });
    const fileNode = makeNode('f-inspect', { kind: 'file', question: 'paper.pdf', attachmentNames: ['paper.pdf'] });
    const frameNode = makeNode('fr-inspect', { kind: 'frame', question: '探索区域' });

    const noteActiveZh = wrap('n-inspect', React.createElement(ContentNodeCard, { id: 'n-inspect', data: noteNode.data as never, selected: false } as never));
    const noteIdleZh = wrap(null, React.createElement(ContentNodeCard, { id: 'n-inspect', data: noteNode.data as never, selected: false } as never));
    assert.match(noteActiveZh, /is-inspecting/);
    assert.match(noteActiveZh, /data-card-inspecting-badge=""[^>]*>查看中</);
    assert.doesNotMatch(noteIdleZh, /data-card-inspecting-badge/);

    const fileActiveZh = wrap('f-inspect', React.createElement(ContentNodeCard, { id: 'f-inspect', data: fileNode.data as never, selected: false } as never));
    assert.doesNotMatch(fileActiveZh, /data-card-inspecting-badge/);

    const frameActiveZh = wrap('fr-inspect', React.createElement(FrameNodeCard, { id: 'fr-inspect', data: frameNode.data as never, selected: false } as never));
    const frameIdleZh = wrap(null, React.createElement(FrameNodeCard, { id: 'fr-inspect', data: frameNode.data as never, selected: false } as never));
    assert.match(frameActiveZh, /wb-frame[^"]*is-inspecting/);
    assert.match(frameActiveZh, /data-card-inspecting-badge=""[^>]*>查看中</);
    assert.doesNotMatch(frameIdleZh, /is-inspecting/);
    assert.doesNotMatch(frameIdleZh, /data-card-inspecting-badge/);

    // EN parity for ContentNodeCard & FrameNodeCard inspecting badge
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-inspect',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'en',
      nodes: [thought, workItem, composed, noteNode, fileNode, frameNode],
      edges: [],
    });
    const noteActiveEn = wrap('n-inspect', React.createElement(ContentNodeCard, { id: 'n-inspect', data: noteNode.data as never, selected: false } as never));
    const frameActiveEn = wrap('fr-inspect', React.createElement(FrameNodeCard, { id: 'fr-inspect', data: frameNode.data as never, selected: false } as never));
    assert.match(noteActiveEn, /data-card-inspecting-badge=""[^>]*>Viewing</);
    assert.match(frameActiveEn, /data-card-inspecting-badge=""[^>]*>Viewing</);

    // Source-level verification of shared useCardFullscreenBridge + fullscreen headerActions across the 3 fullscreen-capable cards
    const modalSrc = readFileSync(resolve(import.meta.dirname, '../canvas/CardFullscreenModal.tsx'), 'utf8');
    const thoughtSrc = readFileSync(resolve(import.meta.dirname, '../canvas/nodes/ThoughtNodeCard.tsx'), 'utf8');
    const contentSrc = readFileSync(resolve(import.meta.dirname, '../canvas/nodes/ContentNodeCard.tsx'), 'utf8');
    const composedSrc = readFileSync(resolve(import.meta.dirname, '../canvas/CanvasComposedViewCard.tsx'), 'utf8');
    assert.match(modalSrc, /export function useCardFullscreenBridge/, 'CardFullscreenModal must export shared useCardFullscreenBridge');
    assert.match(modalSrc, /OPEN_CARD_FULLSCREEN_EVENT/, 'useCardFullscreenBridge must listen for wb-open-card-fullscreen');
    for (const [label, src] of [['ThoughtNodeCard', thoughtSrc], ['ContentNodeCard', contentSrc], ['CanvasComposedViewCard', composedSrc]] as const) {
      assert.match(src, /useCardFullscreenBridge\(/, `${label} must use shared useCardFullscreenBridge`);
      assert.match(src, /data-fullscreen-open-drawer=""/, `${label} fullscreen modal must offer 返回详情`);
    }
    assert.match(thoughtSrc, /data-fullscreen-copy-response=""/, 'ThoughtNodeCard fullscreen modal must offer 复制回答');
  } finally {
    resetWorkbenchStore();
  }
});

test('workbench.css defines drawer identity header, card is-inspecting ring, fullscreen header actions, and wide table horizontal scroll', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const css = readFileSync(resolve(import.meta.dirname, '../styles/workbench.css'), 'utf8');

  assert.match(css, /\.wb-right-drawer-identity\s*\{/);
  assert.match(css, /\.wb-drawer-kind-badge\s*\{/);
  assert.match(css, /\.wb-drawer-head-title\s*\{[^}]*truncate/);
  assert.match(css, /\.wb-right-drawer-actions\s*\{/);
  assert.match(css, /\.wb-node\.is-inspecting\s*\{[^}]*border-botanical/);
  assert.match(css, /\.wb-frame\.is-inspecting\s*\{[^}]*border-botanical/);
  assert.match(css, /\.wb-card-inspecting-badge\s*\{/);
  assert.match(css, /\.wb-card-fullscreen-actions\s*\{/);
  assert.match(css, /\.wb-markdown-view\s+\.wb-md-table-wrap\s*\{[^}]*overflow-x-auto/);
  assert.match(css, /\.wb-markdown-view\s+th\s*\{[^}]*whitespace-nowrap/);
  assert.match(css, /\.wb-drawer-markdown\s+\.wb-md-table-wrap\s+td[\s\S]*?min-width:/);
});
