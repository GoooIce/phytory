import { useWorkbench } from '../../store.ts';
import { canWriteGraph } from '../canvas-graph-transaction.ts';
import type { CanvasMaterialPreview } from '../canvas-material-import.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { defaultMaterialsHost } from '../host-bridge.ts';
import type { WorkbenchNode } from '../model.ts';
import { parseDelimitedPreview, parseDelimitedProfile } from './delimited-parser.ts';
import type { MaterialsHost } from './host.ts';
import { extractHtmlSkeleton } from './html-sanitizer.ts';
import { extractMarkdownOutline } from './plugins/markdown.ts';
import {
  buildReferenceSourceNode,
  resolveReferenceCardPosition,
} from './reference-lifecycle.ts';
import { defaultMaterialRegistry } from './registry.ts';
import {
  hydrateWorkspaceFileSkeleton,
  type HydratedSkeletonPatch,
} from './skeleton-hydration.ts';
import { countLinesInText, decodeTextBytes } from './text-encoding.ts';
import type { MaterialKind, MaterialOutlineItem, MaterialSummaryResult } from './types.ts';
import { validateWorkspacePathDraft } from './workspace-match.ts';

export interface WorkspaceArtifactRef {
  kind: string;
  workspace_path: string;
  label?: string;
}

export interface WorkspaceArtifactPreviewData {
  content?: string;
  size?: number;
  truncated?: boolean;
  skeleton?: HydratedSkeletonPatch;
}

export type WorkspaceArtifactPreviewInput = string | WorkspaceArtifactPreviewData | undefined;

export interface MountWorkspaceArtifactResult {
  nodeId: string;
  alreadyMounted: boolean;
}

const MAX_SVG_ARTIFACT_PREVIEW_BYTES = 256 * 1024;

function basenameOf(normalizedPath: string): string {
  const idx = normalizedPath.lastIndexOf('/');
  return idx >= 0 ? normalizedPath.slice(idx + 1) : normalizedPath;
}

function normalizePreviewInput(preview: WorkspaceArtifactPreviewInput): WorkspaceArtifactPreviewData {
  if (typeof preview === 'string') {
    return { content: preview };
  }
  return preview ?? {};
}

function validateRequiredWorkspacePath(rawPath: string): string {
  const checked = validateWorkspacePathDraft(rawPath);
  if (!checked.valid) {
    throw new Error(checked.error);
  }
  if (!checked.normalized) {
    throw new Error('工作区路径不能为空');
  }
  return checked.normalized;
}

/** Find an already-mounted matched `@path` file card for the exact workspace path. */
export function findMountedWorkspaceArtifactNode(
  nodes: readonly WorkbenchNode[],
  workspacePath: string,
): WorkbenchNode | undefined {
  const checked = validateWorkspacePathDraft(workspacePath);
  if (!checked.valid || !checked.normalized) return undefined;
  const target = checked.normalized;
  return nodes.find(node =>
    !node.data.archived
    && node.data.kind === 'file'
    && node.data.workspacePath === target
    && (node.data.workspacePathStatus === 'matched' || node.data.workspacePathStatus === undefined),
  );
}

/** Pure builder for a zero-upload `@path` Canvas material card referencing a workspace artifact. */
export function buildWorkspaceArtifactFileNode(
  sourceNode: WorkbenchNode,
  artifact: WorkspaceArtifactRef,
  previewInput?: WorkspaceArtifactPreviewInput,
  options?: { id?: string; existingNodes?: readonly WorkbenchNode[]; now?: string },
): WorkbenchNode {
  const normalizedPath = validateRequiredWorkspacePath(artifact.workspace_path);
  const basename = basenameOf(normalizedPath);
  const plugin = defaultMaterialRegistry.resolve({ name: basename });
  const classifiedKind = (plugin.classifyKind?.({ name: basename }) ?? plugin.kind) as Exclude<CanvasMaterialPreview['kind'], 'folder'> | 'pdf';
  const legacyFormat = plugin.detectLegacyFormat?.({ name: basename });
  const previewData = normalizePreviewInput(previewInput);
  const previewText = typeof previewData.content === 'string' ? previewData.content : undefined;
  const size = typeof previewData.size === 'number' && Number.isFinite(previewData.size)
    ? previewData.size
    : previewData.skeleton?.size;
  const now = options?.now ?? new Date().toISOString();
  const id = options?.id ?? `artifact-file-${crypto.randomUUID()}`;
  const position = resolveReferenceCardPosition({
    mode: 'adjacent-below',
    anchor: sourceNode,
    occupied: options?.existingNodes ?? [sourceNode],
  });

  let effectiveKind: MaterialKind = classifiedKind;
  let skeleton: HydratedSkeletonPatch | MaterialSummaryResult | undefined = previewData.skeleton;

  if (classifiedKind !== 'pdf' && !skeleton) {
    const previewKind: MaterialKind = classifiedKind === 'file' && previewText !== undefined
      ? 'text'
      : classifiedKind;
    effectiveKind = previewKind;
    let lineCount: number | undefined;
    let outline: MaterialOutlineItem[] | undefined;
    let table: CanvasMaterialPreview['table'] | undefined;
    let profile: CanvasMaterialPreview['profile'] | undefined;
    let imageDataUrl: string | undefined;

    if (previewText !== undefined) {
      if (previewKind === 'table') {
        const rawTable = parseDelimitedPreview(previewText, basename, 5, {
          sourceTruncated: previewData.truncated,
        });
        const rawProfile = parseDelimitedProfile(previewText, basename, {
          sourceTruncated: previewData.truncated,
          ...(typeof size === 'number' ? { totalBytes: size } : {}),
        });
        table = { ...rawTable, rows: rawTable.rows.slice(0, 5) };
        profile = { ...rawProfile, rows: rawProfile.rows.slice(0, 5) };
      } else if (previewKind === 'image' && basename.toLowerCase().endsWith('.svg') && previewText.includes('<svg')) {
        imageDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewText)}`;
      } else if (previewKind === 'markdown') {
        lineCount = countLinesInText(previewText);
        const extractedOutline = extractMarkdownOutline(previewText);
        if (extractedOutline.length > 0) outline = extractedOutline;
      } else if (previewKind === 'html') {
        const htmlSkeleton = extractHtmlSkeleton(previewText);
        lineCount = htmlSkeleton.lineCount;
        if (htmlSkeleton.outline.length > 0) outline = htmlSkeleton.outline;
      } else if (previewKind === 'text') {
        lineCount = countLinesInText(previewText);
      }
    }

    skeleton = {
      kind: previewKind,
      title: basename,
      ...(typeof size === 'number' ? { size } : {}),
      ...(legacyFormat ? { legacyFormat } : {}),
      ...(typeof lineCount === 'number' ? { lineCount } : {}),
      ...(outline ? { outline } : {}),
      ...(table ? { table } : {}),
      ...(profile ? { profile } : {}),
      ...(imageDataUrl ? { imageDataUrl } : {}),
    };
  }

  return buildReferenceSourceNode({
    id,
    position,
    width: 408,
    name: basename,
    kind: effectiveKind,
    sourceOrigin: 'workspace-ref',
    workspacePath: normalizedPath,
    workspacePathStatus: 'matched',
    workspacePathCandidates: [normalizedPath],
    ...(typeof size === 'number' ? { size } : {}),
    ...(legacyFormat ? { legacyFormat } : {}),
    ...(skeleton ? { skeleton } : {}),
    legacyMode: 'reference',
    now,
  });
}

export function resolveArtifactWorkspaceId(
  projectId: string,
  sourceNodeId: string,
  nodes: WorkbenchNode[],
  host: MaterialsHost = defaultMaterialsHost,
): string | undefined {
  const inherited = inheritedCanvasWorkspace(projectId, [sourceNodeId], nodes);
  if (inherited) return inherited;
  try {
    const workspaces = host.listWorkspaces();
    if (Array.isArray(workspaces) && workspaces.length === 1 && workspaces[0]?.workspaceId) {
      return workspaces[0].workspaceId;
    }
  } catch {
    /* optional host workspace fallback */
  }
  return undefined;
}

/** Mount a workspace artifact path as a zero-upload `@path` Canvas material card (deduplicated). */
export async function mountWorkspaceArtifactCard(
  sourceNodeId: string,
  artifact: WorkspaceArtifactRef,
  options: { host?: MaterialsHost } = {},
): Promise<MountWorkspaceArtifactResult> {
  const host = options.host ?? defaultMaterialsHost;
  const normalizedPath = validateRequiredWorkspacePath(artifact.workspace_path);
  const initialState = useWorkbench.getState();
  if (!canWriteGraph(initialState, 'graph-edit', { requireReady: true, requireProject: true }).ok || !initialState.projectId) {
    throw new Error('请先打开可编辑的画布');
  }
  const projectId = initialState.projectId;
  const sourceNode = initialState.nodes.find(node => node.id === sourceNodeId && !node.data.archived);
  if (!sourceNode) {
    throw new Error('来源节点已不存在');
  }

  const existing = findMountedWorkspaceArtifactNode(initialState.nodes, normalizedPath);
  if (existing) {
    initialState.select(existing.id);
    initialState.focusNode(existing.id);
    return { nodeId: existing.id, alreadyMounted: true };
  }

  const basename = basenameOf(normalizedPath);
  const plugin = defaultMaterialRegistry.resolve({ name: basename });
  const spec = plugin.getSkeletonReadSpec?.({ name: basename });
  const workspaceId = resolveArtifactWorkspaceId(projectId, sourceNodeId, initialState.nodes, host);

  let preview: WorkspaceArtifactPreviewData | undefined;
  if (workspaceId && spec?.supportsSkeleton) {
    try {
      const skeleton = await hydrateWorkspaceFileSkeleton({
        workspaceId,
        workspacePath: normalizedPath,
        name: basename,
        host,
      });
      if (skeleton) {
        preview = {
          skeleton,
          ...(typeof skeleton.size === 'number' ? { size: skeleton.size } : {}),
        };
      }
    } catch {
      /* mounting stays available even if skeleton hydration fails */
    }
  } else if (workspaceId && plugin.kind === 'image' && basename.toLowerCase().endsWith('.svg')) {
    try {
      const loaded = await host.readWorkspaceBytes({
        workspaceId,
        path: normalizedPath,
        offset: 0,
        length: MAX_SVG_ARTIFACT_PREVIEW_BYTES,
      });
      if (loaded.ok && loaded.bytes) {
        const decoded = decodeTextBytes(loaded.bytes, { sourceTruncated: loaded.truncated });
        preview = {
          content: decoded.text,
          size: typeof loaded.size === 'number' ? loaded.size : loaded.bytes.byteLength,
          ...(typeof loaded.truncated === 'boolean' ? { truncated: loaded.truncated } : {}),
        };
      }
    } catch {
      /* mounting stays available even if svg preview read fails */
    }
  }

  const latest = useWorkbench.getState();
  if (!canWriteGraph(latest, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) {
    throw new Error('画布状态已变化，请重试挂载');
  }
  const existingAfterFetch = findMountedWorkspaceArtifactNode(latest.nodes, normalizedPath);
  if (existingAfterFetch) {
    latest.select(existingAfterFetch.id);
    latest.focusNode(existingAfterFetch.id);
    return { nodeId: existingAfterFetch.id, alreadyMounted: true };
  }

  const latestSource = latest.nodes.find(node => node.id === sourceNodeId && !node.data.archived) ?? sourceNode;
  const fileNode = buildWorkspaceArtifactFileNode(
    latestSource,
    { ...artifact, workspace_path: normalizedPath },
    preview,
    { existingNodes: latest.nodes },
  );

  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    { projectId, requireReady: true, requireProject: true },
    (current) => ({
      nodes: [...current.nodes, fileNode],
      selectedId: fileNode.id,
      recordHistory: true,
      markDirty: true,
      bumpRevision: true,
    }),
  );
  if (!tx.ok) {
    throw new Error('画布状态已变化，请重试挂载');
  }

  return { nodeId: fileNode.id, alreadyMounted: false };
}
