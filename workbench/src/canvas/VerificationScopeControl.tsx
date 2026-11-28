import type { ResearchComposition } from '../lib/canvas-drafts.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import { createVerificationScope, verificationPair, verificationSummary, type ResearchRevision } from '../lib/research-revision.ts';

/** Composer integration: pass its revision setter as onChange. Confirmation is
 * bound to the structured source and target, never to recovered goal text. */
export function VerificationScopeControl({ revision, composition, nodes, onChange }: {
  revision: ResearchRevision;
  composition: ResearchComposition;
  nodes: readonly WorkbenchNode[];
  onChange: (revision: ResearchRevision) => void;
}) {
  const summary = verificationSummary(revision, composition, nodes);
  const reference = revision.verification;
  if (!summary || !reference) return null;
  const pair = verificationPair(nodes.find(node => node.id === reference.sourceNodeId), revision);
  return <section aria-label="核验条件与用途" data-verification-scope="">
    <p>{summary.label}</p>
    <p>{summary.note}</p>
    {!pair ? <p role="alert">来源条件尚未核实，请恢复原证据卡后重新准备。</p>
      : summary.sameCondition ? <label><input type="checkbox" data-verification-same-condition="" checked={summary.confirmed}
        onChange={event => {
          const scope = createVerificationScope(pair.condition, composition.condition, event.target.checked);
          const { scope: _previous, ...previous } = reference;
          onChange({ ...revision, verification: { ...previous, ...(scope ? { scope } : {}) } });
        }} />我明确选择“同条件复查”，沿用原判据并使用独立预算。</label>
      : <p>跨条件核验使用本次独立预算；保存草稿不启动执行。</p>}
  </section>;
}
