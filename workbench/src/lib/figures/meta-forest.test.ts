import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMetaForestLayout,
  formatHeterogeneitySummary,
} from './meta-forest.ts';
import type { MetaForestPayload } from './analysis-chart.ts';

const stratifiedMeta: MetaForestPayload = {
  kind: 'meta_forest',
  mode: 'two_arm_rate',
  effectMeasure: 'OR',
  nullValue: 1,
  logScale: true,
  rows: [
    { label: 'Chen 2022', effect: 0.72, ciLow: 0.51, ciHigh: 1.02, weight: 32.5, events: 24, n: 100, eventsControl: 32, nControl: 100, subgroup: 'Asia' },
    { label: 'Li 2023', effect: 0.64, ciLow: 0.44, ciHigh: 0.93, weight: 28.0, events: 18, n: 90, eventsControl: 27, nControl: 90, subgroup: 'Asia' },
    { label: 'Smith 2024', effect: 0.88, ciLow: 0.62, ciHigh: 1.24, weight: 39.5, events: 31, n: 120, eventsControl: 35, nControl: 120, subgroup: 'Europe' },
  ],
  subgroups: [
    { subgroup: 'Asia', label: 'Asia 亚组合并', effect: 0.68, ciLow: 0.53, ciHigh: 0.88, model: 'random', i2: 0, qStat: 0.24, qP: 0.62, tau2: 0 },
    { subgroup: 'Europe', label: 'Europe 亚组合并', effect: 0.88, ciLow: 0.62, ciHigh: 1.24, model: 'random', i2: 0, qStat: 0, qP: 1, tau2: 0 },
  ],
  pooled: {
    label: '总体合并效应 (Random)',
    effect: 0.75,
    ciLow: 0.61,
    ciHigh: 0.92,
    model: 'random',
    i2: 18.4,
    qStat: 2.45,
    qP: 0.294,
    tau2: 0.012,
    zStat: -2.74,
    pValue: 0.006,
  },
};

test('buildMetaForestLayout produces ordered subgroup headers, study rows, subgroup diamonds, and overall pooled diamond', () => {
  const layout = buildMetaForestLayout(stratifiedMeta, { width: 720, compact: false });
  assert.ok(layout.height > 120);
  const kinds = layout.entries.map(item => item.kind);
  assert.deepEqual(kinds, [
    'subgroup-header',
    'study',
    'study',
    'subgroup-pooled',
    'subgroup-header',
    'study',
    'subgroup-pooled',
    'overall-pooled',
  ]);
  const nullX = layout.xOf(1);
  assert.ok(nullX > layout.plotLeft && nullX < layout.plotRight);
  // Log scale keeps 0.5 and 2.0 equidistant from null=1.
  const dLow = Math.abs(nullX - layout.xOf(0.5));
  const dHigh = Math.abs(layout.xOf(2.0) - nullX);
  assert.ok(Math.abs(dLow - dHigh) < 1e-6);
});

test('formatHeterogeneitySummary reports model, I², Q, p, and tau²', () => {
  const text = formatHeterogeneitySummary(stratifiedMeta.pooled);
  assert.match(text, /随机效应/);
  assert.match(text, /I² = 18\.4%/);
  assert.match(text, /Q = 2\.45/);
  assert.match(text, /τ² = 0\.012/);
});
