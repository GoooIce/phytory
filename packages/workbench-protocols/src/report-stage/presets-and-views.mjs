/**
 * Report preset slugs, stage views, workspace stage orchestration config,
 * and workspace-local SQL report preset validators.
 */
import {
  BLOCK_ID_RE,
  CARD_SPAN_SET,
  COMPAT_SCHEMA_VERSION_SET,
  DEFAULT_REPORT_QUERY_ROWS,
  FILTER_KEY_RE,
  FORBIDDEN_DYNAMIC_KEYS,
  MAX_REPORT_QUERY_ROWS,
  MAX_STAGE_BLOCKS,
  MAX_STAGE_VIEWS,
  REPORT_ID_RE,
  REPORT_SLUG_RE,
  SAVED_VIEW_SCHEMA_VERSION_SET,
  VARIABLE_NAME_RE,
  VIEW_SLUG_RE,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION,
  cleanShortString,
  containsUnsafeHtmlOrScript,
  hasUnsafeTree,
  isPlainObject,
  validateSafeRelativeUrl,
  validateWorkspaceRelativeReportPath,
} from './constants.mjs';
import { normalizeConfinedArtifactId } from '../confined-asset-contract.mjs';
import {
  RESERVED_NON_MICROAPP_ARTIFACT_DIRS,
  normalizeArtifactEntryPath,
} from '../generative-artifact-contract.mjs';
import {
  validateSafeChartPayload,
  validateSafeTablePayload,
  validateStageBlock,
} from './blocks-and-cards.mjs';
import {
  validateAnalysisIndexManifest,
  validateReportFilterDefs,
  validateReportSubscribesTo,
  validateVariableDictionary,
} from './filters-and-dictionary.mjs';
import { validateReadOnlyReportSql } from './sql.mjs';

const LOCAL_PRESET_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'badge',
  'span',
  'stageViewId',
  'subscribesTo',
  'analysisIndexId',
  'source',
  'sourcePath',
  'engine',
  'sql',
  'sqlParams',
  'filters',
  'maxRows',
  'view',
  'chart',
  'table',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const STAGE_VIEW_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'order',
  'sharedFilters',
  'focusEntityKey',
  'focusEntityLabel',
  'excludeSemanticMissingDefault',
  'kpiStrip',
  'cards',
  'analysisIndexId',
  'variableDictionaryId',
  'workspaceSignals',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const WORKSPACE_STAGE_CONFIG_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'defaultViewId',
  'sharedFilters',
  'focusEntityKey',
  'focusEntityLabel',
  'excludeSemanticMissingDefault',
  'stageViews',
  'analysisIndex',
  'analysisIndexes',
  'variableDictionary',
  'variableDictionaries',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

export function validateReportSlug(slug) {
  if (typeof slug !== 'string') {
    return { ok: false, error: 'Report preset slug must be a string' };
  }
  const trimmed = slug.trim();
  if (!trimmed || !REPORT_SLUG_RE.test(trimmed)) {
    return {
      ok: false,
      error: `Invalid report preset slug "${String(slug)}": must match ${REPORT_SLUG_RE.source}`,
    };
  }
  return { ok: true, slug: trimmed };
}

export function validateViewSlug(slug) {
  if (typeof slug !== 'string') {
    return { ok: false, error: 'Workspace view slug must be a string' };
  }
  const trimmed = slug.trim();
  if (!trimmed || trimmed.includes('..') || !VIEW_SLUG_RE.test(trimmed)) {
    return {
      ok: false,
      error: `Invalid workspace view slug "${String(slug)}": must match ${VIEW_SLUG_RE.source}`,
    };
  }
  return { ok: true, slug: trimmed };
}

/**
 * Validate a declarative Workspace Report Stage view (`stageViews[]`, ADR-0020).
 */
export function validateStageViewDef(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 8, maxNodes: 2000, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Stage view definition must be a safe JSON object' };
  }
  for (const k of Object.keys(raw)) {
    if (!STAGE_VIEW_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Stage view definition contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Stage views must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported stage view schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid stage view id "${String(raw.id)}"` };
  }
  const title = cleanShortString(raw.title, 120);
  if (!title) {
    return { ok: false, error: `Stage view "${id}" requires a safe non-empty title` };
  }
  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 400, { allowMultiline: true });
    if (!description) return { ok: false, error: `Stage view "${id}" has invalid description` };
  }
  let order;
  if (raw.order !== undefined) {
    if (!Number.isInteger(raw.order) || raw.order < -1000 || raw.order > 1000) {
      return { ok: false, error: `Stage view "${id}".order must be an integer between -1000 and 1000` };
    }
    order = raw.order;
  }
  const sharedFiltersCheck = validateReportFilterDefs(raw.sharedFilters);
  if (!sharedFiltersCheck.ok) {
    return { ok: false, error: `Stage view "${id}".sharedFilters: ${sharedFiltersCheck.error}` };
  }
  let focusEntityKey;
  if (raw.focusEntityKey !== undefined) {
    const cleanKey = typeof raw.focusEntityKey === 'string' ? raw.focusEntityKey.trim() : '';
    if (!cleanKey || !FILTER_KEY_RE.test(cleanKey)) {
      return { ok: false, error: `Stage view "${id}".focusEntityKey is invalid` };
    }
    focusEntityKey = cleanKey;
  }
  let focusEntityLabel;
  if (raw.focusEntityLabel !== undefined) {
    focusEntityLabel = cleanShortString(raw.focusEntityLabel, 80);
    if (!focusEntityLabel) return { ok: false, error: `Stage view "${id}".focusEntityLabel is invalid` };
  }
  let excludeSemanticMissingDefault;
  if (raw.excludeSemanticMissingDefault !== undefined) {
    if (typeof raw.excludeSemanticMissingDefault !== 'boolean') {
      return { ok: false, error: `Stage view "${id}".excludeSemanticMissingDefault must be a boolean` };
    }
    excludeSemanticMissingDefault = raw.excludeSemanticMissingDefault;
  }
  let kpiStrip;
  if (raw.kpiStrip !== undefined && raw.kpiStrip !== null) {
    if (!isPlainObject(raw.kpiStrip)) {
      return { ok: false, error: `Stage view "${id}".kpiStrip must be a plain object` };
    }
    for (const kk of Object.keys(raw.kpiStrip)) {
      if (kk !== 'reportId' && kk !== 'items' && kk !== 'title') {
        return { ok: false, error: `Stage view "${id}".kpiStrip contains unsupported field "${kk}"` };
      }
    }
    const ks = {};
    if (raw.kpiStrip.reportId !== undefined) {
      const rId = typeof raw.kpiStrip.reportId === 'string' ? raw.kpiStrip.reportId.trim() : '';
      if (!rId || !REPORT_ID_RE.test(rId)) {
        return { ok: false, error: `Stage view "${id}".kpiStrip.reportId is invalid` };
      }
      ks.reportId = rId;
    }
    if (raw.kpiStrip.title !== undefined) {
      const kt = cleanShortString(raw.kpiStrip.title, 120);
      if (!kt) return { ok: false, error: `Stage view "${id}".kpiStrip.title is invalid` };
      ks.title = kt;
    }
    if (raw.kpiStrip.items !== undefined) {
      if (!Array.isArray(raw.kpiStrip.items) || raw.kpiStrip.items.length > 12) {
        return { ok: false, error: `Stage view "${id}".kpiStrip.items must be an array (<= 12)` };
      }
      ks.items = [];
      for (let i = 0; i < raw.kpiStrip.items.length; i += 1) {
        const it = raw.kpiStrip.items[i];
        if (!isPlainObject(it)) {
          return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}] must be a plain object` };
        }
        for (const ik of Object.keys(it)) {
          if (!['id', 'label', 'reportId', 'field', 'unit', 'format', 'note'].includes(ik)) {
            return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}] has unsupported field "${ik}"` };
          }
        }
        const itemId = it.id !== undefined ? String(it.id).trim() : `kpi-${i + 1}`;
        if (!BLOCK_ID_RE.test(itemId)) {
          return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].id is invalid` };
        }
        const itemLabel = cleanShortString(it.label, 120);
        if (!itemLabel) {
          return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].label is invalid` };
        }
        const outItem = { id: itemId, label: itemLabel };
        if (it.reportId !== undefined) {
          const ir = typeof it.reportId === 'string' ? it.reportId.trim() : '';
          if (!ir || !REPORT_ID_RE.test(ir)) {
            return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].reportId is invalid` };
          }
          outItem.reportId = ir;
        }
        if (it.field !== undefined) {
          const fld = typeof it.field === 'string' ? it.field.trim() : '';
          if (!fld || !VARIABLE_NAME_RE.test(fld)) {
            return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].field is invalid` };
          }
          outItem.field = fld;
        }
        if (it.unit !== undefined) {
          const unit = cleanShortString(it.unit, 32);
          if (!unit) return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].unit is invalid` };
          outItem.unit = unit;
        }
        if (it.format !== undefined) {
          const fmt = cleanShortString(it.format, 32);
          if (!fmt) return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].format is invalid` };
          outItem.format = fmt;
        }
        if (it.note !== undefined) {
          const note = cleanShortString(it.note, 160);
          if (!note) return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].note is invalid` };
          outItem.note = note;
        }
        ks.items.push(outItem);
      }
    }
    kpiStrip = ks;
  }

  let cards;
  if (raw.cards !== undefined) {
    if (!Array.isArray(raw.cards) || raw.cards.length > 64) {
      return { ok: false, error: `Stage view "${id}".cards must be an array (<= 64)` };
    }
    cards = [];
    const seenCardIds = new Set();
    for (let i = 0; i < raw.cards.length; i += 1) {
      const c = raw.cards[i];
      if (!isPlainObject(c)) {
        return { ok: false, error: `Stage view "${id}".cards[${i}] must be a plain object` };
      }
      for (const ck of Object.keys(c)) {
        if (!['reportId', 'span', 'order', 'hidden'].includes(ck)) {
          return { ok: false, error: `Stage view "${id}".cards[${i}] contains unsupported field "${ck}"` };
        }
      }
      const reportId = typeof c.reportId === 'string' ? c.reportId.trim() : '';
      if (!reportId || !REPORT_ID_RE.test(reportId)) {
        return { ok: false, error: `Stage view "${id}".cards[${i}].reportId is invalid` };
      }
      if (seenCardIds.has(reportId)) {
        return { ok: false, error: `Stage view "${id}" has duplicate card "${reportId}"` };
      }
      seenCardIds.add(reportId);
      const outCard = { reportId };
      if (c.span !== undefined) {
        const sp = typeof c.span === 'string' ? c.span.trim() : '';
        if (!CARD_SPAN_SET.has(sp)) {
          return { ok: false, error: `Stage view "${id}".cards[${i}].span "${String(c.span)}" is invalid` };
        }
        outCard.span = sp;
      }
      if (c.order !== undefined) {
        if (!Number.isInteger(c.order) || c.order < -1000 || c.order > 1000) {
          return { ok: false, error: `Stage view "${id}".cards[${i}].order must be an integer` };
        }
        outCard.order = c.order;
      }
      if (c.hidden !== undefined) {
        if (typeof c.hidden !== 'boolean') {
          return { ok: false, error: `Stage view "${id}".cards[${i}].hidden must be a boolean` };
        }
        outCard.hidden = c.hidden;
      }
      cards.push(outCard);
    }
  }

  let analysisIndexId;
  if (raw.analysisIndexId !== undefined) {
    const clean = typeof raw.analysisIndexId === 'string' ? raw.analysisIndexId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage view "${id}".analysisIndexId is invalid` };
    }
    analysisIndexId = clean;
  }
  let variableDictionaryId;
  if (raw.variableDictionaryId !== undefined) {
    const clean = typeof raw.variableDictionaryId === 'string' ? raw.variableDictionaryId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage view "${id}".variableDictionaryId is invalid` };
    }
    variableDictionaryId = clean;
  }
  let workspaceSignals;
  if (raw.workspaceSignals !== undefined) {
    if (!Array.isArray(raw.workspaceSignals) || raw.workspaceSignals.length > 32) {
      return { ok: false, error: `Stage view "${id}".workspaceSignals must be an array (<= 32)` };
    }
    workspaceSignals = [];
    for (const sig of raw.workspaceSignals) {
      const clean = cleanShortString(sig, 128);
      if (!clean) return { ok: false, error: `Stage view "${id}" has invalid workspaceSignal` };
      workspaceSignals.push(clean);
    }
  }

  return {
    ok: true,
    stageView: {
      id,
      title,
      ...(description ? { description } : {}),
      ...(order !== undefined ? { order } : {}),
      sharedFilters: sharedFiltersCheck.filters,
      ...(focusEntityKey ? { focusEntityKey } : {}),
      ...(focusEntityLabel ? { focusEntityLabel } : {}),
      ...(excludeSemanticMissingDefault !== undefined ? { excludeSemanticMissingDefault } : {}),
      ...(kpiStrip ? { kpiStrip } : {}),
      ...(cards ? { cards } : {}),
      ...(analysisIndexId ? { analysisIndexId } : {}),
      ...(variableDictionaryId ? { variableDictionaryId } : {}),
      ...(workspaceSignals ? { workspaceSignals } : {}),
      readOnly: true,
    },
  };
}

/**
 * Validate a workspace stage orchestration config (`.phytory/reports/stage.json`, ADR-0020).
 */
export function validateWorkspaceStageConfig(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Workspace stage config must be a JSON object' };
  }
  for (const k of Object.getOwnPropertyNames(raw)) {
    if (k === '__proto__' || k === 'prototype' || k === 'constructor' || FORBIDDEN_DYNAMIC_KEYS.has(k)) {
      return { ok: false, error: 'Workspace stage config contains forbidden keys' };
    }
    if (!WORKSPACE_STAGE_CONFIG_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Workspace stage config contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Workspace stage config must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported stage config schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  let defaultViewId;
  if (raw.defaultViewId !== undefined && raw.defaultViewId !== null) {
    const clean = typeof raw.defaultViewId === 'string' ? raw.defaultViewId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Invalid defaultViewId "${String(raw.defaultViewId)}"` };
    }
    defaultViewId = clean;
  }
  const sharedFiltersCheck = validateReportFilterDefs(raw.sharedFilters);
  if (!sharedFiltersCheck.ok) {
    return { ok: false, error: `Workspace stage config sharedFilters: ${sharedFiltersCheck.error}` };
  }
  let focusEntityKey;
  if (raw.focusEntityKey !== undefined && raw.focusEntityKey !== null) {
    const cleanKey = typeof raw.focusEntityKey === 'string' ? raw.focusEntityKey.trim() : '';
    if (!cleanKey || !FILTER_KEY_RE.test(cleanKey)) {
      return { ok: false, error: 'Workspace stage config focusEntityKey is invalid' };
    }
    focusEntityKey = cleanKey;
  }
  let focusEntityLabel;
  if (raw.focusEntityLabel !== undefined && raw.focusEntityLabel !== null) {
    focusEntityLabel = cleanShortString(raw.focusEntityLabel, 80);
    if (!focusEntityLabel) return { ok: false, error: 'Workspace stage config focusEntityLabel is invalid' };
  }
  let excludeSemanticMissingDefault = true;
  if (raw.excludeSemanticMissingDefault !== undefined) {
    if (typeof raw.excludeSemanticMissingDefault !== 'boolean') {
      return { ok: false, error: 'Workspace stage config excludeSemanticMissingDefault must be a boolean' };
    }
    excludeSemanticMissingDefault = raw.excludeSemanticMissingDefault;
  }

  const stageViews = [];
  if (raw.stageViews !== undefined) {
    if (!Array.isArray(raw.stageViews) || raw.stageViews.length > MAX_STAGE_VIEWS) {
      return { ok: false, error: `stageViews must be an array (<= ${MAX_STAGE_VIEWS})` };
    }
    const seenViewIds = new Set();
    for (const v of raw.stageViews) {
      const check = validateStageViewDef(v);
      if (!check.ok) return { ok: false, error: check.error };
      if (seenViewIds.has(check.stageView.id)) {
        return { ok: false, error: `Duplicate stageView id "${check.stageView.id}"` };
      }
      seenViewIds.add(check.stageView.id);
      stageViews.push(check.stageView);
    }
  }

  const analysisIndexes = [];
  if (raw.analysisIndex !== undefined && raw.analysisIndex !== null) {
    const check = validateAnalysisIndexManifest(raw.analysisIndex);
    if (!check.ok) return { ok: false, error: check.error };
    analysisIndexes.push(check.index);
  }
  if (raw.analysisIndexes !== undefined) {
    if (!Array.isArray(raw.analysisIndexes) || raw.analysisIndexes.length > 16) {
      return { ok: false, error: 'analysisIndexes must be an array (<= 16)' };
    }
    for (const idx of raw.analysisIndexes) {
      const check = validateAnalysisIndexManifest(idx);
      if (!check.ok) return { ok: false, error: check.error };
      analysisIndexes.push(check.index);
    }
  }

  const variableDictionaries = [];
  if (raw.variableDictionary !== undefined && raw.variableDictionary !== null) {
    const check = validateVariableDictionary(raw.variableDictionary);
    if (!check.ok) return { ok: false, error: check.error };
    variableDictionaries.push(check.dictionary);
  }
  if (raw.variableDictionaries !== undefined) {
    if (!Array.isArray(raw.variableDictionaries) || raw.variableDictionaries.length > 16) {
      return { ok: false, error: 'variableDictionaries must be an array (<= 16)' };
    }
    for (const dict of raw.variableDictionaries) {
      const check = validateVariableDictionary(dict);
      if (!check.ok) return { ok: false, error: check.error };
      variableDictionaries.push(check.dictionary);
    }
  }

  return {
    ok: true,
    config: {
      schemaVersion: raw.schemaVersion ? raw.schemaVersion.trim() : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      ...(defaultViewId ? { defaultViewId } : {}),
      sharedFilters: sharedFiltersCheck.filters,
      ...(focusEntityKey ? { focusEntityKey } : {}),
      ...(focusEntityLabel ? { focusEntityLabel } : {}),
      excludeSemanticMissingDefault,
      stageViews,
      ...(analysisIndexes.length > 0 ? { analysisIndexes } : {}),
      ...(variableDictionaries.length > 0 ? { variableDictionaries } : {}),
      readOnly: true,
    },
  };
}

function validateChartMapping(rawChart) {
  if (rawChart === undefined || rawChart === null) return { ok: true, chart: undefined };
  if (!isPlainObject(rawChart) || hasUnsafeTree(rawChart, { forbidDynamicKeys: true }) || containsUnsafeHtmlOrScript(rawChart)) {
    return { ok: false, error: 'chart mapping must be a safe plain object' };
  }
  const chartType = cleanShortString(rawChart.chartType, 64);
  if (!chartType) {
    return { ok: false, error: 'chart.chartType must be a non-empty string' };
  }
  if (!isPlainObject(rawChart.encodings) || Object.keys(rawChart.encodings).length === 0) {
    return { ok: false, error: 'chart.encodings must be a non-empty plain object' };
  }
  const encodings = {};
  for (const [channel, spec] of Object.entries(rawChart.encodings)) {
    if (!FILTER_KEY_RE.test(channel)) {
      return { ok: false, error: `Invalid chart encoding channel "${channel}"` };
    }
    if (typeof spec === 'string') {
      const field = cleanShortString(spec, 128);
      if (!field) return { ok: false, error: `Invalid chart encoding field for "${channel}"` };
      encodings[channel] = field;
    } else if (isPlainObject(spec)) {
      const field = cleanShortString(spec.field, 128);
      if (!field) return { ok: false, error: `Invalid chart encoding object for "${channel}"` };
      encodings[channel] = {
        field,
        ...(typeof spec.type === 'string' && spec.type.trim() ? { type: spec.type.trim().slice(0, 32) } : {}),
        ...(typeof spec.title === 'string' && cleanShortString(spec.title, 120) ? { title: cleanShortString(spec.title, 120) } : {}),
      };
    } else {
      return { ok: false, error: `Invalid chart encoding spec for "${channel}"` };
    }
  }
  return {
    ok: true,
    chart: {
      chartType,
      encodings,
      ...(rawChart.title && cleanShortString(rawChart.title, 160) ? { title: cleanShortString(rawChart.title, 160) } : {}),
      ...(rawChart.subtitle && cleanShortString(rawChart.subtitle, 240) ? { subtitle: cleanShortString(rawChart.subtitle, 240) } : {}),
      ...(isPlainObject(rawChart.fieldDisplayNames) ? { fieldDisplayNames: { ...rawChart.fieldDisplayNames } } : {}),
      ...(isPlainObject(rawChart.options) ? { options: { ...rawChart.options } } : {}),
    },
  };
}

/**
 * Validate a workspace-local `.phytory/reports/*.json` read-only SQL/table/Flint chart preset.
 */
export function validateWorkspaceLocalReportPreset(preset) {
  if (!isPlainObject(preset)) {
    return { ok: false, error: 'Workspace local report preset must be a JSON object' };
  }
  if (hasUnsafeTree(preset, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Workspace local report preset contains forbidden or unsafe keys' };
  }
  for (const key of Object.keys(preset)) {
    if (!LOCAL_PRESET_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Workspace local report preset contains unsupported field "${key}"` };
    }
  }
  if (preset.readOnly === false || preset.writesTruth === true || preset.writesLedger === true) {
    return { ok: false, error: 'Workspace local report presets must be strictly read-only' };
  }
  if (preset.schemaVersion !== undefined) {
    if (typeof preset.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(preset.schemaVersion.trim())) {
      return { ok: false, error: `Local report preset has unsupported schemaVersion "${String(preset.schemaVersion)}"` };
    }
  }

  const id = typeof preset.id === 'string' ? preset.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid local report preset id "${String(preset.id)}"` };
  }
  const title = cleanShortString(preset.title, 160);
  if (!title) {
    return { ok: false, error: `Local report preset "${id}" requires a safe non-empty title` };
  }

  let description;
  if (preset.description !== undefined) {
    description = cleanShortString(preset.description, 500, { allowMultiline: true });
    if (!description) return { ok: false, error: `Local report preset "${id}" has an invalid description` };
  }
  let badge;
  if (preset.badge !== undefined) {
    badge = cleanShortString(preset.badge, 64);
    if (!badge) return { ok: false, error: `Local report preset "${id}" has an invalid badge` };
  }
  let span;
  if (preset.span !== undefined) {
    const cleanSpan = typeof preset.span === 'string' ? preset.span.trim() : '';
    if (!CARD_SPAN_SET.has(cleanSpan)) {
      return { ok: false, error: `Local report preset "${id}" has unsupported span "${String(preset.span)}"` };
    }
    span = cleanSpan;
  }
  let stageViewId;
  if (preset.stageViewId !== undefined) {
    const cleanView = typeof preset.stageViewId === 'string' ? preset.stageViewId.trim() : '';
    if (!cleanView || !REPORT_ID_RE.test(cleanView)) {
      return { ok: false, error: `Local report preset "${id}" has invalid stageViewId` };
    }
    stageViewId = cleanView;
  }
  let analysisIndexId;
  if (preset.analysisIndexId !== undefined) {
    const cleanIdx = typeof preset.analysisIndexId === 'string' ? preset.analysisIndexId.trim() : '';
    if (!cleanIdx || !REPORT_ID_RE.test(cleanIdx)) {
      return { ok: false, error: `Local report preset "${id}" has invalid analysisIndexId` };
    }
    analysisIndexId = cleanIdx;
  }
  const subCheck = validateReportSubscribesTo(preset.subscribesTo);
  if (!subCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${subCheck.error}` };
  }

  const pathCheck = validateWorkspaceRelativeReportPath(preset.sourcePath);
  if (!pathCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${pathCheck.error}` };
  }

  const sqlCheck = validateReadOnlyReportSql(preset.sql);
  if (!sqlCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${sqlCheck.error}` };
  }
  if (sqlCheck.hasPositionalParams) {
    return {
      ok: false,
      error: `Local report preset "${id}": positional ? parameters are not allowed; use named :filterKey parameters`,
    };
  }

  const filtersCheck = validateReportFilterDefs(preset.filters);
  if (!filtersCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${filtersCheck.error}` };
  }

  const declaredFilterKeys = new Set();
  for (const f of filtersCheck.filters) {
    declaredFilterKeys.add(f.key);
    if (f.type === 'range') {
      declaredFilterKeys.add(`${f.key}_min`);
      declaredFilterKeys.add(`${f.key}_max`);
    }
  }
  if (subCheck.subscribesTo) {
    for (const sk of subCheck.subscribesTo.sharedFilters ?? []) {
      declaredFilterKeys.add(sk);
      declaredFilterKeys.add(`${sk}_min`);
      declaredFilterKeys.add(`${sk}_max`);
    }
    if (subCheck.subscribesTo.focusEntity) {
      declaredFilterKeys.add('focused_entity');
      declaredFilterKeys.add('focus_entity');
      if (subCheck.subscribesTo.focusEntityKey) {
        declaredFilterKeys.add(subCheck.subscribesTo.focusEntityKey);
      }
    }
    if (subCheck.subscribesTo.respectsSemanticMissing) {
      declaredFilterKeys.add('exclude_semantic_missing');
    }
  }
  for (const paramName of sqlCheck.params) {
    if (!declaredFilterKeys.has(paramName)) {
      return {
        ok: false,
        error: `Local report preset "${id}": SQL parameter ":${paramName}" is not declared in filters or subscribesTo`,
      };
    }
  }

  let maxRows = DEFAULT_REPORT_QUERY_ROWS;
  if (preset.maxRows !== undefined) {
    if (!Number.isInteger(preset.maxRows) || preset.maxRows < 1 || preset.maxRows > MAX_REPORT_QUERY_ROWS) {
      return {
        ok: false,
        error: `Local report preset "${id}": maxRows must be an integer between 1 and ${MAX_REPORT_QUERY_ROWS}`,
      };
    }
    maxRows = preset.maxRows;
  }

  const chartCheck = validateChartMapping(preset.chart);
  if (!chartCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${chartCheck.error}` };
  }

  let table;
  if (preset.table !== undefined && preset.table !== null) {
    if (!isPlainObject(preset.table)) {
      return { ok: false, error: `Local report preset "${id}": table config must be a plain object` };
    }
    if (preset.table.columns !== undefined) {
      if (!Array.isArray(preset.table.columns) || preset.table.columns.length > 64) {
        return { ok: false, error: `Local report preset "${id}": table.columns must be an array (<= 64)` };
      }
      const cols = [];
      for (const col of preset.table.columns) {
        const cleanCol = cleanShortString(col, 128);
        if (!cleanCol) return { ok: false, error: `Local report preset "${id}": invalid table column name` };
        cols.push(cleanCol);
      }
      table = { columns: cols };
    }
  }

  const view = preset.view === undefined
    ? (chartCheck.chart ? 'chart' : 'table')
    : String(preset.view).trim();
  if (view !== 'table' && view !== 'chart' && view !== 'table_and_chart') {
    return { ok: false, error: `Local report preset "${id}": view must be table, chart, or table_and_chart` };
  }

  return {
    ok: true,
    preset: {
      ...(preset.schemaVersion ? { schemaVersion: preset.schemaVersion.trim() } : {}),
      id,
      title,
      ...(description ? { description } : {}),
      ...(badge ? { badge } : {}),
      ...(span ? { span } : {}),
      ...(stageViewId ? { stageViewId } : {}),
      ...(subCheck.subscribesTo ? { subscribesTo: subCheck.subscribesTo } : {}),
      ...(analysisIndexId ? { analysisIndexId } : {}),
      source: 'workspace_local',
      sourcePath: pathCheck.path,
      engine: pathCheck.engine,
      sql: sqlCheck.sql,
      sqlParams: sqlCheck.params,
      filters: filtersCheck.filters,
      maxRows,
      view,
      ...(chartCheck.chart ? { chart: chartCheck.chart } : {}),
      ...(table ? { table } : {}),
      readOnly: true,
    },
  };
}

const SAVED_VIEW_RESERVED_ARTIFACT_SET = new Set(RESERVED_NON_MICROAPP_ARTIFACT_DIRS);
const SAVED_HASH_TOKEN_RE = /^[A-Za-z0-9._:-]{4,128}$/;

const SAVED_VIEW_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'schema_version',
  'viewId',
  'id',
  'kind',
  'artifactId',
  'entry',
  'artifactPath',
  'savedRevision',
  'savedHash',
  'title',
  'subtitle',
  'description',
  'badge',
  'span',
  'stageViewId',
  'blocks',
  'chart',
  'table',
  'isolatedPanelUrl',
  'panelUrl',
  'provenance',
  'savedAt',
  'updatedAt',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

/**
 * Validate a persisted `.phytory/views/<viewId>.json` generative exploration view preset (ADR-0034),
 * serving as the single authoritative contract for both Route A declarative views and Route B
 * offline micro-app artifact views.
 */
export function validateWorkspaceSavedView(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Workspace saved view must be a safe JSON object' };
  }
  for (const key of Object.keys(raw)) {
    if (!SAVED_VIEW_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Workspace saved view contains unsupported field "${key}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Workspace saved views must be strictly read-only' };
  }

  let explicitSchemaVersion = null;
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== null) {
    if (typeof raw.schemaVersion !== 'string' || !SAVED_VIEW_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Workspace saved view has unsupported schemaVersion "${String(raw.schemaVersion)}"` };
    }
    explicitSchemaVersion = raw.schemaVersion.trim();
  }
  if (raw.schema_version !== undefined && raw.schema_version !== null) {
    if (typeof raw.schema_version !== 'string' || !SAVED_VIEW_SCHEMA_VERSION_SET.has(raw.schema_version.trim())) {
      return { ok: false, error: `Workspace saved view has unsupported schema_version "${String(raw.schema_version)}"` };
    }
    const snakeVersion = raw.schema_version.trim();
    if (explicitSchemaVersion && explicitSchemaVersion !== snakeVersion) {
      return { ok: false, error: 'Workspace saved view has conflicting schemaVersion and schema_version' };
    }
    explicitSchemaVersion = snakeVersion;
  }

  const rawViewId = raw.viewId !== undefined ? raw.viewId : raw.id;
  const slugCheck = validateViewSlug(rawViewId);
  if (!slugCheck.ok) {
    return { ok: false, error: slugCheck.error };
  }
  const viewId = slugCheck.slug;

  let normalizedKind;
  if (raw.kind !== undefined && raw.kind !== null) {
    const cleanKind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
    if (cleanKind === 'generative_artifact' || cleanKind === 'generative-artifact') {
      normalizedKind = 'generative_artifact';
    } else if (cleanKind === 'declarative') {
      normalizedKind = 'declarative';
    } else {
      return { ok: false, error: `Workspace saved view "${viewId}" has unsupported kind "${String(raw.kind)}"` };
    }
  }

  const isArtifactView = normalizedKind === 'generative_artifact'
    || (normalizedKind === undefined && (
      raw.artifactId !== undefined
      || explicitSchemaVersion === WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION
    ));

  if (!isArtifactView) {
    for (const artifactOnlyKey of ['artifactId', 'entry', 'artifactPath', 'savedRevision', 'savedHash']) {
      if (raw[artifactOnlyKey] !== undefined && raw[artifactOnlyKey] !== null) {
        return {
          ok: false,
          error: `Workspace saved view "${viewId}" includes "${artifactOnlyKey}" without generative_artifact kind`,
        };
      }
    }
  }

  const title = cleanShortString(raw.title, 160);
  if (!title) {
    return { ok: false, error: `Workspace saved view "${viewId}" requires a safe non-empty title` };
  }

  let subtitle;
  if (raw.subtitle !== undefined && raw.subtitle !== null) {
    subtitle = cleanShortString(raw.subtitle, 240);
    if (!subtitle) return { ok: false, error: `Workspace saved view "${viewId}" has an invalid subtitle` };
  }

  let description;
  if (raw.description !== undefined && raw.description !== null) {
    description = cleanShortString(raw.description, 600, { allowMultiline: true });
    if (!description) return { ok: false, error: `Workspace saved view "${viewId}" has an invalid description` };
  }

  let badge;
  if (raw.badge !== undefined && raw.badge !== null) {
    badge = cleanShortString(raw.badge, 64);
    if (!badge) return { ok: false, error: `Workspace saved view "${viewId}" has an invalid badge` };
  }

  let span;
  if (raw.span !== undefined && raw.span !== null) {
    const cleanSpan = typeof raw.span === 'string' ? raw.span.trim() : '';
    if (!CARD_SPAN_SET.has(cleanSpan)) {
      return { ok: false, error: `Workspace saved view "${viewId}" has unsupported span "${String(raw.span)}"` };
    }
    span = cleanSpan;
  }

  let stageViewId;
  if (raw.stageViewId !== undefined && raw.stageViewId !== null) {
    const cleanStageView = typeof raw.stageViewId === 'string' ? raw.stageViewId.trim() : '';
    if (!cleanStageView || !REPORT_ID_RE.test(cleanStageView)) {
      return { ok: false, error: `Workspace saved view "${viewId}" has invalid stageViewId` };
    }
    stageViewId = cleanStageView;
  }

  let artifactId;
  let entry;
  let artifactPath;
  let savedRevision;
  let savedHash;
  if (isArtifactView) {
    const cleanArtifactId = normalizeConfinedArtifactId(
      typeof raw.artifactId === 'string' ? raw.artifactId.trim() : raw.artifactId,
    );
    if (!cleanArtifactId || SAVED_VIEW_RESERVED_ARTIFACT_SET.has(cleanArtifactId.toLowerCase())) {
      return {
        ok: false,
        error: `Workspace saved view "${viewId}" requires a valid non-reserved artifactId`,
      };
    }
    artifactId = cleanArtifactId;

    const cleanEntry = normalizeArtifactEntryPath(raw.entry);
    if (!cleanEntry) {
      return {
        ok: false,
        error: `Workspace saved view "${viewId}" requires a confined relative .html entry`,
      };
    }
    entry = cleanEntry;

    const expectedArtifactPath = `.phytory/artifacts/${artifactId}/${entry}`;
    if (raw.artifactPath !== undefined && raw.artifactPath !== null) {
      const cleanPath = typeof raw.artifactPath === 'string' ? raw.artifactPath.trim() : '';
      if (cleanPath !== expectedArtifactPath) {
        return {
          ok: false,
          error: `Workspace saved view "${viewId}" artifactPath must match "${expectedArtifactPath}"`,
        };
      }
    }
    artifactPath = expectedArtifactPath;

    if (raw.savedRevision !== undefined && raw.savedRevision !== null) {
      if (
        typeof raw.savedRevision !== 'number'
        || !Number.isInteger(raw.savedRevision)
        || raw.savedRevision < 1
        || raw.savedRevision > 1_000_000
      ) {
        return { ok: false, error: `Workspace saved view "${viewId}" has invalid savedRevision` };
      }
      savedRevision = raw.savedRevision;
    }

    if (raw.savedHash !== undefined && raw.savedHash !== null) {
      const cleanHash = cleanShortString(raw.savedHash, 128);
      if (!cleanHash || !SAVED_HASH_TOKEN_RE.test(cleanHash)) {
        return { ok: false, error: `Workspace saved view "${viewId}" has invalid savedHash` };
      }
      savedHash = cleanHash;
    }
  }

  const blocks = [];
  if (raw.blocks !== undefined && raw.blocks !== null) {
    if (!Array.isArray(raw.blocks) || raw.blocks.length > MAX_STAGE_BLOCKS) {
      return { ok: false, error: `Workspace saved view "${viewId}".blocks must be an array (<= ${MAX_STAGE_BLOCKS})` };
    }
    const seenIds = new Set();
    for (let idx = 0; idx < raw.blocks.length; idx += 1) {
      const check = validateStageBlock(raw.blocks[idx], idx);
      if (!check.ok) return { ok: false, error: `Workspace saved view "${viewId}": ${check.error}` };
      if (seenIds.has(check.block.id)) {
        return { ok: false, error: `Workspace saved view "${viewId}" has duplicate block id "${check.block.id}"` };
      }
      seenIds.add(check.block.id);
      blocks.push(check.block);
    }
  }

  const chartCheck = validateSafeChartPayload(raw.chart);
  if (!chartCheck.ok) return { ok: false, error: `Workspace saved view "${viewId}": ${chartCheck.error}` };

  const tableCheck = validateSafeTablePayload(raw.table);
  if (!tableCheck.ok) return { ok: false, error: `Workspace saved view "${viewId}": ${tableCheck.error}` };

  let isolatedPanelUrl;
  const rawPanelUrl = raw.isolatedPanelUrl !== undefined && raw.isolatedPanelUrl !== null
    ? raw.isolatedPanelUrl
    : raw.panelUrl;
  if (rawPanelUrl !== undefined && rawPanelUrl !== null) {
    isolatedPanelUrl = validateSafeRelativeUrl(rawPanelUrl);
    if (!isolatedPanelUrl) {
      return { ok: false, error: `Workspace saved view "${viewId}" has invalid isolatedPanelUrl` };
    }
  }

  if (!isArtifactView && blocks.length === 0 && !chartCheck.chart && !tableCheck.table && !isolatedPanelUrl) {
    return {
      ok: false,
      error: `Workspace saved view "${viewId}" requires at least one block, chart, table, or isolatedPanelUrl`,
    };
  }

  let provenance;
  if (raw.provenance !== undefined && raw.provenance !== null) {
    if (!isPlainObject(raw.provenance) || containsUnsafeHtmlOrScript(raw.provenance)) {
      return { ok: false, error: `Workspace saved view "${viewId}".provenance must be a safe plain object` };
    }
    provenance = raw.provenance;
  }

  let savedAt;
  if (raw.savedAt !== undefined && raw.savedAt !== null) {
    savedAt = cleanShortString(String(raw.savedAt), 64);
    if (!savedAt) return { ok: false, error: `Workspace saved view "${viewId}" has invalid savedAt` };
  }

  let updatedAt;
  if (raw.updatedAt !== undefined && raw.updatedAt !== null) {
    updatedAt = cleanShortString(String(raw.updatedAt), 64);
    if (!updatedAt) return { ok: false, error: `Workspace saved view "${viewId}" has invalid updatedAt` };
  }

  const effectiveSavedAt = savedAt ?? updatedAt;
  const resolvedSchemaVersion = explicitSchemaVersion
    ?? (isArtifactView ? WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION);

  return {
    ok: true,
    view: {
      schemaVersion: resolvedSchemaVersion,
      viewId,
      id: viewId,
      ...(isArtifactView
        ? {
            kind: 'generative_artifact',
            artifactId,
            entry,
            artifactPath,
            ...(savedRevision !== undefined ? { savedRevision } : {}),
            ...(savedHash ? { savedHash } : {}),
          }
        : normalizedKind
          ? { kind: normalizedKind }
          : {}),
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(description ? { description } : {}),
      ...(badge ? { badge } : {}),
      ...(span ? { span } : {}),
      ...(stageViewId ? { stageViewId } : {}),
      ...(blocks.length > 0 ? { blocks } : {}),
      ...(chartCheck.chart ? { chart: chartCheck.chart } : {}),
      ...(tableCheck.table ? { table: tableCheck.table } : {}),
      ...(isolatedPanelUrl ? { isolatedPanelUrl } : {}),
      ...(provenance ? { provenance } : {}),
      ...(effectiveSavedAt ? { savedAt: effectiveSavedAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      readOnly: true,
    },
  };
}
