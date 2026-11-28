import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHostedProposal, validateHostedProposal, proposalTransition, currentProposalValue } from './hosted-proposal.ts';
import type { RsiPolicyDetail } from '../rsi/client.ts';

const draft = { problem: 'Too few usable candidates', kind: 'harness', key: 'min_n_floor', value: '60', affectedPairs: 'gene:G1>metabolite:M1', expectedImprovement: 'Compare retained candidate counts', rollbackPoint: 'harness-v1', operator: 'Ada' };

test('a hosted single-key proposal preserves typed values without a research prompt', () => {
  const result = buildHostedProposal({ outcome: 'propose', cycle_id: null, draft, reason: 'Discuss next round', current_value: 50 });
  assert.equal(result.issues.length, 0);
  assert.deepEqual(result.payload, { outcome: 'propose', cycle_id: null, proposal: {
    problem: 'Too few usable candidates', kind: 'harness', key: 'min_n_floor', value: 60,
    affected_pairs: ['gene:G1>metabolite:M1'], expected_improvement: 'Compare retained candidate counts', rollback_point: 'harness-v1', current_value: 50,
  } });
  assert.equal(validateHostedProposal(result.payload, 'Ada', 'Discuss next round'), true);
  assert.equal('prompt' in result.payload!.proposal!, false);
});

test('no-proposal requires its own reason without invented policy values; cycle scope cannot drift', () => {
  const input = { outcome: 'no_proposal' as const, cycle_id: null, draft: { ...draft, key: '', problem: '' }, reason: 'No justified change', current_value: null };
  const built = buildHostedProposal(input);
  assert.deepEqual(built.payload, { outcome: 'no_proposal', cycle_id: null, proposal: null });
  assert.equal(buildHostedProposal({ ...input, reason: '' }).payload, null);
  const proposed = buildHostedProposal({ ...input, outcome: 'propose', draft }).payload!;
  assert.equal(proposalTransition(built.payload, proposed), true);
  assert.equal(proposalTransition(built.payload, { ...proposed, cycle_id: 'actual-cycle-1' }), false);
});

test('current policy values require matching observed dataset, kind and version; false is retained', () => {
  const policy = { dataset_version: 'ds1', policy_as_of: { harness: 'v1' }, policy: { kind: 'harness', version: 'v1', current: true, content: { preflight_skip_low_n: false } } } as unknown as RsiPolicyDetail;
  assert.equal(currentProposalValue(policy, 'ds1', 'harness', 'preflight_skip_low_n'), false);
  assert.equal(currentProposalValue(policy, 'other', 'harness', 'preflight_skip_low_n'), null);
  assert.equal(currentProposalValue(policy, 'ds1', 'skill', 'preflight_skip_low_n'), null);
  assert.equal(currentProposalValue({ ...policy, policy_as_of: { harness: 'v2' } }, 'ds1', 'harness', 'preflight_skip_low_n'), null);
  assert.equal(currentProposalValue(policy, 'ds1', 'harness', 'not_a_policy_key'), null);
});
