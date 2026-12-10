/**
 * Execution Slice card controls mounted inside `WorkItemNodeCard` for `item.kind === 'slice'`:
 *   - Displays `slice_pattern` badge (`vertical` | `expand` | `migrate` | `contract`)
 *   - Displays single-ticket Fresh `/implement` launch button (enabled on open unblocked slices)
 * (Spec #33, Ticket #40).
 */
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { openThoughtDraft } from '../lib/canvas-draft-store.ts';
import { buildSingleSliceImplementPrompt } from '../lib/phytory-spec-tickets-flow.ts';
import { getSpecWorkflowCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';
import { SliceExecutionStatus } from './PhytoryExecutionPanel.tsx';
import { SliceReviewDeliveryPanel } from './PhytoryReviewDeliveryPanel.tsx';

export function PhytorySliceControls({
  nodeId,
  item,
  isBlocked,
  isFrontier,
  readOnly: readOnlyProp,
}: {
  nodeId: string;
  item: WorkItemRecord;
  isBlocked: boolean;
  isFrontier: boolean;
  readOnly?: boolean;
}) {
  const locale = useWorkbench((state) => state.locale);
  const specCopy = getSpecWorkflowCopy(locale);
  const copy = specCopy.sliceControls;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const nodeArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodeArchived);
  const phytorySnapshot = useWorkbench((state) => state.phytorySnapshot);
  const nodes = useWorkbench((state) => state.nodes);
  const addProvenanceEdge = useWorkbench((state) => state.addProvenanceEdge);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const notify = useWorkbench((state) => state.notify);

  if (item.kind !== 'slice') return null;

  const pattern = item.slicePattern || 'vertical';
  const patternLabel = specCopy.sliceControlPatternLabels[pattern] ?? pattern;
  const canLaunchImplement = !readOnly && item.state === 'open' && !isBlocked;

  const handleLaunchImplement = () => {
    if (readOnly) return;
    const selfNode = nodes.find((n) => n.id === nodeId);
    const parentSpec = (phytorySnapshot?.workItems ?? []).find(
      (w) => w.kind === 'spec' && (w.id === item.parentId || w.slug === item.parentSlug),
    ) ?? null;

    const prompt = buildSingleSliceImplementPrompt(item, parentSpec);
    try {
      const nextId = openThoughtDraft({
        position: selfNode
          ? {
              x: Math.round(selfNode.position.x + 480),
              y: Math.round(selfNode.position.y),
            }
          : undefined,
      });
      const created = useWorkbench.getState().nodes.find((n) => n.id === nextId);
      if (created?.data.questionDraft) {
        updateNodeData(
          nextId,
          {
            question: prompt,
            questionDraft: {
              ...created.data.questionDraft,
              question: prompt,
              branchDraftText: prompt,
            },
          },
          false,
        );
      }
      addProvenanceEdge(nodeId, nextId);
      notify('success', copy.notifyCreated(item.id));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="wb-slice-controls nodrag nopan" data-slice-controls={item.id}>
      <span
        className={`wb-slice-pattern-badge wb-slice-pattern-badge--${pattern}`}
        data-slice-pattern={pattern}
      >
        {patternLabel}
      </span>
      {isFrontier ? (
        <span className="wb-slice-frontier-tag" data-slice-frontier-highlight="true">
          {copy.executableFrontier}
        </span>
      ) : null}
      {!readOnly ? (
        <button
          type="button"
          className={`wb-work-mini-btn wb-slice-implement-btn${canLaunchImplement ? ' is-ready' : ''}`}
          data-slice-implement={item.id}
          disabled={!canLaunchImplement}
          title={
            isBlocked
              ? copy.blockedTitle
              : item.state !== 'open'
                ? copy.nonOpenTitle(item.state)
                : copy.readyTitle
          }
          onClick={(event) => {
            event.stopPropagation();
            handleLaunchImplement();
          }}
        >
          /implement Fresh
        </button>
      ) : null}
      <SliceExecutionStatus item={item} isBlocked={isBlocked} readOnly={readOnly} />
      <SliceReviewDeliveryPanel item={item} readOnly={readOnly} />
    </div>
  );
}
