import { getBezierPath, useConnection, useStore, type ConnectionLineComponentProps } from '@xyflow/react';
import { computeEdgeStrokeWidth } from '../lib/edge-path.ts';
import { connectionProblem } from '../lib/graph.ts';
import { clampZoom } from '../lib/zoom.ts';
import { useWorkbench } from '../store.ts';
import { createContext, useContext } from 'react';

export const ReconnectingEdge = createContext<string | null>(null);

export function ConnectionPreview({ fromX, fromY, fromPosition, toX, toY, toPosition, connectionStatus }: ConnectionLineComponentProps) {
  const zoom = useStore(state => clampZoom(state.transform[2]));
  const [path] = getBezierPath({ sourceX: fromX, sourceY: fromY, sourcePosition: fromPosition,
    targetX: toX, targetY: toY, targetPosition: toPosition });
  const strokeWidth = computeEdgeStrokeWidth(zoom);
  return <path d={path} fill="none" stroke={connectionStatus === 'invalid' ? 'var(--color-status-danger)' : 'var(--color-botanical)'}
    strokeWidth={strokeWidth} strokeDasharray={`${6 / zoom} ${4 / zoom}`} data-connection-preview={connectionStatus ?? 'pending'} />;
}

export function ConnectionFeedback() {
  const connection = useConnection();
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const reconnectingId = useContext(ReconnectingEdge);
  const clickFrom = useStore(state => state.connectionClickStartHandle);
  if (!connection.inProgress) return clickFrom ? <div className="wb-connection-feedback" role="status" data-connection-feedback="">
    {clickFrom.type === 'source' ? '已选来源：点击目标上方连接点，或用 Tab 和 Enter 连接' : '已选目标：点击来源下方连接点，或用 Tab 和 Enter 连接'} · Esc 取消
  </div> : null;
  const from = connection.fromHandle;
  const to = connection.toHandle;
  const problem = to && from.type !== to.type
    ? connectionProblem({ source: from.type === 'source' ? from.nodeId : to.nodeId,
      target: from.type === 'target' ? from.nodeId : to.nodeId }, nodes, edges.filter(edge => edge.id !== reconnectingId))
    : null;
  const message = problem ?? (connection.isValid ? '松开连接上下文' : from.type === 'source'
    ? reconnectingId ? '拖到目标节点上方的连接点' : '拖到目标连接点，或在空白处松开新建后续问题' : '拖到来源节点下方的连接点');
  return <div className="wb-connection-feedback" role="status" data-connection-feedback="" data-invalid={Boolean(problem)}>
    {message} · Esc 取消
  </div>;
}
