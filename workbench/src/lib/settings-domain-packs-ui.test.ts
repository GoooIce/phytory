import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface SettingsPacksHarness {
  renderSettingsDesktopCard: () => string;
  renderDesktopPacksWithMcp: () => string;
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
      import { DesktopPackMcpAndCredentialsPanel, SettingsRoute } from '../evidence/SettingsRoute.tsx';
      import { resetWorkbenchStore } from '../store.ts';
      import { emptyHistory } from './history.ts';

      export function renderDesktopPacksWithMcp() {
        return renderToStaticMarkup(
          React.createElement(DesktopPackMcpAndCredentialsPanel, {
            pack: {
              packId: 'smoke-fixture-pack',
              name: 'Smoke Fixture Pack',
              mcpServers: [
                {
                  serverName: 'smoke_stub',
                  transport: 'stdio',
                  endpointScope: 'local_stdio',
                  runtime: 'node',
                  readOnly: true,
                  declaredToolCount: 1,
                  readOnlyToolCount: 1,
                  enabled: true,
                  remoteAuthorized: false,
                  requiresRemoteAuthorization: false,
                },
                {
                  serverName: 'remote_api',
                  transport: 'streamable-http',
                  endpointScope: 'remote_https',
                  url: 'https://mcp.example.org/v1',
                  readOnly: true,
                  declaredToolCount: 2,
                  readOnlyToolCount: 2,
                  enabled: false,
                  remoteAuthorized: false,
                  requiresRemoteAuthorization: true,
                },
              ],
              optionalCredentials: [
                {
                  envVar: 'SMOKE_OPTIONAL_API_KEY',
                  label: 'Smoke Optional API Key',
                  description: 'Write-only optional API key',
                  credentialRef: 'DOMAIN_PACK_SMOKE_FIXTURE_PACK__SMOKE_OPTIONAL_API_KEY',
                },
              ],
            },
            credentialStatuses: {
              DOMAIN_PACK_SMOKE_FIXTURE_PACK__SMOKE_OPTIONAL_API_KEY: { configured: true, source: 'vault', writable: true },
            },
            credentialDrafts: {},
            onDraftChange: () => {},
            onToggleMcpEnabled: () => {},
            onToggleRemoteAuth: () => {},
            onSaveCredential: () => {},
            onClearCredential: () => {},
          }),
        );
      }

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

test('DesktopPackMcpAndCredentialsPanel renders per-server toggles, remote HTTPS secondary authorization, and write-only optionalCredentials without plaintext', async () => {
  const harness = await harnessPromise;
  const html = harness.renderDesktopPacksWithMcp();
  assert.match(html, /data-desktop-pack-mcp-servers="smoke-fixture-pack"/);
  assert.match(html, /data-desktop-pack-mcp-toggle="smoke-fixture-pack:smoke_stub"/);
  assert.match(html, /data-desktop-pack-mcp-remote-auth="smoke-fixture-pack:remote_api"/);
  assert.match(html, /https:\/\/mcp\.example\.org\/v1/);
  assert.match(html, /data-desktop-pack-credentials="smoke-fixture-pack"/);
  assert.match(html, /data-desktop-pack-credential="smoke-fixture-pack:SMOKE_OPTIONAL_API_KEY"/);
  assert.match(html, /type="password"/);
  assert.match(html, /data-desktop-pack-cred-save="smoke-fixture-pack:SMOKE_OPTIONAL_API_KEY"/);
  assert.match(html, /data-desktop-pack-cred-clear="smoke-fixture-pack:SMOKE_OPTIONAL_API_KEY"/);
});
