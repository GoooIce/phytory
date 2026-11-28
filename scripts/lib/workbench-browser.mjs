/**
 * Shared Playwright / Shadow DOM / IndexedDB helpers for `scripts/ui_workbench_*.mjs`.
 *
 * Centralizes three recurring harness mechanics:
 * 1. Resolving `playwright-core` from `vendor/thoughtdag`, `workbench`, or `NODE_PATH`
 *    and launching system Google Chrome (never Playwright's bundled `chromium_headless_shell`).
 * 2. Dismissing isolated-mode dsh preview notices (`Continue` / `继续`) that mark
 *    the workbench `inert`.
 * 3. Seeding workbench canvas projects into IndexedDB (`keyval-store` / `keyval`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const PLAYWRIGHT_REFERENCE_RE = /playwright-core|workbench-browser\.mjs/;

export function scriptNeedsPlaywright(scriptPath) {
  if (!scriptPath || !existsSync(scriptPath)) return false;
  try {
    const source = readFileSync(scriptPath, 'utf8');
    return PLAYWRIGHT_REFERENCE_RE.test(source);
  } catch {
    return false;
  }
}

export function resolvePlaywrightCore(root = REPO_ROOT) {
  const candidates = [
    { source: 'vendor/thoughtdag', base: join(root, 'vendor/thoughtdag/package.json') },
    { source: 'workbench', base: join(root, 'workbench/package.json') },
    { source: 'node_path', base: import.meta.url },
  ];
  for (const candidate of candidates) {
    try {
      const req = createRequire(candidate.base);
      const mod = req('playwright-core');
      if (mod?.chromium) return { chromium: mod.chromium, source: candidate.source };
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function loadChromium(tag = 'workbench-ui', root = REPO_ROOT) {
  const resolved = resolvePlaywrightCore(root);
  if (!resolved) {
    console.error(
      `[${tag}] playwright-core is missing; run: cd workbench && npm ci (or set NODE_PATH to a directory with playwright-core)`,
    );
    process.exit(1);
  }
  return resolved.chromium;
}

const SYSTEM_CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export function resolveSystemChrome(env = process.env, candidates = SYSTEM_CHROME_CANDIDATES) {
  const ordered = [
    env?.PLAYWRIGHT_CHROME_BIN,
    env?.CHROME_PATH,
    env?.CHROMIUM_PATH,
    ...candidates,
  ].filter(Boolean);
  return ordered.find((candidate) => existsSync(candidate)) ?? null;
}

export async function launchBrowser(chromium, {
  headed = false,
  args,
  env = process.env,
  executablePath,
  systemCandidates,
  ...rest
} = {}) {
  const launchOpts = {
    ...rest,
    ...(args ? { args } : {}),
    headless: !headed,
  };
  const resolvedExecutable = executablePath || resolveSystemChrome(env, systemCandidates);
  if (resolvedExecutable) {
    return chromium.launch({ ...launchOpts, executablePath: resolvedExecutable });
  }
  return chromium.launch({ ...launchOpts, channel: 'chrome' });
}

export async function seedIndexedDbRecords(page, records) {
  await page.evaluate(async (entries) => {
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

export async function dismissPreviewNoticeIfPresent(page, timeoutMs = 2500) {
  const continueBtn = page.getByRole('button', { name: /^(Continue|继续)$/ });
  const appeared = await continueBtn
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
  if (appeared) {
    await continueBtn.click();
    await continueBtn.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

export async function openWorkbench(page, timeoutMs = 25_000) {
  const shell = page.locator('[data-workbench-shell]');
  const entry = page.locator('button:has(svg[data-dsh-workbench-icon])');
  await dismissPreviewNoticeIfPresent(page);
  if (await shell.count() === 0) {
    await Promise.race([
      shell.waitFor({ timeout: timeoutMs }),
      entry.first().waitFor({ timeout: timeoutMs }),
    ]).catch(() => {});
    await dismissPreviewNoticeIfPresent(page);
    if (await shell.count() === 0 && await entry.count() > 0) {
      await entry.first().click({ timeout: 10_000 }).catch(() => {});
    }
  }
  await shell.waitFor({ timeout: timeoutMs });
  await dismissPreviewNoticeIfPresent(page);
}
