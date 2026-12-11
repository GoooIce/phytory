import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface SettingsPacksHarness {
  renderSettingsDesktopCard: () => string;
  renderDesktopPacksWithMcp: () => string;
  renderPackWarnings: () => string;
  renderEmptyPackWarnings: () => string;
  exercisePackWarningsController: () => Promise<{
    sameSnapshotRef: boolean;
    packWarnings: ReadonlyArray<{ code: string; message: string }>;
    importWarnings: ReadonlyArray<{ code: string; message: string }>;
    packMessage: string | null;
  }>;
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
      import { DesktopPackWarningsList } from '../evidence/settings/DesktopPacksSection.tsx';
      import { createDesktopPacksController } from './settings-slices/desktop-packs-slice.ts';
      import { resetWorkbenchStore } from '../store.ts';
      import { emptyHistory } from './history.ts';
      import { createInMemoryHostEnvironmentPort } from './host-environment-port.ts';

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

      export function renderPackWarnings() {
        return renderToStaticMarkup(
          React.createElement(DesktopPackWarningsList, {
            packId: 'over-budget-pack',
            warnings: [
              {
                code: 'mcp_tool_budget_exceeded',
                totalDeclaredTools: 18,
                budget: 15,
                message: 'Domain pack declares 18 MCP tools across mcpServers (recommended budget <= 15)',
              },
            ],
          }),
        );
      }

      export function renderEmptyPackWarnings() {
        return renderToStaticMarkup(
          React.createElement(DesktopPackWarningsList, {
            packId: 'clean-pack',
            warnings: [],
          }),
        );
      }

      export async function exercisePackWarningsController() {
        const budgetWarning = {
          code: 'mcp_tool_budget_exceeded',
          totalDeclaredTools: 18,
          budget: 15,
          message: 'Domain pack declares 18 MCP tools across mcpServers (recommended budget <= 15)',
        };
        const env = createInMemoryHostEnvironmentPort({
          desktop: {
            domainPacks: {
              list: async () => ({
                ok: true,
                packs: [
                  {
                    packId: 'over-budget-pack',
                    name: 'Over Budget Pack',
                    activeVersion: '1.0.0',
                    enabled: true,
                    status: 'ready',
                    warnings: [budgetWarning],
                  } as Record<string, unknown>,
                ],
                banners: [
                  {
                    packId: 'over-budget-pack',
                    level: 'warning',
                    code: 'mcp_tool_budget_exceeded',
                    message: budgetWarning.message,
                  },
                ],
              }),
              importArchive: async (_archivePath, confirmed) => (
                confirmed
                  ? { ok: true, confirmed: true, packId: 'over-budget-pack', warnings: [budgetWarning] }
                  : {
                      ok: true,
                      confirmed: false,
                      packId: 'over-budget-pack',
                      archivePath: '/tmp/over-budget-pack.phytorypack',
                      compatibility: { compatible: true, reasons: [], warnings: [] },
                      warnings: [budgetWarning],
                    }
              ),
              setEnabled: async () => ({ ok: true }),
              bindDataset: async () => ({ ok: true }),
              restartEngine: async () => ({ ok: true }),
              onStatusChanged: () => () => {},
            },
          },
        });
        const controller = createDesktopPacksController(env, { loadRelease: false });
        const snapA = controller.getSnapshot();
        const snapB = controller.getSnapshot();
        await controller.importPack();
        const after = controller.getSnapshot();
        return {
          sameSnapshotRef: snapA === snapB,
          packWarnings: after.packs[0]?.warnings ?? [],
          importWarnings: after.lastImportWarnings,
          packMessage: after.packMessage,
        };
      }

      export function renderSettingsDesktopCard() {
        const env = createInMemoryHostEnvironmentPort({
          desktop: {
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
          return renderToStaticMarkup(React.createElement(SettingsRoute, { env }));
        } finally {
          resetWorkbenchStore();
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

test('DesktopPackWarningsList and DesktopPacksController surface mcp_tool_budget_exceeded warnings from list() and importArchive()', async () => {
  const harness = await harnessPromise;
  const html = harness.renderPackWarnings();
  assert.match(html, /data-desktop-pack-warnings="over-budget-pack"/);
  assert.match(html, /data-desktop-pack-warning="over-budget-pack:mcp_tool_budget_exceeded"/);
  assert.match(html, /MCP 工具预算告警/);
  assert.match(html, /18 MCP tools/);

  assert.equal(harness.renderEmptyPackWarnings(), '');

  const result = await harness.exercisePackWarningsController();
  assert.equal(result.sameSnapshotRef, true, 'useSyncExternalStore getSnapshot must remain referentially stable');
  assert.equal(result.packWarnings.length, 1);
  assert.equal(result.packWarnings[0]?.code, 'mcp_tool_budget_exceeded');
  assert.equal(result.importWarnings.length, 1);
  assert.equal(result.importWarnings[0]?.code, 'mcp_tool_budget_exceeded');
  assert.match(String(result.packMessage), /18 MCP tools/);
});
