/**
 * Wayfinder Decision Ticket routing controls & inline grilling anchor inside `WorkItemNodeCard`:
 *   - `grilling` / `prototype` / HITL `task`: strict 1-ticket Fresh top-level session claim (`claimed_by`)
 *   - `research` / AFK `task`: concurrent queued Fresh subagent dispatch -> research report + auto-resolve
 * (Spec #33, Ticket #39).
 */
import { useState, useSyncExternalStore } from 'react';
import {
  canDispatchDecisionViaSubagent,
  resolveDecisionExecutionMode,
  type DecisionTicketType,
} from '../../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs';
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  answerLiveSessionQuestion,
  cancelLiveSessionQuestion,
  getLiveSessionQaState,
  subscribeLiveSessionQaState,
} from '../lib/canvas-turn/index.ts';
import {
  collectAdoptedDomainProposals,
  markDomainReceiptUndone,
  mergeDomainReceipts,
  type DomainDocConflictBlockState,
} from '../lib/domain-model-session.ts';
import type { DomainDocReceipt } from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import {
  DomainDocConflictError,
  applyDomainDocProposalApi,
  claimWayfinderTicketApi,
  dispatchWayfinderResearchApi,
  undoDomainDocReceiptApi,
} from '../lib/phytory-planning-client.ts';
import { fetchPhytorySnapshot, openPhytoryWorkspaceFile } from '../lib/phytory-work-client.ts';
import type { ResearchQuestionAnswer } from '../lib/canvas-turn/index.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { getWayfinderCopy } from '../lib/canvas-specialty-i18n.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { DomainModelReceiptStrip } from './DomainModelReceiptStrip.tsx';
import { InlineSessionQaCard } from './InlineSessionQaCard.tsx';

export function WayfinderDecisionControls({
  nodeId,
  item,
  readOnly: readOnlyProp,
  domainDocReceipts,
  domainDocConflict,
}: {
  nodeId: string;
  item: WorkItemRecord;
  readOnly?: boolean;
  domainDocReceipts?: readonly DomainDocReceipt[];
  domainDocConflict?: DomainDocConflictBlockState | null;
}) {
  const locale = useWorkbench((state) => state.locale);
  const wfCopy = getWayfinderCopy(locale);
  const copy = wfCopy.decision;
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const nodeArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodeArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const notify = useWorkbench((state) => state.notify);

  const [busy, setBusy] = useState(false);
  const [dispatching, setDispatching] = useState(false);

  const liveQa = useSyncExternalStore(
    subscribeLiveSessionQaState,
    () => getLiveSessionQaState(nodeId),
    () => null,
  );

  if (item.kind !== 'decision') return null;

  const decisionType: DecisionTicketType = item.decisionType ?? 'grilling';
  const executionMode = resolveDecisionExecutionMode(decisionType, item.executionMode);
  const isSubagentEligible = canDispatchDecisionViaSubagent(decisionType, executionMode);
  const activeReceipts = domainDocReceipts ?? [];

  const handleClaimFreshSession = async () => {
    if (!phytoryWorkspaceId || readOnly || busy) return;
    setBusy(true);
    try {
      const freshSessionId = `fresh-${item.id}-${Date.now().toString(36)}`;
      const expectedHolder = item.claimedBy ?? null;
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: item.id,
        conflictClass: 'intent',
        execute: (ctx) => {
          const freshItem = ctx.freshSnapshot?.workItems.find((w) => w.id === item.id);
          return claimWayfinderTicketApi(phytoryWorkspaceId, item.id, freshSessionId, {
            expectedEtag: freshItem?.etag ?? item.etag,
          });
        },
        reverifyOnConflict: (freshSnapshot) => {
          const freshItem = freshSnapshot.workItems.find((w) => w.id === item.id);
          if (!freshItem) {
            return { retry: false, notice: `决策票 ${item.id} 已不存在，已刷新画布` };
          }
          if (freshItem.state !== 'open') {
            return { retry: false, notice: `决策票 ${item.id} 状态已变为 ${freshItem.state}，无需重复认领` };
          }
          if ((freshItem.claimedBy ?? null) !== expectedHolder) {
            return { retry: false, notice: `决策票 ${item.id} 已被 ${freshItem.claimedBy ?? '其他会话'} 认领，已取消重试` };
          }
          return { retry: true };
        },
      });
      if (outcome.ok) {
        notify('success', copy.notifyClaimed(freshSessionId, item.id));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDispatchResearch = async () => {
    if (!phytoryWorkspaceId || readOnly || dispatching) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    const expectedHolder = item.claimedBy ?? null;
    setDispatching(true);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: item.id,
        conflictClass: 'intent',
        execute: (ctx) => {
          const freshItem = ctx.freshSnapshot?.workItems.find((w) => w.id === item.id);
          return dispatchWayfinderResearchApi(phytoryWorkspaceId, item.id, undefined, {
            expectedEtag: freshItem?.etag ?? item.etag,
          });
        },
        reverifyOnConflict: (freshSnapshot) => {
          const freshItem = freshSnapshot.workItems.find((w) => w.id === item.id);
          if (!freshItem) {
            return { retry: false, notice: `调研决策票 ${item.id} 已不存在，已刷新画布` };
          }
          if (freshItem.state !== 'open') {
            return { retry: false, notice: `调研决策票 ${item.id} 已处于 ${freshItem.state} 状态，已同步画布` };
          }
          if ((freshItem.claimedBy ?? null) !== expectedHolder) {
            return { retry: false, notice: `调研决策票 ${item.id} 已被 ${freshItem.claimedBy ?? '其他执行者'} 接管，已取消重试` };
          }
          return { retry: true };
        },
      });
      if (!outcome.ok) return;
      notify('info', copy.notifyDispatched(item.title));

      // Poll snapshot briefly so UI reflects auto-resolution promptly even without SSE;
      // abort automatically if bindingEpoch changes.
      const wsId = phytoryWorkspaceId;
      let attempts = 0;
      const poll = async () => {
        attempts += 1;
        if (attempts > 25) return;
        if (!defaultWorkspaceBindingCoordinator.isBindingCurrent(capturedProjectId, wsId, capturedEpoch)) return;
        try {
          const snap = await fetchPhytorySnapshot(wsId);
          if (!defaultWorkspaceBindingCoordinator.isBindingCurrent(capturedProjectId, wsId, capturedEpoch)) return;
          defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(wsId, snap, {
            projectId: capturedProjectId,
            bindingEpoch: capturedEpoch,
          });
          const updated = snap.workItems.find((w) => w.id === item.id);
          if (updated && updated.state === 'resolved') return;
        } catch {
          return;
        }
        setTimeout(() => void poll(), 200);
      };
      setTimeout(() => void poll(), 180);
    } finally {
      setDispatching(false);
    }
  };

  const handleOpenResearch = async () => {
    if (!phytoryWorkspaceId || !item.researchPath || readOnly) return;
    try {
      const res = await openPhytoryWorkspaceFile(phytoryWorkspaceId, item.researchPath);
      notify('info', res.opened ? wfCopy.map.notifyResearchOpened(res.relativePath) : wfCopy.map.notifyResearchPath(res.absolutePath ?? res.relativePath));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  const applyProposalsForRound = async (
    key: string,
    callId: string,
    answers: ResearchQuestionAnswer[],
  ): Promise<boolean> => {
    if (readOnly) return false;
    const round = liveQa?.rounds.find((r) => r.callId === callId);
    if (!round || !phytoryWorkspaceId) return true;
    const adopted = collectAdoptedDomainProposals(round.questions, answers);
    if (adopted.length === 0) return true;

    let nextReceipts = [...activeReceipts];
    for (const proposal of adopted) {
      try {
        const res = await applyDomainDocProposalApi(phytoryWorkspaceId, proposal, {
          nodeId,
          sessionId: liveQa?.sessionId,
        });
        nextReceipts = mergeDomainReceipts(nextReceipts, [res.receipt]);
        updateNodeData(nodeId, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);
      } catch (error) {
        if (error instanceof DomainDocConflictError) {
          updateNodeData(
            nodeId,
            {
              domainDocReceipts: nextReceipts,
              domainDocConflict: {
                proposal,
                conflicts: error.conflicts,
                requiresAuthorization: error.requiresAuthorization,
                roundKey: key,
                callId,
                message: error.message,
              },
            },
            false,
          );
          notify('error', error.message);
          return false;
        }
        throw error;
      }
    }
    return true;
  };

  const handleSubmitQa = async (key: string, callId: string, answers: ResearchQuestionAnswer[]) => {
    if (readOnly) return;
    const ok = await applyProposalsForRound(key, callId, answers);
    if (!ok) return;
    await answerLiveSessionQuestion(nodeId, key, callId, answers);
  };

  const handleAuthorizeConflict = async (mode: 'authorizeRevision' | 'authorizeSupersede') => {
    if (!phytoryWorkspaceId || !domainDocConflict || readOnly) return;
    const res = await applyDomainDocProposalApi(phytoryWorkspaceId, domainDocConflict.proposal, {
      ...(mode === 'authorizeRevision' ? { authorizeRevision: true } : { authorizeSupersede: true }),
      nodeId,
      sessionId: liveQa?.sessionId,
    });
    const nextReceipts = mergeDomainReceipts(activeReceipts, [res.receipt]);
    updateNodeData(nodeId, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);
    notify('success', copy.notifyAuthorized(res.receipt.summary));
  };

  const handleUndoReceipt = async (receiptId: string) => {
    if (!phytoryWorkspaceId || readOnly) return;
    await undoDomainDocReceiptApi(phytoryWorkspaceId, receiptId);
    updateNodeData(nodeId, { domainDocReceipts: markDomainReceiptUndone(activeReceipts, receiptId) }, false);
    notify('info', copy.notifyUndone);
  };

  return (
    <div className="wb-wf-decision-controls nodrag nopan" data-decision-controls={item.id}>
      <div className="wb-wf-decision-badges">
        <span
          className={`wb-wf-type-badge wb-wf-type-badge--${decisionType}`}
          data-decision-type={decisionType}
          data-decision-exec-mode={executionMode}
        >
          {wfCopy.decisionTypeBadge[decisionType]} · {executionMode === 'afk' ? copy.execAfk : copy.execFresh}
        </span>
        {item.state === 'open' && !readOnly ? (
          isSubagentEligible ? (
            <button
              type="button"
              className="wb-work-mini-btn wb-wf-dispatch-btn"
              data-decision-dispatch-research={item.id}
              disabled={dispatching}
              onClick={(event) => {
                event.stopPropagation();
                void handleDispatchResearch();
              }}
            >
              {dispatching ? copy.dispatching : copy.dispatchBtn}
            </button>
          ) : !item.claimedBy ? (
            <button
              type="button"
              className="wb-work-mini-btn wb-wf-claim-fresh-btn"
              data-decision-claim-fresh={item.id}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void handleClaimFreshSession();
              }}
            >
              {busy ? copy.claiming : copy.claimFreshBtn}
            </button>
          ) : null
        ) : null}
      </div>

      {item.researchPath ? (
        <div className="wb-wf-research-chip" data-decision-research-path={item.researchPath}>
          <span>{copy.researchReportPrefix}<code>{item.researchPath.replace(/^\.phytory\/work\//, '')}</code></span>
          {!readOnly ? (
            <button
              type="button"
              className="wb-work-pin-btn"
              data-decision-open-research={item.id}
              onClick={(event) => {
                event.stopPropagation();
                void handleOpenResearch();
              }}
            >
              {copy.openReportBtn}
            </button>
          ) : null}
        </div>
      ) : null}

      {liveQa && liveQa.rounds.length > 0 ? (
        <InlineSessionQaCard
          nodeId={nodeId}
          rounds={liveQa.rounds}
          readOnly={readOnly}
          onSubmitAnswer={handleSubmitQa}
          onCancelQuestion={(key, callId) => (readOnly ? Promise.resolve() : cancelLiveSessionQuestion(nodeId, key, callId))}
        />
      ) : null}

      <DomainModelReceiptStrip
        nodeId={nodeId}
        workspaceId={phytoryWorkspaceId}
        receipts={activeReceipts}
        conflict={domainDocConflict}
        readOnly={readOnly}
        onUndoReceipt={handleUndoReceipt}
        onAuthorizeConflict={handleAuthorizeConflict}
        onDismissConflict={() => {
          if (!readOnly) updateNodeData(nodeId, { domainDocConflict: null }, false);
        }}
      />
    </div>
  );
}
