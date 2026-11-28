import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimTaskBindings, validateClaimContext, type ClaimContext } from './claim-context.ts';
import type { HypothesisDetail } from './ledger.ts';
const ref = { object_id: 'd15b748f-181f-4bca-9553-e43189afcc67', event_id: '5374c359-181f-4bca-9553-e43189afcc67', receipt: 'a'.repeat(64) };
const value: ClaimContext = { entity_id: 'M1', hypothesis_id: 'hyp-1', revision: 2, task_address: 'primary', task_type: 'holdout_replication', condition: 'ln', holdout: 'not_recorded', threshold_provenance: 'post_hoc', independent_units: null, candidate_count: 0, notes: null, artifact_refs: [ref] };
const task = { task_type: 'holdout_replication', src_type: 'gene', src_id: 'G1', dst_type: 'metabolite', dst_id: 'M1', condition: 'ln' };
const spec = { primary: task, secondary: [{ ...task, task_type: 'negative_control' }] };
const detail = { dataset_version: 'ds', hypothesis: { hypothesis_id: 'hyp-1', dataset_version: 'ds', current_revision: 2 }, identity: { entity_type: 'metabolite', entity_id: 'M1' }, current_revision: { revision: 2, decision_spec: spec }, revisions: [{ revision: 2, decision_spec: spec }] } as HypothesisDetail;
test('claim context validates exact assertions, counts and frozen references', () => {
  assert.equal(validateClaimContext(value), true);
  for (const bad of [{ ...value, revision: 0 }, { ...value, task_address: 'secondary[01]' }, { ...value, independent_units: -1 }, { ...value, candidate_count: 1.5 }, { ...value, holdout: 'verified' }, { ...value, threshold_provenance: 'certified' }, { ...value, notes: '/private/file' }, { ...value, artifact_refs: [ref, ref] }, { ...value, artifact_refs: [ { ...ref, receipt: 'bad' } ] }, { ...value, extra: true }]) assert.equal(validateClaimContext(bad), false);
});
test('bindings require matching current source revision, dataset and task endpoint', () => {
  assert.deepEqual(claimTaskBindings(detail, 2).map(item => item.task_address), ['primary', 'secondary[0]']);
  assert.deepEqual(claimTaskBindings(detail, 1), []);
  assert.deepEqual(claimTaskBindings({ ...detail, dataset_version: 'other' }, 2), []);
  assert.deepEqual(claimTaskBindings({ ...detail, identity: { entity_type: 'metabolite', entity_id: 'M2' } }, 2), []);
  assert.deepEqual(claimTaskBindings({ ...detail, revisions: [] }, 2), []);
  assert.deepEqual(claimTaskBindings({ ...detail, revisions: [{ revision: 2, decision_spec: { primary: { ...task, condition: 'nn' } } }] }, 2), []);
  assert.deepEqual(claimTaskBindings({ ...detail, current_revision: { revision: 2, decision_spec: {} } }, 2), []);
});
