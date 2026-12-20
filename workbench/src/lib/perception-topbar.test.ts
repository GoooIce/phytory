import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_CSS_PATH = resolve(resolveDir, '../styles/workbench.css');

interface PerceptionTopBarHarness {
  renderScenarios: () => {
    headerAllActiveZh: string;
    headerAllActiveEn: string;
    headerPrecisionDark: string;
    headerCommandDark: string;
    popoverOpenAllActiveZh: string;
    popoverOpenTimelineOnlyZh: string;
    popoverOpenEn: string;
    popoverOpenSafeModeZh: string;
    headerCuaSingleApproval: string;
    headerCuaMenuOpen: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<PerceptionTopBarHarness>({
    resolveDir,
    sourcefile: 'perception-topbar-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { WorkbenchApp } from '../App.tsx';
      import { PerceptionControlPopover } from '../components/PerceptionControlPopover.tsx';
      import { cuaActivityStore } from './cua-activity-slice.ts';
      import { useCanvasExecutions } from './canvas-turn/index.ts';
      import { emptyHistory } from './history.ts';
      import {
        createInMemoryDesktopCapabilitiesBridge,
        createInMemoryHostEnvironmentPort,
        withHostEnvironmentPort,
      } from './host-environment-port.ts';
      import { sessionTurnRegistry } from './session-turn-registry.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { withSsrBrowserMock } from './test-tsx-ssr.ts';

      function renderWorkbenchWithState(patch: Record<string, unknown>, env: ReturnType<typeof createInMemoryHostEnvironmentPort>): string {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState() as Record<string, unknown>;
        const prev: Record<string, unknown> = {};
        for (const key of Object.keys(patch)) prev[key] = init[key];
        Object.assign(init, patch);
        try {
          return withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
        } finally {
          Object.assign(init, prev);
        }
      }

      export function renderScenarios() {
        return withSsrBrowserMock({ syncSetTimeout: true }, () => {
          try {
            sessionTurnRegistry.reset();
            useCanvasExecutions.setState({ views: {} });
            cuaActivityStore.reset();

            const capAllActive = createInMemoryDesktopCapabilitiesBridge({
              initialPrefs: {
                experimentalDesktopCapabilitiesEnabled: true,
                voiceListeningEnabled: true,
                timelineMemoryEnabled: true,
                cuaEnabled: true,
                voiceSubmitMode: 'auto-countdown',
              },
            });
            const envAllActive = createInMemoryHostEnvironmentPort({
              desktop: {
                capabilities: capAllActive.bridge,
                overlays: {
                  syncSubtitleBar: async () => true,
                  dispatchScreenInk: async () => true,
                },
              },
            });

            const baseState = {
              ready: true,
              error: null,
              projectRecovery: null,
              source: 'project',
              projectId: 'proj-311',
              projectName: '科研感知测试画布',
              readOnly: false,
              route: 'canvas',
              locale: 'zh',
              theme: 'archival-light',
              nodes: [],
              edges: [],
              history: emptyHistory(),
            };
            resetWorkbenchStore(baseState);

            const headerAllActiveZh = renderWorkbenchWithState(baseState, envAllActive);
            const headerAllActiveEn = renderWorkbenchWithState({ ...baseState, locale: 'en' }, envAllActive);
            const headerPrecisionDark = renderWorkbenchWithState({ ...baseState, theme: 'precision-dark' }, envAllActive);
            const headerCommandDark = renderWorkbenchWithState({ ...baseState, theme: 'command-dark' }, envAllActive);

            cuaActivityStore.seedSnapshot({
              available: true,
              allowedApps: [{ id: 'app-zotero', name: 'Zotero' }],
              activeApps: [
                {
                  sessionId: 'sess-cua-1',
                  appId: 'app-zotero',
                  appName: 'Zotero',
                  status: 'running',
                  lastUsedAt: 1_700_000_000_500,
                },
              ],
            });

            const popoverOpenAllActiveZh = withHostEnvironmentPort(envAllActive, () =>
              renderToStaticMarkup(
                React.createElement(PerceptionControlPopover, {
                  locale: 'zh',
                  route: 'canvas',
                  readOnly: false,
                  bindingTargetLabel: '当前画布 · 科研感知测试画布',
                  env: envAllActive,
                  initialCapabilitiesSnapshot: capAllActive.getSnapshotSync(),
                  initialOpen: true,
                }),
              ),
            );

            const capTimelineOnly = createInMemoryDesktopCapabilitiesBridge({
              initialPrefs: {
                experimentalDesktopCapabilitiesEnabled: true,
                voiceListeningEnabled: false,
                timelineMemoryEnabled: true,
                cuaEnabled: false,
              },
            });
            const envTimelineOnly = createInMemoryHostEnvironmentPort({
              desktop: { capabilities: capTimelineOnly.bridge },
            });
            const popoverOpenTimelineOnlyZh = withHostEnvironmentPort(envTimelineOnly, () =>
              renderToStaticMarkup(
                React.createElement(PerceptionControlPopover, {
                  locale: 'zh',
                  route: 'session',
                  readOnly: false,
                  bindingTargetLabel: '当前会话 · 文献分析',
                  env: envTimelineOnly,
                  initialCapabilitiesSnapshot: capTimelineOnly.getSnapshotSync(),
                  initialOpen: true,
                }),
              ),
            );

            const popoverOpenEn = withHostEnvironmentPort(envAllActive, () =>
              renderToStaticMarkup(
                React.createElement(PerceptionControlPopover, {
                  locale: 'en',
                  route: 'canvas',
                  readOnly: false,
                  bindingTargetLabel: 'Active canvas · Research',
                  env: envAllActive,
                  initialCapabilitiesSnapshot: capAllActive.getSnapshotSync(),
                  initialOpen: true,
                }),
              ),
            );

            const capSafe = createInMemoryDesktopCapabilitiesBridge({
              safeMode: true,
              initialPrefs: {
                experimentalDesktopCapabilitiesEnabled: true,
                voiceListeningEnabled: true,
                timelineMemoryEnabled: true,
                cuaEnabled: true,
              },
            });
            const envSafe = createInMemoryHostEnvironmentPort({
              desktop: { capabilities: capSafe.bridge },
            });
            const popoverOpenSafeModeZh = withHostEnvironmentPort(envSafe, () =>
              renderToStaticMarkup(
                React.createElement(PerceptionControlPopover, {
                  locale: 'zh',
                  route: 'canvas',
                  readOnly: false,
                  bindingTargetLabel: '当前画布',
                  env: envSafe,
                  initialCapabilitiesSnapshot: capSafe.getSnapshotSync(),
                  initialOpen: true,
                }),
              ),
            );

            // CUA single pending approval (cua-app-access) + running app in WorkbenchApp activity pill
            cuaActivityStore.seedSnapshot({
              available: true,
              allowedApps: [{ id: 'app-zotero', name: 'Zotero' }],
              activeApps: [],
              pendingApprovals: [
                {
                  key: 'question:sess-cua-1:call-1',
                  kind: 'question',
                  approvalType: 'cua-app-access',
                  sessionId: 'sess-cua-1',
                  appName: 'Zotero',
                  toolName: 'cua-app-access',
                  callId: 'call-1',
                  reason: 'Allow computer use to control Zotero?',
                  createdAt: 1_700_000_000_100,
                },
              ],
            });
            const headerCuaSingleApproval = renderWorkbenchWithState(baseState, envAllActive);

            // Render activity dropdown directly via WorkbenchApp with initialActivityMenuOpen? No, test with CUA activity menu markup
            cuaActivityStore.seedSnapshot({
              available: true,
              allowedApps: [{ id: 'app-zotero', name: 'Zotero' }],
              activeApps: [
                {
                  sessionId: 'sess-cua-2',
                  appId: 'app-excel',
                  appName: 'Excel',
                  status: 'running',
                  lastUsedAt: 1_700_000_000_200,
                },
              ],
              pendingApprovals: [
                {
                  key: 'question:sess-cua-1:call-1',
                  kind: 'question',
                  approvalType: 'cua-app-access',
                  sessionId: 'sess-cua-1',
                  appName: 'Zotero',
                  toolName: 'cua-app-access',
                  callId: 'call-1',
                  reason: 'Allow computer use to control Zotero?',
                  createdAt: 1_700_000_000_100,
                },
              ],
            });
            const headerCuaMenuOpen = withHostEnvironmentPort(envAllActive, () =>
              renderToStaticMarkup(React.createElement(WorkbenchApp, { initialActivityMenuOpen: true })),
            );

            return {
              headerAllActiveZh,
              headerAllActiveEn,
              headerPrecisionDark,
              headerCommandDark,
              popoverOpenAllActiveZh,
              popoverOpenTimelineOnlyZh,
              popoverOpenEn,
              popoverOpenSafeModeZh,
              headerCuaSingleApproval,
              headerCuaMenuOpen,
            };
          } finally {
            cuaActivityStore.reset();
            sessionTurnRegistry.reset();
            useCanvasExecutions.setState({ views: {} });
            resetWorkbenchStore();
          }
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('ADR-0029 #311: top bar keeps 3-column anchors, 52px height, single compact perception trigger (zero multi-pill stacking) across all 3 themes & zh/en', async () => {
  const harness = await harnessPromise;
  const out = harness.renderScenarios();

  for (const [label, html] of [
    ['zh-light', out.headerAllActiveZh],
    ['en-light', out.headerAllActiveEn],
    ['zh-precision-dark', out.headerPrecisionDark],
    ['zh-command-dark', out.headerCommandDark],
  ] as const) {
    const leftIdx = html.indexOf('data-workbench-header-left=""');
    const tabsIdx = html.indexOf('class="wb-tabs"');
    const rightIdx = html.indexOf('data-workbench-header-right=""');
    assert.ok(leftIdx >= 0 && tabsIdx > leftIdx && rightIdx > tabsIdx, `${label}: expected left < tabs < right`);

    // Strictly ONE compact perception trigger in header right (no stacked separate Voice/Memory/CUA pills)
    const triggerMatches = html.match(/data-perception-hub-trigger=""/g) ?? [];
    assert.equal(triggerMatches.length, 1, `${label}: expected strictly one compact perception trigger`);
    assert.match(html, /data-workbench-theme-trigger=""/, `${label}: theme trigger preserved`);
    assert.doesNotMatch(html, /data-perception-voice-pill|data-perception-timeline-pill|data-perception-cua-pill/);
  }

  // Popover renders emergency stop, 3 independent switches, voice binding & submit mode, screen ink, settings, and natural-language physical input lock (no raw blockSystemInput identifier)
  assert.match(out.popoverOpenAllActiveZh, /role="dialog"/);
  assert.doesNotMatch(out.popoverOpenAllActiveZh, /role="menu"/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-emergency-stop=""/);
  assert.match(out.popoverOpenAllActiveZh, /一键暂停全部感知与操控/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-toggle-voice=""/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-toggle-timeline=""/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-toggle-cua=""/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-voice-submit-mode=""/);
  assert.match(out.popoverOpenAllActiveZh, /科研感知测试画布/);
  assert.match(out.popoverOpenAllActiveZh, /物理鼠键已锁定禁止/);
  assert.doesNotMatch(out.popoverOpenAllActiveZh, /blockSystemInput/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-revoke-cua-apps=""/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-start-ink=""/);
  assert.match(out.popoverOpenAllActiveZh, /data-perception-open-settings=""/);

  // Timeline-only notice explicitly communicates menu bar/tray only with zero floating window
  assert.match(out.popoverOpenTimelineOnlyZh, /菜单栏\/托盘/);
  assert.match(out.popoverOpenTimelineOnlyZh, /悬浮窗/);

  // English localization
  assert.match(out.popoverOpenEn, /Pause All Perception &amp; CUA/);
  assert.match(out.popoverOpenEn, /Live Voice Listening/);
  assert.match(out.popoverOpenEn, /Desktop Timeline Memory/);
  assert.match(out.popoverOpenEn, /Controlled Desktop CUA/);
  assert.match(out.popoverOpenEn, /Physical input locked/);
  assert.doesNotMatch(out.popoverOpenEn, /blockSystemInput/);

  // Safe mode locks switches and shows safe-mode notice
  assert.match(out.popoverOpenSafeModeZh, /data-perception-safe-mode-notice=""/);

  // CUA pending approval appears in unified activity pill with attention priority and opens dropdown with revoke-all action
  assert.match(out.headerCuaSingleApproval, /data-agent-activity-pill=""/);
  assert.match(out.headerCuaSingleApproval, /wb-agent-activity-pill is-attention/);
  assert.match(out.headerCuaSingleApproval, /data-agent-activity-target-kind="cua"/);
  assert.match(out.headerCuaSingleApproval, /data-agent-activity-menu-toggle=""/);

  assert.match(out.headerCuaMenuOpen, /data-agent-activity-menu=""/);
  assert.match(out.headerCuaMenuOpen, /data-agent-activity-kind="cua"/);
  assert.match(out.headerCuaMenuOpen, /Zotero/);
  assert.match(out.headerCuaMenuOpen, /Excel/);
  assert.match(out.headerCuaMenuOpen, /data-agent-activity-revoke-all-cua=""/);
  assert.match(out.headerCuaMenuOpen, /一键撤销全部应用授权/);
});

test('ADR-0029 #311: workbench.css preserves 52px header, narrow-screen slot budget, compact perception trigger, and prefers-reduced-motion coverage', () => {
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');
  assert.match(css, /\.wb-header\s*\{[^}]*h-\[52px\]/);
  assert.match(css, /\.wb-perception-trigger\s*\{[^}]*h-7/);
  assert.match(css, /\.wb-perception-popover\s*\{/);
  assert.match(css, /\.wb-perception-dot\s*\{/);
  assert.match(css, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)[\s\S]*\.wb-perception-dot/);
  assert.doesNotMatch(css, /@media\s*\(\s*max-width:\s*1280px\s*\)/);
});
