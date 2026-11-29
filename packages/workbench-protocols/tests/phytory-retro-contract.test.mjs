import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PHYTORY_RETRO_API_BASE,
  RETRO_ARTIFACT_SCHEMA_VERSION,
  RETRO_SEVERITIES,
  analyzeRetroSources,
  assertRetroTargetPathAllowed,
  buildRetroArtifactMarkdown,
  isSecondaryConfirmationRequired,
  parseRetroArtifactMarkdown,
  sortRetroProposalsBySeverity,
} from '../src/phytory-retro-contract.mjs'

test('sortRetroProposalsBySeverity orders critical > high > medium > low deterministically', () => {
  assert.deepEqual([...RETRO_SEVERITIES], ['critical', 'high', 'medium', 'low'])
  assert.equal(PHYTORY_RETRO_API_BASE, '/thoughtdag/api/phytory-retro')
  assert.equal(RETRO_ARTIFACT_SCHEMA_VERSION, 'phytory-retro/1')

  const sorted = sortRetroProposalsBySeverity([
    { id: 'p-low', severity: 'low', title: 'B' },
    { id: 'p-crit', severity: 'critical', title: 'C' },
    { id: 'p-med', severity: 'medium', title: 'D' },
    { id: 'p-high', severity: 'high', title: 'A' },
  ])
  assert.deepEqual(sorted.map(p => p.id), ['p-crit', 'p-high', 'p-med', 'p-low'])
})

test('assertRetroTargetPathAllowed enforces workspace boundaries, rejects global config & silent git hooks', () => {
  // Allowed standard targets
  assert.equal(assertRetroTargetPathAllowed('AGENTS.md', 'agents', { isGitRepo: true }).ok, true)
  assert.equal(assertRetroTargetPathAllowed('CODING_STANDARDS.md', 'coding-standards', { isGitRepo: false }).ok, true)
  assert.equal(assertRetroTargetPathAllowed('GLOSSARY.md', 'glossary', { isGitRepo: false }).ok, true)
  assert.equal(assertRetroTargetPathAllowed('.phytory/wiki/guardrails.md', 'wiki', { isGitRepo: false }).ok, true)
  assert.equal(assertRetroTargetPathAllowed('.dsh/skills/retro/SKILL.md', 'skill', { isGitRepo: true }).ok, true)
  assert.equal(assertRetroTargetPathAllowed('.phytory/checks/no-todo-placeholder.json', 'check', { isGitRepo: false }).ok, true)

  // Global config and path traversal are unconditionally forbidden
  const globalCases = [
    ['~/.gitconfig', 'git-hook'],
    ['/etc/gitconfig', 'git-hook'],
    ['/Users/example/.dsh/config.json', 'agents'],
    ['../outside.md', 'agents'],
    ['.phytory/work/specs/demo/spec.md', 'agents'],
  ]
  for (const [targetPath, kind] of globalCases) {
    const res = assertRetroTargetPathAllowed(targetPath, kind, {
      isGitRepo: true,
      secondaryConfirmed: true,
    })
    assert.equal(res.ok, false, `Expected ${targetPath} to be rejected`)
  }

  // .git/hooks/ and CI configs require BOTH isGitRepo AND explicit secondaryConfirmed
  assert.equal(
    isSecondaryConfirmationRequired({ kind: 'git-hook', targetPath: '.git/hooks/pre-commit' }),
    true,
  )
  assert.equal(
    isSecondaryConfirmationRequired({ kind: 'ci-config', targetPath: '.github/workflows/check.yml' }),
    true,
  )
  assert.equal(
    isSecondaryConfirmationRequired({ kind: 'check', targetPath: '.phytory/checks/guard.json' }),
    false,
  )

  const silentHook = assertRetroTargetPathAllowed('.git/hooks/pre-commit', 'git-hook', {
    isGitRepo: true,
    secondaryConfirmed: false,
  })
  assert.equal(silentHook.ok, false)
  assert.equal(silentHook.code, 'RETRO_SECONDARY_CONFIRM_REQUIRED')

  const nonGitHook = assertRetroTargetPathAllowed('.git/hooks/pre-commit', 'git-hook', {
    isGitRepo: false,
    secondaryConfirmed: true,
  })
  assert.equal(nonGitHook.ok, false)
  assert.equal(nonGitHook.code, 'RETRO_GIT_REPO_REQUIRED')

  const explicitGitHook = assertRetroTargetPathAllowed('.git/hooks/pre-commit', 'git-hook', {
    isGitRepo: true,
    secondaryConfirmed: true,
  })
  assert.equal(explicitGitHook.ok, true)

  const explicitCi = assertRetroTargetPathAllowed('.github/workflows/phytory-checks.yml', 'ci-config', {
    isGitRepo: true,
    secondaryConfirmed: true,
  })
  assert.equal(explicitCi.ok, true)
})

test('analyzeRetroSources redacts secrets/paths, prefers deterministic guardrails, detects no-op rules, and leaves all proposals unchecked', () => {
  const result = analyzeRetroSources({
    slug: 'sprint-check',
    title: '阶段复盘',
    workspacePath: '/Users/example/work/demo-repo',
    isGitRepo: true,
    logs: [
      'Failed test: Authorization: Bearer sk-live-secret998877665544332211 at /Users/example/work/demo-repo/src/a.ts',
      'Artifact output contained MOCK_PLACEHOLDER in results/summary.csv',
    ],
    workspaceFiles: {
      'AGENTS.md': '# Agents\n\n- 请尽量注意代码质量，不要犯错。\n- Always run make check before push.\n',
      'CODING_STANDARDS.md': '# Coding Standards\n\n- Keep modules modular.\n',
    },
    existingChecks: [],
  })

  assert.equal(result.freshReadOnly, true)
  assert.ok(result.redaction.redactedCount >= 2)
  assert.doesNotMatch(JSON.stringify(result), /sk-live-secret998877665544332211/)
  assert.doesNotMatch(JSON.stringify(result), /\/Users\/example\/work\/demo-repo/)

  // Should produce a deterministic guardrail for MOCK_PLACEHOLDER in .phytory/checks/
  const guardrail = result.proposals.find(p => p.targetKind === 'check')
  assert.ok(guardrail, 'Expected a deterministic guardrail proposal under .phytory/checks/')
  assert.match(guardrail.targetPath, /^\.phytory\/checks\/.+\.json$/)
  assert.equal(guardrail.checked, false)
  assert.equal(guardrail.requiresSecondaryConfirmation, false)

  // Should propose pruning no-op rule in AGENTS.md
  const cleanup = result.proposals.find(p => p.kind === 'rule-cleanup' && p.targetPath === 'AGENTS.md')
  assert.ok(cleanup, 'Expected a no-op rule cleanup proposal for AGENTS.md')
  assert.equal(cleanup.checked, false)
  assert.ok(cleanup.diff.lines.some(line => line.kind === 'removed' && line.text.includes('不要犯错')))

  // Proposals are sorted by severity and none are pre-checked
  for (const p of result.proposals) {
    assert.equal(p.checked, false)
    assert.equal(p.secondaryConfirmed, false)
  }

  // Round-trip artifact markdown serialization
  const md = buildRetroArtifactMarkdown(result)
  assert.match(md, /schema_version:\s*phytory-retro\/1/)
  assert.match(md, /fresh_readonly:\s*true/)
  const parsed = parseRetroArtifactMarkdown(md)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.report.slug, result.slug)
  assert.equal(parsed.report.proposals.length, result.proposals.length)
})
