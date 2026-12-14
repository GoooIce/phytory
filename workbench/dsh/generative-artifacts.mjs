/**
 * Host service & dual-transport HTTP routes for Route B File-Backed Offline
 * Generative Micro-App Artifacts (`生成式微应用`, ADR-0034 Clause 3 Route B, Ticket #250).
 *
 * Responsibilities:
 *   - Discover & list file-backed micro-app artifacts under `<workspace>/.phytory/artifacts/<artifactId>/`
 *     or per-session confined temporary sandboxes (`__session__:<sessionId>`).
 *   - Compute deterministic SHA-256 content hashes and snapshot each distinct state into a hidden
 *     revision directory `.phytory/artifacts/<artifactId>/.revisions/<rev>/` (hidden `.` prefix ensures
 *     `confined-asset-contract` deterministically blocks direct static HTTP access with 403).
 *   - Expose read-only list, inspect-source (with outer host-chrome & external-CDN hygiene checks),
 *     revision history, non-destructive rollback, and explicit save to `<workspace>/.phytory/views/<viewId>.json`.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import {
  PANEL_MIME_TYPES,
  normalizeConfinedArtifactId,
  normalizeConfinedWorkspaceId,
} from '../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  GENERATIVE_ARTIFACT_REVISIONS_DIRNAME,
  GENERATIVE_ARTIFACT_VIEWS_DIRNAME,
  MAX_GENERATIVE_ARTIFACT_REVISIONS,
  buildGenerativeArtifactEntryUrl,
  inspectArtifactHtmlHygiene,
  isSessionArtifactScopeId,
  normalizeArtifactEntryPath,
  normalizeGenerativeArtifactMetadata,
  parseSessionArtifactScopeId,
  resolveArtifactScopeId,
} from '../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  REPORT_ID_RE,
  cleanShortString,
} from '../../packages/workbench-protocols/src/report-stage/constants.mjs';
import {
  createDualTransportHandlers,
  failHostRoute,
  isPlainObject,
  mountDualTransportRoutes,
  safeService,
} from './host-utils.mjs';

export const GENERATIVE_ARTIFACTS_BASE_PATH = '/api/workbench/generative-artifacts';
export const GENERATIVE_ARTIFACTS_LIST_PATH = '/api/workbench/generative-artifacts/list';
export const GENERATIVE_ARTIFACTS_INSPECT_PATH = '/api/workbench/generative-artifacts/inspect';
export const GENERATIVE_ARTIFACTS_AUTHOR_PATH = '/api/workbench/generative-artifacts/author';
export const GENERATIVE_ARTIFACTS_ROLLBACK_PATH = '/api/workbench/generative-artifacts/rollback';
export const GENERATIVE_ARTIFACTS_SAVE_VIEW_PATH = '/api/workbench/generative-artifacts/save-view';
export const GENERATIVE_ARTIFACTS_SCOPE_PATH = '/api/workbench/generative-artifacts/scope';

const MAX_ARTIFACT_SOURCE_PREVIEW_BYTES = 256 * 1024;
const MAX_AUTHOR_FILE_BYTES = 2 * 1024 * 1024;
const MAX_AUTHOR_FILES_COUNT = 32;
const FORBIDDEN_ARTIFACT_SUBDIRS = new Set(['node_modules', '.git', '.venv', '__pycache__']);
const TEXT_SOURCE_EXT_SET = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.svg', '.csv', '.tsv', '.txt', '.obj', '.pdb']);

function lowercaseExt(filePath) {
  const ext = extname(filePath).toLowerCase();
  return ext;
}

function sanitizeRelativeArtifactFilePath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().replace(/^\.\//, '');
  if (!trimmed || trimmed.length > 256 || trimmed.startsWith('/') || trimmed.includes('\\')) {
    return null;
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.') || FORBIDDEN_ARTIFACT_SUBDIRS.has(seg)) {
      return null;
    }
  }
  const ext = lowercaseExt(segments[segments.length - 1]);
  if (!Object.hasOwn(PANEL_MIME_TYPES, ext)) return null;
  return segments.join('/');
}

function extractPlainTitleFromHtml(htmlText) {
  if (typeof htmlText !== 'string') return null;
  const match = /<title[^>]*>([^<]{1,160})<\/title>/i.exec(htmlText);
  if (!match) return null;
  const cleaned = cleanShortString(match[1].replace(/\s+/g, ' '), 160);
  return cleaned;
}

async function atomicWriteUtf8(targetPath, content) {
  const parent = dirname(targetPath);
  await mkdir(parent, { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, targetPath);
}

async function collectActiveArtifactFiles(artifactDir, relPrefix = '') {
  const targetDir = relPrefix ? join(artifactDir, ...relPrefix.split('/')) : artifactDir;
  let entries;
  try {
    entries = await readdir(targetDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const out = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!name || name.startsWith('.') || FORBIDDEN_ARTIFACT_SUBDIRS.has(name)) {
      continue;
    }
    const fullPath = join(targetDir, name);
    let st;
    try {
      st = await lstat(fullPath);
    } catch {
      continue;
    }
    // Deterministically ignore/reject symlinks so symlink escapes can never be snapshotted or previewed
    if (st.isSymbolicLink()) {
      continue;
    }
    const relPath = relPrefix ? `${relPrefix}/${name}` : name;
    if (st.isDirectory()) {
      const nested = await collectActiveArtifactFiles(artifactDir, relPath);
      out.push(...nested);
      continue;
    }
    if (!st.isFile()) continue;
    const ext = lowercaseExt(name);
    if (!Object.hasOwn(PANEL_MIME_TYPES, ext)) continue;

    let bytes;
    try {
      bytes = await readFile(fullPath);
    } catch {
      continue;
    }
    out.push({
      path: relPath,
      size: bytes.byteLength,
      mtimeMs: st.mtimeMs,
      mimeType: PANEL_MIME_TYPES[ext],
      extension: ext,
      isText: TEXT_SOURCE_EXT_SET.has(ext),
      bytes,
    });
  }

  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

function computeArtifactTreeHash(files) {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.path, 'utf8');
    hash.update('\0');
    hash.update(String(file.size), 'utf8');
    hash.update('\0');
    hash.update(file.bytes);
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 32);
}

async function readRevisionManifest(revisionsRoot) {
  const manifestPath = join(revisionsRoot, 'manifest.json');
  try {
    const st = await lstat(manifestPath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const raw = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (!isPlainObject(raw) || !Number.isInteger(raw.currentRevision) || !Array.isArray(raw.revisions)) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

async function writeRevisionSnapshot(revisionsRoot, revisionNumber, files) {
  const revDir = join(revisionsRoot, String(revisionNumber));
  await rm(revDir, { recursive: true, force: true });
  await mkdir(revDir, { recursive: true });
  for (const file of files) {
    const dest = join(revDir, ...file.path.split('/'));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, file.bytes);
  }
}

async function pruneOldRevisionSnapshots(revisionsRoot, revisions) {
  if (revisions.length <= MAX_GENERATIVE_ARTIFACT_REVISIONS) return revisions;
  const kept = revisions.slice(-MAX_GENERATIVE_ARTIFACT_REVISIONS);
  const keptSet = new Set(kept.map((r) => String(r.revision)));
  try {
    const entries = await readdir(revisionsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'manifest.json') continue;
      if (!keptSet.has(entry.name)) {
        await rm(join(revisionsRoot, entry.name), { recursive: true, force: true });
      }
    }
  } catch {
    /* ignore cleanup errors */
  }
  return kept;
}

async function syncArtifactRevisions(artifactDir, files, { restoredFromRevision = null } = {}) {
  const revisionsRoot = join(artifactDir, GENERATIVE_ARTIFACT_REVISIONS_DIRNAME);
  const treeHash = computeArtifactTreeHash(files);
  const existing = await readRevisionManifest(revisionsRoot);
  const nowIso = new Date().toISOString();

  if (
    existing
    && existing.currentHash === treeHash
    && restoredFromRevision === null
  ) {
    return {
      revision: existing.currentRevision,
      hash: existing.currentHash,
      updatedAt: existing.updatedAt || nowIso,
      revisions: existing.revisions,
    };
  }

  const nextRevision = (existing?.currentRevision ?? 0) + 1;
  await mkdir(revisionsRoot, { recursive: true });
  await writeRevisionSnapshot(revisionsRoot, nextRevision, files);

  const nextEntry = {
    revision: nextRevision,
    hash: treeHash,
    createdAt: nowIso,
    files: files.map((f) => ({ path: f.path, size: f.size })),
    ...(restoredFromRevision !== null ? { restoredFromRevision } : {}),
  };

  const mergedRevisions = await pruneOldRevisionSnapshots(
    revisionsRoot,
    [...(existing?.revisions ?? []), nextEntry],
  );

  const nextManifest = {
    schemaVersion: 1,
    currentRevision: nextRevision,
    currentHash: treeHash,
    updatedAt: nowIso,
    revisions: mergedRevisions,
  };
  await atomicWriteUtf8(join(revisionsRoot, 'manifest.json'), JSON.stringify(nextManifest, null, 2));

  return {
    revision: nextRevision,
    hash: treeHash,
    updatedAt: nowIso,
    revisions: mergedRevisions,
  };
}

async function replaceActiveArtifactFilesFromSnapshot(artifactDir, snapshotFiles) {
  let currentEntries = [];
  try {
    currentEntries = await readdir(artifactDir, { withFileTypes: true });
  } catch {
    currentEntries = [];
  }
  for (const entry of currentEntries) {
    if (entry.name === GENERATIVE_ARTIFACT_REVISIONS_DIRNAME) continue;
    await rm(join(artifactDir, entry.name), { recursive: true, force: true });
  }
  for (const file of snapshotFiles) {
    const dest = join(artifactDir, ...file.path.split('/'));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, file.bytes);
  }
}

export function createGenerativeArtifactsService(ctx, config = {}) {
  let ephemeralTempBasePromise = null;
  let ownsEphemeralTempBase = false;

  async function ensureSessionSandboxBaseDir() {
    if (typeof config.stateDir === 'string' && config.stateDir.trim()) {
      const dir = join(resolve(config.stateDir.trim()), 'generative-session-sandboxes');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      return dir;
    }
    if (!ephemeralTempBasePromise) {
      ownsEphemeralTempBase = true;
      ephemeralTempBasePromise = mkdtemp(join(tmpdir(), 'phytory-gen-session-'));
    }
    return ephemeralTempBasePromise;
  }

  async function lookupBoundWorkspaceRoot(workspaceId) {
    const cleanId = normalizeConfinedWorkspaceId(workspaceId);
    if (!cleanId || isSessionArtifactScopeId(cleanId)) return null;
    if (typeof config.resolveWorkspaceRootById === 'function') {
      const custom = await config.resolveWorkspaceRootById(cleanId);
      if (typeof custom === 'string' && custom.trim()) return resolve(custom.trim());
    }
    const registry = safeService(ctx, 'workspaceRegistry');
    const ws = typeof registry?.get === 'function' ? registry.get(cleanId) : null;
    if (ws && typeof ws.path === 'string' && ws.path.trim()) {
      return resolve(ws.path.trim());
    }
    return null;
  }

  /**
   * Resolve either a bound workspace root OR a confined per-session temporary sandbox root
   * (`__session__:<sessionId>`). Used by both `generative-artifacts.mjs` and `confined-assets.mjs`.
   */
  async function resolveScopeRoot(rawScopeId, { createIfSession = false } = {}) {
    if (typeof rawScopeId !== 'string' || !rawScopeId.trim()) return null;
    const trimmed = rawScopeId.trim();
    const parsedSession = parseSessionArtifactScopeId(trimmed);
    if (parsedSession) {
      const baseDir = await ensureSessionSandboxBaseDir();
      const sessionDir = join(baseDir, parsedSession.sessionId);
      if (createIfSession) {
        await mkdir(sessionDir, { recursive: true, mode: 0o700 });
        return sessionDir;
      }
      return existsSync(sessionDir) ? sessionDir : null;
    }
    return lookupBoundWorkspaceRoot(trimmed);
  }

  async function resolveAuthorizedArtifactDir({
    workspaceId = null,
    sessionId = null,
    scopeId: explicitScopeId = null,
    artifactId: rawArtifactId,
    createScope = false,
    createArtifactDir = false,
  }) {
    const artifactId = normalizeConfinedArtifactId(typeof rawArtifactId === 'string' ? rawArtifactId.trim() : rawArtifactId);
    if (!artifactId) {
      failHostRoute(400, '无效的 artifactId');
    }

    const scopeId = typeof explicitScopeId === 'string' && explicitScopeId.trim()
      ? resolveArtifactScopeId({ workspaceId: explicitScopeId.trim(), sessionId })
      : resolveArtifactScopeId({ workspaceId, sessionId });

    const isSessionSandbox = isSessionArtifactScopeId(scopeId);
    const scopeRoot = await resolveScopeRoot(scopeId, { createIfSession: createScope && isSessionSandbox });
    if (!scopeRoot) {
      if (isSessionSandbox) {
        return {
          scopeId,
          isSessionSandbox,
          artifactId,
          scopeRoot: null,
          artifactDir: null,
        };
      }
      failHostRoute(404, `未找到工作区：${scopeId}`);
    }

    let realScopeRoot;
    try {
      realScopeRoot = await realpath(scopeRoot);
    } catch {
      failHostRoute(404, `工作区目录不可访问：${scopeId}`);
    }

    const phytoryDir = join(realScopeRoot, '.phytory');
    const artifactsParent = join(phytoryDir, 'artifacts');
    const artifactDir = join(artifactsParent, artifactId);

    for (const candidate of [phytoryDir, artifactsParent, artifactDir]) {
      try {
        const st = await lstat(candidate);
        if (st.isSymbolicLink()) {
          failHostRoute(403, '禁止通过符号链接访问微应用目录');
        }
      } catch (err) {
        if (err && typeof err === 'object' && 'status' in err) throw err;
        /* path does not exist yet */
      }
    }

    if (createArtifactDir) {
      await mkdir(artifactDir, { recursive: true });
    }

    if (existsSync(artifactDir)) {
      const realArtifact = await realpath(artifactDir);
      if (realArtifact !== artifactDir && !realArtifact.startsWith(`${realScopeRoot}/`) && !realArtifact.startsWith(`${realScopeRoot}\\`)) {
        failHostRoute(403, '微应用目录越界');
      }
    }

    return {
      scopeId,
      isSessionSandbox,
      artifactId,
      scopeRoot: realScopeRoot,
      artifactDir,
    };
  }

  async function buildArtifactDescriptorFromDir({
    scopeId,
    isSessionSandbox,
    artifactId,
    artifactDir,
    includeSource = false,
    restoredFromRevision = null,
  }) {
    const files = await collectActiveArtifactFiles(artifactDir);
    if (files.length === 0) {
      return null;
    }

    const metaFile = files.find((f) => f.path === 'artifact.json');
    let rawMeta = {};
    if (metaFile) {
      try {
        const parsed = JSON.parse(metaFile.bytes.toString('utf8'));
        if (isPlainObject(parsed)) rawMeta = parsed;
      } catch {
        rawMeta = {};
      }
    }

    const indexCandidate = files.find((f) => f.path === 'index.html')
      ?? files.find((f) => f.extension === '.html' || f.extension === '.htm');

    const inferredTitle = (!rawMeta.title && indexCandidate)
      ? extractPlainTitleFromHtml(indexCandidate.bytes.toString('utf8'))
      : null;

    const metaCheck = normalizeGenerativeArtifactMetadata(
      {
        ...rawMeta,
        artifactId,
        ...(inferredTitle ? { title: inferredTitle } : {}),
        ...(rawMeta.entry === undefined && indexCandidate ? { entry: indexCandidate.path } : {}),
      },
      artifactId,
    );
    const metadata = metaCheck.ok
      ? metaCheck.metadata
      : {
          schemaVersion: 'generative-artifact/1',
          artifactId,
          viewId: `artifact-${artifactId}`,
          title: inferredTitle || artifactId,
          entry: indexCandidate ? indexCandidate.path : 'index.html',
        };

    const entryFile = files.find((f) => f.path === metadata.entry) ?? indexCandidate ?? null;
    if (!entryFile) {
      return null;
    }

    const effectiveEntry = entryFile.path;
    const revState = await syncArtifactRevisions(artifactDir, files, { restoredFromRevision });
    const entryHtmlText = entryFile.bytes.toString('utf8');
    const hygiene = inspectArtifactHtmlHygiene(entryHtmlText);
    const entryUrl = buildGenerativeArtifactEntryUrl({
      scopeId,
      artifactId,
      entry: effectiveEntry,
      revision: revState.revision,
    });

    return {
      ...metadata,
      entry: effectiveEntry,
      scopeId,
      isSessionSandbox,
      entryUrl,
      revision: revState.revision,
      hash: revState.hash,
      updatedAt: revState.updatedAt,
      hygiene,
      revisions: revState.revisions,
      files: files.map((f) => ({
        path: f.path,
        size: f.size,
        mimeType: f.mimeType,
        isText: f.isText,
        ...(includeSource && f.isText && f.size <= MAX_ARTIFACT_SOURCE_PREVIEW_BYTES
          ? { content: f.bytes.toString('utf8') }
          : {}),
      })),
    };
  }

  async function listArtifacts({ workspaceId = null, sessionId = null, scopeId: explicitScopeId = null } = {}) {
    const scopeId = typeof explicitScopeId === 'string' && explicitScopeId.trim()
      ? resolveArtifactScopeId({ workspaceId: explicitScopeId.trim(), sessionId })
      : resolveArtifactScopeId({ workspaceId, sessionId });
    const isSessionSandbox = isSessionArtifactScopeId(scopeId);
    const scopeRoot = await resolveScopeRoot(scopeId, { createIfSession: false });
    if (!scopeRoot) {
      return { ok: true, scopeId, isSessionSandbox, artifacts: [] };
    }

    const artifactsRoot = join(scopeRoot, '.phytory', 'artifacts');
    let entries;
    try {
      const st = await lstat(artifactsRoot);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        return { ok: true, scopeId, isSessionSandbox, artifacts: [] };
      }
      entries = await readdir(artifactsRoot, { withFileTypes: true });
    } catch {
      return { ok: true, scopeId, isSessionSandbox, artifacts: [] };
    }

    const artifacts = [];
    for (const entry of entries) {
      const artifactId = normalizeConfinedArtifactId(entry.name);
      if (!artifactId) continue;
      const dir = join(artifactsRoot, artifactId);
      try {
        const st = await lstat(dir);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        const descriptor = await buildArtifactDescriptorFromDir({
          scopeId,
          isSessionSandbox,
          artifactId,
          artifactDir: dir,
          includeSource: false,
        });
        if (descriptor) artifacts.push(descriptor);
      } catch {
        continue;
      }
    }

    artifacts.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return {
      ok: true,
      scopeId,
      isSessionSandbox,
      artifacts,
    };
  }

  async function inspectArtifact({
    workspaceId = null,
    sessionId = null,
    scopeId = null,
    artifactId,
    includeSource = true,
  } = {}) {
    const resolved = await resolveAuthorizedArtifactDir({
      workspaceId,
      sessionId,
      scopeId,
      artifactId,
      createScope: false,
      createArtifactDir: false,
    });
    if (!resolved.artifactDir || !existsSync(resolved.artifactDir)) {
      failHostRoute(404, `未找到生成式微应用：${resolved.artifactId}`);
    }
    const artifact = await buildArtifactDescriptorFromDir({
      scopeId: resolved.scopeId,
      isSessionSandbox: resolved.isSessionSandbox,
      artifactId: resolved.artifactId,
      artifactDir: resolved.artifactDir,
      includeSource,
    });
    if (!artifact) {
      failHostRoute(404, `生成式微应用缺少可渲染的 HTML 入口：${resolved.artifactId}`);
    }
    return {
      ok: true,
      scopeId: resolved.scopeId,
      isSessionSandbox: resolved.isSessionSandbox,
      artifact,
    };
  }

  async function authorArtifact({
    workspaceId = null,
    sessionId = null,
    scopeId = null,
    artifactId,
    metadata = undefined,
    files = undefined,
  } = {}) {
    if (!isPlainObject(files) || Object.keys(files).length === 0) {
      failHostRoute(400, 'files 必须是非空的文件映射对象');
    }
    const entries = Object.entries(files);
    if (entries.length > MAX_AUTHOR_FILES_COUNT) {
      failHostRoute(400, `单次最多写入 ${MAX_AUTHOR_FILES_COUNT} 个微应用文件`);
    }

    const validatedWrites = [];
    for (const [rawRel, content] of entries) {
      const cleanRel = sanitizeRelativeArtifactFilePath(rawRel);
      if (!cleanRel) {
        failHostRoute(400, `不允许的微应用相对文件路径：${String(rawRel).slice(0, 64)}`);
      }
      if (typeof content !== 'string') {
        failHostRoute(400, `微应用文件内容必须是 UTF-8 文本字符串：${cleanRel}`);
      }
      const buf = Buffer.from(content, 'utf8');
      if (buf.byteLength > MAX_AUTHOR_FILE_BYTES) {
        failHostRoute(413, `微应用文件超过上限（2 MB）：${cleanRel}`);
      }
      validatedWrites.push({ relPath: cleanRel, content });
    }

    const resolved = await resolveAuthorizedArtifactDir({
      workspaceId,
      sessionId,
      scopeId,
      artifactId,
      createScope: true,
      createArtifactDir: true,
    });

    if (metadata !== undefined) {
      const existingMetaPath = join(resolved.artifactDir, 'artifact.json');
      let baseMeta = {};
      if (existsSync(existingMetaPath)) {
        try {
          const parsed = JSON.parse(await readFile(existingMetaPath, 'utf8'));
          if (isPlainObject(parsed)) baseMeta = parsed;
        } catch {
          baseMeta = {};
        }
      }
      const checkedMeta = normalizeGenerativeArtifactMetadata(
        { ...baseMeta, ...(isPlainObject(metadata) ? metadata : {}), artifactId: resolved.artifactId },
        resolved.artifactId,
      );
      if (!checkedMeta.ok) {
        failHostRoute(400, checkedMeta.error);
      }
      await atomicWriteUtf8(existingMetaPath, JSON.stringify(checkedMeta.metadata, null, 2));
    }

    for (const item of validatedWrites) {
      const targetFile = join(resolved.artifactDir, ...item.relPath.split('/'));
      await atomicWriteUtf8(targetFile, item.content);
    }

    const artifact = await buildArtifactDescriptorFromDir({
      scopeId: resolved.scopeId,
      isSessionSandbox: resolved.isSessionSandbox,
      artifactId: resolved.artifactId,
      artifactDir: resolved.artifactDir,
      includeSource: true,
    });
    if (!artifact) {
      failHostRoute(400, '微应用必须包含 index.html（或 metadata.entry 指定的 .html 入口文件）');
    }

    return {
      ok: true,
      scopeId: resolved.scopeId,
      isSessionSandbox: resolved.isSessionSandbox,
      artifact,
    };
  }

  async function rollbackArtifact({
    workspaceId = null,
    sessionId = null,
    scopeId = null,
    artifactId,
    targetRevision = undefined,
  } = {}) {
    const resolved = await resolveAuthorizedArtifactDir({
      workspaceId,
      sessionId,
      scopeId,
      artifactId,
      createScope: false,
      createArtifactDir: false,
    });
    if (!resolved.artifactDir || !existsSync(resolved.artifactDir)) {
      failHostRoute(404, `未找到生成式微应用：${resolved.artifactId}`);
    }

    // Ensure current on-disk state is recorded in revision history before rolling back
    const currentFiles = await collectActiveArtifactFiles(resolved.artifactDir);
    if (currentFiles.length === 0) {
      failHostRoute(404, `微应用目录为空：${resolved.artifactId}`);
    }
    const synced = await syncArtifactRevisions(resolved.artifactDir, currentFiles);

    let desiredRev;
    if (targetRevision !== undefined && targetRevision !== null && targetRevision !== '') {
      desiredRev = Number(targetRevision);
      if (!Number.isInteger(desiredRev) || desiredRev < 1) {
        failHostRoute(400, '无效的目标修订号 targetRevision');
      }
    } else {
      // Pick the latest revision strictly older than currentRevision with a distinct state (or currentRevision - 1)
      const candidates = synced.revisions.filter((r) => r.revision < synced.revision);
      const distinct = [...candidates].reverse().find((r) => r.hash !== synced.hash) ?? candidates.at(-1);
      if (!distinct) {
        failHostRoute(400, '当前已是首个修订版本，无可回退的历史版本');
      }
      desiredRev = distinct.revision;
    }

    const matchedEntry = synced.revisions.find((r) => r.revision === desiredRev);
    if (!matchedEntry) {
      failHostRoute(404, `未找到历史修订版 #${desiredRev}`);
    }

    const snapshotDir = join(resolved.artifactDir, GENERATIVE_ARTIFACT_REVISIONS_DIRNAME, String(desiredRev));
    const snapshotFiles = await collectActiveArtifactFiles(snapshotDir);
    if (snapshotFiles.length === 0) {
      failHostRoute(404, `历史修订版 #${desiredRev} 快照不可读`);
    }

    await replaceActiveArtifactFilesFromSnapshot(resolved.artifactDir, snapshotFiles);

    const artifact = await buildArtifactDescriptorFromDir({
      scopeId: resolved.scopeId,
      isSessionSandbox: resolved.isSessionSandbox,
      artifactId: resolved.artifactId,
      artifactDir: resolved.artifactDir,
      includeSource: true,
      restoredFromRevision: desiredRev,
    });

    return {
      ok: true,
      scopeId: resolved.scopeId,
      isSessionSandbox: resolved.isSessionSandbox,
      restoredFromRevision: desiredRev,
      artifact,
    };
  }

  async function saveArtifactView({
    workspaceId = null,
    scopeId = null,
    artifactId,
    viewId: rawViewId = undefined,
    title: rawTitle = undefined,
    description: rawDesc = undefined,
  } = {}) {
    const effectiveWsId = typeof workspaceId === 'string' && workspaceId.trim()
      ? workspaceId.trim()
      : (typeof scopeId === 'string' ? scopeId.trim() : '');
    if (!effectiveWsId || isSessionArtifactScopeId(effectiveWsId)) {
      failHostRoute(400, '未绑定本地工作区，无法持久化保存至 .phytory/views/（请先绑定工作区）');
    }

    const inspected = await inspectArtifact({
      workspaceId: effectiveWsId,
      artifactId,
      includeSource: false,
    });
    const resolved = await resolveAuthorizedArtifactDir({
      workspaceId: effectiveWsId,
      artifactId,
      createScope: false,
      createArtifactDir: false,
    });

    const candidateViewId = typeof rawViewId === 'string' && rawViewId.trim()
      ? rawViewId.trim()
      : inspected.artifact.viewId;
    if (
      !candidateViewId
      || candidateViewId.length > 128
      || candidateViewId.includes('/')
      || candidateViewId.includes('\\')
      || candidateViewId.includes('..')
      || !REPORT_ID_RE.test(candidateViewId)
    ) {
      failHostRoute(400, '无效的预设视图标识 viewId');
    }
    const safeFileStem = candidateViewId.replace(/:/g, '_');
    const viewsDir = join(resolved.scopeRoot, '.phytory', GENERATIVE_ARTIFACT_VIEWS_DIRNAME);
    try {
      const st = await lstat(viewsDir);
      if (st.isSymbolicLink()) failHostRoute(403, '禁止通过符号链接写入 .phytory/views/');
    } catch (err) {
      if (err && typeof err === 'object' && 'status' in err) throw err;
    }

    const cleanTitle = rawTitle !== undefined
      ? (cleanShortString(rawTitle, 160) ?? inspected.artifact.title)
      : inspected.artifact.title;
    const cleanDescription = rawDesc !== undefined
      ? cleanShortString(rawDesc, 600, { allowMultiline: true })
      : inspected.artifact.description;

    const entryPath = normalizeArtifactEntryPath(inspected.artifact.entry) || 'index.html';
    const savedPayload = {
      schemaVersion: 'generative-artifact-view/1',
      viewId: candidateViewId,
      kind: 'generative-artifact',
      artifactId: inspected.artifact.artifactId,
      title: cleanTitle,
      entry: entryPath,
      artifactPath: `.phytory/artifacts/${inspected.artifact.artifactId}/${entryPath}`,
      savedRevision: inspected.artifact.revision,
      savedHash: inspected.artifact.hash,
      ...(cleanDescription ? { description: cleanDescription } : {}),
      savedAt: new Date().toISOString(),
      readOnly: true,
    };

    const relativePath = `.phytory/${GENERATIVE_ARTIFACT_VIEWS_DIRNAME}/${safeFileStem}.json`;
    await atomicWriteUtf8(join(viewsDir, `${safeFileStem}.json`), JSON.stringify(savedPayload, null, 2));

    return {
      ok: true,
      workspaceId: effectiveWsId,
      viewId: candidateViewId,
      relativePath,
      view: savedPayload,
    };
  }

  async function describeScope({ scopeId }) {
    if (typeof scopeId !== 'string' || !scopeId.trim()) {
      failHostRoute(400, '缺少 scopeId');
    }
    const clean = scopeId.trim();
    const isSessionSandbox = isSessionArtifactScopeId(clean);
    if (!isSessionSandbox) {
      failHostRoute(400, 'scope 仅用于查询会话级临时沙箱目录');
    }
    const scopePath = await resolveScopeRoot(clean, { createIfSession: false });
    if (!scopePath) {
      failHostRoute(404, '未找到会话临时微应用目录');
    }
    return {
      ok: true,
      scopeId: clean,
      isSessionSandbox: true,
      scopePath,
    };
  }

  async function dispose() {
    if (ownsEphemeralTempBase && ephemeralTempBasePromise) {
      try {
        const dir = await ephemeralTempBasePromise;
        await rm(dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup errors */
      }
      ephemeralTempBasePromise = null;
    }
  }

  return Object.freeze({
    resolveScopeRoot,
    listArtifacts,
    inspectArtifact,
    authorArtifact,
    rollbackArtifact,
    saveArtifactView,
    describeScope,
    dispose,
  });
}

function buildGenerativeArtifactsRouteSpecs(service) {
  return [
    {
      path: GENERATIVE_ARTIFACTS_LIST_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      label: 'generative artifacts: list workspace or session artifacts',
      handle({ searchParams }) {
        return service.listArtifacts({
          workspaceId: searchParams.get('workspaceId'),
          sessionId: searchParams.get('sessionId'),
          scopeId: searchParams.get('scopeId'),
        });
      },
    },
    {
      path: GENERATIVE_ARTIFACTS_INSPECT_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      label: 'generative artifacts: inspect artifact metadata, hygiene, source, and revisions',
      handle({ searchParams }) {
        const includeParam = searchParams.get('includeSource');
        const includeSource = includeParam === null || includeParam === '1' || includeParam === 'true';
        return service.inspectArtifact({
          workspaceId: searchParams.get('workspaceId'),
          sessionId: searchParams.get('sessionId'),
          scopeId: searchParams.get('scopeId'),
          artifactId: searchParams.get('artifactId'),
          includeSource,
        });
      },
    },
    {
      path: GENERATIVE_ARTIFACTS_AUTHOR_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'generative artifacts: author or incrementally update artifact files',
      async handle({ readBody }) {
        const body = await readBody();
        return service.authorArtifact({
          workspaceId: body.workspaceId,
          sessionId: body.sessionId,
          scopeId: body.scopeId,
          artifactId: body.artifactId,
          metadata: body.metadata,
          files: body.files,
        });
      },
    },
    {
      path: GENERATIVE_ARTIFACTS_ROLLBACK_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'generative artifacts: rollback artifact to prior revision snapshot',
      async handle({ readBody }) {
        const body = await readBody();
        return service.rollbackArtifact({
          workspaceId: body.workspaceId,
          sessionId: body.sessionId,
          scopeId: body.scopeId,
          artifactId: body.artifactId,
          targetRevision: body.targetRevision,
        });
      },
    },
    {
      path: GENERATIVE_ARTIFACTS_SAVE_VIEW_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'generative artifacts: persist artifact descriptor to workspace .phytory/views/',
      async handle({ readBody }) {
        const body = await readBody();
        return service.saveArtifactView({
          workspaceId: body.workspaceId,
          scopeId: body.scopeId,
          artifactId: body.artifactId,
          viewId: body.viewId,
          title: body.title,
          description: body.description,
        });
      },
    },
    {
      path: GENERATIVE_ARTIFACTS_SCOPE_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      label: 'generative artifacts: resolve session temporary sandbox root for desktop protocol handler',
      handle({ searchParams }) {
        return service.describeScope({
          scopeId: searchParams.get('scopeId'),
        });
      },
    },
  ];
}

function buildGenerativeArtifactsTransportOptions(service, config = {}) {
  return {
    basePath: GENERATIVE_ARTIFACTS_BASE_PATH,
    webServerKind: 'prefix',
    webServerLabel: 'workbench generative micro-app artifacts',
    routes: buildGenerativeArtifactsRouteSpecs(service),
    mountPrefix: config.mountPrefix,
    trustedHosts: config.trustedHosts,
    maxBodyBytes: 4 * 1024 * 1024,
  };
}

export function createGenerativeArtifactsHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createGenerativeArtifactsService(ctx, config);
  return createDualTransportHandlers(buildGenerativeArtifactsTransportOptions(service, config)).nodeHandler;
}

export function createGenerativeArtifactsFetchHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createGenerativeArtifactsService(ctx, config);
  return createDualTransportHandlers(buildGenerativeArtifactsTransportOptions(service, config)).fetchHandler;
}

export function registerGenerativeArtifacts(ctx, config = {}, existingService = null) {
  const service = existingService ?? createGenerativeArtifactsService(ctx, config);
  return mountDualTransportRoutes(ctx, {
    ...buildGenerativeArtifactsTransportOptions(service, config),
    extraDisposers: existingService ? [] : [() => { void service.dispose(); }],
  });
}
