import { edgeKind, noteText, type WorkbenchEdge, type WorkbenchNode } from './model.ts';
import { isDerivationEdge } from './lineage-path.ts';
import { isBranchReferenceEdge } from './canvas-branch-references.ts';
import { readLocalPdfReference } from './research-pdf.ts';
import { readResearchFileReference } from './research-file.ts';

export interface CanvasWireReading {
  edgeId: string;
  kindLabel: string;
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
export function describeCanvasWire(edge: WorkbenchEdge, nodes: WorkbenchNode[]): CanvasWireReading {
  const derivation = isDerivationEdge(edge, nodes);
  const pendingReference = !derivation && isBranchReferenceEdge(edge, nodes);
  const usedReference = !derivation && !pendingReference && (edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind));
  const kind = edgeKind(edge);
  const sourceNode = nodes.find(item => item.id === edge.source);
  const targetNode = nodes.find(item => item.id === edge.target);
  const targetLocked = Boolean(targetNode?.data.canvasExecution || targetNode?.data.researchDelivery);
  const kindLabel = derivation
    ? '摘自'
    : pendingReference
      ? '待发送引用'
      : usedReference
        ? '已引用'
        : kind === 'dependency'
          ? (edge.data.dependencySatisfied ? '前置已结案' : '阻塞依赖')
          : kind === 'provenance'
            ? '溯源引用'
            : kind === 'watch'
              ? '观察'
              : kind === 'reference'
                ? '引用'
                : targetNode?.data.questionDraft
                  ? '追问'
                  : '分叉';
  const disconnectable = !derivation && !usedReference && kind !== 'dependency' && (!pendingReference || !targetLocked);
  const disconnectLabel = pendingReference ? '移除待发送的引用' : '断开连线';
  return {
    edgeId: edge.id,
    kindLabel,
    sourceLabel: shortCardTitle(sourceNode, edge.source),
    targetLabel: shortCardTitle(targetNode, edge.target),
    disconnectable,
    disconnectLabel,
    isPendingReference: pendingReference,
    isUsedReference: usedReference,
    isDerivation: derivation,
  };
}
