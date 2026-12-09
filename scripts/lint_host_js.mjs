#!/usr/bin/env node
/**
 * Runs ESLint against Node ESM host/desktop/protocol/script modules from the repo root
 * so flat-config relative patterns work regardless of caller CWD (`make workbench-lint`,
 * `npm --prefix workbench run lint`, or `scripts/verify.mjs`).
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const eslintBin = join(
  REPO_ROOT,
  'workbench',
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'eslint.cmd' : 'eslint',
);

try {
  execFileSync(
    eslintBin,
    [
      '--config',
      'scripts/eslint-host.config.mjs',
      '--no-config-lookup',
      '--max-warnings=0',
      'workbench/dsh',
      'workbench/scripts',
      'apps/desktop/src',
      'packages/workbench-protocols/src',
      'packages/domain-pack-sdk/src',
      'scripts',
    ],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  );
} catch (err) {
  process.exit(typeof err?.status === 'number' ? err.status : 1);
}
