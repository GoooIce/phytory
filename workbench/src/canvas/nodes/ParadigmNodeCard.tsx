import { NodePorts } from '../NodePorts.tsx';
import { useEffect, useMemo, useState } from 'react';
import type { WorkbenchNode } from '../../lib/model.ts';
import { resolveNodeActionCapabilities } from '../../lib/node-action-policy.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { isImeComposing } from '../../lib/a11y.ts';
import { Icon } from '../icons.tsx';
import { KIND_LABEL } from '../node-meta.ts';
import type { WorkbenchCardProps } from '../types.ts';
import { OverviewCardShell } from './OverviewCardShell.tsx';
import { overviewCardSummary } from '../../lib/canvas-card-layout.ts';

export function ParadigmNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const kind = data.kind === 'human' ? 'human' : 'prompt';
  const storeReadOnly = useWorkbench((state) => state.readOnly);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const projectId = useWorkbench((state) => state.projectId);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const setNodeKind = useWorkbench((state) => state.setNodeKind);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const [title, setTitle] = useState(data.question);
  const [instruction, setInstruction] = useState(data.instruction);

  const syntheticNode = useMemo<WorkbenchNode>(() => ({
    id,
    position: { x: 0, y: 0 },
    data,
  }), [id, data]);
  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(syntheticNode, {
      readOnly: storeReadOnly,
      recordPresentation,
      switchingProject,
      projectRecovery,
      tutorialActive,
      projectId,
      workspaceId: phytoryWorkspaceId,
    }),
    [syntheticNode, storeReadOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId, phytoryWorkspaceId],
  );
  const canMutate = capabilities.canMutateNode;
  const canDelete = capabilities.canDelete;

  useEffect(() => {
    setTitle(data.question);
  }, [data.question]);
  useEffect(() => {
    setInstruction(data.instruction);
  }, [data.instruction]);

  const commitTitle = () => {
    if (!canMutate) return;
    if (title !== data.question) updateNodeData(id, { question: title }, true);
  };
  const commitInstruction = () => {
    if (!canMutate) return;
    if (instruction !== data.instruction) updateNodeData(id, { instruction }, true);
  };

  const rootClass = [
    'wb-node',
    'wb-node--paradigm',
    `wb-node--${kind}`,
    `wb-node--${tier}`,
    selected ? 'is-selected' : '',
  ].filter(Boolean).join(' ');

  return (
    <div
      className={rootClass}
      data-workbench-node-id={id}
      data-node-kind={kind}
      data-node-tier={tier}
      role="group"
      tabIndex={0}
      aria-label={`${KIND_LABEL[kind]}：${title || '未命名步骤'}`}
      aria-current={selected ? 'true' : undefined}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button,input,textarea,a,.nodrag')) return;
        useWorkbench.getState().focusNode(id);
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          useWorkbench.getState().select(id);
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
          if (!canDelete) return;
          event.preventDefault();
          event.stopPropagation();
          const state = useWorkbench.getState();
          if (state.selectedIds.includes(id)) state.deleteSelection();
          else deleteNodes([id]);
        }
      }}
    >
      <NodePorts />
      {tier === 'overview' ? (
        <OverviewCardShell
          icon={kind === 'human' ? 'book' : 'layout'}
          tone={kind}
          title={title || KIND_LABEL[kind]}
          summary={overviewCardSummary(title || KIND_LABEL[kind], [instruction])}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
            <span className="wb-node-mark" data-tone={kind === 'human' ? 'note' : 'research'} aria-hidden="true">
              <Icon name={kind === 'human' ? 'book' : 'layout'} size={16} />
            </span>
            {canMutate ? (
              <span className="wb-kind-switch nodrag" role="group" aria-label="步骤类型">
                <button
                  type="button"
                  className={`wb-kind-btn${kind === 'prompt' ? ' is-active' : ''}`}
                  aria-pressed={kind === 'prompt'}
                  title="机器步骤"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!canMutate) return;
                    setNodeKind(id, 'prompt');
                  }}
                >
                  <Icon name="layout" size={13} />
                </button>
                <button
                  type="button"
                  className={`wb-kind-btn${kind === 'human' ? ' is-active' : ''}`}
                  aria-pressed={kind === 'human'}
                  title="研究者回合"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!canMutate) return;
                    setNodeKind(id, 'human');
                  }}
                >
                  <Icon name="book" size={13} />
                </button>
              </span>
            ) : null}
            <span className="wb-node-kind">{KIND_LABEL[kind]}</span>
            <span className="wb-spacer" />
            {canDelete ? (
              <button
                type="button"
                className="wb-icon-btn wb-icon-btn--danger nodrag"
                aria-label="删除节点"
                title="删除节点"
                onClick={(event) => {
                  event.stopPropagation();
                  if (!canDelete) return;
                  deleteNodes([id]);
                }}
              >
                <Icon name="close" />
              </button>
            ) : null}
          </div>
          <div className="wb-node-body">
            <input
              className="wb-paradigm-title nodrag"
              value={title}
              placeholder="步骤标题"
              aria-label="步骤标题"
              disabled={!canMutate}
              readOnly={!canMutate}
              onChange={(event) => {
                if (!canMutate) return;
                setTitle(event.target.value);
              }}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (isImeComposing(event)) return;
                  commitTitle();
                }
              }}
            />
            <textarea
              className="wb-paradigm-instruction nodrag"
              value={instruction}
              rows={kind === 'human' ? 3 : 4}
              placeholder={kind === 'human' ? '研究者的操作说明' : '机器步骤的固定 prompt'}
              aria-label={kind === 'human' ? '研究者说明' : '步骤 prompt'}
              disabled={!canMutate}
              readOnly={!canMutate}
              onChange={(event) => {
                if (!canMutate) return;
                setInstruction(event.target.value);
              }}
              onBlur={commitInstruction}
            />
          </div>
        </>
      )}
    </div>
  );
}
