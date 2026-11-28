// Phase 2A F4 selection → ledger handoff projections.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  breadcrumbFor,
  decisionSourceFor,
  handoffFromRun,
  handoffNotice,
  handoffTarget,
  isMissingHypothesisError,
  revisionInDetail,
  revisionLabel,
} from './handoff.ts';
import type { RunDetail } from './client.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';

function runDetail(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    run: {
      token: 'aaaa1111',
      run_id: 'search-507f40c55f13',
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
      selected: { hypothesis_id: 'H-1234', revision: 2 },
      candidates_total: 2,
      selected_count: 1,
      never_selected: 1,
      decision_support_tie: false,
      wall_clock_ms: 1000,
      llm_calls: 4,
      llm_calls_max: 4,
      credit_rows: 0,
      dataset_version: 'ds20261017.0',
      legacy: false,
      invalid: false,
      error_code: null,
      missing_fields: [],
    },
    legacy: false,
    invalid: false,
    error_code: null,
    record: {
      run_id: 'search-507f40c55f13',
      dataset_version: 'ds20261017.0',
      condition: 'ln',
      terminal_state: 'completed_with_selection',
      truncation: 'none',
      reason_code: 'selection',
      fidelity: 'stub',
      record_state: 'complete',
      selection_outcome: 'selected',
      selection_origin: 'stub',
      provenance_status: 'complete',
      claimable: false,
      budget: {},
      provenance: {},
      derived_from: {},
      record_sha256: 'a'.repeat(64),
      missing_fields: [],
      critiques: [],
      selection: {
        selection_id: 'ssel-1',
        selected_hypothesis_id: 'H-1234',
        selected_revision: 2,
        direction: 'select',
        next_action: 'stop',
      },
      selection_reason: [],
      unresolved_reason: null,
      decision_support_tie: false,
      candidates: [],
      candidates_total: 2,
      selected: 1,
      never_selected: 1,
      credit_rows: 0,
      phases: [],
      consequence: null,
      cause_counts: { call_timeout: 0, provider_error: 0 },
      source_registry_sha: null,
    },
    artifacts: [],
    ...overrides,
  };
}

function detail(revisions: number[]): HypothesisDetail {
  return {
    hypothesis: {
      hypothesis_id: 'H-1234',
      status: 'supported',
      current_revision: revisions[revisions.length - 1] ?? null,
    },
    current_revision: { revision: revisions[revisions.length - 1] ?? 1 },
    revisions: revisions.map((revision) => ({ revision })),
  };
}

test('a selected run offers a handoff carrying the run and revision ids', () => {
  const handoff = handoffFromRun(runDetail());
  assert.deepEqual(handoff, {
    runToken: 'aaaa1111',
    runId: 'search-507f40c55f13',
    hypothesisId: 'H-1234',
    revision: 2,
    selectionOrigin: 'stub',
  });
  assert.equal(breadcrumbFor(handoff!), 'run search-507f40c55f13 · H-1234 revision 2');
  assert.equal(revisionLabel(handoff!), 'H-1234 revision 2');
});

test('an unresolved or legacy run offers no handoff', () => {
  const unresolved = runDetail();
  unresolved.record!.selection = null;
  unresolved.run.selected = null;
  assert.equal(handoffFromRun(unresolved), null);

  const legacy = runDetail({ record: null, legacy: true });
  assert.equal(handoffFromRun(legacy), null);
  assert.equal(handoffFromRun(null), null);
});

test('a missing revision is named, never replaced', () => {
  const handoff = handoffFromRun(runDetail())!;
  assert.equal(revisionInDetail(detail([1, 2]), 2)?.revision, 2);
  assert.equal(revisionInDetail(detail([1]), 2), null);
  assert.equal(revisionInDetail(detail([1]), null), null);
  assert.equal(handoffTarget(handoff, detail([1, 2])).state, 'present');
  const missing = handoffTarget(handoff, detail([1]));
  assert.deepEqual(missing, { state: 'missing', revision: 2 });
  assert.equal(
    handoffNotice(handoff, missing),
    'source run exists, ledger entry missing · H-1234 revision 2',
  );
});

test('an unrecorded revision is not reported as a missing ledger entry', () => {
  const handoff = { ...handoffFromRun(runDetail())!, revision: null };
  const unrecorded = handoffTarget(handoff, detail([1]));
  assert.deepEqual(unrecorded, { state: 'not_recorded' });
  assert.equal(
    handoffNotice(handoff, unrecorded),
    'source run exists, selected revision not_recorded · H-1234 revision not_recorded',
  );
});

test('only the host NOT_FOUND code counts as a missing ledger entry', () => {
  assert.equal(isMissingHypothesisError('HYPOTHESIS_NOT_FOUND: hypothesis H-1234 not found'), true);
  assert.equal(isMissingHypothesisError('HTTP 500'), false);
  assert.equal(isMissingHypothesisError(null), false);
});

test('only a live or stub origin is a search selection', () => {
  const handoff = handoffFromRun(runDetail())!;
  assert.equal(decisionSourceFor(handoff), 'search_selection');
  assert.equal(decisionSourceFor({ ...handoff, selectionOrigin: 'demo' }), 'demo');
  assert.equal(decisionSourceFor({ ...handoff, selectionOrigin: null }), 'not_recorded');
  assert.equal(decisionSourceFor({ ...handoff, selectionOrigin: 'something' }), 'not_recorded');
});
