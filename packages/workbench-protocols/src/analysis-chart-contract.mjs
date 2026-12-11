/**
 * Single-source pure-ESM protocol contract and fail-closed validator/normalizer
 * for `analysis-chart/1` across all 4 renderers (`flint`, `meta_forest`,
 * `nomogram`, `publication_asset`) — shared by host `workbench/dsh/` tools,
 * Workspace Report Stage decoding/validation, and browser workbench UI (ADR 0036).
 *
 * Strictly zero external dependencies and domain-neutral. Never writes to or
 * impersonates frozen `EvidenceRecord` ledgers.
 */

export const ANALYSIS_CHART_SCHEMA_VERSION = 'analysis-chart/1';

export const ANALYSIS_CHART_RENDERERS = Object.freeze([
  'flint',
  'meta_forest',
  'nomogram',
  'publication_asset',
]);

export const ANALYSIS_CHART_STAT_ENGINES = Object.freeze([
  'python',
  'r',
  'none',
]);

export const ANALYSIS_CHART_DATASET_SOURCES = Object.freeze([
  'user_file',
  'workspace',
  'frozen_dataset',
]);

export const ANALYSIS_CHART_DATA_MODES = Object.freeze([
  'verified_data',
  'mock_placeholder',
]);

export const META_FOREST_MODES = Object.freeze([
  'stratified_regression',
  'single_rate',
  'two_arm_rate',
  'single_arm_mean',
  'two_arm_mean',
]);

export const META_FOREST_MODELS = Object.freeze([
  'fixed',
  'random',
]);

export const NOMOGRAM_MODEL_TYPES = Object.freeze([
  'logistic',
  'cox',
]);

export const ANALYSIS_CHART_TOOL_NAMES = Object.freeze([
  'emit_analysis_chart',
  'emit_publication_figure',
  'run_statistical_chart',
  'render_analysis_chart',
  'flint_chart',
  'flint_render_chart',
]);

export const MAX_INLINE_DATA_ROWS = 100_000;
export const MAX_CANVAS_DIM = 4_000;
export const MAX_ANALYSIS_CHART_PATH_LENGTH = 1024;
export const MAX_PUBLICATION_SVG_LENGTH = 10 * 1024 * 1024;

/**
 * Canonical mapping from ADR-0020 extended/lowercase chartType aliases to
 * Vega-Lite built-in Flint template names.
 */
export const FLINT_CHART_TYPE_ALIASES = Object.freeze({
  heatmap: 'Heatmap',
  binned_scatter: 'Scatter Plot',
  longitudinal_trajectory: 'Line Chart',
  bar: 'Bar Chart',
  line: 'Line Chart',
  scatter: 'Scatter Plot',
  histogram: 'Histogram',
  boxplot: 'Boxplot',
  area: 'Area Chart',
  violin: 'Violin Plot',
  density: 'Density Plot',
});

const RENDERER_SET = new Set(ANALYSIS_CHART_RENDERERS);
const STAT_ENGINE_SET = new Set(ANALYSIS_CHART_STAT_ENGINES);
const DATASET_SOURCE_SET = new Set(ANALYSIS_CHART_DATASET_SOURCES);
const DATA_MODE_SET = new Set(ANALYSIS_CHART_DATA_MODES);
const META_FOREST_MODE_SET = new Set(META_FOREST_MODES);
const META_FOREST_MODEL_SET = new Set(META_FOREST_MODELS);
const NOMOGRAM_MODEL_TYPE_SET = new Set(NOMOGRAM_MODEL_TYPES);

const TOP_LEVEL_ALLOWED_KEYS = new Set([
  'schema_version',
  'id',
  'title',
  'subtitle',
  'renderer',
  'flint_spec',
  'model_payload',
  'provenance',
  'publication_asset',
  'journal_profile',
  'reference_excerpt_ref',
  'data_mode',
  'source_data_sha256',
  'artifacts',
  'map_attribution',
]);

const PROVENANCE_ALLOWED_KEYS = new Set([
  'stat_engine',
  'script_ref',
  'data_sha256',
  'dataset_source',
  'packages',
  'engine_version',
  'runtime_note',
  'script_content',
]);

const PUBLICATION_ASSET_ALLOWED_KEYS = new Set([
  'svg_path',
  'pdf_path',
  'svg_content',
  'pdf_data_base64',
  'dpi',
  'aspect_ratio',
  'width_mm',
  'height_mm',
]);

const ARTIFACT_ALLOWED_KEYS = new Set(['kind', 'workspace_path']);
const MAP_ATTRIBUTION_ALLOWED_KEYS = new Set(['mapApprovalNo', 'source', 'version']);

const META_FOREST_PAYLOAD_ALLOWED_KEYS = new Set([
  'kind',
  'mode',
  'effectMeasure',
  'nullValue',
  'logScale',
  'rows',
  'subgroups',
  'pooled',
]);

const META_FOREST_ROW_ALLOWED_KEYS = new Set([
  'id',
  'label',
  'effect',
  'ciLow',
  'ciHigh',
  'weight',
  'events',
  'n',
  'eventsControl',
  'nControl',
  'mean',
  'sd',
  'meanControl',
  'sdControl',
  'subgroup',
  'pValue',
]);

const META_FOREST_POOLED_ALLOWED_KEYS = new Set([
  'label',
  'effect',
  'ciLow',
  'ciHigh',
  'model',
  'i2',
  'qStat',
  'qP',
  'tau2',
  'zStat',
  'pValue',
]);

const META_FOREST_SUBGROUP_ALLOWED_KEYS = new Set([
  ...META_FOREST_POOLED_ALLOWED_KEYS,
  'subgroup',
]);

const NOMOGRAM_PAYLOAD_ALLOWED_KEYS = new Set([
  'kind',
  'modelType',
  'outcomeLabel',
  'intercept',
  'baselineSurvivals',
  'predictors',
  'maxAxisPoints',
]);

const NOMOGRAM_HORIZON_ALLOWED_KEYS = new Set(['label', 'time', 'baselineSurvival']);

const NOMOGRAM_CONTINUOUS_ALLOWED_KEYS = new Set([
  'name',
  'label',
  'kind',
  'min',
  'max',
  'step',
  'defaultValue',
  'unit',
  'coefficient',
  'reference',
]);

const NOMOGRAM_CATEGORICAL_ALLOWED_KEYS = new Set([
  'name',
  'label',
  'kind',
  'levels',
  'defaultValue',
]);

const NOMOGRAM_LEVEL_ALLOWED_KEYS = new Set(['value', 'label', 'coefficient']);

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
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

// eslint-disable-next-line no-control-regex
const STRICT_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const UNSAFE_HTML_TAG_RE = /<\/?(?:script|iframe|object|embed|svg|style|link|meta|base|form|input|button|textarea|select|applet|frame|frameset|img|video|audio|source|canvas|div|span|p|a|table|tr|td|th|h[1-6]|body|html|head|marquee|details|template|dialog|portal)\b[^>]*>/i;
const UNSAFE_HTML_OPEN_PREFIX_RE = /<(?:script|iframe|object|embed|svg|style|link|meta|base|form|applet|frame|frameset)\b/i;
const UNSAFE_EVENT_ATTR_RE = /<[a-z][a-z0-9-]*\b[^>]*\bon[a-z]+\s*=/i;
const UNSAFE_URI_SCHEME_RE = /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*text\/html\b|\bsrcdoc\s*=/i;

const UNSAFE_SVG_TAG_RE = /<\/?(?:script|foreignObject|iframe|object|embed|applet|meta|base|form|frame|frameset|link)\b/i;
const UNSAFE_SVG_EVENT_ATTR_RE = /<[a-z][a-z0-9:_-]*\b[^>]*\bon[a-z]+\s*=/i;
const SVG_OPEN_TAG_RE = /<svg\b/i;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function containsUnsafeHtmlString(text) {
  return (
    UNSAFE_HTML_TAG_RE.test(text)
    || UNSAFE_HTML_OPEN_PREFIX_RE.test(text)
    || UNSAFE_EVENT_ATTR_RE.test(text)
    || UNSAFE_URI_SCHEME_RE.test(text)
  );
}

function containsUnsafeScriptContentString(text) {
  return (
    /<\/?(?:script|iframe|object|embed|applet)\b/i.test(text)
    || UNSAFE_EVENT_ATTR_RE.test(text)
    || UNSAFE_URI_SCHEME_RE.test(text)
  );
}

/**
 * Validate inline SVG markup for `publication_asset.svg_content`: must be an
 * `<svg>` document and must not contain active scripts, foreignObject/HTML
 * embeds, inline `on*=` event handlers, or dangerous URI schemes.
 */
export function isSafePublicationSvg(svgContent) {
  if (typeof svgContent !== 'string') return false;
  const trimmed = svgContent.trim();
  if (!trimmed || trimmed.length > MAX_PUBLICATION_SVG_LENGTH) return false;
  if (trimmed.includes('\0')) return false;
  if (!SVG_OPEN_TAG_RE.test(trimmed)) return false;
  if (
    UNSAFE_SVG_TAG_RE.test(trimmed)
    || UNSAFE_SVG_EVENT_ATTR_RE.test(trimmed)
    || UNSAFE_URI_SCHEME_RE.test(trimmed)
  ) {
    return false;
  }
  return true;
}

function hasUnsafeChartTree(root, { maxDepth = 20, maxNodes = 250_000 } = {}) {
  const stack = [{ value: root, depth: 0, path: '' }];
  let visited = 0;
  while (stack.length > 0) {
    const { value, depth, path } = stack.pop();
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) {
      return { unsafe: true, reason: 'chart payload exceeds maximum nesting depth or node limit' };
    }
    if (typeof value === 'function' || typeof value === 'symbol') {
      return { unsafe: true, reason: `${path || 'root'}: disallowed non-JSON value` };
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return { unsafe: true, reason: `${path || 'root'}: number must be finite` };
    }
    if (typeof value === 'string') {
      if (path === 'publication_asset.svg_content') {
        if (!isSafePublicationSvg(value)) {
          return {
            unsafe: true,
            reason: 'publication_asset.svg_content: must be safe SVG without scripts, foreignObject, or event handlers',
          };
        }
        continue;
      }
      if (path === 'provenance.script_content') {
        if (value.includes('\0') || containsUnsafeScriptContentString(value)) {
          return {
            unsafe: true,
            reason: 'provenance.script_content: contains disallowed script/HTML payload',
          };
        }
        continue;
      }
      if (containsUnsafeHtmlString(value)) {
        return {
          unsafe: true,
          reason: `${path || 'root'}: contains disallowed raw HTML or script content`,
        };
      }
      continue;
    }
    if (value && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i -= 1) {
          stack.push({ value: value[i], depth: depth + 1, path: `${path}[${i}]` });
        }
      } else {
        if (!isPlainObject(value)) {
          return { unsafe: true, reason: `${path || 'root'}: must be a plain object` };
        }
        const keys = Object.getOwnPropertyNames(value);
        for (let i = keys.length - 1; i >= 0; i -= 1) {
          const key = keys[i];
          if (FORBIDDEN_PROTO_KEYS.has(key)) {
            return { unsafe: true, reason: `${path ? `${path}.` : ''}${key}: prototype pollution key is forbidden` };
          }
          if (FORBIDDEN_DYNAMIC_KEYS.has(key)) {
            return { unsafe: true, reason: `${path ? `${path}.` : ''}${key}: disallowed dynamic/HTML key` };
          }
          stack.push({
            value: value[key],
            depth: depth + 1,
            path: path ? `${path}.${key}` : key,
          });
        }
      }
    }
  }
  return { unsafe: false };
}

function checkAllowedKeys(obj, allowed, prefix, errors) {
  let ok = true;
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${prefix ? `${prefix}.` : ''}${key}: unsupported field`);
      ok = false;
    }
  }
  return ok;
}

function readNonEmptyString(value, path, errors) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${path}: must be a non-empty string`);
    return undefined;
  }
  if (STRICT_CONTROL_CHAR_RE.test(value)) {
    errors.push(`${path}: contains invalid control characters`);
    return undefined;
  }
  return value.trim();
}

function readOptionalNonEmptyString(value, path, errors) {
  if (value === undefined) return undefined;
  return readNonEmptyString(value, path, errors);
}

function readFiniteNumber(value, path, errors, { min = -Infinity, max = Infinity, gt = -Infinity, lt = Infinity } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${path}: must be a finite number`);
    return undefined;
  }
  if (value < min) {
    errors.push(`${path}: must be >= ${min}`);
    return undefined;
  }
  if (value > max) {
    errors.push(`${path}: must be <= ${max}`);
    return undefined;
  }
  if (!(value > gt)) {
    errors.push(`${path}: must be > ${gt}`);
    return undefined;
  }
  if (!(value < lt)) {
    errors.push(`${path}: must be < ${lt}`);
    return undefined;
  }
  return value;
}

function readOptionalFiniteNumber(value, path, errors, bounds = {}) {
  if (value === undefined) return undefined;
  return readFiniteNumber(value, path, errors, bounds);
}

function isSafeRelativeWorkspacePath(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ANALYSIS_CHART_PATH_LENGTH) return false;
  if (
    trimmed.includes('\0')
    || trimmed.includes('\\')
    || /^[A-Za-z]:/.test(trimmed)
    || trimmed.startsWith('/')
    || STRICT_CONTROL_CHAR_RE.test(trimmed)
  ) {
    return false;
  }
  const segments = trimmed.split('/');
  return !segments.some((seg) => seg === '' || seg === '.' || seg === '..');
}

function readSafeAssetPath(value, path, errors, { requireRelative = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${path}: must be a non-empty path string`);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_ANALYSIS_CHART_PATH_LENGTH || trimmed.includes('\0') || STRICT_CONTROL_CHAR_RE.test(trimmed)) {
    errors.push(`${path}: invalid path length or control characters`);
    return undefined;
  }
  if (requireRelative) {
    if (!isSafeRelativeWorkspacePath(trimmed)) {
      errors.push(`${path}: must be a safe workspace-relative POSIX path without .., backslashes, or absolute prefixes`);
      return undefined;
    }
    return trimmed;
  }
  // Even when absolute local paths are permitted (e.g., stat_charts output_dir), block traversal segments and remote URLs.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    errors.push(`${path}: remote URL is not allowed for local asset paths`);
    return undefined;
  }
  const normalizedSlashes = trimmed.replaceAll('\\', '/');
  if (normalizedSlashes.split('/').some((seg) => seg === '..')) {
    errors.push(`${path}: must not contain path traversal (..)`);
    return undefined;
  }
  return trimmed;
}

function validateProvenance(rawProv, dataMode, options, errors) {
  if (!isPlainObject(rawProv)) {
    errors.push('provenance: must be an object');
    return undefined;
  }
  checkAllowedKeys(rawProv, PROVENANCE_ALLOWED_KEYS, 'provenance', errors);

  const statEngine = typeof rawProv.stat_engine === 'string' && STAT_ENGINE_SET.has(rawProv.stat_engine)
    ? rawProv.stat_engine
    : undefined;
  if (!statEngine) {
    errors.push(`provenance.stat_engine: must be one of ${ANALYSIS_CHART_STAT_ENGINES.join(', ')}`);
  }

  const scriptRef = readNonEmptyString(rawProv.script_ref, 'provenance.script_ref', errors);
  const dataSha256 = readNonEmptyString(rawProv.data_sha256, 'provenance.data_sha256', errors);
  const datasetSource = readNonEmptyString(rawProv.dataset_source, 'provenance.dataset_source', errors);

  if (datasetSource !== undefined) {
    if (dataMode === 'mock_placeholder') {
      if (!/mock|placeholder/i.test(datasetSource)) {
        errors.push('provenance.dataset_source: mock_placeholder 模式的 dataset_source 必须显式包含 mock 或 placeholder 标记');
      }
    } else if (!DATASET_SOURCE_SET.has(datasetSource)) {
      errors.push('provenance.dataset_source: 非 mock_placeholder 模式下 dataset_source 必须为 user_file、workspace 或 frozen_dataset');
    }
  }

  let packages;
  if (rawProv.packages === undefined) {
    if (options.requirePackages === true) {
      errors.push('provenance.packages: must be an array of strings');
    } else {
      packages = [];
    }
  } else if (!Array.isArray(rawProv.packages)) {
    errors.push('provenance.packages: must be an array of strings');
  } else {
    packages = [];
    for (let i = 0; i < rawProv.packages.length; i += 1) {
      const pkg = readNonEmptyString(rawProv.packages[i], `provenance.packages[${i}]`, errors);
      if (pkg !== undefined) packages.push(pkg);
    }
  }

  const engineVersion = readOptionalNonEmptyString(rawProv.engine_version, 'provenance.engine_version', errors);
  const runtimeNote = readOptionalNonEmptyString(rawProv.runtime_note, 'provenance.runtime_note', errors);

  let scriptContent;
  if (rawProv.script_content !== undefined) {
    if (typeof rawProv.script_content !== 'string') {
      errors.push('provenance.script_content: must be a string');
    } else {
      scriptContent = rawProv.script_content;
    }
  }

  if (dataMode === 'mock_placeholder' && options.requireMockPlaceholderScriptToken === true) {
    if (typeof scriptContent !== 'string' || !scriptContent.includes('MOCK_PLACEHOLDER')) {
      errors.push('provenance.script_content: mock_placeholder mode requires provenance.script_content containing the explicit MOCK_PLACEHOLDER token');
    }
  }

  if (!statEngine || !scriptRef || !dataSha256 || !datasetSource || !packages) {
    return undefined;
  }

  return {
    stat_engine: statEngine,
    script_ref: scriptRef,
    data_sha256: dataSha256,
    dataset_source: datasetSource,
    packages,
    ...(engineVersion !== undefined ? { engine_version: engineVersion } : {}),
    ...(runtimeNote !== undefined ? { runtime_note: runtimeNote } : {}),
    ...(scriptContent !== undefined ? { script_content: scriptContent } : {}),
  };
}

function validatePublicationAsset(rawAsset, options, errors) {
  if (!isPlainObject(rawAsset)) {
    errors.push('publication_asset: must be an object');
    return undefined;
  }
  checkAllowedKeys(rawAsset, PUBLICATION_ASSET_ALLOWED_KEYS, 'publication_asset', errors);

  const requireRelative = options.requireRelativeAssetPaths === true;
  const svgPath = rawAsset.svg_path === undefined
    ? undefined
    : readSafeAssetPath(rawAsset.svg_path, 'publication_asset.svg_path', errors, { requireRelative });
  const pdfPath = rawAsset.pdf_path === undefined
    ? undefined
    : readSafeAssetPath(rawAsset.pdf_path, 'publication_asset.pdf_path', errors, { requireRelative });

  let svgContent;
  if (rawAsset.svg_content !== undefined) {
    if (typeof rawAsset.svg_content !== 'string' || !rawAsset.svg_content.trim()) {
      errors.push('publication_asset.svg_content: must be a non-empty SVG string');
    } else if (!isSafePublicationSvg(rawAsset.svg_content)) {
      errors.push('publication_asset.svg_content: must be safe SVG without scripts, foreignObject, or event handlers');
    } else {
      svgContent = rawAsset.svg_content.trim();
    }
  }

  let pdfDataBase64;
  if (rawAsset.pdf_data_base64 !== undefined) {
    if (typeof rawAsset.pdf_data_base64 !== 'string' || !rawAsset.pdf_data_base64.trim()) {
      errors.push('publication_asset.pdf_data_base64: must be a non-empty string');
    } else if (STRICT_CONTROL_CHAR_RE.test(rawAsset.pdf_data_base64)) {
      errors.push('publication_asset.pdf_data_base64: contains invalid control characters');
    } else {
      pdfDataBase64 = rawAsset.pdf_data_base64.trim();
    }
  }

  const dpi = readOptionalFiniteNumber(rawAsset.dpi, 'publication_asset.dpi', errors, { gt: 0 });
  const aspectRatio = readOptionalFiniteNumber(rawAsset.aspect_ratio, 'publication_asset.aspect_ratio', errors, { gt: 0 });
  const widthMm = readOptionalFiniteNumber(rawAsset.width_mm, 'publication_asset.width_mm', errors, { gt: 0 });
  const heightMm = readOptionalFiniteNumber(rawAsset.height_mm, 'publication_asset.height_mm', errors, { gt: 0 });

  if (!svgPath && !pdfPath && !svgContent && !pdfDataBase64) {
    errors.push('publication_asset: 必须至少提供 svg_path、pdf_path、svg_content 或 pdf_data_base64 之一');
    return undefined;
  }

  return {
    ...(svgPath !== undefined ? { svg_path: svgPath } : {}),
    ...(pdfPath !== undefined ? { pdf_path: pdfPath } : {}),
    ...(svgContent !== undefined ? { svg_content: svgContent } : {}),
    ...(pdfDataBase64 !== undefined ? { pdf_data_base64: pdfDataBase64 } : {}),
    ...(dpi !== undefined ? { dpi } : {}),
    ...(aspectRatio !== undefined ? { aspect_ratio: aspectRatio } : {}),
    ...(widthMm !== undefined ? { width_mm: widthMm } : {}),
    ...(heightMm !== undefined ? { height_mm: heightMm } : {}),
  };
}

function validateMetaForestPooled(raw, path, errors, requireSubgroup = false) {
  if (!isPlainObject(raw)) {
    errors.push(`${path}: must be an object`);
    return undefined;
  }
  checkAllowedKeys(
    raw,
    requireSubgroup ? META_FOREST_SUBGROUP_ALLOWED_KEYS : META_FOREST_POOLED_ALLOWED_KEYS,
    path,
    errors,
  );
  const subgroup = requireSubgroup ? readNonEmptyString(raw.subgroup, `${path}.subgroup`, errors) : undefined;
  const label = readOptionalNonEmptyString(raw.label, `${path}.label`, errors);
  const effect = readFiniteNumber(raw.effect, `${path}.effect`, errors);
  const ciLow = readFiniteNumber(raw.ciLow, `${path}.ciLow`, errors);
  const ciHigh = readFiniteNumber(raw.ciHigh, `${path}.ciHigh`, errors);
  if (ciLow !== undefined && ciHigh !== undefined && ciLow > ciHigh) {
    errors.push(`${path}: ciLow 不得大于 ciHigh`);
  }
  const model = typeof raw.model === 'string' && META_FOREST_MODEL_SET.has(raw.model)
    ? raw.model
    : undefined;
  if (!model) {
    errors.push(`${path}.model: must be "fixed" or "random"`);
  }
  const i2 = readFiniteNumber(raw.i2, `${path}.i2`, errors, { min: 0, max: 100 });
  const qStat = readFiniteNumber(raw.qStat, `${path}.qStat`, errors, { min: 0 });
  const qP = readFiniteNumber(raw.qP, `${path}.qP`, errors, { min: 0, max: 1 });
  const tau2 = readOptionalFiniteNumber(raw.tau2, `${path}.tau2`, errors, { min: 0 });
  const zStat = readOptionalFiniteNumber(raw.zStat, `${path}.zStat`, errors);
  const pValue = readOptionalFiniteNumber(raw.pValue, `${path}.pValue`, errors, { min: 0, max: 1 });

  if (effect === undefined || ciLow === undefined || ciHigh === undefined || !model || i2 === undefined || qStat === undefined || qP === undefined) {
    return undefined;
  }
  if (requireSubgroup && !subgroup) return undefined;

  return {
    ...(requireSubgroup ? { subgroup } : {}),
    ...(label !== undefined ? { label } : {}),
    effect,
    ciLow,
    ciHigh,
    model,
    i2,
    qStat,
    qP,
    ...(tau2 !== undefined ? { tau2 } : {}),
    ...(zStat !== undefined ? { zStat } : {}),
    ...(pValue !== undefined ? { pValue } : {}),
  };
}

function validateMetaForestPayload(raw, errors) {
  if (!isPlainObject(raw)) {
    errors.push('model_payload: must be a MetaForestPayload object');
    return undefined;
  }
  checkAllowedKeys(raw, META_FOREST_PAYLOAD_ALLOWED_KEYS, 'model_payload', errors);

  const kind = raw.kind === undefined ? 'meta_forest' : raw.kind;
  if (kind !== 'meta_forest') {
    errors.push('model_payload.kind: must be "meta_forest"');
  }
  const mode = raw.mode === undefined ? 'two_arm_rate' : raw.mode;
  if (typeof mode !== 'string' || !META_FOREST_MODE_SET.has(mode)) {
    errors.push(`model_payload.mode: must be one of ${META_FOREST_MODES.join(', ')}`);
  }
  const effectMeasure = raw.effectMeasure === undefined
    ? 'OR'
    : readNonEmptyString(raw.effectMeasure, 'model_payload.effectMeasure', errors);
  const nullValue = raw.nullValue === undefined
    ? 1
    : readFiniteNumber(raw.nullValue, 'model_payload.nullValue', errors);
  const logScale = raw.logScale === undefined ? false : raw.logScale;
  if (typeof logScale !== 'boolean') {
    errors.push('model_payload.logScale: must be a boolean');
  }

  let rows;
  if (!Array.isArray(raw.rows) || raw.rows.length === 0) {
    errors.push('model_payload.rows: must be a non-empty array');
  } else {
    rows = [];
    for (let i = 0; i < raw.rows.length; i += 1) {
      const row = raw.rows[i];
      const rowPath = `model_payload.rows[${i}]`;
      if (!isPlainObject(row)) {
        errors.push(`${rowPath}: must be an object`);
        continue;
      }
      checkAllowedKeys(row, META_FOREST_ROW_ALLOWED_KEYS, rowPath, errors);
      const id = readOptionalNonEmptyString(row.id, `${rowPath}.id`, errors);
      const label = readNonEmptyString(row.label, `${rowPath}.label`, errors);
      const effect = readFiniteNumber(row.effect, `${rowPath}.effect`, errors);
      const ciLow = readFiniteNumber(row.ciLow, `${rowPath}.ciLow`, errors);
      const ciHigh = readFiniteNumber(row.ciHigh, `${rowPath}.ciHigh`, errors);
      if (ciLow !== undefined && ciHigh !== undefined && ciLow > ciHigh) {
        errors.push(`${rowPath}: MetaForest 研究行的 ciLow 不得大于 ciHigh`);
      }
      const weight = readFiniteNumber(row.weight, `${rowPath}.weight`, errors, { min: 0 });
      const events = readOptionalFiniteNumber(row.events, `${rowPath}.events`, errors, { min: 0 });
      const n = readOptionalFiniteNumber(row.n, `${rowPath}.n`, errors, { gt: 0 });
      const eventsControl = readOptionalFiniteNumber(row.eventsControl, `${rowPath}.eventsControl`, errors, { min: 0 });
      const nControl = readOptionalFiniteNumber(row.nControl, `${rowPath}.nControl`, errors, { gt: 0 });
      const mean = readOptionalFiniteNumber(row.mean, `${rowPath}.mean`, errors);
      const sd = readOptionalFiniteNumber(row.sd, `${rowPath}.sd`, errors, { min: 0 });
      const meanControl = readOptionalFiniteNumber(row.meanControl, `${rowPath}.meanControl`, errors);
      const sdControl = readOptionalFiniteNumber(row.sdControl, `${rowPath}.sdControl`, errors, { min: 0 });
      const subgroup = readOptionalNonEmptyString(row.subgroup, `${rowPath}.subgroup`, errors);
      const pValue = readOptionalFiniteNumber(row.pValue, `${rowPath}.pValue`, errors, { min: 0, max: 1 });
      if (label !== undefined && effect !== undefined && ciLow !== undefined && ciHigh !== undefined && weight !== undefined) {
        rows.push({
          ...(id !== undefined ? { id } : {}),
          label,
          effect,
          ciLow,
          ciHigh,
          weight,
          ...(events !== undefined ? { events } : {}),
          ...(n !== undefined ? { n } : {}),
          ...(eventsControl !== undefined ? { eventsControl } : {}),
          ...(nControl !== undefined ? { nControl } : {}),
          ...(mean !== undefined ? { mean } : {}),
          ...(sd !== undefined ? { sd } : {}),
          ...(meanControl !== undefined ? { meanControl } : {}),
          ...(sdControl !== undefined ? { sdControl } : {}),
          ...(subgroup !== undefined ? { subgroup } : {}),
          ...(pValue !== undefined ? { pValue } : {}),
        });
      }
    }
  }

  let subgroups;
  if (raw.subgroups !== undefined) {
    if (!Array.isArray(raw.subgroups)) {
      errors.push('model_payload.subgroups: must be an array');
    } else {
      subgroups = [];
      for (let i = 0; i < raw.subgroups.length; i += 1) {
        const sub = validateMetaForestPooled(raw.subgroups[i], `model_payload.subgroups[${i}]`, errors, true);
        if (sub) subgroups.push(sub);
      }
    }
  }

  const pooled = validateMetaForestPooled(raw.pooled, 'model_payload.pooled', errors, false);

  if (!rows || !pooled || effectMeasure === undefined || nullValue === undefined || typeof logScale !== 'boolean') {
    return undefined;
  }

  return {
    kind: 'meta_forest',
    mode,
    effectMeasure,
    nullValue,
    logScale,
    rows,
    ...(subgroups !== undefined ? { subgroups } : {}),
    pooled,
  };
}

function validateNomogramPayload(raw, errors) {
  if (!isPlainObject(raw)) {
    errors.push('model_payload: must be a NomogramPayload object');
    return undefined;
  }
  checkAllowedKeys(raw, NOMOGRAM_PAYLOAD_ALLOWED_KEYS, 'model_payload', errors);

  const kind = raw.kind === undefined ? 'nomogram' : raw.kind;
  if (kind !== 'nomogram') {
    errors.push('model_payload.kind: must be "nomogram"');
  }
  const modelType = typeof raw.modelType === 'string' && NOMOGRAM_MODEL_TYPE_SET.has(raw.modelType)
    ? raw.modelType
    : undefined;
  if (!modelType) {
    errors.push('model_payload.modelType: must be "logistic" or "cox"');
  }
  const outcomeLabel = raw.outcomeLabel === undefined
    ? '事件概率'
    : readNonEmptyString(raw.outcomeLabel, 'model_payload.outcomeLabel', errors);
  const intercept = raw.intercept === undefined
    ? 0
    : readFiniteNumber(raw.intercept, 'model_payload.intercept', errors);
  const maxAxisPoints = raw.maxAxisPoints === undefined
    ? 100
    : readFiniteNumber(raw.maxAxisPoints, 'model_payload.maxAxisPoints', errors, { gt: 0 });

  let baselineSurvivals;
  if (raw.baselineSurvivals !== undefined) {
    if (!Array.isArray(raw.baselineSurvivals)) {
      errors.push('model_payload.baselineSurvivals: must be an array');
    } else {
      baselineSurvivals = [];
      for (let i = 0; i < raw.baselineSurvivals.length; i += 1) {
        const h = raw.baselineSurvivals[i];
        const hPath = `model_payload.baselineSurvivals[${i}]`;
        if (!isPlainObject(h)) {
          errors.push(`${hPath}: must be an object`);
          continue;
        }
        checkAllowedKeys(h, NOMOGRAM_HORIZON_ALLOWED_KEYS, hPath, errors);
        const label = readNonEmptyString(h.label, `${hPath}.label`, errors);
        const time = readFiniteNumber(h.time, `${hPath}.time`, errors, { gt: 0 });
        const baselineSurvival = readFiniteNumber(h.baselineSurvival, `${hPath}.baselineSurvival`, errors, { gt: 0, lt: 1 });
        if (label !== undefined && time !== undefined && baselineSurvival !== undefined) {
          baselineSurvivals.push({ label, time, baselineSurvival });
        }
      }
    }
  }
  if (modelType === 'cox' && (!baselineSurvivals || baselineSurvivals.length === 0)) {
    errors.push('model_payload.baselineSurvivals: Cox 列线图必须至少提供一个时间点的 baselineSurvivals');
  }

  let predictors;
  if (!Array.isArray(raw.predictors) || raw.predictors.length === 0) {
    errors.push('model_payload.predictors: must be a non-empty array');
  } else {
    predictors = [];
    for (let i = 0; i < raw.predictors.length; i += 1) {
      const pred = raw.predictors[i];
      const pPath = `model_payload.predictors[${i}]`;
      if (!isPlainObject(pred)) {
        errors.push(`${pPath}: must be an object`);
        continue;
      }
      if (pred.kind === 'continuous') {
        checkAllowedKeys(pred, NOMOGRAM_CONTINUOUS_ALLOWED_KEYS, pPath, errors);
        const name = readNonEmptyString(pred.name, `${pPath}.name`, errors);
        const label = readNonEmptyString(pred.label, `${pPath}.label`, errors);
        const min = readFiniteNumber(pred.min, `${pPath}.min`, errors);
        const max = readFiniteNumber(pred.max, `${pPath}.max`, errors);
        if (min !== undefined && max !== undefined && max <= min) {
          errors.push(`${pPath}.max: Nomogram 连续变量必须满足 max > min`);
        }
        const step = readOptionalFiniteNumber(pred.step, `${pPath}.step`, errors, { gt: 0 });
        const defaultValue = readOptionalFiniteNumber(pred.defaultValue, `${pPath}.defaultValue`, errors);
        let unit;
        if (pred.unit !== undefined) {
          if (typeof pred.unit !== 'string' || STRICT_CONTROL_CHAR_RE.test(pred.unit)) {
            errors.push(`${pPath}.unit: must be a safe string`);
          } else {
            unit = pred.unit;
          }
        }
        const coefficient = readFiniteNumber(pred.coefficient, `${pPath}.coefficient`, errors);
        const reference = pred.reference === undefined
          ? 0
          : readFiniteNumber(pred.reference, `${pPath}.reference`, errors);
        if (name !== undefined && label !== undefined && min !== undefined && max !== undefined && coefficient !== undefined && reference !== undefined) {
          predictors.push({
            name,
            label,
            kind: 'continuous',
            min,
            max,
            ...(step !== undefined ? { step } : {}),
            ...(defaultValue !== undefined ? { defaultValue } : {}),
            ...(unit !== undefined ? { unit } : {}),
            coefficient,
            reference,
          });
        }
      } else if (pred.kind === 'categorical') {
        checkAllowedKeys(pred, NOMOGRAM_CATEGORICAL_ALLOWED_KEYS, pPath, errors);
        const name = readNonEmptyString(pred.name, `${pPath}.name`, errors);
        const label = readNonEmptyString(pred.label, `${pPath}.label`, errors);
        const defaultValue = readOptionalNonEmptyString(pred.defaultValue, `${pPath}.defaultValue`, errors);
        let levels;
        if (!Array.isArray(pred.levels) || pred.levels.length < 2) {
          errors.push(`${pPath}.levels: must contain at least 2 levels`);
        } else {
          levels = [];
          for (let li = 0; li < pred.levels.length; li += 1) {
            const lvl = pred.levels[li];
            const lPath = `${pPath}.levels[${li}]`;
            if (!isPlainObject(lvl)) {
              errors.push(`${lPath}: must be an object`);
              continue;
            }
            checkAllowedKeys(lvl, NOMOGRAM_LEVEL_ALLOWED_KEYS, lPath, errors);
            const value = readNonEmptyString(lvl.value, `${lPath}.value`, errors);
            const lvlLabel = readNonEmptyString(lvl.label, `${lPath}.label`, errors);
            const coefficient = readFiniteNumber(lvl.coefficient, `${lPath}.coefficient`, errors);
            if (value !== undefined && lvlLabel !== undefined && coefficient !== undefined) {
              levels.push({ value, label: lvlLabel, coefficient });
            }
          }
        }
        if (name !== undefined && label !== undefined && levels && levels.length >= 2) {
          predictors.push({
            name,
            label,
            kind: 'categorical',
            levels,
            ...(defaultValue !== undefined ? { defaultValue } : {}),
          });
        }
      } else {
        errors.push(`${pPath}.kind: must be "continuous" or "categorical"`);
      }
    }
  }

  if (!modelType || outcomeLabel === undefined || intercept === undefined || maxAxisPoints === undefined || !predictors) {
    return undefined;
  }

  return {
    kind: 'nomogram',
    modelType,
    outcomeLabel,
    intercept,
    ...(baselineSurvivals !== undefined ? { baselineSurvivals } : {}),
    predictors,
    maxAxisPoints,
  };
}

function validateFlintSpec(rawSpec, options, errors) {
  if (!isPlainObject(rawSpec)) {
    errors.push('flint_spec: must be an object');
    return undefined;
  }
  if (!isPlainObject(rawSpec.data)) {
    errors.push('flint_spec.data: must be an object with values or url');
    return undefined;
  }

  const hasValues = rawSpec.data.values !== undefined;
  const hasUrl = rawSpec.data.url !== undefined;
  if (!hasValues && !hasUrl) {
    errors.push('flint_spec.data: must provide inline data.values array or local data.url');
    return undefined;
  }

  if (hasUrl) {
    if (typeof rawSpec.data.url !== 'string' || !rawSpec.data.url.trim()) {
      errors.push('flint_spec.data.url: must be a non-empty string');
    } else if (/^https?:\/\//i.test(rawSpec.data.url.trim())) {
      errors.push('flint_spec.data.url: 不允许指向外部 http(s) 地址，请提供内联 data.values');
    }
    if (options.requireInlineFlintData === true && !hasValues) {
      errors.push('flint_spec.data.values: must be an inline array of row objects');
    }
  }

  if (hasValues) {
    if (!Array.isArray(rawSpec.data.values)) {
      errors.push('flint_spec.data.values: must be an array');
    } else if (rawSpec.data.values.length > MAX_INLINE_DATA_ROWS) {
      errors.push(`flint_spec.data.values: 数据行数 ${rawSpec.data.values.length} 超过上限 ${MAX_INLINE_DATA_ROWS}`);
    } else {
      for (let i = 0; i < rawSpec.data.values.length; i += 1) {
        if (!isPlainObject(rawSpec.data.values[i])) {
          errors.push(`flint_spec.data.values[${i}]: must be a plain row object`);
          break;
        }
      }
    }
  }

  if (!isPlainObject(rawSpec.chart_spec)) {
    errors.push('flint_spec.chart_spec: must be an object');
    return undefined;
  }
  const rawChartSpec = rawSpec.chart_spec;
  const chartType = readNonEmptyString(rawChartSpec.chartType, 'flint_spec.chart_spec.chartType', errors);

  for (const textField of ['title', 'subtitle', 'label']) {
    if (rawChartSpec[textField] !== undefined && typeof rawChartSpec[textField] !== 'string') {
      errors.push(`flint_spec.chart_spec.${textField}: must be a string`);
    }
  }

  if (rawChartSpec.source !== undefined) {
    if (typeof rawChartSpec.source === 'string') {
      // checked by tree guard
    } else if (isPlainObject(rawChartSpec.source)) {
      if (typeof rawChartSpec.source.text !== 'string') {
        errors.push('flint_spec.chart_spec.source.text: must be a string');
      }
      if (rawChartSpec.source.href !== undefined && typeof rawChartSpec.source.href !== 'string') {
        errors.push('flint_spec.chart_spec.source.href: must be a string');
      }
    } else {
      errors.push('flint_spec.chart_spec.source: must be a string or { text, href? } object');
    }
  }

  let encodings;
  if (rawChartSpec.encodings === undefined) {
    encodings = {};
  } else if (!isPlainObject(rawChartSpec.encodings)) {
    errors.push('flint_spec.chart_spec.encodings: must be a plain object');
  } else {
    encodings = rawChartSpec.encodings;
  }

  for (const dimField of ['baseSize', 'canvasSize']) {
    if (rawChartSpec[dimField] !== undefined) {
      const dim = rawChartSpec[dimField];
      if (!isPlainObject(dim)) {
        errors.push(`flint_spec.chart_spec.${dimField}: must be an object`);
      } else {
        const w = readFiniteNumber(dim.width, `flint_spec.chart_spec.${dimField}.width`, errors, { gt: 0, max: MAX_CANVAS_DIM });
        const h = readFiniteNumber(dim.height, `flint_spec.chart_spec.${dimField}.height`, errors, { gt: 0, max: MAX_CANVAS_DIM });
        if (w === undefined || h === undefined) {
          // error recorded
        }
      }
    }
  }

  if (rawChartSpec.chartProperties !== undefined && !isPlainObject(rawChartSpec.chartProperties)) {
    errors.push('flint_spec.chart_spec.chartProperties: must be an object');
  }
  if (rawSpec.semantic_types !== undefined && !isPlainObject(rawSpec.semantic_types)) {
    errors.push('flint_spec.semantic_types: must be an object');
  }
  if (
    rawSpec.theme_spec !== undefined
    && typeof rawSpec.theme_spec !== 'string'
    && !isPlainObject(rawSpec.theme_spec)
  ) {
    errors.push('flint_spec.theme_spec: must be a string or object');
  }
  if (rawSpec.interaction_spec !== undefined && !isPlainObject(rawSpec.interaction_spec)) {
    errors.push('flint_spec.interaction_spec: must be an object');
  }
  if (rawSpec.updates !== undefined) {
    if (!Array.isArray(rawSpec.updates) || rawSpec.updates.some((u) => !isPlainObject(u))) {
      errors.push('flint_spec.updates: must be an array of objects');
    }
  }
  if (rawSpec.options !== undefined && !isPlainObject(rawSpec.options)) {
    errors.push('flint_spec.options: must be an object');
  }
  if (rawSpec.field_display_names !== undefined) {
    if (!isPlainObject(rawSpec.field_display_names)) {
      errors.push('flint_spec.field_display_names: must be a string record');
    } else {
      for (const [k, v] of Object.entries(rawSpec.field_display_names)) {
        if (typeof v !== 'string') {
          errors.push(`flint_spec.field_display_names.${k}: must be a string`);
        }
      }
    }
  }

  if (!chartType || !encodings) return undefined;

  return {
    ...rawSpec,
    chart_spec: {
      ...rawChartSpec,
      chartType,
      encodings,
    },
  };
}

function extractPartialDiagnostics(input) {
  if (!isPlainObject(input)) return {};
  const rawTitle = typeof input.title === 'string' && input.title.trim()
    ? input.title.trim()
    : (isPlainObject(input.flint_spec) && isPlainObject(input.flint_spec.chart_spec) && typeof input.flint_spec.chart_spec.title === 'string' && input.flint_spec.chart_spec.title.trim())
      ? input.flint_spec.chart_spec.title.trim()
      : undefined;

  const provErrors = [];
  const dataMode = typeof input.data_mode === 'string' && DATA_MODE_SET.has(input.data_mode)
    ? input.data_mode
    : undefined;
  let provenance;
  if (isPlainObject(input.provenance)) {
    const provCheck = hasUnsafeChartTree(input.provenance);
    if (!provCheck.unsafe) {
      const candidate = validateProvenance(input.provenance, dataMode, { requirePackages: false }, provErrors);
      if (candidate && provErrors.length === 0) {
        provenance = candidate;
      }
    }
  }

  return {
    ...(provenance ? { provenance } : {}),
    ...(rawTitle ? { rawTitle } : {}),
  };
}

/**
 * Deterministically normalize extended ADR-0020 chart type aliases (`heatmap`,
 * `binned_scatter`, `longitudinal_trajectory`, etc.) and semantic channel aliases
 * (`count` -> `size`, `density` -> `color`, `subject`/`series` -> `detail`)
 * into canonical Vega-Lite Flint templates without mutating the input.
 */
export function normalizeFlintSpecAliases(spec) {
  if (!isPlainObject(spec)) return spec;
  const rawChartSpec = spec.chart_spec;
  if (!isPlainObject(rawChartSpec)) {
    return spec;
  }
  const rawType = typeof rawChartSpec.chartType === 'string' ? rawChartSpec.chartType.trim() : '';
  if (!rawType) return spec;

  const lower = rawType.toLowerCase();
  const mappedType = FLINT_CHART_TYPE_ALIASES[lower];
  if (!mappedType) return spec;

  const rawEncodings = isPlainObject(rawChartSpec.encodings)
    ? { ...rawChartSpec.encodings }
    : {};

  if (lower === 'binned_scatter') {
    if (rawEncodings.count !== undefined && rawEncodings.size === undefined) {
      rawEncodings.size = rawEncodings.count;
      delete rawEncodings.count;
    }
    if (rawEncodings.density !== undefined && rawEncodings.color === undefined) {
      rawEncodings.color = rawEncodings.density;
      delete rawEncodings.density;
    }
  } else if (lower === 'longitudinal_trajectory') {
    if (rawEncodings.subject !== undefined && rawEncodings.detail === undefined) {
      rawEncodings.detail = rawEncodings.subject;
      delete rawEncodings.subject;
    }
    if (rawEncodings.series !== undefined && rawEncodings.detail === undefined) {
      rawEncodings.detail = rawEncodings.series;
      delete rawEncodings.series;
    }
    if (rawEncodings.time !== undefined && rawEncodings.x === undefined) {
      rawEncodings.x = rawEncodings.time;
      delete rawEncodings.time;
    }
  } else if (lower === 'heatmap') {
    if (rawEncodings.value !== undefined && rawEncodings.color === undefined) {
      rawEncodings.color = rawEncodings.value;
      delete rawEncodings.value;
    }
  }

  return {
    ...spec,
    chart_spec: {
      ...rawChartSpec,
      chartType: mappedType,
      encodings: rawEncodings,
    },
  };
}

export function isAnalysisChartCandidate(value) {
  return isPlainObject(value) && value.schema_version === ANALYSIS_CHART_SCHEMA_VERSION;
}

/**
 * Extract `analysis-chart/1` candidates from a parsed JSON tool result payload,
 * supporting direct envelopes as well as `{ chart }`, `{ analysis_chart }`, and
 * `{ analysis_charts: [...] }` wrappers returned by statistical/chart tools.
 */
export function extractAnalysisChartCandidates(parsed, { allowWrapped = true } = {}) {
  const out = [];
  if (isAnalysisChartCandidate(parsed)) {
    out.push(parsed);
    return out;
  }
  if (!allowWrapped || !isPlainObject(parsed)) {
    return out;
  }
  if (isAnalysisChartCandidate(parsed.chart)) {
    out.push(parsed.chart);
  }
  if (isAnalysisChartCandidate(parsed.analysis_chart)) {
    out.push(parsed.analysis_chart);
  }
  if (Array.isArray(parsed.analysis_charts)) {
    for (const item of parsed.analysis_charts) {
      if (isAnalysisChartCandidate(item)) {
        out.push(item);
      }
    }
  }
  return out;
}

/**
 * Pure, zero-dependency, fail-closed validator & normalizer for `analysis-chart/1`
 * supporting all 4 renderers (`flint`, `meta_forest`, `nomogram`, `publication_asset`).
 * Never throws.
 */
export function validateAnalysisChartPayload(input, options = {}) {
  const partial = extractPartialDiagnostics(input);
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['root: analysis-chart/1 payload must be a plain object'], ...partial };
  }

  const treeCheck = hasUnsafeChartTree(input);
  if (treeCheck.unsafe) {
    return { ok: false, errors: [treeCheck.reason], ...partial };
  }

  const errors = [];
  checkAllowedKeys(input, TOP_LEVEL_ALLOWED_KEYS, '', errors);

  if (input.schema_version !== ANALYSIS_CHART_SCHEMA_VERSION) {
    errors.push(`schema_version: must equal "${ANALYSIS_CHART_SCHEMA_VERSION}"`);
  }

  const id = readOptionalNonEmptyString(input.id, 'id', errors);
  const title = readOptionalNonEmptyString(input.title, 'title', errors);
  const subtitle = readOptionalNonEmptyString(input.subtitle, 'subtitle', errors);

  const renderer = typeof input.renderer === 'string' && RENDERER_SET.has(input.renderer)
    ? input.renderer
    : undefined;
  if (!renderer) {
    errors.push(`renderer: must be one of ${ANALYSIS_CHART_RENDERERS.join(', ')}`);
  }

  let dataMode;
  if (input.data_mode !== undefined) {
    if (typeof input.data_mode !== 'string' || !DATA_MODE_SET.has(input.data_mode)) {
      errors.push(`data_mode: must be one of ${ANALYSIS_CHART_DATA_MODES.join(', ')}`);
    } else {
      dataMode = input.data_mode;
    }
  }

  let provenance;
  if (input.provenance === undefined) {
    if (options.requireProvenance !== false) {
      errors.push('provenance: must be an object');
    }
  } else {
    provenance = validateProvenance(input.provenance, dataMode, options, errors);
  }

  let flintSpec;
  if (input.flint_spec !== undefined) {
    flintSpec = validateFlintSpec(input.flint_spec, options, errors);
  }
  if (renderer === 'flint' && !flintSpec) {
    if (input.flint_spec === undefined) {
      errors.push("flint_spec: renderer 为 'flint' 时必须提供 flint_spec");
    }
  }

  let modelPayload;
  if (renderer === 'meta_forest') {
    if (input.model_payload === undefined) {
      errors.push("model_payload: renderer 为 'meta_forest' 时必须提供合法的 MetaForestPayload");
    } else {
      modelPayload = validateMetaForestPayload(input.model_payload, errors);
    }
  } else if (renderer === 'nomogram') {
    if (input.model_payload === undefined) {
      errors.push("model_payload: renderer 为 'nomogram' 时必须提供合法的 NomogramPayload");
    } else {
      modelPayload = validateNomogramPayload(input.model_payload, errors);
    }
  } else if (input.model_payload !== undefined) {
    if (isPlainObject(input.model_payload) && input.model_payload.kind === 'meta_forest') {
      modelPayload = validateMetaForestPayload(input.model_payload, errors);
    } else if (isPlainObject(input.model_payload) && input.model_payload.kind === 'nomogram') {
      modelPayload = validateNomogramPayload(input.model_payload, errors);
    } else {
      errors.push('model_payload: must be a valid MetaForestPayload or NomogramPayload');
    }
  }

  let publicationAsset;
  if (input.publication_asset !== undefined) {
    publicationAsset = validatePublicationAsset(input.publication_asset, options, errors);
  }
  if (renderer === 'publication_asset' && !publicationAsset) {
    if (input.publication_asset === undefined) {
      errors.push("publication_asset: renderer 为 'publication_asset' 时必须提供 publication_asset");
    }
  }

  const journalProfile = readOptionalNonEmptyString(input.journal_profile, 'journal_profile', errors);
  const referenceExcerptRef = input.reference_excerpt_ref === undefined
    ? undefined
    : readSafeAssetPath(input.reference_excerpt_ref, 'reference_excerpt_ref', errors, {
        requireRelative: options.requireRelativeAssetPaths === true,
      });
  const sourceDataSha256 = readOptionalNonEmptyString(input.source_data_sha256, 'source_data_sha256', errors);

  if (
    dataMode !== 'mock_placeholder'
    && sourceDataSha256 !== undefined
    && provenance?.data_sha256 !== undefined
    && provenance.data_sha256.toLowerCase() !== sourceDataSha256.toLowerCase()
  ) {
    errors.push(
      `source_data_sha256: data_sha256 mismatch — provenance.data_sha256 (${provenance.data_sha256}) does not match source_data_sha256 (${sourceDataSha256})`,
    );
  }

  let artifacts;
  if (input.artifacts !== undefined) {
    if (!Array.isArray(input.artifacts)) {
      errors.push('artifacts: must be an array');
    } else {
      artifacts = [];
      for (let i = 0; i < input.artifacts.length; i += 1) {
        const art = input.artifacts[i];
        const artPath = `artifacts[${i}]`;
        if (!isPlainObject(art)) {
          errors.push(`${artPath}: must be an object`);
          continue;
        }
        checkAllowedKeys(art, ARTIFACT_ALLOWED_KEYS, artPath, errors);
        const kind = readNonEmptyString(art.kind, `${artPath}.kind`, errors);
        const workspacePath = readSafeAssetPath(art.workspace_path, `${artPath}.workspace_path`, errors, {
          requireRelative: true,
        });
        if (kind !== undefined && workspacePath !== undefined) {
          artifacts.push({ kind, workspace_path: workspacePath });
        }
      }
    }
  }

  let mapAttribution;
  if (input.map_attribution !== undefined) {
    if (!isPlainObject(input.map_attribution)) {
      errors.push('map_attribution: must be an object');
    } else {
      checkAllowedKeys(input.map_attribution, MAP_ATTRIBUTION_ALLOWED_KEYS, 'map_attribution', errors);
      const mapApprovalNo = readNonEmptyString(input.map_attribution.mapApprovalNo, 'map_attribution.mapApprovalNo', errors);
      const source = readNonEmptyString(input.map_attribution.source, 'map_attribution.source', errors);
      let version;
      if (input.map_attribution.version !== undefined) {
        if (typeof input.map_attribution.version !== 'string' || STRICT_CONTROL_CHAR_RE.test(input.map_attribution.version)) {
          errors.push('map_attribution.version: must be a safe string');
        } else {
          version = input.map_attribution.version;
        }
      }
      if (mapApprovalNo !== undefined && source !== undefined) {
        mapAttribution = {
          mapApprovalNo,
          source,
          ...(version !== undefined ? { version } : {}),
        };
      }
    }
  }

  if (errors.length > 0 || !renderer) {
    return {
      ok: false,
      errors,
      ...partial,
    };
  }

  const value = {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    ...(id !== undefined ? { id } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(subtitle !== undefined ? { subtitle } : {}),
    renderer,
    ...(flintSpec !== undefined ? { flint_spec: flintSpec } : {}),
    ...(modelPayload !== undefined ? { model_payload: modelPayload } : {}),
    ...(provenance !== undefined ? { provenance } : {}),
    ...(publicationAsset !== undefined ? { publication_asset: publicationAsset } : {}),
    ...(journalProfile !== undefined ? { journal_profile: journalProfile } : {}),
    ...(referenceExcerptRef !== undefined ? { reference_excerpt_ref: referenceExcerptRef } : {}),
    ...(dataMode !== undefined ? { data_mode: dataMode } : {}),
    ...(sourceDataSha256 !== undefined ? { source_data_sha256: sourceDataSha256 } : {}),
    ...(artifacts !== undefined ? { artifacts } : {}),
    ...(mapAttribution !== undefined ? { map_attribution: mapAttribution } : {}),
  };

  return {
    ok: true,
    value,
  };
}
