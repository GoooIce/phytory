import { useRef, useState } from 'react';
import { updateCanvasProject, useWorkbench } from '../store.ts';
import { canvasViewEditMatches, canvasViewOrder, editCanvasView, savedCanvasView, uniqueCanvasViewNode, type SavedCanvasView } from '../lib/canvas-composed-view.ts';

const componentLabels: Record<string, string> = {
  summary: '摘要', table: '表格', chart: '图表', checklist: '清单', source: '引用出处', delivery_brief: '交付证据摘要', extension: '扩展块',
  criterion: '判据', quote: '原文', reading: '读数', answer: '回答',
  figure: '图形', status: '状态', preset: '研究组件',
};

export function CanvasComposedViewControls({ nodeId, view }: { nodeId: string; view: SavedCanvasView }) {
  const writable = useWorkbench(state => (state.projectId === view.projectId || view.mode === 'static') && !state.readOnly && !state.presentation && !state.switchingProject);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState('');
  if (!writable) return null;
  const items = canvasViewOrder(view);
  async function save(change: { move?: { id: string; offset: number }; hide?: true }) {
    const before = useWorkbench.getState();
    const expected = structuredClone(view);
    const current = savedCanvasView(uniqueCanvasViewNode(before.nodes, nodeId)?.data.canvasResearchView);
    if (busy.current) return;
    if (before.source !== 'project' || before.projectId !== view.projectId || before.readOnly || before.presentation
      || before.switchingProject || !current || !canvasViewEditMatches(current, expected, Boolean(change.move))) {
      setError('视图已变化，请重新选择。'); return;
    }
    busy.current = true;
    setError('');
    setSaving(true);
    try {
      const written = await updateCanvasProject(view.projectId, graph => {
        const state = useWorkbench.getState();
        if (state.source !== 'project' || state.projectId !== view.projectId || state.switchingProject || state.readOnly || state.presentation) return null;
        if (change.hide) return editCanvasView(graph, nodeId, { hidden: true }, expected);
        const current = savedCanvasView(uniqueCanvasViewNode(graph.nodes, nodeId)?.data.canvasResearchView);
        if (!current || !change.move) return null;
        const order = canvasViewOrder(current).map(item => item.id);
        const from = order.indexOf(change.move.id), to = from + change.move.offset;
        if (from < 0 || to < 0 || to >= order.length) return null;
        [order[from], order[to]] = [order[to], order[from]];
        return editCanvasView(graph, nodeId, { order }, expected);
      });
      if (!written) setError('视图已变化，请重新选择。');
      else if (change.hide && useWorkbench.getState().projectId === view.projectId) useWorkbench.getState().focusNode(view.ownerNodeId);
    } catch {
      setError('无法保存研究视图的布局。');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return <section className="wb-drawer-composed-controls nodrag nopan" data-drawer-composed-controls="" aria-label="组合视图区块顺序" onClick={event => event.stopPropagation()}>
    <h4 style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 600 }}>组合视图布局与区块顺序</h4>
    <ol aria-label="组件顺序" style={{ display: 'grid', gap: 6, paddingLeft: 18, margin: '0 0 10px' }}>
      {items.map((item, index) => <li key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ flex: 1 }}>{item.title || componentLabels[item.kind] || item.kind} {index + 1}</span>
        <button type="button" className="wb-toolbar-btn" disabled={saving || index === 0}
          data-view-move-up={item.id} onClick={() => void save({ move: { id: item.id, offset: -1 } })}>前移</button>
        <button type="button" className="wb-toolbar-btn" disabled={saving || index === items.length - 1}
          data-view-move-down={item.id} onClick={() => void save({ move: { id: item.id, offset: 1 } })}>后移</button>
      </li>)}
    </ol>
    <button type="button" className="wb-toolbar-btn" data-hide-composed-view="" disabled={saving}
      onClick={() => void save({ hide: true })}>撤下视图</button>
    {error && <p role="alert">{error}</p>}
  </section>;
}
