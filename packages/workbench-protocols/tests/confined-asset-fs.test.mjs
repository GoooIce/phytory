import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfinedRootAsset } from '../src/confined-asset-fs.mjs';

test('readConfinedRootAsset reads valid confined files for GET and HEAD and returns normalized metadata', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'confined-fs-ok-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const assetRoot = join(root, 'assets');
  await mkdir(join(assetRoot, 'models'), { recursive: true });
  const payload = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  await writeFile(join(assetRoot, 'models', 'sample.glb'), payload);

  const getRes = await readConfinedRootAsset({
    rootDir: assetRoot,
    segments: ['models', 'sample.glb'],
    mimeType: 'model/gltf-binary',
    maxBytes: 1024,
  });
  assert.equal(getRes.ok, true);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.mimeType, 'model/gltf-binary');
  assert.equal(getRes.byteLength, payload.length);
  assert.deepEqual(getRes.body, payload);
  assert.ok(getRes.target.endsWith('sample.glb'));

  const headRes = await readConfinedRootAsset({
    rootDir: assetRoot,
    segments: ['models', 'sample.glb'],
    mimeType: 'model/gltf-binary',
    maxBytes: 1024,
    headOnly: true,
  });
  assert.equal(headRes.ok, true);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.body, null);
  assert.equal(headRes.byteLength, payload.length);
});

test('readConfinedRootAsset fails closed on unsafe roots, traversal segments, symlinks, missing files, directories, and oversized payloads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'confined-fs-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const assetRoot = join(root, 'assets');
  const outsideDir = join(root, 'outside');
  const symlinkRoot = join(root, 'symlink-root');
  await mkdir(join(assetRoot, 'nested'), { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(join(outsideDir, 'secret.bin'), Buffer.from('SECRET'));
  await writeFile(join(assetRoot, 'nested', 'big.bin'), Buffer.alloc(2048, 0x41));
  await symlink(outsideDir, symlinkRoot);
  await symlink(join(outsideDir, 'secret.bin'), join(assetRoot, 'nested', 'escape.bin'));
  await symlink(outsideDir, join(assetRoot, 'linkdir'));

  // Malformed / unsafe rootDir inputs
  for (const badRoot of ['', 'relative/path', '/', `${assetRoot}\0`]) {
    const res = await readConfinedRootAsset({ rootDir: badRoot, segments: ['a.bin'] });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
  }

  // Symlink root rejected
  const symRootRes = await readConfinedRootAsset({ rootDir: symlinkRoot, segments: ['secret.bin'] });
  assert.equal(symRootRes.ok, false);
  assert.equal(symRootRes.status, 403);

  // Missing root -> 404
  const missingRootRes = await readConfinedRootAsset({ rootDir: join(root, 'nope'), segments: ['a.bin'] });
  assert.equal(missingRootRes.ok, false);
  assert.equal(missingRootRes.status, 404);

  // Empty segments -> 404; traversal / separator / control segments -> 403
  assert.equal((await readConfinedRootAsset({ rootDir: assetRoot, segments: [] })).status, 404);
  for (const badSeg of ['..', '.', 'a/b', 'a\\b', 'bad\0name']) {
    const res = await readConfinedRootAsset({ rootDir: assetRoot, segments: [badSeg] });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
  }

  // Symlink leaf and symlink parent dir -> 403
  assert.equal((await readConfinedRootAsset({ rootDir: assetRoot, segments: ['nested', 'escape.bin'] })).status, 403);
  assert.equal((await readConfinedRootAsset({ rootDir: assetRoot, segments: ['linkdir', 'secret.bin'] })).status, 403);

  // Directory leaf -> 403; missing leaf -> 404
  assert.equal((await readConfinedRootAsset({ rootDir: assetRoot, segments: ['nested'] })).status, 403);
  assert.equal((await readConfinedRootAsset({ rootDir: assetRoot, segments: ['nested', 'missing.bin'] })).status, 404);

  // Byte cap exceeded -> 413
  const bigRes = await readConfinedRootAsset({
    rootDir: assetRoot,
    segments: ['nested', 'big.bin'],
    maxBytes: 1024,
  });
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.status, 413);
});
