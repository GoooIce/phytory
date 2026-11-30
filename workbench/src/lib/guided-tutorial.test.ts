import test from 'node:test';
import assert from 'node:assert';
import { GUIDED_TUTORIAL_STEPS, buildGuidedTutorialGraph } from './guided-tutorial.ts';

test('guided tutorial steps have 4 valid items', () => {
  assert.strictEqual(GUIDED_TUTORIAL_STEPS.length, 4);
  for (const step of GUIDED_TUTORIAL_STEPS) {
    assert.ok(step.id);
    assert.ok(step.title);
    assert.ok(step.landmarkNodeId);
    assert.ok(step.description);
  }
});

test('buildGuidedTutorialGraph produces valid wiring and zero banned domain words', () => {
  const graph = buildGuidedTutorialGraph();
  assert.ok(graph.nodes.length >= 8);
  assert.ok(graph.edges.length >= 3);

  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  for (const step of GUIDED_TUTORIAL_STEPS) {
    assert.ok(nodeIds.has(step.landmarkNodeId), `Landmark node ${step.landmarkNodeId} must exist in graph`);
  }

  // Validate edges
  for (const edge of graph.edges) {
    assert.ok(nodeIds.has(edge.sourceId), `Edge source ${edge.sourceId} must exist`);
    assert.ok(nodeIds.has(edge.targetId), `Edge target ${edge.targetId} must exist`);
    assert.notStrictEqual(edge.sourceId, edge.targetId, 'No self edges');
  }

  // Check unique IDs
  assert.strictEqual(nodeIds.size, graph.nodes.length, 'Node IDs must be unique');
  const edgeIds = new Set(graph.edges.map((e) => e.id));
  assert.strictEqual(edgeIds.size, graph.edges.length, 'Edge IDs must be unique');

  // Step 4 composed view check
  const step4Node = graph.nodes.find((n) => n.id === 'tut-node-4-composed');
  assert.ok(step4Node);
  assert.strictEqual(step4Node.data.contentType, 'researchView');
  assert.ok(step4Node.data.canvasResearchView);
  assert.strictEqual(step4Node.data.canvasResearchView.mode, 'static');
  assert.ok(step4Node.data.canvasResearchView.blocks.length >= 2);

  // Banned words check (maize / biology / old HL strings)
  const serialized = JSON.stringify(graph).toLowerCase();
  assert.strictEqual(serialized.includes('maize'), false);
  assert.strictEqual(serialized.includes('/ask-hl'), false);
});
