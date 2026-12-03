#!/usr/bin/env node
/**
 * Build `fixtures/smoke-fixture-pack.phytorypack` from `fixtures/smoke-fixture-pack/`
 * with deterministic central-directory ZIP layout and `integrity.sha256`.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildIntegrityManifest,
  validateAndVerifyPackEntries,
} from '../apps/desktop/src/domain-packs/manifest-validator.mjs';
import { createZipArchive } from '../apps/desktop/src/domain-packs/zip-archive.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack');
const OUTPUT_PATH = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');

function collectPackFiles(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    if (name === 'integrity.sha256' || name.startsWith('.')) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectPackFiles(full, out);
    } else if (st.isFile()) {
      const rel = relative(SOURCE_DIR, full).split('\\').join('/');
      const mode = (st.mode & 0o111) !== 0 ? 0o755 : 0o644;
      out.push({ path: rel, content: readFileSync(full), mode });
    }
  }
  return out;
}

const files = collectPackFiles(SOURCE_DIR);
const integrityText = buildIntegrityManifest(files);
const entries = [
  ...files,
  { path: 'integrity.sha256', content: Buffer.from(integrityText, 'utf8'), mode: 0o644 },
];

// Self-verify before writing output archive
validateAndVerifyPackEntries(entries);
const archiveBuffer = createZipArchive(entries);
writeFileSync(OUTPUT_PATH, archiveBuffer);
console.log(`Built ${OUTPUT_PATH} (${archiveBuffer.length} bytes, ${files.length} files)`);
