import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph, encodeGraph } from './model.ts';
import { commitNoteEdit, isNoteReferenced, readNoteVersion } from './canvas-notes.ts';

test('commitNoteEdit edits unreferenced notes in place without bumping version', () => {
  const graph = decodeGraph({
    nodes: [{ id: 'n1', data: { kind: 'note', question: '旧便签' } }],
    edges: [],
  })!;
  assert.equal(isNoteReferenced('n1', graph.nodes, graph.edges), false);
  const res = commitNoteEdit(graph.nodes, graph.edges, 'n1', '新便签内容', '2026-11-26T00:00:00Z');
  assert.equal(res.changed, true);
  assert.equal(res.versionBumped, false);
  assert.equal(res.version, 1);
  assert.equal(res.nodes[0].data.question, '新便签内容');
});

test('commitNoteEdit bumps version and retains history when note is already referenced', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'n1', data: { kind: 'note', question: '原始口径' } },
      { id: 'q1', data: { question: '基于便签提问', response: '回答' } },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'q1', data: { isCrossLink: true } }],
  })!;
  assert.equal(isNoteReferenced('n1', graph.nodes, graph.edges), true);
  const res = commitNoteEdit(graph.nodes, graph.edges, 'n1', '修订后的口径', '2026-11-26T00:00:00Z');
  assert.equal(res.changed, true);
  assert.equal(res.versionBumped, true);
  assert.equal(res.version, 2);
  assert.equal(readNoteVersion(res.nodes[0].data), 2);
  const history = res.nodes[0].data.noteHistory as Array<{ version: number; text: string }>;
  assert.equal(history.length, 1);
  assert.equal(history[0].text, '原始口径');
  const roundTripped = decodeGraph(encodeGraph({ ...graph, nodes: res.nodes }, graph))!;
  assert.equal(readNoteVersion(roundTripped.nodes[0].data), 2);
  assert.equal((roundTripped.nodes[0].data.noteHistory as Array<{ text: string }>)[0].text, '原始口径');
});
