import { defaultMaterialsHost } from '../host-bridge.ts';
import type { WorkbenchNode } from '../model.ts';
import {
  matchFileReferenceCandidates,
  type FileReferenceCandidateItem,
  type MaterialsHost,
  type WorkspaceMatchResult,
} from './host.ts';
import type { MaterialEntry, WorkspacePathStatus } from './types.ts';

export { matchFileReferenceCandidates, type FileReferenceCandidateItem, type WorkspaceMatchResult };

export async function resolveWorkspaceMatch(
  workspaceId: string | undefined,
  name: string,
  isDirectory = false,
  host: MaterialsHost = defaultMaterialsHost,
): Promise<WorkspaceMatchResult> {
  if (!workspaceId) {
    return { workspacePathStatus: 'unmatched', workspacePathCandidates: [] };
  }
  try {
    const res = await host.findWorkspaceMatches(workspaceId, name, isDirectory);
    return {
      workspacePath: res.workspacePath,
      workspacePathStatus: res.status,
      workspacePathCandidates: Array.isArray(res.candidates) ? res.candidates : [],
      ...(res.reason ? { reason: res.reason } : {}),
    };
  } catch {
    return { workspacePathStatus: 'unmatched', workspacePathCandidates: [] };
  }
}

export function resolveNodeWorkspacePath(
  node: WorkbenchNode,
  fallbackName: string,
  entry?: MaterialEntry,
): { resolvedPath: string; status: WorkspacePathStatus; isDirectory: boolean } {
  const metaStatus: WorkspacePathStatus = node.data.workspacePathStatus ?? (node.data.workspacePath ? 'matched' : 'unmatched');
  const baseWorkspacePath = typeof node.data.workspacePath === 'string' && node.data.workspacePath.trim()
    ? node.data.workspacePath.trim().replaceAll('\\', '/').replace(/\/+$/, '')
    : undefined;

  if (entry) {
    const normalizedEntryPath = entry.path.replaceAll('\\', '/').replace(/^\/+/, '');
    if (baseWorkspacePath) {
      const folderTitle = (node.data.materialPreview as { title?: string } | undefined)?.title
        ?? (node.data.researchFile as { name?: string } | undefined)?.name
        ?? node.data.attachmentNames[0]
        ?? '';
      const prefix = folderTitle ? `${folderTitle.replaceAll('\\', '/').replace(/\/+$/, '')}/` : '';
      const rel = prefix && normalizedEntryPath.startsWith(prefix)
        ? normalizedEntryPath.slice(prefix.length)
        : normalizedEntryPath;
      return {
        resolvedPath: rel ? `${baseWorkspacePath}/${rel}` : baseWorkspacePath,
        status: metaStatus,
        isDirectory: false,
      };
    }
    return {
      resolvedPath: normalizedEntryPath || entry.name,
      status: 'unmatched',
      isDirectory: false,
    };
  }

  const isDirectory = (node.data.materialPreview as { kind?: string } | undefined)?.kind === 'folder'
    || (node.data.researchFile as { kind?: string } | undefined)?.kind === 'local-folder'
    || Array.isArray(node.data.entries);
  if (baseWorkspacePath) {
    return { resolvedPath: baseWorkspacePath, status: metaStatus, isDirectory };
  }
  return { resolvedPath: fallbackName, status: metaStatus, isDirectory };
}

export function formatByteSize(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '未知大小';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const WORKSPACE_PATH_ERROR = '工作区路径无效：仅支持工作区内相对路径，不允许包含 ..、反斜杠或绝对路径。';

export function validateWorkspacePathDraft(
  raw: string,
): { valid: true; normalized?: string } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, normalized: undefined };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(trimmed)) {
    return { valid: false, error: WORKSPACE_PATH_ERROR };
  }
  if (trimmed.includes('\\') || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
    return { valid: false, error: WORKSPACE_PATH_ERROR };
  }
  const normalized = trimmed.replace(/\/+$/, '');
  if (!normalized) {
    return { valid: false, error: WORKSPACE_PATH_ERROR };
  }
  const segments = normalized.split('/');
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
    return { valid: false, error: WORKSPACE_PATH_ERROR };
  }
  return { valid: true, normalized };
}
