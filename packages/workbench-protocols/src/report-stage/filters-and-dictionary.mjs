/**
 * Filter definitions/values, focus entity references, subscriptions, variable dictionaries,
 * semantic missing codes, and analysis index manifest validators.
 */
import {
  COMPAT_SCHEMA_VERSION_SET,
  FILTER_KEY_RE,
  FORBIDDEN_DYNAMIC_KEYS,
  MAX_REPORT_FILTERS,
  MAX_REPORT_QUERY_ROWS,
  MAX_VARIABLE_DICTIONARY_ENTRIES,
  REPORT_FILTER_TYPES,
  REPORT_ID_RE,
  STRICT_CONTROL_CHAR_RE,
  VARIABLE_NAME_RE,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  canonicalizeReportFilters,
  cleanShortString,
  containsUnsafeHtmlOrScript,
  hasUnsafeTree,
  isPlainObject,
  validateSafeWorkspaceRelativePath,
  validateWorkspaceRelativeReportPath,
} from './constants.mjs';

export const DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT = 200;
export const MAX_VARIABLE_DICTIONARY_SLICE_LIMIT = MAX_REPORT_QUERY_ROWS;

const FILTER_TYPE_SET = new Set(REPORT_FILTER_TYPES);
const VARIABLE_DATA_TYPE_SET = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'categorical',
  'ordinal',
  'date',
  'datetime',
  'id',
  'unknown',
]);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

const FILTER_DEF_ALLOWED_KEYS = new Set([
  'key',
  'label',
  'type',
  'required',
  'defaultValue',
  'options',
  'min',
  'max',
  'step',
  'maxItems',
  'maxLength',
  'placeholder',
  'description',
]);

const SUBSCRIBES_TO_ALLOWED_KEYS = new Set([
  'sharedFilters',
  'focusEntity',
  'focusEntityKey',
  'respectsSemanticMissing',
  'missingCodeColumns',
]);

const ANALYSIS_INDEX_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'indexPath',
  'path',
  'engine',
  'indexFingerprint',
  'fingerprint',
  'builtAt',
  'builderScript',
  'sourceFiles',
  'tables',
  'variableDictionaryPath',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const VARIABLE_DICT_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'version',
  'defaultMissingCodes',
  'variables',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const VARIABLE_ENTRY_ALLOWED_KEYS = new Set([
  'name',
  'label',
  'labelEn',
  'group',
  'form',
  'dataType',
  'unit',
  'description',
  'valueLabels',
  'missingCodes',
  'useDefaultMissingCodes',
  'table',
  'completeness',
]);

const VARIABLE_DICT_SLICE_ALLOWED_KEYS = new Set([
  'id',
  'title',
  'description',
  'version',
  'defaultMissingCodes',
  'variables',
  'totalCount',
  'totalVariables',
  'matchedVariables',
  'returnedVariables',
  'offset',
  'limit',
  'truncated',
  'hasMore',
  'groups',
]);

const VARIABLE_DICT_BLOCK_ALLOWED_KEYS = new Set([
  ...VARIABLE_DICT_SLICE_ALLOWED_KEYS,
  'useWorkspaceDictionary',
]);

const MISSING_CODE_DEF_ALLOWED_KEYS = new Set([
  'code',
  'label',
  'description',
  'category',
]);

export function validateFocusEntityObject(raw, { label = 'focusedEntity', allowNull = true } = {}) {
  if (raw === null) {
    return allowNull
      ? { ok: true, entity: null }
      : { ok: false, error: `${label} cannot be null` };
  }
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 4, maxNodes: 32, forbidDynamicKeys: true })) {
    return { ok: false, error: `${label} must be a safe plain object` };
  }
  for (const k of Object.keys(raw)) {
    if (k !== 'key' && k !== 'value' && k !== 'label') {
      return { ok: false, error: `${label} contains unsupported field "${k}"` };
    }
  }
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key || !FILTER_KEY_RE.test(key)) {
    return { ok: false, error: `${label}.key must match ${FILTER_KEY_RE.source}` };
  }
  let value;
  if (typeof raw.value === 'string') {
    value = cleanShortString(raw.value, 128);
  } else if (typeof raw.value === 'number' && Number.isFinite(raw.value)) {
    value = String(raw.value);
  }
  if (!value) {
    return { ok: false, error: `${label}.value must be a safe non-empty string or finite number` };
  }
  let entityLabel;
  if (raw.label !== undefined) {
    entityLabel = cleanShortString(raw.label, 160);
    if (!entityLabel) {
      return { ok: false, error: `${label}.label is invalid` };
    }
  }
  return {
    ok: true,
    entity: {
      key,
      value,
      ...(entityLabel ? { label: entityLabel } : {}),
    },
  };
}

export function validateSharedFilterValueLoose(key, val) {
  if (val === null) return { ok: true, value: null };
  if (typeof val === 'boolean') return { ok: true, value: val };
  if (typeof val === 'number' && Number.isFinite(val)) return { ok: true, value: val };
  if (typeof val === 'string') {
    if (val.length > 256 || STRICT_CONTROL_CHAR_RE.test(val) || containsUnsafeHtmlOrScript(val)) {
      return { ok: false, error: `Filter "${key}" contains unsafe or oversized string value` };
    }
    return { ok: true, value: val.trim() };
  }
  if (Array.isArray(val)) {
    if (val.length === 2 && typeof val[0] === 'number' && typeof val[1] === 'number') {
      if (!Number.isFinite(val[0]) || !Number.isFinite(val[1]) || val[0] > val[1]) {
        return { ok: false, error: `Range filter "${key}" bounds must be finite with min <= max` };
      }
      return { ok: true, value: { min: val[0], max: val[1] } };
    }
    if (val.length > 100) {
      return { ok: false, error: `Filter "${key}" array exceeds max 100 items` };
    }
    const out = [];
    const seen = new Set();
    for (const item of val) {
      if (typeof item !== 'string') {
        return { ok: false, error: `Filter "${key}" multiselect values must be strings` };
      }
      const clean = cleanShortString(item, 128);
      if (!clean) {
        return { ok: false, error: `Filter "${key}" contains unsafe string option` };
      }
      if (seen.has(clean)) {
        return { ok: false, error: `Filter "${key}" contains duplicate value "${clean}"` };
      }
      seen.add(clean);
      out.push(clean);
    }
    return { ok: true, value: out };
  }
  if (isPlainObject(val)) {
    for (const rk of Object.keys(val)) {
      if (rk !== 'min' && rk !== 'max') {
        return { ok: false, error: `Range filter "${key}" contains unsupported field "${rk}"` };
      }
    }
    const hasMin = val.min !== undefined && val.min !== null;
    const hasMax = val.max !== undefined && val.max !== null;
    if (!hasMin && !hasMax) {
      return { ok: false, error: `Range filter "${key}" must specify min and/or max` };
    }
    const out = {};
    if (hasMin) {
      if (typeof val.min !== 'number' || !Number.isFinite(val.min)) {
        return { ok: false, error: `Range filter "${key}".min must be a finite number` };
      }
      out.min = val.min;
    }
    if (hasMax) {
      if (typeof val.max !== 'number' || !Number.isFinite(val.max)) {
        return { ok: false, error: `Range filter "${key}".max must be a finite number` };
      }
      out.max = val.max;
    }
    if (out.min !== undefined && out.max !== undefined && out.min > out.max) {
      return { ok: false, error: `Range filter "${key}" min (${out.min}) cannot exceed max (${out.max})` };
    }
    return { ok: true, value: out };
  }
  return { ok: false, error: `Filter "${key}" has unsupported value type` };
}

export function validateSharedFiltersMap(rawFilters, { label = 'sharedFilters', filterDefs = null, partial = false } = {}) {
  if (!isPlainObject(rawFilters) || hasUnsafeTree(rawFilters, { maxDepth: 6, maxNodes: 512, forbidDynamicKeys: true })) {
    return { ok: false, error: `${label} must be a safe plain object` };
  }
  if (containsUnsafeHtmlOrScript(rawFilters)) {
    return { ok: false, error: `${label} contains unsafe HTML or script content` };
  }
  const entries = Object.entries(rawFilters);
  if (entries.length > MAX_REPORT_FILTERS) {
    return { ok: false, error: `${label} supports at most ${MAX_REPORT_FILTERS} filter entries` };
  }
  if (Array.isArray(filterDefs)) {
    const checked = validateReportFilterValues(filterDefs, rawFilters, { partial });
    if (!checked.ok) return { ok: false, error: checked.error };
    return { ok: true, filters: checked.values };
  }
  const normalized = {};
  for (const [k, v] of entries) {
    if (!FILTER_KEY_RE.test(k)) {
      return { ok: false, error: `Invalid filter key "${k}" in ${label}` };
    }
    const valCheck = validateSharedFilterValueLoose(k, v);
    if (!valCheck.ok) return { ok: false, error: valCheck.error };
    normalized[k] = valCheck.value;
  }
  return { ok: true, filters: normalized };
}

export function validateReportSubscribesTo(raw) {
  if (raw === undefined || raw === null) {
    return { ok: true, subscribesTo: undefined };
  }
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 256, forbidDynamicKeys: true })) {
    return { ok: false, error: 'subscribesTo must be a safe plain object' };
  }
  for (const k of Object.keys(raw)) {
    if (!SUBSCRIBES_TO_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `subscribesTo contains unsupported field "${k}"` };
    }
  }
  const out = {};
  if (raw.sharedFilters !== undefined) {
    if (!Array.isArray(raw.sharedFilters) || raw.sharedFilters.length > MAX_REPORT_FILTERS) {
      return { ok: false, error: `subscribesTo.sharedFilters must be an array (<= ${MAX_REPORT_FILTERS})` };
    }
    const keys = [];
    const seen = new Set();
    for (const item of raw.sharedFilters) {
      const clean = typeof item === 'string' ? item.trim() : '';
      if (!clean || !FILTER_KEY_RE.test(clean)) {
        return { ok: false, error: `subscribesTo.sharedFilters contains invalid key "${String(item)}"` };
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        keys.push(clean);
      }
    }
    out.sharedFilters = keys;
  }
  if (raw.focusEntity !== undefined) {
    if (typeof raw.focusEntity !== 'boolean') {
      return { ok: false, error: 'subscribesTo.focusEntity must be a boolean' };
    }
    out.focusEntity = raw.focusEntity;
  }
  if (raw.focusEntityKey !== undefined) {
    const cleanKey = typeof raw.focusEntityKey === 'string' ? raw.focusEntityKey.trim() : '';
    if (!cleanKey || !FILTER_KEY_RE.test(cleanKey)) {
      return { ok: false, error: `subscribesTo.focusEntityKey "${String(raw.focusEntityKey)}" is invalid` };
    }
    out.focusEntityKey = cleanKey;
    if (out.focusEntity === undefined) out.focusEntity = true;
  }
  if (raw.respectsSemanticMissing !== undefined) {
    if (typeof raw.respectsSemanticMissing !== 'boolean') {
      return { ok: false, error: 'subscribesTo.respectsSemanticMissing must be a boolean' };
    }
    out.respectsSemanticMissing = raw.respectsSemanticMissing;
  } else {
    out.respectsSemanticMissing = true;
  }
  if (raw.missingCodeColumns !== undefined) {
    if (!Array.isArray(raw.missingCodeColumns) || raw.missingCodeColumns.length > 64) {
      return { ok: false, error: 'subscribesTo.missingCodeColumns must be an array (<= 64)' };
    }
    const cols = [];
    const seen = new Set();
    for (const col of raw.missingCodeColumns) {
      const cleanCol = typeof col === 'string' ? col.trim() : '';
      if (!cleanCol || !VARIABLE_NAME_RE.test(cleanCol)) {
        return { ok: false, error: `subscribesTo.missingCodeColumns contains invalid column "${String(col)}"` };
      }
      if (!seen.has(cleanCol)) {
        seen.add(cleanCol);
        cols.push(cleanCol);
      }
    }
    out.missingCodeColumns = cols;
  }
  return { ok: true, subscribesTo: out };
}

function validateSemanticMissingCodeEntry(raw, label) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { ok: false, error: `${label} must be a finite number` };
    }
    return { ok: true, entry: { code: raw } };
  }
  if (typeof raw === 'string') {
    const clean = cleanShortString(raw, 64);
    if (!clean) return { ok: false, error: `${label} string code is invalid` };
    return { ok: true, entry: { code: clean } };
  }
  if (isPlainObject(raw)) {
    if (hasUnsafeTree(raw, { maxDepth: 4, maxNodes: 32, forbidDynamicKeys: true })) {
      return { ok: false, error: `${label} contains unsafe keys` };
    }
    for (const k of Object.keys(raw)) {
      if (!MISSING_CODE_DEF_ALLOWED_KEYS.has(k)) {
        return { ok: false, error: `${label} contains unsupported field "${k}"` };
      }
    }
    let code;
    if (typeof raw.code === 'number' && Number.isFinite(raw.code)) {
      code = raw.code;
    } else if (typeof raw.code === 'string') {
      code = cleanShortString(raw.code, 64);
    }
    if (code === undefined || code === null) {
      return { ok: false, error: `${label}.code must be a finite number or safe non-empty string` };
    }
    const out = { code };
    if (raw.label !== undefined) {
      const cleanLabel = cleanShortString(raw.label, 120);
      if (!cleanLabel) return { ok: false, error: `${label}.label is invalid` };
      out.label = cleanLabel;
    }
    if (raw.description !== undefined) {
      const desc = cleanShortString(raw.description, 240);
      if (!desc) return { ok: false, error: `${label}.description is invalid` };
      out.description = desc;
    }
    if (raw.category !== undefined) {
      const cat = cleanShortString(raw.category, 64);
      if (!cat) return { ok: false, error: `${label}.category is invalid` };
      out.category = cat;
    }
    return { ok: true, entry: out };
  }
  return { ok: false, error: `${label} must be a finite number, string, or { code, label? } object` };
}

export function validateMissingCodesList(rawList, label) {
  if (rawList === undefined || rawList === null) return { ok: true, codes: [] };
  if (!Array.isArray(rawList) || rawList.length > 64) {
    return { ok: false, error: `${label} must be an array (<= 64)` };
  }
  const codes = [];
  const seen = new Set();
  for (let i = 0; i < rawList.length; i += 1) {
    const check = validateSemanticMissingCodeEntry(rawList[i], `${label}[${i}]`);
    if (!check.ok) return { ok: false, error: check.error };
    const dedupeKey = `${typeof check.entry.code}:${String(check.entry.code)}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      codes.push(check.entry);
    }
  }
  return { ok: true, codes };
}

export function validateVariableDictionaryEntry(raw, index) {
  const labelPrefix = `variables[${index}]`;
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 600, forbidDynamicKeys: true })) {
    return { ok: false, error: `${labelPrefix} must be a safe plain object` };
  }
  for (const k of Object.keys(raw)) {
    if (!VARIABLE_ENTRY_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `${labelPrefix} contains unsupported field "${k}"` };
    }
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || !VARIABLE_NAME_RE.test(name)) {
    return { ok: false, error: `${labelPrefix}.name "${String(raw.name)}" is invalid` };
  }
  const label = cleanShortString(raw.label ?? name, 200);
  if (!label) {
    return { ok: false, error: `${labelPrefix} ("${name}") has invalid label` };
  }
  const out = { name, label };
  if (raw.labelEn !== undefined && raw.labelEn !== null && raw.labelEn !== '') {
    const labelEn = cleanShortString(raw.labelEn, 200);
    if (!labelEn) return { ok: false, error: `${labelPrefix} ("${name}").labelEn is invalid` };
    out.labelEn = labelEn;
  }
  if (raw.group !== undefined && raw.group !== null && raw.group !== '') {
    const group = cleanShortString(raw.group, 120);
    if (!group) return { ok: false, error: `${labelPrefix} ("${name}").group is invalid` };
    out.group = group;
  }
  if (raw.form !== undefined && raw.form !== null && raw.form !== '') {
    const form = cleanShortString(raw.form, 120);
    if (!form) return { ok: false, error: `${labelPrefix} ("${name}").form is invalid` };
    out.form = form;
  }
  if (raw.dataType !== undefined && raw.dataType !== null) {
    const dt = typeof raw.dataType === 'string' ? raw.dataType.trim().toLowerCase() : '';
    if (!VARIABLE_DATA_TYPE_SET.has(dt)) {
      return { ok: false, error: `${labelPrefix} ("${name}").dataType "${String(raw.dataType)}" is unsupported` };
    }
    out.dataType = dt;
  }
  if (raw.unit !== undefined && raw.unit !== null && raw.unit !== '') {
    const unit = cleanShortString(raw.unit, 64);
    if (!unit) return { ok: false, error: `${labelPrefix} ("${name}").unit is invalid` };
    out.unit = unit;
  }
  if (raw.description !== undefined && raw.description !== null && raw.description !== '') {
    const desc = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!desc) return { ok: false, error: `${labelPrefix} ("${name}").description is invalid` };
    out.description = desc;
  }
  if (raw.table !== undefined && raw.table !== null && raw.table !== '') {
    const tbl = typeof raw.table === 'string' ? raw.table.trim() : '';
    if (!tbl || !VARIABLE_NAME_RE.test(tbl)) {
      return { ok: false, error: `${labelPrefix} ("${name}").table is invalid` };
    }
    out.table = tbl;
  }
  if (raw.valueLabels !== undefined && raw.valueLabels !== null) {
    if (!isPlainObject(raw.valueLabels)) {
      return { ok: false, error: `${labelPrefix} ("${name}").valueLabels must be a plain object` };
    }
    const entries = Object.entries(raw.valueLabels);
    if (entries.length > 256) {
      return { ok: false, error: `${labelPrefix} ("${name}").valueLabels exceeds max 256 entries` };
    }
    const cleanLabels = {};
    for (const [vk, vv] of entries) {
      const cleanKey = cleanShortString(vk, 64);
      const cleanVal = cleanShortString(typeof vv === 'number' && Number.isFinite(vv) ? String(vv) : vv, 200);
      if (!cleanKey || !cleanVal) {
        return { ok: false, error: `${labelPrefix} ("${name}").valueLabels contains invalid key/value` };
      }
      cleanLabels[cleanKey] = cleanVal;
    }
    out.valueLabels = cleanLabels;
  }
  if (raw.missingCodes !== undefined) {
    const mcCheck = validateMissingCodesList(raw.missingCodes, `${labelPrefix} ("${name}").missingCodes`);
    if (!mcCheck.ok) return { ok: false, error: mcCheck.error };
    out.missingCodes = mcCheck.codes;
  }
  if (raw.useDefaultMissingCodes !== undefined) {
    if (typeof raw.useDefaultMissingCodes !== 'boolean') {
      return { ok: false, error: `${labelPrefix} ("${name}").useDefaultMissingCodes must be a boolean` };
    }
    out.useDefaultMissingCodes = raw.useDefaultMissingCodes;
  }
  if (raw.completeness !== undefined && raw.completeness !== null) {
    if (
      typeof raw.completeness !== 'number'
      || !Number.isFinite(raw.completeness)
      || raw.completeness < 0
      || raw.completeness > 1
    ) {
      return { ok: false, error: `${labelPrefix} ("${name}").completeness must be a finite number between 0 and 1` };
    }
    out.completeness = raw.completeness;
  }
  return { ok: true, entry: out };
}

/**
 * Validate a domain-neutral Variable Dictionary with value labels and Semantic Missing Codes (ADR-0020).
 */
export function validateVariableDictionary(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Variable dictionary must be a JSON object' };
  }
  for (const k of Object.getOwnPropertyNames(raw)) {
    if (k === '__proto__' || k === 'prototype' || k === 'constructor' || FORBIDDEN_DYNAMIC_KEYS.has(k)) {
      return { ok: false, error: 'Variable dictionary contains forbidden keys' };
    }
    if (!VARIABLE_DICT_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Variable dictionary contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Variable dictionary must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported variable dictionary schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  const id = raw.id !== undefined ? (typeof raw.id === 'string' ? raw.id.trim() : '') : 'default';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid variable dictionary id "${String(raw.id)}"` };
  }
  const title = raw.title !== undefined ? cleanShortString(raw.title, 160) : id;
  if (!title) {
    return { ok: false, error: `Variable dictionary "${id}" has invalid title` };
  }
  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!description) return { ok: false, error: `Variable dictionary "${id}" has invalid description` };
  }
  let version;
  if (raw.version !== undefined) {
    version = cleanShortString(String(raw.version), 64);
    if (!version) return { ok: false, error: `Variable dictionary "${id}" has invalid version` };
  }
  const defaultMcCheck = validateMissingCodesList(raw.defaultMissingCodes, 'defaultMissingCodes');
  if (!defaultMcCheck.ok) return { ok: false, error: defaultMcCheck.error };

  if (!Array.isArray(raw.variables)) {
    return { ok: false, error: 'Variable dictionary requires a variables array' };
  }
  if (raw.variables.length > MAX_VARIABLE_DICTIONARY_ENTRIES) {
    return { ok: false, error: `Variable dictionary exceeds max ${MAX_VARIABLE_DICTIONARY_ENTRIES} variables` };
  }
  const variables = [];
  const seenNames = new Set();
  for (let i = 0; i < raw.variables.length; i += 1) {
    const entryCheck = validateVariableDictionaryEntry(raw.variables[i], i);
    if (!entryCheck.ok) return { ok: false, error: entryCheck.error };
    const lowerName = entryCheck.entry.name.toLowerCase();
    if (seenNames.has(lowerName)) {
      return { ok: false, error: `Duplicate variable name "${entryCheck.entry.name}" in variable dictionary` };
    }
    seenNames.add(lowerName);
    variables.push(entryCheck.entry);
  }
  return {
    ok: true,
    dictionary: {
      schemaVersion: raw.schemaVersion ? raw.schemaVersion.trim() : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id,
      title,
      ...(description ? { description } : {}),
      ...(version ? { version } : {}),
      defaultMissingCodes: defaultMcCheck.codes,
      variables,
      readOnly: true,
    },
  };
}

/**
 * Resolve effective SemanticMissingCodeDef objects (code + optional label/description/category)
 * for a Variable Dictionary entry, placing variable-specific codes ahead of inherited defaults.
 */
export function resolveVariableMissingCodeDefs(entry, defaultMissingCodes = []) {
  if (!isPlainObject(entry)) return [];
  const defaults = Array.isArray(defaultMissingCodes) ? defaultMissingCodes : [];
  const explicit = Array.isArray(entry.missingCodes) ? entry.missingCodes : [];
  const includeDefaults = entry.useDefaultMissingCodes !== undefined
    ? entry.useDefaultMissingCodes
    : (
        explicit.length === 0
        && entry.dataType !== 'id'
        && entry.dataType !== 'boolean'
        && entry.dataType !== 'date'
        && entry.dataType !== 'datetime'
      );
  const combined = [...explicit, ...(includeDefaults ? defaults : [])];
  const out = [];
  const seen = new Set();
  for (const item of combined) {
    const check = validateSemanticMissingCodeEntry(item, 'missingCode');
    if (!check.ok) continue;
    const key = `${typeof check.entry.code}:${String(check.entry.code)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(check.entry);
    }
  }
  return out;
}

/**
 * Resolve effective semantic missing code primitives for a given column name from a Variable Dictionary.
 */
export function resolveVariableMissingCodes(dictionary, columnName) {
  if (!dictionary || typeof columnName !== 'string' || !columnName.trim()) return [];
  const target = columnName.trim().toLowerCase();
  const vars = Array.isArray(dictionary.variables) ? dictionary.variables : [];
  const found = vars.find((v) => typeof v?.name === 'string' && v.name.toLowerCase() === target);
  if (!found) return [];
  return resolveVariableMissingCodeDefs(found, dictionary.defaultMissingCodes).map((def) => def.code);
}

/**
 * Canonical Variable Dictionary entry predicate shared across host `/list` slicing and client search.
 * Matches name, zh/en labels, group/form, description, valueLabels, and resolvedMissingCodes codes/labels.
 */
export function matchesVariableDictionaryQuery(
  entry,
  { query = '', group = '', defaultMissingCodes = [] } = {},
) {
  if (!isPlainObject(entry) || typeof entry.name !== 'string') return false;
  const grp = typeof group === 'string' ? group.trim().toLowerCase() : '';
  if (grp) {
    const entryGroup = String(entry.group || entry.form || '').trim().toLowerCase();
    if (entryGroup !== grp) return false;
  }
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!q) return true;
  if (entry.name.toLowerCase().includes(q)) return true;
  if (typeof entry.label === 'string' && entry.label.toLowerCase().includes(q)) return true;
  if (typeof entry.labelEn === 'string' && entry.labelEn.toLowerCase().includes(q)) return true;
  if (typeof entry.group === 'string' && entry.group.toLowerCase().includes(q)) return true;
  if (typeof entry.form === 'string' && entry.form.toLowerCase().includes(q)) return true;
  if (typeof entry.description === 'string' && entry.description.toLowerCase().includes(q)) return true;
  if (isPlainObject(entry.valueLabels)) {
    for (const [k, val] of Object.entries(entry.valueLabels)) {
      if (k.toLowerCase().includes(q) || String(val).toLowerCase().includes(q)) return true;
    }
  }
  const resolvedMissing = Array.isArray(entry.resolvedMissingCodes)
    ? entry.resolvedMissingCodes
    : resolveVariableMissingCodeDefs(entry, defaultMissingCodes);
  for (const mc of resolvedMissing) {
    if (!isPlainObject(mc)) continue;
    if (String(mc.code).toLowerCase().includes(q)) return true;
    if (typeof mc.label === 'string' && mc.label.toLowerCase().includes(q)) return true;
  }
  return false;
}

/**
 * Filter Variable Dictionary entries using the canonical query & group matcher.
 */
export function filterVariableDictionaryEntries(
  entries,
  { query = '', group = '', defaultMissingCodes = [] } = {},
) {
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry) => matchesVariableDictionaryQuery(entry, { query, group, defaultMissingCodes }));
}

/**
 * Canonical paginated search/slice over a Variable Dictionary (shared between host `/list` and tests).
 */
export function sliceVariableDictionary(
  dict,
  { query = '', group = '', offset = 0, limit = DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT } = {},
) {
  if (!isPlainObject(dict) || !Array.isArray(dict.variables)) return null;
  const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  const safeLimit = Number.isInteger(limit) && limit >= 1
    ? Math.min(limit, MAX_VARIABLE_DICTIONARY_SLICE_LIMIT)
    : DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT;

  const allGroups = [
    ...new Set(
      dict.variables
        .map((v) => (typeof v?.group === 'string' && v.group.trim() ? v.group.trim() : (typeof v?.form === 'string' && v.form.trim() ? v.form.trim() : '')))
        .filter((g) => g.length > 0),
    ),
  ].sort();

  const defaultMissingCodes = Array.isArray(dict.defaultMissingCodes) ? dict.defaultMissingCodes : [];
  const filtered = filterVariableDictionaryEntries(dict.variables, {
    query,
    group,
    defaultMissingCodes,
  });

  const sliced = filtered.slice(safeOffset, safeOffset + safeLimit);
  const hasMore = safeOffset + sliced.length < filtered.length;
  return {
    id: dict.id,
    title: dict.title,
    ...(dict.description ? { description: dict.description } : {}),
    ...(dict.version ? { version: dict.version } : {}),
    totalVariables: dict.variables.length,
    matchedVariables: filtered.length,
    returnedVariables: sliced.length,
    offset: safeOffset,
    limit: safeLimit,
    truncated: hasMore,
    hasMore,
    defaultMissingCodes,
    groups: allGroups,
    variables: sliced,
  };
}

/**
 * Fail-closed validator/normalizer shared by Variable Dictionary `/list` slices and
 * `variable_dictionary` stage blocks.
 */
export function validateVariableDictionarySlicePayload(
  raw,
  {
    label = 'variableDictionary',
    requireIdAndTitle = true,
    allowUseWorkspaceDictionary = false,
    maxVariables = MAX_VARIABLE_DICTIONARY_SLICE_LIMIT,
  } = {},
) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { forbidDynamicKeys: true })) {
    return { ok: false, error: `${label} must be a safe plain object` };
  }
  if (containsUnsafeHtmlOrScript(raw)) {
    return { ok: false, error: `${label} contains disallowed raw HTML or script content` };
  }
  const allowedKeys = allowUseWorkspaceDictionary
    ? VARIABLE_DICT_BLOCK_ALLOWED_KEYS
    : VARIABLE_DICT_SLICE_ALLOWED_KEYS;
  for (const k of Object.keys(raw)) {
    if (!allowedKeys.has(k)) {
      return { ok: false, error: `${label} contains unsupported field "${k}"` };
    }
  }

  let useWorkspaceDictionary;
  if (raw.useWorkspaceDictionary !== undefined) {
    if (typeof raw.useWorkspaceDictionary !== 'boolean') {
      return { ok: false, error: `${label}.useWorkspaceDictionary must be a boolean` };
    }
    useWorkspaceDictionary = raw.useWorkspaceDictionary;
  }

  let id;
  if (raw.id !== undefined) {
    const cleanId = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!cleanId || !REPORT_ID_RE.test(cleanId)) {
      return { ok: false, error: `${label}.id "${String(raw.id)}" is invalid` };
    }
    id = cleanId;
  } else if (requireIdAndTitle) {
    return { ok: false, error: `${label}.id is required` };
  }

  let title;
  if (raw.title !== undefined) {
    title = cleanShortString(raw.title, 160);
    if (!title) {
      return { ok: false, error: `${label}.title is invalid` };
    }
  } else if (requireIdAndTitle) {
    return { ok: false, error: `${label}.title is required` };
  }

  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!description) {
      return { ok: false, error: `${label}.description is invalid` };
    }
  }

  let version;
  if (raw.version !== undefined) {
    if (typeof raw.version !== 'string' && !(typeof raw.version === 'number' && Number.isFinite(raw.version))) {
      return { ok: false, error: `${label}.version must be a string or finite number` };
    }
    version = cleanShortString(String(raw.version), 64);
    if (!version) {
      return { ok: false, error: `${label}.version is invalid` };
    }
  }

  const defaultMcCheck = validateMissingCodesList(raw.defaultMissingCodes, `${label}.defaultMissingCodes`);
  if (!defaultMcCheck.ok) {
    return { ok: false, error: defaultMcCheck.error };
  }

  const rawVariables = raw.variables === undefined && useWorkspaceDictionary === true ? [] : raw.variables;
  const safeMaxVars = Number.isInteger(maxVariables) && maxVariables >= 1
    ? Math.min(maxVariables, MAX_VARIABLE_DICTIONARY_ENTRIES)
    : MAX_VARIABLE_DICTIONARY_SLICE_LIMIT;
  if (!Array.isArray(rawVariables) || rawVariables.length > safeMaxVars) {
    return { ok: false, error: `${label}.variables must be an array (<= ${safeMaxVars})` };
  }
  const variables = [];
  for (let i = 0; i < rawVariables.length; i += 1) {
    const check = validateVariableDictionaryEntry(rawVariables[i], i);
    if (!check.ok) {
      return { ok: false, error: `${label}: ${check.error}` };
    }
    variables.push(check.entry);
  }

  let totalCount;
  if (raw.totalCount !== undefined) {
    if (!Number.isInteger(raw.totalCount) || raw.totalCount < 0) {
      return { ok: false, error: `${label}.totalCount must be a non-negative integer` };
    }
    totalCount = raw.totalCount;
  }

  let totalVariablesRaw;
  if (raw.totalVariables !== undefined) {
    if (!Number.isInteger(raw.totalVariables) || raw.totalVariables < 0) {
      return { ok: false, error: `${label}.totalVariables must be a non-negative integer` };
    }
    totalVariablesRaw = raw.totalVariables;
  }

  if (totalCount !== undefined && totalVariablesRaw !== undefined && totalCount !== totalVariablesRaw) {
    return { ok: false, error: `${label}.totalCount (${totalCount}) must match totalVariables (${totalVariablesRaw})` };
  }

  let matchedVariablesRaw;
  if (raw.matchedVariables !== undefined) {
    if (!Number.isInteger(raw.matchedVariables) || raw.matchedVariables < 0) {
      return { ok: false, error: `${label}.matchedVariables must be a non-negative integer` };
    }
    matchedVariablesRaw = raw.matchedVariables;
  }

  let returnedVariablesRaw;
  if (raw.returnedVariables !== undefined) {
    if (!Number.isInteger(raw.returnedVariables) || raw.returnedVariables < 0) {
      return { ok: false, error: `${label}.returnedVariables must be a non-negative integer` };
    }
    returnedVariablesRaw = raw.returnedVariables;
  }

  let offsetRaw;
  if (raw.offset !== undefined) {
    if (!Number.isInteger(raw.offset) || raw.offset < 0) {
      return { ok: false, error: `${label}.offset must be a non-negative integer` };
    }
    offsetRaw = raw.offset;
  }

  let limitRaw;
  if (raw.limit !== undefined) {
    if (!Number.isInteger(raw.limit) || raw.limit < 1) {
      return { ok: false, error: `${label}.limit must be a positive integer` };
    }
    limitRaw = raw.limit;
  }

  if (raw.truncated !== undefined && typeof raw.truncated !== 'boolean') {
    return { ok: false, error: `${label}.truncated must be a boolean` };
  }
  if (raw.hasMore !== undefined && typeof raw.hasMore !== 'boolean') {
    return { ok: false, error: `${label}.hasMore must be a boolean` };
  }

  let groups;
  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups) || raw.groups.length > 128) {
      return { ok: false, error: `${label}.groups must be an array (<= 128)` };
    }
    groups = [];
    const seenGroups = new Set();
    for (let i = 0; i < raw.groups.length; i += 1) {
      const clean = cleanShortString(raw.groups[i], 120);
      if (!clean) {
        return { ok: false, error: `${label}.groups[${i}] is invalid` };
      }
      if (!seenGroups.has(clean)) {
        seenGroups.add(clean);
        groups.push(clean);
      }
    }
  } else {
    groups = [
      ...new Set(
        variables
          .map((v) => v.group || v.form || '')
          .filter((g) => g.length > 0),
      ),
    ].sort();
  }

  const totalVariables = totalVariablesRaw ?? totalCount ?? variables.length;
  const matchedVariables = matchedVariablesRaw ?? variables.length;
  const returnedVariables = returnedVariablesRaw ?? variables.length;
  const offset = offsetRaw ?? 0;
  const limit = limitRaw ?? Math.max(variables.length, DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT);
  const truncated = raw.truncated === true || offset + variables.length < matchedVariables;
  const hasMore = raw.hasMore === true || truncated;

  return {
    ok: true,
    slice: {
      ...(id ? { id } : {}),
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(version ? { version } : {}),
      ...(useWorkspaceDictionary !== undefined ? { useWorkspaceDictionary } : {}),
      totalVariables,
      matchedVariables,
      returnedVariables,
      offset,
      limit,
      truncated,
      hasMore,
      defaultMissingCodes: defaultMcCheck.codes,
      groups,
      variables,
    },
  };
}

/**
 * Fail-closed normalizer for host `/list` VariableDictionarySlice payloads.
 */
export function normalizeVariableDictionarySlice(raw, options = {}) {
  const checked = validateVariableDictionarySlicePayload(raw, {
    label: 'variableDictionary',
    requireIdAndTitle: true,
    allowUseWorkspaceDictionary: false,
    maxVariables: options?.maxVariables ?? MAX_VARIABLE_DICTIONARY_SLICE_LIMIT,
  });
  return checked.ok ? checked.slice : null;
}

/**
 * Validate an explicit read-only Analysis Index manifest (ADR-0020).
 */
export function validateAnalysisIndexManifest(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 8, maxNodes: 4000, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Analysis index manifest must be a safe JSON object' };
  }
  for (const k of Object.keys(raw)) {
    if (!ANALYSIS_INDEX_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Analysis index manifest contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Analysis index manifest must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported analysis index schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  const id = raw.id !== undefined ? (typeof raw.id === 'string' ? raw.id.trim() : '') : 'default';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid analysis index id "${String(raw.id)}"` };
  }
  const rawIndexPath = raw.indexPath ?? raw.path;
  const pathCheck = validateWorkspaceRelativeReportPath(rawIndexPath);
  if (!pathCheck.ok) {
    return { ok: false, error: `Analysis index "${id}": ${pathCheck.error}` };
  }
  if (raw.engine !== undefined && raw.engine !== pathCheck.engine) {
    return { ok: false, error: `Analysis index "${id}": engine "${String(raw.engine)}" does not match indexPath (${pathCheck.engine})` };
  }
  const rawFp = raw.indexFingerprint ?? raw.fingerprint;
  const indexFingerprint = cleanShortString(rawFp, 160);
  if (!indexFingerprint) {
    return { ok: false, error: `Analysis index "${id}" requires a safe non-empty indexFingerprint` };
  }
  let title;
  if (raw.title !== undefined) {
    title = cleanShortString(raw.title, 160);
    if (!title) return { ok: false, error: `Analysis index "${id}" has invalid title` };
  }
  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!description) return { ok: false, error: `Analysis index "${id}" has invalid description` };
  }
  let builtAt;
  if (raw.builtAt !== undefined) {
    builtAt = cleanShortString(raw.builtAt, 64);
    if (!builtAt) return { ok: false, error: `Analysis index "${id}" has invalid builtAt` };
  }
  let builderScript;
  if (raw.builderScript !== undefined) {
    const bsCheck = validateSafeWorkspaceRelativePath(raw.builderScript, { label: 'builderScript' });
    if (!bsCheck.ok) return { ok: false, error: `Analysis index "${id}": ${bsCheck.error}` };
    builderScript = bsCheck.path;
  }
  let variableDictionaryPath;
  if (raw.variableDictionaryPath !== undefined) {
    const vdCheck = validateSafeWorkspaceRelativePath(raw.variableDictionaryPath, {
      label: 'variableDictionaryPath',
      allowedExtensions: ['.json'],
    });
    if (!vdCheck.ok) return { ok: false, error: `Analysis index "${id}": ${vdCheck.error}` };
    variableDictionaryPath = vdCheck.path;
  }

  let sourceFiles;
  if (raw.sourceFiles !== undefined) {
    if (!Array.isArray(raw.sourceFiles) || raw.sourceFiles.length > 128) {
      return { ok: false, error: `Analysis index "${id}".sourceFiles must be an array (<= 128)` };
    }
    sourceFiles = [];
    for (let i = 0; i < raw.sourceFiles.length; i += 1) {
      const sf = raw.sourceFiles[i];
      if (!isPlainObject(sf)) {
        return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}] must be a plain object` };
      }
      for (const sk of Object.keys(sf)) {
        if (!['path', 'sha256', 'fingerprint', 'sizeBytes', 'mtimeMs', 'role'].includes(sk)) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}] has unsupported field "${sk}"` };
        }
      }
      const spCheck = validateSafeWorkspaceRelativePath(sf.path, { label: `sourceFiles[${i}].path` });
      if (!spCheck.ok) return { ok: false, error: `Analysis index "${id}": ${spCheck.error}` };
      const entry = { path: spCheck.path };
      if (sf.sha256 !== undefined) {
        const hex = typeof sf.sha256 === 'string' ? sf.sha256.trim().toLowerCase() : '';
        if (!SHA256_HEX_RE.test(hex)) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].sha256 must be a 64-char hex digest` };
        }
        entry.sha256 = hex;
      }
      if (sf.fingerprint !== undefined) {
        const fp = cleanShortString(sf.fingerprint, 128);
        if (!fp) return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].fingerprint is invalid` };
        entry.fingerprint = fp;
      }
      if (sf.sizeBytes !== undefined) {
        if (!Number.isInteger(sf.sizeBytes) || sf.sizeBytes < 0) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].sizeBytes must be a non-negative integer` };
        }
        entry.sizeBytes = sf.sizeBytes;
      }
      if (sf.mtimeMs !== undefined) {
        if (typeof sf.mtimeMs !== 'number' || !Number.isFinite(sf.mtimeMs) || sf.mtimeMs < 0) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].mtimeMs must be a non-negative finite number` };
        }
        entry.mtimeMs = sf.mtimeMs;
      }
      if (sf.role !== undefined) {
        const role = cleanShortString(sf.role, 64);
        if (!role) return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].role is invalid` };
        entry.role = role;
      }
      sourceFiles.push(entry);
    }
  }

  let tables;
  if (raw.tables !== undefined) {
    if (!Array.isArray(raw.tables) || raw.tables.length > 128) {
      return { ok: false, error: `Analysis index "${id}".tables must be an array (<= 128)` };
    }
    tables = [];
    const seenTables = new Set();
    for (let i = 0; i < raw.tables.length; i += 1) {
      const t = raw.tables[i];
      if (typeof t === 'string') {
        const name = t.trim();
        if (!name || !VARIABLE_NAME_RE.test(name)) {
          return { ok: false, error: `Analysis index "${id}".tables[${i}] invalid table name` };
        }
        if (!seenTables.has(name)) {
          seenTables.add(name);
          tables.push({ name, kind: 'table' });
        }
      } else if (isPlainObject(t)) {
        for (const tk of Object.keys(t)) {
          if (!['name', 'kind', 'description', 'rowCount', 'primaryKey'].includes(tk)) {
            return { ok: false, error: `Analysis index "${id}".tables[${i}] has unsupported field "${tk}"` };
          }
        }
        const name = typeof t.name === 'string' ? t.name.trim() : '';
        if (!name || !VARIABLE_NAME_RE.test(name)) {
          return { ok: false, error: `Analysis index "${id}".tables[${i}].name is invalid` };
        }
        const kind = t.kind !== undefined ? String(t.kind).trim() : 'table';
        if (!['table', 'view', 'summary', 'binned'].includes(kind)) {
          return { ok: false, error: `Analysis index "${id}".tables[${i}].kind "${kind}" is unsupported` };
        }
        const outT = { name, kind };
        if (t.description !== undefined) {
          const td = cleanShortString(t.description, 240);
          if (!td) return { ok: false, error: `Analysis index "${id}".tables[${i}].description is invalid` };
          outT.description = td;
        }
        if (t.rowCount !== undefined) {
          if (!Number.isInteger(t.rowCount) || t.rowCount < 0) {
            return { ok: false, error: `Analysis index "${id}".tables[${i}].rowCount must be a non-negative integer` };
          }
          outT.rowCount = t.rowCount;
        }
        if (t.primaryKey !== undefined) {
          const pk = typeof t.primaryKey === 'string' ? t.primaryKey.trim() : '';
          if (!pk || !VARIABLE_NAME_RE.test(pk)) {
            return { ok: false, error: `Analysis index "${id}".tables[${i}].primaryKey is invalid` };
          }
          outT.primaryKey = pk;
        }
        if (!seenTables.has(name)) {
          seenTables.add(name);
          tables.push(outT);
        }
      } else {
        return { ok: false, error: `Analysis index "${id}".tables[${i}] must be a string or object` };
      }
    }
  }

  return {
    ok: true,
    index: {
      schemaVersion: raw.schemaVersion ? raw.schemaVersion.trim() : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      indexPath: pathCheck.path,
      engine: pathCheck.engine,
      indexFingerprint,
      ...(builtAt ? { builtAt } : {}),
      ...(builderScript ? { builderScript } : {}),
      ...(sourceFiles ? { sourceFiles } : {}),
      ...(tables ? { tables } : {}),
      ...(variableDictionaryPath ? { variableDictionaryPath } : {}),
      readOnly: true,
    },
  };
}

function validateTypedFilterValue(def, value) {
  if (def.type === 'select') {
    if (typeof value !== 'string') {
      return { ok: false, error: `Filter "${def.key}" expects a string option value` };
    }
    const allowed = def.options.some((opt) => opt.value === value);
    if (!allowed) {
      return { ok: false, error: `Filter "${def.key}" value "${value}" is not in allowed options` };
    }
    return { ok: true, value };
  }

  if (def.type === 'multiselect') {
    if (!Array.isArray(value)) {
      return { ok: false, error: `Filter "${def.key}" expects an array of option strings` };
    }
    const maxItems = typeof def.maxItems === 'number' ? def.maxItems : 100;
    if (value.length > maxItems) {
      return { ok: false, error: `Filter "${def.key}" exceeds maxItems (${maxItems})` };
    }
    const allowedSet = new Set(def.options.map((opt) => opt.value));
    const seen = new Set();
    const out = [];
    for (const item of value) {
      if (typeof item !== 'string' || !allowedSet.has(item)) {
        return { ok: false, error: `Filter "${def.key}" value "${String(item)}" is not in allowed options` };
      }
      if (seen.has(item)) {
        return { ok: false, error: `Filter "${def.key}" contains duplicate option "${item}"` };
      }
      seen.add(item);
      out.push(item);
    }
    return { ok: true, value: out };
  }

  if (def.type === 'boolean') {
    if (typeof value !== 'boolean') {
      return { ok: false, error: `Filter "${def.key}" expects a boolean value` };
    }
    return { ok: true, value };
  }

  if (def.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, error: `Filter "${def.key}" expects a finite number` };
    }
    if (typeof def.min === 'number' && value < def.min) {
      return { ok: false, error: `Filter "${def.key}" must be >= ${def.min}` };
    }
    if (typeof def.max === 'number' && value > def.max) {
      return { ok: false, error: `Filter "${def.key}" must be <= ${def.max}` };
    }
    return { ok: true, value };
  }

  if (def.type === 'range') {
    let minVal;
    let maxVal;
    if (Array.isArray(value)) {
      if (value.length !== 2 || typeof value[0] !== 'number' || typeof value[1] !== 'number') {
        return { ok: false, error: `Range filter "${def.key}" tuple must be [min, max] finite numbers` };
      }
      minVal = value[0];
      maxVal = value[1];
    } else if (isPlainObject(value)) {
      for (const rk of Object.keys(value)) {
        if (rk !== 'min' && rk !== 'max') {
          return { ok: false, error: `Range filter "${def.key}" has unsupported field "${rk}"` };
        }
      }
      if (value.min !== undefined && value.min !== null) {
        if (typeof value.min !== 'number' || !Number.isFinite(value.min)) {
          return { ok: false, error: `Range filter "${def.key}".min must be a finite number` };
        }
        minVal = value.min;
      }
      if (value.max !== undefined && value.max !== null) {
        if (typeof value.max !== 'number' || !Number.isFinite(value.max)) {
          return { ok: false, error: `Range filter "${def.key}".max must be a finite number` };
        }
        maxVal = value.max;
      }
      if (minVal === undefined && maxVal === undefined) {
        return { ok: false, error: `Range filter "${def.key}" must include min and/or max` };
      }
    } else {
      return { ok: false, error: `Range filter "${def.key}" expects { min?, max? } or [min, max]` };
    }
    if ((minVal !== undefined && !Number.isFinite(minVal)) || (maxVal !== undefined && !Number.isFinite(maxVal))) {
      return { ok: false, error: `Range filter "${def.key}" bounds must be finite numbers` };
    }
    if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
      return { ok: false, error: `Range filter "${def.key}" min (${minVal}) cannot exceed max (${maxVal})` };
    }
    if (typeof def.min === 'number' && ((minVal !== undefined && minVal < def.min) || (maxVal !== undefined && maxVal < def.min))) {
      return { ok: false, error: `Range filter "${def.key}" bounds must be >= ${def.min}` };
    }
    if (typeof def.max === 'number' && ((minVal !== undefined && minVal > def.max) || (maxVal !== undefined && maxVal > def.max))) {
      return { ok: false, error: `Range filter "${def.key}" bounds must be <= ${def.max}` };
    }
    return {
      ok: true,
      value: {
        ...(minVal !== undefined ? { min: minVal } : {}),
        ...(maxVal !== undefined ? { max: maxVal } : {}),
      },
    };
  }

  if (def.type === 'text') {
    if (typeof value !== 'string') {
      return { ok: false, error: `Filter "${def.key}" expects a string` };
    }
    const trimmed = value.trim();
    const maxLen = typeof def.maxLength === 'number' ? def.maxLength : 128;
    if (trimmed.length > maxLen) {
      return { ok: false, error: `Filter "${def.key}" exceeds max length of ${maxLen}` };
    }
    if (STRICT_CONTROL_CHAR_RE.test(trimmed) || containsUnsafeHtmlOrScript(trimmed)) {
      return { ok: false, error: `Filter "${def.key}" contains unsafe characters or markup` };
    }
    return { ok: true, value: trimmed };
  }

  return { ok: false, error: `Unsupported filter type "${String(def.type)}"` };
}

/**
 * Validate declarative report filter definitions (`select` | `boolean` | `text` | `number`).
 */
export function validateReportFilterDefs(filters) {
  if (filters === undefined || filters === null) {
    return { ok: true, filters: [] };
  }
  if (!Array.isArray(filters)) {
    return { ok: false, error: 'filters must be an array' };
  }
  if (filters.length > MAX_REPORT_FILTERS) {
    return { ok: false, error: `Too many report filters (max ${MAX_REPORT_FILTERS})` };
  }
  if (hasUnsafeTree(filters, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'filters contain unsafe keys or non-finite values' };
  }

  const normalized = [];
  const seenKeys = new Set();

  for (const raw of filters) {
    if (!isPlainObject(raw)) {
      return { ok: false, error: 'Each filter definition must be a plain object' };
    }
    for (const k of Object.keys(raw)) {
      if (!FILTER_DEF_ALLOWED_KEYS.has(k)) {
        return { ok: false, error: `Unknown filter definition field "${k}"` };
      }
    }
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    if (!key || !FILTER_KEY_RE.test(key)) {
      return { ok: false, error: `Invalid filter key "${String(raw.key)}"` };
    }
    if (seenKeys.has(key)) {
      return { ok: false, error: `Duplicate filter key "${key}"` };
    }
    seenKeys.add(key);

    const label = cleanShortString(raw.label ?? key, 120);
    if (!label) {
      return { ok: false, error: `Filter "${key}" requires a safe non-empty label` };
    }

    const type = typeof raw.type === 'string' ? raw.type.trim() : '';
    if (!FILTER_TYPE_SET.has(type)) {
      return { ok: false, error: `Filter "${key}" has unsupported type "${String(raw.type)}"` };
    }

    if (raw.required !== undefined && typeof raw.required !== 'boolean') {
      return { ok: false, error: `Filter "${key}".required must be a boolean` };
    }
    const required = raw.required === true;

    const def = { key, label, type, required };

    if (raw.description !== undefined) {
      const desc = cleanShortString(raw.description, 240);
      if (!desc) return { ok: false, error: `Filter "${key}".description is invalid` };
      def.description = desc;
    }

    if (type === 'select' || type === 'multiselect') {
      if (!Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > 100) {
        return { ok: false, error: `${type} filter "${key}" requires 1..100 options` };
      }
      const seenValues = new Set();
      const options = [];
      for (const opt of raw.options) {
        let optVal;
        let optLabel;
        if (typeof opt === 'string') {
          optVal = cleanShortString(opt, 128);
          optLabel = optVal;
        } else if (isPlainObject(opt)) {
          for (const okKey of Object.keys(opt)) {
            if (okKey !== 'value' && okKey !== 'label') {
              return { ok: false, error: `${type} filter "${key}" option has unknown field "${okKey}"` };
            }
          }
          optVal = cleanShortString(opt.value, 128);
          optLabel = opt.label !== undefined ? cleanShortString(opt.label, 128) : optVal;
        } else {
          return { ok: false, error: `${type} filter "${key}" option must be a string or { value, label }` };
        }
        if (!optVal || !optLabel) {
          return { ok: false, error: `${type} filter "${key}" contains invalid option value or label` };
        }
        if (seenValues.has(optVal)) {
          return { ok: false, error: `${type} filter "${key}" has duplicate option "${optVal}"` };
        }
        seenValues.add(optVal);
        options.push({ value: optVal, label: optLabel });
      }
      def.options = options;
      if (type === 'multiselect' && raw.maxItems !== undefined) {
        if (!Number.isInteger(raw.maxItems) || raw.maxItems < 1 || raw.maxItems > 100) {
          return { ok: false, error: `Multiselect filter "${key}".maxItems must be an integer between 1 and 100` };
        }
        def.maxItems = raw.maxItems;
      } else if (type === 'select' && raw.maxItems !== undefined) {
        return { ok: false, error: `Filter "${key}" of type "select" cannot declare maxItems` };
      }
    } else if (raw.options !== undefined || raw.maxItems !== undefined) {
      return { ok: false, error: `Filter "${key}" of type "${type}" cannot declare options` };
    }

    if (type === 'number' || type === 'range') {
      if (raw.min !== undefined) {
        if (typeof raw.min !== 'number' || !Number.isFinite(raw.min)) {
          return { ok: false, error: `${type} filter "${key}".min must be a finite number` };
        }
        def.min = raw.min;
      }
      if (raw.max !== undefined) {
        if (typeof raw.max !== 'number' || !Number.isFinite(raw.max)) {
          return { ok: false, error: `${type} filter "${key}".max must be a finite number` };
        }
        def.max = raw.max;
      }
      if (typeof def.min === 'number' && typeof def.max === 'number' && def.min > def.max) {
        return { ok: false, error: `${type} filter "${key}" min (${def.min}) cannot exceed max (${def.max})` };
      }
      if (raw.step !== undefined) {
        if (typeof raw.step !== 'number' || !Number.isFinite(raw.step) || raw.step <= 0) {
          return { ok: false, error: `${type} filter "${key}".step must be a positive finite number` };
        }
        def.step = raw.step;
      }
    } else if (raw.min !== undefined || raw.max !== undefined || raw.step !== undefined) {
      return { ok: false, error: `Filter "${key}" of type "${type}" cannot declare numeric bounds` };
    }

    if (type === 'text') {
      if (raw.maxLength !== undefined) {
        if (!Number.isInteger(raw.maxLength) || raw.maxLength < 1 || raw.maxLength > 256) {
          return { ok: false, error: `Text filter "${key}".maxLength must be an integer between 1 and 256` };
        }
        def.maxLength = raw.maxLength;
      }
      if (raw.placeholder !== undefined) {
        const placeholder = cleanShortString(raw.placeholder, 120);
        if (!placeholder) return { ok: false, error: `Text filter "${key}".placeholder is invalid` };
        def.placeholder = placeholder;
      }
    } else if (raw.maxLength !== undefined || raw.placeholder !== undefined) {
      return { ok: false, error: `Filter "${key}" of type "${type}" cannot declare text constraints` };
    }

    if (raw.defaultValue !== undefined && raw.defaultValue !== null) {
      const defaultCheck = validateTypedFilterValue(def, raw.defaultValue);
      if (!defaultCheck.ok) {
        return { ok: false, error: `Invalid defaultValue for filter "${key}": ${defaultCheck.error}` };
      }
      def.defaultValue = defaultCheck.value;
    }

    normalized.push(def);
  }

  return { ok: true, filters: normalized };
}

/**
 * Fail-closed validation and normalization of runtime filter values against filter definitions.
 */
export function validateReportFilterValues(filterDefs, rawValues, options = {}) {
  const partial = options?.partial === true;
  const defsCheck = validateReportFilterDefs(filterDefs);
  if (!defsCheck.ok) {
    return { ok: false, error: defsCheck.error };
  }
  const defs = defsCheck.filters;
  const defByKey = new Map(defs.map((d) => [d.key, d]));

  let input = {};
  if (rawValues !== undefined && rawValues !== null) {
    if (!isPlainObject(rawValues) || hasUnsafeTree(rawValues, { forbidDynamicKeys: true })) {
      return { ok: false, error: 'Filter values must be a safe plain object' };
    }
    input = rawValues;
  }

  for (const key of Object.keys(input)) {
    if (!defByKey.has(key)) {
      return { ok: false, error: `Unknown filter key "${key}"` };
    }
  }

  const values = {};
  for (const def of defs) {
    const hasExplicit = Object.hasOwn(input, def.key) && input[def.key] !== undefined;
    if (partial && !hasExplicit) {
      continue;
    }
    const candidate = hasExplicit ? input[def.key] : def.defaultValue;

    if (
      candidate === undefined
      || candidate === null
      || (def.type === 'text' && candidate === '')
      || (def.type === 'multiselect' && Array.isArray(candidate) && candidate.length === 0)
    ) {
      if (def.required) {
        return { ok: false, error: `Missing required filter "${def.key}"` };
      }
      if (partial && candidate === null) {
        values[def.key] = null;
      } else if (partial && def.type === 'text' && candidate === '') {
        values[def.key] = '';
      } else if (def.type === 'multiselect' && Array.isArray(candidate) && candidate.length === 0) {
        values[def.key] = [];
      }
      continue;
    }

    const check = validateTypedFilterValue(def, candidate);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
    if (def.type === 'text' && def.required && check.value === '') {
      return { ok: false, error: `Missing required filter "${def.key}"` };
    }
    values[def.key] = check.value;
  }

  return {
    ok: true,
    values,
    canonicalJson: canonicalizeReportFilters(values),
  };
}
