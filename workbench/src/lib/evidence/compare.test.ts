import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpusGraph } from '../corpus.ts';
import { evidenceFindingGroups, type EvidenceFindingGroup } from './index.ts';
import {
  MAX_COMPARE,
  compareBanners,
  compareGate,
  compareTray,
  toggleCompareSelection,
  type CompareGate,
} from './compare.ts';

const graph = corpusGraph('evidence-kinds');
const groups: EvidenceFindingGroup[] = evidenceFindingGroups(
  graph.nodes
    .filter((node) => node.data.record)
    .map((node) => ({
      record: node.data.record!,
      meta: { nodeId: node.id, projectId: 'p1', projectName: 'P1', at: node.data.createdAt ?? null },
    })),
);

function groupOf(recordId: string): EvidenceFindingGroup {
  const group = groups.find((candidate) => candidate.row.recordId === recordId);
  assert.ok(group, `${recordId} exists`);
  return group;
}

test('at most two findings can be selected; the third is rejected', () => {
  const first = toggleCompareSelection([], 'a');
  assert.equal(first.rejected, false);
  assert.deepEqual(first.selected, ['a']);

  const second = toggleCompareSelection(first.selected, 'b');
  assert.equal(second.rejected, false);
  assert.deepEqual(second.selected, ['a', 'b']);

  const third = toggleCompareSelection(second.selected, 'c');
  assert.equal(third.rejected, true);
  assert.deepEqual(third.selected, ['a', 'b']);
  assert.equal(MAX_COMPARE, 2);

  const removed = toggleCompareSelection(second.selected, 'a');
  assert.equal(removed.rejected, false);
  assert.deepEqual(removed.selected, ['b']);
});

test('the tray keeps selections hidden by the current filter', () => {
  const tray = compareTray(groups, ['a', 'missing'], new Set(['b']));
  assert.deepEqual(tray.map((item) => item.key), ['a', 'missing']);
  assert.equal(tray[0].hidden, true, 'a is filtered out');
  assert.equal(tray[1].group, null, 'a selection whose group vanished stays visible');
});

test('compare banners name every axis that is not shared', () => {
  const bundle = groupOf('rec-w2-bundle');
  const relations = groupOf('rec-w2-relations');
  const modulePair = groupOf('rec-w2-module-pair');
  const tool = groupOf('rec-w2-tool');

  assert.deepEqual(compareBanners([relations, relations]), []);
  const kindBanner = compareBanners([relations, modulePair]);
  assert.ok(kindBanner.some((text) => text.includes('kind')));
  assert.ok(kindBanner.every((text) => text.includes('不计算差值')), 'the banner never computes a delta');

  const datasetBanner = compareBanners([
    bundle,
    { ...tool, row: { ...tool.row, datasetVersion: 'ds20261018.0' } },
  ]);
  assert.ok(datasetBanner.some((text) => text.includes('dataset')));

  const conditionBanner = compareBanners([
    relations,
    { ...tool, row: { ...tool.row, condition: 'nn' } },
  ]);
  assert.ok(conditionBanner.some((text) => text.includes('condition')));

  const both = compareBanners([{ ...relations, row: { ...relations.row, condition: 'nn' } }, { ...modulePair, row: { ...modulePair.row, datasetVersion: 'other' } }]);
  assert.ok(both.some((text) => text.includes('kind')));
  assert.ok(both.some((text) => text.includes('dataset')));
  assert.ok(both.some((text) => text.includes('condition')));
});

/** Only the fields the gate reads; the real group carries much more. */
function gateGroup(overrides: {
  key?: string;
  kind?: string;
  condition?: string | null;
  dataset?: string | null;
  revision?: number | null;
  scan?: string | null;
  citable?: boolean;
} = {}): any {
  return {
    key: overrides.key ?? 'g1',
    row: {
      kind: overrides.kind ?? 'evidence_bundle',
      condition: overrides.condition ?? 'ln',
      datasetVersion: overrides.dataset ?? 'ds20261017.0',
      hypothesis: overrides.revision === null || overrides.revision === undefined
        ? null
        : { revision: overrides.revision },
      scanCoverage: overrides.scan ?? null,
      citable: overrides.citable ?? true,
    },
  };
}

const BANNED = ['条件特异性', '无关联', 'no association'];

function assertNoBannedWording(gate: CompareGate, banners: string[]): void {
  const generated = [...banners, ...gate.reasons].join(' ');
  for (const phrase of BANNED) {
    assert.equal(generated.includes(phrase), false, `generated text must not contain ${phrase}`);
  }
}

test('both sides cover the scan, so a cross-condition read may be cited', () => {
  const gate = compareGate([
    gateGroup({ key: 'a', condition: 'ln', scan: 'scan_summary' }),
    gateGroup({ key: 'b', condition: 'nn', scan: 'scan_summary' }),
  ]);
  assert.deepEqual(gate.axes, ['condition']);
  assert.equal(gate.blocked, null);
  assert.equal(gate.citable, true);
  assert.deepEqual(gate.reasons, []);
});

test('a side with no scan declaration makes the block uncitable', () => {
  const gate = compareGate([
    gateGroup({ key: 'ln', condition: 'ln', scan: 'scan_summary' }),
    gateGroup({ key: 'nn', condition: 'nn', scan: null }),
  ]);
  assert.equal(gate.citable, false);
  assert.deepEqual(gate.reasons, ['nn:scan_not_recorded']);
});

test('the same condition does not require a scan', () => {
  const gate = compareGate([
    gateGroup({ key: 'a', condition: 'ln', scan: null }),
    gateGroup({ key: 'b', condition: 'ln', scan: null }),
  ]);
  assert.equal(gate.citable, true);
  assert.deepEqual(gate.reasons, []);
});

test('an uncitable row blocks the block even when the scan is covered', () => {
  const gate = compareGate([
    gateGroup({ key: 'a', scan: 'scan_summary' }),
    gateGroup({ key: 'b', condition: 'nn', scan: 'scan_summary', citable: false }),
  ]);
  assert.equal(gate.citable, false);
  assert.deepEqual(gate.reasons, ['b:not_citable']);
});

test('a dataset-version mismatch is refused outright', () => {
  const gate = compareGate([
    gateGroup({ key: 'old', dataset: 'ds20261010.0' }),
    gateGroup({ key: 'new', dataset: 'ds20261017.0' }),
  ]);
  assert.equal(gate.blocked, 'dataset');
  assert.equal(gate.citable, false);
});

test('a revision-only difference is readable and citable', () => {
  const gate = compareGate([
    gateGroup({ key: 'r2', revision: 2, scan: 'scan_summary' }),
    gateGroup({ key: 'r3', revision: 3, scan: 'scan_summary' }),
  ]);
  assert.deepEqual(gate.axes, ['revision']);
  assert.equal(gate.citable, true);
});

test('fewer than two sides is never citable', () => {
  const gate = compareGate([gateGroup({ key: 'only' })]);
  assert.equal(gate.citable, false);
  assert.deepEqual(gate.reasons, ['fewer_than_two_sides']);
});

test('the generated comparison text never claims a condition-specific finding', () => {
  const pair = [
    gateGroup({ key: 'ln', condition: 'ln', scan: 'scan_summary' }),
    gateGroup({ key: 'nn', condition: 'nn', scan: null }),
  ];
  const gate = compareGate(pair);
  assertNoBannedWording(gate, compareBanners(pair));
});
