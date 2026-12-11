import { useEffect, useMemo, useState } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import type { WorkbenchNode } from '../../lib/model.ts';
import { resolveNodeActionCapabilities } from '../../lib/node-action-policy.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { isImeComposing } from '../../lib/a11y.ts';
import { emitOpenDrawer } from '../../lib/host-environment-port.ts';
import { Icon } from '../icons.tsx';
import { FRAME_COLORS, frameColorClass } from '../node-meta.ts';
import type { WorkbenchCardProps } from '../types.ts';
import { SpecRegionHeader, SpecRegionWorkflowPanel } from '../PhytorySpecTicketsPanel.tsx';
import { WayfinderBottomPanels, WayfinderOverviewHeader } from '../WayfinderMapPanels.tsx';

export function FrameNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const record = useWorkbench((state) => state.record);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const storeReadOnly = useWorkbench((state) => state.readOnly);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const projectId = useWorkbench((state) => (state.source === 'project' ? state.projectId : null));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.question);
  const [specQuizOpen, setSpecQuizOpen] = useState(false);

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
    }),
    [syntheticNode, storeReadOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId],
  );
  const canMutate = capabilities.canMutateNode;
  const region = data.phytoryRegion;
  const isTruthProjectedRegion = Boolean(region || data.phytoryRegionId);
  const canInlineEditTitle = capabilities.canEditFrameTitle && !isTruthProjectedRegion;

  useEffect(() => {
    if (!editing) setDraft(data.question);
  }, [data.question, editing]);

  useEffect(() => {
    if (!canInlineEditTitle && editing) {
      setEditing(false);
    }
  }, [canInlineEditTitle, editing]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onStartRename = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId?: string }>).detail;
      if (detail?.nodeId === id && tier === 'work' && canInlineEditTitle) {
        setDraft(data.question);
        setEditing(true);
      }
    };
    window.addEventListener('wb-start-node-rename', onStartRename);
    return () => window.removeEventListener('wb-start-node-rename', onStartRename);
  }, [id, tier, canInlineEditTitle, data.question]);

  const commit = () => {
    setEditing(false);
    if (!canInlineEditTitle) return;
    if (draft !== data.question) updateNodeData(id, { question: draft }, true);
  };

  const isEditingTitle = editing && tier === 'work' && canInlineEditTitle;
  const regionLabel = region
    ? (region.kind === 'effort'
      ? '探索地图'
      : region.kind === 'spec'
        ? '规格'
        : region.kind === 'triage'
          ? '接诊单'
          : '故障诊断环')
    : null;

  return (
    <div
      className={[
        'wb-frame',
        frameColorClass(data.frameColor),
        `wb-frame--${tier}`,
        region ? `wb-frame--region wb-frame--region-${region.kind}` : '',
        selected ? 'is-selected' : '',
      ].filter(Boolean).join(' ')}
      data-workbench-node-id={id}
      data-node-kind="frame"
      data-node-tier={tier}
      data-frame-node=""
      data-frame-color={data.frameColor}
      data-phytory-region-kind={region?.kind ?? undefined}
      data-phytory-region-slug={region?.slug ?? undefined}
      role="group"
      tabIndex={0}
      aria-label={`区域：${data.question || '未命名区域'}`}
      aria-current={selected ? 'true' : undefined}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          useWorkbench.getState().select(id);
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault();
          event.stopPropagation();
          if (!capabilities.canDelete) return;
          const state = useWorkbench.getState();
          if (state.selectedIds.includes(id)) state.deleteSelection();
          else deleteNodes([id]);
        }
      }}
    >
      {region ? (
        <>
          <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
          <Handle type="source" position={Position.Right} id="out" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
        </>
      ) : null}
      <NodeResizer
        isVisible={selected && tier === 'work' && capabilities.canResize}
        minWidth={280}
        minHeight={180}
        onResizeStart={record}
        lineClassName="wb-resize-line"
        handleClassName="wb-resize-handle"
      />
      <div className="wb-frame-head drag-handle">
        {isEditingTitle ? (
          <input
            className="wb-frame-input nodrag"
            value={draft}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === 'Enter') commit();
              if (event.key === 'Escape') {
                setDraft(data.question);
                setEditing(false);
              }
            }}
          />
        ) : (
          <span
            className={`wb-frame-title${canInlineEditTitle && tier === 'work' ? ' is-editable' : ''}${isTruthProjectedRegion ? ' is-truth-projected' : ''}`}
            data-frame-title=""
            data-frame-title-editable={canInlineEditTitle && tier === 'work' ? 'true' : 'false'}
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (tier === 'work' && canInlineEditTitle) {
                setEditing(true);
              } else if (tier === 'work' && isTruthProjectedRegion) {
                const state = useWorkbench.getState();
                state.select(id);
                state.notify('info', '工作项区域标题由本地真源驱动，请在右侧抽屉中编辑回写真源。');
                emitOpenDrawer({ nodeId: id, tab: 'content' });
              } else {
                useWorkbench.getState().focusNode(id);
              }
            }}
            title={tier === 'work'
              ? (isTruthProjectedRegion
                ? '工作项区域标题由本地真源驱动，请在右侧抽屉编辑回写'
                : (canInlineEditTitle ? '双击编辑区域名' : '双击适配该区域视野'))
              : '双击适配该区域视野'}
          >
            <Icon name="frame" size={14} className="wb-frame-icon" />
            {regionLabel ? <span className={`wb-frame-region-badge wb-frame-region-badge--${region?.kind}`}>{regionLabel}</span> : null}
            <span className="wb-frame-title-text">{data.question || '未命名区域'}</span>
          </span>
        )}
        {tier === 'work' && canMutate ? (
          <button
            type="button"
            className="wb-icon-btn nodrag"
            aria-pressed={data.frameCarry}
            aria-label={data.frameCarry ? '拖动区域时携带内部节点' : '拖动区域时不携带内部节点'}
            title={data.frameCarry ? '拖动时携带内部节点' : '拖动时只移动区域'}
            onClick={(event) => {
              event.stopPropagation();
              if (!canMutate) return;
              updateNodeData(id, { frameCarry: !data.frameCarry }, true);
            }}
          >
            <Icon name={data.frameCarry ? 'link' : 'link-off'} />
          </button>
        ) : null}
        {selected && tier === 'work' && canMutate ? (
          <span className="wb-frame-palette nodrag">
            {Object.entries(FRAME_COLORS).map(([color, meta]) => (
              <button
                key={color}
                type="button"
                className={`wb-swatch${data.frameColor === color ? ' is-active' : ''}`}
                style={{ background: meta.dot }}
                aria-label={`区域颜色：${meta.label}`}
                title={`区域颜色：${meta.label}`}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!canMutate) return;
                  updateNodeData(id, { frameColor: color }, true);
                }}
              />
            ))}
          </span>
        ) : null}
        {selected && tier === 'work' && capabilities.canDelete ? (
          <button
            type="button"
            className="wb-icon-btn wb-icon-btn--danger nodrag"
            aria-label="删除区域"
            title="删除区域"
            onClick={(event) => {
              event.stopPropagation();
              if (!capabilities.canDelete) return;
              deleteNodes([id]);
            }}
          >
            <Icon name="trash" />
          </button>
        ) : null}
      </div>
      {region && region.kind === 'effort' ? (
        <WayfinderOverviewHeader region={region} tier={tier} readOnly={!canMutate} />
      ) : region && region.kind === 'spec' ? (
        <SpecRegionHeader
          region={region}
          tier={tier}
          quizOpen={specQuizOpen}
          onToggleQuiz={() => setSpecQuizOpen((prev) => !prev)}
          readOnly={!canMutate}
        />
      ) : region && tier === 'work' ? (
        <div className="wb-frame-region-strip nodrag" data-phytory-region-strip={region.kind}>
          <div className="wb-frame-region-summary">
            <span className="wb-work-chip wb-work-chip--neutral">共 {region.totalCount} 项</span>
            <span className="wb-work-chip wb-work-chip--frontier">活跃 {region.frontierCount}</span>
            {region.kind === 'triage' && canMutate ? (
              <button
                type="button"
                className="wb-triage-btn wb-triage-btn--amber nodrag nopan"
                data-triage-region-create=""
                onClick={(event) => {
                  event.stopPropagation();
                  if (!canMutate) return;
                  useWorkbench.getState().openTriageCreatePrompt();
                }}
              >
                + 新建接诊单
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {region && region.kind === 'spec' && tier === 'work' ? (
        <SpecRegionWorkflowPanel
          region={region}
          quizOpen={specQuizOpen}
          onCloseQuiz={() => setSpecQuizOpen(false)}
          readOnly={!canMutate}
        />
      ) : null}
      <div className="wb-frame-body" />
      {region && region.kind === 'effort' && tier === 'work' ? (
        <WayfinderBottomPanels region={region} readOnly={!canMutate} />
      ) : null}
      <div className="wb-frame-grip wb-frame-grip--bottom drag-handle" />
      <div className="wb-frame-grip wb-frame-grip--left drag-handle" />
      <div className="wb-frame-grip wb-frame-grip--right drag-handle" />
    </div>
  );
}
