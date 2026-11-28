import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useWorkbench } from '../store.ts';
import { corpusGraph } from './corpus.ts';
import { nodeRect } from './graph.ts';
import type { WorkbenchNode } from './model.ts';

test('request creation, batch creation and connected copies keep existing canvas positions', (t) => {
  const [sample] = corpusGraph('three-node').nodes;
  const parent = { ...sample, id: 'parent', position: { x: 100, y: 80 }, width: 520, height: 180 };
  const first = { ...parent, id: 'first', position: { x: 100, y: 360 } };
  const edge = { id: 'existing', source: parent.id, target: first.id, data: {} };
  const previous = useWorkbench.getState();
  t.after(() => useWorkbench.setState(previous));
  // Project files need not list parents before children.
  useWorkbench.setState({ nodes: [first, parent], edges: [edge] });

  const checkAdded = (before: WorkbenchNode[], ids: string[]) => {
    const nodes = useWorkbench.getState().nodes;
    assert.deepEqual(nodes.slice(0, before.length).map((node) => node.position), before.map((node) => node.position));
    const added = ids.map((id) => {
      const node = nodes.find((entry) => entry.id === id);
      assert.ok(node);
      const box = nodeRect(node);
      for (const other of nodes.filter((entry) => entry.id !== id)) {
        const rect = nodeRect(other);
        assert.ok(box.x >= rect.x + rect.width || rect.x >= box.x + box.width
          || box.y >= rect.y + rect.height || rect.y >= box.y + box.height, `${id} overlaps ${other.id}`);
      }
      return node;
    });
    return added;
  };

  const request = useWorkbench.getState().createRequestNode('Follow-up', { fromNodeId: parent.id });
  const [seated] = checkAdded([first, parent], [request]);
  assert.ok(seated.position.x >= parent.position.x + parent.width);
  assert.ok(useWorkbench.getState().edges.some((item) => item.source === parent.id && item.target === request));

  const beforeReplay = useWorkbench.getState();
  const replay = beforeReplay.createRequestNode('Replay', { fromNodeId: parent.id, replayOf: parent.id });
  const [replayed] = checkAdded(beforeReplay.nodes, [replay]);
  assert.equal(replayed.data.replayOf, parent.id);
  assert.deepEqual(useWorkbench.getState().edges, beforeReplay.edges);

  const beforeBatch = useWorkbench.getState().nodes;
  const batch = useWorkbench.getState().createRequestBatch([{ question: 'First draft' }, { question: 'Second draft' }]);
  const [a, b] = checkAdded(beforeBatch, batch);
  assert.ok(a.position.x < b.position.x);
  assert.equal(a.position.y, b.position.y);

  const beforeCopy = useWorkbench.getState().nodes;
  useWorkbench.getState().duplicateNodes([parent.id, first.id]);
  const copies = useWorkbench.getState().selectedIds;
  assert.equal(copies.length, 2);
  const [childCopy, parentCopy] = checkAdded(beforeCopy, copies);
  assert.ok(childCopy.position.x >= parentCopy.position.x + parent.width);
  assert.ok(useWorkbench.getState().edges.some((item) => item.source === parentCopy.id && item.target === childCopy.id));
});

test('copying a frame and its members carries the selected arrangement to a free seat', (t) => {
  const { nodes, edges } = corpusGraph('frames');
  const outside = { ...nodes[2], id: 'outside', position: { x: 0, y: -400 }, height: 180 };
  const parents = [...edges, { id: 'outside-edge', source: outside.id, target: 'n-left', data: {} }];
  const original = [...nodes, outside];
  const previous = useWorkbench.getState();
  t.after(() => useWorkbench.setState(previous));
  useWorkbench.setState({ nodes: original, edges: parents });

  useWorkbench.getState().duplicateNodes(['f-left', 'n-left', 'n-middle', outside.id]);

  const [frame, left, middle, upstream] = useWorkbench.getState().nodes.slice(original.length);
  assert.ok(frame.position.x > 1940, 'the copied frame clears the existing canvas');
  assert.deepEqual({ x: left.position.x - frame.position.x, y: left.position.y - frame.position.y }, { x: 80, y: 100 });
  assert.deepEqual({ x: middle.position.x - frame.position.x, y: middle.position.y - frame.position.y }, { x: 680, y: 100 });
  assert.equal(left.position.y - upstream.position.y, 500, 'the continuation from outside the frame stays below its parent');
  assert.deepEqual(useWorkbench.getState().nodes.slice(0, original.length), original);
});
