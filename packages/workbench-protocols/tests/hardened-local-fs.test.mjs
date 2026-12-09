import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_SYMLINK_POLICY,
  HardenedLocalFsError,
  SYMLINK_POLICIES,
  assertNoSymlinkFileTarget,
  atomicWriteFile,
  atomicWriteJsonFile,
  createSerialPathLock,
  isFilesystemRootPath,
  isValidSymlinkPolicy,
  normalizeConfinedSegments,
  readConfinedFile,
  resolveConfinedPath,
} from '../src/hardened-local-fs.mjs';

test('symlink policy constants default to reject-all and reject unknown policies', () => {
  assert.equal(SYMLINK_POLICIES.REJECT_ALL, 'reject-all');
  assert.equal(SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS, 'allow-contained-symlinks');
  assert.equal(DEFAULT_SYMLINK_POLICY, 'reject-all');
  assert.equal(isValidSymlinkPolicy('reject-all'), true);
  assert.equal(isValidSymlinkPolicy('allow-contained-symlinks'), true);
  assert.equal(isValidSymlinkPolicy('allow-all'), false);
  assert.equal(isValidSymlinkPolicy(''), false);
  assert.equal(isValidSymlinkPolicy(null), false);
  assert.equal(isFilesystemRootPath('/'), true);
  assert.equal(isFilesystemRootPath('/tmp'), false);
});

test('normalizeConfinedSegments accepts clean relative paths and rejects traversal, separators, and control chars', () => {
  const okStr = normalizeConfinedSegments('nested/file.txt');
  assert.equal(okStr.ok, true);
  assert.deepEqual(okStr.segments, ['nested', 'file.txt']);
  assert.equal(okStr.normalizedPath, 'nested/file.txt');

  const okArr = normalizeConfinedSegments(['a', 'b.json']);
  assert.equal(okArr.ok, true);
  assert.deepEqual(okArr.segments, ['a', 'b.json']);

  const okLead = normalizeConfinedSegments('/assets/index.html', { allowLeadingSlash: true });
  assert.equal(okLead.ok, true);
  assert.deepEqual(okLead.segments, ['assets', 'index.html']);

  for (const bad of ['', '../x', 'a/../b', 'a/./b', 'a\\b', 'C:\\foo', 'bad\0file', 'bad\nfile', ['a/b'], ['..']]) {
    const res = normalizeConfinedSegments(bad);
    assert.equal(res.ok, false, `Expected failure for ${JSON.stringify(bad)}`);
  }
});

test('resolveConfinedPath enforces mandatory reject-all default against root symlinks, intermediate symlinks, target symlinks, and filesystem roots', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'hlfs-resolve-reject-'));
  t.after(() => rm(base, { recursive: true, force: true }));

  const rootDir = join(base, 'workspace');
  const outsideDir = join(base, 'outside');
  const symlinkRoot = join(base, 'symlink-workspace');
  await mkdir(join(rootDir, 'sub', 'deep'), { recursive: true });
  await mkdir(outsideDir, { recursive: true });

  await writeFile(join(rootDir, 'sub', 'deep', 'ok.txt'), 'ok', 'utf8');
  await writeFile(join(outsideDir, 'secret.txt'), 'secret', 'utf8');
  await symlink(rootDir, symlinkRoot);
  await symlink(join(rootDir, 'sub', 'deep', 'ok.txt'), join(rootDir, 'sub', 'contained-link.txt'));
  await symlink(join(rootDir, 'sub', 'deep'), join(rootDir, 'contained-dir'));
  await symlink(join(outsideDir, 'secret.txt'), join(rootDir, 'sub', 'escape-link.txt'));
  await symlink(outsideDir, join(rootDir, 'escape-dir'));

  // Valid regular file with default policy (implicit reject-all)
  const okRes = await resolveConfinedPath({ rootDir, relativePath: 'sub/deep/ok.txt' });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.targetReal, await realpath(join(rootDir, 'sub', 'deep', 'ok.txt')));
  assert.equal(okRes.rootReal, await realpath(rootDir));

  // Invalid policy fails closed
  const badPol = await resolveConfinedPath({ rootDir, relativePath: 'sub/deep/ok.txt', symlinkPolicy: 'follow' });
  assert.equal(badPol.ok, false);
  assert.equal(badPol.status, 400);
  assert.equal(badPol.reason, 'invalid_policy');

  // Filesystem root rejected
  for (const badRoot of ['/', '', 'relative/dir', `${rootDir}\0`]) {
    const res = await resolveConfinedPath({ rootDir: badRoot, relativePath: 'ok.txt' });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(res.reason, 'unsafe_root');
  }

  // Symlinked rootDir rejected under reject-all
  const symRoot = await resolveConfinedPath({ rootDir: symlinkRoot, relativePath: 'sub/deep/ok.txt' });
  assert.equal(symRoot.ok, false);
  assert.equal(symRoot.status, 403);
  assert.equal(symRoot.reason, 'unsafe_root');

  // Even contained symlinks (leaf and intermediate) rejected under reject-all
  const containedLeaf = await resolveConfinedPath({ rootDir, relativePath: 'sub/contained-link.txt' });
  assert.equal(containedLeaf.ok, false);
  assert.equal(containedLeaf.status, 403);
  assert.equal(containedLeaf.reason, 'symlink');

  const containedDir = await resolveConfinedPath({ rootDir, relativePath: 'contained-dir/ok.txt' });
  assert.equal(containedDir.ok, false);
  assert.equal(containedDir.status, 403);
  assert.equal(containedDir.reason, 'symlink');

  // Escaping symlinks rejected
  const escLeaf = await resolveConfinedPath({ rootDir, relativePath: 'sub/escape-link.txt' });
  assert.equal(escLeaf.ok, false);
  assert.equal(escLeaf.status, 403);
  assert.equal(escLeaf.reason, 'symlink');

  const escDir = await resolveConfinedPath({ rootDir, relativePath: 'escape-dir/secret.txt' });
  assert.equal(escDir.ok, false);
  assert.equal(escDir.status, 403);
  assert.equal(escDir.reason, 'symlink');

  // Non-file target when expect='file'
  const dirAsFile = await resolveConfinedPath({ rootDir, relativePath: 'sub/deep' });
  assert.equal(dirAsFile.ok, false);
  assert.equal(dirAsFile.status, 403);
  assert.equal(dirAsFile.reason, 'not_file');

  // allowMissing with reject-all supports non-existent target while still rejecting existing symlinks
  const missingOk = await resolveConfinedPath({
    rootDir,
    segments: ['sub', 'future', 'new.md'],
    expect: 'file',
    allowMissing: true,
  });
  assert.equal(missingOk.ok, true);
  assert.equal(missingOk.exists, false);
  assert.equal(missingOk.targetPath, join(await realpath(rootDir), 'sub', 'future', 'new.md'));

  const missingThroughSym = await resolveConfinedPath({
    rootDir,
    segments: ['escape-dir', 'future.md'],
    expect: 'file',
    allowMissing: true,
  });
  assert.equal(missingThroughSym.ok, false);
  assert.equal(missingThroughSym.status, 403);
  assert.equal(missingThroughSym.reason, 'symlink');
});

test('resolveConfinedPath explicit opt-in allow-contained-symlinks permits strictly contained links and rejects escapes, root mounts, and optional final symlinks', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'hlfs-resolve-contained-'));
  t.after(() => rm(base, { recursive: true, force: true }));

  const rootDir = join(base, 'workspace');
  const outsideDir = join(base, 'outside');
  await mkdir(join(rootDir, 'data', 'raw'), { recursive: true });
  await mkdir(outsideDir, { recursive: true });

  const realCsv = join(rootDir, 'data', 'raw', 'table.csv');
  await writeFile(realCsv, 'a,b\n1,2\n', 'utf8');
  await writeFile(join(outsideDir, 'secret.csv'), 'x,y\n', 'utf8');

  await symlink(realCsv, join(rootDir, 'data', 'alias.csv'));
  await symlink(join(rootDir, 'data', 'raw'), join(rootDir, 'raw-link'));
  await symlink(join(outsideDir, 'secret.csv'), join(rootDir, 'data', 'escape.csv'));
  await symlink(outsideDir, join(rootDir, 'outside-link'));
  await symlink(join(rootDir, 'data', 'does-not-exist.csv'), join(rootDir, 'data', 'dangling.csv'));

  const expectedReal = await realpath(realCsv);

  // Contained target symlink permitted under explicit opt-in
  const okLeaf = await resolveConfinedPath({
    rootDir,
    relativePath: 'data/alias.csv',
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
  });
  assert.equal(okLeaf.ok, true);
  assert.equal(okLeaf.targetReal, expectedReal);

  // Contained intermediate directory symlink permitted
  const okParent = await resolveConfinedPath({
    rootDir,
    relativePath: 'raw-link/table.csv',
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
  });
  assert.equal(okParent.ok, true);
  assert.equal(okParent.targetReal, expectedReal);

  // rejectFinalSymlink: true rejects final symlink while still allowing contained intermediate dir symlink
  const rejectedFinal = await resolveConfinedPath({
    rootDir,
    relativePath: 'data/alias.csv',
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
    rejectFinalSymlink: true,
    expect: 'any',
  });
  assert.equal(rejectedFinal.ok, false);
  assert.equal(rejectedFinal.status, 403);
  assert.equal(rejectedFinal.reason, 'symlink');

  const okIntermediateWithRejectFinal = await resolveConfinedPath({
    rootDir,
    relativePath: 'raw-link/table.csv',
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
    rejectFinalSymlink: true,
    expect: 'any',
  });
  assert.equal(okIntermediateWithRejectFinal.ok, true);
  assert.equal(okIntermediateWithRejectFinal.targetReal, expectedReal);

  // Escaping leaf, escaping parent, dangling symlink, and filesystem root all rejected
  for (const rel of ['data/escape.csv', 'outside-link/secret.csv', 'data/dangling.csv']) {
    const res = await resolveConfinedPath({
      rootDir,
      relativePath: rel,
      symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
    });
    assert.equal(res.ok, false, `Expected rejection for ${rel}`);
    assert.equal(res.status, 403);
  }

  const fsRoot = await resolveConfinedPath({
    rootDir: '/',
    relativePath: 'etc/hosts',
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
  });
  assert.equal(fsRoot.ok, false);
  assert.equal(fsRoot.status, 403);
  assert.equal(fsRoot.reason, 'unsafe_root');

  // allowMissing is forbidden under allow-contained-symlinks (writes must use reject-all)
  const badWriteOpt = await resolveConfinedPath({
    rootDir,
    relativePath: 'data/new.csv',
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
    allowMissing: true,
  });
  assert.equal(badWriteOpt.ok, false);
  assert.equal(badWriteOpt.status, 400);
  assert.equal(badWriteOpt.reason, 'invalid_policy');
});

test('readConfinedFile enforces maxBytes ceiling, headOnly, encoding, AbortSignal, and explicit symlink policies', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'hlfs-read-'));
  t.after(() => rm(base, { recursive: true, force: true }));

  const rootDir = join(base, 'assets');
  await mkdir(join(rootDir, 'docs'), { recursive: true });
  const payload = Buffer.from('hello confined world', 'utf8');
  await writeFile(join(rootDir, 'docs', 'note.txt'), payload);
  await writeFile(join(rootDir, 'docs', 'big.bin'), Buffer.alloc(2048, 0x42));
  await symlink(join(rootDir, 'docs', 'note.txt'), join(rootDir, 'docs', 'alias.txt'));

  // Default reject-all GET & HEAD
  const got = await readConfinedFile({ rootDir, segments: ['docs', 'note.txt'], maxBytes: 1024 });
  assert.equal(got.ok, true);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, payload);
  assert.equal(got.byteLength, payload.length);

  const head = await readConfinedFile({ rootDir, segments: ['docs', 'note.txt'], maxBytes: 1024, headOnly: true });
  assert.equal(head.ok, true);
  assert.equal(head.body, null);
  assert.equal(head.byteLength, payload.length);

  // UTF-8 encoding option
  const utf8 = await readConfinedFile({ rootDir, relativePath: 'docs/note.txt', encoding: 'utf8' });
  assert.equal(utf8.ok, true);
  assert.equal(utf8.body, 'hello confined world');

  // Byte cap exceeded -> 413
  const big = await readConfinedFile({ rootDir, relativePath: 'docs/big.bin', maxBytes: 1024 });
  assert.equal(big.ok, false);
  assert.equal(big.status, 413);
  assert.equal(big.reason, 'too_large');

  // Contained symlink rejected by default, allowed with explicit allow-contained-symlinks
  const deniedAlias = await readConfinedFile({ rootDir, relativePath: 'docs/alias.txt' });
  assert.equal(deniedAlias.ok, false);
  assert.equal(deniedAlias.status, 403);
  assert.equal(deniedAlias.reason, 'symlink');

  const allowedAlias = await readConfinedFile({
    rootDir,
    relativePath: 'docs/alias.txt',
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
    encoding: 'utf8',
  });
  assert.equal(allowedAlias.ok, true);
  assert.equal(allowedAlias.body, 'hello confined world');

  // AbortSignal fails closed
  const controller = new AbortController();
  controller.abort(new Error('cancelled-by-test'));
  await assert.rejects(
    () => readConfinedFile({ rootDir, relativePath: 'docs/note.txt', signal: controller.signal }),
    /cancelled-by-test/,
  );
});

test('createSerialPathLock serializes same-key actions in FIFO order, recovers from errors, and cleans up settled keys', async () => {
  const lock = createSerialPathLock();
  const order = [];

  const first = lock.withLock('key-a', async () => {
    order.push('a1-start');
    await new Promise((r) => setTimeout(r, 15));
    order.push('a1-end');
    return 'one';
  });
  const failing = lock.withLock('key-a', async () => {
    order.push('a2-fail');
    throw new Error('boom');
  });
  const third = lock.withLock('key-a', async () => {
    order.push('a3-start');
    return 'three';
  });
  const parallelOther = lock.withLock('key-b', async () => {
    order.push('b1');
    return 'other';
  });

  assert.equal(lock.activeCount, 2);
  assert.equal(await first, 'one');
  await assert.rejects(() => failing, /boom/);
  assert.equal(await third, 'three');
  assert.equal(await parallelOther, 'other');
  assert.equal(lock.activeCount, 0);
  assert.deepEqual(
    order.filter((x) => x.startsWith('a')),
    ['a1-start', 'a1-end', 'a2-fail', 'a3-start'],
  );

  // Path-normalized lock serializes equivalent paths
  const pathLock = createSerialPathLock({ normalizeAsPath: true });
  const pathOrder = [];
  await Promise.all([
    pathLock.withLock('/tmp/demo/../demo/a.json', async () => {
      pathOrder.push('p1-start');
      await new Promise((r) => setTimeout(r, 10));
      pathOrder.push('p1-end');
    }),
    pathLock.withLock('/tmp/demo/a.json', async () => {
      pathOrder.push('p2');
    }),
  ]);
  assert.deepEqual(pathOrder, ['p1-start', 'p1-end', 'p2']);
  assert.equal(pathLock.activeCount, 0);
});

test('atomicWriteFile and atomicWriteJsonFile enforce umask-proof permissions for both 0o600 and 0o644', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'hlfs-umask-'));
  t.after(() => rm(base, { recursive: true, force: true }));

  const secretPath = join(base, 'vault', 'secrets.json');
  const workspaceRoot = join(base, 'ws');
  await mkdir(workspaceRoot, { recursive: true });

  const prevUmask = process.platform === 'win32' ? null : process.umask(0o000);
  try {
    await atomicWriteJsonFile({
      filePath: secretPath,
      value: { ok: true },
      mode: 0o600,
      dirMode: 0o700,
      syncDir: true,
    });
    assert.deepEqual(JSON.parse(await readFile(secretPath, 'utf8')), { ok: true });
    if (process.platform !== 'win32') {
      assert.equal((await stat(secretPath)).mode & 0o777, 0o600, '0o600 must resist permissive umask 0o000');
    }

    if (process.platform !== 'win32') {
      process.umask(0o077);
    }
    const mdTarget = await atomicWriteFile({
      rootDir: workspaceRoot,
      segments: ['.phytory', 'work', '01-note.md'],
      content: '# Note\n',
      mode: 0o644,
      dirMode: 0o755,
      syncDir: true,
    });
    assert.equal(await readFile(mdTarget, 'utf8'), '# Note\n');
    if (process.platform !== 'win32') {
      assert.equal((await stat(mdTarget)).mode & 0o777, 0o644, '0o644 must resist restrictive umask 0o077');
    }
  } finally {
    if (prevUmask !== null) process.umask(prevUmask);
  }
});

test('atomicWriteFile and assertNoSymlinkFileTarget reject symlink targets, symlink parents, confined symlinks, and pre-rename TOCTOU swaps with temp cleanup', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'hlfs-atomic-toctou-'));
  t.after(() => rm(base, { recursive: true, force: true }));

  const victim = join(base, 'victim.txt');
  const outsideDir = join(base, 'outside');
  await mkdir(outsideDir, { recursive: true });
  await writeFile(victim, 'UNTOUCHED', 'utf8');

  // 1. Pre-existing symlink target
  const linkTarget = join(base, 'link-target.json');
  await symlink(victim, linkTarget);
  await assert.rejects(
    () => atomicWriteFile({ filePath: linkTarget, content: 'pwn' }),
    (err) => err instanceof HardenedLocalFsError && err.code === 'ERR_SYMLINK_REJECTED',
  );
  assert.equal(await readFile(victim, 'utf8'), 'UNTOUCHED');

  // 2. Pre-existing symlink immediate parent and ancestor when nested dir missing
  const linkParent = join(base, 'link-parent');
  await symlink(outsideDir, linkParent);
  await assert.rejects(
    () => atomicWriteFile({ filePath: join(linkParent, 'secrets.enc'), content: 'pwn' }),
    (err) => err instanceof HardenedLocalFsError && err.code === 'ERR_SYMLINK_REJECTED' && err.reason === 'symlink_parent',
  );
  await assert.rejects(
    () => atomicWriteFile({ filePath: join(linkParent, 'new-sub', 'secrets.enc'), content: 'pwn' }),
    (err) => err instanceof HardenedLocalFsError && err.code === 'ERR_SYMLINK_REJECTED' && err.reason === 'symlink_parent',
  );
  assert.equal(existsSync(join(outsideDir, 'secrets.enc')), false);

  // 3. Confined write rejects even contained symlinks inside rootDir
  const confinedRoot = join(base, 'confined');
  await mkdir(join(confinedRoot, 'real-sub'), { recursive: true });
  await writeFile(join(confinedRoot, 'real-sub', 'real.md'), 'ORIGINAL', 'utf8');
  await symlink(join(confinedRoot, 'real-sub'), join(confinedRoot, 'alias-sub'));
  await assert.rejects(
    () => atomicWriteFile({ rootDir: confinedRoot, segments: ['alias-sub', 'real.md'], content: 'overwritten' }),
    (err) => err instanceof HardenedLocalFsError && err.code === 'ERR_SYMLINK_REJECTED',
  );
  assert.equal(await readFile(join(confinedRoot, 'real-sub', 'real.md'), 'utf8'), 'ORIGINAL');

  // 4. Pre-rename TOCTOU target symlink swap cleans up temp file and preserves victim
  const toctouDir = join(base, 'toctou-target');
  const toctouTarget = join(toctouDir, 'state.json');
  let capturedTmp = null;
  await assert.rejects(
    () => atomicWriteFile({
      filePath: toctouTarget,
      content: '{"race":1}\n',
      async beforeRename({ target, temporary }) {
        capturedTmp = temporary;
        assert.equal(existsSync(temporary), true);
        await symlink(victim, target);
      },
    }),
    (err) => err instanceof HardenedLocalFsError && err.code === 'ERR_SYMLINK_REJECTED',
  );
  assert.ok(capturedTmp);
  assert.equal(existsSync(capturedTmp), false, 'temp file must be unlinked on TOCTOU abort');
  assert.equal(await readFile(victim, 'utf8'), 'UNTOUCHED');
  assert.deepEqual((await readdir(toctouDir)).filter((n) => n.endsWith('.tmp')), []);

  // 5. Pre-rename TOCTOU parent directory swap rejected before rename
  const swapParent = join(base, 'swap-parent');
  const movedAside = join(base, 'swap-parent-orig');
  const swapTarget = join(swapParent, 'data.json');
  await assert.rejects(
    () => atomicWriteFile({
      filePath: swapTarget,
      content: '{"race":2}\n',
      async beforeRename() {
        await rename(swapParent, movedAside);
        await symlink(outsideDir, swapParent);
      },
    }),
    (err) => err instanceof HardenedLocalFsError && err.code === 'ERR_SYMLINK_REJECTED',
  );
  assert.equal(existsSync(join(outsideDir, 'data.json')), false);

  // 6. Malformed inputs and filesystem root fail closed
  await assert.rejects(
    () => assertNoSymlinkFileTarget({ filePath: '/' }),
    (err) => err instanceof HardenedLocalFsError && err.code === 'ERR_UNSAFE_ROOT',
  );
  await assert.rejects(
    () => atomicWriteFile({ filePath: join(base, 'bad-mode.txt'), content: 'x', mode: -1 }),
    TypeError,
  );
});
