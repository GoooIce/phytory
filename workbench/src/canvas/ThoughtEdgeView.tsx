import { useMemo } from 'react';
import { BaseEdge, EdgeLabelRenderer, useInternalNode, type EdgeProps } from '@xyflow/react';
import { routeEdge, type EdgePosition, type MeasuredRect } from '../lib/edge-path.ts';
import { edgeKind, isContentKind, type WorkbenchEdgeData } from '../lib/model.ts';
import { canReconnectEdge, mergeOrder } from '../lib/graph.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { clampZoom } from '../lib/zoom.ts';
import { useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';
import type { WorkbenchFlowEdge } from './types.ts';
import { removeBranchReference } from '../lib/canvas-draft-store.ts';
import { describeCanvasWire } from '../lib/canvas-wire-reading.ts';
import { useEdgeLineageState } from './CanvasSemanticContexts.tsx';

const EDGE_COLOR: Record<'structural' | 'reference' | 'watch' | 'derivation' | 'dependency' | 'provenance', string> = {
  structural: 'var(--color-ink-faint, #71717a)',
  reference: 'var(--color-botanical, #1f5e4b)',
  watch: 'var(--color-status-danger, #a62626)',
  derivation: 'var(--color-line-strong, #94a3b8)',
  dependency: 'var(--color-status-warn, #9a5b13)',
  provenance: 'var(--color-ink-muted, #64748b)',
};

function readMeasuredRect(internal: ReturnType<typeof useInternalNode>): MeasuredRect | undefined {
  if (!internal) return undefined;
  const width = internal.measured?.width;
  const height = internal.measured?.height;
  if (!width || !height || width <= 0 || height <= 0) return undefined;
  const left = internal.internals.positionAbsolute.x;
  const top = internal.internals.positionAbsolute.y;
  return { left, right: left + width, top, bottom: top + height, height };
}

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
  const editable = useWorkbench(state => !state.readOnly && !state.presentation && !state.switchingProject);
  const zoom = useWorkbench(state => state.viewport.zoom);
  const tier = useZoomTier();
  const sourceInternal = useInternalNode(source);
  const targetInternal = useInternalNode(target);
  const edgeData = (data ?? {}) as WorkbenchEdgeData;
  const lineageState = useEdgeLineageState(id);
  const wire = describeCanvasWire({ id, source, target, data: edgeData }, nodes, edges);
  const derivation = wire.isDerivation;
  const pendingReference = wire.isPendingReference;
  const passMode = wire.contextPassMode;
  const kind = derivation
    ? 'derivation'
    : pendingReference || passMode === 'output-citation'
      ? 'reference'
      : edgeKind({ id, source, target, data: edgeData });
  const sourceNode = nodes.find((node) => node.id === source);
  const targetNode = nodes.find((node) => node.id === target);
  const sourceRect = readMeasuredRect(sourceInternal);
  const targetRect = readMeasuredRect(targetInternal);
  const sourceRectLeft = sourceRect?.left;
  const sourceRectRight = sourceRect?.right;
  const sourceRectTop = sourceRect?.top;
  const sourceRectBottom = sourceRect?.bottom;
  const sourceRectHeight = sourceRect?.height;
  const targetRectLeft = targetRect?.left;
  const targetRectRight = targetRect?.right;
  const targetRectTop = targetRect?.top;
  const targetRectBottom = targetRect?.bottom;
  const targetRectHeight = targetRect?.height;
  const routed = useMemo(() => routeEdge({
    sourceX,
    sourceY,
    sourcePosition: (sourcePosition as EdgePosition | undefined) ?? 'right',
    targetX,
    targetY,
    targetPosition: (targetPosition as EdgePosition | undefined) ?? 'left',
    source: sourceNode,
    target: targetNode,
    sourceRect: sourceRectLeft !== undefined && sourceRectRight !== undefined && sourceRectTop !== undefined && sourceRectBottom !== undefined && sourceRectHeight !== undefined
      ? { left: sourceRectLeft, right: sourceRectRight, top: sourceRectTop, bottom: sourceRectBottom, height: sourceRectHeight }
      : undefined,
    targetRect: targetRectLeft !== undefined && targetRectRight !== undefined && targetRectTop !== undefined && targetRectBottom !== undefined && targetRectHeight !== undefined
      ? { left: targetRectLeft, right: targetRectRight, top: targetRectTop, bottom: targetRectBottom, height: targetRectHeight }
      : undefined,
  }), [
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    sourceNode,
    targetNode,
    sourceRectLeft,
    sourceRectRight,
    sourceRectTop,
    sourceRectBottom,
    sourceRectHeight,
    targetRectLeft,
    targetRectRight,
    targetRectTop,
    targetRectBottom,
    targetRectHeight,
  ]);
  const mergeIndex = mergeOrder(id, edges);
  const queuedEdge = Boolean(
    targetNode?.data.questionDraft?.branchSendIntent?.state === 'waiting'
    && !targetNode.data.canvasExecution
    && targetNode.data.questionDraft.sourceNodeIds.includes(source),
  );

  const dependencySatisfied = kind === 'dependency' && edgeData.dependencySatisfied === true;
  const isOutputCitation = passMode === 'output-citation';
  const showMidpointCitationBadge = Boolean(
    tier === 'work'
    && !selected
    && isOutputCitation
    && !queuedEdge
    && sourceNode
    && !isContentKind(sourceNode.data.kind)
    && !sourceNode.data.researchExcerpt,
  );
  const style = selected
    ? {
        stroke: kind === 'dependency'
          ? (dependencySatisfied ? 'var(--color-status-ok, #1f6e50)' : 'var(--color-status-warn, #9a5b13)')
          : 'var(--color-botanical, #1f5e4b)',
        opacity: 1,
        strokeDasharray: kind === 'derivation' || kind === 'provenance'
          ? '3 4'
          : kind === 'watch'
            ? '2 4'
            : (queuedEdge || dependencySatisfied || isOutputCitation)
              ? '6 4'
              : undefined,
      }
    : queuedEdge
      ? { stroke: 'var(--color-status-warn, #9a5b13)', opacity: 0.95, strokeDasharray: '6 4' }
      : kind === 'dependency'
        ? {
            stroke: dependencySatisfied ? 'var(--color-status-ok, #1f6e50)' : EDGE_COLOR.dependency,
            strokeWidth: dependencySatisfied ? 1.8 : 2.2,
            opacity: dependencySatisfied ? 0.78 : 0.96,
            strokeDasharray: dependencySatisfied ? '6 4' : undefined,
          }
        : kind === 'provenance'
          ? { stroke: EDGE_COLOR.provenance, opacity: 0.82, strokeDasharray: '4 4' }
          : kind === 'derivation'
            ? { stroke: EDGE_COLOR.derivation, opacity: 0.9, strokeDasharray: '3 4' }
            : isOutputCitation
              ? { stroke: EDGE_COLOR.reference, opacity: 0.92, strokeDasharray: '6 4' }
              : kind === 'reference'
                ? { stroke: EDGE_COLOR.reference, opacity: 0.92 }
                : kind === 'watch'
                  ? { stroke: EDGE_COLOR.watch, opacity: 0.9, strokeDasharray: '2 4' }
                  : { stroke: EDGE_COLOR.structural, opacity: 0.88 };

  const lineageRoleStyle = lineageState.role === 'session-carry'
    ? { stroke: 'var(--color-ink, #18181b)', strokeWidth: 2.4, opacity: 1 }
    : lineageState.role === 'cited-input'
      ? { stroke: 'var(--color-botanical, #1f5e4b)', strokeWidth: 2.2, opacity: 1, strokeDasharray: '6 4' }
      : lineageState.role === 'drift-impact'
        ? { stroke: 'var(--color-status-warn, #9a5b13)', strokeWidth: 2.2, opacity: 1, strokeDasharray: '5 3' }
        : undefined;

  const effectiveMarkerEnd = kind === 'derivation'
    ? undefined
    : selected
      ? 'url(#wb-arrow-selected)'
      : markerEnd;

  return (
    <g
      data-workbench-edge-id={id}
      data-edge-kind={kind}
      data-edge-editable={editable ? 'true' : undefined}
      data-context-pass-mode={passMode ?? undefined}
      data-lineage-role={lineageState.role ?? undefined}
      data-edge-queued={queuedEdge ? 'true' : undefined}
      data-edge-mirrored={routed.mirrored ? 'true' : 'false'}
      data-edge-corridor-y={routed.corridorY !== undefined ? String(Math.round(routed.corridorY)) : undefined}
      data-edge-used={wire.isUsedReference ? 'true' : undefined}
      data-used-ref-kind={edgeData.usedRefKind ?? undefined}
    >
      <BaseEdge
        path={routed.path}
        style={lineageRoleStyle ? { ...style, ...pathEmphasis, ...lineageRoleStyle } : (pathEmphasis ? { ...style, ...pathEmphasis } : style)}
        markerEnd={effectiveMarkerEnd}
        interactionWidth={interactionWidth ?? 20 / clampZoom(zoom)}
      />
      <path
        className={`wb-wire-motion-path${selected ? ' is-selected' : ''}`}
        d={routed.path}
        fill="none"
        pathLength={100}
        aria-hidden="true"
      />
      {showMidpointCitationBadge ? (
        <EdgeLabelRenderer>
          <span
            className="wb-edge-pass-badge wb-edge-pass-badge--citation nodrag nopan"
            data-edge-pass-badge={id}
            style={{ transform: `translate(-50%, -50%) translate(${routed.labelX}px, ${routed.labelY}px)` }}
            title="输出引用：仅携带目标节点自身输出与产物指针，不继承上游会话"
          >
            输出引用
          </span>
        </EdgeLabelRenderer>
      ) : null}
      {tier === 'work' && kind === 'derivation' ? (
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
      {tier === 'work' && mergeIndex >= 0 ? (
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
            className={`wb-edge-chip nodrag nopan${passMode === 'output-citation' ? ' wb-edge-chip--output-citation' : passMode === 'session-carry' ? ' wb-edge-chip--session-carry' : ''}`}
            data-workbench-edge-chip={id}
            style={{
              transform: `translate(-50%, -50%) translate(${routed.labelX}px, ${routed.labelY}px) scale(clamp(0.75, calc(1 / var(--wb-zoom, 1)), 3.6))`,
            }}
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
