import { writeClipboardText } from '../lib/browser-compat.ts';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useWorkbench } from '../store.ts';
import type { CanvasComposerEntry } from './canvas-draft-actions.tsx';
import { Icon } from './icons.tsx';
import { openBranchDraft } from '../lib/canvas-branch-references.ts';
import { openDshSession } from '../lib/host-bridge.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { isWorkItemProjectionNode } from '../lib/phytory-projection.ts';
import {
  createLearningTrackApi,
  isLearningTrackCanvasNode,
  linkLearningTrackProvenanceEdge,
  upsertLearningTrackCanvasNode,
} from '../lib/phytory-teach-client.ts';

const MENU_WIDTH = 220;
const MENU_HEIGHT = 340;

export function NodeContextMenu({
  onCompose,
  onNewNode,
  onNewNote,
  onImportAt,
  onOpenDrawer,
}: {
  onCompose: (entry?: CanvasComposerEntry) => void;
  onNewNode?: (pos?: { x: number; y: number }) => void;
  onNewNote?: (pos?: { x: number; y: number }) => void;
  onImportAt?: (pos?: { x: number; y: number }) => void;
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
  const autoLayoutGraph = useWorkbench((state) => state.autoLayoutGraph);
  const requestFit = useWorkbench((state) => state.requestFit);
  const clearSelection = useWorkbench((state) => state.clearSelection);
  const ref = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  const node = menu?.nodeId === null || menu?.nodeId === undefined
    ? undefined
    : nodes.find((candidate) => candidate.id === menu.nodeId);

  useLayoutEffect(() => {
    if (menu === null) return;
    const canvas = ref.current?.parentElement;
    const width = canvas?.clientWidth ?? window.innerWidth;
    const height = canvas?.clientHeight ?? window.innerHeight;
    setPosition({
      left: Math.max(8, Math.min(menu.x, width - (ref.current?.offsetWidth ?? MENU_WIDTH) - 8)),
      top: Math.max(8, Math.min(menu.y, height - (ref.current?.offsetHeight ?? MENU_HEIGHT) - 8)),
    });
  }, [menu]);

  useEffect(() => {
    if (menu === null) return;
    firstRef.current?.focus();
    const onPointerDown = (event: MouseEvent) => {
      const menuElement = ref.current;
      if (menuElement === null) return;
      if (!event.composedPath().includes(menuElement)) closeWithFocus();
    };
    document.addEventListener('mousedown', onPointerDown, true);
    return () => document.removeEventListener('mousedown', onPointerDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu]);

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

  if (menu === null) return null;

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

  const sessionId = node?.data.canvasExecution?.sessionId
    ?? node?.data.importSessionId
    ?? node?.data.researchSessionId
    ?? (node?.data as { dshSessionId?: string } | undefined)?.dshSessionId;

  return (
    <div
      ref={ref}
      className="wb-menu"
      role="menu"
      aria-label={node === undefined ? '画布菜单' : '节点菜单'}
      data-node-context-menu=""
      style={{ left: position.left, top: position.top }}
      onKeyDown={onMenuKeyDown}
    >
      {node === undefined ? (
        <>
          <button
            ref={firstRef}
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-workbench-menu-research=""
            onClick={run(() => {
              if (onNewNode) onNewNode();
              else onCompose();
            }, false)}
          >
            <Icon name="spark" /><span>新建对话节点</span>
          </button>
          {onNewNote ? (
            <button type="button" role="menuitem" className="wb-menu-item" data-workbench-menu-note="" onClick={run(() => onNewNote(), false)}>
              <Icon name="sticky" /><span>新建便签</span>
            </button>
          ) : null}
          {onImportAt ? (
            <button type="button" role="menuitem" className="wb-menu-item" data-workbench-menu-import="" onClick={run(() => onImportAt(), false)}>
              <Icon name="paperclip" /><span>导入文件或文件夹…</span>
            </button>
          ) : null}
          <div className="wb-menu-sep" role="separator" />
          <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => autoLayoutGraph(), false)}>
            <Icon name="layout" /><span>整理横向布局</span>
          </button>
          <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => requestFit(), false)}>
            <Icon name="fit" /><span>适应视图</span>
          </button>
          <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => clearSelection(), false)}>
            <Icon name="close" /><span>清除选择</span>
          </button>
        </>
      ) : (
        <>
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
          {node.data.kind !== 'frame' && !node.data.archived && !isLearningTrackCanvasNode(node) ? (
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-workbench-menu-teach=""
              onClick={run(() => {
                const wb = useWorkbench.getState();
                const wsId = wb.phytoryWorkspaceId
                  ?? node.data.questionDraft?.workspaceId
                  ?? (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [node.id], wb.nodes) : undefined)
                  ?? null;
                if (!wsId) {
                  wb.openWorkspaceInitPrompt({
                    command: 'teach',
                    reason: '状态化学习工作区需要落盘到当前工作区的 .phytory/artifacts/learning/ 目录，请先绑定或初始化本地工作区。',
                    pendingText: `/teach ${node.data.summary || node.data.question || ''}`.trim(),
                    sourceNodeId: node.id,
                  });
                  return;
                }
                const title = (node.data.summary || node.data.question || node.data.topic || '专题概念学习').trim().slice(0, 42);
                const sourceContext = `${node.data.question ?? ''}\n${node.data.response ?? ''}`.trim().slice(0, 600);
                void createLearningTrackApi({
                  workspaceId: wsId,
                  title,
                  mission: `围绕「${title}」按最近发展区逐步学懂核心概念，局部词表与根目录 GLOSSARY.md 保持隔离。`,
                  sourceNodeId: node.id,
                  sourceContext,
                }).then((res) => {
                  useWorkbench.setState((state) => {
                    const nextNodes = upsertLearningTrackCanvasNode(state.nodes, res.track, node);
                    const nextEdges = linkLearningTrackProvenanceEdge(state.edges, node.id, res.track.nodeId);
                    return {
                      nodes: nextNodes,
                      edges: nextEdges,
                      selectedId: res.track.nodeId,
                      selectedIds: [res.track.nodeId],
                      dirty: true,
                      revision: state.revision + 1,
                    };
                  });
                  window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: res.track.nodeId, tab: 'teach' } }));
                  wb.notify('success', `已从当前节点派生状态化学习工作区「${res.track.title}」（非阻塞）。`);
                }).catch((error) => {
                  wb.notify('error', error instanceof Error ? error.message : String(error));
                });
              }, false)}
            >
              <Icon name="book" /><span>发起学习工作区（/teach）</span>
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
              <Icon name="link" /><span>在 dsh 会话中打开</span>
            </button>
          ) : null}
          <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => focusNode(node.id))}>
            <Icon name="fit" /><span>居中聚焦</span>
          </button>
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
        </>
      )}
    </div>
  );
}
