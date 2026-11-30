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

  const cleanup = async () => {
    if (!htmlElement) Reflect.deleteProperty(globalThis, 'HTMLElement');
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
          },
        },
      ],
    });
    const entry = join(directory, 'render.cjs');
    await writeFile(entry, compiled.outputFiles[0].text);
    if (!htmlElement) {
      Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
    }
    const exports = createRequire(import.meta.url)(entry) as T;
    return { exports, dispose: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
