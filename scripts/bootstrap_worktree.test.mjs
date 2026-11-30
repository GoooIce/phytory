import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { bootstrapWorktreeDeps } from './bootstrap_worktree.mjs';

test('symlinks matching dependency directories from main worktree and skips mismatched lockfiles', () => {
  const base = mkdtempSync(join(tmpdir(), 'phytory-wt-bootstrap-'));
  try {
    const mainRoot = join(base, 'main');
    const wtRoot = join(base, 'wt');
    mkdirSync(join(mainRoot, 'workbench', 'node_modules'), { recursive: true });
    mkdirSync(join(mainRoot, 'apps', 'desktop', 'node_modules'), { recursive: true });
    mkdirSync(join(mainRoot, '.venv', 'bin'), { recursive: true });
    writeFileSync(join(mainRoot, 'workbench', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(mainRoot, 'apps', 'desktop', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(mainRoot, 'requirements.txt'), 'pytest==8.0.0\n');

    mkdirSync(join(wtRoot, 'workbench'), { recursive: true });
    mkdirSync(join(wtRoot, 'apps', 'desktop'), { recursive: true });
    writeFileSync(join(wtRoot, 'workbench', 'package-lock.json'), '{"lock":1}\n');
    writeFileSync(join(wtRoot, 'apps', 'desktop', 'package-lock.json'), '{"lock":2}\n');
    writeFileSync(join(wtRoot, 'requirements.txt'), 'pytest==8.0.0\n');

    const res = bootstrapWorktreeDeps({ worktreeRoot: wtRoot, mainRoot });
    assert.equal(res.isWorktree, true);
    const byPath = Object.fromEntries(res.actions.map((a) => [a.path, a.status]));
    assert.deepEqual(byPath, {
      'workbench/node_modules': 'linked',
      'apps/desktop/node_modules': 'lockfile-mismatch',
      '.venv': 'linked',
    });
    assert.equal(lstatSync(join(wtRoot, 'workbench', 'node_modules')).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(wtRoot, 'workbench', 'node_modules')), join(mainRoot, 'workbench', 'node_modules'));

    // Second run is idempotent
    const res2 = bootstrapWorktreeDeps({ worktreeRoot: wtRoot, mainRoot });
    const byPath2 = Object.fromEntries(res2.actions.map((a) => [a.path, a.status]));
    assert.deepEqual(byPath2, {
      'workbench/node_modules': 'present',
      'apps/desktop/node_modules': 'lockfile-mismatch',
      '.venv': 'present',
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
