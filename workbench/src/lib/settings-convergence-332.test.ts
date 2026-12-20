import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

interface ConvergenceHarness {
  renderSettings: (opts: {
    locale?: 'zh' | 'en';
    category?: 'all' | 'models-workspace' | 'appearance' | 'advanced';
    focusSection?: string | null;
    withDesktop?: boolean;
    emptyWorkspaces?: boolean;
    seedDrift?: boolean;
    canOpenModelConnection?: boolean;
    canOpenDshSettings?: boolean;
  }) => { html: string; requestedUrls: string[] };
  testLegacyDeepLink: (opts: {
    section: 'models' | 'keys' | 'fast-decision-engine';
    openModelConnectionResult: boolean;
  }) => {
    route: string;
    settingsCategory: string;
    settingsActiveSection: string | null;
    settingsFocusSection: string | null;
    openCalls: Array<{ tab?: 'magpie' | 'deepseek' } | undefined>;
  };
  renderInlineChannelAndAutoTitle: () => {
    settingsHtml: string;
    pickerHtml: string;
  };
  renderDualModeSurfaces: (opts: { withDesktop: boolean }) => {
    headerHtml: string;
    canvasHtml: string;
    sessionHtml: string;
    settingsAllHtml: string;
    settingsAdvancedHtml: string;
    requestedUrls: string[];
  };
  resolveSettingsSectionCategory: (section: string) => string;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<ConvergenceHarness>({
    resolveDir: LIB_DIR,
    sourcefile: 'settings-convergence-332-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { WorkbenchApp } from '../App.tsx';
      import { CanvasRoute } from '../canvas/CanvasRoute.tsx';
      import { ExecutionChannelPicker } from '../canvas/ExecutionChannelPicker.tsx';
      import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';
      import {
        createInMemoryDesktopCapabilitiesBridge,
        createInMemoryHostEnvironmentPort,
        withHostEnvironmentPort,
      } from './host-environment-port.ts';
      import { createInMemoryMaterialsHost } from './materials/host.ts';
      import { reportHostRouteDrift, resetHostDriftForTests } from './dsh-host-drift.ts';
      import { resolveSettingsSectionCategory } from './ui-slice.ts';

      const SAMPLE_CATALOG = {
        models: [
          { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
          {
            id: 'magpie::gpt-5',
            name: 'GPT-5',
            provider: 'magpie',
            providerName: 'Magpie',
            reasoning: {
              defaultEffort: 'medium',
              efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
            },
          },
        ],
        defaultSelection: { provider: 'magpie', model: 'gpt-5', reasoningEffort: 'medium' },
      };

      function withWorkbenchPatch<T>(patch: Record<string, unknown>, fn: () => T): T {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState() as Record<string, unknown>;
        const prev: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) prev[k] = init[k];
        Object.assign(init, patch);
        try {
          return fn();
        } finally {
          Object.assign(init, prev);
          resetWorkbenchStore();
        }
      }

      export function renderSettings(opts: {
        locale?: 'zh' | 'en';
        category?: 'all' | 'models-workspace' | 'appearance' | 'advanced';
        focusSection?: string | null;
        withDesktop?: boolean;
        emptyWorkspaces?: boolean;
        seedDrift?: boolean;
        canOpenModelConnection?: boolean;
        canOpenDshSettings?: boolean;
      }) {
        const requestedUrls: string[] = [];
        const cap = opts.withDesktop ? createInMemoryDesktopCapabilitiesBridge() : null;
        const env = createInMemoryHostEnvironmentPort({
          ...(cap ? {
            desktop: {
              capabilities: cap.bridge,
              permissions: cap.permissions,
              overlays: cap.overlays,
              releaseInfo: {
                get: async () => ({ currentVersion: '0.3.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
                openReleasesPage: async () => true,
              },
            },
          } : {}),
          materialsHost: createInMemoryMaterialsHost({
            workspaces: opts.emptyWorkspaces ? [] : [{ workspaceId: 'ws-332', title: 'Lab 332' }],
          }),
          initialModelCatalog: SAMPLE_CATALOG,
          canOpenModelConnection: () => opts.canOpenModelConnection ?? true,
          openModelConnection: () => opts.canOpenModelConnection ?? true,
          canOpenDshSettings: () => opts.canOpenDshSettings ?? true,
          openDshSettings: () => opts.canOpenDshSettings ?? true,
          fetch: (async (input: RequestInfo | URL) => {
            requestedUrls.push(String(input));
            return new Response(JSON.stringify({}), { status: 200 });
          }) as typeof fetch,
        });

        resetHostDriftForTests();
        if (opts.seedDrift) {
          reportHostRouteDrift('/thoughtdag/api/skills', { hasLiveHost: true });
        }
        try {
          const html = withHostEnvironmentPort(env, () =>
            withWorkbenchPatch({
              ready: true,
              source: 'project',
              readOnly: false,
              route: 'aux',
              locale: opts.locale ?? 'zh',
              projectId: 'proj-332',
              projectName: 'Settings 332',
              settingsCategory: opts.category ?? 'all',
              settingsFocusSection: opts.focusSection ?? null,
              nodes: [],
              edges: [],
              history: emptyHistory(),
            }, () => renderToStaticMarkup(React.createElement(SettingsRoute, { env }))),
          );
          return { html, requestedUrls };
        } finally {
          resetHostDriftForTests();
        }
      }

      export function testLegacyDeepLink(opts: {
        section: 'models' | 'keys' | 'fast-decision-engine';
        openModelConnectionResult: boolean;
      }) {
        const env = createInMemoryHostEnvironmentPort({
          openModelConnection: () => opts.openModelConnectionResult,
          canOpenModelConnection: () => opts.openModelConnectionResult,
        });
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          route: 'canvas',
          projectId: 'proj-332',
          projectName: 'Settings 332',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });
        try {
          withHostEnvironmentPort(env, () => {
            useWorkbench.getState().openSettingsSection(opts.section);
          });
          const snap = useWorkbench.getState();
          return {
            route: snap.route,
            settingsCategory: snap.settingsCategory,
            settingsActiveSection: snap.settingsActiveSection,
            settingsFocusSection: snap.settingsFocusSection,
            openCalls: env.openModelConnectionCalls,
          };
        } finally {
          resetWorkbenchStore();
        }
      }

      export function renderInlineChannelAndAutoTitle() {
        const env = createInMemoryHostEnvironmentPort({
          initialModelCatalog: SAMPLE_CATALOG,
          canOpenModelConnection: () => true,
          openModelConnection: () => true,
          canOpenDshSettings: () => true,
          openDshSettings: () => true,
        });
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          route: 'aux',
          locale: 'zh',
          projectId: 'proj-332',
          projectName: 'Settings 332',
          autoTitleModel: 'harness/agent',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });
        try {
          const settingsHtml = withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          );
          const pickerHtml = withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(React.createElement(ExecutionChannelPicker, {
              catalog: SAMPLE_CATALOG,
              modelId: 'magpie::gpt-5',
              reasoningEffort: 'high',
              locale: 'zh',
              onSelectModel: () => {},
              onSelectReasoningEffort: () => {},
            })),
          );
          return { settingsHtml, pickerHtml };
        } finally {
          resetWorkbenchStore();
        }
      }

      export function renderDualModeSurfaces(opts: { withDesktop: boolean }) {
        const requestedUrls: string[] = [];
        const cap = opts.withDesktop ? createInMemoryDesktopCapabilitiesBridge() : null;
        const env = createInMemoryHostEnvironmentPort({
          ...(cap ? {
            desktop: {
              capabilities: cap.bridge,
              permissions: cap.permissions,
              overlays: cap.overlays,
              releaseInfo: {
                get: async () => ({ currentVersion: '0.3.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
                openReleasesPage: async () => true,
              },
            },
          } : {}),
          initialModelCatalog: SAMPLE_CATALOG,
          fetch: (async (input: RequestInfo | URL) => {
            requestedUrls.push(String(input));
            return new Response(JSON.stringify({}), { status: 200 });
          }) as typeof fetch,
        });

        const base = {
          ready: true,
          source: 'project',
          readOnly: false,
          locale: 'zh',
          projectId: 'proj-332-mode',
          projectName: 'Mode 332',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        };

        const headerHtml = withHostEnvironmentPort(env, () =>
          withWorkbenchPatch({ ...base, route: 'canvas' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          ),
        );
        const canvasHtml = withHostEnvironmentPort(env, () =>
          withWorkbenchPatch({ ...base, route: 'canvas' }, () =>
            renderToStaticMarkup(React.createElement(CanvasRoute)),
          ),
        );
        const sessionHtml = withHostEnvironmentPort(env, () =>
          withWorkbenchPatch({ ...base, route: 'session' }, () =>
            renderToStaticMarkup(React.createElement(SessionChatPane, {
              workspaceId: 'ws-332',
              sessionId: 'sess-332',
              locale: 'zh',
              onSelectSession: () => {},
              onSendTurnToCanvas: () => {},
            })),
          ),
        );
        const settingsAllHtml = withHostEnvironmentPort(env, () =>
          withWorkbenchPatch({ ...base, route: 'aux', settingsCategory: 'all', settingsFocusSection: null }, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          ),
        );
        const settingsAdvancedHtml = withHostEnvironmentPort(env, () =>
          withWorkbenchPatch({ ...base, route: 'aux', settingsCategory: 'advanced', settingsFocusSection: 'desktop-capabilities' }, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          ),
        );

        return { headerHtml, canvasHtml, sessionHtml, settingsAllHtml, settingsAdvancedHtml, requestedUrls };
      }

      export { resolveSettingsSectionCategory };
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('#332 SettingsRoute removes duplicate models/keys cards & model refresh button, updates heading/tab labels, and shows single handoff entry', async () => {
  const h = await harnessPromise;
  const zh = h.renderSettings({ locale: 'zh', category: 'all', withDesktop: false });
  assert.doesNotMatch(zh.html, /data-settings-section="models"/);
  assert.doesNotMatch(zh.html, /data-settings-section="keys"/);
  assert.doesNotMatch(zh.html, /data-settings-refresh-models=""/);
  assert.doesNotMatch(zh.html, /data-credential-vault-status=""/);
  assert.doesNotMatch(zh.html, /<h1>模型、外观与诊断<\/h1>/);
  assert.match(zh.html, /<h1>外观、工作区与诊断<\/h1>/);
  assert.match(zh.html, /工作区与命名/);
  assert.match(zh.html, /data-settings-section="host-settings"/);
  assert.match(zh.html, /data-settings-open-model-connection=""/);
  assert.match(zh.html, /data-settings-open-dsh-settings=""/);
  assert.match(zh.html, /data-settings-section="auto-titling"/);
  assert.match(zh.html, /data-settings-section="workspace-conventions"/);
  assert.match(zh.html, /data-settings-section="appearance"/);
  assert.match(zh.html, /data-settings-section="notifications"/);
  assert.match(zh.html, /data-settings-section="data"/);
  assert.match(zh.html, /data-settings-section="diagnostics"/);
  assert.match(zh.html, /data-settings-section="brand"/);

  // #337: FastDecisionEngineSection is removed from every Settings category tab with zero model discovery probes
  assert.doesNotMatch(zh.html, /data-settings-section="fast-decision-engine"/);
  assert.deepEqual(
    zh.requestedUrls.filter((u) => /domain-skills\/models/i.test(u)),
    [],
    'SettingsRoute mount must send 0 fast-decision model discovery HTTP requests',
  );
  for (const cat of ['all', 'models-workspace', 'appearance', 'advanced'] as const) {
    const rendered = h.renderSettings({ locale: 'zh', category: cat, withDesktop: true });
    assert.doesNotMatch(rendered.html, /data-settings-section="fast-decision-engine"/);
    assert.deepEqual(
      rendered.requestedUrls.filter((u) => /domain-skills\/models/i.test(u)),
      [],
      `SettingsRoute category "${cat}" must send 0 fast-decision model discovery HTTP requests`,
    );
  }
  const fastDecisionDl = h.testLegacyDeepLink({ section: 'fast-decision-engine', openModelConnectionResult: false });
  assert.equal(fastDecisionDl.route, 'aux');
  assert.equal(fastDecisionDl.settingsCategory, 'all');
  assert.equal(fastDecisionDl.settingsActiveSection, null);
  assert.equal(fastDecisionDl.settingsFocusSection, null);
  assert.equal(h.resolveSettingsSectionCategory('fast-decision-engine'), 'all');

  const en = h.renderSettings({ locale: 'en', category: 'models-workspace', withDesktop: false });
  assert.match(en.html, /<h1>Appearance, Workspace &amp; Diagnostics<\/h1>/);
  assert.match(en.html, /Workspace &amp; Naming/);
  assert.match(en.html, /data-settings-section="host-settings"/);
  assert.match(en.html, /data-settings-open-model-connection=""/);
  assert.match(en.html, /data-settings-open-dsh-settings=""/);
});

test('#332 legacy deep-links for removed models/keys sections open Model Connection or fall back to host-settings safely', async () => {
  const h = await harnessPromise;

  const openedModels = h.testLegacyDeepLink({ section: 'models', openModelConnectionResult: true });
  assert.deepEqual(openedModels.openCalls, [{ tab: 'magpie' }]);
  assert.equal(openedModels.route, 'canvas');
  assert.equal(openedModels.settingsFocusSection, null);

  const fallbackKeys = h.testLegacyDeepLink({ section: 'keys', openModelConnectionResult: false });
  assert.deepEqual(fallbackKeys.openCalls, [{ tab: 'magpie' }]);
  assert.equal(fallbackKeys.route, 'aux');
  assert.equal(fallbackKeys.settingsCategory, 'models-workspace');
  assert.equal(fallbackKeys.settingsFocusSection, 'host-settings');
});

test('#332 inline ExecutionChannelPicker and AutoTitlingSettingsCard model options remain populated after deduplication', async () => {
  const h = await harnessPromise;
  const { settingsHtml, pickerHtml } = h.renderInlineChannelAndAutoTitle();
  assert.match(settingsHtml, /data-settings-section="auto-titling"/);
  assert.match(settingsHtml, /data-auto-title-model-select=""/);
  assert.match(settingsHtml, /magpie::gpt-5/);
  assert.match(pickerHtml, /GPT-5/);
  assert.match(pickerHtml, /data-execution-channel-trigger|GPT-5/);
});

test('#332 Web mode (no desktop capabilities bridge) hides perception popover trigger, canvas/session dead voice & screen-ink buttons, and all 3 desktop settings cards with zero probes', async () => {
  const h = await harnessPromise;
  const web = h.renderDualModeSurfaces({ withDesktop: false });

  assert.doesNotMatch(web.headerHtml, /data-perception-hub-trigger=/);
  assert.doesNotMatch(web.canvasHtml, /data-canvas-voice-toggle=/);
  assert.doesNotMatch(web.sessionHtml, /data-session-trigger-voice=/);
  assert.doesNotMatch(web.sessionHtml, /data-session-trigger-screen-ink=/);
  for (const html of [web.settingsAllHtml, web.settingsAdvancedHtml]) {
    assert.doesNotMatch(html, /data-settings-section="desktop-capabilities"/);
    assert.doesNotMatch(html, /data-settings-section="desktop-timeline-memory"/);
    assert.doesNotMatch(html, /data-settings-section="voice-model"/);
    assert.doesNotMatch(html, /data-settings-section="desktop-release"/);
  }
  const desktopProbeHits = web.requestedUrls.filter((u) => /timeline-memory|\/voice\/|\/cua\/|perception/i.test(u));
  assert.deepEqual(desktopProbeHits, [], 'Web mode must send 0 desktop status HTTP probes');

  for (const deepLink of ['desktop-capabilities', 'desktop-timeline-memory', 'voice-model']) {
    const dl = h.renderSettings({ category: 'advanced', focusSection: deepLink, withDesktop: false });
    assert.doesNotMatch(dl.html, new RegExp(`data-settings-section="${deepLink}"`));
    const dlProbeHits = dl.requestedUrls.filter((u) => /timeline-memory|\/voice\/|\/cua\/|perception/i.test(u));
    assert.deepEqual(dlProbeHits, [], `Web mode deep-link to ${deepLink} must send 0 probes`);
  }
});

test('#332 Desktop mode (desktop capabilities bridge present) keeps perception popover trigger, canvas/session voice & screen-ink buttons, and all 3 desktop settings cards visible', async () => {
  const h = await harnessPromise;
  const desk = h.renderDualModeSurfaces({ withDesktop: true });

  assert.match(desk.headerHtml, /data-perception-hub-trigger=/);
  assert.match(desk.canvasHtml, /data-canvas-voice-toggle=""/);
  assert.match(desk.sessionHtml, /data-session-trigger-voice=""/);
  assert.match(desk.sessionHtml, /data-session-trigger-screen-ink=""/);
  assert.match(desk.settingsAllHtml, /data-settings-section="desktop-capabilities"/);
  assert.match(desk.settingsAllHtml, /data-settings-section="desktop-timeline-memory"/);
  assert.match(desk.settingsAllHtml, /data-settings-section="voice-model"/);
  assert.match(desk.settingsAllHtml, /data-settings-section="desktop-release"/);
});

test('#320 Settings diagnostics replaces internal wording and retained Settings sections have full English coverage without untranslated CJK', async () => {
  const h = await harnessPromise;

  const zhWeb = h.renderSettings({ locale: 'zh', category: 'all', withDesktop: false, seedDrift: true });
  assert.doesNotMatch(zhWeb.html, /原生工作台|隔离样式域/);
  assert.match(zhWeb.html, /浏览器工作台/);
  assert.match(zhWeb.html, /data-settings-host-drift=""/);
  assert.doesNotMatch(zhWeb.html, /make web|make workbench-restart|热重载|复制重启命令/);

  const zhDesk = h.renderSettings({ locale: 'zh', category: 'all', withDesktop: true });
  assert.doesNotMatch(zhDesk.html, /原生工作台|隔离样式域/);
  assert.match(zhDesk.html, /桌面应用工作台/);

  const stripAllowedNonEn = (html: string) => html
    // FastDecisionEngineSection is owned by #337 (scheduled for removal).
    .replace(/<section[^>]*data-settings-section="fast-decision-engine"[^>]*>[\s\S]*?<\/section>/g, '')
    // Preserve native Chinese language autonym inside language selector.
    .replace(/<option value="zh"[^>]*>中文<\/option>/g, '')
    // Preserve caller-provided project/workspace fixture titles.
    .replace(/Settings 332|Lab 332/g, '');

  const enDesk = h.renderSettings({ locale: 'en', category: 'all', withDesktop: true, seedDrift: true });
  const enDeskClean = stripAllowedNonEn(enDesk.html);
  assert.doesNotMatch(enDeskClean, /[\u4e00-\u9fff]/, `Unexpected CJK left in English desktop Settings: ${enDeskClean.match(/.{0,20}[\u4e00-\u9fff]+.{0,20}/g)?.join(' | ')}`);
  assert.match(enDeskClean, /Archival Light/);
  assert.match(enDeskClean, /Precision Dark/);
  assert.match(enDeskClean, /Command Dark/);
  assert.match(enDeskClean, /Desktop workbench/);
  assert.match(enDeskClean, /Missing routes: \/thoughtdag\/api\/skills/);
  assert.doesNotMatch(enDeskClean, /make web|make workbench-restart|hot-reloaded|copy the restart command/i);

  const enWebEmpty = h.renderSettings({ locale: 'en', category: 'all', withDesktop: false, emptyWorkspaces: true });
  const enWebEmptyClean = stripAllowedNonEn(enWebEmpty.html);
  assert.doesNotMatch(enWebEmptyClean, /[\u4e00-\u9fff]/, `Unexpected CJK left in English web Settings (empty workspaces): ${enWebEmptyClean.match(/.{0,20}[\u4e00-\u9fff]+.{0,20}/g)?.join(' | ')}`);
  assert.match(enWebEmptyClean, /Browser workbench/);
  assert.match(enWebEmptyClean, /Create or select local workspace/);
});
