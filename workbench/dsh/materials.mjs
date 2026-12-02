import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, extname, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { PHYTORY_GITIGNORE_CONTENT } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  HostRouteError,
  buildSystemOpenCommand,
  failHostRoute as fail,
  fence,
  normalizeRelativeWorkspacePath,
  resolveSafeWorkspaceFile,
  safeService,
  sendJson as send,
} from './host-utils.mjs';

const execFileAsync = promisify(execFile);

const MAX_BODY = 12 * 1024 * 1024;
const MAX_IMPORT_RAW_BODY = 200 * 1024 * 1024;
const MAX_IMPORT_JSON_BODY = 64 * 1024 * 1024;
const MAX_CACHE_CONTENT_BYTES = 10 * 1024 * 1024;
const MAX_WORKSPACE_READ_BYTES = 512 * 1024;
const MAX_WORKSPACE_SLICE_BYTES = 16 * 1024 * 1024;
const MAX_HASH_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TREE_DEPTH = 6;
const MAX_TREE_LIMIT = 2000;
const MAX_SEARCH_DEPTH = 12;
const MAX_SEARCH_LIMIT = 500;
const MAX_TRAVERSAL_SCANNED = 10_000;
const MAX_STAT_PATHS = 200;

const IGNORED_WORKSPACE_NAMES = new Set(['.git', 'node_modules', '.venv', '.DS_Store']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const BUNDLE_DIR_RE = /^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff._-]{0,119}$/;
const EXCERPT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ALLOWED_FIELDS = ['workspaceId', 'id', 'kind', 'content', 'pngDataUrl', 'pngBase64', 'provenance'];
const ALLOWED_OPEN_PATH_FIELDS = ['workspaceId', 'path'];
const ALLOWED_STAT_FIELDS = ['workspaceId', 'paths', 'includeHash'];
const ALLOWED_IMPORT_JSON_FIELDS = ['workspaceId', 'filename', 'contentBase64', 'bundleDir', 'relativePath'];
const ALLOWED_CACHE_PUT_FIELDS = ['workspaceId', 'sourceSha256', 'sourcePath', 'content', 'format'];
const ALLOWED_READ_QUERY_KEYS = new Set(['workspaceId', 'path']);
const ALLOWED_TREE_QUERY_KEYS = new Set(['workspaceId', 'path', 'depth', 'limit']);
const ALLOWED_SEARCH_QUERY_KEYS = new Set(['workspaceId', 'q', 'limit', 'kind']);
const ALLOWED_BYTES_QUERY_KEYS = new Set(['workspaceId', 'path', 'offset', 'length']);
const ALLOWED_IMPORT_QUERY_KEYS = new Set(['workspaceId', 'filename', 'bundleDir', 'relativePath']);
const ALLOWED_CACHE_GET_QUERY_KEYS = new Set(['workspaceId', 'sha256', 'sourcePath']);
const ALLOWED_WORKSPACE_READ_EXTS = new Set([
  '.md', '.txt', '.bib', '.json', '.csv', '.tsv', '.py', '.r', '.svg', '.yaml', '.yml', '.tex', '.html', '.htm',
]);

async function readRawBody(req, maxBytes = MAX_BODY) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) fail(413, 'request body too large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, allowedFields = ALLOWED_FIELDS, maxBytes = MAX_BODY) {
  const raw = await readRawBody(req, maxBytes);
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    fail(400, 'invalid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'JSON object required');
  if (Object.keys(body).some(key => !allowedFields.includes(key))) fail(400, 'unknown field');
  return body;
}

function validateQueryParams(searchParams, allowedKeys) {
  for (const key of searchParams.keys()) {
    if (!allowedKeys.has(key)) fail(400, 'unknown query parameter');
    if (searchParams.getAll(key).length > 1) fail(400, 'duplicate query parameter');
  }
}

function parseOptionalBoundedInt(raw, fallback, min, max, fieldName) {
  if (raw === null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) fail(400, `invalid ${fieldName}`);
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min) fail(400, `invalid ${fieldName}`);
  return Math.min(parsed, max);
}

function validateSha256(value, fieldName = 'sha256') {
  if (typeof value !== 'string' || !SHA256_RE.test(value.trim())) {
    fail(400, `invalid ${fieldName}`);
  }
  return value.trim().toLowerCase();
}

function validateImportFilename(raw) {
  if (typeof raw !== 'string') fail(400, 'invalid filename');
  const trimmed = raw.trim();
  if (
    !trimmed
    || trimmed.length > 240
    || trimmed === '.'
    || trimmed === '..'
    || trimmed.includes('/')
    || trimmed.includes('\\')
    || trimmed.includes('..')
    || CONTROL_CHAR_RE.test(trimmed)
  ) {
    fail(400, 'invalid filename');
  }
  return trimmed;
}

function validateBundleDir(raw) {
  if (typeof raw !== 'string') fail(400, 'invalid bundleDir');
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..') || CONTROL_CHAR_RE.test(trimmed) || !BUNDLE_DIR_RE.test(trimmed)) {
    fail(400, 'invalid bundleDir');
  }
  return trimmed;
}

function deriveHashedImportFilename(filename, sha256Hex) {
  const rawExt = extname(filename);
  const safeExt = rawExt && rawExt.length <= 24 && /^\.[A-Za-z0-9._-]+$/.test(rawExt) ? rawExt.toLowerCase() : '';
  const rawStem = safeExt ? filename.slice(0, filename.length - rawExt.length) : filename;
  const cleanedStem = rawStem
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 80);
  const stem = cleanedStem || 'file';
  return `${stem}-${sha256Hex.slice(0, 12)}${safeExt}`;
}

async function hashFileSha256(fileReal, fileSize) {
  if (fileSize > MAX_HASH_FILE_BYTES) return null;
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(Math.min(Math.max(fileSize, 1), 256 * 1024));
  let offset = 0;
  let handle;
  try {
    handle = await open(fileReal, 'r');
    while (offset < fileSize) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, fileSize - offset), offset);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      offset += bytesRead;
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  return hash.digest('hex');
}

async function resolveWorkspaceReal(workspacePath) {
  const workspaceStat = await stat(workspacePath).catch(() => null);
  if (!workspaceStat?.isDirectory()) {
    fail(404, 'workspace directory unavailable');
  }
  return realpath(workspacePath);
}

async function resolveSafeWorkspaceDirectory(workspacePath, rawPath) {
  const workspaceReal = await resolveWorkspaceReal(workspacePath);
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed || trimmed === '.') {
    return { workspaceReal, dirReal: workspaceReal, normalizedPath: '' };
  }
  const { normalizedPath, segments } = normalizeRelativeWorkspacePath(trimmed, { fieldName: 'path' });
  let cur = workspaceReal;
  for (const seg of segments) {
    const next = resolve(cur, seg);
    if (next !== cur + sep + seg) fail(403, 'invalid directory segment');
    let st;
    try {
      st = await lstat(next);
    } catch (error) {
      if (error?.code === 'ENOENT') fail(404, `directory not found: ${normalizedPath}`);
      throw error;
    }
    if (st.isSymbolicLink()) {
      const linkReal = await realpath(next).catch(() => null);
      if (!linkReal || !linkReal.startsWith(workspaceReal + sep)) {
        fail(403, `directory symlink escapes workspace root: ${normalizedPath}`);
      }
    }
    cur = next;
  }
  const dirReal = await realpath(cur).catch(error => {
    if (error?.code === 'ENOENT') fail(404, `directory not found: ${normalizedPath}`);
    throw error;
  });
  if (dirReal !== workspaceReal && !dirReal.startsWith(workspaceReal + sep)) {
    fail(403, `directory escapes workspace root: ${normalizedPath}`);
  }
  const dirStat = await stat(dirReal);
  if (!dirStat.isDirectory()) {
    fail(400, `path is not a directory: ${normalizedPath}`);
  }
  return { workspaceReal, dirReal, normalizedPath };
}

async function listWorkspaceTreeEntries(workspacePath, rawPath, { depth = 1, limit = 500 } = {}) {
  const { workspaceReal, dirReal, normalizedPath } = await resolveSafeWorkspaceDirectory(workspacePath, rawPath);
  const entries = [];
  let truncated = false;
  let scanned = 0;

  const queue = [{ absDir: dirReal, relPrefix: normalizedPath, level: 1 }];
  while (queue.length > 0 && !truncated) {
    const current = queue.shift();
    let dirents;
    try {
      dirents = await readdir(current.absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => {
      const aDir = a.isDirectory() ? 0 : 1;
      const bDir = b.isDirectory() ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    for (const dirent of dirents) {
      scanned += 1;
      if (scanned > MAX_TRAVERSAL_SCANNED) {
        truncated = true;
        break;
      }
      if (IGNORED_WORKSPACE_NAMES.has(dirent.name) || CONTROL_CHAR_RE.test(dirent.name)) {
        continue;
      }
      const childAbs = resolve(current.absDir, dirent.name);
      if (!childAbs.startsWith(workspaceReal + sep)) continue;
      let lst;
      try {
        lst = await lstat(childAbs);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) {
        // Never traverse or expose escaping symlinks during tree listing.
        continue;
      }
      const isDir = lst.isDirectory();
      const isFile = lst.isFile();
      if (!isDir && !isFile) continue;

      if (entries.length >= limit) {
        truncated = true;
        break;
      }
      const childRel = current.relPrefix ? `${current.relPrefix}/${dirent.name}` : dirent.name;
      entries.push({
        name: dirent.name,
        path: childRel,
        kind: isDir ? 'directory' : 'file',
        size: isDir ? 0 : lst.size,
        mtimeMs: Math.floor(lst.mtimeMs),
      });
      if (isDir && current.level < depth) {
        queue.push({ absDir: childAbs, relPrefix: childRel, level: current.level + 1 });
      }
    }
  }

  return { path: normalizedPath, entries, truncated };
}

async function searchWorkspaceEntries(workspacePath, query, { limit = 100, kind = 'all' } = {}) {
  const workspaceReal = await resolveWorkspaceReal(workspacePath);
  const needle = query.trim().toLowerCase();
  const matches = [];
  let truncated = false;
  let scanned = 0;

  const queue = [{ absDir: workspaceReal, relPrefix: '', depth: 0 }];
  while (queue.length > 0 && !truncated) {
    const current = queue.shift();
    let dirents;
    try {
      dirents = await readdir(current.absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      scanned += 1;
      if (scanned > MAX_TRAVERSAL_SCANNED) {
        truncated = true;
        break;
      }
      if (IGNORED_WORKSPACE_NAMES.has(dirent.name) || CONTROL_CHAR_RE.test(dirent.name)) {
        continue;
      }
      const childAbs = resolve(current.absDir, dirent.name);
      if (!childAbs.startsWith(workspaceReal + sep)) continue;
      let lst;
      try {
        lst = await lstat(childAbs);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      const isDir = lst.isDirectory();
      const isFile = lst.isFile();
      if (!isDir && !isFile) continue;

      const childRel = current.relPrefix ? `${current.relPrefix}/${dirent.name}` : dirent.name;
      const itemKind = isDir ? 'directory' : 'file';
      if (kind === 'all' || kind === itemKind) {
        const lowerName = dirent.name.toLowerCase();
        const lowerRel = childRel.toLowerCase();
        let rank = 4;
        if (!needle) {
          rank = isDir ? 1 : 2;
        } else if (lowerName === needle) {
          rank = 0;
        } else if (lowerName.startsWith(needle)) {
          rank = 1;
        } else if (lowerName.includes(needle)) {
          rank = 2;
        } else if (lowerRel.includes(needle)) {
          rank = 3;
        }
        if (rank < 4) {
          matches.push({
            rank,
            item: {
              path: childRel,
              name: dirent.name,
              kind: itemKind,
              size: isDir ? 0 : lst.size,
              mtimeMs: Math.floor(lst.mtimeMs),
            },
          });
        }
      }
      if (isDir && current.depth + 1 < MAX_SEARCH_DEPTH) {
        queue.push({ absDir: childAbs, relPrefix: childRel, depth: current.depth + 1 });
      }
    }
  }

  matches.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.item.path.localeCompare(b.item.path, undefined, { sensitivity: 'base' });
  });
  const limited = matches.slice(0, limit).map(entry => entry.item);
  return {
    items: limited,
    truncated: truncated || matches.length > limit,
    scanned,
  };
}

async function ensurePhytoryRuntimeGitignore(workspaceReal) {
  const phytoryReal = await ensureSafeSubdir(workspaceReal, '.phytory');
  const gitignorePath = resolve(phytoryReal, '.gitignore');
  let existingStat = null;
  try {
    existingStat = await lstat(gitignorePath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (existingStat) {
    if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
      fail(403, 'unsafe .phytory/.gitignore');
    }
    const existingText = await readFile(gitignorePath, 'utf8');
    const ignoresRuntime = existingText
      .split(/\r?\n/)
      .some(line => line.trim() === 'runtime/' || line.trim() === 'runtime');
    if (!ignoresRuntime) {
      const nextText = `${existingText.replace(/\s*$/u, '\n')}\nruntime/\n`;
      await atomicWriteBytes(phytoryReal, '.gitignore', Buffer.from(nextText, 'utf8'));
    }
  } else {
    await atomicWriteBytes(phytoryReal, '.gitignore', Buffer.from(PHYTORY_GITIGNORE_CONTENT, 'utf8'));
  }
  return phytoryReal;
}

async function ensurePhytoryRuntimeSubdir(workspaceReal, childName) {
  const phytoryReal = await ensurePhytoryRuntimeGitignore(workspaceReal);
  const runtimeReal = await ensureSafeSubdir(phytoryReal, 'runtime');
  return ensureSafeSubdir(runtimeReal, childName);
}

async function statSingleWorkspacePath(workspaceReal, rawPath, includeHash) {
  const { normalizedPath, segments } = normalizeRelativeWorkspacePath(rawPath, { fieldName: 'path' });
  let cur = workspaceReal;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const next = resolve(cur, seg);
    if (next !== cur + sep + seg) fail(403, 'invalid path segment');
    let st;
    try {
      st = await lstat(next);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { path: normalizedPath, exists: false };
      }
      throw error;
    }
    if (st.isSymbolicLink()) {
      const linkReal = await realpath(next).catch(() => null);
      if (!linkReal || !linkReal.startsWith(workspaceReal + sep)) {
        fail(403, `path symlink escapes workspace root: ${normalizedPath}`);
      }
    }
    cur = next;
  }
  const targetReal = await realpath(cur).catch(error => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (!targetReal) return { path: normalizedPath, exists: false };
  if (!targetReal.startsWith(workspaceReal + sep)) {
    fail(403, `path escapes workspace root: ${normalizedPath}`);
  }
  const st = await stat(targetReal);
  if (st.isDirectory()) {
    return {
      path: normalizedPath,
      exists: true,
      kind: 'directory',
      size: 0,
      mtimeMs: Math.floor(st.mtimeMs),
    };
  }
  if (!st.isFile()) {
    return { path: normalizedPath, exists: false };
  }
  const sha256 = includeHash ? await hashFileSha256(targetReal, st.size) : null;
  const mtimeMs = Math.floor(st.mtimeMs);
  return {
    path: normalizedPath,
    exists: true,
    kind: 'file',
    size: st.size,
    mtimeMs,
    fingerprint: sha256 ?? `mtime:${mtimeMs}:${st.size}`,
    ...(sha256 ? { sha256 } : {}),
  };
}

async function readBoundedWorkspaceSlice(workspacePath, rawPath, offset, length) {
  const { targetReal, fileStat, normalizedPath } = await resolveSafeWorkspaceFile(workspacePath, rawPath, {
    fieldName: 'path',
  });
  const clampedOffset = Math.min(offset, fileStat.size);
  const available = Math.max(0, fileStat.size - clampedOffset);
  const toRead = Math.min(available, length);
  const buffer = Buffer.alloc(toRead);
  let totalRead = 0;
  let handle;
  try {
    handle = await open(targetReal, 'r');
    while (totalRead < toRead) {
      const { bytesRead } = await handle.read(buffer, totalRead, toRead - totalRead, clampedOffset + totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  const sha256 = await hashFileSha256(targetReal, fileStat.size);
  const mtimeMs = Math.floor(fileStat.mtimeMs);
  return {
    path: normalizedPath,
    bytes: buffer.subarray(0, totalRead),
    size: fileStat.size,
    offset: clampedOffset,
    bytesRead: totalRead,
    truncated: clampedOffset + totalRead < fileStat.size,
    mtimeMs,
    sha256,
    fingerprint: sha256 ?? `mtime:${mtimeMs}:${fileStat.size}`,
  };
}

async function resolveOptionalExistingSubdir(parentReal, childName) {
  const dirPath = resolve(parentReal, childName);
  if (dirPath !== parentReal + sep + childName) fail(403, 'invalid directory path');
  let st;
  try {
    st = await lstat(dirPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) fail(403, 'unsafe workspace directory');
  const dirReal = await realpath(dirPath);
  if (!dirReal.startsWith(parentReal + sep)) fail(403, 'directory escapes workspace');
  return dirReal;
}

function validateWorkspaceId(value) {
  if (typeof value !== 'string' || !value.trim() || /[\0/\\]/.test(value)) {
    fail(400, 'invalid workspaceId');
  }
  return value.trim();
}

function validateExcerptId(value) {
  if (typeof value !== 'string' || !EXCERPT_ID.test(value) || value.includes('..')) {
    fail(400, 'invalid excerpt id');
  }
  return value.startsWith('excerpt-') ? value : `excerpt-${value}`;
}

function decodePngPayload(body) {
  let base64 = '';
  if (typeof body.pngDataUrl === 'string') {
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(body.pngDataUrl);
    if (!match) fail(400, 'invalid pngDataUrl');
    base64 = match[1].replace(/\s+/g, '');
  } else if (typeof body.pngBase64 === 'string') {
    if (!/^[A-Za-z0-9+/=\s]+$/.test(body.pngBase64)) fail(400, 'invalid pngBase64');
    base64 = body.pngBase64.replace(/\s+/g, '');
  } else {
    fail(400, 'PNG payload required');
  }
  if (!base64) fail(400, 'empty PNG payload');
  const buf = Buffer.from(base64, 'base64');
  if (buf.length < PNG_MAGIC.length || !buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    fail(400, 'invalid PNG signature');
  }
  return buf;
}

function yamlScalar(value) {
  return JSON.stringify(String(value).replace(/[\r\n\0]+/g, ' '));
}

function formatTextExcerptMarkdown(stem, content, provenance) {
  const meta = provenance && typeof provenance === 'object' && !Array.isArray(provenance) ? provenance : {};
  const lines = [
    '---',
    `excerptId: ${yamlScalar(stem)}`,
  ];
  if (typeof meta.kind === 'string') lines.push(`sourceKind: ${yamlScalar(meta.kind)}`);
  if (typeof meta.sourceNodeId === 'string') lines.push(`sourceNodeId: ${yamlScalar(meta.sourceNodeId)}`);
  if (typeof meta.filename === 'string') lines.push(`filename: ${yamlScalar(meta.filename)}`);
  if (typeof meta.page === 'number' && Number.isFinite(meta.page)) lines.push(`page: ${meta.page}`);
  if (typeof meta.fileVersion === 'string') lines.push(`fileVersion: ${yamlScalar(meta.fileVersion)}`);
  if (meta.rect && typeof meta.rect === 'object' && !Array.isArray(meta.rect)) {
    const { x, y, width, height } = meta.rect;
    if ([x, y, width, height].every(v => typeof v === 'number' && Number.isFinite(v))) {
      lines.push(`rect: [${x}, ${y}, ${width}, ${height}]`);
    }
  }
  lines.push(`createdAt: ${yamlScalar(typeof meta.createdAt === 'string' ? meta.createdAt : new Date().toISOString())}`);
  lines.push('---', '', content);
  return Buffer.from(lines.join('\n'), 'utf8');
}

async function ensureSafeSubdir(parentReal, childName) {
  const dirPath = resolve(parentReal, childName);
  if (dirPath !== parentReal + sep + childName) {
    fail(403, 'invalid directory path');
  }
  let existing = null;
  try {
    existing = await lstat(dirPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      fail(403, 'unsafe workspace directory');
    }
  } else {
    await mkdir(dirPath, { mode: 0o755 });
  }
  const dirReal = await realpath(dirPath);
  if (!dirReal.startsWith(parentReal + sep)) {
    fail(403, 'directory escapes workspace');
  }
  return dirReal;
}

async function atomicWriteBytes(materialsReal, filename, bytes) {
  const target = resolve(materialsReal, filename);
  if (!target.startsWith(materialsReal + sep)) {
    fail(403, 'target escapes .phytory/materials');
  }
  let existing = null;
  try {
    existing = await lstat(target);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    fail(403, 'unsafe target file');
  }
  const temp = resolve(materialsReal, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temp, 'wx', 0o644);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, target);
    const dirHandle = await open(materialsReal, 'r');
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
  const writtenReal = await realpath(target);
  if (!writtenReal.startsWith(materialsReal + sep)) {
    fail(403, 'written file escapes .phytory/materials');
  }
}

function validateWorkspaceReadPath(rawPath) {
  return normalizeRelativeWorkspacePath(rawPath, {
    fieldName: 'path',
    allowedExtensions: ALLOWED_WORKSPACE_READ_EXTS,
  });
}

async function readBoundedWorkspaceFile(workspacePath, segments) {
  const { targetReal, fileStat } = await resolveSafeWorkspaceFile(workspacePath, segments, {
    fieldName: 'path',
  });

  const limit = Math.min(fileStat.size, MAX_WORKSPACE_READ_BYTES);
  const buffer = Buffer.alloc(limit);
  let totalRead = 0;
  let handle;
  try {
    handle = await open(targetReal, 'r');
    while (totalRead < limit) {
      const { bytesRead } = await handle.read(buffer, totalRead, limit - totalRead, totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  const content = buffer.subarray(0, totalRead).toString('utf8');
  return {
    size: fileStat.size,
    truncated: fileStat.size > MAX_WORKSPACE_READ_BYTES,
    content,
  };
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry');
  if (!registry || typeof registry.get !== 'function') {
    fail(503, 'workspace registry unavailable');
  }
  const workspace = registry.get(workspaceId);
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path) {
    fail(404, 'workspace not found');
  }
  return workspace;
}

export function createMaterialsHandler(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/materials';
  const trusted = new Set(['localhost', '127.0.0.1', '[::1]', ...(config.trustedHosts ?? []).map(item => String(item).toLowerCase())]);

  return async function handleMaterials(req, res) {
    try {
      fence(req, trusted, { requireOriginForNonGet: true });
      const url = new URL(req.url, 'http://localhost');
      const subpath = url.pathname.slice(prefix.length) || '/';

      if (req.method === 'GET' && subpath === '/tree') {
        validateQueryParams(url.searchParams, ALLOWED_TREE_QUERY_KEYS);
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const rawPath = url.searchParams.get('path') ?? '';
        const depth = parseOptionalBoundedInt(url.searchParams.get('depth'), 1, 1, MAX_TREE_DEPTH, 'depth');
        const limit = parseOptionalBoundedInt(url.searchParams.get('limit'), 500, 1, MAX_TREE_LIMIT, 'limit');
        const workspace = resolveWorkspace(ctx, workspaceId);
        const listed = await listWorkspaceTreeEntries(workspace.path, rawPath, { depth, limit });
        return send(res, 200, {
          workspaceId,
          path: listed.path,
          entries: listed.entries,
          truncated: listed.truncated,
        });
      }

      if (req.method === 'GET' && subpath === '/search') {
        validateQueryParams(url.searchParams, ALLOWED_SEARCH_QUERY_KEYS);
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const q = url.searchParams.get('q') ?? '';
        if (q.length > 256 || CONTROL_CHAR_RE.test(q)) {
          fail(400, 'invalid search query');
        }
        const limit = parseOptionalBoundedInt(url.searchParams.get('limit'), 100, 1, MAX_SEARCH_LIMIT, 'limit');
        const rawKind = url.searchParams.get('kind') ?? 'all';
        if (rawKind !== 'all' && rawKind !== 'file' && rawKind !== 'directory') {
          fail(400, 'invalid kind');
        }
        const workspace = resolveWorkspace(ctx, workspaceId);
        const searched = await searchWorkspaceEntries(workspace.path, q, { limit, kind: rawKind });
        return send(res, 200, {
          workspaceId,
          query: q,
          items: searched.items,
          truncated: searched.truncated,
          scanned: searched.scanned,
        });
      }

      if (req.method === 'GET' && subpath === '/workspace-bytes') {
        validateQueryParams(url.searchParams, ALLOWED_BYTES_QUERY_KEYS);
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const rawPath = url.searchParams.get('path');
        const offset = parseOptionalBoundedInt(url.searchParams.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
        const length = parseOptionalBoundedInt(
          url.searchParams.get('length'),
          MAX_WORKSPACE_SLICE_BYTES,
          1,
          MAX_WORKSPACE_SLICE_BYTES,
          'length',
        );
        const workspace = resolveWorkspace(ctx, workspaceId);
        const slice = await readBoundedWorkspaceSlice(workspace.path, rawPath, offset, length);
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'x-phytory-path': encodeURIComponent(slice.path),
          'x-phytory-size': String(slice.size),
          'x-phytory-offset': String(slice.offset),
          'x-phytory-bytes-read': String(slice.bytesRead),
          'x-phytory-truncated': slice.truncated ? '1' : '0',
          'x-phytory-mtime-ms': String(slice.mtimeMs),
          'x-phytory-fingerprint': slice.fingerprint,
          ...(slice.sha256 ? { 'x-phytory-sha256': slice.sha256 } : {}),
        });
        res.end(slice.bytes);
        return;
      }

      if (req.method === 'POST' && subpath === '/stat') {
        const body = await readJsonBody(req, ALLOWED_STAT_FIELDS);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        if (!Array.isArray(body.paths) || body.paths.length > MAX_STAT_PATHS) {
          fail(400, 'invalid paths array');
        }
        const includeHash = body.includeHash !== false;
        const workspace = resolveWorkspace(ctx, workspaceId);
        const workspaceReal = await resolveWorkspaceReal(workspace.path);
        const items = [];
        for (const rawPath of body.paths) {
          items.push(await statSingleWorkspacePath(workspaceReal, rawPath, includeHash));
        }
        return send(res, 200, { workspaceId, items });
      }

      if (req.method === 'POST' && subpath === '/imports') {
        const contentType = String(req.headers?.['content-type'] ?? '').toLowerCase();
        let workspaceId;
        let filename;
        let bundleDir = null;
        let relativePath = null;
        let bytes;

        if (contentType.includes('application/json')) {
          const body = await readJsonBody(req, ALLOWED_IMPORT_JSON_FIELDS, MAX_IMPORT_JSON_BODY);
          workspaceId = validateWorkspaceId(body.workspaceId);
          filename = validateImportFilename(body.filename);
          if (body.bundleDir !== undefined) bundleDir = validateBundleDir(body.bundleDir);
          if (body.relativePath !== undefined) relativePath = normalizeRelativeWorkspacePath(body.relativePath, { fieldName: 'relativePath' });
          if (typeof body.contentBase64 !== 'string' || !/^[A-Za-z0-9+/=\s]*$/.test(body.contentBase64)) {
            fail(400, 'invalid contentBase64');
          }
          bytes = Buffer.from(body.contentBase64.replace(/\s+/g, ''), 'base64');
        } else {
          validateQueryParams(url.searchParams, ALLOWED_IMPORT_QUERY_KEYS);
          workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
          filename = validateImportFilename(url.searchParams.get('filename'));
          const rawBundleDir = url.searchParams.get('bundleDir');
          const rawRelPath = url.searchParams.get('relativePath');
          if (rawBundleDir !== null && rawBundleDir !== '') bundleDir = validateBundleDir(rawBundleDir);
          if (rawRelPath !== null && rawRelPath !== '') relativePath = normalizeRelativeWorkspacePath(rawRelPath, { fieldName: 'relativePath' });
          bytes = await readRawBody(req, MAX_IMPORT_RAW_BODY);
        }

        if (relativePath && !bundleDir) {
          fail(400, 'bundleDir required when relativePath is specified');
        }

        const workspace = resolveWorkspace(ctx, workspaceId);
        const workspaceReal = await resolveWorkspaceReal(workspace.path);
        const importsReal = await ensurePhytoryRuntimeSubdir(workspaceReal, 'imports');
        const sha256 = createHash('sha256').update(bytes).digest('hex');

        if (bundleDir) {
          let targetDirReal = await ensureSafeSubdir(importsReal, bundleDir);
          const relSegments = relativePath ? relativePath.segments : [filename];
          for (let i = 0; i < relSegments.length - 1; i += 1) {
            targetDirReal = await ensureSafeSubdir(targetDirReal, relSegments[i]);
          }
          const leafName = relSegments[relSegments.length - 1];
          const targetAbs = resolve(targetDirReal, leafName);
          let deduplicated = false;
          const existing = await lstat(targetAbs).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
          if (existing) {
            if (existing.isSymbolicLink() || !existing.isFile()) fail(403, 'unsafe import target');
            const existingHash = await hashFileSha256(await realpath(targetAbs), existing.size);
            if (existingHash === sha256) {
              deduplicated = true;
            }
          }
          if (!deduplicated) {
            await atomicWriteBytes(targetDirReal, leafName, bytes);
          }
          const normalizedSubPath = relSegments.join('/');
          return send(res, 200, {
            workspaceId,
            bundleDir,
            filename: leafName,
            relativePath: `.phytory/runtime/imports/${bundleDir}/${normalizedSubPath}`,
            size: bytes.length,
            sha256,
            deduplicated,
          });
        }

        const hashedFilename = deriveHashedImportFilename(filename, sha256);
        const targetAbs = resolve(importsReal, hashedFilename);
        let deduplicated = false;
        const existing = await lstat(targetAbs).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
        if (existing) {
          if (existing.isSymbolicLink() || !existing.isFile()) fail(403, 'unsafe import target');
          const existingHash = await hashFileSha256(await realpath(targetAbs), existing.size);
          if (existingHash === sha256) {
            deduplicated = true;
          }
        }
        if (!deduplicated) {
          await atomicWriteBytes(importsReal, hashedFilename, bytes);
        }
        return send(res, 200, {
          workspaceId,
          filename: hashedFilename,
          relativePath: `.phytory/runtime/imports/${hashedFilename}`,
          size: bytes.length,
          sha256,
          deduplicated,
        });
      }

      if (req.method === 'GET' && subpath === '/source-cache') {
        validateQueryParams(url.searchParams, ALLOWED_CACHE_GET_QUERY_KEYS);
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const rawSha = url.searchParams.get('sha256');
        const rawSourcePath = url.searchParams.get('sourcePath');
        if ((!rawSha || !rawSha.trim()) && (!rawSourcePath || !rawSourcePath.trim())) {
          fail(400, 'sha256 or sourcePath required');
        }
        const expectedSha = rawSha && rawSha.trim() ? validateSha256(rawSha, 'sha256') : null;
        const workspace = resolveWorkspace(ctx, workspaceId);
        const workspaceReal = await resolveWorkspaceReal(workspace.path);

        let currentSha256 = null;
        if (rawSourcePath && rawSourcePath.trim()) {
          const { targetReal, fileStat } = await resolveSafeWorkspaceFile(workspace.path, rawSourcePath, {
            fieldName: 'sourcePath',
          });
          currentSha256 = await hashFileSha256(targetReal, fileStat.size);
          if (expectedSha && currentSha256 && currentSha256 !== expectedSha) {
            return send(res, 200, {
              hit: false,
              stale: true,
              expectedSha256: expectedSha,
              currentSha256,
            });
          }
        }

        const effectiveSha = expectedSha ?? currentSha256;
        if (!effectiveSha) {
          return send(res, 200, { hit: false, stale: false });
        }

        const phytoryReal = await resolveOptionalExistingSubdir(workspaceReal, '.phytory');
        const runtimeReal = phytoryReal ? await resolveOptionalExistingSubdir(phytoryReal, 'runtime') : null;
        const cacheReal = runtimeReal ? await resolveOptionalExistingSubdir(runtimeReal, 'source-cache') : null;
        if (!cacheReal) {
          return send(res, 200, {
            hit: false,
            stale: false,
            sha256: effectiveSha,
            ...(currentSha256 ? { currentSha256 } : {}),
          });
        }

        const mdPath = resolve(cacheReal, `${effectiveSha}.md`);
        const mdStat = await lstat(mdPath).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
        if (!mdStat) {
          return send(res, 200, {
            hit: false,
            stale: false,
            sha256: effectiveSha,
            ...(currentSha256 ? { currentSha256 } : {}),
          });
        }
        if (mdStat.isSymbolicLink() || !mdStat.isFile()) {
          fail(403, 'unsafe source-cache file');
        }
        const mdReal = await realpath(mdPath);
        if (!mdReal.startsWith(cacheReal + sep)) {
          fail(403, 'source-cache file escapes workspace');
        }
        const content = await readFile(mdReal, 'utf8');
        let meta = undefined;
        const metaPath = resolve(cacheReal, `${effectiveSha}.meta.json`);
        const metaStat = await lstat(metaPath).catch(() => null);
        if (metaStat && !metaStat.isSymbolicLink() && metaStat.isFile()) {
          const metaReal = await realpath(metaPath).catch(() => null);
          if (metaReal && metaReal.startsWith(cacheReal + sep)) {
            meta = await readFile(metaReal, 'utf8').then(txt => JSON.parse(txt)).catch(() => undefined);
          }
        }
        return send(res, 200, {
          hit: true,
          stale: false,
          sha256: effectiveSha,
          relativePath: `.phytory/runtime/source-cache/${effectiveSha}.md`,
          content,
          ...(meta ? { meta } : {}),
        });
      }

      if (req.method === 'PUT' && subpath === '/source-cache') {
        const body = await readJsonBody(req, ALLOWED_CACHE_PUT_FIELDS, MAX_CACHE_CONTENT_BYTES + 64 * 1024);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const sourceSha256 = validateSha256(body.sourceSha256, 'sourceSha256');
        if (typeof body.content !== 'string') fail(400, 'string content required');
        const contentBytes = Buffer.from(body.content, 'utf8');
        if (contentBytes.length > MAX_CACHE_CONTENT_BYTES) fail(413, 'source-cache content too large');
        let normalizedSourcePath = null;
        const workspace = resolveWorkspace(ctx, workspaceId);
        if (typeof body.sourcePath === 'string' && body.sourcePath.trim()) {
          const checked = await resolveSafeWorkspaceFile(workspace.path, body.sourcePath, { fieldName: 'sourcePath' });
          normalizedSourcePath = checked.normalizedPath;
        }
        const format = typeof body.format === 'string' && body.format.trim().length <= 32 && !CONTROL_CHAR_RE.test(body.format)
          ? body.format.trim()
          : undefined;
        const workspaceReal = await resolveWorkspaceReal(workspace.path);
        const cacheReal = await ensurePhytoryRuntimeSubdir(workspaceReal, 'source-cache');
        const mdFilename = `${sourceSha256}.md`;
        await atomicWriteBytes(cacheReal, mdFilename, contentBytes);
        const metaObj = {
          sourceSha256,
          ...(normalizedSourcePath ? { sourcePath: normalizedSourcePath } : {}),
          ...(format ? { format } : {}),
          updatedAt: new Date().toISOString(),
        };
        await atomicWriteBytes(cacheReal, `${sourceSha256}.meta.json`, Buffer.from(JSON.stringify(metaObj, null, 2), 'utf8'));
        return send(res, 200, {
          workspaceId,
          sha256: sourceSha256,
          relativePath: `.phytory/runtime/source-cache/${mdFilename}`,
          size: contentBytes.length,
        });
      }

      if (req.method === 'GET' && subpath === '/workspace-read') {
        for (const key of url.searchParams.keys()) {
          if (!ALLOWED_READ_QUERY_KEYS.has(key)) fail(400, 'unknown query parameter');
        }
        if (url.searchParams.getAll('workspaceId').length > 1 || url.searchParams.getAll('path').length > 1) {
          fail(400, 'duplicate query parameter');
        }
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const { normalizedPath, segments } = validateWorkspaceReadPath(url.searchParams.get('path'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const { size, truncated, content } = await readBoundedWorkspaceFile(workspace.path, segments);
        return send(res, 200, {
          path: normalizedPath,
          name: basename(normalizedPath),
          size,
          truncated,
          content,
        });
      }

      if (req.method === 'POST' && subpath === '/open-path') {
        const body = await readJsonBody(req, ALLOWED_OPEN_PATH_FIELDS);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const workspaceStat = await stat(workspace.path).catch(() => null);
        if (!workspaceStat?.isDirectory()) {
          fail(404, 'workspace directory unavailable');
        }
        const workspaceReal = await realpath(workspace.path);
        let targetReal = workspaceReal;
        let normalizedPath = '.';
        if (typeof body.path === 'string' && body.path.trim() && body.path.trim() !== '.') {
          const parsed = normalizeRelativeWorkspacePath(body.path, { fieldName: 'path' });
          normalizedPath = parsed.normalizedPath;
          const candidate = resolve(workspaceReal, ...parsed.segments);
          if (candidate !== workspaceReal && !candidate.startsWith(workspaceReal + sep)) {
            fail(403, 'target escapes workspace');
          }
          const st = await lstat(candidate).catch(() => null);
          if (!st) fail(404, 'target path not found');
          if (st.isSymbolicLink()) fail(403, 'symbolic links cannot be opened directly');
          targetReal = await realpath(candidate);
          if (targetReal !== workspaceReal && !targetReal.startsWith(workspaceReal + sep)) {
            fail(403, 'target escapes workspace');
          }
        }
        if (typeof config.openPath === 'function') {
          await config.openPath(targetReal);
        } else {
          const spec = buildSystemOpenCommand(targetReal, { kind: 'path' });
          await execFileAsync(spec.command, spec.args, { shell: false });
        }
        return send(res, 200, {
          ok: true,
          workspaceId,
          path: normalizedPath,
          resolvedPath: targetReal,
        });
      }

      if (req.method !== 'POST' || subpath !== '/excerpts') {
        fail(404, 'not found');
      }
      const body = await readJsonBody(req);
      const workspaceId = validateWorkspaceId(body.workspaceId);
      const stem = validateExcerptId(body.id);
      const workspace = resolveWorkspace(ctx, workspaceId);

      let filename;
      let bytes;
      if (body.kind === 'text') {
        if (typeof body.content !== 'string' || !body.content.trim()) {
          fail(400, 'non-empty content required');
        }
        filename = `${stem}.md`;
        bytes = formatTextExcerptMarkdown(stem, body.content, body.provenance);
      } else if (body.kind === 'image') {
        filename = `${stem}.png`;
        bytes = decodePngPayload(body);
      } else {
        fail(400, 'invalid excerpt kind');
      }

      const workspaceStat = await stat(workspace.path).catch(() => null);
      if (!workspaceStat?.isDirectory()) {
        fail(404, 'workspace directory unavailable');
      }
      const workspaceReal = await realpath(workspace.path);
      const phytoryReal = await ensureSafeSubdir(workspaceReal, '.phytory');
      const materialsReal = await ensureSafeSubdir(phytoryReal, 'materials');
      await atomicWriteBytes(materialsReal, filename, bytes);

      return send(res, 200, {
        relativePath: `.phytory/materials/${filename}`,
        filename,
        workspaceId,
      });
    } catch (error) {
      send(res, error instanceof HostRouteError ? error.status : 500, {
        error: error instanceof HostRouteError ? error.message : 'material excerpt persistence failed',
      }, error instanceof HostRouteError ? error.headers : {});
    }
  };
}

export function registerMaterials(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/materials';
  const handler = createMaterialsHandler(ctx, config);
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: prefix, handler }), 'research material persistence');
}
