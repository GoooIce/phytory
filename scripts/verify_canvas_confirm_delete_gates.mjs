#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser verification (System Chrome via Playwright or CDP)
 * for Spec #13 confirm/delete/gates seams:
 * 1. M1 Execution Panel single-step direct execute (zero confirmation modal).
 * 2. Ordinary node delete -> zero modal + undoable Toast (7s window) with hover &
 *    keyboard-focus auto-dismiss pause -> clicking 「撤销」 restores node.
 * 3. Pending branch-reference edge delete -> zero modal + undoable Toast
 *    (「已删除 1 条连线」) -> pressing Cmd/Ctrl+Z restores both edge & draft reference.
 * 4. G3 upstream sticky-note content edit -> inline 「上游已更新」 +
 *    「同步最新上下文并发送」 -> refreshed upstream context dispatched with handwritten
 *    question preserved verbatim (zero reconciliation modal).
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-confirm-delete-gates-e2e';

function buildSeedRecords() {
  const now = '2026-11-29T10:00:00Z';
  const nodes = [
    {
      id: 'n-m1-draft',
      position: { x: 60, y: 60 },
      width: 408,
      height: 220,
      data: {
        kind: 'thought',
        isRoot: true,
        question: 'M1 结构化研究单步直发目标',
        questionDraft: {
          version: 1,
          requestId: 'n-m1-draft',
          projectId: PROJECT_ID,
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-e2e-2026' },
          question: 'M1 结构化研究单步直发目标',
          intent: 'root',
          sourceNodeIds: [],
          sourceSnapshots: [],
          contextText: 'M1 结构化研究单步直发目标',
          createdAt: now,
          updatedAt: now,
          researchGoal: {
            protocol: 'investigation.v1',
            text: 'M1 结构化研究单步直发目标',
            maxCalls: 6,
            deadlineMs: 60_000,
          },
        },
      },
    },
    {
      id: 'n-del-ordinary',
      position: { x: 540, y: 60 },
      width: 408,
      height: 200,
      data: {
        kind: 'thought',
        question: '普通已完成回答卡（用于测试零弹窗删除与撤销）',
        response: '已完成的研究观察结论。',
        summary: '普通卡片结论',
      },
    },
    {
      id: 'n-fanin-src-1',
      position: { x: 60, y: 360 },
      width: 408,
      height: 180,
      data: {
        kind: 'thought',
        question: '合并来源 1',
        response: '来源 1 回答正文',
      },
    },
    {
      id: 'n-fanin-src-2',
      position: { x: 60, y: 600 },
      width: 408,
      height: 180,
      data: {
        kind: 'note',
        question: '合并来源 2 便签',
      },
    },
    {
      id: 'n-fanin-draft',
      position: { x: 540, y: 460 },
      width: 408,
      height: 240,
      data: {
        kind: 'thought',
        question: '合并两份来源进行对比',
        questionDraft: {
          version: 1,
          requestId: 'n-fanin-draft',
          projectId: PROJECT_ID,
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
          question: '合并两份来源进行对比',
          branchDraftText: '合并两份来源进行对比',
          intent: 'fan-in',
          sourceNodeIds: ['n-fanin-src-1', 'n-fanin-src-2'],
          sourceSnapshots: [
            {
              nodeId: 'n-fanin-src-1',
              layer: 'chain',
              text: '来源 1 回答正文',
              identity: { nodeId: 'n-fanin-src-1' },
            },
            {
              nodeId: 'n-fanin-src-2',
              layer: 'material',
              text: '合并来源 2 便签',
              identity: { nodeId: 'n-fanin-src-2' },
            },
          ],
          contextText: '合并两份来源进行对比',
          createdAt: now,
          updatedAt: now,
          researchGoal: {
            protocol: 'research-consultation.v1',
            text: '合并两份来源进行对比',
            maxCalls: 6,
            deadlineMs: 60_000,
          },
        },
      },
    },
    {
      id: 'n-g3-note',
      position: { x: 1020, y: 60 },
      width: 408,
      height: 180,
      data: {
        kind: 'note',
        question: '上游便签 v1：初始样本量 n=24',
      },
    },
    {
      id: 'n-g3-draft',
      position: { x: 1020, y: 360 },
      width: 408,
      height: 240,
      data: {
        kind: 'thought',
        isBranch: true,
        question: '手写追问：校正后显著性如何变化？',
        dshPreset: 'standard',
        questionDraft: {
          version: 1,
          requestId: 'n-g3-draft',
          projectId: PROJECT_ID,
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
          question: '手写追问：校正后显著性如何变化？',
          branchDraftText: '手写追问：校正后显著性如何变化？',
          intent: 'branch',
          sourceNodeIds: ['n-g3-note'],
          branchParentNodeId: 'n-g3-note',
          sourceSnapshots: [
            {
              nodeId: 'n-g3-note',
              layer: 'material',
              text: '上游便签 v1：初始样本量 n=24',
              identity: { nodeId: 'n-g3-note' },
            },
          ],
          contextText: '上游便签 v1：初始样本量 n=24\n\n手写追问：校正后显著性如何变化？',
          createdAt: now,
          updatedAt: now,
          researchGoal: {
            protocol: 'research-consultation.v1',
            text: '手写追问：校正后显著性如何变化？',
            maxCalls: 6,
            deadlineMs: 60_000,
          },
        },
      },
    },
  ];

  const edges = [
    {
      id: 'n-fanin-draft:context:n-fanin-src-1',
      source: 'n-fanin-src-1',
      target: 'n-fanin-draft',
      data: { contextOrder: 0, createdAt: now },
    },
    {
      id: 'n-fanin-draft:context:n-fanin-src-2',
      source: 'n-fanin-src-2',
      target: 'n-fanin-draft',
      data: { contextOrder: 1, createdAt: now },
    },
    {
      id: 'n-g3-draft:context:n-g3-note',
      source: 'n-g3-note',
      target: 'n-g3-draft',
      data: { contextOrder: 0, createdAt: now },
    },
  ];

  const projectsMeta = {
    activeId: PROJECT_ID,
    projects: [{ id: PROJECT_ID, name: 'Confirm Delete Gates E2E', updatedAt: Date.now() }],
  };
  return [
    ['thoughtdag:projects', projectsMeta],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges } }],
  ];
}

async function startStaticHost() {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Confirm/Delete/Gates E2E Verification</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    (() => {
      let seq = 0;
      const events = { creates: [], submits: [] };
      window.__cdgEvents = events;
      window.__dshThoughtDagHost = {
        canvasExecution: {
          listPresets: async () => [{ id: 'standard', name: 'dsh 通用模式', description: '通用模式', isDefault: true }],
          listModels: async () => [{ id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' }],
          listSkills: async () => [],
          create: async (opts) => {
            const id = 'sess-cdg-' + (++seq);
            events.creates.push({ id, opts });
            return id;
          },
          observe: async (sessionId, listener) => ({
            release: () => {},
            submit: async (promptText, beforePrompt, taskOpts) => {
              const reqId = 'rpc-cdg-' + (events.submits.length + 1);
              events.submits.push({ sessionId, reqId, promptText, taskOpts });
              if (typeof beforePrompt === 'function') await beforePrompt(reqId);
              if (typeof listener === 'function') {
                listener({ running: false, liveAnswers: [{ text: '直发模拟结果已返回' }] });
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
    if (/^\/thoughtdag\/api\/(?:sessions|disksessions)\/[^/]+\/log$/.test(url.pathname)) {
      const sessionId = decodeURIComponent(url.pathname.split('/')[4] ?? 'sess');
      const lines = [
        { type: 'session', id: sessionId },
        { type: 'turn/start', seq: 1, data: { turn: 1 } },
        { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } },
      ].map((row) => JSON.stringify(row)).join('\n');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(lines);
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

async function setTextareaValue(driver, selector, value) {
  const ok = await driver.evaluate((sel, nextVal) => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const el = shadow?.querySelector(sel);
    if (!el) return false;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(el, nextVal);
    else el.value = nextVal;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    return true;
  }, selector, value);
  assert.equal(ok, true, `Failed to set textarea value on ${selector}`);
}

const { server, url } = await startStaticHost();
let driver = null;

try {
  driver = await openCanvasBrowserDriver({ root: ROOT, profilePrefix: 'phytory-cdg-cdp-' });
  console.log(`[verify-confirm-delete-gates] driver=${driver.mode} viewport=1440x900`);

  await driver.goto(url);
  await seedCanvasIndexedDb(driver, buildSeedRecords());
  await driver.reload();

  await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    return Boolean(
      shadow?.querySelector('[data-workbench-node-id="n-m1-draft"]')
      && shadow?.querySelector('[data-workbench-node-id="n-del-ordinary"]')
      && shadow?.querySelector('[data-workbench-node-id="n-fanin-draft"]')
      && shadow?.querySelector('[data-workbench-node-id="n-g3-note"]')
      && shadow?.querySelector('[data-workbench-node-id="n-g3-draft"]'),
    );
  }, null, 'seeded canvas nodes mounted', 20_000);
  await new Promise((r) => setTimeout(r, 350));

  // ---------------------------------------------------------------------------
  // 1) M1: Execution Panel single-step direct execute (zero confirmation modal)
  // ---------------------------------------------------------------------------
  await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    shadow?.querySelector('[data-workbench-node-id="n-m1-draft"]')?.click();
    window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: 'n-m1-draft', tab: 'execution' } }));
  });
  await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    return Boolean(shadow?.querySelector('[data-canvas-execution-panel="n-m1-draft"] [data-canvas-execute]'));
  }, null, 'M1 Execution Panel button');

  await driver.evaluate(() => {
    document.getElementById('host')?.shadowRoot?.querySelector('[data-canvas-execution-panel="n-m1-draft"] [data-canvas-execute]')?.click();
  });

  await driver.waitForCondition(() => (window.__cdgEvents?.submits?.length ?? 0) >= 1, null, 'M1 direct dispatch');
  const afterM1 = await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const openDialogs = [...(shadow?.querySelectorAll('dialog[open]') ?? [])].length;
    return {
      openDialogs,
      submits: window.__cdgEvents.submits,
      creates: window.__cdgEvents.creates,
    };
  });
  assert.equal(afterM1.openDialogs, 0, 'M1 single-step execute must NOT open any confirmation modal');
  assert.equal(afterM1.submits.length, 1, 'M1 direct execute must dispatch to host in one click');
  assert.equal(afterM1.creates[0]?.opts?.protocol, 'investigation.v1');
  assert.equal(afterM1.submits[0]?.taskOpts?.maxCalls, 6);
  console.log('[verify-confirm-delete-gates] PASS 1: M1 Execution Panel single-step direct execute (zero modal)');

  // Close execution panel so canvas is clear
  await driver.evaluate(() => {
    document.getElementById('host')?.shadowRoot?.querySelector('[data-canvas-execution-panel] header button')?.click();
  });
  await new Promise((r) => setTimeout(r, 150));

  // ---------------------------------------------------------------------------
  // 2) Ordinary node delete -> zero modal + undoable Toast + hover/focus pause + click Undo
  // ---------------------------------------------------------------------------
  await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const card = shadow?.querySelector('[data-workbench-node-id="n-del-ordinary"]');
    card?.click();
    card?.focus();
  });
  await new Promise((r) => setTimeout(r, 120));
  await driver.pressDelete();
  await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const gone = !shadow?.querySelector('[data-workbench-node-id="n-del-ordinary"]');
    const toast = shadow?.querySelector('[data-wb-toast][data-toast-undoable="true"]');
    return gone && Boolean(toast);
  }, null, 'ordinary node deleted with undoable Toast');

  const nodeDelState = await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const openDialogs = [...(shadow?.querySelectorAll('dialog[open]') ?? [])].length;
    const toast = shadow?.querySelector('[data-wb-toast][data-toast-undoable="true"]');
    const undoBtn = toast?.querySelector('[data-toast-undo]');
    const rect = toast?.getBoundingClientRect();
    return {
      openDialogs,
      toastText: toast?.querySelector('.wb-toast-text')?.textContent?.trim() ?? '',
      hasUndoBtn: Boolean(undoBtn),
      rect: rect ? { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) } : null,
    };
  });
  assert.equal(nodeDelState.openDialogs, 0, 'Ordinary node delete must be zero-modal');
  assert.equal(nodeDelState.toastText, '已删除 1 个节点');
  assert.equal(nodeDelState.hasUndoBtn, true);
  assert.ok(nodeDelState.rect, 'Undoable Toast must have visible bounds');

  // Hover AND keyboard-focus Toast to verify auto-dismiss timer pauses past the 7000ms default window
  await driver.mouseMove(nodeDelState.rect.x, nodeDelState.rect.y);
  await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const toast = shadow?.querySelector('[data-wb-toast][data-toast-undoable="true"]');
    toast?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    const undoBtn = toast?.querySelector('[data-toast-undo]');
    undoBtn?.focus();
  });
  await new Promise((r) => setTimeout(r, 7_400));

  const toastStillVisible = await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    return Boolean(shadow?.querySelector('[data-wb-toast][data-toast-undoable="true"] [data-toast-undo]'));
  });
  assert.equal(toastStillVisible, true, 'Undoable Toast must remain visible past 7s while hovered/focused');

  // Click Undo button on Toast -> node restored immediately
  await driver.evaluate(() => {
    document.getElementById('host')?.shadowRoot?.querySelector('[data-wb-toast][data-toast-undoable="true"] [data-toast-undo]')?.click();
  });
  await driver.waitForCondition(() => Boolean(
    document.getElementById('host')?.shadowRoot?.querySelector('[data-workbench-node-id="n-del-ordinary"]'),
  ), null, 'ordinary node restored after clicking Toast Undo');
  console.log('[verify-confirm-delete-gates] PASS 2: Ordinary node delete zero-modal + undoable Toast (pause-on-hover/focus + click Undo)');

  // ---------------------------------------------------------------------------
  // 3) Branch-reference edge delete -> zero modal + undoable Toast + Cmd/Ctrl+Z restore
  // ---------------------------------------------------------------------------
  await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const removeBtn = shadow?.querySelector('[data-canvas-draft-node="n-fanin-draft"] [data-branch-reference-remove="n-fanin-src-2"]');
    removeBtn?.click();
  });
  await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const refGone = !shadow?.querySelector('[data-canvas-draft-node="n-fanin-draft"] [data-branch-reference="n-fanin-src-2"]');
    const toast = shadow?.querySelector('[data-wb-toast][data-toast-undoable="true"]');
    return refGone && Boolean(toast);
  }, null, 'branch-reference edge deleted with undoable Toast');

  const edgeDelState = await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const openDialogs = [...(shadow?.querySelectorAll('dialog[open]') ?? [])].length;
    const toast = shadow?.querySelector('[data-wb-toast][data-toast-undoable="true"]');
    const edgePresent = Boolean(shadow?.querySelector('[data-workbench-edge-id="n-fanin-draft:context:n-fanin-src-2"]'));
    return {
      openDialogs,
      toastText: toast?.querySelector('.wb-toast-text')?.textContent?.trim() ?? '',
      edgePresent,
    };
  });
  assert.equal(edgeDelState.openDialogs, 0, 'Branch-reference edge delete must be zero-modal');
  assert.equal(edgeDelState.toastText, '已删除 1 条连线', 'Branch-reference edge delete must emit undoable Toast');
  assert.equal(edgeDelState.edgePresent, false, 'Deleted branch-reference edge must disappear from SVG');

  // Blur any draft input so canvas keyboard shortcut Cmd/Ctrl+Z handles undo cleanly
  await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    if (shadow?.activeElement instanceof HTMLElement) shadow.activeElement.blur();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const stage = shadow?.querySelector('[data-workbench-canvas]');
    stage?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 100));
  await driver.pressUndo();

  await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const refRestored = Boolean(shadow?.querySelector('[data-canvas-draft-node="n-fanin-draft"] [data-branch-reference="n-fanin-src-2"]'));
    const edgeRestored = Boolean(shadow?.querySelector('[data-workbench-edge-id="n-fanin-draft:context:n-fanin-src-2"]'));
    return refRestored && edgeRestored;
  }, null, 'Cmd/Ctrl+Z restored branch-reference edge and draft sourceNodeIds');
  console.log('[verify-confirm-delete-gates] PASS 3: Branch-reference edge delete undoable Toast + Cmd/Ctrl+Z restore');

  // ---------------------------------------------------------------------------
  // 4) G3: Upstream sticky-note edit -> 「上游已更新」 + 「同步最新上下文并发送」
  // ---------------------------------------------------------------------------
  await driver.evaluate(() => {
    document.getElementById('host')?.shadowRoot?.querySelector('[data-note-body="n-g3-note"]')?.click();
  });
  await driver.waitForCondition(() => Boolean(
    document.getElementById('host')?.shadowRoot?.querySelector('[data-note-editor="n-g3-note"]'),
  ), null, 'upstream sticky note editor');

  await setTextareaValue(driver, '[data-note-editor="n-g3-note"]', '上游便签 v2：样本量校正为 n=48');
  await driver.evaluate(() => {
    const editor = document.getElementById('host')?.shadowRoot?.querySelector('[data-note-editor="n-g3-note"]');
    editor?.blur();
  });

  await driver.waitForCondition(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const staleHint = shadow?.querySelector('[data-draft-upstream-stale="n-g3-draft"]');
    const sendBtn = shadow?.querySelector('[data-branch-send="n-g3-draft"]');
    return Boolean(staleHint) && sendBtn?.textContent?.trim() === '同步最新上下文并发送';
  }, null, 'G3 inline 上游已更新 + 同步最新上下文并发送');

  const g3BeforeSend = await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const ta = shadow?.querySelector('[data-research-canvas-draft-input="n-g3-draft"]');
    const staleText = shadow?.querySelector('[data-draft-upstream-stale="n-g3-draft"]')?.textContent?.trim() ?? '';
    const sendText = shadow?.querySelector('[data-branch-send="n-g3-draft"]')?.textContent?.trim() ?? '';
    const hasLegacyReconcile = Boolean(shadow?.querySelector('[data-canvas-draft-reconcile]'));
    return {
      handwrittenText: ta?.value ?? '',
      staleText,
      sendText,
      hasLegacyReconcile,
    };
  });
  assert.equal(g3BeforeSend.handwrittenText, '手写追问：校正后显著性如何变化？', 'Handwritten draft question must be preserved');
  assert.match(g3BeforeSend.staleText, /上游已更新/);
  assert.equal(g3BeforeSend.sendText, '同步最新上下文并发送');
  assert.equal(g3BeforeSend.hasLegacyReconcile, false, 'Legacy blocking reconcile checkbox must remain absent');

  const submitsBeforeG3 = await driver.evaluate(() => window.__cdgEvents.submits.length);
  await driver.evaluate(() => {
    document.getElementById('host')?.shadowRoot?.querySelector('[data-branch-send="n-g3-draft"]')?.click();
  });
  await driver.waitForCondition((prevCount) => (window.__cdgEvents?.submits?.length ?? 0) > prevCount, submitsBeforeG3, 'G3 refreshed dispatch');

  const g3AfterSend = await driver.evaluate(() => {
    const shadow = document.getElementById('host')?.shadowRoot;
    const openDialogs = [...(shadow?.querySelectorAll('dialog[open]') ?? [])].length;
    const lastSubmit = window.__cdgEvents.submits[window.__cdgEvents.submits.length - 1];
    return { openDialogs, promptText: lastSubmit?.promptText ?? '' };
  });
  assert.equal(g3AfterSend.openDialogs, 0, 'G3 sync-and-send must NOT open any confirmation/reconcile modal');
  assert.match(g3AfterSend.promptText, /样本量校正为 n=48/, 'Dispatched prompt must include refreshed upstream note content');
  assert.match(g3AfterSend.promptText, /手写追问：校正后显著性如何变化？/, 'Dispatched prompt must preserve handwritten question verbatim');
  console.log('[verify-confirm-delete-gates] PASS 4: G3 upstream edit -> 上游已更新 + 同步最新上下文并发送 (refreshed context + preserved question)');

  assert.deepEqual(driver.pageErrors, [], `Unexpected page errors:\n${driver.pageErrors.join('\n')}`);
  console.log('[verify-confirm-delete-gates] ALL CHECKS PASSED (zero page errors).');
} finally {
  if (driver) await driver.close();
  server.close();
}
