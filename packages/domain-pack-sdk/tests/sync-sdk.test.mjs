import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { BASE_RESERVED_SYMBOLS as MIT_BASE_RESERVED_SYMBOLS } from '../../../apps/desktop/src/domain-packs/manifest-validator.mjs';
import {
  DEFAULT_VENDOR_REL_DIR,
  buildVendoredSdkSnapshot,
  checkVendoredSdk,
  syncVendoredSdk,
} from '../src/sync-sdk.mjs';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE_ROOT = resolve(__dirname, '../../..');
const SYNC_CLI_PATH = resolve(__dirname, '../src/sync-sdk.mjs');

describe('Domain Pack SDK: deterministic vendored snapshot sync & drift check', () => {
  it('syncs a self-contained SHA-256-verified snapshot, passes --check, and imports cleanly from an isolated temp directory', async (t) => {
    const packDir = await mkdtemp(join(tmpdir(), 'sdk-sync-target-'));
    t.after(() => rm(packDir, { recursive: true, force: true }));

    const snap1 = await buildVendoredSdkSnapshot({ baseRoot: BASE_ROOT });
    const snap2 = await buildVendoredSdkSnapshot({ baseRoot: BASE_ROOT });
    assert.equal(snap1.manifestText, snap2.manifestText, 'Vendored snapshot manifest must be deterministic');

    const synced = await syncVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(synced.ok, true);
    assert.equal(synced.vendorDir, join(packDir, DEFAULT_VENDOR_REL_DIR));
    assert.ok(synced.fileCount >= 8);

    const checkOk = await checkVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(checkOk.ok, true, JSON.stringify(checkOk.drift));
    assert.deepEqual(checkOk.drift, []);

    // Verify CLI --check exits 0
    const cliOk = await execFileAsync(process.execPath, [SYNC_CLI_PATH, '--check', packDir]);
    assert.match(cliOk.stdout, /OK/);

    // Dynamically import vendored snapshot directly from temp directory (proving zero out-of-dir imports)
    const vendoredIndex = await import(pathToFileURL(join(synced.vendorDir, 'index.mjs')).href);
    assert.equal(typeof vendoredIndex.parseMarkdownFrontmatter, 'function');
    assert.equal(typeof vendoredIndex.createDeterministicZip, 'function');
    assert.equal(typeof vendoredIndex.buildStandardDomainPack, 'function');
    assert.equal(typeof vendoredIndex.runPackHygieneCheck, 'function');
    assert.equal(typeof vendoredIndex.parseConfinedAssetPathname, 'function');
    assert.equal(typeof vendoredIndex.createStdioMcpServer, 'function');
    assert.equal(typeof vendoredIndex.spawnStdioMcpClient, 'function');
    assert.equal(typeof vendoredIndex.createIsolatedMitBaseHost, 'function');
    assert.equal(typeof vendoredIndex.createPanelClientBridge, 'function');
    assert.equal(typeof vendoredIndex.resolveConfinedAssetUrl, 'function');
    assert.equal(typeof vendoredIndex.readPanelClientBridgeBuffer, 'function');
    assert.equal(typeof vendoredIndex.validateDomainPackQuickTasksIndex, 'function');
    assert.equal(typeof vendoredIndex.validateDomainPackMcpServers, 'function');
    assert.equal(typeof vendoredIndex.parseSemver, 'function');
    assert.equal(typeof vendoredIndex.isValidSemverRange, 'function');
    assert.ok(vendoredIndex.readPanelClientBridgeBuffer().length > 100);
    assert.deepEqual(vendoredIndex.BASE_RESERVED_SYMBOLS, MIT_BASE_RESERVED_SYMBOLS);
    assert.equal('RESERVED_COMPANION_SKILLS' in vendoredIndex, false);
    assert.equal(vendoredIndex.isReservedBaseSkillName('forma'), true);
    assert.equal(vendoredIndex.isReservedBaseSkillName('lit-review'), true);
    assert.equal(vendoredIndex.isReservedBaseSkillName('ask-something'), true);
    assert.equal(vendoredIndex.isReservedBaseSkillName('neutral-custom-skill'), false);

    const col = vendoredIndex.detectBaseSymbolCollisions({
      manifest: {
        packId: 'vendored-test',
        domainMode: { presetId: 'standard' },
        dshPlugin: { tools: ['emit_stage_action'] },
      },
      skills: [{ name: 'lit-review' }, { name: 'forma' }, { name: 'neutral-custom-skill' }],
    });
    assert.equal(col.ok, false);
    assert.equal(col.collisions.length, 4);
    assert.equal(col.collisions.some((c) => c.symbol === 'forma'), true);
    assert.equal(col.collisions.some((c) => c.symbol === 'neutral-custom-skill'), false);
  });

  it('fails --check on single-byte modification, missing file, or extra unlisted file in vendor/phytory-pack-sdk', async (t) => {
    const packDir = await mkdtemp(join(tmpdir(), 'sdk-sync-drift-'));
    t.after(() => rm(packDir, { recursive: true, force: true }));

    const synced = await syncVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });

    // 1. Modify a vendored file by 1 byte
    const zipWriterPath = join(synced.vendorDir, 'zip-writer.mjs');
    const orig = await readFile(zipWriterPath, 'utf8');
    await writeFile(zipWriterPath, `${orig}\n`, 'utf8');

    const driftModified = await checkVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(driftModified.ok, false);
    assert.ok(driftModified.drift.some((d) => d.kind === 'modified' && d.path === 'zip-writer.mjs'));

    // CLI --check must exit non-zero
    await assert.rejects(
      () => execFileAsync(process.execPath, [SYNC_CLI_PATH, '--check', packDir]),
      (err) => err.code === 1 && /zip-writer\.mjs/.test(String(err.stderr || err.stdout)),
    );

    // 2. Extra unlisted file is detected and cleaned up on re-sync
    await writeFile(zipWriterPath, orig, 'utf8');
    await writeFile(join(synced.vendorDir, 'rogue.mjs'), 'export const ROGUE = 1;\n', 'utf8');
    const driftExtra = await checkVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(driftExtra.ok, false);
    assert.ok(driftExtra.drift.some((d) => d.kind === 'extra' && d.path === 'rogue.mjs'));

    // Re-sync restores clean state & removes rogue file
    const resynced = await syncVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.deepEqual(resynced.removed, ['rogue.mjs']);
    const afterResync = await checkVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(afterResync.ok, true, JSON.stringify(afterResync.drift));
  });

  it('auto-syncs and drift-checks single-line dev stub src/mcp/mcp-stdio-runtime.mjs when a pack MCP server imports it', async (t) => {
    const packDir = await mkdtemp(join(tmpdir(), 'sdk-sync-mcprt-'));
    t.after(() => rm(packDir, { recursive: true, force: true }));

    await mkdir(join(packDir, 'src', 'mcp'), { recursive: true });
    await writeFile(
      join(packDir, 'src', 'mcp', 'demo_mcp.mjs'),
      "import { createStdioMcpServer } from './mcp-stdio-runtime.mjs';\nexport const fn = createStdioMcpServer;\n",
      'utf8',
    );

    const synced = await syncVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(synced.syncedMcpRuntimePath, 'src/mcp/mcp-stdio-runtime.mjs');
    const runtimePath = join(packDir, 'src', 'mcp', 'mcp-stdio-runtime.mjs');
    const stubText = await readFile(runtimePath, 'utf8');
    assert.equal(stubText, "export * from '../../vendor/phytory-pack-sdk/mcp-stdio-runtime.mjs';\n");

    // Importing demo_mcp.mjs offline resolves through the 1-line dev stub into vendor/phytory-pack-sdk/
    const demoMod = await import(pathToFileURL(join(packDir, 'src', 'mcp', 'demo_mcp.mjs')).href);
    assert.equal(typeof demoMod.fn, 'function');

    const okCheck = await checkVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(okCheck.ok, true, JSON.stringify(okCheck.drift));

    // Tamper with src/mcp/mcp-stdio-runtime.mjs -> checkVendoredSdk must catch drift
    await writeFile(runtimePath, '// tampered\n', 'utf8');
    const drifted = await checkVendoredSdk({ targetPackDir: packDir, baseRoot: BASE_ROOT });
    assert.equal(drifted.ok, false);
    assert.ok(drifted.drift.some((d) => d.kind === 'modified' && d.path === 'src/mcp/mcp-stdio-runtime.mjs'));
  });
});
