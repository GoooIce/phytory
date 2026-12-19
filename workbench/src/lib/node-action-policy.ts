import { useMemo } from 'react';
import { validateCanvasReplayContext } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { canvasViewOrder, savedCanvasView, type SavedCanvasView } from './canvas-composed-view.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import type { MaterialSourceOrigin, SourceReaderDegradationReport } from './materials/types.ts';
import { isCompletedThoughtNode, type WorkbenchNode } from './model.ts';
import { isWorkItemProjectionNode } from './phytory-projection.ts';
import { useWorkbench } from '../store.ts';

export interface NodeActionSourceTarget {
  isFolder?: boolean;
  hasActiveEntry?: boolean;
  sourceOrigin?: MaterialSourceOrigin;
  hasWorkspacePath?: boolean;
  handleId?: string;
  degradationCode?: SourceReaderDegradationReport['code'] | null;
}

export interface NodeActionPolicyContext {
  /** Canvas read-only flag (including shared snapshots and read-only corpora). */
  readOnly: boolean;
  /** Safe read-only mode for an ungrouped (`未分组`) project canvas awaiting workspace assignment. */
  ungroupedReadOnly?: boolean;
  /** Single-record presentation card lock on the canvas (distinct from Stage Presentation Mode). */
  recordPresentation?: boolean;
  /** @deprecated Use `recordPresentation`. Kept temporarily during Q17 migration. */
  presentation?: boolean;
  /** Project transition state blocks all canvas and host mutations. */
  switchingProject?: boolean;
  /** Project recovery state blocks all canvas and host mutations. */
  projectRecovery?: 'missing' | 'unreadable' | null;
  /** Writable project ID (`null` when read-only or not backed by a writable project). */
  projectId?: string | null;
  /** Bound local Phytory workspace ID (`null`/`undefined` when unbound). */
  workspaceId?: string | null;
  /** True when the node already has a linked chart-viewer node on the canvas. */
  hasLinkedChartViewer?: boolean;
  /** Reference Source target metadata when evaluating Source Reader / file-card actions. */
  sourceTarget?: NodeActionSourceTarget;
}

export interface NodeActionCapabilities {
  // Core gating state
  readonly canvasReadOnly: boolean;
  readonly isArchived: boolean;
  readonly canMutateNode: boolean;

  // Read-only inspection & navigation (permitted in readOnly / presentation / archived)
  readonly canOpenDetails: boolean;
  readonly canOpenComposedViewDrawer: boolean;
  readonly canOpenSession: boolean;
  readonly canContinueInSessionMode: boolean;
  readonly canReplayNodeViewInSessionMode: boolean;
  readonly canFocus: boolean;
  readonly canCopyContent: boolean;
  readonly canOpenSourceReader: boolean;
  readonly canOpenFullscreen: boolean;
  readonly canLocateLinkedChartViewer: boolean;

  // Archive lifecycle & deletion (permitted when !canvasReadOnly, including on archived nodes)
  readonly canToggleArchive: boolean;
  readonly canDelete: boolean;

  // Graph, Thought, Composed View, and Card mutations (require canMutateNode)
  readonly canToggleCollapse: boolean;
  readonly canDuplicate: boolean;
  readonly canResize: boolean;
  readonly canBranchFollowUp: boolean;
  readonly canComparativeReplay: boolean;
  readonly canRerunFromPremiseDrift: boolean;
  readonly canToggleRejectedExploration: boolean;
  readonly canPromoteToWorkItem: boolean;
  readonly canOverrideExecutionChannel: boolean;
  readonly canEditComposedView: boolean;
  readonly canReorderComposedViewBlocks: boolean;
  readonly canExtractCharts: boolean;
  readonly canPopoutSingleChart: boolean;
  readonly canSyncDshTurn: boolean;
  readonly canCancelDshTurn: boolean;
  readonly canEditStickyNote: boolean;

  // Dual-layer semantic titling & display aliases (ADR-0013, require canMutateNode)
  readonly canEditThoughtTitle: boolean;
  readonly canRegenerateNodeTitle: boolean;
  readonly canUnlockNodeTitle: boolean;
  readonly canEditDisplayAlias: boolean;
  readonly canEditFrameTitle: boolean;
  readonly canSuggestFrameTitle: boolean;

  // Work-Item mutations & host triggers (require canMutateNode)
  readonly canEditWorkItem: boolean;
  readonly canConvertTriageToDiagnostic: boolean;
  readonly canOpenWorkItemWizard: boolean;

  // Reference Source mutations & host triggers (require canMutateNode)
  readonly canEditWorkspacePath: boolean;
  readonly canRelocateSourcePath: boolean;
  readonly canReplaceSourceCopy: boolean;
  readonly canCreateSourceExcerpt: boolean;
  readonly canDetachFolderEntry: boolean;
  readonly canOpenSourceWithSystemApp: boolean;
  readonly canRefreshSourceMetadata: boolean;
  readonly canPersistReaderMemory: boolean;
}

function hasResearchExcerpt(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === 'string' && kind.length > 0;
}

function isAnswerChartExcerpt(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const raw = value as { kind?: unknown; sourceNodeId?: unknown };
  return raw.kind === 'answer-chart' && typeof raw.sourceNodeId === 'string' && raw.sourceNodeId.trim().length > 0;
}

function isFolderNode(node: WorkbenchNode, sourceTarget?: NodeActionSourceTarget): boolean {
  if (sourceTarget?.isFolder !== undefined) return sourceTarget.isFolder;
  const preview = node.data.materialPreview;
  const previewKind = preview && typeof preview === 'object' ? (preview as { kind?: unknown }).kind : undefined;
  const researchFileKind = node.data.researchFile && typeof node.data.researchFile === 'object'
    ? (node.data.researchFile as { kind?: unknown }).kind
    : undefined;
  return previewKind === 'folder' || researchFileKind === 'local-folder' || Array.isArray(node.data.entries);
}

/**
 * Single pure policy mapping `(node, context)` to every allowed node action across
 * `CanvasRightDrawer`, `NodeContextMenu`, `ContentNodeCard`, and `SourceReaderPanel`.
 *
 * Invariants (CODING_STANDARDS.md & ADR-0009/0011/0012/0027):
 * - Canvas-level writability (`!canvasReadOnly`) and node-level mutability (`canMutateNode`)
 *   are derived exclusively from `canWriteGraph(state, 'graph-edit', ...)`.
 * - When `readOnly`, `recordPresentation`, `switchingProject`, or `projectRecovery`
 *   blocks edits, all graph-mutating, work-item-mutating, lifecycle, and
 *   host-triggering actions are blocked.
 * - When `node.data.archived` is true on a writable canvas, all mutating and host-triggering
 *   actions are blocked while read-only inspection and explicit unarchive/delete remain allowed.
 */
function hasNodeReplayProvenance(
  data: WorkbenchNode['data'],
  savedComposed: SavedCanvasView | null,
  fallbackWorkspaceId?: string | null,
): boolean {
  const prov = savedComposed?.handoffProvenance;
  if (prov?.replayContext && validateCanvasReplayContext(prov.replayContext).ok) {
    return true;
  }
  if (data.replayContext && validateCanvasReplayContext(data.replayContext).ok) {
    return true;
  }
  if (prov && prov.kind === 'workspace-report-stage') {
    const ws = (typeof prov.workspaceId === 'string' && prov.workspaceId.trim().length > 0)
      ? prov.workspaceId.trim()
      : (typeof fallbackWorkspaceId === 'string' && fallbackWorkspaceId.trim().length > 0 ? fallbackWorkspaceId.trim() : '');
    return ws.length > 0;
  }
  return false;
}

export function resolveNodeSessionId(data: WorkbenchNode['data']): string | undefined {
  const direct = data.canvasExecution?.sessionId
    ?? data.importSessionId
    ?? data.researchSessionId
    ?? data.dshSessionId;
  if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim();

  const legacyCanvasView = (data as { canvasView?: { sourceSessionId?: unknown } }).canvasView;
  if (typeof legacyCanvasView?.sourceSessionId === 'string' && legacyCanvasView.sourceSessionId.trim().length > 0) {
    return legacyCanvasView.sourceSessionId.trim();
  }

  const composed = data.canvasResearchView ? savedCanvasView(data.canvasResearchView) : null;
  if (composed) {
    if (typeof composed.sourceSessionId === 'string' && composed.sourceSessionId.trim().length > 0) {
      return composed.sourceSessionId.trim();
    }
    if (
      typeof composed.handoffProvenance?.sessionId === 'string'
      && composed.handoffProvenance.sessionId.trim().length > 0
    ) {
      return composed.handoffProvenance.sessionId.trim();
    }
    if (composed.mode !== 'static') {
      const receiptSessionId = composed.declarations.at(-1)?.sessionId;
      if (typeof receiptSessionId === 'string' && receiptSessionId.trim().length > 0) {
        return receiptSessionId.trim();
      }
    }
  }
  return undefined;
}

export function resolveNodeActionCapabilities(
  node: WorkbenchNode,
  context: NodeActionPolicyContext,
): NodeActionCapabilities {
  const lockState = {
    readOnly: context.readOnly,
    ungroupedReadOnly: context.ungroupedReadOnly ?? false,
    recordPresentation: context.recordPresentation ?? context.presentation ?? false,
    switchingProject: context.switchingProject ?? false,
    projectRecovery: context.projectRecovery ?? null,
  };
  const canvasReadOnly = !canWriteGraph(lockState, 'graph-edit').ok;
  const isArchived = Boolean(node.data.archived);
  const canMutateNode = canWriteGraph(lockState, 'graph-edit', { targetArchived: isArchived }).ok;

  const { data } = node;
  const isFrame = data.kind === 'frame';
  const isThought = data.kind === 'thought';
  const isFile = data.kind === 'file';
  const isNote = data.kind === 'note';
  const isLink = data.kind === 'link';
  const isWorkItem = isWorkItemProjectionNode(node);
  const isComposedView = data.canvasResearchView !== undefined;
  const savedComposed = isComposedView ? savedCanvasView(data.canvasResearchView) : null;
  const composedReceipt = savedComposed?.declarations.at(-1) ?? null;
  const composedOrderedCount = savedComposed && composedReceipt ? canvasViewOrder(savedComposed, composedReceipt).length : 0;
  const isFreeThought = isThought && !isWorkItem && !isComposedView;
  const isPhytoryRegionFrame = isFrame && Boolean(data.phytoryRegion || data.phytoryRegionId);
  const isFreeFrame = isFrame && !isPhytoryRegionFrame;
  const isAliasableNode = !isWorkItem && !isFrame && (isFile || isLink || isNote || isComposedView);

  const sessionId = resolveNodeSessionId(data);
  const hasSessionId = typeof sessionId === 'string' && sessionId.length > 0;
  const hasDshSessionId = typeof data.dshSessionId === 'string' && data.dshSessionId.length > 0;
  const isDshActive = data.dshTurnState === 'running' || data.dshTurnState === 'waiting';
  const isDshError = data.dshTurnState === 'error';
  const isEmptyFailedOrCancelledThought = isFreeThought
    && (data.dshTurnState === 'error' || data.dshTurnState === 'cancelled')
    && (data.response ?? '').trim() === '';

  const isExcerptCard = hasResearchExcerpt(data.researchExcerpt);
  const isChartExcerpt = isAnswerChartExcerpt(data.researchExcerpt);
  const isStickyNote = isNote && !isExcerptCard;
  const chartCount = Array.isArray(data.analysisCharts) ? data.analysisCharts.length : 0;
  const hasCharts = chartCount > 0;

  const hasWritableProject = context.projectId === undefined ? true : Boolean(context.projectId);
  const workspaceBound = Boolean(context.workspaceId);

  const composedViewProjectMatch = savedComposed !== null && (
    savedComposed.mode === 'static'
    || context.projectId === undefined
    || context.projectId === savedComposed.projectId
  );

  const canBranchSourceEligible = Boolean(
    data.response
    || data.canvasExecution
    || data.canvasAnswer
    || data.record
    || isDshActive
    || isNote
    || isFile
    || isLink,
  );

  const sourceTarget = context.sourceTarget;
  const folder = isFile && isFolderNode(node, sourceTarget);
  const degradationCode = sourceTarget?.degradationCode ?? null;
  const sourceOrigin = sourceTarget?.sourceOrigin ?? data.sourceOrigin;
  const hasWorkspacePath = sourceTarget?.hasWorkspacePath ?? Boolean(data.workspacePath);
  const handleId = sourceTarget?.handleId;

  const hasWorkItemRecord = Boolean(data.workItemProjection?.item);
  const workItemKind = data.workItemProjection?.item.kind;

  const canEditComposedView = canMutateNode && composedViewProjectMatch;
  const hasReplayProvenance = hasNodeReplayProvenance(data, savedComposed, context.workspaceId);

  return {
    canvasReadOnly,
    isArchived,
    canMutateNode,

    // Read-only inspection & navigation
    canOpenDetails: !isComposedView,
    canOpenComposedViewDrawer: isComposedView,
    canOpenSession: hasSessionId,
    canContinueInSessionMode: canMutateNode && (isFreeThought || (isComposedView && hasSessionId)),
    canReplayNodeViewInSessionMode: canMutateNode && (isComposedView || isFreeThought) && hasReplayProvenance,
    canFocus: true,
    canCopyContent: true,
    canOpenSourceReader: isFile,
    canOpenFullscreen: !isFile && !isFrame,
    canLocateLinkedChartViewer: hasCharts && !isChartExcerpt && Boolean(context.hasLinkedChartViewer),

    // Archive lifecycle & deletion
    canToggleArchive: !canvasReadOnly,
    canDelete: !canvasReadOnly,

    // Graph / Thought / Composed View / Card mutations
    canToggleCollapse: canMutateNode && !isFrame && !isFile && !isNote && !isLink,
    canDuplicate: canMutateNode,
    canResize: canMutateNode,
    canBranchFollowUp: canMutateNode && !isFrame && !isComposedView && canBranchSourceEligible,
    canComparativeReplay: canMutateNode && isFreeThought && isCompletedThoughtNode(node),
    canRerunFromPremiseDrift: canMutateNode && isFreeThought,
    canToggleRejectedExploration: canMutateNode && isFreeThought && !isEmptyFailedOrCancelledThought,
    canPromoteToWorkItem: canMutateNode && !isFrame && !isWorkItem && !isEmptyFailedOrCancelledThought,
    canOverrideExecutionChannel: canMutateNode && (isThought || Boolean(data.questionDraft)),
    canEditComposedView,
    canReorderComposedViewBlocks: canEditComposedView && composedOrderedCount > 1,
    canExtractCharts: canMutateNode && hasCharts && !isChartExcerpt,
    canPopoutSingleChart: canMutateNode && isChartExcerpt && chartCount > 1,
    canSyncDshTurn: canMutateNode && hasDshSessionId && (isDshActive || isDshError),
    canCancelDshTurn: canMutateNode && hasDshSessionId && isDshActive,
    canEditStickyNote: canMutateNode && isStickyNote,

    // Dual-layer semantic titling & display aliases (ADR-0013)
    canEditThoughtTitle: canMutateNode && isFreeThought,
    canRegenerateNodeTitle: canMutateNode && isFreeThought,
    canUnlockNodeTitle: canMutateNode && isFreeThought && data.titleLocked === true,
    canEditDisplayAlias: canMutateNode && isAliasableNode,
    canEditFrameTitle: canMutateNode && isFreeFrame,
    canSuggestFrameTitle: canMutateNode && isFreeFrame,

    // Work-Item mutations & host triggers
    canEditWorkItem: canMutateNode && hasWorkItemRecord,
    canConvertTriageToDiagnostic: canMutateNode && hasWorkItemRecord && workItemKind === 'triage',
    canOpenWorkItemWizard: canMutateNode && hasWorkItemRecord,

    // Reference Source mutations & host triggers
    canEditWorkspacePath: canMutateNode && isFile,
    canRelocateSourcePath: canMutateNode && isFile && (
      data.workspacePathStatus === 'missing' || degradationCode === 'missing'
    ),
    canReplaceSourceCopy: canMutateNode && isFile && !folder && hasWritableProject && sourceOrigin !== 'workspace-ref',
    canCreateSourceExcerpt: canMutateNode && isFile && hasWritableProject,
    canDetachFolderEntry: canMutateNode && isFile && folder && hasWritableProject,
    canOpenSourceWithSystemApp: canMutateNode && isFile && degradationCode !== 'missing' && Boolean(
      (workspaceBound && hasWorkspacePath) || handleId,
    ),
    canRefreshSourceMetadata: canMutateNode && isFile,
    canPersistReaderMemory: canMutateNode && isFile,
  };
}

export type NodeCapabilityTarget =
  | WorkbenchNode
  | {
      readonly id: string;
      readonly data: WorkbenchNode['data'];
      readonly position?: { readonly x: number; readonly y: number };
    };

export interface NodeCapabilityStoreSlice {
  readonly readOnly: boolean;
  readonly ungroupedReadOnly?: boolean;
  readonly recordPresentation: boolean;
  readonly switchingProject: boolean;
  readonly projectRecovery: 'missing' | 'unreadable' | null;
  readonly source: 'project' | 'corpus' | 'share' | null;
  readonly projectId: string | null;
  readonly phytoryWorkspaceId: string | null;
}

export interface UseNodeCapabilitiesOptions {
  /** Additional caller-level read-only flag OR'd with `store.readOnly`. */
  readOnly?: boolean;
  /** Explicit projectId override (defaults to writable project ID derived from `source` + `projectId`). */
  projectId?: string | null;
  /** Explicit workspaceId override (defaults to `phytoryWorkspaceId ?? node.data.questionDraft?.workspaceId ?? null`). */
  workspaceId?: string | null;
  /** True when the node already has a linked chart-viewer node on the canvas. */
  hasLinkedChartViewer?: boolean;
  /** Reference Source target metadata when evaluating Source Reader / file-card actions. */
  sourceTarget?: NodeActionSourceTarget;
}

const DEFAULT_CAPABILITY_POSITION = Object.freeze({ x: 0, y: 0 });

function toWorkbenchCapabilityNode(target: NodeCapabilityTarget): WorkbenchNode {
  if ('position' in target && target.position) {
    return target as WorkbenchNode;
  }
  return {
    id: target.id,
    position: DEFAULT_CAPABILITY_POSITION,
    data: target.data,
  };
}

export function resolveNodeCapabilitiesFromState(
  node: NodeCapabilityTarget,
  state: NodeCapabilityStoreSlice,
  options?: UseNodeCapabilitiesOptions,
): NodeActionCapabilities;
export function resolveNodeCapabilitiesFromState(
  node: NodeCapabilityTarget | null | undefined,
  state: NodeCapabilityStoreSlice,
  options?: UseNodeCapabilitiesOptions,
): NodeActionCapabilities | null;
export function resolveNodeCapabilitiesFromState(
  node: NodeCapabilityTarget | null | undefined,
  state: NodeCapabilityStoreSlice,
  options?: UseNodeCapabilitiesOptions,
): NodeActionCapabilities | null {
  if (!node) return null;
  const normalizedNode = toWorkbenchCapabilityNode(node);
  const derivedProjectId = state.source === 'corpus' || state.source === 'share'
    ? null
    : state.projectId;
  const effectiveProjectId = options?.projectId !== undefined
    ? options.projectId
    : derivedProjectId;
  const effectiveWorkspaceId = options?.workspaceId !== undefined
    ? options.workspaceId
    : (state.phytoryWorkspaceId ?? normalizedNode.data.questionDraft?.workspaceId ?? null);

  return resolveNodeActionCapabilities(normalizedNode, {
    readOnly: Boolean(options?.readOnly || state.readOnly),
    ungroupedReadOnly: Boolean(state.ungroupedReadOnly),
    recordPresentation: state.recordPresentation,
    switchingProject: state.switchingProject,
    projectRecovery: state.projectRecovery,
    projectId: effectiveProjectId,
    workspaceId: effectiveWorkspaceId,
    hasLinkedChartViewer: options?.hasLinkedChartViewer,
    sourceTarget: options?.sourceTarget,
  });
}

/**
 * Single React hook mapping a `WorkbenchNode` (or `{ id, data }` card props) and live
 * workbench lock/project/workspace state to `NodeActionCapabilities`.
 */
export function useNodeCapabilities(
  node: NodeCapabilityTarget,
  options?: UseNodeCapabilitiesOptions,
): NodeActionCapabilities;
export function useNodeCapabilities(
  node: NodeCapabilityTarget | null | undefined,
  options?: UseNodeCapabilitiesOptions,
): NodeActionCapabilities | null;
export function useNodeCapabilities(
  node: NodeCapabilityTarget | null | undefined,
  options?: UseNodeCapabilitiesOptions,
): NodeActionCapabilities | null {
  const storeReadOnly = useWorkbench((state) => state.readOnly);
  const ungroupedReadOnly = useWorkbench((state) => state.ungroupedReadOnly);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const source = useWorkbench((state) => state.source);
  const storeProjectId = useWorkbench((state) => state.projectId);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);

  const nodeId = node?.id ?? null;
  const nodeData = node?.data ?? null;
  const optionReadOnly = options?.readOnly;
  const hasExplicitProjectId = options !== undefined && 'projectId' in options;
  const optionProjectId = options?.projectId;
  const hasExplicitWorkspaceId = options !== undefined && 'workspaceId' in options;
  const optionWorkspaceId = options?.workspaceId;
  const hasLinkedChartViewer = options?.hasLinkedChartViewer;
  const hasSourceTarget = options?.sourceTarget !== undefined;
  const stIsFolder = options?.sourceTarget?.isFolder;
  const stHasActiveEntry = options?.sourceTarget?.hasActiveEntry;
  const stSourceOrigin = options?.sourceTarget?.sourceOrigin;
  const stHasWorkspacePath = options?.sourceTarget?.hasWorkspacePath;
  const stHandleId = options?.sourceTarget?.handleId;
  const stDegradationCode = options?.sourceTarget?.degradationCode;

  return useMemo(() => {
    if (nodeId === null || nodeData === null) return null;
    const sourceTarget: NodeActionSourceTarget | undefined = hasSourceTarget
      ? {
          isFolder: stIsFolder,
          hasActiveEntry: stHasActiveEntry,
          sourceOrigin: stSourceOrigin,
          hasWorkspacePath: stHasWorkspacePath,
          handleId: stHandleId,
          degradationCode: stDegradationCode,
        }
      : undefined;
    return resolveNodeCapabilitiesFromState(
      { id: nodeId, data: nodeData },
      {
        readOnly: storeReadOnly,
        ungroupedReadOnly,
        recordPresentation,
        switchingProject,
        projectRecovery,
        source,
        projectId: storeProjectId,
        phytoryWorkspaceId,
      },
      {
        readOnly: optionReadOnly,
        ...(hasExplicitProjectId ? { projectId: optionProjectId } : {}),
        ...(hasExplicitWorkspaceId ? { workspaceId: optionWorkspaceId } : {}),
        hasLinkedChartViewer,
        sourceTarget,
      },
    );
  }, [
    nodeId,
    nodeData,
    storeReadOnly,
    ungroupedReadOnly,
    recordPresentation,
    switchingProject,
    projectRecovery,
    source,
    storeProjectId,
    phytoryWorkspaceId,
    optionReadOnly,
    hasExplicitProjectId,
    optionProjectId,
    hasExplicitWorkspaceId,
    optionWorkspaceId,
    hasLinkedChartViewer,
    hasSourceTarget,
    stIsFolder,
    stHasActiveEntry,
    stSourceOrigin,
    stHasWorkspacePath,
    stHandleId,
    stDegradationCode,
  ]);
}
