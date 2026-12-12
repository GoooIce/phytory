import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Icon } from '../canvas/icons.tsx';
import { preferredScrollBehavior } from '../lib/a11y.ts';
import { BRAND } from '../lib/brand.ts';
import { useDomainExtensions } from '../lib/domain-extensions.ts';
import { getHostDriftState, probeHostDriftOnce, subscribeHostDrift } from '../lib/dsh-host-drift.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
  type NotificationPermissionState,
} from '../lib/host-environment-port.ts';
import { normalizeWorkbenchTheme, type WorkbenchTheme } from '../lib/settings.ts';
import { useHostDiagnosticsController } from '../lib/settings-slices/diagnostics-and-probes-slice.ts';
import { useModelChannelSettings } from '../lib/settings-slices/model-channel-slice.ts';
import { resolveSettingsSectionCategory, type SettingsCategory } from '../lib/ui-slice.ts';
import { useWorkbench } from '../store.ts';
import { AutoTitlingSettingsCard } from './settings/AutoTitlingSection.tsx';
import { CardInteractiveViewSettingsCard } from './settings/CardInteractiveViewSection.tsx';
import {
  DesktopPackMcpAndCredentialsPanel,
  DesktopPacksAndReleaseSection,
  type DesktopCredentialStatusInfo,
  type DesktopPackMcpAndCredentialsPanelProps,
  type DesktopPackMcpServerSummary,
  type DesktopPackOptionalCredentialSummary,
} from './settings/DesktopPacksSection.tsx';
import { CredentialsVaultSection, ModelsSettingsSection } from './settings/ModelsAndCredentialsSection.tsx';
import { CanvasBackupSettingsSection, RolesSettingsSection } from './settings/RolesAndBackupSections.tsx';
import { WorkspaceConventionsSettingsCard } from './settings/WorkspaceConventionsSection.tsx';

export {
  AutoTitlingSettingsCard,
  CardInteractiveViewSettingsCard,
  DesktopPackMcpAndCredentialsPanel,
  type DesktopCredentialStatusInfo,
  type DesktopPackMcpAndCredentialsPanelProps,
  type DesktopPackMcpServerSummary,
  type DesktopPackOptionalCredentialSummary,
};

const SETTINGS_CATEGORY_TABS: ReadonlyArray<{
  id: SettingsCategory;
  zh: string;
  en: string;
}> = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'models-workspace', zh: '模型与工作区', en: 'Models & Workspace' },
  { id: 'packs', zh: '领域包与数据集', en: 'Packs & Datasets' },
  { id: 'appearance', zh: '外观与引导', en: 'Appearance & Guide' },
  { id: 'advanced', zh: '高级与诊断', en: 'Advanced & Diagnostics' },
];

const THEME_CARD_OPTIONS: ReadonlyArray<{
  id: WorkbenchTheme;
  name: string;
  desc: string;
  badge: string;
}> = [
  { id: 'archival-light', name: '档案浅屏', desc: '暖白纸面 · 植物深绿', badge: '默认' },
  { id: 'precision-dark', name: '精密暗屏', desc: '暗岩哑光 · 翡翠细线', badge: '低眩光' },
  { id: 'command-dark', name: '指挥暗屏', desc: '深海蓝黑 · 高对比投影', badge: '演示推荐' },
];

function SettingsHostDriftNotice() {
  const drift = useSyncExternalStore(subscribeHostDrift, getHostDriftState, getHostDriftState);
  useEffect(() => {
    void probeHostDriftOnce();
  }, []);
  if (!drift.drifted) return null;
  return (
    <div className="wb-index-warning" role="status" data-settings-host-drift="">
      {drift.message}（缺失路由：{drift.missingRoutes.join('、')}）
    </div>
  );
}

/**
 * Native aux/settings route shell. Delegates stateful domain logic to the six
 * extracted Settings slices backed by `HostEnvironmentPort`; credentials live
 * strictly in the host OS keychain / credential vault.
 */
export function SettingsRoute({ env }: { env?: HostEnvironmentPort }) {
  const activeEnv = env ?? getDefaultHostEnvironmentPort();
  const domainExtensions = useDomainExtensions();
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermissionState>(() =>
    activeEnv.runtime.getNotificationPermission(),
  );

  const source = useWorkbench((state) => state.source);
  const projectId = useWorkbench((state) => state.projectId);
  const projectName = useWorkbench((state) => state.projectName);
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentReasoningEffort = useWorkbench((state) => state.agentReasoningEffort);
  const agentRole = useWorkbench((state) => state.agentRole);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const executionBudget = useWorkbench((state) => state.executionBudget);
  const setExecutionBudget = useWorkbench((state) => state.setExecutionBudget);
  const paper = useWorkbench((state) => state.paper);
  const theme = useWorkbench((state) => state.theme);
  const locale = useWorkbench((state) => state.locale);
  const setAgentModel = useWorkbench((state) => state.setAgentModel);
  const setAgentReasoningEffort = useWorkbench((state) => state.setAgentReasoningEffort);
  const setAgentRole = useWorkbench((state) => state.setAgentRole);
  const setRecordPresentation = useWorkbench((state) => state.setRecordPresentation);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const tutorialDone = useWorkbench((state) => state.tutorialDone);
  const setTutorialDone = useWorkbench((state) => state.setTutorialDone);
  const openGuidedTutorial = useWorkbench((state) => state.openGuidedTutorial);
  const setPaper = useWorkbench((state) => state.setPaper);
  const setTheme = useWorkbench((state) => state.setTheme);
  const setLocale = useWorkbench((state) => state.setLocale);
  const setRoute = useWorkbench((state) => state.setRoute);
  const settingsCategory = useWorkbench((state) => state.settingsCategory);
  const settingsFocusSection = useWorkbench((state) => state.settingsFocusSection);
  const setSettingsCategory = useWorkbench((state) => state.setSettingsCategory);
  const clearSettingsFocusSection = useWorkbench((state) => state.clearSettingsFocusSection);
  const requestFit = useWorkbench((state) => state.requestFit);
  const requestConfirm = useWorkbench((state) => state.requestConfirm);
  const notify = useWorkbench((state) => state.notify);

  const settingsRootRef = useRef<HTMLElement>(null);
  const [focusedSection, setFocusedSection] = useState<string | null>(settingsFocusSection);

  const {
    snapshot: modelSnapshot,
    viewModel: modelViewModel,
    refreshModels,
    openModelConnection,
  } = useModelChannelSettings({ agentModel, agentReasoningEffort, locale, env: activeEnv });

  const {
    snapshot: diagnostics,
    loadDiagnostics,
  } = useHostDiagnosticsController(activeEnv);

  const enterPresentation = () => {
    setRecordPresentation(true);
    setRoute('canvas');
    requestFit();
  };

  useEffect(() => {
    if (!settingsFocusSection) return undefined;
    setFocusedSection(settingsFocusSection);
    const targetSection = settingsFocusSection;
    const rafId = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(() => {
          const el = settingsRootRef.current?.querySelector<HTMLElement>(
            `[data-settings-section="${CSS.escape(targetSection)}"]`,
          );
          if (el) {
            el.scrollIntoView?.({ behavior: preferredScrollBehavior(), block: 'start' });
            if (!el.hasAttribute('tabindex')) {
              el.setAttribute('tabindex', '-1');
            }
            el.focus?.({ preventScroll: true });
          }
          clearSettingsFocusSection();
        })
      : null;
    if (rafId === null) {
      clearSettingsFocusSection();
    }
    return () => {
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [settingsFocusSection, settingsCategory, clearSettingsFocusSection]);

  const showSection = (sectionId: string): boolean => (
    settingsCategory === 'all' || resolveSettingsSectionCategory(sectionId) === settingsCategory
  );

  const handleCategoryTabKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const currentId = (event.target as HTMLElement).dataset.settingsCategoryTab as SettingsCategory | undefined;
    const currentIndex = SETTINGS_CATEGORY_TABS.findIndex((tab) => tab.id === currentId);
    if (currentIndex < 0) return;
    let nextIndex: number | null = null;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SETTINGS_CATEGORY_TABS.length - 1;
    else if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % SETTINGS_CATEGORY_TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + SETTINGS_CATEGORY_TABS.length) % SETTINGS_CATEGORY_TABS.length;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = SETTINGS_CATEGORY_TABS[nextIndex];
    setSettingsCategory(nextTab.id);
    setFocusedSection(null);
    const btn = event.currentTarget.querySelector<HTMLButtonElement>(
      `[data-settings-category-tab="${nextTab.id}"]`,
    );
    btn?.focus();
    btn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  return (
    <section
      ref={settingsRootRef}
      className="wb-settings"
      data-settings-route=""
      data-settings-active-category={settingsCategory}
      aria-label="设置与辅助"
    >
      <header className="wb-index-head">
        <div>
          <div className="wb-index-kicker">{locale === 'en' ? 'Settings' : '设置'}</div>
          <h1>{locale === 'en' ? 'Models, Packs, Appearance & Diagnostics' : '模型、领域包、外观与诊断'}</h1>
          <p>
            {locale === 'en'
              ? 'API keys and model credentials stay locally on this device and are never written into research evidence.'
              : '密钥与模型凭证仅保存在本机，不会写入研究存证。'}
          </p>
        </div>
        <div className="wb-index-actions">
          <button type="button" className="wb-toolbar-btn" onClick={refreshModels} disabled={modelSnapshot.loading} data-settings-refresh-models="">
            <Icon name="refresh" />模型
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={loadDiagnostics} data-settings-refresh-diagnostics="">
            <Icon name="refresh" />诊断
          </button>
        </div>
      </header>

      <div className="wb-settings-cat-bar">
        <nav
          className="wb-settings-cat-nav"
          role="tablist"
          aria-label={locale === 'en' ? 'Settings categories' : '设置分类'}
          data-settings-category-nav=""
          onKeyDown={handleCategoryTabKeyDown}
        >
          {SETTINGS_CATEGORY_TABS.map((tab) => {
            const active = settingsCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className="wb-settings-cat-tab"
                data-settings-category-tab={tab.id}
                onClick={(event) => {
                  setSettingsCategory(tab.id);
                  setFocusedSection(null);
                  event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                }}
              >
                {locale === 'en' ? tab.en : tab.zh}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="wb-settings-grid" role="tabpanel" aria-label={locale === 'en' ? 'Settings content' : '设置内容'}>
        {showSection('models') ? (
          <ModelsSettingsSection
            snapshot={modelSnapshot}
            viewModel={modelViewModel}
            agentReasoningEffort={agentReasoningEffort}
            locale={locale}
            focused={focusedSection === 'models'}
            onSelectModel={setAgentModel}
            onSelectReasoningEffort={setAgentReasoningEffort}
          />
        ) : null}

        {showSection('auto-titling') ? (
          <AutoTitlingSettingsCard
            modelCatalog={modelViewModel.modelCatalog}
            resolvedHostDefault={modelViewModel.resolvedHostDefault}
            modelsLoading={modelSnapshot.loading}
            locale={locale}
            env={activeEnv}
          />
        ) : null}

        {showSection('card-interactive-view') ? (
          <CardInteractiveViewSettingsCard
            modelCatalog={modelViewModel.modelCatalog}
            resolvedHostDefault={modelViewModel.resolvedHostDefault}
            modelsLoading={modelSnapshot.loading}
            locale={locale}
            env={activeEnv}
          />
        ) : null}

        {showSection('workspace-conventions') ? (
          <WorkspaceConventionsSettingsCard env={activeEnv} />
        ) : null}

        {showSection('roles') ? (
          <RolesSettingsSection
            agentRole={agentRole}
            onSetAgentRole={setAgentRole}
            focused={focusedSection === 'roles'}
            env={activeEnv}
          />
        ) : null}

        {showSection('keys') ? (
          <CredentialsVaultSection
            snapshot={modelSnapshot}
            focused={focusedSection === 'keys'}
            onOpenModelConnection={() => { openModelConnection({ tab: 'magpie' }); }}
          />
        ) : null}

        {showSection('execution-budget') ? (
          <section
            className="wb-settings-card"
            data-settings-section="execution-budget"
            data-settings-focused={focusedSection === 'execution-budget' ? 'true' : undefined}
          >
            <h2>执行预算默认设置</h2>
            <p className="wb-settings-note">配置新任务执行时的默认调用上限与超时约束，支持本地持久化。</p>
            <div className="wb-settings-field-row">
              <label className="wb-settings-field">
                <span>最大调用次数 (maxCalls)</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={executionBudget.maxCalls}
                  onChange={(event) => {
                    const val = parseInt(event.target.value, 10);
                    if (Number.isFinite(val) && val > 0) {
                      setExecutionBudget({ ...executionBudget, maxCalls: val });
                    }
                  }}
                  data-budget-max-calls=""
                />
              </label>
              <label className="wb-settings-field">
                <span>超时限制（秒）</span>
                <input
                  type="number"
                  min={10}
                  max={3600}
                  value={Math.round(executionBudget.deadlineMs / 1000)}
                  onChange={(event) => {
                    const secs = parseInt(event.target.value, 10);
                    if (Number.isFinite(secs) && secs > 0) {
                      setExecutionBudget({ ...executionBudget, deadlineMs: secs * 1000 });
                    }
                  }}
                  data-budget-deadline-secs=""
                />
              </label>
            </div>
          </section>
        ) : null}

        {showSection('notifications') ? (
          <section
            className="wb-settings-card"
            data-settings-section="notifications"
            data-settings-focused={focusedSection === 'notifications' ? 'true' : undefined}
          >
            <h2>分支回答通知</h2>
            {notificationPermission === 'default' ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => {
                  void activeEnv.runtime.requestNotificationPermission().then(setNotificationPermission);
                }}
              >
                开启系统通知
              </button>
            ) : (
              <p role="status">
                {notificationPermission === 'granted'
                  ? '屏幕外的分支答完时，系统会逐条通知。'
                  : notificationPermission === 'denied'
                    ? '可在浏览器的网站设置中允许通知。'
                    : '当前浏览器环境无法发送系统通知。'}
              </p>
            )}
          </section>
        ) : null}

        {showSection('appearance') ? (
          <section
            className="wb-settings-card"
            data-settings-section="appearance"
            data-settings-focused={focusedSection === 'appearance' ? 'true' : undefined}
          >
            <h2>外观</h2>
            <label className="wb-settings-field">
              <span>工作台主题</span>
              <select
                value={theme}
                onChange={(event) => setTheme(normalizeWorkbenchTheme(event.target.value))}
                data-theme-select=""
              >
                <option value="archival-light">档案浅屏（默认 · 暖白档案纸）</option>
                <option value="precision-dark">精密暗屏（低眩光暗岩工作台）</option>
                <option value="command-dark">指挥暗屏（深海高对比演示风格）</option>
              </select>
            </label>
            <div className="wb-settings-theme-grid" role="group" aria-label="快捷切换工作台主题" data-settings-theme-grid="">
              {THEME_CARD_OPTIONS.map((item) => {
                const active = theme === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`wb-settings-theme-card${active ? ' is-active' : ''}`}
                    data-settings-theme-option={item.id}
                    aria-pressed={active}
                    onClick={() => setTheme(item.id)}
                  >
                    <span className="wb-settings-theme-card-head">
                      <span className={`wb-theme-swatch wb-theme-swatch--${item.id}`} aria-hidden="true" />
                      <span className="wb-settings-theme-card-name">{item.name}</span>
                      <span className="wb-settings-theme-card-badge">{item.badge}</span>
                    </span>
                    <span className="wb-settings-theme-card-desc">{item.desc}</span>
                  </button>
                );
              })}
            </div>
            <label className="wb-settings-field">
              <span>{locale === 'en' ? 'Interface language' : '界面语言'}</span>
              <select
                value={locale}
                onChange={(event) => setLocale(event.target.value === 'en' ? 'en' : 'zh')}
                aria-describedby="wb-locale-beta-note"
                data-locale-select=""
              >
                <option value="zh">中文</option>
                <option value="en">English (Beta)</option>
              </select>
            </label>
            <p id="wb-locale-beta-note" className="wb-settings-note" data-locale-beta-note="">
              {locale === 'en'
                ? 'English (Beta): covers navigation and shell chrome; some settings and domain pack panels remain in Chinese (英文界面当前为 Beta，部分设置项与领域包面板仍保留中文)。'
                : 'English (Beta) 目前覆盖导航与工作台壳层，部分设置项与领域包面板仍为中文（English UI is currently in Beta; some settings and domain pack panels remain in Chinese）。'}
            </p>
            <label className="wb-settings-field">
              <span>画布纸面</span>
              <select value={paper} onChange={(event) => setPaper(event.target.value === 'grid' ? 'grid' : 'plain')} data-paper-select="">
                <option value="plain">纸面</option>
                <option value="grid">网格</option>
              </select>
            </label>
            <p className="wb-settings-note">
              中英切换作用于工作台导航与壳层，证据正文保持原文；工作台主题全局覆盖导航栏、画布、会话报表台与弹窗，并实时同步至已挂载的领域包隔离面板（面板默认跟随宿主，允许局部或场景覆写）。
            </p>
          </section>
        ) : null}

        {showSection('data') ? (
          <CanvasBackupSettingsSection
            source={source}
            projectId={projectId}
            projectName={projectName}
            tutorialActive={tutorialActive}
            nodes={nodes}
            edges={edges}
            locale={locale}
            focused={focusedSection === 'data'}
            onNotify={notify}
            onRequestConfirm={requestConfirm}
            env={activeEnv}
          />
        ) : null}

        {showSection('presentation') ? (
          <section
            className="wb-settings-card"
            data-settings-section="presentation"
            data-settings-focused={focusedSection === 'presentation' ? 'true' : undefined}
          >
            <h2>演示</h2>
            <p className="wb-settings-note">隐藏工作台导航栏，只保留画布；画布同时进入只读。</p>
            <div className="wb-settings-actions">
              <button type="button" className="wb-toolbar-btn" onClick={enterPresentation} data-enter-presentation="">
                <Icon name="book" />进入演示模式
              </button>
              {recordPresentation ? (
                <button type="button" className="wb-toolbar-btn" onClick={() => setRecordPresentation(false)} data-exit-presentation="">
                  退出演示
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {showSection('tutorial') ? (
          <section
            className="wb-settings-card"
            data-settings-section="tutorial"
            data-settings-focused={focusedSection === 'tutorial' ? 'true' : undefined}
          >
            <h2>教程</h2>
            <ol className="wb-settings-steps">
              <li>在「画布」点击「新建对话」或右键空白处创建思维节点；在顶栏选择全局默认执行模式与模型，右键单卡可按需覆盖。</li>
              <li>从节点右侧端口拖拽拉出分支追问，或导入本地文档/便签作为上下文连线引用。</li>
              <li>选中任意节点打开右侧详情抽屉，查看完整回答、多轮问答、图表与组合视图区块排序。</li>
              <li>从顶栏或节点菜单进入「会话模式」，在中栏工作区报表台查看预设报表与分析图，并在右侧线性对话栏继续追问或将结论发送到画布。</li>
            </ol>
            <div className="wb-settings-actions">
              <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" onClick={() => openGuidedTutorial()} data-settings-open-tutorial="">
                <Icon name="book" />打开教程导览画布
              </button>
              <button type="button" className="wb-toolbar-btn" onClick={() => setTutorialDone(!tutorialDone)} data-tutorial-toggle="">
                <Icon name="check" />{tutorialDone ? '重置教程状态' : '标记教程已完成'}
              </button>
              <span className="wb-pill wb-pill--material">{tutorialDone ? '已完成' : '未完成'}</span>
            </div>
          </section>
        ) : null}

        {showSection('diagnostics') ? (
          <section
            className="wb-settings-card"
            data-settings-section="diagnostics"
            data-settings-focused={focusedSection === 'diagnostics' ? 'true' : undefined}
          >
            <h2>诊断</h2>
            {diagnostics.error ? <div className="wb-index-warning" data-diagnostics-error="">{diagnostics.error}</div> : null}
            <SettingsHostDriftNotice />
            <dl className="wb-settings-kv">
              <dt>版本</dt>
              <dd data-diagnostic-version="">
                {diagnostics.version?.version ?? '未记录'}
                {diagnostics.version?.latest && diagnostics.version.latest !== diagnostics.version.version
                  ? ` → ${diagnostics.version.latest}`
                  : ''}
              </dd>
              <dt>本地会话</dt><dd data-diagnostic-sessions="">{diagnostics.sessionCount ?? '未记录'}</dd>
              <dt>运行模式</dt><dd>原生工作台（隔离样式域）</dd>
            </dl>
          </section>
        ) : null}

        {showSection('operations') ? (
          <section
            className="wb-settings-card"
            data-settings-section="operations"
            data-settings-focused={focusedSection === 'operations' ? 'true' : undefined}
          >
            <h2>会话导入</h2>
            <p className="wb-settings-note">将已有本地会话导入当前工作台，在会话模式或画布中继续整理研究脉络。</p>
            <div className="wb-settings-actions">
              <button type="button" className="wb-toolbar-btn" onClick={() => setRoute('session')} data-operation-import="">
                <Icon name="file" />导入会话
              </button>
            </div>
          </section>
        ) : null}

        <DesktopPacksAndReleaseSection
          showPacks={showSection('desktop-domain-packs')}
          showRelease={showSection('desktop-release')}
          focusedSection={focusedSection}
          fallbackWhenEmpty={settingsCategory === 'packs'}
          domainExtensions={domainExtensions}
          locale={locale}
          env={activeEnv}
        />

        {showSection('brand') ? (
          <details
            className="wb-settings-about"
            data-settings-section="brand"
            data-settings-focused={focusedSection === 'brand' ? 'true' : undefined}
          >
            <summary>关于 {BRAND.displayName}</summary>
            <p>连接科学证据、本地工作区与推理画布，展开可审计的研究探索。</p>
            <p>
              {domainExtensions.length > 0
                ? `已挂载领域包：${domainExtensions.map((extension) => extension.name).join('、')}。`
                : '当前运行在通用工作台模式（未挂载领域包）。'}
            </p>
          </details>
        ) : null}
      </div>
    </section>
  );
}
