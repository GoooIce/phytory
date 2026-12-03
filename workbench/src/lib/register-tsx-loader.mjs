/**
 * Synchronous Node ESM customization hook for typed `.tsx`, Vite `.css?inline`/`?raw`,
 * `vega-canvas`, SSR-safe `react-dom` portals, and in-memory virtual TSX test modules.
 *
 * Eliminates per-test `esbuild.build({ bundle: true })` temp `.cjs` bundling so all
 * UI tests execute directly against Node's native ESM module graph with one React
 * and one WorkbenchStore instance.
 */
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transformSync } from 'esbuild';

const LOADER_KEY = Symbol.for('phytory.workbench.tsxLoaderRegistered');
const VIRTUAL_KEY = Symbol.for('phytory.workbench.virtualTsxModules');
const PORTAL_COUNT_KEY = Symbol.for('phytory.workbench.ssrPortalInlineCount');
const REACT_DOM_PORTAL_URL = 'phytory-stub:react-dom-portal';
const VEGA_CANVAS_URL = 'phytory-stub:vega-canvas';
const WORKBENCH_ANCHOR_URL = import.meta.url;

let virtualSeq = 0;

function getVirtualMap() {
  const g = globalThis;
  if (!g[VIRTUAL_KEY]) {
    g[VIRTUAL_KEY] = new Map();
  }
  return g[VIRTUAL_KEY];
}

export function enterSsrPortalInline() {
  const g = globalThis;
  g[PORTAL_COUNT_KEY] = (g[PORTAL_COUNT_KEY] ?? 0) + 1;
  return () => {
    g[PORTAL_COUNT_KEY] = Math.max(0, (g[PORTAL_COUNT_KEY] ?? 1) - 1);
  };
}

export function registerVirtualTsxModule(resolveDir, sourcefile, contents) {
  ensureTsxLoaderRegistered();
  const safeName = sourcefile.endsWith('.tsx') || sourcefile.endsWith('.ts')
    ? sourcefile
    : `${sourcefile}.tsx`;
  const virtualPath = join(resolveDir, `__phytory_virtual_${++virtualSeq}_${safeName}`);
  const url = pathToFileURL(virtualPath).href;
  getVirtualMap().set(url, contents);
  return {
    url,
    release: () => {
      getVirtualMap().delete(url);
    },
  };
}

function tryResolveExtensionless(baseDir, specifier) {
  const candidates = [
    `${specifier}.tsx`,
    `${specifier}.ts`,
    `${specifier}.mjs`,
    `${specifier}.js`,
    join(specifier, 'index.tsx'),
    join(specifier, 'index.ts'),
  ];
  for (const candidate of candidates) {
    const abs = resolve(baseDir, candidate);
    if (existsSync(abs)) {
      return pathToFileURL(abs).href;
    }
  }
  return null;
}

export function ensureTsxLoaderRegistered() {
  const g = globalThis;
  if (g[LOADER_KEY]) return;
  g[LOADER_KEY] = true;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (getVirtualMap().has(specifier)) {
        return { url: specifier, shortCircuit: true, format: 'module' };
      }
      if (
        specifier === 'react-dom'
        && context.parentURL
        && context.parentURL !== REACT_DOM_PORTAL_URL
        && context.parentURL !== WORKBENCH_ANCHOR_URL
        && !context.parentURL.includes('/node_modules/')
        && !context.parentURL.includes('\\node_modules\\')
      ) {
        return { url: REACT_DOM_PORTAL_URL, shortCircuit: true, format: 'module' };
      }
      if (specifier.endsWith('.css?inline')) {
        const base = context.parentURL && context.parentURL.startsWith('file://')
          ? dirname(fileURLToPath(context.parentURL.split('?')[0]))
          : process.cwd();
        const target = resolve(base, specifier.slice(0, -'?inline'.length));
        return { url: `${pathToFileURL(target).href}?inline`, shortCircuit: true, format: 'module' };
      }
      if (specifier.endsWith('?raw')) {
        return { url: `phytory-raw:${encodeURIComponent(specifier)}`, shortCircuit: true, format: 'module' };
      }
      if (specifier === 'vega-canvas') {
        return { url: VEGA_CANVAS_URL, shortCircuit: true, format: 'module' };
      }
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if (
          (specifier.startsWith('./') || specifier.startsWith('../'))
          && context.parentURL
          && context.parentURL.startsWith('file://')
        ) {
          const base = dirname(fileURLToPath(context.parentURL.split('?')[0]));
          const found = tryResolveExtensionless(base, specifier);
          if (found) {
            return { url: found, shortCircuit: true, format: 'module' };
          }
        }
        throw error;
      }
    },

    load(url, context, nextLoad) {
      const virtuals = getVirtualMap();
      if (virtuals.has(url)) {
        const src = virtuals.get(url);
        const fsPath = fileURLToPath(url.split('?')[0]);
        const out = transformSync(src, {
          loader: fsPath.endsWith('.ts') ? 'ts' : 'tsx',
          format: 'esm',
          jsx: 'automatic',
          sourcefile: fsPath,
          define: { 'import.meta.env': '{}' },
        });
        return { format: 'module', source: out.code, shortCircuit: true };
      }
      if (url === REACT_DOM_PORTAL_URL) {
        const source = [
          "import { createRequire } from 'node:module';",
          `const real = createRequire(${JSON.stringify(WORKBENCH_ANCHOR_URL)})('react-dom');`,
          "const PORTAL_KEY = Symbol.for('phytory.workbench.ssrPortalInlineCount');",
          'export const createPortal = (children, container, key) => (globalThis[PORTAL_KEY] > 0 ? children : real.createPortal(children, container, key));',
          'export const flushSync = real.flushSync;',
          'export const preconnect = real.preconnect;',
          'export const prefetchDNS = real.prefetchDNS;',
          'export const preinit = real.preinit;',
          'export const preinitModule = real.preinitModule;',
          'export const preload = real.preload;',
          'export const preloadModule = real.preloadModule;',
          'export const requestFormReset = real.requestFormReset;',
          'export const useFormState = real.useFormState;',
          'export const useFormStatus = real.useFormStatus;',
          'export const version = real.version;',
          'export default { ...real, createPortal };',
        ].join('\n');
        return { format: 'module', source, shortCircuit: true };
      }
      if (url === VEGA_CANVAS_URL) {
        return {
          format: 'module',
          source: 'export function canvas() { return null; } export function image() { return null; }',
          shortCircuit: true,
        };
      }
      if (url.startsWith('phytory-raw:')) {
        return { format: 'module', source: 'export default "";', shortCircuit: true };
      }
      const cleanUrl = url.split('?')[0];
      if (url.startsWith('file://') && (url.endsWith('.css?inline') || cleanUrl.endsWith('.css'))) {
        const css = readFileSync(fileURLToPath(cleanUrl), 'utf8');
        return { format: 'module', source: `export default ${JSON.stringify(css)};`, shortCircuit: true };
      }
      if (url.startsWith('file://') && cleanUrl.endsWith('.tsx')) {
        const fsPath = fileURLToPath(cleanUrl);
        const src = readFileSync(fsPath, 'utf8');
        const out = transformSync(src, {
          loader: 'tsx',
          format: 'esm',
          jsx: 'automatic',
          sourcefile: fsPath,
          define: { 'import.meta.env': '{}' },
        });
        return { format: 'module', source: out.code, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

ensureTsxLoaderRegistered();
