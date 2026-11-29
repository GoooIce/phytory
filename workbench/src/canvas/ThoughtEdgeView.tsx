import { useMemo } from 'react';
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import { routeEdge, type EdgePosition } from '../lib/edge-path.ts';
import { edgeKind, type WorkbenchEdgeData } from '../lib/model.ts';
import { canReconnectEdge, mergeOrder } from '../lib/graph.ts';
import { useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';
import type { WorkbenchFlowEdge } from './types.ts';
import { removeBranchReference } from '../lib/canvas-branch-references.ts';
import { describeCanvasWire } from '../lib/canvas-wire-reading.ts';

const EDGE_COLOR: Record<'structural' | 'reference' | 'watch' | 'derivation', string> = {
  structural: '#7c6ee6',
  reference: '#6b5ce7',
  watch: '#dc2626',
  derivation: '#94a3b8',
};

export function ThoughtEdgeView({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  style: pathEmphasis,
  markerEnd,
  interactionWidth,
  data,
}: EdgeProps<WorkbenchFlowEdge>) {
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const deleteEdges = useWorkbench((state) => state.deleteEdges);
  const editable = useWorkbench(state => !state.readOnly && !state.presentation);
  const zoom = useWorkbench(state => state.viewport.zoom);
  const edgeData = (data ?? {}) as WorkbenchEdgeData;
  const wire = describeCanvasWire({ id, source, target, data: edgeData }, nodes);
  const derivation = wire.isDerivation;
  const pendingReference = wire.isPendingReference;
  const kind = derivation ? 'derivation' : pendingReference ? 'reference' : edgeKind({ id, source, target, data: edgeData });
  const sourceNode = nodes.find((node) => node.id === source);
  const targetNode = nodes.find((node) => node.id === target);
  const routed = useMemo(() => routeEdge({
    sourceX,
    sourceY,
    sourcePosition: (sourcePosition as EdgePosition | undefined) ?? 'right',
    targetX,
    targetY,
    targetPosition: (targetPosition as EdgePosition | undefined) ?? 'left',
    source: sourceNode,
    target: targetNode,
  }), [sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, sourceNode, targetNode]);
  const mergeIndex = mergeOrder(id, edges);
  const queuedEdge = Boolean(
    targetNode?.data.questionDraft?.branchSendIntent?.state === 'waiting'
    && !targetNode.data.canvasExecution
    && targetNode.data.questionDraft.sourceNodeIds.includes(source),
  );

  const style = selected
    ? { stroke: '#6b5ce7', strokeWidth: 2.8, opacity: 1, strokeDasharray: kind === 'derivation' ? '3 4' : kind === 'watch' ? '2 4' : queuedEdge ? '6 4' : undefined }
    : queuedEdge
      ? { stroke: '#d97706', strokeWidth: 2, opacity: 0.95, strokeDasharray: '6 4' }
      : kind === 'derivation'
        ? { stroke: EDGE_COLOR.derivation, strokeWidth: 1.6, opacity: 0.9, strokeDasharray: '3 4' }
        : kind === 'reference'
          ? { stroke: EDGE_COLOR.reference, strokeWidth: 1.9, opacity: 0.92 }
          : kind === 'watch'
            ? { stroke: EDGE_COLOR.watch, strokeWidth: 1.8, opacity: 0.9, strokeDasharray: '2 4' }
            : { stroke: EDGE_COLOR.structural, strokeWidth: 1.8, opacity: 0.88 };

  return (
    <g
      data-workbench-edge-id={id}
      data-edge-kind={kind}
      data-edge-queued={queuedEdge ? 'true' : undefined}
      data-edge-used={wire.isUsedReference ? 'true' : undefined}
      data-used-ref-kind={edgeData.usedRefKind ?? undefined}
    >
      <BaseEdge
        path={routed.path}
        style={pathEmphasis ? { ...style, ...pathEmphasis } : style}
        markerEnd={kind === 'derivation' ? undefined : markerEnd}
        interactionWidth={interactionWidth ?? 20 / zoom}
      />
      <path
        className={`wb-wire-motion-path${selected ? ' is-selected' : ''}`}
        d={routed.path}
        pathLength={100}
        aria-hidden="true"
      />
      {kind === 'derivation' ? (
        <EdgeLabelRenderer>
          <span
            className="wb-edge-scissors nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${routed.labelX}px, ${routed.labelY}px)` }}
            title="摘自原文档"
            aria-label="摘自原文档"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="6" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <line x1="20" y1="4" x2="8.12" y2="15.88" />
              <line x1="14.47" y1="14.48" x2="20" y2="20" />
              <line x1="8.12" y1="8.12" x2="12" y2="12" />
            </svg>
          </span>
        </EdgeLabelRenderer>
      ) : null}
      {mergeIndex >= 0 ? (
        <EdgeLabelRenderer>
          <div
            className="wb-edge-merge nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${targetX - 18}px, ${targetY - 18}px)` }}
            data-merge-order={mergeIndex}
            title={`合并顺序 ${mergeIndex}`}
          >
            {mergeIndex}
          </div>
        </EdgeLabelRenderer>
      ) : null}
      {selected ? (
        <EdgeLabelRenderer>
          <div
            className="wb-edge-chip nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${routed.labelX}px, ${routed.labelY}px)` }}
          >
            <span className="wb-edge-chip-label">{wire.kindLabel}</span>
            {editable && !pendingReference && !derivation && canReconnectEdge({ id, source, target, data: data ?? {} }) ?
              <span className="wb-edge-reconnect-hint">拖动两端圆点改接</span> : null}
            {editable && wire.disconnectable ? (
              <button
                type="button"
                className="wb-unlink-edge wb-icon-btn wb-icon-btn--danger"
                data-unlink-edge={id}
                aria-label={wire.disconnectLabel}
                title={wire.disconnectLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  if (pendingReference) {
                    try { removeBranchReference(target, source); }
                    catch (error) { useWorkbench.getState().notify('error', error instanceof Error ? error.message : String(error)); }
                  } else deleteEdges([id]);
                }}
              >
                <Icon name="close" size={12} />
              </button>
            ) : null}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </g>
  );
}
