/**
 * Unified test-adapter module for `workbench/src` tests.
 *
 * Consolidates in-memory IndexedDB, Storage (`localStorage`), `fetch`, browser DOM
 * globals, WorkbenchStore isolation/SSR state sync, and typed `WorkbenchNode` factories
 * behind one deep interface so tests stop hand-rolling global monkeypatches.
 */
import {
  createWorkbenchStore,
  resetWorkbenchStore,
  useWorkbench,
  type WorkbenchState,
  type WorkbenchStoreInstance,
} from '../store.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { snapshotStoreTurnContext } from './canvas-turn/adapters.ts';
import {
  listCanvasExecutions,
  persistCanvasExecution,
  type CanvasTurnDeps,
  type TurnGraphContextSnapshot,
} from './canvas-turn/index.ts';
import {
  createInMemoryHostTurnPort,
  type InMemoryHostTurnPort,
  type InMemoryHostTurnPortSeed,
} from './host-turn-runtime.ts';
import {
  createInMemoryMaterialsHost,
  type InMemoryMaterialsHost,
  type InMemoryMaterialsHostSeed,
} from './materials/host.ts';
import {
  decodeGraph,
  encodeGraph,
  type DecodedGraph,
  type WorkbenchEdge,
  type WorkbenchGraph,
  type WorkbenchNode,
  type WorkbenchNodeData,
} from './model.ts';
import { DEFAULT_EXECUTION_BUDGET, type AgentRoleChoice } from './settings.ts';

export {
  createWorkbenchStore,
  resetWorkbenchStore,
  createInMemoryMaterialsHost,
  createInMemoryHostTurnPort,
};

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

export interface TestCanvasGraphSeed {
  projectId?: string | null;
  projectName?: string | null;
  source?: 'project' | 'corpus' | 'share' | null;
  ready?: boolean;
  readOnly?: boolean;
  recordPresentation?: boolean;
  switchingProject?: boolean;
  projectRecovery?: 'missing' | 'unreadable' | null;
  nodes?: WorkbenchNode[];
  edges?: WorkbenchEdge[];
  phytoryWorkspaceId?: string | null;
  agentPreset?: string;
  agentModel?: string;
  agentReasoningEffort?: string;
  agentRole?: AgentRoleChoice | null;
  extraProjects?: Record<string, { name?: string; nodes: WorkbenchNode[]; edges: WorkbenchEdge[] }>;
}

export interface TestCanvasTurnEnv {
  deps: CanvasTurnDeps;
  store: WorkbenchStoreInstance;
  host: InMemoryHostTurnPort;
  materials: InMemoryMaterialsHost;
  executionJournal: Storage;
  budget: typeof DEFAULT_EXECUTION_BUDGET;
  graph: {
    readonly graphUpdates: ReadonlyArray<{ projectId: string; nodes: WorkbenchNode[] }>;
    readonly livePatches: ReadonlyArray<{ projectId: string; revision: number }>;
    getActiveContext: () => TurnGraphContextSnapshot;
    setActiveState: (patch: Partial<WorkbenchState>) => void;
    getProjectGraph: (projectId: string) => WorkbenchGraph | undefined;
    setProjectGraph: (projectId: string, graph: WorkbenchGraph) => void;
    loadProjectGraph: (projectId: string, fallbackName?: string) => ReturnType<WorkbenchStoreInstance['persistence']['loadProjectById']>;
    updateProjectGraph: (projectId: string, transform: (g: WorkbenchGraph) => WorkbenchGraph | null) => Promise<boolean>;
    persistExecution: (execution: CanvasExecution) => Promise<boolean>;
    listExecutionJournal: () => CanvasExecution[];
  };
  dispose: () => void;
}

/**
 * Isolated canvas turn test environment backed by a real `createWorkbenchStore`
 * instance, `createInMemoryHostTurnPort`, `createInMemoryMaterialsHost`, and an
 * isolated in-memory execution journal — with zero global `indexedDB` or
 * `localStorage` monkeypatching.
 */
export function createTestCanvasTurnEnv(seed: {
  host?: InMemoryHostTurnPortSeed;
  materials?: InMemoryMaterialsHostSeed;
  graph?: TestCanvasGraphSeed;
} = {}): TestCanvasTurnEnv {
  const host = createInMemoryHostTurnPort(seed.host);
  const materials = createInMemoryMaterialsHost(seed.materials);
  const { storage: executionJournal } = createFakeStorage();
  const g = seed.graph ?? {};
  const initialProjectId = g.projectId === undefined ? 'proj-test-1' : g.projectId;
  const initialProjectName = g.projectName === undefined ? '测试画布' : g.projectName;

  const graphs = new Map<string, WorkbenchGraph>();
  if (initialProjectId) {
    graphs.set(initialProjectId, {
      source: 'project',
      projectId: initialProjectId,
      projectName: initialProjectName ?? initialProjectId,
      nodes: structuredClone(g.nodes ?? []),
      edges: structuredClone(g.edges ?? []),
    });
  }
  if (g.extraProjects) {
    for (const [pid, proj] of Object.entries(g.extraProjects)) {
      graphs.set(pid, {
        source: 'project',
        projectId: pid,
        projectName: proj.name ?? pid,
        nodes: structuredClone(proj.nodes),
        edges: structuredClone(proj.edges),
      });
    }
  }

  const graphUpdates: Array<{ projectId: string; nodes: WorkbenchNode[] }> = [];
  const livePatches: Array<{ projectId: string; revision: number }> = [];
  let createdProjectSeq = 0;

  let storeRef: WorkbenchStoreInstance | null = null;
  const listProjects = async () => [...graphs.values()].map(item => ({
    id: item.projectId!,
    name: item.projectName ?? item.projectId!,
    updatedAt: 1,
    archived: false,
  }));

  const store = createWorkbenchStore({
    persistence: {
      listPersistedProjects: listProjects,
      readProjectCatalog: async () => {
        const cur = storeRef?.store.getState();
        return {
          activeId: cur?.projectId ?? initialProjectId ?? null,
          activeName: cur?.projectName ?? initialProjectName ?? null,
          projects: await listProjects(),
          lifecycleProjects: [],
        };
      },
      setActiveProject: async () => {},
      clearActiveProject: async () => {},
      loadWorkbenchGraph: async () => {
        const targetId = storeRef?.store.getState().projectId ?? initialProjectId;
        if (!targetId) {
          return {
            graph: { nodes: [], edges: [], source: 'project' as const },
            decoded: decodeGraph({ nodes: [], edges: [] })!,
            error: null,
          };
        }
        return storeRef!.persistence.loadProjectById(targetId, initialProjectName ?? undefined);
      },
      loadProjectById: async (id: string, fallbackName?: string) => {
        const cur = graphs.get(id);
        if (!cur) {
          return {
            graph: { nodes: [], edges: [], source: 'project' as const, projectId: id, projectName: fallbackName },
            decoded: null,
            error: '画布不存在',
            recovery: 'missing' as const,
          };
        }
        const baseline = decodeGraph({ nodes: [], edges: [] })!;
        const encoded = encodeGraph(cur, baseline);
        const decoded = decodeGraph(encoded)!;
        return {
          graph: { ...cur, nodes: decoded.nodes, edges: decoded.edges },
          decoded,
          error: null,
        };
      },
      saveWorkbenchGraph: async (graph: WorkbenchGraph) => {
        if (!graph.projectId) return;
        const baseline = decodeGraph({ nodes: [], edges: [] })!;
        const encoded = encodeGraph(graph, baseline);
        const decoded = decodeGraph(encoded)!;
        graphs.set(graph.projectId, {
          ...graph,
          nodes: decoded.nodes,
          edges: decoded.edges,
        });
      },
      updatePersistedProject: async (
        id: string,
        transform: (graph: WorkbenchGraph, decoded: DecodedGraph) => WorkbenchGraph | null,
      ) => {
        const cur = graphs.get(id);
        if (!cur) return false;
        const cloned = structuredClone(cur);
        const baseline = decodeGraph({ nodes: cloned.nodes, edges: cloned.edges })!;
        const next = transform(cloned, baseline);
        if (!next) return false;
        const encoded = encodeGraph(next, baseline);
        const decoded = decodeGraph(encoded)!;
        const persisted: WorkbenchGraph = {
          ...next,
          nodes: decoded.nodes,
          edges: decoded.edges,
        };
        graphs.set(id, structuredClone(persisted));
        graphUpdates.push({ projectId: id, nodes: structuredClone(persisted.nodes) });
        return true;
      },
      createWorkbenchProject: async (name = '未命名画布') => {
        createdProjectSeq += 1;
        const id = `created-proj-${createdProjectSeq}`;
        graphs.set(id, { source: 'project', projectId: id, projectName: name, nodes: [], edges: [] });
        return id;
      },
      renameWorkbenchProject: async (id: string, name: string) => {
        const cur = graphs.get(id);
        if (cur) graphs.set(id, { ...cur, projectName: name });
      },
      deleteWorkbenchProject: async (id: string) => {
        graphs.delete(id);
      },
      setWorkbenchProjectArchived: async () => {},
      updateWorkbenchProjectTitleMeta: async () => {},
    },
    sharedCanvas: {
      enabled: async () => false,
      active: () => false,
      subscribe: () => () => {},
      refresh: async () => false,
    },
    coordinator: { hasHostBridge: () => false },
  });
  storeRef = store;

  store.store.setState({
    ready: g.ready ?? true,
    dirty: false,
    source: g.source ?? 'project',
    projectId: initialProjectId,
    projectName: initialProjectName,
    readOnly: g.readOnly ?? false,
    recordPresentation: g.recordPresentation ?? false,
    switchingProject: g.switchingProject ?? false,
    projectRecovery: g.projectRecovery ?? null,
    nodes: structuredClone(g.nodes ?? []),
    edges: structuredClone(g.edges ?? []),
    phytoryWorkspaceId: g.phytoryWorkspaceId ?? null,
    agentPreset: g.agentPreset ?? 'standard',
    agentModel: g.agentModel ?? 'deepseek-reasoner',
    agentReasoningEffort: g.agentReasoningEffort ?? 'high',
    agentRole: g.agentRole ?? null,
    revision: 0,
  });

  const unsubLivePatches = store.store.subscribe((next, prev) => {
    if (next.revision !== prev.revision && next.projectId) {
      livePatches.push({ projectId: next.projectId, revision: next.revision });
    }
  });

  const deps: CanvasTurnDeps = {
    store,
    host,
    materials,
    executionJournal,
  };

  return {
    deps,
    store,
    host,
    materials,
    executionJournal,
    budget: { ...DEFAULT_EXECUTION_BUDGET },
    graph: {
      graphUpdates,
      livePatches,
      getActiveContext: () => snapshotStoreTurnContext(store),
      setActiveState: (patch: Partial<WorkbenchState>) => {
        const prev = store.store.getState();
        const nextNodes = patch.nodes ? structuredClone(patch.nodes) : undefined;
        const nextEdges = patch.edges ? structuredClone(patch.edges) : undefined;
        store.store.setState({
          ...patch,
          ...(nextNodes ? { nodes: nextNodes } : {}),
          ...(nextEdges ? { edges: nextEdges } : {}),
        });
        const cur = store.store.getState();
        if (cur.source === 'project' && cur.projectId) {
          const existing = graphs.get(cur.projectId);
          if (!existing) {
            graphs.set(cur.projectId, {
              source: 'project',
              projectId: cur.projectId,
              projectName: cur.projectName ?? cur.projectId,
              nodes: cur.projectId === prev.projectId ? structuredClone(cur.nodes) : [],
              edges: cur.projectId === prev.projectId ? structuredClone(cur.edges) : [],
            });
          } else if (nextNodes || nextEdges || patch.projectName !== undefined) {
            graphs.set(cur.projectId, {
              ...existing,
              ...(patch.projectName !== undefined ? { projectName: patch.projectName ?? undefined } : {}),
              ...(nextNodes ? { nodes: structuredClone(nextNodes) } : {}),
              ...(nextEdges ? { edges: structuredClone(nextEdges) } : {}),
            });
          }
        }
      },
      getProjectGraph: (projectId: string) => {
        const cur = store.store.getState();
        if (cur.source === 'project' && cur.projectId === projectId) {
          return {
            source: 'project',
            projectId,
            projectName: cur.projectName ?? graphs.get(projectId)?.projectName,
            nodes: structuredClone(cur.nodes),
            edges: structuredClone(cur.edges),
          };
        }
        const stored = graphs.get(projectId);
        return stored ? structuredClone(stored) : undefined;
      },
      setProjectGraph: (projectId: string, graph: WorkbenchGraph) => {
        graphs.set(projectId, structuredClone(graph));
        const cur = store.store.getState();
        if (cur.source === 'project' && cur.projectId === projectId) {
          store.store.setState({
            nodes: structuredClone(graph.nodes),
            edges: structuredClone(graph.edges),
            ...(graph.projectName !== undefined ? { projectName: graph.projectName } : {}),
          });
        }
      },
      loadProjectGraph: (projectId: string, fallbackName?: string) => store.persistence.loadProjectById(projectId, fallbackName),
      updateProjectGraph: (projectId: string, transform: (graph: WorkbenchGraph) => WorkbenchGraph | null) =>
        store.updateCanvasProject(projectId, transform),
      persistExecution: (execution: CanvasExecution) =>
        persistCanvasExecution(execution, { store, executionJournal }),
      listExecutionJournal: () => listCanvasExecutions(executionJournal),
    },
    dispose: () => {
      unsubLivePatches();
      store.dispose();
    },
  };
}
