import { writeClipboardText } from '../lib/browser-compat.ts';
import { isImeComposing } from '../lib/a11y.ts';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useWorkbench, updateCanvasProject } from '../store.ts';
import { Icon } from './icons.tsx';
import {
  canvasViewOrder,
  editCanvasView,
  savedCanvasView,
} from '../lib/canvas-composed-view.ts';
import {
  openBranchDraft,
  openComparativeReplayDraft,
  setNodeRejectedExploration,
} from '../lib/canvas-draft-store.ts';
import { openDshSession, type DshPresetOption, type HostModelCatalog } from '../lib/host-bridge.ts';
import { resolveNodeActionCapabilities, resolveNodeSessionId } from '../lib/node-action-policy.ts';
import { continueNodeInSessionMode, replayNodeViewInSessionMode } from '../lib/session-canvas-handoff.ts';
import { nodeDisplayTitle } from '../lib/model.ts';
import { resolveThoughtNodeSemanticTitle } from '../lib/title-actions.ts';
import {
  getAvailableDshModelCatalog,
  getFallbackDshPresets,
  listAvailableDshPresets,
} from '../lib/canvas-turn/index.ts';
import {
  localizePresetLabel,
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
} from '../lib/execution-channel.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import { useDomainExtensions } from '../lib/domain-extensions.ts';
import {
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
  sliceMarkdownForCardView,
  validateCardViewDecision,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';

const MENU_WIDTH = 220;
const MENU_HEIGHT = 340;
const MENU_VIEWPORT_MARGIN = 8;

export function clampContextMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = MENU_VIEWPORT_MARGIN,
): { left: number; top: number } {
  const safeW = menuWidth > 0 ? menuWidth : MENU_WIDTH;
  const safeH = menuHeight > 0 ? menuHeight : MENU_HEIGHT;
  const maxLeft = Math.max(margin, viewportWidth - safeW - margin);
  const maxTop = Math.max(margin, viewportHeight - safeH - margin);
  return {
    left: Math.max(margin, Math.min(x, maxLeft)),
    top: Math.max(margin, Math.min(y, maxTop)),
  };
}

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
  const [titleEditorMode, setTitleEditorMode] = useState<'thought' | 'alias' | 'frame' | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const titleComposingRef = useRef(false);
  const readOnly = useWorkbench((state) => state.readOnly);
  const presentation = useWorkbench((state) => state.presentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectId = useWorkbench((state) => (state.source === 'project' && !state.readOnly ? state.projectId : null));
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const agentPreset = useWorkbench((state) => state.agentPreset);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentReasoningEffort = useWorkbench((state) => state.agentReasoningEffort);
  const locale = useWorkbench((state) => state.locale);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const setNodeDisplayTitle = useWorkbench((state) => state.setNodeDisplayTitle);
  const setNodeTitleLocked = useWorkbench((state) => state.setNodeTitleLocked);
  const regenerateNodeTitle = useWorkbench((state) => state.regenerateNodeTitle);
  const suggestFrameTitle = useWorkbench((state) => state.suggestFrameTitle);
  const notify = useWorkbench((state) => state.notify);
  const domainExtensions = useDomainExtensions();
  const [presets, setPresets] = useState<DshPresetOption[]>(() => getFallbackDshPresets(locale));
  const [catalog, setCatalog] = useState<HostModelCatalog>({ models: [], defaultSelection: null });
  const [overridePresetDraft, setOverridePresetDraft] = useState('');
  const [overrideModelDraft, setOverrideModelDraft] = useState('');
  const [overrideEffortDraft, setOverrideEffortDraft] = useState('');

  const node = menu === null
    ? undefined
    : nodes.find((candidate) => candidate.id === menu.nodeId);
  const nodeId = node?.id ?? null;

  useEffect(() => {
    setTitleEditorMode(null);
    setTitleDraft('');
  }, [nodeId]);

  useEffect(() => {
    setOverridePickerOpen(false);
    if (!node) return;
    setOverridePresetDraft(node.data.dshPreset ?? agentPreset);
    setOverrideModelDraft(toCanvasModelId(node.data.dshModel ?? agentModel));
    setOverrideEffortDraft(node.data.dshReasoningEffort ?? agentReasoningEffort);
  }, [nodeId, node, agentPreset, agentModel, agentReasoningEffort]);

  useEffect(() => {
    if (!overridePickerOpen) return;
    let active = true;
    setPresets(getFallbackDshPresets(locale));
    void listAvailableDshPresets(locale).then((list) => {
      if (active && list.length > 0) setPresets(list);
    });
    void getAvailableDshModelCatalog().then((nextCatalog) => {
      if (active) setCatalog(nextCatalog);
    });
    return () => { active = false; };
  }, [overridePickerOpen, domainExtensions, locale]);

  useLayoutEffect(() => {
    if (menu === null || nodeId === null) return;
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const measuredW = ref.current?.offsetWidth || MENU_WIDTH;
    const measuredH = ref.current?.offsetHeight || MENU_HEIGHT;
    setPosition(
      clampContextMenuPosition(menu.x, menu.y, measuredW, measuredH, viewportW, viewportH),
    );
  }, [menu, nodeId, titleEditorMode, overridePickerOpen]);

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
      if (titleEditorMode !== null) {
        setTitleEditorMode(null);
        return;
      }
      closeWithFocus();
      return;
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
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

  const sessionId = resolveNodeSessionId(node.data);

  const capabilities = resolveNodeActionCapabilities(node, {
    readOnly,
    presentation,
    switchingProject,
    projectId,
    workspaceId: phytoryWorkspaceId,
  });

  const canOverrideChannel = capabilities.canOverrideExecutionChannel;
  const canManageCardView = capabilities.canMutateNode
    && isCardInteractiveViewAllowedForNode(node.data)
    && node.data.response.trim() !== ''
    && node.data.dshTurnState !== 'running'
    && node.data.dshTurnState !== 'waiting';
  const activeCardView = (() => {
    if (!canManageCardView || !node.data.cardInteractiveView) return null;
    const normalized = normalizeCardInteractiveViewRecord(node.data.cardInteractiveView);
    if (!normalized || normalized.selectedBlocks.length === 0) return null;
    const sliced = sliceMarkdownForCardView(node.data.response);
    if (normalized.responseFingerprint !== sliced.responseFingerprint) return null;
    const validated = validateCardViewDecision(
      { shouldUpgrade: true, blocks: normalized.selectedBlocks },
      sliced,
    );
    return validated?.shouldUpgrade ? normalized : null;
  })();
  const existingDisplayTitle = nodeDisplayTitle(node.data);
  const thoughtResolvedTitle = capabilities.canEditThoughtTitle
    ? resolveThoughtNodeSemanticTitle(node.data)
    : null;

  const commitTitlePanel = () => {
    const trimmed = titleDraft.trim();
    if (titleEditorMode === 'thought') {
      if (trimmed === '') {
        setNodeDisplayTitle(node.id, null, { record: true });
        notify('info', '已恢复节点默认占位标题并解锁自动命名');
      } else {
        setNodeDisplayTitle(node.id, trimmed, { source: 'user', locked: true, record: true });
      }
    } else if (titleEditorMode === 'alias') {
      if (trimmed === '') {
        setNodeDisplayTitle(node.id, null, { record: true });
        notify('info', '已清除节点显示别名');
      } else {
        setNodeDisplayTitle(node.id, trimmed, { source: 'user', locked: true, record: true });
      }
    } else if (titleEditorMode === 'frame') {
      if (trimmed !== node.data.question) {
        updateNodeData(node.id, { question: trimmed }, true);
      }
    }
    setTitleEditorMode(null);
    closeMenu();
    focusCard(node.id);
  };
  const resolvedOverrideModel = resolveModelCatalogEntry(overrideModelDraft, catalog);
  const reconciledOverrideEffort = reconcileReasoningEffort(overrideEffortDraft, resolvedOverrideModel);
  const localizedOverrideEfforts = resolvedOverrideModel.efforts.map((effort) =>
    localizeReasoningEffortOption(effort, locale),
  );
  const hostDefaultResolved = resolveModelCatalogEntry('harness/agent', catalog);
  const hostDefaultLabel = hostDefaultResolved.model
    ? shortModelDisplayName(hostDefaultResolved.model, locale)
    : ((catalog.defaultSelection ?? catalog.default)?.model
      ? shortModelDisplayName((catalog.defaultSelection ?? catalog.default)?.model, locale)
      : '');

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
      {capabilities.canBranchFollowUp ? (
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
      {capabilities.canComparativeReplay ? (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-comparative-replay=""
          onClick={run(() => {
            try { openComparativeReplayDraft(node.id); }
            catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
          }, false)}
        >
          <Icon name="refresh" /><span>对照重跑</span>
        </button>
      ) : null}
      {capabilities.canToggleRejectedExploration ? (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-reject-exploration=""
          onClick={run(() => {
            setNodeRejectedExploration(node.id, !node.data.rejectedExploration);
          })}
        >
          <Icon name={node.data.rejectedExploration ? 'unarchive' : 'close'} />
          <span>{node.data.rejectedExploration ? '取消探索否定' : '标记为探索否定'}</span>
        </button>
      ) : null}
      {capabilities.canPromoteToWorkItem ? (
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
      {capabilities.canEditThoughtTitle ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-workbench-menu-rename-title=""
            onClick={(event) => {
              event.stopPropagation();
              setOverridePickerOpen(false);
              setTitleDraft(existingDisplayTitle ?? thoughtResolvedTitle?.title ?? '');
              setTitleEditorMode((prev) => (prev === 'thought' ? null : 'thought'));
            }}
          >
            <Icon name="edit" /><span>重命名标题</span>
          </button>
          {titleEditorMode === 'thought' ? (
            <div
              className="wb-menu-sub wb-menu-title-panel"
              data-node-title-menu-panel=""
              onClick={(event) => event.stopPropagation()}
            >
              <input
                type="text"
                className="wb-menu-title-input"
                data-node-title-menu-input=""
                aria-label="编辑节点语义标题"
                placeholder={thoughtResolvedTitle?.fallbackTitle ?? '短词：说明'}
                autoFocus
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.currentTarget.value)}
                onCompositionStart={() => { titleComposingRef.current = true; }}
                onCompositionEnd={() => { titleComposingRef.current = false; }}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (isImeComposing(event, titleComposingRef.current)) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitTitlePanel();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setTitleEditorMode(null);
                  }
                }}
              />
              <div className="wb-menu-title-hint">留空保存可恢复默认占位并解锁</div>
              <div className="wb-menu-title-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary wb-menu-override-btn"
                  data-node-title-menu-save=""
                  onClick={commitTitlePanel}
                >
                  保存标题
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-menu-override-btn"
                  data-node-title-menu-reset=""
                  onClick={run(() => {
                    setNodeDisplayTitle(node.id, null, { record: true });
                    notify('info', '已恢复节点默认占位标题并解锁自动命名');
                  })}
                >
                  恢复默认
                </button>
              </div>
            </div>
          ) : null}
          {capabilities.canRegenerateNodeTitle ? (
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-workbench-menu-regenerate-title=""
              onClick={run(() => {
                void regenerateNodeTitle(node.id);
              })}
            >
              <Icon name="refresh" /><span>重新生成标题</span>
            </button>
          ) : null}
          {capabilities.canUnlockNodeTitle ? (
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-workbench-menu-unlock-title=""
              onClick={run(() => {
                setNodeTitleLocked(node.id, false);
                notify('info', '已解锁节点自动命名');
              })}
            >
              <Icon name="unlock" /><span>解锁自动命名</span>
            </button>
          ) : null}
        </>
      ) : null}
      {capabilities.canEditDisplayAlias ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-workbench-menu-edit-alias=""
            onClick={(event) => {
              event.stopPropagation();
              setOverridePickerOpen(false);
              setTitleDraft(existingDisplayTitle ?? '');
              setTitleEditorMode((prev) => (prev === 'alias' ? null : 'alias'));
            }}
          >
            <Icon name="edit" /><span>{existingDisplayTitle ? '修改显示别名' : '设置显示别名'}</span>
          </button>
          {titleEditorMode === 'alias' ? (
            <div
              className="wb-menu-sub wb-menu-title-panel"
              data-node-alias-menu-panel=""
              onClick={(event) => event.stopPropagation()}
            >
              <input
                type="text"
                className="wb-menu-title-input"
                data-node-alias-menu-input=""
                aria-label="编辑节点显示别名"
                placeholder="输入当前画布显示别名…"
                autoFocus
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.currentTarget.value)}
                onCompositionStart={() => { titleComposingRef.current = true; }}
                onCompositionEnd={() => { titleComposingRef.current = false; }}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (isImeComposing(event, titleComposingRef.current)) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitTitlePanel();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setTitleEditorMode(null);
                  }
                }}
              />
              <div className="wb-menu-title-hint">仅作用于当前画布显示，不修改磁盘文件或原件</div>
              <div className="wb-menu-title-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary wb-menu-override-btn"
                  data-node-alias-menu-save=""
                  onClick={commitTitlePanel}
                >
                  保存别名
                </button>
                {existingDisplayTitle ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-menu-override-btn"
                    data-node-alias-menu-clear=""
                    onClick={run(() => {
                      setNodeDisplayTitle(node.id, null, { record: true });
                      notify('info', '已清除节点显示别名');
                    })}
                  >
                    清除别名
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {existingDisplayTitle ? (
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-workbench-menu-clear-alias=""
              onClick={run(() => {
                setNodeDisplayTitle(node.id, null, { record: true });
                notify('info', '已清除节点显示别名');
              })}
            >
              <Icon name="close" /><span>清除显示别名</span>
            </button>
          ) : null}
        </>
      ) : null}
      {capabilities.canEditFrameTitle ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-workbench-menu-rename-frame=""
            onClick={(event) => {
              event.stopPropagation();
              setOverridePickerOpen(false);
              setTitleDraft(node.data.question ?? '');
              setTitleEditorMode((prev) => (prev === 'frame' ? null : 'frame'));
            }}
          >
            <Icon name="edit" /><span>重命名区域</span>
          </button>
          {titleEditorMode === 'frame' ? (
            <div
              className="wb-menu-sub wb-menu-title-panel"
              data-frame-title-menu-panel=""
              onClick={(event) => event.stopPropagation()}
            >
              <input
                type="text"
                className="wb-menu-title-input"
                data-frame-title-menu-input=""
                aria-label="编辑区域标题"
                placeholder="输入区域标题…"
                autoFocus
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.currentTarget.value)}
                onCompositionStart={() => { titleComposingRef.current = true; }}
                onCompositionEnd={() => { titleComposingRef.current = false; }}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (isImeComposing(event, titleComposingRef.current)) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitTitlePanel();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setTitleEditorMode(null);
                  }
                }}
              />
              <div className="wb-menu-title-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary wb-menu-override-btn"
                  data-frame-title-menu-save=""
                  onClick={commitTitlePanel}
                >
                  保存区域名
                </button>
              </div>
            </div>
          ) : null}
          {capabilities.canSuggestFrameTitle ? (
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-workbench-menu-suggest-frame-title=""
              onClick={run(() => {
                void suggestFrameTitle(node.id);
              })}
            >
              <Icon name="spark" /><span>建议区域标题</span>
            </button>
          ) : null}
        </>
      ) : null}
      {onOpenDrawer && capabilities.canOpenComposedViewDrawer ? (() => {
        const view = savedCanvasView(node.data.canvasResearchView);
        const receipt = view?.declarations.at(-1) ?? null;
        const ordered = view && receipt ? canvasViewOrder(view, receipt) : [];
        return (
          <>
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-workbench-menu-organize-composed-view=""
              onClick={run(() => onOpenDrawer(node.id, 'content'), false)}
            >
              <Icon name="layout" /><span>在右侧整理视图</span>
            </button>
            {capabilities.canReorderComposedViewBlocks && view ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="wb-menu-item"
                  data-workbench-menu-move-composed-block-up=""
                  onClick={run(() => {
                    const ids = ordered.map(c => c.id);
                    const nextOrder = [...ids.slice(0, -2), ids[ids.length - 1], ids[ids.length - 2]];
                    void updateCanvasProject(view.projectId, (graph) => editCanvasView(graph, node.id, { order: nextOrder }, view));
                  }, false)}
                >
                  <Icon name="chevron-up" /><span>块前移（末项上移）</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="wb-menu-item"
                  data-workbench-menu-move-composed-block-down=""
                  onClick={run(() => {
                    const ids = ordered.map(c => c.id);
                    const nextOrder = [ids[1], ids[0], ...ids.slice(2)];
                    void updateCanvasProject(view.projectId, (graph) => editCanvasView(graph, node.id, { order: nextOrder }, view));
                  }, false)}
                >
                  <Icon name="chevron-down" /><span>块后移（首项下移）</span>
                </button>
              </>
            ) : null}
            {capabilities.canEditComposedView && view ? (
              <button
                type="button"
                role="menuitem"
                className="wb-menu-item"
                data-workbench-menu-hide-composed-view=""
                onClick={run(() => {
                  void updateCanvasProject(view.projectId, (graph) => editCanvasView(graph, node.id, { hidden: true }, view));
                }, false)}
              >
                <Icon name="close" /><span>撤下视图</span>
              </button>
            ) : null}
          </>
        );
      })() : null}
      {onOpenDrawer && capabilities.canOpenDetails ? (
        <button
          ref={!capabilities.canBranchFollowUp ? firstRef : undefined}
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-drawer=""
          onClick={run(() => onOpenDrawer(node.id, node.data.record ? 'evidence' : 'content'), false)}
        >
          <Icon name="book" /><span>{node.data.kind === 'file' ? '在资料阅读器中打开' : '在右侧查看详情'}</span>
        </button>
      ) : null}
      {activeCardView ? (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-toggle-card-view=""
          onClick={run(() => {
            const nextMode = activeCardView.mode === 'interactive' ? 'compact_text' : 'interactive';
            updateNodeData(node.id, {
              cardInteractiveView: {
                ...activeCardView,
                mode: nextMode,
              },
            }, false);
          })}
        >
          <Icon name="layout" />
          <span>{activeCardView.mode === 'interactive' ? '切换为精简原文' : '切换为交互视图'}</span>
        </button>
      ) : null}
      {canManageCardView ? (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-regenerate-card-view=""
          onClick={run(() => {
            window.dispatchEvent(new CustomEvent('wb-regenerate-card-view', {
              detail: { nodeId: node.id },
            }));
          })}
        >
          <Icon name="spark" /><span>重新决策卡面视图</span>
        </button>
      ) : null}
      {capabilities.canContinueInSessionMode ? (
        <button
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-context-continue-in-session=""
          onClick={run(() => {
            continueNodeInSessionMode(node.id);
          }, false)}
        >
          <Icon name="thought" /><span>在会话模式继续</span>
        </button>
      ) : null}
      {capabilities.canReplayNodeViewInSessionMode ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-context-replay-view=""
            onClick={run(() => {
              void replayNodeViewInSessionMode(node.id);
            }, false)}
          >
            <Icon name="refresh" /><span>在会话模式恢复此视角</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-context-replay-presentation=""
            onClick={run(() => {
              void replayNodeViewInSessionMode(node.id, { presentationMode: true });
            }, false)}
          >
            <Icon name="fit" /><span>视角回放并进入演示态</span>
          </button>
        </>
      ) : null}
      <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => focusNode(node.id))}>
        <Icon name="fit" /><span>居中聚焦</span>
      </button>
      {canOverrideChannel && (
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
          <Icon name="sliders" /><span>覆盖本节点执行通道…</span>
        </button>
      )}
      {canOverrideChannel && overridePickerOpen && (
        <div
          className="wb-menu-sub wb-menu-override-panel"
          data-node-override-panel=""
          onClick={(e) => e.stopPropagation()}
        >
          <div className="wb-menu-override-title">覆盖本节点执行通道</div>
          <div className="wb-menu-override-fields">
            {presets.length >= 2 ? (
              <label className="wb-menu-override-field">
                <span>模式</span>
                <select
                  aria-label="覆盖本节点模式"
                  className="wb-menu-override-select"
                  data-node-override-preset-select=""
                  value={overridePresetDraft}
                  onChange={(event) => setOverridePresetDraft(event.target.value)}
                >
                  {presets.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                  {!presets.some((item) => item.id === overridePresetDraft) ? (
                    <option value={overridePresetDraft}>{localizePresetLabel(overridePresetDraft, undefined, locale)}</option>
                  ) : null}
                </select>
              </label>
            ) : null}
            <label className="wb-menu-override-field">
              <span>模型</span>
              <select
                aria-label="覆盖本节点模型"
                className="wb-menu-override-select"
                data-node-override-model-select=""
                value={overrideModelDraft}
                onChange={(event) => {
                  const nextModel = event.target.value;
                  setOverrideModelDraft(nextModel);
                  const nextResolved = resolveModelCatalogEntry(nextModel, catalog);
                  setOverrideEffortDraft((prev) => reconcileReasoningEffort(prev, nextResolved));
                }}
              >
                {catalog.models.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.id === 'harness/agent' && hostDefaultLabel
                      ? `宿主默认模型（${hostDefaultLabel}）`
                      : (item.name || item.id)}
                  </option>
                ))}
                {!catalog.models.some((item) => item.id === overrideModelDraft) ? (
                  <option value={overrideModelDraft}>
                    {overrideModelDraft === 'harness/agent'
                      ? (hostDefaultLabel ? `宿主默认模型（${hostDefaultLabel}）` : '宿主默认模型')
                      : overrideModelDraft}
                  </option>
                ) : null}
              </select>
            </label>
            {resolvedOverrideModel.supportsReasoning ? (
              <label className="wb-menu-override-field">
                <span>推理强度</span>
                <select
                  aria-label="覆盖本节点推理强度"
                  className="wb-menu-override-select"
                  data-node-override-effort-select=""
                  value={reconciledOverrideEffort}
                  onChange={(event) => setOverrideEffortDraft(event.target.value)}
                >
                  <option value="">
                    {resolvedOverrideModel.defaultEffort
                      ? `跟随默认（${localizeReasoningEffortLabel(
                        resolvedOverrideModel.defaultEffort,
                        resolvedOverrideModel.efforts.find((item) => item.id === resolvedOverrideModel.defaultEffort)?.name,
                        locale,
                      )}）`
                      : '跟随默认'}
                  </option>
                  {localizedOverrideEfforts.map((effort) => (
                    <option key={effort.id} value={effort.id}>{effort.name || effort.id}</option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="wb-menu-override-actions">
              <button
                type="button"
                className="wb-toolbar-btn wb-menu-override-btn"
                data-node-override-apply=""
                onClick={run(() => {
                  const nextPreset = presets.length >= 2 && overridePresetDraft !== agentPreset ? overridePresetDraft : undefined;
                  const nextModel = overrideModelDraft !== toCanvasModelId(agentModel) ? overrideModelDraft : undefined;
                  const catalogLoaded = catalog.models.length > 0 || catalog.defaultSelection !== null;
                  const normalizedGlobalEffort = agentReasoningEffort.trim();
                  const effectiveEffort = !catalogLoaded
                    ? overrideEffortDraft.trim()
                    : (resolvedOverrideModel.supportsReasoning ? reconciledOverrideEffort : '');
                  const nextEffort = effectiveEffort !== normalizedGlobalEffort ? effectiveEffort : undefined;
                  updateNodeData(node.id, {
                    dshPreset: nextPreset,
                    dshModel: nextModel,
                    dshReasoningEffort: nextEffort,
                  }, true);
                })}
              >
                应用覆盖
              </button>
              <button
                type="button"
                className="wb-toolbar-btn wb-menu-override-btn"
                data-node-override-reset=""
                onClick={run(() => {
                  updateNodeData(node.id, {
                    dshPreset: undefined,
                    dshModel: undefined,
                    dshReasoningEffort: undefined,
                  }, true);
                })}
              >
                恢复画布默认
              </button>
            </div>
          </div>
        </div>
      )}
      {capabilities.canToggleCollapse ? (
        <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => toggleCollapse(node.id))}>
          <Icon name={node.data.isCollapsed ? 'chevron-right' : 'chevron-down'} />
          <span>{node.data.isCollapsed ? '展开节点' : '折叠节点'}</span>
        </button>
      ) : null}
      {capabilities.canDuplicate ? (
        <button type="button" role="menuitem" className="wb-menu-item" onClick={run(() => duplicateNodes([node.id]))}>
          <Icon name="copy" /><span>复制节点</span>
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-workbench-menu-copy=""
        onClick={run(() => {
          const text = node.data.response || node.data.question || node.data.linkUrl;
          if (text !== '') {
            void writeClipboardText(text)
              .then(() => {
                notify('info', locale === 'en' ? 'Copied to clipboard' : '已复制到剪贴板');
              })
              .catch(() => {
                notify('error', locale === 'en' ? 'Copy failed' : '复制失败');
              });
          }
        })}
      >
        <Icon name="copy-clipboard" /><span>复制内容</span>
      </button>
      {capabilities.canOpenSession && typeof sessionId === 'string' ? (
        <>
          <div className="wb-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item wb-menu-item--secondary"
            data-workbench-menu-open-dsh=""
            onClick={run(() => openDshSession(sessionId), false)}
          >
            <Icon name="link" /><span>{locale === 'en' ? 'Open in host chat' : '在原生宿主对话打开'}</span>
          </button>
        </>
      ) : null}
      {capabilities.canToggleArchive || capabilities.canDelete ? (
        <>
          {capabilities.canToggleArchive ? (
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              onClick={run(() => setArchived([node.id], !node.data.archived))}
            >
              <Icon name={node.data.archived ? 'unarchive' : 'archive'} />
              <span>{node.data.archived ? '取消归档' : '归档节点'}</span>
            </button>
          ) : null}
          {capabilities.canDelete ? (
            <>
              <div className="wb-menu-sep" role="separator" />
              <button type="button" role="menuitem" className="wb-menu-item wb-menu-item--danger" onClick={run(() => deleteNodes([node.id]), false)}>
                <Icon name="trash" /><span>删除节点</span>
              </button>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
