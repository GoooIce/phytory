import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import {
  resolveSemanticEdgeRole,
  resolveSemanticNodeRole,
  type SemanticLineagePath,
  type SemanticLineageRole,
} from '../lib/lineage-path.ts';
import type { WorkbenchEdge, WorkbenchNode } from '../lib/model.ts';
import {
  computeNodePremiseDrift,
  type NodePremiseDriftReport,
} from '../lib/premise-drift.ts';
import { useWorkbench } from '../store.ts';

const SemanticLineageContext = createContext<SemanticLineagePath | null>(null);
const PremiseDriftContext = createContext<ReadonlyMap<string, NodePremiseDriftReport> | null>(null);

interface FallbackGraphSnapshot {
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
}

const NOOP_SUBSCRIBE = () => () => {};
const getProvidedSentinel = (): FallbackGraphSnapshot | null => null;

let fallbackGraphSnapshot: FallbackGraphSnapshot | null = null;

function subscribeFallbackGraph(onStoreChange: () => void): () => void {
  return useWorkbench.subscribe((state) => {
    if (
      !fallbackGraphSnapshot
      || fallbackGraphSnapshot.nodes !== state.nodes
      || fallbackGraphSnapshot.edges !== state.edges
    ) {
      fallbackGraphSnapshot = { nodes: state.nodes, edges: state.edges };
      onStoreChange();
    }
  });
}

function getFallbackGraphSnapshot(): FallbackGraphSnapshot {
  const { nodes, edges } = useWorkbench.getState();
  if (
    !fallbackGraphSnapshot
    || fallbackGraphSnapshot.nodes !== nodes
    || fallbackGraphSnapshot.edges !== edges
  ) {
    fallbackGraphSnapshot = { nodes, edges };
  }
  return fallbackGraphSnapshot;
}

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
  const fallbackGraph = useSyncExternalStore(
    map !== null ? NOOP_SUBSCRIBE : subscribeFallbackGraph,
    map !== null ? getProvidedSentinel : getFallbackGraphSnapshot,
    map !== null ? getProvidedSentinel : getFallbackGraphSnapshot,
  );
  return useMemo(() => {
    if (map !== null) {
      return map.get(nodeId) ?? { nodeId, drifted: false, sources: [] };
    }
    if (!fallbackGraph) {
      return { nodeId, drifted: false, sources: [] };
    }
    return computeNodePremiseDrift(nodeId, fallbackGraph.nodes, fallbackGraph.edges);
  }, [map, nodeId, fallbackGraph]);
}
