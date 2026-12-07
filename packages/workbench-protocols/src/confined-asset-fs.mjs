/**
 * Node-only filesystem reader for ADR-0022 Confined Asset Routes.
 *
 * Strictly confined, symlink-rejecting, realpath-verified, byte-capped disk
 * reader shared by:
 *   - Electron desktop domain-pack manager (`apps/desktop/src/domain-packs/pack-manager.mjs`)
 *   - Local `dsh` host parity route (`workbench/dsh/domain-pack-runtime.mjs`)
 *
 * IMPORTANT: Node-only module (`node:fs/promises`, `node:path`). Do NOT import
 * from browser-bundled workbench UI code.
 */
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import {
  CONFINED_MEDIA_MAX_BYTES,
  checkConfinedAssetSize,
} from './confined-asset-contract.mjs';

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Read a confined asset beneath an authorized directory root (`panel/`,
 * validated dataset slot root, or registered workspace root) while walking
 * every path segment with `lstat`, rejecting any symbolic link or escape via
 * `realpath`, and enforcing a strict byte ceiling before and after reading.
 */
export async function readConfinedRootAsset({
  rootDir,
  segments,
  mimeType,
  maxBytes = CONFINED_MEDIA_MAX_BYTES,
  headOnly = false,
} = {}) {
  if (typeof rootDir !== 'string' || !rootDir.trim() || CONTROL_CHAR_RE.test(rootDir)) {
    return { ok: false, status: 403, reason: 'unsafe_root' };
  }
  const trimmedRoot = rootDir.trim();
  if (!isAbsolute(trimmedRoot)) {
    return { ok: false, status: 403, reason: 'unsafe_root' };
  }
  const resolvedRootInput = resolve(trimmedRoot);
  if (dirname(resolvedRootInput) === resolvedRootInput) {
    return { ok: false, status: 403, reason: 'unsafe_root' };
  }
  if (!Array.isArray(segments) || segments.length === 0) {
    return { ok: false, status: 404, reason: 'not_found' };
  }

  let rootLst;
  try {
    rootLst = await lstat(resolvedRootInput);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, status: 404, reason: 'root_not_found' };
    return { ok: false, status: 403, reason: 'unsafe_root' };
  }
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    return { ok: false, status: 403, reason: 'unsafe_root' };
  }

  let realRoot;
  try {
    realRoot = await realpath(resolvedRootInput);
  } catch {
    return { ok: false, status: 403, reason: 'unsafe_root' };
  }
  if (dirname(realRoot) === realRoot) {
    return { ok: false, status: 403, reason: 'unsafe_root' };
  }

  let cur = realRoot;
  let leafStat = null;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (
      typeof seg !== 'string' ||
      !seg ||
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('\\') ||
      CONTROL_CHAR_RE.test(seg)
    ) {
      return { ok: false, status: 403, reason: 'escape' };
    }
    const next = resolve(cur, seg);
    if (next !== cur + sep + seg) {
      return { ok: false, status: 403, reason: 'escape' };
    }
    let st;
    try {
      st = await lstat(next);
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: false, status: 404, reason: 'not_found' };
      return { ok: false, status: 403, reason: 'stat_failed' };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, status: 403, reason: 'symlink' };
    }
    if (i < segments.length - 1) {
      if (!st.isDirectory()) return { ok: false, status: 403, reason: 'not_directory' };
    } else {
      if (!st.isFile()) return { ok: false, status: 403, reason: 'not_file' };
      leafStat = st;
    }
    cur = next;
  }

  let realTarget;
  try {
    realTarget = await realpath(cur);
  } catch {
    return { ok: false, status: 404, reason: 'not_found' };
  }
  if (!realTarget.startsWith(realRoot + sep)) {
    return { ok: false, status: 403, reason: 'escape' };
  }

  const preSize = checkConfinedAssetSize(leafStat.size, maxBytes);
  if (!preSize.ok) {
    return { ok: false, status: preSize.status, reason: preSize.reason };
  }

  if (headOnly) {
    return {
      ok: true,
      status: 200,
      body: null,
      byteLength: leafStat.size,
      mimeType: mimeType || 'application/octet-stream',
      target: realTarget,
    };
  }

  let body;
  try {
    body = await readFile(realTarget);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, status: 404, reason: 'not_found' };
    return { ok: false, status: 403, reason: 'read_failed' };
  }
  const postSize = checkConfinedAssetSize(body.length, maxBytes);
  if (!postSize.ok) {
    return { ok: false, status: postSize.status, reason: postSize.reason };
  }

  return {
    ok: true,
    status: 200,
    body,
    byteLength: body.length,
    mimeType: mimeType || 'application/octet-stream',
    target: realTarget,
  };
}
