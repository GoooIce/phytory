#!/usr/bin/env node
/**
 * Deterministic compiler for `workbench/dsh/client.js`.
 *
 * Bundles `workbench/dsh/client-src/{entry.mjs,floating-popover.mjs,host-bridge.mjs,model-connection.mjs,sidebar-locale.mjs,sidebar-primitives.mjs,sidebar-pure.mjs,sidebar-shell.mjs,client.css}`
 * into the checked-in single-file classic host script loaded by `dsh` via `window.__ModuleLoader__.load`.
 *
 * Usage:
 *   node workbench/scripts/build_dsh_client.mjs          # write workbench/dsh/client.js
 *   node workbench/scripts/build_dsh_client.mjs --check  # fail if workbench/dsh/client.js drifted
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as esbuild } from 'esbuild'
import { transform as lightningcssTransform } from 'lightningcss'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_WORKBENCH_DIR = resolve(SCRIPT_DIR, '..')
const DEFAULT_REPO_ROOT = resolve(DEFAULT_WORKBENCH_DIR, '..')

const GENERATED_BANNER = [
  '// GENERATED FILE — DO NOT EDIT DIRECTLY.',
  '// First-party native dsh client adapter, ported from dsh-thoughtdag 0.5.22.',
  '// Upstream 7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f, MIT; see ../LICENSE and ../UPSTREAM.md.',
  '// Source: workbench/dsh/client-src/{entry.mjs,floating-popover.mjs,host-bridge.mjs,model-connection.mjs,sidebar-locale.mjs,sidebar-primitives.mjs,sidebar-pure.mjs,sidebar-shell.mjs,client.css}',
  '// Rebuild: npm --prefix workbench run build:client',
].join('\n')

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function validateClientCssSyntax(cssText, filename = 'client.css') {
  if (typeof cssText !== 'string') {
    throw new TypeError(`[build-dsh-client] CSS source for ${filename} must be a string`)
  }
  let transformed
  try {
    transformed = lightningcssTransform({
      filename,
      code: Buffer.from(cssText, 'utf8'),
      errorRecovery: false,
    })
  } catch (error) {
    const loc = error?.loc
    const where = loc && typeof loc.line === 'number'
      ? `:${loc.line}:${loc.column ?? 0}`
      : ''
    throw new Error(
      `[build-dsh-client] CSS syntax error in ${filename}${where}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  if (Array.isArray(transformed?.warnings) && transformed.warnings.length > 0) {
    const first = transformed.warnings[0]
    const loc = first?.loc
    const where = loc && typeof loc.line === 'number'
      ? `:${loc.line}:${loc.column ?? 0}`
      : ''
    throw new Error(
      `[build-dsh-client] CSS syntax warning in ${filename}${where}: ${first?.message ?? 'invalid syntax'}`,
    )
  }
  return transformed
}

export async function compileDshClientBundle({ workbenchDir = DEFAULT_WORKBENCH_DIR } = {}) {
  const clientSrcDir = join(workbenchDir, 'dsh', 'client-src')
  const clientCssPath = join(clientSrcDir, 'client.css')
  const clientCssText = readFileSync(clientCssPath, 'utf8')
  validateClientCssSyntax(clientCssText, clientCssPath)

  const entryVirtual = [
    "import clientCss from './client.css'",
    "import { registerDshThoughtDagClient } from './entry.mjs'",
    'registerDshThoughtDagClient(globalThis.window, { cssText: clientCss })',
  ].join('\n')

  const protocolsFallbackPlugin = {
    name: 'phytory-workbench-protocols-fallback',
    setup(build) {
      build.onResolve({ filter: /packages\/workbench-protocols\/src\// }, (args) => {
        const localTarget = resolve(args.resolveDir, args.path)
        if (existsSync(localTarget)) {
          return { path: localTarget }
        }
        const marker = 'packages/workbench-protocols/src/'
        const idx = args.path.indexOf(marker)
        if (idx >= 0) {
          const fallbackTarget = join(DEFAULT_REPO_ROOT, args.path.slice(idx))
          if (existsSync(fallbackTarget)) {
            return { path: fallbackTarget }
          }
        }
        return null
      })
    },
  }

  const result = await esbuild({
    absWorkingDir: workbenchDir,
    stdin: {
      contents: entryVirtual,
      resolveDir: clientSrcDir,
      sourcefile: 'dsh-thoughtdag-bundle-entry.mjs',
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    loader: { '.css': 'text' },
    plugins: [protocolsFallbackPlugin],
    banner: { js: GENERATED_BANNER },
  })

  if (!Array.isArray(result.outputFiles) || result.outputFiles.length !== 1) {
    throw new Error('esbuild did not produce a single dsh client bundle output')
  }
  const normalized = result.outputFiles[0].text.replace(/\r\n/g, '\n')
  const code = normalized.endsWith('\n') ? normalized : `${normalized}\n`
  return {
    code,
    sha256: sha256(code),
    bytes: Buffer.byteLength(code, 'utf8'),
    outPath: join(workbenchDir, 'dsh', 'client.js'),
  }
}

export async function writeDshClientBundle({ workbenchDir = DEFAULT_WORKBENCH_DIR } = {}) {
  const built = await compileDshClientBundle({ workbenchDir })
  writeFileSync(built.outPath, built.code, 'utf8')
  return built
}

export async function checkDshClientBundle({ workbenchDir = DEFAULT_WORKBENCH_DIR } = {}) {
  const built = await compileDshClientBundle({ workbenchDir })
  if (!existsSync(built.outPath)) {
    return {
      ok: false,
      reason: 'missing',
      outPath: built.outPath,
      expectedSha256: built.sha256,
      actualSha256: null,
    }
  }
  const current = readFileSync(built.outPath, 'utf8').replace(/\r\n/g, '\n')
  const actualSha = sha256(current)
  return {
    ok: current === built.code,
    reason: current === built.code ? 'up-to-date' : 'drifted',
    outPath: built.outPath,
    expectedSha256: built.sha256,
    actualSha256: actualSha,
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const checkOnly = args.has('--check')
  if (checkOnly) {
    const status = await checkDshClientBundle()
    if (status.ok) {
      console.log(`[build-dsh-client] up to date (${status.expectedSha256.slice(0, 12)})`)
      return
    }
    console.error(
      `[build-dsh-client] ${status.reason}: workbench/dsh/client.js does not match workbench/dsh/client-src/. `
      + 'Run `npm --prefix workbench run build:client` and commit the updated bundle.',
    )
    process.exitCode = 1
    return
  }
  const built = await writeDshClientBundle()
  console.log(`[build-dsh-client] wrote workbench/dsh/client.js (${built.bytes} bytes, sha256=${built.sha256.slice(0, 12)})`)
}

const isDirectCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectCli) {
  await main()
}
