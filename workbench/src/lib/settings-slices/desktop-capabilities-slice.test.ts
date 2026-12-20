import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from '../host-environment-port.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { resolveSettingsSectionCategory } from '../ui-slice.ts';
import {
  createDesktopCapabilitiesController,
  openDesktopPermissionSettings,
} from './desktop-capabilities-slice.ts';

const SLICES_DIR = dirname(fileURLToPath(import.meta.url));

interface CapabilitiesUiHarness {
  renderSection: (opts: {
    locale: 'zh' | 'en';
    withBridge?: boolean;
    initialPrefs?: Record<string, unknown>;
    cuaSeed?: {
      available?: boolean;
      allowedApps?: Array<{ id: string; name: string; executablePath?: string }>;
      activeApps?: Array<{ sessionId: string; appId: string; appName: string; status: 'running' | 'done' | 'inactive'; lastUsedAt: number }>;
      systemStatus?:
        | { platform: 'darwin'; accessibility: boolean; screenRecording: boolean }
        | { platform: 'windows'; sessionLocked: boolean | null; captureAvailable: boolean; elevated: boolean }
        | null;
    };
  }) => string;
  renderSettingsAdvanced: () => string;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const uiHarnessPromise = (async () => {
  const harness = await loadTsxHarness<CapabilitiesUiHarness>({
    resolveDir: SLICES_DIR,
    sourcefile: 'desktop-capabilities-section-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { SettingsRoute } from '../../evidence/SettingsRoute.tsx';
      import { DesktopCapabilitiesSection } from '../../evidence/settings/DesktopCapabilitiesSection.tsx';
      import { createCuaActivityStore } from '../cua-activity-slice.ts';
      import { emptyHistory } from '../history.ts';
      import {
        createInMemoryDesktopCapabilitiesBridge,
        createInMemoryHostEnvironmentPort,
        withHostEnvironmentPort,
      } from '../host-environment-port.ts';
      import { resetWorkbenchStore, useWorkbench } from '../../store.ts';

      export function renderSection(opts: {
        locale: 'zh' | 'en';
        withBridge?: boolean;
        initialPrefs?: Record<string, unknown>;
        cuaSeed?: {
          available?: boolean;
          allowedApps?: Array<{ id: string; name: string; executablePath?: string }>;
          activeApps?: Array<{ sessionId: string; appId: string; appName: string; status: 'running' | 'done' | 'inactive'; lastUsedAt: number }>;
          systemStatus?:
            | { platform: 'darwin'; accessibility: boolean; screenRecording: boolean }
            | { platform: 'windows'; sessionLocked: boolean | null; captureAvailable: boolean; elevated: boolean }
            | null;
        };
      }) {
        const capBridge = opts.withBridge !== false
          ? createInMemoryDesktopCapabilitiesBridge({
              initialPrefs: opts.initialPrefs,
            })
          : null;
        const cuaStore = createCuaActivityStore({ getHostCuaBridge: () => null, fetchImpl: null });
        if (opts.cuaSeed) {
          cuaStore.seedSnapshot(opts.cuaSeed);
        }
        const env = createInMemoryHostEnvironmentPort({
          ...(capBridge ? { desktop: { capabilities: capBridge.bridge } } : {}),
        });
        return withHostEnvironmentPort(env, () =>
          renderToStaticMarkup(
            React.createElement(DesktopCapabilitiesSection, {
              locale: opts.locale,
              env,
              cuaStore,
              initialSnapshot: capBridge ? capBridge.getSnapshotSync() : undefined,
            }),
          ),
        );
      }

      export function renderSettingsAdvanced() {
        const capBridge = createInMemoryDesktopCapabilitiesBridge();
        const env = createInMemoryHostEnvironmentPort({
          desktop: {
            capabilities: capBridge.bridge,
            releaseInfo: {
              get: async () => ({ currentVersion: '0.2.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
              openReleasesPage: async () => true,
            },
          },
        });
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'aux',
          locale: 'zh',
          projectId: 'proj-cap',
          projectName: 'Capabilities Settings Test',
          settingsCategory: 'advanced',
          settingsFocusSection: null,
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });
        try {
          return withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          );
        } finally {
          resetWorkbenchStore();
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('createDesktopCapabilitiesController defaults all switches off, blocks blockSystemInput unlock, omits restartRequired, and supports pauseAll', async () => {
  const capFake = createInMemoryDesktopCapabilitiesBridge();
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: capFake.bridge,
    },
  });

  const controller = createDesktopCapabilitiesController(env, { loadOnStart: false });
  const stop = controller.start();
  try {
    await controller.load();
    const initial = controller.getSnapshot();
    assert.equal(initial.hasCapabilitiesBridge, true);
    assert.equal('experimentalDesktopCapabilitiesEnabled' in initial.capabilities.prefs, false);
    assert.equal(initial.capabilities.prefs.voiceListeningEnabled, false);
    assert.equal(initial.capabilities.prefs.timelineMemoryEnabled, false);
    assert.equal(initial.capabilities.prefs.cuaEnabled, false);
    assert.equal(initial.capabilities.blockSystemInput, true);
    assert.equal(initial.capabilities.effective.blockSystemInput, true);

    // Enable CUA alone: hot-toggles live with no restartRequired gate and ignores adversarial blockSystemInput: false
    await controller.update({
      cuaEnabled: true,
      ...({ blockSystemInput: false } as Record<string, unknown>),
    });
    const cuaOnly = controller.getSnapshot();
    assert.equal(cuaOnly.capabilities.effective.cuaEnabled, true);
    assert.equal(cuaOnly.capabilities.effective.voiceListeningEnabled, false);
    assert.equal(cuaOnly.capabilities.effective.timelineMemoryEnabled, false);
    assert.equal(cuaOnly.capabilities.blockSystemInput, true);
    assert.equal('restartRequired' in cuaOnly.capabilities, false);
    assert.equal('blockSystemInput' in cuaOnly.capabilities.prefs, false);

    // Enable Voice: applies immediately with no restartRequired gate
    await controller.update({
      voiceListeningEnabled: true,
    });
    const enabled = controller.getSnapshot();
    assert.equal(enabled.capabilities.effective.cuaEnabled, true);
    assert.equal(enabled.capabilities.effective.voiceListeningEnabled, true);
    assert.equal(enabled.capabilities.effective.timelineMemoryEnabled, false);
    assert.equal(enabled.capabilities.blockSystemInput, true);
    assert.equal('restartRequired' in enabled.capabilities, false);

    // Emergency pauseAll turns off all three capabilities immediately
    await controller.pauseAll();
    const paused = controller.getSnapshot();
    assert.equal(paused.capabilities.effective.voiceListeningEnabled, false);
    assert.equal(paused.capabilities.effective.timelineMemoryEnabled, false);
    assert.equal(paused.capabilities.effective.cuaEnabled, false);
    assert.equal(paused.capabilities.blockSystemInput, true);
  } finally {
    stop();
  }
});

test('DesktopCapabilitiesSection renders 3 independent default-off switches, static blockSystemInput security disclosure (no fake switch), and ADR-0041 disclosure in zh and en', async () => {
  assert.equal(resolveSettingsSectionCategory('desktop-capabilities'), 'advanced');
  const harness = await uiHarnessPromise;

  const getInputTag = (html: string, attr: string): string => {
    const escaped = attr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = html.match(new RegExp(`<input\\b[^>]*${escaped}[^>]*>`, 'i'));
    assert.ok(match, `Expected <input> containing ${attr}`);
    return match[0];
  };

  const zhHtml = harness.renderSection({ locale: 'zh' });
  assert.match(zhHtml, /data-settings-section="desktop-capabilities"/);
  assert.doesNotMatch(zhHtml, /data-desktop-cap-master-toggle/);
  assert.doesNotMatch(zhHtml, /data-desktop-cap-block-system-input-toggle/);
  assert.doesNotMatch(zhHtml, /data-desktop-cap-restart-notice/);
  // Default-off: none of the three independent toggles are checked
  for (const attr of [
    'data-desktop-cap-voice-toggle=""',
    'data-desktop-cap-timeline-toggle=""',
    'data-desktop-cap-cua-toggle=""',
  ]) {
    const tag = getInputTag(zhHtml, attr);
    assert.doesNotMatch(tag, /\bchecked\b/i, `Expected ${attr} to be unchecked by default`);
  }
  // Static physical input security disclosure (no fake disabled switch, no raw blockSystemInput identifier)
  assert.match(zhHtml, /data-desktop-cap-block-system-input-locked="true"/);
  assert.match(zhHtml, /禁止接管物理鼠标和键盘/);
  assert.doesNotMatch(zhHtml, /blockSystemInput/);
  // ADR-0041 / ADR-0042 disclosure: plaintext private dir + execution channel context flow + isolated dsh-home 0o600 credentials file (no OS Keychain / DPAPI / safeStorage / CredentialVault)
  assert.match(zhHtml, /data-desktop-cap-adr0041-disclosure=""/);
  assert.match(zhHtml, /明文/);
  assert.match(zhHtml, /执行通道/);
  assert.match(zhHtml, /实读回执/);
  assert.match(zhHtml, /\.phytory\//);
  assert.match(zhHtml, /dsh-home/);
  assert.match(zhHtml, /0o600/);
  assert.match(zhHtml, /私有凭据文件/);
  assert.doesNotMatch(zhHtml, /CredentialVault|safeStorage|OS Keychain|DPAPI|OS 加密/);

  const enHtml = harness.renderSection({ locale: 'en' });
  assert.match(enHtml, /Desktop Perception &amp; Controlled CUA/);
  assert.match(enHtml, /data-desktop-cap-block-system-input-locked="true"/);
  assert.match(enHtml, /Block physical mouse &amp; keyboard takeover/);
  assert.doesNotMatch(enHtml, /blockSystemInput/);
  assert.match(enHtml, /plaintext/i);
  assert.match(enHtml, /dsh-home/);
  assert.match(enHtml, /0o600/);
  assert.doesNotMatch(enHtml, /CredentialVault|safeStorage|OS Keychain|DPAPI|OS-encrypted/i);
  assert.match(enHtml, /Tool-Read Receipt/i);

  // Appears inside SettingsRoute under the Advanced tab
  const advancedSettingsHtml = harness.renderSettingsAdvanced();
  assert.match(advancedSettingsHtml, /data-settings-section="desktop-capabilities"/);
});

test('#311: DesktopCapabilitiesSection renders Controlled CUA authorized app list, per-app & revoke-all controls, OS permission status + system settings links, and keeps blockSystemInput read-only locked', async () => {
  const harness = await uiHarnessPromise;

  const htmlZh = harness.renderSection({
    locale: 'zh',
    initialPrefs: {
      cuaEnabled: true,
    },
    cuaSeed: {
      available: true,
      allowedApps: [
        { id: 'app-zotero', name: 'Zotero', executablePath: '/Applications/Zotero.app' },
        { id: 'app-excel', name: 'Microsoft Excel', executablePath: '/Applications/Microsoft Excel.app' },
      ],
      activeApps: [
        {
          sessionId: 'sess-1',
          appId: 'app-zotero',
          appName: 'Zotero',
          status: 'running',
          lastUsedAt: 1_700_000_000_000,
        },
      ],
      systemStatus: {
        platform: 'darwin',
        accessibility: true,
        screenRecording: false,
      },
    },
  });

  assert.match(htmlZh, /data-desktop-cap-cua-panel=""/);
  assert.match(htmlZh, /data-desktop-cap-cua-permissions=""/);
  assert.match(htmlZh, /辅助功能/);
  assert.match(htmlZh, /屏幕录制/);
  assert.match(htmlZh, /已授权/);
  assert.match(htmlZh, /未授权/);
  assert.match(htmlZh, /data-cua-refresh-status=""/);
  assert.match(htmlZh, /data-cua-open-settings="accessibility"/);
  assert.match(htmlZh, /data-cua-open-settings="screen"/);
  assert.match(htmlZh, /data-cua-drag-guide-hint=""/);
  assert.match(htmlZh, /Phytory Computer Use\.app/);
  assert.match(htmlZh, /data-desktop-cap-cua-apps=""/);
  assert.match(htmlZh, /Zotero/);
  assert.match(htmlZh, /Microsoft Excel/);
  assert.match(htmlZh, /data-cua-revoke-app="app-zotero"/);
  assert.match(htmlZh, /data-cua-revoke-app="app-excel"/);
  assert.match(htmlZh, /data-cua-revoke-all=""/);
  assert.match(htmlZh, /一键撤销全部应用授权/);
  assert.match(htmlZh, /data-desktop-cap-block-system-input-locked="true"/);

  const htmlEn = harness.renderSection({
    locale: 'en',
    initialPrefs: {
      cuaEnabled: true,
    },
    cuaSeed: {
      available: true,
      allowedApps: [],
      activeApps: [],
      systemStatus: {
        platform: 'windows',
        sessionLocked: false,
        captureAvailable: true,
        elevated: false,
      },
    },
  });
  assert.match(htmlEn, /data-desktop-cap-cua-panel=""/);
  assert.match(htmlEn, /Window capture/i);
  assert.match(htmlEn, /No authorized external applications/i);
  assert.doesNotMatch(htmlEn, /data-cua-revoke-all=""/);
  assert.doesNotMatch(htmlEn, /data-cua-drag-guide-hint=""/);
});

test('openDesktopPermissionSettings triggers CUA native drag guide when unauthorized, avoids guide when granted, and falls back to Electron drag guide with locale/theme', async () => {
  const cuaRequests: Array<[string, string]> = [];
  const cuaSettingsOpens: Array<[string, string]> = [];
  const bridgeOpens: Array<{ target: string; options?: unknown }> = [];

  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      permissions: {
        getMediaStatus: async () => ({ microphone: 'not-determined', screen: 'denied', accessibility: 'denied' }),
        openSystemSettings: async (target, options) => {
          bridgeOpens.push({ target, options });
          return true;
        },
      },
    },
  });

  const cuaStoreOk = {
    requestSystemPermission: async (perm: 'accessibility' | 'screenRecording', locale = 'zh') => {
      cuaRequests.push([perm, locale]);
      return { platform: 'darwin' as const, accessibility: false, screenRecording: false };
    },
    openSystemPermissionSettings: async (perm: 'accessibility' | 'screenRecording', locale = 'zh') => {
      cuaSettingsOpens.push([perm, locale]);
      return true;
    },
  };

  // 1. CUA available + unauthorized -> calls requestSystemPermission (shows native drag guide)
  assert.equal(
    await openDesktopPermissionSettings({
      target: 'accessibility',
      alreadyGranted: false,
      cuaAvailable: true,
      locale: 'zh',
      theme: 'precision-dark',
      env,
      cuaStore: cuaStoreOk,
    }),
    'cua-request-guide',
  );
  assert.deepEqual(cuaRequests, [['accessibility', 'zh']]);
  assert.equal(bridgeOpens.length, 0);

  // 2. CUA available + already granted -> opens settings cleanly without drag guide
  assert.equal(
    await openDesktopPermissionSettings({
      target: 'screen',
      alreadyGranted: true,
      cuaAvailable: true,
      locale: 'en',
      theme: 'archival-light',
      env,
      cuaStore: cuaStoreOk,
    }),
    'cua-open-settings',
  );
  assert.deepEqual(cuaSettingsOpens, [['screenRecording', 'en']]);
  assert.equal(bridgeOpens.length, 0);

  // 3. CUA unavailable -> routes to Electron permissions bridge with locale & theme
  assert.equal(
    await openDesktopPermissionSettings({
      target: 'accessibility',
      alreadyGranted: false,
      cuaAvailable: false,
      locale: 'zh',
      theme: 'command-dark',
      env,
      cuaStore: cuaStoreOk,
    }),
    'desktop-bridge',
  );
  assert.deepEqual(bridgeOpens, [
    { target: 'accessibility', options: { locale: 'zh', theme: 'command-dark' } },
  ]);

  // 4. CUA available but requestSystemPermission returns null -> falls back to Electron bridge
  const cuaStoreNull = {
    requestSystemPermission: async () => null,
    openSystemPermissionSettings: async () => false,
  };
  assert.equal(
    await openDesktopPermissionSettings({
      target: 'screen',
      alreadyGranted: false,
      cuaAvailable: true,
      locale: 'en',
      theme: 'precision-dark',
      env,
      cuaStore: cuaStoreNull,
    }),
    'desktop-bridge',
  );
  assert.deepEqual(bridgeOpens[1], {
    target: 'screen',
    options: { locale: 'en', theme: 'precision-dark' },
  });
});
