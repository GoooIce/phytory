// Client half of CanvasReviewSnapshot. It sends only an allowlisted draft:
// project, graph nodes/edges, evidence, and the exclusion/redaction report.
// The host owns id/time/actor/dataset/versions/scope/hash.

import { edgeKind, nodeLabel, type WorkbenchEdge, type WorkbenchNode } from '../model.ts';
import { methodsCitation, normalizeEvidenceRecord } from './record.ts';

export const DRAFT_SCHEMA = 'genieyumi.canvas-review-draft/1';

export const EXCLUSIONS = [
  'attachments',
  'materials',
  'trace',
  'runtime metadata',
  'other projects',
  'positions',
];

export const REDACTIONS = [
  'project.agentCwd',
  'project.agentGuard',
  'project.sourceSession',
  'project.provenanceSessions',
  'graph.nodes[].position',
  'graph.nodes[].width',
  'graph.nodes[].height',
  'graph.nodes[].attachments',
  'graph.nodes[].materials',
];

export interface CanvasReviewProject {
  id: string;
  name: string | null;
  kind: string;
}

export interface CanvasReviewDraft {
  schema: typeof DRAFT_SCHEMA;
  project: CanvasReviewProject;
  graph: {
    nodes: Array<Record<string, any>>;
    edges: Array<Record<string, any>>;
  };
  evidence: Array<Record<string, any>>;
  exclusions: string[];
  redactions: string[];
}

function evidenceNode(node: WorkbenchNode): boolean {
  return node.data.record !== null && node.data.record !== undefined;
}

function projectRecord(recordInput: unknown, nodeId: string): Record<string, any> {
  const record = normalizeEvidenceRecord(recordInput as any);
  const provenance = { ...(record.provenance ?? {}) };
  // These are the only runtime fields the body may not carry; provenance
  // session/turn/item ids are audit context and stay.
  for (const key of ['workspace', 'cwd', 'storePath', 'filePath', 'attachments']) {
    delete (provenance as Record<string, any>)[key];
  }
  return {
    id: record.id,
    kind: record.kind,
    schemaVersion: record.schemaVersion,
    datasetVersion: record.datasetVersion,
    condition: record.condition,
    subject: record.subject,
    payload: record.payload,
    stats: record.stats,
    labels: record.labels,
    queryDirection: record.queryDirection,
    searched: record.searched,
    hypothesis: record.hypothesis,
    fixture: record.fixture === true || record.provenance?.fixture === true,
    caveats: record.caveats,
    citation: methodsCitation(record, 'provenance'),
    provenance,
    validation: record.validation,
    summary: record.summary,
    narration: record.narration,
    findingKey: record.findingKey,
    turn: record.turn,
    branch: record.branch,
    attemptCount: record.attemptCount,
    capturedAt: record.capturedAt,
    __nodeId: nodeId,
  };
}

/**
 * Project the current canvas into the draft. Node identity is preserved only
 * for the graph and evidence join; `__nodeId` is removed before sending so the
 * body's evidence records stay one-per-record.
 */
export function buildCanvasDraft({
  project,
  nodes,
  edges,
}: {
  project: CanvasReviewProject;
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
}): CanvasReviewDraft {
  const graphNodes = nodes.map((node) => ({
    id: node.id,
    type: node.data.kind,
    title: nodeLabel(node.data),
    question: node.data.question ?? '',
    answer: node.data.response ?? '',
    evidenceSummary: node.data.evidenceSummary ?? '',
    ...(node.data.record?.id ? { evidenceId: node.data.record.id } : {}),
    ...(node.data.createdAt ? { createdAt: node.data.createdAt } : {}),
  }));
  const evidence = nodes
    .filter(evidenceNode)
    .map((node) => projectRecord(node.data.record, node.id));
  return {
    schema: DRAFT_SCHEMA,
    project: {
      id: project.id,
      name: project.name,
      kind: project.kind,
    },
    graph: {
      nodes: graphNodes,
      edges: edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        kind: edgeKind(edge),
      })),
    },
    evidence,
    exclusions: [...EXCLUSIONS],
    redactions: [...REDACTIONS],
  };
}

/** The request body drops the join helper; the host validates the allowlist. */
export function serializeDraft(draft: CanvasReviewDraft): { draft: Omit<CanvasReviewDraft, 'evidence'> & { evidence: Array<Record<string, any>> } } {
  return {
    draft: {
      ...draft,
      evidence: draft.evidence.map((record) => {
        const { __nodeId, ...rest } = record;
        void __nodeId;
        return rest;
      }),
    },
  };
}

export interface FreezePreview {
  project: string;
  nodeCount: number;
  edgeCount: number;
  evidenceCount: number;
  citableCount: number;
  repairedCount: number;
  failedCount: number;
  fixtureCount: number;
  staleCount: number;
  exclusions: string[];
  redactions: string[];
  excludedCategories: string[];
}

export function previewDraft(draft: CanvasReviewDraft, currentVersion: string | null): FreezePreview {
  const citable = draft.evidence.filter((record) => record.fixture !== true
    && record.provenance?.fixture !== true
    && record.validation?.state !== 'failed'
    && (record.validation?.state === 'validated' || record.validation?.state === 'repaired')).length;
  return {
    project: draft.project.name ?? draft.project.id,
    nodeCount: draft.graph.nodes.length,
    edgeCount: draft.graph.edges.length,
    evidenceCount: draft.evidence.length,
    citableCount: citable,
    repairedCount: draft.evidence.filter((record) => record.validation?.state === 'repaired').length,
    failedCount: draft.evidence.filter((record) => record.validation?.state === 'failed').length,
    fixtureCount: draft.evidence.filter((record) => record.fixture === true || record.provenance?.fixture === true).length,
    staleCount: draft.evidence.filter((record) => {
      const pin = record.datasetVersion ?? record.provenance?.datasetVersion ?? null;
      return record.provenance?.staleness === 'stale' || (currentVersion !== null && pin !== null && pin !== currentVersion);
    }).length,
    exclusions: draft.exclusions,
    redactions: draft.redactions,
    excludedCategories: [
      '附件/材料文件不复制',
      'trace 与运行时元数据不复制',
      '画布坐标/尺寸不进入 body',
      '不扫描其他项目',
    ],
  };
}
