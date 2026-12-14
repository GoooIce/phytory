/**
 * Typed HTTP client, revision hot-reload pub/sub store, and `ReportStageCard` projection
 * helpers for Route B File-Backed Offline Generative Micro-App Artifacts (ADR-0034, Ticket #250).
 */
import {
  GENERATIVE_ARTIFACT_EXTENSION_TYPE,
  buildGenerativeArtifactEntryUrl,
  extractArtifactTouchesFromPaths,
  isSessionArtifactScopeId,
  normalizeArtifactEntryPath,
  resolveArtifactScopeId,
  type ArtifactHygieneReport,
  type GenerativeArtifactMetadata,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  extractRawUrlPathname,
  normalizeConfinedArtifactId,
  parseConfinedAssetPathname,
} from '../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  normalizeReportStageCard,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';

export const GENERATIVE_ARTIFACTS_LIST_PATH = '/api/workbench/generative-artifacts/list';
export const GENERATIVE_ARTIFACTS_INSPECT_PATH = '/api/workbench/generative-artifacts/inspect';
export const GENERATIVE_ARTIFACTS_ROLLBACK_PATH = '/api/workbench/generative-artifacts/rollback';
export const GENERATIVE_ARTIFACTS_SAVE_VIEW_PATH = '/api/workbench/generative-artifacts/save-view';

export interface GenerativeArtifactFileEntry {
  path: string;
  size: number;
  mimeType: string;
  isText: boolean;
  content?: string;
}

export interface GenerativeArtifactRevisionEntry {
  revision: number;
  hash: string;
  createdAt: string;
  files: Array<{ path: string; size: number }>;
  restoredFromRevision?: number;
}

export interface GenerativeArtifactInspection {
  schemaVersion: 'generative-artifact/1';
  artifactId: string;
  viewId: string;
  title: string;
  subtitle?: string;
  badge?: string;
  entry: string;
  description?: string;
  scopeId: string;
  isSessionSandbox: boolean;
  entryUrl: string | null;
  revision: number;
  hash: string;
  updatedAt: string;
  hygiene: ArtifactHygieneReport;
  revisions: GenerativeArtifactRevisionEntry[];
  files: GenerativeArtifactFileEntry[];
}

export interface GenerativeArtifactCardRef {
  artifactId: string;
  scopeId: string;
  viewId: string;
  title: string;
  subtitle?: string;
  description?: string;
  entry: string;
  revision?: number;
  isSessionSandbox: boolean;
}

// ── In-memory revision pub/sub for instant turn-end & rollback hot-reload ────

type RevisionListener = (revisionOrNonce: number) => void;
const revisionListeners = new Map<string, Set<RevisionListener>>();
const latestRevisionMap = new Map<string, number>();
let syntheticBumpCounter = 1000;

function artifactChannelKey(scopeId: string, artifactId: string): string {
  return `${scopeId}::${artifactId}`;
}

export function subscribeGenerativeArtifactRevision(
  scopeId: string,
  artifactId: string,
  listener: RevisionListener,
): () => void {
  const key = artifactChannelKey(scopeId, artifactId);
  let bucket = revisionListeners.get(key);
  if (!bucket) {
    bucket = new Set();
    revisionListeners.set(key, bucket);
  }
  bucket.add(listener);
  return () => {
    const current = revisionListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) revisionListeners.delete(key);
  };
}

export function notifyGenerativeArtifactRevision(
  scopeId: string,
  artifactId: string,
  revision?: number,
): number {
  const key = artifactChannelKey(scopeId, artifactId);
  const nextVal = typeof revision === 'number' && Number.isFinite(revision) && revision > 0
    ? revision
    : (syntheticBumpCounter += 1);
  latestRevisionMap.set(key, nextVal);
  const bucket = revisionListeners.get(key);
  if (bucket) {
    for (const fn of [...bucket]) {
      fn(nextVal);
    }
  }
  return nextVal;
}

export function getKnownGenerativeArtifactRevision(
  scopeId: string,
  artifactId: string,
): number | undefined {
  return latestRevisionMap.get(artifactChannelKey(scopeId, artifactId));
}

// ── Host HTTP API Helpers ────────────────────────────────────────────────────

function buildSameOriginUrl(pathname: string, params?: Record<string, string | null | undefined>): string | null {
  const origin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
    ? window.location.origin
    : null;
  if (!origin) return null;
  const url = new URL(pathname, origin);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (typeof v === 'string' && v.trim()) {
        url.searchParams.set(k, v.trim());
      }
    }
  }
  return url.toString();
}

export async function fetchGenerativeArtifactInspection(
  params: {
    workspaceId?: string | null;
    sessionId?: string | null;
    scopeId?: string | null;
    artifactId: string;
    includeSource?: boolean;
  },
  fetchFn: typeof fetch | undefined = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined,
): Promise<{ ok: true; artifact: GenerativeArtifactInspection } | { ok: false; error: string }> {
  if (!fetchFn) {
    return { ok: false, error: 'Fetch API unavailable' };
  }
  const url = buildSameOriginUrl(GENERATIVE_ARTIFACTS_INSPECT_PATH, {
    workspaceId: params.workspaceId ?? undefined,
    sessionId: params.sessionId ?? undefined,
    scopeId: params.scopeId ?? undefined,
    artifactId: params.artifactId,
    includeSource: params.includeSource === false ? '0' : '1',
  });
  if (!url) return { ok: false, error: 'Host origin unavailable' };

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !json || json.ok !== true || !json.artifact || typeof json.artifact !== 'object') {
      return {
        ok: false,
        error: (typeof json?.error === 'string' && json.error) || `HTTP ${res.status}`,
      };
    }
    const artifact = json.artifact as GenerativeArtifactInspection;
    return { ok: true, artifact };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function listGenerativeArtifacts(
  params: {
    workspaceId?: string | null;
    sessionId?: string | null;
    scopeId?: string | null;
  },
  fetchFn: typeof fetch | undefined = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined,
): Promise<{ ok: true; scopeId: string; artifacts: GenerativeArtifactInspection[] } | { ok: false; error: string }> {
  if (!fetchFn) return { ok: false, error: 'Fetch API unavailable' };
  const url = buildSameOriginUrl(GENERATIVE_ARTIFACTS_LIST_PATH, {
    workspaceId: params.workspaceId ?? undefined,
    sessionId: params.sessionId ?? undefined,
    scopeId: params.scopeId ?? undefined,
  });
  if (!url) return { ok: false, error: 'Host origin unavailable' };

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !json || json.ok !== true || !Array.isArray(json.artifacts)) {
      return {
        ok: false,
        error: (typeof json?.error === 'string' && json.error) || `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      scopeId: typeof json.scopeId === 'string' ? json.scopeId : resolveArtifactScopeId(params),
      artifacts: json.artifacts as GenerativeArtifactInspection[],
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function rollbackGenerativeArtifact(
  params: {
    workspaceId?: string | null;
    sessionId?: string | null;
    scopeId?: string | null;
    artifactId: string;
    targetRevision?: number;
  },
  fetchFn: typeof fetch | undefined = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined,
): Promise<{ ok: true; restoredFromRevision: number; artifact: GenerativeArtifactInspection } | { ok: false; error: string }> {
  if (!fetchFn) return { ok: false, error: 'Fetch API unavailable' };
  const url = buildSameOriginUrl(GENERATIVE_ARTIFACTS_ROLLBACK_PATH);
  if (!url) return { ok: false, error: 'Host origin unavailable' };

  try {
    const res = await fetchFn(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        workspaceId: params.workspaceId ?? undefined,
        sessionId: params.sessionId ?? undefined,
        scopeId: params.scopeId ?? undefined,
        artifactId: params.artifactId,
        ...(params.targetRevision !== undefined ? { targetRevision: params.targetRevision } : {}),
      }),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !json || json.ok !== true || !json.artifact || typeof json.artifact !== 'object') {
      return {
        ok: false,
        error: (typeof json?.error === 'string' && json.error) || `HTTP ${res.status}`,
      };
    }
    const artifact = json.artifact as GenerativeArtifactInspection;
    notifyGenerativeArtifactRevision(artifact.scopeId, artifact.artifactId, artifact.revision);
    return {
      ok: true,
      restoredFromRevision: Number(json.restoredFromRevision ?? artifact.revision),
      artifact,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function saveGenerativeArtifactView(
  params: {
    workspaceId: string;
    artifactId: string;
    viewId?: string;
    title?: string;
    description?: string;
  },
  fetchFn: typeof fetch | undefined = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined,
): Promise<{ ok: true; viewId: string; relativePath: string } | { ok: false; error: string }> {
  if (!fetchFn) return { ok: false, error: 'Fetch API unavailable' };
  const url = buildSameOriginUrl(GENERATIVE_ARTIFACTS_SAVE_VIEW_PATH);
  if (!url) return { ok: false, error: 'Host origin unavailable' };

  try {
    const res = await fetchFn(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(params),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !json || json.ok !== true) {
      return {
        ok: false,
        error: (typeof json?.error === 'string' && json.error) || `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      viewId: typeof json.viewId === 'string' ? json.viewId : params.viewId ?? params.artifactId,
      relativePath: typeof json.relativePath === 'string' ? json.relativePath : '.phytory/views/',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ── ReportStageCard & Canvas Composed View Projection Helpers ────────────────

export function buildReportStageCardFromArtifact(params: {
  scopeId?: string | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  artifactId: string;
  viewId?: string | null;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  badge?: string | null;
  entry?: string | null;
  revision?: number | null;
  pinned?: boolean;
}): ReportStageCard | null {
  const cleanArtifactId = normalizeConfinedArtifactId(params.artifactId);
  if (!cleanArtifactId) return null;
  const resolvedScope = typeof params.scopeId === 'string' && params.scopeId.trim()
    ? resolveArtifactScopeId({ workspaceId: params.scopeId.trim(), sessionId: params.sessionId ?? null })
    : resolveArtifactScopeId({ workspaceId: params.workspaceId ?? null, sessionId: params.sessionId ?? null });

  const cleanEntry = normalizeArtifactEntryPath(params.entry) || 'index.html';
  const cleanViewId = typeof params.viewId === 'string' && params.viewId.trim()
    ? params.viewId.trim()
    : `artifact-${cleanArtifactId}`;
  const cleanTitle = (typeof params.title === 'string' && params.title.trim()) || cleanArtifactId;
  const entryUrl = buildGenerativeArtifactEntryUrl({
    scopeId: resolvedScope,
    artifactId: cleanArtifactId,
    entry: cleanEntry,
    revision: params.revision ?? null,
  });
  if (!entryUrl) return null;

  const summaryMarkdown = (typeof params.description === 'string' && params.description.trim())
    || (typeof params.subtitle === 'string' && params.subtitle.trim())
    || `离线生成式微应用：\`${cleanArtifactId}/${cleanEntry}\``;

  const payload = {
    schemaVersion: 'generative-artifact/1',
    artifactId: cleanArtifactId,
    scopeId: resolvedScope,
    viewId: cleanViewId,
    title: cleanTitle,
    ...(params.subtitle ? { subtitle: params.subtitle } : {}),
    ...(params.description ? { description: params.description } : {}),
    entry: cleanEntry,
    ...(typeof params.revision === 'number' ? { revision: params.revision } : {}),
    entryUrl,
  };

  return normalizeReportStageCard({
    id: cleanViewId,
    kind: 'artifact',
    title: cleanTitle,
    ...(params.subtitle ? { subtitle: params.subtitle } : {}),
    ...(params.description ? { description: params.description } : {}),
    badge: (typeof params.badge === 'string' && params.badge.trim()) || '生成式微应用',
    source: 'session_artifact',
    span: 'full',
    status: 'ready',
    pinned: params.pinned === true,
    stale: false,
    fingerprint: `generative-artifact:${resolvedScope}:${cleanArtifactId}:rev-${params.revision ?? 1}`.slice(0, 160),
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
    provenance: {
      generativeArtifact: true,
      artifactId: cleanArtifactId,
      scopeId: resolvedScope,
      viewId: cleanViewId,
      entry: cleanEntry,
      ...(typeof params.revision === 'number' ? { revision: params.revision } : {}),
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    },
    updatedAt: Date.now(),
  });
}

export function extractGenerativeArtifactRefFromPayload(rawPayload: unknown): GenerativeArtifactCardRef | null {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return null;
  const rec = rawPayload as Record<string, unknown>;
  const artifactId = normalizeConfinedArtifactId(typeof rec.artifactId === 'string' ? rec.artifactId.trim() : '');
  const scopeId = typeof rec.scopeId === 'string' && rec.scopeId.trim() ? rec.scopeId.trim() : '';
  if (!artifactId || !scopeId) return null;
  const entry = normalizeArtifactEntryPath(rec.entry) || 'index.html';
  const viewId = typeof rec.viewId === 'string' && rec.viewId.trim() ? rec.viewId.trim() : `artifact-${artifactId}`;
  const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : artifactId;
  const revision = typeof rec.revision === 'number' && Number.isFinite(rec.revision) ? rec.revision : undefined;

  return {
    artifactId,
    scopeId,
    viewId,
    title,
    ...(typeof rec.subtitle === 'string' && rec.subtitle.trim() ? { subtitle: rec.subtitle.trim() } : {}),
    ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim() } : {}),
    entry,
    ...(revision !== undefined ? { revision } : {}),
    isSessionSandbox: isSessionArtifactScopeId(scopeId),
  };
}

export function extractGenerativeArtifactRefFromCard(card: ReportStageCard | null | undefined): GenerativeArtifactCardRef | null {
  if (!card) return null;

  const prov = card.provenance && typeof card.provenance === 'object'
    ? (card.provenance as Record<string, unknown>)
    : null;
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
      if (block.kind === 'extension' && block.extensionType === GENERATIVE_ARTIFACT_EXTENSION_TYPE) {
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
        let rev: number | undefined;
        const qIdx = card.isolatedPanelUrl.indexOf('?');
        if (qIdx >= 0) {
          const sp = new URLSearchParams(card.isolatedPanelUrl.slice(qIdx + 1));
          const rawRev = Number(sp.get('rev'));
          if (Number.isInteger(rawRev) && rawRev > 0) rev = rawRev;
        }
        return {
          artifactId: parsed.artifactId,
          scopeId: parsed.workspaceId,
          viewId: card.id,
          title: card.title,
          ...(card.subtitle ? { subtitle: card.subtitle } : {}),
          ...(card.description ? { description: card.description } : {}),
          entry,
          ...(rev !== undefined ? { revision: rev } : {}),
          isSessionSandbox: isSessionArtifactScopeId(parsed.workspaceId),
        };
      }
    }
  }

  return null;
}

export function isGenerativeArtifactStageCard(card: ReportStageCard | null | undefined): boolean {
  return extractGenerativeArtifactRefFromCard(card) !== null;
}

export interface MinimalStageStoreForArtifacts {
  getState: () => {
    getWorkspaceSlice: (workspaceId: string | null) => { cards: readonly ReportStageCard[] };
    applyStageAction: (
      workspaceId: string | null,
      rawAction: unknown,
      options?: {
        sessionId?: string | null;
        pinEmitted?: boolean;
        focusEmitted?: boolean;
      },
    ) => { applied: boolean; reportId?: string; fallbackNotice?: string };
  };
}

export function emitGenerativeArtifactToStage(params: {
  workspaceId: string | null;
  sessionId?: string | null;
  descriptor: Pick<GenerativeArtifactMetadata, 'artifactId'> & Partial<GenerativeArtifactMetadata>;
  revision?: number;
  stageStore: MinimalStageStoreForArtifacts;
  pin?: boolean;
  focus?: boolean;
}): { applied: boolean; reportId?: string; fallbackNotice?: string; card: ReportStageCard | null } {
  const scopeId = resolveArtifactScopeId({
    workspaceId: params.workspaceId,
    sessionId: params.sessionId ?? null,
  });
  const card = buildReportStageCardFromArtifact({
    scopeId,
    workspaceId: params.workspaceId,
    sessionId: params.sessionId ?? null,
    artifactId: params.descriptor.artifactId,
    viewId: params.descriptor.viewId,
    title: params.descriptor.title,
    subtitle: params.descriptor.subtitle,
    description: params.descriptor.description,
    badge: params.descriptor.badge,
    entry: params.descriptor.entry,
    revision: params.revision ?? getKnownGenerativeArtifactRevision(scopeId, params.descriptor.artifactId) ?? 1,
    pinned: params.pin === true,
  });
  if (!card) {
    return { applied: false, fallbackNotice: 'Invalid generative artifact descriptor', card: null };
  }
  const res = params.stageStore.getState().applyStageAction(
    params.workspaceId,
    {
      action: 'emit_composed_report',
      id: card.id,
      title: card.title,
      badge: card.badge,
      ...(card.subtitle ? { subtitle: card.subtitle } : {}),
      blocks: card.blocks ?? [],
      ...(card.provenance ? { provenance: card.provenance } : {}),
    },
    {
      sessionId: params.sessionId ?? null,
      pinEmitted: params.pin === true,
      focusEmitted: params.focus === true,
    },
  );
  return { ...res, card };
}

/**
 * Extract candidate `.phytory/artifacts/<id>/<file>` paths from raw `dsh` session events
 * (covering native `write` / `edit` / `write_file` / `edit_file` tool arguments as well as read receipts).
 */
export function extractArtifactTouchPathsFromSessionEvents(
  rawEvents: readonly unknown[],
): string[] {
  const paths: string[] = [];
  const collectStrings = (val: unknown, depth = 0) => {
    if (depth > 5 || val === null || val === undefined) return;
    if (typeof val === 'string') {
      if (val.includes('.phytory/artifacts/')) {
        paths.push(val);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) collectStrings(item, depth + 1);
      return;
    }
    if (typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      for (const key of ['path', 'file_path', 'filePath', 'Path', 'target_file', 'arguments', 'input', 'data', 'toolCall', 'call']) {
        if (Object.prototype.hasOwnProperty.call(rec, key)) {
          const child = rec[key];
          if (typeof child === 'string' && child.trim().startsWith('{') && child.includes('.phytory/artifacts/')) {
            try {
              collectStrings(JSON.parse(child), depth + 1);
              continue;
            } catch {
              /* fall through */
            }
          }
          collectStrings(child, depth + 1);
        }
      }
    }
  };

  for (const evt of rawEvents) {
    collectStrings(evt, 0);
  }
  return paths;
}

/**
 * Process tool read/write/edit file touches at the end of an Agent turn:
 *   1. Extracts `.phytory/artifacts/<artifactId>/<file>` touches (ignoring `.revisions/` and reserved dirs).
 *   2. Broadcasts a revision bump on the client hot-reload bus so active iframes re-inspect & reload `?rev=N`.
 *   3. Upserts or updates the corresponding Workspace Report Stage artifact card in-place.
 */
export function syncTurnArtifactTouchesToStage(params: {
  workspaceId: string | null;
  sessionId?: string | null;
  paths: readonly (string | null | undefined)[];
  stageStore: MinimalStageStoreForArtifacts;
}): string[] {
  const cleanPaths = params.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  const touches = extractArtifactTouchesFromPaths(cleanPaths);
  if (touches.length === 0) return [];

  const scopeId = resolveArtifactScopeId({
    workspaceId: params.workspaceId,
    sessionId: params.sessionId ?? null,
  });
  const syncedIds: string[] = [];
  for (const touch of touches) {
    const effectiveScopeId = touch.scopeId ?? scopeId;
    const effectiveSessionId = touch.sessionId ?? params.sessionId ?? null;
    const effectiveWorkspaceId = touch.scopeId ? null : params.workspaceId;
    const existingCards = params.stageStore.getState().getWorkspaceSlice(effectiveWorkspaceId).cards;
    const bumpedRev = notifyGenerativeArtifactRevision(effectiveScopeId, touch.artifactId);
    const existingRef = existingCards
      .map((c) => ({ card: c, ref: extractGenerativeArtifactRefFromCard(c) }))
      .find((entry) => entry.ref?.artifactId === touch.artifactId);

    emitGenerativeArtifactToStage({
      workspaceId: effectiveWorkspaceId,
      sessionId: effectiveSessionId,
      descriptor: {
        artifactId: touch.artifactId,
        viewId: existingRef?.ref?.viewId ?? `artifact-${touch.artifactId}`,
        title: existingRef?.ref?.title ?? touch.artifactId,
        subtitle: existingRef?.ref?.subtitle,
        description: existingRef?.ref?.description,
        entry: existingRef?.ref?.entry ?? 'index.html',
      },
      revision: bumpedRev,
      stageStore: params.stageStore,
      pin: existingRef?.card.pinned === true,
      focus: false,
    });
    syncedIds.push(touch.artifactId);
  }
  return syncedIds;
}
