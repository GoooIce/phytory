import { sha256 } from '@noble/hashes/sha2.js';
import { canvasViewRequest, savedCanvasView, uniqueCanvasViewNode, type SavedCanvasView } from './canvas-composed-view.ts';
import type { CanvasViewMaterial } from './canvas-view-material.ts';
import { resolveCanvasViewMaterial } from './canvas-view-material.ts';
import { evidenceAnatomy } from './evidence/anatomy.ts';
import { canonicalJson } from './evidence/audit.ts';
import { normalizeEvidenceRecord } from './evidence/record.ts';
import { savedAnswerRequest } from './evidence/verification-reference.ts';
import type { WorkbenchGraph, WorkbenchNode } from './model.ts';

/** A reading reference only: no Q/A, evidence payload, or execution context. */
export interface CanvasComparisonReference {
  version: 1;
  projectId: string;
  nodeId: string;
  requestNodeId: string;
  recordId: string;
  datasetVersion: string | null;
  condition: string | null;
  attemptId: string;
  sessionId: string;
  requestId: string;
  userMessageId: string;
  turn: number;
  turnSeq: number;
  origin: string;
  recordDigest: string;
}

export function createCanvasComparisonReference(nodes: WorkbenchNode[], projectId: string, nodeId: string): CanvasComparisonReference {
  const node = uniqueCanvasViewNode(nodes, nodeId);
  const origin = node && savedAnswerRequest(nodes, projectId, node);
  const request = origin && uniqueCanvasViewNode(nodes, origin.requestNodeId);
  const run = request?.data.canvasExecution, record = node?.data.record;
  if (!origin || !request || !run || !record || !run.sessionId || !run.requestId || !run.userMessageId
    || !Number.isSafeInteger(run.turn) || !Number.isSafeInteger(run.turnSeq)) {
    throw new Error('无法核对原材料的项目、请求和执行尝试。');
  }
  if ([record.turn, record.provenance.turn].some(turn => turn != null && turn !== run.turn)) {
    throw new Error('原材料的回合身份与执行尝试不符。');
  }
  if (['evidence_bundle', 'entity_relations'].includes(record.kind)
    && !evidenceAnatomy(normalizeEvidenceRecord({ ...record, stats: undefined })).acceptedReading) {
    throw new Error('原材料与已接收的科学记录无法核对。');
  }
  const digest = sha256(new TextEncoder().encode(canonicalJson(record)));
  return { version: 1, projectId, nodeId, requestNodeId: request.id, recordId: record.id,
    datasetVersion: record.datasetVersion ?? null, condition: record.condition ?? null,
    attemptId: run.attemptId, sessionId: run.sessionId, requestId: run.requestId, userMessageId: run.userMessageId,
    turn: run.turn!, turnSeq: run.turnSeq!, origin: origin.owner,
    recordDigest: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') };
}

function referenceShape(value: unknown): value is CanvasComparisonReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return ref.version === 1 && ['projectId', 'nodeId', 'requestNodeId', 'recordId', 'attemptId', 'sessionId',
    'requestId', 'userMessageId', 'origin', 'recordDigest'].every(key => typeof ref[key] === 'string' && ref[key] !== '')
    && ['datasetVersion', 'condition'].every(key => ref[key] === null || typeof ref[key] === 'string')
    && ['turn', 'turnSeq'].every(key => Number.isSafeInteger(ref[key]) && Number(ref[key]) >= 0);
}

export function resolveCanvasComparison(nodes: WorkbenchNode[], projectId: string, value: unknown): {
  reference?: CanvasComparisonReference; material?: CanvasViewMaterial; issue?: string;
} {
  if (!referenceShape(value) || value.projectId !== projectId) return { issue: '对照引用的格式或画布身份无法核对。' };
  try {
    const current = createCanvasComparisonReference(nodes, projectId, value.nodeId);
    // Compare the entire pin, including accepted record contents. An ID reused
    // for another pair, version or attempt cannot silently replace this material.
    if (canonicalJson(current) !== canonicalJson(value)) return { reference: value,
      issue: '对照材料的记录版本、配对或执行尝试已变化；请返回原来源核对后重新加入。' };
    const record = normalizeEvidenceRecord({ ...uniqueCanvasViewNode(nodes, value.nodeId)!.data.record!, stats: undefined });
    const text = evidenceAnatomy(record).acceptedReading?.narration;
    return { reference: value, material: { nodeId: value.nodeId, requestNodeId: value.requestNodeId, record,
      ...(text ? { quote: { text, attribution: `记录 ${value.recordId} · 尝试 ${value.attemptId} · 第 ${value.turn} 回合` } } : {}) } };
  } catch (error) {
    return { reference: value, issue: error instanceof Error ? error.message : String(error) };
  }
}

export function readCanvasComparisons(view: SavedCanvasView): { items: unknown[]; issue?: string } {
  const value = (view as SavedCanvasView & { comparisons?: unknown }).comparisons;
  if (value === undefined) return { items: [] };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { items: [], issue: '保存的对照引用格式无法核对。' };
  const saved = value as Record<string, unknown>;
  if (saved.version !== 1 || !Array.isArray(saved.items) || saved.items.length > 64) {
    return { items: [], issue: '保存的对照引用版本或数量无法核对。' };
  }
  return { items: saved.items };
}

function currentComparisonView(graph: WorkbenchGraph, nodeId: string, expected: SavedCanvasView) {
  const node = uniqueCanvasViewNode(graph.nodes, nodeId), view = savedCanvasView(node?.data.canvasResearchView);
  const before = expected.declarations.at(-1), receipt = view?.declarations.at(-1);
  if (graph.source !== 'project' || graph.projectId !== expected.projectId || !node || !view
    || view.projectId !== expected.projectId || view.ownerNodeId !== expected.ownerNodeId || view.viewId !== expected.viewId
    || !before || !receipt || receipt.nodeId !== view.ownerNodeId
    || ['nodeId', 'attemptId', 'sessionId', 'requestId', 'userMessageId', 'turn', 'turnSeq']
      .some(key => before[key as keyof typeof before] !== receipt[key as keyof typeof receipt])
    || !canvasViewRequest(graph.nodes, view.projectId, receipt)) throw new Error('组合视图的项目、原请求或执行尝试已变化，请重新核对。');
  return { node, view };
}

/** Run inside updateCanvasProject: use the newest declarations and comparison
 * list, and project only the field this surface owns. */
export function changeCanvasViewComparisons(graph: WorkbenchGraph, nodeId: string, expected: SavedCanvasView,
  reference: CanvasComparisonReference, action: 'add' | 'remove', readOnly = false): WorkbenchGraph {
  if (readOnly) throw new Error('只读画布不能修改对照引用。');
  const { node, view } = currentComparisonView(graph, nodeId, expected);
  const saved = readCanvasComparisons(view);
  if (saved.issue) throw new Error(saved.issue);
  if (!referenceShape(reference) || reference.projectId !== view.projectId) throw new Error('对照引用的画布身份无法核对。');
  if (action === 'add') {
    const resolved = resolveCanvasComparison(graph.nodes, view.projectId, reference);
    if (resolved.issue) throw new Error(resolved.issue);
    if (saved.items.some(item => canonicalJson(item) === canonicalJson(reference))) return graph;
    if (saved.items.length >= 64) throw new Error('本视图已有 64 项对照，请先移除部分材料。');
  }
  const items = saved.items.filter(item => action === 'add'
    ? !referenceShape(item) || item.nodeId !== reference.nodeId
    : canonicalJson(item) !== canonicalJson(reference));
  if (action === 'add') items.push(reference);
  const comparisons = { ...((view as SavedCanvasView & { comparisons?: object }).comparisons ?? {}), version: 1, items };
  return { ...graph, nodes: graph.nodes.map(item => item === node
    ? { ...node, data: { ...node.data, canvasResearchView: { ...view, comparisons } } } : item) };
}

export interface CanvasComparisonItem {
  key: string;
  origin: 'view' | 'comparison';
  reference?: CanvasComparisonReference;
  material?: CanvasViewMaterial;
  issue?: string;
}

export function canvasViewComparisonMaterials(nodes: WorkbenchNode[], view: SavedCanvasView): {
  items: CanvasComparisonItem[]; issue?: string;
} {
  const items: CanvasComparisonItem[] = [];
  const receipt = view.declarations.at(-1);
  if (receipt) for (const component of receipt.declaration.components) {
    const material = resolveCanvasViewMaterial(nodes, view, receipt, component);
    if (!material.nodeId || !material.record || material.issue
      || items.some(item => item.reference?.nodeId === material.nodeId)) continue;
    try {
      const reference = createCanvasComparisonReference(nodes, view.projectId, material.nodeId);
      items.push({ key: `view:${component.id}`, origin: 'view', reference, material });
    } catch (error) {
      items.push({ key: `view:${component.id}`, origin: 'view', issue: error instanceof Error ? error.message : String(error) });
    }
  }
  const saved = readCanvasComparisons(view);
  saved.items.forEach((item, index) => {
    const resolved = resolveCanvasComparison(nodes, view.projectId, item);
    if (!resolved.issue && items.some(existing => existing.reference?.nodeId === resolved.reference?.nodeId)) return;
    items.push({ key: `comparison:${index}`, origin: 'comparison', ...resolved });
  });
  return { items, ...(saved.issue ? { issue: saved.issue } : {}) };
}

/** Handoff to CanvasDraftActions only. Its native composer owns preview,
 * inherited context, draft creation, and subsequent execution authorization. */
export function prepareCanvasComparisonDraft(graph: WorkbenchGraph, nodeId: string, expected: SavedCanvasView,
  selected: readonly CanvasComparisonReference[], readOnly = false) {
  if (readOnly) throw new Error('只读画布不能起草研究问题。');
  const { view } = currentComparisonView(graph, nodeId, expected);
  if (!selected.length) throw new Error('请明确选择本次执行的原材料节点。');
  const available = canvasViewComparisonMaterials(graph.nodes, view).items;
  const sourceNodeIds: string[] = [];
  for (const reference of selected) {
    const resolved = resolveCanvasComparison(graph.nodes, view.projectId, reference);
    if (resolved.issue) throw new Error(resolved.issue);
    if (!available.some(item => !item.issue && item.reference && canonicalJson(item.reference) === canonicalJson(reference))) {
      throw new Error('所选原材料已不在当前视图中，请重新核对。');
    }
    if (!sourceNodeIds.includes(reference.nodeId)) sourceNodeIds.push(reference.nodeId);
  }
  return { intent: sourceNodeIds.length > 1 ? 'fan-in' as const : 'branch' as const, sourceNodeIds,
    entryPoint: 'canvas' as const, researchMode: 'evidence' as const,
    initialGoal: '请综合比较所选来源，保留各分支的条件、版本与证据限制，并说明仍需核验的问题。' };
}
