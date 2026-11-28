import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EvidenceHypothesisRef } from '../evidence/types.ts';
import {
  HYPOTHESIS_STATUS_SHAPE,
  HYPOTHESIS_STATUS_TEXT,
  copyHypothesisReference,
  hypothesisPill,
  hypothesisStatus,
  researchLabPrompt,
  researchLabState,
  type HypothesisDetail,
} from './ledger.ts';

function detail(overrides: Partial<HypothesisDetail> = {}): HypothesisDetail {
  return {
    dataset_version: 'ds20261017.0',
    hypothesis: {
      hypothesis_id: 'hyp-1',
      dataset_version: 'ds20261017.0',
      title: 'Zm1 → M1',
      claim: '在 ln 口径下，gene Zm1 与 metabolite M1 正相关。第二句。',
      uncertainty: '混杂可能来自根性状。',
      status: 'supported',
      stored_status: 'supported',
      status_error: null,
      current_revision: 2,
      created_at: null,
      updated_at: null,
    },
    pair: { src: { type: 'gene', id: 'Zm1', label: 'Sylpin' }, dst: { type: 'metabolite', id: 'M1', label: 'Met' } },
    condition: 'ln',
    dataset_relation: 'current',
    current_revision: {
      revision: 2,
      claim: '在 ln 口径下，gene Zm1 与 metabolite M1 正相关。第二句。',
      decision_rule: 'primary=partial_correlation',
      decision_spec: {
        primary: { task_type: 'partial_correlation', condition: 'ln', decision: { alpha: 0.05, direction: 'positive', min_effect: 0.2, min_n: 30 } },
        secondary: [],
      },
      alternatives: [],
      evidence: [],
      contributions: [],
      quality: {},
      author: 'revise:comparator',
      created_at: null,
      derived_status: 'supported',
      derived_status_source: 'derived',
      changed_from_previous: null,
      changed_source: 'none',
      diff: null,
    },
    revisions: [],
    criteria: { primary: { support: [], refute: [], inconclusive: [] }, secondary: [] },
    decision_rule: { text: 'rule', author: 'revise:comparator', note: '' },
    alternatives: [],
    evidence: [],
    family_q: null,
    investigations: [],
    credit: { summary: [], entries: [] },
    rediscovery: [],
    data_integrity: [],
    ...overrides,
  };
}

test('hypothesis status words and shapes are the four ledger states only', () => {
  assert.equal(HYPOTHESIS_STATUS_TEXT.supported, '支持');
  assert.equal(HYPOTHESIS_STATUS_TEXT.refuted, '反驳');
  assert.equal(HYPOTHESIS_STATUS_TEXT.inconclusive, '证据不足');
  assert.equal(HYPOTHESIS_STATUS_TEXT.not_run, '未运行');
  assert.equal(HYPOTHESIS_STATUS_TEXT.unknown, '状态不可读');
  assert.notEqual(HYPOTHESIS_STATUS_SHAPE.supported, HYPOTHESIS_STATUS_SHAPE.refuted);

  assert.equal(hypothesisStatus({ status: 'proposed', status_error: null }), 'not_run');
  assert.equal(hypothesisStatus({ status: null, status_error: 'HYPOTHESIS_STATUS_UNKNOWN' }), 'unknown');
  assert.equal(hypothesisStatus({ status: null, status_error: null }), 'unknown');
});

test('the evidence pill distinguishes linked, not_run, missing and fixture', () => {
  const linked: EvidenceHypothesisRef = { id: 'hyp-1', revision: 2, status: 'supported' };
  assert.deepEqual(hypothesisPill(linked), {
    text: '假设 hyp-1 · r2 · 支持',
    clickable: true,
    status: 'supported',
    staleRevision: false,
  });

  const notRun: EvidenceHypothesisRef = { id: 'hyp-1', revision: 4, status: 'not_run' };
  assert.match(hypothesisPill(notRun).text, /r4 · 未运行/);

  assert.equal(hypothesisPill(null).clickable, false);
  assert.equal(hypothesisPill(null).text, '未关联假设');

  assert.equal(hypothesisPill(linked, { fixture: true }).text, '离线样例 · 未关联假设');
  assert.equal(hypothesisPill(linked, { fixture: true }).clickable, false);

  assert.equal(
    hypothesisPill({ id: 'hyp-2', revision: 2, status: 'supported' }, { currentRevision: 5 }).staleRevision,
    true,
  );
  assert.match(
    hypothesisPill({ id: 'hyp-2', revision: 2, status: 'supported' }, { currentRevision: 5 }).text,
    /r2 · 支持/,
    'the pill keeps the linked revision',
  );

  assert.deepEqual(
    hypothesisPill(null, { resolverMatch: 'ambiguous' }),
    { text: '未确定关联假设', clickable: true, status: 'unknown', staleRevision: false },
  );
  assert.equal(hypothesisPill(null, { resolverMatch: 'none' }).text, '未关联假设（该数据集版本/条件）');
  assert.match(hypothesisPill(null, { resolverMatch: 'linked', resolvedId: 'hyp-9', resolvedRevision: 3, resolvedStatus: 'inconclusive' }).text, /hyp-9 · r3 · 证据不足（当前）/);
});

test('copy reference includes id, revision, first claim sentence, condition label, dataset and status', () => {
  const text = copyHypothesisReference(detail());
  assert.match(text, /^Phytory 禾络 假设 hyp-1 r2：在 ln 口径下，gene Zm1 与 metabolite M1 正相关。 · ln level · ds20261017\.0 · 支持$/);

  const paired = copyHypothesisReference(detail({ condition: 'paired_response' }));
  assert.match(paired, /ln→nn response difference/, 'the copy carries the response-difference label');
  assert.equal(/\bpaired_response\b/.test(paired), false, 'the raw condition token is never copied');

  assert.match(copyHypothesisReference(detail({ condition: 'nn' })), / · nn level · /);
  assert.match(copyHypothesisReference(detail({ dataset_version: 'ds-current' })), /ds20261017\.0/);
  assert.doesNotMatch(copyHypothesisReference(detail({ dataset_version: 'ds-current' })), /ds-current/);

  const missing = detail({ condition: null, dataset_version: null });
  missing.hypothesis.claim = null;
  assert.match(copyHypothesisReference(missing), /not_recorded/);
  assert.match(copyHypothesisReference(missing), / · not_recorded · /, 'a missing condition reads not_recorded');
});

test('research lab prompt carries the review context and asks for the research-loop skill', () => {
  const prompt = researchLabPrompt(detail());
  for (const needle of ['hyp-1', 'r2', 'partial_correlation', '0.2', 'supported', 'ln', 'ds20261017.0', '混杂可能来自根性状']) {
    assert.ok(prompt.includes(needle), `prompt includes ${needle}`);
  }
  assert.match(prompt, /research-loop/);
  assert.match(prompt, /不要自动写 registry|只复核|报告是否改判/);
  assert.equal(/\/Users\/|\/home\/|file:\/\//.test(prompt), false, 'the prompt has no machine paths');
});

test('research lab availability maps the bridge three-state plus broken', () => {
  assert.equal(researchLabState({ installed: true, broken: null }), 'installed');
  assert.equal(researchLabState({ installed: false, broken: null }), 'not_installed');
  assert.equal(researchLabState({ installed: false, broken: 'bad bundle' }), 'broken');
  assert.equal(researchLabState({ installed: null, broken: null }), 'unknown');
});

import { ledgerQueryString } from './client.ts';

test('ledger query string keeps repeated status and omits empty filters', () => {
  const qs = ledgerQueryString({ status: ['supported', 'not_run'], condition: 'ln', scope: 'all', limit: 20 });
  const params = new URLSearchParams(qs);
  assert.deepEqual(params.getAll('status'), ['supported', 'not_run']);
  assert.equal(params.get('condition'), 'ln');
  assert.equal(params.get('scope'), 'all');
  assert.equal(params.get('limit'), '20');
  assert.equal(params.has('pair'), false);
});

test('threshold provenance normalizes only display and does not mutate the raw spec', async () => {
  const { thresholdProvenance } = await import('./ledger.ts');
  for (const value of [null, undefined, '', 'invented', false, 0]) assert.equal(thresholdProvenance(value), 'not_recorded');
  assert.equal(thresholdProvenance('pre_registered'), 'pre_registered');
  assert.equal(thresholdProvenance('post_hoc'), 'post_hoc');
  const raw = { primary: { decision: {} }, secondary: [{ decision: { threshold_provenance: 'invalid' } }] };
  const before = JSON.stringify(raw);
  thresholdProvenance(raw.secondary[0].decision.threshold_provenance);
  assert.equal(JSON.stringify(raw), before);
});
