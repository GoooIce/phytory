import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { registerWorkspaceOpenIpcHandler } from '../src/workspace-open-ipc.mjs';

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
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
