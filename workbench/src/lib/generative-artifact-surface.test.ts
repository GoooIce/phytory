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
      viewId?: string;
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
  runCanvasParityScenarios: () => {
    thoughtFullscreenBoundHtml: string;
    thoughtFullscreenUnboundHtml: string;
    drawerArtifactHtml: string;
    composedDrawerArtifactHtml: string;
    composedFullscreenArtifactHtml: string;
    thoughtBranchDraftText: string | null;
    thoughtBranchDraftIdle: boolean;
    thoughtBranchEdgeWired: boolean;
    thoughtFullscreenClosedOnPrefill: boolean;
    composedChildDraftText: string | null;
    composedChildDraftIdle: boolean;
    composedEdgeWired: boolean;
    composedFullscreenClosedOnPrefill: boolean;
    thoughtCiteBranchDraftText: string | null;
    thoughtCiteBranchIdle: boolean;
    composedCiteChildDraftText: string | null;
    composedCiteChildIdle: boolean;
    sessionComposerPrefillAfterCanvas: unknown;
    sessionCitedReportsAfterCanvas: number;
    blockedReadOnlyHandled: boolean;
    blockedReadOnlyCiteHandled: boolean;
    draftCountUnchangedAfterBlocks: boolean;
    sessionStageCiteHandled: boolean;
    sessionStageCitedCount: number;
    sessionStagePrefillText: string | null;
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
      import {
        GenerativeArtifactSurface,
        createGenerativeArtifactReturnHandler,
      } from '../components/generative/GenerativeArtifactSurface.tsx';
      import {
        SafeMarkdownView,
        dispatchMarkdownArtifactPrefill,
      } from '../canvas/materials/SafeMarkdownView.tsx';
      import { SanitizedHtmlStaticView } from '../canvas/materials/HtmlPreviewView.tsx';
      import {
        ComposedSurface,
        dispatchComposedViewGenerativeIntent,
      } from '../canvas/CanvasComposedViewCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { ReactFlowProvider } from '@xyflow/react';
      import { openBranchDraft } from './canvas-draft-store.ts';
      import { dispatchIsolatedPanelMessage } from './isolated-panel-coordinator.ts';
      import { decodeGraph } from './model.ts';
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
                viewId: card ? card.viewId : undefined,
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

      export function runCanvasParityScenarios() {
        return withSsrBrowserMock({ syncSetTimeout: true }, () => {
          const fakeShadowRoot = { nodeType: 11 } as unknown as ShadowRoot;
          const FENCE = String.fromCharCode(96).repeat(3);
          const mixedMarkdown = [
            '全屏多模态校验：',
            '',
            FENCE + 'phytory-ui',
            'm3d = Viewport3D("models/organoid.glb", "类器官网格")',
            'cmp = MediaCompare("figures/pre.png", "figures/post.png", "处理前", "处理后")',
            'root = Stack([m3d, cmp])',
            FENCE,
            '',
            FENCE + 'phytory-artifact',
            'artifactId: organoid-sim',
            'viewId: view-organoid-sim',
            'title: 类器官生长微应用',
            'entry: index.html',
            FENCE,
          ].join('\\n');

          try {
            const decoded = decodeGraph({
              nodes: [
                {
                  id: 'thought-fs-1',
                  position: { x: 80, y: 100 },
                  data: {
                    stepKind: 'thought',
                    question: '展示类器官三维模型与微应用',
                    response: mixedMarkdown,
                    summary: '三维模型与微应用已就绪',
                    dshTurnState: 'completed',
                    dshSessionId: 'sess-fs-1',
                  },
                },
              ],
              edges: [],
            })!;
            const thoughtNode = decoded.nodes[0]!;

            resetWorkbenchStore({
              ready: true,
              source: 'project',
              readOnly: false,
              recordPresentation: false,
              switchingProject: false,
              locale: 'zh',
              projectId: 'proj-fs-parity',
              phytoryWorkspaceId: 'ws-fs-1',
              nodes: [thoughtNode],
              edges: [],
            });
            const init = useWorkbench.getInitialState();
            Object.assign(init, useWorkbench.getState());

            const thoughtFullscreenBoundHtml = renderToStaticMarkup(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(ThoughtNodeCard as unknown as React.ComponentType<Record<string, unknown>>, {
                  id: thoughtNode.id,
                  data: thoughtNode.data,
                  selected: false,
                  initialFullscreenRoot: fakeShadowRoot,
                }),
              ),
            );

            const drawerArtifactHtml = renderToStaticMarkup(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(CanvasRightDrawer, {
                  node: thoughtNode,
                  onClose: () => {},
                }),
              ),
            );

            // Unbound session (no phytoryWorkspaceId) must still resolve __session__:sess-fs-1 in fullscreen
            useWorkbench.setState({ phytoryWorkspaceId: null });
            Object.assign(init, useWorkbench.getState());
            const thoughtFullscreenUnboundHtml = renderToStaticMarkup(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(ThoughtNodeCard as unknown as React.ComponentType<Record<string, unknown>>, {
                  id: thoughtNode.id,
                  data: thoughtNode.data,
                  selected: false,
                  initialFullscreenRoot: fakeShadowRoot,
                }),
              ),
            );

            // Composed View artifact prefill route marker across drawer & fullscreen
            useWorkbench.setState({ phytoryWorkspaceId: 'ws-fs-1' });
            Object.assign(init, useWorkbench.getState());
            const stageCard = buildReportStageCardFromArtifact({
              scopeId: 'ws-fs-1',
              sessionId: 'sess-fs-1',
              artifactId: 'organoid-sim',
              viewId: 'view-organoid-sim',
              title: '类器官生长微应用',
              entry: 'index.html',
              revision: 1,
            });
            const handoffRes = sendReportCardToCanvas(stageCard, {
              workspaceId: 'ws-fs-1',
              sessionId: 'sess-fs-1',
              workbenchStore: useWorkbench,
              stageStore: useSessionStageStore,
            });
            const composedNode = useWorkbench.getState().nodes.find((n) => n.id === handoffRes.nodeId)!;
            const savedComposed = savedCanvasView(composedNode.data.canvasResearchView)!;
            const receipt = savedComposed.declarations[0]!;

            const composedDrawerArtifactHtml = renderToStaticMarkup(
              React.createElement(ComposedSurface, {
                nodeId: composedNode.id,
                view: savedComposed,
                receipt,
                canMutate: true,
                surfaceContext: 'drawer',
              }),
            );
            const composedFullscreenArtifactHtml = renderToStaticMarkup(
              React.createElement(ComposedSurface, {
                nodeId: composedNode.id,
                view: savedComposed,
                receipt,
                canMutate: true,
                surfaceContext: 'fullscreen',
                onCloseFullscreen: () => {},
              }),
            );

            // End-to-end iframe postMessage (phytory:stage-prefill) on Canvas Thought (Drawer/Fullscreen) & Composed View
            const fakeIframeWin = { postMessage: () => {} } as unknown as Window;
            let thoughtFullscreenClosedOnPrefill = false;
            const thoughtReturnHandler = createGenerativeArtifactReturnHandler({
              readOnly: false,
              syntheticStageCard: stageCard,
              isSessionSandbox: false,
              resolvedScopeId: 'ws-fs-1',
              effectivePanelId: 'view-organoid-sim',
              locale: 'zh',
              onPrefillFollowup: (draftPrompt) =>
                dispatchMarkdownArtifactPrefill(draftPrompt, {
                  readOnly: false,
                  onIntent: (intent) => {
                    if (intent.type === 'prefill_followup') {
                      openBranchDraft(thoughtNode.id, { initialGoal: intent.prompt });
                      thoughtFullscreenClosedOnPrefill = true;
                    }
                  },
                }),
              onCite: (_event, { formattedFollowupPrompt }) =>
                dispatchMarkdownArtifactPrefill(formattedFollowupPrompt, {
                  readOnly: false,
                  onIntent: (intent) => {
                    if (intent.type === 'prefill_followup') {
                      openBranchDraft(thoughtNode.id, { initialGoal: intent.prompt });
                      thoughtFullscreenClosedOnPrefill = true;
                    }
                  },
                }),
            });

            const thoughtMsgRes = dispatchIsolatedPanelMessage(
              {
                source: fakeIframeWin,
                origin: 'null',
                data: {
                  type: 'phytory:stage-prefill',
                  panelId: 'view-organoid-sim',
                  draftPrompt: '/grill-me 收敛类器官生长边界条件',
                  readOnly: true,
                },
              },
              {
                panelId: 'view-organoid-sim',
                iframeWindow: fakeIframeWin,
                expectedOrigin: 'http://localhost:3080',
                onReady: () => {},
                onNavigateRoute: () => {},
                onFocusNode: () => {},
                onStageReturn: thoughtReturnHandler,
              },
            );
            if (!thoughtMsgRes.handled) {
              throw new Error('Expected Thought node phytory:stage-prefill to be handled');
            }
            const afterThoughtBranch = useWorkbench.getState();
            const thoughtBranchNode = afterThoughtBranch.nodes.find(
              (n) => n.id !== thoughtNode.id && n.id !== composedNode.id,
            );

            let composedFullscreenClosedOnPrefill = false;
            const spawnComposedCanvasFollowup = (draftPrompt: string) => {
              const spawned = dispatchComposedViewGenerativeIntent(
                { type: 'prefill_followup', prompt: draftPrompt },
                {
                  nodeId: composedNode.id,
                  canMutate: true,
                  cardArchived: false,
                  onCloseFullscreen: () => {
                    composedFullscreenClosedOnPrefill = true;
                  },
                },
              );
              return spawned.status === 'spawned';
            };
            const composedReturnHandler = createGenerativeArtifactReturnHandler({
              readOnly: false,
              syntheticStageCard: stageCard,
              isSessionSandbox: false,
              resolvedScopeId: 'ws-fs-1',
              effectivePanelId: 'view-organoid-sim',
              locale: 'zh',
              onPrefillFollowup: spawnComposedCanvasFollowup,
              onCite: (_event, { formattedFollowupPrompt }) => spawnComposedCanvasFollowup(formattedFollowupPrompt),
            });

            const composedMsgRes = dispatchIsolatedPanelMessage(
              {
                source: fakeIframeWin,
                origin: 'null',
                data: {
                  type: 'phytory:stage-prefill',
                  panelId: 'view-organoid-sim',
                  draftPrompt: '/to-spec 冻结类器官对比视图规格',
                  readOnly: true,
                },
              },
              {
                panelId: 'view-organoid-sim',
                iframeWindow: fakeIframeWin,
                expectedOrigin: 'http://localhost:3080',
                onReady: () => {},
                onNavigateRoute: () => {},
                onFocusNode: () => {},
                onStageReturn: composedReturnHandler,
              },
            );
            if (!composedMsgRes.handled) {
              throw new Error('Expected Composed View phytory:stage-prefill to be handled');
            }
            const afterComposedSpawn = useWorkbench.getState();
            const composedChildNode = afterComposedSpawn.nodes.find(
              (n) =>
                n.id !== thoughtNode.id
                && n.id !== composedNode.id
                && n.id !== thoughtBranchNode?.id,
            );

            // End-to-end phytory:stage-cite (with and without draftPrompt) on Canvas Thought & Composed View
            // MUST derive Canvas follow-up drafts locally without mutating Session composerPrefillDraft or citedReports
            const knownNodeIds = new Set(useWorkbench.getState().nodes.map((n) => n.id));
            const thoughtCiteMsgRes = dispatchIsolatedPanelMessage(
              {
                source: fakeIframeWin,
                origin: 'null',
                data: {
                  type: 'phytory:stage-cite',
                  panelId: 'view-organoid-sim',
                  citation: {
                    title: '类器官簇 C-3',
                    summary: '第 72 小时腔体直径达到峰值 420 μm',
                    entityId: 'C-3',
                  },
                  draftPrompt: '请复核 C-3 在高氧条件下的增殖速率',
                },
              },
              {
                panelId: 'view-organoid-sim',
                iframeWindow: fakeIframeWin,
                expectedOrigin: 'http://localhost:3080',
                onReady: () => {},
                onNavigateRoute: () => {},
                onFocusNode: () => {},
                onStageReturn: thoughtReturnHandler,
              },
            );
            if (!thoughtCiteMsgRes.handled) {
              throw new Error('Expected Thought node phytory:stage-cite to be handled locally');
            }
            const thoughtCiteBranchNode = useWorkbench.getState().nodes.find((n) => !knownNodeIds.has(n.id));
            if (thoughtCiteBranchNode) knownNodeIds.add(thoughtCiteBranchNode.id);

            const composedCiteMsgRes = dispatchIsolatedPanelMessage(
              {
                source: fakeIframeWin,
                origin: 'null',
                data: {
                  type: 'phytory:stage-cite',
                  panelId: 'view-organoid-sim',
                  citation: {
                    title: '基线对照组 B-1',
                    summary: '生长斜率稳定在 0.85',
                    entityLabel: '对照 B-1',
                  },
                },
              },
              {
                panelId: 'view-organoid-sim',
                iframeWindow: fakeIframeWin,
                expectedOrigin: 'http://localhost:3080',
                onReady: () => {},
                onNavigateRoute: () => {},
                onFocusNode: () => {},
                onStageReturn: composedReturnHandler,
              },
            );
            if (!composedCiteMsgRes.handled) {
              throw new Error('Expected Composed View phytory:stage-cite (without draftPrompt) to be handled locally');
            }
            const composedCiteChildNode = useWorkbench.getState().nodes.find((n) => !knownNodeIds.has(n.id));
            if (composedCiteChildNode) knownNodeIds.add(composedCiteChildNode.id);

            const sessionSliceAfterCanvas = useSessionStageStore.getState().getWorkspaceSlice('ws-fs-1');
            const sessionComposerPrefillAfterCanvas = sessionSliceAfterCanvas.composerPrefillDraft;
            const sessionCitedReportsAfterCanvas = sessionSliceAfterCanvas.citedReports.length;

            // Fail-closed checks: readOnly surface blocks both stage-prefill and stage-cite without creating drafts
            const countBeforeBlocks = useWorkbench.getState().nodes.length;
            const readOnlyHandler = createGenerativeArtifactReturnHandler({
              readOnly: true,
              syntheticStageCard: stageCard,
              isSessionSandbox: false,
              resolvedScopeId: 'ws-fs-1',
              effectivePanelId: 'view-organoid-sim',
              locale: 'zh',
              onPrefillFollowup: (draftPrompt) => {
                openBranchDraft(thoughtNode.id, { initialGoal: draftPrompt });
                return true;
              },
              onCite: (_event, { formattedFollowupPrompt }) => {
                openBranchDraft(thoughtNode.id, { initialGoal: formattedFollowupPrompt });
                return true;
              },
            });
            const blockedReadOnly = readOnlyHandler({
              type: 'phytory:stage-prefill',
              panelId: 'view-organoid-sim',
              draftPrompt: '只读状态下不应创建分支草稿',
            });
            const blockedReadOnlyCite = readOnlyHandler({
              type: 'phytory:stage-cite',
              panelId: 'view-organoid-sim',
              citation: { title: '只读引用', summary: '不应创建草稿' },
              draftPrompt: '只读状态下不应创建引用草稿',
            });

            // Session Mode / Report Stage handler (no Canvas onCite) keeps attaching citation chips + prefilling Session composer
            const sessionStageHandler = createGenerativeArtifactReturnHandler({
              readOnly: false,
              syntheticStageCard: stageCard,
              isSessionSandbox: false,
              resolvedScopeId: 'ws-fs-1',
              effectivePanelId: 'view-organoid-sim',
              locale: 'zh',
            });
            const sessionStageCiteRes = sessionStageHandler({
              type: 'phytory:stage-cite',
              panelId: 'view-organoid-sim',
              citation: { title: '舞台引用 C-3', summary: '来自会话报表台', entityId: 'C-3' },
              draftPrompt: '会话模式追问 C-3',
            });
            const sessionSliceAfterStageCite = useSessionStageStore.getState().getWorkspaceSlice('ws-fs-1');

            return {
              thoughtFullscreenBoundHtml,
              thoughtFullscreenUnboundHtml,
              drawerArtifactHtml,
              composedDrawerArtifactHtml,
              composedFullscreenArtifactHtml,
              thoughtBranchDraftText: thoughtBranchNode?.data.questionDraft?.branchDraftText ?? null,
              thoughtBranchDraftIdle: (thoughtBranchNode?.data.dshTurnState ?? 'idle') === 'idle',
              thoughtBranchEdgeWired: Boolean(
                thoughtBranchNode
                && afterThoughtBranch.edges.some(
                  (e) => e.source === thoughtNode.id && e.target === thoughtBranchNode.id,
                ),
              ),
              thoughtFullscreenClosedOnPrefill,
              composedChildDraftText: composedChildNode?.data.questionDraft?.branchDraftText ?? null,
              composedChildDraftIdle: (composedChildNode?.data.dshTurnState ?? 'idle') === 'idle',
              composedEdgeWired: Boolean(
                composedChildNode
                && afterComposedSpawn.edges.some(
                  (e) => e.source === composedNode.id && e.target === composedChildNode.id,
                ),
              ),
              composedFullscreenClosedOnPrefill,
              thoughtCiteBranchDraftText: thoughtCiteBranchNode?.data.questionDraft?.branchDraftText ?? null,
              thoughtCiteBranchIdle: (thoughtCiteBranchNode?.data.dshTurnState ?? 'idle') === 'idle',
              composedCiteChildDraftText: composedCiteChildNode?.data.questionDraft?.branchDraftText ?? null,
              composedCiteChildIdle: (composedCiteChildNode?.data.dshTurnState ?? 'idle') === 'idle',
              sessionComposerPrefillAfterCanvas,
              sessionCitedReportsAfterCanvas,
              blockedReadOnlyHandled: Boolean(blockedReadOnly?.handled),
              blockedReadOnlyCiteHandled: Boolean(blockedReadOnlyCite?.handled),
              draftCountUnchangedAfterBlocks:
                useWorkbench.getState().nodes.length === countBeforeBlocks,
              sessionStageCiteHandled: Boolean(sessionStageCiteRes?.handled),
              sessionStageCitedCount: sessionSliceAfterStageCite.citedReports.length,
              sessionStagePrefillText: sessionSliceAfterStageCite.composerPrefillDraft?.text ?? null,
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
  assert.equal(res.builtStageCard.viewId, 'view-vortex-sim');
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

  // Focused view renders ONE single outer header bar carrying artifact controls (zero nested inner micro-app header bar, ADR-0034 Clause 5)
  assert.match(res.reportFocusedArtifactHtml, /data-report-focused-view="view-flow-slice"/);
  assert.match(res.reportFocusedArtifactHtml, /data-artifact-chrome-mode="headless"/);
  assert.equal((res.reportFocusedArtifactHtml.match(/<header\b/g) ?? []).length, 1);
  assert.doesNotMatch(res.reportFocusedArtifactHtml, /wb-gen-artifact-head/);
  assert.doesNotMatch(res.reportFocusedArtifactHtml, /data-generative-artifact-header=/);
  assert.match(res.reportFocusedArtifactHtml, /data-artifact-save-view="flow-slice"/);
  assert.match(res.reportFocusedArtifactHtml, /data-report-save-view="view-flow-slice"/);
  assert.match(res.reportFocusedArtifactHtml, /data-artifact-rollback="flow-slice"/);
  assert.match(res.reportFocusedArtifactHtml, /data-artifact-view-source="flow-slice"/);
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

test('ThoughtNodeCard fullscreen modal passes workspaceId & sessionId parity with CanvasRightDrawer, and Canvas Mode phytory:stage-prefill routes to Canvas drafts instead of Session composer (#246 review fix)', async () => {
  const harness = await harnessPromise;
  const res = harness.runCanvasParityScenarios();

  // 1. ThoughtNodeCard fullscreen modal renders Viewport3D, MediaCompare, and phytory-artifact with bound workspaceId
  assert.match(res.thoughtFullscreenBoundHtml, /data-fullscreen-markdown-response=""/);
  assert.match(res.thoughtFullscreenBoundHtml, /\/workspace-assets\/ws-fs-1\/figures\/pre\.png/);
  assert.match(res.thoughtFullscreenBoundHtml, /\/workspace-assets\/ws-fs-1\/figures\/post\.png/);
  assert.match(res.thoughtFullscreenBoundHtml, /data-viewport3d-asset-url="\/workspace-assets\/ws-fs-1\/models\/organoid\.glb"/);
  assert.match(res.thoughtFullscreenBoundHtml, /data-artifact-scope="ws-fs-1"/);
  assert.match(res.thoughtFullscreenBoundHtml, /data-artifact-prefill-route="surface-intent"/);

  // 2. Unbound ThoughtNodeCard fullscreen modal passes sessionId so phytory-artifact resolves __session__:sess-fs-1
  assert.match(res.thoughtFullscreenUnboundHtml, /data-artifact-scope="__session__:sess-fs-1"/);

  // 3. CanvasRightDrawer and CanvasComposedViewCard (drawer + fullscreen) mark prefill routing as surface-intent (Canvas draft, not Session stage-composer)
  assert.match(res.drawerArtifactHtml, /data-artifact-prefill-route="surface-intent"/);
  assert.match(res.composedDrawerArtifactHtml, /data-artifact-prefill-route="surface-intent"/);
  assert.match(res.composedFullscreenArtifactHtml, /data-artifact-prefill-route="surface-intent"/);

  // 4. End-to-end phytory:stage-prefill postMessage on Canvas Mode creates unsent Canvas branch drafts and never pollutes Session composerPrefillDraft
  assert.equal(res.thoughtBranchDraftText, '/grill-me 收敛类器官生长边界条件');
  assert.equal(res.thoughtBranchDraftIdle, true);
  assert.equal(res.thoughtBranchEdgeWired, true);
  assert.equal(res.thoughtFullscreenClosedOnPrefill, true);
  assert.equal(res.composedChildDraftText, '/to-spec 冻结类器官对比视图规格');
  assert.equal(res.composedChildDraftIdle, true);
  assert.equal(res.composedEdgeWired, true);
  assert.equal(res.composedFullscreenClosedOnPrefill, true);
  assert.equal(res.sessionComposerPrefillAfterCanvas, null);
  assert.equal(res.sessionCitedReportsAfterCanvas, 0);

  // 5. End-to-end phytory:stage-cite (with & without draftPrompt) on Canvas derives local Canvas drafts without leaking into Session Mode
  assert.match(res.thoughtCiteBranchDraftText ?? '', /\[类器官簇 C-3\]/);
  assert.match(res.thoughtCiteBranchDraftText ?? '', /请复核 C-3 在高氧条件下的增殖速率/);
  assert.equal(res.thoughtCiteBranchIdle, true);
  assert.match(res.composedCiteChildDraftText ?? '', /\[基线对照组 B-1\]/);
  assert.match(res.composedCiteChildDraftText ?? '', /生长斜率稳定在 0\.85/);
  assert.equal(res.composedCiteChildIdle, true);

  assert.equal(res.blockedReadOnlyHandled, false);
  assert.equal(res.blockedReadOnlyCiteHandled, false);
  assert.equal(res.draftCountUnchangedAfterBlocks, true);

  // 6. Session Mode / Report Stage stage-cite behavior remains intact
  assert.equal(res.sessionStageCiteHandled, true);
  assert.equal(res.sessionStageCitedCount, 1);
  assert.equal(res.sessionStagePrefillText, '会话模式追问 C-3');
});
