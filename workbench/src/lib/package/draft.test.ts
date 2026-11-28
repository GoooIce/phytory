// Ticket 06: the package draft, the human consequence and the revision pin.
//
// A draft is complete only when the method, the frozen B selection rule, the
// budget/operator/reason/stopping rule, the human consequence and the
// `not experimentally validated` confirmation are all recorded, the axis
// identity gate is confirmed, and every member is pinned at the same current
// revision. The record is append-only and always a `local draft`; nothing here
// writes the registry, the server or a policy file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import type { PackageSelection } from './candidates.ts';
import { packageSelectionModel } from './candidates.ts';
import {
  CONFIRMATION_TEXT,
  basisHash,
  buildDraftRecord,
  checkDraft,
  pinState,
  type DraftInput,
} from './draft.ts';
import { appendPackageRecord, readPackageRecords, validatePackage, type PackageRecord } from './record.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';
import type { IdentityFacts } from '../hypothesis/identity.ts';

type Store = { values: Map<string, string>; getItem: (key: string) => string | null; setItem: (key: string, value: string) => void };

function store(): Store {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

const METABOLITE = 'M500T500';

function confirmedIdentity(overrides: Partial<IdentityFacts> = {}): IdentityFacts {
  return {
    entityType: 'metabolite',
    entityId: METABOLITE,
    label: 'NUE metabolite',
    classified: 'confirmed',
    ms2: 'confirmed',
    standard: 'confirmed',
    missing: [],
    blocked: false,
    annotations: [],
    ...overrides,
  };
}

interface DetailOptions {
  revision?: number;
  status?: string;
  floor?: number;
  nEff?: number | null;
  qValue?: number | null;
  p?: number | null;
  analysisN?: number | null;
  ciLow?: number | null;
  condition?: string;
  consequence?: Record<string, unknown> | null;
  decisionSpec?: Record<string, unknown> | null;
}

/** One gene↔metabolite detail payload with a current-revision primary run. */
function detailOf(geneId: string, id: string, options: DetailOptions = {}): HypothesisDetail {
  const revision = options.revision ?? 2;
  const floor = options.floor ?? 0.3;
  const analysisN = options.analysisN === undefined ? 84 : options.analysisN;
  const decisionSpec = options.decisionSpec === undefined
    ? {
      primary: {
        task_type: 'partial_correlation',
        condition: 'ln',
        decision: {
          alpha: 0.05,
          direction: 'positive',
          min_effect: floor,
          min_n: 30,
          n_eff_hint: options.nEff === undefined ? 96 : options.nEff,
        },
      },
      secondary: [],
      ...(options.consequence === undefined || options.consequence === null
        ? {}
        : { consequence: options.consequence }),
    }
    : options.decisionSpec;
  const run = {
    run_id: `run-${id}`,
    outcome: options.status ?? 'supported',
    failure_mode: null,
    q_value: options.qValue === undefined ? 0.03 : options.qValue,
    q_batch: options.qValue === null ? null : 'qb-1',
    family_size: 5,
    n: analysisN,
    p: options.p === undefined ? 0.001 : options.p,
    ci_low: options.ciLow === undefined ? 0.21 : options.ciLow,
    ci_high: 0.55,
    primary_metric: { name: 'partial_rho', label: 'partial ρ', value: 0.42 },
    metrics: {
      n: analysisN,
      p: options.p === undefined ? 0.001 : options.p,
      ci_low: options.ciLow === undefined ? 0.21 : options.ciLow,
      ci_high: 0.55,
      rho: 0.42,
    },
  };
  return {
    dataset_version: 'ds20261017.0',
    hypothesis: {
      hypothesis_id: id,
      status: options.status ?? 'supported',
      status_error: null,
      current_revision: revision,
      condition: options.condition ?? 'ln',
      pair: {
        src: { type: 'gene', id: geneId, label: `gene ${geneId}` },
        dst: { type: 'metabolite', id: METABOLITE, label: 'NUE metabolite' },
      },
      floor,
      min_n: 30,
      q_status: options.qValue === null ? 'raw_p_only' : 'family_corrected',
    },
    pair: {
      src: { type: 'gene', id: geneId, label: `gene ${geneId}` },
      dst: { type: 'metabolite', id: METABOLITE, label: 'NUE metabolite' },
    },
    condition: options.condition ?? 'ln',
    current_revision: {
      revision,
      claim: `claim ${id}`,
      decision_spec: decisionSpec as Record<string, any>,
    },
    investigations: [{
      investigation_id: `inv-${id}`,
      revision,
      task_type: 'partial_correlation',
      primary: true,
      execution_status: 'done',
      latest_run: run,
      run_count: 1,
      runs: [run],
    }],
  };
}

function selectionOf(genes: string[]): PackageSelection {
  return {
    ...packageSelectionModel(genes),
    key: `pkg-${METABOLITE}`,
    metaboliteId: METABOLITE,
    label: 'NUE metabolite',
  };
}

function completeInput(overrides: Partial<DraftInput> = {}): DraftInput {
  return {
    budget: '60',
    operator: 'postdoc',
    reason: 'B+C 名额：两个基因共享一个代谢物方法。',
    stoppingRule: '湿实验 CI 下界 <0.20 即停止该包。',
    method: 'targeted LC-MS/MS（根系）',
    selectionRule: 'condition=ln；p_adj<0.05；|rho|>=0.5；gene→metabolite only',
    consequenceText: '若湿实验可检测到该关联，则进入下一季独立线 panel 候选；不改写 registry status。',
    notValidated: true,
    identity: confirmedIdentity(),
    ...overrides,
  };
}

function twoGeneDetails(): Map<string, HypothesisDetail> {
  return new Map([
    ['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1')],
    ['Zm00001d050002', detailOf('Zm00001d050002', 'hyp-p2', { status: 'inconclusive' })],
  ]);
}

function codesOf(result: { issues: Array<{ code: string }> }): string[] {
  return result.issues.map((issue) => issue.code);
}

test('a complete draft passes and names the pinned revision', () => {
  const selection = selectionOf(['Zm00001d050001', 'Zm00001d050002']);
  const details = twoGeneDetails();
  const check = checkDraft(selection, details, completeInput(), '2026-11-04T08:00:00Z');
  assert.deepEqual(check.issues, []);
  assert.equal(check.ok, true);

  const record = buildDraftRecord(selection, details, completeInput(), '2026-11-04T08:00:00Z');
  assert.equal(record.packageId, 'pkg-M500T500');
  assert.equal(record.draftState, 'draft');
  assert.equal(record.exportTier, 'internal_brief');
  assert.equal(record.condition, 'ln');
  assert.equal(record.conditionCaliber, 'ln_level');
  assert.deepEqual(record.selectionRules, {
    frozen: true,
    rule: completeInput().selectionRule,
    exploratoryOnly: true,
  });
  assert.equal(record.consequence?.source, 'human');
  assert.equal(record.consequence?.revision, 2);
  assert.equal(record.consequence?.basisSha256, basisHash(details.get('Zm00001d050001')?.current_revision?.decision_spec));
  assert.equal(record.genes.length, 2);
  assert.deepEqual(record.genes.map((member) => member.hypothesisId), ['hyp-p1', 'hyp-p2']);
  assert.deepEqual(record.genes.map((member) => member.revision), [2, 2]);
  assert.deepEqual(validatePackage(record).issues, [], 'the built record validates');
});

test('each missing field is reported with its named code', () => {
  const selection = selectionOf(['Zm00001d050001']);
  const details = new Map([['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1')]]);
  const base = completeInput();

  const cases: Array<[Partial<DraftInput>, string]> = [
    [{ method: '' }, 'MISSING_METHOD'],
    [{ method: 'not_recorded' }, 'MISSING_METHOD'],
    [{ selectionRule: '   ' }, 'MISSING_SELECTION_RULE'],
    [{ budget: '' }, 'MISSING_BUDGET'],
    [{ budget: 'sixty' }, 'MISSING_BUDGET'],
    [{ operator: '' }, 'MISSING_OPERATOR'],
    [{ reason: '' }, 'MISSING_REASON'],
    [{ stoppingRule: '' }, 'MISSING_STOPPING_RULE'],
    [{ consequenceText: '' }, 'MISSING_CONSEQUENCE'],
    [{ notValidated: false }, 'MISSING_CONFIRMATION'],
  ];
  for (const [patch, code] of cases) {
    const check = checkDraft(selection, details, { ...base, ...patch }, '2026-11-04T08:00:00Z');
    assert.equal(check.ok, false, `${code} blocks the draft`);
    assert.ok(codesOf(check).includes(code), `${JSON.stringify(patch)} reports ${code} (${codesOf(check).join(',')})`);
  }

  const confirmation = checkDraft(selection, details, { ...base, notValidated: false }, '2026-11-04T08:00:00Z')
    .issues.find((issue) => issue.code === 'MISSING_CONFIRMATION');
  assert.ok(confirmation !== undefined);
  assert.ok(confirmation.message.includes(CONFIRMATION_TEXT), 'the confirmation message quotes the checkbox text');
  assert.equal(CONFIRMATION_TEXT, '我确认这个包没有经过实验验证');
});

test('an empty selection is not assembled and four genes are over the cap', () => {
  const details = new Map<string, HypothesisDetail>();
  const empty = checkDraft(selectionOf([]), details, completeInput(), '2026-11-04T08:00:00Z');
  assert.equal(empty.ok, false);
  assert.deepEqual(codesOf(empty), ['NOT_ASSEMBLED']);

  const genes = ['Zm00001d050001', 'Zm00001d050002', 'Zm00001d050003', 'Zm00001d050004'];
  const four = new Map(genes.map((gene) => [gene, detailOf(gene, `hyp-${gene}`)]));
  const over = checkDraft(selectionOf(genes), four, completeInput(), '2026-11-04T08:00:00Z');
  assert.equal(over.ok, false);
  assert.ok(codesOf(over).includes('OVER_CAP'), `a fourth gene is over cap (${codesOf(over).join(',')})`);
});

test('a blocked identity gate blocks the draft and names what is missing', () => {
  const selection = selectionOf(['Zm00001d050001']);
  const details = new Map([['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1')]]);
  const blocked = checkDraft(
    selection,
    details,
    completeInput({
      identity: confirmedIdentity({
        classified: 'not_recorded',
        ms2: 'not_recorded',
        standard: 'not_recorded',
        missing: ['classified not_recorded', 'MS2 未记录', '标准品未记录'],
        blocked: true,
      }),
    }),
    '2026-11-04T08:00:00Z',
  );
  assert.equal(blocked.ok, false);
  const issue = blocked.issues.find((entry) => entry.code === 'IDENTITY_BLOCKED');
  assert.ok(issue !== undefined);
  assert.ok(issue.message.includes('MS2 未记录'));
  assert.ok(issue.message.includes('标准品未记录'));

  // A gate that was never read fails closed: an unchecked identity is not a pass.
  const unknown = checkDraft(selection, details, completeInput({ identity: null }), '2026-11-04T08:00:00Z');
  assert.equal(unknown.ok, false);
  assert.ok(codesOf(unknown).includes('IDENTITY_BLOCKED'));
});

test('a stale revision is refused until the draft pins the current one', () => {
  const selection = selectionOf(['Zm00001d050001']);
  const details = new Map([['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', { revision: 2 })]]);

  const stale = checkDraft(
    selection,
    details,
    completeInput({ pinnedRevision: 1 }),
    '2026-11-04T08:00:00Z',
  );
  assert.equal(stale.ok, false);
  const issue = stale.issues.find((entry) => entry.code === 'REVISION_NOT_PINNED');
  assert.ok(issue !== undefined);
  assert.ok(issue.message.includes('新 revision r2 尚未 pin'), issue.message);

  const pinned = checkDraft(
    selection,
    details,
    completeInput({ pinnedRevision: 2 }),
    '2026-11-04T08:00:00Z',
  );
  assert.deepEqual(pinned.issues, []);

  // The package revision is the highest member revision: r2 is not it.
  const mixed = new Map([
    ['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', { revision: 2 })],
    ['Zm00001d050002', detailOf('Zm00001d050002', 'hyp-p2', { revision: 3 })],
  ]);
  const mismatch = checkDraft(
    selectionOf(['Zm00001d050001', 'Zm00001d050002']),
    mixed,
    completeInput({ pinnedRevision: 2 }),
    '2026-11-04T08:00:00Z',
  );
  assert.ok(codesOf(mismatch).includes('REVISION_NOT_PINNED'));
});

test('members may sit on different revisions: the draft pins each and the highest one is the package revision', () => {
  const genes = ['Zm00001d050001', 'Zm00001d050002'];
  const details = new Map([
    [genes[0], detailOf(genes[0], 'hyp-p1', { revision: 2, floor: 0.3 })],
    [genes[1], detailOf(genes[1], 'hyp-p2', { revision: 3, floor: 0.25 })],
  ]);

  // A fresh draft has no saved member list: it pins what each member records.
  const check = checkDraft(selectionOf(genes), details, completeInput(), '2026-11-04T08:00:00Z');
  assert.deepEqual(check.issues, [], 'r2 + r3 members are a legitimate package');

  const record = buildDraftRecord(selectionOf(genes), details, completeInput(), '2026-11-04T08:00:00Z');
  assert.deepEqual(record.genes.map((member) => member.revision), [2, 3], 'each member keeps its own revision');
  assert.equal(record.consequence?.revision, 3, 'the package consequence pins the highest member revision');
  assert.equal(
    record.consequence?.basisSha256,
    basisHash(details.get(genes[1])?.current_revision?.decision_spec),
    'the basis hash is the pinned (highest) revision spec',
  );
  assert.deepEqual(validatePackage(record).issues, [], 'T01 accepts the highest member revision');
  assert.equal(record.condition, 'ln');
  assert.equal(record.conditionCaliber, 'ln_level');

  // An explicit package revision may name the highest member revision.
  const explicit = checkDraft(
    selectionOf(genes),
    details,
    completeInput({ pinnedRevision: 3 }),
    '2026-11-04T08:00:00Z',
  );
  assert.deepEqual(explicit.issues, []);
});

test('a member that moved after the save is named until the draft is re-pinned', () => {
  const genes = ['Zm00001d050001', 'Zm00001d050002'];
  const savedMembers = [{ geneId: genes[0], revision: 2 }, { geneId: genes[1], revision: 3 }];
  const saved = new Map([
    [genes[0], detailOf(genes[0], 'hyp-p1', { revision: 2 })],
    [genes[1], detailOf(genes[1], 'hyp-p2', { revision: 3, floor: 0.25 })],
  ]);
  const savedRecord = buildDraftRecord(
    selectionOf(genes),
    saved,
    completeInput({ pinnedRevision: 3, pinnedMembers: savedMembers }),
    '2026-11-04T08:00:00Z',
  );
  assert.equal(savedRecord.consequence?.revision, 3);

  // r2 advanced to r4: the saved r2/r3 pin is stale for that member.
  const advanced = new Map([
    [genes[0], detailOf(genes[0], 'hyp-p1', { revision: 4 })],
    [genes[1], detailOf(genes[1], 'hyp-p2', { revision: 3, floor: 0.25 })],
  ]);
  const stale = checkDraft(
    selectionOf(genes),
    advanced,
    completeInput({ pinnedRevision: 3, pinnedMembers: savedMembers }),
    '2026-11-04T08:00:00Z',
  );
  assert.equal(stale.ok, false);
  const issue = stale.issues.find((entry) => entry.code === 'REVISION_NOT_PINNED');
  assert.ok(issue !== undefined);
  assert.ok(issue.message.includes(genes[0]), `names the stale member (${issue.message})`);
  assert.ok(issue.message.includes('r4'), `names the newer revision (${issue.message})`);
  assert.throws(() => buildDraftRecord(
    selectionOf(genes),
    advanced,
    completeInput({ pinnedRevision: 3, pinnedMembers: savedMembers }),
    '2026-11-04T08:00:00Z',
  ), 'an A4 is not built for a stale member');

  // The lower member moving while the highest stays is stale too: a
  // package-level revision alone would not notice it.
  const lowerMoved = new Map([
    [genes[0], detailOf(genes[0], 'hyp-p1', { revision: 3 })],
    [genes[1], detailOf(genes[1], 'hyp-p2', { revision: 3, floor: 0.25 })],
  ]);
  const lower = checkDraft(
    selectionOf(genes),
    lowerMoved,
    completeInput({ pinnedRevision: 3, pinnedMembers: savedMembers }),
    '2026-11-04T08:00:00Z',
  );
  assert.ok(
    lower.issues.some((entry) => entry.code === 'REVISION_NOT_PINNED' && entry.message.includes('r2 → r3')),
    `the moved lower member is named (${lower.issues.map((entry) => entry.message).join(' | ')})`,
  );

  // `重新 pin` re-reads the details and moves every member, the consequence
  // revision and the basis hash.
  const repinnedMembers = [{ geneId: genes[0], revision: 4 }, { geneId: genes[1], revision: 3 }];
  const repinned = checkDraft(
    selectionOf(genes),
    advanced,
    completeInput({ pinnedRevision: 4, pinnedMembers: repinnedMembers }),
    '2026-11-04T08:00:00Z',
  );
  assert.deepEqual(repinned.issues, []);
  const record = buildDraftRecord(
    selectionOf(genes),
    advanced,
    completeInput({ pinnedRevision: 4, pinnedMembers: repinnedMembers }),
    '2026-11-04T08:00:00Z',
  );
  assert.deepEqual(record.genes.map((member) => member.revision), [4, 3]);
  assert.equal(record.consequence?.revision, 4);
  assert.equal(
    record.consequence?.basisSha256,
    basisHash(advanced.get(genes[0])?.current_revision?.decision_spec),
    'the repinned basis hash follows the new highest revision',
  );
  assert.deepEqual(validatePackage(record).issues, []);
});

test('a valid ln package is ln level on both fields and refuses a response-difference gene', () => {
  const gene = 'Zm00001d050001';
  const lnDetails = new Map([[gene, detailOf(gene, 'hyp-p1')]]);
  const record = buildDraftRecord(selectionOf([gene]), lnDetails, completeInput(), '2026-11-04T08:00:00Z');
  assert.equal(record.condition, 'ln');
  assert.equal(record.conditionCaliber, 'ln_level');
  assert.deepEqual(record.genes.map((member) => member.conditionCaliber), ['ln_level']);

  const paired = new Map([[gene, detailOf(gene, 'hyp-p1', { condition: 'paired_response' })]]);
  const check = checkDraft(selectionOf([gene]), paired, completeInput(), '2026-11-04T08:00:00Z');
  assert.ok(codesOf(check).includes('MIXED_CONDITION'), `a response-difference member is refused (${codesOf(check).join(',')})`);
  const issue = check.issues.find((entry) => entry.code === 'MIXED_CONDITION');
  assert.ok(issue?.message.includes('ln→nn response difference'), issue?.message);
  assert.throws(
    () => buildDraftRecord(selectionOf([gene]), paired, completeInput(), '2026-11-04T08:00:00Z'),
    'the builder never mislabels a non-ln member as ln level',
  );
});

test('a selected gene without a detail is a member_not_recorded issue', () => {
  const selection = selectionOf(['Zm00001d050001']);
  const check = checkDraft(selection, new Map(), completeInput(), '2026-11-04T08:00:00Z');
  assert.equal(check.ok, false);
  assert.ok(codesOf(check).includes('MEMBER_NOT_RECORDED'));
  assert.throws(() => buildDraftRecord(selection, new Map(), completeInput(), '2026-11-04T08:00:00Z'));
});

test('pinState prefers the registry basis hash, computes locally, and reads not_recorded', () => {
  const registryHash = 'f'.repeat(64);
  const registry = new Map([['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', {
    revision: 2,
    consequence: { basis_revision: 2, basis_spec_sha256: registryHash },
  })]]);
  const fromRegistry = pinState(registry, 2);
  assert.deepEqual(fromRegistry, {
    pinned: 2,
    current: 2,
    stale: false,
    basisSha256: registryHash,
    hashSource: 'registry',
  });

  const localDetail = detailOf('Zm00001d050001', 'hyp-p1', { revision: 2 });
  const local = pinState(new Map([['Zm00001d050001', localDetail]]), 2);
  assert.equal(local.pinned, 2);
  assert.equal(local.current, 2);
  assert.equal(local.stale, false);
  assert.equal(local.hashSource, 'local');
  assert.equal(local.basisSha256, basisHash(localDetail.current_revision?.decision_spec));

  // A registry hash written against an older revision is not reused.
  const oldBasis = new Map([['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', {
    revision: 3,
    consequence: { basis_revision: 2, basis_spec_sha256: registryHash },
  })]]);
  const staleBasis = pinState(oldBasis, 3);
  assert.equal(staleBasis.hashSource, 'local');

  const none = pinState(new Map(), 2);
  assert.deepEqual(none, {
    pinned: null,
    current: null,
    stale: false,
    basisSha256: null,
    hashSource: 'not_recorded',
  });

  // A pin at an older revision is stale and names the newest revision.
  const advanced = pinState(new Map([['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', { revision: 3 })]]), 2);
  assert.equal(advanced.pinned, null);
  assert.equal(advanced.current, 3);
  assert.equal(advanced.stale, true);
});

test('basisHash is canonical JSON hashed as UTF-8 SHA-256', () => {
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  assert.equal(basisHash('abc'), sha('"abc"'));
  assert.equal(basisHash({ b: 1, a: 2 }), sha('{"a":2,"b":1}'));
  assert.equal(basisHash({ b: 1, a: 2 }), basisHash({ a: 2, b: 1 }), 'key order does not change the hash');
  assert.equal(basisHash({ label: '中文', list: [3, { z: true, a: null }] }), sha('{"label":"中文","list":[3,{"a":null,"z":true}]}'));
  assert.equal(basisHash(null), sha('null'));
});

test('buildDraftRecord takes the minimum analysis n and aggregates q conservatively', () => {
  const selection = selectionOf(['Zm00001d050001', 'Zm00001d050002', 'Zm00001d050003']);
  const details = new Map<string, HypothesisDetail>([
    ['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', { analysisN: 84, nEff: 130, ciLow: 0.24, qValue: 0.01 })],
    ['Zm00001d050002', detailOf('Zm00001d050002', 'hyp-p2', { analysisN: 60, nEff: 71, ciLow: 0.05, qValue: null })],
    ['Zm00001d050003', detailOf('Zm00001d050003', 'hyp-p3', { analysisN: 93, nEff: 93, ciLow: -0.02, qValue: 0.04 })],
  ]);
  const record = buildDraftRecord(selection, details, completeInput(), '2026-11-04T08:00:00Z');
  assert.equal(record.n.analysisN, 60, 'the minimum analysis n is the package n, never the max');
  assert.equal(record.n.nEff, 71, 'n_eff comes from the same member as the minimum n');
  assert.equal(record.n.ciLow, 0.05, 'the CI lower bound comes from that same member');
  assert.equal(record.qStatus, 'raw_p_only');

  const noQ = new Map<string, HypothesisDetail>([
    ['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', { qValue: 0.01 })],
    ['Zm00001d050002', detailOf('Zm00001d050002', 'hyp-p2', { qValue: null, p: null })],
  ]);
  assert.equal(
    buildDraftRecord(selectionOf(['Zm00001d050001', 'Zm00001d050002']), noQ, completeInput(), '2026-11-04T08:00:00Z').qStatus,
    'not_recorded',
    'one member without a readable p/q makes the package q not_recorded',
  );

  const allQ = new Map<string, HypothesisDetail>([
    ['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1', { qValue: 0.01 })],
  ]);
  assert.equal(
    buildDraftRecord(selectionOf(['Zm00001d050001']), allQ, completeInput(), '2026-11-04T08:00:00Z').qStatus,
    'family_corrected',
  );
});

test('a second save keeps both drafts and marks the first superseded', () => {
  const storage = store();
  const selection = selectionOf(['Zm00001d050001']);
  const details = new Map([['Zm00001d050001', detailOf('Zm00001d050001', 'hyp-p1')]]);

  // The builder has no storage, so the caller adds `supersedes`; every save
  // still goes through the append-only `appendPackageRecord`.
  const first: PackageRecord = {
    ...buildDraftRecord(selection, details, completeInput(), '2026-11-04T08:00:00Z'),
    supersedes: null,
  };
  appendPackageRecord(storage, first);
  const second: PackageRecord = {
    ...buildDraftRecord(
      selection,
      details,
      completeInput({ reason: '第二次：budget 改成 45' }),
      '2026-11-04T09:00:00Z',
    ),
    supersedes: first.packageId,
  };
  const history = appendPackageRecord(storage, second);

  assert.equal(history.length, 2, 'both drafts stay in the history');
  assert.deepEqual(history.map((entry) => entry.draftState), ['superseded', 'draft']);
  assert.equal(history[1].reason, '第二次：budget 改成 45');
  assert.equal(history[1].supersedes, 'pkg-M500T500');
  assert.equal(history[0].createdAt, '2026-11-04T08:00:00Z');
  assert.deepEqual(readPackageRecords(storage).map((entry) => entry.createdAt),
    ['2026-11-04T08:00:00Z', '2026-11-04T09:00:00Z'], 'nothing is deleted or reordered');
});
