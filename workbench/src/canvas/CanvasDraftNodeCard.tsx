import { useMemo } from 'react';
import { CanvasResearchSurface } from './CanvasResearchSurface.tsx';
import { CanvasContextSources } from './CanvasContextSources.tsx';
import { savedResearchGoal, hypothesisScopeKey } from '../lib/hypothesis-goal-scope.ts';
import { CONDITION_LABEL, verificationSummary, type ResearchSubmissionSnapshot } from '../lib/structured-research/index.ts';
import { NodePorts } from './NodePorts.tsx';
import { canWriteGraph, useWorkbench } from '../store.ts';
import type { WorkbenchCardProps } from './types.ts';
import { VerificationDraftRecovery } from './VerificationDraftRecovery.tsx';
import { Icon } from './icons.tsx';
import { ResearchCanvasDraftInput } from './ResearchCanvasDraftInput.tsx';
import { WaitWhatInlineBox } from './WaitWhatInlineBox.tsx';
import { HandoffPanel } from './HandoffPanel.tsx';
import { FrozenTableCitationsView, ResearchSubmissionSnapshotView } from './ResearchSubmissionSnapshot.tsx';
import { inspectCanvasDraft, isInlineThoughtDraft, resolveDraftPassModeState } from '../lib/canvas-drafts.ts';
import {
  getNodeChannelOverride,
  isScientificPreset,
} from '../lib/canvas-turn/index.ts';
import {
  emitOpenDrawer,
  useHostModelCatalog,
} from '../lib/host-environment-port.ts';
import {
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
} from '../lib/execution-channel.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import { useDomainDraftForms } from '../lib/domain-extensions.ts';
import { summarizeMaterialContext } from '../lib/materials/context-summary.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import { overviewCardSummary } from '../lib/canvas-card-layout.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import { useCanvasTopology, useNodeLineageState } from './CanvasSemanticContexts.tsx';

function DraftRetryChannelStrip({
  nodeId,
  dshModel,
  dshReasoningEffort,
  readOnly: readOnlyProp,
}: {
  nodeId: string;
  dshModel?: string;
  dshReasoningEffort?: string;
  readOnly?: boolean;
}) {
  const storeBlocked = useWorkbench(state => !canWriteGraph(state, 'graph-edit').ok);
  const archived = useWorkbench(state => Boolean(state.nodes.find(n => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || archived);
  const agentModel = useWorkbench(state => state.agentModel);
  const agentReasoningEffort = useWorkbench(state => state.agentReasoningEffort);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale);
  const updateNodeData = useWorkbench(state => state.updateNodeData);
  const catalog = useHostModelCatalog(undefined, { enabled: !readOnly }).catalog;

  if (readOnly) return null;

  const currentModel = dshModel ? toCanvasModelId(dshModel) : toCanvasModelId(agentModel);
  const currentEffort = dshReasoningEffort !== undefined ? dshReasoningEffort : agentReasoningEffort;
  const resolvedModel = resolveModelCatalogEntry(currentModel, catalog);
  const reconciledEffort = reconcileReasoningEffort(currentEffort, resolvedModel);
  const localizedEfforts = resolvedModel.efforts.map((effort) => localizeReasoningEffortOption(effort, locale));
  const normalizedGlobalEffort = agentReasoningEffort.trim();
  const hostDefaultResolved = resolveModelCatalogEntry('harness/agent', catalog);
  const hostDefaultLabel = hostDefaultResolved.model
    ? shortModelDisplayName(hostDefaultResolved.model, locale)
    : ((catalog.defaultSelection ?? catalog.default)?.model
      ? shortModelDisplayName((catalog.defaultSelection ?? catalog.default)?.model, locale)
      : '');

  return (
    <div className="wb-draft-retry-channel nodrag nopan" data-draft-retry-channel-strip={nodeId}>
      <span className="wb-draft-retry-channel-label">{copy.draft.retryChannel}</span>
      <select
        className="wb-draft-retry-select"
        aria-label={copy.draft.retryModelAria}
        data-draft-retry-model-select=""
        value={currentModel}
        onChange={event => {
          const nextModel = event.target.value;
          const nextResolved = resolveModelCatalogEntry(nextModel, catalog);
          const nextEffort = reconcileReasoningEffort(currentEffort, nextResolved);
          updateNodeData(nodeId, {
            dshModel: nextModel === toCanvasModelId(agentModel) ? undefined : nextModel,
            dshReasoningEffort: nextEffort === normalizedGlobalEffort ? undefined : nextEffort,
          }, true);
        }}
      >
        {catalog.models.map(item => (
          <option key={item.id} value={item.id}>
            {item.id === 'harness/agent' && hostDefaultLabel
              ? copy.contextMenu.hostDefaultModel(hostDefaultLabel)
              : (item.name || shortModelDisplayName(item.id, locale))}
          </option>
        ))}
        {!catalog.models.some(item => item.id === currentModel) ? (
          <option value={currentModel}>
            {currentModel === 'harness/agent'
              ? copy.contextMenu.hostDefaultModel(hostDefaultLabel || undefined)
              : shortModelDisplayName(currentModel, locale)}
          </option>
        ) : null}
      </select>
      {resolvedModel.supportsReasoning ? (
        <select
          className="wb-draft-retry-select"
          aria-label={copy.draft.retryEffortAria}
          data-draft-retry-effort-select=""
          value={reconciledEffort}
          onChange={event => {
            const nextEffort = event.target.value;
            updateNodeData(nodeId, {
              dshReasoningEffort: nextEffort === normalizedGlobalEffort ? undefined : nextEffort,
            }, true);
          }}
        >
          <option value="">
            {resolvedModel.defaultEffort
              ? copy.draft.effortDefault(localizeReasoningEffortLabel(
                resolvedModel.defaultEffort,
                resolvedModel.efforts.find(item => item.id === resolvedModel.defaultEffort)?.name,
                locale,
              ))
              : copy.draft.effortDefault()}
          </option>
          {localizedEfforts.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
        </select>
      ) : null}
      <button
        type="button"
        className="wb-link-btn"
        onClick={() => updateNodeData(nodeId, {
          dshPreset: undefined,
          dshModel: undefined,
          dshReasoningEffort: undefined,
          dshOverridePrompt: undefined,
        }, false)}
      >
        {copy.draft.resetDefault}
      </button>
    </div>
  );
}

/** ADR 0035: Clean single-card draft surface without disclaimer walls or button bloat. */
export function CanvasDraftNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();

  const nodes = useWorkbench(state => state.nodes);
  const topology = useCanvasTopology();
  const projectId = useWorkbench(state => state.projectId);
  const storeBlocked = useWorkbench(state => !canWriteGraph(state, 'graph-edit').ok);
  const readOnly = storeBlocked || Boolean(data.archived);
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
  const agentModel = useWorkbench(state => state.agentModel);
  const agentPreset = useWorkbench(state => state.agentPreset);
  const agentReasoningEffort = useWorkbench(state => state.agentReasoningEffort);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale).draft;
  const draftForms = useDomainDraftForms();
  const activePreset = data.dshPreset ?? agentPreset;
  const { isOverridden, label: overrideLabel } = getNodeChannelOverride(
    data,
    agentPreset,
    agentModel,
    agentReasoningEffort,
    locale,
  );
  const sendSnapshot = data.researchSendSnapshot as ResearchSubmissionSnapshot | undefined;
  const usedSourceIds = useMemo(
    () => (sent
      ? topology.getIncomingContextEdges(id)
        .filter(edge => edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind) || edge.data.isCrossLink === true)
        .map(edge => edge.source)
      : []),
    [sent, topology, id],
  );
  const usedSummary = sent
    ? summarizeMaterialContext({
        scope: 'used',
        sourceIds: usedSourceIds,
        nodes,
        snapshot: sendSnapshot?.version === 1 ? sendSnapshot.materials : undefined,
        locale,
      })
    : null;
  const { primaryParentId: parentId, effectivePassMode } = resolveDraftPassModeState(draft, nodes);
  const isFollowUpDraft = Boolean(
    parentId
    || draft.branchParentNodeId
    || draft.sourceNodeIds.length > 0
    || draft.intent === 'branch'
    || draft.intent === 'continue'
    || draft.intent === 'fan-in',
  );
  const draftHeaderLabel = inlineDraft
    ? (isFollowUpDraft ? copy.followUpDraft : copy.newConversation)
    : null;
  const hasHistory = effectivePassMode === 'session-carry';
  const nextSourceIds = hasHistory && parentId
    ? draft.sourceNodeIds.filter(sourceId => sourceId !== parentId)
    : draft.sourceNodeIds;
  const nextSummary = !sent && !inlineDraft
    ? summarizeMaterialContext({
        scope: 'next',
        sourceIds: nextSourceIds,
        nodes,
        hasHistory,
        ...(effectivePassMode ? { contextPassMode: effectivePassMode } : {}),
        locale,
      })
    : null;

  const sanitizeOverviewDraftText = (raw: string | undefined): string => {
    const trimmed = (raw ?? '').trim();
    if (!trimmed || /^[@/\s]+$/.test(trimmed)) return '';
    return trimmed;
  };
  const draftPendingPlaceholder = isFollowUpDraft
    ? copy.followUpDraftPending
    : copy.newConversationDraftPending;
  const sanitizedDraftText = sanitizeOverviewDraftText(draft.branchDraftText);
  const sanitizedTitle = sanitizeOverviewDraftText(title);
  const draftPreview = sanitizedDraftText || sanitizedTitle || draftPendingPlaceholder;
  const draftInspection = !sent && !identityMismatch && projectId
    ? inspectCanvasDraft(draft, { projectId, requestId: id, nodes, edges: [...topology.edges] })
    : null;
  const upstreamStale = Boolean(draftInspection?.upstreamUpdated && draftInspection.blockingIssues.length === 0);
  const overviewTitle = draftPreview;
  const overviewSummary = overviewCardSummary(overviewTitle, [
    verification?.label,
    sanitizedTitle || undefined,
    usedSummary?.caption,
    nextSummary?.caption,
  ]);

  const lineageState = useNodeLineageState(id);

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
      data-replay-of={data.replayOf || undefined}
      data-lineage-role={lineageState.role ?? undefined}
      data-lineage-focal={lineageState.focal ? 'true' : undefined}
      role="group"
      tabIndex={0}
      aria-label={copy.cardAria(verification?.label ?? title)}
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
          statusLabel={sent ? copy.sent : isQueued ? copy.queued : isDispatching ? copy.sending : upstreamStale ? copy.upstreamUpdated : copy.draftStatus}
          trailing={data.replayOf ? (
            <span className="wb-pill wb-pill--replay" data-comparative-replay-badge={data.replayOf}>{copy.replayBadge}</span>
          ) : undefined}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
        <span className="wb-node-mark" data-tone={isScientificPreset(activePreset) ? 'research' : 'note'} aria-hidden="true">
          <Icon name="draft" size={16} />
        </span>
        {draftHeaderLabel ? (
          <span
            className="wb-draft-head-label"
            data-draft-head-label={isFollowUpDraft ? 'follow-up' : 'new'}
          >
            {draftHeaderLabel}
          </span>
        ) : null}
        {data.replayOf ? <span className="wb-pill wb-pill--replay" data-comparative-replay-badge={data.replayOf}>{copy.replayBadge}</span> : null}
        {isOverridden && overrideLabel ? <span className="wb-node-override-badge" data-node-override-badge="">{overrideLabel}</span> : null}
        {sent ? <span className="wb-dsh-status-pill is-running">{copy.sent}</span> : null}
        {isQueued ? <span className="wb-dsh-status-pill is-queued" data-queued-status-pill="">{copy.queued}</span> : null}
        {isDispatching ? <span className="wb-dsh-status-pill is-running">{copy.sending}</span> : null}
        {!sent && !sending && upstreamStale ? <span className="wb-pill wb-pill--stale" data-draft-upstream-stale-badge="">{copy.upstreamUpdated}</span> : null}
        <span className="wb-spacer" />
        {sent ? (
          <button
            type="button"
            className="wb-toolbar-btn nodrag nopan"
            data-card-open-drawer={id}
            onClick={event => {
              event.stopPropagation();
              useWorkbench.getState().select(id);
              emitOpenDrawer({ nodeId: id, tab: 'execution' });
            }}
          >
            {copy.details}
          </button>
        ) : null}
        {!readOnly && !sent && !sending ? (
          <button
            type="button"
            className="wb-icon-btn wb-icon-btn--danger nodrag nopan"
            aria-label={copy.removeDraft}
            title={copy.removeDraft}
            onClick={event => {
              event.stopPropagation();
              if (readOnly) return;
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
            {copy.upstreamStaleHint}
          </p>
        ) : null}
        {!inlineDraft && revertReason ? (
          <p className="wb-queue-revert-banner" role="alert" data-queue-revert-reason={id}>
            {revertReason}
          </p>
        ) : null}
        {data.dshOverridePrompt && !sent && !sending && !readOnly ? (
          <DraftRetryChannelStrip
            nodeId={id}
            dshModel={data.dshModel}
            dshReasoningEffort={data.dshReasoningEffort}
            readOnly={readOnly}
          />
        ) : null}
        <ResearchCanvasDraftInput nodeId={id} />
        {!sent && draftForms.length > 0 ? (
          <div className="wb-draft-extension-forms nodrag nopan" data-draft-extension-forms={id}>
            {draftForms.map(form => {
              const FormComponent = form.component;
              return <FormComponent key={form.id} nodeId={id} readOnly={readOnly} />;
            })}
          </div>
        ) : null}
        {data.waitWhatResult ? (
          <WaitWhatInlineBox
            nodeId={id}
            result={data.waitWhatResult}
            contextText={draft.branchDraftText ?? draft.question ?? ''}
            workspaceId={useWorkbench.getState().phytoryWorkspaceId}
            readOnly={readOnly}
            onClose={() => {
              if (!readOnly) useWorkbench.getState().updateNodeData(id, { waitWhatResult: undefined }, false);
            }}
          />
        ) : null}
        {data.handoffPacket ? (
          <HandoffPanel
            nodeId={id}
            packet={data.handoffPacket}
            markdown={data.handoffMarkdown}
            workspaceId={useWorkbench.getState().phytoryWorkspaceId}
            readOnly={readOnly}
            onClose={() => {
              if (!readOnly) useWorkbench.getState().updateNodeData(id, { handoffPacket: undefined, handoffMarkdown: undefined }, false);
            }}
          />
        ) : null}
        {usedSummary?.caption ? (
          <p className="wb-context-caption contextCaption" data-context-anchor="used">{usedSummary.caption}</p>
        ) : null}
        {nextSummary ? (
          <p
            className={`wb-context-caption contextCaption refDrop${nextSummary.total === 0 && !hasHistory ? ' wb-context-caption--drop-empty' : ''}`}
            data-context-anchor="next"
            data-context-drop-empty={nextSummary.total === 0 && !hasHistory ? 'true' : undefined}
          >
            {nextSummary.total === 0 && !hasHistory ? <Icon name="link" size={12} className="wb-context-drop-icon" /> : null}
            <span>{nextSummary.caption}</span>
          </p>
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
        {verification && !readOnly && !sent && !identityMismatch ? <VerificationDraftRecovery draft={draft} nodes={nodes} /> : null}
      </div>
        </>
      )}
    </div>
  );
}
