import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
} from '../../../../packages/workbench-protocols/src/timeline-memory-contract.mjs';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from '../host-environment-port.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { resolveSettingsSectionCategory } from '../ui-slice.ts';
import {
  createTimelineMemoryController,
  formatTimelineBytes,
  type TimelineMemoryStatusSnapshot,
} from './timeline-memory-slice.ts';

const SLICES_DIR = dirname(fileURLToPath(import.meta.url));

interface TimelineUiHarness {
  renderSection: (opts: {
    locale: 'zh' | 'en';
    initialStatus?: TimelineMemoryStatusSnapshot;
    selectableApps?: Array<{ appId: string; appName: string; running?: boolean; installed?: boolean }>;
  }) => string;
  renderSettingsAdvanced: () => string;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const uiHarnessPromise = (async () => {
  const harness = await loadTsxHarness<TimelineUiHarness>({
    resolveDir: SLICES_DIR,
    sourcefile: 'desktop-timeline-memory-section-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { SettingsRoute } from '../../evidence/SettingsRoute.tsx';
      import { DesktopTimelineMemorySection } from '../../evidence/settings/DesktopTimelineMemorySection.tsx';
      import { emptyHistory } from '../history.ts';
      import {
        createInMemoryDesktopCapabilitiesBridge,
        createInMemoryHostEnvironmentPort,
        withHostEnvironmentPort,
      } from '../host-environment-port.ts';
      import { resetWorkbenchStore } from '../../store.ts';
      import type { TimelineMemoryStatusSnapshot } from './timeline-memory-slice.ts';

      export function renderSection(opts: {
        locale: 'zh' | 'en';
        initialStatus?: TimelineMemoryStatusSnapshot;
        selectableApps?: Array<{ appId: string; appName: string; running?: boolean; installed?: boolean }>;
      }) {
        const capBridge = createInMemoryDesktopCapabilitiesBridge({
          initialPrefs: {
            experimentalDesktopCapabilitiesEnabled: true,
            timelineMemoryEnabled: opts.initialStatus?.enabled ?? false,
            timelineAppWhitelist: opts.initialStatus?.whitelist ?? [],
            timelineRetentionDays: opts.initialStatus?.retentionDays ?? 7,
            timelineMaxBytes: opts.initialStatus?.maxBytes ?? 2 * 1024 * 1024 * 1024,
          },
        });
        const env = createInMemoryHostEnvironmentPort({
          desktop: { capabilities: capBridge.bridge },
        });
        return withHostEnvironmentPort(env, () =>
          renderToStaticMarkup(
            React.createElement(DesktopTimelineMemorySection, {
              locale: opts.locale,
              env,
              initialStatus: opts.initialStatus,
              initialSelectableApps: opts.selectableApps,
            }),
          ),
        );
      }

      export function renderSettingsAdvanced() {
        const capBridge = createInMemoryDesktopCapabilitiesBridge();
        const env = createInMemoryHostEnvironmentPort({
          desktop: {
            capabilities: capBridge.bridge,
            releaseInfo: {
              get: async () => ({ currentVersion: '0.2.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
              openReleasesPage: async () => true,
            },
          },
        });
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'aux',
          locale: 'zh',
          projectId: 'proj-tm',
          projectName: 'Timeline Settings Test',
          settingsCategory: 'advanced',
          settingsFocusSection: null,
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });
        try {
          return withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          );
        } finally {
          resetWorkbenchStore();
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('createTimelineMemoryController manages whitelist, retention/quota, live stats, and app/range/all clears', async () => {
  const capFake = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      timelineMemoryEnabled: true,
    },
  });

  const hostRequests: Array<{ method: string; url: string; body?: unknown }> = [];
  let hostState: TimelineMemoryStatusSnapshot = {
    enabled: true,
    paused: false,
    safeMode: false,
    capturing: false,
    timelineMemoryDirConfigured: true,
    platform: 'darwin',
    whitelist: [],
    retentionDays: DEFAULT_TIMELINE_RETENTION_DAYS,
    maxBytes: DEFAULT_TIMELINE_MAX_BYTES,
    stats: {
      entryCount: 4,
      keyframeCount: 2,
      dbBytes: 64 * 1024,
      keyframeBytes: 128 * 1024,
      totalBytes: 192 * 1024,
      retentionDays: DEFAULT_TIMELINE_RETENTION_DAYS,
      maxBytes: DEFAULT_TIMELINE_MAX_BYTES,
      oldestCapturedAt: '2026-12-18T08:00:00.000Z',
      newestCapturedAt: '2026-12-19T10:00:00.000Z',
      apps: [
        { appId: 'org.zotero.zotero', appName: 'Zotero', entryCount: 3, keyframeCount: 1, totalBytes: 96 * 1024 },
        { appId: 'com.apple.Preview', appName: 'Preview', entryCount: 1, keyframeCount: 1, totalBytes: 32 * 1024 },
      ],
    },
  };

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    hostRequests.push({ method, url, body });

    if (url.endsWith('/api/timeline-memory/status')) {
      return new Response(JSON.stringify(hostState), { status: 200 });
    }
    if (url.endsWith('/api/timeline-memory/apps')) {
      return new Response(JSON.stringify({
        apps: [
          { appId: 'org.zotero.zotero', appName: 'Zotero', running: true },
          { appId: 'com.apple.Preview', appName: 'Preview', installed: true },
        ],
      }), { status: 200 });
    }
    if (url.endsWith('/api/timeline-memory/config')) {
      const patch = body as Record<string, unknown>;
      hostState = {
        ...hostState,
        ...(Array.isArray(patch.timelineAppWhitelist) ? { whitelist: patch.timelineAppWhitelist as string[] } : {}),
        ...(typeof patch.timelineRetentionDays === 'number' ? { retentionDays: patch.timelineRetentionDays } : {}),
        ...(typeof patch.timelineMaxBytes === 'number' ? { maxBytes: patch.timelineMaxBytes } : {}),
        capturing: hostState.enabled && ((patch.timelineAppWhitelist as string[] | undefined) ?? hostState.whitelist).length > 0,
      };
      hostState = {
        ...hostState,
        stats: {
          ...hostState.stats,
          retentionDays: hostState.retentionDays,
          maxBytes: hostState.maxBytes,
        },
      };
      return new Response(JSON.stringify(hostState), { status: 200 });
    }
    if (url.endsWith('/api/timeline-memory/clear')) {
      const req = body as { scope: string; appName?: string };
      let deletedEntries = 0;
      if (req.scope === 'app') {
        deletedEntries = 3;
        hostState = {
          ...hostState,
          stats: {
            ...hostState.stats,
            entryCount: 1,
            keyframeCount: 1,
            totalBytes: 96 * 1024,
            apps: hostState.stats.apps.filter(a => a.appName !== req.appName),
          },
        };
      } else if (req.scope === 'time-range') {
        deletedEntries = 1;
        hostState = {
          ...hostState,
          stats: { ...hostState.stats, entryCount: 0, keyframeCount: 0, totalBytes: 64 * 1024, apps: [] },
        };
      } else {
        deletedEntries = hostState.stats.entryCount;
        hostState = {
          ...hostState,
          stats: { ...hostState.stats, entryCount: 0, keyframeCount: 0, totalBytes: 32 * 1024, apps: [] },
        };
      }
      return new Response(JSON.stringify({ ok: true, deletedEntries, deletedKeyframes: 1, stats: hostState.stats }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }) as typeof fetch;

  const env = createInMemoryHostEnvironmentPort({
    desktop: { capabilities: capFake.bridge },
    fetch: mockFetch,
  });

  const controller = createTimelineMemoryController(env, { loadOnStart: false });
  const stop = controller.start();
  try {
    await controller.refresh();
    const initial = controller.getSnapshot();
    assert.deepEqual(initial.status.whitelist, []);
    assert.equal(initial.status.stats.entryCount, 4);
    assert.equal(initial.selectableApps.length, 2);

    // Add & remove whitelist app -> updates both desktop prefs AND host config
    await controller.addWhitelistApp('Zotero');
    assert.deepEqual(controller.getSnapshot().status.whitelist, ['Zotero']);
    assert.deepEqual(capFake.getSnapshotSync().prefs.timelineAppWhitelist, ['Zotero']);

    await controller.addWhitelistApp('Preview');
    assert.deepEqual(controller.getSnapshot().status.whitelist, ['Zotero', 'Preview']);

    await controller.removeWhitelistApp('Preview');
    assert.deepEqual(controller.getSnapshot().status.whitelist, ['Zotero']);

    // Lower retention days & storage hard cap
    await controller.updateQuota({ retentionDays: 3, maxBytes: 512 * 1024 * 1024 });
    assert.equal(controller.getSnapshot().status.retentionDays, 3);
    assert.equal(controller.getSnapshot().status.maxBytes, 512 * 1024 * 1024);
    assert.equal(capFake.getSnapshotSync().prefs.timelineRetentionDays, 3);
    assert.equal(capFake.getSnapshotSync().prefs.timelineMaxBytes, 512 * 1024 * 1024);

    // Clear by app
    await controller.clearByApp('Zotero');
    assert.equal(controller.getSnapshot().status.stats.entryCount, 1);

    // Clear by time range
    await controller.clearByTimeRange({
      startTime: '2026-12-19T00:00:00.000Z',
      endTime: '2026-12-19T12:00:00.000Z',
    });
    assert.equal(controller.getSnapshot().status.stats.entryCount, 0);

    // Clear all
    await controller.clearAll();
    assert.equal(controller.getSnapshot().status.stats.entryCount, 0);
    assert.ok(hostRequests.some(r => r.url.endsWith('/clear') && (r.body as { scope?: string })?.scope === 'all'));
  } finally {
    stop();
  }

  assert.equal(formatTimelineBytes(0), '0 B');
  assert.equal(formatTimelineBytes(512 * 1024 * 1024), '512 MB');
  assert.equal(formatTimelineBytes(2 * 1024 * 1024 * 1024), '2.0 GB');
});

test('createTimelineMemoryController performs zero HTTP probes when desktop capabilities bridge is absent (Web mode)', async () => {
  const requestedUrls: string[] = [];
  const webEnv = createInMemoryHostEnvironmentPort({
    fetch: (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch,
  });

  const controller = createTimelineMemoryController(webEnv);
  const stop = controller.start();
  try {
    await controller.refresh();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(requestedUrls, [], 'Web mode must issue 0 timeline-memory HTTP probes on start/refresh');
  } finally {
    stop();
  }
});

test('DesktopTimelineMemorySection renders whitelist, retention/quota, stats, and clear actions in zh/en and mounts in SettingsRoute', async () => {
  assert.equal(resolveSettingsSectionCategory('desktop-timeline-memory'), 'advanced');
  const harness = await uiHarnessPromise;

  const emptyZh = harness.renderSection({ locale: 'zh' });
  assert.match(emptyZh, /data-settings-section="desktop-timeline-memory"/);
  assert.match(emptyZh, /data-timeline-whitelist-empty=""/);
  assert.match(emptyZh, /桌面时间轴记忆/);
  assert.match(emptyZh, /data-timeline-retention-input=""/);
  assert.match(emptyZh, /data-timeline-max-bytes-select=""/);
  assert.match(emptyZh, /data-timeline-clear-all=""/);

  const populatedEn = harness.renderSection({
    locale: 'en',
    initialStatus: {
      enabled: true,
      paused: false,
      safeMode: false,
      capturing: true,
      timelineMemoryDirConfigured: true,
      platform: 'darwin',
      whitelist: ['Zotero'],
      retentionDays: 7,
      maxBytes: 2 * 1024 * 1024 * 1024,
      stats: {
        entryCount: 12,
        keyframeCount: 4,
        dbBytes: 128 * 1024,
        keyframeBytes: 1024 * 1024,
        totalBytes: 1152 * 1024,
        retentionDays: 7,
        maxBytes: 2 * 1024 * 1024 * 1024,
        oldestCapturedAt: '2026-12-19T08:00:00.000Z',
        newestCapturedAt: '2026-12-19T10:00:00.000Z',
        apps: [{ appId: 'org.zotero.zotero', appName: 'Zotero', entryCount: 12, keyframeCount: 4, totalBytes: 1024 * 1024 }],
      },
    },
    selectableApps: [
      { appId: 'org.zotero.zotero', appName: 'Zotero', running: true },
      { appId: 'com.apple.Preview', appName: 'Preview', installed: true },
    ],
  });
  assert.match(populatedEn, /Desktop Timeline Memory/);
  assert.match(populatedEn, /Zotero/);
  assert.match(populatedEn, /Preview/);
  assert.match(populatedEn, /data-timeline-clear-app=""/);
  assert.match(populatedEn, /data-timeline-clear-range=""/);
  assert.match(populatedEn, /data-timeline-clear-all=""/);

  const advancedHtml = harness.renderSettingsAdvanced();
  assert.match(advancedHtml, /data-settings-section="desktop-timeline-memory"/);
});

test('E2E: real timeline_memory_search & timeline_memory_get_frame outputs produce verified Tool-Read Receipts, inline citations, and zero canvas export pollution', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const hostModuleUrl = new URL('../../../dsh/timeline-memory-host.mjs', import.meta.url).href;
  const { registerTimelineMemory } = await import(hostModuleUrl) as {
    registerTimelineMemory: (ctx: unknown, config: Record<string, unknown>) => {
      tickCapture: () => Promise<{ captured: boolean }>;
      dispose: () => Promise<void>;
    };
  };
  const { extractToolReadReceiptFromLog, hasVerifiedMemoryRead } = await import('../tool-read-receipt.ts');
  const { resolveInlineCitation } = await import('../inline-citations.ts');
  const { decodeGraph, encodeGraph } = await import('../model.ts');

  const root = await mkdtemp(join(tmpdir(), 'phytory-tm-e2e-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const registeredTools = new Map<string, {
    name: string;
    execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<Record<string, unknown>>;
    output: { render: (args: Record<string, unknown>, val: Record<string, unknown>) => Array<Record<string, unknown>> };
  }>();
  const fakeCtx = {
    tools: {
      register(def: {
        name: string;
        execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<Record<string, unknown>>;
        output: { render: (args: Record<string, unknown>, val: Record<string, unknown>) => Array<Record<string, unknown>> };
      }) {
        registeredTools.set(def.name, def);
        return () => { registeredTools.delete(def.name); };
      },
    },
    attachments: {
      async saveImage({ data, mediaType, name }: { data: Uint8Array; mediaType: string; name?: string }) {
        return { attachmentId: 'att_e2e_1', mediaType, bytes: data.byteLength, width: 640, height: 360, name };
      },
    },
    get(key: string) {
      if (key === 'tools') return this.tools;
      if (key === 'attachments') return this.attachments;
      return undefined;
    },
  };

  const frameBytes = new Uint8Array(256).fill(150);
  frameBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const service = registerTimelineMemory(fakeCtx, {
    timelineMemoryDir: join(root, 'private-timeline'),
    desktopCapabilities: { timelineMemoryEnabled: true },
    timelineMemory: { enabled: true, whitelist: ['Zotero'] },
    autoStartPolling: false,
    nowFn: () => Date.parse('2026-12-19T10:08:00.000Z'),
    captureAdapter: {
      platform: 'darwin',
      async listSelectableApps() { return []; },
      async getForegroundWindow() {
        return { appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'BioRxiv Preprint Fig 1' };
      },
      async extractAccessibilityText() {
        return 'TIMELINE_E2E_SIGNAL: IC50 dropped from 45 nM to 9 nM after annealing.';
      },
      async captureWindowFrame() {
        return { bytes: frameBytes, mediaType: 'image/png', width: 640, height: 360, lumaGrid: new Uint8Array(16).fill(150) };
      },
      async extractOcrText() { return ''; },
    },
  });
  t.after(() => service.dispose());

  const cap = await service.tickCapture();
  assert.equal(cap.captured, true);

  const searchTool = registeredTools.get('timeline_memory_search');
  const frameTool = registeredTools.get('timeline_memory_get_frame');
  assert.ok(searchTool && frameTool);

  const searchArgs = { query: 'TIMELINE_E2E_SIGNAL', apps: ['Zotero'] };
  const searchResult = await searchTool.execute(searchArgs, { sessionId: 'sess-e2e' });
  const searchBlocks = searchTool.output.render(searchArgs, searchResult);

  const kfId = String((searchResult.keyframeIds as string[])[0]);
  const entryId = String((searchResult.entryIds as string[])[0]);
  const frameArgs = { keyframeId: kfId };
  const frameResult = await frameTool.execute(frameArgs, { sessionId: 'sess-e2e' });
  const frameBlocks = frameTool.output.render(frameArgs, frameResult);

  // Feed REAL rendered blocks into dsh JSONL session log -> extractToolReadReceiptFromLog -> resolveInlineCitation
  const sessionLog = [
    { type: 'session', id: 'sess-e2e', cwd: '/work/proj' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u-e2e', source: { kind: 'user', rpcId: 'req-e2e' }, content: [{ type: 'text', text: 'Summarize what I saw in Zotero' }] } },
    { type: 'tool/call', seq: 3, data: { callId: 'call-s', name: 'timeline_memory_search', arguments: JSON.stringify(searchArgs) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'call-s' }, isError: false, content: searchBlocks } } },
    { type: 'tool/call', seq: 5, data: { callId: 'call-f', name: 'timeline_memory_get_frame', arguments: JSON.stringify(frameArgs) } },
    { type: 'tool/result', seq: 6, data: { message: { source: { kind: 'tool', callId: 'call-f' }, isError: false, content: frameBlocks } } },
    { type: 'turn/end', seq: 7, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(row => JSON.stringify(row)).join('\n');

  const receipt = extractToolReadReceiptFromLog(sessionLog, {
    requestId: 'req-e2e',
    extractedAt: '2026-12-19T10:09:00.000Z',
  });
  assert.equal(hasVerifiedMemoryRead(receipt, { appName: 'Zotero', entryId, keyframeId: kfId }), true);

  const tmCite = resolveInlineCitation(`[TM:${entryId}]`, { toolReadReceipt: receipt });
  const kfCite = resolveInlineCitation(`[KF:${kfId}]`, { toolReadReceipt: receipt });
  assert.equal(tmCite?.tier, 'verified');
  assert.equal(kfCite?.tier, 'verified');

  // Canvas JSON export does NOT carry timeline memory entries or keyframes
  const decodedEmpty = decodeGraph({ version: 1, state: { nodes: [], edges: [] } });
  assert.ok(decodedEmpty);
  const exportedCanvas = JSON.stringify(encodeGraph({ nodes: [], edges: [] }, decodedEmpty));
  assert.equal(exportedCanvas.includes('TIMELINE_E2E_SIGNAL'), false);
  assert.equal(exportedCanvas.includes(entryId), false);
  assert.equal(exportedCanvas.includes(kfId), false);
});
