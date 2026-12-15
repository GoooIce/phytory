import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateCanvasReplayContext,
  type CanvasReplayContext,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { savedCanvasView } from './canvas-composed-view.ts';
import {
  computeCanvasSafeRect,
  computeDrawerRevealPan,
  computeFitAllViewport,
  computeFocusNodeViewport,
} from './canvas-viewport-inset.ts';
import { decodeGraph, encodeGraph, type WorkbenchNode } from './model.ts';
import { resolveNodeActionCapabilities } from './node-action-policy.ts';
import {
  buildReportHandoffDedupeKey,
  continueNodeInSessionMode,
  replayNodeViewInSessionMode,
  resolveNodeReplayContext,
  sendReportCardToCanvas,
  sendSessionTurnToCanvas,
} from './session-canvas-handoff.ts';
import { createSessionStageStore, useSessionStageStore } from './session-stage-store.ts';
import type { SessionTurn } from './session-turns.ts';
import {
  createHttpWorkspaceReportsTransport,
  type WorkspaceReportQueryRequest,
} from './workspace-reports-client.ts';
import { useWorkbench } from '../store.ts';

function resetStores(): void {
  useSessionStageStore.getState().reset();
  useWorkbench.setState({
    route: 'canvas',
    source: 'project',
    projectId: 'proj-replay-1',
    projectName: '视角回放测试画布',
    phytoryWorkspaceId: 'ws-canvas-default',
    sessionModeWorkspaceId: 'ws-cohort-alpha',
    sessionModeSessionId: 'sess-alpha-1',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    nodes: [],
    edges: [],
    selectedId: null,
    selectedIds: [],
    viewport: { x: 120, y: -48, zoom: 1.1 },
    revision: 0,
    dirty: false,
  });
}

function sampleLinkedReportCard(overrides: Partial<ReportStageCard> = {}): ReportStageCard {
  return {
    id: 'cohort-trajectory-summary',
    kind: 'preset',
    title: '队列分期与指标汇总',
    subtitle: '排除语义缺失码后的只读索引汇总',
    badge: '预设报表',
    source: 'workspace_local',
    span: 'wide',
    stageViewId: 'cohort-overview',
    analysisIndexId: 'cohort-idx',
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
    excludeSemanticMissing: true,
    focusedEntity: { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' },
    status: 'ready',
    pinned: false,
    stale: false,
    fingerprint: 'file-fp-v1',
    filters: [
      {
        key: 'visit_window',
        label: '访视窗口',
        type: 'select',
        required: false,
        options: [
          { value: 'baseline', label: '基线' },
          { value: 'followup', label: '随访' },
        ],
      },
    ],
    activeFilters: { visit_window: 'baseline' },
    blocks: [
      {
        id: 'kpi-top',
        kind: 'kpi_strip',
        title: '核心口径指标',
        payload: {
          items: [
            { id: 'n', label: '有效受试者', value: 1248, unit: '例' },
            { id: 'median_score', label: '中位评分', value: 27.4 },
          ],
          excludesSemanticMissing: true,
        },
      },
      {
        id: 'ranked-vars',
        kind: 'ranked_candidates',
        title: '候选特征排序',
        payload: {
          entityKey: 'feature_id',
          items: [
            { id: 'F-01', label: '特征 A', score: 0.91, badge: '正向' },
            { id: 'F-02', label: '特征 B', score: 0.78, badge: '负向' },
          ],
        },
      },
      {
        id: 'dict-preview',
        kind: 'variable_dictionary',
        title: '关联变量字典',
        payload: {
          id: 'cohort-dict',
          title: '队列变量字典',
          defaultMissingCodes: [{ code: -4, label: '未采集' }, { code: 99, label: '未知' }],
          variables: [
            { name: 'AGE_BAND', label: '年龄分层', group: '人口学', dataType: 'categorical' },
          ],
        },
      },
    ],
    provenance: {
      sourcePath: '.phytory/analysis-index/cohort.duckdb',
      presetPath: '.phytory/reports/cohort-trajectory-summary.json',
    },
    ...overrides,
  };
}

test('Slice 1: sendReportCardToCanvas captures validated CanvasReplayContext, round-trips through encodeGraph/decodeGraph, and stays immutable when Session Mode changes', () => {
  resetStores();
  const stage = useSessionStageStore.getState();
  stage.seedStageState('ws-cohort-alpha', {
    loadedOnce: true,
    activeStageViewId: 'cohort-overview',
    sharedFilters: { site: 'SITE-01', age_band: ['60-69', '70-79'] },
    focusedEntity: { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042 · 基线队列' },
    excludeSemanticMissing: true,
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
  });

  const card = sampleLinkedReportCard();
  const res = sendReportCardToCanvas(card, {
    workspaceId: 'ws-cohort-alpha',
    sessionId: null,
    activeFilters: { visit_window: 'baseline' },
  });

  assert.equal(res.ok, true);
  assert.equal(res.deduplicated, false);
  assert.equal(res.kind, 'composed-view');
  assert.ok(res.nodeId);

  const created = useWorkbench.getState().nodes.find((n) => n.id === res.nodeId);
  assert.ok(created, 'Composed View Node must be added to canvas');
  const view = savedCanvasView(created.data.canvasResearchView);
  assert.ok(view, 'SavedCanvasView must validate');
  assert.equal(view.mode, 'static');
  assert.ok(view.handoffProvenance?.replayContext, 'handoffProvenance.replayContext must be populated');

  const validated = validateCanvasReplayContext(view.handoffProvenance.replayContext);
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.equal(validated.context.version, 1);
    assert.equal(validated.context.workspaceId, 'ws-cohort-alpha');
    assert.equal(validated.context.stageViewId, 'cohort-overview');
    assert.equal(validated.context.reportId, 'cohort-trajectory-summary');
    assert.equal(validated.context.analysisIndexFingerprint, 'idx-fp-v1-a1b2c3d4');
    assert.equal(validated.context.excludeSemanticMissing, true);
    assert.deepEqual(validated.context.sharedFilters, { site: 'SITE-01', age_band: ['60-69', '70-79'] });
    assert.deepEqual(validated.context.cardFilters, { visit_window: 'baseline' });
    assert.deepEqual(validated.context.focusedEntity, {
      key: 'subject_id',
      value: 'SUBJ-0042',
      label: 'SUBJ-0042 · 基线队列',
    });
    assert.ok(validated.context.capturedAt);
  }

  // Round-trip through encodeGraph -> decodeGraph without losing replayContext or controlled blocks
  const initialDecoded = decodeGraph({ nodes: [created], edges: [] });
  assert.ok(initialDecoded);
  const encoded = encodeGraph({ nodes: [created], edges: [] }, initialDecoded);
  const reloaded = decodeGraph(encoded);
  assert.ok(reloaded && reloaded.nodes.length === 1);
  const reloadedNode = reloaded.nodes[0];
  const reloadedReplay = resolveNodeReplayContext(reloadedNode);
  assert.ok(reloadedReplay, 'replayContext must survive encodeGraph -> decodeGraph');
  assert.equal(reloadedReplay.workspaceId, 'ws-cohort-alpha');
  assert.equal(reloadedReplay.stageViewId, 'cohort-overview');
  assert.equal(reloadedReplay.analysisIndexFingerprint, 'idx-fp-v1-a1b2c3d4');
  assert.deepEqual(reloadedReplay.sharedFilters, { site: 'SITE-01', age_band: ['60-69', '70-79'] });

  // ADR-0012 immutability: changing Session Mode shared filters, semantic missing toggle,
  // focused entity, or Analysis Index fingerprint MUST NOT mutate the frozen canvas node!
  const snapshotBeforeMutation = JSON.stringify(created.data.canvasResearchView);
  stage.seedStageState('ws-cohort-alpha', {
    sharedFilters: { site: 'SITE-99' },
    excludeSemanticMissing: false,
    focusedEntity: { key: 'subject_id', value: 'SUBJ-9999' },
    analysisIndexFingerprint: 'idx-fp-v2-e5f6g7h8',
  });
  const afterStageMutation = useWorkbench.getState().nodes.find((n) => n.id === res.nodeId);
  assert.equal(
    JSON.stringify(afterStageMutation?.data.canvasResearchView),
    snapshotBeforeMutation,
    'Frozen Composed View snapshot must remain strictly immutable when Session Mode state changes',
  );

  // Sending again under the NEW shared filters / index fingerprint creates a second distinct snapshot node
  const secondRes = sendReportCardToCanvas(
    sampleLinkedReportCard({ analysisIndexFingerprint: 'idx-fp-v2-e5f6g7h8', excludeSemanticMissing: false }),
    {
      workspaceId: 'ws-cohort-alpha',
      sessionId: null,
      activeFilters: { visit_window: 'baseline' },
    },
  );
  assert.equal(secondRes.ok, true);
  assert.equal(secondRes.deduplicated, false);
  assert.notEqual(secondRes.nodeId, res.nodeId);

  // Dedupe key stays backward-compatible when no ADR-0020 dimensions are set
  const legacyKey = buildReportHandoffDedupeKey(
    { id: 'r1', fingerprint: 'fp1', activeFilters: { a: 1 } },
    { workspaceId: 'ws-1' },
  );
  assert.equal(legacyKey, JSON.stringify(['ws-1', 'r1', 'fp1', '{"a":1}']));

  resetStores();
});

test('Slice 1: sendSessionTurnToCanvas persists validated replayContext on Thought Node across encodeGraph/decodeGraph and rejects unsafe payloads fail-closed', () => {
  resetStores();
  const stage = useSessionStageStore.getState();
  stage.seedStageState('ws-cohort-alpha', {
    loadedOnce: true,
    activeStageViewId: 'cohort-overview',
    sharedFilters: { site: 'SITE-02' },
    excludeSemanticMissing: false,
    focusedEntity: { key: 'variable', value: 'AGE_BAND', label: 'AGE_BAND · 年龄分层' },
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
  });
  stage.seedCards('ws-cohort-alpha', [sampleLinkedReportCard()]);
  stage.focusReport('ws-cohort-alpha', 'cohort-trajectory-summary');
  void stage.setReportFilters('ws-cohort-alpha', 'cohort-trajectory-summary', { visit_window: 'followup' }, { refresh: false });

  const turn: SessionTurn = {
    index: 0,
    turn: 1,
    question: '为什么 SITE-02 在包含缺失码后中位数偏高？',
    response: '因为 99 哨兵码被计入了数值均值与分位数。',
    startSeq: 12,
    requestId: 'req-turn-1',
    userMessageId: 'msg-turn-1',
    at: '2026-12-06T03:00:00.000Z',
    tools: [],
    itemIds: [],
  };

  const res = sendSessionTurnToCanvas(turn, 'sess-alpha-1', {
    workspaceId: 'ws-cohort-alpha',
  });
  assert.equal(res.ok, true);
  assert.equal(res.kind, 'thought');
  assert.ok(res.nodeId);

  const created = useWorkbench.getState().nodes.find((n) => n.id === res.nodeId);
  assert.ok(created);
  assert.ok(created.data.replayContext, 'Thought Node must persist replayContext');
  assert.equal(created.data.replayContext.workspaceId, 'ws-cohort-alpha');
  assert.equal(created.data.replayContext.stageViewId, 'cohort-overview');
  assert.equal(created.data.replayContext.reportId, 'cohort-trajectory-summary');
  assert.equal(created.data.replayContext.analysisIndexFingerprint, 'idx-fp-v1-a1b2c3d4');
  assert.equal(created.data.replayContext.excludeSemanticMissing, false);
  assert.deepEqual(created.data.replayContext.sharedFilters, { site: 'SITE-02' });
  assert.deepEqual(created.data.replayContext.cardFilters, { visit_window: 'followup' });
  assert.deepEqual(created.data.replayContext.focusedEntity, {
    key: 'variable',
    value: 'AGE_BAND',
    label: 'AGE_BAND · 年龄分层',
  });
  assert.equal(created.data.replayContext.sourceSessionId, 'sess-alpha-1');

  // Round-trip Thought Node through decodeGraph -> encodeGraph -> decodeGraph
  const rawSeed = {
    nodes: [
      {
        id: created.id,
        position: { x: 40, y: 80 },
        data: {
          stepKind: 'thought',
          question: created.data.question,
          response: created.data.response,
          summary: created.data.summary,
          dshSessionId: 'sess-alpha-1',
          replayContext: created.data.replayContext,
        },
      },
    ],
    edges: [],
  };
  const decoded1 = decodeGraph(rawSeed);
  assert.ok(decoded1 && decoded1.nodes[0].data.replayContext);
  const encoded = encodeGraph({ nodes: decoded1.nodes, edges: decoded1.edges }, decoded1);
  const encodedNodeData = (encoded.nodes as Array<{ data: Record<string, unknown> }>)[0].data;
  assert.ok(encodedNodeData.replayContext, 'encodeGraph must preserve replayContext');
  const decoded2 = decodeGraph(encoded);
  assert.ok(decoded2);
  assert.deepEqual(decoded2.nodes[0].data.replayContext, created.data.replayContext);

  // Fail-closed: corrupt or HTML-injected replayContext is stripped on decodeGraph/encodeGraph
  const maliciousDecoded = decodeGraph({
    nodes: [
      {
        id: 'n-bad-replay',
        position: { x: 0, y: 0 },
        data: {
          stepKind: 'thought',
          question: '测试',
          replayContext: {
            version: 1,
            workspaceId: '<script>alert(1)</script>',
            capturedAt: '2026-12-06T03:00:00.000Z',
          },
        },
      },
    ],
    edges: [],
  });
  assert.ok(maliciousDecoded);
  assert.equal(maliciousDecoded.nodes[0].data.replayContext, undefined);

  // Legacy ADR-0016 Composed View Node without replayContext still resolves via resolveNodeReplayContext
  const legacyNode: WorkbenchNode = decodeGraph({
    nodes: [
      {
        id: 'legacy-cv-1',
        position: { x: 0, y: 0 },
        data: {
          stepKind: 'thought',
          question: '旧版组合视图',
          canvasResearchView: {
            version: 1,
            mode: 'static',
            projectId: 'proj-replay-1',
            ownerNodeId: 'session-stage:ws-legacy',
            viewId: 'report-legacy-1',
            declarations: [
              {
                nodeId: 'session-stage:ws-legacy',
                attemptId: 'att-1',
                sessionId: 'session-report-stage',
                requestId: 'session-stage:ws-legacy',
                userMessageId: 'report:legacy-1',
                turn: 1,
                turnSeq: 1,
                callId: 'call-1',
                callSeq: 1,
                resultSeq: 2,
                declaration: {
                  view_id: 'report-legacy-1',
                  layout: 'column',
                  components: [
                    { id: 's1', kind: 'summary', source: { type: 'inline' }, markdown: '旧快照' },
                  ],
                },
              },
            ],
            handoffProvenance: {
              kind: 'workspace-report-stage',
              reportId: 'legacy-report',
              reportKind: 'preset',
              reportSource: 'workspace_local',
              workspaceId: 'ws-legacy',
              dedupeKey: '["ws-legacy","legacy-report","",""]',
              activeFilters: { region: 'north' },
              sentAt: '2026-11-01T10:00:00.000Z',
            },
          },
        },
      },
    ],
    edges: [],
  })!.nodes[0];

  const legacyReplay: CanvasReplayContext | null = resolveNodeReplayContext(legacyNode);
  assert.ok(legacyReplay, 'Legacy ADR-0016 Composed View Node must synthesize a valid CanvasReplayContext');
  assert.equal(legacyReplay.workspaceId, 'ws-legacy');
  assert.equal(legacyReplay.reportId, 'legacy-report');
  assert.deepEqual(legacyReplay.cardFilters, { region: 'north' });

  resetStores();
});

test('Slice 2: node-action-policy exposes canReplayNodeViewInSessionMode independently from continueNodeInSessionMode without breaking ADR-0016 no-session guard', () => {
  resetStores();
  const stage = useSessionStageStore.getState();
  stage.seedStageState('ws-cohort-alpha', {
    loadedOnce: true,
    activeStageViewId: 'cohort-overview',
    sharedFilters: { site: 'SITE-01' },
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
  });

  // 1) Composed View Node WITHOUT sessionId
  const sent = sendReportCardToCanvas(sampleLinkedReportCard(), {
    workspaceId: 'ws-cohort-alpha',
    sessionId: null,
  });
  assert.equal(sent.ok, true);
  const cvNode = useWorkbench.getState().nodes.find((n) => n.id === sent.nodeId)!;

  const cvCaps = resolveNodeActionCapabilities(cvNode, {
    readOnly: false,
    projectId: 'proj-replay-1',
    workspaceId: 'ws-canvas-default',
  });
  assert.equal(cvCaps.canContinueInSessionMode, false, 'ADR-0016: Composed View without sessionId must not expose Continue-in-Session');
  assert.equal(cvCaps.canReplayNodeViewInSessionMode, true, 'ADR-0020: Composed View with replay provenance must expose View Replay even without sessionId');

  // Existing continueNodeInSessionMode still rejects with no-session
  const contRes = continueNodeInSessionMode(cvNode.id);
  assert.equal(contRes.ok, false);
  assert.equal(contRes.reason, 'no-session');
  assert.equal(useWorkbench.getState().route, 'canvas');

  // Guard states disable canReplayNodeViewInSessionMode
  assert.equal(
    resolveNodeActionCapabilities(cvNode, { readOnly: true, projectId: 'proj-replay-1' }).canReplayNodeViewInSessionMode,
    false,
  );
  assert.equal(
    resolveNodeActionCapabilities(cvNode, { readOnly: false, recordPresentation: true, projectId: 'proj-replay-1' }).canReplayNodeViewInSessionMode,
    false,
  );
  assert.equal(
    resolveNodeActionCapabilities(cvNode, { readOnly: false, switchingProject: true, projectId: 'proj-replay-1' }).canReplayNodeViewInSessionMode,
    false,
  );
  const archivedCv: WorkbenchNode = { ...cvNode, data: { ...cvNode.data, archived: true } };
  assert.equal(
    resolveNodeActionCapabilities(archivedCv, { readOnly: false, projectId: 'proj-replay-1' }).canReplayNodeViewInSessionMode,
    false,
  );

  // 2) Thought Node WITH vs WITHOUT replayContext
  const turnSent = sendSessionTurnToCanvas(
    {
      index: 0,
      turn: 1,
      question: '基线分层结论',
      response: '结果稳定。',
      startSeq: 5,
      requestId: 'req-p1',
      userMessageId: 'msg-p1',
      at: '2026-12-06T03:00:00.000Z',
      tools: [],
      itemIds: [],
    },
    'sess-alpha-1',
    { workspaceId: 'ws-cohort-alpha' },
  );
  assert.equal(turnSent.ok, true);
  const thoughtWithReplay = useWorkbench.getState().nodes.find((n) => n.id === turnSent.nodeId)!;
  assert.equal(
    resolveNodeActionCapabilities(thoughtWithReplay, { readOnly: false, projectId: 'proj-replay-1' }).canReplayNodeViewInSessionMode,
    true,
  );

  const plainThought = decodeGraph({
    nodes: [{ id: 'plain-t', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: '普通节点', response: '无回放' } }],
    edges: [],
  })!.nodes[0];
  assert.equal(
    resolveNodeActionCapabilities(plainThought, { readOnly: false, projectId: 'proj-replay-1' }).canReplayNodeViewInSessionMode,
    false,
  );

  resetStores();
});

test('Slice 2: replayNodeViewInSessionMode restores all 3 states (exact, index_changed, degraded), prefers replayContext.workspaceId, preserves canvas state, and resolves cold-start replay in one async transition', async () => {
  resetStores();

  const sharedFilterDefs = [
    {
      key: 'site',
      label: '中心',
      type: 'select' as const,
      required: false,
      options: [
        { value: 'SITE-01', label: '一号中心' },
        { value: 'SITE-02', label: '二号中心' },
      ],
    },
    {
      key: 'age_band',
      label: '年龄段',
      type: 'multiselect' as const,
      required: false,
      options: [
        { value: '60-69', label: '60-69 岁' },
        { value: '70-79', label: '70-79 岁' },
      ],
    },
  ];
  const stageViewDef = {
    id: 'cohort-overview',
    title: '队列总览',
    sharedFilters: sharedFilterDefs,
    readOnly: true as const,
  };

  const queryCalls: Array<{ reportId: string; body: WorkspaceReportQueryRequest }> = [];
  const stageStore = createSessionStageStore(
    createHttpWorkspaceReportsTransport({
      fetchImpl: async (input, init) => {
        const parsed = new URL(String(input), 'http://127.0.0.1:3080');
        if (parsed.pathname.endsWith('/list')) {
          const workspaceId = parsed.searchParams.get('workspaceId');
          const body = workspaceId === 'ws-unloaded'
            ? {
                ok: true,
                workspaceId: 'ws-unloaded',
                cards: [sampleLinkedReportCard({ analysisIndexFingerprint: 'idx-fp-v2-remote' })],
                presets: { workspaceLocalCount: 1 },
                stageViews: [stageViewDef],
                defaultStageViewId: 'cohort-overview',
                sharedFilters: sharedFilterDefs,
                excludeSemanticMissingDefault: true,
                analysisIndexFingerprint: 'idx-fp-v2-remote',
              }
            : {
                ok: true,
                workspaceId: 'ws-cohort-alpha',
                cards: [
                  sampleLinkedReportCard({
                    analysisIndexFingerprint: 'idx-fp-v2-e5f6g7h8',
                    subscribesTo: { sharedFilters: ['site', 'age_band'], focusEntity: true, respectsSemanticMissing: true },
                  }),
                ],
                presets: { workspaceLocalCount: 1 },
                stageViews: [stageViewDef],
                defaultStageViewId: 'cohort-overview',
                sharedFilters: sharedFilterDefs,
                excludeSemanticMissingDefault: true,
                analysisIndexFingerprint: 'idx-fp-v2-e5f6g7h8',
              };
          return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        const request = JSON.parse(String(init?.body ?? '{}')) as WorkspaceReportQueryRequest;
        queryCalls.push({ reportId: request.reportId, body: request });
        return new Response(
          JSON.stringify({
            ok: true,
            fingerprint: 'file-fp-v2',
            analysisIndexFingerprint: request.analysisIndexFingerprint ?? 'idx-fp-v2-e5f6g7h8',
            card: sampleLinkedReportCard({
              analysisIndexFingerprint: String(request.analysisIndexFingerprint ?? 'idx-fp-v2-e5f6g7h8'),
              activeFilters: (request.filters as Record<string, unknown>) ?? { visit_window: 'baseline' },
            }),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    }),
  );

  const stage = stageStore.getState();
  stage.seedStageState('ws-cohort-alpha', {
    loadedOnce: true,
    stageViews: [stageViewDef],
    activeStageViewId: 'cohort-overview',
    sharedFilterDefs,
    sharedFilters: { site: 'SITE-01', age_band: ['60-69'] },
    focusedEntity: { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' },
    excludeSemanticMissing: true,
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
  });
  stage.seedCards('ws-cohort-alpha', [
    sampleLinkedReportCard({
      subscribesTo: { sharedFilters: ['site', 'age_band'], focusEntity: true, respectsSemanticMissing: true },
    }),
  ]);

  const sent = sendReportCardToCanvas(
    sampleLinkedReportCard({
      subscribesTo: { sharedFilters: ['site', 'age_band'], focusEntity: true, respectsSemanticMissing: true },
    }),
    {
      workspaceId: 'ws-cohort-alpha',
      sessionId: null,
      activeFilters: { visit_window: 'baseline' },
      stageStore,
    },
  );
  assert.equal(sent.ok, true);
  const nodeId = sent.nodeId!;
  const frozenNodeBefore = JSON.stringify(useWorkbench.getState().nodes.find((n) => n.id === nodeId)?.data.canvasResearchView);

  // Set canvas selection & viewport on a DIFFERENT canvas bound workspace
  useWorkbench.setState({
    route: 'canvas',
    phytoryWorkspaceId: 'ws-canvas-default',
    selectedId: nodeId,
    selectedIds: [nodeId],
    viewport: { x: 240, y: -96, zoom: 0.92 },
  });

  // Drift Session Mode filters away before triggering State 1 exact replay
  stage.seedStageState('ws-cohort-alpha', {
    activeStageViewId: null,
    category: 'artifacts',
    sharedFilters: { site: 'SITE-02' },
    focusedEntity: null,
    excludeSemanticMissing: false,
  });

  // --- STATE 1: Exact fingerprint & valid view/card/filters ---
  const exactRes = await replayNodeViewInSessionMode(nodeId, { refresh: false, stageStore });
  assert.equal(exactRes.ok, true);
  assert.equal(exactRes.status, 'exact', `unexpected banner: ${JSON.stringify(exactRes.banner)}`);
  assert.equal(exactRes.banner, null);
  assert.equal(exactRes.workspaceId, 'ws-cohort-alpha', 'Must prefer replayContext.workspaceId over phytoryWorkspaceId');
  assert.equal(useWorkbench.getState().route, 'session');
  assert.equal(useWorkbench.getState().sessionModeWorkspaceId, 'ws-cohort-alpha');
  // Canvas state preserved untouched
  assert.equal(useWorkbench.getState().projectId, 'proj-replay-1');
  assert.equal(useWorkbench.getState().selectedId, nodeId);
  assert.deepEqual(useWorkbench.getState().selectedIds, [nodeId]);
  assert.deepEqual(useWorkbench.getState().viewport, { x: 240, y: -96, zoom: 0.92 });

  const sliceExact = stageStore.getState().getWorkspaceSlice('ws-cohort-alpha');
  assert.equal(sliceExact.activeStageViewId, 'cohort-overview');
  assert.deepEqual(sliceExact.sharedFilters, { site: 'SITE-01', age_band: ['60-69'] });
  assert.equal(sliceExact.excludeSemanticMissing, true);
  assert.deepEqual(sliceExact.focusedEntity, { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' });
  assert.equal(sliceExact.focusedReportId, 'cohort-trajectory-summary');
  assert.deepEqual(sliceExact.filtersByReportId['cohort-trajectory-summary'], { visit_window: 'baseline' });
  assert.equal(sliceExact.viewReplayBanner, null, 'Exact match must show zero warning banner');

  // --- STATE 2: Underlying Analysis Index fingerprint changed ---
  useWorkbench.getState().enterCanvasMode();
  queryCalls.length = 0;
  const idxChangedRes = await replayNodeViewInSessionMode(nodeId, { refresh: true, stageStore });
  assert.equal(idxChangedRes.ok, true);
  assert.equal(idxChangedRes.status, 'index_changed');
  assert.ok(idxChangedRes.banner);
  assert.equal(idxChangedRes.banner.status, 'index_changed');
  assert.equal(idxChangedRes.banner.snapshotIndexFingerprint, 'idx-fp-v1-a1b2c3d4');
  assert.equal(idxChangedRes.banner.currentIndexFingerprint, 'idx-fp-v2-e5f6g7h8');
  assert.equal(idxChangedRes.banner.sourceNodeId, nodeId);

  assert.ok(queryCalls.length >= 1, 'Index change must trigger read-only re-query against latest index');
  assert.equal(queryCalls[0].reportId, 'cohort-trajectory-summary');
  assert.equal(queryCalls[0].body.forceRefresh, true);
  assert.deepEqual(queryCalls[0].body.sharedFilters, { site: 'SITE-01', age_band: ['60-69'] });
  assert.equal(
    stageStore.getState().getWorkspaceSlice('ws-cohort-alpha').cards.find((c) => c.id === 'cohort-trajectory-summary')?.analysisIndexFingerprint,
    'idx-fp-v2-e5f6g7h8',
  );

  // Frozen canvas node must NEVER be mutated
  assert.equal(
    JSON.stringify(useWorkbench.getState().nodes.find((n) => n.id === nodeId)?.data.canvasResearchView),
    frozenNodeBefore,
    'View Replay with updated index must NEVER overwrite frozen Canvas snapshot',
  );

  // Dismissing the banner clears it cleanly
  stageStore.getState().dismissViewReplayBanner('ws-cohort-alpha');
  assert.equal(stageStore.getState().getWorkspaceSlice('ws-cohort-alpha').viewReplayBanner, null);

  // --- STATE 3: Degraded restore (removed stageView, removed preset card, removed shared filter key) ---
  useWorkbench.getState().enterCanvasMode();
  stage.seedStageState('ws-cohort-alpha', {
    loadedOnce: true,
    stageViews: [],
    activeStageViewId: null,
    sharedFilterDefs: [sharedFilterDefs[0]], // only 'site' survives; 'age_band' removed
    sharedFilters: {},
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
  });
  stageStore.setState((prev) => ({
    ...prev,
    byWorkspace: {
      ...prev.byWorkspace,
      'ws-cohort-alpha': {
        ...prev.byWorkspace['ws-cohort-alpha'],
        cards: [], // original 'cohort-trajectory-summary' removed
      },
    },
  }));

  const degradedRes = await replayNodeViewInSessionMode(nodeId, { refresh: false, stageStore });
  assert.equal(degradedRes.ok, true);
  assert.equal(degradedRes.status, 'degraded');
  assert.ok(degradedRes.banner);
  assert.equal(degradedRes.banner.status, 'degraded');
  assert.equal(degradedRes.banner.missingStageViewId, 'cohort-overview');
  assert.equal(degradedRes.banner.missingReportId, 'cohort-trajectory-summary');
  assert.deepEqual(degradedRes.banner.droppedSharedFilterKeys, ['age_band']);

  const sliceDegraded = stageStore.getState().getWorkspaceSlice('ws-cohort-alpha');
  assert.equal(sliceDegraded.activeStageViewId, null);
  assert.equal(sliceDegraded.category, 'overview');
  assert.equal(sliceDegraded.focusedReportId, null);
  assert.deepEqual(sliceDegraded.sharedFilters, { site: 'SITE-01' }, 'Compatible shared filter must still be restored best-effort');
  assert.deepEqual(sliceDegraded.focusedEntity, { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' });

  // --- Cold-start replay on unloaded workspace ensures metadata & evaluates in ONE async transition ---
  const unloadedNode = decodeGraph({
    nodes: [
      {
        id: 't-unloaded',
        position: { x: 0, y: 0 },
        data: {
          stepKind: 'thought',
          question: '远程工作区结论',
          response: '待回放',
          replayContext: {
            version: 1,
            workspaceId: 'ws-unloaded',
            stageViewId: 'cohort-overview',
            reportId: 'cohort-trajectory-summary',
            sharedFilters: { site: 'SITE-01' },
            excludeSemanticMissing: true,
            analysisIndexFingerprint: 'idx-fp-v1-old',
            capturedAt: '2026-12-06T03:00:00.000Z',
          },
        },
      },
    ],
    edges: [],
  })!.nodes[0];
  useWorkbench.setState((prev) => ({
    ...prev,
    route: 'canvas',
    nodes: [...prev.nodes, unloadedNode],
  }));

  const coldRes = await replayNodeViewInSessionMode('t-unloaded', { refresh: false, stageStore });
  assert.equal(coldRes.ok, true);
  assert.equal(coldRes.status, 'index_changed');
  assert.equal(useWorkbench.getState().sessionModeWorkspaceId, 'ws-unloaded');

  const loadedSlice = stageStore.getState().getWorkspaceSlice('ws-unloaded');
  assert.equal(loadedSlice.loadedOnce, true);
  assert.equal(loadedSlice.activeStageViewId, 'cohort-overview');
  assert.equal(loadedSlice.focusedReportId, 'cohort-trajectory-summary');
  assert.deepEqual(loadedSlice.sharedFilters, { site: 'SITE-01' });
  assert.ok(loadedSlice.viewReplayBanner);
  assert.equal(loadedSlice.viewReplayBanner.status, 'index_changed');
  assert.equal(loadedSlice.viewReplayBanner.snapshotIndexFingerprint, 'idx-fp-v1-old');
  assert.equal(loadedSlice.viewReplayBanner.currentIndexFingerprint, 'idx-fp-v2-remote');

  // --- Guards block replay cleanly without switching routes ---
  useWorkbench.setState({ route: 'canvas', readOnly: true });
  assert.equal((await replayNodeViewInSessionMode(nodeId, { stageStore })).reason, 'read-only');
  assert.equal(useWorkbench.getState().route, 'canvas');

  useWorkbench.setState({ route: 'canvas', readOnly: false, recordPresentation: true });
  assert.equal((await replayNodeViewInSessionMode(nodeId, { stageStore })).reason, 'presentation');
  assert.equal(useWorkbench.getState().route, 'canvas');

  useWorkbench.setState({ route: 'canvas', recordPresentation: false, switchingProject: true });
  assert.equal((await replayNodeViewInSessionMode(nodeId, { stageStore })).reason, 'switching-project');
  assert.equal(useWorkbench.getState().route, 'canvas');

  resetStores();
});

test('Slice 4: open-drawer safeRect, fitAll, focusOnNode, and drawer reveal pan compensate for right Inspector Drawer inset', () => {
  // 1) Closed drawer uses standard 24px right padding
  const safeClosed = computeCanvasSafeRect({
    wrapperRect: { left: 0, top: 0, width: 1440, height: 900 },
    bodyRect: { left: 0, width: 1440 },
    drawerRect: null,
    inspectorWidth: 0,
    tutorialActive: false,
    toastOpen: false,
  });
  assert.deepEqual(safeClosed, { left: 24, top: 24, right: 1416, bottom: 876 });

  // 2) Docked 380px drawer already shrunk wrapper: adds 16px breathing gutter next to drawer seam
  const safeDocked = computeCanvasSafeRect({
    wrapperRect: { left: 0, top: 0, width: 1060, height: 900 },
    bodyRect: { left: 0, width: 1440 },
    drawerRect: { left: 1060, width: 380 },
    inspectorWidth: 380,
    tutorialActive: false,
    toastOpen: false,
  });
  assert.equal(safeDocked.right, 1020);

  // 3) Pre-reflow timing: wrapper still measures full 1440px while inspectorWidth=380 is open
  const safePreReflow = computeCanvasSafeRect({
    wrapperRect: { left: 0, top: 0, width: 1440, height: 900 },
    bodyRect: { left: 0, width: 1440 },
    drawerRect: null,
    inspectorWidth: 380,
    tutorialActive: false,
    toastOpen: false,
  });
  assert.equal(safePreReflow.right, 1020, 'Pre-reflow open drawer must subtract inspectorWidth before layout settles');

  // 4) Overlapping / expanded 760px drawer
  const safeExpanded = computeCanvasSafeRect({
    wrapperRect: { left: 0, top: 0, width: 1440, height: 900 },
    bodyRect: { left: 0, width: 1440 },
    drawerRect: { left: 680, width: 760 },
    inspectorWidth: 760,
    tutorialActive: false,
    toastOpen: false,
  });
  assert.equal(safeExpanded.right, 640);

  // 5) fitAll frames Composed View + right-hand branching Thought Nodes strictly inside [safe.left, safe.right]
  const branchRects = [
    { x: 0, y: 100, width: 420, height: 320 },
    { x: 560, y: 40, width: 380, height: 220 },
    { x: 560, y: 310, width: 380, height: 220 },
  ];
  for (const safe of [safeDocked, safeExpanded]) {
    const vp = computeFitAllViewport(branchRects, safe, { minZoom: 0.15, maxZoom: 1 });
    for (const rect of branchRects) {
      const screenLeft = rect.x * vp.zoom + vp.x;
      const screenRight = (rect.x + rect.width) * vp.zoom + vp.x;
      assert.ok(screenLeft >= safe.left - 0.5, `left edge ${screenLeft} must stay >= ${safe.left}`);
      assert.ok(screenRight <= safe.right + 0.5, `right edge ${screenRight} must stay <= ${safe.right} (never tucked under drawer)`);
    }
  }

  // 6) focusOnNode frames focused branching node cleanly inside unobscured canvas area
  const focusedRect = { x: 760, y: 120, width: 380, height: 240 };
  const focusedVp = computeFocusNodeViewport(focusedRect, safeDocked, {
    currentZoom: 1,
    minZoom: 0.15,
    maxZoom: 2,
    exitOverviewZoom: 0.85,
    composed: false,
    isFrame: false,
  });
  const focusedScreenRight = (focusedRect.x + focusedRect.width) * focusedVp.zoom + focusedVp.x;
  const focusedScreenLeft = focusedRect.x * focusedVp.zoom + focusedVp.x;
  assert.ok(focusedScreenLeft >= safeDocked.left - 0.5);
  assert.ok(focusedScreenRight <= safeDocked.right + 0.5);

  // 7) Opening drawer when a right-side node would be clipped produces minimal leftward reveal pan
  const revealVp = computeDrawerRevealPan({ x: 0, y: -20, zoom: 1 }, focusedRect, safeDocked);
  assert.ok(revealVp, 'Clipped node behind open drawer must trigger minimal reveal pan');
  assert.equal(revealVp.x, -120);
  assert.equal(revealVp.y, -20);
  assert.equal(revealVp.zoom, 1);

  // Already-unobstructed left-side node produces null (zero camera jump)
  const noShift = computeDrawerRevealPan({ x: 0, y: -20, zoom: 1 }, { x: 80, y: 120, width: 380, height: 240 }, safeDocked);
  assert.equal(noShift, null);
});

test('Finding 8: probeWorkspaceStageIndex refreshes live fingerprint on cold/post-rebuild opens and post-load applyCanvasViewReplay detects offline rebuilds', async () => {
  const wsId = 'ws-live-probe';
  let currentServerFp = 'idx-fp-v1-a1b2c3d4';
  let includeStageView = true;
  let listCalls = 0;
  const queryCalls: Array<{ reportId: string; forceRefresh?: boolean }> = [];

  const sharedFilterDefs = [
    {
      key: 'site',
      label: '中心',
      type: 'select' as const,
      required: false,
      options: [{ value: 'SITE-01', label: 'SITE-01' }],
    },
  ];
  const stageViewDef = {
    id: 'cohort-overview',
    title: '队列总览',
    sharedFilters: sharedFilterDefs,
    readOnly: true as const,
  };

  const stageStore = createSessionStageStore(
    createHttpWorkspaceReportsTransport({
      fetchImpl: async (input, init) => {
        const parsed = new URL(String(input), 'http://127.0.0.1:3080');
        if (parsed.pathname.endsWith('/list')) {
          listCalls += 1;
          return new Response(
            JSON.stringify({
              ok: true,
              workspaceId: wsId,
              cards: [sampleLinkedReportCard({ analysisIndexFingerprint: currentServerFp })],
              presets: { workspaceLocalCount: 1 },
              stageViews: includeStageView ? [stageViewDef] : [],
              defaultStageViewId: includeStageView ? 'cohort-overview' : null,
              sharedFilters: sharedFilterDefs,
              excludeSemanticMissingDefault: true,
              analysisIndexFingerprint: currentServerFp,
              analysisIndexes: [
                {
                  id: 'cohort-idx',
                  indexPath: '.phytory/analysis-index/cohort.duckdb',
                  engine: 'duckdb',
                  indexFingerprint: currentServerFp,
                  diskFingerprint: null,
                  effectiveFingerprint: currentServerFp,
                  available: true,
                  stale: false,
                  staleReasons: [],
                  sourceChecks: [],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        const request = JSON.parse(String(init?.body ?? '{}')) as WorkspaceReportQueryRequest;
        queryCalls.push({ reportId: request.reportId, forceRefresh: request.forceRefresh });
        return new Response(
          JSON.stringify({
            ok: true,
            fingerprint: 'file-fp-live',
            analysisIndexFingerprint: currentServerFp,
            card: sampleLinkedReportCard({ analysisIndexFingerprint: currentServerFp }),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    }),
  );

  // 1. Cold Canvas open: workspace has NOT been loaded yet; probeWorkspaceStageIndex populates live fingerprint without setting loading
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).analysisIndexFingerprint, null);
  const coldProbe = await stageStore.getState().probeWorkspaceStageIndex(wsId);
  assert.equal(coldProbe.ok, true);
  assert.equal(listCalls, 1);
  const afterCold = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(afterCold.loading, false);
  assert.equal(afterCold.loadedOnce, true);
  assert.equal(afterCold.analysisIndexFingerprint, 'idx-fp-v1-a1b2c3d4');

  // Seed user state so we verify probe preserves user filters/focus while updating index fingerprint
  stageStore.getState().seedStageState(wsId, {
    sharedFilters: { site: 'SITE-01' },
    focusedEntity: { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' },
  });

  // 2. Post-rebuild offline index change (v1 -> v2) while slice.loadedOnce is ALREADY true with stale v1!
  currentServerFp = 'idx-fp-v2-rebuilt';
  const replayContext: CanvasReplayContext = {
    version: 1,
    workspaceId: wsId,
    stageViewId: 'cohort-overview',
    reportId: 'cohort-trajectory-summary',
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
    excludeSemanticMissing: true,
    sharedFilters: { site: 'SITE-01' },
    cardFilters: { visit_window: 'baseline' },
    focusedEntity: { key: 'subject_id', value: 'SUBJ-0042', label: 'SUBJ-0042' },
    capturedAt: '2026-12-06T03:00:00.000Z',
  };

  // Trigger applyCanvasViewReplay on already-loaded workspace (stale cache still holds v1)
  const replayRes = await stageStore.getState().applyCanvasViewReplay(wsId, replayContext, {
    sourceNodeId: 'node-snap-1',
    sourceNodeTitle: '基线冻结快照',
    refresh: true,
  });

  assert.equal(replayRes.status, 'index_changed');
  assert.equal(listCalls, 2, 'Post-load applyCanvasViewReplay must trigger a fresh forceRefresh /list check');
  const afterReplay = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(afterReplay.analysisIndexFingerprint, 'idx-fp-v2-rebuilt');
  assert.ok(afterReplay.viewReplayBanner, 'Offline index rebuild must display non-blocking comparison banner');
  assert.equal(afterReplay.viewReplayBanner.status, 'index_changed');
  assert.equal(afterReplay.viewReplayBanner.snapshotIndexFingerprint, 'idx-fp-v1-a1b2c3d4');
  assert.equal(afterReplay.viewReplayBanner.currentIndexFingerprint, 'idx-fp-v2-rebuilt');
  assert.ok(queryCalls.some((q) => q.reportId === 'cohort-trajectory-summary' && q.forceRefresh === true));

  // 3. Post-rebuild probe directly from CanvasRightDrawer updates fingerprint even after prior load (bypassing cache)
  currentServerFp = 'idx-fp-v3-drawer';
  const drawerProbe = await stageStore.getState().probeWorkspaceStageIndex(wsId);
  assert.equal(drawerProbe.ok, true);
  assert.equal(listCalls, 3);
  const afterDrawerProbe = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(afterDrawerProbe.analysisIndexFingerprint, 'idx-fp-v3-drawer');
  assert.deepEqual(afterDrawerProbe.sharedFilters, { site: 'SITE-01' });

  // 4. Offline stageView removal detected by post-load applyCanvasViewReplay -> degraded banner
  includeStageView = false;
  currentServerFp = 'idx-fp-v1-a1b2c3d4';
  stageStore.getState().seedStageState(wsId, {
    loadedOnce: true,
    analysisIndexFingerprint: 'idx-fp-v1-a1b2c3d4',
    stageViews: [stageViewDef],
  });
  const degradedReplay = await stageStore.getState().applyCanvasViewReplay(wsId, replayContext, {
    sourceNodeId: 'node-snap-2',
    refresh: true,
  });
  assert.equal(degradedReplay.status, 'degraded');
  const afterDegrade = stageStore.getState().getWorkspaceSlice(wsId);
  assert.ok(afterDegrade.viewReplayBanner);
  assert.equal(afterDegrade.viewReplayBanner.status, 'degraded');
  assert.equal(afterDegrade.viewReplayBanner.missingStageViewId, 'cohort-overview');
});
