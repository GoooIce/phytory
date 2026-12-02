import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodeGraph, type WorkbenchNode } from './model.ts';
import {
  computeNodePremiseDrift,
  computePremiseDriftMap,
  resolveLatestReplayReplacement,
} from './premise-drift.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

function buildThought(
  id: string,
  overrides: Partial<WorkbenchNode['data']> = {},
): WorkbenchNode {
  return decodeGraph({
    nodes: [
      {
        id,
        position: { x: 80, y: 80 },
        data: {
          kind: 'thought',
          question: `问题 ${id}`,
          response: `结论 ${id}`,
          dshTurnState: 'completed',
          ...overrides,
        },
      },
    ],
  })!.nodes[0];
}

function buildFile(
  id: string,
  overrides: Partial<WorkbenchNode['data']> = {},
): WorkbenchNode {
  return decodeGraph({
    nodes: [
      {
        id,
        position: { x: 40, y: 40 },
        data: {
          kind: 'file',
          question: `${id}.csv`,
          attachmentNames: [`${id}.csv`],
          sourceOrigin: 'workspace-ref',
          workspacePath: `data/${id}.csv`,
          workspacePathStatus: 'matched',
          ...overrides,
        },
      },
    ],
  })!.nodes[0];
}

test('computePremiseDriftMap detects all 5 upstream trigger conditions with accurate reasons and versions', () => {
  const fileUpdated = buildFile('file-updated', {
    question: 'assay.csv',
    fileVersion: 'sha-v2-live',
  });
  const fileStale = buildFile('file-stale', {
    question: 'cohort.xlsx',
    staleColumns: [{ sheet: 'Sheet1', missingColumns: ['dose_mg'], detectedAt: '2026-12-02T01:00:00Z' }],
  });
  const upOriginal = buildThought('up-orig', { question: '上游基线假说' });
  const upReplaySibling = buildThought('up-replay', {
    question: '上游对照重跑版本',
    replayOf: 'up-orig',
    modifiedAt: '2026-12-02T02:00:00Z',
  });
  const upArchived = buildThought('up-archived', {
    question: '已归档上游思路',
    archived: true,
  });
  const upRejected = buildThought('up-rejected', {
    question: '被否定的上游思路',
    rejectedExploration: { rejectedAt: '2026-12-02T03:00:00Z', reason: '对照组样本污染' },
  });

  const target = buildThought('target', {
    question: '汇总分析目标节点',
    turnProvenance: {
      version: 1,
      capturedAt: '2026-12-02T00:30:00Z',
      carryParentNodeId: 'up-orig',
      strategyKind: 'continue',
      nodes: [
        { nodeId: 'up-orig', passMode: 'session-carry', title: '上游基线假说' },
        { nodeId: 'file-updated', passMode: 'output-citation', title: 'assay.csv', fileVersion: 'sha-v1-frozen' },
        { nodeId: 'file-stale', passMode: 'output-citation', title: 'cohort.xlsx' },
        { nodeId: 'up-archived', passMode: 'output-citation', title: '已归档上游思路' },
        { nodeId: 'up-rejected', passMode: 'output-citation', title: '被否定的上游思路' },
      ],
      materials: [
        {
          kind: 'file-ref',
          nodeId: 'file-updated',
          name: 'assay.csv',
          mention: '@data/assay.csv',
          summary: '10 rows',
          resolvedPath: 'data/assay.csv',
          pathStatus: 'matched',
          isDirectory: false,
          selectedColumns: [],
          version: 'sha-v1-frozen',
        },
      ],
      inlineWorkspaceMentions: [],
    },
  });

  const graph = decodeGraph({
    nodes: [fileUpdated, fileStale, upOriginal, upReplaySibling, upArchived, upRejected, target],
    edges: [
      { id: 'e1', source: 'file-updated', target: 'target', data: { contextPassMode: 'output-citation' } },
      { id: 'e2', source: 'file-stale', target: 'target', data: { contextPassMode: 'output-citation' } },
      { id: 'e3', source: 'up-orig', target: 'target', data: { contextPassMode: 'session-carry' } },
      { id: 'e4', source: 'up-rejected', target: 'target', data: { contextPassMode: 'output-citation' } },
      // Provenance edge orig -> replay must NOT make replay drift on orig
      { id: 'e-prov', source: 'up-orig', target: 'up-replay', data: { isEvidenceLineage: true, edgeRole: 'provenance', supersedesNodeId: 'up-orig' } },
    ],
  })!;

  const map = computePremiseDriftMap(graph.nodes, graph.edges);
  const report = map.get('target')!;
  assert.equal(report.drifted, true);
  assert.equal(report.sources.length, 5);

  const byKey = new Map(report.sources.map(s => [`${s.sourceNodeId}:${s.reasonCode}`, s]));

  const fileUpSrc = byKey.get('file-updated:source-file-updated')!;
  assert.equal(fileUpSrc.hopDistance, 1);
  assert.equal(fileUpSrc.expectedVersion, 'sha-v1-frozen');
  assert.equal(fileUpSrc.liveVersion, 'sha-v2-live');

  const staleSrc = byKey.get('file-stale:source-columns-stale')!;
  assert.equal(staleSrc.hopDistance, 1);

  const replaySrc = byKey.get('up-orig:upstream-replayed')!;
  assert.equal(replaySrc.hopDistance, 1);
  assert.equal(replaySrc.replacementNodeId, 'up-replay');

  const archivedSrc = byKey.get('up-archived:upstream-archived')!;
  assert.equal(archivedSrc.hopDistance, 1);

  const rejectedSrc = byKey.get('up-rejected:upstream-rejected')!;
  assert.equal(rejectedSrc.hopDistance, 1);

  // Replay sibling itself does NOT drift on its superseded original
  assert.equal(map.get('up-replay')?.drifted, false);
});

test('computePremiseDriftMap propagates transitively across both session-carry and output-citation edges and keeps shortest hop distance on cycles', () => {
  const fileNode = buildFile('f1', { question: 'raw.csv', fileVersion: 'v2' });
  const t1 = buildThought('t1', {
    question: '步骤1',
    turnProvenance: {
      version: 1,
      capturedAt: '2026-12-02T00:00:00Z',
      strategyKind: 'create',
      nodes: [{ nodeId: 'f1', passMode: 'output-citation', title: 'raw.csv', fileVersion: 'v1' }],
      materials: [],
      inlineWorkspaceMentions: [],
    },
  });
  const t2 = buildThought('t2', { question: '步骤2 (session-carry)' });
  const t3 = buildThought('t3', { question: '步骤3 (output-citation)' });
  const t4 = buildThought('t4', { question: '步骤4 (cycle back to t2)' });

  const graph = decodeGraph({
    nodes: [fileNode, t1, t2, t3, t4],
    edges: [
      { id: 'e-f1-t1', source: 'f1', target: 't1', data: { contextPassMode: 'output-citation' } },
      { id: 'e-t1-t2', source: 't1', target: 't2', data: { contextPassMode: 'session-carry' } },
      { id: 'e-t2-t3', source: 't2', target: 't3', data: { contextPassMode: 'output-citation' } },
      { id: 'e-t3-t4', source: 't3', target: 't4', data: { contextPassMode: 'session-carry' } },
      // Cycle edge t4 -> t2
      { id: 'e-t4-t2', source: 't4', target: 't2', data: { contextPassMode: 'output-citation' } },
    ],
  })!;

  const r1 = computeNodePremiseDrift('t1', graph.nodes, graph.edges);
  const r2 = computeNodePremiseDrift('t2', graph.nodes, graph.edges);
  const r3 = computeNodePremiseDrift('t3', graph.nodes, graph.edges);
  const r4 = computeNodePremiseDrift('t4', graph.nodes, graph.edges);

  assert.equal(r1.sources[0].hopDistance, 1);
  assert.equal(r2.sources[0].hopDistance, 2);
  assert.equal(r3.sources[0].hopDistance, 3);
  assert.equal(r4.sources[0].hopDistance, 4);
  assert.equal(r2.sources.length, 1);
  assert.equal(r3.sources.length, 1);
});

test('computePremiseDriftMap detects drift through researchExcerpt derivation, folder entry staleColumns, and replay chains', () => {
  const folder = buildFile('folder-1', {
    question: '实验目录',
    entries: [
      {
        id: 'ent-1',
        name: 'exp.xlsx',
        path: 'data/exp.xlsx',
        kind: 'excel',
        size: 1024,
        fileVersion: 'ent-v2',
        staleColumns: [{ sheet: 'S1', missingColumns: ['yield'], detectedAt: '2026-12-02T01:00:00Z' }],
      },
    ],
  });
  const excerpt = decodeGraph({
    nodes: [
      {
        id: 'exc-1',
        position: { x: 80, y: 120 },
        data: {
          kind: 'note',
          question: '第1行摘录',
          researchExcerpt: {
            kind: 'txt-text',
            sourceNodeId: 'folder-1',
            entryId: 'ent-1',
            fileVersion: 'ent-v1',
            snapshotText: 'old text',
            anchor: { startLine: 1, endLine: 2 },
          },
        },
      },
    ],
  })!.nodes[0];
  const r0 = buildThought('r0', { question: '最初基线' });
  const r1 = buildThought('r1', { question: '第一次重跑（已归档）', replayOf: 'r0', archived: true });
  const r2 = buildThought('r2', { question: '最新重跑版本', replayOf: 'r1', modifiedAt: '2026-12-02T05:00:00Z' });
  const downstream = buildThought('downstream', { question: '基于摘录与基线的结论' });

  const graph = decodeGraph({
    nodes: [folder, excerpt, r0, r1, r2, downstream],
    edges: [
      { id: 'e-deriv', source: 'folder-1', target: 'exc-1' },
      { id: 'e-exc', source: 'exc-1', target: 'downstream', data: { contextPassMode: 'output-citation' } },
      { id: 'e-r0', source: 'r0', target: 'downstream', data: { contextPassMode: 'session-carry' } },
    ],
  })!;

  const report = computeNodePremiseDrift('downstream', graph.nodes, graph.edges);
  assert.equal(report.drifted, true);
  const byKey = new Map(report.sources.map(s => [`${s.sourceNodeId}:${s.reasonCode}`, s]));
  assert.equal(byKey.get('folder-1:source-file-updated')?.hopDistance, 2);
  assert.equal(byKey.get('folder-1:source-file-updated')?.expectedVersion, 'ent-v1');
  assert.equal(byKey.get('folder-1:source-file-updated')?.liveVersion, 'ent-v2');
  assert.equal(byKey.get('folder-1:source-columns-stale')?.hopDistance, 2);
  assert.equal(byKey.get('r0:upstream-replayed')?.replacementNodeId, 'r2');
});

test('drifted nodes remain non-blocking for reading/branching and openComparativeReplayDraft({ useLatestPremises: true }) rewires to latest premises without mutating baseline', async () => {
  const { useWorkbench } = await import('../store.ts');
  const { emptyHistory } = await import('./history.ts');
  const { openBranchDraft } = await import('./canvas-branch-references.ts');
  const { openComparativeReplayDraft } = await import('./comparative-replay.ts');
  const { inspectReferenceSourcesForSubmission } = await import('./materials/reference-submission-gate.ts');

  const fileNode = buildFile('f-live', {
    question: 'assay.csv',
    fileVersion: 'v2-updated',
  });
  const upOld = buildThought('up-old', {
    question: '旧上游假设',
    response: '旧上游结论',
    dshSessionId: 'sess-up-old',
    archived: true,
  });
  const upLatest = buildThought('up-latest', {
    question: '新上游假设',
    response: '新上游结论',
    dshSessionId: 'sess-up-latest',
    replayOf: 'up-old',
    modifiedAt: '2026-12-02T04:00:00Z',
  });
  const target = buildThought('node-drifted', {
    question: '基于旧前提推导',
    response: '旧前提下的完整回答',
    dshSessionId: 'sess-target',
    dshPreset: 'research',
    turnProvenance: {
      version: 1,
      capturedAt: '2026-12-02T01:00:00Z',
      carryParentNodeId: 'up-old',
      strategyKind: 'continue',
      nodes: [
        { nodeId: 'up-old', passMode: 'session-carry', title: '旧上游假设' },
        { nodeId: 'f-live', passMode: 'output-citation', title: 'assay.csv', fileVersion: 'v1-frozen' },
      ],
      materials: [],
      inlineWorkspaceMentions: [],
    },
  });

  const graph = decodeGraph({
    nodes: [fileNode, upOld, upLatest, target],
    edges: [
      { id: 'e-carry', source: 'up-old', target: 'node-drifted', data: { contextOrder: 0, contextPassMode: 'session-carry' } },
      { id: 'e-file', source: 'f-live', target: 'node-drifted', data: { contextOrder: 1, contextPassMode: 'output-citation' } },
    ],
  })!;

  useWorkbench.setState({
    ready: true,
    projectId: 'proj-drift-replay',
    source: 'project',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    selectedId: 'node-drifted',
    selectedIds: ['node-drifted'],
    selectedEdgeId: null,
    dirty: false,
    revision: 1,
  });

  // 1. Non-blocking: drifted node can still be branched and its reference gate passes
  const gate = inspectReferenceSourcesForSubmission(
    useWorkbench.getState().nodes,
    ['node-drifted', 'f-live'],
    { edges: useWorkbench.getState().edges },
  );
  assert.equal(gate.hasBlocking, false);

  const followUpId = openBranchDraft('node-drifted', { initialGoal: '基于旧快照继续追问' });
  const followUp = useWorkbench.getState().nodes.find(n => n.id === followUpId)!;
  assert.equal(followUp.data.questionDraft?.branchParentNodeId, 'node-drifted');

  // 2. Explicit "按新前提重跑" creates replay draft wired to up-latest + f-live
  const replayId = openComparativeReplayDraft('node-drifted', { useLatestPremises: true });
  const after = useWorkbench.getState();
  const origAfter = after.nodes.find(n => n.id === 'node-drifted')!;
  const replay = after.nodes.find(n => n.id === replayId)!;

  assert.equal(origAfter.data.response, '旧前提下的完整回答');
  assert.equal(replay.data.replayOf, 'node-drifted');
  assert.equal(replay.data.questionDraft?.branchParentNodeId, 'up-latest');
  assert.deepEqual(replay.data.questionDraft?.sourceNodeIds, ['up-latest', 'f-live']);
  assert.equal(replay.data.questionDraft?.contextPassMode, 'session-carry');
  assert.equal(computeNodePremiseDrift(replayId, after.nodes, after.edges).drifted, false);
});

test('ThoughtNodeCard, CanvasRightDrawer, and ThoughtEdgeView render Premise Drift pills, drawer actions, and 3-role Semantic Lineage attributes', async () => {
  const harness = await loadTsxHarness<{
    runUiChecks: () => {
      workDriftedHtml: string;
      overviewDriftedHtml: string;
      cleanWorkHtml: string;
      drawerHtml: string;
      edgeHtmlCarry: string;
      edgeHtmlCited: string;
      edgeHtmlDrift: string;
      rerunReplayId: string;
      rerunParentId: string | undefined;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'ticket-114-ui-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';
      import { collectSemanticLineagePath } from './lineage-path.ts';
      import { computePremiseDriftMap } from './premise-drift.ts';
      import { openComparativeReplayDraft } from './comparative-replay.ts';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { ThoughtEdgeView } from '../canvas/ThoughtEdgeView.tsx';

      export function runUiChecks() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'file-a',
              position: { x: 20, y: 20 },
              data: {
                kind: 'file',
                question: 'assay.csv',
                attachmentNames: ['assay.csv'],
                sourceOrigin: 'workspace-ref',
                workspacePath: 'data/assay.csv',
                workspacePathStatus: 'matched',
                fileVersion: 'sha-v2',
              },
            },
            {
              id: 'up-a',
              position: { x: 20, y: 180 },
              data: {
                kind: 'thought',
                question: '上游结论 A',
                response: '上游回答 A',
                dshTurnState: 'completed',
                dshSessionId: 'sess-a',
              },
            },
            {
              id: 'up-a-replay',
              position: { x: 20, y: 360 },
              data: {
                kind: 'thought',
                question: '上游结论 A（新）',
                response: '新上游回答 A',
                dshTurnState: 'completed',
                dshSessionId: 'sess-a2',
                replayOf: 'up-a',
              },
            },
            {
              id: 'focal-b',
              position: { x: 320, y: 180 },
              data: {
                kind: 'thought',
                question: '下游分析 B',
                response: '下游回答 B',
                dshTurnState: 'completed',
                dshSessionId: 'sess-b',
                turnProvenance: {
                  version: 1,
                  capturedAt: '2026-12-02T00:00:00Z',
                  carryParentNodeId: 'up-a',
                  strategyKind: 'continue',
                  nodes: [
                    { nodeId: 'up-a', passMode: 'session-carry', title: '上游结论 A' },
                    { nodeId: 'file-a', passMode: 'output-citation', title: 'assay.csv', fileVersion: 'sha-v1' },
                  ],
                  materials: [],
                  inlineWorkspaceMentions: [],
                },
              },
            },
            {
              id: 'down-c',
              position: { x: 620, y: 180 },
              data: {
                kind: 'thought',
                question: '更下游 C',
                response: '下游回答 C',
                dshTurnState: 'completed',
              },
            },
          ],
          edges: [
            { id: 'e-carry', source: 'up-a', target: 'focal-b', data: { contextOrder: 0, contextPassMode: 'session-carry' } },
            { id: 'e-file', source: 'file-a', target: 'focal-b', data: { contextOrder: 1, contextPassMode: 'output-citation' } },
            { id: 'e-drift', source: 'focal-b', target: 'down-c', data: { contextOrder: 0, contextPassMode: 'output-citation' } },
          ],
        })!;

        useWorkbench.setState({
          ready: true,
          projectId: 'proj-114-ui',
          source: 'project',
          readOnly: false,
          presentation: false,
          switchingProject: false,
          nodes: graph.nodes,
          edges: graph.edges,
          history: emptyHistory(),
          selectedId: 'focal-b',
          selectedIds: ['focal-b'],
          selectedEdgeId: null,
          viewport: { x: 0, y: 0, zoom: 1 },
        });

        const driftMap = computePremiseDriftMap(graph.nodes, graph.edges);
        const semanticLineage = collectSemanticLineagePath('focal-b', graph.nodes, graph.edges);

        const upNode = graph.nodes.find(n => n.id === 'up-a')!;
        const focalNode = graph.nodes.find(n => n.id === 'focal-b')!;
        const downNode = graph.nodes.find(n => n.id === 'down-c')!;

        const workDriftedHtml = renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(ThoughtNodeCard, { id: 'focal-b', data: focalNode.data, selected: true }),
            ),
          ),
        );

        function SeedZoom({ zoom, children }: { zoom: number; children: React.ReactNode }) {
          const store = useStoreApi();
          store.getState().transform[2] = zoom;
          return React.createElement(React.Fragment, null, children);
        }

        useWorkbench.setState({ viewport: { x: 0, y: 0, zoom: 0.4 }, zoomTier: 'overview' });
        const overviewDriftedHtml = renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(
                SeedZoom,
                { zoom: 0.4 },
                React.createElement(ThoughtNodeCard, { id: 'focal-b', data: focalNode.data, selected: false }),
              ),
            ),
          ),
        );

        useWorkbench.setState({ viewport: { x: 0, y: 0, zoom: 1 }, zoomTier: 'work' });
        const cleanWorkHtml = renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(ThoughtNodeCard, { id: 'up-a', data: upNode.data, selected: false }),
            ),
          ),
        );

        const drawerHtml = renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(CanvasRightDrawer, {
              node: focalNode,
              initialTab: 'content',
              focusSection: 'premise-drift',
              onClose: () => {},
            }),
          ),
        );

        const renderEdge = (edgeId: string, source: string, target: string, data: Record<string, unknown>) => renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(
                'svg',
                null,
                React.createElement(ThoughtEdgeView, {
                  id: edgeId,
                  source,
                  target,
                  sourceX: 0,
                  sourceY: 0,
                  targetX: 200,
                  targetY: 0,
                  sourcePosition: 'right' as never,
                  targetPosition: 'left' as never,
                  data: data as never,
                } as never),
              ),
            ),
          ),
        );

        const edgeHtmlCarry = renderEdge('e-carry', 'up-a', 'focal-b', { contextPassMode: 'session-carry' });
        const edgeHtmlCited = renderEdge('e-file', 'file-a', 'focal-b', { contextPassMode: 'output-citation' });
        const edgeHtmlDrift = renderEdge('e-drift', 'focal-b', 'down-c', { contextPassMode: 'output-citation' });

        // Simulate clicking "按新前提重跑此分支"
        const rerunReplayId = openComparativeReplayDraft('focal-b', { useLatestPremises: true });
        const rerunNode = useWorkbench.getState().nodes.find(n => n.id === rerunReplayId);

        // Also check downstream node carries data-lineage-role="drift-impact"
        const downHtml = renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(ThoughtNodeCard, { id: 'down-c', data: downNode.data, selected: false }),
            ),
          ),
        );
        if (!downHtml.includes('data-lineage-role="drift-impact"')) {
          throw new Error('Expected downstream node to expose data-lineage-role="drift-impact"');
        }

        return {
          workDriftedHtml,
          overviewDriftedHtml,
          cleanWorkHtml,
          drawerHtml,
          edgeHtmlCarry,
          edgeHtmlCited,
          edgeHtmlDrift,
          rerunReplayId,
          rerunParentId: rerunNode?.data.questionDraft?.branchParentNodeId,
        };
      }
    `,
  });

  try {
    const res = harness.exports.runUiChecks();
    assert.ok(res.workDriftedHtml.includes('data-premise-drift-pill="focal-b"'));
    assert.ok(res.workDriftedHtml.includes('data-premise-drift-count="2"'));
    assert.ok(res.workDriftedHtml.includes('data-lineage-focal="true"'));
    assert.ok(res.overviewDriftedHtml.includes('data-premise-drift-pill="focal-b"'));
    assert.match(
      res.overviewDriftedHtml,
      /<button[^>]*type="button"[^>]*class="[^"]*wb-premise-drift-dot[^"]*nodrag[^"]*"[^>]*data-premise-drift-pill="focal-b"/,
      'overview-tier premise drift indicator must be an interactive accessible <button type="button">',
    );
    assert.match(res.overviewDriftedHtml, /aria-label="前提漂移：2 项上游变更，点击查看详情"/);
    assert.equal(res.cleanWorkHtml.includes('data-premise-drift-pill'), false);
    assert.ok(res.cleanWorkHtml.includes('data-lineage-role="session-carry"'));

    assert.ok(res.drawerHtml.includes('data-drawer-premise-drift'));
    assert.ok(res.drawerHtml.includes('data-premise-drift-rerun="focal-b"'));
    assert.ok(res.drawerHtml.includes('按新前提重跑此分支'));
    assert.ok(res.drawerHtml.includes('data-premise-drift-jump="up-a"'));
    assert.ok(res.drawerHtml.includes('data-premise-drift-jump-replacement="up-a-replay"'));
    assert.ok(res.drawerHtml.includes('data-premise-drift-jump="file-a"'));

    assert.ok(res.edgeHtmlCarry.includes('data-lineage-role="session-carry"'));
    assert.ok(res.edgeHtmlCited.includes('data-lineage-role="cited-input"'));
    assert.ok(res.edgeHtmlDrift.includes('data-lineage-role="drift-impact"'));

    assert.ok(res.rerunReplayId.startsWith('replay-'));
    assert.equal(res.rerunParentId, 'up-a-replay');
  } finally {
    await harness.dispose();
  }
});

test('resolveLatestReplayReplacement and upstream-replayed drift ignore unsent drafts, errored/cancelled replays, and rejected replays', async () => {
  const { useWorkbench } = await import('../store.ts');
  const { emptyHistory } = await import('./history.ts');
  const { openComparativeReplayDraft } = await import('./comparative-replay.ts');

  const upBase = buildThought('up-base', {
    question: '基线上游',
    response: '基线结论',
    dshSessionId: 'sess-up-base',
  });
  const replayDraft = buildThought('replay-draft', {
    question: '未发送重跑草稿',
    response: '',
    dshTurnState: 'draft',
    replayOf: 'up-base',
    modifiedAt: '2026-12-02T09:00:00Z',
  });
  const replayError = buildThought('replay-error', {
    question: '报错的重跑',
    response: '',
    dshTurnState: 'error',
    dshTurnError: 'HTTP 500',
    replayOf: 'up-base',
    modifiedAt: '2026-12-02T09:05:00Z',
  });
  const replayCancelled = buildThought('replay-cancelled', {
    question: '已取消的重跑',
    response: '',
    dshTurnState: 'cancelled',
    replayOf: 'up-base',
    modifiedAt: '2026-12-02T09:10:00Z',
  });
  const replayRejected = buildThought('replay-rejected', {
    question: '被探索否定的完成重跑',
    response: '错误模型设定',
    dshTurnState: 'completed',
    replayOf: 'up-base',
    rejectedExploration: { rejectedAt: '2026-12-02T09:15:00Z', reason: '排雷放弃' },
    modifiedAt: '2026-12-02T09:15:00Z',
  });
  const child = buildThought('child-node', {
    question: '下游结论',
    response: '基于基线推导',
    dshSessionId: 'sess-child',
  });

  // 1) With ONLY draft, error, cancelled, and rejected replays -> NO replacement and NO upstream-replayed drift
  const graphNoValid = decodeGraph({
    nodes: [upBase, replayDraft, replayError, replayCancelled, replayRejected, child],
    edges: [
      { id: 'e-base-child', source: 'up-base', target: 'child-node', data: { contextOrder: 0, contextPassMode: 'session-carry' } },
    ],
  })!;

  assert.equal(resolveLatestReplayReplacement('up-base', graphNoValid.nodes), undefined);
  const reportNoValid = computeNodePremiseDrift('child-node', graphNoValid.nodes, graphNoValid.edges);
  assert.equal(reportNoValid.drifted, false);
  assert.equal(reportNoValid.sources.some(s => s.reasonCode === 'upstream-replayed'), false);

  // openComparativeReplayDraft({ useLatestPremises: true }) MUST keep up-base (never wire to draft/error/rejected!)
  useWorkbench.setState({
    ready: true,
    projectId: 'proj-replay-filter',
    source: 'project',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    nodes: graphNoValid.nodes,
    edges: graphNoValid.edges,
    history: emptyHistory(),
    dirty: false,
    revision: 1,
  });
  const rerunNoValidId = openComparativeReplayDraft('child-node', { useLatestPremises: true });
  const rerunNoValid = useWorkbench.getState().nodes.find(n => n.id === rerunNoValidId)!;
  assert.deepEqual(rerunNoValid.data.questionDraft?.sourceNodeIds, ['up-base']);

  // 2) Add an earlier valid completed non-archived non-rejected replay -> MUST select r-valid despite newer draft/rejected!
  const replayValid = buildThought('replay-valid', {
    question: '有效完成重跑',
    response: '新有效结论',
    dshTurnState: 'completed',
    dshSessionId: 'sess-replay-valid',
    replayOf: 'up-base',
    modifiedAt: '2026-12-02T08:00:00Z',
  });
  const replayChildDraft = buildThought('replay-valid-draft-child', {
    question: '基于有效重跑派生的未发送草稿',
    response: '',
    dshTurnState: 'draft',
    replayOf: 'replay-valid',
    modifiedAt: '2026-12-02T10:00:00Z',
  });
  const graphWithValid = decodeGraph({
    nodes: [upBase, replayValid, replayChildDraft, replayDraft, replayError, replayCancelled, replayRejected, child],
    edges: [
      { id: 'e-base-child', source: 'up-base', target: 'child-node', data: { contextOrder: 0, contextPassMode: 'session-carry' } },
    ],
  })!;

  assert.equal(resolveLatestReplayReplacement('up-base', graphWithValid.nodes), 'replay-valid');
  const reportWithValid = computeNodePremiseDrift('child-node', graphWithValid.nodes, graphWithValid.edges);
  assert.equal(reportWithValid.drifted, true);
  assert.equal(reportWithValid.sources[0].reasonCode, 'upstream-replayed');
  assert.equal(reportWithValid.sources[0].replacementNodeId, 'replay-valid');

  useWorkbench.setState({ nodes: graphWithValid.nodes, edges: graphWithValid.edges });
  const rerunWithValidId = openComparativeReplayDraft('child-node', { useLatestPremises: true });
  const rerunWithValid = useWorkbench.getState().nodes.find(n => n.id === rerunWithValidId)!;
  assert.deepEqual(rerunWithValid.data.questionDraft?.sourceNodeIds, ['replay-valid']);
});

test('useNodePremiseDrift avoids store subscriptions when PremiseDriftContext provides map and draft-selection highlight renders semantic carry vs cited roles', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const semanticCtxSrc = readFileSync(resolve(LIB_DIR, '../canvas/CanvasSemanticContexts.tsx'), 'utf8');
  // Must not unconditionally subscribe to state.nodes / state.edges inside useNodePremiseDrift
  assert.equal(semanticCtxSrc.includes('useWorkbench((state) => state.nodes)'), false);
  assert.equal(semanticCtxSrc.includes('useWorkbench((state) => state.edges)'), false);

  const canvasRouteSrc = readFileSync(resolve(LIB_DIR, '../canvas/CanvasRoute.tsx'), 'utf8');
  assert.ok(
    canvasRouteSrc.includes('draftContextHighlightToSemanticLineage'),
    'CanvasRoute must wire draft-selection highlight semantic roles into CanvasSemanticContextsProvider and edge/node highlighting',
  );

  const harness = await loadTsxHarness<{
    runDraftHighlightUiChecks: () => {
      carryNodeHtml: string;
      citedNodeHtml: string;
      carryEdgeHtml: string;
      citedEdgeHtml: string;
      fallbackDrifted: boolean;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'draft-highlight-roles-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';
      import {
        collectDraftContextHighlight,
        draftContextHighlightToSemanticLineage,
      } from './lineage-path.ts';
      import { computePremiseDriftMap } from './premise-drift.ts';
      import { CanvasSemanticContextsProvider, useNodePremiseDrift } from '../canvas/CanvasSemanticContexts.tsx';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { ThoughtEdgeView } from '../canvas/ThoughtEdgeView.tsx';

      function DriftProbe({ nodeId }: { nodeId: string }) {
        const report = useNodePremiseDrift(nodeId);
        return React.createElement('span', { 'data-probe-drifted': report.drifted ? 'true' : 'false' });
      }

      export function runDraftHighlightUiChecks() {
        const graph = decodeGraph({
          nodes: [
            { id: 'p0', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '延续父节点', response: '父回答', dshTurnState: 'completed', archived: true } },
            { id: 'c1', position: { x: 0, y: 180 }, data: { kind: 'thought', question: '输出引用节点', response: '引用回答', dshTurnState: 'completed' } },
            {
              id: 'draft-1',
              position: { x: 300, y: 80 },
              data: {
                kind: 'thought',
                question: '草稿问题',
                dshTurnState: 'draft',
                questionDraft: {
                  version: 1,
                  requestId: 'draft-1',
                  projectId: 'proj-hl',
                  composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                  question: '草稿问题',
                  intent: 'branch',
                  sourceNodeIds: ['p0', 'c1'],
                  branchParentNodeId: 'p0',
                  contextPassMode: 'session-carry',
                  sourceSnapshots: [],
                  contextText: '',
                  createdAt: '2026-12-02T00:00:00Z',
                  updatedAt: '2026-12-02T00:00:00Z',
                },
              },
            },
          ],
          edges: [
            { id: 'e-carry', source: 'p0', target: 'draft-1', data: { contextOrder: 0, contextPassMode: 'session-carry' } },
            { id: 'e-cited', source: 'c1', target: 'draft-1', data: { contextOrder: 1, contextPassMode: 'output-citation' } },
          ],
        })!;

        useWorkbench.setState({
          ready: true,
          projectId: 'proj-hl',
          source: 'project',
          readOnly: false,
          nodes: graph.nodes,
          edges: graph.edges,
          history: emptyHistory(),
          viewport: { x: 0, y: 0, zoom: 1 },
        });

        const draftNode = graph.nodes.find(n => n.id === 'draft-1')!;
        const p0 = graph.nodes.find(n => n.id === 'p0')!;
        const c1 = graph.nodes.find(n => n.id === 'c1')!;
        const highlight = collectDraftContextHighlight(draftNode, graph.nodes, graph.edges)!;
        const semanticLineage = draftContextHighlightToSemanticLineage(highlight);
        const driftMap = computePremiseDriftMap(graph.nodes, graph.edges);

        const carryNodeHtml = renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(ReactFlowProvider, null, React.createElement(ThoughtNodeCard, { id: 'p0', data: p0.data, selected: false })),
          ),
        );
        const citedNodeHtml = renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(ReactFlowProvider, null, React.createElement(ThoughtNodeCard, { id: 'c1', data: c1.data, selected: false })),
          ),
        );
        const renderEdge = (edgeId: string, source: string, target: string, data: Record<string, unknown>) => renderToStaticMarkup(
          React.createElement(
            CanvasSemanticContextsProvider,
            { semanticLineage, premiseDriftMap: driftMap },
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement('svg', null, React.createElement(ThoughtEdgeView, {
                id: edgeId, source, target, sourceX: 0, sourceY: 0, targetX: 200, targetY: 0,
                sourcePosition: 'right' as never, targetPosition: 'left' as never, data: data as never,
              } as never)),
            ),
          ),
        );
        const carryEdgeHtml = renderEdge('e-carry', 'p0', 'draft-1', { contextPassMode: 'session-carry' });
        const citedEdgeHtml = renderEdge('e-cited', 'c1', 'draft-1', { contextPassMode: 'output-citation' });

        // Fallback without provider still computes accurate drift report
        const probeHtml = renderToStaticMarkup(React.createElement(DriftProbe, { nodeId: 'draft-1' }));
        const fallbackDrifted = probeHtml.includes('data-probe-drifted="true"');

        return { carryNodeHtml, citedNodeHtml, carryEdgeHtml, citedEdgeHtml, fallbackDrifted };
      }
    `,
  });

  try {
    const res = harness.exports.runDraftHighlightUiChecks();
    assert.ok(res.carryNodeHtml.includes('data-lineage-role="session-carry"'));
    assert.ok(res.citedNodeHtml.includes('data-lineage-role="cited-input"'));
    assert.ok(res.carryEdgeHtml.includes('data-lineage-role="session-carry"'));
    assert.ok(res.citedEdgeHtml.includes('data-lineage-role="cited-input"'));
    assert.equal(res.fallbackDrifted, true);
  } finally {
    await harness.dispose();
  }
});


