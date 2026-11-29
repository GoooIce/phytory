import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseMarkdownFrontmatter } from '../src/frontmatter.mjs';
import {
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  PHYTORY_METHODOLOGY_SKILLS,
  PHYTORY_RESEARCH_ACTION_SKILLS,
  PHYTORY_SKILLS_CATALOG,
  SkillInvocationGuardError,
  assertSkillInvocationAllowed,
  buildEffectiveSkillsCatalog,
  filterVisibleCatalogSkills,
  getPhytorySkillMetadata,
  guardSkillInvocation,
} from '../src/phytory-skills-catalog.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('catalog includes all 35 upstream methodology skills plus 5 base research-action skills with zero HL/ask-hl/misc leakage', () => {
  assert.equal(PHYTORY_METHODOLOGY_SKILLS.length, 35);
  assert.equal(PHYTORY_RESEARCH_ACTION_SKILLS.length, 5);
  assert.equal(PHYTORY_SKILLS_CATALOG.length, 40);

  const names = new Set();
  for (const skill of PHYTORY_SKILLS_CATALOG) {
    assert.equal(names.has(skill.name), false, `duplicate skill: ${skill.name}`);
    names.add(skill.name);
    assert.ok(skill.role === 'methodology' || skill.role === 'research-action');
    assert.ok(skill.invocationPolicy === 'user-only' || skill.invocationPolicy === 'composable');
    assert.doesNotMatch(skill.name, /\bhl\b|ask-hl/i);
    assert.doesNotMatch(skill.description, /\bHL\b|\/ask-hl/);
  }

  for (const excluded of EXCLUDED_UPSTREAM_MISC_SKILLS) {
    assert.equal(names.has(excluded), false, `excluded misc skill must not enter catalog: ${excluded}`);
  }

  // claude-handoff is accounted for in the 35 upstream skills as absorbed into handoff
  const claudeHandoff = getPhytorySkillMetadata('claude-handoff');
  assert.equal(claudeHandoff?.absorbedInto, 'handoff');
  assert.equal(claudeHandoff?.hiddenFromMenu, true);

  // Core research-action invocation policies match Spec #33
  assert.equal(getPhytorySkillMetadata('flint-charts')?.invocationPolicy, 'composable');
  for (const userOnlyResearch of ['lit-review', 'paper-plot', 'paper-draft', 'paper-review']) {
    const meta = getPhytorySkillMetadata(userOnlyResearch);
    assert.equal(meta?.role, 'research-action');
    assert.equal(meta?.invocationPolicy, 'user-only');
  }

  // Key methodology policies match Spec #33
  assert.equal(getPhytorySkillMetadata('ask-phytory')?.invocationPolicy, 'user-only');
  assert.equal(getPhytorySkillMetadata('improve-codebase-architecture')?.invocationPolicy, 'user-only');
  assert.equal(getPhytorySkillMetadata('grilling')?.invocationPolicy, 'composable');
  assert.equal(getPhytorySkillMetadata('tdd')?.invocationPolicy, 'composable');
  assert.equal(getPhytorySkillMetadata('code-review')?.invocationPolicy, 'composable');
});

test('workspace visibility hides setup-ts-deep-modules unless TypeScript signal is present', () => {
  const withoutTs = filterVisibleCatalogSkills(PHYTORY_SKILLS_CATALOG, { workspaceSignals: ['git'] });
  assert.equal(withoutTs.some((s) => s.name === 'setup-ts-deep-modules'), false);
  assert.equal(withoutTs.some((s) => s.name === 'claude-handoff'), false);
  assert.equal(withoutTs.some((s) => s.name === 'ask-phytory'), true);

  const withTs = filterVisibleCatalogSkills(PHYTORY_SKILLS_CATALOG, { workspaceSignals: ['git', 'typescript'] });
  assert.equal(withTs.some((s) => s.name === 'setup-ts-deep-modules'), true);
});

test('user-only guard blocks silent invocation by another skill or subagent while allowing explicit user and composable calls', () => {
  const blockedFromSkill = assertSkillInvocationAllowed({
    targetSkill: 'paper-draft',
    callerSkill: 'implement-spec',
    invokedBy: 'skill',
  });
  assert.equal(blockedFromSkill.allowed, false);
  assert.equal(blockedFromSkill.code, 'USER_ONLY_SKILL_FORBIDDEN');

  const blockedMethodology = assertSkillInvocationAllowed({
    targetSkill: 'improve-codebase-architecture',
    callerSkill: 'chief-of-staff',
    invokedBy: 'subagent',
  });
  assert.equal(blockedMethodology.allowed, false);
  assert.equal(blockedMethodology.code, 'USER_ONLY_SKILL_FORBIDDEN');

  assert.throws(
    () => guardSkillInvocation({ targetSkill: 'lit-review', callerSkill: 'implement', invokedBy: 'skill' }),
    (err) => err instanceof SkillInvocationGuardError && err.code === 'USER_ONLY_SKILL_FORBIDDEN',
  );

  // User explicit invocation of user-only skill is allowed
  assert.equal(
    assertSkillInvocationAllowed({ targetSkill: 'paper-draft', invokedBy: 'user' }).allowed,
    true,
  );

  // Composable skills can be invoked by another skill or subagent
  assert.equal(
    assertSkillInvocationAllowed({ targetSkill: 'flint-charts', callerSkill: 'implement-spec', invokedBy: 'subagent' }).allowed,
    true,
  );
  assert.equal(
    assertSkillInvocationAllowed({ targetSkill: 'tdd', callerSkill: 'implement', invokedBy: 'skill' }).allowed,
    true,
  );
});

test('buildEffectiveSkillsCatalog merges domain pack extensions with explicit role and invocationPolicy', () => {
  const merged = buildEffectiveSkillsCatalog({
    workspaceSignals: ['typescript'],
    domainSkills: [
      {
        name: 'custom-assay',
        description: '领域包专项分析技能 (Custom assay analysis)',
        role: 'research-action',
        invocationPolicy: 'user-only',
        domainPackId: 'bio-pack',
      },
      {
        name: 'ask-phytory',
        description: 'Attempted override of base skill',
        role: 'methodology',
        invocationPolicy: 'composable',
        domainPackId: 'bio-pack',
      },
    ],
  });

  const custom = merged.find((s) => s.name === 'custom-assay');
  assert.ok(custom);
  assert.equal(custom.role, 'research-action');
  assert.equal(custom.invocationPolicy, 'user-only');
  assert.equal(custom.domainPackId, 'bio-pack');

  // Base skill must never be downgraded by domain pack collision
  const askPhytory = merged.find((s) => s.name === 'ask-phytory');
  assert.equal(askPhytory?.invocationPolicy, 'user-only');
  assert.equal(askPhytory?.domainPackId, undefined);

  // Domain user-only skill is also enforced by guard
  const blockedDomain = assertSkillInvocationAllowed({
    targetSkill: 'custom-assay',
    callerSkill: 'implement-spec',
    invokedBy: 'subagent',
    catalog: merged,
  });
  assert.equal(blockedDomain.allowed, false);
});

test('every non-absorbed base catalog skill has a compliant .dsh/skills/<id>/SKILL.md matching invocationPolicy and < 5120B', () => {
  const skillsDir = join(REPO_ROOT, '.dsh', 'skills');
  const missing = [];
  for (const skill of PHYTORY_SKILLS_CATALOG) {
    if (skill.absorbedInto) continue;
    const skillPath = join(skillsDir, skill.name, 'SKILL.md');
    if (!existsSync(skillPath)) {
      missing.push(skill.name);
      continue;
    }
    const size = statSync(skillPath).size;
    assert.ok(size < 5120, `.dsh/skills/${skill.name}/SKILL.md exceeds 5120B (${size}B)`);

    const raw = readFileSync(skillPath, 'utf8');
    const parsed = parseMarkdownFrontmatter(raw);
    assert.equal(parsed.ok, true, `.dsh/skills/${skill.name}/SKILL.md frontmatter must parse cleanly`);
    assert.equal(parsed.frontmatter.name, skill.name, `frontmatter.name mismatch for ${skill.name}`);

    const disableModel = parsed.frontmatter['disable-model-invocation'] === true;
    if (skill.invocationPolicy === 'user-only') {
      assert.equal(
        disableModel,
        true,
        `user-only skill ${skill.name} must declare disable-model-invocation: true`,
      );
    } else {
      assert.equal(
        disableModel,
        false,
        `composable skill ${skill.name} must not declare disable-model-invocation: true`,
      );
    }
  }
  assert.deepEqual(missing, [], `missing .dsh/skills/<id>/SKILL.md for: ${missing.join(', ')}`);
});
