import { useState } from 'react';
import type { CanvasQuestionDraft } from '../lib/canvas-drafts.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import { CONDITION_LABEL } from '../lib/research.ts';
import { createVerificationScope, isVerificationCondition, researchRevisionShape, verificationContext,
  verificationPair } from '../lib/research-revision.ts';
import { DEFAULT_RESEARCH_LIMITS } from '../lib/research-task.ts';
import { useCanvasDraftComposer } from './canvas-draft-actions.tsx';
import { VerificationScopeControl } from './VerificationScopeControl.tsx';
import { useWorkbench } from '../store.ts';

/** The original draft remains intact. Recovery prepares a new unsent branch,
 * keeping its goal, criterion and independent budget available for review. */
export function VerificationDraftRecovery({ draft, nodes }: { draft: CanvasQuestionDraft; nodes: WorkbenchNode[] }) {
  const compose = useCanvasDraftComposer();
  const [open, setOpen] = useState(false);
  const [condition, setCondition] = useState(draft.composition.condition);
  const [revision, setRevision] = useState(draft.researchRevision);
  if (!researchRevisionShape(revision) || !revision.verification) return null;
  const composition = { ...draft.composition, condition };
  const pair = verificationPair(nodes.find(node => node.id === revision.verification!.sourceNodeId), revision);
  const scope = pair ? createVerificationScope(pair.condition, condition,
    revision.verification.scope?.sourceCondition === pair.condition
      && revision.verification.scope?.targetCondition === condition
      && revision.verification.scope?.sameConditionConfirmed === true) : null;
  const candidate = { ...revision, verification: { ...revision.verification, ...(scope ? { scope } : {}) } };
  const quote = verificationContext(candidate, composition, nodes, draft.sourceNodeIds, { requireCriterion: true });
  return <div className="nodrag nopan" onClick={event => event.stopPropagation()}>
    <button type="button" className="wb-toolbar-btn" data-verification-reprepare="" onClick={() => setOpen(value => !value)}>重新准备核验</button>
    {open ? <section aria-label="重新准备核验">
      <p>原草稿保留；核对条件和用途后，新建未发送分支。</p>
      <label className="wb-research-field">本次核验条件<select value={condition} onChange={event => {
        if (!isVerificationCondition(event.target.value)) return;
        setCondition(event.target.value);
        const { scope: _previous, ...reference } = revision.verification!;
        setRevision({ ...revision, verification: reference });
      }}>{Object.entries(CONDITION_LABEL).map(([value, label]) => <option key={value} value={value}>{label}（{value}）</option>)}</select></label>
      <VerificationScopeControl revision={candidate} composition={composition} nodes={nodes} onChange={setRevision} />
      {quote.issue ? <p role="status">{quote.issue}</p> : null}
      {!revision.verification.criterion ? <button type="button" className="wb-toolbar-btn"
        onClick={() => useWorkbench.getState().focusNode(revision.nodeId)}>保留原稿，返回原调查选定判据出处</button> : null}
      <button type="button" className="wb-toolbar-btn" disabled={!!quote.issue || !scope} data-verification-reprepare-confirm=""
        onClick={() => compose({ intent: 'branch', researchMode: 'evidence', sourceNodeIds: [...draft.sourceNodeIds],
          initialComposition: composition, initialGoal: draft.researchGoal?.text ?? draft.question,
          initialLimits: draft.researchGoal ?? DEFAULT_RESEARCH_LIMITS,
          researchRevision: { ...candidate, at: new Date().toISOString() } })}>核对后准备新草稿</button>
    </section> : null}
  </div>;
}
