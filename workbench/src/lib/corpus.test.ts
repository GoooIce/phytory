import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORPORA, DEFAULT_CORPUS, corpusGraph, isCorpusId } from './corpus.ts';
import { edgeKind, nodeFinding } from './model.ts';
import type { EvidenceRecord } from './evidence/types.ts';

test('every corpus id resolves and has valid wiring', () => {
  for (const definition of CORPORA) {
    const graph = corpusGraph(definition.id);
    const ids = new Set(graph.nodes.map((node) => node.id));
    assert.equal(ids.size, graph.nodes.length, `${definition.id}: duplicate node ids`);
    for (const edge of graph.edges) {
      assert.ok(ids.has(edge.source), `${definition.id}: missing source ${edge.source}`);
      assert.ok(ids.has(edge.target), `${definition.id}: missing target ${edge.target}`);
      assert.notEqual(edge.source, edge.target, `${definition.id}: self edge`);
    }
    assert.equal(graph.corpusId, definition.id);
  }
});

test('the parity corpus covers four node types, edges, frames and 20 modules', () => {
  const graph = corpusGraph('parity');
  const kinds = new Set(graph.nodes.map((node) => node.data.kind));
  for (const kind of ['thought', 'note', 'file', 'link', 'frame', 'prompt', 'human']) {
    assert.equal(kinds.has(kind as any), true, `missing ${kind}`);
  }
  assert.equal(graph.nodes.filter((node) => node.id.startsWith('m-')).length, 20);
  assert.equal(graph.nodes.filter((node) => node.data.kind === 'frame').length, 2);
  const edgeKinds = new Set(graph.edges.map(edgeKind));
  assert.equal(edgeKinds.has('structural'), true);
  assert.equal(edgeKinds.has('reference'), true);
  assert.equal(edgeKinds.has('watch'), true);
});

test('every evidence-bearing fixture carries a finding and a fixture marker', () => {
  for (const definition of CORPORA) {
    const graph = corpusGraph(definition.id);
    for (const node of graph.nodes) {
      if (node.data.evidence === null) continue;
      if (definition.id === 'evidence-kinds') {
        assert.equal(node.data.evidence.fixture, node.data.record?.fixture === true, `${node.id} fixture marker follows its record`);
      } else {
        assert.equal(node.data.evidence.fixture, true, `${definition.id}/${node.id} must be a fixture`);
      }
      assert.ok(nodeFinding(node.data).length > 0);
    }
  }
});

test('the evidence-kinds corpus covers every kind and all four statistics', () => {
  const graph = corpusGraph('evidence-kinds');
  const records = graph.nodes
    .map((node) => node.data.record)
    .filter((record): record is EvidenceRecord => record !== null && record !== undefined);
  const kinds = new Set(records.map((record) => record.kind));
  for (const kind of ['evidence_bundle', 'entity_relations', 'entity_neighborhood', 'module_stability', 'tool_result']) {
    assert.equal(kinds.has(kind as any), true, `missing record kind ${kind}`);
  }
  const stats = new Set(records.map((record) => record.stats?.statName).filter(Boolean));
  for (const stat of ['spearman_rho', 'lmm_beta', 'kme', 'bootstrap_indirect']) {
    assert.equal(stats.has(stat as any), true, `missing stat ${stat}`);
  }
  assert.equal(records.some((record) => record.fixture === true), true, 'has a fixture record');
  assert.equal(records.some((record) => record.fixture !== true), true, 'has a live/imported record');
  assert.equal(graph.nodes.filter((node) => node.data.validationRecord?.state === 'failed').length, 1, 'has a failed-only node');
});

test('perf-50 truly has 50 nodes and 49 edges', () => {
  const graph = corpusGraph('perf-50');
  assert.equal(graph.nodes.length, 50);
  assert.equal(graph.edges.length, 49);
});

test('perf-200 truly has 200 nodes and 199 edges', () => {
  const graph = corpusGraph('perf-200');
  assert.equal(graph.nodes.length, 200);
  assert.equal(graph.edges.length, 199);
  assert.equal(new Set(graph.nodes.map((node) => node.id)).size, 200);
});

test('imported-session marks imported turns, and twenty-modules has twenty modules', () => {
  const imported = corpusGraph('imported-session');
  assert.equal(imported.nodes.filter((node) => node.data.importSource).length, 8);
  const modules = corpusGraph('twenty-modules');
  assert.equal(modules.nodes.filter((node) => node.id.startsWith('m-')).length, 20);
});

test('corpus ids reject unknown values and keep the default', () => {
  assert.equal(isCorpusId(DEFAULT_CORPUS), true);
  assert.equal(isCorpusId('nope'), false);
  assert.equal(corpusGraph('nope').corpusId, DEFAULT_CORPUS);
});
