import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSharedCanvasesHandler } from '../../dsh/shared-canvases.mjs';

test('createCanvas auto-inherits valid default workspace, prompts when missing (even if onboarding dismissed), and never double-triggers', async (t) => {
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

  let hostWorkspaces: Array<{ workspaceId: string; title: string; sessionIds: string[] }> = [];
  let hostPhase: 'ready' | 'loading' = 'ready';
  let hasResearchMaterials = true;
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
            getWorkspacesState: () => ({ phase: hostPhase, items: hostWorkspaces }),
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
    getDefaultWorkspaceId,
    resetWorkspaceOnboardingCache,
    setDefaultWorkspaceId,
    setWorkspaceOnboardingDismissed,
  } = await import('./canvas-workspace-selection.ts');

  t.after(() => {
    resetWorkspaceOnboardingCache();
    useWorkbench.setState({
      workspaceInitPrompt: null,
      phytoryWorkspaceId: null,
      presentation: false,
      readOnly: false,
    });
  });

  await hydrateWorkbench();

  // 1. Valid default workspace exists -> auto-inherits, no prompt
  hostWorkspaces = [{ workspaceId: 'ws-default', title: '默认工作区', sessionIds: [] }];
  hostPhase = 'ready';
  await setDefaultWorkspaceId('ws-default');
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null, presentation: false, readOnly: false });

  const inheritedCanvasId = await useWorkbench.getState().createCanvas('继承默认画布');
  assert.ok(inheritedCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-default');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  // 2. Stale default workspace with another available workspace -> falls back cleanly, no prompt
  hostWorkspaces = [{ workspaceId: 'ws-remaining', title: '剩余工作区', sessionIds: [] }];
  await setDefaultWorkspaceId('ws-deleted');
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null });

  const fallbackCanvasId = await useWorkbench.getState().createCanvas('回退默认画布');
  assert.ok(fallbackCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-remaining');
  assert.equal(getDefaultWorkspaceId(), 'ws-remaining');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  // 3. No workspaces & onboarding previously dismissed -> STILL opens workspaceInitPrompt on explicit createCanvas
  hostWorkspaces = [];
  await setDefaultWorkspaceId(null);
  await setWorkspaceOnboardingDismissed(true);
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: 'ws-stale' });

  const emptyWsCanvasId = await useWorkbench.getState().createCanvas('无工作区新建画布');
  assert.ok(emptyWsCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, null);
  assert.equal(useWorkbench.getState().workspaceInitPrompt?.mode, 'bind');
  assert.equal(useWorkbench.getState().workspaceInitPrompt?.command, 'init-workspace');
  assert.match(useWorkbench.getState().workspaceInitPrompt?.reason ?? '', /工作区/);

  // 4. Workspaces exist but no default workspace set -> opens bind prompt on createCanvas
  hostWorkspaces = [{ workspaceId: 'ws-1', title: '项目工作区', sessionIds: [] }];
  await setDefaultWorkspaceId(null);
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null });

  const noDefaultCanvasId = await useWorkbench.getState().createCanvas('未设默认画布');
  assert.ok(noDefaultCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, null);
  assert.equal(useWorkbench.getState().workspaceInitPrompt?.mode, 'bind');
  assert.equal(useWorkbench.getState().workspaceInitPrompt?.command, 'init-workspace');

  // 5. Never double-trigger when called from WorkspaceInitDialog (skipWorkspaceInitPrompt / active prompt)
  const existingPrompt = {
    mode: 'onboarding' as const,
    command: 'workspace-onboarding',
    reason: '对话框进行中',
  };
  useWorkbench.setState({ workspaceInitPrompt: existingPrompt });
  const dialogCanvasId = await useWorkbench.getState().createCanvas('对话框建布', { skipWorkspaceInitPrompt: true });
  assert.ok(dialogCanvasId);
  assert.deepEqual(useWorkbench.getState().workspaceInitPrompt, existingPrompt);

  // 6. Never prompt in presentation mode or when host researchMaterials bridge is absent
  useWorkbench.setState({ workspaceInitPrompt: null, presentation: true });
  const presentationCanvasId = await useWorkbench.getState().createCanvas('演示画布');
  assert.ok(presentationCanvasId);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  hasResearchMaterials = false;
  useWorkbench.setState({ workspaceInitPrompt: null, presentation: false });
  const headlessCanvasId = await useWorkbench.getState().createCanvas('无宿主桥接画布');
  assert.ok(headlessCanvasId);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);

  // 7. hostMaterials still 'loading' when createCanvas runs -> resolves once 'ready' fires
  hasResearchMaterials = true;
  hostPhase = 'loading';
  hostWorkspaces = [];
  await setDefaultWorkspaceId('ws-late');
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null, presentation: false, readOnly: false });

  const lateInheritCanvasId = await useWorkbench.getState().createCanvas('延迟继承默认画布');
  assert.ok(lateInheritCanvasId);
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, null);
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(workspaceListeners.size, 1);

  hostWorkspaces = [{ workspaceId: 'ws-late', title: '延迟就绪工作区', sessionIds: [] }];
  hostPhase = 'ready';
  emitWorkspaceChange();
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-late');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(workspaceListeners.size, 0, 'subscription must clean up after ready');

  // 8. 'loading' -> 'ready' with no default workspace -> opens bind prompt and unsubscribes
  hostPhase = 'loading';
  hostWorkspaces = [];
  await setDefaultWorkspaceId(null);
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: 'ws-stale' });

  const lateBindCanvasId = await useWorkbench.getState().createCanvas('延迟引导画布');
  assert.ok(lateBindCanvasId);
  assert.equal(workspaceListeners.size, 1);

  hostWorkspaces = [{ workspaceId: 'ws-other', title: '其他工作区', sessionIds: [] }];
  hostPhase = 'ready';
  emitWorkspaceChange();
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, null);
  assert.equal(useWorkbench.getState().workspaceInitPrompt?.mode, 'bind');
  assert.equal(useWorkbench.getState().workspaceInitPrompt?.command, 'init-workspace');
  assert.equal(workspaceListeners.size, 0);

  // 9. 'loading' -> user switches away to another project before 'ready' -> unsubscribes without mutating new canvas
  hostPhase = 'loading';
  hostWorkspaces = [];
  await setDefaultWorkspaceId(null);
  useWorkbench.setState({ workspaceInitPrompt: null, phytoryWorkspaceId: null });

  const abandonedCanvasId = await useWorkbench.getState().createCanvas('切走前新建画布');
  assert.ok(abandonedCanvasId);
  assert.equal(workspaceListeners.size, 1);

  const switchedBack = await useWorkbench.getState().switchProject(inheritedCanvasId);
  assert.equal(switchedBack, true);
  useWorkbench.setState({ phytoryWorkspaceId: 'ws-existing-project', workspaceInitPrompt: null });

  hostWorkspaces = [{ workspaceId: 'ws-other', title: '其他工作区', sessionIds: [] }];
  hostPhase = 'ready';
  emitWorkspaceChange();
  assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-existing-project');
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  assert.equal(workspaceListeners.size, 0);
});
