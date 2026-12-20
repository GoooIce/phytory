import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_SHELL_ORIGIN,
  FLOATING_SUBTITLE_OVERLAY_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  FLOATING_SUBTITLE_URL,
  normalizeSubtitleBarSyncPayload,
} from '../../../packages/workbench-protocols/src/floating-subtitle-contract.mjs';
import {
  createFloatingSubtitleController,
  isAllowedFloatingSubtitleSender,
} from '../src/floating-subtitle-controller.mjs';
import {
  buildSubtitleBarViewModel,
  computeCountdownProgress,
} from '../shell/subtitle-bar-view.mjs';

const SUBTITLE_PRELOAD_PATH = new URL('../src/subtitle-bar-preload.cjs', import.meta.url);
const SUBTITLE_HTML_PATH = new URL('../shell/subtitle-bar.html', import.meta.url);
const SUBTITLE_CSS_PATH = new URL('../shell/subtitle-bar.css', import.meta.url);

async function loadSubtitleBarPreload({ invoke, on, removeListener } = {}) {
  const source = await readFile(SUBTITLE_PRELOAD_PATH, 'utf8');
  const exposed = {};
  const calls = [];
  const electronStub = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        exposed[name] = api;
      },
    },
    ipcRenderer: {
      invoke(channel, ...args) {
        calls.push({ channel, args });
        return invoke ? invoke(channel, ...args) : Promise.resolve(null);
      },
      on(channel, listener) {
        on?.(channel, listener);
      },
      removeListener(channel, listener) {
        removeListener?.(channel, listener);
      },
    },
  };
  const fn = vm.runInNewContext(`(function(require, module, exports) {\n${source}\n})`, {});
  const mod = { exports: {} };
  fn((id) => {
    if (id === 'electron') return electronStub;
    throw new Error(`Unexpected require in subtitle-bar-preload.cjs: ${id}`);
  }, mod, mod.exports);
  return { exposed, calls };
}

function createFakeSubtitleElectron({ displays, cursorPoint = { x: 200, y: 200 } } = {}) {
  const createdWindows = [];
  const ipcHandlers = new Map();
  let nextWcId = 20;

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.options = opts;
      this.bounds = {
        x: opts.x ?? 0,
        y: opts.y ?? 0,
        width: opts.width ?? 608,
        height: opts.height ?? 84,
      };
      this.visible = Boolean(opts.show);
      this.focused = false;
      this.focusable = opts.focusable !== false;
      this.showCalls = 0;
      this.showInactiveCalls = 0;
      this.focusCalls = 0;
      this.hideCalls = 0;
      this.alwaysOnTopCalls = [];
      this.visibleOnAllWorkspacesCalls = [];
      this.menuBarVisibilityCalls = [];
      this.sentMessages = [];
      this.destroyed = false;
      const wc = new EventEmitter();
      const id = nextWcId++;
      Object.assign(wc, {
        id,
        mainFrame: { url: '' },
        windowOpenHandler: null,
        setWindowOpenHandler(handler) {
          this.windowOpenHandler = handler;
        },
        send: (channel, payload) => {
          this.sentMessages.push({ channel, payload });
        },
      });
      this.webContents = wc;
      createdWindows.push(this);
    }

    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    isFocused() { return this.focused; }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
    setBounds(b) { this.bounds = { ...b }; }
    getBounds() { return { ...this.bounds }; }
    setAlwaysOnTop(flag, level) { this.alwaysOnTopCalls.push({ flag, level }); }
    setVisibleOnAllWorkspaces(flag, opts) { this.visibleOnAllWorkspacesCalls.push({ flag, opts }); }
    setMenuBarVisibility(flag) { this.menuBarVisibilityCalls.push(flag); }
    setFocusable(flag) { this.focusable = Boolean(flag); }
    show() { this.showCalls += 1; this.visible = true; }
    showInactive() { this.showInactiveCalls += 1; this.visible = true; }
    focus() { this.focusCalls += 1; this.focused = true; }
    hide() { this.hideCalls += 1; this.visible = false; this.focused = false; }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      this.webContents.emit('did-finish-load');
    }
  }

  class FakeMainWindow extends EventEmitter {
    constructor() {
      super();
      this.visible = true;
      this.focused = true;
      this.destroyed = false;
      this.bgThrottlingHistory = [];
      this.webContents = {
        id: 1,
        mainFrame: { url: `${DESKTOP_APP_ORIGIN}/` },
        setBackgroundThrottling: (flag) => {
          this.bgThrottlingHistory.push(Boolean(flag));
        },
      };
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    isFocused() { return this.focused; }
    simulateBlur() {
      this.focused = false;
      this.emit('blur');
    }
    simulateFocus() {
      this.visible = true;
      this.focused = true;
      this.emit('focus');
    }
    simulateHide() {
      this.visible = false;
      this.focused = false;
      this.emit('hide');
    }
    simulateShow(focused = true) {
      this.visible = true;
      this.focused = focused;
      this.emit('show');
    }
  }

  const electron = {
    BrowserWindow: FakeBrowserWindow,
    ipcMain: {
      handle(channel, handler) {
        ipcHandlers.set(channel, handler);
      },
      removeHandler(channel) {
        ipcHandlers.delete(channel);
      },
    },
    screen: {
      getAllDisplays: () => displays ?? [
        {
          id: 1,
          bounds: { x: 0, y: 0, width: 1512, height: 982 },
          workArea: { x: 0, y: 38, width: 1512, height: 900 },
          scaleFactor: 2,
        },
      ],
      getPrimaryDisplay: () => (displays?.[0] ?? {
        id: 1,
        bounds: { x: 0, y: 0, width: 1512, height: 982 },
        workArea: { x: 0, y: 38, width: 1512, height: 900 },
        scaleFactor: 2,
      }),
      getCursorScreenPoint: () => cursorPoint,
    },
  };

  return {
    electron,
    createdWindows,
    ipcHandlers,
    mainWindow: new FakeMainWindow(),
  };
}

test('dedicated subtitle-bar-preload.cjs exposes ONLY minimal frozen subtitle API and zero main/credential/wizard/capability channels', async () => {
  const listeners = new Map();
  const { exposed, calls } = await loadSubtitleBarPreload({
    invoke: async () => ({ ok: true }),
    on: (ch, fn) => {
      if (!listeners.has(ch)) listeners.set(ch, new Set());
      listeners.get(ch).add(fn);
    },
    removeListener: (ch, fn) => listeners.get(ch)?.delete(fn),
  });

  assert.deepEqual(Object.keys(exposed), ['phytorySubtitleBar']);
  assert.equal(exposed.phytoryDesktop, undefined);
  assert.equal(Object.isFrozen(exposed.phytorySubtitleBar), true);
  assert.deepEqual(
    Object.keys(exposed.phytorySubtitleBar).sort(),
    ['dispatchAction', 'onState', 'ready'],
  );

  // Source must contain ZERO sensitive main preload channel strings
  const rawSource = await readFile(SUBTITLE_PRELOAD_PATH, 'utf8');
  for (const forbidden of [
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_DESCRIBE,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_SET,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_UNSET,
    DESKTOP_PRELOAD_CHANNELS.WIZARD_WRITE_SECRET,
    DESKTOP_PRELOAD_CHANNELS.WIZARD_PROBE_KEYS,
    DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE,
    DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET,
    DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS,
    'phytoryDesktop',
  ]) {
    assert.equal(rawSource.includes(forbidden), false, `subtitle preload must never reference ${forbidden}`);
  }

  // Source must NOT duplicate a forked action allowlist; main-process contract is authoritative
  assert.equal(rawSource.includes('ALLOWED_ACTION_KINDS'), false, 'subtitle preload must not duplicate action allowlist');
  for (const actionKind of [
    'cancel-countdown',
    'send-now',
    'toggle-submit-mode',
    'mute-voice',
    'switch-session',
    'override-target-node',
    'override-create-thought',
    'override-create-note',
    'start-screen-ink',
    'focus-main-window',
    'dismiss-notices',
  ]) {
    assert.equal(rawSource.includes(actionKind), false, `subtitle preload must not hardcode action kind ${actionKind}`);
  }

  const received = [];
  const off = exposed.phytorySubtitleBar.onState((st) => received.push(st));
  for (const fn of listeners.get(FLOATING_SUBTITLE_OVERLAY_CHANNELS.STATE_PUSH) ?? []) {
    fn({}, { listening: true, partialText: '正在识别' });
  }
  assert.deepEqual(received, [{ listening: true, partialText: '正在识别' }]);
  off();
  assert.equal(listeners.get(FLOATING_SUBTITLE_OVERLAY_CHANNELS.STATE_PUSH)?.size ?? 0, 0);

  await exposed.phytorySubtitleBar.ready();
  await exposed.phytorySubtitleBar.dispatchAction({ kind: 'cancel-countdown' });
  await exposed.phytorySubtitleBar.dispatchAction({ kind: 'override-target-node', nodeId: 'n-2' });
  await exposed.phytorySubtitleBar.dispatchAction({ kind: 'switch-session', sessionId: 'sess-alpha' });
  // Non-object payloads are rejected locally before IPC invocation
  for (const malformed of [null, 'switch-session', ['switch-session']]) {
    const res = await exposed.phytorySubtitleBar.dispatchAction(malformed);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'invalid_action');
  }
  assert.deepEqual(structuredClone(calls), [
    { channel: FLOATING_SUBTITLE_OVERLAY_CHANNELS.READY, args: [] },
    { channel: FLOATING_SUBTITLE_OVERLAY_CHANNELS.ACTION, args: [{ kind: 'cancel-countdown' }] },
    { channel: FLOATING_SUBTITLE_OVERLAY_CHANNELS.ACTION, args: [{ kind: 'override-target-node', nodeId: 'n-2' }] },
    { channel: FLOATING_SUBTITLE_OVERLAY_CHANNELS.ACTION, args: [{ kind: 'switch-session', sessionId: 'sess-alpha' }] },
  ]);
});

test('subtitle-bar-preload forwards switch-session and controller contract rejects invalid/approval actions end-to-end (#317)', async () => {
  const fake = createFakeSubtitleElectron();
  const mainEvents = [];
  const controller = createFloatingSubtitleController({
    electron: fake.electron,
    platform: 'darwin',
    onMainEvent: (ev) => mainEvents.push(ev),
  });
  controller.registerIpcHandlers();
  controller.attachMainWindow(fake.mainWindow);
  controller.setSurface('app');
  controller.syncCapabilities({
    safeMode: false,
    effective: { voiceListeningEnabled: true, timelineMemoryEnabled: false, cuaEnabled: false },
  });
  fake.mainWindow.simulateBlur();
  await controller.syncState({
    listening: true,
    mode: 'session',
    phase: 'listening_partial',
    boundSessionId: 'sess-alpha',
    availableSessions: [
      { id: 'sess-alpha', title: 'Alpha' },
      { id: 'sess-beta', title: 'Beta' },
    ],
  });
  const subWin = fake.createdWindows[0];
  assert.ok(subWin, 'expected floating subtitle window');
  const trustedEvt = { sender: subWin.webContents, senderFrame: subWin.webContents.mainFrame };
  const { exposed } = await loadSubtitleBarPreload({
    invoke: (channel, ...args) => fake.ipcHandlers.get(channel)(trustedEvt, ...args),
  });

  const switched = await exposed.phytorySubtitleBar.dispatchAction({ kind: 'switch-session', sessionId: 'sess-beta' });
  assert.deepEqual(switched, { ok: true, kind: 'switch-session' });
  assert.deepEqual(mainEvents.at(-1), {
    type: 'action',
    action: { kind: 'switch-session', sessionId: 'sess-beta' },
  });

  const blankSession = await exposed.phytorySubtitleBar.dispatchAction({ kind: 'switch-session', sessionId: '   ' });
  assert.deepEqual(blankSession, { ok: false, error: 'invalid_action' });

  const approval = await exposed.phytorySubtitleBar.dispatchAction({ kind: 'approve-cua' });
  assert.deepEqual(approval, { ok: false, error: 'invalid_action' });

  controller.dispose();
});

test('isAllowedFloatingSubtitleSender strictly binds to subtitleWindow mainFrame at phytory-app://shell/subtitle-bar.html', () => {
  const subtitleWin = {
    isDestroyed: () => false,
    webContents: {
      id: 77,
      mainFrame: { url: FLOATING_SUBTITLE_URL },
    },
  };
  const mainWin = {
    isDestroyed: () => false,
    webContents: {
      id: 1,
      mainFrame: { url: `${DESKTOP_APP_ORIGIN}/` },
    },
  };

  assert.equal(
    isAllowedFloatingSubtitleSender(
      { sender: subtitleWin.webContents, senderFrame: subtitleWin.webContents.mainFrame },
      subtitleWin,
    ),
    true,
  );
  // Rejects main window impersonation
  assert.equal(
    isAllowedFloatingSubtitleSender(
      { sender: mainWin.webContents, senderFrame: mainWin.webContents.mainFrame },
      subtitleWin,
    ),
    false,
  );
  // Rejects sibling shell pages (`screen-ink.html`, `loading.html`) and external origins
  assert.equal(
    isAllowedFloatingSubtitleSender(
      { sender: subtitleWin.webContents, senderFrame: { url: `${DESKTOP_SHELL_ORIGIN}/screen-ink.html` } },
      subtitleWin,
    ),
    false,
  );
  assert.equal(
    isAllowedFloatingSubtitleSender(
      { sender: subtitleWin.webContents, senderFrame: { url: 'https://evil.example/subtitle-bar.html' } },
      subtitleWin,
    ),
    false,
  );
});

test('createFloatingSubtitleController enforces strict ADR-0040 §5 visibility, zero focus stealing on darwin & win32, Screen Ink coordination, and action relay', async () => {
  for (const platform of ['darwin', 'win32']) {
    const fake = createFakeSubtitleElectron();
    const mainEvents = [];
    const startInkCalls = [];
    let focusMainCalls = 0;

    const controller = createFloatingSubtitleController({
      electron: fake.electron,
      platform,
      onMainEvent: (ev) => mainEvents.push(ev),
      onStartScreenInk: (opts) => { startInkCalls.push(opts); return true; },
      onFocusMainWindow: () => { focusMainCalls += 1; return true; },
    });
    controller.registerIpcHandlers();
    controller.attachMainWindow(fake.mainWindow);
    controller.setSurface('app');

    // 1. Timeline Memory + CUA enabled WITHOUT Live Voice -> NEVER creates window even when main window hides/blurs
    controller.syncCapabilities({
      safeMode: false,
      effective: {
        voiceListeningEnabled: false,
        timelineMemoryEnabled: true,
        cuaEnabled: true,
      },
    });
    fake.mainWindow.simulateBlur();
    const gatedRes = await controller.syncState({ listening: true, partialText: 'should never open' });
    assert.equal(gatedRes, false);
    assert.equal(fake.createdWindows.length, 0, `${platform}: timeline-only must NEVER construct floating BrowserWindow`);

    // 2. Enable Live Voice while main window is focused -> still hidden & zero window created
    fake.mainWindow.simulateFocus();
    controller.syncCapabilities({
      safeMode: false,
      effective: {
        voiceListeningEnabled: true,
        timelineMemoryEnabled: true,
        cuaEnabled: false,
      },
    });
    const focusedRes = await controller.syncState({
      listening: true,
      mode: 'session',
      phase: 'listening_partial',
      boundTargetLabel: '主实验会话',
      partialText: '分析剂量效应',
      theme: 'precision-dark',
      locale: 'zh',
    });
    assert.equal(focusedRes, false);
    assert.equal(fake.createdWindows.length, 0, `${platform}: focused main window must use InlineVoiceBar with zero floating window`);

    // 3. Main window blurs -> lazily creates focus-free floating window & displays via showInactive() only
    fake.mainWindow.simulateBlur();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fake.createdWindows.length, 1);
    const subWin = fake.createdWindows[0];
    assert.equal(subWin.options.frame, false);
    assert.equal(subWin.options.transparent, true);
    assert.equal(subWin.options.focusable, false);
    assert.equal(subWin.options.skipTaskbar, true);
    assert.equal(subWin.options.show, false);
    assert.match(subWin.options.webPreferences.preload, /subtitle-bar-preload\.cjs$/);
    assert.equal(subWin.options.webPreferences.sandbox, true);
    assert.equal(subWin.options.webPreferences.contextIsolation, true);
    assert.equal(subWin.options.webPreferences.nodeIntegration, false);
    assert.equal(subWin.webContents.mainFrame.url, FLOATING_SUBTITLE_URL);
    if (platform === 'darwin') {
      assert.equal(subWin.options.type, 'panel');
      assert.deepEqual(subWin.visibleOnAllWorkspacesCalls.at(-1), { flag: true, opts: { visibleOnFullScreen: true } });
      assert.equal(subWin.alwaysOnTopCalls.at(-1)?.level, 'floating');
    } else {
      assert.equal(subWin.options.type, undefined);
      assert.equal(subWin.menuBarVisibilityCalls.at(-1), false);
      assert.equal(subWin.alwaysOnTopCalls.at(-1)?.flag, true);
    }
    assert.equal(subWin.visible, true);
    assert.equal(subWin.focused, false);
    assert.equal(subWin.showCalls, 0, `${platform}: must NEVER call show() which steals focus`);
    assert.equal(subWin.focusCalls, 0, `${platform}: must NEVER call focus()`);
    assert.ok(subWin.showInactiveCalls >= 1);
    assert.deepEqual(mainEvents.at(-1), {
      type: 'visibility-changed',
      visible: true,
      reason: 'main-window-blurred',
    });
    assert.equal(fake.mainWindow.bgThrottlingHistory.at(-1), false, 'background throttling disabled while voice active');

    // Updating subtitles while visible NEVER calls focus() or show()
    const updateRes = await controller.syncState({
      listening: true,
      mode: 'canvas',
      phase: 'countdown_pending',
      boundTargetLabel: '灵敏度分析画布',
      countdownAction: {
        id: 'va-1',
        kind: 'delete_node',
        label: '删除节点',
        targetLabel: '离群分支',
        targetNodeId: 'n-outlier',
        text: '删掉离群分支',
        highImpact: true,
      },
      canvasTargets: [{ nodeId: 'n-outlier', title: '离群分支' }],
    });
    assert.equal(updateRes, true);
    assert.equal(subWin.showCalls, 0);
    assert.equal(subWin.focusCalls, 0);
    assert.equal(subWin.focused, false);

    // 4. Overlay IPC rejects untrusted & main-window senders; relays allowlisted actions; handles Screen Ink & focus-main-window
    const actionHandler = fake.ipcHandlers.get(FLOATING_SUBTITLE_OVERLAY_CHANNELS.ACTION);
    await assert.rejects(
      () => actionHandler({ sender: fake.mainWindow.webContents, senderFrame: fake.mainWindow.webContents.mainFrame }, { kind: 'cancel-countdown' }),
      /Unauthorized Floating Subtitle overlay IPC sender/,
    );
    const trustedEvt = {
      sender: subWin.webContents,
      senderFrame: subWin.webContents.mainFrame,
    };

    // Verbal approval action rejected strictly
    assert.deepEqual(await actionHandler(trustedEvt, { kind: 'approve-cua' }), { ok: false, error: 'invalid_action' });

    // Start Screen Ink from floating bar brush button -> launches Screen Ink capture, temporarily hides floating bar during capture, restores after capture completes
    const inkStartRes = await actionHandler(trustedEvt, { kind: 'start-screen-ink' });
    assert.equal(inkStartRes.ok, true);
    assert.equal(startInkCalls.length, 1);
    assert.equal(startInkCalls[0].source, 'floating-subtitle-bar');

    await controller.setScreenInkCapturing(true);
    assert.equal(subWin.visible, false, 'floating bar yields while Screen Ink captures so bar is not baked into screenshot');
    await controller.setScreenInkCapturing(false);
    assert.equal(subWin.visible, true, 'floating bar reappears after Screen Ink completes');
    assert.equal(subWin.focused, false);

    // Relay cancel-countdown, override-target-node, and switch-session to main renderer
    assert.equal((await actionHandler(trustedEvt, { kind: 'override-target-node', nodeId: 'n-outlier' })).ok, true);
    assert.deepEqual(mainEvents.at(-1), {
      type: 'action',
      action: { kind: 'override-target-node', nodeId: 'n-outlier' },
    });
    assert.equal((await actionHandler(trustedEvt, { kind: 'switch-session', sessionId: 'sess-alt-2' })).ok, true);
    assert.deepEqual(mainEvents.at(-1), {
      type: 'action',
      action: { kind: 'switch-session', sessionId: 'sess-alt-2' },
    });

    // Focus main window CTA (for explicit Runtime Host Approval confirmation)
    assert.equal((await actionHandler(trustedEvt, { kind: 'focus-main-window' })).ok, true);
    assert.equal(focusMainCalls, 1);

    // 5. Main window regains focus -> floating bar hides immediately (zero duplicate bars)
    fake.mainWindow.simulateFocus();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(subWin.visible, false);
    assert.deepEqual(mainEvents.at(-1), {
      type: 'visibility-changed',
      visible: false,
      reason: 'main-window-focused',
    });

    // 6. Main window hides -> floating bar shows via showInactive() again; emergencyHide immediately hides & clears
    fake.mainWindow.simulateHide();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(subWin.visible, true);

    await controller.emergencyHide('pause-all-perception');
    assert.equal(subWin.visible, false);
    assert.equal(fake.mainWindow.bgThrottlingHistory.at(-1), true, 'background throttling restored after stop');

    // 7. SafeMode blocks showing even if main blurred and listening synced
    controller.syncCapabilities({
      safeMode: true,
      effective: { voiceListeningEnabled: false, timelineMemoryEnabled: false, cuaEnabled: false },
    });
    assert.equal(await controller.syncState({ listening: true }), false);
    assert.equal(subWin.visible, false);

    controller.dispose();
  }
});

test('buildSubtitleBarViewModel projects bilingual Session/Canvas modes, high-impact warnings, Screen Ink chip, and manual-only Runtime Host Approval alerts', async () => {
  const canvasState = normalizeSubtitleBarSyncPayload({
    listening: true,
    mode: 'canvas',
    phase: 'countdown_pending',
    boundTargetLabel: '肿瘤队列分析画布',
    countdownAction: {
      id: 'va-c1',
      kind: 'delete_node',
      label: '删除节点',
      targetLabel: '离群样本剔除分支',
      targetNodeId: 'n-2',
      text: '删掉离群样本剔除分支',
      highImpact: true,
    },
    countdownTotalMs: 1200,
    countdownRemainingMs: 600,
    countdownStartedAt: 1000,
    pendingInkCount: 1,
    canvasTargets: [
      { nodeId: 'n-1', title: '基线特征汇总' },
      { nodeId: 'n-2', title: '离群样本剔除分支' },
    ],
    theme: 'command-dark',
    locale: 'zh',
  });

  const vmZh = buildSubtitleBarViewModel(canvasState, { now: 1600 });
  assert.equal(vmZh.theme, 'command-dark');
  assert.equal(vmZh.showCountdown, true);
  assert.equal(vmZh.isHighImpact, true);
  assert.match(vmZh.highImpactBadge, /高影响/);
  assert.equal(vmZh.countdownTargetTitle, '离群样本剔除分支');
  assert.equal(vmZh.countdownActionLabel, '删除节点');
  assert.equal(vmZh.showCanvasOverrides, true);
  assert.equal(vmZh.showSubmitModeToggle, false);
  assert.match(vmZh.inkBadgeText, /1/);
  assert.equal(computeCountdownProgress(canvasState, 1600).ratio, 0.5);

  // Session Mode with Pending Runtime Host Approval (including cua-app-access) + soft pause + no-rollback notice + session switcher
  const sessionBlockedEn = normalizeSubtitleBarSyncPayload({
    listening: true,
    mode: 'session',
    phase: 'listening_partial',
    submitMode: 'draft-only',
    boundTargetLabel: 'Primary Cohort Chat',
    boundSessionId: 'sess-1',
    availableSessions: [
      { id: 'sess-1', title: 'Primary Cohort Chat' },
      { id: 'sess-2', title: 'Secondary Ablation Chat' },
    ],
    partialText: 'Please approve and continue',
    softPaused: true,
    hasInterruptNotice: true,
    pendingApprovalCount: 1,
    pendingApprovalIncludesCua: true,
    approvalBlocked: {
      approvalCount: 1,
      includesCuaAppAccess: true,
      verbalApprovalAttempt: true,
    },
    theme: 'archival-light',
    locale: 'en',
  });

  const vmEn = buildSubtitleBarViewModel(sessionBlockedEn, { now: 2000 });
  assert.equal(vmEn.showSubmitModeToggle, true);
  assert.equal(vmEn.showSessionSwitcher, true);
  assert.equal(vmEn.availableSessions.length, 2);
  assert.equal(vmEn.boundSessionId, 'sess-1');
  assert.equal(vmEn.isDraftOnly, true);
  assert.equal(vmEn.showApprovalAlert, true);
  assert.match(vmEn.approvalAlertText, /main window/i);
  assert.match(vmEn.approvalAlertText, /verbal/i);
  assert.match(vmEn.approvalFocusCtaLabel, /main window/i);
  assert.equal(vmEn.showSoftPauseNotice, true);
  assert.equal(vmEn.showInterruptNotice, true);
  assert.match(vmEn.interruptNoticeText, /cannot roll back/i);

  // Static HTML & CSS shell invariants (3 themes, reduced motion, forced-colors, semantic progress & toolbar)
  const html = await readFile(SUBTITLE_HTML_PATH, 'utf8');
  const css = await readFile(SUBTITLE_CSS_PATH, 'utf8');
  assert.match(html, /role="toolbar"/);
  assert.match(html, /focusgroup="toolbar wrap"/);
  assert.match(html, /<progress\b/);
  assert.match(html, /data-action="start-screen-ink"/);
  assert.match(html, /data-action="mute-voice"/);
  assert.match(html, /data-action="focus-main-window"/);
  assert.match(html, /data-action="cancel-countdown"/);
  assert.match(html, /data-action="send-now"/);
  assert.match(html, /id="sb-session-select"/);
  assert.equal(/data-action="approve/i.test(html), false, 'HTML must NEVER contain any approval button');
  assert.match(css, /html\[data-theme="archival-light"\]/);
  assert.match(css, /html\[data-theme="precision-dark"\]/);
  assert.match(css, /html\[data-theme="command-dark"\]/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /forced-colors:\s*active/);
});
