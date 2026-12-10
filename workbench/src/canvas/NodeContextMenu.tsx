import { writeClipboardText } from '../lib/browser-compat.ts';
import { isImeComposing } from '../lib/a11y.ts';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { useWorkbench, updateCanvasProject } from '../store.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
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
import { openDshSession } from '../lib/host-bridge.ts';
import { useHostModelCatalog, useHostPresets } from '../lib/host-environment-port.ts';
import { resolveNodeActionCapabilities, resolveNodeSessionId } from '../lib/node-action-policy.ts';
import { continueNodeInSessionMode, replayNodeViewInSessionMode } from '../lib/session-canvas-handoff.ts';
import { nodeDisplayTitle } from '../lib/model.ts';
import { resolveThoughtNodeSemanticTitle } from '../lib/title-actions.ts';
import {
  localizePresetLabel,
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
} from '../lib/execution-channel.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import {
  MENU_HEIGHT,
  MENU_WIDTH,
  SUBMENU_HEIGHT,
  SUBMENU_WIDTH,
  clampContextMenuPosition,
  computeSubmenuPosition,
  resolveContextMenuKeyAction,
  type ContextSubmenuId,
  type SubmenuPlacementSide,
} from '../lib/context-menu-layout.ts';
import {
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
  sliceMarkdownForCardView,
  validateCardViewDecision,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';

export { clampContextMenuPosition, computeSubmenuPosition };

const SUBMENU_CLOSE_DELAY_MS = 160;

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

  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'ncm';
  const copySubmenuId = `wb-menu-${safeId}-copy`;
  const moreSubmenuId = `wb-menu-${safeId}-more`;

  const ref = useRef<HTMLDivElement>(null);
  const submenuTriggerRefs = useRef<Record<ContextSubmenuId, HTMLButtonElement | null>>({
    copy: null,
    more: null,
  });
  const submenuPanelRefs = useRef<Record<ContextSubmenuId, HTMLDivElement | null>>({
    copy: null,
    more: null,
  });
  const closeSubmenuTimerRef = useRef<number | null>(null);

  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [openSubmenu, setOpenSubmenu] = useState<ContextSubmenuId | null>(null);
  const [submenuPosition, setSubmenuPosition] = useState<{
    left: number;
    top: number;
    side: SubmenuPlacementSide;
  }>({ left: 0, top: 0, side: 'right' });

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
  const copy = getCanvasCopy(locale).contextMenu;
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const setNodeDisplayTitle = useWorkbench((state) => state.setNodeDisplayTitle);
  const setNodeTitleLocked = useWorkbench((state) => state.setNodeTitleLocked);
  const regenerateNodeTitle = useWorkbench((state) => state.regenerateNodeTitle);
  const suggestFrameTitle = useWorkbench((state) => state.suggestFrameTitle);
  const notify = useWorkbench((state) => state.notify);
  const presets = useHostPresets(locale, undefined, { enabled: overridePickerOpen });
  const catalog = useHostModelCatalog(undefined, { enabled: overridePickerOpen }).catalog;
  const [overridePresetDraft, setOverridePresetDraft] = useState('');
  const [overrideModelDraft, setOverrideModelDraft] = useState('');
  const [overrideEffortDraft, setOverrideEffortDraft] = useState('');

  const node = menu === null
    ? undefined
    : nodes.find((candidate) => candidate.id === menu.nodeId);
  const nodeId = node?.id ?? null;

  const hasSubmenuInlinePanel = titleEditorMode === 'thought' || titleEditorMode === 'alias' || overridePickerOpen;
  const hasAnyInlinePanel = titleEditorMode !== null || overridePickerOpen;

  const cancelPendingSubmenuClose = useCallback(() => {
    if (closeSubmenuTimerRef.current !== null) {
      window.clearTimeout(closeSubmenuTimerRef.current);
      closeSubmenuTimerRef.current = null;
    }
  }, []);

  const scheduleSubmenuClose = useCallback(() => {
    if (hasSubmenuInlinePanel) return;
    cancelPendingSubmenuClose();
    closeSubmenuTimerRef.current = window.setTimeout(() => {
      closeSubmenuTimerRef.current = null;
      setOpenSubmenu(null);
    }, SUBMENU_CLOSE_DELAY_MS);
  }, [cancelPendingSubmenuClose, hasSubmenuInlinePanel]);

  const openSubmenuNow = useCallback((submenu: ContextSubmenuId) => {
    cancelPendingSubmenuClose();
    setOpenSubmenu(submenu);
  }, [cancelPendingSubmenuClose]);

  useEffect(() => () => cancelPendingSubmenuClose(), [cancelPendingSubmenuClose]);

  useEffect(() => {
    cancelPendingSubmenuClose();
    setOpenSubmenu(null);
    setTitleEditorMode(null);
    setTitleDraft('');
  }, [nodeId, menu, cancelPendingSubmenuClose]);

  useEffect(() => {
    setOverridePickerOpen(false);
    if (!node) return;
    setOverridePresetDraft(node.data.dshPreset ?? agentPreset);
    setOverrideModelDraft(toCanvasModelId(node.data.dshModel ?? agentModel));
    setOverrideEffortDraft(node.data.dshReasoningEffort ?? agentReasoningEffort);
  }, [nodeId, node, agentPreset, agentModel, agentReasoningEffort]);

  useLayoutEffect(() => {
    if (menu === null || nodeId === null) return;
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const measuredW = ref.current?.offsetWidth || MENU_WIDTH;
    const measuredH = ref.current?.offsetHeight || MENU_HEIGHT;
    setPosition(
      clampContextMenuPosition(menu.x, menu.y, measuredW, measuredH, viewportW, viewportH),
    );
  }, [menu, nodeId, titleEditorMode]);

  useLayoutEffect(() => {
    if (openSubmenu === null || menu === null || nodeId === null) return;
    const triggerEl = submenuTriggerRefs.current[openSubmenu];
    const panelEl = submenuPanelRefs.current[openSubmenu];
    if (!triggerEl) return;
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rect = triggerEl.getBoundingClientRect();
    const measuredW = panelEl?.offsetWidth || SUBMENU_WIDTH;
    const measuredH = panelEl?.offsetHeight || SUBMENU_HEIGHT;
    setSubmenuPosition(
      computeSubmenuPosition(
        { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        measuredW,
        measuredH,
        viewportW,
        viewportH,
      ),
    );
  }, [openSubmenu, position, menu, nodeId, titleEditorMode, overridePickerOpen]);

  const focusCard = (targetNodeId: string | null) => {
    if (targetNodeId === null) return;
    window.setTimeout(() => {
      const host = document.querySelector('[data-native-workbench]');
      const target = host?.shadowRoot?.querySelector<HTMLElement>(`[data-workbench-node-id="${CSS.escape(targetNodeId)}"]`);
      target?.focus({ preventScroll: true });
    }, 0);
  };

  const closeWithFocus = () => {
    const targetNodeId = menu?.nodeId ?? null;
    cancelPendingSubmenuClose();
    setOpenSubmenu(null);
    closeMenu();
    focusCard(targetNodeId);
  };

  useEffect(() => {
    if (menu === null || nodeId === null) return;
    const firstTopItem = ref.current?.querySelector<HTMLButtonElement>('[data-menu-top-item]:not(:disabled)');
    firstTopItem?.focus({ preventScroll: true });
    const onPointerDown = (event: MouseEvent) => {
      const menuElement = ref.current;
      if (menuElement === null) return;
      if (!event.composedPath().includes(menuElement)) closeWithFocus();
    };
    document.addEventListener('mousedown', onPointerDown, true);
    return () => document.removeEventListener('mousedown', onPointerDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, nodeId]);

  if (menu === null || node === undefined) return null;

  const run = (action: () => void, restoreFocus = true) => () => {
    const targetNodeId = menu.nodeId;
    cancelPendingSubmenuClose();
    setOpenSubmenu(null);
    action();
    closeMenu();
    if (restoreFocus) focusCard(targetNodeId);
  };

  const focusFirstSubmenuItem = (submenu: ContextSubmenuId) => {
    window.requestAnimationFrame(() => {
      const panel = submenuPanelRefs.current[submenu];
      const first = panel?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
      first?.focus({ preventScroll: true });
    });
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const targetEl = event.target instanceof HTMLElement ? event.target : null;
    const isFormField = targetEl instanceof HTMLInputElement || targetEl instanceof HTMLSelectElement;
    if (isFormField && event.key !== 'Escape') {
      return;
    }

    const submenuEl = targetEl?.closest<HTMLElement>('[data-menu-submenu]') ?? null;
    const inSubmenu = submenuEl !== null;
    const triggerAttr = targetEl?.closest<HTMLElement>('[data-menu-submenu-trigger]')?.getAttribute('data-menu-submenu-trigger');
    const isSubmenuTrigger: ContextSubmenuId | null = triggerAttr === 'copy' || triggerAttr === 'more'
      ? triggerAttr
      : null;

    const action = resolveContextMenuKeyAction(
      {
        activeSubmenu: openSubmenu,
        inSubmenu,
        hasInlinePanel: hasAnyInlinePanel,
        isSubmenuTrigger,
      },
      event.key,
    );

    if (action.type === 'ignore') return;

    if (action.type === 'close-menu-no-focus') {
      cancelPendingSubmenuClose();
      setOpenSubmenu(null);
      closeMenu();
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (action.type === 'close-inline-panel') {
      const prevMode = titleEditorMode;
      const wasOverride = overridePickerOpen;
      setTitleEditorMode(null);
      setOverridePickerOpen(false);
      window.requestAnimationFrame(() => {
        const selector = wasOverride
          ? '[data-workbench-menu-override-channel]'
          : prevMode === 'thought'
            ? '[data-workbench-menu-rename-title]'
            : prevMode === 'alias'
              ? '[data-workbench-menu-edit-alias]'
              : '[data-workbench-menu-rename-frame]';
        ref.current?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
      });
      return;
    }

    if (action.type === 'close-submenu') {
      cancelPendingSubmenuClose();
      setOpenSubmenu(null);
      if (action.focusTrigger) {
        submenuTriggerRefs.current[action.focusTrigger]?.focus({ preventScroll: true });
      }
      return;
    }

    if (action.type === 'close-menu') {
      closeWithFocus();
      return;
    }

    if (action.type === 'open-submenu') {
      openSubmenuNow(action.submenu);
      if (action.focusFirst) focusFirstSubmenuItem(action.submenu);
      return;
    }

    if (action.type === 'move-focus') {
      const container = action.scope === 'submenu' && openSubmenu !== null
        ? submenuPanelRefs.current[openSubmenu]
        : ref.current;
      const selector = action.scope === 'submenu'
        ? '[role="menuitem"]:not(:disabled)'
        : '[data-menu-top-item]:not(:disabled)';
      const items = [...(container?.querySelectorAll<HTMLButtonElement>(selector) ?? [])];
      if (items.length === 0) return;
      const rootNode = ref.current?.getRootNode() as ShadowRoot | Document | undefined;
      const activeEl = (rootNode && 'activeElement' in rootNode ? rootNode.activeElement : null) as HTMLButtonElement | null;
      const current = activeEl ? items.indexOf(activeEl) : -1;
      let next = 0;
      if (action.direction === 'first') next = 0;
      else if (action.direction === 'last') next = items.length - 1;
      else if (action.direction === 'next') next = current < 0 ? 0 : (current + 1) % items.length;
      else next = current <= 0 ? items.length - 1 : current - 1;
      const nextBtn = items[next];
      if (action.scope === 'root' && openSubmenu !== null && !hasSubmenuInlinePanel) {
        const nextTrigger = nextBtn.getAttribute('data-menu-submenu-trigger');
        if (nextTrigger !== openSubmenu) {
          cancelPendingSubmenuClose();
          setOpenSubmenu(null);
        }
      }
      nextBtn.focus({ preventScroll: true });
    }
  };

  const sessionId = resolveNodeSessionId(node.data);

  const capabilities = resolveNodeActionCapabilities(node, {
    readOnly,
    presentation,
    switchingProject,
    projectId,
    workspaceId: phytoryWorkspaceId,
  });

  const isComposedView = node.data.canvasResearchView !== undefined;
  const isThoughtMenu = node.data.kind === 'thought' && !isComposedView && !node.data.workItemProjection && !node.data.workItemId;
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
        notify('info', locale === 'en' ? 'Restored default title and unlocked auto-titling' : '已恢复节点默认占位标题并解锁自动命名');
      } else {
        setNodeDisplayTitle(node.id, trimmed, { source: 'user', locked: true, record: true });
      }
    } else if (titleEditorMode === 'alias') {
      if (trimmed === '') {
        setNodeDisplayTitle(node.id, null, { record: true });
        notify('info', locale === 'en' ? 'Cleared display alias' : '已清除节点显示别名');
      } else {
        setNodeDisplayTitle(node.id, trimmed, { source: 'user', locked: true, record: true });
      }
    } else if (titleEditorMode === 'frame') {
      if (trimmed !== node.data.question) {
        updateNodeData(node.id, { question: trimmed }, true);
      }
    }
    setTitleEditorMode(null);
    setOpenSubmenu(null);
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

  const onHoverPlainTopItem = () => {
    if (openSubmenu !== null && !hasSubmenuInlinePanel) {
      cancelPendingSubmenuClose();
      setOpenSubmenu(null);
    }
  };

  const composedViewData = onOpenDrawer && capabilities.canOpenComposedViewDrawer
    ? (() => {
        const view = savedCanvasView(node.data.canvasResearchView);
        const receipt = view?.declarations.at(-1) ?? null;
        const ordered = view && receipt ? canvasViewOrder(view, receipt) : [];
        return { view, ordered };
      })()
    : null;

  // ── Section 1: 探索 (Exploration) ─────────────────────────────────────────
  const exploreItems: ReactNode[] = [];
  if (capabilities.canBranchFollowUp) {
    exploreItems.push(
      <button
        key="branch"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-branch-draft=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => {
          try { openBranchDraft(node.id); }
          catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
        }, false)}
      >
        <Icon name="spark" /><span>{copy.followUp}</span>
      </button>,
    );
  }
  if (capabilities.canComparativeReplay) {
    exploreItems.push(
      <button
        key="replay"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-comparative-replay=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => {
          try { openComparativeReplayDraft(node.id); }
          catch (caught) { useWorkbench.getState().notify('error', caught instanceof Error ? caught.message : String(caught)); }
        }, false)}
      >
        <Icon name="refresh" /><span>{copy.comparativeReplay}</span>
      </button>,
    );
  }
  if (capabilities.canPromoteToWorkItem) {
    exploreItems.push(
      <button
        key="promote"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-promote=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => openPromotionPrompt(node.id), false)}
      >
        <Icon name="layers" /><span>{copy.promoteToWorkItem}</span>
      </button>,
    );
  }
  if (capabilities.canToggleRejectedExploration) {
    exploreItems.push(
      <button
        key="reject"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-reject-exploration=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => {
          setNodeRejectedExploration(node.id, !node.data.rejectedExploration);
        })}
      >
        <Icon name={node.data.rejectedExploration ? 'unarchive' : 'close'} />
        <span>{node.data.rejectedExploration ? copy.unmarkRejected : copy.markRejected}</span>
      </button>,
    );
  }

  // ── Secondary items candidate pool for 「更多 ▸」 ──────────────────────────
  const promoteReplayViewToTop = capabilities.canReplayNodeViewInSessionMode && !isThoughtMenu;
  const collapseInMore = capabilities.canToggleCollapse && isThoughtMenu;

  const moreSubmenuItems: ReactNode[] = [];
  if (collapseInMore) {
    moreSubmenuItems.push(
      <button
        key="collapse-more"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-workbench-menu-collapse=""
        onClick={run(() => toggleCollapse(node.id))}
      >
        <Icon name={node.data.isCollapsed ? 'chevron-right' : 'chevron-down'} />
        <span>{node.data.isCollapsed ? copy.expandNode : copy.collapseNode}</span>
      </button>,
    );
  }
  if (capabilities.canEditThoughtTitle) {
    moreSubmenuItems.push(
      <button
        key="rename-thought"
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
        <Icon name="edit" /><span>{copy.renameTitle}</span>
      </button>,
    );
    if (titleEditorMode === 'thought') {
      moreSubmenuItems.push(
        <div
          key="rename-thought-panel"
          className="wb-menu-sub wb-menu-title-panel"
          data-node-title-menu-panel=""
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="text"
            className="wb-menu-title-input"
            data-node-title-menu-input=""
            aria-label={copy.editTitleAria}
            placeholder={thoughtResolvedTitle?.fallbackTitle ?? copy.titlePlaceholder}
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
                window.requestAnimationFrame(() => {
                  ref.current?.querySelector<HTMLButtonElement>('[data-workbench-menu-rename-title]')?.focus({ preventScroll: true });
                });
              }
            }}
          />
          <div className="wb-menu-title-hint">{copy.titleResetHint}</div>
          <div className="wb-menu-title-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary wb-menu-override-btn"
              data-node-title-menu-save=""
              onClick={commitTitlePanel}
            >
              {copy.saveTitle}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-menu-override-btn"
              data-node-title-menu-reset=""
              onClick={run(() => {
                setNodeDisplayTitle(node.id, null, { record: true });
                notify('info', locale === 'en' ? 'Restored default title and unlocked auto-titling' : '已恢复节点默认占位标题并解锁自动命名');
              })}
            >
              {copy.resetDefault}
            </button>
          </div>
        </div>,
      );
    }
    if (capabilities.canRegenerateNodeTitle) {
      moreSubmenuItems.push(
        <button
          key="regenerate-title"
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-regenerate-title=""
          onClick={run(() => {
            void regenerateNodeTitle(node.id);
          })}
        >
          <Icon name="refresh" /><span>{copy.regenerateTitle}</span>
        </button>,
      );
    }
    if (capabilities.canUnlockNodeTitle) {
      moreSubmenuItems.push(
        <button
          key="unlock-title"
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-unlock-title=""
          onClick={run(() => {
            setNodeTitleLocked(node.id, false);
            notify('info', locale === 'en' ? 'Auto-titling unlocked' : '已解锁节点自动命名');
          })}
        >
          <Icon name="unlock" /><span>{copy.unlockTitle}</span>
        </button>,
      );
    }
  }
  if (capabilities.canEditDisplayAlias) {
    moreSubmenuItems.push(
      <button
        key="edit-alias"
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
        <Icon name="edit" /><span>{existingDisplayTitle ? copy.editAlias : copy.setAlias}</span>
      </button>,
    );
    if (titleEditorMode === 'alias') {
      moreSubmenuItems.push(
        <div
          key="edit-alias-panel"
          className="wb-menu-sub wb-menu-title-panel"
          data-node-alias-menu-panel=""
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="text"
            className="wb-menu-title-input"
            data-node-alias-menu-input=""
            aria-label={copy.editAliasAria}
            placeholder={copy.aliasPlaceholder}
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
                window.requestAnimationFrame(() => {
                  ref.current?.querySelector<HTMLButtonElement>('[data-workbench-menu-edit-alias]')?.focus({ preventScroll: true });
                });
              }
            }}
          />
          <div className="wb-menu-title-hint">{copy.aliasHint}</div>
          <div className="wb-menu-title-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary wb-menu-override-btn"
              data-node-alias-menu-save=""
              onClick={commitTitlePanel}
            >
              {copy.saveAlias}
            </button>
            {existingDisplayTitle ? (
              <button
                type="button"
                className="wb-toolbar-btn wb-menu-override-btn"
                data-node-alias-menu-clear=""
                onClick={run(() => {
                  setNodeDisplayTitle(node.id, null, { record: true });
                  notify('info', locale === 'en' ? 'Cleared display alias' : '已清除节点显示别名');
                })}
              >
                {copy.clearAliasShort}
              </button>
            ) : null}
          </div>
        </div>,
      );
    }
    if (existingDisplayTitle) {
      moreSubmenuItems.push(
        <button
          key="clear-alias"
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-workbench-menu-clear-alias=""
          onClick={run(() => {
            setNodeDisplayTitle(node.id, null, { record: true });
            notify('info', locale === 'en' ? 'Cleared display alias' : '已清除节点显示别名');
          })}
        >
          <Icon name="close" /><span>{copy.clearAlias}</span>
        </button>,
      );
    }
  }
  if (composedViewData && capabilities.canReorderComposedViewBlocks && composedViewData.view) {
    const { view, ordered } = composedViewData;
    moreSubmenuItems.push(
      <button
        key="composed-up"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-workbench-menu-move-composed-block-up=""
        onClick={run(() => {
          const ids = ordered.map((c) => c.id);
          const nextOrder = [...ids.slice(0, -2), ids[ids.length - 1], ids[ids.length - 2]];
          void updateCanvasProject(view.projectId, (graph) => editCanvasView(graph, node.id, { order: nextOrder }, view));
        }, false)}
      >
        <Icon name="chevron-up" /><span>{copy.moveBlockUp}</span>
      </button>,
      <button
        key="composed-down"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-workbench-menu-move-composed-block-down=""
        onClick={run(() => {
          const ids = ordered.map((c) => c.id);
          const nextOrder = [ids[1], ids[0], ...ids.slice(2)];
          void updateCanvasProject(view.projectId, (graph) => editCanvasView(graph, node.id, { order: nextOrder }, view));
        }, false)}
      >
        <Icon name="chevron-down" /><span>{copy.moveBlockDown}</span>
      </button>,
    );
  }
  if (composedViewData && capabilities.canEditComposedView && composedViewData.view) {
    const { view } = composedViewData;
    moreSubmenuItems.push(
      <button
        key="composed-hide"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-workbench-menu-hide-composed-view=""
        onClick={run(() => {
          void updateCanvasProject(view.projectId, (graph) => editCanvasView(graph, node.id, { hidden: true }, view));
        }, false)}
      >
        <Icon name="close" /><span>{copy.hideComposedView}</span>
      </button>,
    );
  }
  if (activeCardView) {
    moreSubmenuItems.push(
      <button
        key="toggle-card-view"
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
        <span>{activeCardView.mode === 'interactive' ? copy.switchToCompact : copy.switchToInteractive}</span>
      </button>,
    );
  }
  if (canManageCardView) {
    moreSubmenuItems.push(
      <button
        key="regenerate-card-view"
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
        <Icon name="spark" /><span>{copy.reevaluateCardView}</span>
      </button>,
    );
  }
  if (canOverrideChannel) {
    moreSubmenuItems.push(
      <button
        key="override-channel"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-workbench-menu-override-channel=""
        onClick={(event) => {
          event.stopPropagation();
          setTitleEditorMode(null);
          setOverridePickerOpen((prev) => !prev);
        }}
      >
        <Icon name="sliders" /><span>{copy.overrideChannel}</span>
      </button>,
    );
    if (overridePickerOpen) {
      moreSubmenuItems.push(
        <div
          key="override-channel-panel"
          className="wb-menu-sub wb-menu-override-panel"
          data-node-override-panel=""
          onClick={(e) => e.stopPropagation()}
        >
          <div className="wb-menu-override-title">{copy.overrideChannelTitle}</div>
          <div className="wb-menu-override-fields">
            {presets.length >= 2 ? (
              <label className="wb-menu-override-field">
                <span>{copy.overrideMode}</span>
                <select
                  aria-label={copy.overrideModeAria}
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
              <span>{copy.overrideModel}</span>
              <select
                aria-label={copy.overrideModelAria}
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
                      ? copy.hostDefaultModel(hostDefaultLabel)
                      : (item.name || item.id)}
                  </option>
                ))}
                {!catalog.models.some((item) => item.id === overrideModelDraft) ? (
                  <option value={overrideModelDraft}>
                    {overrideModelDraft === 'harness/agent'
                      ? copy.hostDefaultModel(hostDefaultLabel || undefined)
                      : overrideModelDraft}
                  </option>
                ) : null}
              </select>
            </label>
            {resolvedOverrideModel.supportsReasoning ? (
              <label className="wb-menu-override-field">
                <span>{copy.overrideEffort}</span>
                <select
                  aria-label={copy.overrideEffortAria}
                  className="wb-menu-override-select"
                  data-node-override-effort-select=""
                  value={reconciledOverrideEffort}
                  onChange={(event) => setOverrideEffortDraft(event.target.value)}
                >
                  <option value="">
                    {resolvedOverrideModel.defaultEffort
                      ? copy.followDefaultEffort(localizeReasoningEffortLabel(
                        resolvedOverrideModel.defaultEffort,
                        resolvedOverrideModel.efforts.find((item) => item.id === resolvedOverrideModel.defaultEffort)?.name,
                        locale,
                      ))
                      : copy.followDefaultEffort()}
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
                {copy.applyOverride}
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
                {copy.resetCanvasDefault}
              </button>
            </div>
          </div>
        </div>,
      );
    }
  }
  if (capabilities.canReplayNodeViewInSessionMode && !promoteReplayViewToTop) {
    moreSubmenuItems.push(
      <button
        key="replay-view-more"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-context-replay-view=""
        onClick={run(() => {
          void replayNodeViewInSessionMode(node.id);
        }, false)}
      >
        <Icon name="refresh" /><span>{copy.replayView}</span>
      </button>,
    );
  }
  if (capabilities.canReplayNodeViewInSessionMode) {
    moreSubmenuItems.push(
      <button
        key="replay-presentation"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-context-replay-presentation=""
        onClick={run(() => {
          void replayNodeViewInSessionMode(node.id, { presentationMode: true });
        }, false)}
      >
        <Icon name="fit" /><span>{copy.replayPresentation}</span>
      </button>,
    );
  }

  const focusButton = (isTopLevel: boolean) => (
    <button
      key="focus"
      type="button"
      role="menuitem"
      className="wb-menu-item"
      data-workbench-menu-focus=""
      {...(isTopLevel ? { 'data-menu-top-item': '', onMouseEnter: onHoverPlainTopItem } : {})}
      onClick={run(() => focusNode(node.id))}
    >
      <Icon name="fit" /><span>{copy.focusNode}</span>
    </button>
  );

  const openHostSessionButton = (isTopLevel: boolean) => (
    capabilities.canOpenSession && typeof sessionId === 'string' ? (
      <button
        key="open-dsh"
        type="button"
        role="menuitem"
        className="wb-menu-item wb-menu-item--secondary"
        data-workbench-menu-open-dsh=""
        {...(isTopLevel ? { 'data-menu-top-item': '', onMouseEnter: onHoverPlainTopItem } : {})}
        onClick={run(() => openDshSession(sessionId), false)}
      >
        <Icon name="link" /><span>{copy.openHostChat}</span>
      </button>
    ) : null
  );

  // Fold secondary items into 「更多 ▸」 when the node is editable and has >= 2 secondary controls.
  // Archived & read-only menus stay flat so only strictly allowlisted inspection controls render.
  const secondaryCount = moreSubmenuItems.length + 1 + (capabilities.canOpenSession && typeof sessionId === 'string' ? 1 : 0);
  const foldMoreIntoSubmenu = capabilities.canMutateNode && secondaryCount >= 2;
  if (foldMoreIntoSubmenu) {
    moreSubmenuItems.push(focusButton(false));
    const hostBtn = openHostSessionButton(false);
    if (hostBtn) moreSubmenuItems.push(hostBtn);
  }

  const copyContentButton = (isTopLevel: boolean) => (
    <button
      key="copy-content"
      type="button"
      role="menuitem"
      className="wb-menu-item"
      data-workbench-menu-copy=""
      {...(isTopLevel ? { 'data-menu-top-item': '', onMouseEnter: onHoverPlainTopItem } : {})}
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
      <Icon name="copy-clipboard" /><span>{copy.copyContent}</span>
    </button>
  );

  // ── Section 2: 组织与视图 (Organization & View) ────────────────────────────
  const organizeItems: ReactNode[] = [];
  if (capabilities.canEditFrameTitle) {
    organizeItems.push(
      <button
        key="rename-frame"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-rename-frame=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={(event) => {
          event.stopPropagation();
          setOverridePickerOpen(false);
          setTitleDraft(node.data.question ?? '');
          setTitleEditorMode((prev) => (prev === 'frame' ? null : 'frame'));
        }}
      >
        <Icon name="edit" /><span>{copy.renameFrame}</span>
      </button>,
    );
    if (titleEditorMode === 'frame') {
      organizeItems.push(
        <div
          key="rename-frame-panel"
          className="wb-menu-sub wb-menu-title-panel"
          data-frame-title-menu-panel=""
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="text"
            className="wb-menu-title-input"
            data-frame-title-menu-input=""
            aria-label={copy.editFrameTitleAria}
            placeholder={copy.frameTitlePlaceholder}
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
                window.requestAnimationFrame(() => {
                  ref.current?.querySelector<HTMLButtonElement>('[data-workbench-menu-rename-frame]')?.focus({ preventScroll: true });
                });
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
              {copy.saveFrameTitle}
            </button>
          </div>
        </div>,
      );
    }
    if (capabilities.canSuggestFrameTitle) {
      organizeItems.push(
        <button
          key="suggest-frame-title"
          type="button"
          role="menuitem"
          className="wb-menu-item"
          data-menu-top-item=""
          data-workbench-menu-suggest-frame-title=""
          onMouseEnter={onHoverPlainTopItem}
          onClick={run(() => {
            void suggestFrameTitle(node.id);
          })}
        >
          <Icon name="spark" /><span>{copy.suggestFrameTitle}</span>
        </button>,
      );
    }
  }
  if (onOpenDrawer && capabilities.canOpenComposedViewDrawer) {
    organizeItems.push(
      <button
        key="organize-composed"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-organize-composed-view=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => onOpenDrawer(node.id, 'content'), false)}
      >
        <Icon name="layout" /><span>{copy.arrangeComposedView}</span>
      </button>,
    );
  }
  if (onOpenDrawer && capabilities.canOpenDetails) {
    organizeItems.push(
      <button
        key="details"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-drawer=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => onOpenDrawer(node.id, node.data.record ? 'evidence' : 'content'), false)}
      >
        <Icon name="book" /><span>{node.data.kind === 'file' ? copy.openSourceReader : copy.openDetails}</span>
      </button>,
    );
  }
  if (capabilities.canContinueInSessionMode) {
    organizeItems.push(
      <button
        key="continue-session"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-context-continue-in-session=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => {
          continueNodeInSessionMode(node.id);
        }, false)}
      >
        <Icon name="thought" /><span>{copy.continueInSession}</span>
      </button>,
    );
  }
  if (promoteReplayViewToTop) {
    organizeItems.push(
      <button
        key="replay-view-top"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-context-replay-view=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => {
          void replayNodeViewInSessionMode(node.id);
        }, false)}
      >
        <Icon name="refresh" /><span>{copy.replayView}</span>
      </button>,
    );
  }
  if (capabilities.canToggleCollapse && !collapseInMore) {
    organizeItems.push(
      <button
        key="collapse-top"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-collapse=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => toggleCollapse(node.id))}
      >
        <Icon name={node.data.isCollapsed ? 'chevron-right' : 'chevron-down'} />
        <span>{node.data.isCollapsed ? copy.expandNode : copy.collapseNode}</span>
      </button>,
    );
  }

  // Copy action: submenu 「复制 ▸」 when both 复制节点 and 复制内容 exist, flat otherwise.
  if (capabilities.canDuplicate) {
    const copyOpen = openSubmenu === 'copy';
    organizeItems.push(
      <div
        key="copy-submenu-wrap"
        className="wb-menu-submenu-anchor"
        onMouseLeave={scheduleSubmenuClose}
      >
        <button
          ref={(el) => { submenuTriggerRefs.current.copy = el; }}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={copyOpen}
          aria-controls={copySubmenuId}
          className="wb-menu-item wb-menu-submenu-trigger"
          data-menu-top-item=""
          data-menu-submenu-trigger="copy"
          onMouseEnter={() => {
            if (!hasSubmenuInlinePanel) openSubmenuNow('copy');
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (copyOpen) {
              cancelPendingSubmenuClose();
              setOpenSubmenu(null);
            } else {
              openSubmenuNow('copy');
            }
          }}
        >
          <Icon name="copy" />
          <span>{copy.copy}</span>
          <span className="wb-menu-submenu-caret" aria-hidden="true">
            <Icon name="chevron-right" size={12} />
          </span>
        </button>
        <div
          id={copySubmenuId}
          ref={(el) => { submenuPanelRefs.current.copy = el; }}
          className="wb-menu wb-menu-submenu"
          role="menu"
          aria-label={copy.copySubmenuAria}
          data-menu-submenu="copy"
          data-submenu-side={copyOpen ? submenuPosition.side : undefined}
          hidden={!copyOpen}
          style={copyOpen ? { left: submenuPosition.left, top: submenuPosition.top } : undefined}
          onMouseEnter={cancelPendingSubmenuClose}
          onMouseLeave={scheduleSubmenuClose}
        >
          <div className="wb-menu-submenu-scroll">
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-workbench-menu-duplicate=""
              onClick={run(() => duplicateNodes([node.id]))}
            >
              <Icon name="copy" /><span>{copy.duplicateNode}</span>
            </button>
            {copyContentButton(false)}
          </div>
        </div>
      </div>,
    );
  } else {
    organizeItems.push(copyContentButton(true));
  }

  // More submenu 「更多 ▸」 or flat remaining inspection actions
  if (foldMoreIntoSubmenu) {
    const moreOpen = openSubmenu === 'more';
    organizeItems.push(
      <div
        key="more-submenu-wrap"
        className="wb-menu-submenu-anchor"
        onMouseLeave={scheduleSubmenuClose}
      >
        <button
          ref={(el) => { submenuTriggerRefs.current.more = el; }}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          aria-controls={moreSubmenuId}
          className="wb-menu-item wb-menu-submenu-trigger"
          data-menu-top-item=""
          data-menu-submenu-trigger="more"
          onMouseEnter={() => openSubmenuNow('more')}
          onClick={(event) => {
            event.stopPropagation();
            if (moreOpen && !hasSubmenuInlinePanel) {
              cancelPendingSubmenuClose();
              setOpenSubmenu(null);
            } else {
              openSubmenuNow('more');
            }
          }}
        >
          <Icon name="more" />
          <span>{copy.more}</span>
          <span className="wb-menu-submenu-caret" aria-hidden="true">
            <Icon name="chevron-right" size={12} />
          </span>
        </button>
        <div
          id={moreSubmenuId}
          ref={(el) => { submenuPanelRefs.current.more = el; }}
          className="wb-menu wb-menu-submenu"
          role="menu"
          aria-label={copy.moreSubmenuAria}
          data-menu-submenu="more"
          data-submenu-side={moreOpen ? submenuPosition.side : undefined}
          hidden={!moreOpen}
          style={moreOpen ? { left: submenuPosition.left, top: submenuPosition.top } : undefined}
          onMouseEnter={cancelPendingSubmenuClose}
          onMouseLeave={scheduleSubmenuClose}
        >
          <div className="wb-menu-submenu-scroll">
            {moreSubmenuItems}
          </div>
        </div>
      </div>,
    );
  } else {
    organizeItems.push(focusButton(true));
    const hostBtn = openHostSessionButton(true);
    if (hostBtn) organizeItems.push(hostBtn);
  }

  // ── Section 3: 清理 (Cleanup) ──────────────────────────────────────────────
  const cleanupItems: ReactNode[] = [];
  if (capabilities.canToggleArchive) {
    cleanupItems.push(
      <button
        key="archive"
        type="button"
        role="menuitem"
        className="wb-menu-item"
        data-menu-top-item=""
        data-workbench-menu-archive=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => setArchived([node.id], !node.data.archived))}
      >
        <Icon name={node.data.archived ? 'unarchive' : 'archive'} />
        <span>{node.data.archived ? copy.unarchiveNode : copy.archiveNode}</span>
      </button>,
    );
  }
  if (capabilities.canDelete) {
    cleanupItems.push(
      <button
        key="delete"
        type="button"
        role="menuitem"
        className="wb-menu-item wb-menu-item--danger is-danger"
        data-menu-top-item=""
        data-workbench-menu-delete=""
        onMouseEnter={onHoverPlainTopItem}
        onClick={run(() => deleteNodes([node.id]), false)}
      >
        <Icon name="trash" /><span>{copy.deleteNode}</span>
      </button>,
    );
  }

  const allSections: Array<{ id: 'explore' | 'organize' | 'cleanup'; label: string; items: ReactNode[] }> = [
    { id: 'explore', label: copy.sectionExplore, items: exploreItems },
    { id: 'organize', label: copy.sectionOrganize, items: organizeItems },
    { id: 'cleanup', label: copy.sectionCleanup, items: cleanupItems },
  ];
  const sections = allSections.filter((section) => section.items.length > 0);

  return (
    <div
      ref={ref}
      className="wb-menu"
      role="menu"
      aria-label={copy.menuAria}
      data-node-context-menu=""
      style={{ left: position.left, top: position.top }}
      onKeyDown={onMenuKeyDown}
    >
      {sections.map((section, idx) => (
        <div key={section.id} className="wb-menu-section-wrap">
          {idx > 0 ? <hr className="wb-menu-sep" aria-hidden="true" /> : null}
          <div
            className="wb-menu-section"
            role="group"
            aria-label={section.label}
            data-menu-section={section.id}
          >
            {section.items}
          </div>
        </div>
      ))}
    </div>
  );
}
