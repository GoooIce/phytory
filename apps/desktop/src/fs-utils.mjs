/**
 * Shared atomic filesystem writers and symlink-confined readers for desktop modules.
 */
import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
} from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export async function assertNoSymlinkPath(baseDir, relParts = []) {
  const baseStat = await lstat(baseDir).catch((e) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
  if (baseStat && (baseStat.isSymbolicLink() || !baseStat.isDirectory())) {
    const err = new Error(`Unsafe non-directory or symlink base: ${baseDir}`);
    err.code = 'ERR_UNSAFE_PATH';
    throw err;
  }
  let cur = resolve(baseDir);
  for (let i = 0; i < relParts.length; i += 1) {
    const seg = relParts[i];
    const next = resolve(cur, seg);
    if (next !== join(cur, seg)) {
      const err = new Error(`Path traversal rejected: ${seg}`);
      err.code = 'ERR_PATH_TRAVERSAL';
      throw err;
    }
    const st = await lstat(next).catch((e) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
    if (st) {
      if (st.isSymbolicLink()) {
        const err = new Error(`Symbolic link rejected: ${next}`);
        err.code = 'ERR_SYMLINK_REJECTED';
        throw err;
      }
      if (i < relParts.length - 1 && !st.isDirectory()) {
        const err = new Error(`Expected directory segment: ${next}`);
        err.code = 'ERR_UNSAFE_PATH';
        throw err;
      }
      if (i === relParts.length - 1 && !st.isFile()) {
        const err = new Error(`Expected regular file: ${next}`);
        err.code = 'ERR_UNSAFE_PATH';
        throw err;
      }
    }
    cur = next;
  }
  return cur;
}

export async function atomicWriteBytes(filePath, bytes, { mode = 0o600 } = {}) {
  const target = resolve(filePath);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const lst = await lstat(target).catch((e) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
  if (lst && lst.isSymbolicLink()) {
    const err = new Error(`Refusing atomic write over symlink: ${target}`);
    err.code = 'ERR_SYMLINK_REJECTED';
    throw err;
  }
  const tmp = join(parent, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(tmp, 'wx', mode);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tmp, target);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(tmp).catch(() => {});
  }
}

export async function atomicWriteJson(filePath, value, { mode = 0o600 } = {}) {
  await atomicWriteBytes(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode });
}

/**
 * Safely resolve a regular file beneath `rootDir` with segment-by-segment symlink
 * rejection and `realpath` confinement. Returns `{ status: 200, target }` or
 * `{ status: 403|404, reason }`.
 */
export async function resolveConfinedFile(rootDir, cleanRelPath, { resolvedRoot: preResolvedRoot = null } = {}) {
  const resolvedRoot =
    typeof preResolvedRoot === 'string' && preResolvedRoot
      ? preResolvedRoot
      : await realpath(resolve(rootDir)).catch(() => resolve(rootDir));
  const stripped = String(cleanRelPath || '').replace(/^\/+/, '');
  const segments = stripped ? stripped.split('/').filter(Boolean) : [];
  let cur = resolvedRoot;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === '.' || seg === '..' || seg.includes('\0') || seg.includes('\\')) {
      return { status: 403, reason: 'escape' };
    }
    const next = resolve(cur, seg);
    if (next !== cur + sep + seg) {
      return { status: 403, reason: 'escape' };
    }
    let st;
    try {
      st = await lstat(next);
    } catch (error) {
      if (error?.code === 'ENOENT') return { status: 404, reason: 'not_found' };
      throw error;
    }
    if (st.isSymbolicLink()) {
      return { status: 403, reason: 'symlink' };
    }
    if (i < segments.length - 1 && !st.isDirectory()) {
      return { status: 403, reason: 'not_directory' };
    }
    cur = next;
  }

  const finalStat = await lstat(cur).catch((e) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
  if (!finalStat) return { status: 404, reason: 'not_found' };
  if (finalStat.isSymbolicLink()) return { status: 403, reason: 'symlink' };
  if (!finalStat.isFile()) return { status: 403, reason: 'not_file' };

  const realTarget = await realpath(cur);
  if (realTarget !== resolvedRoot && !realTarget.startsWith(resolvedRoot + sep)) {
    return { status: 403, reason: 'escape' };
  }
  return { status: 200, target: realTarget };
}

/**
 * Safely read an asset beneath `rootDir` with segment-by-segment symlink rejection
 * and `realpath` confinement. Returns `{ status: 200, body, target }` or `{ status: 403|404 }`.
 */
export async function readConfinedAsset(rootDir, cleanRelPath, options = undefined) {
  const confined = await resolveConfinedFile(rootDir, cleanRelPath, options);
  if (confined.status !== 200) {
    return { status: confined.status };
  }
  const body = await readFile(confined.target);
  return { status: 200, body, target: confined.target };
}
