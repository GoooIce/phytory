/**
 * Read-only Stage Action validators, IsolatedDomainPanel return postMessage
 * contracts, explicit Stage Context chips, and Canvas View Replay provenance validators.
 */
import {
  CARD_SPAN_SET,
  CONTROL_CHAR_RE,
  FILTER_KEY_RE,
  MAX_CANVAS_REPLAY_CONTEXT_BYTES,
  MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES,
  MAX_ISOLATED_PANEL_MESSAGE_BYTES,
  MAX_REPORT_FILTERS,
  MAX_STAGE_BLOCKS,
  MAX_STAGE_CONTEXT_CHIP_BYTES,
  REPORT_ID_RE,
  STRICT_CONTROL_CHAR_RE,
  VARIABLE_NAME_RE,
  VIEW_SLUG_RE,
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

const EXPORT_IMAGE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.png$/;
const EXPORT_IMAGE_PNG_DATA_URL_RE = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/;
const ASSET_READ_REQ_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanBoundedText(value, maxLength, { allowMultiline = false } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  if (allowMultiline ? CONTROL_CHAR_RE.test(trimmed) : STRICT_CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function parseSandboxFocusEntity(raw) {
  if (raw === null) return { ok: true, entity: null };
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'focusEntity must be a plain object or null' };
  }
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key || !FILTER_KEY_RE.test(key)) {
    return { ok: false, error: `focusEntity.key must match ${FILTER_KEY_RE.source}` };
  }
  let value = null;
  if (typeof raw.value === 'string') {
    value = cleanBoundedText(raw.value, 128);
  } else if (typeof raw.value === 'number' && Number.isFinite(raw.value)) {
    value = String(raw.value);
  }
  if (!value) {
    return { ok: false, error: 'focusEntity.value must be a non-empty string or finite number' };
  }
  let label;
  if (raw.label !== undefined) {
    label = cleanBoundedText(raw.label, 160);
    if (!label) return { ok: false, error: 'focusEntity.label is invalid' };
  }
  return {
    ok: true,
    entity: {
      key,
      value,
      ...(label ? { label } : {}),
    },
  };
}

function parseFlatPrimitiveRecord(raw, label, maxEntries = 24) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: `${label} must be a flat plain object` };
  }
  const entries = Object.entries(raw);
  if (entries.length > maxEntries) {
    return { ok: false, error: `${label} supports at most ${maxEntries} entries` };
  }
  const out = {};
  for (const [rawKey, rawVal] of entries) {
    if (FORBIDDEN_MAP_KEYS.has(rawKey)) {
      return { ok: false, error: `${label} contains forbidden key "${rawKey}"` };
    }
    const cleanKey = cleanBoundedText(rawKey, 64);
    if (!cleanKey || FORBIDDEN_MAP_KEYS.has(cleanKey)) {
      return { ok: false, error: `${label} invalid key "${rawKey}"` };
    }
    if (typeof rawVal === 'boolean' || (typeof rawVal === 'number' && Number.isFinite(rawVal))) {
      out[cleanKey] = rawVal;
    } else if (typeof rawVal === 'string') {
      const cleanVal = cleanBoundedText(rawVal, 256);
      if (!cleanVal) return { ok: false, error: `${label}["${rawKey}"] is invalid` };
      out[cleanKey] = cleanVal;
    } else {
      return { ok: false, error: `${label}["${rawKey}"] must be primitive (string/number/boolean)` };
    }
  }
  return { ok: true, record: out };
}

/**
 * Fail-closed validator for all 7 base read-only Stage Actions:
 * `focus_report`, `set_report_filters`, `emit_composed_report`, `pin_report`,
 * `set_shared_filters`, `switch_stage_view`, `focus_entity`.
 */
export function validateStageAction(rawAction, options = {}) {
  const safeOptions = isPlainObject(options) ? options : {};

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
    if (Array.isArray(safeOptions.filterDefs)) {
      const checked = validateReportFilterValues(safeOptions.filterDefs, rawAction.filters);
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
        filterDefs: safeOptions.sharedFilterDefs ?? safeOptions.filterDefs ?? null,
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
      'viewId',
      'span',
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
      'viewId',
      'span',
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

    const rawViewId = reportInput.viewId !== undefined ? reportInput.viewId : rawAction.viewId;
    let viewId;
    if (rawViewId !== undefined && rawViewId !== null) {
      const cleanViewId = typeof rawViewId === 'string' ? rawViewId.trim() : '';
      if (!cleanViewId || cleanViewId.includes('..') || !VIEW_SLUG_RE.test(cleanViewId)) {
        return { ok: false, error: `emit_composed_report has invalid viewId "${String(rawViewId)}"` };
      }
      viewId = cleanViewId;
    }

    const rawSpan = reportInput.span !== undefined ? reportInput.span : rawAction.span;
    let span;
    if (rawSpan !== undefined && rawSpan !== null) {
      const cleanSpan = typeof rawSpan === 'string' ? rawSpan.trim() : '';
      if (!CARD_SPAN_SET.has(cleanSpan)) {
        return { ok: false, error: `emit_composed_report has invalid span "${String(rawSpan)}"` };
      }
      span = cleanSpan;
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
          ...(viewId ? { viewId } : {}),
          ...(span ? { span } : {}),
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

  return { ok: false, error: `Unknown stage action "${actionName}"` };
}

/**
 * Single lean allowlist parser for all sandboxed micro-app return `postMessage` payloads
 * (ADR-0020 / ADR-0022 / ADR-0034, Ticket #256).
 *
 * Enforces ONLY the protocol-level guardrails:
 *   1. Strict `switch (msg.type)` action allowlist across all 8 sandbox return messages,
 *      extracting only known typed fields per action (unified `panelId <= 128` via `REPORT_ID_RE`,
 *      ignoring unknown extra fields).
 *   2. Safe relative `relPath` confinement on `phytory:stage-read-asset` (backed by server-side
 *      `confined-asset-resolver`).
 *   3. `data:image/png;base64,` format, safe `.png` basename, and 4 MB byte-size cap on
 *      `phytory:stage-export-image` (128 KB cap on non-image control messages).
 */
export function parseSandboxReturnMessage(rawMessage, options = {}) {
  if (!isPlainObject(rawMessage)) {
    return { ok: false, error: 'Sandbox return message must be a plain object' };
  }

  const type = typeof rawMessage.type === 'string' ? rawMessage.type.trim() : '';
  const isExportImage = type === 'phytory:stage-export-image';
  const byteCeiling = isExportImage ? MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES : MAX_ISOLATED_PANEL_MESSAGE_BYTES;
  const maxBytes = Number.isInteger(options?.maxBytes) && options.maxBytes > 0
    ? Math.min(options.maxBytes, byteCeiling)
    : byteCeiling;

  if (!isExportImage) {
    let serialized;
    try {
      serialized = JSON.stringify(rawMessage);
    } catch {
      return { ok: false, error: 'Sandbox return message is not JSON-serializable' };
    }
    if (typeof serialized !== 'string' || utf8ByteLength(serialized) > maxBytes) {
      return { ok: false, error: `Sandbox return message exceeds max size of ${maxBytes} bytes` };
    }
  }

  const panelId = typeof rawMessage.panelId === 'string' ? rawMessage.panelId.trim() : '';
  if (!panelId || !REPORT_ID_RE.test(panelId)) {
    return { ok: false, error: 'Sandbox return message requires a valid panelId (1..128 chars)' };
  }
  const expectedPanelId = typeof options?.expectedPanelId === 'string' ? options.expectedPanelId.trim() : '';
  if (expectedPanelId && panelId !== expectedPanelId) {
    return {
      ok: false,
      error: `Sandbox return message panelId "${panelId}" does not match expected "${expectedPanelId}"`,
    };
  }

  switch (type) {
    case 'phytory:stage-select': {
      if (rawMessage.focusEntity === undefined && rawMessage.sharedFilters === undefined) {
        return { ok: false, error: 'phytory:stage-select requires focusEntity and/or sharedFilters' };
      }
      let focusEntity;
      if (rawMessage.focusEntity !== undefined) {
        const feCheck = parseSandboxFocusEntity(rawMessage.focusEntity);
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

    case 'phytory:stage-cite': {
      if (!isPlainObject(rawMessage.citation)) {
        return { ok: false, error: 'phytory:stage-cite requires a citation object' };
      }
      const title = cleanBoundedText(rawMessage.citation.title, 160);
      if (!title) return { ok: false, error: 'phytory:stage-cite.citation requires a non-empty title' };
      const summary = cleanBoundedText(rawMessage.citation.summary, 1000, { allowMultiline: true });
      if (!summary) return { ok: false, error: 'phytory:stage-cite.citation requires a non-empty summary' };

      const citation = { title, summary };
      if (rawMessage.citation.entityId !== undefined) {
        const entityId = cleanBoundedText(String(rawMessage.citation.entityId), 128);
        if (!entityId) return { ok: false, error: 'phytory:stage-cite.citation.entityId is invalid' };
        citation.entityId = entityId;
      }
      if (rawMessage.citation.entityLabel !== undefined) {
        const entityLabel = cleanBoundedText(rawMessage.citation.entityLabel, 160);
        if (!entityLabel) return { ok: false, error: 'phytory:stage-cite.citation.entityLabel is invalid' };
        citation.entityLabel = entityLabel;
      }
      if (rawMessage.citation.fields !== undefined) {
        const fieldsCheck = parseFlatPrimitiveRecord(
          rawMessage.citation.fields,
          'phytory:stage-cite.citation.fields',
          24,
        );
        if (!fieldsCheck.ok) return { ok: false, error: fieldsCheck.error };
        citation.fields = fieldsCheck.record;
      }

      let draftPrompt;
      if (rawMessage.draftPrompt !== undefined) {
        draftPrompt = cleanBoundedText(rawMessage.draftPrompt, 1000, { allowMultiline: true });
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

    case 'phytory:stage-prefill': {
      const draftPrompt = cleanBoundedText(rawMessage.draftPrompt, 1000, { allowMultiline: true });
      if (!draftPrompt) {
        return { ok: false, error: 'phytory:stage-prefill requires a non-empty draftPrompt (<= 1000 chars)' };
      }
      return {
        ok: true,
        event: {
          type: 'phytory:stage-prefill',
          panelId,
          draftPrompt,
          readOnly: true,
        },
      };
    }

    case 'phytory:stage-action-request': {
      const actionCheck = validateStageAction(rawMessage.stageAction, {
        filterDefs: options?.filterDefs,
        sharedFilterDefs: options?.sharedFilterDefs,
      });
      if (!actionCheck.ok) return { ok: false, error: actionCheck.error };
      return {
        ok: true,
        event: {
          type: 'phytory:stage-action-request',
          panelId,
          stageAction: actionCheck.action,
          readOnly: true,
        },
      };
    }

    case 'phytory:stage-presentation': {
      if (typeof rawMessage.active !== 'boolean') {
        return { ok: false, error: 'phytory:stage-presentation requires a boolean active field' };
      }
      let notice;
      if (rawMessage.notice !== undefined) {
        notice = cleanBoundedText(rawMessage.notice, 200);
        if (!notice) {
          return { ok: false, error: 'phytory:stage-presentation.notice must be a single-line string within 200 characters' };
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

    case 'phytory:stage-export-image': {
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
      if (utf8ByteLength(rawMessage.dataUrl) > maxBytes) {
        return {
          ok: false,
          error: `phytory:stage-export-image.dataUrl exceeds max size of ${maxBytes} bytes`,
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

    case 'phytory:stage-send-canvas': {
      if (!isPlainObject(rawMessage.report)) {
        return { ok: false, error: 'phytory:stage-send-canvas requires a report object' };
      }
      const id = typeof rawMessage.report.id === 'string' ? rawMessage.report.id.trim() : '';
      if (!id || !REPORT_ID_RE.test(id)) {
        return { ok: false, error: 'phytory:stage-send-canvas.report requires a valid id' };
      }
      const title = cleanBoundedText(rawMessage.report.title, 160);
      if (!title) {
        return { ok: false, error: 'phytory:stage-send-canvas.report requires a non-empty title' };
      }
      let subtitle;
      if (rawMessage.report.subtitle !== undefined) {
        subtitle = cleanBoundedText(rawMessage.report.subtitle, 240);
        if (!subtitle) return { ok: false, error: 'phytory:stage-send-canvas.report.subtitle is invalid' };
      }
      let badge;
      if (rawMessage.report.badge !== undefined) {
        badge = cleanBoundedText(rawMessage.report.badge, 64);
        if (!badge) return { ok: false, error: 'phytory:stage-send-canvas.report.badge is invalid' };
      }
      if (
        !Array.isArray(rawMessage.report.blocks)
        || rawMessage.report.blocks.length === 0
        || rawMessage.report.blocks.length > MAX_STAGE_BLOCKS
      ) {
        return {
          ok: false,
          error: `phytory:stage-send-canvas.report.blocks must be an array of 1..${MAX_STAGE_BLOCKS} blocks`,
        };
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
        const provCheck = parseFlatPrimitiveRecord(
          rawMessage.report.provenance,
          'phytory:stage-send-canvas.report.provenance',
          24,
        );
        if (!provCheck.ok) return { ok: false, error: provCheck.error };
        provenance = provCheck.record;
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

    case 'phytory:stage-read-asset': {
      const requestId = typeof rawMessage.requestId === 'string' ? rawMessage.requestId.trim() : '';
      if (!requestId || !ASSET_READ_REQ_ID_RE.test(requestId)) {
        return { ok: false, error: 'phytory:stage-read-asset requires a valid requestId' };
      }
      const scope = rawMessage.scope === 'artifact'
        ? 'artifact'
        : (rawMessage.scope === undefined || rawMessage.scope === 'workspace' ? 'workspace' : null);
      if (!scope) {
        return { ok: false, error: 'phytory:stage-read-asset scope must be "workspace" or "artifact"' };
      }
      if (typeof rawMessage.relPath !== 'string') {
        return { ok: false, error: 'phytory:stage-read-asset requires a string relPath' };
      }
      const trimmedRel = rawMessage.relPath.trim().replace(/^\.\//, '');
      if (
        !trimmedRel
        || trimmedRel.length > 512
        || trimmedRel.startsWith('/')
        || trimmedRel.includes('\\')
        || trimmedRel.includes('?')
        || trimmedRel.includes('#')
        || STRICT_CONTROL_CHAR_RE.test(trimmedRel)
        || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmedRel)
        || trimmedRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
      ) {
        return { ok: false, error: 'phytory:stage-read-asset relPath must be a confined relative path' };
      }
      return {
        ok: true,
        event: {
          type: 'phytory:stage-read-asset',
          panelId,
          requestId,
          relPath: trimmedRel,
          scope,
          readOnly: true,
        },
      };
    }

    default:
      return {
        ok: false,
        error: `Unsupported sandbox return message "${String(rawMessage.type)}"`,
      };
  }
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
