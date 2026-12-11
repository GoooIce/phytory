/**
 * Unified Node-only Hardened Local-FS Kernel for MIT Base (ADR-0014, ADR-0022, ADR-0024).
 *
 * Centralizes:
 *   1. Policy-explicit symlink-confined path resolution and bounded file reads:
 *      - `'reject-all'` (mandatory default): rejects filesystem-root mounts, symlinked roots,
 *        intermediate symlinks, target symlinks, and post-walk `realpath` escapes.
 *      - `'allow-contained-symlinks'` (strict opt-in for read-only workspace materials &
 *        academic inspection): rejects filesystem-root mounts and guarantees canonical
 *        `realpath` containment inside `realpath(rootDir)`.
 *   2. Keyed per-path async serial locking (`createSerialPathLock`).
 *   3. TOCTOU-safe atomic persistence with pre-`mkdir`, pre-`open`, and pre-`rename`
 *      symlink checks, umask-proof `handle.chmod(mode)`, `fsync`, optional parent-dir
 *      `fsync`, and guaranteed temp cleanup on failure.
 *
 * IMPORTANT: Node-only module (`node:crypto`, `node:fs/promises`, `node:path`).
 * Do NOT import from browser-bundled workbench UI code.
 */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const DEFAULT_MAX_PATH_LENGTH = 4096;

export const SYMLINK_POLICIES = Object.freeze({
  REJECT_ALL: 'reject-all',
  ALLOW_CONTAINED_SYMLINKS: 'allow-contained-symlinks',
});

export const DEFAULT_SYMLINK_POLICY = SYMLINK_POLICIES.REJECT_ALL;

export class HardenedLocalFsError extends Error {
  constructor(message, { code = 'ERR_UNSAFE_PATH', status = 403, reason = 'unsafe_path' } = {}) {
    super(message);
    this.name = 'HardenedLocalFsError';
    this.code = code;
    this.status = status;
    this.reason = reason;
  }
}

export function isValidSymlinkPolicy(policy) {
  return (
    policy === SYMLINK_POLICIES.REJECT_ALL
    || policy === SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS
  );
}

export function isFilesystemRootPath(resolvedPath) {
  if (typeof resolvedPath !== 'string' || !resolvedPath) return true;
  return dirname(resolvedPath) === resolvedPath;
}

function normalizeWindowsDriveCase(rawPath) {
  if (process.platform !== 'win32' || typeof rawPath !== 'string') return rawPath;
  return rawPath.replace(/^([A-Za-z]):/, (_, drive) => `${drive.toUpperCase()}:`);
}

function isInsideRoot(candidate, rootReal, allowRootSelf) {
  const normCandidate = normalizeWindowsDriveCase(candidate);
  const normRoot = normalizeWindowsDriveCase(rootReal);
  if (allowRootSelf && normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normCandidate.startsWith(prefix);
}

function isDirectChildSegment(cur, seg, next) {
  const expected = cur.endsWith(sep) ? `${cur}${seg}` : `${cur}${sep}${seg}`;
  return normalizeWindowsDriveCase(next) === normalizeWindowsDriveCase(expected);
}

function validateSegment(seg) {
  return (
    typeof seg === 'string'
    && seg.length > 0
    && seg !== '.'
    && seg !== '..'
    && !seg.includes('/')
    && !seg.includes('\\')
    && !CONTROL_CHAR_RE.test(seg)
  );
}

export function normalizeConfinedSegments(
  input,
  {
    allowEmpty = false,
    allowLeadingSlash = false,
    maxLength = DEFAULT_MAX_PATH_LENGTH,
  } = {},
) {
  if (Array.isArray(input)) {
    const segments = [];
    for (const seg of input) {
      if (!validateSegment(seg)) {
        return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
      }
      segments.push(seg);
    }
    if (segments.length === 0 && !allowEmpty) {
      return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
    }
    const normalizedPath = segments.join('/');
    if (normalizedPath.length > maxLength) {
      return { ok: false, status: 400, reason: 'invalid_path', code: 'ERR_INVALID_PATH' };
    }
    return { ok: true, segments, normalizedPath };
  }

  if (typeof input !== 'string' || CONTROL_CHAR_RE.test(input)) {
    return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
  }
  const trimmed = input.trim();
  if (!trimmed || trimmed === '.') {
    if (allowEmpty) return { ok: true, segments: [], normalizedPath: '' };
    return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
  }
  if (trimmed.length > maxLength) {
    return { ok: false, status: 400, reason: 'invalid_path', code: 'ERR_INVALID_PATH' };
  }
  if (/^[A-Za-z]:/.test(trimmed) || trimmed.includes('\\')) {
    return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
  }
  if (!allowLeadingSlash && trimmed.startsWith('/')) {
    return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
  }
  const stripped = allowLeadingSlash ? trimmed.replace(/^\/+/, '') : trimmed;
  if (!stripped) {
    if (allowEmpty) return { ok: true, segments: [], normalizedPath: '' };
    return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
  }
  const rawSegments = stripped.split('/');
  for (const seg of rawSegments) {
    if (!validateSegment(seg)) {
      return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
    }
  }
  return {
    ok: true,
    segments: rawSegments,
    normalizedPath: rawSegments.join('/'),
  };
}

async function checkNearestExistingAncestorDirectory(targetPath) {
  let probe = dirname(targetPath);
  while (probe && !isFilesystemRootPath(probe)) {
    let st = null;
    try {
      st = await lstat(probe);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
      }
    }
    if (st) {
      if (st.isSymbolicLink()) {
        return { ok: false, status: 403, reason: 'symlink_parent', code: 'ERR_SYMLINK_REJECTED' };
      }
      if (!st.isDirectory()) {
        return { ok: false, status: 403, reason: 'unsafe_parent', code: 'ERR_NOT_DIRECTORY' };
      }
      return { ok: true };
    }
    probe = dirname(probe);
  }
  return { ok: true };
}

export async function resolveConfinedPath({
  rootDir,
  segments: rawSegments,
  relativePath,
  symlinkPolicy = DEFAULT_SYMLINK_POLICY,
  rejectFinalSymlink = false,
  expect = 'file',
  allowRootSelf = false,
  allowMissing = false,
  allowMissingRoot = false,
  allowLeadingSlash = false,
} = {}) {
  if (!isValidSymlinkPolicy(symlinkPolicy)) {
    return { ok: false, status: 400, reason: 'invalid_policy', code: 'ERR_INVALID_POLICY' };
  }
  if (expect !== 'file' && expect !== 'directory' && expect !== 'any') {
    return { ok: false, status: 400, reason: 'invalid_expect', code: 'ERR_INVALID_PATH' };
  }
  if ((allowMissing || allowMissingRoot) && symlinkPolicy !== SYMLINK_POLICIES.REJECT_ALL) {
    return { ok: false, status: 400, reason: 'invalid_policy', code: 'ERR_INVALID_POLICY' };
  }

  if (typeof rootDir !== 'string' || !rootDir.trim() || CONTROL_CHAR_RE.test(rootDir)) {
    return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
  }
  const trimmedRoot = rootDir.trim();
  if (!isAbsolute(trimmedRoot)) {
    return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
  }
  const resolvedRootInput = resolve(trimmedRoot);
  if (isFilesystemRootPath(resolvedRootInput)) {
    return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
  }

  const segInput = rawSegments !== undefined ? rawSegments : relativePath;
  const parsedSegments = normalizeConfinedSegments(segInput, {
    allowEmpty: allowRootSelf,
    allowLeadingSlash,
  });
  if (!parsedSegments.ok) {
    return parsedSegments;
  }
  const { segments, normalizedPath } = parsedSegments;

  let rootLst = null;
  try {
    rootLst = await lstat(resolvedRootInput);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      if (allowMissingRoot && allowMissing) {
        const ancestorCheck = await checkNearestExistingAncestorDirectory(resolvedRootInput);
        if (!ancestorCheck.ok) return ancestorCheck;
        let cur = resolvedRootInput;
        for (const seg of segments) {
          const next = resolve(cur, seg);
          if (!isDirectChildSegment(cur, seg, next)) {
            return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
          }
          cur = next;
        }
        return {
          ok: true,
          status: 200,
          rootReal: resolvedRootInput,
          targetPath: cur,
          targetReal: cur,
          exists: false,
          stat: null,
          normalizedPath,
          segments,
        };
      }
      return { ok: false, status: 404, reason: 'root_not_found', code: 'ERR_ROOT_NOT_FOUND' };
    }
    return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
  }

  if (symlinkPolicy === SYMLINK_POLICIES.REJECT_ALL) {
    if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
      return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
    }
  }

  let rootReal;
  try {
    rootReal = await realpath(resolvedRootInput);
  } catch {
    return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
  }
  if (isFilesystemRootPath(rootReal)) {
    return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
  }

  let rootStat = rootLst;
  if (symlinkPolicy === SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS) {
    rootStat = await stat(rootReal).catch(() => null);
    if (!rootStat?.isDirectory()) {
      return { ok: false, status: 403, reason: 'unsafe_root', code: 'ERR_UNSAFE_ROOT' };
    }
  }

  if (segments.length === 0) {
    if (!allowRootSelf || expect === 'file') {
      return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
    }
    return {
      ok: true,
      status: 200,
      rootReal,
      targetPath: rootReal,
      targetReal: rootReal,
      exists: true,
      stat: rootStat,
      normalizedPath: '',
      segments: [],
    };
  }

  let cur = rootReal;
  let leafLstat = null;
  let missingReached = false;
  let deepestExisting = rootReal;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const next = resolve(cur, seg);
    if (!isDirectChildSegment(cur, seg, next)) {
      return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
    }

    if (missingReached) {
      cur = next;
      continue;
    }

    let st;
    try {
      st = await lstat(next);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        if (allowMissing) {
          missingReached = true;
          cur = next;
          continue;
        }
        return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
      }
      return { ok: false, status: 403, reason: 'stat_failed', code: 'ERR_IO_FAILED' };
    }

    const isFinal = i === segments.length - 1;
    if (st.isSymbolicLink()) {
      if (symlinkPolicy === SYMLINK_POLICIES.REJECT_ALL) {
        return { ok: false, status: 403, reason: 'symlink', code: 'ERR_SYMLINK_REJECTED' };
      }
      if (isFinal && rejectFinalSymlink) {
        return { ok: false, status: 403, reason: 'symlink', code: 'ERR_SYMLINK_REJECTED' };
      }
      const linkReal = await realpath(next).catch(() => null);
      if (!linkReal || !isInsideRoot(linkReal, rootReal, allowRootSelf)) {
        return { ok: false, status: 403, reason: 'symlink', code: 'ERR_SYMLINK_REJECTED' };
      }
    } else if (!isFinal) {
      if (!st.isDirectory()) {
        return { ok: false, status: 403, reason: 'not_directory', code: 'ERR_NOT_DIRECTORY' };
      }
    } else {
      if (expect === 'file' && !st.isFile()) {
        return { ok: false, status: 403, reason: 'not_file', code: 'ERR_NOT_FILE' };
      }
      if (expect === 'directory' && !st.isDirectory()) {
        return { ok: false, status: 403, reason: 'not_directory', code: 'ERR_NOT_DIRECTORY' };
      }
      leafLstat = st;
    }

    cur = next;
    deepestExisting = next;
  }

  if (missingReached) {
    const existingReal = await realpath(deepestExisting).catch(() => null);
    if (!existingReal || !isInsideRoot(existingReal, rootReal, true)) {
      return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
    }
    return {
      ok: true,
      status: 200,
      rootReal,
      targetPath: cur,
      targetReal: cur,
      exists: false,
      stat: null,
      normalizedPath,
      segments,
    };
  }

  let targetReal;
  try {
    targetReal = await realpath(cur);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
    }
    return { ok: false, status: 403, reason: 'stat_failed', code: 'ERR_IO_FAILED' };
  }

  if (!isInsideRoot(targetReal, rootReal, allowRootSelf)) {
    return { ok: false, status: 403, reason: 'escape', code: 'ERR_PATH_ESCAPE' };
  }

  const finalStat =
    symlinkPolicy === SYMLINK_POLICIES.REJECT_ALL && leafLstat
      ? leafLstat
      : await stat(targetReal).catch(() => null);
  if (!finalStat) {
    return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
  }
  if (expect === 'file' && !finalStat.isFile()) {
    return { ok: false, status: 403, reason: 'not_file', code: 'ERR_NOT_FILE' };
  }
  if (expect === 'directory' && !finalStat.isDirectory()) {
    return { ok: false, status: 403, reason: 'not_directory', code: 'ERR_NOT_DIRECTORY' };
  }

  return {
    ok: true,
    status: 200,
    rootReal,
    targetPath: cur,
    targetReal,
    exists: true,
    stat: finalStat,
    normalizedPath,
    segments,
  };
}

function checkByteSize(byteLength, maxBytes) {
  if (maxBytes === undefined || maxBytes === null) return { ok: true };
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { ok: false, status: 400, reason: 'invalid_max_bytes', code: 'ERR_INVALID_PATH' };
  }
  if (typeof byteLength !== 'number' || !Number.isFinite(byteLength) || byteLength < 0) {
    return { ok: false, status: 400, reason: 'invalid_size', code: 'ERR_INVALID_PATH' };
  }
  if (byteLength > maxBytes) {
    return { ok: false, status: 413, reason: 'too_large', code: 'ERR_TOO_LARGE' };
  }
  return { ok: true };
}

export async function readConfinedFile({
  rootDir,
  segments,
  relativePath,
  symlinkPolicy = DEFAULT_SYMLINK_POLICY,
  maxBytes = null,
  headOnly = false,
  encoding = null,
  signal = null,
  allowLeadingSlash = false,
} = {}) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Confined file read aborted');
  }

  const resolved = await resolveConfinedPath({
    rootDir,
    segments,
    relativePath,
    symlinkPolicy,
    expect: 'file',
    allowRootSelf: false,
    allowMissing: false,
    allowLeadingSlash,
  });
  if (!resolved.ok) {
    return resolved;
  }

  const preSize = checkByteSize(resolved.stat.size, maxBytes);
  if (!preSize.ok) {
    return preSize;
  }

  if (headOnly) {
    return {
      ok: true,
      status: 200,
      body: null,
      byteLength: resolved.stat.size,
      target: resolved.targetReal,
      rootReal: resolved.rootReal,
      stat: resolved.stat,
      normalizedPath: resolved.normalizedPath,
    };
  }

  let buf;
  try {
    buf = await readFile(resolved.targetReal);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: false, status: 404, reason: 'not_found', code: 'ERR_NOT_FOUND' };
    }
    return { ok: false, status: 403, reason: 'read_failed', code: 'ERR_IO_FAILED' };
  }

  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Confined file read aborted');
  }

  const postSize = checkByteSize(buf.length, maxBytes);
  if (!postSize.ok) {
    return postSize;
  }

  return {
    ok: true,
    status: 200,
    body: encoding ? buf.toString(encoding) : buf,
    byteLength: buf.length,
    target: resolved.targetReal,
    rootReal: resolved.rootReal,
    stat: resolved.stat,
    normalizedPath: resolved.normalizedPath,
  };
}

export function createSerialPathLock({ normalizeAsPath = false, normalizeKey = null } = {}) {
  const queues = new Map();
  const resolveKey = (rawKey) => {
    const str = String(rawKey ?? '');
    if (typeof normalizeKey === 'function') return String(normalizeKey(str));
    return normalizeAsPath ? resolve(str) : str;
  };

  return {
    get activeCount() {
      return queues.size;
    },
    async withLock(rawKey, action) {
      if (typeof action !== 'function') {
        throw new TypeError('withLock requires an action function');
      }
      const key = resolveKey(rawKey);
      const prev = queues.get(key) ?? Promise.resolve();
      let release;
      const gate = new Promise((resolveGate) => {
        release = resolveGate;
      });
      const tail = prev.then(() => gate);
      queues.set(key, tail);
      await prev;
      try {
        return await action();
      } finally {
        release();
        if (queues.get(key) === tail) {
          queues.delete(key);
        }
      }
    },
  };
}

function assertValidFileMode(mode, label) {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
    throw new TypeError(`${label} must be an integer permission mode between 0o000 and 0o777`);
  }
}

function toContentBuffer(content) {
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  }
  if (typeof content === 'string') return Buffer.from(content, 'utf8');
  throw new TypeError('atomicWriteFile content must be a string, Buffer, or Uint8Array');
}

function buildConfinedFailureError(res) {
  switch (res.reason) {
    case 'symlink':
    case 'symlink_parent':
      return new HardenedLocalFsError('Symbolic link rejected on hardened local-fs operation', {
        code: 'ERR_SYMLINK_REJECTED',
        status: 403,
        reason: res.reason,
      });
    case 'unsafe_root':
      return new HardenedLocalFsError('Unsafe or symlinked root directory rejected', {
        code: 'ERR_UNSAFE_ROOT',
        status: 403,
        reason: res.reason,
      });
    case 'root_not_found':
      return new HardenedLocalFsError('Root directory does not exist', {
        code: 'ERR_ROOT_NOT_FOUND',
        status: 404,
        reason: res.reason,
      });
    case 'not_directory':
    case 'unsafe_parent':
      return new HardenedLocalFsError('Expected directory path segment', {
        code: 'ERR_NOT_DIRECTORY',
        status: 403,
        reason: res.reason,
      });
    case 'not_file':
      return new HardenedLocalFsError('Target path is not a regular file', {
        code: 'ERR_NOT_FILE',
        status: 403,
        reason: res.reason,
      });
    default:
      return new HardenedLocalFsError(`Unsafe path rejected (${res.reason || 'escape'})`, {
        code: res.code || 'ERR_PATH_ESCAPE',
        status: res.status || 403,
        reason: res.reason || 'escape',
      });
  }
}

export async function assertNoSymlinkFileTarget(input) {
  const opts = typeof input === 'string' ? { filePath: input } : (input ?? {});
  const {
    filePath = null,
    rootDir = null,
    segments,
    relativePath,
    allowMissingRoot = true,
  } = opts;

  if (rootDir !== null && rootDir !== undefined) {
    const res = await resolveConfinedPath({
      rootDir,
      segments,
      relativePath,
      symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      expect: 'file',
      allowRootSelf: false,
      allowMissing: true,
      allowMissingRoot,
    });
    if (!res.ok) {
      throw buildConfinedFailureError(res);
    }
    return {
      targetPath: res.targetPath,
      parentDir: dirname(res.targetPath),
      rootReal: res.rootReal,
      exists: res.exists,
    };
  }

  if (typeof filePath !== 'string' || !filePath.trim() || CONTROL_CHAR_RE.test(filePath)) {
    throw new HardenedLocalFsError('Invalid target file path', {
      code: 'ERR_INVALID_PATH',
      status: 400,
      reason: 'invalid_path',
    });
  }

  const targetPath = resolve(filePath.trim());
  if (isFilesystemRootPath(targetPath)) {
    throw new HardenedLocalFsError('Refusing filesystem root as file target', {
      code: 'ERR_UNSAFE_ROOT',
      status: 403,
      reason: 'unsafe_target',
    });
  }

  const parentDir = dirname(targetPath);
  let probe = parentDir;
  while (probe && !isFilesystemRootPath(probe)) {
    let st = null;
    try {
      st = await lstat(probe);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (st) {
      if (st.isSymbolicLink()) {
        throw new HardenedLocalFsError(`Symbolic link parent directory rejected: ${probe}`, {
          code: 'ERR_SYMLINK_REJECTED',
          status: 403,
          reason: 'symlink_parent',
        });
      }
      if (!st.isDirectory()) {
        throw new HardenedLocalFsError(`Non-directory parent path rejected: ${probe}`, {
          code: 'ERR_NOT_DIRECTORY',
          status: 403,
          reason: 'unsafe_parent',
        });
      }
      break;
    }
    probe = dirname(probe);
  }

  let fileStat = null;
  try {
    fileStat = await lstat(targetPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (fileStat) {
    if (fileStat.isSymbolicLink()) {
      throw new HardenedLocalFsError(`Symbolic link target file rejected: ${targetPath}`, {
        code: 'ERR_SYMLINK_REJECTED',
        status: 403,
        reason: 'symlink_target',
      });
    }
    if (!fileStat.isFile()) {
      throw new HardenedLocalFsError(`Target path is not a regular file: ${targetPath}`, {
        code: 'ERR_NOT_FILE',
        status: 403,
        reason: 'unsafe_target',
      });
    }
  }

  return {
    targetPath,
    parentDir,
    rootReal: null,
    exists: Boolean(fileStat),
  };
}

export async function atomicWriteFile({
  filePath = null,
  rootDir = null,
  segments,
  relativePath,
  content,
  mode = 0o600,
  dirMode = 0o700,
  syncDir = false,
  allowMissingRoot = true,
  beforeRename = null,
} = {}) {
  assertValidFileMode(mode, 'mode');
  assertValidFileMode(dirMode, 'dirMode');
  const buffer = toContentBuffer(content);

  const preCheck = await assertNoSymlinkFileTarget({
    filePath,
    rootDir,
    segments,
    relativePath,
    allowMissingRoot,
  });

  await mkdir(preCheck.parentDir, { recursive: true, mode: dirMode });

  const openCheck = await assertNoSymlinkFileTarget({
    filePath,
    rootDir,
    segments,
    relativePath,
    allowMissingRoot: false,
  });

  const temporary = join(openCheck.parentDir, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporary, 'wx', mode);
    await handle.chmod(mode);
    await handle.writeFile(buffer);
    await handle.sync();
    await handle.close();
    handle = undefined;

    if (typeof beforeRename === 'function') {
      await beforeRename({
        target: openCheck.targetPath,
        temporary,
        parentDir: openCheck.parentDir,
      });
    }

    await assertNoSymlinkFileTarget({
      filePath,
      rootDir,
      segments,
      relativePath,
      allowMissingRoot: false,
    });

    await rename(temporary, openCheck.targetPath);

    if (syncDir) {
      let dirHandle;
      try {
        dirHandle = await open(openCheck.parentDir, 'r');
        await dirHandle.sync();
      } catch {
        // Directory fsync may be unsupported on virtual filesystems or Windows.
      } finally {
        if (dirHandle) await dirHandle.close().catch(() => {});
      }
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    const parentStat = await lstat(openCheck.parentDir).catch(() => null);
    if (parentStat && !parentStat.isSymbolicLink() && parentStat.isDirectory()) {
      await unlink(temporary).catch(() => {});
    }
  }

  return openCheck.targetPath;
}

export async function atomicWriteJsonFile({
  value,
  indent = 2,
  ...options
} = {}) {
  return atomicWriteFile({
    ...options,
    content: `${JSON.stringify(value, null, indent)}\n`,
  });
}
