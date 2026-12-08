import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import {
  detectSymbolCollisions,
  summarizePackCapabilities,
  validateAndVerifyPackEntries,
} from '../src/domain-packs/manifest-validator.mjs';
import { generateDesktopRuntimeConfig } from '../src/runtime-overlay.mjs';
import {
  buildDomainPackArchive,
  buildDomainPackEntries,
  makeTestPackDirs,
} from './test-helpers.mjs';

function makeSkillMd({ name, description, disableModelInvocation = false }) {
  const lines = [
    '---',
    `name: ${name}`,
    `description: ${JSON.stringify(description)}`,
  ];
  if (disableModelInvocation) {
    lines.push('disable-model-invocation: true');
  }
  lines.push('---', '', `# ${name}`, '', 'Neutral skill instructions.');
  return `${lines.join('\n')}\n`;
}

function makePureIndexedPackManifest(overrides = {}) {
  return {
    packId: 'pure-indexed-pack',
    name: 'Pure Indexed Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    domainMode: {
      presetId: 'pure-neutral',
      name: '中性纯技能模式',
      description: '零 Python、零自定义 JS 插件胶水的纯索引领域模式',
      order: 50,
      basePreset: 'standard',
      skillMounting: 'dynamic',
      environmentNote: 'Keep all analysis read-only and never override base redlines.',
    },
    dataRequirements: [
      {
        id: 'ref-kb',
        required: false,
        description: '可选知识目录',
        versionFile: 'knowledge/index.md',
        expectedSchemaVersion: '1.0',
      },
    ],
    skillsIndex: 'indexes/skills.json',
    quickTasksIndex: 'indexes/quick-tasks.json',
    ...overrides,
  };
}

function makePureIndexedExtraFiles({
  skills = [
    {
      name: 'neutral-check',
      path: 'skills/neutral-check/SKILL.md',
      role: 'research-action',
      description: 'Run neutral baseline check.',
      invocationPolicy: 'composable',
      disableModelInvocation: false,
      group: 'diagnostics',
      groupLabel: '诊断核查',
      routeSummary: '中性基线核查',
    },
    {
      name: 'neutral-kb-audit',
      path: 'skills/neutral-kb-audit/SKILL.md',
      role: 'research-action',
      description: 'Audit bound neutral knowledge directory.',
      invocationPolicy: 'composable',
      disableModelInvocation: false,
      group: 'diagnostics',
      groupLabel: '诊断核查',
      routeSummary: '核对可选知识目录',
      requiredDatasetSlots: ['ref-kb'],
    },
    {
      name: 'neutral-gate',
      path: 'skills/neutral-gate/SKILL.md',
      role: 'research-action',
      description: 'User-only release gate.',
      invocationPolicy: 'user-only',
      disableModelInvocation: true,
      group: 'synthesis',
      groupLabel: '综合汇总',
      routeSummary: '仅人工触发发布门禁',
    },
  ],
  quickTasks = [
    {
      id: 'qt-baseline',
      group: 'diagnostics',
      groupLabel: '诊断核查',
      title: '基线自检',
      displayPrompt: '请执行中性基线自检',
      inputMode: 'topic',
      entrySkill: 'neutral-check',
      conditionalSkills: [{ skill: 'neutral-kb-audit', when: '需要核对知识目录时' }],
      deliverables: ['检查清单'],
      stopConditions: ['完成核查即停止'],
    },
  ],
  skillFileOverrides = {},
} = {}) {
  const files = {
    'indexes/skills.json': JSON.stringify({ schemaVersion: 1, skills }, null, 2),
    'indexes/quick-tasks.json': JSON.stringify({ schemaVersion: 1, quickTasks }, null, 2),
  };
  for (const s of skills) {
    files[s.path] =
      skillFileOverrides[s.path] ??
      makeSkillMd({
        name: s.name,
        description: s.description,
        disableModelInvocation: s.disableModelInvocation === true,
      });
  }
  return files;
}

test('validateAndVerifyPackEntries validates skillsIndex, quickTasksIndex, SKILL.md frontmatter consistency, and static capabilities', () => {
  const manifest = makePureIndexedPackManifest({
    mcpServers: [
      {
        serverName: 'neutral_ro',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/server.mjs',
        readOnly: true,
        declaredTools: [
          { name: 'ro_lookup', readOnly: true, summary: 'Read-only lookup' },
          { name: 'rw_mutate', readOnly: false, summary: 'Write tool' },
        ],
      },
    ],
  });
  const extraFiles = {
    ...makePureIndexedExtraFiles(),
    'mcp/server.mjs': 'export {};\n',
  };
  const entries = buildDomainPackEntries(manifest, {
    extraFiles,
    includeDefaultPlugin: false,
    includeDefaultPanel: false,
  });

  const validated = validateAndVerifyPackEntries(entries);
  assert.equal(validated.resolvedSkills.length, 3);
  assert.equal(validated.resolvedQuickTasks.length, 1);

  const summary = summarizePackCapabilities(validated.manifest, validated.sha256Map, {
    resolvedSkills: validated.resolvedSkills,
    resolvedQuickTasks: validated.resolvedQuickTasks,
  });
  assert.deepEqual(summary.slashCommands.sort(), ['neutral-check', 'neutral-gate', 'neutral-kb-audit']);
  assert.equal(summary.capabilities.subdomainCount, 2);
  assert.equal(summary.capabilities.dynamicSkillCount, 3);
  assert.equal(summary.capabilities.quickTaskCount, 1);
  assert.equal(summary.capabilities.readOnlyToolCount, 1);
});

test('validateAndVerifyPackEntries rejects frontmatter drift, non-research-action role, dangling quickTask skills, and reserved skill names', () => {
  // 1. SKILL.md frontmatter description drift
  const driftEntries = buildDomainPackEntries(makePureIndexedPackManifest(), {
    includeDefaultPlugin: false,
    extraFiles: makePureIndexedExtraFiles({
      skillFileOverrides: {
        'skills/neutral-check/SKILL.md': makeSkillMd({
          name: 'neutral-check',
          description: 'Mismatched frontmatter description!',
        }),
      },
    }),
  });
  assert.throws(
    () => validateAndVerifyPackEntries(driftEntries),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /description/i.test(err.message),
  );

  // 2. SKILL.md disable-model-invocation drift
  const policyDriftEntries = buildDomainPackEntries(makePureIndexedPackManifest(), {
    includeDefaultPlugin: false,
    extraFiles: makePureIndexedExtraFiles({
      skillFileOverrides: {
        'skills/neutral-gate/SKILL.md': makeSkillMd({
          name: 'neutral-gate',
          description: 'User-only release gate.',
          disableModelInvocation: false,
        }),
      },
    }),
  });
  assert.throws(
    () => validateAndVerifyPackEntries(policyDriftEntries),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /invocationPolicy|disable-model-invocation/i.test(err.message),
  );

  // 3. Dangling entrySkill in quickTasksIndex
  const danglingEntries = buildDomainPackEntries(makePureIndexedPackManifest(), {
    includeDefaultPlugin: false,
    extraFiles: makePureIndexedExtraFiles({
      quickTasks: [
        {
          id: 'bad-qt',
          group: 'diagnostics',
          groupLabel: '诊断核查',
          title: 'Dangling',
          displayPrompt: 'Run ghost',
          inputMode: 'topic',
          entrySkill: 'nonexistent-skill',
        },
      ],
    }),
  });
  assert.throws(
    () => validateAndVerifyPackEntries(danglingEntries),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /nonexistent-skill/.test(err.message),
  );

  // 4. Colliding ask-* and retired names in detectSymbolCollisions
  for (const forbidden of ['lit-review', 'ask-custom', 'loop-me', 'software-factory']) {
    const res = detectSymbolCollisions({
      candidateManifest: makePureIndexedPackManifest(),
      candidateSkills: [{ name: forbidden }],
      enabledManifests: [],
    });
    assert.equal(res.ok, false, `expected ${forbidden} to collide`);
    assert.equal(res.collisions[0].kind, 'slash_command');
  }

  // 5. ADR-0022 optional quickTask redactionGate propagation and invalid type rejection
  const gatedEntries = buildDomainPackEntries(makePureIndexedPackManifest(), {
    includeDefaultPlugin: false,
    extraFiles: makePureIndexedExtraFiles({
      quickTasks: [
        {
          id: 'qt-redacted-brief',
          group: 'diagnostics',
          groupLabel: '诊断核查',
          title: '脱敏摘要整理',
          displayPrompt: '请基于脱敏记录整理摘要',
          inputMode: 'data',
          entrySkill: 'neutral-check',
          redactionGate: true,
        },
      ],
    }),
  });
  const validatedGated = validateAndVerifyPackEntries(gatedEntries);
  assert.equal(validatedGated.resolvedQuickTasks[0]?.redactionGate, true);
  const gatedSummary = summarizePackCapabilities(validatedGated.manifest, validatedGated.sha256Map, {
    resolvedSkills: validatedGated.resolvedSkills,
    resolvedQuickTasks: validatedGated.resolvedQuickTasks,
  });
  assert.equal(gatedSummary.capabilities.quickTaskCount, 1);

  const badGatedEntries = buildDomainPackEntries(makePureIndexedPackManifest(), {
    includeDefaultPlugin: false,
    extraFiles: makePureIndexedExtraFiles({
      quickTasks: [
        {
          id: 'qt-redacted-invalid',
          group: 'diagnostics',
          groupLabel: '诊断核查',
          title: '非法脱敏字段',
          displayPrompt: 'Run invalid',
          inputMode: 'data',
          redactionGate: 'yes',
        },
      ],
    }),
  });
  assert.throws(
    () => validateAndVerifyPackEntries(badGatedEntries),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /redactionGate/i.test(err.message),
  );
});

test('DomainPackController imports pure-skill indexed pack, blocks cross-pack skillsIndex collisions, detects tampered disk index, and exposes overlay descriptors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-indexed-ctrl-'));
  try {
    const dirs = makeTestPackDirs(root);
    const ctrl = createDomainPackController({ dirs });
    await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

    const pack1Path = join(root, 'pack1.phytorypack');
    await writeFile(
      pack1Path,
      buildDomainPackArchive(makePureIndexedPackManifest(), {
        includeDefaultPlugin: false,
        extraFiles: makePureIndexedExtraFiles(),
      }),
    );

    const imported1 = await ctrl.importArchive({ archivePath: pack1Path, confirmed: true });
    assert.equal(imported1.ok, true);
    assert.equal(imported1.summary.capabilities.dynamicSkillCount, 3);
    assert.equal(imported1.summary.capabilities.quickTaskCount, 1);

    // Second pack declares the same skill name inside its own skillsIndex -> blocked!
    const pack2Manifest = makePureIndexedPackManifest({
      packId: 'rival-indexed-pack',
      name: 'Rival Indexed Pack',
      domainMode: {
        presetId: 'rival-neutral',
        name: '对手中性模式',
        description: '验证跨包索引技能碰撞',
        basePreset: 'ptc',
        skillMounting: 'dynamic',
      },
    });
    const pack2Path = join(root, 'pack2.phytorypack');
    await writeFile(
      pack2Path,
      buildDomainPackArchive(pack2Manifest, {
        includeDefaultPlugin: false,
        extraFiles: makePureIndexedExtraFiles({
          skills: [
            {
              name: 'neutral-check',
              path: 'skills/neutral-check/SKILL.md',
              role: 'research-action',
              description: 'Colliding skill name.',
              invocationPolicy: 'composable',
              disableModelInvocation: false,
            },
          ],
          quickTasks: [],
        }),
      }),
    );
    const clash = await ctrl.importArchive({ archivePath: pack2Path, confirmed: true });
    assert.equal(clash.ok, false);
    assert.equal(clash.code, 'ERR_SYMBOL_COLLISION');
    assert.ok(clash.collisions.some((c) => c.kind === 'slash_command' && c.symbol === 'neutral-check' && c.owner === 'pure-indexed-pack'));

    // Boot pack 1 and verify overlayContribution
    const boot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    assert.equal(boot.packs[0].status, 'ready');
    const overlay = ctrl.getOverlayContribution();
    assert.equal(overlay.domainExtensions.length, 1);
    const ext = overlay.domainExtensions[0];
    assert.equal(ext.id, 'pure-indexed-pack');
    assert.equal(ext.domainMode.presetId, 'pure-neutral');
    assert.equal(ext.skillsIndexPath, 'indexes/skills.json');
    assert.equal(ext.quickTasksIndexPath, 'indexes/quick-tasks.json');
    assert.ok(ext.packVersionDir.includes('pure-indexed-pack'));
    assert.equal(ext.capabilities.subdomainCount, 2);
    assert.equal(ext.capabilities.dynamicSkillCount, 3);
    assert.equal(ext.capabilities.quickTaskCount, 1);
    assert.equal(ext.capabilities.readOnlyToolCount, 0);

    // Tamper with indexes/skills.json on disk -> prepareForBoot disables pack as corrupt_disabled
    await writeFile(join(ext.packVersionDir, 'indexes', 'skills.json'), '{"schemaVersion":1,"skills":[]}\n', 'utf8');
    const tamperedBoot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    assert.equal(tamperedBoot.packs[0].status, 'corrupt_disabled');
    assert.equal(ctrl.getOverlayContribution().domainExtensions.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('generateDesktopRuntimeConfig forwards dshNodeModulesDir into thoughtdag plugin config', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-overlay-dsh-'));
  try {
    const res = await generateDesktopRuntimeConfig({
      dshHomeDir: join(root, 'dsh-home'),
      repoRoot: root,
      dshNodeModulesDir: '/opt/dsh-runtime/node_modules',
      dataDir: join(root, 'data'),
    });
    const insertBlock = res.overlay.find((row) => Array.isArray(row.insert));
    const thoughtdag = insertBlock.insert.find((row) => row.id === 'thoughtdag');
    assert.equal(thoughtdag.config.dshNodeModulesDir, '/opt/dsh-runtime/node_modules');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
