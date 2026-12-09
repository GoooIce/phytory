/**
 * Read-only Stage Action definitions/validators, IsolatedDomainPanel return postMessage
 * contracts, explicit Stage Context chips, and Canvas View Replay provenance validators.
 */
import {
  BASE_STAGE_ACTIONS,
  FILTER_KEY_RE,
  ISOLATED_PANEL_RETURN_EVENT_TYPES,
  MAX_CANVAS_REPLAY_CONTEXT_BYTES,
  MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES,
  MAX_ISOLATED_PANEL_MESSAGE_BYTES,
  MAX_REPORT_FILTERS,
  MAX_STAGE_BLOCKS,
  MAX_STAGE_CONTEXT_CHIP_BYTES,
  PACK_ID_RE,
  PACK_STAGE_ACTION_NAME_RE,
  REPORT_ID_RE,
  STRICT_CONTROL_CHAR_RE,
  VARIABLE_NAME_RE,
  cleanShortString,
  containsUnsafeHtmlOrScript,
  hasUnsafeTree,
  isPlainObject,
  utf8ByteLength,
} from './constants.mjs';
import {
  validateSafeChartPayload,
  validateSafeTablePayload,
  validateStageBlock,
} from './blocks-and-cards.mjs';
import {
  validateFocusEntityObject,
  validateReportFilterValues,
  validateSharedFilterValueLoose,
  validateSharedFiltersMap,
} from './filters-and-dictionary.mjs';

const BASE_STAGE_ACTION_SET = new Set(BASE_STAGE_ACTIONS);
const ISOLATED_PANEL_EVENT_SET = new Set(ISOLATED_PANEL_RETURN_EVENT_TYPES);
const PARAM_PROP_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const EXPORT_IMAGE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.png$/;
const EXPORT_IMAGE_PNG_DATA_URL_RE = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/;

const STAGE_ACTION_DEF_ALLOWED_KEYS = new Set([
  'name',
  'packId',
  'actionName',
  'title',
  'label',
  'description',
  'targetReportId',
  'targetPanelId',
  'parameters',
  'readOnly',
  'writesTruth',
  'writesLedger',
  'mutatesWorkspace',
]);

const ALLOWED_FLAT_PARAM_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'array',
]);

const ALLOWED_PRIMITIVE_PARAM_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
]);

const ALLOWED_PARAM_SCHEMA_KEYS = new Set([
  'type',
  'description',
  'enum',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'maxItems',
  'items',
]);

function validateFlatParameterSchema(schema) {
  if (!isPlainObject(schema) || hasUnsafeTree(schema, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'parameters must be a safe flat JSON Schema object' };
  }
  if (schema.type !== 'object') {
    return { ok: false, error: 'parameters.type must be "object"' };
  }
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
    return { ok: false, error: 'parameters.additionalProperties must be false (fail-closed)' };
  }
  for (const topKey of Object.keys(schema)) {
    if (!['type', 'properties', 'required', 'additionalProperties'].includes(topKey)) {
      return { ok: false, error: `parameters schema contains unsupported keyword "${topKey}"` };
    }
  }
  if (!isPlainObject(schema.properties)) {
    return { ok: false, error: 'parameters.properties must be a plain object' };
  }
  const propEntries = Object.entries(schema.properties);
  if (propEntries.length > 24) {
    return { ok: false, error: 'parameters.properties supports at most 24 fields' };
  }

  const normalizedProps = {};
  for (const [propKey, propSchema] of propEntries) {
    if (!PARAM_PROP_KEY_RE.test(propKey)) {
      return { ok: false, error: `Invalid parameter property key "${propKey}"` };
    }
    if (!isPlainObject(propSchema)) {
      return { ok: false, error: `Parameter "${propKey}" schema must be a plain object` };
    }
    for (const sk of Object.keys(propSchema)) {
      if (!ALLOWED_PARAM_SCHEMA_KEYS.has(sk)) {
        return { ok: false, error: `Parameter "${propKey}" uses unsupported schema keyword "${sk}"` };
      }
    }
    const pType = propSchema.type;
    if (!ALLOWED_FLAT_PARAM_TYPES.has(pType)) {
      return {
        ok: false,
        error: `Parameter "${propKey}" must use a flat primitive or array type (got "${String(pType)}")`,
      };
    }

    const outProp = { type: pType };
    if (propSchema.description !== undefined) {
      const desc = cleanShortString(propSchema.description, 200);
      if (!desc) return { ok: false, error: `Parameter "${propKey}".description is invalid` };
      outProp.description = desc;
    }

    if (pType === 'string') {
      if (propSchema.minLength !== undefined) {
        if (!Number.isInteger(propSchema.minLength) || propSchema.minLength < 0 || propSchema.minLength > 500) {
          return { ok: false, error: `Parameter "${propKey}".minLength is invalid` };
        }
        outProp.minLength = propSchema.minLength;
      }
      if (propSchema.maxLength !== undefined) {
        if (!Number.isInteger(propSchema.maxLength) || propSchema.maxLength < 1 || propSchema.maxLength > 500) {
          return { ok: false, error: `Parameter "${propKey}".maxLength must be 1..500` };
        }
        outProp.maxLength = propSchema.maxLength;
      }
    } else if (pType === 'number' || pType === 'integer') {
      if (propSchema.minimum !== undefined) {
        if (typeof propSchema.minimum !== 'number' || !Number.isFinite(propSchema.minimum)) {
          return { ok: false, error: `Parameter "${propKey}".minimum must be a finite number` };
        }
        outProp.minimum = propSchema.minimum;
      }
      if (propSchema.maximum !== undefined) {
        if (typeof propSchema.maximum !== 'number' || !Number.isFinite(propSchema.maximum)) {
          return { ok: false, error: `Parameter "${propKey}".maximum must be a finite number` };
        }
        outProp.maximum = propSchema.maximum;
      }
    } else if (pType === 'array') {
      if (!isPlainObject(propSchema.items) || !ALLOWED_PRIMITIVE_PARAM_TYPES.has(propSchema.items.type)) {
        return { ok: false, error: `Array parameter "${propKey}" requires primitive items schema` };
      }
      const itemOut = { type: propSchema.items.type };
      if (propSchema.items.maxLength !== undefined) {
        if (!Number.isInteger(propSchema.items.maxLength) || propSchema.items.maxLength < 1 || propSchema.items.maxLength > 256) {
          return { ok: false, error: `Array parameter "${propKey}".items.maxLength is invalid` };
        }
        itemOut.maxLength = propSchema.items.maxLength;
      }
      if (propSchema.items.enum !== undefined) {
        if (!Array.isArray(propSchema.items.enum) || propSchema.items.enum.length === 0 || propSchema.items.enum.length > 100) {
          return { ok: false, error: `Array parameter "${propKey}".items.enum is invalid` };
        }
        itemOut.enum = [...propSchema.items.enum];
      }
      outProp.items = itemOut;
      const maxItems = propSchema.maxItems === undefined ? 50 : propSchema.maxItems;
      if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 100) {
        return { ok: false, error: `Array parameter "${propKey}".maxItems must be 1..100` };
      }
      outProp.maxItems = maxItems;
    }

    if (propSchema.enum !== undefined) {
      if (!Array.isArray(propSchema.enum) || propSchema.enum.length === 0 || propSchema.enum.length > 100) {
        return { ok: false, error: `Parameter "${propKey}".enum must be a non-empty array (<= 100)` };
      }
      if (pType === 'array') {
        return { ok: false, error: `Array parameter "${propKey}" cannot declare top-level enum` };
      }
      for (const val of propSchema.enum) {
        if (!matchesPrimitiveType(pType, val)) {
          return { ok: false, error: `Parameter "${propKey}".enum contains value not matching type "${pType}"` };
        }
      }
      outProp.enum = [...propSchema.enum];
    }

    normalizedProps[propKey] = outProp;
  }

  let required = [];
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      return { ok: false, error: 'parameters.required must be an array of property names' };
    }
    const seenReq = new Set();
    for (const reqKey of schema.required) {
      if (typeof reqKey !== 'string' || !Object.hasOwn(normalizedProps, reqKey)) {
        return { ok: false, error: `parameters.required references unknown property "${String(reqKey)}"` };
      }
      if (!seenReq.has(reqKey)) {
        seenReq.add(reqKey);
        required.push(reqKey);
      }
    }
  }

  return {
    ok: true,
    schema: {
      type: 'object',
      properties: normalizedProps,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    },
  };
}

function matchesPrimitiveType(type, value) {
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  return false;
}

/**
 * Validate a domain pack `workbenchExtensions.stageActions[]` declaration.
 * Requires namespaced `<packId>:<actionName>`, read-only enforcement, and a safe flat JSON Schema.
 */
export function validateDomainStageActionDef(def, { packId = '' } = {}) {
  if (!isPlainObject(def)) {
    return { ok: false, error: 'Domain stage action definition must be a JSON object' };
  }
  if (hasUnsafeTree(def, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Domain stage action definition contains forbidden or unsafe keys' };
  }
  for (const key of Object.keys(def)) {
    if (!STAGE_ACTION_DEF_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Domain stage action definition contains unsupported field "${key}"` };
    }
  }
  if (
    def.readOnly === false
    || def.writesTruth === true
    || def.writesLedger === true
    || def.mutatesWorkspace === true
  ) {
    return { ok: false, error: 'Domain stage actions must be strictly read-only (readOnly: true)' };
  }

  const name = typeof def.name === 'string' ? def.name.trim() : '';
  const match = PACK_STAGE_ACTION_NAME_RE.exec(name);
  if (!match) {
    return {
      ok: false,
      error: `Invalid stage action name "${String(def.name)}": must match <packId>:<actionName>`,
    };
  }
  const [, declaredPackId, actionName] = match;
  const expectedPackId = typeof packId === 'string' && packId.trim() ? packId.trim() : '';
  if (expectedPackId && declaredPackId !== expectedPackId) {
    return {
      ok: false,
      error: `Stage action "${name}" namespace "${declaredPackId}" does not match packId "${expectedPackId}"`,
    };
  }
  if (typeof def.packId === 'string' && def.packId.trim() && def.packId.trim() !== declaredPackId) {
    return {
      ok: false,
      error: `Stage action "${name}" packId "${def.packId}" does not match namespace "${declaredPackId}"`,
    };
  }
  if (typeof def.actionName === 'string' && def.actionName.trim() && def.actionName.trim() !== actionName) {
    return {
      ok: false,
      error: `Stage action "${name}" actionName "${def.actionName}" does not match "${actionName}"`,
    };
  }
  if (BASE_STAGE_ACTION_SET.has(name) || BASE_STAGE_ACTION_SET.has(actionName)) {
    return { ok: false, error: `Stage action "${name}" conflicts with a reserved base stage action` };
  }

  const description = cleanShortString(def.description ?? def.title ?? def.label, 400);
  if (!description) {
    return { ok: false, error: `Stage action "${name}" requires a safe non-empty description` };
  }
  let title;
  if (def.title !== undefined || def.label !== undefined) {
    title = cleanShortString(def.title ?? def.label, 120);
    if (!title) return { ok: false, error: `Stage action "${name}" has an invalid title/label` };
  }

  let targetReportId;
  if (def.targetReportId !== undefined) {
    const clean = typeof def.targetReportId === 'string' ? def.targetReportId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage action "${name}".targetReportId is invalid` };
    }
    targetReportId = clean;
  }
  let targetPanelId;
  if (def.targetPanelId !== undefined) {
    const clean = typeof def.targetPanelId === 'string' ? def.targetPanelId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage action "${name}".targetPanelId is invalid` };
    }
    targetPanelId = clean;
  }

  const paramsCheck = validateFlatParameterSchema(def.parameters);
  if (!paramsCheck.ok) {
    return { ok: false, error: `Stage action "${name}": ${paramsCheck.error}` };
  }

  return {
    ok: true,
    actionDef: {
      name,
      packId: declaredPackId,
      actionName,
      ...(title ? { title } : {}),
      description,
      ...(targetReportId ? { targetReportId } : {}),
      ...(targetPanelId ? { targetPanelId } : {}),
      parameters: paramsCheck.schema,
      readOnly: true,
    },
  };
}

function validateValueAgainstFlatSchema(schema, rawParams) {
  const input = rawParams === undefined || rawParams === null ? {} : rawParams;
  if (!isPlainObject(input) || hasUnsafeTree(input, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Stage action params must be a safe plain object' };
  }
  if (containsUnsafeHtmlOrScript(input)) {
    return { ok: false, error: 'Stage action params must not contain raw HTML or script payloads' };
  }

  const props = schema.properties ?? {};
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(props, key)) {
      return { ok: false, error: `Unknown stage action parameter "${key}"` };
    }
  }

  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const reqKey of required) {
    if (!Object.hasOwn(input, reqKey) || input[reqKey] === undefined || input[reqKey] === null) {
      return { ok: false, error: `Missing required stage action parameter "${reqKey}"` };
    }
  }

  const normalized = {};
  for (const [key, propSchema] of Object.entries(props)) {
    if (!Object.hasOwn(input, key) || input[key] === undefined) continue;
    const val = input[key];
    if (propSchema.type === 'array') {
      if (!Array.isArray(val)) {
        return { ok: false, error: `Parameter "${key}" must be an array` };
      }
      const maxItems = propSchema.maxItems ?? 50;
      if (val.length > maxItems) {
        return { ok: false, error: `Parameter "${key}" exceeds maxItems (${maxItems})` };
      }
      const itemType = propSchema.items.type;
      const outItems = [];
      for (const item of val) {
        if (!matchesPrimitiveType(itemType, item)) {
          return { ok: false, error: `Parameter "${key}" array element does not match type "${itemType}"` };
        }
        if (itemType === 'string') {
          const maxLen = propSchema.items.maxLength ?? 256;
          if (item.length > maxLen || STRICT_CONTROL_CHAR_RE.test(item)) {
            return { ok: false, error: `Parameter "${key}" contains invalid string element` };
          }
        }
        if (Array.isArray(propSchema.items.enum) && !propSchema.items.enum.includes(item)) {
          return { ok: false, error: `Parameter "${key}" contains disallowed enum element` };
        }
        outItems.push(item);
      }
      normalized[key] = outItems;
      continue;
    }

    if (!matchesPrimitiveType(propSchema.type, val)) {
      return { ok: false, error: `Parameter "${key}" must match type "${propSchema.type}"` };
    }
    if (propSchema.type === 'string') {
      const maxLen = propSchema.maxLength ?? 500;
      const minLen = propSchema.minLength ?? 0;
      if (val.length < minLen || val.length > maxLen || STRICT_CONTROL_CHAR_RE.test(val)) {
        return { ok: false, error: `Parameter "${key}" string length or characters invalid` };
      }
    }
    if (propSchema.type === 'number' || propSchema.type === 'integer') {
      if (typeof propSchema.minimum === 'number' && val < propSchema.minimum) {
        return { ok: false, error: `Parameter "${key}" must be >= ${propSchema.minimum}` };
      }
      if (typeof propSchema.maximum === 'number' && val > propSchema.maximum) {
        return { ok: false, error: `Parameter "${key}" must be <= ${propSchema.maximum}` };
      }
    }
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(val)) {
      return { ok: false, error: `Parameter "${key}" value is not in allowed enum` };
    }
    normalized[key] = val;
  }

  return { ok: true, params: normalized };
}

function normalizeRegisteredActionMap(registeredPackActions) {
  const map = new Map();
  if (!registeredPackActions) return map;
  const iterable = registeredPackActions instanceof Map
    ? registeredPackActions.values()
    : Array.isArray(registeredPackActions)
      ? registeredPackActions
      : [];
  for (const item of iterable) {
    const check = validateDomainStageActionDef(item);
    if (check.ok) {
      map.set(check.actionDef.name, check.actionDef);
    }
  }
  return map;
}

/**
 * Fail-closed validator for all Stage Actions:
 * - 4 base actions (`focus_report`, `set_report_filters`, `emit_composed_report`, `pin_report`)
 * - Registered namespaced domain-pack actions (`<packId>:<actionName>`)
 */
export function validateStageAction(rawAction, optionsOrRegistered = {}) {
  const options = Array.isArray(optionsOrRegistered) || optionsOrRegistered instanceof Map
    ? { registeredPackActions: optionsOrRegistered }
    : (optionsOrRegistered ?? {});

  if (!isPlainObject(rawAction) || hasUnsafeTree(rawAction, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Stage action must be a safe plain object' };
  }
  if (
    rawAction.readOnly === false
    || rawAction.read_only === false
    || rawAction.writesTruth === true
    || rawAction.writesLedger === true
    || rawAction.mutatesWorkspace === true
  ) {
    return { ok: false, error: 'Stage actions are strictly read-only and cannot mutate state' };
  }

  const actionName = typeof rawAction.action === 'string' ? rawAction.action.trim() : '';
  if (!actionName) {
    return { ok: false, error: 'Stage action requires a non-empty action name' };
  }

  let reason;
  if (rawAction.reason !== undefined) {
    reason = cleanShortString(rawAction.reason, 240);
    if (!reason) return { ok: false, error: 'Stage action reason is invalid' };
  }

  if (actionName === 'focus_report') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'reportId', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `focus_report received unsupported field "${k}"` };
      }
    }
    const reportId = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!reportId || !REPORT_ID_RE.test(reportId)) {
      return { ok: false, error: 'focus_report requires a valid reportId' };
    }
    return {
      ok: true,
      action: {
        action: 'focus_report',
        reportId,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'pin_report') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'reportId', 'pinned', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `pin_report received unsupported field "${k}"` };
      }
    }
    const reportId = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!reportId || !REPORT_ID_RE.test(reportId)) {
      return { ok: false, error: 'pin_report requires a valid reportId' };
    }
    if (rawAction.pinned !== undefined && typeof rawAction.pinned !== 'boolean') {
      return { ok: false, error: 'pin_report.pinned must be a boolean' };
    }
    return {
      ok: true,
      action: {
        action: 'pin_report',
        reportId,
        pinned: rawAction.pinned !== false,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'set_report_filters') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'reportId', 'filters', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `set_report_filters received unsupported field "${k}"` };
      }
    }
    const reportId = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!reportId || !REPORT_ID_RE.test(reportId)) {
      return { ok: false, error: 'set_report_filters requires a valid reportId' };
    }
    if (!isPlainObject(rawAction.filters)) {
      return { ok: false, error: 'set_report_filters.filters must be a plain object' };
    }
    const filterEntries = Object.entries(rawAction.filters);
    if (filterEntries.length > MAX_REPORT_FILTERS) {
      return { ok: false, error: `set_report_filters supports at most ${MAX_REPORT_FILTERS} filter entries` };
    }

    let normalizedFilters = {};
    if (Array.isArray(options.filterDefs)) {
      const checked = validateReportFilterValues(options.filterDefs, rawAction.filters);
      if (!checked.ok) return { ok: false, error: checked.error };
      normalizedFilters = checked.values;
    } else {
      for (const [k, v] of filterEntries) {
        if (!FILTER_KEY_RE.test(k)) {
          return { ok: false, error: `Invalid filter key "${k}" in set_report_filters` };
        }
        const valCheck = validateSharedFilterValueLoose(k, v);
        if (!valCheck.ok) return { ok: false, error: valCheck.error };
        normalizedFilters[k] = valCheck.value;
      }
    }

    return {
      ok: true,
      action: {
        action: 'set_report_filters',
        reportId,
        filters: normalizedFilters,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'set_shared_filters') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'filters', 'sharedFilters', 'excludeSemanticMissing', 'exclude_semantic_missing', 'replace', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `set_shared_filters received unsupported field "${k}"` };
      }
    }
    const rawFiltersInput = rawAction.filters !== undefined ? rawAction.filters : rawAction.sharedFilters;
    const rawExclude = rawAction.excludeSemanticMissing !== undefined
      ? rawAction.excludeSemanticMissing
      : rawAction.exclude_semantic_missing;
    if (rawExclude !== undefined && typeof rawExclude !== 'boolean') {
      return { ok: false, error: 'set_shared_filters.excludeSemanticMissing must be a boolean' };
    }
    if (rawAction.replace !== undefined && typeof rawAction.replace !== 'boolean') {
      return { ok: false, error: 'set_shared_filters.replace must be a boolean' };
    }
    if (rawFiltersInput === undefined && rawExclude === undefined) {
      return { ok: false, error: 'set_shared_filters requires filters/sharedFilters and/or excludeSemanticMissing' };
    }
    let normalizedFilters = {};
    if (rawFiltersInput !== undefined) {
      const filtersCheck = validateSharedFiltersMap(rawFiltersInput, {
        label: 'set_shared_filters.filters',
        filterDefs: options.sharedFilterDefs ?? options.filterDefs ?? null,
        partial: rawAction.replace !== true,
      });
      if (!filtersCheck.ok) return { ok: false, error: filtersCheck.error };
      normalizedFilters = filtersCheck.filters;
    }
    return {
      ok: true,
      action: {
        action: 'set_shared_filters',
        filters: normalizedFilters,
        ...(rawExclude !== undefined ? { excludeSemanticMissing: rawExclude } : {}),
        ...(rawAction.replace === true ? { replace: true } : {}),
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'switch_stage_view') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'stageViewId', 'viewId', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `switch_stage_view received unsupported field "${k}"` };
      }
    }
    const rawViewId = rawAction.stageViewId !== undefined ? rawAction.stageViewId : rawAction.viewId;
    const stageViewId = typeof rawViewId === 'string' ? rawViewId.trim() : '';
    if (!stageViewId || !REPORT_ID_RE.test(stageViewId)) {
      return { ok: false, error: 'switch_stage_view requires a valid stageViewId' };
    }
    return {
      ok: true,
      action: {
        action: 'switch_stage_view',
        stageViewId,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'focus_entity') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'entity', 'key', 'entityKey', 'value', 'entityValue', 'label', 'entityLabel', 'clear', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `focus_entity received unsupported field "${k}"` };
      }
    }
    if (rawAction.clear !== undefined && typeof rawAction.clear !== 'boolean') {
      return { ok: false, error: 'focus_entity.clear must be a boolean' };
    }
    let entity;
    if (rawAction.clear === true || rawAction.entity === null) {
      entity = null;
    } else if (rawAction.entity !== undefined) {
      const entityCheck = validateFocusEntityObject(rawAction.entity, { label: 'focus_entity.entity', allowNull: true });
      if (!entityCheck.ok) return { ok: false, error: entityCheck.error };
      entity = entityCheck.entity;
    } else {
      const candidate = {
        key: rawAction.key ?? rawAction.entityKey,
        value: rawAction.value ?? rawAction.entityValue,
        ...(rawAction.label !== undefined || rawAction.entityLabel !== undefined
          ? { label: rawAction.label ?? rawAction.entityLabel }
          : {}),
      };
      const entityCheck = validateFocusEntityObject(candidate, { label: 'focus_entity', allowNull: false });
      if (!entityCheck.ok) return { ok: false, error: entityCheck.error };
      entity = entityCheck.entity;
    }
    return {
      ok: true,
      action: {
        action: 'focus_entity',
        entity,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'emit_composed_report') {
    const allowedWrapperKeys = new Set([
      'action',
      'report',
      'id',
      'reportId',
      'title',
      'badge',
      'subtitle',
      'blocks',
      'chart',
      'table',
      'provenance',
      'reason',
      'readOnly',
      'read_only',
    ]);
    for (const k of Object.keys(rawAction)) {
      if (!allowedWrapperKeys.has(k)) {
        return { ok: false, error: `emit_composed_report received unsupported field "${k}"` };
      }
    }

    const reportInput = rawAction.report !== undefined ? rawAction.report : rawAction;
    if (!isPlainObject(reportInput)) {
      return { ok: false, error: 'emit_composed_report.report must be a plain object' };
    }
    const allowedReportKeys = new Set([
      'id',
      'reportId',
      'title',
      'badge',
      'subtitle',
      'blocks',
      'chart',
      'table',
      'provenance',
      'action',
      'reason',
      'readOnly',
      'read_only',
    ]);
    for (const k of Object.keys(reportInput)) {
      if (!allowedReportKeys.has(k)) {
        return { ok: false, error: `emit_composed_report report contains unsupported field "${k}"` };
      }
    }

    const title = cleanShortString(reportInput.title, 160);
    if (!title) {
      return { ok: false, error: 'emit_composed_report requires a safe non-empty title' };
    }

    const rawId = reportInput.id ?? reportInput.reportId;
    let id;
    if (rawId !== undefined) {
      const cleanId = typeof rawId === 'string' ? rawId.trim() : '';
      if (!cleanId || !REPORT_ID_RE.test(cleanId)) {
        return { ok: false, error: `emit_composed_report has invalid report id "${String(rawId)}"` };
      }
      id = cleanId;
    }

    let badge;
    if (reportInput.badge !== undefined) {
      badge = cleanShortString(reportInput.badge, 64);
      if (!badge) return { ok: false, error: 'emit_composed_report has invalid badge' };
    }
    let subtitle;
    if (reportInput.subtitle !== undefined) {
      subtitle = cleanShortString(reportInput.subtitle, 240);
      if (!subtitle) return { ok: false, error: 'emit_composed_report has invalid subtitle' };
    }

    const blocks = [];
    if (reportInput.blocks !== undefined) {
      if (!Array.isArray(reportInput.blocks) || reportInput.blocks.length > MAX_STAGE_BLOCKS) {
        return { ok: false, error: `emit_composed_report.blocks must be an array (<= ${MAX_STAGE_BLOCKS})` };
      }
      const seenBlockIds = new Set();
      for (let idx = 0; idx < reportInput.blocks.length; idx += 1) {
        const blockCheck = validateStageBlock(reportInput.blocks[idx], idx);
        if (!blockCheck.ok) return { ok: false, error: blockCheck.error };
        if (seenBlockIds.has(blockCheck.block.id)) {
          return { ok: false, error: `Duplicate block id "${blockCheck.block.id}" in emit_composed_report` };
        }
        seenBlockIds.add(blockCheck.block.id);
        blocks.push(blockCheck.block);
      }
    }

    const chartCheck = validateSafeChartPayload(reportInput.chart);
    if (!chartCheck.ok) return { ok: false, error: chartCheck.error };

    const tableCheck = validateSafeTablePayload(reportInput.table);
    if (!tableCheck.ok) return { ok: false, error: tableCheck.error };

    if (blocks.length === 0 && !chartCheck.chart && !tableCheck.table) {
      return {
        ok: false,
        error: 'emit_composed_report requires at least one block, chart, or table',
      };
    }

    let provenance;
    if (reportInput.provenance !== undefined) {
      if (!isPlainObject(reportInput.provenance) || containsUnsafeHtmlOrScript(reportInput.provenance)) {
        return { ok: false, error: 'emit_composed_report.provenance must be a safe plain object' };
      }
      provenance = reportInput.provenance;
    }

    return {
      ok: true,
      action: {
        action: 'emit_composed_report',
        report: {
          ...(id ? { id } : {}),
          title,
          ...(badge ? { badge } : {}),
          ...(subtitle ? { subtitle } : {}),
          blocks,
          ...(chartCheck.chart ? { chart: chartCheck.chart } : {}),
          ...(tableCheck.table ? { table: tableCheck.table } : {}),
          ...(provenance ? { provenance } : {}),
        },
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  // Domain-pack namespaced action `<packId>:<actionName>`
  const packMatch = PACK_STAGE_ACTION_NAME_RE.exec(actionName);
  if (!packMatch) {
    return { ok: false, error: `Unknown stage action "${actionName}"` };
  }
  const registeredMap = normalizeRegisteredActionMap(options.registeredPackActions);
  const actionDef = registeredMap.get(actionName);
  if (!actionDef) {
    return { ok: false, error: `Unregistered domain pack stage action "${actionName}"` };
  }

  for (const k of Object.keys(rawAction)) {
    if (!['action', 'params', 'reportId', 'reason', 'readOnly', 'read_only'].includes(k)) {
      return { ok: false, error: `Stage action "${actionName}" received unsupported field "${k}"` };
    }
  }

  let reportId;
  if (rawAction.reportId !== undefined) {
    const clean = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage action "${actionName}" has invalid reportId` };
    }
    reportId = clean;
  }

  const paramsCheck = validateValueAgainstFlatSchema(actionDef.parameters, rawAction.params);
  if (!paramsCheck.ok) {
    return { ok: false, error: `Stage action "${actionName}": ${paramsCheck.error}` };
  }

  return {
    ok: true,
    action: {
      action: actionName,
      packId: actionDef.packId,
      actionName: actionDef.actionName,
      ...(reportId ? { reportId } : {}),
      params: paramsCheck.params,
      ...(reason ? { reason } : {}),
      readOnly: true,
    },
  };
}

/**
 * Fail-closed validator for IsolatedDomainPanel read-only return postMessages (ADR-0020 / ADR-0022).
 * Whitelists ONLY `phytory:stage-select`, `phytory:stage-cite`, `phytory:stage-send-canvas`,
 * `phytory:stage-presentation`, and `phytory:stage-export-image`.
 * Rejects `phytory:send-prompt`, write flags, auto-send flags, HTML/JS, prototype pollution,
 * and oversized payloads.
 */
export function validateIsolatedPanelReturnMessage(rawMessage, options = {}) {
  if (!isPlainObject(rawMessage)) {
    return { ok: false, error: 'Isolated panel message must be a plain object' };
  }
  if (hasUnsafeTree(rawMessage, { maxDepth: 12, maxNodes: 2000, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Isolated panel message contains forbidden keys, unsafe structure, or prototype pollution' };
  }

  const rawType = typeof rawMessage.type === 'string' ? rawMessage.type.trim() : '';
  const isExportImage = rawType === 'phytory:stage-export-image';
  const byteCeiling = isExportImage ? MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES : MAX_ISOLATED_PANEL_MESSAGE_BYTES;
  const maxBytes = Number.isInteger(options?.maxBytes) && options.maxBytes > 0
    ? Math.min(options.maxBytes, byteCeiling)
    : byteCeiling;

  if (isExportImage) {
    // Check all metadata fields for unsafe HTML/script without running regex scans over megabytes of base64.
    const metaOnly = {};
    for (const k of Object.keys(rawMessage)) {
      if (k !== 'dataUrl') metaOnly[k] = rawMessage[k];
    }
    if (containsUnsafeHtmlOrScript(metaOnly, { maxDepth: 12, maxNodes: 2000 })) {
      return { ok: false, error: 'Isolated panel message must not contain raw HTML or script payloads' };
    }
    if (typeof rawMessage.dataUrl === 'string' && utf8ByteLength(rawMessage.dataUrl) > maxBytes) {
      return { ok: false, error: `Isolated panel message exceeds max size of ${maxBytes} bytes` };
    }
  } else if (containsUnsafeHtmlOrScript(rawMessage, { maxDepth: 12, maxNodes: 2000 })) {
    return { ok: false, error: 'Isolated panel message must not contain raw HTML or script payloads' };
  }

  let serialized;
  try {
    serialized = JSON.stringify(rawMessage);
  } catch {
    return { ok: false, error: 'Isolated panel message is not JSON-serializable' };
  }
  if (typeof serialized !== 'string' || utf8ByteLength(serialized) > maxBytes) {
    return { ok: false, error: `Isolated panel message exceeds max size of ${maxBytes} bytes` };
  }

  if (
    rawMessage.readOnly === false
    || rawMessage.read_only === false
    || rawMessage.writesTruth === true
    || rawMessage.writesLedger === true
    || rawMessage.mutatesWorkspace === true
    || rawMessage.autoSend === true
    || rawMessage.autoSubmit === true
    || rawMessage.submit === true
  ) {
    return { ok: false, error: 'Isolated panel return events must be strictly read-only and never auto-send prompts' };
  }

  const type = rawType;
  if (type === 'phytory:send-prompt') {
    return { ok: false, error: 'phytory:send-prompt is explicitly forbidden; isolated panels cannot auto-submit prompts' };
  }
  if (!ISOLATED_PANEL_EVENT_SET.has(type)) {
    return {
      ok: false,
      error: `Unsupported isolated panel return event "${String(rawMessage.type)}"; allowed: ${ISOLATED_PANEL_RETURN_EVENT_TYPES.join(', ')}`,
    };
  }

  const panelId = typeof rawMessage.panelId === 'string' ? rawMessage.panelId.trim() : '';
  if (!panelId || panelId.length > 64 || !REPORT_ID_RE.test(panelId)) {
    return { ok: false, error: 'Isolated panel return event requires a valid panelId' };
  }
  if (typeof options?.expectedPanelId === 'string' && options.expectedPanelId.trim() && panelId !== options.expectedPanelId.trim()) {
    return { ok: false, error: `Isolated panel return event panelId "${panelId}" does not match expected "${options.expectedPanelId.trim()}"` };
  }

  if (type === 'phytory:stage-select') {
    for (const k of Object.keys(rawMessage)) {
      if (!['type', 'panelId', 'focusEntity', 'sharedFilters', 'readOnly'].includes(k)) {
        return { ok: false, error: `phytory:stage-select contains unsupported field "${k}"` };
      }
    }
    if (rawMessage.focusEntity === undefined && rawMessage.sharedFilters === undefined) {
      return { ok: false, error: 'phytory:stage-select requires focusEntity and/or sharedFilters' };
    }
    let focusEntity;
    if (rawMessage.focusEntity !== undefined) {
      const feCheck = validateFocusEntityObject(rawMessage.focusEntity, { label: 'focusEntity', allowNull: true });
      if (!feCheck.ok) return { ok: false, error: feCheck.error };
      focusEntity = feCheck.entity;
    }
    let sharedFilters;
    if (rawMessage.sharedFilters !== undefined) {
      const sfCheck = validateSharedFiltersMap(rawMessage.sharedFilters, {
        label: 'sharedFilters',
        filterDefs: options?.sharedFilterDefs ?? null,
        partial: true,
      });
      if (!sfCheck.ok) return { ok: false, error: sfCheck.error };
      sharedFilters = sfCheck.filters;
    }
    return {
      ok: true,
      event: {
        type: 'phytory:stage-select',
        panelId,
        ...(focusEntity !== undefined ? { focusEntity } : {}),
        ...(sharedFilters !== undefined ? { sharedFilters } : {}),
        readOnly: true,
      },
    };
  }

  if (type === 'phytory:stage-cite') {
    for (const k of Object.keys(rawMessage)) {
      if (!['type', 'panelId', 'citation', 'draftPrompt', 'readOnly'].includes(k)) {
        return { ok: false, error: `phytory:stage-cite contains unsupported field "${k}"` };
      }
    }
    if (!isPlainObject(rawMessage.citation)) {
      return { ok: false, error: 'phytory:stage-cite requires a citation object' };
    }
    for (const ck of Object.keys(rawMessage.citation)) {
      if (!['title', 'summary', 'entityId', 'entityLabel', 'fields'].includes(ck)) {
        return { ok: false, error: `phytory:stage-cite.citation contains unsupported field "${ck}"` };
      }
    }
    const title = cleanShortString(rawMessage.citation.title, 160);
    if (!title) return { ok: false, error: 'phytory:stage-cite.citation requires a safe non-empty title' };
    const summary = cleanShortString(rawMessage.citation.summary, 1000, { allowMultiline: true });
    if (!summary) return { ok: false, error: 'phytory:stage-cite.citation requires a safe non-empty summary' };

    const citation = { title, summary };
    if (rawMessage.citation.entityId !== undefined) {
      const entityId = cleanShortString(String(rawMessage.citation.entityId), 128);
      if (!entityId) return { ok: false, error: 'phytory:stage-cite.citation.entityId is invalid' };
      citation.entityId = entityId;
    }
    if (rawMessage.citation.entityLabel !== undefined) {
      const entityLabel = cleanShortString(rawMessage.citation.entityLabel, 160);
      if (!entityLabel) return { ok: false, error: 'phytory:stage-cite.citation.entityLabel is invalid' };
      citation.entityLabel = entityLabel;
    }
    if (rawMessage.citation.fields !== undefined) {
      if (!isPlainObject(rawMessage.citation.fields)) {
        return { ok: false, error: 'phytory:stage-cite.citation.fields must be a flat plain object' };
      }
      const fieldEntries = Object.entries(rawMessage.citation.fields);
      if (fieldEntries.length > 24) {
        return { ok: false, error: 'phytory:stage-cite.citation.fields supports at most 24 entries' };
      }
      const fields = {};
      for (const [fk, fv] of fieldEntries) {
        const cleanKey = cleanShortString(fk, 64);
        if (!cleanKey) return { ok: false, error: `phytory:stage-cite.citation.fields invalid key "${fk}"` };
        if (typeof fv === 'boolean' || (typeof fv === 'number' && Number.isFinite(fv))) {
          fields[cleanKey] = fv;
        } else if (typeof fv === 'string') {
          const cleanVal = cleanShortString(fv, 256);
          if (!cleanVal) return { ok: false, error: `phytory:stage-cite.citation.fields["${fk}"] is invalid` };
          fields[cleanKey] = cleanVal;
        } else {
          return { ok: false, error: `phytory:stage-cite.citation.fields["${fk}"] must be primitive (string/number/boolean)` };
        }
      }
      citation.fields = fields;
    }

    let draftPrompt;
    if (rawMessage.draftPrompt !== undefined) {
      draftPrompt = cleanShortString(rawMessage.draftPrompt, 1000, { allowMultiline: true });
      if (!draftPrompt) return { ok: false, error: 'phytory:stage-cite.draftPrompt is invalid' };
    }

    return {
      ok: true,
      event: {
        type: 'phytory:stage-cite',
        panelId,
        citation,
        ...(draftPrompt ? { draftPrompt } : {}),
        readOnly: true,
      },
    };
  }

  if (type === 'phytory:stage-presentation') {
    for (const k of Object.keys(rawMessage)) {
      if (!['type', 'panelId', 'active', 'notice', 'readOnly'].includes(k)) {
        return { ok: false, error: `phytory:stage-presentation contains unsupported field "${k}"` };
      }
    }
    if (rawMessage.readOnly !== undefined && rawMessage.readOnly !== true) {
      return { ok: false, error: 'phytory:stage-presentation.readOnly must be true when provided' };
    }
    if (typeof rawMessage.active !== 'boolean') {
      return { ok: false, error: 'phytory:stage-presentation requires a boolean active field' };
    }
    let notice;
    if (rawMessage.notice !== undefined) {
      notice = cleanShortString(rawMessage.notice, 200);
      if (!notice) {
        return { ok: false, error: 'phytory:stage-presentation.notice must be a safe non-empty string within 200 characters' };
      }
    }
    return {
      ok: true,
      event: {
        type: 'phytory:stage-presentation',
        panelId,
        active: rawMessage.active,
        ...(notice ? { notice } : {}),
        readOnly: true,
      },
    };
  }

  if (type === 'phytory:stage-export-image') {
    for (const k of Object.keys(rawMessage)) {
      if (!['type', 'panelId', 'filename', 'dataUrl', 'mimeType', 'readOnly'].includes(k)) {
        return { ok: false, error: `phytory:stage-export-image contains unsupported field "${k}"` };
      }
    }
    if (rawMessage.readOnly !== undefined && rawMessage.readOnly !== true) {
      return { ok: false, error: 'phytory:stage-export-image.readOnly must be true when provided' };
    }
    if (rawMessage.mimeType !== undefined && rawMessage.mimeType !== 'image/png') {
      return { ok: false, error: 'phytory:stage-export-image.mimeType must be "image/png" when provided' };
    }
    if (
      typeof rawMessage.filename !== 'string'
      || rawMessage.filename.includes('..')
      || !EXPORT_IMAGE_FILENAME_RE.test(rawMessage.filename)
    ) {
      return { ok: false, error: 'phytory:stage-export-image requires a safe .png basename filename' };
    }
    if (typeof rawMessage.dataUrl !== 'string') {
      return { ok: false, error: 'phytory:stage-export-image requires a PNG base64 dataUrl string' };
    }
    if (utf8ByteLength(rawMessage.dataUrl) > MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES) {
      return {
        ok: false,
        error: `phytory:stage-export-image.dataUrl exceeds max size of ${MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES} bytes`,
      };
    }
    const dataUrlMatch = EXPORT_IMAGE_PNG_DATA_URL_RE.exec(rawMessage.dataUrl);
    if (!dataUrlMatch || dataUrlMatch[1].length < 16) {
      return {
        ok: false,
        error: 'phytory:stage-export-image.dataUrl must be a valid non-empty image/png base64 data URL',
      };
    }
    return {
      ok: true,
      event: {
        type: 'phytory:stage-export-image',
        panelId,
        filename: rawMessage.filename,
        mimeType: 'image/png',
        dataUrl: rawMessage.dataUrl,
        readOnly: true,
      },
    };
  }

  // phytory:stage-send-canvas
  for (const k of Object.keys(rawMessage)) {
    if (!['type', 'panelId', 'report', 'readOnly'].includes(k)) {
      return { ok: false, error: `phytory:stage-send-canvas contains unsupported field "${k}"` };
    }
  }
  if (!isPlainObject(rawMessage.report)) {
    return { ok: false, error: 'phytory:stage-send-canvas requires a report object' };
  }
  for (const rk of Object.keys(rawMessage.report)) {
    if (!['id', 'title', 'subtitle', 'badge', 'blocks', 'provenance'].includes(rk)) {
      return { ok: false, error: `phytory:stage-send-canvas.report contains unsupported field "${rk}"` };
    }
  }
  const id = typeof rawMessage.report.id === 'string' ? rawMessage.report.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: 'phytory:stage-send-canvas.report requires a valid id' };
  }
  const title = cleanShortString(rawMessage.report.title, 160);
  if (!title) {
    return { ok: false, error: 'phytory:stage-send-canvas.report requires a safe non-empty title' };
  }
  let subtitle;
  if (rawMessage.report.subtitle !== undefined) {
    subtitle = cleanShortString(rawMessage.report.subtitle, 240);
    if (!subtitle) return { ok: false, error: 'phytory:stage-send-canvas.report.subtitle is invalid' };
  }
  let badge;
  if (rawMessage.report.badge !== undefined) {
    badge = cleanShortString(rawMessage.report.badge, 64);
    if (!badge) return { ok: false, error: 'phytory:stage-send-canvas.report.badge is invalid' };
  }
  if (!Array.isArray(rawMessage.report.blocks) || rawMessage.report.blocks.length === 0 || rawMessage.report.blocks.length > MAX_STAGE_BLOCKS) {
    return { ok: false, error: `phytory:stage-send-canvas.report.blocks must be an array of 1..${MAX_STAGE_BLOCKS} blocks` };
  }
  const blocks = [];
  const seenBlockIds = new Set();
  for (let i = 0; i < rawMessage.report.blocks.length; i += 1) {
    const check = validateStageBlock(rawMessage.report.blocks[i], i);
    if (!check.ok) return { ok: false, error: check.error };
    if (seenBlockIds.has(check.block.id)) {
      return { ok: false, error: `Duplicate block id "${check.block.id}" in phytory:stage-send-canvas` };
    }
    seenBlockIds.add(check.block.id);
    blocks.push(check.block);
  }
  let provenance;
  if (rawMessage.report.provenance !== undefined) {
    if (!isPlainObject(rawMessage.report.provenance)) {
      return { ok: false, error: 'phytory:stage-send-canvas.report.provenance must be a flat plain object' };
    }
    const provEntries = Object.entries(rawMessage.report.provenance);
    if (provEntries.length > 24) {
      return { ok: false, error: 'phytory:stage-send-canvas.report.provenance supports at most 24 entries' };
    }
    provenance = {};
    for (const [pk, pv] of provEntries) {
      const cleanKey = cleanShortString(pk, 64);
      if (!cleanKey) return { ok: false, error: `Invalid provenance key "${pk}"` };
      if (typeof pv === 'boolean' || (typeof pv === 'number' && Number.isFinite(pv))) {
        provenance[cleanKey] = pv;
      } else if (typeof pv === 'string') {
        const cleanVal = cleanShortString(pv, 256);
        if (!cleanVal) return { ok: false, error: `Invalid provenance value for "${pk}"` };
        provenance[cleanKey] = cleanVal;
      } else {
        return { ok: false, error: `Provenance "${pk}" must be a primitive value` };
      }
    }
  }
  return {
    ok: true,
    event: {
      type: 'phytory:stage-send-canvas',
      panelId,
      report: {
        id,
        title,
        ...(subtitle ? { subtitle } : {}),
        ...(badge ? { badge } : {}),
        blocks,
        ...(provenance ? { provenance } : {}),
      },
      readOnly: true,
    },
  };
}

/**
 * Validate lightweight explicit Stage Context chip metadata (ADR-0020).
 * Strictly forbids raw data table rows or uncontrolled blobs.
 */
export function validateStageContextChipPayload(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 400, forbidDynamicKeys: true })) {
    return { ok: false, error: 'StageContextChipPayload must be a safe plain object' };
  }
  if (containsUnsafeHtmlOrScript(raw, { maxDepth: 6, maxNodes: 400 })) {
    return { ok: false, error: 'StageContextChipPayload must not contain raw HTML or script' };
  }
  const allowedKeys = new Set([
    'workspaceId',
    'stageViewId',
    'stageViewTitle',
    'analysisIndexFingerprint',
    'excludeSemanticMissing',
    'sharedFilters',
    'focusedEntity',
    'selectedVariable',
    'activeReportId',
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowedKeys.has(k)) {
      return { ok: false, error: `StageContextChipPayload contains unsupported field "${k}" (raw data tables are forbidden)` };
    }
  }
  const serialized = JSON.stringify(raw);
  if (utf8ByteLength(serialized) > MAX_STAGE_CONTEXT_CHIP_BYTES) {
    return { ok: false, error: `StageContextChipPayload exceeds max size of ${MAX_STAGE_CONTEXT_CHIP_BYTES} bytes` };
  }
  const workspaceId = cleanShortString(raw.workspaceId, 128);
  if (!workspaceId) {
    return { ok: false, error: 'StageContextChipPayload requires a safe non-empty workspaceId' };
  }
  if (typeof raw.excludeSemanticMissing !== 'boolean') {
    return { ok: false, error: 'StageContextChipPayload.excludeSemanticMissing must be a boolean' };
  }
  const filtersCheck = validateSharedFiltersMap(raw.sharedFilters ?? {}, { label: 'StageContextChipPayload.sharedFilters' });
  if (!filtersCheck.ok) return { ok: false, error: filtersCheck.error };

  const out = {
    workspaceId,
    excludeSemanticMissing: raw.excludeSemanticMissing,
    sharedFilters: filtersCheck.filters,
  };
  if (raw.stageViewId !== undefined && raw.stageViewId !== null) {
    const viewId = typeof raw.stageViewId === 'string' ? raw.stageViewId.trim() : '';
    if (!viewId || !REPORT_ID_RE.test(viewId)) {
      return { ok: false, error: 'StageContextChipPayload.stageViewId is invalid' };
    }
    out.stageViewId = viewId;
  }
  if (raw.stageViewTitle !== undefined && raw.stageViewTitle !== null) {
    const vt = cleanShortString(raw.stageViewTitle, 120);
    if (!vt) return { ok: false, error: 'StageContextChipPayload.stageViewTitle is invalid' };
    out.stageViewTitle = vt;
  }
  if (raw.analysisIndexFingerprint !== undefined && raw.analysisIndexFingerprint !== null) {
    const fp = cleanShortString(raw.analysisIndexFingerprint, 160);
    if (!fp) return { ok: false, error: 'StageContextChipPayload.analysisIndexFingerprint is invalid' };
    out.analysisIndexFingerprint = fp;
  }
  if (raw.focusedEntity !== undefined) {
    const feCheck = validateFocusEntityObject(raw.focusedEntity, { label: 'StageContextChipPayload.focusedEntity', allowNull: true });
    if (!feCheck.ok) return { ok: false, error: feCheck.error };
    out.focusedEntity = feCheck.entity;
  }
  if (raw.selectedVariable !== undefined) {
    if (raw.selectedVariable === null) {
      out.selectedVariable = null;
    } else if (isPlainObject(raw.selectedVariable)) {
      for (const vk of Object.keys(raw.selectedVariable)) {
        if (!['name', 'label', 'group', 'missingCodes'].includes(vk)) {
          return { ok: false, error: `StageContextChipPayload.selectedVariable has unsupported field "${vk}"` };
        }
      }
      const name = typeof raw.selectedVariable.name === 'string' ? raw.selectedVariable.name.trim() : '';
      if (!name || !VARIABLE_NAME_RE.test(name)) {
        return { ok: false, error: 'StageContextChipPayload.selectedVariable.name is invalid' };
      }
      const label = cleanShortString(raw.selectedVariable.label ?? name, 200);
      if (!label) return { ok: false, error: 'StageContextChipPayload.selectedVariable.label is invalid' };
      const sv = { name, label };
      if (raw.selectedVariable.group !== undefined) {
        const g = cleanShortString(raw.selectedVariable.group, 120);
        if (!g) return { ok: false, error: 'StageContextChipPayload.selectedVariable.group is invalid' };
        sv.group = g;
      }
      if (raw.selectedVariable.missingCodes !== undefined) {
        if (!Array.isArray(raw.selectedVariable.missingCodes) || raw.selectedVariable.missingCodes.length > 32) {
          return { ok: false, error: 'StageContextChipPayload.selectedVariable.missingCodes must be an array (<= 32)' };
        }
        const mcs = [];
        for (const c of raw.selectedVariable.missingCodes) {
          if (typeof c === 'number' && Number.isFinite(c)) {
            mcs.push(c);
          } else if (typeof c === 'string') {
            const cleanC = cleanShortString(c, 64);
            if (!cleanC) return { ok: false, error: 'StageContextChipPayload.selectedVariable.missingCodes contains invalid string' };
            mcs.push(cleanC);
          } else {
            return { ok: false, error: 'StageContextChipPayload.selectedVariable.missingCodes entries must be string or finite number' };
          }
        }
        sv.missingCodes = mcs;
      }
      out.selectedVariable = sv;
    } else {
      return { ok: false, error: 'StageContextChipPayload.selectedVariable must be null or plain object' };
    }
  }
  if (raw.activeReportId !== undefined) {
    if (raw.activeReportId === null) {
      out.activeReportId = null;
    } else {
      const rid = typeof raw.activeReportId === 'string' ? raw.activeReportId.trim() : '';
      if (!rid || !REPORT_ID_RE.test(rid)) {
        return { ok: false, error: 'StageContextChipPayload.activeReportId is invalid' };
      }
      out.activeReportId = rid;
    }
  }
  return { ok: true, payload: out };
}

/**
 * Validate Canvas snapshot / View Replay provenance context (ADR-0020).
 */
export function validateCanvasReplayContext(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 500, forbidDynamicKeys: true })) {
    return { ok: false, error: 'CanvasReplayContext must be a safe plain object' };
  }
  if (containsUnsafeHtmlOrScript(raw, { maxDepth: 6, maxNodes: 500 })) {
    return { ok: false, error: 'CanvasReplayContext must not contain raw HTML or script' };
  }
  const allowedKeys = new Set([
    'version',
    'workspaceId',
    'stageViewId',
    'reportId',
    'packId',
    'analysisIndexFingerprint',
    'excludeSemanticMissing',
    'sharedFilters',
    'cardFilters',
    'focusedEntity',
    'sourceSessionId',
    'capturedAt',
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowedKeys.has(k)) {
      return { ok: false, error: `CanvasReplayContext contains unsupported field "${k}"` };
    }
  }
  const serialized = JSON.stringify(raw);
  if (utf8ByteLength(serialized) > MAX_CANVAS_REPLAY_CONTEXT_BYTES) {
    return { ok: false, error: `CanvasReplayContext exceeds max size of ${MAX_CANVAS_REPLAY_CONTEXT_BYTES} bytes` };
  }
  if (raw.version !== 1) {
    return { ok: false, error: `CanvasReplayContext.version must be 1 (got "${String(raw.version)}")` };
  }
  const workspaceId = cleanShortString(raw.workspaceId, 128);
  if (!workspaceId) {
    return { ok: false, error: 'CanvasReplayContext requires a safe non-empty workspaceId' };
  }
  const capturedAt = cleanShortString(raw.capturedAt, 64);
  if (!capturedAt) {
    return { ok: false, error: 'CanvasReplayContext requires a valid capturedAt timestamp string' };
  }

  const out = { version: 1, workspaceId, capturedAt };
  if (raw.stageViewId !== undefined && raw.stageViewId !== null) {
    const vid = typeof raw.stageViewId === 'string' ? raw.stageViewId.trim() : '';
    if (!vid || !REPORT_ID_RE.test(vid)) return { ok: false, error: 'CanvasReplayContext.stageViewId is invalid' };
    out.stageViewId = vid;
  }
  if (raw.reportId !== undefined && raw.reportId !== null) {
    const rid = typeof raw.reportId === 'string' ? raw.reportId.trim() : '';
    if (!rid || !REPORT_ID_RE.test(rid)) return { ok: false, error: 'CanvasReplayContext.reportId is invalid' };
    out.reportId = rid;
  }
  if (raw.packId !== undefined && raw.packId !== null) {
    const pid = typeof raw.packId === 'string' ? raw.packId.trim() : '';
    if (!pid || !PACK_ID_RE.test(pid)) return { ok: false, error: 'CanvasReplayContext.packId is invalid' };
    out.packId = pid;
  }
  if (raw.analysisIndexFingerprint !== undefined && raw.analysisIndexFingerprint !== null) {
    const fp = cleanShortString(raw.analysisIndexFingerprint, 160);
    if (!fp) return { ok: false, error: 'CanvasReplayContext.analysisIndexFingerprint is invalid' };
    out.analysisIndexFingerprint = fp;
  }
  if (raw.excludeSemanticMissing !== undefined) {
    if (typeof raw.excludeSemanticMissing !== 'boolean') {
      return { ok: false, error: 'CanvasReplayContext.excludeSemanticMissing must be a boolean' };
    }
    out.excludeSemanticMissing = raw.excludeSemanticMissing;
  }
  if (raw.sharedFilters !== undefined && raw.sharedFilters !== null) {
    const sfCheck = validateSharedFiltersMap(raw.sharedFilters, { label: 'CanvasReplayContext.sharedFilters' });
    if (!sfCheck.ok) return { ok: false, error: sfCheck.error };
    out.sharedFilters = sfCheck.filters;
  }
  if (raw.cardFilters !== undefined && raw.cardFilters !== null) {
    const cfCheck = validateSharedFiltersMap(raw.cardFilters, { label: 'CanvasReplayContext.cardFilters' });
    if (!cfCheck.ok) return { ok: false, error: cfCheck.error };
    out.cardFilters = cfCheck.filters;
  }
  if (raw.focusedEntity !== undefined) {
    const feCheck = validateFocusEntityObject(raw.focusedEntity, { label: 'CanvasReplayContext.focusedEntity', allowNull: true });
    if (!feCheck.ok) return { ok: false, error: feCheck.error };
    out.focusedEntity = feCheck.entity;
  }
  if (raw.sourceSessionId !== undefined && raw.sourceSessionId !== null) {
    const sid = cleanShortString(raw.sourceSessionId, 128);
    if (!sid) return { ok: false, error: 'CanvasReplayContext.sourceSessionId is invalid' };
    out.sourceSessionId = sid;
  }
  return { ok: true, context: out };
}
