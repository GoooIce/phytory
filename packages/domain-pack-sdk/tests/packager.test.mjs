import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import { validateAndVerifyPackEntries } from '../../../apps/desktop/src/domain-packs/manifest-validator.mjs';
import {
  PackagerError,
  buildStandardDomainPack,
  extractEsmImportSpecifiers,
  packageExistingPackDirectory,
  validateMcpModuleImports,
} from '../src/packager.mjs';
import { parseZipArchive } from '../src/zip-writer.mjs';

async function writeText(root, rel, content) {
  const full = join(root, rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content, 'utf8');
  return full;
}

async function createMinimalStandardPackFixture() {
  const root = await mkdtemp(join(tmpdir(), 'sdk-packager-std-'));
  await writeText(
    root,
    'pack/skills/demo-analyze/SKILL.md',
    '---\nname: demo-analyze\ndescription: Analyze neutral structured records.\ndisable-model-invocation: false\n---\n\n# 示例分析\n',
  );
  await writeText(root, 'pack/skills/demo-analyze/.DS_Store', 'junk');
  await writeText(root, 'pack/skills/demo-analyze/.git/HEAD', 'ref: refs/heads/main\n');
  await writeText(
    root,
    'pack/quick-tasks.json',
    JSON.stringify(
      {
        schemaVersion: 1,
        quickTasks: [
          {
            id: 'demo-task-gated',
            group: 'core',
            groupLabel: '核心流程',
            title: '脱敏核查任务',
            displayPrompt: '执行中性脱敏核查。',
            inputMode: 'data',
            entrySkill: 'demo-analyze',
            dataRequirements: ['demo-slot'],
            redactionGate: true,
            deliverables: ['核查摘要'],
            stopConditions: ['核查完成后停止'],
          },
          {
            id: 'demo-task-plain',
            group: 'core',
            groupLabel: '核心流程',
            title: '常规任务',
            displayPrompt: '执行常规中性核查。',
            inputMode: 'topic',
            entrySkill: 'demo-analyze',
            deliverables: ['摘要'],
            stopConditions: ['完成后停止'],
          },
        ],
      },
      null,
      2,
    ),
  );
  await writeText(
    root,
    'pack/panel/index.html',
    '<!doctype html><html><body><script defer src="./panel.js"></script></body></html>\n',
  );
  await writeText(
    root,
    'pack/panel/panel.js',
    '(function () { window.addEventListener("message", (event) => { if (event.source !== window.parent) return; }); })();\n',
  );
  await writeText(
    root,
    'src/mcp/helper.mjs',
    'export const HELPER_TAG = "sibling-ok";\nexport const PYTHON_SNIPPET = `from external_py import Thing\\nimport os`;\n',
  );
  await writeText(
    root,
    'src/mcp/server.mjs',
    'import { resolve } from "node:path";\nimport { HELPER_TAG } from "./helper.mjs";\nexport const READY = Boolean(resolve && HELPER_TAG);\n',
  );
  return root;
}

describe('Domain Pack SDK: ESM import scanner & sibling MCP validation', () => {
  it('ignores imports inside comments and template strings while extracting real JS imports', () => {
    const src = [
      '// import fake from "not-a-dep"',
      '/* export * from "also-fake" */',
      'const py = `import openmdao.api as om\nfrom mphys import Multipoint\n${"from fake import x"}`;',
      'import { readFileSync } from "node:fs";',
      'import { helper } from "./sibling.mjs";',
      'export { x } from "./sub/mod.mjs";',
      'const dyn = () => import("../escape.mjs");',
    ].join('\n');
    const specs = extractEsmImportSpecifiers(src);
    assert.deepEqual(specs, ['node:fs', './sibling.mjs', './sub/mod.mjs', '../escape.mjs']);
  });

  it('allows archive-scoped sibling mcp/*.mjs modules and rejects escapes, missing siblings, and external deps', () => {
    const okErrors = validateMcpModuleImports([
      {
        path: 'mcp/server.mjs',
        content: Buffer.from('import fs from "node:fs";\nimport { x } from "./helper.mjs";\nexport const y = [fs, x];\n'),
      },
      {
        path: 'mcp/helper.mjs',
        content: Buffer.from('export const x = `from py_pkg import foo`;\n'),
      },
    ]);
    assert.deepEqual(okErrors, []);

    const escapeErrors = validateMcpModuleImports([
      { path: 'mcp/server.mjs', content: Buffer.from('import { secret } from "../outside.mjs";\n') },
    ]);
    assert.equal(escapeErrors[0]?.code, 'ERR_MCP_ESCAPE_IMPORT');

    const missingErrors = validateMcpModuleImports([
      { path: 'mcp/server.mjs', content: Buffer.from('import { missing } from "./not-packaged.mjs";\n') },
    ]);
    assert.equal(missingErrors[0]?.code, 'ERR_MCP_MISSING_IMPORT');

    const depErrors = validateMcpModuleImports([
      { path: 'mcp/server.mjs', content: Buffer.from('import _ from "lodash";\n') },
    ]);
    assert.equal(depErrors[0]?.code, 'ERR_MCP_EXTERNAL_DEPENDENCY');
  });
});

describe('Domain Pack SDK: buildStandardDomainPack & packageExistingPackDirectory', () => {
  it('packages sibling MCP modules, preserves redactionGate, strips .git/.DS_Store, and passes MIT Base self-verification', async (t) => {
    const root = await createMinimalStandardPackFixture();
    t.after(() => rm(root, { recursive: true, force: true }));

    const buildOpts = (outDir) => ({
      packId: 'demo-neutral-pack',
      version: '1.0.0',
      packDir: join(root, 'pack'),
      mcpDir: join(root, 'src', 'mcp'),
      mcpFiles: ['server.mjs', 'helper.mjs'],
      mcpEntry: 'server.mjs',
      declaredDatasetSlots: ['demo-slot'],
      outDir,
      reportPath: join(outDir, 'packaging-report.json'),
      selfVerifyWithBase: validateAndVerifyPackEntries,
      buildManifest: ({ version }) => ({
        packId: 'demo-neutral-pack',
        name: 'Demo Neutral Pack',
        version,
        description: 'Neutral test domain pack.',
        compatibleHostContract: '^2.0.0',
        domainMode: {
          presetId: 'demo-neutral-pack',
          name: 'Demo Mode',
          description: 'Neutral test mode.',
          basePreset: 'standard',
          skillMounting: 'dynamic',
        },
        dataRequirements: [
          {
            id: 'demo-slot',
            required: false,
            description: 'Optional demo slot',
            versionFile: 'knowledge/index.md',
            expectedSchemaVersion: '1.0.0',
          },
        ],
        isolatedPanels: [{ id: 'demo-panel', entry: 'panel/index.html', routeId: 'demo-panel' }],
        skillsIndex: 'indexes/skills.json',
        quickTasksIndex: 'indexes/quick-tasks.json',
        mcpServers: [
          {
            serverName: 'demo_srv',
            transport: 'stdio',
            runtime: 'node',
            entry: 'mcp/server.mjs',
            readOnly: true,
            description: 'Neutral sibling-module MCP server.',
            declaredTools: [{ name: 'demo_ping', readOnly: true, summary: 'Ping tool' }],
          },
        ],
      }),
    });

    const r1 = await buildStandardDomainPack(buildOpts(join(root, 'out-1')));
    const r2 = await buildStandardDomainPack(buildOpts(join(root, 'out-2')));

    assert.equal(r1.archiveSha256, r2.archiveSha256);
    assert.deepEqual(r1.archiveBuffer, r2.archiveBuffer);

    const parsed = parseZipArchive(r1.archiveBuffer);
    const verified = validateAndVerifyPackEntries(parsed);
    assert.equal(verified.manifest.packId, 'demo-neutral-pack');
    assert.equal(verified.resolvedSkills.length, 1);
    assert.equal(verified.resolvedQuickTasks.length, 2);
    assert.equal(verified.resolvedQuickTasks[0].redactionGate, true);
    assert.equal('redactionGate' in verified.resolvedQuickTasks[1], false);

    const paths = new Set(parsed.map((e) => e.path));
    assert.ok(paths.has('mcp/server.mjs'));
    assert.ok(paths.has('mcp/helper.mjs'));
    assert.ok(!paths.has('skills/demo-analyze/.DS_Store'));
    assert.ok(!paths.has('skills/demo-analyze/.git/HEAD'));

    const report = JSON.parse(await readFile(r1.reportPath, 'utf8'));
    assert.equal(report.status, 'ok');
    assert.equal(report.counts.redactionGatedQuickTasks, 1);
    assert.ok(report.counts.strippedJunkArtifacts >= 2);
  });

  it('rejects panel CDN (including fonts.googleapis.com), localStorage, opaque-origin, syntax error, <script type="module">, inline <script>, non-deferred <script src>, reserved skill "forma", and symlink', async (t) => {
    const root = await createMinimalStandardPackFixture();
    t.after(() => rm(root, { recursive: true, force: true }));

    const runBuild = (opts = {}) =>
      buildStandardDomainPack({
        packId: 'demo-neutral-pack',
        version: '1.0.0',
        packDir: join(root, 'pack'),
        mcpDir: join(root, 'src', 'mcp'),
        mcpFiles: ['server.mjs', 'helper.mjs'],
        mcpEntry: 'server.mjs',
        declaredDatasetSlots: ['demo-slot'],
        outDir: join(root, 'dist'),
        buildManifest: ({ version }) => ({
          packId: 'demo-neutral-pack',
          name: 'Demo',
          version,
          compatibleHostContract: '^2.0.0',
          isolatedPanels: [{ id: 'demo-panel', entry: 'panel/index.html' }],
          skillsIndex: 'indexes/skills.json',
          quickTasksIndex: 'indexes/quick-tasks.json',
        }),
        ...opts,
      });

    // 1. fonts.googleapis.com CDN in panel CSS
    await writeText(root, 'pack/panel/panel.css', '@import url("https://fonts.googleapis.com/css2?family=Inter");\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_PANEL_CDN_FORBIDDEN');
    await rm(join(root, 'pack/panel/panel.css'));

    // 2. localStorage in panel JS
    await writeText(root, 'pack/panel/panel.js', 'localStorage.setItem("k", "v");\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_PANEL_LOCALSTORAGE_FORBIDDEN');

    // 3. broken JS syntax in panel JS
    await writeText(root, 'pack/panel/panel.js', 'function broken( {\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_PANEL_SYNTAX_ERROR');
    await writeText(root, 'pack/panel/panel.js', '(function () {})();\n');

    // 4. Strictly enforce classic offline deferred scripts: reject type="module", inline body, and missing defer
    await writeText(root, 'pack/panel/index.html', '<!doctype html><script type="module" src="./panel.js"></script>\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_PANEL_MODULE_SCRIPT_FORBIDDEN');

    await writeText(root, 'pack/panel/index.html', '<!doctype html><script>window.__inline = true;</script><script defer src="./panel.js"></script>\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_PANEL_INLINE_SCRIPT_FORBIDDEN');

    await writeText(root, 'pack/panel/index.html', '<!doctype html><script src="./panel.js"></script>\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_PANEL_SCRIPT_DEFER_REQUIRED');

    await writeText(root, 'pack/panel/index.html', '<!doctype html><script defer src="./panel.js"></script>\n');

    // 5. Reserved skill name "forma"
    await writeText(root, 'pack/skills/forma/SKILL.md', '---\nname: forma\ndescription: Collides with reserved companion skill.\n---\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_RESERVED_SKILL_NAME');
    await rm(join(root, 'pack/skills/forma'), { recursive: true, force: true });

    // 6. Symlink inside panel
    await symlink(join(root, 'pack/quick-tasks.json'), join(root, 'pack/panel/link.json'));
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_SYMLINK');
  });

  it('packageExistingPackDirectory builds and verifies a pre-authored pack tree deterministically', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'sdk-packager-existing-'));
    t.after(() => rm(root, { recursive: true, force: true }));

    const src = join(root, 'src-pack');
    await writeText(
      src,
      'manifest.json',
      JSON.stringify({
        packId: 'existing-pack',
        name: 'Existing Pack',
        version: '1.0.0',
        compatibleHostContract: '^2.0.0',
        isolatedPanels: [{ id: 'p1', entry: 'panel/index.html' }],
        skillsIndex: 'indexes/skills.json',
        mcpServers: [
          {
            serverName: 'stub_srv',
            transport: 'stdio',
            runtime: 'node',
            entry: 'mcp/stub.mjs',
            readOnly: true,
            description: 'Stub',
            declaredTools: [{ name: 'ping', readOnly: true, summary: 'Ping' }],
          },
        ],
      }),
    );
    await writeText(
      src,
      'indexes/skills.json',
      JSON.stringify({
        schemaVersion: 1,
        skills: [
          {
            name: 'existing-skill',
            path: 'skills/existing-skill/SKILL.md',
            role: 'research-action',
            description: 'Neutral skill',
            invocationPolicy: 'composable',
            disableModelInvocation: false,
            group: 'core',
            groupLabel: 'Core',
            routeSummary: 'Neutral skill',
          },
        ],
      }),
    );
    await writeText(src, 'skills/existing-skill/SKILL.md', '---\nname: existing-skill\ndescription: Neutral skill\n---\n');
    await writeText(src, 'panel/index.html', '<!doctype html><html><body>OK</body></html>\n');
    await writeText(src, 'mcp/stub.mjs', 'import { x } from "./lib.mjs";\nexport const out = x;\n');
    await writeText(src, 'mcp/lib.mjs', 'export const x = 1;\n');
    await writeText(src, '.DS_Store', 'junk');

    const outPath = join(root, 'existing-pack.phytorypack');
    const built = await packageExistingPackDirectory({
      sourceDir: src,
      outputPath: outPath,
      selfVerifyWithBase: validateAndVerifyPackEntries,
    });
    assert.ok(built.archiveSha256);
    const parsed = parseZipArchive(await readFile(outPath));
    assert.equal(parsed.some((e) => e.path === '.DS_Store'), false);
    assert.equal(parsed.some((e) => e.path === 'mcp/lib.mjs'), true);
    assert.equal(parsed.some((e) => e.path === 'integrity.sha256'), true);
  });

  it('auto-bundles canonical mcp/mcp-stdio-runtime.mjs sibling when referenced and rejects drifted runtime copies', async (t) => {
    const root = await createMinimalStandardPackFixture();
    t.after(() => rm(root, { recursive: true, force: true }));

    await writeText(
      root,
      'src/mcp/server.mjs',
      'import { createStdioMcpServer } from "./mcp-stdio-runtime.mjs";\nexport const OK = typeof createStdioMcpServer === "function";\n',
    );

    const runBuild = (outDir) =>
      buildStandardDomainPack({
        packId: 'demo-runtime-pack',
        version: '1.0.0',
        packDir: join(root, 'pack'),
        mcpDir: join(root, 'src', 'mcp'),
        mcpFiles: ['server.mjs'],
        mcpEntry: 'server.mjs',
        declaredDatasetSlots: ['demo-slot'],
        outDir,
        selfVerifyWithBase: validateAndVerifyPackEntries,
        buildManifest: ({ version }) => ({
          packId: 'demo-runtime-pack',
          name: 'Demo Runtime Pack',
          version,
          compatibleHostContract: '^2.0.0',
          dataRequirements: [
            {
              id: 'demo-slot',
              required: false,
              description: 'Optional demo slot',
              versionFile: 'knowledge/index.md',
              expectedSchemaVersion: '1.0.0',
            },
          ],
          isolatedPanels: [{ id: 'demo-panel', entry: 'panel/index.html' }],
          skillsIndex: 'indexes/skills.json',
          quickTasksIndex: 'indexes/quick-tasks.json',
          mcpServers: [
            {
              serverName: 'demo_rt',
              transport: 'stdio',
              runtime: 'node',
              entry: 'mcp/server.mjs',
              readOnly: true,
              description: 'Uses SDK mcp-stdio-runtime sibling.',
              declaredTools: [{ name: 'demo_ping', readOnly: true, summary: 'Ping' }],
            },
          ],
        }),
      });

    const built = await runBuild(join(root, 'out-ok'));
    const entries = parseZipArchive(built.archiveBuffer);
    assert.equal(entries.some((e) => e.path === 'mcp/mcp-stdio-runtime.mjs'), true);

    // If a drifted mcp-stdio-runtime.mjs exists alongside server.mjs, packager fails closed
    await writeText(root, 'src/mcp/mcp-stdio-runtime.mjs', 'export function createStdioMcpServer() {}\n');
    await assert.rejects(
      () =>
        buildStandardDomainPack({
          packId: 'demo-runtime-pack',
          version: '1.0.0',
          packDir: join(root, 'pack'),
          mcpDir: join(root, 'src', 'mcp'),
          mcpFiles: ['server.mjs', 'mcp-stdio-runtime.mjs'],
          mcpEntry: 'server.mjs',
          declaredDatasetSlots: ['demo-slot'],
          outDir: join(root, 'out-drift'),
          buildManifest: ({ version }) => ({
            packId: 'demo-runtime-pack',
            name: 'Demo',
            version,
            compatibleHostContract: '^2.0.0',
            isolatedPanels: [{ id: 'demo-panel', entry: 'panel/index.html' }],
            skillsIndex: 'indexes/skills.json',
            quickTasksIndex: 'indexes/quick-tasks.json',
          }),
        }),
      (err) => err instanceof PackagerError && err.code === 'ERR_MCP_RUNTIME_DRIFT',
    );
  });

  it('auto-bundles offline panel/phytory-panel-bridge.js when referenced by panel HTML and rejects tampered manual copies', async (t) => {
    const root = await createMinimalStandardPackFixture();
    t.after(() => rm(root, { recursive: true, force: true }));

    await writeText(
      root,
      'pack/panel/index.html',
      '<!doctype html><html><body><script defer src="./phytory-panel-bridge.js"></script><script defer src="./panel.js"></script></body></html>\n',
    );

    const runBuild = (outSub) =>
      buildStandardDomainPack({
        packId: 'bridge-demo-pack',
        version: '1.0.0',
        packDir: join(root, 'pack'),
        mcpDir: join(root, 'src', 'mcp'),
        mcpFiles: ['server.mjs', 'helper.mjs'],
        mcpEntry: 'server.mjs',
        declaredDatasetSlots: ['demo-slot'],
        outDir: join(root, outSub),
        selfVerifyWithBase: validateAndVerifyPackEntries,
        buildManifest: ({ version }) => ({
          packId: 'bridge-demo-pack',
          name: 'Bridge Demo Pack',
          version,
          compatibleHostContract: '^2.0.0',
          dataRequirements: [
            { id: 'demo-slot', required: false, description: 'Demo slot' },
          ],
          isolatedPanels: [{ id: 'demo-panel', entry: 'panel/index.html' }],
          skillsIndex: 'indexes/skills.json',
          quickTasksIndex: 'indexes/quick-tasks.json',
        }),
      });

    const built = await runBuild('out-auto');
    const parsed = parseZipArchive(built.archiveBuffer);
    const bridgeEntry = parsed.find((e) => e.path === 'panel/phytory-panel-bridge.js');
    assert.ok(bridgeEntry, 'panel/phytory-panel-bridge.js must be bundled automatically');
    assert.match(bridgeEntry.content.toString('utf8'), /PhytoryPanelBridge/);

    // Tampered local copy in pack/panel/phytory-panel-bridge.js must fail closed with ERR_PANEL_BRIDGE_DRIFT
    await writeText(root, 'pack/panel/phytory-panel-bridge.js', '(function () { /* drifted */ })();\n');
    await assert.rejects(
      () => runBuild('out-drift'),
      (err) => err instanceof PackagerError && err.code === 'ERR_PANEL_BRIDGE_DRIFT',
    );
  });
});
