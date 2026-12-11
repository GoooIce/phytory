import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  parseZipArchive,
} from '../../../apps/desktop/src/domain-packs/zip-archive.mjs';
import {
  LocalRedactionGateError,
  computeConfirmedRedactionTextHash,
  confirmPendingLocalRedactionPreview,
  openPendingLocalRedactionPreview,
} from './local-redaction-policy.ts';
import {
  validateCanvasReplayContext,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  createPresentationModeStore,
  dispatchIsolatedPanelMessage,
  handleStagePresentationKeyDown,
  type IsolatedPanelMessageContext,
} from './isolated-panel-coordinator.ts';
import {
  createWorkbenchPanelCoordinator,
  workbenchPanelCoordinator,
} from './workbench-panel-coordinator.ts';
import { resetWorkbenchStore, useWorkbench } from '../store.ts';
import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
import { emptyHistory } from './history.ts';
import { runSessionModeTurn } from './host-turn-runtime.ts';
import { createInMemoryTurnExecutionPort } from './thought-turn-test-adapters.ts';
import {
  replayNodeViewInPresentationMode,
  replayNodeViewInSessionMode,
  resolveNodeReplayContext,
  sendReportCardToCanvas,
} from './session-canvas-handoff.ts';
import {
  buildIsolatedPanelInitPayload,
  createSessionStageStore,
  useSessionStageStore,
} from './session-stage-store.ts';
import { readWorkbenchMode, subscribeWorkbenchMode } from './sidebar-bridge.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { createMemoryWorkspaceReportsTransport } from './workspace-reports-client.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(resolveDir, '..', '..', '..');
const SMOKE_PACK_DIR = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack');

function loadSmokePackFixtures() {
  const manifest = JSON.parse(readFileSync(join(SMOKE_PACK_DIR, 'manifest.json'), 'utf8'));
  const quickTasksIndex = JSON.parse(readFileSync(join(SMOKE_PACK_DIR, 'indexes', 'quick-tasks.json'), 'utf8'));
  const panelHtml = readFileSync(join(SMOKE_PACK_DIR, 'panel', 'index.html'), 'utf8');
  const archiveEntries = new Map(
    parseZipArchive(readFileSync(join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack')))
      .map((entry) => [entry.path, entry.content.toString('utf8')]),
  );
  return { manifest, quickTasksIndex, panelHtml, archiveEntries };
}

function makeSmokePanelCard(overrides: Partial<ReportStageCard> = {}): ReportStageCard {
  return {
    id: 'smoke-stage-panel',
    kind: 'preset',
    title: '中性烟测隔离面板',
    description: '验证沙箱不透明源握手、受控资产读取与工作区报表台演示态切换的中性隔离面板预设。',
    badge: '烟测微面板',
    source: 'domain_pack',
    packId: 'smoke-fixture-pack',
    span: 'wide',
    stageViewId: 'smoke-view',
    status: 'ready',
    pinned: false,
    stale: false,
    fingerprint: 'smoke-panel-fp-v1',
    isolatedPanelUrl: '/domain-packs/smoke-fixture-pack/index.html',
    subscribesTo: {
      sharedFilters: ['region'],
      focusEntityKey: 'item_id',
    },
    provenance: {
      mode: 'isolated-panel',
    },
    ...overrides,
  };
}

interface Adr0022UiHarness {
  runCrossPillarUiSuite: () => Promise<{
    composedCardHtml: string;
    drawerMutableHtml: string;
    drawerReadOnlyHtml: string;
    menuMutableHtml: string;
    menuReadOnlyHtml: string;
    sessionGridHtml: string;
    sessionPresentationHtml: string;
    sessionAfterExitHtml: string;
    sessionChatShellHtml: string;
    redactionPreviewHtml: string;
  }>;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const { manifest, quickTasksIndex } = loadSmokePackFixtures();
  const harness = await loadTsxHarness<Adr0022UiHarness>({
    resolveDir,
    sourcefile: 'adr0022-e2e-ui-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { CanvasComposedViewCard } from '../canvas/CanvasComposedViewCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { LocalRedactionGatePreview } from '../components/LocalRedactionGatePreview.tsx';
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { SessionModeRoute } from '../session/SessionModeRoute.tsx';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
      import { emptyHistory } from './history.ts';
      import {
        openPendingLocalRedactionPreview,
        resolveComposerRedactionRequirement,
      } from './local-redaction-policy.ts';
      import {
        replayNodeViewInSessionMode,
        sendReportCardToCanvas,
      } from './session-canvas-handoff.ts';
      import {
        resetSessionComposerDrafts,
        setSessionComposerDraft,
      } from './session-draft-store.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { workbenchPanelCoordinator } from './workbench-panel-coordinator.ts';

      const SMOKE_MANIFEST = ${JSON.stringify(manifest)};
      const SMOKE_QUICK_TASKS = ${JSON.stringify(quickTasksIndex.quickTasks)};

      async function withSsrEnv<T>(run: () => Promise<T>): Promise<T> {
        const g = globalThis as Record<string, unknown>;
        const prevWindow = g.window;
        const prevDocument = g.document;
        const prevHost = g.__dshThoughtDagHost;
        g.window = {
          innerWidth: 1440,
          innerHeight: 900,
          location: { origin: 'http://127.0.0.1:4173', protocol: 'http:' },
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => true,
        };
        g.document = {
          body: {},
          addEventListener: () => {},
          removeEventListener: () => {},
          querySelector: () => null,
        };
        g.__dshThoughtDagHost = {
          fetch: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
          stream: () => Promise.resolve(new Response('', { status: 200 })),
        };
        try {
          return await run();
        } finally {
          if (prevWindow === undefined) delete g.window; else g.window = prevWindow;
          if (prevDocument === undefined) delete g.document; else g.document = prevDocument;
          if (prevHost === undefined) delete g.__dshThoughtDagHost; else g.__dshThoughtDagHost = prevHost;
        }
      }

      function withStoreSsrSync<T>(render: () => T): T {
        const wbInit = useWorkbench.getInitialState();
        const prevWb = { ...wbInit };
        const stInit = useSessionStageStore.getInitialState();
        const prevSt = { byWorkspace: stInit.byWorkspace, lastCanvasHandoff: stInit.lastCanvasHandoff };
        Object.assign(wbInit, useWorkbench.getState());
        stInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
        stInit.lastCanvasHandoff = useSessionStageStore.getState().lastCanvasHandoff;
        try {
          return render();
        } finally {
          Object.assign(wbInit, prevWb);
          stInit.byWorkspace = prevSt.byWorkspace;
          stInit.lastCanvasHandoff = prevSt.lastCanvasHandoff;
        }
      }

      export async function runCrossPillarUiSuite() {
        return withSsrEnv(async () => {
          clearDomainExtensions();
          resetWorkbenchStore();
          useSessionStageStore.getState().reset();

          registerDomainExtension({
            id: SMOKE_MANIFEST.packId,
            name: SMOKE_MANIFEST.name,
            domainMode: SMOKE_MANIFEST.domainMode,
            reportPresets: SMOKE_MANIFEST.workbenchExtensions.reportPresets,
            quickTasks: SMOKE_QUICK_TASKS,
          });

          const wsId = 'ws-smoke-e2e';
          const smokeCard = {
            id: 'smoke-stage-panel',
            kind: 'preset' as const,
            title: '中性烟测隔离面板',
            badge: '烟测微面板',
            source: 'domain_pack' as const,
            packId: 'smoke-fixture-pack',
            span: 'wide' as const,
            stageViewId: 'smoke-view',
            status: 'ready' as const,
            pinned: false,
            stale: false,
            fingerprint: 'smoke-panel-fp-v1',
            isolatedPanelUrl: '/domain-packs/smoke-fixture-pack/index.html',
            provenance: { mode: 'isolated-panel' },
          };

          const stage = useSessionStageStore.getState();
          stage.seedStageState(wsId, {
            loadedOnce: true,
            stageViews: [{ id: 'smoke-view', title: '中性烟测视图', sharedFilters: [], readOnly: true }],
            activeStageViewId: 'smoke-view',
            focusedEntity: { key: 'item_id', value: 'SMOKE-01', label: '中性样本 SMOKE-01' },
          });
          stage.seedCards(wsId, [smokeCard]);

          useWorkbench.setState({
            ready: true,
            route: 'canvas',
            source: 'project',
            projectId: 'proj-adr0022-ui',
            projectName: 'ADR-0022 综合验收画布',
            agentPreset: 'smoke-neutral',
            phytoryWorkspaceId: wsId,
            sessionModeWorkspaceId: wsId,
            sessionModeSessionId: 'sess-smoke-ui-1',
            nodes: [],
            edges: [],
            history: emptyHistory(),
            readOnly: false,
            recordPresentation: false,
            switchingProject: false,
          });

          const sent = sendReportCardToCanvas(smokeCard, {
            workspaceId: wsId,
            sessionId: 'sess-smoke-ui-1',
          });
          const composedNode = useWorkbench.getState().nodes.find((n) => n.id === sent.nodeId)!;

          const composedCardHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(CanvasComposedViewCard, {
                id: composedNode.id,
                data: composedNode.data,
                selected: true,
                dragging: false,
                type: 'workbench',
                zIndex: 1,
                isConnectable: true,
                positionAbsoluteX: 0,
                positionAbsoluteY: 0,
              }),
            ),
          ));

          const drawerMutableHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(CanvasRightDrawer, { node: composedNode, onClose: () => {} }),
            ),
          ));

          useWorkbench.setState({ readOnly: true });
          const drawerReadOnlyHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(CanvasRightDrawer, { node: composedNode, onClose: () => {} }),
            ),
          ));

          useWorkbench.setState({
            readOnly: false,
            menu: { kind: 'node', nodeId: composedNode.id, x: 100, y: 100 },
          });
          const menuMutableHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(NodeContextMenu, { onOpenDrawer: () => {} }),
            ),
          ));

          useWorkbench.setState({ readOnly: true });
          const menuReadOnlyHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(
              ReactFlowProvider,
              null,
              React.createElement(NodeContextMenu, { onOpenDrawer: () => {} }),
            ),
          ));

          // Session grid render (checks ReportStageCard wires workspaceId & assetBases)
          useWorkbench.setState({ readOnly: false, menu: null, route: 'session' });
          setSessionComposerDraft(wsId, 'sess-smoke-ui-1', '保留中的草稿文本');
          const sessionGridHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(SessionModeRoute),
          ));

          // One-click View Replay directly into Presentation Mode from frozen Canvas node
          useWorkbench.getState().enterCanvasMode();
          await replayNodeViewInSessionMode(composedNode.id, {
            refresh: false,
            presentationMode: true,
          });
          const sessionPresentationHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(SessionModeRoute),
          ));

          // Exit Presentation Mode -> restores 3-pane layout keeping focused card & draft
          workbenchPanelCoordinator.exitPresentation();
          const sessionAfterExitHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(SessionModeRoute),
          ));

          // Real SessionChatPane shell driven by store-backed session draft (zero test-only composer props)
          setSessionComposerDraft(
            wsId,
            'sess-smoke-ui-1',
            '机构：北辰中心\\n姓名：张明 手机号：13812345678 请核对 @scans/raw-01.png 与 @models/specimen.glb',
          );
          const sessionChatShellHtml = withStoreSsrSync(() => renderToStaticMarkup(
            React.createElement(SessionChatPane, {
              workspaceId: wsId,
              sessionId: 'sess-smoke-ui-1',
              locale: 'zh',
              onSelectSession: () => {},
              onSendTurnToCanvas: () => {},
            }),
          ));

          // Policy-driven LocalRedactionGatePreview for smoke-redacted-brief
          const smokeRedactionDraft = '机构：北辰中心\\n姓名：张明 手机号：13812345678 请核对 @scans/raw-01.png 与 @models/specimen.glb';
          const smokeReq = resolveComposerRedactionRequirement({
            manualRedactionGate: false,
            pendingQuickTaskId: 'smoke-redacted-brief',
            draftText: smokeRedactionDraft,
            activePreset: 'smoke-neutral',
            activeQuickTasks: SMOKE_QUICK_TASKS,
          });
          const smokePending = openPendingLocalRedactionPreview({
            sourceText: smokeRedactionDraft,
            workspacePath: null,
            triggeredByQuickTask: smokeReq.triggeredByQuickTask,
            quickTaskTitle: smokeReq.matchedQuickTask?.title ?? null,
            meta: null,
          });
          const redactionPreviewHtml = renderToStaticMarkup(
            React.createElement(LocalRedactionGatePreview, {
              open: true,
              scope: 'session',
              locale: 'zh',
              evaluation: smokePending.evaluation,
              extraTerms: smokePending.extraTerms,
              triggeredByQuickTask: smokePending.triggeredByQuickTask,
              quickTaskTitle: smokePending.quickTaskTitle,
              onAddExtraTerm: () => {},
              onRemoveExtraTerm: () => {},
              onCancel: () => {},
              onConfirm: () => {},
            }),
          );

          clearDomainExtensions();
          resetSessionComposerDrafts();
          useSessionStageStore.getState().reset();
          resetWorkbenchStore();

          return {
            composedCardHtml,
            drawerMutableHtml,
            drawerReadOnlyHtml,
            menuMutableHtml,
            menuReadOnlyHtml,
            sessionGridHtml,
            sessionPresentationHtml,
            sessionAfterExitHtml,
            sessionChatShellHtml,
            redactionPreviewHtml,
          };
        });
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('ADR-0022 E2E (1): smoke-fixture-pack panel/index.html executes under opaque origin "null", completes handshake, fetches confined assets, and toggles Presentation Mode + Escape cleanly', async () => {
  const { panelHtml, archiveEntries } = loadSmokePackFixtures();
  assert.doesNotMatch(panelHtml, /<script\b[^>]*\btype\s*=\s*["']module["']/i, 'smoke panel HTML must not use type="module"');
  const scriptSrcs = [...panelHtml.matchAll(/<script\s+defer\s+src="\.\/([^"]+)"\s*><\/script>/gi)].map((m) => m[1]);
  assert.deepEqual(
    scriptSrcs,
    ['phytory-panel-bridge.js', 'panel.js'],
    'smoke-fixture-pack/panel/index.html must load classic deferred SDK bridge followed by panel.js',
  );
  const bundledBridgeCode = archiveEntries.get('panel/phytory-panel-bridge.js');
  const bundledPanelCode = archiveEntries.get('panel/panel.js');
  assert.ok(bundledBridgeCode, 'smoke-fixture-pack.phytorypack must bundle panel/phytory-panel-bridge.js');
  assert.ok(bundledPanelCode, 'smoke-fixture-pack.phytorypack must bundle panel/panel.js');

  const wsId = 'ws-smoke-e2e';
  const stageStore = createSessionStageStore(createMemoryWorkspaceReportsTransport());
  const presentationStore = createPresentationModeStore();
  const coordinator = createWorkbenchPanelCoordinator({ stageStore, presentationStore });
  const smokeCard = makeSmokePanelCard();
  stageStore.getState().seedCards(wsId, [smokeCard]);
  stageStore.getState().seedStageState(wsId, {
    loadedOnce: true,
    stageViews: [{ id: 'smoke-view', title: '中性烟测视图', sharedFilters: [], readOnly: true }],
    activeStageViewId: 'smoke-view',
  });

  // Minimal DOM stub for panel/index.html running under opaque origin "null"
  type Listener = (ev: unknown) => void;
  const elements = new Map<string, {
    id: string;
    textContent: string;
    value: string;
    listeners: Map<string, Listener[]>;
    addEventListener: (type: string, fn: Listener) => void;
    click: () => void;
  }>();
  const registerEl = (id: string, initialValue = '') => {
    const listeners = new Map<string, Listener[]>();
    const el = {
      id,
      textContent: '',
      value: initialValue,
      listeners,
      addEventListener(type: string, fn: Listener) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      click() {
        for (const fn of listeners.get('click') ?? []) fn({});
      },
    };
    elements.set(id, el);
    return el;
  };
  for (const id of [
    'status',
    'presentation-badge',
    'meta-panel-id',
    'meta-workspace-id',
    'meta-theme',
    'meta-presentation-mode',
    'meta-base-panel',
    'meta-base-datasets',
    'meta-base-workspace',
    'meta-stage-action',
    'btn-toggle-presentation',
    'btn-stage-select',
    'btn-stage-cite',
    'btn-stage-send-canvas',
    'btn-fetch-dataset',
    'btn-fetch-workspace',
    'asset-result',
  ]) {
    registerEl(id);
  }
  registerEl('dataset-rel-path', 'smoke-knowledge/models/sample-cube.glb');
  registerEl('workspace-rel-path', '.phytory/scenes/smoke-scene.json');

  const windowListeners = new Map<string, Listener[]>();
  const fetchedUrls: string[] = [];
  const postedTargetOrigins: string[] = [];
  const handedOffSnapshots: ReportStageCard[] = [];
  let readyCount = 0;

  const iframeWindowProxy = {
    name: 'smoke-sandbox-iframe',
    location: {
      origin: 'null',
      href: 'http://127.0.0.1:4173/domain-packs/smoke-fixture-pack/index.html',
    },
    addEventListener(type: string, fn: Listener) {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    dispatchWindowEvent(type: string, event: unknown) {
      for (const fn of windowListeners.get(type) ?? []) fn(event);
    },
    parent: null as unknown,
  };

  const sendInitToPanel = () => {
    const slice = stageStore.getState().getWorkspaceSlice(wsId);
    const payload = buildIsolatedPanelInitPayload({
      reportId: smokeCard.id,
      sharedFilters: slice.sharedFilters,
      focusedEntity: slice.focusedEntity,
      focused: slice.focusedReportId === smokeCard.id,
      presentationMode: presentationStore.getSnapshot().active,
      workspaceId: wsId,
      packId: smokeCard.packId,
      isolatedPanelUrl: smokeCard.isolatedPanelUrl,
    });
    iframeWindowProxy.dispatchWindowEvent('message', {
      source: parentWindowProxy,
      origin: 'http://127.0.0.1:4173',
      data: {
        type: 'phytory:panel-init',
        panelId: smokeCard.id,
        locale: 'zh',
        projectId: 'proj-smoke',
        payload,
      },
    });
  };

  const dispatchCtx: IsolatedPanelMessageContext = {
    panelId: smokeCard.id,
    iframeWindow: iframeWindowProxy as unknown as Window,
    expectedOrigin: 'http://127.0.0.1:4173',
    onReady: () => {
      readyCount += 1;
      sendInitToPanel();
    },
    onNavigateRoute: () => {},
    onFocusNode: () => {},
    onStageReturn: (rawMessage, transportRejection) => {
      const result = coordinator.handlePanelReturn(
        {
          kind: 'stage',
          workspaceId: wsId,
          card: smokeCard,
          refresh: false,
          onSendReportToCanvas: (snapshotCard) => {
            handedOffSnapshots.push(snapshotCard);
          },
        },
        rawMessage,
        transportRejection,
      );
      if (result.handled && result.event?.type === 'phytory:stage-presentation') {
        sendInitToPanel();
      }
      return result;
    },
  };

  const parentWindowProxy = {
    postMessage(data: unknown, targetOrigin: string) {
      postedTargetOrigins.push(targetOrigin);
      assert.equal(targetOrigin, '*', 'Sandboxed opaque-origin panel must always post with targetOrigin "*"');
      // Mirror HTML structured-clone semantics across the sandboxed iframe boundary
      const clonedData = structuredClone(data);
      dispatchIsolatedPanelMessage(
        {
          source: iframeWindowProxy as unknown as MessageEventSource,
          origin: 'null',
          data: clonedData,
        },
        dispatchCtx,
      );
    },
  };
  iframeWindowProxy.parent = parentWindowProxy;

  const rootAttributes = new Map<string, string>();
  const sandboxContext = vm.createContext({
    window: iframeWindowProxy,
    document: {
      documentElement: {
        setAttribute: (k: string, v: string) => rootAttributes.set(k, v),
        getAttribute: (k: string) => rootAttributes.get(k) ?? null,
      },
      getElementById: (id: string) => elements.get(id) ?? null,
    },
    URL,
    fetch: async (url: string) => {
      fetchedUrls.push(String(url));
      if (String(url).endsWith('.glb')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'model/gltf-binary' }),
          arrayBuffer: async () => new Uint8Array([0x67, 0x6c, 0x54, 0x46]).buffer,
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
        arrayBuffer: async () => Buffer.from('{"sceneId":"scene-1"}', 'utf8').buffer,
      };
    },
  });

  // Execute the real classic deferred scripts bundled inside smoke-fixture-pack.phytorypack in document order
  vm.runInContext(bundledBridgeCode, sandboxContext);
  vm.runInContext(bundledPanelCode, sandboxContext);

  assert.equal(readyCount, 1, 'Panel must complete phytory:panel-ready handshake under opaque origin "null"');
  assert.equal(elements.get('meta-panel-id')?.textContent, 'smoke-stage-panel');
  assert.equal(elements.get('meta-workspace-id')?.textContent, wsId);
  assert.equal(elements.get('meta-presentation-mode')?.textContent, 'false');
  assert.equal(elements.get('meta-base-panel')?.textContent, '/domain-packs/smoke-fixture-pack/');
  assert.equal(elements.get('meta-base-datasets')?.textContent, '/domain-packs/smoke-fixture-pack/datasets/');
  assert.equal(
    elements.get('meta-base-workspace')?.textContent,
    `/domain-packs/smoke-fixture-pack/workspace/${wsId}/`,
  );

  // Spoofed message from non-parent window is ignored
  iframeWindowProxy.dispatchWindowEvent('message', {
    source: { spoofed: true },
    origin: 'https://evil.example',
    data: { type: 'phytory:panel-init', panelId: 'hijacked', payload: { presentationMode: true } },
  });
  assert.equal(elements.get('meta-panel-id')?.textContent, 'smoke-stage-panel');
  assert.equal(elements.get('meta-presentation-mode')?.textContent, 'false');

  // Host theme broadcast synchronizes Workbench Theme cleanly without reload
  iframeWindowProxy.dispatchWindowEvent('message', {
    source: parentWindowProxy,
    origin: 'http://127.0.0.1:4173',
    data: { type: 'phytory:theme-changed', panelId: 'smoke-stage-panel', theme: 'precision-dark', readOnly: true },
  });
  assert.equal(elements.get('meta-theme')?.textContent, 'precision-dark');
  assert.equal(rootAttributes.get('data-theme'), 'precision-dark');

  // Confined dataset & workspace fetches resolve against relative assetBases
  elements.get('btn-fetch-dataset')?.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    fetchedUrls[0],
    'http://127.0.0.1:4173/domain-packs/smoke-fixture-pack/datasets/smoke-knowledge/models/sample-cube.glb',
  );
  assert.match(elements.get('asset-result')?.textContent ?? '', /HTTP 200.*model\/gltf-binary/);

  elements.get('btn-fetch-workspace')?.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    fetchedUrls[1],
    `http://127.0.0.1:4173/domain-packs/smoke-fixture-pack/workspace/${wsId}/.phytory/scenes/smoke-scene.json`,
  );
  assert.match(elements.get('asset-result')?.textContent ?? '', /HTTP 200.*application\/json/);

  // Toggle presentation mode from inside panel -> updates unified presentation state & reflects back via panel-init
  elements.get('btn-toggle-presentation')?.click();
  assert.equal(presentationStore.getSnapshot().active, true);
  assert.equal(presentationStore.getSnapshot().notice, '演示态 · 烟测微面板仅供展示参考');
  assert.equal(elements.get('meta-presentation-mode')?.textContent, 'true');
  assert.match(elements.get('presentation-badge')?.textContent ?? '', /演示态/);

  // Escape key inside sandboxed iframe forwards phytory:stage-presentation active:false and preserves focusedReportId
  let escPrevented = false;
  iframeWindowProxy.dispatchWindowEvent('keydown', {
    key: 'Escape',
    defaultPrevented: false,
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    preventDefault: () => { escPrevented = true; },
  });
  assert.equal(escPrevented, true);
  assert.equal(presentationStore.getSnapshot().active, false);
  assert.equal(presentationStore.getSnapshot().notice, null);
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedReportId, 'smoke-stage-panel');
  assert.equal(elements.get('meta-presentation-mode')?.textContent, 'false');

  // Remaining read-only return buttons (stage-select, stage-cite, stage-send-canvas) also use targetOrigin '*'
  elements.get('btn-stage-select')?.click();
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedEntity?.value, 'SMOKE-01');
  elements.get('btn-stage-cite')?.click();
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).citedReports.length, 1);
  assert.match(stageStore.getState().getWorkspaceSlice(wsId).composerPrefillDraft?.text ?? '', /SMOKE-01/);
  elements.get('btn-stage-send-canvas')?.click();
  assert.equal(handedOffSnapshots.length, 1);
  assert.equal(handedOffSnapshots[0]?.id, 'smoke-stage-panel');
  assert.ok(postedTargetOrigins.every((origin) => origin === '*'));

  // Exact View Replay focus from the snapshot emitted by smoke-fixture-pack/panel/index.html
  resetWorkbenchStore({
    ready: true,
    source: 'project',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    route: 'canvas',
    locale: 'zh',
    projectId: 'proj-panel-snapshot-replay',
    projectName: '面板快照精确回放',
    phytoryWorkspaceId: wsId,
    sessionModeWorkspaceId: wsId,
    sessionModeSessionId: 'sess-panel-replay-1',
    selectedId: null,
    selectedIds: [],
    nodes: [],
    edges: [],
    history: emptyHistory(),
  });
  const sentSnapshot = sendReportCardToCanvas(handedOffSnapshots[0]!, {
    workspaceId: wsId,
    sessionId: 'sess-panel-replay-1',
    stageStore,
  });
  assert.equal(sentSnapshot.ok, true);
  assert.ok(sentSnapshot.nodeId);
  stageStore.getState().focusReport(wsId, null);
  const replayedFromPanelSnapshot = await replayNodeViewInPresentationMode(sentSnapshot.nodeId, {
    refresh: false,
    stageStore,
    presentationStore,
  });
  assert.equal(replayedFromPanelSnapshot.ok, true);
  assert.equal(
    stageStore.getState().getWorkspaceSlice(wsId).focusedReportId,
    'smoke-stage-panel',
    'View Replay of snapshot emitted by smoke panel must focus exact reportPreset id "smoke-stage-panel"',
  );
  presentationStore.exit();
});

test('ADR-0022 E2E (2): Frozen Canvas Composed View Node one-click View Replay enters Presentation Mode, coordinates outer sidebar bridge, exits via Escape, and keeps Canvas snapshot immutable', async () => {
  const wsId = 'ws-replay-present';
  const stageStore = useSessionStageStore;
  stageStore.getState().reset();

  const smokeCard = makeSmokePanelCard();
  stageStore.getState().seedStageState(wsId, {
    loadedOnce: true,
    stageViews: [{ id: 'smoke-view', title: '中性烟测视图', sharedFilters: [], readOnly: true }],
    activeStageViewId: 'smoke-view',
    sharedFilterDefs: [
      {
        key: 'region',
        label: '分组',
        type: 'select',
        required: false,
        options: [{ value: 'R1', label: '分组 R1' }],
      },
    ],
    sharedFilters: { region: 'R1' },
    focusedEntity: { key: 'item_id', value: 'SMOKE-01', label: '中性样本 SMOKE-01' },
  });
  stageStore.getState().seedCards(wsId, [smokeCard]);

  resetWorkbenchStore({
    ready: true,
    source: 'project',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    route: 'canvas',
    locale: 'zh',
    projectId: 'proj-replay-present',
    projectName: '演示回放画布',
    phytoryWorkspaceId: wsId,
    sessionModeWorkspaceId: wsId,
    sessionModeSessionId: 'sess-replay-1',
    selectedId: null,
    selectedIds: [],
    viewport: { x: 40, y: 24, zoom: 1.1 },
    nodes: [],
    edges: [],
    history: emptyHistory(),
  });

  const sent = sendReportCardToCanvas(smokeCard, {
    workspaceId: wsId,
    sessionId: 'sess-replay-1',
    stageStore,
  });
  assert.equal(sent.ok, true);
  assert.ok(sent.nodeId);

  const canvasNode = useWorkbench.getState().nodes.find((n) => n.id === sent.nodeId)!;
  useWorkbench.setState({ selectedId: canvasNode.id, selectedIds: [canvasNode.id] });

  // Verify CanvasReplayContext v1 backward compatibility
  const replayContext = resolveNodeReplayContext(canvasNode, wsId);
  assert.ok(replayContext);
  assert.equal(replayContext.version, 1);
  assert.equal(validateCanvasReplayContext(replayContext).ok, true);

  const frozenSnapshotBefore = JSON.stringify(canvasNode);
  const viewportBefore = { ...useWorkbench.getState().viewport };

  // Drift live Session Mode filters before triggering View Replay
  stageStore.getState().setSharedFilters(wsId, {}, { refresh: false });
  stageStore.getState().setFocusedEntity(wsId, null, { refresh: false });
  stageStore.getState().focusReport(wsId, null);

  const modeSnapshots: boolean[] = [];
  const unsubscribe = subscribeWorkbenchMode(() => {
    modeSnapshots.push(readWorkbenchMode().stagePresentation);
  });

  try {
    // One-click View Replay directly into Presentation Mode
    const replayed = await replayNodeViewInPresentationMode(canvasNode.id, {
      refresh: false,
      presentationNotice: '演示态 · 快照回放展示',
      stageStore,
    });
    assert.equal(replayed.ok, true);
    assert.equal(replayed.presentationMode, true);
    assert.equal(replayed.workspaceId, wsId);
    assert.equal(replayed.sessionId, 'sess-replay-1');

    // Session Mode active, Presentation Mode active, outer sidebar bridge notified
    assert.equal(useWorkbench.getState().route, 'session');
    assert.equal(useWorkbench.getState().recordPresentation, false, 'Canvas read-only presentation must stay false');
    const sliceAfter = stageStore.getState().getWorkspaceSlice(wsId);
    const presentationAfter = workbenchPanelCoordinator.getPresentationState();
    assert.equal(presentationAfter.active, true);
    assert.equal(presentationAfter.notice, '演示态 · 快照回放展示');
    assert.equal(sliceAfter.focusedReportId, 'smoke-stage-panel');
    assert.deepEqual(sliceAfter.sharedFilters, { region: 'R1' });
    assert.equal(sliceAfter.focusedEntity?.value, 'SMOKE-01');
    assert.equal(readWorkbenchMode().stagePresentation, true);
    assert.ok(modeSnapshots.includes(true), 'sidebar-bridge must notify stagePresentation=true');

    // Escape exits Presentation Mode & restores sidebar bridge while preserving focusedReportId
    const exited = handleStagePresentationKeyDown(
      {
        key: 'Escape',
        defaultPrevented: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        target: null,
        preventDefault: () => {},
      },
      () => workbenchPanelCoordinator.exitPresentation(),
    );
    assert.equal(exited, true);
    assert.equal(workbenchPanelCoordinator.getPresentationState().active, false);
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedReportId, 'smoke-stage-panel');
    assert.equal(readWorkbenchMode().stagePresentation, false);

    // Standard View Replay (without presentationMode) keeps 3-pane Session Mode (presentationMode: false)
    useWorkbench.getState().enterCanvasMode();
    const standardReplay = await replayNodeViewInSessionMode(canvasNode.id, {
      refresh: false,
      stageStore,
    });
    assert.equal(standardReplay.ok, true);
    assert.equal(standardReplay.presentationMode, false);
    assert.equal(workbenchPanelCoordinator.getPresentationState().active, false);

    // Original Canvas snapshot node, selection, and viewport remain strictly immutable
    const nodeAfter = useWorkbench.getState().nodes.find((n) => n.id === canvasNode.id)!;
    assert.equal(JSON.stringify(nodeAfter), frozenSnapshotBefore, 'Frozen Canvas snapshot must remain immutable');
    assert.equal(useWorkbench.getState().selectedId, canvasNode.id);
    assert.deepEqual(useWorkbench.getState().viewport, viewportBefore);

    // Guard states fail closed for presentation replay as well
    useWorkbench.setState({ readOnly: true });
    assert.equal((await replayNodeViewInPresentationMode(canvasNode.id, { stageStore })).reason, 'read-only');
    useWorkbench.setState({ readOnly: false, recordPresentation: true });
    assert.equal((await replayNodeViewInPresentationMode(canvasNode.id, { stageStore })).reason, 'presentation');
  } finally {
    unsubscribe();
    stageStore.getState().reset();
    resetWorkbenchStore();
  }
});

test('ADR-0022 E2E (3): smoke-redacted-brief quick task fails closed before confirmation, blocks raw media @path, and dispatches strictly redacted payload to dynamic skill mount & host submit', async () => {
  const { manifest, quickTasksIndex } = loadSmokePackFixtures();
  clearDomainExtensions();
  registerDomainExtension({
    id: manifest.packId,
    name: manifest.name,
    domainMode: manifest.domainMode,
    reportPresets: manifest.workbenchExtensions.reportPresets,
    quickTasks: quickTasksIndex.quickTasks,
  });

  try {
    const rawPrompt = '机构：北辰实验中心\n姓名：张明，手机号：13812345678，参考影像 @scans/raw-01.png 与三维文件 @models/specimen.glb 及表格 @data/summary.csv';

    // 1. Before human confirmation -> fail closed with 0 skill mount & 0 submit calls
    const blockedHost = createInMemoryTurnExecutionPort({
      available: true,
      onCreateSession: async () => 'sess-blocked',
      onMountDynamicDomainSkills: async () => {
        throw new Error('must not call dynamic skill mount before confirmation');
      },
      onSubmitPrompt: async () => {
        throw new Error('must not submit prompt before confirmation');
      },
    });
    await assert.rejects(
      () => runSessionModeTurn({
        sessionId: null,
        turnsCount: 0,
        displayPrompt: rawPrompt,
        outgoingPrompt: rawPrompt,
        agentPreset: 'smoke-neutral',
        quickTaskId: 'smoke-redacted-brief',
        model: 'harness/agent',
        host: blockedHost,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(blockedHost.createCalls.length, 0);
    assert.equal(blockedHost.mountSkillCalls.length, 0);
    assert.equal(blockedHost.submittedPrompts.length, 0);

    // 2. Open & confirm LocalRedactionGate preview via unified policy
    const pendingPreview = openPendingLocalRedactionPreview({
      sourceText: rawPrompt,
      triggeredByQuickTask: true,
      quickTaskTitle: '脱敏摘要',
      meta: null,
    });
    const evaluated = pendingPreview.evaluation;
    const confirmed = confirmPendingLocalRedactionPreview(pendingPreview);
    assert.ok(evaluated.redactedCount >= 5);
    assert.deepEqual(
      evaluated.blockedAttachments.map((item) => item.path).sort(),
      ['models/specimen.glb', 'scans/raw-01.png'],
    );
    assert.doesNotMatch(evaluated.redactedText, /张明|13812345678|北辰实验中心|@scans\/raw-01\.png|@models\/specimen\.glb/);
    assert.match(evaluated.redactedText, /\[LOCAL_MEDIA_OMITTED:png\]/);
    assert.match(evaluated.redactedText, /\[LOCAL_MEDIA_OMITTED:glb\]/);
    assert.match(evaluated.redactedText, /@data\/summary\.csv/);

    // 2b. TOCTOU hash mismatch after confirmation fails closed before any host/mount call
    await assert.rejects(
      () => runSessionModeTurn({
        sessionId: null,
        turnsCount: 0,
        displayPrompt: '篡改后未脱敏：姓名：李四',
        outgoingPrompt: '篡改后未脱敏：姓名：李四',
        agentPreset: 'smoke-neutral',
        quickTaskId: 'smoke-redacted-brief',
        model: 'harness/agent',
        redactionGate: {
          ...confirmed.gate,
          confirmedTextHash: computeConfirmedRedactionTextHash(confirmed.redactedText),
        },
        host: blockedHost,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(blockedHost.createCalls.length, 0);
    assert.equal(blockedHost.mountSkillCalls.length, 0);
    assert.equal(blockedHost.submittedPrompts.length, 0);

    const confirmedHost = createInMemoryTurnExecutionPort({
      available: true,
      onCreateSession: async () => 'sess-smoke-redacted',
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'quick_task_narrow',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'smoke-summary-brief', subdomain: '综合汇总', packId: 'smoke-fixture-pack', summary: '中性摘要' }],
        decisionDurationMs: 4,
        reasonCode: 'ok',
        driver: 'local',
        quickTaskId: req.quickTaskId ?? undefined,
      }),
      onSubmitPrompt: async ({ sessionId }) => {
        confirmedHost.setSessionEvents(
          sessionId,
          [
            { type: 'turn/start', seq: 1, data: { turn: 1 } },
            { type: 'user/message', seq: 2, data: { id: 'u-1', content: evaluated.redactedText } },
            { type: 'assistant/message', seq: 3, data: { message: { id: 'a-1', content: [{ type: 'text', text: '脱敏摘要已生成。' }] } } },
            { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
          ],
          { type: 'session', id: sessionId, cwd: '/ws', agentPreset: 'smoke-neutral' },
        );
        setTimeout(() => {
          confirmedHost.emitSnapshot(sessionId, { openState: 'open', running: true, removed: false, error: null, interaction: null });
          confirmedHost.emitSnapshot(sessionId, { openState: 'open', running: false, removed: false, error: null, interaction: null });
        }, 5);
        return { accepted: true };
      },
    });

    const result = await runSessionModeTurn({
      sessionId: null,
      turnsCount: 0,
      displayPrompt: confirmed.redactedDisplayText,
      outgoingPrompt: confirmed.redactedText,
      agentPreset: 'smoke-neutral',
      quickTaskId: 'smoke-redacted-brief',
      model: 'harness/agent',
      redactionGate: confirmed.gate,
      attachments: [],
      pollDelayMs: () => 10,
      host: confirmedHost,
    });
    assert.equal(result.cancelled, false);
    assert.equal(confirmedHost.mountSkillCalls.length, 1);
    assert.equal(confirmedHost.submittedPrompts.length, 1);
    assert.equal(confirmedHost.mountSkillCalls[0]?.quickTaskId, 'smoke-redacted-brief');
    for (const dispatched of [
      confirmedHost.mountSkillCalls[0]!.prompt,
      confirmedHost.submittedPrompts[0]!.prompt,
    ]) {
      assert.doesNotMatch(dispatched, /张明|13812345678|北辰实验中心|@scans\/raw-01\.png|@models\/specimen\.glb/);
      assert.match(dispatched, /\[LOCAL_MEDIA_OMITTED:png\]/);
      assert.match(dispatched, /\[LOCAL_MEDIA_OMITTED:glb\]/);
    }
    assert.deepEqual(confirmedHost.submittedPrompts[0]?.attachments, []);
  } finally {
    clearDomainExtensions();
  }
});

test('ADR-0022 E2E (4): Cross-pillar UI renders View-Replay-to-Presentation buttons in Drawer & ContextMenu, zero WebGL on Canvas card, wired assetBases in Report Stage, Presentation Mode non-unmount, and smoke-redacted-brief preview', async () => {
  const harness = await harnessPromise;
  const out = await harness.runCrossPillarUiSuite();

  // 1. Canvas Composed View Card stays frozen (zero iframe, zero WebGL/canvas, clean ADR-0009 header)
  assert.doesNotMatch(out.composedCardHtml, /<iframe|<canvas|WebGL/i);
  assert.doesNotMatch(
    out.composedCardHtml,
    /data-drawer-replay-presentation|data-context-replay-presentation|data-drawer-replay-view|data-context-replay-view/,
  );

  // 2. CanvasRightDrawer & NodeContextMenu expose one-click「视角回放并进入演示态」only when mutable
  assert.match(out.drawerMutableHtml, /data-drawer-replay-view=""[^>]*>在会话模式恢复此视角<\/button>/);
  assert.match(out.drawerMutableHtml, /data-drawer-replay-presentation=""[^>]*>视角回放并进入演示态<\/button>/);
  assert.doesNotMatch(out.drawerReadOnlyHtml, /data-drawer-replay-presentation/);
  assert.match(out.menuMutableHtml, /data-context-replay-view=""[^>]*>.*在会话模式恢复此视角/);
  assert.match(out.menuMutableHtml, /data-context-replay-presentation=""[^>]*>.*视角回放并进入演示态/);
  assert.doesNotMatch(out.menuReadOnlyHtml, /data-context-replay-presentation/);

  // 3. ReportStageCard & ReportFocusedView wire workspaceId & assetBases into IsolatedDomainPanel
  assert.match(out.sessionGridHtml, /data-isolated-domain-panel="smoke-stage-panel"/);
  assert.match(out.sessionGridHtml, /data-isolated-has-asset-bases="true"/);
  assert.match(out.sessionGridHtml, /data-isolated-workspace-id="ws-smoke-e2e"/);

  // 4. Presentation Mode keeps IsolatedDomainPanel & SessionChatPane mounted while rendering presentation bar
  assert.match(out.sessionPresentationHtml, /data-stage-presentation="on"/);
  assert.match(out.sessionPresentationHtml, /data-stage-presentation-bar=""/);
  assert.match(out.sessionPresentationHtml, /data-stage-presentation-exit=""/);
  assert.match(out.sessionPresentationHtml, /data-isolated-domain-panel="smoke-stage-panel"/);
  assert.match(out.sessionPresentationHtml, /data-isolated-has-asset-bases="true"/);
  assert.match(out.sessionPresentationHtml, /data-isolated-workspace-id="ws-smoke-e2e"/);
  assert.match(out.sessionPresentationHtml, /sandbox="allow-scripts"/);
  assert.match(out.sessionPresentationHtml, /保留中的草稿文本/, 'SessionChatPane must stay mounted with draft preserved');

  // 5. After exiting Presentation Mode, 3-pane layout restores while preserving focused isolated panel & draft
  assert.match(out.sessionAfterExitHtml, /data-stage-presentation="off"/);
  assert.match(out.sessionAfterExitHtml, /data-isolated-domain-panel="smoke-stage-panel"/);
  assert.match(out.sessionAfterExitHtml, /保留中的草稿文本/);

  // 6. SessionChatPane mounts toggle & dialog shell, and smoke-redacted-brief preview masks PII & blocks raw media
  assert.match(out.sessionChatShellHtml, /data-session-redaction-toggle=""/);
  assert.match(out.sessionChatShellHtml, /data-redaction-gate-dialog="session"/);
  assert.match(out.redactionPreviewHtml, /data-redaction-gate-dialog="session"/);
  assert.match(out.redactionPreviewHtml, /data-redaction-gate-open="true"/);
  assert.match(out.redactionPreviewHtml, /data-redaction-trigger="quick-task"/);
  assert.match(out.redactionPreviewHtml, /data-redaction-payload-preview=""/);
  assert.match(out.redactionPreviewHtml, /data-redaction-blocked-item="scans\/raw-01\.png"/);
  assert.match(out.redactionPreviewHtml, /data-redaction-blocked-item="models\/specimen\.glb"/);
  assert.match(out.redactionPreviewHtml, /\[LOCAL_MEDIA_OMITTED:png\]/);
  assert.match(out.redactionPreviewHtml, /\[LOCAL_MEDIA_OMITTED:glb\]/);
});
