import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SKILLS_ROOT = join(REPO_ROOT, '.dsh', 'skills')
const MAX_SKILL_BYTES = 5120
const MAX_DESCRIPTION_CHARS = 500

// Base MIT academic & router skills (ADR 0038 / Spec #33 / Ticket #37).
const ACADEMIC_SKILLS = ['ask-phytory', 'lit-review', 'paper-plot', 'paper-draft', 'paper-review']
const PHASE2_PAPER_SKILLS = ['paper-draft', 'paper-review']
const EXISTING_BILINGUAL_SKILLS = ['flint-charts']

// Patterns that would indicate a forbidden CC BY-NC ARS runtime/packaging dependency.
const FORBIDDEN_ARS_DEPENDENCY_PATTERNS = [
  /academic-research-skills/i,
  /cc[\s-]*by[\s-]*nc/i,
  /vendor\/.*ars/i,
  /\.ars-skills/i,
  /npm\s+install\s+.*ars/i,
]

function installedHarness() {
  const npx = join(homedir(), '.npm', '_npx')
  if (!existsSync(npx)) return null
  for (const directory of readdirSync(npx)) {
    const pkg = join(npx, directory, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).version === '0.2.1-rc.2') return pkg
    } catch {
      /* not this install */
    }
  }
  return null
}

function extractRelativePointers(markdown) {
  const matches = markdown.matchAll(/(?:references|scripts)\/[A-Za-z0-9._/-]+/g)
  const paths = new Set()
  for (const match of matches) {
    const cleaned = match[0].replace(/[),.;:`'"]+$/, '')
    if (cleaned.length > 0) paths.add(cleaned)
  }
  return [...paths]
}

const harness = installedHarness()

test(
  'real dsh-skill-filesystem catalogs base MIT academic skills and bilingual existing skills',
  { skip: !harness && 'pinned dsh package not installed' },
  async () => {
    const require = createRequire(harness)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { default: SkillRegistry, isSkillName } = await import(require.resolve('@deepseek-ai/dsh-skill'))
    const SkillFilesystem = await import(require.resolve('@deepseek-ai/dsh-skill-filesystem'))

    const isolatedHome = mkdtempSync(join(tmpdir(), 'dsh-skills-catalog-'))
    const ctx = new Context()
    try {
      await ctx.plugin(SkillRegistry)
      await ctx.plugin(SkillFilesystem, {
        includeDefaultRoots: true,
        dshHome: join(isolatedHome, 'dsh'),
        agentsHome: join(isolatedHome, 'agents'),
        watch: false,
      })

      const listed = await ctx.skills.list({ cwd: REPO_ROOT })
      const byName = new Map(listed.map((skill) => [skill.name, skill]))

      for (const name of ACADEMIC_SKILLS) {
        assert.equal(isSkillName(name), true, `${name} must be valid kebab-case`)
        const summary = byName.get(name)
        assert.ok(summary, `expected skill ${name} to be discovered by dsh-skill-filesystem`)
        assert.equal(summary.source, 'project-dsh', `${name} must come from project .dsh/skills`)
        assert.equal(summary.invocation.modelInvocable, false, `${name} must set disable-model-invocation: true`)
        assert.equal(summary.invocation.userInvocable, true, `${name} must remain user-invocable via /`)
        assert.ok(summary.description && summary.description.length > 0, `${name} must have description`)
        assert.ok(
          summary.description.length <= MAX_DESCRIPTION_CHARS,
          `${name} description length ${summary.description.length} exceeds ${MAX_DESCRIPTION_CHARS}`,
        )
        assert.match(summary.description, /[\u4e00-\u9fff]/, `${name} description must contain Chinese guidance`)
        assert.match(summary.description, /[A-Za-z]/, `${name} description must contain English keywords`)

        const skillDir = join(SKILLS_ROOT, name)
        const skillFile = join(skillDir, 'SKILL.md')
        assert.equal(existsSync(skillFile), true, `${skillFile} must exist`)
        const sizeBytes = statSync(skillFile).size
        assert.ok(sizeBytes < MAX_SKILL_BYTES, `${name} SKILL.md is ${sizeBytes} bytes (must be < ${MAX_SKILL_BYTES})`)

        const loaded = await ctx.skills.get(name, { cwd: REPO_ROOT })
        assert.ok(loaded && loaded.content.length > 0, `${name} body must load via dsh-skill-filesystem`)

        const pointers = extractRelativePointers(loaded.content)
        assert.ok(pointers.length > 0, `${name} should disclose progressive references/scripts`)
        for (const relPath of pointers) {
          const target = join(skillDir, relPath)
          assert.equal(existsSync(target), true, `${name} references missing file: ${relPath}`)
        }

        if (PHASE2_PAPER_SKILLS.includes(name)) {
          const skillFiles = [skillFile, ...pointers.map((relPath) => join(skillDir, relPath))]
          for (const filePath of skillFiles) {
            const raw = readFileSync(filePath, 'utf8')
            for (const pattern of FORBIDDEN_ARS_DEPENDENCY_PATTERNS) {
              assert.doesNotMatch(
                raw,
                pattern,
                `${filePath} must remain MIT self-contained with zero CC BY-NC ARS dependency (matched ${pattern})`,
              )
            }
          }
        }
      }

      for (const name of EXISTING_BILINGUAL_SKILLS) {
        const summary = byName.get(name)
        assert.ok(summary, `expected existing skill ${name} to be discovered`)
        assert.equal(summary.source, 'project-dsh', `${name} must come from project .dsh/skills`)
        assert.ok(
          summary.description.length <= MAX_DESCRIPTION_CHARS,
          `${name} description length ${summary.description.length} exceeds ${MAX_DESCRIPTION_CHARS}`,
        )
        assert.match(summary.description, /[\u4e00-\u9fff]/, `${name} description must contain Chinese guidance`)
        assert.match(summary.description, /[A-Za-z]/, `${name} description must contain English keywords`)
      }
    } finally {
      await ctx.fiber.dispose()
      rmSync(isolatedHome, { recursive: true, force: true })
    }
  },
)
