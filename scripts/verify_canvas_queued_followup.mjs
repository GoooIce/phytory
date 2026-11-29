#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser verification (System Chrome + Playwright/CDP)
 * for GitHub Issue #21: Queued Follow-up full UI state machine & delete linkage.
 *
 * Verifies through the real mounted Shadow DOM bundle (/thoughtdag/workbench.mjs):
 * 1. Running parent exposes "排队追问…" -> spawns inline child card -> "排队发送"
 * 2. Queued visual feedback (amber pill "排队等待中", waiting banner, dashed edge)
 * 3. In-place editing while queued (textarea enabled, stays queued) & "取消排队" preserving text
 * 4. Parent normal completion -> auto-dispatches queued child with edited text & latest parent result
 * 5. Parent manual stop -> auto-reverts queued child preserving text + inline revert reason
 * 6. Deleting running parent -> native <dialog> boundary confirm reports affectedQueuedCount=1
 *    with default focus on "取消" -> confirming stop & delete reverts surviving queued child
 *    preserving handwritten text + inline revert reason.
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
const PROJECT_ID = 'proj-queued-verify';

function buildFixtureRecords() {
  const mkRootDraft = (id, x, y, text) => ({
    id,
    position: { x, y },
    data: {
      kind: 'thought',
      isRoot: true,
      question: text,
      dshPreset: 'standard',
      questionDraft: {
        version: 1,
        requestId: id,
        projectId: PROJECT_ID,
        question: text,
        branchDraftText: text,
        intent: 'root',
        sourceNodeIds: [],
        sourceSnapshots: [],
        contextText: text,
        createdAt: '2026-11-29T00:00:00Z',
        updatedAt: '2026-11-29T00:00:00Z',
        composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        researchGoal: {
          protocol: 'research-consultation.v1',
          text,
          maxCalls: 12,
          deadlineMs: 180000,
        },
      },
    },
  });

  const nodes = [
    mkRootDraft('p-complete', 60, 80, '父任务一：低氮敏感性重采样分析'),
    mkRootDraft('p-cancel', 60, 420, '父任务二：可手动停止的耗时分析'),
    mkRootDraft('p-delete', 60, 760, '父任务三：将被边界确认删除的运行任务'),
  ];

  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Queued Follow-up Verify', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startStaticHost() {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const sessionLogs = new Map();

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Queued Follow-up Verification</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script type="module">
    let nextSessionNum = 0;
    const observers = new Map();
    const submittedTurns = [];
    const cancelledSessions = [];

    window.__verifyHost = {
      submittedTurns,
      cancelledSessions,
      async finishSession(sessionId, answerText) {
        const entry = observers.get(sessionId);
        if (!entry) throw new Error('No observer for ' + sessionId);
        await fetch('/__verify/log', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            lines: [
              { type: 'session', id: sessionId },
              { type: 'turn/start', seq: 1, data: { turn: 1 } },
              { type: 'user/message', seq: 2, data: { id: 'u-' + sessionId, source: { kind: 'user', rpcId: entry.rpcId }, content: [{ type: 'text', text: entry.prompt }] } },
              { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: answerText }] } } },
              { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
            ],
          }),
        });
        entry.onSnapshot({ running: false, liveAnswers: [{ text: answerText }] });
      },
    };

    window.__dshThoughtDagHost = {
      canvasExecution: {
        listPresets: async () => [
          { id: 'standard', name: 'dsh 通用模式', description: '通用 Agent', isDefault: true },
          { id: 'review', name: '复核模式', description: '独立上下文复核' },
        ],
        listModels: async () => [
          { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
        ],
        listSkills: async () => [],
        create: async () => {
          nextSessionNum += 1;
          const sid = 'sess-e2e-' + nextSessionNum;
          await fetch('/__verify/log', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sessionId: sid,
              lines: [
                { type: 'session', id: sid },
                { type: 'turn/start', seq: 1, data: { turn: 1 } },
              ],
            }),
          });
          return sid;
        },
        cancel: async (sessionId) => {
          cancelledSessions.push(sessionId);
          return { ok: true };
        },
        observe: async (sessionId, onSnapshot) => {
          const entry = { sessionId, onSnapshot, rpcId: '', prompt: '' };
          observers.set(sessionId, entry);
          return {
            release() {},
            cancel: async () => {
              cancelledSessions.push(sessionId);
              return { ok: true };
            },
            submit: async (promptText, beforePrompt) => {
              const rpcId = 'rpc-' + sessionId + '-' + (submittedTurns.length + 1);
              entry.rpcId = rpcId;
              entry.prompt = promptText;
              await beforePrompt(rpcId);
              submittedTurns.push({ sessionId, rpcId, promptText });
              // Keep initial parent turns running; auto-complete child turns (session >= 4 or follow-up)
              const isParentTurn = promptText.startsWith('父任务');
              const lines = [
                { type: 'session', id: sessionId },
                { type: 'turn/start', seq: 1, data: { turn: 1 } },
                { type: 'user/message', seq: 2, data: { id: 'u-' + rpcId, source: { kind: 'user', rpcId }, content: [{ type: 'text', text: promptText }] } },
              ];
              if (!isParentTurn) {
                lines.push(
                  { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: '排队子追问已自动完成：基于父轮最新结论生成 Top 10 摘要。' }] } } },
                  { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
                );
              }
              await fetch('/__verify/log', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ sessionId, lines }),
              });
              onSnapshot({ running: isParentTurn, liveAnswers: [] });
              if (!isParentTurn) {
                setTimeout(() => onSnapshot({ running: false, liveAnswers: [{ text: '排队子追问已自动完成：基于父轮最新结论生成 Top 10 摘要。' }] }), 20);
              }
              return { accepted: true };
            },
          };
        },
      },
    };

    import { mountWorkbench } from '/thoughtdag/workbench.mjs';
    mountWorkbench(document.getElementById('host'));
  </script>
</body>
</html>`;

  const server = createServer(async (req, res) => {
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
    if (url.pathname === '/__verify/log' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body);
      sessionLogs.set(parsed.sessionId, parsed.lines.map((line) => JSON.stringify(line)).join('\n'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const logMatch = url.pathname.match(/\/sessions\/([^/]+)\/log$/);
    if (logMatch) {
      const sid = decodeURIComponent(logMatch[1]);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(sessionLogs.get(sid) ?? '');
      return;
    }
    if (url.pathname === '/api/workbench/canvases') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, revision: 0, values: {} }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/extensions')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ extensions: [] }));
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
  const userDataDir = await mkdtemp(join(tmpdir(), 'phytory-queued-cdp-'));
  const child = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,900',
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
      pageErrors.push(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? 'Uncaught exception');
    }
  });

  const send = (method, params = {}) => new Promise((resolveCmd, rejectCmd) => {
    const id = nextId++;
    pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  const evaluate = async (fn, ...args) => {
    const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`;
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'evaluate failed');
    }
    return res.result?.value;
  };

  const goto = async (targetUrl) => {
    await send('Page.navigate', { url: targetUrl });
    await new Promise((r) => setTimeout(r, 400));
  };

  const reload = async () => {
    await send('Page.reload', { ignoreCache: true });
    await new Promise((r) => setTimeout(r, 400));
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

  return { mode: 'system-chrome-cdp', pageErrors, evaluate, goto, reload, waitForCondition, close };
}

async function openBrowserDriver() {
  const pw = resolvePlaywrightCore(ROOT);
  if (pw) {
    const browser = await launchBrowser(pw.chromium, { headed: false });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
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
      pageErrors,
      evaluate,
      goto: (u) => page.goto(u, { waitUntil: 'domcontentloaded' }),
      reload: () => page.reload({ waitUntil: 'domcontentloaded' }),
      seedIdb: (records) => seedIndexedDbRecords(page, records),
      waitForCondition,
      close: async () => {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  }
  const chromeBin = resolveSystemChrome();
  if (!chromeBin) throw new Error('Neither playwright-core nor System Chrome was found.');
  return createDirectChromeDriver(chromeBin);
}

const { server, url } = await startStaticHost();
let driver = null;

try {
  const records = buildFixtureRecords();
  driver = await openBrowserDriver();
  console.log(`[verify-queued] driver=${driver.mode} viewport=1440x900`);

  await driver.goto(url);
  if (driver.seedIdb) {
    await driver.seedIdb(records);
  } else {
    await driver.evaluate(async (entries) => {
      await new Promise((resolveDone, rejectDone) => {
        const req = indexedDB.open('keyval-store');
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('keyval')) req.result.createObjectStore('keyval');
        };
        req.onerror = () => rejectDone(req.error);
        req.onsuccess = () => {
          const tx = req.result.transaction('keyval', 'readwrite');
          const store = tx.objectStore('keyval');
          for (const [k, v] of entries) store.put(v, k);
          tx.oncomplete = () => resolveDone();
          tx.onerror = () => rejectDone(tx.error);
        };
      });
    }, records);
  }
  await driver.evaluate((projectId) => {
    localStorage.setItem(`thoughtdag.workbenchView.${projectId}`, JSON.stringify({ x: 20, y: 20, zoom: 1 }));
    localStorage.setItem('thoughtdag.workbenchUi', JSON.stringify({ route: 'canvas', inspectorOpen: false }));
  }, PROJECT_ID);

  await driver.reload();
  await driver.waitForCondition(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-node-id="p-complete"]')), null, 'canvas mounted');

  const clickShadow = async (selector) => {
    const ok = await driver.evaluate((sel) => {
      const el = document.getElementById('host')?.shadowRoot?.querySelector(sel);
      if (!el) return false;
      el.click();
      return true;
    }, selector);
    assert.equal(ok, true, `Missing clickable selector: ${selector}`);
  };

  const typeShadowTextarea = async (nodeId, text) => {
    const ok = await driver.evaluate(([id, value]) => {
      const shadow = document.getElementById('host')?.shadowRoot;
      const el = shadow?.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
      if (!el || el.disabled) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }, [nodeId, text]);
    assert.equal(ok, true, `Failed to type into textarea for ${nodeId}`);
  };

  const setSelectValue = async (nodeId, selectorAttr, value) => {
    const ok = await driver.evaluate(([id, attr, val]) => {
      const shadow = document.getElementById('host')?.shadowRoot;
      const card = shadow?.querySelector(`[data-workbench-node-id="${CSS.escape(id)}"]`);
      const sel = card?.querySelector(`[${attr}]`);
      if (!sel || sel.disabled) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
      setter?.call(sel, val);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, [nodeId, selectorAttr, value]);
    assert.equal(ok, true, `Failed to set select ${selectorAttr} on ${nodeId}`);
  };

  // --- SCENARIO 1: Running parent -> spawn child -> queue -> edit in place -> cancel -> re-queue -> parent completes -> auto-dispatch ---
  await clickShadow('[data-branch-send="p-complete"]');
  await driver.waitForCondition(
    () => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-queued-follow-up-trigger="p-complete"]')),
    null,
    'p-complete running with queued follow-up trigger',
  );

  // Spawn child follow-up card from running parent
  await clickShadow('[data-queued-follow-up-trigger="p-complete"]');
  const child1Id = await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const nodes = [...(shadow?.querySelectorAll('[data-canvas-draft-node]') ?? [])];
    const created = nodes.find((el) => el.getAttribute('data-canvas-draft-node')?.startsWith('branch-'));
    return created?.getAttribute('data-canvas-draft-node') ?? null;
  }, null, 'child1 branch draft created');

  // Switch preset to 'review' so auto-dispatch compiles full parent context into the new prompt
  await setSelectValue(child1Id, 'data-dsh-preset-select', 'review');
  await typeShadowTextarea(child1Id, '初稿排队追问：汇总稳定基因');
  await driver.waitForCondition(
    (id) => {
      const btn = document.getElementById('host')?.shadowRoot?.querySelector(`[data-queue-submit="${CSS.escape(id)}"]`);
      return Boolean(btn && !btn.disabled && btn.textContent?.includes('排队发送'));
    },
    child1Id,
    '排队发送 button enabled',
  );

  // Click 「排队发送」 -> verify queued visual state
  await clickShadow(`[data-queue-submit="${child1Id}"]`);
  const queuedSnap = await driver.waitForCondition((id) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const card = shadow?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`);
    if (!card || card.getAttribute('data-draft-queued') !== 'true') return null;
    const textarea = card.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
    const cancelBtn = card.querySelector(`[data-queue-cancel="${CSS.escape(id)}"]`);
    if (!cancelBtn || cancelBtn.disabled) return null;
    const pill = card.querySelector('[data-queued-status-pill]');
    const banner = card.querySelector('[data-queue-waiting-banner]');
    const queuedEdge = shadow?.querySelector('[data-edge-queued="true"]');
    return {
      pillText: pill?.textContent?.trim() ?? '',
      bannerText: banner?.textContent?.trim() ?? '',
      textareaDisabled: Boolean(textarea?.disabled),
      hasQueuedEdge: Boolean(queuedEdge),
    };
  }, child1Id, 'child1 queued visual feedback');

  assert.equal(queuedSnap.pillText, '排队等待中');
  assert.match(queuedSnap.bannerText, /排队等待中/);
  assert.equal(queuedSnap.textareaDisabled, false, 'textarea must remain editable while queued');
  assert.equal(queuedSnap.hasQueuedEdge, true, 'edge to queued child must display queued visual style');

  // Edit text in-place while queued -> remains queued
  await typeShadowTextarea(child1Id, '原地修改后的排队追问：输出置信区间');
  const editedSnap = await driver.evaluate((id) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const card = shadow?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`);
    const textarea = card?.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
    return {
      queued: card?.getAttribute('data-draft-queued'),
      value: textarea?.value ?? '',
    };
  }, child1Id);
  assert.equal(editedSnap.queued, 'true');
  assert.equal(editedSnap.value, '原地修改后的排队追问：输出置信区间');

  // Cancel queue -> reverts to editable draft preserving edited text
  await clickShadow(`[data-queue-cancel="${child1Id}"]`);
  const cancelledSnap = await driver.waitForCondition((id) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const card = shadow?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`);
    if (!card || card.getAttribute('data-draft-queued') !== 'false') return null;
    const submitBtn = card.querySelector(`[data-queue-submit="${CSS.escape(id)}"]`);
    const textarea = card.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
    if (!submitBtn || submitBtn.disabled) return null;
    return { value: textarea?.value ?? '', disabled: Boolean(textarea?.disabled) };
  }, child1Id, 'child1 cancelled back to editable draft');
  assert.equal(cancelledSnap.value, '原地修改后的排队追问：输出置信区间');
  assert.equal(cancelledSnap.disabled, false);

  // Re-queue -> then finish parent turn -> verify auto-dispatch & completion with latest parent result
  await clickShadow(`[data-queue-submit="${child1Id}"]`);
  await driver.waitForCondition(
    (id) => document.getElementById('host')?.shadowRoot?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`)?.getAttribute('data-draft-queued') === 'true',
    child1Id,
    'child1 re-queued',
  );
  await driver.evaluate(async () => {
    const parentTurn = window.__verifyHost.submittedTurns.find((t) => t.promptText.includes('父任务一'));
    await window.__verifyHost.finishSession(parentTurn.sessionId, '父任务一最终完成结论：98.4% 重采样中 HSP70 排名前 3。');
  });
  const autoDispatchInfo = await driver.waitForCondition((id) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const childCard = shadow?.querySelector(`[data-workbench-node-id="${CSS.escape(id)}"]`);
    if (!childCard || childCard.getAttribute('data-dsh-turn-state') !== 'completed') return null;
    const childTurn = window.__verifyHost.submittedTurns.find((t) => t.promptText.includes('原地修改后的排队追问'));
    return {
      cardText: childCard.textContent?.trim() ?? '',
      dispatchedPrompt: childTurn?.promptText ?? '',
    };
  }, child1Id, 'child1 auto-dispatched and completed');
  assert.match(autoDispatchInfo.dispatchedPrompt, /98\.4% 重采样中 HSP70 排名前 3/);
  assert.match(autoDispatchInfo.dispatchedPrompt, /原地修改后的排队追问：输出置信区间/);
  console.log('[verify-queued] Scenario 1 PASSED: queue -> edit in place -> cancel -> re-queue -> auto-dispatch on parent complete');

  // --- SCENARIO 2: Running parent manually cancelled -> child auto-reverts preserving text + inline revert reason ---
  await clickShadow('[data-branch-send="p-cancel"]');
  await driver.waitForCondition(
    () => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-queued-follow-up-trigger="p-cancel"]')),
    null,
    'p-cancel running',
  );
  await clickShadow('[data-queued-follow-up-trigger="p-cancel"]');
  const child2Id = await driver.waitForCondition((excludeId) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const nodes = [...(shadow?.querySelectorAll('[data-canvas-draft-node]') ?? [])];
    const created = nodes.find((el) => {
      const id = el.getAttribute('data-canvas-draft-node');
      return id?.startsWith('branch-') && id !== excludeId;
    });
    return created?.getAttribute('data-canvas-draft-node') ?? null;
  }, child1Id, 'child2 branch draft created');

  const child2Text = '父轮取消后必须完整保留的手写追问';
  await typeShadowTextarea(child2Id, child2Text);
  await clickShadow(`[data-queue-submit="${child2Id}"]`);
  await driver.waitForCondition(
    (id) => document.getElementById('host')?.shadowRoot?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`)?.getAttribute('data-draft-queued') === 'true',
    child2Id,
    'child2 queued',
  );

  // Click 「停止」 on running parent card
  await clickShadow('[data-workbench-node-id="p-cancel"] [data-dsh-cancel-btn]');
  const cancelRevertSnap = await driver.waitForCondition((id) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const card = shadow?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`);
    const reasonEl = card?.querySelector(`[data-queue-revert-reason="${CSS.escape(id)}"]`);
    if (!card || !reasonEl || card.getAttribute('data-draft-queued') !== 'false') return null;
    const textarea = card.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
    return {
      queueState: card.getAttribute('data-queue-state'),
      reasonText: reasonEl.textContent?.trim() ?? '',
      preservedText: textarea?.value ?? '',
      textareaDisabled: Boolean(textarea?.disabled),
    };
  }, child2Id, 'child2 auto-reverted on parent cancel');
  assert.equal(cancelRevertSnap.queueState, 'reverted');
  assert.equal(cancelRevertSnap.preservedText, child2Text);
  assert.equal(cancelRevertSnap.textareaDisabled, false);
  assert.match(cancelRevertSnap.reasonText, /取消/);
  console.log('[verify-queued] Scenario 2 PASSED: parent manual cancel -> auto-revert preserving text + inline revert reason');

  // --- SCENARIO 3: Boundary delete of running parent -> dialog reports affectedQueuedCount=1 + default focus cancel -> confirm reverts child ---
  await clickShadow('[data-branch-send="p-delete"]');
  await driver.waitForCondition(
    () => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-queued-follow-up-trigger="p-delete"]')),
    null,
    'p-delete running',
  );
  await clickShadow('[data-queued-follow-up-trigger="p-delete"]');
  const child3Id = await driver.waitForCondition((excluded) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const nodes = [...(shadow?.querySelectorAll('[data-canvas-draft-node]') ?? [])];
    const created = nodes.find((el) => {
      const id = el.getAttribute('data-canvas-draft-node');
      return id?.startsWith('branch-') && !excluded.includes(id);
    });
    return created?.getAttribute('data-canvas-draft-node') ?? null;
  }, [child1Id, child2Id], 'child3 branch draft created');

  const child3Text = '父节点被删后仍需完整保留的追问草稿';
  await typeShadowTextarea(child3Id, child3Text);
  await clickShadow(`[data-queue-submit="${child3Id}"]`);
  await driver.waitForCondition(
    (id) => document.getElementById('host')?.shadowRoot?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`)?.getAttribute('data-draft-queued') === 'true',
    child3Id,
    'child3 queued',
  );

  // Select running parent p-delete and press Delete
  await clickShadow('[data-workbench-node-id="p-delete"]');
  await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const nodeEl = shadow?.querySelector('[data-workbench-node-id="p-delete"]');
    nodeEl?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  });

  const boundarySnap = await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const dialog = shadow?.querySelector('[data-boundary-delete-dialog]');
    if (!dialog || !dialog.open) return null;
    const cancelBtn = dialog.querySelector('[data-confirm-cancel]');
    return {
      runningCount: dialog.getAttribute('data-boundary-running-count'),
      totalCount: dialog.getAttribute('data-boundary-total-count'),
      affectedQueuedCount: dialog.getAttribute('data-boundary-affected-queued-count'),
      text: dialog.textContent?.trim() ?? '',
      cancelFocused: shadow.activeElement === cancelBtn,
    };
  }, null, 'boundary delete dialog opened');

  assert.equal(boundarySnap.runningCount, '1');
  assert.equal(boundarySnap.totalCount, '1');
  assert.equal(boundarySnap.affectedQueuedCount, '1');
  assert.match(boundarySnap.text, /1 张下游排队追问卡/);
  assert.equal(boundarySnap.cancelFocused, true, 'boundary confirmation must default focus to 取消');

  // Confirm stop and delete
  await clickShadow('[data-boundary-delete-dialog] [data-confirm-accept]');
  const deleteRevertSnap = await driver.waitForCondition((id) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const parentStillThere = Boolean(shadow?.querySelector('[data-workbench-node-id="p-delete"]'));
    if (parentStillThere) return null;
    const card = shadow?.querySelector(`[data-canvas-draft-node="${CSS.escape(id)}"]`);
    const reasonEl = card?.querySelector(`[data-queue-revert-reason="${CSS.escape(id)}"]`);
    if (!card || !reasonEl || card.getAttribute('data-draft-queued') !== 'false') return null;
    const textarea = card.querySelector(`[data-research-canvas-draft-input="${CSS.escape(id)}"]`);
    return {
      queueState: card.getAttribute('data-queue-state'),
      reasonText: reasonEl.textContent?.trim() ?? '',
      preservedText: textarea?.value ?? '',
      textareaDisabled: Boolean(textarea?.disabled),
    };
  }, child3Id, 'child3 auto-reverted after boundary delete');

  assert.equal(deleteRevertSnap.queueState, 'reverted');
  assert.equal(deleteRevertSnap.preservedText, child3Text);
  assert.equal(deleteRevertSnap.textareaDisabled, false);
  assert.match(deleteRevertSnap.reasonText, /父节点已被删除/);
  console.log('[verify-queued] Scenario 3 PASSED: boundary delete dialog affectedQueuedCount=1 -> confirm -> child reverted preserving text');

  assert.deepEqual(driver.pageErrors, [], `Unexpected page errors: ${driver.pageErrors.join(' | ')}`);
  console.log('\n[verify-queued] ALL DESKTOP 1440x900 QUEUED FOLLOW-UP CHECKS PASSED');
} finally {
  await driver?.close().catch(() => {});
  server.close();
}
