// Phase 2A F6 defense card and local decision projections.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DECISION_LABELS,
  decisionCsv,
  decisionFileName,
  defenseAlternatives,
  defenseCardFor,
  defenseDecisionKey,
  defenseTasksFromInvestigations,
  readLastDecision,
  staleReasonFor,
  writeLastDecision,
  type DefenseDecision,
} from './defense.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';

function investigation(taskType: string, overrides: Record<string, any> = {}): Record<string, any> {
  return {
    investigation_id: `inv-${taskType}`,
    revision: 2,
    task_type: taskType,
    primary: taskType === 'partial_correlation',
    execution_status: 'done',
    spec_summary: { condition: 'ln' },
    latest_run: {
      run_id: `run-${taskType}`,
      n: 80,
      q_value: 0.02,
      outcome: 'supported',
      failure_mode: null,
    },
    run_count: 1,
    ...overrides,
  };
}

function detail(overrides: Record<string, any> = {}): HypothesisDetail {
  return {
    dataset_version: 'ds20261017.0',
    dataset_relation: 'current',
    hypothesis: {
      hypothesis_id: 'hyp-1',
      status: 'supported',
      current_revision: 2,
      dataset_version: 'ds20261017.0',
    },
    current_revision: {
      revision: 2,
      claim_level: 'association',
      claim_scope: 'single_edge',
      evidence_level: 'internal_holdout_same_data',
      cross_condition_status: 'novel_edges_only',
    },
    revisions: [],
    alternatives: [
      { alternative: 'shared microbe confound', test: 'partial_correlation controlling ASV', test_status: 'ran', outcome: 'refuted' },
    ],
    investigations: [
      investigation('partial_correlation'),
      investigation('condition_specificity'),
      investigation('holdout_replication'),
    ],
    rediscovery: [],
    ...overrides,
  } as HypothesisDetail;
}

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    values,
  };
}

function decision(overrides: Partial<DefenseDecision> = {}): DefenseDecision {
  return {
    hypothesisId: 'hyp-1',
    revision: 2,
    decision: 'deferred',
    decisionSource: 'human',
    reason: 'line identity unresolved',
    operator: 'postdoc',
    budget: 60,
    decidedAt: '2026-10-26T08:00:00Z',
    ...overrides,
  };
}

test('the card always lists the four typed tasks, with holdout labelled holdout', () => {
  const rows = defenseTasksFromInvestigations(detail().investigations);
  assert.deepEqual(rows.map((row) => row.taskType), [
    'partial_correlation',
    'condition_specificity',
    'holdout_replication',
    'negative_control',
  ]);
  assert.deepEqual(rows.map((row) => row.label), [
    'partial_correlation',
    'condition_specificity',
    'holdout',
    'negative_control',
  ]);
  assert.deepEqual(rows.map((row) => row.status), ['run', 'run', 'run', 'not_run']);
  assert.equal(rows[0].n, 80);
  assert.equal(rows[0].condition, 'ln');
  assert.equal(rows[0].q, 0.02);
  assert.equal(rows[0].runId, 'run-partial_correlation');
  assert.equal(rows[3].n, null);
  assert.equal(rows[3].condition, null);
  assert.equal(rows[3].q, null);
});

test('current defense never borrows a previous revision task and an unavailable freshness lookup stays unchecked', () => {
  const snapshot = detail({ dataset_version: 'ds-new', dataset_relation: 'older', investigations: [investigation('negative_control', { revision: 1 })] });
  const card = defenseCardFor(snapshot, { currentDatasetVersion: null });
  assert.equal(card?.revision, 2);
  assert.equal(card?.tasks.find(task => task.taskType === 'negative_control')?.status, 'not_run');
  assert.equal(card?.stale, false);
  assert.equal(card?.staleReason, null);
});

test('an old same-shape investigation cannot borrow a new revision provenance label', () => {
  const task = { task_type: 'partial_correlation', condition: 'ln', decision: { threshold_provenance: 'pre_registered' } };
  const oldTask = { ...task, decision: {} };
  const card = defenseCardFor(detail({
    current_revision: { revision: 2, decision_spec: { primary: task } },
    investigations: [investigation('partial_correlation', { revision: 1, task_spec: oldTask })],
  }));
  assert.equal(card?.tasks[0].status, 'not_run');
  assert.equal(card?.tasks[0].thresholdProvenance, 'not_recorded');
});

test('a failed investigation still counts as run and names the failure', () => {
  const rows = defenseTasksFromInvestigations([
    investigation('negative_control', {
      execution_status: 'error',
      latest_run: { run_id: 'run-nc', n: 40, q_value: null, outcome: 'error', failure_mode: 'missing_control' },
    }),
  ]);
  assert.equal(rows[3].status, 'run');
  assert.equal(rows[3].failureMode, 'missing_control');
});

test('alternatives are closed only with a discriminating test', () => {
  const closed = defenseAlternatives(detail().alternatives);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.rows[0].discriminatingTest, 'partial_correlation controlling ASV');

  const open = defenseAlternatives([{ alternative: 'batch effect' }]);
  assert.equal(open.status, 'open');
  assert.equal(open.rows[0].discriminatingTest, null);
});

test('the card carries labels, vanished status, and status_changed stays false', () => {
  const card = defenseCardFor(detail({
    rediscovery: [{
      result: 'vanished',
      new_status: 'inconclusive',
      metrics: { rediscovered: 21, vanished: 4, reversed: 0, selected: 25 },
    }],
  }));
  assert.ok(card);
  assert.equal(card.hypothesisId, 'hyp-1');
  assert.equal(card.revision, 2);
  assert.equal(card.claimLevel, 'association');
  assert.equal(card.claimScope, 'single_edge');
  assert.equal(card.evidenceLevel, 'internal_holdout_same_data');
  assert.equal(card.crossConditionStatus, 'novel_edges_only');
  assert.equal(card.status, 'vanished');
  assert.equal(card.vanished, true);
  assert.deepEqual(card.rediscovery, { rediscovered: 21, vanished: 4, reversed: 0, selected: 25 });
  assert.equal(card.advanceable, false);
  assert.equal('statusChanged' in card, false);
  assert.equal(JSON.stringify(card).includes('"status":"supported"'), false);
});

test('an explicit override makes the card advanceable without changing vanished', () => {
  const card = defenseCardFor(detail({
    rediscovery: [{ result: 'vanished', metrics: { rediscovered: 21, vanished: 4, reversed: 0, selected: 25 } }],
  }), { overrideReason: 'the PI accepted the new split' });
  assert.ok(card);
  assert.equal(card.advanceable, true);
  assert.equal(card.overrideReason, 'the PI accepted the new split');
  assert.equal(card.status, 'vanished');
});

test('missing rediscovery is not recorded, not a false vanished', () => {
  const card = defenseCardFor(detail({ rediscovery: [] }));
  assert.ok(card);
  assert.equal(card.vanished, null);
  assert.equal(card.advanceable, null);
  assert.equal(card.rediscovery, null);
  assert.equal(card.status, 'supported');
});

test('stale reasons name the dataset version and the superseding run', () => {
  assert.equal(staleReasonFor(detail(), {}), null);
  assert.equal(
    staleReasonFor(detail(), { currentDatasetVersion: 'ds20261024.0' }),
    'dataset_version_changed: ds20261017.0 -> ds20261024.0',
  );
  assert.equal(
    staleReasonFor(detail({ dataset_relation: 'older' }), {}),
    'dataset_version_not_current: ds20261017.0 (dataset_relation=older)',
  );
  assert.equal(
    staleReasonFor(detail(), { supersededBy: { runId: 'search-run-b', revision: 3 } }),
    'superseded_by: search-run-b selected r3',
  );
  const card = defenseCardFor(detail({ dataset_relation: 'older' }));
  assert.ok(card);
  assert.equal(card.stale, true);
  assert.match(card.staleReason ?? '', /dataset_version_not_current/);
});

test('the hypothesis version and the current detail version name the transition', () => {
  const old = detail({
    hypothesis: {
      ...detail().hypothesis,
      dataset_version: 'ds20260101.0',
    },
  });
  assert.equal(
    staleReasonFor(old, {}),
    'dataset_version_changed: ds20260101.0 -> ds20261017.0',
  );
});

test('labels come from the defense payload when recorded', () => {
  const card = defenseCardFor(
    detail({ current_revision: { revision: 2 } }),
    {
      labels: {
        claim_level: 'association',
        claim_scope: 'single_edge',
        evidence_level: 'internal_holdout_same_data',
        cross_condition_status: 'novel_edges_only',
      },
    },
  );
  assert.ok(card);
  assert.equal(card.claimLevel, 'association');
  assert.equal(card.claimScope, 'single_edge');
  assert.equal(card.evidenceLevel, 'internal_holdout_same_data');
  assert.equal(card.crossConditionStatus, 'novel_edges_only');

  const missing = defenseCardFor(detail({ current_revision: { revision: 2 } }));
  assert.ok(missing);
  assert.equal(missing.claimLevel, null);
  assert.equal(missing.claimScope, null);
  assert.equal(missing.evidenceLevel, null);
  assert.equal(missing.crossConditionStatus, null);

  const explicitMissing = defenseCardFor(
    detail({ current_revision: { revision: 2 } }),
    {
      labels: {
        claim_level: 'not_recorded',
        claim_scope: 'not_recorded',
        evidence_level: 'not_recorded',
        cross_condition_status: 'not_recorded',
      },
    },
  );
  assert.ok(explicitMissing);
  assert.equal(explicitMissing.claimLevel, null);
  assert.equal(explicitMissing.claimScope, null);
});

test('rediscovery change compares the recorded pack with the latest detail row', () => {
  const current = detail({
    rediscovery: [{
      result: 'supported',
      metrics: { rediscovered: 21, vanished: 4, reversed: 0, selected: 25 },
    }],
  });
  assert.equal(
    staleReasonFor(current, {
      rediscovery: { rediscovered: 20, vanished: 5, reversed: 0, selected: 25 },
    }),
    'rediscovery_changed: 20/5/0 -> 21/4/0',
  );
  assert.equal(
    staleReasonFor(current, {
      rediscovery: { rediscovered: 21, vanished: 4, reversed: 0, selected: 25 },
    }),
    null,
  );
});

test('missing rediscovery counts are not treated as a change', () => {
  const current = detail({ rediscovery: [{ metrics: {} }] });
  assert.equal(
    staleReasonFor(current, {
      rediscovery: { rediscovered: 20, vanished: 5, reversed: 0, selected: 25 },
    }),
    null,
  );
});

test('a missing hypothesis version keeps the explicit fallback', () => {
  const old = detail({
    dataset_relation: 'older',
    hypothesis: {
      ...detail().hypothesis,
      dataset_version: undefined,
    } as any,
  });
  assert.equal(
    staleReasonFor(old, {}),
    'dataset_version_not_current: not_recorded (dataset_relation=older)',
  );
});

test('the latest rediscovery row is the current one', () => {
  const card = defenseCardFor(detail({
    rediscovery: [
      { metrics: { rediscovered: 21, vanished: 4, reversed: 0, selected: 25 } },
      { metrics: { rediscovered: 10, vanished: 1, reversed: 0, selected: 25 } },
    ],
  }));
  assert.ok(card);
  assert.deepEqual(card.rediscovery, {
    rediscovered: 21,
    vanished: 4,
    reversed: 0,
    selected: 25,
  });
});

test('the local decision round-trips and corrupt entries are ignored', () => {
  const store = storage();
  const entry = decision();
  writeLastDecision(store, entry);
  assert.equal(defenseDecisionKey('hyp-1', 2), 'genieyumi.defense.lastDecision.v1:hyp-1:2');
  assert.deepEqual(readLastDecision(store, 'hyp-1', 2), entry);
  assert.equal(readLastDecision(store, 'hyp-1', 3), null);
  assert.equal(readLastDecision(store, 'hyp-2', 2), null);

  store.setItem(defenseDecisionKey('hyp-1', 2), '{not json');
  assert.equal(readLastDecision(store, 'hyp-1', 2), null);

  store.setItem(defenseDecisionKey('hyp-1', 2), JSON.stringify({ ...entry, decisionSource: 'search_selection' }));
  assert.equal(readLastDecision(store, 'hyp-1', 2), null);

  store.setItem(defenseDecisionKey('hyp-1', 2), JSON.stringify({ ...entry, reason: '' }));
  assert.equal(readLastDecision(store, 'hyp-1', 2), null);
});

test('the decision CSV is traceable and escapes commas and quotes', () => {
  const csv = decisionCsv([
    decision({ reason: 'line, identity "unresolved"' }),
    decision({ decision: 'selected', operator: 'PI', reason: 'go' }),
  ]);
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[0], 'hypothesis_id,revision,decision,decision_source,reason,operator,budget,decided_at');
  assert.equal(lines[1], 'hyp-1,2,deferred,human,"line, identity ""unresolved""",postdoc,60,2026-10-26T08:00:00Z');
  assert.equal(lines[2], 'hyp-1,2,selected,human,go,PI,60,2026-10-26T08:00:00Z');
  assert.equal(decisionFileName('hyp-1', 2), 'hyp-1.r2.browser-local-decision-draft');
  assert.equal(DECISION_LABELS.selected, '采纳');
});

test('unresolvable rediscovery is unknown, not evidence that the hypothesis survived', () => {
  const card = defenseCardFor(detail({ rediscovery: [{ result: 'unresolvable', new_status: 'inconclusive' }] }));
  assert.ok(card);
  assert.equal(card.vanished, null);
  assert.equal(card.advanceable, null);
});

test('the current card uses the latest rediscovery instead of older vanished rows', () => {
  const latest = (result: string) => defenseCardFor(detail({ rediscovery: [{ result }, { result: 'vanished' }] }));
  assert.equal(latest('rediscovered')?.vanished, false);
  assert.equal(latest('unresolvable')?.vanished, null);
});

test('defense provenance is per revision and ambiguous types remain unknown', () => {
  const source = detail();
  source.current_revision!.decision_spec = {
    primary: { task_type: 'partial_correlation', decision: { threshold_provenance: 'post_hoc' } },
    secondary: [
      { task_type: 'holdout_replication', decision: { threshold_provenance: 'pre_registered' } },
      { task_type: 'negative_control', decision: { threshold_provenance: 'pre_registered' } },
      { task_type: 'negative_control', decision: { threshold_provenance: 'post_hoc' } },
    ],
  };
  const rows = defenseCardFor(source)!.tasks;
  // Historical summaries alone cannot bind result rows to complete task shapes.
  assert.deepEqual(rows.map(row => row.thresholdProvenance), ['not_recorded', 'not_recorded', 'not_recorded', 'not_recorded']);
  source.current_revision!.decision_spec.primary.decision.threshold_provenance = 'invalid';
  assert.equal(defenseCardFor(source)!.tasks[0].thresholdProvenance, 'not_recorded');
});

test('defense does not attach ln provenance to an nn investigation', () => {
  const tasks = defenseTasksFromInvestigations(
    [investigation('partial_correlation', { spec_summary: { condition: 'nn' } })],
    { primary: { task_type: 'partial_correlation', condition: 'ln', decision: { threshold_provenance: 'pre_registered' } } },
  );
  assert.equal(tasks[0].condition, 'nn');
  assert.equal(tasks[0].thresholdProvenance, 'not_recorded');
});

test('defense requires the exact task shape and condition before using provenance', () => {
  const task = {
    task_type: 'partial_correlation', condition: 'ln', confounder_id: 'u1',
    variant: 'v1', split: 'evaluation', decision: { min_effect: 0.3, threshold_provenance: 'pre_registered' },
  };
  const project = (spec: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
    defenseTasksFromInvestigations([investigation('partial_correlation', {
      task_spec: spec, variant: 'v1', ...overrides,
    })], { primary: task })[0].thresholdProvenance;
  assert.equal(project(task), 'pre_registered');
  assert.equal(project({ ...task, confounder_id: 'u2' }), 'not_recorded');
  assert.equal(project({ ...task, variant: 'v2' }), 'not_recorded');
  assert.equal(project({ ...task, split: 'calibration' }), 'not_recorded');
  assert.equal(project(task, { variant: 'v2' }), 'not_recorded');
  assert.equal(project(task, { spec_summary: { condition: 'nn' } }), 'not_recorded');
  assert.equal(project(task, { spec_summary: { condition: 'ln', min_effect: 0.4 } }), 'not_recorded');
  assert.equal(project(task, { spec_summary: {} }), 'not_recorded');
  assert.equal(project({}, {}), 'not_recorded');
  const duplicated = defenseTasksFromInvestigations(
    [investigation('partial_correlation', { task_spec: task, variant: 'v1' })],
    { primary: task, secondary: [{ ...task }] },
  );
  assert.equal(duplicated[0].thresholdProvenance, 'not_recorded');
  const holdout = { task_type: 'holdout_replication', condition: 'nn', salt: 'holdout-a', decision: { threshold_provenance: 'post_hoc' } };
  const secondary = defenseTasksFromInvestigations(
    [investigation('holdout_replication', { task_spec: holdout, variant: 'holdout-a', spec_summary: { condition: 'nn' } })],
    { primary: task, secondary: [holdout, { ...holdout, salt: 'holdout-b' }] },
  );
  assert.equal(secondary[2].thresholdProvenance, 'post_hoc');
});
