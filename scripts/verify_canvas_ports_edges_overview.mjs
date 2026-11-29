#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser geometric & interaction verification (System Chrome)
 * for GitHub Issue #19:
 *  - Port handle decoupling from --wb-zoom, coaxial vertical midpoint alignment (top: 50%),
 *    zero gap between edge endpoints and visible port dots across 0.25–2.0, generous hit area.
 *  - Overview-tier port hiding by default, reveal on hover / selection / active wire drag,
 *    node drag layout adjustment, on-demand wire creation, double-click node -> work (1.0),
 *    double-click FrameNodeCard title -> fit Frame viewport.
 *  - Continuous screen-pixel edge stroke (~1.5–2px visual, zero tier jump),
 *    markerUnits="userSpaceOnUse" with bounded inverse-zoom sizing clamp(10 / z, 10, 22),
 *    passive edge labels (scissors, merge badge) hidden in overview, scaled selected edge chip.
 *  - Measured-rect mirror wrap-around routing preferring inter-row horizontal corridor (> 24px)
 *    before falling back to outer top/bottom bypass without intersecting cards.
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
const PROJECT_ID = 'proj-ports-edges-verify';

function buildFixtureRecords() {
  const nodes = [
    {
      id: 'n-frame',
      position: { x: 40, y: 40 },
      width: 1120,
      height: 680,
      data: { kind: 'frame', question: '核心验证区域', frameColor: 'blue', frameCarry: false },
    },
    {
      id: 'n-a',
      position: { x: 90, y: 120 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '节点 A：起点问题',
        response: '节点 A 的工作档正文回答内容，确保具有稳定的卡片高度与端口中点对齐。',
        summary: 'A 核心结论',
        topic: '起点',
      },
    },
    {
      id: 'n-b',
      position: { x: 640, y: 120 },
      data: {
        kind: 'thought',
        question: '节点 B：右侧承接',
        response: '节点 B 位于节点 A 右侧，且向右下方左侧节点 C 形成对角线镜像回绕连线。',
        summary: 'B 核心结论',
        topic: '承接',
      },
    },
    {
      id: 'n-c',
      position: { x: 90, y: 470 },
      data: {
        kind: 'thought',
        question: '节点 C：下排左侧回绕目标',
        response: '节点 C 位于节点 B 左下方，与上排存在明确纵向无重叠空隙。',
        summary: 'C 核心结论',
        topic: '回绕目标',
      },
    },
    {
      id: 'n-d',
      position: { x: 640, y: 470 },
      data: {
        kind: 'thought',
        question: '节点 D：多输入合并节点',
        response: '节点 D 接收来自 A 和 C 的两条结构连线，在工作档显示合并序号圆标。',
        summary: 'D 合并结论',
        topic: '合并节点',
      },
    },
    {
      id: 'n-doc',
      position: { x: 1260, y: 120 },
      data: {
        kind: 'file',
        question: 'source_notes.csv',
        attachmentNames: ['source_notes.csv'],
      },
    },
    {
      id: 'n-excerpt',
      position: { x: 1760, y: 120 },
      data: {
        kind: 'note',
        question: '摘录片段：跨行回绕与端口边界校验。',
        researchExcerpt: {
          sourceNodeId: 'n-doc',
          sourceKind: 'file',
          quote: '摘录片段：跨行回绕与端口边界校验。',
        },
      },
    },
    {
      id: 'n-row-right',
      position: { x: 1760, y: 470 },
      data: {
        kind: 'thought',
        question: '同行右侧源节点',
        response: '与左侧目标同行纵向重叠，应绕行外侧实测上下边界。',
        summary: '同行源',
      },
    },
    {
      id: 'n-row-left',
      position: { x: 1260, y: 470 },
      data: {
        kind: 'thought',
        question: '同行左侧目标节点',
        response: '与同行右侧源节点纵向重叠。',
        summary: '同行目标',
      },
    },
    {
      id: 'n-free',
      position: { x: 1260, y: 820 },
      data: {
        kind: 'prompt',
        question: '概览自由节点',
        instruction: '用于测试概览档拖拽、按需连线与双击回工作档。',
      },
    },
    {
      id: 'n-wire-target',
      position: { x: 1760, y: 820 },
      data: {
        kind: 'thought',
        question: '概览连线目标卡',
        response: '用于验证概览档下拖线新建连线。',
        summary: '连线目标',
      },
    },
  ];

  const edges = [
    { id: 'e-a-b', source: 'n-a', target: 'n-b', data: { kind: 'structural' } },
    { id: 'e-b-c', source: 'n-b', target: 'n-c', data: { kind: 'structural' } },
    { id: 'e-b-d', source: 'n-b', target: 'n-d', data: { kind: 'structural' } },
    { id: 'e-a-d', source: 'n-a', target: 'n-d', data: { kind: 'structural' } },
    { id: 'e-c-d', source: 'n-c', target: 'n-d', data: { kind: 'structural' } },
    { id: 'e-doc-excerpt', source: 'n-doc', target: 'n-excerpt', data: { kind: 'derivation' } },
    { id: 'e-same-row', source: 'n-row-right', target: 'n-row-left', data: { kind: 'structural' } },
  ];

  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ports & Edges Verify', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges } }],
  ];
}

async function startStaticHost() {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ports & Edges Verification</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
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
    if (url.pathname.startsWith('/thoughtdag/api/workbench/extensions')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ extensions: [] }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, items: [], associations: [], projects: [], bindings: {}, custom: [], hidden: [] }));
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
  const userDataDir = await mkdtemp(join(tmpdir(), 'phytory-cdp-ports-'));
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
    const onData = (chunk) => {
      stderr += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) {
        clearTimeout(timeout);
        resolveWs(match[1]);
      }
    };
    child.stderr.on('data', onData);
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

  const mouseMove = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  const mouseDown = (x, y, clickCount = 1) => send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount });
  const mouseUp = (x, y, clickCount = 1) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount });
  const mouseClick = async (x, y) => {
    await mouseMove(x, y);
    await mouseDown(x, y, 1);
    await mouseUp(x, y, 1);
  };
  const mouseDblClick = async (x, y) => {
    await mouseMove(x, y);
    await mouseDown(x, y, 1);
    await mouseUp(x, y, 1);
    await new Promise((r) => setTimeout(r, 40));
    await mouseDown(x, y, 2);
    await mouseUp(x, y, 2);
  };
  const mouseDrag = async (x1, y1, x2, y2, steps = 10) => {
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

  const goto = async (targetUrl) => {
    await send('Page.navigate', { url: targetUrl });
    await new Promise((r) => setTimeout(r, 400));
  };

  const reload = async () => {
    await send('Page.reload', { ignoreCache: true });
    await new Promise((r) => setTimeout(r, 400));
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

  const close = async () => {
    try { ws.close(); } catch { /* ignore */ }
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 150));
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  };

  return {
    mode: 'system-chrome-cdp',
    pageErrors,
    evaluate,
    goto,
    reload,
    waitForShadowSelector,
    clickShadowSelector,
    mouseMove,
    mouseDown,
    mouseUp,
    mouseClick,
    mouseDblClick,
    mouseDrag,
    close,
  };
}

async function openBrowserDriver() {
  const pw = resolvePlaywrightCore(ROOT);
  if (pw) {
    const browser = await launchBrowser(pw.chromium, { headed: false });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    return {
      mode: `playwright-core (${pw.source})`,
      pageErrors,
      evaluate: (fn, ...args) => (args.length <= 1 ? page.evaluate(fn, args[0]) : page.evaluate(([fStr, a]) => eval(`(${fStr})`)(...a), [fn.toString(), args])),
      goto: (u) => page.goto(u, { waitUntil: 'domcontentloaded' }),
      reload: () => page.reload({ waitUntil: 'domcontentloaded' }),
      waitForShadowSelector: (sel, timeout = 20_000) => page.locator(sel).waitFor({ timeout }),
      clickShadowSelector: (sel) => page.locator(sel).click(),
      seedIdb: (records) => seedIndexedDbRecords(page, records),
      mouseMove: (x, y) => page.mouse.move(x, y),
      mouseDown: async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); },
      mouseUp: async (x, y) => { await page.mouse.move(x, y); await page.mouse.up(); },
      mouseClick: (x, y) => page.mouse.click(x, y),
      mouseDblClick: (x, y) => page.mouse.dblclick(x, y),
      mouseDrag: async (x1, y1, x2, y2, steps = 10) => {
        await page.mouse.move(x1, y1);
        await page.mouse.down();
        await page.mouse.move(x2, y2, { steps });
        await page.mouse.up();
      },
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

async function readGeometry(driver) {
  return driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    if (!shadow) return null;
    const canvas = shadow.querySelector('[data-workbench-canvas]');
    const wrapper = shadow.querySelector('.wb-flowwrap');
    const viewportEl = shadow.querySelector('.react-flow__viewport');
    const tier = canvas?.getAttribute('data-workbench-zoom-tier') ?? null;
    const cssZoom = Number(wrapper ? getComputedStyle(wrapper).getPropertyValue('--wb-zoom').trim() : '1') || 1;
    const stageClasses = wrapper?.className ?? '';

    // Parse React Flow viewport transform matrix(zoom, 0, 0, zoom, panX, panY)
    const tf = viewportEl ? getComputedStyle(viewportEl).transform : 'none';
    let panX = 0; let panY = 0; let vpZoom = cssZoom;
    if (tf && tf !== 'none') {
      const m = new DOMMatrixReadOnly(tf);
      vpZoom = m.a;
      panX = m.e;
      panY = m.f;
    }
    const wrapperRect = wrapper?.getBoundingClientRect() ?? { left: 0, top: 0, width: 1440, height: 900 };
    const flowToScreen = (fx, fy) => ({
      x: wrapperRect.left + panX + fx * vpZoom,
      y: wrapperRect.top + panY + fy * vpZoom,
    });
    const screenToFlowRect = (r) => ({
      left: (r.left - wrapperRect.left - panX) / vpZoom,
      right: (r.right - wrapperRect.left - panX) / vpZoom,
      top: (r.top - wrapperRect.top - panY) / vpZoom,
      bottom: (r.bottom - wrapperRect.top - panY) / vpZoom,
      width: r.width / vpZoom,
      height: r.height / vpZoom,
    });

    const inspectNode = (id) => {
      const el = shadow.querySelector(`[data-workbench-node-id="${CSS.escape(id)}"]`);
      if (!el) return null;
      const cardRect = el.getBoundingClientRect();
      const inHandle = el.querySelector('.wb-handle--in');
      const outHandle = el.querySelector('.wb-handle--out');
      const inDot = el.querySelector('[data-port-dot="in"]');
      const outDot = el.querySelector('[data-port-dot="out"]');
      const outHit = el.querySelector('.wb-port-hit--out');
      const inHit = el.querySelector('.wb-port-hit--in');
      const frameTitle = el.querySelector('[data-frame-title]');
      const rectInfo = (node) => {
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          cx: r.left + r.width / 2,
          cy: r.top + r.height / 2,
          flowWidth: r.width / vpZoom,
          flowHeight: r.height / vpZoom,
          opacity: Number(getComputedStyle(node).opacity),
        };
      };
      return {
        cardScreen: {
          left: cardRect.left,
          right: cardRect.right,
          top: cardRect.top,
          bottom: cardRect.bottom,
          width: cardRect.width,
          height: cardRect.height,
          cx: cardRect.left + cardRect.width / 2,
          cy: cardRect.top + cardRect.height / 2,
        },
        cardFlow: screenToFlowRect(cardRect),
        inHandle: rectInfo(inHandle),
        outHandle: rectInfo(outHandle),
        inDot: rectInfo(inDot),
        outDot: rectInfo(outDot),
        inHit: rectInfo(inHit),
        outHit: rectInfo(outHit),
        frameTitle: rectInfo(frameTitle),
      };
    };

    const parsePathEndpoints = (d) => {
      const mStart = /^M\s+([-\d.]+)\s+([-\d.]+)/.exec(d);
      const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      if (!mStart || nums.length < 4) return null;
      const sx = Number(mStart[1]);
      const sy = Number(mStart[2]);
      const tx = nums[nums.length - 2];
      const ty = nums[nums.length - 1];
      return {
        startFlow: { x: sx, y: sy },
        endFlow: { x: tx, y: ty },
        startScreen: flowToScreen(sx, sy),
        endScreen: flowToScreen(tx, ty),
        cubicCount: (d.match(/\bC\b/g) ?? []).length,
      };
    };

    const inspectEdge = (id) => {
      const g = shadow.querySelector(`[data-workbench-edge-id="${CSS.escape(id)}"]`);
      if (!g) return null;
      const pathEl = g.querySelector('.react-flow__edge-path');
      const d = pathEl?.getAttribute('d') ?? '';
      const strokeFlowPx = pathEl ? Number.parseFloat(getComputedStyle(pathEl).strokeWidth) : 0;
      const strokeScreenPx = strokeFlowPx * vpZoom;
      const endpoints = parsePathEndpoints(d);
      return {
        id,
        kind: g.getAttribute('data-edge-kind'),
        mirrored: g.getAttribute('data-edge-mirrored') === 'true',
        corridorY: g.getAttribute('data-edge-corridor-y') ? Number(g.getAttribute('data-edge-corridor-y')) : null,
        d,
        strokeFlowPx,
        strokeScreenPx,
        markerEnd: pathEl?.getAttribute('marker-end') ?? null,
        endpoints,
      };
    };

    const markerIds = ['wb-arrow-structural', 'wb-arrow-reference', 'wb-arrow-watch', 'wb-arrow-selected'];
    const markers = {};
    for (const mid of markerIds) {
      const el = shadow.getElementById(mid);
      markers[mid] = el ? {
        markerUnits: el.getAttribute('markerUnits'),
        markerWidth: Number(el.getAttribute('markerWidth')),
        markerHeight: Number(el.getAttribute('markerHeight')),
      } : null;
    }

    const scissorsCount = shadow.querySelectorAll('.wb-edge-scissors').length;
    const mergeBadgeCount = shadow.querySelectorAll('.wb-edge-merge').length;
    const edgeChipEl = shadow.querySelector('[data-workbench-edge-chip]');
    const edgeChip = edgeChipEl ? {
      edgeId: edgeChipEl.getAttribute('data-workbench-edge-chip'),
      rect: (() => {
        const r = edgeChipEl.getBoundingClientRect();
        return { width: r.width, height: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      })(),
      hasUnlink: Boolean(edgeChipEl.querySelector('[data-unlink-edge]')),
    } : null;

    const allEdgeIds = Array.from(shadow.querySelectorAll('[data-workbench-edge-id]')).map(el => el.getAttribute('data-workbench-edge-id'));

    return {
      tier,
      cssZoom,
      vpZoom,
      wrapperRect: { left: wrapperRect.left, top: wrapperRect.top, width: wrapperRect.width, height: wrapperRect.height },
      stageClasses,
      markers,
      scissorsCount,
      mergeBadgeCount,
      edgeChip,
      allEdgeIds,
      nodes: {
        'n-frame': inspectNode('n-frame'),
        'n-a': inspectNode('n-a'),
        'n-b': inspectNode('n-b'),
        'n-c': inspectNode('n-c'),
        'n-d': inspectNode('n-d'),
        'n-row-right': inspectNode('n-row-right'),
        'n-row-left': inspectNode('n-row-left'),
        'n-free': inspectNode('n-free'),
        'n-wire-target': inspectNode('n-wire-target'),
      },
      edges: {
        'e-a-b': inspectEdge('e-a-b'),
        'e-b-c': inspectEdge('e-b-c'),
        'e-a-d': inspectEdge('e-a-d'),
        'e-c-d': inspectEdge('e-c-d'),
        'e-doc-excerpt': inspectEdge('e-doc-excerpt'),
        'e-same-row': inspectEdge('e-same-row'),
      },
    };
  });
}

async function stepZoomTo(driver, targetZoom) {
  const tol = targetZoom <= 0.26 || targetZoom >= 1.99 ? 0.008 : 0.05;
  for (let i = 0; i < 20; i += 1) {
    const snap = await readGeometry(driver);
    if (Math.abs(snap.cssZoom - targetZoom) <= tol) break;
    const action = snap.cssZoom > targetZoom ? 'zoom-out' : 'zoom-in';
    await driver.clickShadowSelector(`[data-workbench-action="${action}"]`);
    await new Promise((r) => setTimeout(r, 220));
  }
  await new Promise((r) => setTimeout(r, 250));
}

function assertPortAndEdgeGeometry(snap, label) {
  const z = snap.vpZoom;
  // 1. Handle decoupling & coaxial alignment on n-b (has both in & out)
  const nb = snap.nodes['n-b'];
  assert.ok(nb && nb.inHandle && nb.outHandle && nb.inDot && nb.outDot && nb.outHit, `[${label}] missing n-b ports`);
  assert.ok(nb.inHandle.flowWidth <= 1.5 && nb.inHandle.flowHeight <= 1.5, `[${label}] inHandle flow size must stay constant ~1px, got ${nb.inHandle.flowWidth.toFixed(2)}x${nb.inHandle.flowHeight.toFixed(2)}`);
  assert.ok(nb.outHandle.flowWidth <= 1.5 && nb.outHandle.flowHeight <= 1.5, `[${label}] outHandle flow size must stay constant ~1px, got ${nb.outHandle.flowWidth.toFixed(2)}x${nb.outHandle.flowHeight.toFixed(2)}`);
  // Coaxial vertical midpoint alignment (in, out, and card midpoint)
  assert.ok(Math.abs(nb.inDot.cy - nb.cardScreen.cy) <= 1.5, `[${label}] inDot Y (${nb.inDot.cy.toFixed(1)}) must match card midY (${nb.cardScreen.cy.toFixed(1)})`);
  assert.ok(Math.abs(nb.outDot.cy - nb.cardScreen.cy) <= 1.5, `[${label}] outDot Y (${nb.outDot.cy.toFixed(1)}) must match card midY (${nb.cardScreen.cy.toFixed(1)})`);
  assert.ok(Math.abs(nb.inDot.cy - nb.outDot.cy) <= 1.0, `[${label}] inDot & outDot must be coaxial`);
  // Generous clickable hit area on inner hit span
  assert.ok(nb.outHit.width >= 14 && nb.outHit.height >= 14, `[${label}] hit target must stay clickable (${nb.outHit.width.toFixed(1)}x${nb.outHit.height.toFixed(1)})`);

  // 2. Zero gap between edge e-a-b endpoints and visible port dots (n-a outDot <-> e-a-b start, e-a-b end <-> n-b inDot)
  const na = snap.nodes['n-a'];
  const eab = snap.edges['e-a-b'];
  assert.ok(na?.outDot && eab?.endpoints, `[${label}] missing e-a-b or n-a outDot`);
  const startGap = Math.hypot(eab.endpoints.startScreen.x - na.outDot.cx, eab.endpoints.startScreen.y - na.outDot.cy);
  const endGap = Math.hypot(eab.endpoints.endScreen.x - nb.inDot.cx, eab.endpoints.endScreen.y - nb.inDot.cy);
  assert.ok(startGap <= 1.5, `[${label}] source port zero-gap violated: gap=${startGap.toFixed(2)}px at z=${z.toFixed(2)}`);
  assert.ok(endGap <= 1.5, `[${label}] target port zero-gap violated: gap=${endGap.toFixed(2)}px at z=${z.toFixed(2)}`);

  // 3. Continuous screen-pixel edge stroke (~1.5–2.0px visual)
  assert.ok(
    eab.strokeScreenPx >= 1.45 && eab.strokeScreenPx <= 2.05,
    `[${label}] strokeScreenPx must stay in ~1.5-2.0px, got ${eab.strokeScreenPx.toFixed(2)}px (flow=${eab.strokeFlowPx.toFixed(2)}px @ z=${z.toFixed(2)})`,
  );

  // 4. userSpaceOnUse SVG markers with bounded inverse-zoom size clamp(10/z, 10, 22)
  const expectedArrow = Number(Math.min(22, Math.max(10, 10 / Math.min(2, Math.max(0.25, z)))).toFixed(1));
  for (const [mid, m] of Object.entries(snap.markers)) {
    assert.ok(m, `[${label}] missing marker ${mid}`);
    assert.equal(m.markerUnits, 'userSpaceOnUse', `[${label}] ${mid} must use userSpaceOnUse`);
    const exp = mid === 'wb-arrow-selected' ? expectedArrow + 2 : expectedArrow;
    assert.ok(
      Math.abs(m.markerWidth - exp) <= 0.6 && Math.abs(m.markerHeight - exp) <= 0.6,
      `[${label}] ${mid} expected size ~${exp}, got ${m.markerWidth}x${m.markerHeight} at z=${z.toFixed(2)}`,
    );
  }
}

const { server, url } = await startStaticHost();
let driver = null;

try {
  const records = buildFixtureRecords();
  driver = await openBrowserDriver();
  console.log(`[verify-ports-edges] driver=${driver.mode} viewport=1440x900`);

  await driver.goto(url);
  if (driver.seedIdb) {
    await driver.seedIdb(records);
  } else {
    await driver.evaluate(async (entries) => {
      await new Promise((resolveDone, rejectDone) => {
        const request = indexedDB.open('keyval-store');
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('keyval')) request.result.createObjectStore('keyval');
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
    localStorage.setItem(`thoughtdag.workbenchView.${projectId}`, JSON.stringify({ x: 20, y: 20, zoom: 1 }));
    localStorage.setItem('thoughtdag.workbenchUi', JSON.stringify({ route: 'canvas', inspectorOpen: false }));
  }, PROJECT_ID);

  await driver.reload();
  await driver.waitForShadowSelector('[data-workbench-canvas]', 20_000);
  await driver.waitForShadowSelector('[data-workbench-node-id="n-a"]', 20_000);
  await driver.waitForShadowSelector('[data-workbench-edge-id="e-a-b"]', 20_000);
  await new Promise((r) => setTimeout(r, 450));

  // === 1. WORK TIER @ zoom=1.0 ===
  const work10 = await readGeometry(driver);
  assert.equal(work10.tier, 'work');
  assertPortAndEdgeGeometry(work10, 'work@1.0');
  // Passive decorative edge labels MUST be visible in work tier
  assert.ok(work10.scissorsCount >= 1, `work tier should render scissors label on derivation edge, got ${work10.scissorsCount}`);
  assert.ok(work10.mergeBadgeCount >= 2, `work tier should render merge badges on merged edges, got ${work10.mergeBadgeCount}`);
  // Diagonal mirror wrap-around e-b-c in work tier: check inter-row horizontal corridor
  const nbWork = work10.nodes['n-b'].cardFlow;
  const ncWork = work10.nodes['n-c'].cardFlow;
  const ebcWork = work10.edges['e-b-c'];
  assert.equal(ebcWork.mirrored, true, 'e-b-c must be routed as mirror wrap-around');
  assert.equal(ebcWork.endpoints.cubicCount, 2, 'mirror wrap-around must use two smooth cubic segments');
  assert.ok(
    ncWork.top > nbWork.bottom + 24,
    `fixture row gap must exceed 24px (nb.bottom=${nbWork.bottom.toFixed(1)}, nc.top=${ncWork.top.toFixed(1)})`,
  );
  assert.ok(
    ebcWork.corridorY > nbWork.bottom && ebcWork.corridorY < ncWork.top,
    `e-b-c corridorY (${ebcWork.corridorY}) must thread inter-row gap (${nbWork.bottom.toFixed(1)}..${ncWork.top.toFixed(1)})`,
  );
  // Same-row overlapping mirror wrap-around e-same-row must bypass outside top/bottom measured bounds
  const rowR = work10.nodes['n-row-right'].cardFlow;
  const rowL = work10.nodes['n-row-left'].cardFlow;
  const eSame = work10.edges['e-same-row'];
  assert.equal(eSame.mirrored, true, 'e-same-row must be mirrored');
  assert.ok(
    eSame.corridorY < Math.min(rowR.top, rowL.top) || eSame.corridorY > Math.max(rowR.bottom, rowL.bottom),
    `same-row mirror corridorY (${eSame.corridorY}) must route outside measured outer bounds [${Math.min(rowR.top, rowL.top).toFixed(1)}, ${Math.max(rowR.bottom, rowL.bottom).toFixed(1)}]`,
  );
  console.log('[verify-ports-edges] work@1.0 verified: zero-gap ports, coaxial top:50%, stroke/arrows, passive labels, corridor & outer-bypass mirror routing');

  // === 2. ZOOM UP TO 2.0 ===
  await stepZoomTo(driver, 2.0);
  const work20 = await readGeometry(driver);
  assert.equal(work20.tier, 'work');
  assert.ok(work20.vpZoom >= 1.9, `Expected zoom near 2.0, got ${work20.vpZoom}`);
  assertPortAndEdgeGeometry(work20, 'work@2.0');
  console.log(`[verify-ports-edges] work@${work20.vpZoom.toFixed(2)} verified: zero-gap ports, continuous stroke=${work20.edges['e-a-b'].strokeScreenPx.toFixed(2)}px, arrow=${work20.markers['wb-arrow-structural'].markerWidth}px`);

  // === 3. ZOOM DOWN TO 0.50 (OVERVIEW) & 0.25 (MIN ZOOM OVERVIEW) ===
  await stepZoomTo(driver, 0.50);
  const overview05 = await readGeometry(driver);
  assert.equal(overview05.tier, 'overview');
  assertPortAndEdgeGeometry(overview05, 'overview@0.5');

  await stepZoomTo(driver, 0.25);
  const overview025 = await readGeometry(driver);
  assert.equal(overview025.tier, 'overview');
  assert.ok(overview025.vpZoom <= 0.26, `Expected zoom=0.25, got ${overview025.vpZoom}`);
  assertPortAndEdgeGeometry(overview025, 'overview@0.25');

  // Verify passive edge labels hidden in overview
  assert.equal(overview025.scissorsCount, 0, 'derivation scissors badge must be hidden in overview');
  assert.equal(overview025.mergeBadgeCount, 0, 'merge index badges must be hidden in overview');

  // Verify mirror corridor updates dynamically to shorter overview measured rects
  const nbOv = overview025.nodes['n-b'].cardFlow;
  const ncOv = overview025.nodes['n-c'].cardFlow;
  const ebcOv = overview025.edges['e-b-c'];
  assert.equal(ebcOv.mirrored, true);
  assert.ok(
    ebcOv.corridorY > nbOv.bottom && ebcOv.corridorY < ncOv.top,
    `overview e-b-c corridorY (${ebcOv.corridorY}) must thread overview inter-row gap (${nbOv.bottom.toFixed(1)}..${ncOv.top.toFixed(1)})`,
  );
  console.log(`[verify-ports-edges] overview@0.50 & @0.25 verified: zero-gap ports, stroke=${overview025.edges['e-a-b'].strokeScreenPx.toFixed(2)}px, arrow=${overview025.markers['wb-arrow-structural'].markerWidth}px, passive labels hidden, corridor updated`);

  // === 4. OVERVIEW PORT VISIBILITY: HIDDEN BY DEFAULT, REVEALED ON HOVER & SELECTION ===
  // Move mouse to empty top-right area so no card is hovered
  await driver.mouseMove(1380, 820);
  await new Promise((r) => setTimeout(r, 180));
  const idleOv = await readGeometry(driver);
  assert.equal(idleOv.nodes['n-b'].inDot.opacity, 0, 'overview must hide in port dot by default');
  assert.equal(idleOv.nodes['n-b'].outDot.opacity, 0, 'overview must hide out + button by default');

  // Hover n-b card -> both inDot and outDot reveal (opacity = 1)
  await driver.mouseMove(idleOv.nodes['n-b'].cardScreen.cx, idleOv.nodes['n-b'].cardScreen.cy);
  await new Promise((r) => setTimeout(r, 200));
  const hoverOv = await readGeometry(driver);
  assert.equal(hoverOv.nodes['n-b'].inDot.opacity, 1, 'hovering overview node must reveal in port dot');
  assert.equal(hoverOv.nodes['n-b'].outDot.opacity, 1, 'hovering overview node must reveal out + button');

  // Click n-b to select, then move mouse away -> selected node keeps ports visible
  await driver.mouseClick(idleOv.nodes['n-b'].cardScreen.cx, idleOv.nodes['n-b'].cardScreen.cy);
  await driver.mouseMove(1380, 820);
  await new Promise((r) => setTimeout(r, 200));
  const selectedOv = await readGeometry(driver);
  assert.equal(selectedOv.nodes['n-b'].inDot.opacity, 1, 'selected overview node must keep in port dot visible');
  assert.equal(selectedOv.nodes['n-b'].outDot.opacity, 1, 'selected overview node must keep out + button visible');
  assert.equal(selectedOv.nodes['n-free'].outDot.opacity, 0, 'unselected, unhovered overview node must keep ports hidden');
  console.log('[verify-ports-edges] overview port reveal (default hidden -> hover -> selected) verified');

  // === 5. OVERVIEW NODE DRAG & ON-DEMAND WIRE DRAG ===
  // Zoom to ~0.55 (still overview) for crisp pointer targeting on n-free & n-wire-target
  await stepZoomTo(driver, 0.55);
  const preDrag = await readGeometry(driver);
  assert.equal(preDrag.tier, 'overview');
  const freeBefore = preDrag.nodes['n-free'].cardFlow;
  const dragStartX = preDrag.nodes['n-free'].cardScreen.cx;
  const dragStartY = preDrag.nodes['n-free'].cardScreen.cy;
  await driver.mouseDrag(dragStartX, dragStartY, dragStartX + 60, dragStartY - 30, 8);
  await new Promise((r) => setTimeout(r, 250));
  const postDrag = await readGeometry(driver);
  const freeAfter = postDrag.nodes['n-free'].cardFlow;
  assert.ok(
    Math.hypot(freeAfter.left - freeBefore.left, freeAfter.top - freeBefore.top) > 30,
    `overview node drag must move card (before=${freeBefore.left.toFixed(1)},${freeBefore.top.toFixed(1)} after=${freeAfter.left.toFixed(1)},${freeAfter.top.toFixed(1)})`,
  );

  // Start dragging wire from n-free outDot to n-wire-target inDot; check ports reveal globally during drag!
  const edgeCountBefore = postDrag.allEdgeIds.length;
  const srcPt = { x: postDrag.nodes['n-free'].outDot.cx, y: postDrag.nodes['n-free'].outDot.cy };
  const dstPt = { x: postDrag.nodes['n-wire-target'].inDot.cx, y: postDrag.nodes['n-wire-target'].inDot.cy };
  await driver.mouseMove(srcPt.x, srcPt.y);
  await new Promise((r) => setTimeout(r, 100));
  await driver.mouseDown(srcPt.x, srcPt.y);
  await driver.mouseMove((srcPt.x + dstPt.x) / 2, (srcPt.y + dstPt.y) / 2);
  await new Promise((r) => setTimeout(r, 200));
  const midWire = await readGeometry(driver);
  assert.ok(midWire.stageClasses.includes('is-wiring'), 'dragging wire in overview must activate .is-wiring on stage');
  assert.equal(midWire.nodes['n-wire-target'].inDot.opacity, 1, 'active wire drag in overview must reveal target port dots');
  await driver.mouseMove(dstPt.x, dstPt.y);
  await new Promise((r) => setTimeout(r, 120));
  await driver.mouseUp(dstPt.x, dstPt.y);
  await new Promise((r) => setTimeout(r, 300));
  const postWire = await readGeometry(driver);
  assert.equal(postWire.allEdgeIds.length, edgeCountBefore + 1, 'on-demand wiring in overview must create a new edge');
  console.log('[verify-ports-edges] overview node drag & on-demand wire creation verified');

  // === 6. SELECTED EDGE SCALED ACTION PILL IN OVERVIEW + DISCONNECT ===
  const newEdgeId = postWire.allEdgeIds.find((eid) => !postDrag.allEdgeIds.includes(eid));
  assert.ok(newEdgeId, 'newly created edge id must be present');
  await new Promise((r) => setTimeout(r, 150));
  const selectedEdgeSnap = await readGeometry(driver);
  assert.ok(selectedEdgeSnap.edgeChip, 'selected edge in overview must render scaled action pill');
  assert.equal(selectedEdgeSnap.edgeChip.hasUnlink, true, 'selected edge pill must expose disconnect button');
  assert.ok(
    selectedEdgeSnap.edgeChip.rect.height >= 16,
    `scaled edge chip in overview must remain screen-readable (>=16px tall), got ${selectedEdgeSnap.edgeChip.rect.height.toFixed(1)}px`,
  );
  // Click disconnect button in overview to remove the newly wired edge
  await driver.clickShadowSelector(`[data-unlink-edge="${newEdgeId}"]`);
  await new Promise((r) => setTimeout(r, 250));
  const postUnlink = await readGeometry(driver);
  assert.equal(postUnlink.allEdgeIds.length, edgeCountBefore, 'clicking overview edge chip disconnect button must delete edge');
  console.log('[verify-ports-edges] overview selected edge scaled action pill & disconnect verified');

  // === 7. OVERVIEW DOUBLE-CLICK: FRAME TITLE -> FIT FRAME; NODE CARD -> WORK TIER ===
  await stepZoomTo(driver, 0.25);
  const preFrameDbl = await readGeometry(driver);
  assert.equal(preFrameDbl.tier, 'overview');
  assert.ok(preFrameDbl.nodes['n-frame']?.frameTitle, 'FrameNodeCard title must exist in overview');
  const ft = preFrameDbl.nodes['n-frame'].frameTitle;
  await driver.mouseDblClick(ft.cx, ft.cy);
  await new Promise((r) => setTimeout(r, 450));
  const postFrameDbl = await readGeometry(driver);
  assert.ok(
    postFrameDbl.vpZoom > 0.55 && postFrameDbl.vpZoom <= 1.25,
    `double-clicking Frame title should fit frame viewport (expected zoom ~0.8-1.0, got ${postFrameDbl.vpZoom.toFixed(2)})`,
  );
  const fittedFrame = postFrameDbl.nodes['n-frame'].cardScreen;
  assert.ok(
    fittedFrame.width > postFrameDbl.wrapperRect.width * 0.5 && fittedFrame.height <= postFrameDbl.wrapperRect.height * 0.98,
    `fitted frame must occupy viewport cleanly (frame=${fittedFrame.width.toFixed(0)}x${fittedFrame.height.toFixed(0)}, vp=${postFrameDbl.wrapperRect.width.toFixed(0)}x${postFrameDbl.wrapperRect.height.toFixed(0)})`,
  );
  console.log(`[verify-ports-edges] double-click Frame title fit verified (zoom -> ${postFrameDbl.vpZoom.toFixed(2)})`);

  // Zoom back to 0.25 overview and double-click Paradigm node n-free -> smoothly focuses & zooms back to work (~1.0)
  await stepZoomTo(driver, 0.25);
  const preNodeDbl = await readGeometry(driver);
  assert.equal(preNodeDbl.tier, 'overview');
  const nf = preNodeDbl.nodes['n-free'].cardScreen;
  await driver.mouseDblClick(nf.cx, nf.cy);
  await new Promise((r) => setTimeout(r, 450));
  const postNodeDbl = await readGeometry(driver);
  assert.equal(postNodeDbl.tier, 'work', `double-clicking overview node must transition back to work tier (zoom=${postNodeDbl.vpZoom.toFixed(2)})`);
  assert.ok(Math.abs(postNodeDbl.vpZoom - 1.0) <= 0.05, `double-clicking overview node should zoom smoothly to ~1.0, got ${postNodeDbl.vpZoom.toFixed(2)}`);
  console.log(`[verify-ports-edges] double-click overview node -> work tier verified (zoom=${postNodeDbl.vpZoom.toFixed(2)})`);

  assert.deepEqual(driver.pageErrors, [], `Unexpected page errors: ${driver.pageErrors.join(' | ')}`);
  console.log('\n[verify-ports-edges] ALL DESKTOP 1440x900 ISSUE #19 CHECKS PASSED');
} finally {
  await driver?.close().catch(() => {});
  server.close();
}
