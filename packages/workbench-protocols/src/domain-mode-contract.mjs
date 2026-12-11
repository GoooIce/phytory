/**
 * Domain-neutral contract schemas, strict validators, and zero-process capability
 * aggregators for Domain Mode (`manifest.domainMode`), verified lightweight indexes
 * (`skillsIndex` / `quickTasksIndex`), and dual-tier dataset gating (ADR-0017/0018/0019).
 */
import { parseMarkdownFrontmatter } from './frontmatter.mjs';
import {
  BASE_PHYTORY_SLASH_COMMANDS,
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
} from './phytory-skills-catalog.mjs';

export const DOMAIN_MODE_SCHEMA_VERSION = 1;
export const DOMAIN_MODE_PRESET_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DOMAIN_SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DOMAIN_QUICK_TASK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const DOMAIN_SUBDOMAIN_GROUP_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const DOMAIN_MODE_BASE_PRESETS = Object.freeze(['standard', 'ptc']);
export const DOMAIN_MODE_SKILL_MOUNTING = Object.freeze(['dynamic', 'static']);
export const DOMAIN_QUICK_TASK_INPUT_MODES = Object.freeze(['topic', 'data']);

export const DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS = 2000;
export const DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS = 240;
export const DOMAIN_SKILL_MAX_DESCRIPTION_CHARS = 4000;
export const DOMAIN_QUICK_TASK_MAX_GROUP_LABEL_CHARS = 80;
export const DOMAIN_QUICK_TASK_MAX_TITLE_CHARS = 120;
export const DOMAIN_QUICK_TASK_MAX_DESCRIPTION_CHARS = 300;
export const DOMAIN_QUICK_TASK_MAX_DISPLAY_PROMPT_CHARS = 4000;
export const DOMAIN_QUICK_TASK_MAX_WHEN_CHARS = 300;
export const DOMAIN_MCP_TOOL_MAX_SUMMARY_CHARS = 240;
export const DOMAIN_INDEX_MAX_BYTES = 16 * 1024 * 1024;

export const DOMAIN_MCP_SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const DOMAIN_MCP_TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS = 64;
export const DOMAIN_MCP_TRANSPORTS = Object.freeze(['stdio', 'streamable-http']);
export const DOMAIN_MCP_STDIO_RUNTIMES = Object.freeze(['node', 'python']);
export const DOMAIN_MCP_ENDPOINT_SCOPES = Object.freeze([
  'local_stdio',
  'loopback_http',
  'remote_https',
]);
export const DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD = 15;
export const DOMAIN_OPTIONAL_CREDENTIAL_ENV_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
export const DOMAIN_MCP_PROVENANCE_TAG = 'external/not_evidence';

/**
 * Under bundled CPython `-I -B`, Python strips CWD and script dir from `sys.path`
 * while keeping external `PYTHONPATH` disabled. Inject `versionDir` and the
 * entry script's directory explicitly so Python sidecars and MCP servers behave
 * identically across dev and packaged builds without honoring hostile `PYTHONPATH`.
 */
export const DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP = [
  'import os, runpy, sys',
  'pack_dir = sys.argv[1]',
  'entry_path = sys.argv[2]',
  'entry_dir = os.path.dirname(entry_path)',
  'if entry_dir and entry_dir not in sys.path: sys.path.insert(0, entry_dir)',
  'if pack_dir and pack_dir not in sys.path: sys.path.insert(0, pack_dir)',
  'sys.argv = [entry_path, *sys.argv[3:]]',
  "runpy.run_path(entry_path, run_name='__main__')",
].join('\n');

const MCP_TRANSPORT_SET = new Set(DOMAIN_MCP_TRANSPORTS);
const MCP_STDIO_RUNTIME_SET = new Set(DOMAIN_MCP_STDIO_RUNTIMES);
const MCP_LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', '::1']);
const MCP_SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const MCP_FORBIDDEN_HEADER_NAMES = new Set(['host', 'content-length']);
const FORBIDDEN_CREDENTIAL_ENV_EXACT = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'PWD',
  'OLDPWD',
  'LANG',
  'TZ',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
]);
const FORBIDDEN_CREDENTIAL_ENV_PREFIXES = Object.freeze([
  'NODE_',
  'PYTHON',
  'DSH_',
  'PHYTORY_',
  'ELECTRON_',
  'LD_',
  'DYLD_',
  'LC_',
]);

const BASE_PRESETS_SET = new Set(DOMAIN_MODE_BASE_PRESETS);
const SKILL_MOUNTING_SET = new Set(DOMAIN_MODE_SKILL_MOUNTING);
const QUICK_TASK_INPUT_MODE_SET = new Set(DOMAIN_QUICK_TASK_INPUT_MODES);
const INVOCATION_POLICY_SET = new Set(['user-only', 'composable']);
const BASE_RESERVED_SKILL_SET = new Set(BASE_PHYTORY_SLASH_COMMANDS);
const EXCLUDED_MISC_SKILL_SET = new Set(EXCLUDED_UPSTREAM_MISC_SKILLS);
const RETIRED_SKILL_SET = new Set(RETIRED_SKILL_NAMES);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeStringArray(raw, label, { maxItemChars = 240, maxItems = 64 } = {}) {
  if (raw === undefined || raw === null) return { ok: true, values: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, error: `${label} must be an array of strings` };
  }
  if (raw.length > maxItems) {
    return { ok: false, error: `${label} exceeds max item count (${maxItems})` };
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.includes('\0')) {
      return { ok: false, error: `${label} entries must be non-empty plain strings` };
    }
    const clean = item.trim();
    if (clean.length > maxItemChars) {
      return { ok: false, error: `${label} entry exceeds max length (${maxItemChars})` };
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return { ok: true, values: out };
}

/**
 * Check whether a skill name is reserved by MIT Base (29 canonical skills,
 * `ask-*`, retired aliases, or excluded upstream misc skills).
 */
export function getReservedSkillNameReason(rawName) {
  const name = typeof rawName === 'string' ? rawName.trim().toLowerCase() : '';
  if (!name) return 'Skill name is empty';
  if (BASE_RESERVED_SKILL_SET.has(name)) {
    return `Skill "${name}" collides with a reserved base Phytory skill`;
  }
  if (name.startsWith('ask-')) {
    return `Skill "${name}" uses reserved "ask-*" router namespace`;
  }
  if (RETIRED_SKILL_SET.has(name)) {
    return `Skill "${name}" collides with a retired Phytory skill name`;
  }
  if (EXCLUDED_MISC_SKILL_SET.has(name)) {
    return `Skill "${name}" collides with an excluded reserved skill name`;
  }
  return null;
}

/**
 * Normalize and validate a `manifest.domainMode` object.
 */
export function validateDomainModeConfig(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'manifest.domainMode must be a single object' };
  }
  if (
    typeof raw.presetId !== 'string' ||
    raw.presetId.length > 64 ||
    !DOMAIN_MODE_PRESET_ID_RE.test(raw.presetId)
  ) {
    return {
      ok: false,
      error: `Invalid domainMode.presetId "${String(raw.presetId)}": must be kebab-case matching ${DOMAIN_MODE_PRESET_ID_RE.source}`,
    };
  }
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.trim().length > 120) {
    return { ok: false, error: 'domainMode.name must be a non-empty string (<= 120 chars)' };
  }
  if (typeof raw.description !== 'string' || !raw.description.trim() || raw.description.trim().length > 500) {
    return { ok: false, error: 'domainMode.description must be a non-empty string (<= 500 chars)' };
  }
  let order;
  if (raw.order !== undefined && raw.order !== null) {
    if (typeof raw.order !== 'number' || !Number.isFinite(raw.order)) {
      return { ok: false, error: 'domainMode.order must be a finite number' };
    }
    order = raw.order;
  }
  const basePreset = raw.basePreset === undefined || raw.basePreset === null ? 'standard' : raw.basePreset;
  if (typeof basePreset !== 'string' || !BASE_PRESETS_SET.has(basePreset)) {
    return {
      ok: false,
      error: `Invalid domainMode.basePreset "${String(raw.basePreset)}": must be "standard" or "ptc"`,
    };
  }
  const skillMounting = raw.skillMounting === undefined || raw.skillMounting === null ? 'dynamic' : raw.skillMounting;
  if (typeof skillMounting !== 'string' || !SKILL_MOUNTING_SET.has(skillMounting)) {
    return {
      ok: false,
      error: `Invalid domainMode.skillMounting "${String(raw.skillMounting)}": must be "dynamic" or "static"`,
    };
  }
  let environmentNote;
  if (raw.environmentNote !== undefined && raw.environmentNote !== null) {
    if (typeof raw.environmentNote !== 'string' || raw.environmentNote.includes('\0')) {
      return { ok: false, error: 'domainMode.environmentNote must be a plain UTF-8 string' };
    }
    if (raw.environmentNote.length > DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS) {
      return {
        ok: false,
        error: `domainMode.environmentNote exceeds max length of ${DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS} characters`,
      };
    }
    if (raw.environmentNote.trim().length > 0) {
      environmentNote = raw.environmentNote;
    }
  }

  return {
    ok: true,
    domainMode: {
      presetId: raw.presetId,
      name: raw.name.trim(),
      description: raw.description.trim(),
      ...(order !== undefined ? { order } : {}),
      basePreset,
      skillMounting,
      ...(environmentNote !== undefined ? { environmentNote } : {}),
    },
  };
}

function normalizeSkillRelPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0') || rawPath.includes('\\')) {
    return null;
  }
  return rawPath.trim().replace(/^\.\//, '');
}

function parseOptionalFrontmatterBoolean(frontmatter, key, label) {
  if (!Object.hasOwn(frontmatter, key) || frontmatter[key] === undefined || frontmatter[key] === null) {
    return { ok: true, value: undefined };
  }
  const val = frontmatter[key];
  if (typeof val === 'boolean') return { ok: true, value: val };
  return { ok: false, error: `${label} frontmatter field "${key}" must be a boolean` };
}

/**
 * Validate a single domain pack skill metadata record (used for both `skillsIndex`
 * and inline `manifest.skills[]`).
 */
export function validateDomainPackSkillEntry(raw, { declaredDatasetSlots = null } = {}) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Each domain pack skill entry must be a JSON object' };
  }
  if (typeof raw.name !== 'string' || raw.name.length > 64 || !DOMAIN_SKILL_NAME_RE.test(raw.name)) {
    return {
      ok: false,
      error: `Invalid skill name "${String(raw.name)}": must match ${DOMAIN_SKILL_NAME_RE.source}`,
    };
  }
  const name = raw.name;
  const label = `skills[${name}]`;

  if (raw.role !== 'research-action') {
    return {
      ok: false,
      error: `${label}.role must be "research-action" (got ${JSON.stringify(raw.role)})`,
    };
  }

  const expectedPath = `skills/${name}/SKILL.md`;
  const cleanPath = normalizeSkillRelPath(raw.path);
  if (!cleanPath || cleanPath !== expectedPath) {
    return {
      ok: false,
      error: `${label}.path must be "${expectedPath}" (got ${JSON.stringify(raw.path)})`,
    };
  }

  if (
    typeof raw.description !== 'string' ||
    !raw.description.trim() ||
    raw.description.includes('\0') ||
    raw.description.trim().length > DOMAIN_SKILL_MAX_DESCRIPTION_CHARS
  ) {
    return {
      ok: false,
      error: `${label}.description must be a non-empty plain string (<= ${DOMAIN_SKILL_MAX_DESCRIPTION_CHARS} chars)`,
    };
  }
  const description = raw.description.trim();

  const rawDisableCamel = Object.hasOwn(raw, 'disableModelInvocation') ? raw.disableModelInvocation : undefined;
  const rawDisableKebab = Object.hasOwn(raw, 'disable-model-invocation') ? raw['disable-model-invocation'] : undefined;
  if (rawDisableCamel !== undefined && typeof rawDisableCamel !== 'boolean') {
    return { ok: false, error: `${label}.disableModelInvocation must be a boolean` };
  }
  if (rawDisableKebab !== undefined && typeof rawDisableKebab !== 'boolean') {
    return { ok: false, error: `${label}["disable-model-invocation"] must be a boolean` };
  }
  if (rawDisableCamel !== undefined && rawDisableKebab !== undefined && rawDisableCamel !== rawDisableKebab) {
    return { ok: false, error: `${label} has conflicting disableModelInvocation and disable-model-invocation values` };
  }
  const declaredDisableModel = rawDisableCamel ?? rawDisableKebab;

  let declaredPolicy;
  if (raw.invocationPolicy !== undefined && raw.invocationPolicy !== null) {
    if (typeof raw.invocationPolicy !== 'string' || !INVOCATION_POLICY_SET.has(raw.invocationPolicy)) {
      return {
        ok: false,
        error: `${label}.invocationPolicy must be "user-only" or "composable"`,
      };
    }
    declaredPolicy = raw.invocationPolicy;
  }

  if (declaredDisableModel !== undefined && declaredPolicy !== undefined) {
    const expectedFromDisable = declaredDisableModel ? 'user-only' : 'composable';
    if (declaredPolicy !== expectedFromDisable) {
      return {
        ok: false,
        error: `${label}.invocationPolicy ("${declaredPolicy}") conflicts with disable-model-invocation (${declaredDisableModel})`,
      };
    }
  }

  const disableModelInvocation = declaredDisableModel ?? (declaredPolicy === 'user-only');
  const invocationPolicy = declaredPolicy ?? (disableModelInvocation ? 'user-only' : 'composable');

  let group;
  if (raw.group !== undefined && raw.group !== null) {
    if (typeof raw.group !== 'string' || !DOMAIN_SUBDOMAIN_GROUP_RE.test(raw.group.trim())) {
      return {
        ok: false,
        error: `${label}.group must match ${DOMAIN_SUBDOMAIN_GROUP_RE.source}`,
      };
    }
    group = raw.group.trim();
  }

  let groupLabel;
  if (raw.groupLabel !== undefined && raw.groupLabel !== null) {
    if (typeof raw.groupLabel !== 'string' || !raw.groupLabel.trim() || raw.groupLabel.includes('\0') || raw.groupLabel.trim().length > 80) {
      return { ok: false, error: `${label}.groupLabel must be a non-empty plain string (<= 80 chars)` };
    }
    groupLabel = raw.groupLabel.trim();
  }

  let routeSummary;
  if (raw.routeSummary !== undefined && raw.routeSummary !== null) {
    if (typeof raw.routeSummary !== 'string' || !raw.routeSummary.trim() || raw.routeSummary.includes('\0')) {
      return { ok: false, error: `${label}.routeSummary must be a non-empty plain string` };
    }
    if (raw.routeSummary.trim().length > DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS) {
      return {
        ok: false,
        error: `${label}.routeSummary exceeds max length of ${DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS} characters`,
      };
    }
    routeSummary = raw.routeSummary.trim();
  }

  let titleZh;
  if (raw.titleZh !== undefined && raw.titleZh !== null) {
    if (typeof raw.titleZh !== 'string' || !raw.titleZh.trim() || raw.titleZh.includes('\0') || raw.titleZh.trim().length > 120) {
      return { ok: false, error: `${label}.titleZh must be a non-empty plain string (<= 120 chars)` };
    }
    titleZh = raw.titleZh.trim();
  }

  const slotsRes = normalizeStringArray(raw.requiredDatasetSlots, `${label}.requiredDatasetSlots`, {
    maxItemChars: 64,
    maxItems: 16,
  });
  if (!slotsRes.ok) return slotsRes;

  if (declaredDatasetSlots !== null) {
    const slotSet = new Set(declaredDatasetSlots);
    for (const slotId of slotsRes.values) {
      if (!slotSet.has(slotId)) {
        return {
          ok: false,
          error: `${label}.requiredDatasetSlots references undeclared dataset slot "${slotId}"`,
        };
      }
    }
  }

  const signalsRes = normalizeStringArray(raw.requiresWorkspaceSignals, `${label}.requiresWorkspaceSignals`, {
    maxItemChars: 64,
    maxItems: 16,
  });
  if (!signalsRes.ok) return signalsRes;

  const keywordsRes = normalizeStringArray(raw.keywords, `${label}.keywords`, {
    maxItemChars: 64,
    maxItems: 32,
  });
  if (!keywordsRes.ok) return keywordsRes;

  let order;
  if (raw.order !== undefined && raw.order !== null) {
    if (typeof raw.order !== 'number' || !Number.isFinite(raw.order)) {
      return { ok: false, error: `${label}.order must be a finite number` };
    }
    order = raw.order;
  }

  let insertAfter;
  if (raw.insertAfter !== undefined && raw.insertAfter !== null) {
    if (typeof raw.insertAfter !== 'string' || !raw.insertAfter.trim() || raw.insertAfter.length > 64) {
      return { ok: false, error: `${label}.insertAfter must be a non-empty string (<= 64 chars)` };
    }
    insertAfter = raw.insertAfter.trim();
  }

  return {
    ok: true,
    skill: {
      name,
      path: expectedPath,
      role: 'research-action',
      description,
      invocationPolicy,
      disableModelInvocation,
      ...(group !== undefined ? { group } : {}),
      ...(groupLabel !== undefined ? { groupLabel } : {}),
      ...(routeSummary !== undefined ? { routeSummary } : {}),
      ...(titleZh !== undefined ? { titleZh } : {}),
      ...(slotsRes.values.length > 0 ? { requiredDatasetSlots: slotsRes.values } : {}),
      ...(signalsRes.values.length > 0 ? { requiresWorkspaceSignals: signalsRes.values } : {}),
      ...(keywordsRes.values.length > 0 ? { keywords: keywordsRes.values } : {}),
      ...(order !== undefined ? { order } : {}),
      ...(insertAfter !== undefined ? { insertAfter } : {}),
    },
  };
}

/**
 * Validate a lightweight skills index payload (either `{ schemaVersion: 1, skills: [...] }`
 * or a bare array `[...]` for inline `manifest.skills[]`).
 */
export function validateDomainPackSkillsIndex(rawIndex, { declaredDatasetSlots = null } = {}) {
  let rawList;
  let schemaVersion = DOMAIN_MODE_SCHEMA_VERSION;
  if (Array.isArray(rawIndex)) {
    rawList = rawIndex;
  } else if (isPlainObject(rawIndex)) {
    if (rawIndex.schemaVersion !== undefined && rawIndex.schemaVersion !== DOMAIN_MODE_SCHEMA_VERSION) {
      return {
        ok: false,
        error: `Unsupported skillsIndex schemaVersion: ${String(rawIndex.schemaVersion)} (expected ${DOMAIN_MODE_SCHEMA_VERSION})`,
      };
    }
    if (!Array.isArray(rawIndex.skills)) {
      return { ok: false, error: 'skillsIndex JSON object must contain a "skills" array' };
    }
    rawList = rawIndex.skills;
  } else {
    return { ok: false, error: 'skillsIndex must be a JSON object { schemaVersion, skills } or array' };
  }

  const seenNames = new Set();
  const skills = [];
  for (const item of rawList) {
    const check = validateDomainPackSkillEntry(item, { declaredDatasetSlots });
    if (!check.ok) return check;
    if (seenNames.has(check.skill.name)) {
      return { ok: false, error: `Duplicate skill name in pack: "${check.skill.name}"` };
    }
    seenNames.add(check.skill.name);
    skills.push(check.skill);
  }

  return { ok: true, schemaVersion, skills };
}

/**
 * Validate a parsed `SKILL.md` YAML frontmatter object (shared single source of
 * truth for both host `validateSkillFrontmatterConsistency` and Domain Pack SDK
 * skill frontmatter validation).
 */
export function validateSkillFrontmatterObject(frontmatter, label = 'SKILL.md') {
  if (!isPlainObject(frontmatter)) {
    return {
      ok: false,
      errorCode: 'invalid_frontmatter',
      error: `${label} frontmatter must be a YAML mapping`,
    };
  }

  for (const [legacyKey, canonicalKey] of [
    ['disableModelInvocation', 'disable-model-invocation'],
    ['modelInvocable', 'disable-model-invocation'],
    ['userInvocable', 'user-invocable'],
  ]) {
    if (Object.hasOwn(frontmatter, legacyKey)) {
      return {
        ok: false,
        errorCode: 'invalid_frontmatter',
        error: `${label} frontmatter field "${legacyKey}" is unsupported; use "${canonicalKey}"`,
      };
    }
  }

  if (typeof frontmatter.name !== 'string') {
    return {
      ok: false,
      errorCode: 'invalid_skill_name',
      error: `${label} frontmatter name must be a non-empty kebab-case string`,
    };
  }
  const name = frontmatter.name.trim();
  if (!name || name.length > 64 || !DOMAIN_SKILL_NAME_RE.test(name)) {
    return {
      ok: false,
      errorCode: 'invalid_skill_name',
      error: `${label} invalid frontmatter skill name "${name}" (must be kebab-case <= 64 chars matching ${DOMAIN_SKILL_NAME_RE.source})`,
    };
  }

  if (
    typeof frontmatter.description !== 'string' ||
    !frontmatter.description.trim() ||
    frontmatter.description.includes('\0') ||
    frontmatter.description.trim().length > DOMAIN_SKILL_MAX_DESCRIPTION_CHARS
  ) {
    return {
      ok: false,
      errorCode: 'invalid_frontmatter',
      error: `${label} frontmatter must declare a non-empty description (<= ${DOMAIN_SKILL_MAX_DESCRIPTION_CHARS} chars)`,
    };
  }
  const description = frontmatter.description.trim();

  const fmDisableCheck = parseOptionalFrontmatterBoolean(frontmatter, 'disable-model-invocation', label);
  if (!fmDisableCheck.ok) {
    return { ok: false, errorCode: 'invalid_frontmatter', error: fmDisableCheck.error };
  }
  const disableModelInvocation = fmDisableCheck.value === true;

  const fmUserInvocableCheck = parseOptionalFrontmatterBoolean(frontmatter, 'user-invocable', label);
  if (!fmUserInvocableCheck.ok) {
    return { ok: false, errorCode: 'invalid_frontmatter', error: fmUserInvocableCheck.error };
  }
  if (fmUserInvocableCheck.value === false) {
    return {
      ok: false,
      errorCode: 'invalid_frontmatter',
      error: `${label} frontmatter "user-invocable" cannot be false for domain pack skills`,
    };
  }

  const invocationPolicy = disableModelInvocation ? 'user-only' : 'composable';
  if (
    Object.hasOwn(frontmatter, 'invocationPolicy') &&
    frontmatter.invocationPolicy !== undefined &&
    frontmatter.invocationPolicy !== null
  ) {
    if (typeof frontmatter.invocationPolicy !== 'string' || !INVOCATION_POLICY_SET.has(frontmatter.invocationPolicy)) {
      return {
        ok: false,
        errorCode: 'invalid_frontmatter',
        error: `${label} frontmatter invocationPolicy must be "user-only" or "composable"`,
      };
    }
    if (frontmatter.invocationPolicy !== invocationPolicy) {
      return {
        ok: false,
        errorCode: 'invalid_frontmatter',
        error: `${label} frontmatter invocationPolicy ("${frontmatter.invocationPolicy}") conflicts with disable-model-invocation (${disableModelInvocation})`,
      };
    }
  }

  return {
    ok: true,
    name,
    description,
    disableModelInvocation,
    invocationPolicy,
  };
}

/**
 * Enforce exact consistency between a declared skill entry and the actual
 * `skills/<name>/SKILL.md` YAML frontmatter (`name`, `description`,
 * `disable-model-invocation`, `invocationPolicy`).
 */
export function validateSkillFrontmatterConsistency(declaredSkill, rawSkillMarkdown) {
  const entryCheck = validateDomainPackSkillEntry(declaredSkill);
  if (!entryCheck.ok) return entryCheck;
  const skill = entryCheck.skill;
  const label = `skills/${skill.name}/SKILL.md`;

  const parsed = parseMarkdownFrontmatter(rawSkillMarkdown);
  if (!parsed.ok) {
    return {
      ok: false,
      error: `${label} invalid YAML frontmatter (line ${parsed.error?.line ?? 1}): ${parsed.error?.message || 'parse error'}`,
    };
  }
  const fm = parsed.frontmatter || {};
  const fmCheck = validateSkillFrontmatterObject(fm, label);
  if (!fmCheck.ok) {
    return { ok: false, error: fmCheck.error };
  }

  if (fmCheck.name !== skill.name) {
    return {
      ok: false,
      error: `${label} frontmatter name (${JSON.stringify(fm.name)}) does not match declared skill name "${skill.name}"`,
    };
  }

  if (fmCheck.description !== skill.description.trim()) {
    return {
      ok: false,
      error: `${label} frontmatter description does not match declared metadata for "${skill.name}"`,
    };
  }

  if (
    skill.disableModelInvocation !== fmCheck.disableModelInvocation ||
    skill.invocationPolicy !== fmCheck.invocationPolicy
  ) {
    return {
      ok: false,
      error: `${label} frontmatter invocation policy (${fmCheck.invocationPolicy}, disable-model-invocation=${fmCheck.disableModelInvocation}) does not match declared metadata (${skill.invocationPolicy}, disableModelInvocation=${skill.disableModelInvocation})`,
    };
  }

  return {
    ok: true,
    skill: {
      ...skill,
      invocationPolicy: fmCheck.invocationPolicy,
      disableModelInvocation: fmCheck.disableModelInvocation,
    },
    body: parsed.body,
  };
}

/**
 * Validate a lightweight quick-tasks index payload (either `{ schemaVersion: 1, quickTasks: [...] }`
 * or a bare array `[...]` for inline `manifest.quickTasks[]`) and enforce zero dangling
 * `entrySkill`, `conditionalSkills[].skill`, and `dataRequirements` references.
 */
export function validateDomainPackQuickTasksIndex(
  rawIndex,
  { declaredSkillNames = [], declaredDatasetSlots = null } = {},
) {
  let rawList;
  let schemaVersion = DOMAIN_MODE_SCHEMA_VERSION;
  if (Array.isArray(rawIndex)) {
    rawList = rawIndex;
  } else if (isPlainObject(rawIndex)) {
    if (rawIndex.schemaVersion !== undefined && rawIndex.schemaVersion !== DOMAIN_MODE_SCHEMA_VERSION) {
      return {
        ok: false,
        error: `Unsupported quickTasksIndex schemaVersion: ${String(rawIndex.schemaVersion)} (expected ${DOMAIN_MODE_SCHEMA_VERSION})`,
      };
    }
    if (!Array.isArray(rawIndex.quickTasks)) {
      return { ok: false, error: 'quickTasksIndex JSON object must contain a "quickTasks" array' };
    }
    rawList = rawIndex.quickTasks;
  } else {
    return { ok: false, error: 'quickTasksIndex must be a JSON object { schemaVersion, quickTasks } or array' };
  }

  const skillSet = new Set(Array.isArray(declaredSkillNames) ? declaredSkillNames : []);
  const datasetSlotSet = declaredDatasetSlots !== null ? new Set(declaredDatasetSlots) : null;
  const seenIds = new Set();
  const quickTasks = [];

  for (const raw of rawList) {
    if (!isPlainObject(raw)) {
      return { ok: false, error: 'Each quickTask entry must be a JSON object' };
    }
    if (typeof raw.id !== 'string' || !DOMAIN_QUICK_TASK_ID_RE.test(raw.id.trim())) {
      return {
        ok: false,
        error: `Invalid quickTask id "${String(raw.id)}": must match ${DOMAIN_QUICK_TASK_ID_RE.source}`,
      };
    }
    const id = raw.id.trim();
    const label = `quickTasks[${id}]`;
    if (seenIds.has(id)) {
      return { ok: false, error: `Duplicate quickTask id "${id}"` };
    }
    seenIds.add(id);

    if (typeof raw.group !== 'string' || !DOMAIN_SUBDOMAIN_GROUP_RE.test(raw.group.trim())) {
      return { ok: false, error: `${label}.group must match ${DOMAIN_SUBDOMAIN_GROUP_RE.source}` };
    }
    const group = raw.group.trim();

    if (
      typeof raw.groupLabel !== 'string' ||
      !raw.groupLabel.trim() ||
      raw.groupLabel.includes('\0') ||
      raw.groupLabel.trim().length > DOMAIN_QUICK_TASK_MAX_GROUP_LABEL_CHARS
    ) {
      return { ok: false, error: `${label}.groupLabel must be a non-empty plain string (<= ${DOMAIN_QUICK_TASK_MAX_GROUP_LABEL_CHARS} chars)` };
    }
    const groupLabel = raw.groupLabel.trim();

    if (
      typeof raw.title !== 'string' ||
      !raw.title.trim() ||
      raw.title.includes('\0') ||
      raw.title.trim().length > DOMAIN_QUICK_TASK_MAX_TITLE_CHARS
    ) {
      return { ok: false, error: `${label}.title must be a non-empty plain string (<= ${DOMAIN_QUICK_TASK_MAX_TITLE_CHARS} chars)` };
    }
    const title = raw.title.trim();

    if (
      typeof raw.displayPrompt !== 'string' ||
      !raw.displayPrompt.trim() ||
      raw.displayPrompt.includes('\0') ||
      raw.displayPrompt.trim().length > DOMAIN_QUICK_TASK_MAX_DISPLAY_PROMPT_CHARS
    ) {
      return {
        ok: false,
        error: `${label}.displayPrompt must be a non-empty plain string (<= ${DOMAIN_QUICK_TASK_MAX_DISPLAY_PROMPT_CHARS} chars)`,
      };
    }
    const displayPrompt = raw.displayPrompt.trim();

    if (typeof raw.inputMode !== 'string' || !QUICK_TASK_INPUT_MODE_SET.has(raw.inputMode)) {
      return { ok: false, error: `${label}.inputMode must be "topic" or "data"` };
    }
    const inputMode = raw.inputMode;

    let description;
    if (raw.description !== undefined && raw.description !== null) {
      if (
        typeof raw.description !== 'string' ||
        !raw.description.trim() ||
        raw.description.includes('\0') ||
        raw.description.trim().length > DOMAIN_QUICK_TASK_MAX_DESCRIPTION_CHARS
      ) {
        return { ok: false, error: `${label}.description must be a non-empty plain string (<= ${DOMAIN_QUICK_TASK_MAX_DESCRIPTION_CHARS} chars)` };
      }
      description = raw.description.trim();
    }

    let entrySkill;
    if (raw.entrySkill !== undefined && raw.entrySkill !== null) {
      if (typeof raw.entrySkill !== 'string' || !DOMAIN_SKILL_NAME_RE.test(raw.entrySkill.trim())) {
        return { ok: false, error: `${label}.entrySkill must be a valid kebab-case skill name` };
      }
      entrySkill = raw.entrySkill.trim();
      if (!skillSet.has(entrySkill)) {
        return {
          ok: false,
          error: `${label}.entrySkill references undeclared skill "${entrySkill}"`,
        };
      }
    }

    const conditionalSkills = [];
    if (raw.conditionalSkills !== undefined && raw.conditionalSkills !== null) {
      if (!Array.isArray(raw.conditionalSkills)) {
        return { ok: false, error: `${label}.conditionalSkills must be an array` };
      }
      const seenCond = new Set();
      for (const item of raw.conditionalSkills) {
        if (!isPlainObject(item)) {
          return { ok: false, error: `${label}.conditionalSkills items must be objects { skill, when }` };
        }
        if (typeof item.skill !== 'string' || !DOMAIN_SKILL_NAME_RE.test(item.skill.trim())) {
          return { ok: false, error: `${label}.conditionalSkills[].skill must be a valid kebab-case skill name` };
        }
        const skillName = item.skill.trim();
        if (!skillSet.has(skillName)) {
          return {
            ok: false,
            error: `${label}.conditionalSkills references undeclared skill "${skillName}"`,
          };
        }
        if (seenCond.has(skillName)) {
          return { ok: false, error: `${label}.conditionalSkills has duplicate skill "${skillName}"` };
        }
        if (entrySkill && skillName === entrySkill) {
          return { ok: false, error: `${label}.conditionalSkills must not repeat entrySkill "${skillName}"` };
        }
        seenCond.add(skillName);

        if (
          typeof item.when !== 'string' ||
          !item.when.trim() ||
          item.when.includes('\0') ||
          item.when.trim().length > DOMAIN_QUICK_TASK_MAX_WHEN_CHARS
        ) {
          return {
            ok: false,
            error: `${label}.conditionalSkills[${skillName}].when must be a non-empty plain string (<= ${DOMAIN_QUICK_TASK_MAX_WHEN_CHARS} chars)`,
          };
        }
        conditionalSkills.push({ skill: skillName, when: item.when.trim() });
      }
    }

    const dataReqsRes = normalizeStringArray(raw.dataRequirements, `${label}.dataRequirements`, {
      maxItemChars: 64,
      maxItems: 16,
    });
    if (!dataReqsRes.ok) return dataReqsRes;
    if (datasetSlotSet !== null) {
      for (const slotId of dataReqsRes.values) {
        if (!datasetSlotSet.has(slotId)) {
          return {
            ok: false,
            error: `${label}.dataRequirements references undeclared dataset slot "${slotId}"`,
          };
        }
      }
    }

    const deliverablesRes = normalizeStringArray(raw.deliverables, `${label}.deliverables`, {
      maxItemChars: 240,
      maxItems: 16,
    });
    if (!deliverablesRes.ok) return deliverablesRes;

    const stopCondsRes = normalizeStringArray(raw.stopConditions, `${label}.stopConditions`, {
      maxItemChars: 240,
      maxItems: 16,
    });
    if (!stopCondsRes.ok) return stopCondsRes;

    let redactionGate;
    if (raw.redactionGate !== undefined && raw.redactionGate !== null) {
      if (typeof raw.redactionGate !== 'boolean') {
        return { ok: false, error: `${label}.redactionGate must be a boolean` };
      }
      redactionGate = raw.redactionGate;
    }

    quickTasks.push({
      id,
      group,
      groupLabel,
      title,
      displayPrompt,
      inputMode,
      ...(description !== undefined ? { description } : {}),
      ...(entrySkill !== undefined ? { entrySkill } : {}),
      ...(conditionalSkills.length > 0 ? { conditionalSkills } : {}),
      ...(dataReqsRes.values.length > 0 ? { dataRequirements: dataReqsRes.values } : {}),
      ...(deliverablesRes.values.length > 0 ? { deliverables: deliverablesRes.values } : {}),
      ...(stopCondsRes.values.length > 0 ? { stopConditions: stopCondsRes.values } : {}),
      ...(redactionGate !== undefined ? { redactionGate } : {}),
    });
  }

  return { ok: true, schemaVersion, quickTasks };
}

/**
 * Format the model-facing public tool name for an MCP server tool (`mcp__<serverName>__<toolName>`).
 */
export function formatMcpPublicToolName(serverName, toolName) {
  return `mcp__${String(serverName).trim()}__${String(toolName).trim()}`;
}

/**
 * Determine whether an optional credential env var name would overwrite a
 * protected runtime, proxy, or host-owned environment variable.
 */
export function isForbiddenOptionalCredentialEnvVar(rawEnvVar) {
  if (typeof rawEnvVar !== 'string') return true;
  const upper = rawEnvVar.trim().toUpperCase();
  if (!upper) return true;
  if (FORBIDDEN_CREDENTIAL_ENV_EXACT.has(upper)) return true;
  return FORBIDDEN_CREDENTIAL_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/**
 * Derive a deterministic CredentialVault-safe reference key for a domain pack's
 * optional credential (`REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/`).
 */
export function buildDomainPackCredentialRef(packId, envVar) {
  const cleanPack = String(packId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const cleanEnv = String(envVar || '').trim().toUpperCase();
  return `DOMAIN_PACK_${cleanPack}__${cleanEnv}`;
}

/**
 * Validate and classify a `streamable-http` MCP server URL into `loopback_http`
 * (`http://127.0.0.1`, `http://[::1]`, or loopback `https://`) vs `remote_https`
 * (non-loopback `https://`). Rejects non-loopback `http://`, embedded credentials,
 * and non-HTTP(S) schemes.
 */
export function classifyMcpHttpUrl(rawUrl, label = 'mcpServer.url') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.includes('\0')) {
    return { ok: false, error: `${label} must be a non-empty URL string` };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: `${label} is not a valid URL: "${rawUrl.trim()}"` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `${label} must not embed username or password credentials` };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return {
      ok: false,
      error: `${label} protocol "${protocol}" is forbidden; use loopback http://127.0.0.1 / http://[::1] or remote https://`,
    };
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = MCP_LOOPBACK_HOSTS.has(host);
  if (protocol === 'http:' && !isLoopback) {
    return {
      ok: false,
      error: `${label} non-loopback http:// URL is forbidden; remote MCP servers must use https://`,
    };
  }
  const endpointScope = isLoopback ? 'loopback_http' : 'remote_https';
  return {
    ok: true,
    url: parsed.href,
    endpointScope,
    requiresRemoteAuthorization: endpointScope === 'remote_https',
  };
}

/**
 * Validate `optionalCredentials: [{ envVar, label, description?, required?: false }]`.
 */
export function validateDomainPackOptionalCredentials(rawCreds, label = 'optionalCredentials') {
  if (rawCreds === undefined || rawCreds === null) {
    return { ok: true, optionalCredentials: [] };
  }
  if (!Array.isArray(rawCreds)) {
    return { ok: false, error: `${label} must be an array` };
  }
  if (rawCreds.length > 32) {
    return { ok: false, error: `${label} exceeds max count (32)` };
  }
  const seen = new Set();
  const out = [];
  for (const raw of rawCreds) {
    if (!isPlainObject(raw)) {
      return { ok: false, error: `${label} entries must be objects { envVar, label, description?, required?: false }` };
    }
    if (typeof raw.envVar !== 'string' || !DOMAIN_OPTIONAL_CREDENTIAL_ENV_RE.test(raw.envVar.trim())) {
      return {
        ok: false,
        error: `${label}.envVar "${String(raw.envVar)}" must be uppercase ASCII matching ${DOMAIN_OPTIONAL_CREDENTIAL_ENV_RE.source}`,
      };
    }
    const envVar = raw.envVar.trim();
    if (isForbiddenOptionalCredentialEnvVar(envVar)) {
      return {
        ok: false,
        error: `${label}.envVar "${envVar}" is reserved/forbidden and cannot be overridden by a domain pack`,
      };
    }
    if (seen.has(envVar)) {
      return { ok: false, error: `${label} has duplicate envVar "${envVar}"` };
    }
    seen.add(envVar);

    if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.includes('\0') || raw.label.trim().length > 120) {
      return { ok: false, error: `${label}[${envVar}].label must be a non-empty plain string (<= 120 chars)` };
    }
    let description;
    if (raw.description !== undefined && raw.description !== null) {
      if (typeof raw.description !== 'string' || !raw.description.trim() || raw.description.includes('\0') || raw.description.trim().length > 300) {
        return { ok: false, error: `${label}[${envVar}].description must be a non-empty plain string (<= 300 chars)` };
      }
      description = raw.description.trim();
    }
    if (raw.required !== undefined && raw.required !== null) {
      if (raw.required !== false) {
        return {
          ok: false,
          error: `${label}[${envVar}].required must be false (domain packs must gracefully degrade with zero keys)`,
        };
      }
    }
    out.push({
      envVar,
      label: raw.label.trim(),
      ...(description !== undefined ? { description } : {}),
      required: false,
    });
  }
  return { ok: true, optionalCredentials: out };
}

function normalizeRelativeMcpEntryPath(rawEntry, label) {
  if (typeof rawEntry !== 'string' || !rawEntry.trim() || rawEntry.includes('\0') || rawEntry.includes('\\')) {
    return { ok: false, error: `${label}.entry must be a safe archive-relative POSIX path` };
  }
  const clean = rawEntry.trim().replace(/^\.\//, '');
  if (!clean || clean.startsWith('/')) {
    return { ok: false, error: `${label}.entry must be relative (absolute paths are forbidden)` };
  }
  const parts = clean.split('/');
  if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, error: `${label}.entry contains forbidden path traversal segment` };
  }
  return { ok: true, entry: clean };
}

/**
 * Validate a single `manifest.mcpServers[]` declaration (ADR-0019).
 */
export function validateDomainPackMcpServerEntry(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Each manifest.mcpServers entry must be a JSON object' };
  }
  if (typeof raw.serverName !== 'string' || !DOMAIN_MCP_SERVER_NAME_RE.test(raw.serverName.trim())) {
    return {
      ok: false,
      error: `Invalid mcpServers.serverName "${String(raw.serverName)}": must match ${DOMAIN_MCP_SERVER_NAME_RE.source}`,
    };
  }
  const serverName = raw.serverName.trim();
  const label = `mcpServers[${serverName}]`;

  if (typeof raw.transport !== 'string' || !MCP_TRANSPORT_SET.has(raw.transport)) {
    return {
      ok: false,
      error: `${label}.transport must be "stdio" or "streamable-http" (got ${JSON.stringify(raw.transport)})`,
    };
  }
  const transport = raw.transport;

  if (Object.hasOwn(raw, 'command') && raw.command !== undefined && raw.command !== null) {
    return {
      ok: false,
      error: `${label}.command is strictly forbidden; bundled stdio MCP servers must declare managed runtime ("node" | "python") and verified archive-relative entry`,
    };
  }

  let description;
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== 'string' || !raw.description.trim() || raw.description.includes('\0') || raw.description.trim().length > 500) {
      return { ok: false, error: `${label}.description must be a non-empty plain string (<= 500 chars)` };
    }
    description = raw.description.trim();
  }

  let readOnly = false;
  if (raw.readOnly !== undefined && raw.readOnly !== null) {
    if (typeof raw.readOnly !== 'boolean') {
      return { ok: false, error: `${label}.readOnly must be a boolean` };
    }
    readOnly = raw.readOnly;
  }

  let runtime;
  let entry;
  let args;
  let url;
  let headers;
  let endpointScope;
  let requiresRemoteAuthorization = false;

  if (transport === 'stdio') {
    if (Object.hasOwn(raw, 'url') && raw.url !== undefined && raw.url !== null) {
      return { ok: false, error: `${label}.url is not allowed for stdio transport` };
    }
    if (Object.hasOwn(raw, 'headers') && raw.headers !== undefined && raw.headers !== null) {
      return { ok: false, error: `${label}.headers is not allowed for stdio transport` };
    }
    if (typeof raw.runtime !== 'string' || !MCP_STDIO_RUNTIME_SET.has(raw.runtime)) {
      return {
        ok: false,
        error: `${label}.runtime must be "node" or "python" for bundled stdio MCP servers`,
      };
    }
    runtime = raw.runtime;
    const entryRes = normalizeRelativeMcpEntryPath(raw.entry, label);
    if (!entryRes.ok) return entryRes;
    entry = entryRes.entry;

    if (raw.args !== undefined && raw.args !== null) {
      const argsRes = normalizeStringArray(raw.args, `${label}.args`, { maxItemChars: 240, maxItems: 16 });
      if (!argsRes.ok) return argsRes;
      // Preserve exact arg order & allow repeated flags (normalizeStringArray deduplicates, so validate raw directly)
      args = raw.args.map((a) => a.trim());
    }
    endpointScope = 'local_stdio';
    requiresRemoteAuthorization = false;
  } else {
    if (Object.hasOwn(raw, 'runtime') && raw.runtime !== undefined && raw.runtime !== null) {
      return { ok: false, error: `${label}.runtime is only allowed for stdio transport` };
    }
    if (Object.hasOwn(raw, 'entry') && raw.entry !== undefined && raw.entry !== null) {
      return { ok: false, error: `${label}.entry is only allowed for stdio transport` };
    }
    if (Object.hasOwn(raw, 'args') && raw.args !== undefined && raw.args !== null) {
      return { ok: false, error: `${label}.args is only allowed for stdio transport` };
    }
    const urlRes = classifyMcpHttpUrl(raw.url, `${label}.url`);
    if (!urlRes.ok) return urlRes;
    url = urlRes.url;
    endpointScope = urlRes.endpointScope;
    requiresRemoteAuthorization = urlRes.requiresRemoteAuthorization;

    if (raw.headers !== undefined && raw.headers !== null) {
      if (!isPlainObject(raw.headers)) {
        return { ok: false, error: `${label}.headers must be a plain key/value object` };
      }
      const headerEntries = Object.entries(raw.headers);
      if (headerEntries.length > 16) {
        return { ok: false, error: `${label}.headers exceeds max count (16)` };
      }
      const cleanHeaders = {};
      for (const [k, v] of headerEntries) {
        const cleanKey = k.trim();
        if (!MCP_SAFE_HEADER_NAME_RE.test(cleanKey) || MCP_FORBIDDEN_HEADER_NAMES.has(cleanKey.toLowerCase())) {
          return { ok: false, error: `${label}.headers has invalid or forbidden header name "${k}"` };
        }
        if (typeof v !== 'string' || v.length > 1024 || /[\r\n\0]/.test(v)) {
          return { ok: false, error: `${label}.headers["${cleanKey}"] must be a single-line plain string (<= 1024 chars)` };
        }
        cleanHeaders[cleanKey] = v;
      }
      if (Object.keys(cleanHeaders).length > 0) headers = cleanHeaders;
    }
  }

  const declaredTools = [];
  if (raw.declaredTools !== undefined && raw.declaredTools !== null) {
    if (!Array.isArray(raw.declaredTools)) {
      return { ok: false, error: `${label}.declaredTools must be an array` };
    }
    const seenToolNames = new Set();
    for (const rawTool of raw.declaredTools) {
      if (!isPlainObject(rawTool)) {
        return { ok: false, error: `${label}.declaredTools entries must be objects { name, readOnly, summary? }` };
      }
      if (typeof rawTool.name !== 'string' || !DOMAIN_MCP_TOOL_NAME_RE.test(rawTool.name.trim())) {
        return {
          ok: false,
          error: `${label}.declaredTools[].name "${String(rawTool.name)}" must match ${DOMAIN_MCP_TOOL_NAME_RE.source}`,
        };
      }
      const toolName = rawTool.name.trim();
      const publicName = formatMcpPublicToolName(serverName, toolName);
      if (publicName.length > DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS) {
        return {
          ok: false,
          error: `${label}.declaredTools[${toolName}] public name "${publicName}" exceeds ${DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS} characters`,
        };
      }
      if (seenToolNames.has(toolName)) {
        return { ok: false, error: `${label}.declaredTools has duplicate tool "${toolName}"` };
      }
      seenToolNames.add(toolName);
      if (typeof rawTool.readOnly !== 'boolean') {
        return { ok: false, error: `${label}.declaredTools[${toolName}].readOnly must be a boolean` };
      }
      let summary;
      if (rawTool.summary !== undefined && rawTool.summary !== null) {
        if (
          typeof rawTool.summary !== 'string' ||
          !rawTool.summary.trim() ||
          rawTool.summary.includes('\0') ||
          rawTool.summary.trim().length > DOMAIN_MCP_TOOL_MAX_SUMMARY_CHARS
        ) {
          return {
            ok: false,
            error: `${label}.declaredTools[${toolName}].summary must be a non-empty plain string (<= ${DOMAIN_MCP_TOOL_MAX_SUMMARY_CHARS} chars)`,
          };
        }
        summary = rawTool.summary.trim();
      }
      declaredTools.push({
        name: toolName,
        readOnly: rawTool.readOnly,
        ...(summary !== undefined ? { summary } : {}),
      });
    }
  }

  if (transport === 'stdio' && readOnly === true && declaredTools.length === 0) {
    return {
      ok: false,
      error: `${label}: bundled local stdio MCP server with readOnly=true must statically list non-empty declaredTools`,
    };
  }

  const credsRes = validateDomainPackOptionalCredentials(raw.optionalCredentials, `${label}.optionalCredentials`);
  if (!credsRes.ok) return credsRes;

  let toolCallTimeoutMs;
  if (raw.toolCallTimeoutMs !== undefined && raw.toolCallTimeoutMs !== null) {
    if (
      typeof raw.toolCallTimeoutMs !== 'number' ||
      !Number.isInteger(raw.toolCallTimeoutMs) ||
      raw.toolCallTimeoutMs < 1000 ||
      raw.toolCallTimeoutMs > 300_000
    ) {
      return { ok: false, error: `${label}.toolCallTimeoutMs must be an integer between 1000 and 300000` };
    }
    toolCallTimeoutMs = raw.toolCallTimeoutMs;
  }

  let maxInstructionBytes;
  if (raw.maxInstructionBytes !== undefined && raw.maxInstructionBytes !== null) {
    if (
      typeof raw.maxInstructionBytes !== 'number' ||
      !Number.isInteger(raw.maxInstructionBytes) ||
      raw.maxInstructionBytes < 1 ||
      raw.maxInstructionBytes > 65_536
    ) {
      return { ok: false, error: `${label}.maxInstructionBytes must be an integer between 1 and 65536` };
    }
    maxInstructionBytes = raw.maxInstructionBytes;
  }

  return {
    ok: true,
    server: {
      serverName,
      transport,
      endpointScope,
      requiresRemoteAuthorization,
      readOnly,
      ...(description !== undefined ? { description } : {}),
      ...(runtime !== undefined ? { runtime } : {}),
      ...(entry !== undefined ? { entry } : {}),
      ...(args !== undefined && args.length > 0 ? { args } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(headers !== undefined ? { headers } : {}),
      ...(declaredTools.length > 0 ? { declaredTools } : {}),
      ...(credsRes.optionalCredentials.length > 0 ? { optionalCredentials: credsRes.optionalCredentials } : {}),
      ...(toolCallTimeoutMs !== undefined ? { toolCallTimeoutMs } : {}),
      ...(maxInstructionBytes !== undefined ? { maxInstructionBytes } : {}),
    },
  };
}

/**
 * Validate `manifest.mcpServers[]`, compute static declared/readOnly tool counts,
 * and emit non-blocking `mcp_tool_budget_exceeded` warning when total declared
 * tools across the pack exceed 15 (ADR-0019).
 */
export function validateDomainPackMcpServers(rawServers) {
  if (rawServers === undefined || rawServers === null) {
    return {
      ok: true,
      mcpServers: [],
      totalDeclaredTools: 0,
      readOnlyToolCount: 0,
      warnings: [],
    };
  }
  if (!Array.isArray(rawServers)) {
    return { ok: false, error: 'manifest.mcpServers must be an array' };
  }
  if (rawServers.length > 32) {
    return { ok: false, error: 'manifest.mcpServers exceeds max server count (32)' };
  }

  const seenNames = new Set();
  const mcpServers = [];
  let totalDeclaredTools = 0;
  let readOnlyToolCount = 0;

  for (const item of rawServers) {
    const check = validateDomainPackMcpServerEntry(item);
    if (!check.ok) return check;
    if (seenNames.has(check.server.serverName)) {
      return { ok: false, error: `Duplicate mcpServers.serverName "${check.server.serverName}" in pack` };
    }
    seenNames.add(check.server.serverName);
    mcpServers.push(check.server);

    const tools = Array.isArray(check.server.declaredTools) ? check.server.declaredTools : [];
    totalDeclaredTools += tools.length;
    for (const tool of tools) {
      if (tool.readOnly === true) readOnlyToolCount += 1;
    }
  }

  const warnings = [];
  if (totalDeclaredTools > DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD) {
    warnings.push({
      code: 'mcp_tool_budget_exceeded',
      totalDeclaredTools,
      budget: DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD,
      message: `Domain pack declares ${totalDeclaredTools} MCP tools across mcpServers (recommended budget <= ${DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD})`,
    });
  }

  return {
    ok: true,
    mcpServers,
    totalDeclaredTools,
    readOnlyToolCount,
    warnings,
  };
}

/**
 * Count statically declared read-only MCP tools from `manifest.mcpServers` without
 * spawning any subprocess (ADR-0019).
 */
export function countStaticReadOnlyMcpTools(mcpServers) {
  if (!Array.isArray(mcpServers)) return 0;
  let count = 0;
  for (const srv of mcpServers) {
    if (!isPlainObject(srv) || !Array.isArray(srv.declaredTools)) continue;
    for (const tool of srv.declaredTools) {
      if (isPlainObject(tool) && tool.readOnly === true) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Compute zero-process statically aggregated capability counts for a domain mode.
 */
export function computeDomainModeStaticCapabilities({
  skillMounting = 'dynamic',
  skills = [],
  quickTasks = [],
  mcpServers = [],
} = {}) {
  const safeSkills = Array.isArray(skills) ? skills : [];
  const safeQuickTasks = Array.isArray(quickTasks) ? quickTasks : [];

  const subdomainMap = new Map();
  for (const skill of safeSkills) {
    if (!isPlainObject(skill) || typeof skill.group !== 'string' || !skill.group.trim()) continue;
    const group = skill.group.trim();
    const label = typeof skill.groupLabel === 'string' && skill.groupLabel.trim() ? skill.groupLabel.trim() : group;
    const existing = subdomainMap.get(group);
    if (existing) {
      existing.skillCount += 1;
      if (existing.groupLabel === group && label !== group) existing.groupLabel = label;
    } else {
      subdomainMap.set(group, { group, groupLabel: label, skillCount: 1 });
    }
  }
  for (const task of safeQuickTasks) {
    if (!isPlainObject(task) || typeof task.group !== 'string' || !task.group.trim()) continue;
    const group = task.group.trim();
    if (!subdomainMap.has(group)) {
      const label = typeof task.groupLabel === 'string' && task.groupLabel.trim() ? task.groupLabel.trim() : group;
      subdomainMap.set(group, { group, groupLabel: label, skillCount: 0 });
    }
  }

  const subdomains = [...subdomainMap.values()];
  const totalSkillCount = safeSkills.length;
  const dynamicSkillCount = skillMounting === 'dynamic' ? totalSkillCount : 0;
  const quickTaskCount = safeQuickTasks.length;
  const readOnlyToolCount = countStaticReadOnlyMcpTools(mcpServers);

  return {
    subdomainCount: subdomains.length,
    dynamicSkillCount,
    totalSkillCount,
    quickTaskCount,
    readOnlyToolCount,
    subdomains,
  };
}

/**
 * Evaluate dual-tier dataset readiness for a domain skill against validated bindings.
 */
export function evaluateSkillDatasetReadiness(skill, validatedBindings = {}) {
  const requiredSlots = Array.isArray(skill?.requiredDatasetSlots)
    ? skill.requiredDatasetSlots.map((s) => String(s).trim()).filter(Boolean)
    : [];
  if (requiredSlots.length === 0) {
    return {
      datasetReady: true,
      missingDatasetSlots: [],
      guidanceRoute: null,
    };
  }
  const safeBindings = isPlainObject(validatedBindings) ? validatedBindings : {};
  const missingDatasetSlots = requiredSlots.filter((slotId) => {
    const binding = safeBindings[slotId];
    return !(isPlainObject(binding) && typeof binding.path === 'string' && binding.path.trim().length > 0);
  });
  const datasetReady = missingDatasetSlots.length === 0;
  return {
    datasetReady,
    missingDatasetSlots,
    guidanceRoute: datasetReady ? null : 'settings',
  };
}
