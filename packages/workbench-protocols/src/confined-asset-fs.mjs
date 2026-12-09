/**
 * Node-only filesystem reader for ADR-0022 Confined Asset Routes.
 *
 * Delegates strictly to the Hardened Local-FS Kernel under the mandatory
 * `'reject-all'` symlink policy, preserving the Confined Asset Route contract
 * shared by Electron desktop and the local `dsh` host.
 *
 * IMPORTANT: Node-only module (`node:fs/promises`, `node:path`). Do NOT import
 * from browser-bundled workbench UI code.
 */
import { CONFINED_MEDIA_MAX_BYTES } from './confined-asset-contract.mjs';
import { SYMLINK_POLICIES, readConfinedFile } from './hardened-local-fs.mjs';

/**
 * Read a confined asset beneath an authorized directory root (`panel/`,
 * validated dataset slot root, or registered workspace root) while enforcing
 * `'reject-all'` symlink rejection, `realpath` confinement, and strict pre/post
 * byte ceilings.
 */
export async function readConfinedRootAsset({
  rootDir,
  segments,
  mimeType,
  maxBytes = CONFINED_MEDIA_MAX_BYTES,
  headOnly = false,
} = {}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    // Check rootDir safety first so unsafe roots still return 403 even on empty segments.
    const rootProbe = await readConfinedFile({
      rootDir,
      segments: Array.isArray(segments) ? segments : [],
      symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      maxBytes,
      headOnly,
    });
    if (!rootProbe.ok && rootProbe.status === 403 && rootProbe.reason === 'unsafe_root') {
      return { ok: false, status: 403, reason: 'unsafe_root' };
    }
    return { ok: false, status: 404, reason: 'not_found' };
  }

  const res = await readConfinedFile({
    rootDir,
    segments,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    maxBytes,
    headOnly,
  });
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      reason: res.reason === 'too_large' ? 'payload_too_large' : res.reason,
    };
  }

  return {
    ok: true,
    status: 200,
    body: res.body,
    byteLength: res.byteLength,
    mimeType: mimeType || 'application/octet-stream',
    target: res.target,
  };
}
