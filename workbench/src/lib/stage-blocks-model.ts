/**
 * Pure, deterministic, fail-closed view models for ADR-0020 controlled
 * `<CopilotSurface>` universal blocks (`kpi_strip`, `ranked_candidates`,
 * `variable_dictionary`).
 *
 * All payload validation, missing-code resolution, and variable-dictionary
 * search delegate strictly to `@phytory/workbench-protocols`.
 *
 * Guarantees:
 * - Strictly client-side deterministic ranking/filtering over precomputed
 *   numeric metrics (zero network, ML, or LLM calls).
 * - Out-of-range / NaN / Infinity slider & weight values clamp safely.
 * - Rejects unknown keys and unsafe HTML/script payloads fail-closed.
 */
import {
  MAX_VARIABLE_DICTIONARY_ENTRIES,
  filterVariableDictionaryEntries as filterProtocolVariableDictionaryEntries,
  resolveVariableMissingCodeDefs,
  validateKpiStripPayload,
  validateRankedCandidatesPayload,
  validateVariableDictionaryBlockPayload,
  type KpiStripTone,
  type KpiStripTrend,
  type SemanticMissingCodeDef,
  type VariableDictionaryBlockPayload,
  type VariableDictionaryEntry,
  type VariableDictionarySlice,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';

export type KpiTone = KpiStripTone;
export type KpiTrend = KpiStripTrend;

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

function isEmptyPlainObject(value: unknown): boolean {
  return (
    value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.keys(value as Record<string, unknown>).length === 0
  );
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
  const checked = validateKpiStripPayload(payload);
  if (!checked.ok) {
    return { ok: false, reason: checked.error };
  }

  const items: NormalizedKpiItem[] = checked.payload.items.map((item) => {
    const rawValue = item.value;
    const valueText = typeof item.value === 'number' ? formatKpiNumber(item.value) : item.value;
    const status: KpiTone = item.tone ?? 'neutral';
    const trend: KpiTrend | undefined = item.trend
      ?? (typeof item.delta === 'number'
        ? (item.delta > 0 ? 'up' : item.delta < 0 ? 'down' : 'flat')
        : undefined);
    const deltaBase = typeof item.delta === 'number'
      ? `${item.delta > 0 ? '+' : ''}${formatKpiNumber(item.delta)}`
      : item.delta;
    const delta = deltaBase && item.deltaLabel
      ? `${deltaBase} ${item.deltaLabel}`
      : (deltaBase ?? item.deltaLabel);

    return {
      id: item.id,
      label: item.label,
      valueText,
      rawValue,
      ...(item.unit ? { unit: item.unit } : {}),
      ...(delta ? { delta } : {}),
      ...(trend ? { trend } : {}),
      status,
      ...(item.note ? { note: item.note } : {}),
      ...(item.entityKey && item.entityValue ? { entityKey: item.entityKey, entityValue: item.entityValue } : {}),
    };
  });

  const note = checked.payload.subtitle ?? checked.payload.note;
  const excludeSemanticMissing = checked.payload.excludesSemanticMissing;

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
  const checked = validateRankedCandidatesPayload(payload);
  if (!checked.ok) {
    return { ok: false, reason: checked.error };
  }

  const valid = checked.payload;
  const defaultEntityKey = valid.entityKey ?? 'candidate_id';
  const defaultWeightsMap = valid.defaultWeights ?? {};
  const thresholdRec = valid.threshold;
  const thresholdMetric = valid.thresholdMetric ?? thresholdRec?.metric;

  const rawMetrics = valid.metrics ?? [];
  const rawWeightNumbers: number[] = [];
  for (const m of rawMetrics) {
    const w = m.weight ?? m.defaultWeight;
    if (typeof w === 'number' && Number.isFinite(w)) rawWeightNumbers.push(w);
  }
  for (const wv of Object.values(defaultWeightsMap)) {
    if (typeof wv === 'number' && Number.isFinite(wv)) rawWeightNumbers.push(wv);
  }
  const weightIsPercentScale = rawWeightNumbers.some((w) => w > 1);

  const metrics: RankedMetricCriterion[] = rawMetrics.slice(0, 6).map((m) => {
    const min = m.min ?? 0;
    const max = m.max !== undefined && m.max > min ? m.max : min + 1;
    const rawW = defaultWeightsMap[m.key] ?? m.weight ?? m.defaultWeight;
    const scaledW = typeof rawW === 'number' && Number.isFinite(rawW)
      ? (weightIsPercentScale ? rawW / 100 : rawW)
      : 0.5;
    const defaultWeight = clampCandidateWeight(scaledW, 0, 1, 0.5);
    const higherIsBetter = m.direction === 'asc' ? false : m.higherIsBetter !== false;
    return {
      key: m.key,
      label: m.label,
      defaultWeight,
      min,
      max,
      higherIsBetter,
    };
  });

  const items: NormalizedCandidateItem[] = valid.items.slice(0, 200).map((it) => {
    const metaNote = it.metadata
      ? Object.entries(it.metadata)
          .slice(0, 3)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(' · ')
      : undefined;
    const note = it.note ?? metaNote;
    const rawTags = it.tags ? it.tags.slice(0, 4) : [];
    const tags = it.badge && !rawTags.includes(it.badge) ? [it.badge, ...rawTags].slice(0, 4) : rawTags;

    return {
      id: it.id,
      label: it.label,
      ...(it.subtitle ? { subtitle: it.subtitle } : {}),
      ...(it.entityKey ? { entityKey: it.entityKey } : {}),
      entityValue: it.entityValue ?? it.id,
      ...(it.score !== undefined ? { baseScore: it.score } : {}),
      metrics: it.scores ? { ...it.scores } : {},
      tags,
      ...(note ? { note } : {}),
    };
  });

  const thresholdCriterion = thresholdMetric
    ? metrics.find((m) => m.key === thresholdMetric)
    : undefined;
  const rawThresholdDirection = thresholdRec?.direction ?? valid.thresholdDirection;
  const thresholdDirection: 'asc' | 'desc' = rawThresholdDirection
    ?? (thresholdCriterion ? (thresholdCriterion.higherIsBetter ? 'desc' : 'asc') : 'desc');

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

  const thresholdMin = thresholdRec?.min ?? valid.minThreshold ?? defaultMin;
  const thresholdMax = thresholdRec?.max !== undefined && thresholdRec.max > thresholdMin
    ? thresholdRec.max
    : valid.maxThreshold !== undefined && valid.maxThreshold > thresholdMin
      ? valid.maxThreshold
      : Math.max(thresholdMin + (defaultMax > thresholdMin ? defaultMax - thresholdMin : 1), defaultMax);
  const thresholdStep = thresholdRec?.step
    ?? (thresholdMax - thresholdMin <= 2
      ? Number(((thresholdMax - thresholdMin) / 20).toPrecision(2)) || 0.05
      : Number(((thresholdMax - thresholdMin) / 20).toPrecision(2)));
  const rawDefaultThreshold = thresholdRec?.defaultValue
    ?? (thresholdDirection === 'asc' && thresholdMetric
      ? (valid.maxThreshold ?? thresholdMax)
      : valid.minThreshold);
  const fallbackDefaultThreshold = thresholdDirection === 'asc' && thresholdMetric
    ? thresholdMax
    : thresholdMin;
  const defaultThreshold = clampCandidateWeight(
    rawDefaultThreshold,
    thresholdMin,
    thresholdMax,
    fallbackDefaultThreshold,
  );
  const thresholdLabel = thresholdRec?.label
    ?? (thresholdMetric ? `${thresholdCriterion?.label ?? thresholdMetric} 阈值` : '阈值筛选');
  const maxDisplay = valid.maxDisplay !== undefined ? Math.min(valid.maxDisplay, 50) : 12;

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

function toVariableDictionaryModel(valid: VariableDictionaryBlockPayload): NormalizedVariableDictionaryModel {
  const entries: NormalizedVariableEntry[] = valid.variables.map((entry) => ({
    ...entry,
    resolvedMissingCodes: resolveVariableMissingCodeDefs(entry, valid.defaultMissingCodes),
  }));

  return {
    id: valid.id ?? 'variable-dictionary',
    title: valid.title ?? '变量字典',
    ...(valid.description ? { description: valid.description } : {}),
    totalVariables: valid.totalVariables,
    matchedVariables: valid.matchedVariables,
    hasMore: valid.hasMore,
    offset: valid.offset,
    limit: valid.limit,
    defaultMissingCodes: valid.defaultMissingCodes,
    groups: valid.groups,
    entries,
  };
}

export function parseVariableDictionaryPayload(
  payload: unknown,
  fallbackSlice?: VariableDictionarySlice | null,
): { ok: true; model: NormalizedVariableDictionaryModel } | { ok: false; reason: string } {
  const hasFallbackSlice = Boolean(
    fallbackSlice && (fallbackSlice.variables.length > 0 || fallbackSlice.totalVariables > 0),
  );

  if (payload === undefined || payload === null || isEmptyPlainObject(payload)) {
    if (hasFallbackSlice && fallbackSlice) {
      const checkedFallback = validateVariableDictionaryBlockPayload(
        fallbackSlice,
        'variable_dictionary',
        { maxVariables: MAX_VARIABLE_DICTIONARY_ENTRIES },
      );
      if (!checkedFallback.ok) {
        return { ok: false, reason: checkedFallback.error };
      }
      return { ok: true, model: toVariableDictionaryModel(checkedFallback.payload) };
    }
    return { ok: false, reason: '变量字典块缺少可检索的变量条目' };
  }

  const isTrustedWorkspaceSlice = Boolean(fallbackSlice && payload === fallbackSlice);
  const checked = validateVariableDictionaryBlockPayload(
    payload,
    'variable_dictionary',
    isTrustedWorkspaceSlice ? { maxVariables: MAX_VARIABLE_DICTIONARY_ENTRIES } : undefined,
  );
  if (!checked.ok) {
    return { ok: false, reason: checked.error };
  }

  const wantsWorkspaceFallback = Boolean(
    hasFallbackSlice
    && fallbackSlice
    && (
      checked.payload.useWorkspaceDictionary === true
      || (checked.payload.variables.length === 0 && checked.payload.totalVariables === 0)
    ),
  );

  if (wantsWorkspaceFallback && fallbackSlice) {
    const checkedFallback = validateVariableDictionaryBlockPayload(
      fallbackSlice,
      'variable_dictionary',
      { maxVariables: MAX_VARIABLE_DICTIONARY_ENTRIES },
    );
    if (!checkedFallback.ok) {
      return { ok: false, reason: checkedFallback.error };
    }
    return { ok: true, model: toVariableDictionaryModel(checkedFallback.payload) };
  }

  if (checked.payload.variables.length === 0 && checked.payload.totalVariables === 0) {
    return { ok: false, reason: '变量字典块缺少可检索的变量条目' };
  }

  return { ok: true, model: toVariableDictionaryModel(checked.payload) };
}

export function filterVariableDictionaryEntries(
  entries: readonly NormalizedVariableEntry[],
  { query = '', group = '' }: { query?: string; group?: string },
): NormalizedVariableEntry[] {
  return filterProtocolVariableDictionaryEntries(entries, { query, group });
}
