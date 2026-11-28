// Ported from vendor/thoughtdag/src/lib/evidence/persisted.ts at ThoughtDAG 0.5.22
// (MIT). Keep this the single evidence projection: the canvas, index,
// inspector and compare views all read it.

import type { EvidenceRecord } from './types.ts';
import { evidenceIndex, type EvidenceIndexRow } from './index.ts';

/** Metadata shape of `thoughtdag:projects` in IndexedDB. */
export interface PersistedProjectMeta {
  id: string;
  name?: string | null;
  archived?: boolean;
  updatedAt?: number;
}

interface PersistedNode {
  id?: unknown;
  data?: {
    evidence?: EvidenceRecord;
    askedAt?: string | null;
    createdAt?: string | null;
  } | null;
}

function asNodes(value: unknown): PersistedNode[] {
  if (!Array.isArray(value)) return [];
  return value.filter((node): node is PersistedNode => !!node && typeof node === 'object');
}

/** Read the node array out of the zustand persist envelope
 *  (`{state: {nodes}, version}`) or a legacy JSON string of it. This is the
 *  only decoder the native surfaces get; it never projects evidence itself. */
export function parsePersistedGraph(value: unknown): PersistedNode[] {
  let candidate = value;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return [];
    }
  }
  if (!candidate || typeof candidate !== 'object') return [];
  const state = (candidate as { state?: unknown }).state ?? candidate;
  if (!state || typeof state !== 'object') return [];
  return asNodes((state as { nodes?: unknown }).nodes);
}

/** One row per node's primary evidence record, across the persisted
 *  canvases. Archived canvases are skipped unless explicitly requested. */
export function evidenceRowsFromPersisted(
  projects: Array<{ meta: PersistedProjectMeta; graph: unknown }>,
  options: { includeArchived?: boolean } = {},
): EvidenceIndexRow[] {
  const entries = [];
  for (const project of projects) {
    if (!project.meta?.id) continue;
    if (project.meta.archived && options.includeArchived !== true) continue;
    for (const node of parsePersistedGraph(project.graph)) {
      const record = node.data?.evidence;
      if (!record) continue;
      entries.push({
        record,
        meta: {
          projectId: project.meta.id,
          projectName: project.meta.name ?? null,
          nodeId: typeof node.id === 'string' && node.id ? node.id : record.id,
          at: node.data?.askedAt ?? node.data?.createdAt ?? null,
        },
      });
    }
  }
  return evidenceIndex(entries);
}
