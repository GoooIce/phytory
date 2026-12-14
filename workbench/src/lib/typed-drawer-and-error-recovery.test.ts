import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { decodeGraph } from './model.ts';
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

test('ADR-0033 F2: Work-Item Projection Node drawer renders structured meta, full Markdown body, blockers, artifacts (writable & read-only) without "问题" label', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');

  const workItem = makeNode(
    'w-full',
    {
      kind: 'thought',
      question: '不应该被标为问题的占位标题',
      response: '## 背景说明\n\n需要验证 **ComBat** 在 `batch=3` 下的方差保持情况。\n\n- 检查主成分偏移\n- 记录置换检验 p 值',
    },
    {
      workItemProjection: {
        item: {
          id: 'DEC-42',
          kind: 'decision',
          domain: 'wayfinder',
          title: '核对 ComBat 批次效应校正参数',
          state: 'in_progress',
          claimedBy: 'researcher-a',
          body: '## 背景说明\n\n需要验证 **ComBat** 在 `batch=3` 下的方差保持情况。\n\n- 检查主成分偏移\n- 记录置换检验 p 值',
          relativePath: '.phytory/work/wayfinder/DEC-42.md',
          etag: 'etag-42',
          updatedAt: '2026-12-12T08:00:00Z',
        },
        blockers: ['DEC-10', 'TRI-3'],
        isBlocked: true,
        isFrontier: false,
        isAttention: false,
        activeLease: {
          runId: 'run-lease-9',
          workItemId: 'DEC-42',
          holder: 'agent-1',
          acquiredAt: '2026-12-12T08:00:00Z',
          expiresAt: '2026-12-12T08:30:00Z',
        },
        isRecoverable: false,
        linkedArtifacts: [
          {
            id: 'art-1',
            category: 'handoffs',
            title: '批次校正基准报告',
            relativePath: '.phytory/artifacts/handoffs/batch-report.md',
            updatedAt: '2026-12-12T08:00:00Z',
          },
        ],
      },
    },
  );

  const emptyBodyWorkItem = makeNode(
    'w-empty',
    { kind: 'thought', question: '占位' },
    {
      workItemProjection: {
        item: {
          id: 'TRI-5',
          kind: 'triage',
          domain: 'triage',
          title: '空白正文接诊单',
          state: 'needs-triage',
          body: '   ',
          relativePath: '.phytory/work/triage/TRI-5.md',
          etag: 'etag-5',
          updatedAt: '2026-12-12T08:00:00Z',
        },
        blockers: [],
        isBlocked: false,
        isFrontier: true,
        isAttention: false,
        activeLease: null,
        isRecoverable: false,
        linkedArtifacts: [],
      },
    },
  );

  try {
    // Writable mode
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-work-drawer',
      phytoryWorkspaceId: 'ws-work-drawer',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [workItem, emptyBodyWorkItem],
      edges: [],
    });

    const writableHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: workItem, onClose: () => {} }),
    );
    assert.doesNotMatch(writableHtml, />问题</, 'work-item drawer must not render "问题" label');
    assert.doesNotMatch(writableHtml, /data-drawer-markdown-response=""/, 'work-item drawer must not duplicate body in Thought 回答 section');
    assert.equal(
      (writableHtml.match(/需要验证 <strong>ComBat<\/strong>/g) ?? []).length,
      1,
      'work-item body must render exactly once',
    );
    assert.match(writableHtml, /工作项编辑与操作/);
    assert.match(writableHtml, /data-drawer-work-meta=""/);
    assert.match(writableHtml, /DEC-42/);
    assert.match(writableHtml, /决策票/);
    assert.match(writableHtml, /执行租约运行中|执行中/);
    assert.match(writableHtml, /认领：researcher-a/);
    assert.match(writableHtml, /租约：run-lease-9/);
    assert.match(writableHtml, /wayfinder\/DEC-42\.md/);
    assert.match(writableHtml, /data-drawer-work-blockers=""/);
    assert.match(writableHtml, /DEC-10/);
    assert.match(writableHtml, /TRI-3/);
    assert.match(writableHtml, /批次校正基准报告/);
    assert.match(writableHtml, /data-pin-artifact="\.phytory\/artifacts\/handoffs\/batch-report\.md"/);
    assert.match(writableHtml, /data-drawer-work-body=""/);
    assert.match(writableHtml, /<h2[^>]*>背景说明<\/h2>/);
    assert.match(writableHtml, /<strong>ComBat<\/strong>/);
    assert.match(writableHtml, /检查主成分偏移/);
    assert.match(writableHtml, /编辑标题与正文/);
    assert.match(writableHtml, /data-work-wizard-btn="DEC-42"/);

    // Empty body fallback
    const emptyHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: emptyBodyWorkItem, onClose: () => {} }),
    );
    assert.match(emptyHtml, /data-drawer-work-body=""/);
    assert.match(emptyHtml, /暂无正文/);
    assert.match(emptyHtml, /data-triage-to-diagnostic="TRI-5"/);

    // Read-only mode: body and metadata remain fully readable, mutations suppressed
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-work-drawer',
      phytoryWorkspaceId: 'ws-work-drawer',
      readOnly: true,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [workItem],
      edges: [],
    });

    const readOnlyHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: workItem, onClose: () => {} }),
    );
    assert.doesNotMatch(readOnlyHtml, />问题</);
    assert.match(readOnlyHtml, /data-drawer-work-meta=""/);
    assert.match(readOnlyHtml, /data-drawer-work-body=""/);
    assert.match(readOnlyHtml, /<h2[^>]*>背景说明<\/h2>/);
    assert.match(readOnlyHtml, /批次校正基准报告/);
    assert.doesNotMatch(readOnlyHtml, /data-pin-artifact|编辑标题与正文|data-work-wizard-btn/);
  } finally {
    resetWorkbenchStore();
  }
});

test('ADR-0033 F2: Composed View drawer renders live read-only ComposedSurface content blocks and unavailable fallback without "问题" label', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');
  const composedMod = await import('../canvas/CanvasComposedViewCard.tsx') as Record<string, unknown>;

  assert.equal(typeof composedMod.ComposedSurface, 'function', 'ComposedSurface must be exported from CanvasComposedViewCard.tsx');

  const staticComposed = makeNode('c-static-1', {
    kind: 'thought',
    question: '组合视图占位标题不应被标为问题',
    canvasResearchView: {
      version: 1,
      mode: 'static',
      viewId: 'view-static-1',
      projectId: 'p-composed',
      ownerNodeId: 'n-owner',
      declarations: [
        {
          nodeId: 'n-owner',
          attemptId: 'att-1',
          sessionId: 'sess-composed-1',
          requestId: 'req-1',
          userMessageId: 'msg-1',
          turn: 1,
          turnSeq: 1,
          callId: 'call-1',
          callSeq: 1,
          resultSeq: 2,
          declaration: {
            view_id: 'view-static-1',
            layout: 'column',
            components: [
              {
                id: 'blk-summary',
                kind: 'summary',
                title: '主结论摘要',
                markdown: '队列 A 的 **FDR = 0.004** 显著低于阈值。',
              },
            ],
          },
        },
      ],
    },
  });

  const unavailableComposed = makeNode('c-unavail-1', {
    kind: 'thought',
    question: '未就绪视图标题',
    canvasResearchView: {
      version: 1,
      viewId: 'view-missing',
      projectId: 'other-project',
      ownerNodeId: 'n-missing-owner',
      declarations: [],
    },
  });

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-composed',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [staticComposed, unavailableComposed],
      edges: [],
    });

    const liveHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: staticComposed, onClose: () => {} }),
    );
    assert.doesNotMatch(liveHtml, />问题</, 'composed view drawer must not render "问题" label');
    assert.match(liveHtml, /data-drawer-composed-preview=""/);
    assert.match(liveHtml, /data-composed-runtime="surface"/);
    assert.match(liveHtml, /主结论摘要/);
    assert.match(liveHtml, /FDR = 0\.004/);
    assert.match(liveHtml, /data-drawer-composed-controls=""/);

    const unavailHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: unavailableComposed, onClose: () => {} }),
    );
    assert.doesNotMatch(unavailHtml, />问题</);
    assert.match(unavailHtml, /data-drawer-composed-preview=""/);
    assert.match(unavailHtml, /role="status"/);
  } finally {
    resetWorkbenchStore();
  }
});

test('ADR-0033 F2: Sticky Note, Source Excerpt, Link, and Frame render typed drawer sections without "问题" label', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');

  const sourceFile = makeNode('file-src-1', {
    kind: 'file',
    question: 'paper.pdf',
    attachmentNames: ['paper.pdf'],
  });
  const stickyNote = makeNode(
    'note-1',
    {
      kind: 'note',
      question: '### 采样记录\n\n使用 **30 分钟** 间隔采样。',
    },
    {
      noteHistory: [
        { version: 1, text: '初版记录：60 分钟采样', savedAt: '2026-12-10T00:00:00Z' },
      ],
    },
  );
  const sourceExcerpt = makeNode('excerpt-1', {
    kind: 'note',
    question: 'Batch correction preserves biological variance across cohorts.',
    researchExcerpt: {
      version: 1,
      kind: 'pdf-text',
      sourceNodeId: 'file-src-1',
      filename: 'paper.pdf',
      anchor: { page: 4 },
    },
  });
  const imageExcerpt = makeNode('excerpt-img-1', {
    kind: 'note',
    question: '',
    researchExcerpt: {
      version: 1,
      kind: 'pdf-image',
      sourceNodeId: 'file-src-1',
      filename: 'paper.pdf',
      image: 'data:image/png;base64,iVBORw0KGgo=',
      anchor: { page: 7 },
    },
  });
  const safeLink = makeNode('link-safe-1', {
    kind: 'link',
    linkTitle: 'Nature Methods 基准研究',
    linkUrl: 'https://example.org/nature-benchmark?v=2',
    question: '方法学对照参考，重点看表 2。',
  });
  const unsafeLink = makeNode('link-unsafe-1', {
    kind: 'link',
    linkTitle: 'Unsafe Scheme',
    linkUrl: 'javascript:alert(1)',
    question: '',
  });
  const frameNode = makeNode('frame-1', {
    kind: 'frame',
    question: '第一阶段：基线对比',
  });

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-typed-cards',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [sourceFile, stickyNote, sourceExcerpt, imageExcerpt, safeLink, unsafeLink, frameNode],
      edges: [],
    });

    const noteHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: stickyNote, onClose: () => {} }),
    );
    assert.doesNotMatch(noteHtml, />问题</);
    assert.match(noteHtml, /data-drawer-note-body=""/);
    assert.match(noteHtml, /<h3[^>]*>采样记录<\/h3>/);
    assert.match(noteHtml, /<strong>30 分钟<\/strong>/);
    assert.match(noteHtml, /data-drawer-note-history=""/);
    assert.match(noteHtml, /初版记录：60 分钟采样/);

    const excerptHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: sourceExcerpt, onClose: () => {} }),
    );
    assert.doesNotMatch(excerptHtml, />问题</);
    assert.match(excerptHtml, /data-drawer-excerpt-body=""/);
    assert.match(excerptHtml, /paper\.pdf/);
    assert.match(excerptHtml, /第 4 页/);
    assert.match(excerptHtml, /data-drawer-excerpt-origin=""/);
    assert.match(excerptHtml, /<blockquote[^>]*>Batch correction preserves biological variance across cohorts\.<\/blockquote>/);

    const imgExcerptHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: imageExcerpt, onClose: () => {} }),
    );
    assert.doesNotMatch(imgExcerptHtml, />问题</);
    assert.match(imgExcerptHtml, /data-drawer-excerpt-body=""/);
    assert.match(imgExcerptHtml, /<img[^>]*src="data:image\/png;base64,iVBORw0KGgo="/);

    const safeLinkHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: safeLink, onClose: () => {} }),
    );
    assert.doesNotMatch(safeLinkHtml, />问题</);
    assert.match(safeLinkHtml, /data-drawer-link-body=""/);
    assert.match(safeLinkHtml, /Nature Methods 基准研究/);
    assert.match(safeLinkHtml, /<a[^>]*href="https:\/\/example\.org\/nature-benchmark\?v=2"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
    assert.match(safeLinkHtml, /方法学对照参考，重点看表 2。/);

    const unsafeLinkHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: unsafeLink, onClose: () => {} }),
    );
    assert.doesNotMatch(unsafeLinkHtml, />问题</);
    assert.match(unsafeLinkHtml, /data-drawer-link-body=""/);
    assert.doesNotMatch(unsafeLinkHtml, /href="javascript:/, 'unsafe URL scheme must never render as anchor href');

    const frameHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: frameNode, onClose: () => {} }),
    );
    assert.doesNotMatch(frameHtml, />问题</);
    assert.match(frameHtml, /data-drawer-frame-body=""/);
    assert.match(frameHtml, /第一阶段：基线对比/);
  } finally {
    resetWorkbenchStore();
  }
});

test('ADR-0033 F3 & F11: Error/cancelled drawer offers recovery buttons, suppresses empty-error thought tools, and surfaces session-copy controls', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');

  const errorWithSession = makeNode('t-err-sess', {
    kind: 'thought',
    question: '查询 504 节点问题',
    response: '',
    dshTurnState: 'error',
    dshTurnError: 'HTTP 504 Gateway Timeout',
    dshSessionId: 'sess-504',
  });
  const errorWithoutSession = makeNode('t-err-nosess', {
    kind: 'thought',
    question: '无会话重试问题',
    response: '',
    dshTurnState: 'error',
    dshTurnError: 'Network error',
  });
  const errorWithPartialResponse = makeNode('t-err-partial', {
    kind: 'thought',
    question: '半程断流问题',
    response: '已输出前两项分析结论。',
    dshTurnState: 'error',
    dshTurnError: 'Stream closed',
    dshSessionId: 'sess-partial',
  });
  const cancelledEmpty = makeNode('t-cancelled', {
    kind: 'thought',
    question: '被取消的问题',
    response: '',
    dshTurnState: 'cancelled',
  });
  const sessionCopyThought = makeNode('t-sess-copy', {
    kind: 'thought',
    question: '导入的会话轮次问题',
    response: '导入的会话回答正文',
    dshTurnState: 'completed',
    importSessionId: 'sess-origin-7',
    importTurn: 3,
  });

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-err-drawer',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [errorWithSession, errorWithoutSession, errorWithPartialResponse, cancelledEmpty, sessionCopyThought],
      edges: [],
    });

    // Error with sessionId: 继续会话 + 修改重试 + 同步会话结果; no thought tools
    const errSessHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: errorWithSession, onClose: () => {} }),
    );
    assert.match(errSessHtml, />问题</, 'thought node keeps "问题" label');
    assert.match(errSessHtml, /data-drawer-dsh-resume=""[^>]*>继续会话</);
    assert.match(errSessHtml, /data-drawer-dsh-edit-retry=""[^>]*>修改重试</);
    assert.match(errSessHtml, /data-drawer-dsh-sync=""[^>]*>同步会话结果</);
    assert.doesNotMatch(errSessHtml, /data-drawer-dsh-retry=/);
    assert.doesNotMatch(errSessHtml, /data-drawer-wait-what|data-drawer-handoff|data-drawer-reject-toggle|显式升格/);

    // Error without sessionId: 重试 + 修改重试; no resume/sync
    const errNoSessHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: errorWithoutSession, onClose: () => {} }),
    );
    assert.match(errNoSessHtml, /data-drawer-dsh-retry=""[^>]*>重试</);
    assert.match(errNoSessHtml, /data-drawer-dsh-edit-retry=""[^>]*>修改重试</);
    assert.doesNotMatch(errNoSessHtml, /data-drawer-dsh-resume=|data-drawer-dsh-sync=/);
    assert.doesNotMatch(errNoSessHtml, /data-drawer-wait-what|data-drawer-handoff|显式升格/);

    // Error WITH partial response: keeps recovery buttons + partial answer excerpt without retired bottom ThoughtDrawerActions
    const errPartialHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: errorWithPartialResponse, onClose: () => {} }),
    );
    assert.match(errPartialHtml, /data-drawer-dsh-resume=""/);
    assert.match(errPartialHtml, /data-drawer-dsh-edit-retry=""/);
    assert.match(errPartialHtml, /data-drawer-markdown-response=""/);
    assert.match(errPartialHtml, /data-research-answer-excerpt=""/);
    assert.doesNotMatch(errPartialHtml, /data-drawer-wait-what|data-drawer-handoff/);

    // Cancelled empty thought: offers 修改重试, suppresses thought tools
    const cancelledHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: cancelledEmpty, onClose: () => {} }),
    );
    assert.match(cancelledHtml, /data-drawer-dsh-cancelled=""/);
    assert.match(cancelledHtml, /data-drawer-dsh-edit-retry=""[^>]*>修改重试</);
    assert.doesNotMatch(cancelledHtml, /data-drawer-wait-what|data-drawer-handoff|显式升格/);

    // Session-copy provenance strip in drawer (writable)
    const copyHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: sessionCopyThought, onClose: () => {} }),
    );
    assert.match(copyHtml, /data-drawer-session-copy=""/);
    assert.match(copyHtml, /data-drawer-session-copy-origin=""[^>]*>查看原会话 · 第 3 轮</);
    assert.match(copyHtml, /data-drawer-session-copy-remove=""[^>]*>从当前副本移除</);

    // Read-only mode: hides recovery buttons and session-copy remove, keeps origin link
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-err-drawer',
      readOnly: true,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: [errorWithSession, cancelledEmpty, sessionCopyThought],
      edges: [],
    });
    const roErrHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: errorWithSession, onClose: () => {} }),
    );
    assert.doesNotMatch(roErrHtml, /data-drawer-dsh-resume|data-drawer-dsh-retry|data-drawer-dsh-edit-retry|data-drawer-dsh-sync/);

    const roCopyHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, { node: sessionCopyThought, onClose: () => {} }),
    );
    assert.match(roCopyHtml, /data-drawer-session-copy-origin=""/);
    assert.doesNotMatch(roCopyHtml, /data-drawer-session-copy-remove/);

    // English locale: zero Chinese leakage across error, cancelled, and session-copy controls
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-err-drawer',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'en',
      nodes: [
        { ...errorWithSession, data: { ...errorWithSession.data, question: 'Timeout prompt' } },
        { ...cancelledEmpty, data: { ...cancelledEmpty.data, question: 'Cancelled prompt' } },
        { ...sessionCopyThought, data: { ...sessionCopyThought.data, question: 'Imported turn', response: 'Imported answer' } },
      ],
      edges: [],
    });
    const enErrHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, {
        node: { ...errorWithSession, data: { ...errorWithSession.data, question: 'Timeout prompt' } },
        onClose: () => {},
      }),
    );
    assert.match(enErrHtml, /data-drawer-dsh-resume=""[^>]*>Resume session</);
    assert.match(enErrHtml, /data-drawer-dsh-edit-retry=""[^>]*>Edit &amp; retry</);
    assert.doesNotMatch(enErrHtml, /[\u4e00-\u9fff]/);

    const enCopyHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer as never, {
        node: { ...sessionCopyThought, data: { ...sessionCopyThought.data, question: 'Imported turn', response: 'Imported answer' } },
        onClose: () => {},
      }),
    );
    assert.match(enCopyHtml, /data-drawer-session-copy-origin=""[^>]*>View session · Turn 3</);
    assert.match(enCopyHtml, /data-drawer-session-copy-remove=""[^>]*>Remove from copy</);
    assert.doesNotMatch(enCopyHtml, /[\u4e00-\u9fff]/);
  } finally {
    resetWorkbenchStore();
  }
});
