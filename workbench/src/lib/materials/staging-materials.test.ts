import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { createInMemoryMaterialsHost } from './host.ts';
import {
  STAGING_MATERIALS_API,
  deleteStagingMaterial,
  listStagingMaterials,
  readStagingMaterial,
  saveStagingMaterial,
} from './staging-materials.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('staging-materials client matches workbench-state host POST/GET/DELETE contract', async () => {
  interface StoredEntry {
    item: Record<string, unknown>;
    content?: string;
    pngBase64?: string;
  }
  const stored = new Map<string, StoredEntry>();
  const requests: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    const parsedBody = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    requests.push({ method, path: url.pathname + url.search, ...(parsedBody ? { body: parsedBody } : {}) });

    if (url.pathname === STAGING_MATERIALS_API && method === 'POST' && parsedBody) {
      const id = String(parsedBody.id);
      const kind = parsedBody.kind === 'png' ? 'png' : 'markdown';
      const item: Record<string, unknown> = {
        id,
        kind,
        file: `${id}.${kind === 'png' ? 'png' : 'md'}`,
        bytes: 42,
        createdAt: '2026-11-28T00:00:00.000Z',
        provenance: parsedBody.provenance ?? {},
        metadata: parsedBody.metadata ?? {},
      };
      const entry: StoredEntry = {
        item,
        ...(kind === 'markdown' ? { content: String(parsedBody.content ?? '') } : {
          pngBase64: String(parsedBody.pngDataUrl ?? parsedBody.pngBase64 ?? '').replace(/^data:image\/png;base64,/, ''),
        }),
      };
      stored.set(id, entry);
      return Response.json({ schemaVersion: 1, item }, { status: 201 });
    }
    if (url.pathname === STAGING_MATERIALS_API && method === 'GET') {
      return Response.json({ schemaVersion: 1, items: [...stored.values()].map((entry) => entry.item) });
    }
    if (url.pathname.startsWith(`${STAGING_MATERIALS_API}/`) && method === 'GET') {
      const id = decodeURIComponent(url.pathname.slice(STAGING_MATERIALS_API.length + 1));
      const entry = stored.get(id);
      if (!entry) return Response.json({ error: 'staging material not found' }, { status: 404 });
      return Response.json({
        schemaVersion: 1,
        item: entry.item,
        ...(entry.content !== undefined ? { content: entry.content } : {}),
        ...(entry.pngBase64 !== undefined ? { pngBase64: entry.pngBase64 } : {}),
      });
    }
    if (url.pathname.startsWith(`${STAGING_MATERIALS_API}/`) && method === 'DELETE') {
      const id = decodeURIComponent(url.pathname.slice(STAGING_MATERIALS_API.length + 1));
      const existed = stored.delete(id);
      return existed
        ? Response.json({ schemaVersion: 1, deleted: true, id })
        : Response.json({ error: 'staging material not found' }, { status: 404 });
    }
    return new Response('unexpected', { status: 500 });
  }) as typeof fetch;

  const savedMd = await saveStagingMaterial({
    id: 'stage-1',
    projectId: 'proj-1',
    sourceNodeId: 'node-1',
    kind: 'text',
    content: 'Unbound PDF excerpt text',
    provenance: { filename: 'paper.pdf', page: 2 },
  });
  assert.equal(savedMd.id, 'stage-1');
  assert.equal(savedMd.projectId, 'proj-1');
  assert.equal(savedMd.sourceNodeId, 'node-1');
  assert.equal(savedMd.kind, 'text');
  assert.equal(savedMd.content, 'Unbound PDF excerpt text');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].body?.kind, 'markdown');
  assert.deepEqual(requests[0].body?.metadata, { projectId: 'proj-1', sourceNodeId: 'node-1' });

  const savedPng = await saveStagingMaterial({
    id: 'stage-png',
    projectId: 'proj-2',
    kind: 'image',
    pngDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  });
  assert.equal(savedPng.kind, 'image');
  assert.equal(requests[1].body?.kind, 'png');

  const proj1Items = await listStagingMaterials('proj-1');
  assert.deepEqual(proj1Items.map((item) => item.id), ['stage-1']);

  const readMd = await readStagingMaterial('stage-1');
  assert.equal(readMd?.content, 'Unbound PDF excerpt text');
  const readPng = await readStagingMaterial('stage-png');
  assert.equal(readPng?.pngDataUrl, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(await readStagingMaterial('missing'), null);

  assert.equal(await deleteStagingMaterial('stage-1'), true);
  assert.equal(await deleteStagingMaterial('stage-1'), false);
  assert.deepEqual(await listStagingMaterials('proj-1'), []);
});

test('staging-materials client degrades gracefully when host endpoint returns 404', async () => {
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;
  assert.deepEqual(await listStagingMaterials('proj-1'), []);
  assert.equal(await readStagingMaterial('stage-1'), null);
  assert.equal(await deleteStagingMaterial('stage-1'), false);
});

test('staging-materials helpers delegate cleanly to an injected MaterialsHost', async () => {
  const host = createInMemoryMaterialsHost();
  await saveStagingMaterial({ id: 'mem-1', projectId: 'p-mem', kind: 'text', content: 'via host' }, host);
  assert.equal((await listStagingMaterials('p-mem', host)).length, 1);
  assert.equal((await readStagingMaterial('mem-1', host))?.content, 'via host');
  assert.equal(await deleteStagingMaterial('mem-1', host), true);
  assert.equal(host.calls.saveStagingMaterial, 1);
});
