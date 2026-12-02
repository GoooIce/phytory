import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyImportedFile, groupImportedEntries, parseDelimitedPreview, readMaterialPreview } from './canvas-material-import.ts';
import { decodeGraph, encodeGraph } from './model.ts';

test('classifyImportedFile detects pdf, csv/tsv tables, markdown, html, images, and text', () => {
  assert.equal(classifyImportedFile('paper.pdf'), 'pdf');
  assert.equal(classifyImportedFile('counts.csv'), 'table');
  assert.equal(classifyImportedFile('genes.tsv'), 'table');
  assert.equal(classifyImportedFile('notes.md'), 'markdown');
  assert.equal(classifyImportedFile('investigator_nacc75_数据格式一览.html'), 'html');
  assert.equal(classifyImportedFile('fig4f.png'), 'image');
  assert.equal(classifyImportedFile('summary.txt'), 'text');
  assert.equal(classifyImportedFile('archive.bin'), 'file');
});

test('parseDelimitedPreview parses CSV quotes, TSV tabs, and row truncation', () => {
  const csv = 'gene,label,count\nZm001,"low N, root",12\nZm002,"high N",18\nZm003,ctrl,9';
  const parsed = parseDelimitedPreview(csv, 'data.csv', 2);
  assert.deepEqual(parsed.headers, ['gene', 'label', 'count']);
  assert.equal(parsed.totalRows, 3);
  assert.equal(parsed.truncated, true);
  assert.deepEqual(parsed.rows[0], ['Zm001', 'low N, root', '12']);

  const tsv = 'id\tval\na\t1\nb\t2';
  const parsedTsv = parseDelimitedPreview(tsv, 'data.tsv', 5);
  assert.deepEqual(parsedTsv.headers, ['id', 'val']);
  assert.equal(parsedTsv.truncated, false);
});

test('groupImportedEntries groups directory paths into a single folder bundle', () => {
  const grouped = groupImportedEntries([
    { name: 'a.csv', relativePath: 'maize-data/a.csv' },
    { name: 'b.md', relativePath: 'maize-data/sub/b.md' },
    { name: 'single.txt' },
  ]);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].kind, 'folder');
  assert.equal(grouped[0].title, 'maize-data');
  assert.equal(grouped[0].items.length, 2);
  assert.equal(grouped[1].kind, 'single');
  assert.equal(grouped[1].title, 'single.txt');
});

test('materialPreview and attachments round-trip through decodeGraph and encodeGraph', () => {
  const preview = { kind: 'table' as const, title: 'counts.csv', table: parseDelimitedPreview('a,b\n1,2', 'counts.csv') };
  const graph = decodeGraph({
    nodes: [{
      id: 'f1',
      data: { kind: 'file', question: 'counts.csv', attachments: [{ name: 'counts.csv' }], materialPreview: preview },
    }],
    edges: [],
  })!;
  const restored = decodeGraph(encodeGraph(graph, graph))!;
  const node = restored.nodes[0];
  assert.deepEqual(node.data.attachmentNames, ['counts.csv']);
  assert.deepEqual(readMaterialPreview(node.data.materialPreview), preview);
});
