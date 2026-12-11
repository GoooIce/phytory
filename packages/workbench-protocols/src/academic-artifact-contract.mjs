/**
 * Single-source pure-ESM protocol contract and fail-closed validators for
 * `literature-review/1` and `paper-review/1` structured academic artifacts (ADR 0038).
 *
 * Shared across host `workbench/dsh/academic-tools.mjs` and browser
 * `workbench/src/lib/academic/contracts.ts`. Zero external dependencies,
 * domain-neutral, and strictly isolated from frozen scientific evidence ledgers.
 */

export const LITERATURE_AUDIT_SCHEMA_VERSION = 'literature-review/1';
export const PAPER_REVIEW_SCHEMA_VERSION = 'paper-review/1';
export const LITERATURE_EVIDENCE_BOUNDARY = 'external_not_evidence';

export const CITATION_AUDIT_STATUSES = Object.freeze([
  'verified_fulltext',
  'abstract_only',
  'retracted',
  'unverified',
]);

export const LITERATURE_ARTIFACT_KINDS = Object.freeze([
  'markdown',
  'bibtex',
  'json',
]);

export const REVIEW_DIMENSIONS = Object.freeze([
  'evidence_boundary',
  'methods_stats',
  'narrative_structure',
  'prose_humanizer',
]);

export const REVIEW_SCOPES = Object.freeze([
  'four_dimension',
  'evidence_boundary',
  'methods_stats',
  'narrative_structure',
  'prose_humanizer',
]);

export const REVIEW_SEVERITIES = Object.freeze([
  'major',
  'minor',
  'polish',
]);

export const REVIEW_DECISION_STATES = Object.freeze([
  'pending',
  'accept',
  'partial',
  'reject',
]);

export const PAPER_REVIEW_ARTIFACT_KINDS = Object.freeze(['review_memo']);

export const MAX_ACADEMIC_WORKSPACE_PATH_LENGTH = 1024;

const CITATION_AUDIT_STATUS_SET = new Set(CITATION_AUDIT_STATUSES);
const LITERATURE_ARTIFACT_KIND_SET = new Set(LITERATURE_ARTIFACT_KINDS);
const REVIEW_DIMENSION_SET = new Set(REVIEW_DIMENSIONS);
const REVIEW_SCOPE_SET = new Set(REVIEW_SCOPES);
const REVIEW_SEVERITY_SET = new Set(REVIEW_SEVERITIES);
const PAPER_REVIEW_ARTIFACT_KIND_SET = new Set(PAPER_REVIEW_ARTIFACT_KINDS);

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

const LITERATURE_ROOT_KEYS = new Set([
  'schema_version',
  'topic',
  'query_summary',
  'sources_queried',
  'sources_unavailable',
  'prisma',
  'items',
  'artifacts',
  'provenance',
]);

const LITERATURE_UNAVAILABLE_KEYS = new Set(['source', 'reason']);
const LITERATURE_PRISMA_KEYS = new Set(['identified', 'deduplicated', 'screened', 'included']);
const LITERATURE_ITEM_KEYS = new Set([
  'id',
  'title',
  'authors',
  'year',
  'venue',
  'doi',
  'url',
  'source',
  'status',
  'retraction_note',
  'abstract_snippet',
  'local_pdf_path',
]);
const LITERATURE_ARTIFACT_KEYS = new Set(['kind', 'workspace_path']);
const LITERATURE_PROVENANCE_KEYS = new Set(['evidence_boundary', 'fetched_at', 'script_ref']);

const PAPER_REVIEW_ROOT_KEYS = new Set([
  'schema_version',
  'draft_path',
  'audit_source_path',
  'review_scope',
  'read_only',
  'summary',
  'items',
  'artifacts',
]);
const PAPER_REVIEW_SUMMARY_KEYS = new Set(['major', 'minor', 'polish']);
const PAPER_REVIEW_ITEM_KEYS = new Set([
  'id',
  'dimension',
  'severity',
  'location',
  'issue',
  'claim_boundary_flag',
  'suggestion',
]);
const PAPER_REVIEW_ARTIFACT_KEYS = new Set(['kind', 'workspace_path']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasUnsafePrototypeKeys(root, { maxDepth = 12, maxNodes = 50_000 } = {}) {
  const stack = [{ value: root, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) return true;
    if (typeof value === 'function' || typeof value === 'symbol') return true;
    if (value && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          stack.push({ value: value[i], depth: depth + 1 });
        }
      } else {
        if (!isPlainObject(value)) return true;
        for (const key of Object.getOwnPropertyNames(value)) {
          if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
          stack.push({ value: value[key], depth: depth + 1 });
        }
      }
    }
  }
  return false;
}

function checkAllowedKeys(obj, allowed, prefix, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${prefix ? `${prefix}.` : ''}${key}: unsupported field`);
    }
  }
}

function readNonEmptyString(value, path, errors) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${path}: must be a non-empty string`);
    return undefined;
  }
  if (value.includes('\0')) {
    errors.push(`${path}: must not contain null bytes`);
    return undefined;
  }
  return value.trim();
}

function readOptionalString(value, path, errors) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    errors.push(`${path}: must be a string`);
    return undefined;
  }
  if (value.includes('\0')) {
    errors.push(`${path}: must not contain null bytes`);
    return undefined;
  }
  return value;
}

function readNonNegativeInt(value, path, errors) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    errors.push(`${path}: must be a non-negative integer`);
    return undefined;
  }
  return value;
}

function readStringArray(value, path, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${path}: must be an array of strings`);
    return undefined;
  }
  const out = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = readNonEmptyString(value[i], `${path}[${i}]`, errors);
    if (item !== undefined) out.push(item);
  }
  return out;
}

/**
 * Pure check that a string is a safe POSIX workspace-relative path (no traversal,
 * no leading `/`, no backslashes, no Windows drive prefix, no control characters).
 */
export function isSafeRelativeWorkspacePath(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ACADEMIC_WORKSPACE_PATH_LENGTH) return false;
  if (trimmed.includes('\0') || trimmed.includes('\\') || /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('/')) {
    return false;
  }
  if (CONTROL_CHAR_RE.test(trimmed)) return false;
  const segments = trimmed.split('/');
  return !segments.some((seg) => seg === '' || seg === '.' || seg === '..');
}

export function validateSafeRelativeWorkspacePath(raw, fieldName = 'workspace_path') {
  if (!isSafeRelativeWorkspacePath(raw)) {
    return {
      ok: false,
      error: `${fieldName}: 必须为安全的工作区相对路径，禁止包含 ..、反斜杠或绝对路径前缀`,
    };
  }
  return { ok: true, path: raw.trim() };
}

/**
 * Fail-closed validator & normalizer for `literature-review/1`.
 * Never throws; never parses free Markdown prose.
 */
export function validateLiteratureAuditPayload(input) {
  const rawTopic = isPlainObject(input) && typeof input.topic === 'string' && input.topic.trim()
    ? input.topic.trim()
    : undefined;

  if (!isPlainObject(input) || hasUnsafePrototypeKeys(input)) {
    return {
      ok: false,
      errors: ['root: literature-review/1 payload must be a safe plain object'],
      ...(rawTopic ? { rawTopic } : {}),
    };
  }

  const errors = [];
  checkAllowedKeys(input, LITERATURE_ROOT_KEYS, '', errors);

  if (input.schema_version !== LITERATURE_AUDIT_SCHEMA_VERSION) {
    errors.push(`schema_version: must be "${LITERATURE_AUDIT_SCHEMA_VERSION}"`);
  }

  const topic = readNonEmptyString(input.topic, 'topic', errors);
  const querySummary = readNonEmptyString(input.query_summary, 'query_summary', errors);
  const sourcesQueried = readStringArray(input.sources_queried, 'sources_queried', errors);

  let sourcesUnavailable;
  if (!Array.isArray(input.sources_unavailable)) {
    errors.push('sources_unavailable: must be an array');
  } else {
    sourcesUnavailable = [];
    for (let i = 0; i < input.sources_unavailable.length; i += 1) {
      const entry = input.sources_unavailable[i];
      const entryPath = `sources_unavailable[${i}]`;
      if (!isPlainObject(entry)) {
        errors.push(`${entryPath}: must be an object`);
        continue;
      }
      checkAllowedKeys(entry, LITERATURE_UNAVAILABLE_KEYS, entryPath, errors);
      const source = readNonEmptyString(entry.source, `${entryPath}.source`, errors);
      const reason = readNonEmptyString(entry.reason, `${entryPath}.reason`, errors);
      if (source !== undefined && reason !== undefined) {
        sourcesUnavailable.push({ source, reason });
      }
    }
  }

  let prisma;
  if (!isPlainObject(input.prisma)) {
    errors.push('prisma: must be an object');
  } else {
    checkAllowedKeys(input.prisma, LITERATURE_PRISMA_KEYS, 'prisma', errors);
    const identified = readNonNegativeInt(input.prisma.identified, 'prisma.identified', errors);
    const deduplicated = readNonNegativeInt(input.prisma.deduplicated, 'prisma.deduplicated', errors);
    const screened = readNonNegativeInt(input.prisma.screened, 'prisma.screened', errors);
    const included = readNonNegativeInt(input.prisma.included, 'prisma.included', errors);
    if (identified !== undefined && deduplicated !== undefined && screened !== undefined && included !== undefined) {
      prisma = { identified, deduplicated, screened, included };
    }
  }

  let items;
  if (!Array.isArray(input.items)) {
    errors.push('items: must be an array');
  } else {
    items = [];
    for (let i = 0; i < input.items.length; i += 1) {
      const item = input.items[i];
      const itemPath = `items[${i}]`;
      if (!isPlainObject(item)) {
        errors.push(`${itemPath}: must be an object`);
        continue;
      }
      checkAllowedKeys(item, LITERATURE_ITEM_KEYS, itemPath, errors);
      const id = readNonEmptyString(item.id, `${itemPath}.id`, errors);
      const title = readNonEmptyString(item.title, `${itemPath}.title`, errors);
      const authors = readStringArray(item.authors, `${itemPath}.authors`, errors);

      let year;
      let yearValid = true;
      if (item.year === null) {
        year = null;
      } else if (typeof item.year === 'number' && Number.isInteger(item.year)) {
        year = item.year;
      } else {
        yearValid = false;
        errors.push(`${itemPath}.year: must be an integer or null`);
      }

      const source = readNonEmptyString(item.source, `${itemPath}.source`, errors);
      const status = typeof item.status === 'string' && CITATION_AUDIT_STATUS_SET.has(item.status)
        ? item.status
        : undefined;
      if (!status) {
        errors.push(`${itemPath}.status: must be one of ${CITATION_AUDIT_STATUSES.join(', ')}`);
      }

      const venue = readOptionalString(item.venue, `${itemPath}.venue`, errors);
      const doi = readOptionalString(item.doi, `${itemPath}.doi`, errors);
      const url = readOptionalString(item.url, `${itemPath}.url`, errors);
      const retractionNote = readOptionalString(item.retraction_note, `${itemPath}.retraction_note`, errors);
      const abstractSnippet = readOptionalString(item.abstract_snippet, `${itemPath}.abstract_snippet`, errors);

      let localPdfPath;
      if (item.local_pdf_path !== undefined) {
        const pathCheck = validateSafeRelativeWorkspacePath(item.local_pdf_path, `${itemPath}.local_pdf_path`);
        if (!pathCheck.ok) {
          errors.push(pathCheck.error);
        } else {
          localPdfPath = pathCheck.path;
        }
      }

      if (id !== undefined && title !== undefined && authors !== undefined && yearValid && source !== undefined && status !== undefined) {
        items.push({
          id,
          title,
          authors,
          year,
          ...(venue !== undefined ? { venue } : {}),
          ...(doi !== undefined ? { doi } : {}),
          ...(url !== undefined ? { url } : {}),
          source,
          status,
          ...(retractionNote !== undefined ? { retraction_note: retractionNote } : {}),
          ...(abstractSnippet !== undefined ? { abstract_snippet: abstractSnippet } : {}),
          ...(localPdfPath !== undefined ? { local_pdf_path: localPdfPath } : {}),
        });
      }
    }
  }

  let artifacts;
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
      checkAllowedKeys(art, LITERATURE_ARTIFACT_KEYS, artPath, errors);
      const kind = typeof art.kind === 'string' && LITERATURE_ARTIFACT_KIND_SET.has(art.kind)
        ? art.kind
        : undefined;
      if (!kind) {
        errors.push(`${artPath}.kind: must be one of ${LITERATURE_ARTIFACT_KINDS.join(', ')}`);
      }
      const pathCheck = validateSafeRelativeWorkspacePath(art.workspace_path, `${artPath}.workspace_path`);
      if (!pathCheck.ok) {
        errors.push(pathCheck.error);
      }
      if (kind !== undefined && pathCheck.ok) {
        artifacts.push({ kind, workspace_path: pathCheck.path });
      }
    }
  }

  let provenance;
  if (!isPlainObject(input.provenance)) {
    errors.push('provenance: must be an object');
  } else {
    checkAllowedKeys(input.provenance, LITERATURE_PROVENANCE_KEYS, 'provenance', errors);
    if (input.provenance.evidence_boundary !== LITERATURE_EVIDENCE_BOUNDARY) {
      errors.push(`provenance.evidence_boundary: must strictly equal "${LITERATURE_EVIDENCE_BOUNDARY}"`);
    }
    const fetchedAt = readNonEmptyString(input.provenance.fetched_at, 'provenance.fetched_at', errors);
    const scriptRef = readNonEmptyString(input.provenance.script_ref, 'provenance.script_ref', errors);
    if (input.provenance.evidence_boundary === LITERATURE_EVIDENCE_BOUNDARY && fetchedAt !== undefined && scriptRef !== undefined) {
      provenance = {
        evidence_boundary: LITERATURE_EVIDENCE_BOUNDARY,
        fetched_at: fetchedAt,
        script_ref: scriptRef,
      };
    }
  }

  if (errors.length > 0 || !topic || !querySummary || !sourcesQueried || !sourcesUnavailable || !prisma || !items || !artifacts || !provenance) {
    return {
      ok: false,
      errors,
      ...(rawTopic ? { rawTopic } : {}),
    };
  }

  return {
    ok: true,
    value: {
      schema_version: LITERATURE_AUDIT_SCHEMA_VERSION,
      topic,
      query_summary: querySummary,
      sources_queried: sourcesQueried,
      sources_unavailable: sourcesUnavailable,
      prisma,
      items,
      artifacts,
      provenance,
    },
  };
}

/**
 * Fail-closed validator & normalizer for read-only `paper-review/1`.
 * Enforces `read_only: true`, safe workspace-relative paths, strict enum bounds,
 * and exact `summary` vs `items` severity tally parity. Never throws.
 */
export function validatePaperReviewPayload(input) {
  const rawDraftPath = isPlainObject(input) && typeof input.draft_path === 'string' && input.draft_path.trim()
    ? input.draft_path.trim()
    : undefined;

  if (!isPlainObject(input) || hasUnsafePrototypeKeys(input)) {
    return {
      ok: false,
      errors: ['root: paper-review/1 payload must be a safe plain object'],
      ...(rawDraftPath ? { rawDraftPath } : {}),
    };
  }

  const errors = [];
  checkAllowedKeys(input, PAPER_REVIEW_ROOT_KEYS, '', errors);

  if (input.schema_version !== PAPER_REVIEW_SCHEMA_VERSION) {
    errors.push(`schema_version: must be "${PAPER_REVIEW_SCHEMA_VERSION}"`);
  }

  if (input.read_only !== true) {
    errors.push('read_only: must strictly equal true');
  }

  const draftPathCheck = validateSafeRelativeWorkspacePath(input.draft_path, 'draft_path');
  if (!draftPathCheck.ok) {
    errors.push(draftPathCheck.error);
  }

  let auditSourcePath;
  if (input.audit_source_path !== undefined) {
    const auditCheck = validateSafeRelativeWorkspacePath(input.audit_source_path, 'audit_source_path');
    if (!auditCheck.ok) {
      errors.push(auditCheck.error);
    } else {
      auditSourcePath = auditCheck.path;
    }
  }

  const reviewScope = typeof input.review_scope === 'string' && REVIEW_SCOPE_SET.has(input.review_scope)
    ? input.review_scope
    : undefined;
  if (!reviewScope) {
    errors.push(`review_scope: must be one of ${REVIEW_SCOPES.join(', ')}`);
  }

  const counts = { major: 0, minor: 0, polish: 0 };
  let items;
  if (!Array.isArray(input.items)) {
    errors.push('items: must be an array');
  } else {
    items = [];
    for (let i = 0; i < input.items.length; i += 1) {
      const item = input.items[i];
      const itemPath = `items[${i}]`;
      if (!isPlainObject(item)) {
        errors.push(`${itemPath}: must be an object`);
        continue;
      }
      checkAllowedKeys(item, PAPER_REVIEW_ITEM_KEYS, itemPath, errors);
      const id = readNonEmptyString(item.id, `${itemPath}.id`, errors);
      const dimension = typeof item.dimension === 'string' && REVIEW_DIMENSION_SET.has(item.dimension)
        ? item.dimension
        : undefined;
      if (!dimension) {
        errors.push(`${itemPath}.dimension: must be one of ${REVIEW_DIMENSIONS.join(', ')}`);
      }
      const severity = typeof item.severity === 'string' && REVIEW_SEVERITY_SET.has(item.severity)
        ? item.severity
        : undefined;
      if (!severity) {
        errors.push(`${itemPath}.severity: must be one of ${REVIEW_SEVERITIES.join(', ')}`);
      }
      const location = readNonEmptyString(item.location, `${itemPath}.location`, errors);
      const issue = readNonEmptyString(item.issue, `${itemPath}.issue`, errors);
      const claimBoundaryValid = typeof item.claim_boundary_flag === 'boolean';
      if (!claimBoundaryValid) {
        errors.push(`${itemPath}.claim_boundary_flag: must be a boolean`);
      }
      const suggestion = readNonEmptyString(item.suggestion, `${itemPath}.suggestion`, errors);
      if (severity !== undefined) {
        counts[severity] += 1;
      }
      if (id !== undefined && dimension !== undefined && severity !== undefined && location !== undefined && issue !== undefined && claimBoundaryValid && suggestion !== undefined) {
        items.push({
          id,
          dimension,
          severity,
          location,
          issue,
          claim_boundary_flag: item.claim_boundary_flag,
          suggestion,
        });
      }
    }
  }

  let summary;
  if (!isPlainObject(input.summary)) {
    errors.push('summary: must be an object');
  } else {
    checkAllowedKeys(input.summary, PAPER_REVIEW_SUMMARY_KEYS, 'summary', errors);
    const major = readNonNegativeInt(input.summary.major, 'summary.major', errors);
    const minor = readNonNegativeInt(input.summary.minor, 'summary.minor', errors);
    const polish = readNonNegativeInt(input.summary.polish, 'summary.polish', errors);
    if (major !== undefined && minor !== undefined && polish !== undefined) {
      summary = { major, minor, polish };
      if (
        Array.isArray(input.items)
        && (major !== counts.major || minor !== counts.minor || polish !== counts.polish)
      ) {
        errors.push(
          `summary: 计数 (${major}/${minor}/${polish}) 与 items 严重度统计 (${counts.major}/${counts.minor}/${counts.polish}) 不一致`,
        );
      }
    }
  }

  let artifacts;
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
      checkAllowedKeys(art, PAPER_REVIEW_ARTIFACT_KEYS, artPath, errors);
      const kind = typeof art.kind === 'string' && PAPER_REVIEW_ARTIFACT_KIND_SET.has(art.kind)
        ? art.kind
        : undefined;
      if (!kind) {
        errors.push(`${artPath}.kind: must be "review_memo"`);
      }
      const pathCheck = validateSafeRelativeWorkspacePath(art.workspace_path, `${artPath}.workspace_path`);
      if (!pathCheck.ok) {
        errors.push(pathCheck.error);
      }
      if (kind !== undefined && pathCheck.ok) {
        artifacts.push({ kind, workspace_path: pathCheck.path });
      }
    }
  }

  if (errors.length > 0 || !draftPathCheck.ok || !reviewScope || !summary || !items || !artifacts) {
    return {
      ok: false,
      errors,
      ...(rawDraftPath ? { rawDraftPath } : {}),
    };
  }

  return {
    ok: true,
    value: {
      schema_version: PAPER_REVIEW_SCHEMA_VERSION,
      draft_path: draftPathCheck.path,
      ...(auditSourcePath !== undefined ? { audit_source_path: auditSourcePath } : {}),
      review_scope: reviewScope,
      read_only: true,
      summary,
      items,
      artifacts,
    },
  };
}
