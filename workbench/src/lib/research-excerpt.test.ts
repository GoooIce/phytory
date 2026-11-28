import assert from 'node:assert/strict';
import { test } from 'node:test';
import { corpusGraph } from './corpus.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { emptyHistory } from './history.ts';
import { useWorkbench } from '../store.ts';
import { excerptAnswer } from './research-excerpt.ts';

test('同一回答的两次摘录分别落位，原回答和已有摘录保持位置', () => {
  const graph = corpusGraph('three-node');
  const source = graph.nodes[0];
  source.data.response = '首句。第二句。';
  useWorkbench.setState({ ...graph, source: 'project', projectId: 'excerpt-layout', ready: true, readOnly: false,
    switchingProject: false, projectRecovery: null, history: emptyHistory() });
  const first = excerptAnswer('excerpt-layout', source.id, '首句。');
  const position = useWorkbench.getState().nodes.find(node => node.id === first)!.position;
  const second = excerptAnswer('excerpt-layout', source.id, '第二句。');
  const nodes = useWorkbench.getState().nodes;
  assert.notDeepEqual(nodes.find(node => node.id === second)!.position, position);
  assert.deepEqual(nodes.find(node => node.id === first)!.position, position);
  assert.deepEqual(nodes.find(node => node.id === source.id)!.position, source.position);
});

test('摘录回答原文后，材料和出处在重新打开画布时仍可见', () => {
  const graph = corpusGraph('three-node');
  const source = graph.nodes[0];
  source.data.response = '第一句。原始记录在表 4。末句。';
  useWorkbench.setState({ ...graph, source: 'project', projectId: 'excerpt-test', ready: true, readOnly: false,
    switchingProject: false, projectRecovery: null, history: emptyHistory() });
  const id = excerptAnswer('excerpt-test', source.id, '原始记录在表 4。');
  const state = useWorkbench.getState();
  const base = decodeGraph({ nodes: [], edges: [] });
  assert.ok(base);
  const reopened = decodeGraph(encodeGraph(state, base));
  assert.ok(reopened);
  const excerpt = reopened.nodes.find(node => node.id === id);
  assert.equal(excerpt?.data.question, '原始记录在表 4。');
  assert.deepEqual(excerpt?.data.researchExcerpt, { version: 1, kind: 'answer-text', sourceNodeId: source.id });
  assert.ok(reopened.edges.some(edge => edge.source === source.id && edge.target === id && edge.data.isEvidenceLineage));
  assert.equal(reopened.nodes.find(node => node.id === source.id)?.data.response, source.data.response);
});

test('PDF 材料重新打开画布后仍指向已选择的本机文件', () => {
  const graph = corpusGraph('three-node');
  graph.nodes[0].data.kind = 'file';
  graph.nodes[0].data.researchFile = { version: 1, kind: 'local-pdf', handleId: 'handle-A', name: 'paper.pdf' };
  const base = decodeGraph({ nodes: [], edges: [] });
  assert.ok(base);
  const reopened = decodeGraph(encodeGraph(graph, base));
  assert.deepEqual(reopened?.nodes[0].data.researchFile,
    { version: 1, kind: 'local-pdf', handleId: 'handle-A', name: 'paper.pdf' });
});

test('PDF 框选截图保留页码和所选区域，换版后仍能看到原截图', async () => {
  const { excerptPdfImage } = await import('./research-excerpt.ts');
  const graph = corpusGraph('three-node');
  const source = graph.nodes[0];
  source.data.kind = 'file';
  useWorkbench.setState({ ...graph, source: 'project', projectId: 'pdf-test', ready: true, readOnly: false,
    switchingProject: false, projectRecovery: null, history: emptyHistory() });
  const id = excerptPdfImage('pdf-test', source.id, { filename: 'paper.pdf', page: 6, fileVersion: 'sha256-a',
    rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, image: 'data:image/png;base64,ZmFrZQ==' });
  const base = decodeGraph({ nodes: [], edges: [] });
  assert.ok(base);
  const saved = decodeGraph(encodeGraph(useWorkbench.getState(), base));
  const material = saved?.nodes.find(node => node.id === id);
  assert.deepEqual(material?.data.researchExcerpt, { version: 1, kind: 'pdf-image', sourceNodeId: source.id,
    filename: 'paper.pdf', page: 6, fileVersion: 'sha256-a',
    rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, image: 'data:image/png;base64,ZmFrZQ==' });
});
