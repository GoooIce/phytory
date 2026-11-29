import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILLS_ROOT = join(REPO_ROOT, '.dsh', 'skills');

const REQUIRED_REVIEW_DELIVERY_SKILLS = [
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

test('Brake 2 /code-review and Brake 3 /pr SKILL.md files exist, satisfy size/bilingual/isolation contracts', () => {
  for (const spec of REQUIRED_REVIEW_DELIVERY_SKILLS) {
    const filePath = join(SKILLS_ROOT, spec.name, 'SKILL.md');
    assert.equal(existsSync(filePath), true, `missing ${filePath}`);
    const bytes = statSync(filePath).size;
    assert.ok(bytes < 5120, `${spec.name} SKILL.md exceeds 5120 bytes (${bytes})`);

    const raw = readFileSync(filePath, 'utf8');
    const parsed = parseMarkdownFrontmatter(raw);
    assert.equal(parsed.ok, true, `${spec.name} SKILL.md frontmatter must parse cleanly`);
    assert.equal(parsed.frontmatter.name, spec.name);
    assert.equal(parsed.frontmatter['user-invocable'], true);

    const desc = String(parsed.frontmatter.description ?? '');
    assert.ok(desc.length > 0 && desc.length <= 500, `${spec.name} description length must be 1..500`);
    assert.match(desc, /[\u4e00-\u9fff]/, `${spec.name} description must contain Chinese`);
    assert.match(desc, /[A-Za-z]/, `${spec.name} description must contain English keywords`);

    for (const pattern of spec.mustContain) {
      assert.match(raw, pattern, `${spec.name} SKILL.md must document ${pattern}`);
    }

    assert.doesNotMatch(raw, /\/ask-hl|\bHL Skills\b/i, `${spec.name} must not mention retired HL terms`);
    assert.doesNotMatch(raw, /propose_canvas_drafts/i);
  }
});
