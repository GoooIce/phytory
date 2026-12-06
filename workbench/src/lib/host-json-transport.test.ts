import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HostApiError,
  createHostJsonTransport,
  createMemoryHostJsonTransport,
  hostRequestJson,
} from './host-json-transport.ts';
import {
  DomainDocConflictError,
  applyDomainDocProposalApi,
  graduateFogItemApi,
} from './phytory-planning-client.ts';
import {
  OpenDecisionsBlockError,
  inspectEffortForSpecApi,
} from './phytory-spec-tickets-client.ts';
import { analyzeTriageApi } from './phytory-triage-client.ts';

test('createHostJsonTransport applies same-origin, no-store, JSON headers, and preserves HostApiError status/code/details', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const transport = createHostJsonTransport({
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : String(input);
      calls.push({ url, init });
      if (url.endsWith('/ok')) {
        return new Response(JSON.stringify({ ok: true, count: 3 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/conflict')) {
        return new Response(
          JSON.stringify({
            error: '版本冲突',
            code: 'ETAG_CONFLICT',
            diskEtag: 'etag-99',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('<html>502 Bad Gateway</html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      });
    },
  });

  const okRes = await transport.requestJson<{ ok: boolean; count: number }>('/thoughtdag/api/phytory/ok', {
    method: 'POST',
    json: { workspaceId: 'ws-1' },
    headers: { 'x-trace-id': 'tr-1' },
  });
  assert.deepEqual(okRes, { ok: true, count: 3 });
  assert.equal(calls[0].init?.credentials, 'same-origin');
  assert.equal(calls[0].init?.cache, 'no-store');
  assert.deepEqual(calls[0].init?.headers, {
    'content-type': 'application/json',
    'x-trace-id': 'tr-1',
  });
  assert.equal(calls[0].init?.body, JSON.stringify({ workspaceId: 'ws-1' }));

  await assert.rejects(
    () => transport.requestJson('/thoughtdag/api/phytory/conflict'),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'ETAG_CONFLICT');
      assert.equal(error.message, '版本冲突');
      assert.equal(error.details?.diskEtag, 'etag-99');
      return true;
    },
  );

  // GET request without body must not inject content-type header
  assert.deepEqual(calls[1].init?.headers, {});

  await assert.rejects(
    () => hostRequestJson('/thoughtdag/api/phytory/bad-gateway', {
      transport,
      fallbackErrorPrefix: '宿主网关异常',
    }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 502);
      assert.equal(error.code, undefined);
      assert.equal(error.details, undefined);
      assert.equal(error.message, '宿主网关异常（HTTP 502）');
      return true;
    },
  );
});

test('createMemoryHostJsonTransport exercises domain conflict error mappers and route assertions without touching global fetch', async () => {
  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory/domain-docs/apply': {
      status: 409,
      body: {
        error: '术语表存在冲突条目',
        code: 'DOMAIN_DOC_CONFLICT',
        target: 'glossary',
        conflicts: [{ kind: 'term', existing: 'Foo', proposed: 'Bar' }],
        requiresAuthorization: 'authorizeRevision',
      },
    },
    'POST /thoughtdag/api/phytory/wayfinder/fog/graduate': {
      status: 422,
      body: {
        error: '雾区条目不存在',
        code: 'FOG_ITEM_NOT_FOUND',
      },
    },
    'POST /thoughtdag/api/phytory/spec-tickets/inspect-effort': {
      status: 409,
      body: {
        error: '仍有未关闭决策票',
        code: 'OPEN_DECISIONS_REMAIN',
        effortId: 'eff-1',
        effortSlug: 'wayfinder-demo',
        effortTitle: '破雾演示',
        openTickets: [{ id: 'dec-1', title: '选型', decisionType: 'research', claimedBy: null }],
        fogItems: [{ id: 'fog-1', text: '延迟边界' }],
        resolvedCount: 2,
      },
    },
    'POST /thoughtdag/api/phytory-triage/analyze': {
      status: 500,
      rawText: 'upstream unavailable',
    },
  });

  await assert.rejects(
    () => applyDomainDocProposalApi(
      'ws-1',
      {
        target: 'glossary',
        operation: 'add',
        term: 'Bar',
        definition: 'desc',
        avoid: [],
      } as never,
      { transport },
    ),
    (error: unknown) => {
      assert.ok(error instanceof DomainDocConflictError);
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'DOMAIN_DOC_CONFLICT');
      assert.equal(error.target, 'glossary');
      assert.equal(error.conflicts.length, 1);
      assert.equal(error.requiresAuthorization, 'authorizeRevision');
      return true;
    },
  );

  await assert.rejects(
    () => graduateFogItemApi('ws-1', { effortId: 'eff-1', fogItemId: 'fog-x' }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 422);
      assert.equal(error.code, 'FOG_ITEM_NOT_FOUND');
      return true;
    },
  );

  await assert.rejects(
    () => inspectEffortForSpecApi('ws-1', { effortIdOrSlug: 'eff-1' }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof OpenDecisionsBlockError);
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'OPEN_DECISIONS_REMAIN');
      assert.equal(error.effortId, 'eff-1');
      assert.equal(error.openTickets.length, 1);
      assert.equal(error.resolvedCount, 2);
      return true;
    },
  );

  await assert.rejects(
    () => analyzeTriageApi('ws-1', { title: '报错线索' }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 500);
      assert.equal(error.message, '接诊请求失败（HTTP 500）');
      return true;
    },
  );

  assert.equal(transport.requests.length, 4);
  assert.equal(transport.requests[0].credentials, 'same-origin');
  assert.equal(transport.requests[0].cache, 'no-store');
  transport.clearRequests();
  assert.equal(transport.requests.length, 0);
});
