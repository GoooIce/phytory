import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CanvasRoute } from './canvas/CanvasRoute.tsx';
import { CanvasTitlePill } from './canvas/CanvasTitlePill.tsx';
import { WorkspaceBindingChip } from './canvas/WorkspaceBindingChip.tsx';
import { PhytoryInitConfirmDialog } from './canvas/PhytoryInitConfirmDialog.tsx';
import { WorkspaceInitDialog } from './canvas/WorkspaceInitDialog.tsx';
import { PerceptionControlPopover } from './components/PerceptionControlPopover.tsx';
import { ThemeSwitcherPopover } from './components/ThemeSwitcherPopover.tsx';
import { SessionHeaderIdentity } from './session/SessionHeaderIdentity.tsx';
import { SessionModeRoute } from './session/SessionModeRoute.tsx';
import { SettingsRoute } from './evidence/SettingsRoute.tsx';
import { FeedbackLayer } from './FeedbackLayer.tsx';
import { RouteBoundary } from './RouteBoundary.tsx';
import { useWorkbench, hydrateWorkbench, retryWorkbenchProject, startWorkbenchPersistence, downloadDraftAndReadSharedCanvas } from './store.ts';
import { startCanvasTitleOrchestrator } from './lib/canvas-title-orchestrator.ts';
import {
  formatUnifiedActivityPillLabel,
  navigateToUnifiedActivity,
  useUnifiedAgentActivity,
} from './lib/unified-agent-activity.ts';
import { cuaActivityStore, useCuaWorkbenchSync } from './lib/cua-activity-slice.ts';
import { getDefaultHostEnvironmentPort } from './lib/host-environment-port.ts';
import { floatingSubtitleBridge } from './lib/floating-subtitle-bridge.ts';
import { liveVoiceController } from './lib/live-voice-controller.ts';
import { screenInkStore } from './lib/screen-ink-store.ts';
import { sessionLabel } from './lib/session-label.ts';
import { formatSharedCanvasError, sharedCanvasActive } from './lib/shared-canvas-client.ts';
import { getCorpora } from './lib/corpus.ts';
import {
  isStageFullscreenActiveForContext,
  useStageFullscreen,
  workbenchPanelCoordinator,
} from './lib/isolated-panel-coordinator.ts';
import { LOCALE_KEY, THEME_KEY, normalizeWorkbenchTheme, type WorkbenchLocale } from './lib/settings.ts';
import type { WorkbenchRoute } from './lib/ui-slice.ts';
import { BRAND } from './lib/brand.ts';
import {
  getDeepActiveElement,
  handleManualTablistKeyDown,
  hasOpenModalDialog,
  isEditableElement,
  type ModalDialogQueryRoot,
} from './lib/a11y.ts';
import { triggerWorkbenchQuickSearch } from './lib/sidebar-bridge.ts';

export type PrimaryTab = 'canvas' | 'session' | 'aux';

export function primaryOfRoute(route: WorkbenchRoute | string): PrimaryTab {
  if (route === 'session' || route === 'sessions') return 'session';
  if (route === 'aux') return 'aux';
  return 'canvas';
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
  triggerWorkbenchQuickSearch({ route: useWorkbench.getState().route });
  return true;
}

const LABELS = {
  zh: {
    viewLabel: '工作台主视图',
    skipNavigation: '跳至当前视图',
    primary: { canvas: '画布', session: '会话', aux: '设置' } as Record<PrimaryTab, string>,
    routes: { canvas: '画布', session: '会话', aux: '设置' } as Record<WorkbenchRoute, string>,
    project: '画布',
    untitled: '未命名画布',
    share: '只读快照',
    corpus: '默认画布',
    loading: '读取中',
  },
  en: {
    viewLabel: 'Workbench views',
    skipNavigation: 'Skip to current view',
    primary: { canvas: 'Canvas', session: 'Session', aux: 'Settings' } as Record<PrimaryTab, string>,
    routes: { canvas: 'Canvas', session: 'Session', aux: 'Settings' } as Record<WorkbenchRoute, string>,
    project: 'Canvas',
    untitled: 'Untitled canvas',
    share: 'Read-only snapshot',
    corpus: 'Default canvas',
    loading: 'Loading',
  },
} as const;

export function WorkbenchApp({
  initialActivityMenuOpen = false,
}: {
  initialActivityMenuOpen?: boolean;
} = {}) {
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
  const paper = useWorkbench((state) => state.paper);
  const theme = useWorkbench((state) => state.theme);
  const readOnly = useWorkbench((state) => state.readOnly);
  const locale = useWorkbench((state) => state.locale);
  const setTheme = useWorkbench((state) => state.setTheme);
  const setRoute = useWorkbench((state) => state.setRoute);
  const enterCanvasMode = useWorkbench((state) => state.enterCanvasMode);
  const enterSessionMode = useWorkbench((state) => state.enterSessionMode);
  const labels = LABELS[locale];
  const mainRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const sessionModeSessionId = useWorkbench((state) => state.sessionModeSessionId);
  const fullscreenState = useStageFullscreen();
  const isStageFullscreen = isStageFullscreenActiveForContext(fullscreenState, {
    route,
    workspaceId: sessionModeWorkspaceId,
  });

  useEffect(() => {
    workbenchPanelCoordinator.reconcileFullscreenContext({
      route,
      workspaceId: sessionModeWorkspaceId,
    });
  }, [route, sessionModeWorkspaceId]);

  // Single modal-aware Escape listener for Stage Fullscreen View in Session Mode.
  useEffect(() => {
    if (!isStageFullscreen) return undefined;
    return workbenchPanelCoordinator.attachFullscreenEscapeListener({
      getRoot: () => (
        shellRef.current && typeof shellRef.current.getRootNode === 'function'
          ? (shellRef.current.getRootNode() as ModalDialogQueryRoot | null)
          : null
      ),
    });
  }, [isStageFullscreen]);
  const activePrimary = primaryOfRoute(route);
  const modeTabs: PrimaryTab[] = useMemo(() => (readOnly ? ['canvas'] : ['canvas', 'session']), [readOnly]);
  const secondaryTabs: PrimaryTab[] = useMemo(() => (readOnly ? [] : ['aux']), [readOnly]);
  const visiblePrimaryTabs: PrimaryTab[] = useMemo(
    () => [...modeTabs, ...secondaryTabs],
    [modeTabs, secondaryTabs],
  );

  const hasDesktopCapabilities = Boolean(getDefaultHostEnvironmentPort().getDesktopBridge()?.capabilities);
  const agentActivity = useUnifiedAgentActivity(locale);
  const watchedCuaSessionIds = useMemo(() => {
    const ids: string[] = [];
    if (sessionModeSessionId) ids.push(sessionModeSessionId);
    for (const item of agentActivity.items) {
      if (item.sessionId) ids.push(item.sessionId);
    }
    return ids;
  }, [sessionModeSessionId, agentActivity.items]);
  useCuaWorkbenchSync(watchedCuaSessionIds);
  const hasExpandableActivityMenu = agentActivity.totalCount > 1 || agentActivity.cuaItems.length > 0;
  const [activityMenuOpen, setActivityMenuOpen] = useState(initialActivityMenuOpen);
  useEffect(() => {
    if (!hasExpandableActivityMenu && activityMenuOpen) {
      setActivityMenuOpen(false);
    }
  }, [hasExpandableActivityMenu, activityMenuOpen]);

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

  useEffect(() => {
    startWorkbenchPersistence();
    startCanvasTitleOrchestrator();
    void hydrateWorkbench();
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
      if (event.key === THEME_KEY) {
        const next = normalizeWorkbenchTheme(event.newValue);
        if (useWorkbench.getState().theme !== next) {
          useWorkbench.setState({ theme: next });
        }
      } else if (event.key === LOCALE_KEY) {
        const next: WorkbenchLocale = event.newValue === 'en' ? 'en' : 'zh';
        if (useWorkbench.getState().locale !== next) {
          useWorkbench.getState().setLocale(next);
        }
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

  useEffect(() => screenInkStore.startDesktopBridgeSubscription(), []);
  useEffect(() => floatingSubtitleBridge.start(), []);
  useEffect(() => liveVoiceController.start(), []);

  useEffect(() => {
    void screenInkStore.syncPresentation({ theme, locale });
  }, [theme, locale]);

  const corpusLabel = getCorpora().find((entry) => entry.id === corpusId)?.label ?? corpusId;
  const currentTitle = source === 'project'
    ? (projectName ?? labels.untitled)
    : source === 'share'
      ? labels.share
      : source === 'corpus'
        ? `${labels.corpus} · ${locale === 'zh' ? corpusLabel ?? labels.untitled : corpusId ?? labels.untitled}`
        : labels.loading;

  const showPrimaryTabs = visiblePrimaryTabs.length > 1;
  const mainAriaLabelledBy = showPrimaryTabs && visiblePrimaryTabs.includes(activePrimary)
    ? `wb-route-${activePrimary}`
    : undefined;
  const mainAriaLabel = mainAriaLabelledBy
    ? undefined
    : labels.primary[activePrimary];

  return (
    <div
      ref={shellRef}
      className={`wb-shell${isStageFullscreen ? ' is-stage-fullscreen' : ''}`}
      data-workbench-shell=""
      data-paper={paper}
      data-theme={theme}
      data-workbench-theme={theme}
      data-stage-fullscreen={isStageFullscreen ? 'on' : 'off'}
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
            ) : route === 'aux' ? null : (
              <>
                <CanvasTitlePill currentTitle={currentTitle} />
                {source === 'project' && !readOnly ? <WorkspaceBindingChip /> : null}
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
                const targetRoute: WorkbenchRoute = 'aux';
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
                  {hasExpandableActivityMenu ? (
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
                  {activityMenuOpen && hasExpandableActivityMenu ? (
                    <div
                      className="wb-session-chat-menu"
                      role="menu"
                      data-agent-activity-menu=""
                      aria-label={locale === 'zh' ? '进行中的 Agent 活动' : 'Active agent turns'}
                    >
                      {agentActivity.cuaItems.length > 0 ? (
                        <>
                          <div className="wb-session-chat-kicker" role="presentation">
                            {locale === 'zh' ? '受控桌面操控' : 'Controlled CUA'}
                          </div>
                          {agentActivity.cuaItems.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              role="menuitem"
                              className="wb-session-chat-menu-item"
                              data-agent-activity-item={item.id}
                              data-agent-activity-kind="cua"
                              data-agent-activity-status={item.status}
                              onClick={() => {
                                setActivityMenuOpen(false);
                                void navigateToUnifiedActivity(item);
                              }}
                            >
                              <span>
                                {item.status === 'attention'
                                  ? (locale === 'zh' ? '待审批 · ' : 'Approval · ')
                                  : (locale === 'zh' ? '操控中 · ' : 'Active · ')}
                                {item.appName}
                              </span>
                            </button>
                          ))}
                          <button
                            type="button"
                            role="menuitem"
                            className="wb-session-chat-menu-item wb-agent-activity-revoke-btn"
                            data-agent-activity-revoke-all-cua=""
                            onClick={() => {
                              setActivityMenuOpen(false);
                              void cuaActivityStore.revokeAllApps().then((res) => {
                                useWorkbench.getState().notify(
                                  res.ok ? 'info' : 'error',
                                  locale === 'en'
                                    ? (res.ok ? 'Revoked all Controlled CUA application grants.' : 'Failed to revoke some CUA grants.')
                                    : (res.ok ? '已撤销全部受控桌面操控应用授权。' : '部分受控桌面操控应用授权撤销失败。'),
                                );
                              });
                            }}
                          >
                            <span>
                              {locale === 'zh' ? '一键撤销全部应用授权' : 'Revoke all app grants'}
                            </span>
                          </button>
                        </>
                      ) : null}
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
            {hasDesktopCapabilities ? (
              <PerceptionControlPopover
                locale={locale}
                route={route}
                readOnly={readOnly}
                bindingTargetLabel={
                  route === 'session'
                    ? (sessionModeSessionId
                      ? sessionLabel({ id: sessionModeSessionId })
                      : (locale === 'zh' ? '当前会话' : 'Active session'))
                    : currentTitle
                }
              />
            ) : null}
            <ThemeSwitcherPopover
              theme={theme}
              locale={locale}
              onSelectTheme={setTheme}
            />
          </div>
        </div>
      </header>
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
        ) : (
          <CanvasRoute />
        )}
        </RouteBoundary>
        )}
      </main>
      <WorkspaceInitDialog />
      <PhytoryInitConfirmDialog />
      <FeedbackLayer />
    </div>
  );
}
