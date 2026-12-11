import { NODE_WIDTH } from './graph.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import type { GraphWriteExpectation } from './canvas-graph-transaction.ts';
import { useWorkbench } from '../store.ts';

export interface SpawnPrefilledThoughtDraftOptions {
  /** Prefix used for the spawned thought node ID (e.g. `thought-triage`, `thought-route`). */
  idPrefix: string;
  /** Source node ID the spawned draft attaches to. */
  sourceNodeId: string;
  /** Whether the source node must exist in the graph before spawning (default `true`). */
  requireSourceNode?: boolean;
  /** Fallback position when `requireSourceNode` is `false` and the source node is not yet present. */
  fallbackPosition?: { x: number; y: number };
  question: string;
  summary: string;
  topic: string;
  branchContext?: string;
  draftSkill?: string;
  edgeRole: 'thought' | 'provenance';
  /** Prefix used for the connecting edge ID (`<edgeIdPrefix>:<source>-><target>`). */
  edgeIdPrefix: string;
  /** Explicit workspace override; defaults to source/canvas inherited workspace. */
  workspaceId?: string;
  /** Sibling counting mode for vertical stacking to the right of `sourceNodeId`. */
  siblingFilter?: 'all' | 'non-dependency' | 'thought-only';
  /** Optional expectation bounds verified atomically at commit time. */
  expect?: GraphWriteExpectation;
}

/**
 * Guarded single seam for spawning a prefilled right-side Thought Draft card plus its
 * connecting thought/provenance edge from a work item or router card (Q15/Q20).
 */
export function spawnPrefilledWorkItemThoughtDraft(
  options: SpawnPrefilledThoughtDraftOptions,
): string | null {
  const newId = `${options.idPrefix}-${crypto.randomUUID().slice(0, 8)}`;
  const requireSource = options.requireSourceNode !== false;
  const siblingFilter = options.siblingFilter ?? 'all';

  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    {
      ...options.expect,
      targetNodeIds: [options.sourceNodeId],
    },
    (current) => {
      const projectId = current.projectId ?? (requireSource ? null : 'default');
      if (!projectId) return null;
      const source = current.nodes.find((node) => node.id === options.sourceNodeId);
      if (requireSource && !source) return null;
      if (source?.data.archived) return null;

      const now = new Date().toISOString();
      const workspaceId = options.workspaceId
        ?? source?.data.questionDraft?.workspaceId
        ?? (current.projectId
          ? (current.phytoryWorkspaceId
            ?? inheritedCanvasWorkspace(current.projectId, [options.sourceNodeId], current.nodes))
          : undefined)
        ?? current.phytoryWorkspaceId
        ?? undefined;

      const existingSiblings = current.edges.filter((edge) => {
        if (edge.source !== options.sourceNodeId) return false;
        if (siblingFilter === 'non-dependency') {
          return edge.data.edgeRole !== 'dependency';
        }
        if (siblingFilter === 'thought-only') {
          return edge.data.edgeRole !== 'dependency' && edge.data.edgeRole !== 'provenance';
        }
        return true;
      }).length;

      const position = source
        ? {
            x: Math.round(source.position.x + NODE_WIDTH + 96),
            y: Math.round(source.position.y + existingSiblings * 180),
          }
        : (options.fallbackPosition ?? { x: 560, y: 120 });

      const newNode: WorkbenchNode = {
        id: newId,
        position,
        data: {
          kind: 'thought',
          question: options.question,
          response: '',
          summary: options.summary,
          topic: options.topic,
          isCollapsed: false,
          archived: false,
          tokenCount: 0,
          branchContext: options.branchContext ?? options.summary,
          evidence: null,
          evidenceSummary: '',
          instruction: '',
          linkUrl: '',
          linkTitle: '',
          attachmentNames: [],
          frameColor: 'gray',
          frameCarry: true,
          createdAt: now,
          modifiedAt: now,
          highlights: [],
          highlightCount: 0,
          isRoot: false,
          isBranch: true,
          isEvaluator: false,
          importSource: false,
          ...(options.draftSkill ? { draftSkill: options.draftSkill } : {}),
          dshPreset: source?.data.dshPreset ?? 'standard',
          ...(source?.data.dshModel ? { dshModel: source.data.dshModel } : {}),
          dshTurnState: 'draft',
          questionDraft: {
            version: 1,
            requestId: newId,
            projectId,
            composition: {
              mode: 'entity',
              condition: 'ln',
              direction: 'both',
              datasetVersion: null,
            },
            question: options.question,
            branchDraftText: options.question,
            intent: 'branch',
            branchParentNodeId: options.sourceNodeId,
            sourceNodeIds: [options.sourceNodeId],
            sourceSnapshots: [],
            contextText: options.question,
            ...(workspaceId ? { workspaceId } : {}),
            createdAt: now,
            updatedAt: now,
          },
        },
      };

      const newEdge: WorkbenchEdge = {
        id: `${options.edgeIdPrefix}:${options.sourceNodeId}->${newId}`,
        source: options.sourceNodeId,
        target: newId,
        data: {
          isCrossLink: options.edgeRole === 'provenance',
          edgeRole: options.edgeRole,
          createdAt: now,
        },
      };

      return {
        nodes: [...current.nodes, newNode],
        edges: [...current.edges, newEdge],
        selectedIds: [newId],
        selectedId: newId,
        markDirty: true,
        bumpRevision: true,
      };
    },
  );

  if (!tx.ok || !tx.changed) return null;
  useWorkbench.getState().focusNode(newId, { draftInput: true });
  return newId;
}

/**
 * Guarded helper to attach a deduplicated provenance edge between two canvas nodes
 * through `transactGraph`.
 */
export function ensureGuardedProvenanceEdge(
  sourceNodeId: string,
  targetNodeId: string,
  options?: {
    edgeId?: string;
    expect?: GraphWriteExpectation;
  },
): boolean {
  const edgeId = options?.edgeId ?? `prov:${sourceNodeId}->${targetNodeId}`;
  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    {
      ...options?.expect,
      targetNodeIds: [sourceNodeId],
    },
    (current) => {
      const liveSource = current.nodes.find((node) => node.id === sourceNodeId);
      if (!liveSource || liveSource.data.archived) return null;
      const exists = current.edges.some(
        (edge) =>
          edge.source === sourceNodeId
          && edge.target === targetNodeId
          && edge.data.edgeRole === 'provenance',
      );
      if (exists) return null;
      return {
        edges: [
          ...current.edges,
          {
            id: edgeId,
            source: sourceNodeId,
            target: targetNodeId,
            data: {
              isCrossLink: true,
              edgeRole: 'provenance',
              createdAt: new Date().toISOString(),
            },
          },
        ],
        markDirty: true,
        bumpRevision: true,
      };
    },
  );
  return tx.ok && tx.changed;
}
