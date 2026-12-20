import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
import { makeTestNode, resetWorkbenchStore, syncWorkbenchSsrState } from './test-adapters.ts';
import { enableTsxSsrEnvironment } from './test-tsx-ssr.ts';

const restoreTsxEnv = enableTsxSsrEnvironment({ portalInline: true });
after(() => {
  resetWorkbenchStore();
  restoreTsxEnv();
});

test('F8: ContentNodeCard omits exposed header delete button for file, note, and link cards while preserving primary read/fullscreen actions', async () => {
  const { ContentNodeCard } = await import('../canvas/nodes/ContentNodeCard.tsx');
  try {
    const fileNode = makeTestNode('file-1', {
      kind: 'file',
      question: 'report.pdf',
      attachmentNames: ['report.pdf'],
      sourceOrigin: 'workspace-ref',
      workspacePath: 'papers/report.pdf',
      workspacePathStatus: 'matched',
    });
    const noteNode = makeTestNode('note-1', {
      kind: 'note',
      question: '这是一条实验便签',
      attachmentNames: [],
    });
    const linkNode = makeTestNode('link-1', {
      kind: 'link',
      question: 'https://example.com/spec',
      attachmentNames: [],
    });

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-f8',
      readOnly: false,
      locale: 'zh',
      nodes: [fileNode, noteNode, linkNode],
      edges: [],
      zoomTier: 'work',
    });

    const wrap = (node: typeof fileNode) => renderToStaticMarkup(
      createElement(
        ReactFlowProvider,
        null,
        createElement(ContentNodeCard, { id: node.id, data: node.data, selected: false } as never),
      ),
    );

    for (const [label, node, expectedPrimaryAttr] of [
      ['file', fileNode, 'data-card-read=""'],
      ['note', noteNode, 'data-card-fullscreen=""'],
      ['link', linkNode, 'data-card-fullscreen=""'],
    ] as const) {
      const html = wrap(node);
      assert.ok(html.includes(expectedPrimaryAttr), `${label} card must preserve primary action ${expectedPrimaryAttr}`);
      assert.doesNotMatch(
        html,
        /wb-icon-btn--danger|aria-label="删除节点"|aria-label="Delete node"/,
        `${label} card header must NOT render exposed delete button`,
      );
    }
  } finally {
    resetWorkbenchStore();
  }
});

test('F8: WorkItemNodeCard places details drawer button in card header in both writable and read-only modes', async () => {
  const { WorkItemNodeCard } = await import('../canvas/nodes/WorkItemNodeCard.tsx');
  try {
    const workItemNode = makeTestNode('wi-1', {
      kind: 'thought',
      question: 'SLICE-1: 统一卡头',
      workItemProjection: {
        item: {
          id: 'SLICE-1',
          kind: 'slice',
          domain: 'spec',
          title: '统一卡头',
          body: '正文内容',
          state: 'todo',
          relativePath: '.phytory/work/slices/SLICE-1.md',
        },
        blockers: [],
        linkedArtifacts: [],
        isFrontier: true,
        isAttention: false,
        isRecoverable: false,
      } as never,
    });

    for (const readOnly of [false, true]) {
      syncWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'p-f8',
        readOnly,
        locale: 'zh',
        nodes: [workItemNode],
        edges: [],
        zoomTier: 'work',
      });
      const html = renderToStaticMarkup(
        createElement(
          ReactFlowProvider,
          null,
          createElement(WorkItemNodeCard, { id: workItemNode.id, data: workItemNode.data, selected: false } as never),
        ),
      );
      const headerHtml = html.match(/<header class="wb-work-card-head[^"]*">([\s\S]*?)<\/header>/)?.[1] ?? '';
      assert.match(
        headerHtml,
        /data-card-open-drawer="wi-1"/,
        `WorkItemNodeCard header must contain details drawer button when readOnly=${String(readOnly)}`,
      );
      assert.equal(
        (html.match(/data-card-open-drawer="wi-1"/g) ?? []).length,
        1,
        `WorkItemNodeCard must render exactly one details drawer button when readOnly=${String(readOnly)}`,
      );
      const controlsHtml = html.match(/<div class="wb-work-controls[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
      assert.doesNotMatch(
        controlsHtml,
        /data-card-open-drawer/,
        'WorkItemNodeCard details drawer button must be moved out of .wb-work-controls',
      );
    }
  } finally {
    resetWorkbenchStore();
  }
});

test('F7: clampContextMenuPosition and computeSubmenuPosition stay within .wb-stage bounds and never overlap left sidebar', async () => {
  const layout = await import('./context-menu-layout.ts');
  const stageBounds = { left: 260, top: 96, right: 1440, bottom: 900 };

  // Left-edge canvas click right next to sidebar stays inside stage (never drifts over sidebar)
  const leftEdge = layout.clampContextMenuPosition(262, 120, 220, 340, 1440, 900, 8, stageBounds);
  assert.equal(leftEdge.left, 268);
  assert.equal(leftEdge.top, 120);

  // Click coordinate erroneously inside sidebar or above toolbar clamps into stage bounds
  const outsideLeftTop = layout.clampContextMenuPosition(120, 40, 220, 340, 1440, 900, 8, stageBounds);
  assert.equal(outsideLeftTop.left, 268);
  assert.equal(outsideLeftTop.top, 104);

  // Normal interior click stays anchored directly at pointer
  const interior = layout.clampContextMenuPosition(420, 240, 220, 340, 1440, 900, 8, stageBounds);
  assert.deepEqual(interior, { left: 420, top: 240 });

  // Submenu near right edge flips left only if it does not cross stageBounds.left
  const submenuNarrowStage = layout.computeSubmenuPosition(
    { left: 320, right: 540, top: 200, bottom: 232 },
    216,
    240,
    600,
    900,
    { bounds: { left: 260, top: 96, right: 600, bottom: 900 } },
  );
  assert.equal(submenuNarrowStage.side, 'below');
  assert.ok(submenuNarrowStage.left >= 268, `submenu left (${submenuNarrowStage.left}) must stay inside stage`);

  // Intersecting stage rect with viewport clamps negative or overflow edges
  const intersected = layout.intersectBoundsWithViewport(
    { left: 260, top: 96, right: 1600, bottom: 950 },
    1440,
    900,
  );
  assert.deepEqual(intersected, { left: 260, top: 96, right: 1440, bottom: 900 });

  // Fallback when stage rect is missing
  assert.deepEqual(
    layout.intersectBoundsWithViewport(null, 1440, 900),
    { left: 0, top: 0, right: 1440, bottom: 900 },
  );

  // NodeContextMenu wires .wb-stage bounds into both clamp and submenu layout
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const menuSrc = readFileSync(resolve(import.meta.dirname, '../canvas/NodeContextMenu.tsx'), 'utf8');
  assert.match(menuSrc, /closest\(['"]\.wb-stage['"]\)/);
  assert.match(menuSrc, /intersectBoundsWithViewport/);
});

test('F6: SourceDegradationCard aligns copy with available actions and exposes bind-workspace recovery for unbound workspace refs', async () => {
  const { SourceDegradationCard } = await import('../canvas/materials/SourceDegradationCard.tsx');
  const { SourceReaderPanel } = await import('../canvas/SourceReaderPanel.tsx');
  try {
    // 1. Unsupported file with NO system app action & NO handle (e.g. read-only / no host) must NOT give dead system-app guidance
    for (const locale of ['zh', 'en'] as const) {
      syncWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'p-f6',
        readOnly: true,
        locale,
        nodes: [],
        edges: [],
      });
      const staticHtml = renderToStaticMarkup(createElement(SourceDegradationCard, {
        title: 'archive.bin',
        formatLabel: 'application/octet-stream',
        code: 'unsupported',
        resolvedPath: 'data/archive.bin',
        canOpenSystemApp: false,
      }));
      assert.doesNotMatch(
        staticHtml,
        /请使用系统默认应用打开|Open with the system default application|data-open-system-app/,
        `locale=${locale} static unsupported card must not give dead system-app guidance`,
      );
      assert.doesNotMatch(
        staticHtml,
        /wb-source-degradation-actions/,
        `locale=${locale} static card with zero actions must not render empty actions bar`,
      );
    }

    // 2. Unbound workspace-ref generic file inside writable SourceReaderPanel renders clickable bind-workspace recovery & matching copy
    const unboundFileNode = makeTestNode('file-unbound-bin', {
      kind: 'file',
      question: 'model.bin',
      attachmentNames: ['model.bin'],
      sourceOrigin: 'workspace-ref',
      workspacePath: 'artifacts/model.bin',
      workspacePathStatus: 'matched',
      materialPreview: { kind: 'file', title: 'model.bin', mimeType: 'application/octet-stream', size: 4096 },
    });
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-f6',
      readOnly: false,
      locale: 'zh',
      nodes: [unboundFileNode],
      edges: [],
    });
    const readerHtml = renderToStaticMarkup(createElement(SourceReaderPanel, {
      node: unboundFileNode,
      mode: 'drawer',
      highlight: null,
      projectId: 'p-f6',
      readOnly: false,
      workspaceId: null,
      onSetMode: () => {},
      onClose: () => {},
      onClearHighlight: () => {},
    }));
    assert.match(readerHtml, /data-source-degradation="unsupported"/);
    assert.match(readerHtml, /data-degradation-bind-workspace=""/, 'unbound workspace-ref degradation must expose clickable bind-workspace button');
    assert.doesNotMatch(readerHtml, /查看完整内容请使用系统默认应用打开/, 'must not tell user to open system default app when button is absent');
    assert.match(readerHtml, /绑定工作区/);

    // 3. Same unbound file in read-only mode suppresses bind-workspace mutation button and avoids dead guidance
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-f6',
      readOnly: true,
      locale: 'zh',
      nodes: [unboundFileNode],
      edges: [],
    });
    const readerReadOnlyHtml = renderToStaticMarkup(createElement(SourceReaderPanel, {
      node: unboundFileNode,
      mode: 'drawer',
      highlight: null,
      projectId: 'p-f6',
      readOnly: true,
      workspaceId: null,
      onSetMode: () => {},
      onClose: () => {},
      onClearHighlight: () => {},
    }));
    assert.doesNotMatch(readerReadOnlyHtml, /data-degradation-bind-workspace|data-open-system-app/);
    assert.doesNotMatch(readerReadOnlyHtml, /查看完整内容请使用系统默认应用打开/);

    // 4. Even when caller passes a reason mentioning system default app, suppress that dead hint if system app button is absent
    const explicitDeadReasonHtml = renderToStaticMarkup(createElement(SourceDegradationCard, {
      title: 'big.pdf',
      formatLabel: 'PDF',
      code: 'oversized',
      reason: 'PDF 文件超过 64 MB 在线阅读上限，请使用系统默认应用打开。',
      canOpenSystemApp: false,
    }));
    assert.doesNotMatch(explicitDeadReasonHtml, /请使用系统默认应用打开|data-open-system-app/);
  } finally {
    resetWorkbenchStore();
  }
});

test('F9/F12: sticky note body is left-aligned, overview frame title elevates above frame top border, and bare-trigger drafts fall back to readable placeholder', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const css = readFileSync(resolve(import.meta.dirname, '../styles/workbench.css'), 'utf8');

  // F9: .wb-sticky-body explicitly left-aligns button/div sticky text and aligns padding with .wb-sticky-input
  assert.match(css, /\.wb-sticky-body\s*\{[^}]*text-align:\s*left;/s, '.wb-sticky-body must explicitly set text-align: left');
  assert.match(css, /\.wb-sticky-input\s*\{/s, '.wb-sticky-input must define matching edit styling');

  // F12: .wb-frame--overview elevates .wb-frame-head above top border so top-row child cards never occlude the title
  assert.match(
    css,
    /\.wb-frame--overview\s*>\s*\.wb-frame-head\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*100%;/s,
    '.wb-frame--overview > .wb-frame-head must sit above the top border (bottom: 100%)',
  );

  // F12: FrameNodeCard in overview tier carries wb-frame--overview class and data-frame-title
  const { FrameNodeCard } = await import('../canvas/nodes/FrameNodeCard.tsx');
  const { CanvasDraftNodeCard } = await import('../canvas/CanvasDraftNodeCard.tsx');
  try {
    const frameNode = makeTestNode('frame-ov-1', {
      kind: 'frame',
      question: '文献调研区',
      frameColor: 'sage',
      frameCarry: true,
    });
    const followUpBareDraft = makeTestNode('draft-bare-at', {
      kind: 'thought',
      question: '@',
      questionDraft: {
        version: 1,
        requestId: 'draft-bare-at',
        projectId: 'p-f12',
        question: '@',
        composition: {},
        sourceNodeIds: ['parent-1'],
        branchParentNodeId: 'parent-1',
        branchDraftText: '  @  ',
        intent: 'branch',
      } as never,
    });
    const newBareDraft = makeTestNode('draft-bare-slash', {
      kind: 'thought',
      question: '/',
      questionDraft: {
        version: 1,
        requestId: 'draft-bare-slash',
        projectId: 'p-f12',
        question: '/',
        composition: {},
        sourceNodeIds: [],
        branchDraftText: '/',
      } as never,
    });
    const normalDraft = makeTestNode('draft-real', {
      kind: 'thought',
      question: '比较两种处理方案的根长差异',
      questionDraft: {
        version: 1,
        requestId: 'draft-real',
        projectId: 'p-f12',
        question: '比较两种处理方案的根长差异',
        composition: {},
        sourceNodeIds: [],
        branchDraftText: '@paper.pdf 比较两种处理方案的根长差异',
      } as never,
    });

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-f12',
      readOnly: false,
      locale: 'zh',
      nodes: [frameNode, followUpBareDraft, newBareDraft, normalDraft],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 0.35 },
      zoomTier: 'overview',
    });

    const SetOverviewZoom = ({ children }: { children: React.ReactElement }) => {
      const storeApi = useStoreApi();
      storeApi.getState().transform[2] = 0.35;
      return children;
    };
    const wrap = (el: React.ReactElement) => renderToStaticMarkup(
      createElement(ReactFlowProvider, null, createElement(SetOverviewZoom, null, el)),
    );
    const frameHtml = wrap(createElement(FrameNodeCard, { id: frameNode.id, data: frameNode.data, selected: false } as never));
    assert.match(frameHtml, /wb-frame--overview/);
    assert.match(frameHtml, /data-frame-title=""/);
    assert.match(frameHtml, /文献调研区/);

    const followUpHtml = wrap(createElement(CanvasDraftNodeCard, { id: followUpBareDraft.id, data: followUpBareDraft.data, selected: false } as never));
    assert.match(followUpHtml, /追问草稿（待输入）/);
    assert.doesNotMatch(followUpHtml, /<div class="wb-overview-title">@<\/div>/);

    const newHtml = wrap(createElement(CanvasDraftNodeCard, { id: newBareDraft.id, data: newBareDraft.data, selected: false } as never));
    assert.match(newHtml, /新对话草稿（待输入）/);
    assert.doesNotMatch(newHtml, /<div class="wb-overview-title">\/<\/div>/);

    const normalHtml = wrap(createElement(CanvasDraftNodeCard, { id: normalDraft.id, data: normalDraft.data, selected: false } as never));
    assert.match(normalHtml, /@paper\.pdf 比较两种处理方案的根长差异/);

    // Bilingual EN check
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-f12',
      readOnly: false,
      locale: 'en',
      nodes: [followUpBareDraft, newBareDraft],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 0.35 },
      zoomTier: 'overview',
    });
    const followUpEnHtml = wrap(createElement(CanvasDraftNodeCard, { id: followUpBareDraft.id, data: followUpBareDraft.data, selected: false } as never));
    assert.match(followUpEnHtml, /Follow-up draft \(pending input\)/);
    const newEnHtml = wrap(createElement(CanvasDraftNodeCard, { id: newBareDraft.id, data: newBareDraft.data, selected: false } as never));
    assert.match(newEnHtml, /New conversation draft \(pending input\)/);

    // ADR-0043: contextMenu.openHostChat removed alongside unused drawer.openHostChat
    const { getCanvasCopy } = await import('./canvas-i18n.ts');
    assert.equal('openHostChat' in getCanvasCopy('zh').contextMenu, false, 'retired contextMenu.openHostChat must be removed');
    assert.equal('openHostChat' in getCanvasCopy('en').contextMenu, false, 'retired contextMenu.openHostChat must be removed');
    assert.equal('openHostChat' in getCanvasCopy('zh').drawer, false, 'unused drawer.openHostChat must be removed');
  } finally {
    resetWorkbenchStore();
  }
});

test('ADR-0033 review fixes: resolveDegradationRecoveryProps gates actions and is wired across all material preview views', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { resolveDegradationRecoveryProps } = await import('../canvas/materials/SourceDegradationCard.tsx');

  let openCalls = 0;
  const onOpenSystemApp = async () => { openCalls += 1; };
  const onBindWorkspace = () => {};
  const onRelocatePath = () => {};

  const unboundWritable = resolveDegradationRecoveryProps({
    readOnly: false,
    workspaceId: null,
    hasWorkspacePath: true,
    readerContext: { onOpenSystemApp, onBindWorkspace, onRelocatePath },
  });
  assert.equal(unboundWritable.canOpenSystemApp, true);
  assert.equal(typeof unboundWritable.onOpenSystemApp, 'function');
  assert.equal(unboundWritable.onBindWorkspace, onBindWorkspace);
  assert.equal(unboundWritable.onRelocatePath, onRelocatePath);
  await unboundWritable.onOpenSystemApp?.();
  assert.equal(openCalls, 1);

  const boundWritable = resolveDegradationRecoveryProps({
    readOnly: false,
    workspaceId: 'ws-1',
    hasWorkspacePath: true,
    readerContext: { onOpenSystemApp, onBindWorkspace, onRelocatePath },
  });
  assert.equal(boundWritable.onBindWorkspace, undefined, 'bound workspace should not offer bindWorkspace');
  assert.equal(boundWritable.onRelocatePath, onRelocatePath);

  const readOnlyProps = resolveDegradationRecoveryProps({
    readOnly: true,
    workspaceId: null,
    hasWorkspacePath: true,
    readerContext: { onOpenSystemApp, onBindWorkspace, onRelocatePath },
  });
  assert.equal(readOnlyProps.canOpenSystemApp, false);
  assert.equal(readOnlyProps.onOpenSystemApp, undefined);
  assert.equal(readOnlyProps.onBindWorkspace, undefined);
  assert.equal(readOnlyProps.onRelocatePath, undefined);

  const suppressedSystemApp = resolveDegradationRecoveryProps({
    readOnly: false,
    workspaceId: null,
    hasWorkspacePath: true,
    onOpenSystemApp,
    onBindWorkspace,
    onRelocatePath,
    allowOpenSystemApp: false,
  });
  assert.equal(suppressedSystemApp.canOpenSystemApp, false);
  assert.equal(suppressedSystemApp.onOpenSystemApp, undefined);
  assert.equal(suppressedSystemApp.onBindWorkspace, onBindWorkspace);
  assert.equal(suppressedSystemApp.onRelocatePath, onRelocatePath);

  for (const relPath of [
    '../canvas/materials/TablePreviewView.tsx',
    '../canvas/materials/TextReaderView.tsx',
    '../canvas/materials/DocxPreviewView.tsx',
    '../canvas/materials/MarkdownReaderView.tsx',
    '../canvas/materials/PptxPreviewView.tsx',
    '../canvas/materials/HtmlPreviewView.tsx',
    '../canvas/materials/plugin-views.tsx',
    '../canvas/InlinePdfReader.tsx',
  ]) {
    const src = readFileSync(resolve(import.meta.dirname, relPath), 'utf8');
    assert.match(src, /resolveDegradationRecoveryProps\(/, `${relPath} must use resolveDegradationRecoveryProps`);
  }
});



