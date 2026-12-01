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

const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const origFetch = globalThis.fetch;

afterEach(() => {
  resetWorkspaceOnboardingCache();
  if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
  if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
  else Reflect.deleteProperty(globalThis, 'document');
  globalThis.fetch = origFetch;
});

test('rememberCanvasWorkspace writes phytory.canvas-workspace.v1 and ignores retired genieyumi keys', () => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });

  store.set('genieyumi.canvas-workspace.v1:proj-legacy', 'ws-legacy');
  assert.equal(inheritedCanvasWorkspace('proj-legacy', [], []), undefined);

  rememberCanvasWorkspace('proj-new', 'ws-new');
  assert.equal(store.get('phytory.canvas-workspace.v1:proj-new'), 'ws-new');
  assert.equal(inheritedCanvasWorkspace('proj-new', [], []), 'ws-new');

  rememberCanvasWorkspace('proj-new', '');
  assert.equal(store.get('phytory.canvas-workspace.v1:proj-new'), UNBOUND_WORKSPACE_SENTINEL);
  assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-new'), true);
  assert.equal(inheritedCanvasWorkspace('proj-new', [], []), undefined);
});

test('hydrateCanvasWorkspaceBindingsFromHost hydrates and rememberCanvasWorkspace syncs via host API', async () => {
  const store = new Map<string, string>();
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {} });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
  }) as typeof fetch;

  const hydrated = await hydrateCanvasWorkspaceBindingsFromHost();
  assert.deepEqual(hydrated, { 'proj-1': 'ws-host-1' });
  assert.equal(inheritedCanvasWorkspace('proj-1', [], []), 'ws-host-1');

  rememberCanvasWorkspace('proj-2', 'ws-host-2');
  await new Promise((resolve) => setTimeout(resolve, 0));
  const putReq = requests.find((r) => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/workspace-bindings');
  assert.ok(putReq);
  assert.deepEqual((putReq.body as { bindings: Record<string, string> }).bindings['proj-2'], 'ws-host-2');
});

test('default workspace onboarding persists, inherits on unbound canvases, and gracefully falls back when removed', async () => {
  const store = new Map<string, string>();
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {} });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
  }) as typeof fetch;

  const hydrated = await hydrateWorkspaceOnboardingFromHost();
  assert.deepEqual(hydrated, { defaultWorkspaceId: 'ws-def', onboardingDismissed: true });
  assert.equal(getDefaultWorkspaceId(), 'ws-def');
  assert.equal(isWorkspaceOnboardingDismissed(), true);

  // Unbound canvas inherits defaultWorkspaceId, explicit canvas binding overrides it
  assert.equal(inheritedCanvasWorkspace('proj-unbound', [], []), 'ws-def');
  rememberCanvasWorkspace('proj-explicit', 'ws-other');
  assert.equal(inheritedCanvasWorkspace('proj-explicit', [], []), 'ws-other');

  // Resolution fallback when saved default was deleted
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
  assert.ok(requests.some(r => r.method === 'PUT' && r.url === '/thoughtdag/api/workbench/state/workspace-onboarding'));
});

test('explicit canvas unbind persists sentinel across host hydration and never falls back to defaultWorkspaceId', async () => {
  const store = new Map<string, string>();
  const hostBindings: Record<string, string> = {};
  const dispatched: Array<{ type: string; detail: unknown }> = [];

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {} });
  const origDispatch = globalThis.dispatchEvent;
  globalThis.dispatchEvent = ((event: Event) => {
    dispatched.push({ type: event.type, detail: (event as CustomEvent).detail });
    return true;
  }) as typeof globalThis.dispatchEvent;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
  }) as typeof fetch;

  try {
    await setDefaultWorkspaceId('ws-default');

    // Never-explicitly-bound canvas inherits defaultWorkspaceId.
    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-fresh'), false);
    assert.equal(inheritedCanvasWorkspace('proj-fresh', [], []), 'ws-default');
    assert.deepEqual(resolveCanvasWorkspaceBinding('proj-fresh', [], []), {
      workspaceId: 'ws-default',
      source: 'default',
      explicitlyUnbound: false,
    });

    // Explicitly unbinding a canvas persists sentinel locally and on host.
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
    assert.deepEqual(dispatched.at(-1), {
      type: 'wb-workspace-bound',
      detail: { projectId: 'proj-unbound-explicit', workspaceId: '' },
    });

    // Simulate reload: clear localStorage, hydrate from host, and confirm unbind still wins over defaultWorkspaceId.
    store.clear();
    resetWorkspaceOnboardingCache();
    await setDefaultWorkspaceId('ws-default');
    const hydrated = await hydrateCanvasWorkspaceBindingsFromHost();
    assert.equal(hydrated['proj-unbound-explicit'], UNBOUND_WORKSPACE_SENTINEL);
    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-unbound-explicit'), true);
    assert.equal(inheritedCanvasWorkspace('proj-unbound-explicit', [], []), undefined);
    assert.equal(inheritedCanvasWorkspace('proj-fresh', [], []), 'ws-default');

    // Re-binding replaces the sentinel cleanly.
    rememberCanvasWorkspace('proj-unbound-explicit', 'ws-rebound');
    assert.equal(isExplicitlyUnboundCanvasWorkspace('proj-unbound-explicit'), false);
    assert.equal(inheritedCanvasWorkspace('proj-unbound-explicit', [], []), 'ws-rebound');
    assert.deepEqual(resolveCanvasWorkspaceBinding('proj-unbound-explicit', [], []), {
      workspaceId: 'ws-rebound',
      source: 'canvas',
      explicitlyUnbound: false,
    });
  } finally {
    globalThis.dispatchEvent = origDispatch;
  }
});
