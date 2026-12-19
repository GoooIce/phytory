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
import { createDesktopCapabilitiesController } from './desktop-capabilities-slice.ts';

const SLICES_DIR = dirname(fileURLToPath(import.meta.url));

interface CapabilitiesUiHarness {
  renderSection: (opts: {
    locale: 'zh' | 'en';
    withBridge?: boolean;
    safeMode?: boolean;
    initialPrefs?: Record<string, unknown>;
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
        safeMode?: boolean;
        initialPrefs?: Record<string, unknown>;
      }) {
        const capBridge = opts.withBridge !== false
          ? createInMemoryDesktopCapabilitiesBridge({
              safeMode: opts.safeMode === true,
              initialPrefs: opts.initialPrefs,
            })
          : null;
        const env = createInMemoryHostEnvironmentPort({
          ...(capBridge ? { desktop: { capabilities: capBridge.bridge } } : {}),
        });
        return withHostEnvironmentPort(env, () =>
          renderToStaticMarkup(
            React.createElement(DesktopCapabilitiesSection, {
              locale: opts.locale,
              env,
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

test('createDesktopCapabilitiesController defaults all switches off, blocks blockSystemInput unlock, tracks restartRequired, and supports pauseAll', async () => {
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
    assert.equal(initial.capabilities.prefs.experimentalDesktopCapabilitiesEnabled, false);
    assert.equal(initial.capabilities.prefs.voiceListeningEnabled, false);
    assert.equal(initial.capabilities.prefs.timelineMemoryEnabled, false);
    assert.equal(initial.capabilities.prefs.cuaEnabled, false);
    assert.equal(initial.capabilities.blockSystemInput, true);
    assert.equal(initial.capabilities.effective.blockSystemInput, true);

    // Enable experimental master switch + CUA + Voice while attempting adversarial blockSystemInput: false
    await controller.update({
      experimentalDesktopCapabilitiesEnabled: true,
      cuaEnabled: true,
      voiceListeningEnabled: true,
      ...({ blockSystemInput: false } as Record<string, unknown>),
    });
    const enabled = controller.getSnapshot();
    assert.equal(enabled.capabilities.effective.experimentalDesktopCapabilitiesEnabled, true);
    assert.equal(enabled.capabilities.effective.cuaEnabled, true);
    assert.equal(enabled.capabilities.effective.voiceListeningEnabled, true);
    assert.equal(enabled.capabilities.effective.timelineMemoryEnabled, false);
    assert.equal(enabled.capabilities.blockSystemInput, true);
    assert.equal(enabled.capabilities.restartRequired, true);
    assert.equal('blockSystemInput' in enabled.capabilities.prefs, false);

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

test('DesktopCapabilitiesSection renders default-off experimental master switch, 3 independent switches, ADR-0041 disclosure, and permanent read-only blockSystemInput lock in zh and en', async () => {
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
  // Default-off: none of the four writable toggles are checked
  for (const attr of [
    'data-desktop-cap-master-toggle=""',
    'data-desktop-cap-voice-toggle=""',
    'data-desktop-cap-timeline-toggle=""',
    'data-desktop-cap-cua-toggle=""',
  ]) {
    const tag = getInputTag(zhHtml, attr);
    assert.doesNotMatch(tag, /\bchecked\b/i, `Expected ${attr} to be unchecked by default`);
  }
  // Permanent read-only blockSystemInput: true lock indicator
  assert.match(zhHtml, /data-desktop-cap-block-system-input-locked="true"/);
  assert.match(zhHtml, /blockSystemInput:\s*true/);
  const lockedInputTag = getInputTag(zhHtml, 'data-desktop-cap-block-system-input-toggle=""');
  assert.match(lockedInputTag, /\bdisabled\b/i);
  assert.match(lockedInputTag, /aria-disabled="true"/i);
  assert.match(lockedInputTag, /\bchecked\b/i);
  // ADR-0041 disclosure: plaintext private dir + execution channel context flow + CredentialVault preserved
  assert.match(zhHtml, /data-desktop-cap-adr0041-disclosure=""/);
  assert.match(zhHtml, /明文/);
  assert.match(zhHtml, /执行通道/);
  assert.match(zhHtml, /实读回执/);
  assert.match(zhHtml, /\.phytory\//);
  assert.match(zhHtml, /CredentialVault/);

  const enHtml = harness.renderSection({ locale: 'en' });
  assert.match(enHtml, /Desktop Perception &amp; Controlled CUA/);
  assert.match(enHtml, /data-desktop-cap-block-system-input-locked="true"/);
  assert.match(enHtml, /plaintext/i);
  assert.match(enHtml, /Tool-Read Receipt/i);

  const safeHtml = harness.renderSection({ locale: 'zh', safeMode: true });
  assert.match(safeHtml, /data-desktop-cap-safe-mode-notice=""/);

  // Appears inside SettingsRoute under the Advanced tab
  const advancedSettingsHtml = harness.renderSettingsAdvanced();
  assert.match(advancedSettingsHtml, /data-settings-section="desktop-capabilities"/);
});
