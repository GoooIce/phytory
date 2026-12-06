import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampCandidateWeight,
  filterVariableDictionaryEntries,
  parseKpiStripPayload,
  parseRankedCandidatesPayload,
  parseVariableDictionaryPayload,
  rankDeterministicCandidates,
} from './stage-blocks-model.ts';

test('parseKpiStripPayload normalizes canonical KPI items and fails closed on unsafe, malformed, or non-canonical payloads', () => {
  const valid = parseKpiStripPayload({
    subtitle: '队列口径说明',
    items: [
      { id: 'n-total', label: '纳入样本数', value: 12480, unit: '例', delta: '+4.2%', trend: 'up', tone: 'ok' },
      { id: 'missing-rate', label: '核心变量完整率', value: '96.4%', tone: 'ok', entityKey: 'metric', entityValue: 'completeness' },
      { id: 'flagged', label: '异常复核项', value: 18, delta: 3, deltaLabel: '较基线', tone: 'warn', note: '已排除 -4 / 99 缺失码' },
    ],
    excludesSemanticMissing: true,
  });
  assert.equal(valid.ok, true, valid.ok ? '' : valid.reason);
  if (valid.ok) {
    assert.equal(valid.items.length, 3);
    assert.equal(valid.items[0]?.valueText, '12,480');
    assert.equal(valid.items[0]?.unit, '例');
    assert.equal(valid.items[0]?.status, 'ok');
    assert.equal(valid.items[0]?.trend, 'up');
    assert.equal(valid.items[1]?.entityKey, 'metric');
    assert.equal(valid.items[1]?.entityValue, 'completeness');
    assert.equal(valid.items[2]?.delta, '+3 较基线');
    assert.equal(valid.items[2]?.trend, 'up');
    assert.equal(valid.note, '队列口径说明');
    assert.equal(valid.excludeSemanticMissing, true);
  }

  // Malformed payload (no items) fails closed
  assert.equal(parseKpiStripPayload({ items: [] }).ok, false);

  // Non-canonical dialect fields fail closed
  assert.equal(
    parseKpiStripPayload({
      items: [{ label: 'A', value: 1 }],
      excludeSemanticMissing: true,
    }).ok,
    false,
  );
  assert.equal(
    parseKpiStripPayload({
      items: [{ label: 'A', value: 1, status: 'ok' }],
    }).ok,
    false,
  );

  // Unsafe XSS payload fails closed
  const unsafe = parseKpiStripPayload({
    items: [{ label: '<script>alert(1)</script>', value: 10 }],
  });
  assert.equal(unsafe.ok, false);
});

test('rankDeterministicCandidates applies threshold and linear weighted re-ranking strictly client-side with safe clamping', () => {
  const parsed = parseRankedCandidatesPayload({
    entityKey: 'candidate_id',
    threshold: { label: '综合分阈值', min: 0, max: 1, step: 0.05, defaultValue: 0.3 },
    maxDisplay: 15,
    metrics: [
      { key: 'effect', label: '效应强度', defaultWeight: 0.7, min: 0, max: 1, higherIsBetter: true },
      { key: 'stability', label: '复现稳定性', defaultWeight: 0.3, min: 0, max: 1, higherIsBetter: true },
    ],
    items: [
      { id: 'C-01', label: '候选条目 Alpha', scores: { effect: 0.9, stability: 0.4 }, tags: ['Tier-1'] },
      { id: 'C-02', label: '候选条目 Beta', scores: { effect: 0.5, stability: 0.95 }, tags: ['Tier-1'] },
      { id: 'C-03', label: '候选条目 Gamma', scores: { effect: 0.2, stability: 0.25 }, tags: ['Low'] },
    ],
  });
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.reason);
  if (!parsed.ok) return;
  assert.equal(parsed.model.maxDisplay, 15);

  // Default weights (0.7 effect, 0.3 stability): C-01 = 0.75, C-02 = 0.635, C-03 = 0.215 (filtered by threshold 0.3)
  const defaultRank = rankDeterministicCandidates(parsed.model, {
    threshold: 0.3,
    weights: { effect: 0.7, stability: 0.3 },
  });
  assert.deepEqual(defaultRank.ranked.map((r) => r.id), ['C-01', 'C-02']);
  assert.equal(defaultRank.filteredOutCount, 1);
  assert.notEqual(defaultRank.ranked[0]!.computedScore, null);
  assert.ok(Math.abs(defaultRank.ranked[0]!.computedScore! - 0.75) < 1e-6);

  // Flipping weights toward stability makes C-02 overtake C-01 deterministically
  const stabilityHeavy = rankDeterministicCandidates(parsed.model, {
    threshold: 0.3,
    weights: { effect: 0.1, stability: 0.9 },
  });
  assert.deepEqual(stabilityHeavy.ranked.map((r) => r.id), ['C-02', 'C-01']);

  // Illegal/out-of-bounds/NaN weights clamp safely without throwing or NaN scores
  assert.equal(clampCandidateWeight(Number.NaN, 0, 1, 0.5), 0.5);
  assert.equal(clampCandidateWeight(-5, 0, 1, 0.5), 0);
  assert.equal(clampCandidateWeight(999, 0, 1, 0.5), 1);

  const clampedRank = rankDeterministicCandidates(parsed.model, {
    threshold: Number.NaN,
    weights: { effect: Number.POSITIVE_INFINITY, stability: -10 },
  });
  assert.equal(clampedRank.ranked.every((r) => r.computedScore !== null && Number.isFinite(r.computedScore)), true);
  assert.equal(clampedRank.ranked[0]?.id, 'C-01');

  // Percentage-scale weights with asc direction & badge/metadata pass through canonical parser
  const pctParsed = parseRankedCandidatesPayload({
    entityKey: 'record_id',
    minThreshold: 0.1,
    maxThreshold: 1,
    metrics: [
      { key: 'risk', label: '风险分', weight: 70, direction: 'asc', min: 0, max: 1 },
      { key: 'support', label: '支持度', weight: 30, direction: 'desc', min: 0, max: 1 },
    ],
    items: [
      { id: 'R1', label: '条目 R1', scores: { risk: 0.1, support: 0.9 }, badge: '优先', metadata: { cohort: 'C1' } },
      { id: 'R2', label: '条目 R2', scores: { risk: 0.8, support: 0.9 }, badge: '次选' },
    ],
    deterministic: true,
  });
  assert.equal(pctParsed.ok, true);
  if (pctParsed.ok) {
    const computed = rankDeterministicCandidates(pctParsed.model);
    assert.equal(computed.ranked[0]?.id, 'R1');
    assert.deepEqual(computed.ranked[0]?.tags, ['优先']);
    assert.equal(computed.ranked[0]?.note, 'cohort=C1');
  }

  // Malformed and non-canonical payloads fail closed
  assert.equal(parseRankedCandidatesPayload({ items: 'bad' }).ok, false);
  assert.equal(parseRankedCandidatesPayload({ items: [] }).ok, false);
  assert.equal(
    parseRankedCandidatesPayload({ items: [{ id: 'x', label: 'X', metrics: { a: 0.8 } }] }).ok,
    false,
  );
  assert.equal(
    parseRankedCandidatesPayload({ items: [{ id: 'x', label: '<img onerror=alert(1)>', score: 0.8 }] }).ok,
    false,
  );
});

test('variable dictionary parser and filter match name, zh/en labels, group, valueLabels, and missing codes while falling back cleanly to workspace dictionary', () => {
  const parsed = parseVariableDictionaryPayload({
    id: 'cohort-dict',
    title: '队列变量字典',
    totalCount: 50,
    defaultMissingCodes: [
      { code: -4, label: '不适用' },
      { code: 99, label: '未知' },
    ],
    variables: [
      {
        name: 'VISIT_AGE',
        label: '访视年龄',
        labelEn: 'Age at Visit',
        group: '人口学',
        dataType: 'integer',
        unit: '岁',
        completeness: 0.985,
      },
      {
        name: 'STATUS_CODE',
        label: '状态编码',
        labelEn: 'Status Code',
        group: '随访评估',
        dataType: 'categorical',
        valueLabels: { '0': '基线稳定', '1': '轻度变化', '2': '显著进展' },
        missingCodes: [{ code: 88, label: '未评估' }],
        useDefaultMissingCodes: true,
      },
      {
        name: 'RECORD_ID',
        label: '记录编号',
        group: '标识',
        dataType: 'id',
        useDefaultMissingCodes: false,
      },
    ],
  });
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.reason);
  if (!parsed.ok) return;

  assert.equal(parsed.model.totalVariables, 50);
  assert.equal(parsed.model.entries.length, 3);
  assert.equal(parsed.model.entries[0]?.completeness, 0.985);
  // STATUS_CODE inherits default missing codes (-4, 99) + own (88)
  const statusEntry = parsed.model.entries.find((e) => e.name === 'STATUS_CODE');
  assert.deepEqual(statusEntry?.resolvedMissingCodes.map((c) => c.code), [88, -4, 99]);
  // RECORD_ID opts out of default missing codes
  const idEntry = parsed.model.entries.find((e) => e.name === 'RECORD_ID');
  assert.deepEqual(idEntry?.resolvedMissingCodes, []);

  // Search by English label
  assert.deepEqual(
    filterVariableDictionaryEntries(parsed.model.entries, { query: 'age at visit', group: '' }).map((e) => e.name),
    ['VISIT_AGE'],
  );
  // Search by encoded value label meaning
  assert.deepEqual(
    filterVariableDictionaryEntries(parsed.model.entries, { query: '显著进展', group: '' }).map((e) => e.name),
    ['STATUS_CODE'],
  );
  // Search by resolved missing code & label
  assert.deepEqual(
    filterVariableDictionaryEntries(parsed.model.entries, { query: '未评估', group: '' }).map((e) => e.name),
    ['STATUS_CODE'],
  );
  assert.deepEqual(
    filterVariableDictionaryEntries(parsed.model.entries, { query: '-4', group: '' }).map((e) => e.name),
    ['VISIT_AGE', 'STATUS_CODE'],
  );
  // Filter by group
  assert.deepEqual(
    filterVariableDictionaryEntries(parsed.model.entries, { query: '', group: '随访评估' }).map((e) => e.name),
    ['STATUS_CODE'],
  );

  // useWorkspaceDictionary delegates cleanly to fallback workspace slice
  const fallback = parseVariableDictionaryPayload(
    { useWorkspaceDictionary: true },
    {
      id: 'ws-dict',
      title: '工作区字典',
      totalVariables: 1,
      matchedVariables: 1,
      returnedVariables: 1,
      offset: 0,
      limit: 200,
      truncated: false,
      hasMore: false,
      defaultMissingCodes: [{ code: -4, label: '不适用' }],
      groups: ['人口学'],
      variables: [{ name: 'AGE', label: '年龄', group: '人口学', dataType: 'integer' }],
    },
  );
  assert.equal(fallback.ok, true);
  if (fallback.ok) {
    assert.equal(fallback.model.id, 'ws-dict');
    assert.equal(fallback.model.entries[0]?.name, 'AGE');
  }

  // Unsafe payload fails closed without silently falling back
  assert.equal(
    parseVariableDictionaryPayload({
      variables: [{ name: 'BAD', label: '<script>x</script>' }],
    }).ok,
    false,
  );
});

test('rankDeterministicCandidates never imputes 0 for missing metrics and sorts missing-score candidates last (Finding 1)', () => {
  const parsed = parseRankedCandidatesPayload({
    entityKey: 'candidate_id',
    threshold: { min: 0, max: 1, defaultValue: 0 },
    metrics: [
      { key: 'effect', label: '效应强度', weight: 0.7, min: 0, max: 1, higherIsBetter: true },
      { key: 'stability', label: '复现稳定性', weight: 0.3, min: 0, max: 1, higherIsBetter: true },
    ],
    items: [
      { id: 'C-partial', label: '部分观测', scores: { effect: 0.8 } },
      { id: 'C-full-low', label: '全量较低', scores: { effect: 0.6, stability: 0.6 } },
      { id: 'C-missing', label: '全缺失', scores: {} },
    ],
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  // Weighted average divides by observed weight (0.7), NOT full weight (1.0): 0.8 instead of 0.56
  const weighted = rankDeterministicCandidates(parsed.model, {
    threshold: 0,
    weights: { effect: 0.7, stability: 0.3 },
  });
  assert.deepEqual(weighted.ranked.map((r) => r.id), ['C-partial', 'C-full-low', 'C-missing']);
  assert.equal(weighted.ranked[0]?.computedScore, 0.8);
  assert.equal(weighted.ranked[0]?.hasObservedMetrics, true);
  assert.equal(weighted.ranked[1]?.computedScore, 0.6);
  assert.equal(weighted.ranked[1]?.hasObservedMetrics, true);
  assert.equal(weighted.ranked[2]?.computedScore, null);
  assert.equal(weighted.ranked[2]?.hasObservedMetrics, false);

  // Equal-weight fallback (all weights dragged to 0) divides by observedCount (1), NOT metrics.length (2)
  const equalWeight = rankDeterministicCandidates(parsed.model, {
    threshold: 0,
    weights: { effect: 0, stability: 0 },
  });
  assert.deepEqual(equalWeight.ranked.map((r) => r.id), ['C-partial', 'C-full-low', 'C-missing']);
  assert.equal(equalWeight.ranked[0]?.computedScore, 0.8);
  assert.equal(equalWeight.ranked[2]?.computedScore, null);
  assert.equal(equalWeight.ranked[2]?.hasObservedMetrics, false);

  // When only a missing criterion has positive weight, C-partial also has 0 observed weighted metrics -> null score
  const onlyMissingWeighted = rankDeterministicCandidates(parsed.model, {
    threshold: 0,
    weights: { effect: 0, stability: 1 },
  });
  assert.deepEqual(onlyMissingWeighted.ranked.map((r) => r.id), ['C-full-low', 'C-missing', 'C-partial']);
  assert.equal(onlyMissingWeighted.ranked[0]?.computedScore, 0.6);
  assert.equal(onlyMissingWeighted.ranked[1]?.computedScore, null);
  assert.equal(onlyMissingWeighted.ranked[1]?.hasObservedMetrics, false);
  assert.equal(onlyMissingWeighted.ranked[2]?.computedScore, null);
  assert.equal(onlyMissingWeighted.ranked[2]?.hasObservedMetrics, false);

  // With positive threshold (> 0) and no thresholdMetric, missing-score candidates do not pass
  const cut = rankDeterministicCandidates(parsed.model, {
    threshold: 0.5,
    weights: { effect: 0.7, stability: 0.3 },
  });
  assert.deepEqual(cut.ranked.map((r) => r.id), ['C-partial', 'C-full-low']);
  assert.equal(cut.filteredOutCount, 1);
});

test('rankDeterministicCandidates compares raw thresholdMetric scale respecting asc/desc direction and missing failure (Finding 2)', () => {
  // Case A: descending raw scale > 1 (e.g. sample_size in 0..1000)
  const descParsed = parseRankedCandidatesPayload({
    entityKey: 'cohort_id',
    thresholdMetric: 'sample_size',
    minThreshold: 100,
    maxThreshold: 1000,
    metrics: [
      { key: 'sample_size', label: '样本量', weight: 40, direction: 'desc', min: 100, max: 1000 },
      { key: 'effect', label: '效应量', weight: 60, direction: 'desc', min: 0, max: 1 },
    ],
    items: [
      { id: 'S-high', label: '大样本高效应', scores: { sample_size: 800, effect: 0.8 } },
      { id: 'S-small', label: '小样本高效应', scores: { sample_size: 200, effect: 0.95 } },
      { id: 'S-missing-tm', label: '缺失阈值指标', scores: { effect: 0.99 } },
    ],
  });
  assert.equal(descParsed.ok, true);
  if (!descParsed.ok) return;
  assert.equal(descParsed.model.thresholdMetric, 'sample_size');
  assert.equal(descParsed.model.thresholdDirection, 'desc');

  // Threshold 500 must filter on raw sample_size >= 500 (NOT normalized 0..1 computedScore >= 500!)
  const descRes = rankDeterministicCandidates(descParsed.model, { threshold: 500 });
  assert.deepEqual(descRes.ranked.map((r) => r.id), ['S-high']);
  assert.equal(descRes.filteredOutCount, 2);
  // normalizedRatio stays on the 0..1 score scale rather than being squashed by thresholdMax=1000
  assert.ok(descRes.ranked[0]!.normalizedRatio > 0.7);

  // Case B: ascending raw scale (e.g. p_value in 0..0.1, lower is better -> keep <= threshold)
  const ascParsed = parseRankedCandidatesPayload({
    entityKey: 'gene_id',
    thresholdMetric: 'p_value',
    minThreshold: 0,
    maxThreshold: 0.1,
    metrics: [
      { key: 'p_value', label: 'P 值', weight: 50, direction: 'asc', min: 0, max: 0.1 },
      { key: 'log2fc', label: 'Log2FC', weight: 50, direction: 'desc', min: 0, max: 5 },
    ],
    items: [
      { id: 'G-sig', label: '显著基因', scores: { p_value: 0.01, log2fc: 3.0 } },
      { id: 'G-edge', label: '边界基因', scores: { p_value: 0.05, log2fc: 4.5 } },
      { id: 'G-ns', label: '不显著基因', scores: { p_value: 0.08, log2fc: 5.0 } },
      { id: 'G-no-p', label: '缺失 P 值', scores: { log2fc: 5.0 } },
    ],
  });
  assert.equal(ascParsed.ok, true);
  if (!ascParsed.ok) return;
  assert.equal(ascParsed.model.thresholdMetric, 'p_value');
  assert.equal(ascParsed.model.thresholdDirection, 'asc');
  // Default threshold for asc defaults to maxThreshold (0.1), keeping all non-missing <= 0.1
  assert.equal(ascParsed.model.defaultThreshold, 0.1);

  const ascRes = rankDeterministicCandidates(ascParsed.model, { threshold: 0.05 });
  assert.deepEqual(ascRes.ranked.map((r) => r.id), ['G-sig', 'G-edge']);
  assert.equal(ascRes.filteredOutCount, 2);

  // Passing thresholdMetric with 0 observed weighted metrics stays with null score sorted last
  const ascUnweighted = rankDeterministicCandidates(ascParsed.model, {
    threshold: 0.05,
    weights: { p_value: 0, log2fc: 1 },
  });
  assert.deepEqual(ascUnweighted.ranked.map((r) => r.id), ['G-edge', 'G-sig']);
});
