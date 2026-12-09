import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import {
  UNBOUND_WORKSPACE_SENTINEL,
  ensureWorkspaceDirectory,
  fetchDefaultWorkspaceDirectory,
  getDefaultWorkspaceId,
  hydrateCanvasWorkspaceBindingsFromHost,
  hydrateWorkspaceOnboardingFromHost,
  inheritedCanvasWorkspace,
  isExplicitlyUnboundCanvasWorkspace,
  isWorkspaceOnboardingDismissed,
  rememberCanvasWorkspace,
  resetWorkspaceOnboardingCache,
  resolveAvailableDefaultWorkspaceId,
  resolveCanvasWorkspaceBinding,
  setDefaultWorkspaceId,
  setWorkspaceOnboardingDismissed,
} from './canvas-workspace-selection.ts';
import {
  createInMemoryHostEnvironmentPort,
  withHostEnvironmentPort,
  withHostEnvironmentPortAsync,
  type WorkspaceBoundEventDetail,
} from './host-environment-port.ts';

afterEach(() => {
  resetWorkspaceOnboardingCache();
});

test('rememberCanvasWorkspace writes phytory.canvas-workspace.v1 and ignores retired genieyumi keys', () => {
  const env = createInMemoryHostEnvironmentPort({
    storage: { 'genieyumi.canvas-workspace.v1:proj-legacy': 'ws-legacy' },
  });

  withHostEnvironmentPort(env, () => {
    assert.equal(inheritedCanvasWorkspace('proj-legacy', [], []), undefined);

    rememberCanvasWorkspace('proj-new', 'ws-new');
    assert.equal(env.storageMap.get('phytory.canvas-workspace.v1:proj-new'), 'ws-new');
    assert.equal(inheritedCanvasWorkspace('proj-new', [], []), 'ws-new');

    rememberCanvasWorkspace('proj-new', '');
    assert.equal(env.storageMap.get('phytory.canvas-workspace.v1:proj-new'), UNBOUND_WORKSPACE_SENTINEL);
    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-new'), true);
    assert.equal(inheritedCanvasWorkspace('proj-new', [], []), undefined);
  });
});

test('hydrateCanvasWorkspaceBindingsFromHost hydrates and rememberCanvasWorkspace syncs via host API', async () => {
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const env = createInMemoryHostEnvironmentPort({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({
        method,
        url,
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (url === '/thoughtdag/api/workbench/state/workspace-bindings' && method === 'GET') {
        return Response.json({ bindings: { 'proj-1': 'ws-host-1' } });
      }
      if (url === '/thoughtdag/api/workbench/state/workspace-bindings' && method === 'PUT') {
        return Response.json({ ok: true });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch,
  });

  await withHostEnvironmentPortAsync(env, async () => {
    const hydrated = await hydrateCanvasWorkspaceBindingsFromHost();
    assert.deepEqual(hydrated, { 'proj-1': 'ws-host-1' });
    assert.equal(inheritedCanvasWorkspace('proj-1', [], []), 'ws-host-1');

    rememberCanvasWorkspace('proj-2', 'ws-host-2');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const putReq = requests.find((r) => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/workspace-bindings');
    assert.ok(putReq);
    assert.deepEqual((putReq.body as { bindings: Record<string, string> }).bindings['proj-2'], 'ws-host-2');
  });
});

test('default workspace onboarding persists, inherits on unbound canvases, and gracefully falls back when removed', async () => {
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const env = createInMemoryHostEnvironmentPort({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({
        method,
        url,
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (url === '/thoughtdag/api/workbench/state/workspace-onboarding' && method === 'GET') {
        return Response.json({ schemaVersion: 1, defaultWorkspaceId: 'ws-def', onboardingDismissed: true });
      }
      if (url === '/thoughtdag/api/workbench/state/workspace-onboarding' && method === 'PUT') {
        return Response.json(JSON.parse(String(init?.body ?? '{}')));
      }
      if (url === '/thoughtdag/api/workbench/state/workspace-directory' && method === 'GET') {
        return Response.json({
          schemaVersion: 1,
          defaultParentDir: '/Users/demo/Phytory',
          defaultName: 'default',
          suggestedPath: '/Users/demo/Phytory/default',
          separator: '/',
        });
      }
      if (url === '/thoughtdag/api/workbench/state/workspace-directory' && method === 'POST') {
        return Response.json({ ok: true, path: '/Users/demo/Phytory/default', existed: false, name: 'default' }, { status: 201 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch,
  });

  await withHostEnvironmentPortAsync(env, async () => {
    const hydrated = await hydrateWorkspaceOnboardingFromHost();
    assert.deepEqual(hydrated, { defaultWorkspaceId: 'ws-def', onboardingDismissed: true });
    assert.equal(getDefaultWorkspaceId(), 'ws-def');
    assert.equal(isWorkspaceOnboardingDismissed(), true);

    assert.equal(inheritedCanvasWorkspace('proj-unbound', [], []), 'ws-def');
    rememberCanvasWorkspace('proj-explicit', 'ws-other');
    assert.equal(inheritedCanvasWorkspace('proj-explicit', [], []), 'ws-other');

    assert.deepEqual(resolveAvailableDefaultWorkspaceId([{ workspaceId: 'ws-def' }]), {
      workspaceId: 'ws-def', fellBack: false, clearedStale: false,
    });
    assert.deepEqual(resolveAvailableDefaultWorkspaceId([{ workspaceId: 'ws-remaining' }]), {
      workspaceId: 'ws-remaining', fellBack: true, clearedStale: false,
    });
    assert.deepEqual(resolveAvailableDefaultWorkspaceId([]), {
      workspaceId: null, fellBack: false, clearedStale: true,
    });

    await setDefaultWorkspaceId('ws-new-default');
    assert.equal(getDefaultWorkspaceId(), 'ws-new-default');
    await setWorkspaceOnboardingDismissed(false);
    assert.equal(isWorkspaceOnboardingDismissed(), false);

    const dir = await fetchDefaultWorkspaceDirectory();
    assert.equal(dir?.suggestedPath, '/Users/demo/Phytory/default');
    const ensured = await ensureWorkspaceDirectory({ parentDir: '/Users/demo/Phytory', name: 'default' });
    assert.equal(ensured.path, '/Users/demo/Phytory/default');
    assert.ok(requests.some((r) => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/workspace-onboarding'));
  });
});

test('explicit canvas unbind persists sentinel across host hydration and emits typed workspaceBound event via Environment Port', async () => {
  const hostBindings: Record<string, string> = {};
  const boundEvents: WorkspaceBoundEventDetail[] = [];

  const env = createInMemoryHostEnvironmentPort({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/thoughtdag/api/workbench/state/workspace-onboarding' && method === 'PUT') {
        return Response.json(JSON.parse(String(init?.body ?? '{}')));
      }
      if (url === '/thoughtdag/api/workbench/state/workspace-bindings' && method === 'PUT') {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { bindings?: Record<string, string> };
        for (const k of Object.keys(hostBindings)) delete hostBindings[k];
        Object.assign(hostBindings, payload.bindings ?? {});
        return Response.json({ ok: true });
      }
      if (url === '/thoughtdag/api/workbench/state/workspace-bindings' && method === 'GET') {
        return Response.json({ schemaVersion: 1, bindings: { ...hostBindings } });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch,
  });

  env.events.onWorkspaceBound((detail) => {
    boundEvents.push(detail);
  });

  await withHostEnvironmentPortAsync(env, async () => {
    await setDefaultWorkspaceId('ws-default');

    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-fresh'), false);
    assert.equal(inheritedCanvasWorkspace('proj-fresh', [], []), 'ws-default');
    assert.deepEqual(resolveCanvasWorkspaceBinding('proj-fresh', [], []), {
      workspaceId: 'ws-default',
      source: 'default',
      explicitlyUnbound: false,
    });

    rememberCanvasWorkspace('proj-unbound-explicit', '');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-unbound-explicit'), true);
    assert.equal(inheritedCanvasWorkspace('proj-unbound-explicit', [], []), undefined);
    assert.deepEqual(resolveCanvasWorkspaceBinding('proj-unbound-explicit', [], []), {
      workspaceId: undefined,
      source: 'explicit-unbound',
      explicitlyUnbound: true,
    });
    assert.equal(hostBindings['proj-unbound-explicit'], UNBOUND_WORKSPACE_SENTINEL);
    assert.deepEqual(boundEvents.at(-1), {
      projectId: 'proj-unbound-explicit',
      workspaceId: '',
    });

    // Simulate reload: clear storage, hydrate from host, confirm unbind still wins
    env.storageMap.clear();
    resetWorkspaceOnboardingCache();
    await setDefaultWorkspaceId('ws-default');
    const hydrated = await hydrateCanvasWorkspaceBindingsFromHost();
    assert.equal(hydrated['proj-unbound-explicit'], UNBOUND_WORKSPACE_SENTINEL);
    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-unbound-explicit'), true);
    assert.equal(inheritedCanvasWorkspace('proj-unbound-explicit', [], []), undefined);
    assert.equal(inheritedCanvasWorkspace('proj-fresh', [], []), 'ws-default');

    // Re-binding replaces the sentinel cleanly
    rememberCanvasWorkspace('proj-unbound-explicit', 'ws-rebound');
    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-unbound-explicit'), false);
    assert.equal(inheritedCanvasWorkspace('proj-unbound-explicit', [], []), 'ws-rebound');
    assert.deepEqual(resolveCanvasWorkspaceBinding('proj-unbound-explicit', [], []), {
      workspaceId: 'ws-rebound',
      source: 'canvas',
      explicitlyUnbound: false,
    });
  });
});
