import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

async function renderWithLiveStores(element: React.ReactElement): Promise<string> {
  const { useWorkbench } = await import('../store.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const wbInit = useWorkbench.getInitialState();
  const stageInit = useSessionStageStore.getInitialState();
  const prevWbInit = { ...wbInit };
  const prevStageInit = { ...stageInit };
  Object.assign(wbInit, useWorkbench.getState());
  Object.assign(stageInit, useSessionStageStore.getState());
  try {
    return renderToStaticMarkup(element);
  } finally {
    Object.assign(wbInit, prevWbInit);
    Object.assign(stageInit, prevStageInit);
  }
}

test('evaluateSurface validates streaming phytory-ui tolerance, final fail-closed gating, forbidden primitives, @ToAssistant downgrade, and provenance-locked anti-forgery', () => {
  // 1. Streaming partial tolerance vs final settled fail-closed validation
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
  assert.equal(streamEval.adapter, 'phytory-ui');
  assert.ok(streamEval.unresolvedRefs.includes('pendingBlock'));

  const settledFail = evaluateSurface(
    { kind: 'phytory-ui', code: partialStream, isStreaming: false },
    DEFAULT_EXPLORATION_CATALOG,
  );
  assert.equal(settledFail.status, 'failed');
  assert.ok(settledFail.diagnostics.length >= 1);

  // 2. Forbidden side-effect primitives are rejected at parse/eval time
  for (const forbiddenCode of [
    'q = Query("SELECT * FROM users")\nroot = Stack([q])',
    'm = Mutation("DROP TABLE x")\nroot = Stack([m])',
    'b = ActionButton("Run", @Run("rm -rf /"))\nroot = Stack([b])',
    'b = ActionButton("Go", @OpenUrl("https://evil.example"))\nroot = Stack([b])',
  ]) {
    const rejected = evaluateSurface(
      { kind: 'phytory-ui', code: forbiddenCode, isStreaming: false },
      DEFAULT_EXPLORATION_CATALOG,
    );
    assert.equal(rejected.status, 'failed');
    assert.equal(rejected.securityRejected, true);
  }

  // 3. @ToAssistant is deterministically downgraded to non-auto-sending prefill_followup
  const downgraded = evaluateSurface(
    {
      kind: 'phytory-ui',
      code: 'b = ActionButton("追问", @ToAssistant("核对缺失值比例"), "primary")\nroot = Stack([b])',
      isStreaming: false,
    },
    DEFAULT_EXPLORATION_CATALOG,
  );
  assert.equal(downgraded.status, 'ready');
  const btnNode = downgraded.nodes.get('b');
  assert.deepEqual((btnNode?.props as { action?: unknown })?.action, [
    {
      type: 'prefill_followup',
      prompt: '核对缺失值比例',
      downgradedFrom: 'ToAssistant',
    },
  ]);

  // 4. Provenance-locked formal evidence block registered in catalog WITHOUT positionalArgs
  // is omitted from prompt slices and strictly rejected by phytory-ui evaluation!
  const mixedCatalog = createExplorationCatalog([
    defineBlockSpec({
      name: 'VerifiedEvidenceBadge',
      provenanceLocked: true,
      schema: z.object({ receiptId: z.string().min(1) }),
      render: ({ props }) => React.createElement('span', { 'data-verified-receipt': props.receiptId }, props.receiptId),
    }),
  ]);
  assert.doesNotMatch(mixedCatalog.toSystemPromptSlice(), /VerifiedEvidenceBadge/);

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
      generativeUi: {
        mode: 'interactive',
        isStreaming: true,
        host: { kind: 'session-chat', readOnly: true },
      },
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
        host: { kind: 'session-chat', workspaceId: 'ws-gen-1', sessionId: 'sess-gen-1' },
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

test('SessionChatPane @PrefillFollowup prefills editable drafts (incl. /grill-me, /wayfinder, /to-spec) without overwriting unsent text or auto-sending, and gates under writeBlocked', async () => {
  const { SessionChatPane, applySessionChatGenerativeIntent } = await import('../session/SessionChatPane.tsx');
  const { getSessionComposerDraft, setSessionComposerDraft } = await import('./session-draft-store.ts');
  const { stageWorkspaceKey, useSessionStageStore } = await import('./session-stage-store.ts');
  const getPendingPrefill = (targetWsId: string) =>
    useSessionStageStore.getState().byWorkspace[stageWorkspaceKey(targetWsId)]?.composerPrefillDraft ?? null;
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { useWorkbench } = await import('../store.ts');

  const wsId = 'ws-prefill-chat';
  const sessionId = 'sess-prefill-chat';
  const prevState = useWorkbench.getState();

  const prefillFence = [
    '先按候选方案对比边界：',
    '',
    '```phytory-ui',
    '$route = "grill"',
    'tg = ToggleGroup("推进方式", $route, ["grill", "wayfinder", "spec"])',
    'bPlain = ActionButton("核对样本清单", @PrefillFollowup("先统计当前数据集中缺失值比例最高的 5 个字段并列出排查建议"), "neutral")',
    'bGrill = ActionButton("访谈收敛范围", @PrefillFollowup("/grill-me 梳理当前科研与工程项目的边界和排除项", "收敛"), "primary")',
    'bWayfinder = ActionButton("探索路线图", @PrefillFollowup("/wayfinder 比较三条候选建模路线的验证成本"))',
    'bSpec = ActionButton("起草规格", @ToAssistant("/to-spec 冻结最终分析规格与验收标准"))',
    'root = Stack([tg, bPlain, bGrill, bWayfinder, bSpec])',
    '```',
  ].join('\n');

  const logText = [
    JSON.stringify({ type: 'session/meta', seq: 1, data: { sessionId, workspaceId: wsId } }),
    JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: [{ type: 'text', text: '我有个半成型的项目想法' }] } }),
    JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: prefillFence }] } } }),
  ].join('\n');

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessionId,
    });
    useSessionStageStore.getState().setComposerPrefillDraft(wsId, null);
    setSessionComposerDraft(wsId, sessionId, '');
    sessionTurnRegistry.reset();
    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText,
      ingestStageEvents: false,
    });

    // 1. Writable SessionChatPane renders enabled ActionButtons for @PrefillFollowup and downgraded @ToAssistant
    const writableHtml = await renderWithLiveStores(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.match(writableHtml, /data-phytory-ui-fence="settled"/);
    assert.match(writableHtml, /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">访谈收敛范围<\/button>/);
    assert.match(writableHtml, /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">起草规格<\/button>/);

    // 2. Empty composer: plain + slash-command prefills populate draft directly & sync caret without auto-sending
    const syncedPrompts: string[] = [];
    for (const prompt of [
      '先统计当前数据集中缺失值比例最高的 5 个字段并列出排查建议',
      '/grill-me 梳理当前科研与工程项目的边界和排除项',
      '/wayfinder 比较三条候选建模路线的验证成本',
      '/to-spec 冻结最终分析规格与验收标准',
    ]) {
      setSessionComposerDraft(wsId, sessionId, '');
      const status = applySessionChatGenerativeIntent(
        { type: 'prefill_followup', prompt },
        {
          workspaceId: wsId,
          sessionId,
          writeBlocked: false,
          onDraftApplied: (applied) => syncedPrompts.push(applied),
        },
      );
      assert.equal(status, 'applied');
      assert.equal(getSessionComposerDraft(wsId, sessionId), prompt);
      assert.equal(getPendingPrefill(wsId), null);
    }
    assert.equal(syncedPrompts.length, 4);
    assert.equal(sessionTurnRegistry.getSessionSnapshot(sessionId).sending, false);

    // 3. Non-empty composer: NEVER overwrites user draft; queues non-overwriting prefill bar instead
    setSessionComposerDraft(wsId, sessionId, '用户正在编辑的未发送问题');
    const queuedStatus = applySessionChatGenerativeIntent(
      { type: 'prefill_followup', prompt: '/grill-me 追加方案权衡' },
      {
        workspaceId: wsId,
        sessionId,
        writeBlocked: false,
      },
    );
    assert.equal(queuedStatus, 'queued_prefill');
    assert.equal(getSessionComposerDraft(wsId, sessionId), '用户正在编辑的未发送问题');
    assert.equal(
      getPendingPrefill(wsId)?.text,
      '/grill-me 追加方案权衡',
    );
    const pendingBarHtml = await renderWithLiveStores(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.match(pendingBarHtml, /data-composer-prefill-pending=""/);
    assert.match(pendingBarHtml, /\/grill-me 追加方案权衡/);

    // 4. Write-blocked / read-only gates disable ActionButtons and block intent execution
    useSessionStageStore.getState().setComposerPrefillDraft(wsId, null);
    setSessionComposerDraft(wsId, sessionId, '');
    useWorkbench.setState({ readOnly: true });
    const blockedHtml = await renderWithLiveStores(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.match(blockedHtml, /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">访谈收敛范围<\/button>/);
    const blockedStatus = applySessionChatGenerativeIntent(
      { type: 'prefill_followup', prompt: '/to-spec 不得写入' },
      {
        workspaceId: wsId,
        sessionId,
        writeBlocked: false, // Even if caller forgets writeBlocked, live store guard blocks it
      },
    );
    assert.equal(blockedStatus, 'blocked');
    assert.equal(getSessionComposerDraft(wsId, sessionId), '');
    assert.equal(getPendingPrefill(wsId), null);
  } finally {
    sessionTurnRegistry.reset();
    useSessionStageStore.getState().setComposerPrefillDraft(wsId, null);
    setSessionComposerDraft(wsId, sessionId, '');
    useWorkbench.setState({
      ready: prevState.ready,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      switchingProject: prevState.switchingProject,
      projectRecovery: prevState.projectRecovery,
      sessionModeWorkspaceId: prevState.sessionModeWorkspaceId,
      sessionModeSessionId: prevState.sessionModeSessionId,
    });
  }
});

test('ReportStageCard, ReportFocusedView, and ReportStageBlocksSurface enforce readOnly/presentationMode gates, honor onSurfaceIntent, and target explicit workspaceId', async () => {
  const {
    ReportStageBlocksSurface,
    ReportStageCard,
    dispatchReportStageSurfaceIntent,
  } = await import('../session/ReportStageCard.tsx');
  const { ReportFocusedView } = await import('../session/ReportFocusedView.tsx');
  const { buildComposedReportArtifactCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');
  const { stageWorkspaceKey, useSessionStageStore } = await import('./session-stage-store.ts');
  const { useWorkbench } = await import('../store.ts');

  const prevState = useWorkbench.getState();
  const activeWsId = 'ws-stage-active';
  const explicitWsId = 'ws-stage-explicit';
  const getPendingPrefill = (wsId: string) =>
    useSessionStageStore.getState().byWorkspace[stageWorkspaceKey(wsId)]?.composerPrefillDraft ?? null;

  const code = [
    '$mode = "a"',
    'bLocal = ActionButton("切换视图", @Set($mode, "b"), "neutral")',
    'bPrefill = ActionButton("预填 /wayfinder", @PrefillFollowup("/wayfinder 比较三条候选路径"), "primary")',
    'root = Stack([bLocal, bPrefill])',
  ].join('\n');
  const card = buildComposedReportArtifactCard(
    {
      id: 'stage-prefill-card',
      title: '路线对焦探索卡',
      blocks: [{ id: 'g1', kind: 'generative_layout', title: '候选路线', payload: { code } }],
    },
    { sessionId: 'sess-stage-1' },
  );
  assert.ok(card);

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      sessionModeWorkspaceId: activeWsId,
    });
    useSessionStageStore.getState().setComposerPrefillDraft(activeWsId, null);
    useSessionStageStore.getState().setComposerPrefillDraft(explicitWsId, null);

    // 1. Writable ReportStageCard & ReportFocusedView enable @PrefillFollowup button
    const cardWritableHtml = await renderWithLiveStores(
      React.createElement(ReportStageCard, {
        card,
        pinned: false,
        cited: false,
        workspaceId: explicitWsId,
        locale: 'zh',
        onFocus: () => {},
        onCite: () => {},
        onTogglePin: () => {},
        onRefresh: () => {},
        onSendToCanvas: () => {},
      }),
    );
    assert.match(
      cardWritableHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">预填 \/wayfinder<\/button>/,
    );

    // 2. ReportFocusedView in presentationMode disables @PrefillFollowup while keeping local @Set enabled
    const focusedPresentationHtml = await renderWithLiveStores(
      React.createElement(ReportFocusedView, {
        card,
        pinned: false,
        cited: false,
        activeFilters: {},
        sharedFilters: {},
        selectedRows: [],
        workspaceId: explicitWsId,
        presentationMode: true,
        locale: 'zh',
        onBack: () => {},
        onTogglePin: () => {},
        onCite: () => {},
        onSendToCanvas: () => {},
        onRefresh: () => {},
        onToggleRow: () => {},
        onClearRows: () => {},
      }),
    );
    assert.match(
      focusedPresentationHtml,
      /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">预填 \/wayfinder<\/button>/,
    );
    assert.match(
      focusedPresentationHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">切换视图<\/button>/,
    );

    // 3. ReportStageBlocksSurface respects store readOnly / recordPresentation gates
    for (const lockPatch of [
      { readOnly: true, recordPresentation: false },
      { readOnly: false, recordPresentation: true },
    ]) {
      useWorkbench.setState(lockPatch);
      const lockedHtml = await renderWithLiveStores(
        React.createElement(ReportStageBlocksSurface, {
          cardId: card.id,
          blocks: card.blocks ?? [],
          workspaceId: explicitWsId,
          locale: 'zh',
        }),
      );
      assert.match(
        lockedHtml,
        /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">预填 \/wayfinder<\/button>/,
      );
    }

    // 4. Intent dispatcher resolves workspaceId ?? activeWsId, honors onSurfaceIntent, and blocks when readOnly
    useWorkbench.setState({ readOnly: false, recordPresentation: false });
    const dispatched = dispatchReportStageSurfaceIntent(
      { type: 'prefill_followup', prompt: '/wayfinder 比较三条候选路径' },
      {
        cardId: card.id,
        workspaceId: explicitWsId,
        fallbackWorkspaceId: activeWsId,
        readOnly: false,
      },
    );
    assert.equal(dispatched, 'applied');
    assert.equal(getPendingPrefill(explicitWsId)?.text, '/wayfinder 比较三条候选路径');
    assert.equal(getPendingPrefill(activeWsId), null);

    // Explicit onSurfaceIntent override is honored
    const customCaptured: unknown[] = [];
    const customRes = dispatchReportStageSurfaceIntent(
      { type: 'prefill_followup', prompt: '/to-spec 冻结范围' },
      {
        cardId: card.id,
        workspaceId: explicitWsId,
        fallbackWorkspaceId: activeWsId,
        readOnly: false,
        onSurfaceIntent: (intent) => customCaptured.push(intent),
      },
    );
    assert.equal(customRes, 'delegated');
    assert.equal(customCaptured.length, 1);
    assert.equal(getPendingPrefill(explicitWsId)?.text, '/wayfinder 比较三条候选路径');

    // readOnly prop blocks dispatch (neither mutates store nor calls onSurfaceIntent)
    const blockedRes = dispatchReportStageSurfaceIntent(
      { type: 'prefill_followup', prompt: '/grill-me 不得生效' },
      {
        cardId: card.id,
        workspaceId: explicitWsId,
        fallbackWorkspaceId: activeWsId,
        readOnly: true,
        onSurfaceIntent: (intent) => customCaptured.push(intent),
      },
    );
    assert.equal(blockedRes, 'blocked');
    assert.equal(customCaptured.length, 1);
  } finally {
    useSessionStageStore.getState().setComposerPrefillDraft(activeWsId, null);
    useSessionStageStore.getState().setComposerPrefillDraft(explicitWsId, null);
    useWorkbench.setState({
      ready: prevState.ready,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      switchingProject: prevState.switchingProject,
      projectRecovery: prevState.projectRecovery,
      sessionModeWorkspaceId: prevState.sessionModeWorkspaceId,
    });
  }
});

test('CanvasComposedViewCard enables @PrefillFollowup when mutable, spawns unsent Thought Node draft + provenance edge, and disables under readOnly/archived/recordPresentation', async () => {
  const { ReactFlowProvider } = await import('@xyflow/react');
  const {
    CanvasComposedViewCard,
    dispatchComposedViewGenerativeIntent,
  } = await import('../canvas/CanvasComposedViewCard.tsx');
  const { buildComposedReportArtifactCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');
  const { sendReportCardToCanvas } = await import('./session-canvas-handoff.ts');
  const { useWorkbench } = await import('../store.ts');

  const prevState = useWorkbench.getState();
  const code = [
    '$choice = "a"',
    'bLocal = ActionButton("切候选", @Set($choice, "b"), "neutral")',
    'bPrefill = ActionButton("转入访谈", @PrefillFollowup("/grill-me 核对组合视图中的关键假设与排除范围"), "primary")',
    'root = Stack([bLocal, bPrefill])',
  ].join('\n');

  const card = buildComposedReportArtifactCard(
    {
      id: 'composed-prefill-1',
      title: '组合视图探索卡',
      blocks: [{ id: 'g1', kind: 'generative_layout', title: '假设权衡', payload: { code } }],
    },
    { sessionId: 'sess-composed-1' },
  );
  assert.ok(card);

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      source: 'project',
      projectId: 'proj-composed-prefill',
      nodes: [],
      edges: [],
    });

    const sent = sendReportCardToCanvas(card, { workspaceId: 'ws-composed-prefill' });
    assert.equal(sent.ok, true);
    const composedNode = useWorkbench.getState().nodes.find((n) => n.id === sent.nodeId);
    assert.ok(composedNode);

    // 1. Mutable Composed View renders enabled @PrefillFollowup ActionButton
    const writableHtml = await renderWithLiveStores(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(CanvasComposedViewCard, {
          id: composedNode.id,
          data: composedNode.data,
          selected: false,
        }),
      ),
    );
    assert.match(
      writableHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">转入访谈<\/button>/,
    );

    // 2. Dispatching @PrefillFollowup spawns an unsent Thought Node draft + provenance edge and invokes onCloseFullscreen
    let closedFullscreen = false;
    const spawned = dispatchComposedViewGenerativeIntent(
      { type: 'prefill_followup', prompt: '/grill-me 核对组合视图中的关键假设与排除范围' },
      {
        nodeId: composedNode.id,
        canMutate: true,
        cardArchived: false,
        onCloseFullscreen: () => {
          closedFullscreen = true;
        },
      },
    );
    assert.equal(spawned.status, 'spawned');
    assert.equal(closedFullscreen, true);
    const stateAfterSpawn = useWorkbench.getState();
    const draftNode = stateAfterSpawn.nodes.find((n) => n.id === spawned.draftId);
    assert.ok(draftNode);
    assert.equal(draftNode.data.kind, 'thought');
    assert.equal(draftNode.data.questionDraft?.branchDraftText, '/grill-me 核对组合视图中的关键假设与排除范围');
    assert.equal(draftNode.data.dshTurnState ?? 'idle', 'idle'); // Never auto-sent!
    assert.equal(
      stateAfterSpawn.edges.some(
        (e) => e.source === composedNode.id && e.target === spawned.draftId,
      ),
      true,
      'expected provenance edge from Composed View to spawned Thought Node draft',
    );

    // 3. Strictly disabled & blocked under readOnly, recordPresentation, and archived
    const countBeforeLocks = useWorkbench.getState().nodes.length;
    for (const [label, lockPatch] of [
      ['readOnly', { readOnly: true, recordPresentation: false }],
      ['recordPresentation', { readOnly: false, recordPresentation: true }],
    ] as const) {
      useWorkbench.setState(lockPatch);
      const lockedHtml = await renderWithLiveStores(
        React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(CanvasComposedViewCard, {
            id: composedNode.id,
            data: composedNode.data,
            selected: false,
          }),
        ),
      );
      assert.match(
        lockedHtml,
        /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">转入访谈<\/button>/,
        `expected disabled ActionButton under ${label}`,
      );
      // Local @Set button stays interactive even under read-only
      assert.match(
        lockedHtml,
        /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">切候选<\/button>/,
      );
      const blocked = dispatchComposedViewGenerativeIntent(
        { type: 'prefill_followup', prompt: '/to-spec 不应生成草稿' },
        { nodeId: composedNode.id, canMutate: true, cardArchived: false },
      );
      assert.equal(blocked.status, 'blocked', `expected blocked dispatch under ${label}`);
    }

    // Archived composed node gate
    useWorkbench.setState({ readOnly: false, recordPresentation: false });
    const archivedData = { ...composedNode.data, archived: true };
    const archivedHtml = await renderWithLiveStores(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(CanvasComposedViewCard, {
          id: composedNode.id,
          data: archivedData,
          selected: false,
        }),
      ),
    );
    assert.match(
      archivedHtml,
      /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">转入访谈<\/button>/,
    );
    const archivedBlocked = dispatchComposedViewGenerativeIntent(
      { type: 'prefill_followup', prompt: '/to-spec 归档卡不得生成草稿' },
      { nodeId: composedNode.id, canMutate: false, cardArchived: true },
    );
    assert.equal(archivedBlocked.status, 'blocked');
    assert.equal(useWorkbench.getState().nodes.length, countBeforeLocks);
  } finally {
    useWorkbench.setState({
      ready: prevState.ready,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      switchingProject: prevState.switchingProject,
      projectRecovery: prevState.projectRecovery,
      source: prevState.source,
      projectId: prevState.projectId,
      nodes: prevState.nodes,
      edges: prevState.edges,
    });
  }
});

test('CanvasRightDrawer and ThoughtNodeCard fullscreen @PrefillFollowup preserve slash commands, spawn unsent branch drafts, and gate readOnly/archived/recordPresentation', async () => {
  const { ReactFlowProvider } = await import('@xyflow/react');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');
  const { SafeMarkdownView } = await import('../canvas/materials/SafeMarkdownView.tsx');
  const { openBranchDraft } = await import('./canvas-draft-store.ts');
  const { decodeGraph } = await import('./model.ts');
  const { resolveNodeActionCapabilities } = await import('./node-action-policy.ts');
  const { useWorkbench } = await import('../store.ts');

  const prevState = useWorkbench.getState();
  const responseMd = [
    '按项目范围拆出候选推进入口：',
    '',
    '```phytory-ui',
    '$track = "grill"',
    'bLocal = ActionButton("切轨道", @Set($track, "spec"), "neutral")',
    'bGrill = ActionButton("访谈收敛", @PrefillFollowup("/grill-me 收敛实验变量与排除标准"), "primary")',
    'bWay = ActionButton("路线探索", @PrefillFollowup("/wayfinder 对比三条备选实现路线"))',
    'bSpec = ActionButton("冻结规格", @ToAssistant("/to-spec 冻结项目规格书"))',
    'root = Stack([bLocal, bGrill, bWay, bSpec])',
    '```',
  ].join('\n');

  const decoded = decodeGraph({
    nodes: [
      {
        id: 'thought-drawer-prefill',
        position: { x: 100, y: 120 },
        data: {
          stepKind: 'thought',
          question: '帮我梳理这个半成型的项目方案',
          response: responseMd,
          summary: '候选推进路线已整理',
          dshTurnState: 'completed',
        },
      },
    ],
    edges: [],
  });
  assert.ok(decoded);
  const thoughtNode = decoded.nodes[0];

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      source: 'project',
      projectId: 'proj-drawer-prefill',
      nodes: [thoughtNode],
      edges: [],
    });

    // 1. Mutable CanvasRightDrawer renders enabled @PrefillFollowup and downgraded @ToAssistant buttons
    const drawerWritableHtml = await renderWithLiveStores(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(CanvasRightDrawer, {
          node: thoughtNode,
          onClose: () => {},
        }),
      ),
    );
    assert.match(drawerWritableHtml, /data-drawer-markdown-response=""/);
    assert.match(drawerWritableHtml, /data-phytory-ui-fence="settled"/);
    assert.match(
      drawerWritableHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">访谈收敛<\/button>/,
    );
    assert.match(
      drawerWritableHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">路线探索<\/button>/,
    );
    assert.match(
      drawerWritableHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">冻结规格<\/button>/,
    );

    // 2. openBranchDraft (wired in CanvasRightDrawer + ThoughtNodeCard fullscreen modal) spawns unsent child draft for plain + slash prompts
    for (const prompt of [
      '先拉取对照组与处理组的缺失率对比表',
      '/grill-me 收敛实验变量与排除标准',
      '/wayfinder 对比三条备选实现路线',
      '/to-spec 冻结项目规格书',
    ]) {
      const draftId = openBranchDraft(thoughtNode.id, { initialGoal: prompt });
      const st = useWorkbench.getState();
      const child = st.nodes.find((n) => n.id === draftId);
      assert.ok(child);
      assert.equal(child.data.questionDraft?.branchDraftText, prompt);
      assert.equal(child.data.questionDraft?.branchQuestionText, prompt);
      assert.equal(child.data.dshTurnState ?? 'idle', 'idle'); // Never auto-sent!
      assert.equal(
        st.edges.some((e) => e.source === thoughtNode.id && e.target === draftId),
        true,
      );
    }

    // 3. Strictly gated under readOnly, recordPresentation, and archived (drawer + fullscreen SafeMarkdownView + openBranchDraft)
    for (const [label, lockPatch] of [
      ['readOnly', { readOnly: true, recordPresentation: false }],
      ['recordPresentation', { readOnly: false, recordPresentation: true }],
    ] as const) {
      useWorkbench.setState(lockPatch);
      const lockedDrawerHtml = await renderWithLiveStores(
        React.createElement(
          ReactFlowProvider,
          null,
          React.createElement(CanvasRightDrawer, {
            node: thoughtNode,
            onClose: () => {},
          }),
        ),
      );
      assert.match(
        lockedDrawerHtml,
        /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">访谈收敛<\/button>/,
        `expected CanvasRightDrawer ActionButton disabled under ${label}`,
      );
      assert.match(
        lockedDrawerHtml,
        /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">切轨道<\/button>/,
      );

      // Verify ThoughtNodeCard fullscreen modal capability gate disables SafeMarkdownView ActionButtons identically
      const caps = resolveNodeActionCapabilities(thoughtNode, {
        ...lockPatch,
        switchingProject: false,
        projectRecovery: null,
        projectId: 'proj-drawer-prefill',
      });
      assert.equal(caps.canMutateNode, false);
      const fullscreenMdHtml = renderToStaticMarkup(
        React.createElement(SafeMarkdownView, {
          text: responseMd,
          generativeUi: {
            mode: 'interactive',
            isStreaming: false,
            host: {
              kind: 'canvas-node',
              nodeId: thoughtNode.id,
              node: thoughtNode,
              containerSurface: 'fullscreen',
              canMutate: caps.canMutateNode,
            },
          },
        }),
      );
      assert.match(
        fullscreenMdHtml,
        /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">访谈收敛<\/button>/,
      );
      assert.throws(() => openBranchDraft(thoughtNode.id, { initialGoal: '/grill-me 不得创建' }));
    }

    // Archived thought node gate
    useWorkbench.setState({ readOnly: false, recordPresentation: false });
    const archivedNode = { ...thoughtNode, data: { ...thoughtNode.data, archived: true } };
    useWorkbench.setState({ nodes: [archivedNode] });
    const archivedDrawerHtml = await renderWithLiveStores(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(CanvasRightDrawer, {
          node: archivedNode,
          onClose: () => {},
        }),
      ),
    );
    assert.match(
      archivedDrawerHtml,
      /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">访谈收敛<\/button>/,
    );
    assert.throws(() => openBranchDraft(archivedNode.id, { initialGoal: '/to-spec 归档节点不得分支' }));
  } finally {
    useWorkbench.setState({
      ready: prevState.ready,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      switchingProject: prevState.switchingProject,
      projectRecovery: prevState.projectRecovery,
      source: prevState.source,
      projectId: prevState.projectId,
      nodes: prevState.nodes,
      edges: prevState.edges,
    });
  }
});

test('WorkspaceReportStage & ReportStageCard gate @PrefillFollowup in Stage presentationMode, and Canvas recordPresentation does NOT block read-only @StageAction/@CiteEntity in Session Mode', async () => {
  const { WorkspaceReportStage } = await import('../session/WorkspaceReportStage.tsx');
  const {
    ReportStageBlocksSurface,
    ReportStageCard,
    dispatchReportStageSurfaceIntent,
  } = await import('../session/ReportStageCard.tsx');
  const { SessionChatPane, applySessionChatGenerativeIntent } = await import('../session/SessionChatPane.tsx');
  const { buildComposedReportArtifactCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');
  const { stageWorkspaceKey, useSessionStageStore } = await import('./session-stage-store.ts');
  const { getSessionComposerDraft, setSessionComposerDraft } = await import('./session-draft-store.ts');
  const { sessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { workbenchPanelCoordinator } = await import('./isolated-panel-coordinator.ts');
  const { useWorkbench } = await import('../store.ts');

  const prevState = useWorkbench.getState();
  const wsId = 'ws-stage-pres-and-ro';
  const sessionId = 'sess-stage-pres-and-ro';

  const code = [
    '$tab = "a"',
    'bLocal = ActionButton("本地切换", @Set($tab, "b"), "neutral")',
    'bStage = ActionButton("切到聚焦视图", @StageAction("focus_report", { reportId: "grid-card-1" }), "neutral")',
    'bCite = ActionButton("引用样本", @CiteEntity("sample", "S-101", "样本 S-101"), "neutral")',
    'bPrefill = ActionButton("追问预填", @PrefillFollowup("/wayfinder 核对样本 S-101"), "primary")',
    'root = Stack([bLocal, bStage, bCite, bPrefill])',
  ].join('\n');

  const card = buildComposedReportArtifactCard(
    {
      id: 'grid-card-1',
      title: '网格演示门禁测试卡',
      blocks: [{ id: 'g1', kind: 'generative_layout', title: '操作区', payload: { code } }],
    },
    { sessionId },
  );
  assert.ok(card);

  const chatMd = `结论：\n\n\`\`\`phytory-ui\n${code}\n\`\`\``;
  const logText = [
    JSON.stringify({ type: 'session/meta', seq: 1, data: { sessionId, workspaceId: wsId } }),
    JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', content: [{ type: 'text', text: '展示候选' }] } }),
    JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: chatMd }] } } }),
  ].join('\n');

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      sessionModeWorkspaceId: wsId,
      sessionModeSessionId: sessionId,
    });
    useSessionStageStore.getState().reset();
    useSessionStageStore.getState().seedCards(wsId, [card]);
    useSessionStageStore.getState().seedStageState(wsId, { loadedOnce: true });
    useSessionStageStore.getState().focusReport(wsId, null);
    setSessionComposerDraft(wsId, sessionId, '');
    sessionTurnRegistry.reset();
    sessionTurnRegistry.seedSessionSnapshot(sessionId, {
      workspaceId: wsId,
      logText,
      ingestStageEvents: false,
    });

    // 1. ReportStageCard directly in presentationMode disables @PrefillFollowup while keeping local @Set enabled
    const cardPresHtml = await renderWithLiveStores(
      React.createElement(ReportStageCard, {
        card,
        pinned: false,
        cited: false,
        presentationMode: true,
        workspaceId: wsId,
        locale: 'zh',
        onFocus: () => {},
        onCite: () => {},
        onTogglePin: () => {},
        onRefresh: () => {},
        onSendToCanvas: () => {},
      }),
    );
    assert.match(
      cardPresHtml,
      /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">追问预填<\/button>/,
      'ReportStageCard in presentationMode must disable @PrefillFollowup',
    );
    assert.match(
      cardPresHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">本地切换<\/button>/,
      'ReportStageCard in presentationMode must keep local @Set enabled',
    );

    // 2. WorkspaceReportStage grid view in Stage Presentation Mode passes presentationMode down to grid cards
    workbenchPanelCoordinator.enterStagePresentation(wsId, { reportId: null, notice: '演示中' });
    useSessionStageStore.getState().focusReport(wsId, null);
    const stageGridPresHtml = await renderWithLiveStores(
      React.createElement(WorkspaceReportStage, {
        workspaceId: wsId,
        locale: 'zh',
        canSendToCanvas: true,
        onBindWorkspace: () => {},
        onSendReportToCanvas: () => {},
        onEnterCanvasMode: () => {},
      }),
    );
    assert.match(stageGridPresHtml, /data-stage-presentation="on"/);
    assert.match(stageGridPresHtml, /data-report-stage-grid=""/);
    assert.match(
      stageGridPresHtml,
      /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">追问预填<\/button>/,
      'WorkspaceReportStage grid view in presentationMode must disable @PrefillFollowup on grid ReportStageCards',
    );
    workbenchPanelCoordinator.exitPresentation();

    // 3. Canvas-only recordPresentation=true does NOT break read-only @StageAction / @CiteEntity in Session Mode,
    //    while still disabling & blocking @PrefillFollowup!
    useWorkbench.setState({
      readOnly: false,
      recordPresentation: true,
      switchingProject: false,
      projectRecovery: null,
    });

    const stageRecPresHtml = await renderWithLiveStores(
      React.createElement(ReportStageBlocksSurface, {
        cardId: card.id,
        blocks: card.blocks ?? [],
        workspaceId: wsId,
        locale: 'zh',
      }),
    );
    assert.match(
      stageRecPresHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">切到聚焦视图<\/button>/,
      'Canvas recordPresentation must NOT disable read-only @StageAction in ReportStageBlocksSurface',
    );
    assert.match(
      stageRecPresHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">引用样本<\/button>/,
      'Canvas recordPresentation must NOT disable read-only @CiteEntity in ReportStageBlocksSurface',
    );
    assert.match(
      stageRecPresHtml,
      /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">追问预填<\/button>/,
      'recordPresentation must still disable @PrefillFollowup in ReportStageBlocksSurface',
    );

    const chatRecPresHtml = await renderWithLiveStores(
      React.createElement(SessionChatPane, {
        workspaceId: wsId,
        sessionId,
        locale: 'zh',
        onSelectSession: () => {},
        onSendTurnToCanvas: () => {},
      }),
    );
    assert.match(
      chatRecPresHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">切到聚焦视图<\/button>/,
      'Canvas recordPresentation must NOT disable read-only @StageAction in SessionChatPane',
    );
    assert.match(
      chatRecPresHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">引用样本<\/button>/,
      'Canvas recordPresentation must NOT disable read-only @CiteEntity in SessionChatPane',
    );
    assert.match(
      chatRecPresHtml,
      /<button type="button" disabled="" class="wb-gen-action-btn wb-gen-action-btn--primary nodrag nopan" data-gen-block="ActionButton">追问预填<\/button>/,
      'recordPresentation must still disable @PrefillFollowup in SessionChatPane',
    );

    // Dispatchers: @StageAction & @CiteEntity succeed under recordPresentation=true; @PrefillFollowup is blocked
    const stageActionRes = dispatchReportStageSurfaceIntent(
      { type: 'stage_action', actionName: 'focus_report', params: { reportId: card.id } },
      { cardId: card.id, workspaceId: wsId, readOnly: false },
    );
    assert.equal(stageActionRes, 'applied');
    assert.equal(
      useSessionStageStore.getState().byWorkspace[stageWorkspaceKey(wsId)]?.focusedReportId,
      card.id,
    );

    const citeRes = dispatchReportStageSurfaceIntent(
      { type: 'cite_entity', entity: { key: 'sample', value: 'S-101', label: '样本 S-101' } },
      { cardId: card.id, workspaceId: wsId, readOnly: false },
    );
    assert.equal(citeRes, 'applied');
    assert.ok(
      useSessionStageStore.getState().byWorkspace[stageWorkspaceKey(wsId)]?.citedReports.some(
        (c) => c.reportId === `${card.id}:entity:sample:S-101`,
      ),
    );

    const chatCiteRes = applySessionChatGenerativeIntent(
      { type: 'cite_entity', entity: { key: 'sample', value: 'S-202', label: '样本 S-202' } },
      { workspaceId: wsId, sessionId, writeBlocked: true },
    );
    assert.equal(chatCiteRes, 'applied');
    assert.ok(
      useSessionStageStore.getState().byWorkspace[stageWorkspaceKey(wsId)]?.citedReports.some(
        (c) => c.reportId === 'chat:entity:sample:S-202',
      ),
    );

    const blockedStagePrefill = dispatchReportStageSurfaceIntent(
      { type: 'prefill_followup', prompt: '/wayfinder 不得写入' },
      { cardId: card.id, workspaceId: wsId, readOnly: false },
    );
    assert.equal(blockedStagePrefill, 'blocked');
    assert.equal(
      useSessionStageStore.getState().byWorkspace[stageWorkspaceKey(wsId)]?.composerPrefillDraft ?? null,
      null,
    );

    const blockedChatPrefill = applySessionChatGenerativeIntent(
      { type: 'prefill_followup', prompt: '/wayfinder 不得写入' },
      { workspaceId: wsId, sessionId, writeBlocked: false },
    );
    assert.equal(blockedChatPrefill, 'blocked');
    assert.equal(getSessionComposerDraft(wsId, sessionId), '');

    // 4. Global readOnly / switchingProject / projectRecovery strictly block ALL external intents
    for (const [label, patch] of [
      ['readOnly', { readOnly: true, recordPresentation: false, switchingProject: false, projectRecovery: null }],
      ['switchingProject', { readOnly: false, recordPresentation: false, switchingProject: true, projectRecovery: null }],
      ['projectRecovery', { readOnly: false, recordPresentation: false, switchingProject: false, projectRecovery: 'missing' as const }],
    ] as const) {
      useWorkbench.setState(patch);
      assert.equal(
        dispatchReportStageSurfaceIntent(
          { type: 'prefill_followup', prompt: '/grill-me blocked' },
          { cardId: card.id, workspaceId: wsId, readOnly: false },
        ),
        'blocked',
        `expected prefill_followup blocked under ${label}`,
      );
      assert.equal(
        applySessionChatGenerativeIntent(
          { type: 'stage_action', actionName: 'focus_report', params: { reportId: card.id } },
          { workspaceId: wsId, sessionId, writeBlocked: false },
        ),
        'blocked',
        `expected stage_action blocked under ${label}`,
      );
    }
  } finally {
    workbenchPanelCoordinator.exitPresentation();
    sessionTurnRegistry.reset();
    useSessionStageStore.getState().reset();
    setSessionComposerDraft(wsId, sessionId, '');
    useWorkbench.setState({
      ready: prevState.ready,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      switchingProject: prevState.switchingProject,
      projectRecovery: prevState.projectRecovery,
      sessionModeWorkspaceId: prevState.sessionModeWorkspaceId,
      sessionModeSessionId: prevState.sessionModeSessionId,
    });
  }
});

test('S1 (#272) & F7 (#253): scientific table column/row headers preserve exact casing (p值, pH, mRNA, kDa, qPCR, log2FC) with zero forced uppercase in workbench.css', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { SafeMarkdownView } = await import('../canvas/materials/SafeMarkdownView.tsx');

  const scientificColumns = ['靶标符号', 'p值', 'pH', 'mRNA', 'kDa', 'qPCR', 'log2FC'] as const;
  const scientificIdentifiers = ['mRNA', 'pH', 'Co', 'CO', 'IC50', 'Ki', 'Channel-A1'] as const;
  const code = [
    'tbl = DataTable(',
    `  ${JSON.stringify(scientificColumns)},`,
    '  [',
    '    ["mRNA", 0.0021, 7.38, 14.2, 42.5, 21.3, 1.84],',
    '    ["pH", 0.041, 7.40, 8.9, 18.0, 24.1, -0.62],',
    '    ["Co", 0.12, 7.35, 3.1, 58.9, 28.4, 0.15],',
    '    ["CO", 0.0004, 7.32, 19.8, 28.0, 19.6, 2.31],',
    '    ["IC50", 0.008, 7.42, 11.4, 65.2, 22.0, -1.45],',
    '    ["Ki", 0.019, 7.39, 9.7, 51.3, 23.5, -0.98],',
    '    ["Channel-A1", 0.0001, 7.41, 25.6, 110.4, 18.2, 3.12]',
    '  ],',
    '  "大小写敏感科研符号核对表"',
    ')',
    'root = Stack([tbl])',
  ].join('\n');

  const html = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code, isStreaming: false },
      locale: 'zh',
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  assert.match(html, /data-generative-surface="ready"/);
  const theadMatch = html.match(/<thead>([\s\S]*?)<\/thead>/);
  const tbodyMatch = html.match(/<tbody>([\s\S]*?)<\/tbody>/);
  assert.ok(theadMatch, 'expected DataTable <thead>');
  assert.ok(tbodyMatch, 'expected DataTable <tbody>');

  const colHeaders = [...theadMatch[1].matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(
    colHeaders,
    [...scientificColumns],
    'DataTable <th scope="col"> cells must preserve exact scientific column header casing',
  );

  const rowHeaders = [...tbodyMatch[1].matchAll(/<th scope="row"(?:\s+class="[^"]*")?>([^<]+)<\/th>/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(
    rowHeaders,
    [...scientificIdentifiers],
    'DataTable <th scope="row"> cells must preserve exact scientific identifier casing (mRNA, pH, Co vs CO, IC50, Ki, Channel-A1)',
  );
  assert.doesNotMatch(tbodyMatch[1], />MRNA<|>PH<|>IC50\s*<\/td>|>CHANNEL-A1</);

  // Markdown table in SafeMarkdownView (used in Canvas Right Drawer) also preserves exact header casing
  const mdTableHtml = renderToStaticMarkup(
    React.createElement(SafeMarkdownView, {
      text: [
        '| 指标 | p值 | pH | mRNA | kDa | qPCR | log2FC |',
        '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
        '| 药物组 | 0.003 | 7.38 | 14.2 | 42.5 | 21.3 | 1.84 |',
      ].join('\n'),
    }),
  );
  const mdThead = mdTableHtml.match(/<thead>([\s\S]*?)<\/thead>/)?.[1] ?? '';
  for (const header of ['p值', 'pH', 'mRNA', 'kDa', 'qPCR', 'log2FC']) {
    assert.ok(mdThead.includes(`>${header}<`), `Markdown table header must preserve "${header}"`);
  }

  // CSS contract: strip comments and verify ZERO table header/cell rules in workbench.css force uppercase
  const rawCss = readFileSync(resolve(import.meta.dirname, '../styles/workbench.css'), 'utf8');
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

  const leafRuleRe = /([^{}@]+)\{([^{}]*)\}/g;
  const tableUppercaseViolations: string[] = [];
  let theadRuleBody = '';
  for (const match of css.matchAll(leafRuleRe)) {
    const selectorGroup = match[1].trim();
    const body = match[2];
    const hasUppercase =
      /\buppercase\b/.test(body) || /text-transform\s*:\s*uppercase\b/i.test(body);

    for (const rawSel of selectorGroup.split(',')) {
      const sel = rawSel.trim().replace(/\s+/g, ' ');
      if (sel === '.wb-root thead th') {
        theadRuleBody = body;
      }
      if (!hasUppercase) continue;
      if (!/(?:^|[\s>+~:(])(?:thead|tbody|table|th|td)(?=$|[\s>+~:.#[:)])/.test(sel)) continue;
      tableUppercaseViolations.push(sel);
    }
  }

  assert.deepEqual(
    tableUppercaseViolations,
    [],
    `No table header or cell rule in workbench.css may apply uppercase text-transform; found: ${tableUppercaseViolations.join(', ')}`,
  );
  assert.ok(theadRuleBody, 'expected .wb-root thead th rule to exist in workbench.css');
  assert.match(theadRuleBody, /\bfont-mono\b/);
  assert.match(theadRuleBody, /(?:^|\s)text-\[11px\](?=\s|;|$)/);
  assert.match(theadRuleBody, /\bfont-semibold\b/);
  assert.match(theadRuleBody, /(?:^|\s)tracking-\[0\.04em\](?=\s|;|$)/);
  assert.match(theadRuleBody, /\btext-ink-muted\b/);
  assert.doesNotMatch(theadRuleBody, /\buppercase\b|text-transform\s*:\s*uppercase/i);
  assert.doesNotMatch(
    css,
    /(?:^|[},])\s*\.wb-root\s+th\s*\{/m,
    'bare ".wb-root th" rule must not exist in workbench.css because it leaks column-header styles onto <th scope="row">',
  );
  assert.match(
    css,
    /\.wb-gen-table\s+tbody\s+th\s*\{[^}]*text-transform:\s*none;[^}]*\}/s,
    '.wb-gen-table tbody th must explicitly enforce text-transform: none',
  );
});

test('WorkspaceData bindings and SpecChart render >32KB slices, scatter+regression, histogram, multi-series line/area, 2D heatmap, and facets offline with non-blocking diagnostic fallbacks', async () => {
  const { canonicalWorkspaceDataBindingKey } = await import('./generative-surface/index.ts');
  const { validateWorkspaceDataBinding } = await import('../../../packages/workbench-protocols/src/phytory-ui-contract.mjs');

  const cohortBindingCheck = validateWorkspaceDataBinding('datasets/cohort-large.csv', {
    limit: 200,
    offset: 0,
  });
  assert.equal(cohortBindingCheck.ok, true);
  if (!cohortBindingCheck.ok) return;
  const cohortKey = canonicalWorkspaceDataBindingKey(cohortBindingCheck.binding);

  const escapeBindingCheck = validateWorkspaceDataBinding('datasets/escape-symlink.csv', {
    limit: 50,
    offset: 0,
  });
  assert.equal(escapeBindingCheck.ok, true);
  if (!escapeBindingCheck.ok) return;
  const escapeKey = canonicalWorkspaceDataBindingKey(escapeBindingCheck.binding);

  const code = [
    'cohort = WorkspaceData("datasets/cohort-large.csv", { limit: 200, offset: 0 })',
    'tbl = DataTable([], cohort, "大型队列只读切片")',
    'scatterReg = SpecChart({',
    '  mark: "point",',
    '  regression: true,',
    '  encoding: {',
    '    x: { field: "dose", type: "quantitative", title: "Dose (mg)" },',
    '    y: { field: "response", type: "quantitative", title: "Response" },',
    '    color: { field: "arm", type: "nominal" }',
    '  }',
    '}, cohort, "剂量反应线性回归")',
    'hist = SpecChart({',
    '  mark: "bar",',
    '  encoding: {',
    '    x: { field: "response", type: "quantitative", bin: true },',
    '    y: { aggregate: "count", type: "quantitative" }',
    '  },',
    '  title: "响应值分布直方图"',
    '}, cohort)',
    'multiArea = SpecChart({',
    '  mark: "area",',
    '  data: { values: [',
    '    { day: 1, val: 1.2, series: "Control" },',
    '    { day: 2, val: 1.8, series: "Control" },',
    '    { day: 1, val: 1.4, series: "Treated" },',
    '    { day: 2, val: 2.9, series: "Treated" }',
    '  ] },',
    '  encoding: {',
    '    x: { field: "day", type: "quantitative" },',
    '    y: { field: "val", type: "quantitative" },',
    '    color: { field: "series", type: "nominal" }',
    '  },',
    '  title: "多序列面积趋势"',
    '})',
    'heatmap = SpecChart({',
    '  mark: "rect",',
    '  data: { values: [',
    '    { gene: "G1", cond: "T0", expr: 0.2 },',
    '    { gene: "G1", cond: "T1", expr: 2.8 },',
    '    { gene: "G2", cond: "T0", expr: 1.9 },',
    '    { gene: "G2", cond: "T1", expr: 0.4 }',
    '  ] },',
    '  encoding: {',
    '    x: { field: "cond", type: "ordinal" },',
    '    y: { field: "gene", type: "ordinal" },',
    '    color: { field: "expr", type: "quantitative" }',
    '  },',
    '  title: "二维表达热力矩阵"',
    '})',
    'faceted = SpecChart({',
    '  mark: "line",',
    '  facet: { field: "arm" },',
    '  encoding: {',
    '    x: { field: "dose", type: "quantitative" },',
    '    y: { field: "response", type: "quantitative" }',
    '  },',
    '  title: "按组别分面趋势"',
    '}, cohort)',
    'badSliceTbl = DataTable(["a"], WorkspaceData("datasets/escape-symlink.csv", { limit: 50 }), "越界软链测试")',
    'root = Stack([tbl, scatterReg, hist, multiArea, heatmap, faceted, badSliceTbl])',
  ].join('\n');

  const html = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code, isStreaming: false },
      locale: 'zh',
      workspaceId: 'ws-sci-1',
      workspaceDataSlices: {
        [cohortKey]: {
          ok: true,
          fingerprint: '100:98304',
          columns: ['subject_id', 'arm', 'dose', 'response'],
          schema: [
            { name: 'subject_id', type: 'string', nullable: false },
            { name: 'arm', type: 'string', nullable: false },
            { name: 'dose', type: 'number', nullable: false, min: 10, max: 40 },
            { name: 'response', type: 'number', nullable: false, min: 1.1, max: 4.8 },
          ],
          rows: [
            { subject_id: '0001', arm: 'Control', dose: 10, response: 1.1 },
            { subject_id: '0002', arm: 'Control', dose: 20, response: 1.8 },
            { subject_id: '0003', arm: 'Treated', dose: 30, response: 3.4 },
            { subject_id: '0004', arm: 'Treated', dose: 40, response: 4.8 },
          ],
          totalRows: 2400,
          returnedRows: 4,
          offset: 0,
          limit: 200,
          truncated: true,
          warnings: [],
        },
        [escapeKey]: {
          ok: false,
          status: 403,
          fingerprint: null,
          columns: [],
          schema: [],
          rows: [],
          totalRows: 0,
          returnedRows: 0,
          offset: 0,
          limit: 50,
          truncated: false,
          warnings: [],
          error: 'symlink targets are not permitted',
        },
      },
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  assert.match(html, /data-generative-surface="ready"/);
  assert.match(html, /<th scope="col">subject_id<\/th>/);
  assert.match(html, /2400/);
  assert.match(html, /data-gen-block="SpecChart"/);
  assert.match(html, /data-spec-chart-regression=""/);
  assert.match(html, /data-spec-chart-mark="histogram"/);
  assert.match(html, /data-spec-chart-mark="area"/);
  assert.match(html, /data-spec-chart-mark="heatmap"/);
  assert.match(html, /data-spec-chart-facet-panel=/);
  assert.match(html, /data-gen-workspace-data-status="error"/);
  assert.match(html, /symlink targets are not permitted/);
  assert.doesNotMatch(html, /https?:\/\//i);

  // External data URL inside SpecChart MUST fail closed when settled
  const remoteUrlEval = evaluateSurface(
    {
      kind: 'phytory-ui',
      code: 'c = SpecChart({ mark: "bar", data: { url: "https://cdn.example/leak.json" }, encoding: { x: { field: "a" }, y: { field: "b" } } })\nroot = Stack([c])',
      isStreaming: false,
    },
    DEFAULT_EXPLORATION_CATALOG,
  );
  assert.equal(remoteUrlEval.status, 'failed');
});

test('Viewport3D, single-active-WebGL budget guard, MediaCompare accessible split-slider, and provenance anti-spoofing enforce strict workspace confinement', async () => {
  const gsModule = await import('./generative-surface/index.ts');
  const { createWebglViewportBudget } = gsModule as typeof gsModule & {
    createWebglViewportBudget: (maxActive?: number) => {
      acquire: (id: string, onEvict: () => void) => boolean;
      release: (id: string) => void;
      isActive: (id: string) => boolean;
      activeIds: () => string[];
    };
  };
  assert.equal(typeof createWebglViewportBudget, 'function');

  // 1. Verify single-active-WebGL budget guard evicts prior viewport on second acquire
  const budget = createWebglViewportBudget(1);
  const evicted: string[] = [];
  assert.equal(budget.acquire('vp-1', () => evicted.push('vp-1')), true);
  assert.deepEqual(budget.activeIds(), ['vp-1']);
  assert.equal(budget.acquire('vp-2', () => evicted.push('vp-2')), true);
  assert.deepEqual(evicted, ['vp-1']);
  assert.equal(budget.isActive('vp-1'), false);
  assert.equal(budget.isActive('vp-2'), true);
  budget.release('vp-2');
  assert.deepEqual(budget.activeIds(), []);

  // 2. Render Viewport3D + MediaCompare with confined /workspace-assets/<workspaceId>/... URLs
  const code = [
    'mesh = Viewport3D("models/vascular scaffold.glb", "三维血管支架网格", { cameraPreset: "iso", caption: "离线 Three.js 网格检视" })',
    'cmp = MediaCompare("figures/day0.png", "figures/day7.webp", "Day 0 基线", "Day 7 处理后", "组织切片前后对比", "split")',
    'root = Stack([mesh, cmp])',
  ].join('\n');

  const html = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code, isStreaming: false },
      locale: 'zh',
      workspaceId: 'ws-alpha',
      containerSurface: 'canvas-card',
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  assert.match(html, /data-generative-surface="ready"/);
  assert.match(html, /data-gen-block="Viewport3D"/);
  assert.match(html, /data-viewport3d-state="poster"/);
  assert.match(html, /data-viewport3d-format="glb"/);
  assert.match(
    html,
    /data-viewport3d-asset-url="\/workspace-assets\/ws-alpha\/models\/vascular%20scaffold\.glb"/,
  );
  assert.match(html, /data-viewport3d-activate=""/);

  assert.match(html, /data-gen-block="MediaCompare"/);
  assert.match(html, /data-mediacompare-mode="split"/);
  assert.match(html, /\/workspace-assets\/ws-alpha\/figures\/day0\.png/);
  assert.match(html, /\/workspace-assets\/ws-alpha\/figures\/day7\.webp/);
  // Modern web guidance: labeled <input type="range"> for split slider
  assert.match(html, /<label[^>]+for="([^"]+)"[^>]*>[\s\S]*?<input[^>]+id="\1"[^>]+type="range"/);

  // Unbound workspaceId renders clean non-blocking status fallback instead of broken URLs
  const unboundHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code, isStreaming: false },
      locale: 'zh',
      workspaceId: null,
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );
  assert.match(unboundHtml, /data-viewport3d-status="unbound"/);
  assert.match(unboundHtml, /data-mediacompare-status="unbound"/);
  assert.doesNotMatch(unboundHtml, /\/workspace-assets\//);

  // 3. Path traversal, external URLs, and SVG in MediaCompare / Viewport3D fail closed
  for (const badCode of [
    'v = Viewport3D("../secret.glb")\nroot = Stack([v])',
    'v = Viewport3D("%2e%2e/secret.glb")\nroot = Stack([v])',
    'v = Viewport3D("models/.hidden/secret.glb")\nroot = Stack([v])',
    'v = Viewport3D("node_modules/pkg/mesh.glb")\nroot = Stack([v])',
    'v = Viewport3D(".venv/lib/mesh.glb")\nroot = Stack([v])',
    'v = Viewport3D(".phytory/work/ticket.glb")\nroot = Stack([v])',
    'v = Viewport3D("https://evil.example/mesh.glb")\nroot = Stack([v])',
    'v = Viewport3D(".phytory/human-notes.glb")\nroot = Stack([v])',
    'm = MediaCompare("figures/ok.png", "../escape.png")\nroot = Stack([m])',
    'm = MediaCompare("figures/.cache/a.png", "figures/ok.png")\nroot = Stack([m])',
    'm = MediaCompare("figures/xss.svg", "figures/ok.png")\nroot = Stack([m])',
    'm = MediaCompare("https://cdn.example/a.png", "figures/ok.png")\nroot = Stack([m])',
  ]) {
    const res = evaluateSurface(
      { kind: 'phytory-ui', code: badCode, isStreaming: false },
      DEFAULT_EXPLORATION_CATALOG,
    );
    assert.equal(res.status, 'failed', `expected fail-closed for: ${badCode}`);
  }

  // 4. Provenance anti-spoofing guard (ADR-0032 Clause 6 / ADR-0034 Clause 3)
  for (const spoofCode of [
    'p = ToolReadReceipt("verified")\nroot = Stack([p])',
    'p = ScientificPrediction("claim", "0.99")\nroot = Stack([p])',
    'p = DeliveryBrief("S-grade")\nroot = Stack([p])',
  ]) {
    const res = evaluateSurface(
      { kind: 'phytory-ui', code: spoofCode, isStreaming: false },
      DEFAULT_EXPLORATION_CATALOG,
    );
    assert.equal(res.status, 'failed', `expected provenance lock rejection for: ${spoofCode}`);
  }

  // 5. CSS rules check: separate WebKit and Moz slider pseudo-selectors + theme series tokens
  const css = await readFile(new URL('../styles/workbench.css', import.meta.url), 'utf8');
  assert.match(css, /\.wb-gen-media-slider::-webkit-slider-thumb\s*\{/);
  assert.match(css, /\.wb-gen-media-slider::-moz-range-thumb\s*\{/);
  assert.doesNotMatch(
    css,
    /::-webkit-slider-[^,{]+,\s*[^{]*::-moz-range-/,
    'WebKit and Firefox range slider pseudo-selectors must never be combined in a comma list',
  );
});

test('Slice 5 (#249): phytory-ui viewId fences, ReportStageCard Undo/Save controls, and Composed View Canvas/Drawer/Fullscreen parity preserve workspaceId confinement', async () => {
  const { SafeMarkdownView, hasPhytoryUiFence } = await import('../canvas/materials/SafeMarkdownView.tsx');
  const { CompactCitationResponse } = await import('../canvas/InlineCitationText.tsx');
  const { ReportStageCard } = await import('../session/ReportStageCard.tsx');
  const { ReportFocusedView } = await import('../session/ReportFocusedView.tsx');
  const { ComposedSurface } = await import('../canvas/CanvasComposedViewCard.tsx');
  const { sendReportCardToCanvas } = await import('./session-canvas-handoff.ts');
  const { useWorkbench } = await import('../store.ts');
  const { normalizeReportStageCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');

  // 1. Fence with viewId=... and title="..." is recognized across SafeMarkdownView & CompactCitationResponse
  const mdWithViewId = [
    '探索对比如下：',
    '```phytory-ui viewId=cohort-overview title="队列对比视图" span=wide',
    'cmp = MediaCompare("figures/pre.png", "figures/post.png", "处理前", "处理后", "切片对比")',
    'mesh = Viewport3D("models/organoid.glb", "类器官网格")',
    'root = Stack([cmp, mesh])',
    '```',
  ].join('\n');

  assert.equal(hasPhytoryUiFence(mdWithViewId), true);

  const fenceHtml = await renderWithLiveStores(
    React.createElement(SafeMarkdownView, {
      text: mdWithViewId,
      generativeUi: {
        mode: 'interactive',
        isStreaming: false,
        host: {
          kind: 'session-chat',
          workspaceId: 'ws-fence-1',
          sessionId: 'sess-fence-1',
          readOnly: false,
        },
      },
    }),
  );
  assert.match(fenceHtml, /data-phytory-ui-view-id="cohort-overview"/);
  assert.match(fenceHtml, /\/workspace-assets\/ws-fence-1\/figures\/pre\.png/);
  assert.match(fenceHtml, /\/workspace-assets\/ws-fence-1\/models\/organoid\.glb/);

  const compactHtml = renderToStaticMarkup(
    React.createElement(CompactCitationResponse, {
      markdown: mdWithViewId,
      context: {},
      locale: 'zh',
    }),
  );
  assert.doesNotMatch(compactHtml, /MediaCompare\(/);

  // 2. ReportStageCard and ReportFocusedView render version pill, Undo/Redo, and Save to Workspace Views
  const stageCard = normalizeReportStageCard({
    id: 'cohort-overview',
    viewId: 'cohort-overview',
    title: '队列对比视图 v2',
    kind: 'artifact',
    source: 'session_artifact',
    status: 'ready',
    span: 'wide',
    blocks: [
      {
        id: 'gen-1',
        kind: 'generative_layout',
        title: '队列对比视图 v2',
        payload: {
          code: [
            'cmp = MediaCompare("figures/pre.png", "figures/post.png", "处理前", "处理后")',
            'mesh = Viewport3D("models/organoid.glb", "类器官网格")',
            'root = Stack([cmp, mesh])',
          ].join('\n'),
        },
      },
    ],
  });
  assert.ok(stageCard);

  const cardProps = {
    card: stageCard,
    pinned: true,
    cited: false,
    workspaceId: 'ws-stage-9',
    locale: 'zh' as const,
    viewVersionMeta: {
      viewId: 'cohort-overview',
      versionNumber: 2,
      totalVersions: 3,
      canUndo: true,
      canRedo: true,
      isSaved: false,
      hasSavedBefore: true,
      saving: false,
      saveError: null,
    },
    onUndoViewRevision: () => {},
    onRedoViewRevision: () => {},
    onSaveToWorkspaceViews: () => {},
    onFocus: () => {},
    onCite: () => {},
    onTogglePin: () => {},
    onRefresh: () => {},
    onSendToCanvas: () => {},
  };

  const stageCardHtml = await renderWithLiveStores(
    React.createElement(ReportStageCard, cardProps as unknown as Parameters<typeof ReportStageCard>[0]),
  );
  assert.match(stageCardHtml, /data-report-view-version="2\/3"/);
  assert.match(stageCardHtml, /data-report-view-undo="cohort-overview"/);
  assert.match(stageCardHtml, /回退上一版/);
  assert.match(stageCardHtml, /data-report-view-redo="cohort-overview"/);
  assert.match(stageCardHtml, /data-report-save-view="cohort-overview"/);
  assert.match(stageCardHtml, /\/workspace-assets\/ws-stage-9\/figures\/pre\.png/);

  const focusedHtml = await renderWithLiveStores(
    React.createElement(ReportFocusedView, {
      card: stageCard,
      pinned: true,
      cited: false,
      activeFilters: {},
      updatedByAgent: false,
      selectedRows: [],
      workspaceId: 'ws-stage-9',
      locale: 'zh',
      viewVersionMeta: cardProps.viewVersionMeta,
      onUndoViewRevision: () => {},
      onRedoViewRevision: () => {},
      onSaveToWorkspaceViews: () => {},
      onBack: () => {},
      onTogglePin: () => {},
      onCite: () => {},
      onSendToCanvas: () => {},
      onRefresh: () => {},
      onApplyFilters: () => {},
      onToggleRow: () => {},
      onClearRows: () => {},
    } as unknown as Parameters<typeof ReportFocusedView>[0]),
  );
  assert.match(focusedHtml, /data-report-view-version="2\/3"/);
  assert.match(focusedHtml, /data-report-view-undo="cohort-overview"/);
  assert.match(focusedHtml, /data-report-save-view="cohort-overview"/);

  // 3. Send to Canvas creates a Composed View Node that renders Workspace assets across Canvas card, Drawer, and Fullscreen
  const prevState = useWorkbench.getState();
  try {
    useWorkbench.setState({
      source: 'project',
      projectId: 'proj-parity',
      switchingProject: false,
      readOnly: false,
      recordPresentation: false,
      phytoryWorkspaceId: null,
      sessionModeWorkspaceId: null,
      nodes: [],
      edges: [],
    });
    const { savedCanvasView } = await import('./canvas-composed-view.ts');
    const sent = sendReportCardToCanvas(stageCard, { workspaceId: 'ws-stage-9' });
    assert.equal(sent.ok, true);
    const composedNode = useWorkbench.getState().nodes.find((n) => n.id === sent.nodeId);
    assert.ok(composedNode);
    const savedView = savedCanvasView(composedNode.data.canvasResearchView);
    assert.ok(savedView);
    const latestReceipt = savedView.declarations.at(-1)!;

    for (const surface of ['canvas-card', 'drawer', 'fullscreen'] as const) {
      const composedHtml = await renderWithLiveStores(
        React.createElement(ComposedSurface, {
          nodeId: composedNode.id,
          view: savedView,
          receipt: latestReceipt,
          canMutate: true,
          containerSurface: surface,
        } as unknown as Parameters<typeof ComposedSurface>[0]),
      );
      assert.match(
        composedHtml,
        /\/workspace-assets\/ws-stage-9\/figures\/pre\.png/,
        `ComposedSurface (${surface}) must resolve workspaceId from handoffProvenance`,
      );
      assert.match(
        composedHtml,
        /data-viewport3d-asset-url="\/workspace-assets\/ws-stage-9\/models\/organoid\.glb"/,
        `ComposedSurface (${surface}) must render Viewport3D confined asset URL`,
      );
    }
  } finally {
    useWorkbench.setState({
      source: prevState.source,
      projectId: prevState.projectId,
      switchingProject: prevState.switchingProject,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      phytoryWorkspaceId: prevState.phytoryWorkspaceId,
      sessionModeWorkspaceId: prevState.sessionModeWorkspaceId,
      nodes: prevState.nodes,
      edges: prevState.edges,
    });
  }
});

test('SimpleChart and SpecChart exclude null, undefined, empty-string, and NA cells instead of coercing missing values to 0', () => {
  // 1. Scatter + OLS regression with missing cells: valid points lie strictly on y = 10x (x in [1..3], y in [10..30])
  const scatterRows = [
    { x: 1, y: 10 },
    { x: 2, y: 20 },
    { x: 3, y: 30 },
    { x: 4, y: null },
    { x: null, y: 40 },
    { x: 5, y: undefined },
    { x: '', y: '' },
    { x: '   ', y: 25 },
    { x: 'NA', y: 'NA' },
    { x: false, y: true },
  ];

  const scatterSpec = {
    mark: 'point',
    regression: 'linear',
    encoding: {
      x: { field: 'x', type: 'quantitative' },
      y: { field: 'y', type: 'quantitative' },
    },
  };
  const scatterHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: {
        kind: 'phytory-ui',
        isStreaming: false,
        code: `root = SpecChart(${JSON.stringify(scatterSpec)}, ${JSON.stringify(scatterRows)}, "Scatter Missing Check")`,
      },
      locale: 'en',
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  // Exactly 3 valid <circle> marks, R² = 1.000, and min ticks are 1 and 10 (never 0!)
  assert.equal((scatterHtml.match(/<circle\b/g) ?? []).length, 3);
  assert.match(scatterHtml, /R² = 1\.000/);
  assert.doesNotMatch(scatterHtml, />0<\/text>/);

  // 2. Histogram, Boxplot, Heatmap, Categorical Bar (mean/median), Filter, and SimpleChart with all-missing or mixed-missing rows
  const allMissingRows = [
    { arm: 'A', val: null, binX: null, row: 'R1' },
    { arm: 'A', val: undefined, binX: '', row: 'R2' },
    { arm: 'B', val: '', binX: '   ', row: 'R1' },
    { arm: 'B', val: 'NA', binX: 'NA', row: 'R2' },
  ];
  const boxRows = [
    ...allMissingRows,
    { arm: 'A', val: 100 },
    { arm: 'A', val: 100 },
  ];

  const allMissingCode = [
    `simple = SimpleChart("bar", ${JSON.stringify(allMissingRows)}, "arm", "val", "Simple Missing")`,
    `hist = SpecChart(${JSON.stringify({ mark: 'histogram', encoding: { x: { field: 'binX', type: 'quantitative' } } })}, ${JSON.stringify(allMissingRows)})`,
    `box = SpecChart(${JSON.stringify({ mark: 'boxplot', encoding: { x: { field: 'arm', type: 'nominal' }, y: { field: 'val', type: 'quantitative' } } })}, ${JSON.stringify(boxRows)})`,
    `heat = SpecChart(${JSON.stringify({ mark: 'heatmap', encoding: { x: { field: 'arm', type: 'nominal' }, y: { field: 'row', type: 'nominal' }, color: { field: 'val', type: 'quantitative' } } })}, ${JSON.stringify(allMissingRows)})`,
    `catFilter = SpecChart(${JSON.stringify({ mark: 'bar', transform: [{ filter: { field: 'val', gte: -10 } }], encoding: { x: { field: 'arm', type: 'nominal' }, y: { field: 'val', type: 'quantitative', aggregate: 'mean' } } })}, ${JSON.stringify(allMissingRows)})`,
    'root = Stack([simple, hist, box, heat, catFilter])',
  ].join('\n');

  const allMissingHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', isStreaming: false, code: allMissingCode },
      locale: 'en',
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  assert.match(allMissingHtml, /No numeric series points to plot\./);
  assert.match(allMissingHtml, /No numeric values to bin\./);
  assert.match(allMissingHtml, /No valid matrix values\./);
  assert.match(allMissingHtml, /No records available to plot\./);
  // Boxplot only has group A (two 100s, min=max=100, never group B and never whisker down to 0)
  assert.match(allMissingHtml, />A<\/text>/);
  assert.doesNotMatch(allMissingHtml, />B<\/text>/);

  // 3. Categorical mean/median bars exclude missing cells (mean of [10, 10, null, '', 'NA'] === 10, equal to control bar [10])
  const catMeanRows = [
    { arm: 'WithMissing', val: 10 },
    { arm: 'WithMissing', val: 10 },
    { arm: 'WithMissing', val: null },
    { arm: 'WithMissing', val: undefined },
    { arm: 'WithMissing', val: '' },
    { arm: 'WithMissing', val: 'NA' },
    { arm: 'Clean10', val: 10 },
  ];
  const catMeanSpec = {
    mark: 'bar',
    encoding: {
      x: { field: 'arm', type: 'nominal' },
      y: { field: 'val', type: 'quantitative', aggregate: 'mean' },
    },
  };
  const catMeanHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: {
        kind: 'phytory-ui',
        isStreaming: false,
        code: `root = SpecChart(${JSON.stringify(catMeanSpec)}, ${JSON.stringify(catMeanRows)})`,
      },
      locale: 'en',
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );
  const barHeights = [...catMeanHtml.matchAll(/<rect\b[^>]*\bheight="([^"]+)"/g)].map((m) => Number(m[1]));
  assert.equal(barHeights.length, 2);
  assert.equal(barHeights[0], barHeights[1]);
});

test('Ticket #260: unified Generative Surface Host owns 6-field Canvas sessionId resolution, live canWriteGraph gating, Canvas-local stage-cite parity, and fence pin/send actions', async () => {
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { decodeGraph } = await import('./model.ts');
  const {
    dispatchGenerativeSurfaceIntent,
    pinGenerativeArtifactFenceToStage,
    pinGenerativeUiFenceToStage,
    resolveCanvasNodeSessionId,
    resolveGenerativeSurfaceHostBinding,
    sendGenerativeUiFenceToCanvas,
  } = await import('./generative-surface-host.ts');

  resetWorkbenchStore();
  useSessionStageStore.getState().reset();
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-host-260',
    phytoryWorkspaceId: 'ws-host-260',
    sessionModeWorkspaceId: 'ws-host-260',
    sessionModeSessionId: 'sess-mode-260',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
  });

  // 1. Canonical 6-field sessionId resolution matches across CanvasRightDrawer and ThoughtNodeCard
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'req-anchor-260',
        position: { x: 0, y: 0 },
        data: {
          question: 'Request Anchor',
          response: '',
          dshSessionId: '',
        },
      },
      {
        id: 'ans-node-260',
        position: { x: 420, y: 0 },
        data: {
          question: 'Answer Node',
          response: 'Answer text',
        },
      },
    ],
    edges: [],
  });
  assert.ok(decoded);
  const requestAnchor = {
    ...decoded.nodes[0]!,
    data: {
      ...decoded.nodes[0]!.data,
      canvasExecution: {
        version: 1 as const,
        attemptId: 'att-1',
        nodeId: 'req-anchor-260',
        projectId: 'proj-host-260',
        sessionId: 'sess-from-request-exec',
        requestId: 'req-1',
        delivery: 'accepted' as const,
        observation: 'completed' as const,
        status: 'completed' as const,
        startedAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    },
  };
  const answerNode = {
    ...decoded.nodes[1]!,
    data: {
      ...decoded.nodes[1]!.data,
      canvasAnswer: {
        sourceId: 'src-260',
        requestNodeId: 'req-anchor-260',
        requestId: 'req-1',
        userMessageId: 'u-1',
        sessionId: '',
      },
    },
  };
  useWorkbench.setState({ nodes: [requestAnchor, answerNode] });

  assert.equal(
    resolveCanvasNodeSessionId(answerNode, undefined, [requestAnchor, answerNode]),
    'sess-from-request-exec',
  );
  const drawerBinding = resolveGenerativeSurfaceHostBinding({
    kind: 'canvas-node',
    nodeId: answerNode.id,
    node: answerNode,
    containerSurface: 'drawer',
  });
  const fullscreenBinding = resolveGenerativeSurfaceHostBinding({
    kind: 'canvas-node',
    nodeId: answerNode.id,
    node: answerNode,
    containerSurface: 'fullscreen',
  });
  assert.equal(drawerBinding.sessionId, 'sess-from-request-exec');
  assert.equal(fullscreenBinding.sessionId, 'sess-from-request-exec');
  assert.equal(drawerBinding.workspaceId, 'ws-host-260');

  // 2. Canvas-node artifact onCite routes locally into Canvas branch draft (preserving #256 isolation from Session Mode)
  assert.ok(drawerBinding.onArtifactCite, 'Canvas target must intercept phytory:stage-cite locally');
  const citedOk = drawerBinding.onArtifactCite(
    {
      type: 'phytory:stage-cite',
      panelId: 'view-sim',
      citation: {
        title: '模拟曲线',
        summary: 't=48h',
      },
      readOnly: true,
    },
    { panelId: 'view-sim', formattedFollowupPrompt: '围绕「模拟曲线」（t=48h）继续分析' },
  );
  assert.equal(citedOk, true);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice('ws-host-260').citedReports.length, 0);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice('ws-host-260').composerPrefillDraft, null);
  const wbAfterCite = useWorkbench.getState();
  const spawnedBranch = wbAfterCite.nodes.find((n) => Boolean(n.data.questionDraft));
  assert.ok(spawnedBranch);
  assert.equal(
    wbAfterCite.edges.some((e) => e.source === answerNode.id && e.target === spawnedBranch.id),
    true,
  );
  assert.match(spawnedBranch.data.questionDraft?.branchQuestionText ?? '', /围绕「模拟曲线」（t=48h）继续分析/);

  // 3. Live canWriteGraph gating blocks Canvas mutations when recordPresentation or readOnly turns on
  useWorkbench.setState({ recordPresentation: true });
  assert.equal(
    drawerBinding.canDispatchIntent({ type: 'prefill_followup', prompt: 'blocked under presentation' }),
    false,
  );
  assert.equal(
    dispatchGenerativeSurfaceIntent(
      { type: 'prefill_followup', prompt: 'blocked under presentation' },
      { kind: 'canvas-node', nodeId: answerNode.id, node: answerNode, containerSurface: 'drawer' },
    ).status,
    'blocked',
  );
  useWorkbench.setState({ recordPresentation: false });

  // 4. Unified pinToStage / sendToCanvas actions for phytory-ui and phytory-artifact fences
  const uiPinRes = pinGenerativeUiFenceToStage(
    {
      code: 'm1 = Metric("收益", 42, "%", "+4%", "ok")\nroot = Stack([m1])',
      blockIndex: 0,
      viewId: 'host-pin-view',
      title: '宿主固定视图',
      span: 'wide',
    },
    { kind: 'session-chat', workspaceId: 'ws-host-260', sessionId: 'sess-mode-260', turnIndex: 0 },
  );
  assert.equal(uiPinRes.applied, true);
  assert.equal(useSessionStageStore.getState().getWorkspaceSlice('ws-host-260').focusedReportId, 'host-pin-view');

  const artPinRes = pinGenerativeArtifactFenceToStage(
    {
      blockIndex: 1,
      descriptor: {
        schemaVersion: 'generative-artifact/1',
        artifactId: 'host-pin-app',
        viewId: 'view-host-pin-app',
        title: '宿主微应用',
        entry: 'index.html',
      },
    },
    { kind: 'session-chat', workspaceId: 'ws-host-260', sessionId: 'sess-mode-260', turnIndex: 0 },
  );
  assert.equal(artPinRes.applied, true);

  let handedOffCardId: string | null = null;
  sendGenerativeUiFenceToCanvas(
    {
      code: 'm1 = Metric("收益", 42, "%", "+4%", "ok")\nroot = Stack([m1])',
      blockIndex: 0,
      viewId: 'host-pin-view',
      title: '宿主固定视图',
    },
    { kind: 'session-chat', workspaceId: 'ws-host-260', sessionId: 'sess-mode-260', turnIndex: 0 },
    {
      coordinator: {
        handoffReportCardToCanvas: (card) => {
          handedOffCardId = card.id;
          return { ok: true, nodeId: 'node-handoff-260', deduplicated: false };
        },
      },
    },
  );
  assert.equal(handedOffCardId, 'host-pin-view');

  resetWorkbenchStore();
  useSessionStageStore.getState().reset();
});

test('Ticket #263: ReportStageBlocksSurface and ComposedSurface project structured blocks directly with single-mount GenerativeSurface and zero StructuredBlocksAdapter glue', async () => {
  const { ReportStageBlocksSurface } = await import('../session/ReportStageCard.tsx');
  const { ComposedSurface } = await import('../canvas/CanvasComposedViewCard.tsx');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');

  resetWorkbenchStore();
  useSessionStageStore.getState().reset();
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-263',
    phytoryWorkspaceId: 'ws-263',
    sessionModeWorkspaceId: 'ws-263',
  });

  const code = 'm1 = Metric("净增益", 18, "%", "+3%", "ok")\nroot = Stack([m1])';

  // 1. ReportStageBlocksSurface renders deterministic summary + single-mount generative_layout
  const stageHtml = await renderWithLiveStores(
    React.createElement(ReportStageBlocksSurface, {
      cardId: 'card-263',
      workspaceId: 'ws-263',
      locale: 'zh',
      blocks: [
        { id: 'sum-1', kind: 'summary', title: '概览', markdown: '直出结构化摘要' },
        { id: 'gen-1', kind: 'generative_layout', title: '探索视图', payload: { code } },
      ],
    }),
  );
  assert.match(stageHtml, /data-report-blocks-stack=""/);
  assert.match(stageHtml, /直出结构化摘要/);
  assert.match(stageHtml, /净增益/);
  assert.equal((stageHtml.match(/data-generative-surface=/g) ?? []).length, 1);
  assert.doesNotMatch(stageHtml, /data-generative-adapter="structured-blocks"/);

  // 2. ComposedSurface renders deterministic summary + single-mount generative_layout
  const { buildComposedReportArtifactCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');
  const { buildComposedViewFromReportCard } = await import('./session-canvas-handoff.ts');
  const composedCard = buildComposedReportArtifactCard(
    {
      id: 'card-263-composed',
      title: '直出组合视图',
      blocks: [
        { id: 'c-sum', kind: 'summary', title: '摘要块', markdown: '画布直出摘要' },
        { id: 'c-gen', kind: 'generative_layout', title: '画布探索块', payload: { code } },
      ],
    },
    { sessionId: 'sess-263' },
  );
  assert.ok(composedCard);
  const handoff = buildComposedViewFromReportCard(composedCard, {
    projectId: 'proj-263',
    workspaceId: 'ws-263',
    existingNodes: [],
  });
  assert.ok(handoff);
  const receipt = handoff.view.declarations[0]!;
  const composedHtml = await renderWithLiveStores(
    React.createElement(ComposedSurface, {
      nodeId: 'node-263',
      view: handoff.view,
      receipt,
      canMutate: true,
      surfaceContext: 'canvas-card',
    }),
  );
  assert.match(composedHtml, /data-composed-layout=/);
  assert.match(composedHtml, /画布直出摘要/);
  assert.match(composedHtml, /净增益/);
  assert.equal((composedHtml.match(/data-generative-surface=/g) ?? []).length, 1);
  assert.doesNotMatch(composedHtml, /data-generative-adapter="structured-blocks"/);

  // 3. Structural ratchet: zero StructuredBlocksAdapter, vacuous z.custom catalogs, or Context side-channels remain
  const [evaluatorSrc, stageCardSrc, composedCardSrc] = await Promise.all([
    readFile(new URL('./generative-surface/evaluator.ts', import.meta.url), 'utf8'),
    readFile(new URL('../session/ReportStageCard.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../canvas/CanvasComposedViewCard.tsx', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(evaluatorSrc, /evaluateStructuredBlocks|structured-blocks/);
  assert.doesNotMatch(stageCardSrc, /createBlockCatalog|StageSurfaceContext|z\.custom|structured-blocks/);
  assert.doesNotMatch(composedCardSrc, /createBlockCatalog|createContext|z\.custom|structured-blocks/);

  resetWorkbenchStore();
  useSessionStageStore.getState().reset();
});

test('S3 (#272): user-facing generative exploration block header badges hide internal viewId slugs while preserving data-* DOM hooks', async () => {
  const { SafeMarkdownView } = await import('../canvas/materials/SafeMarkdownView.tsx');
  const { ReportStageCard } = await import('../session/ReportStageCard.tsx');
  const { ReportFocusedView } = await import('../session/ReportFocusedView.tsx');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { normalizeReportStageCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');

  const baseHost = {
    kind: 'canvas-node' as const,
    containerSurface: 'drawer' as const,
    workspaceId: 'ws-s3',
    nodeId: 'node-s3',
    readOnly: false,
  };

  try {
    useWorkbench.setState({ locale: 'zh' });

    // 1. SafeMarkdownView with viewId + title shows readable title only (no parenthesized slug)
    const withTitleHtml = await renderWithLiveStores(
      React.createElement(SafeMarkdownView, {
        text: [
          '```phytory-ui viewId=drug-cohort title="药物队列对比"',
          'm = Metric("样本量", 128)',
          'root = Stack([m])',
          '```',
        ].join('\n'),
        generativeUi: { mode: 'interactive', isStreaming: false, host: baseHost },
      }),
    );
    assert.match(withTitleHtml, /data-phytory-ui-view-id="drug-cohort"/);
    const badgeWithTitle = withTitleHtml.match(/<span class="wb-gen-fence-badge">([\s\S]*?)<\/span>/)?.[1] ?? '';
    assert.equal(badgeWithTitle, '生成式探索块 · 药物队列对比');
    assert.doesNotMatch(badgeWithTitle, /drug-cohort/);

    // 2. SafeMarkdownView with viewId only (no title) omits the slug rather than displaying raw viewId
    useWorkbench.setState({ locale: 'en' });
    const viewIdOnlyHtml = await renderWithLiveStores(
      React.createElement(SafeMarkdownView, {
        text: [
          '```phytory-ui viewId=drug-cohort',
          'm = Metric("样本量", 128)',
          'root = Stack([m])',
          '```',
        ].join('\n'),
        generativeUi: { mode: 'interactive', isStreaming: false, host: baseHost },
      }),
    );
    assert.match(viewIdOnlyHtml, /data-phytory-ui-view-id="drug-cohort"/);
    const badgeViewIdOnly = viewIdOnlyHtml.match(/<span class="wb-gen-fence-badge">([\s\S]*?)<\/span>/)?.[1] ?? '';
    assert.equal(badgeViewIdOnly, 'Generative Exploration');
    assert.doesNotMatch(badgeViewIdOnly, /drug-cohort/);

    // 3. SafeMarkdownView with title only (no viewId) still displays the readable title
    useWorkbench.setState({ locale: 'zh' });
    const titleOnlyHtml = await renderWithLiveStores(
      React.createElement(SafeMarkdownView, {
        text: [
          '```phytory-ui title="剂量反应曲线"',
          'm = Metric("IC50", 12.6, "nM")',
          'root = Stack([m])',
          '```',
        ].join('\n'),
        generativeUi: { mode: 'interactive', isStreaming: false, host: baseHost },
      }),
    );
    const badgeTitleOnly = titleOnlyHtml.match(/<span class="wb-gen-fence-badge">([\s\S]*?)<\/span>/)?.[1] ?? '';
    assert.equal(badgeTitleOnly, '生成式探索块 · 剂量反应曲线');
  } finally {
    resetWorkbenchStore();
  }

  // 4. ReportStageCard & ReportFocusedView version pills retain data-report-view-id without leaking the slug in text
  const stageCard = normalizeReportStageCard({
    id: 'drug-cohort',
    viewId: 'drug-cohort',
    title: '药物队列对比',
    kind: 'artifact',
    source: 'session_artifact',
    status: 'ready',
    span: 'wide',
    blocks: [
      {
        id: 'gen-s3',
        kind: 'generative_layout',
        title: '药物队列对比',
        payload: { code: 'm = Metric("样本量", 128)\nroot = Stack([m])' },
      },
    ],
  });
  assert.ok(stageCard);

  const versionMeta = {
    viewId: 'drug-cohort',
    versionNumber: 2,
    totalVersions: 3,
    canUndo: true,
    canRedo: true,
    isSaved: false,
    hasSavedBefore: false,
    saving: false,
    saveError: null,
  };

  const stageCardHtml = await renderWithLiveStores(
    React.createElement(ReportStageCard, {
      card: stageCard,
      pinned: false,
      cited: false,
      workspaceId: 'ws-s3',
      locale: 'zh',
      viewVersionMeta: versionMeta,
      onFocus: () => {},
      onCite: () => {},
      onTogglePin: () => {},
      onRefresh: () => {},
      onSendToCanvas: () => {},
    } as unknown as Parameters<typeof ReportStageCard>[0]),
  );
  assert.match(stageCardHtml, /data-report-view-id="drug-cohort"/);
  const stageVersionPill = stageCardHtml.match(/<span[^>]*wb-report-view-version-pill[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '';
  assert.equal(stageVersionPill, 'v2/3');
  assert.doesNotMatch(stageVersionPill, /drug-cohort/);

  const focusedHtml = await renderWithLiveStores(
    React.createElement(ReportFocusedView, {
      card: stageCard,
      pinned: false,
      cited: false,
      activeFilters: {},
      updatedByAgent: false,
      selectedRows: [],
      workspaceId: 'ws-s3',
      locale: 'zh',
      viewVersionMeta: versionMeta,
      onBack: () => {},
      onTogglePin: () => {},
      onCite: () => {},
      onSendToCanvas: () => {},
      onRefresh: () => {},
      onApplyFilters: () => {},
      onToggleRow: () => {},
      onClearRows: () => {},
    } as unknown as Parameters<typeof ReportFocusedView>[0]),
  );
  assert.match(focusedHtml, /data-report-view-id="drug-cohort"/);
  const focusedVersionPill = focusedHtml.match(/<span[^>]*wb-report-view-version-pill[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '';
  assert.equal(focusedVersionPill, 'v2/3');
  assert.doesNotMatch(focusedVersionPill, /drug-cohort/);

  // 5. ReportFocusedView for a generative artifact card hides viewId slug in revision pill (matching GenerativeArtifactSurface)
  const { buildReportStageCardFromArtifact } = await import('./generative-artifacts-client.ts');
  const artifactCard = buildReportStageCardFromArtifact({
    scopeId: 'ws-s3',
    artifactId: 'art-drug-cohort',
    viewId: 'drug-cohort-app',
    title: '药物队列微应用',
    entry: 'index.html',
    revision: 2,
    sessionId: 'sess-s3',
  });
  assert.ok(artifactCard);

  const focusedArtifactHtml = await renderWithLiveStores(
    React.createElement(ReportFocusedView, {
      card: artifactCard,
      pinned: false,
      cited: false,
      activeFilters: {},
      updatedByAgent: false,
      selectedRows: [],
      workspaceId: 'ws-s3',
      locale: 'zh',
      onBack: () => {},
      onTogglePin: () => {},
      onCite: () => {},
      onSendToCanvas: () => {},
      onRefresh: () => {},
      onApplyFilters: () => {},
      onToggleRow: () => {},
      onClearRows: () => {},
    } as unknown as Parameters<typeof ReportFocusedView>[0]),
  );
  assert.match(focusedArtifactHtml, /data-report-view-id="drug-cohort-app"/);
  const focusedArtifactPill = focusedArtifactHtml.match(/<span[^>]*wb-gen-artifact-rev-pill[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '';
  assert.equal(focusedArtifactPill, '修订 v2');
  assert.doesNotMatch(focusedArtifactPill, /drug-cohort-app/);
});

test('S3 (#272): 3-item KpiStrip exposes data-kpi-count and uses container-aware 3-column / 2+1 full-span / 1-column CSS without row-2 orphan void', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');

  const renderKpiCount = (count: number): string => {
    const items = Array.from({ length: count }, (_, idx) => ({
      label: `指标 ${idx + 1}`,
      value: (idx + 1) * 12.5,
      unit: '%',
    }));
    const code = `k = KpiStrip(${JSON.stringify(items)})\nroot = Stack([k])`;
    return renderToStaticMarkup(
      React.createElement(GenerativeSurface, {
        source: { kind: 'phytory-ui', code, isStreaming: false },
        locale: 'zh',
        fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
      }),
    );
  };

  const html3 = renderKpiCount(3);
  assert.match(html3, /<div class="wb-gen-kpi-items" data-kpi-count="3">/);
  assert.equal((html3.match(/class="wb-gen-metric-card /g) ?? []).length, 3);
  assert.match(renderKpiCount(2), /<div class="wb-gen-kpi-items" data-kpi-count="2">/);
  assert.match(renderKpiCount(4), /<div class="wb-gen-kpi-items" data-kpi-count="4">/);

  const rawCss = readFileSync(resolve(import.meta.dirname, '../styles/workbench.css'), 'utf8');
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

  assert.match(
    css,
    /\.wb-gen-kpi-strip\s*\{[^}]*inline-size:\s*100%;[^}]*container-type:\s*inline-size;[^}]*container-name:\s*wb-gen-kpi;[^}]*\}/s,
    '.wb-gen-kpi-strip must define an inline-size container with definite 100% inline-size',
  );
  assert.match(
    css,
    /\.wb-gen-kpi-items\[data-kpi-count="3"\]\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);[^}]*\}/s,
    '3-item KpiStrip must default to 3 equal columns in standard/wide containers',
  );

  const cq359Idx = css.indexOf('@container wb-gen-kpi (max-width: 359px)');
  const cq219Idx = css.indexOf('@container wb-gen-kpi (max-width: 219px)');
  assert.ok(cq359Idx >= 0, 'expected @container wb-gen-kpi (max-width: 359px) narrow drawer rule');
  assert.ok(cq219Idx > cq359Idx, 'expected @container wb-gen-kpi (max-width: 219px) to follow (max-width: 359px)');

  const cq359Block = css.slice(cq359Idx, cq219Idx);
  assert.match(
    cq359Block,
    /\.wb-gen-kpi-items\[data-kpi-count="3"\]\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);[^}]*\}/s,
    'narrow drawer/card 3-item KpiStrip must switch to 2 columns',
  );
  assert.match(
    cq359Block,
    /\.wb-gen-kpi-items\[data-kpi-count="3"\]\s*>\s*:last-child\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;[^}]*\}/s,
    'narrow drawer/card 3-item KpiStrip must span the 3rd card across both columns to eliminate row-2 orphan space',
  );

  const cq219Block = css.slice(cq219Idx, cq219Idx + 320);
  assert.match(
    cq219Block,
    /\.wb-gen-kpi-items\[data-kpi-count="3"\]\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);[^}]*\}/s,
    'ultra-narrow 3-item KpiStrip must stack cleanly into 1 column',
  );
  assert.match(
    cq219Block,
    /\.wb-gen-kpi-items\[data-kpi-count="3"\]\s*>\s*:last-child\s*\{[^}]*grid-column:\s*auto;[^}]*\}/s,
    'ultra-narrow 3-item KpiStrip must reset grid-column to auto',
  );
});

test('ADR-0037 T2 (#277): Route A DataTable (stable sort, search/range filter, row-click cite), Slider, SearchInput, Switch, and RankedList search render accessibly and fail closed on invalid args', async () => {
  const {
    clampSliderValue,
    nextDataTableSortState,
    transformDataTableRows,
  } = await import('./generative-surface/index.ts');

  const code = [
    '$minAuc = 0.70',
    '$query = "TP"',
    '$onlyCore = true',
    'slider = Slider("AUC 下限", $minAuc, 0, 1, 0.05, "AUC")',
    'search = SearchInput("检索标志物", $query, "按基因名筛选…")',
    'sw = Switch("仅看核心基因", $onlyCore, "只保留多队列一致验证标志物")',
    'tbl = DataTable(["基因", "AUC", "队列"], [',
    '  { "基因": "TP63", "AUC": 0.72, "队列": "core" },',
    '  { "基因": "TP53", "AUC": 0.94, "队列": "core" },',
    '  { "基因": "TP73", "AUC": 0.61, "队列": "core" },',
    '  { "基因": "BRCA1", "AUC": 0.91, "队列": "core" },',
    '  { "基因": "TP53BP1", "AUC": 0.88, "队列": "ext" }',
    '], "差异标志物", $onlyCore ? "core" : "all", "队列", { sortable: ["基因", "AUC"], defaultSort: { column: "AUC", direction: "desc" }, searchQuery: $query, minColumn: "AUC", minValue: $minAuc, entityKey: "gene", entityValueColumn: "基因" })',
    'ranked = RankedList([',
    '  { id: "r1", label: "TP53", score: 0.94, subtitle: "抑癌核心", tag: "core", entityKey: "gene", entityValue: "TP53" },',
    '  { id: "r2", label: "BRCA1", score: 0.91, subtitle: "DNA 修复", tag: "core", entityKey: "gene", entityValue: "BRCA1" }',
    '], 10, null, $query)',
    'root = Stack([slider, search, sw, tbl, ranked])',
  ].join('\n');

  // 1. Interactive (non-readOnly) render: accessible controls, sortable <th> button + aria-sort, filtered rows sorted desc, citable rows
  const html = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code, isStreaming: false },
      locale: 'zh',
      readOnly: false,
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  assert.match(html, /data-generative-surface="ready"/);
  assert.match(html, /data-gen-block="Slider"/);
  assert.match(html, /type="range"[^>]*min="0"[^>]*max="1"[^>]*step="0\.05"[^>]*value="0\.7"/);
  assert.match(html, /data-gen-slider-value="\$minAuc"[^>]*>0\.7 AUC<\/output>/);
  assert.match(html, /data-gen-block="SearchInput"/);
  assert.match(html, /type="search"[^>]*value="TP"/);
  assert.match(html, /data-gen-search-clear="\$query"/);
  assert.match(html, /data-gen-block="Switch"/);
  assert.match(html, /type="checkbox"[^>]*role="switch"[^>]*checked=""/);
  assert.match(html, /只保留多队列一致验证标志物/);

  // DataTable sortable markup (modern-web-guidance: aria-sort ONLY on sorted <th>, button inside <th>, non-sortable column plain <th>, role="status" sr-only region)
  assert.match(html, /<th scope="col" aria-sort="descending" data-gen-sortable-col="AUC"><button type="button" class="wb-gen-sort-btn" aria-description="可点击排序" data-gen-sort-col="AUC">/);
  assert.match(html, /<th scope="col" data-gen-sortable-col="基因"><button type="button"/);
  assert.match(html, /<th scope="col">队列<\/th>/, 'non-sortable column must stay plain <th> without button');
  assert.doesNotMatch(html, /aria-sort="none"/, 'never emit aria-sort="none" on unsorted headers');
  assert.match(html, /role="status" data-gen-table-sort-status=""/);
  assert.doesNotMatch(html, /<table[^>]*aria-live=/, 'never put aria-live on <table>');

  // Filtering composition: TP73 (0.61 < 0.70), BRCA1 (query "TP"), TP53BP1 (queue "ext") all filtered out; TP53 (0.94) sorts before TP63 (0.72)
  assert.ok(html.includes('TP53'));
  assert.ok(html.includes('TP63'));
  assert.doesNotMatch(html, /TP73|BRCA1|TP53BP1/);
  assert.ok(html.indexOf('TP53') < html.indexOf('TP63'), 'defaultSort desc must place TP53 (0.94) before TP63 (0.72)');

  // Row-click entity citation active when !readOnly
  assert.match(html, /data-gen-cite-row="gene:TP53"/);
  assert.match(html, /data-gen-cite-entity="gene:TP53"/);

  // Read-only mode suppresses row-click citation affordances while keeping table readable
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code, isStreaming: false },
      locale: 'zh',
      readOnly: true,
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );
  assert.doesNotMatch(readOnlyHtml, /data-gen-cite-row=/);
  assert.doesNotMatch(readOnlyHtml, /data-gen-cite-entity=/);

  // 2. Pure sort/filter/entity-extraction seam: stable numeric & string sort, tie preservation, missing values last, toggle cycle
  const s1 = nextDataTableSortState(null, 'score');
  assert.deepEqual(s1, { column: 'score', direction: 'asc' });
  const s2 = nextDataTableSortState(s1, 'score');
  assert.deepEqual(s2, { column: 'score', direction: 'desc' });
  const s3 = nextDataTableSortState(s2, 'score');
  assert.deepEqual(s3, { column: 'score', direction: 'asc' });
  const sSwitch = nextDataTableSortState(s2, 'name');
  assert.deepEqual(sSwitch, { column: 'name', direction: 'asc' });

  const tieRows = [
    { id: 'A-10', score: 0.5, tag: 'first-tie' },
    { id: 'A-2', score: null, tag: 'missing' },
    { id: 'A-1', score: 0.5, tag: 'second-tie' },
    { id: 'A-3', score: 0.9, tag: 'top' },
  ];
  const ascNum = transformDataTableRows({
    columns: ['id', 'score', 'tag'],
    rows: tieRows,
    sortState: { column: 'score', direction: 'asc' },
    options: { entityKey: 'sample', entityValueColumn: 'id', entityLabelColumn: 'tag' },
    locale: 'en',
  });
  assert.deepEqual(ascNum.map((r) => r.cells[2]), ['first-tie', 'second-tie', 'top', 'missing']);
  assert.deepEqual(ascNum[0]?.entity, { key: 'sample', value: 'A-10', label: 'first-tie' });

  const descNum = transformDataTableRows({
    columns: ['id', 'score', 'tag'],
    rows: tieRows,
    sortState: { column: 'score', direction: 'desc' },
    locale: 'en',
  });
  assert.deepEqual(descNum.map((r) => r.cells[2]), ['top', 'first-tie', 'second-tie', 'missing']);

  const ascStr = transformDataTableRows({
    columns: ['id', 'score', 'tag'],
    rows: tieRows,
    sortState: { column: 'id', direction: 'asc' },
    locale: 'en',
  });
  assert.deepEqual(ascStr.map((r) => r.cells[0]), ['A-1', 'A-2', 'A-3', 'A-10']);

  // 3. Slider clamping + fail-closed invalid bounds degradation
  assert.equal(clampSliderValue(-5, 0, 100), 0);
  assert.equal(clampSliderValue(250, 0, 100), 100);
  assert.equal(clampSliderValue(Number.NaN, 10, 20), 10);

  const clampedHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: {
        kind: 'phytory-ui',
        code: '$v = 999\ns = Slider("上限", $v, 0, 100, 10)\nroot = Stack([s])',
        isStreaming: false,
      },
      locale: 'zh',
      fallback: () => React.createElement('div', { 'data-fallback': '' }, 'fail'),
    }),
  );
  assert.match(clampedHtml, /data-generative-surface="ready"/);
  assert.match(clampedHtml, /value="100"/);

  const badRangeHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: {
        kind: 'phytory-ui',
        code: '$v = 5\ns = Slider("非法范围", $v, 10, 5, 1)\nroot = Stack([s])',
        isStreaming: false,
      },
      locale: 'zh',
      fallback: (errs) => React.createElement('div', { 'data-bad-slider-fallback': '' }, errs.join(';')),
    }),
  );
  assert.match(badRangeHtml, /data-bad-slider-fallback=""/);
});

test('ADR-0037 T2 (#275): ThoughtNodeCard 408px renders compact generative summary preview (title, KPIs, filter state, CTA), plain text clamps deterministically, and Drawer enables @CiteEntity + 3 header upgrade actions', async () => {
  const { ReactFlowProvider } = await import('@xyflow/react');
  const { ThoughtNodeCard } = await import('../canvas/nodes/ThoughtNodeCard.tsx');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');
  const { SafeMarkdownView } = await import('../canvas/materials/SafeMarkdownView.tsx');
  const { decodeGraph } = await import('./model.ts');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { stageWorkspaceKey, useSessionStageStore } = await import('./session-stage-store.ts');
  const {
    canDispatchGenerativeSurfaceIntent,
    dispatchGenerativeSurfaceIntent,
    resolveGenerativeSurfaceHostBinding,
  } = await import('./generative-surface-host.ts');

  const explorationMarkdown = [
    '已完成亚组敏感性核查，摘要如下：',
    '',
    '```phytory-ui viewId=subgroup-sensitivity title="亚组敏感性分析"',
    '$grp = "全部"',
    'f1 = FilterSelect("亚组", $grp, ["全部", "高危队列", "低危队列"])',
    'k1 = KpiStrip([{ label: "样本量", value: 128, unit: "例" }, { label: "效应量", value: "+14%", tone: "ok" }])',
    'a1 = ActionButton("引用样本 S-101", @CiteEntity("sample", "S-101", "样本 S-101"))',
    'root = Stack([f1, k1, a1])',
    '```',
  ].join('\n');

  const longPlainMarkdown = Array.from(
    { length: 8 },
    (_, i) => `第 ${i + 1} 段：在对照组与干预组的敏感性检验中，各分层模型保持一致方向且残差分布符合正态假设。`,
  ).join('\n\n');

  const decoded = decodeGraph({
    nodes: [
      {
        id: 'thought-gen-preview',
        position: { x: 80, y: 100 },
        data: {
          stepKind: 'thought',
          question: '分析各亚组敏感性指标',
          response: explorationMarkdown,
          summary: '亚组效应一致',
          dshSessionId: 'sess-t2-canvas',
          dshTurnState: 'completed',
        },
      },
      {
        id: 'thought-plain-long',
        position: { x: 540, y: 100 },
        data: {
          stepKind: 'thought',
          question: '解释残差检验结果',
          response: longPlainMarkdown,
          summary: '残差符合正态假设',
          dshTurnState: 'completed',
        },
      },
      {
        id: 'composed-cite-target',
        position: { x: 1000, y: 100 },
        data: {
          stepKind: 'thought',
          question: '组合探索视图',
          response: '',
          canvasResearchView: {
            version: 1,
            viewId: 'cv-1',
            declarations: [],
          },
        },
      },
    ],
    edges: [],
  })!;

  const genNode = decoded.nodes[0];
  const plainNode = decoded.nodes[1];
  const composedNode = decoded.nodes[2];

  try {
    useSessionStageStore.getState().reset();
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      source: 'project',
      projectId: 'proj-t2-275',
      phytoryWorkspaceId: 'ws-t2-275',
      locale: 'zh',
      route: 'canvas',
      nodes: [genNode, plainNode, composedNode],
      edges: [],
    });

    // 1. 408px ThoughtNodeCard renders compact summary preview instead of blind-box grey chip
    const genCardHtml = renderToStaticMarkup(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(ThoughtNodeCard, { id: genNode.id, data: genNode.data, selected: false }),
      ),
    );
    assert.match(genCardHtml, /data-thought-phytory-ui-chip="thought-gen-preview"/);
    assert.match(genCardHtml, /data-gen-thought-preview=""/);
    assert.match(genCardHtml, /data-gen-preview-title=""[^>]*>亚组敏感性分析</);
    assert.match(genCardHtml, /data-gen-preview-kpis=""/);
    assert.match(genCardHtml, /样本量/);
    assert.match(genCardHtml, /128/);
    assert.match(genCardHtml, /效应量/);
    assert.match(genCardHtml, /\+14%/);
    assert.match(genCardHtml, /data-gen-preview-state=""/);
    assert.match(genCardHtml, /亚组/);
    assert.match(genCardHtml, /全部/);
    assert.match(genCardHtml, /data-gen-preview-cta=""/);
    assert.doesNotMatch(genCardHtml, /生成式探索块 · 在详情中交互查看/);
    assert.doesNotMatch(genCardHtml, /data-generative-surface=/);
    assert.doesNotMatch(genCardHtml, /root = Stack/);

    // 2. Long plain-text ThoughtNodeCard renders deterministic height-clamped preview without card-view toggle bar
    const plainCardHtml = renderToStaticMarkup(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(ThoughtNodeCard, { id: plainNode.id, data: plainNode.data, selected: false }),
      ),
    );
    assert.match(plainCardHtml, /data-thought-response-layout="compact-clamped"/);
    assert.match(plainCardHtml, /data-card-view-open-full="thought-plain-long"/);
    assert.doesNotMatch(plainCardHtml, /data-card-view-bar=|data-card-view-mode-btn=/);

    // 3. CanvasRightDrawer enables @CiteEntity (not disabled) and renders 3 upgrade actions in exploration block header
    let fullscreenTriggered = false;
    const drawerHtml = renderToStaticMarkup(
      React.createElement(CanvasRightDrawer, {
        node: genNode,
        onOpenFullscreen: () => { fullscreenTriggered = true; },
        onClose: () => {},
      }),
    );
    assert.match(
      drawerHtml,
      /<button type="button" class="wb-gen-action-btn wb-gen-action-btn--neutral nodrag nopan" data-gen-block="ActionButton">引用样本 S-101<\/button>/,
      '@CiteEntity ActionButton must be enabled inside CanvasRightDrawer',
    );
    assert.match(drawerHtml, /data-gen-drawer-fullscreen="1"/);
    assert.match(drawerHtml, /data-gen-send-exploration-stage="1"/);
    assert.match(drawerHtml, /发送到探索舞台/);
    assert.match(drawerHtml, /data-gen-detach-composed="1"/);
    assert.match(drawerHtml, /拆为组合视图/);

    // 4. @CiteEntity host capability + dispatch works for BOTH canvas-node and canvas-composed
    const canvasNodeTarget = {
      kind: 'canvas-node' as const,
      nodeId: genNode.id,
      node: genNode,
      workspaceId: 'ws-t2-275',
      containerSurface: 'drawer' as const,
      locale: 'zh' as const,
      canMutate: true,
      onOpenFullscreen: () => { fullscreenTriggered = true; },
    };
    const canvasComposedTarget = {
      kind: 'canvas-composed' as const,
      nodeId: composedNode.id,
      workspaceId: 'ws-t2-275',
      containerSurface: 'canvas-card' as const,
      locale: 'zh' as const,
      canMutate: true,
    };
    const citeIntent = {
      type: 'cite_entity' as const,
      entity: { key: 'sample', value: 'S-101', label: '样本 S-101' },
    };

    assert.equal(canDispatchGenerativeSurfaceIntent(citeIntent, canvasNodeTarget), true);
    assert.equal(canDispatchGenerativeSurfaceIntent(citeIntent, canvasComposedTarget), true);

    const nodeCiteRes = dispatchGenerativeSurfaceIntent(citeIntent, canvasNodeTarget);
    assert.equal(nodeCiteRes.status, 'spawned');
    if (nodeCiteRes.status === 'spawned') {
      const child = useWorkbench.getState().nodes.find((n) => n.id === nodeCiteRes.draftId);
      assert.ok(child, 'canvas-node @CiteEntity must spawn an editable follow-up branch draft');
      const draftText = child.data.questionDraft?.branchDraftText ?? '';
      assert.equal(draftText, '', 'canvas-node @CiteEntity must keep draft textarea empty without leaking slug text');
      assert.doesNotMatch(draftText, /sample=S-101/);
      assert.deepEqual(child.data.questionDraft?.citedEntities, [
        { key: 'sample', value: 'S-101', label: '样本 S-101', sourceNodeId: genNode.id },
      ]);
      assert.equal(child.data.dshTurnState ?? 'idle', 'idle');
      // Preserves selection on source node so right drawer stays anchored while focusing draft input
      assert.equal(useWorkbench.getState().focusRequest?.id, nodeCiteRes.draftId);
      assert.equal(useWorkbench.getState().focusRequest?.draftInput, true);
      assert.equal(useWorkbench.getState().focusRequest?.preserveSelection, true);
    }

    const composedCiteRes = dispatchGenerativeSurfaceIntent(citeIntent, canvasComposedTarget);
    assert.equal(composedCiteRes.status, 'spawned');
    if (composedCiteRes.status === 'spawned') {
      const child = useWorkbench.getState().nodes.find((n) => n.id === composedCiteRes.draftId);
      assert.ok(child, 'canvas-composed @CiteEntity must spawn an editable follow-up draft');
      const draftText = child.data.questionDraft?.branchDraftText ?? '';
      assert.equal(draftText, '', 'canvas-composed @CiteEntity must keep draft textarea empty');
      assert.deepEqual(child.data.questionDraft?.citedEntities, [
        { key: 'sample', value: 'S-101', label: '样本 S-101', sourceNodeId: composedNode.id },
      ]);
      assert.ok(
        useWorkbench.getState().edges.some((e) => e.source === composedNode.id && e.target === composedCiteRes.draftId),
        'canvas-composed @CiteEntity must link provenance edge to spawned draft',
      );
    }

    // 5. Header upgrade actions: Fullscreen, Send to Exploration Stage, Detach to Composed View Node
    const binding = resolveGenerativeSurfaceHostBinding(canvasNodeTarget);
    assert.ok(binding.onOpenFullscreenFence);
    binding.onOpenFullscreenFence?.();
    assert.equal(fullscreenTriggered, true);

    const fencePayload = {
      code: '$grp = "全部"\nk1 = KpiStrip([{ label: "样本量", value: 128 }])\nroot = Stack([k1])',
      blockIndex: 1,
      viewId: 'subgroup-sensitivity',
      title: '亚组敏感性分析',
    };

    assert.ok(binding.onDetachUiFenceToComposedNode);
    binding.onDetachUiFenceToComposedNode?.(fencePayload);
    const detachedNode = useWorkbench.getState().nodes.find((n) => n.data.canvasResearchView !== undefined && n.id !== composedNode.id);
    assert.ok(detachedNode, 'Detach to Composed View Node must create a Composed View Node on canvas');
    assert.ok(
      useWorkbench.getState().edges.some((e) => e.source === genNode.id && e.target === detachedNode.id),
      'Detached Composed View Node must keep provenance edge from source Thought Node',
    );

    assert.ok(binding.onSendUiFenceToExplorationStage);
    binding.onSendUiFenceToExplorationStage?.(fencePayload);
    const stageSlice = useSessionStageStore.getState().byWorkspace[stageWorkspaceKey('ws-t2-275')];
    assert.ok(stageSlice, 'Send to Exploration Stage must populate workspace stage slice');
    assert.equal(stageSlice.focusedReportId, 'subgroup-sensitivity');
    assert.equal(useWorkbench.getState().route, 'session');
    assert.ok(
      useWorkbench.getState().toasts.some((t) => t.text.includes('探索舞台')),
      'Send to Exploration Stage toast must use 探索舞台 wording',
    );

    // 6. SafeMarkdownView compact-chip mode also renders extracted preview summary
    const compactMdHtml = renderToStaticMarkup(
      React.createElement(SafeMarkdownView, {
        text: explorationMarkdown,
        generativeUi: { mode: 'compact-chip' },
      }),
    );
    assert.match(compactMdHtml, /data-gen-thought-preview=""/);
    assert.match(compactMdHtml, /亚组敏感性分析/);
    assert.match(compactMdHtml, /128/);
  } finally {
    useSessionStageStore.getState().reset();
    resetWorkbenchStore();
  }
});

test('ADR-0037 #275 x #277 x #278 regression: CanvasRightDrawer exposes unified 引用到对话 and matching Canvas Drawer actions/labels on both phytory-ui and phytory-artifact blocks', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');
  const { decodeGraph } = await import('./model.ts');
  const { resolveGenerativeSurfaceHostBinding } = await import('./generative-surface-host.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');

  const mixedResponse = [
    '已生成探索块与微应用：',
    '',
    '```phytory-ui viewId=subgroup-sens title="亚组敏感性分析"',
    'm1 = Metric("样本量", 128, "例")',
    'root = Stack([m1])',
    '```',
    '',
    '```phytory-artifact',
    JSON.stringify({
      artifactId: 'vortex-sim',
      viewId: 'view-vortex-sim',
      title: '二维涡旋流场',
      entry: 'index.html',
    }),
    '```',
  ].join('\n');

  const decoded = decodeGraph({
    nodes: [
      {
        id: 'thought-mixed-drawer',
        position: { x: 0, y: 0 },
        data: {
          stepKind: 'thought',
          summary: '混合生成式节点',
          question: '生成亚组分析与流场仿真',
          response: mixedResponse,
          dshSessionId: 'sess-drawer-mixed',
          dshTurnState: 'completed',
        },
      },
    ],
    edges: [],
  })!;
  const thoughtNode = decoded.nodes[0];

  const renderLive = (el: React.ReactElement): string => {
    const wbInit = useWorkbench.getInitialState();
    const prevWbInit = { ...wbInit };
    Object.assign(wbInit, useWorkbench.getState());
    try {
      return renderToStaticMarkup(el);
    } finally {
      Object.assign(wbInit, prevWbInit);
    }
  };

  resetWorkbenchStore();
  useSessionStageStore.getState().reset();

  try {
    useWorkbench.setState({
      ready: true,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      source: 'project',
      projectId: 'proj-drawer-mixed',
      phytoryWorkspaceId: 'ws-drawer-mixed',
      locale: 'zh',
      route: 'canvas',
      nodes: [thoughtNode],
      edges: [],
    });

    const drawerZhHtml = renderLive(
      React.createElement(CanvasRightDrawer, {
        node: thoughtNode,
        onOpenFullscreen: () => {},
        onClose: () => {},
      }),
    );

    // 1. phytory-ui block in CanvasRightDrawer exposes all 4 Canvas Drawer actions with unified copy
    assert.match(drawerZhHtml, /data-gen-drawer-cite="1"[^>]*>引用到对话<\/button>/);
    assert.match(drawerZhHtml, /data-gen-drawer-fullscreen="1"[^>]*>全屏<\/button>/);
    assert.match(drawerZhHtml, /data-gen-send-exploration-stage="1"[^>]*>发送到探索舞台<\/button>/);
    assert.match(drawerZhHtml, /data-gen-detach-composed="1"[^>]*>拆为组合视图节点<\/button>/);

    // 2. phytory-artifact block in CanvasRightDrawer exposes matching Canvas Drawer actions and NEVER reuses Exploration Stage labels
    assert.match(drawerZhHtml, /data-artifact-cite-chat="vortex-sim"[^>]*>引用到对话<\/button>/);
    assert.match(drawerZhHtml, /data-artifact-drawer-fullscreen="vortex-sim"[^>]*>全屏<\/button>/);
    assert.match(drawerZhHtml, /data-artifact-send-exploration-stage="vortex-sim"[^>]*>发送到探索舞台<\/button>/);
    assert.match(drawerZhHtml, /data-artifact-detach-composed="vortex-sim"[^>]*>拆为组合视图节点<\/button>/);
    assert.doesNotMatch(drawerZhHtml, /data-artifact-pin-stage="vortex-sim"/, 'Canvas Drawer artifact must NOT reuse Exploration Stage Pin action');
    assert.doesNotMatch(drawerZhHtml, /置顶到探索舞台/, 'Canvas Drawer artifact must NOT reuse 置顶到探索舞台 copy');
    assert.doesNotMatch(drawerZhHtml, /data-artifact-send-canvas="vortex-sim"/, 'Canvas Drawer artifact must NOT reuse Exploration Stage Send to Canvas action');
    assert.doesNotMatch(drawerZhHtml, />发送到画布</, 'Canvas Drawer artifact must NOT reuse 发送到画布 copy');

    // 3. English locale labels match cleanly across both block kinds
    useWorkbench.setState({ locale: 'en' });
    const drawerEnHtml = renderLive(
      React.createElement(CanvasRightDrawer, {
        node: thoughtNode,
        onOpenFullscreen: () => {},
        onClose: () => {},
      }),
    );
    assert.match(drawerEnHtml, /data-gen-drawer-cite="1"[^>]*>Cite in chat<\/button>/);
    assert.match(drawerEnHtml, /data-gen-drawer-fullscreen="1"[^>]*>Fullscreen<\/button>/);
    assert.match(drawerEnHtml, /data-gen-send-exploration-stage="1"[^>]*>Send to Exploration Stage<\/button>/);
    assert.match(drawerEnHtml, /data-gen-detach-composed="1"[^>]*>Detach to Composed View Node<\/button>/);
    assert.match(drawerEnHtml, /data-artifact-cite-chat="vortex-sim"[^>]*>Cite in chat<\/button>/);
    assert.match(drawerEnHtml, /data-artifact-drawer-fullscreen="vortex-sim"[^>]*>Fullscreen<\/button>/);
    assert.match(drawerEnHtml, /data-artifact-send-exploration-stage="vortex-sim"[^>]*>Send to Exploration Stage<\/button>/);
    assert.match(drawerEnHtml, /data-artifact-detach-composed="vortex-sim"[^>]*>Detach to Composed View Node<\/button>/);

    // 4. Invoking Canvas Drawer "引用到对话" spawns editable Canvas follow-up citation drafts referencing the block/view
    useWorkbench.setState({ locale: 'zh' });
    const binding = resolveGenerativeSurfaceHostBinding({
      kind: 'canvas-node',
      nodeId: thoughtNode.id,
      node: thoughtNode,
      workspaceId: 'ws-drawer-mixed',
      containerSurface: 'drawer',
      locale: 'zh',
      canMutate: true,
      onOpenFullscreen: () => {},
    });
    assert.ok(binding.onCiteUiFence, 'canvas-node host binding must expose onCiteUiFence');
    assert.ok(binding.onCiteArtifactFence, 'canvas-node host binding must expose onCiteArtifactFence');

    const beforeCount = useWorkbench.getState().nodes.length;
    useWorkbench.setState({ selectedId: thoughtNode.id, selectedIds: [thoughtNode.id] });
    binding.onCiteUiFence?.({
      code: 'm1 = Metric("样本量", 128, "例")\nroot = Stack([m1])',
      blockIndex: 1,
      viewId: 'subgroup-sens',
      title: '亚组敏感性分析',
    });
    assert.equal(useWorkbench.getState().nodes.length, beforeCount + 1);
    const uiCitationDraft = useWorkbench.getState().nodes.at(-1);
    assert.ok(uiCitationDraft);
    assert.equal(uiCitationDraft.data.questionDraft?.branchDraftText, '');
    assert.doesNotMatch(uiCitationDraft.data.question ?? '', /view=|subgroup-sens/);
    assert.deepEqual(uiCitationDraft.data.questionDraft?.citedEntities, [
      { key: 'view', value: 'subgroup-sens', label: '亚组敏感性分析', viewId: 'subgroup-sens', sourceNodeId: thoughtNode.id },
    ]);
    assert.equal(useWorkbench.getState().selectedId, thoughtNode.id, 'Citing from drawer must not hijack selectedId from source node');
    assert.equal(useWorkbench.getState().focusRequest?.id, uiCitationDraft.id);
    assert.equal(useWorkbench.getState().focusRequest?.preserveSelection, true);
    assert.equal(uiCitationDraft.data.dshTurnState ?? 'idle', 'idle');

    // Second citation from the SAME source node reuses the existing unsent branch draft and appends (no duplicate card!)
    binding.onCiteArtifactFence?.({
      descriptor: {
        schemaVersion: 'generative-artifact/1',
        artifactId: 'vortex-sim',
        viewId: 'view-vortex-sim',
        title: '二维涡旋流场',
        entry: 'index.html',
      },
      blockIndex: 2,
    });
    assert.equal(useWorkbench.getState().nodes.length, beforeCount + 1, 'Subsequent citation from same source node must reuse existing unsent branch draft');
    const reusedDraft = useWorkbench.getState().nodes.find((n) => n.id === uiCitationDraft.id);
    assert.ok(reusedDraft);
    assert.equal(reusedDraft.data.questionDraft?.branchDraftText, '');
    assert.deepEqual(reusedDraft.data.questionDraft?.citedEntities, [
      { key: 'view', value: 'subgroup-sens', label: '亚组敏感性分析', viewId: 'subgroup-sens', sourceNodeId: thoughtNode.id },
      { key: 'view', value: 'view-vortex-sim', label: '二维涡旋流场', viewId: 'view-vortex-sim', sourceNodeId: thoughtNode.id },
    ]);

    // Repeating the same viewId deduplicates while still focusing the draft input
    const nonceBeforeDup = useWorkbench.getState().focusRequest?.nonce ?? 0;
    binding.onCiteUiFence?.({
      code: 'm1 = Metric("样本量", 128, "例")\nroot = Stack([m1])',
      blockIndex: 1,
      viewId: 'subgroup-sens',
      title: '亚组敏感性分析',
    });
    const afterDup = useWorkbench.getState().nodes.find((n) => n.id === uiCitationDraft.id);
    assert.equal(afterDup?.data.questionDraft?.citedEntities?.length, 2, 'Duplicate key+value citation must be deduplicated');
    assert.ok((useWorkbench.getState().focusRequest?.nonce ?? 0) > nonceBeforeDup, 'Deduplicated citation must still focus draft input');
    assert.equal(afterDup?.data.dshTurnState ?? 'idle', 'idle');
  } finally {
    useSessionStageStore.getState().reset();
    resetWorkbenchStore();
  }
});

test('ADR-0037 #275 x #277 regression: 408px Canvas preview summary extracts Slider, SearchInput, and Switch active states', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ReactFlowProvider } = await import('@xyflow/react');
  const { ThoughtNodeCard } = await import('../canvas/nodes/ThoughtNodeCard.tsx');
  const { extractPhytoryUiPreviewSummary } = await import('./generative-surface/preview-summary.ts');
  const { decodeGraph } = await import('./model.ts');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');

  const controlsCode = [
    '$alpha = 0.05',
    '$query = "TP53"',
    '$onlySig = true',
    's1 = Slider("显著性阈值", $alpha, 0, 0.2, 0.01, "p")',
    'q1 = SearchInput("基因检索", $query, "输入基因名")',
    'sw1 = Switch("仅看显著项", $onlySig, "隐藏非显著结果")',
    'm1 = Metric("命中基因", 14, "个")',
    'root = Stack([s1, q1, sw1, m1])',
  ].join('\n');

  const zhSummary = extractPhytoryUiPreviewSummary(
    controlsCode,
    { viewId: 'gene-filter', title: '基因显著性筛选' },
    0,
    'zh',
  );
  assert.deepEqual(zhSummary.stateItems, [
    { label: '显著性阈值', value: '0.05 p' },
    { label: '基因检索', value: 'TP53' },
    { label: '仅看显著项', value: '开' },
  ]);

  const enCode = [
    '$cutoff = 2.5',
    '$search = ""',
    '$norm = false',
    's1 = Slider("Fold Cutoff", $cutoff, 0, 10, 0.5)',
    'q1 = SearchInput("Gene Search", $search, "Search...")',
    'sw1 = Switch("Normalized", $norm)',
    'root = Stack([s1, q1, sw1])',
  ].join('\n');
  const enSummary = extractPhytoryUiPreviewSummary(
    enCode,
    { viewId: 'gene-filter-en', title: 'Gene Filter' },
    0,
    'en',
  );
  assert.deepEqual(enSummary.stateItems, [
    { label: 'Fold Cutoff', value: '2.5' },
    { label: 'Normalized', value: 'Off' },
  ]);

  // Empty SearchInput alone falls back gracefully to a secondary state pill instead of dropping out
  const searchOnlySummary = extractPhytoryUiPreviewSummary(
    '$search = ""\nq1 = SearchInput("基因检索", $search)\nroot = Stack([q1])',
    { title: '快速检索' },
    0,
    'zh',
  );
  assert.deepEqual(searchOnlySummary.stateItems, [
    { label: '基因检索', value: '全部' },
  ]);

  // 408px ThoughtNodeCard renders the extracted Slider / SearchInput / Switch state pills visibly
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'thought-controls-preview',
        position: { x: 0, y: 0 },
        data: {
          stepKind: 'thought',
          question: '筛选显著基因',
          response: `\`\`\`phytory-ui viewId=gene-filter title="基因显著性筛选"\n${controlsCode}\n\`\`\``,
          dshTurnState: 'completed',
        },
      },
    ],
    edges: [],
  })!;

  resetWorkbenchStore();
  try {
    useWorkbench.setState({
      ready: true,
      locale: 'zh',
      nodes: decoded.nodes,
      edges: [],
    });
    const cardHtml = renderToStaticMarkup(
      React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(ThoughtNodeCard, {
          id: decoded.nodes[0].id,
          data: decoded.nodes[0].data,
          selected: false,
        }),
      ),
    );
    assert.match(cardHtml, /data-gen-preview-state=""/);
    assert.match(cardHtml, /显著性阈值/);
    assert.match(cardHtml, /0\.05 p/);
    assert.match(cardHtml, /基因检索/);
    assert.match(cardHtml, /TP53/);
    assert.match(cardHtml, /仅看显著项/);
  } finally {
    resetWorkbenchStore();
  }
});

test('DataTable options.filterColumn/filterValue treats boolean false Switch state as unfiltered and true as filtered', async () => {
  const { transformDataTableRows } = await import('./generative-surface/index.ts');
  const columns = ['基因(mRNA)', 'p值', '显著'];
  const rows = [
    { '基因(mRNA)': 'TP53', 'p值': 0.0012, '显著': true },
    { '基因(mRNA)': 'KRAS', 'p值': 0.082, '显著': false },
  ];

  // Switch OFF (boolean false): show all rows rather than filtering to only false rows
  const allRows = transformDataTableRows({
    columns,
    rows,
    options: { filterColumn: '显著', filterValue: false },
  });
  assert.equal(allRows.length, 2);

  // Switch ON (boolean true): filter to matching true rows
  const sigOnlyRows = transformDataTableRows({
    columns,
    rows,
    options: { filterColumn: '显著', filterValue: true },
  });
  assert.equal(sigOnlyRows.length, 1);
  assert.equal(sigOnlyRows[0].cells[0], 'TP53');
});

test('Issue #284 (F5): SearchInput stacks label-above-input aligned with sibling controls, Grid(columns=3) uses container queries without 2+1 orphan voids, and ReportStageBlocksSurface suppresses duplicate generative_layout card titles', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const {
    ReportStageCard,
    ReportStageBlocksSurface,
    shouldRenderStageBlockTitle,
  } = await import('../session/ReportStageCard.tsx');
  const { ReportFocusedView } = await import('../session/ReportFocusedView.tsx');
  const { buildComposedReportArtifactCard } = await import('../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { useSessionStageStore } = await import('./session-stage-store.ts');

  // 1. SearchInput + sibling Slider / Switch / FilterSelect markup & Grid(columns=3) container wrapper
  const controlsCode = [
    '$cutoff = 0.05',
    '$query = "TP53"',
    '$sigOnly = true',
    '$cohort = "全部"',
    'sl = Slider("p 值阈值", $cutoff, 0.001, 0.2, 0.005)',
    'sq = SearchInput("基因检索", $query, "按基因名筛选…")',
    'sw = Switch("仅看显著项", $sigOnly, "过滤 p < 阈值")',
    'sel = FilterSelect("队列", $cohort, ["全部", "高危", "低危"])',
    'g3 = Grid([sl, sq, sw], 3)',
    'root = Stack([g3, sel])',
  ].join('\n');

  const controlsHtml = renderToStaticMarkup(
    React.createElement(GenerativeSurface, {
      source: { kind: 'phytory-ui', code: controlsCode, isStreaming: false },
      locale: 'zh',
      fallback: (errs) => React.createElement('div', { 'data-fallback': '' }, errs.join(';')),
    }),
  );

  assert.match(
    controlsHtml,
    /<div class="wb-gen-grid-wrap" data-gen-block="Grid"><div class="wb-gen-grid wb-gen-grid--cols-3" data-grid-count="3">/,
    'Grid(columns=3) must render inside .wb-gen-grid-wrap containment wrapper with data-grid-count',
  );
  assert.match(
    controlsHtml,
    /<div class="wb-gen-control wb-gen-search-control nodrag nopan" data-gen-block="SearchInput"><label for="[^"]+" class="wb-gen-control-label">基因检索<\/label><div class="wb-gen-search-field"><input[^>]*type="search"[^>]*autoCorrect="off"[^>]*autoCapitalize="none"[^>]*spellCheck="false"/i,
    'SearchInput must render label before .wb-gen-search-field with search-safe input attributes',
  );
  assert.match(
    controlsHtml,
    /<div class="wb-gen-control wb-gen-select-control nodrag nopan" data-gen-block="FilterSelect">/,
    'FilterSelect must opt into .wb-gen-select-control for label-above-input control row alignment',
  );

  // 2. CSS regression assertions for SearchInput alignment and 3-column Grid container queries
  const rawCss = readFileSync(resolve(import.meta.dirname, '../styles/workbench.css'), 'utf8');
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

  assert.match(
    css,
    /\.wb-gen-search-control,\s*\.wb-gen-select-control\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*stretch;[^}]*justify-content:\s*flex-start;[^}]*flex-wrap:\s*nowrap;[^}]*gap:\s*4px;[^}]*min-inline-size:\s*0;[^}]*\}/s,
    '.wb-gen-search-control and .wb-gen-select-control must stack label above input with consistent 4px gap',
  );
  assert.match(
    css,
    /\.wb-gen-search-field\s*\{[^}]*display:\s*flex;[^}]*inline-size:\s*100%;[^}]*\}/s,
    '.wb-gen-search-field must stretch to full track inline-size',
  );
  const searchFieldRule = css.match(/\.wb-gen-search-field\s*\{[^}]*\}/s)?.[0] ?? '';
  assert.doesNotMatch(
    searchFieldRule,
    /flex:\s*1\s+1\s+160px/,
    '.wb-gen-search-field must not set a vertical flex-basis inside column-flex .wb-gen-search-control',
  );
  assert.match(
    css,
    /\.wb-gen-switch-control\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*stretch;[^}]*justify-content:\s*flex-start;[^}]*\}/s,
    '.wb-gen-switch-control must top-align inside control grid rows alongside Slider and SearchInput',
  );
  assert.match(
    css,
    /\.wb-gen-stack--row:has\(>\s*\.wb-gen-control\)\s*\{[^}]*align-items:\s*flex-start;[^}]*\}/s,
    'horizontal control rows must align sibling controls from their top label edge',
  );

  assert.match(
    css,
    /\.wb-gen-grid-wrap\s*\{[^}]*inline-size:\s*100%;[^}]*container-type:\s*inline-size;[^}]*container-name:\s*wb-gen-grid;[^}]*\}/s,
    '.wb-gen-grid-wrap must establish a named inline-size container with definite 100% inline-size',
  );
  assert.match(
    css,
    /\.wb-gen-grid--cols-3\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);[^}]*\}/s,
    '.wb-gen-grid--cols-3 must stay 3-up in wide containers',
  );

  const gridCq469Idx = css.indexOf('@container wb-gen-grid (max-width: 469px)');
  const gridCq309Idx = css.indexOf('@container wb-gen-grid (max-width: 309px)');
  assert.ok(gridCq469Idx >= 0, 'expected @container wb-gen-grid (max-width: 469px) rule');
  assert.ok(gridCq309Idx > gridCq469Idx, 'expected @container wb-gen-grid (max-width: 309px) to follow (max-width: 469px)');

  const gridCq469Block = css.slice(gridCq469Idx, gridCq309Idx);
  assert.match(
    gridCq469Block,
    /\.wb-gen-grid--cols-3\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);[^}]*\}/s,
    'narrow .wb-gen-grid--cols-3 must step down to 2 equal columns',
  );
  assert.match(
    gridCq469Block,
    /\.wb-gen-grid--cols-3\s*>\s*:last-child:nth-child\(odd\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;[^}]*\}/s,
    'narrow .wb-gen-grid--cols-3 must span an odd trailing child across both columns to prevent a 2+1 orphan void',
  );

  const gridCq309Block = css.slice(gridCq309Idx, gridCq309Idx + 320);
  assert.match(
    gridCq309Block,
    /\.wb-gen-grid--cols-3\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);[^}]*\}/s,
    'ultra-narrow .wb-gen-grid--cols-3 must stack cleanly into 1 column',
  );
  assert.match(
    gridCq309Block,
    /\.wb-gen-grid--cols-3\s*>\s*:last-child:nth-child\(odd\)\s*\{[^}]*grid-column:\s*auto;[^}]*\}/s,
    'ultra-narrow .wb-gen-grid--cols-3 must reset grid-column to auto',
  );

  // 3. Duplicate title suppression in Overview, Focused View, and Presentation Mode
  assert.equal(shouldRenderStageBlockTitle({ kind: 'chart', title: '图表' }, '其他标题'), false);
  assert.equal(shouldRenderStageBlockTitle({ kind: 'generative_layout', title: '亚组敏感度探索' }, '亚组敏感度探索'), false);
  assert.equal(shouldRenderStageBlockTitle({ kind: 'generative_layout', title: '  亚组敏感度探索  ' }, '亚组敏感度探索'), false);
  assert.equal(shouldRenderStageBlockTitle({ kind: 'generative_layout', title: '亚组交互筛查' }, '综合研究面板'), true);
  assert.equal(shouldRenderStageBlockTitle({ kind: 'generative_layout', title: '独立块标题' }, null), true);

  resetWorkbenchStore();
  useSessionStageStore.getState().reset();
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-284',
    phytoryWorkspaceId: 'ws-284',
    sessionModeWorkspaceId: 'ws-284',
  });

  const duplicateTitle = '亚组敏感度探索';
  const duplicateCard = buildComposedReportArtifactCard(
    {
      id: 'card-284-dup',
      title: duplicateTitle,
      blocks: [
        {
          id: 'gen-1',
          kind: 'generative_layout',
          title: `  ${duplicateTitle}  `,
          payload: { code: controlsCode },
        },
      ],
    },
    { sessionId: 'sess-284' },
  );
  assert.ok(duplicateCard);

  const multiBlockCard = buildComposedReportArtifactCard(
    {
      id: 'card-284-multi',
      title: '综合研究面板',
      blocks: [
        { id: 'sum-1', kind: 'summary', title: '结论摘要', markdown: '多块卡片保留各自小节标题' },
        { id: 'gen-1', kind: 'generative_layout', title: '亚组交互筛查', payload: { code: controlsCode } },
        { id: 'gen-2', kind: 'generative_layout', title: '参数灵敏度', payload: { code: 'm1 = Metric("样本", 42)\nroot = Stack([m1])' } },
      ],
    },
    { sessionId: 'sess-284' },
  );
  assert.ok(multiBlockCard);

  const countOccurrences = (haystack: string, needle: string): number =>
    haystack.split(needle).length - 1;

  try {
    // 3a. Overview card (normal + presentationMode) renders T once in <h2>, zero duplicate <h3>
    for (const presentationMode of [false, true]) {
      const overviewHtml = await renderWithLiveStores(
        React.createElement(ReportStageCard, {
          card: duplicateCard,
          pinned: false,
          cited: false,
          workspaceId: 'ws-284',
          presentationMode,
          locale: 'zh',
          onFocus: () => {},
          onCite: () => {},
          onTogglePin: () => {},
          onRefresh: () => {},
          onSendToCanvas: () => {},
        }),
      );
      assert.equal(
        countOccurrences(overviewHtml, `>${duplicateTitle}<`),
        1,
        `Overview card (presentationMode=${presentationMode}) must render title T exactly once`,
      );
      assert.match(overviewHtml, new RegExp(`<h2 class="wb-report-stage-card-title">${duplicateTitle}</h2>`));
      assert.doesNotMatch(overviewHtml, /<h3 class="wb-report-block-title">/);
    }

    // 3b. Focused View (normal + presentationMode) renders T once in <h2>, zero duplicate <h3>
    for (const presentationMode of [false, true]) {
      const focusedHtml = await renderWithLiveStores(
        React.createElement(ReportFocusedView, {
          card: duplicateCard,
          pinned: false,
          cited: false,
          activeFilters: {},
          sharedFilters: {},
          selectedRows: [],
          workspaceId: 'ws-284',
          presentationMode,
          locale: 'zh',
          onBack: () => {},
          onTogglePin: () => {},
          onCite: () => {},
          onSendToCanvas: () => {},
          onRefresh: () => {},
          onToggleRow: () => {},
          onClearRows: () => {},
        }),
      );
      assert.equal(
        countOccurrences(focusedHtml, `>${duplicateTitle}<`),
        1,
        `Focused view (presentationMode=${presentationMode}) must render title T exactly once`,
      );
      assert.match(focusedHtml, new RegExp(`<h2 class="wb-report-focused-title">${duplicateTitle}</h2>`));
      assert.doesNotMatch(focusedHtml, /<h3 class="wb-report-block-title">/);
    }

    // 3c. Multi-block card with distinct sub-block titles preserves all distinct <h3> headings in Overview, Focused, and Presentation Mode
    const multiOverviewHtml = await renderWithLiveStores(
      React.createElement(ReportStageCard, {
        card: multiBlockCard,
        pinned: false,
        cited: false,
        workspaceId: 'ws-284',
        locale: 'zh',
        onFocus: () => {},
        onCite: () => {},
        onTogglePin: () => {},
        onRefresh: () => {},
        onSendToCanvas: () => {},
      }),
    );
    assert.match(multiOverviewHtml, /<h2 class="wb-report-stage-card-title">综合研究面板<\/h2>/);
    assert.match(multiOverviewHtml, /<h3 class="wb-report-block-title">结论摘要<\/h3>/);
    assert.match(multiOverviewHtml, /<h3 class="wb-report-block-title">亚组交互筛查<\/h3>/);
    assert.match(multiOverviewHtml, /<h3 class="wb-report-block-title">参数灵敏度<\/h3>/);

    const multiPresentationHtml = await renderWithLiveStores(
      React.createElement(ReportFocusedView, {
        card: multiBlockCard,
        pinned: false,
        cited: false,
        activeFilters: {},
        sharedFilters: {},
        selectedRows: [],
        workspaceId: 'ws-284',
        presentationMode: true,
        locale: 'zh',
        onBack: () => {},
        onTogglePin: () => {},
        onCite: () => {},
        onSendToCanvas: () => {},
        onRefresh: () => {},
        onToggleRow: () => {},
        onClearRows: () => {},
      }),
    );
    assert.match(multiPresentationHtml, /<h2 class="wb-report-focused-title">综合研究面板<\/h2>/);
    assert.match(multiPresentationHtml, /<h3 class="wb-report-block-title">结论摘要<\/h3>/);
    assert.match(multiPresentationHtml, /<h3 class="wb-report-block-title">亚组交互筛查<\/h3>/);
    assert.match(multiPresentationHtml, /<h3 class="wb-report-block-title">参数灵敏度<\/h3>/);

    // 3d. Direct ReportStageBlocksSurface honors cardTitle suppression when provided and keeps heading when omitted
    const suppressedDirectHtml = await renderWithLiveStores(
      React.createElement(ReportStageBlocksSurface, {
        cardId: duplicateCard.id,
        cardTitle: duplicateTitle,
        blocks: duplicateCard.blocks ?? [],
        workspaceId: 'ws-284',
        locale: 'zh',
      }),
    );
    assert.doesNotMatch(suppressedDirectHtml, /<h3 class="wb-report-block-title">/);

    const standaloneDirectHtml = await renderWithLiveStores(
      React.createElement(ReportStageBlocksSurface, {
        cardId: duplicateCard.id,
        blocks: duplicateCard.blocks ?? [],
        workspaceId: 'ws-284',
        locale: 'zh',
      }),
    );
    assert.match(standaloneDirectHtml, /<h3 class="wb-report-block-title">\s*亚组敏感度探索\s*<\/h3>/);
  } finally {
    resetWorkbenchStore();
    useSessionStageStore.getState().reset();
  }
});
