import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { bootstrapWorktreeDeps } from './bootstrap_worktree.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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

test('symlinks matching dependency directories from main worktree and skips mismatched lockfiles', () => {
  const base = mkdtempSync(join(tmpdir(), 'phytory-wt-bootstrap-'));
  try {
    const mainRoot = join(base, 'main');
    const wtRoot = join(base, 'wt');
    mkdirSync(join(mainRoot, 'workbench', 'node_modules'), { recursive: true });
    mkdirSync(join(mainRoot, 'apps', 'desktop', 'node_modules'), { recursive: true });
    mkdirSync(join(mainRoot, '.venv', 'bin'), { recursive: true });
    mkdirSync(join(mainRoot, '.build', 'dsh-runtime', 'node_modules'), { recursive: true });
    mkdirSync(join(mainRoot, '.build', 'runtime', 'forma'), { recursive: true });
    mkdirSync(join(mainRoot, 'packaging', 'dsh-runtime'), { recursive: true });
    mkdirSync(join(mainRoot, 'packaging', 'forma-runtime'), { recursive: true });
    writeFileSync(join(mainRoot, 'workbench', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(mainRoot, 'apps', 'desktop', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(mainRoot, 'requirements.txt'), 'pytest==8.0.0\n');
    writeFileSync(join(mainRoot, 'packaging', 'dsh-runtime', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(mainRoot, 'packaging', 'forma-runtime', 'forma-standalone.json'), '{"version":"0.4.6"}\n');

    mkdirSync(join(wtRoot, 'workbench'), { recursive: true });
    mkdirSync(join(wtRoot, 'apps', 'desktop'), { recursive: true });
    mkdirSync(join(wtRoot, 'packaging', 'dsh-runtime'), { recursive: true });
    mkdirSync(join(wtRoot, 'packaging', 'forma-runtime'), { recursive: true });
    writeFileSync(join(wtRoot, 'workbench', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(wtRoot, 'apps', 'desktop', 'package-lock.json'), '{"lock":2}\n');
    writeFileSync(join(wtRoot, 'requirements.txt'), 'pytest==8.0.0\n');
    writeFileSync(join(wtRoot, 'packaging', 'dsh-runtime', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(wtRoot, 'packaging', 'forma-runtime', 'forma-standalone.json'), '{"version":"0.4.6"}\n');

    const res = bootstrapWorktreeDeps({ worktreeRoot: wtRoot, mainRoot });
    assert.equal(res.isWorktree, true);
    const byPath = Object.fromEntries(res.actions.map((a) => [a.path, a.status]));
    assert.deepEqual(byPath, {
      'workbench/node_modules': 'linked',
      'apps/desktop/node_modules': 'lockfile-mismatch',
      '.venv': 'linked',
      '.build/dsh-runtime': 'linked',
      '.build/runtime/forma': 'linked',
    });
    assert.equal(lstatSync(join(wtRoot, 'workbench', 'node_modules')).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(wtRoot, 'workbench', 'node_modules')), join(mainRoot, 'workbench', 'node_modules'));
    assert.equal(lstatSync(join(wtRoot, '.build', 'dsh-runtime')).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(wtRoot, '.build', 'dsh-runtime')), join(mainRoot, '.build', 'dsh-runtime'));
    assert.equal(lstatSync(join(wtRoot, '.build', 'runtime', 'forma')).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(wtRoot, '.build', 'runtime', 'forma')), join(mainRoot, '.build', 'runtime', 'forma'));

    // Second run is idempotent
    const res2 = bootstrapWorktreeDeps({ worktreeRoot: wtRoot, mainRoot });
    const byPath2 = Object.fromEntries(res2.actions.map((a) => [a.path, a.status]));
    assert.deepEqual(byPath2, {
      'workbench/node_modules': 'present',
      'apps/desktop/node_modules': 'lockfile-mismatch',
      '.venv': 'present',
      '.build/dsh-runtime': 'present',
      '.build/runtime/forma': 'present',
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('returns no-op when worktreeRoot equals mainRoot', () => {
  const base = mkdtempSync(join(tmpdir(), 'phytory-wt-primary-'));
  try {
    const res = bootstrapWorktreeDeps({ worktreeRoot: base, mainRoot: base });
    assert.equal(res.isWorktree, false);
    assert.deepEqual(res.actions, []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('repo .gitignore hides symlinked worktree dependencies from git status', () => {
  const base = mkdtempSync(join(tmpdir(), 'phytory-wt-gitignore-'));
  const gitEnv = cleanGitEnv();
  try {
    const mainRoot = join(base, 'main');
    const wtRoot = join(base, 'wt');
    mkdirSync(join(mainRoot, 'workbench'), { recursive: true });
    mkdirSync(join(mainRoot, 'apps', 'desktop'), { recursive: true });
    mkdirSync(join(mainRoot, 'packaging', 'dsh-runtime'), { recursive: true });
    copyFileSync(join(REPO_ROOT, '.gitignore'), join(mainRoot, '.gitignore'));
    writeFileSync(join(mainRoot, 'workbench', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(mainRoot, 'apps', 'desktop', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(mainRoot, 'requirements.txt'), 'pytest==8.0.0\n');
    writeFileSync(join(mainRoot, 'packaging', 'dsh-runtime', 'package-lock.json'), '{"lock":1}\n');

    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: mainRoot, env: gitEnv });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRoot, env: gitEnv });
    execFileSync('git', ['config', 'user.name', 'Phytory Test'], { cwd: mainRoot, env: gitEnv });
    execFileSync('git', ['add', '.'], { cwd: mainRoot, env: gitEnv });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: mainRoot, env: gitEnv });

    mkdirSync(join(mainRoot, 'workbench', 'node_modules'), { recursive: true });
    mkdirSync(join(mainRoot, 'apps', 'desktop', 'node_modules'), { recursive: true });
    mkdirSync(join(mainRoot, '.venv', 'bin'), { recursive: true });
    mkdirSync(join(mainRoot, '.build', 'dsh-runtime', 'node_modules'), { recursive: true });

    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt-test', wtRoot, 'main'], {
      cwd: mainRoot,
      env: gitEnv,
    });

    const res = bootstrapWorktreeDeps({ worktreeRoot: wtRoot, mainRoot });
    assert.equal(res.isWorktree, true);
    const byPath = Object.fromEntries(res.actions.map((a) => [a.path, a.status]));
    assert.deepEqual(byPath, {
      'workbench/node_modules': 'linked',
      'apps/desktop/node_modules': 'linked',
      '.venv': 'linked',
      '.build/dsh-runtime': 'linked',
      '.build/runtime/forma': 'missing-in-main',
    });

    const porcelain = execFileSync('git', ['status', '--porcelain'], {
      cwd: wtRoot,
      env: gitEnv,
      encoding: 'utf8',
    });
    assert.equal(porcelain, '');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('treats missing .build/runtime/forma in main worktree as non-fatal and detects forma-standalone.json mismatch', () => {
  const base = mkdtempSync(join(tmpdir(), 'phytory-wt-forma-'));
  try {
    const mainRoot = join(base, 'main');
    const wtRoot = join(base, 'wt');
    mkdirSync(join(mainRoot, 'packaging', 'forma-runtime'), { recursive: true });
    mkdirSync(join(wtRoot, 'packaging', 'forma-runtime'), { recursive: true });
    writeFileSync(join(mainRoot, 'packaging', 'forma-runtime', 'forma-standalone.json'), '{"version":"0.4.6"}\n');
    writeFileSync(join(wtRoot, 'packaging', 'forma-runtime', 'forma-standalone.json'), '{"version":"0.4.7"}\n');

    // Absent in main -> missing-in-main (non-fatal)
    const absent = bootstrapWorktreeDeps({ worktreeRoot: wtRoot, mainRoot });
    assert.equal(
      absent.actions.find((a) => a.path === '.build/runtime/forma')?.status,
      'missing-in-main',
    );

    // Present in main but manifest differs -> lockfile-mismatch
    mkdirSync(join(mainRoot, '.build', 'runtime', 'forma'), { recursive: true });
    const mismatch = bootstrapWorktreeDeps({ worktreeRoot: wtRoot, mainRoot });
    assert.equal(
      mismatch.actions.find((a) => a.path === '.build/runtime/forma')?.status,
      'lockfile-mismatch',
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
