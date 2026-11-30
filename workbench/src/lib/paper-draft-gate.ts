import {
  evaluatePaperDraftAcademicGate,
  type PaperDraftGateVerdict,
  type PaperDraftUpstreamSource,
} from '../../../packages/workbench-protocols/src/phytory-paper-draft-gate-contract.mjs';
import type { WorkbenchEdge, WorkbenchNode, WorkbenchNodeData } from './model.ts';

const PAPER_DRAFT_CMD_RE = /^\s*\/paper-draft\b/i;
const PAPER_AUDIT_PATH_RE = /research\/paper-audits\/[a-z0-9][a-z0-9._-]*\.md/i;

export function isPaperDraftCanvasNode(node: WorkbenchNode | { data: WorkbenchNodeData }): boolean {
  const data = node.data;
  if (data.draftSkill === 'paper-draft') return true;
  if (typeof data.question === 'string' && PAPER_DRAFT_CMD_RE.test(data.question)) return true;
  if (typeof data.topic === 'string' && PAPER_DRAFT_CMD_RE.test(data.topic)) return true;
  return false;
}

export function evaluateCanvasPaperDraftIsolation(input: {
  paperDraftNodeId: string;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  claimSensitive?: boolean;
}): PaperDraftGateVerdict {
  const { paperDraftNodeId, nodes, edges, claimSensitive = true } = input;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incoming = edges.filter(
    (e) => e.target === paperDraftNodeId && !e.data.isWatch && !e.data.isEvidenceLineage,
  );

  const upstreamSources: PaperDraftUpstreamSource[] = [];
  for (const edge of incoming) {
    const src = byId.get(edge.source);
    if (!src) continue;
    if (src.data.record) {
      const rec = src.data.record as unknown as { id?: string; fixture?: boolean; validation?: { status?: string } };
      upstreamSources.push({
        sourceId: src.id,
        kind: 'evidence-record',
        recordId: rec.id ?? src.id,
        fixture: rec.fixture === true,
        citable: rec.fixture !== true && rec.validation?.status !== 'failed',
        edgeRole: edge.data.edgeRole,
      });
      continue;
    }
    const auditFromPath = typeof src.data.workspacePath === 'string' && PAPER_AUDIT_PATH_RE.test(src.data.workspacePath)
      ? src.data.workspacePath
      : null;
    const auditFromArtifacts = Array.isArray(src.data.academicArtifacts)
      ? src.data.academicArtifacts.find((a) => typeof a?.workspace_path === 'string' && PAPER_AUDIT_PATH_RE.test(a.workspace_path))?.workspace_path ?? null
      : null;
    const auditFromText = [src.data.question, src.data.response].join('\n').match(PAPER_AUDIT_PATH_RE)?.[0] ?? null;
    const auditPath = auditFromPath ?? auditFromArtifacts ?? auditFromText;
    if (auditPath) {
      upstreamSources.push({
        sourceId: src.id,
        kind: 'paper-audit',
        path: auditPath,
        edgeRole: edge.data.edgeRole,
      });
      continue;
    }
    upstreamSources.push({
      sourceId: src.id,
      kind: src.data.kind,
      edgeRole: edge.data.edgeRole,
    });
  }

  return evaluatePaperDraftAcademicGate({
    claimSensitive,
    upstreamSources,
  });
}

export interface PaperDraftGateRequest {
  workspaceId: string;
  claimSensitive?: boolean;
  upstreamSources?: PaperDraftUpstreamSource[];
  draftMarkdown?: string;
  humanizedMarkdown?: string;
}

export interface PaperDraftGateResult {
  workspaceId: string;
  gate: PaperDraftGateVerdict;
  deliverables: { ok: boolean; missingGates: string[]; enforcedGates: string[] } | null;
}

export async function checkPaperDraftGateApi(input: PaperDraftGateRequest): Promise<PaperDraftGateResult> {
  const response = await fetch('/thoughtdag/api/phytory/paper-draft-gate', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.error ?? '学术门禁复核失败');
  return payload as PaperDraftGateResult;
}
