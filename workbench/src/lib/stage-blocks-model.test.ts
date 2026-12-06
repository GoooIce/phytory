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

test('parseKpiStripPayload normalizes valid KPI items and fails closed on unsafe or malformed payloads', () => {
  const valid = parseKpiStripPayload({
    items: [
      { id: 'n-total', label: '纳入样本数', value: 12480, unit: '例', delta: '+4.2%', trend: 'up', status: 'ok' },
      { id: 'missing-rate', label: '核心变量完整率', value: '96.4%', status: 'ok', entityKey: 'metric', entityValue: 'completeness' },
      { id: 'flagged', label: '异常复核项', value: 18, status: 'warn', note: '已排除 -4 / 99 缺失码' },
    ],
    excludeSemanticMissing: true,
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.items.length, 3);
    assert.equal(valid.items[0]?.valueText, '12,480');
    assert.equal(valid.items[0]?.unit, '例');
    assert.equal(valid.items[1]?.entityKey, 'metric');
    assert.equal(valid.excludeSemanticMissing, true);
  }

  // Malformed payload (no items) fails closed
  const malformed = parseKpiStripPayload({ items: [] });
  assert.equal(malformed.ok, false);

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
    metrics: [
      { key: 'effect', label: '效应强度', weight: 0.7, min: 0, max: 1, higherIsBetter: true },
      { key: 'stability', label: '复现稳定性', weight: 0.3, min: 0, max: 1, higherIsBetter: true },
    ],
    items: [
      { id: 'C-01', label: '候选条目 Alpha', metrics: { effect: 0.9, stability: 0.4 }, tags: ['Tier-1'] },
      { id: 'C-02', label: '候选条目 Beta', metrics: { effect: 0.5, stability: 0.95 }, tags: ['Tier-1'] },
      { id: 'C-03', label: '候选条目 Gamma', metrics: { effect: 0.2, stability: 0.25 }, tags: ['Low'] },
    ],
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  // Default weights (0.7 effect, 0.3 stability): C-01 = 0.75, C-02 = 0.635, C-03 = 0.215 (filtered by threshold 0.3)
  const defaultRank = rankDeterministicCandidates(parsed.model, {
    threshold: 0.3,
    weights: { effect: 0.7, stability: 0.3 },
  });
  assert.deepEqual(defaultRank.ranked.map((r) => r.id), ['C-01', 'C-02']);
  assert.equal(defaultRank.filteredOutCount, 1);
  assert.ok(Math.abs(defaultRank.ranked[0]!.computedScore - 0.75) < 1e-6);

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
  assert.equal(clampedRank.ranked.every((r) => Number.isFinite(r.computedScore)), true);
  assert.equal(clampedRank.ranked[0]?.id, 'C-01');

  // Malformed payload fails closed
  assert.equal(parseRankedCandidatesPayload({ items: 'bad' }).ok, false);
  assert.equal(
    parseRankedCandidatesPayload({ items: [{ id: 'x', label: '<img onerror=alert(1)>', score: 0.8 }] }).ok,
    false,
  );
});

test('variable dictionary parser and filter match name, zh/en labels, group, and valueLabels while resolving missing codes', () => {
  const parsed = parseVariableDictionaryPayload({
    id: 'cohort-dict',
    title: '队列变量字典',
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
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.model.entries.length, 3);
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
  // Filter by group
  assert.deepEqual(
    filterVariableDictionaryEntries(parsed.model.entries, { query: '', group: '随访评估' }).map((e) => e.name),
    ['STATUS_CODE'],
  );

  // Unsafe payload fails closed
  assert.equal(
    parseVariableDictionaryPayload({
      variables: [{ name: 'BAD', label: '<script>x</script>' }],
    }).ok,
    false,
  );
});

test('block parsers accept exact #170 protocol payload shapes (excludesSemanticMissing, tone, scores, direction, totalCount)', () => {
  const kpi = parseKpiStripPayload({
    subtitle: '队列口径说明',
    excludesSemanticMissing: true,
    items: [
      { id: 'k1', label: '纳入样本', value: 4200, unit: '例', delta: 120, deltaLabel: '较基线', tone: 'ok' },
    ],
  });
  assert.equal(kpi.ok, true);
  if (kpi.ok) {
    assert.equal(kpi.excludeSemanticMissing, true);
    assert.equal(kpi.note, '队列口径说明');
    assert.equal(kpi.items[0]?.status, 'ok');
    assert.equal(kpi.items[0]?.delta, '+120 较基线');
  }

  const ranked = parseRankedCandidatesPayload({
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
  assert.equal(ranked.ok, true);
  if (ranked.ok) {
    const computed = rankDeterministicCandidates(ranked.model);
    assert.equal(computed.ranked[0]?.id, 'R1');
    assert.deepEqual(computed.ranked[0]?.tags, ['优先']);
  }

  const dict = parseVariableDictionaryPayload({
    id: 'dict-proto',
    title: '协议标准字典',
    totalCount: 50,
    defaultMissingCodes: [{ code: -4, label: '不适用' }],
    variables: [{ name: 'V1', label: '指标一' }],
  });
  assert.equal(dict.ok, true);
  if (dict.ok) {
    assert.equal(dict.model.totalVariables, 50);
  }
});
