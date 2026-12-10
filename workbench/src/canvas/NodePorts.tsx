import { Handle, Position, useConnection, useNodeId, useStore } from '@xyflow/react';
import { connectionProblem } from '../lib/graph.ts';
import { useWorkbench } from '../store.ts';
import { useContext, type KeyboardEvent } from 'react';
import { ReconnectingEdge } from './ConnectionFeedback.tsx';

/** Shared context ports; invisible side anchors remain reserved for references. */
export function NodePorts({ input = true }: { input?: boolean }) {
  const id = useNodeId();
  const dragFrom = useConnection(connection => connection.fromHandle);
  const clickFrom = useStore(state => state.connectionClickStartHandle);
  const from = dragFrom ?? clickFrom;
  const editable = useWorkbench(state => !state.readOnly && !state.presentation && !state.switchingProject);
  const locale = useWorkbench(state => state.locale);
  const en = locale === 'en';
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const reconnectingId = useContext(ReconnectingEdge);
  const stateFor = (type: 'source' | 'target') => {
    if (!from || from.type === type) return undefined;
    return connectionProblem({ source: type === 'source' ? id : from.nodeId, target: type === 'target' ? id : from.nodeId }, nodes, edges.filter(edge => edge.id !== reconnectingId))
      ? 'blocked' : 'eligible';
  };
  const keyboardConnect = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (editable) event.currentTarget.click();
  };
  const interaction = { role: 'button', tabIndex: editable ? 0 : -1, 'aria-disabled': !editable,
    isConnectable: editable, isConnectableStart: editable, isConnectableEnd: editable, onKeyDown: keyboardConnect };
  return <span className="wb-node-ports" onClick={event => event.stopPropagation()}>
    {input ? <>
      <Handle type="target" position={Position.Left} id="in" className="wb-handle wb-port wb-handle--in"
        {...interaction}
        data-port-state={stateFor('target')}
        title={en ? 'Connect context: drag here, or press Enter to pick; Esc to cancel' : '接入上下文：拖到这里，或按 Enter 选择；Esc 取消'}
        aria-label={en ? 'Connect context' : '接入上下文'}>
        <span className="wb-port-hit wb-port-hit--in" aria-hidden="true" />
        <span className="wb-port-dot wb-port-dot--in" data-port-dot="in" aria-hidden="true" />
      </Handle>
      <Handle type="target" position={Position.Left} id="used-in" isConnectable={false}
        data-context-port="used" className="wb-handle wb-handle--anchor wb-port--used"
        title={en ? 'References used in this turn' : '本轮已用的引用'} aria-hidden="true" />
      <Handle type="target" position={Position.Left} id="material-in" isConnectable={editable}
        data-context-port="next" className="wb-handle wb-handle--anchor wb-port--next"
        title={en ? 'Context for next follow-up' : '接入下一问的上下文'} aria-hidden="true" />
      <Handle type="target" position={Position.Left} id="left" isConnectable={false}
        className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
    </> : null}
    <Handle type="source" position={Position.Right} id="out" className="wb-handle wb-port wb-handle--out wb-port--wire-out"
      {...interaction}
      data-port-state={stateFor('source')}
      title={en ? 'Drag to blank canvas to branch, or wire to a draft card to cite; Enter to select, Esc to cancel' : '拖到空白处分叉追问，或连向另一张草稿卡引用；Enter 选择来源，Esc 取消'}
      aria-label={en ? 'Pass context' : '传递上下文'}>
      <span className="wb-port-hit wb-port-hit--out" aria-hidden="true" />
      <span className="wb-port-dot wb-port-dot--out" data-port-dot="out" aria-hidden="true">+</span>
    </Handle>
    <Handle type="source" position={Position.Right} id="branch" isConnectable={false}
      className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
  </span>;
}
