import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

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
      settingsHtml: string;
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
            recordPresentation: false,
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
            recordPresentation: false,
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
          const settingsHtml = withWorkbenchSsrState(
            { ...baseState, route: 'aux', theme: 'precision-dark' },
            () => renderToStaticMarkup(React.createElement(SettingsRoute)),
          );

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
              settingsHtml,
            },
          };
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('Phytory-wide 3-theme persistence, sidebarBridge sync, isolated panel theme broadcast, and header/settings controls', async () => {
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

  assert.match(result.ssr.lightHtml, /data-theme="archival-light"/);
  assert.match(result.ssr.lightHtml, /data-workbench-theme-switcher=""/);
  assert.match(result.ssr.lightHtml, /data-workbench-theme-option="archival-light"[^>]*aria-pressed="true"/);
  assert.match(result.ssr.precisionHtml, /data-theme="precision-dark"/);
  assert.match(result.ssr.precisionHtml, /data-workbench-theme-option="precision-dark"[^>]*aria-pressed="true"/);
  assert.match(result.ssr.commandHtml, /data-theme="command-dark"/);
  assert.match(result.ssr.commandHtml, /data-workbench-theme-option="command-dark"[^>]*aria-pressed="true"/);

  assert.match(result.ssr.settingsHtml, /data-theme-select=""/);
  assert.match(result.ssr.settingsHtml, /data-settings-theme-option="precision-dark"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(result.ssr.settingsHtml, /浅色主题固定|dark mode 不在本 goal 范围/);
});
