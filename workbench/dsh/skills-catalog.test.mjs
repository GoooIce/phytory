import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs'
import { PHYTORY_SKILLS_CATALOG } from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const harness = locateDshPackageJson({ repoRoot: REPO_ROOT })

test(
  'real dsh-skill-filesystem discovers, parses, and loads every canonical Phytory skill with matching invocation policy',
  { skip: !harness && 'dsh runtime package not installed' },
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

      for (const spec of PHYTORY_SKILLS_CATALOG) {
        assert.equal(isSkillName(spec.name), true, `${spec.name} must be valid kebab-case`)
        const summary = byName.get(spec.name)
        assert.ok(summary, `expected skill ${spec.name} to be discovered by dsh-skill-filesystem`)
        assert.equal(summary.source, 'project-dsh', `${spec.name} must come from project .dsh/skills`)
        assert.equal(
          summary.invocation.modelInvocable,
          spec.invocationPolicy !== 'user-only',
          `${spec.name} modelInvocable must match catalog invocationPolicy (${spec.invocationPolicy})`,
        )
        assert.equal(summary.invocation.userInvocable, true, `${spec.name} must remain user-invocable via /`)
        assert.ok(summary.description && summary.description.length > 0, `${spec.name} must parse non-empty description`)
      }

      const formaSummary = byName.get('forma')
      assert.ok(formaSummary, 'expected /forma to be discovered by dsh-skill-filesystem')
      assert.equal(formaSummary.source, 'project-dsh')
      assert.equal(formaSummary.invocation.modelInvocable, true, '/forma must be composable (modelInvocable: true)')
      assert.equal(formaSummary.invocation.userInvocable, true, '/forma must remain user-invocable')

      const loadedAll = await Promise.all(
        PHYTORY_SKILLS_CATALOG.map((spec) => ctx.skills.get(spec.name, { cwd: REPO_ROOT })),
      )
      for (let i = 0; i < PHYTORY_SKILLS_CATALOG.length; i += 1) {
        const spec = PHYTORY_SKILLS_CATALOG[i]
        const loaded = loadedAll[i]
        assert.ok(loaded && loaded.content.length > 0, `${spec.name} body must load via dsh-skill-filesystem`)
        assert.equal(loaded.resourceBase?.kind, 'directory', `${spec.name} should expose directory resourceBase`)
      }
    } finally {
      await ctx.fiber.dispose()
      rmSync(isolatedHome, { recursive: true, force: true })
    }
  },
)
