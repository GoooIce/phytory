import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Compile and load an inline TSX harness module for Node SSR unit tests.
 *
 * Handles Vite `?inline` CSS imports and installs a minimal `HTMLElement`
 * global stub when absent in Node. Call `dispose()` in `after(...)`.
 */
export async function loadTsxHarness<T extends Record<string, unknown>>({
  contents,
  resolveDir,
  sourcefile = 'tsx-harness.tsx',
  prefix = 'phytory-tsx-harness-',
}: {
  contents: string;
  resolveDir: string;
  sourcefile?: string;
  prefix?: string;
}): Promise<{ exports: T; dispose: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const htmlElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const documentCtor = Object.getOwnPropertyDescriptor(globalThis, 'Document');

  const cleanup = async () => {
    if (!htmlElement) Reflect.deleteProperty(globalThis, 'HTMLElement');
    if (!documentCtor) Reflect.deleteProperty(globalThis, 'Document');
    await rm(directory, { recursive: true, force: true });
  };

  try {
    const compiled = await build({
      stdin: { contents, resolveDir, loader: 'tsx', sourcefile },
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      logLevel: 'silent',
      define: { 'import.meta.env': '{}' },
      loader: { '.css': 'text' },
      plugins: [
        {
          name: 'inline-styles',
          setup(api) {
            api.onResolve({ filter: /\.css\?inline$/ }, (args) => ({
              path: resolve(args.resolveDir, args.path.replace(/\?inline$/, '')),
              namespace: 'style-text',
            }));
            api.onLoad({ filter: /.*/, namespace: 'style-text' }, async (args) => ({
              contents: await readFile(args.path, 'utf8'),
              loader: 'text',
            }));
            api.onResolve({ filter: /\?raw$/ }, (args) => ({
              path: args.path,
              namespace: 'raw-stub',
            }));
            api.onLoad({ filter: /.*/, namespace: 'raw-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js',
            }));
            api.onResolve({ filter: /^vega-canvas$/ }, (args) => ({
              path: args.path,
              namespace: 'vega-canvas-stub',
            }));
            api.onLoad({ filter: /.*/, namespace: 'vega-canvas-stub' }, () => ({
              contents: 'export function canvas() { return null; } export function image() { return null; }',
              loader: 'js',
            }));
          },
        },
      ],
    });
    const entry = join(directory, 'render.cjs');
    await writeFile(entry, compiled.outputFiles[0].text);
    if (!htmlElement) {
      Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
    }
    if (!documentCtor) {
      Object.defineProperty(globalThis, 'Document', { configurable: true, value: class {} });
    }
    const exports = createRequire(import.meta.url)(entry) as T;
    return { exports, dispose: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
