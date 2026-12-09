/**
 * Desktop Main IPC handler for scoped workspace file opening (`phytory:workspace:open-path`).
 *
 * Security guarantees:
 * - Requires an explicit or registered workspace root (never opens arbitrary filesystem paths)
 * - Rejects filesystem roots (`/` or drive roots), null bytes, control chars, and `..` traversal
 * - Enforces strict `'reject-all'` symlink policy via the unified Hardened Local-FS kernel:
 *   rejects symlinked workspace roots and walks every path segment with `lstat` to reject
 *   any intermediate or target symbolic link inside the workspace root
 * - Verifies final `realpath` containment strictly inside the resolved workspace root before
 *   invoking `shell.openPath`
 */
import { stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  SYMLINK_POLICIES,
  normalizeConfinedSegments,
  resolveConfinedPath,
} from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs';

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function isInsideOrEqual(targetReal, rootReal) {
  return targetReal === rootReal || targetReal.startsWith(rootReal + sep);
}

async function resolveDirectoryRoot(rawRoot) {
  const checked = await resolveConfinedPath({
    rootDir: rawRoot,
    segments: [],
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    expect: 'directory',
    allowRootSelf: true,
  });
  return checked.ok ? checked.rootReal : null;
}

function splitRelativeSegments(rawRelative) {
  const parsed = normalizeConfinedSegments(rawRelative, { allowEmpty: true });
  return parsed.ok ? parsed.segments : null;
}

function normalizePayload(rawInput) {
  if (typeof rawInput === 'string') {
    return { targetPath: rawInput };
  }
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return null;
  }
  return {
    workspaceId: typeof rawInput.workspaceId === 'string' ? rawInput.workspaceId.trim() : '',
    workspaceRoot: typeof rawInput.workspaceRoot === 'string' ? rawInput.workspaceRoot.trim() : '',
    relativePath: typeof rawInput.relativePath === 'string'
      ? rawInput.relativePath.trim()
      : (typeof rawInput.path === 'string' ? rawInput.path.trim() : ''),
    targetPath: typeof rawInput.targetPath === 'string' ? rawInput.targetPath.trim() : '',
  };
}

/**
 * Resolve and verify a target path inside an authorized workspace root.
 */
export async function resolveScopedWorkspaceOpenTarget(rawInput, {
  resolveWorkspaceRootById,
  getRegisteredWorkspaceRoots,
} = {}) {
  const payload = normalizePayload(rawInput);
  if (!payload) {
    return { ok: false, error: '无效的路径请求参数' };
  }

  const registeredRaw = typeof getRegisteredWorkspaceRoots === 'function'
    ? await Promise.resolve(getRegisteredWorkspaceRoots()).catch(() => [])
    : [];
  const registeredRoots = [];
  if (Array.isArray(registeredRaw)) {
    for (const candidate of registeredRaw) {
      const real = await resolveDirectoryRoot(candidate);
      if (real) registeredRoots.push(real);
    }
  }

  let rawWorkspaceRoot = payload.workspaceRoot || '';
  if (!rawWorkspaceRoot && payload.workspaceId && typeof resolveWorkspaceRootById === 'function') {
    const resolvedById = await Promise.resolve(resolveWorkspaceRootById(payload.workspaceId)).catch(() => null);
    if (typeof resolvedById === 'string' && resolvedById.trim()) {
      rawWorkspaceRoot = resolvedById.trim();
    }
  }

  if (!rawWorkspaceRoot) {
    return { ok: false, error: '必须提供工作区根目录或已登记的工作区标识' };
  }

  const workspaceReal = await resolveDirectoryRoot(rawWorkspaceRoot);
  if (!workspaceReal) {
    return { ok: false, error: '无效的工作区根目录' };
  }

  if (registeredRoots.length > 0 && !registeredRoots.some((root) => isInsideOrEqual(workspaceReal, root))) {
    return { ok: false, error: '工作区根目录不在已登记范围内' };
  }

  let segments = null;
  if (payload.relativePath) {
    segments = splitRelativeSegments(payload.relativePath);
    if (!segments) {
      return { ok: false, error: '相对路径非法或包含越界段' };
    }
  } else if (payload.targetPath) {
    if (CONTROL_CHAR_RE.test(payload.targetPath)) {
      return { ok: false, error: '目标路径包含非法控制字符' };
    }
    if (!isAbsolute(payload.targetPath)) {
      segments = splitRelativeSegments(payload.targetPath);
      if (!segments) {
        return { ok: false, error: '相对路径非法或包含越界段' };
      }
    } else {
      const resolvedTarget = resolve(payload.targetPath);
      const rawRootResolved = resolve(rawWorkspaceRoot);
      let rel = relative(workspaceReal, resolvedTarget);
      if (rel.startsWith('..') || isAbsolute(rel)) {
        rel = relative(rawRootResolved, resolvedTarget);
      }
      if (rel.startsWith('..') || isAbsolute(rel)) {
        return { ok: false, error: '目标路径超出工作区根目录' };
      }
      segments = rel ? rel.split(/[\\/]+/).filter(Boolean) : [];
      if (segments.some((seg) => seg === '.' || seg === '..')) {
        return { ok: false, error: '目标路径包含越界段' };
      }
    }
  } else {
    return { ok: false, error: '缺少待打开的目标路径' };
  }

  const resolved = await resolveConfinedPath({
    rootDir: workspaceReal,
    segments,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    expect: 'any',
    allowRootSelf: true,
  });
  if (!resolved.ok) {
    if (resolved.reason === 'not_found') {
      return { ok: false, error: '目标文件或目录不存在' };
    }
    if (resolved.reason === 'symlink') {
      return { ok: false, error: '符号链接目标不可打开或越出工作区根目录' };
    }
    return { ok: false, error: '目标路径解析后越出工作区根目录' };
  }

  return { ok: true, targetPath: resolved.targetReal, workspaceRoot: workspaceReal };
}

/**
 * Check whether a dropped local filesystem path resides strictly inside an authorized
 * workspace root (without leaking arbitrary host paths outside the workspace).
 */
export async function resolveDroppedWorkspacePath(rawInput, {
  resolveWorkspaceRootById,
  getRegisteredWorkspaceRoots,
} = {}) {
  const payload = normalizePayload(rawInput);
  if (!payload || !payload.targetPath || CONTROL_CHAR_RE.test(payload.targetPath)) {
    return { ok: true, insideWorkspace: false };
  }

  let effectiveInput = payload;
  if (payload.workspaceId && typeof resolveWorkspaceRootById === 'function') {
    const resolvedById = await Promise.resolve(resolveWorkspaceRootById(payload.workspaceId)).catch(() => null);
    if (typeof resolvedById === 'string' && resolvedById.trim()) {
      effectiveInput = { ...payload, workspaceRoot: resolvedById.trim() };
    }
  }

  const resolved = await resolveScopedWorkspaceOpenTarget(effectiveInput, {
    resolveWorkspaceRootById,
    getRegisteredWorkspaceRoots,
  });
  if (!resolved.ok) {
    return { ok: true, insideWorkspace: false };
  }

  if (resolved.targetPath === resolved.workspaceRoot || !resolved.targetPath.startsWith(resolved.workspaceRoot + sep)) {
    return { ok: true, insideWorkspace: false };
  }

  const relPosix = relative(resolved.workspaceRoot, resolved.targetPath).split(sep).join('/');
  if (!relPosix || relPosix === '.' || relPosix.startsWith('..')) {
    return { ok: true, insideWorkspace: false };
  }

  const st = await stat(resolved.targetPath).catch(() => null);
  if (!st || (!st.isFile() && !st.isDirectory())) {
    return { ok: true, insideWorkspace: false };
  }

  return {
    ok: true,
    insideWorkspace: true,
    relativePath: relPosix,
    kind: st.isDirectory() ? 'directory' : 'file',
    size: st.isDirectory() ? 0 : st.size,
    mtimeMs: Math.floor(st.mtimeMs),
  };
}

export function registerWorkspaceOpenIpcHandler({
  ipcMain,
  isAllowedSender,
  openPath,
  resolveWorkspaceRootById,
  getRegisteredWorkspaceRoots,
}) {
  ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_OPEN_PATH, async (event, rawInput) => {
    if (!isAllowedSender(event)) throw new Error('Unauthorized IPC sender');
    const resolved = await resolveScopedWorkspaceOpenTarget(rawInput, {
      resolveWorkspaceRootById,
      getRegisteredWorkspaceRoots,
    });
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }
    const openErr = await openPath(resolved.targetPath);
    if (openErr) {
      return { ok: false, error: openErr };
    }
    return { ok: true, path: resolved.targetPath };
  });

  ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_RESOLVE_DROPPED_PATH, async (event, rawInput) => {
    if (!isAllowedSender(event)) throw new Error('Unauthorized IPC sender');
    return resolveDroppedWorkspacePath(rawInput, {
      resolveWorkspaceRootById,
      getRegisteredWorkspaceRoots,
    });
  });
}
