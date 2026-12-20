import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { getHostDriftState, resetHostDriftForTests } from './dsh-host-drift.ts';
import {
  createBrowserHostEnvironmentPort,
  createInMemoryHostEnvironmentPort,
  getDefaultHostEnvironmentPort,
  mergeUnifiedModelCatalog,
  withHostEnvironmentPort,
  type BrowserWindowLike,
  type DefaultWorkspaceChangedEventDetail,
  type OpenDrawerEventDetail,
  type OpenImportMaterialsEventDetail,
  type WorkspaceBoundEventDetail,
  type WorkspaceConventionSavedEventDetail,
} from './host-environment-port.ts';
import { createInMemoryMaterialsHost } from './materials/host.ts';

afterEach(() => {
  resetHostDriftForTests();
});

test('in-memory HostEnvironmentPort exposes typed desktop bridge and records external URL opens without window globals', async () => {
  const secretCalls: Array<{ stepId: string; key: string; value: string }> = [];
  const openPathCalls: unknown[] = [];

  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      credentials: {
        describe: async (ref) => ({ configured: ref === 'KNOWN_REF', source: 'vault', writable: true }),
      },
      releaseInfo: {
        get: async () => ({ currentVersion: '0.4.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
        openReleasesPage: async () => true,
      },
      workspace: {
        openPath: async (payload) => {
          openPathCalls.push(payload);
          return { ok: true, path: `/ws/${payload.relativePath}`, opened: true };
        },
        resolveDroppedPath: async (_file, scope) => ({
          ok: true,
          insideWorkspace: true,
          relativePath: `data/${scope?.workspaceId ?? 'x'}.csv`,
          kind: 'file',
        }),
      },
      wizard: {
        writeSecret: async (payload) => {
          secretCalls.push(payload);
          return {
            ok: true,
            stepId: payload.stepId,
            key: payload.key,
            target: 'credential-vault',
            configured: true,
            redactedPreview: '••••••••',
            configuredAt: '2026-12-09T00:00:00.000Z',
          };
        },
      },
    },
  });

  const desktop = env.getDesktopBridge();
  assert.ok(desktop);
  const credInfo = await desktop.credentials?.describe?.('KNOWN_REF');
  assert.equal(credInfo?.configured, true);
  const rel = await desktop.releaseInfo?.get();
  assert.equal(rel?.currentVersion, '0.4.0');
  const opened = await desktop.workspace?.openPath?.({ workspaceId: 'ws-1', relativePath: 'notes/a.md' });
  assert.equal(opened?.path, '/ws/notes/a.md');
  assert.equal(openPathCalls.length, 1);

  const receipt = await desktop.wizard?.writeSecret?.({ stepId: 's1', key: 'API_KEY', value: 'secret-val' });
  assert.equal(receipt?.configured, true);
  assert.equal(secretCalls.length, 1);

  await env.runtime.openExternalUrl('https://example.org/docs');
  assert.deepEqual(env.openedExternalUrls, ['https://example.org/docs']);
});

test('in-memory HostEnvironmentPort caches model catalog & presets, deduplicates concurrent loads, keeps stable snapshots, and refreshes on model connection change', async () => {
  let catalogCalls = 0;
  let httpCalls = 0;
  let presetCalls = 0;
  let connected = false;

  const env = createInMemoryHostEnvironmentPort({
    fetchHostModelCatalog: async () => {
      catalogCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        models: connected
          ? [
              { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
              {
                id: 'magpie::gpt-5',
                name: 'GPT-5',
                provider: 'magpie',
                providerName: 'Magpie',
                reasoning: { defaultEffort: 'medium', efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] },
              },
            ]
          : [{ id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' }],
        defaultSelection: connected ? { provider: 'magpie', model: 'gpt-5', reasoningEffort: 'medium' } : null,
      };
    },
    fetchHttpModels: async () => {
      httpCalls += 1;
      return {
        models: connected
          ? [
              { id: 'harness/agent/magpie/gpt-5', name: 'GPT-5', provider: 'magpie' },
              { id: 'raw-api-only', name: 'Raw API', provider: 'raw' },
            ]
          : [],
        default: connected ? 'magpie::gpt-5' : null,
        defaultSelection: connected ? { provider: 'magpie', model: 'gpt-5' } : null,
        capabilities: { webSearch: true, vision: connected },
      };
    },
    fetchHostPresets: async (locale) => {
      presetCalls += 1;
      return [
        { id: 'standard', name: locale === 'en' ? 'Standard' : '标准模式', isDefault: true },
        { id: 'minimal', name: locale === 'en' ? 'Minimal' : '极简模式' },
      ];
    },
    readConnectionSummary: () => ({
      loaded: true,
      hasAnyAvailableModel: connected,
      magpie: { connected, baseURL: connected ? 'http://127.0.0.1:3425' : '', api: 'openai-completions', modelCount: connected ? 1 : 0, keyConfigured: connected },
      deepseek: { available: true, signedIn: false, label: null },
    }),
    canOpenModelConnection: () => true,
  });

  // Snapshot stability before load (React 19 useSyncExternalStore invariant)
  const snapBefore1 = env.catalog.getModelCatalogSnapshot();
  const snapBefore2 = env.catalog.getModelCatalogSnapshot();
  assert.equal(Object.is(snapBefore1, snapBefore2), true);
  assert.equal(snapBefore1.loaded, false);
  assert.equal(snapBefore1.canOpenModelConnection, true);

  // Concurrent loads deduplicate to a single host + HTTP fetch
  const [loaded1, loaded2] = await Promise.all([
    env.catalog.ensureModelCatalogLoaded(),
    env.catalog.ensureModelCatalogLoaded(),
  ]);
  assert.equal(catalogCalls, 1);
  assert.equal(httpCalls, 1);
  assert.equal(Object.is(loaded1, loaded2), true);
  assert.equal(loaded1.loaded, true);
  assert.equal(loaded1.loading, false);
  assert.equal(loaded1.routableCount, 0);

  // Subsequent ensureModelCatalogLoaded hits cache
  const cached = await env.catalog.ensureModelCatalogLoaded();
  assert.equal(catalogCalls, 1);
  assert.equal(Object.is(cached, loaded1), true);

  // Preset caching & snapshot stability
  const pBefore1 = env.catalog.getPresetsSnapshot('zh');
  const pBefore2 = env.catalog.getPresetsSnapshot('zh');
  assert.equal(Object.is(pBefore1, pBefore2), true);

  const [p1, p2] = await Promise.all([
    env.catalog.ensurePresetsLoaded('zh'),
    env.catalog.ensurePresetsLoaded('zh'),
  ]);
  assert.equal(presetCalls, 1);
  assert.equal(Object.is(p1, p2), true);
  assert.deepEqual(p1.map((p) => p.id), ['standard', 'ptc', 'minimal', 'cordis']);

  // Model connection change automatically invalidates & refreshes catalog + connection summary
  let notifications = 0;
  const off = env.catalog.subscribeModelCatalog(() => {
    notifications += 1;
  });
  connected = true;
  env.events.emitModelConnectionChanged();
  await new Promise((resolve) => setTimeout(resolve, 30));
  off();

  const refreshed = env.catalog.getModelCatalogSnapshot();
  assert.equal(catalogCalls, 2);
  assert.ok(notifications >= 1);
  assert.equal(refreshed.routableCount, 1);
  assert.equal(refreshed.apiModelCount, 1);
  assert.equal(refreshed.defaultLabel, 'magpie::gpt-5');
  assert.equal(refreshed.connectionSummary?.magpie.connected, true);
  assert.equal(refreshed.capabilities?.vision, true);
  // Deduplicated canonical model id (magpie::gpt-5 + harness/agent/magpie/gpt-5 => single entry)
  assert.deepEqual(refreshed.catalog.models.map((m) => m.id), ['harness/agent', 'magpie::gpt-5']);
});

test('cached preset snapshot keeps stable references across reads for built-in presets', () => {
  const env = createInMemoryHostEnvironmentPort();
  const snap1 = env.catalog.getPresetsSnapshot('zh');
  const snap2 = env.catalog.getPresetsSnapshot('zh');
  assert.equal(Object.is(snap1, snap2), true);
  assert.deepEqual(snap1.map((p) => p.id), ['standard', 'ptc', 'minimal', 'cordis']);
});

test('in-memory HostEnvironmentPort routes typed workbench events cleanly without global window', () => {
  const env = createInMemoryHostEnvironmentPort();
  const drawers: OpenDrawerEventDetail[] = [];
  const imports: OpenImportMaterialsEventDetail[] = [];
  const bindings: WorkspaceBoundEventDetail[] = [];
  const conventions: WorkspaceConventionSavedEventDetail[] = [];
  const defaults: DefaultWorkspaceChangedEventDetail[] = [];

  const offDrawer = env.events.onOpenDrawer((d) => drawers.push(d));
  const offImport = env.events.onOpenImportMaterials((d) => imports.push(d));
  const offBound = env.events.onWorkspaceBound((d) => bindings.push(d));
  const offConv = env.events.onWorkspaceConventionSaved((d) => conventions.push(d));
  const offDef = env.events.onDefaultWorkspaceChanged((d) => defaults.push(d));

  env.events.emitOpenDrawer({ nodeId: 'n-1', tab: 'execution', anchorId: 'a-1' });
  env.events.emitOpenImportMaterials({ position: { x: 160, y: 120 } });
  env.events.emitWorkspaceBound({ projectId: 'p-1', workspaceId: 'ws-1' });
  env.events.emitWorkspaceConventionSaved({ workspaceId: 'ws-1', version: 3, source: 'settings' });
  env.events.emitDefaultWorkspaceChanged({ defaultWorkspaceId: 'ws-1' });

  assert.deepEqual(drawers, [{ nodeId: 'n-1', tab: 'execution', anchorId: 'a-1' }]);
  assert.deepEqual(imports, [{ position: { x: 160, y: 120 } }]);
  assert.deepEqual(bindings, [{ projectId: 'p-1', workspaceId: 'ws-1' }]);
  assert.deepEqual(conventions, [{ workspaceId: 'ws-1', version: 3, source: 'settings' }]);
  assert.deepEqual(defaults, [{ defaultWorkspaceId: 'ws-1' }]);

  offDrawer();
  offImport();
  offBound();
  offConv();
  offDef();

  env.events.emitOpenDrawer({ nodeId: 'n-2', tab: 'content' });
  env.events.emitOpenImportMaterials({ position: { x: 200, y: 200 } });
  env.events.emitDefaultWorkspaceChanged({ defaultWorkspaceId: null });
  assert.equal(drawers.length, 1);
  assert.equal(imports.length, 1);
  assert.equal(defaults.length, 1);
});

test('browser HostEnvironmentPort bidirectionally bridges wb-default-workspace-changed with outer shell window without double delivery or listener leaks', () => {
  const target = new EventTarget();
  let addedCount = 0;
  let removedCount = 0;
  const outerShellReceived: Array<string | null> = [];

  // Simulate outer workbench/dsh/client.js listener on window
  target.addEventListener('wb-default-workspace-changed', (event: Event) => {
    const detail = (event as CustomEvent<{ defaultWorkspaceId?: string | null }>).detail;
    outerShellReceived.push(detail?.defaultWorkspaceId ?? null);
  });

  const fakeWindow: BrowserWindowLike = {
    addEventListener: (type, listener) => {
      if (type === 'wb-default-workspace-changed') addedCount += 1;
      target.addEventListener(type, listener);
    },
    removeEventListener: (type, listener) => {
      if (type === 'wb-default-workspace-changed') removedCount += 1;
      target.removeEventListener(type, listener);
    },
    dispatchEvent: (event) => target.dispatchEvent(event),
  };

  const env = createBrowserHostEnvironmentPort({ window: fakeWindow });
  const internalReceived: Array<string | null> = [];
  const off = env.events.onDefaultWorkspaceChanged((detail) => {
    internalReceived.push(detail.defaultWorkspaceId);
  });

  assert.equal(addedCount, 1, 'attaches exactly one inbound window bridge listener');

  // 1. Outbound from workbench -> reaches BOTH internal subscriber (once!) AND outer client.js
  env.events.emitDefaultWorkspaceChanged({ defaultWorkspaceId: 'ws-from-workbench' });
  assert.deepEqual(internalReceived, ['ws-from-workbench'], 'no re-entrant double delivery');
  assert.deepEqual(outerShellReceived, ['ws-from-workbench'], 'outer client.js receives CustomEvent');

  // 2. Inbound from outer workbench/dsh/client.js -> reaches internal subscriber
  target.dispatchEvent(new CustomEvent('wb-default-workspace-changed', {
    detail: { defaultWorkspaceId: 'ws-from-outer-shell' },
  }));
  assert.deepEqual(internalReceived, ['ws-from-workbench', 'ws-from-outer-shell']);

  // 3. Unsubscribing removes window listener cleanly
  off();
  assert.equal(removedCount, 1, 'detaches window bridge listener when last subscriber leaves');

  target.dispatchEvent(new CustomEvent('wb-default-workspace-changed', {
    detail: { defaultWorkspaceId: 'ws-after-unsub' },
  }));
  assert.deepEqual(internalReceived, ['ws-from-workbench', 'ws-from-outer-shell']);
});

test('browser HostEnvironmentPort bridges inbound phytory-model-connection-changed and reads typed phytoryDesktop', async () => {
  const target = new EventTarget();
  let catalogFetches = 0;
  let magpieConnected = false;
  const openedDshSections: Array<string | undefined> = [];

  const fakeWindow: BrowserWindowLike = {
    addEventListener: (type, listener) => target.addEventListener(type, listener),
    removeEventListener: (type, listener) => target.removeEventListener(type, listener),
    dispatchEvent: (event) => target.dispatchEvent(event),
    phytoryDesktop: {
      releaseInfo: {
        get: async () => ({ currentVersion: '0.9.1', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
        openReleasesPage: async () => true,
      },
    },
    __dshThoughtDagHost: {
      openModelConnection: () => true,
      openDshSettings: (sectionId) => {
        openedDshSections.push(sectionId);
        return true;
      },
      getModelConnectionSummary: () => ({
        loaded: true,
        hasAnyAvailableModel: magpieConnected,
        magpie: { connected: magpieConnected, baseURL: 'http://127.0.0.1:3425', api: 'openai-completions', modelCount: magpieConnected ? 2 : 0, keyConfigured: magpieConnected },
        deepseek: { available: true, signedIn: false, label: null },
      }),
    },
  };

  const env = createBrowserHostEnvironmentPort({
    window: fakeWindow,
    fetchHostModelCatalog: async () => {
      catalogFetches += 1;
      return {
        models: magpieConnected
          ? [{ id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' }, { id: 'magpie::m1', name: 'M1', provider: 'magpie' }]
          : [{ id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' }],
        defaultSelection: null,
      };
    },
    fetchHttpModels: async () => ({ models: [], default: null, defaultSelection: null, capabilities: null }),
  });

  const rel = await env.getDesktopBridge()?.releaseInfo?.get();
  assert.equal(rel?.currentVersion, '0.9.1');
  assert.equal(env.catalog.canOpenModelConnection(), true);
  assert.equal(env.catalog.openModelConnection({ tab: 'magpie' }), true);
  assert.equal(env.catalog.canOpenDshSettings?.(), true);
  assert.equal(env.catalog.openDshSettings?.('mcp'), true);
  assert.deepEqual(openedDshSections, ['mcp']);

  await env.catalog.ensureModelCatalogLoaded();
  assert.equal(catalogFetches, 1);

  const off = env.catalog.subscribeModelCatalog(() => {});
  magpieConnected = true;
  target.dispatchEvent(new CustomEvent('phytory-model-connection-changed'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  off();

  assert.equal(catalogFetches, 2);
  assert.equal(env.catalog.getModelCatalogSnapshot().connectionSummary?.magpie.connected, true);
  assert.equal(env.catalog.getModelCatalogSnapshot().routableCount, 1);
});

test('withHostEnvironmentPort scopes default port and restores even on exception', () => {
  const original = getDefaultHostEnvironmentPort();
  const fake = createInMemoryHostEnvironmentPort();
  assert.notEqual(original, fake);

  const inner = withHostEnvironmentPort(fake, () => getDefaultHostEnvironmentPort());
  assert.equal(inner, fake);
  assert.equal(getDefaultHostEnvironmentPort(), original);

  assert.throws(() => {
    withHostEnvironmentPort(fake, () => {
      assert.equal(getDefaultHostEnvironmentPort(), fake);
      throw new Error('boom');
    });
  }, /boom/);
  assert.equal(getDefaultHostEnvironmentPort(), original);
});

test('mergeUnifiedModelCatalog canonicalizes model IDs, preserves host default first, and separates routable vs raw API models', () => {
  const merged = mergeUnifiedModelCatalog(
    {
      models: [
        { id: 'deepseek-account::deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek-account' },
      ],
      defaultSelection: { provider: 'deepseek-account', model: 'deepseek-chat' },
    },
    {
      models: [
        { id: 'harness/agent/deepseek-account/deepseek-chat', name: 'DeepSeek Chat Dup', provider: 'deepseek-account' },
        { id: 'magpie::claude-sonnet', name: 'Claude Sonnet', provider: 'magpie' },
        { id: 'legacy-non-routable', name: 'Legacy', provider: 'other' },
      ],
      default: 'deepseek-account::deepseek-chat',
      defaultSelection: null,
      capabilities: { webSearch: true },
    },
  );

  assert.deepEqual(merged.catalog.models.map((m) => m.id), [
    'harness/agent',
    'deepseek-account::deepseek-chat',
    'magpie::claude-sonnet',
  ]);
  assert.equal(merged.routableCount, 2);
  assert.equal(merged.apiModelCount, 1);
  assert.equal(merged.totalCount, 3);
  assert.equal(merged.defaultLabel, 'deepseek-account::deepseek-chat');
});

test('browser HostEnvironmentPort.catalog performs at most ONE /models HTTP fetch and at most ONE /thoughtdag/api/skills HTTP fetch per discovery cycle (including bridge fallback & concurrent callers)', async () => {
  const { createHostBridge } = await import(
    new URL('../../dsh/client-src/host-bridge.mjs', import.meta.url).href
  ) as {
    createHostBridge: (adapter: Record<string, unknown>) => { hostApi: unknown };
  };
  const httpUrls: string[] = [];
  let skillsHttpStatus = 200;

  const dshBridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { 'sess-fb-1': { id: 'sess-fb-1' } } }) },
      create: () => 'sess-fb-1',
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    layout: {},
    getRemoteSession: () => null, // Empty in-page modelCatalog (previously caused duplicate /models HTTP fallback!)
    getRemoteSkills: () => ({
      async list({ sessionId }: { sessionId: string }) {
        return {
          ok: true,
          value: {
            skills: [
              {
                name: 'bridge-fallback-skill',
                description: `from-remote:${sessionId}`,
                path: '/repo/.dsh/skills/bridge-fallback-skill/SKILL.md',
                modelInvocable: false,
              },
            ],
          },
        };
      },
    }),
    fetchImpl: async (url: string) => {
      httpUrls.push(`dsh:${url}`);
      return { ok: false, status: 503, async json() { return {}; } };
    },
  });

  const browserFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    httpUrls.push(url);
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (url === '/thoughtdag/api/models') {
      return Response.json({
        models: [
          { id: 'deepseek::deepseek-reasoner', name: 'DeepSeek R1', provider: 'deepseek' },
        ],
        default: 'deepseek::deepseek-reasoner',
        defaultSelection: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
        capabilities: { webSearch: true },
      });
    }
    if (url.startsWith('/thoughtdag/api/skills')) {
      if (skillsHttpStatus === 200) {
        return Response.json({
          skills: [{ name: 'route-skill', description: 'from HTTP route' }],
          workspaceSignals: ['python'],
        });
      }
      return new Response('unavailable', { status: skillsHttpStatus });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const materialsHost = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-1', title: 'WS 1', path: '/tmp/ws-1', sessionIds: ['sess-fb-1'] },
    ],
  });

  const env = createBrowserHostEnvironmentPort({
    window: {
      __dshThoughtDagHost: dshBridge.hostApi as unknown as BrowserWindowLike['__dshThoughtDagHost'],
    },
    fetch: browserFetch,
    materialsHost,
  });

  // 1. Concurrent model catalog loads -> strictly 1 GET /thoughtdag/api/models
  const [m1, m2, m3] = await Promise.all([
    env.catalog.ensureModelCatalogLoaded(),
    env.catalog.ensureModelCatalogLoaded(),
    env.catalog.ensureModelCatalogLoaded(),
  ]);
  const modelUrls = httpUrls.filter((u) => u.includes('/models'));
  assert.equal(modelUrls.length, 1, `expected strictly 1 /models fetch, got: ${JSON.stringify(httpUrls)}`);
  assert.equal(Object.is(m1, m2), true);
  assert.equal(Object.is(m2, m3), true);
  assert.deepEqual(m1.catalog.models.map((m) => m.id), ['harness/agent', 'deepseek::deepseek-reasoner']);

  // 2. Concurrent skill catalog loads -> strictly 1 GET /thoughtdag/api/skills
  httpUrls.length = 0;
  const [s1, s2] = await Promise.all([
    env.catalog.loadSkills({ workspaceId: 'ws-1', agentPreset: 'standard' }),
    env.catalog.loadSkills({ workspaceId: 'ws-1', agentPreset: 'standard' }),
  ]);
  assert.equal(httpUrls.length, 1, `expected strictly 1 /skills fetch on concurrent load, got: ${JSON.stringify(httpUrls)}`);
  assert.equal(s1.status, 'ok');
  assert.equal(s1.skills[0]?.name, 'route-skill');
  assert.deepEqual(s2.workspaceSignals, ['python']);

  // 3. Fallback when /thoughtdag/api/skills returns 503 -> falls back to dshBridge remote.skills with ZERO second HTTP /skills request!
  httpUrls.length = 0;
  skillsHttpStatus = 503;
  const fallback503 = await env.catalog.loadSkills({ workspaceId: 'ws-2', sessionId: 'sess-fb-1', forceRefresh: true });
  assert.equal(httpUrls.length, 1, `expected strictly 1 /skills fetch even on bridge fallback, got: ${JSON.stringify(httpUrls)}`);
  assert.equal(fallback503.status, 'ok');
  assert.equal(fallback503.skills[0]?.name, 'bridge-fallback-skill');
  assert.equal(fallback503.skills[0]?.description, 'from-remote:sess-fb-1');

  // 4. HTTP 404 reports route drift once, resolves workspace fallback sessionId, and HTTP 200 clears drift
  httpUrls.length = 0;
  skillsHttpStatus = 404;
  const fallback404 = await env.catalog.loadSkills({ workspaceId: 'ws-1', forceRefresh: true });
  assert.equal(httpUrls.length, 1);
  assert.equal(fallback404.status, 'ok');
  assert.equal(fallback404.skills[0]?.name, 'bridge-fallback-skill');
  assert.equal(getHostDriftState().drifted, true);
  assert.deepEqual(getHostDriftState().missingRoutes, ['/thoughtdag/api/skills']);

  httpUrls.length = 0;
  skillsHttpStatus = 200;
  const recovered = await env.catalog.loadSkills({ workspaceId: 'ws-1', forceRefresh: true });
  assert.equal(httpUrls.length, 1);
  assert.equal(recovered.skills[0]?.name, 'route-skill');
  assert.equal(getHostDriftState().drifted, false);
});

test('HostEnvironmentPort.catalog enforces 30s skill TTL, forceRefresh, peekSkills, and stale-on-unavailable preservation', async () => {
  let clockMs = 10_000;
  let fetchCount = 0;
  let nextUnavailable = false;

  const env = createInMemoryHostEnvironmentPort({
    now: () => new Date(clockMs),
    skillCacheTtlMs: 30_000,
    skills: () => {
      fetchCount += 1;
      if (nextUnavailable) {
        return { skills: [], workspaceSignals: [], status: 'unavailable' };
      }
      return {
        skills: [{ name: `skill-${fetchCount}`, description: 'desc' }],
        workspaceSignals: ['python'],
        status: 'ok',
        cacheable: true,
      };
    },
  });

  assert.equal(env.catalog.peekSkills({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' }), null);

  const r1 = await env.catalog.loadSkills({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' });
  assert.equal(r1.status, 'ok');
  assert.equal(r1.skills[0]?.name, 'skill-1');
  assert.equal(fetchCount, 1);

  // Within 30s TTL -> cache hit
  clockMs += 15_000;
  const peeked = env.catalog.peekSkills({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' });
  assert.equal(peeked?.skills[0]?.name, 'skill-1');
  const r2 = await env.catalog.loadSkills({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' });
  assert.equal(r2.skills[0]?.name, 'skill-1');
  assert.equal(fetchCount, 1);

  // forceRefresh bypasses TTL
  const r3 = await env.catalog.loadSkills({
    sessionId: 's1',
    workspaceId: 'w1',
    agentPreset: 'standard',
    forceRefresh: true,
  });
  assert.equal(r3.skills[0]?.name, 'skill-2');
  assert.equal(fetchCount, 2);

  // After TTL expires, transient unavailable preserves stale cached skills
  clockMs += 31_000;
  assert.equal(env.catalog.peekSkills({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' }), null);
  nextUnavailable = true;
  const r4 = await env.catalog.loadSkills({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' });
  assert.equal(r4.status, 'ok');
  assert.equal(r4.skills[0]?.name, 'skill-2');

  // clearSkillsCache drops stale cache so unavailable surfaces cleanly
  env.catalog.clearSkillsCache();
  const r5 = await env.catalog.loadSkills({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' });
  assert.equal(r5.status, 'unavailable');
  assert.deepEqual(r5.skills, []);
});
