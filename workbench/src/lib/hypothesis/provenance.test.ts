// Ticket 07: the five-hop provenance source and the rediscovery version state.
//
// The strip is a read-only projection: every ref is the id the payload
// recorded, a hop nothing recorded is `not_recorded` (hollow), a hop the chain
// never had is `not_applicable` (muted), and the chain is never a fraction.
// `not_run` and `no_change` differ in word, glyph and shape; `vanished` is a
// banner; `stable` is never a state; no filesystem path is rendered.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { HypothesisDetail } from './ledger.ts';
import {
  HOP_LABEL,
  HOP_ORDER,
  HOP_STATUS_TEXT,
  REDISCOVERY_TEXT,
  SOURCE_TEXT,
  detailProvenance,
  provenanceView,
  type ProvenanceView,
} from './provenance.ts';

function hop(hopId: string, status: string, ref: string | null = null) {
  return { hop: hopId, status, ref };
}

function payload(overrides: Record<string, any> = {}) {
  return {
    source: 'selected_by_search',
    source_ref: { run_id: 'search-run-1', selection_id: 'sel-1', selected_revision: 2 },
    hops: [
      hop('search_run', 'recorded', 'search-run-1'),
      hop('search_selection', 'recorded', 'sel-1'),
      hop('hypothesis_revision', 'recorded', 'r2'),
      hop('investigation_run', 'recorded', 'run-42'),
      hop('evidence', 'recorded', '2 refs · e00000001'),
    ],
    version: {
      dataset_version: 'ds20261017.0',
      rediscovery: 'not_run',
      rediscovery_id: null,
      from_version: null,
      to_version: null,
    },
    ...overrides,
  };
}

function hopsOf(view: ProvenanceView) {
  return new Map(view.hops.map((entry) => [entry.hop, entry]));
}

/** Every string the strip would render, for the vocabulary assertions. */
function renderedText(view: ProvenanceView): string[] {
  return [
    view.sourceLabel,
    view.sourceToken,
    ...view.sourceRef,
    ...view.hops.flatMap((entry) => [entry.label, entry.statusText, entry.ref ?? '']),
    view.version.datasetVersion,
    view.version.label,
    view.version.token,
    view.version.glyph,
    view.version.detail ?? '',
  ];
}

test('selected_by_search keeps the search hops and the selected revision', () => {
  const view = provenanceView(payload());

  assert.equal(view.source, 'selected_by_search');
  assert.equal(view.sourceLabel, '搜索选中');
  assert.equal(view.sourceToken, 'selected by search');
  assert.deepEqual(view.sourceRef, ['run_id search-run-1', 'selection_id sel-1', 'selected_revision r2']);

  const hops = hopsOf(view);
  assert.equal(hops.get('search_run')?.status, 'recorded');
  assert.equal(hops.get('search_run')?.ref, 'search-run-1');
  assert.equal(hops.get('search_run')?.shape, 'solid');
  assert.equal(hops.get('search_selection')?.ref, 'sel-1');
  // The selected revision is kept: it is not rewritten from another surface.
  assert.equal(hops.get('hypothesis_revision')?.ref, 'r2');
  assert.equal(hops.get('investigation_run')?.ref, 'run-42');
  assert.equal(hops.get('evidence')?.ref, '2 refs · e00000001');
});

test('rsi_applied marks both search hops not_applicable and keeps the cycle ref', () => {
  const view = provenanceView(payload({
    source: 'rsi_applied',
    source_ref: { cycle_id: 'rsi-cycle-1', application_id: 'rsi-app-1' },
    hops: [
      hop('search_run', 'not_applicable'),
      hop('search_selection', 'not_applicable'),
      hop('hypothesis_revision', 'recorded', 'r1'),
      hop('investigation_run', 'not_recorded'),
      hop('evidence', 'recorded', 'e00000001'),
    ],
  }));

  assert.equal(view.source, 'rsi_applied');
  assert.equal(view.sourceToken, 'RSI applied');
  assert.deepEqual(view.sourceRef, ['cycle_id rsi-cycle-1', 'application_id rsi-app-1']);

  const hops = hopsOf(view);
  assert.equal(hops.get('search_run')?.status, 'not_applicable');
  assert.equal(hops.get('search_run')?.statusText, '不适用');
  assert.equal(hops.get('search_run')?.muted, true);
  assert.equal(hops.get('search_run')?.shape, 'solid');
  assert.equal(hops.get('search_run')?.ref, null);
  assert.equal(hops.get('search_selection')?.status, 'not_applicable');
  // Missing is a different state and a different shape.
  assert.equal(hops.get('investigation_run')?.status, 'not_recorded');
  assert.equal(hops.get('investigation_run')?.statusText, '未记录');
  assert.equal(hops.get('investigation_run')?.shape, 'hollow');
  assert.equal(hops.get('investigation_run')?.muted, false);
});

test('seeded_from_edges has no search hop and no run or cycle reference', () => {
  const view = provenanceView(payload({
    source: 'seeded_from_edges',
    source_ref: {},
    hops: [
      hop('search_run', 'not_applicable'),
      hop('search_selection', 'not_applicable'),
      hop('hypothesis_revision', 'recorded', 'r1'),
      hop('investigation_run', 'not_recorded'),
      hop('evidence', 'recorded', 'e00000001'),
    ],
  }));

  assert.equal(view.source, 'seeded_from_edges');
  assert.equal(view.sourceToken, 'seeded from edges');
  assert.deepEqual(view.sourceRef, []);
  const hops = hopsOf(view);
  assert.equal(hops.get('search_run')?.status, 'not_applicable');
  assert.equal(hops.get('search_selection')?.status, 'not_applicable');
  assert.equal(hops.get('evidence')?.ref, 'e00000001');
});

test('not_recorded attributes no hop and invents no id', () => {
  const view = provenanceView({ source: 'not_recorded', source_ref: {}, hops: [], version: {} });

  assert.equal(view.source, 'not_recorded');
  assert.equal(view.sourceLabel, '来源未记录');
  assert.deepEqual(view.sourceRef, []);
  assert.deepEqual(view.hops.map((entry) => entry.hop), [...HOP_ORDER]);
  assert.deepEqual(
    view.hops.map((entry) => [entry.status, entry.ref, entry.shape]),
    HOP_ORDER.map(() => ['not_recorded', null, 'hollow']),
  );
  assert.equal(view.version.datasetVersion, 'not_recorded');
  assert.equal(view.version.rediscovery, 'not_run');
});

test('an absent payload is the empty projection, never a filled chain', () => {
  const view = provenanceView(null);
  assert.equal(view.source, 'not_recorded');
  assert.equal(view.hops.length, 5);
  assert.ok(view.hops.every((entry) => entry.status === 'not_recorded' && entry.ref === null));

  const detail = { hypothesis: { hypothesis_id: 'hyp-1' } } as unknown as HypothesisDetail;
  assert.equal(detailProvenance(detail).source, 'not_recorded');
  assert.equal(detailProvenance(null).version.rediscovery, 'not_run');
});

test('a stray hop record never survives an unattributed source', () => {
  const view = provenanceView(payload({ source: 'not_recorded' }));
  assert.ok(view.hops.every((entry) => entry.status === 'not_recorded' && entry.shape === 'hollow'));
});

test('a recorded hop without its id is not recorded', () => {
  const view = provenanceView(payload({
    hops: [
      hop('search_run', 'recorded', ''),
      hop('search_selection', 'recorded', null),
      hop('hypothesis_revision', 'recorded', 'r2'),
      hop('investigation_run', 'recorded', 'run-42'),
      hop('evidence', 'garbage', 'e00000001'),
    ],
  }));
  const hops = hopsOf(view);
  assert.equal(hops.get('search_run')?.status, 'not_recorded');
  assert.equal(hops.get('search_run')?.ref, null);
  assert.equal(hops.get('search_run')?.shape, 'hollow');
  assert.equal(hops.get('search_selection')?.status, 'not_recorded');
  // An unreadable status is missing, and its ref is not shown.
  assert.equal(hops.get('evidence')?.status, 'not_recorded');
  assert.equal(hops.get('evidence')?.ref, null);
});

test('the five hops render in their fixed order even when the payload reorders them', () => {
  const view = provenanceView(payload({
    hops: [
      hop('evidence', 'recorded', 'e00000001'),
      hop('investigation_run', 'recorded', 'run-42'),
      hop('hypothesis_revision', 'recorded', 'r2'),
      hop('search_selection', 'recorded', 'sel-1'),
      hop('search_run', 'recorded', 'search-run-1'),
    ],
  }));
  assert.deepEqual(view.hops.map((entry) => entry.hop), [...HOP_ORDER]);
  assert.equal(view.hops[0].ref, 'search-run-1');
  assert.equal(view.hops[4].ref, 'e00000001');
  // Labels are the fixed hop words, not the payload's own strings.
  assert.deepEqual(view.hops.map((entry) => entry.label), HOP_ORDER.map((id) => HOP_LABEL[id]));
});

test('rediscovery maps every recorded state and never says stable', () => {
  const mapped = [
    ['not_run', 'not_run', '未运行'],
    ['rediscovered', 'no_change', '复核无变化'],
    ['no_change', 'no_change', '复核无变化'],
    ['reversed', 'reversed', '方向反转'],
    ['vanished', 'vanished', '已消失'],
    ['unresolvable', 'unresolvable', '无法复核'],
    ['stable', 'unresolvable', '无法复核'],
  ] as const;
  for (const [stored, expected, label] of mapped) {
    const view = provenanceView(payload({
      version: { dataset_version: 'ds20261017.0', rediscovery: stored },
    }));
    assert.equal(view.version.rediscovery, expected, stored);
    assert.equal(view.version.label, label, stored);
    assert.notEqual(view.version.label, 'stable');
  }
  // absent is not_run, never a silent no_change
  assert.equal(provenanceView(payload({ version: { dataset_version: 'ds1' } })).version.rediscovery, 'not_run');
});

test('not_run and no_change differ in word, glyph and shape', () => {
  const notRun = provenanceView(payload({ version: { dataset_version: 'ds1', rediscovery: 'not_run' } })).version;
  const noChange = provenanceView(payload({ version: { dataset_version: 'ds1', rediscovery: 'rediscovered' } })).version;

  assert.notEqual(notRun.label, noChange.label);
  assert.notEqual(notRun.token, noChange.token);
  assert.notEqual(notRun.glyph, noChange.glyph);
  assert.equal(notRun.shape, 'hollow');
  assert.equal(noChange.shape, 'solid');
  assert.equal(noChange.muted, true);
  assert.equal(notRun.muted, false);
  assert.equal(notRun.warn, false);
  assert.equal(noChange.warn, false);
});

test('reversed and unresolvable are warnings; vanished is a banner', () => {
  for (const state of ['reversed', 'unresolvable'] as const) {
    const version = provenanceView(payload({ version: { dataset_version: 'ds1', rediscovery: state } })).version;
    assert.equal(version.warn, true, state);
    assert.equal(version.banner, false, state);
  }
  const vanished = provenanceView(payload({
    version: {
      dataset_version: 'ds1',
      rediscovery: 'vanished',
      from_version: 'ds20990101.0',
      to_version: 'ds20261017.0',
    },
  })).version;
  assert.equal(vanished.banner, true);
  assert.equal(vanished.warn, true);
  assert.equal(vanished.detail, 'ds20990101.0 → ds20261017.0');
});

test('the strip renders no percentage and no completeness fraction', () => {
  const views = [
    provenanceView(payload()),
    provenanceView(payload({
      source: 'rsi_applied',
      version: { dataset_version: 'ds1', rediscovery: 'vanished' },
    })),
    provenanceView(null),
  ];
  for (const view of views) {
    for (const text of renderedText(view)) {
      assert.ok(!text.includes('%'), `no percentage: ${text}`);
      assert.ok(!/\d+\s*\/\s*\d+/.test(text), `no completeness count: ${text}`);
    }
  }
});

test('no ref is a filesystem path', () => {
  const view = provenanceView(payload());
  for (const ref of [...view.sourceRef, ...view.hops.map((entry) => entry.ref ?? '')]) {
    assert.ok(!ref.includes('/'), `no path separator: ${ref}`);
    assert.ok(!ref.includes('~'), `no home prefix: ${ref}`);
    assert.ok(!ref.includes('.duckdb'), `no database file: ${ref}`);
    assert.ok(!ref.includes('.parquet'), `no parquet file: ${ref}`);
  }
});

test('every recorded ref is the id the payload carried', () => {
  const source = payload();
  const view = provenanceView(source);
  const carried = new Map((source.hops as Array<{ hop: string; ref: string | null }>)
    .map((entry) => [entry.hop, entry.ref]));
  for (const entry of view.hops) {
    if (entry.status !== 'recorded') {
      assert.equal(entry.ref, null);
      continue;
    }
    assert.equal(entry.ref, carried.get(entry.hop));
  }
  // The badge words are the fixed vocabulary, not anything from the payload.
  assert.deepEqual(SOURCE_TEXT.selected_by_search, { label: '搜索选中', token: 'selected by search' });
  assert.deepEqual(HOP_STATUS_TEXT, { recorded: '已记录', not_recorded: '未记录', not_applicable: '不适用' });
  assert.deepEqual(REDISCOVERY_TEXT.not_run.shape, 'hollow');
});
