import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReactElement } from 'react';
import { resetWorkbenchStore } from '../store.ts';
import {
  ensureTsxLoaderRegistered,
  enterSsrPortalInline,
  registerVirtualTsxModule,
} from './register-tsx-loader.mjs';

const DEFAULT_RESOLVE_DIR = dirname(fileURLToPath(import.meta.url));

export interface SsrStorageMock {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  key: (index: number) => string | null;
  readonly length: number;
}

export interface SsrBrowserMockOptions {
  /** Workspace entries exposed via `window.__dshThoughtDagHost.researchMaterials`. */
  workspaces?: readonly Record<string, unknown>[];
  /** Override the object returned by `researchMaterials.getWorkspacesState()`. */
  workspacesState?: Record<string, unknown>;
  /** Stub `globalThis.fetch` with a 200 `{}` responder when true, or pass a custom handler. */
  fetch?: boolean | ((...args: unknown[]) => Promise<unknown>);
  /** Invoke `window.setTimeout` callbacks synchronously when true. */
  syncSetTimeout?: boolean;
  /** Optional cleanup hook invoked inside `restore()` before globals are restored. */
  onCleanup?: () => void;
}

/**
 * Install minimal browser globals (`window`, `localStorage`, `document`, optional `fetch`)
 * for Node SSR tests and return a `restore()` disposer.
 *
 * DOM contract: `document.body` is intentionally a plain stub object (NOT `instanceof HTMLElement`,
 * with no `ShadowRoot` attached) so portal components gated on `document.body instanceof HTMLElement`
 * can distinguish SSR test stubs from a live browser light DOM.
 */
export function setupSsrBrowserMock(options: SsrBrowserMockOptions = {}): {
  storage: SsrStorageMock;
  restore: () => void;
} {
  const store = new Map<string, string>();
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const hasFetchOption = options.fetch !== undefined && options.fetch !== false;
  const origFetch = hasFetchOption ? Object.getOwnPropertyDescriptor(globalThis, 'fetch') : undefined;

  const storage: SsrStorageMock = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      title: '',
      documentElement: { setAttribute() {} },
      body: { setAttribute() {} },
    },
  });

  if (hasFetchOption) {
    const fetchImpl = typeof options.fetch === 'function'
      ? options.fetch
      : async () => ({ ok: true, status: 200, async json() { return {}; } });
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchImpl });
  }

  const windowStub: Record<string, unknown> = {
    localStorage: storage,
    location: { href: 'http://localhost:3080/', search: '' },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };

  if (options.syncSetTimeout) {
    windowStub.setTimeout = (cb: () => void) => {
      cb();
      return 1;
    };
  }

  if (options.workspaces !== undefined || options.workspacesState !== undefined) {
    const workspaces = options.workspaces ?? [];
    const workspacesState = options.workspacesState ?? { phase: 'ready', items: workspaces };
    windowStub.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => workspaces,
        getWorkspacesState: () => workspacesState,
        subscribeWorkspaces: () => () => {},
      },
    };
  }

  Object.defineProperty(globalThis, 'window', { configurable: true, value: windowStub });

  return {
    storage,
    restore() {
      options.onCleanup?.();
      if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
      if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
      else Reflect.deleteProperty(globalThis, 'document');
      if (hasFetchOption) {
        if (origFetch) Object.defineProperty(globalThis, 'fetch', origFetch);
        else Reflect.deleteProperty(globalThis, 'fetch');
      }
    },
  };
}

export function withSsrBrowserMock<T>(
  options: SsrBrowserMockOptions,
  fn: (storage: SsrStorageMock) => T,
): T {
  const mock = setupSsrBrowserMock(options);
  try {
    return fn(mock.storage);
  } finally {
    mock.restore();
  }
}

export async function withSsrBrowserMockAsync<T>(
  options: SsrBrowserMockOptions,
  fn: (storage: SsrStorageMock) => Promise<T>,
): Promise<T> {
  const mock = setupSsrBrowserMock(options);
  try {
    return await fn(mock.storage);
  } finally {
    mock.restore();
  }
}

/** Ensure Node's ESM `.tsx` / CSS / portal loader hook and minimal DOM globals are active. */
export function enableTsxSsrEnvironment({ portalInline = false }: { portalInline?: boolean } = {}): () => void {
  ensureTsxLoaderRegistered();
  const htmlElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const documentCtor = Object.getOwnPropertyDescriptor(globalThis, 'Document');
  const releasePortal = portalInline ? enterSsrPortalInline() : null;

  if (!htmlElement) {
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
  }
  if (!documentCtor) {
    Object.defineProperty(globalThis, 'Document', { configurable: true, value: class {} });
  }

  return () => {
    releasePortal?.();
    if (!htmlElement) Reflect.deleteProperty(globalThis, 'HTMLElement');
    if (!documentCtor) Reflect.deleteProperty(globalThis, 'Document');
  };
}

/** Render a typed React element to static HTML via Node ESM (no esbuild bundling). */
export async function renderTsxToStaticMarkup(
  element: ReactElement,
  options: { portalInline?: boolean } = {},
): Promise<string> {
  const restore = enableTsxSsrEnvironment(options);
  try {
    const { renderToStaticMarkup } = await import('react-dom/server');
    return renderToStaticMarkup(element);
  } finally {
    restore();
  }
}

/**
 * Load an inline TSX harness directly through the registered Node ESM `.tsx` loader
 * without `esbuild.build({ bundle: true })` or temporary `.cjs` files.
 *
 * New UI tests should prefer importing `.tsx` modules directly with `renderTsxToStaticMarkup`
 * so `tsc --noEmit` and `eslint` validate the harness code too.
 */
export async function loadTsxHarness<T extends object = Record<string, unknown>>({
  contents,
  resolveDir = DEFAULT_RESOLVE_DIR,
  sourcefile = 'tsx-harness.tsx',
  portalInline = false,
}: {
  contents: string;
  resolveDir?: string;
  sourcefile?: string;
  prefix?: string;
  portalInline?: boolean;
}): Promise<{ exports: T; dispose: () => Promise<void> }> {
  if (!existsSync(resolveDir)) {
    throw new Error(
      `loadTsxHarness resolveDir does not exist: ${resolveDir}. Derive resolveDir from import.meta.url (or omit it to default to workbench/src/lib) instead of process.cwd().`,
    );
  }
  const restoreEnv = enableTsxSsrEnvironment({ portalInline });
  const virtual = registerVirtualTsxModule(resolveDir, sourcefile, contents);

  const cleanup = async () => {
    virtual.release();
    restoreEnv();
    resetWorkbenchStore();
  };

  try {
    const mod = await import(virtual.url);
    return { exports: mod as T, dispose: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
