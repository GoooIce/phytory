import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachIsolatedPanelBridge,
  buildIsolatedPanelExportImageResultMessage,
  buildIsolatedPanelInitMessage,
  buildIsolatedPanelStageActionMessage,
  buildIsolatedPanelThemeMessage,
  createPresentationModeStore,
  createWorkbenchPanelCoordinator,
  decodePngDataUrlToBytes,
  exportIsolatedPanelPngDataUrl,
  formatIsolatedPanelCitationFollowupPrompt,
  isPresentationActiveForContext,
  resolveSafeIsolatedPanelUrl,
  type IsolatedPanelBridgeWindow,
  type IsolatedPanelMessageEventLike,
  type StagePresentationKeyEventLike,
} from './isolated-panel-coordinator.ts';
import type {
  ReportFilterDef,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { emptyHistory } from './history.ts';
import { createSessionStageStore, stageWorkspaceKey } from './session-stage-store.ts';
import { createHttpWorkspaceReportsTransport } from './workspace-reports-client.ts';
import { resetWorkbenchStore, useWorkbench } from '../store.ts';

const VALID_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const SHARED_FILTER_DEFS: ReportFilterDef[] = [
  {
    key: 'site',
    label: '中心',
    type: 'select',
    required: false,
    options: [
      { value: 'S1', label: 'S1' },
      { value: 'S2', label: 'S2' },
    ],
  },
];

const PANEL_CARD: ReportStageCard = {
  id: 'mini-topology',
  kind: 'artifact',
  viewId: 'mini-topology',
  title: '关联拓扑微面板',
  badge: '生成式微应用',
  source: 'session_artifact',
  stageViewId: 'linked-view',
  status: 'ready',
  pinned: false,
  stale: false,
  isolatedPanelUrl: '/workspace-assets/ws-coord-1/.phytory/artifacts/mini-topology/index.html',
  provenance: {
    mode: 'generative-artifact',
    artifactId: 'mini-topology',
    scopeId: 'ws-coord-1',
    viewId: 'mini-topology',
    entry: 'index.html',
  },
};

const SECONDARY_CARD: ReportStageCard = {
  id: 'cohort-trend',
  kind: 'preset',
  title: '订阅趋势图',
  badge: 'DUCKDB',
  source: 'workspace_local',
  stageViewId: 'linked-view',
  subscribesTo: { sharedFilters: ['site'], focusEntity: true, focusEntityKey: 'entity_id' },
  status: 'ready',
  pinned: false,
  stale: false,
};

class FakeRuntimeOrigin {
  readonly opaque: boolean;
  readonly id: string;

  constructor(id: string, opaque = true) {
    this.id = id;
    this.opaque = opaque;
  }

  isSameOrigin(other: FakeRuntimeOrigin): boolean {
    return this.id === other.id && this.opaque === other.opaque;
  }

  static from(value: unknown): FakeRuntimeOrigin {
    if (typeof value === 'string') {
      return new FakeRuntimeOrigin(value, value === 'null');
    }
    const rec = value as { __opaqueOriginId?: string; origin?: string };
    if (rec.__opaqueOriginId) {
      return new FakeRuntimeOrigin(rec.__opaqueOriginId, true);
    }
    const origin = typeof rec.origin === 'string' ? rec.origin : 'null';
    return new FakeRuntimeOrigin(origin, origin === 'null');
  }
}

function seedRealWorkbench(overrides: Partial<Parameters<typeof resetWorkbenchStore>[0]> = {}) {
  resetWorkbenchStore({
    ready: true,
    source: 'project',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    route: 'session',
    locale: 'zh',
    theme: 'archival-light',
    projectId: 'proj-coord-1',
    projectName: '协调器实测画布',
    sessionModeWorkspaceId: 'ws-coord-1',
    sessionModeSessionId: 'sess-coord-1',
    phytoryWorkspaceId: 'ws-coord-1',
    nodes: [],
    edges: [],
    history: emptyHistory(),
    ...overrides,
  });
}

test('isolated-panel-coordinator: URL resolution, host->iframe message builders, and folded PNG export', () => {
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('/workspace-assets/ws-1/.phytory/artifacts/demo/index.html', 'http://localhost:3080'),
    {
      src: 'http://localhost:3080/workspace-assets/ws-1/.phytory/artifacts/demo/index.html',
      origin: 'http://localhost:3080',
    },
  );
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('phytory-app://app/workspace-assets/ws-1/.phytory/artifacts/demo/index.html', 'phytory-app://app'),
    {
      src: 'phytory-app://app/workspace-assets/ws-1/.phytory/artifacts/demo/index.html',
      origin: 'phytory-app://app',
    },
  );
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('https://evil.example.com/panel.html', 'http://localhost:3080'),
    { src: null, origin: '' },
  );
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('javascript:alert(1)', 'http://localhost:3080'),
    { src: null, origin: '' },
  );
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('/workspace-assets/ws-1/.phytory/artifacts/demo/index.html', null),
    { src: '/workspace-assets/ws-1/.phytory/artifacts/demo/index.html', origin: '' },
  );
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('//evil.example.com/panel.html', null),
    { src: null, origin: '' },
  );

  // Message builders normalize theme and validate stage actions
  assert.deepEqual(
    buildIsolatedPanelThemeMessage('demo-panel', 'command-dark'),
    { type: 'phytory:theme-changed', panelId: 'demo-panel', theme: 'command-dark', readOnly: true },
  );
  assert.deepEqual(
    buildIsolatedPanelThemeMessage('demo-panel', 'invalid-theme' as never),
    { type: 'phytory:theme-changed', panelId: 'demo-panel', theme: 'archival-light', readOnly: true },
  );
  assert.deepEqual(
    buildIsolatedPanelInitMessage({
      panelId: 'demo-panel',
      locale: 'zh',
      theme: 'precision-dark',
      projectId: 'proj-1',
      payload: { reportId: 'demo-panel', readOnly: true },
    }),
    {
      type: 'phytory:panel-init',
      panelId: 'demo-panel',
      locale: 'zh',
      theme: 'precision-dark',
      projectId: 'proj-1',
      payload: { reportId: 'demo-panel', readOnly: true },
    },
  );
  assert.deepEqual(
    buildIsolatedPanelStageActionMessage('demo-panel', {
      id: 'act-1',
      action: 'focus_report',
      params: { layer: 'top' },
    }),
    {
      type: 'phytory:stage-action',
      panelId: 'demo-panel',
      action: 'focus_report',
      params: { layer: 'top' },
      readOnly: true,
    },
  );
  assert.equal(
    buildIsolatedPanelStageActionMessage('demo-panel', {
      id: 'act-bad',
      action: 'invalid_action',
      params: {},
    }),
    null,
  );

  // PNG base64 decoding & injectable download hook
  const decoded = decodePngDataUrlToBytes(VALID_PNG_DATA_URL);
  assert.ok(decoded && decoded.byteLength > 0);
  assert.equal(decodePngDataUrlToBytes('data:image/jpeg;base64,AAAA'), null);
  assert.equal(decodePngDataUrlToBytes('data:image/png;base64,short'), null);

  const downloads: Array<{ filename: string; bytes: Uint8Array }> = [];
  const exported = exportIsolatedPanelPngDataUrl('fig-1.png', VALID_PNG_DATA_URL, (filename, bytes) => {
    downloads.push({ filename, bytes });
    return { ok: true };
  });
  assert.deepEqual(exported, { ok: true, filename: 'fig-1.png' });
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0]?.filename, 'fig-1.png');
  assert.equal(downloads[0]?.bytes.byteLength, decoded.byteLength);

  const badExport = exportIsolatedPanelPngDataUrl('bad.png', 'not-a-png', () => ({ ok: true }));
  assert.equal(badExport.ok, false);
  assert.equal(downloads.length, 1);

  assert.deepEqual(
    buildIsolatedPanelExportImageResultMessage('demo-panel', { ok: true, filename: 'fig-1.png' }),
    { type: 'phytory:export-image-result', panelId: 'demo-panel', ok: true, filename: 'fig-1.png', readOnly: true },
  );
  assert.deepEqual(
    buildIsolatedPanelExportImageResultMessage('demo-panel', { ok: false, filename: 'fig-1.png', error: 'disk full' }),
    { type: 'phytory:export-image-result', panelId: 'demo-panel', ok: false, filename: 'fig-1.png', error: 'disk full', readOnly: true },
  );
});

test('isolated-panel-coordinator: opaque origin pinning, bridge lifecycle stability, and host-shell navigation against real stores', () => {
  seedRealWorkbench({
    nodes: [
      {
        id: 'node-42',
        position: { x: 100, y: 120 },
        data: { kind: 'thought', question: 'Q42', response: 'A42', status: 'done' },
      } as never,
    ],
  });
  try {
    const wsId = 'ws-coord-1';
    const stageStore = createSessionStageStore();
    stageStore.getState().seedCards(wsId, [PANEL_CARD, SECONDARY_CARD]);
    stageStore.getState().seedStageState(wsId, {
      loadedOnce: true,
      sharedFilterDefs: SHARED_FILTER_DEFS,
    });

    const downloads: Array<{ filename: string; bytes: Uint8Array }> = [];
    const coordinator = createWorkbenchPanelCoordinator({
      workbenchStore: useWorkbench,
      stageStore,
      presentationStore: createPresentationModeStore(),
      getRuntimeOriginCtor: () => FakeRuntimeOrigin,
      downloadPngBytes: (filename, bytes) => {
        downloads.push({ filename, bytes });
        return { ok: true };
      },
    });

    const postedToIframe: Array<{ msg: unknown; targetOrigin: string }> = [];
    const iframeWindow = {
      postMessage(msg: unknown, targetOrigin: string) {
        postedToIframe.push({ msg, targetOrigin });
      },
    } as unknown as Window;

    let readyCount = 0;
    const panelIdRef = { current: PANEL_CARD.id };
    const pinnedOpaqueOriginRef = { current: null };
    const onStageReturnRef = {
      current: (rawMessage: unknown, transportRejection?: { panelId: string; type: string; error: string }) =>
        coordinator.handlePanelReturn(
          { kind: 'stage', workspaceId: wsId, card: PANEL_CARD, refresh: false },
          rawMessage,
          transportRejection,
        ),
    };

    const messageListeners = new Set<(event: MessageEvent<unknown>) => void>();
    let addMessageListenerCount = 0;
    let removeMessageListenerCount = 0;
    const fakeHostWindow: IsolatedPanelBridgeWindow = {
      addEventListener(_type, listener) {
        addMessageListenerCount += 1;
        messageListeners.add(listener);
      },
      removeEventListener(_type, listener) {
        removeMessageListenerCount += 1;
        messageListeners.delete(listener);
      },
    };

    const dispose = attachIsolatedPanelBridge(fakeHostWindow, {
      expectedOrigin: 'http://localhost:3080',
      getIframeWindow: () => iframeWindow,
      panelIdRef,
      pinnedOpaqueOriginRef,
      runtimeOriginCtor: FakeRuntimeOrigin,
      onReady: () => {
        readyCount += 1;
      },
      onNavigateRoute: (route) => useWorkbench.getState().setRoute(route),
      onFocusNode: (nodeId) => {
        useWorkbench.getState().enterCanvasMode();
        useWorkbench.getState().focusNode(nodeId);
      },
      onStageReturnRef,
    });

    assert.equal(addMessageListenerCount, 1);
    assert.equal(removeMessageListenerCount, 0);

    const emitMessage = (event: IsolatedPanelMessageEventLike & { __opaqueOriginId?: string }) => {
      for (const listener of messageListeners) listener(event as unknown as MessageEvent<unknown>);
    };

    // 1. panel-ready pins opaque origin-A
    emitMessage({
      source: iframeWindow,
      origin: 'null',
      data: { type: 'phytory:panel-ready' },
      __opaqueOriginId: 'origin-A',
    });
    assert.equal(readyCount, 1);
    assert.ok(pinnedOpaqueOriginRef.current !== null);

    // 2. Host-shell navigate-route & focus-node update real useWorkbench store
    emitMessage({
      source: iframeWindow,
      origin: 'null',
      data: { type: 'phytory:navigate-route', route: 'aux', readOnly: true },
      __opaqueOriginId: 'origin-A',
    });
    assert.equal(useWorkbench.getState().route, 'aux');

    emitMessage({
      source: iframeWindow,
      origin: 'null',
      data: { type: 'phytory:focus-node', nodeId: 'node-42', readOnly: true },
      __opaqueOriginId: 'origin-A',
    });
    assert.equal(useWorkbench.getState().route, 'canvas');
    assert.equal(useWorkbench.getState().selectedId, 'node-42');

    // 3. Benign third-party broadcast is ignored without recording a notice
    emitMessage({
      source: iframeWindow,
      origin: 'null',
      data: { type: 'thirdPartyExtensionPing', enabled: true },
      __opaqueOriginId: 'origin-A',
    });
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length, 0);

    // 4. Spoofed opaque origin-B is rejected fail-closed and records a fallback notice
    emitMessage({
      source: iframeWindow,
      origin: 'null',
      data: {
        type: 'phytory:stage-select',
        panelId: PANEL_CARD.id,
        sharedFilters: { site: 'S2' },
        readOnly: true,
      },
      __opaqueOriginId: 'origin-B',
    });
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).sharedFilters.site, undefined);
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length, 1);

    // 5. Same opaque origin-A still succeeds on export-image and posts ack back to iframe
    emitMessage({
      source: iframeWindow,
      origin: 'null',
      data: {
        type: 'phytory:stage-export-image',
        panelId: PANEL_CARD.id,
        filename: 'view.png',
        dataUrl: VALID_PNG_DATA_URL,
        mimeType: 'image/png',
        readOnly: true,
      },
      __opaqueOriginId: 'origin-A',
    });
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0]?.filename, 'view.png');
    assert.deepEqual(postedToIframe[0], {
      msg: {
        type: 'phytory:export-image-result',
        panelId: PANEL_CARD.id,
        ok: true,
        filename: 'view.png',
        readOnly: true,
      },
      targetOrigin: '*',
    });

    dispose();
    assert.equal(removeMessageListenerCount, 1);
  } finally {
    resetWorkbenchStore();
  }
});

test('isolated-panel-coordinator: unified Presentation Mode state machine and modal-aware Escape gating against real stores', () => {
  seedRealWorkbench();
  try {
    const wsId = 'ws-coord-1';
    const stageStore = createSessionStageStore();
    const presentationStore = createPresentationModeStore();
    let openModalDialog = false;
    const keyDownListeners = new Set<(event: StagePresentationKeyEventLike) => void>();

    const coordinator = createWorkbenchPanelCoordinator({
      workbenchStore: useWorkbench,
      stageStore,
      presentationStore,
      addWindowKeyDownListener: (listener) => {
        keyDownListeners.add(listener);
        return () => {
          keyDownListeners.delete(listener);
        };
      },
      hasOpenModalDialog: () => openModalDialog,
    });

    let notifications = 0;
    const off = coordinator.subscribePresentation(() => {
      notifications += 1;
    });

    // Referentially stable snapshot across reads
    const s0 = coordinator.getPresentationState();
    assert.strictEqual(coordinator.getPresentationState(), s0);
    assert.equal(s0.active, false);

    // Empty stage guard refuses to enter Presentation Mode without explicit reportId
    assert.equal(coordinator.enterStagePresentation(wsId), false);
    assert.equal(coordinator.getPresentationState().active, false);
    assert.equal(notifications, 0);

    // Seeding cards lets stage enter Presentation Mode and auto-focus primary isolated panel over plain card
    stageStore.getState().seedCards(wsId, [SECONDARY_CARD, PANEL_CARD]);
    assert.equal(coordinator.enterStagePresentation(wsId, { notice: '演示态 · 仅用于结构展示' }), true);
    assert.equal(notifications, 1);
    const s1 = coordinator.getPresentationState();
    assert.equal(s1.active, true);
    assert.equal(s1.kind, 'stage');
    assert.equal(s1.workspaceKey, stageWorkspaceKey(wsId));
    assert.equal(s1.reportId, PANEL_CARD.id);
    assert.equal(s1.notice, '演示态 · 仅用于结构展示');
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedReportId, PANEL_CARD.id);
    assert.equal(isPresentationActiveForContext(s1, { route: 'session', workspaceId: wsId }), true);
    assert.equal(isPresentationActiveForContext(s1, { route: 'session', workspaceId: 'ws-other' }), false);
    assert.equal(isPresentationActiveForContext(s1, { route: 'canvas', workspaceId: wsId }), false);

    // Escape listener respects open modal dialog and open <details> before exiting
    const disposeEsc = coordinator.attachPresentationEscapeListener();
    const fireKey = (partial: Partial<StagePresentationKeyEventLike>) => {
      let prevented = false;
      const ev: StagePresentationKeyEventLike = {
        key: 'Escape',
        defaultPrevented: false,
        isComposing: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        target: null,
        preventDefault: () => { prevented = true; },
        ...partial,
      };
      for (const listener of keyDownListeners) listener(ev);
      return { prevented };
    };

    // Modal open -> Escape does NOT exit Presentation Mode and does NOT call preventDefault
    openModalDialog = true;
    const modalEsc = fireKey({});
    assert.equal(modalEsc.prevented, false);
    assert.equal(coordinator.getPresentationState().active, true);

    // Open <details> -> first Escape closes <details> only without exiting Presentation Mode
    openModalDialog = false;
    const fakeDetails = { tagName: 'DETAILS', open: true };
    const detailsEsc = fireKey({ composedPath: () => [fakeDetails] });
    assert.equal(detailsEsc.prevented, true);
    assert.equal(fakeDetails.open, false);
    assert.equal(coordinator.getPresentationState().active, true);

    // Plain Escape -> exits Presentation Mode while preserving focusedReportId
    const plainEsc = fireKey({});
    assert.equal(plainEsc.prevented, true);
    assert.equal(coordinator.getPresentationState().active, false);
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedReportId, PANEL_CARD.id);
    disposeEsc();

    // Reconciling with invalidated route or invalidated workspace auto-exits stage presentation cleanly
    assert.equal(coordinator.enterStagePresentation(wsId), true);
    assert.equal(coordinator.reconcilePresentationContext({ route: 'session', workspaceId: wsId }), false);
    assert.equal(coordinator.getPresentationState().active, true);
    assert.equal(coordinator.reconcilePresentationContext({ route: 'canvas', workspaceId: wsId }), true);
    assert.equal(coordinator.getPresentationState().active, false);

    assert.equal(coordinator.enterStagePresentation(wsId), true);
    assert.equal(coordinator.reconcilePresentationContext({ route: 'session', workspaceId: 'ws-other' }), true);
    assert.equal(coordinator.getPresentationState().active, false);

    // Unsafe notice text is sanitized to null
    assert.equal(coordinator.enterStagePresentation(wsId, { notice: '<script>alert(1)</script>' }), true);
    assert.equal(coordinator.getPresentationState().notice, null);

    off();
  } finally {
    resetWorkbenchStore();
  }
});

test('isolated-panel-coordinator: unified return executor handles all stage return actions cleanly against real stores', async () => {
  const wsId = 'ws-q9';
  seedRealWorkbench({
    route: 'session',
    locale: 'zh',
    sessionModeWorkspaceId: wsId,
    phytoryWorkspaceId: wsId,
  });
  try {
    const queriedReportIds: string[] = [];
    const stageStore = createSessionStageStore(
      createHttpWorkspaceReportsTransport({
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.includes('/query')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as { reportId?: string };
            if (body.reportId) queriedReportIds.push(body.reportId);
            return new Response(
              JSON.stringify({ ok: true, fingerprint: 'fp-1', card: SECONDARY_CARD }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ ok: true, cards: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      }),
    );
    stageStore.getState().seedCards(wsId, [PANEL_CARD, SECONDARY_CARD]);
    stageStore.getState().seedStageState(wsId, {
      loadedOnce: true,
      activeStageViewId: 'linked-view',
      stageViews: [
        {
          id: 'linked-view',
          title: '联动视角',
          sharedFilters: SHARED_FILTER_DEFS,
          cards: [
            { reportId: PANEL_CARD.id, span: 'wide', order: 1 },
            { reportId: SECONDARY_CARD.id, span: 'compact', order: 2 },
          ],
          readOnly: true,
        },
      ],
      sharedFilterDefs: SHARED_FILTER_DEFS,
    });

    const downloads: Array<{ filename: string; bytes: Uint8Array }> = [];
    const coordinator = createWorkbenchPanelCoordinator({
      workbenchStore: useWorkbench,
      stageStore,
      presentationStore: createPresentationModeStore(),
      downloadPngBytes: (filename, bytes) => {
        downloads.push({ filename, bytes });
        return { ok: true };
      },
    });
    const stageTarget = {
      kind: 'stage' as const,
      workspaceId: wsId,
      card: PANEL_CARD,
    };

    // 1. stage-select persists BOTH focusEntity AND sharedFilters AND triggers consolidated refresh
    const stageSelect = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-select',
      panelId: PANEL_CARD.id,
      focusEntity: { key: 'entity_id', value: 'ENT-99', label: '实体 ENT-99' },
      sharedFilters: { site: 'S2' },
    });
    assert.equal(stageSelect.handled, true);
    await new Promise((r) => setTimeout(r, 20));
    const afterSelect = stageStore.getState().getWorkspaceSlice(wsId);
    assert.equal(afterSelect.focusedEntity?.value, 'ENT-99');
    assert.equal(afterSelect.sharedFilters.site, 'S2');
    assert.equal(afterSelect.fallbackNotices.length, 0);
    assert.deepEqual(queriedReportIds, [SECONDARY_CARD.id]);

    // 2. Undeclared sharedFilter fails closed AND records inline stage fallbackNotice without duplicate toast
    const rejectedSelect = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-select',
      panelId: PANEL_CARD.id,
      sharedFilters: { undeclared_key: 'bad' },
    });
    assert.equal(rejectedSelect.handled, false);
    assert.equal(rejectedSelect.rejected, true);
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).sharedFilters.site, 'S2');
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length, 1);
    assert.equal(useWorkbench.getState().toasts.length, 0);

    // 3. stage-presentation enters & exits unified stage presentation mode
    const presentOn = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-presentation',
      panelId: PANEL_CARD.id,
      active: true,
      notice: '演示提示',
    });
    assert.equal(presentOn.handled, true);
    assert.equal(coordinator.getPresentationState().active, true);
    assert.equal(coordinator.getPresentationState().notice, '演示提示');

    const presentOff = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-presentation',
      panelId: PANEL_CARD.id,
      active: false,
    });
    assert.equal(presentOff.handled, true);
    assert.equal(coordinator.getPresentationState().active, false);

    // 4. stage-export-image downloads PNG and emits bilingual success toast
    const stageExport = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-export-image',
      panelId: PANEL_CARD.id,
      filename: 'ext-fig.png',
      dataUrl: VALID_PNG_DATA_URL,
      mimeType: 'image/png',
    });
    assert.equal(stageExport.handled, true);
    assert.equal(stageExport.exportResult?.ok, true);
    assert.equal(downloads.at(-1)?.filename, 'ext-fig.png');
    assert.equal(useWorkbench.getState().toasts.at(-1)?.kind, 'success');
    assert.equal(useWorkbench.getState().toasts.at(-1)?.text, '已导出 ext-fig.png');

    // 5. stage-send-canvas creates real Canvas Composed View Node + undoable toast, then deduplicates + jumps to canvas
    const sendCanvasPayload = {
      type: 'phytory:stage-send-canvas',
      panelId: PANEL_CARD.id,
      report: {
        id: 'ext-snap-q9',
        title: '隔离面板快照',
        blocks: [{ id: 'b1', kind: 'summary', title: '结论', markdown: '共 4 项结果。' }],
      },
    };
    const send1 = coordinator.handlePanelReturn(stageTarget, sendCanvasPayload);
    assert.equal(send1.handled, true);
    assert.equal(useWorkbench.getState().nodes.length, 1);
    const createdNodeId = useWorkbench.getState().nodes[0]?.id;
    assert.ok(createdNodeId);
    assert.equal(stageStore.getState().lastCanvasHandoff?.nodeId, createdNodeId);
    const toast1 = useWorkbench.getState().toasts.at(-1);
    assert.equal(toast1?.kind, 'success');
    assert.equal(toast1?.actionLabel, '去画布查看');
    assert.equal(toast1?.undoable, true);
    assert.equal(useWorkbench.getState().route, 'session');

    const send2 = coordinator.handlePanelReturn(stageTarget, sendCanvasPayload);
    assert.equal(send2.handled, true);
    assert.equal(useWorkbench.getState().nodes.length, 1, 'Duplicate stage-send-canvas must deduplicate');
    assert.equal(useWorkbench.getState().route, 'canvas', 'Deduplicated handoff jumps directly to Canvas');
    assert.equal(useWorkbench.getState().selectedId, createdNodeId);

    // 6. Session Mode stage-cite attaches citation chip + draft-only prefill
    useWorkbench.getState().setRoute('session');
    const stageCite = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-cite',
      panelId: PANEL_CARD.id,
      citation: { title: '实体 ENT-99', summary: '位于关键模块', entityId: 'ENT-99' },
      draftPrompt: '请结合 S2 口径分析 ENT-99',
    });
    assert.equal(stageCite.handled, true);
    const afterCite = stageStore.getState().getWorkspaceSlice(wsId);
    assert.equal(afterCite.citedReports.length, 1);
    assert.equal(afterCite.composerPrefillDraft?.text, '请结合 S2 口径分析 ENT-99');
  } finally {
    resetWorkbenchStore();
  }
});

test('isolated-panel-coordinator: fail-closed empty allowlist, English toasts, read-only handoff, and export error ack', () => {
  const wsId = 'ws-empty-defs';
  seedRealWorkbench({
    route: 'session',
    locale: 'en',
    readOnly: true,
    sessionModeWorkspaceId: wsId,
    phytoryWorkspaceId: wsId,
  });
  try {
    const stageStore = createSessionStageStore();
    stageStore.getState().seedCards(wsId, [PANEL_CARD]);
    stageStore.getState().seedStageState(wsId, {
      loadedOnce: true,
      sharedFilterDefs: [],
      stageViews: [],
    });

    let downloadFailMessage: string | null = null;
    const coordinator = createWorkbenchPanelCoordinator({
      workbenchStore: useWorkbench,
      stageStore,
      presentationStore: createPresentationModeStore(),
      downloadPngBytes: () => (
        downloadFailMessage ? { ok: false, error: downloadFailMessage } : { ok: true }
      ),
    });
    const stageTarget = {
      kind: 'stage' as const,
      workspaceId: wsId,
      card: PANEL_CARD,
    };

    // Empty sharedFilterDefs fails closed on undeclared sharedFilters
    const undeclaredRes = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-select',
      panelId: PANEL_CARD.id,
      sharedFilters: { rogue: 'x' },
    });
    assert.equal(undeclaredRes.handled, false);
    assert.equal(undeclaredRes.rejected, true);
    assert.deepEqual(stageStore.getState().getWorkspaceSlice(wsId).sharedFilters, {});
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length, 1);
    assert.equal(useWorkbench.getState().toasts.length, 0);

    // Focus-entity-only still passes when sharedFilterDefs is empty
    const focusOnlyRes = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-select',
      panelId: PANEL_CARD.id,
      focusEntity: { key: 'id', value: 'ITEM-7' },
    });
    assert.equal(focusOnlyRes.handled, true);
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedEntity?.value, 'ITEM-7');

    // Read-only canvas stage-send-canvas emits error toast and records fallback notice
    const beforeNotices = stageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length;
    const roSend = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-send-canvas',
      panelId: PANEL_CARD.id,
      report: {
        id: 'ro-snap',
        title: 'Read-only Snapshot',
        blocks: [{ id: 'b1', kind: 'summary', markdown: 'Blocked in read-only' }],
      },
    });
    assert.equal(roSend.handled, false);
    assert.equal(roSend.rejected, true);
    assert.equal(useWorkbench.getState().toasts.at(-1)?.kind, 'error');
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).fallbackNotices.length, beforeNotices + 1);

    // English success toast on handoff & PNG export
    useWorkbench.setState({ readOnly: false });
    const okSend = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-send-canvas',
      panelId: PANEL_CARD.id,
      report: {
        id: 'en-snap',
        title: 'English Snapshot',
        blocks: [{ id: 'b1', kind: 'summary', markdown: 'Ready' }],
      },
    });
    assert.equal(okSend.handled, true);
    assert.equal(useWorkbench.getState().toasts.at(-1)?.text, 'Sent report "English Snapshot" to canvas.');
    assert.equal(useWorkbench.getState().toasts.at(-1)?.actionLabel, 'View on Canvas');

    const okExport = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:stage-export-image',
      panelId: PANEL_CARD.id,
      filename: 'figure.png',
      dataUrl: VALID_PNG_DATA_URL,
      mimeType: 'image/png',
    });
    assert.equal(okExport.handled, true);
    assert.equal(useWorkbench.getState().toasts.at(-1)?.text, 'Exported figure.png');

    // Download failure returns ok:false ack to iframe via dispatchPanelMessage
    downloadFailMessage = 'Download blocked';
    const postedAcks: unknown[] = [];
    const fakeWin = {
      postMessage(msg: unknown) {
        postedAcks.push(msg);
      },
    } as unknown as Window;
    const failExportDispatch = coordinator.dispatchPanelMessage(
      {
        source: fakeWin,
        origin: 'null',
        data: {
          type: 'phytory:stage-export-image',
          panelId: PANEL_CARD.id,
          filename: 'fail.png',
          dataUrl: VALID_PNG_DATA_URL,
          mimeType: 'image/png',
        },
      },
      {
        panelId: PANEL_CARD.id,
        iframeWindow: fakeWin,
        expectedOrigin: 'http://localhost:3080',
        onReady: () => {},
        onStageReturn: (raw, rejection) => coordinator.handlePanelReturn(stageTarget, raw, rejection),
      },
    );
    assert.equal(failExportDispatch.handled, true);
    assert.deepEqual(postedAcks[0], {
      type: 'phytory:export-image-result',
      panelId: PANEL_CARD.id,
      ok: false,
      filename: 'fail.png',
      error: 'Download blocked',
      readOnly: true,
    });
    assert.equal(useWorkbench.getState().toasts.at(-1)?.kind, 'error');
    assert.equal(useWorkbench.getState().toasts.at(-1)?.text, 'Download blocked');

    // Unsupported phytory:send-prompt fails closed
    const forbiddenPrompt = coordinator.handlePanelReturn(stageTarget, {
      type: 'phytory:send-prompt',
      panelId: PANEL_CARD.id,
      prompt: 'auto run tool',
    });
    assert.equal(forbiddenPrompt.handled, false);
    assert.equal(forbiddenPrompt.rejected, true);
  } finally {
    resetWorkbenchStore();
  }
});

test('isolated-panel-coordinator: 3-theme CSS tokens, surface-scoped Canvas stage-cite/stage-prefill isolation, and read-only phytory:stage-action-request', () => {
  const wsId = 'ws-artifact-bridge';
  seedRealWorkbench({
    route: 'canvas',
    locale: 'zh',
    sessionModeWorkspaceId: wsId,
    phytoryWorkspaceId: wsId,
  });
  try {
    const stageStore = createSessionStageStore();
    stageStore.getState().seedCards(wsId, [PANEL_CARD, SECONDARY_CARD]);
    stageStore.getState().seedStageState(wsId, {
      loadedOnce: true,
      sharedFilterDefs: SHARED_FILTER_DEFS,
    });

    const coordinator = createWorkbenchPanelCoordinator({
      workbenchStore: useWorkbench,
      stageStore,
      presentationStore: createPresentationModeStore(),
    });

    // 1. 3-theme token maps injected on init and theme-changed when includeThemeTokens is enabled
    const initWithTokens = buildIsolatedPanelInitMessage({
      panelId: PANEL_CARD.id,
      locale: 'zh',
      theme: 'precision-dark',
      projectId: 'proj-1',
      payload: { readOnly: true },
      includeThemeTokens: true,
    });
    assert.equal(initWithTokens.theme, 'precision-dark');
    assert.equal(initWithTokens.themeTokens?.colorScheme, 'dark');
    assert.ok(initWithTokens.themeTokens?.variables['--wb-surface']);
    assert.deepEqual(
      Object.keys(initWithTokens.allThemeTokens ?? {}),
      ['archival-light', 'precision-dark', 'command-dark'],
    );

    const themeChangedWithTokens = buildIsolatedPanelThemeMessage(PANEL_CARD.id, 'command-dark', {
      includeThemeTokens: true,
    });
    assert.equal(themeChangedWithTokens.theme, 'command-dark');
    assert.equal(themeChangedWithTokens.themeTokens?.colorScheme, 'dark');
    assert.ok(themeChangedWithTokens.themeTokens?.variables['--wb-accent']);

    // 2. Canvas-scoped target routes BOTH phytory:stage-prefill AND phytory:stage-cite (with & without draftPrompt)
    //    locally without touching Session Mode's composerPrefillDraft or citedReports
    const canvasDrafts: string[] = [];
    const canvasTarget = {
      kind: 'stage' as const,
      workspaceId: wsId,
      card: PANEL_CARD,
      sharedFilterDefs: SHARED_FILTER_DEFS,
      onPrefillFollowup: (draftPrompt: string) => {
        canvasDrafts.push(draftPrompt);
        return true;
      },
      onCite: (_event: unknown, meta: { formattedFollowupPrompt: string }) => {
        canvasDrafts.push(meta.formattedFollowupPrompt);
        return true;
      },
    };

    const canvasPrefill = coordinator.handlePanelReturn(canvasTarget, {
      type: 'phytory:stage-prefill',
      panelId: PANEL_CARD.id,
      draftPrompt: '请解释涡量峰值在 t < 1.2s 处的突变原因',
    });
    assert.equal(canvasPrefill.handled, true);

    const canvasCiteWithPrompt = coordinator.handlePanelReturn(canvasTarget, {
      type: 'phytory:stage-cite',
      panelId: PANEL_CARD.id,
      citation: {
        title: '涡核 #4',
        summary: 'Re=2400 下衰减率异常升高',
        entityId: 'V-4',
        fields: { Re: 2400, decay: 0.42 },
      },
      draftPrompt: '请结合上游边界条件复核涡核 #4',
    });
    assert.equal(canvasCiteWithPrompt.handled, true);

    const canvasCiteWithoutPrompt = coordinator.handlePanelReturn(canvasTarget, {
      type: 'phytory:stage-cite',
      panelId: PANEL_CARD.id,
      citation: {
        title: '涡核 #7',
        summary: '能量耗散率显著低于基线',
        entityLabel: '主涡核 7',
      },
    });
    assert.equal(canvasCiteWithoutPrompt.handled, true);

    assert.equal(canvasDrafts.length, 3);
    assert.equal(canvasDrafts[0], '请解释涡量峰值在 t < 1.2s 处的突变原因');
    assert.match(canvasDrafts[1]!, /\[涡核 #4\]/);
    assert.match(canvasDrafts[1]!, /Re=2400/);
    assert.match(canvasDrafts[1]!, /请结合上游边界条件复核涡核 #4/);
    assert.equal(
      canvasDrafts[2],
      formatIsolatedPanelCitationFollowupPrompt({
        type: 'phytory:stage-cite',
        panelId: PANEL_CARD.id,
        citation: { title: '涡核 #7', summary: '能量耗散率显著低于基线', entityLabel: '主涡核 7' },
        readOnly: true,
      }),
    );

    // Zero Session Mode leakage!
    const sliceAfterCanvas = stageStore.getState().getWorkspaceSlice(wsId);
    assert.equal(sliceAfterCanvas.composerPrefillDraft, null);
    assert.equal(sliceAfterCanvas.citedReports.length, 0);

    // Read-only target blocks both stage-prefill and stage-cite
    const roTarget = { ...canvasTarget, readOnly: true };
    const roCite = coordinator.handlePanelReturn(roTarget, {
      type: 'phytory:stage-cite',
      panelId: PANEL_CARD.id,
      citation: { title: '涡核 #4', summary: '只读态不得派发追问' },
      draftPrompt: 'blocked',
    });
    assert.equal(roCite.handled, false);
    assert.equal(roCite.rejected, true);
    assert.equal(canvasDrafts.length, 3);

    // 3. Session Mode stage target prefills Session composer and executes real stage actions on real stageStore
    const sessionTarget = {
      kind: 'stage' as const,
      workspaceId: wsId,
      card: PANEL_CARD,
      sharedFilterDefs: SHARED_FILTER_DEFS,
      refresh: false,
    };
    const prefillRes = coordinator.handlePanelReturn(sessionTarget, {
      type: 'phytory:stage-prefill',
      panelId: PANEL_CARD.id,
      draftPrompt: '请对比两条基线曲线',
    });
    assert.equal(prefillRes.handled, true);
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).composerPrefillDraft?.text, '请对比两条基线曲线');
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).citedReports.length, 0);

    const actionRes = coordinator.handlePanelReturn(sessionTarget, {
      type: 'phytory:stage-action-request',
      panelId: PANEL_CARD.id,
      stageAction: {
        action: 'focus_report',
        reportId: SECONDARY_CARD.id,
      },
    });
    assert.equal(actionRes.handled, true);
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).focusedReportId, SECONDARY_CARD.id);

    const unknownAction = coordinator.handlePanelReturn(sessionTarget, {
      type: 'phytory:stage-action-request',
      panelId: PANEL_CARD.id,
      stageAction: {
        action: 'delete_workspace',
      },
    });
    assert.equal(unknownAction.handled, false);
    assert.equal(unknownAction.rejected, true);
  } finally {
    resetWorkbenchStore();
  }
});

test('isolated-panel-coordinator: phytory:stage-read-asset mediates confined workspace reads via parseConfinedAssetPathname and rejects traversal, ledgers, and non-whitelisted files', async () => {
  seedRealWorkbench();
  try {
    const coordinator = createWorkbenchPanelCoordinator({
      workbenchStore: useWorkbench,
      stageStore: createSessionStageStore(),
      presentationStore: createPresentationModeStore(),
    });
    const replies: Array<Record<string, unknown>> = [];
    const fetchedUrls: string[] = [];

    const fakeWin = {
      postMessage(msg: Record<string, unknown>) {
        replies.push(msg);
      },
    } as unknown as Window;

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      return new Response('t,val\n0,1.25\n1,NA\n', {
        status: 200,
        headers: { 'content-type': 'text/csv; charset=utf-8' },
      });
    }) as typeof fetch;

    // 1. Valid confined CSV read succeeds and replies to pinned child WindowProxy
    const okDispatch = coordinator.dispatchPanelMessage(
      {
        source: fakeWin,
        origin: 'null',
        data: {
          type: 'phytory:stage-read-asset',
          panelId: 'artifact-flow',
          requestId: 'req-1',
          relPath: 'datasets/flow.csv',
        },
      },
      {
        panelId: 'artifact-flow',
        iframeWindow: fakeWin,
        expectedOrigin: 'http://127.0.0.1:3080',
        assetScopeId: 'ws-fluid',
        artifactId: 'flow',
        fetchAsset: fakeFetch,
        onReady: () => {},
      },
    );
    assert.equal(okDispatch.handled, true);
    for (let i = 0; i < 10 && replies.length < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(fetchedUrls.length, 1);
    assert.equal(fetchedUrls[0], 'http://127.0.0.1:3080/workspace-assets/ws-fluid/datasets/flow.csv');
    assert.equal(replies.length, 1);
    assert.equal(replies[0]?.type, 'phytory:stage-read-asset-result');
    assert.equal(replies[0]?.ok, true);
    assert.equal(replies[0]?.requestId, 'req-1');
    assert.equal(replies[0]?.text, 't,val\n0,1.25\n1,NA\n');

    // 2. Traversal, human ledgers, and non-whitelisted config.json fail closed BEFORE fetch
    for (const [idx, forbiddenPath] of [
      '../secret.csv',
      '.phytory/human-records/rec-1.json',
      'config.json',
    ].entries()) {
      const reqId = `bad-${idx}`;
      coordinator.dispatchPanelMessage(
        {
          source: fakeWin,
          origin: 'null',
          data: {
            type: 'phytory:stage-read-asset',
            panelId: 'artifact-flow',
            requestId: reqId,
            relPath: forbiddenPath,
          },
        },
        {
          panelId: 'artifact-flow',
          iframeWindow: fakeWin,
          expectedOrigin: 'http://127.0.0.1:3080',
          assetScopeId: 'ws-fluid',
          artifactId: 'flow',
          fetchAsset: fakeFetch,
          onReady: () => {},
        },
      );
      const reply = replies.find((r) => r.requestId === reqId);
      assert.ok(reply, `Expected error reply for forbidden path "${forbiddenPath}"`);
      assert.equal(reply?.ok, false);
    }
    assert.equal(fetchedUrls.length, 1, 'Forbidden asset paths must never invoke fetch');
  } finally {
    resetWorkbenchStore();
  }
});
