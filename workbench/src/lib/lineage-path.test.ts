import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph } from './model.ts';
import {
  collectDraftContextHighlight,
  collectLineagePath,
  collectSemanticLineagePath,
  draftContextHighlightToSemanticLineage,
  isDerivationEdge,
  resolveSemanticEdgeRole,
  resolveSemanticNodeRole,
} from './lineage-path.ts';

test('collectLineagePath collects both ancestors and descendants while excluding unrelated branches', () => {
  const edges = [
    { id: 'e1', source: 'pdf', target: 'excerpt' },
    { id: 'e2', source: 'excerpt', target: 'q1' },
    { id: 'e3', source: 'q1', target: 'q2' },
    { id: 'e4', source: 'other-root', target: 'other-leaf' },
    { id: 'e5', source: 'pdf', target: 'sibling-excerpt' },
  ];
  const lineage = collectLineagePath('q1', edges);
  assert.deepEqual([...lineage.nodeIds].sort(), ['excerpt', 'pdf', 'q1', 'q2']);
  assert.deepEqual([...lineage.edgeIds].sort(), ['e1', 'e2', 'e3']);
});

test('collectLineagePath returns empty sets when no node is selected', () => {
  const lineage = collectLineagePath(null, [{ id: 'e1', source: 'a', target: 'b' }]);
  assert.equal(lineage.nodeIds.size, 0);
  assert.equal(lineage.edgeIds.size, 0);
});

test('isDerivationEdge detects excerpt source links and explicit derivation kind', () => {
  const nodes = [
    { id: 'pdf', data: {} as never },
    { id: 'clip', data: { researchExcerpt: { sourceNodeId: 'pdf' } } as never },
    { id: 'q1', data: {} as never },
  ];
  assert.equal(isDerivationEdge({ source: 'pdf', target: 'clip', data: {} }, nodes), true);
  assert.equal(isDerivationEdge({ source: 'clip', target: 'q1', data: {} }, nodes), false);
  assert.equal(isDerivationEdge({ source: 'pdf', target: 'q1', data: { kind: 'derivation' } }, nodes), true);
});

test('collectSemanticLineagePath separates sessionCarry, citedInput (stopping at output-citation cuts), and driftImpact subgraphs safely on cycles', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'far-ancestor', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '截断之外的更早祖先' } },
      { id: 'carry-root', position: { x: 0, y: 80 }, data: { kind: 'thought', question: '延续起点' } },
      { id: 'carry-parent', position: { x: 160, y: 80 }, data: { kind: 'thought', question: '延续父节点' } },
      { id: 'cited-ancestor', position: { x: 0, y: 200 }, data: { kind: 'thought', question: '被引用节点的祖先（不应点亮）' } },
      { id: 'cited-peer', position: { x: 160, y: 200 }, data: { kind: 'thought', question: '直接输出引用节点' } },
      { id: 'ref-file', position: { x: 0, y: 300 }, data: { kind: 'file', question: 'protocol.pdf' } },
      {
        id: 'ref-excerpt',
        position: { x: 160, y: 300 },
        data: { kind: 'note', question: '摘要摘录', researchExcerpt: { kind: 'pdf-text', sourceNodeId: 'ref-file' } },
      },
      { id: 'focal', position: { x: 340, y: 160 }, data: { kind: 'thought', question: '聚焦节点' } },
      { id: 'down-1', position: { x: 520, y: 120 }, data: { kind: 'thought', question: '下游延续子节点' } },
      { id: 'down-2', position: { x: 700, y: 120 }, data: { kind: 'thought', question: '下游输出引用孙节点' } },
      { id: 'replay-sibling', position: { x: 340, y: 320 }, data: { kind: 'thought', question: '对照重跑兄弟（非上下文边）', replayOf: 'focal' } },
    ],
    edges: [
      // Output-citation cut before carry-root must stop sessionCarry walk!
      { id: 'e-far-cut', source: 'far-ancestor', target: 'carry-root', data: { contextPassMode: 'output-citation' } },
      { id: 'e-carry-1', source: 'carry-root', target: 'carry-parent', data: { contextPassMode: 'session-carry' } },
      { id: 'e-carry-2', source: 'carry-parent', target: 'focal', data: { contextPassMode: 'session-carry' } },
      // Output-citation peer has its own ancestor that MUST NOT bleed into citedInput or sessionCarry!
      { id: 'e-cited-anc', source: 'cited-ancestor', target: 'cited-peer', data: { contextPassMode: 'session-carry' } },
      { id: 'e-cited-peer', source: 'cited-peer', target: 'focal', data: { contextPassMode: 'output-citation' } },
      // Excerpt + derivation source
      { id: 'e-deriv', source: 'ref-file', target: 'ref-excerpt', data: { kind: 'derivation' } },
      { id: 'e-exc', source: 'ref-excerpt', target: 'focal', data: { contextPassMode: 'output-citation' } },
      // Downstream drift impact (both session-carry & output-citation + cycle back-edge)
      { id: 'e-down-1', source: 'focal', target: 'down-1', data: { contextPassMode: 'session-carry' } },
      { id: 'e-down-2', source: 'down-1', target: 'down-2', data: { contextPassMode: 'output-citation' } },
      { id: 'e-cycle', source: 'down-2', target: 'down-1', data: { contextPassMode: 'output-citation' } },
      // Provenance edge must be excluded from drift impact
      { id: 'e-prov', source: 'focal', target: 'replay-sibling', data: { isEvidenceLineage: true, edgeRole: 'provenance', supersedesNodeId: 'focal' } },
    ],
  })!;

  const semantic = collectSemanticLineagePath('focal', graph.nodes, graph.edges);
  assert.equal(semantic.focalNodeId, 'focal');
  assert.deepEqual([...semantic.sessionCarryNodeIds].sort(), ['carry-parent', 'carry-root']);
  assert.deepEqual([...semantic.sessionCarryEdgeIds].sort(), ['e-carry-1', 'e-carry-2']);

  assert.deepEqual([...semantic.citedInputNodeIds].sort(), ['cited-peer', 'ref-excerpt', 'ref-file']);
  assert.deepEqual([...semantic.citedInputEdgeIds].sort(), ['e-cited-peer', 'e-deriv', 'e-exc']);

  assert.deepEqual([...semantic.driftImpactNodeIds].sort(), ['down-1', 'down-2']);
  assert.deepEqual([...semantic.driftImpactEdgeIds].sort(), ['e-cycle', 'e-down-1', 'e-down-2']);

  // Neither far-ancestor (beyond output-citation cut), cited-ancestor, nor provenance replay-sibling may leak
  assert.equal(semantic.nodeIds.has('far-ancestor'), false);
  assert.equal(semantic.nodeIds.has('cited-ancestor'), false);
  assert.equal(semantic.nodeIds.has('replay-sibling'), false);
  assert.equal(semantic.nodeIds.has('focal'), true);
});

test('collectDraftContextHighlight respects output-citation single-node boundary for unsent drafts', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'p0', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'p0' } },
      { id: 'p1', position: { x: 100, y: 0 }, data: { kind: 'thought', question: 'p1' } },
      { id: 'c0', position: { x: 0, y: 120 }, data: { kind: 'thought', question: 'c0（不应高亮）' } },
      { id: 'c1', position: { x: 100, y: 120 }, data: { kind: 'thought', question: 'c1' } },
      {
        id: 'draft-node',
        position: { x: 240, y: 60 },
        data: {
          kind: 'thought',
          question: '草稿追问',
          dshTurnState: 'draft',
          questionDraft: {
            version: 1,
            requestId: 'draft-node',
            projectId: 'p',
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            question: '草稿追问',
            intent: 'branch',
            sourceNodeIds: ['p1', 'c1'],
            branchParentNodeId: 'p1',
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
      { id: 'e-p0-p1', source: 'p0', target: 'p1', data: { contextPassMode: 'session-carry' } },
      { id: 'e-p1-draft', source: 'p1', target: 'draft-node', data: { contextPassMode: 'session-carry' } },
      { id: 'e-c0-c1', source: 'c0', target: 'c1', data: { contextPassMode: 'session-carry' } },
      { id: 'e-c1-draft', source: 'c1', target: 'draft-node', data: { contextPassMode: 'output-citation' } },
    ],
  })!;

  const draftNode = graph.nodes.find(n => n.id === 'draft-node')!;
  const highlight = collectDraftContextHighlight(draftNode, graph.nodes, graph.edges)!;
  assert.ok(highlight);
  assert.deepEqual([...highlight.nodeIds].sort(), ['c1', 'draft-node', 'p0', 'p1']);
  assert.deepEqual([...highlight.sessionCarryNodeIds].sort(), ['p0', 'p1']);
  assert.deepEqual([...highlight.citedInputNodeIds].sort(), ['c1']);
  assert.equal(highlight.nodeIds.has('c0'), false);

  // Edge sets & focal semantic conversion distinguish session-carry chain vs direct cited inputs
  assert.equal(highlight.focalNodeId, 'draft-node');
  assert.deepEqual([...highlight.sessionCarryEdgeIds].sort(), ['e-p0-p1', 'e-p1-draft']);
  assert.deepEqual([...highlight.citedInputEdgeIds].sort(), ['e-c1-draft']);
  assert.deepEqual([...highlight.edgeIds].sort(), ['e-c1-draft', 'e-p0-p1', 'e-p1-draft']);
  assert.equal(highlight.edgeIds.has('e-c0-c1'), false);

  const asLineage = draftContextHighlightToSemanticLineage(highlight);
  assert.equal(asLineage.focalNodeId, 'draft-node');
  assert.equal(resolveSemanticNodeRole(asLineage, 'p0'), 'session-carry');
  assert.equal(resolveSemanticNodeRole(asLineage, 'p1'), 'session-carry');
  assert.equal(resolveSemanticNodeRole(asLineage, 'c1'), 'cited-input');
  assert.equal(resolveSemanticNodeRole(asLineage, 'c0'), null);
  assert.equal(resolveSemanticEdgeRole(asLineage, 'e-p0-p1'), 'session-carry');
  assert.equal(resolveSemanticEdgeRole(asLineage, 'e-p1-draft'), 'session-carry');
  assert.equal(resolveSemanticEdgeRole(asLineage, 'e-c1-draft'), 'cited-input');
  assert.equal(resolveSemanticEdgeRole(asLineage, 'e-c0-c1'), null);
});

