#!/usr/bin/env node
/**
 * Build `fixtures/smoke-fixture-pack.phytorypack` from `fixtures/smoke-fixture-pack/`
 * via the canonical MIT Base Domain Pack SDK (`packages/domain-pack-sdk`).
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateAndVerifyPackEntries } from '../apps/desktop/src/domain-packs/manifest-validator.mjs';
import { parseZipArchive } from '../apps/desktop/src/domain-packs/zip-archive.mjs';
import { packageExistingPackDirectory } from '../packages/domain-pack-sdk/src/packager.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack');
const OUTPUT_PATH = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');

export async function buildSmokePack({
  sourceDir = SOURCE_DIR,
  outputPath = OUTPUT_PATH,
  strictBudget = false,
} = {}) {
  const built = await packageExistingPackDirectory({
    sourceDir,
    outputPath,
    includeSdkMcpRuntime: true,
    strictBudget,
  });
  validateAndVerifyPackEntries(parseZipArchive(built.archiveBuffer));
  return built;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const strictBudget = process.argv.slice(2).includes('--strict-budget');
  const built = await buildSmokePack({ strictBudget });
  console.log(
    `Built ${built.archivePath} (${built.archiveBytes} bytes, ${built.entryCount - 1} files, sha256=${built.archiveSha256.slice(0, 16)}...)`,
  );
}
