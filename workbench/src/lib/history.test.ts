import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canRedo,
  canUndo,
  emptyHistory,
  recordHistory,
  redoHistory,
  undoHistory,
} from './history.ts';
import { corpusGraph } from './corpus.ts';

const graph = corpusGraph('three-node');
const one = { nodes: graph.nodes, edges: graph.edges };
const two = {
  nodes: graph.nodes.map((node) => node.id === 'ev-norbergenin' ? { ...node, position: { x: 40, y: 40 } } : node),
  edges: graph.edges,
};

test('record then undo restores the pre-action snapshot', () => {
  const recorded = recordHistory(emptyHistory(), one);
  assert.equal(canUndo(recorded), true);
  assert.equal(canRedo(recorded), false);
  const undone = undoHistory(recorded, two);
  assert.deepEqual(undone.restore, one);
  assert.equal(canUndo(undone.history), false);
  assert.equal(canRedo(undone.history), true);
  const redone = redoHistory(undone.history, one);
  assert.deepEqual(redone.restore, two);
  assert.equal(canRedo(redone.history), false);
});

test('recording a new action discards the redo path', () => {
  const recorded = recordHistory(emptyHistory(), one);
  const undone = undoHistory(recorded, two);
  const fresh = recordHistory(undone.history, one);
  assert.equal(canRedo(fresh), false);
});

test('history is bounded', () => {
  let history = emptyHistory();
  for (let index = 0; index < 80; index += 1) history = recordHistory(history, one, 50);
  assert.equal(history.undoStack.length, 50);
});

test('undo and redo on an empty stack are no-ops', () => {
  assert.deepEqual(undoHistory(emptyHistory(), one).restore, null);
  assert.deepEqual(redoHistory(emptyHistory(), one).restore, null);
});
