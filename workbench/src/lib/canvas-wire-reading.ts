import {
  edgeKind,
  noteText,
  resolveEdgeContextPassMode,
  type ContextPassMode,
  type WorkbenchEdge,
  type WorkbenchNode,
} from './model.ts';
import { isDerivationEdge } from './lineage-path.ts';
import { isBranchReferenceEdge } from './canvas-branch-references.ts';
import { readLocalPdfReference } from './research-pdf.ts';
import { readResearchFileReference } from './research-file.ts';

export interface CanvasWireReading {
  edgeId: string;
  kindLabel: string;
  contextPassMode: ContextPassMode | null;
  sourceLabel: string;
  targetLabel: string;
  disconnectable: boolean;
  disconnectLabel: string;
  isPendingReference: boolean;
  isUsedReference: boolean;
  isDerivation: boolean;
}

function shortCardTitle(node: WorkbenchNode | undefined, fallbackId: string): string {
  if (!node) return fallbackId;
  const pdf = readLocalPdfReference(node.data.researchFile);
  if (pdf?.name) return pdf.name;
  const file = readResearchFileReference(node.data.researchFile);
  if (file?.name) return file.name;
  if (node.data.kind === 'file' && node.data.attachmentNames[0]) return node.data.attachmentNames[0];
  if (node.data.kind === 'link') return node.data.linkTitle || node.data.linkUrl || '链接';
  const raw = (node.data.question || noteText(node.data.question) || node.data.summary || node.data.response || fallbackId)
    .split('\n')
    .map(line => line.replace(/^#+\s*/, '').trim())
    .find(Boolean) ?? fallbackId;
  return raw.length > 26 ? `${raw.slice(0, 26)}…` : raw;
}

/** Describe a canvas edge for the prototype footer wireReading and midpoint unlink affordance. */
export function describeCanvasWire(
  edge: WorkbenchEdge,
  nodes: WorkbenchNode[],
  edges?: readonly WorkbenchEdge[],
): CanvasWireReading {
  const derivation = isDerivationEdge(edge, nodes);
  const pendingReference = !derivation && isBranchReferenceEdge(edge, nodes);
  const usedReference = !derivation && !pendingReference && (edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind));
  const kind = edgeKind(edge);
  const contextPassMode = derivation ? null : resolveEdgeContextPassMode(edge, nodes, edges);
  const sourceNode = nodes.find(item => item.id === edge.source);
  const targetNode = nodes.find(item => item.id === edge.target);
  const targetLocked = Boolean(targetNode?.data.canvasExecution || targetNode?.data.researchDelivery);
  const kindLabel = derivation
    ? '摘自'
    : kind === 'dependency'
      ? (edge.data.dependencySatisfied ? '前置已结案' : '阻塞依赖')
      : kind === 'provenance'
        ? '溯源引用'
        : kind === 'watch'
          ? '观察'
          : contextPassMode === 'session-carry'
            ? '会话延续'
            : contextPassMode === 'output-citation'
              ? (pendingReference ? '输出引用 · 待发送' : usedReference ? '输出引用 · 已引用' : '输出引用')
              : pendingReference
                ? '待发送引用'
                : usedReference
                  ? '已引用'
                  : kind === 'reference'
                    ? '输出引用'
                    : targetNode?.data.questionDraft
                      ? '会话延续'
                      : '会话延续';
  const disconnectable = !derivation && !usedReference && kind !== 'dependency' && (!pendingReference || !targetLocked);
  const disconnectLabel = pendingReference ? '移除待发送的引用' : '断开连线';
  return {
    edgeId: edge.id,
    kindLabel,
    contextPassMode,
    sourceLabel: shortCardTitle(sourceNode, edge.source),
    targetLabel: shortCardTitle(targetNode, edge.target),
    disconnectable,
    disconnectLabel,
    isPendingReference: pendingReference,
    isUsedReference: usedReference,
    isDerivation: derivation,
  };
}
