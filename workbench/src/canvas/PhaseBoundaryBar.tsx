import {
  DEFAULT_MAX_SMART_ZONE,
  PHASE_BOUNDARY_OPTIONS,
  computeSmartZoneStatus,
  recommendPhaseBoundaryOption,
  type PhaseBoundaryOptionId,
} from '../lib/smart-zone.ts';
import { openBranchDraft, openThoughtDraft } from '../lib/canvas-branch-references.ts';
import { dispatchSubagent } from '../lib/host-bridge.ts';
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
  const readOnly = useWorkbench((s) => s.readOnly);
  const notify = useWorkbench((s) => s.notify);
  if (!visible || readOnly) return null;

  const status = computeSmartZoneStatus(tokens, maxSmartZone);
  const recommended = recommendPhaseBoundaryOption(tokens, maxSmartZone);

  const handleOption = async (optionId: PhaseBoundaryOptionId) => {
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
      notify('info', '已新开空白 Fresh 会话节点（/clear），只保留必要结论指针。');
      wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
      return;
    }
    if (optionId === 'handoff') {
      const nextId = openBranchDraft(nodeId);
      if (nextId) {
        const nextNode = useWorkbench.getState().nodes.find((n) => n.id === nextId);
        if (nextNode?.data.questionDraft) {
          wb.updateNodeData(nextId, {
            question: '/handoff 生成便携交接包并准备 Fresh 顶层会话续跑',
            questionDraft: {
              ...nextNode.data.questionDraft,
              question: '/handoff 生成便携交接包并准备 Fresh 顶层会话续跑',
              branchDraftText: '/handoff 生成便携交接包并准备 Fresh 顶层会话续跑',
            },
          }, false);
        }
      }
      notify('info', '已预填 /handoff 交接草稿。');
      wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
      return;
    }
    if (optionId === 'subagent') {
      try {
        const dispatched = await dispatchSubagent({
          lane: 'foreground',
          parentSessionId: node.data.dshSessionId,
          prompt: `基于节点 ${nodeId} 的阶段结论执行独立只读核查与资料整理。`,
        });
        notify('success', `已将子代理任务 ${dispatched.job.id} 送入宿主排队器（状态：${dispatched.job.status}）。`);
      } catch (error) {
        notify('info', error instanceof Error ? error.message : '子代理排队器暂不可用，可改用 Fresh 会话推进。');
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
      notify('info', '已预填手动 /compact（阶段中途绝不自动压缩）。');
      wb.updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
    }
  };

  return (
    <aside
      className={`wb-phase-boundary-bar is-${status} nodrag nopan`}
      aria-label="阶段边界上下文引导"
      data-phase-boundary-bar={nodeId}
      data-phase-boundary-zone={status}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-phase-boundary-head">
        <strong>阶段边界引导</strong>
        <span className="wb-phase-boundary-hint">
          {status === 'over'
            ? '上下文已超区，优先换窗或 /handoff；阶段中途不会自动压缩'
            : status === 'warn'
              ? '上下文接近预警线，建议新开 Fresh 会话衔接下一阶段'
              : '阶段已收口，可按优先级选择下一阶段上下文方式'}
        </span>
        <button
          type="button"
          className="wb-link-btn"
          data-phase-boundary-dismiss={nodeId}
          onClick={() => {
            if (onDismiss) onDismiss();
            else useWorkbench.getState().updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
          }}
        >
          收起
        </button>
      </div>
      <div className="wb-phase-boundary-options" role="group" aria-label="阶段边界五选一">
        {PHASE_BOUNDARY_OPTIONS.map((opt) => {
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
