import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Icon } from '../canvas/icons.tsx';
import { preferredScrollBehavior } from '../lib/a11y.ts';
import { BRAND } from '../lib/brand.ts';
import {
  formatHostDriftMessage,
  getHostDriftState,
  probeHostDriftOnce,
  subscribeHostDrift,
} from '../lib/dsh-host-drift.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
  type NotificationPermissionState,
} from '../lib/host-environment-port.ts';
import { type WorkbenchLocale, type WorkbenchTheme } from '../lib/settings.ts';
import { useHostDiagnosticsController } from '../lib/settings-slices/diagnostics-and-probes-slice.ts';
import { useModelChannelSettings } from '../lib/settings-slices/model-channel-slice.ts';
import { resolveSettingsSectionCategory, type SettingsCategory } from '../lib/ui-slice.ts';
import { useWorkbench } from '../store.ts';
import { AutoTitlingSettingsCard } from './settings/AutoTitlingSection.tsx';
import { DesktopCapabilitiesSection } from './settings/DesktopCapabilitiesSection.tsx';
import { DesktopTimelineMemorySection } from './settings/DesktopTimelineMemorySection.tsx';
import { DesktopReleaseSection } from './settings/DesktopReleaseSection.tsx';
import { VoiceModelSettingsSection } from './settings/VoiceModelSettingsSection.tsx';
import { FastDecisionEngineSettingsCard } from './settings/FastDecisionEngineSection.tsx';
import { CanvasBackupSettingsSection } from './settings/RolesAndBackupSections.tsx';
import { WorkspaceConventionsSettingsCard } from './settings/WorkspaceConventionsSection.tsx';

export {
  AutoTitlingSettingsCard,
  DesktopCapabilitiesSection,
  DesktopTimelineMemorySection,
  DesktopReleaseSection,
  FastDecisionEngineSettingsCard,
  VoiceModelSettingsSection,
};

const SETTINGS_CATEGORY_TABS: ReadonlyArray<{
  id: SettingsCategory;
  zh: string;
  en: string;
}> = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'models-workspace', zh: '工作区与命名', en: 'Workspace & Naming' },
  { id: 'appearance', zh: '外观与数据', en: 'Appearance & Data' },
  { id: 'advanced', zh: '高级与诊断', en: 'Advanced & Diagnostics' },
];

const THEME_CARD_OPTIONS: ReadonlyArray<{
  id: WorkbenchTheme;
  name: string;
  nameEn: string;
  desc: string;
  descEn: string;
  badge: string;
  badgeEn: string;
}> = [
  {
    id: 'archival-light',
    name: '档案浅屏',
    nameEn: 'Archival Light',
    desc: '暖白纸面 · 植物深绿',
    descEn: 'Warm paper · Botanical green',
    badge: '默认',
    badgeEn: 'Default',
  },
  {
    id: 'precision-dark',
    name: '精密暗屏',
    nameEn: 'Precision Dark',
    desc: '暗岩哑光 · 翡翠细线',
    descEn: 'Matte slate · Emerald hairlines',
    badge: '低眩光',
    badgeEn: 'Low glare',
  },
  {
    id: 'command-dark',
    name: '指挥暗屏',
    nameEn: 'Command Dark',
    desc: '深海蓝黑 · 高对比投影',
    descEn: 'Deep navy · High-contrast projection',
    badge: '演示推荐',
    badgeEn: 'Presenter',
  },
];

const DESKTOP_ONLY_SETTINGS_SECTIONS = new Set([
  'desktop-capabilities',
  'desktop-timeline-memory',
  'voice-model',
]);

function SettingsHostDriftNotice({ locale }: { locale: WorkbenchLocale }) {
  const drift = useSyncExternalStore(subscribeHostDrift, getHostDriftState, getHostDriftState);
  useEffect(() => {
    void probeHostDriftOnce();
  }, []);
  if (!drift.drifted) return null;
  const message = formatHostDriftMessage(locale);
  return (
    <div className="wb-index-warning" role="status" data-settings-host-drift="">
      {locale === 'en'
        ? `${message} (Missing routes: ${drift.missingRoutes.join(', ')})`
        : `${message}（缺失路由：${drift.missingRoutes.join('、')}）`}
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
  const isDesktopRuntime = activeEnv.getDesktopBridge() !== null;
  const hasDesktopCapabilities = Boolean(activeEnv.getDesktopBridge()?.capabilities);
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
  const paper = useWorkbench((state) => state.paper);
  const theme = useWorkbench((state) => state.theme);
  const locale = useWorkbench((state) => state.locale);
  const setPaper = useWorkbench((state) => state.setPaper);
  const setTheme = useWorkbench((state) => state.setTheme);
  const setLocale = useWorkbench((state) => state.setLocale);
  const settingsCategory = useWorkbench((state) => state.settingsCategory);
  const settingsFocusSection = useWorkbench((state) => state.settingsFocusSection);
  const setSettingsCategory = useWorkbench((state) => state.setSettingsCategory);
  const clearSettingsFocusSection = useWorkbench((state) => state.clearSettingsFocusSection);
  const notify = useWorkbench((state) => state.notify);

  const settingsRootRef = useRef<HTMLElement>(null);
  const [focusedSection, setFocusedSection] = useState<string | null>(settingsFocusSection);

  const {
    snapshot: modelSnapshot,
    viewModel: modelViewModel,
    openModelConnection,
  } = useModelChannelSettings({ agentModel, agentReasoningEffort, locale, env: activeEnv });
  const canOpenDshSettings = Boolean(activeEnv.catalog.canOpenDshSettings?.());
  const openDshSettings = () => activeEnv.catalog.openDshSettings?.() ?? false;

  const {
    snapshot: diagnostics,
    loadDiagnostics,
  } = useHostDiagnosticsController(activeEnv);

  useEffect(() => {
    if (!settingsFocusSection) return undefined;
    if (!hasDesktopCapabilities && DESKTOP_ONLY_SETTINGS_SECTIONS.has(settingsFocusSection)) {
      setFocusedSection(null);
      clearSettingsFocusSection();
      return undefined;
    }
    const isLegacyModelSection = settingsFocusSection === 'models' || settingsFocusSection === 'keys';
    if (isLegacyModelSection && openModelConnection({ tab: 'magpie' })) {
      clearSettingsFocusSection();
      return undefined;
    }
    const targetSection = isLegacyModelSection ? 'host-settings' : settingsFocusSection;
    setFocusedSection(targetSection);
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
  }, [settingsFocusSection, settingsCategory, clearSettingsFocusSection, openModelConnection, hasDesktopCapabilities]);

  const showSection = (sectionId: string): boolean => (
    settingsCategory === 'all' || resolveSettingsSectionCategory(sectionId) === settingsCategory
  );

  const isEn = locale === 'en';
  const visibleCards: Array<{ id: string; node: ReactNode }> = [];
  if (showSection('host-settings')) {
    visibleCards.push({
      id: 'host-settings',
      node: (
        <section
          key="host-settings"
          className="wb-settings-card"
          data-settings-section="host-settings"
          data-settings-focused={focusedSection === 'host-settings' ? 'true' : undefined}
        >
          <h2>{isEn ? 'Models, Accounts, Plugins & MCP' : '模型、账号、插件与 MCP'}</h2>
          <p className="wb-settings-note">
            {isEn
              ? 'Manage model gateways, account sign-in, plugins, and MCP servers in unified Model Connection or native dsh Settings. Inline Execution Channel pickers in Canvas and Session remain unaffected.'
              : '模型网关、账号授权、插件与 MCP 服务器统一在「模型接入」或 dsh 原生设置中管理；画布与会话内的执行通道选择器仍可直接使用。'}
          </p>
          {(modelSnapshot.canOpenModelConnection || canOpenDshSettings) ? (
            <div className="wb-settings-actions">
              {modelSnapshot.canOpenModelConnection ? (
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-settings-open-model-connection=""
                  onClick={() => { openModelConnection({ tab: 'magpie' }); }}
                >
                  {isEn ? 'Open Model Connection' : '打开模型接入'}
                </button>
              ) : null}
              {canOpenDshSettings ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-settings-open-dsh-settings=""
                  onClick={() => { openDshSettings(); }}
                >
                  {isEn ? 'Open dsh Settings' : '打开 dsh 原生设置'}
                </button>
              ) : null}
            </div>
          ) : (
            <p className="wb-settings-note">
              {isEn
                ? 'Use the Model Connection / Settings entry at the bottom of the left sidebar.'
                : '请从左侧栏底部的「模型接入 / 设置」入口打开。'}
            </p>
          )}
        </section>
      ),
    });
  }
  if (showSection('auto-titling')) {
    visibleCards.push({
      id: 'auto-titling',
      node: (
        <AutoTitlingSettingsCard
          key="auto-titling"
          modelCatalog={modelViewModel.modelCatalog}
          resolvedHostDefault={modelViewModel.resolvedHostDefault}
          modelsLoading={modelSnapshot.loading}
          locale={locale}
        />
      ),
    });
  }
  if (showSection('fast-decision-engine')) {
    visibleCards.push({
      id: 'fast-decision-engine',
      node: (
        <FastDecisionEngineSettingsCard
          key="fast-decision-engine"
          modelCatalog={modelViewModel.modelCatalog}
          resolvedHostDefault={modelViewModel.resolvedHostDefault}
          modelsLoading={modelSnapshot.loading}
          locale={locale}
          focused={focusedSection === 'fast-decision-engine'}
          env={activeEnv}
        />
      ),
    });
  }
  if (hasDesktopCapabilities && showSection('desktop-capabilities')) {
    visibleCards.push({
      id: 'desktop-capabilities',
      node: (
        <DesktopCapabilitiesSection
          key="desktop-capabilities"
          focused={focusedSection === 'desktop-capabilities'}
          locale={locale}
          theme={theme}
          env={activeEnv}
        />
      ),
    });
  }
  if (hasDesktopCapabilities && showSection('desktop-timeline-memory')) {
    visibleCards.push({
      id: 'desktop-timeline-memory',
      node: (
        <DesktopTimelineMemorySection
          key="desktop-timeline-memory"
          focused={focusedSection === 'desktop-timeline-memory'}
          locale={locale}
          env={activeEnv}
        />
      ),
    });
  }
  if (hasDesktopCapabilities && showSection('voice-model')) {
    visibleCards.push({
      id: 'voice-model',
      node: (
        <VoiceModelSettingsSection
          key="voice-model"
          focused={focusedSection === 'voice-model'}
          locale={locale}
          env={activeEnv}
        />
      ),
    });
  }
  if (showSection('workspace-conventions')) {
    visibleCards.push({
      id: 'workspace-conventions',
      node: <WorkspaceConventionsSettingsCard key="workspace-conventions" locale={locale} env={activeEnv} />,
    });
  }
  if (showSection('appearance')) {
    visibleCards.push({
      id: 'appearance',
      node: (
        <section
          key="appearance"
          className="wb-settings-card"
          data-settings-section="appearance"
          data-settings-focused={focusedSection === 'appearance' ? 'true' : undefined}
        >
          <h2>{isEn ? 'Appearance' : '外观'}</h2>
          <div className="wb-settings-field">
            <span>{isEn ? 'Workbench theme' : '工作台主题'}</span>
            <div
              className="wb-settings-theme-grid"
              role="group"
              aria-label={isEn ? 'Switch workbench theme' : '快捷切换工作台主题'}
              data-settings-theme-grid=""
            >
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
                      <span className="wb-settings-theme-card-name">{isEn ? item.nameEn : item.name}</span>
                      <span className="wb-settings-theme-card-badge">{isEn ? item.badgeEn : item.badge}</span>
                    </span>
                    <span className="wb-settings-theme-card-desc">{isEn ? item.descEn : item.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <label className="wb-settings-field">
            <span>{isEn ? 'Interface language' : '界面语言'}</span>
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
            {isEn
              ? 'English (Beta): covers navigation, workbench chrome, and retained settings; some isolated panels or legacy sections may remain in Chinese.'
              : 'English (Beta) 目前覆盖导航、工作台壳层与保留设置项，部分隔离面板或历史区块仍为中文。'}
          </p>
          <label className="wb-settings-field">
            <span>{isEn ? 'Canvas background' : '画布纸面'}</span>
            <select value={paper} onChange={(event) => setPaper(event.target.value === 'grid' ? 'grid' : 'plain')} data-paper-select="">
              <option value="plain">{isEn ? 'Paper' : '纸面'}</option>
              <option value="grid">{isEn ? 'Grid' : '网格'}</option>
            </select>
          </label>
          <p className="wb-settings-note">
            {isEn
              ? 'Language switching updates navigation and workbench chrome while keeping evidence content unchanged. Workbench theme applies across navigation, canvas, Exploration Stage, and dialogs, and syncs live to mounted isolated micro-apps (which follow the host by default and may override locally).'
              : '中英切换作用于工作台导航与壳层，证据正文保持原文；工作台主题全局覆盖导航栏、画布、探索舞台与弹窗，并实时同步至已挂载的隔离微应用面板（面板默认跟随宿主，允许局部或场景覆写）。'}
          </p>
        </section>
      ),
    });
  }
  if (showSection('notifications')) {
    visibleCards.push({
      id: 'notifications',
      node: (
        <section
          key="notifications"
          className="wb-settings-card"
          data-settings-section="notifications"
          data-settings-focused={focusedSection === 'notifications' ? 'true' : undefined}
        >
          <h2>{isEn ? 'Branch Reply Notifications' : '分支回答通知'}</h2>
          {notificationPermission === 'default' ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => {
                void activeEnv.runtime.requestNotificationPermission().then(setNotificationPermission);
              }}
            >
              {isEn ? 'Enable system notifications' : '开启系统通知'}
            </button>
          ) : (
            <p role="status">
              {notificationPermission === 'granted'
                ? (isEn ? 'Notify for each off-screen branch reply when it finishes.' : '屏幕外的分支答完时，系统会逐条通知。')
                : notificationPermission === 'denied'
                  ? (isEn ? 'Allow notifications in your browser site settings.' : '可在浏览器的网站设置中允许通知。')
                  : (isEn ? 'System notifications are unavailable in this browser environment.' : '当前浏览器环境无法发送系统通知。')}
            </p>
          )}
        </section>
      ),
    });
  }
  if (showSection('data')) {
    visibleCards.push({
      id: 'data',
      node: (
        <CanvasBackupSettingsSection
          key="data"
          source={source}
          projectId={projectId}
          projectName={projectName}
          nodes={nodes}
          edges={edges}
          locale={locale}
          focused={focusedSection === 'data'}
          onNotify={notify}
          env={activeEnv}
        />
      ),
    });
  }
  if (showSection('diagnostics')) {
    visibleCards.push({
      id: 'diagnostics',
      node: (
        <section
          key="diagnostics"
          className="wb-settings-card"
          data-settings-section="diagnostics"
          data-settings-focused={focusedSection === 'diagnostics' ? 'true' : undefined}
        >
          <h2>{isEn ? 'Diagnostics' : '诊断'}</h2>
          {diagnostics.error ? <div className="wb-index-warning" role="status" data-diagnostics-error="">{diagnostics.error}</div> : null}
          <SettingsHostDriftNotice locale={locale} />
          <dl className="wb-settings-kv">
            <dt>{isEn ? 'Version' : '版本'}</dt>
            <dd data-diagnostic-version="">
              {diagnostics.version?.version ?? (isEn ? 'Not recorded' : '未记录')}
              {diagnostics.version?.latest && diagnostics.version.latest !== diagnostics.version.version
                ? ` → ${diagnostics.version.latest}`
                : ''}
            </dd>
            <dt>{isEn ? 'Local sessions' : '本地会话'}</dt>
            <dd data-diagnostic-sessions="">{diagnostics.sessionCount ?? (isEn ? 'Not recorded' : '未记录')}</dd>
            <dt>{isEn ? 'Runtime mode' : '运行模式'}</dt>
            <dd>
              {isDesktopRuntime
                ? (isEn ? 'Desktop workbench' : '桌面应用工作台')
                : (isEn ? 'Browser workbench' : '浏览器工作台')}
            </dd>
          </dl>
        </section>
      ),
    });
  }
  if (showSection('desktop-release')) {
    visibleCards.push({
      id: 'desktop-release',
      node: (
        <DesktopReleaseSection
          key="desktop-release"
          focused={focusedSection === 'desktop-release'}
          locale={locale}
          env={activeEnv}
        />
      ),
    });
  }

  const splitIndex = visibleCards.length === 3 ? 1 : Math.ceil(visibleCards.length / 2);
  const leftColumnCards = visibleCards.slice(0, splitIndex);
  const rightColumnCards = visibleCards.slice(splitIndex);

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
      aria-label={isEn ? 'Settings and utilities' : '设置与辅助'}
    >
      <header className="wb-index-head">
        <div>
          <div className="wb-index-kicker">{isEn ? 'Settings' : '设置'}</div>
          <h1>{isEn ? 'Appearance, Workspace & Diagnostics' : '外观、工作区与诊断'}</h1>
          <p>
            {isEn
              ? 'Configure Phytory theme, naming, workspace conventions, backups, and diagnostics. Manage models, accounts, plugins, and MCP servers in Model Connection or dsh Settings.'
              : '配置 Phytory 外观、命名、工作区约定、备份与诊断；模型、账号、插件与 MCP 请在模型接入或 dsh 原生设置中管理。'}
          </p>
        </div>
        <div className="wb-index-actions">
          <button type="button" className="wb-toolbar-btn" onClick={loadDiagnostics} data-settings-refresh-diagnostics="">
            <Icon name="refresh" />{isEn ? 'Diagnostics' : '诊断'}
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
        {leftColumnCards.length > 0 ? (
          <div className="wb-settings-col" data-settings-col="left">
            {leftColumnCards.map((entry) => entry.node)}
          </div>
        ) : null}
        {rightColumnCards.length > 0 ? (
          <div className="wb-settings-col" data-settings-col="right">
            {rightColumnCards.map((entry) => entry.node)}
          </div>
        ) : null}

        {showSection('brand') ? (
          <details
            className="wb-settings-about"
            data-settings-section="brand"
            data-settings-focused={focusedSection === 'brand' ? 'true' : undefined}
          >
            <summary>{isEn ? `About ${BRAND.name}` : `关于 ${BRAND.displayName}`}</summary>
            <p>
              {isEn
                ? 'Connects scientific evidence, local workspaces, and reasoning canvases for auditable research exploration.'
                : '连接科学证据、本地工作区与推理画布，展开可审计的研究探索。'}
            </p>
          </details>
        ) : null}
      </div>
    </section>
  );
}
