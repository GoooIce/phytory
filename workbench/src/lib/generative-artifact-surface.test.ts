import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface ArtifactSurfaceHarness {
  runSurfaceScenarios: () => {
    fullChromeCleanHtml: string;
    fullChromeDirtyHygieneHtml: string;
    sourceViewOpenHtml: string;
    unboundSessionHtml: string;
    compactCanvasCardHtml: string;
    builtStageCard: {
      id: string;
      kind: string;
      isolatedPanelUrl?: string;
      isArtifactCard: boolean;
      extractedRef: {
        artifactId: string;
        scopeId: string;
        viewId: string;
        entry: string;
        revision?: number;
      } | null;
    };
    revisionStoreNotifications: number[];
  };
  runCrossSurfaceIntegration: () => {
    chatInteractiveFenceHtml: string;
    chatStreamingFenceHtml: string;
    chatCompactChipHtml: string;
    chatRawHtmlFallbackHtml: string;
    reportStageArtifactCardHtml: string;
    reportFocusedArtifactHtml: string;
    canvasBoardComposedHtml: string;
    canvasDrawerComposedHtml: string;
    canvasFullscreenComposedHtml: string;
    externalHtmlReferencePreviewHtml: string;
    turnTouchUpdatedStageIds: string[];
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<ArtifactSurfaceHarness>({
    resolveDir,
    sourcefile: 'generative-artifact-surface-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { GenerativeArtifactSurface } from '../components/generative/GenerativeArtifactSurface.tsx';
      import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
      import { SanitizedHtmlStaticView } from '../canvas/materials/HtmlPreviewView.tsx';
      import { ComposedSurface } from '../canvas/CanvasComposedViewCard.tsx';
      import { ReportStageCard } from '../session/ReportStageCard.tsx';
      import { ReportFocusedView } from '../session/ReportFocusedView.tsx';
      import { sanitizeHtmlToDocument } from './materials/html-sanitizer.ts';
      import { savedCanvasView } from './canvas-composed-view.ts';
      import { sendReportCardToCanvas } from './session-canvas-handoff.ts';
      import {
        buildReportStageCardFromArtifact,
        extractGenerativeArtifactRefFromCard,
        isGenerativeArtifactStageCard,
        notifyGenerativeArtifactRevision,
        subscribeGenerativeArtifactRevision,
        syncTurnArtifactTouchesToStage,
      } from './generative-artifacts-client.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { withSsrBrowserMock } from './test-tsx-ssr.ts';

      export function runSurfaceScenarios() {
        return withSsrBrowserMock({ syncSetTimeout: true }, () => {
          resetWorkbenchStore({
            ready: true,
            locale: 'zh',
            theme: 'precision-dark',
            projectId: 'proj-art-1',
          });
          const init = useWorkbench.getInitialState();
          const prevTheme = init.theme;
          const prevLocale = init.locale;
          init.theme = 'precision-dark';
          init.locale = 'zh';

          try {
            const cleanInspection = {
              schemaVersion: 'generative-artifact/1',
              artifactId: 'vortex-sim',
              viewId: 'view-vortex-sim',
              title: '二维涡量场实时剖切器',
              entry: 'index.html',
              description: '读取工作区流场 CSV 并支持涡核点选引用。',
              scopeId: 'ws-cfd-01',
              isSessionSandbox: false,
              entryUrl: '/workspace-assets/ws-cfd-01/.phytory/artifacts/vortex-sim/index.html?rev=2',
              revision: 2,
              hash: 'a1b2c3d4',
              updatedAt: '2026-12-14T20:00:00.000Z',
              hygiene: { clean: true, warnings: [] },
              revisions: [
                { revision: 1, hash: '00001111', createdAt: '2026-12-14T19:55:00.000Z', files: [{ path: 'index.html', size: 120 }] },
                { revision: 2, hash: 'a1b2c3d4', createdAt: '2026-12-14T20:00:00.000Z', files: [{ path: 'index.html', size: 120 }, { path: 'app.js', size: 240 }] },
              ],
              files: [
                { path: 'index.html', size: 120, mimeType: 'text/html; charset=utf-8', isText: true, content: '<!doctype html><canvas id="c"></canvas>' },
                { path: 'app.js', size: 240, mimeType: 'text/javascript; charset=utf-8', isText: true, content: 'const RE = 2400;' },
              ],
            };

            const fullChromeCleanHtml = renderToStaticMarkup(
              React.createElement(GenerativeArtifactSurface, {
                scopeId: 'ws-cfd-01',
                workspaceId: 'ws-cfd-01',
                artifactId: 'vortex-sim',
                title: '二维涡量场实时剖切器',
                initialInspection: cleanInspection,
                onPinToStage: () => {},
                onSendToCanvas: () => {},
                onTogglePresentation: () => {},
              }),
            );

            const dirtyInspection = {
              ...cleanInspection,
              hygiene: {
                clean: false,
                warnings: [
                  {
                    code: 'duplicate_host_chrome',
                    message: 'Detected duplicate host-level action controls inside artifact HTML.',
                  },
                ],
              },
            };

            const fullChromeDirtyHygieneHtml = renderToStaticMarkup(
              React.createElement(GenerativeArtifactSurface, {
                scopeId: 'ws-cfd-01',
                workspaceId: 'ws-cfd-01',
                artifactId: 'vortex-sim',
                initialInspection: dirtyInspection,
                onSendToCanvas: () => {},
              }),
            );

            const sourceViewOpenHtml = renderToStaticMarkup(
              React.createElement(GenerativeArtifactSurface, {
                scopeId: 'ws-cfd-01',
                workspaceId: 'ws-cfd-01',
                artifactId: 'vortex-sim',
                initialInspection: cleanInspection,
                initialShowSource: true,
                initialSelectedFilePath: 'app.js',
              }),
            );

            const unboundSessionHtml = renderToStaticMarkup(
              React.createElement(GenerativeArtifactSurface, {
                scopeId: '__session__:sess-temp-1',
                workspaceId: null,
                sessionId: 'sess-temp-1',
                artifactId: 'pendulum-sim',
                title: '双摆临时沙箱微应用',
                initialInspection: {
                  ...cleanInspection,
                  artifactId: 'pendulum-sim',
                  scopeId: '__session__:sess-temp-1',
                  isSessionSandbox: true,
                  revision: 1,
                  revisions: [{ revision: 1, hash: 'f00', createdAt: '2026-12-14T20:00:00.000Z', files: [] }],
                  entryUrl: '/workspace-assets/__session__%3Asess-temp-1/.phytory/artifacts/pendulum-sim/index.html?rev=1',
                },
              }),
            );

            const compactCanvasCardHtml = renderToStaticMarkup(
              React.createElement(GenerativeArtifactSurface, {
                scopeId: 'ws-cfd-01',
                workspaceId: 'ws-cfd-01',
                artifactId: 'vortex-sim',
                title: '二维涡量场实时剖切器',
                chromeMode: 'compact-canvas-card',
                initialInspection: cleanInspection,
                onOpenDetails: () => {},
                onOpenFullscreen: () => {},
              }),
            );

            const card = buildReportStageCardFromArtifact({
              scopeId: 'ws-cfd-01',
              artifactId: 'vortex-sim',
              viewId: 'view-vortex-sim',
              title: '二维涡量场实时剖切器',
              entry: 'index.html',
              description: '读取工作区流场 CSV 并支持涡核点选引用。',
              revision: 2,
              sessionId: 'sess-1',
            });

            const revisionStoreNotifications = [];
            const unsub = subscribeGenerativeArtifactRevision('ws-cfd-01', 'vortex-sim', (rev) => {
              revisionStoreNotifications.push(rev);
            });
            notifyGenerativeArtifactRevision('ws-cfd-01', 'vortex-sim', 3);
            notifyGenerativeArtifactRevision('ws-cfd-01', 'vortex-sim', 4);
            unsub();

            return {
              fullChromeCleanHtml,
              fullChromeDirtyHygieneHtml,
              sourceViewOpenHtml,
              unboundSessionHtml,
              compactCanvasCardHtml,
              builtStageCard: {
                id: card ? card.id : '',
                kind: card ? card.kind : '',
                isolatedPanelUrl: card ? card.isolatedPanelUrl : undefined,
                isArtifactCard: Boolean(card && isGenerativeArtifactStageCard(card)),
                extractedRef: card ? extractGenerativeArtifactRefFromCard(card) : null,
              },
              revisionStoreNotifications,
            };
          } finally {
            init.theme = prevTheme;
            init.locale = prevLocale;
            resetWorkbenchStore();
          }
        });
      }

      export function runCrossSurfaceIntegration() {
        return withSsrBrowserMock({ syncSetTimeout: true }, () => {
          resetWorkbenchStore({
            ready: true,
            source: 'project',
            projectId: 'proj-int-1',
            locale: 'zh',
            theme: 'archival-light',
            nodes: [],
            edges: [],
          });
          useSessionStageStore.getState().reset();

          try {
            const fenceMd = [
              '已生成二维流场交互微应用：',
              '',
              '\`\`\`phytory-artifact',
              'artifactId: flow-slice',
              'viewId: view-flow-slice',
              'title: 流场剖面微应用',
              'entry: index.html',
              'description: 实时调节剖切平面角度与流线密度。',
              '\`\`\`',
            ].join('\\n');

            const chatInteractiveFenceHtml = renderToStaticMarkup(
              React.createElement(SafeMarkdownView, {
                text: fenceMd,
                generativeUi: {
                  mode: 'interactive',
                  isStreaming: false,
                  workspaceId: 'ws-int-1',
                  sessionId: 'sess-int-1',
                  onPinArtifactToStage: () => {},
                  onSendArtifactToCanvas: () => {},
                },
              }),
            );

            const unclosedMd = '正在写入微应用文件：\\n\\n\`\`\`phytory-artifact\\nartifactId: flow-slice';
            const chatStreamingFenceHtml = renderToStaticMarkup(
              React.createElement(SafeMarkdownView, {
                text: unclosedMd,
                generativeUi: {
                  mode: 'interactive',
                  isStreaming: true,
                  workspaceId: 'ws-int-1',
                },
              }),
            );

            const chatCompactChipHtml = renderToStaticMarkup(
              React.createElement(SafeMarkdownView, {
                text: fenceMd,
                generativeUi: {
                  mode: 'compact-chip',
                  onOpenDetail: () => {},
                },
              }),
            );

            const badRawHtmlMd = '\`\`\`phytory-artifact\\n<!doctype html><html><script>alert(1)</script></html>\\n\`\`\`';
            const chatRawHtmlFallbackHtml = renderToStaticMarkup(
              React.createElement(SafeMarkdownView, {
                text: badRawHtmlMd,
                generativeUi: {
                  mode: 'interactive',
                  isStreaming: false,
                  workspaceId: 'ws-int-1',
                },
              }),
            );

            const stageCard = buildReportStageCardFromArtifact({
              workspaceId: 'ws-int-1',
              sessionId: 'sess-int-1',
              artifactId: 'flow-slice',
              viewId: 'view-flow-slice',
              title: '流场剖面微应用',
              description: '实时调节剖切平面角度与流线密度。',
              revision: 2,
            })!;

            const reportStageArtifactCardHtml = renderToStaticMarkup(
              React.createElement(ReportStageCard, {
                card: stageCard,
                pinned: false,
                cited: false,
                workspaceId: 'ws-int-1',
                locale: 'zh',
                onFocus: () => {},
                onCite: () => {},
                onTogglePin: () => {},
                onRefresh: () => {},
                onSendToCanvas: () => {},
              }),
            );

            const reportFocusedArtifactHtml = renderToStaticMarkup(
              React.createElement(ReportFocusedView, {
                card: stageCard,
                pinned: true,
                cited: false,
                activeFilters: {},
                selectedRows: [],
                workspaceId: 'ws-int-1',
                presentationMode: false,
                locale: 'zh',
                onBack: () => {},
                onCite: () => {},
                onTogglePin: () => {},
                onRefresh: () => {},
                onApplyFilters: () => {},
                onToggleRow: () => {},
                onClearRows: () => {},
                onSendToCanvas: () => {},
              }),
            );

            const handoffRes = sendReportCardToCanvas(stageCard, {
              workspaceId: 'ws-int-1',
              sessionId: 'sess-int-1',
              workbenchStore: useWorkbench,
              stageStore: useSessionStageStore,
            });
            const composedNode = useWorkbench.getState().nodes.find((n) => n.id === handoffRes.nodeId)!;
            const savedComposed = savedCanvasView(composedNode.data.canvasResearchView)!;
            const receipt = savedComposed.declarations[0]!;

            const canvasBoardComposedHtml = renderToStaticMarkup(
              React.createElement(ComposedSurface, {
                nodeId: composedNode.id,
                view: savedComposed,
                receipt,
                canMutate: true,
              }),
            );

            const canvasDrawerComposedHtml = renderToStaticMarkup(
              React.createElement(ComposedSurface, {
                nodeId: composedNode.id,
                view: savedComposed,
                receipt,
                canMutate: true,
                surfaceContext: 'drawer',
              }),
            );

            const canvasFullscreenComposedHtml = renderToStaticMarkup(
              React.createElement(ComposedSurface, {
                nodeId: composedNode.id,
                view: savedComposed,
                receipt,
                canMutate: true,
                onCloseFullscreen: () => {},
              }),
            );

            // External untrusted .html Reference Source strictly uses ADR-0005 script-stripped SanitizedHtmlStaticView
            const untrustedDoc = sanitizeHtmlToDocument(
              '<!doctype html><html><head><title>Imported Paper Supplement</title><script>window.evil=1</script></head><body><h1>Table S1</h1><p onclick="alert(1)">Observed values</p><img src="https://evil.example/tracker.png" alt="fig"></body></html>',
            );
            const externalHtmlReferencePreviewHtml = renderToStaticMarkup(
              React.createElement(SanitizedHtmlStaticView, { doc: untrustedDoc }),
            );

            // Turn-end file touch auto-sync updates/upserts Stage artifact card and ignores deliveries/
            const touchedIds = syncTurnArtifactTouchesToStage({
              workspaceId: 'ws-int-1',
              sessionId: 'sess-int-1',
              paths: [
                '.phytory/artifacts/flow-slice/app.js',
                '.phytory/artifacts/deliveries/final-brief.md',
              ],
              stageStore: useSessionStageStore,
            });

            return {
              chatInteractiveFenceHtml,
              chatStreamingFenceHtml,
              chatCompactChipHtml,
              chatRawHtmlFallbackHtml,
              reportStageArtifactCardHtml,
              reportFocusedArtifactHtml,
              canvasBoardComposedHtml,
              canvasDrawerComposedHtml,
              canvasFullscreenComposedHtml,
              externalHtmlReferencePreviewHtml,
              turnTouchUpdatedStageIds: touchedIds,
            };
          } finally {
            useSessionStageStore.getState().reset();
            resetWorkbenchStore();
          }
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('GenerativeArtifactSurface renders single-layer host header chrome, sandboxed iframe, revision rollback, source viewer, hygiene guard, and WebGL-safe canvas card mode', async () => {
  const harness = await harnessPromise;
  const res = harness.runSurfaceScenarios();

  // 1. Single-layer host header chrome owns Pin, Save View, Send to Canvas, Rollback, Presentation, and View Source
  assert.match(res.fullChromeCleanHtml, /data-generative-artifact-surface="vortex-sim"/);
  assert.match(res.fullChromeCleanHtml, /data-generative-artifact-header="single-layer"/);
  assert.match(res.fullChromeCleanHtml, /data-artifact-revision="2"/);
  assert.match(res.fullChromeCleanHtml, /data-artifact-pin-stage="vortex-sim"/);
  assert.match(res.fullChromeCleanHtml, /data-artifact-save-view="vortex-sim"/);
  assert.match(res.fullChromeCleanHtml, /data-artifact-send-canvas="vortex-sim"/);
  assert.match(res.fullChromeCleanHtml, /data-artifact-rollback="vortex-sim"/);
  assert.match(res.fullChromeCleanHtml, /data-artifact-presentation="vortex-sim"/);
  assert.match(res.fullChromeCleanHtml, /data-artifact-view-source="vortex-sim"/);
  assert.match(res.fullChromeCleanHtml, /sandbox="allow-scripts"/);
  assert.doesNotMatch(res.fullChromeCleanHtml, /allow-same-origin/);
  assert.doesNotMatch(res.fullChromeCleanHtml, /data-artifact-hygiene-warning=/);
  // No duplicate second footer action bar inside GenerativeArtifactSurface
  assert.doesNotMatch(res.fullChromeCleanHtml, /wb-report-stage-card-foot/);

  // 2. Hygiene check warning surfaces when inner HTML attempts duplicate outer host chrome
  assert.match(res.fullChromeDirtyHygieneHtml, /data-artifact-hygiene-warning="duplicate_host_chrome"/);

  // 3. Source viewer renders read-only file tabs and code lines
  assert.match(res.sourceViewOpenHtml, /data-artifact-source-panel="vortex-sim"/);
  assert.match(res.sourceViewOpenHtml, /index\.html/);
  assert.match(res.sourceViewOpenHtml, /app\.js/);
  assert.match(res.sourceViewOpenHtml, /const RE = 2400;/);

  // 4. Unbound session sandbox shows temporary sandbox indicator and disables Save to Views (.phytory/views/)
  assert.match(res.unboundSessionHtml, /data-artifact-session-sandbox="true"/);
  assert.match(res.unboundSessionHtml, /data-artifact-save-view="pendulum-sim"[^>]*disabled/);

  // 5. Compact 408px canvas card mode protects WebGL context budget (no auto-mounted iframe on board)
  assert.match(res.compactCanvasCardHtml, /data-artifact-chrome-mode="compact-canvas-card"/);
  assert.doesNotMatch(res.compactCanvasCardHtml, /<iframe\b/);
  assert.match(res.compactCanvasCardHtml, /data-artifact-open-details="vortex-sim"/);
  assert.match(res.compactCanvasCardHtml, /data-artifact-open-fullscreen="vortex-sim"/);

  // 6. Stage card builder & hot-reload revision pub/sub
  assert.equal(res.builtStageCard.id, 'view-vortex-sim');
  assert.equal(res.builtStageCard.kind, 'artifact');
  assert.equal(
    res.builtStageCard.isolatedPanelUrl,
    '/workspace-assets/ws-cfd-01/.phytory/artifacts/vortex-sim/index.html?rev=2',
  );
  assert.equal(res.builtStageCard.isArtifactCard, true);
  assert.equal(res.builtStageCard.extractedRef?.artifactId, 'vortex-sim');
  assert.equal(res.builtStageCard.extractedRef?.scopeId, 'ws-cfd-01');
  assert.equal(res.builtStageCard.extractedRef?.revision, 2);
  assert.deepEqual(res.revisionStoreNotifications, [3, 4]);
});

test('Cross-surface integration: SafeMarkdownView phytory-artifact fences, single-layer ReportStageCard, Canvas Composed View Node (board/drawer/fullscreen), turn-end file-edit hot-reload, and external HTML static sanitization isolation', async () => {
  const harness = await harnessPromise;
  const res = harness.runCrossSurfaceIntegration();

  // 1. Chat phytory-artifact fence renders single-layer GenerativeArtifactSurface (not raw code, no outer duplicate fence header)
  assert.match(res.chatInteractiveFenceHtml, /data-generative-artifact-surface="flow-slice"/);
  assert.match(res.chatInteractiveFenceHtml, /data-artifact-pin-stage="flow-slice"/);
  assert.match(res.chatInteractiveFenceHtml, /data-artifact-send-canvas="flow-slice"/);
  assert.doesNotMatch(res.chatInteractiveFenceHtml, /class="wb-gen-fence-head"/);

  // Streaming unclosed fence shows streaming badge; compact-chip mode shows Thought card chip; raw HTML dump falls back safely
  assert.match(res.chatStreamingFenceHtml, /data-phytory-artifact-fence="streaming"/);
  assert.match(res.chatCompactChipHtml, /data-gen-artifact-thought-chip=""/);
  assert.match(res.chatRawHtmlFallbackHtml, /data-gen-artifact-fallback=""/);
  assert.doesNotMatch(res.chatRawHtmlFallbackHtml, /<iframe\b/);

  // 2. ReportStageCard renders single-layer host header chrome WITHOUT a second outer footer bar!
  assert.match(res.reportStageArtifactCardHtml, /data-report-stage-card="view-flow-slice"/);
  assert.match(res.reportStageArtifactCardHtml, /data-generative-artifact-header="single-layer"/);
  assert.doesNotMatch(res.reportStageArtifactCardHtml, /class="wb-report-stage-card-foot/);

  // Focused view embeds artifact revision/rollback/source controls inside ReportFocusedView without repeating outer card title
  assert.match(res.reportFocusedArtifactHtml, /data-report-focused-view="view-flow-slice"/);
  assert.match(res.reportFocusedArtifactHtml, /data-artifact-chrome-mode="embedded-controls"/);
  assert.match(res.reportFocusedArtifactHtml, /sandbox="allow-scripts"/);

  // 3. Canvas Composed View Node: board card is WebGL-safe (zero auto iframe), Drawer & Fullscreen mount sandboxed iframe
  assert.match(res.canvasBoardComposedHtml, /data-artifact-chrome-mode="compact-canvas-card"/);
  assert.doesNotMatch(res.canvasBoardComposedHtml, /<iframe\b/);
  assert.match(res.canvasDrawerComposedHtml, /data-generative-artifact-surface="flow-slice"/);
  assert.match(res.canvasDrawerComposedHtml, /sandbox="allow-scripts"/);
  assert.match(res.canvasFullscreenComposedHtml, /data-generative-artifact-surface="flow-slice"/);
  assert.match(res.canvasFullscreenComposedHtml, /sandbox="allow-scripts"/);

  // 4. External imported .html Reference Source stays strictly on ADR-0005 script-stripped static preview
  assert.match(res.externalHtmlReferencePreviewHtml, /data-html-static-view=""/);
  assert.match(res.externalHtmlReferencePreviewHtml, /data-html-safety-banner=""/);
  assert.doesNotMatch(res.externalHtmlReferencePreviewHtml, /<script\b/i);
  assert.doesNotMatch(res.externalHtmlReferencePreviewHtml, /onclick=/i);
  assert.doesNotMatch(res.externalHtmlReferencePreviewHtml, /data-generative-artifact-surface=/);
  assert.doesNotMatch(res.externalHtmlReferencePreviewHtml, /<iframe\b/i);

  // 5. Turn-end tool file touch syncs flow-slice to Report Stage while ignoring .phytory/artifacts/deliveries/
  assert.deepEqual(res.turnTouchUpdatedStageIds, ['flow-slice']);
});
