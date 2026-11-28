import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { handlesStore, pendingExcerptsStore, storeMaterialBatch, readStoredMaterialFile } from './local-material-storage.ts';
import { listPendingExcerpts, queuePendingExcerpt } from './pending-excerpts.ts';

function installStrictIndexedDbMock() {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();

  const mockIndexedDb = {
    open(dbName: string) {
      const req: {
        result: unknown;
        error: unknown;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };

      queueMicrotask(() => {
        const isNewDb = !databases.has(dbName);
        if (isNewDb) {
          databases.set(dbName, new Map());
        }
        const stores = databases.get(dbName)!;
        const db = {
          createObjectStore(storeName: string) {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map());
            }
            return {};
          },
          transaction(storeName: string) {
            if (!stores.has(storeName)) {
              throw new DOMException(
                `Failed to execute 'transaction' on 'IDBDatabase': One of the specified object stores (${storeName}) was not found.`,
                'NotFoundError',
              );
            }
            const data = stores.get(storeName)!;
            const tx: { oncomplete: (() => void) | null; onabort: (() => void) | null; onerror: (() => void) | null; error: unknown } = {
              oncomplete: null,
              onabort: null,
              onerror: null,
              error: null,
            };
            const objectStore = {
              transaction: tx,
              get(key: IDBValidKey) {
                const r = { result: data.get(String(key)), error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  tx.oncomplete?.();
                });
                return r;
              },
              put(value: unknown, key: IDBValidKey) {
                data.set(String(key), value);
                const r = { result: key, error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  tx.oncomplete?.();
                });
                return r;
              },
              delete(key: IDBValidKey) {
                data.delete(String(key));
                const r = { result: undefined, error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  tx.oncomplete?.();
                });
                return r;
              },
              getAllKeys() {
                const r = { result: [...data.keys()], error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
                queueMicrotask(() => {
                  r.onsuccess?.();
                  tx.oncomplete?.();
                });
                return r;
              },
            };
            return {
              objectStore: () => objectStore,
              get oncomplete() { return tx.oncomplete; },
              set oncomplete(fn) { tx.oncomplete = fn; },
              get onabort() { return tx.onabort; },
              set onabort(fn) { tx.onabort = fn; },
              get onerror() { return tx.onerror; },
              set onerror(fn) { tx.onerror = fn; },
              get error() { return tx.error; },
            };
          },
        };
        req.result = db;
        if (isNewDb) {
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });

      return req;
    },
  };

  return { databases, mockIndexedDb };
}

const origIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
after(() => {
  if (origIndexedDB) {
    Object.defineProperty(globalThis, 'indexedDB', origIndexedDB);
  } else {
    Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('pendingExcerptsStore uses its own IndexedDB database so opening it before handlesStore never breaks file-handles', async () => {
  const { databases, mockIndexedDb } = installStrictIndexedDbMock();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: mockIndexedDb });

  await queuePendingExcerpt({
    excerptId: 'ex-1',
    projectId: 'proj-1',
    sourceNodeId: 'pdf-1',
    kind: 'text',
    content: 'ZmHSP40',
    provenance: { kind: 'pdf-text', page: 1 },
    createdAt: '2026-11-27T00:00:00Z',
  }, pendingExcerptsStore);
  const pending = await listPendingExcerpts('proj-1', pendingExcerptsStore);
  assert.equal(pending.length, 1);

  const file = new File(['gene,val\nZm1,1\n'], 'counts.csv', { type: 'text/csv' });
  const [handleId] = await storeMaterialBatch([file], handlesStore);
  const restored = await readStoredMaterialFile(handleId, handlesStore);
  assert.equal(restored?.name, 'counts.csv');

  assert.equal(databases.has('genieyumi-research-pending-excerpts'), true);
  assert.equal(databases.has('genieyumi-research-materials'), true);
  assert.deepEqual([...databases.get('genieyumi-research-pending-excerpts')!.keys()], ['pending-excerpts']);
  assert.deepEqual([...databases.get('genieyumi-research-materials')!.keys()], ['file-handles']);
});
