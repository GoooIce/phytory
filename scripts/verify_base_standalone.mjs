#!/usr/bin/env node
/**
 * Standalone no-maize base verification for Phytory (`pipeline.workbench_launcher`).
 *
 * Gate membership: `make verify-base-standalone` (manual/Phase-A release check;
 * excluded from offline `make check-code` because it boots a live `dsh` server
 * and headless browser).
 * Prerequisites: built `workbench/dist/workbench.mjs`, Playwright (`vendor/thoughtdag`
 * or `workbench`) + Chrome/Chromium, `dsh` runtime, and `.venv/bin/python`.
 *
 * Boots `python -m pipeline.workbench_launcher` inside isolated temp `DSH_HOME`
 * and `PHYTORY_DATA_DIR` directories with `--desktop-persistence`, no
 * `relation-plugin/`, no `:8014`, and no `registry.duckdb`, then verifies:
 *   1. Top nav has only Canvas (`画布`) and Settings (`设置`), no maize ledgers.
 *   2. Example dropdown has only `excerpt-derivation`, zero `figure-4f` / `ZmHSP40`.
 *   3. Creating a canvas via UI persists via `/api/workbench/canvases` across reload.
 *   4. `/thoughtdag/api/skills` exposes the 6 MIT skills, zero CC BY-NC skills.
 *   5. DuckDB/Parquet probe (`workbench/dsh/db-probe.py` & mounted route) runs without `pyarrow`.
 *   6. `run_statistical_chart` (`pipeline.stat_charts`) + `emit_analysis_chart` work standalone.
 *   7. All 4 `/thoughtdag/api/workbench/state/*` endpoints round-trip and write state files.
 *   8. `SettingsRoute` shows read-only vault status, hides `runs`, and clears legacy secrets.
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { launchBrowser, loadChromium } from './lib/workbench-browser.mjs';
import { buildAnalysisChartTool } from '../workbench/dsh/analysis-chart-tool.mjs';
import { buildStatChartTool } from '../workbench/dsh/stat-chart-tool.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pythonBin = resolve(root, '.venv/bin/python');
const args = process.argv.slice(2);
const headed = args.includes('--headed');

const valueOf = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

async function findFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3084;
      server.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

function stripSensitiveEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !/(API_KEY|TOKEN|SECRET|DSH_|DEEPSEEK_|OPENAI_|ANTHROPIC_|GENIEYUMI_|PHYTORY_|NODE_OPTIONS)/i.test(key),
    ),
  );
}

async function waitForLaunchUrl(child, outputRef, port, timeoutMs = 60_000) {
  const tokenPattern = new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=[^\\s]+`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`workbench_launcher exited prematurely (${child.exitCode ?? child.signalCode}):\n${outputRef.text}`);
    }
    const match = tokenPattern.exec(outputRef.text);
    if (match) {
      try {
        const res = await fetch(match[0], { redirect: 'manual', signal: AbortSignal.timeout(2_000) });
        if (res.status === 200 || res.status === 303) return match[0];
      } catch {
        // host still binding
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for workbench_launcher launch URL:\n${outputRef.text}`);
}

async function stopChild(child, graceMs = 4000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((done) => child.once('close', done));
  const killGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      try { child.kill(signal); } catch { /* already exited */ }
    }
  };
  killGroup('SIGTERM');
  const timer = setTimeout(() => killGroup('SIGKILL'), graceMs);
  await closed;
  clearTimeout(timer);
}

async function openWorkbench(page, url, diag) {
  const shell = page.locator('[data-workbench-shell]');
  const entry = page.locator('button:has(svg[data-dsh-workbench-icon])');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const notice = page.getByRole('dialog', { name: /Preview Notice|预览提示|预览版说明/ });
    if (await notice.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)) {
      await notice.getByRole('button', { name: /Continue|继续/ }).click();
      await notice.waitFor({ state: 'hidden' });
    }
    await page.waitForTimeout(900 + attempt * 900);
    try {
      await Promise.race([shell.waitFor({ timeout: 15_000 }), entry.first().waitFor({ timeout: 15_000 })]);
    } catch { /* retry */ }
    if (!(await shell.count()) && (await entry.count())) {
      await entry.first().click({ timeout: 10_000 }).catch(() => {});
    }
    if (await shell.waitFor({ timeout: 20_000 }).then(() => true, () => false)) {
      return;
    }
  }
  const html = await page.content().catch(() => '');
  throw new Error(
    `Workbench shell did not mount in standalone mode (url=${page.url()}, pageErrors=${JSON.stringify(diag.pageErrors)}, consoleErrors=${JSON.stringify(diag.consoleErrors)}, body=${html.slice(0, 600)}, serverLog=${diag.outputRef.text.slice(-1000)})`,
  );
}

const checks = [];
const record = (name, detail = '') => {
  checks.push({ name, detail });
  console.log(`[base-standalone] ok   ${name}${detail ? ` (${detail})` : ''}`);
};

const tempRoot = await mkdtemp(join(tmpdir(), 'phytory-base-standalone-'));
const dshHome = join(tempRoot, 'dsh-home');
const stateDir = join(tempRoot, 'phytory-data');
const fixtureDir = join(tempRoot, 'fixtures');
await mkdir(dshHome, { recursive: true, mode: 0o700 });
await mkdir(stateDir, { recursive: true, mode: 0o700 });
await mkdir(fixtureDir, { recursive: true });

const port = Number(valueOf('port', String(await findFreePort())));
let launcher = null;
let browser = null;

try {
  const outputRef = { text: '' };
  launcher = spawn(
    pythonBin,
    [
      '-m',
      'pipeline.workbench_launcher',
      '--port',
      String(port),
      '--dsh-home',
      dshHome,
      '--desktop-persistence',
      '--state-dir',
      stateDir,
      '--no-shared-canvases',
    ],
    {
      cwd: root,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...stripSensitiveEnv(process.env),
        PHYTORY_DATA_DIR: stateDir,
        DEEPSEEK_API_KEY: 'phytory-standalone-test-only',
        DEEPSEEK_BASE_URL: 'http://127.0.0.1:1',
      },
    },
  );
  launcher.stdout.on('data', (chunk) => { outputRef.text += chunk.toString('utf8'); });
  launcher.stderr.on('data', (chunk) => { outputRef.text += chunk.toString('utf8'); });

  const launchUrl = await waitForLaunchUrl(launcher, outputRef, port);
  const chromium = loadChromium('base-standalone', root);
  browser = await launchBrowser(chromium, { headed });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('thoughtdag.providers', JSON.stringify([{ name: 'Stale', apiKey: 'sk-stale' }]));
      localStorage.setItem('thoughtdag.judge', JSON.stringify({ customKey: 'judge-stale' }));
    } catch { /* ignore */ }
  });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const unexpectedHttpErrors = [];
  let allowExpectedNegativeHttp = false;
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (allowExpectedNegativeHttp) return;
    if (res.status() >= 400 && !res.url().includes('/account')) {
      unexpectedHttpErrors.push(`${res.status()} ${res.url()}`);
    }
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    if (/\[deepseek-account\]/.test(msg.text())) return;
    if (allowExpectedNegativeHttp && /status of 404/.test(msg.text())) return;
    consoleErrors.push(msg.text());
  });

  await openWorkbench(page, launchUrl, { pageErrors, consoleErrors, outputRef });
  await page.locator('[data-workbench-canvas]').waitFor({ timeout: 20_000 });

  // 1. Top nav shows only Canvas and Settings; no domain extensions mounted
  const extInfo = await page.evaluate(async () => {
    const res = await fetch('/thoughtdag/api/workbench/extensions', { credentials: 'same-origin' });
    return { status: res.status, json: await res.json() };
  });
  assert.equal(extInfo.status, 200);
  assert.deepEqual(extInfo.json.extensions, []);
  const routeTabs = await page.locator('[data-workbench-route-tab]').evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute('data-workbench-route-tab'),
      text: (el.textContent ?? '').trim(),
    })),
  );
  assert.deepEqual(
    routeTabs.map((item) => item.id),
    ['canvas', 'aux'],
    `Expected only canvas & aux top tabs, got ${JSON.stringify(routeTabs)}`,
  );
  assert.deepEqual(routeTabs.map((item) => item.text), ['画布', '设置']);
  record('1. top-nav-base-only', '画布, 设置');

  // 2. Base bundle & examples exclude maize examples (only excerpt-derivation in base)
  const workbenchBundle = await readFile(join(root, 'workbench/dist/workbench.mjs'), 'utf8');
  assert.equal(/Zm00001d|ZmHSP40|Norbergenin|PI586719|CHZM10041|ASV37|figure-4f/.test(workbenchBundle), false);
  assert.ok(workbenchBundle.includes('excerpt-derivation'));
  const { stdout: exOut } = await execFileAsync(
    process.execPath,
    ['--experimental-strip-types', '--input-type=module', '-e', 'import { getDomainCanvasExamples } from "./workbench/src/lib/domain-extensions.ts"; console.log(JSON.stringify(getDomainCanvasExamples()))'],
    { cwd: root },
  );
  assert.deepEqual(JSON.parse(exOut.trim()), []);
  record('2. examples-generic-only', 'bundle & registry domain examples=[]');

  // 3. Creating & editing a canvas via UI persists to host /api/workbench/canvases across reload
  await page.locator('[data-canvas-new-question]').click();
  const draftInput = page.locator('[data-research-canvas-draft-input]').last();
  await draftInput.waitFor({ timeout: 15_000 });
  await draftInput.fill('Standalone base persistence verification draft');
  await draftInput.blur().catch(() => {});
  {
    const deadline = Date.now() + 15_000;
    let persisted = false;
    while (Date.now() < deadline) {
      persisted = await page.evaluate(async () => {
        const res = await fetch('/api/workbench/canvases', { credentials: 'same-origin' });
        if (!res.ok) return false;
        const data = await res.json();
        return Boolean(
          data?.enabled
          && Number(data?.revision) >= 1
          && JSON.stringify(data?.values ?? {}).includes('Standalone base persistence verification draft'),
        );
      });
      if (persisted) break;
      await page.waitForTimeout(250);
    }
    assert.equal(persisted, true, 'Timed out waiting for host /api/workbench/canvases to persist draft text');
  }
  const canvasFile = join(stateDir, 'canvases', 'workbench.json');
  assert.equal(existsSync(canvasFile), true, 'Host canvas snapshot file must exist');
  const apiData = await page.evaluate(async () => (await fetch('/api/workbench/canvases', { credentials: 'same-origin' })).json());
  const savedSnapshot = JSON.parse(await readFile(canvasFile, 'utf8'));
  assert.ok(
    JSON.stringify(savedSnapshot.values).includes('Standalone base persistence verification draft'),
    `canvasFile rev=${savedSnapshot.revision} apiRev=${apiData?.revision} apiHas=${JSON.stringify(apiData?.values ?? {}).includes('Standalone base persistence verification draft')} fileContent=${JSON.stringify(savedSnapshot).slice(0, 600)}`,
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-workbench-shell]').waitFor({ timeout: 20_000 });
  await page.locator('[data-workbench-canvas]').waitFor({ timeout: 20_000 });
  const afterReloadNodes = await page.locator('[data-workbench-shell]').getAttribute('data-workbench-nodes');
  assert.ok(Number(afterReloadNodes) >= 1, `Expected persisted draft node after reload, got ${afterReloadNodes}`);
  const afterText = await page.locator('[data-research-canvas-draft-input]').last().inputValue();
  assert.equal(afterText, 'Standalone base persistence verification draft');
  record('3. host-canvas-persistence', `revision=${savedSnapshot.revision}, nodes=${afterReloadNodes}`);

  // 4. Skills endpoint returns the 6 MIT skills, zero CC BY-NC skills
  const skillsRes = await page.evaluate(async () => {
    const res = await fetch('/thoughtdag/api/skills', { credentials: 'same-origin' });
    return { status: res.status, json: await res.json() };
  });
  assert.equal(skillsRes.status, 200);
  const baseSkills = ['ask-hl', 'flint-charts', 'lit-review', 'paper-draft', 'paper-plot', 'paper-review'];
  const skillNames = new Set((skillsRes.json.skills ?? []).map((item) => item.name));
  for (const dirName of baseSkills) {
    assert.equal(skillNames.has(dirName), true, `Missing base MIT skill in /thoughtdag/api/skills: ${dirName}`);
    const skillMd = await readFile(join(root, '.dsh/skills', dirName, 'SKILL.md'), 'utf8');
    assert.equal(/BY-NC/i.test(skillMd), false, `${dirName}/SKILL.md contains CC BY-NC`);
  }
  record('4. skills-mit-only', `${baseSkills.length} base MIT skills verified (${skillNames.size} total discovered)`);

  // 5. DuckDB/Parquet probe succeeds without pyarrow (+ host db-probe route is mounted)
  const parquetPath = join(fixtureDir, 'sample.parquet');
  await execFileAsync(pythonBin, [
    '-c',
    `import duckdb, sys; duckdb.connect().execute("COPY (SELECT 1 AS id, 'ok' AS label, 2.5 AS score) TO '" + sys.argv[1] + "' (FORMAT PARQUET)")`,
    parquetPath,
  ], { cwd: root });
  const { stdout: probeOut } = await execFileAsync(pythonBin, [
    '-E', '-s', join(root, 'workbench/dsh/db-probe.py'),
    '--engine', 'parquet',
    '--path', parquetPath,
  ], { cwd: root });
  const probeParsed = JSON.parse(probeOut);
  assert.equal(probeParsed.engine, 'parquet');
  assert.equal(probeParsed.tables[0].rowCount, 1);
  assert.equal(probeParsed.tables[0].columns.length, 3);
  allowExpectedNegativeHttp = true;
  const dbProbeRouteCheck = await page.evaluate(async () => {
    const res = await fetch('/thoughtdag/api/materials/db-probe?workspaceId=missing&path=sample.parquet', { credentials: 'same-origin' });
    return { status: res.status, body: await res.json().catch(() => null) };
  });
  allowExpectedNegativeHttp = false;
  assert.notEqual(dbProbeRouteCheck.status, 200);
  assert.ok(dbProbeRouteCheck.body && typeof dbProbeRouteCheck.body.error === 'string');
  record('5. duckdb-parquet-probe', `rows=${probeParsed.tables[0].rowCount}`);

  // 6. Statistical chart + analysis chart tools execute cleanly in standalone mode
  const rocCsv = join(fixtureDir, 'roc.csv');
  await writeFile(rocCsv, [
    'outcome,score',
    '1,0.92',
    '1,0.84',
    '1,0.77',
    '0,0.22',
    '0,0.35',
    '0,0.61',
    '1,0.88',
    '0,0.18',
  ].join('\n'), 'utf8');
  const statTool = buildStatChartTool({ pythonBin, cwd: root });
  const statResult = await statTool.execute({
    chart_family: 'roc_curve',
    data_path: rocCsv,
    columns: { label: 'outcome', score: 'score' },
    output_dir: join(fixtureDir, 'stat-out'),
  });
  assert.equal(statResult.analysis_chart?.schema_version, 'analysis-chart/1');
  const analysisTool = buildAnalysisChartTool();
  const analysisResult = await analysisTool.execute({
    title: 'Standalone Scatter Check',
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }, { x: 2, y: 4 }] },
      chart_spec: { chartType: 'scatter_plot', encodings: { x: 'x', y: 'y' } },
    },
    dataset_source: 'user_file',
    stat_engine: 'none',
    data_sha256: 'a'.repeat(64),
  });
  assert.equal(analysisResult.schema_version, 'analysis-chart/1');
  record('6. chart-tools-standalone', `${statResult.analysis_chart?.provenance?.stat_engine ?? 'python'}+analysis-chart/1`);

  // 7. All 4 /thoughtdag/api/workbench/state/* endpoints round-trip and persist on host
  const origin = new URL(launchUrl).origin;
  const stateRoundTrip = await page.evaluate(async (baseOrigin) => {
    const reqInit = (method, body) => ({
      method,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const r1 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/session-associations`, reqInit('PUT', {
      associations: [{ projectId: 'p1', projectName: 'Canvas', sessionId: 's1', source: 'reference' }],
      projects: [{ id: 'p1', name: 'Canvas' }],
    }))).json();
    const g1 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/session-associations`, { credentials: 'same-origin' })).json();

    const r2 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/workspace-bindings`, reqInit('PUT', {
      bindings: { p1: 'ws-1' },
    }))).json();
    const g2 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/workspace-bindings`, { credentials: 'same-origin' })).json();

    const r3 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/role-library`, reqInit('PUT', {
      custom: [{ id: 'role-a', name: 'Role A', prompt: 'Inspect neutrally.' }],
      hidden: ['skeptic'],
    }))).json();
    const g3 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/role-library`, { credentials: 'same-origin' })).json();

    const postMat = await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/staging-materials`, reqInit('POST', {
      id: 'stage-standalone-1',
      kind: 'markdown',
      content: '# Excerpt\nStandalone host staging test.',
      filename: 'excerpt.md',
    }));
    const p4 = await postMat.json();
    const g4 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/staging-materials/stage-standalone-1`, { credentials: 'same-origin' })).json();
    const d4 = await (await fetch(`${baseOrigin}/thoughtdag/api/workbench/state/staging-materials/stage-standalone-1`, reqInit('DELETE'))).json();
    return {
      r1Status: r1.schemaVersion, g1Len: g1.associations?.length,
      r2Status: r2.schemaVersion, g2Ws: g2.bindings?.p1,
      r3Status: r3.schemaVersion, g3Len: g3.custom?.length,
      postStatus: postMat.status, p4Ver: p4.schemaVersion, g4Content: g4.content, d4Deleted: d4.deleted,
    };
  }, origin);
  assert.equal(stateRoundTrip.r1Status, 1);
  assert.equal(stateRoundTrip.g1Len, 1);
  assert.equal(stateRoundTrip.r2Status, 1);
  assert.equal(stateRoundTrip.g2Ws, 'ws-1');
  assert.equal(stateRoundTrip.r3Status, 1);
  assert.equal(stateRoundTrip.g3Len, 1);
  assert.equal(stateRoundTrip.postStatus, 201);
  assert.equal(stateRoundTrip.p4Ver, 1);
  assert.ok(stateRoundTrip.g4Content.includes('Standalone host staging test.'));
  assert.equal(stateRoundTrip.d4Deleted, true);
  for (const rel of ['session-associations.json', 'workspace-bindings.json', 'role-library.json']) {
    const saved = JSON.parse(await readFile(join(stateDir, rel), 'utf8'));
    assert.equal(saved.schemaVersion, 1, `${rel} missing schemaVersion=1`);
  }
  record('7. host-state-endpoints', '4/4 round-trip');

  // 8. SettingsRoute renders credential vault read-only, hides domain runs card, clears legacy secrets
  await page.locator('[data-workbench-route-tab="aux"]').click();
  await page.locator('[data-settings-route]').waitFor({ timeout: 15_000 });
  await page.locator('[data-credential-vault-status]').waitFor({ timeout: 10_000 });
  const vaultText = (await page.locator('[data-credential-vault-status]').textContent()) ?? '';
  assert.ok(vaultText.includes('宿主本机凭证保险库') && vaultText.includes('零明文密钥'));
  assert.equal(await page.locator('[data-provider-editor], [data-judge-editor]').count(), 0);
  assert.equal(await page.locator('[data-settings-section="runs"]').count(), 0);
  const secrets = await page.evaluate(() => ({
    providers: localStorage.getItem('thoughtdag.providers'),
    judge: localStorage.getItem('thoughtdag.judge'),
  }));
  assert.equal(secrets.providers, null);
  assert.equal(secrets.judge, null);
  record('8. settings-vault-readonly', 'vault visible, runs hidden, zero localStorage secrets');

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
  assert.deepEqual(unexpectedHttpErrors, [], `Unexpected HTTP errors: ${unexpectedHttpErrors.join(' | ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);

  await context.close();
  console.log(`\n[base-standalone] ALL ${checks.length} CHECKS PASSED (port=${port})`);
} finally {
  await browser?.close().catch(() => {});
  await stopChild(launcher);
  await rm(tempRoot, { recursive: true, force: true });
}
