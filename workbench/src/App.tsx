import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { validateIsolatedPanelReturnMessage } from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { CanvasRoute } from './canvas/CanvasRoute.tsx';
import { CanvasTitlePill } from './canvas/CanvasTitlePill.tsx';
import { Icon } from './canvas/icons.tsx';
import { WorkspaceBindingChip } from './canvas/WorkspaceBindingChip.tsx';
import { WorkspaceInitDialog } from './canvas/WorkspaceInitDialog.tsx';
import { SessionHeaderIdentity } from './session/SessionHeaderIdentity.tsx';
import { SessionModeRoute, handleStagePresentationKeyDown } from './session/SessionModeRoute.tsx';
import { SettingsRoute } from './evidence/SettingsRoute.tsx';
import { PresentationCard } from './evidence/PresentationCard.tsx';
import { FeedbackLayer } from './FeedbackLayer.tsx';
import { RouteBoundary } from './RouteBoundary.tsx';
import { useWorkbench, hydrateWorkbench, retryWorkbenchProject, startWorkbenchPersistence, downloadDraftAndReadSharedCanvas } from './store.ts';
import { startCanvasTitleOrchestrator } from './lib/canvas-title-orchestrator.ts';
import { startCardInteractiveViewOrchestrator } from './lib/card-interactive-view-orchestrator.ts';
import { useCanvasExecutions } from './lib/canvas-turn/index.ts';
import { sharedCanvasActive } from './lib/shared-canvas-client.ts';
import { getCorpora } from './lib/corpus.ts';
import {
  getDomainLedgerRoutes,
  hydrateDomainExtensionsFromHost,
  resolveLedgerRouteMissingDatasetSlots,
  resolveLedgerTabRoute,
  useDomainExtensions,
  type DomainLedgerRouteDescriptor,
} from './lib/domain-extensions.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  buildIsolatedPanelInitPayload,
  stageWorkspaceKey,
  useSessionStageStore,
} from './lib/session-stage-store.ts';
import {
  buildCardFromIsolatedPanelSendCanvas,
  buildIsolatedPanelCitationChip,
} from './lib/session-stage/stage-context.ts';
import { sendReportCardToCanvas } from './lib/session-canvas-handoff.ts';
import {
  exportIsolatedPanelPngDataUrl,
  type IsolatedPanelImageExportResult,
} from './lib/isolated-panel-export.ts';
import { IsolatedDomainPanel, type IsolatedPanelStageReturnHandler } from './evidence/IsolatedDomainPanel.tsx';
import { THEME_KEY, normalizeWorkbenchTheme, type WorkbenchTheme } from './lib/settings.ts';
import { isLedgerWorkbenchRoute, type WorkbenchRoute } from './lib/ui-slice.ts';
import { BRAND } from './lib/brand.ts';
import { WorkbenchCopilotProvider } from './lib/copilotkit-bridge.tsx';
import {
  getDeepActiveElement,
  hasOpenModalDialog,
  isEditableElement,
  resolveTablistArrowTarget,
} from './lib/a11y.ts';
import { focusSidebarSearch } from './lib/sidebar-bridge.ts';

export type PrimaryTab = 'canvas' | 'session' | 'ledger' | 'aux';

export function primaryOfRoute(route: WorkbenchRoute | string): PrimaryTab {
  if (route === 'canvas') return 'canvas';
  if (route === 'session' || route === 'sessions') return 'session';
  if (route === 'aux') return 'aux';
  return 'ledger';
}

export function handleWorkbenchGlobalShortcut(
  event: Pick<globalThis.KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'preventDefault'> & {
    target?: EventTarget | null;
  },
  options?: { root?: Document | ShadowRoot | null },
): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  const lower = event.key.toLowerCase();
  if (lower !== '1' && lower !== '2' && lower !== 'k') return false;
  const root = options?.root ?? null;
  if (hasOpenModalDialog(root, event.target ?? null)) return false;

  if (lower === '1' || lower === '2') {
    const activeEl = getDeepActiveElement(root);
    if (isEditableElement(activeEl) || isEditableElement(event.target ?? null)) {
      return false;
    }
    if (lower === '1') {
      event.preventDefault();
      useWorkbench.getState().enterCanvasMode();
      return true;
    }
    const current = useWorkbench.getState();
    if (current.readOnly) return false;
    event.preventDefault();
    current.enterSessionMode();
    return true;
  }

  event.preventDefault();
  if (useWorkbench.getState().route === 'canvas') {
    window.dispatchEvent(new CustomEvent('wb-open-quick-search'));
    return true;
  }
  focusSidebarSearch();
  return true;
}

export function handleIsolatedLedgerPanelStageReturn(
  rawMessage: unknown,
  transportRejection: Parameters<IsolatedPanelStageReturnHandler>[1],
  options: {
    panelId: string;
    title: string;
    workspaceId: string | null;
    locale: 'zh' | 'en';
    onSetPresentationMode: (active: boolean) => void;
    exportImage?: (filename: string, dataUrl: string) => IsolatedPanelImageExportResult;
  },
): ReturnType<IsolatedPanelStageReturnHandler> {
  if (transportRejection) {
    return { handled: false, error: transportRejection.error };
  }
  const { panelId, title, workspaceId, locale, onSetPresentationMode } = options;
  const isEn = locale === 'en';
  const checked = validateIsolatedPanelReturnMessage(rawMessage, {
    expectedPanelId: panelId,
  });
  if (!checked.ok) {
    return { handled: false, error: checked.error };
  }
  if (checked.event.type === 'phytory:stage-presentation') {
    onSetPresentationMode(checked.event.active);
    return { handled: true, event: checked.event };
  }
  if (checked.event.type === 'phytory:stage-cite') {
    const stageStore = useSessionStageStore.getState();
    stageStore.citeReport(
      workspaceId,
      buildIsolatedPanelCitationChip(
        { id: panelId, title, badge: isEn ? 'Extension Panel' : '扩展面板' },
        checked.event,
      ),
    );
    if (checked.event.draftPrompt) {
      stageStore.setComposerPrefillDraft(workspaceId, {
        text: checked.event.draftPrompt,
        panelId: checked.event.panelId,
      });
    }
    useWorkbench.getState().enterSessionMode();
    return { handled: true, event: checked.event };
  }
  if (checked.event.type === 'phytory:stage-select') {
    if (checked.event.focusEntity !== undefined) {
      useSessionStageStore.getState().setFocusedEntity(workspaceId, checked.event.focusEntity);
    }
    return { handled: true, event: checked.event };
  }
  if (checked.event.type === 'phytory:stage-export-image') {
    const exporter = options.exportImage ?? exportIsolatedPanelPngDataUrl;
    const exportResult = exporter(checked.event.filename, checked.event.dataUrl);
    const wb = useWorkbench.getState();
    if (exportResult.ok) {
      wb.notify(
        'success',
        isEn ? `Exported ${exportResult.filename}` : `已导出 ${exportResult.filename}`,
      );
    } else {
      wb.notify(
        'error',
        exportResult.error ?? (isEn ? `Could not export ${checked.event.filename}.` : `无法导出 ${checked.event.filename}。`),
      );
    }
    return { handled: true, event: checked.event, exportResult };
  }
  if (checked.event.type === 'phytory:stage-send-canvas') {
    const stageStore = useSessionStageStore.getState();
    const slice = stageStore.getWorkspaceSlice(workspaceId);
    const snapshotCard = buildCardFromIsolatedPanelSendCanvas(
      {
        id: panelId,
        badge: isEn ? 'Extension Panel' : '扩展面板',
        source: 'domain_pack',
      },
      checked.event,
      slice,
    );
    const wb = useWorkbench.getState();
    if (!snapshotCard) {
      const error = isEn
        ? `Blocked invalid canvas snapshot from isolated panel "${checked.event.panelId}".`
        : `隔离微面板「${checked.event.panelId}」提交的画布快照未通过只读契约校验，已拦截。`;
      wb.notify('error', error);
      return { handled: false, error };
    }
    const result = sendReportCardToCanvas(snapshotCard, {
      workspaceId,
      sessionId: wb.sessionModeSessionId,
      activeFilters: snapshotCard.activeFilters,
    });
    if (!result.ok || !result.nodeId) {
      const error = result.message ?? (isEn
        ? `Could not send report "${snapshotCard.title}" to canvas.`
        : `无法将报表「${snapshotCard.title}」发送到画布。`);
      wb.notify('error', error);
      return { handled: false, error };
    }
    const nodeId = result.nodeId;
    stageStore.recordCanvasHandoff({
      kind: 'report',
      workspaceId,
      id: snapshotCard.id,
      title: snapshotCard.title,
      nodeId,
      deduplicated: result.deduplicated === true,
    });
    const openCanvasNode = () => {
      const current = useWorkbench.getState();
      current.enterCanvasMode();
      current.focusNode(nodeId);
    };
    if (result.deduplicated) {
      openCanvasNode();
      return { handled: true, event: checked.event };
    }
    wb.notify(
      'success',
      isEn
        ? `Sent report "${snapshotCard.title}" to canvas.`
        : `已将报表「${snapshotCard.title}」发送到画布。`,
      {
        undoable: true,
        actionLabel: isEn ? 'View on Canvas' : '去画布查看',
        onUndo: openCanvasNode,
      },
    );
    return { handled: true, event: checked.event };
  }
  return { handled: true, event: checked.event };
}

function IsolatedLedgerPanelView({
  panelId,
  title,
  url,
  workspaceId,
  presentationMode,
  onSetPresentationMode,
  locale,
  missingDatasetSlots = [],
  onOpenSettings,
}: {
  panelId: string;
  title: string;
  url: string;
  workspaceId: string | null;
  presentationMode: boolean;
  onSetPresentationMode: (active: boolean) => void;
  locale: 'zh' | 'en';
  missingDatasetSlots?: readonly string[];
  onOpenSettings: () => void;
}) {
  const payload = useMemo(
    () => buildIsolatedPanelInitPayload({
      reportId: panelId,
      workspaceId,
      isolatedPanelUrl: url,
      compact: false,
      presentationMode,
    }),
    [panelId, workspaceId, url, presentationMode],
  );
  const handleStageReturn = useCallback<IsolatedPanelStageReturnHandler>(
    (rawMessage, transportRejection) => handleIsolatedLedgerPanelStageReturn(
      rawMessage,
      transportRejection,
      {
        panelId,
        title,
        workspaceId,
        locale,
        onSetPresentationMode,
      },
    ),
    [panelId, title, locale, workspaceId, onSetPresentationMode],
  );
  if (missingDatasetSlots.length > 0) {
    const isEn = locale === 'en';
    const slotList = missingDatasetSlots.join(isEn ? ', ' : '、');
    return (
      <section
        className="wb-ledger-dataset-gate"
        aria-label={title}
        data-ledger-dataset-gate={panelId}
        data-ledger-missing-datasets={missingDatasetSlots.join(',')}
      >
        <div className="wb-report-degraded-well wb-ledger-dataset-gate-card" role="status">
          <div className="wb-report-degraded-title">
            <Icon name="alert" size={14} />
            <span>{isEn ? 'Dataset binding required' : '需先绑定领域数据集'}</span>
          </div>
          <p className="wb-report-degraded-reason">
            {isEn
              ? `Bind the required domain dataset slot(s) in Settings before opening "${title}" (missing: ${slotList}).`
              : `打开「${title}」前需先在设置页完成领域数据集绑定（缺失槽位：${slotList}）。`}
          </p>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-ledger-bind-dataset={panelId}
            onClick={onOpenSettings}
          >
            {isEn ? 'Open Settings to bind dataset' : '前往设置绑定数据集'}
          </button>
        </div>
      </section>
    );
  }
  const isEn = locale === 'en';
  return (
    <div
      className={`wb-ledger-panel-shell${presentationMode ? ' is-stage-presenting' : ''}`}
      data-ledger-panel-shell={panelId}
    >
      {presentationMode ? (
        <div
          className="wb-stage-presentation-bar wb-ledger-presentation-bar"
          role="toolbar"
          aria-label={isEn ? 'Extension panel presentation controls' : '扩展面板演示态控制条'}
          data-ledger-presentation-bar=""
        >
          <div className="wb-stage-presentation-identity">
            <h2 className="wb-stage-presentation-title" data-ledger-presentation-title="">
              {title}
            </h2>
            <span className="wb-stage-presentation-notice" data-ledger-presentation-notice="">
              {isEn ? 'Presentation Mode · Structural view only' : '演示态 · 仅用于结构展示'}
            </span>
          </div>
          <div className="wb-stage-presentation-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-stage-presentation-exit-btn"
              data-ledger-presentation-exit=""
              onClick={() => onSetPresentationMode(false)}
            >
              {isEn ? 'Exit full view (Esc)' : '退出全幅演示 (Esc)'}
            </button>
          </div>
        </div>
      ) : null}
      <div className="wb-ledger-panel-body">
        <IsolatedDomainPanel
          key={panelId}
          panelId={panelId}
          title={title}
          url={url}
          payload={payload}
          presentationMode={presentationMode}
          onStageReturn={handleStageReturn}
        />
      </div>
    </div>
  );
}

function renderLedgerDescriptor(
  descriptor: DomainLedgerRouteDescriptor,
  locale: 'zh' | 'en',
  workspaceId: string | null,
  presentationMode: boolean,
  onSetPresentationMode: (active: boolean) => void,
  missingDatasetSlots: readonly string[],
  onOpenSettings: () => void,
) {
  if (descriptor.isolatedPanelUrl) {
    return (
      <IsolatedLedgerPanelView
        panelId={String(descriptor.id)}
        title={locale === 'zh' ? descriptor.labelZh : descriptor.labelEn}
        url={descriptor.isolatedPanelUrl}
        workspaceId={workspaceId}
        presentationMode={presentationMode}
        onSetPresentationMode={onSetPresentationMode}
        locale={locale}
        missingDatasetSlots={missingDatasetSlots}
        onOpenSettings={onOpenSettings}
      />
    );
  }
  if (descriptor.component) {
    const CustomComponent = descriptor.component;
    return <CustomComponent />;
  }
  return null;
}

const WORKBENCH_THEME_OPTIONS: ReadonlyArray<{
  id: WorkbenchTheme;
  shortZh: string;
  shortEn: string;
  titleZh: string;
  titleEn: string;
}> = [
  { id: 'archival-light', shortZh: '浅屏', shortEn: 'Light', titleZh: '档案浅屏（默认）', titleEn: 'Archival Light (Default)' },
  { id: 'precision-dark', shortZh: '精密', shortEn: 'Precision', titleZh: '精密暗屏', titleEn: 'Precision Dark' },
  { id: 'command-dark', shortZh: '指挥', shortEn: 'Command', titleZh: '指挥暗屏', titleEn: 'Command Dark' },
];

const LABELS = {
  zh: {
    viewLabel: '工作台主视图',
    ledgerLabel: '领域扩展面板',
    skipNavigation: '跳至当前视图',
    primary: { canvas: '画布', session: '会话', ledger: '扩展面板', aux: '设置' } as Record<PrimaryTab, string>,
    routes: { canvas: '画布', session: '会话', aux: '设置' } as Record<WorkbenchRoute, string>,
    project: '画布',
    untitled: '未命名画布',
    share: '只读快照',
    corpus: '默认画布',
    loading: '读取中',
    nodes: '节点',
    edges: '边',
  },
  en: {
    viewLabel: 'Workbench views',
    ledgerLabel: 'Domain extension panels',
    skipNavigation: 'Skip to current view',
    primary: { canvas: 'Canvas', session: 'Session', ledger: 'Extensions', aux: 'Settings' } as Record<PrimaryTab, string>,
    routes: { canvas: 'Canvas', session: 'Session', aux: 'Settings' } as Record<WorkbenchRoute, string>,
    project: 'Canvas',
    untitled: 'Untitled canvas',
    share: 'Read-only snapshot',
    corpus: 'Default canvas',
    loading: 'Loading',
    nodes: 'nodes',
    edges: 'edges',
  },
} as const;

function DesktopStatusBanner() {
  const desktop = typeof window !== 'undefined'
    ? (window as unknown as {
        phytoryDesktop?: {
          domainPacks?: {
            list?: () => Promise<{
              packs?: Array<{ packId: string; status?: string; sidecarStatus?: string | null; reason?: string }>;
              banners?: Array<{ packId: string; code: string; message: string }>;
            }>;
            onStatusChanged?: (cb: () => void) => () => void;
          };
        };
      }).phytoryDesktop
    : undefined;
  const [degradedPacks, setDegradedPacks] = useState<Array<{ packId: string; label: string }>>([]);

  useEffect(() => {
    if (!desktop) return undefined;
    const refreshPacks = () => {
      void desktop.domainPacks?.list?.().then((res) => {
        const flagged: Array<{ packId: string; label: string }> = [];
        for (const p of res?.packs ?? []) {
          if (
            p.status === 'incompatible_disabled' ||
            p.status === 'data_missing' ||
            p.status === 'data_mismatch' ||
            p.status === 'circuit_open' ||
            p.sidecarStatus === 'degraded'
          ) {
            const label = p.sidecarStatus === 'degraded' && p.status === 'ready' ? 'degraded' : (p.status || 'degraded');
            flagged.push({ packId: p.packId, label });
          }
        }
        for (const banner of res?.banners ?? []) {
          if (banner.code === 'optional_data_mismatch' && !flagged.some((f) => f.packId === banner.packId && f.label === 'optional_data_mismatch')) {
            flagged.push({ packId: banner.packId, label: 'optional_data_mismatch' });
          }
        }
        setDegradedPacks(flagged);
      }).catch(() => {});
    };
    refreshPacks();
    const offP = desktop.domainPacks?.onStatusChanged?.(() => {
      refreshPacks();
      void hydrateDomainExtensionsFromHost();
    });
    return () => { offP?.(); };
  }, [desktop]);

  if (!desktop) return null;
  return (
    <>
      {degradedPacks.length > 0 ? (
        <div className="wb-index-warning" role="status" data-desktop-pack-degraded="">
          部分领域包已降级运行（通用画布不受影响）：{degradedPacks.map((p) => `${p.packId} (${p.label})`).join('、')}
        </div>
      ) : null}
    </>
  );
}

export function WorkbenchApp() {
  const ready = useWorkbench((state) => state.ready);
  const error = useWorkbench((state) => state.error);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const projectId = useWorkbench((state) => state.projectId);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const createCanvas = useWorkbench((state) => state.createCanvas);
  const saveError = useWorkbench((state) => state.saveError);
  const syncError = useWorkbench((state) => state.syncError);
  const route = useWorkbench((state) => state.route);
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const selectedId = useWorkbench((state) => state.selectedId);
  const selectedEdgeId = useWorkbench((state) => state.selectedEdgeId);
  const selectedIds = useWorkbench((state) => state.selectedIds);
  const viewport = useWorkbench((state) => state.viewport);
  const source = useWorkbench((state) => state.source);
  const projectName = useWorkbench((state) => state.projectName);
  const corpusId = useWorkbench((state) => state.corpusId);
  const presentation = useWorkbench((state) => state.presentation);
  const presentationRecordId = useWorkbench((state) => state.presentationRecordId);
  const paper = useWorkbench((state) => state.paper);
  const theme = useWorkbench((state) => state.theme);
  const readOnly = useWorkbench((state) => state.readOnly);
  const locale = useWorkbench((state) => state.locale);
  const setTheme = useWorkbench((state) => state.setTheme);
  const setRoute = useWorkbench((state) => state.setRoute);
  const openSettingsSection = useWorkbench((state) => state.openSettingsSection);
  const enterCanvasMode = useWorkbench((state) => state.enterCanvasMode);
  const enterSessionMode = useWorkbench((state) => state.enterSessionMode);
  const focusNode = useWorkbench((state) => state.focusNode);
  const switchProject = useWorkbench((state) => state.switchProject);
  const executionViews = useCanvasExecutions((state) => state.views);
  const labels = LABELS[locale];
  const mainRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const domainExtensions = useDomainExtensions();
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const ledgerPresentationMode = useWorkbench((state) => state.ledgerPresentationMode);
  const setLedgerPresentationMode = useWorkbench((state) => state.setLedgerPresentationMode);
  const sessionStageSlice = useSessionStageStore(
    (state) => state.byWorkspace[stageWorkspaceKey(sessionModeWorkspaceId)] ?? EMPTY_WORKSPACE_STAGE_SLICE,
  );
  const isLedgerRoute = isLedgerWorkbenchRoute(route);
  const isStagePresenting =
    (route === 'session' && sessionStageSlice.presentationMode === true)
    || (isLedgerRoute && ledgerPresentationMode);
  useEffect(() => {
    if (route !== 'session' && sessionStageSlice.presentationMode) {
      useSessionStageStore.getState().setPresentationMode(sessionModeWorkspaceId, false);
    }
    if (!isLedgerRoute && ledgerPresentationMode) {
      setLedgerPresentationMode(false);
    }
  }, [route, isLedgerRoute, ledgerPresentationMode, setLedgerPresentationMode, sessionModeWorkspaceId, sessionStageSlice.presentationMode]);
  useEffect(() => {
    if (!ledgerPresentationMode || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const rootNode = shellRef.current && typeof shellRef.current.getRootNode === 'function'
        ? shellRef.current.getRootNode()
        : null;
      handleStagePresentationKeyDown(
        event,
        () => {
          setLedgerPresentationMode(false);
        },
        { root: rootNode as { querySelector?: (selector: string) => unknown } | null },
      );
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ledgerPresentationMode, setLedgerPresentationMode]);
  const domainLedgerRoutes = useMemo(() => getDomainLedgerRoutes(domainExtensions), [domainExtensions]);
  const visibleLedgerRoutes = useMemo(
    () => domainLedgerRoutes.filter((item) => !readOnly || item.readOnlyAllowed === true),
    [domainLedgerRoutes, readOnly],
  );
  const activePrimary = primaryOfRoute(route);
  const [lastLedgerRoute, setLastLedgerRoute] = useState<string>('');
  const targetLedgerRoute = resolveLedgerTabRoute(route, visibleLedgerRoutes, lastLedgerRoute);
  useEffect(() => {
    if (visibleLedgerRoutes.some((item) => item.id === route)) {
      setLastLedgerRoute(route);
    }
  }, [route, visibleLedgerRoutes]);
  const modeTabs: PrimaryTab[] = useMemo(() => (readOnly ? ['canvas'] : ['canvas', 'session']), [readOnly]);
  const secondaryTabs: PrimaryTab[] = useMemo(() => {
    const tabs: PrimaryTab[] = [];
    if (visibleLedgerRoutes.length > 0) tabs.push('ledger');
    if (!readOnly) tabs.push('aux');
    return tabs;
  }, [visibleLedgerRoutes.length, readOnly]);
  const visiblePrimaryTabs: PrimaryTab[] = useMemo(
    () => [...modeTabs, ...secondaryTabs],
    [modeTabs, secondaryTabs],
  );
  const activeLedgerDescriptor = visibleLedgerRoutes.find((item) => item.id === route) ?? null;
  const activeLedgerMissingDatasetSlots = useMemo(
    () => resolveLedgerRouteMissingDatasetSlots(activeLedgerDescriptor, domainExtensions, sessionStageSlice.cards),
    [activeLedgerDescriptor, domainExtensions, sessionStageSlice.cards],
  );

  const agentActivity = useMemo(() => {
    const entries = Object.values(executionViews).filter(item => !item.orphaned);
    const attention = entries.filter(item => item.host?.interaction?.answerable);
    const running = entries.filter(item => item.execution.observation === 'running'
      || item.execution.delivery === 'preparing'
      || item.execution.delivery === 'submitting'
      || item.host?.running);
    return {
      attentionCount: attention.length,
      runningCount: running.length,
      firstTarget: attention[0] ?? running[0] ?? null,
    };
  }, [executionViews]);

  const recoverCanvas = async (create: boolean) => {
    const recovered = create ? await createCanvas() !== null : await retryWorkbenchProject();
    if (recovered) {
      setRoute('canvas');
      mainRef.current?.focus();
    }
  };

  const navigatePrimaryTabs = (event: KeyboardEvent<HTMLElement>) => {
    const index = visiblePrimaryTabs.indexOf((event.target as HTMLElement).dataset.workbenchPrimaryTab as PrimaryTab);
    const next = resolveTablistArrowTarget(event.key, index, visiblePrimaryTabs.length);
    if (next === null) return;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-workbench-primary-tab="${visiblePrimaryTabs[next]}"]`)?.focus();
  };

  const navigateLedgerSubnavTabs = (event: KeyboardEvent<HTMLElement>) => {
    const currentId = (event.target as HTMLElement).dataset.workbenchRouteTab;
    const index = visibleLedgerRoutes.findIndex((item) => item.id === currentId);
    const next = resolveTablistArrowTarget(event.key, index, visibleLedgerRoutes.length);
    if (next === null) return;
    event.preventDefault();
    const nextRoute = visibleLedgerRoutes[next].id as WorkbenchRoute;
    setRoute(nextRoute);
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(nextRoute)
      : nextRoute.replace(/["\\]/g, '\\$&');
    const nextBtn = event.currentTarget.querySelector<HTMLButtonElement>(
      `[data-workbench-route-tab="${escaped}"]`,
    );
    nextBtn?.focus();
    nextBtn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  useEffect(() => {
    startWorkbenchPersistence();
    startCanvasTitleOrchestrator();
    startCardInteractiveViewOrchestrator();
    void hydrateWorkbench();
    void hydrateDomainExtensionsFromHost();
  }, []);

  useEffect(() => {
    const previous = document.title;
    const title = `${projectName ? `${projectName} · ` : ''}${BRAND.displayName}`;
    document.title = title;
    return () => { if (document.title === title) document.title = previous; };
  }, [projectName]);

  useEffect(() => {
    const shell = shellRef.current;
    if (shell) {
      const mountRoot = shell.closest('[data-workbench-root]');
      if (mountRoot instanceof HTMLElement) {
        mountRoot.setAttribute('data-theme', theme);
      }
      const rootNode = typeof shell.getRootNode === 'function' ? shell.getRootNode() : null;
      if (rootNode && 'host' in rootNode && (rootNode as ShadowRoot).host instanceof HTMLElement) {
        (rootNode as ShadowRoot).host.setAttribute('data-theme', theme);
      }
    }
    if (typeof document !== 'undefined') {
      if (document.documentElement?.setAttribute) {
        document.documentElement.setAttribute('data-phytory-theme', theme);
      }
      if (document.body?.setAttribute) {
        document.body.setAttribute('data-phytory-theme', theme);
      }
    }
  }, [theme]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_KEY) return;
      const next = normalizeWorkbenchTheme(event.newValue);
      if (useWorkbench.getState().theme !== next) {
        useWorkbench.setState({ theme: next });
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const rootNode = shellRef.current && typeof shellRef.current.getRootNode === 'function'
        ? shellRef.current.getRootNode()
        : null;
      handleWorkbenchGlobalShortcut(event, {
        root: rootNode as Document | ShadowRoot | null,
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const openGuidedTutorial = useWorkbench((state) => state.openGuidedTutorial);
  const corpusLabel = getCorpora().find((entry) => entry.id === corpusId)?.label ?? corpusId;
  const currentTitle = tutorialActive
    ? (locale === 'zh' ? '教程导览' : 'Guided Tutorial')
    : source === 'project'
      ? (projectName ?? labels.untitled)
      : source === 'share'
        ? labels.share
        : source === 'corpus'
          ? (corpusId === 'guided-tutorial'
            ? (locale === 'zh' ? '教程导览' : 'Guided Tutorial')
            : `${labels.corpus} · ${locale === 'zh' ? corpusLabel ?? labels.untitled : corpusId ?? labels.untitled}`)
          : labels.loading;

  const activeLedgerIdx = activePrimary === 'ledger'
    ? visibleLedgerRoutes.findIndex((item) => item.id === route)
    : -1;
  const mainAriaLabelledBy = activePrimary === 'ledger'
    ? (activeLedgerIdx >= 0 ? `wb-route-ledger-tab-${activeLedgerIdx}` : 'wb-route-identity-ledger')
    : (visiblePrimaryTabs.includes(activePrimary) ? `wb-route-${activePrimary}` : undefined);
  const mainAriaLabel = mainAriaLabelledBy ? undefined : labels.primary[activePrimary];

  return (
    <WorkbenchCopilotProvider>
    <div
      ref={shellRef}
      className={`wb-shell${presentation ? ' is-presenting' : ''}${isStagePresenting ? ' is-stage-presenting' : ''}`}
      data-workbench-shell=""
      data-paper={paper}
      data-theme={theme}
      data-workbench-theme={theme}
      data-workbench-presentation={presentation ? 'on' : 'off'}
      data-stage-presentation={isStagePresenting ? 'on' : 'off'}
      data-workbench-route={route}
      data-workbench-selected={selectedId ?? ''}
      data-workbench-selected-count={selectedIds.length}
      data-workbench-selected-edge={selectedEdgeId ?? ''}
      data-workbench-zoom={viewport.zoom.toFixed(3)}
      data-workbench-x={viewport.x}
      data-workbench-y={viewport.y}
      data-workbench-source={source ?? 'loading'}
      data-workbench-corpus={corpusId ?? ''}
      data-workbench-nodes={nodes.length}
      data-workbench-edges={edges.length}
      data-workbench-readonly={readOnly ? 'on' : 'off'}
      data-workbench-locale={locale}
      lang={locale}
    >
      <button type="button" className="wb-skip-navigation" onClick={() => mainRef.current?.focus()}>
        {labels.skipNavigation}
      </button>
      <header className="wb-header">
        {readOnly ? <span className="wb-badge">{locale === 'zh' ? '只读' : 'Read-only'}</span> : null}
        {route === 'session' ? (
          <SessionHeaderIdentity />
        ) : route === 'aux' ? (
          <div className="wb-route-identity" data-workbench-route-identity="aux">
            <Icon name="sliders" size={14} />
            <span>{locale === 'zh' ? '设置' : 'Settings'}</span>
          </div>
        ) : activePrimary === 'ledger' ? (
          <div id="wb-route-identity-ledger" className="wb-route-identity" data-workbench-route-identity="ledger">
            <Icon name="layers" size={14} />
            <span>
              {activeLedgerDescriptor
                ? (locale === 'zh' ? activeLedgerDescriptor.labelZh : activeLedgerDescriptor.labelEn)
                : labels.primary.ledger}
            </span>
          </div>
        ) : (
          <>
            <CanvasTitlePill currentTitle={currentTitle} />
            {source === 'project' && !readOnly && !tutorialActive ? <WorkspaceBindingChip /> : null}
          </>
        )}
        <nav className="wb-tabs" role="tablist" aria-label={labels.viewLabel} onKeyDown={navigatePrimaryTabs}>
          <div className="wb-mode-segment" data-workbench-mode-switch="">
            {modeTabs.map((item) => {
              const active = activePrimary === item;
              const targetRoute: WorkbenchRoute = item === 'canvas' ? 'canvas' : 'session';
              const shortcut = item === 'canvas' ? '⌘1' : '⌘2';
              return (
                <button
                  key={item}
                  id={`wb-route-${item}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="wb-route-panel"
                  tabIndex={active ? 0 : -1}
                  className={`wb-tab wb-mode-tab${active ? ' is-active' : ''}`}
                  data-workbench-primary-tab={item}
                  data-workbench-route-tab={targetRoute}
                  onClick={() => (item === 'session' ? enterSessionMode() : enterCanvasMode())}
                >
                  <span>{labels.primary[item]}</span>
                  <kbd className="wb-tab-kbd" aria-hidden="true">{shortcut}</kbd>
                </button>
              );
            })}
          </div>
          {secondaryTabs.length > 0 ? <span className="wb-tabs-divider" aria-hidden="true" /> : null}
          {secondaryTabs.map((item) => {
            const active = activePrimary === item;
            const targetRoute: WorkbenchRoute = item === 'aux'
              ? 'aux'
              : (targetLedgerRoute as WorkbenchRoute);
            return (
              <button
                key={item}
                id={`wb-route-${item}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="wb-route-panel"
                tabIndex={active ? 0 : -1}
                className={`wb-tab${active ? ' is-active' : ''}`}
                data-workbench-primary-tab={item}
                data-workbench-route-tab={targetRoute}
                onClick={() => setRoute(targetRoute)}
              >
                {labels.primary[item]}
              </button>
            );
          })}
        </nav>
        {agentActivity.attentionCount > 0 || agentActivity.runningCount > 0 ? (
          <button
            type="button"
            className={`wb-agent-activity-pill${agentActivity.attentionCount > 0 ? ' is-attention' : ' is-running'}`}
            data-agent-activity-pill=""
            onClick={async () => {
              const target = agentActivity.firstTarget;
              if (!target) return;
              if (target.execution.projectId !== useWorkbench.getState().projectId) {
                await switchProject(target.execution.projectId);
              }
              setRoute('canvas');
              focusNode(target.execution.nodeId);
              window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: target.execution.nodeId, tab: 'execution' } }));
            }}
          >
            <span className="wb-agent-activity-dot" aria-hidden="true" />
            <span>
              {agentActivity.attentionCount > 0
                ? `${agentActivity.attentionCount} 项待你确认${agentActivity.runningCount > 0 ? ` · ${agentActivity.runningCount} 运行中` : ''}`
                : `${agentActivity.runningCount} 个 Agent 运行中`}
            </span>
          </button>
        ) : route !== 'canvas' ? null : (
          <div className="wb-status wb-status--on-canvas" data-workbench-status="">
            {sharedCanvasActive() && source === 'project' && !readOnly ? <span data-shared-canvas-status="">{locale === 'zh' ? '共享画布' : 'Shared'}</span> : null}
            <span>{nodes.length} {labels.nodes} · {edges.length} {labels.edges}</span>
          </div>
        )}
        {!presentation ? (
          <div
            className="wb-theme-switcher"
            role="group"
            aria-label={locale === 'zh' ? '工作台主题' : 'Workbench theme'}
            data-workbench-theme-switcher=""
          >
            {WORKBENCH_THEME_OPTIONS.map((option) => {
              const active = theme === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  className={`wb-theme-btn${active ? ' is-active' : ''}`}
                  data-workbench-theme-option={option.id}
                  aria-pressed={active}
                  aria-label={locale === 'zh' ? option.titleZh : option.titleEn}
                  title={locale === 'zh' ? option.titleZh : option.titleEn}
                  onClick={() => setTheme(option.id)}
                >
                  <span className={`wb-theme-swatch wb-theme-swatch--${option.id}`} aria-hidden="true" />
                  <span className="wb-theme-label">{locale === 'zh' ? option.shortZh : option.shortEn}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        {!presentation && !tutorialActive ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-header-tutorial-btn"
            data-header-tutorial-trigger=""
            onClick={() => openGuidedTutorial()}
          >
            {locale === 'zh' ? '教程' : 'Tutorial'}
          </button>
        ) : null}
      </header>
      {activePrimary === 'ledger' && visibleLedgerRoutes.length > 0 ? (
        <nav
          className="wb-subnav"
          role="tablist"
          aria-label={labels.ledgerLabel}
          data-workbench-ledger-subnav=""
          onKeyDown={navigateLedgerSubnavTabs}
        >
          {visibleLedgerRoutes.map((item, idx) => {
            const itemRoute = item.id as WorkbenchRoute;
            const itemLabel = locale === 'zh' ? item.labelZh : item.labelEn;
            const active = route === itemRoute;
            return (
              <button
                key={itemRoute}
                id={`wb-route-ledger-tab-${idx}`}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active || (activeLedgerIdx < 0 && idx === 0) ? 0 : -1}
                className={`wb-subnav-tab${active ? ' is-active' : ''}`}
                data-workbench-route-tab={itemRoute}
                onClick={() => setRoute(itemRoute)}
              >
                {itemLabel}
              </button>
            );
          })}
        </nav>
      ) : null}
      {error && projectRecovery === null ? (
        <div className="wb-error" role="alert" data-workbench-error="">
          本地图恢复失败：{error}。原始数据未被修改。
        </div>
      ) : null}
      {saveError ? (
        <div className="wb-warning" role="alert" data-workbench-save-error="">
          保存失败：{saveError}。画布仍可操作，改动尚未保存。
          {sharedCanvasActive() ? <button type="button" className="wb-toolbar-btn" data-shared-canvas-recover=""
            onClick={() => { void downloadDraftAndReadSharedCanvas().catch(error => useWorkbench.setState({ saveError: String(error) })); }}>
            下载我的副本并读取共享版本
          </button> : null}
        </div>
      ) : null}
      {syncError && !saveError ? <div className="wb-warning" role="status" data-shared-canvas-error="">{syncError}</div> : null}
      <DesktopStatusBanner />
      {activeLedgerDescriptor && (activeLedgerDescriptor.navigationScopeZh || activeLedgerDescriptor.navigationScopeEn) ? (
        <p className="wb-navigation-scope" data-navigation-scope="">
          {locale === 'zh' ? activeLedgerDescriptor.navigationScopeZh : activeLedgerDescriptor.navigationScopeEn}
        </p>
      ) : null}
      <main
        ref={mainRef}
        id="wb-route-panel"
        className="wb-main"
        role="tabpanel"
        aria-labelledby={mainAriaLabelledBy}
        aria-label={mainAriaLabel}
        tabIndex={-1}
      >
        {!ready ? (
          <div className="wb-loading" data-workbench-loading="">读取本地画布…</div>
        ) : (
        <RouteBoundary routeKey={route}>
        {route === 'canvas' && projectRecovery !== null ? (
          <section className="wb-error" role="alert" data-project-recovery={projectRecovery}>
            <h2>{projectRecovery === 'missing'
              ? (locale === 'zh' ? '找不到保存的画布' : 'Saved canvas is missing')
              : (locale === 'zh' ? '无法读取保存的画布' : 'Saved canvas could not be read')}</h2>
            <p>{projectName ?? (locale === 'zh' ? '本地画布' : 'Local canvas')}{projectId ? ` · ${projectId}` : ''}</p>
            <p>{error}</p>
            <p>{locale === 'zh'
              ? '原始数据保留。请重试读取，或在左侧边栏「画布」列表中打开另一个画布。'
              : 'Your saved data is retained. Retry the read or choose another canvas from the sidebar.'}</p>
            <button type="button" className="wb-toolbar-btn" data-project-retry="" disabled={switchingProject}
              onClick={() => { void recoverCanvas(false); }}>
              {locale === 'zh' ? '重试读取' : 'Retry read'}
            </button>
            {projectId === null ? null : (
              <button type="button" className="wb-toolbar-btn" data-project-create="" disabled={switchingProject}
                onClick={() => { void recoverCanvas(true); }}>
                {locale === 'zh' ? '新建本地画布' : 'Create local canvas'}
              </button>
            )}
          </section>
        ) : route === 'canvas' ? (
          <CanvasRoute />
        ) : route === 'session' ? (
          <SessionModeRoute />
        ) : route === 'aux' ? (
          <SettingsRoute />
        ) : activeLedgerDescriptor ? (
          renderLedgerDescriptor(
            activeLedgerDescriptor,
            locale,
            sessionModeWorkspaceId ?? phytoryWorkspaceId,
            ledgerPresentationMode,
            setLedgerPresentationMode,
            activeLedgerMissingDatasetSlots,
            () => openSettingsSection('desktop-domain-packs'),
          ) ?? <CanvasRoute />
        ) : (
          <CanvasRoute />
        )}
        </RouteBoundary>
        )}
      </main>
      {presentationRecordId ? <PresentationCard nodeId={presentationRecordId} /> : null}
      <WorkspaceInitDialog />
      <FeedbackLayer />
    </div>
    </WorkbenchCopilotProvider>
  );
}
