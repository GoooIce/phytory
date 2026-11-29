import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, resolvePlaywrightCore, resolveSystemChrome, seedIndexedDbRecords } from './workbench-browser.mjs';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function unpackDragArgs(a, b, c, d, e) {
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    return { x1: a.x, y1: a.y, x2: b.x, y2: b.y, steps: typeof c === 'number' ? c : 8 };
  }
  return { x1: a, y1: b, x2: c, y2: d, steps: typeof e === 'number' ? e : 10 };
}

/**
 * Launch System Chrome directly over WebSocket CDP when playwright-core is not installed.
 * Supports desktop 1440x900 viewport, Shadow DOM queries, mouse gestures, and keyboard shortcuts.
 */
export async function createDirectChromeDriver(
  chromeBin,
  {
    profilePrefix = 'phytory-canvas-cdp-',
    viewport = { width: 1440, height: 900 },
  } = {},
) {
  const userDataDir = await mkdtemp(join(tmpdir(), profilePrefix));
  const child = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      `--window-size=${viewport.width},${viewport.height}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let stderr = '';
  const wsUrl = await new Promise((resolveWs, rejectWs) => {
    const timeout = setTimeout(() => rejectWs(new Error(`Timed out waiting for Chrome DevTools WS:\n${stderr}`)), 15_000);
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) {
        clearTimeout(timeout);
        resolveWs(match[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      rejectWs(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });

  const debugOrigin = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
  const targets = await (await fetch(`${debugOrigin}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget) throw new Error('No debuggable page target from System Chrome');

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', resolveOpen, { once: true });
    ws.addEventListener('error', rejectOpen, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const desc = msg.params?.exceptionDetails?.exception?.description
        ?? msg.params?.exceptionDetails?.text
        ?? 'Uncaught page exception';
      pageErrors.push(desc);
    }
  });

  const send = (method, params = {}) => new Promise((resolveCmd, rejectCmd) => {
    const id = nextId++;
    pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const evaluate = async (fn, ...args) => {
    const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`;
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'evaluate failed');
    }
    return res.result?.value;
  };

  const mouseMove = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  const mouseDown = (x, y, clickCount = 1, button = 'left') => send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button,
    buttons: button === 'right' ? 2 : 1,
    clickCount,
  });
  const mouseUp = (x, y, clickCount = 1, button = 'left') => send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button,
    buttons: 0,
    clickCount,
  });
  const mouseClick = async (x, y, { shift = false, button = 'left' } = {}) => {
    const modifiers = shift ? 8 : 0;
    if (shift) {
      await send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Shift',
        code: 'ShiftLeft',
        windowsVirtualKeyCode: 16,
        nativeVirtualKeyCode: 16,
        modifiers: 8,
      });
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1, modifiers });
    if (shift) {
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Shift',
        code: 'ShiftLeft',
        windowsVirtualKeyCode: 16,
        nativeVirtualKeyCode: 16,
        modifiers: 0,
      });
    }
  };
  const mouseDblClick = async (x, y) => {
    await mouseMove(x, y);
    await mouseDown(x, y, 1);
    await mouseUp(x, y, 1);
    await new Promise((r) => setTimeout(r, 40));
    await mouseDown(x, y, 2);
    await mouseUp(x, y, 2);
  };
  const mouseDrag = async (a, b, c, d, e) => {
    const { x1, y1, x2, y2, steps } = unpackDragArgs(a, b, c, d, e);
    await mouseMove(x1, y1);
    await mouseDown(x1, y1, 1);
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: x1 + (x2 - x1) * t,
        y: y1 + (y2 - y1) * t,
        button: 'left',
        buttons: 1,
      });
      await new Promise((r) => setTimeout(r, 18));
    }
    await mouseUp(x2, y2, 1);
  };

  const dispatchKey = async ({ key, code, keyCode, modifiers = 0 }) => {
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers: 0,
    });
  };

  const pressEnter = () => dispatchKey({ key: 'Enter', code: 'Enter', keyCode: 13 });
  const pressDelete = () => dispatchKey({ key: 'Delete', code: 'Delete', keyCode: 46 });
  const pressUndo = () => dispatchKey({
    key: 'z',
    code: 'KeyZ',
    keyCode: 90,
    // CDP modifiers: 2 = Ctrl, 4 = Meta
    modifiers: process.platform === 'darwin' ? 4 : 2,
  });

  const goto = async (targetUrl) => {
    await send('Page.navigate', { url: targetUrl });
    await new Promise((r) => setTimeout(r, 450));
  };

  const reload = async () => {
    await send('Page.reload', { ignoreCache: true });
    await new Promise((r) => setTimeout(r, 450));
  };

  const waitForShadowSelector = async (selector, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = await evaluate((sel) => Boolean(document.getElementById('host')?.shadowRoot?.querySelector(sel)), selector);
      if (found) return;
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Timed out waiting for shadow selector: ${selector}`);
  };

  const clickShadowSelector = async (selector) => {
    const clicked = await evaluate((sel) => {
      const el = document.getElementById('host')?.shadowRoot?.querySelector(sel);
      if (!el) return false;
      el.click();
      return true;
    }, selector);
    assert.equal(clicked, true, `Element not found for click: ${selector}`);
  };

  const waitForCondition = async (fn, arg, label, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await evaluate(fn, arg);
      if (val) return val;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for: ${label}`);
  };

  const close = async () => {
    try { ws.close(); } catch { /* ignore */ }
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 150));
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  };

  return {
    mode: 'system-chrome-cdp',
    chromeBin,
    pageErrors,
    evaluate,
    goto,
    reload,
    waitForShadowSelector,
    clickShadowSelector,
    waitForCondition,
    mouseMove,
    mouseDown,
    mouseUp,
    mouseClick,
    mouseDblClick,
    mouseDrag,
    pressEnter,
    pressDelete,
    pressUndo,
    close,
  };
}

/**
 * Open a real desktop browser driver backed by playwright-core when available,
 * falling back seamlessly to direct System Chrome CDP.
 */
export async function openCanvasBrowserDriver({
  root = DEFAULT_ROOT,
  profilePrefix = 'phytory-canvas-cdp-',
  viewport = { width: 1440, height: 900 },
} = {}) {
  const pw = resolvePlaywrightCore(root);
  const chromeBin = resolveSystemChrome();
  if (pw) {
    const browser = await launchBrowser(pw.chromium, { headed: false });
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const evaluate = (fn, ...args) => (
      args.length <= 1
        ? page.evaluate(fn, args[0])
        : page.evaluate(([fStr, a]) => eval(`(${fStr})`)(...a), [fn.toString(), args])
    );

    const waitForCondition = async (fn, arg, label, timeoutMs = 15_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const val = await evaluate(fn, arg);
        if (val) return val;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`Timed out waiting for: ${label}`);
    };

    return {
      mode: `playwright-core (${pw.source})`,
      chromeBin: chromeBin ?? 'chrome',
      pageErrors,
      evaluate,
      goto: (u) => page.goto(u, { waitUntil: 'domcontentloaded' }),
      reload: () => page.reload({ waitUntil: 'domcontentloaded' }),
      seedIdb: (records) => seedIndexedDbRecords(page, records),
      waitForShadowSelector: (sel, timeout = 20_000) => page.locator(sel).waitFor({ timeout }),
      clickShadowSelector: (sel) => page.locator(sel).click(),
      waitForCondition,
      mouseMove: (x, y) => page.mouse.move(x, y),
      mouseDown: async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); },
      mouseUp: async (x, y) => { await page.mouse.move(x, y); await page.mouse.up(); },
      mouseClick: async (x, y, { shift = false, button = 'left' } = {}) => {
        if (shift) await page.keyboard.down('Shift');
        await page.mouse.click(x, y, { button });
        if (shift) await page.keyboard.up('Shift');
      },
      mouseDblClick: (x, y) => page.mouse.dblclick(x, y),
      mouseDrag: async (a, b, c, d, e) => {
        const { x1, y1, x2, y2, steps } = unpackDragArgs(a, b, c, d, e);
        await page.mouse.move(x1, y1);
        await page.mouse.down();
        await page.mouse.move(x2, y2, { steps });
        await page.mouse.up();
      },
      pressEnter: () => page.keyboard.press('Enter'),
      pressDelete: () => page.keyboard.press('Delete'),
      pressUndo: () => page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z'),
      close: async () => {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  }
  if (!chromeBin) {
    throw new Error('Neither playwright-core nor System Chrome was found on this machine.');
  }
  return createDirectChromeDriver(chromeBin, { profilePrefix, viewport });
}

/** Seed IndexedDB `keyval-store` records using either Playwright helper or direct driver evaluate. */
export async function seedCanvasIndexedDb(driver, records) {
  if (driver.seedIdb) {
    await driver.seedIdb(records);
    return;
  }
  await driver.evaluate(async (entries) => {
    await new Promise((resolveIdb, rejectIdb) => {
      const req = indexedDB.open('keyval-store', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('keyval')) req.result.createObjectStore('keyval');
      };
      req.onerror = () => rejectIdb(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('keyval', 'readwrite');
        const store = tx.objectStore('keyval');
        for (const [k, v] of entries) store.put(v, k);
        tx.oncomplete = () => { db.close(); resolveIdb(); };
        tx.onerror = () => { db.close(); rejectIdb(tx.error); };
      };
    });
  }, records);
}
