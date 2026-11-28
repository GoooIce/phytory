// Ticket 14: same-panel holdout vs independent lines.
//
// The holdout task (`holdout_replication`) splits the *same* 239-line panel
// three ways (`kinship_within`, hash, parity), so none of them is independent
// validation. Only the Stage 1 72-line panel is `independent lines`, and its
// wet lab has not run. These tests pin the two groups apart: different words,
// different shapes, a separate block, and both n plus the split policy always
// visible. Missing stays `not_recorded`, never `0`.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { HypothesisDetail } from './ledger.ts';
import {
  HOLDOUT_TEXT,
  STAGE1_FACTS,
  holdoutFacts,
  holdoutLabel,
  type HoldoutFacts,
} from './holdout.ts';

/** A detail whose holdout investigation carries the given run metrics. */
function detailWith(investigations: Array<Record<string, any>>): HypothesisDetail {
  return {
    hypothesis: { hypothesis_id: 'hyp-1', current_revision: 2 },
    current_revision: { revision: 2 },
    investigations,
  } as unknown as HypothesisDetail;
}

function holdoutInvestigation(
  metrics: Record<string, any> | null,
  extra: Record<string, any> = {},
): Record<string, any> {
  const run = metrics === null
    ? null
    : {
      run_id: 'run-holdout',
      outcome: 'supported',
      failure_mode: null,
      q_value: null,
      metrics,
      ...extra,
    };
  return {
    investigation_id: 'inv-holdout',
    revision: 2,
    task_type: 'holdout_replication',
    primary: false,
    execution_status: 'done',
    latest_run: run,
    run_count: run === null ? 0 : 1,
    truncated: false,
    runs: run === null ? [] : [run],
  };
}

/** `_run_holdout` on the 239-line panel with a kinship split. */
const kinshipMetrics = {
  n: 223,
  n_discovery: 112,
  n_holdout: 111,
  rho: 0.372,
  p: 0.0004,
  ci_low: 0.198,
  ci_high: 0.522,
  discovery_rho: 0.421,
  discovery_p: 1e-6,
  holdout_policy: 'kinship_within',
  split_policy: 'kinship_global',
  split_clusters: 8,
};

/** Every string the same-panel group would render. */
function samePanelText(facts: HoldoutFacts): string[] {
  return [
    facts.label,
    facts.labelZh,
    facts.note,
    facts.warning ?? '',
    facts.nText,
    facts.policyText,
    facts.estimatesText,
    facts.compareNote ?? '',
    ...facts.estimates.flatMap((row) => [row.label, row.text]),
  ];
}

test('a kinship holdout is a same-panel split with both n and the policy', () => {
  const facts = holdoutFacts(detailWith([holdoutInvestigation(kinshipMetrics)]));

  assert.equal(facts.kind, 'same_panel');
  assert.equal(facts.policy, 'kinship_within');
  assert.equal(facts.label, 'same-panel split');
  assert.equal(facts.labelZh, '同批材料分半');
  assert.equal(holdoutLabel(facts), 'same-panel split（同批材料分半）');
  assert.equal(facts.shape, 'solid');
  assert.equal(facts.hatched, false);
  assert.equal(facts.warning, null);
  assert.equal(facts.discoveryN, 112);
  assert.equal(facts.holdoutN, 111);
  assert.equal(facts.taskRecorded, true);
  assert.equal(facts.runRecorded, true);
});

test('a hash holdout changes the label and the shape and warns', () => {
  const kinship = holdoutFacts(detailWith([holdoutInvestigation(kinshipMetrics)]));
  const hash = holdoutFacts(detailWith([holdoutInvestigation({
    ...kinshipMetrics,
    holdout_policy: 'hash',
  })]));

  assert.equal(hash.kind, 'same_panel');
  assert.equal(hash.policy, 'hash');
  assert.equal(hash.label, 'random split, material structure not guaranteed');
  assert.equal(hash.labelZh, '随机分半，材料结构不保证');
  assert.notEqual(hash.label, kinship.label);
  assert.equal(hash.shape, 'hatched');
  assert.equal(hash.hatched, true);
  assert.notEqual(hash.shape, kinship.shape);
  assert.match(hash.warning ?? '', /不保证家系\/亚群结构/);
  assert.equal(hash.discoveryN, 112);
  assert.equal(hash.holdoutN, 111);
  // Still the same panel: the hash fallback never buys independence.
  assert.equal(hash.kind, kinship.kind);
});

test('a parity fallback is same-panel, hatched and named', () => {
  // `split_materials` falls back to `ordered[::2] / ordered[1::2]`; a payload
  // that records that policy names it instead of guessing a kinship split.
  for (const metrics of [
    { ...kinshipMetrics, holdout_policy: 'parity' },
    { ...kinshipMetrics, holdout_policy: null, split_policy: 'parity' },
  ]) {
    const facts = holdoutFacts(detailWith([holdoutInvestigation(metrics)]));
    assert.equal(facts.kind, 'same_panel');
    assert.equal(facts.policy, 'parity');
    assert.equal(facts.label, 'parity fallback (same-panel)');
    assert.equal(facts.shape, 'hatched');
    assert.match(facts.warning ?? '', /奇偶回退/);
    assert.equal(facts.discoveryN, 112);
    assert.equal(facts.holdoutN, 111);
  }
});

test('no holdout task, no run and a preflight skip all stay not_recorded', () => {
  const absent = holdoutFacts(detailWith([]));
  const noRun = holdoutFacts(detailWith([holdoutInvestigation(null)]));
  const skipped = holdoutFacts(detailWith([holdoutInvestigation(
    { preflight: { n: 5, min_n: 30 } },
    { outcome: 'inconclusive', failure_mode: 'n_below_min' },
  )]));

  for (const facts of [absent, noRun, skipped]) {
    assert.equal(facts.kind, 'not_recorded');
    assert.equal(facts.policy, 'not_recorded');
    assert.equal(facts.label, 'not_recorded');
    assert.equal(facts.shape, 'hollow');
    assert.equal(facts.discoveryN, null);
    assert.equal(facts.holdoutN, null);
    // Both n stay present as words; neither is a 0.
    assert.equal(facts.discoveryNText, 'not_recorded');
    assert.equal(facts.holdoutNText, 'not_recorded');
    assert.equal(facts.nText, 'discovery n not_recorded · holdout n not_recorded');
    assert.equal(facts.policyText, 'holdout_policy not_recorded · split_policy not_recorded');
    assert.ok(!/\d/.test(facts.nText), `no digit stands in for an absent n (${facts.nText})`);
    // `95% CI` is the interval's own label; neither ρ nor n may become a 0.
    assert.match(facts.estimatesText, /discovery ρ not_recorded（n not_recorded，95% CI not_recorded）/);
    assert.match(facts.estimatesText, /holdout ρ not_recorded（n not_recorded，95% CI not_recorded）/);
    assert.ok(!/\b0\b/.test(facts.estimatesText), `neither estimate becomes 0 (${facts.estimatesText})`);
    assert.equal(holdoutLabel(facts), 'not_recorded');
  }

  assert.equal(absent.taskRecorded, false);
  assert.equal(absent.runNote, '没有记录 holdout_replication 任务');
  assert.equal(noRun.taskRecorded, true);
  assert.equal(noRun.runRecorded, false);
  assert.equal(noRun.runNote, 'holdout 任务没有 run（未运行）');
  // A preflight skip executed no split: the upper-bound `preflight.n` is not a
  // discovery or holdout n and must not be promoted into one.
  assert.equal(skipped.runRecorded, true);
  assert.equal(skipped.failureMode, 'n_below_min');
  assert.equal(skipped.runNote, 'holdout run 未执行 · n_below_min');
  assert.equal(skipped.splitPolicy, 'not_recorded');
});

test('the current revision primary holdout task is read first, not the first in the array', () => {
  // Two holdout investigations on the same revision: the non-primary one comes
  // first in the payload. The strip, the ledger and this projection all read
  // the current revision's primary task.
  const secondaryFirst = {
    ...holdoutInvestigation({ ...kinshipMetrics, holdout_policy: 'hash', split_policy: 'hash' }),
    investigation_id: 'inv-holdout-secondary',
  };
  const primarySecond = {
    ...holdoutInvestigation(kinshipMetrics),
    investigation_id: 'inv-holdout-primary',
    primary: true,
  };
  const facts = holdoutFacts(detailWith([secondaryFirst, primarySecond]));
  assert.equal(facts.policy, 'kinship_within');
  assert.equal(facts.label, 'same-panel split');

  // Without a primary task the first current-revision task still wins.
  const nonePrimary = holdoutFacts(detailWith([{ ...primarySecond, primary: false }, secondaryFirst]));
  assert.equal(nonePrimary.policy, 'kinship_within', 'payload order decides when nothing is primary');

  // A payload with no current revision prefers the primary task there too.
  const noRevision = holdoutFacts({
    hypothesis: { hypothesis_id: 'hyp-1' },
    investigations: [secondaryFirst, primarySecond],
  } as unknown as HypothesisDetail);
  assert.equal(noRevision.policy, 'kinship_within');
});

test('a holdout run from an older revision is never mixed in', () => {
  const stale = { ...holdoutInvestigation(kinshipMetrics), revision: 1 };
  const facts = holdoutFacts(detailWith([stale]));
  assert.equal(facts.taskRecorded, false);
  assert.equal(facts.kind, 'not_recorded');
  // A payload without a current revision falls back to the recorded one.
  const noRevision = holdoutFacts({
    hypothesis: { hypothesis_id: 'hyp-1' },
    investigations: [stale],
  } as unknown as HypothesisDetail);
  assert.equal(noRevision.policy, 'kinship_within');
  assert.equal(noRevision.discoveryN, 112);
});

test('discovery and holdout keep their own n and CI, never a cross-n rank', () => {
  const facts = holdoutFacts(detailWith([holdoutInvestigation({
    ...kinshipMetrics,
    discovery_ci_low: 0.301,
    discovery_ci_high: 0.528,
  })]));

  const [discovery, holdout] = facts.estimates;
  assert.equal(discovery.key, 'discovery');
  assert.equal(discovery.rho, 0.421);
  assert.equal(discovery.n, 112);
  assert.equal(discovery.ciLow, 0.301);
  assert.equal(discovery.ciHigh, 0.528);
  assert.equal(holdout.key, 'holdout');
  assert.equal(holdout.rho, 0.372);
  assert.equal(holdout.n, 111);
  assert.equal(holdout.ciLow, 0.198);
  assert.equal(holdout.ciHigh, 0.522);
  assert.match(discovery.text, /discovery ρ 0\.421（n 112，95% CI 0\.301–0\.528）/);
  assert.match(holdout.text, /holdout ρ 0\.372（n 111，95% CI 0\.198–0\.522）/);
  assert.equal(facts.compareNote, 'n 不同 · 不做跨 n 比较');
  for (const row of facts.estimates) {
    assert.ok(!/更强|更弱|stronger|weaker/.test(row.text), row.text);
  }
  // The holdout CI is the run's own; the discovery CI is never borrowed.
  assert.equal(
    holdoutFacts(detailWith([holdoutInvestigation(kinshipMetrics)])).estimates[0].ciLow,
    null,
  );
  assert.equal(
    holdoutFacts(detailWith([holdoutInvestigation({ ...kinshipMetrics, n_holdout: 112 })])).compareNote,
    null,
  );
});

test('the Stage 1 block carries the pre-registered design facts', () => {
  const facts = holdoutFacts(detailWith([holdoutInvestigation(kinshipMetrics)]));
  const stage1 = facts.stage1;

  assert.equal(stage1.label, 'independent lines');
  assert.equal(stage1.labelZh, '独立自交系');
  assert.equal(stage1.status, 'not_run');
  assert.match(stage1.statusText, /not_run/);
  assert.equal(stage1.lines, 72);
  assert.equal(stage1.minLines, 60);
  assert.equal(stage1.power, 0.797);
  assert.equal(stage1.powerPartialRho, 0.3);
  assert.equal(stage1.genotypePcs, 5);
  assert.equal(stage1.treatments, 2);
  assert.equal(stage1.replicates, 3);
  assert.equal(stage1.plants, 432);
  assert.equal(stage1.discoveryPanelLines, 239);
  assert.equal(stage1.isEvidence, false);
  assert.equal(STAGE1_FACTS, stage1);
  // The five greenhouse packages never validate independent lines.
  assert.match(stage1.cycleNote, /五个温室包（B\+C）不验证独立自交系/);
  assert.match(stage1.cycleNote, /不是证据|不进证据/);
  assert.match(stage1.note, /72 系不在 239 系发现面板内/);
  assert.match(stage1.note, /QC 后最少 60 系/);
  assert.match(stage1.note, /0\.797（partial ρ 0\.30，5 个基因型 PC）/);
  assert.match(stage1.note, /72×2×3 = 432 株/);
  // Stage 1 is its own group: the same-panel group never claims it.
  const samePanel = samePanelText(facts).join(' · ');
  assert.ok(!/independent lines/.test(samePanel), `no independent lines in the same-panel group (${samePanel})`);
  assert.ok(!/独立自交系/.test(samePanel), 'the same-panel group does not speak of independent lines');
});

test('no same-panel label ever reads as independent validation', () => {
  const variants = [
    holdoutFacts(detailWith([holdoutInvestigation(kinshipMetrics)])),
    holdoutFacts(detailWith([holdoutInvestigation({ ...kinshipMetrics, holdout_policy: 'hash' })])),
    holdoutFacts(detailWith([holdoutInvestigation({ ...kinshipMetrics, split_policy: 'parity' })])),
    holdoutFacts(detailWith([])),
  ];
  for (const facts of variants) {
    const text = [...samePanelText(facts), holdoutLabel(facts)].join(' · ');
    assert.ok(!/independent validation/i.test(text), `no independent validation (${text})`);
    assert.ok(!/独立验证/.test(text), `no 独立验证 (${text})`);
    // `95% CI` is the interval label, not a support percentage.
    assert.ok(!/%/.test(text.replaceAll('95% CI', '')), `no percentage (${text})`);
    assert.ok(!/score|support rate|综合分|复合分|排名/i.test(text), `no score (${text})`);
  }
});

test('the facts carry no score, percentage or rank field', () => {
  const facts = holdoutFacts(detailWith([holdoutInvestigation(kinshipMetrics)]));
  for (const key of Object.keys(facts)) {
    assert.ok(!/score|percent|rank|confidence/i.test(key), `no score-like field: ${key}`);
  }
  for (const key of Object.keys(facts.stage1)) {
    assert.ok(!/score|percent|rank|confidence/i.test(key), `no score-like stage1 field: ${key}`);
  }
});

test('holdoutLabel is the same string ticket 06 prints', () => {
  assert.equal(holdoutLabel(null), 'not_recorded');
  assert.equal(holdoutLabel(undefined), 'not_recorded');
  assert.equal(
    holdoutLabel(holdoutFacts(detailWith([holdoutInvestigation({ ...kinshipMetrics, holdout_policy: 'hash' })]))),
    'random split, material structure not guaranteed（随机分半，材料结构不保证）',
  );
  // The fixed vocabulary is the module's own, not anything from the payload.
  assert.deepEqual(Object.keys(HOLDOUT_TEXT), ['kinship_within', 'hash', 'parity', 'not_recorded']);
  assert.equal(HOLDOUT_TEXT.not_recorded.kind, 'not_recorded');
  assert.equal(HOLDOUT_TEXT.kinship_within.shape, 'solid');
});

test('an absent detail is the empty projection, never a filled holdout', () => {
  const facts = holdoutFacts(null);
  assert.equal(facts.kind, 'not_recorded');
  assert.equal(facts.taskRecorded, false);
  assert.equal(facts.discoveryN, null);
  assert.equal(facts.holdoutN, null);
  assert.equal(facts.stage1.lines, 72);
});
