import { createContext, useContext, useMemo, type ReactNode } from 'react';
import {
  resolveSemanticEdgeRole,
  resolveSemanticNodeRole,
  type SemanticLineagePath,
  type SemanticLineageRole,
} from '../lib/lineage-path.ts';
import {
  computeNodePremiseDrift,
  type NodePremiseDriftReport,
} from '../lib/premise-drift.ts';
import { useWorkbench } from '../store.ts';

const SemanticLineageContext = createContext<SemanticLineagePath | null>(null);
const PremiseDriftContext = createContext<ReadonlyMap<string, NodePremiseDriftReport> | null>(null);

export function CanvasSemanticContextsProvider({
  semanticLineage,
  premiseDriftMap,
  children,
}: {
  semanticLineage: SemanticLineagePath | null;
  premiseDriftMap: ReadonlyMap<string, NodePremiseDriftReport> | null;
  children: ReactNode;
}) {
  return (
    <SemanticLineageContext.Provider value={semanticLineage}>
      <PremiseDriftContext.Provider value={premiseDriftMap}>
        {children}
      </PremiseDriftContext.Provider>
    </SemanticLineageContext.Provider>
  );
}

export function useNodeLineageState(nodeId: string): {
  active: boolean;
  focal: boolean;
  role: SemanticLineageRole | null;
} {
  const lineage = useContext(SemanticLineageContext);
  return useMemo(() => {
    if (!lineage) return { active: false, focal: false, role: null };
    return {
      active: true,
      focal: lineage.focalNodeId === nodeId,
      role: resolveSemanticNodeRole(lineage, nodeId),
    };
  }, [lineage, nodeId]);
}

export function useEdgeLineageState(edgeId: string): {
  active: boolean;
  role: SemanticLineageRole | null;
} {
  const lineage = useContext(SemanticLineageContext);
  return useMemo(() => {
    if (!lineage) return { active: false, role: null };
    return {
      active: true,
      role: resolveSemanticEdgeRole(lineage, edgeId),
    };
  }, [lineage, edgeId]);
}

export function useNodePremiseDrift(nodeId: string): NodePremiseDriftReport {
  const map = useContext(PremiseDriftContext);
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  return useMemo(() => {
    if (map) {
      return map.get(nodeId) ?? { nodeId, drifted: false, sources: [] };
    }
    return computeNodePremiseDrift(nodeId, nodes, edges);
  }, [map, nodeId, nodes, edges]);
}
