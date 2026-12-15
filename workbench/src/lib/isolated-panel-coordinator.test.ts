import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachIsolatedPanelBridge,
  buildIsolatedPanelExportImageResultMessage,
  buildIsolatedPanelInitMessage,
  buildIsolatedPanelStageActionMessage,
  buildIsolatedPanelThemeMessage,
  createIsolatedPanelCoordinator,
  createPresentationModeStore,
  decodePngDataUrlToBytes,
  exportIsolatedPanelPngDataUrl,
  isPresentationActiveForContext,
  resolveSafeIsolatedPanelUrl,
  type IsolatedPanelBridgeWindow,
  type IsolatedPanelHostAdapter,
  type IsolatedPanelMessageEventLike,
  type StagePresentationKeyEventLike,
} from './isolated-panel-coordinator.ts';
import type {
  FocusedEntityRef,
  ReportFilterDef,
  ReportFilterValue,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  createEmptyWorkspaceStageSlice,
  stageWorkspaceKey,
  type CitedReportChip,
  type StageFallbackNotice,
  type StageRefreshChange,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import { sanitizeSharedFilterPatchValue } from './session-stage/stage-filtering.ts';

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
  kind: 'preset',
  title: '关联拓扑微面板',
  badge: 'WORKSPACE',
  source: 'workspace_local',
  stageViewId: 'linked-view',
  status: 'ready',
  pinned: false,
  stale: false,
  isolatedPanelUrl: '/workspace-assets/ws-coord-1/panels/topology.html',
  provenance: { mode: 'isolated-panel' },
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

interface FakeHostState {
  route: string;
  locale: 'zh' | 'en';
  theme: 'archival-light' | 'precision-dark' | 'command-dark';
  projectId: string | null;
  sessionModeWorkspaceId: string | null;
  sessionModeSessionId: string | null;
  phytoryWorkspaceId: string | null;
  readOnlyCanvas: boolean;
  openModalDialog: boolean;
  byWorkspace: Record<string, WorkspaceStageSlice>;
  canvasNodes: Array<{ nodeId: string; card: ReportStageCard; key: string }>;
  notifications: Array<{ kind: string; text: string; actionLabel?: string; undoable?: boolean; onUndo?: () => void }>;
  focusedNodeIds: string[];
  handoffs: Array<{ kind: 'report' | 'turn'; workspaceId: string | null; id: string; title: string; nodeId?: string; deduplicated?: boolean }>;
  refreshCalls: Array<{ workspaceId: string | null; change: StageRefreshChange }>;
  downloads: Array<{ filename: string; bytes: Uint8Array }>;
  downloadFailMessage: string | null;
  keyDownListeners: Set<(event: StagePresentationKeyEventLike) => void>;
}

function createFakeHost(overrides: Partial<FakeHostState> = {}) {
  const state: FakeHostState = {
    route: 'session',
    locale: 'zh',
    theme: 'archival-light',
    projectId: 'proj-coord-1',
    sessionModeWorkspaceId: 'ws-coord-1',
    sessionModeSessionId: 'sess-coord-1',
    phytoryWorkspaceId: 'ws-coord-1',
    readOnlyCanvas: false,
    openModalDialog: false,
    byWorkspace: {},
    canvasNodes: [],
    notifications: [],
    focusedNodeIds: [],
    handoffs: [],
    refreshCalls: [],
    downloads: [],
    downloadFailMessage: null,
    keyDownListeners: new Set(),
    ...overrides,
  };

  let noticeCounter = 0;

  const ensureSlice = (workspaceId: string | null): WorkspaceStageSlice => {
    const key = stageWorkspaceKey(workspaceId);
    if (!state.byWorkspace[key]) {
      state.byWorkspace[key] = createEmptyWorkspaceStageSlice();
    }
    return state.byWorkspace[key];
  };

  const adapter: IsolatedPanelHostAdapter = {
    getRuntimeOriginCtor: () => FakeRuntimeOrigin,
    addWindowKeyDownListener: (listener) => {
      state.keyDownListeners.add(listener);
      return () => {
        state.keyDownListeners.delete(listener);
      };
    },
    downloadPngBytes: (filename, bytes) => {
      if (state.downloadFailMessage) {
        return { ok: false, error: state.downloadFailMessage };
      }
      state.downloads.push({ filename, bytes });
      return { ok: true };
    },
    hasOpenModalDialog: () => state.openModalDialog,
    getWorkbenchContext: () => ({
      route: state.route,
      locale: state.locale,
      theme: state.theme,
      projectId: state.projectId,
      sessionModeWorkspaceId: state.sessionModeWorkspaceId,
      sessionModeSessionId: state.sessionModeSessionId,
      phytoryWorkspaceId: state.phytoryWorkspaceId,
    }),
    setRoute: (route) => {
      state.route = route;
    },
    enterSessionMode: () => {
      state.route = 'session';
    },
    enterCanvasMode: () => {
      state.route = 'canvas';
    },
    focusNode: (nodeId) => {
      state.focusedNodeIds.push(nodeId);
    },
    notify: (kind, text, options) => {
      state.notifications.push({
        kind,
        text,
        ...(options?.actionLabel ? { actionLabel: options.actionLabel } : {}),
        ...(options?.undoable !== undefined ? { undoable: options.undoable } : {}),
        ...(options?.onUndo ? { onUndo: options.onUndo } : {}),
      });
    },
    sendReportCardToCanvas: (card, options) => {
      if (state.readOnlyCanvas) {
        return { ok: false, message: '只读模式无法发送到画布' };
      }
      const dedupeKey = `${options.workspaceId ?? ''}::${card.id}::${card.fingerprint ?? ''}`;
      const existing = state.canvasNodes.find((entry) => entry.key === dedupeKey);
      if (existing) {
        return { ok: true, nodeId: existing.nodeId, deduplicated: true };
      }
      const nodeId = `canvas-node-${state.canvasNodes.length + 1}`;
      state.canvasNodes.push({ nodeId, card, key: dedupeKey });
      return { ok: true, nodeId, deduplicated: false };
    },
    getStageSlice: (workspaceId) => ensureSlice(workspaceId),
    setSharedFilters: (workspaceId, patch) => {
      const slice = ensureSlice(workspaceId);
      const next: Record<string, ReportFilterValue> = { ...slice.sharedFilters };
      for (const [k, raw] of Object.entries(patch)) {
        const cleaned = sanitizeSharedFilterPatchValue(raw);
        if (cleaned === null) delete next[k];
        else next[k] = cleaned;
      }
      slice.sharedFilters = next;
    },
    setFocusedEntity: (workspaceId, entity: FocusedEntityRef | null) => {
      const slice = ensureSlice(workspaceId);
      slice.focusedEntity = entity ? { ...entity } : null;
    },
    refreshSubscribedVisibleCards: (workspaceId, change) => {
      state.refreshCalls.push({ workspaceId, change });
    },
    citeReport: (workspaceId, chip: Omit<CitedReportChip, 'citedAt'>) => {
      const slice = ensureSlice(workspaceId);
      slice.citedReports = [
        ...slice.citedReports.filter((c) => c.reportId !== chip.reportId),
        { ...chip, citedAt: Date.now() },
      ];
    },
    setComposerPrefillDraft: (workspaceId, draft) => {
      const slice = ensureSlice(workspaceId);
      slice.composerPrefillDraft = draft
        ? { id: `draft-${Date.now()}`, text: draft.text, panelId: draft.panelId, createdAt: Date.now() }
        : null;
    },
    recordFallbackNotice: (workspaceId, notice) => {
      const slice = ensureSlice(workspaceId);
      const existingIdx = slice.fallbackNotices.findIndex((existing) =>
        (notice.dedupeKey && existing.dedupeKey === notice.dedupeKey)
        || (existing.message === notice.message && (existing.action ?? '') === (notice.action ?? '')),
      );
      if (existingIdx >= 0) {
        const prev = slice.fallbackNotices[existingIdx];
        const updated: StageFallbackNotice = {
          ...prev,
          ...notice,
          id: prev.id,
          count: (prev.count ?? 1) + 1,
          at: Date.now(),
        };
        slice.fallbackNotices = [
          ...slice.fallbackNotices.filter((_, i) => i !== existingIdx),
          updated,
        ];
        return updated;
      }
      noticeCounter += 1;
      const entry: StageFallbackNotice = {
        id: `notice-${noticeCounter}`,
        message: notice.message,
        ...(notice.action ? { action: notice.action } : {}),
        ...(notice.panelId ? { panelId: notice.panelId } : {}),
        ...(notice.dedupeKey ? { dedupeKey: notice.dedupeKey } : {}),
        count: 1,
        at: Date.now(),
      };
      slice.fallbackNotices = [...slice.fallbackNotices, entry];
      return entry;
    },
    recordCanvasHandoff: (handoff) => {
      state.handoffs.push(handoff);
    },
    focusStageReport: (workspaceId, reportId) => {
      const slice = ensureSlice(workspaceId);
      slice.focusedReportId = reportId;
    },
  };

  return { state, adapter, ensureSlice };
}

test('isolated-panel-coordinator: URL resolution, host->iframe message builders, and folded PNG export', () => {
  // Same-origin URL acceptance & cross-origin/protocol rejection
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('/domain-packs/demo/index.html', 'http://localhost:3080'),
    { src: 'http://localhost:3080/domain-packs/demo/index.html', origin: 'http://localhost:3080' },
  );
  assert.deepEqual(
    resolveSafeIsolatedPanelUrl('phytory-app://app/domain-packs/demo/index.html', 'phytory-app://app'),
    { src: 'phytory-app://app/domain-packs/demo/index.html', origin: 'phytory-app://app' },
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
    resolveSafeIsolatedPanelUrl('/domain-packs/demo/index.html', null),
    { src: '/domain-packs/demo/index.html', origin: '' },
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
      id: 'act-xss',
      action: 'focus_report',
      params: { html: '<script>alert(1)</script>' },
    }),
    null,
  );
  assert.equal(
    buildIsolatedPanelStageActionMessage('demo-panel', {
      id: 'act-retired-pack',
      action: 'metrics-pack:highlight',
      params: {},
    }),
    null,
  );
  assert.equal(
    buildIsolatedPanelStageActionMessage('demo-panel', {
      id: 'act-bad',
      action: 'invalid_action',
      params: {},
    }),
    null,
  );

  // PNG base64 decoding & injectable download adapter (zero document monkey-patching)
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

test('isolated-panel-coordinator: opaque origin pinning, bridge lifecycle stability, and host-shell navigation', () => {
  const { state, adapter, ensureSlice } = createFakeHost();
  const wsId = 'ws-coord-1';
  const slice = ensureSlice(wsId);
  slice.cards = [PANEL_CARD, SECONDARY_CARD];
  slice.sharedFilterDefs = SHARED_FILTER_DEFS;

  const coordinator = createIsolatedPanelCoordinator(adapter, createPresentationModeStore());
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
    onNavigateRoute: (route) => adapter.setRoute(route),
    onFocusNode: (nodeId) => {
      adapter.enterCanvasMode();
      adapter.focusNode(nodeId);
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

  // 2. Host-shell navigate-route & focus-node route through adapter
  emitMessage({
    source: iframeWindow,
    origin: 'null',
    data: { type: 'phytory:navigate-route', route: 'aux', readOnly: true },
    __opaqueOriginId: 'origin-A',
  });
  assert.equal(state.route, 'aux');

  emitMessage({
    source: iframeWindow,
    origin: 'null',
    data: { type: 'phytory:focus-node', nodeId: 'node-42', readOnly: true },
    __opaqueOriginId: 'origin-A',
  });
  assert.equal(state.route, 'canvas');
  assert.deepEqual(state.focusedNodeIds, ['node-42']);

  // 3. Benign third-party broadcast is ignored without recording a notice
  emitMessage({
    source: iframeWindow,
    origin: 'null',
    data: { type: 'thirdPartyExtensionPing', enabled: true },
    __opaqueOriginId: 'origin-A',
  });
  assert.equal(slice.fallbackNotices.length, 0);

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
  assert.equal(slice.sharedFilters.site, undefined);
  assert.equal(slice.fallbackNotices.length, 1);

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
  assert.equal(state.downloads.length, 1);
  assert.equal(state.downloads[0]?.filename, 'view.png');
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
});

test('isolated-panel-coordinator: unified Presentation Mode state machine and modal-aware Escape gating', () => {
  const { state, adapter, ensureSlice } = createFakeHost();
  const wsId = 'ws-coord-1';
  const presentationStore = createPresentationModeStore();
  const coordinator = createIsolatedPanelCoordinator(adapter, presentationStore);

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
  const slice = ensureSlice(wsId);
  slice.cards = [SECONDARY_CARD, PANEL_CARD];
  assert.equal(coordinator.enterStagePresentation(wsId, { notice: '演示态 · 仅用于结构展示' }), true);
  assert.equal(notifications, 1);
  const s1 = coordinator.getPresentationState();
  assert.equal(s1.active, true);
  assert.equal(s1.kind, 'stage');
  assert.equal(s1.workspaceKey, stageWorkspaceKey(wsId));
  assert.equal(s1.reportId, PANEL_CARD.id);
  assert.equal(s1.notice, '演示态 · 仅用于结构展示');
  assert.equal(slice.focusedReportId, PANEL_CARD.id);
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
    for (const listener of state.keyDownListeners) listener(ev);
    return { prevented };
  };

  // Modal open -> Escape does NOT exit Presentation Mode and does NOT call preventDefault
  state.openModalDialog = true;
  const modalEsc = fireKey({});
  assert.equal(modalEsc.prevented, false);
  assert.equal(coordinator.getPresentationState().active, true);

  // Open <details> -> first Escape closes <details> only without exiting Presentation Mode
  state.openModalDialog = false;
  const fakeDetails = { tagName: 'DETAILS', open: true };
  const detailsEsc = fireKey({ composedPath: () => [fakeDetails] });
  assert.equal(detailsEsc.prevented, true);
  assert.equal(fakeDetails.open, false);
  assert.equal(coordinator.getPresentationState().active, true);

  // Plain Escape -> exits Presentation Mode while preserving focusedReportId (zero iframe remount)
  const plainEsc = fireKey({});
  assert.equal(plainEsc.prevented, true);
  assert.equal(coordinator.getPresentationState().active, false);
  assert.equal(slice.focusedReportId, PANEL_CARD.id);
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
});

test('isolated-panel-coordinator: unified 5-event return executor handles stage-select, stage-presentation, stage-export-image, stage-send-canvas, and stage-cite cleanly', () => {
  const { state, adapter, ensureSlice } = createFakeHost({
    route: 'session',
    locale: 'zh',
    sessionModeWorkspaceId: 'ws-q9',
    phytoryWorkspaceId: 'ws-q9',
  });
  const wsId = 'ws-q9';
  const slice = ensureSlice(wsId);
  slice.cards = [PANEL_CARD, SECONDARY_CARD];
  slice.sharedFilterDefs = SHARED_FILTER_DEFS;

  const coordinator = createIsolatedPanelCoordinator(adapter, createPresentationModeStore());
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
    readOnly: true,
  });
  assert.equal(stageSelect.handled, true);
  assert.equal(state.route, 'session');
  assert.equal(slice.focusedEntity?.value, 'ENT-99');
  assert.equal(slice.sharedFilters.site, 'S2');
  assert.equal(slice.fallbackNotices.length, 0);
  assert.equal(state.refreshCalls.length, 1);

  // 2. Undeclared sharedFilter fails closed AND records inline stage fallbackNotice without duplicate toast
  const rejectedSelect = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-select',
    panelId: PANEL_CARD.id,
    sharedFilters: { undeclared_key: 'bad' },
    readOnly: true,
  });
  assert.equal(rejectedSelect.handled, false);
  assert.equal(rejectedSelect.rejected, true);
  assert.equal(slice.sharedFilters.site, 'S2', 'Failed stage-select must not mutate existing sharedFilters');
  assert.equal(slice.fallbackNotices.length, 1, 'Rejection must record fallbackNotice');
  assert.equal(state.notifications.length, 0, 'Stage inline fallbackNotice must not double-toast');

  // 3. stage-presentation enters & exits unified stage presentation mode
  const presentOn = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-presentation',
    panelId: PANEL_CARD.id,
    active: true,
    notice: '演示提示',
    readOnly: true,
  });
  assert.equal(presentOn.handled, true);
  assert.equal(coordinator.getPresentationState().active, true);
  assert.equal(coordinator.getPresentationState().kind, 'stage');
  assert.equal(coordinator.getPresentationState().notice, '演示提示');

  const presentOff = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-presentation',
    panelId: PANEL_CARD.id,
    active: false,
    readOnly: true,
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
    readOnly: true,
  });
  assert.equal(stageExport.handled, true);
  assert.equal(stageExport.exportResult?.ok, true);
  assert.equal(state.downloads.at(-1)?.filename, 'ext-fig.png');
  assert.equal(state.notifications.at(-1)?.kind, 'success');
  assert.equal(state.notifications.at(-1)?.text, '已导出 ext-fig.png');

  // 5. stage-send-canvas creates node + toast with undoable jump, then deduplicates + jumps to canvas
  const sendCanvasPayload = {
    type: 'phytory:stage-send-canvas',
    panelId: PANEL_CARD.id,
    report: {
      id: 'ext-snap-q9',
      title: '隔离面板快照',
      blocks: [{ id: 'b1', kind: 'summary', title: '结论', markdown: '共 4 项结果。' }],
    },
    readOnly: true,
  };
  const send1 = coordinator.handlePanelReturn(stageTarget, sendCanvasPayload);
  assert.equal(send1.handled, true);
  assert.equal(state.canvasNodes.length, 1);
  assert.equal(state.handoffs.length, 1);
  const toast1 = state.notifications.at(-1);
  assert.equal(toast1?.kind, 'success');
  assert.equal(toast1?.actionLabel, '去画布查看');
  assert.equal(toast1?.undoable, true);
  assert.equal(state.route, 'session');

  const send2 = coordinator.handlePanelReturn(stageTarget, sendCanvasPayload);
  assert.equal(send2.handled, true);
  assert.equal(state.canvasNodes.length, 1, 'Duplicate stage-send-canvas must deduplicate');
  assert.equal(state.route, 'canvas', 'Deduplicated handoff jumps directly to Canvas');
  assert.deepEqual(state.focusedNodeIds, ['canvas-node-1']);

  // 6. stage-cite attaches citation chip + draft-only prefill
  state.route = 'session';
  const stageCite = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-cite',
    panelId: PANEL_CARD.id,
    citation: { title: '实体 ENT-99', summary: '位于关键模块', entityId: 'ENT-99' },
    draftPrompt: '请结合 S2 口径分析 ENT-99',
    readOnly: true,
  });
  assert.equal(stageCite.handled, true);
  assert.equal(slice.citedReports.length, 1);
  assert.equal(slice.composerPrefillDraft?.text, '请结合 S2 口径分析 ENT-99');
});

test('isolated-panel-coordinator: fail-closed empty allowlist, English toasts, read-only handoff single toast, and export error ack', () => {
  const { state, adapter, ensureSlice } = createFakeHost({
    route: 'session',
    locale: 'en',
    readOnlyCanvas: true,
    sessionModeWorkspaceId: 'ws-empty-defs',
    phytoryWorkspaceId: 'ws-empty-defs',
  });
  const wsId = 'ws-empty-defs';
  const slice = ensureSlice(wsId);
  slice.cards = [PANEL_CARD];
  slice.sharedFilterDefs = [];
  slice.stageViews = [];

  const coordinator = createIsolatedPanelCoordinator(adapter, createPresentationModeStore());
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
    readOnly: true,
  });
  assert.equal(undeclaredRes.handled, false);
  assert.equal(undeclaredRes.rejected, true);
  assert.deepEqual(slice.sharedFilters, {});
  assert.equal(slice.fallbackNotices.length, 1);
  assert.equal(state.notifications.length, 0);

  // Focus-entity-only still passes when sharedFilterDefs is empty
  const focusOnlyRes = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-select',
    panelId: PANEL_CARD.id,
    focusEntity: { key: 'id', value: 'ITEM-7' },
    readOnly: true,
  });
  assert.equal(focusOnlyRes.handled, true);
  assert.equal(slice.focusedEntity?.value, 'ITEM-7');

  // Read-only stage-send-canvas emits exactly ONE error toast (no double-toasting) and records fallback notice
  const beforeToasts = state.notifications.length;
  const beforeNotices = slice.fallbackNotices.length;
  const roSend = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-send-canvas',
    panelId: PANEL_CARD.id,
    report: {
      id: 'ro-snap',
      title: 'Read-only Snapshot',
      blocks: [{ id: 'b1', kind: 'summary', markdown: 'Blocked in read-only' }],
    },
    readOnly: true,
  });
  assert.equal(roSend.handled, false);
  assert.equal(roSend.rejected, true);
  assert.equal(state.notifications.length, beforeToasts + 1, 'Read-only handoff failure must emit exactly one error toast');
  assert.equal(state.notifications.at(-1)?.kind, 'error');
  assert.equal(slice.fallbackNotices.length, beforeNotices + 1);

  // English success toast on handoff & PNG export + error ack on bad export filename
  state.readOnlyCanvas = false;
  const okSend = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-send-canvas',
    panelId: PANEL_CARD.id,
    report: {
      id: 'en-snap',
      title: 'English Snapshot',
      blocks: [{ id: 'b1', kind: 'summary', markdown: 'Ready' }],
    },
    readOnly: true,
  });
  assert.equal(okSend.handled, true);
  assert.equal(state.notifications.at(-1)?.text, 'Sent report "English Snapshot" to canvas.');
  assert.equal(state.notifications.at(-1)?.actionLabel, 'View on Canvas');

  const okExport = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-export-image',
    panelId: PANEL_CARD.id,
    filename: 'figure.png',
    dataUrl: VALID_PNG_DATA_URL,
    mimeType: 'image/png',
    readOnly: true,
  });
  assert.equal(okExport.handled, true);
  assert.equal(state.notifications.at(-1)?.text, 'Exported figure.png');

  // Download failure returns ok:false ack to iframe via dispatchPanelMessage
  state.downloadFailMessage = 'Download blocked';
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
        readOnly: true,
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
  assert.equal(state.notifications.at(-1)?.kind, 'error');
  assert.equal(state.notifications.at(-1)?.text, 'Download blocked');

  // Forbidden phytory:send-prompt fails closed
  const forbiddenPrompt = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:send-prompt',
    panelId: PANEL_CARD.id,
    prompt: 'auto run tool',
  });
  assert.equal(forbiddenPrompt.handled, false);
  assert.equal(forbiddenPrompt.rejected, true);
});

test('isolated-panel-coordinator: 3-theme CSS token injection, phytory:stage-prefill draft-only Push Right, and read-only phytory:stage-action-request', () => {
  const { adapter, ensureSlice } = createFakeHost();
  const wsId = 'ws-artifact-bridge';
  const slice = ensureSlice(wsId);
  slice.cards = [PANEL_CARD, SECONDARY_CARD];

  const appliedActions: unknown[] = [];
  const extendedAdapter: IsolatedPanelHostAdapter = {
    ...adapter,
    applyStageAction: (_wsId, action) => {
      appliedActions.push(action);
      return { applied: true };
    },
  };
  const coordinator = createIsolatedPanelCoordinator(extendedAdapter, createPresentationModeStore());
  const stageTarget = {
    kind: 'stage' as const,
    workspaceId: wsId,
    card: PANEL_CARD,
    sharedFilterDefs: SHARED_FILTER_DEFS,
  };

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

  // 2. phytory:stage-prefill sets composer draft without citing or auto-submitting; rejects autoSend
  const prefillRes = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-prefill',
    panelId: PANEL_CARD.id,
    draftPrompt: '请解释涡量峰值在 t=1.2s 处的突变原因',
    readOnly: true,
  });
  assert.equal(prefillRes.handled, true);
  assert.equal(slice.composerPrefillDraft?.text, '请解释涡量峰值在 t=1.2s 处的突变原因');
  assert.equal(slice.composerPrefillDraft?.panelId, PANEL_CARD.id);
  assert.equal(slice.citedReports.length, 0);

  const autoSendAttempt = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-prefill',
    panelId: PANEL_CARD.id,
    draftPrompt: 'auto submit',
    autoSend: true,
  });
  assert.equal(autoSendAttempt.handled, false);
  assert.equal(autoSendAttempt.rejected, true);

  // 3. phytory:stage-action-request executes validated read-only stage actions and rejects mutations
  const actionRes = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-action-request',
    panelId: PANEL_CARD.id,
    stageAction: {
      action: 'focus_report',
      reportId: SECONDARY_CARD.id,
    },
    readOnly: true,
  });
  assert.equal(actionRes.handled, true);
  assert.equal(appliedActions.length, 1);

  const mutatingAction = coordinator.handlePanelReturn(stageTarget, {
    type: 'phytory:stage-action-request',
    panelId: PANEL_CARD.id,
    stageAction: {
      action: 'focus_report',
      reportId: SECONDARY_CARD.id,
      writesTruth: true,
    },
  });
  assert.equal(mutatingAction.handled, false);
  assert.equal(mutatingAction.rejected, true);
});

test('isolated-panel-coordinator: phytory:stage-read-asset mediates confined workspace reads via parseConfinedAssetPathname and rejects traversal, ledgers, and non-whitelisted files', async () => {
  const { adapter } = createFakeHost();
  const coordinator = createIsolatedPanelCoordinator(adapter, createPresentationModeStore());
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
        readOnly: true,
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
    } as Parameters<typeof coordinator.dispatchPanelMessage>[1],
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
          readOnly: true,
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
      } as Parameters<typeof coordinator.dispatchPanelMessage>[1],
    );
  }
  assert.equal(fetchedUrls.length, 1, 'Forbidden paths must be blocked by parseConfinedAssetPathname before fetch');
  assert.equal(replies.length, 4);
  assert.equal(replies[1]?.ok, false);
  assert.equal(replies[2]?.ok, false);
  assert.equal(replies[3]?.ok, false);
});
