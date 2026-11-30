import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { shouldCopyDesktopAsset } from './prepare_desktop_app.mjs';

test('desktop asset copies retain source assets but exclude Python caches and loose bytecode', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const root of ['workbench/dsh', '.dsh/skills', 'pipeline']) {
    const source = join(dir, 'source', root);
    const destination = join(dir, 'staged', root);
    const assets = ['runtime.py', 'runtime.mjs', 'SKILL.md'];
    for (const name of [...assets, 'runtime.pyc', '__pycache__/runtime.cpython-313.pyc', '__pycache__/metadata.json']) {
      const path = join(source, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'fixture');
    }

    cpSync(source, destination, { recursive: true, filter: shouldCopyDesktopAsset });

    assert.deepEqual(readdirSync(destination).sort(), assets.sort(), root);
  }
  assert.equal(shouldCopyDesktopAsset('C:\\app\\workbench\\dsh\\__pycache__'), false);
  assert.equal(shouldCopyDesktopAsset('C:\\app\\.dsh\\skills\\runtime.pyc'), false);
  assert.equal(shouldCopyDesktopAsset('C:\\app\\pipeline\\runtime.py'), true);
});
