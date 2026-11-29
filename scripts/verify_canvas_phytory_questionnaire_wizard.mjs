#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #47:
 *   1. `/to-questionnaire`: 2-round sender interview -> `.phytory/artifacts/questionnaires/<slug>.md`,
 *      status chip `drafted -> sent -> returned -> processed`, response parsing (facts + gaps)
 *      with ZERO silent work-item mutation, and explicit-promotion-only atomic writeback
 *      (resolve decision ticket, advance triage item with Triage Notes, append dated Workspace Wiki).
 *   2. `/wizard`: interactive desktop drawer + single-source `bash -n` validated `template.sh`,
 *      Git `.env` `.gitignore` hard gate + one-click patch & retry, host-only direct writes to
 *      `.env` and `CredentialVault`, irreversible step Boundary Confirmation, one-click archive
 *      to `scripts/`, live key-probe auto-skip on reopen, and strict zero-plaintext audit across
 *      DOM, localStorage, runtime state, archived artifacts/scripts, and agent receipt logs.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CredentialVault } from '../apps/desktop/src/credential-vault.mjs';
import { createPhytoryQuestionnaireHandler } from '../workbench/dsh/phytory-questionnaire.mjs';
import { createWorkItem, initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWizardHandler } from '../workbench/dsh/phytory-wizard.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-phytory-t47-e2e';
const WORKSPACE_ID = 'ws-t47-e2e';

function makeAesCryptoAdapter() {
  const key = scryptSync('e2e-wizard-pass', 'phytory-e2e-salt', 32);
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decryptString: (buf) => {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const data = buf.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

function initGitRepo(dir) {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Phytory E2E'], { cwd: dir, stdio: 'ignore' });
}

async function collectFilesText(dirPath, out = []) {
  if (!existsSync(dirPath)) return out;
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) await collectFilesText(full, out);
    else if (entry.isFile()) out.push({ path: full, text: await readFile(full, 'utf8') });
  }
  return out;
}

async function waitFor(fn, timeoutMs = 10_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 90));
  }
  throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

async function setInputValue(driver, selector, value) {
  const ok = await driver.evaluate((sel, val) => {
    const root = document.getElementById('host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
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

async function clickShadow(driver, selector) {
  const ok = await driver.evaluate((sel) => {
    const root = document.getElementById('host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
    el.click();
    return true;
  }, selector);
  assert.equal(ok, true, `Failed to click ${selector}`);
}

async function run() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t47-ws-'));
  const vaultDir = await mkdtemp(join(tmpdir(), 'phytory-t47-vault-'));
  let serverObj = null;
  let driver = null;

  try {
    initGitRepo(wsDir);
    await writeFile(join(wsDir, 'README.md'), '# Ticket 47 E2E Repo\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: wsDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, stdio: 'ignore' });

    await initPhytoryWorkspace(wsDir);
    const effort = await createWorkItem(wsDir, {
      kind: 'effort',
      title: '外部协作与密钥接入探索',
      slug: 'collab-onboarding',
    });
    const decision = await createWorkItem(wsDir, {
      kind: 'decision',
      title: '确认批次校准基线口径',
      parentSlug: 'collab-onboarding',
      parentId: effort.id,
      body: '需要合作者提供仪器维护时间点后再拍板。',
    });
    const triage = await createWorkItem(wsDir, {
      kind: 'triage',
      title: '外部合作者反馈峰位漂移',
      state: 'needs-info',
      body: '信息不全，待发发现问卷核实。',
    });

    const vault = new CredentialVault({
      filePath: join(vaultDir, 'secrets.enc'),
      cryptoAdapter: makeAesCryptoAdapter(),
    });
    const agentReceiptLog = [];

    const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return {
            get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T47 E2E WS' } : undefined),
            list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T47 E2E WS' }],
          };
        }
        if (name === 'credentials') return vault;
        return undefined;
      },
    };

    const qHandler = createPhytoryQuestionnaireHandler(ctx, { mountPrefix: '/thoughtdag' });
    const wizHandler = createPhytoryWizardHandler(ctx, {
      mountPrefix: '/thoughtdag',
      credentialVault: vault,
      onAgentReceipt: (receipt) => agentReceiptLog.push(JSON.stringify(receipt)),
    });
    const workHandler = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });

    const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket 47 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'T47 E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
      },
    };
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
      if (url.pathname.startsWith('/thoughtdag/api/phytory/questionnaires')) {
        void qHandler.handler(req, res);
        return;
      }
      if (url.pathname.startsWith('/thoughtdag/api/phytory/wizards')) {
        void wizHandler.handler(req, res);
        return;
      }
      if (url.pathname.startsWith('/thoughtdag/api/phytory')) {
        void workHandler.handler(req, res);
        return;
      }
      if (url.pathname === '/api/workbench/canvases') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ enabled: false, revision: 0, values: {} }));
        return;
      }
      if (url.pathname.startsWith('/thoughtdag/api/workbench/state/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ schemaVersion: 1, bindings: { [PROJECT_ID]: WORKSPACE_ID } }));
        return;
      }
      if (url.pathname === '/thoughtdag/api/workbench/extensions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ extensions: [] }));
        return;
      }
      if (url.pathname === '/thoughtdag/api/skills') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ skills: [] }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    serverObj = {
      async close() {
        await workHandler.dispose();
        await new Promise((r) => server.close(r));
      },
    };

    driver = await openCanvasBrowserDriver({ viewport: { width: 1440, height: 900 } });
    await driver.goto(baseUrl);
    await seedCanvasIndexedDb(driver, [
      ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket 47 E2E', updatedAt: Date.now() }] }],
      [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes: [], edges: [] } }],
    ]);
    await driver.reload();

    // Wait for projected triage card & questionnaire trigger button
    await waitFor(
      () => driver.evaluate((tid) => Boolean(document.getElementById('host')?.shadowRoot?.querySelector(`[data-work-questionnaire-btn="${tid}"]`)), triage.id),
      10_000,
      'triage card questionnaire button',
    );

    // =========================================================================
    // PART 1: /to-questionnaire E2E (Interview -> Sent -> Returned -> Explicit Promotion)
    // =========================================================================
    await clickShadow(driver, `[data-work-questionnaire-btn="${triage.id}"]`);
    await waitFor(
      () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-questionnaire-panel]'))),
      6000,
      'questionnaire panel open',
    );

    // Round 1 interview inputs
    await setInputValue(driver, '[data-q-input="title"]', '批次漂移原因征询');
    await setInputValue(driver, '[data-q-input="recipient"]', '陈工（质谱实验室）');
    await setInputValue(driver, '[data-q-input="goal"]', '核实进样针更换与内标批次');
    await setInputValue(driver, '[data-q-input="questions"]', '1. 进样针是否在 9 月 10 日更换？\n2. 能否提供空白对照？（选填）');

    // Advance to Round 2
    await clickShadow(driver, '[data-q-next-round]');
    await waitFor(
      () => driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-questionnaire-interview-round]')?.getAttribute('data-questionnaire-interview-round') === '2'),
      5000,
      'interview round 2',
    );
    await setInputValue(driver, '[data-q-input="context"]', '该批次用于校准基线，烦请直接按题号回复。');
    await clickShadow(driver, '[data-q-create-draft]');

    const qSlug = await waitFor(
      () => driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-q-active-slug]')?.getAttribute('data-q-active-slug') ?? null),
      6000,
      'questionnaire drafted',
    );
    assert.equal(existsSync(join(wsDir, `.phytory/artifacts/questionnaires/${qSlug}.md`)), true);

    // Mark sent -> status transitions to sent
    await clickShadow(driver, '[data-q-mark-sent]');
    await waitFor(
      () => driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-q-active-status]')?.getAttribute('data-q-active-status') === 'sent'),
      5000,
      'questionnaire status sent',
    );

    // Snapshot disk truth BEFORE response parsing to assert zero silent mutation!
    const decisionBefore = await readFile(join(wsDir, decision.relativePath), 'utf8');
    const triageBefore = await readFile(join(wsDir, triage.relativePath), 'utf8');

    // Submit collaborator reply -> parse facts & gaps
    await setInputValue(driver, '[data-q-reply-input]', 'Q1: 是的，9 月 10 日更换了进样针 NJ-E2E-1。\nQ2: 待确认');
    await clickShadow(driver, '[data-q-parse-reply]');
    await waitFor(
      () => driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-q-active-status]')?.getAttribute('data-q-active-status') === 'returned'),
      5000,
      'questionnaire status returned',
    );

    // Assert facts and gaps rendered, AND zero silent mutation of decision/triage on disk!
    const parsedCounts = await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      return {
        facts: root?.querySelectorAll('[data-q-facts-list] li').length ?? 0,
        gaps: root?.querySelectorAll('[data-q-gaps-list] li').length ?? 0,
      };
    });
    assert.equal(parsedCounts.facts, 1);
    assert.equal(parsedCounts.gaps, 1);
    assert.equal(await readFile(join(wsDir, decision.relativePath), 'utf8'), decisionBefore, 'Decision must NOT be silently mutated');
    assert.equal(await readFile(join(wsDir, triage.relativePath), 'utf8'), triageBefore, 'Triage must NOT be silently mutated');

    // Click Explicit Promotion 1: Resolve decision ticket
    await clickShadow(driver, '[data-q-promote="decision_resolve"]');
    await waitFor(async () => (await readFile(join(wsDir, decision.relativePath), 'utf8')).includes('state: resolved'), 6000, 'decision resolved on disk');
    assert.match(await readFile(join(wsDir, decision.relativePath), 'utf8'), /NJ-E2E-1/);

    // Click Explicit Promotion 2: Advance triage item
    await clickShadow(driver, '[data-q-promote="triage_advance"]');
    await waitFor(async () => (await readFile(join(wsDir, triage.relativePath), 'utf8')).includes('state: ready-for-agent'), 6000, 'triage advanced on disk');
    assert.match(await readFile(join(wsDir, triage.relativePath), 'utf8'), /## Triage Notes/);

    // Click Explicit Promotion 3: Append dated entry to Workspace Wiki
    await setInputValue(driver, '[data-q-wiki-topic]', 'e2e-lab-findings');
    await clickShadow(driver, '[data-q-promote="wiki_append"]');
    const wikiFile = join(wsDir, '.phytory/wiki/e2e-lab-findings.md');
    await waitFor(async () => existsSync(wikiFile), 6000, 'wiki page written');
    const wikiText = await readFile(wikiFile, 'utf8');
    assert.match(wikiText, /git_commit:/);
    assert.match(wikiText, /NJ-E2E-1/);

    // Verify status transitioned to processed & close questionnaire panel
    const finalQStatus = await driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-q-active-status]')?.getAttribute('data-q-active-status'));
    assert.equal(finalQStatus, 'processed');
    await clickShadow(driver, '[data-questionnaire-close]');

    // =========================================================================
    // PART 2: /wizard E2E (Drawer -> .gitignore Gate -> Direct Secret Write -> Boundary Confirm -> Archive -> Live Probe Skip -> Zero-Plaintext Audit)
    // =========================================================================
    const ENV_SECRET = 'sk-e2e-env-secret-9981';
    const VAULT_SECRET = 'sk-e2e-vault-secret-7742';

    await clickShadow(driver, '[data-canvas-open-wizard]');
    await waitFor(
      () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-meta]'))),
      6000,
      'wizard drawer open',
    );

    const wizSlug = await driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-meta]')?.getAttribute('data-wizard-meta'));
    assert.ok(wizSlug);
    assert.equal(existsSync(join(wsDir, `.phytory/runtime/wizards/${wizSlug}/template.sh`)), true);

    // Try writing .env secret BEFORE .gitignore includes .env -> MUST BE BLOCKED!
    await setInputValue(driver, '[data-wizard-secret-input="step-env-secret"]', ENV_SECRET);
    await clickShadow(driver, '[data-wizard-secret-submit="step-env-secret"]');
    await waitFor(
      () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-gitignore-gate]'))),
      6000,
      'gitignore hard gate banner',
    );
    assert.equal(existsSync(join(wsDir, '.env')), false, '.env must NOT be created while blocked by .gitignore gate');

    // Click "一键补全 .gitignore 后继续" -> patches .gitignore and writes .env!
    await clickShadow(driver, '[data-wizard-patch-gitignore]');
    await waitFor(
      () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-receipt="step-env-secret"]'))),
      6000,
      'env secret receipt after gitignore patch',
    );
    assert.match(await readFile(join(wsDir, '.gitignore'), 'utf8'), /^\.env$/m);
    assert.ok((await readFile(join(wsDir, '.env'), 'utf8')).includes(ENV_SECRET));

    // Write desktop CredentialVault secret via masked input
    await setInputValue(driver, '[data-wizard-secret-input="step-vault-secret"]', VAULT_SECRET);
    await clickShadow(driver, '[data-wizard-secret-submit="step-vault-secret"]');
    await waitFor(
      () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-receipt="step-vault-secret"]'))),
      6000,
      'vault secret receipt',
    );
    assert.equal((await vault.resolve('PHYTORY_SERVICE_TOKEN'))?.value, VAULT_SECRET);

    // Irreversible step MUST trigger Boundary Confirmation before completing
    await clickShadow(driver, '[data-wizard-trigger-boundary="step-cutover"]');
    await waitFor(
      () => driver.evaluate(() => Boolean(document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-boundary-confirm="step-cutover"]'))),
      5000,
      'irreversible boundary confirmation box',
    );
    await clickShadow(driver, '[data-wizard-boundary-approve="step-cutover"]');
    await waitFor(
      () => driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-step="step-cutover"]')?.getAttribute('data-wizard-step-done') === 'true'),
      5000,
      'irreversible step completed after boundary confirm',
    );

    // One-click archive to scripts/<slug>.sh
    await clickShadow(driver, '[data-wizard-archive-btn]');
    await waitFor(
      () => driver.evaluate(() => document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-storage-scope]')?.getAttribute('data-wizard-storage-scope') === 'archived'),
      6000,
      'wizard archived to scripts/',
    );
    const archivedScript = join(wsDir, `scripts/${wizSlug}.sh`);
    assert.equal(existsSync(archivedScript), true);
    execFileSync('bash', ['-n', archivedScript], { stdio: 'ignore' });

    // Close & reopen wizard drawer -> verify live key probe auto-skips both secret steps!
    await clickShadow(driver, '[data-wizard-close]');
    await waitFor(
      () => driver.evaluate(() => !document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-drawer]')),
      5000,
      'wizard drawer closed',
    );
    await clickShadow(driver, '[data-canvas-open-wizard]');
    await waitFor(
      () => driver.evaluate(() => (
        document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-step="step-env-secret"]')?.getAttribute('data-wizard-step-autoskipped') === 'true'
        && document.getElementById('host')?.shadowRoot?.querySelector('[data-wizard-step="step-vault-secret"]')?.getAttribute('data-wizard-step-autoskipped') === 'true'
      )),
      6000,
      'wizard live key probe auto-skip on reopen',
    );

    // =========================================================================
    // PART 3: STRICT ZERO-PLAINTEXT SECURITY AUDIT (DOM, localStorage, disk runtime/artifacts/scripts, agent receipts)
    // =========================================================================
    const browserDump = await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      const domText = root?.textContent ?? '';
      const inputValues = [...(root?.querySelectorAll('input, textarea') ?? [])].map((el) => el.value ?? '').join('\n');
      const ls = JSON.stringify(window.localStorage);
      return `${domText}\n${inputValues}\n${ls}`;
    });
    const diskAuditFiles = [
      ...(await collectFilesText(join(wsDir, '.phytory/runtime/wizards'))),
      ...(await collectFilesText(join(wsDir, '.phytory/artifacts'))),
      ...(await collectFilesText(join(wsDir, 'scripts'))),
    ];

    for (const secret of [ENV_SECRET, VAULT_SECRET]) {
      assert.ok(!browserDump.includes(secret), 'SECURITY VIOLATION: secret leaked into browser DOM/inputs/localStorage');
      for (const f of diskAuditFiles) {
        assert.ok(!f.text.includes(secret), `SECURITY VIOLATION: secret leaked into ${f.path}`);
      }
      for (const receiptLine of agentReceiptLog) {
        assert.ok(!receiptLine.includes(secret), 'SECURITY VIOLATION: secret leaked into agent receipt log');
      }
    }

    assert.equal(driver.pageErrors.length, 0, `Uncaught page errors: ${driver.pageErrors.join('\n')}`);
    console.log('PASS: verify_canvas_phytory_questionnaire_wizard (1440x900 Chrome CDP E2E)');
  } finally {
    if (driver) await driver.close().catch(() => {});
    if (serverObj) await serverObj.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true });
    await rm(vaultDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
