import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_SHELL_ORIGIN,
  SCREEN_INK_OVERLAY_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  SCREEN_INK_OVERLAY_URL,
  SCREEN_INK_PRIMITIVE_KINDS,
} from '../../../packages/workbench-protocols/src/screen-ink-contract.mjs';
import {
  compositeScreenAndInkPng,
  decodePngRgba,
  encodePngRgba,
} from '../src/screen-ink-compositor.mjs';
import {
  createScreenInkOverlayController,
  isAllowedScreenInkOverlaySender,
} from '../src/screen-ink-overlay-controller.mjs';
import {
  createScreenInkDrawController,
  renderScreenInkScene,
} from '../shell/screen-ink-canvas.mjs';

const OVERLAY_PRELOAD_PATH = new URL('../src/screen-ink-preload.cjs', import.meta.url);

async function loadScreenInkOverlayPreload({ invoke, on, removeListener } = {}) {
  const source = await readFile(OVERLAY_PRELOAD_PATH, 'utf8');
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
    throw new Error(`Unexpected require in screen-ink-preload.cjs: ${id}`);
  }, mod, mod.exports);
  return { exposed, calls };
}

function createFakeScreenInkElectron({ displays, cursorPoint = { x: 100, y: 100 }, screenPng = null } = {}) {
  const createdWindows = [];
  const ipcHandlers = new Map();
  const registeredShortcuts = new Map();
  const unregisteredShortcuts = [];
  let nextWcId = 10;

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.options = opts;
      this.bounds = {
        x: opts.x ?? 0,
        y: opts.y ?? 0,
        width: opts.width ?? 1440,
        height: opts.height ?? 900,
      };
      this.visible = Boolean(opts.show);
      this.focused = false;
      this.focusable = opts.focusable !== false;
      this.alwaysOnTopCalls = [];
      this.ignoreMouseHistory = [];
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
    destroy() { this.destroyed = true; this.emit('closed'); }
    setBounds(b) { this.bounds = { ...b }; }
    getBounds() { return { ...this.bounds }; }
    setAlwaysOnTop(flag, level) { this.alwaysOnTopCalls.push({ flag, level }); }
    setVisibleOnAllWorkspaces(flag, opts) { this.visibleOnAllWorkspacesCalls.push({ flag, opts }); }
    setMenuBarVisibility(flag) { this.menuBarVisibilityCalls.push(flag); }
    setIgnoreMouseEvents(ignore, opts) {
      this.ignoreMouseHistory.push({ ignore: Boolean(ignore), opts: opts ?? null });
    }
    setFocusable(flag) { this.focusable = Boolean(flag); }
    show() { this.visible = true; }
    showInactive() { this.visible = true; }
    focus() { this.focused = true; }
    hide() { this.visible = false; this.focused = false; }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      this.webContents.emit('did-finish-load');
    }
  }

  const fakeScreenPng = screenPng ?? encodePngRgba({
    width: 64,
    height: 48,
    rgba: new Uint8Array(64 * 48 * 4).fill(220),
  });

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
          bounds: { x: 0, y: 0, width: 1440, height: 900 },
          workArea: { x: 0, y: 24, width: 1440, height: 876 },
          scaleFactor: 2,
        },
      ],
      getPrimaryDisplay: () => (displays?.[0] ?? {
        id: 1,
        bounds: { x: 0, y: 0, width: 1440, height: 900 },
        workArea: { x: 0, y: 24, width: 1440, height: 876 },
        scaleFactor: 2,
      }),
      getCursorScreenPoint: () => cursorPoint,
    },
    desktopCapturer: {
      async getSources() {
        const list = displays ?? [{ id: 1 }];
        return list.map((d) => ({
          id: `screen:${d.id}:0`,
          display_id: String(d.id),
          name: `Display ${d.id}`,
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: 64, height: 48 }),
            toPNG: () => fakeScreenPng,
          },
        }));
      },
    },
    globalShortcut: {
      register(accel, cb) {
        registeredShortcuts.set(accel, cb);
        return true;
      },
      unregister(accel) {
        registeredShortcuts.delete(accel);
        unregisteredShortcuts.push(accel);
      },
      isRegistered(accel) {
        return registeredShortcuts.has(accel);
      },
    },
  };

  return {
    electron,
    createdWindows,
    ipcHandlers,
    registeredShortcuts,
    unregisteredShortcuts,
  };
}

test('dedicated screen-ink-preload.cjs exposes ONLY minimal overlay API and zero main-window/credential/wizard channels', async () => {
  const listeners = new Map();
  const { exposed, calls } = await loadScreenInkOverlayPreload({
    invoke: async () => ({ ok: true }),
    on: (ch, fn) => {
      if (!listeners.has(ch)) listeners.set(ch, new Set());
      listeners.get(ch).add(fn);
    },
    removeListener: (ch, fn) => listeners.get(ch)?.delete(fn),
  });

  // Never exposes window.phytoryDesktop or any credential/wizard bridge
  assert.deepEqual(Object.keys(exposed), ['phytoryScreenInkOverlay']);
  assert.equal(exposed.phytoryDesktop, undefined);
  assert.equal(Object.isFrozen(exposed.phytoryScreenInkOverlay), true);
  assert.deepEqual(
    Object.keys(exposed.phytoryScreenInkOverlay).sort(),
    ['cancel', 'onState', 'ready', 'submit'],
  );

  // Verify raw source contains zero references to sensitive main IPC channels
  const rawSource = await readFile(OVERLAY_PRELOAD_PATH, 'utf8');
  for (const forbidden of [
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_DESCRIBE,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_SET,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_UNSET,
    DESKTOP_PRELOAD_CHANNELS.WIZARD_WRITE_SECRET,
    DESKTOP_PRELOAD_CHANNELS.WIZARD_PROBE_KEYS,
    DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE,
    'phytoryDesktop',
  ]) {
    assert.equal(rawSource.includes(forbidden), false, `overlay preload must never reference ${forbidden}`);
  }

  const received = [];
  const off = exposed.phytoryScreenInkOverlay.onState((st) => received.push(st));
  for (const fn of listeners.get(SCREEN_INK_OVERLAY_CHANNELS.STATE_PUSH) ?? []) {
    fn({}, { mode: 'annotate', primitives: [] });
  }
  assert.deepEqual(received, [{ mode: 'annotate', primitives: [] }]);
  off();
  assert.equal(listeners.get(SCREEN_INK_OVERLAY_CHANNELS.STATE_PUSH)?.size ?? 0, 0);

  await exposed.phytoryScreenInkOverlay.ready();
  await exposed.phytoryScreenInkOverlay.cancel('escape');
  await exposed.phytoryScreenInkOverlay.submit({ strokes: [] });
  assert.deepEqual(calls, [
    { channel: SCREEN_INK_OVERLAY_CHANNELS.READY, args: [] },
    { channel: SCREEN_INK_OVERLAY_CHANNELS.CANCEL, args: ['escape'] },
    { channel: SCREEN_INK_OVERLAY_CHANNELS.SUBMIT, args: [{ strokes: [] }] },
  ]);
});

test('isAllowedScreenInkOverlaySender strictly binds to overlayWindow mainFrame at phytory-app://shell/screen-ink.html', () => {
  const overlayWin = {
    isDestroyed: () => false,
    webContents: {
      id: 42,
      mainFrame: { url: SCREEN_INK_OVERLAY_URL },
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
    isAllowedScreenInkOverlaySender(
      { sender: overlayWin.webContents, senderFrame: overlayWin.webContents.mainFrame },
      overlayWin,
    ),
    true,
  );
  // Rejects main window trying to impersonate overlay IPC
  assert.equal(
    isAllowedScreenInkOverlaySender(
      { sender: mainWin.webContents, senderFrame: mainWin.webContents.mainFrame },
      overlayWin,
    ),
    false,
  );
  // Rejects wrong shell page (e.g. loading.html) or subframe or external origin
  assert.equal(
    isAllowedScreenInkOverlaySender(
      { sender: overlayWin.webContents, senderFrame: { url: `${DESKTOP_SHELL_ORIGIN}/loading.html` } },
      overlayWin,
    ),
    false,
  );
  assert.equal(
    isAllowedScreenInkOverlaySender(
      { sender: overlayWin.webContents, senderFrame: { url: 'https://evil.example/screen-ink.html' } },
      overlayWin,
    ),
    false,
  );
});

test('pure offscreen PNG compositor overlays pen, rect, and arrow strokes onto captured screen image', () => {
  const width = 80;
  const height = 60;
  const bgRgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    bgRgba[i * 4] = 240;
    bgRgba[i * 4 + 1] = 242;
    bgRgba[i * 4 + 2] = 245;
    bgRgba[i * 4 + 3] = 255;
  }
  const screenPng = encodePngRgba({ width, height, rgba: bgRgba });
  const decodedBg = decodePngRgba(screenPng);
  assert.equal(decodedBg.width, width);
  assert.equal(decodedBg.height, height);

  const composite = compositeScreenAndInkPng({
    screenPng,
    displayBounds: { width: 80, height: 60 },
    theme: 'archival-light',
    strokes: [
      {
        tool: 'pen',
        color: 'danger',
        strokeWidth: 3,
        points: [{ x: 10, y: 10 }, { x: 40, y: 10 }],
      },
      {
        tool: 'rect',
        color: 'accent',
        strokeWidth: 2,
        x: 20,
        y: 20,
        width: 30,
        height: 20,
      },
      {
        tool: 'arrow',
        color: 'warn',
        strokeWidth: 2,
        fromX: 5,
        fromY: 50,
        toX: 70,
        toY: 50,
      },
    ],
  });

  assert.equal(composite.mediaType, 'image/png');
  assert.equal(composite.width, width);
  assert.equal(composite.height, height);
  assert.ok(composite.buffer.byteLength > 0);

  const decodedComposite = decodePngRgba(composite.buffer);
  // Untouched background pixel at (0, 0) stays original light gray
  assert.equal(decodedComposite.rgba[0], 240);
  assert.equal(decodedComposite.rgba[1], 242);
  assert.equal(decodedComposite.rgba[2], 245);

  // Painted danger pen stroke pixel at (25, 10) is visibly colored (archival-light danger #c23a3a)
  const penOffset = (10 * width + 25) * 4;
  assert.ok(decodedComposite.rgba[penOffset] > 150, 'red channel should reflect danger stroke');
  assert.ok(decodedComposite.rgba[penOffset + 1] < 100, 'green channel should drop on danger stroke');

  // Painted accent rect border pixel at (20, 30) is visibly colored (archival-light accent #1f6f54)
  const rectOffset = (30 * width + 20) * 4;
  assert.ok(decodedComposite.rgba[rectOffset] < 80, 'red channel should drop on botanical accent stroke');
  assert.ok(decodedComposite.rgba[rectOffset + 1] > 80, 'green channel should remain botanical');
});

test('Canvas2D renderer draws all 5 Model->User primitives and draw controller supports pen, rect, arrow, undo, clear, Esc cancel, and submit', () => {
  const ops = [];
  const fakeCtx = {
    save() { ops.push('save'); },
    restore() { ops.push('restore'); },
    setTransform(...args) { ops.push(['setTransform', ...args]); },
    clearRect(...args) { ops.push(['clearRect', ...args]); },
    beginPath() { ops.push('beginPath'); },
    closePath() { ops.push('closePath'); },
    rect(...args) { ops.push(['rect', ...args]); },
    roundRect(...args) { ops.push(['roundRect', ...args]); },
    ellipse(...args) { ops.push(['ellipse', ...args]); },
    moveTo(...args) { ops.push(['moveTo', ...args]); },
    lineTo(...args) { ops.push(['lineTo', ...args]); },
    fill(rule) { ops.push(['fill', rule ?? 'nonzero']); },
    stroke() { ops.push('stroke'); },
    fillText(text, x, y) { ops.push(['fillText', text, x, y]); },
    measureText(text) { return { width: text.length * 7 }; },
  };

  renderScreenInkScene(fakeCtx, {
    width: 1440,
    height: 900,
    scaleFactor: 2,
    theme: 'precision-dark',
    reducedMotion: true,
    primitives: [
      { kind: 'spotlight_dim', x: 100, y: 100, width: 300, height: 200, opacity: 0.5, color: 'accent', strokeWidth: 3 },
      { kind: 'highlight_box', x: 420, y: 120, width: 200, height: 80, color: 'info', strokeWidth: 3, label: 'Export' },
      { kind: 'circle', cx: 800, cy: 400, rx: 45, ry: 45, color: 'warn', strokeWidth: 3 },
      { kind: 'arrow', fromX: 200, fromY: 400, toX: 400, toY: 320, color: 'danger', strokeWidth: 3 },
      { kind: 'short_label', x: 900, y: 200, text: 'Click here', color: 'ok' },
    ],
    strokes: [],
  });

  assert.equal(SCREEN_INK_PRIMITIVE_KINDS.length, 5);
  assert.ok(ops.some((op) => Array.isArray(op) && op[0] === 'setTransform' && op[1] === 2 && op[4] === 2));
  assert.ok(ops.some((op) => Array.isArray(op) && op[0] === 'fill' && op[1] === 'evenodd'), 'spotlight_dim must cut out focus rect');
  assert.ok(ops.some((op) => Array.isArray(op) && op[0] === 'ellipse'), 'circle primitive must render ellipse');
  assert.ok(ops.some((op) => Array.isArray(op) && op[0] === 'fillText' && op[1] === 'Click here'));
  assert.ok(ops.some((op) => Array.isArray(op) && op[0] === 'fillText' && op[1] === 'Export'));

  // Interactive User -> Model draw state machine
  const cancelledReasons = [];
  const submittedPayloads = [];
  const drawCtrl = createScreenInkDrawController({
    bounds: { width: 1440, height: 900 },
    onCancel: (reason) => cancelledReasons.push(reason),
    onSubmit: (payload) => submittedPayloads.push(payload),
  });

  // Draw pen stroke
  drawCtrl.setTool('pen');
  drawCtrl.pointerDown(10, 20);
  drawCtrl.pointerMove(30, 40);
  drawCtrl.pointerUp(60, 80);
  assert.equal(drawCtrl.getSnapshot().strokes.length, 1);

  // Draw rect stroke
  drawCtrl.setTool('rect');
  drawCtrl.pointerDown(100, 100);
  drawCtrl.pointerMove(240, 200);
  drawCtrl.pointerUp(240, 200);
  assert.equal(drawCtrl.getSnapshot().strokes.length, 2);

  // Draw arrow stroke
  drawCtrl.setTool('arrow');
  drawCtrl.pointerDown(300, 300);
  drawCtrl.pointerMove(450, 360);
  drawCtrl.pointerUp(450, 360);
  assert.equal(drawCtrl.getSnapshot().strokes.length, 3);

  // Undo pops last stroke (arrow)
  drawCtrl.undo();
  assert.equal(drawCtrl.getSnapshot().strokes.length, 2);

  // Submit delivers remaining strokes
  drawCtrl.submit();
  assert.equal(submittedPayloads.length, 1);
  assert.equal(submittedPayloads[0].strokes.length, 2);

  // Clear empties canvas
  drawCtrl.clear();
  assert.equal(drawCtrl.getSnapshot().strokes.length, 0);

  // Pressing Escape cancels cleanly, clears strokes, and notifies once
  drawCtrl.setTool('pen');
  drawCtrl.pointerDown(10, 10);
  drawCtrl.pointerUp(50, 50);
  assert.equal(drawCtrl.handleKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(drawCtrl.getSnapshot().strokes.length, 0);
  assert.deepEqual(cancelledReasons, ['escape']);
});

test('Screen Ink overlay controller enforces click-through Mode 1 + TTL auto-clear, Mode 2 Esc/Submit + ReadPolicyHook, and ADR-0031 shortcuts on darwin & win32', async () => {
  for (const platform of ['darwin', 'win32']) {
    const eventsToMain = [];
    const multiDisplays = [
      { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 38, width: 1512, height: 944 }, scaleFactor: 2 },
      { id: 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, workArea: { x: -1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1.25 },
    ];
    const fake = createFakeScreenInkElectron({
      displays: multiDisplays,
      cursorPoint: { x: -500, y: 300 },
    });

    let readPolicyVerdict = { decision: 'allow' };
    const readPolicyContexts = [];
    const controller = createScreenInkOverlayController({
      electron: fake.electron,
      platform,
      readPolicyHook: {
        evaluate(ctx) {
          readPolicyContexts.push(ctx);
          return readPolicyVerdict;
        },
      },
      onMainEvent: (ev) => eventsToMain.push(ev),
    });
    controller.registerIpcHandlers();

    // 1. Mode 1 (Model -> User): spawns isolated frameless transparent click-through window on display 2
    const annotateRes = await controller.annotate({
      sessionId: 'sess-a',
      displayId: '2',
      coordinateSpace: 'normalized',
      ttlMs: 25,
      primitives: [
        { kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.3, height: 0.2, color: 'accent', label: 'Run' },
      ],
    });
    assert.equal(annotateRes.ok, true);
    assert.equal(fake.createdWindows.length, 1);
    const overlayWin = fake.createdWindows[0];
    assert.equal(overlayWin.options.frame, false);
    assert.equal(overlayWin.options.transparent, true);
    assert.equal(overlayWin.options.hasShadow, false);
    assert.equal(overlayWin.options.skipTaskbar, true);
    assert.match(overlayWin.options.webPreferences.preload, /screen-ink-preload\.cjs$/);
    assert.equal(overlayWin.options.webPreferences.sandbox, true);
    assert.equal(overlayWin.options.webPreferences.contextIsolation, true);
    assert.equal(overlayWin.options.webPreferences.nodeIntegration, false);
    assert.equal(overlayWin.webContents.mainFrame.url, SCREEN_INK_OVERLAY_URL);
    assert.deepEqual(overlayWin.bounds, { x: -1920, y: 0, width: 1920, height: 1080 });
    assert.deepEqual(overlayWin.ignoreMouseHistory.at(-1), { ignore: true, opts: { forward: true } });
    assert.equal(overlayWin.visible, true);
    assert.equal(overlayWin.focused, false);

    // TTL expiry deterministically clears and hides overlay
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(controller.getState().mode, 'idle');
    assert.equal(overlayWin.visible, false);

    // 2. Mode 2 (User -> Model): enters interactive draw mode, Esc cancels cleanly & restores click-through
    const capStart = await controller.startCapture({ source: 'topbar', theme: 'command-dark', locale: 'en' });
    assert.equal(capStart.ok, true);
    assert.deepEqual(overlayWin.ignoreMouseHistory.at(-1), { ignore: false, opts: null });
    assert.equal(overlayWin.visible, true);

    // Untrusted sender rejected on overlay IPC
    const cancelHandler = fake.ipcHandlers.get(SCREEN_INK_OVERLAY_CHANNELS.CANCEL);
    await assert.rejects(
      () => cancelHandler({ sender: { id: 999 }, senderFrame: { url: `${DESKTOP_APP_ORIGIN}/` } }, 'escape'),
      /Unauthorized Screen Ink overlay IPC sender/,
    );

    // Trusted overlay sender cancels on Esc -> clears & restores click-through immediately
    const trustedOverlayEvent = {
      sender: overlayWin.webContents,
      senderFrame: overlayWin.webContents.mainFrame,
    };
    await cancelHandler(trustedOverlayEvent, 'escape');
    assert.equal(controller.getState().mode, 'idle');
    assert.equal(overlayWin.visible, false);
    assert.deepEqual(overlayWin.ignoreMouseHistory.at(-1), { ignore: true, opts: { forward: true } });
    assert.equal(eventsToMain.at(-1)?.type, 'cancelled');

    // 3. Submit with default allow ReadPolicyHook -> composites screen + ink PNG and emits snapshot-captured
    await controller.startCapture({ source: 'shortcut', theme: 'archival-light', locale: 'zh' });
    const submitHandler = fake.ipcHandlers.get(SCREEN_INK_OVERLAY_CHANNELS.SUBMIT);
    const submitAllow = await submitHandler(trustedOverlayEvent, {
      strokes: [
        { tool: 'pen', color: 'danger', strokeWidth: 3, points: [{ x: 10, y: 10 }, { x: 40, y: 30 }] },
      ],
    });
    assert.equal(submitAllow.ok, true);
    assert.equal(submitAllow.allowed, true);
    assert.equal(readPolicyContexts.length, 1);
    assert.equal(readPolicyContexts[0].source, 'screen-ink-snapshot');
    const capturedEvent = eventsToMain.at(-1);
    assert.equal(capturedEvent?.type, 'snapshot-captured');
    assert.equal(capturedEvent?.snapshot?.mediaType, 'image/png');
    assert.ok(capturedEvent?.snapshot?.dataBase64.length > 20);
    assert.equal(capturedEvent?.snapshot?.strokeCount, 1);
    // Overlay automatically cleared, hidden, and click-through restored after submit
    assert.equal(controller.getState().mode, 'idle');
    assert.equal(overlayWin.visible, false);
    assert.deepEqual(overlayWin.ignoreMouseHistory.at(-1), { ignore: true, opts: { forward: true } });

    // 4. Custom denying ReadPolicyHook blocks snapshot attachment cleanly
    readPolicyVerdict = { decision: 'deny', reason: 'policy_blocked_capture', policyId: 'dlp-strict' };
    await controller.startCapture({ source: 'topbar' });
    const submitDeny = await submitHandler(trustedOverlayEvent, {
      strokes: [
        { tool: 'rect', color: 'accent', strokeWidth: 2, x: 5, y: 5, width: 30, height: 20 },
      ],
    });
    assert.equal(submitDeny.ok, false);
    assert.equal(submitDeny.allowed, false);
    assert.equal(submitDeny.decision, 'deny');
    assert.equal(eventsToMain.at(-1)?.type, 'snapshot-blocked');
    assert.equal(eventsToMain.at(-1)?.reason, 'policy_blocked_capture');
    assert.equal(overlayWin.visible, false);
    assert.deepEqual(overlayWin.ignoreMouseHistory.at(-1), { ignore: true, opts: { forward: true } });

    // 5. ADR-0031 shortcut sync: rejects Escape / Option+D / Cmd+K; registers safe custom shortcut and cleans up
    assert.equal(controller.syncShortcut('Escape', { safeMode: false }).registered, false);
    assert.equal(controller.syncShortcut('Option+D', { safeMode: false }).registered, false);
    assert.equal(controller.syncShortcut('CommandOrControl+K', { safeMode: false }).registered, false);
    assert.equal(fake.registeredShortcuts.size, 0);

    const bound = controller.syncShortcut('CommandOrControl+Shift+I', { safeMode: false });
    assert.equal(bound.registered, true);
    assert.equal(bound.shortcut, 'CommandOrControl+Shift+I');
    assert.equal(fake.registeredShortcuts.has('CommandOrControl+Shift+I'), true);

    // Safe mode unregisters global shortcut
    controller.syncShortcut('CommandOrControl+Shift+I', { safeMode: true });
    assert.equal(fake.registeredShortcuts.size, 0);
    assert.ok(fake.unregisteredShortcuts.includes('CommandOrControl+Shift+I'));

    controller.dispose();
  }
});
