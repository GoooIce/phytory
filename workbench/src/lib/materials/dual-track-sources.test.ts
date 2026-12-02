import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error host route module is plain ESM without .d.mts declarations
import { createMaterialsHandler } from '../../../dsh/materials.mjs';
import { useWorkbench } from '../../store.ts';
import {
  captureDataTransferDrop,
  extractDropMaterialBatches,
  IMPORT_MAX_BYTES_THRESHOLD,
  type DropFileSystemEntryLike,
} from '../canvas-material-import.ts';
import { emptyHistory } from '../history.ts';
import { decodeGraph, encodeGraph } from '../model.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { importBatchToCanvas } from './import-batch.ts';
import {
  evaluateExternalImportThreshold,
  flushPendingImportedCopiesForProject,
  mountWorkspaceReferences,
} from './workspace-reference.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

const idbData = new Map<string, unknown>();
const origIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

Object.defineProperty(globalThis, 'indexedDB', {
  configurable: true,
  value: {
    open: () => {
      const req = {
        result: {
          createObjectStore: () => {},
          transaction: () => {
            const tx: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null };
            const store = {
              transaction: tx,
              get: (key: IDBValidKey) => {
                const r = { result: idbData.get(String(key)), onsuccess: null as (() => void) | null };
                queueMicrotask(() => r.onsuccess?.());
                return r;
              },
              put: (value: unknown, key: IDBValidKey) => {
                idbData.set(String(key), value);
                const r = { result: key, onsuccess: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              },
              delete: (key: IDBValidKey) => {
                idbData.delete(String(key));
                const r = { result: undefined, onsuccess: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              },
            };
            tx.objectStore = () => store;
            return tx;
          },
        },
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  },
});

function setMockWindow(win: Record<string, unknown> | undefined) {
  if (win === undefined) {
    Reflect.deleteProperty(globalThis, 'window');
    return;
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: win });
}

after(() => {
  if (origIndexedDB) Object.defineProperty(globalThis, 'indexedDB', origIndexedDB);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
  if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

beforeEach(() => {
  idbData.clear();
  setMockWindow(undefined);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-dual-track',
    projectName: '双轨测试画布',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: [],
    edges: [],
    history: emptyHistory(),
    revision: 0,
  });
});

function createDirectHostAdapter(wsId: string, wsDir: string) {
  const handler = createMaterialsHandler({
    workspaceRegistry: { get: (id: string) => (id === wsId ? { id: wsId, path: wsDir } : undefined) },
  });

  const dispatch = async (method: string, url: string, body?: Buffer | Uint8Array | string, headers: Record<string, string> = {}) => {
    const buf = body === undefined ? null : Buffer.isBuffer(body) ? body : body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(body, 'utf8');
    const req = (buf ? Readable.from([buf]) : {}) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = {
      host: 'localhost:3080',
      ...(method !== 'GET' ? { origin: 'http://localhost:3080' } : {}),
      ...headers,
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
    await handler(req, res);
    return res;
  };

  return {
    listWorkspaces: () => [{ workspaceId: wsId, title: '测试工作区', path: wsDir, sessionIds: [] }],
    listWorkspaceTree: async (workspaceId: string, options?: { path?: string; depth?: number; limit?: number }) => {
      const params = new URLSearchParams({ workspaceId });
      if (options?.path) params.set('path', options.path);
      if (options?.depth) params.set('depth', String(options.depth));
      if (options?.limit) params.set('limit', String(options.limit));
      const res = await dispatch('GET', `/thoughtdag/api/materials/tree?${params.toString()}`);
      const json = JSON.parse(res.raw.toString('utf8'));
      return res.status === 200 ? { ok: true, ...json } : { ok: false, status: res.status, entries: [], truncated: false, error: json.error };
    },
    statWorkspacePaths: async (workspaceId: string, paths: string[]) => {
      const res = await dispatch(
        'POST',
        '/thoughtdag/api/materials/stat',
        JSON.stringify({ workspaceId, paths }),
        { 'content-type': 'application/json' },
      );
      const json = JSON.parse(res.raw.toString('utf8'));
      return res.status === 200 ? { ok: true, ...json } : { ok: false, status: res.status, items: [], error: json.error };
    },
    importExternalFile: async (input: { workspaceId: string; filename: string; bytes: Uint8Array | ArrayBuffer; bundleDir?: string; relativePath?: string }) => {
      const params = new URLSearchParams({ workspaceId: input.workspaceId, filename: input.filename });
      if (input.bundleDir) params.set('bundleDir', input.bundleDir);
      if (input.relativePath) params.set('relativePath', input.relativePath);
      const buf = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes);
      const res = await dispatch(
        'POST',
        `/thoughtdag/api/materials/imports?${params.toString()}`,
        buf,
        { 'content-type': 'application/octet-stream' },
      );
      const json = JSON.parse(res.raw.toString('utf8'));
      return res.status === 200 ? { ok: true, ...json } : { ok: false, status: res.status, error: json.error };
    },
  };
}

test('model decodeGraph & encodeGraph round-trip ADR-0011 dual-track and reader structural fields', () => {
  const raw = {
    nodes: [{
      id: 'ref-1',
      position: { x: 100, y: 120 },
      data: {
        kind: 'file',
        question: 'protocol.docx',
        attachments: [{ name: 'protocol.docx' }],
        sourceOrigin: 'workspace-ref',
        workspacePath: 'docs/protocol.docx',
        workspacePathStatus: 'missing',
        fileVersion: 'a'.repeat(64),
        encoding: 'gb18030',
        companionCachePath: `.phytory/runtime/source-cache/${'a'.repeat(64)}.md`,
        structuralRange: { pageRanges: [{ start: 2, end: 5 }], activeSheet: 'Sheet1' },
        outline: [{ id: 'h-1', title: 'Introduction', level: 1, page: 1 }],
        lineCount: 128,
        pageCount: 12,
        slideCount: 18,
        staleColumns: [{ sheet: 'Sheet1', missingColumns: ['old_col'], detectedAt: '2026-12-01T00:00:00Z' }],
      },
    }],
    edges: [],
  };

  const decoded = decodeGraph(raw);
  assert.ok(decoded);
  const node = decoded!.nodes[0];
  assert.equal(node.data.sourceOrigin, 'workspace-ref');
  assert.equal(node.data.workspacePathStatus, 'missing');
  assert.equal(node.data.fileVersion, 'a'.repeat(64));
  assert.equal(node.data.encoding, 'gb18030');
  assert.equal(node.data.companionCachePath, `.phytory/runtime/source-cache/${'a'.repeat(64)}.md`);
  assert.deepEqual(node.data.structuralRange, { pageRanges: [{ start: 2, end: 5 }], activeSheet: 'Sheet1' });
  assert.deepEqual(node.data.outline, [{ id: 'h-1', title: 'Introduction', level: 1, page: 1 }]);
  assert.equal(node.data.lineCount, 128);
  assert.equal(node.data.pageCount, 12);
  assert.equal(node.data.slideCount, 18);
  assert.deepEqual(node.data.staleColumns, [{ sheet: 'Sheet1', missingColumns: ['old_col'], detectedAt: '2026-12-01T00:00:00Z' }]);

  const encoded = encodeGraph({ nodes: decoded!.nodes, edges: decoded!.edges }, decoded!);
  const reparsed = decodeGraph(encoded);
  assert.ok(reparsed);
  assert.equal(reparsed!.nodes[0].data.sourceOrigin, 'workspace-ref');
  assert.equal(reparsed!.nodes[0].data.workspacePathStatus, 'missing');
  assert.equal(reparsed!.nodes[0].data.encoding, 'gb18030');
  assert.deepEqual(reparsed!.nodes[0].data.structuralRange, { pageRanges: [{ start: 2, end: 5 }], activeSheet: 'Sheet1' });
});

test('mountWorkspaceReferences mounts workspace files and folders zero-copy without active dsh session, IDB, or runtime imports', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-ws-ref-'));
  const wsDir = join(root, 'ws');
  await mkdir(join(wsDir, 'data', 'sub'), { recursive: true });
  await writeFile(join(wsDir, 'data', 'counts.csv'), 'gene,val\nA,1\n', 'utf8');
  await writeFile(join(wsDir, 'data', 'sub', 'readme.md'), '# Sub\n', 'utf8');
  t.after(() => rm(root, { recursive: true, force: true }));

  const hostAdapter = createDirectHostAdapter('ws-1', wsDir);
  let importCalls = 0;
  setMockWindow({
    __dshThoughtDagHost: {
      researchMaterials: {
        ...hostAdapter,
        importExternalFile: async () => {
          importCalls += 1;
          throw new Error('must not call importExternalFile for workspace references');
        },
      },
    },
  });

  const res = await mountWorkspaceReferences(
    'p-dual-track',
    'ws-1',
    [
      { path: 'data/counts.csv', kind: 'file', size: 13 },
      { path: 'data', kind: 'directory' },
    ],
    { x: 160, y: 120 },
    { layout: 'spread' },
  );

  assert.equal(res.count, 2);
  assert.equal(idbData.size, 0, 'zero-copy workspace ref must not write to IndexedDB');
  assert.equal(importCalls, 0, 'zero-copy workspace ref must not write to .phytory/runtime/imports');

  const nodes = useWorkbench.getState().nodes;
  assert.equal(nodes.length, 2);

  const fileNode = nodes[0];
  assert.equal(fileNode.data.sourceOrigin, 'workspace-ref');
  assert.equal(fileNode.data.workspacePath, 'data/counts.csv');
  assert.equal(fileNode.data.workspacePathStatus, 'matched');
  assert.match(fileNode.data.fileVersion ?? '', /^[a-f0-9]{64}$/);
  assert.equal((fileNode.data.researchFile as { handleId?: string } | undefined)?.handleId, undefined);

  const folderNode = nodes[1];
  assert.equal(folderNode.data.sourceOrigin, 'workspace-ref');
  assert.equal(folderNode.data.workspacePath, 'data');
  assert.equal(folderNode.data.workspacePathStatus, 'matched');
  assert.equal(folderNode.data.entries?.length, 2);
  assert.ok(folderNode.data.entries!.every(entry => entry.handleId === undefined));
});

test('desktop in-workspace drop auto-downgrades to zero-copy workspace-ref; external drop persists to .phytory/runtime/imports/ with dedup and survives card delete', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-desktop-dual-'));
  const wsDir = join(root, 'ws');
  await mkdir(join(wsDir, 'papers'), { recursive: true });
  await writeFile(join(wsDir, 'papers', 'local.pdf'), '%PDF-1.7\nlocal\n', 'utf8');
  t.after(() => rm(root, { recursive: true, force: true }));

  const hostAdapter = createDirectHostAdapter('ws-1', wsDir);
  const inWsFile = new File(['%PDF-1.7\nlocal\n'], 'local.pdf', { type: 'application/pdf' });
  const extFile = new File(['external report body'], 'outside.md', { type: 'text/markdown' });

  setMockWindow({
    __dshThoughtDagHost: { researchMaterials: hostAdapter },
    phytoryDesktop: {
      workspace: {
        resolveDroppedPath: async (file: File) => {
          if (file === inWsFile) {
            return { ok: true, insideWorkspace: true, relativePath: 'papers/local.pdf', kind: 'file', size: inWsFile.size };
          }
          return { ok: true, insideWorkspace: false };
        },
      },
    },
  });

  const result = await importBatchToCanvas([inWsFile, extFile], 'p-dual-track', { x: 100, y: 100 }, { workspaceId: 'ws-1' });
  assert.equal(result.count, 2);
  assert.equal(result.workspaceRefCount, 1);
  assert.equal(result.importedCopyCount, 1);

  const nodes = useWorkbench.getState().nodes;
  const wsRefNode = nodes.find(n => n.data.question === 'local.pdf')!;
  const importedNode = nodes.find(n => n.data.question === 'outside.md')!;

  // In-workspace file became zero-copy workspace-ref (only external file touched IDB)
  assert.equal(wsRefNode.data.sourceOrigin, 'workspace-ref');
  assert.equal(wsRefNode.data.workspacePath, 'papers/local.pdf');
  assert.equal(idbData.size, 1, 'only external copy touches IDB, not in-workspace file');

  // External file persisted under .phytory/runtime/imports/ and gitignore ignores runtime/
  assert.equal(importedNode.data.sourceOrigin, 'imported-copy');
  assert.match(importedNode.data.workspacePath ?? '', /^\.phytory\/runtime\/imports\/outside-[a-f0-9]{12}\.md$/);
  assert.equal(importedNode.data.workspacePathStatus, 'matched');

  const importedDiskPath = join(wsDir, importedNode.data.workspacePath!);
  assert.equal(await readFile(importedDiskPath, 'utf8'), 'external report body');
  const gitignore = await readFile(join(wsDir, '.phytory', '.gitignore'), 'utf8');
  assert.ok(gitignore.split(/\r?\n/).some(line => line.trim() === 'runtime/'));

  // Deleting imported-copy card removes graph node ONLY and preserves disk file
  useWorkbench.getState().deleteNodes([importedNode.id]);
  assert.equal(useWorkbench.getState().nodes.some(n => n.id === importedNode.id), false);
  assert.equal(await readFile(importedDiskPath, 'utf8'), 'external report body', 'deleting imported-copy card must never delete disk copy');
});

test('external folder drop skips .git, node_modules, .venv, .DS_Store and 50 MB / count threshold triggers boundary confirmation with zero writes on cancel', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-threshold-'));
  const wsDir = join(root, 'ws');
  await mkdir(wsDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const hostAdapter = createDirectHostAdapter('ws-1', wsDir);
  let importCalls = 0;
  setMockWindow({
    __dshThoughtDagHost: {
      researchMaterials: {
        ...hostAdapter,
        importExternalFile: async (input: Parameters<typeof hostAdapter.importExternalFile>[0]) => {
          importCalls += 1;
          return hostAdapter.importExternalFile(input);
        },
      },
    },
  });

  const mkFile = (name: string, body = 'x'): DropFileSystemEntryLike => ({
    name,
    isFile: true,
    isDirectory: false,
    file: ok => ok(new File([body], name, { type: 'text/plain' })),
  });
  const mkDir = (name: string, children: DropFileSystemEntryLike[]): DropFileSystemEntryLike => ({
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let done = false;
      return {
        readEntries: ok => {
          if (done) ok([]);
          else {
            done = true;
            ok(children);
          }
        },
      };
    },
  });

  const rootDir = mkDir('dataset', [
    mkFile('keep.csv', 'a,b\n1,2\n'),
    mkFile('.DS_Store', 'junk'),
    mkDir('.git', [mkFile('HEAD', 'ref')]),
    mkDir('node_modules', [mkFile('pkg.js', '1')]),
    mkDir('.venv', [mkFile('pyvenv.cfg', 'home')]),
  ]);

  const captured = captureDataTransferDrop({
    items: [{ kind: 'file', webkitGetAsEntry: () => rootDir, getAsFile: () => null }],
    files: [],
  } as unknown as DataTransfer);

  const batches = await extractDropMaterialBatches(captured);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].items.map(i => i.relativePath), ['dataset/keep.csv']);

  // Oversize file (> 50 MB) triggers boundary confirmation; cancel produces ZERO writes
  const hugeVirtualFile = {
    name: 'huge.bin',
    type: 'application/octet-stream',
    size: IMPORT_MAX_BYTES_THRESHOLD + 1024,
    lastModified: 0,
    arrayBuffer: async () => new ArrayBuffer(16),
  } as unknown as File;

  const thresholdCheck = evaluateExternalImportThreshold([{
    kind: 'single',
    title: 'huge.bin',
    items: [{ file: hugeVirtualFile, name: 'huge.bin', relativePath: 'huge.bin', kind: 'file' }],
  }]);
  assert.equal(thresholdCheck.required, true);
  assert.equal(thresholdCheck.reason, 'size');

  let confirmPrompted = false;
  const cancelled = await importBatchToCanvas([hugeVirtualFile], 'p-dual-track', { x: 50, y: 50 }, {
    workspaceId: 'ws-1',
    onConfirmBoundary: async (need) => {
      confirmPrompted = true;
      assert.equal(need.required, true);
      return false;
    },
  });

  assert.equal(confirmPrompted, true);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.count, 0);
  assert.equal(idbData.size, 0, 'cancelled boundary confirmation must write zero IDB handles');
  assert.equal(importCalls, 0, 'cancelled boundary confirmation must write zero disk files');
  assert.equal(useWorkbench.getState().nodes.length, 0);
});

test('unbound canvas marks external import as local-preview and auto-flushes to .phytory/runtime/imports/ when workspace binds', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-unbound-flush-'));
  const wsDir = join(root, 'ws');
  await mkdir(wsDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const hostAdapter = createDirectHostAdapter('ws-bound', wsDir);

  // 1. Canvas is unbound (no workspaceId)
  const extCsv = new File(['gene,score\nZm1,9.5\n'], 'scores.csv', { type: 'text/csv' });
  const unboundRes = await importBatchToCanvas([extCsv], 'p-dual-track', { x: 80, y: 80 });
  assert.equal(unboundRes.count, 1);
  assert.equal(unboundRes.localPreviewCount, 1);

  const beforeNode = useWorkbench.getState().nodes[0];
  assert.equal(beforeNode.data.sourceOrigin, 'local-preview');
  assert.equal(beforeNode.data.workspacePath, undefined);
  assert.equal(beforeNode.data.workspacePathStatus, 'unmatched');

  // 2. Canvas binds to workspace -> auto-flush writes .phytory/runtime/imports/ and activates @path
  setMockWindow({ __dshThoughtDagHost: { researchMaterials: hostAdapter } });
  const flushed = await flushPendingImportedCopiesForProject('p-dual-track', 'ws-bound');
  assert.equal(flushed.size, 1);

  const afterNode = useWorkbench.getState().nodes[0];
  const flushedPath = flushed.get(beforeNode.id)!;
  assert.match(flushedPath, /^\.phytory\/runtime\/imports\/scores-[a-f0-9]{12}\.csv$/);
  assert.equal(afterNode.data.sourceOrigin, 'imported-copy');
  assert.equal(afterNode.data.workspacePath, flushedPath);
  assert.equal(afterNode.data.workspacePathStatus, 'matched');
  assert.equal(await readFile(join(wsDir, flushedPath), 'utf8'), 'gene,score\nZm1,9.5\n');
});

test('desktop in-workspace folder drop auto-downgrades to zero-copy workspace-ref; unbound external folder flushes on bind; count threshold blocks on cancel', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-folder-dual-'));
  const wsDir = join(root, 'ws');
  await mkdir(join(wsDir, 'exp-in', 'sub'), { recursive: true });
  await writeFile(join(wsDir, 'exp-in', 'a.csv'), 'x\n1\n', 'utf8');
  await writeFile(join(wsDir, 'exp-in', 'sub', 'b.md'), '# B\n', 'utf8');
  t.after(() => rm(root, { recursive: true, force: true }));

  const hostAdapter = createDirectHostAdapter('ws-1', wsDir);
  const inDirHandle = new File([], 'exp-in');
  const childFile = new File(['x\n1\n'], 'a.csv', { type: 'text/csv' });

  setMockWindow({
    __dshThoughtDagHost: { researchMaterials: hostAdapter },
    phytoryDesktop: {
      workspace: {
        resolveDroppedPath: async (file: File) => {
          if (file === inDirHandle) {
            return { ok: true, insideWorkspace: true, relativePath: 'exp-in', kind: 'directory' };
          }
          return { ok: true, insideWorkspace: false };
        },
      },
    },
  });

  const dirRes = await importBatchToCanvas(
    [{
      kind: 'folder',
      title: 'exp-in',
      sourceFile: inDirHandle,
      items: [{ file: childFile, name: 'a.csv', relativePath: 'exp-in/a.csv', kind: 'table' }],
    }],
    'p-dual-track',
    { x: 120, y: 120 },
    { workspaceId: 'ws-1' },
  );
  assert.equal(dirRes.workspaceRefCount, 1);
  assert.equal(idbData.size, 0, 'in-workspace folder drop must not write to IDB');
  const wsDirNode = useWorkbench.getState().nodes[0];
  assert.equal(wsDirNode.data.sourceOrigin, 'workspace-ref');
  assert.equal(wsDirNode.data.workspacePath, 'exp-in');
  assert.equal(wsDirNode.data.entries?.length, 2);

  // Unbound external folder -> local-preview -> flush on bind
  setMockWindow(undefined);
  const extFolderRes = await importBatchToCanvas(
    [{
      kind: 'folder',
      title: 'ext-bundle',
      items: [
        { file: new File(['k,v\n1,2\n'], 'm.csv', { type: 'text/csv' }), name: 'm.csv', relativePath: 'ext-bundle/m.csv', kind: 'table' },
      ],
    }],
    'p-dual-track',
    { x: 200, y: 200 },
  );
  assert.equal(extFolderRes.localPreviewCount, 1);
  const extFolderNode = useWorkbench.getState().nodes[1];
  assert.equal(extFolderNode.data.sourceOrigin, 'local-preview');

  setMockWindow({ __dshThoughtDagHost: { researchMaterials: hostAdapter } });
  const flushed = await flushPendingImportedCopiesForProject('p-dual-track', 'ws-1');
  const bundlePath = flushed.get(extFolderNode.id);
  assert.ok(bundlePath && /^\.phytory\/runtime\/imports\/ext-bundle-[a-f0-9]{12}$/.test(bundlePath));
  assert.equal(await readFile(join(wsDir, bundlePath!, 'm.csv'), 'utf8'), 'k,v\n1,2\n');

  // File-count threshold triggers boundary confirmation
  const manyFiles = Array.from({ length: 105 }, (_, i) => new File(['x'], `f-${i}.txt`, { type: 'text/plain' }));
  const countNeed = evaluateExternalImportThreshold(
    manyFiles.map(f => ({ kind: 'single' as const, title: f.name, items: [{ file: f, name: f.name, relativePath: f.name, kind: 'text' as const }] })),
  );
  assert.equal(countNeed.required, true);
  assert.equal(countNeed.reason, 'count');
});

test('CanvasImportDialogContent renders dual-entry workspace ref & external import tabs, unbound guide, and boundary confirm', async (t) => {
  type DialogHarness = {
    renderWorkspaceBound: () => string;
    renderWorkspaceUnbound: () => string;
    renderExternalBoundary: () => string;
    dispose?: () => Promise<void>;
  };
  const { exports: harness, dispose } = await loadTsxHarness<DialogHarness>({
    resolveDir,
    prefix: 'phytory-import-dialog-',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { CanvasImportDialogContent } from '../../canvas/CanvasImportDialog.tsx';

      export function renderWorkspaceBound() {
        return renderToStaticMarkup(
          React.createElement(CanvasImportDialogContent, {
            activeTab: 'workspace',
            onSelectTab: () => {},
            workspaceId: 'ws-1',
            busy: false,
            error: null,
            onClose: () => {},
            treePath: 'data',
            treeEntries: [
              { name: 'nested', path: 'data/nested', kind: 'directory', size: 0, mtimeMs: 1 },
              { name: 'counts.csv', path: 'data/counts.csv', kind: 'file', size: 2048, mtimeMs: 1 },
            ],
            treeLoading: false,
            treeTruncated: false,
            searchQuery: '',
            onSearchChange: () => {},
            onNavigateDir: () => {},
            selectedMap: new Map([['data/counts.csv', { path: 'data/counts.csv', kind: 'file', size: 2048, name: 'counts.csv' }]]),
            onToggleSelect: () => {},
            onSubmitWorkspaceRefs: () => {},
            onBindWorkspace: () => {},
            dragOver: false,
            onDragOver: () => {},
            onDragLeave: () => {},
            onDrop: () => {},
            onChooseFiles: () => {},
            onChooseFolder: () => {},
            pendingBoundary: null,
            onConfirmBoundaryDecision: () => {},
          })
        );
      }

      export function renderWorkspaceUnbound() {
        return renderToStaticMarkup(
          React.createElement(CanvasImportDialogContent, {
            activeTab: 'workspace',
            onSelectTab: () => {},
            workspaceId: null,
            busy: false,
            error: null,
            onClose: () => {},
            treePath: '',
            treeEntries: [],
            treeLoading: false,
            treeTruncated: false,
            searchQuery: '',
            onSearchChange: () => {},
            onNavigateDir: () => {},
            selectedMap: new Map(),
            onToggleSelect: () => {},
            onSubmitWorkspaceRefs: () => {},
            onBindWorkspace: () => {},
            dragOver: false,
            onDragOver: () => {},
            onDragLeave: () => {},
            onDrop: () => {},
            onChooseFiles: () => {},
            onChooseFolder: () => {},
            pendingBoundary: null,
            onConfirmBoundaryDecision: () => {},
          })
        );
      }

      export function renderExternalBoundary() {
        return renderToStaticMarkup(
          React.createElement(CanvasImportDialogContent, {
            activeTab: 'external',
            onSelectTab: () => {},
            workspaceId: 'ws-1',
            busy: false,
            error: null,
            onClose: () => {},
            treePath: '',
            treeEntries: [],
            treeLoading: false,
            treeTruncated: false,
            searchQuery: '',
            onSearchChange: () => {},
            onNavigateDir: () => {},
            selectedMap: new Map(),
            onToggleSelect: () => {},
            onSubmitWorkspaceRefs: () => {},
            onBindWorkspace: () => {},
            dragOver: false,
            onDragOver: () => {},
            onDragLeave: () => {},
            onDrop: () => {},
            onChooseFiles: () => {},
            onChooseFolder: () => {},
            pendingBoundary: {
              required: true,
              reason: 'size',
              totalBytes: 64 * 1024 * 1024,
              fileCount: 2,
              largestFileBytes: 60 * 1024 * 1024,
              largestFileName: 'raw-sequencing.fastq',
              byteThreshold: 50 * 1024 * 1024,
              countThreshold: 100,
            },
            onConfirmBoundaryDecision: () => {},
          })
        );
      }
    `,
  });
  t.after(() => dispose());

  const boundHtml = harness.renderWorkspaceBound();
  assert.match(boundHtml, /添加引用资料/);
  assert.match(boundHtml, /data-import-tab="workspace"/);
  assert.match(boundHtml, /data-import-tab="external"/);
  assert.match(boundHtml, /从工作区引用/);
  assert.match(boundHtml, /导入外部文件\/文件夹/);
  assert.match(boundHtml, /data-workspace-tree-search=""/);
  assert.match(boundHtml, /counts\.csv/);
  assert.match(boundHtml, /零拷贝工作区引用/);

  const unboundHtml = harness.renderWorkspaceUnbound();
  assert.match(unboundHtml, /data-import-bind-workspace=""/);
  assert.match(unboundHtml, /绑定本地工作区/);

  const boundaryHtml = harness.renderExternalBoundary();
  assert.match(boundaryHtml, /data-import-boundary-confirm=""/);
  assert.match(boundaryHtml, /边界确认/);
  assert.match(boundaryHtml, /raw-sequencing\.fastq/);
  assert.match(boundaryHtml, /data-boundary-cancel=""/);
  assert.match(boundaryHtml, /data-boundary-confirm=""/);
});
