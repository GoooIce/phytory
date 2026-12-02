import assert from 'node:assert/strict';
import test from 'node:test';
import { createInMemoryMaterialsHost } from './materials/host.ts';
import { openPhytoryWorkspaceFile } from './phytory-work-client.ts';

test('openPhytoryWorkspaceFile prefers window.phytoryDesktop.workspace.openPath over MaterialsHost and HTTP fallback', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const desktopCalls: unknown[] = [];
  const fetchCalls: unknown[] = [];
  const host = createInMemoryMaterialsHost({
    workspaces: [{ workspaceId: 'ws-1', files: { '.phytory/work/specs/01-spec.md': '# Spec' } }],
  });

  try {
    globalThis.fetch = (async (...args: unknown[]) => {
      fetchCalls.push(args);
      throw new Error('fetch should not be called');
    }) as unknown as typeof fetch;

    Object.defineProperty(globalThis, 'window', {
      value: {
        phytoryDesktop: {
          workspace: {
            openPath: async (payload: unknown) => {
              desktopCalls.push(payload);
              return { ok: true, path: '/workspace/demo/.phytory/work/specs/01-spec.md' };
            },
          },
        },
      },
      configurable: true,
      writable: true,
    });

    const result = await openPhytoryWorkspaceFile('ws-1', '.phytory/work/specs/01-spec.md', {
      workspaceRoot: '/workspace/demo',
      host,
    });

    assert.equal(desktopCalls.length, 1);
    assert.deepEqual(desktopCalls[0], {
      workspaceId: 'ws-1',
      relativePath: '.phytory/work/specs/01-spec.md',
      workspaceRoot: '/workspace/demo',
    });
    assert.equal(host.calls.openWorkspacePath, 0);
    assert.equal(fetchCalls.length, 0);
    assert.deepEqual(result, {
      ok: true,
      relativePath: '.phytory/work/specs/01-spec.md',
      absolutePath: '/workspace/demo/.phytory/work/specs/01-spec.md',
      opened: true,
      via: 'desktop',
    });
  } finally {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
  }
});

test('openPhytoryWorkspaceFile falls back to MaterialsHost.openWorkspacePath when desktop bridge is absent', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const fetchCalls: unknown[] = [];
  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-1',
      path: '/workspace/demo',
      files: { '.phytory/wiki/index.md': '# Index' },
    }],
  });

  try {
    globalThis.fetch = (async (...args: unknown[]) => {
      fetchCalls.push(args);
      throw new Error('fetch should not be called');
    }) as unknown as typeof fetch;

    Object.defineProperty(globalThis, 'window', {
      value: {},
      configurable: true,
      writable: true,
    });

    const result = await openPhytoryWorkspaceFile('ws-1', '.phytory/wiki/index.md', { host });

    assert.equal(host.calls.openWorkspacePath, 1);
    assert.equal(fetchCalls.length, 0);
    assert.deepEqual(result, {
      ok: true,
      relativePath: '.phytory/wiki/index.md',
      absolutePath: '/workspace/demo/.phytory/wiki/index.md',
      opened: true,
      via: 'desktop',
    });
  } finally {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
  }
});

test('openPhytoryWorkspaceFile falls back to POST /thoughtdag/api/phytory/open-file when no bridge is present', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const fetchCalls: Array<[unknown, unknown]> = [];

  try {
    globalThis.fetch = (async (url: unknown, init: unknown) => {
      fetchCalls.push([url, init]);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          relativePath: '.phytory/work/triage/01-bug.md',
          absolutePath: '/workspace/demo/.phytory/work/triage/01-bug.md',
          opened: true,
        }),
      };
    }) as unknown as typeof fetch;

    Object.defineProperty(globalThis, 'window', {
      value: {},
      configurable: true,
      writable: true,
    });

    const result = await openPhytoryWorkspaceFile('ws-1', '.phytory/work/triage/01-bug.md');

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0][0], '/thoughtdag/api/phytory/open-file');
    assert.deepEqual(result, {
      ok: true,
      relativePath: '.phytory/work/triage/01-bug.md',
      absolutePath: '/workspace/demo/.phytory/work/triage/01-bug.md',
      opened: true,
      via: 'host',
    });
  } finally {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
  }
});
