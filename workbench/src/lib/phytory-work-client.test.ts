import assert from 'node:assert/strict';
import test from 'node:test';
import { createInMemoryHostEnvironmentPort } from './host-environment-port.ts';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import { createInMemoryMaterialsHost } from './materials/host.ts';
import {
  PhytoryApiError,
  openPhytoryWorkspaceFile,
  updatePhytoryWorkItem,
} from './phytory-work-client.ts';

test('openPhytoryWorkspaceFile prefers desktop bridge workspace.openPath over MaterialsHost and HTTP fallback', async () => {
  const desktopCalls: unknown[] = [];
  const transport = createMemoryHostJsonTransport(() => {
    throw new Error('HTTP transport should not be called');
  });
  const host = createInMemoryMaterialsHost({
    workspaces: [{ workspaceId: 'ws-1', files: { '.phytory/work/specs/01-spec.md': '# Spec' } }],
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      workspace: {
        openPath: async (payload) => {
          desktopCalls.push(payload);
          return { ok: true, path: '/workspace/demo/.phytory/work/specs/01-spec.md' };
        },
      },
    },
  });

  const result = await openPhytoryWorkspaceFile('ws-1', '.phytory/work/specs/01-spec.md', {
    workspaceRoot: '/workspace/demo',
    host,
    transport,
    env,
  });

  assert.equal(desktopCalls.length, 1);
  assert.deepEqual(desktopCalls[0], {
    workspaceId: 'ws-1',
    relativePath: '.phytory/work/specs/01-spec.md',
    workspaceRoot: '/workspace/demo',
  });
  assert.equal(host.calls.openWorkspacePath, 0);
  assert.equal(transport.requests.length, 0);
  assert.deepEqual(result, {
    ok: true,
    relativePath: '.phytory/work/specs/01-spec.md',
    absolutePath: '/workspace/demo/.phytory/work/specs/01-spec.md',
    opened: true,
    via: 'desktop',
  });
});

test('openPhytoryWorkspaceFile falls back to MaterialsHost.openWorkspacePath when desktop bridge is absent', async () => {
  const transport = createMemoryHostJsonTransport(() => {
    throw new Error('HTTP transport should not be called');
  });
  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-1',
      path: '/workspace/demo',
      files: { '.phytory/wiki/index.md': '# Index' },
    }],
  });
  const env = createInMemoryHostEnvironmentPort({ desktop: null });

  const result = await openPhytoryWorkspaceFile('ws-1', '.phytory/wiki/index.md', {
    host,
    transport,
    env,
  });

  assert.equal(host.calls.openWorkspacePath, 1);
  assert.equal(transport.requests.length, 0);
  assert.deepEqual(result, {
    ok: true,
    relativePath: '.phytory/wiki/index.md',
    absolutePath: '/workspace/demo/.phytory/wiki/index.md',
    opened: true,
    via: 'desktop',
  });
});

test('openPhytoryWorkspaceFile falls back to POST /thoughtdag/api/phytory/open-file via injected transport when no bridge is present', async () => {
  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory/open-file': {
      body: {
        ok: true,
        relativePath: '.phytory/work/triage/01-bug.md',
        absolutePath: '/workspace/demo/.phytory/work/triage/01-bug.md',
        opened: true,
      },
    },
  });
  const env = createInMemoryHostEnvironmentPort({ desktop: null });

  const result = await openPhytoryWorkspaceFile('ws-1', '.phytory/work/triage/01-bug.md', {
    transport,
    env,
  });

  assert.equal(transport.requests.length, 1);
  assert.equal(transport.requests[0].pathname, '/thoughtdag/api/phytory/open-file');
  assert.equal(transport.requests[0].method, 'POST');
  assert.deepEqual(transport.requests[0].body, {
    workspaceId: 'ws-1',
    relativePath: '.phytory/work/triage/01-bug.md',
  });
  assert.deepEqual(result, {
    ok: true,
    relativePath: '.phytory/work/triage/01-bug.md',
    absolutePath: '/workspace/demo/.phytory/work/triage/01-bug.md',
    opened: true,
    via: 'host',
  });
});

test('updatePhytoryWorkItem throws unified HostApiError (aliased as PhytoryApiError) preserving ETAG_CONFLICT details', async () => {
  const transport = createMemoryHostJsonTransport({
    'PATCH /thoughtdag/api/phytory/work-items/wi-1': {
      status: 409,
      body: {
        error: '磁盘文件已被外部修改',
        code: 'ETAG_CONFLICT',
        diskEtag: 'etag-2',
      },
    },
  });

  await assert.rejects(
    () => updatePhytoryWorkItem('ws-1', 'wi-1', { title: 'Updated', expectedEtag: 'etag-1' }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.ok(error instanceof PhytoryApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'ETAG_CONFLICT');
      assert.equal(error.details?.diskEtag, 'etag-2');
      return true;
    },
  );
});
