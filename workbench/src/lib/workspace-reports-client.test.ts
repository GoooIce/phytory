import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspaceReportsClient } from './workspace-reports-client.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const SAMPLE_LOCAL_PRESET_META = {
  id: 'latency-p99',
  kind: 'preset',
  title: 'P99 延迟趋势',
  badge: 'SQLITE 预设报表',
  source: 'workspace_local',
  status: 'ready',
  stale: false,
  fingerprint: '1000:4096',
  filters: [
    {
      key: 'env',
      label: '环境',
      type: 'select',
      required: false,
      defaultValue: 'prod',
      options: [
        { value: 'prod', label: '生产' },
        { value: 'staging', label: '预发' },
      ],
    },
  ],
  provenance: {
    presetPath: '.phytory/reports/latency-p99.json',
    sourcePath: 'data/metrics.sqlite',
    engine: 'sqlite',
  },
};

const SAMPLE_QUERIED_CARD = {
  ...SAMPLE_LOCAL_PRESET_META,
  activeFilters: { env: 'prod' },
  blocks: [
    { id: 'summary-1', kind: 'summary', title: '概览', markdown: '近 7 天 P99 延迟中位数 42ms。' },
  ],
  table: {
    columns: ['day', 'p99_ms'],
    rows: [
      { day: '2026-12-01', p99_ms: 41.2 },
      { day: '2026-12-02', p99_ms: 44.8 },
    ],
    totalRows: 2,
    truncated: false,
  },
  updatedAt: 1700000000000,
};

test('workspace-reports-client caches list & query per workspace and respects TTL and forceRefresh', async () => {
  let now = 10_000;
  let listCalls = 0;
  let queryCalls = 0;

  const client = createWorkspaceReportsClient({
    cacheTtlMs: 60_000,
    now: () => now,
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes('/list')) {
        listCalls += 1;
        return jsonResponse({
          schemaVersion: 'workspace-report-stage/1',
          workspaceId: url.includes('ws-b') ? 'ws-b' : 'ws-a',
          workspaceBound: true,
          cards: [SAMPLE_LOCAL_PRESET_META],
          presets: { domainPackCount: 0, workspaceLocalCount: 1 },
          warnings: [],
        });
      }
      if (url.includes('/query')) {
        queryCalls += 1;
        return jsonResponse({
          ok: true,
          cached: false,
          stale: false,
          fingerprint: '1000:4096',
          card: SAMPLE_QUERIED_CARD,
          table: SAMPLE_QUERIED_CARD.table,
          warnings: [],
        });
      }
      return jsonResponse({ error: 'unexpected route' }, 404);
    },
  });

  const firstList = await client.listReports('ws-a');
  assert.equal(firstList.ok, true);
  assert.equal(firstList.cached, false);
  assert.equal(firstList.cards.length, 1);
  assert.equal(listCalls, 1);

  // Within TTL: served from memory cache
  now += 5_000;
  const secondList = await client.listReports('ws-a');
  assert.equal(secondList.ok, true);
  assert.equal(secondList.cached, true);
  assert.equal(listCalls, 1);

  // Separate workspace has its own cache entry
  const wsBList = await client.listReports('ws-b');
  assert.equal(wsBList.ok, true);
  assert.equal(wsBList.cached, false);
  assert.equal(listCalls, 2);

  // Query caches by canonicalized filters
  const q1 = await client.queryReport({ workspaceId: 'ws-a', reportId: 'latency-p99', filters: { env: 'prod' } });
  assert.equal(q1.ok, true);
  assert.equal(q1.cached, false);
  assert.equal(q1.card?.table?.totalRows, 2);
  assert.equal(queryCalls, 1);

  const q2 = await client.queryReport({ workspaceId: 'ws-a', reportId: 'latency-p99', filters: { env: 'prod' } });
  assert.equal(q2.ok, true);
  assert.equal(q2.cached, true);
  assert.equal(queryCalls, 1);

  // Explicit forceRefresh bypasses cache
  const q3 = await client.queryReport({
    workspaceId: 'ws-a',
    reportId: 'latency-p99',
    filters: { env: 'prod' },
    forceRefresh: true,
  });
  assert.equal(q3.ok, true);
  assert.equal(q3.cached, false);
  assert.equal(queryCalls, 2);

  // After TTL expires, `/list` refetches
  now += 70_000;
  const expiredList = await client.listReports('ws-a');
  assert.equal(expiredList.cached, false);
  assert.equal(listCalls, 3);
});

test('workspace-reports-client marks card stale on fingerprint change without auto-rerunning query', async () => {
  let fingerprint = '1000:4096';
  let queryCalls = 0;

  const client = createWorkspaceReportsClient({
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes('/list')) {
        return jsonResponse({
          schemaVersion: 'workspace-report-stage/1',
          workspaceId: 'ws-1',
          workspaceBound: true,
          cards: [{ ...SAMPLE_LOCAL_PRESET_META, fingerprint }],
          presets: { domainPackCount: 0, workspaceLocalCount: 1 },
          warnings: [],
        });
      }
      if (url.includes('/query')) {
        queryCalls += 1;
        return jsonResponse({
          ok: true,
          cached: false,
          stale: false,
          fingerprint,
          card: { ...SAMPLE_QUERIED_CARD, fingerprint },
          warnings: [],
        });
      }
      return jsonResponse({}, 404);
    },
  });

  // Initial list + explicit single-card query
  await client.listReports('ws-1');
  const q1 = await client.queryReport({ workspaceId: 'ws-1', reportId: 'latency-p99' });
  assert.equal(q1.ok, true);
  assert.equal(q1.stale, false);
  assert.equal(queryCalls, 1);

  // Underlying file changes -> `/list` returns new fingerprint
  fingerprint = '2000:8192';
  const refreshedList = await client.listReports('ws-1', { forceRefresh: true });
  assert.equal(refreshedList.ok, true);
  // Must NOT auto-rerun `/query`
  assert.equal(queryCalls, 1);
  // Cached card content is retained with `stale: true`
  assert.equal(refreshedList.cards[0]?.stale, true);
  assert.equal(refreshedList.cards[0]?.table?.totalRows, 2);
  assert.equal(refreshedList.cards[0]?.fingerprint, '2000:8192');

  // Explicit single-card query refreshes and clears `stale`
  const q2 = await client.queryReport({ workspaceId: 'ws-1', reportId: 'latency-p99' });
  assert.equal(q2.ok, true);
  assert.equal(q2.cached, false);
  assert.equal(q2.stale, false);
  assert.equal(q2.card?.stale, false);
  assert.equal(queryCalls, 2);
});

test('workspace-reports-client fails closed on unsafe card payloads and handles degraded sidecar / save-preset validation', async () => {
  let saveCalls = 0;

  const client = createWorkspaceReportsClient({
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes('/list')) {
        return jsonResponse({
          schemaVersion: 'workspace-report-stage/1',
          workspaceId: 'ws-1',
          workspaceBound: true,
          cards: [
            SAMPLE_LOCAL_PRESET_META,
            {
              id: 'unsafe-card',
              kind: 'preset',
              title: '<script>alert(1)</script>',
              source: 'domain_pack',
              status: 'ready',
              stale: false,
            },
          ],
          presets: { domainPackCount: 1, workspaceLocalCount: 1 },
          warnings: [],
        });
      }
      if (url.includes('/query')) {
        return jsonResponse({
          ok: false,
          degraded: true,
          status: 'degraded',
          error: '领域包 sidecar（metrics-pack）已熔断',
          card: {
            id: 'pack-report',
            kind: 'preset',
            title: '扩展包报表',
            badge: 'metrics-pack',
            source: 'domain_pack',
            packId: 'metrics-pack',
            status: 'degraded',
            statusReason: '领域包 sidecar（metrics-pack）已熔断',
            stale: false,
          },
          warnings: [],
        });
      }
      if (url.includes('/save-preset')) {
        saveCalls += 1;
        return jsonResponse({
          ok: true,
          slug: 'daily-summary',
          relativePath: '.phytory/reports/daily-summary.json',
          preset: {
            id: 'daily-summary',
            title: '每日统计',
            source: 'workspace_local',
            sourcePath: 'data/metrics.sqlite',
            engine: 'sqlite',
            sql: 'SELECT 1',
            sqlParams: [],
            filters: [],
            maxRows: 200,
            view: 'table',
            readOnly: true,
          },
        }, 201);
      }
      return jsonResponse({ error: 'not found' }, 404);
    },
  });

  // Unsafe card dropped with warning
  const listed = await client.listReports('ws-1');
  assert.equal(listed.ok, true);
  assert.equal(listed.cards.length, 1);
  assert.equal(listed.cards[0]?.id, 'latency-p99');
  assert.ok(listed.warnings.some((w) => w.includes('未通过只读安全校验')));

  // Degraded sidecar card returned cleanly without throwing
  const degraded = await client.queryReport({ workspaceId: 'ws-1', reportId: 'pack-report' });
  assert.equal(degraded.ok, false);
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.card?.status, 'degraded');
  assert.match(degraded.error ?? '', /熔断/);

  // save-preset rejects without explicit confirmation before network call
  const unconfirmed = await client.saveReportPreset({
    workspaceId: 'ws-1',
    slug: 'daily-summary',
    preset: { title: '每日统计' },
    confirmed: false,
  });
  assert.equal(unconfirmed.ok, false);
  assert.equal(saveCalls, 0);

  // Confirmed save succeeds and invalidates cached list timestamp
  const saved = await client.saveReportPreset({
    workspaceId: 'ws-1',
    slug: 'daily-summary',
    preset: { title: '每日统计' },
    confirmed: true,
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.relativePath, '.phytory/reports/daily-summary.json');
  assert.equal(saveCalls, 1);
  assert.equal(client.getCachedWorkspace('ws-1')?.listFetchedAt, 0);
});
