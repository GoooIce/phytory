/**
 * Pure state machine & validators for Ticket #36:
 * - Bidirectional dependency edge add/remove planning with cycle detection
 * - Legal frame drag-in/out & cross-type drop rejection
 * - Non-destructive explicit promotion draft & provenance edge builders
 * - 3-tier work-item delete boundary confirmation planner
 * - `etag` conflict state & deterministic line diff computation
 */
import {
  detectDependencyCycle,
  type PhytoryWorkspaceSnapshot,
  type WorkItemKind,
  type WorkItemState,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { nodeCenter, nodeRect } from './graph.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import {
  isPhytoryRegionFrame,
  isPinnedArtifactNode,
  isWorkDependencyEdge,
  isWorkItemProjectionNode,
} from './phytory-projection.ts';

const WORK_KIND_LABELS: Record<WorkItemKind, string> = {
  effort: '探索地图',
  decision: '决策票',
  triage: '接诊单',
  spec: '规格',
  slice: '执行切片',
  diagnostic: '故障诊断环',
};

const REGION_KIND_LABELS: Record<'effort' | 'spec' | 'triage' | 'diagnostic', string> = {
  effort: '探索地图',
  spec: '规格',
  triage: '接诊单收件区',
  diagnostic: '故障诊断环区域',
};

export type DependencyEdgeAddPlan =
  | {
      ok: true;
      sourceWorkItemId: string;
      targetWorkItemId: string;
      nextBlockedBy: string[];
      expectedEtag: string;
    }
  | {
      ok: false;
      reason: string;
    };

export type DependencyEdgeRemovePlan =
  | {
      ok: true;
      sourceWorkItemId: string;
      targetWorkItemId: string;
      nextBlockedBy: string[];
      expectedEtag: string;
    }
  | {
      ok: false;
      reason: string;
    };

/**
 * Validate and plan adding a work-item dependency edge (`sourceNodeId -> targetNodeId`,
 * meaning `target` becomes blocked by `source`). Enforces strict layer isolation and cycle rejection.
 */
export function planDependencyEdgeAdd(
  nodes: readonly WorkbenchNode[],
  _edges: readonly WorkbenchEdge[],
  sourceNodeId: string,
  targetNodeId: string,
): DependencyEdgeAddPlan {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const srcNode = byId.get(sourceNodeId);
  const dstNode = byId.get(targetNodeId);
  if (!srcNode || !dstNode) {
    return { ok: false, reason: '连接端点节点已不存在' };
  }
  if (srcNode.data.workItemParseError || dstNode.data.workItemParseError) {
    return { ok: false, reason: '解析异常卡片处于只读状态，请先在外部编辑器修复 YAML Frontmatter' };
  }
  const srcProj = srcNode.data.workItemProjection;
  const dstProj = dstNode.data.workItemProjection;
  if (!srcProj || !dstProj) {
    return { ok: false, reason: '思维分支边不能跨层接入工作项依赖图，请改用「转为工作项」或溯源引用' };
  }
  if (srcProj.item.id === dstProj.item.id) {
    return { ok: false, reason: '不能把工作项连接到自身' };
  }
  if (dstProj.item.blockedBy.includes(srcProj.item.id)) {
    return { ok: false, reason: `依赖边 ${srcProj.item.id} → ${dstProj.item.id} 已经存在` };
  }

  const allItems = nodes
    .map((node) => node.data.workItemProjection?.item)
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  if (detectDependencyCycle(allItems, srcProj.item.id, dstProj.item.id)) {
    return {
      ok: false,
      reason: `依赖边 ${srcProj.item.id} → ${dstProj.item.id} 会形成循环依赖，已拦截写入`,
    };
  }

  return {
    ok: true,
    sourceWorkItemId: srcProj.item.id,
    targetWorkItemId: dstProj.item.id,
    nextBlockedBy: [...dstProj.item.blockedBy, srcProj.item.id],
    expectedEtag: dstProj.item.etag,
  };
}

/**
 * Plan removing a work-item dependency edge from the target file's `blocked_by` frontmatter.
 */
export function planDependencyEdgeRemove(
  nodes: readonly WorkbenchNode[],
  edge: WorkbenchEdge,
): DependencyEdgeRemovePlan {
  if (!isWorkDependencyEdge(edge)) {
    return { ok: false, reason: '该连线不是工作项依赖边' };
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const srcItem = byId.get(edge.source)?.data.workItemProjection?.item;
  const dstItem = byId.get(edge.target)?.data.workItemProjection?.item;
  if (!srcItem || !dstItem) {
    return { ok: false, reason: '未找到该依赖边对应的工作项投影' };
  }
  return {
    ok: true,
    sourceWorkItemId: srcItem.id,
    targetWorkItemId: dstItem.id,
    nextBlockedBy: dstItem.blockedBy.filter((id) => id !== srcItem.id),
    expectedEtag: dstItem.etag,
  };
}

export type FrameDropEvaluation =
  | { action: 'noop' }
  | { action: 'reject'; reason: string }
  | {
      action: 'reparent';
      workItemId: string;
      expectedEtag: string;
      parentSlug: string;
      parentId: string | null;
      targetRegionTitle: string;
    }
  | {
      action: 'detach';
      workItemId: string;
      expectedEtag: string;
      parentSlug: null;
      parentId: null;
    };

function findEnclosingRegionFrame(
  node: WorkbenchNode,
  allNodes: readonly WorkbenchNode[],
): WorkbenchNode | null {
  const center = nodeCenter(node);
  const candidates: Array<{ frame: WorkbenchNode; area: number }> = [];
  for (const candidate of allNodes) {
    if (candidate.id === node.id || !isPhytoryRegionFrame(candidate)) continue;
    const rect = nodeRect(candidate);
    if (
      center.x >= rect.x
      && center.x <= rect.x + rect.width
      && center.y >= rect.y
      && center.y <= rect.y + rect.height
    ) {
      candidates.push({ frame: candidate, area: rect.width * rect.height });
    }
  }
  candidates.sort((a, b) => a.area - b.area);
  return candidates[0]?.frame ?? null;
}

function isCompatibleParentRegion(
  workItemKind: WorkItemKind,
  regionKind: 'effort' | 'spec' | 'triage' | 'diagnostic',
): boolean {
  if (workItemKind === 'decision') return regionKind === 'effort';
  if (workItemKind === 'slice') return regionKind === 'spec';
  if (workItemKind === 'triage') return regionKind === 'triage';
  if (workItemKind === 'diagnostic') return regionKind === 'diagnostic';
  return false;
}

/**
 * Evaluate the legality of dropping a node after dragging on the canvas.
 * - Repositioning within the same parent region returns `{ action: 'noop' }` (never mutates `.phytory/`).
 * - Moving a `decision` between `effort` frames or a `slice` between `spec` frames returns `reparent`.
 * - Dragging a `decision` or `slice` out to open canvas returns `detach`.
 * - Cross-type drops (or dragging a Thought Node into a Work-Item region frame) return `reject`.
 */
export function evaluateWorkItemFrameDrop(
  node: WorkbenchNode,
  allNodes: readonly WorkbenchNode[],
): FrameDropEvaluation {
  if (isPhytoryRegionFrame(node) || node.data.kind === 'frame' || isPinnedArtifactNode(node)) {
    return { action: 'noop' };
  }
  if (node.data.workItemParseError) {
    return { action: 'noop' };
  }

  const targetFrame = findEnclosingRegionFrame(node, allNodes);
  const targetRegion = targetFrame?.data.phytoryRegion;

  // Free thought nodes cannot be dropped directly into work-item region frames.
  if (!isWorkItemProjectionNode(node)) {
    if (targetRegion) {
      return {
        action: 'reject',
        reason: `思维节点不能直接拖入「${targetRegion.title}」区域框，请改用「转为工作项」或立案操作。`,
      };
    }
    return { action: 'noop' };
  }

  const item = node.data.workItemProjection?.item;
  if (!item) return { action: 'noop' };

  if (targetRegion) {
    if (!isCompatibleParentRegion(item.kind, targetRegion.kind)) {
      const itemLabel = WORK_KIND_LABELS[item.kind] ?? item.kind;
      const regionLabel = REGION_KIND_LABELS[targetRegion.kind] ?? targetRegion.kind;
      return {
        action: 'reject',
        reason: `「${itemLabel}」不能跨类拖入「${regionLabel}」区域框，请改用「转为工作项」或重新立案操作。`,
      };
    }
    if (item.kind === 'triage' || item.kind === 'diagnostic') {
      return { action: 'noop' };
    }
    const nextParentId = targetRegion.workItemId ?? null;
    if (item.parentSlug === targetRegion.slug && (item.parentId ?? null) === nextParentId) {
      return { action: 'noop' };
    }
    return {
      action: 'reparent',
      workItemId: item.id,
      expectedEtag: item.etag,
      parentSlug: targetRegion.slug,
      parentId: nextParentId,
      targetRegionTitle: targetRegion.title,
    };
  }

  // Dropped outside any work-item region frame: allow detaching decisions & slices.
  if ((item.kind === 'decision' || item.kind === 'slice') && (item.parentSlug !== null || item.parentId !== null)) {
    return {
      action: 'detach',
      workItemId: item.id,
      expectedEtag: item.etag,
      parentSlug: null,
      parentId: null,
    };
  }

  return { action: 'noop' };
}

export type PromotionTargetKind = 'triage' | 'decision' | 'fog' | 'context-pointer';

export interface PromotionDraft {
  sourceNodeId: string;
  title: string;
  body: string;
}

/**
 * Extract an initial non-destructive promotion title & body from a Thought Node
 * without mutating the source node.
 */
export function buildPromotionDraftFromNode(node: WorkbenchNode): PromotionDraft {
  const rawTitle = (node.data.question || node.data.linkTitle || node.data.summary || node.data.response || '未命名探索')
    .split('\n')[0]
    .trim();
  const title = rawTitle.length > 80 ? `${rawTitle.slice(0, 79)}…` : rawTitle;
  const parts: string[] = [];
  if (node.data.question.trim()) parts.push(`## 探索问题\n\n${node.data.question.trim()}`);
  if (node.data.response.trim()) parts.push(`## 探索要点\n\n${node.data.response.trim()}`);
  else if (node.data.summary.trim()) parts.push(`## 探索要点\n\n${node.data.summary.trim()}`);
  return {
    sourceNodeId: node.id,
    title: title || '未命名探索',
    body: parts.join('\n\n'),
  };
}

/**
 * Create a non-blocking provenance reference edge connecting a Thought Node to
 * a promoted Work-Item Projection Node (or spatial region / context pointer).
 */
export function createProvenanceEdge(sourceNodeId: string, targetNodeId: string, suffix?: string): WorkbenchEdge {
  const unique = suffix ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id: `prov:${sourceNodeId}->${targetNodeId}:${unique}`,
    source: sourceNodeId,
    target: targetNodeId,
    data: {
      isCrossLink: true,
      edgeRole: 'provenance',
      createdAt: new Date().toISOString(),
    },
  };
}

export type WorkItemDeleteTier = 'close' | 'hide' | 'physical';

export interface WorkItemDeleteTargetItem {
  nodeId: string;
  workItemId: string;
  kind: WorkItemKind;
  title: string;
  state: WorkItemState;
  closeState: WorkItemState;
  relativePath: string;
  etag: string;
}

export interface AffectedDependencySummary {
  edgeId: string;
  direction: 'upstream' | 'downstream';
  fromId: string;
  fromTitle: string;
  toId: string;
  toTitle: string;
}

export interface WorkItemDeleteBoundaryConfirm {
  items: WorkItemDeleteTargetItem[];
  otherNodeIds: string[];
  affectedDependencies: AffectedDependencySummary[];
  busy: boolean;
}

export function defaultCloseStateForWorkItem(kind: WorkItemKind): WorkItemState {
  if (kind === 'effort' || kind === 'decision') return 'out_of_scope';
  if (kind === 'triage') return 'wontfix';
  if (kind === 'spec') return 'superseded';
  return 'cancelled';
}

/**
 * Build the 3-tier delete boundary confirmation payload whenever a canvas delete
 * selection includes one or more projected work-item nodes.
 */
export function planWorkItemDeleteBoundary(input: {
  nodes: readonly WorkbenchNode[];
  targetIds: readonly string[];
  snapshot: PhytoryWorkspaceSnapshot | null;
}): WorkItemDeleteBoundaryConfirm | null {
  const byId = new Map(input.nodes.map((node) => [node.id, node]));
  const items: WorkItemDeleteTargetItem[] = [];
  const otherNodeIds: string[] = [];
  const seen = new Set<string>();

  for (const id of input.targetIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (!node) continue;
    const item = node.data.workItemProjection?.item;
    if (item) {
      items.push({
        nodeId: node.id,
        workItemId: item.id,
        kind: item.kind,
        title: item.title,
        state: item.state,
        closeState: defaultCloseStateForWorkItem(item.kind),
        relativePath: item.relativePath,
        etag: item.etag,
      });
    } else {
      otherNodeIds.push(node.id);
    }
  }

  if (items.length === 0) return null;

  const targetWorkItemIds = new Set(items.map((item) => item.workItemId));
  const titleById = new Map<string, string>();
  for (const wi of input.snapshot?.workItems ?? []) {
    titleById.set(wi.id, wi.title);
  }
  for (const item of items) {
    titleById.set(item.workItemId, item.title);
  }

  const affectedDependencies: AffectedDependencySummary[] = [];
  for (const dep of input.snapshot?.dependencyEdges ?? []) {
    const involvesFrom = targetWorkItemIds.has(dep.from);
    const involvesTo = targetWorkItemIds.has(dep.to);
    if (!involvesFrom && !involvesTo) continue;
    affectedDependencies.push({
      edgeId: dep.id,
      direction: involvesFrom ? 'downstream' : 'upstream',
      fromId: dep.from,
      fromTitle: titleById.get(dep.from) ?? dep.from,
      toId: dep.to,
      toTitle: titleById.get(dep.to) ?? dep.to,
    });
  }

  return {
    items,
    otherNodeIds,
    affectedDependencies,
    busy: false,
  };
}

export type WorkItemConflictOrigin =
  | 'work-item-truth'
  | 'triage-finalize'
  | 'spec-lock'
  | 'spec-tickets-commit'
  | 'retro-apply';

export interface WorkItemConflictState {
  workItemId: string;
  relativePath: string;
  origin?: WorkItemConflictOrigin;
  localTitle: string;
  localBody: string;
  localState?: WorkItemState;
  localClaimedBy?: string | null;
  localSummary?: string;
  diskEtag: string;
  diskTitle: string;
  diskBody: string;
  diskState: WorkItemState;
  diskClaimedBy: string | null;
  diskContent: string;
  detectedAt: string;
}

export interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

/**
 * Deterministic line-based LCS diff comparing disk content (baseline) with local edit.
 */
export function computeLineDiff(diskText: string, localText: string): DiffLine[] {
  const a = diskText === '' ? [] : diskText.replaceAll('\r\n', '\n').split('\n');
  const b = localText === '' ? [] : localText.replaceAll('\r\n', '\n').split('\n');
  const m = a.length;
  const n = b.length;

  // Guard against huge files: fall back to clean block diff above 400 lines.
  if (m * n > 160_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: 'removed', text })),
      ...b.map((text): DiffLine => ({ kind: 'added', text })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'removed', text: a[i] });
      i += 1;
    } else {
      out.push({ kind: 'added', text: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: 'removed', text: a[i] });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: 'added', text: b[j] });
    j += 1;
  }
  return out;
}
