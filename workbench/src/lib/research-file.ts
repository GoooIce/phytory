import { sha256 } from '@noble/hashes/sha2.js';
import { useWorkbench } from '../store.ts';
import { recordHistory } from './history.ts';
import { placeNewNodes } from './layout.ts';
import {
  readStoredMaterialFile,
  storeMaterialBatch,
  type LocalFileHandle,
} from './local-material-storage.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import type { MaterialsHost } from './materials/host.ts';
import { resolveWorkspaceMatch } from './materials/workspace-match.ts';
import type { WorkbenchNode } from './model.ts';

export interface ResearchLocalFile {
  version: 1; kind: 'local-file'; handleId: string; name: string; mimeType?: string; size?: number; mode: 'copy' | 'handle'; selectedColumns: string[];
}

export function readResearchFileReference(value: unknown): ResearchLocalFile | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Partial<ResearchLocalFile>;
  if (r.version !== 1 || r.kind !== 'local-file' || typeof r.handleId !== 'string' || !r.handleId
    || typeof r.name !== 'string' || !r.name || (r.mode !== 'copy' && r.mode !== 'handle')) {
    return null;
  }
  const selectedColumns = Array.isArray(r.selectedColumns)
    ? r.selectedColumns.filter((column): column is string => typeof column === 'string')
    : [];
  return {
    version: 1,
    kind: 'local-file',
    handleId: r.handleId,
    name: r.name,
    ...(typeof r.mimeType === 'string' ? { mimeType: r.mimeType } : {}),
    ...(typeof r.size === 'number' ? { size: r.size } : {}),
    mode: r.mode,
    selectedColumns,
  };
}

export async function importResearchFile(
  projectId: string,
  file: File,
  handle?: LocalFileHandle,
  options?: { host?: MaterialsHost },
): Promise<string> {
  const before = useWorkbench.getState();
  if (!before.ready || before.source !== 'project' || before.projectId !== projectId || before.readOnly || before.presentation || before.switchingProject || before.projectRecovery !== null) {
    throw new Error('请打开可编辑的画布');
  }
  const [handleId] = await storeMaterialBatch([{ file, ...(handle ? { handle } : {}) }]);
  const workspaceId = inheritedCanvasWorkspace(projectId, [], before.nodes);
  const match = await resolveWorkspaceMatch(workspaceId, file.name, false, options?.host);
  const state = useWorkbench.getState();
  if (state.projectId !== projectId || state.readOnly || state.presentation || state.switchingProject) throw new Error('画布已变化，请重新选择文件');
  const id = `material-${crypto.randomUUID()}`, now = new Date().toISOString();
  const researchFile: ResearchLocalFile = {
    version: 1,
    kind: 'local-file',
    handleId,
    name: file.name,
    ...(file.type ? { mimeType: file.type } : {}),
    size: file.size,
    mode: handle ? 'handle' : 'copy',
    selectedColumns: [],
  };
  const node: WorkbenchNode = { id, position: { x: 0, y: 0 }, data: { kind: 'file', question: file.name, response: '', summary: '', topic: '',
    isCollapsed: false, archived: false, tokenCount: 0, branchContext: '', evidence: null, record: null,
    validationRecord: null, evidenceSummary: '', instruction: '', linkUrl: '', linkTitle: '', attachmentNames: [file.name],
    frameColor: 'gray', frameCarry: false, highlights: [], highlightCount: 0, isRoot: false, isBranch: false,
    isEvaluator: false, importSource: false, createdAt: now, modifiedAt: now, researchFile,
    ...(match.workspacePath ? { workspacePath: match.workspacePath } : {}),
    workspacePathStatus: match.workspacePathStatus,
    ...(match.workspacePathCandidates.length ? { workspacePathCandidates: match.workspacePathCandidates } : {}) } };
  useWorkbench.setState({ history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
    nodes: placeNewNodes([...state.nodes, node], state.edges, [id]), revision: state.revision + 1, dirty: true });
  return id;
}

export async function chooseResearchFile(projectId: string): Promise<string | null> {
  const picker = (window as unknown as { showOpenFilePicker?: (options: unknown) => Promise<LocalFileHandle[]> }).showOpenFilePicker;
  if (!picker) throw new Error('当前浏览器不能保持文件引用');
  try {
    const [handle] = await picker({ multiple: false });
    return handle ? importResearchFile(projectId, await handle.getFile(), handle) : null;
  } catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return null; throw error; }
}

export async function replaceResearchFile(projectId: string, nodeId: string, file: File): Promise<void> {
  const before = useWorkbench.getState();
  const target = before.nodes.find(node => node.id === nodeId);
  const previous = readResearchFileReference(target?.data.researchFile);
  if (!target || target.data.archived || !previous || before.projectId !== projectId || before.source !== 'project'
    || before.readOnly || before.presentation || before.switchingProject) throw new Error('原引用资料已不可编辑');
  const [handleId] = await storeMaterialBatch([file]);
  const current = useWorkbench.getState();
  const currentTarget = current.nodes.find(node => node.id === nodeId);
  if (!currentTarget || currentTarget.data.archived || current.projectId !== projectId || current.readOnly || current.presentation || current.switchingProject
    || readResearchFileReference(currentTarget.data.researchFile)?.handleId !== previous.handleId) throw new Error('原引用资料已变化');
  current.updateNodeData(nodeId, {
    researchFile: { ...previous, handleId, name: file.name, ...(file.type ? { mimeType: file.type } : {}), size: file.size, mode: 'copy' },
    attachmentNames: [file.name],
  });
}

export async function readResearchFile(reference: ResearchLocalFile): Promise<{ text: string; version: string }> {
  const file = await readStoredMaterialFile(reference.handleId);
  if (!file) throw new Error('文件副本或引用不可用');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw new Error('文件不是可读取的文本');
  return { text, version: [...sha256(bytes)].map(value => value.toString(16).padStart(2, '0')).join('') };
}

/** Header fields preserve quoted delimiters, escaped quotes and the user's column names. */
export function researchTableColumns(text: string, name: string): string[] {
  if (!/\.(csv|tsv)$/i.test(name)) return [];
  const delimiter = /\.tsv$/i.test(name) ? '\t' : ',';
  const fields: string[] = []; let value = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') { value += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === delimiter) { fields.push(value); value = ''; }
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else value += char;
  }
  fields.push(value);
  return fields.map((field, index) => index === 0 ? field.replace(/^\uFEFF/, '') : field).filter(Boolean);
}
