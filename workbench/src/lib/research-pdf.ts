import { useWorkbench } from '../store.ts';
import { recordHistory } from './history.ts';
import { placeNewNodes } from './layout.ts';
import {
  readStoredMaterialFile as readStoredMaterialFileImpl,
  storeLocalMaterialFile as storeLocalMaterialFileImpl,
  storeMaterialBatch,
  type LocalFileHandle,
} from './local-material-storage.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import type { MaterialsHost } from './materials/host.ts';
import { resolveWorkspaceMatch } from './materials/workspace-match.ts';
import type { WorkbenchNode } from './model.ts';
import { sha256 } from '@noble/hashes/sha2.js';

/** A browser-granted file handle or workspace reference, independent of a canvas or Agent session. */
export interface ResearchLocalPdf { version: 1; kind: 'local-pdf'; handleId: string; name: string; size?: number; mode?: 'copy' | 'handle' | 'reference' }

export async function storeLocalMaterialFile(file: File): Promise<string> {
  return storeLocalMaterialFileImpl(file);
}

export async function readStoredMaterialFile(handleId: string): Promise<File | null> {
  return readStoredMaterialFileImpl(handleId);
}

export function readLocalPdfReference(value: unknown): ResearchLocalPdf | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Partial<ResearchLocalPdf>;
  if (r.version !== 1 || r.kind !== 'local-pdf' || typeof r.name !== 'string' || r.name === '') {
    return null;
  }
  if (r.mode === 'reference') {
    return {
      version: 1,
      kind: 'local-pdf',
      handleId: typeof r.handleId === 'string' ? r.handleId : '',
      name: r.name,
      ...(typeof r.size === 'number' ? { size: r.size } : {}),
      mode: 'reference',
    };
  }
  if ((r.mode === undefined || r.mode === 'copy' || r.mode === 'handle') && typeof r.handleId === 'string' && r.handleId !== '') {
    return r as ResearchLocalPdf;
  }
  return null;
}

/** Called directly from a user gesture; the browser owns file-read permission. */
export async function chooseResearchPdf(projectId: string): Promise<string | null> {
  const picker = (window as unknown as { showOpenFilePicker?: (options: unknown) => Promise<LocalFileHandle[]> }).showOpenFilePicker;
  if (!picker) throw new Error('当前浏览器不支持保留文件引用，请使用支持文件选择的桌面浏览器');
  let selected: LocalFileHandle[];
  try { selected = await picker({ multiple: false, types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] }); }
  catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return null; throw error; }
  const handle = selected[0];
  if (!handle) return null;
  return addResearchPdf(projectId, await handle.getFile(), handle);
}

/** Import a browser-selected copy. It remains readable on LAN HTTP. */
export async function importResearchPdf(
  projectId: string,
  file: File,
  options?: { position?: { x: number; y: number }; host?: MaterialsHost },
): Promise<string> {
  return addResearchPdf(projectId, file, undefined, options);
}

async function addResearchPdf(
  projectId: string,
  file: File,
  handle?: LocalFileHandle,
  options?: { position?: { x: number; y: number }; host?: MaterialsHost },
): Promise<string> {
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') throw new Error('请选择 PDF 文件');
  const state = useWorkbench.getState();
  if (!state.ready || state.readOnly || state.presentation || state.switchingProject || state.projectRecovery !== null
    || state.source !== 'project' || state.projectId !== projectId) throw new Error('画布已变化，请重新选择文件');
  const [handleId] = await storeMaterialBatch([{ file, ...(handle ? { handle } : {}) }]);
  const workspaceId = inheritedCanvasWorkspace(projectId, [], state.nodes);
  const match = await resolveWorkspaceMatch(workspaceId, file.name, false, options?.host);
  const current = useWorkbench.getState();
  if (current.projectId !== projectId || current.readOnly || current.presentation || current.switchingProject) throw new Error('画布已变化，请重新选择文件');
  const id = `pdf-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const reference: ResearchLocalPdf = { version: 1, kind: 'local-pdf', handleId, name: file.name, size: file.size, mode: handle ? 'handle' : 'copy' };
  const explicitPos = options?.position;
  const node: WorkbenchNode = { id, position: explicitPos ?? { x: 0, y: 0 }, data: { kind: 'file', question: file.name, response: '', summary: '', topic: '',
    isCollapsed: false, archived: false, tokenCount: 0, branchContext: '', evidence: null, record: null,
    validationRecord: null, evidenceSummary: '', instruction: '', linkUrl: '', linkTitle: '', attachmentNames: [file.name],
    frameColor: 'gray', frameCarry: false, highlights: [], highlightCount: 0, isRoot: false, isBranch: false,
    isEvaluator: false, importSource: false, createdAt: now, modifiedAt: now, researchFile: reference,
    ...(match.workspacePath ? { workspacePath: match.workspacePath } : {}),
    workspacePathStatus: match.workspacePathStatus,
    ...(match.workspacePathCandidates.length ? { workspacePathCandidates: match.workspacePathCandidates } : {}) } };
  const nextNodes = explicitPos
    ? [...current.nodes, node]
    : placeNewNodes([...current.nodes, node], current.edges, [id]);
  useWorkbench.setState({ history: recordHistory(current.history, { nodes: current.nodes, edges: current.edges }),
    nodes: nextNodes, revision: current.revision + 1, dirty: true });
  return id;
}

/** Replace the saved copy explicitly; existing excerpt snapshots are retained. */
export async function replaceResearchPdf(projectId: string, nodeId: string, file: File): Promise<void> {
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') throw new Error('请选择 PDF 文件');
  const before = useWorkbench.getState();
  const target = before.nodes.find(node => node.id === nodeId);
  const previous = readLocalPdfReference(target?.data.researchFile);
  if (!target || target.data.archived || !previous || before.source !== 'project' || before.projectId !== projectId
    || before.readOnly || before.presentation || before.switchingProject) {
    throw new Error('原画布或引用资料已不可编辑');
  }
  const [handleId] = await storeMaterialBatch([file]);
  const current = useWorkbench.getState();
  const currentTarget = current.nodes.find(node => node.id === nodeId);
  if (!currentTarget || currentTarget.data.archived || current.projectId !== projectId || current.readOnly || current.presentation || current.switchingProject
    || readLocalPdfReference(currentTarget.data.researchFile)?.handleId !== previous.handleId) {
    throw new Error('画布或引用资料已变化，请重新选择');
  }
  current.updateNodeData(nodeId, { researchFile: { version: 1, kind: 'local-pdf', handleId, name: file.name, size: file.size, mode: 'copy' }, attachmentNames: [file.name] });
}

export async function readResearchPdf(reference: ResearchLocalPdf): Promise<{ bytes: Uint8Array; version: string }> {
  if (!reference.handleId) throw new Error('文件引用不可用，请重新选择原 PDF');
  const file = await readStoredMaterialFileImpl(reference.handleId);
  if (!file) throw new Error('文件引用不可用，请重新选择原 PDF');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const version = [...sha256(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
  return { bytes, version };
}
