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
      inlinePanelsHtml: {
        wayfinderToSpec: string;
        specHeaderWork: string;
        specHeaderOverview: string;
        specDraftPanel: string;
        specQuizPanel: string;
        handoffPanel: string;
        waitWhatBox: string;
        promotionDialog: string;
        undoToastLayer: string;
      };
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
      import { FeedbackLayer } from '../FeedbackLayer.tsx';
      import { HandoffPanel } from '../canvas/HandoffPanel.tsx';
      import { WayfinderToSpecInlinePanel } from '../canvas/PhytorySpecHandoffPanel.tsx';
      import { SpecRegionHeader, SpecRegionWorkflowPanel } from '../canvas/PhytorySpecTicketsPanel.tsx';
      import { WaitWhatInlineBox } from '../canvas/WaitWhatInlineBox.tsx';
      import { WorkItemPromotionDialog } from '../canvas/WorkItemPromotionDialog.tsx';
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
      import { withSsrBrowserMock } from './test-tsx-ssr.ts';

      function withBrowserMock(fn) {
        return withSsrBrowserMock({ syncSetTimeout: true }, fn);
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

          const effortRegion = {
            regionId: 'work-frame:effort:demo',
            kind: 'effort',
            slug: 'demo',
            title: '探索地图',
            workItemId: 'eff-1',
            destination: '确定可视化架构',
            totalCount: 3,
            resolvedCount: 2,
            frontierCount: 1,
            fogItems: [],
            outOfScopeItems: [],
            decisionsSoFar: [],
            handedOffSpecs: [],
          };
          const draftSpecRegion = {
            regionId: 'work-frame:spec:demo-spec',
            kind: 'spec',
            slug: 'demo-spec',
            title: '规格草案',
            workItemId: 'spec-1',
            specState: 'draft',
            verificationSeam: 'npm --prefix workbench run build:bundle',
            totalCount: 2,
            resolvedCount: 1,
            frontierCount: 1,
            fogItems: [],
            outOfScopeItems: [],
          };
          const lockedSpecRegion = {
            ...draftSpecRegion,
            specState: 'locked',
          };
          const sampleThoughtNode = {
            id: 'node-thought-1',
            type: 'thought',
            position: { x: 0, y: 0 },
            data: {
              kind: 'thought',
              question: '验证接缝与样式',
              response: '已核对缺失样式与单选排版。',
              summary: '摘要',
              status: 'done',
            },
          };
          const sampleHandoffPacket = {
            version: 1,
            storageTier: 'runtime',
            summary: '携带关键上下文进入下一阶段。',
            relativePath: '.phytory/runtime/handoffs/h-1.md',
            exportPath: '/tmp/h-1.md',
            redactionSummary: { totalRedacted: 2, categories: {} },
            pointers: [{ kind: 'file', ref: 'workbench/src/styles/workbench.css', label: 'workbench.css' }],
            suggestedSkills: [{ skill: 'to-spec', reason: '冻结规格' }],
          };
          const sampleWaitWhat = {
            query: '验证接缝',
            explanation: '验证接缝是最小可观测边界。\\n零写盘副作用。',
            zeroDiskWrite: true,
          };

          const inlinePanelsHtml = withWorkbenchSsrState(
            {
              ...baseState,
              phytoryWorkspaceId: 'ws-css-contract',
              nodes: [sampleThoughtNode],
              promotionPrompt: { sourceNodeId: sampleThoughtNode.id },
              toasts: [
                {
                  id: 'toast-undo-1',
                  kind: 'info',
                  text: '已排除此分支',
                  undoable: true,
                  actionLabel: '撤销',
                },
              ],
            },
            () => ({
              wayfinderToSpec: renderToStaticMarkup(
                React.createElement(WayfinderToSpecInlinePanel, {
                  region: effortRegion,
                  onClose: () => {},
                }),
              ),
              specHeaderWork: renderToStaticMarkup(
                React.createElement(SpecRegionHeader, {
                  region: lockedSpecRegion,
                  tier: 'work',
                  quizOpen: false,
                  onToggleQuiz: () => {},
                }),
              ),
              specHeaderOverview: renderToStaticMarkup(
                React.createElement(SpecRegionHeader, {
                  region: lockedSpecRegion,
                  tier: 'overview',
                  quizOpen: false,
                  onToggleQuiz: () => {},
                }),
              ),
              specDraftPanel: renderToStaticMarkup(
                React.createElement(SpecRegionWorkflowPanel, {
                  region: draftSpecRegion,
                  quizOpen: false,
                  onCloseQuiz: () => {},
                }),
              ),
              specQuizPanel: renderToStaticMarkup(
                React.createElement(SpecRegionWorkflowPanel, {
                  region: lockedSpecRegion,
                  quizOpen: true,
                  onCloseQuiz: () => {},
                }),
              ),
              handoffPanel: renderToStaticMarkup(
                React.createElement(HandoffPanel, {
                  nodeId: sampleThoughtNode.id,
                  packet: sampleHandoffPacket,
                  workspaceId: 'ws-css-contract',
                  onClose: () => {},
                }),
              ),
              waitWhatBox: renderToStaticMarkup(
                React.createElement(WaitWhatInlineBox, {
                  nodeId: sampleThoughtNode.id,
                  result: sampleWaitWhat,
                  contextText: '验证接缝说明',
                  workspaceId: 'ws-css-contract',
                  onClose: () => {},
                }),
              ),
              promotionDialog: renderToStaticMarkup(
                React.createElement(WorkItemPromotionDialog),
              ),
              undoToastLayer: renderToStaticMarkup(
                React.createElement(FeedbackLayer),
              ),
            }),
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
              inlinePanelsHtml,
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

  // Settings 3-card picker stays intact without duplicate <select> dropdown (ADR-0037 / #274)
  assert.doesNotMatch(result.ssr.settingsHtml, /data-theme-select=/);
  assert.match(result.ssr.settingsHtml, /data-settings-theme-grid=""/);
  assert.match(result.ssr.settingsHtml, /data-settings-theme-option="precision-dark"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(result.ssr.settingsHtml, /浅色主题固定|dark mode 不在本 goal 范围/);

  // Obsolete <=1020px 3-dot collapse CSS rules must be removed
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');
  assert.doesNotMatch(css, /\.wb-theme-label\s*\{/, 'obsolete .wb-theme-label collapse CSS must be removed');
  assert.doesNotMatch(css, /\.wb-theme-btn\s*\{/, 'obsolete .wb-theme-btn strip CSS must be removed');
});

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function findCssRuleBodies(css: string, selectorNeedle: string): string[] {
  const stripped = stripCssComments(css);
  const bodies: string[] = [];
  let i = 0;
  while (i < stripped.length) {
    const open = stripped.indexOf('{', i);
    if (open === -1) break;
    const prevDelimiter = Math.max(stripped.lastIndexOf('}', open), stripped.lastIndexOf(';', open));
    const selector = stripped.slice(prevDelimiter + 1, open).trim();
    if (selector.startsWith('@')) {
      i = open + 1;
      continue;
    }
    let depth = 1;
    let j = open + 1;
    while (j < stripped.length && depth > 0) {
      if (stripped[j] === '{') depth += 1;
      else if (stripped[j] === '}') depth -= 1;
      j += 1;
    }
    const body = stripped.slice(open + 1, j - 1);
    const parts = selector.split(',').map((part) => part.trim());
    if (parts.some((part) => part === selectorNeedle)) {
      bodies.push(body);
    }
    i = j;
  }
  return bodies;
}

function hasCssSelector(css: string, className: string): boolean {
  const stripped = stripCssComments(css);
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\.${escaped}(?![A-Za-z0-9_-])[^{};]*\\{`).test(stripped);
}

test('Ticket #240: inline canvas panels, mini buttons, undo toasts, and F7 promotion radio layout define semantic-token CSS', async () => {
  const harness = await harnessPromise;
  const { ssr } = harness.runThemeScenario();
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');

  // Verify real SSR output emits the classes we are styling (guards against stale/typo selectors)
  assert.match(ssr.inlinePanelsHtml.wayfinderToSpec, /wb-spec-handoff-panel/);
  assert.match(ssr.inlinePanelsHtml.wayfinderToSpec, /wb-spec-panel-head/);
  assert.match(ssr.inlinePanelsHtml.specHeaderWork, /wb-frame-region-strip wb-spec-top-strip/);
  assert.match(ssr.inlinePanelsHtml.specHeaderWork, /wb-work-mini-btn wb-spec-action-btn/);
  assert.match(ssr.inlinePanelsHtml.specHeaderWork, /wb-work-mini-btn wb-spec-implement-all-btn/);
  assert.match(ssr.inlinePanelsHtml.specHeaderOverview, /wb-wf-overview-pill-bar/);
  assert.match(ssr.inlinePanelsHtml.specDraftPanel, /wb-spec-workflow-panel/);
  assert.match(ssr.inlinePanelsHtml.specDraftPanel, /wb-spec-field/);
  assert.match(ssr.inlinePanelsHtml.specDraftPanel, /wb-spec-textarea/);
  assert.match(ssr.inlinePanelsHtml.specDraftPanel, /wb-spec-input/);
  assert.match(ssr.inlinePanelsHtml.specQuizPanel, /wb-to-tickets-quiz/);
  assert.match(ssr.inlinePanelsHtml.specQuizPanel, /wb-quiz-slice-list/);
  assert.match(ssr.inlinePanelsHtml.specQuizPanel, /wb-wf-type-select/);
  assert.match(ssr.inlinePanelsHtml.handoffPanel, /wb-handoff-panel/);
  assert.match(ssr.inlinePanelsHtml.handoffPanel, /wb-handoff-actions/);
  assert.match(ssr.inlinePanelsHtml.waitWhatBox, /wb-wait-what-box/);
  assert.match(ssr.inlinePanelsHtml.waitWhatBox, /wb-wait-what-input/);
  assert.match(ssr.inlinePanelsHtml.promotionDialog, /wb-promote-kind-option is-selected/);
  assert.match(ssr.inlinePanelsHtml.undoToastLayer, /wb-toasts/);
  assert.match(ssr.inlinePanelsHtml.undoToastLayer, /wb-toast-undo-btn/);

  // 1. Complete class coverage in workbench.css
  const requiredClasses = [
    // Mini button & states
    'wb-work-mini-btn',
    // Spec handoff & tickets panels
    'wb-spec-handoff-panel',
    'wb-spec-workflow-panel',
    'wb-to-tickets-quiz',
    'wb-spec-panel-head',
    'wb-spec-panel-hint',
    'wb-spec-panel-actions',
    'wb-spec-top-strip',
    'wb-spec-seam-summary',
    'wb-spec-header-actions',
    'wb-spec-action-btn',
    'wb-spec-implement-all-btn',
    'wb-spec-block-card',
    'wb-spec-block-title',
    'wb-spec-block-desc',
    'wb-spec-open-list',
    'wb-spec-block-sub',
    'wb-spec-partial-check',
    'wb-spec-ready-card',
    'wb-spec-ingest-summary',
    'wb-spec-field',
    'wb-spec-input',
    'wb-spec-textarea',
    'wb-spec-error',
    // Companion classes
    'wb-frame-region-strip',
    'wb-frame-region-summary',
    'wb-wf-overview-pill-bar',
    'wb-wf-frontier-highlight',
    'wb-wf-type-select',
    'wb-work-chip',
    'wb-work-chip--done',
    'wb-work-chip--attention',
    'wb-work-chip--neutral',
    'wb-work-chip--frontier',
    'wb-quiz-mode-row',
    'wb-quiz-slice-list',
    'wb-quiz-slice-row',
    'wb-quiz-slice-top',
    'wb-quiz-num',
    'wb-quiz-key',
    'wb-quiz-blockers-row',
    'wb-quiz-blockers-label',
    'wb-quiz-blocker-chip',
    'wb-quiz-ready-note',
    'wb-work-conflict-box',
    'wb-work-conflict-title',
    'wb-work-conflict-meta',
    'wb-work-conflict-actions',
    // Handoff panel
    'wb-handoff-panel',
    'wb-handoff-head',
    'wb-handoff-pill',
    'wb-handoff-summary',
    'wb-handoff-path',
    'wb-handoff-pointers',
    'wb-handoff-skills',
    'wb-handoff-label',
    'wb-handoff-chips',
    'wb-handoff-chip',
    'wb-handoff-actions',
    'wb-spacer',
    // Wait-what box
    'wb-wait-what-box',
    'wb-wait-what-head',
    'wb-wait-what-pill',
    'wb-wait-what-body',
    'wb-wait-what-line',
    'wb-wait-what-followup',
    'wb-wait-what-input',
    // Toast coordination (#241)
    'wb-toasts',
    'wb-toast-text',
    'wb-toast-undo-btn',
    'wb-toast-close-btn',
    'wb-toast--success',
    'wb-toast--error',
  ];

  const missingClasses = requiredClasses.filter((cls) => !hasCssSelector(css, cls));
  assert.deepEqual(missingClasses, [], `Missing CSS selectors in workbench.css: ${missingClasses.join(', ')}`);

  // 2. Structural layout invariants
  const miniBtnBody = findCssRuleBodies(css, '.wb-work-mini-btn').join('\n');
  assert.match(miniBtnBody, /\bborder\b/, '.wb-work-mini-btn must define a clear border');
  assert.match(miniBtnBody, /min-h-\[(?:2[4-9]|[3-9]\d)px\]|min-height:\s*(?:2[4-9]|[3-9]\d)px/, '.wb-work-mini-btn must have >=24px min-height hit area');
  assert.match(miniBtnBody, /focus-visible:/, '.wb-work-mini-btn must style focus-visible');
  assert.match(miniBtnBody, /disabled:/, '.wb-work-mini-btn must style disabled state');
  assert.ok(
    findCssRuleBodies(css, '.wb-work-mini-btn.is-active').length > 0
      && findCssRuleBodies(css, '.wb-work-mini-btn.is-active-mode').length > 0,
    '.wb-work-mini-btn must define .is-active and .is-active-mode states',
  );

  const specHeadBody = findCssRuleBodies(css, '.wb-spec-panel-head').join('\n');
  assert.match(specHeadBody, /\bflex\b/, '.wb-spec-panel-head must use flex layout');
  assert.match(specHeadBody, /\bjustify-between\b|justify-content:\s*space-between/, '.wb-spec-panel-head must justify-between title and close button');
  assert.match(specHeadBody, /\bgap-/, '.wb-spec-panel-head must set explicit gap to avoid 0px sticking');

  const specFieldBody = findCssRuleBodies(css, '.wb-spec-field').join('\n');
  assert.match(specFieldBody, /\bflex\b/, '.wb-spec-field must not collapse to inline');
  assert.match(specFieldBody, /\bflex-col\b|flex-direction:\s*column/, '.wb-spec-field must stack label and input vertically');

  const specInputBody = findCssRuleBodies(css, '.wb-spec-input').join('\n');
  assert.match(specInputBody, /\bw-full\b|width:\s*100%/, '.wb-spec-input must be full-width');
  assert.match(specInputBody, /\bmin-w-0\b|min-width:\s*0/, '.wb-spec-input must set min-width: 0');
  assert.ok(
    findCssRuleBodies(css, ".wb-root input[type='text'].wb-spec-input").length > 0,
    '.wb-spec-input must override .wb-root input[type="text"] specificity',
  );

  const specTextareaBody = findCssRuleBodies(css, '.wb-spec-textarea').join('\n');
  assert.match(specTextareaBody, /\bw-full\b|width:\s*100%/, '.wb-spec-textarea must be full-width');
  assert.match(specTextareaBody, /\bresize-y\b|resize:\s*vertical/, '.wb-spec-textarea must allow vertical resize');

  // 3. F7: WorkItemPromotionDialog radio card 2-column left-aligned row layout
  const promoteOptionBody = findCssRuleBodies(css, '.wb-promote-kind-option').join('\n');
  assert.match(promoteOptionBody, /\bflex-row\b|flex-direction:\s*row/, 'F7: .wb-promote-kind-option must use flex-row');
  assert.doesNotMatch(promoteOptionBody, /\bflex-col\b|flex-direction:\s*column/, 'F7: .wb-promote-kind-option must not use flex-col');
  assert.match(promoteOptionBody, /\bitems-start\b|align-items:\s*flex-start/, 'F7: .wb-promote-kind-option must top-align radio and text');
  assert.match(promoteOptionBody, /\btext-left\b|text-align:\s*left/, 'F7: .wb-promote-kind-option must left-align text');

  const promoteRadioBody = findCssRuleBodies(css, ".wb-promote-kind-option input[type='radio']").join('\n');
  assert.match(promoteRadioBody, /\bshrink-0\b|flex-shrink:\s*0/, 'F7: radio input must not shrink');
  const promoteSpanBody = findCssRuleBodies(css, '.wb-promote-kind-option > span').join('\n');
  assert.match(promoteSpanBody, /\bflex-col\b|flex-direction:\s*column/, 'F7: label span must stack title and description vertically');
  const promoteStrongBody = findCssRuleBodies(css, '.wb-promote-kind-option strong').join('\n');
  const promoteSmallBody = findCssRuleBodies(css, '.wb-promote-kind-option small').join('\n');
  assert.match(promoteStrongBody, /\bblock\b|display:\s*block/, 'F7: option strong title must be block');
  assert.match(promoteSmallBody, /\bblock\b|display:\s*block/, 'F7: option small description must be block');

  // 4. Semantic tokens only (zero hardcoded raw hex colors in added panel/toast/F7 rules)
  const tokenCheckedSelectors = [
    '.wb-work-mini-btn',
    '.wb-spec-handoff-panel',
    '.wb-spec-workflow-panel',
    '.wb-spec-block-card',
    '.wb-spec-ready-card',
    '.wb-spec-input',
    '.wb-spec-textarea',
    '.wb-handoff-panel',
    '.wb-wait-what-box',
    '.wb-promote-kind-option',
    '.wb-promote-kind-option.is-selected',
    '.wb-toasts',
    '.wb-toast-undo-btn',
  ];
  for (const sel of tokenCheckedSelectors) {
    const body = findCssRuleBodies(css, sel).join('\n');
    assert.ok(body.length > 0, `Expected CSS block for ${sel}`);
    assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}\b/, `${sel} must use semantic design tokens, not raw hex colors`);
  }
});
