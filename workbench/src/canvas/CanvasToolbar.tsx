import { type RefObject, useEffect, useState, useSyncExternalStore } from 'react';
import { canRedo, canUndo } from '../lib/history.ts';
import { tierLabel } from '../lib/zoom.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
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
import { useDomainExtensions } from '../lib/domain-extensions.ts';
import {
  getFallbackDshPresets,
  listAvailableDshModels,
  listAvailableDshPresets,
} from '../lib/dsh-canvas-session.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import { formatModelOptionLabel, getModelHealth, subscribeModelHealth } from '../lib/dsh-model-health.ts';
import type { DshPresetOption, HostModel } from '../lib/host-bridge.ts';
import { Icon } from './icons.tsx';
import { ResearchWorkspaceConvention } from './ResearchWorkspaceConvention.tsx';

export interface CanvasToolbarProps {
  lineageActive?: boolean;
  onToggleLineage?: () => void;
  onNewQuestion?: () => void;
  onImportMaterials?: () => void;
  onQuickSearch?: () => void;
  onFanIn?: () => void;
  pdfInputRef?: RefObject<HTMLInputElement | null>;
  fileInputRef?: RefObject<HTMLInputElement | null>;
}

export function CanvasToolbar({
  lineageActive = false,
  onToggleLineage,
  onNewQuestion,
  onImportMaterials,
  onQuickSearch,
  onFanIn,
}: CanvasToolbarProps) {
  const history = useWorkbench((state) => state.history);
  const undo = useWorkbench((state) => state.undo);
  const redo = useWorkbench((state) => state.redo);
  const autoLayoutGraph = useWorkbench((state) => state.autoLayoutGraph);
  const tier = useZoomTier();
  const selectedIds = useWorkbench(state => state.selectedIds);
  const hasSelection = useWorkbench(state => state.selectedId !== null);
  const presentation = useWorkbench(state => state.presentation);
  const notify = useWorkbench(state => state.notify);
  const canvasLens = useWorkbench(state => state.canvasLens);
  const toggleCanvasLens = useWorkbench(state => state.toggleCanvasLens);
  const hiddenWorkItemIds = useWorkbench(state => state.hiddenWorkItemIds);
  const restoreHiddenWorkItems = useWorkbench(state => state.restoreHiddenWorkItems);
  const openTriageCreatePrompt = useWorkbench(state => state.openTriageCreatePrompt);
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const phytoryInitialized = useWorkbench(state => state.phytorySnapshot?.initialized === true);
  const agentPreset = useWorkbench(state => state.agentPreset);
  const agentModel = useWorkbench(state => state.agentModel);
  const setAgentPreset = useWorkbench(state => state.setAgentPreset);
  const setAgentModel = useWorkbench(state => state.setAgentModel);
  const readOnly = useWorkbench(state => state.readOnly);
  const domainExtensions = useDomainExtensions();
  const [presets, setPresets] = useState<DshPresetOption[]>(() => getFallbackDshPresets());
  const normalizedModel = toCanvasModelId(agentModel);
  const [models, setModels] = useState<HostModel[]>(() => [
    { id: normalizedModel, name: normalizedModel === 'harness/agent' ? '宿主默认模型' : normalizedModel, provider: 'dsh' },
  ]);
  const [checkingDrift, setCheckingDrift] = useState(false);
  const activeModelHealth = useSyncExternalStore(
    subscribeModelHealth,
    () => getModelHealth(normalizedModel),
    () => null,
  );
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
    setPresets(getFallbackDshPresets());
    void listAvailableDshPresets().then((list) => {
      if (active && list.length > 0) setPresets(list);
    });
    void listAvailableDshModels().then((list) => {
      if (active && list.length > 0) setModels(list);
    });
    return () => { active = false; };
  }, [domainExtensions]);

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

  return (
    <div className="wb-canvas-toolbar wb-canvas-toolbar--proto" data-workbench-toolbar="" role="toolbar" aria-label="画布工具">
      <button
        type="button"
        className="wb-toolbar-btn"
        data-workbench-action="undo"
        disabled={!canUndo(history)}
        title="撤销（⌘Z）"
        data-tooltip="撤销（⌘Z）"
        aria-label="撤销"
        onClick={undo}
      >
        <Icon name="undo" />
      </button>
      <button
        type="button"
        className="wb-toolbar-btn"
        data-workbench-action="redo"
        disabled={!canRedo(history)}
        title="重做（⇧⌘Z）"
        data-tooltip="重做（⇧⌘Z）"
        aria-label="重做"
        onClick={redo}
      >
        <Icon name="redo" />
      </button>
      <span className="wb-toolbar-sep" aria-hidden="true" />
      {!presentation && onNewQuestion ? (
        <button type="button" className="wb-toolbar-btn wb-toolbar-btn--accent" data-canvas-new-question="" onClick={onNewQuestion}>
          <Icon name="spark" /><span>新建对话</span>
        </button>
      ) : null}
      {!presentation && onImportMaterials ? (
        <button
          type="button"
          className="wb-toolbar-btn"
          data-research-materials-trigger=""
          onClick={onImportMaterials}
        >
          <Icon name="paperclip" /><span>导入材料</span>
        </button>
      ) : null}
      {!presentation ? (
        <button
          type="button"
          className="wb-toolbar-btn"
          data-canvas-new-triage=""
          title="手动新建接诊单或启动 /triage 交互分诊"
          onClick={openTriageCreatePrompt}
        >
          <span>新建接诊单</span>
        </button>
      ) : null}
      {selectedIds.length > 1 && onFanIn ? (
        <button type="button" className="wb-toolbar-btn" data-canvas-fan-in="" onClick={onFanIn}>
          合并提问
        </button>
      ) : null}
      <span className="wb-toolbar-sep" aria-hidden="true" />
      {!presentation ? (
        <div
          className="wb-toolbar-channel-group nodrag nopan"
          data-canvas-default-channel-group=""
          role="group"
          aria-label="画布默认执行通道"
        >
          {presets.length >= 2 ? (
            <select
              className="wb-dsh-select wb-toolbar-channel-select"
              aria-label="默认执行模式"
              data-toolbar-preset-select=""
              disabled={readOnly}
              value={agentPreset}
              onChange={(event) => setAgentPreset(event.target.value)}
            >
              {presets.map((item) => (
                <option key={item.id} value={item.id} title={item.description}>
                  {item.name}
                </option>
              ))}
              {!presets.some((item) => item.id === agentPreset) ? (
                <option value={agentPreset}>{agentPreset}</option>
              ) : null}
            </select>
          ) : null}
          <select
            className="wb-dsh-select wb-toolbar-channel-select"
            aria-label="默认模型"
            data-toolbar-model-select=""
            disabled={readOnly}
            value={normalizedModel}
            onChange={(event) => setAgentModel(event.target.value)}
          >
            {models.map((item) => (
              <option key={item.id} value={item.id}>
                {formatModelOptionLabel(item.name || item.id, getModelHealth(item.id))}
              </option>
            ))}
            {!models.some((item) => item.id === normalizedModel) ? (
              <option value={normalizedModel}>
                {formatModelOptionLabel(normalizedModel, activeModelHealth)}
              </option>
            ) : null}
          </select>
        </div>
      ) : null}
      <span className="wb-toolbar-sep" aria-hidden="true" />
      <ResearchWorkspaceConvention />
      <button
        type="button"
        className="wb-toolbar-btn"
        data-workbench-action="layout"
        title="自动横向布局"
        data-tooltip="自动横向布局"
        onClick={autoLayoutGraph}
      >
        <Icon name="layout" /><span>整理布局</span>
      </button>
      <button
        type="button"
        className={`wb-toolbar-btn${canvasLens === 'all' ? ' is-pressed' : ''}`}
        aria-pressed={canvasLens === 'all'}
        data-canvas-lens-toggle=""
        data-canvas-lens={canvasLens}
        title={canvasLens === 'frontier' ? '当前为前沿聚光模式，点击切换为全量共存' : '当前为全量共存模式，点击切回前沿聚光'}
        onClick={toggleCanvasLens}
      >
        <span>{canvasLens === 'frontier' ? '前沿聚光' : '全量共存'}</span>
      </button>
      {phytoryWorkspaceId && phytoryInitialized ? (
        <button
          type="button"
          className="wb-toolbar-btn"
          data-canvas-open-retro=""
          title="在 Fresh 只读会话发起 /retro 复盘并投影可勾选 diff 提案卡"
          onClick={() => {
            void (async () => {
              try {
                const listed = await listPhytoryRetrosApi(phytoryWorkspaceId);
                const report = listed.reports.length > 0
                  ? listed.reports[0]
                  : (await runPhytoryRetroApi({ workspaceId: phytoryWorkspaceId })).retro;
                useWorkbench.setState((state) => ({
                  nodes: upsertRetroCanvasNode(state.nodes, phytoryWorkspaceId, report),
                  dirty: true,
                  revision: state.revision + 1,
                }));
                notify('success', `已投影只读复盘提案卡：${report.artifactPath}`);
              } catch (error) {
                notify('error', error instanceof Error ? error.message : '发起 /retro 复盘失败');
              }
            })();
          }}
        >
          <span>复盘提案</span>
        </button>
      ) : null}
      {phytoryWorkspaceId && phytoryInitialized ? (
        <button
          type="button"
          className="wb-toolbar-btn"
          data-canvas-open-wizard=""
          title="打开密钥零经手人工向导抽屉（/wizard）"
          onClick={() => openPhytoryWizardDrawer({})}
        >
          <span>人工向导</span>
        </button>
      ) : null}
      {hiddenWorkItemIds.length > 0 ? (
        <button
          type="button"
          className="wb-toolbar-btn"
          data-restore-hidden-work-items=""
          title="恢复当前画布中已隐藏的工作项视图"
          onClick={restoreHiddenWorkItems}
        >
          <span>恢复隐藏（{hiddenWorkItemIds.length}）</span>
        </button>
      ) : null}
      {onToggleLineage ? (
        <button
          type="button"
          className={`wb-toolbar-btn${lineageActive ? ' is-pressed' : ''}`}
          aria-pressed={lineageActive}
          disabled={!hasSelection}
          data-highlight-lineage=""
          onClick={onToggleLineage}
        >
          来源路径
        </button>
      ) : null}
      <span className="wb-spacer" />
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
        <button
          type="button"
          className="wb-toolbar-btn"
          data-canvas-quick-search-trigger=""
          title="搜索画布节点或命令（⌘K）"
          onClick={onQuickSearch}
        >
          <span>速查 ⌘K</span>
        </button>
      ) : null}
      <span className="wb-toolbar-tier" data-workbench-tier={tier}>{tierLabel(tier)}</span>
    </div>
  );
}
