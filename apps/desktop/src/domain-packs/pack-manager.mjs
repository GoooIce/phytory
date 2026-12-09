/**
 * Disk persistence for domain packs: immutable versioned extraction under
 * packages/<packId>/versions/<semver>/, N-1 retention in state.json,
 * independent dataset bindings in bindings.json, and safe isolated panel reads.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  CONFINED_MEDIA_MAX_BYTES,
  PANEL_MIME_TYPES,
} from '../../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import { readConfinedRootAsset } from '../../../../packages/workbench-protocols/src/confined-asset-fs.mjs';
import { DOMAIN_INDEX_MAX_BYTES } from '../../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { parseMarkdownFrontmatter } from '../../../../packages/workbench-protocols/src/frontmatter.mjs';
import {
  SYMLINK_POLICIES,
  assertNoSymlinkFileTarget,
  atomicWriteJsonFile,
  readConfinedFile,
  resolveConfinedPath,
} from '../../../../packages/workbench-protocols/src/hardened-local-fs.mjs';
import {
  PACK_ID_RE,
  parseIntegrityManifest,
  sha256Hex,
  validateManifestAndIndexes,
} from './manifest-validator.mjs';
import { validateArchiveEntryPath } from './zip-archive.mjs';

function sha256FileStream(filePath) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (err) => rejectHash(err));
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

const STATE_SCHEMA_VERSION = 1;

export { PANEL_MIME_TYPES, readConfinedRootAsset };

export class PackManagerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PackManagerError';
    this.code = code;
  }
}

async function readJsonSafe(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  try {
    const checked = await assertNoSymlinkFileTarget(filePath);
    const parsed = JSON.parse(await readFile(checked.targetPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
    return fallback;
  } catch (err) {
    if (err instanceof PackManagerError) throw err;
    if (err?.name === 'HardenedLocalFsError') {
      throw new PackManagerError('ERR_UNSAFE_STATE_FILE', `Refusing symlink state file: ${filePath}`);
    }
    return fallback;
  }
}

export function getPackVersionDir(packagesDir, packId, version) {
  return join(resolve(packagesDir), packId, 'versions', version);
}

export async function loadPacksState(packagesDir) {
  const stateFile = join(resolve(packagesDir), 'state.json');
  const raw = await readJsonSafe(stateFile, null);
  if (!raw || !raw.packs || typeof raw.packs !== 'object') {
    return { schemaVersion: STATE_SCHEMA_VERSION, packs: {} };
  }
  return {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : STATE_SCHEMA_VERSION,
    packs: raw.packs,
  };
}

export async function savePacksState(packagesDir, state) {
  const stateFile = join(resolve(packagesDir), 'state.json');
  await atomicWriteJsonFile({
    filePath: stateFile,
    value: {
      schemaVersion: STATE_SCHEMA_VERSION,
      packs: state.packs || {},
    },
    mode: 0o600,
    dirMode: 0o700,
  });
}

export async function loadPackBindings(packagesDir) {
  const bindingsFile = join(resolve(packagesDir), 'bindings.json');
  const raw = await readJsonSafe(bindingsFile, null);
  if (!raw || !raw.bindings || typeof raw.bindings !== 'object') {
    return { schemaVersion: STATE_SCHEMA_VERSION, bindings: {} };
  }
  return {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : STATE_SCHEMA_VERSION,
    bindings: raw.bindings,
  };
}

export async function savePackBindings(packagesDir, bindingsState) {
  const bindingsFile = join(resolve(packagesDir), 'bindings.json');
  await atomicWriteJsonFile({
    filePath: bindingsFile,
    value: {
      schemaVersion: STATE_SCHEMA_VERSION,
      bindings: bindingsState.bindings || {},
    },
    mode: 0o600,
    dirMode: 0o700,
  });
}

async function readVerifiedPackFileBuffer(versionDir, realVersionDir, relPath, integrityMap, { maxBytes = null } = {}) {
  const cleanRel = validateArchiveEntryPath(relPath, { allowDirectory: false }).path;
  const fullPath = resolve(versionDir, cleanRel);
  if (!fullPath.startsWith(versionDir + sep)) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack file escapes version root: ${cleanRel}`);
  }
  const confined = await readConfinedFile({
    rootDir: realVersionDir,
    relativePath: cleanRel,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    allowLeadingSlash: true,
  });
  if (confined.status === 404) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack file missing on disk: ${cleanRel}`);
  }
  if (!confined.ok) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack file is unsafe or not a regular file: ${cleanRel}`);
  }
  const buf = confined.body;
  if (maxBytes !== null && buf.length > maxBytes) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack file exceeds max bytes (${maxBytes}): ${cleanRel}`);
  }
  if (integrityMap) {
    const expected = integrityMap.get(cleanRel);
    if (!expected) {
      throw new PackManagerError('ERR_INTEGRITY_UNLISTED_FILE', `Pack file missing from integrity.sha256: ${cleanRel}`);
    }
    const actual = sha256Hex(buf);
    if (actual !== expected) {
      throw new PackManagerError('ERR_INTEGRITY_MISMATCH', `SHA-256 mismatch on disk for ${cleanRel}`);
    }
  }
  return { cleanRel, buf };
}

/**
 * Sole verified installed-pack loader: loads an installed pack's manifest,
 * lightweight indexes (`skillsIndex`, `quickTasksIndex`), and validated runtime
 * descriptors, checking `integrity.sha256` digests on disk whenever present so
 * tampered installed files fail closed across boot and lifecycle mutations.
 */
export async function readInstalledPackMetadata(packagesDir, packId, version) {
  const versionDir = getPackVersionDir(packagesDir, packId, version);
  const versionLst = await lstat(versionDir);
  if (versionLst.isSymbolicLink() || !versionLst.isDirectory()) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack version dir is not a directory: ${versionDir}`);
  }
  const realVersionDir = await realpath(versionDir);

  let integrityMap = null;
  const integrityPath = join(versionDir, 'integrity.sha256');
  if (existsSync(integrityPath)) {
    const confinedIntegrity = await readConfinedFile({
      rootDir: realVersionDir,
      relativePath: 'integrity.sha256',
      symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    });
    if (!confinedIntegrity.ok) {
      throw new PackManagerError('ERR_INTEGRITY_INVALID', `integrity.sha256 is unsafe or not a regular file: ${integrityPath}`);
    }
    integrityMap = parseIntegrityManifest(confinedIntegrity.body.toString('utf8'));
  }

  const { buf: manifestBuf } = await readVerifiedPackFileBuffer(
    versionDir,
    realVersionDir,
    'manifest.json',
    integrityMap,
  );
  const rawManifest = JSON.parse(manifestBuf.toString('utf8'));

  let rawSkillsIndex;
  if (typeof rawManifest?.skillsIndex === 'string' && rawManifest.skillsIndex.trim()) {
    const { buf } = await readVerifiedPackFileBuffer(
      versionDir,
      realVersionDir,
      rawManifest.skillsIndex.trim(),
      integrityMap,
      { maxBytes: DOMAIN_INDEX_MAX_BYTES },
    );
    rawSkillsIndex = JSON.parse(buf.toString('utf8'));
  }

  let rawQuickTasksIndex;
  if (typeof rawManifest?.quickTasksIndex === 'string' && rawManifest.quickTasksIndex.trim()) {
    const { buf } = await readVerifiedPackFileBuffer(
      versionDir,
      realVersionDir,
      rawManifest.quickTasksIndex.trim(),
      integrityMap,
      { maxBytes: DOMAIN_INDEX_MAX_BYTES },
    );
    rawQuickTasksIndex = JSON.parse(buf.toString('utf8'));
  }

  const validated = validateManifestAndIndexes(rawManifest, null, {
    rawSkillsIndex,
    rawQuickTasksIndex,
  });

  if (Array.isArray(validated.resolvedMcpServers)) {
    for (const srv of validated.resolvedMcpServers) {
      if (srv.transport === 'stdio' && srv.entry) {
        await readVerifiedPackFileBuffer(
          versionDir,
          realVersionDir,
          srv.entry,
          integrityMap,
        );
      }
    }
  }

  if (integrityMap) {
    const declaredEntries = [
      validated.manifest.dshPlugin?.entry,
      validated.manifest.sidecar?.entry,
      validated.manifest.workbenchExtensions?.extensionModule,
    ];
    for (const relEntry of declaredEntries) {
      if (typeof relEntry === 'string' && relEntry.trim()) {
        await readVerifiedPackFileBuffer(
          versionDir,
          realVersionDir,
          relEntry.trim(),
          integrityMap,
        );
      }
    }
  }

  return {
    manifest: validated.manifest,
    resolvedSkills: validated.resolvedSkills,
    resolvedQuickTasks: validated.resolvedQuickTasks,
    resolvedMcpServers: validated.resolvedMcpServers,
    resolvedOptionalCredentials: validated.resolvedOptionalCredentials,
    resolvedReportPresets: validated.resolvedReportPresets,
    resolvedStageActions: validated.resolvedStageActions,
    resolvedStageViews: validated.resolvedStageViews,
    resolvedWorkflowHooks: validated.resolvedWorkflowHooks,
    warnings: validated.warnings,
    versionDir: realVersionDir,
  };
}

/**
 * Atomically extract verified archive entries into packages/<packId>/versions/<semver>/
 * and retain only activeVersion + previousVersion (N-1).
 */
export async function installVerifiedPack({
  packagesDir,
  entries,
  manifest,
  previousVersionToKeep = null,
}) {
  const packId = manifest.packId;
  const version = manifest.version;
  if (!PACK_ID_RE.test(packId)) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Invalid packId: ${packId}`);
  }

  const versionsRoot = join(resolve(packagesDir), packId, 'versions');
  await mkdir(versionsRoot, { recursive: true, mode: 0o700 });

  const stagingDir = join(versionsRoot, `.staging-${randomUUID()}`);
  const targetDir = join(versionsRoot, version);
  const backupOldDir = join(versionsRoot, `.backup-${randomUUID()}`);

  try {
    await mkdir(stagingDir, { recursive: true, mode: 0o700 });
    for (const entry of entries) {
      const cleanRel = validateArchiveEntryPath(entry.path, { allowDirectory: false }).path;
      const dest = resolve(stagingDir, cleanRel);
      if (!dest.startsWith(stagingDir + sep)) {
        throw new PackManagerError('ERR_ZIP_TRAVERSAL', `Staging path escaped root: ${cleanRel}`);
      }
      await mkdir(resolve(dest, '..'), { recursive: true, mode: 0o755 });
      await writeFile(dest, entry.content, { mode: entry.mode || 0o644 });
    }

    if (existsSync(targetDir)) {
      await rename(targetDir, backupOldDir);
    }
    await rename(stagingDir, targetDir);
    if (existsSync(backupOldDir)) {
      await rm(backupOldDir, { recursive: true, force: true });
    }
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    if (!existsSync(targetDir) && existsSync(backupOldDir)) {
      await rename(backupOldDir, targetDir).catch(() => {});
    }
    throw err;
  }

  // Prune versions older than [activeVersion, N-1]
  const keepSet = new Set([version]);
  if (typeof previousVersionToKeep === 'string' && previousVersionToKeep) {
    keepSet.add(previousVersionToKeep);
  }
  const installed = await readdir(versionsRoot, { withFileTypes: true });
  for (const dirEnt of installed) {
    if (!dirEnt.isDirectory()) continue;
    if (dirEnt.name.startsWith('.')) continue;
    if (!keepSet.has(dirEnt.name)) {
      await rm(join(versionsRoot, dirEnt.name), { recursive: true, force: true }).catch(() => {});
    }
  }

  return targetDir;
}

export async function assertSafeDatasetDirectory(directoryPath) {
  if (typeof directoryPath !== 'string' || !directoryPath.trim()) {
    throw new PackManagerError('ERR_DATASET_INVALID_PATH', 'Dataset directory path must be non-empty');
  }
  if (directoryPath.includes('\0')) {
    throw new PackManagerError('ERR_DATASET_INVALID_PATH', 'Dataset directory path contains NUL byte');
  }
  const trimmed = directoryPath.trim();
  if (!isAbsolute(trimmed)) {
    throw new PackManagerError('ERR_DATASET_INVALID_PATH', `Dataset directory must be absolute: ${trimmed}`);
  }
  const resolved = resolve(trimmed);
  let lst;
  try {
    lst = await lstat(resolved);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new PackManagerError('ERR_DATASET_DIR_NOT_FOUND', `Dataset directory does not exist: ${resolved}`);
    }
    throw err;
  }
  if (lst.isSymbolicLink()) {
    throw new PackManagerError('ERR_DATASET_INVALID_PATH', `Dataset directory must not be a symlink: ${resolved}`);
  }
  if (!lst.isDirectory()) {
    throw new PackManagerError('ERR_DATASET_INVALID_PATH', `Dataset path is not a directory: ${resolved}`);
  }
  return resolved;
}

async function resolveConfinedDatasetFile(dirRoot, realDirRoot, rawRelPath, label, { disallowJson = false, reqId = 'unknown' } = {}) {
  let clean;
  try {
    clean = validateArchiveEntryPath(String(rawRelPath), { allowDirectory: false }).path;
  } catch (err) {
    return { ok: false, status: 'data_mismatch', reason: err.message };
  }
  if (disallowJson && clean.toLowerCase().endsWith('.json')) {
    return {
      ok: false,
      status: 'data_mismatch',
      reason: `Dataset "${reqId}" versionFile must be a Markdown file with YAML frontmatter; .json is not supported (${clean})`,
    };
  }
  const target = resolve(dirRoot, clean);
  if (!target.startsWith(dirRoot + sep)) {
    return { ok: false, status: 'data_mismatch', reason: `${label} escapes dataset root: ${clean}` };
  }
  let confined;
  try {
    confined = await resolveConfinedPath({
      rootDir: realDirRoot,
      relativePath: clean,
      symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      expect: 'file',
      allowLeadingSlash: true,
    });
  } catch {
    return { ok: false, status: 'data_missing', reason: `Missing ${label.toLowerCase()}: ${clean}` };
  }
  if (confined.status === 404) {
    return { ok: false, status: 'data_missing', reason: `Missing ${label.toLowerCase()}: ${clean}` };
  }
  if (!confined.ok) {
    if (confined.reason === 'escape') {
      return { ok: false, status: 'data_mismatch', reason: `${label} escapes dataset root: ${clean}` };
    }
    return { ok: false, status: 'data_missing', reason: `${label} invalid: ${clean}` };
  }
  return { ok: true, clean, target: confined.targetReal };
}

export async function validateDatasetRequirement(requirement, binding) {
  const reqId = requirement?.id || 'unknown';
  if (!binding || typeof binding.directoryPath !== 'string' || !binding.directoryPath.trim()) {
    return { ok: false, status: 'data_missing', reason: `Dataset requirement "${reqId}" is not bound` };
  }

  let dirRoot;
  let realDirRoot;
  try {
    dirRoot = await assertSafeDatasetDirectory(binding.directoryPath);
    realDirRoot = await realpath(dirRoot);
  } catch (err) {
    return { ok: false, status: 'data_missing', reason: err.message };
  }

  if (Array.isArray(requirement.requiredFiles)) {
    for (const relFile of requirement.requiredFiles) {
      const checked = await resolveConfinedDatasetFile(dirRoot, realDirRoot, relFile, 'Required dataset file');
      if (!checked.ok) return checked;
    }
  }

  let extractedSchemaVersion = null;
  const hasExpectedSchema =
    requirement.expectedSchemaVersion !== undefined && requirement.expectedSchemaVersion !== null;
  const hasExplicitVersionFile =
    typeof requirement.versionFile === 'string' && requirement.versionFile.trim().length > 0;

  if (hasExpectedSchema || hasExplicitVersionFile) {
    const versionFile = hasExplicitVersionFile ? requirement.versionFile.trim() : 'knowledge/index.md';
    const checkedVer = await resolveConfinedDatasetFile(dirRoot, realDirRoot, versionFile, 'Dataset version file', {
      disallowJson: true,
      reqId,
    });
    if (!checkedVer.ok) return checkedVer;
    const { clean: cleanVerFile, target: verPath } = checkedVer;
    try {
      const rawMarkdown = await readFile(verPath, 'utf8');
      const parsed = parseMarkdownFrontmatter(rawMarkdown);
      if (!parsed.ok) {
        return {
          ok: false,
          status: 'data_mismatch',
          reason: `Invalid YAML frontmatter in ${cleanVerFile} (line ${parsed.error?.line ?? 1}): ${parsed.error?.message || 'parse error'}`,
        };
      }
      const rawFound = parsed.frontmatter?.schemaVersion;
      if (rawFound !== undefined && rawFound !== null) {
        if (
          typeof rawFound !== 'string' &&
          !(typeof rawFound === 'number' && Number.isFinite(rawFound))
        ) {
          return {
            ok: false,
            status: 'data_mismatch',
            reason: `Dataset "${reqId}" schemaVersion must be a top-level scalar in ${cleanVerFile}`,
          };
        }
        const foundStr = typeof rawFound === 'string' ? rawFound : String(rawFound);
        if (!foundStr.trim()) {
          return {
            ok: false,
            status: 'data_mismatch',
            reason: `Dataset "${reqId}" schemaVersion is empty in ${cleanVerFile}`,
          };
        }
        extractedSchemaVersion = foundStr;
      }
      if (hasExpectedSchema) {
        const expectedStr = String(requirement.expectedSchemaVersion);
        if (extractedSchemaVersion === null || extractedSchemaVersion !== expectedStr) {
          return {
            ok: false,
            status: 'data_mismatch',
            reason: `Dataset "${reqId}" schemaVersion mismatch: expected "${expectedStr}", got ${extractedSchemaVersion === null ? 'missing' : `"${extractedSchemaVersion}"`}`,
          };
        }
      }
    } catch {
      return {
        ok: false,
        status: 'data_mismatch',
        reason: `Unreadable dataset version file: ${cleanVerFile}`,
      };
    }
  }

  if (requirement.checksums && typeof requirement.checksums === 'object') {
    for (const [relFile, expectedSha] of Object.entries(requirement.checksums)) {
      const checked = await resolveConfinedDatasetFile(dirRoot, realDirRoot, relFile, 'Checksum file');
      if (!checked.ok) return checked;
      const actual = await sha256FileStream(checked.target);
      if (actual !== String(expectedSha).toLowerCase()) {
        return { ok: false, status: 'data_mismatch', reason: `Dataset checksum mismatch for ${checked.clean}` };
      }
    }
  }

  return {
    ok: true,
    status: 'ok',
    resolvedPath: realDirRoot,
    schemaVersion: extractedSchemaVersion,
  };
}

export async function resolveSafePackAsset({ versionDir, panelSubdir = 'panel', relPath }) {
  if (typeof relPath !== 'string' || !relPath.trim()) return null;
  let cleanRel;
  try {
    cleanRel = validateArchiveEntryPath(relPath.trim(), { allowDirectory: false }).path;
  } catch {
    return null;
  }
  const segments = cleanRel.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg.startsWith('.'))) return null;
  const ext = extname(segments[segments.length - 1]).toLowerCase();
  if (!Object.hasOwn(PANEL_MIME_TYPES, ext)) return null;

  const panelRoot = resolve(versionDir, panelSubdir);
  if (!existsSync(panelRoot)) return null;

  const asset = await readConfinedRootAsset({
    rootDir: panelRoot,
    segments,
    mimeType: PANEL_MIME_TYPES[ext],
    maxBytes: CONFINED_MEDIA_MAX_BYTES,
    headOnly: false,
  });
  if (!asset.ok) return null;
  return { body: asset.body, mimeType: asset.mimeType };
}
