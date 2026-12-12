import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { z } from 'zod';
import {
  DEFAULT_EXPLORATION_CATALOG,
  GenerativeSurface,
  applyLocalStateIntent,
  createExplorationCatalog,
  defineBlockSpec,
  evaluateSurface,
} from './generative-surface/index.ts';

test('evaluateSurface validates both StructuredBlocksAdapter and OpenUILangStreamAdapter across the single seam', () => {
  // 1. StructuredBlocksAdapter
  const structuredOk = evaluateSurface(
    {
      kind: 'structured-blocks',
      rootIds: ['root'],
      blocks: [
        { id: 'root', blockName: 'Stack', props: { children: ['m1', 'c1'], gap: 'sm' }, children: ['m1', 'c1'] },
        { id: 'm1', blockName: 'Metric', props: { label: 'N', value: 239, unit: '例', tone: 'ok' } },
        { id: 'c1', blockName: 'Callout', props: { tone: 'note', title: '质量控制', body: '已排除缺失码' } },
      ],
    },
    DEFAULT_EXPLORATION_CATALOG,
  );
  assert.equal(structuredOk.status, 'ready');
  assert.equal(structuredOk.adapter, 'structured-blocks');
  assert.deepEqual(structuredOk.rootIds, ['root']);
  assert.equal(structuredOk.nodes.size, 3);

  // Malformed structured block fails closed
  const structuredBad = evaluateSurface(
    {
      kind: 'structured-blocks',
      blocks: [{ id: 'm-bad', blockName: 'Metric', props: { label: '' } }],
    },
    DEFAULT_EXPLORATION_CATALOG,
  );
  assert.equal(structuredBad.status, 'failed');
  assert.ok(structuredBad.diagnostics.length >= 1);

  // 2. OpenUILangStreamAdapter: streaming vs settled + reactive $state
  const partialStream = [
    '$group = "A"',
    'root = Stack([sel, tbl, pendingBlock])',
    'sel = FilterSelect("分组", $group, ["A", "B"])',
    'tbl = DataTable(["组", "值"], [["A", 10], ["B", 20]], "分组表", $group, "组"',
  ].join('\n');

  const streamEval = evaluateSurface(
    { kind: 'phytory-ui', code: partialStream, isStreaming: true },
    DEFAULT_EXPLORATION_CATALOG,
  );
  assert.equal(streamEval.status, 'streaming');
  assert.ok(streamEval.unresolvedRefs.includes('pendingBlock'));

  const settledFail = evaluateSurface(
    { kind: 'phytory-ui', code: partialStream, isStreaming: false },
    DEFAULT_EXPLORATION_CATALOG,
  );
  assert.equal(settledFail.status, 'failed');

  // Provenance-locked scientific block registered in catalog WITHOUT positionalArgs
  // works in StructuredBlocksAdapter, but is strictly rejected in OpenUILangStreamAdapter!
  const mixedCatalog = createExplorationCatalog([
    defineBlockSpec({
      name: 'VerifiedEvidenceBadge',
      provenanceLocked: true,
      schema: z.object({ receiptId: z.string().min(1) }),
      render: ({ props }) => React.createElement('span', { 'data-verified-receipt': props.receiptId }, props.receiptId),
    }),
  ]);
  assert.doesNotMatch(mixedCatalog.toSystemPromptSlice(), /VerifiedEvidenceBadge/);

  const structuredVerified = evaluateSurface(
    {
      kind: 'structured-blocks',
      blocks: [{ id: 'v1', blockName: 'VerifiedEvidenceBadge', props: { receiptId: 'rcpt-42' } }],
    },
    mixedCatalog,
  );
  assert.equal(structuredVerified.status, 'ready');

  const spoofAttempt = evaluateSurface(
    {
      kind: 'phytory-ui',
      code: 'v1 = VerifiedEvidenceBadge("rcpt-42")\nroot = Stack([v1])',
      isStreaming: false,
    },
    mixedCatalog,
  );
  assert.equal(spoofAttempt.status, 'failed');
});

test('GenerativeSurface renders accessible Tabs, sticky DataTable, SimpleChart, streaming skeletons, and fail-closed fallbacks with zero brand leakage', () => {
  const code = [
    '$tab = "summary"',
    '$cohort = "discovery"',
    'toggle = ToggleGroup("队列", $cohort, ["discovery", "validation"])',
    'kpis = KpiStrip([{ label: "样本量", value: 239, unit: "例", tone: "ok" }], "核心指标")',
    'chart = SimpleChart("bar", [{ arm: "Control", val: 12.4 }, { arm: "Treated", val: 19.8 }], "arm", "val", "组间均值")',
    'tbl = DataTable(["亚组", "评分"], [{ "亚组": "discovery", "评分": 0.91 }, { "亚组": "validation", "评分": 0.87 }], "亚组结果", $cohort, "亚组")',
    'ranked = RankedList([{ id: "G1", label: "Marker-1", score: 0.94, entityKey: "marker", entityValue: "M1" }])',
    'btn = ActionButton("聚焦报表", @StageAction("focus_report", { reportId: "rep-1" }), "primary")',
    't1 = TabItem("summary", "总览", [toggle, kpis, chart, btn])',
    't2 = TabItem("table", "数据表", [tbl, ranked])',
    'tabs = Tabs([t1, t2], $tab, "探索分页")',
    'root = Stack([tabs])',
  ].join('\n');

  const html = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code, isStreaming: false },
      locale: 'zh',
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  assert.match(html, /data-generative-surface="ready"/);
  assert.match(html, /role="tablist"/);
  assert.match(html, /focusgroup="tablist nomemory"/);
  assert.match(html, /role="tabpanel"/);
  assert.doesNotMatch(html, /aria-controls=/); // modern-web-guidance tabs: never emit aria-controls
  assert.match(html, /class="wb-gen-tabpanel-inner"/);
  assert.match(html, /role="region"/);
  assert.match(html, /<caption[^>]*>亚组结果<\/caption>/);
  assert.match(html, /<th scope="col">亚组<\/th>/);
  assert.match(html, /data-gen-chart-type="bar"/);
  assert.doesNotMatch(html, /CopilotKit|A2UI|OpenUI|CopilotReadable/i);

  // Streaming skeleton state
  const streamingHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: {
        kind: 'phytory-ui',
        code: 'root = Stack([kpis, comingSoon])\nkpis = Metric("已完成", 12)',
        isStreaming: true,
      },
      fallback: () => React.createElement('div', { 'data-fallback': '' }, 'fail'),
    }),
  );
  assert.match(streamingHtml, /data-generative-surface="streaming"/);
  assert.match(streamingHtml, /data-gen-skeleton="comingSoon"/);

  // Fail-closed fallback on banned primitive
  const failedHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: {
        kind: 'phytory-ui',
        code: 'q = Query("select * from secret")\nroot = Stack([q])',
        isStreaming: true,
      },
      fallback: (errs) => React.createElement('div', { 'data-gen-fallback': '' }, errs[0]),
    }),
  );
  assert.match(failedHtml, /data-gen-fallback=""/);
  assert.match(failedHtml, /Banned side-effect primitive &quot;Query&quot;/);

  // Pure local state reducer keeps undeclared keys untouched and supports reset
  const initial = { $cohort: 'discovery', $tab: 'summary' };
  const s1 = applyLocalStateIntent({}, initial, { op: 'set', key: '$cohort', value: 'validation' });
  assert.deepEqual(s1, { $cohort: 'validation' });
  const sIgnored = applyLocalStateIntent(s1, initial, { op: 'set', key: '$unknown', value: 'x' });
  assert.deepEqual(sIgnored, { $cohort: 'validation' });
  const sReset = applyLocalStateIntent(s1, initial, { op: 'reset', key: '$cohort' });
  assert.deepEqual(sReset, {});
});

test('SafeMarkdownView, ReportStageBlocksSurface, and Session-to-Canvas handoff round-trip phytory-ui Generative Exploration Blocks cleanly', async () => {
  const { SafeMarkdownView, hasPhytoryUiFence } = await import('../canvas/materials/SafeMarkdownView.tsx');
  const { ReportStageBlocksSurface } = await import('../session/ReportStageCard.tsx');
  const { buildComposedViewFromReportCard, sendReportCardToCanvas } = await import('./session-canvas-handoff.ts');
  const { buildComposedReportArtifactCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');

  const mdStreaming = '分析结论如下：\n\n```phytory-ui\nroot = Stack([m1, pendingChild])\nm1 = Metric("样本", 120)';
  const mdSettled = `${mdStreaming}\npendingChild = Callout("tip", "分层一致", "主效应稳健")\n\`\`\`\n\n后续建议继续核查。`;

  assert.equal(hasPhytoryUiFence('普通代码块\n```ts\nconst x = 1;\n```'), false);
  assert.equal(hasPhytoryUiFence(mdSettled), true);

  // 1. Plain SafeMarkdownView (e.g. Source Reader) MUST stay a plain code block
  const plainHtml = renderToStaticMarkup(React.createElement(SafeMarkdownView, { text: mdSettled }));
  assert.doesNotMatch(plainHtml, /data-phytory-ui-fence=/);
  assert.match(plainHtml, /class="wb-md-code-block"/);

  // 2. Streaming Session Mode SafeMarkdownView renders skeleton without error banner
  const streamFenceHtml = renderToStaticMarkup(
    React.createElement(SafeMarkdownView, {
      text: mdStreaming,
      generativeUi: { mode: 'interactive', isStreaming: true, readOnly: true },
    }),
  );
  assert.match(streamFenceHtml, /data-phytory-ui-fence="streaming"/);
  assert.match(streamFenceHtml, /data-gen-skeleton="pendingChild"/);
  assert.doesNotMatch(streamFenceHtml, /data-gen-fence-fallback=/);

  // 3. Settled Session Mode SafeMarkdownView renders interactive surface + pin/send buttons
  const settledFenceHtml = renderToStaticMarkup(
    React.createElement(SafeMarkdownView, {
      text: mdSettled,
      generativeUi: {
        mode: 'interactive',
        isStreaming: false,
        onPinToStage: () => {},
        onSendToCanvas: () => {},
      },
    }),
  );
  assert.match(settledFenceHtml, /data-phytory-ui-fence="settled"/);
  assert.match(settledFenceHtml, /data-gen-pin-stage="1"/);
  assert.match(settledFenceHtml, /data-gen-send-canvas="1"/);
  assert.match(settledFenceHtml, /主效应稳健/);
  assert.doesNotMatch(settledFenceHtml, /CopilotKit|A2UI|OpenUI|CopilotReadable/i);

  // 4. Compact-chip mode preserves 408px Thought Node height budget
  const compactChipHtml = renderToStaticMarkup(
    React.createElement(SafeMarkdownView, {
      text: mdSettled,
      generativeUi: { mode: 'compact-chip' },
    }),
  );
  assert.match(compactChipHtml, /data-gen-thought-chip=""/);
  assert.doesNotMatch(compactChipHtml, /data-generative-surface=/);

  // 5. ReportStageBlocksSurface + Composed View handoff round-trip
  const validCode = 'm1 = Metric("样本", 120, "例", "+10%", "ok")\nroot = Stack([m1])';
  const card = buildComposedReportArtifactCard(
    {
      id: 'gen-card-1',
      title: '探索亚组卡片',
      blocks: [{ id: 'g1', kind: 'generative_layout', title: '亚组概览', payload: { code: validCode } }],
    },
    { sessionId: 'sess-gen-1' },
  );
  assert.ok(card);
  const stageHtml = renderToStaticMarkup(
    React.createElement(ReportStageBlocksSurface, {
      cardId: card.id,
      blocks: card.blocks ?? [],
      locale: 'zh',
    }),
  );
  assert.match(stageHtml, /data-report-block-kind="generative_layout"/);
  assert.match(stageHtml, /data-generative-surface="ready"/);
  assert.doesNotMatch(stageHtml, /CopilotKit|A2UI|OpenUI/i);

  const handoff = buildComposedViewFromReportCard(card, {
    projectId: 'proj-gen',
    workspaceId: 'ws-gen',
    existingNodes: [],
  });
  assert.ok(handoff);
  assert.equal(handoff.view.declarations[0].declaration.components[0].kind, 'generative_layout');

  const { ReactFlowProvider } = await import('@xyflow/react');
  const { CanvasComposedViewCard } = await import('../canvas/CanvasComposedViewCard.tsx');
  const { useWorkbench } = await import('../store.ts');
  const prevState = useWorkbench.getState();
  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      source: 'project',
      projectId: 'proj-gen',
      switchingProject: false,
      nodes: [],
      edges: [],
    });
    const sent = sendReportCardToCanvas(card, { workspaceId: 'ws-gen' });
    assert.equal(sent.ok, true);
    const createdNode = useWorkbench.getState().nodes.find((n) => n.id === sent.nodeId);
    assert.ok(createdNode);
    const composedHtml = renderToStaticMarkup(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(CanvasComposedViewCard, {
          id: createdNode.id,
          data: createdNode.data,
          selected: false,
        }),
      ),
    );
    assert.match(composedHtml, /data-composed-block-kind="generative_layout"/);
    assert.match(composedHtml, /data-generative-surface="ready"/);
    assert.doesNotMatch(composedHtml, /CopilotKit|A2UI|OpenUI/i);

    // 6. ThoughtNodeCard work-tier renders compact jump chip without leaking raw phytory-ui DSL lines
    const { ThoughtNodeCard } = await import('../canvas/nodes/ThoughtNodeCard.tsx');
    const { decodeGraph } = await import('./model.ts');
    const thoughtDecoded = decodeGraph({
      nodes: [
        {
          id: 'thought-gen-1',
          position: { x: 0, y: 0 },
          data: {
            stepKind: 'thought',
            question: '亚组核查',
            response: mdSettled,
            summary: '亚组一致',
          },
        },
      ],
      edges: [],
    });
    assert.ok(thoughtDecoded);
    const tNode = thoughtDecoded.nodes[0];
    useWorkbench.setState({ nodes: [tNode] });
    const thoughtHtml = renderToStaticMarkup(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(ThoughtNodeCard, {
          id: tNode.id,
          data: tNode.data,
          selected: false,
        }),
      ),
    );
    assert.match(thoughtHtml, /data-thought-phytory-ui-chip="thought-gen-1"/);
    assert.doesNotMatch(thoughtHtml, /root = Stack/);
  } finally {
    useWorkbench.setState({
      ready: prevState.ready,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      source: prevState.source,
      projectId: prevState.projectId,
      switchingProject: prevState.switchingProject,
      nodes: prevState.nodes,
      edges: prevState.edges,
    });
  }
});

