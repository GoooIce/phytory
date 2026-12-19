/**
 * Controlled stage block payload validators (kpi_strip, ranked_candidates, variable_dictionary),
 * table/chart payload guards, and Report Stage card normalization.
 */
import {
  ANALYSIS_CHART_SCHEMA_VERSION,
  validateAnalysisChartPayload,
} from '../analysis-chart-contract.mjs';
import { validateGenerativeLayoutPayload } from '../phytory-ui-contract.mjs';
import {
  BLOCK_ID_RE,
  CARD_SPAN_SET,
  CONTROL_CHAR_RE,
  FILTER_KEY_RE,
  MAX_REPORT_QUERY_ROWS,
  MAX_STAGE_BLOCKS,
  REPORT_CARD_KINDS,
  REPORT_CARD_STATUSES,
  REPORT_ID_RE,
  REPORT_STAGE_BLOCK_KINDS,
  VIEW_SLUG_RE,
  cleanShortString,
  containsUnsafeHtmlOrScript,
  hasUnsafeTree,
  isPlainObject,
  validateSafeRelativeUrl,
} from './constants.mjs';
import {
  validateFocusEntityObject,
  validateReportFilterDefs,
  validateReportSubscribesTo,
  validateVariableDictionarySlicePayload,
} from './filters-and-dictionary.mjs';

const CARD_KIND_SET = new Set(REPORT_CARD_KINDS);
const CARD_STATUS_SET = new Set(REPORT_CARD_STATUSES);
const BLOCK_KIND_SET = new Set(REPORT_STAGE_BLOCK_KINDS);
const KPI_TONE_SET = new Set(['neutral', 'ok', 'warn', 'danger']);
const KPI_TREND_SET = new Set(['up', 'down', 'flat', 'neutral']);
const EXTENSION_TYPE_RE = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;

const KPI_PAYLOAD_ALLOWED_KEYS = new Set([
  'items',
  'subtitle',
  'note',
  'excludesSemanticMissing',
]);

const KPI_ITEM_ALLOWED_KEYS = new Set([
  'id',
  'label',
  'value',
  'unit',
  'delta',
  'deltaLabel',
  'trend',
  'tone',
  'excludesSemanticMissing',
  'note',
  'entityKey',
  'entityValue',
]);

const RANKED_PAYLOAD_ALLOWED_KEYS = new Set([
  'entityKey',
  'items',
  'metrics',
  'defaultWeights',
  'threshold',
  'thresholdMetric',
  'thresholdDirection',
  'minThreshold',
  'maxThreshold',
  'maxDisplay',
  'deterministic',
]);

const RANKED_THRESHOLD_ALLOWED_KEYS = new Set([
  'metric',
  'label',
  'direction',
  'min',
  'max',
  'step',
  'defaultValue',
]);

const RANKED_METRIC_ALLOWED_KEYS = new Set([
  'key',
  'label',
  'weight',
  'defaultWeight',
  'direction',
  'higherIsBetter',
  'min',
  'max',
  'unit',
]);

const RANKED_ITEM_ALLOWED_KEYS = new Set([
  'id',
  'label',
  'subtitle',
  'entityKey',
  'entityValue',
  'score',
  'scores',
  'badge',
  'tags',
  'note',
  'metadata',
]);

const BLOCK_ALLOWED_KEYS = new Set([
  'id',
  'kind',
  'title',
  'markdown',
  'payload',
  'source',
  'extensionType',
  'extension_type',
]);

const DEFAULT_BADGE_BY_KIND = Object.freeze({
  saved_view: '已保存视图',
  artifact: '生成式探索块',
  db_probe: '数据概览',
  workspace_progress: '工作区进度',
});

export function validateKpiStripPayload(rawPayload, blockId = 'kpi_strip') {
  if (
    (!Array.isArray(rawPayload) && !isPlainObject(rawPayload))
    || hasUnsafeTree(rawPayload, { forbidDynamicKeys: true })
    || containsUnsafeHtmlOrScript(rawPayload)
  ) {
    return { ok: false, error: `kpi_strip block "${blockId}".payload must be a safe plain object or array` };
  }
  const rawItems = Array.isArray(rawPayload)
    ? rawPayload
    : rawPayload.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 12) {
    return { ok: false, error: `kpi_strip block "${blockId}" requires 1..12 items` };
  }
  if (isPlainObject(rawPayload)) {
    for (const k of Object.keys(rawPayload)) {
      if (!KPI_PAYLOAD_ALLOWED_KEYS.has(k)) {
        return { ok: false, error: `kpi_strip block "${blockId}" contains unsupported payload field "${k}"` };
      }
    }
  }
  const items = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    if (!isPlainObject(it)) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} must be an object` };
    }
    for (const k of Object.keys(it)) {
      if (!KPI_ITEM_ALLOWED_KEYS.has(k)) {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has unsupported field "${k}"` };
      }
    }
    const label = cleanShortString(it.label, 120);
    if (!label) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} requires a safe label` };
    }
    let value;
    if (typeof it.value === 'number' && Number.isFinite(it.value)) {
      value = it.value;
    } else if (typeof it.value === 'string') {
      value = cleanShortString(it.value, 64);
    }
    if (value === undefined || value === null) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} requires a finite number or safe string value` };
    }
    const outItem = {
      ...(it.id !== undefined ? { id: String(it.id).trim() } : { id: `kpi-${i + 1}` }),
      label,
      value,
    };
    if (!BLOCK_ID_RE.test(outItem.id)) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid id` };
    }
    if (it.unit !== undefined) {
      const unit = cleanShortString(it.unit, 32);
      if (!unit) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid unit` };
      outItem.unit = unit;
    }
    if (it.delta !== undefined) {
      if (typeof it.delta === 'number' && Number.isFinite(it.delta)) {
        outItem.delta = it.delta;
      } else if (typeof it.delta === 'string') {
        const delta = cleanShortString(it.delta, 64);
        if (!delta) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid delta` };
        outItem.delta = delta;
      } else {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid delta` };
      }
    }
    if (it.deltaLabel !== undefined) {
      const dl = cleanShortString(it.deltaLabel, 80);
      if (!dl) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid deltaLabel` };
      outItem.deltaLabel = dl;
    }
    if (it.trend !== undefined) {
      if (typeof it.trend !== 'string' || !KPI_TREND_SET.has(it.trend)) {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid trend` };
      }
      outItem.trend = it.trend;
    }
    if (it.tone !== undefined) {
      if (typeof it.tone !== 'string' || !KPI_TONE_SET.has(it.tone)) {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid tone` };
      }
      outItem.tone = it.tone;
    }
    if (it.excludesSemanticMissing !== undefined) {
      if (typeof it.excludesSemanticMissing !== 'boolean') {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1}.excludesSemanticMissing must be a boolean` };
      }
      outItem.excludesSemanticMissing = it.excludesSemanticMissing;
    }
    if (it.note !== undefined) {
      const note = cleanShortString(it.note, 160);
      if (!note) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid note` };
      outItem.note = note;
    }
    if ((it.entityKey !== undefined) !== (it.entityValue !== undefined)) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} requires both entityKey and entityValue` };
    }
    if (it.entityKey !== undefined) {
      const ek = typeof it.entityKey === 'string' ? it.entityKey.trim() : '';
      if (!ek || !FILTER_KEY_RE.test(ek)) {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid entityKey` };
      }
      let ev;
      if (typeof it.entityValue === 'number' && Number.isFinite(it.entityValue)) {
        ev = String(it.entityValue);
      } else if (typeof it.entityValue === 'string') {
        ev = cleanShortString(it.entityValue, 128);
      }
      if (!ev) {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid entityValue` };
      }
      outItem.entityKey = ek;
      outItem.entityValue = ev;
    }
    items.push(outItem);
  }
  if (isPlainObject(rawPayload)) {
    const out = { items };
    if (rawPayload.subtitle !== undefined) {
      const sub = cleanShortString(rawPayload.subtitle, 200);
      if (!sub) return { ok: false, error: `kpi_strip block "${blockId}" has invalid subtitle` };
      out.subtitle = sub;
    }
    if (rawPayload.note !== undefined) {
      const note = cleanShortString(rawPayload.note, 200);
      if (!note) return { ok: false, error: `kpi_strip block "${blockId}" has invalid note` };
      out.note = note;
    }
    if (rawPayload.excludesSemanticMissing !== undefined) {
      if (typeof rawPayload.excludesSemanticMissing !== 'boolean') {
        return { ok: false, error: `kpi_strip block "${blockId}".excludesSemanticMissing must be a boolean` };
      }
      out.excludesSemanticMissing = rawPayload.excludesSemanticMissing;
    }
    return { ok: true, payload: out };
  }
  return { ok: true, payload: { items } };
}

export function validateRankedCandidatesPayload(rawPayload, blockId = 'ranked_candidates') {
  if (
    !isPlainObject(rawPayload)
    || hasUnsafeTree(rawPayload, { forbidDynamicKeys: true })
    || containsUnsafeHtmlOrScript(rawPayload)
  ) {
    return { ok: false, error: `ranked_candidates block "${blockId}".payload must be a safe plain object` };
  }
  for (const k of Object.keys(rawPayload)) {
    if (!RANKED_PAYLOAD_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `ranked_candidates block "${blockId}" contains unsupported payload field "${k}"` };
    }
  }
  if (rawPayload.deterministic !== undefined && rawPayload.deterministic !== true) {
    return { ok: false, error: `ranked_candidates block "${blockId}".deterministic must be true` };
  }
  if (!Array.isArray(rawPayload.items) || rawPayload.items.length === 0 || rawPayload.items.length > MAX_REPORT_QUERY_ROWS) {
    return { ok: false, error: `ranked_candidates block "${blockId}".items must be a non-empty array (1..${MAX_REPORT_QUERY_ROWS})` };
  }
  const out = {};
  if (rawPayload.entityKey !== undefined) {
    const ek = typeof rawPayload.entityKey === 'string' ? rawPayload.entityKey.trim() : '';
    if (!ek || !FILTER_KEY_RE.test(ek)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".entityKey is invalid` };
    }
    out.entityKey = ek;
  }
  if (rawPayload.metrics !== undefined) {
    if (!Array.isArray(rawPayload.metrics) || rawPayload.metrics.length > 16) {
      return { ok: false, error: `ranked_candidates block "${blockId}".metrics must be an array (<= 16)` };
    }
    out.metrics = [];
    const seenMetricKeys = new Set();
    for (let i = 0; i < rawPayload.metrics.length; i += 1) {
      const m = rawPayload.metrics[i];
      if (!isPlainObject(m)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] must be a plain object` };
      }
      for (const mk of Object.keys(m)) {
        if (!RANKED_METRIC_ALLOWED_KEYS.has(mk)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] has unsupported field "${mk}"` };
        }
      }
      const mKey = typeof m.key === 'string' ? m.key.trim() : '';
      const mLabel = cleanShortString(m.label ?? mKey, 120);
      if (!mKey || !FILTER_KEY_RE.test(mKey) || !mLabel) {
        return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] has invalid key/label` };
      }
      if (seenMetricKeys.has(mKey)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".metrics has duplicate key "${mKey}"` };
      }
      seenMetricKeys.add(mKey);
      const mOut = { key: mKey, label: mLabel };
      if (m.weight !== undefined) {
        if (typeof m.weight !== 'number' || !Number.isFinite(m.weight) || m.weight < 0 || m.weight > 100) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].weight must be 0..100` };
        }
        mOut.weight = m.weight;
      }
      if (m.defaultWeight !== undefined) {
        if (typeof m.defaultWeight !== 'number' || !Number.isFinite(m.defaultWeight) || m.defaultWeight < 0 || m.defaultWeight > 100) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].defaultWeight must be 0..100` };
        }
        mOut.defaultWeight = m.defaultWeight;
      }
      if (m.direction !== undefined) {
        if (m.direction !== 'asc' && m.direction !== 'desc') {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].direction must be asc or desc` };
        }
        mOut.direction = m.direction;
      }
      if (m.higherIsBetter !== undefined) {
        if (typeof m.higherIsBetter !== 'boolean') {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].higherIsBetter must be a boolean` };
        }
        if (mOut.direction !== undefined && (mOut.direction === 'desc') !== m.higherIsBetter) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] direction contradicts higherIsBetter` };
        }
        mOut.higherIsBetter = m.higherIsBetter;
      }
      if (m.min !== undefined) {
        if (typeof m.min !== 'number' || !Number.isFinite(m.min)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].min must be finite` };
        }
        mOut.min = m.min;
      }
      if (m.max !== undefined) {
        if (typeof m.max !== 'number' || !Number.isFinite(m.max)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].max must be finite` };
        }
        mOut.max = m.max;
      }
      if (mOut.min !== undefined && mOut.max !== undefined && mOut.min > mOut.max) {
        return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] min cannot exceed max` };
      }
      if (m.unit !== undefined) {
        const unit = cleanShortString(m.unit, 32);
        if (!unit) return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].unit is invalid` };
        mOut.unit = unit;
      }
      out.metrics.push(mOut);
    }
  }
  if (rawPayload.defaultWeights !== undefined) {
    if (!isPlainObject(rawPayload.defaultWeights)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".defaultWeights must be a plain object` };
    }
    const weights = {};
    for (const [wk, wv] of Object.entries(rawPayload.defaultWeights)) {
      if (!FILTER_KEY_RE.test(wk) || typeof wv !== 'number' || !Number.isFinite(wv) || wv < 0 || wv > 100) {
        return { ok: false, error: `ranked_candidates block "${blockId}".defaultWeights["${wk}"] is invalid` };
      }
      weights[wk] = wv;
    }
    out.defaultWeights = weights;
  }
  if (rawPayload.threshold !== undefined) {
    if (!isPlainObject(rawPayload.threshold)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".threshold must be a plain object` };
    }
    for (const tk of Object.keys(rawPayload.threshold)) {
      if (!RANKED_THRESHOLD_ALLOWED_KEYS.has(tk)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold has unsupported field "${tk}"` };
      }
    }
    const thrOut = {};
    if (rawPayload.threshold.metric !== undefined) {
      const tm = typeof rawPayload.threshold.metric === 'string' ? rawPayload.threshold.metric.trim() : '';
      if (!tm || !FILTER_KEY_RE.test(tm)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold.metric is invalid` };
      }
      thrOut.metric = tm;
    }
    if (rawPayload.threshold.label !== undefined) {
      const tl = cleanShortString(rawPayload.threshold.label, 80);
      if (!tl) {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold.label is invalid` };
      }
      thrOut.label = tl;
    }
    if (rawPayload.threshold.direction !== undefined) {
      if (rawPayload.threshold.direction !== 'asc' && rawPayload.threshold.direction !== 'desc') {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold.direction must be asc or desc` };
      }
      thrOut.direction = rawPayload.threshold.direction;
    }
    if (rawPayload.threshold.min !== undefined) {
      if (typeof rawPayload.threshold.min !== 'number' || !Number.isFinite(rawPayload.threshold.min)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold.min must be finite` };
      }
      thrOut.min = rawPayload.threshold.min;
    }
    if (rawPayload.threshold.max !== undefined) {
      if (typeof rawPayload.threshold.max !== 'number' || !Number.isFinite(rawPayload.threshold.max)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold.max must be finite` };
      }
      thrOut.max = rawPayload.threshold.max;
    }
    if (thrOut.min !== undefined && thrOut.max !== undefined && thrOut.min > thrOut.max) {
      return { ok: false, error: `ranked_candidates block "${blockId}".threshold.min cannot exceed max` };
    }
    if (rawPayload.threshold.step !== undefined) {
      if (typeof rawPayload.threshold.step !== 'number' || !Number.isFinite(rawPayload.threshold.step) || rawPayload.threshold.step <= 0) {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold.step must be positive finite` };
      }
      thrOut.step = rawPayload.threshold.step;
    }
    if (rawPayload.threshold.defaultValue !== undefined) {
      if (typeof rawPayload.threshold.defaultValue !== 'number' || !Number.isFinite(rawPayload.threshold.defaultValue)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".threshold.defaultValue must be finite` };
      }
      thrOut.defaultValue = rawPayload.threshold.defaultValue;
    }
    out.threshold = thrOut;
  }
  if (rawPayload.thresholdMetric !== undefined) {
    const tm = typeof rawPayload.thresholdMetric === 'string' ? rawPayload.thresholdMetric.trim() : '';
    if (!tm || !FILTER_KEY_RE.test(tm)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".thresholdMetric is invalid` };
    }
    out.thresholdMetric = tm;
  }
  if (rawPayload.thresholdDirection !== undefined) {
    if (rawPayload.thresholdDirection !== 'asc' && rawPayload.thresholdDirection !== 'desc') {
      return { ok: false, error: `ranked_candidates block "${blockId}".thresholdDirection must be asc or desc` };
    }
    out.thresholdDirection = rawPayload.thresholdDirection;
  }
  if (rawPayload.minThreshold !== undefined) {
    if (typeof rawPayload.minThreshold !== 'number' || !Number.isFinite(rawPayload.minThreshold)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".minThreshold must be finite` };
    }
    out.minThreshold = rawPayload.minThreshold;
  }
  if (rawPayload.maxThreshold !== undefined) {
    if (typeof rawPayload.maxThreshold !== 'number' || !Number.isFinite(rawPayload.maxThreshold)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".maxThreshold must be finite` };
    }
    out.maxThreshold = rawPayload.maxThreshold;
  }
  if (out.minThreshold !== undefined && out.maxThreshold !== undefined && out.minThreshold > out.maxThreshold) {
    return { ok: false, error: `ranked_candidates block "${blockId}".minThreshold cannot exceed maxThreshold` };
  }
  if (rawPayload.maxDisplay !== undefined) {
    if (!Number.isInteger(rawPayload.maxDisplay) || rawPayload.maxDisplay < 1 || rawPayload.maxDisplay > MAX_REPORT_QUERY_ROWS) {
      return { ok: false, error: `ranked_candidates block "${blockId}".maxDisplay must be an integer between 1 and ${MAX_REPORT_QUERY_ROWS}` };
    }
    out.maxDisplay = rawPayload.maxDisplay;
  }
  const items = [];
  for (let i = 0; i < rawPayload.items.length; i += 1) {
    const it = rawPayload.items[i];
    if (!isPlainObject(it)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}] must be a plain object` };
    }
    for (const ik of Object.keys(it)) {
      if (!RANKED_ITEM_ALLOWED_KEYS.has(ik)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}] has unsupported field "${ik}"` };
      }
    }
    const id = cleanShortString(typeof it.id === 'number' && Number.isFinite(it.id) ? String(it.id) : it.id, 128);
    if (!id) {
      return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].id is invalid` };
    }
    const label = cleanShortString(it.label ?? id, 160);
    if (!label) {
      return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].label is invalid` };
    }
    const outItem = { id, label };
    if (it.subtitle !== undefined) {
      const sub = cleanShortString(it.subtitle, 200);
      if (!sub) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].subtitle is invalid` };
      outItem.subtitle = sub;
    }
    if (it.entityKey !== undefined) {
      const ek = typeof it.entityKey === 'string' ? it.entityKey.trim() : '';
      if (!ek || !FILTER_KEY_RE.test(ek)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].entityKey is invalid` };
      }
      outItem.entityKey = ek;
    }
    if (it.entityValue !== undefined) {
      const ev = typeof it.entityValue === 'number' && Number.isFinite(it.entityValue)
        ? String(it.entityValue)
        : cleanShortString(it.entityValue, 128);
      if (!ev) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].entityValue is invalid` };
      }
      outItem.entityValue = ev;
    }
    if (it.badge !== undefined) {
      const badge = cleanShortString(it.badge, 64);
      if (!badge) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].badge is invalid` };
      outItem.badge = badge;
    }
    if (it.tags !== undefined) {
      if (!Array.isArray(it.tags) || it.tags.length > 16) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].tags must be an array (<= 16)` };
      }
      const tags = [];
      for (let ti = 0; ti < it.tags.length; ti += 1) {
        const cleanTag = cleanShortString(it.tags[ti], 48);
        if (!cleanTag) {
          return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].tags[${ti}] is invalid` };
        }
        tags.push(cleanTag);
      }
      outItem.tags = tags;
    }
    if (it.note !== undefined) {
      const note = cleanShortString(it.note, 160);
      if (!note) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].note is invalid` };
      outItem.note = note;
    }
    if (it.score !== undefined) {
      if (typeof it.score !== 'number' || !Number.isFinite(it.score)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].score must be finite` };
      }
      outItem.score = it.score;
    }
    if (it.scores !== undefined) {
      if (!isPlainObject(it.scores)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].scores must be a plain object` };
      }
      const scores = {};
      for (const [sk, sv] of Object.entries(it.scores)) {
        if (!FILTER_KEY_RE.test(sk) || typeof sv !== 'number' || !Number.isFinite(sv)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].scores["${sk}"] must be finite` };
        }
        scores[sk] = sv;
      }
      outItem.scores = scores;
    }
    if (it.metadata !== undefined) {
      if (!isPlainObject(it.metadata)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata must be a plain object` };
      }
      const metaEntries = Object.entries(it.metadata);
      if (metaEntries.length > 16) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata exceeds max 16 entries` };
      }
      const meta = {};
      for (const [mk, mv] of metaEntries) {
        const cleanKey = cleanShortString(mk, 64);
        if (!cleanKey) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata key is invalid` };
        if (typeof mv === 'boolean' || (typeof mv === 'number' && Number.isFinite(mv))) {
          meta[cleanKey] = mv;
        } else if (typeof mv === 'string') {
          const cleanVal = cleanShortString(mv, 160);
          if (!cleanVal) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata["${mk}"] is invalid` };
          meta[cleanKey] = cleanVal;
        } else {
          return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata["${mk}"] must be primitive` };
        }
      }
      outItem.metadata = meta;
    }
    items.push(outItem);
  }
  out.items = items;
  out.deterministic = true;
  return { ok: true, payload: out };
}

export function validateVariableDictionaryBlockPayload(rawPayload, blockId = 'variable_dictionary', options = {}) {
  const checked = validateVariableDictionarySlicePayload(rawPayload, {
    label: `variable_dictionary block "${blockId}"`,
    requireIdAndTitle: false,
    allowUseWorkspaceDictionary: true,
    maxVariables: options?.maxVariables ?? MAX_REPORT_QUERY_ROWS,
  });
  if (!checked.ok) {
    return { ok: false, error: checked.error };
  }
  return {
    ok: true,
    payload: {
      ...checked.slice,
      totalCount: checked.slice.totalVariables,
    },
  };
}

export function validateStageBlock(rawBlock, index) {
  if (!isPlainObject(rawBlock) || hasUnsafeTree(rawBlock, { forbidDynamicKeys: true })) {
    return { ok: false, error: `Block #${index + 1} must be a safe plain object` };
  }
  for (const key of Object.keys(rawBlock)) {
    if (!BLOCK_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Block #${index + 1} contains unsupported field "${key}"` };
    }
  }
  const kind = typeof rawBlock.kind === 'string' ? rawBlock.kind.trim() : '';
  const isAnalysisChartBlock = kind === 'chart'
    && isPlainObject(rawBlock.payload)
    && rawBlock.payload.schema_version === ANALYSIS_CHART_SCHEMA_VERSION;
  if (isAnalysisChartBlock) {
    if (containsUnsafeHtmlOrScript({ ...rawBlock, payload: undefined })) {
      return { ok: false, error: `Block #${index + 1} contains disallowed raw HTML or script content` };
    }
  } else if (containsUnsafeHtmlOrScript(rawBlock)) {
    return { ok: false, error: `Block #${index + 1} contains disallowed raw HTML or script content` };
  }

  if (!BLOCK_KIND_SET.has(kind)) {
    return {
      ok: false,
      error: `Block #${index + 1} has unsupported kind "${String(rawBlock.kind)}"; allowed: ${REPORT_STAGE_BLOCK_KINDS.join(', ')}`,
    };
  }

  const rawId = rawBlock.id !== undefined ? String(rawBlock.id).trim() : `block-${index + 1}`;
  if (!BLOCK_ID_RE.test(rawId)) {
    return { ok: false, error: `Block #${index + 1} has invalid id "${rawId}"` };
  }

  let extensionType;
  if (kind === 'extension') {
    const rawExtType = rawBlock.extensionType ?? rawBlock.extension_type;
    if (typeof rawExtType !== 'string' || !EXTENSION_TYPE_RE.test(rawExtType.trim())) {
      return { ok: false, error: `Extension block "${rawId}" requires a valid extensionType` };
    }
    extensionType = rawExtType.trim();
  } else if (rawBlock.extensionType !== undefined || rawBlock.extension_type !== undefined) {
    return { ok: false, error: `Non-extension block "${rawId}" cannot set extensionType` };
  }

  let title;
  if (rawBlock.title !== undefined) {
    title = cleanShortString(rawBlock.title, 160);
    if (!title) return { ok: false, error: `Block "${rawId}" has an invalid title` };
  }

  let markdown;
  if (rawBlock.markdown !== undefined) {
    if (typeof rawBlock.markdown !== 'string' || rawBlock.markdown.length > 16_000 || CONTROL_CHAR_RE.test(rawBlock.markdown)) {
      return { ok: false, error: `Block "${rawId}" has invalid markdown` };
    }
    markdown = rawBlock.markdown;
  }

  let payload;
  if (rawBlock.payload !== undefined) {
    if (!isPlainObject(rawBlock.payload) && !Array.isArray(rawBlock.payload)) {
      return { ok: false, error: `Block "${rawId}".payload must be an object or array` };
    }
    if (kind === 'kpi_strip') {
      const kpiCheck = validateKpiStripPayload(rawBlock.payload, rawId);
      if (!kpiCheck.ok) return { ok: false, error: kpiCheck.error };
      payload = kpiCheck.payload;
    } else if (kind === 'ranked_candidates') {
      const rankCheck = validateRankedCandidatesPayload(rawBlock.payload, rawId);
      if (!rankCheck.ok) return { ok: false, error: rankCheck.error };
      payload = rankCheck.payload;
    } else if (kind === 'variable_dictionary') {
      const dictCheck = validateVariableDictionaryBlockPayload(rawBlock.payload, rawId);
      if (!dictCheck.ok) return { ok: false, error: dictCheck.error };
      payload = dictCheck.payload;
    } else if (kind === 'generative_layout') {
      const genCheck = validateGenerativeLayoutPayload(rawBlock.payload, rawId);
      if (!genCheck.ok) return { ok: false, error: genCheck.error };
      payload = genCheck.payload;
    } else if (isAnalysisChartBlock) {
      const chartCheck = validateSafeChartPayload(rawBlock.payload, { requireProvenance: false });
      if (!chartCheck.ok) return { ok: false, error: chartCheck.error };
      payload = chartCheck.chart;
    } else {
      payload = rawBlock.payload;
    }
  }

  if (kind === 'generative_layout' && payload === undefined) {
    return { ok: false, error: `generative_layout block "${rawId}" requires a valid payload.code` };
  }

  let source;
  if (rawBlock.source !== undefined) {
    if (!isPlainObject(rawBlock.source)) {
      return { ok: false, error: `Block "${rawId}".source must be a plain object` };
    }
    source = rawBlock.source;
  }

  return {
    ok: true,
    block: {
      id: rawId,
      kind,
      ...(extensionType ? { extensionType } : {}),
      ...(title ? { title } : {}),
      ...(markdown !== undefined ? { markdown } : {}),
      ...(payload !== undefined ? { payload } : {}),
      ...(source ? { source } : {}),
    },
  };
}

export function validateSafeTablePayload(rawTable) {
  if (rawTable === undefined || rawTable === null) return { ok: true, table: undefined };
  if (!isPlainObject(rawTable) || hasUnsafeTree(rawTable, { forbidDynamicKeys: true }) || containsUnsafeHtmlOrScript(rawTable)) {
    return { ok: false, error: 'table must be a safe plain object' };
  }
  if (!Array.isArray(rawTable.columns) || rawTable.columns.length > 100) {
    return { ok: false, error: 'table.columns must be an array (<= 100)' };
  }
  const columns = [];
  for (const col of rawTable.columns) {
    const clean = cleanShortString(col, 128);
    if (!clean) return { ok: false, error: 'table.columns contains invalid column name' };
    columns.push(clean);
  }
  if (!Array.isArray(rawTable.rows)) {
    return { ok: false, error: 'table.rows must be an array' };
  }
  if (rawTable.rows.length > MAX_REPORT_QUERY_ROWS) {
    return { ok: false, error: `table.rows exceeds maximum of ${MAX_REPORT_QUERY_ROWS} rows` };
  }
  return {
    ok: true,
    table: {
      columns,
      rows: rawTable.rows,
      ...(typeof rawTable.totalRows === 'number' && Number.isInteger(rawTable.totalRows) && rawTable.totalRows >= 0
        ? { totalRows: rawTable.totalRows }
        : { totalRows: rawTable.rows.length }),
      ...(typeof rawTable.truncated === 'boolean' ? { truncated: rawTable.truncated } : { truncated: false }),
    },
  };
}

export function validateSafeChartPayload(rawChart, options = {}) {
  if (rawChart === undefined || rawChart === null) return { ok: true, chart: undefined };
  if (!isPlainObject(rawChart) || hasUnsafeTree(rawChart, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'chart payload must be a safe plain object without HTML/script' };
  }
  const checked = validateAnalysisChartPayload(rawChart, {
    requireInlineFlintData: true,
    requirePackages: false,
    requireProvenance: options.requireProvenance ?? false,
  });
  if (!checked.ok) {
    return {
      ok: false,
      error: checked.errors[0] || 'chart payload must be a valid analysis-chart/1 object',
    };
  }
  return { ok: true, chart: checked.value };
}

/**
 * Fail-closed normalization for Workspace Report Stage cards.
 * Returns normalized card object or `null` if malformed or unsafe.
 */
export function normalizeReportStageCard(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { forbidDynamicKeys: true })) {
    return null;
  }
  if (containsUnsafeHtmlOrScript({ ...raw, blocks: undefined, chart: undefined })) {
    return null;
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) return null;

  let viewId;
  if (raw.viewId !== undefined && raw.viewId !== null) {
    const cleanViewId = typeof raw.viewId === 'string' ? raw.viewId.trim() : '';
    if (!cleanViewId || cleanViewId.includes('..') || !VIEW_SLUG_RE.test(cleanViewId)) return null;
    viewId = cleanViewId;
  }

  const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
  if (!CARD_KIND_SET.has(kind)) return null;

  const title = cleanShortString(raw.title, 160);
  if (!title) return null;

  const badge = raw.badge !== undefined && raw.badge !== null
    ? cleanShortString(raw.badge, 64)
    : DEFAULT_BADGE_BY_KIND[kind];
  if (!badge) return null;

  const source = cleanShortString(raw.source, 128);
  if (!source) return null;

  let subtitle;
  if (raw.subtitle !== undefined && raw.subtitle !== null) {
    subtitle = cleanShortString(raw.subtitle, 240);
    if (!subtitle) return null;
  }

  let description;
  if (raw.description !== undefined && raw.description !== null) {
    description = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!description) return null;
  }

  let status = 'ready';
  if (raw.status !== undefined && raw.status !== null) {
    const cleanStatus = typeof raw.status === 'string' ? raw.status.trim() : '';
    if (!CARD_STATUS_SET.has(cleanStatus)) return null;
    status = cleanStatus;
  }

  let statusReason;
  if (raw.statusReason !== undefined && raw.statusReason !== null) {
    statusReason = cleanShortString(raw.statusReason, 240);
    if (!statusReason) return null;
  }

  const pinned = raw.pinned === true;
  const stale = raw.stale === true;

  let fingerprint;
  if (raw.fingerprint !== undefined && raw.fingerprint !== null) {
    fingerprint = cleanShortString(String(raw.fingerprint), 160);
    if (!fingerprint) return null;
  }

  let filters;
  if (raw.filters !== undefined && raw.filters !== null) {
    const filterCheck = validateReportFilterDefs(raw.filters);
    if (!filterCheck.ok) return null;
    filters = filterCheck.filters;
  }

  let activeFilters;
  if (raw.activeFilters !== undefined && raw.activeFilters !== null) {
    if (!isPlainObject(raw.activeFilters)) return null;
    activeFilters = raw.activeFilters;
  }

  let blocks;
  if (raw.blocks !== undefined && raw.blocks !== null) {
    if (!Array.isArray(raw.blocks) || raw.blocks.length > MAX_STAGE_BLOCKS) return null;
    blocks = [];
    for (let idx = 0; idx < raw.blocks.length; idx += 1) {
      const check = validateStageBlock(raw.blocks[idx], idx);
      if (!check.ok) return null;
      blocks.push(check.block);
    }
  }

  let chart;
  if (raw.chart !== undefined && raw.chart !== null) {
    const chartCheck = validateSafeChartPayload(raw.chart);
    if (!chartCheck.ok) return null;
    chart = chartCheck.chart;
  }

  let table;
  if (raw.table !== undefined && raw.table !== null) {
    const tableCheck = validateSafeTablePayload(raw.table);
    if (!tableCheck.ok) return null;
    table = tableCheck.table;
  }

  let isolatedPanelUrl;
  if (raw.isolatedPanelUrl !== undefined && raw.isolatedPanelUrl !== null) {
    isolatedPanelUrl = validateSafeRelativeUrl(raw.isolatedPanelUrl);
    if (!isolatedPanelUrl) return null;
  }

  let provenance;
  if (raw.provenance !== undefined && raw.provenance !== null) {
    if (!isPlainObject(raw.provenance)) return null;
    provenance = raw.provenance;
  }

  let updatedAt;
  if (typeof raw.updatedAt === 'string' && raw.updatedAt.trim()) {
    updatedAt = raw.updatedAt.trim().slice(0, 64);
  } else if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)) {
    updatedAt = raw.updatedAt;
  }

  let span;
  if (raw.span !== undefined && raw.span !== null) {
    const cleanSpan = typeof raw.span === 'string' ? raw.span.trim() : '';
    if (!CARD_SPAN_SET.has(cleanSpan)) return null;
    span = cleanSpan;
  }

  let stageViewId;
  if (raw.stageViewId !== undefined && raw.stageViewId !== null) {
    const cleanView = typeof raw.stageViewId === 'string' ? raw.stageViewId.trim() : '';
    if (!cleanView || !REPORT_ID_RE.test(cleanView)) return null;
    stageViewId = cleanView;
  }

  let subscribesTo;
  if (raw.subscribesTo !== undefined && raw.subscribesTo !== null) {
    const subCheck = validateReportSubscribesTo(raw.subscribesTo);
    if (!subCheck.ok) return null;
    subscribesTo = subCheck.subscribesTo;
  }

  let analysisIndexId;
  if (raw.analysisIndexId !== undefined && raw.analysisIndexId !== null) {
    const cleanIdx = typeof raw.analysisIndexId === 'string' ? raw.analysisIndexId.trim() : '';
    if (!cleanIdx || !REPORT_ID_RE.test(cleanIdx)) return null;
    analysisIndexId = cleanIdx;
  }

  let analysisIndexFingerprint;
  if (raw.analysisIndexFingerprint !== undefined && raw.analysisIndexFingerprint !== null) {
    analysisIndexFingerprint = cleanShortString(String(raw.analysisIndexFingerprint), 160);
    if (!analysisIndexFingerprint) return null;
  }

  let excludeSemanticMissing;
  if (raw.excludeSemanticMissing !== undefined && raw.excludeSemanticMissing !== null) {
    if (typeof raw.excludeSemanticMissing !== 'boolean') return null;
    excludeSemanticMissing = raw.excludeSemanticMissing;
  }

  let focusedEntity;
  if (raw.focusedEntity !== undefined) {
    const entCheck = validateFocusEntityObject(raw.focusedEntity, { label: 'focusedEntity', allowNull: true });
    if (!entCheck.ok) return null;
    focusedEntity = entCheck.entity;
  }

  return {
    id,
    ...(viewId ? { viewId } : {}),
    kind,
    title,
    badge,
    source,
    ...(subtitle ? { subtitle } : {}),
    ...(description ? { description } : {}),
    ...(span ? { span } : {}),
    ...(stageViewId ? { stageViewId } : {}),
    ...(subscribesTo ? { subscribesTo } : {}),
    ...(analysisIndexId ? { analysisIndexId } : {}),
    ...(analysisIndexFingerprint ? { analysisIndexFingerprint } : {}),
    ...(excludeSemanticMissing !== undefined ? { excludeSemanticMissing } : {}),
    ...(focusedEntity !== undefined ? { focusedEntity } : {}),
    status,
    ...(statusReason ? { statusReason } : {}),
    pinned,
    stale,
    ...(fingerprint ? { fingerprint } : {}),
    ...(filters ? { filters } : {}),
    ...(activeFilters ? { activeFilters } : {}),
    ...(blocks ? { blocks } : {}),
    ...(chart ? { chart } : {}),
    ...(table ? { table } : {}),
    ...(isolatedPanelUrl ? { isolatedPanelUrl } : {}),
    ...(provenance ? { provenance } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}
