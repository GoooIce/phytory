import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { registerWorkspaceOpenIpcHandler } from '../src/workspace-open-ipc.mjs';
import { loadPreloadBridge } from './test-helpers.mjs';

test('desktop workspace openPath IPC enforces workspace root scoping, realpath containment, and parent-symlink checks', async () => {
  const base = await mkdtemp(join(tmpdir(), 'phytory-desktop-open-'));
  try {
    const workspaceRoot = join(base, 'workspace-a');
    const outsideDir = join(base, 'outside-secret');
    await mkdir(join(workspaceRoot, 'notes'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const insideFile = join(workspaceRoot, 'notes', 'plan.md');
    const outsideFile = join(outsideDir, 'secret.txt');
    await writeFile(insideFile, '# Plan\n', 'utf8');
    await writeFile(outsideFile, 'TOP_SECRET\n', 'utf8');

    // Direct symlink inside workspace pointing outside
    const directSymlink = join(workspaceRoot, 'notes', 'escape-link.md');
    await symlink(outsideFile, directSymlink);

    // Parent directory symlink inside workspace pointing outside
    const parentSymlinkDir = join(workspaceRoot, 'linked-outside');
    await symlink(outsideDir, parentSymlinkDir);

    // Contained symlinks inside workspace pointing to another in-workspace file/dir (still rejected under reject-all)
    const containedFileSymlink = join(workspaceRoot, 'notes', 'contained-link.md');
    await symlink(insideFile, containedFileSymlink);
    const containedDirSymlink = join(workspaceRoot, 'notes-alias');
    await symlink(join(workspaceRoot, 'notes'), containedDirSymlink);

    // Symlinked workspace root pointing to the valid workspace directory (must also be rejected)
    const symlinkedWorkspaceRoot = join(base, 'workspace-a-link');
    await symlink(workspaceRoot, symlinkedWorkspaceRoot);

    const handlers = new Map();
    const openedPaths = [];
    const fakeIpcMain = {
      handle(channel, fn) {
        handlers.set(channel, fn);
      },
    };

    registerWorkspaceOpenIpcHandler({
      ipcMain: fakeIpcMain,
      isAllowedSender: (event) => event?.allowed === true,
      openPath: async (target) => {
        openedPaths.push(target);
        return '';
      },
      resolveWorkspaceRootById: async (workspaceId) => (workspaceId === 'ws-a' ? workspaceRoot : null),
      getRegisteredWorkspaceRoots: async () => [workspaceRoot],
    });

    const openHandler = handlers.get(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_OPEN_PATH);
    assert.ok(openHandler, 'WORKSPACE_OPEN_PATH handler must be registered');

    // 1. Reject unauthorized sender
    await assert.rejects(
      () => openHandler({ allowed: false }, { workspaceRoot, relativePath: 'notes/plan.md' }),
      /Unauthorized/i,
    );

    // 2. Reject bare string path outside registered workspace or without workspaceRoot
    const bareOutside = await openHandler({ allowed: true }, outsideFile);
    assert.equal(bareOutside.ok, false);
    assert.equal(openedPaths.length, 0);

    // 3. Reject filesystem root as workspaceRoot
    const rootAttempt = await openHandler({ allowed: true }, { workspaceRoot: '/', targetPath: outsideFile });
    assert.equal(rootAttempt.ok, false);
    assert.equal(openedPaths.length, 0);

    // 4. Reject unregistered workspaceRoot when registered roots exist
    const unregisteredRoot = await openHandler(
      { allowed: true },
      { workspaceRoot: outsideDir, relativePath: 'secret.txt' },
    );
    assert.equal(unregisteredRoot.ok, false);
    assert.equal(openedPaths.length, 0);

    // 5. Reject path traversal escaping workspaceRoot
    const traversal = await openHandler(
      { allowed: true },
      { workspaceRoot, relativePath: '../outside-secret/secret.txt' },
    );
    assert.equal(traversal.ok, false);
    assert.equal(openedPaths.length, 0);

    // 6. Reject absolute targetPath outside workspaceRoot
    const outsideTarget = await openHandler(
      { allowed: true },
      { workspaceRoot, targetPath: outsideFile },
    );
    assert.equal(outsideTarget.ok, false);
    assert.equal(openedPaths.length, 0);

    // 7. Reject direct symlink target
    const symlinkTarget = await openHandler(
      { allowed: true },
      { workspaceRoot, relativePath: 'notes/escape-link.md' },
    );
    assert.equal(symlinkTarget.ok, false);
    assert.equal(openedPaths.length, 0);

    // 8. Reject file accessed through parent directory symlink escaping workspaceRoot
    const parentEscape = await openHandler(
      { allowed: true },
      { workspaceRoot, relativePath: 'linked-outside/secret.txt' },
    );
    assert.equal(parentEscape.ok, false);
    assert.equal(openedPaths.length, 0);

    const parentEscapeAbs = await openHandler(
      { allowed: true },
      { workspaceRoot, targetPath: join(parentSymlinkDir, 'secret.txt') },
    );
    assert.equal(parentEscapeAbs.ok, false);
    assert.equal(openedPaths.length, 0);

    // 8b. Reject in-workspace contained symlinks (both direct and parent dir) under strict reject-all policy
    const containedDirect = await openHandler(
      { allowed: true },
      { workspaceRoot, relativePath: 'notes/contained-link.md' },
    );
    assert.equal(containedDirect.ok, false);
    assert.equal(openedPaths.length, 0);

    const containedParent = await openHandler(
      { allowed: true },
      { workspaceRoot, relativePath: 'notes-alias/plan.md' },
    );
    assert.equal(containedParent.ok, false);
    assert.equal(openedPaths.length, 0);

    // 8c. Reject symlinked workspaceRoot under strict reject-all policy
    const linkedRootAttempt = await openHandler(
      { allowed: true },
      { workspaceRoot: symlinkedWorkspaceRoot, relativePath: 'notes/plan.md' },
    );
    assert.equal(linkedRootAttempt.ok, false);
    assert.equal(openedPaths.length, 0);

    // 9. Allow valid relativePath via workspaceRoot
    const validByRoot = await openHandler(
      { allowed: true },
      { workspaceRoot, relativePath: 'notes/plan.md' },
    );
    const expectedReal = await realpath(insideFile);
    assert.equal(validByRoot.ok, true);
    assert.equal(validByRoot.path, expectedReal);
    assert.deepEqual(openedPaths, [expectedReal]);

    // 10. Allow valid relativePath via workspaceId lookup
    const validById = await openHandler(
      { allowed: true },
      { workspaceId: 'ws-a', relativePath: 'notes/plan.md' },
    );
    assert.equal(validById.ok, true);
    assert.equal(validById.path, expectedReal);
    assert.equal(openedPaths.length, 2);

    // 11. Allow opening disk-backed imported copies inside .phytory/runtime/imports/
    await mkdir(join(workspaceRoot, '.phytory', 'runtime', 'imports'), { recursive: true });
    const importedFile = join(workspaceRoot, '.phytory', 'runtime', 'imports', 'report-abcdef123456.pdf');
    await writeFile(importedFile, '%PDF-1.4\n', 'utf8');
    const openImported = await openHandler(
      { allowed: true },
      { workspaceId: 'ws-a', relativePath: '.phytory/runtime/imports/report-abcdef123456.pdf' },
    );
    assert.equal(openImported.ok, true);
    assert.equal(openImported.path, await realpath(importedFile));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('desktop WORKSPACE_RESOLVE_DROPPED_PATH IPC classifies in-workspace files/dirs for zero-copy downgrade and rejects escapes', async () => {
  const base = await mkdtemp(join(tmpdir(), 'phytory-desktop-drop-'));
  try {
    const workspaceRoot = join(base, 'workspace-a');
    const outsideDir = join(base, 'outside-drop');
    await mkdir(join(workspaceRoot, 'data', 'nested'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const insideFile = join(workspaceRoot, 'data', 'nested', 'counts.csv');
    const outsideFile = join(outsideDir, 'external.pdf');
    await writeFile(insideFile, 'a,b\n1,2\n', 'utf8');
    await writeFile(outsideFile, '%PDF-1.7\n', 'utf8');
    await symlink(outsideFile, join(workspaceRoot, 'data', 'escape-file.pdf'));
    await symlink(outsideDir, join(workspaceRoot, 'linked-out'));

    const handlers = new Map();
    const fakeIpcMain = {
      handle(channel, fn) {
        handlers.set(channel, fn);
      },
    };

    registerWorkspaceOpenIpcHandler({
      ipcMain: fakeIpcMain,
      isAllowedSender: (event) => event?.allowed === true,
      openPath: async () => '',
      resolveWorkspaceRootById: async (workspaceId) => (workspaceId === 'ws-a' ? workspaceRoot : null),
      getRegisteredWorkspaceRoots: async () => [workspaceRoot],
    });

    const resolveHandler = handlers.get(DESKTOP_PRELOAD_CHANNELS.WORKSPACE_RESOLVE_DROPPED_PATH);
    assert.ok(resolveHandler, 'WORKSPACE_RESOLVE_DROPPED_PATH handler must be registered');

    // 1. Unauthorized sender rejected
    await assert.rejects(
      () => resolveHandler({ allowed: false }, { workspaceId: 'ws-a', targetPath: insideFile }),
      /Unauthorized/i,
    );

    // 2. File inside bound workspace -> zero-copy workspace relativePath
    const insideFileRes = await resolveHandler({ allowed: true }, { workspaceId: 'ws-a', targetPath: insideFile });
    assert.equal(insideFileRes.ok, true);
    assert.equal(insideFileRes.insideWorkspace, true);
    assert.equal(insideFileRes.relativePath, 'data/nested/counts.csv');
    assert.equal(insideFileRes.kind, 'file');
    assert.equal(insideFileRes.size, Buffer.byteLength('a,b\n1,2\n', 'utf8'));

    // 3. Directory inside bound workspace -> zero-copy workspace folder relativePath
    const insideDirRes = await resolveHandler(
      { allowed: true },
      { workspaceId: 'ws-a', targetPath: join(workspaceRoot, 'data') },
    );
    assert.equal(insideDirRes.ok, true);
    assert.equal(insideDirRes.insideWorkspace, true);
    assert.equal(insideDirRes.relativePath, 'data');
    assert.equal(insideDirRes.kind, 'directory');

    // 4. File outside bound workspace -> insideWorkspace: false (no host path leak)
    const outsideRes = await resolveHandler({ allowed: true }, { workspaceId: 'ws-a', targetPath: outsideFile });
    assert.equal(outsideRes.ok, true);
    assert.equal(outsideRes.insideWorkspace, false);
    assert.equal(outsideRes.relativePath, undefined);

    // 5. Direct or parent escaping symlink -> insideWorkspace: false
    const directSymRes = await resolveHandler(
      { allowed: true },
      { workspaceId: 'ws-a', targetPath: join(workspaceRoot, 'data', 'escape-file.pdf') },
    );
    assert.equal(directSymRes.insideWorkspace, false);

    const parentSymRes = await resolveHandler(
      { allowed: true },
      { workspaceId: 'ws-a', targetPath: join(workspaceRoot, 'linked-out', 'external.pdf') },
    );
    assert.equal(parentSymRes.insideWorkspace, false);

    // 6. Control chars or workspace root itself -> insideWorkspace: false
    const ctrlRes = await resolveHandler(
      { allowed: true },
      { workspaceId: 'ws-a', targetPath: `${insideFile}\u0000` },
    );
    assert.equal(ctrlRes.insideWorkspace, false);

    const rootSelfRes = await resolveHandler(
      { allowed: true },
      { workspaceId: 'ws-a', targetPath: workspaceRoot },
    );
    assert.equal(rootSelfRes.insideWorkspace, false);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('preload workspace.resolveDroppedPath uses webUtils.getPathForFile and delegates to scoped Main IPC', async () => {
  const fakeFile = { name: 'counts.csv' };
  const { bridge, calls } = await loadPreloadBridge({
    webUtils: {
      getPathForFile(file) {
        assert.equal(file, fakeFile);
        return '/tmp/ws/data/counts.csv';
      },
    },
    invoke: async () => ({
      ok: true,
      insideWorkspace: true,
      relativePath: 'data/counts.csv',
      kind: 'file',
      size: 12,
    }),
  });

  assert.equal(typeof bridge.workspace.resolveDroppedPath, 'function');
  const res = await bridge.workspace.resolveDroppedPath(fakeFile, { workspaceId: 'ws-a' });
  assert.deepEqual(res, { ok: true, insideWorkspace: true, relativePath: 'data/counts.csv', kind: 'file', size: 12 });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{
    channel: DESKTOP_PRELOAD_CHANNELS.WORKSPACE_RESOLVE_DROPPED_PATH,
    args: [{ targetPath: '/tmp/ws/data/counts.csv', workspaceId: 'ws-a' }],
  }]);

  // Non-file input degrades cleanly without invoking IPC
  const invalid = await bridge.workspace.resolveDroppedPath(null, { workspaceId: 'ws-a' });
  assert.equal(invalid.insideWorkspace, false);
  assert.equal(calls.length, 1);
});
