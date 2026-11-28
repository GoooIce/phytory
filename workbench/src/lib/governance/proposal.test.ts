// Ticket 08: local policy proposal request / explicit no-proposal.
//
// The seams are the module's exported functions: the draft validator, the
// record builders, the prompt, and the localStorage log. Nothing here touches
// the registry, a policy file or the RSI API.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  NO_PROPOSAL_LABEL,
  NO_PROPOSAL_SUBMIT_LABEL,
  POLICY_KEYS,
  PROPOSAL_STORAGE_KEY,
  PROPOSAL_SUBMIT_LABEL,
  appendNoProposal,
  appendProposalRequest,
  buildProposalRequest,
  governanceAudit,
  policyKindOf,
  proposalPrompt,
  readProposalLog,
  recordNoProposal,
  validateProposalDraft,
  type ProposalDraftInput,
  type ProposalRequest,
} from './proposal.ts';

function draft(overrides: Partial<ProposalDraftInput> = {}): ProposalDraftInput {
  return {
    problem: 'seed_filter=marginal 让结构残差种子重复进入同一 metabolite',
    kind: 'skill',
    key: 'seed_filter',
    value: 'structure_residual',
    affectedPairs: 'gene:G1>metabolite:M1',
    expectedImprovement: '同一 metabolite 的重复 pair 从 4 条降到 ≤2 条',
    rollbackPoint: 'skill-v4（当前 policy）',
    operator: 'postdoc',
    ...overrides,
  };
}

test('the policy catalog is exactly the six skill and four harness keys', () => {
  // Source of truth: pipeline/research_policy.py DEFAULTS["skill"] and
  // DEFAULTS["harness"]; `version` is not a patchable key.
  assert.deepEqual(POLICY_KEYS, [
    { key: 'contribution_priority', kind: 'skill' },
    { key: 'priority_mode', kind: 'skill' },
    { key: 'condition_contrast', kind: 'skill' },
    { key: 'seed_filter', kind: 'skill' },
    { key: 'max_per_dst', kind: 'skill' },
    { key: 'confounder_selection', kind: 'skill' },
    { key: 'min_effect_floor', kind: 'harness' },
    { key: 'min_n_floor', kind: 'harness' },
    { key: 'preflight_skip_low_n', kind: 'harness' },
    { key: 'strategy_order', kind: 'harness' },
  ]);
  assert.equal(policyKindOf('seed_filter'), 'skill');
  assert.equal(policyKindOf('min_n_floor'), 'harness');
  assert.equal(policyKindOf('version'), null);
  assert.equal(policyKindOf('confounder-complete n'), null);
});

test('a complete single-key skill request validates', () => {
  const result = validateProposalDraft(draft());
  assert.deepEqual(result.issues, []);
  assert.equal(result.ok, true);
});

test('an empty problem is refused by name', () => {
  for (const problem of ['', '   ']) {
    const result = validateProposalDraft(draft({ problem }));
    assert.equal(result.ok, false);
    assert.deepEqual(result.issues.map((entry) => entry.code), ['PROBLEM_REQUIRED']);
  }
});

test('a pasted two-key patch is refused as ONE_KEY_ONLY, not as an unknown key', () => {
  const result = validateProposalDraft(draft({ key: '{"priority_mode":1,"seed_filter":2}' }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.issues.map((entry) => entry.code), ['ONE_KEY_ONLY']);
  assert.equal(result.issues[0].field, 'key');
});

test('a key outside the ten policy keys is refused', () => {
  // `version` is a policy field but not a patchable key; confounder-complete n
  // and threshold provenance have no key at all.
  for (const key of ['version', 'n_confounder', 'confounder_complete_n', 'threshold_provenance']) {
    const result = validateProposalDraft(draft({ key }));
    assert.deepEqual(result.issues.map((entry) => entry.code), ['KEY_UNKNOWN'], key);
  }
});

test('an empty value is refused', () => {
  for (const value of ['', '   ', 'null']) {
    const result = validateProposalDraft(draft({ value }));
    assert.deepEqual(result.issues.map((entry) => entry.code), ['VALUE_REQUIRED'], value);
  }
});

test('kind is a closed set and must match the key family', () => {
  for (const kind of ['', 'weights', 'policy']) {
    const result = validateProposalDraft(draft({ kind }));
    assert.deepEqual(result.issues.map((entry) => entry.code), ['KIND_INVALID'], kind);
  }
  const mismatch = validateProposalDraft(draft({ kind: 'harness', key: 'seed_filter' }));
  assert.deepEqual(mismatch.issues.map((entry) => entry.code), ['KIND_MISMATCH']);
});

test('a harness key under kind=harness validates', () => {
  const result = validateProposalDraft(draft({
    kind: 'harness',
    key: 'min_n_floor',
    value: '60',
    expectedImprovement: 'min_n_floor 从 30 提到 60 后，n<60 的 preflight 跳过数从 41 降到 0',
    rollbackPoint: 'harness-v2 · min_n_floor=30',
  }));
  assert.deepEqual(result.issues, []);
  assert.equal(result.ok, true);
});

test('a missing rollback point or expected improvement is refused', () => {
  assert.deepEqual(
    validateProposalDraft(draft({ rollbackPoint: '   ' })).issues.map((entry) => entry.code),
    ['ROLLBACK_REQUIRED'],
  );
  assert.deepEqual(
    validateProposalDraft(draft({ expectedImprovement: '' })).issues.map((entry) => entry.code),
    ['IMPROVEMENT_REQUIRED'],
  );
});

test('a nameless operator is refused: the audit must name who recorded it', () => {
  assert.deepEqual(
    validateProposalDraft(draft({ operator: '' })).issues.map((entry) => entry.code),
    ['OPERATOR_REQUIRED'],
  );
});

const CREATED_AT = '2026-10-30T02:00:00.000Z';

test('the affected pairs are required: an empty list is refused by name', () => {
  for (const affectedPairs of ['', '   ', '\n', ',', ' ；, ; ']) {
    const result = validateProposalDraft(draft({ affectedPairs }));
    assert.equal(result.ok, false, JSON.stringify(affectedPairs));
    assert.deepEqual(
      result.issues.map((entry) => entry.code),
      ['AFFECTED_PAIRS_REQUIRED'],
      JSON.stringify(affectedPairs),
    );
    assert.equal(result.issues[0].field, 'affectedPairs');
  }
  // A built request never carries an empty pair list.
  const built = buildProposalRequest(draft({ affectedPairs: '' }), { createdAt: CREATED_AT });
  assert.equal(built.ok, false);
  assert.equal(built.request, null);
  assert.ok(built.issues.some((entry) => entry.code === 'AFFECTED_PAIRS_REQUIRED'));

  // The prompt names the pairs it was recorded with.
  const ok = buildProposalRequest(draft(), { createdAt: CREATED_AT });
  assert.match(ok.request?.prompt ?? '', /受影响 pair：gene:G1>metabolite:M1/);
  assert.equal(/not_recorded/.test(ok.request?.prompt ?? ''), false);
});

test('a saved request holds exactly the documented fields and a single key/value', () => {
  const built = buildProposalRequest(draft({ affectedPairs: 'gene:G1>metabolite:M1\ngene:G1>metabolite:M2' }), { createdAt: CREATED_AT });
  assert.equal(built.ok, true);
  const request = built.request;
  assert.notEqual(request, null);
  if (request === null) return;
  assert.deepEqual(Object.keys(request).sort(), [
    'affectedPairs',
    'createdAt',
    'expectedImprovement',
    'key',
    'kind',
    'operator',
    'problem',
    'prompt',
    'rollbackPoint',
    'value',
  ]);
  assert.equal(request.kind, 'skill');
  assert.equal(request.key, 'seed_filter');
  assert.equal(request.value, 'structure_residual');
  assert.deepEqual(request.affectedPairs, ['gene:G1>metabolite:M1', 'gene:G1>metabolite:M2']);
  assert.equal(request.createdAt, CREATED_AT);
  assert.equal(request.operator, 'postdoc');
  // No patch body beyond the single key/value.
  assert.equal(JSON.stringify(request).includes('"patch"'), false);
});

test('a typed value stays typed: numbers and booleans are not strings', () => {
  const numeric = buildProposalRequest(draft({
    kind: 'harness',
    key: 'min_n_floor',
    value: '60',
  }), { createdAt: CREATED_AT }).request;
  assert.equal(numeric?.value, 60);
  const boolean = buildProposalRequest(draft({
    kind: 'harness',
    key: 'preflight_skip_low_n',
    value: 'false',
  }), { createdAt: CREATED_AT }).request;
  assert.equal(boolean?.value, false);
  const listed = buildProposalRequest(draft({
    key: 'contribution_priority',
    value: '["evidence","scope"]',
  }), { createdAt: CREATED_AT }).request;
  assert.deepEqual(listed?.value, ['evidence', 'scope']);
});

test('a rejected draft builds no request at all', () => {
  const built = buildProposalRequest(draft({ key: '{"priority_mode":1,"seed_filter":2}' }), { createdAt: CREATED_AT });
  assert.equal(built.ok, false);
  assert.equal(built.request, null);
  assert.deepEqual(built.issues.map((entry) => entry.code), ['ONE_KEY_ONLY']);
});

test('the prompt carries the record and stops at human review', () => {
  const request = buildProposalRequest(draft({ value: '{"seed_filter":"structure_residual"}' }), { createdAt: CREATED_AT }).request;
  assert.notEqual(request, null);
  if (request === null) return;
  const prompt = request.prompt;
  for (const needle of [
    'seed_filter=marginal 让结构残差种子重复进入同一 metabolite',
    'seed_filter',
    'structure_residual',
    'gene:G1>metabolite:M1',
    '同一 metabolite 的重复 pair 从 4 条降到 ≤2 条',
    'skill-v4（当前 policy）',
  ]) {
    assert.ok(prompt.includes(needle), needle);
  }
  assert.match(prompt, /人工复核/);
  assert.match(prompt, /不要编辑 policy 文件/);
  assert.match(prompt, /不要写 registry|不要写入 registry/);
  assert.equal(/apply/i.test(prompt), false);
  assert.equal(/score|rank|分数|排名|综合评分/i.test(prompt), false);
});

test('the prompt is rebuilt from the record, not from the draft', () => {
  const request = buildProposalRequest(draft(), { createdAt: CREATED_AT }).request;
  assert.notEqual(request, null);
  if (request === null) return;
  const rebuilt = proposalPrompt({ ...request, problem: '换个问题描述', key: 'priority_mode', value: 'policy' });
  assert.ok(rebuilt.includes('换个问题描述'));
  assert.ok(rebuilt.includes('priority_mode'));
  assert.ok(rebuilt.includes('policy'));
  assert.equal(rebuilt.includes('seed_filter'), false);
});

test('a no-proposal record needs a reason: silence is not a decision', () => {
  for (const reason of ['', '   ']) {
    const result = recordNoProposal({ reason, operator: 'postdoc' }, { createdAt: CREATED_AT });
    assert.equal(result.ok, false);
    assert.equal(result.record, null);
    assert.deepEqual(result.issues.map((entry) => entry.code), ['REASON_REQUIRED']);
  }
});

test('a no-proposal record is exactly reason, createdAt and operator', () => {
  const result = recordNoProposal(
    { reason: '本轮没有合法候选：confounder-complete n 没有 policy 键', operator: 'postdoc' },
    { createdAt: CREATED_AT },
  );
  assert.equal(result.ok, true);
  assert.notEqual(result.record, null);
  if (result.record === null) return;
  assert.deepEqual(Object.keys(result.record).sort(), ['createdAt', 'operator', 'reason']);
  assert.equal(result.record.createdAt, CREATED_AT);
  assert.equal(result.record.operator, 'postdoc');
  // The round has no legal candidate: that is a recorded state, not a patch.
  assert.equal(JSON.stringify(result.record).includes('key'), false);
});

test('the submit copy says human review and never apply', () => {
  assert.equal(PROPOSAL_SUBMIT_LABEL, '提交人工复核；这不改变策略');
  for (const label of [PROPOSAL_SUBMIT_LABEL, NO_PROPOSAL_SUBMIT_LABEL, NO_PROPOSAL_LABEL]) {
    assert.equal(/apply|应用|生效|approve/i.test(label), false, label);
    assert.equal(/score|rank|分数|排名/i.test(label), false, label);
  }
  assert.ok(PROPOSAL_SUBMIT_LABEL.includes('人工复核'));
  assert.ok(NO_PROPOSAL_LABEL.includes('no proposal this round'));
});

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    values,
  };
}

function request(overrides: Partial<ProposalDraftInput> = {}, createdAt = '2026-10-30T01:00:00.000Z') {
  const built = buildProposalRequest(draft(overrides), { createdAt });
  assert.notEqual(built.request, null);
  return built.request as ProposalRequest;
}

test('the local log writes only the documented key, append-only', () => {
  const store = storage();
  appendProposalRequest(store, request());
  appendProposalRequest(store, request({ problem: '第二个问题' }, '2026-10-30T02:00:00.000Z'));
  appendNoProposal(store, {
    reason: '本轮没有合法候选',
    createdAt: '2026-10-30T03:00:00.000Z',
    operator: 'postdoc',
  });
  assert.deepEqual([...store.values.keys()], ['genieyumi.governance.proposal.v1']);
  const stored = JSON.parse(store.values.get(PROPOSAL_STORAGE_KEY) ?? '{}');
  assert.equal(stored.schema, 1);
  assert.deepEqual(Object.keys(stored).sort(), ['noProposals', 'requests', 'schema']);
  // Append order is kept; nothing is rewritten or removed.
  assert.deepEqual(stored.requests.map((entry: any) => entry.problem), [
    'seed_filter=marginal 让结构残差种子重复进入同一 metabolite',
    '第二个问题',
  ]);
  assert.equal(stored.noProposals.length, 1);
});

test('the audit lists both entry types newest first', () => {
  const store = storage();
  appendProposalRequest(store, request());
  appendProposalRequest(store, request({ problem: '第二个问题' }, '2026-10-30T02:00:00.000Z'));
  appendNoProposal(store, {
    reason: '本轮没有合法候选',
    createdAt: '2026-10-30T03:00:00.000Z',
    operator: 'postdoc',
  });
  const audit = governanceAudit(store);
  assert.deepEqual(audit.map((entry) => entry.type), ['no_proposal', 'request', 'request']);
  assert.deepEqual(audit.map((entry) => entry.createdAt), [
    '2026-10-30T03:00:00.000Z',
    '2026-10-30T02:00:00.000Z',
    '2026-10-30T01:00:00.000Z',
  ]);
  assert.equal(audit[1].request?.key, 'seed_filter');
  assert.equal(audit[0].noProposal?.reason, '本轮没有合法候选');
  assert.equal(audit[0].label, NO_PROPOSAL_LABEL);
  assert.equal(audit[1].label, 'skill · seed_filter = structure_residual');
});

test('an absent or corrupt log reads as empty and never throws', () => {
  const store = storage();
  assert.deepEqual(readProposalLog(store), { requests: [], noProposals: [] });
  assert.deepEqual(governanceAudit(store), []);
  store.setItem(PROPOSAL_STORAGE_KEY, '{not json');
  assert.deepEqual(governanceAudit(store), []);
  store.setItem(PROPOSAL_STORAGE_KEY, '"a string"');
  assert.deepEqual(governanceAudit(store), []);
  const throwing = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
  };
  assert.deepEqual(readProposalLog(throwing), { requests: [], noProposals: [] });
  // Writing over a denied storage is a no-op, not a crash.
  assert.doesNotThrow(() => appendProposalRequest(throwing, request()));
});

test('an entry that no longer validates is dropped instead of rendered', () => {
  const store = storage();
  const valid = request();
  store.setItem(PROPOSAL_STORAGE_KEY, JSON.stringify({
    schema: 1,
    requests: [{ problem: '缺键缺值' }, valid],
    noProposals: [{ createdAt: '2026-10-30T03:00:00.000Z' }],
  }));
  const log = readProposalLog(store);
  assert.equal(log.requests.length, 1);
  assert.deepEqual(log.noProposals, []);
  assert.equal(governanceAudit(store).length, 1);
});
