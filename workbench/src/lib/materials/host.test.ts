import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { test } from 'node:test';
// @ts-expect-error host route module is plain ESM without .d.mts declarations
import { createDbProbeHandler } from '../../../dsh/db-probe.mjs';
// @ts-expect-error host route module is plain ESM without .d.mts declarations
import { createMaterialsHandler } from '../../../dsh/materials.mjs';
// @ts-expect-error host route module is plain ESM without .d.mts declarations
import { createWorkbenchStateHandler } from '../../../dsh/workbench-state.mjs';
import { createHttpMaterialsHost } from '../host-bridge.ts';
import { reconcileAndGateReferenceSources } from '../canvas-turn/index.ts';
import { decodeGraph } from '../model.ts';
import { persistExcerptToHost } from '../pending-excerpts.ts';
import { prepareResearchSubmission } from '../structured-research/index.ts';
import { createTestCanvasTurnEnv } from '../test-adapters.ts';
import { createInMemoryMaterialsHost } from './host.ts';
import { syncCompanionMarkdownCache } from './ooxml-cache.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { hydrateNodeSkeletonForSubmission } from './skeleton-hydration.ts';

function createNodeHandlerFetch(routes: Array<{ prefix: string; handler: (req: unknown, res: unknown) => Promise<unknown> }>) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const urlPath = new URL(urlStr, 'http://localhost:3080').pathname;
    const method = (init?.method ?? 'GET').toUpperCase();
    const rawBody = init?.body;
    const bodyBuf = rawBody === undefined || rawBody === null
      ? null
      : Buffer.isBuffer(rawBody)
        ? rawBody
        : rawBody instanceof Uint8Array
          ? Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
          : rawBody instanceof ArrayBuffer
            ? Buffer.from(rawBody)
            : Buffer.from(String(rawBody), 'utf8');

    const req = (bodyBuf ? Readable.from([bodyBuf]) : {}) as Record<string, unknown>;
    req.method = method;
    req.url = urlStr;
    const incomingHeaders = init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
      ? init.headers
      : {};
    req.headers = {
      host: 'localhost:3080',
      ...(method !== 'GET' ? { origin: 'http://localhost:3080' } : {}),
      ...Object.fromEntries(Object.entries(incomingHeaders).map(([k, v]) => [k.toLowerCase(), String(v)])),
    };

    const res = {
      status: 0,
      headers: {} as Record<string, string>,
      raw: Buffer.alloc(0) as Buffer<ArrayBufferLike>,
      writeHead(s: number, h: Record<string, string>) {
        this.status = s;
        this.headers = Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
      },
      end(b?: Buffer | string) {
        this.raw = b ? (Buffer.isBuffer(b) ? b : Buffer.from(b)) : Buffer.alloc(0);
      },
    };

    const matched = routes.find((route) => urlPath.startsWith(route.prefix));
    if (matched) {
      await matched.handler(req, res);
    }
    if (res.status === 0) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    }

    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      headers: new Headers(res.headers),
      async json() {
        return JSON.parse(res.raw.toString('utf8'));
      },
      async text() {
        return res.raw.toString('utf8');
      },
      async arrayBuffer() {
        return res.raw.buffer.slice(res.raw.byteOffset, res.raw.byteOffset + res.raw.byteLength);
      },
    } as Response;
  }) as typeof fetch;
}

test('createHttpMaterialsHost exercises real dsh handlers with subarray isolation, oversized cache reason, and zero-session matching', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-materials-host-http-'));
  const wsDir = join(root, 'workspace');
  const stateDir = join(root, 'workbench-state');
  await mkdir(join(wsDir, 'data'), { recursive: true });
  await mkdir(join(wsDir, 'docs'), { recursive: true });
  await writeFile(join(wsDir, 'data', 'counts.csv'), 'gene,val\nA,1\nB,2\n', 'utf8');
  await writeFile(join(wsDir, 'docs', 'notes.md'), '# Notes\nLine 2\n', 'utf8');

  const bigPath = join(wsDir, 'docs', 'huge.docx');
  await writeFile(bigPath, Buffer.from('seed'));
  await truncate(bigPath, 64 * 1024 * 1024 + 1);

  const dbPath = join(wsDir, 'data', 'study.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE samples (id INTEGER PRIMARY KEY, gene TEXT); INSERT INTO samples (gene) VALUES (\'TP53\');');
  db.close();

  t.after(() => rm(root, { recursive: true, force: true }));

  const ctx = {
    workspaceRegistry: {
      get: (id: string) => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  };
  const materialsHandler = createMaterialsHandler(ctx);
  const dbProbeHandler = createDbProbeHandler(ctx);
  const stateHandler = createWorkbenchStateHandler({ stateDir });

  const host = createHttpMaterialsHost({
    fetchImpl: createNodeHandlerFetch([
      { prefix: '/thoughtdag/api/materials/db-probe', handler: dbProbeHandler },
      { prefix: '/thoughtdag/api/materials/', handler: materialsHandler },
      { prefix: '/thoughtdag/api/workbench/state', handler: stateHandler },
    ]),
    getHostBridge: () => ({
      listWorkspaces: () => [{ workspaceId: 'ws-1', title: 'Test WS', path: wsDir, sessionIds: [] }],
      listFileReferences: async () => ({ available: false, reason: 'no-session', items: [] }),
    }),
  });

  // 1. tree & search
  const tree = await host.listWorkspaceTree('ws-1', { path: '' });
  assert.equal(tree.ok, true);
  assert.deepEqual(tree.entries.map((entry) => entry.path).sort(), ['data', 'docs']);

  const search = await host.searchWorkspaceFiles('ws-1', 'counts');
  assert.equal(search.ok, true);
  assert.deepEqual(search.items.map((item) => item.path), ['data/counts.csv']);

  // 2. zero-session findWorkspaceMatches falls back via searchWorkspaceFiles
  const match = await host.findWorkspaceMatches('ws-1', 'counts.csv', false);
  assert.deepEqual(match, {
    status: 'matched',
    workspacePath: 'data/counts.csv',
    candidates: ['data/counts.csv'],
  });

  // 3. workspace-bytes + stat
  const bytesRes = await host.readWorkspaceBytes({ workspaceId: 'ws-1', path: 'data/counts.csv', offset: 0, length: 8 });
  assert.equal(bytesRes.ok, true);
  assert.equal(Buffer.from(bytesRes.bytes!).toString('utf8'), 'gene,val');
  assert.equal(bytesRes.truncated, true);
  assert.match(bytesRes.sha256!, /^[a-f0-9]{64}$/);

  const statNoHash = await host.statWorkspacePaths('ws-1', ['data/counts.csv', 'missing.csv'], { includeHash: false });
  assert.equal(statNoHash.ok, true);
  assert.equal(statNoHash.items[0].exists, true);
  assert.equal(statNoHash.items[0].sha256, undefined);
  assert.equal(statNoHash.items[1].exists, false);

  const badStat = await host.statWorkspacePaths('ws-1', null as unknown as string[]);
  assert.equal(badStat.ok, false);
  assert.equal(badStat.status, 400);

  // 4. imports with non-zero byteOffset subarray must upload only the slice
  const backing = new Uint8Array(Buffer.from('XXXXhello-subarrayYYYY'));
  const slice = backing.subarray(4, 18);
  const impRes = await host.importExternalFile({
    workspaceId: 'ws-1',
    filename: 'slice.txt',
    bytes: slice,
  });
  assert.equal(impRes.ok, true);
  assert.equal(impRes.size, 14);
  const importedDisk = await readFile(join(wsDir, impRes.relativePath!), 'utf8');
  assert.equal(importedDisk, 'hello-subarray');

  const badImport = await host.importExternalFile({
    workspaceId: 'ws-1',
    filename: 'bad.txt',
    bytes: 'not-bytes' as unknown as Uint8Array,
  });
  assert.equal(badImport.ok, false);
  assert.equal(badImport.status, 400);

  // 5. source-cache PUT/GET + oversized reason preservation + client 400 checks
  const badCacheGet = await host.readSourceCache({ workspaceId: 'ws-1' });
  assert.equal(badCacheGet.ok, false);
  assert.equal(badCacheGet.status, 400);

  const badCachePut = await host.writeSourceCache({
    workspaceId: 'ws-1',
    sourceSha256: '',
    content: 'x',
  });
  assert.equal(badCachePut.ok, false);
  assert.equal(badCachePut.status, 400);

  const putRes = await host.writeSourceCache({
    workspaceId: 'ws-1',
    sourceSha256: bytesRes.sha256!,
    sourcePath: 'data/counts.csv',
    content: '# Counts\n',
    format: 'docx',
  });
  assert.equal(putRes.ok, true);
  const getHit = await host.readSourceCache({
    workspaceId: 'ws-1',
    sha256: bytesRes.sha256!,
    sourcePath: 'data/counts.csv',
  });
  assert.equal(getHit.ok, true);
  assert.equal(getHit.hit, true);
  assert.equal(getHit.stale, false);
  assert.equal(getHit.content, '# Counts\n');

  const oversized = await host.readSourceCache({
    workspaceId: 'ws-1',
    sha256: 'a'.repeat(64),
    sourcePath: 'docs/huge.docx',
  });
  assert.equal(oversized.ok, true);
  assert.equal(oversized.hit, false);
  assert.equal(oversized.stale, true);
  assert.equal(oversized.reason, 'source_too_large_to_hash');

  // 6. excerpts
  const excerptRes = await host.persistExcerpt('ws-1', {
    excerptId: 'ex-1',
    sourceNodeId: 'src-1',
    kind: 'text',
    content: 'Important finding.',
    provenance: { filename: 'notes.md' },
    createdAt: '2026-12-01T00:00:00Z',
  });
  assert.equal(excerptRes.ok, true);
  if (excerptRes.ok) {
    assert.equal(excerptRes.relativePath, '.phytory/materials/excerpt-ex-1.md');
  }

  // 7. workspace-read
  const readText = await host.readWorkspaceText({ workspaceId: 'ws-1', path: 'docs/notes.md' });
  assert.equal(readText.ok, true);
  assert.equal(readText.content, '# Notes\nLine 2\n');

  // 8. open-path validation
  const badOpen = await host.openWorkspacePath({ workspaceId: '' });
  assert.equal(badOpen.ok, false);
  assert.equal(badOpen.status, 400);

  // 9. db-probe + AbortSignal propagation
  const probeOk = await host.probeDatabase('ws-1', 'data/study.sqlite');
  assert.equal(probeOk.ok, true);
  if (probeOk.ok) {
    assert.equal(probeOk.engine, 'sqlite');
    assert.equal(probeOk.tables[0].name, 'samples');
  }
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    host.probeDatabase('ws-1', 'data/study.sqlite', { signal: ac.signal }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
  );

  // 10. staging-materials CRUD
  const saved = await host.saveStagingMaterial({
    id: 'stage-1',
    projectId: 'proj-1',
    sourceNodeId: 'node-1',
    kind: 'text',
    content: 'Staged markdown',
    provenance: { page: 1 },
  });
  assert.equal(saved.id, 'stage-1');
  assert.equal((await host.listStagingMaterials('proj-1')).length, 1);
  assert.equal((await host.readStagingMaterial('stage-1'))?.content, 'Staged markdown');
  assert.equal(await host.deleteStagingMaterial('stage-1'), true);
  assert.equal((await host.listStagingMaterials('proj-1')).length, 0);
});

test('createHttpMaterialsHost attaches timeout signals and degrades gracefully when fetch is unavailable', async () => {
  const capturedSignals: Array<AbortSignal | undefined> = [];
  const hostWithSpy = createHttpMaterialsHost({
    fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedSignals.push(init?.signal ?? undefined);
      return Response.json({ workspaceId: 'ws-1', path: '', entries: [], truncated: false });
    }) as typeof fetch,
  });
  const res = await hostWithSpy.listWorkspaceTree('ws-1');
  assert.equal(res.ok, true);
  assert.ok(capturedSignals[0] instanceof AbortSignal);

  const origFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: undefined });
  try {
    const noFetchHost = createHttpMaterialsHost();
    const tree = await noFetchHost.listWorkspaceTree('ws-1');
    assert.equal(tree.ok, false);
    assert.equal(tree.status, 0);
    assert.ok(tree.error);
  } finally {
    Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: origFetch });
  }
});

test('createInMemoryMaterialsHost enforces path safety, exclusions, real sha256, dedup, stale cache, and stateful staging', async () => {
  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-mem',
      title: 'Memory WS',
      path: '/mem/ws',
      sessionIds: [],
      files: {
        'data/counts.csv': 'gene,val\nA,1\n',
        '.git/HEAD': 'ref: refs/heads/main\n',
        'node_modules/pkg/index.js': 'module.exports = {};\n',
        '.venv/bin/python': '',
        '.DS_Store': 'junk',
      },
      dirs: ['data', 'empty-dir'],
    }],
    databases: {
      'ws-mem:data/study.sqlite': {
        ok: true,
        engine: 'sqlite',
        tables: [{ name: 'samples', kind: 'table', rowCount: 1, columns: [{ name: 'id', type: 'INTEGER' }] }],
        truncated: false,
        warnings: [],
      },
    },
  });

  // Path traversal & control-char validation
  for (const bad of ['../secret.txt', '/etc/passwd', 'a\\b.txt', 'bad\u0000.txt']) {
    const readBad = await host.readWorkspaceBytes({ workspaceId: 'ws-mem', path: bad });
    assert.equal(readBad.ok, false);
    assert.equal(readBad.status, 400);
    const statBad = await host.statWorkspacePaths('ws-mem', [bad]);
    assert.equal(statBad.ok, false);
    assert.equal(statBad.status, 400);
  }

  // .git / node_modules / .venv / .DS_Store excluded
  const tree = await host.listWorkspaceTree('ws-mem', { depth: 4 });
  assert.equal(tree.ok, true);
  assert.deepEqual(
    tree.entries.map((e) => e.path).sort(),
    ['data', 'data/counts.csv', 'empty-dir'],
  );

  const search = await host.searchWorkspaceFiles('ws-mem', '');
  assert.equal(search.ok, true);
  assert.ok(!search.items.some((i) => i.path.includes('.git') || i.path.includes('node_modules') || i.path.includes('.venv') || i.path.includes('.DS_Store')));

  // Zero-session findWorkspaceMatches fallback
  const matched = await host.findWorkspaceMatches('ws-mem', 'counts.csv', false);
  assert.deepEqual(matched, { status: 'matched', workspacePath: 'data/counts.csv', candidates: ['data/counts.csv'] });

  // Defensive cloning + real sha256 + includeHash: false
  const readBytes = await host.readWorkspaceBytes({ workspaceId: 'ws-mem', path: 'data/counts.csv', offset: 0, length: 4 });
  assert.equal(readBytes.ok, true);
  assert.equal(Buffer.from(readBytes.bytes!).toString('utf8'), 'gene');
  assert.equal(readBytes.truncated, true);
  assert.match(readBytes.sha256!, /^[a-f0-9]{64}$/);
  readBytes.bytes![0] = 0; // mutate caller buffer
  const reread = await host.readWorkspaceBytes({ workspaceId: 'ws-mem', path: 'data/counts.csv', offset: 0, length: 4 });
  assert.equal(Buffer.from(reread.bytes!).toString('utf8'), 'gene');

  const statNoHash = await host.statWorkspacePaths('ws-mem', ['data/counts.csv'], { includeHash: false });
  assert.equal(statNoHash.ok, true);
  assert.equal(statNoHash.items[0].exists, true);
  assert.equal(statNoHash.items[0].sha256, undefined);

  // Import deduplication + defensive subarray cloning
  const backing = new Uint8Array(Buffer.from('__payload__'));
  const imp1 = await host.importExternalFile({ workspaceId: 'ws-mem', filename: 'ext.txt', bytes: backing.subarray(2, 9) });
  backing[2] = 88; // mutate source after import
  assert.equal(imp1.ok, true);
  assert.equal(imp1.deduplicated, false);
  assert.match(imp1.relativePath!, /^\.phytory\/runtime\/imports\/ext-[a-f0-9]{12}\.txt$/);
  assert.equal(Buffer.from(host.getFileBytes('ws-mem', imp1.relativePath!)!).toString('utf8'), 'payload');

  const imp2 = await host.importExternalFile({ workspaceId: 'ws-mem', filename: 'ext.txt', bytes: new Uint8Array(Buffer.from('payload')) });
  assert.equal(imp2.ok, true);
  assert.equal(imp2.deduplicated, true);
  assert.equal(imp2.relativePath, imp1.relativePath);

  // Source cache write, hit, stale mismatch
  await host.writeSourceCache({
    workspaceId: 'ws-mem',
    sourceSha256: readBytes.sha256!,
    sourcePath: 'data/counts.csv',
    content: '# Cached counts\n',
    format: 'docx',
  });
  const cacheHit = await host.readSourceCache({ workspaceId: 'ws-mem', sha256: readBytes.sha256!, sourcePath: 'data/counts.csv' });
  assert.equal(cacheHit.ok, true);
  assert.equal(cacheHit.hit, true);
  assert.equal(cacheHit.content, '# Cached counts\n');

  host.seedFile('ws-mem', 'data/counts.csv', 'gene,val\nA,999\n');
  const cacheStale = await host.readSourceCache({ workspaceId: 'ws-mem', sha256: readBytes.sha256!, sourcePath: 'data/counts.csv' });
  assert.equal(cacheStale.ok, true);
  assert.equal(cacheStale.hit, false);
  assert.equal(cacheStale.stale, true);
  assert.equal(cacheStale.expectedSha256, readBytes.sha256);

  // Excerpt, workspace-read, open-path, db-probe, staging
  const ex = await host.persistExcerpt('ws-mem', {
    excerptId: 'ex-mem-1',
    sourceNodeId: 'n-1',
    kind: 'text',
    content: 'Excerpt body',
    provenance: {},
    createdAt: '2026-12-01T00:00:00Z',
  });
  assert.equal(ex.ok, true);
  if (ex.ok) assert.equal(ex.relativePath, '.phytory/materials/excerpt-ex-mem-1.md');
  assert.ok(host.getExcerpt('ws-mem', 'ex-mem-1'));

  const txt = await host.readWorkspaceText({ workspaceId: 'ws-mem', path: 'data/counts.csv' });
  assert.equal(txt.ok, true);
  assert.equal(txt.content, 'gene,val\nA,999\n');

  const opened = await host.openWorkspacePath({ workspaceId: 'ws-mem', path: 'data/counts.csv' });
  assert.equal(opened.ok, true);

  const dbRes = await host.probeDatabase('ws-mem', 'data/study.sqlite');
  assert.equal(dbRes.ok, true);

  await host.saveStagingMaterial({ id: 'st-1', projectId: 'p-1', kind: 'text', content: 'staged' });
  assert.equal((await host.listStagingMaterials('p-1')).length, 1);
  assert.equal((await host.readStagingMaterial('st-1'))?.content, 'staged');
  assert.equal(await host.deleteStagingMaterial('st-1'), true);
  assert.equal(await host.readStagingMaterial('st-1'), null);

  assert.ok(host.calls.statWorkspacePaths >= 2);
  assert.ok(host.calls.importExternalFile >= 2);
});

test('createHttpMaterialsHost normalizes probeDatabase, readWorkspaceText, and openWorkspacePath error responses', async () => {
  let nextResponse: Response | Error = Response.json({ error: '数据库损坏' }, { status: 422 });
  const httpHost = createHttpMaterialsHost({
    fetchImpl: (async () => {
      if (nextResponse instanceof Error) throw nextResponse;
      return nextResponse;
    }) as typeof fetch,
  });

  const probe422 = await httpHost.probeDatabase('ws-1', 'bad.sqlite');
  assert.deepEqual(probe422, { ok: false, status: 422, error: '数据库损坏' });

  nextResponse = new Error('network down');
  const probeNet = await httpHost.probeDatabase('ws-1', 'bad.sqlite');
  assert.deepEqual(probeNet, { ok: false, status: 0, error: 'network down' });

  nextResponse = Response.json({ error: 'target escapes workspace' }, { status: 403 });
  const read403 = await httpHost.readWorkspaceText({ workspaceId: 'ws-1', path: 'escape.md' });
  assert.deepEqual(read403, { ok: false, status: 403, error: 'target escapes workspace' });

  nextResponse = Response.json({ ok: true, workspaceId: 'ws-1', path: 'docs/notes.md', resolvedPath: '/ws/docs/notes.md' });
  const openOk = await httpHost.openWorkspacePath({ workspaceId: 'ws-1', path: 'docs/notes.md' });
  assert.deepEqual(openOk, { ok: true, workspaceId: 'ws-1', path: 'docs/notes.md', resolvedPath: '/ws/docs/notes.md' });
});

test('multi-step Reference Source lifecycle runs end-to-end against createInMemoryMaterialsHost without window or fetch mocks', async () => {
  const docxBuf = await buildTestZip({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>实验方案</w:t></w:r></w:p>
          <w:p><w:r><w:t>低氮条件下根系伸长显著。</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
  });
  const docxBytes = new Uint8Array(docxBuf);
  const csvBytes = new TextEncoder().encode('gene,log2fc\nZm01,2.4\n');
  const host = createInMemoryMaterialsHost({
    workspaces: [{
      workspaceId: 'ws-life',
      title: 'Lifecycle WS',
      path: '/mem/ws-life',
      sessionIds: [],
      files: { 'data/traits.csv': csvBytes },
    }],
  });

  // 1. Import external .docx via host
  const imported = await host.importExternalFile({
    workspaceId: 'ws-life',
    filename: 'protocol.docx',
    bytes: docxBytes,
  });
  assert.equal(imported.ok, true);
  assert.ok(imported.relativePath);
  assert.ok(imported.sha256);

  // 2. Stat both imported .docx and workspace .csv
  const st = await host.statWorkspacePaths('ws-life', [imported.relativePath!, 'data/traits.csv'], { includeHash: true });
  assert.equal(st.ok, true);
  assert.equal(st.items.every((item) => item.exists), true);

  // 3. Hydrate bare nodes via hydrateNodeSkeletonForSubmission + syncCompanionMarkdownCache
  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-docx',
        data: {
          kind: 'file',
          question: 'protocol.docx',
          sourceOrigin: 'imported-copy',
          workspacePath: imported.relativePath,
          workspacePathStatus: 'matched',
          fileVersion: imported.sha256,
          materialPreview: { kind: 'docx', title: 'protocol.docx', size: docxBytes.byteLength },
        },
      },
      {
        id: 'n-csv',
        data: {
          kind: 'file',
          question: 'traits.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/traits.csv',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'table', title: 'traits.csv', size: csvBytes.byteLength },
        },
      },
    ],
    edges: [],
  })!;

  const hydratedDocx = await hydrateNodeSkeletonForSubmission(graph.nodes[0], 'ws-life', { host });
  assert.equal(hydratedDocx.data.companionCachePath, `.phytory/runtime/source-cache/${imported.sha256}.md`);

  const resynced = await syncCompanionMarkdownCache({
    workspaceId: 'ws-life',
    sourceSha256: imported.sha256,
    sourcePath: imported.relativePath,
    format: 'docx',
    markdown: '# Fallback',
    host,
  });
  assert.equal(resynced.synced, true);
  assert.equal(resynced.cacheHit, true);

  // 4. Persist excerpt via host
  const excerptRes = await persistExcerptToHost('ws-life', {
    excerptId: 'ex-life-1',
    projectId: 'p-life',
    sourceNodeId: 'n-docx',
    kind: 'text',
    content: '低氮条件下根系伸长显著。',
    provenance: { filename: 'protocol.docx' },
    createdAt: '2026-12-01T00:00:00Z',
  }, host);
  assert.equal(excerptRes.ok, true);

  // 5. Coordinator pre-submit flush & reconcile seam (no-op flush for already bound) + prepareResearchSubmission
  const prepEnv = createTestCanvasTurnEnv({
    graph: {
      projectId: 'p-life',
      nodes: [hydratedDocx, graph.nodes[1]],
      edges: [],
      phytoryWorkspaceId: 'ws-life',
    },
  });
  try {
    const reconciled = await reconcileAndGateReferenceSources(
      {
        projectId: 'p-life',
        nodeId: 'req-life',
        sourceNodeIds: ['n-docx', 'n-csv'],
        nodes: [hydratedDocx, graph.nodes[1]],
        edges: [],
        workspaceId: 'ws-life',
      },
      { store: prepEnv.store, materials: host },
    );

    const prepared = await prepareResearchSubmission(
      '请结合方案与表型分析',
      reconciled.effectiveNodes,
      ['n-docx', 'n-csv'],
      'ws-life',
      undefined,
      { includeConvention: false, host, driftedNodeIds: reconciled.driftedNodeIds },
    );
    assert.deepEqual(prepared.attachments, []);
    assert.match(prepared.text, new RegExp(`\\.phytory/runtime/source-cache/${imported.sha256}\\.md`));
    assert.match(prepared.text, /@data\/traits\.csv/);
    assert.match(prepared.text, /表头：gene、log2fc/);
    assert.ok(host.calls.statWorkspacePaths >= 2);
    assert.ok(host.calls.readWorkspaceBytes >= 2);
  } finally {
    prepEnv.dispose();
  }
});
