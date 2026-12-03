import {
  DEFAULT_CANVAS_TITLE,
  buildFallbackCanvasTitle,
  buildFallbackNodeTitle,
  formatReplayTitle,
  isConfirmationOnlyTurn,
} from '../../../packages/workbench-protocols/src/canvas-title-contract.mjs';
import {
  nodeDisplayTitle,
  nodeFinding,
  type WorkbenchNode,
  type WorkbenchNodeData,
} from './model.ts';
import { isWorkItemProjectionNode } from './phytory-projection.ts';
import { cardRenderWidth } from './canvas-card-layout.ts';

export interface TitleActionHandlers {
  regenerateCanvasTitle?: (projectId: string) => Promise<boolean>;
  regenerateNodeTitle?: (nodeId: string) => Promise<boolean>;
  suggestFrameTitle?: (frameId: string) => Promise<boolean>;
}

let registeredHandlers: TitleActionHandlers = {};

/**
 * Register async LLM-backed title action handlers (used by Slice 4 #130 to wire
 * host `ctx.llm` naming routes into Header, Sidebar, and NodeContextMenu without
 * altering UI menu structures). Returns an unregister callback.
 */
export function registerTitleActionHandlers(handlers: TitleActionHandlers): () => void {
  const previous = registeredHandlers;
  registeredHandlers = { ...registeredHandlers, ...handlers };
  return () => {
    registeredHandlers = previous;
  };
}

export function getTitleActionHandlers(): Readonly<TitleActionHandlers> {
  return registeredHandlers;
}

export interface ResolvedThoughtTitle {
  title: string;
  fallbackTitle: string;
  isExplicit: boolean;
  isLocked: boolean;
}

/**
 * Resolve the single-line Node Semantic Title displayed on ThoughtNodeCard
 * (work-tier primary header row + collapsed state + overview title).
 * Never mutates `question` or `response`.
 */
export function resolveThoughtNodeSemanticTitle(
  data: WorkbenchNodeData,
  emptyFallback = '思考',
): ResolvedThoughtTitle {
  const rawSource = data.question.trim() || nodeFinding(data).trim();
  const fallbackTitle = rawSource !== ''
    ? (buildFallbackNodeTitle(rawSource) || emptyFallback)
    : emptyFallback;
  const explicit = nodeDisplayTitle(data);
  if (explicit !== null) {
    return {
      title: explicit,
      fallbackTitle,
      isExplicit: true,
      isLocked: data.titleLocked === true,
    };
  }
  return {
    title: fallbackTitle,
    fallbackTitle,
    isExplicit: false,
    isLocked: data.titleLocked === true,
  };
}

/**
 * Build a deterministic fallback Node Semantic Title for a Thought Node.
 * For Comparative Replay (`replayOf`) nodes, applies `formatReplayTitle` (`V2`/`V3`)
 * relative to the baseline node and existing replay siblings.
 */
export function buildDeterministicNodeTitleFallback(
  node: WorkbenchNode,
  allNodes: readonly WorkbenchNode[],
  redundantPrefixes: readonly string[] = [],
): string {
  if (node.data.replayOf) {
    const baseNode = allNodes.find((candidate) => candidate.id === node.data.replayOf);
    const baseTitle = baseNode
      ? resolveThoughtNodeSemanticTitle(baseNode.data).title
      : buildFallbackNodeTitle(node.data.question || nodeFinding(node.data), { redundantPrefixes });
    const siblingTitles = allNodes
      .filter((candidate) => candidate.id !== node.id && candidate.data.replayOf === node.data.replayOf)
      .map((candidate) => resolveThoughtNodeSemanticTitle(candidate.data).title);
    return formatReplayTitle(baseTitle, { existingTitles: siblingTitles });
  }
  const rawSource = node.data.question.trim() || nodeFinding(node.data).trim();
  return buildFallbackNodeTitle(rawSource, { redundantPrefixes });
}

/**
 * Build a deterministic fallback Canvas Title (`对象｜目标`) from the canvas's
 * substantive non-archived nodes when no LLM handler is registered yet.
 */
export function buildDeterministicCanvasTitleFallback(
  nodes: readonly WorkbenchNode[],
  options: { workspaceName?: string } = {},
): string {
  const activeNodes = nodes.filter((node) => !node.data.archived);
  const thoughtCandidates = activeNodes.filter(
    (node) => node.data.kind === 'thought' && !isWorkItemProjectionNode(node) && !node.data.canvasResearchView,
  );
  // Prefer substantive root/completed thought questions first
  const orderedThoughts = [...thoughtCandidates].sort((a, b) => {
    const score = (n: WorkbenchNode) =>
      (n.data.isRoot ? 4 : 0)
      + (n.data.dshTurnState === 'completed' || n.data.response.trim() !== '' ? 2 : 0)
      + (nodeDisplayTitle(n.data) ? 1 : 0);
    return score(b) - score(a);
  });

  for (const node of orderedThoughts) {
    const source = node.data.question.trim() || nodeDisplayTitle(node.data) || '';
    if (!source || isConfirmationOnlyTurn(source)) continue;
    const candidate = buildFallbackCanvasTitle(source, { workspaceName: options.workspaceName });
    if (candidate !== DEFAULT_CANVAS_TITLE) return candidate;
  }

  // Fallback to work-item or frame / content titles when no thought nodes exist
  for (const node of activeNodes) {
    const source = node.data.workItemProjection?.item.title
      || nodeDisplayTitle(node.data)
      || node.data.question.trim();
    if (!source || isConfirmationOnlyTurn(source)) continue;
    const candidate = buildFallbackCanvasTitle(source, { workspaceName: options.workspaceName });
    if (candidate !== DEFAULT_CANVAS_TITLE) return candidate;
  }

  return DEFAULT_CANVAS_TITLE;
}

/**
 * Collect concise titles/snippets from non-archived non-frame nodes located inside
 * a free Frame's bounding box. Returns an empty array for `phytoryRegion` frames.
 */
export function collectContainedFrameNodeTitles(
  frameNode: WorkbenchNode,
  allNodes: readonly WorkbenchNode[],
): string[] {
  if (frameNode.data.kind !== 'frame' || frameNode.data.phytoryRegion || frameNode.data.phytoryRegionId) {
    return [];
  }
  const fx = frameNode.position.x;
  const fy = frameNode.position.y;
  const fw = typeof frameNode.width === 'number' && frameNode.width > 0 ? frameNode.width : 480;
  const fh = typeof frameNode.height === 'number' && frameNode.height > 0 ? frameNode.height : 320;

  const contained = allNodes.filter((candidate) => {
    if (candidate.id === frameNode.id || candidate.data.archived || candidate.data.kind === 'frame') {
      return false;
    }
    const cw = cardRenderWidth(candidate);
    const ch = typeof candidate.height === 'number' && candidate.height > 0 ? candidate.height : 120;
    const centerX = candidate.position.x + cw / 2;
    const centerY = candidate.position.y + ch / 2;
    return centerX >= fx && centerX <= fx + fw && centerY >= fy && centerY <= fy + fh;
  });

  if (contained.length === 0) return [];

  const snippets: string[] = [];
  for (const item of contained) {
    const explicit = nodeDisplayTitle(item.data);
    if (explicit) {
      snippets.push(explicit);
      continue;
    }
    if (item.data.workItemProjection?.item.title) {
      snippets.push(item.data.workItemProjection.item.title);
      continue;
    }
    const q = item.data.question.trim();
    if (q && !isConfirmationOnlyTurn(q)) {
      snippets.push(q);
    } else if (item.data.linkTitle?.trim()) {
      snippets.push(item.data.linkTitle.trim());
    }
  }
  return snippets;
}

/**
 * Find non-archived non-frame nodes contained inside a free Frame's bounding box
 * and synthesize a deterministic `短词：说明` region title suggestion.
 */
export function buildDeterministicFrameTitleSuggestion(
  frameNode: WorkbenchNode,
  allNodes: readonly WorkbenchNode[],
  redundantPrefixes: readonly string[] = [],
): string | null {
  const snippets = collectContainedFrameNodeTitles(frameNode, allNodes);
  if (snippets.length === 0) return null;
  const combined = snippets.slice(0, 3).join('；');
  const suggestion = buildFallbackNodeTitle(combined, { redundantPrefixes });
  return suggestion.trim() === '' ? null : suggestion;
}
