import {
  DEFAULT_MAX_SMART_ZONE,
  PHASE_BOUNDARY_OPTIONS,
  computeSmartZoneStatus,
  recommendPhaseBoundaryOption,
  type PhaseBoundaryOptionId,
} from '../lib/smart-zone.ts';
import { openBranchDraft, openThoughtDraft } from '../lib/canvas-branch-references.ts';
import { dispatchSubagent } from '../lib/host-bridge.ts';
import { createHandoffPacketApi } from '../lib/phytory-handoff-client.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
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
      notify('info', '已新开空白 Fresh 会话节点（/clear），只保留必要结论指针。');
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
          title: `阶段边界交接：${(node.data.question || node.data.summary || '当前会话').slice(0, 48)}`,
          summary: (node.data.response || node.data.summary || node.data.question || '阶段已收口，准备换窗续跑').slice(0, 600),
          currentState: ['阶段边界已收口'],
          nextSteps: ['在干净的 Fresh 窗口继续下一阶段'],
          pointers: [
            { label: '来源节点', ref: nodeId, kind: 'node' },
            ...(wsId ? [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' as const }] : []),
          ],
          suggestedSkills: [{ skill: 'ask-phytory', reason: '按下一阶段目标路由直达入口' }],
        });
        wb.updateNodeData(nodeId, {
          handoffPacket: res.packet,
          handoffMarkdown: res.markdown,
          phaseBoundaryDismissed: true,
        }, false);
        notify('success', `已生成脱敏交接包（${res.relativePath ?? res.exportPath}），可一键拉起 Fresh 顶层会话或导出。`);
        return;
      } catch {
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
            ? '上下文已超区，不会静默切断或自动压缩；建议切至「输出引用」或 /handoff 交接'
            : status === 'warn'
              ? '上下文接近预警线，建议新开 Fresh 会话或切至「输出引用」衔接下一阶段'
              : '阶段已收口，可按优先级选择下一阶段上下文方式'}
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
          收起
        </button>
      </div>
      <div className="wb-phase-boundary-options" role="group" aria-label="阶段边界五选一">
        {status === 'over' ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-phase-option-btn is-recommended"
            data-phase-output-citation={nodeId}
            title="新建仅引输出草稿，只带入当前节点最终输出与产物指针，隔离上游长会话"
            onClick={() => {
              if (readOnly) return;
              openBranchDraft(nodeId, { contextPassMode: 'output-citation' });
              useWorkbench.getState().updateNodeData(nodeId, { phaseBoundaryDismissed: true }, false);
              notify('info', '已新开「仅引输出」追问草稿，隔离上游长会话历史。');
            }}
          >
            输出引用
          </button>
        ) : null}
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
