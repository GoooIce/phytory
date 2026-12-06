/**
 * Report preset slugs, stage views, workspace stage orchestration config,
 * domain pack report presets, and workspace-local SQL report preset validators.
 */
import {
  BLOCK_ID_RE,
  CARD_SPAN_SET,
  COMPAT_SCHEMA_VERSION_SET,
  DEFAULT_REPORT_QUERY_ROWS,
  FILTER_KEY_RE,
  FORBIDDEN_DYNAMIC_KEYS,
  MAX_REPORT_QUERY_ROWS,
  MAX_STAGE_VIEWS,
  PACK_ID_RE,
  REPORT_ID_RE,
  REPORT_SLUG_RE,
  VARIABLE_NAME_RE,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  cleanShortString,
  containsUnsafeHtmlOrScript,
  hasUnsafeTree,
  isPlainObject,
  validateSafeRelativeUrl,
  validateWorkspaceRelativeReportPath,
} from './constants.mjs';
import {
  validateAnalysisIndexManifest,
  validateReportFilterDefs,
  validateReportSubscribesTo,
  validateVariableDictionary,
} from './filters-and-dictionary.mjs';
import { validateReadOnlyReportSql } from './sql.mjs';

const DOMAIN_PRESET_ALLOWED_KEYS = new Set([
  'id',
  'packId',
  'title',
  'description',
  'badge',
  'category',
  'span',
  'stageViewId',
  'subscribesTo',
  'mode',
  'endpoint',
  'method',
  'timeoutMs',
  'isolatedPanelUrl',
  'panelId',
  'workspaceSignals',
  'datasetRequirements',
  'requiredDatasets',
  'filters',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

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

/**
 * Validate a domain pack `workbenchExtensions.reportPresets[]` item.
 */
export function validateDomainReportPreset(preset, {
  packId = '',
  hasSidecar = true,
  requireDeclaredSidecar = false,
} = {}) {
  if (!isPlainObject(preset)) {
    return { ok: false, error: 'Domain report preset must be a JSON object' };
  }
  if (hasUnsafeTree(preset, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Domain report preset contains forbidden or unsafe keys' };
  }
  for (const key of Object.keys(preset)) {
    if (!DOMAIN_PRESET_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Domain report preset contains unsupported field "${key}"` };
    }
  }
  if (preset.readOnly === false || preset.writesTruth === true || preset.writesLedger === true) {
    return { ok: false, error: 'Domain report presets must be strictly read-only (readOnly: true)' };
  }

  const normalizedPackId = typeof packId === 'string' && packId.trim()
    ? packId.trim()
    : (typeof preset.packId === 'string' && preset.packId.trim() ? preset.packId.trim() : '');
  if (normalizedPackId && !PACK_ID_RE.test(normalizedPackId)) {
    return { ok: false, error: `Invalid packId "${normalizedPackId}"` };
  }
  if (
    typeof packId === 'string' && packId.trim()
    && typeof preset.packId === 'string' && preset.packId.trim()
    && packId.trim() !== preset.packId.trim()
  ) {
    return { ok: false, error: `Preset packId "${preset.packId}" does not match "${packId}"` };
  }

  const id = typeof preset.id === 'string' ? preset.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid domain report preset id "${String(preset.id)}"` };
  }
  const title = cleanShortString(preset.title, 160);
  if (!title) {
    return { ok: false, error: `Domain report preset "${id}" requires a safe non-empty title` };
  }

  let description;
  if (preset.description !== undefined) {
    description = cleanShortString(preset.description, 500, { allowMultiline: true });
    if (!description) {
      return { ok: false, error: `Domain report preset "${id}" has an invalid description` };
    }
  }
  let badge;
  if (preset.badge !== undefined) {
    badge = cleanShortString(preset.badge, 64);
    if (!badge) return { ok: false, error: `Domain report preset "${id}" has an invalid badge` };
  }
  let category;
  if (preset.category !== undefined) {
    category = cleanShortString(preset.category, 64);
    if (!category) return { ok: false, error: `Domain report preset "${id}" has an invalid category` };
  }
  let span;
  if (preset.span !== undefined) {
    const cleanSpan = typeof preset.span === 'string' ? preset.span.trim() : '';
    if (!CARD_SPAN_SET.has(cleanSpan)) {
      return { ok: false, error: `Domain report preset "${id}" has unsupported span "${String(preset.span)}"` };
    }
    span = cleanSpan;
  }
  let stageViewId;
  if (preset.stageViewId !== undefined) {
    const cleanView = typeof preset.stageViewId === 'string' ? preset.stageViewId.trim() : '';
    if (!cleanView || !REPORT_ID_RE.test(cleanView)) {
      return { ok: false, error: `Domain report preset "${id}" has invalid stageViewId` };
    }
    stageViewId = cleanView;
  }
  const subCheck = validateReportSubscribesTo(preset.subscribesTo);
  if (!subCheck.ok) {
    return { ok: false, error: `Domain report preset "${id}": ${subCheck.error}` };
  }

  let workspaceSignals;
  if (preset.workspaceSignals !== undefined) {
    if (!Array.isArray(preset.workspaceSignals) || preset.workspaceSignals.length > 32) {
      return { ok: false, error: `Domain report preset "${id}".workspaceSignals must be an array (<= 32)` };
    }
    workspaceSignals = [];
    for (const sig of preset.workspaceSignals) {
      const clean = cleanShortString(sig, 128);
      if (!clean) return { ok: false, error: `Domain report preset "${id}" has invalid workspaceSignal` };
      workspaceSignals.push(clean);
    }
  }

  const rawDatasetReqs = preset.datasetRequirements ?? preset.requiredDatasets;
  let datasetRequirements;
  if (rawDatasetReqs !== undefined) {
    if (!Array.isArray(rawDatasetReqs) || rawDatasetReqs.length > 16) {
      return { ok: false, error: `Domain report preset "${id}".datasetRequirements must be an array (<= 16)` };
    }
    datasetRequirements = [];
    for (const reqId of rawDatasetReqs) {
      const clean = cleanShortString(reqId, 128);
      if (!clean) return { ok: false, error: `Domain report preset "${id}" has invalid dataset requirement id` };
      datasetRequirements.push(clean);
    }
  }

  const filtersCheck = validateReportFilterDefs(preset.filters);
  if (!filtersCheck.ok) {
    return { ok: false, error: `Domain report preset "${id}": ${filtersCheck.error}` };
  }

  const inferredMode = typeof preset.mode === 'string' && preset.mode.trim()
    ? preset.mode.trim()
    : (preset.isolatedPanelUrl || preset.panelId ? 'isolated-panel' : 'sidecar');

  if (inferredMode !== 'sidecar' && inferredMode !== 'isolated-panel') {
    return { ok: false, error: `Domain report preset "${id}" has unsupported mode "${inferredMode}"` };
  }

  if (inferredMode === 'sidecar') {
    const endpoint = validateSafeRelativeUrl(preset.endpoint);
    if (!endpoint) {
      return {
        ok: false,
        error: `Domain report preset "${id}" sidecar endpoint must be a safe relative path starting with /`,
      };
    }
    if (requireDeclaredSidecar && !hasSidecar) {
      return {
        ok: false,
        error: `Domain report preset "${id}" uses sidecar mode, but manifest declares no sidecar`,
      };
    }
    const method = preset.method === undefined ? 'POST' : String(preset.method).toUpperCase();
    if (method !== 'GET' && method !== 'POST') {
      return { ok: false, error: `Domain report preset "${id}" sidecar method must be GET or POST` };
    }
    const timeoutMs = preset.timeoutMs === undefined
      ? 10_000
      : (Number.isInteger(preset.timeoutMs) && preset.timeoutMs >= 500 && preset.timeoutMs <= 30_000
        ? preset.timeoutMs
        : null);
    if (timeoutMs === null) {
      return { ok: false, error: `Domain report preset "${id}".timeoutMs must be an integer between 500 and 30000` };
    }
    return {
      ok: true,
      preset: {
        id,
        ...(normalizedPackId ? { packId: normalizedPackId } : {}),
        title,
        ...(description ? { description } : {}),
        ...(badge ? { badge } : {}),
        ...(category ? { category } : {}),
        ...(span ? { span } : {}),
        ...(stageViewId ? { stageViewId } : {}),
        ...(subCheck.subscribesTo ? { subscribesTo: subCheck.subscribesTo } : {}),
        mode: 'sidecar',
        endpoint,
        method,
        timeoutMs,
        ...(workspaceSignals ? { workspaceSignals } : {}),
        ...(datasetRequirements ? { datasetRequirements } : {}),
        filters: filtersCheck.filters,
        readOnly: true,
      },
    };
  }

  // isolated-panel mode
  const panelPrefix = normalizedPackId ? `/domain-packs/${normalizedPackId}/` : '/';
  let isolatedPanelUrl = null;
  if (preset.isolatedPanelUrl !== undefined) {
    isolatedPanelUrl = validateSafeRelativeUrl(preset.isolatedPanelUrl, { requiredPrefix: panelPrefix });
    if (!isolatedPanelUrl) {
      return {
        ok: false,
        error: `Domain report preset "${id}".isolatedPanelUrl must be a safe path under ${panelPrefix}`,
      };
    }
  }
  let panelId = null;
  if (preset.panelId !== undefined) {
    panelId = cleanShortString(preset.panelId, 64);
    if (!panelId || !REPORT_ID_RE.test(panelId)) {
      return { ok: false, error: `Domain report preset "${id}".panelId is invalid` };
    }
  }
  if (!isolatedPanelUrl && !panelId) {
    return {
      ok: false,
      error: `Domain report preset "${id}" in isolated-panel mode requires isolatedPanelUrl or panelId`,
    };
  }
  if (!isolatedPanelUrl && normalizedPackId && panelId) {
    isolatedPanelUrl = `/domain-packs/${normalizedPackId}/index.html`;
  }

  return {
    ok: true,
    preset: {
      id,
      ...(normalizedPackId ? { packId: normalizedPackId } : {}),
      title,
      ...(description ? { description } : {}),
      ...(badge ? { badge } : {}),
      ...(category ? { category } : {}),
      ...(span ? { span } : {}),
      ...(stageViewId ? { stageViewId } : {}),
      ...(subCheck.subscribesTo ? { subscribesTo: subCheck.subscribesTo } : {}),
      mode: 'isolated-panel',
      ...(isolatedPanelUrl ? { isolatedPanelUrl } : {}),
      ...(panelId ? { panelId } : {}),
      ...(workspaceSignals ? { workspaceSignals } : {}),
      ...(datasetRequirements ? { datasetRequirements } : {}),
      filters: filtersCheck.filters,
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
