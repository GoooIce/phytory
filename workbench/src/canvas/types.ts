import type { Edge, Node } from '@xyflow/react';
import type { WorkbenchEdgeData, WorkbenchNodeData } from '../lib/model.ts';

export type WorkbenchFlowNode = Node<WorkbenchNodeData, 'workbench'>;
export type WorkbenchFlowEdge = Edge<WorkbenchEdgeData, 'workbenchEdge'>;

/** Props a card actually reads. React Flow supplies the rest. */
export interface WorkbenchCardProps {
  id: string;
  data: WorkbenchNodeData;
  selected: boolean;
}
