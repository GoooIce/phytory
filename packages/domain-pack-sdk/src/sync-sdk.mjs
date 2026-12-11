#!/usr/bin/env node
/**
 * Deterministic vendored snapshot sync and byte-for-byte drift-check CLI/library
 * for the Phytory Domain Pack SDK (ADR-0024).
 *
 * Materializes a frozen, zero-dependency, self-contained copy of the MIT Base
 * Domain Pack SDK + `sdk-manifest.sha256` lockfile into `<target-pack>/vendor/phytory-pack-sdk/`,
 * reusing MIT Base's live authoritative `frontmatter.mjs`, `confined-asset-contract.mjs`,
 * `zip-archive.mjs`, and `BASE_RESERVED_SYMBOLS` without duplicating them inside MIT Base.
 *
 * Usage:
 *   node packages/domain-pack-sdk/src/sync-sdk.mjs <target-pack-dir> [...]
 *   node packages/domain-pack-sdk/src/sync-sdk.mjs --check <target-pack-dir> [...]
 */
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  DEFAULT_MCP_RUNTIME_REL_PATH,
  DEFAULT_VENDOR_SDK_REL_DIR,
  renderSdkMcpRuntimeDevStub,
} from './packager.mjs';
import {
  comparePosixCodePoint,
  sha256Hex,
} from './zip-writer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const DEFAULT_BASE_ROOT = resolve(__dirname, '../../..');
export const DEFAULT_VENDOR_REL_DIR = DEFAULT_VENDOR_SDK_REL_DIR;

const SNAPSHOT_VERBATIM_SOURCES = Object.freeze([
  { target: 'frontmatter.mjs', sourceRel: 'packages/workbench-protocols/src/frontmatter.mjs' },
  { target: 'domain-mode-contract.mjs', sourceRel: 'packages/workbench-protocols/src/domain-mode-contract.mjs' },
  { target: 'confined-asset-contract.mjs', sourceRel: 'packages/workbench-protocols/src/confined-asset-contract.mjs' },
  { target: 'semver-contract.mjs', sourceRel: 'apps/desktop/src/domain-packs/semver-contract.mjs' },
  { target: 'zip-archive.mjs', sourceRel: 'apps/desktop/src/domain-packs/zip-archive.mjs' },
  { target: 'zip-writer.mjs', sourceRel: 'packages/domain-pack-sdk/src/zip-writer.mjs' },
  { target: 'packager.mjs', sourceRel: 'packages/domain-pack-sdk/src/packager.mjs' },
  { target: 'hygiene.mjs', sourceRel: 'packages/domain-pack-sdk/src/hygiene.mjs' },
  { target: 'mcp-stdio-runtime.mjs', sourceRel: 'packages/domain-pack-sdk/src/mcp-stdio-runtime.mjs' },
  { target: 'tier2-smoke-harness.mjs', sourceRel: 'packages/domain-pack-sdk/src/tier2-smoke-harness.mjs' },
  { target: 'panel-client-bridge.js', sourceRel: 'packages/domain-pack-sdk/src/panel-client-bridge.js' },
  { target: 'panel-client-bridge.mjs', sourceRel: 'packages/domain-pack-sdk/src/panel-client-bridge.mjs' },
  { target: 'index.mjs', sourceRel: 'packages/domain-pack-sdk/src/index.mjs' },
]);

export { DEFAULT_MCP_RUNTIME_REL_PATH, renderSdkMcpRuntimeDevStub };

function formatFrozenArray(values) {
  return `Object.freeze(${JSON.stringify([...values], null, 2)})`;
}

function formatFrozenSymbolMap(map) {
  const keys = Object.keys(map).sort(comparePosixCodePoint);
  const lines = keys.map((key) => {
    const arr = JSON.stringify([...map[key]], null, 2)
      .split('\n')
      .map((l, idx) => (idx === 0 ? l : `  ${l}`))
      .join('\n');
    return `  ${key}: Object.freeze(${arr}),`;
  });
  return `Object.freeze({\n${lines.join('\n')}\n})`;
}

/**
 * Deterministically render a zero-import vendored `phytory-skills-catalog.mjs`
 * data snapshot so verbatim `domain-mode-contract.mjs` works identically offline
 * inside `vendor/phytory-pack-sdk/` with zero external dependencies (ADR-0024).
 */
export function renderVendoredPhytorySkillsCatalogModule(liveSymbols) {
  return `/**
 * Frozen MIT Base reserved-skill catalog snapshot generated deterministically by
 * \`packages/domain-pack-sdk/src/sync-sdk.mjs\` (ADR-0008 / ADR-0024).
 *
 * Do not edit manually; re-run sync-sdk.mjs from MIT Base when base skills change.
 */

export const BASE_PHYTORY_SLASH_COMMANDS = ${formatFrozenArray(liveSymbols.BASE_PHYTORY_SLASH_COMMANDS)};

export const RETIRED_SKILL_NAMES = ${formatFrozenArray(liveSymbols.RETIRED_SKILL_NAMES)};

export const EXCLUDED_UPSTREAM_MISC_SKILLS = ${formatFrozenArray(liveSymbols.EXCLUDED_UPSTREAM_MISC_SKILLS)};
`;
}

/**
 * Deterministically render a vendored `reserved-symbols.mjs` snapshot derived
 * directly from MIT Base's authoritative reserved catalog (ADR-0008 / ADR-0024).
 */
export function renderVendoredReservedSymbolsModule(liveSymbols) {
  return `/**
 * Frozen MIT Base reserved-symbol snapshot generated deterministically by
 * \`packages/domain-pack-sdk/src/sync-sdk.mjs\` (ADR-0008 / ADR-0024).
 *
 * Do not edit manually; re-run sync-sdk.mjs from MIT Base when base symbols change.
 */
import {
  formatMcpPublicToolName,
  getReservedSkillNameReason,
} from './domain-mode-contract.mjs';
import {
  BASE_PHYTORY_SLASH_COMMANDS,
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
} from './phytory-skills-catalog.mjs';

export const BASE_RESERVED_SYMBOLS = ${formatFrozenSymbolMap(liveSymbols.BASE_RESERVED_SYMBOLS)};

export {
  BASE_PHYTORY_SLASH_COMMANDS,
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
  getReservedSkillNameReason,
};

export const RESERVED_BASE_SKILL_NAMES = ${formatFrozenArray(liveSymbols.RESERVED_BASE_SKILL_NAMES)};

export const RESERVED_BASE_SKILLS = Object.freeze(new Set(RESERVED_BASE_SKILL_NAMES));

export function isReservedBaseSkillName(rawName) {
  return getReservedSkillNameReason(rawName) !== null;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractDeclaredSymbols(manifest, { skills = null } = {}) {
  const tools = new Set();
  const presets = new Set();
  const slashCommands = new Set();
  const navSlots = new Set();
  const reportPresets = new Set();
  const stageActions = new Set();
  const stageViews = new Set();
  const mcpServers = new Set();

  if (Array.isArray(manifest?.dshPlugin?.tools)) {
    for (const t of manifest.dshPlugin.tools) {
      if (typeof t === 'string' && t.trim()) tools.add(t.trim());
    }
  }
  if (Array.isArray(manifest?.tools)) {
    for (const t of manifest.tools) {
      if (typeof t === 'string' && t.trim()) tools.add(t.trim());
    }
  }
  if (isPlainObject(manifest?.domainMode)) {
    const presetId = typeof manifest.domainMode.presetId === 'string' ? manifest.domainMode.presetId.trim() : '';
    if (presetId) presets.add(presetId);
  }
  const ext = manifest?.workbenchExtensions;
  if (isPlainObject(ext)) {
    if (Array.isArray(ext.presets)) {
      for (const p of ext.presets) {
        const id = typeof p === 'string' ? p.trim() : typeof p?.id === 'string' ? p.id.trim() : '';
        if (id) presets.add(id);
      }
    }
    if (isPlainObject(ext.protocolPresets)) {
      for (const p of Object.values(ext.protocolPresets)) {
        if (typeof p === 'string' && p.trim()) presets.add(p.trim());
      }
    }
    if (Array.isArray(ext.slashSkills)) {
      for (const s of ext.slashSkills) {
        const name = typeof s === 'string' ? s.trim() : typeof s?.name === 'string' ? s.name.trim() : '';
        if (name) slashCommands.add(name);
      }
    }
    if (Array.isArray(ext.navSlots)) {
      for (const slot of ext.navSlots) {
        if (typeof slot === 'string' && slot.trim()) navSlots.add(slot.trim());
      }
    }
    if (Array.isArray(ext.ledgerRoutes)) {
      for (const route of ext.ledgerRoutes) {
        const id =
          typeof route === 'string'
            ? route.trim()
            : typeof route?.navSlot === 'string' && route.navSlot.trim()
              ? route.navSlot.trim()
              : typeof route?.id === 'string'
                ? route.id.trim()
                : '';
        if (id) navSlots.add(id);
      }
    }
    if (Array.isArray(ext.reportPresets)) {
      for (const preset of ext.reportPresets) {
        const id = typeof preset === 'string' ? preset.trim() : typeof preset?.id === 'string' ? preset.id.trim() : '';
        if (id) reportPresets.add(id);
      }
    }
    if (Array.isArray(ext.stageActions)) {
      for (const actionDef of ext.stageActions) {
        const name =
          typeof actionDef === 'string'
            ? actionDef.trim()
            : typeof actionDef?.name === 'string'
              ? actionDef.name.trim()
              : '';
        if (name) stageActions.add(name);
      }
    }
    if (Array.isArray(ext.stageViews)) {
      for (const viewDef of ext.stageViews) {
        const id =
          typeof viewDef === 'string'
            ? viewDef.trim()
            : typeof viewDef?.id === 'string'
              ? viewDef.id.trim()
              : '';
        if (id) stageViews.add(id);
      }
    }
  }

  const skillSources = [
    ...(Array.isArray(manifest?.skills) ? manifest.skills : []),
    ...(Array.isArray(skills) ? skills : []),
  ];
  for (const skill of skillSources) {
    const name =
      typeof skill === 'string'
        ? skill.trim()
        : typeof skill?.name === 'string'
          ? skill.name.trim()
          : '';
    if (name) slashCommands.add(name);
  }

  if (Array.isArray(manifest?.isolatedPanels)) {
    for (const panel of manifest.isolatedPanels) {
      const slot =
        typeof panel?.routeId === 'string' && panel.routeId.trim()
          ? panel.routeId.trim()
          : typeof panel?.id === 'string'
            ? panel.id.trim()
            : '';
      if (slot) navSlots.add(slot);
    }
  }

  if (Array.isArray(manifest?.mcpServers)) {
    for (const srv of manifest.mcpServers) {
      if (!isPlainObject(srv) || typeof srv.serverName !== 'string' || !srv.serverName.trim()) continue;
      const serverName = srv.serverName.trim();
      mcpServers.add(serverName);
      if (Array.isArray(srv.declaredTools)) {
        for (const t of srv.declaredTools) {
          if (isPlainObject(t) && typeof t.name === 'string' && t.name.trim()) {
            tools.add(formatMcpPublicToolName(serverName, t.name.trim()));
          }
        }
      }
    }
  }

  return {
    tools: [...tools],
    presets: [...presets],
    slashCommands: [...slashCommands],
    navSlots: [...navSlots],
    reportPresets: [...reportPresets],
    stageActions: [...stageActions],
    stageViews: [...stageViews],
    mcpServers: [...mcpServers],
  };
}

export function detectBaseSymbolCollisions({
  manifest,
  skills = null,
  baseSymbols = BASE_RESERVED_SYMBOLS,
} = {}) {
  const candidate = extractDeclaredSymbols(manifest || {}, { skills });
  const collisions = [];
  const categories = [
    ['tools', 'dsh_tool'],
    ['presets', 'preset'],
    ['slashCommands', 'slash_command'],
    ['navSlots', 'nav_slot'],
    ['reportPresets', 'report_preset'],
    ['stageActions', 'stage_action'],
    ['stageViews', 'stage_view'],
    ['mcpServers', 'mcp_server'],
  ];

  for (const [field, kind] of categories) {
    const baseSet = new Set(baseSymbols[field] || []);
    for (const sym of candidate[field]) {
      if (baseSet.has(sym)) {
        collisions.push({ kind, symbol: sym, owner: 'base' });
      } else if (field === 'slashCommands' && getReservedSkillNameReason(sym) !== null) {
        collisions.push({ kind, symbol: sym, owner: 'base' });
      }
    }
  }

  return {
    ok: collisions.length === 0,
    collisions,
  };
}
`;
}

/**
 * Build the deterministic in-memory vendored snapshot of the Domain Pack SDK
 * from a MIT Base checkout.
 */
export async function buildVendoredSdkSnapshot({ baseRoot = DEFAULT_BASE_ROOT } = {}) {
  const absBase = resolve(baseRoot);
  const files = new Map();

  for (const spec of SNAPSHOT_VERBATIM_SOURCES) {
    const absSource = join(absBase, spec.sourceRel);
    if (!existsSync(absSource)) {
      throw new Error(`Missing MIT Base SDK source file: ${absSource}`);
    }
    files.set(spec.target, await readFile(absSource));
  }

  const liveReservedPath = join(absBase, 'packages/domain-pack-sdk/src/reserved-symbols.mjs');
  if (!existsSync(liveReservedPath)) {
    throw new Error(`Missing MIT Base reserved-symbols module: ${liveReservedPath}`);
  }
  const liveReservedMod = await import(pathToFileURL(liveReservedPath).href);
  const skillsCatalogSource = renderVendoredPhytorySkillsCatalogModule(liveReservedMod);
  files.set('phytory-skills-catalog.mjs', Buffer.from(skillsCatalogSource, 'utf8'));
  const reservedSource = renderVendoredReservedSymbolsModule(liveReservedMod);
  files.set('reserved-symbols.mjs', Buffer.from(reservedSource, 'utf8'));

  const sortedPaths = [...files.keys()].sort(comparePosixCodePoint);
  const fileList = sortedPaths.map((relPath) => {
    const buf = files.get(relPath);
    return {
      path: relPath,
      sha256: sha256Hex(buf),
      bytes: buf.length,
    };
  });
  const manifestText = fileList.map((item) => `${item.sha256}  ${item.path}\n`).join('');

  return {
    baseRoot: absBase,
    files,
    fileList,
    manifestText,
    manifestBuffer: Buffer.from(manifestText, 'utf8'),
  };
}

async function listExistingFiles(rootDir) {
  const found = [];
  const symlinks = [];
  if (!existsSync(rootDir)) return { found, symlinks };

  async function walk(absDir, relPrefix) {
    const names = (await readdir(absDir)).sort(comparePosixCodePoint);
    for (const name of names) {
      const full = join(absDir, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const lst = await lstat(full);
      if (lst.isSymbolicLink()) {
        symlinks.push(rel);
      } else if (lst.isDirectory()) {
        await walk(full, rel);
      } else if (lst.isFile()) {
        found.push(rel);
      }
    }
  }

  await walk(rootDir, '');
  return { found, symlinks };
}

async function detectSiblingMcpRuntimeTarget(absTarget, mcpRuntimeRelPath = DEFAULT_MCP_RUNTIME_REL_PATH) {
  const dest = join(absTarget, mcpRuntimeRelPath);
  if (existsSync(dest)) return mcpRuntimeRelPath;
  const mcpDir = dirname(dest);
  if (!existsSync(mcpDir)) return null;
  const lst = await lstat(mcpDir);
  if (lst.isSymbolicLink() || !lst.isDirectory()) return null;
  const names = (await readdir(mcpDir)).sort(comparePosixCodePoint);
  for (const name of names) {
    if (!/\.(?:mjs|js)$/i.test(name)) continue;
    const full = join(mcpDir, name);
    const fLst = await lstat(full);
    if (fLst.isSymbolicLink() || !fLst.isFile()) continue;
    const text = await readFile(full, 'utf8');
    if (/['"]\.\/mcp-stdio-runtime\.mjs['"]/.test(text)) {
      return mcpRuntimeRelPath;
    }
  }
  return null;
}

/**
 * Sync the frozen Domain Pack SDK snapshot into `<targetPackDir>/<vendorRelDir>`.
 * Also syncs `<targetPackDir>/src/mcp/mcp-stdio-runtime.mjs` whenever a pack's
 * `src/mcp/` server imports `./mcp-stdio-runtime.mjs` (or already contains it).
 */
export async function syncVendoredSdk({
  targetPackDir,
  baseRoot = DEFAULT_BASE_ROOT,
  vendorRelDir = DEFAULT_VENDOR_REL_DIR,
  syncMcpRuntime = 'auto',
  mcpRuntimeRelPath = DEFAULT_MCP_RUNTIME_REL_PATH,
} = {}) {
  const absTarget = resolve(targetPackDir);
  if (!existsSync(absTarget)) {
    throw new Error(`Target pack directory not found: ${absTarget}`);
  }
  const vendorDir = join(absTarget, vendorRelDir);
  if (existsSync(vendorDir)) {
    const lst = await lstat(vendorDir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new Error(`Refusing to sync into non-directory or symlink path: ${vendorDir}`);
    }
  }

  const snapshot = await buildVendoredSdkSnapshot({ baseRoot });
  const expectedFiles = new Map(snapshot.files);
  expectedFiles.set('sdk-manifest.sha256', snapshot.manifestBuffer);

  await mkdir(vendorDir, { recursive: true });
  const existing = await listExistingFiles(vendorDir);

  const removed = [];
  for (const badLink of existing.symlinks) {
    await rm(join(vendorDir, badLink), { force: true });
    removed.push(badLink);
  }
  for (const rel of existing.found) {
    if (!expectedFiles.has(rel)) {
      await rm(join(vendorDir, rel), { force: true });
      removed.push(rel);
    }
  }

  const written = [];
  for (const rel of [...expectedFiles.keys()].sort(comparePosixCodePoint)) {
    const dest = join(vendorDir, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, expectedFiles.get(rel));
    written.push(rel);
  }

  let syncedMcpRuntimePath = null;
  const runtimeTargetRel =
    syncMcpRuntime === true
      ? mcpRuntimeRelPath
      : syncMcpRuntime === 'auto'
        ? await detectSiblingMcpRuntimeTarget(absTarget, mcpRuntimeRelPath)
        : null;
  if (runtimeTargetRel) {
    const runtimeDest = join(absTarget, runtimeTargetRel);
    if (existsSync(runtimeDest)) {
      const rLst = await lstat(runtimeDest);
      if (rLst.isSymbolicLink()) {
        await rm(runtimeDest, { force: true });
      }
    }
    await mkdir(dirname(runtimeDest), { recursive: true });
    const stubBuf = Buffer.from(
      renderSdkMcpRuntimeDevStub({ vendorRelDir, mcpRuntimeRelPath: runtimeTargetRel }),
      'utf8',
    );
    await writeFile(runtimeDest, stubBuf);
    syncedMcpRuntimePath = runtimeTargetRel;
  }

  return {
    ok: true,
    vendorDir,
    fileCount: snapshot.fileList.length,
    written,
    removed: removed.sort(comparePosixCodePoint),
    syncedMcpRuntimePath,
    manifestSha256: sha256Hex(snapshot.manifestBuffer),
  };
}

/**
 * Verify byte-for-byte parity between `<targetPackDir>/<vendorRelDir>` (and any
 * sibling `src/mcp/mcp-stdio-runtime.mjs`) and live MIT Base.
 */
export async function checkVendoredSdk({
  targetPackDir,
  baseRoot = DEFAULT_BASE_ROOT,
  vendorRelDir = DEFAULT_VENDOR_REL_DIR,
  checkMcpRuntime = 'auto',
  mcpRuntimeRelPath = DEFAULT_MCP_RUNTIME_REL_PATH,
} = {}) {
  const absTarget = resolve(targetPackDir);
  const vendorDir = join(absTarget, vendorRelDir);
  const snapshot = await buildVendoredSdkSnapshot({ baseRoot });
  const expectedFiles = new Map(snapshot.files);
  expectedFiles.set('sdk-manifest.sha256', snapshot.manifestBuffer);

  const drift = [];
  if (!existsSync(vendorDir)) {
    drift.push({
      kind: 'missing-dir',
      path: vendorRelDir,
      message: `Vendored SDK snapshot directory does not exist: ${vendorDir}`,
    });
    return {
      ok: false,
      vendorDir,
      expectedFileCount: snapshot.fileList.length,
      drift,
    };
  }

  const rootLst = await lstat(vendorDir);
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    drift.push({
      kind: 'invalid-dir',
      path: vendorRelDir,
      message: `Vendored SDK path must be a regular directory: ${vendorDir}`,
    });
    return {
      ok: false,
      vendorDir,
      expectedFileCount: snapshot.fileList.length,
      drift,
    };
  }

  const existing = await listExistingFiles(vendorDir);
  for (const sym of existing.symlinks) {
    drift.push({
      kind: 'symlink',
      path: sym,
      message: `Symlink forbidden inside vendored SDK snapshot: ${sym}`,
    });
  }

  const actualSet = new Set(existing.found);
  for (const rel of [...expectedFiles.keys()].sort(comparePosixCodePoint)) {
    if (!actualSet.has(rel)) {
      drift.push({
        kind: 'missing',
        path: rel,
        message: `Missing vendored SDK file: ${rel}`,
      });
      continue;
    }
    const expectedBuf = expectedFiles.get(rel);
    const actualBuf = await readFile(join(vendorDir, rel));
    if (Buffer.compare(expectedBuf, actualBuf) !== 0) {
      drift.push({
        kind: 'modified',
        path: rel,
        message: `Byte drift detected in ${rel} (expected sha256=${sha256Hex(expectedBuf).slice(0, 12)}, got ${sha256Hex(actualBuf).slice(0, 12)})`,
      });
    }
  }

  for (const rel of existing.found) {
    if (!expectedFiles.has(rel)) {
      drift.push({
        kind: 'extra',
        path: rel,
        message: `Unexpected extra file in vendored SDK snapshot: ${rel}`,
      });
    }
  }

  const runtimeTargetRel =
    checkMcpRuntime === true
      ? mcpRuntimeRelPath
      : checkMcpRuntime === 'auto'
        ? await detectSiblingMcpRuntimeTarget(absTarget, mcpRuntimeRelPath)
        : null;
  if (runtimeTargetRel) {
    const runtimeDest = join(absTarget, runtimeTargetRel);
    const expectedRuntimeBuf = Buffer.from(
      renderSdkMcpRuntimeDevStub({ vendorRelDir, mcpRuntimeRelPath: runtimeTargetRel }),
      'utf8',
    );
    if (!existsSync(runtimeDest)) {
      drift.push({
        kind: 'missing',
        path: runtimeTargetRel,
        message: `Missing synced sibling MCP runtime dev stub: ${runtimeTargetRel}`,
      });
    } else {
      const rLst = await lstat(runtimeDest);
      if (rLst.isSymbolicLink() || !rLst.isFile()) {
        drift.push({
          kind: 'symlink',
          path: runtimeTargetRel,
          message: `Sibling MCP runtime dev stub must be a regular file: ${runtimeTargetRel}`,
        });
      } else {
        const actualRuntimeBuf = await readFile(runtimeDest);
        if (Buffer.compare(expectedRuntimeBuf, actualRuntimeBuf) !== 0) {
          drift.push({
            kind: 'modified',
            path: runtimeTargetRel,
            message: `Byte drift detected in ${runtimeTargetRel} (expected canonical 1-line dev stub sha256=${sha256Hex(expectedRuntimeBuf).slice(0, 12)}, got ${sha256Hex(actualRuntimeBuf).slice(0, 12)})`,
          });
        }
      }
    }
  }

  return {
    ok: drift.length === 0,
    vendorDir,
    expectedFileCount: snapshot.fileList.length,
    drift,
  };
}

function parseCliArgs(argv) {
  const opts = {
    check: false,
    baseRoot: DEFAULT_BASE_ROOT,
    vendorRelDir: DEFAULT_VENDOR_REL_DIR,
    targets: [],
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--base' || arg.startsWith('--base=')) {
      const val = arg === '--base' ? argv[++i] : arg.slice('--base='.length);
      if (!val) throw new Error('--base requires a directory path');
      opts.baseRoot = resolve(val);
    } else if (arg === '--vendor-dir' || arg.startsWith('--vendor-dir=')) {
      const val = arg === '--vendor-dir' ? argv[++i] : arg.slice('--vendor-dir='.length);
      if (!val) throw new Error('--vendor-dir requires a relative path');
      opts.vendorRelDir = val;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI option: ${arg}`);
    } else {
      opts.targets.push(resolve(arg));
    }
  }
  return opts;
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || opts.targets.length === 0) {
    process.stdout.write(
      [
        'Usage: node packages/domain-pack-sdk/src/sync-sdk.mjs [--check] [--base <phytory-dir>] [--vendor-dir <rel>] <pack-dir> [...]',
        '',
        'Options:',
        '  --check             Verify byte-for-byte parity without writing files (exits 1 on drift)',
        '  --base <dir>        MIT Base checkout root (default: repo containing this script)',
        `  --vendor-dir <rel>  Target relative directory inside each pack (default: ${DEFAULT_VENDOR_REL_DIR})`,
        '  -h, --help          Show this help message',
        '',
      ].join('\n'),
    );
    process.exit(opts.help ? 0 : 2);
  }

  let hasDrift = false;
  for (const target of opts.targets) {
    if (opts.check) {
      const res = await checkVendoredSdk({
        targetPackDir: target,
        baseRoot: opts.baseRoot,
        vendorRelDir: opts.vendorRelDir,
      });
      if (res.ok) {
        process.stdout.write(`[sync-sdk] OK (${res.expectedFileCount} files verified): ${res.vendorDir}\n`);
      } else {
        hasDrift = true;
        process.stderr.write(`[sync-sdk] DRIFT (${res.drift.length} issue(s)) in ${res.vendorDir}:\n`);
        for (const d of res.drift) {
          process.stderr.write(`  - [${d.kind}] ${d.path}: ${d.message}\n`);
        }
      }
    } else {
      const res = await syncVendoredSdk({
        targetPackDir: target,
        baseRoot: opts.baseRoot,
        vendorRelDir: opts.vendorRelDir,
      });
      process.stdout.write(
        `[sync-sdk] SYNCED ${res.fileCount} SDK files (+ sdk-manifest.sha256, removed=${res.removed.length}): ${res.vendorDir}\n`,
      );
    }
  }

  process.exit(hasDrift ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    process.stderr.write(`[sync-sdk] ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  });
}
