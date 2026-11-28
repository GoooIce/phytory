import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpusGraph } from '../corpus.ts';
import type { EvidenceRecord } from './types.ts';
import { recordDiff } from './diff.ts';

const graph = corpusGraph('evidence-kinds');
const node = graph.nodes.find((candidate) => candidate.id === 'ek-relations');
assert.ok(node?.data.record);
const record: EvidenceRecord = node.data.record;

function withStats(patch: Partial<EvidenceRecord['stats']>): EvidenceRecord {
  return {
    ...record,
    id: `${record.id}-new`,
    stats: { ...record.stats!, ...patch },
  };
}

test('a replay diff shows only changed statistical fields and stays comparable', () => {
  const updated = withStats({ estimate: 0.12, pAdj: 0.02, direction: '-' });
  const diff = recordDiff(record, updated);
  assert.equal(diff.supported, true);
  assert.equal(diff.comparable, true);
  assert.deepEqual(diff.banners, []);
  const keys = diff.changed.map((field) => field.key);
  assert.ok(keys.includes('estimate'));
  assert.ok(keys.includes('pAdj'));
  assert.ok(keys.includes('direction'));
  assert.equal(keys.includes('method'), false, 'unchanged fields are hidden by default');
  assert.equal(diff.changedCount, keys.length);
  assert.equal(diff.all.length > diff.changed.length, true);

  const withUnchanged = recordDiff(record, updated, { showUnchanged: true });
  assert.equal(withUnchanged.fields.length, withUnchanged.all.length);
});

test('cross-dataset or cross-condition replay is marked not directly comparable', () => {
  const otherDataset = { ...record, datasetVersion: 'ds20261018.0' };
  const datasetDiff = recordDiff(record, otherDataset);
  assert.equal(datasetDiff.comparable, false);
  assert.ok(datasetDiff.banners.some((banner) => banner.includes('dataset')));

  const otherCondition = { ...record, condition: 'nn' };
  const conditionDiff = recordDiff(record, otherCondition);
  assert.equal(conditionDiff.comparable, false);
  assert.ok(conditionDiff.banners.some((banner) => banner.includes('condition')));
});

test('missing values are explicit and validation/confidence changes are visible', () => {
  const missing = withStats({ estimate: null, ci: null });
  const diff = recordDiff(record, missing, { showUnchanged: true });
  const estimate = diff.fields.find((field) => field.key === 'estimate');
  const ci = diff.fields.find((field) => field.key === 'ci');
  assert.equal(estimate?.after, 'not_recorded');
  assert.equal(ci?.after, 'not_computed');

  const validated: EvidenceRecord = {
    ...record,
    validation: { ...record.validation!, state: 'validated' },
  };
  const validationDiff = recordDiff(record, validated);
  assert.ok(validationDiff.changed.some((field) => field.key === 'validation'));
});

test('unknown kinds do not pretend to have a field diff', () => {
  const unknown: EvidenceRecord = { ...record, kind: 'experimental_kind' };
  const diff = recordDiff(record, unknown);
  assert.equal(diff.supported, false);
  assert.equal(diff.changed.length, 0);
});
