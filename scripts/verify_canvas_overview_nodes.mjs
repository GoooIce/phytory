#!/usr/bin/env node
/**
 * Desktop 1440 CSS px real-browser verification (System Chrome + Playwright)
 * for GitHub Issue #17: unified linear icons, fixed 408px card width,
 * overview-tier height convergence down to zoom=0.25, bounded clamp scaling,
 * ComposedView lightweight thumbnail, Frame spatial landmark, and FoldChain.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, resolvePlaywrightCore, resolveSystemChrome, seedIndexedDbRecords } from './lib/workbench-browser.mjs';
import { OPPORTUNITY_DIMENSIONS } from '../packages/workbench-protocols/src/research-opportunity-schema.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-overview-verify';

function buildFixtureRecords() {
  const sourceText = 'A transferable graph encoder improves paired representation calibration across cohorts.';
  const sourceHash = createHash('sha256').update(sourceText).digest('hex');
  const sourceSnapshot = {
    ok: true,
    protocol: 'research-opportunity.v1',
    callId: 'src-call-1',
    snapshot: {
      kind: 'source-snapshot.v1',
      requestedUrl: 'https://example.org/method-paper',
      resolvedUrl: 'https://example.org/method-paper',
      fetchedAt: '2026-11-20T00:00:00Z',
      httpStatus: 200,
      contentType: 'text/plain',
      charset: 'utf-8',
      title: 'Transferable Graph Encoder',
      sourceVersion: null,
      redirects: [],
      text: sourceText,
      capture: {
        bodyComplete: true,
        bytesRetained: sourceText.length,
        rawBodySha256: sourceHash,
        extractionComplete: true,
        textSha256: sourceHash,
        extractor: 'text-v1',
        limitations: [],
      },
    },
    citationSpans: [
      { kind: 'source-text', callId: 'src-call-1', textSha256: sourceHash, start: 0, end: sourceText.length, quote: sourceText },
    ],
  };
  const stmt = {
    text: '该表征迁移方法可作为配对响应建模的候选基线，尚需本地样本复核。',
    citations: [
      { kind: 'source-text', callId: 'src-call-1', textSha256: sourceHash, start: 0, end: sourceText.length, quote: sourceText },
    ],
  };
  const opportunityReceipt = {
    ok: true,
    protocol: 'research-opportunity.v1',
    kind: 'opportunity-control-receipt.v1',
    binding: {
      taskId: 'opp-attempt-1',
      sessionId: 'sess-opp-1',
      requestId: 'rpc-opp-1',
      userMessageId: 'msg-opp-1',
      turn: 1,
      turnSeq: 1,
      publicationCallId: 'pub-opp-1',
    },
    product: {
      kind: 'research-opportunity-product.v1',
      sourceKind: 'computational_method',
      disposition: 'conditional',
      goalRelevance: stmt,
      applicability: OPPORTUNITY_DIMENSIONS.map((dimension) => ({
        dimension,
        status: 'unknown',
        reasoning: stmt,
        missing: ['需要核对系统适配性'],
      })),
      gaps: ['数据概况不可得；尚未完成本地数据适配验证'],
      sourceClaims: [],
      proposal: {
        question: '迁移图编码器能否提升跨批次配对稳定性？',
        rationale: stmt,
        tradeoff: '验证成本与模型泛化增益权衡',
        prerequisites: ['核对实体编号'],
        baselineOrControl: '现有基线模型',
        independentUnit: '独立批次样本',
        failureOrStopCondition: '实体映射冲突时终止',
        unknowns: ['跨条件方差尚未知'],
      },
      sourceCallIds: ['src-call-1'],
      profileCallIds: [],
    },
    sourceSnapshots: [sourceSnapshot],
    profileSnapshots: [],
    validation: { schema: 'opportunity-control-validation.v1', ok: true },
  };

  const composedExecution = {
    version: 1,
    projectId: PROJECT_ID,
    nodeId: 'n-view-owner',
    attemptId: 'att-view-1',
    startedAt: '2026-11-20T00:00:00Z',
    delivery: 'accepted',
    observation: 'completed',
    sessionId: 'sess-view-1',
    requestId: 'rpc-view-1',
    userMessageId: 'msg-view-1',
    turn: 1,
    turnSeq: 1,
  };
  const composedViewId = 'summary-view';
  const composedNodeId = `canvas-research-view:${encodeURIComponent('n-view-owner')}:${encodeURIComponent(composedViewId)}`;
  const composedView = {
    version: 1,
    projectId: PROJECT_ID,
    ownerNodeId: 'n-view-owner',
    viewId: composedViewId,
    declarations: [
      {
        nodeId: 'n-view-owner',
        attemptId: 'att-view-1',
        sessionId: 'sess-view-1',
        requestId: 'rpc-view-1',
        userMessageId: 'msg-view-1',
        turn: 1,
        turnSeq: 1,
        callId: 'view-call-1',
        callSeq: 4,
        resultSeq: 5,
        declaration: {
          view_id: composedViewId,
          layout: 'column',
          components: [
            { id: 'slot-status', kind: 'status' },
            { id: 'slot-quote', kind: 'quote', source: { type: 'request' } },
          ],
        },
      },
    ],
  };

  const nodes = [
    {
      id: 'n-frame',
      position: { x: 40, y: 40 },
      width: 1450,
      height: 1120,
      data: { kind: 'frame', question: '实验分析分区', frameColor: 'blue', frameCarry: true },
    },
    {
      id: 'n-thought',
      position: { x: 90, y: 120 },
      data: {
        kind: 'thought',
        isRoot: true,
        summaryType: 'insight',
        question: '不同处理条件下核心通路的响应是否存在显著分化？',
        response: '在双条件对照实验中，主路径在低营养处理下呈现稳定上调趋势，并在三个独立重复中保持一致方向。此处补充更长的分析段落以确保工作档高度高于概览档。',
        summary: '低营养处理下主路径稳定上调，三组重复方向一致。',
        topic: '通路响应分化',
        validation: 'validated',
        dshTurnState: 'completed',
      },
    },
    {
      id: 'n-draft',
      position: { x: 540, y: 120 },
      data: {
        kind: 'thought',
        question: '继续追问样本量敏感性分析',
        dshPreset: 'standard',
        questionDraft: {
          version: 1,
          requestId: 'n-draft',
          projectId: PROJECT_ID,
          question: '继续追问样本量敏感性分析',
          branchDraftText: '请补充去除极端样本后的回归斜率与置信区间变化。',
          intent: 'continue',
          sourceNodeIds: ['n-thought'],
          sourceSnapshots: [],
          contextText: '上下文',
          createdAt: '2026-11-20T00:00:00Z',
          updatedAt: '2026-11-20T00:00:00Z',
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        },
      },
    },
    {
      id: 'n-note',
      position: { x: 990, y: 120 },
      width: 340,
      data: {
        kind: 'note',
        question: '# 实验口径备忘\n统一采用去重后的独立样本计数。\n所有缺失值保持显式标记，不以零替代。\n第三行补充记录以模拟完整工作档便签高度。',
      },
    },
    {
      id: 'n-file',
      position: { x: 90, y: 470 },
      width: 360,
      data: {
        kind: 'file',
        question: 'cohort_metrics.csv',
        attachmentNames: ['cohort_metrics.csv'],
        workspacePath: 'data/cohort_metrics.csv',
        workspacePathStatus: 'matched',
        materialPreview: {
          kind: 'table',
          title: 'cohort_metrics.csv',
          mimeType: 'text/csv',
          columns: ['sample_id', 'group', 'score'],
          rows: [
            ['S01', 'ctrl', '0.42'],
            ['S02', 'treat', '0.78'],
            ['S03', 'treat', '0.81'],
          ],
          rowCount: 3,
        },
      },
    },
    {
      id: 'n-link',
      position: { x: 540, y: 470 },
      width: 360,
      data: {
        kind: 'link',
        linkTitle: 'Open Science Statistical Reporting Guidelines',
        linkUrl: 'https://example.org/guidelines/reporting',
        question: '包含预注册、效应量区间与缺失值显式标注规范，用于核对论文图表输出口径。',
      },
    },
    {
      id: 'n-paradigm',
      position: { x: 990, y: 470 },
      width: 440,
      data: {
        kind: 'prompt',
        question: '核对跨批次效应量一致性',
        instruction: '读取全部独立批次汇总结果，逐一检查效应方向、置信区间宽度与样本量，并输出缺失项清单。',
      },
    },
    {
      id: 'n-opportunity',
      position: { x: 90, y: 820 },
      width: 420,
      data: {
        kind: 'thought',
        question: '迁移图编码器研究机会',
        researchOpportunity: {
          version: 1,
          identity: {
            projectId: PROJECT_ID,
            requestNodeId: 'n-view-owner',
            attemptId: 'opp-attempt-1',
            sourceId: 'research-opportunity:sess-opp-1:pub-opp-1',
          },
          receipt: opportunityReceipt,
        },
      },
    },
    {
      id: 'n-view-owner',
      position: { x: 540, y: 820 },
      data: {
        kind: 'thought',
        question: '汇总视图原请求：比较两组效应量并保留可核对引用',
        response: '已生成研究视图声明，包含状态核对与原请求引用，完整统计指标仍归属原始记录。',
        canvasExecution: composedExecution,
        canvasResearchViewIds: [composedNodeId],
        questionDraft: {
          version: 1,
          requestId: 'n-view-owner',
          projectId: PROJECT_ID,
          question: '比较两组效应量并保留可核对引用',
          intent: 'root',
          sourceNodeIds: [],
          sourceSnapshots: [],
          contextText: '比较两组效应量',
          createdAt: '2026-11-20T00:00:00Z',
          updatedAt: '2026-11-20T00:00:00Z',
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        },
      },
    },
    {
      id: composedNodeId,
      position: { x: 990, y: 820 },
      width: 420,
      data: {
        kind: 'note',
        question: '跨批次效应量组合视图',
        summary: '研究视图',
        isBranch: true,
        canvasResearchView: composedView,
      },
    },
    // 4-node linear answered chain to trigger FoldChain in overview (middle 2 nodes fold)
    {
      id: 'n-chain-1',
      position: { x: 1620, y: 120 },
      data: { kind: 'thought', isRoot: true, question: '链条起点问题', response: '第一轮回答内容。', summary: '起点结论' },
    },
    {
      id: 'n-chain-2',
      position: { x: 2080, y: 120 },
      data: { kind: 'thought', question: '链条第二轮追问', response: '第二轮回答内容。', summary: '二轮结论' },
    },
    {
      id: 'n-chain-3',
      position: { x: 2540, y: 120 },
      data: { kind: 'thought', question: '链条第三轮追问', response: '第三轮回答内容。', summary: '三轮结论' },
    },
    {
      id: 'n-chain-4',
      position: { x: 3000, y: 120 },
      data: { kind: 'thought', question: '链条终点追问', response: '第四轮回答内容。', summary: '终点结论' },
    },
  ];

  const edges = [
    { id: 'e-c1-c2', source: 'n-chain-1', target: 'n-chain-2', data: {} },
    { id: 'e-c2-c3', source: 'n-chain-2', target: 'n-chain-3', data: {} },
    { id: 'e-c3-c4', source: 'n-chain-3', target: 'n-chain-4', data: {} },
  ];

  const projectsMeta = {
    activeId: PROJECT_ID,
    projects: [{ id: PROJECT_ID, name: 'Overview Verification Canvas', updatedAt: Date.now() }],
  };
  const projectPayload = {
    version: 1,
    state: { nodes, edges },
  };
  return {
    composedNodeId,
    records: [
      ['thoughtdag:projects', projectsMeta],
      [`thoughtdag:project:${PROJECT_ID}`, projectPayload],
    ],
  };
}

async function startStaticHost() {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Overview Geometry Verification</title>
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

async function readCanvasSnapshot(page, nodeIds) {
  return page.evaluate((ids) => {
    const host = document.getElementById('host');
    const shadow = host?.shadowRoot;
    if (!shadow) return null;
    const canvas = shadow.querySelector('[data-workbench-canvas]');
    const wrapper = shadow.querySelector('.wb-flowwrap');
    const tier = canvas?.getAttribute('data-workbench-zoom-tier') ?? null;
    const cssZoomRaw = wrapper ? getComputedStyle(wrapper).getPropertyValue('--wb-zoom').trim() : '';
    const cssZoom = Number(cssZoomRaw) || 1;
    const pctText = shadow.querySelector('[data-workbench-zoom-pct]')?.textContent?.trim() ?? '';

    const measureNode = (el) => {
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const titleEl = el.querySelector('[data-overview-title]');
      const summaryEl = el.querySelector('[data-overview-summary]');
      const badgeEl = el.querySelector('[data-overview-badge]');
      const badgeSvg = badgeEl?.querySelector('svg') ?? null;
      const dotEl = el.querySelector('[data-overview-status]');
      const thumbSvg = el.querySelector('[data-composed-overview-thumb] svg');
      const frameTitleEl = el.querySelector('[data-frame-title]');
      return {
        nodeTier: el.getAttribute('data-node-tier'),
        isOpportunityCard: el.hasAttribute('data-research-opportunity-node'),
        isComposedCard: el.hasAttribute('data-canvas-composed-view'),
        isDraftCard: el.hasAttribute('data-canvas-draft-node'),
        flowWidth: rect.width / cssZoom,
        flowHeight: rect.height / cssZoom,
        screenWidth: rect.width,
        screenHeight: rect.height,
        borderLeftWidth: cs.borderLeftWidth,
        borderStyle: cs.borderTopStyle,
        transitionProperty: cs.transitionProperty,
        text: (el.textContent ?? '').trim(),
        hasOverviewTitle: Boolean(titleEl),
        titleFontSize: titleEl ? getComputedStyle(titleEl).fontSize : null,
        hasOverviewSummary: Boolean(summaryEl),
        summaryFontSize: summaryEl ? getComputedStyle(summaryEl).fontSize : null,
        summaryPaddingBottom: summaryEl ? getComputedStyle(summaryEl).paddingBottom : null,
        summaryMarginBottom: summaryEl ? getComputedStyle(summaryEl).marginBottom : null,
        badgeWidth: badgeEl ? getComputedStyle(badgeEl).width : null,
        badgeHeight: badgeEl ? getComputedStyle(badgeEl).height : null,
        hasBadgeSvg: Boolean(badgeSvg),
        hasStatusDot: Boolean(dotEl),
        hasLegacyPlaqueStatus: Boolean(el.querySelector('.wb-plaque-status')),
        hasWorkBody: Boolean(el.querySelector('.wb-node-body, .wb-content-body, .wb-canvas-draft-body, .wb-opportunity-body, .wb-composed-body')),
        hasFoot: Boolean(el.querySelector('.wb-node-foot')),
        hasThumbSvg: Boolean(thumbSvg),
        thumbRect: thumbSvg ? { width: thumbSvg.getBoundingClientRect().width, height: thumbSvg.getBoundingClientRect().height } : null,
        frameTitleFontSize: frameTitleEl ? getComputedStyle(frameTitleEl).fontSize : null,
        frameTitleScreenFontSize: frameTitleEl ? Number.parseFloat(getComputedStyle(frameTitleEl).fontSize) * cssZoom : null,
      };
    };

    const byId = {};
    for (const id of ids) {
      const el = shadow.querySelector(`[data-workbench-node-id="${CSS.escape(id)}"]`);
      byId[id] = el ? measureNode(el) : null;
    }
    const foldEl = shadow.querySelector('[data-fold-chain]');
    const foldChain = foldEl ? measureNode(foldEl) : null;
    return { tier, cssZoom, pctText, byId, foldChain };
  }, nodeIds);
}

async function createDirectChromeDriver(chromeBin) {
  const userDataDir = await mkdtemp(join(tmpdir(), 'phytory-cdp-chrome-'));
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

  return { mode: 'system-chrome-cdp', pageErrors, evaluate, goto, reload, waitForShadowSelector, clickShadowSelector, close };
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
      close: async () => {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  }
  const chromeBin = resolveSystemChrome();
  if (!chromeBin) {
    throw new Error('Neither playwright-core nor System Chrome was found on this machine.');
  }
  return createDirectChromeDriver(chromeBin);
}

const { server, url } = await startStaticHost();
let driver = null;

try {
  const { composedNodeId, records } = buildFixtureRecords();
  driver = await openBrowserDriver();
  console.log(`[verify-overview] driver=${driver.mode} viewport=1440x900`);

  // Open origin first so IndexedDB can be seeded, then reload to mount seeded project
  await driver.goto(url);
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
    localStorage.setItem(`thoughtdag.workbenchView.${projectId}`, JSON.stringify({ x: 20, y: 20, zoom: 1 }));
    localStorage.setItem('thoughtdag.workbenchUi', JSON.stringify({ route: 'canvas', inspectorOpen: false }));
  }, PROJECT_ID);

  await driver.reload();
  await driver.waitForShadowSelector('[data-workbench-canvas]', 20_000);
  await driver.waitForShadowSelector('[data-workbench-node-id="n-thought"]', 20_000);
  await new Promise((r) => setTimeout(r, 450));

  const trackedIds = [
    'n-frame',
    'n-thought',
    'n-draft',
    'n-note',
    'n-file',
    'n-link',
    'n-paradigm',
    'n-opportunity',
    'n-view-owner',
    composedNodeId,
  ];
  const cardIds = trackedIds.filter((id) => id !== 'n-frame');

  // 1. Measure WORK tier (zoom = 1.0)
  const workSnap = await readCanvasSnapshot(driver, trackedIds);
  assert.ok(workSnap, 'shadow root must mount');
  assert.equal(workSnap.tier, 'work', `Expected work tier initially, got ${workSnap.tier} (zoom=${workSnap.cssZoom})`);
  assert.ok(Math.abs(workSnap.cssZoom - 1) < 0.05, `Expected initial zoom ~1.0, got ${workSnap.cssZoom}`);

  for (const id of cardIds) {
    const m = workSnap.byId[id];
    assert.ok(m, `Missing node ${id} in work tier`);
    assert.equal(m.nodeTier, 'work', `${id} data-node-tier should be work`);
    assert.ok(Math.abs(m.flowWidth - 408) <= 1.5, `${id} work width must be 408px, got ${m.flowWidth.toFixed(2)}px`);
    assert.equal(/\bwidth\b/.test(m.transitionProperty), false, `${id} must not transition width (${m.transitionProperty})`);
    assert.equal(m.borderLeftWidth, '4px', `${id} must have 4px left accent bar`);
  }
  assert.equal(/[◉✦✕⚖↩]/.test(workSnap.byId['n-thought'].text), false, 'Thought card must not contain legacy Unicode symbols in work tier');
  assert.equal(workSnap.byId['n-opportunity'].isOpportunityCard, true, 'n-opportunity must mount ResearchOpportunityNodeCard');
  assert.equal(workSnap.byId[composedNodeId].isComposedCard, true, 'composed view node must mount CanvasComposedViewCard');
  assert.equal(workSnap.byId['n-draft'].isDraftCard, true, 'n-draft must mount CanvasDraftNodeCard');
  console.log('[verify-overview] work tier (zoom=1.0) verified: all 9 card types exact 408px width, zero width transition, zero Unicode symbols');

  // 2. Zoom down to 0.25 using real zoom-out button clicks
  for (let step = 0; step < 12; step += 1) {
    await driver.clickShadowSelector('[data-workbench-action="zoom-out"]');
    await new Promise((r) => setTimeout(r, 240));
    const snap = await readCanvasSnapshot(driver, ['n-thought']);
    if (snap && snap.cssZoom <= 0.255 && snap.tier === 'overview') break;
  }
  await new Promise((r) => setTimeout(r, 350));

  const overviewSnap = await readCanvasSnapshot(driver, trackedIds);
  assert.ok(overviewSnap, 'shadow root must stay mounted');
  assert.equal(overviewSnap.tier, 'overview', `Expected overview tier at min zoom, got ${overviewSnap.tier}`);
  assert.ok(Math.abs(overviewSnap.cssZoom - 0.25) <= 0.01, `Expected zoom=0.25, got ${overviewSnap.cssZoom}`);

  // 3. Verify EVERY non-frame card in overview @ 0.25
  for (const id of cardIds) {
    const w = workSnap.byId[id];
    const o = overviewSnap.byId[id];
    assert.ok(o, `Missing node ${id} in overview tier`);
    assert.equal(o.nodeTier, 'overview', `${id} data-node-tier must be overview`);
    assert.ok(Math.abs(o.flowWidth - 408) <= 1.5, `${id} overview width must remain 408px, got ${o.flowWidth.toFixed(2)}px`);
    assert.ok(
      o.flowHeight < w.flowHeight,
      `${id} overview height (${o.flowHeight.toFixed(1)}px) must be strictly less than work height (${w.flowHeight.toFixed(1)}px)`,
    );
    assert.equal(o.hasOverviewTitle, true, `${id} must render overview title`);
    assert.equal(o.titleFontSize, '24px', `${id} overview title at 0.25 must clamp to 24px, got ${o.titleFontSize}`);
    assert.equal(o.badgeWidth, '40px', `${id} overview badge width at 0.25 must clamp to 40px, got ${o.badgeWidth}`);
    assert.equal(o.badgeHeight, '40px', `${id} overview badge height at 0.25 must clamp to 40px, got ${o.badgeHeight}`);
    assert.equal(o.hasBadgeSvg, true, `${id} overview badge must contain linear SVG icon`);
    assert.equal(o.borderLeftWidth, '4px', `${id} must retain 4px left accent bar in overview`);
    assert.equal(o.hasLegacyPlaqueStatus, false, `${id} must not render legacy .wb-plaque-status row`);
    assert.equal(o.hasWorkBody, false, `${id} must hide work body in overview`);
    assert.equal(o.hasFoot, false, `${id} must hide footer metadata in overview`);
    if (o.hasOverviewSummary) {
      assert.equal(o.summaryFontSize, '15px', `${id} overview summary at 0.25 must clamp to 15px, got ${o.summaryFontSize}`);
      assert.equal(o.summaryPaddingBottom, '0px', `${id} overview summary must have 0px bottom padding to prevent line-2 bleed`);
      assert.equal(o.summaryMarginBottom, '8px', `${id} overview summary must use margin-bottom instead of bottom padding`);
    }
  }

  // Thought status dot + zero Unicode symbols in overview
  assert.equal(overviewSnap.byId['n-thought'].hasStatusDot, true, 'Thought card must show bottom-right status dot on badge in overview');
  assert.equal(/[◉✦✕⚖↩]/.test(overviewSnap.byId['n-thought'].text), false, 'Thought card must not contain legacy Unicode symbols in overview');

  // ComposedView lightweight thumbnail + title in overview
  const composedOverview = overviewSnap.byId[composedNodeId];
  assert.equal(composedOverview.hasThumbSvg, true, 'CanvasComposedViewCard must keep lightweight SVG thumbnail in overview');
  assert.ok(composedOverview.thumbRect && composedOverview.thumbRect.width > 0 && composedOverview.thumbRect.height > 0, 'ComposedView thumbnail SVG must have visible size');

  // Frame spatial landmark @ 0.25 (~14px screen px = 56px flow px)
  const frameOverview = overviewSnap.byId['n-frame'];
  assert.ok(frameOverview, 'FrameNodeCard must render in overview');
  assert.equal(frameOverview.nodeTier, 'overview', 'FrameNodeCard data-node-tier must be overview');
  assert.equal(frameOverview.borderStyle, 'dashed', 'FrameNodeCard must retain dashed border in overview');
  assert.equal(frameOverview.frameTitleFontSize, '56px', `Frame title at 0.25 must clamp to 56px flow px, got ${frameOverview.frameTitleFontSize}`);
  assert.ok(
    Math.abs(frameOverview.frameTitleScreenFontSize - 14) <= 0.5,
    `Frame title screen font size at 0.25 must be ~14px, got ${frameOverview.frameTitleScreenFontSize}px`,
  );

  // FoldChain in overview
  assert.ok(overviewSnap.foldChain, 'FoldChain must appear in overview for linear answered chain');
  assert.equal(overviewSnap.foldChain.nodeTier, 'overview', 'FoldChain data-node-tier must be overview');
  assert.ok(Math.abs(overviewSnap.foldChain.flowWidth - 408) <= 1.5, `FoldChain width must be 408px, got ${overviewSnap.foldChain.flowWidth.toFixed(2)}px`);
  assert.equal(overviewSnap.foldChain.hasBadgeSvg, true, 'FoldChain must render linear SVG icon in overview');

  assert.deepEqual(driver.pageErrors, [], `Unexpected page errors: ${driver.pageErrors.join(' | ')}`);

  // Print concise measured table
  console.log('\n[verify-overview] Measured geometry at 1440x900 (work @ 1.00 vs overview @ 0.25):');
  for (const id of cardIds) {
    const w = workSnap.byId[id];
    const o = overviewSnap.byId[id];
    console.log(
      `  ${id.padEnd(28)} work=${w.flowWidth.toFixed(0)}x${w.flowHeight.toFixed(0)}  overview=${o.flowWidth.toFixed(0)}x${o.flowHeight.toFixed(0)}  title=${o.titleFontSize}  summary=${o.summaryFontSize ?? 'n/a'}  badge=${o.badgeWidth}`,
    );
  }
  console.log(
    `  ${'n-frame'.padEnd(28)} border=${frameOverview.borderStyle}  titleFlow=${frameOverview.frameTitleFontSize}  titleScreen=${frameOverview.frameTitleScreenFontSize.toFixed(1)}px`,
  );
  console.log(
    `  ${'fold-chain'.padEnd(28)} overview=${overviewSnap.foldChain.flowWidth.toFixed(0)}x${overviewSnap.foldChain.flowHeight.toFixed(0)}  badge=${overviewSnap.foldChain.badgeWidth}`,
  );
  console.log('\n[verify-overview] ALL DESKTOP 1440px CHECKS PASSED');
} finally {
  await driver?.close().catch(() => {});
  server.close();
}
