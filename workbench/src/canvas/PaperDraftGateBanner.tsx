import { useMemo } from 'react';
import type { WorkbenchEdge, WorkbenchNode, WorkbenchNodeData } from '../lib/model.ts';
import { evaluateCanvasPaperDraftIsolation, isPaperDraftCanvasNode } from '../lib/paper-draft-gate.ts';

const GATE_LABELS: Record<string, string> = {
  authoritative_evidence: '权威证据源（冻结 EvidenceRecord / paper-audits）',
  non_claims_table: '非主张边界表（Non-Claims Table）',
  internal_draft_redline_header: '内部草稿红线声明头',
  six_layer_academic_humanizer: 'MIT 六层去 AI 腔（.humanized.md）',
};

/** Advisory gate; the send path does not enforce this verdict yet. */
export function PaperDraftGateBanner({ nodeId, data, nodes, edges }: {
  nodeId: string;
  data: WorkbenchNodeData;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
}) {
  const isPaperDraft = isPaperDraftCanvasNode({ data });
  const verdict = useMemo(
    () => (isPaperDraft
      ? evaluateCanvasPaperDraftIsolation({ paperDraftNodeId: nodeId, nodes, edges, claimSensitive: true })
      : null),
    [isPaperDraft, nodeId, nodes, edges],
  );

  if (!verdict || verdict.allowed) return null;

  return (
    <section
      className="wb-paper-gate-banner nodrag nopan is-blocked"
      data-paper-draft-gate="blocked"
      data-paper-draft-gate-code={verdict.code}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wb-paper-gate-header">
        <span className="wb-paper-gate-title">
          /paper-draft 学术门禁：缺少权威证据源
        </span>
      </div>
      <p className="wb-paper-gate-reason" data-paper-draft-gate-reason="">
        {verdict.reason}
      </p>
      <ul className="wb-paper-gate-checklist" data-paper-draft-enforced-gates="">
        {verdict.enforcedGates.map((gateKey) => (
          <li key={gateKey} data-paper-draft-gate-item={gateKey}>
            {GATE_LABELS[gateKey] ?? gateKey}
          </li>
        ))}
      </ul>
    </section>
  );
}
