import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_CSS_PATH = resolve(resolveDir, '../styles/workbench.css');

interface ThemeHarness {
  runThemeScenario: () => {
    defaults: {
      normalizedInvalid: string;
      normalizedLight: string;
      normalizedPrecision: string;
      normalizedCommand: string;
      initialLoaded: string;
      persistedAfterSave: string | null;
    };
    bridge: {
      initialRead: string;
      afterPrecision: string;
      afterCommand: string;
      notifications: string[];
      themeMessage: {
        type: string;
        panelId: string;
        theme: string;
        readOnly: boolean;
      };
    };
    ssr: {
      lightHtml: string;
      precisionHtml: string;
      commandHtml: string;
      enLightHtml: string;
      openMenuZhHtml: string;
      openMenuEnHtml: string;
      settingsHtml: string;
    };
    popoverLogic: {
      rightEdgeClamp: { left: number; top: number; flippedUp: boolean };
      bottomFlip: { left: number; top: number; flippedUp: boolean };
      keyDownFromLast: number;
      keyUpFromFirst: number;
      keyHome: number;
      keyEnd: number;
      keyEscape: string;
      keyTab: string;
    };
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<ThemeHarness>({
    resolveDir,
    sourcefile: 'workbench-theme-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { WorkbenchApp } from '../App.tsx';
      import {
        ThemeSwitcherPopover,
        computeThemePopoverPosition,
        resolveThemeMenuKeyAction,
      } from '../components/ThemeSwitcherPopover.tsx';
      import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
      import { buildIsolatedPanelThemeMessage } from './isolated-panel-coordinator.ts';
      import {
        THEME_KEY,
        loadSettings,
        normalizeWorkbenchTheme,
        saveTheme,
      } from './settings.ts';
      import { sidebarBridge } from './sidebar-bridge.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';

      function withBrowserMock(fn) {
        const store = new Map();
        const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        const storage = {
          getItem: (k) => store.get(k) ?? null,
          setItem: (k, v) => { store.set(k, String(v)); },
          removeItem: (k) => { store.delete(k); },
          key: (i) => [...store.keys()][i] ?? null,
          get length() { return store.size; },
        };
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: {
            title: '',
            documentElement: { setAttribute() {} },
            body: { setAttribute() {} },
          },
        });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            localStorage: storage,
            location: { href: 'http://localhost:3080/', search: '' },
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => true,
            setTimeout: (cb) => { cb(); return 1; },
          },
        });
        try {
          return fn(storage);
        } finally {
          if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
          else Reflect.deleteProperty(globalThis, 'window');
          if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
          else Reflect.deleteProperty(globalThis, 'localStorage');
          if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
          else Reflect.deleteProperty(globalThis, 'document');
        }
      }

      function withWorkbenchSsrState(patch, fn) {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState();
        const prev = {};
        for (const key of Object.keys(patch)) prev[key] = init[key];
        Object.assign(init, patch);
        try {
          return fn();
        } finally {
          Object.assign(init, prev);
        }
      }

      export function runThemeScenario() {
        return withBrowserMock((storage) => {
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            projectId: 'proj-theme',
            projectName: '三主题验证画布',
            readOnly: false,
            presentation: false,
            tutorialActive: false,
            route: 'canvas',
            locale: 'zh',
            theme: 'archival-light',
            nodes: [],
            edges: [],
            history: emptyHistory(),
          });

          const initialLoaded = loadSettings().theme;
          saveTheme('command-dark');
          const persistedAfterSave = storage.getItem(THEME_KEY);

          const notifications = [];
          const off = sidebarBridge.subscribeTheme((next) => notifications.push(next));
          const initialRead = sidebarBridge.readTheme();
          useWorkbench.getState().setTheme('precision-dark');
          const afterPrecision = sidebarBridge.readTheme();
          sidebarBridge.setTheme('command-dark');
          const afterCommand = sidebarBridge.readTheme();
          off();

          const themeMessage = buildIsolatedPanelThemeMessage('demo-panel', 'command-dark');

          const baseState = {
            ready: true,
            error: null,
            projectRecovery: null,
            source: 'project',
            projectId: 'proj-theme',
            projectName: '三主题验证画布',
            readOnly: false,
            tutorialActive: false,
            presentation: false,
            locale: 'zh',
            route: 'canvas',
            nodes: [],
            edges: [],
            history: emptyHistory(),
          };
          const lightHtml = withWorkbenchSsrState(
            { ...baseState, theme: 'archival-light' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const precisionHtml = withWorkbenchSsrState(
            { ...baseState, theme: 'precision-dark' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const commandHtml = withWorkbenchSsrState(
            { ...baseState, theme: 'command-dark' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const enLightHtml = withWorkbenchSsrState(
            { ...baseState, locale: 'en', theme: 'archival-light' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const openMenuZhHtml = renderToStaticMarkup(
            React.createElement(ThemeSwitcherPopover, {
              theme: 'precision-dark',
              locale: 'zh',
              onSelectTheme: () => {},
              initialOpen: true,
            }),
          );
          const openMenuEnHtml = renderToStaticMarkup(
            React.createElement(ThemeSwitcherPopover, {
              theme: 'command-dark',
              locale: 'en',
              onSelectTheme: () => {},
              initialOpen: true,
            }),
          );
          const settingsHtml = withWorkbenchSsrState(
            { ...baseState, route: 'aux', theme: 'precision-dark' },
            () => renderToStaticMarkup(React.createElement(SettingsRoute)),
          );

          const rightEdgeClamp = computeThemePopoverPosition(
            { left: 1380, right: 1416, top: 12, bottom: 40 },
            { width: 1440, height: 900 },
            { width: 248, height: 184 },
          );
          const bottomFlip = computeThemePopoverPosition(
            { left: 500, right: 536, top: 760, bottom: 788 },
            { width: 1280, height: 800 },
            { width: 248, height: 184 },
          );
          const keyDownFromLast = resolveThemeMenuKeyAction('ArrowDown', 2, 3);
          const keyUpFromFirst = resolveThemeMenuKeyAction('ArrowUp', 0, 3);
          const keyHome = resolveThemeMenuKeyAction('Home', 2, 3);
          const keyEnd = resolveThemeMenuKeyAction('End', 0, 3);
          const keyEscape = resolveThemeMenuKeyAction('Escape', 1, 3);
          const keyTab = resolveThemeMenuKeyAction('Tab', 1, 3);

          resetWorkbenchStore();

          return {
            defaults: {
              normalizedInvalid: normalizeWorkbenchTheme('neon-purple'),
              normalizedLight: normalizeWorkbenchTheme('archival-light'),
              normalizedPrecision: normalizeWorkbenchTheme('precision-dark'),
              normalizedCommand: normalizeWorkbenchTheme('command-dark'),
              initialLoaded,
              persistedAfterSave,
            },
            bridge: {
              initialRead,
              afterPrecision,
              afterCommand,
              notifications,
              themeMessage,
            },
            ssr: {
              lightHtml,
              precisionHtml,
              commandHtml,
              enLightHtml,
              openMenuZhHtml,
              openMenuEnHtml,
              settingsHtml,
            },
            popoverLogic: {
              rightEdgeClamp,
              bottomFlip,
              keyDownFromLast: keyDownFromLast.type === 'focus' ? keyDownFromLast.index : -1,
              keyUpFromFirst: keyUpFromFirst.type === 'focus' ? keyUpFromFirst.index : -1,
              keyHome: keyHome.type === 'focus' ? keyHome.index : -1,
              keyEnd: keyEnd.type === 'focus' ? keyEnd.index : -1,
              keyEscape: keyEscape.type,
              keyTab: keyTab.type,
            },
          };
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('Phytory-wide 3-theme persistence, sidebarBridge sync, isolated panel theme broadcast, and single-button theme popover', async () => {
  const harness = await harnessPromise;
  const result = harness.runThemeScenario();

  assert.equal(result.defaults.normalizedInvalid, 'archival-light');
  assert.equal(result.defaults.normalizedLight, 'archival-light');
  assert.equal(result.defaults.normalizedPrecision, 'precision-dark');
  assert.equal(result.defaults.normalizedCommand, 'command-dark');
  assert.equal(result.defaults.initialLoaded, 'archival-light');
  assert.equal(result.defaults.persistedAfterSave, 'command-dark');

  assert.equal(result.bridge.initialRead, 'archival-light');
  assert.equal(result.bridge.afterPrecision, 'precision-dark');
  assert.equal(result.bridge.afterCommand, 'command-dark');
  assert.deepEqual(result.bridge.notifications, ['precision-dark', 'command-dark']);
  assert.deepEqual(result.bridge.themeMessage, {
    type: 'phytory:theme-changed',
    panelId: 'demo-panel',
    theme: 'command-dark',
    readOnly: true,
  });

  // Closed header renders a single compact theme trigger (no expanded 3-button strip or native title)
  for (const [themeId, html] of [
    ['archival-light', result.ssr.lightHtml],
    ['precision-dark', result.ssr.precisionHtml],
    ['command-dark', result.ssr.commandHtml],
  ] as const) {
    assert.match(html, new RegExp(`data-theme="${themeId}"`));
    const triggerMatch = html.match(/<button\b[^>]*data-workbench-theme-switcher=""[^>]*>/);
    assert.ok(triggerMatch, `${themeId}: expected single-button theme trigger`);
    const triggerTag = triggerMatch[0];
    assert.match(triggerTag, /data-workbench-theme-trigger=""/);
    assert.match(triggerTag, new RegExp(`data-workbench-active-theme="${themeId}"`));
    assert.match(triggerTag, /aria-haspopup="menu"/);
    assert.match(triggerTag, /aria-expanded="false"/);
    assert.match(triggerTag, /data-tooltip="[^"]+"/);
    assert.doesNotMatch(triggerTag, /\btitle=/, 'theme trigger must use data-tooltip instead of native title');
    assert.doesNotMatch(html, /class="wb-theme-label"/, 'expanded 3-button theme labels must be removed');
    assert.match(html, new RegExp(`wb-theme-swatch--${themeId}`));
  }
  assert.match(result.ssr.enLightHtml, /data-workbench-theme-trigger=""[^>]*aria-label="[^"]*Archival Light|aria-label="[^"]*Archival Light[^"]*"[^>]*data-workbench-theme-trigger=""/);

  // Open popover menu renders role="menu" + 3 role="menuitemradio" items with swatches, localized titles & descriptions
  assert.match(result.ssr.openMenuZhHtml, /role="menu"[^>]*data-workbench-theme-menu=""|data-workbench-theme-menu=""[^>]*role="menu"/);
  assert.match(result.ssr.openMenuZhHtml, /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-workbench-theme-option="archival-light"|data-workbench-theme-option="archival-light"[^>]*role="menuitemradio"[^>]*aria-checked="false"/);
  assert.match(result.ssr.openMenuZhHtml, /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-workbench-theme-option="precision-dark"|data-workbench-theme-option="precision-dark"[^>]*role="menuitemradio"[^>]*aria-checked="true"/);
  assert.match(result.ssr.openMenuZhHtml, /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-workbench-theme-option="command-dark"|data-workbench-theme-option="command-dark"[^>]*role="menuitemradio"[^>]*aria-checked="false"/);
  assert.match(result.ssr.openMenuZhHtml, /档案浅屏/);
  assert.match(result.ssr.openMenuZhHtml, /精密暗屏/);
  assert.match(result.ssr.openMenuZhHtml, /指挥暗屏/);
  assert.match(result.ssr.openMenuEnHtml, /data-workbench-theme-option="command-dark"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-workbench-theme-option="command-dark"/);
  assert.match(result.ssr.openMenuEnHtml, /Archival Light/);
  assert.match(result.ssr.openMenuEnHtml, /Precision Dark/);
  assert.match(result.ssr.openMenuEnHtml, /Command Dark/);

  // Popover viewport clamping & keyboard navigation contract
  assert.ok(result.popoverLogic.rightEdgeClamp.left <= 1440 - 248 - 12);
  assert.ok(result.popoverLogic.rightEdgeClamp.left >= 12);
  assert.equal(result.popoverLogic.rightEdgeClamp.flippedUp, false);
  assert.equal(result.popoverLogic.bottomFlip.flippedUp, true);
  assert.ok(result.popoverLogic.bottomFlip.top < 760);
  assert.equal(result.popoverLogic.keyDownFromLast, 0);
  assert.equal(result.popoverLogic.keyUpFromFirst, 2);
  assert.equal(result.popoverLogic.keyHome, 0);
  assert.equal(result.popoverLogic.keyEnd, 2);
  assert.equal(result.popoverLogic.keyEscape, 'close-focus-trigger');
  assert.equal(result.popoverLogic.keyTab, 'close-tab-out');

  // Settings 3-card picker stays intact
  assert.match(result.ssr.settingsHtml, /data-theme-select=""/);
  assert.match(result.ssr.settingsHtml, /data-settings-theme-option="precision-dark"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(result.ssr.settingsHtml, /浅色主题固定|dark mode 不在本 goal 范围/);

  // Obsolete <=1020px 3-dot collapse CSS rules must be removed
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');
  assert.doesNotMatch(css, /\.wb-theme-label\s*\{/, 'obsolete .wb-theme-label collapse CSS must be removed');
  assert.doesNotMatch(css, /\.wb-theme-btn\s*\{/, 'obsolete .wb-theme-btn strip CSS must be removed');
});
