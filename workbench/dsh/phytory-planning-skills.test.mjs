import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SKILLS_ROOT = join(REPO_ROOT, '.dsh', 'skills')
const MAX_SKILL_BYTES = 5120
const MAX_DESCRIPTION_CHARS = 500

const EXPECTED_SKILLS = [
  { name: 'grill-with-docs', userOnly: true, mustMention: ['GLOSSARY.md', 'docs/adr/', 'apply_domain_doc_update'] },
  { name: 'grilling', userOnly: false, mustMention: ['ask_user_question', '前沿'] },
  { name: 'domain-modeling', userOnly: false, mustMention: ['GLOSSARY.md', '_Avoid_', 'superseded'] },
  { name: 'wayfinder', userOnly: true, mustMention: ['map.md', 'Decisions so far', 'Not yet specified', 'claimed_by'] },
  { name: 'prototype', userOnly: false, mustMention: ['Fresh', '原型'] },
  { name: 'research', userOnly: false, mustMention: ['research/', '子代理'] },
]

test('Ticket #39 planning skills exist in .dsh/skills/ with valid metadata, oil-tone bilingual descriptions, and strict boundaries', () => {
  for (const spec of EXPECTED_SKILLS) {
    const filePath = join(SKILLS_ROOT, spec.name, 'SKILL.md')
    assert.equal(existsSync(filePath), true, `Missing skill file: ${filePath}`)
    const sizeBytes = statSync(filePath).size
    assert.ok(sizeBytes < MAX_SKILL_BYTES, `${spec.name} SKILL.md is ${sizeBytes} bytes (limit ${MAX_SKILL_BYTES})`)

    const raw = readFileSync(filePath, 'utf8')
    const parsed = parseMarkdownFrontmatter(raw)
    assert.equal(parsed.ok, true, `${spec.name} frontmatter parse failed`)
    const fm = parsed.frontmatter

    assert.equal(fm.name, spec.name)
    assert.equal(typeof fm.description, 'string')
    assert.ok(fm.description.length > 10 && fm.description.length <= MAX_DESCRIPTION_CHARS)
    assert.match(fm.description, /[\u4e00-\u9fff]/, `${spec.name} description should include Chinese`)
    assert.match(fm.description, /[A-Za-z]/, `${spec.name} description should include English keywords`)

    if (spec.userOnly) {
      assert.equal(fm['disable-model-invocation'], true, `${spec.name} must be user-only (disable-model-invocation: true)`)
    } else {
      assert.notEqual(fm['disable-model-invocation'], true, `${spec.name} must be composable`)
    }

    for (const phrase of spec.mustMention) {
      assert.ok(parsed.body.includes(phrase), `${spec.name} SKILL.md must document "${phrase}"`)
    }

    // Ledger isolation & retired terminology guard
    assert.doesNotMatch(raw, /\/ask-hl\b/i)
    assert.doesNotMatch(raw, /propose_canvas_drafts/i)
  }
})
