import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CanvasRoute } from './canvas/CanvasRoute.tsx';
import { CanvasTitlePill } from './canvas/CanvasTitlePill.tsx';
import { Icon } from './canvas/icons.tsx';
import { WorkspaceBindingChip } from './canvas/WorkspaceBindingChip.tsx';
import { WorkspaceInitDialog } from './canvas/WorkspaceInitDialog.tsx';
import { StagePresentationBar } from './components/StagePresentationBar.tsx';
import { ThemeSwitcherPopover } from './components/ThemeSwitcherPopover.tsx';
import { SessionHeaderIdentity } from './session/SessionHeaderIdentity.tsx';
import { SessionModeRoute } from './session/SessionModeRoute.tsx';
import { SettingsRoute } from './evidence/SettingsRoute.tsx';
import { PresentationCard } from './evidence/PresentationCard.tsx';
import { FeedbackLayer } from './FeedbackLayer.tsx';
import { RouteBoundary } from './RouteBoundary.tsx';
import { useWorkbench, hydrateWorkbench, retryWorkbenchProject, startWorkbenchPersistence, downloadDraftAndReadSharedCanvas } from './store.ts';
import { startCanvasTitleOrchestrator } from './lib/canvas-title-orchestrator.ts';
import { startCardInteractiveViewOrchestrator } from './lib/card-interactive-view-orchestrator.ts';
import {
  formatUnifiedActivityPillLabel,
  navigateToUnifiedActivity,
  useUnifiedAgentActivity,
} from './lib/unified-agent-activity.ts';
import { useDesktopPacksController, type DegradedDesktopPack } from './lib/settings-slices/desktop-packs-slice.ts';
import { formatSharedCanvasError, sharedCanvasActive } from './lib/shared-canvas-client.ts';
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
  isPresentationActiveForContext,
  usePresentationMode,
  type IsolatedPanelStageReturnHandler,
} from './lib/isolated-panel-coordinator.ts';
import { workbenchPanelCoordinator } from './lib/workbench-panel-coordinator.ts';
import { IsolatedDomainPanel } from './evidence/IsolatedDomainPanel.tsx';
import { THEME_KEY, normalizeWorkbenchTheme, type WorkbenchLocale } from './lib/settings.ts';
import { isLedgerWorkbenchRoute, type WorkbenchRoute } from './lib/ui-slice.ts';
import { BRAND } from './lib/brand.ts';
import { WorkbenchCopilotProvider } from './lib/copilotkit-bridge.tsx';
import {
  getDeepActiveElement,
  handleManualTablistKeyDown,
  hasOpenModalDialog,
  isEditableElement,
  type ModalDialogQueryRoot,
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
    composedPath?: () => unknown[];
  },
  options?: { root?: Document | ShadowRoot | null },
): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  const lower = event.key.toLowerCase();
  if (lower !== '1' && lower !== '2' && lower !== 'k') return false;
  const root = options?.root ?? null;
  if (hasOpenModalDialog(root, event)) return false;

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

function IsolatedLedgerPanelView({
  ledgerRoute,
  panelId,
  title,
  url,
  workspaceId,
  presentationMode,
  presentationNotice,
  locale,
  missingDatasetSlots = [],
  onOpenSettings,
}: {
  ledgerRoute: string;
  panelId: string;
  title: string;
  url: string;
  workspaceId: string | null;
  presentationMode: boolean;
  presentationNotice: string | null;
  locale: 'zh' | 'en';
  missingDatasetSlots?: readonly string[];
  onOpenSettings: () => void;
}) {
  const wsKey = stageWorkspaceKey(workspaceId);
  const stageSlice = useSessionStageStore(
    (state) => state.byWorkspace[wsKey] ?? EMPTY_WORKSPACE_STAGE_SLICE,
  );
  const payload = useMemo(
    () => buildIsolatedPanelInitPayload({
      reportId: panelId,
      sharedFilters: stageSlice.sharedFilters,
      focusedEntity: stageSlice.focusedEntity,
      workspaceId,
      isolatedPanelUrl: url,
      compact: false,
      presentationMode,
    }),
    [panelId, stageSlice.sharedFilters, stageSlice.focusedEntity, workspaceId, url, presentationMode],
  );
  const handleStageReturn = useCallback<IsolatedPanelStageReturnHandler>(
    (rawMessage, transportRejection) => workbenchPanelCoordinator.handlePanelReturn(
      {
        kind: 'ledger',
        route: ledgerRoute,
        panelId,
        title,
        workspaceId,
        locale,
      },
      rawMessage,
      transportRejection,
    ),
    [ledgerRoute, panelId, title, workspaceId, locale],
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
  return (
    <div
      className={`wb-ledger-panel-shell${presentationMode ? ' is-stage-presenting' : ''}`}
      data-ledger-panel-shell={panelId}
    >
      {presentationMode ? (
        <StagePresentationBar
          variant="ledger"
          title={title}
          notice={presentationNotice}
          locale={locale}
          onExit={() => workbenchPanelCoordinator.exitPresentation()}
        />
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
  presentationNotice: string | null,
  missingDatasetSlots: readonly string[],
  onOpenSettings: () => void,
) {
  if (descriptor.isolatedPanelUrl) {
    const id = String(descriptor.id);
    return (
      <IsolatedLedgerPanelView
        ledgerRoute={id}
        panelId={id}
        title={locale === 'zh' ? descriptor.labelZh : descriptor.labelEn}
        url={descriptor.isolatedPanelUrl}
        workspaceId={workspaceId}
        presentationMode={presentationMode}
        presentationNotice={presentationNotice}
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
  },
} as const;

export function DesktopStatusBanner({
  locale: localeProp,
  degradedPacksOverride,
}: {
  locale?: WorkbenchLocale;
  degradedPacksOverride?: readonly DegradedDesktopPack[];
} = {}) {
  const storeLocale = useWorkbench((state) => state.locale);
  const locale = localeProp ?? storeLocale;
  const onStatusChanged = useCallback(() => {
    void hydrateDomainExtensionsFromHost();
  }, []);
  const { snapshot } = useDesktopPacksController(undefined, {
    loadRelease: false,
    onStatusChanged,
  });

  const degradedPacks = degradedPacksOverride ?? (snapshot.hasBridge ? snapshot.degradedPacks : []);
  if (degradedPacks.length === 0) return null;
  const isEn = locale === 'en';
  const packSummary = degradedPacks
    .map((p) => `${p.packId} (${p.label})`)
    .join(isEn ? ', ' : '、');
  return (
    <div className="wb-index-warning" role="status" data-desktop-pack-degraded="">
      {isEn
        ? `Some domain packs are running in degraded mode (general canvas unaffected): ${packSummary}`
        : `部分领域包已降级运行（通用画布不受影响）：${packSummary}`}
    </div>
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
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const presentationRecordId = useWorkbench((state) => state.presentationRecordId);
  const paper = useWorkbench((state) => state.paper);
  const theme = useWorkbench((state) => state.theme);
  const readOnly = useWorkbench((state) => state.readOnly);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const openGuidedTutorial = useWorkbench((state) => state.openGuidedTutorial);
  const exitGuidedTutorial = useWorkbench((state) => state.exitGuidedTutorial);
  const locale = useWorkbench((state) => state.locale);
  const setTheme = useWorkbench((state) => state.setTheme);
  const setRoute = useWorkbench((state) => state.setRoute);
  const openSettingsSection = useWorkbench((state) => state.openSettingsSection);
  const enterCanvasMode = useWorkbench((state) => state.enterCanvasMode);
  const enterSessionMode = useWorkbench((state) => state.enterSessionMode);
  const labels = LABELS[locale];
  const mainRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const domainExtensions = useDomainExtensions();
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const sessionStageSlice = useSessionStageStore(
    (state) => state.byWorkspace[stageWorkspaceKey(sessionModeWorkspaceId)] ?? EMPTY_WORKSPACE_STAGE_SLICE,
  );
  const presentationState = usePresentationMode();
  const isLedgerRoute = isLedgerWorkbenchRoute(route);
  const isStagePresenting = isPresentationActiveForContext(presentationState, {
    route,
    workspaceId: sessionModeWorkspaceId,
  });
  const ledgerPresentationMode = presentationState.active
    && presentationState.kind === 'ledger'
    && isLedgerRoute
    && presentationState.route === route;
  const ledgerPresentationNotice = ledgerPresentationMode ? presentationState.notice : null;

  useEffect(() => {
    workbenchPanelCoordinator.reconcilePresentationContext({
      route,
      workspaceId: sessionModeWorkspaceId,
    });
  }, [route, sessionModeWorkspaceId]);

  // Single modal-aware Escape listener for Presentation Mode across both Session Mode and Extension Panels.
  useEffect(() => {
    if (!isStagePresenting) return undefined;
    return workbenchPanelCoordinator.attachPresentationEscapeListener({
      getRoot: () => (
        shellRef.current && typeof shellRef.current.getRootNode === 'function'
          ? (shellRef.current.getRootNode() as ModalDialogQueryRoot | null)
          : null
      ),
    });
  }, [isStagePresenting]);
  const domainLedgerRoutes = useMemo(() => getDomainLedgerRoutes(domainExtensions), [domainExtensions]);
  const visibleLedgerRoutes = useMemo(
    () => (tutorialActive ? [] : domainLedgerRoutes.filter((item) => !readOnly || item.readOnlyAllowed === true)),
    [domainLedgerRoutes, readOnly, tutorialActive],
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

  const agentActivity = useUnifiedAgentActivity(locale);
  const [activityMenuOpen, setActivityMenuOpen] = useState(false);
  useEffect(() => {
    if (agentActivity.totalCount <= 1 && activityMenuOpen) {
      setActivityMenuOpen(false);
    }
  }, [agentActivity.totalCount, activityMenuOpen]);

  const recoverCanvas = async (create: boolean) => {
    const recovered = create ? await createCanvas() !== null : await retryWorkbenchProject();
    if (recovered) {
      setRoute('canvas');
      mainRef.current?.focus();
    }
  };

  const navigatePrimaryTabs = (event: KeyboardEvent<HTMLElement>) => {
    const index = visiblePrimaryTabs.indexOf((event.target as HTMLElement).dataset.workbenchPrimaryTab as PrimaryTab);
    handleManualTablistKeyDown(event, {
      currentIndex: index,
      keys: visiblePrimaryTabs,
      selectorForKey: (tab) => `[data-workbench-primary-tab="${tab}"]`,
    });
  };

  const navigateLedgerSubnavTabs = (event: KeyboardEvent<HTMLElement>) => {
    const currentId = (event.target as HTMLElement).dataset.workbenchRouteTab;
    const keys = visibleLedgerRoutes.map((item) => item.id);
    const index = keys.findIndex((id) => id === currentId);
    handleManualTablistKeyDown(event, {
      currentIndex: index,
      keys,
      selectorForKey: (routeId) => {
        const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(routeId)
          : routeId.replace(/["\\]/g, '\\$&');
        return `[data-workbench-route-tab="${escaped}"]`;
      },
    });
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
  const showPrimaryTabs = visiblePrimaryTabs.length > 1;
  const showLedgerRouteIdentity = activePrimary === 'ledger' && visibleLedgerRoutes.length > 1;
  const mainAriaLabelledBy = activePrimary === 'ledger'
    ? (activeLedgerIdx >= 0
      ? `wb-route-ledger-tab-${activeLedgerIdx}`
      : (showLedgerRouteIdentity
        ? 'wb-route-identity-ledger'
        : (showPrimaryTabs && visiblePrimaryTabs.includes('ledger') ? 'wb-route-ledger' : undefined)))
    : (showPrimaryTabs && visiblePrimaryTabs.includes(activePrimary) ? `wb-route-${activePrimary}` : undefined);
  const mainAriaLabel = mainAriaLabelledBy
    ? undefined
    : (tutorialActive
      ? (locale === 'zh' ? '教程导览' : 'Guided Tutorial')
      : activeLedgerDescriptor
        ? (locale === 'zh' ? activeLedgerDescriptor.labelZh : activeLedgerDescriptor.labelEn)
        : labels.primary[activePrimary]);

  return (
    <WorkbenchCopilotProvider>
    <div
      ref={shellRef}
      className={`wb-shell${recordPresentation ? ' is-presenting' : ''}${isStagePresenting ? ' is-stage-presenting' : ''}`}
      data-workbench-shell=""
      data-paper={paper}
      data-theme={theme}
      data-workbench-theme={theme}
      data-workbench-presentation={recordPresentation ? 'on' : 'off'}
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
        <div className="wb-header-inner">
          <div className="wb-header-left" data-workbench-header-left="">
            {readOnly ? <span className="wb-badge">{locale === 'zh' ? '只读' : 'Read-only'}</span> : null}
            {route === 'session' ? (
              <SessionHeaderIdentity />
            ) : route === 'aux' ? null : activePrimary === 'ledger' ? (
              showLedgerRouteIdentity ? (
                <div id="wb-route-identity-ledger" className="wb-route-identity" data-workbench-route-identity="ledger">
                  <Icon name="layers" size={14} />
                  <span>
                    {activeLedgerDescriptor
                      ? (locale === 'zh' ? activeLedgerDescriptor.labelZh : activeLedgerDescriptor.labelEn)
                      : labels.primary.ledger}
                  </span>
                </div>
              ) : null
            ) : (
              <>
                <CanvasTitlePill currentTitle={currentTitle} />
                {source === 'project' && !readOnly && !tutorialActive ? <WorkspaceBindingChip /> : null}
              </>
            )}
          </div>
          {showPrimaryTabs ? (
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
          ) : null}
          <div className="wb-header-right" data-workbench-header-right="">
            {route === 'canvas' && sharedCanvasActive() && source === 'project' && !readOnly ? (
              <span className="wb-shared-canvas-badge" data-shared-canvas-status="">
                {locale === 'zh' ? '共享画布' : 'Shared'}
              </span>
            ) : null}
            {agentActivity.totalCount > 0 ? (() => {
              const activityLabel = formatUnifiedActivityPillLabel(agentActivity, locale);
              return (
                <div
                  className="wb-session-chat-more-wrap wb-session-stream-guard-actions"
                  data-agent-activity-wrap=""
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && activityMenuOpen) {
                      event.stopPropagation();
                      setActivityMenuOpen(false);
                    }
                  }}
                >
                  <button
                    type="button"
                    className={`wb-agent-activity-pill${agentActivity.attentionCount > 0 ? ' is-attention' : ' is-running'}`}
                    data-agent-activity-pill=""
                    data-agent-activity-attention={agentActivity.attentionCount}
                    data-agent-activity-running={agentActivity.runningCount}
                    data-agent-activity-total={agentActivity.totalCount}
                    data-agent-activity-target-kind={agentActivity.firstTarget?.kind ?? ''}
                    data-tooltip={activityLabel}
                    onClick={() => {
                      setActivityMenuOpen(false);
                      void navigateToUnifiedActivity(agentActivity.firstTarget);
                    }}
                  >
                    <span className="wb-agent-activity-dot" aria-hidden="true" />
                    <span className="wb-agent-activity-label">{activityLabel}</span>
                  </button>
                  {agentActivity.totalCount > 1 ? (
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-agent-activity-menu-toggle=""
                      aria-haspopup="menu"
                      aria-expanded={activityMenuOpen}
                      aria-label={locale === 'zh' ? '展开全部进行中的 Agent 活动' : 'Show all active agent turns'}
                      onClick={() => setActivityMenuOpen((open) => !open)}
                    >
                      ▾
                    </button>
                  ) : null}
                  {activityMenuOpen && agentActivity.totalCount > 1 ? (
                    <div
                      className="wb-session-chat-menu"
                      role="menu"
                      data-agent-activity-menu=""
                      aria-label={locale === 'zh' ? '进行中的 Agent 活动' : 'Active agent turns'}
                    >
                      {agentActivity.sessionItems.length > 0 ? (
                        <>
                          <div className="wb-session-chat-kicker" role="presentation">
                            {locale === 'zh' ? '对话模式' : 'Session Mode'}
                          </div>
                          {agentActivity.sessionItems.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              role="menuitem"
                              className="wb-session-chat-menu-item"
                              data-agent-activity-item={item.id}
                              data-agent-activity-kind="session"
                              data-agent-activity-status={item.status}
                              onClick={() => {
                                setActivityMenuOpen(false);
                                void navigateToUnifiedActivity(item);
                              }}
                            >
                              <span>
                                {item.status === 'attention'
                                  ? (locale === 'zh' ? '待审批 · ' : 'Approval · ')
                                  : (locale === 'zh' ? '运行中 · ' : 'Running · ')}
                                {item.label}
                                {item.toolName ? ` (${item.toolName})` : ''}
                              </span>
                            </button>
                          ))}
                        </>
                      ) : null}
                      {agentActivity.canvasItems.length > 0 ? (
                        <>
                          <div className="wb-session-chat-kicker" role="presentation">
                            {locale === 'zh' ? '画布模式' : 'Canvas Mode'}
                          </div>
                          {agentActivity.canvasItems.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              role="menuitem"
                              className="wb-session-chat-menu-item"
                              data-agent-activity-item={item.id}
                              data-agent-activity-kind="canvas"
                              data-agent-activity-status={item.status}
                              onClick={() => {
                                setActivityMenuOpen(false);
                                void navigateToUnifiedActivity(item);
                              }}
                            >
                              <span>
                                {item.status === 'attention'
                                  ? (locale === 'zh' ? '待确认 · ' : 'Confirm · ')
                                  : (locale === 'zh' ? '运行中 · ' : 'Running · ')}
                                {item.label}
                                {item.toolName ? ` (${item.toolName})` : ''}
                              </span>
                            </button>
                          ))}
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })() : null}
            {!recordPresentation ? (
              <ThemeSwitcherPopover
                theme={theme}
                locale={locale}
                onSelectTheme={setTheme}
              />
            ) : null}
            {!recordPresentation && !tutorialActive ? (
              <button
                type="button"
                className="wb-toolbar-icon-btn wb-header-tutorial-btn"
                data-header-tutorial-trigger=""
                aria-label={locale === 'zh' ? '打开教程导览' : 'Open guided tutorial'}
                data-tooltip={locale === 'zh' ? '教程导览' : 'Guided tutorial'}
                onClick={() => openGuidedTutorial()}
              >
                <Icon name="help" size={14} />
              </button>
            ) : null}
            {!recordPresentation && tutorialActive ? (
              <button
                type="button"
                className="wb-toolbar-btn wb-header-tutorial-exit-btn"
                data-header-tutorial-exit=""
                onClick={() => exitGuidedTutorial()}
              >
                {locale === 'zh' ? '退出教程' : 'Exit tutorial'}
              </button>
            ) : null}
          </div>
        </div>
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
          {locale === 'en'
            ? `Failed to recover local graph: ${error}. Original data was not modified.`
            : `本地图恢复失败：${error}。原始数据未被修改。`}
        </div>
      ) : null}
      {saveError ? (
        <div className="wb-warning" role="alert" data-workbench-save-error="">
          {locale === 'en'
            ? `Save failed: ${formatSharedCanvasError(saveError, 'en', 'save').replace(/\.+$/, '')}. The canvas remains interactive, but changes are not saved yet.`
            : `保存失败：${saveError}。画布仍可操作，改动尚未保存。`}
          {sharedCanvasActive() ? <button type="button" className="wb-toolbar-btn" data-shared-canvas-recover=""
            onClick={() => { void downloadDraftAndReadSharedCanvas().catch(error => useWorkbench.setState({ saveError: error instanceof Error ? error.message : String(error) })); }}>
            {locale === 'en' ? 'Download my copy & load shared version' : '下载我的副本并读取共享版本'}
          </button> : null}
        </div>
      ) : null}
      {syncError && !saveError ? (
        <div className="wb-warning" role="status" data-shared-canvas-error="">
          {formatSharedCanvasError(syncError, locale, 'sync')}
        </div>
      ) : null}
      <DesktopStatusBanner locale={locale} />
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
          <div className="wb-loading" data-workbench-loading="">
            {locale === 'en' ? 'Loading local canvas…' : '读取本地画布…'}
          </div>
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
            ledgerPresentationNotice,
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
