import { useWorkbench } from '../../store.ts';
import {
  classifyImportedFile,
  parseDelimitedPreview,
  parseDelimitedProfile,
  type CanvasMaterialPreview,
} from '../canvas-material-import.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { recordHistory } from '../history.ts';
import '../host-bridge.ts';
import type { WorkbenchNode } from '../model.ts';
import { extractMarkdownOutline } from './plugins/markdown.ts';
import { countLinesInText } from './text-encoding.ts';
import type { MaterialOutlineItem } from './types.ts';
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
}

export type WorkspaceArtifactPreviewInput = string | WorkspaceArtifactPreviewData | undefined;

export interface MountWorkspaceArtifactResult {
  nodeId: string;
  alreadyMounted: boolean;
}

const TEXT_READABLE_EXT_RE = /\.(md|markdown|txt|bib|bibtex|ris|nbib|tex|json|yaml|yml|csv|tsv|py|r|sh|sql|js|mjs|ts|tsx|svg|log)$/i;
const TEXT_READABLE_KINDS = new Set(['markdown', 'bibtex', 'json', 'review_memo', 'text', 'table', 'script', 'svg']);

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

function computeAdjacentPosition(
  sourceNode: WorkbenchNode,
  existingNodes: readonly WorkbenchNode[],
): { x: number; y: number } {
  const sourceHeight = typeof sourceNode.height === 'number' && Number.isFinite(sourceNode.height) && sourceNode.height > 0
    ? sourceNode.height
    : 320;
  const baseX = Math.round(sourceNode.position.x);
  const baseY = Math.round(sourceNode.position.y + sourceHeight + 48);
  const cardW = 360;
  const cardH = 220;

  const overlaps = (x: number, y: number) => existingNodes.some(node => {
    if (node.data.archived) return false;
    const nw = node.width ?? 360;
    const nh = node.height ?? 220;
    return x < node.position.x + nw + 16
      && x + cardW + 16 > node.position.x
      && y < node.position.y + nh + 16
      && y + cardH + 16 > node.position.y;
  });

  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 3; col++) {
      const candidateX = baseX + col * (cardW + 24);
      const candidateY = baseY + row * (cardH + 24);
      if (!overlaps(candidateX, candidateY)) {
        return { x: candidateX, y: candidateY };
      }
    }
  }
  return { x: baseX, y: baseY };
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
  const classifiedKind = classifyImportedFile(basename, '');
  const previewData = normalizePreviewInput(previewInput);
  const previewText = typeof previewData.content === 'string' ? previewData.content : undefined;
  const size = typeof previewData.size === 'number' && Number.isFinite(previewData.size)
    ? previewData.size
    : undefined;
  const now = options?.now ?? new Date().toISOString();
  const id = options?.id ?? `artifact-file-${crypto.randomUUID()}`;
  const position = computeAdjacentPosition(sourceNode, options?.existingNodes ?? [sourceNode]);

  const researchFile: Record<string, unknown> = {
    version: 1,
    kind: classifiedKind === 'pdf' ? 'local-pdf' : 'local-file',
    name: basename,
    mode: 'reference',
    ...(size !== undefined ? { size } : {}),
    ...(classifiedKind === 'pdf' ? {} : { selectedColumns: [] }),
  };

  let materialPreview: CanvasMaterialPreview | undefined;
  let lineCount: number | undefined;
  let outline: MaterialOutlineItem[] | undefined;
  if (classifiedKind !== 'pdf') {
    const previewKind: CanvasMaterialPreview['kind'] = classifiedKind === 'file' && previewText !== undefined
      ? 'text'
      : classifiedKind;
    const basePreview: CanvasMaterialPreview = {
      kind: previewKind,
      title: basename,
      ...(size !== undefined ? { size } : {}),
    };
    if (previewText !== undefined) {
      if (previewKind === 'table') {
        basePreview.table = parseDelimitedPreview(previewText, basename, 5, {
          sourceTruncated: previewData.truncated,
        });
        basePreview.profile = parseDelimitedProfile(previewText, basename, {
          sourceTruncated: previewData.truncated,
          ...(typeof size === 'number' ? { totalBytes: size } : {}),
        });
      } else if (previewKind === 'image' && basename.toLowerCase().endsWith('.svg') && previewText.includes('<svg')) {
        basePreview.imageDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewText)}`;
      } else if (previewKind === 'markdown') {
        lineCount = countLinesInText(previewText);
        const extractedOutline = extractMarkdownOutline(previewText);
        if (extractedOutline.length > 0) outline = extractedOutline;
        basePreview.lineCount = lineCount;
        if (outline) basePreview.outline = outline;
      } else if (previewKind === 'text') {
        lineCount = countLinesInText(previewText);
        basePreview.lineCount = lineCount;
      }
    }
    materialPreview = basePreview;
  }

  return {
    id,
    position,
    width: 408,
    data: {
      kind: 'file',
      question: basename,
      response: '',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      record: null,
      validationRecord: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [basename],
      frameColor: 'gray',
      frameCarry: false,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      createdAt: now,
      modifiedAt: now,
      sourceOrigin: 'workspace-ref',
      workspacePath: normalizedPath,
      workspacePathStatus: 'matched',
      workspacePathCandidates: [normalizedPath],
      ...(typeof lineCount === 'number' ? { lineCount } : {}),
      ...(outline ? { outline } : {}),
      researchFile,
      ...(materialPreview ? { materialPreview } : {}),
    },
  };
}

function shouldFetchTextPreview(artifact: WorkspaceArtifactRef, basename: string): boolean {
  return TEXT_READABLE_EXT_RE.test(basename) || TEXT_READABLE_KINDS.has(artifact.kind.toLowerCase());
}

export function resolveArtifactWorkspaceId(
  projectId: string,
  sourceNodeId: string,
  nodes: WorkbenchNode[],
): string | undefined {
  const inherited = inheritedCanvasWorkspace(projectId, [sourceNodeId], nodes);
  if (inherited) return inherited;
  if (typeof window === 'undefined') return undefined;
  try {
    const workspaces = window.__dshThoughtDagHost?.researchMaterials?.listWorkspaces();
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
): Promise<MountWorkspaceArtifactResult> {
  const normalizedPath = validateRequiredWorkspacePath(artifact.workspace_path);
  const initialState = useWorkbench.getState();
  if (!initialState.ready || initialState.source !== 'project' || !initialState.projectId
    || initialState.readOnly || initialState.presentation || initialState.switchingProject) {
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
  let preview: WorkspaceArtifactPreviewData | undefined;
  if (shouldFetchTextPreview(artifact, basename) && typeof window !== 'undefined') {
    const readWorkspaceText = window.__dshThoughtDagHost?.researchMaterials?.readWorkspaceText;
    const workspaceId = resolveArtifactWorkspaceId(projectId, sourceNodeId, initialState.nodes);
    if (typeof readWorkspaceText === 'function' && workspaceId) {
      try {
        const res = await readWorkspaceText({ workspaceId, path: normalizedPath });
        if (res?.ok && typeof res.content === 'string') {
          preview = {
            content: res.content,
            ...(typeof res.size === 'number' ? { size: res.size } : {}),
            ...(typeof res.truncated === 'boolean' ? { truncated: res.truncated } : {}),
          };
        }
      } catch {
        /* mounting stays available even if preview read fails */
      }
    }
  }

  const latest = useWorkbench.getState();
  if (latest.projectId !== projectId || latest.source !== 'project' || latest.readOnly
    || latest.presentation || latest.switchingProject) {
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

  useWorkbench.setState({
    history: recordHistory(latest.history, { nodes: latest.nodes, edges: latest.edges }),
    nodes: [...latest.nodes, fileNode],
    selectedId: fileNode.id,
    revision: latest.revision + 1,
    dirty: true,
  });

  return { nodeId: fileNode.id, alreadyMounted: false };
}
