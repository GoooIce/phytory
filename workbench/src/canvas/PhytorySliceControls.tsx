/**
 * Execution Slice card controls mounted inside `WorkItemNodeCard` for `item.kind === 'slice'`:
 *   - Displays `slice_pattern` badge (`vertical` | `expand` | `migrate` | `contract`)
 *   - Displays single-ticket Fresh `/implement` launch button (enabled on open unblocked slices)
 * (Spec #33, Ticket #40).
 */
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { openThoughtDraft } from '../lib/canvas-branch-references.ts';
import { buildSingleSliceImplementPrompt } from '../lib/phytory-spec-tickets-flow.ts';
import { useWorkbench } from '../store.ts';
import { SliceExecutionStatus } from './PhytoryExecutionPanel.tsx';
import { SliceReviewDeliveryPanel } from './PhytoryReviewDeliveryPanel.tsx';

const PATTERN_LABELS: Record<string, string> = {
  vertical: 'vertical · 垂直切片',
  expand: 'expand · 扩展阶段',
  migrate: 'migrate · 迁移批次',
  contract: 'contract · 收缩清理',
};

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
  const patternLabel = PATTERN_LABELS[pattern] ?? pattern;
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
      notify('success', `已为切片 ${item.id} 创建 Fresh /implement 执行入口`);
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
          可执行前沿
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
              ? '前置切片尚未结案，解除阻塞后即可启动 /implement'
              : item.state !== 'open'
                ? `当前切片状态为 ${item.state}`
                : '在新开 Fresh 顶层会话中执行 /implement'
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
