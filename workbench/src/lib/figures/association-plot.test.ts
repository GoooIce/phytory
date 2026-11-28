import assert from 'node:assert/strict';
import test from 'node:test';
import { associationOwner, locateAssociationRow, projectAssociation, receivedScan } from './association-plot.ts';

const query = { type: 'root_trait', id: 'TRL', condition: 'ln', bin: '100kb', datasetVersion: 'ds20261017.0' };
const identity = { phenotype: { type: 'root_trait', id: 'TRL' }, condition: 'ln', dataset_version: 'ds20261017.0' };
const bin = { chr: 1, start: 100001, end: 200000, min_p: 0.03, bin_id: 'chr1:100001-200000',
  lead_snp: 'chr1_124551', n_bin: 12, n_tested_bin: 12 };
const significant = { ...identity, n_eff: 203, total: 1, thresholds: { bonferroni: { p: 0.001 } },
  variants: [{ entity: { type: 'variant', id: 'chr1_124551' }, evidence: { p_raw: 0.0004, stat_value: 0.4 } }] };
const summary = { ...identity, mode: 'summary', coverage: 'scan_summary', bin: '100kb',
  n_eff: 201, n_bins: 1, bins: [bin], p_quantiles: { q: [0, 1], neg_log10_p: [0, 3] } };

test('an observed empty summary retains QQ while the verified variants own the track and its metadata', () => {
  const result = projectAssociation(query, receivedScan({ ...summary, n_bins: 0, bins: [] }), receivedScan(significant));
  assert.equal(result.plot?.chartType, 'variant_track');
  assert.deepEqual(result.plot?.bins.map(item => item.bin_id), ['chr1_124551']);
  assert.equal(result.plot?.effectiveN, 203);
  assert.equal(result.plot?.thresholdP, 0.001);
  assert.equal(result.summary.issue?.cause, 'recorded_empty');
  assert.deepEqual(result.qq.quantiles, summary.p_quantiles);
});

test('the locator resolves only the current loaded row and original scope', () => {
  const { plot } = projectAssociation(query, receivedScan(summary), receivedScan(significant));
  assert.ok(plot);
  const owner = associationOwner(query, plot, 'read-1');
  const selected = { owner, rowId: bin.bin_id };
  assert.deepEqual(locateAssociationRow(selected, owner, plot), { ok: true, row: bin });
  const outdated = locateAssociationRow(selected, associationOwner(query, plot, 'read-2'), plot);
  assert.ok(!outdated.ok && outdated.reason === 'scope_mismatch');
  const unloaded = locateAssociationRow({ ...selected, rowId: 'chr1:200000-300000' }, owner, plot);
  assert.ok(!unloaded.ok && unloaded.reason === 'missing_target');
});

test('an expired summary cannot supply QQ, even when independently verified variants are visible', () => {
  const result = projectAssociation(query, receivedScan({ ...summary, dataset_version: 'ds20261017.1' }), receivedScan(significant));
  assert.equal(result.plot?.chartType, 'variant_track');
  assert.equal(result.summary.issue?.cause, 'version_mismatch');
  assert.equal(result.qq.quantiles, undefined);
  assert.match(result.qq.reason ?? '', /版本/);
});

test('a summary row with a different bin size cannot claim the requested coverage', () => {
  const undersized = { ...bin, end: 150000, bin_id: 'chr1:100001-150000' };
  const result = projectAssociation(query, receivedScan({ ...summary, bins: [undersized] }), receivedScan(significant));
  assert.equal(result.summary.issue?.cause, 'identity_mismatch');
  assert.equal(result.plot?.chartType, 'variant_track');
});
