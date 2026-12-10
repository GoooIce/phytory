import { isFrameNode } from '../lib/graph.ts';
import { useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';

export function SelectionToolbar({ onFanIn }: { onFanIn?: () => void }) {
  const readOnly = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const selectedIds = useWorkbench((state) => state.selectedIds);
  const nodes = useWorkbench((state) => state.nodes);
  const alignNodes = useWorkbench((state) => state.alignNodes);
  const wrapNodesInFrame = useWorkbench((state) => state.wrapNodesInFrame);
  const duplicateNodes = useWorkbench((state) => state.duplicateNodes);
  const setArchived = useWorkbench((state) => state.setArchived);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const clearSelection = useWorkbench((state) => state.clearSelection);

  if (readOnly || selectedIds.length < 2) return null;
  const selected = nodes.filter((node) => selectedIds.includes(node.id));
  const nonFrameSelectedIds = selected.filter((node) => !isFrameNode(node)).map((node) => node.id);
  const tokens = selected.reduce((sum, node) => sum + node.data.tokenCount, 0);

  const button = (label: string, icon: Parameters<typeof Icon>[0]['name'], run: () => void, danger = false, dataAttr?: Record<string, string>) => (
    <button
      type="button"
      className={`wb-toolbar-btn${danger ? ' wb-toolbar-btn--danger' : ''}`}
      title={label}
      aria-label={label}
      {...dataAttr}
      onClick={(event) => {
        event.stopPropagation();
        run();
      }}
    >
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  );

  return (
    <div
      className="wb-selection-toolbar"
      role="toolbar"
      aria-label="多选操作"
      data-selection-toolbar=""
      data-selection-count={selectedIds.length}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span className="wb-selection-count">
        已选 {selectedIds.length} 个节点
        <span className="wb-selection-tokens">{tokens} tok</span>
      </span>
      <span className="wb-toolbar-sep" aria-hidden="true" />
      {onFanIn ? button('合并提问', 'spark', onFanIn, false, { 'data-selection-fan-in': '' }) : null}
      {nonFrameSelectedIds.length >= 2
        ? button('框选为区域', 'frame', () => { wrapNodesInFrame(nonFrameSelectedIds); }, false, { 'data-selection-wrap-frame': '' })
        : null}
      {button('对齐', 'layout', () => alignNodes(selectedIds))}
      {button('复制', 'copy', () => duplicateNodes(selectedIds))}
      {button('归档', 'archive', () => setArchived(selectedIds, true))}
      {button('删除', 'trash', () => deleteNodes(selectedIds), true)}
      <button
        type="button"
        className="wb-icon-btn"
        title="清除选择"
        aria-label="清除选择"
        onClick={(event) => {
          event.stopPropagation();
          clearSelection();
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
