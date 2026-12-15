import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createSessionStageStore } from './session-stage-store.ts';
import {
  createHttpWorkspaceReportsTransport,
} from './workspace-reports-client.ts';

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

test('HTTP workspace-reports transport fails closed on unsafe payloads, HTTP errors, degraded sidecars, and unconfirmed preset saves', async () => {
  let saveCalls = 0;
  const requestedListUrls: string[] = [];

  const transport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes('/list')) {
        requestedListUrls.push(url);
        if (url.includes('ws-http-err')) {
          return jsonResponse({ error: '工作区不可读' }, 503);
        }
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

  // 1. Unsafe card dropped with warning; dictionary query params encoded cleanly
  const listed = await transport.fetchList('ws-1', { dictQuery: 'AGE', dictGroup: 'base', dictOffset: 20, dictLimit: 50 });
  assert.equal(listed.ok, true);
  assert.equal(listed.cards.length, 1);
  assert.equal(listed.cards[0]?.id, 'latency-p99');
  assert.ok(listed.warnings.some((w) => w.includes('未通过只读安全校验')));
  assert.match(requestedListUrls[0] ?? '', /dictQuery=AGE/);
  assert.match(requestedListUrls[0] ?? '', /dictGroup=base/);
  assert.match(requestedListUrls[0] ?? '', /dictOffset=20/);
  assert.match(requestedListUrls[0] ?? '', /dictLimit=50/);

  // 2. Non-2xx HTTP status fails closed with structured error
  const httpErr = await transport.fetchList('ws-http-err');
  assert.equal(httpErr.ok, false);
  assert.equal(httpErr.status, 503);
  assert.equal(httpErr.error, '工作区不可读');

  // 3. Degraded sidecar card returned cleanly without throwing; empty reportId rejected before fetch
  const emptyId = await transport.fetchQuery({ workspaceId: 'ws-1', reportId: '  ' });
  assert.equal(emptyId.ok, false);
  assert.equal(emptyId.status, 400);

  const degraded = await transport.fetchQuery({ workspaceId: 'ws-1', reportId: 'pack-report' });
  assert.equal(degraded.ok, false);
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.card?.status, 'degraded');
  assert.match(degraded.error ?? '', /熔断/);

  // 4. savePreset rejects without explicit confirmation before network call
  const unconfirmed = await transport.savePreset({
    workspaceId: 'ws-1',
    slug: 'daily-summary',
    preset: { title: '每日统计' },
    confirmed: false,
  });
  assert.equal(unconfirmed.ok, false);
  assert.equal(saveCalls, 0);

  // 5. Confirmed save succeeds
  const saved = await transport.savePreset({
    workspaceId: 'ws-1',
    slug: 'daily-summary',
    preset: { title: '每日统计' },
    confirmed: true,
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.relativePath, '.phytory/reports/daily-summary.json');
  assert.equal(saveCalls, 1);
});

test('HTTP transport parses /2 list metadata & forwards linked query params while stage store owns TTL caching, staleness detection, and query cache isolation', async () => {
  let now = 10_000;
  let fingerprint = '1000:4096';
  let listCalls = 0;
  const queryPayloads: Array<Record<string, unknown>> = [];

  const transport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes('/list')) {
        listCalls += 1;
        const wsId = url.includes('ws-b') ? 'ws-b' : 'ws-cohort';
        return jsonResponse({
          schemaVersion: 'workspace-report-stage/2',
          workspaceId: wsId,
          workspaceBound: true,
          cards: [
            {
              ...SAMPLE_LOCAL_PRESET_META,
              id: 'cohort-overview',
              fingerprint,
              span: 'wide',
              stageViewId: 'cohort-main',
              subscribesTo: {
                sharedFilters: ['site', 'age_band'],
                focusEntity: true,
                focusEntityKey: 'subject_id',
                respectsSemanticMissing: true,
              },
            },
          ],
          presets: { domainPackCount: 0, workspaceLocalCount: 1 },
          stageViews: [
            {
              id: 'cohort-main',
              title: '纵向队列总览',
              sharedFilters: [
                {
                  key: 'site',
                  label: '中心',
                  type: 'multiselect',
                  required: false,
                  options: [
                    { value: 'S1', label: '中心一' },
                    { value: 'S2', label: '中心二' },
                  ],
                },
                {
                  key: 'age_band',
                  label: '年龄范围',
                  type: 'range',
                  required: false,
                  min: 18,
                  max: 95,
                  step: 1,
                },
              ],
              focusEntityKey: 'subject_id',
              excludeSemanticMissingDefault: true,
              readOnly: true,
            },
          ],
          defaultStageViewId: 'cohort-main',
          sharedFilters: [
            {
              key: 'site',
              label: '中心',
              type: 'multiselect',
              required: false,
              options: [
                { value: 'S1', label: '中心一' },
                { value: 'S2', label: '中心二' },
              ],
            },
            {
              key: 'age_band',
              label: '年龄范围',
              type: 'range',
              required: false,
              min: 18,
              max: 95,
              step: 1,
            },
          ],
          focusEntityKey: 'subject_id',
          excludeSemanticMissingDefault: true,
          analysisIndexFingerprint: 'idx-fp-v2',
          analysisIndex: {
            id: 'cohort-duckdb',
            title: '队列分析索引库',
            indexPath: '.phytory/index/cohort.duckdb',
            engine: 'duckdb',
            indexFingerprint: 'idx-fp-v2',
            effectiveFingerprint: 'idx-fp-v2',
            available: true,
            stale: false,
            staleReasons: [],
            sourceChecks: [],
          },
          analysisIndexes: [
            {
              id: 'cohort-duckdb',
              title: '队列分析索引库',
              indexPath: '.phytory/index/cohort.duckdb',
              engine: 'duckdb',
              indexFingerprint: 'idx-fp-v2',
              effectiveFingerprint: 'idx-fp-v2',
              available: true,
              stale: false,
              staleReasons: [],
              sourceChecks: [],
            },
          ],
          variableDictionary: {
            id: 'cohort-dict',
            title: '变量字典',
            totalVariables: 2,
            matchedVariables: 2,
            returnedVariables: 2,
            offset: 0,
            limit: 100,
            truncated: false,
            defaultMissingCodes: [{ code: -4, label: '不适用' }, { code: 99, label: '未知' }],
            groups: ['基础信息'],
            variables: [
              { name: 'AGE', label: '年龄', labelEn: 'Age', group: '基础信息', dataType: 'integer' },
              { name: 'SITE', label: '中心编码', labelEn: 'Site', group: '基础信息', dataType: 'categorical' },
            ],
          },
          variableDictionaries: [
            { id: 'cohort-dict', title: '变量字典', totalVariables: 2, defaultMissingCodeCount: 2 },
          ],
          warnings: [],
        });
      }
      if (url.includes('/query')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        queryPayloads.push(parsed);
        return jsonResponse({
          ok: true,
          cached: false,
          stale: false,
          fingerprint,
          analysisIndexFingerprint: 'idx-fp-v2',
          excludeSemanticMissing: parsed.excludeSemanticMissing !== false,
          card: {
            ...SAMPLE_QUERIED_CARD,
            id: String(parsed.reportId),
            fingerprint,
            span: 'wide',
            stageViewId: 'cohort-main',
            subscribesTo: {
              sharedFilters: ['site', 'age_band'],
              focusEntity: true,
              focusEntityKey: 'subject_id',
              respectsSemanticMissing: true,
            },
            excludeSemanticMissing: parsed.excludeSemanticMissing !== false,
          },
          warnings: [],
        });
      }
      return jsonResponse({}, 404);
    },
  });

  const store = createSessionStageStore(transport, {
    cacheTtlMs: 60_000,
    now: () => now,
  });

  // 1. Initial load hydrates /2 metadata; within TTL second load hits store cache (0 extra HTTP calls)
  await store.getState().loadWorkspaceStage('ws-cohort');
  assert.equal(listCalls, 1);
  const slice = store.getState().getWorkspaceSlice('ws-cohort');
  assert.equal(slice.stageViews.length, 1);
  assert.equal(slice.activeStageViewId, 'cohort-main');
  assert.equal(slice.sharedFilterDefs.length, 2);
  assert.equal(slice.focusEntityKey, 'subject_id');
  assert.equal(slice.excludeSemanticMissingDefault, true);
  assert.equal(slice.analysisIndexFingerprint, 'idx-fp-v2');
  assert.equal(slice.analysisIndexes.length, 1);
  assert.equal(slice.variableDictionary?.variables.length, 2);
  assert.equal(slice.cards[0]?.span, 'wide');

  now += 5_000;
  await store.getState().loadWorkspaceStage('ws-cohort');
  assert.equal(listCalls, 1, 'Within TTL, loadWorkspaceStage must serve from store cache');

  // Separate workspace has its own isolated cache entry
  await store.getState().loadWorkspaceStage('ws-b');
  assert.equal(listCalls, 2);

  // 2. Linked query forwards sharedFilters + focusedEntity + excludeSemanticMissing and caches by canonical scope
  await store.getState().setSharedFilters('ws-cohort', { site: ['S1'], age_band: { min: 40, max: 80 } }, { refresh: false });
  await store.getState().setFocusedEntity('ws-cohort', { key: 'subject_id', value: 'SUBJ-01', label: 'SUBJ-01' }, { refresh: false });

  await store.getState().queryReportCard('ws-cohort', 'cohort-overview', { filters: { env: 'prod' } });
  assert.equal(queryPayloads.length, 1);
  assert.deepEqual(queryPayloads[0]?.sharedFilters, { site: ['S1'], age_band: { min: 40, max: 80 } });
  assert.deepEqual(queryPayloads[0]?.focusedEntity, { key: 'subject_id', value: 'SUBJ-01', label: 'SUBJ-01' });
  assert.equal(queryPayloads[0]?.excludeSemanticMissing, true);

  // Identical scope hits store query cache (0 extra fetches)
  await store.getState().queryReportCard('ws-cohort', 'cohort-overview', { filters: { env: 'prod' } });
  assert.equal(queryPayloads.length, 1);

  // Toggling excludeSemanticMissing misses cache and forwards false
  await store.getState().setExcludeSemanticMissing('ws-cohort', false, { refresh: false });
  await store.getState().queryReportCard('ws-cohort', 'cohort-overview', { filters: { env: 'prod' } });
  assert.equal(queryPayloads.length, 2);
  assert.equal(queryPayloads[1]?.excludeSemanticMissing, false);

  // Explicit forceRefresh bypasses store query cache
  await store.getState().queryReportCard('ws-cohort', 'cohort-overview', { filters: { env: 'prod' }, forceRefresh: true });
  assert.equal(queryPayloads.length, 3);

  // 3. Non-blocking staleness detection: `/list` fingerprint change marks card stale while retaining rendered payload & NEVER auto-rerunning `/query`
  fingerprint = '2000:8192';
  await store.getState().loadWorkspaceStage('ws-cohort', { forceRefresh: true });
  assert.equal(listCalls, 3);
  assert.equal(queryPayloads.length, 3, 'Staleness detection must NOT auto-rerun /query');
  const staleCard = store.getState().getWorkspaceSlice('ws-cohort').cards.find((c) => c.id === 'cohort-overview');
  assert.equal(staleCard?.stale, true);
  assert.equal(staleCard?.table?.totalRows, 2, 'Cached rendered table must remain visible while stale');
  assert.equal(staleCard?.fingerprint, '2000:8192');

  // Explicit query refreshes stale card and clears `stale`
  await store.getState().queryReportCard('ws-cohort', 'cohort-overview', { filters: { env: 'prod' } });
  assert.equal(queryPayloads.length, 4);
  const freshCard = store.getState().getWorkspaceSlice('ws-cohort').cards.find((c) => c.id === 'cohort-overview');
  assert.equal(freshCard?.stale, false);

  // 4. After TTL expires, loadWorkspaceStage refetches
  now += 70_000;
  await store.getState().loadWorkspaceStage('ws-cohort');
  assert.equal(listCalls, 4);
});

test('createHttpWorkspaceReportsTransport fetchDataSlice and saveView normalize responses and fail closed on 403/unsafe payloads', async () => {
  const seenCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const transport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenCalls.push({ url, body });
      if (url.endsWith('/data-slice')) {
        if (body.path === 'datasets/symlink-escape.csv') {
          return jsonResponse({ error: 'symlink targets are not permitted' }, 403);
        }
        return jsonResponse({
          ok: true,
          sourceKind: 'file',
          path: 'datasets/cohort.csv',
          format: 'csv',
          fingerprint: '100:65536',
          columns: ['id', 'score'],
          schema: [
            { name: 'id', type: 'string', nullable: false },
            { name: 'score', type: 'number', nullable: false, min: 0.1, max: 0.9 },
          ],
          rows: [{ id: '001', score: 0.85 }],
          totalRows: 500,
          returnedRows: 1,
          offset: 0,
          limit: 200,
          truncated: true,
          warnings: [],
        });
      }
      if (url.endsWith('/save-view')) {
        return jsonResponse(
          {
            ok: true,
            viewId: String(body.viewId),
            relativePath: `.phytory/views/${String(body.viewId)}.json`,
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    },
  });

  const sliceOk = await transport.fetchDataSlice!({
    workspaceId: 'ws-1',
    path: 'datasets/cohort.csv',
    limit: 200,
    offset: 0,
  });
  assert.equal(sliceOk.ok, true);
  assert.deepEqual(sliceOk.columns, ['id', 'score']);
  assert.equal(sliceOk.rows.length, 1);
  assert.equal(sliceOk.totalRows, 500);
  assert.equal(sliceOk.schema[1]?.type, 'number');

  const sliceBlocked = await transport.fetchDataSlice!({
    workspaceId: 'ws-1',
    path: 'datasets/symlink-escape.csv',
  });
  assert.equal(sliceBlocked.ok, false);
  assert.equal(sliceBlocked.status, 403);
  assert.match(sliceBlocked.error ?? '', /symlink/i);

  const unconfirmedView = await transport.saveView!({
    workspaceId: 'ws-1',
    viewId: 'cohort-overview',
    view: { title: 'Cohort' },
    confirmed: false,
  });
  assert.equal(unconfirmedView.ok, false);

  const savedView = await transport.saveView!({
    workspaceId: 'ws-1',
    viewId: 'cohort-overview',
    view: {
      title: 'Cohort Overview',
      blocks: [{ id: 's1', kind: 'summary', markdown: 'ok' }],
    },
    confirmed: true,
  });
  assert.equal(savedView.ok, true);
  assert.equal(savedView.relativePath, '.phytory/views/cohort-overview.json');
  assert.equal(seenCalls.length, 3);

  // Real host handler parity over mkdtemp workspace (replacing retired createMemoryWorkspaceReportsTransport)
  const rootDir = await mkdtemp(join(tmpdir(), 'phytory-reports-client-host-'));
  try {
    const wsDir = join(rootDir, 'ws-1');
    const artifactDir = join(wsDir, '.phytory', 'artifacts', 'vortex-sim');
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      join(artifactDir, 'index.html'),
      '<!doctype html><html><head><title>二维涡量场微应用</title></head><body><canvas id="c"></canvas></body></html>',
      'utf8',
    );
    await writeFile(join(artifactDir, 'app.js'), 'const RE = 1200;\n', 'utf8');

    const reportsMod = (await import(new URL('../../dsh/workspace-reports.mjs', import.meta.url).href)) as {
      createWorkspaceReportsHandler: (ctx: unknown, config?: Record<string, unknown>) => (req: unknown, res: unknown) => Promise<void>;
    };
    const genMod = (await import(new URL('../../dsh/generative-artifacts.mjs', import.meta.url).href)) as {
      createGenerativeArtifactsService: (ctx: unknown, config?: Record<string, unknown>) => { dispose: () => Promise<void> };
      createGenerativeArtifactsHandler: (ctx: unknown, config?: Record<string, unknown>, svc?: unknown) => (req: unknown, res: unknown) => Promise<void>;
    };
    const ctx = {
      workspaceRegistry: {
        get: (id: string) => (id === 'ws-1' ? { id, path: wsDir } : undefined),
      },
    };
    const artifactService = genMod.createGenerativeArtifactsService(ctx, { stateDir: join(rootDir, 'state') });
    const reportsHandler = reportsMod.createWorkspaceReportsHandler(ctx, {
      generativeArtifactsService: artifactService,
    });
    const artifactsHandler = genMod.createGenerativeArtifactsHandler(
      ctx,
      { stateDir: join(rootDir, 'state') },
      artifactService,
    );

    const realHostTransport = createHttpWorkspaceReportsTransport({
      fetchImpl: async (input, init) => {
        const parsed = new URL(String(input), 'http://127.0.0.1:3080');
        const method = (init?.method ?? 'GET').toUpperCase();
        const rawBody = typeof init?.body === 'string' ? init.body : null;
        const req = Readable.from(rawBody === null ? [] : [rawBody]) as Readable & {
          method: string;
          url: string;
          headers: Record<string, string>;
        };
        req.method = method;
        req.url = `${parsed.pathname}${parsed.search}`;
        req.headers = {
          host: '127.0.0.1:3080',
          ...(method !== 'GET' ? { origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' } : {}),
        };
        const chunks: Buffer[] = [];
        let status = 200;
        let headers: Record<string, string> = {};
        const res = {
          writeHead(s: number, h: Record<string, string> = {}) {
            status = s;
            headers = h;
          },
          end(chunk?: string | Buffer) {
            if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          },
        };
        const targetHandler = parsed.pathname.includes('/generative-artifacts/')
          ? artifactsHandler
          : reportsHandler;
        await targetHandler(req, res);
        return new Response(Buffer.concat(chunks).toString('utf8'), { status, headers });
      },
    });

    const hostBad = await realHostTransport.saveView!({
      workspaceId: 'ws-1',
      viewId: 'cohort-overview',
      view: { title: 'Missing Content', unknownField: true },
      confirmed: true,
    });
    assert.equal(hostBad.ok, false);
    assert.equal(hostBad.status, 400);

    const hostReserved = await realHostTransport.saveView!({
      workspaceId: 'ws-1',
      viewId: 'stage',
      view: { kind: 'generative_artifact', artifactId: 'vortex-sim', title: 'Reserved' },
      confirmed: true,
    });
    assert.equal(hostReserved.ok, false);
    assert.equal(hostReserved.status, 400);

    const hostRouteAOk = await realHostTransport.saveView!({
      workspaceId: 'ws-1',
      viewId: 'cohort-overview',
      view: {
        schema_version: 'phytory-workspace-view/1',
        title: 'Cohort Overview',
        blocks: [{ id: 's1', kind: 'summary', markdown: 'ok' }],
        updatedAt: '2026-12-14T22:00:00.000Z',
      },
      confirmed: true,
    });
    assert.equal(hostRouteAOk.ok, true);
    assert.equal(hostRouteAOk.status, 201);

    // Inspect, edit, rollback, and save micro-app view via unified stage transport
    const inspectedV1 = await realHostTransport.inspectArtifact!({
      workspaceId: 'ws-1',
      artifactId: 'vortex-sim',
    });
    assert.equal(inspectedV1.ok, true);
    if (inspectedV1.ok) assert.equal(inspectedV1.artifact.revision, 1);

    await writeFile(join(artifactDir, 'app.js'), 'const RE = 4800;\n', 'utf8');
    const listed = await realHostTransport.listArtifacts!({ workspaceId: 'ws-1' });
    assert.equal(listed.ok, true);
    if (listed.ok) assert.equal(listed.artifacts[0]?.revision, 2);

    const rolled = await realHostTransport.rollbackArtifact!({
      workspaceId: 'ws-1',
      artifactId: 'vortex-sim',
      targetRevision: 1,
    });
    assert.equal(rolled.ok, true);
    if (rolled.ok) assert.equal(rolled.restoredFromRevision, 1);

    const hostRouteBOk = await realHostTransport.saveView!({
      workspaceId: 'ws-1',
      viewId: 'vortex-sim-saved',
      view: {
        kind: 'generative_artifact',
        artifactId: 'vortex-sim',
        title: '已保存涡量场微应用',
      },
      confirmed: true,
    });
    assert.equal(hostRouteBOk.ok, true);
    assert.equal(hostRouteBOk.relativePath, '.phytory/views/vortex-sim-saved.json');

    await artifactService.dispose();
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
