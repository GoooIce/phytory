// Ticket 09: the tier-aware pre-export claim check.
//
// The seams are the module's exported functions: the seven checks, the
// forbidden-wording scan, the audit record and the local-brief text. Nothing
// here touches the registry, the server or a policy file; the only write is
// `genieyumi.export.audit.v1` through the injected storage.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { PackageRecord } from '../package/record.ts';
import { renderPackageSheet } from '../package/record.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';
import {
  AUDIT_STORAGE_KEY,
  CLAIM_WORDING,
  SCREENING_N_FLOOR,
  WET_LAB_CAVEAT,
  appendAudit,
  auditCanonicalJson,
  buildAudit,
  buildInternalBrief,
  exportDecision,
  findForbiddenWording,
  readAudits,
  runClaimChecks,
  sha256Hex,
  type CheckId,
  type ClaimCheck,
  type ExportAudit,
  type ExportTier,
  type SelectionEntry,
} from './claim-check.ts';

// ---------------------------------------------------------------------------
// Fixtures: one package record plus its members' read-only detail payloads.
// ---------------------------------------------------------------------------

interface MemberOptions {
  id?: string;
  revision?: number;
  status?: string;
  qValue?: number | null;
  p?: number | null;
  qBatch?: string | null;
  analysisN?: number | null;
  nEff?: number | null;
  minN?: number | null;
  datasetVersion?: string | null;
  confounderType?: string | null;
  confounderScope?: string | null;
  thresholdProvenance?: string | null;
  noRun?: boolean;
}

function memberOf(overrides: MemberOptions = {}): HypothesisDetail {
  const id = overrides.id ?? 'hyp-c1';
  const revision = overrides.revision ?? 2;
  const analysisN = overrides.analysisN ?? 84;
  const decision: Record<string, any> = {
    alpha: 0.05,
    direction: 'positive',
    min_effect: 0.25,
    min_n: overrides.minN ?? 30,
    n_eff_hint: overrides.nEff ?? 90,
  };
  if (overrides.thresholdProvenance !== null && overrides.thresholdProvenance !== undefined) {
    decision.threshold_provenance = overrides.thresholdProvenance;
  }
  const primary: Record<string, any> = {
    task_type: 'partial_correlation',
    condition: 'ln',
    decision,
  };
  if (overrides.confounderType !== undefined) primary.confounder_type = overrides.confounderType;
  if (overrides.confounderScope !== undefined) primary.confounder_scope = overrides.confounderScope;
  const run = {
    run_id: `run-${id}`,
    outcome: overrides.status ?? 'supported',
    failure_mode: null,
    q_value: overrides.qValue ?? null,
    q_batch: overrides.qBatch === undefined ? 'qb-1' : overrides.qBatch,
    family_size: 5,
    n: analysisN,
    p: overrides.p === undefined ? 0.001 : overrides.p,
    ci_low: 0.21,
    ci_high: 0.55,
    metrics: {
      n: analysisN,
      p: overrides.p === undefined ? 0.001 : overrides.p,
      ci_low: 0.21,
      ci_high: 0.55,
      rho: 0.42,
    },
  };
  return {
    dataset_version: overrides.datasetVersion === undefined ? 'ds20261017.0' : overrides.datasetVersion,
    hypothesis: {
      hypothesis_id: id,
      status: overrides.status ?? 'supported',
      status_error: null,
      current_revision: revision,
      condition: 'ln',
      pair: {
        src: { type: 'gene', id: `gene-${id}`, label: null },
        dst: { type: 'metabolite', id: 'M100T100', label: null },
      },
      floor: 0.25,
      min_n: overrides.minN ?? 30,
      q_status: overrides.qValue === null || overrides.qValue === undefined ? 'raw_p_only' : 'family_corrected',
    },
    pair: {
      src: { type: 'gene', id: `gene-${id}`, label: null },
      dst: { type: 'metabolite', id: 'M100T100', label: null },
    },
    condition: 'ln',
    current_revision: {
      revision,
      claim: `claim ${id}`,
      decision_spec: { primary, secondary: [] },
    },
    investigations: overrides.noRun === true
      ? []
      : [{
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

interface RecordOptions {
  packageId?: string;
  geneIds?: string[];
  identity?: PackageRecord['identity'];
  reason?: string;
  consequence?: string;
  draftState?: PackageRecord['draftState'];
}

function packageOf(overrides: RecordOptions = {}): PackageRecord {
  const packageId = overrides.packageId ?? 'pkg-M100T100';
  const geneIds = overrides.geneIds ?? ['hyp-c1'];
  return {
    schemaVersion: 1,
    packageId,
    metabolite: { type: 'metabolite', id: 'M100T100', label: null, method: 'targeted LC-MS/MS（根系）' },
    genes: geneIds.map((hypothesisId) => ({
      hypothesisId,
      gene: { type: 'gene', id: `gene-${hypothesisId}`, label: null },
      pairKey: `gene:gene-${hypothesisId}>metabolite:M100T100`,
      revision: 2,
      floor: 0.25,
      status: 'supported',
      conditionCaliber: 'ln_level',
    })),
    controlPool: '60 份自交系 × 2 生物学重复',
    sourceBatch: 'B-ln-exploratory-2026-11-03',
    condition: 'ln',
    conditionCaliber: 'ln_level',
    selectionRules: { frozen: true, rule: 'condition=ln；p_adj<0.05', exploratoryOnly: true },
    qStatus: 'family_corrected',
    n: { analysisN: 84, nEff: 90, ciLow: 0.21 },
    identity: overrides.identity ?? { status: 'confirmed', missing: [] },
    consequence: {
      text: overrides.consequence ?? '若本包可检测到该关联，则进入下一季 panel 候选；不改写 registry status。',
      source: 'human',
      revision: 2,
      basisSha256: 'a'.repeat(64),
    },
    budget: 60,
    operator: 'postdoc',
    reason: overrides.reason ?? 'B+C 名额：两个基因共享一个代谢物方法。',
    stoppingRule: 'CI 下界 <0.20 或反向显著即停止该包。',
    draftState: overrides.draftState ?? 'draft',
    exportTier: 'internal_brief',
    supersedes: null,
    createdAt: '2026-11-04T08:00:00Z',
    updatedAt: '2026-11-04T08:00:00Z',
  };
}

/**
 * A package whose first six checks resolve: a recorded q in one batch, the
 * pre-registered threshold label, a recorded within-modality confounder,
 * confirmed identity, n ≥ 60 with no 2× drop. The wet-lab check never resolves.
 */
function cleanInput(tier: ExportTier = 'internal_brief') {
  const record = packageOf();
  return {
    tier,
    packages: [{
      record,
      members: [memberOf({
        qValue: 0.01,
        confounderType: 'metabolite',
        confounderScope: 'within_modality',
        thresholdProvenance: 'pre_registered',
        nEff: 90,
      })],
    }],
  };
}

function checkOf(checks: ClaimCheck[], id: CheckId): ClaimCheck {
  const found = checks.find((entry) => entry.id === id);
  assert.ok(found !== undefined, `check ${id} must exist`);
  return found as ClaimCheck;
}

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => { map.set(key, value); },
    dump: () => Object.fromEntries(map),
  };
}

// ---------------------------------------------------------------------------
// The seven checks, one by one.
// ---------------------------------------------------------------------------

test('q_not_recorded: a recorded numeric q on every current-revision primary run resolves', () => {
  const report = runClaimChecks(cleanInput());
  const check = checkOf(report.checks, 'q_not_recorded');
  assert.equal(check.status, 'resolved');
  assert.match(check.detail, /q/);
  assert.deepEqual(check.packageIds, ['pkg-M100T100']);
});

test('q_not_recorded: a raw p without q is unresolved and names the package', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: null, p: 0.002, thresholdProvenance: 'pre_registered', confounderType: 'root_trait' })],
    }],
  });
  const check = checkOf(report.checks, 'q_not_recorded');
  assert.equal(check.status, 'unresolved');
  assert.match(check.detail, /q not recorded/);
  assert.deepEqual(check.packageIds, ['pkg-M100T100']);
  assert.ok(check.locate.some((entry) => entry.kind === 'hypothesis' && entry.id === 'hyp-c1'));
});

test('q_not_recorded: no run at all is not_recorded, never resolved', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{ record: packageOf(), members: [memberOf({ noRun: true, thresholdProvenance: 'pre_registered' })] }],
  });
  assert.equal(checkOf(report.checks, 'q_not_recorded').status, 'not_recorded');
});

test('post_hoc_threshold: a pre_registered label resolves, post_hoc is unresolved, absent is not_recorded', () => {
  const pre = runClaimChecks(cleanInput());
  assert.equal(checkOf(pre.checks, 'post_hoc_threshold').status, 'resolved');

  const post = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: 0.01, confounderType: 'root_trait', thresholdProvenance: 'post_hoc' })],
    }],
  });
  const postCheck = checkOf(post.checks, 'post_hoc_threshold');
  assert.equal(postCheck.status, 'unresolved');
  assert.match(postCheck.detail, /post_hoc/);

  // ADR 0017: the field is not implemented, so a missing label reads
  // `not_recorded` and says so.
  const absent = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: 0.01, confounderType: 'root_trait' })],
    }],
  });
  const absentCheck = checkOf(absent.checks, 'post_hoc_threshold');
  assert.equal(absentCheck.status, 'not_recorded');
  assert.match(absentCheck.detail, /threshold_provenance/);
  assert.match(absentCheck.detail, /not_recorded/);
});

test('suspected_mediator: a third-modality confounder is unresolved with the fixed candidate-mediator caveat', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: 0.01, confounderType: 'root_trait', confounderScope: 'third_modality', thresholdProvenance: 'pre_registered' })],
    }],
  });
  const check = checkOf(report.checks, 'suspected_mediator');
  assert.equal(check.status, 'unresolved');
  assert.match(check.detail, /candidate mediator/);
  assert.match(check.detail, /候选中介/);
});

test('suspected_mediator: a microbe confounder is unresolved too', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: 0.01, confounderType: 'microbe', thresholdProvenance: 'pre_registered' })],
    }],
  });
  assert.equal(checkOf(report.checks, 'suspected_mediator').status, 'unresolved');
});

test('suspected_mediator: a recorded within-modality confounder resolves; a missing one is not_recorded', () => {
  const resolved = runClaimChecks(cleanInput());
  assert.equal(checkOf(resolved.checks, 'suspected_mediator').status, 'resolved');

  const missing = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: 0.01, thresholdProvenance: 'pre_registered' })],
    }],
  });
  assert.equal(checkOf(missing.checks, 'suspected_mediator').status, 'not_recorded');
});

test('suspected_mediator reads the same confounder the evidence strip prints', () => {
  // The third modality is recorded on the run's metrics only, not in the
  // decision spec. The strip already shows the caveat; the claim check must
  // agree instead of reading `not_recorded` from the empty spec.
  const member = memberOf({ qValue: 0.01, thresholdProvenance: 'pre_registered' });
  const run = member.investigations?.[0]?.latest_run as Record<string, any>;
  run.metrics.confounder_type = 'root_trait';
  run.metrics.confounder_id = 'TRAIT_RL';
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{ record: packageOf(), members: [member] }],
  });
  const check = checkOf(report.checks, 'suspected_mediator');
  assert.equal(check.status, 'unresolved');
  assert.match(check.detail, /候选中介/);
  assert.match(check.detail, /root_trait/);
  assert.equal(report.blocked, false, 'internal_brief keeps the caveat as a named limitation');
});

test('identity: confirmed resolves, failed is unresolved, an absent record lists what is missing', () => {
  const confirmed = runClaimChecks(cleanInput());
  assert.equal(checkOf(confirmed.checks, 'identity').status, 'resolved');

  const failed = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf({ identity: { status: 'failed', missing: ['MS2=absent'] } }),
      members: [memberOf({ qValue: 0.01, confounderType: 'root_trait', thresholdProvenance: 'pre_registered' })],
    }],
  });
  assert.equal(checkOf(failed.checks, 'identity').status, 'unresolved');

  const absent = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf({ identity: { status: 'not_recorded', missing: ['MS2 未记录', '标准品未记录'] } }),
      members: [memberOf({ qValue: 0.01, confounderType: 'root_trait', thresholdProvenance: 'pre_registered' })],
    }],
  });
  const check = checkOf(absent.checks, 'identity');
  assert.equal(check.status, 'not_recorded');
  assert.match(check.detail, /MS2 未记录/);
  assert.ok(check.locate.some((entry) => entry.kind === 'package' && entry.id === 'pkg-M100T100'));
});

test('power: n below the screening floor is unresolved', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: 0.01, confounderType: 'root_trait', thresholdProvenance: 'pre_registered', analysisN: SCREENING_N_FLOOR - 20, nEff: 40 })],
    }],
  });
  const check = checkOf(report.checks, 'power');
  assert.equal(check.status, 'unresolved');
  assert.ok(check.detail.includes(String(SCREENING_N_FLOOR)));
});

test('power: n below the declared min_n is unresolved even above the screening floor', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({
        qValue: 0.01,
        confounderType: 'root_trait',
        thresholdProvenance: 'pre_registered',
        analysisN: 80,
        minN: 93,
        nEff: 80,
      })],
    }],
  });
  const check = checkOf(report.checks, 'power');
  assert.equal(check.status, 'unresolved');
  assert.match(check.detail, /min_n/);
});

test('power: an n_eff / analysis n drop above 2x is unresolved', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({
        qValue: 0.01,
        confounderType: 'root_trait',
        thresholdProvenance: 'pre_registered',
        analysisN: 84,
        nEff: 205,
      })],
    }],
  });
  const check = checkOf(report.checks, 'power');
  assert.equal(check.status, 'unresolved');
  assert.match(check.detail, /n_eff/);
});

test('power: a missing analysis n is not_recorded', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ noRun: true, thresholdProvenance: 'pre_registered' })],
    }],
  });
  assert.equal(checkOf(report.checks, 'power').status, 'not_recorded');
});

test('batch_drift: two q batches are unresolved, one batch resolves, all null is not_recorded', () => {
  const drifted = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf({ geneIds: ['hyp-c1', 'hyp-c2'] }),
      members: [
        memberOf({ id: 'hyp-c1', qValue: 0.01, qBatch: 'qb-1', confounderType: 'root_trait', thresholdProvenance: 'pre_registered' }),
        memberOf({ id: 'hyp-c2', qValue: 0.02, qBatch: 'qb-2', confounderType: 'root_trait', thresholdProvenance: 'pre_registered' }),
      ],
    }],
  });
  const check = checkOf(drifted.checks, 'batch_drift');
  assert.equal(check.status, 'unresolved');
  assert.match(check.detail, /qb-1/);
  assert.match(check.detail, /qb-2/);

  const one = runClaimChecks(cleanInput());
  assert.equal(checkOf(one.checks, 'batch_drift').status, 'resolved');

  const none = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf(),
      members: [memberOf({ qValue: 0.01, qBatch: null, confounderType: 'root_trait', thresholdProvenance: 'pre_registered' })],
    }],
  });
  assert.equal(checkOf(none.checks, 'batch_drift').status, 'not_recorded');
});

test('batch_drift: two dataset versions are unresolved', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf({ geneIds: ['hyp-c1', 'hyp-c2'] }),
      members: [
        memberOf({ id: 'hyp-c1', qValue: 0.01, qBatch: 'qb-1', confounderType: 'root_trait', thresholdProvenance: 'pre_registered' }),
        memberOf({ id: 'hyp-c2', qValue: 0.02, qBatch: 'qb-1', datasetVersion: 'ds20261018.0', confounderType: 'root_trait', thresholdProvenance: 'pre_registered' }),
      ],
    }],
  });
  assert.equal(checkOf(report.checks, 'batch_drift').status, 'unresolved');
});

test('batch_drift: one recorded batch and one null batch is not_recorded, never resolved', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf({ geneIds: ['hyp-c1', 'hyp-c2'] }),
      members: [
        memberOf({ id: 'hyp-c1', qValue: 0.01, qBatch: 'qb-1', confounderType: 'root_trait', thresholdProvenance: 'pre_registered' }),
        memberOf({ id: 'hyp-c2', qValue: 0.02, qBatch: null, confounderType: 'root_trait', thresholdProvenance: 'pre_registered' }),
      ],
    }],
  });
  const check = checkOf(report.checks, 'batch_drift');
  assert.equal(check.status, 'not_recorded', 'a missing batch is not evidence of one batch');
  assert.match(check.detail, /q_batch not recorded/);
  assert.match(check.detail, /hyp-c2/, 'the member without a batch is named');
  assert.deepEqual(check.packageIds, ['pkg-M100T100']);
  assert.notEqual(check.status, 'resolved', 'one missing batch is not a pass');
});

test('wet_lab_contradiction: never resolved by assumption, always the fixed caveat', () => {
  for (const input of [cleanInput(), { tier: 'manuscript_export' as ExportTier, packages: [] }]) {
    const check = checkOf(runClaimChecks(input).checks, 'wet_lab_contradiction');
    assert.equal(check.status, 'not_recorded');
    assert.equal(check.detail, WET_LAB_CAVEAT);
  }
  assert.match(WET_LAB_CAVEAT, /没有可比的湿实验记录/);
});

test('the report always lists the seven checks in a fixed order and no score', () => {
  const report = runClaimChecks(cleanInput());
  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    ['q_not_recorded', 'post_hoc_threshold', 'suspected_mediator', 'identity', 'power', 'batch_drift', 'wet_lab_contradiction'],
  );
  for (const check of report.checks) {
    assert.equal(typeof check.label, 'string');
    assert.equal(typeof check.detail, 'string');
    assert.ok(['resolved', 'unresolved', 'not_recorded'].includes(check.status));
    assert.ok(Array.isArray(check.packageIds));
    assert.ok(Array.isArray(check.locate));
    assert.equal(Object.keys(check).includes('score'), false);
    // Every row carries a locate action, resolved or not.
    assert.ok(check.locate.length > 0, `${check.id} carries a locate action`);
  }
});

// ---------------------------------------------------------------------------
// Tier policy.
// ---------------------------------------------------------------------------

test('internal_brief never blocks: unresolved checks become named limitations', () => {
  const report = runClaimChecks({
    tier: 'internal_brief',
    packages: [{
      record: packageOf({ identity: { status: 'not_recorded', missing: ['MS2 未记录'] } }),
      members: [memberOf({ qValue: null, p: 0.002, thresholdProvenance: 'post_hoc', confounderType: 'root_trait' })],
    }],
  });
  assert.equal(report.tier, 'internal_brief');
  assert.equal(report.blocked, false);
  assert.deepEqual(report.blockers, []);
  const unresolved = report.checks.filter((entry) => entry.status !== 'resolved').map((entry) => entry.id);
  assert.ok(unresolved.includes('q_not_recorded'));
  assert.ok(unresolved.includes('post_hoc_threshold'));
  assert.ok(unresolved.includes('identity'));
  assert.ok(unresolved.includes('wet_lab_contradiction'));
});

test('manuscript_export blocks while any check is unresolved and names every blocker', () => {
  const report = runClaimChecks({
    tier: 'manuscript_export',
    packages: [{
      record: packageOf({ identity: { status: 'failed', missing: ['MS2=absent'] } }),
      members: [memberOf({ qValue: null, p: 0.002, thresholdProvenance: 'post_hoc', confounderType: 'root_trait' })],
    }],
  });
  assert.equal(report.tier, 'manuscript_export');
  assert.equal(report.blocked, true);
  assert.ok(report.blockers.includes('q_not_recorded'));
  assert.ok(report.blockers.includes('post_hoc_threshold'));
  assert.ok(report.blockers.includes('identity'));
  assert.ok(report.blockers.includes('wet_lab_contradiction'));
  // Every non-resolved check is a blocker, and nothing resolved is.
  for (const check of report.checks) {
    assert.equal(report.blockers.includes(check.id), check.status !== 'resolved');
  }
});

test('manuscript_export keeps the wet-lab row as the only remaining blocker', () => {
  const report = runClaimChecks(cleanInput('manuscript_export'));
  const open = report.checks.filter((entry) => entry.status !== 'resolved');
  assert.deepEqual(open.map((entry) => entry.id), ['wet_lab_contradiction']);
  // The wet-lab row can never resolve by assumption, so the tier is still
  // blocked by it and by nothing else: the other six checks resolve.
  assert.deepEqual(report.blockers, ['wet_lab_contradiction']);
});

test('the wording is descriptive in both tiers', () => {
  assert.equal(CLAIM_WORDING, 'descriptive');
  const audit = buildAudit(cleanInput(), runClaimChecks(cleanInput()).checks, 'f'.repeat(64), [], '2026-11-04T08:00:00Z');
  assert.equal(audit.claimWording, 'descriptive');
});

// ---------------------------------------------------------------------------
// Forbidden wording.
// ---------------------------------------------------------------------------

test('forbidden wording: causal language is found', () => {
  for (const text of [
    'this gene drives the metabolite',
    'a causal effect on NUE',
    'causally linked',
    '导致 NUE 下降',
    '因果关系',
  ]) {
    const found = findForbiddenWording(text);
    assert.equal(found.length > 0, true, `expected a match for ${text}`);
    assert.equal(found[0].id, 'causal');
  }
});

test('forbidden wording: discovery rate, external validation and recommendation are found', () => {
  assert.deepEqual(findForbiddenWording('discovery rate 0.3').map((entry) => entry.id), ['discovery_rate']);
  assert.deepEqual(findForbiddenWording('发现率 30').map((entry) => entry.id), ['discovery_rate']);
  for (const text of ['externally validated', 'a validated instrument', '已实验验证', '实验验证通过']) {
    assert.deepEqual(findForbiddenWording(text).map((entry) => entry.id), ['external_validation'], text);
  }
  for (const text of ['we recommend this package', 'recommended for planting', '推荐种 A', '建议种 B', '应该种 C']) {
    assert.deepEqual(findForbiddenWording(text).map((entry) => entry.id), ['recommendation'], text);
  }
});

test('forbidden wording: the fixed negation phrase never trips the scan', () => {
  assert.deepEqual(findForbiddenWording('screening decision, not experimental validation'), []);
  assert.deepEqual(findForbiddenWording('未经验证'), []);
  // A clean package sheet carries the required footer and no violation.
  const sheet = renderPackageSheet(packageOf());
  assert.ok(sheet.includes('screening decision, not experimental validation'));
  assert.deepEqual(findForbiddenWording(sheet), []);
});

test('forbidden wording: paper-comparable is blocked and the fixed footer is not', () => {
  for (const text of ['paper-comparable accuracy', 'a paper comparable result', 'PAPER-COMPARABLE numbers']) {
    assert.deepEqual(
      findForbiddenWording(text).map((entry) => entry.id),
      ['paper_comparability'],
      text,
    );
  }
  // The shared negation list keeps the required footer and the checkbox phrase
  // out of the scan.
  assert.deepEqual(findForbiddenWording('screening decision, not experimental validation'), []);
  assert.deepEqual(findForbiddenWording('not experimentally validated; a screening decision'), []);
  assert.deepEqual(findForbiddenWording('未经验证'), []);
  // A package sheet's own footer is not a violation either.
  assert.deepEqual(findForbiddenWording(renderPackageSheet(packageOf())), []);

  const input = cleanInput('internal_brief');
  const decision = exportDecision(input, runClaimChecks(input).checks, findForbiddenWording('paper-comparable'));
  assert.equal(decision.blocked, true, 'paper-comparable blocks the export');
  assert.equal(decision.wordingViolations[0].id, 'paper_comparability');
});

test('forbidden wording: a match blocks both tiers even when every check resolves', () => {
  const input = cleanInput('internal_brief');
  const clean = runClaimChecks(input);
  const violations = findForbiddenWording('this gene drives the metabolite');
  assert.equal(violations.length, 1);

  const internal = exportDecision(input, clean.checks, violations);
  assert.equal(internal.blocked, true);
  assert.equal(internal.wordingViolations[0].id, 'causal');

  const manuscript = exportDecision({ ...input, tier: 'manuscript_export' }, clean.checks, violations);
  assert.equal(manuscript.blocked, true);

  const noViolation = exportDecision(input, clean.checks, []);
  assert.equal(noViolation.blocked, false);
});

// ---------------------------------------------------------------------------
// The audit record.
// ---------------------------------------------------------------------------

const NOW = '2026-11-04T09:00:00Z';

const selections: SelectionEntry[] = [
  { packageId: 'pkg-M100T100', status: 'selected', reason: '两个基因共享一个代谢物方法，每盆成本最低。' },
  { packageId: 'pkg-M200T200', status: 'rejected', reason: 'identity 未确认，本季不种。' },
];

test('the audit carries the tier, wording, hash, limitations, rejected and selected reasons', () => {
  const report = runClaimChecks(cleanInput('internal_brief'));
  const audit = buildAudit(cleanInput('internal_brief'), report.checks, 'b'.repeat(64), selections, NOW);
  assert.deepEqual(Object.keys(audit).sort(), [
    'checks',
    'claimWording',
    'contentSha256',
    'createdAt',
    'limitations',
    'rejectedPackages',
    'schemaVersion',
    'selections',
    'tier',
  ]);
  assert.equal(audit.schemaVersion, 1);
  assert.equal(audit.tier, 'internal_brief');
  assert.equal(audit.claimWording, 'descriptive');
  assert.equal(audit.contentSha256, 'b'.repeat(64));
  assert.equal(audit.createdAt, NOW);
  assert.equal(audit.checks.length, 7);
  assert.deepEqual(audit.rejectedPackages, [{ packageId: 'pkg-M200T200', reason: 'identity 未确认，本季不种。' }]);
  assert.deepEqual(audit.selections, [{ packageId: 'pkg-M100T100', reason: '两个基因共享一个代谢物方法，每盆成本最低。' }]);
  assert.equal(audit.limitations.length, 1);
  assert.deepEqual(audit.limitations[0], {
    checkId: 'wet_lab_contradiction',
    status: 'not_recorded',
    text: WET_LAB_CAVEAT,
  });
});

test('the audit has no filesystem path, no score and no percentage', () => {
  const report = runClaimChecks(cleanInput('manuscript_export'));
  const json = JSON.stringify(buildAudit(cleanInput('manuscript_export'), report.checks, 'c'.repeat(64), selections, NOW));
  assert.equal(/\/Users\/|\/home\/|\/tmp\/|file:\/\//.test(json), false);
  assert.equal(json.includes('"score"'), false);
  assert.equal(/%/.test(json), false);
  assert.equal(/percentage|support rate|confidence/i.test(json), false);
});

test('the audit is append-only and keeps every earlier record', () => {
  const storage = memoryStorage();
  const report = runClaimChecks(cleanInput());
  const first = buildAudit(cleanInput(), report.checks, 'd'.repeat(64), selections, NOW);
  const second: ExportAudit = { ...first, contentSha256: 'e'.repeat(64), createdAt: '2026-11-04T10:00:00Z' };

  assert.deepEqual(appendAudit(storage, first).map((entry) => entry.contentSha256), ['d'.repeat(64)]);
  const after = appendAudit(storage, second);
  assert.deepEqual(after.map((entry) => entry.contentSha256), ['d'.repeat(64), 'e'.repeat(64)]);
  assert.deepEqual(readAudits(storage).map((entry) => entry.createdAt), [NOW, '2026-11-04T10:00:00Z']);
  // The documented key holds the appended list; nothing else is written.
  assert.deepEqual(Object.keys(storage.dump()), [AUDIT_STORAGE_KEY]);
  assert.equal(AUDIT_STORAGE_KEY, 'genieyumi.export.audit.v1');
});

test('the hash is deterministic for the same canonical payload', async () => {
  const report = runClaimChecks(cleanInput());
  const input = cleanInput();
  const first = auditCanonicalJson(input, report.checks, selections, NOW);
  const second = auditCanonicalJson(cleanInput(), report.checks, selections, NOW);
  assert.equal(first, second);
  const hashA = await sha256Hex(first);
  const hashB = await sha256Hex(second);
  assert.match(hashA, /^[0-9a-f]{64}$/);
  assert.equal(hashA, hashB);

  const audit = buildAudit(input, report.checks, hashA, selections, NOW);
  assert.equal(audit.contentSha256, await sha256Hex(auditCanonicalJson(input, report.checks, selections, NOW)));
});

test('readAudits tolerates corrupt, absent and foreign data', () => {
  assert.deepEqual(readAudits(null), []);
  assert.deepEqual(readAudits(memoryStorage()), []);
  const storage = memoryStorage();
  storage.setItem(AUDIT_STORAGE_KEY, '{not json');
  assert.deepEqual(readAudits(storage), []);
  storage.setItem(AUDIT_STORAGE_KEY, JSON.stringify({ audits: [{ schemaVersion: 2 }] }));
  assert.deepEqual(readAudits(storage), []);
});

// ---------------------------------------------------------------------------
// The local brief.
// ---------------------------------------------------------------------------

test('buildInternalBrief carries the sheets, limitations, excluded packages, reasons, watermark and claim footer', () => {
  const input = cleanInput('internal_brief');
  const report = runClaimChecks(input);
  const brief = buildInternalBrief(input, report.checks, 'f'.repeat(64), NOW, selections);

  assert.ok(brief.includes('watermark'), 'a visible watermark');
  assert.ok(brief.includes('internal_brief'));
  assert.ok(brief.includes('f'.repeat(64)), 'the content hash');
  assert.ok(brief.includes(NOW));
  assert.ok(brief.includes('screening decision, not experimental validation'), 'the claim footer');
  assert.ok(brief.includes('不能声称已验证'), 'the wet-lab limitation');
  assert.ok(brief.includes('wet_lab_contradiction'));
  assert.ok(brief.includes('pkg-M200T200'), 'the rejected package is named');
  assert.ok(brief.includes('identity 未确认，本季不种。'), 'the rejection reason');
  assert.ok(brief.includes('两个基因共享一个代谢物方法'), 'the selection reason');
  assert.ok(brief.includes('pkg-M100T100'));
  // The selected package's own sheet text is embedded.
  assert.ok(brief.includes(renderPackageSheet(packageOf()).split('\n')[0]));
  assert.deepEqual(findForbiddenWording(brief), [], 'the brief itself never carries forbidden wording');
});

test('buildInternalBrief can be called with a bare CheckInput and still names the limitations', () => {
  const input = cleanInput('internal_brief');
  const report = runClaimChecks(input);
  const brief = buildInternalBrief(input, report.checks, 'a'.repeat(64), NOW);
  assert.ok(brief.includes('wet_lab_contradiction'));
  assert.ok(brief.includes('screening decision, not experimental validation'));
  assert.deepEqual(findForbiddenWording(brief), []);
});

test('buildInternalBrief excludes a rejected package from the embedded sheets', () => {
  const input = {
    tier: 'internal_brief' as ExportTier,
    packages: [
      { record: packageOf({ packageId: 'pkg-keep' }), members: [memberOf({ qValue: 0.01 })] },
      {
        record: packageOf({ packageId: 'pkg-drop', geneIds: ['hyp-c2'] }),
        members: [memberOf({ id: 'hyp-c2', qValue: 0.01 })],
      },
    ],
  };
  const report = runClaimChecks(input);
  const brief = buildInternalBrief(input, report.checks, 'a'.repeat(64), NOW, [
    { packageId: 'pkg-keep', status: 'selected', reason: '名额内保留' },
    { packageId: 'pkg-drop', status: 'rejected', reason: 'identity 未确认，本季不种。' },
  ]);
  assert.ok(brief.includes('pkg-keep'));
  assert.ok(brief.includes('- pkg-drop · identity 未确认，本季不种。'), 'the rejected package is listed with its reason');
  // Its own sheet body is not part of the export text.
  assert.equal(brief.includes('package: pkg-drop'), false);
});
