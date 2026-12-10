import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { canRedo, canUndo } from '../lib/history.ts';
import {
  buildDshRestartCommand,
  dismissHostDrift,
  formatHostDriftMessage,
  getHostDriftState,
  probeHostDriftOnce,
  reprobeHostDrift,
  subscribeHostDrift,
} from '../lib/dsh-host-drift.ts';
import { useWorkbench } from '../store.ts';
import { openPhytoryWizardDrawer } from '../lib/phytory-collab-ui-store.ts';
import { listPhytoryRetrosApi, runPhytoryRetroApi, upsertRetroCanvasNode } from '../lib/phytory-retro-client.ts';
import { useDomainModes } from '../lib/domain-extensions.ts';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import {
  clearPendingQuickTaskForDraft,
  isBuiltinPresetId,
} from '../lib/domain-mode-mounting.ts';
import { useHostModelCatalog, useHostPresets } from '../lib/host-environment-port.ts';
import { toCanvasModelId, toSettingsModelId } from '../lib/dsh-model-id.ts';
import { DomainModePresetSelector } from '../components/DomainModePresetSelector.tsx';
import { DomainQuickTasksPopover } from '../components/DomainQuickTasksPopover.tsx';
import { ExecutionChannelPicker } from './ExecutionChannelPicker.tsx';
import { Icon } from './icons.tsx';

export interface CanvasToolbarProps {
  lineageActive?: boolean;
  onToggleLineage?: () => void;
  onNewQuestion?: () => void;
  onPickQuickTask?: (task: DomainQuickTaskDef) => void;
  onImportMaterials?: () => void;
  onQuickSearch?: () => void;
  onFanIn?: () => void;
  pdfInputRef?: RefObject<HTMLInputElement | null>;
  fileInputRef?: RefObject<HTMLInputElement | null>;
  initialToolbarWidth?: number;
  defaultMoreOpen?: boolean;
}

export const CANVAS_TOOLBAR_NARROW_THRESHOLD_PX = 780;
const CANVAS_TOOLBAR_EXTRA_ITEM_WIDTH_PX = 100;

export function shouldCollapseCanvasToolbarHelpers(
  containerWidthPx: number | null | undefined,
  options?: { hasQuickTasks?: boolean; hasHostDrift?: boolean },
): boolean {
  if (typeof containerWidthPx !== 'number' || !Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
    return false;
  }
  const extra = (options?.hasQuickTasks ? CANVAS_TOOLBAR_EXTRA_ITEM_WIDTH_PX : 0)
    + (options?.hasHostDrift ? CANVAS_TOOLBAR_EXTRA_ITEM_WIDTH_PX : 0);
  return containerWidthPx < CANVAS_TOOLBAR_NARROW_THRESHOLD_PX + extra;
}

const MORE_MENU_WIDTH = 248;
const MORE_MENU_ITEM_SELECTOR = '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)';

function computeMoreMenuAnchor(button: HTMLButtonElement): { left: number; top: number } {
  const rect = button.getBoundingClientRect();
  const maxLeft = Math.max(12, window.innerWidth - MORE_MENU_WIDTH - 12);
  return {
    left: Math.max(12, Math.min(rect.right - MORE_MENU_WIDTH, maxLeft)),
    top: rect.bottom + 6,
  };
}

export function CanvasToolbar({
  lineageActive = false,
  onToggleLineage,
  onNewQuestion,
  onPickQuickTask,
  onImportMaterials,
  onQuickSearch,
  initialToolbarWidth,
  defaultMoreOpen = false,
}: CanvasToolbarProps) {
  const history = useWorkbench((state) => state.history);
  const undo = useWorkbench((state) => state.undo);
  const redo = useWorkbench((state) => state.redo);
  const autoLayoutGraph = useWorkbench((state) => state.autoLayoutGraph);
  const hasNodes = useWorkbench((state) => state.nodes.length > 0);
  const hasSelection = useWorkbench((state) => state.selectedId !== null);
  const presentation = useWorkbench((state) => state.presentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const notify = useWorkbench((state) => state.notify);
  const canvasLens = useWorkbench((state) => state.canvasLens);
  const toggleCanvasLens = useWorkbench((state) => state.toggleCanvasLens);
  const hiddenWorkItemIds = useWorkbench((state) => state.hiddenWorkItemIds);
  const restoreHiddenWorkItems = useWorkbench((state) => state.restoreHiddenWorkItems);
  const openTriageCreatePrompt = useWorkbench((state) => state.openTriageCreatePrompt);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const phytoryInitialized = useWorkbench((state) => state.phytorySnapshot?.initialized === true);
  const agentPreset = useWorkbench((state) => state.agentPreset);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentReasoningEffort = useWorkbench((state) => state.agentReasoningEffort);
  const setAgentPreset = useWorkbench((state) => state.setAgentPreset);
  const setAgentModel = useWorkbench((state) => state.setAgentModel);
  const setAgentReasoningEffort = useWorkbench((state) => state.setAgentReasoningEffort);
  const readOnly = useWorkbench((state) => state.readOnly);
  const canvasBlocked = readOnly || presentation || switchingProject;
  const locale = useWorkbench((state) => state.locale);
  const isEn = locale === 'en';
  const domainModes = useDomainModes();

  const presets = useHostPresets(locale);
  const normalizedModel = toCanvasModelId(agentModel);
  const catalog = useHostModelCatalog().catalog;
  const [checkingDrift, setCheckingDrift] = useState(false);

  const [moreOpen, setMoreOpen] = useState(defaultMoreOpen);
  const [moreAnchor, setMoreAnchor] = useState<{ left: number; top: number } | null>(null);
  const [morePortalRoot, setMorePortalRoot] = useState<ShadowRoot | Document | null>(null);
  const [toolbarWidth, setToolbarWidth] = useState<number | null>(initialToolbarWidth ?? null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const hostDrift = useSyncExternalStore(
    subscribeHostDrift,
    getHostDriftState,
    getHostDriftState,
  );

  const activeDomainMode = domainModes.find((mode) => mode.presetId === agentPreset) ?? null;
  const hasQuickTasks = Boolean(activeDomainMode && activeDomainMode.quickTasks.length > 0);
  const showHostDrift = hostDrift.drifted && !hostDrift.dismissed;
  const hasWorkspaceTools = Boolean(phytoryWorkspaceId && phytoryInitialized);
  const overflowViewHelpers = !canvasBlocked && shouldCollapseCanvasToolbarHelpers(toolbarWidth, {
    hasQuickTasks,
    hasHostDrift: showHostDrift,
  });
  const hasActiveOverflowHelper = overflowViewHelpers && ((hasNodes && canvasLens === 'all') || lineageActive);
  const showMoreMenu = !canvasBlocked && (hasWorkspaceTools || hiddenWorkItemIds.length > 0 || overflowViewHelpers);

  useEffect(() => {
    void probeHostDriftOnce();
  }, []);

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el || typeof window === 'undefined') return undefined;
    const readWidth = (fallback?: number) => {
      const measured = el.getBoundingClientRect().width || fallback || 0;
      if (measured > 0) {
        const rounded = Math.round(measured);
        setToolbarWidth((prev) => (prev === rounded ? prev : rounded));
      }
    };
    readWidth();
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => readWidth();
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const observer = new ResizeObserver((entries) => {
      const entryWidth = entries[0]?.contentRect?.width;
      readWidth(entryWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!showMoreMenu) {
      setMoreOpen(false);
    }
  }, [showMoreMenu]);

  useEffect(() => {
    if (!moreOpen || !showMoreMenu) return;
    const rafId = requestAnimationFrame(() => {
      moreMenuRef.current?.querySelector<HTMLButtonElement>(MORE_MENU_ITEM_SELECTOR)?.focus({ preventScroll: true });
    });
    const onPointerDown = (event: MouseEvent) => {
      const path = event.composedPath();
      if (moreMenuRef.current && path.includes(moreMenuRef.current)) return;
      if (moreTriggerRef.current && path.includes(moreTriggerRef.current)) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setMoreOpen(false);
      moreTriggerRef.current?.focus({ preventScroll: true });
    };
    const onResize = () => {
      if (moreTriggerRef.current) {
        setMoreAnchor(computeMoreMenuAnchor(moreTriggerRef.current));
      }
    };
    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [moreOpen, showMoreMenu]);

  const openMoreMenu = () => {
    if (canvasBlocked) return;
    if (moreTriggerRef.current) {
      setMoreAnchor(computeMoreMenuAnchor(moreTriggerRef.current));
      setMorePortalRoot(moreTriggerRef.current.getRootNode() as ShadowRoot | Document);
    }
    setMoreOpen(true);
  };

  const handleToggleMoreMenu = () => {
    if (canvasBlocked) return;
    if (!moreOpen) {
      openMoreMenu();
    } else {
      setMoreOpen(false);
    }
  };

  const closeMoreAndFocusTrigger = () => {
    setMoreOpen(false);
    requestAnimationFrame(() => {
      moreTriggerRef.current?.focus({ preventScroll: true });
    });
  };

  const handleMoreMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      setMoreOpen(false);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    event.preventDefault();
    const items = [...(moreMenuRef.current?.querySelectorAll<HTMLButtonElement>(MORE_MENU_ITEM_SELECTOR) ?? [])];
    if (items.length === 0) return;
    const root = moreMenuRef.current?.getRootNode();
    const activeEl = (root instanceof ShadowRoot || root instanceof Document)
      ? (root.activeElement as HTMLButtonElement | null)
      : null;
    const current = activeEl ? items.indexOf(activeEl) : -1;
    let next = current;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowDown') next = (current + 1) % items.length;
    else next = (current - 1 + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };

  const handleOpenRetro = () => {
    setMoreOpen(false);
    if (canvasBlocked || !phytoryWorkspaceId) return;
    void (async () => {
      try {
        const listed = await listPhytoryRetrosApi(phytoryWorkspaceId);
        const report = listed.reports.length > 0
          ? listed.reports[0]
          : (await runPhytoryRetroApi({ workspaceId: phytoryWorkspaceId })).retro;
        useWorkbench.setState((state) => {
          if (state.readOnly || state.presentation || state.switchingProject) return state;
          return {
            nodes: upsertRetroCanvasNode(state.nodes, phytoryWorkspaceId, report),
            dirty: true,
            revision: state.revision + 1,
          };
        });
        notify(
          'success',
          isEn
            ? `Projected read-only retro proposal card: ${report.artifactPath}`
            : `已投影只读复盘提案卡：${report.artifactPath}`,
        );
      } catch (error) {
        notify(
          'error',
          error instanceof Error ? error.message : (isEn ? 'Failed to run /retro proposal' : '发起 /retro 复盘失败'),
        );
      }
    })();
  };

  const handleOpenWizard = () => {
    setMoreOpen(false);
    if (canvasBlocked) return;
    openPhytoryWizardDrawer({});
  };

  const handleRestoreHidden = () => {
    setMoreOpen(false);
    if (canvasBlocked) return;
    restoreHiddenWorkItems();
  };

  const handleDriftAction = async () => {
    if (checkingDrift) return;
    setCheckingDrift(true);
    try {
      const stillDrifted = await reprobeHostDrift();
      if (!stillDrifted) {
        notify('success', isEn ? 'Local backend service is ready' : '本地后端服务已就绪');
        return;
      }
      const cmd = buildDshRestartCommand();
      let copied = false;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(cmd);
          copied = true;
        } catch {
          copied = false;
        }
      }
      notify(
        'info',
        copied
          ? (isEn
            ? `Copied restart command: ${cmd} (restart once to sync backend plugins)`
            : `已复制重启命令：${cmd}（重启一次即可启用后端插件热更新）`)
          : (isEn
            ? `Run in terminal: ${cmd} (restart once to sync backend plugins)`
            : `请在终端运行：${cmd}（重启一次即可启用后端插件热更新）`),
      );
    } finally {
      setCheckingDrift(false);
    }
  };

  const morePortalTarget = morePortalRoot instanceof Document ? morePortalRoot.body : morePortalRoot;

  const handleSelectToolbarPreset = (nextPresetId: string) => {
    if (canvasBlocked) return;
    setAgentPreset(nextPresetId);
    if (isBuiltinPresetId(nextPresetId)) {
      const wb = useWorkbench.getState();
      if (wb.selectedId) {
        const selectedNode = wb.nodes.find((item) => item.id === wb.selectedId);
        if (selectedNode && !selectedNode.data.dshPreset) {
          clearPendingQuickTaskForDraft(selectedNode.id);
        }
      }
    }
  };

  const moreMenuLabel = overflowViewHelpers
    ? (hasWorkspaceTools || hiddenWorkItemIds.length > 0
      ? (isEn ? 'More canvas & workspace tools' : '更多画布与工作区工具')
      : (isEn ? 'More view tools' : '更多视图工具'))
    : (isEn ? 'More workspace tools' : '更多工作区工具');

  const moreMenuNode = showMoreMenu && moreOpen ? (
    <div
      ref={moreMenuRef}
      className="wb-portal-popover wb-toolbar-more-menu nodrag nopan nowheel"
      data-toolbar-more-menu=""
      role="menu"
      aria-label={moreMenuLabel}
      style={moreAnchor ? { left: moreAnchor.left, top: moreAnchor.top } : undefined}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={handleMoreMenuKeyDown}
    >
      {overflowViewHelpers ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="wb-toolbar-more-item"
            data-workbench-action="layout"
            disabled={canvasBlocked}
            onClick={() => {
              if (!canvasBlocked) autoLayoutGraph();
              closeMoreAndFocusTrigger();
            }}
          >
            <span className="wb-toolbar-more-item-head">
              <span className="wb-toolbar-more-item-title">{isEn ? 'Auto-layout' : '整理布局'}</span>
            </span>
            <span className="wb-toolbar-more-item-desc">
              {isEn ? 'Arrange canvas nodes horizontally' : '自动横向排布画布节点'}
            </span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={canvasLens === 'all'}
            className={`wb-toolbar-more-item${hasNodes && canvasLens === 'all' ? ' is-active' : ''}`}
            disabled={!hasNodes}
            data-canvas-lens-toggle=""
            data-canvas-lens={canvasLens}
            onClick={() => {
              if (hasNodes) toggleCanvasLens();
              closeMoreAndFocusTrigger();
            }}
          >
            <span className="wb-toolbar-more-item-head">
              <span className="wb-toolbar-more-item-title">
                {canvasLens === 'frontier'
                  ? (isEn ? 'Frontier spotlight' : '前沿聚光')
                  : (isEn ? 'Show all' : '全量共存')}
              </span>
              {hasNodes && canvasLens === 'all' ? <Icon name="check" size={13} /> : null}
            </span>
            <span className="wb-toolbar-more-item-desc">
              {!hasNodes
                ? (isEn ? 'Add nodes to switch between frontier and all' : '添加节点后可切换前沿聚光与全量共存')
                : (canvasLens === 'frontier'
                  ? (isEn ? 'Focusing frontier; click to show all' : '当前聚焦前沿，点击切换全量共存')
                  : (isEn ? 'Showing all nodes; click for frontier spotlight' : '当前全量共存，点击切回前沿聚光'))}
            </span>
          </button>
          {onToggleLineage ? (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={lineageActive}
              className={`wb-toolbar-more-item${lineageActive ? ' is-active' : ''}`}
              disabled={!hasSelection}
              data-highlight-lineage=""
              onClick={() => {
                onToggleLineage();
                closeMoreAndFocusTrigger();
              }}
            >
              <span className="wb-toolbar-more-item-head">
                <span className="wb-toolbar-more-item-title">{isEn ? 'Lineage path' : '来源路径'}</span>
                {lineageActive ? <Icon name="check" size={13} /> : null}
              </span>
              <span className="wb-toolbar-more-item-desc">
                {hasSelection
                  ? (isEn ? 'Highlight upstream & downstream provenance' : '高亮选中节点的上下游溯源')
                  : (isEn ? 'Select a node first' : '请先选中节点')}
              </span>
            </button>
          ) : null}
          {hasWorkspaceTools || hiddenWorkItemIds.length > 0 ? (
            <div className="wb-toolbar-more-sep" role="separator" />
          ) : null}
        </>
      ) : null}
      {hasWorkspaceTools ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="wb-toolbar-more-item"
            data-canvas-open-retro=""
            onClick={handleOpenRetro}
          >
            <span className="wb-toolbar-more-item-title">{isEn ? 'Retro proposal' : '复盘提案'}</span>
            <span className="wb-toolbar-more-item-desc">
              {isEn ? 'Run read-only /retro proposal' : '发起 /retro 只读复盘提案'}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wb-toolbar-more-item"
            data-canvas-open-wizard=""
            onClick={handleOpenWizard}
          >
            <span className="wb-toolbar-more-item-title">{isEn ? 'Human wizard' : '人工向导'}</span>
            <span className="wb-toolbar-more-item-desc">
              {isEn ? 'Open zero-touch /wizard setup' : '打开 /wizard 密钥零经手向导'}
            </span>
          </button>
        </>
      ) : null}
      {hasWorkspaceTools && hiddenWorkItemIds.length > 0 ? (
        <div className="wb-toolbar-more-sep" role="separator" />
      ) : null}
      {hiddenWorkItemIds.length > 0 ? (
        <button
          type="button"
          role="menuitem"
          className="wb-toolbar-more-item"
          data-restore-hidden-work-items=""
          onClick={handleRestoreHidden}
        >
          <span className="wb-toolbar-more-item-title">
            {isEn
              ? `Restore hidden (${hiddenWorkItemIds.length})`
              : `恢复隐藏（${hiddenWorkItemIds.length}）`}
          </span>
          <span className="wb-toolbar-more-item-desc">
            {isEn ? 'Restore hidden work-item views on this canvas' : '恢复当前画布中已隐藏的工作项视图'}
          </span>
        </button>
      ) : null}
    </div>
  ) : null;

  return (
    <div
      ref={toolbarRef}
      className={`wb-canvas-toolbar wb-canvas-toolbar--proto${overflowViewHelpers ? ' is-narrow' : ''}`}
      data-workbench-toolbar=""
      data-toolbar-overflow-collapsed={overflowViewHelpers ? 'true' : 'false'}
      role="toolbar"
      aria-label={isEn ? 'Canvas tools' : '画布工具'}
    >
      <button
        type="button"
        className="wb-toolbar-icon-btn"
        data-workbench-action="undo"
        disabled={canvasBlocked || !canUndo(history)}
        data-tooltip={isEn ? 'Undo (⌘Z)' : '撤销（⌘Z）'}
        aria-label={isEn ? 'Undo' : '撤销'}
        onClick={() => {
          if (!canvasBlocked) undo();
        }}
      >
        <Icon name="undo" />
      </button>
      <button
        type="button"
        className="wb-toolbar-icon-btn"
        data-workbench-action="redo"
        disabled={canvasBlocked || !canRedo(history)}
        data-tooltip={isEn ? 'Redo (⇧⌘Z)' : '重做（⇧⌘Z）'}
        aria-label={isEn ? 'Redo' : '重做'}
        onClick={() => {
          if (!canvasBlocked) redo();
        }}
      >
        <Icon name="redo" />
      </button>
      <span className="wb-toolbar-sep" aria-hidden="true" />
      {!canvasBlocked && onNewQuestion ? (
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--accent"
          data-canvas-new-question=""
          onClick={() => {
            if (!canvasBlocked) onNewQuestion();
          }}
        >
          <Icon name="spark" /><span>{isEn ? 'New chat' : '新建对话'}</span>
        </button>
      ) : null}
      {!canvasBlocked && onImportMaterials ? (
        <button
          type="button"
          className="wb-toolbar-icon-btn"
          data-research-materials-trigger=""
          data-tooltip={isEn ? 'Add reference source' : '添加引用资料'}
          aria-label={isEn ? 'Add reference source' : '添加引用资料'}
          onClick={() => {
            if (!canvasBlocked) onImportMaterials();
          }}
        >
          <Icon name="paperclip" />
        </button>
      ) : null}
      {!canvasBlocked ? (
        <button
          type="button"
          className="wb-toolbar-icon-btn"
          data-canvas-new-triage=""
          data-tooltip={isEn ? 'New triage item (or run /triage)' : '新建接诊单（或启动 /triage 分诊）'}
          aria-label={isEn ? 'New triage item' : '新建接诊单'}
          onClick={() => {
            if (!canvasBlocked) openTriageCreatePrompt();
          }}
        >
          <Icon name="triage" />
        </button>
      ) : null}
      {!canvasBlocked ? (
        <>
          <span className="wb-toolbar-sep" aria-hidden="true" />
          <div
            className="wb-toolbar-channel-group nodrag nopan"
            data-canvas-default-channel-group=""
            role="group"
            aria-label={isEn ? 'Canvas default execution channel' : '画布默认执行通道'}
          >
            <DomainModePresetSelector
              scope="toolbar"
              value={agentPreset}
              presets={presets}
              domainModes={domainModes}
              locale={locale}
              disabled={canvasBlocked}
              onSelect={handleSelectToolbarPreset}
            />
            {activeDomainMode && activeDomainMode.quickTasks.length > 0 ? (
              <DomainQuickTasksPopover
                scope="toolbar"
                modeName={activeDomainMode.name}
                capabilities={activeDomainMode.capabilities}
                quickTasks={activeDomainMode.quickTasks}
                locale={locale}
                disabled={canvasBlocked}
                onSelectQuickTask={(task) => {
                  if (canvasBlocked) return;
                  if (onPickQuickTask) {
                    onPickQuickTask(task);
                  }
                }}
              />
            ) : null}
            <ExecutionChannelPicker
              catalog={catalog}
              modelId={normalizedModel}
              reasoningEffort={agentReasoningEffort}
              locale={locale}
              disabled={canvasBlocked}
              onSelectModel={(nextModel, nextEffort) => {
                if (canvasBlocked) return;
                setAgentModel(toSettingsModelId(nextModel));
                if (nextEffort !== agentReasoningEffort) {
                  setAgentReasoningEffort(nextEffort);
                }
              }}
              onSelectReasoningEffort={(nextEffort) => {
                if (canvasBlocked) return;
                setAgentReasoningEffort(nextEffort);
              }}
            />
          </div>
        </>
      ) : null}
      <span className="wb-spacer" />
      {!overflowViewHelpers ? (
        <>
          <button
            type="button"
            className="wb-toolbar-icon-btn"
            data-workbench-action="layout"
            disabled={canvasBlocked}
            data-tooltip={isEn ? 'Auto-layout (horizontal arrange)' : '整理布局（自动横向排布）'}
            aria-label={isEn ? 'Auto-layout' : '整理布局'}
            onClick={() => {
              if (!canvasBlocked) autoLayoutGraph();
            }}
          >
            <Icon name="layout" />
          </button>
          <button
            type="button"
            className={`wb-toolbar-icon-btn${hasNodes && canvasLens === 'all' ? ' is-pressed' : ''}`}
            aria-pressed={canvasLens === 'all'}
            disabled={!hasNodes}
            data-canvas-lens-toggle=""
            data-canvas-lens={canvasLens}
            data-tooltip={!hasNodes
              ? (isEn
                ? 'Frontier spotlight (available after adding nodes; switches between frontier and all)'
                : '前沿聚光（添加节点后可用，用于切换前沿聚光与全量共存）')
              : (canvasLens === 'frontier'
                ? (isEn ? 'Frontier spotlight (click to show all)' : '前沿聚光（点击切换全量共存）')
                : (isEn ? 'Show all (click for frontier spotlight)' : '全量共存（点击切回前沿聚光）'))}
            aria-label={canvasLens === 'frontier'
              ? (isEn ? 'Frontier spotlight' : '前沿聚光')
              : (isEn ? 'Show all' : '全量共存')}
            onClick={() => {
              if (hasNodes) toggleCanvasLens();
            }}
          >
            <Icon name="spotlight" />
          </button>
          {onToggleLineage ? (
            <button
              type="button"
              className={`wb-toolbar-icon-btn${lineageActive ? ' is-pressed' : ''}`}
              aria-pressed={lineageActive}
              disabled={!hasSelection}
              data-highlight-lineage=""
              data-tooltip={hasSelection
                ? (isEn ? 'Lineage path (highlight upstream & downstream)' : '来源路径（高亮上下游溯源）')
                : (isEn ? 'Lineage path (select a node first)' : '来源路径（请先选中节点）')}
              aria-label={isEn ? 'Lineage path' : '来源路径'}
              onClick={onToggleLineage}
            >
              <Icon name="lineage" />
            </button>
          ) : null}
        </>
      ) : null}
      {showMoreMenu ? (
        <button
          ref={moreTriggerRef}
          type="button"
          className={`wb-toolbar-icon-btn wb-toolbar-more-btn${moreOpen || hasActiveOverflowHelper ? ' is-pressed' : ''}`}
          aria-expanded={moreOpen}
          aria-haspopup="menu"
          data-toolbar-more-trigger=""
          data-tooltip={moreOpen ? undefined : moreMenuLabel}
          aria-label={moreMenuLabel}
          onClick={handleToggleMoreMenu}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' && !moreOpen) {
              event.preventDefault();
              openMoreMenu();
            }
          }}
        >
          <Icon name="more" />
          {hiddenWorkItemIds.length > 0 ? (
            <span className="wb-toolbar-badge">{hiddenWorkItemIds.length}</span>
          ) : hasActiveOverflowHelper ? (
            <span className="wb-toolbar-badge wb-toolbar-badge--dot" data-toolbar-overflow-active="" aria-hidden="true" />
          ) : null}
        </button>
      ) : null}
      {moreMenuNode
        ? (moreAnchor && morePortalTarget
          ? createPortal(moreMenuNode, morePortalTarget)
          : (defaultMoreOpen ? moreMenuNode : null))
        : null}
      {showHostDrift ? (
        <span
          className="wb-host-drift-pill"
          role="status"
          data-host-drift-notice=""
          data-tooltip={formatHostDriftMessage(locale)}
        >
          <button
            type="button"
            className="wb-host-drift-action"
            data-host-drift-action=""
            disabled={checkingDrift}
            onClick={() => void handleDriftAction()}
          >
            {checkingDrift
              ? (isEn ? 'Checking…' : '检测中…')
              : (isEn ? 'Restart local service' : '本地服务需重启同步')}
          </button>
          <button
            type="button"
            className="wb-host-drift-dismiss"
            data-host-drift-dismiss=""
            aria-label={isEn ? 'Dismiss host restart notice' : '忽略插件重启提示'}
            onClick={dismissHostDrift}
          >
            ×
          </button>
        </span>
      ) : null}
      {onQuickSearch ? (
        <>
          <span className="wb-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="wb-toolbar-icon-btn"
            data-canvas-quick-search-trigger=""
            data-tooltip={isEn ? 'Quick search nodes or commands (⌘K)' : '速查节点或命令（⌘K）'}
            aria-label={isEn ? 'Quick search' : '速查'}
            onClick={onQuickSearch}
          >
            <Icon name="search" />
          </button>
        </>
      ) : null}
    </div>
  );
}
