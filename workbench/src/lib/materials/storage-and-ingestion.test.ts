import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { UseStore } from 'idb-keyval';
import { importBatchToCanvas } from './import-batch.ts';
import { useWorkbench } from '../../store.ts';
import {
  captureDataTransferDrop,
  extractDropMaterialBatches,
  type DropFileSystemEntryLike,
} from '../canvas-material-import.ts';
import { emptyHistory } from '../history.ts';
import { mapMaterialStorageError, storeMaterialBatch } from '../local-material-storage.ts';
import { readResearchFileReference } from '../research-file.ts';
import { importResearchPdf, readLocalPdfReference } from '../research-pdf.ts';

function createMemoryUseStore(map = new Map<string, unknown>(), options: { failOnWriteCount?: number; errorToThrow?: unknown } = {}): UseStore {
  let writes = 0;
  return ((_txMode, callback) => {
    const tx: {
      error: unknown;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      objectStore: () => typeof store;
    } = {
      error: null,
      oncomplete: null,
      onerror: null,
      onabort: null,
      objectStore: () => store,
    };
    const store = {
      transaction: tx,
      get(key: IDBValidKey) {
        const req = { result: map.get(String(key)), onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      put(value: unknown, key: IDBValidKey) {
        writes++;
        if (options.failOnWriteCount && writes >= options.failOnWriteCount) {
          const err = options.errorToThrow ?? new DOMException('Quota exceeded', 'QuotaExceededError');
          const req = { error: err, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
          tx.error = err;
          queueMicrotask(() => {
            req.onerror?.();
            tx.onerror?.();
          });
          return req;
        }
        map.set(String(key), value);
        const req = { result: key, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
      delete(key: IDBValidKey) {
        map.delete(String(key));
        const req = { result: undefined, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    };
    const promise = Promise.resolve(callback(store as unknown as IDBObjectStore));
    queueMicrotask(() => {
      if (!tx.error) tx.oncomplete?.();
    });
    return promise;
  }) as UseStore;
}

const idbData = new Map<string, unknown>();
const origIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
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

after(() => {
  if (origIndexedDB) Object.defineProperty(globalThis, 'indexedDB', origIndexedDB);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
});

beforeEach(() => {
  idbData.clear();
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'p-materials',
    projectName: '材料测试',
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

test('mapMaterialStorageError maps DOM error names to Chinese messages with recovery suffix', () => {
  assert.match(mapMaterialStorageError(new DOMException('x', 'NotReadableError')), /确认文件已下载到本机/);
  assert.match(mapMaterialStorageError(new DOMException('x', 'NotFoundError')), /已移动或尚未下载/);
  assert.match(mapMaterialStorageError(new DOMException('x', 'QuotaExceededError')), /本地存储空间不足/);
  assert.match(mapMaterialStorageError(new DOMException('x', 'SecurityError')), /权限/);
  assert.match(mapMaterialStorageError(new Error('other')), /重新选择，或把文件拖到这里/);
});

test('storeMaterialBatch verifies byteLength === file.size and rolls back all written IDs on error', async () => {
  const backing = new Map<string, unknown>();
  const okStore = createMemoryUseStore(backing);
  const f1 = new File(['hello'], 'a.txt', { type: 'text/plain' });
  const truncatedFile = {
    name: 'broken.txt',
    type: 'text/plain',
    size: 100,
    lastModified: 0,
    arrayBuffer: async () => new ArrayBuffer(5),
  } as unknown as File;

  await assert.rejects(
    storeMaterialBatch([f1, truncatedFile], okStore),
    /确认文件已下载到本机/,
  );
  assert.equal(backing.size, 0, 'rolled back first file handle when second file failed completeness');

  const quotaBacking = new Map<string, unknown>();
  const quotaStore = createMemoryUseStore(quotaBacking, { failOnWriteCount: 2 });
  const f2 = new File(['world'], 'b.txt', { type: 'text/plain' });
  await assert.rejects(storeMaterialBatch([f1, f2], quotaStore), /本地存储空间不足/);
  assert.equal(quotaBacking.size, 0, 'rolled back written IDs on storage quota failure');
});

test('extractDropMaterialBatches recursively loops readEntries() and preserves empty folders', async () => {
  const mkFileEntry = (name: string, content: string): DropFileSystemEntryLike => ({
    name,
    isFile: true,
    isDirectory: false,
    file: ok => ok(new File([content], name, { type: 'text/plain' })),
  });
  const mkDirEntry = (name: string, batches: DropFileSystemEntryLike[][]): DropFileSystemEntryLike => ({
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let idx = 0;
      return {
        readEntries: ok => {
          ok(batches[idx++] ?? []);
        },
      };
    },
  });

  const nestedFolder = mkDirEntry('exp-root', [
    [mkFileEntry('one.csv', 'a,b\n1,2')],
    [mkDirEntry('sub', [[mkFileEntry('two.md', '# Hi')], []])],
    [],
  ]);
  const emptyFolder = mkDirEntry('empty-dir', [[]]);

  const fakeDataTransfer = {
    items: [
      { kind: 'file', webkitGetAsEntry: () => nestedFolder, getAsFile: () => null },
      { kind: 'file', webkitGetAsEntry: () => emptyFolder, getAsFile: () => null },
    ],
    files: [],
  } as unknown as DataTransfer;

  const captured = captureDataTransferDrop(fakeDataTransfer);
  const batches = await extractDropMaterialBatches(captured);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].kind, 'folder');
  assert.equal(batches[0].title, 'exp-root');
  assert.deepEqual(batches[0].items.map(i => i.relativePath), ['exp-root/one.csv', 'exp-root/sub/two.md']);
  assert.equal(batches[1].kind, 'folder');
  assert.equal(batches[1].title, 'empty-dir');
  assert.equal(batches[1].items.length, 0);
});

test('importBatchToCanvas & importResearchPdf fix selectedColumns, drop coords, question dump, and folder child IDB persistence', async () => {
  const csvBody = 'gene,val\n' + 'G1,10\n'.repeat(1000);
  const csvFile = new File([csvBody], 'counts.csv', { type: 'text/csv' });
  const pdfFile = new File(['%PDF-1.4\n'], 'paper.pdf', { type: 'application/pdf' });
  const mp3File = new File([new Uint8Array([1, 2, 3, 4])], 'voice.mp3', { type: 'audio/mpeg' });

  await importBatchToCanvas([csvFile, pdfFile], 'p-materials', { x: 420, y: 310 });
  const nodesAfterFiles = useWorkbench.getState().nodes;
  assert.equal(nodesAfterFiles.length, 2);

  const csvNode = nodesAfterFiles[0];
  const rf = readResearchFileReference(csvNode.data.researchFile);
  assert.ok(rf, 'non-PDF researchFile must decode cleanly');
  assert.deepEqual(rf!.selectedColumns, [], 'selectedColumns must be initialized to []');
  assert.equal(csvNode.data.question, 'counts.csv', 'raw CSV body must NOT be dumped into node.data.question');
  assert.ok(idbData.has(rf!.handleId), 'CSV persisted in IDB');

  const pdfNode = nodesAfterFiles[1];
  const pdfRef = readLocalPdfReference(pdfNode.data.researchFile);
  assert.ok(pdfRef);
  assert.deepEqual(pdfNode.position, { x: 456, y: 338 }, 'PDF drop must use origin coordinates instead of (0,0)');

  // Direct importResearchPdf with explicit position
  const directPdfId = await importResearchPdf('p-materials', pdfFile, { position: { x: 700, y: 200 } });
  const directPdfNode = useWorkbench.getState().nodes.find(n => n.id === directPdfId)!;
  assert.deepEqual(directPdfNode.position, { x: 700, y: 200 });

  // Folder batch persists all child files into IDB
  await importBatchToCanvas(
    [{
      kind: 'folder',
      title: 'media-dir',
      items: [{ file: mp3File, name: 'voice.mp3', relativePath: 'media-dir/voice.mp3', kind: 'audio' }],
    }],
    'p-materials',
    { x: 100, y: 100 },
  );
  const folderNode = useWorkbench.getState().nodes.at(-1)!;
  assert.equal(folderNode.data.question, 'media-dir');
  assert.equal(folderNode.data.entries?.length, 1);
  const childHandleId = folderNode.data.entries![0].handleId!;
  assert.ok(childHandleId && idbData.has(childHandleId), 'folder child file persisted to IDB');
});

test('extractDropMaterialBatches maps FileSystemEntry NotFoundError and NotReadableError to Chinese messages', async () => {
  const missingEntry: DropFileSystemEntryLike = {
    name: 'missing.txt',
    isFile: true,
    isDirectory: false,
    file: (_ok, err) => err?.(new DOMException('Missing notes.txt', 'NotFoundError')),
  };
  const unreadableDir: DropFileSystemEntryLike = {
    name: 'locked-dir',
    isFile: false,
    isDirectory: true,
    createReader: () => ({
      readEntries: (_ok, err) => err?.(new DOMException('Locked directory', 'NotReadableError')),
    }),
  };

  await assert.rejects(
    extractDropMaterialBatches({ items: [{ entry: missingEntry, file: null }], files: [] }),
    /原文件已移动或尚未下载/,
  );
  await assert.rejects(
    extractDropMaterialBatches({ items: [{ entry: unreadableDir, file: null }], files: [] }),
    /确认文件已下载到本机/,
  );
});

test('importBatchToCanvas with layout spread places multiple imported files without overlapping boxes', async () => {
  const fileA = new File(['a,b\n1,2\n'], 'first.csv', { type: 'text/csv' });
  const fileB = new File(['<h1>Schema</h1>'], 'schema.html', { type: 'text/html' });
  const fileC = new File(['notes'], 'readme.txt', { type: 'text/plain' });

  useWorkbench.setState({ projectId: 'p-spread' });
  await importBatchToCanvas([fileA, fileB, fileC], 'p-spread', { x: 120, y: 120 }, { layout: 'spread' });
  const nodes = useWorkbench.getState().nodes;
  assert.equal(nodes.length, 3);

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const overlaps = a.position.x < b.position.x + 360
        && a.position.x + 360 > b.position.x
        && a.position.y < b.position.y + 280
        && a.position.y + 280 > b.position.y;
      assert.equal(overlaps, false, `spread layout must not overlap node ${i} and node ${j}`);
    }
  }
});
