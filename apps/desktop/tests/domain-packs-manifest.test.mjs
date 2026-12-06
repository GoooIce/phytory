import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import {
  BASE_RESERVED_SYMBOLS,
  detectSymbolCollisions,
  summarizePackCapabilities,
  validateAndVerifyPackEntries,
  validateManifestObject,
} from '../src/domain-packs/manifest-validator.mjs';
import {
  buildDomainPackArchive,
  buildDomainPackEntries,
  makeTestPackDirs,
} from './test-helpers.mjs';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makePackEntries(manifestObj, extraFiles = {}) {
  return buildDomainPackEntries(manifestObj, {
    extraFiles,
    includeDefaultPlugin: true,
    includeDefaultPanel: true,
  });
}

const VALID_MANIFEST = {
  packId: 'smoke-fixture-pack',
  name: 'Smoke Fixture Pack',
  version: '1.0.0',
  compatibleHostContract: '^2.0.0',
  pythonMinor: '3.13',
  domainMode: {
    presetId: 'smoke-neutral',
    name: 'Smoke Neutral',
    description: 'Neutral smoke verification mode',
    basePreset: 'standard',
    skillMounting: 'dynamic',
  },
  dshPlugin: {
    entry: 'dsh/plugin.mjs',
    tools: ['smoke_echo'],
  },
  workbenchExtensions: {
    protocolPresets: { 'smoke.v1': 'smoke-neutral' },
    slashSkills: [{ name: 'smoke-check' }],
    ledgerRoutes: [{ id: 'smoke-panel', labelZh: '冒烟面板', labelEn: 'Smoke Panel', isolatedPanelUrl: '/domain-packs/smoke-fixture-pack/index.html' }],
  },
  isolatedPanels: [{ id: 'smoke-panel', entry: 'panel/index.html', routeId: 'smoke-panel' }],
};

test('validateAndVerifyPackEntries accepts valid manifest + complete integrity.sha256 and produces capability summary', () => {
  const entries = makePackEntries(VALID_MANIFEST);
  const validated = validateAndVerifyPackEntries(entries);
  assert.equal(validated.manifest.packId, 'smoke-fixture-pack');
  assert.equal(validated.verifiedFileCount, 3);

  const summary = summarizePackCapabilities(validated.manifest, validated.sha256Map);
  assert.equal(summary.packId, 'smoke-fixture-pack');
  assert.equal(summary.version, '1.0.0');
  assert.deepEqual(summary.tools, ['smoke_echo']);
  assert.deepEqual(summary.presets, ['smoke-neutral']);
  assert.deepEqual(summary.slashCommands, ['smoke-check']);
  assert.deepEqual(summary.navSlots, ['smoke-panel']);
  assert.equal(summary.fileCount, 3);
});

test('validateAndVerifyPackEntries rejects missing integrity.sha256, tampered hashes, and unlisted files', () => {
  const noIntegrity = makePackEntries(VALID_MANIFEST).filter((e) => e.path !== 'integrity.sha256');
  assert.throws(
    () => validateAndVerifyPackEntries(noIntegrity),
    (err) => err && err.code === 'ERR_INTEGRITY_MISSING',
  );

  const tampered = makePackEntries(VALID_MANIFEST).map((e) =>
    e.path === 'dsh/plugin.mjs' ? { ...e, content: Buffer.from('tampered!') } : e,
  );
  assert.throws(
    () => validateAndVerifyPackEntries(tampered),
    (err) => err && err.code === 'ERR_INTEGRITY_MISMATCH',
  );

  const withUnlisted = [
    ...makePackEntries(VALID_MANIFEST),
    { path: 'extra/sneaky.txt', content: Buffer.from('unlisted') },
  ];
  assert.throws(
    () => validateAndVerifyPackEntries(withUnlisted),
    (err) => err && err.code === 'ERR_INTEGRITY_UNLISTED_FILE',
  );

  const entries = makePackEntries(VALID_MANIFEST);
  const extraShaLine = `${sha256(Buffer.from('ghost'))}  ghost/missing.txt\n`;
  const withGhost = entries.map((e) =>
    e.path === 'integrity.sha256'
      ? { ...e, content: Buffer.from(e.content.toString('utf8') + extraShaLine, 'utf8') }
      : e,
  );
  assert.throws(
    () => validateAndVerifyPackEntries(withGhost),
    (err) => err && err.code === 'ERR_INTEGRITY_MISSING_FILE',
  );
});

test('validateAndVerifyPackEntries rejects invalid packId and missing declared entrypoints', () => {
  assert.throws(
    () => validateAndVerifyPackEntries(makePackEntries({ ...VALID_MANIFEST, packId: 'Bad_Pack' })),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );
  assert.throws(
    () =>
      validateAndVerifyPackEntries(
        makePackEntries({ ...VALID_MANIFEST, dshPlugin: { entry: 'dsh/missing.mjs' } }),
      ),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );
});

test('detectSymbolCollisions rejects dsh tool, preset, slash command, and nav slot collisions with base or other packs', () => {
  const existingPack = {
    ...VALID_MANIFEST,
    packId: 'existing-pack',
  };

  // Colliding tool with existing pack
  const toolClash = detectSymbolCollisions({
    candidateManifest: {
      ...VALID_MANIFEST,
      packId: 'other-pack',
      workbenchExtensions: {},
      isolatedPanels: [],
    },
    enabledManifests: [existingPack],
  });
  assert.equal(toolClash.ok, false);
  assert.equal(toolClash.collisions[0].kind, 'dsh_tool');
  assert.equal(toolClash.collisions[0].symbol, 'smoke_echo');

  // Colliding tool with base reserved symbol (run_forma)
  assert.ok(BASE_RESERVED_SYMBOLS.tools.includes('run_forma'));
  const baseFormaToolClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'forma-shadow-pack',
      name: 'Forma Shadow Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['run_forma'] },
    },
    enabledManifests: [],
  });
  assert.equal(baseFormaToolClash.ok, false);
  assert.deepEqual(baseFormaToolClash.collisions, [
    { kind: 'dsh_tool', symbol: 'run_forma', owner: 'base' },
  ]);

  // Colliding preset with base (all 4 reserved presets: standard, ptc, minimal, cordis)
  assert.deepEqual(BASE_RESERVED_SYMBOLS.presets, ['standard', 'ptc', 'minimal', 'cordis']);
  for (const reservedPreset of ['standard', 'ptc', 'minimal', 'cordis']) {
    const basePresetClash = detectSymbolCollisions({
      candidateManifest: {
        packId: 'other-pack',
        name: 'Other',
        version: '1.0.0',
        compatibleHostContract: '^2.0.0',
        domainMode: {
          presetId: reservedPreset,
          name: 'Other',
          description: 'Collision check',
        },
      },
      enabledManifests: [],
    });
    assert.equal(basePresetClash.ok, false, `expected reserved preset "${reservedPreset}" to collide`);
    assert.equal(basePresetClash.collisions[0].kind, 'preset');
    assert.equal(basePresetClash.collisions[0].owner, 'base');
  }

  // Colliding domainMode presetId with another enabled pack
  const packPresetClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      domainMode: {
        presetId: 'smoke-neutral',
        name: 'Dup',
        description: 'Duplicate mode',
      },
    },
    enabledManifests: [existingPack],
  });
  assert.equal(packPresetClash.ok, false);
  assert.equal(packPresetClash.collisions[0].kind, 'preset');
  assert.equal(packPresetClash.collisions[0].owner, 'existing-pack');

  // Colliding slash command with base (`paper-plot` and `forma`)
  const baseSkillClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      workbenchExtensions: { slashSkills: ['paper-plot'] },
    },
    enabledManifests: [],
  });
  assert.equal(baseSkillClash.ok, false);
  assert.equal(baseSkillClash.collisions[0].kind, 'slash_command');

  // Colliding BOTH `run_forma` tool AND `/forma` slash skill with base reserved symbols
  assert.ok(BASE_RESERVED_SYMBOLS.slashCommands.includes('forma'));
  const baseFormaBothClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'forma-both-shadow-pack',
      name: 'Forma Both Shadow Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['run_forma'] },
      workbenchExtensions: { slashSkills: [{ name: 'forma' }] },
    },
    enabledManifests: [],
  });
  assert.equal(baseFormaBothClash.ok, false);
  assert.deepEqual(baseFormaBothClash.collisions, [
    { kind: 'dsh_tool', symbol: 'run_forma', owner: 'base' },
    { kind: 'slash_command', symbol: 'forma', owner: 'base' },
  ]);

  // Colliding nav slot with existing pack and with base
  const navClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      workbenchExtensions: { ledgerRoutes: [{ id: 'smoke-panel', labelZh: 'X', labelEn: 'X' }] },
    },
    enabledManifests: [existingPack],
  });
  assert.equal(navClash.ok, false);
  assert.equal(navClash.collisions[0].kind, 'nav_slot');

  const baseNavClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      workbenchExtensions: { navSlots: ['canvas'] },
    },
    enabledManifests: [],
  });
  assert.equal(baseNavClash.ok, false);
  assert.equal(baseNavClash.collisions[0].kind, 'nav_slot');
});

test('validateManifestObject enforces conditional pythonMinor, top-level domainMode, and rejects deprecated workbenchExtensions.presets', () => {
  // Pure-skill / Node-only MCP pack may omit pythonMinor
  const purePack = validateManifestObject({
    packId: 'pure-skills-pack',
    name: 'Pure Skills Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    domainMode: {
      presetId: 'pure-mode',
      name: '纯技能模式',
      description: '不依赖 Python 的领域模式',
      order: 20,
      basePreset: 'ptc',
      skillMounting: 'static',
      environmentNote: 'a'.repeat(2000),
    },
    mcpServers: [{ serverName: 'local_node', transport: 'stdio', runtime: 'node', entry: 'mcp/server.mjs' }],
  });
  assert.equal(purePack.packId, 'pure-skills-pack');

  // Sidecar pack without pythonMinor must fail
  assert.throws(
    () => validateManifestObject({
      packId: 'py-sidecar-pack',
      name: 'Py Sidecar',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      sidecar: { entry: 'sidecar/app.py' },
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /pythonMinor/i.test(err.message),
  );

  // Python MCP pack without pythonMinor must fail
  assert.throws(
    () => validateManifestObject({
      packId: 'py-mcp-pack',
      name: 'Py MCP',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      mcpServers: [{ serverName: 'py_srv', transport: 'stdio', runtime: 'python', entry: 'mcp/srv.py' }],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /pythonMinor/i.test(err.message),
  );

  // Deprecated workbenchExtensions.presets is rejected under 2.0.0
  assert.throws(
    () => validateManifestObject({
      packId: 'legacy-presets-pack',
      name: 'Legacy Presets',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      workbenchExtensions: { presets: [{ id: 'old-mode', name: 'Old' }] },
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /domainMode/i.test(err.message),
  );

  // domainMode validation rejects non-kebab presetId, invalid basePreset/skillMounting, array, or >2000-char environmentNote
  for (const badDomainMode of [
    [{ presetId: 'ok-mode', name: 'A', description: 'B' }],
    { presetId: 'Bad_Mode', name: 'A', description: 'B' },
    { presetId: 'bad:mode', name: 'A', description: 'B' },
    { presetId: 'ok-mode', name: '', description: 'B' },
    { presetId: 'ok-mode', name: 'A', description: '' },
    { presetId: 'ok-mode', name: 'A', description: 'B', basePreset: 'minimal' },
    { presetId: 'ok-mode', name: 'A', description: 'B', skillMounting: 'hybrid' },
    { presetId: 'ok-mode', name: 'A', description: 'B', order: 'first' },
    { presetId: 'ok-mode', name: 'A', description: 'B', environmentNote: 'x'.repeat(2001) },
  ]) {
    assert.throws(
      () => validateManifestObject({
        packId: 'bad-dm-pack',
        name: 'Bad DM',
        version: '1.0.0',
        compatibleHostContract: '^2.0.0',
        domainMode: badDomainMode,
      }),
      (err) => err && err.code === 'ERR_MANIFEST_INVALID',
      `expected invalid domainMode to throw: ${JSON.stringify(badDomainMode).slice(0, 80)}`,
    );
  }
});

test('validateManifestObject and detectSymbolCollisions validate reportPresets and stageActions (ADR-0016)', () => {
  const reportPack = {
    packId: 'analytics-pack',
    name: 'Analytics Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    pythonMinor: '3.13',
    sidecar: {
      module: 'analytics_pack.server',
      healthPath: '/health',
    },
    isolatedPanels: [{ id: 'mini-panel', entry: 'panel/index.html' }],
    workbenchExtensions: {
      reportPresets: [
        {
          id: 'analytics-overview',
          title: '样本分布总览',
          mode: 'sidecar',
          endpoint: '/reports/overview',
          method: 'POST',
          filters: [{ key: 'group', label: '分组', type: 'select', options: ['ctrl', 'case'] }],
        },
        {
          id: 'analytics-mini',
          title: '隔离微面板',
          mode: 'isolated-panel',
          panelId: 'mini-panel',
          isolatedPanelUrl: '/domain-packs/analytics-pack/index.html',
        },
      ],
      stageActions: [
        {
          name: 'analytics-pack:highlight_group',
          description: '高亮指定分组',
          readOnly: true,
          parameters: {
            type: 'object',
            properties: { group: { type: 'string', maxLength: 32 } },
            required: ['group'],
            additionalProperties: false,
          },
        },
      ],
    },
  };

  const entries = buildDomainPackEntries(reportPack, { includeDefaultPlugin: false, includeDefaultPanel: true });
  const verified = validateAndVerifyPackEntries(entries);
  const summary = summarizePackCapabilities(verified.manifest, verified.sha256Map);
  assert.deepEqual(summary.reportPresets, ['analytics-overview', 'analytics-mini']);
  assert.deepEqual(summary.stageActions, ['analytics-pack:highlight_group']);

  // Rejects un-namespaced or wrong-pack stageAction
  assert.throws(
    () => validateAndVerifyPackEntries(buildDomainPackEntries({
      ...reportPack,
      workbenchExtensions: {
        ...reportPack.workbenchExtensions,
        stageActions: [{
          name: 'other-pack:highlight_group',
          description: 'Wrong namespace',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        }],
      },
    }, { includeDefaultPlugin: false, includeDefaultPanel: true })),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );

  // Rejects sidecar reportPreset when manifest has no sidecar
  assert.throws(
    () => validateAndVerifyPackEntries(buildDomainPackEntries({
      ...reportPack,
      sidecar: undefined,
      workbenchExtensions: {
        reportPresets: [reportPack.workbenchExtensions.reportPresets[0]],
      },
    }, { includeDefaultPlugin: false, includeDefaultPanel: true })),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );

  // Rejects readOnly: false stageAction
  assert.throws(
    () => validateAndVerifyPackEntries(buildDomainPackEntries({
      ...reportPack,
      workbenchExtensions: {
        stageActions: [{
          name: 'analytics-pack:mutate_db',
          description: 'Bad mutation',
          readOnly: false,
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        }],
      },
    }, { includeDefaultPlugin: false, includeDefaultPanel: true })),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );

  // Detects cross-pack reportPreset collision and base stageAction/tool collision
  const reportClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'rival-pack',
      name: 'Rival',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      pythonMinor: '3.13',
      workbenchExtensions: {
        reportPresets: [{ id: 'analytics-overview', title: 'Clash', mode: 'isolated-panel', isolatedPanelUrl: '/domain-packs/rival-pack/a.html' }],
      },
    },
    enabledManifests: [reportPack],
  });
  assert.equal(reportClash.ok, false);
  assert.equal(reportClash.collisions[0].kind, 'report_preset');
  assert.equal(reportClash.collisions[0].owner, 'analytics-pack');

  const baseActionClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'rival-pack',
      name: 'Rival',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      pythonMinor: '3.13',
      dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['emit_stage_action'] },
      workbenchExtensions: {
        stageActions: [{ name: 'focus_report' }],
      },
    },
    enabledManifests: [],
  });
  assert.equal(baseActionClash.ok, false);
  assert.ok(baseActionClash.collisions.some((c) => c.kind === 'dsh_tool' && c.symbol === 'emit_stage_action' && c.owner === 'base'));
  assert.ok(baseActionClash.collisions.some((c) => c.kind === 'stage_action' && c.symbol === 'focus_report' && c.owner === 'base'));
});

test('DomainPackController exposes validated reportPresets and stageActions through overlayContribution', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-pack-reports-'));
  try {
    const manifest = {
      packId: 'cohort-report-pack',
      name: 'Cohort Report Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      pythonMinor: '3.13',
      sidecar: { module: 'cohort_pack.server', healthPath: '/health' },
      workbenchExtensions: {
        reportPresets: [
          {
            id: 'cohort-overview',
            title: '队列分布总览',
            mode: 'sidecar',
            endpoint: '/reports/cohort',
            filters: [{ key: 'arm', label: '分组', type: 'select', options: ['A', 'B'] }],
          },
        ],
        stageActions: [
          {
            name: 'cohort-report-pack:highlight_arm',
            description: '高亮指定分组',
            readOnly: true,
            parameters: {
              type: 'object',
              properties: { arm: { type: 'string', enum: ['A', 'B'] } },
              required: ['arm'],
              additionalProperties: false,
            },
          },
        ],
      },
    };
    const zipBytes = buildDomainPackArchive(manifest, { includeDefaultPlugin: false });
    const zipPath = join(dir, 'cohort-report-pack.zip');
    await writeFile(zipPath, zipBytes);

    const dirs = makeTestPackDirs(dir);
    const controller = createDomainPackController({ dirs });
    await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

    const imported = await controller.importArchive({ archivePath: zipPath, confirmed: true });
    assert.equal(imported.ok, true);
    assert.deepEqual(imported.summary.reportPresets, ['cohort-overview']);
    assert.deepEqual(imported.summary.stageActions, ['cohort-report-pack:highlight_arm']);

    await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    const overlay = controller.getOverlayContribution();
    assert.equal(overlay.domainExtensions.length, 1);
    const ext = overlay.domainExtensions[0];
    assert.equal(ext.reportPresets.length, 1);
    assert.equal(ext.reportPresets[0].id, 'cohort-overview');
    assert.equal(ext.stageActions.length, 1);
    assert.equal(ext.stageActions[0].name, 'cohort-report-pack:highlight_arm');
    assert.equal(ext.descriptor.reportPresets.length, 1);
    assert.equal(ext.descriptor.stageActions.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('validateAndVerifyPackEntries and detectSymbolCollisions validate mcpServers entries, integrity coverage, collisions, and tool budget warnings', () => {
  const mcpManifest = {
    packId: 'mcp-node-pack',
    name: 'MCP Node Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    domainMode: {
      presetId: 'mcp-node-mode',
      name: 'MCP Node Mode',
      description: 'Validates Node stdio MCP without pythonMinor',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    mcpServers: [
      {
        serverName: 'neutral_data',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/server.mjs',
        readOnly: true,
        declaredTools: [
          { name: 'lookup_record', readOnly: true, summary: 'Read-only lookup' },
        ],
        optionalCredentials: [
          { envVar: 'NEUTRAL_API_KEY', label: 'Neutral API Key', required: false },
        ],
      },
    ],
  };

  const verified = validateAndVerifyPackEntries(
    buildDomainPackEntries(mcpManifest, {
      includeDefaultPlugin: false,
      includeDefaultPanel: false,
      extraFiles: { 'mcp/server.mjs': 'console.log("ok");\n' },
    }),
  );
  assert.equal(verified.manifest.packId, 'mcp-node-pack');
  assert.equal(verified.warnings.length, 0);
  const summary = summarizePackCapabilities(verified.manifest, verified.sha256Map, {
    warnings: verified.warnings,
  });
  assert.equal(summary.capabilities.readOnlyToolCount, 1);
  assert.deepEqual(summary.mcpServers, ['neutral_data']);
  assert.ok(summary.tools.includes('mcp__neutral_data__lookup_record'));

  // Missing MCP entry in archive fails closed
  assert.throws(
    () => validateAndVerifyPackEntries(
      buildDomainPackEntries(mcpManifest, { includeDefaultPlugin: false, includeDefaultPanel: false }),
    ),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /mcp\/server\.mjs/.test(err.message),
  );

  // Arbitrary command on stdio fails closed
  assert.throws(
    () => validateManifestObject({
      ...mcpManifest,
      mcpServers: [{ serverName: 'bad_cmd', transport: 'stdio', command: 'npx', runtime: 'node', entry: 'mcp/server.mjs' }],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /command/i.test(err.message),
  );

  // Cross-pack mcpServer serverName collision detected
  const mcpClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'rival-mcp-pack',
      name: 'Rival MCP',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      mcpServers: [
        {
          serverName: 'neutral_data',
          transport: 'stdio',
          runtime: 'node',
          entry: 'mcp/other.mjs',
          readOnly: true,
          declaredTools: [{ name: 'other_tool', readOnly: true, summary: 'Other' }],
        },
      ],
    },
    enabledManifests: [mcpManifest],
  });
  assert.equal(mcpClash.ok, false);
  assert.ok(mcpClash.collisions.some((c) => c.kind === 'mcp_server' && c.symbol === 'neutral_data' && c.owner === 'mcp-node-pack'));

  // Cross-pack dshPlugin tool trying to squat on mcp__<serverName>__* namespace detected
  const squatClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'squat-pack',
      name: 'Squat',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['mcp__neutral_data__fake_tool'] },
    },
    enabledManifests: [mcpManifest],
  });
  assert.equal(squatClash.ok, false);
  assert.ok(squatClash.collisions.some((c) => c.owner === 'mcp-node-pack'));

  // >15 declared tools emits static mcp_tool_budget_exceeded warning without failing validation
  const overBudgetManifest = {
    ...mcpManifest,
    packId: 'over-budget-mcp-pack',
    mcpServers: [
      {
        serverName: 'big_data',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/server.mjs',
        readOnly: true,
        declaredTools: Array.from({ length: 16 }, (_, i) => ({
          name: `query_${i + 1}`,
          readOnly: true,
          summary: `Query ${i + 1}`,
        })),
      },
    ],
  };
  const overRes = validateAndVerifyPackEntries(
    buildDomainPackEntries(overBudgetManifest, {
      includeDefaultPlugin: false,
      includeDefaultPanel: false,
      extraFiles: { 'mcp/server.mjs': 'console.log("ok");\n' },
    }),
  );
  assert.equal(overRes.warnings.some((w) => w.code === 'mcp_tool_budget_exceeded'), true);
});

test('ADR-0020 manifest validation covers span, subscribesTo, stageViewId, stageViews, datasetRequirements cross-check, panel archive integrity, and collisions', async () => {
  const linkedPack = {
    packId: 'linked-stage-pack',
    name: 'Linked Stage Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    pythonMinor: '3.13',
    sidecar: { module: 'linked_pack.server', healthPath: '/health' },
    dataRequirements: [{ id: 'core-index', required: true }],
    isolatedPanels: [{ id: 'graph-mini', entry: 'panel/index.html' }],
    workbenchExtensions: {
      stageViews: [
        {
          id: 'linked-network-view',
          title: '关联网络视角',
          sharedFilters: [{ key: 'cohort', label: '队列', type: 'multiselect', options: ['A', 'B'] }],
          cards: [
            { reportId: 'linked-sidecar-card', span: 'wide', order: 1 },
            { reportId: 'linked-panel-card', span: 'compact', order: 2 },
          ],
        },
      ],
      reportPresets: [
        {
          id: 'linked-sidecar-card',
          title: '关联评分表',
          span: 'wide',
          stageViewId: 'linked-network-view',
          subscribesTo: { sharedFilters: ['cohort'], focusEntity: true, focusEntityKey: 'entity_id', respectsSemanticMissing: true },
          mode: 'sidecar',
          endpoint: '/reports/network',
          datasetRequirements: ['core-index'],
        },
        {
          id: 'linked-panel-card',
          title: '交互微面板',
          span: 'compact',
          stageViewId: 'linked-network-view',
          subscribesTo: { sharedFilters: ['cohort'], focusEntity: true, focusEntityKey: 'entity_id' },
          mode: 'isolated-panel',
          panelId: 'graph-mini',
          isolatedPanelUrl: '/domain-packs/linked-stage-pack/index.html',
        },
      ],
      stageActions: [
        {
          name: 'linked-stage-pack:highlight_neighbors',
          description: '高亮邻域节点',
          readOnly: true,
          parameters: {
            type: 'object',
            properties: { nodeId: { type: 'string', maxLength: 64 } },
            required: ['nodeId'],
            additionalProperties: false,
          },
        },
      ],
    },
  };

  const validEntries = buildDomainPackEntries(linkedPack, { includeDefaultPlugin: false, includeDefaultPanel: true });
  const verified = validateAndVerifyPackEntries(validEntries);
  const summary = summarizePackCapabilities(verified.manifest, verified.sha256Map);
  assert.deepEqual(summary.stageViews, ['linked-network-view']);
  assert.deepEqual(summary.reportPresets, ['linked-sidecar-card', 'linked-panel-card']);

  // Tampering panel file breaks integrity.sha256
  const tamperedEntries = validEntries.map((e) => (
    e.path === 'panel/index.html' ? { ...e, content: Buffer.from('<html>tampered</html>') } : e
  ));
  assert.throws(
    () => validateAndVerifyPackEntries(tamperedEntries),
    (err) => err && err.code === 'ERR_INTEGRITY_MISMATCH',
  );

  // Missing isolatedPanelUrl file in archive fails closed
  assert.throws(
    () => validateAndVerifyPackEntries(buildDomainPackEntries({
      ...linkedPack,
      workbenchExtensions: {
        ...linkedPack.workbenchExtensions,
        reportPresets: [
          {
            id: 'missing-panel-file',
            title: 'Missing Panel',
            mode: 'isolated-panel',
            isolatedPanelUrl: '/domain-packs/linked-stage-pack/nonexistent.html',
          },
        ],
      },
    }, { includeDefaultPlugin: false, includeDefaultPanel: true })),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );

  // Undeclared datasetRequirements slot in reportPreset fails closed against manifest.dataRequirements
  assert.throws(
    () => validateAndVerifyPackEntries(buildDomainPackEntries({
      ...linkedPack,
      workbenchExtensions: {
        ...linkedPack.workbenchExtensions,
        reportPresets: [
          {
            ...linkedPack.workbenchExtensions.reportPresets[0],
            datasetRequirements: ['undeclared-slot'],
          },
        ],
      },
    }, { includeDefaultPlugin: false, includeDefaultPanel: true })),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );

  // Cross-pack stageView collision & base stageView / new base stageAction collision detection
  const viewCollision = detectSymbolCollisions({
    candidateManifest: {
      packId: 'rival-linked-pack',
      name: 'Rival Linked',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      workbenchExtensions: {
        stageViews: [
          { id: 'linked-network-view', title: 'Duplicate Pack View' },
          { id: 'overview', title: 'Base View Shadow' },
        ],
        stageActions: [
          { name: 'set_shared_filters' },
          { name: 'switch_stage_view' },
          { name: 'focus_entity' },
        ],
      },
    },
    enabledManifests: [linkedPack],
  });
  assert.equal(viewCollision.ok, false);
  assert.ok(viewCollision.collisions.some((c) => c.kind === 'stage_view' && c.symbol === 'linked-network-view' && c.owner === 'linked-stage-pack'));
  assert.ok(viewCollision.collisions.some((c) => c.kind === 'stage_view' && c.symbol === 'overview' && c.owner === 'base'));
  assert.ok(viewCollision.collisions.some((c) => c.kind === 'stage_action' && c.symbol === 'set_shared_filters' && c.owner === 'base'));
  assert.ok(viewCollision.collisions.some((c) => c.kind === 'stage_action' && c.symbol === 'switch_stage_view' && c.owner === 'base'));
  assert.ok(viewCollision.collisions.some((c) => c.kind === 'stage_action' && c.symbol === 'focus_entity' && c.owner === 'base'));

  // Controller exposes validated stageViews + /2 reportPreset metadata via overlayContribution
  const dir = await mkdtemp(join(tmpdir(), 'phytory-pack-linked-'));
  try {
    const zipBytes = buildDomainPackArchive(linkedPack, { includeDefaultPlugin: false, includeDefaultPanel: true });
    const zipPath = join(dir, 'linked-stage-pack.zip');
    await writeFile(zipPath, zipBytes);

    const dirs = makeTestPackDirs(dir);
    const controller = createDomainPackController({ dirs });
    await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

    const imported = await controller.importArchive({ archivePath: zipPath, confirmed: true });
    assert.equal(imported.ok, true);
    assert.deepEqual(imported.summary.stageViews, ['linked-network-view']);

    await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    const ext = controller.getOverlayContribution().domainExtensions[0];
    assert.equal(ext.stageViews.length, 1);
    assert.equal(ext.stageViews[0].id, 'linked-network-view');
    assert.equal(ext.descriptor.stageViews.length, 1);
    assert.equal(ext.reportPresets[0].span, 'wide');
    assert.equal(ext.reportPresets[0].stageViewId, 'linked-network-view');
    assert.deepEqual(ext.reportPresets[0].subscribesTo.sharedFilters, ['cohort']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
