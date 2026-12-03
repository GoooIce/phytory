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
