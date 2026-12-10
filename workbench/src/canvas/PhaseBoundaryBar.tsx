import {
  DEFAULT_MAX_SMART_ZONE,
  computeSmartZoneStatus,
  getLocalizedPhaseBoundaryOptions,
  recommendPhaseBoundaryOption,
  type PhaseBoundaryOptionId,
} from '../lib/smart-zone.ts';
import { openBranchDraft, openThoughtDraft } from '../lib/canvas-draft-store.ts';
import { dispatchSubagent } from '../lib/host-bridge.ts';
import { createHandoffPacketApi } from '../lib/phytory-handoff-client.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';

/**
 * Non-blocking 5-option Phase Boundary guidance bar (Spec #33, Ticket #37).
 *
 * Shown ONLY at a Phase Boundary (never mid-phase; zero automatic `/compact`).
 * Options strictly follow fixed priority:
 *   Continue -> Fresh (/clear) -> /handoff -> Subagent -> /compact
 */
export function PhaseBoundaryBar({
  nodeId,
  tokens = 0,
  maxSmartZone = DEFAULT_MAX_SMART_ZONE,
  visible,
  onDismiss,
  onSelectOption,
}: {
  nodeId: string;
  tokens?: number;
  maxSmartZone?: number;
  visible: boolean;
  onDismiss?: () => void;
  onSelectOption?: (option: PhaseBoundaryOptionId) => void;
}) {
  const locale = useWorkbench((s) => s.locale);
  const copy = getCollabAndGatesCopy(locale).phaseBoundary;
  const options = getLocalizedPhaseBoundaryOptions(locale);
  const storeBlocked = useWorkbench((s) => s.readOnly || s.presentation || s.switchingProject);
  const archived = useWorkbench((s) => Boolean(s.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = storeBlocked || archived;
  const notify = useWorkbench((s) => s.notify);
  if (!visible || readOnly) return null;

  const status = computeSmartZoneStatus(tokens, maxSmartZone);
  const recommended = recommendPhaseBoundaryOption(tokens, maxSmartZone);

  const handleOption = async (optionId: PhaseBoundaryOptionId) => {
    if (readOnly) return;
    if (onSelectOption) {
      onSelectOption(optionId);
      return;
    }
    const wb = useWorkbench.getState();
    const node = wb.nodes.find((n) => n.id === nodeId);
    if (!node) return;

    if (optionId === 'continue') {
      openBranchDraft(nodeId);
      wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
      return;
    }
    if (optionId === 'fresh') {
      openThoughtDraft({
        position: {
          x: Math.round(node.position.x + 504),
          y: Math.round(node.position.y),
        },
      });
      notify('info', copy.notifyFreshOpened);
      wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
      return;
    }
    if (optionId === 'handoff') {
      const wsId = wb.phytoryWorkspaceId
        || (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [nodeId], wb.nodes) : null);
      try {
        const res = await createHandoffPacketApi({
          workspaceId: wsId,
          sourceNodeId: nodeId,
          sourceSessionId: node.data.dshSessionId ?? node.data.researchSessionId ?? null,
          title: copy.handoffTitle((node.data.question || node.data.summary || copy.handoffFallbackQuestion).slice(0, 48)),
          summary: (node.data.response || node.data.summary || node.data.question || copy.handoffFallbackSummary).slice(0, 600),
          currentState: [copy.handoffCurrentState],
          nextSteps: [copy.handoffNextStep],
          pointers: [
            { label: copy.handoffSourcePointer, ref: nodeId, kind: 'node' },
            ...(wsId ? [{ label: copy.handoffWikiPointer, ref: '.phytory/wiki/index.md', kind: 'wiki' as const }] : []),
          ],
          suggestedSkills: [{ skill: 'ask-phytory', reason: copy.handoffSkillReason }],
        });
        wb.updateNodeData(nodeId, {
          handoffPacket: res.packet,
          handoffMarkdown: res.markdown,
          phaseBoundaryDismissed: true,
        }, false);
        notify('success', copy.notifyHandoffCreated(res.relativePath ?? res.exportPath ?? ''));
        return;
      } catch {
        const nextId = openBranchDraft(nodeId);
        if (nextId) {
          const nextNode = useWorkbench.getState().nodes.find((n) => n.id === nextId);
          if (nextNode?.data.questionDraft) {
            wb.updateNodeData(nextId, {
              question: copy.handoffDraftText,
              questionDraft: {
                ...nextNode.data.questionDraft,
                question: copy.handoffDraftText,
                branchDraftText: copy.handoffDraftText,
              },
            }, false);
          }
        }
        notify('info', copy.notifyHandoffDraftPrefilled);
        wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
        return;
      }
    }
    if (optionId === 'subagent') {
      try {
        const dispatched = await dispatchSubagent({
          lane: 'foreground',
          parentSessionId: node.data.dshSessionId,
          prompt: copy.subagentPrompt(nodeId),
        });
        notify('success', copy.notifySubagentDispatched(dispatched.job.id, dispatched.job.status));
      } catch (error) {
        notify('info', error instanceof Error ? error.message : copy.notifySubagentUnavailable);
      }
      wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
      return;
    }
    if (optionId === 'compact') {
      const nextId = openBranchDraft(nodeId);
      if (nextId) {
        const nextNode = useWorkbench.getState().nodes.find((n) => n.id === nextId);
        if (nextNode?.data.questionDraft) {
          wb.updateNodeData(nextId, {
            question: '/compact',
            questionDraft: {
              ...nextNode.data.questionDraft,
              question: '/compact',
              branchDraftText: '/compact',
            },
          }, false);
        }
      }
      notify('info', copy.notifyCompactPrefilled);
      wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
    }
  };

  return (
    <aside
      className={`wb-phase-boundary-bar is-${status} nodrag nopan`}
      aria-label={copy.ariaLabel}
      data-phase-boundary-bar={nodeId}
      data-phase-boundary-zone={status}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-phase-boundary-head">
        <strong>{copy.heading}</strong>
        <span className="wb-phase-boundary-hint">
          {status === 'over'
            ? copy.hintOver
            : status === 'warn'
              ? copy.hintWarn
              : copy.hintNormal}
        </span>
        <button
          type="button"
          className="wb-link-btn"
          data-phase-boundary-dismiss={nodeId}
          onClick={() => {
            if (readOnly) return;
            if (onDismiss) onDismiss();
            else useWorkbench.getState().updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
          }}
        >
          {copy.collapseBtn}
        </button>
      </div>
      <div className="wb-phase-boundary-options" role="group" aria-label={copy.optionsGroupAriaLabel}>
        {status === 'over' ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-phase-option-btn is-recommended"
            data-phase-output-citation={nodeId}
            title={copy.outputCitationTitle}
            onClick={() => {
              if (readOnly) return;
              openBranchDraft(nodeId, { contextPassMode: 'output-citation' });
              useWorkbench.getState().updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
              notify('info', copy.notifyOutputCitation);
            }}
          >
            {copy.outputCitationBtn}
          </button>
        ) : null}
        {options.map((opt) => {
          const isRec = opt.id === recommended;
          return (
            <button
              key={opt.id}
              type="button"
              className={`wb-toolbar-btn wb-phase-option-btn${isRec ? ' wb-toolbar-btn--primary is-recommended' : ''}`}
              data-phase-option={opt.id}
              data-phase-priority={opt.priority}
              data-phase-recommended={isRec ? 'true' : undefined}
              title={opt.description}
              onClick={() => void handleOption(opt.id)}
            >
              {opt.shortLabel}
            </button>
          );
        })}
      </div>
    </aside>
  );
}
