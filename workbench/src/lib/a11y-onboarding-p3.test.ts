import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  getDeepActiveElement,
  handleManualTablistKeyDown,
  hasOpenModalDialog,
  isEditableElement,
  isImeComposing,
  preferredScrollBehavior,
  resolveTablistArrowTarget,
} from './a11y.ts';
import { createComposerInteractionEngine } from './composer-interaction-engine.ts';
import { buildGuidedTutorialGraph, GUIDED_TUTORIAL_STEPS } from './guided-tutorial.ts';
import { validateNodeTitle } from '../../../packages/workbench-protocols/src/canvas-title-contract.mjs';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));
const workbenchSrcDir = join(resolveDir, '..');
const workbenchRootDir = join(workbenchSrcDir, '..');

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if ((entry.endsWith('.ts') || entry.endsWith('.tsx')) && !entry.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

interface P3Harness {
  runShortcutChecks: () => {
    canvasQuickSearchDispatched: number;
    canvasRouteAfterK: string;
    sessionFocusCalls: number;
    sessionRouteAfterK: string;
    auxFocusCalls: number;
    auxRouteAfterK: string;
    ledgerFocusCalls: number;
    ledgerRouteAfterK: string;
    cmd2BlockedInShadowInput: boolean;
    cmd2RouteAfterShadowInput: string;
    cmd1BlockedInTextarea: boolean;
    cmdKBlockedByModalDialog: boolean;
    cmd1BlockedByModalDialog: boolean;
  };
  renderAppA11yStates: () => {
    canvasHtml: string;
    canvasEnHtml: string;
    sessionHtml: string;
    auxHtml: string;
    ledgerHtml: string;
    singleLedgerHtml: string;
    staleSingleLedgerHtml: string;
    tutorialHtml: string;
    tutorialEnHtml: string;
    readOnlyShareHtml: string;
  };
  renderStepperStep: (step: number) => string;
  renderEmptyAndPopulatedCanvas: () => {
    emptyHtml: string;
    populatedHtml: string;
    tipsHtml: string;
  };
  renderSettingsLocaleAndCorpus: () => {
    zhHtml: string;
    enHtml: string;
  };
  renderRunningThoughtCard: () => string;
  renderDrawerAndStageTabs: () => {
    drawerHtml: string;
    stageHtml: string;
  };
  renderTopChromeEnStates: () => {
    headerAttentionAndRunningEnHtml: string;
    headerAttentionOnlyEnHtml: string;
    headerOneAgentRunningEnHtml: string;
    headerTwoAgentsRunningEnHtml: string;
    errorBannerEnHtml: string;
    saveErrorBannerEnHtml: string;
    saveErrorSharedConflictEnHtml: string;
    syncErrorBannerEnHtml: string;
    degradedPackBannerEnHtml: string;
    loadingEnHtml: string;
    titlePillUnlockedEnHtml: string;
    titlePillLockedEnHtml: string;
    titlePillReadOnlyEnHtml: string;
    sessionCollapsedEnHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = loadTsxHarness<P3Harness>({
  resolveDir,
  sourcefile: 'p3-a11y-onboarding-harness.tsx',
  portalInline: true,
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ReactFlowProvider } from '@xyflow/react';
    import { WorkbenchApp, DesktopStatusBanner, handleWorkbenchGlobalShortcut } from '../App.tsx';
    import { CanvasRoute } from '../canvas/CanvasRoute.tsx';
    import { CanvasTitlePill } from '../canvas/CanvasTitlePill.tsx';
    import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
    import { EmptyCanvasTipsCarousel } from '../canvas/EmptyCanvasTipsCarousel.tsx';
    import { GuidedTutorialStepper } from '../canvas/GuidedTutorialStepper.tsx';
    import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
    import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
    import { WorkspaceReportStage } from '../session/WorkspaceReportStage.tsx';
    import { useWorkbench, resetWorkbenchStore } from '../store.ts';
    import { executionKey, useCanvasExecutions } from './canvas-turn/index.ts';
    import { emptyHistory } from './history.ts';
    import { sidebarBridge } from './sidebar-bridge.ts';
    import {
      clearDomainExtensions,
      registerDomainExtension,
    } from './domain-extensions.ts';

    function makeNode(id, overrides = {}) {
      return {
        id,
        position: { x: 40, y: 40 },
        data: {
          kind: 'thought',
          question: '测试问题',
          response: '测试回答',
          summary: '测试摘要',
          topic: '',
          branchContext: '',
          instruction: '',
          linkTitle: '',
          linkUrl: '',
          attachmentNames: [],
          tokenCount: 64,
          highlightCount: 0,
          highlights: [],
          isRoot: true,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          importSource: false,
          frameColor: 'neutral',
          frameCarry: true,
          evidence: null,
          evidenceSummary: '',
          createdAt: '2026-01-01T00:00:00Z',
          modifiedAt: '2026-01-01T00:00:00Z',
          ...overrides,
        },
      };
    }

    function withWorkbenchSsrState(patch, fn) {
      useWorkbench.setState(patch);
      const init = useWorkbench.getInitialState();
      const prev = {};
      for (const key of Object.keys(patch)) {
        prev[key] = init[key];
      }
      Object.assign(init, patch);
      try {
        return fn();
      } finally {
        Object.assign(init, prev);
      }
    }

    function withMinimalBrowser(fn) {
      const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
      const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
      const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      const store = new Map();
      const storage = {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
        key: (i) => [...store.keys()][i] ?? null,
        get length() { return store.size; },
      };
      const dispatched = [];
      const mockDoc = {
        title: '',
        body: {},
        documentElement: { setAttribute: () => {} },
        activeElement: null,
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: () => null,
      };
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
      Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          localStorage: storage,
          location: { href: 'http://localhost:3080/', search: '' },
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: (ev) => { dispatched.push(ev?.type ?? String(ev)); return true; },
          matchMedia: () => ({ matches: false }),
        },
      });
      try {
        return fn({ dispatched, mockDoc });
      } finally {
        if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
        else Reflect.deleteProperty(globalThis, 'window');
        if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
        else Reflect.deleteProperty(globalThis, 'document');
        if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
        else Reflect.deleteProperty(globalThis, 'localStorage');
      }
    }

    export function runShortcutChecks() {
      return withMinimalBrowser(({ dispatched, mockDoc }) => {
        let sidebarFocusCalls = 0;
        const off = sidebarBridge.subscribeSidebarSearchFocus(() => {
          sidebarFocusCalls += 1;
        });
        try {
          useWorkbench.setState({ ready: true, readOnly: false, route: 'canvas' });
          handleWorkbenchGlobalShortcut({
            key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
            preventDefault() {},
          });
          const canvasQuickSearchDispatched = dispatched.filter((t) => t === 'wb-open-quick-search').length;
          const canvasRouteAfterK = useWorkbench.getState().route;

          useWorkbench.setState({ route: 'session' });
          const beforeSession = sidebarFocusCalls;
          handleWorkbenchGlobalShortcut({
            key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
            preventDefault() {},
          });
          const sessionFocusCalls = sidebarFocusCalls - beforeSession;
          const sessionRouteAfterK = useWorkbench.getState().route;

          useWorkbench.setState({ route: 'aux' });
          const beforeAux = sidebarFocusCalls;
          handleWorkbenchGlobalShortcut({
            key: 'k', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false,
            preventDefault() {},
          });
          const auxFocusCalls = sidebarFocusCalls - beforeAux;
          const auxRouteAfterK = useWorkbench.getState().route;

          useWorkbench.setState({ route: 'demo-pack:ledger-a' });
          const beforeLedger = sidebarFocusCalls;
          handleWorkbenchGlobalShortcut({
            key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
            preventDefault() {},
          });
          const ledgerFocusCalls = sidebarFocusCalls - beforeLedger;
          const ledgerRouteAfterK = useWorkbench.getState().route;

          // ShadowRoot nested <input> suppresses Cmd+2
          useWorkbench.setState({ route: 'canvas', readOnly: false });
          const innerInput = { tagName: 'INPUT', isContentEditable: false };
          const shadowHost = { tagName: 'DIV', shadowRoot: { activeElement: innerInput } };
          mockDoc.activeElement = shadowHost;
          let cmd2Prevented = false;
          const cmd2HandledInShadow = handleWorkbenchGlobalShortcut({
            key: '2', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
            preventDefault() { cmd2Prevented = true; },
          });
          const cmd2RouteAfterShadowInput = useWorkbench.getState().route;

          // Textarea target suppresses Cmd+1
          mockDoc.activeElement = null;
          useWorkbench.setState({ route: 'session' });
          const cmd1HandledInTextarea = handleWorkbenchGlobalShortcut({
            key: '1', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
            target: { tagName: 'TEXTAREA' },
            preventDefault() {},
          });

          // Open modal <dialog open> suppresses Cmd+K and Cmd+1
          const openDialog = { tagName: 'DIALOG', open: true };
          const modalRoot = {
            activeElement: null,
            querySelector: (sel) => (sel === 'dialog[open]' ? openDialog : null),
          };
          useWorkbench.setState({ route: 'canvas' });
          const cmdKWithModal = handleWorkbenchGlobalShortcut(
            {
              key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
              preventDefault() {},
            },
            { root: modalRoot },
          );
          const cmd1WithModal = handleWorkbenchGlobalShortcut(
            {
              key: '1', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
              preventDefault() {},
            },
            { root: modalRoot },
          );

          return {
            canvasQuickSearchDispatched,
            canvasRouteAfterK,
            sessionFocusCalls,
            sessionRouteAfterK,
            auxFocusCalls,
            auxRouteAfterK,
            ledgerFocusCalls,
            ledgerRouteAfterK,
            cmd2BlockedInShadowInput: !cmd2HandledInShadow && !cmd2Prevented,
            cmd2RouteAfterShadowInput,
            cmd1BlockedInTextarea: !cmd1HandledInTextarea,
            cmdKBlockedByModalDialog: !cmdKWithModal,
            cmd1BlockedByModalDialog: !cmd1WithModal,
          };
        } finally {
          off();
          resetWorkbenchStore();
        }
      });
    }

    export function renderAppA11yStates() {
      return withMinimalBrowser(() => {
        clearDomainExtensions();
        registerDomainExtension({
          id: 'demo-pack',
          name: 'Demo Pack',
          ledgerRoutes: [
            { id: 'demo-pack:ledger-a', labelZh: '扩展面板甲', labelEn: 'Panel A', isolatedPanelUrl: '/panel-a.html', readOnlyAllowed: true },
            { id: 'demo-pack:ledger-b', labelZh: '扩展面板乙', labelEn: 'Panel B', isolatedPanelUrl: '/panel-b.html', readOnlyAllowed: true },
          ],
        });
        try {
          const base = {
            ready: true,
            error: null,
            projectRecovery: null,
            source: 'project',
            projectId: 'p-a11y',
            projectName: '可访问性画布',
            readOnly: false,
            tutorialActive: false,
            recordPresentation: false,
            locale: 'zh',
            nodes: [],
            edges: [],
            history: emptyHistory(),
          };
          const canvasHtml = withWorkbenchSsrState({ ...base, route: 'canvas' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const canvasEnHtml = withWorkbenchSsrState({ ...base, route: 'canvas', locale: 'en' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const sessionHtml = withWorkbenchSsrState({ ...base, route: 'session' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const auxHtml = withWorkbenchSsrState({ ...base, route: 'aux' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const ledgerHtml = withWorkbenchSsrState({ ...base, route: 'demo-pack:ledger-a' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const tutorialHtml = withWorkbenchSsrState(
            { ...base, route: 'canvas', source: 'corpus', corpusId: 'guided-tutorial', projectName: null, tutorialActive: true, readOnly: true },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const tutorialEnHtml = withWorkbenchSsrState(
            { ...base, route: 'canvas', source: 'corpus', corpusId: 'guided-tutorial', projectName: null, tutorialActive: true, readOnly: true, locale: 'en' },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          clearDomainExtensions();
          const readOnlyShareHtml = withWorkbenchSsrState(
            { ...base, route: 'canvas', source: 'share', projectName: null, tutorialActive: false, readOnly: true },
            () => renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          registerDomainExtension({
            id: 'single-pack',
            name: 'Single Pack',
            ledgerRoutes: [
              { id: 'single-pack:only', labelZh: '单扩展面板', labelEn: 'Single Panel', isolatedPanelUrl: '/panel-only.html', readOnlyAllowed: true },
            ],
          });
          const singleLedgerHtml = withWorkbenchSsrState({ ...base, route: 'single-pack:only' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          const staleSingleLedgerHtml = withWorkbenchSsrState({ ...base, route: 'single-pack:missing' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          return {
            canvasHtml,
            canvasEnHtml,
            sessionHtml,
            auxHtml,
            ledgerHtml,
            singleLedgerHtml,
            staleSingleLedgerHtml,
            tutorialHtml,
            tutorialEnHtml,
            readOnlyShareHtml,
          };
        } finally {
          clearDomainExtensions();
          resetWorkbenchStore();
        }
      });
    }

    export function renderStepperStep(step) {
      return renderToStaticMarkup(
        React.createElement(GuidedTutorialStepper, {
          tutorialActive: true,
          tutorialStep: step,
          onSetStep: () => {},
          onExit: () => {},
        }),
      );
    }

    export function renderEmptyAndPopulatedCanvas() {
      return withMinimalBrowser(() => {
        const base = {
          ready: true,
          source: 'project',
          projectId: 'p-empty-test',
          projectName: '空白画布测试',
          recordPresentation: false,
          readOnly: false,
          locale: 'zh',
          viewport: { x: 0, y: 0, zoom: 1 },
          edges: [],
          history: emptyHistory(),
        };
        const emptyHtml = withWorkbenchSsrState({ ...base, nodes: [] }, () =>
          renderToStaticMarkup(React.createElement(CanvasRoute)),
        );
        const populatedHtml = withWorkbenchSsrState({ ...base, nodes: [makeNode('n-1')] }, () =>
          renderToStaticMarkup(React.createElement(CanvasRoute)),
        );
        const tipsHtml = renderToStaticMarkup(
          React.createElement(EmptyCanvasTipsCarousel, {
            activeIndex: 0,
            onDraftTip: () => {},
          }),
        );
        resetWorkbenchStore();
        return { emptyHtml, populatedHtml, tipsHtml };
      });
    }

    export function renderSettingsLocaleAndCorpus() {
      return withMinimalBrowser(() => {
        const base = {
          ready: true,
          source: 'corpus',
          projectId: null,
          projectName: null,
          tutorialActive: false,
          nodes: [],
          edges: [],
          history: emptyHistory(),
        };
        const zhHtml = withWorkbenchSsrState({ ...base, locale: 'zh' }, () =>
          renderToStaticMarkup(React.createElement(SettingsRoute)),
        );
        const enHtml = withWorkbenchSsrState({ ...base, locale: 'en' }, () =>
          renderToStaticMarkup(React.createElement(SettingsRoute)),
        );
        resetWorkbenchStore();
        return { zhHtml, enHtml };
      });
    }

    export function renderRunningThoughtCard() {
      return withMinimalBrowser(() => {
        const node = makeNode('n-run', {
          dshTurnState: 'running',
          dshSessionId: 'sess-run-1',
          summary: '正在推理…',
        });
        const html = withWorkbenchSsrState({
          ready: true,
          source: 'project',
          projectId: 'p-run',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          nodes: [node],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(ThoughtNodeCard, {
              id: node.id,
              data: node.data,
              selected: true,
              type: 'workbench',
              dragging: false,
              zIndex: 0,
              isConnectable: true,
              positionAbsoluteX: 0,
              positionAbsoluteY: 0,
            }),
          ),
        ));
        resetWorkbenchStore();
        return html;
      });
    }

    export function renderDrawerAndStageTabs() {
      return withMinimalBrowser(() => {
        const node = makeNode('n-drawer', {
          dshTurnState: 'completed',
          dshSessionId: 'sess-d1',
          sessionQaRounds: [{ id: 'qa-1', round: 1, prompt: 'Q?', answers: [] }],
        });
        const drawerHtml = withWorkbenchSsrState({
          ready: true,
          source: 'project',
          projectId: 'p-drawer',
          nodes: [node],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(
          React.createElement(CanvasRightDrawer, {
            node,
            onClose: () => {},
          }),
        ));
        const stageHtml = withWorkbenchSsrState({
          ready: true,
          source: 'project',
          projectId: 'p-stage',
          locale: 'zh',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(
          React.createElement(WorkspaceReportStage, {
            workspaceId: 'ws-test',
            locale: 'zh',
            onSendCardToCanvas: () => {},
          }),
        ));
        resetWorkbenchStore();
        return { drawerHtml, stageHtml };
      });
    }

    export function renderTopChromeEnStates() {
      return withMinimalBrowser(() => {
        const renderWithViews = (views) => {
          const prevViews = useCanvasExecutions.getState().views;
          const execInit = useCanvasExecutions.getInitialState();
          const prevInitViews = execInit.views;
          useCanvasExecutions.setState({ views });
          execInit.views = views;
          try {
            return withWorkbenchSsrState({
              ready: true,
              error: null,
              saveError: null,
              syncError: null,
              projectRecovery: null,
              route: 'canvas',
              source: 'project',
              projectId: 'p-en-top',
              projectName: 'English Top Bar Canvas',
              readOnly: false,
              tutorialActive: false,
              presentation: false,
              locale: 'en',
              nodes: [],
              edges: [],
              history: emptyHistory(),
            }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));
          } finally {
            execInit.views = prevInitViews;
            useCanvasExecutions.setState({ views: prevViews });
          }
        };

        const headerAttentionAndRunningEnHtml = renderWithViews({
          [executionKey('p-en-top', 'n1')]: {
            orphaned: false,
            execution: { projectId: 'p-en-top', nodeId: 'n1', observation: 'running', delivery: 'submitted' },
            host: { running: true, interaction: { answerable: true } },
          },
          [executionKey('p-en-top', 'n2')]: {
            orphaned: false,
            execution: { projectId: 'p-en-top', nodeId: 'n2', observation: 'running', delivery: 'submitted' },
            host: { running: true },
          },
        });
        const headerAttentionOnlyEnHtml = renderWithViews({
          [executionKey('p-en-top', 'n1')]: {
            orphaned: false,
            execution: { projectId: 'p-en-top', nodeId: 'n1', observation: 'idle', delivery: 'submitted' },
            host: { running: false, interaction: { answerable: true } },
          },
        });
        const headerOneAgentRunningEnHtml = renderWithViews({
          [executionKey('p-en-top', 'n1')]: {
            orphaned: false,
            execution: { projectId: 'p-en-top', nodeId: 'n1', observation: 'running', delivery: 'submitted' },
            host: { running: true },
          },
        });
        const headerTwoAgentsRunningEnHtml = renderWithViews({
          [executionKey('p-en-top', 'n1')]: {
            orphaned: false,
            execution: { projectId: 'p-en-top', nodeId: 'n1', observation: 'running', delivery: 'submitted' },
            host: { running: true },
          },
          [executionKey('p-en-top', 'n2')]: {
            orphaned: false,
            execution: { projectId: 'p-en-top', nodeId: 'n2', observation: 'running', delivery: 'submitted' },
            host: { running: true },
          },
        });

        const errorBannerEnHtml = withWorkbenchSsrState({
          ready: true,
          error: 'Corrupted JSON',
          saveError: null,
          projectRecovery: null,
          route: 'canvas',
          source: 'project',
          projectId: 'p-en-top',
          projectName: 'English Top Bar Canvas',
          locale: 'en',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));

        const saveErrorBannerEnHtml = withWorkbenchSsrState({
          ready: true,
          error: null,
          saveError: 'Disk full',
          syncError: null,
          projectRecovery: null,
          route: 'canvas',
          source: 'project',
          projectId: 'p-en-top',
          projectName: 'English Top Bar Canvas',
          locale: 'en',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));

        const saveErrorSharedConflictEnHtml = withWorkbenchSsrState({
          ready: true,
          error: null,
          saveError: '其他人修改了同一处内容；你的未保存改动仍保留，请下载副本后读取共享版本',
          syncError: null,
          projectRecovery: null,
          route: 'canvas',
          source: 'project',
          projectId: 'p-en-top',
          projectName: 'English Top Bar Canvas',
          locale: 'en',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));

        const syncErrorBannerEnHtml = withWorkbenchSsrState({
          ready: true,
          error: null,
          saveError: null,
          syncError: '共享画布连接中断；当前内容保留，恢复后继续同步',
          projectRecovery: null,
          route: 'canvas',
          source: 'project',
          projectId: 'p-en-top',
          projectName: 'English Top Bar Canvas',
          locale: 'en',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));

        const degradedPackBannerEnHtml = renderToStaticMarkup(
          React.createElement(DesktopStatusBanner, {
            locale: 'en',
            degradedPacksOverride: [{ packId: 'demo-pack', label: 'data_missing' }],
          }),
        );

        const loadingEnHtml = withWorkbenchSsrState({
          ready: false,
          error: null,
          saveError: null,
          projectRecovery: null,
          route: 'canvas',
          source: null,
          projectId: null,
          projectName: null,
          locale: 'en',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));

        const titlePillUnlockedEnHtml = withWorkbenchSsrState({
          source: 'project',
          projectId: 'p-en-top',
          projectName: 'Salt Tolerance Study',
          projectTitleLocked: false,
          readOnly: false,
          tutorialActive: false,
          recordPresentation: false,
          projectRecovery: null,
          switchingProject: false,
          locale: 'en',
        }, () => renderToStaticMarkup(React.createElement(CanvasTitlePill, { currentTitle: 'Salt Tolerance Study' })));

        const titlePillLockedEnHtml = withWorkbenchSsrState({
          source: 'project',
          projectId: 'p-en-top',
          projectName: 'Salt Tolerance Study',
          projectTitleLocked: true,
          readOnly: false,
          tutorialActive: false,
          recordPresentation: false,
          projectRecovery: null,
          switchingProject: false,
          locale: 'en',
        }, () => renderToStaticMarkup(React.createElement(CanvasTitlePill, { currentTitle: 'Salt Tolerance Study' })));

        const titlePillReadOnlyEnHtml = withWorkbenchSsrState({
          source: 'share',
          projectId: null,
          projectName: null,
          readOnly: true,
          tutorialActive: false,
          recordPresentation: false,
          projectRecovery: null,
          switchingProject: false,
          locale: 'en',
        }, () => renderToStaticMarkup(React.createElement(CanvasTitlePill, { currentTitle: 'Read-only snapshot' })));

        const sessionCollapsedEnHtml = withWorkbenchSsrState({
          ready: true,
          error: null,
          saveError: null,
          projectRecovery: null,
          route: 'session',
          source: 'project',
          projectId: 'p-en-top',
          projectName: 'English Top Bar Canvas',
          readOnly: false,
          tutorialActive: false,
          presentation: false,
          sidebarCollapsed: true,
          sessionModeWorkspaceId: null,
          locale: 'en',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(WorkbenchApp)));

        resetWorkbenchStore();
        return {
          headerAttentionAndRunningEnHtml,
          headerAttentionOnlyEnHtml,
          headerOneAgentRunningEnHtml,
          headerTwoAgentsRunningEnHtml,
          errorBannerEnHtml,
          saveErrorBannerEnHtml,
          saveErrorSharedConflictEnHtml,
          syncErrorBannerEnHtml,
          degradedPackBannerEnHtml,
          loadingEnHtml,
          titlePillUnlockedEnHtml,
          titlePillLockedEnHtml,
          titlePillReadOnlyEnHtml,
          sessionCollapsedEnHtml,
        };
      });
    }
  `,
}).then((loaded) => {
  disposeHarness = loaded.dispose;
  return loaded.exports;
});

test('#F12: IME composition guard, reduced-motion scroll helper, deep activeElement, and tablist index wrapping', () => {
  assert.equal(isImeComposing({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isImeComposing({ nativeEvent: { isComposing: true, keyCode: 13 } }), true);
  assert.equal(isImeComposing({ keyCode: 229 }), true);
  assert.equal(isImeComposing({ nativeEvent: { isComposing: false, keyCode: 229 } }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 13 }, true), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 13 }), false);

  // ShadowRoot deep activeElement traversal
  const deepTextarea = { tagName: 'TEXTAREA', isContentEditable: false } as unknown as Element;
  const nestedShadow = { tagName: 'DIV', shadowRoot: { activeElement: deepTextarea } } as unknown as Element;
  const outerRoot = { activeElement: nestedShadow };
  const found = getDeepActiveElement(outerRoot);
  assert.equal(found, deepTextarea);
  assert.equal(isEditableElement(found), true);
  assert.equal(isEditableElement({ tagName: 'SELECT' }), true);
  assert.equal(isEditableElement({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableElement({ tagName: 'BUTTON' }), false);

  // Modal dialog detection (root, composedPath, ShadowRoot in path, target, and deep activeElement)
  assert.equal(
    hasOpenModalDialog({ querySelector: (sel) => (sel === 'dialog[open]' ? ({} as Element) : null) }),
    true,
  );
  assert.equal(hasOpenModalDialog({ querySelector: () => null }), false);
  assert.equal(
    hasOpenModalDialog(null, {
      target: null,
      composedPath: () => [{ tagName: 'DIALOG', open: true }],
    }),
    true,
  );
  assert.equal(
    hasOpenModalDialog(null, {
      target: null,
      composedPath: () => [{ tagName: 'DIALOG', open: false }],
    }),
    false,
  );
  assert.equal(
    hasOpenModalDialog(null, {
      target: null,
      composedPath: () => [{
        host: {},
        querySelector: (sel: string) => (sel === 'dialog[open]' ? { open: true } : null),
      }],
    }),
    true,
  );
  assert.equal(
    hasOpenModalDialog(null, {
      target: {
        closest: (sel: string) => (sel === 'dialog[open]' ? { open: true } : null),
      },
    }),
    true,
  );
  assert.equal(
    hasOpenModalDialog({
      querySelector: () => null,
      activeElement: {
        shadowRoot: {
          activeElement: {
            closest: (sel: string) => (sel === 'dialog[open]' ? { open: true } : null),
          },
        },
      } as unknown as Element,
    }),
    true,
  );

  // Tablist roving arrow math with clean wrapping
  assert.equal(resolveTablistArrowTarget('ArrowRight', 2, 3), 0);
  assert.equal(resolveTablistArrowTarget('ArrowLeft', 0, 3), 2);
  assert.equal(resolveTablistArrowTarget('Home', 2, 3), 0);
  assert.equal(resolveTablistArrowTarget('End', 0, 3), 2);
  assert.equal(resolveTablistArrowTarget('Enter', 0, 3), null);

  // Reduced-motion scrollIntoView preference
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { matchMedia: (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) },
    });
    assert.equal(preferredScrollBehavior(), 'auto');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { matchMedia: () => ({ matches: false }) },
    });
    assert.equal(preferredScrollBehavior(), 'smooth');
  } finally {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('#F12: route-scoped Cmd/Ctrl+K and input/modal-guarded Cmd/Ctrl+1/2', async () => {
  const harness = await harnessPromise;
  const res = harness.runShortcutChecks();

  assert.equal(res.canvasQuickSearchDispatched, 1);
  assert.equal(res.canvasRouteAfterK, 'canvas');

  // Non-canvas routes stay on current route and focus left sidebar search
  assert.equal(res.sessionFocusCalls, 1);
  assert.equal(res.sessionRouteAfterK, 'session');
  assert.equal(res.auxFocusCalls, 1);
  assert.equal(res.auxRouteAfterK, 'aux');
  assert.equal(res.ledgerFocusCalls, 1);
  assert.equal(res.ledgerRouteAfterK, 'demo-pack:ledger-a');

  // Editable fields (including inside ShadowRoot) block Cmd/Ctrl+1/2
  assert.equal(res.cmd2BlockedInShadowInput, true);
  assert.equal(res.cmd2RouteAfterShadowInput, 'canvas');
  assert.equal(res.cmd1BlockedInTextarea, true);

  // Open <dialog open> blocks Cmd/Ctrl+K and Cmd/Ctrl+1
  assert.equal(res.cmdKBlockedByModalDialog, true);
  assert.equal(res.cmd1BlockedByModalDialog, true);
});

test('#F12: <main tabIndex=-1>, valid aria-labelledby on every route including ledger, tutorial, and single-tab read-only', async () => {
  const harness = await harnessPromise;
  const {
    canvasHtml,
    sessionHtml,
    auxHtml,
    ledgerHtml,
    singleLedgerHtml,
    staleSingleLedgerHtml,
    tutorialHtml,
    tutorialEnHtml,
    readOnlyShareHtml,
  } = harness.renderAppA11yStates();

  for (const [name, html] of [
    ['canvas', canvasHtml],
    ['session', sessionHtml],
    ['aux', auxHtml],
    ['ledger', ledgerHtml],
    ['singleLedger', singleLedgerHtml],
    ['staleSingleLedger', staleSingleLedgerHtml],
    ['tutorialZh', tutorialHtml],
    ['tutorialEn', tutorialEnHtml],
    ['readOnlyShare', readOnlyShareHtml],
  ] as const) {
    const mainTag = html.match(/<main\b[^>]*>/)?.[0] ?? '';
    assert.ok(mainTag.length > 0, `${name}: expected <main> tag`);
    assert.match(mainTag, /\btabindex="-1"/, `${name}: <main> must use tabIndex=-1`);
    assert.doesNotMatch(mainTag, /\btabindex="0"/, `${name}: <main> must not pollute Tab order with tabIndex=0`);

    const labelledBy = mainTag.match(/\baria-labelledby="([^"]+)"/)?.[1];
    if (labelledBy) {
      assert.ok(
        html.includes(`id="${labelledBy}"`),
        `${name}: aria-labelledby="${labelledBy}" must point to an actually rendered element ID`,
      );
    } else {
      assert.match(mainTag, /\baria-label="[^"]+"/, `${name}: <main> without aria-labelledby must have aria-label`);
    }
  }

  // Ledger subnav has role="tablist", role="tab", aria-selected, and roving tabIndex
  const subnav = ledgerHtml.match(/<nav[^>]*data-workbench-ledger-subnav=""[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';
  assert.match(subnav, /role="tablist"/);
  assert.match(subnav, /id="wb-route-ledger-tab-0"[^>]*role="tab"[^>]*aria-selected="true"[^>]*tabindex="0"/);
  assert.match(subnav, /id="wb-route-ledger-tab-1"[^>]*role="tab"[^>]*aria-selected="false"[^>]*tabindex="-1"/);

  // Drawer & WorkspaceReportStage tablists also expose roving tabIndex
  const { drawerHtml, stageHtml } = harness.renderDrawerAndStageTabs();
  assert.match(drawerHtml, /data-drawer-tab="content"[^>]*tabindex="0"|tabindex="0"[^>]*data-drawer-tab="content"/);
  assert.match(drawerHtml, /data-drawer-tab="qa"[^>]*tabindex="-1"|tabindex="-1"[^>]*data-drawer-tab="qa"/);
  assert.match(stageHtml, /role="tab"[^>]*aria-selected="true"[^>]*tabindex="0"/);
  assert.match(stageHtml, /role="tab"[^>]*aria-selected="false"[^>]*tabindex="-1"/);
});

test('#F12: target sizes >= 24x24px, zero hardcoded smooth scrollIntoView, and IME guards on Enter inputs', async () => {
  const harness = await harnessPromise;
  const { tipsHtml } = harness.renderEmptyAndPopulatedCanvas();

  // Pagination dots in EmptyCanvasTipsCarousel must be >= 24x24px (h-6 w-6), not h-5 w-5
  assert.match(tipsHtml, /data-empty-tip-dot="0"[^>]*class="[^"]*\bh-6\b[^"]*\bw-6\b/);
  assert.doesNotMatch(tipsHtml, /data-empty-tip-dot="0"[^>]*class="[^"]*\bh-5\b/);

  // Canvas running Cancel/Stop button must use .wb-dsh-cancel-btn (>= 24x24px) with zero inline height: 22
  const runningHtml = harness.renderRunningThoughtCard();
  assert.match(runningHtml, /wb-dsh-cancel-btn/);
  assert.doesNotMatch(runningHtml, /data-dsh-cancel-btn=""[^>]*height:\s*22px/);

  const css = readFileSync(join(workbenchSrcDir, 'styles/workbench.css'), 'utf8');
  assert.match(css, /\.wb-dsh-cancel-btn\s*\{[^}]*min-h-6[^}]*min-w-6/);

  // Zero hardcoded scrollIntoView({ behavior: 'smooth' }) across workbench/src
  const tsFiles = collectTsFiles(workbenchSrcDir);
  const hardcodedSmooth: string[] = [];
  for (const file of tsFiles) {
    const src = readFileSync(file, 'utf8');
    if (/scrollIntoView\??\.\(\s*\{[^}]*behavior:\s*['"]smooth['"]/.test(src)) {
      hardcodedSmooth.push(file);
    }
  }
  assert.deepEqual(hardcodedSmooth, [], `Hardcoded smooth scrollIntoView found in: ${hardcodedSmooth.join(', ')}`);

  // Key Enter-submit input files & unified dual-mode composer engine import/call isImeComposing
  for (const rel of [
    'components/LocalRedactionGatePreview.tsx',
    'session/SessionChatPane.tsx',
    'canvas/NodeContextMenuPanels.tsx',
    'lib/composer-interaction-engine.ts',
    'canvas/CanvasQuickSearch.tsx',
    'canvas/nodes/FrameNodeCard.tsx',
    'canvas/nodes/ParadigmNodeCard.tsx',
    'canvas/WaitWhatInlineBox.tsx',
  ]) {
    const src = readFileSync(join(workbenchSrcDir, rel), 'utf8');
    assert.match(src, /isImeComposing\(/, `${rel} must guard Enter submit with isImeComposing()`);
  }

  // Behavioral verification: unified composer engine blocks Enter submit under IME composition and Safari keyCode 229
  const imeEngine = createComposerInteractionEngine({
    initialContext: {
      draftText: '正在输入中文',
      locked: false,
      activePreset: 'standard',
      domainModes: [],
    },
    lookup: {
      resolveWorkspaceCwd: () => null,
      loadSkills: async () => ({ skills: [], workspaceSignals: [], status: 'ok' }),
      searchWorkspaceFiles: async () => ({ ok: true, workspaceId: 'ws', query: '', items: [], truncated: false }),
    },
  });
  let imePrevented = false;
  assert.deepEqual(
    imeEngine.handleKeyDown({
      key: 'Enter',
      isComposing: true,
      preventDefault: () => { imePrevented = true; },
      stopPropagation: () => {},
    }),
    { action: 'none' },
  );
  assert.equal(imePrevented, false);
  assert.deepEqual(
    imeEngine.handleKeyDown({
      key: 'Enter',
      keyCode: 229,
      preventDefault: () => { imePrevented = true; },
      stopPropagation: () => {},
    }),
    { action: 'none' },
  );
  assert.equal(imePrevented, false);
  imeEngine.dispose();
});

test('#F13: guided tutorial removes raw harness model path, avoids mid-word title slicing, hides redundant header trigger, and promotes final-step primary CTA', async () => {
  const graph = buildGuidedTutorialGraph();
  const serialized = JSON.stringify(graph);

  // Zero raw internal harness model paths in tutorial graph
  assert.equal(serialized.includes('harness/agent/'), false, 'Tutorial graph must not expose raw harness/agent/ paths');

  // Every tutorial thought node has an explicit valid Node Semantic Title with zero mid-word slicing
  const thoughtNodes = graph.nodes.filter((n) => n.data.kind === 'thought');
  assert.ok(thoughtNodes.length >= 6);
  for (const node of thoughtNodes) {
    assert.ok(node.data.displayTitle, `Tutorial thought node ${node.id} must have an explicit displayTitle`);
    const check = validateNodeTitle(node.data.displayTitle!, { language: 'zh' });
    assert.equal(check.ok, true, `Tutorial node ${node.id} title "${node.data.displayTitle}" failed contract: ${check.reasons.join(', ')}`);
  }
  assert.equal(serialized.includes('高并发锁冲"'), false);
  assert.equal(serialized.includes('失效边界与"'), false);

  const harness = await harnessPromise;
  const { canvasHtml, canvasEnHtml, tutorialHtml, tutorialEnHtml, readOnlyShareHtml } = harness.renderAppA11yStates();

  // Normal mode uses compact 28x28 ? icon button with unified data-tooltip & localized aria-label (no text label / native title)
  for (const [localeLabel, html, expectedAria, expectedTip] of [
    ['zh', canvasHtml, '打开教程导览', '教程导览'],
    ['en', canvasEnHtml, 'Open guided tutorial', 'Guided tutorial'],
  ] as const) {
    const helpBtnMatch = html.match(/<button\b[^>]*data-header-tutorial-trigger=""[^>]*>[\s\S]*?<\/button>/);
    assert.ok(helpBtnMatch, `${localeLabel}: expected compact ? tutorial icon button`);
    const helpBtn = helpBtnMatch[0];
    assert.match(helpBtn, /class="[^"]*\bwb-toolbar-icon-btn\b[^"]*\bwb-header-tutorial-btn\b[^"]*"/);
    assert.match(helpBtn, new RegExp(`aria-label="${expectedAria}"`));
    assert.match(helpBtn, new RegExp(`data-tooltip="${expectedTip}"`));
    assert.doesNotMatch(helpBtn, /\btitle=/, `${localeLabel}: ? button must not use native title`);
    assert.match(helpBtn, /<svg\b/, `${localeLabel}: ? button must render help SVG icon`);
    assert.doesNotMatch(helpBtn, />(?:教程|Tutorial)</, `${localeLabel}: ? button must not render wide text label`);
  }

  // Active tutorial hides single-tab segmented switch & ? trigger, and shows explicit top-bar right exit button
  assert.doesNotMatch(tutorialHtml, /data-header-tutorial-trigger=""/, 'Hide redundant top-right ? trigger during active tutorial');
  assert.doesNotMatch(tutorialHtml, /data-workbench-mode-switch=""/, 'Hide degenerate single-tab mode switch during active tutorial');
  assert.doesNotMatch(tutorialHtml, /class="wb-tabs"/, 'Hide single-tab nav container during active tutorial');
  assert.match(tutorialHtml, /data-header-tutorial-exit=""[^>]*>退出教程<\/button>/);
  assert.match(tutorialHtml, /教程导览/);

  assert.doesNotMatch(tutorialEnHtml, /data-header-tutorial-trigger=""/);
  assert.doesNotMatch(tutorialEnHtml, /data-workbench-mode-switch=""/);
  assert.match(tutorialEnHtml, /data-header-tutorial-exit=""[^>]*>Exit tutorial<\/button>/);

  // Single-tab read-only shared snapshot hides degenerate single-tab segmented switch without rendering tutorial exit button
  assert.doesNotMatch(readOnlyShareHtml, /data-workbench-mode-switch=""/);
  assert.doesNotMatch(readOnlyShareHtml, /class="wb-tabs"/);
  assert.doesNotMatch(readOnlyShareHtml, /data-header-tutorial-exit=""/);
  assert.match(readOnlyShareHtml, /data-header-tutorial-trigger=""/);

  // Non-final step has primary 下一步 and secondary 退出并开始使用
  const step0Html = harness.renderStepperStep(0);
  assert.match(step0Html, /data-tutorial-next=""[^>]*wb-tutorial-btn--primary/);
  assert.match(step0Html, /data-tutorial-exit=""[^>]*wb-tutorial-exit-btn/);

  // Final step hides disabled primary 下一步 and promotes exit/complete as the sole primary CTA
  const lastStepHtml = harness.renderStepperStep(GUIDED_TUTORIAL_STEPS.length - 1);
  assert.doesNotMatch(lastStepHtml, /data-tutorial-next=""/);
  assert.match(lastStepHtml, /data-tutorial-exit=""[^>]*wb-tutorial-btn--primary[^>]*>完成教程</);
  const primaryButtons = lastStepHtml.match(/wb-tutorial-btn--primary/g) ?? [];
  assert.equal(primaryButtons.length, 1, 'Final tutorial step must have exactly one primary CTA');
});

test('#F13: zero 示例图集 drift, empty canvas hides legend & disables lens toggle, and honest English (Beta) label + note', async () => {
  // Zero 示例图集 in workbench/src or workbench/dsh/client.js
  for (const file of [
    join(workbenchSrcDir, 'App.tsx'),
    join(workbenchSrcDir, 'evidence/SettingsRoute.tsx'),
    join(workbenchRootDir, 'dsh/client.js'),
  ]) {
    const src = readFileSync(file, 'utf8');
    assert.equal(src.includes('示例图集'), false, `Found deprecated "示例图集" in ${file}`);
  }

  const harness = await harnessPromise;
  const { emptyHtml, populatedHtml } = harness.renderEmptyAndPopulatedCanvas();

  // Blank canvas hides 4-item work-item legend and disables 前沿聚光 with clear tooltip
  assert.doesNotMatch(emptyHtml, /data-canvas-legend=""/);
  const emptyLensTag = emptyHtml.match(/<button[^>]*data-canvas-lens-toggle=""[^>]*>/)?.[0] ?? '';
  assert.ok(emptyLensTag.length > 0);
  assert.match(emptyLensTag, /\bdisabled=""/);
  assert.match(emptyLensTag, /data-tooltip="[^"]*添加节点后可用/);

  // Non-empty canvas restores legend and enables 前沿聚光
  assert.match(populatedHtml, /data-canvas-legend=""/);
  const popLensTag = populatedHtml.match(/<button[^>]*data-canvas-lens-toggle=""[^>]*>/)?.[0] ?? '';
  assert.ok(popLensTag.length > 0);
  assert.doesNotMatch(popLensTag, /\bdisabled=""/);

  // SettingsRoute honest English (Beta) label, bilingual helper note, and 默认画布 corpus label
  const { zhHtml, enHtml } = harness.renderSettingsLocaleAndCorpus();
  for (const html of [zhHtml, enHtml]) {
    assert.doesNotMatch(html, /示例图集/);
    assert.match(html, /默认画布/);
    assert.match(html, /<option value="en"[^>]*>English \(Beta\)<\/option>/);
    assert.match(html, /aria-describedby="wb-locale-beta-note"/);
    assert.match(html, /id="wb-locale-beta-note"[^>]*data-locale-beta-note=""/);
    assert.match(html, /Beta/);
  }
});

test('ADR-0029 T4 i18n: zero CJK leakage in en locale across WorkbenchApp header, agent activity pill, below-header banners, loading state, and CanvasTitlePill', async () => {
  const harness = await harnessPromise;
  const out = harness.renderTopChromeEnStates();

  const extractHeader = (html: string) => html.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';

  const attnRunHeader = extractHeader(out.headerAttentionAndRunningEnHtml);
  assert.match(attnRunHeader, /data-agent-activity-pill=""/);
  assert.match(attnRunHeader, /1 awaiting approval · 1 running/);
  assert.doesNotMatch(attnRunHeader, /[\u4e00-\u9fff]/, 'en header with attention+running agent pill must not leak CJK');

  const attnOnlyHeader = extractHeader(out.headerAttentionOnlyEnHtml);
  assert.match(attnOnlyHeader, /1 awaiting approval/);
  assert.doesNotMatch(attnOnlyHeader, /[\u4e00-\u9fff]/, 'en header with attention-only agent pill must not leak CJK');

  const oneRunningHeader = extractHeader(out.headerOneAgentRunningEnHtml);
  assert.match(oneRunningHeader, /1 agent running/);
  assert.doesNotMatch(oneRunningHeader, /[\u4e00-\u9fff]/);

  const twoRunningHeader = extractHeader(out.headerTwoAgentsRunningEnHtml);
  assert.match(twoRunningHeader, /2 agents running/);
  assert.doesNotMatch(twoRunningHeader, /[\u4e00-\u9fff]/);

  // Below-header banners & loading state in en
  const errorBanner = out.errorBannerEnHtml.match(/<div class="wb-error"[^>]*data-workbench-error=""[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.ok(errorBanner.length > 0);
  assert.match(errorBanner, /Failed to recover local graph/);
  assert.doesNotMatch(errorBanner, /[\u4e00-\u9fff]/, 'en .wb-error banner must not leak CJK');

  const saveBanner = out.saveErrorBannerEnHtml.match(/<div class="wb-warning"[^>]*data-workbench-save-error=""[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.ok(saveBanner.length > 0);
  assert.match(saveBanner, /Save failed: Disk full/);
  assert.doesNotMatch(saveBanner, /[\u4e00-\u9fff]/, 'en .wb-warning save-error banner must not leak CJK');

  const saveConflictBanner = out.saveErrorSharedConflictEnHtml.match(/<div class="wb-warning"[^>]*data-workbench-save-error=""[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.ok(saveConflictBanner.length > 0);
  assert.match(saveConflictBanner, /Save failed:/);
  assert.doesNotMatch(saveConflictBanner, /[\u4e00-\u9fff]/, 'en shared-canvas conflict saveError banner must not leak CJK');

  const syncBanner = out.syncErrorBannerEnHtml.match(/<div class="wb-warning"[^>]*data-shared-canvas-error=""[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.ok(syncBanner.length > 0);
  assert.match(syncBanner, /Shared canvas/i);
  assert.doesNotMatch(syncBanner, /[\u4e00-\u9fff]/, 'en syncError banner must not leak CJK');

  assert.match(out.degradedPackBannerEnHtml, /data-desktop-pack-degraded=""/);
  assert.match(out.degradedPackBannerEnHtml, /degraded/i);
  assert.doesNotMatch(out.degradedPackBannerEnHtml, /[\u4e00-\u9fff]/, 'en DesktopStatusBanner must not leak CJK');

  const loadingDiv = out.loadingEnHtml.match(/<div class="wb-loading"[^>]*data-workbench-loading=""[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.ok(loadingDiv.length > 0);
  assert.match(loadingDiv, /Loading local canvas/);
  assert.doesNotMatch(loadingDiv, /[\u4e00-\u9fff]/, 'en .wb-loading must not leak CJK');

  // CanvasTitlePill states in en: zero CJK and zero native title=
  for (const [label, html] of [
    ['unlocked', out.titlePillUnlockedEnHtml],
    ['locked', out.titlePillLockedEnHtml],
    ['readOnly', out.titlePillReadOnlyEnHtml],
  ] as const) {
    assert.doesNotMatch(html, /[\u4e00-\u9fff]/, `en CanvasTitlePill (${label}) must not leak CJK`);
    assert.doesNotMatch(html, /\stitle=/, `CanvasTitlePill (${label}) must use data-tooltip instead of native title=`);
    assert.match(html, /data-tooltip="/, `CanvasTitlePill (${label}) must expose unified data-tooltip`);
  }

  // Collapsed-sidebar Session Mode header in en: zero CJK, zero native title=, and concise data-tooltip
  const sessionHeaderEn = extractHeader(out.sessionCollapsedEnHtml);
  assert.match(sessionHeaderEn, /All workspaces/);
  assert.doesNotMatch(sessionHeaderEn, /[\u4e00-\u9fff]/, 'en Session Mode header must not leak CJK');
  assert.doesNotMatch(sessionHeaderEn, /\stitle=/, 'Session Mode header must contain zero native title=');
  const sessionChipTip = sessionHeaderEn.match(/data-session-header-workspace-chip=""[^>]*data-tooltip="([^"]+)"/)?.[1] ?? '';
  assert.ok(sessionChipTip.length > 0 && sessionChipTip.length <= 36, `SessionHeaderIdentity tooltip must stay concise, got "${sessionChipTip}"`);

  // Canvas header workspace chip tooltip stays concise, and FeedbackLayer chrome in en leaks zero CJK
  const canvasChipTip = attnRunHeader.match(/data-header-workspace-chip=""[^>]*data-tooltip="([^"]+)"/)?.[1] ?? '';
  assert.ok(canvasChipTip.length > 0 && canvasChipTip.length <= 36, `WorkspaceBindingChip tooltip must stay concise, got "${canvasChipTip}"`);
  assert.doesNotMatch(attnRunHeader, /\stitle=/, 'Canvas Mode header must contain zero native title=');
  const feedbackLayerEn = out.headerAttentionAndRunningEnHtml.match(/<div class="wb-feedback">[\s\S]*?<\/div>\s*<\/div>/)?.[0] ?? '';
  assert.ok(feedbackLayerEn.length > 0, 'expected FeedbackLayer in WorkbenchApp en SSR');
  assert.doesNotMatch(feedbackLayerEn, /[\u4e00-\u9fff]/, 'en FeedbackLayer chrome must not leak CJK');
});

test('ADR-0029 T4 craft & a11y: .wb-tab-kbd >= 4.5:1 contrast across all 3 themes, non-occluding title error, manual subnav tab activation, and reduced-motion dot cue', () => {
  const tokensCss = readFileSync(join(workbenchSrcDir, 'styles/tailwind-tokens.css'), 'utf8');
  const css = readFileSync(join(workbenchSrcDir, 'styles/workbench.css'), 'utf8');
  const appSrc = readFileSync(join(workbenchSrcDir, 'App.tsx'), 'utf8');

  // 1. .wb-tab-kbd must not fade via opacity-70 / opacity-85 and must meet WCAG 2.1 AA >= 4.5:1 across all 3 themes
  const kbdRule = css.match(/\.wb-tab-kbd\s*\{[^}]*\}/)?.[0] ?? '';
  const activeKbdRule = css.match(/\.wb-mode-tab\.is-active\s+\.wb-tab-kbd\s*\{[^}]*\}/)?.[0] ?? '';
  assert.ok(kbdRule.length > 0 && activeKbdRule.length > 0);
  assert.doesNotMatch(kbdRule, /\bopacity-\d+/, '.wb-tab-kbd must not degrade contrast with sub-1 opacity');
  assert.match(kbdRule, /\btext-ink-muted\b/);
  assert.doesNotMatch(activeKbdRule, /\bopacity-\d+/, 'active .wb-tab-kbd must not degrade contrast with sub-1 opacity');
  assert.match(activeKbdRule, /\btext-botanical\b/);

  const readToken = (block: string, varName: string): string => {
    const match = block.match(new RegExp(`${varName}\\s*:\\s*(#[0-9a-fA-F]{3,6})`));
    assert.ok(match, `missing token ${varName}`);
    return match[1];
  };
  const precisionBlock = css.match(/\.wb-shell\[data-theme="precision-dark"\]\s*\{([^}]*)\}/)?.[1] ?? '';
  const commandBlock = css.match(/\.wb-shell\[data-theme="command-dark"\]\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.ok(precisionBlock.length > 0 && commandBlock.length > 0);

  const wcagContrastRatio = (fgHex: string, bgHex: string): number => {
    const parse = (hex: string): [number, number, number] => {
      const clean = hex.replace('#', '');
      const full = clean.length === 3 ? clean.split('').map((c) => `${c}${c}`).join('') : clean;
      return [
        Number.parseInt(full.slice(0, 2), 16) / 255,
        Number.parseInt(full.slice(2, 4), 16) / 255,
        Number.parseInt(full.slice(4, 6), 16) / 255,
      ];
    };
    const lum = ([r, g, b]: [number, number, number]): number => {
      const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const l1 = lum(parse(fgHex));
    const l2 = lum(parse(bgHex));
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  for (const [themeName, block] of [
    ['archival-light', tokensCss],
    ['precision-dark', precisionBlock],
    ['command-dark', commandBlock],
  ] as const) {
    const inactiveRatio = wcagContrastRatio(readToken(block, '--color-ink-muted'), readToken(block, '--color-wash'));
    const activeRatio = wcagContrastRatio(readToken(block, '--color-botanical'), readToken(block, '--color-botanical-tint'));
    assert.ok(inactiveRatio >= 4.5, `${themeName} inactive .wb-tab-kbd contrast ${inactiveRatio.toFixed(2)} < 4.5`);
    assert.ok(activeRatio >= 4.5, `${themeName} active .wb-tab-kbd contrast ${activeRatio.toFixed(2)} < 4.5`);
  }

  // 2. Non-occluding .wb-canvas-title-error stays anchored inside the trailing edge of .wb-canvas-title-editor
  //    and narrow .wb-canvas-title-editor/.wb-canvas-title-input caps never overflow .wb-canvas-title-wrap
  const titleEditorRule = css.match(/\.wb-canvas-title-editor\s*\{[^}]*\}/)?.[0] ?? '';
  const titleInputRule = css.match(/\.wb-canvas-title-input\s*\{[^}]*\}/)?.[0] ?? '';
  const titleErrorRule = css.match(/\.wb-canvas-title-error\s*\{[^}]*\}/)?.[0] ?? '';
  assert.ok(titleEditorRule.length > 0 && titleInputRule.length > 0 && titleErrorRule.length > 0);
  assert.match(titleEditorRule, /\bw-full\b/);
  assert.match(titleEditorRule, /\bmin-w-0\b/);
  assert.match(titleEditorRule, /\bmax-w-full\b/);
  assert.match(titleInputRule, /\bmin-w-0\b/);
  assert.match(titleInputRule, /\bmax-w-full\b/);
  assert.doesNotMatch(titleErrorRule, /top-\[calc\(100%\+/, '.wb-canvas-title-error must not drop below header onto CanvasToolbar');
  assert.doesNotMatch(titleErrorRule, /left-\[calc\(100%\+/, '.wb-canvas-title-error must not jut outside editor over adjacent chips');
  assert.match(titleErrorRule, /\bright-1\.5\b/);
  assert.match(titleErrorRule, /top-1\/2/);
  assert.match(titleErrorRule, /-translate-y-1\/2/);
  assert.match(titleErrorRule, /max-w-\[calc\(100%-12px\)\]/);
  assert.match(titleErrorRule, /\btruncate\b/);
  assert.match(titleErrorRule, /\bpointer-events-none\b/);

  // 3. Manual activation alignment: handleManualTablistKeyDown moves focus only on Arrow/Home/End without activating on Enter/Space,
  //    and BOTH navigatePrimaryTabs and navigateLedgerSubnavTabs in App.tsx use manual activation without calling setRoute on arrowing
  const focused: string[] = [];
  const scrolled: string[] = [];
  let prevented = 0;
  const mockButtons = new Map<string, { focus: () => void; scrollIntoView: () => void }>([
    ['[data-workbench-route-tab="ext-a"]', { focus: () => focused.push('ext-a'), scrollIntoView: () => scrolled.push('ext-a') }],
    ['[data-workbench-route-tab="ext-b"]', { focus: () => focused.push('ext-b'), scrollIntoView: () => scrolled.push('ext-b') }],
    ['[data-workbench-route-tab="ext-c"]', { focus: () => focused.push('ext-c'), scrollIntoView: () => scrolled.push('ext-c') }],
  ]);
  const mockContainer = {
    querySelector: (selector: string) => mockButtons.get(selector) ?? null,
  };
  const nextRight = handleManualTablistKeyDown(
    { key: 'ArrowRight', preventDefault: () => { prevented += 1; }, currentTarget: mockContainer },
    { currentIndex: 0, keys: ['ext-a', 'ext-b', 'ext-c'], selectorForKey: (k) => `[data-workbench-route-tab="${k}"]` },
  );
  assert.equal(nextRight, 'ext-b');
  assert.deepEqual(focused, ['ext-b']);
  assert.deepEqual(scrolled, ['ext-b']);
  assert.equal(prevented, 1);

  const onEnter = handleManualTablistKeyDown(
    { key: 'Enter', preventDefault: () => { prevented += 1; }, currentTarget: mockContainer },
    { currentIndex: 1, keys: ['ext-a', 'ext-b', 'ext-c'], selectorForKey: (k) => `[data-workbench-route-tab="${k}"]` },
  );
  assert.equal(onEnter, null, 'Enter must be left to native button activation');
  assert.equal(prevented, 1);

  const subnavHandlerMatch = appSrc.match(/const navigateLedgerSubnavTabs\s*=\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n\s*\};/);
  assert.ok(subnavHandlerMatch, 'App.tsx must define navigateLedgerSubnavTabs');
  assert.doesNotMatch(
    subnavHandlerMatch[1],
    /\bsetRoute\s*\(/,
    'navigateLedgerSubnavTabs must use manual activation (move focus only; do not call setRoute on arrow keys)',
  );
  assert.match(subnavHandlerMatch[1], /handleManualTablistKeyDown\(/);

  const primaryHandlerMatch = appSrc.match(/const navigatePrimaryTabs\s*=\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n\s*\};/);
  assert.ok(primaryHandlerMatch, 'App.tsx must define navigatePrimaryTabs');
  assert.match(primaryHandlerMatch[1], /handleManualTablistKeyDown\(/);

  // 4. Reduced-motion static distinction for .wb-agent-activity-dot
  const dotBaseRule = css.match(/\.wb-agent-activity-dot\s*\{[^}]*\}/)?.[0] ?? '';
  assert.ok(dotBaseRule.length > 0);
  assert.doesNotMatch(dotBaseRule, /\banimate-pulse\b/, '.wb-agent-activity-dot must opt into pulse under prefers-reduced-motion: no-preference');

  const noPrefIdx = css.indexOf('@media (prefers-reduced-motion: no-preference)');
  const reduceIdx = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(noPrefIdx >= 0 && reduceIdx > noPrefIdx);
  const noPrefBlock = css.slice(noPrefIdx, reduceIdx);
  const reduceBlock = css.slice(reduceIdx, css.indexOf('/* ADR-0022 Local Redaction Gate */', reduceIdx));
  assert.match(noPrefBlock, /\.wb-agent-activity-dot\s*\{[^}]*animation:/);
  assert.match(reduceBlock, /\.wb-agent-activity-dot\s*\{[^}]*animation:\s*none\s*!important[^}]*box-shadow:[^}]*outline:/);
  assert.match(reduceBlock, /\.wb-menu,\s*\n\s*\.wb-menu \*/, 'reduced-motion rule must cover ShadowRoot .wb-menu portals');

  // 5. ShadowRoot portal dark-theme tokens & explicit sans font outside .wb-root
  assert.match(
    css,
    /:host\(\[data-theme="precision-dark"\]\),\s*\n\.wb-root\[data-theme="precision-dark"\],\s*\n\.wb-shell\[data-theme="precision-dark"\]\s*\{/,
    'precision-dark tokens must cascade to ShadowRoot portals via :host([data-theme="precision-dark"])',
  );
  assert.match(
    css,
    /:host\(\[data-theme="command-dark"\]\),\s*\n\.wb-root\[data-theme="command-dark"\],\s*\n\.wb-shell\[data-theme="command-dark"\]\s*\{/,
    'command-dark tokens must cascade to ShadowRoot portals via :host([data-theme="command-dark"])',
  );
  const wbMenuRule = css.match(/\.wb-menu,\s*\n\s*\.wb-context-menu\s*\{[^}]*\}/)?.[0] ?? '';
  const wbThemeMenuRule = css.match(/\.wb-theme-menu\s*\{[^}]*\}/)?.[0] ?? '';
  const wbPortalPopoverRule = css.match(/\.wb-portal-popover\s*\{[^}]*\}/)?.[0] ?? '';
  for (const [label, rule] of [
    ['.wb-menu', wbMenuRule],
    ['.wb-theme-menu', wbThemeMenuRule],
    ['.wb-portal-popover', wbPortalPopoverRule],
  ] as const) {
    assert.match(rule, /font-family:\s*var\(--font-sans\);/, `${label} must declare font-family: var(--font-sans)`);
    assert.match(rule, /-webkit-font-smoothing:\s*antialiased;/, `${label} must declare -webkit-font-smoothing: antialiased`);
  }
});
