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
  renderSdkMcpRuntimeDevStub,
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

  it('rejects panel CDN (including fonts.googleapis.com), localStorage, opaque-origin, syntax error, <script type="module">, inline <script>, non-deferred <script src>, reserved base skill, and symlink', async (t) => {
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

    // 5. Reserved MIT Base skill name "lit-review" (while "forma" is no longer companion-reserved per Q3=A)
    await writeText(root, 'pack/skills/lit-review/SKILL.md', '---\nname: lit-review\ndescription: Collides with base skill.\n---\n');
    await assert.rejects(() => runBuild(), (err) => err instanceof PackagerError && err.code === 'ERR_RESERVED_SKILL_NAME');
    await rm(join(root, 'pack/skills/lit-review'), { recursive: true, force: true });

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
    });
    assert.ok(built.archiveSha256);
    const parsed = parseZipArchive(await readFile(outPath));
    assert.equal(validateAndVerifyPackEntries(parsed).manifest.packId, 'existing-pack');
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
    assert.equal(validateAndVerifyPackEntries(entries).manifest.packId, 'demo-runtime-pack');

    // Q5=A: 1-line dev re-export stub is skipped during source collection & canonical runtime bytes are injected
    await writeText(root, 'src/mcp/mcp-stdio-runtime.mjs', renderSdkMcpRuntimeDevStub());
    const stubBuilt = await buildStandardDomainPack({
      packId: 'demo-runtime-pack',
      version: '1.0.0',
      packDir: join(root, 'pack'),
      mcpDir: join(root, 'src', 'mcp'),
      mcpFiles: null,
      mcpEntry: 'server.mjs',
      declaredDatasetSlots: ['demo-slot'],
      outDir: join(root, 'out-stub'),
      buildManifest: ({ version }) => ({
        packId: 'demo-runtime-pack',
        name: 'Demo Runtime Pack',
        version,
        compatibleHostContract: '^2.0.0',
        dataRequirements: [{ id: 'demo-slot', required: false, description: 'Optional demo slot' }],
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
    const stubEntries = parseZipArchive(stubBuilt.archiveBuffer);
    const packagedRuntime = stubEntries.find((e) => e.path === 'mcp/mcp-stdio-runtime.mjs');
    assert.ok(packagedRuntime);
    assert.match(packagedRuntime.content.toString('utf8'), /createStdioMcpServer/);
    assert.doesNotMatch(packagedRuntime.content.toString('utf8'), /\.\.\/\.\.\/vendor\//);
    assert.equal(validateAndVerifyPackEntries(stubEntries).manifest.packId, 'demo-runtime-pack');

    // If a drifted non-stub mcp-stdio-runtime.mjs exists alongside server.mjs, packager still fails closed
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

  it('Q1/Q2/Q3 admission parity invariant: SDK build <=> host validateAndVerifyPackEntries (optional entrySkill, desc<=300, per-pack >15 budget warning + strictBudget, 64-char public name hard limit, reserved base forma)', async (t) => {
    const root = await createMinimalStandardPackFixture();
    t.after(() => rm(root, { recursive: true, force: true }));

    // Add a non-reserved neutral skill (allowed by both SDK and host)
    await writeText(
      root,
      'pack/skills/neutral-geom-helper/SKILL.md',
      '---\nname: neutral-geom-helper\ndescription: Neutral geometry helper skill.\n---\n\n# Neutral Geometry Helper\n',
    );

    // Quick task omitting optional entrySkill + 300-char description (allowed by host + SDK with lint warning)
    await writeText(
      root,
      'pack/quick-tasks.json',
      JSON.stringify({
        schemaVersion: 1,
        quickTasks: [
          {
            id: 'qt-optional-entry',
            group: 'core',
            groupLabel: '核心流程',
            title: '省略主技能任务',
            description: 'd'.repeat(300),
            displayPrompt: '走两阶段动态挂载的任务。',
            inputMode: 'data',
          },
        ],
      }),
    );

    const makeTools = (prefix, count) =>
      Array.from({ length: count }, (_, idx) => ({
        name: `${prefix}_tool_${idx + 1}`,
        readOnly: true,
        summary: `Neutral tool ${idx + 1}`,
      }));

    await writeText(root, 'src/mcp/server_b.mjs', 'export const OK = true;\n');

    const buildWith = ({ strictBudget = false, mcpServers, outSub = 'out' } = {}) =>
      buildStandardDomainPack({
        packId: 'parity-pack',
        version: '1.0.0',
        packDir: join(root, 'pack'),
        mcpDir: join(root, 'src', 'mcp'),
        mcpFiles: ['server.mjs', 'helper.mjs', 'server_b.mjs'],
        mcpEntry: 'server.mjs',
        outDir: join(root, outSub),
        reportPath: join(root, outSub, 'report.json'),
        strictBudget,
        buildManifest: ({ version }) => ({
          packId: 'parity-pack',
          name: 'Parity Pack',
          version,
          compatibleHostContract: '^2.0.0',
          isolatedPanels: [{ id: 'demo-panel', entry: 'panel/index.html' }],
          skillsIndex: 'indexes/skills.json',
          quickTasksIndex: 'indexes/quick-tasks.json',
          mcpServers,
        }),
      });

    // 1. Two MCP servers with 9 + 9 = 18 tools -> default build succeeds with warning & passes host validation identically
    const overBudgetServers = [
      {
        serverName: 'srv_alpha',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/server.mjs',
        readOnly: true,
        declaredTools: makeTools('a', 9),
      },
      {
        serverName: 'srv_beta',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/server_b.mjs',
        readOnly: true,
        declaredTools: makeTools('b', 9),
      },
    ];
    const builtWarn = await buildWith({ strictBudget: false, mcpServers: overBudgetServers, outSub: 'out-warn' });
    assert.equal(builtWarn.warnings.some((w) => w.code === 'mcp_tool_budget_exceeded'), true);
    const warnReport = JSON.parse(await readFile(builtWarn.reportPath, 'utf8'));
    assert.equal(warnReport.diagnostics.warnings.some((w) => w.code === 'WARN_QUICK_TASK_MISSING_ENTRY_SKILL'), true);
    assert.equal(warnReport.diagnostics.warnings.some((w) => w.code === 'mcp_tool_budget_exceeded'), true);

    const hostVerified = validateAndVerifyPackEntries(parseZipArchive(builtWarn.archiveBuffer));
    assert.equal(hostVerified.manifest.packId, 'parity-pack');
    assert.equal(hostVerified.resolvedSkills.some((s) => s.name === 'neutral-geom-helper'), true);
    assert.equal(hostVerified.resolvedQuickTasks[0].entrySkill, undefined);
    assert.equal(hostVerified.warnings.some((w) => w.code === 'mcp_tool_budget_exceeded'), true);

    // 1b. ADR-0021: base skill `forma` is reserved and fails closed at SDK build time (matching host)
    await writeText(
      root,
      'pack/skills/forma/SKILL.md',
      '---\nname: forma\ndescription: Collides with MIT Base forma skill.\n---\n\n# Forma\n',
    );
    await assert.rejects(
      () => buildWith({ strictBudget: false, mcpServers: overBudgetServers, outSub: 'out-reserved-forma' }),
      (err) => err instanceof PackagerError && err.code === 'ERR_RESERVED_SKILL_NAME',
    );
    await rm(join(root, 'pack', 'skills', 'forma'), { recursive: true, force: true });

    // 2. Same 9 + 9 = 18 tools with strictBudget: true -> fails closed with ERR_MCP_TOOL_BUDGET
    await assert.rejects(
      () => buildWith({ strictBudget: true, mcpServers: overBudgetServers, outSub: 'out-strict' }),
      (err) => err instanceof PackagerError && err.code === 'ERR_MCP_TOOL_BUDGET',
    );

    // 3. >64-char public MCP tool name fails closed at SDK build time (matching host)
    const tooLongToolServers = [
      {
        serverName: 's'.repeat(32),
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/server.mjs',
        readOnly: true,
        declaredTools: [{ name: 't'.repeat(26), readOnly: true, summary: 'Too long public tool name' }],
      },
    ];
    await assert.rejects(
      () => buildWith({ mcpServers: tooLongToolServers, outSub: 'out-long-tool' }),
      (err) => err instanceof PackagerError && err.code === 'ERR_MCP_PUBLIC_NAME_TOO_LONG',
    );

    // 4. Quick task description > 300 chars fails closed at SDK build time (matching host)
    await writeText(
      root,
      'pack/quick-tasks.json',
      JSON.stringify({
        schemaVersion: 1,
        quickTasks: [
          {
            id: 'qt-desc-301',
            group: 'core',
            groupLabel: '核心流程',
            title: '超长描述',
            description: 'd'.repeat(301),
            displayPrompt: '超长描述应拦截',
            inputMode: 'topic',
          },
        ],
      }),
    );
    await assert.rejects(
      () => buildWith({ mcpServers: [], outSub: 'out-long-desc' }),
      (err) => err instanceof PackagerError && err.code === 'ERR_INVALID_QUICK_TASK' && /300/.test(err.message),
    );
  });

  it('Q4 multi-source skillSources[] & quickTaskSources[] enforces duplicate skill rejection and fail-closed additive group redactionGate', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'sdk-multi-src-'));
    t.after(() => rm(root, { recursive: true, force: true }));

    await writeText(root, 'src-a/skills/skill-a/SKILL.md', '---\nname: skill-a\ndescription: Skill A\n---\n# 技能 A\n');
    await writeText(root, 'src-a/skills/excluded-one/SKILL.md', '---\nname: excluded-one\ndescription: Excluded\n---\n');
    await writeText(root, 'src-b/skills/skill-b/SKILL.md', '---\nname: skill-b\ndescription: Skill B\n---\n# 技能 B\n');
    await writeText(root, 'panel/index.html', '<!doctype html><html><body><script defer src="./panel.js"></script></body></html>\n');
    await writeText(root, 'panel/panel.js', '(function () {})();\n');

    const built = await buildStandardDomainPack({
      packId: 'multi-source-pack',
      version: '1.0.0',
      panelDir: join(root, 'panel'),
      skillSources: [
        {
          id: 'src-a',
          dir: join(root, 'src-a', 'skills'),
          group: 'sensitive-group',
          groupLabel: '敏感分组',
          redactionGate: true,
          exclude: ['excluded-one'],
        },
        {
          id: 'src-b',
          dir: join(root, 'src-b', 'skills'),
          group: 'general-group',
          groupLabel: '常规分组',
        },
      ],
      quickTaskSources: [
        {
          group: 'sensitive-group',
          groupLabel: '敏感分组',
          redactionGate: true,
          quickTasks: [
            {
              id: 'qt-sensitive-default',
              title: '敏感默认门禁',
              displayPrompt: '执行敏感核查',
              inputMode: 'data',
              entrySkill: 'skill-a',
            },
            {
              id: 'qt-sensitive-false-attempt',
              title: '尝试关闭门禁',
              displayPrompt: '敏感分组不允许关闭门禁',
              inputMode: 'data',
              entrySkill: 'skill-a',
              redactionGate: false,
            },
          ],
        },
        {
          group: 'general-group',
          groupLabel: '常规分组',
          quickTasks: [
            {
              id: 'qt-general-opt-in',
              title: '常规任务主动开启门禁',
              displayPrompt: '常规分组任务可主动开启门禁',
              inputMode: 'data',
              entrySkill: 'skill-b',
              redactionGate: true,
            },
            {
              id: 'qt-general-plain',
              title: '普通任务',
              displayPrompt: '普通常规任务',
              inputMode: 'topic',
              entrySkill: 'skill-b',
            },
          ],
        },
      ],
      outDir: join(root, 'dist'),
      reportPath: join(root, 'dist', 'report.json'),
      buildManifest: ({ version }) => ({
        packId: 'multi-source-pack',
        name: 'Multi Source Pack',
        version,
        compatibleHostContract: '^2.0.0',
        isolatedPanels: [{ id: 'multi-panel', entry: 'panel/index.html' }],
        skillsIndex: 'indexes/skills.json',
        quickTasksIndex: 'indexes/quick-tasks.json',
      }),
    });

    const verified = validateAndVerifyPackEntries(parseZipArchive(built.archiveBuffer));
    assert.deepEqual(verified.resolvedSkills.map((s) => s.name), ['skill-a', 'skill-b']);
    const qtById = new Map(verified.resolvedQuickTasks.map((qt) => [qt.id, qt]));
    assert.equal(qtById.get('qt-sensitive-default').redactionGate, true);
    assert.equal(
      qtById.get('qt-sensitive-false-attempt').redactionGate,
      true,
      'Task redactionGate: false MUST NOT disable group-level redactionGate: true',
    );
    assert.equal(qtById.get('qt-general-opt-in').redactionGate, true);
    assert.equal('redactionGate' in qtById.get('qt-general-plain'), false);

    // Duplicate skill across two sources fails closed with ERR_DUPLICATE_SKILL
    await writeText(root, 'src-b/skills/skill-a/SKILL.md', '---\nname: skill-a\ndescription: Duplicate\n---\n');
    await assert.rejects(
      () =>
        buildStandardDomainPack({
          packId: 'multi-source-pack',
          version: '1.0.0',
          panelDir: join(root, 'panel'),
          skillSources: [
            { id: 'src-a', dir: join(root, 'src-a', 'skills'), group: 'g1', groupLabel: 'G1' },
            { id: 'src-b', dir: join(root, 'src-b', 'skills'), group: 'g2', groupLabel: 'G2' },
          ],
          quickTaskSources: [],
          outDir: join(root, 'dist-dup'),
          buildManifest: ({ version }) => ({
            packId: 'multi-source-pack',
            name: 'Multi Source Pack',
            version,
            compatibleHostContract: '^2.0.0',
            isolatedPanels: [{ id: 'multi-panel', entry: 'panel/index.html' }],
            skillsIndex: 'indexes/skills.json',
            quickTasksIndex: 'indexes/quick-tasks.json',
          }),
        }),
      (err) => err instanceof PackagerError && err.code === 'ERR_DUPLICATE_SKILL',
    );
  });
});
