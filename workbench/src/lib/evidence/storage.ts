import { readCanvasStorage as get } from '../shared-canvas-client.ts';
import {
  PROJECTS_KEY,
  PROJECT_KEY_PREFIX,
  decodeGraph,
  projectListFromMeta,
  type WorkbenchEdge,
  type WorkbenchNode,
} from '../model.ts';
import { supersedingNodeIds } from '../graph.ts';
import { evidenceIndex, type EvidenceIndexMeta, type EvidenceIndexRow } from './index.ts';
import type { EvidenceRecord } from './types.ts';
import { useWorkbench } from '../../store.ts';

// The index is a read-only projection over the same persisted canvases the
// canvas writes. The current graph comes from the module store (so unsaved
// edits and the corpus are visible); other projects are read once per scan.
const READ_TIMEOUT_MS = 1_500;
const MAX_ROWS = 2_000;

export interface EvidenceScanEntry {
  row: EvidenceIndexRow;
  record: EvidenceRecord;
  meta: EvidenceIndexMeta;
}

export interface EvidenceScan {
  entries: EvidenceScanEntry[];
  error: string | null;
  projects: number;
  truncated: boolean;
}

function readWithTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), READ_TIMEOUT_MS);
    promise.then(finish).catch(() => finish(fallback));
  });
}

function currentEntries(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): Array<{ record: EvidenceRecord; meta: EvidenceIndexMeta }> {
  const state = useWorkbench.getState();
  const projectId = state.source === 'project' ? state.projectId : null;
  const projectName = state.source === 'project'
    ? state.projectName
    : state.source === 'corpus'
      ? '示例图集'
      : null;
  const superseded = supersedingNodeIds(nodes, edges);
  const recordByNode = new Map(
    nodes.map((node) => [node.id, node.data.record as EvidenceRecord | undefined]),
  );
  return nodes
    .filter((node) => node.data.record)
    .map((node) => {
      const replayNodeId = superseded.get(node.id);
      const replayRecord = replayNodeId === undefined ? undefined : recordByNode.get(replayNodeId);
      const replayLanded = replayRecord !== undefined && replayRecord !== null
        && (replayRecord.validation?.state === 'validated' || replayRecord.validation?.state === 'repaired');
      return {
        record: node.data.record as EvidenceRecord,
        meta: {
          projectId,
          projectName,
          nodeId: node.id,
          at: node.data.createdAt ?? node.data.modifiedAt ?? null,
          ...(typeof node.data.replayOf === 'string' ? { replayOf: node.data.replayOf } : {}),
          ...(replayNodeId === undefined || !replayLanded
            ? {}
            : {
              superseded: true,
              supersededByNodeId: replayNodeId,
              supersededBy: replayRecord,
            }),
        },
      };
    });
}

const rowKey = (projectId: string | null, nodeId: string, recordId: string) => `${projectId ?? 'current'}\u0000${nodeId}\u0000${recordId}`;

/**
 * Scan the current canvas plus every non-archived persisted canvas. A project
 * read failure is surfaced but does not discard the rows already collected.
 * Only nodes carrying a full primary record enter the index; failed-only
 * turns remain visible in the canvas inspector, not as index rows.
 */
export async function loadEvidenceScan(): Promise<EvidenceScan> {
  const state = useWorkbench.getState();
  const collected = [...currentEntries(state.nodes, state.edges)];
  let error: string | null = null;
  let projects = 1;

  try {
    const meta = await readWithTimeout(get(PROJECTS_KEY), undefined);
    const projectList = projectListFromMeta(meta).filter((project) => !project.archived);
    const currentId = state.source === 'project' ? state.projectId : null;
    for (const project of projectList) {
      if (project.id === currentId) continue;
      const raw = await readWithTimeout(get(PROJECT_KEY_PREFIX + project.id), undefined);
      if (raw === undefined) continue;
      const decoded = decodeGraph(raw);
      if (decoded === null) {
        error = error ?? `画布「${project.name ?? project.id}」无法解码`;
        continue;
      }
      // Other native canvases are not in scope; only the current canvas and
      // canvases with an import ledger enter the index.
      if (!decoded.nodes.some((node) => node.data.importSource === true)) continue;
      projects += 1;
      const superseded = supersedingNodeIds(decoded.nodes, decoded.edges);
      const recordByNode = new Map(
        decoded.nodes.map((node) => [node.id, node.data.record]),
      );
      for (const node of decoded.nodes) {
        if (!node.data.record) continue;
        const replayNodeId = superseded.get(node.id);
        const replayRecord = replayNodeId === undefined ? undefined : recordByNode.get(replayNodeId);
        const replayLanded = replayRecord !== undefined && replayRecord !== null
          && (replayRecord.validation?.state === 'validated' || replayRecord.validation?.state === 'repaired');
        collected.push({
          record: node.data.record,
          meta: {
            projectId: project.id,
            projectName: project.name ?? null,
            nodeId: node.id,
            at: node.data.createdAt ?? node.data.modifiedAt ?? null,
            ...(typeof node.data.replayOf === 'string' ? { replayOf: node.data.replayOf } : {}),
            ...(replayNodeId === undefined || !replayLanded
              ? {}
              : {
                superseded: true,
                supersededByNodeId: replayNodeId,
                supersededBy: replayRecord,
              }),
          },
        });
      }
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  const seen = new Set<string>();
  const unique = collected.filter((entry) => {
    const key = rowKey(entry.meta.projectId ?? null, entry.meta.nodeId, entry.record.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const truncated = unique.length > MAX_ROWS;
  const limited = truncated ? unique.slice(0, MAX_ROWS) : unique;
  const rows = evidenceIndex(limited);
  const byKey = new Map<string, EvidenceIndexMeta & { record: EvidenceRecord }>();
  for (const entry of limited) {
    byKey.set(rowKey(entry.meta.projectId ?? null, entry.meta.nodeId, entry.record.id), {
      ...entry.meta,
      record: entry.record,
    });
  }
  const entries = rows
    .map((row) => {
      const found = byKey.get(rowKey(row.projectId, row.nodeId, row.recordId));
      if (found === undefined) return null;
      const { record, ...meta } = found;
      return { row, record, meta };
    })
    .filter((entry): entry is EvidenceScanEntry => entry !== null);
  return { entries, error, projects, truncated };
}

export function rowIsCurrent(row: EvidenceIndexRow): boolean {
  const state = useWorkbench.getState();
  const currentId = state.source === 'project' ? state.projectId : null;
  return row.projectId === currentId;
}
