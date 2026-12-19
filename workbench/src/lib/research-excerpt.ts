import { placeCanvasNodes, useWorkbench } from '../store.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import type {
  SourceExcerptAnchor,
  SourceExcerptFormat,
  SourceHighlightTarget,
  SourceTextExcerptKind,
} from './materials/types.ts';
import type { WorkbenchNode } from './model.ts';
import {
  patchExcerptNodePersistence,
  persistExcerptToHost,
  queuePendingExcerpt,
  type PendingExcerptRecord,
} from './pending-excerpts.ts';
import { ensureWorkspacePhytoryInitialized } from './phytory-init-gate.ts';

export const SOURCE_TEXT_EXCERPT_KINDS = new Set<SourceTextExcerptKind>([
  'source-text',
  'pdf-text',
  'md-text',
  'txt-text',
  'html-text',
  'docx-text',
  'pptx-text',
]);

export function isSourceTextExcerptKind(kind: unknown): kind is SourceTextExcerptKind {
  return typeof kind === 'string' && SOURCE_TEXT_EXCERPT_KINDS.has(kind as SourceTextExcerptKind);
}

export function isImageExcerptKind(kind: unknown): boolean {
  return kind === 'pdf-image' || kind === 'answer-image';
}

export interface NormalizedSourceExcerpt {
  kind: string;
  sourceKind?: SourceExcerptFormat;
  sourceNodeId?: string;
  entryId?: string;
  filename?: string;
  fileVersion?: string;
  snapshotText?: string;
  image?: string;
  persistedPath?: string;
  persistenceStatus?: string;
  anchor: SourceExcerptAnchor;
}

function inferSourceFormatFromKind(kind: string, sourceKind?: unknown): SourceExcerptFormat | undefined {
  if (sourceKind === 'pdf' || sourceKind === 'md' || sourceKind === 'txt' || sourceKind === 'html'
    || sourceKind === 'docx' || sourceKind === 'pptx' || sourceKind === 'file') {
    return sourceKind;
  }
  if (kind === 'pdf-text' || kind === 'pdf-image') return 'pdf';
  if (kind === 'md-text') return 'md';
  if (kind === 'txt-text') return 'txt';
  if (kind === 'html-text') return 'html';
  if (kind === 'docx-text') return 'docx';
  if (kind === 'pptx-text') return 'pptx';
  if (kind === 'source-text') return 'file';
  return undefined;
}

export function readSourceExcerptProvenance(value: unknown): NormalizedSourceExcerpt | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const kind = typeof raw.kind === 'string' ? raw.kind : '';
  if (!kind) return null;

  const rawAnchor = raw.anchor && typeof raw.anchor === 'object' ? raw.anchor as Record<string, unknown> : {};
  const page = typeof rawAnchor.page === 'number'
    ? rawAnchor.page
    : (typeof raw.page === 'number' ? raw.page : undefined);
  const rawRects = Array.isArray(rawAnchor.rects)
    ? rawAnchor.rects
    : (Array.isArray(raw.rects) ? raw.rects : undefined);
  const rawRect = (rawAnchor.rect && typeof rawAnchor.rect === 'object'
    ? rawAnchor.rect
    : (raw.rect && typeof raw.rect === 'object' ? raw.rect : undefined)) as
    | { x: number; y: number; width: number; height: number }
    | undefined;
  const rects = rawRects
    ? (rawRects as Array<{ x: number; y: number; w: number; h: number }>)
    : (rawRect ? [{ x: rawRect.x, y: rawRect.y, w: rawRect.width, h: rawRect.height }] : undefined);

  const anchor: SourceExcerptAnchor = {
    ...(typeof page === 'number' ? { page } : {}),
    ...(rects && rects.length > 0 ? { rects } : {}),
    ...(rawRect ? { rect: rawRect } : {}),
    ...(typeof rawAnchor.headingId === 'string' && rawAnchor.headingId ? { headingId: rawAnchor.headingId } : {}),
    ...(typeof rawAnchor.headingText === 'string' && rawAnchor.headingText ? { headingText: rawAnchor.headingText } : {}),
    ...(typeof rawAnchor.sectionTitle === 'string' && rawAnchor.sectionTitle ? { sectionTitle: rawAnchor.sectionTitle } : {}),
    ...(typeof rawAnchor.startLine === 'number' ? { startLine: rawAnchor.startLine } : {}),
    ...(typeof rawAnchor.endLine === 'number' ? { endLine: rawAnchor.endLine } : {}),
    ...(typeof rawAnchor.slideNumber === 'number' ? { slideNumber: rawAnchor.slideNumber } : {}),
    ...(typeof rawAnchor.blockIndex === 'number' ? { blockIndex: rawAnchor.blockIndex } : {}),
    ...(typeof rawAnchor.quote === 'string' && rawAnchor.quote ? { quote: rawAnchor.quote } : {}),
  };

  return {
    kind,
    sourceKind: inferSourceFormatFromKind(kind, raw.sourceKind),
    ...(typeof raw.sourceNodeId === 'string' ? { sourceNodeId: raw.sourceNodeId } : {}),
    ...(typeof raw.entryId === 'string' && raw.entryId ? { entryId: raw.entryId } : {}),
    ...(typeof raw.filename === 'string' && raw.filename ? { filename: raw.filename } : {}),
    ...(typeof raw.fileVersion === 'string' && raw.fileVersion ? { fileVersion: raw.fileVersion } : {}),
    ...(typeof raw.snapshotText === 'string' ? { snapshotText: raw.snapshotText } : {}),
    ...(typeof raw.image === 'string' ? { image: raw.image } : {}),
    ...(typeof raw.persistedPath === 'string' && raw.persistedPath ? { persistedPath: raw.persistedPath } : {}),
    ...(typeof raw.persistenceStatus === 'string' ? { persistenceStatus: raw.persistenceStatus } : {}),
    anchor,
  };
}

export function formatSourceExcerptAnchorLabel(
  provenance: NormalizedSourceExcerpt,
  locale: 'zh' | 'en' = 'zh',
): string {
  const en = locale === 'en';
  const { anchor, sourceKind } = provenance;
  const parts: string[] = [];
  if (typeof anchor.page === 'number') {
    parts.push(en ? `p. ${anchor.page}` : `第 ${anchor.page} 页`);
  }
  if (typeof anchor.slideNumber === 'number') {
    parts.push(en ? `Slide ${anchor.slideNumber}` : `第 ${anchor.slideNumber} 页幻灯片`);
  }
  if (typeof anchor.startLine === 'number') {
    const end = typeof anchor.endLine === 'number' && anchor.endLine >= anchor.startLine ? anchor.endLine : anchor.startLine;
    parts.push(
      en
        ? (end > anchor.startLine ? `Lines ${anchor.startLine}–${end}` : `Line ${anchor.startLine}`)
        : (end > anchor.startLine ? `第 ${anchor.startLine}–${end} 行` : `第 ${anchor.startLine} 行`),
    );
  }
  const heading = anchor.headingText || anchor.sectionTitle;
  if (heading) {
    const clipped = heading.length > 24 ? `${heading.slice(0, 24)}…` : heading;
    parts.push(en ? `Section "${clipped}"` : `章节「${clipped}」`);
  }
  if (parts.length > 0) return parts.join(' · ');
  if (sourceKind === 'pdf') return en ? 'PDF excerpt' : 'PDF 摘录';
  if (sourceKind === 'md') return en ? 'Markdown excerpt' : 'Markdown 摘录';
  if (sourceKind === 'txt') return en ? 'Text excerpt' : '纯文本摘录';
  if (sourceKind === 'html') return en ? 'HTML excerpt' : 'HTML 摘录';
  if (sourceKind === 'docx') return en ? 'Word excerpt' : 'Word 摘录';
  if (sourceKind === 'pptx') return en ? 'PPT excerpt' : 'PPT 摘录';
  return en ? 'Source excerpt' : '资料摘录';
}

export function buildSourceHighlightFromExcerpt(
  excerptNodeId: string,
  questionText: string,
  rawExcerpt: unknown,
): SourceHighlightTarget | null {
  const normalized = readSourceExcerptProvenance(rawExcerpt);
  if (!normalized || !normalized.sourceNodeId) return null;
  if (!isSourceTextExcerptKind(normalized.kind) && normalized.kind !== 'pdf-image') return null;
  const snapshotText = normalized.snapshotText ?? (normalized.kind === 'pdf-image' ? undefined : questionText);
  return {
    excerptNodeId,
    ...(normalized.entryId ? { entryId: normalized.entryId } : {}),
    ...(normalized.sourceKind ? { sourceKind: normalized.sourceKind } : {}),
    ...(normalized.filename ? { filename: normalized.filename } : {}),
    ...(normalized.fileVersion ? { fileVersion: normalized.fileVersion } : {}),
    ...(snapshotText ? { snapshotText } : {}),
    ...(normalized.image ? { image: normalized.image } : {}),
    anchor: {
      ...normalized.anchor,
      ...(snapshotText && !normalized.anchor.quote ? { quote: snapshotText.slice(0, 240) } : {}),
    },
  };
}

export async function persistSourceExcerptWithPhytoryGate(
  projectId: string,
  workspaceId: string,
  record: PendingExcerptRecord,
  options?: {
    ensurePhytoryInitialized?: (wsId: string) => Promise<{ ok: boolean; status?: string; error?: string }>;
    persistExcerpt?: typeof persistExcerptToHost;
  },
): Promise<{ status: 'persisted' | 'cancelled' | 'pending' | 'rejected'; relativePath?: string }> {
  const gate = options?.ensurePhytoryInitialized
    ? await options.ensurePhytoryInitialized(workspaceId)
    : await ensureWorkspacePhytoryInitialized({
        workspaceId,
        action: 'source-excerpt',
      });
  if (!gate.ok) {
    if (gate.status === 'error' && gate.error) {
      useWorkbench.getState().notify('error', gate.error);
    }
    patchExcerptNodePersistence(
      record.excerptId,
      { persistenceStatus: gate.status === 'no-workspace' ? 'unbound' : 'cancelled' },
      { projectId },
    );
    return { status: 'cancelled' };
  }
  const persistFn = options?.persistExcerpt ?? persistExcerptToHost;
  try {
    const result = await persistFn(workspaceId, record);
    if (result.ok) {
      patchExcerptNodePersistence(record.excerptId, {
        persistedPath: result.relativePath,
        workspaceId,
        persistenceStatus: 'persisted',
      }, { projectId });
      return { status: 'persisted', relativePath: result.relativePath };
    }
    if (!result.rejected) {
      await queuePendingExcerpt(record).catch(() => {});
      patchExcerptNodePersistence(record.excerptId, { workspaceId, persistenceStatus: 'pending' }, { projectId });
      return { status: 'pending' };
    }
    return { status: 'rejected' };
  } catch {
    await queuePendingExcerpt(record).catch(() => {});
    patchExcerptNodePersistence(record.excerptId, { workspaceId, persistenceStatus: 'pending' }, { projectId });
    return { status: 'pending' };
  }
}

function scheduleExcerptPersistence(
  projectId: string,
  sourceNodeId: string,
  record: PendingExcerptRecord,
): void {
  const state = useWorkbench.getState();
  const workspaceId = inheritedCanvasWorkspace(projectId, [sourceNodeId], state.nodes);
  if (!workspaceId) {
    void queuePendingExcerpt(record).then(() => {
      patchExcerptNodePersistence(record.excerptId, { persistenceStatus: 'unbound' }, { projectId });
    }).catch(() => {});
    return;
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    void persistSourceExcerptWithPhytoryGate(projectId, workspaceId, record);
    return;
  }
  void persistExcerptToHost(workspaceId, record).then(result => {
    if (result.ok) {
      patchExcerptNodePersistence(record.excerptId, {
        persistedPath: result.relativePath,
        workspaceId,
        persistenceStatus: 'persisted',
      }, { projectId });
    } else if (!result.rejected) {
      void queuePendingExcerpt(record).then(() => {
        patchExcerptNodePersistence(record.excerptId, { workspaceId, persistenceStatus: 'pending' }, { projectId });
      }).catch(() => {});
    }
  }).catch(() => {
    void queuePendingExcerpt(record).then(() => {
      patchExcerptNodePersistence(record.excerptId, { workspaceId, persistenceStatus: 'pending' }, { projectId });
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
  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    {
      projectId: state.projectId,
      requireReady: true,
      requireProject: true,
      targetNodeIds: [sourceNodeId],
    },
    (current) => {
      const edges = [...current.edges, { id: `excerpt-origin-${id}`, source: sourceNodeId, target: id,
        data: { isCrossLink: true, isEvidenceLineage: true, createdAt: now } }];
      return {
        nodes: placeCanvasNodes([...current.nodes, node], edges, [id]),
        edges,
        recordHistory: true,
        bumpRevision: true,
        markDirty: true,
      };
    },
  );
  if (!tx.ok) {
    throw new Error('请先打开可编辑的原画布');
  }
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
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) {
    throw new Error('请先打开可编辑的原画布');
  }
  const source = state.nodes.find(node => node.id === sourceNodeId);
  if (!source || source.data.archived || selectedText.trim() === '' || !source.data.response.includes(selectedText)) {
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
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok
    || !source || source.data.archived || source.data.kind !== 'file') {
    throw new Error('请先打开可编辑的原画布和 PDF 引用资料');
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
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok
    || !source || source.data.archived || source.data.kind !== 'file'
    || !capture.filename || !capture.fileVersion || !Number.isSafeInteger(capture.page) || capture.page < 1 || !capture.text.trim()) {
    throw new Error('摘录或出处不完整，请重新选择');
  }
  return saveExcerpt(state, sourceNodeId, capture.text, { ...capture, kind: 'pdf-text' }, Math.ceil(capture.text.length / 4));
}

export interface SourceTextExcerptCapture {
  sourceKind?: SourceExcerptFormat;
  kind?: SourceTextExcerptKind;
  filename: string;
  fileVersion: string;
  text: string;
  entryId?: string;
  anchor: SourceExcerptAnchor;
}

/**
 * Create a frozen cross-format text Source Excerpt card (`pdf`/`md`/`txt`/`html`/`docx`/`pptx`)
 * carrying a structured jump-back anchor and creation-time `fileVersion` fingerprint.
 */
export function excerptSourceText(
  projectId: string,
  sourceNodeId: string,
  capture: SourceTextExcerptCapture,
): string {
  const state = useWorkbench.getState();
  const source = state.nodes.find(node => node.id === sourceNodeId);
  const text = capture.text.trim();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok
    || !source || source.data.archived || source.data.kind !== 'file'
    || !capture.filename || !capture.fileVersion || !text) {
    throw new Error('摘录或出处不完整，请重新选择');
  }
  const sourceKind: SourceExcerptFormat = capture.sourceKind ?? 'file';
  const kind: SourceTextExcerptKind = capture.kind ?? (
    sourceKind === 'file' ? 'source-text' : (`${sourceKind}-text` as SourceTextExcerptKind)
  );
  const anchor: SourceExcerptAnchor = {
    ...capture.anchor,
    quote: capture.anchor.quote?.trim() || text.slice(0, 240),
  };
  const provenance: Record<string, unknown> = {
    kind,
    sourceKind,
    filename: capture.filename,
    fileVersion: capture.fileVersion,
    ...(capture.entryId ? { entryId: capture.entryId } : {}),
    anchor,
    snapshotText: text,
    ...(typeof anchor.page === 'number' ? { page: anchor.page } : {}),
    ...(anchor.rects ? { rects: anchor.rects } : {}),
    ...(anchor.rect ? { rect: anchor.rect } : {}),
  };
  return saveExcerpt(state, sourceNodeId, text, provenance, Math.ceil(text.length / 4));
}

/** A captured chart stays a material and retains its originating answer. */
export function excerptAnswerFigure(projectId: string, sourceNodeId: string, image: string): string {
  const state = useWorkbench.getState();
  const source = state.nodes.find(node => node.id === sourceNodeId);
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok
    || !source || source.data.archived || !image.startsWith('data:image/png;base64,')) {
    throw new Error('图表或原画布不可用，请重试');
  }
  return saveExcerpt(state, sourceNodeId, '回答中的图表', { kind: 'answer-image', image }, 0);
}
