import { useEffect, useMemo, useState } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import type { WorkbenchNode } from '../../lib/model.ts';
import { resolveNodeActionCapabilities } from '../../lib/node-action-policy.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { isImeComposing } from '../../lib/a11y.ts';
import { getCanvasCopy, localizeFrameColorLabel } from '../../lib/canvas-i18n.ts';
import { emitOpenDrawer } from '../../lib/host-environment-port.ts';
import { useIsActiveDrawerNode } from '../CanvasSemanticContexts.tsx';
import { Icon } from '../icons.tsx';
import { FRAME_COLORS, frameColorClass } from '../node-meta.ts';
import type { WorkbenchCardProps } from '../types.ts';
import { SpecRegionHeader, SpecRegionWorkflowPanel } from '../PhytorySpecTicketsPanel.tsx';
import { WayfinderBottomPanels, WayfinderOverviewHeader } from '../WayfinderMapPanels.tsx';

export function FrameNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).frame;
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
  const isInspecting = useIsActiveDrawerNode(id);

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
      ? copy.regionEffort
      : region.kind === 'spec'
        ? copy.regionSpec
        : region.kind === 'triage'
          ? copy.regionTriage
          : copy.regionDiagnostic)
    : null;
  const frameTitle = data.question || copy.untitled;

  return (
    <div
      className={[
        'wb-frame',
        frameColorClass(data.frameColor),
        `wb-frame--${tier}`,
        region ? `wb-frame--region wb-frame--region-${region.kind}` : '',
        isInspecting ? 'is-inspecting' : '',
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
      aria-label={copy.aria(frameTitle)}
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
                state.notify('info', copy.truthRegionHint);
                emitOpenDrawer({ nodeId: id, tab: 'content' });
              } else {
                useWorkbench.getState().focusNode(id);
              }
            }}
            title={tier === 'work'
              ? (isTruthProjectedRegion
                ? copy.truthRegionHint
                : (canInlineEditTitle ? copy.doubleClickEdit : copy.doubleClickFit))
              : copy.doubleClickFit}
          >
            <Icon name="frame" size={14} className="wb-frame-icon" />
            {regionLabel ? <span className={`wb-frame-region-badge wb-frame-region-badge--${region?.kind}`}>{regionLabel}</span> : null}
            <span className="wb-frame-title-text">{frameTitle}</span>
          </span>
        )}
        {isInspecting ? (
          <span className="wb-card-inspecting-badge" data-card-inspecting-badge="">
            {copy.viewing}
          </span>
        ) : null}
        {tier === 'work' && canMutate ? (
          <button
            type="button"
            className="wb-icon-btn nodrag"
            aria-pressed={data.frameCarry}
            aria-label={data.frameCarry ? copy.carryOnAria : copy.carryOffAria}
            title={data.frameCarry ? copy.carryOnTitle : copy.carryOffTitle}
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
            {Object.entries(FRAME_COLORS).map(([color, meta]) => {
              const colorLabel = localizeFrameColorLabel(color, locale);
              return (
                <button
                  key={color}
                  type="button"
                  className={`wb-swatch${data.frameColor === color ? ' is-active' : ''}`}
                  style={{ background: meta.dot }}
                  aria-label={copy.colorAria(colorLabel)}
                  title={copy.colorAria(colorLabel)}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!canMutate) return;
                    updateNodeData(id, { frameColor: color }, true);
                  }}
                />
              );
            })}
          </span>
        ) : null}
        {selected && tier === 'work' && capabilities.canDelete ? (
          <button
            type="button"
            className="wb-icon-btn wb-icon-btn--danger nodrag"
            aria-label={copy.deleteFrame}
            title={copy.deleteFrame}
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
            <span className="wb-work-chip wb-work-chip--neutral">{copy.totalItems(region.totalCount)}</span>
            <span className="wb-work-chip wb-work-chip--frontier">{copy.activeItems(region.frontierCount)}</span>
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
                {copy.newTriage}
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
