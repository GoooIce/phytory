import { build, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const PRODUCTION_DEFINE = {
  'process.env.NODE_ENV': JSON.stringify('production'),
  'process.env': JSON.stringify({ NODE_ENV: 'production' }),
};

function workbench3dChunkPlugin(): Plugin {
  let built = false;
  return {
    name: 'workbench-3d-chunk',
    apply: 'build',
    async closeBundle() {
      if (built) return;
      built = true;
      await build({
        configFile: false,
        define: PRODUCTION_DEFINE,
        logLevel: 'warn',
        build: {
          target: 'es2022',
          outDir: 'dist',
          emptyOutDir: false,
          minify: 'esbuild',
          cssCodeSplit: false,
          sourcemap: false,
          lib: {
            entry: 'src/canvas/materials/model3d-runtime.ts',
            formats: ['es'],
            fileName: () => 'workbench-3d.mjs',
          },
          rollupOptions: {
            output: {
              inlineDynamicImports: true,
            },
          },
        },
      });
    },
  };
}

// One ESM file, loaded by the dsh client half through a same-origin dynamic
// import. CSS is imported with ?inline and injected into the workbench's
// shadow root, so no stylesheet can reach the host document.
export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), workbench3dChunkPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // The dsh page (phytory-app://app or another localhost port) imports this
    // module directly during HMR development, so assets and CORS must resolve
    // against the Vite origin explicitly.
    origin: 'http://127.0.0.1:5173',
    cors: true,
    hmr: { host: '127.0.0.1', port: 5173 },
  },
  // Library mode does not get Vite's app-build NODE_ENV replacement. React
  // reads process.env.NODE_ENV at module scope; without this the bundle throws
  // "process is not defined" in the browser. Keep dev server in development
  // mode so React Fast Refresh works cleanly.
  define: command === 'build' ? PRODUCTION_DEFINE : undefined,
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    minify: 'esbuild',
    cssCodeSplit: false,
    sourcemap: false,
    lib: {
      entry: 'src/main.tsx',
      formats: ['es'],
      fileName: () => 'workbench.mjs',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
}));
