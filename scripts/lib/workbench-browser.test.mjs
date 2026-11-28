import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { launchBrowser, resolvePlaywrightCore, resolveSystemChrome, scriptNeedsPlaywright } from './workbench-browser.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPTS_DIR = join(REPO_ROOT, 'scripts');

test('scriptNeedsPlaywright detects Playwright scripts and ignores non-browser stubs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-browser-test-'));
  try {
    const pwScript = join(dir, 'ui_test.mjs');
    const helperScript = join(dir, 'ui_helper.mjs');
    const stubScript = join(dir, 'stub.mjs');
    writeFileSync(pwScript, "import { chromium } from 'playwright-core';\n");
    writeFileSync(helperScript, "import { openWorkbench } from './lib/workbench-browser.mjs';\n");
    writeFileSync(stubScript, "console.log('ok');\n");

    assert.equal(scriptNeedsPlaywright(pwScript), true);
    assert.equal(scriptNeedsPlaywright(helperScript), true);
    assert.equal(scriptNeedsPlaywright(stubScript), false);
    assert.equal(scriptNeedsPlaywright(join(dir, 'missing.mjs')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolvePlaywrightCore returns null cleanly when root has no node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-browser-empty-'));
  try {
    const result = resolvePlaywrightCore(dir);
    assert.ok(result === null || typeof result.chromium === 'object');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('launchBrowser selects system Chrome via executablePath or chrome channel, never bare headless_shell', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-chrome-bin-'));
  try {
    const fakeChrome = join(dir, 'chrome-bin');
    writeFileSync(fakeChrome, '#!/bin/sh\n');
    const calls = [];
    const fakeChromium = {
      async launch(opts) {
        calls.push(opts);
        return { close: async () => {} };
      },
    };

    assert.equal(resolveSystemChrome({ CHROME_PATH: fakeChrome }, []), fakeChrome);
    await launchBrowser(fakeChromium, {
      headed: true,
      args: ['--enable-precise-memory-info'],
      env: { PLAYWRIGHT_CHROME_BIN: fakeChrome },
      systemCandidates: [],
    });
    assert.deepEqual(calls[0], {
      args: ['--enable-precise-memory-info'],
      headless: false,
      executablePath: fakeChrome,
    });

    await launchBrowser(fakeChromium, { env: {}, systemCandidates: [] });
    assert.deepEqual(calls[1], {
      headless: true,
      channel: 'chrome',
    });
    assert.equal(calls.every((entry) => Boolean(entry.executablePath || entry.channel === 'chrome')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('all browser scripts under scripts/ launch Chrome via launchBrowser without direct chromium.launch calls', () => {
  const mjsFiles = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile() && entry.name.endsWith('.mjs')) mjsFiles.push(abs);
    }
  };
  walk(SCRIPTS_DIR);

  const offenders = [];
  for (const abs of mjsFiles) {
    const rel = relative(REPO_ROOT, abs).replaceAll('\\', '/');
    if (rel === 'scripts/lib/workbench-browser.mjs' || rel.endsWith('.test.mjs')) continue;
    const text = readFileSync(abs, 'utf8');
    if (/\bchromium\.launch\s*\(/.test(text)) {
      offenders.push(rel);
    }
  }
  assert.deepEqual(offenders, [], `Direct chromium.launch calls bypass system Chrome: ${offenders.join(', ')}`);
});
