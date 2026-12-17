/**
 * Zero-dependency pure-ESM contract for ADR-0032 Generative Exploration Blocks
 * (`phytory-ui` streaming/settled line-oriented positional grammar, banned-primitive
 * security interceptor, provenance-locked anti-spoofing guard, pure state/expression
 * evaluator, and deterministic system prompt slice compiler).
 */
const BASE_STAGE_ACTIONS = Object.freeze([
  'focus_report',
  'emit_composed_report',
  'pin_report',
  'set_shared_filters',
  'switch_stage_view',
  'focus_entity',
]);
const FILTER_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const PACK_STAGE_ACTION_NAME_RE = /^([a-z0-9][a-z0-9-]{0,63}):([a-z][a-z0-9_]{0,63})$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// eslint-disable-next-line no-control-regex
const STRICT_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const MAX_STAGE_BLOCKS = 24;

const FORBIDDEN_DYNAMIC_KEYS = new Set([
  'html',
  'rawHtml',
  'raw_html',
  'innerHTML',
  'outerHTML',
  'dangerouslySetInnerHTML',
  'script',
  'javascript',
  'js',
  'eval',
  'handler',
  'fn',
  'function',
]);

const UNSAFE_HTML_TAG_RE = /<\/?(?:script|iframe|object|embed|svg|style|link|meta|base|form|input|button|textarea|select|applet|frame|frameset|img|video|audio|source|canvas|div|span|p|a|table|tr|td|th|h[1-6]|body|html|head|marquee|details|template|dialog|portal)\b[^>]*>/i;
const UNSAFE_HTML_OPEN_PREFIX_RE = /<(?:script|iframe|object|embed|svg|style|link|meta|base|form|applet|frame|frameset)\b/i;
const UNSAFE_EVENT_ATTR_RE = /<[a-z][a-z0-9-]*\b[^>]*\bon[a-z]+\s*=/i;
const UNSAFE_URI_SCHEME_RE = /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*text\/html\b|\bsrcdoc\s*=/i;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasUnsafeTree(root, { maxDepth = 16, maxNodes = 4000, forbidDynamicKeys = false } = {}) {
  const stack = [{ value: root, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) return true;
    if (typeof value === 'number' && !Number.isFinite(value)) return true;
    if (typeof value === 'function' || typeof value === 'symbol') return true;
    if (value && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          stack.push({ value: value[i], depth: depth + 1 });
        }
      } else {
        if (!isPlainObject(value)) return true;
        for (const key of Object.getOwnPropertyNames(value)) {
          if (key === '__proto__' || key === 'prototype' || key === 'constructor') return true;
          if (forbidDynamicKeys && FORBIDDEN_DYNAMIC_KEYS.has(key)) return true;
          stack.push({ value: value[key], depth: depth + 1 });
        }
      }
    }
  }
  return false;
}

function containsUnsafeHtmlOrScript(value, { maxDepth = 16, maxNodes = 4000 } = {}) {
  const stack = [{ value, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const { value: cur, depth } = stack.pop();
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) return true;
    if (typeof cur === 'string') {
      if (
        UNSAFE_HTML_TAG_RE.test(cur)
        || UNSAFE_HTML_OPEN_PREFIX_RE.test(cur)
        || UNSAFE_EVENT_ATTR_RE.test(cur)
        || UNSAFE_URI_SCHEME_RE.test(cur)
      ) {
        return true;
      }
      continue;
    }
    if (cur && typeof cur === 'object') {
      if (Array.isArray(cur)) {
        for (let i = 0; i < cur.length; i += 1) {
          stack.push({ value: cur[i], depth: depth + 1 });
        }
      } else {
        for (const key of Object.keys(cur)) {
          if (FORBIDDEN_DYNAMIC_KEYS.has(key)) return true;
          stack.push({ value: cur[key], depth: depth + 1 });
        }
      }
    }
  }
  return false;
}

function cleanShortString(value, maxLength) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  if (STRICT_CONTROL_CHAR_RE.test(trimmed)) return null;
  if (containsUnsafeHtmlOrScript(trimmed)) return null;
  return trimmed;
}

function utf8ByteLength(text) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

export const PHYTORY_UI_SCHEMA_VERSION = 'phytory-ui/1';
export const PHYTORY_UI_FENCE_LANG = 'phytory-ui';
export const MAX_PHYTORY_UI_CODE_BYTES = 32_768;
export const MAX_PHYTORY_UI_NODES = MAX_STAGE_BLOCKS;
export const MAX_PHYTORY_UI_STATE_VARS = 16;
export const MAX_PHYTORY_UI_EXPR_DEPTH = 16;
export const MAX_PHYTORY_UI_BATCH_ACTIONS = 4;
export const MAX_PHYTORY_UI_LABEL_CHARS = 120;
export const MAX_PHYTORY_UI_UNIT_CHARS = 32;
export const MAX_PHYTORY_UI_PLACEHOLDER_CHARS = 160;
export const MAX_PHYTORY_UI_SEARCH_QUERY_CHARS = 200;
export const MAX_PHYTORY_UI_DESCRIPTION_CHARS = 240;
export const MAX_PHYTORY_UI_COLUMN_NAME_CHARS = 128;
export const MAX_PHYTORY_UI_TABLE_OPTION_COLUMNS = 32;
export const PHYTORY_UI_FILTER_KEY_RE = FILTER_KEY_RE;
export const DATA_TABLE_OPTION_KEYS = Object.freeze([
  'sortable',
  'defaultSort',
  'searchQuery',
  'searchColumns',
  'minColumn',
  'minValue',
  'maxColumn',
  'maxValue',
  'filterColumn',
  'filterValue',
  'entityKey',
  'entityValueColumn',
  'entityLabelColumn',
]);

export const BANNED_PHYTORY_UI_CONSTRUCTS = Object.freeze([
  'Query',
  'Mutation',
]);

export const BANNED_PHYTORY_UI_ACTIONS = Object.freeze([
  'Run',
  'OpenUrl',
]);

export const ALLOWED_PHYTORY_UI_ACTIONS = Object.freeze([
  'Set',
  'Reset',
  'StageAction',
  'CiteEntity',
  'PrefillFollowup',
  'ToAssistant',
]);

export const PROVENANCE_LOCKED_BLOCK_NAMES = Object.freeze([
  'DeliveryBrief',
  'DeliveryBriefRoot',
  'DeliveryEvidenceBlock',
  'DeliveryMergeDangerBlock',
  'EvidenceSpecimen',
  'EvidenceLocator',
  'LiteratureAuditCard',
  'PeerReviewChecklistCard',
  'ScientificPrediction',
  'ToolReadReceipt',
  'ToolReadReceiptBadge',
  'PublicationFigureViewer',
  'VerificationCriterion',
  'VerificationSources',
]);

export const WORKSPACE_DATA_ALLOWED_EXTENSIONS = Object.freeze([
  '.csv',
  '.tsv',
  '.json',
]);
export const MAX_WORKSPACE_DATA_SLICE_ROWS = 500;
export const DEFAULT_WORKSPACE_DATA_SLICE_ROWS = 200;
export const MAX_WORKSPACE_DATA_SLICE_OFFSET = 100_000;
export const PHYTORY_UI_VIEW_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const WORKSPACE_DATA_INDEX_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
const SAFE_SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const FORBIDDEN_WORKSPACE_DATA_SEGMENTS = new Set(['.git', 'node_modules', '.venv', '__pycache__']);
const FORBIDDEN_LEDGER_FRAGMENTS = Object.freeze([
  'human-records',
  'human-decisions',
  'human_records',
  'human_decisions',
]);
const WORKSPACE_DATA_OPTION_KEYS = new Set([
  'columns',
  'limit',
  'offset',
  'table',
  'analysisIndexId',
  'indexId',
  'filterColumn',
  'filterValue',
  'recordsKey',
]);
const FENCE_SPAN_SET = new Set(['full', 'wide', 'half', 'compact']);
const FENCE_PLACEMENT_SET = new Set(['inline', 'stage']);

const BANNED_CONSTRUCT_LOWER = new Set(BANNED_PHYTORY_UI_CONSTRUCTS.map((s) => s.toLowerCase()));
const BANNED_ACTION_LOWER = new Set(BANNED_PHYTORY_UI_ACTIONS.map((s) => s.toLowerCase()));
const PROVENANCE_LOCKED_LOWER = new Map(PROVENANCE_LOCKED_BLOCK_NAMES.map((s) => [s.toLowerCase(), s]));
const BASE_STAGE_ACTION_SET = new Set(BASE_STAGE_ACTIONS);
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const NODE_ID_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const STATE_VAR_RE = /^\$[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const PHYTORY_UI_STATE_VAR_RE = STATE_VAR_RE;
const BLOCK_NAME_RE = /^[A-Z][A-Za-z0-9_]{0,63}$/;
const RESERVED_NODE_IDS = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'Action',
  'WorkspaceData',
  'Query',
  'Mutation',
]);

export function isWorkspaceDataBinding(value) {
  return (
    isPlainObject(value)
    && value.__phytoryWorkspaceData === true
    && (value.sourceKind === 'file' || value.sourceKind === 'analysis_index')
  );
}

export function validateWorkspaceDataBinding(rawSource, rawOptions = undefined) {
  if (rawOptions !== undefined && rawOptions !== null) {
    if (
      !isPlainObject(rawOptions)
      || hasUnsafeTree(rawOptions, { forbidDynamicKeys: true })
      || containsUnsafeHtmlOrScript(rawOptions)
    ) {
      return {
        ok: false,
        securityError: true,
        error: 'WorkspaceData options must be a safe plain object without HTML or script',
      };
    }
    for (const key of Object.keys(rawOptions)) {
      if (!WORKSPACE_DATA_OPTION_KEYS.has(key)) {
        return {
          ok: false,
          securityError: false,
          error: `WorkspaceData options contains unsupported field "${key}"`,
        };
      }
    }
  }

  const opts = isPlainObject(rawOptions) ? rawOptions : {};
  let limit = DEFAULT_WORKSPACE_DATA_SLICE_ROWS;
  if (opts.limit !== undefined && opts.limit !== null) {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > MAX_WORKSPACE_DATA_SLICE_ROWS) {
      return {
        ok: false,
        securityError: false,
        error: `WorkspaceData limit must be an integer between 1 and ${MAX_WORKSPACE_DATA_SLICE_ROWS}`,
      };
    }
    limit = opts.limit;
  }

  let offset = 0;
  if (opts.offset !== undefined && opts.offset !== null) {
    if (!Number.isInteger(opts.offset) || opts.offset < 0 || opts.offset > MAX_WORKSPACE_DATA_SLICE_OFFSET) {
      return {
        ok: false,
        securityError: false,
        error: `WorkspaceData offset must be an integer between 0 and ${MAX_WORKSPACE_DATA_SLICE_OFFSET}`,
      };
    }
    offset = opts.offset;
  }

  let columns;
  if (opts.columns !== undefined && opts.columns !== null) {
    if (!Array.isArray(opts.columns) || opts.columns.length === 0 || opts.columns.length > 64) {
      return {
        ok: false,
        securityError: false,
        error: 'WorkspaceData columns must be a non-empty string array (1..64)',
      };
    }
    columns = [];
    for (const col of opts.columns) {
      const clean = cleanShortString(col, 128);
      if (!clean) {
        return {
          ok: false,
          securityError: false,
          error: 'WorkspaceData columns contains an invalid column name',
        };
      }
      columns.push(clean);
    }
  }

  let filterColumn;
  if (opts.filterColumn !== undefined && opts.filterColumn !== null) {
    filterColumn = cleanShortString(opts.filterColumn, 128);
    if (!filterColumn) {
      return {
        ok: false,
        securityError: false,
        error: 'WorkspaceData filterColumn must be a safe non-empty column name',
      };
    }
  }

  let filterValue;
  if (opts.filterValue !== undefined && opts.filterValue !== null && opts.filterValue !== '') {
    if (typeof opts.filterValue === 'boolean') {
      filterValue = opts.filterValue;
    } else if (typeof opts.filterValue === 'number') {
      if (!Number.isFinite(opts.filterValue)) {
        return { ok: false, securityError: false, error: 'WorkspaceData filterValue must be finite' };
      }
      filterValue = opts.filterValue;
    } else if (typeof opts.filterValue === 'string') {
      const cleanFilterVal = cleanShortString(opts.filterValue, 240);
      if (!cleanFilterVal) {
        return { ok: false, securityError: true, error: 'WorkspaceData filterValue contains disallowed content' };
      }
      filterValue = cleanFilterVal;
    } else {
      return { ok: false, securityError: false, error: 'WorkspaceData filterValue must be a scalar value' };
    }
  }

  let recordsKey;
  if (opts.recordsKey !== undefined && opts.recordsKey !== null) {
    recordsKey = cleanShortString(opts.recordsKey, 64);
    if (!recordsKey) {
      return { ok: false, securityError: false, error: 'WorkspaceData recordsKey is invalid' };
    }
  }

  const optIndexId = opts.analysisIndexId ?? opts.indexId;
  const trimmedSource = typeof rawSource === 'string' ? rawSource.trim() : '';
  const isAnalysisIndexPrefix = trimmedSource.toLowerCase().startsWith('analysis-index:');

  if (isAnalysisIndexPrefix || (optIndexId !== undefined && (!trimmedSource || trimmedSource === 'analysis-index'))) {
    if (recordsKey !== undefined) {
      return {
        ok: false,
        securityError: false,
        error: 'WorkspaceData recordsKey is only supported for file sources, not analysis_index',
      };
    }
    let rawIdxId = typeof optIndexId === 'string' ? optIndexId.trim() : '';
    let inlineTable = null;
    if (isAnalysisIndexPrefix) {
      const rest = trimmedSource.slice('analysis-index:'.length).trim();
      if (!rest || rest.includes('\\') || rest.includes('..') || STRICT_CONTROL_CHAR_RE.test(rest)) {
        return {
          ok: false,
          securityError: true,
          error: 'WorkspaceData Analysis Index identifier contains unsafe characters or path traversal',
        };
      }
      const parts = rest.split('/');
      if (parts.length > 2 || parts.some((p) => !p || p === '.' || p === '..')) {
        return {
          ok: false,
          securityError: true,
          error: 'WorkspaceData Analysis Index reference is malformed',
        };
      }
      rawIdxId = parts[0];
      if (parts.length === 2) inlineTable = parts[1];
    }
    if (
      !rawIdxId
      || rawIdxId.includes('..')
      || rawIdxId.includes('/')
      || rawIdxId.includes('\\')
      || !WORKSPACE_DATA_INDEX_ID_RE.test(rawIdxId)
    ) {
      return {
        ok: false,
        securityError: true,
        error: `Invalid WorkspaceData Analysis Index id "${String(rawIdxId)}"`,
      };
    }

    const rawTable = opts.table !== undefined && opts.table !== null ? opts.table : inlineTable;
    let table;
    if (rawTable !== undefined && rawTable !== null) {
      const cleanTable = typeof rawTable === 'string' ? rawTable.trim() : '';
      if (!cleanTable || !SAFE_SQL_IDENT_RE.test(cleanTable)) {
        return {
          ok: false,
          securityError: true,
          error: `WorkspaceData Analysis Index table "${String(rawTable)}" must be a safe SQL identifier`,
        };
      }
      table = cleanTable;
    }

    return {
      ok: true,
      binding: {
        __phytoryWorkspaceData: true,
        sourceKind: 'analysis_index',
        analysisIndexId: rawIdxId,
        ...(table ? { table } : {}),
        format: 'analysis_index',
        ...(columns ? { columns } : {}),
        limit,
        offset,
        ...(filterColumn ? { filterColumn } : {}),
        ...(filterValue !== undefined ? { filterValue } : {}),
      },
    };
  }

  if (typeof rawSource !== 'string' || !trimmedSource || trimmedSource.length > 1024) {
    return {
      ok: false,
      securityError: true,
      error: 'WorkspaceData source must be a non-empty workspace-relative path within 1024 characters',
    };
  }
  if (
    trimmedSource.includes('\0')
    || trimmedSource.includes('\\')
    || trimmedSource.startsWith('/')
    || /^[A-Za-z]:/.test(trimmedSource)
    || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmedSource)
    || STRICT_CONTROL_CHAR_RE.test(trimmedSource)
    || containsUnsafeHtmlOrScript(trimmedSource)
  ) {
    return {
      ok: false,
      securityError: true,
      error: 'WorkspaceData path must be a confined workspace-relative POSIX path (external URLs and absolute paths are forbidden)',
    };
  }

  const lowerPath = trimmedSource.toLowerCase();
  if (FORBIDDEN_LEDGER_FRAGMENTS.some((frag) => lowerPath.includes(frag))) {
    return {
      ok: false,
      securityError: true,
      error: 'WorkspaceData cannot access append-only human or hypothesis ledgers',
    };
  }

  const segments = trimmedSource.split('/');
  if (
    segments.some(
      (seg) =>
        seg === ''
        || seg === '.'
        || seg === '..'
        || FORBIDDEN_WORKSPACE_DATA_SEGMENTS.has(seg),
    )
  ) {
    return {
      ok: false,
      securityError: true,
      error: 'WorkspaceData path must not contain traversal or restricted workspace directories',
    };
  }

  const fileName = segments[segments.length - 1].toLowerCase();
  const matchedExt = WORKSPACE_DATA_ALLOWED_EXTENSIONS.find((ext) => fileName.endsWith(ext));
  if (!matchedExt) {
    return {
      ok: false,
      securityError: true,
      error: `WorkspaceData only supports workspace-relative ${WORKSPACE_DATA_ALLOWED_EXTENSIONS.join(', ')} files or analysis-index:<id>`,
    };
  }
  const format = matchedExt === '.tsv' ? 'tsv' : matchedExt === '.json' ? 'json' : 'csv';

  return {
    ok: true,
    binding: {
      __phytoryWorkspaceData: true,
      sourceKind: 'file',
      path: trimmedSource,
      format,
      ...(columns ? { columns } : {}),
      limit,
      offset,
      ...(filterColumn ? { filterColumn } : {}),
      ...(filterValue !== undefined ? { filterValue } : {}),
      ...(recordsKey ? { recordsKey } : {}),
    },
  };
}

/**
 * Parses a Markdown code fence info string such as:
 *   `phytory-ui`
 *   `phytory-ui viewId=cohort-overview title="队列总览" span=wide placement=stage`
 */
export function parsePhytoryUiFenceInfo(rawInfo) {
  const empty = {
    isPhytoryUi: false,
    viewId: null,
    title: null,
    placement: null,
    span: null,
  };
  if (typeof rawInfo !== 'string') return empty;
  const trimmed = rawInfo.trim();
  if (!trimmed) return empty;
  const langMatch = /^([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!langMatch || langMatch[1].toLowerCase() !== PHYTORY_UI_FENCE_LANG) {
    return empty;
  }
  const attrStr = (langMatch[2] ?? '').trim();
  if (!attrStr) {
    return {
      isPhytoryUi: true,
      viewId: null,
      title: null,
      placement: null,
      span: null,
    };
  }

  let viewId = null;
  let title = null;
  let placement = null;
  let span = null;

  const attrRe = /([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"']+))/g;
  let match;
  while ((match = attrRe.exec(attrStr)) !== null) {
    const key = match[1];
    const rawVal = (match[2] ?? match[3] ?? match[4] ?? '')
      .replace(/\\(["'\\])/g, '$1')
      .trim();
    if (!rawVal) continue;
    if (key === 'viewId' || key === 'view_id') {
      if (PHYTORY_UI_VIEW_ID_RE.test(rawVal) && !rawVal.includes('..')) {
        viewId = rawVal;
      }
    } else if (key === 'title') {
      const cleanTitle = cleanShortString(rawVal, 160);
      if (cleanTitle) title = cleanTitle;
    } else if (key === 'placement' || key === 'target') {
      const lower = rawVal.toLowerCase();
      if (FENCE_PLACEMENT_SET.has(lower)) placement = lower;
    } else if (key === 'span') {
      const lower = rawVal.toLowerCase();
      if (FENCE_SPAN_SET.has(lower)) span = lower;
    }
  }

  return {
    isPhytoryUi: true,
    viewId,
    title,
    placement,
    span,
  };
}

export const DEFAULT_PHYTORY_UI_BLOCK_SPECS = Object.freeze([
  Object.freeze({
    name: 'Stack',
    positionalArgs: Object.freeze(['children', 'direction', 'gap']),
    minArgs: 1,
    maxArgs: 3,
    childArgIndices: Object.freeze([0]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Stack([child1, child2, ...], direction?: "column"|"row", gap?: "sm"|"md"|"lg")',
  }),
  Object.freeze({
    name: 'Grid',
    positionalArgs: Object.freeze(['children', 'columns']),
    minArgs: 1,
    maxArgs: 2,
    childArgIndices: Object.freeze([0]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Grid([child1, child2, ...], columns?: 1|2|3|4)',
  }),
  Object.freeze({
    name: 'Tabs',
    positionalArgs: Object.freeze(['tabs', 'stateVar', 'ariaLabel']),
    minArgs: 1,
    maxArgs: 3,
    childArgIndices: Object.freeze([0]),
    stateVarArgIndices: Object.freeze([1]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Tabs([tabItem1, tabItem2, ...], $activeTab?, ariaLabel?: string)',
  }),
  Object.freeze({
    name: 'TabItem',
    positionalArgs: Object.freeze(['id', 'label', 'content']),
    minArgs: 3,
    maxArgs: 3,
    childArgIndices: Object.freeze([2]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'TabItem(id: string, label: string, contentNodeOrArray)',
  }),
  Object.freeze({
    name: 'KpiStrip',
    positionalArgs: Object.freeze(['items', 'subtitle']),
    minArgs: 1,
    maxArgs: 2,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'KpiStrip([{ label, value, unit?, delta?, tone?: "neutral"|"ok"|"warn"|"danger" }], subtitle?: string)',
  }),
  Object.freeze({
    name: 'Metric',
    positionalArgs: Object.freeze(['label', 'value', 'unit', 'delta', 'tone']),
    minArgs: 2,
    maxArgs: 5,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Metric(label: string, value: string|number, unit?: string, delta?: string, tone?: "neutral"|"ok"|"warn"|"danger")',
  }),
  Object.freeze({
    name: 'DataTable',
    positionalArgs: Object.freeze(['columns', 'rows', 'caption', 'filterValue', 'filterColumn', 'options']),
    minArgs: 2,
    maxArgs: 6,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription:
      'DataTable(columns: string[], rows: (object|array)[]|WorkspaceData(pathOrIndex, options?), caption?: string|null, filterValue?: any, filterColumn?: string|null, options?: { sortable?: boolean|string[], defaultSort?: { column, direction?: "asc"|"desc" }, searchQuery?: string, searchColumns?: string[], minColumn?: string, minValue?: number, maxColumn?: string, maxValue?: number, entityKey?: string, entityValueColumn?: string, entityLabelColumn?: string })',
  }),
  Object.freeze({
    name: 'SimpleChart',
    positionalArgs: Object.freeze(['chartType', 'data', 'xKey', 'yKey', 'title']),
    minArgs: 4,
    maxArgs: 5,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'SimpleChart(chartType: "bar"|"line"|"point", data: object[]|WorkspaceData(pathOrIndex, options?), xKey: string, yKey: string, title?: string)',
  }),
  Object.freeze({
    name: 'SpecChart',
    positionalArgs: Object.freeze(['spec', 'data', 'title']),
    minArgs: 1,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'SpecChart(spec: { mark, encoding, regression?, layer?, facet?, transform?, title? }, data?: object[]|WorkspaceData(pathOrIndex, options?), title?: string)',
  }),
  Object.freeze({
    name: 'Viewport3D',
    positionalArgs: Object.freeze(['src', 'title', 'options']),
    minArgs: 1,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Viewport3D(src: string, title?: string, options?: { format?: "glb"|"gltf"|"obj"|"stl", cameraPreset?: "iso"|"front"|"top", autoActivate?: boolean, wireframe?: boolean })',
  }),
  Object.freeze({
    name: 'MediaCompare',
    positionalArgs: Object.freeze(['beforeSrc', 'afterSrc', 'beforeLabel', 'afterLabel', 'caption', 'defaultMode']),
    minArgs: 2,
    maxArgs: 6,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'MediaCompare(beforeSrc: string, afterSrc: string, beforeLabel?: string, afterLabel?: string, caption?: string, defaultMode?: "split"|"side-by-side")',
  }),
  Object.freeze({
    name: 'RankedList',
    positionalArgs: Object.freeze(['items', 'maxItems', 'filterTag', 'searchQuery']),
    minArgs: 1,
    maxArgs: 4,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'RankedList([{ id?, label, score?, subtitle?, badge?, tag?, entityKey?, entityValue? }], maxItems?: number|null, filterTag?: string|null, searchQuery?: string|null)',
  }),
  Object.freeze({
    name: 'Callout',
    positionalArgs: Object.freeze(['tone', 'title', 'body']),
    minArgs: 2,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Callout(tone: "note"|"tip"|"important"|"warning"|"caution", title: string, body?: string)',
  }),
  Object.freeze({
    name: 'BadgeRow',
    positionalArgs: Object.freeze(['badges']),
    minArgs: 1,
    maxArgs: 1,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'BadgeRow(badges: (string|{ label, tone? })[])',
  }),
  Object.freeze({
    name: 'KeyValueList',
    positionalArgs: Object.freeze(['items', 'title']),
    minArgs: 1,
    maxArgs: 2,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'KeyValueList([{ label, value }], title?: string)',
  }),
  Object.freeze({
    name: 'FilterSelect',
    positionalArgs: Object.freeze(['label', 'stateVar', 'options']),
    minArgs: 3,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([1]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'FilterSelect(label: string, $stateVar, options: (string|{ value, label })[])',
  }),
  Object.freeze({
    name: 'ToggleGroup',
    positionalArgs: Object.freeze(['label', 'stateVar', 'options']),
    minArgs: 3,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([1]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'ToggleGroup(label: string, $stateVar, options: (string|{ value, label })[])',
  }),
  Object.freeze({
    name: 'Slider',
    positionalArgs: Object.freeze(['label', 'stateVar', 'min', 'max', 'step', 'unit']),
    minArgs: 4,
    maxArgs: 6,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([1]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Slider(label: string, $stateVar, min: number, max: number, step?: number, unit?: string)',
  }),
  Object.freeze({
    name: 'SearchInput',
    positionalArgs: Object.freeze(['label', 'stateVar', 'placeholder']),
    minArgs: 2,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([1]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'SearchInput(label: string, $stateVar, placeholder?: string)',
  }),
  Object.freeze({
    name: 'Switch',
    positionalArgs: Object.freeze(['label', 'stateVar', 'description']),
    minArgs: 2,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([1]),
    actionArgIndices: Object.freeze([]),
    promptDescription: 'Switch(label: string, $stateVar, description?: string)',
  }),
  Object.freeze({
    name: 'ActionButton',
    positionalArgs: Object.freeze(['label', 'action', 'tone']),
    minArgs: 2,
    maxArgs: 3,
    childArgIndices: Object.freeze([]),
    stateVarArgIndices: Object.freeze([]),
    actionArgIndices: Object.freeze([1]),
    promptDescription: 'ActionButton(label: string, action: @Set|@Reset|@StageAction|@CiteEntity|@PrefillFollowup|Action([...]), tone?: "primary"|"neutral")',
  }),
]);

function buildSpecMap(customSpecs) {
  const map = new Map();
  const list = Array.isArray(customSpecs) && customSpecs.length > 0
    ? customSpecs
    : DEFAULT_PHYTORY_UI_BLOCK_SPECS;
  for (const spec of list) {
    if (!spec || typeof spec.name !== 'string') continue;
    if (!Array.isArray(spec.positionalArgs) || spec.positionalArgs.length === 0) {
      // Blocks without positionalArgs stay excluded from phytory-ui streaming evaluation (ADR-0032 Clause 6)
      continue;
    }
    map.set(spec.name, spec);
  }
  return map;
}

const CONTINUATION_SUFFIX_RE = /(?:[=+\-*/?:,&|])\s*$/;

/**
 * Splits `phytory-ui` text into complete statements + an optional trailing incomplete buffer.
 */
function splitPhytoryUiStatements(source) {
  const statements = [];
  const syntaxErrors = [];
  let buf = '';
  let inString = null;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let lineNo = 1;
  let stmtStartLine = 1;

  const flushIfNonEmpty = () => {
    const trimmed = buf.trim();
    if (trimmed.length > 0) {
      statements.push({ text: trimmed, line: stmtStartLine });
    }
    buf = '';
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = i + 1 < source.length ? source[i + 1] : '';

    if (ch === '\n') {
      lineNo += 1;
    }

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && !CONTINUATION_SUFFIX_RE.test(buf)) {
          flushIfNonEmpty();
          stmtStartLine = lineNo;
        } else {
          buf += '\n';
        }
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (inString !== null) {
      buf += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '\n' || ch === '\r') {
        syntaxErrors.push(`Line ${stmtStartLine}: unescaped newline inside string literal`);
        inString = null;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (buf.trim().length === 0) stmtStartLine = lineNo;
      inString = ch;
      buf += ch;
      continue;
    }

    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) {
        syntaxErrors.push(`Line ${lineNo}: unmatched closing ")"`);
        parenDepth = 0;
      }
    } else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') {
      bracketDepth -= 1;
      if (bracketDepth < 0) {
        syntaxErrors.push(`Line ${lineNo}: unmatched closing "]"`);
        bracketDepth = 0;
      }
    } else if (ch === '{') braceDepth += 1;
    else if (ch === '}') {
      braceDepth -= 1;
      if (braceDepth < 0) {
        syntaxErrors.push(`Line ${lineNo}: unmatched closing "}"`);
        braceDepth = 0;
      }
    }

    const atTopLevel = parenDepth === 0 && bracketDepth === 0 && braceDepth === 0;
    if (atTopLevel && (ch === '\n' || ch === ';')) {
      if (ch === '\n' && CONTINUATION_SUFFIX_RE.test(buf)) {
        buf += ' ';
        continue;
      }
      flushIfNonEmpty();
      stmtStartLine = lineNo;
      continue;
    }

    if (buf.trim().length === 0 && !/\s/.test(ch)) {
      stmtStartLine = lineNo;
    }
    buf += ch;
  }

  const tailTrimmed = buf.trim();
  const unclosedDelimiter = inString !== null || inBlockComment || parenDepth > 0 || bracketDepth > 0 || braceDepth > 0;
  let incompleteTail = '';

  if (tailTrimmed.length > 0) {
    if (
      unclosedDelimiter
      || CONTINUATION_SUFFIX_RE.test(tailTrimmed)
      || /^(?:\$?[A-Za-z_][A-Za-z0-9_-]*)$/.test(tailTrimmed)
      || /^@[A-Za-z_]*$/.test(tailTrimmed)
    ) {
      incompleteTail = tailTrimmed;
    } else {
      statements.push({ text: tailTrimmed, line: stmtStartLine });
    }
  }

  return { statements, incompleteTail, syntaxErrors };
}

/**
 * Tokenizer for a single complete statement or expression.
 */
function tokenizeStatement(text, line) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const two = text.slice(i, i + 2);
    const three = text.slice(i, i + 3);
    if (three === '===' || three === '!==') {
      tokens.push({ type: 'op', value: three });
      i += 3;
      continue;
    }
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('()[]{},:?='.includes(ch)) {
      tokens.push({ type: 'punct', value: ch });
      i += 1;
      continue;
    }
    if ('+-*/<>!'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let str = '';
      let closed = false;
      while (i < text.length) {
        const c = text[i];
        if (c === '\\') {
          if (i + 1 >= text.length) break;
          const esc = text[i + 1];
          if (esc === 'n') str += '\n';
          else if (esc === 'r') str += '\r';
          else if (esc === 't') str += '\t';
          else if (esc === '\\' || esc === '"' || esc === "'") str += esc;
          else if (esc === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
            str += String.fromCharCode(Number.parseInt(text.slice(i + 2, i + 6), 16));
            i += 4;
          } else {
            str += esc;
          }
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        str += c;
        i += 1;
      }
      if (!closed) {
        return { ok: false, error: `Line ${line}: unclosed string literal` };
      }
      if (CONTROL_CHAR_RE.test(str) || containsUnsafeHtmlOrScript(str)) {
        return { ok: false, error: `Line ${line}: string literal contains disallowed control characters or HTML/script`, securityError: true };
      }
      tokens.push({ type: 'string', value: str });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] ?? ''))) {
      const numMatch = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
      if (!numMatch) {
        return { ok: false, error: `Line ${line}: malformed number near "${text.slice(i, i + 12)}"` };
      }
      const val = Number(numMatch[0]);
      if (!Number.isFinite(val)) {
        return { ok: false, error: `Line ${line}: non-finite number "${numMatch[0]}"` };
      }
      tokens.push({ type: 'number', value: val });
      i += numMatch[0].length;
      continue;
    }
    if (ch === '$') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
      if (!m || !STATE_VAR_RE.test(m[0])) {
        return { ok: false, error: `Line ${line}: invalid state variable identifier near "${text.slice(i, i + 16)}"` };
      }
      tokens.push({ type: 'var', value: m[0] });
      i += m[0].length;
      continue;
    }
    if (ch === '@') {
      const m = /^@[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
      if (!m) {
        return { ok: false, error: `Line ${line}: invalid action directive near "${text.slice(i, i + 16)}"` };
      }
      tokens.push({ type: 'at', value: m[0].slice(1) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(text.slice(i));
      if (!m) {
        return { ok: false, error: `Line ${line}: invalid identifier near "${text.slice(i, i + 16)}"` };
      }
      tokens.push({ type: 'ident', value: m[0] });
      i += m[0].length;
      continue;
    }
    return { ok: false, error: `Line ${line}: unexpected character "${ch}"` };
  }
  return { ok: true, tokens };
}

class ExprParser {
  constructor(tokens, line) {
    this.tokens = tokens;
    this.pos = 0;
    this.line = line;
    this.securityError = false;
  }

  peek(offset = 0) {
    return this.tokens[this.pos + offset] ?? null;
  }

  next() {
    const tok = this.tokens[this.pos] ?? null;
    this.pos += 1;
    return tok;
  }

  expectPunct(ch) {
    const tok = this.next();
    if (!tok || tok.type !== 'punct' || tok.value !== ch) {
      throw new Error(`Line ${this.line}: expected "${ch}"`);
    }
    return tok;
  }

  failSecurity(msg) {
    this.securityError = true;
    throw new Error(`Line ${this.line}: ${msg}`);
  }

  parseExpr(depth = 0) {
    if (depth > MAX_PHYTORY_UI_EXPR_DEPTH) {
      throw new Error(`Line ${this.line}: expression exceeds maximum nesting depth (${MAX_PHYTORY_UI_EXPR_DEPTH})`);
    }
    const testNode = this.parseLogicalOr(depth);
    const q = this.peek();
    if (q && q.type === 'punct' && q.value === '?') {
      this.next();
      const consequent = this.parseExpr(depth + 1);
      this.expectPunct(':');
      const alternate = this.parseExpr(depth + 1);
      return { kind: 'ternary', test: testNode, consequent, alternate };
    }
    return testNode;
  }

  parseLogicalOr(depth) {
    let left = this.parseLogicalAnd(depth);
    while (this.peek()?.type === 'op' && this.peek().value === '||') {
      const op = this.next().value;
      const right = this.parseLogicalAnd(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  parseLogicalAnd(depth) {
    let left = this.parseEquality(depth);
    while (this.peek()?.type === 'op' && this.peek().value === '&&') {
      const op = this.next().value;
      const right = this.parseEquality(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  parseEquality(depth) {
    let left = this.parseComparison(depth);
    while (this.peek()?.type === 'op' && ['==', '===', '!=', '!=='].includes(this.peek().value)) {
      const op = this.next().value;
      const right = this.parseComparison(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  parseComparison(depth) {
    let left = this.parseAdditive(depth);
    while (this.peek()?.type === 'op' && ['<', '<=', '>', '>='].includes(this.peek().value)) {
      const op = this.next().value;
      const right = this.parseAdditive(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  parseAdditive(depth) {
    let left = this.parseMultiplicative(depth);
    while (this.peek()?.type === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value;
      const right = this.parseMultiplicative(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  parseMultiplicative(depth) {
    let left = this.parseUnary(depth);
    while (this.peek()?.type === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.next().value;
      const right = this.parseUnary(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  parseUnary(depth) {
    const tok = this.peek();
    if (tok && tok.type === 'op' && (tok.value === '!' || tok.value === '-')) {
      this.next();
      const arg = this.parseUnary(depth + 1);
      if (tok.value === '-' && arg.kind === 'literal' && typeof arg.value === 'number') {
        return { kind: 'literal', value: -arg.value };
      }
      return { kind: 'unary', op: tok.value, arg };
    }
    return this.parsePrimary(depth);
  }

  parseArgList(depth) {
    this.expectPunct('(');
    const args = [];
    while (this.peek() && !(this.peek().type === 'punct' && this.peek().value === ')')) {
      args.push(this.parseExpr(depth + 1));
      if (this.peek()?.type === 'punct' && this.peek().value === ',') {
        this.next();
      } else {
        break;
      }
    }
    this.expectPunct(')');
    return args;
  }

  parseBlockCallArgs(depth, spec) {
    this.expectPunct('(');
    const declaredArgs = Array.isArray(spec?.positionalArgs) ? spec.positionalArgs : [];
    const slots = [];
    let posIndex = 0;
    let seenNamed = false;
    while (this.peek() && !(this.peek().type === 'punct' && this.peek().value === ')')) {
      const cur = this.peek();
      const next = this.tokens[this.pos + 1];
      if (cur?.type === 'ident' && next?.type === 'punct' && next.value === ':') {
        const argName = cur.value;
        this.next(); // ident
        this.next(); // ':'
        const slotIdx = declaredArgs.indexOf(argName);
        if (slotIdx < 0) {
          throw new Error(`Line ${this.line}: "${spec.name}" has no declared argument "${argName}"`);
        }
        if (slots[slotIdx] !== undefined) {
          throw new Error(`Line ${this.line}: "${spec.name}" received duplicate argument "${argName}"`);
        }
        slots[slotIdx] = this.parseExpr(depth + 1);
        seenNamed = true;
      } else {
        if (seenNamed) {
          throw new Error(`Line ${this.line}: "${spec.name}" positional argument cannot follow named argument`);
        }
        if (slots[posIndex] !== undefined) {
          throw new Error(`Line ${this.line}: "${spec.name}" received duplicate positional argument #${posIndex + 1}`);
        }
        slots[posIndex] = this.parseExpr(depth + 1);
        posIndex += 1;
      }
      if (this.peek()?.type === 'punct' && this.peek().value === ',') {
        this.next();
      } else {
        break;
      }
    }
    this.expectPunct(')');
    if (slots.length > spec.maxArgs) {
      throw new Error(
        `Line ${this.line}: "${spec.name}" expects ${spec.minArgs}..${spec.maxArgs} arguments, got ${slots.length}`,
      );
    }
    for (let i = 0; i < spec.minArgs; i += 1) {
      if (slots[i] === undefined) {
        const missingName = declaredArgs[i] ? ` ("${declaredArgs[i]}")` : '';
        throw new Error(
          `Line ${this.line}: "${spec.name}" is missing required argument #${i + 1}${missingName}`,
        );
      }
    }
    for (let i = 0; i < slots.length; i += 1) {
      if (slots[i] === undefined) {
        slots[i] = { kind: 'literal', value: null };
      }
    }
    return slots;
  }

  parseSingleAction(actionName, depth) {
    if (BANNED_ACTION_LOWER.has(actionName.toLowerCase())) {
      this.failSecurity(`Banned action directive "@${actionName}" is forbidden in phytory-ui`);
    }
    const args = this.parseArgList(depth + 1);
    switch (actionName) {
      case 'Set': {
        if (args.length !== 2 || args[0].kind !== 'var') {
          throw new Error(`Line ${this.line}: @Set requires ($stateVar, value)`);
        }
        return { kind: 'set', stateKey: args[0].name, valueExpr: args[1] };
      }
      case 'Reset': {
        if (args.length > 1 || (args.length === 1 && args[0].kind !== 'var')) {
          throw new Error(`Line ${this.line}: @Reset accepts at most one ($stateVar)`);
        }
        return { kind: 'reset', stateKey: args.length === 1 ? args[0].name : null };
      }
      case 'StageAction': {
        if (args.length < 1 || args.length > 2 || args[0].kind !== 'literal' || typeof args[0].value !== 'string') {
          throw new Error(`Line ${this.line}: @StageAction requires (actionNameString, flatParamsObject?)`);
        }
        const stageName = args[0].value.trim();
        if (!BASE_STAGE_ACTION_SET.has(stageName) && !PACK_STAGE_ACTION_NAME_RE.test(stageName)) {
          this.failSecurity(`Unregistered or disallowed stage action "${stageName}" in @StageAction`);
        }
        if (args.length === 2 && args[1].kind !== 'object') {
          throw new Error(`Line ${this.line}: @StageAction second argument must be a flat object literal`);
        }
        return {
          kind: 'stage_action',
          actionName: stageName,
          paramsExpr: args[1] ?? { kind: 'object', entries: [] },
        };
      }
      case 'CiteEntity': {
        if (args.length < 2 || args.length > 3) {
          throw new Error(`Line ${this.line}: @CiteEntity requires (key, value, label?)`);
        }
        return {
          kind: 'cite_entity',
          keyExpr: args[0],
          valueExpr: args[1],
          labelExpr: args[2] ?? null,
        };
      }
      case 'PrefillFollowup':
      case 'ToAssistant': {
        if (args.length < 1 || args.length > 2) {
          throw new Error(`Line ${this.line}: @${actionName} requires (prompt, label?)`);
        }
        return {
          kind: 'prefill_followup',
          promptExpr: args[0],
          labelExpr: args[1] ?? null,
          downgradedFrom: actionName === 'ToAssistant' ? 'ToAssistant' : null,
        };
      }
      default:
        this.failSecurity(`Unsupported action directive "@${actionName}" in phytory-ui`);
    }
  }

  parsePrimary(depth) {
    const tok = this.next();
    if (!tok) {
      throw new Error(`Line ${this.line}: unexpected end of expression`);
    }
    if (tok.type === 'string' || tok.type === 'number') {
      return { kind: 'literal', value: tok.value };
    }
    if (tok.type === 'var') {
      return { kind: 'var', name: tok.value };
    }
    if (tok.type === 'at') {
      const single = this.parseSingleAction(tok.value, depth);
      return { kind: 'action', actions: [single] };
    }
    if (tok.type === 'ident') {
      if (tok.value === 'true') return { kind: 'literal', value: true };
      if (tok.value === 'false') return { kind: 'literal', value: false };
      if (tok.value === 'null') return { kind: 'literal', value: null };

      if (BANNED_CONSTRUCT_LOWER.has(tok.value.toLowerCase())) {
        this.failSecurity(`Banned side-effect primitive "${tok.value}" is forbidden in phytory-ui`);
      }

      if (this.peek()?.type === 'punct' && this.peek().value === '(') {
        if (tok.value === 'Action') {
          const args = this.parseArgList(depth + 1);
          if (args.length !== 1 || args[0].kind !== 'array') {
            throw new Error(`Line ${this.line}: Action(...) requires a single array of @Action directives`);
          }
          const flattened = [];
          for (const item of args[0].items) {
            if (item.kind !== 'action') {
              throw new Error(`Line ${this.line}: Action([...]) items must be @Action directives`);
            }
            flattened.push(...item.actions);
          }
          if (flattened.length === 0 || flattened.length > MAX_PHYTORY_UI_BATCH_ACTIONS) {
            throw new Error(`Line ${this.line}: Action([...]) supports 1..${MAX_PHYTORY_UI_BATCH_ACTIONS} directives`);
          }
          return { kind: 'action', actions: flattened };
        }
        if (tok.value === 'WorkspaceData') {
          const args = this.parseArgList(depth + 1);
          if (args.length < 1 || args.length > 2) {
            throw new Error(`Line ${this.line}: WorkspaceData(...) accepts (pathOrIndex, options?)`);
          }
          const srcExpr = args[0];
          const optExpr = args[1] ?? null;
          if (srcExpr.kind === 'literal') {
            if (!optExpr || isPureStaticLiteralExpr(optExpr)) {
              const staticOpts = optExpr ? evalPureStaticLiteral(optExpr, this.line) : undefined;
              const check = validateWorkspaceDataBinding(srcExpr.value, staticOpts);
              if (!check.ok) {
                if (check.securityError) this.failSecurity(check.error);
                throw new Error(`Line ${this.line}: ${check.error}`);
              }
            } else {
              const baseCheck = validateWorkspaceDataBinding(srcExpr.value, undefined);
              if (!baseCheck.ok) {
                if (baseCheck.securityError) this.failSecurity(baseCheck.error);
                throw new Error(`Line ${this.line}: ${baseCheck.error}`);
              }
              if (optExpr.kind === 'object') {
                const staticEntries = {};
                for (const { key, value } of optExpr.entries) {
                  if (!WORKSPACE_DATA_OPTION_KEYS.has(key)) {
                    throw new Error(`Line ${this.line}: WorkspaceData options contains unsupported field "${key}"`);
                  }
                  if (isPureStaticLiteralExpr(value)) {
                    staticEntries[key] = evalPureStaticLiteral(value, this.line);
                  }
                }
                const partialCheck = validateWorkspaceDataBinding(srcExpr.value, staticEntries);
                if (!partialCheck.ok) {
                  if (partialCheck.securityError) this.failSecurity(partialCheck.error);
                  throw new Error(`Line ${this.line}: ${partialCheck.error}`);
                }
              }
            }
          }
          return {
            kind: 'workspace_data',
            sourceExpr: srcExpr,
            optionsExpr: optExpr,
          };
        }
        const lockedCanonical = PROVENANCE_LOCKED_LOWER.get(tok.value.toLowerCase());
        if (lockedCanonical) {
          this.failSecurity(`Provenance-locked scientific block "${lockedCanonical}" cannot be synthesized in phytory-ui`);
        }
        throw new Error(`Line ${this.line}: inline function/block call "${tok.value}(...)" must be assigned to a top-level node identifier`);
      }

      if (!NODE_ID_RE.test(tok.value)) {
        throw new Error(`Line ${this.line}: invalid node reference "${tok.value}"`);
      }
      return { kind: 'ref', id: tok.value };
    }
    if (tok.type === 'punct' && tok.value === '(') {
      const inner = this.parseExpr(depth + 1);
      this.expectPunct(')');
      return inner;
    }
    if (tok.type === 'punct' && tok.value === '[') {
      const items = [];
      while (this.peek() && !(this.peek().type === 'punct' && this.peek().value === ']')) {
        items.push(this.parseExpr(depth + 1));
        if (this.peek()?.type === 'punct' && this.peek().value === ',') {
          this.next();
        } else {
          break;
        }
      }
      this.expectPunct(']');
      return { kind: 'array', items };
    }
    if (tok.type === 'punct' && tok.value === '{') {
      const entries = [];
      const seenKeys = new Set();
      while (this.peek() && !(this.peek().type === 'punct' && this.peek().value === '}')) {
        const keyTok = this.next();
        if (!keyTok || (keyTok.type !== 'ident' && keyTok.type !== 'string')) {
          throw new Error(`Line ${this.line}: expected object property key`);
        }
        const key = keyTok.value;
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          this.failSecurity(`Forbidden prototype key "${key}" in phytory-ui object literal`);
        }
        if (seenKeys.has(key)) {
          throw new Error(`Line ${this.line}: duplicate object property key "${key}"`);
        }
        seenKeys.add(key);
        this.expectPunct(':');
        const value = this.parseExpr(depth + 1);
        entries.push({ key, value });
        if (this.peek()?.type === 'punct' && this.peek().value === ',') {
          this.next();
        } else {
          break;
        }
      }
      this.expectPunct('}');
      return { kind: 'object', entries };
    }
    throw new Error(`Line ${this.line}: unexpected token "${tok.value}"`);
  }
}

function isPureStaticLiteralExpr(expr) {
  if (!expr) return false;
  switch (expr.kind) {
    case 'literal':
      return true;
    case 'unary':
      return isPureStaticLiteralExpr(expr.arg);
    case 'array':
      return expr.items.every(isPureStaticLiteralExpr);
    case 'object':
      return expr.entries.every((e) => isPureStaticLiteralExpr(e.value));
    default:
      return false;
  }
}

function evalPureStaticLiteral(expr, line) {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'unary': {
      const val = evalPureStaticLiteral(expr.arg, line);
      if (expr.op === '!') return !val;
      if (expr.op === '-' && typeof val === 'number' && Number.isFinite(-val)) return -val;
      throw new Error(`Line ${line}: state initializer unary "${expr.op}" requires a finite number`);
    }
    case 'array':
      return expr.items.map((item) => evalPureStaticLiteral(item, line));
    case 'object': {
      const out = {};
      for (const { key, value } of expr.entries) {
        out[key] = evalPureStaticLiteral(value, line);
      }
      return out;
    }
    default:
      throw new Error(`Line ${line}: state variable initializer must be a static literal (got ${expr.kind})`);
  }
}

function collectVarRefsInAction(act, out) {
  if (act.kind === 'set') {
    out.add(act.stateKey);
    collectVarRefsInExpr(act.valueExpr, out);
  } else if (act.kind === 'reset') {
    if (act.stateKey) out.add(act.stateKey);
  } else if (act.kind === 'stage_action') {
    collectVarRefsInExpr(act.paramsExpr, out);
  } else if (act.kind === 'cite_entity') {
    collectVarRefsInExpr(act.keyExpr, out);
    collectVarRefsInExpr(act.valueExpr, out);
    if (act.labelExpr) collectVarRefsInExpr(act.labelExpr, out);
  } else if (act.kind === 'prefill_followup') {
    collectVarRefsInExpr(act.promptExpr, out);
    if (act.labelExpr) collectVarRefsInExpr(act.labelExpr, out);
  }
}

function collectVarRefsInExpr(expr, out) {
  if (!expr) return;
  switch (expr.kind) {
    case 'var':
      out.add(expr.name);
      break;
    case 'array':
      for (const item of expr.items) collectVarRefsInExpr(item, out);
      break;
    case 'object':
      for (const { value } of expr.entries) collectVarRefsInExpr(value, out);
      break;
    case 'unary':
      collectVarRefsInExpr(expr.arg, out);
      break;
    case 'binary':
      collectVarRefsInExpr(expr.left, out);
      collectVarRefsInExpr(expr.right, out);
      break;
    case 'ternary':
      collectVarRefsInExpr(expr.test, out);
      collectVarRefsInExpr(expr.consequent, out);
      collectVarRefsInExpr(expr.alternate, out);
      break;
    case 'action':
      for (const act of expr.actions) collectVarRefsInAction(act, out);
      break;
    case 'workspace_data':
      collectVarRefsInExpr(expr.sourceExpr, out);
      if (expr.optionsExpr) collectVarRefsInExpr(expr.optionsExpr, out);
      break;
    default:
      break;
  }
}

function collectChildRefsInSlotExpr(expr, out, line) {
  if (expr.kind === 'ref') {
    out.push(expr.id);
    return;
  }
  if (expr.kind === 'array') {
    for (const item of expr.items) {
      collectChildRefsInSlotExpr(item, out, line);
    }
    return;
  }
  if (expr.kind === 'ternary') {
    collectChildRefsInSlotExpr(expr.consequent, out, line);
    collectChildRefsInSlotExpr(expr.alternate, out, line);
    return;
  }
  if (expr.kind === 'literal' && expr.value === null) {
    return;
  }
  throw new Error(`Line ${line}: child slot expects node identifier(s), got ${expr.kind}`);
}

function collectNonChildBareRefs(expr, out) {
  if (!expr) return;
  switch (expr.kind) {
    case 'ref':
      out.push(expr.id);
      break;
    case 'array':
      for (const item of expr.items) collectNonChildBareRefs(item, out);
      break;
    case 'object':
      for (const { value } of expr.entries) collectNonChildBareRefs(value, out);
      break;
    case 'unary':
      collectNonChildBareRefs(expr.arg, out);
      break;
    case 'binary':
      collectNonChildBareRefs(expr.left, out);
      collectNonChildBareRefs(expr.right, out);
      break;
    case 'ternary':
      collectNonChildBareRefs(expr.test, out);
      collectNonChildBareRefs(expr.consequent, out);
      collectNonChildBareRefs(expr.alternate, out);
      break;
    case 'workspace_data':
      collectNonChildBareRefs(expr.sourceExpr, out);
      if (expr.optionsExpr) collectNonChildBareRefs(expr.optionsExpr, out);
      break;
    default:
      break;
  }
}

/**
 * Parses and validates a `phytory-ui` program in either streaming (`isStreaming: true`)
 * or settled (`isStreaming: false`) mode.
 */
export function parsePhytoryUi(rawCode, options = {}) {
  const isStreaming = Boolean(options?.isStreaming);
  const maxNodes = Number.isInteger(options?.maxNodes) && options.maxNodes > 0
    ? options.maxNodes
    : MAX_PHYTORY_UI_NODES;
  const specMap = buildSpecMap(options?.blockSpecs);

  if (typeof rawCode !== 'string') {
    return {
      ok: false,
      phase: 'failed',
      securityRejected: false,
      rootId: null,
      initialState: {},
      nodes: new Map(),
      nodeOrder: [],
      unresolvedRefs: [],
      warnings: [],
      errors: ['phytory-ui code must be a string'],
    };
  }

  if (utf8ByteLength(rawCode) > MAX_PHYTORY_UI_CODE_BYTES) {
    return {
      ok: false,
      phase: 'failed',
      securityRejected: true,
      rootId: null,
      initialState: {},
      nodes: new Map(),
      nodeOrder: [],
      unresolvedRefs: [],
      warnings: [],
      errors: [`phytory-ui code exceeds maximum size of ${MAX_PHYTORY_UI_CODE_BYTES} bytes`],
    };
  }

  const { statements, incompleteTail, syntaxErrors } = splitPhytoryUiStatements(rawCode);
  const errors = [...syntaxErrors];
  const warnings = [];
  let securityRejected = false;

  if (incompleteTail) {
    if (isStreaming) {
      warnings.push(`Buffered incomplete trailing statement: ${incompleteTail.slice(0, 64)}`);
    } else {
      errors.push(`Incomplete trailing statement at end of phytory-ui block: "${incompleteTail.slice(0, 64)}"`);
    }
  }

  const initialState = {};
  const stateKeys = new Set();
  const nodes = new Map();
  const nodeOrder = [];
  const dataBindings = new Map();
  const dataBindingOrder = [];
  const pendingNonChildRefChecks = [];
  const referencedStateVars = new Set();

  for (const stmt of statements) {
    const tokenized = tokenizeStatement(stmt.text, stmt.line);
    if (!tokenized.ok) {
      if (tokenized.securityError) securityRejected = true;
      errors.push(tokenized.error);
      continue;
    }
    const { tokens } = tokenized;
    if (tokens.length === 0) continue;

    // Detect standalone banned call like Query(...) or @OpenUrl(...)
    if (tokens[0].type === 'at') {
      if (BANNED_ACTION_LOWER.has(tokens[0].value.toLowerCase())) {
        securityRejected = true;
      }
      errors.push(`Line ${stmt.line}: standalone action directive "@${tokens[0].value}" is not allowed at top level`);
      continue;
    }

    if (tokens[0].type === 'ident' && BANNED_CONSTRUCT_LOWER.has(tokens[0].value.toLowerCase())) {
      securityRejected = true;
      errors.push(`Line ${stmt.line}: Banned side-effect primitive "${tokens[0].value}" is forbidden in phytory-ui`);
      continue;
    }

    // 1. State declaration: $var = <staticLiteral>
    if (tokens[0].type === 'var') {
      const varName = tokens[0].value;
      if (!tokens[1] || tokens[1].type !== 'punct' || tokens[1].value !== '=') {
        errors.push(`Line ${stmt.line}: expected "=" after state variable "${varName}"`);
        continue;
      }
      if (!stateKeys.has(varName) && stateKeys.size >= MAX_PHYTORY_UI_STATE_VARS) {
        errors.push(`Line ${stmt.line}: exceeds maximum of ${MAX_PHYTORY_UI_STATE_VARS} state variables`);
        continue;
      }
      const parser = new ExprParser(tokens.slice(2), stmt.line);
      try {
        const expr = parser.parseExpr(0);
        if (parser.pos < parser.tokens.length) {
          errors.push(`Line ${stmt.line}: unexpected trailing tokens in "${varName}" initializer`);
          continue;
        }
        const initVal = evalPureStaticLiteral(expr, stmt.line);
        if (hasUnsafeTree(initVal, { forbidDynamicKeys: true }) || containsUnsafeHtmlOrScript(initVal)) {
          securityRejected = true;
          errors.push(`Line ${stmt.line}: unsafe content in state variable "${varName}"`);
          continue;
        }
        stateKeys.add(varName);
        initialState[varName] = initVal;
      } catch (err) {
        if (parser.securityError) securityRejected = true;
        errors.push(err instanceof Error ? err.message : String(err));
      }
      continue;
    }

    // 2. Node assignment: nodeId = BlockName(args...)  OR  nodeId = cond ? refA : refB
    if (tokens[0].type === 'ident') {
      const nodeId = tokens[0].value;
      if (RESERVED_NODE_IDS.has(nodeId) || !NODE_ID_RE.test(nodeId)) {
        errors.push(`Line ${stmt.line}: invalid or reserved node identifier "${nodeId}"`);
        continue;
      }
      if (!tokens[1] || tokens[1].type !== 'punct' || tokens[1].value !== '=') {
        errors.push(`Line ${stmt.line}: expected "=" after identifier "${nodeId}"`);
        continue;
      }
      if (!nodes.has(nodeId) && nodes.size >= maxNodes) {
        errors.push(`Line ${stmt.line}: exceeds maximum of ${maxNodes} nodes per phytory-ui surface`);
        continue;
      }

      // Check RHS: either BlockName(arg1, ...) or conditional alias expr
      const rhsFirst = tokens[2];
      const rhsSecond = tokens[3];
      if (!rhsFirst) {
        if (!isStreaming) {
          errors.push(`Line ${stmt.line}: missing expression after "${nodeId} ="`);
        }
        continue;
      }

      if (rhsFirst.type === 'ident' && rhsSecond?.type === 'punct' && rhsSecond.value === '(') {
        const blockName = rhsFirst.value;
        if (blockName === 'WorkspaceData') {
          if (nodeId === 'root') {
            errors.push(`Line ${stmt.line}: "root" must be a UI block, not a WorkspaceData binding`);
            continue;
          }
          const wdParser = new ExprParser(tokens.slice(2), stmt.line);
          try {
            const wdExpr = wdParser.parseExpr(0);
            if (wdParser.pos < wdParser.tokens.length) {
              errors.push(`Line ${stmt.line}: unexpected trailing tokens after "WorkspaceData(...)"`);
              continue;
            }
            collectVarRefsInExpr(wdExpr, referencedStateVars);
            const nestedRefs = [];
            collectNonChildBareRefs(wdExpr, nestedRefs);
            if (nestedRefs.length > 0) {
              errors.push(
                `Line ${stmt.line}: unquoted identifier "${nestedRefs[0]}" in WorkspaceData("${nodeId}") (quote strings or use $var)`,
              );
              continue;
            }
            if (!dataBindings.has(nodeId)) dataBindingOrder.push(nodeId);
            dataBindings.set(nodeId, { id: nodeId, expr: wdExpr, line: stmt.line });
          } catch (err) {
            if (wdParser.securityError) securityRejected = true;
            errors.push(err instanceof Error ? err.message : String(err));
          }
          continue;
        }
        if (BANNED_CONSTRUCT_LOWER.has(blockName.toLowerCase())) {
          securityRejected = true;
          errors.push(`Line ${stmt.line}: Banned side-effect primitive "${blockName}" is forbidden in phytory-ui`);
          continue;
        }
        const lockedCanonical = PROVENANCE_LOCKED_LOWER.get(blockName.toLowerCase());
        if (lockedCanonical) {
          securityRejected = true;
          errors.push(`Line ${stmt.line}: Provenance-locked scientific block "${lockedCanonical}" cannot be synthesized in phytory-ui`);
          continue;
        }
        if (!BLOCK_NAME_RE.test(blockName)) {
          errors.push(`Line ${stmt.line}: block name "${blockName}" must start with an uppercase letter`);
          continue;
        }
        const spec = specMap.get(blockName);
        if (!spec) {
          if (spec?.provenanceLocked) securityRejected = true;
          errors.push(`Line ${stmt.line}: unknown or restricted block "${blockName}"`);
          continue;
        }

        const parser = new ExprParser(tokens.slice(3), stmt.line);
        try {
          const argExprs = parser.parseBlockCallArgs(0, spec);
          if (parser.pos < parser.tokens.length) {
            errors.push(`Line ${stmt.line}: unexpected trailing tokens after "${blockName}(...)"`);
            continue;
          }
          if (argExprs.length < spec.minArgs || argExprs.length > spec.maxArgs) {
            errors.push(
              `Line ${stmt.line}: "${blockName}" expects ${spec.minArgs}..${spec.maxArgs} positional arguments, got ${argExprs.length}`,
            );
            continue;
          }

          const childSlotSet = new Set(spec.childArgIndices ?? []);
          const stateSlotSet = new Set(spec.stateVarArgIndices ?? []);
          const actionSlotSet = new Set(spec.actionArgIndices ?? []);
          const childRefs = [];

          let slotFailed = false;
          for (let argIdx = 0; argIdx < argExprs.length; argIdx += 1) {
            const argExpr = argExprs[argIdx];
            collectVarRefsInExpr(argExpr, referencedStateVars);

            if (childSlotSet.has(argIdx)) {
              collectChildRefsInSlotExpr(argExpr, childRefs, stmt.line);
            } else {
              const bareRefs = [];
              collectNonChildBareRefs(argExpr, bareRefs);
              if (bareRefs.length > 0) {
                pendingNonChildRefChecks.push({
                  nodeId,
                  blockName,
                  argIdx,
                  line: stmt.line,
                  bareRefs,
                });
              }
            }

            if (stateSlotSet.has(argIdx) && !(argExpr.kind === 'literal' && argExpr.value === null)) {
              if (argExpr.kind !== 'var') {
                errors.push(`Line ${stmt.line}: "${blockName}" argument #${argIdx + 1} must be a $stateVar reference`);
                slotFailed = true;
                break;
              }
            }

            if (actionSlotSet.has(argIdx)) {
              if (argExpr.kind !== 'action') {
                errors.push(`Line ${stmt.line}: "${blockName}" argument #${argIdx + 1} must be an @Action directive`);
                slotFailed = true;
                break;
              }
            } else if (argExpr.kind === 'action') {
              errors.push(`Line ${stmt.line}: @Action directive is not allowed in "${blockName}" argument #${argIdx + 1}`);
              slotFailed = true;
              break;
            }
          }
          if (slotFailed) continue;

          if (!nodes.has(nodeId)) nodeOrder.push(nodeId);
          nodes.set(nodeId, {
            id: nodeId,
            kind: 'block',
            blockName,
            argExprs,
            childRefs,
            line: stmt.line,
          });
        } catch (err) {
          if (parser.securityError) securityRejected = true;
          errors.push(err instanceof Error ? err.message : String(err));
        }
        continue;
      }

      // Conditional/direct alias node: `activePanel = $tab == "a" ? panelA : panelB`
      const aliasParser = new ExprParser(tokens.slice(2), stmt.line);
      try {
        const aliasExpr = aliasParser.parseExpr(0);
        if (aliasParser.pos < aliasParser.tokens.length) {
          errors.push(`Line ${stmt.line}: unexpected trailing tokens in "${nodeId}" alias`);
          continue;
        }
        collectVarRefsInExpr(aliasExpr, referencedStateVars);
        const childRefs = [];
        collectChildRefsInSlotExpr(aliasExpr, childRefs, stmt.line);
        if (!nodes.has(nodeId)) nodeOrder.push(nodeId);
        nodes.set(nodeId, {
          id: nodeId,
          kind: 'alias',
          aliasExpr,
          childRefs,
          line: stmt.line,
        });
      } catch (err) {
        if (aliasParser.securityError) securityRejected = true;
        errors.push(err instanceof Error ? err.message : String(err));
      }
      continue;
    }

    errors.push(`Line ${stmt.line}: unrecognized statement starting with "${tokens[0].value}"`);
  }

  // Security rejections fail closed IMMEDIATELY even during streaming!
  if (securityRejected) {
    return {
      ok: false,
      phase: 'failed',
      securityRejected: true,
      rootId: null,
      initialState,
      nodes,
      nodeOrder,
      dataBindings,
      unresolvedRefs: [],
      warnings,
      errors,
    };
  }

  for (const check of pendingNonChildRefChecks) {
    for (const refId of check.bareRefs) {
      if (dataBindings.has(refId)) continue;
      if (isStreaming && !nodes.has(refId)) {
        // Allow forward WorkspaceData binding declaration during streaming
        continue;
      }
      errors.push(
        `Line ${check.line}: unquoted identifier "${refId}" in "${check.blockName}" argument #${check.argIdx + 1} (quote strings or use $var)`,
      );
      nodes.delete(check.nodeId);
      break;
    }
  }

  // Graph cycle & unresolved reference inspection
  const unresolvedSet = new Set();
  const visitState = new Map(); // 1 = visiting, 2 = visited
  const visit = (id, trail) => {
    const st = visitState.get(id);
    if (st === 2) return;
    if (st === 1) {
      errors.push(`Cyclic node reference detected: ${[...trail, id].join(' -> ')}`);
      return;
    }
    const node = nodes.get(id);
    if (!node) {
      unresolvedSet.add(id);
      return;
    }
    visitState.set(id, 1);
    for (const childId of node.childRefs) {
      visit(childId, [...trail, id]);
    }
    visitState.set(id, 2);
  };

  for (const id of nodeOrder) {
    visit(id, []);
  }

  const unresolvedRefs = [...unresolvedSet];
  const hasRoot = nodes.has('root');

  if (!isStreaming) {
    if (!hasRoot) {
      errors.push('Settled phytory-ui block is missing required "root = ..." assignment');
    }
    if (unresolvedRefs.length > 0) {
      errors.push(`Unresolved child node reference(s): ${unresolvedRefs.join(', ')}`);
    }
    for (const refVar of referencedStateVars) {
      if (!stateKeys.has(refVar)) {
        errors.push(`Referenced undeclared state variable "${refVar}"`);
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      phase: 'failed',
      securityRejected: false,
      rootId: null,
      initialState,
      nodes,
      nodeOrder,
      dataBindings,
      unresolvedRefs,
      warnings,
      errors,
    };
  }

  if (isStreaming) {
    const partialRootId = hasRoot ? 'root' : (nodeOrder[nodeOrder.length - 1] ?? null);
    return {
      ok: true,
      phase: 'streaming',
      securityRejected: false,
      rootId: partialRootId,
      initialState,
      nodes,
      nodeOrder,
      dataBindings,
      unresolvedRefs,
      warnings,
      errors: [],
    };
  }

  return {
    ok: true,
    phase: 'ready',
    securityRejected: false,
    rootId: 'root',
    initialState,
    nodes,
    nodeOrder,
    dataBindings,
    unresolvedRefs: [],
    warnings,
    errors: [],
  };
}

/**
 * Evaluates a `PhytoryUiExpr` purely against an immutable `state` map and optional resolved `dataBindings`.
 */
export function evaluatePhytoryUiExpr(expr, state = {}, evalContext = undefined) {
  if (!expr) return null;
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'var':
      return Object.prototype.hasOwnProperty.call(state, expr.name) ? state[expr.name] : null;
    case 'ref':
      if (evalContext?.dataBindings && evalContext.dataBindings.has(expr.id)) {
        return evalContext.dataBindings.get(expr.id);
      }
      return expr.id;
    case 'array':
      return expr.items.map((item) => evaluatePhytoryUiExpr(item, state, evalContext));
    case 'object': {
      const out = {};
      for (const { key, value } of expr.entries) {
        if (!FORBIDDEN_OBJECT_KEYS.has(key)) {
          out[key] = evaluatePhytoryUiExpr(value, state, evalContext);
        }
      }
      return out;
    }
    case 'unary': {
      const v = evaluatePhytoryUiExpr(expr.arg, state, evalContext);
      if (expr.op === '!') return !v;
      if (expr.op === '-') return typeof v === 'number' && Number.isFinite(-v) ? -v : 0;
      return null;
    }
    case 'binary': {
      if (expr.op === '&&') {
        const l = evaluatePhytoryUiExpr(expr.left, state, evalContext);
        return l ? evaluatePhytoryUiExpr(expr.right, state, evalContext) : l;
      }
      if (expr.op === '||') {
        const l = evaluatePhytoryUiExpr(expr.left, state, evalContext);
        return l ? l : evaluatePhytoryUiExpr(expr.right, state, evalContext);
      }
      const l = evaluatePhytoryUiExpr(expr.left, state, evalContext);
      const r = evaluatePhytoryUiExpr(expr.right, state, evalContext);
      switch (expr.op) {
        case '==':
        case '===':
          return l === r;
        case '!=':
        case '!==':
          return l !== r;
        case '<':
          return typeof l === 'number' && typeof r === 'number' ? l < r : String(l ?? '') < String(r ?? '');
        case '<=':
          return typeof l === 'number' && typeof r === 'number' ? l <= r : String(l ?? '') <= String(r ?? '');
        case '>':
          return typeof l === 'number' && typeof r === 'number' ? l > r : String(l ?? '') > String(r ?? '');
        case '>=':
          return typeof l === 'number' && typeof r === 'number' ? l >= r : String(l ?? '') >= String(r ?? '');
        case '+':
          if (typeof l === 'number' && typeof r === 'number') {
            return Number.isFinite(l + r) ? l + r : null;
          }
          return `${l ?? ''}${r ?? ''}`;
        case '-':
          return typeof l === 'number' && typeof r === 'number' && Number.isFinite(l - r) ? l - r : null;
        case '*':
          return typeof l === 'number' && typeof r === 'number' && Number.isFinite(l * r) ? l * r : null;
        case '/':
          return typeof l === 'number' && typeof r === 'number' && r !== 0 && Number.isFinite(l / r) ? l / r : null;
        default:
          return null;
      }
    }
    case 'ternary': {
      const cond = evaluatePhytoryUiExpr(expr.test, state, evalContext);
      return cond
        ? evaluatePhytoryUiExpr(expr.consequent, state, evalContext)
        : evaluatePhytoryUiExpr(expr.alternate, state, evalContext);
    }
    case 'workspace_data': {
      const rawSource = evaluatePhytoryUiExpr(expr.sourceExpr, state, evalContext);
      const rawOpts = expr.optionsExpr ? evaluatePhytoryUiExpr(expr.optionsExpr, state, evalContext) : undefined;
      const checked = validateWorkspaceDataBinding(rawSource, rawOpts);
      if (!checked.ok) {
        evalContext?.errors?.push(checked.error);
        return null;
      }
      return checked.binding;
    }
    case 'action':
      return expr.actions.map((act) => resolveActionIntent(act, state, evalContext)).filter(Boolean);
    default:
      return null;
  }
}

function resolveActionIntent(act, state, evalContext = undefined) {
  switch (act.kind) {
    case 'set':
      return {
        type: 'local_state',
        op: 'set',
        key: act.stateKey,
        value: evaluatePhytoryUiExpr(act.valueExpr, state, evalContext),
      };
    case 'reset':
      return {
        type: 'local_state',
        op: 'reset',
        key: act.stateKey,
      };
    case 'stage_action': {
      const rawParams = evaluatePhytoryUiExpr(act.paramsExpr, state, evalContext);
      const params = isPlainObject(rawParams) && !hasUnsafeTree(rawParams, { forbidDynamicKeys: true })
        ? rawParams
        : {};
      return {
        type: 'stage_action',
        actionName: act.actionName,
        params,
      };
    }
    case 'cite_entity': {
      const rawKey = evaluatePhytoryUiExpr(act.keyExpr, state, evalContext);
      const rawVal = evaluatePhytoryUiExpr(act.valueExpr, state, evalContext);
      const rawLabel = act.labelExpr ? evaluatePhytoryUiExpr(act.labelExpr, state, evalContext) : undefined;
      const key = typeof rawKey === 'string' && FILTER_KEY_RE.test(rawKey.trim()) ? rawKey.trim() : null;
      const val = typeof rawVal === 'number' && Number.isFinite(rawVal)
        ? String(rawVal)
        : cleanShortString(rawVal, 128);
      if (!key || !val) return null;
      const label = rawLabel !== undefined ? cleanShortString(rawLabel, 160) : undefined;
      return {
        type: 'cite_entity',
        entity: {
          key,
          value: val,
          ...(label ? { label } : {}),
        },
      };
    }
    case 'prefill_followup': {
      const rawPrompt = evaluatePhytoryUiExpr(act.promptExpr, state, evalContext);
      const prompt = cleanShortString(rawPrompt, 2000);
      if (!prompt) return null;
      const rawLabel = act.labelExpr ? evaluatePhytoryUiExpr(act.labelExpr, state, evalContext) : undefined;
      const label = rawLabel !== undefined ? cleanShortString(rawLabel, 120) : undefined;
      return {
        type: 'prefill_followup',
        prompt,
        ...(label ? { label } : {}),
        ...(act.downgradedFrom ? { downgradedFrom: act.downgradedFrom } : {}),
      };
    }
    default:
      return null;
  }
}

const DATA_TABLE_OPTION_KEY_SET = new Set(DATA_TABLE_OPTION_KEYS);

function validateEvaluatedPrimitiveProps(blockName, nodeId, props, evalErrors) {
  if (blockName === 'Slider') {
    if (typeof props.label !== 'string' || !props.label.trim() || props.label.length > MAX_PHYTORY_UI_LABEL_CHARS) {
      evalErrors.push(`Block "Slider" (#${nodeId}) requires a non-empty label (<= ${MAX_PHYTORY_UI_LABEL_CHARS} chars)`);
      return;
    }
    const min = props.min;
    const max = props.max;
    if (typeof min !== 'number' || !Number.isFinite(min) || typeof max !== 'number' || !Number.isFinite(max) || min >= max) {
      evalErrors.push(`Block "Slider" (#${nodeId}) requires finite numeric bounds with min < max`);
      return;
    }
    if (props.step !== undefined && props.step !== null) {
      if (typeof props.step !== 'number' || !Number.isFinite(props.step) || props.step <= 0 || props.step > (max - min)) {
        evalErrors.push(`Block "Slider" (#${nodeId}) requires positive finite step <= (max - min)`);
        return;
      }
    }
    if (props.unit !== undefined && props.unit !== null) {
      if (typeof props.unit !== 'string' || props.unit.length > MAX_PHYTORY_UI_UNIT_CHARS) {
        evalErrors.push(`Block "Slider" (#${nodeId}) unit must be a string (<= ${MAX_PHYTORY_UI_UNIT_CHARS} chars)`);
        return;
      }
    }
    const binding = props.stateVar;
    if (!isPlainObject(binding) || typeof binding.stateKey !== 'string' || typeof binding.value !== 'number' || !Number.isFinite(binding.value)) {
      evalErrors.push(`Block "Slider" (#${nodeId}) $stateVar must hold a finite numeric value`);
      return;
    }
    props.stateVar = {
      stateKey: binding.stateKey,
      value: Math.min(max, Math.max(min, binding.value)),
    };
    return;
  }

  if (blockName === 'SearchInput') {
    if (typeof props.label !== 'string' || !props.label.trim() || props.label.length > MAX_PHYTORY_UI_LABEL_CHARS) {
      evalErrors.push(`Block "SearchInput" (#${nodeId}) requires a non-empty label (<= ${MAX_PHYTORY_UI_LABEL_CHARS} chars)`);
      return;
    }
    if (props.placeholder !== undefined && props.placeholder !== null) {
      if (typeof props.placeholder !== 'string' || props.placeholder.length > MAX_PHYTORY_UI_PLACEHOLDER_CHARS) {
        evalErrors.push(`Block "SearchInput" (#${nodeId}) placeholder must be a string (<= ${MAX_PHYTORY_UI_PLACEHOLDER_CHARS} chars)`);
        return;
      }
    }
    const binding = props.stateVar;
    if (!isPlainObject(binding) || typeof binding.stateKey !== 'string' || typeof binding.value !== 'string' || binding.value.length > MAX_PHYTORY_UI_SEARCH_QUERY_CHARS) {
      evalErrors.push(`Block "SearchInput" (#${nodeId}) $stateVar must hold a string (<= ${MAX_PHYTORY_UI_SEARCH_QUERY_CHARS} chars)`);
    }
    return;
  }

  if (blockName === 'Switch') {
    if (typeof props.label !== 'string' || !props.label.trim() || props.label.length > MAX_PHYTORY_UI_LABEL_CHARS) {
      evalErrors.push(`Block "Switch" (#${nodeId}) requires a non-empty label (<= ${MAX_PHYTORY_UI_LABEL_CHARS} chars)`);
      return;
    }
    if (props.description !== undefined && props.description !== null) {
      if (typeof props.description !== 'string' || props.description.length > MAX_PHYTORY_UI_DESCRIPTION_CHARS) {
        evalErrors.push(`Block "Switch" (#${nodeId}) description must be a string (<= ${MAX_PHYTORY_UI_DESCRIPTION_CHARS} chars)`);
        return;
      }
    }
    const binding = props.stateVar;
    if (!isPlainObject(binding) || typeof binding.stateKey !== 'string' || typeof binding.value !== 'boolean') {
      evalErrors.push(`Block "Switch" (#${nodeId}) $stateVar must hold a boolean value`);
    }
    return;
  }

  if (blockName === 'DataTable' && props.options !== undefined && props.options !== null) {
    const opts = props.options;
    if (!isPlainObject(opts) || hasUnsafeTree(opts, { forbidDynamicKeys: true })) {
      evalErrors.push(`Block "DataTable" (#${nodeId}) options must be a safe plain object`);
      return;
    }
    for (const key of Object.keys(opts)) {
      if (!DATA_TABLE_OPTION_KEY_SET.has(key)) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) contains unsupported option "${key}"`);
        return;
      }
    }
    if (opts.sortable !== undefined && opts.sortable !== null) {
      const validBool = typeof opts.sortable === 'boolean';
      const validColList = Array.isArray(opts.sortable)
        && opts.sortable.length <= MAX_PHYTORY_UI_TABLE_OPTION_COLUMNS
        && opts.sortable.every((c) => typeof c === 'string' && c.trim().length > 0 && c.length <= MAX_PHYTORY_UI_COLUMN_NAME_CHARS);
      if (!validBool && !validColList) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.sortable must be boolean or string[]`);
        return;
      }
    }
    if (opts.defaultSort !== undefined && opts.defaultSort !== null) {
      if (!isPlainObject(opts.defaultSort)) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.defaultSort must be an object`);
        return;
      }
      for (const k of Object.keys(opts.defaultSort)) {
        if (k !== 'column' && k !== 'direction') {
          evalErrors.push(`Block "DataTable" (#${nodeId}) options.defaultSort contains unsupported key "${k}"`);
          return;
        }
      }
      if (typeof opts.defaultSort.column !== 'string' || !opts.defaultSort.column.trim() || opts.defaultSort.column.length > MAX_PHYTORY_UI_COLUMN_NAME_CHARS) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.defaultSort.column must be a non-empty string`);
        return;
      }
      if (opts.defaultSort.direction !== undefined && opts.defaultSort.direction !== 'asc' && opts.defaultSort.direction !== 'desc') {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.defaultSort.direction must be "asc" or "desc"`);
        return;
      }
    }
    if (opts.searchQuery !== undefined && opts.searchQuery !== null) {
      if (typeof opts.searchQuery !== 'string' || opts.searchQuery.length > MAX_PHYTORY_UI_SEARCH_QUERY_CHARS) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.searchQuery must be a string (<= ${MAX_PHYTORY_UI_SEARCH_QUERY_CHARS} chars)`);
        return;
      }
    }
    if (opts.searchColumns !== undefined && opts.searchColumns !== null) {
      const valid = Array.isArray(opts.searchColumns)
        && opts.searchColumns.length <= MAX_PHYTORY_UI_TABLE_OPTION_COLUMNS
        && opts.searchColumns.every((c) => typeof c === 'string' && c.trim().length > 0 && c.length <= MAX_PHYTORY_UI_COLUMN_NAME_CHARS);
      if (!valid) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.searchColumns must be string[]`);
        return;
      }
    }
    for (const colKey of ['minColumn', 'maxColumn', 'filterColumn', 'entityValueColumn', 'entityLabelColumn']) {
      if (opts[colKey] !== undefined && opts[colKey] !== null) {
        if (typeof opts[colKey] !== 'string' || !opts[colKey].trim() || opts[colKey].length > MAX_PHYTORY_UI_COLUMN_NAME_CHARS) {
          evalErrors.push(`Block "DataTable" (#${nodeId}) options.${colKey} must be a non-empty string`);
          return;
        }
      }
    }
    if (opts.filterValue !== undefined && opts.filterValue !== null) {
      const validFilterVal = typeof opts.filterValue === 'boolean'
        || (typeof opts.filterValue === 'number' && Number.isFinite(opts.filterValue))
        || (typeof opts.filterValue === 'string' && opts.filterValue.length <= MAX_PHYTORY_UI_SEARCH_QUERY_CHARS);
      if (!validFilterVal) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.filterValue must be a primitive string, finite number, or boolean`);
        return;
      }
    }
    for (const numKey of ['minValue', 'maxValue']) {
      if (opts[numKey] !== undefined && opts[numKey] !== null) {
        if (typeof opts[numKey] !== 'number' || !Number.isFinite(opts[numKey])) {
          evalErrors.push(`Block "DataTable" (#${nodeId}) options.${numKey} must be a finite number`);
          return;
        }
      }
    }
    if (opts.entityKey !== undefined && opts.entityKey !== null) {
      if (typeof opts.entityKey !== 'string' || !PHYTORY_UI_FILTER_KEY_RE.test(opts.entityKey.trim())) {
        evalErrors.push(`Block "DataTable" (#${nodeId}) options.entityKey must be a valid identifier`);
        return;
      }
    }
  }
}

/**
 * Evaluates a parsed `phytory-ui` program into resolved node props against current local state.
 */
export function evaluatePhytoryUiProgram(parsed, stateOverrides = {}, options = {}) {
  if (!parsed || !parsed.ok) {
    return {
      ok: false,
      phase: 'failed',
      rootId: null,
      state: {},
      evaluatedNodes: new Map(),
      errors: parsed?.errors ?? ['Invalid phytory-ui program'],
    };
  }
  const specMap = buildSpecMap(options?.blockSpecs);
  const state = { ...parsed.initialState };
  if (isPlainObject(stateOverrides)) {
    for (const [k, v] of Object.entries(stateOverrides)) {
      if (Object.prototype.hasOwnProperty.call(parsed.initialState, k) && !containsUnsafeHtmlOrScript(v)) {
        state[k] = v;
      }
    }
  }

  const resolvedDataBindings = new Map();
  const evalErrors = [];
  const evalContext = { dataBindings: resolvedDataBindings, errors: evalErrors };
  if (parsed.dataBindings instanceof Map) {
    for (const [dataId, entry] of parsed.dataBindings.entries()) {
      const binding = evaluatePhytoryUiExpr(entry.expr, state, evalContext);
      if (binding) resolvedDataBindings.set(dataId, binding);
    }
  }

  const resolveNodeId = (id, seen = new Set()) => {
    if (!id || typeof id !== 'string' || seen.has(id)) return null;
    const node = parsed.nodes.get(id);
    if (!node) return id; // unresolved streaming placeholder
    if (node.kind === 'alias') {
      const target = evaluatePhytoryUiExpr(node.aliasExpr, state, evalContext);
      if (typeof target === 'string') {
        const nextSeen = new Set(seen);
        nextSeen.add(id);
        return resolveNodeId(target, nextSeen);
      }
      if (Array.isArray(target)) {
        return target
          .map((item) => (typeof item === 'string' ? resolveNodeId(item, new Set([...seen, id])) : null))
          .filter(Boolean);
      }
      return null;
    }
    return id;
  };

  const normalizeChildIds = (val) => {
    if (typeof val === 'string') {
      const resolved = resolveNodeId(val);
      if (Array.isArray(resolved)) return resolved;
      return resolved ? [resolved] : [];
    }
    if (Array.isArray(val)) {
      const out = [];
      for (const item of val) {
        if (typeof item === 'string') {
          const resolved = resolveNodeId(item);
          if (Array.isArray(resolved)) out.push(...resolved);
          else if (resolved) out.push(resolved);
        }
      }
      return out;
    }
    return [];
  };

  const evaluatedNodes = new Map();
  for (const id of parsed.nodeOrder) {
    const node = parsed.nodes.get(id);
    if (!node || node.kind !== 'block') continue;
    const spec = specMap.get(node.blockName);
    if (!spec) continue;
    const childSlotSet = new Set(spec.childArgIndices ?? []);
    const stateSlotSet = new Set(spec.stateVarArgIndices ?? []);
    const props = {};
    for (let idx = 0; idx < node.argExprs.length; idx += 1) {
      const propName = spec.positionalArgs[idx];
      const argExpr = node.argExprs[idx];
      if (childSlotSet.has(idx)) {
        const rawEval = evaluatePhytoryUiExpr(argExpr, state, evalContext);
        props[propName] = normalizeChildIds(rawEval);
      } else if (stateSlotSet.has(idx) && argExpr.kind === 'var') {
        props[propName] = {
          stateKey: argExpr.name,
          value: state[argExpr.name],
        };
      } else {
        props[propName] = evaluatePhytoryUiExpr(argExpr, state, evalContext);
      }
    }
    validateEvaluatedPrimitiveProps(node.blockName, id, props, evalErrors);
    evaluatedNodes.set(id, {
      id,
      blockName: node.blockName,
      props,
    });
  }

  if (evalErrors.length > 0 && parsed.phase !== 'streaming') {
    return {
      ok: false,
      phase: 'failed',
      rootId: null,
      state,
      evaluatedNodes: new Map(),
      errors: evalErrors,
    };
  }

  const resolvedRoot = parsed.rootId ? resolveNodeId(parsed.rootId) : null;
  const effectiveRootId = Array.isArray(resolvedRoot) ? (resolvedRoot[0] ?? null) : resolvedRoot;

  return {
    ok: true,
    phase: parsed.phase,
    rootId: effectiveRootId,
    state,
    evaluatedNodes,
    unresolvedRefs: parsed.unresolvedRefs,
    errors: [],
  };
}

/**
 * Validates a settled `'generative_layout'` stage/canvas block payload (`{ code, fallbackMarkdown? }`).
 */
export function validateGenerativeLayoutPayload(rawPayload, blockId = 'generative_layout', options = {}) {
  if (!isPlainObject(rawPayload) || hasUnsafeTree(rawPayload, { forbidDynamicKeys: true })) {
    return { ok: false, error: `generative_layout block "${blockId}".payload must be a safe plain object` };
  }
  const allowedKeys = new Set(['code', 'fallbackMarkdown']);
  for (const key of Object.keys(rawPayload)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `generative_layout block "${blockId}" contains unsupported payload field "${key}"` };
    }
  }
  if (typeof rawPayload.code !== 'string' || rawPayload.code.trim().length === 0) {
    return { ok: false, error: `generative_layout block "${blockId}".payload.code must be a non-empty string` };
  }
  if (CONTROL_CHAR_RE.test(rawPayload.code) || containsUnsafeHtmlOrScript(rawPayload.code)) {
    return { ok: false, error: `generative_layout block "${blockId}".payload.code contains disallowed HTML, script, or control characters` };
  }
  const parsed = parsePhytoryUi(rawPayload.code, {
    isStreaming: false,
    blockSpecs: options?.blockSpecs,
    maxNodes: options?.maxNodes,
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: `generative_layout block "${blockId}" failed phytory-ui validation: ${parsed.errors[0] ?? 'invalid syntax'}`,
    };
  }
  const evaluated = evaluatePhytoryUiProgram(parsed, {}, { blockSpecs: options?.blockSpecs });
  if (!evaluated.ok) {
    return {
      ok: false,
      error: `generative_layout block "${blockId}" failed phytory-ui evaluation: ${evaluated.errors[0] ?? 'invalid arguments'}`,
    };
  }
  let fallbackMarkdown;
  if (rawPayload.fallbackMarkdown !== undefined) {
    if (
      typeof rawPayload.fallbackMarkdown !== 'string'
      || rawPayload.fallbackMarkdown.length > 16_000
      || CONTROL_CHAR_RE.test(rawPayload.fallbackMarkdown)
      || containsUnsafeHtmlOrScript(rawPayload.fallbackMarkdown)
    ) {
      return { ok: false, error: `generative_layout block "${blockId}".payload.fallbackMarkdown is invalid` };
    }
    fallbackMarkdown = rawPayload.fallbackMarkdown;
  }
  return {
    ok: true,
    payload: {
      code: rawPayload.code,
      ...(fallbackMarkdown !== undefined ? { fallbackMarkdown } : {}),
    },
  };
}

/**
 * Deterministically compiles the system prompt instruction slice from active `positionalArgs` block specs.
 */
export function compilePhytoryUiPromptSlice(customSpecs) {
  const specMap = buildSpecMap(customSpecs);
  const signatures = [];
  for (const spec of specMap.values()) {
    const sig = spec.promptDescription
      || `${spec.name}(${spec.positionalArgs.join(', ')})`;
    signatures.push(`- ${sig}`);
  }
  return [
    `## Generative Exploration Blocks (\`\`\`${PHYTORY_UI_FENCE_LANG})`,
    'Treat both scientific research inquiries and software engineering tasks with unified project rigor across Session Mode and Canvas Mode.',
    `When a user's idea is still half-formed, involves route trade-offs or scope boundaries, prepares a next-step assignment, or benefits from interactive multi-metric comparisons, local filterable tables, or exploratory KPI summaries, adaptively emit a compact fenced \`\`\`${PHYTORY_UI_FENCE_LANG} block instead of a wall of prose.`,
    'Project visualization alignment & assignment guidance:',
    '- Use compact visual layouts to clarify options and boundaries: candidate route cards (`Grid`, `Tabs`, `Callout`), sortable/filterable comparison tables with optional row-click entity citation (`DataTable` with `options: { sortable, searchQuery, minColumn/minValue, maxColumn/maxValue, filterColumn/filterValue, entityKey }`), local ephemeral controls (`ToggleGroup`, `FilterSelect`, `Slider`, `SearchInput`, `Switch` bound to `$state`; boolean `Switch` states can bind `filterValue: $flag` or `$flag ? true : "all"` so OFF shows all rows), and filterable verification checklists (`KeyValueList` or `RankedList`).',
    '- Pair aligned options with `ActionButton(label, @PrefillFollowup(prompt, label?))` so the user can assign a clear, concrete next-step prompt in one click — use direct task instructions when scope is clear, or prefill `/grill-me ...` (converge ambiguous decisions), `/wayfinder ...` (map multi-route explorations), or `/to-spec ...` (freeze an agreed specification) according to scope and ambiguity.',
    '- Push Right / human sign-off safety: `@PrefillFollowup` buttons ONLY prefill an editable draft (Session composer or Canvas Thought Node draft) for human review — they never auto-send turns, never silently mutate `.phytory/work/` truth files, and never replace explicit human approval.',
    'Rules:',
    '- Line-oriented positional statements: `$var = literal` for local ephemeral UI state, `dataId = WorkspaceData(pathOrIndex, options?)` for read-only workspace structured data bindings, `id = BlockName(arg1, arg2, ...)` for nodes, and a required `root = ...` entry node.',
    '- Read-only workspace data bindings (> 32 KB safe): bind workspace-relative `.csv`, `.tsv`, `.json`, or `"analysis-index:<indexId>"` slices via `WorkspaceData("data/cohort.csv", { columns?: [...], limit?: 200, offset?: 0, filterColumn?: "...", filterValue?: $var, table?: "..." })` directly into `DataTable`, `SimpleChart`, or `SpecChart` instead of pasting large raw tables inline.',
    `- Exploration Stage live view evolution: add \`viewId=<slug> title="..."\` on the fence header (e.g. \`\`\`${PHYTORY_UI_FENCE_LANG} viewId=cohort-overview title="Cohort Overview"\`) to create a persistent stage view or update an existing \`viewId\` in place with automatic version undo history.`,
    '- Stream friendly: define `root = Stack([...])` early or at the end; child slots take node identifiers (`[kpis, table]`).',
    '- Allowed actions inside `ActionButton`: `@Set($var, val)`, `@Reset($var)`, `@StageAction(actionName, flatParams)`, `@CiteEntity(key, value, label?)`, `@PrefillFollowup(prompt, label?)`, or `Action([...])`.',
    '- Strictly forbidden: `Query(...)`, `Mutation(...)`, `@Run(...)`, `@OpenUrl(...)`, raw HTML/script tags, or provenance-locked scientific evidence blocks.',
    'Available blocks:',
    ...signatures,
    '',
    '## Generative Micro-App Artifacts (```phytory-artifact)',
    'When an inquiry requires bespoke 2D/3D physical field or flow simulations, custom interactive Canvas/SVG/WebGL rendering, or multi-parameter domain calculators beyond the declarative `phytory-ui` catalog, author a file-backed offline Generative Micro-App Artifact (Route B):',
    '- File-backed workspace layout: write `index.html` and classic `.js`/`.css` files under `.phytory/artifacts/<artifactId>/` in the active workspace using native file write/edit tools instead of dumping raw HTML/JS bundles into chat.',
    '- Offline sandbox, theme sync & bundled viz runtime: run inside `<iframe sandbox="allow-scripts">` under strict offline CSP (`connect-src \'none\'`, exact-origin `/workspace-assets/` subresource scoping, zero external CDN URLs). Include `<link rel="stylesheet" href="/workspace-assets/__runtime__/phytory-artifact-base.css">`, `<script src="/workspace-assets/__runtime__/phytory-artifact-bridge.js"></script>`, and optional `<script src="/workspace-assets/__runtime__/phytory-offline-viz.js"></script>` (`window.PhytoryOfflineViz` zero-dependency theme-aware CSV/TSV/OBJ parser, 2D SVG/Canvas scientific plotting, and interactive 3D orbit projection). Style with `--wb-*` theme CSS variables (`--wb-surface`, `--wb-card`, `--wb-ink`, `--wb-ink-muted`, `--wb-line`, `--wb-accent`). Because `connect-src \'none\'` blocks `fetch()` and `XMLHttpRequest` inside artifacts, ALWAYS read confined workspace `.csv`/`.tsv`/`.glb`/`.gltf`/`.obj`/`.stl`/`.pdb` or `.phytory/scenes/*.json` data via `await window.PhytoryArtifactBridge.readWorkspaceAsset("relative/path")` (or `await PhytoryOfflineViz.loadWorkspaceTable("relative/path")`), and use `PhytoryArtifactBridge.resolveWorkspaceAsset("relative/path")` only for static `<img src>` / `<video>` / `<audio>` tags.',
    '- Single-layer host card chrome: NEVER render a duplicate outer action bar inside the artifact HTML (actions such as Pin to Stage, Send to Canvas, Save to Workspace Views, Revision Rollback, Presentation Mode, and View Source belong exclusively to the host card header). Use `PhytoryArtifactBridge.citeEntity(...)`, `prefillFollowup(...)`, or `dispatchStageAction(...)` for read-only host interactions.',
    '- Descriptor & incremental evolution: after writing or editing files on disk, reference the micro-app in chat with a compact ```phytory-artifact JSON block (`{"artifactId":"<slug>","viewId":"artifact-<slug>","title":"...","entry":"index.html"}`). On follow-up modification turns, apply targeted native file `edit` diffs (10-20 lines) to existing `.phytory/artifacts/<artifactId>/` files rather than rewriting the entire micro-app from scratch.',
    '',
    '### Pre-Turn Advisory UI Routing (<turn_ui_hint>)',
    '- A transient `<turn_ui_hint>` block may accompany a user turn with a pre-turn heuristic suggestion for modality (`prose` | `phytory_ui` | `artifact`; deterministically mapped to `inline` for `prose` and `stage` Exploration Stage for `phytory_ui`/`artifact`) and target (`new` | `edit:<viewId>`).',
    '- `<turn_ui_hint>` is strictly advisory: follow it when appropriate (especially `edit:<viewId>` in-place updates rather than creating duplicate parallel cards), and freely override (upgrade or downgrade) the suggested modality or target whenever inspecting actual workspace files via `read`/`bash` tools reveals that real data size, dimensionality, or user intent warrants a better fit.',
  ].join('\n');
}
