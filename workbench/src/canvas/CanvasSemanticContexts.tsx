import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import {
  buildCanvasContextTopology,
  type CanvasContextTopology,
  type CarriedSessionAncestors,
} from '../lib/canvas-context-topology.ts';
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

const TopologyContext = createContext<CanvasContextTopology | null>(null);
const SemanticLineageContext = createContext<SemanticLineagePath | null>(null);
const PremiseDriftContext = createContext<ReadonlyMap<string, NodePremiseDriftReport> | null>(null);
const ActiveDrawerNodeContext = createContext<string | null>(null);

interface FallbackSemanticSnapshot {
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  topology: CanvasContextTopology;
}

const NOOP_SUBSCRIBE = () => () => {};
const getProvidedSentinel = (): FallbackSemanticSnapshot | null => null;
const EMPTY_CARRIED_ANCESTORS: CarriedSessionAncestors = Object.freeze({
  receipts: [],
  provenances: [],
});

let fallbackSemanticSnapshot: FallbackSemanticSnapshot | null = null;

function subscribeFallbackGraph(onStoreChange: () => void): () => void {
  return useWorkbench.subscribe((state) => {
    if (
      !fallbackSemanticSnapshot
      || fallbackSemanticSnapshot.nodes !== state.nodes
      || fallbackSemanticSnapshot.edges !== state.edges
    ) {
      fallbackSemanticSnapshot = {
        nodes: state.nodes,
        edges: state.edges,
        topology: buildCanvasContextTopology(state.nodes, state.edges),
      };
      onStoreChange();
    }
  });
}

function getFallbackSemanticSnapshot(): FallbackSemanticSnapshot {
  const { nodes, edges } = useWorkbench.getState();
  if (
    !fallbackSemanticSnapshot
    || fallbackSemanticSnapshot.nodes !== nodes
    || fallbackSemanticSnapshot.edges !== edges
  ) {
    fallbackSemanticSnapshot = {
      nodes,
      edges,
      topology: buildCanvasContextTopology(nodes, edges),
    };
  }
  return fallbackSemanticSnapshot;
}

export function CanvasSemanticContextsProvider({
  topology = null,
  semanticLineage,
  premiseDriftMap,
  activeDrawerNodeId = null,
  children,
}: {
  topology?: CanvasContextTopology | null;
  semanticLineage: SemanticLineagePath | null;
  premiseDriftMap: ReadonlyMap<string, NodePremiseDriftReport> | null;
  activeDrawerNodeId?: string | null;
  children: ReactNode;
}) {
  return (
    <TopologyContext.Provider value={topology}>
      <SemanticLineageContext.Provider value={semanticLineage}>
        <PremiseDriftContext.Provider value={premiseDriftMap}>
          <ActiveDrawerNodeContext.Provider value={activeDrawerNodeId}>
            {children}
          </ActiveDrawerNodeContext.Provider>
        </PremiseDriftContext.Provider>
      </SemanticLineageContext.Provider>
    </TopologyContext.Provider>
  );
}

export function useActiveDrawerNodeId(): string | null {
  return useContext(ActiveDrawerNodeContext);
}

export function useIsActiveDrawerNode(nodeId: string): boolean {
  return useContext(ActiveDrawerNodeContext) === nodeId;
}

export function useCanvasTopology(): CanvasContextTopology {
  const provided = useContext(TopologyContext);
  const fallback = useSyncExternalStore(
    provided !== null ? NOOP_SUBSCRIBE : subscribeFallbackGraph,
    provided !== null ? getProvidedSentinel : getFallbackSemanticSnapshot,
    provided !== null ? getProvidedSentinel : getFallbackSemanticSnapshot,
  );
  return provided ?? fallback!.topology;
}

export function useCarriedSessionAncestors(nodeId: string | null | undefined): CarriedSessionAncestors {
  const topology = useCanvasTopology();
  return useMemo(
    () => (nodeId ? topology.getCarriedSessionAncestors(nodeId) : EMPTY_CARRIED_ANCESTORS),
    [topology, nodeId],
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
  const fallback = useSyncExternalStore(
    map !== null ? NOOP_SUBSCRIBE : subscribeFallbackGraph,
    map !== null ? getProvidedSentinel : getFallbackSemanticSnapshot,
    map !== null ? getProvidedSentinel : getFallbackSemanticSnapshot,
  );
  return useMemo(() => {
    if (map !== null) {
      return map.get(nodeId) ?? { nodeId, drifted: false, sources: [] };
    }
    if (!fallback) {
      return { nodeId, drifted: false, sources: [] };
    }
    return computeNodePremiseDrift(nodeId, fallback.nodes, fallback.edges, fallback.topology);
  }, [map, nodeId, fallback]);
}
