import { useMemo } from 'react';
import type { WorkbenchEdge, WorkbenchNode, WorkbenchNodeData } from '../lib/model.ts';
import { evaluateCanvasPaperDraftIsolation, isPaperDraftCanvasNode } from '../lib/paper-draft-gate.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';

/** Advisory gate; the send path does not enforce this verdict yet. */
export function PaperDraftGateBanner({ nodeId, data, nodes, edges }: {
  nodeId: string;
  data: WorkbenchNodeData;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
}) {
  const locale = useWorkbench((s) => s.locale);
  const copy = getCollabAndGatesCopy(locale).paperDraftGate;
  const isPaperDraft = isPaperDraftCanvasNode({ data });
  const verdict = useMemo(
    () => (isPaperDraft
      ? evaluateCanvasPaperDraftIsolation({ paperDraftNodeId: nodeId, nodes, edges, claimSensitive: true })
      : null),
    [isPaperDraft, nodeId, nodes, edges],
  );

  if (!verdict || verdict.allowed) return null;

  const reasonText = verdict.code === 'MISSING_AUTHORITATIVE_EVIDENCE'
    ? copy.missingEvidenceReason
    : verdict.reason;

  return (
    <section
      className="wb-paper-gate-banner nodrag nopan is-blocked"
      data-paper-draft-gate="blocked"
      data-paper-draft-gate-code={verdict.code}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wb-paper-gate-header">
        <span className="wb-paper-gate-title">
          {copy.missingEvidenceTitle}
        </span>
      </div>
      <p className="wb-paper-gate-reason" data-paper-draft-gate-reason="">
        {reasonText}
      </p>
      <ul className="wb-paper-gate-checklist" data-paper-draft-enforced-gates="">
        {verdict.enforcedGates.map((gateKey) => (
          <li key={gateKey} data-paper-draft-gate-item={gateKey}>
            {copy.gateLabels[gateKey] ?? gateKey}
          </li>
        ))}
      </ul>
    </section>
  );
}
