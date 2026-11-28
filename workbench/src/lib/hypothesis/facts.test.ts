import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HypothesisDetail, HypothesisListItem, HypothesisStatus } from './ledger.ts';
import { itemQStatus } from './ledger.ts';
import { corpusGraph } from '../corpus.ts';
import { evidenceAnatomy } from '../evidence/anatomy.ts';
import { isCitable } from '../evidence/record.ts';
import {
  childHiddenByFilter,
  conditionShape,
  evidenceStrip,
  foldPairs,
  pairBadge,
  pairKeyOf,
  rowMatchesStatuses,
  scientificReading,
  shapeToken,
  sortHypothesisItems,
  sortPairRows,
  statusLimit,
} from './facts.ts';

const PAIR_A = {
  src: { type: 'gene', id: 'Zm1', label: 'Sylpin' },
  dst: { type: 'metabolite', id: 'M1', label: 'Norbergenin' },
};

const PAIR_B = {
  src: { type: 'gene', id: 'Zm2', label: 'ZmRap2.7' },
  dst: { type: 'metabolite', id: 'M2', label: 'Quercetin' },
};

function item(overrides: Partial<HypothesisListItem> = {}): HypothesisListItem {
  return {
    hypothesis_id: 'hyp-1',
    title: 'Zm1 → M1',
    claim: 'claim',
    status: 'inconclusive',
    status_error: null,
    current_revision: 2,
    latest_decided_revision: null,
    latest_decided_status: null,
    dataset_version: 'ds20261017.0',
    condition: 'ln',
    pair: PAIR_A,
    created_at: '2026-10-20T09:00:00',
    updated_at: '2026-10-21T09:00:00',
    floor: 0.25,
    min_n: 30,
    primary_task: 'partial_correlation',
    split: null,
    ...overrides,
  };
}

test('a pair key is srctype:srcid>dsttype:dstid, and null without both endpoints', () => {
  assert.equal(pairKeyOf(PAIR_A), 'gene:Zm1>metabolite:M1');
  // Direction is not normalized: the API returns one direction and the fold
  // must keep exactly that pair.
  assert.equal(
    pairKeyOf({
      src: { type: 'metabolite', id: 'M1' },
      dst: { type: 'gene', id: 'Zm1' },
    }),
    'metabolite:M1>gene:Zm1',
  );

  assert.equal(pairKeyOf(null), null);
  assert.equal(pairKeyOf(undefined), null);
  assert.equal(pairKeyOf({}), null);
  assert.equal(pairKeyOf({ src: { type: 'gene', id: 'Zm1' } }), null);
  assert.equal(pairKeyOf({ src: { type: 'gene', id: 'Zm1' }, dst: { id: 'M1' } }), null);
  assert.equal(pairKeyOf({ src: { type: 'gene', id: '' }, dst: { type: 'metabolite', id: 'M1' } }), null);
});

test('scientific reading pins the requested revision and never turns incomplete coverage into unrun', () => {
  const detail = detailOf({ investigations: [
    stripInvestigation('partial_correlation', {}, { spec_summary: { condition: 'ln' } }),
    stripInvestigation('partial_correlation', { metrics: { n: 50, rho: -0.4 } }, {
      revision: 1, spec_summary: { condition: 'nn' },
    }),
  ] });
  detail.dataset_version = 'ds-current';
  detail.hypothesis.dataset_version = 'ds-object';
  detail.revisions = [{ revision: 1, derived_status: 'refuted', decision_spec: {
    primary: { task_type: 'partial_correlation', condition: 'nn' },
  } }];
  const current = scientificReading(detail);
  assert.equal(current.scopeText, 'hyp-1 · selected r2 · dataset ds-object · ln level');
  assert.deepEqual(current.coverage.map(({ kind, state }) => [kind, state]), [
    ['ln', 'recorded'], ['nn', 'unknown'], ['condition_contrast', 'unknown'], ['paired_response', 'unknown'],
  ]);
  const historical = scientificReading(detail, { revision: 1 });
  assert.equal(historical.scopeText, 'hyp-1 · selected r1 · dataset ds-object · nn level');
  assert.deepEqual(historical.coverage.map(({ kind, state }) => [kind, state]), [
    ['ln', 'unknown'], ['nn', 'recorded'], ['condition_contrast', 'unknown'], ['paired_response', 'unknown'],
  ]);
  const missing = scientificReading(detail, { revision: 99, investigationsComplete: true });
  assert.equal(missing.revisionRecorded, false);
  assert.ok(missing.coverage.every((row) => row.state === 'unknown'));
  assert.match(missing.scopeText, /selected r99.*not_recorded/);
});

test('only a complete investigation source establishes unrun; contrast needs both recorded conditions and paired response stays separate', () => {
  const detail = detailOf({ investigations: [stripInvestigation('partial_correlation', {}, {
    spec_summary: { condition: 'ln' },
  })] });
  assert.deepEqual(scientificReading(detail, { investigationsComplete: true }).coverage.map((row) => row.state),
    ['recorded', 'not_run', 'not_run', 'not_run']);
  detail.investigations!.push(stripInvestigation('condition_specificity', { metrics: {} }, {
    spec_summary: { condition: 'ln' },
  }));
  assert.equal(scientificReading(detail, { investigationsComplete: true }).coverage[2].state, 'unknown',
    'task name and spec condition do not prove a condition contrast');
  detail.investigations = [stripInvestigation('partial_correlation', {}, {
    spec_summary: { condition: 'paired_response' },
  })];
  assert.deepEqual(scientificReading(detail).coverage.map((row) => row.state),
    ['unknown', 'unknown', 'unknown', 'recorded']);
  detail.investigations = [stripInvestigation('condition_specificity', {
    metrics: { condition_a: 'nn', condition_b: 'ln', rho_a: -0.15, rho_b: 0.4, rho: -0.55, n: 43 },
  })];
  assert.deepEqual(scientificReading(detail).coverage.map((row) => row.state),
    ['recorded', 'recorded', 'recorded', 'unknown']);
});

test('each task keeps its recorded analysis n, interval, raw p and q snapshot without borrowing primary statistics', () => {
  const detail = detailOf({ investigations: [
    stripInvestigation('partial_correlation', {}, { spec_summary: { condition: 'ln' } }),
    stripInvestigation('negative_control', {
      outcome: 'refuted', q_value: 0.08, q_batch: 'qb-controls', family_size: 12,
      n: null, ci_low: null, ci_high: null, p: 0.04,
      metrics: { n: 27, p_emp: 0.04, rho: 0.12 },
    }, { spec_summary: { condition: 'nn' } }),
  ] });
  // An unrelated aggregate must not fill either task's correction context.
  detail.family_q = { value: 0.001, batch: 'wrong-batch', family_size: 999 };
  const reading = scientificReading(detail);
  assert.match(reading.tasks[0].text, /partial_correlation.*ln level/);
  assert.match(reading.tasks[0].text, /analysis n 84.*CI \[0.2, 0.6\]/);
  assert.match(reading.tasks[0].text, /raw p 0.001.*q not_recorded.*校正家族（BH）size not_recorded.*q snapshot not_recorded/);
  assert.match(reading.tasks[1].text, /negative_control.*nn level/);
  assert.match(reading.tasks[1].text, /analysis n 27.*CI \[not_recorded, not_recorded\]/);
  assert.match(reading.tasks[1].text, /raw p_emp 0.04.*q 0.08.*校正家族（BH）size 12.*q snapshot qb-controls/);
  assert.match(reading.tasks[1].text, /family membership not_recorded/);
  assert.match(reading.statusText, /supported.*raw p 0.001.*q not_recorded/);
  assert.doesNotMatch(reading.text, /wrong-batch|999/);
  assert.match(reading.text, /n_eff_hint 205（提示值）/);
  assert.match(reading.text, /不是因果结论/);
  assert.deepEqual(detail.investigations![1].latest_run.metrics, { n: 27, p_emp: 0.04, rho: 0.12 });
});

test('identity sources and missing threshold/split provenance travel with generated scientific reading', () => {
  const detail = detailOf({ investigations: [stripInvestigation('holdout_replication', {
    metrics: { n: 37, n_holdout: 37, rho: 0.25, n_discovery: 68, discovery_rho: 0.4 },
    p: null, q_value: 0.02, family_size: null, q_batch: null,
  }, { spec_summary: { condition: 'ln' } })] });
  detail.identity = { entity_type: 'metabolite', entity_id: 'M1', label: 'Norbergenin', classified: null };
  const reading = scientificReading(detail, { localIdentity: {
    entityId: 'M1', ms2: 'recorded', standard: 'absent', operator: 'typed name', note: null, recordedAt: '2026-11-01',
  } });
  assert.match(reading.identityText, /M1.*Norbergenin.*classified not_recorded（registry）/);
  assert.match(reading.identityText, /MS2 recorded（本地记录）.*标准品 absent（本地记录）/);
  assert.match(reading.text, /名称不是 identity 确认/);
  assert.match(reading.text, /threshold provenance not_recorded.*不能推断预注册/);
  assert.match(reading.text, /split_policy not_recorded/);
  assert.match(reading.text, /discovery ρ 0.4.*n 68/);
  assert.match(reading.tasks[0].text, /raw p not_recorded.*q 0.02.*size not_recorded.*q snapshot not_recorded/);
  assert.doesNotMatch(scientificReading(detail, { localIdentity: {
    entityId: 'wrong-metabolite', ms2: 'recorded', standard: 'recorded', operator: null, note: null, recordedAt: '2026-11-01',
  } }).identityText, /MS2 recorded/);
});

test('answer validation labels describe structure for fixture and live evidence without granting scientific support', () => {
  const record = corpusGraph('evidence-kinds').nodes.find((node) => node.id === 'ek-bundle')!.data.record!;
  for (const state of ['validated', 'repaired', 'failed'] as const) {
    const fixture = { ...record, validation: { ...record.validation!, state } };
    const anatomy = evidenceAnatomy(fixture);
    assert.match(anatomy.header.validationText, /^回答结构校验/);
    assert.equal(anatomy.header.fixture, true);
    assert.equal(isCitable(fixture), false);
    const live = { ...fixture, fixture: false, provenance: { ...fixture.provenance, fixture: false } };
    assert.match(evidenceAnatomy(live).header.validationText, /^回答结构校验/);
  }
  assert.equal(evidenceAnatomy({ ...record, validation: undefined }).header.validationText, '回答结构校验未记录');
});

test('historical tasks retain their own threshold and outcome, while truncated missing runs remain coverage unknown', () => {
  const detail = detailOf();
  detail.revisions = [{ revision: 1, derived_status: 'refuted', decision_spec: { primary: {
    task_type: 'partial_correlation', condition: 'nn', decision: { min_effect: 0.35, min_n: 45, alpha: 0.01 },
  } } }];
  detail.investigations!.push(stripInvestigation('partial_correlation', {
    outcome: 'refuted', p: null, n: 46, metrics: { n: 46, rho: 0.1 },
  }, { revision: 1, spec_summary: { condition: 'nn' } }));
  const historical = scientificReading(detail, { revision: 1 });
  assert.match(historical.statusText, /status refuted.*raw p not_recorded/);
  assert.equal(historical.strip.n.analysisN, 46);
  assert.equal(historical.strip.status.value, 'refuted');
  assert.match(historical.tasks[0].text, /min_effect 0.35.*min_n 45.*alpha 0.01/);
  assert.doesNotMatch(historical.text, /analysis n 84|n_eff_hint 205|outcome supported/);
  detail.investigations = [stripInvestigation('partial_correlation', {}, {
    latest_run: null, runs: [], run_count: 3, truncated: true, spec_summary: { condition: 'ln' },
  })];
  const incomplete = scientificReading(detail, { investigationsComplete: true });
  assert.ok(incomplete.coverage.every((row) => row.state === 'unknown'));
  assert.match(incomplete.tasks[0].text, /运行覆盖未知/);
  assert.match(incomplete.tasks[0].text, /outcome not_recorded/);
  assert.doesNotMatch(incomplete.tasks[0].text, /outcome unknown/);
});

test('a secondary investigation of the same task type cannot supply the primary correction context', () => {
  const detail = detailOf({ investigations: [
    stripInvestigation('partial_correlation', { q_value: 0.9, q_batch: 'secondary-batch', family_size: 11 }, {
      investigation_id: 'secondary', primary: false, spec_summary: { condition: 'ln', min_effect: 0.4 },
    }),
    stripInvestigation('partial_correlation', { q_value: 0.02, q_batch: 'primary-batch', family_size: 23 }, {
      investigation_id: 'primary', primary: true, spec_summary: { condition: 'ln' },
    }),
  ] });
  const reading = scientificReading(detail);
  assert.match(reading.statusText, /q 0.02.*size 23.*q snapshot primary-batch/);
  assert.doesNotMatch(reading.statusText, /secondary-batch/);
  assert.equal(reading.tasks.length, 2, 'both distinct investigations remain visible');
  assert.match(reading.tasks[0].text, /n_eff_hint not_recorded.*min_effect 0.4/);
});

test('condition is a labelled shape, not a word: ln level is solid, ln→nn response difference is hatched', () => {
  assert.deepEqual(conditionShape('ln'), { kind: 'ln_level', label: 'ln level', hatched: false });
  assert.deepEqual(conditionShape('nn'), { kind: 'nn_level', label: 'nn level', hatched: false });
  // The fixed vocabulary: a per-feature nn−ln difference is never an `ln level`.
  assert.deepEqual(conditionShape('paired_response'), {
    kind: 'response_difference',
    label: 'ln→nn response difference',
    hatched: true,
  });

  assert.deepEqual(conditionShape(null), { kind: 'not_recorded', label: 'not_recorded', hatched: false });
  assert.deepEqual(conditionShape(undefined), { kind: 'not_recorded', label: 'not_recorded', hatched: false });
  assert.deepEqual(conditionShape(''), { kind: 'not_recorded', label: 'not_recorded', hatched: false });
  // An unknown registry value is unreadable, not coerced into a condition.
  assert.deepEqual(conditionShape('paired-response'), { kind: 'not_recorded', label: 'not_recorded', hatched: false });
});

test('a duplicate pair folds into one row that keeps every child and its own floor', () => {
  const rows = foldPairs([
    item({ hypothesis_id: 'hyp-a', floor: 0.2, updated_at: '2026-10-22T09:00:00' }),
    item({ hypothesis_id: 'hyp-b', floor: 0.25, updated_at: '2026-10-21T09:00:00' }),
    item({ hypothesis_id: 'hyp-2', pair: PAIR_B, floor: 0.3 }),
  ]);

  assert.equal(rows.length, 2);
  const folded = rows.find((row) => row.key === 'gene:Zm1>metabolite:M1');
  assert.ok(folded);
  assert.deepEqual(folded.hypotheses.map((child) => child.hypothesis_id), ['hyp-a', 'hyp-b']);
  assert.deepEqual(folded.floors, [0.2, 0.25]);
  assert.equal(folded.updatedAt, '2026-10-22T09:00:00');
  assert.equal(folded.src?.id, 'Zm1');
  assert.equal(folded.dst?.id, 'M1');

  const single = rows.find((row) => row.key === 'gene:Zm2>metabolite:M2');
  assert.ok(single);
  assert.equal(single.hypotheses.length, 1);
  assert.deepEqual(single.floors, [0.3]);
});

test('the fold badge is the child count plus the unique floors ascending; a missing floor is not omitted and never 0', () => {
  const [folded] = foldPairs([
    item({ hypothesis_id: 'hyp-b', floor: 0.25 }),
    item({ hypothesis_id: 'hyp-a', floor: 0.2 }),
  ]);
  assert.equal(pairBadge(folded), '×2 · floor 0.2 / 0.25');

  const [duplicated] = foldPairs([
    item({ hypothesis_id: 'hyp-1', floor: 0.25 }),
    item({ hypothesis_id: 'hyp-2', floor: 0.25 }),
  ]);
  assert.equal(pairBadge(duplicated), '×2 · floor 0.25', 'equal floors are listed once');

  const [missing] = foldPairs([
    item({ hypothesis_id: 'hyp-1', floor: null }),
    item({ hypothesis_id: 'hyp-2', floor: 0.25 }),
  ]);
  assert.equal(pairBadge(missing), '×2 · floor 0.25 / not_recorded');
  assert.equal(/0\b(?!\.)/.test(pairBadge(missing) ?? ''), false, 'a missing floor never becomes 0');

  const [allMissing] = foldPairs([
    item({ hypothesis_id: 'hyp-1', floor: null }),
    item({ hypothesis_id: 'hyp-2', floor: undefined }),
  ]);
  assert.equal(pairBadge(allMissing), '×2 · floor not_recorded');

  const [three] = foldPairs([
    item({ hypothesis_id: 'hyp-1', floor: 0.1 }),
    item({ hypothesis_id: 'hyp-2', floor: 0.2 }),
    item({ hypothesis_id: 'hyp-3', floor: 0.3 }),
  ]);
  assert.equal(pairBadge(three), '×3 · floor 0.1 / 0.2 / 0.3');

  assert.equal(pairBadge(foldPairs([item()])[0]), null, 'a single child has nothing folded');
});

test('a pair row keeps one status per child and never merges them into one word', () => {
  const [folded] = foldPairs([
    item({ hypothesis_id: 'hyp-a', status: 'supported' }),
    item({ hypothesis_id: 'hyp-b', status: 'refuted' }),
  ]);
  assert.deepEqual(folded.statuses, ['supported', 'refuted']);
  assert.equal('status' in folded, false, 'the row has no single merged status');
  assert.deepEqual(
    folded.hypotheses.map((child) => child.status),
    ['supported', 'refuted'],
  );
});

test('a mixed-condition fold carries both shapes; a shared condition carries one', () => {
  const [folded] = foldPairs([
    item({ hypothesis_id: 'hyp-a', condition: 'ln' }),
    item({ hypothesis_id: 'hyp-b', condition: 'paired_response' }),
  ]);
  assert.deepEqual(folded.shapes.map((shape) => shape.label), ['ln level', 'ln→nn response difference']);
  assert.deepEqual(folded.shapes.map((shape) => shape.hatched), [false, true]);
  assert.equal(folded.condition, null, 'two conditions do not collapse into one');

  const [same] = foldPairs([
    item({ hypothesis_id: 'hyp-a', condition: 'ln' }),
    item({ hypothesis_id: 'hyp-b', condition: 'ln' }),
  ]);
  assert.deepEqual(same.shapes.map((shape) => shape.label), ['ln level']);
  assert.equal(same.condition, 'ln');

  const [unrecorded] = foldPairs([item({ hypothesis_id: 'hyp-x', condition: null })]);
  assert.deepEqual(unrecorded.shapes, [{ kind: 'not_recorded', label: 'not_recorded', hatched: false }]);
  assert.equal(unrecorded.condition, null);
});

test('a pair without both endpoints is its own row keyed by hypothesis id, never dropped', () => {
  const rows = foldPairs([
    item({ hypothesis_id: 'hyp-broken', pair: null }),
    item({ hypothesis_id: 'hyp-broken-2', pair: { src: { type: 'gene', id: 'Zm1' } } }),
    item({ hypothesis_id: 'hyp-1' }),
  ]);
  assert.equal(rows.length, 3);
  const broken = rows.find((row) => row.hypotheses[0].hypothesis_id === 'hyp-broken');
  assert.ok(broken);
  assert.equal(broken.key, 'hypothesis:hyp-broken');
  assert.equal(broken.src, null);
  assert.equal(rows.some((row) => row.key === 'gene:Zm1>metabolite:M1'), true);
});

test('the one visible sort key orders the selected unit: newest first, or highest floor first', () => {
  const rows = foldPairs([
    item({ hypothesis_id: 'hyp-old', pair: PAIR_A, floor: 0.4, updated_at: '2026-10-19T09:00:00' }),
    item({ hypothesis_id: 'hyp-new', pair: PAIR_B, floor: 0.2, updated_at: '2026-10-25T09:00:00' }),
    item({ hypothesis_id: 'hyp-mid', pair: { src: { type: 'gene', id: 'Zm3' }, dst: { type: 'metabolite', id: 'M3' } }, floor: 0.3, updated_at: '2026-10-22T09:00:00' }),
  ]);

  assert.deepEqual(
    sortPairRows(rows, 'updated_desc').map((row) => row.hypotheses[0].hypothesis_id),
    ['hyp-new', 'hyp-mid', 'hyp-old'],
  );
  assert.deepEqual(
    sortPairRows(rows, 'floor_desc').map((row) => row.hypotheses[0].hypothesis_id),
    ['hyp-old', 'hyp-mid', 'hyp-new'],
  );
  // Sorting is a projection: the fold itself is untouched.
  assert.equal(rows[0].hypotheses[0].hypothesis_id, 'hyp-old');
});

test('a folded row ranks by its highest child floor and breaks ties by newest, then hypothesis id', () => {
  const rows = foldPairs([
    item({ hypothesis_id: 'hyp-a', pair: PAIR_A, floor: 0.2, updated_at: '2026-10-20T09:00:00' }),
    item({ hypothesis_id: 'hyp-b', pair: PAIR_A, floor: 0.35, updated_at: '2026-10-24T09:00:00' }),
    item({ hypothesis_id: 'hyp-c', pair: PAIR_B, floor: 0.3, updated_at: '2026-10-22T09:00:00' }),
    item({ hypothesis_id: 'hyp-d', pair: { src: { type: 'gene', id: 'Zm4' }, dst: { type: 'metabolite', id: 'M4' } }, floor: null, updated_at: '2026-10-26T09:00:00' }),
  ]);

  const byFloor = sortPairRows(rows, 'floor_desc');
  assert.deepEqual(byFloor.map((row) => row.key), [
    'gene:Zm1>metabolite:M1',
    'gene:Zm2>metabolite:M2',
    'gene:Zm4>metabolite:M4',
  ], 'the folded row uses 0.35, and a row without a floor sorts last');

  // Same floor: newest first. Same timestamp: hypothesis id, so the order is
  // deterministic instead of depending on the engine's stability.
  const tied = foldPairs([
    item({ hypothesis_id: 'hyp-z', pair: PAIR_A, floor: 0.3, updated_at: '2026-10-20T09:00:00' }),
    item({ hypothesis_id: 'hyp-y', pair: PAIR_B, floor: 0.3, updated_at: '2026-10-20T09:00:00' }),
  ]);
  assert.deepEqual(
    sortPairRows(tied, 'floor_desc').map((row) => row.hypotheses[0].hypothesis_id),
    ['hyp-y', 'hyp-z'],
  );
  assert.deepEqual(
    sortPairRows(tied, 'updated_desc').map((row) => row.hypotheses[0].hypothesis_id),
    ['hyp-y', 'hyp-z'],
  );
});

test('the hypothesis unit sorts by the same one visible key', () => {
  const items = foldPairs([
    item({ hypothesis_id: 'hyp-old', pair: PAIR_A, floor: 0.4, updated_at: '2026-10-19T09:00:00' }),
    item({ hypothesis_id: 'hyp-new', pair: PAIR_B, floor: 0.2, updated_at: '2026-10-25T09:00:00' }),
  ]).flatMap((row) => row.hypotheses);

  assert.deepEqual(sortHypothesisItems(items, 'updated_desc').map((entry) => entry.hypothesis_id), ['hyp-new', 'hyp-old']);
  assert.deepEqual(sortHypothesisItems(items, 'floor_desc').map((entry) => entry.hypothesis_id), ['hyp-old', 'hyp-new']);
});

test('the status filter keeps a row when any child matches, and marks the ones that do not', () => {
  const [folded] = foldPairs([
    item({ hypothesis_id: 'hyp-a', status: 'supported' }),
    item({ hypothesis_id: 'hyp-b', status: 'refuted' }),
  ]);

  const supported: Set<HypothesisStatus> = new Set(['supported']);
  assert.equal(rowMatchesStatuses(folded, supported), true);
  assert.equal(rowMatchesStatuses(folded, new Set<HypothesisStatus>(['not_run'])), false);
  assert.equal(rowMatchesStatuses(folded, new Set<HypothesisStatus>()), true, 'no active filter keeps every row');

  // Every child stays in the row; the filter never trims the expansion.
  assert.equal(folded.hypotheses.length, 2);
  assert.deepEqual(folded.statuses, ['supported', 'refuted']);

  assert.equal(childHiddenByFilter(folded.hypotheses[0], supported), false);
  assert.equal(childHiddenByFilter(folded.hypotheses[1], supported), true, 'the refuted child is marked, not removed');
  assert.equal(childHiddenByFilter(folded.hypotheses[1], new Set<HypothesisStatus>()), false);
});

test('a condition chip carries the solid/hatched/hollow shape token', () => {
  assert.equal(shapeToken(conditionShape('ln')), 'solid');
  assert.equal(shapeToken(conditionShape('nn')), 'solid');
  assert.equal(shapeToken(conditionShape('paired_response')), 'hatched');
  assert.equal(shapeToken(conditionShape(null)), 'hollow');
});

// ── Ticket 03: the evidence status strip ─────────────────────────────────

const PRIMARY_SPEC = {
  primary: {
    primary: true,
    task_type: 'partial_correlation',
    condition: 'ln',
    confounder_type: 'root_trait',
    confounder_id: 'TRAIT_RL',
    decision: { alpha: 0.05, direction: 'positive', min_effect: 0.2, min_n: 30, n_eff_hint: 205 },
  },
  secondary: [],
};

function stripRun(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    run_id: 'run-1',
    outcome: 'supported',
    q_outcome: null,
    q_value: null,
    q_batch: null,
    family_size: null,
    failure_mode: null,
    primary_metric: { name: 'partial_rho', label: 'partial ρ', value: 0.247 },
    n: 84,
    ci_low: 0.2,
    ci_high: 0.6,
    p: 0.001,
    metrics: {
      rho: 0.247,
      p: 0.001,
      ci_low: 0.2,
      ci_high: 0.6,
      n: 84,
      marginal_rho: 0.288,
      marginal_p: 0.002,
    },
    ...overrides,
  };
}

function stripInvestigation(
  taskType: string,
  runOverrides: Record<string, any> = {},
  overrides: Record<string, any> = {},
): Record<string, any> {
  const latest = stripRun(runOverrides);
  return {
    investigation_id: `inv-${taskType}`,
    revision: 2,
    task_type: taskType,
    primary: taskType === 'partial_correlation',
    execution_status: 'done',
    latest_run: latest,
    runs: [latest],
    ...overrides,
  };
}

function detailOf(options: {
  status?: string;
  spec?: Record<string, any>;
  investigations?: Array<Record<string, any>>;
} = {}): HypothesisDetail {
  return {
    dataset_version: 'ds20261017.0',
    hypothesis: {
      ...item(),
      hypothesis_id: 'hyp-1',
      status: options.status ?? 'supported',
      status_error: null,
      current_revision: 2,
    },
    pair: PAIR_A,
    condition: 'ln',
    current_revision: { revision: 2, decision_spec: options.spec ?? PRIMARY_SPEC },
    investigations: options.investigations ?? [stripInvestigation('partial_correlation')],
  } as unknown as HypothesisDetail;
}

test('the strip puts raw p and q not_recorded on one line, with family and batch explicit', () => {
  const strip = evidenceStrip(detailOf());
  assert.equal(strip.q.text, 'p=0.001 · q not_recorded · family not_recorded · batch not_recorded');
  assert.equal(strip.q.status, 'not_recorded');
  assert.equal(strip.q.q, null);
  assert.equal(/q=0\b/.test(strip.q.text), false, 'a null q never becomes q=0');

  const recorded = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', {
      q_value: 0.012,
      q_batch: 'qb-7',
      family_size: 42,
    })],
  }));
  assert.equal(recorded.q.text, 'p=0.001 · q=0.012 · family 42 · batch qb-7');
  assert.equal(recorded.q.status, 'recorded');
});

test('a supported/refuted status without q carries its limit and loses the success colour flag', () => {
  const rawP = evidenceStrip(detailOf());
  assert.equal(rawP.status.text, '支持 (raw p, q not_recorded)');
  assert.equal(rawP.status.limited, true);
  assert.equal(rawP.status.qStatus, 'raw_p_only');

  const noStatistic = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', {
      p: null,
      metrics: { n: 84 },
    })],
  }));
  assert.equal(noStatistic.status.text, '支持 (raw p not_recorded, q not_recorded)');
  assert.equal(noStatistic.status.qStatus, 'not_recorded');

  const corrected = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', {
      q_value: 0.01,
      q_batch: 'qb-1',
      family_size: 42,
    })],
  }));
  assert.equal(corrected.status.text, '支持', 'a recorded q needs no limit suffix');
  assert.equal(corrected.status.limited, false);

  assert.equal(statusLimit('refuted', 'raw_p_only').text, '反驳 (raw p, q not_recorded)');
  assert.equal(statusLimit('inconclusive', 'raw_p_only').text, '证据不足');
  assert.equal(itemQStatus({}), 'not_recorded', 'an absent projection fails closed');
  assert.equal(itemQStatus({ q_status: 'raw_p_only' }), 'raw_p_only');
});

test('analysis n leads and the effective-sample hint cannot be read as a measured analysis n', () => {
  const strip = evidenceStrip(detailOf());
  assert.equal(strip.n.text, 'analysis n 84 · n_eff_hint 205（提示值）');
  assert.equal(strip.n.drop, true);
  assert.equal(strip.n.dropText, 'n_eff_hint 205 → analysis n 84 · 提示值/analysis n > 2×');

  const atTwo = evidenceStrip(detailOf({
    spec: {
      ...PRIMARY_SPEC,
      primary: { ...PRIMARY_SPEC.primary, decision: { ...PRIMARY_SPEC.primary.decision, n_eff_hint: 168 } },
    },
  }));
  assert.equal(atTwo.n.drop, false, 'exactly 2x is not a drop');
  assert.equal(atTwo.n.dropText, null);

  const missingEff = evidenceStrip(detailOf({
    spec: { primary: { task_type: 'partial_correlation', decision: {} } },
  }));
  assert.equal(missingEff.n.text, 'analysis n 84 · n_eff_hint not_recorded（提示值）');
  assert.equal(missingEff.n.drop, false);
});

test('an n_eff hint of 0 or less is not_recorded, never a value and never a drop', () => {
  // The pipeline writes `n_eff_hint = int(edge.get("n_eff") or 0)`, so 0 means
  // the registry recorded no n_eff; it must not render as a 0 or a 2× drop.
  for (const hint of [0, -5]) {
    const strip = evidenceStrip(detailOf({
      spec: {
        ...PRIMARY_SPEC,
        primary: {
          ...PRIMARY_SPEC.primary,
          decision: { ...PRIMARY_SPEC.primary.decision, n_eff_hint: hint },
        },
      },
    }));
    assert.equal(strip.n.nEff, null, `n_eff_hint ${hint} is not a value`);
    assert.equal(strip.n.text, 'analysis n 84 · n_eff_hint not_recorded（提示值）');
    assert.equal(strip.n.drop, false);
    assert.equal(strip.n.dropText, null);
    assert.equal(strip.n.text.includes('n_eff 0'), false, 'a 0 n_eff is never printed');
  }
});

test('the CI lower bound is shown, and a missing one stays not_recorded', () => {
  assert.equal(evidenceStrip(detailOf()).ci.text, 'CI 下界 0.2');
  assert.equal(evidenceStrip(detailOf()).ci.low, 0.2);

  const missing = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', {
      ci_low: null,
      metrics: { n: 84, rho: 0.247 },
    })],
  }));
  assert.equal(missing.ci.text, 'CI 下界 not_recorded');
  assert.equal(missing.ci.low, null);
});

test('a recorded statistic is rounded for display while the raw value stays', () => {
  const strip = evidenceStrip(detailOf({
    spec: { primary: { task_type: 'partial_correlation', decision: {} } },
    investigations: [stripInvestigation('partial_correlation', {
      metrics: {
        rho: 0.2468836839966769,
        marginal_rho: 0.28779127160068874,
        n: 84,
        p: 0.001234567,
        ci_low: 0.03294892295413502,
      },
    })],
  }));
  assert.equal(strip.compare.text, 'partial ρ 0.247 (n 84) · marginal ρ 0.288 (n 84)');
  assert.equal(strip.compare.rows[0].value, 0.2468836839966769, 'the raw value is kept');
  assert.equal(strip.compare.rows[1].value, 0.28779127160068874);
  assert.equal(strip.ci.text, 'CI 下界 0.0329');
  assert.equal(strip.ci.low, 0.03294892295413502);
  assert.equal(strip.q.text, 'p=0.00123 · q not_recorded · family not_recorded · batch not_recorded');

  const tiny = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', {
      metrics: { n: 84, p: 2.1055e-8 },
    })],
  }));
  assert.equal(tiny.q.text, 'p=2.11e-8 · q not_recorded · family not_recorded · batch not_recorded');
});

test('marginal and partial each carry their own n and never read as stronger/weaker', () => {
  const strip = evidenceStrip(detailOf());
  assert.equal(strip.compare.text, 'partial ρ 0.247 (n 84) · marginal ρ 0.288 (n 84)');
  assert.equal(strip.compare.note, 'after confounder attenuation');
  assert.equal(/更强|更弱/.test(JSON.stringify(strip)), false);

  const differentN = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', {
      metrics: { rho: 0.247, marginal_rho: 0.288, n: 84, marginal_n: 204 },
    })],
  }));
  assert.equal(differentN.compare.text, 'partial ρ 0.247 (n 84) · marginal ρ 0.288 (n 204)');
  assert.equal(differentN.compare.note, 'n 不同 · 不做跨 n 比较');
  assert.equal(/更强|更弱/.test(JSON.stringify(differentN)), false);
});

test('the negative control shows K, mean, max and the p_emp resolution floor, never a star', () => {
  const strip = evidenceStrip(detailOf({
    spec: {
      primary: PRIMARY_SPEC.primary,
      secondary: [{ task_type: 'negative_control' }],
    },
    investigations: [
      stripInvestigation('partial_correlation'),
      stripInvestigation('negative_control', {
        outcome: 'inconclusive',
        metrics: { k_controls: 200, control_mean_abs: 0.107, control_max_abs: 0.378, p_emp: 0.00498 },
      }),
    ],
  }));
  assert.equal(strip.negative.recorded, true);
  assert.equal(strip.negative.k, 200);
  assert.equal(strip.negative.meanAbs, 0.107);
  assert.equal(strip.negative.maxAbs, 0.378);
  assert.equal(strip.negative.pEmp, 0.00498);
  assert.equal(strip.negative.floor, 0.005);
  assert.equal(
    strip.negative.text,
    '负对照 K 200 · control mean |ρ| 0.107 · control max |ρ| 0.378 · p_emp 0.00498',
  );
  assert.equal(
    strip.negative.floorText,
    '分辨率下限 1/(K+1) = 0.005（floor，不是 p 值）',
  );
  assert.equal(/★|✓/.test(JSON.stringify(strip)), false, 'specificity is not a single glyph');

  const absent = evidenceStrip(detailOf({ investigations: [] }));
  assert.equal(absent.negative.recorded, false);
  assert.equal(absent.negative.floorText, '分辨率下限 1/(K+1) = not_recorded（K 缺失，不补算）');
});

test('a controlled root trait or microbe adds the fixed candidate-mediator caveat', () => {
  assert.equal(
    evidenceStrip(detailOf()).mediator,
    '候选中介：控制了 root_trait TRAIT_RL；不能读作非中介',
  );

  const microbe = evidenceStrip(detailOf({
    spec: {
      primary: {
        task_type: 'partial_correlation',
        confounder_type: 'microbe',
        confounder_id: 'ASV_1',
        decision: {},
      },
    },
  }));
  assert.equal(microbe.mediator, '候选中介：控制了 microbe ASV_1；不能读作非中介');

  const gene = evidenceStrip(detailOf({
    spec: {
      primary: {
        task_type: 'partial_correlation',
        confounder_type: 'gene',
        confounder_id: 'Zm1',
        decision: {},
      },
    },
  }));
  assert.equal(gene.mediator, null, 'a gene covariate is not a third modality');
});

test('screening and cancel are season-local labels and never change the registry status', () => {
  const screening = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', { n: 42, metrics: { n: 42, rho: 0.3 } })],
  }));
  assert.equal(screening.screening.label, 'screening');
  assert.equal(screening.screening.text, '本季标签 screening（analysis n 42 < 60）');
  assert.equal(screening.screening.note, '本季标签只影响本季名额；registry status 未改变。');
  assert.equal(screening.status.value, 'supported', 'the registry status is unchanged');

  const cancel = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', { n: 22, metrics: { n: 22, rho: 0.3 } })],
  }));
  assert.equal(cancel.screening.label, 'cancel');
  assert.equal(cancel.screening.text, '本季标签 cancel（analysis n 22 < 30）');

  const normal = evidenceStrip(detailOf());
  assert.equal(normal.screening.label, 'none');
  assert.equal(normal.screening.text, '本季标签 none（analysis n 84 ≥ 60）');

  const unknown = evidenceStrip(detailOf({ investigations: [] }));
  assert.equal(unknown.screening.label, 'none');
  assert.match(unknown.screening.text, /not_recorded/);
});

test('task states use distinct words and shapes: unknown_entity, preflight skip and plain inconclusive', () => {
  const strip = evidenceStrip(detailOf({
    spec: {
      primary: { task_type: 'partial_correlation', decision: {} },
      secondary: [
        { task_type: 'condition_specificity' },
        { task_type: 'negative_control' },
        { task_type: 'holdout_replication' },
        { task_type: 'confounder_sensitivity' },
      ],
    },
    investigations: [
      stripInvestigation('partial_correlation', { outcome: 'inconclusive' }),
      stripInvestigation('condition_specificity', {
        outcome: 'inconclusive',
        failure_mode: 'unknown_entity',
        metrics: { preflight: { n: 82 } },
      }),
      stripInvestigation('negative_control', {
        outcome: 'inconclusive',
        failure_mode: 'n_below_min',
        metrics: { preflight: { n: 5, min_n: 30 } },
      }),
      stripInvestigation('holdout_replication', {
        outcome: 'inconclusive',
        failure_mode: 'missing_samples',
        metrics: { preflight: { n: 0 } },
      }),
      stripInvestigation('confounder_sensitivity', {
        outcome: 'inconclusive',
        failure_mode: 'confounder_n_below_min',
        metrics: { preflight: { n: 12 } },
      }),
    ],
  }));
  const byType = new Map(strip.tasks.map((task) => [task.taskType, task]));

  const plain = byType.get('partial_correlation');
  assert.equal(plain?.state, 'inconclusive');
  assert.equal(plain?.text, 'partial_correlation · 证据不足');
  assert.equal(plain?.shape, 'solid');

  const unknown = byType.get('condition_specificity');
  assert.equal(unknown?.state, 'not_estimable');
  assert.equal(unknown?.text, 'condition_specificity · 不可估计 · 实体缺失');
  assert.equal(unknown?.shape, 'hatched');
  assert.equal(unknown?.hollow, true, 'unknown_entity is hollow and hatched');

  const preflight = byType.get('negative_control');
  assert.equal(preflight?.state, 'not_run');
  assert.equal(preflight?.text, 'negative_control · 未执行 · preflight 跳过');
  assert.equal(preflight?.hollow, true);
  assert.equal(preflight?.shape, 'hollow');

  const samples = byType.get('holdout_replication');
  assert.equal(samples?.state, 'not_estimable');
  assert.equal(samples?.text, 'holdout_replication · 不可估计 · 样本缺失');

  const confounderN = byType.get('confounder_sensitivity');
  assert.equal(confounderN?.state, 'not_run');
  assert.equal(confounderN?.text, 'confounder_sensitivity · 未执行 · preflight 跳过');

  const allText = strip.tasks.map((task) => task.text).join(' | ');
  assert.equal(/无差异|no difference detected/.test(allText), false);
});

test('an absent run renders not_recorded everywhere instead of a zero', () => {
  const strip = evidenceStrip(detailOf({ investigations: [] }));
  // n_eff is the declared hint, so it survives a missing run; analysis n does not.
  assert.equal(strip.n.text, 'analysis n not_recorded · n_eff_hint 205（提示值）');
  assert.equal(strip.n.drop, false);
  assert.equal(strip.q.text, 'p=not_recorded · q not_recorded · family not_recorded · batch not_recorded');
  assert.equal(strip.ci.text, 'CI 下界 not_recorded');
  assert.equal(strip.compare.text, 'not_recorded');
  assert.equal(strip.negative.recorded, false);
  assert.equal(strip.status.qStatus, 'not_recorded');
  assert.equal(strip.tasks[0].state, 'missing');
  assert.equal(strip.tasks[0].text, 'partial_correlation · 未记录');
});

test('an older revision run is never mixed into the current revision strip', () => {
  const strip = evidenceStrip(detailOf({
    investigations: [stripInvestigation('partial_correlation', {
      q_value: 0.01,
      q_batch: 'qb-1',
      family_size: 42,
    }, { revision: 1 })],
  }));
  assert.equal(strip.q.text, 'p=not_recorded · q not_recorded · family not_recorded · batch not_recorded');
  assert.equal(strip.q.q, null);
  assert.equal(strip.n.text, 'analysis n not_recorded · n_eff_hint 205（提示值）');
  assert.equal(strip.compare.text, 'not_recorded');
  assert.equal(strip.status.qStatus, 'not_recorded');
  // The task was not investigated at r2, so it reads 未记录 rather than r1's verdict.
  assert.equal(strip.tasks[0].state, 'missing');
});



test('both public readings retain the same run statistics when only empirical p is recorded in metrics', () => {
  const detail = detailOf({
    spec: { primary: { task_type: 'negative_control', decision: {} } },
    investigations: [stripInvestigation('negative_control', {
      n: 18, p: null, ci_low: -0.2, ci_high: 0.5, q_value: 0.08, family_size: 12, q_batch: 'qb-controls',
      metrics: { p_emp: 0.04, rho: 0.12 },
    }, { primary: true })],
  });
  const strip = evidenceStrip(detail);
  const reading = scientificReading(detail);
  assert.equal(strip.n.analysisN, 18);
  assert.equal(strip.ci.low, -0.2);
  assert.equal(strip.q.text, 'p=0.04 · q=0.08 · family 12 · batch qb-controls');
  assert.match(reading.tasks[0].text, /analysis n 18.*CI \[-0.2, 0.5\].*raw p_emp 0.04.*q 0.08.*size 12.*q snapshot qb-controls/);
});
