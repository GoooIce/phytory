import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CanvasRoute } from './canvas/CanvasRoute.tsx';
import { EvidenceIndexRoute } from './evidence/EvidenceIndexRoute.tsx';
import { ResearchRoute } from './evidence/ResearchRoute.tsx';
import { RecallRoute } from './evidence/RecallRoute.tsx';
import { SessionsRoute } from './evidence/SessionsRoute.tsx';
import { SettingsRoute } from './evidence/SettingsRoute.tsx';
import { HypothesisLedgerRoute } from './evidence/HypothesisLedgerRoute.tsx';
import { ReviewRoute } from './evidence/ReviewRoute.tsx';
import { RsiRoute } from './evidence/RsiRoute.tsx';
import { RunsRoute } from './evidence/RunsRoute.tsx';
import { GwasRoute } from './evidence/GwasRoute.tsx';
import { PresentationCard } from './evidence/PresentationCard.tsx';
import { FeedbackLayer } from './FeedbackLayer.tsx';
import { RouteBoundary } from './RouteBoundary.tsx';
import { useWorkbench, hydrateWorkbench, retryWorkbenchProject, startWorkbenchPersistence, downloadDraftAndReadSharedCanvas } from './store.ts';
import { useCanvasExecutions } from './lib/canvas-execution.ts';
import { sharedCanvasActive } from './lib/shared-canvas-client.ts';
import { getCorpora } from './lib/corpus.ts';
import {
  getDomainLedgerRoutes,
  hydrateDomainExtensionsFromHost,
  useDomainExtensions,
  type DomainLedgerRouteDescriptor,
} from './lib/domain-extensions.ts';
import { IsolatedDomainPanel } from './evidence/IsolatedDomainPanel.tsx';
import type { WorkbenchRoute } from './lib/ui-slice.ts';
import { BRAND } from './lib/brand.ts';
import { WorkbenchCopilotProvider } from './lib/copilotkit-bridge.tsx';

type PrimaryTab = 'canvas' | 'ledger' | 'aux';

function primaryOfRoute(route: WorkbenchRoute): PrimaryTab {
  if (route === 'canvas') return 'canvas';
  if (route === 'aux') return 'aux';
  return 'ledger';
}

function renderBuiltInLedgerRoute(route: WorkbenchRoute) {
  switch (route) {
    case 'evidence':
      return <EvidenceIndexRoute />;
    case 'hypotheses':
      return <HypothesisLedgerRoute />;
    case 'runs':
      return <RunsRoute />;
    case 'gwas':
      return <GwasRoute />;
    case 'review':
      return <ReviewRoute />;
    case 'governance':
      return <RsiRoute />;
    default:
      return null;
  }
}

function renderLedgerDescriptor(descriptor: DomainLedgerRouteDescriptor, locale: 'zh' | 'en') {
  if (descriptor.isolatedPanelUrl) {
    return (
      <IsolatedDomainPanel
        panelId={String(descriptor.id)}
        title={locale === 'zh' ? descriptor.labelZh : descriptor.labelEn}
        url={descriptor.isolatedPanelUrl}
      />
    );
  }
  if (descriptor.component) {
    const CustomComponent = descriptor.component;
    return <CustomComponent />;
  }
  return renderBuiltInLedgerRoute(descriptor.id as WorkbenchRoute);
}

const LABELS = {
  zh: {
    viewLabel: '工作台主视图',
    ledgerLabel: '科研台账分区',
    skipNavigation: '跳至当前视图',
    loadedEvidence: '搜索、筛选和排序仅作用于本次已加载的证据记录；读取范围以本页说明为准。',
    loadedHypotheses: '状态筛选和排序仅作用于当前已加载页；打开详情与勾选条目分别操作。',
    primary: { canvas: '画布', ledger: '科研台账', aux: '设置' } as Record<PrimaryTab, string>,
    routes: { canvas: '画布', evidence: '证据', research: '研究', hypotheses: '假设', runs: '运行', gwas: 'GWAS', review: '审阅', governance: '研究循环', recall: '回顾', sessions: '会话', aux: '设置' } as Record<WorkbenchRoute, string>,
    project: '画布',
    untitled: '未命名画布',
    share: '只读快照',
    corpus: '示例图集',
    loading: '读取中',
    nodes: '节点',
    edges: '边',
  },
  en: {
    viewLabel: 'Workbench views',
    ledgerLabel: 'Research ledger views',
    skipNavigation: 'Skip to current view',
    loadedEvidence: 'Search, filters and sorting apply to loaded evidence records; the current view states the read scope.',
    loadedHypotheses: 'Status filters and sorting apply to the loaded page; opening details and checking rows are separate actions.',
    primary: { canvas: 'Canvas', ledger: 'Ledger', aux: 'Settings' } as Record<PrimaryTab, string>,
    routes: { canvas: 'Canvas', evidence: 'Evidence', research: 'Research', hypotheses: 'Hypotheses', runs: 'Runs', gwas: 'GWAS', review: 'Review', governance: 'RSI', recall: 'Recall', sessions: 'Sessions', aux: 'Settings' } as Record<WorkbenchRoute, string>,
    project: 'Canvas',
    untitled: 'Untitled canvas',
    share: 'Read-only snapshot',
    corpus: 'Sample corpus',
    loading: 'Loading',
    nodes: 'nodes',
    edges: 'edges',
  },
} as const;

function DesktopStatusBanner() {
  const desktop = typeof window !== 'undefined'
    ? (window as unknown as {
        phytoryDesktop?: {
          updater?: {
            getState?: () => Promise<Record<string, unknown> | null>;
            onStateChanged?: (cb: (s: Record<string, unknown>) => void) => () => void;
          };
          domainPacks?: {
            list?: () => Promise<{ packs?: Array<{ packId: string; status?: string; reason?: string }> }>;
            onStatusChanged?: (cb: () => void) => () => void;
          };
        };
      }).phytoryDesktop
    : undefined;
  const [upd, setUpd] = useState<Record<string, unknown> | null>(null);
  const [degradedPacks, setDegradedPacks] = useState<Array<{ packId: string; status?: string; reason?: string }>>([]);

  useEffect(() => {
    if (!desktop) return undefined;
    void desktop.updater?.getState?.().then((s) => { if (s) setUpd(s); }).catch(() => {});
    const refreshPacks = () => {
      void desktop.domainPacks?.list?.().then((res) => {
        const flagged = (res?.packs ?? []).filter((p) =>
          p.status === 'incompatible_disabled' || p.status === 'data_missing' || p.status === 'data_mismatch' || p.status === 'circuit_open',
        );
        setDegradedPacks(flagged);
      }).catch(() => {});
    };
    refreshPacks();
    const offU = desktop.updater?.onStateChanged?.((s) => setUpd(s));
    const offP = desktop.domainPacks?.onStatusChanged?.(refreshPacks);
    return () => { offU?.(); offP?.(); };
  }, [desktop]);

  if (!desktop) return null;
  const policy = upd?.policyBanner as { active?: boolean; messageZh?: string } | undefined;
  const phase = typeof upd?.phase === 'string' ? upd.phase : 'idle';
  const candidate = upd?.candidate as { version?: string } | undefined;

  return (
    <>
      {policy?.active && policy.messageZh ? (
        <div className="wb-index-warning" role="status" data-desktop-policy-banner="">{policy.messageZh}</div>
      ) : null}
      {degradedPacks.length > 0 ? (
        <div className="wb-index-warning" role="status" data-desktop-pack-degraded="">
          部分领域包已降级运行（通用画布不受影响）：{degradedPacks.map((p) => `${p.packId} (${p.status})`).join('、')}
        </div>
      ) : null}
      {phase === 'queued_safe_window' ? (
        <div className="wb-index-note" role="status" data-desktop-safe-window="">
          更新安全窗口排队中：等待 {(Array.isArray(upd?.activeTasks) ? upd.activeTasks.length : 0)} 项活跃任务完成后自动重启安装 v{candidate?.version ?? ''}。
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
  const readOnly = useWorkbench((state) => state.readOnly);
  const locale = useWorkbench((state) => state.locale);
  const setRoute = useWorkbench((state) => state.setRoute);
  const focusNode = useWorkbench((state) => state.focusNode);
  const switchProject = useWorkbench((state) => state.switchProject);
  const executionViews = useCanvasExecutions((state) => state.views);
  const labels = LABELS[locale];
  const mainRef = useRef<HTMLElement>(null);
  const domainExtensions = useDomainExtensions();
  const domainLedgerRoutes = useMemo(() => getDomainLedgerRoutes(), [domainExtensions]);
  const visibleLedgerRoutes = useMemo(
    () => domainLedgerRoutes.filter((item) => !readOnly || item.readOnlyAllowed === true || item.id === 'evidence'),
    [domainLedgerRoutes, readOnly],
  );
  const activePrimary = primaryOfRoute(route);
  const lastLedgerRouteRef = useRef<WorkbenchRoute>('evidence');
  if (visibleLedgerRoutes.some((item) => item.id === route)) {
    lastLedgerRouteRef.current = route;
  } else if (visibleLedgerRoutes.length > 0 && !visibleLedgerRoutes.some((item) => item.id === lastLedgerRouteRef.current)) {
    lastLedgerRouteRef.current = visibleLedgerRoutes[0].id as WorkbenchRoute;
  }
  const visiblePrimaryTabs: PrimaryTab[] = useMemo(() => {
    const tabs: PrimaryTab[] = ['canvas'];
    if (visibleLedgerRoutes.length > 0) tabs.push('ledger');
    if (!readOnly) tabs.push('aux');
    return tabs;
  }, [visibleLedgerRoutes.length, readOnly]);
  const activeLedgerDescriptor = visibleLedgerRoutes.find((item) => item.id === route) ?? null;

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
    if (index < 0) return;
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? visiblePrimaryTabs.length - 1
        : event.key === 'ArrowRight' ? (index + 1) % visiblePrimaryTabs.length
          : event.key === 'ArrowLeft' ? (index + visiblePrimaryTabs.length - 1) % visiblePrimaryTabs.length
            : null;
    if (next === null) return;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-workbench-primary-tab="${visiblePrimaryTabs[next]}"]`)?.focus();
  };

  useEffect(() => {
    startWorkbenchPersistence();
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
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (useWorkbench.getState().route === 'canvas') {
        window.dispatchEvent(new CustomEvent('wb-open-quick-search'));
        return;
      }
      setRoute('evidence');
      window.setTimeout(() => {
        const root = document.querySelector('[data-native-workbench]')?.shadowRoot;
        root?.querySelector<HTMLInputElement>('[data-index-search]')?.focus();
      }, 0);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setRoute]);

  const corpusLabel = getCorpora().find((entry) => entry.id === corpusId)?.label ?? corpusId;
  const currentTitle = source === 'project'
    ? (projectName ?? labels.untitled)
    : source === 'share'
      ? labels.share
      : source === 'corpus'
        ? `${labels.corpus} · ${locale === 'zh' ? corpusLabel ?? labels.untitled : corpusId ?? labels.untitled}`
        : labels.loading;

  return (
    <WorkbenchCopilotProvider>
    <div
      className={`wb-shell${presentation ? ' is-presenting' : ''}`}
      data-workbench-shell=""
      data-paper={paper}
      data-workbench-presentation={presentation ? 'on' : 'off'}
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
        <span className="wb-canvas-title-pill" data-workbench-canvas-title="" title={currentTitle}>
          {currentTitle}
        </span>
        <nav className="wb-tabs" role="tablist" aria-label={labels.viewLabel} onKeyDown={navigatePrimaryTabs}>
          {visiblePrimaryTabs.map((item) => {
            const active = activePrimary === item;
            const targetRoute: WorkbenchRoute = item === 'canvas' ? 'canvas' : item === 'aux' ? 'aux' : lastLedgerRouteRef.current;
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
        ) : (
          <div className="wb-status wb-status--on-canvas" data-workbench-status="">
            {sharedCanvasActive() && source === 'project' && !readOnly ? <span data-shared-canvas-status="">{locale === 'zh' ? '共享画布' : 'Shared'}</span> : null}
            <span>{nodes.length} {labels.nodes} · {edges.length} {labels.edges}</span>
          </div>
        )}
      </header>
      {activePrimary === 'ledger' && visibleLedgerRoutes.length > 0 ? (
        <nav className="wb-subnav" role="tablist" aria-label={labels.ledgerLabel} data-workbench-ledger-subnav="">
          {visibleLedgerRoutes.map((item) => {
            const itemRoute = item.id as WorkbenchRoute;
            const itemLabel = locale === 'zh' ? item.labelZh : item.labelEn;
            return (
              <button
                key={itemRoute}
                type="button"
                role="tab"
                aria-selected={route === itemRoute}
                className={`wb-subnav-tab${route === itemRoute ? ' is-active' : ''}`}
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
      ) : activeLedgerDescriptor && (route === 'evidence' || route === 'hypotheses') ? (
        <p className="wb-navigation-scope" data-navigation-scope="">
          {route === 'evidence' ? labels.loadedEvidence : labels.loadedHypotheses}
        </p>
      ) : null}
      <main ref={mainRef} id="wb-route-panel" className="wb-main" role="tabpanel" aria-labelledby={`wb-route-${route}`} tabIndex={0}>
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
        ) : route === 'research' ? (
          <ResearchRoute />
        ) : route === 'recall' ? (
          <RecallRoute />
        ) : route === 'sessions' ? (
          <SessionsRoute />
        ) : route === 'aux' ? (
          <SettingsRoute />
        ) : activeLedgerDescriptor ? (
          renderLedgerDescriptor(activeLedgerDescriptor, locale) ?? <CanvasRoute />
        ) : (
          <CanvasRoute />
        )}
        </RouteBoundary>
        )}
      </main>
      {presentationRecordId ? <PresentationCard nodeId={presentationRecordId} /> : null}
      <FeedbackLayer />
    </div>
    </WorkbenchCopilotProvider>
  );
}
