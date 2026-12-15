/**
 * Thin default-store adapter for Work-Item Thought Draft & Provenance Edge spawning.
 * Canonical implementation lives in `./phytory-writeback.ts` (zero singleton coupling).
 */
import type { GraphWriteExpectation } from './canvas-graph-transaction.ts';
import {
  ensureGuardedProvenanceEdgeOnStore,
  spawnPrefilledWorkItemThoughtDraftOnStore,
  type SpawnPrefilledThoughtDraftOptions,
} from './phytory-writeback.ts';
import { useWorkbench } from '../store.ts';

export type { SpawnPrefilledThoughtDraftOptions };

export function spawnPrefilledWorkItemThoughtDraft(
  options: SpawnPrefilledThoughtDraftOptions,
): string | null {
  return spawnPrefilledWorkItemThoughtDraftOnStore(useWorkbench.getState(), options);
}

export function ensureGuardedProvenanceEdge(
  sourceNodeId: string,
  targetNodeId: string,
  options?: {
    edgeId?: string;
    expect?: GraphWriteExpectation;
  },
): boolean {
  return ensureGuardedProvenanceEdgeOnStore(useWorkbench.getState(), sourceNodeId, targetNodeId, options);
}
