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
  extractRawUrlPathname,
  normalizeConfinedArtifactId,
  normalizeConfinedWorkspaceId,
  parseConfinedAssetPathname,
} from './confined-asset-contract.mjs';
import {
  MAX_ISOLATED_PANEL_MESSAGE_BYTES,
  REPORT_ID_RE,
  VIEW_SLUG_RE,
  cleanShortString,
  containsUnsafeHtmlOrScript,
  hasUnsafeTree,
  isPlainObject,
  utf8ByteLength,
} from './report-stage/constants.mjs';
import { validateStageAction } from './report-stage/actions-and-bridge.mjs';
import { normalizeReportStageCard } from './report-stage/blocks-and-cards.mjs';

export const PHYTORY_ARTIFACT_FENCE_LANG = 'phytory-artifact';
export const GENERATIVE_ARTIFACT_SCHEMA_VERSION = 'generative-artifact/1';
export const GENERATIVE_ARTIFACT_EXTENSION_TYPE = 'phytory.generative-artifact';

export const SESSION_SANDBOX_WORKSPACE_PREFIX = '__session__:';
export const GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID = '__runtime__';
export const GENERATIVE_ARTIFACT_BRIDGE_FILENAME = 'phytory-artifact-bridge.js';
export const GENERATIVE_ARTIFACT_BASE_CSS_FILENAME = 'phytory-artifact-base.css';
export const GENERATIVE_ARTIFACT_OFFLINE_VIZ_FILENAME = 'phytory-offline-viz.js';
export const GENERATIVE_ARTIFACT_BRIDGE_ROUTE = `${CONFINED_ASSET_ROUTE_PREFIX}${GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID}/${GENERATIVE_ARTIFACT_BRIDGE_FILENAME}`;
export const GENERATIVE_ARTIFACT_BASE_CSS_ROUTE = `${CONFINED_ASSET_ROUTE_PREFIX}${GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID}/${GENERATIVE_ARTIFACT_BASE_CSS_FILENAME}`;
export const GENERATIVE_ARTIFACT_OFFLINE_VIZ_ROUTE = `${CONFINED_ASSET_ROUTE_PREFIX}${GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID}/${GENERATIVE_ARTIFACT_OFFLINE_VIZ_FILENAME}`;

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

/**
 * Canonical `ReportStageCard` builder for Route B File-Backed Offline Generative Micro-App Artifacts,
 * shared identically by host `/list` hydration (`workspace-reports.mjs`) and browser projection
 * (`session-stage-store.ts` / `generative-artifacts-client.ts`).
 */
export function buildReportStageCardFromArtifact(params = {}) {
  if (!isPlainObject(params)) return null;
  const cleanArtifactId = normalizeConfinedArtifactId(
    typeof params.artifactId === 'string' ? params.artifactId.trim() : params.artifactId,
  );
  if (!cleanArtifactId || RESERVED_NON_MICROAPP_SET.has(cleanArtifactId.toLowerCase())) {
    return null;
  }

  const resolvedScope = typeof params.scopeId === 'string' && params.scopeId.trim()
    ? resolveArtifactScopeId({ workspaceId: params.scopeId.trim(), sessionId: params.sessionId ?? null })
    : resolveArtifactScopeId({ workspaceId: params.workspaceId ?? null, sessionId: params.sessionId ?? null });

  const cleanEntry = normalizeArtifactEntryPath(params.entry) || 'index.html';

  const rawViewCandidate = typeof params.viewId === 'string' && params.viewId.trim()
    ? params.viewId.trim()
    : `artifact-${cleanArtifactId}`;
  const cleanViewId = (!rawViewCandidate.includes('..') && VIEW_SLUG_RE.test(rawViewCandidate))
    ? rawViewCandidate
    : rawViewCandidate
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
  if (!cleanViewId || !VIEW_SLUG_RE.test(cleanViewId)) {
    return null;
  }

  const cleanCardId = typeof params.id === 'string' && params.id.trim() && REPORT_ID_RE.test(params.id.trim())
    ? params.id.trim()
    : cleanViewId;

  const cleanTitle = (typeof params.title === 'string' && params.title.trim())
    ? (cleanShortString(params.title, 160) ?? cleanArtifactId)
    : cleanArtifactId;
  const cleanSubtitle = typeof params.subtitle === 'string' && params.subtitle.trim()
    ? cleanShortString(params.subtitle, 240)
    : null;
  const cleanDescription = typeof params.description === 'string' && params.description.trim()
    ? cleanShortString(params.description.trim().slice(0, 500), 500, { allowMultiline: true })
    : null;
  const cleanBadge = (typeof params.badge === 'string' && params.badge.trim()
    ? cleanShortString(params.badge, 64)
    : null) || '生成式微应用';
  const cleanSource = (typeof params.source === 'string' && params.source.trim()
    ? cleanShortString(params.source, 128)
    : null) || 'session_artifact';

  const effectiveRevision = (
    typeof params.revision === 'number'
    && Number.isInteger(params.revision)
    && params.revision >= 1
  )
    ? params.revision
    : 1;

  const entryUrl = buildGenerativeArtifactEntryUrl({
    scopeId: resolvedScope,
    artifactId: cleanArtifactId,
    entry: cleanEntry,
    revision: effectiveRevision,
  });
  if (!entryUrl) return null;

  const cleanArtifactPath = (typeof params.artifactPath === 'string' && params.artifactPath.trim())
    ? params.artifactPath.trim()
    : `.phytory/artifacts/${cleanArtifactId}/${cleanEntry}`;

  const summaryMarkdown = cleanDescription
    || cleanSubtitle
    || `离线生成式微应用：\`${cleanArtifactId}/${cleanEntry}\``;

  const cleanSavedHash = typeof params.savedHash === 'string' && params.savedHash.trim()
    ? cleanShortString(params.savedHash, 128)
    : null;
  const cleanSavedAt = typeof params.savedAt === 'string' && params.savedAt.trim()
    ? cleanShortString(params.savedAt, 64)
    : null;
  const cleanViewPath = typeof params.viewPath === 'string' && params.viewPath.trim()
    ? cleanShortString(params.viewPath, 240)
    : null;
  const cleanSessionId = typeof params.sessionId === 'string' && params.sessionId.trim()
    ? cleanShortString(params.sessionId, 128)
    : null;
  const hasSavedRevision = (
    typeof params.savedRevision === 'number'
    && Number.isInteger(params.savedRevision)
    && params.savedRevision >= 1
  );

  const payload = {
    schemaVersion: GENERATIVE_ARTIFACT_SCHEMA_VERSION,
    artifactId: cleanArtifactId,
    scopeId: resolvedScope,
    viewId: cleanViewId,
    title: cleanTitle,
    ...(cleanSubtitle ? { subtitle: cleanSubtitle } : {}),
    ...(cleanDescription ? { description: cleanDescription } : {}),
    entry: cleanEntry,
    revision: effectiveRevision,
    entryUrl,
    panelUrl: entryUrl,
    ...(cleanSavedHash ? { savedHash: cleanSavedHash } : {}),
  };

  const baseProvenance = isPlainObject(params.provenance) ? params.provenance : {};
  const provenance = {
    ...baseProvenance,
    generativeArtifact: true,
    artifactId: cleanArtifactId,
    scopeId: resolvedScope,
    viewId: cleanViewId,
    entry: cleanEntry,
    artifactPath: cleanArtifactPath,
    revision: effectiveRevision,
    panelUrl: entryUrl,
    entryUrl,
    ...(cleanViewPath ? { viewPath: cleanViewPath } : {}),
    ...(hasSavedRevision ? { savedRevision: params.savedRevision } : {}),
    ...(cleanSavedHash ? { savedHash: cleanSavedHash } : {}),
    ...(cleanSavedAt ? { savedAt: cleanSavedAt } : {}),
    ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
  };

  const cleanFingerprint = typeof params.fingerprint === 'string' && params.fingerprint.trim()
    ? params.fingerprint.trim().slice(0, 160)
    : `generative-artifact:${resolvedScope}:${cleanArtifactId}:rev-${effectiveRevision}`.slice(0, 160);

  return normalizeReportStageCard({
    id: cleanCardId,
    viewId: cleanViewId,
    kind: 'artifact',
    title: cleanTitle,
    ...(cleanSubtitle ? { subtitle: cleanSubtitle } : {}),
    ...(cleanDescription ? { description: cleanDescription } : {}),
    badge: cleanBadge,
    source: cleanSource,
    span: (typeof params.span === 'string' && params.span.trim()) ? params.span.trim() : 'full',
    ...(typeof params.stageViewId === 'string' && params.stageViewId.trim() ? { stageViewId: params.stageViewId.trim() } : {}),
    status: (typeof params.status === 'string' && params.status.trim()) ? params.status.trim() : 'ready',
    ...(typeof params.statusReason === 'string' && params.statusReason.trim() ? { statusReason: params.statusReason.trim() } : {}),
    pinned: params.pinned === true,
    stale: params.stale === true,
    fingerprint: cleanFingerprint,
    isolatedPanelUrl: entryUrl,
    blocks: [
      {
        id: 'artifact-1',
        kind: 'extension',
        extensionType: GENERATIVE_ARTIFACT_EXTENSION_TYPE,
        title: cleanTitle,
        markdown: summaryMarkdown,
        payload,
      },
    ],
    provenance,
    ...(params.updatedAt !== undefined && params.updatedAt !== null ? { updatedAt: params.updatedAt } : {}),
  });
}

export function extractGenerativeArtifactRefFromPayload(rawPayload) {
  if (!isPlainObject(rawPayload)) return null;
  const artifactId = normalizeConfinedArtifactId(
    typeof rawPayload.artifactId === 'string' ? rawPayload.artifactId.trim() : '',
  );
  const scopeId = typeof rawPayload.scopeId === 'string' && rawPayload.scopeId.trim()
    ? rawPayload.scopeId.trim()
    : '';
  if (!artifactId || !scopeId || RESERVED_NON_MICROAPP_SET.has(artifactId.toLowerCase())) {
    return null;
  }
  const entry = normalizeArtifactEntryPath(rawPayload.entry) || 'index.html';
  const viewId = typeof rawPayload.viewId === 'string' && rawPayload.viewId.trim()
    ? rawPayload.viewId.trim()
    : `artifact-${artifactId}`;
  const title = typeof rawPayload.title === 'string' && rawPayload.title.trim()
    ? rawPayload.title.trim()
    : artifactId;
  const revision = typeof rawPayload.revision === 'number' && Number.isFinite(rawPayload.revision)
    ? rawPayload.revision
    : undefined;

  return {
    artifactId,
    scopeId,
    viewId,
    title,
    ...(typeof rawPayload.subtitle === 'string' && rawPayload.subtitle.trim()
      ? { subtitle: rawPayload.subtitle.trim() }
      : {}),
    ...(typeof rawPayload.description === 'string' && rawPayload.description.trim()
      ? { description: rawPayload.description.trim() }
      : {}),
    entry,
    ...(revision !== undefined ? { revision } : {}),
    isSessionSandbox: isSessionArtifactScopeId(scopeId),
  };
}

export function extractGenerativeArtifactRefFromCard(card) {
  if (!isPlainObject(card)) return null;

  const prov = isPlainObject(card.provenance) ? card.provenance : null;
  if (prov?.generativeArtifact === true) {
    const fromProv = extractGenerativeArtifactRefFromPayload({
      ...prov,
      title: card.title,
      subtitle: card.subtitle,
      description: card.description,
    });
    if (fromProv) return fromProv;
  }

  if (Array.isArray(card.blocks)) {
    for (const block of card.blocks) {
      if (isPlainObject(block) && block.kind === 'extension' && block.extensionType === GENERATIVE_ARTIFACT_EXTENSION_TYPE) {
        const fromBlock = extractGenerativeArtifactRefFromPayload(block.payload);
        if (fromBlock) return fromBlock;
      }
    }
  }

  if (typeof card.isolatedPanelUrl === 'string' && card.isolatedPanelUrl.trim()) {
    const pathname = extractRawUrlPathname(card.isolatedPanelUrl);
    if (pathname) {
      const parsed = parseConfinedAssetPathname(pathname);
      if (parsed.ok && parsed.kind === 'workspace-artifact') {
        const entry = parsed.segments.slice(3).join('/') || 'index.html';
        let rev;
        const qIdx = card.isolatedPanelUrl.indexOf('?');
        if (qIdx >= 0) {
          const sp = new URLSearchParams(card.isolatedPanelUrl.slice(qIdx + 1));
          const rawRev = Number(sp.get('rev'));
          if (Number.isInteger(rawRev) && rawRev > 0) rev = rawRev;
        }
        return {
          artifactId: parsed.artifactId,
          scopeId: parsed.workspaceId,
          viewId: typeof card.viewId === 'string' && card.viewId.trim()
            ? card.viewId.trim()
            : String(card.id ?? `artifact-${parsed.artifactId}`),
          title: typeof card.title === 'string' && card.title.trim() ? card.title.trim() : parsed.artifactId,
          ...(typeof card.subtitle === 'string' && card.subtitle.trim() ? { subtitle: card.subtitle.trim() } : {}),
          ...(typeof card.description === 'string' && card.description.trim() ? { description: card.description.trim() } : {}),
          entry,
          ...(rev !== undefined ? { revision: rev } : {}),
          isSessionSandbox: isSessionArtifactScopeId(parsed.workspaceId),
        };
      }
    }
  }

  return null;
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
  const entriesByKey = new Map();

  for (const rawPath of rawPaths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    const posix = rawPath.trim().replace(/\\/g, '/');
    const marker = '.phytory/artifacts/';
    const idx = posix.lastIndexOf(marker);
    if (idx < 0) continue;
    if (idx > 0 && posix[idx - 1] !== '/') continue;

    let scopeId = null;
    let sessionId = null;
    if (idx > 1) {
      const prefix = posix.slice(0, idx - 1);
      const sandboxMatch = /(?:^|\/)generative-session-sandboxes\/([^/]+)$/.exec(prefix);
      if (sandboxMatch) {
        const candidateScope = `${SESSION_SANDBOX_WORKSPACE_PREFIX}${sandboxMatch[1]}`;
        const parsedSession = parseSessionArtifactScopeId(candidateScope);
        if (parsedSession) {
          scopeId = candidateScope;
          sessionId = parsedSession.sessionId;
        }
      }
    }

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
    const key = `${scopeId ?? ''}::${artifactId}`;
    let entry = entriesByKey.get(key);
    if (!entry) {
      entry = {
        artifactId,
        scopeId,
        sessionId,
        files: new Set(),
      };
      entriesByKey.set(key, entry);
    }
    entry.files.add(relFile);
  }

  return [...entriesByKey.values()].map((entry) => ({
    artifactId: entry.artifactId,
    files: [...entry.files],
    ...(entry.scopeId ? { scopeId: entry.scopeId, sessionId: entry.sessionId } : {}),
  }));
}

// ── Outer Host-Chrome & Offline Hygiene Inspector ────────────────────────────

const EXTERNAL_ASSET_TAG_RE = /<(?:script|link|img|iframe|audio|video|source)\b[^>]*\b(?:src|href)\s*=\s*["']?(https?:\/\/(?!127\.0\.0\.1(?::|\/|$)|localhost(?::|\/|$)|\[::1\](?::|\/|$))[^"'\s>]+|wss?:\/\/[^"'\s>]+)/gi;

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

export const GENERATIVE_ARTIFACT_READ_ASSET_TYPE = 'phytory:stage-read-asset';
export const GENERATIVE_ARTIFACT_READ_ASSET_RESULT_TYPE = 'phytory:stage-read-asset-result';
export const MAX_BRIDGE_READ_ASSET_BYTES = 16 * 1024 * 1024;
const ASSET_READ_REQ_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * Fail-closed validator for `phytory:stage-read-asset` read-only workspace asset requests
 * mediated over `postMessage` when micro-app artifacts execute under `connect-src 'none'`.
 */
export function validateGenerativeArtifactReadAssetRequest(rawMessage, options = {}) {
  if (!isPlainObject(rawMessage)) {
    return { ok: false, error: 'Asset read request must be a plain object' };
  }
  if (hasUnsafeTree(rawMessage, { maxDepth: 6, maxNodes: 200, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Asset read request contains forbidden keys or unsafe structure' };
  }
  if (
    rawMessage.readOnly === false
    || rawMessage.read_only === false
    || rawMessage.writesTruth === true
    || rawMessage.writesLedger === true
    || rawMessage.mutatesWorkspace === true
    || rawMessage.autoSend === true
  ) {
    return { ok: false, error: 'Asset read requests are strictly read-only' };
  }
  for (const key of Object.keys(rawMessage)) {
    if (!['type', 'panelId', 'requestId', 'relPath', 'scope', 'readOnly'].includes(key)) {
      return { ok: false, error: `phytory:stage-read-asset contains unsupported field "${key}"` };
    }
  }
  if (rawMessage.type !== GENERATIVE_ARTIFACT_READ_ASSET_TYPE) {
    return { ok: false, error: `Unsupported asset read type "${String(rawMessage.type)}"` };
  }
  const panelId = typeof rawMessage.panelId === 'string' ? rawMessage.panelId.trim() : '';
  if (!panelId || panelId.length > 128 || !REPORT_ID_RE.test(panelId)) {
    return { ok: false, error: 'phytory:stage-read-asset requires a valid panelId' };
  }
  if (
    typeof options?.expectedPanelId === 'string'
    && options.expectedPanelId.trim()
    && panelId !== options.expectedPanelId.trim()
  ) {
    return {
      ok: false,
      error: `phytory:stage-read-asset panelId "${panelId}" does not match expected "${options.expectedPanelId.trim()}"`,
    };
  }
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
    || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmedRel)
  ) {
    return { ok: false, error: 'phytory:stage-read-asset relPath must be a confined relative path' };
  }

  return {
    ok: true,
    request: {
      type: GENERATIVE_ARTIFACT_READ_ASSET_TYPE,
      panelId,
      requestId,
      relPath: trimmedRel,
      scope,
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
  var pendingAssetReads = Object.create(null);
  var assetReadCounter = 0;

  function decodeBase64Bytes(b64) {
    if (typeof b64 !== 'string' || !b64) return new Uint8Array(0);
    try {
      if (typeof global.atob === 'function') {
        var bin = global.atob(b64);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
        return arr;
      }
      if (typeof Buffer === 'function') {
        return new Uint8Array(Buffer.from(b64, 'base64'));
      }
    } catch (_err) {
      /* ignore malformed base64 */
    }
    return new Uint8Array(0);
  }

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
        return;
      }

      if (msg.type === 'phytory:stage-read-asset-result') {
        var rid = typeof msg.requestId === 'string' ? msg.requestId : '';
        var pending = rid && Object.prototype.hasOwnProperty.call(pendingAssetReads, rid)
          ? pendingAssetReads[rid]
          : null;
        if (!pending) return;
        delete pendingAssetReads[rid];
        if (pending.timer) {
          var clearFn = global.clearTimeout || (typeof clearTimeout === 'function' ? clearTimeout : null);
          if (clearFn) clearFn(pending.timer);
        }
        if (msg.ok) {
          var b64 = typeof msg.base64 === 'string' ? msg.base64 : '';
          var bytes = b64
            ? decodeBase64Bytes(b64)
            : (typeof msg.text === 'string' && typeof TextEncoder === 'function'
                ? new TextEncoder().encode(msg.text)
                : new Uint8Array(0));
          pending.resolve(Object.freeze({
            ok: true,
            status: typeof msg.status === 'number' ? msg.status : 200,
            mimeType: typeof msg.mimeType === 'string' ? msg.mimeType : 'application/octet-stream',
            text: typeof msg.text === 'string' ? msg.text : undefined,
            base64: b64 || undefined,
            bytes: bytes
          }));
        } else {
          pending.resolve(Object.freeze({
            ok: false,
            status: typeof msg.status === 'number' ? msg.status : 403,
            mimeType: '',
            error: typeof msg.error === 'string' ? msg.error : 'asset_read_failed'
          }));
        }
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
    readWorkspaceAsset: function readWorkspaceAsset(relPath, options) {
      return new Promise(function executeReadAsset(resolve) {
        if (typeof relPath !== 'string' || !relPath.trim()) {
          resolve(Object.freeze({ ok: false, status: 400, mimeType: '', error: 'invalid_rel_path' }));
          return;
        }
        var cleanRel = relPath.trim().replace(/^\\.\\//, '');
        var scope = options && options.scope === 'artifact' ? 'artifact' : 'workspace';
        var timeoutMs = options && typeof options.timeoutMs === 'number' && options.timeoutMs > 0
          ? Math.min(30000, options.timeoutMs)
          : 15000;

        function sendNow() {
          if (!state.panelId) {
            resolve(Object.freeze({ ok: false, status: 400, mimeType: '', error: 'panel_not_initialized' }));
            return;
          }
          assetReadCounter += 1;
          var requestId = 'asset-' + String(assetReadCounter);
          var setTimer = global.setTimeout || (typeof setTimeout === 'function' ? setTimeout : null);
          var timer = setTimer
            ? setTimer(function onReadTimeout() {
                if (Object.prototype.hasOwnProperty.call(pendingAssetReads, requestId)) {
                  delete pendingAssetReads[requestId];
                  resolve(Object.freeze({ ok: false, status: 408, mimeType: '', error: 'asset_read_timeout' }));
                }
              }, timeoutMs)
            : null;
          pendingAssetReads[requestId] = { resolve: resolve, timer: timer };
          var sent = postToHost({
            type: 'phytory:stage-read-asset',
            panelId: state.panelId,
            requestId: requestId,
            relPath: cleanRel,
            scope: scope,
            readOnly: true
          });
          if (!sent) {
            delete pendingAssetReads[requestId];
            if (timer) {
              var clearFn = global.clearTimeout || (typeof clearTimeout === 'function' ? clearTimeout : null);
              if (clearFn) clearFn(timer);
            }
            resolve(Object.freeze({ ok: false, status: 503, mimeType: '', error: 'host_bridge_unavailable' }));
          }
        }

        if (state.initialized && state.panelId) {
          sendNow();
        } else {
          var offInit = subscribe(initListeners, function onReadyForRead() {
            offInit();
            sendNow();
          });
        }
      });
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

/**
 * Generate the zero-dependency offline visualization helper served at
 * `/workspace-assets/__runtime__/phytory-offline-viz.js`.
 *
 * Provides Missing-is-Not-Zero CSV/TSV/OBJ parsing, `PhytoryArtifactBridge.readWorkspaceAsset`
 * data loading, 3-theme CSS token palette sync, 2D SVG/Canvas scientific plotting, and
 * interactive 3D wireframe/point-cloud orbit projection with zero external URLs.
 */
export function buildPhytoryOfflineVizScript() {
  return `'use strict';
(function initPhytoryOfflineViz(global) {
  if (!global || global.PhytoryOfflineViz) return;

  function toFiniteNumber(value) {
    if (value === null || value === undefined || typeof value === 'boolean') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') {
      var trimmed = value.trim();
      if (!trimmed || /^(?:na|n\\/a|nan|null|none|-|—)$/i.test(trimmed)) return null;
      var num = Number(trimmed);
      return Number.isFinite(num) ? num : null;
    }
    return null;
  }

  function coerceDelimitedCell(raw, quoted) {
    if (typeof raw !== 'string') return null;
    if (!quoted) {
      var trimmed = raw.trim();
      if (!trimmed || /^(?:na|n\\/a|nan|null|none)$/i.test(trimmed)) return null;
      if (/^(?:true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === 'true';
      if (/^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(trimmed)) {
        var num = Number(trimmed);
        if (Number.isFinite(num)) return num;
      }
      return trimmed;
    }
    return raw;
  }

  function parseDelimited(text, options) {
    var delim = (options && options.delimiter) || ',';
    if (typeof text !== 'string' || !text.trim()) return { columns: [], rows: [] };
    var records = [];
    var curRow = [];
    var curVal = '';
    var curQuoted = false;
    var inQuotes = false;
    for (var i = 0; i < text.length; i += 1) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < text.length && text[i + 1] === '"') {
            curVal += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          curVal += ch;
        }
        continue;
      }
      if (ch === '"' && curVal === '') {
        inQuotes = true;
        curQuoted = true;
        continue;
      }
      if (ch === delim) {
        curRow.push({ raw: curVal, quoted: curQuoted });
        curVal = '';
        curQuoted = false;
        continue;
      }
      if (ch === '\\r' || ch === '\\n') {
        if (ch === '\\r' && i + 1 < text.length && text[i + 1] === '\\n') i += 1;
        curRow.push({ raw: curVal, quoted: curQuoted });
        if (curRow.length > 1 || curRow[0].raw !== '' || curRow[0].quoted) {
          records.push(curRow);
        }
        curRow = [];
        curVal = '';
        curQuoted = false;
        continue;
      }
      curVal += ch;
    }
    if (curVal !== '' || curQuoted || curRow.length > 0) {
      curRow.push({ raw: curVal, quoted: curQuoted });
      records.push(curRow);
    }
    if (records.length === 0) return { columns: [], rows: [] };
    var columns = records[0].map(function mapHeader(c, idx) {
      var name = String(c.raw || '').trim();
      return name || ('col_' + String(idx + 1));
    });
    var rows = [];
    for (var r = 1; r < records.length; r += 1) {
      var cells = records[r];
      var obj = {};
      for (var cIdx = 0; cIdx < columns.length; cIdx += 1) {
        var cell = cells[cIdx];
        obj[columns[cIdx]] = cell ? coerceDelimitedCell(cell.raw, cell.quoted) : null;
      }
      rows.push(obj);
    }
    return { columns: columns, rows: rows };
  }

  function parseCsv(text) {
    return parseDelimited(text, { delimiter: ',' });
  }

  function parseTsv(text) {
    return parseDelimited(text, { delimiter: '\\t' });
  }

  function loadWorkspaceTable(relPath, options) {
    var bridge = global.PhytoryArtifactBridge;
    if (!bridge || typeof bridge.readWorkspaceAsset !== 'function') {
      return Promise.resolve({ ok: false, columns: [], rows: [], error: 'bridge_unavailable' });
    }
    return bridge.readWorkspaceAsset(relPath, options).then(function onAsset(res) {
      if (!res || !res.ok || typeof res.text !== 'string') {
        return { ok: false, columns: [], rows: [], error: (res && res.error) || 'asset_read_failed' };
      }
      var lower = String(relPath || '').toLowerCase();
      if (lower.endsWith('.json')) {
        try {
          var parsed = JSON.parse(res.text);
          var arr = Array.isArray(parsed)
            ? parsed
            : (parsed && typeof parsed === 'object' && Array.isArray(parsed.rows) ? parsed.rows : []);
          var cols = arr.length > 0 && arr[0] && typeof arr[0] === 'object' ? Object.keys(arr[0]) : [];
          return { ok: true, columns: cols, rows: arr };
        } catch (_err) {
          return { ok: false, columns: [], rows: [], error: 'invalid_json' };
        }
      }
      var table = lower.endsWith('.tsv') ? parseTsv(res.text) : parseCsv(res.text);
      return { ok: true, columns: table.columns, rows: table.rows };
    });
  }

  function parseObjGeometry(text) {
    var vertices = [];
    var faces = [];
    var edgeSet = Object.create(null);
    var edges = [];
    function addEdge(a, b) {
      if (a === b || a < 0 || b < 0) return;
      var lo = a < b ? a : b;
      var hi = a < b ? b : a;
      var key = String(lo) + ':' + String(hi);
      if (!edgeSet[key]) {
        edgeSet[key] = true;
        edges.push([lo, hi]);
      }
    }
    if (typeof text !== 'string') return { vertices: vertices, faces: faces, edges: edges };
    var lines = text.split(/\\r?\\n/);
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i].trim();
      if (!line || line[0] === '#') continue;
      var parts = line.split(/\\s+/);
      if (parts[0] === 'v' && parts.length >= 4) {
        var vx = toFiniteNumber(parts[1]);
        var vy = toFiniteNumber(parts[2]);
        var vz = toFiniteNumber(parts[3]);
        if (vx !== null && vy !== null && vz !== null) vertices.push([vx, vy, vz]);
      } else if (parts[0] === 'f' && parts.length >= 4) {
        var face = [];
        for (var j = 1; j < parts.length; j += 1) {
          var rawIdx = parseInt(parts[j].split('/')[0], 10);
          if (Number.isFinite(rawIdx) && rawIdx !== 0) {
            face.push(rawIdx > 0 ? rawIdx - 1 : vertices.length + rawIdx);
          }
        }
        if (face.length >= 3) {
          faces.push(face);
          for (var k = 0; k < face.length; k += 1) {
            addEdge(face[k], face[(k + 1) % face.length]);
          }
        }
      } else if (parts[0] === 'l' && parts.length >= 3) {
        for (var m = 1; m < parts.length - 1; m += 1) {
          var i1 = parseInt(parts[m], 10) - 1;
          var i2 = parseInt(parts[m + 1], 10) - 1;
          if (Number.isFinite(i1) && Number.isFinite(i2)) addEdge(i1, i2);
        }
      }
    }
    return { vertices: vertices, faces: faces, edges: edges };
  }

  function getPalette() {
    var bridge = global.PhytoryArtifactBridge;
    var entry = bridge && typeof bridge.getThemeTokens === 'function' ? bridge.getThemeTokens() : null;
    var vars = (entry && entry.variables) || {};
    var surface = vars['--wb-surface'] || '#faf9f6';
    var card = vars['--wb-card'] || '#ffffff';
    var ink = vars['--wb-ink'] || '#18181b';
    var inkMuted = vars['--wb-ink-muted'] || '#52525b';
    var line = vars['--wb-line'] || '#e4e2da';
    var lineStrong = vars['--wb-line-strong'] || '#cbc8bc';
    var accent = vars['--wb-accent'] || '#1f5e4b';
    var warm = vars['--wb-warm'] || '#9a5b13';
    var watch = vars['--wb-watch'] || '#a62626';
    var green = vars['--wb-green'] || accent;
    return {
      surface: surface,
      card: card,
      ink: ink,
      inkMuted: inkMuted,
      line: line,
      lineStrong: lineStrong,
      accent: accent,
      warm: warm,
      watch: watch,
      series: [accent, warm, watch, green, inkMuted]
    };
  }

  function projectOrbitPoint(point3, camera) {
    var px = Number(point3[0]) || 0;
    var py = Number(point3[1]) || 0;
    var pz = Number(point3[2]) || 0;
    var cam = camera || {};
    var yaw = typeof cam.yaw === 'number' ? cam.yaw : 0.65;
    var pitch = typeof cam.pitch === 'number' ? cam.pitch : 0.42;
    var distance = typeof cam.distance === 'number' && cam.distance > 0.2 ? cam.distance : 5;
    var width = typeof cam.width === 'number' && cam.width > 0 ? cam.width : 400;
    var height = typeof cam.height === 'number' && cam.height > 0 ? cam.height : 280;
    var fovScale = typeof cam.fovScale === 'number' && cam.fovScale > 0 ? cam.fovScale : Math.min(width, height) * 0.72;

    var cy = Math.cos(yaw);
    var sy = Math.sin(yaw);
    var cp = Math.cos(pitch);
    var sp = Math.sin(pitch);

    var x1 = px * cy - pz * sy;
    var z1 = px * sy + pz * cy;
    var y2 = py * cp - z1 * sp;
    var z2 = py * sp + z1 * cp;

    var denom = Math.max(0.25, distance + z2);
    var scale = fovScale / denom;
    return {
      x: width * 0.5 + x1 * scale,
      y: height * 0.5 - y2 * scale,
      z: z2,
      scale: scale
    };
  }

  function renderSvgPlot(container, config) {
    var doc = global.document || (typeof document !== 'undefined' ? document : null);
    if (!container || !doc || !config) return function noop() {};
    var cfg = config;
    function draw() {
      var pal = getPalette();
      var width = cfg.width || 440;
      var height = cfg.height || 240;
      var padL = 46;
      var padR = 18;
      var padT = 20;
      var padB = 34;
      var plotW = width - padL - padR;
      var plotH = height - padT - padB;
      var rows = Array.isArray(cfg.data) ? cfg.data : [];
      var xField = cfg.xField || 'x';
      var yField = cfg.yField || 'y';
      var mark = cfg.mark || 'scatter';
      var pts = [];
      for (var i = 0; i < rows.length; i += 1) {
        var xv = toFiniteNumber(rows[i][xField]);
        var yv = toFiniteNumber(rows[i][yField]);
        if (xv !== null && yv !== null) pts.push({ x: xv, y: yv });
      }
      var ns = 'http:' + '//www.w3.org/2000/svg';
      container.textContent = '';
      var svg = doc.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      svg.style.width = '100%';
      svg.style.height = 'auto';
      if (pts.length === 0) {
        container.appendChild(svg);
        return;
      }
      var minX = pts[0].x;
      var maxX = pts[0].x;
      var minY = mark === 'bar' ? Math.min(0, pts[0].y) : pts[0].y;
      var maxY = pts[0].y;
      for (var j = 1; j < pts.length; j += 1) {
        if (pts[j].x < minX) minX = pts[j].x;
        if (pts[j].x > maxX) maxX = pts[j].x;
        if (pts[j].y < minY) minY = pts[j].y;
        if (pts[j].y > maxY) maxY = pts[j].y;
      }
      var spanX = (maxX - minX) || 1;
      var spanY = (maxY - minY) || 1;
      function toX(v) { return padL + ((v - minX) / spanX) * plotW; }
      function toY(v) { return padT + plotH - ((v - minY) / spanY) * plotH; }

      var xAxis = doc.createElementNS(ns, 'line');
      xAxis.setAttribute('x1', String(padL));
      xAxis.setAttribute('y1', String(padT + plotH));
      xAxis.setAttribute('x2', String(width - padR));
      xAxis.setAttribute('y2', String(padT + plotH));
      xAxis.setAttribute('stroke', pal.lineStrong);
      svg.appendChild(xAxis);

      if (mark === 'line' && pts.length > 1) {
        var sorted = pts.slice().sort(function byX(a, b) { return a.x - b.x; });
        var poly = doc.createElementNS(ns, 'polyline');
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', pal.accent);
        poly.setAttribute('stroke-width', '2');
        poly.setAttribute('points', sorted.map(function fmt(p) {
          return toX(p.x).toFixed(1) + ',' + toY(p.y).toFixed(1);
        }).join(' '));
        svg.appendChild(poly);
      }
      for (var k = 0; k < pts.length; k += 1) {
        var c = doc.createElementNS(ns, 'circle');
        c.setAttribute('cx', toX(pts[k].x).toFixed(1));
        c.setAttribute('cy', toY(pts[k].y).toFixed(1));
        c.setAttribute('r', '3.5');
        c.setAttribute('fill', pal.accent);
        svg.appendChild(c);
      }
      container.appendChild(svg);
    }
    draw();
    var bridge = global.PhytoryArtifactBridge;
    return bridge && typeof bridge.onThemeChange === 'function' ? bridge.onThemeChange(draw) : function noop() {};
  }

  function renderCanvasField(canvas, config) {
    if (!canvas || typeof canvas.getContext !== 'function' || !config) return function noop() {};
    function draw() {
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      var pal = getPalette();
      var w = canvas.width || 400;
      var h = canvas.height || 260;
      var grid = Array.isArray(config.grid) ? config.grid : [];
      ctx.fillStyle = pal.surface;
      ctx.fillRect(0, 0, w, h);
      var rows = grid.length;
      var cols = rows > 0 && Array.isArray(grid[0]) ? grid[0].length : 0;
      if (rows === 0 || cols === 0) return;
      var minV = Infinity;
      var maxV = -Infinity;
      for (var r = 0; r < rows; r += 1) {
        for (var c = 0; c < cols; c += 1) {
          var v = toFiniteNumber(grid[r][c]);
          if (v !== null) {
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
        }
      }
      if (!Number.isFinite(minV) || !Number.isFinite(maxV)) return;
      var span = (maxV - minV) || 1;
      var cw = w / cols;
      var ch = h / rows;
      for (var r2 = 0; r2 < rows; r2 += 1) {
        for (var c2 = 0; c2 < cols; c2 += 1) {
          var val = toFiniteNumber(grid[r2][c2]);
          if (val === null) continue;
          var alpha = Math.max(0.08, Math.min(0.95, 0.1 + ((val - minV) / span) * 0.85));
          ctx.fillStyle = pal.accent;
          ctx.globalAlpha = alpha;
          ctx.fillRect(c2 * cw, r2 * ch, Math.ceil(cw), Math.ceil(ch));
        }
      }
      ctx.globalAlpha = 1;
    }
    draw();
    var bridge = global.PhytoryArtifactBridge;
    return bridge && typeof bridge.onThemeChange === 'function' ? bridge.onThemeChange(draw) : function noop() {};
  }

  function createOrbitViewport(canvas, config) {
    var state = {
      geometry: (config && config.geometry) || { vertices: [], edges: [], faces: [] },
      yaw: (config && typeof config.yaw === 'number') ? config.yaw : 0.65,
      pitch: (config && typeof config.pitch === 'number') ? config.pitch : 0.42,
      distance: (config && typeof config.distance === 'number') ? config.distance : 5,
      dragging: false,
      lastX: 0,
      lastY: 0
    };
    function render() {
      if (!canvas || typeof canvas.getContext !== 'function') return;
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      var pal = getPalette();
      var w = canvas.width || 400;
      var h = canvas.height || 280;
      ctx.clearRect(0, 0, w, h);
      var verts = state.geometry.vertices || [];
      var projected = new Array(verts.length);
      for (var i = 0; i < verts.length; i += 1) {
        projected[i] = projectOrbitPoint(verts[i], {
          yaw: state.yaw,
          pitch: state.pitch,
          distance: state.distance,
          width: w,
          height: h
        });
      }
      var edges = state.geometry.edges || [];
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (var e = 0; e < edges.length; e += 1) {
        var p1 = projected[edges[e][0]];
        var p2 = projected[edges[e][1]];
        if (p1 && p2) {
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
        }
      }
      ctx.stroke();
      if (edges.length === 0) {
        ctx.fillStyle = pal.accent;
        for (var p = 0; p < projected.length; p += 1) {
          ctx.beginPath();
          ctx.arc(projected[p].x, projected[p].y, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    var offTheme = (global.PhytoryArtifactBridge && typeof global.PhytoryArtifactBridge.onThemeChange === 'function')
      ? global.PhytoryArtifactBridge.onThemeChange(render)
      : function noop() {};
    render();
    return Object.freeze({
      render: render,
      setGeometry: function setGeometry(nextGeom) {
        state.geometry = nextGeom || { vertices: [], edges: [], faces: [] };
        render();
      },
      setCamera: function setCamera(patch) {
        if (patch && typeof patch.yaw === 'number') state.yaw = patch.yaw;
        if (patch && typeof patch.pitch === 'number') state.pitch = patch.pitch;
        if (patch && typeof patch.distance === 'number') state.distance = Math.max(0.5, patch.distance);
        render();
      },
      destroy: function destroy() {
        offTheme();
      }
    });
  }

  global.PhytoryOfflineViz = Object.freeze({
    version: '1.0.0',
    toFiniteNumber: toFiniteNumber,
    parseDelimited: parseDelimited,
    parseCsv: parseCsv,
    parseTsv: parseTsv,
    loadWorkspaceTable: loadWorkspaceTable,
    parseObjGeometry: parseObjGeometry,
    getPalette: getPalette,
    projectOrbitPoint: projectOrbitPoint,
    renderSvgPlot: renderSvgPlot,
    renderCanvasField: renderCanvasField,
    createOrbitViewport: createOrbitViewport
  });
})(typeof window !== 'undefined' ? window : globalThis);
`;
}

const RUNTIME_ASSET_SOURCES = Object.freeze({
  [GENERATIVE_ARTIFACT_BRIDGE_FILENAME]: buildPhytoryArtifactBridgeScript(),
  [GENERATIVE_ARTIFACT_BASE_CSS_FILENAME]: buildPhytoryArtifactBaseCss(),
  [GENERATIVE_ARTIFACT_OFFLINE_VIZ_FILENAME]: buildPhytoryOfflineVizScript(),
});

export function getConfinedRuntimeAssetSource(assetName) {
  if (typeof assetName !== 'string' || !Object.hasOwn(RUNTIME_ASSET_SOURCES, assetName)) {
    return null;
  }
  return RUNTIME_ASSET_SOURCES[assetName];
}
