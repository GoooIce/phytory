import type { ResearchComposition } from '../lib/canvas-drafts.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import type { ResearchRevision } from '../lib/research-revision.ts';
import { resolveVerificationScopeDisplay } from '../lib/verification-branch-state.ts';

/** G1: Single non-blocking semantic badge for same-condition recheck, replacing
 * duplicate checkboxes across verification branch and composer surfaces. */
export function VerificationScopeControl({ revision, composition, nodes }: {
  revision: ResearchRevision;
  composition: ResearchComposition;
  nodes: readonly WorkbenchNode[];
  onChange?: (revision: ResearchRevision) => void;
}) {
  const display = resolveVerificationScopeDisplay(revision, composition, nodes);
  if (!display) return null;
  return <section aria-label="核验条件与用途" data-verification-scope="">
    <p>{display.label}</p>
    {!display.pairVerified ? <p role="alert">来源条件尚未核实，请恢复原证据卡后重新准备。</p>
      : display.semanticBadge ? <p className="wb-verification-semantic-row" role="status">
        <span className="wb-pill wb-pill--warm" data-verification-same-condition-badge="">{display.semanticBadge}</span>
      </p>
      : <>
        <p>{display.note}</p>
        <p>跨条件核验使用本次独立预算；保存草稿不启动执行。</p>
      </>}
  </section>;
}
