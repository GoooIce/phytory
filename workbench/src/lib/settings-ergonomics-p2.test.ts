import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getCanvasCopy } from './canvas-i18n.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_SRC_DIR = resolve(LIB_DIR, '..');

interface P2Harness {
  runSettingsScenarios: () => {
    allHtml: string;
    modelsWorkspaceHtml: string;
    appearanceHtml: string;
    advancedHtml: string;
    deepLinkState: {
      route: string;
      settingsCategory: string;
      settingsFocusSection: string | null;
    };
    deepLinkHtml: string;
  };
  runHeaderScenarios: () => {
    canvasHeader: string;
    auxHeaderZh: string;
    auxHeaderEn: string;
  };
  runSessionChatScenarios: () => {
    hostTitleSyncedHtml: string;
    unsyncedLocalTitleHtml: string;
    streamingGuardHtml: string;
    composerStandardHtml: string;
  };
  runContextMenuAndDrawerScenarios: () => {
    clampedRightBottom: { left: number; top: number };
    clampedTallMenu: { left: number; top: number };
    clampedNegativeCoords: { left: number; top: number };
    thoughtMenuNoReplayHtml: string;
    thoughtMenuWithReplayHtml: string;
    drawerHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<P2Harness>({
    resolveDir: LIB_DIR,
    sourcefile: 'settings-ergonomics-p2-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { WorkbenchApp } from '../App.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { clampContextMenuPosition } from './context-menu-layout.ts';
      import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { clearDomainExtensions } from './domain-extensions.ts';
      import { emptyHistory } from './history.ts';
      import {
        createInMemoryHostEnvironmentPort,
        withHostEnvironmentPort,
      } from './host-environment-port.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { sessionTurnRegistry } from './session-turn-registry.ts';

      function withFakeHostEnv<T>(opts: { withDesktop?: boolean }, fn: (env: ReturnType<typeof createInMemoryHostEnvironmentPort>) => T): T {
        const env = createInMemoryHostEnvironmentPort({
          ...(opts.withDesktop ? {
            desktop: {
              releaseInfo: {
                get: async () => ({ currentVersion: '0.2.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
                openReleasesPage: async () => true,
              },
            },
          } : {}),
        });
        return withHostEnvironmentPort(env, () => fn(env));
      }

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
        }
      }

      function headerOf(html: string): string {
        return html.match(/<header class="wb-header">([\\s\\S]*?)<\\/header>/)?.[1] ?? '';
      }

      export function runSettingsScenarios() {
        const basePatch = {
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'aux',
          locale: 'zh',
          projectId: 'proj-p2',
          projectName: 'P2 测试画布',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        };

        const allHtml = withFakeHostEnv({ withDesktop: true }, (env) =>
          withWorkbenchPatch({ ...basePatch, settingsCategory: 'all', settingsFocusSection: null }, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          ),
        );
        const modelsWorkspaceHtml = withFakeHostEnv({ withDesktop: true }, (env) =>
          withWorkbenchPatch({ ...basePatch, settingsCategory: 'models-workspace', settingsFocusSection: null }, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          ),
        );
        const appearanceHtml = withFakeHostEnv({ withDesktop: true }, (env) =>
          withWorkbenchPatch({ ...basePatch, settingsCategory: 'appearance', settingsFocusSection: null }, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          ),
        );
        const advancedHtml = withFakeHostEnv({ withDesktop: true }, (env) =>
          withWorkbenchPatch({ ...basePatch, settingsCategory: 'advanced', settingsFocusSection: null }, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          ),
        );

        resetWorkbenchStore({
          ready: true,
          route: 'session',
          source: 'project',
          projectId: 'proj-p2',
          projectName: 'P2 测试画布',
          history: emptyHistory(),
        });
        useWorkbench.getState().openSettingsSection('desktop-release');
        const snap = useWorkbench.getState();
        const deepLinkState = {
          route: snap.route,
          settingsCategory: snap.settingsCategory,
          settingsFocusSection: snap.settingsFocusSection,
        };
        const deepLinkHtml = withFakeHostEnv({ withDesktop: true }, (env) =>
          withWorkbenchPatch({
            ...basePatch,
            route: snap.route,
            settingsCategory: snap.settingsCategory,
            settingsFocusSection: snap.settingsFocusSection,
          }, () => renderToStaticMarkup(React.createElement(SettingsRoute, { env }))),
        );
        resetWorkbenchStore();

        return {
          allHtml,
          modelsWorkspaceHtml,
          appearanceHtml,
          advancedHtml,
          deepLinkState,
          deepLinkHtml,
        };
      }

      export function runHeaderScenarios() {
        return withFakeHostEnv({ withDesktop: false }, () => {
          clearDomainExtensions();
          const base = {
            ready: true,
            source: 'project',
            projectId: 'proj-hdr',
            projectName: '不应该出现在设置顶栏的画布名',
            readOnly: false,
            nodes: [{ id: 'n1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Q', response: 'A' } }],
            edges: [],
            history: emptyHistory(),
          };

          const canvasHtml = withWorkbenchPatch({ ...base, route: 'canvas', locale: 'zh' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const auxZhHtml = withWorkbenchPatch({ ...base, route: 'aux', locale: 'zh' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const auxEnHtml = withWorkbenchPatch({ ...base, route: 'aux', locale: 'en' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          clearDomainExtensions();
          resetWorkbenchStore();
          return {
            canvasHeader: headerOf(canvasHtml),
            auxHeaderZh: headerOf(auxZhHtml),
            auxHeaderEn: headerOf(auxEnHtml),
          };
        });
      }

      export function runSessionChatScenarios() {
        return withFakeHostEnv({ withDesktop: false }, () => {
          clearDomainExtensions();
          const stageStore = useSessionStageStore;
          stageStore.getState().reset();
          sessionTurnRegistry.reset();

          let hostTitleSyncedHtml = '';
          let unsyncedLocalTitleHtml = '';
          let streamingGuardHtml = '';
          let composerStandardHtml = '';
          try {
            // Q10=A: Host metadata is the single source of truth for session titles (dead lock icon removed)
            sessionTurnRegistry.seedSessionSnapshot('sess-persist-1', {
              workspaceId: 'ws-1',
              hostSessionMeta: { id: 'sess-persist-1', title: '宿主真实标题' },
              titleSyncStatus: 'synced',
            });
            hostTitleSyncedHtml = withWorkbenchPatch({}, () =>
              renderToStaticMarkup(
                React.createElement(SessionChatPane, {
                  workspaceId: 'ws-1',
                  sessionId: 'sess-persist-1',
                  locale: 'zh',
                  onSelectSession: () => {},
                  onSendTurnToCanvas: () => {},
                }),
              ),
            );

            // Q10=A: Host rename failure / unsupported surfaces explicit local-only sync badge
            sessionTurnRegistry.seedSessionSnapshot('sess-unsynced-1', {
              workspaceId: 'ws-1',
              localFallbackTitle: '本地未同步标题',
              titleSyncStatus: 'local-only',
              titleSyncError: 'host rename unavailable',
            });
            unsyncedLocalTitleHtml = withWorkbenchPatch({}, () =>
              renderToStaticMarkup(
                React.createElement(SessionChatPane, {
                  workspaceId: 'ws-1',
                  sessionId: 'sess-unsynced-1',
                  locale: 'zh',
                  onSelectSession: () => {},
                  onSendTurnToCanvas: () => {},
                }),
              ),
            );

            // Q11=A: Seed streaming & confirm-new state via headless sessionTurnRegistry (no initial* props)
            sessionTurnRegistry.seedSessionSnapshot('sess-stream-1', {
              workspaceId: 'ws-1',
              sending: true,
              confirmNewWhileStreaming: true,
            });
            streamingGuardHtml = withWorkbenchPatch({}, () =>
              renderToStaticMarkup(
                React.createElement(SessionChatPane, {
                  workspaceId: 'ws-1',
                  sessionId: 'sess-stream-1',
                  locale: 'zh',
                  onSelectSession: () => {},
                  onSendTurnToCanvas: () => {},
                }),
              ),
            );

            composerStandardHtml = withWorkbenchPatch({}, () =>
              renderToStaticMarkup(
                React.createElement(SessionChatPane, {
                  workspaceId: 'ws-1',
                  sessionId: null,
                  locale: 'zh',
                  onSelectSession: () => {},
                  onSendTurnToCanvas: () => {},
                }),
              ),
            );
          } finally {
            sessionTurnRegistry.reset();
            stageStore.getState().reset();
            clearDomainExtensions();
            resetWorkbenchStore();
          }

          return {
            hostTitleSyncedHtml,
            unsyncedLocalTitleHtml,
            streamingGuardHtml,
            composerStandardHtml,
          };
        });
      }

      export function runContextMenuAndDrawerScenarios() {
        const clampedRightBottom = clampContextMenuPosition(1260, 790, 220, 340, 1280, 800);
        const clampedTallMenu = clampContextMenuPosition(500, 600, 220, 900, 1280, 720);
        const clampedNegativeCoords = clampContextMenuPosition(-40, -10, 220, 340, 1280, 800);

        const baseNodeData = {
          kind: 'thought' as const,
          question: '测试节点提问',
          response: '测试节点回答正文',
          summary: '',
          topic: '',
          branchContext: '',
          instruction: '',
          linkTitle: '',
          linkUrl: '',
          attachmentNames: [],
          tokenCount: 120,
          highlightCount: 0,
          isRoot: true,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          frameColor: 'neutral' as const,
          frameCarry: false,
          evidence: null,
          evidenceSummary: '',
          dshSessionId: 'sess-ctx-1',
          dshTurnState: 'completed' as const,
          createdAt: '2026-01-01T00:00:00Z',
          modifiedAt: '2026-01-01T00:00:00Z',
        };

        const nodeNoReplay = {
          id: 'node-no-replay',
          position: { x: 0, y: 0 },
          data: baseNodeData,
        };
        const nodeWithReplay = {
          id: 'node-with-replay',
          position: { x: 0, y: 0 },
          data: {
            ...baseNodeData,
            replayContext: {
              version: 1,
              workspaceId: 'ws-replay',
              capturedAt: '2026-01-01T00:00:00Z',
              stageViewId: 'overview',
              sharedFilters: {},
              excludeSemanticMissing: true,
            },
          },
        };

        const thoughtMenuNoReplayHtml = withWorkbenchPatch({
          readOnly: false,
          switchingProject: false,
          source: 'project',
          projectId: 'proj-ctx',
          phytoryWorkspaceId: 'ws-replay',
          locale: 'zh',
          nodes: [nodeNoReplay],
          menu: { kind: 'node', x: 200, y: 200, nodeId: nodeNoReplay.id },
        }, () => renderToStaticMarkup(React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })));

        const thoughtMenuWithReplayHtml = withWorkbenchPatch({
          readOnly: false,
          switchingProject: false,
          source: 'project',
          projectId: 'proj-ctx',
          phytoryWorkspaceId: 'ws-replay',
          locale: 'zh',
          nodes: [nodeWithReplay],
          menu: { kind: 'node', x: 200, y: 200, nodeId: nodeWithReplay.id },
        }, () => renderToStaticMarkup(React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })));

        const drawerHtml = withWorkbenchPatch({
          readOnly: false,
          switchingProject: false,
          source: 'project',
          projectId: 'proj-ctx',
          phytoryWorkspaceId: 'ws-replay',
          locale: 'zh',
          nodes: [nodeNoReplay],
        }, () => renderToStaticMarkup(
          React.createElement(CanvasRightDrawer, {
            node: nodeNoReplay,
            onClose: () => {},
          }),
        ));

        resetWorkbenchStore();
        return {
          clampedRightBottom,
          clampedTallMenu,
          clampedNegativeCoords,
          thoughtMenuNoReplayHtml,
          thoughtMenuWithReplayHtml,
          drawerHtml,
        };
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('#F10 SettingsRoute 4-tab category filtering, deep-link landing, retired domain-packs removal, and dead/stale/jargon cleanup', async () => {
  const harness = await harnessPromise;
  const out = harness.runSettingsScenarios();

  // 1. Default 'all' renders 4-tab nav (no 'packs' tab) and preserves remaining sections
  assert.match(out.allHtml, /data-settings-category-nav=""/);
  assert.match(out.allHtml, /role="tablist"/);
  for (const tabId of ['all', 'models-workspace', 'appearance', 'advanced']) {
    assert.match(out.allHtml, new RegExp(`data-settings-category-tab="${tabId}"`));
  }
  assert.doesNotMatch(out.allHtml, /data-settings-category-tab="packs"/);
  assert.match(out.allHtml, /data-settings-category-tab="all"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-settings-category-tab="all"/);
  for (const section of [
    'host-settings', 'auto-titling', 'fast-decision-engine', 'workspace-conventions',
    'notifications', 'appearance',
    'data', 'diagnostics', 'desktop-release', 'brand',
  ]) {
    assert.match(out.allHtml, new RegExp(`data-settings-section="${section}"`), `default all tab must retain ${section}`);
  }
  assert.doesNotMatch(out.allHtml, /data-settings-section="models"/);
  assert.doesNotMatch(out.allHtml, /data-settings-section="keys"/);
  assert.doesNotMatch(out.allHtml, /data-settings-refresh-models=""/);
  assert.doesNotMatch(out.allHtml, /data-settings-section="card-interactive-view"/);
  assert.doesNotMatch(out.allHtml, /data-auto-title-audit|data-card-view-audit|data-card-view-toggle|刷新用量|脱敏决策状态|脱敏状态与/);
  assert.doesNotMatch(out.allHtml, /data-settings-section="desktop-domain-packs"/);
  assert.doesNotMatch(out.allHtml, /data-settings-open-tutorial|打开教程导览画布/);
  // ADR-0037 / #274: retired tutorial, roles, execution-budget cards and duplicate theme <select> are removed
  for (const retired of ['tutorial', 'roles', 'execution-budget']) {
    assert.doesNotMatch(
      out.allHtml,
      new RegExp(`data-settings-section="${retired}"`),
      `retired Settings section "${retired}" must be removed`,
    );
  }
  assert.doesNotMatch(out.allHtml, /data-tutorial-toggle|data-role-select|data-budget-max-calls|data-budget-deadline-secs|data-theme-select=/);
  assert.match(out.allHtml, /data-settings-theme-grid=""/);
  assert.match(out.allHtml, /class="wb-settings-col"/);

  // #252 / F6: Pure navigation jump filler cards holding zero configuration state (演示 / 会话导入) are removed
  for (const [tabLabel, html] of [
    ['all', out.allHtml],
    ['models-workspace', out.modelsWorkspaceHtml],
    ['appearance', out.appearanceHtml],
    ['advanced', out.advancedHtml],
  ] as const) {
    assert.doesNotMatch(
      html,
      /data-settings-section="presentation"|data-enter-presentation|data-exit-presentation|data-settings-section="operations"|data-operation-import/,
      `${tabLabel} tab must not render non-setting presentation or session-import jump filler cards`,
    );
  }

  // 2. Category filtering isolates expected cards per tab
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="host-settings"/);
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="workspace-conventions"/);
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="auto-titling"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="models"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="keys"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="roles"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="execution-budget"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="appearance"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="diagnostics"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="desktop-release"/);

  assert.match(out.appearanceHtml, /data-settings-section="appearance"/);
  assert.match(out.appearanceHtml, /data-settings-section="notifications"/);
  assert.match(out.appearanceHtml, /data-settings-section="data"/);
  assert.doesNotMatch(out.appearanceHtml, /data-settings-section="tutorial"/);
  assert.doesNotMatch(out.appearanceHtml, /data-settings-section="models"/);
  assert.doesNotMatch(out.appearanceHtml, /data-settings-section="diagnostics"/);

  assert.match(out.advancedHtml, /data-settings-section="fast-decision-engine"/);
  assert.match(out.advancedHtml, /data-settings-section="diagnostics"/);
  assert.match(out.advancedHtml, /data-settings-section="desktop-release"/);
  assert.doesNotMatch(out.advancedHtml, /data-settings-section="card-interactive-view"/);
  assert.doesNotMatch(out.advancedHtml, /data-settings-section="models"/);
  assert.doesNotMatch(out.advancedHtml, /data-settings-section="appearance"/);
  // FastDecisionEngineSettingsCard exposes strategy/model/fallback directly and folds optional standalone LAN endpoint in collapsed <details> by default
  assert.match(out.advancedHtml, /data-fast-decision-strategy-group=""/);
  assert.match(out.advancedHtml, /data-fast-decision-fallback-model-select=""/);
  assert.match(out.advancedHtml, /<details[^>]*data-fast-decision-custom-endpoint-disclosure=""/);
  assert.doesNotMatch(out.advancedHtml, /<details[^>]*open[^>]*data-fast-decision-custom-endpoint-disclosure=""/);

  // 3. openSettingsSection('desktop-release') deep-link state & focused section marker
  assert.deepEqual(out.deepLinkState, {
    route: 'aux',
    settingsCategory: 'advanced',
    settingsFocusSection: 'desktop-release',
  });
  assert.match(out.deepLinkHtml, /data-settings-section="desktop-release"[^>]*data-settings-focused="true"/);

  // 4. Dead buttons, stale W1-W5 changelog, and jargon removed cleanly
  assert.doesNotMatch(out.allHtml, /data-operation-condense|data-operation-fanout|压缩到 chat|分叉到 chat/);
  assert.doesNotMatch(out.allHtml, /data-release-notes|2026-10-24|W1|W5/);
  assert.doesNotMatch(out.allHtml, /查看只读轨迹/);
  assert.doesNotMatch(out.allHtml, /执行模式|PTC 模式|极简模式|创造模式/);
  assert.doesNotMatch(
    out.allHtml,
    /Judge provider|dsh host|harness extraContext|大屏风格|大屏态|ctx\.llm|\/v1\/decisions|\/v1\/systemone|API 模型未用于原生对话/,
  );

  // 5. ADR-0037 S4: .wb-settings-grid uses 2 independent .wb-settings-col stacks so tall cards
  //    never leave vertical row-track holes under short siblings, collapsing cleanly to 1 column at <=760px
  const css = readFileSync(resolve(WORKBENCH_SRC_DIR, 'styles/workbench.css'), 'utf8');
  assert.match(css, /\.wb-settings-grid\s*\{[^}]*align-items:\s*start;/);
  assert.match(css, /\.wb-settings-grid\s*\{[^}]*grid-template-columns:\s*repeat\(\s*2\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\);/);
  assert.match(css, /\.wb-settings-col\s*\{[^}]*\bflex-col\b/);
  assert.match(
    css,
    /@container\s+wb-settings\s*\(\s*max-width:\s*760px\s*\)\s*\{[\s\S]*?\.wb-settings-grid\s*\{[^}]*grid-template-columns:\s*minmax\(\s*0\s*,\s*1fr\s*\);/,
    '.wb-settings-grid must collapse to single column inside @container wb-settings (max-width: 760px)',
  );
  assert.match(
    css,
    /\.wb-settings\s*\{[^}]*container-type:\s*inline-size;/,
    '.wb-settings must establish inline-size container query context for narrow-pane & split-window adaptation',
  );
  assert.match(
    css,
    /@container\s+wb-settings\s*\([^)]*480px\)/,
    'workbench.css must compress .wb-settings horizontal padding inside narrow @container wb-settings',
  );
  assert.match(
    css,
    /\.wb-settings-section,\s*\.wb-settings-card\s*\{[^}]*\bmin-w-0\b/,
    '.wb-settings-card grid items must enforce min-width: 0 so inner controls cannot expand 1fr tracks past 100%',
  );
});

test('#F10 / ADR-0029 T1 WorkbenchApp header uses 3-column anchor regions and omits redundant left identity on aux', async () => {
  const harness = await harnessPromise;
  const out = harness.runHeaderScenarios();

  // Every route renders explicit 3-column header regions inside .wb-header-inner in left -> tabs -> right order
  for (const [label, hdr] of [
    ['canvas', out.canvasHeader],
    ['aux-zh', out.auxHeaderZh],
    ['aux-en', out.auxHeaderEn],
  ] as const) {
    assert.match(hdr, /class="wb-header-inner"/, `${label}: expected .wb-header-inner wrapper`);
    const leftIdx = hdr.indexOf('data-workbench-header-left=""');
    const tabsIdx = hdr.indexOf('class="wb-tabs"');
    const rightIdx = hdr.indexOf('data-workbench-header-right=""');
    assert.ok(leftIdx >= 0 && tabsIdx > leftIdx && rightIdx > tabsIdx, `${label}: expected left < tabs < right 3-column regions`);
  }

  // Canvas retains title pill and workspace chip, while static node/edge count moves out of header to Canvas bottom-left HUD (ADR-0029 T2)
  assert.match(out.canvasHeader, /data-workbench-canvas-title=""/);
  assert.match(out.canvasHeader, /data-header-workspace-chip=""/);
  assert.doesNotMatch(out.canvasHeader, /wb-status--on-canvas|data-workbench-status=""/, 'static node/edge count must move out of top bar to Canvas bottom-left HUD');

  // Settings (aux) omits redundant left route-identity pill and hides canvas chrome
  assert.doesNotMatch(out.auxHeaderZh, /data-workbench-route-identity=/);
  assert.doesNotMatch(out.auxHeaderZh, /data-workbench-canvas-title|data-header-workspace-chip|wb-status--on-canvas|不应该出现在设置顶栏的画布名/);
  assert.doesNotMatch(out.auxHeaderEn, /data-workbench-route-identity=/);
  assert.doesNotMatch(out.auxHeaderEn, /data-workbench-canvas-title|data-header-workspace-chip|wb-status--on-canvas|不应该出现在设置顶栏的画布名/);

  // CSS layout contract: 52px header, 3-column symmetric anchor grid, pure @container wb-header without @media(max-width: 1280px) shadowing
  const css = readFileSync(resolve(WORKBENCH_SRC_DIR, 'styles/workbench.css'), 'utf8');
  assert.match(css, /\.wb-header\s*\{[^}]*h-\[52px\][^}]*min-h-\[52px\][^}]*container-type:\s*inline-size;[^}]*container-name:\s*wb-header;/);
  assert.match(
    css,
    /\.wb-header-inner\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\);[^}]*grid-template-areas:\s*"left center right";/,
  );
  assert.match(css, /\.wb-header-left\s*\{[^}]*grid-area:\s*left;[^}]*min-w-0/);
  assert.match(css, /\.wb-tabs\s*\{[^}]*grid-area:\s*center;[^}]*justify-self-center/);
  assert.match(css, /\.wb-header-right\s*\{[^}]*grid-area:\s*right;[^}]*justify-self-end/);
  assert.doesNotMatch(
    css,
    /@media\s*\(\s*max-width:\s*1280px\s*\)/,
    'shadowing @media (max-width: 1280px) top-bar overrides must be removed in favor of @container wb-header',
  );
  const cq1020Idx = css.indexOf('@container wb-header (max-width: 1020px)');
  const cq780Idx = css.indexOf('@container wb-header (max-width: 780px)');
  assert.ok(cq1020Idx >= 0 && cq780Idx > cq1020Idx, '@container wb-header (max-width: 780px) must follow (max-width: 1020px)');
  const cq780Block = css.slice(cq780Idx, css.indexOf('@container wb-canvas-toolbar', cq780Idx));
  assert.match(
    cq780Block,
    /\.wb-header-inner\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+auto;/,
    'narrow <=780px container query must relax .wb-header-inner columns so primary tabs never clip',
  );
  // ADR-0029 T2: bottom-left canvas HUD stats pill and narrow overflow guard for live Agent activity pill
  assert.match(css, /\.wb-canvas-stats-pill\s*\{[^}]*tabular-nums/);
  assert.match(css, /\.wb-agent-activity-pill\s*\{[^}]*max-w-\[/);
  assert.match(css, /\.wb-agent-activity-label\s*\{[^}]*truncate/);
});

test('#F11 / ADR-0037 / ADR-0043 SessionChatPane uses host-truth session titles without dead lock icon, omits retired execution mode selector, structures 2-row composer, allows + New while streaming without confirm guard, and closes overflow menu on outside/Escape', async () => {
  const harness = await harnessPromise;
  const out = harness.runSessionChatScenarios();

  // ADR-0037 / #274: DomainModePresetSelector & first-turn lock bar must not render in SessionChatPane
  assert.doesNotMatch(out.composerStandardHtml, /data-domain-mode-trigger|data-session-preset-select|data-session-preset-locked|执行模式|PTC 模式|极简模式|创造模式/);

  // 1. Q10=A: Host metadata is the single title source of truth; unconsumed lock icon is removed; unsynced fallback shows explicit status
  assert.match(out.hostTitleSyncedHtml, /宿主真实标题/);
  assert.doesNotMatch(out.hostTitleSyncedHtml, /data-session-title-locked=/);
  assert.doesNotMatch(out.hostTitleSyncedHtml, /data-session-title-sync-status=/);
  assert.match(out.unsyncedLocalTitleHtml, /本地未同步标题/);
  assert.match(out.unsyncedLocalTitleHtml, /data-session-title-sync-status="local-only"/);
  assert.match(out.unsyncedLocalTitleHtml, /仅本机显示 · 未同步/);

  // 2. Streaming new-session never renders confirm guard or rewrites + New button (ADR-0043 #324)
  assert.doesNotMatch(out.streamingGuardHtml, /data-session-new-streaming-guard/);
  assert.doesNotMatch(out.streamingGuardHtml, /data-session-chat-new-confirming/);
  assert.doesNotMatch(out.streamingGuardHtml, /确认中断并新建/);
  assert.doesNotMatch(out.streamingGuardHtml, /data-session-new-streaming-confirm/);
  assert.doesNotMatch(out.streamingGuardHtml, /data-session-new-streaming-cancel/);
  assert.match(out.streamingGuardHtml, /data-session-chat-new=""[^>]*>\+ 新会话<\/button>/);

  // 3. 2-row compact composer toolbar with right-aligned send button
  assert.match(out.composerStandardHtml, /data-session-composer-row="primary"/);
  assert.match(out.composerStandardHtml, /data-session-composer-row="secondary"/);
  assert.match(out.composerStandardHtml, /wb-session-send-btn--end/);
  assert.doesNotMatch(out.composerStandardHtml, /data-quick-tasks-trigger=/);

  // 4. Static contract check for removed single-item overflow menu (#319) and zero retired domain-packs deep-link
  const paneSrc = readFileSync(resolve(WORKBENCH_SRC_DIR, 'session/SessionChatPane.tsx'), 'utf8');
  assert.doesNotMatch(paneSrc, /data-session-chat-more=/);
  assert.doesNotMatch(paneSrc, /data-session-chat-menu=/);
  assert.doesNotMatch(paneSrc, /openSettingsSection\('desktop-domain-packs'\)/);
});

test('#F11 NodeContextMenu & CanvasRightDrawer viewport clamping, session action convergence, and copy toast', async () => {
  const harness = await harnessPromise;
  const out = harness.runContextMenuAndDrawerScenarios();

  // 1. Viewport clamping math
  assert.deepEqual(out.clampedRightBottom, { left: 1052, top: 452 });
  assert.deepEqual(out.clampedTallMenu, { left: 500, top: 8 });
  assert.deepEqual(out.clampedNegativeCoords, { left: 8, top: 8 });

  // 2. NodeContextMenu without replay context hides replay items and moves raw host chat below copy
  assert.match(out.thoughtMenuNoReplayHtml, /data-context-continue-in-session=""/);
  assert.doesNotMatch(out.thoughtMenuNoReplayHtml, /data-context-replay-view|data-context-replay-presentation/);
  assert.doesNotMatch(out.thoughtMenuNoReplayHtml, /在对话会话中打开|在原生宿主对话打开/);
  assert.match(out.thoughtMenuNoReplayHtml, /查看原始会话/);
  const copyIdx = out.thoughtMenuNoReplayHtml.indexOf('data-workbench-menu-copy=""');
  const hostOpenIdx = out.thoughtMenuNoReplayHtml.indexOf('data-workbench-menu-open-dsh=""');
  assert.ok(copyIdx >= 0 && hostOpenIdx > copyIdx, 'raw host chat button must sit in lower secondary area after Copy');

  // 3. NodeContextMenu with replay context shows normal replay view action, omits retired replay-presentation, and keeps raw host chat secondary
  assert.match(out.thoughtMenuWithReplayHtml, /data-context-replay-view=""/);
  assert.doesNotMatch(out.thoughtMenuWithReplayHtml, /data-context-replay-presentation|视角回放并进入演示态/);
  assert.match(out.thoughtMenuWithReplayHtml, /查看原始会话/);

  // 4. CanvasRightDrawer keeps primary session CTA in header and removes host chat footer (ADR-0033 F5)
  const drawerHead = out.drawerHtml.match(/<header class="wb-right-drawer-head">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.match(drawerHead, /data-drawer-continue-in-session=""/);
  assert.doesNotMatch(out.drawerHtml, /data-drawer-open-dsh|在原生宿主对话打开|data-drawer-secondary-actions/);

  // 5. CSS max-height scroll, CanvasRoute viewport clientX/clientY coordinates, and copy toast contract
  const css = readFileSync(resolve(WORKBENCH_SRC_DIR, 'styles/workbench.css'), 'utf8');
  assert.match(css, /\.wb-menu,\s*\.wb-context-menu\s*\{[^}]*max-height:\s*min\(76vh,\s*520px\);[^}]*overflow-y:\s*auto;/);
  const canvasRouteSrc = readFileSync(resolve(WORKBENCH_SRC_DIR, 'canvas/CanvasRoute.tsx'), 'utf8');
  assert.match(canvasRouteSrc, /openMenu\('node', event\.clientX, event\.clientY, node\.id\)/);
  const menuSrc = readFileSync(resolve(WORKBENCH_SRC_DIR, 'canvas/NodeContextMenu.tsx'), 'utf8');
  assert.match(menuSrc, /notify\('info',\s*copy\.toastCopied\)/);
  assert.equal(getCanvasCopy('zh').contextMenu.toastCopied, '已复制到剪贴板');
  assert.equal(getCanvasCopy('en').contextMenu.toastCopied, 'Copied to clipboard');
});

test('S2 (#272 / #275): Fast Decision Engine optional LAN endpoint <details> chevron rotates on [open] via direct > summary', async () => {
  const harness = await harnessPromise;
  const out = harness.runSettingsScenarios();

  // Rendered Settings markup contains endpoint disclosure with its own direct <summary> chevron
  assert.match(
    out.advancedHtml,
    /<details[^>]*class="wb-card-view-disclosure"[^>]*><summary class="wb-card-view-disclosure-summary">[\s\S]*?wb-card-view-disclosure-chevron[\s\S]*?<\/summary>/,
  );

  const rawCss = readFileSync(resolve(WORKBENCH_SRC_DIR, 'styles/workbench.css'), 'utf8');
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const leafRuleRe = /([^{}@]+)\{([^{}]*)\}/g;

  let rotatesDisclosureDirect = false;
  const leakyDescendantSelectors: string[] = [];

  for (const match of css.matchAll(leafRuleRe)) {
    const selectorGroup = match[1].trim();
    const body = match[2];
    if (!/transform\s*:\s*rotate\(\s*90deg\s*\)|rotate\s*:\s*90deg\b/i.test(body)) continue;

    for (const rawSel of selectorGroup.split(',')) {
      const sel = rawSel.trim().replace(/\s+/g, ' ');
      if (/\.wb-card-view-disclosure\[open\]\s*>\s*summary\b[\s\S]*\.wb-card-view-disclosure-chevron\b/.test(sel)) {
        rotatesDisclosureDirect = true;
      } else if (/\.wb-card-view-disclosure\[open\][\s\S]*\.wb-card-view-disclosure-chevron\b/.test(sel)) {
        leakyDescendantSelectors.push(sel);
      }
    }
  }

  assert.equal(
    rotatesDisclosureDirect,
    true,
    'expected .wb-card-view-disclosure[open] > summary .wb-card-view-disclosure-chevron to rotate 90deg',
  );
  assert.deepEqual(
    leakyDescendantSelectors,
    [],
    `.wb-card-view-disclosure[open] must scope chevron rotation through direct "> summary": ${leakyDescendantSelectors.join(', ')}`,
  );
});
