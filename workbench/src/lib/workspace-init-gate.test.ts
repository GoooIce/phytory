import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSharedCanvasesHandler } from '../../dsh/shared-canvases.mjs';

test('createCanvas always assigns concrete dsh workspace (via target, active, default, first, or initializeDefault) without prompts or __unbound__ (#295)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-init-gate-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const file = join(root, 'store.json');
  const handler = createSharedCanvasesHandler({ file });
  const path = 'http://local/api/workbench/canvases';

  const globals = ['window', 'document', 'localStorage', 'fetch'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  t.after(() => {
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const storageEntries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => storageEntries.get(key) ?? null,
    setItem: (key: string, value: string) => { storageEntries.set(key, value); },
    removeItem: (key: string) => { storageEntries.delete(key); },
    key: (index: number) => [...storageEntries.keys()][index] ?? null,
    get length() { return storageEntries.size; },
  };

  let hostWorkspaces: Array<{ workspaceId: string; title: string; path?: string; sessionIds: string[] }> = [];
  let hostDefaultWorkspaceId: string | null = null;
  let hostPhase: 'ready' | 'loading' = 'ready';
  let hasResearchMaterials = true;
  let initializeDefaultCalls = 0;
  let nextInitializeDefault: { workspaceId: string; title: string; path?: string; sessionIds: string[] } | null = null;
  const workspaceListeners = new Set<() => void>();
  const emitWorkspaceChange = () => {
    for (const listener of [...workspaceListeners]) {
      listener();
    }
  };

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      location: { hash: '', origin: 'http://local' },
      history: { state: null },
      get __dshThoughtDagHost() {
        if (!hasResearchMaterials) return {};
        return {
          researchMaterials: {
            getWorkspacesState: () => ({
              phase: hostPhase,
              items: hostWorkspaces,
              defaultWorkspaceId: hostPhase === 'ready' ? hostDefaultWorkspaceId : null,
            }),
            getDefaultWorkspaceId: () => (hostPhase === 'ready' ? hostDefaultWorkspaceId : null),
            initializeDefault: async () => {
              initializeDefaultCalls += 1;
              if (!nextInitializeDefault) return null;
              const created = nextInitializeDefault;
              hostDefaultWorkspaceId = created.workspaceId;
              if (!hostWorkspaces.some((item) => item.workspaceId === created.workspaceId)) {
                hostWorkspaces = [created, ...hostWorkspaces];
              }
              emitWorkspaceChange();
              return created;
            },
            listWorkspaces: () => hostWorkspaces,
            subscribeWorkspaces: (listener: () => void) => {
              workspaceListeners.add(listener);
              return () => {
                workspaceListeners.delete(listener);
              };
            },
          },
        };
      },
    },
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/workbench/canvases')) {
        return handler(new Request(path, init));
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const { hydrateWorkbench, useWorkbench } = await import('../store.ts');
  const {
    UNBOUND_WORKSPACE_SENTINEL,
    isExplicitlyUnboundCanvasWorkspace,
    rememberCanvasWorkspace,
    resetWorkspaceOnboardingCache,
    resolveCanvasWorkspaceBinding,
  } = await import('./canvas-workspace-selection.ts');

  t.after(() => {
    resetWorkspaceOnboardingCache();
    useWorkbench.setState({
      workspaceInitPrompt: null,
      phytoryWorkspaceId: null,
      sidebarWorkspaceFilter: '',
      sessionModeWorkspaceId: null,
      recordPresentation: false,
      readOnly: false,
    });
  });

  await hydrateWorkbench();

  // 1. Valid dsh default workspace exists -> assigns & persists concrete default workspace, no prompt
  hostWorkspaces = [{ workspaceId: 'ws-default', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] }];
  hostDefaultWorkspaceId = 'ws-default';
  hostPhase = 'ready';
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null, sidebarWorkspaceFilter: '', recordPresentation: false, readOnly: false });

  const inheritedCanvasId = await useWorkbench.getState().createCanvas('继承默认画布');
  assert.ok(inheritedCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-default');
  assert.equal(resolveCanvasWorkspaceBinding(inheritedCanvasId, [], []).workspaceId, 'ws-default');
  assert.equal(isExplicitlyUnboundCanvasWorkspace(inheritedCanvasId), false);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  // 2. No dsh defaultWorkspaceId but a workspace exists -> assigns concrete first registered workspace (never __unbound__)
  hostWorkspaces = [{ workspaceId: 'ws-remaining', title: '剩余工作区', sessionIds: [] }];
  hostDefaultWorkspaceId = null;
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null, sidebarWorkspaceFilter: '' });

  const fallbackCanvasId = await useWorkbench.getState().createCanvas('回退具体工作区画布');
  assert.ok(fallbackCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-remaining');
  assert.equal(resolveCanvasWorkspaceBinding(fallbackCanvasId, [], []).workspaceId, 'ws-remaining');
  assert.equal(isExplicitlyUnboundCanvasWorkspace(fallbackCanvasId), false);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  // 3. Explicit empty / __unbound__ option still assigns concrete workspace (never creates new __unbound__ canvas)
  const noUnboundCanvasId = await useWorkbench.getState().createCanvas('禁止新建未绑定画布', {
    workspaceId: UNBOUND_WORKSPACE_SENTINEL,
  });
  assert.ok(noUnboundCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-remaining');
  assert.equal(resolveCanvasWorkspaceBinding(noUnboundCanvasId, [], []).workspaceId, 'ws-remaining');
  assert.equal(isExplicitlyUnboundCanvasWorkspace(noUnboundCanvasId), false);

  // 4. Empty workspace list -> invokes dsh initializeDefault and assigns default-workspace without custom onboarding prompt
  hostWorkspaces = [];
  hostDefaultWorkspaceId = null;
  initializeDefaultCalls = 0;
  nextInitializeDefault = {
    workspaceId: 'ws-init-default',
    title: 'default-workspace',
    path: '/Users/demo/Documents/deepseek-harness/default-workspace',
    sessionIds: [],
  };
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null, sidebarWorkspaceFilter: '' });

  const initializedCanvasId = await useWorkbench.getState().createCanvas('首启自动默认工作区画布');
  assert.ok(initializedCanvasId);
  assert.equal(initializeDefaultCalls, 1);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-init-default');
  assert.equal(resolveCanvasWorkspaceBinding(initializedCanvasId, [], []).workspaceId, 'ws-init-default');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(storageEntries.has('phytory.default-workspace.v1'), false);
  assert.equal(storageEntries.has('phytory.workspace-onboarding-dismissed.v1'), false);

  // 5. Never prompt in presentation mode or when host researchMaterials bridge is absent
  useWorkbench.setState({ workspaceInitPrompt: null, recordPresentation: true });
  const presentationCanvasId = await useWorkbench.getState().createCanvas('演示画布');
  assert.ok(presentationCanvasId);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  hasResearchMaterials = false;
  useWorkbench.setState({ workspaceInitPrompt: null, recordPresentation: false, phytoryWorkspaceId: null, sidebarWorkspaceFilter: '' });
  const headlessCanvasId = await useWorkbench.getState().createCanvas('无宿主桥接画布');
  assert.ok(headlessCanvasId);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  // 6. hostMaterials still 'loading' when createCanvas runs -> assigns concrete workspace once 'ready' fires
  hasResearchMaterials = true;
  hostPhase = 'loading';
  hostWorkspaces = [];
  hostDefaultWorkspaceId = null;
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null, sidebarWorkspaceFilter: '', recordPresentation: false, readOnly: false });

  const lateInheritCanvasId = await useWorkbench.getState().createCanvas('延迟继承默认画布');
  assert.ok(lateInheritCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, null);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(workspaceListeners.size, 1);

  hostWorkspaces = [{ workspaceId: 'ws-late', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] }];
  hostDefaultWorkspaceId = 'ws-late';
  hostPhase = 'ready';
  emitWorkspaceChange();
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-late');
  assert.equal(resolveCanvasWorkspaceBinding(lateInheritCanvasId, [], []).workspaceId, 'ws-late');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(workspaceListeners.size, 0, 'subscription must clean up after ready');

  // 7. 'loading' -> user switches away to a legacy __unbound__ project before 'ready' -> unsubscribes without mutating it
  hostPhase = 'loading';
  hostWorkspaces = [];
  hostDefaultWorkspaceId = null;
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null, sidebarWorkspaceFilter: '' });

  const abandonedCanvasId = await useWorkbench.getState().createCanvas('切走前新建画布');
  assert.ok(abandonedCanvasId);
  assert.equal(workspaceListeners.size, 1);

  rememberCanvasWorkspace(inheritedCanvasId, '');
  const switchedBack = await useWorkbench.getState().switchProject(inheritedCanvasId);
  assert.equal(switchedBack, true);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, null);

  hostWorkspaces = [{ workspaceId: 'ws-other', title: '其他工作区', sessionIds: [] }];
  hostDefaultWorkspaceId = 'ws-other';
  hostPhase = 'ready';
  emitWorkspaceChange();
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, null, 'legacy __unbound__ canvas must stay ungrouped');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(workspaceListeners.size, 0);
});

test('hydrateWorkbench adopts dsh native defaultWorkspaceId / initializeDefault without reading or writing legacy workspace-onboarding (#295)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-hydrate-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const file = join(root, 'store.json');
  const handler = createSharedCanvasesHandler({ file });
  const path = 'http://local/api/workbench/canvases';

  const globals = ['window', 'document', 'localStorage', 'fetch'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  t.after(() => {
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const storageEntries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => storageEntries.get(key) ?? null,
    setItem: (key: string, value: string) => { storageEntries.set(key, value); },
    removeItem: (key: string) => { storageEntries.delete(key); },
    key: (index: number) => [...storageEntries.keys()][index] ?? null,
    get length() { return storageEntries.size; },
  };

  let hostWorkspaces: Array<{ workspaceId: string; title: string; path?: string; sessionIds: string[] }> = [
    { workspaceId: 'ws-startup', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] },
  ];
  let hostDefaultWorkspaceId: string | null = 'ws-startup';
  let hostPhase: 'ready' | 'loading' = 'ready';
  let initCalls = 0;
  let nextInitWorkspace: { workspaceId: string; title: string; path?: string; sessionIds: string[] } | null = null;
  const onboardingRequests: string[] = [];
  const workspaceListeners = new Set<() => void>();
  const emitWorkspaceChange = () => {
    for (const listener of [...workspaceListeners]) listener();
  };

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      location: { hash: '', origin: 'http://local' },
      history: { state: null },
      __dshThoughtDagHost: {
        researchMaterials: {
          getWorkspacesState: () => ({
            phase: hostPhase,
            items: hostWorkspaces,
            defaultWorkspaceId: hostPhase === 'ready' ? hostDefaultWorkspaceId : null,
          }),
          getDefaultWorkspaceId: () => (hostPhase === 'ready' ? hostDefaultWorkspaceId : null),
          initializeDefault: async () => {
            initCalls += 1;
            if (!nextInitWorkspace) return null;
            hostDefaultWorkspaceId = nextInitWorkspace.workspaceId;
            hostWorkspaces = [nextInitWorkspace];
            emitWorkspaceChange();
            return nextInitWorkspace;
          },
          listWorkspaces: () => hostWorkspaces,
          subscribeWorkspaces: (listener: () => void) => {
            workspaceListeners.add(listener);
            return () => { workspaceListeners.delete(listener); };
          },
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/workbench/canvases')) {
        return handler(new Request(path, init));
      }
      if (url.includes('/workspace-onboarding')) {
        onboardingRequests.push(`${init?.method ?? 'GET'} ${url}`);
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const { hydrateWorkbench, resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { resetWorkspaceOnboardingCache } = await import('./canvas-workspace-selection.ts');

  t.after(() => {
    resetWorkspaceOnboardingCache();
    resetWorkbenchStore();
  });

  // 1. Ready host workspaces with dsh defaultWorkspaceId (even with stale localStorage key) -> adopts dsh default, zero /workspace-onboarding requests
  storageEntries.set('phytory.default-workspace.v1', 'ws-stale-legacy');
  resetWorkspaceOnboardingCache();
  resetWorkbenchStore();
  await hydrateWorkbench();
  assert.equal(useWorkbench.getState().sidebarWorkspaceFilter, 'ws-startup');
  assert.equal(useWorkbench.getState().sessionModeWorkspaceId, 'ws-startup');
  assert.deepEqual(onboardingRequests, []);
  useWorkbench.getState().enterSessionMode();
  assert.equal(useWorkbench.getState().route, 'session');
  assert.equal(useWorkbench.getState().sessionModeWorkspaceId, 'ws-startup');

  // 2. Empty ready host workspace list -> invokes dsh initializeDefault and lands in default-workspace without custom onboarding modal
  hostWorkspaces = [];
  hostDefaultWorkspaceId = null;
  initCalls = 0;
  nextInitWorkspace = { workspaceId: 'ws-created-default', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] };
  storageEntries.clear();
  resetWorkspaceOnboardingCache();
  resetWorkbenchStore();
  await hydrateWorkbench();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(initCalls, 1);
  assert.equal(useWorkbench.getState().sidebarWorkspaceFilter, 'ws-created-default');
  assert.equal(useWorkbench.getState().sessionModeWorkspaceId, 'ws-created-default');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(storageEntries.has('phytory.default-workspace.v1'), false);
  assert.equal(storageEntries.has('phytory.workspace-onboarding-dismissed.v1'), false);

  // 3. Loading workspaces -> adopts dsh defaultWorkspaceId when ready
  hostPhase = 'loading';
  hostWorkspaces = [];
  hostDefaultWorkspaceId = null;
  nextInitWorkspace = null;
  storageEntries.clear();
  resetWorkspaceOnboardingCache();
  resetWorkbenchStore();
  await hydrateWorkbench();
  assert.equal(useWorkbench.getState().sidebarWorkspaceFilter, '');
  hostWorkspaces = [{ workspaceId: 'ws-late', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] }];
  hostDefaultWorkspaceId = 'ws-late';
  hostPhase = 'ready';
  emitWorkspaceChange();
  assert.equal(useWorkbench.getState().sidebarWorkspaceFilter, 'ws-late');
  assert.equal(useWorkbench.getState().sessionModeWorkspaceId, 'ws-late');
  assert.deepEqual(onboardingRequests, []);
});
