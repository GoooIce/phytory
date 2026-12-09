import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(resolveDir, '..', '..', '..');

interface HostUxHarness {
  runAppShellAndLedgerBridgeScenario: () => {
    canvasDialogMatches: number;
    sessionDialogMatches: number;
    sessionDialogHasConfirm: boolean;
    sessionDialogHasReason: boolean;
    themeSwitcherHtml: string;
    sendCanvasFirst: {
      handled: boolean;
      nodeCount: number;
      toastTone: string | null;
      toastActionLabel: string | null;
      toastUndoable: boolean;
      handoffNodeId: string | null;
    };
    sendCanvasSecond: {
      handled: boolean;
      nodeCount: number;
      routeAfterDedup: string;
      selectedIdAfterDedup: string | null;
    };
    sendCanvasReadOnly: {
      handled: boolean;
      toastTone: string | null;
    };
      exportImage: {
      handled: boolean;
      exportedFilenames: string[];
      toastTone: string | null;
      toastText: string | null;
      iframeAck: unknown;
    };
  };
  runIsolatedPanelLoadingAndDatasetGateScenario: () => {
    loadingZhHtml: string;
    loadingEnHtml: string;
    invalidUrlZhHtml: string;
    invalidUrlEnHtml: string;
    gatedLedgerHtml: string;
    boundLedgerHtml: string;
    optionalOnlyLedgerHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<HostUxHarness>({
    resolveDir,
    sourcefile: 'host-ux-fixes-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import {
        WorkbenchApp,
        handleIsolatedLedgerPanelStageReturn,
      } from '../App.tsx';
      import { IsolatedDomainPanel, dispatchIsolatedPanelMessage } from '../evidence/IsolatedDomainPanel.tsx';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
      import { emptyHistory } from './history.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';

      function withSsrPatch(patch, fn) {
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

      export function runAppShellAndLedgerBridgeScenario() {
        const baseState = {
          ready: true,
          error: null,
          projectRecovery: null,
          source: 'project',
          projectId: 'proj-host-ux',
          projectName: '宿主交互测试画布',
          readOnly: false,
          tutorialActive: false,
          presentation: false,
          switchingProject: false,
          locale: 'zh',
          theme: 'archival-light',
          nodes: [],
          edges: [],
          history: emptyHistory(),
          workspaceInitPrompt: {
            mode: 'onboarding',
            command: 'workspace-onboarding',
            reason: '会话模式工作区初始化测试提示',
          },
        };

        const canvasHtml = withSsrPatch({ ...baseState, route: 'canvas' }, () =>
          renderToStaticMarkup(React.createElement(WorkbenchApp)),
        );
        const sessionHtml = withSsrPatch({ ...baseState, route: 'session' }, () =>
          renderToStaticMarkup(React.createElement(WorkbenchApp)),
        );

        const canvasDialogMatches = (canvasHtml.match(/data-workspace-init-dialog=""/g) ?? []).length;
        const sessionDialogMatches = (sessionHtml.match(/data-workspace-init-dialog=""/g) ?? []).length;

        // Extension Panel phytory:stage-send-canvas & phytory:stage-export-image
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          projectId: 'proj-ext-panel',
          projectName: '扩展面板测试画布',
          readOnly: false,
          presentation: false,
          switchingProject: false,
          route: 'ext-viewer',
          locale: 'zh',
          nodes: [],
          edges: [],
          history: emptyHistory(),
          sessionModeWorkspaceId: 'ws-ext-1',
          sessionModeSessionId: 'sess-ext-1',
        });

        const sendCanvasPayload = {
          type: 'phytory:stage-send-canvas',
          panelId: 'ext-viewer',
          report: {
            id: 'ext-snap-1',
            title: '扩展面板快照视图',
            subtitle: '来自隔离扩展面板',
            blocks: [
              { id: 'b1', kind: 'summary', title: '摘要', markdown: '共 12 个显著位点。' },
            ],
            provenance: { panel: 'ext-viewer' },
          },
          readOnly: true,
        };

        const r1 = handleIsolatedLedgerPanelStageReturn(sendCanvasPayload, undefined, {
          panelId: 'ext-viewer',
          title: '扩展面板',
          workspaceId: 'ws-ext-1',
          locale: 'zh',
          onSetPresentationMode: () => {},
        });
        const after1 = useWorkbench.getState();
        const latestToast1 = after1.toasts[after1.toasts.length - 1] ?? null;
        const handoff1 = useSessionStageStore.getState().lastCanvasHandoff;

        // Repeat send deduplicates cleanly and jumps to Canvas focusing the existing node
        const r2 = handleIsolatedLedgerPanelStageReturn(sendCanvasPayload, undefined, {
          panelId: 'ext-viewer',
          title: '扩展面板',
          workspaceId: 'ws-ext-1',
          locale: 'zh',
          onSetPresentationMode: () => {},
        });
        const after2 = useWorkbench.getState();

        // Failure case in read-only mode emits error toast
        useWorkbench.setState({ readOnly: true, toasts: [] });
        const rReadOnly = handleIsolatedLedgerPanelStageReturn(
          {
            ...sendCanvasPayload,
            report: { ...sendCanvasPayload.report, id: 'ext-snap-readonly' },
          },
          undefined,
          {
            panelId: 'ext-viewer',
            title: '扩展面板',
            workspaceId: 'ws-ext-1',
            locale: 'zh',
            onSetPresentationMode: () => {},
          },
        );
        const roToast = useWorkbench.getState().toasts[0] ?? null;

        // phytory:stage-export-image through dispatchIsolatedPanelMessage posts ack back to iframe
        useWorkbench.setState({ readOnly: false, toasts: [] });
        const exportedFilenames = [];
        const iframeAcks = [];
        const fakeIframeWin = {
          postMessage(msg) {
            iframeAcks.push(msg);
          },
        };
        const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const exportDispatch = dispatchIsolatedPanelMessage(
          {
            source: fakeIframeWin,
            origin: 'null',
            data: {
              type: 'phytory:stage-export-image',
              panelId: 'ext-viewer',
              filename: 'panel-figure.png',
              dataUrl: pngDataUrl,
              mimeType: 'image/png',
              readOnly: true,
            },
          },
          {
            panelId: 'ext-viewer',
            iframeWindow: fakeIframeWin,
            expectedOrigin: 'http://localhost:3080',
            onReady: () => {},
            onNavigateRoute: () => {},
            onFocusNode: () => {},
            onStageReturn: (raw, rejection) =>
              handleIsolatedLedgerPanelStageReturn(raw, rejection, {
                panelId: 'ext-viewer',
                title: '扩展面板',
                workspaceId: 'ws-ext-1',
                locale: 'zh',
                onSetPresentationMode: () => {},
                exportImage: (filename) => {
                  exportedFilenames.push(filename);
                  return { ok: true, filename };
                },
              }),
          },
        );
        const exportToast = useWorkbench.getState().toasts[0] ?? null;

        resetWorkbenchStore();

        return {
          canvasDialogMatches,
          sessionDialogMatches,
          sessionDialogHasConfirm: /data-workspace-init-confirm=""/.test(sessionHtml),
          sessionDialogHasReason: sessionHtml.includes('会话模式工作区初始化测试提示'),
          themeSwitcherHtml: canvasHtml,
          sendCanvasFirst: {
            handled: Boolean(r1 && r1.handled),
            nodeCount: after1.nodes.length,
            toastTone: latestToast1?.kind ?? null,
            toastActionLabel: latestToast1?.actionLabel ?? null,
            toastUndoable: Boolean(latestToast1?.undoable),
            handoffNodeId: handoff1?.nodeId ?? null,
          },
          sendCanvasSecond: {
            handled: Boolean(r2 && r2.handled),
            nodeCount: after2.nodes.length,
            routeAfterDedup: after2.route,
            selectedIdAfterDedup: after2.selectedId,
          },
          sendCanvasReadOnly: {
            handled: Boolean(rReadOnly && rReadOnly.handled),
            toastTone: roToast?.kind ?? null,
          },
          exportImage: {
            handled: exportDispatch.handled,
            exportedFilenames,
            toastTone: exportToast?.kind ?? null,
            toastText: exportToast?.text ?? null,
            iframeAck: iframeAcks[0] ?? null,
          },
        };
      }

      export function runIsolatedPanelLoadingAndDatasetGateScenario() {
        const baseState = {
          ready: true,
          error: null,
          projectRecovery: null,
          source: 'project',
          projectId: 'proj-panel-gate',
          projectName: '面板门禁测试画布',
          readOnly: false,
          tutorialActive: false,
          presentation: false,
          switchingProject: false,
          theme: 'archival-light',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        };

        const loadingZhHtml = withSsrPatch({ ...baseState, locale: 'zh', route: 'canvas' }, () =>
          renderToStaticMarkup(
            React.createElement(IsolatedDomainPanel, {
              panelId: 'demo-panel',
              title: '示例面板',
              url: '/domain-packs/demo-pack/index.html',
            }),
          ),
        );
        const loadingEnHtml = withSsrPatch({ ...baseState, locale: 'en', route: 'canvas' }, () =>
          renderToStaticMarkup(
            React.createElement(IsolatedDomainPanel, {
              panelId: 'demo-panel',
              title: 'Demo Panel',
              url: '/domain-packs/demo-pack/index.html',
            }),
          ),
        );
        const invalidUrlZhHtml = withSsrPatch({ ...baseState, locale: 'zh', route: 'canvas' }, () =>
          renderToStaticMarkup(
            React.createElement(IsolatedDomainPanel, {
              panelId: 'bad-panel',
              title: '异常面板',
              url: 'https://evil.example.com/panel.html',
            }),
          ),
        );
        const invalidUrlEnHtml = withSsrPatch({ ...baseState, locale: 'en', route: 'canvas' }, () =>
          renderToStaticMarkup(
            React.createElement(IsolatedDomainPanel, {
              panelId: 'bad-panel',
              title: 'Bad Panel',
              url: 'https://evil.example.com/panel.html',
            }),
          ),
        );

        clearDomainExtensions();
        useSessionStageStore.getState().reset();
        let gatedLedgerHtml = '';
        let boundLedgerHtml = '';
        let optionalOnlyLedgerHtml = '';
        try {
          registerDomainExtension({
            id: 'required-atlas-pack',
            name: 'Required Atlas Pack',
            ledgerRoutes: [
              {
                id: 'atlas-stage-panel',
                labelZh: '图谱演示台',
                labelEn: 'Atlas Stage',
                isolatedPanelUrl: '/domain-packs/required-atlas-pack/index.html',
              },
            ],
            reportPresets: [
              {
                id: 'atlas-report',
                title: '图谱演示台',
                mode: 'isolated-panel',
                panelId: 'atlas-stage-panel',
                isolatedPanelUrl: '/domain-packs/required-atlas-pack/index.html',
                datasetRequirements: ['core-atlas'],
                readOnly: true,
              },
            ],
            requiredDatasetSlots: ['core-atlas'],
            missingDatasetSlots: ['core-atlas'],
          });
          registerDomainExtension({
            id: 'optional-only-pack',
            name: 'Optional Only Pack',
            ledgerRoutes: [
              {
                id: 'optional-stage-panel',
                labelZh: '离线演示台',
                labelEn: 'Offline Stage',
                isolatedPanelUrl: '/domain-packs/optional-only-pack/index.html',
              },
            ],
          });

          gatedLedgerHtml = withSsrPatch({ ...baseState, locale: 'zh', route: 'atlas-stage-panel' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
          optionalOnlyLedgerHtml = withSsrPatch({ ...baseState, locale: 'zh', route: 'optional-stage-panel' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );

          // Now bind the required dataset slot -> gate clears and IsolatedDomainPanel mounts normally
          registerDomainExtension({
            id: 'required-atlas-pack',
            name: 'Required Atlas Pack',
            ledgerRoutes: [
              {
                id: 'atlas-stage-panel',
                labelZh: '图谱演示台',
                labelEn: 'Atlas Stage',
                isolatedPanelUrl: '/domain-packs/required-atlas-pack/index.html',
              },
            ],
            reportPresets: [
              {
                id: 'atlas-report',
                title: '图谱演示台',
                mode: 'isolated-panel',
                panelId: 'atlas-stage-panel',
                isolatedPanelUrl: '/domain-packs/required-atlas-pack/index.html',
                datasetRequirements: ['core-atlas'],
                readOnly: true,
              },
            ],
            requiredDatasetSlots: ['core-atlas'],
            boundDatasetSlots: ['core-atlas'],
          });
          boundLedgerHtml = withSsrPatch({ ...baseState, locale: 'zh', route: 'atlas-stage-panel' }, () =>
            renderToStaticMarkup(React.createElement(WorkbenchApp)),
          );
        } finally {
          clearDomainExtensions();
          resetWorkbenchStore();
        }

        return {
          loadingZhHtml,
          loadingEnHtml,
          invalidUrlZhHtml,
          invalidUrlEnHtml,
          gatedLedgerHtml,
          boundLedgerHtml,
          optionalOnlyLedgerHtml,
        };
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('WorkspaceInitDialog mounts in App shell across Canvas and Session routes without double-mounting, and Extension Panel handles stage-send-canvas & stage-export-image', async () => {
  const harness = await harnessPromise;
  const out = harness.runAppShellAndLedgerBridgeScenario();

  assert.equal(out.canvasDialogMatches, 1, 'WorkspaceInitDialog must mount exactly once in Canvas Mode');
  assert.equal(out.sessionDialogMatches, 1, 'WorkspaceInitDialog must stay mounted in Session Mode');
  assert.equal(out.sessionDialogHasConfirm, true, 'WorkspaceInitDialog must render active prompt controls in Session Mode');
  assert.equal(out.sessionDialogHasReason, true);

  // Header theme switcher retains SSR contract + adds aria-label and .wb-theme-label for narrow desktop collapse
  assert.match(out.themeSwitcherHtml, /data-workbench-theme-switcher=""/);
  assert.match(out.themeSwitcherHtml, /data-workbench-theme-option="archival-light"[^>]*aria-pressed="true"[^>]*aria-label="档案浅屏（默认）"/);
  assert.match(out.themeSwitcherHtml, /class="wb-theme-label"/);

  // Extension Panel stage-send-canvas first send, dedup jump, and read-only error
  assert.equal(out.sendCanvasFirst.handled, true);
  assert.equal(out.sendCanvasFirst.nodeCount, 1);
  assert.equal(out.sendCanvasFirst.toastTone, 'success');
  assert.equal(out.sendCanvasFirst.toastActionLabel, '去画布查看');
  assert.equal(out.sendCanvasFirst.toastUndoable, true);
  assert.ok(out.sendCanvasFirst.handoffNodeId);

  assert.equal(out.sendCanvasSecond.handled, true);
  assert.equal(out.sendCanvasSecond.nodeCount, 1, 'Repeat stage-send-canvas must deduplicate');
  assert.equal(out.sendCanvasSecond.routeAfterDedup, 'canvas');
  assert.equal(out.sendCanvasSecond.selectedIdAfterDedup, out.sendCanvasFirst.handoffNodeId);

  assert.equal(out.sendCanvasReadOnly.handled, false);
  assert.equal(out.sendCanvasReadOnly.toastTone, 'error');

  // Extension Panel stage-export-image triggers host export, toast, and iframe result ack
  assert.equal(out.exportImage.handled, true);
  assert.deepEqual(out.exportImage.exportedFilenames, ['panel-figure.png']);
  assert.equal(out.exportImage.toastTone, 'success');
  assert.equal(out.exportImage.toastText, '已导出 panel-figure.png');
  assert.deepEqual(out.exportImage.iframeAck, {
    type: 'phytory:export-image-result',
    panelId: 'ext-viewer',
    ok: true,
    filename: 'panel-figure.png',
    readOnly: true,
  });
});

test('Model Connection Modal CSS defines dark-theme tokens AFTER base rules with dark surfaces and zero blazing light overrides', () => {
  const clientJs = readFileSync(resolve(repoRoot, 'workbench/dsh/client.js'), 'utf8');
  const start = clientJs.indexOf("const MODEL_CONNECTION_CSS_ID = 'dsh-thoughtdag/model-connection.css'");
  assert.ok(start > 0, 'Model Connection CSS block must exist in workbench/dsh/client.js');
  const end = clientJs.indexOf('document.head.append(mcStyle)', start);
  assert.ok(end > start);
  const cssBlock = clientJs.slice(start, end);

  const baseDialogIdx = cssBlock.indexOf('dialog.dsh-td-mc-dialog{');
  const dangerOutlineIdx = cssBlock.indexOf('button.dsh-td-mc-btn.is-danger-outline{');
  const linkRowInputIdx = cssBlock.indexOf('.dsh-td-mc-link-row .dsh-td-mc-input{');
  const precisionDarkIdx = cssBlock.indexOf('[data-phytory-theme="precision-dark"] dialog.dsh-td-mc-dialog{');
  const commandDarkIdx = cssBlock.indexOf('[data-phytory-theme="command-dark"] dialog.dsh-td-mc-dialog{');

  assert.ok(baseDialogIdx > 0 && dangerOutlineIdx > baseDialogIdx && linkRowInputIdx > baseDialogIdx);
  assert.ok(
    precisionDarkIdx > dangerOutlineIdx && precisionDarkIdx > linkRowInputIdx,
    'precision-dark modal token overrides must come AFTER base light rules in CSS cascade',
  );
  assert.ok(
    commandDarkIdx > precisionDarkIdx,
    'command-dark modal token overrides must come AFTER base light rules in CSS cascade',
  );

  // Key modal selectors must use semantic --mc-* CSS variables instead of hardcoded light hex colors
  assert.match(cssBlock, /\.dsh-td-mc-link-row \.dsh-td-mc-input\{[^}]*background:var\(--mc-control\)/);
  assert.match(cssBlock, /button\.dsh-td-mc-btn:hover:not\(:disabled\)\{background:var\(--mc-control-hover\)\}/);
  assert.match(cssBlock, /button\.dsh-td-mc-btn\.is-danger-outline\{border-color:var\(--mc-danger-line\);background:var\(--mc-danger-outline-bg\);color:var\(--mc-danger\)\}/);
  assert.match(cssBlock, /button\.dsh-td-mc-ghost\{[^}]*color:var\(--mc-ink-muted\)/);
  assert.match(cssBlock, /button\.dsh-td-mc-tab:hover\{color:var\(--mc-ink\)\}/);
  assert.match(cssBlock, /\.dsh-td-mc-alert\{[^}]*background:var\(--mc-danger-tint\);color:var\(--mc-danger-text\)/);
  assert.match(cssBlock, /\.dsh-td-mc-confirm\{[^}]*background:var\(--mc-danger-tint\);color:var\(--mc-danger-text\)/);
  assert.match(cssBlock, /\.dsh-td-mc-stored\{[^}]*color:var\(--mc-ok\)\}/);
  assert.match(cssBlock, /button\.dsh-td-mc-close:hover\{background:var\(--mc-wash\);color:var\(--mc-ink\)\}/);
  assert.match(cssBlock, /button\.dsh-td-mc-eye:hover\{color:var\(--mc-ink\);background:var\(--mc-wash\)\}/);
  assert.match(cssBlock, /button\.dsh-td-mc-adv-toggle:hover\{background:var\(--mc-wash\)\}/);
  assert.match(cssBlock, /\.dsh-td-mc-progress-track\{[^}]*background:var\(--mc-track\)/);
  assert.match(cssBlock, /\.dsh-td-mc-progress-bar\{[^}]*background:var\(--mc-accent\)/);

  // Dark themes define dark danger-outline backgrounds (never #ffffff)
  const precisionRule = cssBlock.slice(precisionDarkIdx, cssBlock.indexOf('}', precisionDarkIdx) + 1);
  const commandRule = cssBlock.slice(commandDarkIdx, cssBlock.indexOf('}', commandDarkIdx) + 1);
  assert.match(precisionRule, /--mc-danger-outline-bg:#2b1518/);
  assert.match(precisionRule, /color-scheme:dark/);
  assert.match(commandRule, /--mc-danger-outline-bg:#2e1419/);
  assert.match(commandRule, /color-scheme:dark/);
});

test('IsolatedDomainPanel renders loading overlay and localized invalid-URL alert, and Extension Panel gates missing required datasets (#F4/#F5)', async () => {
  const harness = await harnessPromise;
  const out = harness.runIsolatedPanelLoadingAndDatasetGateScenario();

  // Loading overlay stays visible before phytory:panel-ready without unmounting iframe
  assert.match(out.loadingZhHtml, /data-isolated-panel-loading="demo-panel"/);
  assert.match(out.loadingZhHtml, /role="status"/);
  assert.match(out.loadingZhHtml, /正在加载领域面板…/);
  assert.match(out.loadingZhHtml, /<iframe\b[^>]*src="\/domain-packs\/demo-pack\/index\.html"/);

  assert.match(out.loadingEnHtml, /data-isolated-panel-loading="demo-panel"/);
  assert.match(out.loadingEnHtml, /Loading domain panel…/);

  // Localized invalid / cross-origin panel URL error
  assert.match(out.invalidUrlZhHtml, /无效或非同源的领域扩展面板地址/);
  assert.match(out.invalidUrlEnHtml, /Invalid or cross-origin domain extension panel URL/);

  // Extension Panel missing required dataset slot renders degraded well + Settings CTA instead of iframe
  assert.match(out.gatedLedgerHtml, /data-ledger-dataset-gate="atlas-stage-panel"/);
  assert.match(out.gatedLedgerHtml, /data-ledger-missing-datasets="core-atlas"/);
  assert.match(out.gatedLedgerHtml, /class="wb-report-degraded-well\b/);
  assert.match(out.gatedLedgerHtml, /需先绑定领域数据集/);
  assert.match(out.gatedLedgerHtml, /core-atlas/);
  assert.match(out.gatedLedgerHtml, /data-ledger-bind-dataset="atlas-stage-panel"/);
  assert.match(out.gatedLedgerHtml, /前往设置绑定数据集/);
  assert.doesNotMatch(out.gatedLedgerHtml, /<iframe\b/);

  // Bound required dataset slot unblocks and mounts IsolatedDomainPanel normally
  assert.doesNotMatch(out.boundLedgerHtml, /data-ledger-dataset-gate=/);
  assert.match(out.boundLedgerHtml, /data-isolated-domain-panel="atlas-stage-panel"/);
  assert.match(out.boundLedgerHtml, /<iframe\b/);

  // Pack with zero required dataset slots (or optional-only slots) mounts normally without gate
  assert.doesNotMatch(out.optionalOnlyLedgerHtml, /data-ledger-dataset-gate=/);
  assert.match(out.optionalOnlyLedgerHtml, /data-isolated-domain-panel="optional-stage-panel"/);
});
