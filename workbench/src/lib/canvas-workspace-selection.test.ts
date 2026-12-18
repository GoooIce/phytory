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
  resolveCreationWorkspaceId,
  setDefaultWorkspaceId,
  setWorkspaceOnboardingDismissed,
} from './canvas-workspace-selection.ts';
import {
  createInMemoryHostEnvironmentPort,
  withHostEnvironmentPort,
  withHostEnvironmentPortAsync,
  type WorkspaceBoundEventDetail,
} from './host-environment-port.ts';

function withMockHostWorkspaces<T>(
  state: {
    phase: 'ready' | 'loading' | 'error' | 'unavailable';
    items: Array<{ workspaceId: string; title?: string; path?: string; sessionIds: string[] }>;
    defaultWorkspaceId?: string | null;
  },
  fn: () => Promise<T> | T,
): Promise<T> | T {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        researchMaterials: {
          listWorkspaces: () => state.items,
          getWorkspacesState: () => state,
          getDefaultWorkspaceId: () => (state.phase === 'ready' ? (state.defaultWorkspaceId ?? null) : null),
          subscribeWorkspaces: () => () => {},
        },
      },
    },
  });
  const restore = () => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else Reflect.deleteProperty(globalThis, 'window');
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<T>).finally === 'function') {
      return (out as Promise<T>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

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

test('dsh native defaultWorkspaceId is sole default truth; stale phytory default/onboarding keys are ignored and never written (#295)', async () => {
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const env = createInMemoryHostEnvironmentPort({
    storage: {
      'phytory.default-workspace.v1': 'ws-stale-local',
      'phytory.workspace-onboarding-dismissed.v1': '0',
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({
        method,
        url,
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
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
    await withMockHostWorkspaces(
      {
        phase: 'ready',
        items: [
          { workspaceId: 'ws-dsh-def', title: 'default-workspace', path: '/Users/demo/Documents/deepseek-harness/default-workspace', sessionIds: [] },
          { workspaceId: 'ws-other', title: 'Other Repo', path: '/Users/demo/other', sessionIds: [] },
        ],
        defaultWorkspaceId: 'ws-dsh-def',
      },
      async () => {
        const hydrated = await hydrateWorkspaceOnboardingFromHost();
        assert.deepEqual(hydrated, { defaultWorkspaceId: 'ws-dsh-def', onboardingDismissed: true });
        assert.equal(getDefaultWorkspaceId(), 'ws-dsh-def');
        assert.equal(isWorkspaceOnboardingDismissed(), true);

        // Compatibility setters never overwrite localStorage or PUT /workspace-onboarding
        await setDefaultWorkspaceId('ws-other');
        await setWorkspaceOnboardingDismissed(false);
        assert.equal(env.storageMap.get('phytory.default-workspace.v1'), 'ws-stale-local');
        assert.equal(env.storageMap.get('phytory.workspace-onboarding-dismissed.v1'), '0');
        assert.equal(getDefaultWorkspaceId(), 'ws-dsh-def');
        assert.equal(isWorkspaceOnboardingDismissed(), true);
        assert.equal(
          requests.some((r) => r.url.includes('/workspace-onboarding')),
          false,
          'must never GET or PUT /workspace-onboarding',
        );

        assert.deepEqual(resolveAvailableDefaultWorkspaceId([{ workspaceId: 'ws-dsh-def' }]), {
          workspaceId: 'ws-dsh-def', fellBack: false, clearedStale: false,
        });
        assert.deepEqual(resolveAvailableDefaultWorkspaceId([{ workspaceId: 'ws-remaining' }]), {
          workspaceId: null, fellBack: false, clearedStale: false,
        });

        // Concrete workspace assignment order for new canvases/sessions
        const items = [
          { workspaceId: 'ws-dsh-def', title: 'default-workspace' },
          { workspaceId: 'ws-other', title: 'Other Repo' },
        ];
        assert.equal(
          resolveCreationWorkspaceId(items, { explicitWorkspaceId: 'ws-other', activeWorkspaceId: 'ws-dsh-def', defaultWorkspaceId: 'ws-dsh-def' }),
          'ws-other',
        );
        assert.equal(
          resolveCreationWorkspaceId(items, { explicitWorkspaceId: UNBOUND_WORKSPACE_SENTINEL, activeWorkspaceId: 'ws-other', defaultWorkspaceId: 'ws-dsh-def' }),
          'ws-other',
        );
        assert.equal(
          resolveCreationWorkspaceId(items, { defaultWorkspaceId: 'ws-dsh-def' }),
          'ws-dsh-def',
        );
        assert.equal(
          resolveCreationWorkspaceId([{ workspaceId: 'ws-only', title: 'Only Repo' }], { defaultWorkspaceId: null }),
          'ws-only',
        );

        const dir = await fetchDefaultWorkspaceDirectory();
        assert.equal(dir?.suggestedPath, '/Users/demo/Phytory/default');
        const ensured = await ensureWorkspaceDirectory({ parentDir: '/Users/demo/Phytory', name: 'default' });
        assert.equal(ensured.path, '/Users/demo/Phytory/default');
      },
    );
  });
});

test('legacy __unbound__ canvases, unbound legacy canvases, and deleted-workspace canvases remain ungrouped without silent rebinding (#295)', async () => {
  const hostBindings: Record<string, string> = {};
  const boundEvents: WorkspaceBoundEventDetail[] = [];

  const env = createInMemoryHostEnvironmentPort({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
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
    await withMockHostWorkspaces(
      {
        phase: 'ready',
        items: [
          { workspaceId: 'ws-default', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] },
          { workspaceId: 'ws-rebound', title: 'Rebound Repo', path: '/tmp/rebound', sessionIds: [] },
        ],
        defaultWorkspaceId: 'ws-default',
      },
      async () => {
        // 1. Legacy canvas with no remembered workspace binding stays ungrouped (not silently rebound to ws-default)
        assert.equal(inheritedCanvasWorkspace('proj-legacy-no-binding', [], []), undefined);
        assert.deepEqual(resolveCanvasWorkspaceBinding('proj-legacy-no-binding', [], []), {
          workspaceId: undefined,
          source: 'none',
          explicitlyUnbound: false,
        });

        // 2. Legacy __unbound__ sentinel stays ungrouped across reload/hydration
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

        // 3. Canvas whose workspace registration was removed from dsh resolves as ungrouped (null / undefined), never silently rebound to ws-default
        rememberCanvasWorkspace('proj-deleted-ws', 'ws-removed-from-dsh');
        assert.equal(inheritedCanvasWorkspace('proj-deleted-ws', [], []), undefined);
        assert.deepEqual(resolveCanvasWorkspaceBinding('proj-deleted-ws', [], []), {
          workspaceId: undefined,
          source: 'none',
          explicitlyUnbound: false,
        });

        // 4. Simulate reload: clear storage, hydrate from host, confirm legacy __unbound__ still stays ungrouped
        env.storageMap.clear();
        resetWorkspaceOnboardingCache();
        const hydrated = await hydrateCanvasWorkspaceBindingsFromHost();
        assert.equal(hydrated['proj-unbound-explicit'], UNBOUND_WORKSPACE_SENTINEL);
        assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-unbound-explicit'), true);
        assert.equal(inheritedCanvasWorkspace('proj-unbound-explicit', [], []), undefined);

        // 5. Explicit re-assignment replaces the sentinel cleanly
        rememberCanvasWorkspace('proj-unbound-explicit', 'ws-rebound');
        assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-unbound-explicit'), false);
        assert.equal(inheritedCanvasWorkspace('proj-unbound-explicit', [], []), 'ws-rebound');
        assert.deepEqual(resolveCanvasWorkspaceBinding('proj-unbound-explicit', [], []), {
          workspaceId: 'ws-rebound',
          source: 'canvas',
          explicitlyUnbound: false,
        });
      },
    );
  });
});
