/**
 * Unified test-adapter module for `workbench/src` tests.
 *
 * Consolidates in-memory IndexedDB, Storage (`localStorage`), `fetch`, browser DOM
 * globals, WorkbenchStore isolation/SSR state sync, and typed `WorkbenchNode` factories
 * behind one deep interface so tests stop hand-rolling global monkeypatches.
 */
import { createWorkbenchStore, resetWorkbenchStore, useWorkbench, type WorkbenchState } from '../store.ts';
import type { WorkbenchNode, WorkbenchNodeData } from './model.ts';
import { createInMemoryMaterialsHost } from './materials/host.ts';

export { createWorkbenchStore, resetWorkbenchStore, createInMemoryMaterialsHost };

export interface FakeIndexedDBHandle {
  /** Per-database, per-objectStore backing maps. */
  databases: Map<string, Map<string, Map<IDBValidKey, unknown>>>;
  /** Convenience flat view of the default `keyval-store` / `keyval` map. */
  store: Map<IDBValidKey, unknown>;
  clear: () => void;
  restore: () => void;
}

/**
 * Install an isolated in-memory `globalThis.indexedDB` adapter compatible with
 * `idb-keyval` and direct IndexedDB transactions (`get`, `put`, `delete`, `clear`,
 * `getAll`, `getAllKeys`, `openCursor`).
 */
export function installFakeIndexedDB(): FakeIndexedDBHandle {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();

  const getStoreMap = (dbName: string, storeName: string): Map<IDBValidKey, unknown> => {
    let dbStores = databases.get(dbName);
    if (!dbStores) {
      dbStores = new Map();
      databases.set(dbName, dbStores);
    }
    let map = dbStores.get(storeName);
    if (!map) {
      map = new Map();
      dbStores.set(storeName, map);
    }
    return map;
  };

  const defaultStore = getStoreMap('keyval-store', 'keyval');

  const fakeIdb = {
    open(dbName = 'keyval-store') {
      const request: {
        result?: unknown;
        error?: unknown;
        onupgradeneeded?: () => void;
        onsuccess?: () => void;
        onerror?: () => void;
      } = {};

      const dbStores = databases.get(dbName) ?? new Map<string, Map<IDBValidKey, unknown>>();
      databases.set(dbName, dbStores);

      const db = {
        name: dbName,
        objectStoreNames: {
          contains: (name: string) => dbStores.has(name),
        },
        createObjectStore: (name: string) => {
          getStoreMap(dbName, name);
          return {};
        },
        close: () => {},
        transaction(names: string | string[]) {
          const storeName = Array.isArray(names) ? (names[0] ?? 'keyval') : names;
          const map = getStoreMap(dbName, storeName);
          let pending = 0;
          let aborted = false;
          const tx: {
            error?: unknown;
            oncomplete?: () => void;
            onabort?: () => void;
            onerror?: () => void;
            abort: () => void;
            objectStore: (name?: string) => unknown;
          } = {
            abort() {
              aborted = true;
              queueMicrotask(() => tx.onabort?.());
            },
            objectStore(explicitName?: string) {
              const activeMap = explicitName ? getStoreMap(dbName, explicitName) : map;
              const settle = () => {
                if (!aborted && pending === 0) queueMicrotask(() => tx.oncomplete?.());
              };
              const runAsync = <T>(produce: () => T) => {
                pending += 1;
                const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
                queueMicrotask(() => {
                  if (aborted) return;
                  try {
                    req.result = produce();
                    req.onsuccess?.();
                  } catch (error) {
                    req.error = error;
                    tx.error = error;
                    req.onerror?.();
                    tx.onerror?.();
                  } finally {
                    pending -= 1;
                    settle();
                  }
                });
                return req;
              };
              return {
                transaction: tx,
                get: (key: IDBValidKey) => runAsync(() => {
                  const raw = activeMap.get(key);
                  return raw === undefined ? undefined : structuredClone(raw);
                }),
                put: (value: unknown, key: IDBValidKey) => runAsync(() => {
                  activeMap.set(key, structuredClone(value));
                  return key;
                }),
                delete: (key: IDBValidKey) => runAsync(() => {
                  activeMap.delete(key);
                  return undefined;
                }),
                clear: () => runAsync(() => {
                  activeMap.clear();
                  return undefined;
                }),
                getAll: () => runAsync(() => [...activeMap.values()].map((v) => structuredClone(v))),
                getAllKeys: () => runAsync(() => [...activeMap.keys()]),
                openCursor: () => {
                  pending += 1;
                  const entries = [...activeMap.entries()];
                  let index = 0;
                  const req: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
                  const advance = () => {
                    queueMicrotask(() => {
                      if (aborted) return;
                      if (index >= entries.length) {
                        req.result = null;
                        req.onsuccess?.();
                        pending -= 1;
                        settle();
                        return;
                      }
                      const [key, value] = entries[index++];
                      req.result = {
                        key,
                        value: structuredClone(value),
                        continue: () => advance(),
                      };
                      req.onsuccess?.();
                    });
                  };
                  advance();
                  return req;
                },
              };
            },
          };
          queueMicrotask(() => {
            if (!aborted && pending === 0) tx.oncomplete?.();
          });
          return tx;
        },
      };

      request.result = db;
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
    deleteDatabase(dbName: string) {
      databases.delete(dbName);
      const request: { onsuccess?: () => void } = {};
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  };

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: fakeIdb,
  });

  return {
    databases,
    store: defaultStore,
    clear: () => {
      for (const db of databases.values()) {
        for (const map of db.values()) map.clear();
      }
    },
    restore: () => {
      if (prevDescriptor) Object.defineProperty(globalThis, 'indexedDB', prevDescriptor);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    },
  };
}

export interface FakeStorageHandle {
  map: Map<string, string>;
  storage: Storage;
  clear: () => void;
  restore: () => void;
}

/** Create an in-memory Web Storage implementation. */
export function createFakeStorage(initial?: Record<string, string>): { map: Map<string, string>; storage: Storage } {
  const map = new Map<string, string>(initial ? Object.entries(initial) : undefined);
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
  return { map, storage };
}

/** Install an isolated in-memory `globalThis.localStorage` with automatic restore. */
export function installFakeLocalStorage(initial?: Record<string, string>): FakeStorageHandle {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const { map, storage } = createFakeStorage(initial);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: storage,
  });
  return {
    map,
    storage,
    clear: () => map.clear(),
    restore: () => {
      if (prevDescriptor) Object.defineProperty(globalThis, 'localStorage', prevDescriptor);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    },
  };
}

export interface FetchMockCall {
  input: string | URL | Request;
  url: string;
  init?: RequestInit;
}

export interface FetchMockHandle {
  calls: FetchMockCall[];
  restore: () => void;
}

/** Replace `globalThis.fetch` with a deterministic handler and capture calls. */
export function installFetchMock(
  handler: (url: string, init?: RequestInit, input?: string | URL | Request) => Response | Promise<Response>,
): FetchMockHandle {
  const prevFetch = globalThis.fetch;
  const calls: FetchMockCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ input, url, init });
    return await handler(url, init, input);
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = prevFetch;
    },
  };
}

/** Patch arbitrary global properties (`window`, `document`, etc.) and restore cleanly. */
export function installGlobals(overrides: Record<string, unknown>): () => void {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  return () => {
    for (const [key, desc] of saved.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

/**
 * Set `useWorkbench` state and mirror it onto `getInitialState()` so React 19's
 * `useSyncExternalStore` server snapshot renders the exact state under `renderToStaticMarkup`.
 * Call `resetWorkbenchStore()` in teardown to restore the pristine initial snapshot.
 */
export function syncWorkbenchSsrState(partial: Partial<WorkbenchState>): void {
  useWorkbench.setState(partial);
  Object.assign(useWorkbench.getInitialState(), useWorkbench.getState());
}

/** Build a complete, schema-valid `WorkbenchNode` fixture with minimal boilerplate. */
export function makeTestNode(
  id: string,
  dataOverrides: Partial<WorkbenchNodeData> = {},
  nodeOverrides: Partial<Omit<WorkbenchNode, 'id' | 'data'>> = {},
): WorkbenchNode {
  const kind = dataOverrides.kind ?? 'thought';
  return {
    id,
    position: nodeOverrides.position ?? { x: 0, y: 0 },
    ...nodeOverrides,
    data: {
      kind,
      question: '',
      response: '',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: '',
      frameCarry: false,
      highlights: [],
      highlightCount: 0,
      isRoot: true,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      ...dataOverrides,
    },
  };
}

/** Run a callback with a fresh `WorkbenchStore` reset before & after, plus optional fake storage/IDB. */
export async function withWorkbenchTestEnv<T>(
  options: { indexedDB?: boolean; localStorage?: boolean; initialState?: Partial<WorkbenchState> },
  fn: (env: {
    idb?: FakeIndexedDBHandle;
    storage?: FakeStorageHandle;
  }) => T | Promise<T>,
): Promise<T> {
  const idb = options.indexedDB ? installFakeIndexedDB() : undefined;
  const storage = options.localStorage ? installFakeLocalStorage() : undefined;
  resetWorkbenchStore(options.initialState);
  try {
    return await fn({ idb, storage });
  } finally {
    resetWorkbenchStore();
    storage?.restore();
    idb?.restore();
  }
}
