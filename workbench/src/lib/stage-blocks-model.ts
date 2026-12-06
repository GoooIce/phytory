/**
 * Pure, deterministic, fail-closed data models for ADR-0020 controlled
 * `<CopilotSurface>` universal blocks (`kpi_strip`, `ranked_candidates`,
 * `variable_dictionary`).
 *
 * Guarantees:
 * - Strictly client-side deterministic ranking/filtering over precomputed
 *   numeric metrics (zero network, ML, or LLM calls).
 * - Out-of-range / NaN / Infinity slider & weight values clamp safely.
 * - Rejects unsafe HTML/script payloads fail-closed.
 */
import {
  containsUnsafeHtmlOrScript,
  type SemanticMissingCodeDef,
  type VariableDictionaryEntry,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { VariableDictionarySlice } from './workspace-reports-client.ts';

export type KpiTone = 'ok' | 'warn' | 'danger' | 'neutral';
export type KpiTrend = 'up' | 'down' | 'flat' | 'neutral';

export interface NormalizedKpiItem {
  id: string;
  label: string;
  valueText: string;
  rawValue: string | number;
  unit?: string;
  delta?: string;
  trend?: KpiTrend;
  status: KpiTone;
  note?: string;
  entityKey?: string;
  entityValue?: string;
}

export interface NormalizedKpiStripModel {
  items: NormalizedKpiItem[];
  note?: string;
  excludeSemanticMissing?: boolean;
}

export interface RankedMetricCriterion {
  key: string;
  label: string;
  defaultWeight: number;
  min: number;
  max: number;
  higherIsBetter: boolean;
}

export interface NormalizedCandidateItem {
  id: string;
  label: string;
  subtitle?: string;
  entityKey?: string;
  entityValue: string;
  baseScore?: number;
  metrics: Record<string, number>;
  tags: string[];
  note?: string;
}

export interface NormalizedRankedCandidatesModel {
  entityKey: string;
  thresholdMetric?: string;
  thresholdDirection: 'asc' | 'desc';
  thresholdLabel: string;
  thresholdMin: number;
  thresholdMax: number;
  thresholdStep: number;
  defaultThreshold: number;
  maxDisplay: number;
  metrics: RankedMetricCriterion[];
  items: NormalizedCandidateItem[];
}

export interface RankedCandidateResultItem extends NormalizedCandidateItem {
  rank: number;
  computedScore: number | null;
  hasObservedMetrics: boolean;
  normalizedRatio: number;
}

export interface RankedCandidatesComputation {
  ranked: RankedCandidateResultItem[];
  totalItems: number;
  filteredOutCount: number;
  appliedThreshold: number;
  appliedWeights: Record<string, number>;
}

export interface NormalizedVariableEntry extends VariableDictionaryEntry {
  completeness?: number;
  resolvedMissingCodes: SemanticMissingCodeDef[];
}

export interface NormalizedVariableDictionaryModel {
  id: string;
  title: string;
  description?: string;
  totalVariables: number;
  matchedVariables: number;
  hasMore: boolean;
  offset: number;
  limit: number;
  defaultMissingCodes: SemanticMissingCodeDef[];
  groups: string[];
  entries: NormalizedVariableEntry[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cleanText(value: unknown, maxLen = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function formatKpiNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Number.isInteger(value)) return value.toLocaleString('en-US');
  if (Math.abs(value) >= 100) return value.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (Math.abs(value) >= 1) return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

export function clampCandidateWeight(
  raw: unknown,
  min = 0,
  max = 1,
  fallback = 0,
): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max >= safeMin ? max : safeMin + 1;
  const safeFallback = Number.isFinite(fallback)
    ? Math.min(safeMax, Math.max(safeMin, fallback))
    : safeMin;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return safeFallback;
  }
  return Math.min(safeMax, Math.max(safeMin, raw));
}

export function parseKpiStripPayload(
  payload: unknown,
): { ok: true; items: NormalizedKpiItem[]; note?: string; excludeSemanticMissing?: boolean } | { ok: false; reason: string } {
  const isArr = Array.isArray(payload);
  const rec = isArr ? null : asRecord(payload);
  if ((!isArr && !rec) || containsUnsafeHtmlOrScript(payload)) {
    return { ok: false, reason: 'KPI 指标带载荷未通过只读安全校验' };
  }
  const rawItems = isArr ? payload : (Array.isArray(rec?.items) ? rec.items : []);
  if (rawItems.length === 0) {
    return { ok: false, reason: 'KPI 指标带缺少有效指标项' };
  }

  const items: NormalizedKpiItem[] = [];
  for (let idx = 0; idx < rawItems.length && items.length < 12; idx += 1) {
    const itemRec = asRecord(rawItems[idx]);
    if (!itemRec) continue;
    const label = cleanText(itemRec.label, 120);
    if (!label) continue;
    let valueText = '';
    let rawValue: string | number = '';
    if (typeof itemRec.value === 'number' && Number.isFinite(itemRec.value)) {
      rawValue = itemRec.value;
      valueText = formatKpiNumber(itemRec.value);
    } else if (typeof itemRec.value === 'string' && itemRec.value.trim()) {
      rawValue = itemRec.value.trim().slice(0, 64);
      valueText = rawValue;
    } else {
      continue;
    }

    const rawStatus = typeof itemRec.tone === 'string'
      ? itemRec.tone.trim().toLowerCase()
      : (typeof itemRec.status === 'string' ? itemRec.status.trim().toLowerCase() : '');
    const status: KpiTone = rawStatus === 'ok' || rawStatus === 'good' || rawStatus === 'verified'
      ? 'ok'
      : rawStatus === 'warn' || rawStatus === 'warning'
        ? 'warn'
        : rawStatus === 'danger' || rawStatus === 'error' || rawStatus === 'alert'
          ? 'danger'
          : 'neutral';

    const rawTrend = typeof itemRec.trend === 'string' ? itemRec.trend.trim().toLowerCase() : '';
    const trend: KpiTrend | undefined = rawTrend === 'up' || rawTrend === 'down' || rawTrend === 'flat' || rawTrend === 'neutral'
      ? rawTrend
      : (typeof itemRec.delta === 'number' && Number.isFinite(itemRec.delta)
        ? (itemRec.delta > 0 ? 'up' : itemRec.delta < 0 ? 'down' : 'flat')
        : undefined);

    const id = cleanText(itemRec.id, 64) ?? `kpi-${idx + 1}`;
    const unit = cleanText(itemRec.unit, 32);
    const deltaBase = typeof itemRec.delta === 'number' && Number.isFinite(itemRec.delta)
      ? `${itemRec.delta > 0 ? '+' : ''}${formatKpiNumber(itemRec.delta)}`
      : cleanText(itemRec.delta, 64);
    const deltaLabel = cleanText(itemRec.deltaLabel, 80);
    const delta = deltaBase && deltaLabel
      ? `${deltaBase} ${deltaLabel}`
      : (deltaBase ?? deltaLabel);
    const note = cleanText(itemRec.note, 160);
    const entityKey = cleanText(itemRec.entityKey, 64);
    const entityValue = typeof itemRec.entityValue === 'number' && Number.isFinite(itemRec.entityValue)
      ? String(itemRec.entityValue)
      : cleanText(itemRec.entityValue, 128);

    items.push({
      id,
      label,
      valueText,
      rawValue,
      ...(unit ? { unit } : {}),
      ...(delta ? { delta } : {}),
      ...(trend ? { trend } : {}),
      status,
      ...(note ? { note } : {}),
      ...(entityKey && entityValue ? { entityKey, entityValue } : {}),
    });
  }

  if (items.length === 0) {
    return { ok: false, reason: 'KPI 指标带无合法可展示指标项' };
  }

  const note = cleanText(rec?.subtitle ?? rec?.note ?? rec?.missingCodeNote, 200);
  const excludeSemanticMissing = typeof rec?.excludesSemanticMissing === 'boolean'
    ? rec.excludesSemanticMissing
    : typeof rec?.excludeSemanticMissing === 'boolean'
      ? rec.excludeSemanticMissing
      : undefined;

  return {
    ok: true,
    items,
    ...(note ? { note } : {}),
    ...(excludeSemanticMissing !== undefined ? { excludeSemanticMissing } : {}),
  };
}

export function parseRankedCandidatesPayload(
  payload: unknown,
): { ok: true; model: NormalizedRankedCandidatesModel } | { ok: false; reason: string } {
  const rec = asRecord(payload);
  if (!rec || containsUnsafeHtmlOrScript(rec)) {
    return { ok: false, reason: '候选排序块载荷未通过只读安全校验' };
  }

  const rawItems = Array.isArray(rec.items)
    ? rec.items
    : Array.isArray(rec.candidates)
      ? rec.candidates
      : null;
  if (!rawItems || rawItems.length === 0) {
    return { ok: false, reason: '候选排序块缺少有效的预计算候选项列表' };
  }

  const defaultEntityKey = cleanText(rec.entityKey, 64) ?? 'candidate_id';
  const defaultWeightsMap = asRecord(rec.defaultWeights) ?? {};
  const thresholdRec = asRecord(rec.threshold);
  const thresholdMetric = cleanText(rec.thresholdMetric ?? thresholdRec?.metric, 64);

  const rawMetrics = Array.isArray(rec.metrics)
    ? rec.metrics
    : Array.isArray(rec.weights)
      ? rec.weights
      : [];
  const rawWeightNumbers: number[] = [];
  for (const m of rawMetrics) {
    const mr = asRecord(m);
    const w = mr?.weight ?? mr?.defaultWeight;
    if (typeof w === 'number' && Number.isFinite(w)) rawWeightNumbers.push(w);
  }
  for (const wv of Object.values(defaultWeightsMap)) {
    if (typeof wv === 'number' && Number.isFinite(wv)) rawWeightNumbers.push(wv);
  }
  const weightIsPercentScale = rawWeightNumbers.some((w) => w > 1);

  const metrics: RankedMetricCriterion[] = [];
  const seenMetricKeys = new Set<string>();
  for (const rawMetric of rawMetrics) {
    if (metrics.length >= 6) break;
    const m = asRecord(rawMetric);
    if (!m) continue;
    const key = cleanText(m.key, 64);
    if (!key || seenMetricKeys.has(key)) continue;
    seenMetricKeys.add(key);
    const label = cleanText(m.label, 120) ?? key;
    const min = typeof m.min === 'number' && Number.isFinite(m.min) ? m.min : 0;
    const max = typeof m.max === 'number' && Number.isFinite(m.max) && m.max > min ? m.max : min + 1;
    const rawW = defaultWeightsMap[key] ?? m.weight ?? m.defaultWeight;
    const scaledW = typeof rawW === 'number' && Number.isFinite(rawW)
      ? (weightIsPercentScale ? rawW / 100 : rawW)
      : 0.5;
    const defaultWeight = clampCandidateWeight(scaledW, 0, 1, 0.5);
    const higherIsBetter = m.direction === 'asc' ? false : m.higherIsBetter !== false;
    metrics.push({
      key,
      label,
      defaultWeight,
      min,
      max,
      higherIsBetter,
    });
  }

  const items: NormalizedCandidateItem[] = [];
  for (let idx = 0; idx < rawItems.length && items.length < 200; idx += 1) {
    const it = asRecord(rawItems[idx]);
    if (!it) continue;
    const id = typeof it.id === 'number' && Number.isFinite(it.id)
      ? String(it.id)
      : cleanText(it.id, 128);
    if (!id) continue;
    const label = cleanText(it.label ?? it.name ?? it.title, 160) ?? id;
    const subtitle = cleanText(it.subtitle, 200);
    const metaRec = asRecord(it.metadata);
    const metaNote = metaRec
      ? Object.entries(metaRec)
          .slice(0, 3)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(' · ')
      : undefined;
    const note = cleanText(it.note, 160) ?? metaNote;
    const entityKey = cleanText(it.entityKey, 64);
    const entityValue = typeof it.entityValue === 'number' && Number.isFinite(it.entityValue)
      ? String(it.entityValue)
      : (cleanText(it.entityValue, 128) ?? id);
    const baseScore = typeof it.score === 'number' && Number.isFinite(it.score) ? it.score : undefined;

    const itemMetrics: Record<string, number> = {};
    const mRec = asRecord(it.scores) ?? asRecord(it.metrics);
    if (mRec) {
      for (const [k, v] of Object.entries(mRec)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          itemMetrics[k] = v;
        }
      }
    }
    for (const criterion of metrics) {
      if (itemMetrics[criterion.key] === undefined) {
        const direct = it[criterion.key];
        if (typeof direct === 'number' && Number.isFinite(direct)) {
          itemMetrics[criterion.key] = direct;
        }
      }
    }
    if (thresholdMetric && itemMetrics[thresholdMetric] === undefined) {
      const directThreshold = it[thresholdMetric];
      if (typeof directThreshold === 'number' && Number.isFinite(directThreshold)) {
        itemMetrics[thresholdMetric] = directThreshold;
      }
    }

    if (baseScore === undefined && Object.keys(itemMetrics).length === 0 && mRec === null && metrics.length === 0) {
      continue;
    }

    const badge = cleanText(it.badge, 64);
    const rawTags = Array.isArray(it.tags)
      ? it.tags
          .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
          .slice(0, 4)
          .map((t) => t.trim().slice(0, 32))
      : [];
    const tags = badge && !rawTags.includes(badge) ? [badge, ...rawTags].slice(0, 4) : rawTags;

    items.push({
      id,
      label,
      ...(subtitle ? { subtitle } : {}),
      ...(entityKey ? { entityKey } : {}),
      entityValue,
      ...(baseScore !== undefined ? { baseScore } : {}),
      metrics: itemMetrics,
      tags,
      ...(note ? { note } : {}),
    });
  }

  if (items.length === 0) {
    return { ok: false, reason: '候选排序块无合法预计算评分条目' };
  }

  const thresholdCriterion = thresholdMetric
    ? metrics.find((m) => m.key === thresholdMetric)
    : undefined;
  const rawThresholdDirection = typeof thresholdRec?.direction === 'string'
    ? thresholdRec.direction.trim().toLowerCase()
    : (typeof rec.thresholdDirection === 'string' ? rec.thresholdDirection.trim().toLowerCase() : '');
  const thresholdDirection: 'asc' | 'desc' = rawThresholdDirection === 'asc'
    ? 'asc'
    : rawThresholdDirection === 'desc'
      ? 'desc'
      : thresholdCriterion
        ? (thresholdCriterion.higherIsBetter ? 'desc' : 'asc')
        : 'desc';

  let defaultMin = 0;
  let defaultMax = 1;
  if (thresholdMetric) {
    const observedThresholdVals = items
      .map((i) => i.metrics[thresholdMetric])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (thresholdCriterion) {
      defaultMin = observedThresholdVals.length > 0
        ? Math.min(thresholdCriterion.min, ...observedThresholdVals)
        : thresholdCriterion.min;
      defaultMax = observedThresholdVals.length > 0
        ? Math.max(thresholdCriterion.max, ...observedThresholdVals)
        : thresholdCriterion.max;
    } else if (observedThresholdVals.length > 0) {
      defaultMin = Math.min(...observedThresholdVals);
      defaultMax = Math.max(defaultMin + 1e-6, ...observedThresholdVals);
    }
  } else if (metrics.length === 0) {
    const scores = items
      .map((i) => i.baseScore)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (scores.length > 0) {
      defaultMin = Math.min(0, ...scores);
      defaultMax = Math.max(defaultMin + 1, ...scores);
    }
  }

  const thresholdMin = typeof thresholdRec?.min === 'number' && Number.isFinite(thresholdRec.min)
    ? thresholdRec.min
    : typeof rec.minThreshold === 'number' && Number.isFinite(rec.minThreshold)
      ? rec.minThreshold
      : defaultMin;
  const thresholdMax = typeof thresholdRec?.max === 'number' && Number.isFinite(thresholdRec.max) && thresholdRec.max > thresholdMin
    ? thresholdRec.max
    : typeof rec.maxThreshold === 'number' && Number.isFinite(rec.maxThreshold) && rec.maxThreshold > thresholdMin
      ? rec.maxThreshold
      : Math.max(thresholdMin + (defaultMax > thresholdMin ? defaultMax - thresholdMin : 1), defaultMax);
  const thresholdStep = typeof thresholdRec?.step === 'number' && Number.isFinite(thresholdRec.step) && thresholdRec.step > 0
    ? thresholdRec.step
    : (thresholdMax - thresholdMin <= 2
      ? Number(((thresholdMax - thresholdMin) / 20).toPrecision(2)) || 0.05
      : Number(((thresholdMax - thresholdMin) / 20).toPrecision(2)));
  const rawDefaultThreshold = thresholdRec?.defaultValue
    ?? (thresholdDirection === 'asc' && thresholdMetric
      ? (rec.maxThreshold ?? thresholdMax)
      : rec.minThreshold);
  const fallbackDefaultThreshold = thresholdDirection === 'asc' && thresholdMetric
    ? thresholdMax
    : thresholdMin;
  const defaultThreshold = clampCandidateWeight(
    rawDefaultThreshold,
    thresholdMin,
    thresholdMax,
    fallbackDefaultThreshold,
  );
  const thresholdLabel = cleanText(thresholdRec?.label, 48)
    ?? (thresholdMetric ? `${thresholdCriterion?.label ?? thresholdMetric} 阈值` : '阈值筛选');
  const maxDisplay = typeof rec.maxDisplay === 'number' && Number.isInteger(rec.maxDisplay) && rec.maxDisplay >= 1
    ? Math.min(rec.maxDisplay, 50)
    : 12;

  return {
    ok: true,
    model: {
      entityKey: defaultEntityKey,
      ...(thresholdMetric ? { thresholdMetric } : {}),
      thresholdDirection,
      thresholdLabel,
      thresholdMin,
      thresholdMax,
      thresholdStep,
      defaultThreshold,
      maxDisplay,
      metrics,
      items,
    },
  };
}

/**
 * Pure deterministic client-side threshold filtering and linear weighted re-ranking
 * strictly over precomputed numeric metrics.
 */
export function rankDeterministicCandidates(
  model: NormalizedRankedCandidatesModel,
  controls: { threshold?: number; weights?: Record<string, number> } = {},
): RankedCandidatesComputation {
  const appliedThreshold = clampCandidateWeight(
    controls.threshold,
    model.thresholdMin,
    model.thresholdMax,
    model.defaultThreshold,
  );

  const appliedWeights: Record<string, number> = {};
  let totalWeight = 0;
  for (const criterion of model.metrics) {
    const rawW = controls.weights ? controls.weights[criterion.key] : criterion.defaultWeight;
    const clamped = clampCandidateWeight(rawW, 0, 1, criterion.defaultWeight);
    appliedWeights[criterion.key] = clamped;
    totalWeight += clamped;
  }

  const scored: Array<{
    item: NormalizedCandidateItem;
    computedScore: number | null;
    hasObservedMetrics: boolean;
  }> = model.items.map((item) => {
    if (model.metrics.length === 0) {
      if (typeof item.baseScore === 'number' && Number.isFinite(item.baseScore)) {
        return { item, computedScore: item.baseScore, hasObservedMetrics: true };
      }
      return { item, computedScore: null, hasObservedMetrics: false };
    }
    if (totalWeight <= 0) {
      // Equal weight fallback when user drags all weights to 0: divide only by observed metric count
      let sum = 0;
      let observedCount = 0;
      for (const criterion of model.metrics) {
        const raw = item.metrics[criterion.key];
        if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
        const span = criterion.max - criterion.min || 1;
        const norm = Math.min(1, Math.max(0, (raw - criterion.min) / span));
        sum += criterion.higherIsBetter ? norm : 1 - norm;
        observedCount += 1;
      }
      if (observedCount === 0) {
        return { item, computedScore: null, hasObservedMetrics: false };
      }
      return { item, computedScore: sum / observedCount, hasObservedMetrics: true };
    }
    let weightedSum = 0;
    let observedWeight = 0;
    for (const criterion of model.metrics) {
      const w = appliedWeights[criterion.key] ?? 0;
      if (w <= 0) continue;
      const raw = item.metrics[criterion.key];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      const span = criterion.max - criterion.min || 1;
      const norm = Math.min(1, Math.max(0, (raw - criterion.min) / span));
      weightedSum += w * (criterion.higherIsBetter ? norm : 1 - norm);
      observedWeight += w;
    }
    if (observedWeight <= 0) {
      return { item, computedScore: null, hasObservedMetrics: false };
    }
    return { item, computedScore: weightedSum / observedWeight, hasObservedMetrics: true };
  });

  const thresholdMetric = model.thresholdMetric;
  const thresholdDirection = model.thresholdDirection ?? 'desc';
  const passing = scored.filter((entry) => {
    if (thresholdMetric) {
      const rawThresholdVal = entry.item.metrics[thresholdMetric];
      if (typeof rawThresholdVal !== 'number' || !Number.isFinite(rawThresholdVal)) {
        return false;
      }
      if (thresholdDirection === 'asc') {
        return rawThresholdVal <= appliedThreshold + 1e-12;
      }
      return rawThresholdVal >= appliedThreshold - 1e-12;
    }
    if (entry.computedScore === null) {
      // Unfiltered floor (threshold at minimum <= 0) preserves missing-score items so they sort after scored ones
      return appliedThreshold <= model.thresholdMin + 1e-12 && model.thresholdMin <= 0;
    }
    return entry.computedScore + 1e-12 >= appliedThreshold;
  });

  passing.sort((a, b) => {
    if (a.computedScore === null && b.computedScore === null) {
      return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
    }
    if (a.computedScore === null) return 1;
    if (b.computedScore === null) return -1;
    if (Math.abs(b.computedScore - a.computedScore) > 1e-12) {
      return b.computedScore - a.computedScore;
    }
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });

  const finiteScores = passing
    .map((entry) => entry.computedScore)
    .filter((s): s is number => s !== null && Number.isFinite(s));
  const minScore = model.metrics.length > 0
    ? 0
    : Math.min(0, ...(thresholdMetric ? [] : [model.thresholdMin]), ...finiteScores);
  const maxScore = model.metrics.length > 0
    ? Math.max(1, ...finiteScores)
    : Math.max(minScore + 1, ...(thresholdMetric ? [] : [model.thresholdMax]), ...finiteScores);
  const denom = Math.max(maxScore - minScore, 1e-9);

  const ranked: RankedCandidateResultItem[] = passing.map((entry, idx) => ({
    ...entry.item,
    rank: idx + 1,
    computedScore: entry.computedScore !== null ? Number(entry.computedScore.toFixed(4)) : null,
    hasObservedMetrics: entry.hasObservedMetrics,
    normalizedRatio: entry.computedScore !== null
      ? Math.min(1, Math.max(0, (entry.computedScore - minScore) / denom))
      : 0,
  }));

  return {
    ranked,
    totalItems: model.items.length,
    filteredOutCount: model.items.length - passing.length,
    appliedThreshold,
    appliedWeights,
  };
}

function normalizeMissingCodeEntry(raw: unknown): SemanticMissingCodeDef | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return { code: raw };
  if (typeof raw === 'string' && raw.trim()) return { code: raw.trim().slice(0, 64) };
  const rec = asRecord(raw);
  if (!rec) return null;
  const code = typeof rec.code === 'number' && Number.isFinite(rec.code)
    ? rec.code
    : cleanText(rec.code, 64);
  if (code === undefined) return null;
  const label = cleanText(rec.label, 80);
  const description = cleanText(rec.description, 160);
  return {
    code,
    ...(label ? { label } : {}),
    ...(description ? { description } : {}),
  };
}

export function parseVariableDictionaryPayload(
  payload: unknown,
  fallbackSlice?: VariableDictionarySlice | null,
): { ok: true; model: NormalizedVariableDictionaryModel } | { ok: false; reason: string } {
  const rec = asRecord(payload);
  if (rec && containsUnsafeHtmlOrScript(rec)) {
    return { ok: false, reason: '变量字典块载荷未通过只读安全校验' };
  }

  const hasFallbackSlice = Boolean(
    fallbackSlice && (fallbackSlice.variables.length > 0 || fallbackSlice.totalVariables > 0),
  );
  const recDeclaresNonEmptyTotal = Boolean(
    rec
    && ((typeof rec.totalVariables === 'number' && Number.isFinite(rec.totalVariables) && rec.totalVariables > 0)
      || (typeof rec.totalCount === 'number' && Number.isFinite(rec.totalCount) && rec.totalCount > 0)),
  );
  const useWorkspace = Boolean(
    rec
    && (rec.useWorkspaceDictionary === true
      || (Array.isArray(rec.variables) && rec.variables.length === 0 && !recDeclaresNonEmptyTotal))
    && hasFallbackSlice,
  );
  const sourceRec: Record<string, unknown> | null = useWorkspace && fallbackSlice
    ? (fallbackSlice as unknown as Record<string, unknown>)
    : rec;

  const sourceTotalVariables = sourceRec
    ? (typeof sourceRec.totalVariables === 'number' && Number.isFinite(sourceRec.totalVariables)
      ? sourceRec.totalVariables
      : typeof sourceRec.totalCount === 'number' && Number.isFinite(sourceRec.totalCount)
        ? sourceRec.totalCount
        : null)
    : null;

  if (
    !sourceRec
    || !Array.isArray(sourceRec.variables)
    || (sourceRec.variables.length === 0 && !(sourceTotalVariables !== null && sourceTotalVariables > 0))
  ) {
    if (hasFallbackSlice && fallbackSlice && (!rec || Object.keys(rec).length === 0)) {
      return parseVariableDictionaryPayload(fallbackSlice, null);
    }
    return { ok: false, reason: '变量字典块缺少可检索的变量条目' };
  }

  const defaultMissingCodes = Array.isArray(sourceRec.defaultMissingCodes)
    ? sourceRec.defaultMissingCodes
        .map(normalizeMissingCodeEntry)
        .filter((item): item is SemanticMissingCodeDef => item !== null)
    : [];

  const entries: NormalizedVariableEntry[] = [];
  for (const rawVar of sourceRec.variables) {
    const v = asRecord(rawVar);
    if (!v) continue;
    const name = cleanText(v.name, 128);
    if (!name) continue;
    const label = cleanText(v.label, 160) ?? name;
    const labelEn = cleanText(v.labelEn, 160);
    const group = cleanText(v.group, 80);
    const form = cleanText(v.form, 80);
    const dataType = cleanText(v.dataType, 32) as VariableDictionaryEntry['dataType'] | undefined;
    const unit = cleanText(v.unit, 32);
    const description = cleanText(v.description, 280);
    const table = cleanText(v.table, 80);

    const rawValueLabels = asRecord(v.valueLabels);
    const valueLabels = rawValueLabels
      ? Object.fromEntries(
          Object.entries(rawValueLabels)
            .slice(0, 64)
            .filter(([, val]) => typeof val === 'string' && val.trim() !== '')
            .map(([k, val]) => [k, String(val).trim().slice(0, 120)]),
        )
      : undefined;

    const ownMissing = Array.isArray(v.missingCodes)
      ? v.missingCodes
          .map(normalizeMissingCodeEntry)
          .filter((item): item is SemanticMissingCodeDef => item !== null)
      : [];
    const useDefaults = v.useDefaultMissingCodes !== false;

    const resolvedMissingCodes: SemanticMissingCodeDef[] = [];
    const seenCode = new Set<string>();
    const pushCode = (def: SemanticMissingCodeDef) => {
      const k = `${typeof def.code}:${String(def.code)}`;
      if (seenCode.has(k)) return;
      seenCode.add(k);
      resolvedMissingCodes.push(def);
    };
    for (const c of ownMissing) pushCode(c);
    if (useDefaults) {
      for (const c of defaultMissingCodes) pushCode(c);
    }

    let completeness: number | undefined;
    const rawComp = v.completeness ?? v.nonMissingRate;
    if (typeof rawComp === 'number' && Number.isFinite(rawComp) && rawComp >= 0) {
      completeness = rawComp > 1 && rawComp <= 100 ? rawComp / 100 : Math.min(1, rawComp);
    }

    entries.push({
      name,
      label,
      ...(labelEn ? { labelEn } : {}),
      ...(group ? { group } : {}),
      ...(form ? { form } : {}),
      ...(dataType ? { dataType } : {}),
      ...(unit ? { unit } : {}),
      ...(description ? { description } : {}),
      ...(table ? { table } : {}),
      ...(valueLabels && Object.keys(valueLabels).length > 0 ? { valueLabels } : {}),
      ...(ownMissing.length > 0 ? { missingCodes: ownMissing } : {}),
      useDefaultMissingCodes: useDefaults,
      ...(completeness !== undefined ? { completeness } : {}),
      resolvedMissingCodes,
    });
  }

  if (entries.length === 0 && !(sourceTotalVariables !== null && sourceTotalVariables > 0)) {
    return { ok: false, reason: '变量字典块无合法变量定义' };
  }

  const groups = Array.isArray(sourceRec.groups)
    ? sourceRec.groups.filter((g): g is string => typeof g === 'string' && g.trim() !== '')
    : [...new Set(entries.map((e) => e.group || e.form).filter((g): g is string => Boolean(g)))].sort();

  const totalVariables = sourceTotalVariables ?? entries.length;
  const matchedVariables = typeof sourceRec.matchedVariables === 'number' && Number.isFinite(sourceRec.matchedVariables)
    ? sourceRec.matchedVariables
    : entries.length;
  const offset = typeof sourceRec.offset === 'number' && Number.isFinite(sourceRec.offset)
    ? Math.max(0, Math.trunc(sourceRec.offset))
    : 0;
  const limit = typeof sourceRec.limit === 'number' && Number.isFinite(sourceRec.limit)
    ? Math.max(1, Math.trunc(sourceRec.limit))
    : Math.max(entries.length, 200);
  const hasMore = sourceRec.hasMore === true
    || sourceRec.truncated === true
    || (entries.length > 0 && offset + entries.length < matchedVariables);

  return {
    ok: true,
    model: {
      id: cleanText(sourceRec.id, 64) ?? 'variable-dictionary',
      title: cleanText(sourceRec.title, 120) ?? '变量字典',
      ...(cleanText(sourceRec.description, 240) ? { description: cleanText(sourceRec.description, 240) } : {}),
      totalVariables,
      matchedVariables,
      hasMore,
      offset,
      limit,
      defaultMissingCodes,
      groups,
      entries,
    },
  };
}

export function filterVariableDictionaryEntries(
  entries: readonly NormalizedVariableEntry[],
  { query = '', group = '' }: { query?: string; group?: string },
): NormalizedVariableEntry[] {
  const q = query.trim().toLowerCase();
  const grp = group.trim().toLowerCase();
  return entries.filter((entry) => {
    if (grp) {
      const entryGroup = (entry.group || entry.form || '').toLowerCase();
      if (entryGroup !== grp) return false;
    }
    if (!q) return true;
    if (entry.name.toLowerCase().includes(q)) return true;
    if (entry.label.toLowerCase().includes(q)) return true;
    if (entry.labelEn && entry.labelEn.toLowerCase().includes(q)) return true;
    if (entry.group && entry.group.toLowerCase().includes(q)) return true;
    if (entry.form && entry.form.toLowerCase().includes(q)) return true;
    if (entry.description && entry.description.toLowerCase().includes(q)) return true;
    if (entry.valueLabels) {
      for (const [k, v] of Object.entries(entry.valueLabels)) {
        if (k.toLowerCase().includes(q) || v.toLowerCase().includes(q)) return true;
      }
    }
    for (const mc of entry.resolvedMissingCodes) {
      if (String(mc.code).toLowerCase().includes(q)) return true;
      if (mc.label && mc.label.toLowerCase().includes(q)) return true;
    }
    return false;
  });
}
