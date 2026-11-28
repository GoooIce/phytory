import { placeCanvasNodes, useWorkbench } from '../store.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { recordHistory } from './history.ts';
import type { WorkbenchNode } from './model.ts';
import {
  patchExcerptNodePersistence,
  persistExcerptToHost,
  queuePendingExcerpt,
  type PendingExcerptRecord,
} from './pending-excerpts.ts';

function scheduleExcerptPersistence(
  projectId: string,
  sourceNodeId: string,
  record: PendingExcerptRecord,
): void {
  const state = useWorkbench.getState();
  const workspaceId = inheritedCanvasWorkspace(projectId, [sourceNodeId], state.nodes);
  if (!workspaceId) {
    void queuePendingExcerpt(record).then(() => {
      patchExcerptNodePersistence(record.excerptId, { persistenceStatus: 'unbound' });
    }).catch(() => {});
    return;
  }
  void persistExcerptToHost(workspaceId, record).then(result => {
    if (result.ok) {
      patchExcerptNodePersistence(record.excerptId, {
        persistedPath: result.relativePath,
        workspaceId,
        persistenceStatus: 'persisted',
      });
    } else if (!result.rejected) {
      void queuePendingExcerpt(record).then(() => {
        patchExcerptNodePersistence(record.excerptId, { workspaceId, persistenceStatus: 'pending' });
      }).catch(() => {});
    }
  }).catch(() => {
    void queuePendingExcerpt(record).then(() => {
      patchExcerptNodePersistence(record.excerptId, { workspaceId, persistenceStatus: 'pending' });
    }).catch(() => {});
  });
}

function saveExcerpt(state: ReturnType<typeof useWorkbench.getState>, sourceNodeId: string, question: string,
  provenance: Record<string, unknown>, tokenCount: number): string {
  const id = `excerpt-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const node: WorkbenchNode = { id, position: { x: 0, y: 0 }, data: {
    kind: 'note', question, response: '', summary: '', topic: '', isCollapsed: false, archived: false,
    tokenCount, branchContext: '', evidence: null, record: null, validationRecord: null, evidenceSummary: '',
    instruction: '', linkUrl: '', linkTitle: '', attachmentNames: [], frameColor: 'gray', frameCarry: false,
    highlights: [], highlightCount: 0, isRoot: false, isBranch: false, isEvaluator: false, importSource: false,
    createdAt: now, modifiedAt: now, researchExcerpt: { ...provenance, version: 1, sourceNodeId },
  } };
  const edges = [...state.edges, { id: `excerpt-origin-${id}`, source: sourceNodeId, target: id,
    data: { isCrossLink: true, isEvidenceLineage: true, createdAt: now } }];
  useWorkbench.setState({ history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
    nodes: placeCanvasNodes([...state.nodes, node], edges, [id]), edges, revision: state.revision + 1, dirty: true });
  if (state.projectId) {
    const kind = String(provenance.kind ?? '');
    const record: PendingExcerptRecord = (kind === 'pdf-image' || kind === 'answer-image')
      ? {
          excerptId: id,
          projectId: state.projectId,
          sourceNodeId,
          kind: 'image',
          pngDataUrl: typeof provenance.image === 'string' ? provenance.image : '',
          provenance: { ...provenance, version: 1, sourceNodeId, image: undefined },
          createdAt: now,
        }
      : {
          excerptId: id,
          projectId: state.projectId,
          sourceNodeId,
          kind: 'text',
          content: question,
          provenance: { ...provenance, version: 1, sourceNodeId },
          createdAt: now,
        };
    scheduleExcerptPersistence(state.projectId, sourceNodeId, record);
  }
  return id;
}

/** Researcher's selected answer text becomes a material; no agent is invoked. */
export function excerptAnswer(projectId: string, sourceNodeId: string, selectedText: string): string {
  const state = useWorkbench.getState();
  if (!state.ready || state.readOnly || state.switchingProject || state.projectRecovery !== null
    || state.source !== 'project' || state.projectId !== projectId) throw new Error('请先打开可编辑的原画布');
  const source = state.nodes.find(node => node.id === sourceNodeId);
  if (!source || selectedText.trim() === '' || !source.data.response.includes(selectedText)) {
    throw new Error('所选文字已变化，请重新选择回答原文');
  }
  return saveExcerpt(state, sourceNodeId, selectedText, { kind: 'answer-text' }, Math.ceil(selectedText.length / 4));
}

export interface PdfImageCapture {
  filename: string;
  page: number;
  fileVersion: string;
  rect: { x: number; y: number; width: number; height: number };
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
  entryId?: string;
  image: string;
}

/** Save exactly the cropped pixels, so an older source can still be inspected. */
export function excerptPdfImage(projectId: string, sourceNodeId: string, capture: PdfImageCapture): string {
  const state = useWorkbench.getState();
  const source = state.nodes.find(node => node.id === sourceNodeId);
  const rect = capture.rect;
  if (!state.ready || state.readOnly || state.switchingProject || state.projectRecovery !== null
    || state.source !== 'project' || state.projectId !== projectId || source?.data.kind !== 'file') {
    throw new Error('请先打开可编辑的原画布和 PDF 材料');
  }
  if (!capture.filename || !capture.fileVersion || !Number.isSafeInteger(capture.page) || capture.page < 1
    || !capture.image.startsWith('data:image/png;base64,')
    || ![rect.x, rect.y, rect.width, rect.height].every(value => Number.isFinite(value) && value >= 0 && value <= 1)
    || rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > 1.000001 || rect.y + rect.height > 1.000001) {
    throw new Error('截图或出处不完整，请重新框选');
  }
  return saveExcerpt(state, sourceNodeId, `摘自 ${capture.filename} 第 ${capture.page} 页`, { ...capture, kind: 'pdf-image' }, 0);
}

export function excerptPdfText(projectId: string, sourceNodeId: string, capture: {
  filename: string;
  page: number;
  fileVersion: string;
  text: string;
  entryId?: string;
  rect?: { x: number; y: number; width: number; height: number };
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
}): string {
  const state = useWorkbench.getState();
  const source = state.nodes.find(node => node.id === sourceNodeId);
  if (!state.ready || state.readOnly || state.switchingProject || state.projectRecovery !== null
    || state.source !== 'project' || state.projectId !== projectId || source?.data.kind !== 'file'
    || !capture.filename || !capture.fileVersion || !Number.isSafeInteger(capture.page) || capture.page < 1 || !capture.text.trim()) {
    throw new Error('摘录或出处不完整，请重新选择');
  }
  return saveExcerpt(state, sourceNodeId, capture.text, { ...capture, kind: 'pdf-text' }, Math.ceil(capture.text.length / 4));
}

/** A captured chart stays a material and retains its originating answer. */
export function excerptAnswerFigure(projectId: string, sourceNodeId: string, image: string): string {
  const state = useWorkbench.getState();
  const source = state.nodes.find(node => node.id === sourceNodeId);
  if (!state.ready || state.readOnly || state.switchingProject || state.projectRecovery !== null
    || state.source !== 'project' || state.projectId !== projectId || !source || !image.startsWith('data:image/png;base64,')) {
    throw new Error('图表或原画布不可用，请重试');
  }
  return saveExcerpt(state, sourceNodeId, '回答中的图表', { kind: 'answer-image', image }, 0);
}
