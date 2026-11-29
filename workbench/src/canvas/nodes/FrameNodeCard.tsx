import { useEffect, useState } from 'react';
import { NodeResizer } from '@xyflow/react';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { Icon } from '../icons.tsx';
import { FRAME_COLORS, frameColorClass } from '../node-meta.ts';
import type { WorkbenchCardProps } from '../types.ts';

export function FrameNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const record = useWorkbench((state) => state.record);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.question);

  useEffect(() => {
    if (!editing) setDraft(data.question);
  }, [data.question, editing]);

  const commit = () => {
    setEditing(false);
    if (draft !== data.question) updateNodeData(id, { question: draft }, true);
  };

  const isEditingTitle = editing && tier === 'work';
  const region = data.phytoryRegion;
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
          const state = useWorkbench.getState();
          if (state.selectedIds.includes(id)) state.deleteSelection();
          else deleteNodes([id]);
        }
      }}
    >
      <NodeResizer
        isVisible={selected && tier === 'work'}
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
              if (event.key === 'Enter') commit();
              if (event.key === 'Escape') {
                setDraft(data.question);
                setEditing(false);
              }
            }}
          />
        ) : (
          <span
            className="wb-frame-title"
            data-frame-title=""
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (tier === 'work') {
                setEditing(true);
              } else {
                useWorkbench.getState().focusNode(id);
              }
            }}
            title={tier === 'work' ? '双击编辑区域名' : '双击适配该区域视野'}
          >
            <Icon name="frame" size={14} className="wb-frame-icon" />
            {regionLabel ? <span className={`wb-frame-region-badge wb-frame-region-badge--${region?.kind}`}>{regionLabel}</span> : null}
            <span className="wb-frame-title-text">{data.question || '未命名区域'}</span>
          </span>
        )}
        {tier === 'work' ? (
          <button
            type="button"
            className="wb-icon-btn nodrag"
            aria-pressed={data.frameCarry}
            aria-label={data.frameCarry ? '拖动区域时携带内部节点' : '拖动区域时不携带内部节点'}
            title={data.frameCarry ? '拖动时携带内部节点' : '拖动时只移动区域'}
            onClick={(event) => {
              event.stopPropagation();
              updateNodeData(id, { frameCarry: !data.frameCarry }, true);
            }}
          >
            <Icon name={data.frameCarry ? 'link' : 'link-off'} />
          </button>
        ) : null}
        {selected && tier === 'work' ? (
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
                  updateNodeData(id, { frameColor: color }, true);
                }}
              />
            ))}
          </span>
        ) : null}
        {selected && tier === 'work' ? (
          <button
            type="button"
            className="wb-icon-btn wb-icon-btn--danger nodrag"
            aria-label="删除区域"
            title="删除区域"
            onClick={(event) => {
              event.stopPropagation();
              deleteNodes([id]);
            }}
          >
            <Icon name="trash" />
          </button>
        ) : null}
      </div>
      {region && tier === 'work' ? (
        <div className="wb-frame-region-strip nodrag" data-phytory-region-strip={region.kind}>
          <div className="wb-frame-region-summary">
            {region.kind === 'effort' ? (
              <>
                {region.destination ? <span><strong>目标：</strong>{region.destination}</span> : null}
                <span className="wb-work-chip wb-work-chip--neutral">已决 {region.resolvedCount}/{region.totalCount}</span>
                <span className="wb-work-chip wb-work-chip--frontier">前沿 {region.frontierCount}</span>
              </>
            ) : region.kind === 'spec' ? (
              <>
                <span className="wb-work-chip wb-work-chip--done">{region.specState ?? 'draft'}</span>
                {region.verificationSeam ? <span><strong>验证接缝：</strong>{region.verificationSeam}</span> : null}
                <span className="wb-work-chip wb-work-chip--neutral">完成 {region.resolvedCount}/{region.totalCount}</span>
                <span className="wb-work-chip wb-work-chip--frontier">前沿 {region.frontierCount}</span>
              </>
            ) : (
              <>
                <span className="wb-work-chip wb-work-chip--neutral">共 {region.totalCount} 项</span>
                <span className="wb-work-chip wb-work-chip--frontier">活跃 {region.frontierCount}</span>
                {region.kind === 'triage' ? (
                  <button
                    type="button"
                    className="wb-triage-btn wb-triage-btn--amber nodrag nopan"
                    data-triage-region-create=""
                    onClick={(event) => {
                      event.stopPropagation();
                      useWorkbench.getState().openTriageCreatePrompt();
                    }}
                  >
                    + 新建接诊单
                  </button>
                ) : null}
              </>
            )}
          </div>
          {region.kind === 'effort' && (region.fogItems.length > 0 || region.outOfScopeItems.length > 0) ? (
            <div className="wb-frame-region-panels">
              <details className="wb-frame-fog-panel" open={region.fogItems.length > 0}>
                <summary>迷雾区（{region.fogItems.length}）</summary>
                <ul>
                  {region.fogItems.map(item => <li key={item.id}>{item.text}</li>)}
                </ul>
              </details>
              {region.outOfScopeItems.length > 0 ? (
                <details className="wb-frame-fog-panel wb-frame-fog-panel--oos">
                  <summary>超出范围（{region.outOfScopeItems.length}）</summary>
                  <ul>
                    {region.outOfScopeItems.map(item => <li key={item.id}>{item.text}</li>)}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="wb-frame-body" />
      <div className="wb-frame-grip wb-frame-grip--bottom drag-handle" />
      <div className="wb-frame-grip wb-frame-grip--left drag-handle" />
      <div className="wb-frame-grip wb-frame-grip--right drag-handle" />
    </div>
  );
}
