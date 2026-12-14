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
    packsDesktopHtml: string;
    packsWebFallbackHtml: string;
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
    ledgerHeaderZh: string;
    ledgerHeaderEn: string;
    multiLedgerHeaderZh: string;
    multiLedgerHeaderEn: string;
  };
  runDomainModeAndQuickTasksScenarios: () => {
    modeWithDomainHtml: string;
    modeWithoutDomainHtml: string;
    quickTasksMultiGroupHtml: string;
    quickTasksSingleGroupHtml: string;
    filteredByGroupCount: number;
    filteredByDataModeCount: number;
    filteredByTopicModeCount: number;
    filteredByComboIds: string[];
    keyboardDownFrom0: number;
    keyboardDownWrap: number;
    keyboardUpWrap: number;
  };
  runSessionChatScenarios: () => {
    hostTitleSyncedHtml: string;
    unsyncedLocalTitleHtml: string;
    streamingGuardHtml: string;
    composerWithDomainHtml: string;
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
      import { NodeContextMenu, clampContextMenuPosition } from '../canvas/NodeContextMenu.tsx';
      import { DomainModePresetSelector } from '../components/DomainModePresetSelector.tsx';
      import {
        DomainQuickTasksPopover,
        applyQuickTaskFacetFilters,
        stepQuickTaskKeyboardIndex,
      } from '../components/DomainQuickTasksPopover.tsx';
      import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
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

      const SAMPLE_DOMAIN_MODE = {
        packId: 'neutral-pack',
        presetId: 'neutral-lab-mode',
        name: '通用实验模式',
        description: '领域中立分析与质控工作流',
        basePreset: 'standard' as const,
        skillMounting: 'dynamic' as const,
        capabilities: {
          subdomainCount: 2,
          dynamicSkillCount: 8,
          totalSkillCount: 8,
          quickTaskCount: 3,
          readOnlyToolCount: 4,
          subdomains: [
            { group: 'qc', groupLabel: '质量检查', skillCount: 4 },
            { group: 'stats', groupLabel: '统计汇总', skillCount: 4 },
          ],
        },
        quickTasks: [
          {
            id: 'qt-qc-1',
            group: 'qc',
            groupLabel: '质量检查',
            title: '批次缺失值检查',
            displayPrompt: '请对当前数据表执行批次缺失值检查。',
            inputMode: 'data' as const,
          },
          {
            id: 'qt-qc-2',
            group: 'qc',
            groupLabel: '质量检查',
            title: '实验质控文献综述',
            displayPrompt: '请梳理近三年实验质控方法学文献。',
            inputMode: 'topic' as const,
          },
          {
            id: 'qt-stats-1',
            group: 'stats',
            groupLabel: '统计汇总',
            title: '分组方差检验',
            displayPrompt: '请按实验组别运行方差齐性与显著性检验。',
            inputMode: 'data' as const,
          },
        ],
      };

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
        const packsDesktopHtml = withFakeHostEnv({ withDesktop: true }, (env) =>
          withWorkbenchPatch({ ...basePatch, settingsCategory: 'packs', settingsFocusSection: null }, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          ),
        );
        const packsWebFallbackHtml = withFakeHostEnv({ withDesktop: false }, (env) =>
          withWorkbenchPatch({ ...basePatch, settingsCategory: 'packs', settingsFocusSection: null }, () =>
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
        useWorkbench.getState().openSettingsSection('desktop-domain-packs');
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
          packsDesktopHtml,
          packsWebFallbackHtml,
          appearanceHtml,
          advancedHtml,
          deepLinkState,
          deepLinkHtml,
        };
      }

      export function runHeaderScenarios() {
        return withFakeHostEnv({ withDesktop: false }, () => {
          clearDomainExtensions();
          registerDomainExtension({
            id: 'neutral-pack',
            name: '通用实验领域包',
            ledgerRoutes: [
              {
                id: 'neutral-explorer',
                labelZh: '结构总览面板',
                labelEn: 'Structure Explorer',
                isolatedPanelUrl: '/domain-packs/neutral-pack/index.html',
              },
            ],
          });

          const base = {
            ready: true,
            source: 'project',
            projectId: 'proj-hdr',
            projectName: '不应该出现在设置顶栏的画布名',
            readOnly: false,
            tutorialActive: false,
            recordPresentation: false,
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
          const ledgerZhHtml = withWorkbenchPatch({ ...base, route: 'neutral-explorer', locale: 'zh' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const ledgerEnHtml = withWorkbenchPatch({ ...base, route: 'neutral-explorer', locale: 'en' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // Multi-panel Extension registration (>= 2 visible panels) retains disambiguating ledger identity pill
          clearDomainExtensions();
          registerDomainExtension({
            id: 'neutral-pack',
            name: '通用实验领域包',
            ledgerRoutes: [
              {
                id: 'neutral-explorer',
                labelZh: '结构总览面板',
                labelEn: 'Structure Explorer',
                isolatedPanelUrl: '/domain-packs/neutral-pack/index.html',
              },
              {
                id: 'neutral-compare',
                labelZh: '对照评测面板',
                labelEn: 'Comparison Panel',
                isolatedPanelUrl: '/domain-packs/neutral-pack/compare.html',
              },
            ],
          });
          const multiLedgerZhHtml = withWorkbenchPatch({ ...base, route: 'neutral-explorer', locale: 'zh' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const multiLedgerEnHtml = withWorkbenchPatch({ ...base, route: 'neutral-explorer', locale: 'en' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          clearDomainExtensions();
          resetWorkbenchStore();
          return {
            canvasHeader: headerOf(canvasHtml),
            auxHeaderZh: headerOf(auxZhHtml),
            auxHeaderEn: headerOf(auxEnHtml),
            ledgerHeaderZh: headerOf(ledgerZhHtml),
            ledgerHeaderEn: headerOf(ledgerEnHtml),
            multiLedgerHeaderZh: headerOf(multiLedgerZhHtml),
            multiLedgerHeaderEn: headerOf(multiLedgerEnHtml),
          };
        });
      }

      export function runDomainModeAndQuickTasksScenarios() {
        const modeWithDomainHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'toolbar',
            value: 'standard',
            presets: [],
            domainModes: [SAMPLE_DOMAIN_MODE],
            locale: 'zh',
            defaultOpen: true,
            onSelect: () => {},
          }),
        );
        const modeWithoutDomainHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'toolbar',
            value: 'standard',
            presets: [],
            domainModes: [],
            locale: 'zh',
            defaultOpen: true,
            onSelect: () => {},
          }),
        );
        const quickTasksMultiGroupHtml = renderToStaticMarkup(
          React.createElement(DomainQuickTasksPopover, {
            scope: 'session',
            modeName: SAMPLE_DOMAIN_MODE.name,
            capabilities: SAMPLE_DOMAIN_MODE.capabilities,
            quickTasks: SAMPLE_DOMAIN_MODE.quickTasks,
            locale: 'zh',
            defaultOpen: true,
            initialActiveIndex: 1,
            onSelectQuickTask: () => {},
          }),
        );
        const quickTasksSingleGroupHtml = renderToStaticMarkup(
          React.createElement(DomainQuickTasksPopover, {
            scope: 'session',
            modeName: SAMPLE_DOMAIN_MODE.name,
            capabilities: SAMPLE_DOMAIN_MODE.capabilities,
            quickTasks: SAMPLE_DOMAIN_MODE.quickTasks.filter((t) => t.group === 'qc'),
            locale: 'zh',
            defaultOpen: true,
            onSelectQuickTask: () => {},
          }),
        );

        const byGroup = applyQuickTaskFacetFilters(SAMPLE_DOMAIN_MODE.quickTasks, { query: '', group: 'qc' });
        const byData = applyQuickTaskFacetFilters(SAMPLE_DOMAIN_MODE.quickTasks, { query: '', inputMode: 'data' });
        const byTopic = applyQuickTaskFacetFilters(SAMPLE_DOMAIN_MODE.quickTasks, { query: '', inputMode: 'topic' });
        const byCombo = applyQuickTaskFacetFilters(SAMPLE_DOMAIN_MODE.quickTasks, {
          query: '缺失',
          group: 'qc',
          inputMode: 'data',
        });

        return {
          modeWithDomainHtml,
          modeWithoutDomainHtml,
          quickTasksMultiGroupHtml,
          quickTasksSingleGroupHtml,
          filteredByGroupCount: byGroup.flatMap((g) => g.items).length,
          filteredByDataModeCount: byData.flatMap((g) => g.items).length,
          filteredByTopicModeCount: byTopic.flatMap((g) => g.items).length,
          filteredByComboIds: byCombo.flatMap((g) => g.items).map((t) => t.id),
          keyboardDownFrom0: stepQuickTaskKeyboardIndex(0, 'ArrowDown', 3),
          keyboardDownWrap: stepQuickTaskKeyboardIndex(2, 'ArrowDown', 3),
          keyboardUpWrap: stepQuickTaskKeyboardIndex(0, 'ArrowUp', 3),
        };
      }

      export function runSessionChatScenarios() {
        return withFakeHostEnv({ withDesktop: false }, () => {
          clearDomainExtensions();
          registerDomainExtension({
            id: SAMPLE_DOMAIN_MODE.packId,
            name: '通用实验领域包',
            domainModes: [SAMPLE_DOMAIN_MODE],
          });

          const stageStore = useSessionStageStore;
          stageStore.getState().reset();
          sessionTurnRegistry.reset();

          let hostTitleSyncedHtml = '';
          let unsyncedLocalTitleHtml = '';
          let streamingGuardHtml = '';
          let composerWithDomainHtml = '';
          try {
            // Q10=A: Host metadata is the single source of truth for session titles (dead lock icon removed)
            sessionTurnRegistry.seedSessionSnapshot('sess-persist-1', {
              workspaceId: 'ws-1',
              hostSessionMeta: { id: 'sess-persist-1', title: '宿主真实标题' },
              titleSyncStatus: 'synced',
            });
            hostTitleSyncedHtml = withWorkbenchPatch({ agentPreset: 'standard' }, () =>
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
            unsyncedLocalTitleHtml = withWorkbenchPatch({ agentPreset: 'standard' }, () =>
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
            streamingGuardHtml = withWorkbenchPatch({ agentPreset: 'standard' }, () =>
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

            composerWithDomainHtml = withWorkbenchPatch({ agentPreset: SAMPLE_DOMAIN_MODE.presetId }, () =>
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
            composerWithDomainHtml,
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
          recordPresentation: false,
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
          recordPresentation: false,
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
          recordPresentation: false,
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

test('#F10 SettingsRoute 5-tab category filtering, deep-link landing, and dead/stale/jargon cleanup', async () => {
  const harness = await harnessPromise;
  const out = harness.runSettingsScenarios();

  // 1. Default 'all' renders 5-tab nav and preserves all sections
  assert.match(out.allHtml, /data-settings-category-nav=""/);
  assert.match(out.allHtml, /role="tablist"/);
  for (const tabId of ['all', 'models-workspace', 'packs', 'appearance', 'advanced']) {
    assert.match(out.allHtml, new RegExp(`data-settings-category-tab="${tabId}"`));
  }
  assert.match(out.allHtml, /data-settings-category-tab="all"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-settings-category-tab="all"/);
  for (const section of [
    'models', 'auto-titling', 'card-interactive-view', 'workspace-conventions',
    'roles', 'keys', 'execution-budget', 'notifications', 'appearance',
    'data', 'tutorial', 'diagnostics', 'desktop-domain-packs', 'desktop-release', 'brand',
  ]) {
    assert.match(out.allHtml, new RegExp(`data-settings-section="${section}"`), `default all tab must retain ${section}`);
  }

  // #252 / F6: Pure navigation jump filler cards holding zero configuration state (演示 / 会话导入) are removed
  for (const [tabLabel, html] of [
    ['all', out.allHtml],
    ['models-workspace', out.modelsWorkspaceHtml],
    ['packs', out.packsDesktopHtml],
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
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="models"/);
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="keys"/);
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="workspace-conventions"/);
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="roles"/);
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="execution-budget"/);
  assert.match(out.modelsWorkspaceHtml, /data-settings-section="auto-titling"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="appearance"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="diagnostics"/);
  assert.doesNotMatch(out.modelsWorkspaceHtml, /data-settings-section="desktop-domain-packs"/);

  assert.match(out.packsDesktopHtml, /data-settings-section="desktop-domain-packs"/);
  assert.match(out.packsDesktopHtml, /data-settings-section="desktop-release"/);
  assert.doesNotMatch(out.packsDesktopHtml, /data-settings-section="models"/);
  assert.doesNotMatch(out.packsDesktopHtml, /data-settings-section="appearance"/);
  assert.match(out.packsWebFallbackHtml, /data-settings-section="desktop-domain-packs"/);

  assert.match(out.appearanceHtml, /data-settings-section="appearance"/);
  assert.match(out.appearanceHtml, /data-settings-section="tutorial"/);
  assert.doesNotMatch(out.appearanceHtml, /data-settings-section="models"/);
  assert.doesNotMatch(out.appearanceHtml, /data-settings-section="diagnostics"/);

  assert.match(out.advancedHtml, /data-settings-section="card-interactive-view"/);
  assert.match(out.advancedHtml, /data-settings-section="diagnostics"/);
  assert.doesNotMatch(out.advancedHtml, /data-settings-section="models"/);
  assert.doesNotMatch(out.advancedHtml, /data-settings-section="appearance"/);
  // CardInteractiveViewSettingsCard folds probe & ledger in collapsed <details> by default
  assert.match(out.advancedHtml, /<details[^>]*data-card-view-advanced-details=""/);
  assert.doesNotMatch(out.advancedHtml, /<details[^>]*open[^>]*data-card-view-advanced-details=""/);

  // 3. openSettingsSection('desktop-domain-packs') deep-link state & focused section marker
  assert.deepEqual(out.deepLinkState, {
    route: 'aux',
    settingsCategory: 'packs',
    settingsFocusSection: 'desktop-domain-packs',
  });
  assert.match(out.deepLinkHtml, /data-settings-section="desktop-domain-packs"[^>]*data-settings-focused="true"/);

  // 4. Dead buttons, stale W1-W5 changelog, and jargon removed cleanly
  assert.doesNotMatch(out.allHtml, /data-operation-condense|data-operation-fanout|压缩到 chat|分叉到 chat/);
  assert.doesNotMatch(out.allHtml, /data-release-notes|2026-10-24|W1|W5/);
  assert.doesNotMatch(out.allHtml, /查看只读轨迹/);
  assert.match(out.allHtml, /工作区报表台/);
  assert.match(out.allHtml, /线性对话/);
  assert.doesNotMatch(
    out.allHtml,
    /Judge provider|dsh host|harness extraContext|大屏风格|大屏态|ctx\.llm|\/v1\/decisions|\/v1\/systemone|API 模型未用于原生对话/,
  );

  // 5. CSS align-items: start on .wb-settings-grid prevents 500px stretch on short cards,
  //    and #252 / F6 responsive min(100%, 360px) track + min-width: 0 + narrow container padding
  //    prevents 375px horizontal overflow
  const css = readFileSync(resolve(WORKBENCH_SRC_DIR, 'styles/workbench.css'), 'utf8');
  assert.match(css, /\.wb-settings-grid\s*\{[^}]*align-items:\s*start;/);
  assert.doesNotMatch(
    css,
    /\.wb-settings-grid\s*\{[^}]*minmax\(\s*360px\s*,/,
    '.wb-settings-grid must not hardcode rigid 360px minimum column width',
  );
  assert.match(
    css,
    /\.wb-settings-grid\s*\{[^}]*minmax\(\s*min\(\s*100%\s*,\s*360px\s*\)\s*,\s*1fr\s*\)/,
    '.wb-settings-grid must bound track minimum to min(100%, 360px) for < 420px narrow viewports',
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

test('#F10 / ADR-0029 T1 WorkbenchApp header uses 3-column anchor regions and omits redundant left identity on aux and single-panel ledger', async () => {
  const harness = await harnessPromise;
  const out = harness.runHeaderScenarios();

  // Every route renders explicit 3-column header regions inside .wb-header-inner in left -> tabs -> right order
  for (const [label, hdr] of [
    ['canvas', out.canvasHeader],
    ['aux-zh', out.auxHeaderZh],
    ['aux-en', out.auxHeaderEn],
    ['single-ledger-zh', out.ledgerHeaderZh],
    ['single-ledger-en', out.ledgerHeaderEn],
    ['multi-ledger-zh', out.multiLedgerHeaderZh],
    ['multi-ledger-en', out.multiLedgerHeaderEn],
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

  // Single-panel Extension (ledger) omits redundant left route-identity pill and hides canvas chrome
  assert.doesNotMatch(out.ledgerHeaderZh, /data-workbench-route-identity=/);
  assert.doesNotMatch(out.ledgerHeaderZh, /data-workbench-canvas-title|data-header-workspace-chip|wb-status--on-canvas|不应该出现在设置顶栏的画布名/);
  assert.doesNotMatch(out.ledgerHeaderEn, /data-workbench-route-identity=/);
  assert.doesNotMatch(out.ledgerHeaderEn, /data-workbench-canvas-title|data-header-workspace-chip|wb-status--on-canvas|不应该出现在设置顶栏的画布名/);

  // Multi-panel Extension (ledger >= 2 panels) retains disambiguating left panel identity pill
  assert.match(out.multiLedgerHeaderZh, /data-workbench-route-identity="ledger"/);
  assert.match(out.multiLedgerHeaderZh, />结构总览面板</);
  assert.match(out.multiLedgerHeaderEn, /data-workbench-route-identity="ledger"/);
  assert.match(out.multiLedgerHeaderEn, />Structure Explorer</);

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

test('#F11 DomainModePresetSelector promotes installed domain modes above built-in modes and clamps built-in copy to 1 line', async () => {
  const harness = await harnessPromise;
  const out = harness.runDomainModeAndQuickTasksScenarios();

  const domainIdx = out.modeWithDomainHtml.indexOf('data-domain-mode-group="domain"');
  const builtinIdx = out.modeWithDomainHtml.indexOf('data-domain-mode-group="builtin"');
  assert.ok(domainIdx >= 0 && builtinIdx >= 0, 'both domain and builtin groups must render');
  assert.ok(domainIdx < builtinIdx, 'installed domain pack modes must render ABOVE built-in general modes');
  assert.match(out.modeWithDomainHtml, /wb-dm-option-desc is-single-line/);

  const emptyBuiltinIdx = out.modeWithoutDomainHtml.indexOf('data-domain-mode-group="builtin"');
  const emptyDomainIdx = out.modeWithoutDomainHtml.indexOf('data-domain-mode-group="domain"');
  assert.ok(emptyBuiltinIdx >= 0 && emptyBuiltinIdx < emptyDomainIdx, 'when zero domain modes are installed, built-in modes remain first');
});

test('#F11 DomainQuickTasksPopover supports subdomain/inputMode facet filtering and combobox keyboard navigation', async () => {
  const harness = await harnessPromise;
  const out = harness.runDomainModeAndQuickTasksScenarios();

  // Multi-group popover renders subdomain strip + inputMode toggle + combobox ARIA + plain skill-matching copy
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-tasks-subdomain-filters=""/);
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-tasks-subdomain-chip="all"/);
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-tasks-subdomain-chip="qc"/);
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-tasks-subdomain-chip="stats"/);
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-tasks-mode-filters=""/);
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-tasks-mode-chip="data"/);
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-tasks-mode-chip="topic"/);
  assert.match(out.quickTasksMultiGroupHtml, /role="combobox"/);
  assert.match(out.quickTasksMultiGroupHtml, /aria-activedescendant="[^"]+qt-qc-2"/);
  assert.match(out.quickTasksMultiGroupHtml, /data-quick-task-item="qt-qc-2"[^>]*data-quick-task-active="true"/);
  assert.doesNotMatch(out.quickTasksMultiGroupHtml, /窄池精判/);
  assert.match(out.quickTasksMultiGroupHtml, /按需自动匹配对应专业技能/);

  // Single-group popover keeps header compact without redundant subdomain strip
  assert.doesNotMatch(out.quickTasksSingleGroupHtml, /data-quick-tasks-subdomain-filters=""/);

  // Pure facet filter & keyboard index stepping
  assert.equal(out.filteredByGroupCount, 2);
  assert.equal(out.filteredByDataModeCount, 2);
  assert.equal(out.filteredByTopicModeCount, 1);
  assert.deepEqual(out.filteredByComboIds, ['qt-qc-1']);
  assert.equal(out.keyboardDownFrom0, 1);
  assert.equal(out.keyboardDownWrap, 0);
  assert.equal(out.keyboardUpWrap, 2);
});

test('#F11 SessionChatPane uses host-truth session titles without dead lock icon, structures 2-row composer, guards streaming new session, and closes overflow menu on outside/Escape', async () => {
  const harness = await harnessPromise;
  const out = harness.runSessionChatScenarios();

  // 1. Q10=A: Host metadata is the single title source of truth; unconsumed lock icon is removed; unsynced fallback shows explicit status
  assert.match(out.hostTitleSyncedHtml, /宿主真实标题/);
  assert.doesNotMatch(out.hostTitleSyncedHtml, /data-session-title-locked=/);
  assert.doesNotMatch(out.hostTitleSyncedHtml, /data-session-title-sync-status=/);
  assert.match(out.unsyncedLocalTitleHtml, /本地未同步标题/);
  assert.match(out.unsyncedLocalTitleHtml, /data-session-title-sync-status="local-only"/);
  assert.match(out.unsyncedLocalTitleHtml, /仅本机显示 · 未同步/);

  // 2. Streaming new-session boundary confirmation guard
  assert.match(out.streamingGuardHtml, /data-session-new-streaming-guard=""/);
  assert.match(out.streamingGuardHtml, /data-session-chat-new-confirming="true"/);
  assert.match(out.streamingGuardHtml, /确认中断并新建/);
  assert.match(out.streamingGuardHtml, /data-session-new-streaming-confirm=""/);
  assert.match(out.streamingGuardHtml, /data-session-new-streaming-cancel=""/);

  // 3. 2-row compact composer toolbar with right-aligned send button
  assert.match(out.composerWithDomainHtml, /data-session-composer-row="primary"/);
  assert.match(out.composerWithDomainHtml, /data-session-composer-row="secondary"/);
  assert.match(out.composerWithDomainHtml, /wb-session-send-btn--end/);

  // 4. Static contract check for outside pointerdown & Escape closing `moreOpen` and openSettingsSection deep-link
  const paneSrc = readFileSync(resolve(WORKBENCH_SRC_DIR, 'session/SessionChatPane.tsx'), 'utf8');
  assert.match(paneSrc, /addEventListener\('pointerdown', onPointerDown, true\)/);
  assert.match(paneSrc, /event\.key !== 'Escape'/);
  assert.match(paneSrc, /openSettingsSection\('desktop-domain-packs'\)/);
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

  // 3. NodeContextMenu with replay context shows replay actions while keeping raw host chat secondary
  assert.match(out.thoughtMenuWithReplayHtml, /data-context-replay-view=""/);
  assert.match(out.thoughtMenuWithReplayHtml, /data-context-replay-presentation=""/);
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
