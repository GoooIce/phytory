import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
const SKILLS_ROOT = join(REPO_ROOT, '.dsh', 'skills');
const MAX_SKILL_BYTES = 5120;
const MAX_DESCRIPTION_CHARS = 500;

const ACADEMIC_SKILLS = ['ask-phytory', 'lit-review', 'paper-plot', 'paper-draft', 'paper-review'];
const PHASE2_PAPER_SKILLS = ['paper-draft', 'paper-review'];
const FORBIDDEN_ARS_DEPENDENCY_PATTERNS = [
  /academic-research-skills/i,
  /cc[\s-]*by[\s-]*nc/i,
  /vendor\/.*ars/i,
  /\.ars-skills/i,
  /npm\s+install\s+.*ars/i,
];

const PLANNING_SKILL_CONTRACTS = [
  { name: 'grill-with-docs', userOnly: true, mustMention: ['GLOSSARY.md', 'docs/adr/', 'apply_domain_doc_update'] },
  { name: 'grilling', userOnly: false, mustMention: ['ask_user_question', '前沿'] },
  { name: 'domain-modeling', userOnly: false, mustMention: ['GLOSSARY.md', '_Avoid_', 'superseded'] },
  { name: 'wayfinder', userOnly: true, mustMention: ['map.md', 'Decisions so far', 'Not yet specified', 'claimed_by'] },
  { name: 'prototype', userOnly: false, mustMention: ['Fresh', '原型'] },
  { name: 'research', userOnly: false, mustMention: ['research/', '子代理'] },
];

const REVIEW_DELIVERY_SKILL_CONTRACTS = [
  {
    name: 'code-review',
    mustContain: [
      /Standards/,
      /Spec/,
      /禁止合并|分栏/,
      /2\s*轮/,
      /paper-review/,
      /user-only|显式勾选/,
    ],
  },
  {
    name: 'pr',
    mustContain: [
      /emit_delivery_brief/,
      /delivery-brief\/1/,
      /\.phytory\/artifacts\/deliveries\//,
      /CopilotSurface/,
      /one-way|two-way/,
      /EvidenceRecord|analysis-chart\/1/,
      /基础分支/,
    ],
  },
];

function extractRelativePointers(markdown) {
  const matches = markdown.matchAll(/(?:references|scripts)\/[A-Za-z0-9._/-]+/g);
  const paths = new Set();
  for (const match of matches) {
    const cleaned = match[0].replace(/[),.;:`'"]+$/, '');
    if (cleaned.length > 0) paths.add(cleaned);
  }
  return [...paths];
}

for (const name of ['chief-of-staff', 'loop-me', 'software-factory']) {
  test(`retired /${name} explains Wiki continuity for explicit users and agents`, () => {
    for (const invokedBy of ['user', 'skill', 'subagent', 'model']) {
      const result = assertSkillInvocationAllowed({ targetSkill: `/${name.toUpperCase()}`, invokedBy });
      assert.equal(result.allowed, false);
      assert.equal(result.code, 'RETIRED_SKILL');
      assert.match(result.message, /已移除，百科读写由 \/retro 保留/);
      assert.throws(() => guardSkillInvocation({ targetSkill: name, invokedBy }), { code: 'RETIRED_SKILL' });
    }
    assert.equal(getPhytorySkillMetadata(name), undefined);
    assert.equal(buildEffectiveSkillsCatalog({ domainSkills: [{ name }] }).some(skill => skill.name === name), false);
  });
}

test('catalog includes 24 methodology skills plus 6 base research-action skills with zero HL/ask-hl/misc leakage', () => {
  assert.equal(PHYTORY_METHODOLOGY_SKILLS.length, 24);
  assert.equal(PHYTORY_RESEARCH_ACTION_SKILLS.length, 6);
  assert.equal(PHYTORY_SKILLS_CATALOG.length, 30);

  const directories = readdirSync(join(REPO_ROOT, '.dsh', 'skills'), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  assert.equal(directories.length, 30);
  assert.deepEqual(directories, PHYTORY_SKILLS_CATALOG.map(skill => skill.name).sort());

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

  assert.equal(getPhytorySkillMetadata('claude-handoff'), undefined);
  assert.equal(buildEffectiveSkillsCatalog({ includeHidden: true })
    .some((skill) => skill.name === 'claude-handoff'), false);

  // Core research-action invocation policies match Spec #33 & ADR-0021
  assert.equal(getPhytorySkillMetadata('flint-charts')?.invocationPolicy, 'composable');
  assert.equal(getPhytorySkillMetadata('forma')?.role, 'research-action');
  assert.equal(getPhytorySkillMetadata('forma')?.invocationPolicy, 'composable');
  for (const userOnlyResearch of ['lit-review', 'paper-plot', 'paper-draft', 'paper-review']) {
    const meta = getPhytorySkillMetadata(userOnlyResearch);
    assert.equal(meta?.role, 'research-action');
    assert.equal(meta?.invocationPolicy, 'user-only');
  }

  // Key methodology policies match Spec #33
  assert.equal(getPhytorySkillMetadata('ask-phytory')?.invocationPolicy, 'user-only');
  assert.equal(getPhytorySkillMetadata('to-questionnaire')?.invocationPolicy, 'user-only');
  assert.equal(getPhytorySkillMetadata('grilling')?.invocationPolicy, 'composable');
  assert.equal(getPhytorySkillMetadata('tdd')?.invocationPolicy, 'composable');
  assert.equal(getPhytorySkillMetadata('code-review')?.invocationPolicy, 'composable');
});

test('the Markdown questionnaire prompt is visible without an initialized workspace', () => {
  assert.equal(getPhytorySkillMetadata('to-questionnaire').requiresInitializedWorkspace, false);
  assert.equal(filterVisibleCatalogSkills(PHYTORY_SKILLS_CATALOG).length, 30);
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
    targetSkill: 'to-questionnaire',
    callerSkill: 'diagnosing-bugs',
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
    assertSkillInvocationAllowed({ targetSkill: 'forma', callerSkill: 'implement-spec', invokedBy: 'subagent' }).allowed,
    true,
  );
  assert.equal(
    assertSkillInvocationAllowed({ targetSkill: 'tdd', callerSkill: 'implement', invokedBy: 'skill' }).allowed,
    true,
  );
});

test('buildEffectiveSkillsCatalog merges workspace and plugin skill extensions with explicit role and invocationPolicy', () => {
  const merged = buildEffectiveSkillsCatalog({
    workspaceSignals: ['typescript'],
    extensionSkills: [
      {
        name: 'custom-assay',
        description: '工作区专项分析技能 (Custom assay analysis)',
        role: 'research-action',
        invocationPolicy: 'user-only',
        source: 'filesystem',
      },
      {
        name: 'ask-phytory',
        description: 'Attempted override of base skill',
        role: 'methodology',
        invocationPolicy: 'composable',
        source: 'filesystem',
      },
    ],
  });

  const custom = merged.find((s) => s.name === 'custom-assay');
  assert.ok(custom);
  assert.equal(custom.role, 'research-action');
  assert.equal(custom.invocationPolicy, 'user-only');
  assert.equal(custom.source, 'filesystem');

  // Base skill must never be downgraded by extension collision
  const askPhytory = merged.find((s) => s.name === 'ask-phytory');
  assert.equal(askPhytory?.invocationPolicy, 'user-only');
  assert.equal(askPhytory?.source, undefined);

  // Extension user-only skill is also enforced by guard
  const blockedExtension = assertSkillInvocationAllowed({
    targetSkill: 'custom-assay',
    callerSkill: 'implement-spec',
    invokedBy: 'subagent',
    catalog: merged,
  });
  assert.equal(blockedExtension.allowed, false);
});

test('every non-absorbed base catalog skill has a compliant .dsh/skills/<id>/SKILL.md matching invocationPolicy, bilingual metadata, pointers, isolation, and < 5120B', () => {
  const missing = [];
  for (const skill of PHYTORY_SKILLS_CATALOG) {
    if (skill.absorbedInto) continue;
    const skillDir = join(SKILLS_ROOT, skill.name);
    const skillPath = join(skillDir, 'SKILL.md');
    if (!existsSync(skillPath)) {
      missing.push(skill.name);
      continue;
    }
    const size = statSync(skillPath).size;
    assert.ok(size < MAX_SKILL_BYTES, `.dsh/skills/${skill.name}/SKILL.md exceeds ${MAX_SKILL_BYTES}B (${size}B)`);

    const raw = readFileSync(skillPath, 'utf8');
    const parsed = parseMarkdownFrontmatter(raw);
    assert.equal(parsed.ok, true, `.dsh/skills/${skill.name}/SKILL.md frontmatter must parse cleanly`);
    assert.equal(parsed.frontmatter.name, skill.name, `frontmatter.name mismatch for ${skill.name}`);
    assert.notEqual(parsed.frontmatter['user-invocable'], false, `${skill.name} must remain user-invocable`);

    const description = parsed.frontmatter.description;
    assert.equal(typeof description, 'string', `${skill.name} description must be a string`);
    assert.ok(
      description.length > 10 && description.length <= MAX_DESCRIPTION_CHARS,
      `${skill.name} description length ${description.length} must be within 11..${MAX_DESCRIPTION_CHARS}`,
    );
    assert.match(description, /[\u4e00-\u9fff]/, `${skill.name} description should include Chinese`);
    assert.match(description, /[A-Za-z]/, `${skill.name} description should include English keywords`);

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

    assert.doesNotMatch(raw, /\/ask-hl\b|\bHL Skills\b/i, `${skill.name} must not mention retired HL terms`);
    assert.doesNotMatch(raw, /propose_canvas_drafts/i, `${skill.name} must not mention retired propose_canvas_drafts`);

    for (const relPath of extractRelativePointers(parsed.body)) {
      assert.equal(
        existsSync(join(skillDir, relPath)),
        true,
        `${skill.name} references missing file: ${relPath}`,
      );
    }
  }
  assert.deepEqual(missing, [], `missing .dsh/skills/<id>/SKILL.md for: ${missing.join(', ')}`);
});

test('planning skills document Ticket #39 contracts and strict invocation boundaries', () => {
  for (const spec of PLANNING_SKILL_CONTRACTS) {
    const meta = getPhytorySkillMetadata(spec.name);
    assert.ok(meta, `missing catalog metadata for ${spec.name}`);
    assert.equal(meta.invocationPolicy, spec.userOnly ? 'user-only' : 'composable');

    const raw = readFileSync(join(SKILLS_ROOT, spec.name, 'SKILL.md'), 'utf8');
    const parsed = parseMarkdownFrontmatter(raw);
    assert.equal(parsed.ok, true, `${spec.name} frontmatter parse failed`);

    for (const phrase of spec.mustMention) {
      assert.ok(parsed.body.includes(phrase), `${spec.name} SKILL.md must document "${phrase}"`);
    }
  }
});

test('Brake 2 /code-review and Brake 3 /pr SKILL.md files satisfy explicit user-invocable and behavioral contracts', () => {
  for (const spec of REVIEW_DELIVERY_SKILL_CONTRACTS) {
    const raw = readFileSync(join(SKILLS_ROOT, spec.name, 'SKILL.md'), 'utf8');
    const parsed = parseMarkdownFrontmatter(raw);
    assert.equal(parsed.ok, true, `${spec.name} SKILL.md frontmatter must parse cleanly`);
    assert.equal(parsed.frontmatter['user-invocable'], true, `${spec.name} must declare user-invocable: true`);

    for (const pattern of spec.mustContain) {
      assert.match(raw, pattern, `${spec.name} SKILL.md must document ${pattern}`);
    }
  }
});

test('base MIT academic skills disclose progressive references/scripts and remain free of CC BY-NC ARS dependencies', () => {
  for (const name of ACADEMIC_SKILLS) {
    const skillDir = join(SKILLS_ROOT, name);
    const skillFile = join(skillDir, 'SKILL.md');
    const raw = readFileSync(skillFile, 'utf8');
    const parsed = parseMarkdownFrontmatter(raw);
    const pointers = extractRelativePointers(parsed.body);
    assert.ok(pointers.length > 0, `${name} should disclose progressive references/scripts`);

    if (PHASE2_PAPER_SKILLS.includes(name)) {
      const skillFiles = [skillFile, ...pointers.map((relPath) => join(skillDir, relPath))];
      for (const filePath of skillFiles) {
        const content = readFileSync(filePath, 'utf8');
        for (const pattern of FORBIDDEN_ARS_DEPENDENCY_PATTERNS) {
          assert.doesNotMatch(
            content,
            pattern,
            `${filePath} must remain MIT self-contained with zero CC BY-NC ARS dependency (matched ${pattern})`,
          );
        }
      }
    }
  }
});

for (const name of ['writing-fragments', 'writing-beats', 'writing-shape']) {
  test(`retired /${name} directs users and agents to ordinary Markdown editing`, () => {
    for (const invokedBy of ['user', 'skill', 'subagent', 'model']) {
      const result = assertSkillInvocationAllowed({ targetSkill: `/${name.toUpperCase()}`, invokedBy });
      assert.equal(result.allowed, false);
      assert.equal(result.code, 'RETIRED_SKILL');
      assert.match(result.message, /已移除，可直接用通用对话编辑你的 Markdown/);
      assert.throws(() => guardSkillInvocation({ targetSkill: name, invokedBy }), { code: 'RETIRED_SKILL' });
    }
    assert.equal(getPhytorySkillMetadata(name), undefined);
    for (const variant of [name, name.toUpperCase()]) {
      assert.equal(buildEffectiveSkillsCatalog({ domainSkills: [{ name: variant }] }).some(skill => skill.name.toLowerCase() === name), false);
    }
  });
}

test('writing-for-agents remains a composable methodology skill', () => {
  const skill = getPhytorySkillMetadata('writing-for-agents');
  assert.equal(skill?.role, 'methodology');
  assert.equal(skill?.invocationPolicy, 'composable');
  assert.equal(assertSkillInvocationAllowed({ targetSkill: skill.name, invokedBy: 'skill' }).allowed, true);
});

test('MIT-original /forma research-action skill documents run_forma workflow, confinement, preview reuse, and stays copyleft-free', () => {
  const skill = getPhytorySkillMetadata('forma');
  assert.equal(skill?.role, 'research-action');
  assert.equal(skill?.invocationPolicy, 'composable');
  assert.equal(skill?.category, 'research-action');

  const raw = readFileSync(join(SKILLS_ROOT, 'forma', 'SKILL.md'), 'utf8');
  const parsed = parseMarkdownFrontmatter(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.frontmatter.name, 'forma');
  assert.equal(parsed.frontmatter['user-invocable'], true);
  assert.notEqual(parsed.frontmatter['disable-model-invocation'], true);
  assert.match(raw, /run_forma/);
  assert.match(raw, /--no-fs/);
  assert.match(raw, /Model3dPreviewView/);
  assert.doesNotMatch(raw, /\b(?:A?GPL|LGPL|SSPL|BSL)-[0-9.]+\b|GNU\s+(?:Lesser\s+|Affero\s+)?General\s+Public\s+License/i);
  assert.doesNotMatch(raw, /\/api\/human-(?:records|decisions)/);

  const routingRef = readFileSync(join(SKILLS_ROOT, 'ask-phytory', 'references', 'catalog-routing.md'), 'utf8');
  assert.match(routingRef, /\/forma/);
});

for (const name of ['teach', 'improve-codebase-architecture', 'setup-ts-deep-modules', 'codebase-design']) {
  test(`retired /${name} returns explicit RETIRED_SKILL guidance for users and agents`, () => {
    for (const invokedBy of ['user', 'skill', 'subagent', 'model']) {
      const result = assertSkillInvocationAllowed({ targetSkill: `/${name.toUpperCase()}`, invokedBy });
      assert.equal(result.allowed, false);
      assert.equal(result.code, 'RETIRED_SKILL');
      assert.match(result.message, /已移除/);
      assert.throws(() => guardSkillInvocation({ targetSkill: name, invokedBy }), { code: 'RETIRED_SKILL' });
    }
    assert.equal(getPhytorySkillMetadata(name), undefined);
    assert.equal(buildEffectiveSkillsCatalog({ domainSkills: [{ name }] }).some(skill => skill.name === name), false);
  });
}
