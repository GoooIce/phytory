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
  getHostDriftState,
  probeHostDriftOnce,
  reprobeHostDrift,
  subscribeHostDrift,
} from '../lib/dsh-host-drift.ts';
import { useWorkbench } from '../store.ts';
import { openPhytoryWizardDrawer } from '../lib/phytory-collab-ui-store.ts';
import { listPhytoryRetrosApi, runPhytoryRetroApi, upsertRetroCanvasNode } from '../lib/phytory-retro-client.ts';
import { useDomainExtensions, useDomainModes } from '../lib/domain-extensions.ts';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import {
  clearPendingQuickTaskForDraft,
  isBuiltinPresetId,
} from '../lib/domain-mode-mounting.ts';
import {
  getAvailableDshModelCatalog,
  getFallbackDshPresets,
  listAvailableDshPresets,
} from '../lib/canvas-turn/index.ts';
import { toCanvasModelId, toSettingsModelId } from '../lib/dsh-model-id.ts';
import type { DshPresetOption, HostModelCatalog } from '../lib/host-bridge.ts';
import { DEFAULT_AGENT_MODEL } from '../lib/settings.ts';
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
}

const MORE_MENU_WIDTH = 240;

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
  const domainExtensions = useDomainExtensions();
  const domainModes = useDomainModes();

  const [presets, setPresets] = useState<DshPresetOption[]>(() => getFallbackDshPresets(locale));
  const normalizedModel = toCanvasModelId(agentModel);
  const [catalog, setCatalog] = useState<HostModelCatalog>(() => ({
    models: [
      {
        id: DEFAULT_AGENT_MODEL,
        name: locale === 'en' ? 'Host default model' : '宿主默认模型',
        provider: 'dsh',
      },
    ],
    defaultSelection: null,
  }));
  const [checkingDrift, setCheckingDrift] = useState(false);

  const [moreOpen, setMoreOpen] = useState(false);
  const [moreAnchor, setMoreAnchor] = useState<{ left: number; top: number } | null>(null);
  const [morePortalRoot, setMorePortalRoot] = useState<ShadowRoot | Document | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const hasWorkspaceTools = Boolean(phytoryWorkspaceId && phytoryInitialized);
  const showMoreMenu = !canvasBlocked && (hasWorkspaceTools || hiddenWorkItemIds.length > 0);

  const hostDrift = useSyncExternalStore(
    subscribeHostDrift,
    getHostDriftState,
    getHostDriftState,
  );

  useEffect(() => {
    void probeHostDriftOnce();
  }, []);

  useEffect(() => {
    let active = true;
    setPresets(getFallbackDshPresets(locale));
    void listAvailableDshPresets(locale).then((list) => {
      if (active && list.length > 0) setPresets(list);
    });
    void getAvailableDshModelCatalog().then((nextCatalog) => {
      if (active && (nextCatalog.models.length > 0 || nextCatalog.defaultSelection !== null)) {
        setCatalog(nextCatalog);
      }
    });
    return () => { active = false; };
  }, [domainExtensions, locale]);

  useEffect(() => {
    if (!showMoreMenu) {
      setMoreOpen(false);
    }
  }, [showMoreMenu]);

  useEffect(() => {
    if (!moreOpen || !showMoreMenu) return;
    moreMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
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
      moreTriggerRef.current?.focus();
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
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [moreOpen, showMoreMenu]);

  const handleToggleMoreMenu = () => {
    if (canvasBlocked) return;
    if (!moreOpen && moreTriggerRef.current) {
      setMoreAnchor(computeMoreMenuAnchor(moreTriggerRef.current));
      setMorePortalRoot(moreTriggerRef.current.getRootNode() as ShadowRoot | Document);
    }
    setMoreOpen((prev) => !prev);
  };

  const handleMoreMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    event.preventDefault();
    const items = [...(moreMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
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
    items[next]?.focus();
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
        notify('success', `已投影只读复盘提案卡：${report.artifactPath}`);
      } catch (error) {
        notify('error', error instanceof Error ? error.message : '发起 /retro 复盘失败');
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
        notify('success', '本地后端服务已就绪');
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
          ? `已复制重启命令：${cmd}（重启一次即可启用后端插件热更新）`
          : `请在终端运行：${cmd}（重启一次即可启用后端插件热更新）`,
      );
    } finally {
      setCheckingDrift(false);
    }
  };

  const activeDomainMode = domainModes.find((mode) => mode.presetId === agentPreset) ?? null;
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

  return (
    <div className="wb-canvas-toolbar wb-canvas-toolbar--proto" data-workbench-toolbar="" role="toolbar" aria-label="画布工具">
      <button
        type="button"
        className="wb-toolbar-icon-btn"
        data-workbench-action="undo"
        disabled={canvasBlocked || !canUndo(history)}
        data-tooltip="撤销（⌘Z）"
        aria-label="撤销"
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
        data-tooltip="重做（⇧⌘Z）"
        aria-label="重做"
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
          <Icon name="spark" /><span>新建对话</span>
        </button>
      ) : null}
      {!canvasBlocked && onImportMaterials ? (
        <button
          type="button"
          className="wb-toolbar-icon-btn"
          data-research-materials-trigger=""
          data-tooltip="添加引用资料"
          aria-label="添加引用资料"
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
          data-tooltip="新建接诊单（或启动 /triage 分诊）"
          aria-label="新建接诊单"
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
            aria-label="画布默认执行通道"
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
      <button
        type="button"
        className="wb-toolbar-icon-btn"
        data-workbench-action="layout"
        disabled={canvasBlocked}
        data-tooltip="整理布局（自动横向排布）"
        aria-label="整理布局"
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
          ? '前沿聚光（添加节点后可用，用于切换前沿聚光与全量共存）'
          : (canvasLens === 'frontier' ? '前沿聚光（点击切换全量共存）' : '全量共存（点击切回前沿聚光）')}
        aria-label={canvasLens === 'frontier' ? '前沿聚光' : '全量共存'}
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
          data-tooltip={hasSelection ? '来源路径（高亮上下游溯源）' : '来源路径（请先选中节点）'}
          aria-label="来源路径"
          onClick={onToggleLineage}
        >
          <Icon name="lineage" />
        </button>
      ) : null}
      {showMoreMenu ? (
        <button
          ref={moreTriggerRef}
          type="button"
          className={`wb-toolbar-icon-btn wb-toolbar-more-btn${moreOpen ? ' is-pressed' : ''}`}
          aria-expanded={moreOpen}
          aria-haspopup="menu"
          data-toolbar-more-trigger=""
          data-tooltip={moreOpen ? undefined : '更多工作区工具'}
          aria-label="更多工作区工具"
          onClick={handleToggleMoreMenu}
        >
          <Icon name="more" />
          {hiddenWorkItemIds.length > 0 ? (
            <span className="wb-toolbar-badge">{hiddenWorkItemIds.length}</span>
          ) : null}
        </button>
      ) : null}
      {showMoreMenu && moreOpen && moreAnchor && morePortalTarget ? createPortal(
        <div
          ref={moreMenuRef}
          className="wb-portal-popover wb-toolbar-more-menu nodrag nopan nowheel"
          data-toolbar-more-menu=""
          role="menu"
          aria-label="更多工作区工具"
          style={{ left: moreAnchor.left, top: moreAnchor.top }}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={handleMoreMenuKeyDown}
        >
          {hasWorkspaceTools ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="wb-toolbar-more-item"
                data-canvas-open-retro=""
                onClick={handleOpenRetro}
              >
                <span className="wb-toolbar-more-item-title">复盘提案</span>
                <span className="wb-toolbar-more-item-desc">发起 /retro 只读复盘提案</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="wb-toolbar-more-item"
                data-canvas-open-wizard=""
                onClick={handleOpenWizard}
              >
                <span className="wb-toolbar-more-item-title">人工向导</span>
                <span className="wb-toolbar-more-item-desc">打开 /wizard 密钥零经手向导</span>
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
              <span className="wb-toolbar-more-item-title">恢复隐藏（{hiddenWorkItemIds.length}）</span>
              <span className="wb-toolbar-more-item-desc">恢复当前画布中已隐藏的工作项视图</span>
            </button>
          ) : null}
        </div>,
        morePortalTarget,
      ) : null}
      {hostDrift.drifted && !hostDrift.dismissed ? (
        <span
          className="wb-host-drift-pill"
          role="status"
          data-host-drift-notice=""
          title={hostDrift.message}
        >
          <button
            type="button"
            className="wb-host-drift-action"
            data-host-drift-action=""
            disabled={checkingDrift}
            onClick={() => void handleDriftAction()}
          >
            {checkingDrift ? '检测中…' : '本地服务需重启同步'}
          </button>
          <button
            type="button"
            className="wb-host-drift-dismiss"
            data-host-drift-dismiss=""
            aria-label="忽略插件重启提示"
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
            data-tooltip="速查节点或命令（⌘K）"
            aria-label="速查"
            onClick={onQuickSearch}
          >
            <Icon name="search" />
          </button>
        </>
      ) : null}
    </div>
  );
}
