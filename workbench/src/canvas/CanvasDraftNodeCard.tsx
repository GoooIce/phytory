import { useEffect, useMemo, useState } from 'react';
import { CanvasResearchSurface } from './CanvasResearchSurface.tsx';
import { CanvasContextSources } from './CanvasContextSources.tsx';
import { savedResearchGoal, hypothesisScopeKey } from '../lib/hypothesis-goal-scope.ts';
import { CONDITION_LABEL } from '../lib/research.ts';
import { NodePorts } from './NodePorts.tsx';
import { useWorkbench } from '../store.ts';
import type { WorkbenchCardProps } from './types.ts';
import { verificationSummary } from '../lib/research-revision.ts';
import { VerificationDraftRecovery } from './VerificationDraftRecovery.tsx';
import { Icon } from './icons.tsx';
import { ResearchCanvasDraftInput } from './ResearchCanvasDraftInput.tsx';
import { WaitWhatInlineBox } from './WaitWhatInlineBox.tsx';
import { HandoffPanel } from './HandoffPanel.tsx';
import { FrozenTableCitationsView, ResearchSubmissionSnapshotView } from './ResearchSubmissionSnapshot.tsx';
import { isInlineThoughtDraft } from '../lib/canvas-branch-references.ts';
import { inspectCanvasDraft, resolveDraftPassModeState } from '../lib/canvas-drafts.ts';
import {
  getAvailableDshModelCatalog,
  getFallbackDshPresets,
  getNodeChannelOverride,
  isScientificPreset,
  listAvailableDshPresets,
} from '../lib/dsh-canvas-session.ts';
import {
  localizePresetLabel,
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
} from '../lib/execution-channel.ts';
import type { DshPresetOption, HostModelCatalog } from '../lib/host-bridge.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import { useDomainDraftForms, useDomainExtensions } from '../lib/domain-extensions.ts';
import { summarizeMaterialContext } from '../lib/materials/context-summary.ts';
import type { ResearchSubmissionSnapshot } from '../lib/research-submission.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import { overviewCardSummary } from '../lib/canvas-card-layout.ts';
import { useCanvasTopology, useNodeLineageState } from './CanvasSemanticContexts.tsx';

function DraftRetryChannelStrip({
  nodeId,
  dshPreset,
  dshModel,
  dshReasoningEffort,
  readOnly: readOnlyProp,
}: {
  nodeId: string;
  dshPreset?: string;
  dshModel?: string;
  dshReasoningEffort?: string;
  readOnly?: boolean;
}) {
  const storeBlocked = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const archived = useWorkbench(state => Boolean(state.nodes.find(n => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || archived);
  const agentPreset = useWorkbench(state => state.agentPreset);
  const agentModel = useWorkbench(state => state.agentModel);
  const agentReasoningEffort = useWorkbench(state => state.agentReasoningEffort);
  const locale = useWorkbench(state => state.locale);
  const updateNodeData = useWorkbench(state => state.updateNodeData);
  const domainExtensions = useDomainExtensions();
  const [presets, setPresets] = useState<DshPresetOption[]>(() => getFallbackDshPresets(locale));
  const [catalog, setCatalog] = useState<HostModelCatalog>({ models: [], defaultSelection: null });

  useEffect(() => {
    let active = true;
    setPresets(getFallbackDshPresets(locale));
    void Promise.all([
      listAvailableDshPresets(locale).catch(() => getFallbackDshPresets(locale)),
      getAvailableDshModelCatalog().catch(() => ({ models: [], defaultSelection: null })),
    ]).then(([p, c]) => {
      if (!active) return;
      if (p.length > 0) setPresets(p);
      setCatalog(c);
    });
    return () => { active = false; };
  }, [domainExtensions, locale]);

  if (readOnly) return null;

  const currentPreset = dshPreset ?? agentPreset;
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
      <span className="wb-draft-retry-channel-label">重试通道</span>
      {presets.length >= 2 ? (
        <select
          className="wb-draft-retry-select"
          aria-label="重试模式"
          data-draft-retry-preset-select=""
          value={currentPreset}
          onChange={event => {
            const next = event.target.value;
            updateNodeData(nodeId, { dshPreset: next === agentPreset ? undefined : next }, true);
          }}
        >
          {presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          {!presets.some(item => item.id === currentPreset) ? (
            <option value={currentPreset}>{localizePresetLabel(currentPreset, undefined, locale)}</option>
          ) : null}
        </select>
      ) : null}
      <select
        className="wb-draft-retry-select"
        aria-label="重试模型"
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
              ? `宿主默认模型（${hostDefaultLabel}）`
              : (item.name || item.id)}
          </option>
        ))}
        {!catalog.models.some(item => item.id === currentModel) ? (
          <option value={currentModel}>
            {currentModel === 'harness/agent'
              ? (hostDefaultLabel ? `宿主默认模型（${hostDefaultLabel}）` : '宿主默认模型')
              : currentModel}
          </option>
        ) : null}
      </select>
      {resolvedModel.supportsReasoning ? (
        <select
          className="wb-draft-retry-select"
          aria-label="重试推理强度"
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
              ? `默认（${localizeReasoningEffortLabel(
                resolvedModel.defaultEffort,
                resolvedModel.efforts.find(item => item.id === resolvedModel.defaultEffort)?.name,
                locale,
              )}）`
              : '模型默认'}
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
        恢复默认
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
  const storeBlocked = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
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
      })
    : null;
  const { primaryParentId: parentId, effectivePassMode } = resolveDraftPassModeState(draft, nodes);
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
      })
    : null;

  const draftPreview = (draft.branchDraftText ?? '').trim() || title || '待发送草稿';
  const draftInspection = !sent && !identityMismatch && projectId
    ? inspectCanvasDraft(draft, { projectId, requestId: id, nodes, edges: [...topology.edges] })
    : null;
  const upstreamStale = Boolean(draftInspection?.upstreamUpdated && draftInspection.blockingIssues.length === 0);
  const overviewTitle = draftPreview;
  const overviewSummary = overviewCardSummary(overviewTitle, [
    verification?.label,
    title,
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
          trailing={data.replayOf ? (
            <span className="wb-pill wb-pill--replay" data-comparative-replay-badge={data.replayOf}>对照重跑</span>
          ) : undefined}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
        <span className="wb-node-mark" data-tone={isScientificPreset(activePreset) ? 'research' : 'note'} aria-hidden="true">
          <Icon name="draft" size={16} />
        </span>
        {data.replayOf ? <span className="wb-pill wb-pill--replay" data-comparative-replay-badge={data.replayOf}>对照重跑</span> : null}
        {isOverridden && overrideLabel ? <span className="wb-node-override-badge" data-node-override-badge="">{overrideLabel}</span> : null}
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
        {!readOnly && !sent && !sending ? (
          <button
            type="button"
            className="wb-icon-btn wb-icon-btn--danger nodrag nopan"
            aria-label="移除未发送卡片"
            title="移除未发送卡片"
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
            上游已更新：打开执行详情点击「同步最新上下文并发送」将自动刷新上下文并保留问题正文。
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
            dshPreset={data.dshPreset}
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
        {verification && !readOnly && !sent && !identityMismatch ? <VerificationDraftRecovery draft={draft} nodes={nodes} /> : null}
      </div>
        </>
      )}
    </div>
  );
}
