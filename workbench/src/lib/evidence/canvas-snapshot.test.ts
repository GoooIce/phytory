import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpusGraph } from '../corpus.ts';
import { buildCanvasDraft, previewDraft, serializeDraft } from './canvas-snapshot.ts';

const graph = corpusGraph('evidence-kinds');

test('the canvas draft keeps the graph allowlist and one copy of each record', () => {
  const draft = buildCanvasDraft({
    project: { id: 'p1', name: 'P1', kind: 'canvas' },
    nodes: graph.nodes,
    edges: graph.edges,
  });
  assert.equal(draft.graph.nodes.length, 8);
  assert.equal(draft.graph.edges.length, graph.edges.length);
  assert.equal(draft.graph.nodes[0].position, undefined);
  assert.equal(draft.graph.nodes[0].width, undefined);
  assert.equal(draft.graph.nodes[0].evidenceId, 'rec-w2-bundle');
  assert.equal(draft.evidence.length, 7, 'the failed-only node has no record');
  assert.deepEqual(draft.exclusions.includes('attachments'), true);
  assert.deepEqual(draft.redactions.includes('graph.nodes[].position'), true);
  assert.equal(draft.evidence.every((record) => record.__nodeId !== undefined), true);
});

test('serializeDraft drops the join helper before sending', () => {
  const draft = buildCanvasDraft({
    project: { id: 'p1', name: 'P1', kind: 'canvas' },
    nodes: graph.nodes,
    edges: graph.edges,
  });
  const body = serializeDraft(draft).draft;
  assert.equal(body.evidence.some((record) => '__nodeId' in record), false);
  assert.equal(body.evidence[0].id, 'rec-w2-bundle');
  assert.equal(body.evidence[0].validation.state, 'validated');
});

test('preview counts live/fixture/repaired and current-version mismatches', () => {
  const draft = buildCanvasDraft({
    project: { id: 'p1', name: 'P1', kind: 'canvas' },
    nodes: graph.nodes,
    edges: graph.edges,
  });
  const preview = previewDraft(draft, 'ds20991231.0');
  assert.equal(preview.nodeCount, 8);
  assert.equal(preview.edgeCount, graph.edges.length);
  assert.equal(preview.evidenceCount, 7);
  assert.equal(preview.fixtureCount, 2);
  assert.equal(preview.repairedCount, 1);
  assert.equal(preview.citableCount, 5);
  assert.equal(preview.staleCount, 7, 'every record pin differs from the fake current version');
  assert.ok(preview.exclusions.length > 0);
});
