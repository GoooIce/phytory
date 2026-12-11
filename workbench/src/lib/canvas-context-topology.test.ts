import assert from 'node:assert/strict';
import test from 'node:test';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeGraph } from './model.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import {
  buildCanvasContextTopology,
  deriveNodeDisplayTitle,
  isContextEdge,
} from './canvas-context-topology.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

test('Slice 1: canonical isContextEdge excludes all 5 non-context edge roles and topology excludes them from adjacency and pass-mode index', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'a', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Node A' } },
      { id: 'b', position: { x: 200, y: 0 }, data: { kind: 'thought', question: 'Node B' } },
      { id: 'f', position: { x: 0, y: 120 }, data: { kind: 'file', question: 'paper.pdf' } },
    ],
    edges: [
      { id: 'e-carry', source: 'a', target: 'b', data: { contextPassMode: 'session-carry' } },
      { id: 'e-watch', source: 'a', target: 'b', data: { isWatch: true } },
      { id: 'e-lineage', source: 'a', target: 'b', data: { isEvidenceLineage: true } },
      { id: 'e-overlay', source: 'a', target: 'b', data: { isRelationOverlay: true } },
      { id: 'e-dep', source: 'a', target: 'b', data: { edgeRole: 'dependency' } },
      { id: 'e-prov', source: 'a', target: 'b', data: { edgeRole: 'provenance' } },
      { id: 'e-file', source: 'f', target: 'b', data: { contextPassMode: 'session-carry' } },
    ],
  })!;

  assert.equal(isContextEdge(graph.edges[0]), true);
  assert.equal(isContextEdge(graph.edges[1]), false);
  assert.equal(isContextEdge(graph.edges[2]), false);
  assert.equal(isContextEdge(graph.edges[3]), false);
  assert.equal(isContextEdge(graph.edges[4]), false);
  assert.equal(isContextEdge(graph.edges[5]), false);
  assert.equal(isContextEdge(graph.edges[6]), true);

  const topology = buildCanvasContextTopology(graph.nodes, graph.edges);

  assert.equal(topology.getEdgePassMode(graph.edges[0]), 'session-carry');
  assert.equal(topology.getEdgePassMode(graph.edges[1]), null);
  assert.equal(topology.getEdgePassMode(graph.edges[2]), null);
  assert.equal(topology.getEdgePassMode(graph.edges[3]), null);
  assert.equal(topology.getEdgePassMode(graph.edges[4]), null);
  assert.equal(topology.getEdgePassMode(graph.edges[5]), null);
  // Content source always resolves to output-citation even if edge data says session-carry.
  assert.equal(topology.getEdgePassMode(graph.edges[6]), 'output-citation');

  // Folded edge lookup by edge.id still resolves pre-fold pass mode even when source/target are rewritten.
  const foldedEdge = { ...graph.edges[0], source: 'fold:a', target: 'fold:b' };
  assert.equal(topology.getEdgePassMode(foldedEdge), 'session-carry');
  assert.equal(topology.getEdgePassMode('e-carry'), 'session-carry');
  assert.equal(topology.getEdgePassMode('e-dep'), null);

  assert.deepEqual(
    topology.getIncomingContextEdges('b').map(edge => edge.id),
    ['e-carry', 'e-file'],
  );
  assert.deepEqual(
    topology.getOutgoingContextEdges('a').map(edge => edge.id),
    ['e-carry'],
  );

  // Empty adjacency slices are referentially stable.
  assert.equal(
    topology.getIncomingContextEdges('missing-node'),
    topology.getIncomingContextEdges('other-missing-node'),
  );
  assert.equal(
    topology.getOutgoingContextEdges('missing-node'),
    topology.getOutgoingContextEdges('other-missing-node'),
  );
});

test('Slice 1: topology resolves legacy multi-parent fan-in, unsent drafts, and cross-links identically to ADR-0012 pass-mode rules', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 't1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'T1' } },
      { id: 't2', position: { x: 0, y: 100 }, data: { kind: 'thought', question: 'T2' } },
      { id: 'legacy-fanin', position: { x: 200, y: 50 }, data: { kind: 'thought', question: 'Fan-in' } },
      {
        id: 'draft-branch',
        position: { x: 200, y: 200 },
        data: {
          kind: 'thought',
          question: 'Branch draft',
          questionDraft: {
            version: 1,
            requestId: 'draft-branch',
            projectId: 'p',
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            question: 'Branch draft',
            intent: 'branch',
            sourceNodeIds: ['t1', 't2'],
            branchParentNodeId: 't1',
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
      { id: 'e-fan1', source: 't1', target: 'legacy-fanin', data: {} },
      { id: 'e-fan2', source: 't2', target: 'legacy-fanin', data: {} },
      { id: 'e-dep-ignored', source: 't2', target: 'legacy-fanin', data: { edgeRole: 'dependency' } },
      { id: 'e-branch-primary', source: 't1', target: 'draft-branch', data: {} },
      { id: 'e-branch-extra', source: 't2', target: 'draft-branch', data: {} },
    ],
  })!;

  const topology = buildCanvasContextTopology(graph.nodes, graph.edges);
  assert.equal(topology.getEdgePassMode('e-fan1'), 'output-citation');
  assert.equal(topology.getEdgePassMode('e-fan2'), 'output-citation');
  assert.equal(topology.getEdgePassMode('e-dep-ignored'), null);
  assert.equal(topology.getEdgePassMode('e-branch-primary'), 'session-carry');
  assert.equal(topology.getEdgePassMode('e-branch-extra'), 'output-citation');
});

test('Slice 2: getCarriedSessionAncestors, getWiredReferenceNodeIds, and hasAncestorContext enforce strict output-citation cuts, cycle safety, and fallbacks', () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'A',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: 'Node A',
          toolReadReceipt: { version: 1, sessionId: 's-a', extractedAt: '2026-12-02T00:00:00Z', entries: [{ id: 'r-a', kind: 'file-read', tool: 'read', path: 'a.csv', status: 'ok' }] },
          turnProvenance: { version: 1, capturedAt: '2026-12-02T00:00:00Z', strategyKind: 'create', nodes: [], materials: [], inlineWorkspaceMentions: [], shortCodeIndex: [] },
        },
      },
      {
        id: 'B',
        position: { x: 150, y: 0 },
        data: {
          kind: 'thought',
          question: 'Node B',
          toolReadReceipt: { version: 1, sessionId: 's-b', extractedAt: '2026-12-02T00:01:00Z', entries: [{ id: 'r-b', kind: 'file-read', tool: 'read', path: 'b.csv', status: 'ok' }] },
          turnProvenance: { version: 1, capturedAt: '2026-12-02T00:01:00Z', strategyKind: 'continue', carryParentNodeId: 'A', nodes: [], materials: [], inlineWorkspaceMentions: [], shortCodeIndex: [] },
        },
      },
      {
        id: 'C',
        position: { x: 300, y: 0 },
        data: {
          kind: 'thought',
          question: 'Node C',
          toolReadReceipt: { version: 1, sessionId: 's-c', extractedAt: '2026-12-02T00:02:00Z', entries: [{ id: 'r-c', kind: 'file-read', tool: 'read', path: 'c.csv', status: 'ok' }] },
          turnProvenance: { version: 1, capturedAt: '2026-12-02T00:02:00Z', strategyKind: 'create', nodes: [], materials: [], inlineWorkspaceMentions: [], shortCodeIndex: [] },
        },
      },
      {
        id: 'D',
        position: { x: 450, y: 0 },
        data: { kind: 'thought', question: 'Node D' },
      },
      {
        id: 'E-detached',
        position: { x: 300, y: 150 },
        data: {
          kind: 'thought',
          question: 'Detached continue',
          turnProvenance: {
            version: 1,
            capturedAt: '2026-12-02T00:03:00Z',
            strategyKind: 'continue',
            carryParentNodeId: 'B',
            nodes: [],
            materials: [],
            inlineWorkspaceMentions: [],
            shortCodeIndex: [],
          },
        },
      },
      {
        id: 'F-blocked-fallback',
        position: { x: 300, y: 250 },
        data: {
          kind: 'thought',
          question: 'Has output-citation incoming edge',
          turnProvenance: {
            version: 1,
            capturedAt: '2026-12-02T00:03:00Z',
            strategyKind: 'continue',
            carryParentNodeId: 'B',
            nodes: [],
            materials: [],
            inlineWorkspaceMentions: [],
            shortCodeIndex: [],
          },
        },
      },
      {
        id: 'src-file',
        position: { x: 0, y: 350 },
        data: { kind: 'file', question: 'raw.csv' },
      },
      {
        id: 'excerpt',
        position: { x: 150, y: 350 },
        data: { kind: 'note', question: 'excerpt', researchExcerpt: { kind: 'source-text', sourceNodeId: 'src-file' } },
      },
      {
        id: 'arch',
        position: { x: 0, y: 450 },
        data: { kind: 'file', question: 'archived.csv', archived: true },
      },
      {
        id: 'req',
        position: { x: 600, y: 0 },
        data: { kind: 'thought', question: 'Draft req' },
      },
    ],
    edges: [
      { id: 'e-ab', source: 'A', target: 'B', data: { contextPassMode: 'session-carry' } },
      { id: 'e-bc', source: 'B', target: 'C', data: { contextPassMode: 'output-citation' } },
      { id: 'e-cd', source: 'C', target: 'D', data: { contextPassMode: 'session-carry' } },
      { id: 'e-f-cite', source: 'A', target: 'F-blocked-fallback', data: { contextPassMode: 'output-citation' } },
      { id: 'e-dep-ad', source: 'A', target: 'D', data: { edgeRole: 'dependency' } },
      { id: 'e-prov-bd', source: 'B', target: 'D', data: { edgeRole: 'provenance' } },
      { id: 'e-arch-d', source: 'arch', target: 'D', data: { contextPassMode: 'session-carry' } },
    ],
  })!;

  const topology = buildCanvasContextTopology(graph.nodes, graph.edges);

  const carriedD = topology.getCarriedSessionAncestors('D');
  assert.deepEqual(carriedD.nodeIds, ['C']);
  assert.equal(carriedD.receipts.length, 1);
  assert.equal(carriedD.receipts[0].entries[0]?.path, 'c.csv');
  assert.equal(topology.getCarriedSessionAncestors('D'), carriedD);

  // Detached continue/fork falls back to turnProvenance.carryParentNodeId when incoming context edges = 0.
  const carriedDetached = topology.getCarriedSessionAncestors('E-detached');
  assert.deepEqual(carriedDetached.nodeIds, ['B', 'A']);
  assert.equal(carriedDetached.receipts.length, 2);

  // Incoming output-citation edge prevents carryParentNodeId fallback.
  const carriedBlocked = topology.getCarriedSessionAncestors('F-blocked-fallback');
  assert.deepEqual(carriedBlocked.nodeIds, []);

  // hasAncestorContext cuts at output-citation, ignores dependency/provenance, and follows researchExcerpt.sourceNodeId.
  assert.equal(topology.hasAncestorContext('C', 'D'), true);
  assert.equal(topology.hasAncestorContext('B', 'D'), false);
  assert.equal(topology.hasAncestorContext('A', 'D'), false);
  assert.equal(topology.hasAncestorContext('src-file', 'excerpt'), true);

  // getWiredReferenceNodeIds single-source inference walks C but cuts at B->C and skips archived nodes.
  assert.deepEqual(topology.getWiredReferenceNodeIds(['D'], 'req'), ['D', 'C']);
});

test('Slice 2: cycle safety in session-carry traversal', () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'A',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: 'A',
          toolReadReceipt: { version: 1, sessionId: 's-a', extractedAt: '2026-12-02T00:00:00Z', entries: [] },
        },
      },
      {
        id: 'B',
        position: { x: 150, y: 0 },
        data: {
          kind: 'thought',
          question: 'B',
          toolReadReceipt: { version: 1, sessionId: 's-b', extractedAt: '2026-12-02T00:00:00Z', entries: [] },
        },
      },
      { id: 'C', position: { x: 300, y: 0 }, data: { kind: 'thought', question: 'C' } },
    ],
    edges: [
      { id: 'e-ab', source: 'A', target: 'B', data: { contextPassMode: 'session-carry' } },
      { id: 'e-ba', source: 'B', target: 'A', data: { contextPassMode: 'session-carry' } },
      { id: 'e-bc', source: 'B', target: 'C', data: { contextPassMode: 'session-carry' } },
    ],
  })!;

  const topology = buildCanvasContextTopology(graph.nodes, graph.edges);
  assert.deepEqual(topology.getCarriedSessionAncestors('C').nodeIds, ['B', 'A']);
  assert.equal(topology.hasAncestorContext('A', 'C'), true);
  assert.equal(topology.hasAncestorContext('missing', 'C'), false);
  assert.deepEqual(topology.getWiredReferenceNodeIds(['C']), ['C', 'B', 'A']);
});

test('Slice 3: topology getSemanticLineagePath, getDraftContextHighlight, collectUpstreamNodeIds, collectDownstreamNodeIds exclude non-context edges and handle cycles', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'far', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Far' } },
      { id: 'carry', position: { x: 100, y: 0 }, data: { kind: 'thought', question: 'Carry' } },
      { id: 'focal', position: { x: 200, y: 0 }, data: { kind: 'thought', question: 'Focal' } },
      { id: 'down1', position: { x: 300, y: 0 }, data: { kind: 'thought', question: 'Down 1' } },
      { id: 'down2', position: { x: 400, y: 0 }, data: { kind: 'thought', question: 'Down 2' } },
      { id: 'dep-node', position: { x: 200, y: 120 }, data: { kind: 'thought', question: 'Dep node' } },
      { id: 'overlay-node', position: { x: 200, y: 200 }, data: { kind: 'thought', question: 'Overlay node' } },
      {
        id: 'draft',
        position: { x: 300, y: 120 },
        data: {
          kind: 'thought',
          question: 'Draft',
          dshTurnState: 'draft',
          questionDraft: {
            version: 1,
            requestId: 'draft',
            projectId: 'p',
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            question: 'Draft',
            intent: 'branch',
            sourceNodeIds: ['carry'],
            branchParentNodeId: 'carry',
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
      { id: 'e-far-carry', source: 'far', target: 'carry', data: { contextPassMode: 'output-citation' } },
      { id: 'e-carry-focal', source: 'carry', target: 'focal', data: { contextPassMode: 'session-carry' } },
      { id: 'e-focal-down1', source: 'focal', target: 'down1', data: { contextPassMode: 'session-carry' } },
      { id: 'e-down1-down2', source: 'down1', target: 'down2', data: { contextPassMode: 'output-citation' } },
      { id: 'e-cycle', source: 'down2', target: 'focal', data: { contextPassMode: 'output-citation' } },
      { id: 'e-dep', source: 'dep-node', target: 'focal', data: { edgeRole: 'dependency' } },
      { id: 'e-overlay', source: 'focal', target: 'overlay-node', data: { isRelationOverlay: true } },
    ],
  })!;

  const topology = buildCanvasContextTopology(graph.nodes, graph.edges);

  const semantic = topology.getSemanticLineagePath('focal');
  assert.deepEqual([...semantic.sessionCarryNodeIds].sort(), ['carry']);
  assert.deepEqual([...semantic.driftImpactNodeIds].sort(), ['down1', 'down2']);
  assert.equal(semantic.nodeIds.has('dep-node'), false);
  assert.equal(semantic.nodeIds.has('overlay-node'), false);
  assert.equal(semantic.nodeIds.has('far'), false);

  const upCarry = topology.collectUpstreamNodeIds(['focal'], { mode: 'session-carry' });
  assert.deepEqual([...upCarry].sort(), ['carry']);
  const upAll = topology.collectUpstreamNodeIds(['focal'], { mode: 'all' });
  assert.equal(upAll.has('far'), true);
  assert.equal(upAll.has('dep-node'), false);

  const down = topology.collectDownstreamNodeIds('focal');
  assert.deepEqual([...down].sort(), ['down1', 'down2']);

  const draftHighlight = topology.getDraftContextHighlight(topology.getNode('draft'));
  assert.ok(draftHighlight);
  assert.deepEqual([...draftHighlight.sessionCarryNodeIds], ['carry']);
  assert.equal(draftHighlight.nodeIds.has('far'), false);
});

test('Slice 4: deriveNodeDisplayTitle resolves file, link, thought/note precedence, truncation, and fallback consistently', () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'file-preview',
        data: {
          kind: 'file',
          question: 'Question line',
          workspacePath: 'docs/path-file.pdf',
          attachments: [{ name: 'attach.pdf' }],
          researchFile: { version: 1, kind: 'local-pdf', handleId: 'h1', name: 'local-pdf.pdf' },
          materialPreview: { kind: 'pdf', title: 'Preview Title.pdf', size: 10 },
        },
      },
      {
        id: 'file-rf',
        data: {
          kind: 'file',
          question: '',
          workspacePath: 'docs/path-file.csv',
          attachments: [{ name: 'attach.csv' }],
          researchFile: { version: 1, kind: 'local-file', handleId: 'h2', name: 'rf-name.csv', mode: 'copy', selectedColumns: [] },
        },
      },
      {
        id: 'file-attach',
        data: { kind: 'file', question: 'Q title', workspacePath: 'docs/path.txt', attachments: [{ name: 'attach.txt' }] },
      },
      {
        id: 'file-question',
        data: { kind: 'file', question: '# Heading\nsecond line', workspacePath: 'docs/path.txt' },
      },
      {
        id: 'file-path',
        data: { kind: 'file', question: '', workspacePath: 'docs/sub/only-path.parquet' },
      },
      {
        id: 'file-empty',
        data: { kind: 'file', question: '' },
      },
      {
        id: 'link-title',
        data: { kind: 'link', linkTitle: 'PubMed Study', linkUrl: 'https://example.org' },
      },
      {
        id: 'link-url',
        data: { kind: 'link', linkUrl: 'https://example.org/paper' },
      },
      {
        id: 'link-empty',
        data: { kind: 'link', question: '' },
      },
      {
        id: 'thought-long',
        data: { kind: 'thought', question: '## 比较不同温度下酶活变化规律的详细实验验证问题记录，用于验证截断长度表现\n第二行' },
      },
      {
        id: 'thought-summary',
        data: { kind: 'thought', question: '', summary: '总结摘要标题', response: '回答正文' },
      },
      {
        id: 'thought-resp',
        data: { kind: 'thought', question: '', summary: '', response: '仅回答正文内容' },
      },
    ],
    edges: [],
  })!;

  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  assert.equal(deriveNodeDisplayTitle(byId.get('file-preview')), 'Preview Title.pdf');
  assert.equal(deriveNodeDisplayTitle(byId.get('file-rf')), 'rf-name.csv');
  assert.equal(deriveNodeDisplayTitle(byId.get('file-attach')), 'attach.txt');
  assert.equal(deriveNodeDisplayTitle(byId.get('file-question')), 'Heading');
  assert.equal(deriveNodeDisplayTitle(byId.get('file-path')), 'only-path.parquet');
  assert.equal(deriveNodeDisplayTitle(byId.get('file-empty'), { fallback: '未命名引用资料' }), '未命名引用资料');
  assert.equal(deriveNodeDisplayTitle(byId.get('link-title')), 'PubMed Study');
  assert.equal(deriveNodeDisplayTitle(byId.get('link-url')), 'https://example.org/paper');
  assert.equal(deriveNodeDisplayTitle(byId.get('link-empty'), { fallback: '链接' }), '链接');
  assert.equal(deriveNodeDisplayTitle(byId.get('thought-summary')), '总结摘要标题');
  assert.equal(deriveNodeDisplayTitle(byId.get('thought-resp')), 'thought-resp');
  assert.equal(deriveNodeDisplayTitle(byId.get('thought-resp'), { includeResponse: true }), '仅回答正文内容');
  assert.equal(deriveNodeDisplayTitle(undefined, { fallback: 'missing-id' }), 'missing-id');

  const short = deriveNodeDisplayTitle(byId.get('thought-long'), { maxLength: 26 });
  assert.equal(short.length, 26);
  assert.ok(short.endsWith('…'));
});

test('Slice 5: CanvasSemanticContexts exposes stable topology & carried ancestors snapshots and wires ThoughtNodeCard + CanvasRightDrawer', async () => {
  const harness = await loadTsxHarness<{
    runContextChecks: () => {
      sameFallbackTopology: boolean;
      differentAfterEdgeMutation: boolean;
      providedMatched: boolean;
      carriedPaths: string[];
      cardHasVerifiedCitation: boolean;
      drawerHasVerifiedCitation: boolean;
    };
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'canvas-semantic-topology-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';
      import { buildCanvasContextTopology } from '../lib/canvas-context-topology.ts';
      import { computePremiseDriftMap } from '../lib/premise-drift.ts';
      import {
        CanvasSemanticContextsProvider,
        useCanvasTopology,
        useCarriedSessionAncestors,
      } from '../canvas/CanvasSemanticContexts.tsx';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';

      export function runContextChecks() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'src-file',
              position: { x: 0, y: 0 },
              data: {
                stepKind: 'file',
                question: 'cohort.csv',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'data/cohort.csv',
                workspacePathStatus: 'matched',
                fileVersion: 'v1',
              },
            },
            {
              id: 'parent',
              position: { x: 200, y: 0 },
              data: {
                kind: 'thought',
                question: 'Parent',
                response: 'Read cohort',
                dshTurnState: 'completed',
                toolReadReceipt: {
                  version: 1,
                  sessionId: 's1',
                  extractedAt: '2026-12-02T00:00:00Z',
                  entries: [{ id: 'r1', kind: 'file-read', tool: 'read', path: 'data/cohort.csv', status: 'ok' }],
                },
                turnProvenance: {
                  version: 1,
                  capturedAt: '2026-12-02T00:00:00Z',
                  strategyKind: 'create',
                  nodes: [],
                  materials: [],
                  inlineWorkspaceMentions: [],
                  shortCodeIndex: [{ code: 'S1', kind: 'source', nodeId: 'src-file', label: 'cohort.csv', workspacePath: 'data/cohort.csv' }],
                },
              },
            },
            {
              id: 'child',
              position: { x: 400, y: 0 },
              data: {
                kind: 'thought',
                question: 'Child follow-up',
                response: 'Confirmed via [S1].',
                dshTurnState: 'completed',
                turnProvenance: {
                  version: 1,
                  capturedAt: '2026-12-02T00:01:00Z',
                  strategyKind: 'continue',
                  carryParentNodeId: 'parent',
                  nodes: [],
                  materials: [],
                  inlineWorkspaceMentions: [],
                  shortCodeIndex: [{ code: 'S1', kind: 'source', nodeId: 'src-file', label: 'cohort.csv', workspacePath: 'data/cohort.csv' }],
                },
              },
            },
          ],
          edges: [
            { id: 'e-file', source: 'src-file', target: 'parent', data: { isCrossLink: true } },
            { id: 'e-carry', source: 'parent', target: 'child', data: { contextPassMode: 'session-carry' } },
          ],
        })!;

        useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges, readOnly: false, recordPresentation: false, switchingProject: false });

        const seenTopologies: unknown[] = [];
        let capturedCarriedPaths: string[] = [];
        function Probe({ captureCarried }: { captureCarried?: boolean }) {
          const topo = useCanvasTopology();
          seenTopologies.push(topo);
          const carried = useCarriedSessionAncestors('child');
          if (captureCarried) {
            capturedCarriedPaths = carried.receipts.flatMap(r => r.entries.map(e => e.path ?? ''));
          }
          return React.createElement('div');
        }

        renderToStaticMarkup(React.createElement(Probe));
        renderToStaticMarkup(React.createElement(Probe));
        const sameFallbackTopology = seenTopologies[0] === seenTopologies[1];

        useWorkbench.setState({ edges: [...graph.edges] });
        renderToStaticMarkup(React.createElement(Probe));
        const differentAfterEdgeMutation = seenTopologies[1] !== seenTopologies[2];

        useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges });
        const providedTopo = buildCanvasContextTopology(graph.nodes, graph.edges);
        const driftMap = computePremiseDriftMap(graph.nodes, graph.edges, providedTopo);
        const childNode = graph.nodes.find(n => n.id === 'child')!;

        seenTopologies.length = 0;
        const cardHtml = renderToStaticMarkup(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(
              CanvasSemanticContextsProvider,
              { topology: providedTopo, semanticLineage: null, premiseDriftMap: driftMap },
              React.createElement(Probe, { captureCarried: true }),
              React.createElement(ThoughtNodeCard as never, { id: 'child', data: childNode.data, selected: false } as never),
            ),
          ),
        );

        const drawerHtml = renderToStaticMarkup(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(
              CanvasSemanticContextsProvider,
              { topology: providedTopo, semanticLineage: null, premiseDriftMap: driftMap },
              React.createElement(CanvasRightDrawer as never, {
                node: childNode,
                open: true,
                onClose: () => {},
                readOnly: false,
                selectedCount: 1,
                onSelectNode: () => {},
              } as never),
            ),
          ),
        );

        return {
          sameFallbackTopology,
          differentAfterEdgeMutation,
          providedMatched: seenTopologies[0] === providedTopo,
          carriedPaths: capturedCarriedPaths,
          cardHasVerifiedCitation: cardHtml.includes('data-citation-target-path="data/cohort.csv"'),
          drawerHasVerifiedCitation: drawerHtml.includes('data-citation-target-path="data/cohort.csv"'),
        };
      }
    `,
  });

  try {
    const result = harness.exports.runContextChecks();
    assert.equal(result.sameFallbackTopology, true);
    assert.equal(result.differentAfterEdgeMutation, true);
    assert.equal(result.providedMatched, true);
    assert.deepEqual(result.carriedPaths, ['data/cohort.csv']);
    assert.equal(result.cardHasVerifiedCitation, true);
    assert.equal(result.drawerHasVerifiedCitation, true);
  } finally {
    await harness.dispose();
  }
});
