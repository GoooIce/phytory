import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface SettingsPacksHarness {
  renderSettingsDesktopCard: () => string;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<SettingsPacksHarness>({
    resolveDir,
    sourcefile: 'settings-domain-packs-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
      import { resetWorkbenchStore } from '../store.ts';
      import { emptyHistory } from './history.ts';

      export function renderSettingsDesktopCard() {
        const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', { configurable: true, value: { title: '', body: {} } });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            location: { href: 'http://localhost:3080/', origin: 'http://localhost:3080', search: '' },
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => true,
            localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
            phytoryDesktop: {
              domainPacks: {
                list: async () => ({ ok: true, packs: [], banners: [] }),
                importArchive: async () => ({ ok: true }),
                setEnabled: async () => ({ ok: true }),
                bindDataset: async () => ({ ok: true }),
                restartEngine: async () => ({ ok: true }),
                onStatusChanged: () => () => {},
              },
              releaseInfo: {
                get: async () => ({ currentVersion: '0.2.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
                openReleasesPage: async () => true,
              },
            },
          },
        });
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'aux',
          locale: 'zh',
          projectId: 'proj-1',
          projectName: '测试画布',
          history: emptyHistory(),
        });
        try {
          return renderToStaticMarkup(React.createElement(SettingsRoute));
        } finally {
          resetWorkbenchStore();
          if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
          else Reflect.deleteProperty(globalThis, 'window');
          if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
          else Reflect.deleteProperty(globalThis, 'document');
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('SettingsRoute renders desktop domain-pack section with import and restart controls', async () => {
  const harness = await harnessPromise;
  const html = harness.renderSettingsDesktopCard();
  assert.match(html, /data-settings-section="desktop-domain-packs"/);
  assert.match(html, /data-desktop-pack-import=""/);
  assert.match(html, /data-desktop-restart-engine=""/);
});
