import { writeClipboardText } from '../lib/browser-compat.ts';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';
import { openBranchDraft } from '../lib/canvas-branch-references.ts';
import { openDshSession } from '../lib/host-bridge.ts';
import { isWorkItemProjectionNode } from '../lib/phytory-projection.ts';

const MENU_WIDTH = 220;
const MENU_HEIGHT = 340;

export function NodeContextMenu({
  onOpenDrawer,
}: {
  onOpenDrawer?: (nodeId: string, tab?: 'content' | 'evidence' | 'execution') => void;
}) {
  const menu = useWorkbench((state) => state.menu);
  const nodes = useWorkbench((state) => state.nodes);
  const closeMenu = useWorkbench((state) => state.closeMenu);
  const focusNode = useWorkbench((state) => state.focusNode);
  const toggleCollapse = useWorkbench((state) => state.toggleCollapse);
  const duplicateNodes = useWorkbench((state) => state.duplicateNodes);
  const setArchived = useWorkbench((state) => state.setArchived);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const openPromotionPrompt = useWorkbench((state) => state.openPromotionPrompt);
  const ref = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [overridePickerOpen, setOverridePickerOpen] = useState(false);
  const agentPreset = useWorkbench(state => state.agentPreset);
  const agentModel = useWorkbench(state => state.agentModel);
  const updateNodeData = useWorkbench(state => state.updateNodeData);

  const node = menu === null
    ? undefined
    : nodes.find((candidate) => candidate.id === menu.nodeId);
  const nodeId = node?.id ?? null;

  useLayoutEffect(() => {
    if (menu === null || nodeId === null) return;
    const canvas = ref.current?.parentElement;
    const width = canvas?.clientWidth ?? window.innerWidth;
    const height = canvas?.clientHeight ?? window.innerHeight;
    setPosition({
      left: Math.max(8, Math.min(menu.x, width - (ref.current?.offsetWidth ?? MENU_WIDTH) - 8)),
      top: Math.max(8, Math.min(menu.y, height - (ref.current?.offsetHeight ?? MENU_HEIGHT) - 8)),
    });
  }, [menu, nodeId]);

  useEffect(() => {
    if (menu === null || nodeId === null) return;
    firstRef.current?.focus();
    const onPointerDown = (event: MouseEvent) => {
      const menuElement = ref.current;
      if (menuElement === null) return;
      if (!event.composedPath().includes(menuElement)) closeWithFocus();
    };
    document.addEventListener('mousedown', onPointerDown, true);
    return () => document.removeEventListener('mousedown', onPointerDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, nodeId]);

  const focusCard = (nodeId: string | null) => {
    if (nodeId === null) return;
    window.setTimeout(() => {
      const host = document.querySelector('[data-native-workbench]');
      const target = host?.shadowRoot?.querySelector<HTMLElement>(`[data-workbench-node-id="${CSS.escape(nodeId)}"]`);
      target?.focus({ preventScroll: true });
    }, 0);
  };

  const closeWithFocus = () => {
    const nodeId = menu?.nodeId ?? null;
    closeMenu();
    focusCard(nodeId);
  };

  if (menu === null || node === undefined) return null;

  const run = (action: () => void, restoreFocus = true) => () => {
    const nodeId = menu.nodeId;
    action();
    closeMenu();
    if (restoreFocus) focusCard(nodeId);
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeWithFocus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    if (items.length === 0) return;
    const current = items.indexOf((ref.current?.getRootNode() as ShadowRoot | undefined)?.activeElement as HTMLButtonElement);
    let next = current;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowDown') next = (current + 1) % items.length;
    else next = (current - 1 + items.length) % items.length;
    items[next].focus();
  };

  const sessionId = node.data.canvasExecution?.sessionId
    ?? node.data.importSessionId
    ?? node.data.researchSessionId
    ?? (node.data as { dshSessionId?: string }).dshSessionId;

  return (
    <div
      ref={ref}
      className="wb-menu"
      role="menu"
      aria-label="节点菜单"
      data-node-context-menu=""
      style={{ left: position.left, top: position.top }}
      onKeyDown={onMenuKeyDown}
    >
      {node.data.kind !== 'frame' && !node.data.archived && node.data.canvasResearchView === undefined && (
        node.data.response
        || node.data.canvasExecution
        || node.data.canvasAnswer
        || node.data.record
        || node.data.dshTurnState === 'running'
        || node.data.dshTurnState === 'waiting'
        || node.data.kind === 'note'
        || node.data.kind === 'file'
        || node.data.kind === 'link'
      ) ? (
        <button
          ref={firstRef}
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-branch-draft=""
          onClick={run(() => {
            try { openBranchDraft(node.id); }
            catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
          }, false)}
        >
          <Icon name="spark" /><span>继续追问</span>
        </button>
      ) : null}
      {node.data.kind !== 'frame' && !node.data.archived && !isWorkItemProjectionNode(node) ? (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-promote=""
          onClick={run(() => openPromotionPrompt(node.id), false)}
        >
          <Icon name="layers" /><span>显式升格为工作项…</span>
        </button>
      ) : null}
      {onOpenDrawer ? (
        <button
          ref={node.data.kind === 'frame' || node.data.archived ? firstRef : undefined}
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-drawer=""
          onClick={run(() => onOpenDrawer(node.id, node.data.record ? 'evidence' : 'content'), false)}
        >
          <Icon name="book" /><span>在右侧查看详情</span>
        </button>
      ) : null}
      {typeof sessionId === 'string' && sessionId ? (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-open-dsh=""
          onClick={run(() => openDshSession(sessionId), false)}
        >
          <Icon name="link" /><span>在对话会话中打开</span>
        </button>
      ) : null}
      <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => focusNode(node.id))}>
        <Icon name="fit" /><span>居中聚焦</span>
      </button>
      {(node.data.kind === 'thought' || node.data.kind === 'note' || node.data.questionDraft) && (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-override-channel=""
          onClick={(event) => {
            event.stopPropagation();
            setOverridePickerOpen((prev) => !prev);
          }}
        >
          <Icon name="help" /><span>切换本节点模型/模式…</span>
        </button>
      )}
      {overridePickerOpen && (
        <div className="wb-menu-sub" style={{ padding: '8px 12px', background: 'var(--color-wash)', borderTop: '1px solid var(--color-line)', borderBottom: '1px solid var(--color-line)' }} onClick={(e) => e.stopPropagation()}>
          <div style={{ fontSize: '11px', marginBottom: 4, fontWeight: 600 }}>覆盖本节点执行通道</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: '11.5px', display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span>模式 (Preset)</span>
              <input
                type="text"
                defaultValue={node.data.dshPreset ?? agentPreset}
                id={`override-preset-${node.id}`}
                style={{ padding: '3px 6px', fontSize: '11.5px', borderRadius: 4, border: '1px solid var(--color-line-strong)' }}
              />
            </label>
            <label style={{ fontSize: '11.5px', display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span>模型 (Model)</span>
              <input
                type="text"
                defaultValue={node.data.dshModel ?? agentModel}
                id={`override-model-${node.id}`}
                style={{ padding: '3px 6px', fontSize: '11.5px', borderRadius: 4, border: '1px solid var(--color-line-strong)' }}
              />
            </label>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <button
                type="button"
                className="wb-toolbar-btn"
                style={{ flex: 1, fontSize: '11px', padding: '3px 6px' }}
                onClick={run(() => {
                  const presetEl = document.getElementById(`override-preset-${node.id}`) as HTMLInputElement | null;
                  const modelEl = document.getElementById(`override-model-${node.id}`) as HTMLInputElement | null;
                  updateNodeData(node.id, {
                    dshPreset: presetEl?.value.trim() || undefined,
                    dshModel: modelEl?.value.trim() || undefined,
                  }, true);
                })}
              >
                应用覆盖
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                style={{ fontSize: '11px', padding: '3px 6px' }}
                onClick={run(() => {
                  updateNodeData(node.id, {
                    dshPreset: undefined,
                    dshModel: undefined,
                  }, true);
                })}
              >
                恢复画布默认
              </button>
            </div>
          </div>
        </div>
      )}
      {node.data.kind !== 'frame' ? (
        <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => toggleCollapse(node.id))}>
          <Icon name={node.data.isCollapsed ? 'chevron-right' : 'chevron-down'} />
          <span>{node.data.isCollapsed ? '展开节点' : '折叠节点'}</span>
        </button>
      ) : null}
      <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => duplicateNodes([node.id]))}>
        <Icon name="copy" /><span>复制节点</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="wb-menu-item"
        onClick={run(() => {
          const text = node.data.response || node.data.question || node.data.linkUrl;
          if (text !== '') void writeClipboardText(text).catch(() => {});
        })}
      >
        <Icon name="copy-clipboard" /><span>复制内容</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="wb-menu-item"
        onClick={run(() => setArchived([node.id], !node.data.archived))}
      >
        <Icon name={node.data.archived ? 'unarchive' : 'archive'} />
        <span>{node.data.archived ? '取消归档' : '归档节点'}</span>
      </button>
      <div className="wb-menu-sep" role="separator" />
      <button type="button" role="menuitem" className="wb-menu-item wb-menu-item--danger" onClick={run(() => deleteNodes([node.id]), false)}>
        <Icon name="trash" /><span>删除节点</span>
      </button>
    </div>
  );
}
