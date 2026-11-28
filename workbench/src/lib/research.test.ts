import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeQuestion, entityText } from './research.ts';

const src = { type: 'gene', id: 'Zm00001d047204', label: 'M313T' };
const dst = { type: 'metabolite', id: 'M129T231', label: 'Norbergenin' };

test('entity composition switches between out, in and both instructions', () => {
  const out = composeQuestion({ mode: 'entity', src, condition: 'ln', direction: 'out' });
  assert.match(out, /query_edges/);
  assert.match(out, /仅出边/);
  assert.match(out, /M313T（gene:Zm00001d047204）/);
  const both = composeQuestion({ mode: 'entity', src, condition: 'paired_response', direction: 'both' });
  assert.match(both, /query_neighborhood/);
  assert.match(both, /1 跳双向/);
  const incoming = composeQuestion({ mode: 'entity', src, condition: 'nn', direction: 'in' });
  assert.match(incoming, /只报告指向该实体的入边/);
});

test('pair composition asks for the three-layer evidence bundle', () => {
  const text = composeQuestion({ mode: 'pair', src, dst, condition: 'ln', direction: 'both' });
  assert.match(text, /evidence_bundle/);
  assert.match(text, /Norbergenin（metabolite:M129T231）/);
  assert.match(text, /低氮/);
});

test('a pair without its second entity has no preview', () => {
  assert.equal(composeQuestion({ mode: 'pair', src, condition: 'ln', direction: 'both' }), '');
});

test('entity text keeps the ID even when a label exists', () => {
  assert.equal(entityText(src), 'M313T（gene:Zm00001d047204）');
  assert.equal(entityText({ type: 'gene', id: 'g1' }), 'gene:g1');
});
