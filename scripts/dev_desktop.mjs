#!/usr/bin/env node
/**
 * Local development launcher for the Phytory Electron desktop app with Vite HMR.
 * Starts `workbench` Vite dev server on 127.0.0.1:5173 (or reuses an existing one),
 * then launches unpackaged Electron with PHYTORY_DEV_HMR=1 and
 * PHYTORY_WORKBENCH_DEV_ORIGIN=http://127.0.0.1:5173.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const WORKBENCH_DIR = join(REPO_ROOT, 'workbench');
const DESKTOP_DIR = join(REPO_ROOT, 'apps', 'desktop');
const DEV_ORIGIN = process.env.PHYTORY_WORKBENCH_DEV_ORIGIN || 'http://127.0.0.1:5173';
const READY_URL = `${new URL(DEV_ORIGIN).origin}/@vite/client`;

async function isViteReady() {
  try {
    const res = await fetch(READY_URL, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForVite(child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`Vite dev server exited early (code=${child.exitCode})`);
    }
    if (await isViteReady()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${READY_URL}`);
}

async function main() {
  let viteChild = null;
  if (!(await isViteReady())) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    viteChild = spawn(npmCmd, ['run', 'dev'], {
      cwd: WORKBENCH_DIR,
      stdio: 'inherit',
      env: { ...process.env },
    });
    await waitForVite(viteChild);
  }

  const electronBin = join(
    DESKTOP_DIR,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  );
  if (!existsSync(electronBin)) {
    throw new Error(`Electron binary not found at ${electronBin}; run make desktop-install first.`);
  }

  const extraArgs = process.argv.slice(2);
  const electronChild = spawn(electronBin, [DESKTOP_DIR, ...extraArgs], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      PHYTORY_DEV_HMR: '1',
      PHYTORY_WORKBENCH_DEV_ORIGIN: new URL(DEV_ORIGIN).origin,
    },
  });

  const cleanup = () => {
    if (viteChild && viteChild.exitCode === null) {
      viteChild.kill('SIGTERM');
    }
  };
  process.on('SIGINT', () => {
    electronChild.kill('SIGINT');
    cleanup();
  });
  process.on('SIGTERM', () => {
    electronChild.kill('SIGTERM');
    cleanup();
  });

  const exitCode = await new Promise((resolveExit) => {
    electronChild.on('exit', (code) => resolveExit(code ?? 0));
  });
  cleanup();
  process.exit(exitCode);
}

main().catch((error) => {
  console.error('[dev-desktop]', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
