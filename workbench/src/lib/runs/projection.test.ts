import assert from 'node:assert/strict';
import test from 'node:test';

import type { RunCritique, RunPhase, RunRow } from './client.ts';
import {
  NOTES,
  TERMINAL_STATES,
  dimensionRows,
  emptyStateFor,
  forbiddenScoreKeys,
  formatCalls,
  formatCount,
  formatWallClock,
  phasesForDisplay,
  raterFamilyWarning,
  selectionReasonLines,
  shortRevision,
  stripComposite,
  terminalLabel,
  terminalShape,
  truncationLabel,
} from './projection.ts';

function critique(overrides: Partial<RunCritique> = {}): RunCritique {
  return {
    critique_id: 'crit-1',
    rater_slot: 1,
    rater_model: 'alpha/flash',
    model_family: 'alpha',
    blind_order: 0,
    agreement: 'agreed',
    valid: true,
    verdict_unblinded: 'hyp-a',
    verdict: {
      dimensions: {
        falsifiability: { choice: 'A' },
        evidence_support: { choice: 'B' },
        decision_consequence: { choice: 'tie' },
        specificity: { choice: 'A' },
        alternatives: { choice: 'A' },
      },
      overall: 'A',
      hard_flags: [],
    },
    ...overrides,
  };
}

function row(overrides: Partial<RunRow> = {}): RunRow {
  return {
    token: 'abcdef0123456789abcdef01',
    run_id: 'search-abc',
    created_at: null,
    finished_at: null,
    terminal_state: 'completed_with_selection',
    truncation: 'none',
    reason_code: 'selection',
    record_state: 'complete',
    fidelity: 'stub',
    claimable: false,
    selection_origin: 'stub',
    provenance_status: 'complete',
    selection_outcome: 'selected',
    selected: { hypothesis_id: 'hyp-a', revision: 2 },
    candidates_total: 2,
    selected_count: 1,
    never_selected: 1,
    decision_support_tie: false,
    wall_clock_ms: 581000,
    llm_calls: 4,
    llm_calls_max: 4,
    credit_rows: 0,
    dataset_version: 'ds20261017.0',
    legacy: false,
    invalid: false,
    error_code: null,
    missing_fields: [],
    ...overrides,
  };
}

test('every terminal state has a unique label and shape', () => {
  const labels = TERMINAL_STATES.map((state) => terminalLabel(state));
  const shapes = TERMINAL_STATES.map((state) => terminalShape(state));
  assert.equal(new Set(labels).size, TERMINAL_STATES.length);
  assert.equal(new Set(shapes).size, TERMINAL_STATES.length);
  assert.equal(terminalLabel(null), '未记录');
  assert.equal(terminalShape(null), '⌁');
  assert.equal(truncationLabel('wall_clock'), 'wall clock 截断');
  assert.equal(truncationLabel(null), 'not_recorded');
});

test('wall clock renders as mm:ss and never zero-fills an unknown', () => {
  assert.equal(formatWallClock(581000), '09:41');
  assert.equal(formatWallClock(0), '00:00');
  assert.equal(formatWallClock(3_600_000), '1:00:00');
  assert.equal(formatWallClock(null), 'not_recorded');
  assert.equal(formatCalls(4, 4), '4/4');
  assert.equal(formatCalls(null, null), 'not_recorded/not_recorded');
  assert.equal(formatCount(0), '0');
  assert.equal(formatCount(null), 'not_recorded');
  assert.equal(shortRevision({ hypothesis_id: 'hyp-a', revision: 2 }), 'hyp-a r2');
  assert.equal(shortRevision(null), 'not_recorded');
});

test('the blinded comparison is five dimensions and two raters', () => {
  const rows = dimensionRows([
    critique(),
    critique({
      critique_id: 'crit-2',
      rater_slot: 2,
      rater_model: 'beta/flash',
      model_family: 'beta',
      blind_order: 1,
      verdict_unblinded: 'hyp-a',
      verdict: {
        dimensions: {
          falsifiability: { choice: 'B' },
          evidence_support: { choice: 'A' },
          decision_consequence: { choice: 'tie' },
          specificity: { choice: 'B' },
          alternatives: { choice: 'B' },
        },
        overall: 'B',
        hard_flags: [],
      },
    }),
  ]);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((entry) => entry.dimension), [
    'falsifiability',
    'evidence_support',
    'decision_consequence',
    'specificity',
    'alternatives',
  ]);
  assert.equal(rows[0].a, 'A');
  assert.equal(rows[0].b, 'B');
  assert.equal(rows[0].agreement, 'agree');
});

test('dimension agreement unblinds the swapped order labels', () => {
  const rows = dimensionRows([
    critique({
      agreement: null,
      blind_order: 0,
      verdict: {
        dimensions: {
          falsifiability: { choice: 'A' },
          evidence_support: { choice: 'A' },
          decision_consequence: { choice: 'tie' },
          specificity: { choice: 'A' },
          alternatives: { choice: 'A' },
        },
        overall: 'A',
        hard_flags: [],
      },
    }),
    critique({
      rater_slot: 2,
      agreement: null,
      blind_order: 1,
      verdict: {
        dimensions: {
          falsifiability: { choice: 'B' },
          evidence_support: { choice: 'A' },
          decision_consequence: { choice: 'tie' },
          specificity: { choice: 'B' },
          alternatives: { choice: 'B' },
        },
        overall: 'B',
        hard_flags: [],
      },
    }),
  ]);
  assert.equal(rows[0].agreement, 'agree');
  assert.equal(rows[1].agreement, 'differ');
  assert.equal(rows[2].agreement, 'agree');
});

test('same-family raters are flagged as a position check', () => {
  assert.equal(raterFamilyWarning([critique(), critique({ rater_slot: 2 })]), true);
  assert.equal(
    raterFamilyWarning([critique(), critique({ rater_slot: 2, model_family: 'beta' })]),
    false,
  );
});

test('expected phases preserve results and mark missing work not_started', () => {
  const phases: RunPhase[] = [
    { phase: 'seed', status: 'ok', reason: null, wall_ms: null, candidate_id: null, outcome: null },
    { phase: 'generate', status: 'ok', reason: null, wall_ms: null, candidate_id: 'cand-a', outcome: null },
    { phase: 'critique_pair', status: 'running', reason: null, wall_ms: null, candidate_id: null, outcome: null },
  ];
  const rows = phasesForDisplay(phases, 2);
  assert.equal(rows.find((entry) => entry.phase === 'seed')?.status, 'ok');
  assert.equal(rows.find((entry) => entry.phase === 'critique_pair')?.status, 'not_started');
  assert.equal(rows.find((entry) => entry.phase === 'run')?.status, 'not_started');
  assert.equal(rows.find((entry) => entry.phase === 'evolve')?.status, 'not_started');

  const empty = phasesForDisplay([], 0);
  assert.equal(empty.find((entry) => entry.phase === 'evolve')?.status, 'skipped');
  assert.equal(empty.find((entry) => entry.phase === 'evolve')?.reason, 'no parent');
});

test('composite and score keys are stripped before render or export', () => {
  const payload = {
    quality_json: {
      falsifiability: 0.8,
      composite: 0.73,
      nested: { total_score: 0.73, keep: 1 },
    },
    win_rate: 0.5,
    confidence_percentage: 88,
    keep: { composite: 1, value: 'x' },
  };
  const stripped = stripComposite(payload) as Record<string, any>;
  assert.deepEqual(stripped, {
    quality_json: { falsifiability: 0.8, nested: { keep: 1 } },
    keep: { value: 'x' },
  });
  assert.deepEqual(forbiddenScoreKeys(payload).sort(), [
    'confidence_percentage',
    'keep.composite',
    'quality_json.composite',
    'quality_json.nested.total_score',
    'win_rate',
  ]);
});

test('a missing selection reason is not reverse-engineered', () => {
  assert.deepEqual(
    selectionReasonLines({
      selection_reason: ['agreed_verdict'],
      unresolved_reason: null,
      selection_outcome: 'selected',
      selection: {},
    }),
    ['agreed_verdict'],
  );
  assert.deepEqual(
    selectionReasonLines({
      selection_reason: null,
      unresolved_reason: null,
      selection_outcome: 'selected',
      selection: {},
    }),
    [NOTES.missingReason],
  );
  assert.deepEqual(
    selectionReasonLines({
      selection_reason: ['no_gain', 'different_anchor'],
      unresolved_reason: 'unresolved_after_restart',
      selection_outcome: 'unresolved',
      selection: {},
    }),
    ['unresolved_after_restart'],
  );
  assert.deepEqual(
    selectionReasonLines({
      selection_reason: null,
      unresolved_reason: null,
      selection_outcome: 'not_attempted',
      selection: null,
    }),
    ['not_recorded'],
  );
});

test('empty states are distinct and claim-critical notes are exact', () => {
  assert.equal(emptyStateFor({ roots: [{ available: false, run_count: 0 }], runs: [] }), 'no_roots');
  assert.equal(emptyStateFor({ roots: [{ available: true, run_count: 0 }], runs: [] }), 'no_runs');
  assert.equal(emptyStateFor({ roots: [{ available: true, run_count: 1 }], runs: [row()] }), null);
  assert.equal(NOTES.selectedScope, 'the only selected item of this run; not ranked against the side branch');
  assert.equal(NOTES.noScore, 'no single preference score; ties and uncertainty become unresolved');
  assert.equal(NOTES.familyWarning, 'same model with swapped order is a position check, not two independent raters');
  assert.equal(NOTES.qualityCaveat, 'form quality, not scientific truth, and not a rater preference score');
  assert.equal(NOTES.missingReason, 'reason not recorded (the selection record has no reason)');
  assert.equal(NOTES.verdictIsNotReason, 'this is verdict data, not a selection reason');
});
