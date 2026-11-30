import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

test('desktop source staging succeeds without an optional config directory and retains runtime assets', async t => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-staging-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repoRoot = join(root, 'source');
  const appStageDir = join(root, 'staged');
  const files = [
    'apps/desktop/src/main.mjs', 'apps/desktop/shell/recovery.html',
    'apps/desktop/node_modules/ws/index.js', 'packages/workbench-protocols/src/desktop-ipc-contract.mjs',
    'workbench/dist/workbench.mjs', 'workbench/assets/icon.png', 'workbench/dsh/index.mjs',
    'vendor/thoughtdag/index.js', 'pipeline/stat_charts.py', '.dsh/skills/skill/SKILL.md',
    'packaging/icons/icon.png', 'apps/desktop/package.json', 'workbench/brand.json', 'workbench/package.json',
  ];
  for (const file of [...files, 'workbench/dsh/example.test.mjs', 'pipeline/__pycache__/stat_charts.pyc']) {
    const path = join(repoRoot, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file);
  }
  const { stageDesktopSources } = await import('./prepare_desktop_app.mjs');
  stageDesktopSources({ repoRoot, appStageDir });
  assert.equal(existsSync(join(appStageDir, 'apps/desktop/config')), false);
  for (const file of files) {
    const stagedFile = file.replace('apps/desktop/node_modules/', 'node_modules/');
    assert.equal(readFileSync(join(appStageDir, stagedFile), 'utf8'), file);
  }
  assert.equal(existsSync(join(appStageDir, 'workbench/dsh/example.test.mjs')), false);
  assert.equal(existsSync(join(appStageDir, 'pipeline/__pycache__')), false);
});
