#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser verification (System Chrome via Playwright or CDP)
 * for GitHub Issue #20:
 * - New conversation & multi-select >= 2 nodes 「合并提问」 land inline draft cards directly (zero modal)
 *   with all upstream edges pre-wired.
 * - Card footer, context menu, output-port drag to blank canvas, and CanvasExecutionPanel
 *   「新分支 / 新修订 / 改咨询」 all land inline follow-up cards directly with upstream edges pre-wired.
 * - Inline cards support Enter single-step send.
 * - On-demand CanvasQuestionComposer exposes primary 「保存并执行」 (saves & dispatches in one step)
 *   and secondary 「仅存草稿」 (saves without dispatching).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, resolvePlaywrightCore, resolveSystemChrome, seedIndexedDbRecords } from './lib/workbench-browser.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-direct-flow-e2e';

function buildSeedRecords() {
  const now = '2026-11-29T10:00:00Z';
  const nodes = [
    {
      id: 'n-thought-a',
      position: { x: 80, y: 120 },
      width: 408,
      height: 220,
      data: {
        kind: 'thought',
        isRoot: true,
        question: '上游问题 A：低氮条件下主效基因有哪些变化？',
        response: '回答 A：检测到关键转录因子表达上调，并伴随次生代谢通路变化。',
        summary: '主效基因上调',
      },
    },
    {
      id: 'n-note-b',
      position: { x: 80, y: 420 },
      width: 408,
      height: 180,
      data: {
        kind: 'note',
        question: '# 便签 B：实验批次说明\n第三批样本温度偏高 2℃，分析时需排除批次偏移。',
      },
    },
    {
      id: 'n-exec-panel',
      position: { x: 560, y: 120 },
      width: 408,
      height: 220,
      data: {
        kind: 'thought',
        question: '核对跨批次样本中的候选代谢关联',
        questionDraft: {
          version: 1,
          requestId: 'n-exec-panel',
          projectId: PROJECT_ID,
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-e2e-2026' },
          question: '核对跨批次样本中的候选代谢关联',
          intent: 'root',
          sourceNodeIds: [],
          sourceSnapshots: [],
          contextText: '核对跨批次样本中的候选代谢关联',
          createdAt: now,
          updatedAt: now,
          researchGoal: {
            text: '核对跨批次样本中的候选代谢关联',
            maxCalls: 8,
            deadlineMs: 60_000,
            protocol: 'investigation.v1',
          },
        },
        canvasExecution: {
          version: 1,
          projectId: PROJECT_ID,
          nodeId: 'n-exec-panel',
          attemptId: 'att-panel-1',
          startedAt: now,
          delivery: 'accepted',
          observation: 'ended',
          sessionId: 'sess-panel-1',
          requestId: 'rpc-panel-1',
          turn: 1,
          turnSeq: 1,
          endSeq: 4,
          task: {
            taskId: 'task-panel-1',
            maxCalls: 8,
            deadlineMs: 60_000,
            protocol: 'investigation.v1',
            datasetVersion: 'v-e2e-2026',
          },
          taskStatus: {
            taskId: 'task-panel-1',
            sessionId: 'sess-panel-1',
            requestId: 'rpc-panel-1',
            status: 'no_result',
            calls: 2,
          },
        },
      },
    },
  ];

  const projectsMeta = {
    activeId: PROJECT_ID,
    projects: [{ id: PROJECT_ID, name: 'Direct Flow E2E Canvas', updatedAt: Date.now() }],
  };
  return [
    ['thoughtdag:projects', projectsMeta],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startStaticHost() {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Direct Flow E2E Verification</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    (() => {
      let seq = 0;
      const events = { creates: [], submits: [] };
      window.__directFlowEvents = events;
      window.__dshThoughtDagHost = {
        canvasExecution: {
          listPresets: async () => [{ id: 'standard', name: 'dsh 通用模式', description: '通用模式', isDefault: true }],
          listModels: async () => [{ id: 'test-model', name: 'Test Model', provider: 'dsh' }],
          listSkills: async () => [],
          create: async (opts) => {
            const id = 'sess-e2e-' + (++seq);
            events.creates.push({ id, opts });
            return id;
          },
          observe: async (sessionId, listener) => ({
            release: () => {},
            submit: async (promptText, beforePrompt, taskOpts) => {
              const reqId = 'rpc-e2e-' + (events.submits.length + 1);
              events.submits.push({ sessionId, reqId, promptText, taskOpts });
              if (typeof beforePrompt === 'function') await beforePrompt(reqId);
              if (typeof listener === 'function') {
                listener({ running: false, liveAnswers: [{ text: 'E2E 模拟回答已送达' }] });
              }
              return { accepted: true };
            },
            answerApproval: async () => {},
          }),
        },
        researchMaterials: { listWorkspaces: () => [] },
      };
    })();
  </script>
  <script type="module">
    import { mountWorkbench } from '/thoughtdag/workbench.mjs';
    mountWorkbench(document.getElementById('host'));
  </script>
</body>
</html>`;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (url.pathname === '/thoughtdag/workbench.mjs') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    if (url.pathname === '/api/workbench/canvases') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, revision: 0, values: {} }));
      return;
    }
    if (url.pathname === '/e2e-domain-ext.mjs') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(`export function register(api) { api.registerDomainExtension({ id: 'e2e-generic-domain', apiBase: '/thoughtdag/api/e2e-domain' }); }`);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/extensions')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{
        id: 'e2e-generic-domain',
        extensionModuleUrl: '/e2e-domain-ext.mjs',
      }]));
      return;
    }
    if (url.pathname.endsWith('/dataset/version')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ dataset_version: 'v-e2e-2026' }));
      return;
    }
    if (/^\/thoughtdag\/api\/(?:sessions|disksessions)\/[^/]+\/log$/.test(url.pathname)) {
      const sessionId = decodeURIComponent(url.pathname.split('/')[4] ?? 'sess');
      const logLines = JSON.stringify({ seq: 1, type: 'session/start', data: { sessionId } });
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(logLines);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/research-tasks/')) {
      const taskId = decodeURIComponent(url.pathname.split('/')[4] ?? 'task');
      const sessionId = url.searchParams.get('sessionId') ?? 'sess';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ taskId, sessionId, requestId: 'rpc-panel-1', status: 'no_result', calls: 2 }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, items: [], skills: [], associations: [], projects: [], bindings: {}, custom: [], hidden: [] }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolveReady) => server.listen(0, '127.0.0.1', resolveReady));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { server, url: `http://127.0.0.1:${port}/` };
}

async function createDirectChromeDriver(chromeBin) {
  const userDataDir = await mkdtemp(join(tmpdir(), 'phytory-direct-flow-cdp-'));
  const child = spawn(chromeBin, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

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
    width: 1440,
    height: 900,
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

  return {
    mode: 'system-chrome-cdp',
    chromeBin,
    pageErrors,
    evaluate,
    goto: async (u) => { await send('Page.navigate', { url: u }); await new Promise((r) => setTimeout(r, 450)); },
    reload: async () => { await send('Page.reload', { ignoreCache: true }); await new Promise((r) => setTimeout(r, 450)); },
    mouseClick: async (x, y, { shift = false, button = 'left' } = {}) => {
      const modifiers = shift ? 8 : 0;
      if (shift) {
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16, modifiers: 8 });
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1, modifiers });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1, modifiers });
      if (shift) {
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16, modifiers: 0 });
      }
    },
    mouseDrag: async (from, to) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 8; i += 1) {
        const mx = from.x + ((to.x - from.x) * i) / 8;
        const my = from.y + ((to.y - from.y) * i) / 8;
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx, y: my, buttons: 1 });
        await new Promise((r) => setTimeout(r, 20));
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
    },
    pressEnter: async () => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    },
    close: async () => {
      try { ws.close(); } catch { /* ignore */ }
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 150));
      await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

async function openBrowserDriver() {
  const pw = resolvePlaywrightCore(ROOT);
  const chromeBin = resolveSystemChrome();
  if (pw) {
    const browser = await launchBrowser(pw.chromium, { headed: false });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    return {
      mode: `playwright-core (${pw.source})`,
      chromeBin: chromeBin ?? 'chrome',
      pageErrors,
      evaluate: (fn, ...args) => (args.length <= 1
        ? page.evaluate(fn, args[0])
        : page.evaluate(([fStr, a]) => eval(`(${fStr})`)(...a), [fn.toString(), args])),
      goto: (u) => page.goto(u, { waitUntil: 'domcontentloaded' }),
      reload: () => page.reload({ waitUntil: 'domcontentloaded' }),
      seedIdb: (records) => seedIndexedDbRecords(page, records),
      mouseClick: async (x, y, { shift = false, button = 'left' } = {}) => {
        if (shift) await page.keyboard.down('Shift');
        await page.mouse.click(x, y, { button });
        if (shift) await page.keyboard.up('Shift');
      },
      mouseDrag: async (from, to) => {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 8 });
        await page.mouse.up();
      },
      pressEnter: () => page.keyboard.press('Enter'),
      close: async () => {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  }
  if (!chromeBin) {
    throw new Error('Neither playwright-core nor System Chrome was found on this machine.');
  }
  return createDirectChromeDriver(chromeBin);
}

async function waitFor(driver, predicate, timeoutMs = 15_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function readUiState(driver) {
  return driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    if (!shadow) return null;
    const draftNodes = [...shadow.querySelectorAll('[data-canvas-draft-node]')].map(el => {
      const id = el.getAttribute('data-canvas-draft-node');
      const textarea = el.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id ?? '')}"]`);
      const refs = [...el.querySelectorAll('[data-branch-reference]')].map(r => r.getAttribute('data-branch-reference'));
      const editBtn = el.querySelector(`[data-canvas-draft-edit="${CSS.escape(id ?? '')}"]`);
      return {
        id,
        hasTextarea: Boolean(textarea),
        textareaValue: textarea ? textarea.value : null,
        refs,
        hasEditBtn: Boolean(editBtn),
      };
    });
    const composer = shadow.querySelector('dialog[data-canvas-question-composer]');
    const composerOpen = Boolean(composer && composer.open);
    const active = shadow.activeElement;
    const activeDraftId = active?.getAttribute?.('data-research-canvas-draft-input') ?? null;
    const edgeIds = [...shadow.querySelectorAll('.react-flow__edge')].map(el => el.getAttribute('data-id') ?? '');
    return {
      draftNodes,
      composerOpen,
      activeDraftId,
      edgeIds,
      events: window.__directFlowEvents ?? { creates: [], submits: [] },
    };
  });
}

async function setTextareaValue(driver, selector, value) {
  const ok = await driver.evaluate((sel, val) => {
    const el = document.getElementById('host')?.shadowRoot?.querySelector(sel);
    if (!el) return false;
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, selector, value);
  assert.equal(ok, true, `Failed to set value on ${selector}`);
}

async function run() {
  const { server, url } = await startStaticHost();
  let driver = null;
  try {
    driver = await openBrowserDriver();
    await driver.goto(url);
    const records = buildSeedRecords();
    if (driver.seedIdb) {
      await driver.seedIdb(records);
    } else {
      await driver.evaluate(async (entries) => {
        await new Promise((resolveDone, rejectDone) => {
          const request = indexedDB.open('keyval-store');
          request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains('keyval')) {
              request.result.createObjectStore('keyval');
            }
          };
          request.onerror = () => rejectDone(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('keyval', 'readwrite');
            const store = tx.objectStore('keyval');
            for (const [key, value] of entries) store.put(value, key);
            tx.oncomplete = () => resolveDone();
            tx.onerror = () => rejectDone(tx.error);
          };
        });
      }, records);
    }
    await driver.evaluate((projectId) => {
      localStorage.setItem(`thoughtdag.workbenchView.${projectId}`, JSON.stringify({ x: 40, y: 40, zoom: 1 }));
      localStorage.setItem('thoughtdag.workbenchUi', JSON.stringify({ route: 'canvas', inspectorOpen: false }));
    }, PROJECT_ID);

    await driver.reload();
    await waitFor(driver, () => driver.evaluate(() => {
      const shadow = document.getElementById('host')?.shadowRoot;
      return Boolean(
        shadow?.querySelector('[data-workbench-node-id="n-thought-a"]')
        && shadow?.querySelector('[data-workbench-node-id="n-note-b"]')
        && shadow?.querySelector('[data-workbench-node-id="n-exec-panel"]'),
      );
    }), 20_000, 'seeded canvas nodes');
    await new Promise((r) => setTimeout(r, 350));

    // 1) Multi-select >= 2 nodes -> click 「合并提问」 -> inline fan-in card with pre-wired edges (zero modal)
    const thoughtBox = await driver.evaluate(() => {
      const r = document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-node-id="n-thought-a"]')?.getBoundingClientRect();
      return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 24) } : null;
    });
    const noteBox = await driver.evaluate(() => {
      const r = document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-node-id="n-note-b"]')?.getBoundingClientRect();
      return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 24) } : null;
    });
    assert.ok(thoughtBox && noteBox, 'Seeded source cards must have measurable bounds');

    await driver.mouseClick(thoughtBox.x, thoughtBox.y);
    await new Promise((r) => setTimeout(r, 120));
    await driver.mouseClick(noteBox.x, noteBox.y, { shift: true });
    await waitFor(driver, () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-selection-fan-in]'))), 5_000, 'SelectionToolbar 合并提问');

    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-selection-fan-in]')?.click();
    });
    await new Promise((r) => setTimeout(r, 250));

    const afterFanIn = await readUiState(driver);
    assert.equal(afterFanIn.composerOpen, false, 'Multi-select 合并提问 must NOT open CanvasQuestionComposer modal');
    const fanInCard = afterFanIn.draftNodes.find(item => item.id?.startsWith('fanin-'));
    assert.ok(fanInCard, 'Multi-select 合并提问 must land an inline fan-in draft card');
    assert.equal(fanInCard.hasTextarea, true, 'Fan-in card must render inline textarea');
    assert.deepEqual(fanInCard.refs, ['n-thought-a', 'n-note-b'], 'Fan-in inline card must list all merged upstream sources');
    assert.ok(afterFanIn.edgeIds.includes(`${fanInCard.id}:context:n-thought-a`), 'Upstream edge from n-thought-a must be pre-wired');
    assert.ok(afterFanIn.edgeIds.includes(`${fanInCard.id}:context:n-note-b`), 'Upstream edge from n-note-b must be pre-wired');
    assert.equal(fanInCard.hasEditBtn, true, 'Inline fan-in card must expose on-demand 高级参数 button');

    // Verify Enter single-step send on inline card
    await setTextareaValue(driver, `[data-research-canvas-draft-input="${fanInCard.id}"]`, '综合回答 A 与便签 B，排除温度偏移后的结论是什么？');
    await waitFor(driver, () => driver.evaluate((id) => {
      const shadow = document.getElementById('host')?.shadowRoot;
      const ta = shadow?.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
      const btn = shadow?.querySelector(`[data-branch-send="${CSS.escape(id)}"]`);
      if (ta && shadow?.activeElement !== ta) ta.focus();
      return Boolean(ta && ta.value.includes('综合回答 A') && btn && !btn.disabled && shadow?.activeElement === ta);
    }, fanInCard.id), 5_000, 'fan-in textarea ready for Enter');
    await driver.pressEnter();
    await waitFor(driver, () => driver.evaluate(() => (window.__directFlowEvents?.submits?.length ?? 0) >= 1), 8_000, 'Enter single-step send');
    const afterFanInSend = await readUiState(driver);
    assert.equal(afterFanInSend.events.submits.length, 1, 'Pressing Enter on inline fan-in card must dispatch in one step');
    assert.match(afterFanInSend.events.submits[0].promptText, /回答 A：检测到关键转录因子表达上调/);
    assert.match(afterFanInSend.events.submits[0].promptText, /第三批样本温度偏高 2℃/);

    // 2) Card footer 「继续追问…」 -> lands inline follow-up card directly with upstream edge (zero modal)
    const beforeFooterIds = new Set((await readUiState(driver)).draftNodes.map(item => item.id));
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-prototype-follow-up-bar="n-thought-a"]')?.click();
    });
    await new Promise((r) => setTimeout(r, 200));
    const afterFooter = await readUiState(driver);
    assert.equal(afterFooter.composerOpen, false, 'Card footer 继续追问 must NOT open modal');
    const footerCard = afterFooter.draftNodes.find(item => !beforeFooterIds.has(item.id) && item.id?.startsWith('branch-'));
    assert.ok(footerCard && footerCard.hasTextarea, 'Card footer must land inline branch draft card');
    assert.ok(afterFooter.edgeIds.includes(`${footerCard.id}:context:n-thought-a`), 'Footer branch card must pre-wire upstream edge');

    // 3) Context menu 「继续追问」 on n-note-b -> lands inline follow-up card directly (zero modal)
    const beforeCtxIds = new Set((await readUiState(driver)).draftNodes.map(item => item.id));
    const noteBoxNow = await driver.evaluate(() => {
      const r = document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-node-id="n-note-b"]')?.getBoundingClientRect();
      return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 30) } : null;
    });
    assert.ok(noteBoxNow, 'n-note-b must be visible for context menu');
    await driver.mouseClick(noteBoxNow.x, noteBoxNow.y, { button: 'right' });
    await waitFor(driver, () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-menu-branch-draft]'))), 5_000, 'context menu 继续追问');
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-menu-branch-draft]')?.click();
    });
    await new Promise((r) => setTimeout(r, 200));
    const afterCtx = await readUiState(driver);
    assert.equal(afterCtx.composerOpen, false, 'Context menu 继续追问 must NOT open modal');
    const ctxCard = afterCtx.draftNodes.find(item => !beforeCtxIds.has(item.id) && item.id?.startsWith('branch-'));
    assert.ok(ctxCard && ctxCard.hasTextarea, 'Context menu must land inline follow-up card');
    assert.ok(afterCtx.edgeIds.includes(`${ctxCard.id}:context:n-note-b`), 'Context menu card must pre-wire upstream edge');

    // 4) Output-port drag to blank canvas -> lands inline follow-up card directly (zero modal)
    // Pan back so n-thought-a is comfortably visible inside the viewport before dragging its output handle.
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-action="fit"]')?.click();
    });
    await new Promise((r) => setTimeout(r, 400));
    const beforeDragIds = new Set((await readUiState(driver)).draftNodes.map(item => item.id));
    const dragCoords = await driver.evaluate(() => {
      const shadow = document.getElementById('host')?.shadowRoot;
      const outHandle = shadow?.querySelector('[data-workbench-node-id="n-thought-a"] [data-handleid="out"]');
      const pane = shadow?.querySelector('.react-flow__pane');
      const hr = outHandle?.getBoundingClientRect();
      const pr = pane?.getBoundingClientRect();
      if (!hr || !pr) return null;
      // Pick a guaranteed unobstructed blank .react-flow__pane landing coordinate
      let target = null;
      for (const [fx, fy] of [[0.88, 0.25], [0.85, 0.72], [0.15, 0.85], [0.5, 0.88], [0.92, 0.5], [0.12, 0.25]]) {
        const cx = Math.round(pr.left + pr.width * fx);
        const cy = Math.round(pr.top + pr.height * fy);
        const hit = shadow.elementFromPoint(cx, cy);
        if (hit && hit.matches('.react-flow__pane')) {
          target = { x: cx, y: cy };
          break;
        }
      }
      if (!target) return null;
      return {
        from: { x: Math.round(hr.left + hr.width / 2), y: Math.round(hr.top + hr.height / 2) },
        to: target,
      };
    });
    assert.ok(dragCoords, 'Output handle & unobstructed blank pane coordinate must be measurable');
    await driver.mouseDrag(dragCoords.from, dragCoords.to);
    await new Promise((r) => setTimeout(r, 350));
    const afterDrag = await readUiState(driver);
    assert.equal(afterDrag.composerOpen, false, 'Output-port drag to blank canvas must NOT open modal');
    const dragCard = afterDrag.draftNodes.find(item => !beforeDragIds.has(item.id) && item.id?.startsWith('branch-'));
    assert.ok(dragCard && dragCard.hasTextarea, 'Output-port drag to blank canvas must land inline follow-up card');
    assert.ok(afterDrag.edgeIds.includes(`${dragCard.id}:context:n-thought-a`), 'Drag-created card must pre-wire upstream edge');

    // 5) New conversation 「新建对话」 -> lands inline root consultation card (zero modal)
    const beforeNewIds = new Set((await readUiState(driver)).draftNodes.map(item => item.id));
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-canvas-new-question]')?.click();
    });
    await new Promise((r) => setTimeout(r, 200));
    const afterNew = await readUiState(driver);
    assert.equal(afterNew.composerOpen, false, '新建对话 must NOT open modal');
    const newCard = afterNew.draftNodes.find(item => !beforeNewIds.has(item.id) && item.id?.startsWith('consult-'));
    assert.ok(newCard && newCard.hasTextarea, '新建对话 must land inline consultation card');

    // 6) CanvasExecutionPanel 「新分支 / 新修订 / 改咨询」 -> all land inline cards directly (zero modal)
    const openPanelOnExecNode = async () => {
      await driver.evaluate(() => {
        const shadow = document.getElementById('host')?.shadowRoot;
        shadow?.querySelector('[data-workbench-node-id="n-exec-panel"]')?.click();
        window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: 'n-exec-panel', tab: 'execution' } }));
      });
      await waitFor(driver, () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-canvas-execution-panel="n-exec-panel"]'))), 6_000, 'CanvasExecutionPanel');
    };

    // 6a) Panel 「从此请求准备新分支」
    await openPanelOnExecNode();
    const beforePanelBranch = new Set((await readUiState(driver)).draftNodes.map(item => item.id));
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-canvas-panel-new-branch]')?.click();
    });
    await new Promise((r) => setTimeout(r, 200));
    const afterPanelBranch = await readUiState(driver);
    assert.equal(afterPanelBranch.composerOpen, false, 'Panel 新分支 must NOT open modal');
    const panelBranchCard = afterPanelBranch.draftNodes.find(item => !beforePanelBranch.has(item.id));
    assert.ok(panelBranchCard && panelBranchCard.hasTextarea, 'Panel 新分支 must land inline follow-up card');
    assert.ok(afterPanelBranch.edgeIds.includes(`${panelBranchCard.id}:context:n-exec-panel`), 'Panel 新分支 must pre-wire upstream edge');

    // 6b) Panel 「准备新修订」
    await openPanelOnExecNode();
    const beforePanelRev = new Set((await readUiState(driver)).draftNodes.map(item => item.id));
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-research-prepare-revision]')?.click();
    });
    await new Promise((r) => setTimeout(r, 200));
    const afterPanelRev = await readUiState(driver);
    assert.equal(afterPanelRev.composerOpen, false, 'Panel 新修订 must NOT open modal');
    const panelRevCard = afterPanelRev.draftNodes.find(item => !beforePanelRev.has(item.id));
    assert.ok(panelRevCard && panelRevCard.hasTextarea, 'Panel 新修订 must land inline revision card');
    assert.equal(panelRevCard.textareaValue, '核对跨批次样本中的候选代谢关联', 'Panel 新修订 must pre-fill original goal inline');
    assert.ok(afterPanelRev.edgeIds.includes(`${panelRevCard.id}:context:n-exec-panel`), 'Panel 新修订 must pre-wire upstream edge');

    // 6c) Panel 「改为研究咨询」
    await openPanelOnExecNode();
    const beforePanelConsult = new Set((await readUiState(driver)).draftNodes.map(item => item.id));
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-research-switch-consultation]')?.click();
    });
    await new Promise((r) => setTimeout(r, 200));
    const afterPanelConsult = await readUiState(driver);
    assert.equal(afterPanelConsult.composerOpen, false, 'Panel 改咨询 must NOT open modal');
    const panelConsultCard = afterPanelConsult.draftNodes.find(item => !beforePanelConsult.has(item.id));
    assert.ok(panelConsultCard && panelConsultCard.hasTextarea, 'Panel 改咨询 must land inline consultation card');
    assert.equal(panelConsultCard.textareaValue, '核对跨批次样本中的候选代谢关联', 'Panel 改咨询 must pre-fill goal inline');
    assert.ok(afterPanelConsult.edgeIds.includes(`${panelConsultCard.id}:context:n-exec-panel`), 'Panel 改咨询 must pre-wire upstream edge');

    // 7) On-demand CanvasQuestionComposer -> 「仅存草稿」 vs 「保存并执行」 single-step dispatch
    const composerTargetId = newCard.id;
    await driver.evaluate((id) => {
      document.getElementById('host')?.shadowRoot?.querySelector(`[data-canvas-draft-edit="${CSS.escape(id)}"]`)?.click();
    }, composerTargetId);
    await waitFor(driver, () => driver.evaluate(() => {
      const d = document.getElementById('host')?.shadowRoot?.querySelector('dialog[data-canvas-question-composer]');
      return Boolean(d && d.open);
    }), 5_000, 'CanvasQuestionComposer open');

    const composerButtons = await driver.evaluate(() => {
      const shadow = document.getElementById('host')?.shadowRoot;
      const saveOnly = shadow?.querySelector('[data-canvas-draft-save]');
      const saveExec = shadow?.querySelector('[data-canvas-draft-save-and-execute]');
      return {
        saveOnlyText: saveOnly?.textContent?.trim(),
        saveExecText: saveExec?.textContent?.trim(),
        saveExecPrimary: saveExec?.classList.contains('wb-toolbar-btn--primary') ?? false,
        saveOnlyPrimary: saveOnly?.classList.contains('wb-toolbar-btn--primary') ?? false,
      };
    });
    assert.equal(composerButtons.saveExecText, '保存并执行', 'Primary composer button must be 「保存并执行」');
    assert.equal(composerButtons.saveExecPrimary, true, '「保存并执行」 must use primary button styling');
    assert.equal(composerButtons.saveOnlyText, '仅存草稿', 'Secondary composer button must be 「仅存草稿」');
    assert.equal(composerButtons.saveOnlyPrimary, false, '「仅存草稿」 must be secondary');

    // 7a) Test 「仅存草稿」: updates draft without dispatching
    const submitsBeforeSaveOnly = (await readUiState(driver)).events.submits.length;
    await setTextareaValue(driver, 'dialog[data-canvas-question-composer] [data-research-goal]', '结构化草稿：仅保存配置但不立即执行');
    await new Promise((r) => setTimeout(r, 100));
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-canvas-draft-save]')?.click();
    });
    await waitFor(driver, () => driver.evaluate((id) => {
      const shadow = document.getElementById('host')?.shadowRoot;
      const d = shadow?.querySelector('dialog[data-canvas-question-composer]');
      const ta = shadow?.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
      return (!d || !d.open) && Boolean(ta && ta.value === '结构化草稿：仅保存配置但不立即执行');
    }, composerTargetId), 5_000, 'Composer close + updated inline card after 仅存草稿');
    const afterSaveOnly = await readUiState(driver);
    assert.equal(afterSaveOnly.events.submits.length, submitsBeforeSaveOnly, '「仅存草稿」 must NOT dispatch execution');
    const updatedCard = afterSaveOnly.draftNodes.find(item => item.id === composerTargetId);
    assert.equal(updatedCard?.textareaValue, '结构化草稿：仅保存配置但不立即执行', '「仅存草稿」 must persist updated goal text onto card');

    // 7b) Test 「保存并执行」: switch to structured evidence mode, save updated goal and dispatch in ONE click
    await driver.evaluate((id) => {
      document.getElementById('host')?.shadowRoot?.querySelector(`[data-canvas-draft-edit="${CSS.escape(id)}"]`)?.click();
    }, composerTargetId);
    await waitFor(driver, () => driver.evaluate(() => {
      const d = document.getElementById('host')?.shadowRoot?.querySelector('dialog[data-canvas-question-composer]');
      return Boolean(d && d.open);
    }), 5_000, 'Composer reopen');

    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('dialog[data-canvas-question-composer] [data-research-goal-mode]')?.click();
    });
    await new Promise((r) => setTimeout(r, 100));
    await setTextareaValue(driver, 'dialog[data-canvas-question-composer] [data-research-goal]', '结构化配置单步保存并执行验证');
    await new Promise((r) => setTimeout(r, 100));
    await driver.evaluate(() => {
      document.getElementById('host')?.shadowRoot?.querySelector('[data-canvas-draft-save-and-execute]')?.click();
    });
    await waitFor(driver, () => driver.evaluate((prev) => {
      const d = document.getElementById('host')?.shadowRoot?.querySelector('dialog[data-canvas-question-composer]');
      return (!d || !d.open) && (window.__directFlowEvents?.submits?.length ?? 0) > prev;
    }, submitsBeforeSaveOnly), 8_000, 'Composer close + dispatch after 保存并执行');

    const afterSaveAndExec = await readUiState(driver);
    assert.equal(afterSaveAndExec.composerOpen, false, 'Composer must close after 「保存并执行」');
    assert.equal(afterSaveAndExec.events.submits.length, submitsBeforeSaveOnly + 1, '「保存并执行」 must dispatch to host in one step');
    assert.match(afterSaveAndExec.events.submits.at(-1).promptText, /结构化配置单步保存并执行验证/);
    assert.deepEqual(driver.pageErrors, [], `Unexpected page errors: ${driver.pageErrors.join(' | ')}`);

    console.log(JSON.stringify({
      ok: true,
      driver: driver.mode,
      chromeBin: driver.chromeBin,
      viewport: '1440x900',
      verified: [
        'multi-select-fan-in-inline-card-with-upstream-edges-and-enter-send',
        'card-footer-inline-followup',
        'context-menu-inline-followup',
        'output-port-drag-blank-inline-followup',
        'new-conversation-inline-card',
        'panel-new-branch-inline-card',
        'panel-new-revision-inline-card',
        'panel-switch-consultation-inline-card',
        'composer-on-demand-save-only-vs-save-and-execute-single-step',
      ],
      totalDispatches: afterSaveAndExec.events.submits.length,
    }, null, 2));
  } finally {
    if (driver) await driver.close();
    server.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
