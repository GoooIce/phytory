import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BASE_RESERVED_SYMBOLS as MIT_BASE_RESERVED_SYMBOLS,
} from '../../../apps/desktop/src/domain-packs/manifest-validator.mjs';
import {
  getReservedSkillNameReason as mitBaseReservedSkillReason,
} from '../../workbench-protocols/src/domain-mode-contract.mjs';
import {
  parseMarkdownFrontmatter as mitBaseParseFrontmatter,
} from '../../workbench-protocols/src/frontmatter.mjs';
import {
  BASE_PHYTORY_SLASH_COMMANDS,
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
} from '../../workbench-protocols/src/phytory-skills-catalog.mjs';

import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from '../src/frontmatter.mjs';
import * as reservedSymbolsMod from '../src/reserved-symbols.mjs';
import {
  BASE_RESERVED_SYMBOLS,
  RESERVED_BASE_SKILLS,
  detectBaseSymbolCollisions,
  getReservedSkillNameReason,
  isReservedBaseSkillName,
} from '../src/reserved-symbols.mjs';
import {
  MAX_NON_ZIP64_ENTRIES,
  MAX_SINGLE_ENTRY_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  ZipWriterError,
  buildIntegrityManifest,
  createDeterministicZip,
  parseZipArchive,
  sha256Hex,
  validateArchiveEntryPath,
} from '../src/zip-writer.mjs';

describe('Domain Pack SDK: frontmatter parity', () => {
  it('reuses MIT Base canonical frontmatter parser without drift', () => {
    assert.equal(parseMarkdownFrontmatter, mitBaseParseFrontmatter);
    const md = serializeMarkdownFrontmatter(
      { name: 'sample-skill', description: 'Neutral skill', 'disable-model-invocation': false },
      '# Sample\n',
    );
    const parsed = parseMarkdownFrontmatter(md);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.frontmatter.name, 'sample-skill');
    assert.equal(parsed.frontmatter['disable-model-invocation'], false);
    assert.match(parsed.body, /# Sample/);
  });
});

describe('Domain Pack SDK: deterministic zip-writer & caps', () => {
  it('writes byte-identical sorted ZIP archives with UTF-8 0x0800 flags and integrity.sha256', () => {
    const entriesA = [
      { path: 'skills/beta/说明.md', content: Buffer.from('你好\n', 'utf8'), mode: 0o644 },
      { path: 'manifest.json', content: Buffer.from('{"packId":"demo"}\n', 'utf8'), mode: 0o644 },
    ];
    const entriesB = [entriesA[1], entriesA[0]];

    const integrity = buildIntegrityManifest(entriesA);
    assert.equal(
      integrity,
      `${sha256Hex(entriesA[1].content)}  manifest.json\n${sha256Hex(entriesA[0].content)}  skills/beta/说明.md\n`,
    );

    const withIntegrityA = [...entriesA, { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') }];
    const withIntegrityB = [...entriesB, { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') }];

    const zip1 = createDeterministicZip(withIntegrityA);
    const zip2 = createDeterministicZip(withIntegrityB);
    assert.deepEqual(zip1, zip2);

    const parsed = parseZipArchive(zip1);
    assert.deepEqual(
      parsed.map((e) => e.path),
      ['integrity.sha256', 'manifest.json', 'skills/beta/说明.md'],
    );
    assert.equal(parsed[2].content.toString('utf8'), '你好\n');
  });

  it('rejects unsafe paths, traversal, native binaries, duplicates, size caps, and >= 0xffff entry counts', () => {
    assert.throws(
      () => validateArchiveEntryPath('../escape.txt'),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_ZIP_TRAVERSAL',
    );
    assert.throws(
      () => validateArchiveEntryPath('dir/'),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_ZIP_UNSAFE_PATH',
    );
    assert.throws(
      () => validateArchiveEntryPath('a\\b.txt'),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_ZIP_UNSAFE_PATH',
    );
    assert.throws(
      () => validateArchiveEntryPath('bin/native.dylib'),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_NATIVE_BINARY',
    );
    assert.throws(
      () =>
        createDeterministicZip([
          { path: 'dup.txt', content: 'a' },
          { path: 'dup.txt', content: 'b' },
        ]),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_ZIP_DUPLICATE_ENTRY',
    );

    assert.equal(MAX_SINGLE_ENTRY_BYTES, 64 * 1024 * 1024);
    assert.equal(MAX_TOTAL_UNCOMPRESSED_BYTES, 256 * 1024 * 1024);
    assert.equal(MAX_NON_ZIP64_ENTRIES, 0xfffe);

    assert.throws(
      () => createDeterministicZip([{ path: 'big.bin', content: Buffer.alloc(16) }], { maxEntryBytes: 8 }),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_ZIP_TOO_LARGE',
    );
    assert.throws(
      () =>
        createDeterministicZip(
          [
            { path: 'a.bin', content: Buffer.alloc(6) },
            { path: 'b.bin', content: Buffer.alloc(6) },
          ],
          { maxTotalBytes: 10 },
        ),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_ZIP_TOO_LARGE',
    );

    const tooMany = Array.from({ length: 5 }, (_, idx) => ({ path: `f-${idx}.txt`, content: 'x' }));
    assert.throws(
      () => createDeterministicZip(tooMany, { maxEntries: 4 }),
      (err) => err instanceof ZipWriterError && err.code === 'ERR_ZIP_TOO_MANY_ENTRIES',
    );
  });
});

describe('Domain Pack SDK: reserved-symbols exact parity with MIT Base', () => {
  it('matches MIT Base BASE_RESERVED_SYMBOLS, retired/excluded skills, and ask-* with zero companion-skill overrides', () => {
    assert.deepEqual(BASE_RESERVED_SYMBOLS, MIT_BASE_RESERVED_SYMBOLS);
    assert.equal('RESERVED_COMPANION_SKILLS' in reservedSymbolsMod, false);

    for (const sym of [...BASE_PHYTORY_SLASH_COMMANDS, ...RETIRED_SKILL_NAMES, ...EXCLUDED_UPSTREAM_MISC_SKILLS]) {
      assert.equal(isReservedBaseSkillName(sym), true, `Expected ${sym} to be reserved`);
      assert.ok(RESERVED_BASE_SKILLS.has(sym), `RESERVED_BASE_SKILLS must include ${sym}`);
      assert.notEqual(mitBaseReservedSkillReason(sym), null);
      assert.notEqual(getReservedSkillNameReason(sym), null);
    }

    // ADR-0021: `forma` is now in MIT Base's authoritative catalog, so SDK reserves it automatically via Base seam
    assert.equal(isReservedBaseSkillName('forma'), true);
    assert.notEqual(mitBaseReservedSkillReason('forma'), null);
    assert.notEqual(getReservedSkillNameReason('forma'), null);
    assert.equal(isReservedBaseSkillName('ask-custom'), true);
    assert.equal(isReservedBaseSkillName('neutral-domain-skill'), false);
    assert.equal(getReservedSkillNameReason('neutral-domain-skill'), null);

    const collisionRes = detectBaseSymbolCollisions({
      manifest: {
        packId: 'sample-pack',
        domainMode: { presetId: 'standard' },
        dshPlugin: { tools: ['emit_stage_action'] },
        isolatedPanels: [{ id: 'canvas' }],
      },
      skills: [{ name: 'forma' }, { name: 'lit-review' }, { name: 'neutral-domain-skill' }],
    });
    assert.equal(collisionRes.ok, false);
    const kinds = new Set(collisionRes.collisions.map((c) => `${c.kind}:${c.symbol}`));
    assert.ok(kinds.has('preset:standard'));
    assert.ok(kinds.has('dsh_tool:emit_stage_action'));
    assert.ok(kinds.has('nav_slot:canvas'));
    assert.ok(kinds.has('slash_command:forma'));
    assert.ok(kinds.has('slash_command:lit-review'));
    assert.ok(!kinds.has('slash_command:neutral-domain-skill'));
  });
});
