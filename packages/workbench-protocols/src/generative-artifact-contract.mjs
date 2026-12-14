/**
 * Pure protocol contract for Route B File-Backed Offline Generative Micro-App Artifacts
 * (`生成式微应用`, ADR-0034 Clause 3 Route B, Ticket #250).
 *
 * Browser-safe, zero Node built-in dependencies. Shared by:
 *   - `workbench/dsh/generative-artifacts.mjs` (file discovery, revision snapshots, rollback, view save)
 *   - `packages/workbench-protocols/src/confined-asset-contract.mjs` & `confined-asset-resolver.mjs`
 *   - `workbench/src/lib/isolated-panel-coordinator.ts` & `GenerativeArtifactSurface.tsx`
 */
import {
  CONFINED_ASSET_ROUTE_PREFIX,
  normalizeConfinedArtifactId,
  normalizeConfinedWorkspaceId,
} from './confined-asset-contract.mjs';
import {
  MAX_ISOLATED_PANEL_MESSAGE_BYTES,
  REPORT_ID_RE,
  cleanShortString,
  containsUnsafeHtmlOrScript,
  hasUnsafeTree,
  isPlainObject,
  utf8ByteLength,
} from './report-stage/constants.mjs';
import { validateStageAction } from './report-stage/actions-and-bridge.mjs';

export const PHYTORY_ARTIFACT_FENCE_LANG = 'phytory-artifact';
export const GENERATIVE_ARTIFACT_SCHEMA_VERSION = 'generative-artifact/1';
export const GENERATIVE_ARTIFACT_EXTENSION_TYPE = 'phytory.generative-artifact';

export const SESSION_SANDBOX_WORKSPACE_PREFIX = '__session__:';
export const GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID = '__runtime__';
export const GENERATIVE_ARTIFACT_BRIDGE_FILENAME = 'phytory-artifact-bridge.js';
export const GENERATIVE_ARTIFACT_BASE_CSS_FILENAME = 'phytory-artifact-base.css';
export const GENERATIVE_ARTIFACT_BRIDGE_ROUTE = `${CONFINED_ASSET_ROUTE_PREFIX}${GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID}/${GENERATIVE_ARTIFACT_BRIDGE_FILENAME}`;
export const GENERATIVE_ARTIFACT_BASE_CSS_ROUTE = `${CONFINED_ASSET_ROUTE_PREFIX}${GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID}/${GENERATIVE_ARTIFACT_BASE_CSS_FILENAME}`;

export const GENERATIVE_ARTIFACT_REVISIONS_DIRNAME = '.revisions';
export const GENERATIVE_ARTIFACT_VIEWS_DIRNAME = 'views';
export const MAX_GENERATIVE_ARTIFACT_REVISIONS = 24;
export const MAX_GENERATIVE_ARTIFACT_DESCRIPTOR_BYTES = 16 * 1024;

const SESSION_ID_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const ARTIFACT_ENTRY_EXT_SET = new Set(['.html', '.htm']);
const FORBIDDEN_ARTIFACT_SEGMENTS = new Set(['node_modules', '.git', '.venv', '__pycache__', '.revisions']);
export const RESERVED_NON_MICROAPP_ARTIFACT_DIRS = Object.freeze([
  'deliveries',
  'retros',
  'wizards',
  'handoffs',
  'packs',
]);
const RESERVED_NON_MICROAPP_SET = new Set(RESERVED_NON_MICROAPP_ARTIFACT_DIRS);

// ── Three-Theme Semantic CSS Variable Maps (ADR-0023 / ADR-0034) ─────────────

export const WORKBENCH_THEME_IDS = Object.freeze([
  'archival-light',
  'precision-dark',
  'command-dark',
]);

const SHARED_THEME_TYPOGRAPHY_AND_RADII = Object.freeze({
  '--font-sans': '"Geist", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif',
  '--font-mono': '"Geist Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace',
  '--radius-control': '6px',
  '--radius-card': '10px',
  '--radius-shell': '12px',
});

function createThemeEntry(theme, colorScheme, colors) {
  const variables = Object.freeze({
    ...SHARED_THEME_TYPOGRAPHY_AND_RADII,
    '--color-paper': colors.paper,
    '--color-surface': colors.surface,
    '--color-wash': colors.wash,
    '--color-line': colors.line,
    '--color-line-strong': colors.lineStrong,
    '--color-ink': colors.ink,
    '--color-ink-muted': colors.inkMuted,
    '--color-ink-faint': colors.inkFaint,
    '--color-botanical': colors.botanical,
    '--color-botanical-hover': colors.botanicalHover,
    '--color-botanical-tint': colors.botanicalTint,
    '--color-botanical-line': colors.botanicalLine,
    '--color-on-botanical': colors.onBotanical,
    '--color-status-ok': colors.statusOk,
    '--color-status-warn': colors.statusWarn,
    '--color-status-warn-hover': colors.statusWarnHover,
    '--color-status-warn-tint': colors.statusWarnTint,
    '--color-status-danger': colors.statusDanger,
    '--color-status-danger-tint': colors.statusDangerTint,
    '--color-on-status': colors.onStatus,
    '--wb-surface': colors.paper,
    '--wb-card': colors.surface,
    '--wb-wash': colors.wash,
    '--wb-line': colors.line,
    '--wb-line-strong': colors.lineStrong,
    '--wb-ink': colors.ink,
    '--wb-ink-muted': colors.inkMuted,
    '--wb-ink-faint': colors.inkFaint,
    '--wb-accent': colors.botanical,
    '--wb-accent-strong': colors.botanicalHover,
    '--wb-accent-tint': colors.botanicalTint,
    '--wb-accent-line': colors.botanicalLine,
    '--wb-warm': colors.statusWarn,
    '--wb-warm-bar': colors.warmBar,
    '--wb-watch': colors.statusDanger,
    '--wb-green': colors.statusOk,
    '--wb-amber': colors.statusWarn,
  });
  return Object.freeze({
    theme,
    colorScheme,
    variables,
  });
}

export const WORKBENCH_THEME_TOKEN_MAPS = Object.freeze({
  'archival-light': createThemeEntry('archival-light', 'light', {
    paper: '#faf9f6',
    surface: '#ffffff',
    wash: '#f2f1ec',
    line: '#e4e2da',
    lineStrong: '#cbc8bc',
    ink: '#18181b',
    inkMuted: '#52525b',
    inkFaint: '#71717a',
    botanical: '#1f5e4b',
    botanicalHover: '#17493a',
    botanicalTint: '#eef5f2',
    botanicalLine: '#c6ddd4',
    onBotanical: '#ffffff',
    statusOk: '#1f6e50',
    statusWarn: '#9a5b13',
    statusWarnHover: '#78440c',
    statusWarnTint: '#fdf6ec',
    statusDanger: '#a62626',
    statusDangerTint: '#fdf2f2',
    onStatus: '#ffffff',
    warmBar: '#c9863a',
  }),
  'precision-dark': createThemeEntry('precision-dark', 'dark', {
    paper: '#0a0f14',
    surface: '#101720',
    wash: '#16202c',
    line: '#233142',
    lineStrong: '#33475e',
    ink: '#eef4f8',
    inkMuted: '#9fb0c3',
    inkFaint: '#73879c',
    botanical: '#22c58b',
    botanicalHover: '#38d69d',
    botanicalTint: '#122a24',
    botanicalLine: '#1f4f41',
    onBotanical: '#04150f',
    statusOk: '#22c58b',
    statusWarn: '#e5a93c',
    statusWarnHover: '#f2c265',
    statusWarnTint: '#261e11',
    statusDanger: '#ef6b6b',
    statusDangerTint: '#2b1518',
    onStatus: '#081016',
    warmBar: '#e5a93c',
  }),
  'command-dark': createThemeEntry('command-dark', 'dark', {
    paper: '#050c17',
    surface: '#091527',
    wash: '#0f2038',
    line: '#1b3252',
    lineStrong: '#2a4a73',
    ink: '#f1f6fb',
    inkMuted: '#9eb4cc',
    inkFaint: '#718aa8',
    botanical: '#2ee68a',
    botanicalHover: '#56f0a2',
    botanicalTint: '#0c2b26',
    botanicalLine: '#1d5e4b',
    onBotanical: '#03160f',
    statusOk: '#2ee68a',
    statusWarn: '#f5b82e',
    statusWarnHover: '#ffd066',
    statusWarnTint: '#281f0d',
    statusDanger: '#f87171',
    statusDangerTint: '#2e1419',
    onStatus: '#050c17',
    warmBar: '#f5b82e',
  }),
});

export function getWorkbenchThemeTokenMap(rawTheme) {
  if (typeof rawTheme === 'string' && Object.hasOwn(WORKBENCH_THEME_TOKEN_MAPS, rawTheme)) {
    return WORKBENCH_THEME_TOKEN_MAPS[rawTheme];
  }
  return WORKBENCH_THEME_TOKEN_MAPS['archival-light'];
}

// ── Bound Workspace & Per-Session Temporary Sandbox Scope Resolution ─────────

export function buildSessionArtifactScopeId(rawSessionId) {
  const candidate = typeof rawSessionId === 'string' && rawSessionId.trim()
    ? rawSessionId.trim()
    : 'unbound';
  const sanitized = SESSION_ID_TOKEN_RE.test(candidate)
    ? candidate
    : (candidate.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+/, '').slice(0, 64) || 'unbound');
  return `${SESSION_SANDBOX_WORKSPACE_PREFIX}${sanitized}`;
}

export function parseSessionArtifactScopeId(rawScopeId) {
  if (typeof rawScopeId !== 'string' || !rawScopeId.startsWith(SESSION_SANDBOX_WORKSPACE_PREFIX)) {
    return null;
  }
  const sessionId = rawScopeId.slice(SESSION_SANDBOX_WORKSPACE_PREFIX.length);
  if (!sessionId || sessionId.includes('..') || !SESSION_ID_TOKEN_RE.test(sessionId)) {
    return null;
  }
  return { sessionId };
}

export function isSessionArtifactScopeId(rawScopeId) {
  return parseSessionArtifactScopeId(rawScopeId) !== null;
}

export function resolveArtifactScopeId({ workspaceId = null, sessionId = null } = {}) {
  if (typeof workspaceId === 'string' && workspaceId.trim()) {
    const parsedSession = parseSessionArtifactScopeId(workspaceId.trim());
    if (parsedSession) return `${SESSION_SANDBOX_WORKSPACE_PREFIX}${parsedSession.sessionId}`;
    const cleanWs = normalizeConfinedWorkspaceId(workspaceId.trim());
    if (cleanWs && cleanWs !== GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID) {
      return cleanWs;
    }
  }
  return buildSessionArtifactScopeId(sessionId);
}

// ── Artifact Metadata, Entry Path, & Descriptor Fence Contracts ──────────────

export function normalizeArtifactEntryPath(rawEntry = 'index.html') {
  if (rawEntry === undefined || rawEntry === null || rawEntry === '') {
    return 'index.html';
  }
  if (typeof rawEntry !== 'string') return null;
  const trimmed = rawEntry.trim().replace(/^\.\//, '');
  if (!trimmed || trimmed.length > 256 || trimmed.startsWith('/') || trimmed.includes('\\')) {
    return null;
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.') || FORBIDDEN_ARTIFACT_SEGMENTS.has(seg)) {
      return null;
    }
  }
  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf('.');
  const ext = dot > 0 ? last.slice(dot).toLowerCase() : '';
  if (!ARTIFACT_ENTRY_EXT_SET.has(ext)) return null;
  return segments.join('/');
}

const ARTIFACT_METADATA_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'artifactId',
  'id',
  'viewId',
  'title',
  'subtitle',
  'badge',
  'entry',
  'description',
]);

export function normalizeGenerativeArtifactMetadata(raw, fallbackArtifactId = null) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 200 })) {
    return { ok: false, error: 'Artifact metadata must be a safe plain object' };
  }
  for (const key of Object.keys(raw)) {
    if (!ARTIFACT_METADATA_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Artifact metadata contains unsupported field "${key}"` };
    }
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== GENERATIVE_ARTIFACT_SCHEMA_VERSION) {
    return { ok: false, error: `Unsupported artifact schemaVersion "${String(raw.schemaVersion)}"` };
  }

  const rawId = raw.artifactId ?? raw.id ?? fallbackArtifactId;
  const artifactId = normalizeConfinedArtifactId(typeof rawId === 'string' ? rawId.trim() : rawId);
  if (!artifactId || RESERVED_NON_MICROAPP_SET.has(artifactId.toLowerCase())) {
    return { ok: false, error: 'Artifact metadata requires a valid non-reserved artifactId' };
  }

  const rawViewId = raw.viewId !== undefined ? raw.viewId : `artifact-${artifactId}`;
  const cleanViewId = typeof rawViewId === 'string' ? rawViewId.trim() : '';
  if (!cleanViewId || cleanViewId.length > 128 || !REPORT_ID_RE.test(cleanViewId)) {
    return { ok: false, error: 'Artifact metadata viewId is invalid' };
  }

  const entry = normalizeArtifactEntryPath(raw.entry);
  if (!entry) {
    return { ok: false, error: 'Artifact metadata entry must be a confined relative .html path' };
  }

  const title = raw.title !== undefined
    ? cleanShortString(raw.title, 160)
    : artifactId;
  if (!title) {
    return { ok: false, error: 'Artifact metadata title must be a safe non-empty string' };
  }

  let subtitle;
  if (raw.subtitle !== undefined) {
    subtitle = cleanShortString(raw.subtitle, 240);
    if (!subtitle) return { ok: false, error: 'Artifact metadata subtitle is invalid' };
  }

  let badge;
  if (raw.badge !== undefined) {
    badge = cleanShortString(raw.badge, 64);
    if (!badge) return { ok: false, error: 'Artifact metadata badge is invalid' };
  }

  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 600, { allowMultiline: true });
    if (!description) return { ok: false, error: 'Artifact metadata description is invalid' };
  }

  return {
    ok: true,
    metadata: {
      schemaVersion: GENERATIVE_ARTIFACT_SCHEMA_VERSION,
      artifactId,
      viewId: cleanViewId,
      title,
      entry,
      ...(subtitle ? { subtitle } : {}),
      ...(badge ? { badge } : {}),
      ...(description ? { description } : {}),
    },
  };
}

export function buildGenerativeArtifactEntryUrl({
  scopeId,
  artifactId,
  entry = 'index.html',
  revision = null,
} = {}) {
  const cleanScope = typeof scopeId === 'string' ? normalizeConfinedWorkspaceId(scopeId.trim()) : null;
  const cleanArtifact = normalizeConfinedArtifactId(typeof artifactId === 'string' ? artifactId.trim() : artifactId);
  const cleanEntry = normalizeArtifactEntryPath(entry);
  if (!cleanScope || !cleanArtifact || !cleanEntry || cleanScope === GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID) {
    return null;
  }
  const encodedEntry = cleanEntry
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const base = `${CONFINED_ASSET_ROUTE_PREFIX}${encodeURIComponent(cleanScope)}/.phytory/artifacts/${encodeURIComponent(cleanArtifact)}/${encodedEntry}`;
  if (revision !== null && revision !== undefined && String(revision).trim() !== '') {
    return `${base}?rev=${encodeURIComponent(String(revision).trim())}`;
  }
  return base;
}

const RAW_HTML_BUNDLE_RE = /<!doctype\s+html|<html\b|<script\b|<body\b/i;

/**
 * Parse a lightweight ```phytory-artifact descriptor block in conversation markdown.
 * Accepts either a JSON descriptor object or simple `key: value` lines.
 * Explicitly rejects dumping raw HTML/JS bundles in chat so edits go through workspace files.
 */
export function parsePhytoryArtifactDescriptor(rawText) {
  if (typeof rawText !== 'string') {
    return { ok: false, error: 'phytory-artifact descriptor must be a text block' };
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'phytory-artifact descriptor is empty' };
  }
  if (utf8ByteLength(trimmed) > MAX_GENERATIVE_ARTIFACT_DESCRIPTOR_BYTES) {
    return { ok: false, error: 'phytory-artifact descriptor exceeds 16 KB; store code in .phytory/artifacts/<artifactId>/ files' };
  }
  if (RAW_HTML_BUNDLE_RE.test(trimmed)) {
    return {
      ok: false,
      error: 'phytory-artifact fence must reference files under .phytory/artifacts/<artifactId>/ instead of embedding raw HTML/script bundles in chat',
    };
  }

  let candidate = null;
  if (trimmed.startsWith('{')) {
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return { ok: false, error: 'phytory-artifact JSON descriptor is malformed' };
    }
  } else {
    candidate = {};
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) {
        return { ok: false, error: `Invalid phytory-artifact descriptor line "${line.slice(0, 64)}"` };
      }
      const key = line.slice(0, colonIdx).trim();
      let val = line.slice(colonIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2)
        || (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      candidate[key] = val;
    }
  }

  const normalized = normalizeGenerativeArtifactMetadata(candidate);
  if (!normalized.ok) {
    return { ok: false, error: normalized.error };
  }
  return {
    ok: true,
    descriptor: normalized.metadata,
  };
}

/**
 * Detect tool read/write/edit file touches targeting `.phytory/artifacts/<artifactId>/<relPath>`
 * while ignoring hidden `.revisions` snapshots.
 */
export function extractArtifactTouchesFromPaths(rawPaths) {
  if (!Array.isArray(rawPaths)) return [];
  const filesByArtifact = new Map();

  for (const rawPath of rawPaths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    const posix = rawPath.trim().replace(/\\/g, '/');
    const marker = '.phytory/artifacts/';
    const idx = posix.lastIndexOf(marker);
    if (idx < 0) continue;
    if (idx > 0 && posix[idx - 1] !== '/') continue;

    const rest = posix.slice(idx + marker.length);
    const segments = rest.split('/').filter(Boolean);
    if (segments.length < 2) continue;

    const artifactId = normalizeConfinedArtifactId(segments[0]);
    if (!artifactId || RESERVED_NON_MICROAPP_SET.has(artifactId.toLowerCase())) continue;

    const fileSegments = segments.slice(1);
    if (fileSegments.some((seg) => seg === '.' || seg === '..' || seg.startsWith('.') || FORBIDDEN_ARTIFACT_SEGMENTS.has(seg))) {
      continue;
    }

    const relFile = fileSegments.join('/');
    let set = filesByArtifact.get(artifactId);
    if (!set) {
      set = new Set();
      filesByArtifact.set(artifactId, set);
    }
    set.add(relFile);
  }

  return [...filesByArtifact.entries()].map(([artifactId, fileSet]) => ({
    artifactId,
    files: [...fileSet],
  }));
}

// ── Outer Host-Chrome & Offline Hygiene Inspector ────────────────────────────

const EXTERNAL_ASSET_TAG_RE = /<(?:script|link|img|iframe|audio|video|source)\b[^>]*\b(?:src|href)\s*=\s*["']?(https?:\/\/(?!127\.0\.0\.1(?::|\/|$)|localhost(?::|\/|$))[^"'\s>]+|wss?:\/\/[^"'\s>]+)/gi;

const DUPLICATE_HOST_ACTION_RE = /<(?:button|a)\b[^>]*>[\s\S]{0,120}?(?:固定到报表台|发送到(?:当前)?画布|保存(?:为|至)(?:工作区)?(?:预设|视图)|版本回退|回退版本|查看源码|Pin\s+to\s+Stage|Send\s+to\s+Canvas|Save\s+to\s+(?:Workspace\s+)?Views?|View\s+Source|Revision\s+Rollback)[\s\S]{0,120}?<\/(?:button|a)>/i;

/**
 * Inspect artifact HTML source for two ADR-0034 Route B hygiene violations:
 *   1. External CDN / internet subresource URLs (which offline CSP will deterministically block)
 *   2. Duplicate outer host-card action bars (Pin to Stage, Send to Canvas, Save to Views, Rollback, View Source)
 */
export function inspectArtifactHtmlHygiene(htmlSource) {
  if (typeof htmlSource !== 'string' || !htmlSource) {
    return { clean: true, warnings: [] };
  }
  const warnings = [];

  EXTERNAL_ASSET_TAG_RE.lastIndex = 0;
  const extMatch = EXTERNAL_ASSET_TAG_RE.exec(htmlSource);
  if (extMatch) {
    warnings.push({
      code: 'external_network_url',
      message: `Detected external network URL "${extMatch[1].slice(0, 96)}"; offline CSP blocks all external CDNs.`,
    });
  }

  if (DUPLICATE_HOST_ACTION_RE.test(htmlSource)) {
    warnings.push({
      code: 'duplicate_host_chrome',
      message: 'Detected duplicate host-level action controls inside artifact HTML; stage/canvas/rollback/source actions belong solely on the single-layer host card header.',
    });
  }

  return {
    clean: warnings.length === 0,
    warnings,
  };
}

// ── Read-Only Bridge Return Message Validator (`stage-prefill` & `stage-action-request`) ──

export const GENERATIVE_ARTIFACT_EXTRA_RETURN_TYPES = Object.freeze([
  'phytory:stage-prefill',
  'phytory:stage-action-request',
]);

export function isGenerativeArtifactExtraReturnType(rawType) {
  return (
    rawType === 'phytory:stage-prefill'
    || rawType === 'phytory:stage-action-request'
  );
}

/**
 * Fail-closed validator for Route B `PhytoryArtifactBridge` read-only messages
 * (`phytory:stage-prefill` and `phytory:stage-action-request`).
 * Never allows auto-sending prompts (`autoSend` / `submit`) or workspace/ledger writes.
 */
export function validateGenerativeArtifactReturnMessage(rawMessage, options = {}) {
  if (!isPlainObject(rawMessage)) {
    return { ok: false, error: 'Artifact return message must be a plain object' };
  }
  if (hasUnsafeTree(rawMessage, { maxDepth: 12, maxNodes: 2000, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Artifact return message contains forbidden keys or unsafe structure' };
  }
  if (containsUnsafeHtmlOrScript(rawMessage, { maxDepth: 12, maxNodes: 2000 })) {
    return { ok: false, error: 'Artifact return message must not contain raw HTML or script payloads' };
  }

  let serialized;
  try {
    serialized = JSON.stringify(rawMessage);
  } catch {
    return { ok: false, error: 'Artifact return message is not JSON-serializable' };
  }
  if (typeof serialized !== 'string' || utf8ByteLength(serialized) > MAX_ISOLATED_PANEL_MESSAGE_BYTES) {
    return { ok: false, error: `Artifact return message exceeds max size of ${MAX_ISOLATED_PANEL_MESSAGE_BYTES} bytes` };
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
    return { ok: false, error: 'Artifact return messages are strictly read-only and never auto-send prompts' };
  }

  const type = typeof rawMessage.type === 'string' ? rawMessage.type.trim() : '';
  if (!isGenerativeArtifactExtraReturnType(type)) {
    return { ok: false, error: `Unsupported artifact return message "${String(rawMessage.type)}"` };
  }

  const panelId = typeof rawMessage.panelId === 'string' ? rawMessage.panelId.trim() : '';
  if (!panelId || panelId.length > 128 || !REPORT_ID_RE.test(panelId)) {
    return { ok: false, error: 'Artifact return message requires a valid panelId' };
  }
  if (
    typeof options?.expectedPanelId === 'string'
    && options.expectedPanelId.trim()
    && panelId !== options.expectedPanelId.trim()
  ) {
    return {
      ok: false,
      error: `Artifact return message panelId "${panelId}" does not match expected "${options.expectedPanelId.trim()}"`,
    };
  }

  if (type === 'phytory:stage-prefill') {
    for (const key of Object.keys(rawMessage)) {
      if (!['type', 'panelId', 'draftPrompt', 'readOnly'].includes(key)) {
        return { ok: false, error: `phytory:stage-prefill contains unsupported field "${key}"` };
      }
    }
    const draftPrompt = cleanShortString(rawMessage.draftPrompt, 1000, { allowMultiline: true });
    if (!draftPrompt) {
      return { ok: false, error: 'phytory:stage-prefill requires a safe non-empty draftPrompt (<= 1000 chars)' };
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

  // phytory:stage-action-request
  for (const key of Object.keys(rawMessage)) {
    if (!['type', 'panelId', 'stageAction', 'readOnly'].includes(key)) {
      return { ok: false, error: `phytory:stage-action-request contains unsupported field "${key}"` };
    }
  }
  const actionCheck = validateStageAction(rawMessage.stageAction, {
    filterDefs: options?.filterDefs,
    sharedFilterDefs: options?.sharedFilterDefs,
  });
  if (!actionCheck.ok) {
    return { ok: false, error: actionCheck.error };
  }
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

// ── Built-in Offline Classic Runtime Assets (`phytory-artifact-bridge.js` & `.css`) ──

export function buildPhytoryArtifactBaseCss() {
  const defaultTokens = WORKBENCH_THEME_TOKEN_MAPS['archival-light'].variables;
  const tokenLines = Object.entries(defaultTokens)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');
  return [
    ':root {',
    '  color-scheme: light;',
    tokenLines,
    '}',
    ':root[data-phytory-theme="precision-dark"], :root[data-phytory-theme="command-dark"] {',
    '  color-scheme: dark;',
    '}',
    '*, *::before, *::after { box-sizing: border-box; }',
    'html, body {',
    '  margin: 0;',
    '  padding: 0;',
    '  background: var(--wb-surface);',
    '  color: var(--wb-ink);',
    '  font-family: var(--font-sans);',
    '  font-size: 13px;',
    '  line-height: 1.5;',
    '  accent-color: var(--wb-accent);',
    '}',
    '',
  ].join('\n');
}

/**
 * Generate the zero-dependency classic script served at
 * `/workspace-assets/__runtime__/phytory-artifact-bridge.js`.
 *
 * Synchronizes all 3 Workbench Themes (`archival-light`, `precision-dark`, `command-dark`)
 * onto `document.documentElement` in-place (zero reload, zero WebGL context loss) and exposes
 * read-only `window.PhytoryArtifactBridge`.
 */
export function buildPhytoryArtifactBridgeScript() {
  const serializedThemes = JSON.stringify(WORKBENCH_THEME_TOKEN_MAPS);
  return `'use strict';
(function initPhytoryArtifactBridge(global) {
  if (!global || global.PhytoryArtifactBridge) return;
  var THEME_MAPS = ${serializedThemes};
  var state = {
    panelId: '',
    locale: 'zh',
    theme: 'archival-light',
    projectId: null,
    payload: null,
    assetBases: {
      workspace: null,
      artifact: null,
      runtime: '${CONFINED_ASSET_ROUTE_PREFIX}${GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID}/'
    },
    initialized: false
  };
  var initListeners = [];
  var themeListeners = [];
  var stageActionListeners = [];
  var exportListeners = [];

  function resolveThemeEntry(themeId, incomingTokens) {
    if (incomingTokens && typeof incomingTokens === 'object' && incomingTokens.variables && typeof incomingTokens.variables === 'object') {
      return {
        theme: typeof incomingTokens.theme === 'string' ? incomingTokens.theme : (themeId || 'archival-light'),
        colorScheme: incomingTokens.colorScheme === 'dark' ? 'dark' : 'light',
        variables: incomingTokens.variables
      };
    }
    if (typeof themeId === 'string' && Object.prototype.hasOwnProperty.call(THEME_MAPS, themeId)) {
      return THEME_MAPS[themeId];
    }
    return THEME_MAPS['archival-light'];
  }

  function applyThemeToDocument(themeId, incomingTokens) {
    var entry = resolveThemeEntry(themeId, incomingTokens);
    state.theme = entry.theme;
    var doc = global.document || (typeof document !== 'undefined' ? document : null);
    var root = doc && doc.documentElement ? doc.documentElement : null;
    if (root) {
      if (typeof root.setAttribute === 'function') {
        root.setAttribute('data-phytory-theme', entry.theme);
        root.setAttribute('data-theme', entry.theme);
      }
      if (root.style) {
        root.style.colorScheme = entry.colorScheme;
        if (typeof root.style.setProperty === 'function') {
          var keys = Object.keys(entry.variables);
          for (var i = 0; i < keys.length; i += 1) {
            var key = keys[i];
            root.style.setProperty(key, String(entry.variables[key]));
          }
        }
      }
    }
    return entry;
  }

  function emitCustom(eventName, detail) {
    var Ctor = global.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
    if (Ctor && typeof global.dispatchEvent === 'function') {
      try {
        global.dispatchEvent(new Ctor(eventName, { detail: detail }));
      } catch (_err) {
        /* ignore synthetic environment errors */
      }
    }
  }

  function postToHost(payload) {
    if (!global.parent || global.parent === global || typeof global.parent.postMessage !== 'function') {
      return false;
    }
    global.parent.postMessage(payload, '*');
    return true;
  }

  function joinConfinedBase(base, relPath) {
    if (typeof base !== 'string' || !base || typeof relPath !== 'string') return null;
    var clean = relPath.trim().replace(/^\\.\\//, '').replace(/^\\/+/, '');
    if (!clean || clean.indexOf('..') !== -1 || clean.indexOf('\\\\') !== -1 || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) {
      return null;
    }
    return (base.endsWith('/') ? base : base + '/') + clean;
  }

  function snapshotState() {
    return Object.freeze({
      panelId: state.panelId,
      locale: state.locale,
      theme: state.theme,
      projectId: state.projectId,
      payload: state.payload,
      assetBases: Object.freeze({
        workspace: state.assetBases.workspace,
        artifact: state.assetBases.artifact,
        runtime: state.assetBases.runtime
      }),
      initialized: state.initialized,
      readOnly: true
    });
  }

  applyThemeToDocument('archival-light', null);

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('message', function onHostMessage(event) {
      if (!event || !global.parent || event.source !== global.parent) return;
      var msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'phytory:panel-init') {
        if (typeof msg.panelId === 'string' && msg.panelId.trim()) {
          state.panelId = msg.panelId.trim();
        }
        if (typeof msg.locale === 'string' && msg.locale.trim()) {
          state.locale = msg.locale.trim();
        }
        state.projectId = msg.projectId || null;
        state.payload = msg.payload !== undefined ? msg.payload : null;
        if (msg.payload && typeof msg.payload === 'object' && msg.payload.assetBases && typeof msg.payload.assetBases === 'object') {
          state.assetBases = {
            workspace: msg.payload.assetBases.workspace || null,
            artifact: msg.payload.assetBases.artifact || null,
            runtime: msg.payload.assetBases.runtime || state.assetBases.runtime
          };
        }
        var applied = applyThemeToDocument(msg.theme, msg.themeTokens);
        state.initialized = true;
        var snap = snapshotState();
        for (var i = 0; i < initListeners.length; i += 1) {
          initListeners[i](snap);
        }
        var themeInfo = Object.freeze({ theme: applied.theme, colorScheme: applied.colorScheme, variables: applied.variables });
        for (var j = 0; j < themeListeners.length; j += 1) {
          themeListeners[j](themeInfo);
        }
        emitCustom('phytory:init', snap);
        emitCustom('phytory:theme', themeInfo);
        return;
      }

      if (msg.type === 'phytory:theme-changed') {
        if (state.panelId && typeof msg.panelId === 'string' && msg.panelId && msg.panelId !== state.panelId) {
          return;
        }
        var nextApplied = applyThemeToDocument(msg.theme, msg.themeTokens);
        var nextInfo = Object.freeze({ theme: nextApplied.theme, colorScheme: nextApplied.colorScheme, variables: nextApplied.variables });
        for (var k = 0; k < themeListeners.length; k += 1) {
          themeListeners[k](nextInfo);
        }
        emitCustom('phytory:theme', nextInfo);
        return;
      }

      if (msg.type === 'phytory:stage-action') {
        if (state.panelId && typeof msg.panelId === 'string' && msg.panelId && msg.panelId !== state.panelId) {
          return;
        }
        var actionDetail = Object.freeze({
          action: msg.action,
          params: msg.params || {},
          readOnly: true
        });
        for (var m = 0; m < stageActionListeners.length; m += 1) {
          stageActionListeners[m](actionDetail);
        }
        emitCustom('phytory:stage-action', actionDetail);
        return;
      }

      if (msg.type === 'phytory:export-image-result') {
        var exportDetail = Object.freeze({
          ok: Boolean(msg.ok),
          filename: msg.filename || '',
          error: msg.error
        });
        for (var n = 0; n < exportListeners.length; n += 1) {
          exportListeners[n](exportDetail);
        }
        emitCustom('phytory:export-image-result', exportDetail);
      }
    });
  }

  function subscribe(list, fn) {
    if (typeof fn !== 'function') return function noop() {};
    list.push(fn);
    return function unsubscribe() {
      var idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    };
  }

  var bridge = Object.freeze({
    version: '1.0.0',
    readOnly: true,
    getState: snapshotState,
    getThemeTokens: function getThemeTokens(themeId) {
      return resolveThemeEntry(themeId || state.theme, null);
    },
    resolveWorkspaceAsset: function resolveWorkspaceAsset(relPath) {
      return joinConfinedBase(state.assetBases.workspace, relPath);
    },
    resolveArtifactAsset: function resolveArtifactAsset(relPath) {
      return joinConfinedBase(state.assetBases.artifact, relPath);
    },
    onInit: function onInit(fn) {
      var off = subscribe(initListeners, fn);
      if (state.initialized && typeof fn === 'function') {
        fn(snapshotState());
      }
      return off;
    },
    onThemeChange: function onThemeChange(fn) {
      return subscribe(themeListeners, fn);
    },
    onStageAction: function onStageAction(fn) {
      return subscribe(stageActionListeners, fn);
    },
    onExportImageResult: function onExportImageResult(fn) {
      return subscribe(exportListeners, fn);
    },
    citeEntity: function citeEntity(input) {
      if (!input || typeof input !== 'object' || !state.panelId) return false;
      var citation = {
        title: String(input.title || '').trim(),
        summary: String(input.summary || '').trim()
      };
      if (!citation.title || !citation.summary) return false;
      if (input.entityId !== undefined && input.entityId !== null) citation.entityId = String(input.entityId).trim();
      if (input.entityLabel !== undefined && input.entityLabel !== null) citation.entityLabel = String(input.entityLabel).trim();
      if (input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields)) citation.fields = input.fields;
      var message = {
        type: 'phytory:stage-cite',
        panelId: state.panelId,
        citation: citation,
        readOnly: true
      };
      if (typeof input.draftPrompt === 'string' && input.draftPrompt.trim()) {
        message.draftPrompt = input.draftPrompt.trim();
      }
      return postToHost(message);
    },
    prefillFollowup: function prefillFollowup(draftPrompt) {
      var text = typeof draftPrompt === 'string'
        ? draftPrompt.trim()
        : (draftPrompt && typeof draftPrompt === 'object' && typeof draftPrompt.draftPrompt === 'string'
            ? draftPrompt.draftPrompt.trim()
            : '');
      if (!text || !state.panelId) return false;
      return postToHost({
        type: 'phytory:stage-prefill',
        panelId: state.panelId,
        draftPrompt: text,
        readOnly: true
      });
    },
    dispatchStageAction: function dispatchStageAction(stageAction) {
      if (!stageAction || typeof stageAction !== 'object' || Array.isArray(stageAction) || !state.panelId) {
        return false;
      }
      if (typeof stageAction.action === 'string' && stageAction.action.trim()) {
        return postToHost({
          type: 'phytory:stage-action-request',
          panelId: state.panelId,
          stageAction: Object.assign({}, stageAction, { readOnly: true }),
          readOnly: true
        });
      }
      if (stageAction.focusEntity !== undefined || stageAction.sharedFilters !== undefined) {
        var selectMsg = {
          type: 'phytory:stage-select',
          panelId: state.panelId,
          readOnly: true
        };
        if (stageAction.focusEntity !== undefined) selectMsg.focusEntity = stageAction.focusEntity;
        if (stageAction.sharedFilters !== undefined) selectMsg.sharedFilters = stageAction.sharedFilters;
        return postToHost(selectMsg);
      }
      return false;
    },
    requestPresentationMode: function requestPresentationMode(active, notice) {
      if (!state.panelId) return false;
      var msg = {
        type: 'phytory:stage-presentation',
        panelId: state.panelId,
        active: active !== false,
        readOnly: true
      };
      if (typeof notice === 'string' && notice.trim()) {
        msg.notice = notice.trim();
      }
      return postToHost(msg);
    },
    exportPng: function exportPng(filename, dataUrl) {
      if (!state.panelId || typeof filename !== 'string' || typeof dataUrl !== 'string') return false;
      return postToHost({
        type: 'phytory:stage-export-image',
        panelId: state.panelId,
        filename: filename.trim(),
        mimeType: 'image/png',
        dataUrl: dataUrl,
        readOnly: true
      });
    }
  });

  global.PhytoryArtifactBridge = bridge;
  postToHost({
    type: 'phytory:panel-ready',
    readOnly: true
  });
})(typeof window !== 'undefined' ? window : globalThis);
`;
}

const RUNTIME_ASSET_SOURCES = Object.freeze({
  [GENERATIVE_ARTIFACT_BRIDGE_FILENAME]: buildPhytoryArtifactBridgeScript(),
  [GENERATIVE_ARTIFACT_BASE_CSS_FILENAME]: buildPhytoryArtifactBaseCss(),
});

export function getConfinedRuntimeAssetSource(assetName) {
  if (typeof assetName !== 'string' || !Object.hasOwn(RUNTIME_ASSET_SOURCES, assetName)) {
    return null;
  }
  return RUNTIME_ASSET_SOURCES[assetName];
}
