#!/usr/bin/env node
/**
 * Idempotent dependency bootstrap for secondary Git worktrees.
 *
 * Inside a secondary worktree (`git worktree add` or `Workspace: "share"`),
 * gitignored dependency directories (`workbench/node_modules`,
 * `apps/desktop/node_modules`, `.venv`) are absent. Linking them from the
 * main worktree avoids repeating multi-thousand-package `npm ci` runs whenever
 * lockfiles match.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const WORKTREE_DEP_SPECS = Object.freeze([
  { relPath: 'workbench/node_modules', lockRel: 'workbench/package-lock.json', label: 'workbench node_modules' },
  { relPath: 'apps/desktop/node_modules', lockRel: 'apps/desktop/package-lock.json', label: 'desktop node_modules' },
  { relPath: '.venv', lockRel: 'requirements.txt', label: 'Python .venv' },
  { relPath: '.build/dsh-runtime', lockRel: 'packaging/dsh-runtime/package-lock.json', label: 'dsh runtime' },
  { relPath: '.build/runtime/forma', lockRel: 'packaging/forma-runtime/forma-standalone.json', label: 'Forma runtime' },
]);

function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ]) {
    delete env[key];
  }
  return env;
}

export function detectMainWorktreeRoot(worktreeRoot) {
  const env = cleanGitEnv();
  const gitDir = resolve(
    worktreeRoot,
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: worktreeRoot, env, encoding: 'utf8' }).trim(),
  );
  const commonDir = resolve(
    worktreeRoot,
    execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: worktreeRoot, env, encoding: 'utf8' }).trim(),
  );
  if (gitDir === commonDir) return null;
  return dirname(commonDir);
}

export function bootstrapWorktreeDeps({ worktreeRoot = SCRIPT_REPO_ROOT, mainRoot } = {}) {
  const resolvedWorktree = resolve(worktreeRoot);
  const resolvedMain = mainRoot ? resolve(mainRoot) : detectMainWorktreeRoot(resolvedWorktree);

  if (!resolvedMain || resolvedMain === resolvedWorktree) {
    return { isWorktree: false, worktreeRoot: resolvedWorktree, mainRoot: resolvedMain, actions: [] };
  }

  const actions = [];
  for (const spec of WORKTREE_DEP_SPECS) {
    const dest = join(resolvedWorktree, spec.relPath);
    const src = join(resolvedMain, spec.relPath);

    if (existsSync(dest)) {
      actions.push({ path: spec.relPath, status: 'present' });
      continue;
    }
    // Check broken symlink
    try {
      lstatSync(dest);
      actions.push({ path: spec.relPath, status: 'broken-symlink' });
      continue;
    } catch {
      /* path does not exist */
    }

    if (!existsSync(src)) {
      actions.push({ path: spec.relPath, status: 'missing-in-main' });
      continue;
    }

    if (spec.lockRel) {
      const wtLock = join(resolvedWorktree, spec.lockRel);
      const mainLock = join(resolvedMain, spec.lockRel);
      if (existsSync(wtLock) && existsSync(mainLock) && sha256File(wtLock) !== sha256File(mainLock)) {
        actions.push({
          path: spec.relPath,
          status: 'lockfile-mismatch',
          detail: `${spec.lockRel} differs from main worktree; run fresh install`,
        });
        continue;
      }
    }

    mkdirSync(dirname(dest), { recursive: true });
    symlinkSync(src, dest, 'dir');
    actions.push({ path: spec.relPath, status: 'linked', target: src });
  }

  return { isWorktree: true, worktreeRoot: resolvedWorktree, mainRoot: resolvedMain, actions };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let worktreeRoot = SCRIPT_REPO_ROOT;
  let mainRoot;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--root') worktreeRoot = resolve(args[++i] || '.');
    else if (args[i] === '--main-root') mainRoot = resolve(args[++i] || '.');
  }
  const res = bootstrapWorktreeDeps({ worktreeRoot, mainRoot });
  if (!res.isWorktree) {
    console.log(`[worktree-deps] primary checkout (${res.worktreeRoot}); nothing to link.`);
    process.exit(0);
  }
  console.log(`[worktree-deps] linked from ${res.mainRoot} -> ${res.worktreeRoot}`);
  let hadMismatch = false;
  for (const a of res.actions) {
    if (a.status === 'lockfile-mismatch') hadMismatch = true;
    console.log(`  - ${a.path}: ${a.status}${a.detail ? ` (${a.detail})` : ''}`);
  }
  process.exit(hadMismatch ? 1 : 0);
}
