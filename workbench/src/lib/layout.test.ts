import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORPORA, corpusGraph } from './corpus.ts';
import { autoLayout, graphBounds, placeNewNodes } from './layout.ts';
import { nodeRect } from './graph.ts';
import { isContentKind, isStructuralEdge, type WorkbenchEdge } from './model.ts';

function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

test('a chain lays out left-to-right without overlaps', () => {
  const graph = corpusGraph('imported-session');
  const laid = autoLayout(graph.nodes, graph.edges);
  const chain = ['i-1', 'i-2', 'i-3', 'i-4', 'i-5', 'i-6', 'i-7', 'i-8']
    .map((id) => laid.find((node) => node.id === id));
  for (let index = 1; index < chain.length; index += 1) {
    const previous = chain[index - 1];
    const current = chain[index];
    assert.ok(previous && current);
    assert.ok(current.position.x >= previous.position.x + nodeRect(previous).width, `${current.id} should sit to the right of ${previous.id}`);
    assert.equal(current.position.y, previous.position.y, `${current.id} should continue on the same row as ${previous.id}`);
    assert.equal(overlaps(nodeRect(previous), nodeRect(current)), false, `${previous.id} overlaps ${current.id}`);
  }
});

test('content and frames keep their hand-placed positions', () => {
  const graph = corpusGraph('frames');
  const before = new Map(graph.nodes.map((node) => [node.id, node.position]));
  const laid = autoLayout(graph.nodes, graph.edges);
  for (const node of laid) {
    if (node.data.kind === 'frame' || node.data.kind === 'note') {
      assert.deepEqual(node.position, before.get(node.id), `${node.id} must not move`);
    }
  }
});

test('a merge sits to the right of every structural parent', () => {
  const graph = corpusGraph('multi-branch');
  const laid = autoLayout(graph.nodes, graph.edges);
  const byId = new Map(laid.map((node) => [node.id, node]));
  const merge = byId.get('n-merge');
  assert.ok(merge);
  for (const parentId of ['n-a', 'n-b', 'n-c']) {
    const parent = byId.get(parentId);
    assert.ok(parent);
    assert.ok(
      merge.position.x >= parent.position.x + nodeRect(parent).width,
      `${parentId} must clear the merge horizontally`,
    );
  }
});

test('sibling and explore branches stack vertically in the column right of their root', () => {
  const graph = corpusGraph('multi-branch');
  const laid = autoLayout(graph.nodes, graph.edges);
  const byId = new Map(laid.map((node) => [node.id, node]));
  const root = byId.get('n-root');
  const a = byId.get('n-a');
  const b = byId.get('n-b');
  const c = byId.get('n-c');
  assert.ok(root && a && b && c);
  assert.ok(a.position.x >= root.position.x + nodeRect(root).width);
  assert.equal(a.position.x, b.position.x);
  assert.equal(b.position.x, c.position.x);
  assert.equal(a.position.y, root.position.y);
  assert.ok(b.position.y > a.position.y);
  assert.ok(c.position.y > b.position.y);
});

test('a follow-up shifts down past an occupied seat in the right column and leaves hand-placed nodes untouched', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const parent = { ...sample, id: 'parent', position: { x: 100, y: 80 }, width: 408, height: 180 };
  const blocker = { ...sample, id: 'blocker', position: { x: 604, y: 80 }, width: 408, height: 220 };
  const followup = {
    ...sample,
    id: 'followup',
    position: { x: 0, y: 0 },
    width: 408,
    data: { ...sample.data, response: '', researchPending: true },
  };
  const input = [parent, blocker, followup];
  const placed = placeNewNodes(input, [{ id: 'continuation', source: parent.id, target: followup.id, data: {} }], [followup.id]);

  assert.deepEqual(placed.slice(0, 2).map((node) => node.position), [
    { x: 100, y: 80 }, { x: 604, y: 80 },
  ]);
  assert.equal(placed[2].position.x, 604);
  assert.ok(placed[2].position.y >= blocker.position.y + blocker.height + 28);
  assert.deepEqual(followup.position, { x: 0, y: 0 });
});

test('a merge clears every parent horizontally even when supplied before one of its parents', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const card = (id: string, x: number, y: number) => ({ ...sample, id, position: { x, y }, width: 408, height: 180 });
  const nodes = [card('parent', 100, 80), card('first', 604, 80), card('merge', 0, 0), card('other-parent', 0, 0)];
  const edges: WorkbenchEdge[] = [
    { id: 'first-edge', source: 'parent', target: 'first', data: {} },
    { id: 'merge-first', source: 'parent', target: 'merge', data: {} },
    { id: 'other-edge', source: 'parent', target: 'other-parent', data: { isBranchFromSelection: true } },
    { id: 'merge-other', source: 'other-parent', target: 'merge', data: {} },
  ];
  const placed = placeNewNodes(nodes, edges, ['merge', 'other-parent']);

  assert.equal(placed[3].position.x, 604);
  assert.ok(placed[3].position.y >= placed[1].position.y + 180);
  assert.ok(placed[2].position.x >= placed[3].position.x + 408);
  assert.deepEqual(placed.slice(0, 2), nodes.slice(0, 2));
});

test('a follow-up clears the rendered width of a wide parent card horizontally', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const parent = { ...sample, id: 'parent', position: { x: 40, y: 40 } };
  const child = { ...sample, id: 'follow-up', position: { x: 0, y: 0 } };
  const sizes = new WeakMap([[parent.data, { width: 640, height: 320 }]]);
  const placed = placeNewNodes([parent, child], [
    { id: 'follow-up-edge', source: parent.id, target: child.id, data: {} },
  ], [child.id], sizes);

  assert.equal(placed[1].position.y, 40);
  assert.ok(placed[1].position.x >= 40 + 640 + 96);
  assert.deepEqual(placed[0].position, { x: 40, y: 40 });
});

test('a mixed merge clears a file that sits further right than its thought parent', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const parent = { ...sample, id: 'parent', position: { x: 40, y: 40 }, width: 408, height: 180 };
  const file = { ...sample, id: 'file', position: { x: 760, y: 320 }, width: 360, height: 240, data: { ...sample.data, kind: 'file' as const } };
  const child = { ...sample, id: 'merge', position: { x: 0, y: 0 }, width: 408 };
  const placed = placeNewNodes([parent, file, child], [
    { id: 'thought-edge', source: parent.id, target: child.id, data: {} },
    { id: 'file-edge', source: file.id, target: child.id, data: {} },
  ], [child.id]);

  assert.ok(placed[2].position.x >= file.position.x + file.width + 96);
});

test('re-seating corpus leaves preserves positions, left-to-right direction and clear space', (t) => {
  let checked = 0;
  for (const { id } of CORPORA) {
    const { nodes, edges } = corpusGraph(id);
    const structural = edges.filter(isStructuralEdge);
    const leaves = nodes.filter((node) =>
      node.data.kind === 'thought' && structural.some((edge) => edge.target === node.id)
      && !structural.some((edge) => edge.source === node.id));
    for (const leaf of leaves.slice(0, 6)) {
      const rest = nodes.filter((node) => node.id !== leaf.id);
      const before = rest.map((node) => ({ ...node.position }));
      const placed = placeNewNodes([...rest, { ...leaf, position: { x: 0, y: 0 } }], edges, [leaf.id]);
      const seat = placed[rest.length];
      const label = `${id}/${leaf.id}`;
      assert.deepEqual(placed.slice(0, -1).map((node) => node.position), before, `${label} moved another node`);
      for (const node of rest) {
        if (node.data.kind === 'frame') continue;
        const parent = structural.find((edge) => edge.source === node.id && edge.target === leaf.id);
        if (parent !== undefined && !isContentKind(node.data.kind)) {
          const rect = nodeRect(node);
          assert.ok(seat.position.x >= rect.x + rect.width, `${label} sits left of ${node.id}`);
        }
        if (!node.data.isCollapsed) assert.equal(overlaps(nodeRect(seat), nodeRect(node)), false, `${label} overlaps ${node.id}`);
      }
      checked += 1;
    }
  }
  assert.ok(checked > 0, 'the corpus contains connected leaves');
  t.diagnostic(`Re-seated ${checked} leaves across ${CORPORA.length} corpora`);
});

test('graphBounds covers every non-frame node', () => {
  const graph = corpusGraph('three-node');
  const bounds = graphBounds(graph.nodes);
  assert.ok(bounds);
  for (const node of graph.nodes.filter((entry) => entry.data.kind !== 'frame')) {
    const rect = nodeRect(node);
    assert.ok(rect.x >= bounds.x);
    assert.ok(rect.y >= bounds.y);
    assert.ok(rect.x + rect.width <= bounds.x + bounds.width + 0.001);
    assert.ok(rect.y + rect.height <= bounds.y + bounds.height + 0.001);
  }
});

test('autoLayout untangles strictly overlapping file cards while keeping non-overlapping content fixed', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const fileA = {
    ...sample,
    id: 'file-a',
    position: { x: 100, y: 100 },
    width: 360,
    height: 320,
    data: { ...sample.data, kind: 'file' as const },
  };
  const fileB = {
    ...sample,
    id: 'file-b',
    position: { x: 136, y: 128 },
    width: 360,
    height: 320,
    data: { ...sample.data, kind: 'file' as const },
  };
  const untouchedNote = {
    ...sample,
    id: 'note-far',
    position: { x: 900, y: 80 },
    width: 360,
    height: 220,
    data: { ...sample.data, kind: 'note' as const },
  };
  const laid = autoLayout([fileA, fileB, untouchedNote], []);
  const outA = laid.find((n) => n.id === 'file-a')!;
  const outB = laid.find((n) => n.id === 'file-b')!;
  const outNote = laid.find((n) => n.id === 'note-far')!;

  assert.deepEqual(outA.position, { x: 100, y: 100 }, 'top overlapping card anchors in place');
  assert.equal(overlaps(nodeRect(outA), nodeRect(outB)), false, 'colliding file cards must no longer overlap');
  assert.ok(outB.position.y >= outA.position.y + 320, 'lower colliding card shifts cleanly below upper card');
  assert.deepEqual(outNote.position, { x: 900, y: 80 }, 'non-overlapping content card must keep its position');

  // Unanchored thought root must not be placed on top of material cards near x=0..500
  const thoughtRoot = {
    ...sample,
    id: 'thought-root',
    position: { x: 40, y: 40 },
    width: 408,
    height: 220,
    data: { ...sample.data, kind: 'thought' as const },
  };
  const laidWithThought = autoLayout([fileA, fileB, thoughtRoot], []);
  const outThought = laidWithThought.find((n) => n.id === 'thought-root')!;
  const outFileA = laidWithThought.find((n) => n.id === 'file-a')!;
  assert.equal(overlaps(nodeRect(outThought), nodeRect(outFileA)), false, 'thought root must clear material cards');
});
