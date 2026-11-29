import { CanvasResearchSurface } from './CanvasResearchSurface.tsx';
import { CanvasContextSources } from './CanvasContextSources.tsx';
import { savedResearchGoal, hypothesisScopeKey } from '../lib/hypothesis-goal-scope.ts';
import { CONDITION_LABEL } from '../lib/research.ts';
import { NodePorts } from './NodePorts.tsx';
import { useWorkbench } from '../store.ts';
import { useCanvasDraftComposer } from './canvas-draft-actions.tsx';
import type { WorkbenchCardProps } from './types.ts';
import { verificationSummary } from '../lib/research-revision.ts';
import { VerificationDraftRecovery } from './VerificationDraftRecovery.tsx';
import { Icon } from './icons.tsx';
import { ResearchCanvasDraftInput } from './ResearchCanvasDraftInput.tsx';
import { WaitWhatInlineBox } from './WaitWhatInlineBox.tsx';
import { HandoffPanel } from './HandoffPanel.tsx';
import { ArchAuditPanel } from './ArchAuditPanel.tsx';
import { shouldShowArchAuditPanel } from '../lib/phytory-arch-audit-flow.ts';
import { FrozenTableCitationsView, ResearchSubmissionSnapshotView } from './ResearchSubmissionSnapshot.tsx';
import { isInlineThoughtDraft } from '../lib/canvas-branch-references.ts';
import { inspectCanvasDraft } from '../lib/canvas-drafts.ts';
import { isScientificPreset } from '../lib/dsh-canvas-session.ts';
import { summarizeMaterialContext } from '../lib/materials/context-summary.ts';
import { isContentKind } from '../lib/model.ts';
import type { ResearchSubmissionSnapshot } from '../lib/research-submission.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import { overviewCardSummary } from '../lib/canvas-card-layout.ts';

/** ADR 0035: Clean single-card draft surface without disclaimer walls or button bloat. */
export function CanvasDraftNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const openComposer = useCanvasDraftComposer();
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const projectId = useWorkbench(state => state.projectId);
  const readOnly = useWorkbench(state => state.readOnly);
  const draft = data.questionDraft!;
  const sent = Boolean(data.researchDelivery || data.canvasExecution);
  const intentState = draft.branchSendIntent?.state;
  const isQueued = !sent && intentState === 'waiting';
  const isDispatching = !sent && intentState === 'dispatching';
  const sending = isQueued || isDispatching;
  const revertReason = !sent && !sending ? draft.queueRevertReason : undefined;
  const identityMismatch = draft.requestId !== id;
  const inlineDraft = (isInlineThoughtDraft(draft) || draft.branchDraftText !== undefined) && !sent && !identityMismatch;
  const verification = verificationSummary(draft.researchRevision, draft.composition, nodes);
  const { ledger: ledgerGoal, goal, issue } = savedResearchGoal(draft);
  const title = issue ?? goal ?? draft.question;
  const activePreset = data.dshPreset ?? 'standard';
  const presetBadge = isScientificPreset(activePreset) ? '科研证据' : activePreset === 'standard' ? 'dsh 通用' : activePreset;
  const sendSnapshot = data.researchSendSnapshot as ResearchSubmissionSnapshot | undefined;
  const usedSourceIds = sent
    ? edges
        .filter(edge => edge.target === id && !edge.data.isWatch && !edge.data.isEvidenceLineage
          && (edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind) || edge.data.isCrossLink === true))
        .map(edge => edge.source)
    : [];
  const usedSummary = sent
    ? summarizeMaterialContext({
        scope: 'used',
        sourceIds: usedSourceIds,
        nodes,
        snapshot: sendSnapshot?.version === 1 ? sendSnapshot.materials : undefined,
      })
    : null;
  const parentId = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
  const parentNode = parentId ? nodes.find(item => item.id === parentId) : undefined;
  const hasHistory = Boolean(parentNode && !isContentKind(parentNode.data.kind));
  const nextSourceIds = hasHistory ? draft.sourceNodeIds.slice(1) : draft.sourceNodeIds;
  const nextSummary = !sent && !inlineDraft
    ? summarizeMaterialContext({ scope: 'next', sourceIds: nextSourceIds, nodes, hasHistory })
    : null;

  const draftPreview = (draft.branchDraftText ?? '').trim() || title || '待发送草稿';
  const draftInspection = !sent && !identityMismatch && projectId
    ? inspectCanvasDraft(draft, { projectId, requestId: id, nodes, edges })
    : null;
  const upstreamStale = Boolean(draftInspection?.upstreamUpdated && draftInspection.blockingIssues.length === 0);
  const overviewTitle = draftPreview;
  const overviewSummary = overviewCardSummary(overviewTitle, [
    verification?.label,
    title,
    usedSummary?.caption,
    nextSummary?.caption,
  ]);

  return (
    <div
      className={`wb-node wb-node--thought wb-node--draft wb-node--${tier} wb-canvas-draft-node${inlineDraft ? ' wb-canvas-draft-node--inline' : ''}${isQueued ? ' is-queued' : ''}${selected ? ' is-selected' : ''}${data.archived ? ' is-archived' : ''}`}
      data-workbench-node-id={id}
      data-canvas-draft-node={id}
      data-draft-queued={isQueued ? 'true' : 'false'}
      data-queue-state={isQueued ? 'queued' : isDispatching ? 'dispatching' : revertReason ? 'reverted' : 'idle'}
      data-citation-input={id}
      data-node-kind="thought"
      data-node-tier={tier}
      data-node-evidence="false"
      data-node-archived={data.archived ? 'true' : 'false'}
      role="group"
      tabIndex={0}
      aria-label={`对话节点：${verification?.label ?? title}`}
      aria-current={selected ? 'true' : undefined}
      onClick={() => useWorkbench.getState().select(id)}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button,input,textarea,a,.nodrag')) return;
        useWorkbench.getState().focusNode(id);
      }}
      onKeyDown={event => {
        if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
          event.preventDefault();
          useWorkbench.getState().select(id);
        }
      }}
    >
      <NodePorts />
      {tier === 'overview' ? (
        <OverviewCardShell
          icon="draft"
          tone="draft"
          title={overviewTitle}
          summary={overviewSummary}
          status={sent ? 'running' : isQueued ? 'waiting' : isDispatching ? 'pending' : 'draft'}
          statusLabel={sent ? '已发送' : isQueued ? '排队等待中' : isDispatching ? '发送中' : upstreamStale ? '上游已更新' : '草稿'}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
        <span className="wb-node-mark" data-tone={isScientificPreset(activePreset) ? 'research' : 'note'} aria-hidden="true">
          <Icon name="draft" size={16} />
        </span>
        <span className={`wb-dsh-mode-tag${isScientificPreset(activePreset) ? ' is-research' : ''}`}>{presetBadge}</span>
        {sent ? <span className="wb-dsh-status-pill is-running">已发送</span> : null}
        {isQueued ? <span className="wb-dsh-status-pill is-queued" data-queued-status-pill="">排队等待中</span> : null}
        {isDispatching ? <span className="wb-dsh-status-pill is-running">发送中</span> : null}
        {!sent && !sending && upstreamStale ? <span className="wb-pill wb-pill--stale" data-draft-upstream-stale-badge="">上游已更新</span> : null}
        <span className="wb-spacer" />
        {sent ? (
          <button
            type="button"
            className="wb-toolbar-btn nodrag nopan"
            data-card-open-drawer={id}
            onClick={event => {
              event.stopPropagation();
              useWorkbench.getState().select(id);
              window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: id, tab: 'execution' } }));
            }}
          >
            详情
          </button>
        ) : null}
        {!readOnly && !sent && !sending && !identityMismatch && inlineDraft ? (
          <button
            type="button"
            className="wb-toolbar-btn nodrag nopan"
            data-canvas-draft-edit={id}
            title="展开结构化参数配置器"
            onClick={event => {
              event.stopPropagation();
              openComposer({ draftId: id });
            }}
          >
            高级参数
          </button>
        ) : null}
        {!readOnly && !sent && !sending ? (
          <button
            type="button"
            className="wb-icon-btn wb-icon-btn--danger nodrag nopan"
            aria-label="移除未发送卡片"
            title="移除未发送卡片"
            onClick={event => {
              event.stopPropagation();
              useWorkbench.getState().deleteNodes([id]);
            }}
          >
            <Icon name="close" />
          </button>
        ) : null}
      </div>
      <div className="wb-canvas-draft-body">
        {verification ? <p data-verification-summary=""><strong>{verification.label}</strong></p> : null}
        {!inlineDraft ? <p data-canvas-draft-goal="">{title}</p> : null}
        {!inlineDraft && upstreamStale && !isQueued ? (
          <p className="wb-draft-upstream-hint" role="status" data-draft-upstream-stale={id}>
            上游已更新：打开执行详情点击「同步最新上下文并发送」将自动刷新上下文并保留问题正文。
          </p>
        ) : null}
        {!inlineDraft && revertReason ? (
          <p className="wb-queue-revert-banner" role="alert" data-queue-revert-reason={id}>
            {revertReason}
          </p>
        ) : null}
        <ResearchCanvasDraftInput nodeId={id} />
        {data.waitWhatResult ? (
          <WaitWhatInlineBox
            nodeId={id}
            result={data.waitWhatResult}
            contextText={draft.branchDraftText ?? draft.question ?? ''}
            workspaceId={useWorkbench.getState().phytoryWorkspaceId}
            learningTrackSlug={data.learningTrackSlug ?? null}
            onClose={() => useWorkbench.getState().updateNodeData(id, { waitWhatResult: undefined }, false)}
          />
        ) : null}
        {data.handoffPacket ? (
          <HandoffPanel
            nodeId={id}
            packet={data.handoffPacket}
            markdown={data.handoffMarkdown}
            workspaceId={useWorkbench.getState().phytoryWorkspaceId}
            onClose={() => useWorkbench.getState().updateNodeData(id, { handoffPacket: undefined, handoffMarkdown: undefined }, false)}
          />
        ) : null}
        {!data.sandboxPin && shouldShowArchAuditPanel(data) ? (
          <ArchAuditPanel
            nodeId={id}
            workspaceId={draft.workspaceId ?? useWorkbench.getState().phytoryWorkspaceId ?? null}
            archAudit={data.archAudit}
            variant="compact"
            onOpenDrawer={() => {
              useWorkbench.getState().select(id);
              window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: id, tab: 'audit' } }));
            }}
          />
        ) : null}
        {usedSummary?.caption ? (
          <p className="wb-context-caption contextCaption" data-context-anchor="used">{usedSummary.caption}</p>
        ) : null}
        {nextSummary ? (
          <p className="wb-context-caption contextCaption refDrop" data-context-anchor="next">{nextSummary.caption}</p>
        ) : null}
        <FrozenTableCitationsView value={data.researchSendSnapshot} />
        <ResearchSubmissionSnapshotView value={data.researchSendSnapshot} />
        {ledgerGoal ? (
          <div className="wb-canvas-draft-target" data-hypothesis-draft-target="">
            <CanvasResearchSurface
              owner={JSON.stringify(['canvas-hypothesis-target', draft.projectId, id, draft.requestId, hypothesisScopeKey(ledgerGoal.scope)])}
              value={{
                kind: 'target',
                pair: `${ledgerGoal.scope.src.type}:${ledgerGoal.scope.src.id} → ${ledgerGoal.scope.dst.type}:${ledgerGoal.scope.dst.id}`,
                condition: `${CONDITION_LABEL[ledgerGoal.scope.condition]}（${ledgerGoal.scope.condition}）`,
                datasetVersion: ledgerGoal.scope.datasetVersion,
              }}
            />
          </div>
        ) : null}
        {draft.sourceNodeIds.length > 0 && !inlineDraft ? (
          <CanvasContextSources
            owner={JSON.stringify(['draft-context-sources', draft.projectId, id, draft.requestId])}
            sources={draft.sourceSnapshots}
            directSourceNodeIds={draft.sourceNodeIds}
            nodes={nodes}
            projectId={projectId}
            draftId={id}
            stage="saved"
          />
        ) : null}
        {!readOnly && !sent && !sending && !identityMismatch && !inlineDraft ? (
          <button
            className="wb-toolbar-btn nodrag nopan"
            type="button"
            data-canvas-draft-edit={id}
            onClick={event => { event.stopPropagation(); openComposer({ draftId: id }); }}
          >
            编辑高级参数…
          </button>
        ) : null}
        {verification && !readOnly && !sent && !identityMismatch ? <VerificationDraftRecovery draft={draft} nodes={nodes} /> : null}
      </div>
        </>
      )}
    </div>
  );
}
