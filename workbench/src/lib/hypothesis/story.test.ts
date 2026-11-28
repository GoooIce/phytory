import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGroupPack, buildHypothesisStory, frozenPageHtml } from './story.ts';
import type { HypothesisDetail } from './ledger.ts';

const detail: HypothesisDetail = {
  hypothesis: { hypothesis_id: 'hyp-read', current_revision: 2, status: 'inconclusive' },
  dataset_version: 'ds-old',
  current_revision: { revision: 2 },
  investigations: [{ revision: 2, latest_run: { run_id: 'investigation-2' } }],
};

test('a failed provenance read remains unavailable in offline reading and blocks a citable pack', () => {
  const story = buildHypothesisStory(detail, null, null, { cause: 'api_error', asOf: '2026-11-01T10:00:00Z' });
  const page = frozenPageHtml(detail, story, null, '2026-11-01T10:01:00Z');
  assert.match(page.html, /api_error/);
  assert.match(page.html, /2026-11-01T10:00:00Z/);
  assert.match(page.html, /读取失败/);
  assert.doesNotMatch(page.html, /缺环按 not_recorded/);
  assert.equal(story.hops.find(hop => hop.id === 'investigation_run')?.value, 'investigation-2');
  const pack = buildGroupPack([{ detail, story, defense: null }], '2026-11-01T10:01:00Z', 'citable');
  assert.deepEqual(pack.blocked, ['hyp-read']);
  assert.equal(pack.html, '', 'refused packs cannot contain a citable HTML artifact');
});

test('a provenance record from another revision cannot complete the selected object chain', () => {
  const selected = { ...detail, hypothesis: { ...detail.hypothesis, dataset_version: 'ds-object' }, dataset_version: 'ds-current' };
  const story = buildHypothesisStory(selected, {
    hypothesis_id: 'hyp-read', revision: 1, dataset_version: 'ds-object',
    search_run_id: 'search-1', search_selection_id: 'selection-1', investigation_run_id: 'investigation-1',
    evidence_id: 'evidence-1', verified_hops: ['search_run', 'search_selection', 'investigation_run', 'evidence'],
  });
  assert.equal(story.datasetVersion, 'ds-object');
  assert.equal(story.revision, 2);
  assert.equal(story.broken, true);
  assert.equal(story.read.cause, 'identity_mismatch');
  assert.equal(story.hops.find(hop => hop.id === 'search_run')?.value, null);
  assert.equal(story.hops.find(hop => hop.id === 'investigation_run')?.value, 'investigation-2');
  assert.match(frozenPageHtml(selected, story, null, '2026-11-01').html, /identity_mismatch/);
});

test('frozen and group reading retain the matching local identity without borrowing another metabolite record', () => {
  const selected: HypothesisDetail = { ...detail, pair: { src: { type: 'gene', id: 'G1' }, dst: { type: 'metabolite', id: 'M1' } }, identity: { entity_type: 'metabolite', entity_id: 'M1', classified: false } };
  const story = buildHypothesisStory(selected, null);
  const reading = { revision: 2, investigationsComplete: true, localIdentity: { entityId: 'M1', ms2: 'recorded' as const, standard: 'recorded' as const, note: null, operator: 'fixture reviewer', recordedAt: '2026-11-01' } };
  for (const html of [
    frozenPageHtml(selected, story, null, '2026-11-01', reading).html,
    buildGroupPack([{ detail: selected, story, defense: null, reading }], '2026-11-01', 'internal').html,
  ]) {
    assert.match(html, /MS2 recorded（本地记录）/);
    assert.match(html, /标准品 recorded（本地记录）/);
    assert.match(html, /classified false（registry）/);
  }
  const other = { ...reading, localIdentity: { ...reading.localIdentity, entityId: 'M2' } };
  assert.match(frozenPageHtml(selected, story, null, '2026-11-01', other).html, /MS2 not_recorded（本地记录）/);
});

test('an unavailable defense read retains its own cause and as-of even when all provenance hops are recorded', () => {
  const story = buildHypothesisStory(detail, {
    search_run_id: 'search', search_selection_id: 'selection', investigation_run_id: 'investigation-2', evidence_id: 'evidence',
    verified_hops: ['search_run', 'search_selection', 'investigation_run', 'evidence'],
  }, null, { cause: null, asOf: '2026-11-01T10:00:00Z' });
  assert.equal(story.broken, false);
  const reading = { revision: 2, investigationsComplete: true, defenseRead: { cause: 'api_error' as const, asOf: '2026-11-01T10:02:00Z' }, defenseSource: 'fallback：revision r2（registry）' };
  for (const html of [
    frozenPageHtml(detail, story, null, '2026-11-01', reading).html,
    buildGroupPack([{ detail, story, defense: null, reading }], '2026-11-01', 'internal').html,
  ]) {
    assert.match(html, /data-defense-availability="api_error"/);
    assert.match(html, /2026-11-01T10:02:00Z/);
    assert.match(html, /fallback：revision r2/);
    assert.match(html, /读取失败/);
    assert.match(html, /不可引用/);
    assert.doesNotMatch(html, /这个 revision 没有 typed task 记录/);
  }
  const citable = buildGroupPack([{ detail, story, defense: null, reading }], '2026-11-01', 'citable');
  assert.deepEqual(citable.blocked, ['hyp-read']);
  assert.equal(citable.html, '');
});
