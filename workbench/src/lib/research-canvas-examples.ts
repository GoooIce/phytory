import { defaultWorkbench, useWorkbench, placeCanvasNodes, type WorkbenchStoreInstance } from '../store.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import { decodeGraph, type WorkbenchNode } from './model.ts';
import { prepareCanvasDraft, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { datasetVersion } from './host-bridge.ts';
import { DEFAULT_RESEARCH_LIMITS } from './structured-research/index.ts';
import {
  getDomainCanvasExamples,
  type DomainCanvasExampleDescriptor,
  type DomainCanvasExampleQuestion,
  type DomainCanvasExampleSourceReturn,
} from './domain-extensions.ts';

export type ResearchCanvasExampleId = string;

export interface ResearchCanvasExample {
  version: 1;
  id: ResearchCanvasExampleId;
  step: string;
  fixture: true;
  completed?: boolean;
  native?: boolean;
}

export interface ResearchCanvasFollowUp {
  version: 1;
  sourceNodeId: string;
  key: string;
  draftText?: string;
}

export type ResearchCanvasQuestion = DomainCanvasExampleQuestion;
export type ResearchCanvasSourceReturn = DomainCanvasExampleSourceReturn;

function findDomainExample(id: string | undefined): DomainCanvasExampleDescriptor | undefined {
  if (!id) return undefined;
  return getDomainCanvasExamples().find((entry) => entry.id === id);
}

/** An example may enter the real host only after an explicit version choice. */
export function assertExampleReadyForDispatch(node: WorkbenchNode, draft: CanvasQuestionDraft): void {
  const example = node.data.researchCanvasExample as { fixture?: unknown; native?: unknown } | undefined;
  if (example?.fixture !== true) return;
  const version = typeof draft.composition.datasetVersion === 'string' ? draft.composition.datasetVersion.trim() : '';
  if (example.native !== true || draft.exampleVersionRequired !== true || !version || version === 'not_recorded'
    || draft.exampleConfirmedDatasetVersion !== version) {
    throw new Error('请先准备实际研究并确认实际数据版本，再发送追问。');
  }
}

export function researchCanvasExample(node: Pick<WorkbenchNode, 'data'> | undefined): ResearchCanvasExample | null {
  const raw = node?.data.researchCanvasExample;
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<ResearchCanvasExample>;
  if (value.version !== 1 || value.fixture !== true || typeof value.step !== 'string' || typeof value.id !== 'string') {
    return null;
  }
  if (value.id === 'excerpt-derivation' || findDomainExample(value.id) !== undefined) {
    return value as ResearchCanvasExample;
  }
  return null;
}

/** Direct saved sources, never inferred from a newer sibling or answer text. */
export function researchCanvasSourceReturns(nodeId: string): ResearchCanvasSourceReturn[] {
  const { nodes } = useWorkbench.getState();
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return [];
  const example = researchCanvasExample(node);
  const descriptor = findDomainExample(example?.id);
  return descriptor?.sourceReturns ? descriptor.sourceReturns(node, nodes) : [];
}

export function openResearchCanvasSource(nodeId: string, sourceId: string): void {
  if (!researchCanvasSourceReturns(nodeId).some((source) => source.nodeId === sourceId && source.available)) {
    throw new Error('这条汇总来源已不可用');
  }
  useWorkbench.getState().focusNode(sourceId);
}

function requireEditableProjectCanvas(wb: WorkbenchStoreInstance = defaultWorkbench) {
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok || !state.projectId) {
    throw new Error('请先打开可编辑的画布');
  }
  return { ...state, projectId: state.projectId };
}

const EXCERPT_DEMO_CHART_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 112" width="320" height="112">`
  + `<rect width="320" height="112" rx="8" fill="#faf9f7"/>`
  + `<text x="14" y="24" font-family="system-ui,sans-serif" font-size="12" fill="#5f5a54">图 1  去重后的记录数</text>`
  + `<text x="14" y="57" font-family="system-ui,sans-serif" font-size="12" fill="#5f5a54">甲组</text>`
  + `<rect x="52" y="45" width="132" height="16" rx="4" fill="#1f5e4b"/>`
  + `<text x="192" y="57" font-family="system-ui,sans-serif" font-size="12" fill="#1a1a1a">12 条</text>`
  + `<text x="14" y="90" font-family="system-ui,sans-serif" font-size="12" fill="#5f5a54">乙组</text>`
  + `<rect x="52" y="78" width="198" height="16" rx="4" fill="#1f5e4b"/>`
  + `<text x="258" y="90" font-family="system-ui,sans-serif" font-size="12" fill="#1a1a1a">18 条</text>`
  + `</svg>`,
)}`;

/** Explicit example insertion never fetches data, calls an agent or replaces a canvas. */
export function installResearchCanvasExample(
  id: ResearchCanvasExampleId,
  options: { sourceNodeIds?: string[] } = {},
): string {
  const state = requireEditableProjectCanvas();
  const sourceNodeIds = [...new Set(options.sourceNodeIds ?? [])];
  if (sourceNodeIds.some((sourceId) => !state.nodes.some((node) => node.id === sourceId && !node.data.archived))) {
    throw new Error('所选引用资料或节点已不可用，请重新选择');
  }
  if (id === 'excerpt-derivation') {
    const suffix = crypto.randomUUID().slice(0, 8);
    const pdfId = `demo-pdf-${suffix}`;
    const quoteId = `demo-quote-${suffix}`;
    const cropId = `demo-crop-${suffix}`;
    const turnId = `research-example-${suffix}`;
    const baseY = state.nodes.length ? Math.max(...state.nodes.map((item) => item.position.y)) + 340 : 40;
    const graph = decodeGraph({
      nodes: [
        {
          id: pdfId,
          position: { x: 40, y: baseY + 10 },
          width: 408,
          data: { kind: 'file', question: '样本计数记录.pdf', attachmentNames: ['样本计数记录.pdf'] },
        },
        {
          id: quoteId,
          position: { x: 240, y: baseY + 55 },
          width: 408,
          data: {
            kind: 'note',
            question: '每组内，同一编号的重复记录只计一次。',
            researchExcerpt: { version: 1, kind: 'pdf-text', sourceNodeId: pdfId, filename: '样本计数记录.pdf', page: 1 },
          },
        },
        {
          id: cropId,
          position: { x: 370, y: baseY + 280 },
          width: 408,
          data: {
            kind: 'note',
            question: '图 1 去重后的记录数（甲组 12 条，乙组 18 条）',
            researchExcerpt: { version: 1, kind: 'pdf-image', sourceNodeId: pdfId, filename: '样本计数记录.pdf', page: 2, image: EXCERPT_DEMO_CHART_SVG },
          },
        },
        {
          id: turnId,
          position: { x: 820, y: baseY + 110 },
          data: {
            question: '两组各有多少条记录？重复编号怎么计数？',
            response: '图中甲组有 12 条记录，乙组有 18 条。按第 1 页的计数口径，每组内同一编号的重复记录只计一次。本轮引用了 1 段文字和 1 张截图。',
            evidence: { kind: 'research-example', fixture: true },
            isRoot: false,
            researchCanvasExample: { version: 1, id: 'excerpt-derivation', step: 'summary', fixture: true, completed: true },
          },
        },
      ],
      edges: [
        { id: `${pdfId}:derivation:${quoteId}`, source: pdfId, target: quoteId, data: { kind: 'derivation' } },
        { id: `${pdfId}:derivation:${cropId}`, source: pdfId, target: cropId, data: { kind: 'derivation' } },
        { id: `${quoteId}:ref:${turnId}`, source: quoteId, target: turnId, data: { kind: 'reference', contextOrder: 0 } },
        { id: `${cropId}:ref:${turnId}`, source: cropId, target: turnId, data: { kind: 'reference', contextOrder: 1 } },
      ],
    })!;
    const tx = useWorkbench.getState().transactGraph(
      'graph-edit',
      { projectId: state.projectId, requireReady: true, requireProject: true },
      (current) => ({
        nodes: [...current.nodes, ...graph.nodes],
        edges: [...current.edges, ...graph.edges],
        recordHistory: true,
        markDirty: true,
        bumpRevision: true,
      }),
    );
    if (!tx.ok) throw new Error('请先打开可编辑的画布');
    useWorkbench.getState().requestFit();
    return turnId;
  }

  const descriptor = findDomainExample(id);
  if (!descriptor) {
    throw new Error(`未加载研究示例：${id}`);
  }
  const initial = descriptor.initialNode({ sourceNodeIds });
  const nodeId = `research-example-${crypto.randomUUID()}`;
  const node = decodeGraph({
    nodes: [{
      id: nodeId,
      position: { x: 40, y: state.nodes.length ? Math.max(...state.nodes.map((item) => item.position.y)) + 340 : 40 },
      data: {
        question: initial.question,
        response: initial.response,
        evidence: { kind: 'research-example', fixture: true },
        isRoot: sourceNodeIds.length === 0,
        researchCanvasExample: { version: 1, id, step: initial.step, fixture: true, completed: true },
      },
    }],
  })!.nodes[0];
  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    { projectId: state.projectId, requireReady: true, requireProject: true },
    (current) => {
      const edges = [
        ...current.edges,
        ...sourceNodeIds.map((sourceId, index) => ({
          id: `${nodeId}:material:${sourceId}`,
          source: sourceId,
          target: nodeId,
          data: { contextOrder: index },
        })),
      ];
      return {
        nodes: placeCanvasNodes([...current.nodes, node], edges, [nodeId]),
        edges,
        recordHistory: true,
        markDirty: true,
        bumpRevision: true,
      };
    },
  );
  if (!tx.ok) throw new Error('请先打开可编辑的画布');
  useWorkbench.getState().focusNode(nodeId);
  return nodeId;
}

/** Explicit material-to-example handoff keeps the PDF/excerpt in its original canvas. */
export function startResearchCanvasFigureFromExcerpt(exampleId?: string): string {
  const state = requireEditableProjectCanvas();
  const selected = state.nodes.find((node) => node.id === state.selectedId && !node.data.archived);
  const excerpt = selected?.data.researchExcerpt as { version?: number; kind?: string } | undefined;
  if (!selected || excerpt?.version !== 1 || !['pdf-text', 'pdf-image', 'answer-text'].includes(excerpt.kind ?? '')) {
    throw new Error('请先选中要用于领域示例的摘录');
  }
  const target = exampleId
    ? getDomainCanvasExamples().find((entry) => entry.id === exampleId && entry.supportsExcerptStart)
    : getDomainCanvasExamples().find((entry) => entry.supportsExcerptStart);
  if (!target) {
    throw new Error('当前未加载支持摘录启动的领域示例');
  }
  return installResearchCanvasExample(target.id, { sourceNodeIds: [selected.id] });
}

export function researchCanvasQuestions(node: WorkbenchNode, nodes: WorkbenchNode[]): ResearchCanvasQuestion[] {
  const example = researchCanvasExample(node);
  if (!example || !example.completed) return [];
  const descriptor = findDomainExample(example.id);
  return descriptor ? descriptor.questions(node, nodes) : [];
}

function resolveQuestion(node: WorkbenchNode, nodes: WorkbenchNode[], key: string): ResearchCanvasQuestion | undefined {
  const example = researchCanvasExample(node);
  if (!example || !example.completed) return undefined;
  const descriptor = findDomainExample(example.id);
  return descriptor?.resolveQuestion(node, nodes, key);
}

/** Source identity plus question key owns the branch; the display label does not. */
export function openResearchCanvasQuestion(sourceNodeId: string, key: string): string {
  const state = requireEditableProjectCanvas();
  const source = state.nodes.find((node) => node.id === sourceNodeId && !node.data.archived);
  if (!source) throw new Error('来源问答已不可用');
  const existing = state.nodes.find((node) => {
    const follow = node.data.researchCanvasFollowUp as ResearchCanvasFollowUp | undefined;
    return follow?.version === 1 && follow.sourceNodeId === sourceNodeId && follow.key === key && !node.data.archived;
  });
  if (existing) {
    state.focusNode(existing.id, { draftInput: !researchCanvasExample(existing)?.completed });
    return existing.id;
  }
  const item = resolveQuestion(source, state.nodes, key);
  if (!item) throw new Error('这条待解决问题已不可用');
  const id = `research-follow-up-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const sourceIds = [sourceNodeId, ...(item.referenceNodeIds ?? [])];
  const draft = prepareCanvasDraft({
    projectId: state.projectId,
    requestId: id,
    nodes: state.nodes,
    edges: state.edges,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    intent: sourceIds.length > 1 ? 'fan-in' : 'branch',
    sourceNodeIds: sourceIds,
    now,
    researchGoal: { text: item.question, protocol: 'investigation.v1', ...DEFAULT_RESEARCH_LIMITS },
  });
  saveCanvasQuestionDraft(draft, { focusDraftInput: true });
  useWorkbench.getState().transactGraph(
    'graph-edit',
    { projectId: state.projectId, requireReady: true, requireProject: true, targetNodeIds: [id] },
    (current) => ({
      nodes: placeCanvasNodes(
        current.nodes.map((node) => (node.id === id ? {
          ...node,
          data: {
            ...node.data,
            researchCanvasFollowUp: { version: 1, sourceNodeId, key },
            researchCanvasExample: { ...researchCanvasExample(source)!, step: item.step, completed: false },
          },
        } : node)),
        current.edges,
        [id],
      ),
      markDirty: false,
      bumpRevision: false,
    }),
  );
  return id;
}

/** Editing changes only this saved question; execution still belongs to dsh. */
export function saveResearchCanvasQuestionText(nodeId: string, text: string): void {
  const state = requireEditableProjectCanvas();
  const node = state.nodes.find((item) => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || node.data.archived || node.data.canvasExecution || node.data.researchDelivery || researchCanvasExample(node)?.completed) {
    throw new Error('这张草稿已提交，请创建新的追问');
  }
  if (text.length > 24000) throw new Error('追问不能超过 24000 字');
  const updated = text.trim()
    ? prepareCanvasDraft({
      ...draft,
      nodes: state.nodes,
      edges: state.edges,
      baseDraft: draft,
      now: new Date().toISOString(),
      researchGoal: { ...draft.researchGoal!, text },
    })
    : draft;
  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    { projectId: state.projectId, requireReady: true, requireProject: true, targetNodeIds: [nodeId] },
    (current) => ({
      nodes: current.nodes.map((item) => (item.id === nodeId
        ? {
          ...item,
          data: {
            ...item.data,
            question: updated.question,
            questionDraft: updated,
            modifiedAt: updated.updatedAt,
            researchCanvasFollowUp: { ...item.data.researchCanvasFollowUp as ResearchCanvasFollowUp, draftText: text },
          },
        }
        : item)),
      markDirty: true,
      bumpRevision: true,
    }),
  );
  if (!tx.ok) throw new Error('请先打开可编辑的画布');
}

/** G4: Convert an example draft card to live by asynchronously fetching the current
 * dataset version in place, preserving all existing draft configuration on failure. */
export async function convertExampleToLive(
  nodeId: string,
  fetchVersion: () => Promise<string | null> = datasetVersion,
  options?: { store?: WorkbenchStoreInstance },
): Promise<{ ok: true; datasetVersion: string } | { ok: false; error: string }> {
  const wb = options?.store ?? defaultWorkbench;
  let initialProjectId: string;
  try {
    const initial = requireEditableProjectCanvas(wb);
    initialProjectId = initial.projectId;
    const node = initial.nodes.find((item) => item.id === nodeId);
    const example = researchCanvasExample(node);
    if (!node?.data.questionDraft || node.data.archived || !example || example.completed || node.data.canvasExecution || node.data.researchDelivery) {
      return { ok: false, error: '请从未发送的示例草稿转为实测。' };
    }
  } catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
  }

  let fetched: string | null = null;
  try {
    fetched = await fetchVersion();
  } catch (caught) {
    const detail = caught instanceof Error ? caught.message : String(caught);
    return { ok: false, error: `无法读取当前实测数据版本（${detail}），原有草稿配置已保留，请重试。` };
  }

  const liveVersion = typeof fetched === 'string' ? fetched.trim() : '';
  if (!liveVersion || liveVersion === 'not_recorded') {
    return { ok: false, error: '当前未能读取到实测数据版本，原有草稿配置已保留，请重试。' };
  }

  let latest: ReturnType<typeof requireEditableProjectCanvas>;
  try {
    latest = requireEditableProjectCanvas(wb);
  } catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
  }
  if (latest.projectId !== initialProjectId) {
    return { ok: false, error: '画布已切换，未修改原示例草稿。' };
  }
  const node = latest.nodes.find((item) => item.id === nodeId);
  const example = researchCanvasExample(node);
  const previous = node?.data.questionDraft;
  if (!node || node.data.archived || !previous || !example || example.completed || node.data.canvasExecution || node.data.researchDelivery) {
    return { ok: false, error: '草稿状态已变化，请重新检查后再转为实测。' };
  }

  const draft = prepareCanvasDraft({
    ...previous,
    baseDraft: previous,
    nodes: latest.nodes,
    edges: latest.edges,
    composition: { ...previous.composition, datasetVersion: liveVersion },
    now: new Date().toISOString(),
  });
  if (previous.branchDraftText !== undefined) {
    draft.branchDraftText = previous.branchDraftText;
  }
  draft.exampleVersionRequired = true;
  draft.exampleConfirmedDatasetVersion = liveVersion;

  const tx = wb.store.getState().transactGraph(
    'graph-edit',
    { projectId: initialProjectId, requireReady: true, requireProject: true, targetNodeIds: [nodeId] },
    (current) => ({
      nodes: current.nodes.map((item) => (item.id === nodeId
        ? {
          ...item,
          data: {
            ...item.data,
            question: draft.question,
            questionDraft: draft,
            modifiedAt: draft.updatedAt,
            researchCanvasExample: { ...example, native: true },
          },
        }
        : item)),
      markDirty: true,
      bumpRevision: true,
    }),
  );
  if (!tx.ok) {
    return { ok: false, error: '画布状态已变化，未修改原示例草稿。' };
  }
  return { ok: true, datasetVersion: liveVersion };
}

/** Choosing the native editor explicitly leaves fixture playback for this request. */
export function prepareResearchCanvasNativeQuestion(nodeId: string): void {
  const state = requireEditableProjectCanvas();
  const node = state.nodes.find((item) => item.id === nodeId);
  const example = researchCanvasExample(node);
  if (!node?.data.questionDraft || node.data.archived || !example || example.completed || node.data.canvasExecution || node.data.researchDelivery) {
    throw new Error('请从未发送的草稿准备实际研究');
  }
  if (example.native) return;
  const previous = node.data.questionDraft;
  const draft = prepareCanvasDraft({
    ...previous,
    baseDraft: previous,
    nodes: state.nodes,
    edges: state.edges,
    composition: { ...previous.composition, datasetVersion: null },
    now: new Date().toISOString(),
  });
  draft.exampleVersionRequired = true;
  delete draft.exampleConfirmedDatasetVersion;
  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    { projectId: state.projectId, requireReady: true, requireProject: true, targetNodeIds: [nodeId] },
    (current) => ({
      nodes: current.nodes.map((item) => (item.id === nodeId
        ? { ...item, data: { ...item.data, questionDraft: draft, researchCanvasExample: { ...example, native: true } } }
        : item)),
      markDirty: true,
      bumpRevision: true,
    }),
  );
  if (!tx.ok) throw new Error('请先打开可编辑的画布');
}

/** Read-only routing decision shared by the button and Enter submission. */
export function canPlayResearchCanvasExample(
  nodeId: string,
  options?: { store?: WorkbenchStoreInstance },
): boolean {
  const wb = options?.store ?? defaultWorkbench;
  const { nodes } = wb.store.getState();
  const node = nodes.find((item) => item.id === nodeId);
  const example = researchCanvasExample(node);
  const draft = node?.data.questionDraft;
  const follow = node?.data.researchCanvasFollowUp as ResearchCanvasFollowUp | undefined;
  if (
    !node
    || node.data.archived
    || !draft
    || !example
    || example.completed
    || example.native
    || node.data.canvasExecution
    || node.data.researchDelivery
    || !follow
  ) {
    return false;
  }
  const source = nodes.find((item) => item.id === follow.sourceNodeId && !item.data.archived);
  const item = source && resolveQuestion(source, nodes, follow.key);
  return !!item
    && !!(draft.branchDraftText ?? follow.draftText ?? draft.question).trim()
    && draft.sourceNodeIds[0] === source!.id
    && draft.sourceNodeIds.every((id) => nodes.some((candidate) => candidate.id === id && !candidate.data.archived));
}

/** Fixture playback is explicitly requested and creates neither an evidence record nor a native receipt. */
export function sendResearchCanvasExample(
  nodeId: string,
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = requireEditableProjectCanvas(wb);
  const node = state.nodes.find((item) => item.id === nodeId);
  const example = researchCanvasExample(node);
  if (example?.completed) throw new Error('示例已经回答，请继续追问');
  if (example?.native) throw new Error('这是实际研究草稿，请通过原生宿主执行');
  const follow = node?.data.researchCanvasFollowUp as ResearchCanvasFollowUp | undefined;
  const source = state.nodes.find((item) => item.id === follow?.sourceNodeId);
  const item = source && follow && resolveQuestion(source, state.nodes, follow.key);
  const draft = node?.data.questionDraft;
  const descriptor = findDomainExample(example?.id);
  if (
    !node
    || !example
    || !item
    || !draft
    || !descriptor
    || node.data.canvasExecution
    || node.data.researchDelivery
    || !canPlayResearchCanvasExample(nodeId, { store: wb })
  ) {
    throw new Error('示例场景或来源不可用，请核对草稿');
  }
  const response = descriptor.playReply({
    step: example.step,
    item,
    expectedSources: draft.sourceNodeIds,
  });
  const scenarioLabel = item.label;
  const tx = wb.store.getState().transactGraph(
    'graph-edit',
    { projectId: state.projectId, requireReady: true, requireProject: true, targetNodeIds: [nodeId] },
    (current) => ({
      nodes: current.nodes.map((entry) => (entry.id === nodeId ? {
        ...entry,
        data: {
          ...entry.data,
          response: `【${scenarioLabel} · 场景预设回复】\n${response}`,
          evidence: { kind: 'research-example', fixture: true },
          record: null,
          researchCanvasExample: { ...example, completed: true },
        },
      } : entry)),
      recordHistory: true,
      markDirty: true,
      bumpRevision: true,
    }),
  );
  if (!tx.ok) throw new Error('请先打开可编辑的画布');
  state.focusNode(nodeId);
}
