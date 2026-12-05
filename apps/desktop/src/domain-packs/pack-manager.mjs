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
  stat,
  writeFile,
} from 'node:fs/promises';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';
import { DOMAIN_INDEX_MAX_BYTES } from '../../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { parseMarkdownFrontmatter } from '../../../../packages/workbench-protocols/src/frontmatter.mjs';
import {
  PACK_ID_RE,
  parseIntegrityManifest,
  sha256Hex,
  validateManifestAndIndexes,
} from './manifest-validator.mjs';
import { atomicWriteJson } from '../fs-utils.mjs';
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

const PANEL_MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

export class PackManagerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PackManagerError';
    this.code = code;
  }
}

export { atomicWriteJson };

async function readJsonSafe(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  try {
    const lst = await lstat(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new PackManagerError('ERR_UNSAFE_STATE_FILE', `Refusing symlink state file: ${filePath}`);
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
    return fallback;
  } catch (err) {
    if (err instanceof PackManagerError) throw err;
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
  await atomicWriteJson(stateFile, {
    schemaVersion: STATE_SCHEMA_VERSION,
    packs: state.packs || {},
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
  await atomicWriteJson(bindingsFile, {
    schemaVersion: STATE_SCHEMA_VERSION,
    bindings: bindingsState.bindings || {},
  });
}

export async function readInstalledManifest(packagesDir, packId, version) {
  const versionDir = getPackVersionDir(packagesDir, packId, version);
  const manifestPath = join(versionDir, 'manifest.json');
  const lst = await lstat(manifestPath);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Manifest is not a regular file: ${manifestPath}`);
  }
  return JSON.parse(await readFile(manifestPath, 'utf8'));
}

async function readVerifiedPackFileBuffer(versionDir, realVersionDir, relPath, integrityMap, { maxBytes = null } = {}) {
  const cleanRel = validateArchiveEntryPath(relPath, { allowDirectory: false }).path;
  const fullPath = resolve(versionDir, cleanRel);
  if (!fullPath.startsWith(versionDir + sep)) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack file escapes version root: ${cleanRel}`);
  }
  const lst = await lstat(fullPath);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack file is not a regular file: ${cleanRel}`);
  }
  const realFull = await realpath(fullPath);
  if (!realFull.startsWith(realVersionDir + sep)) {
    throw new PackManagerError('ERR_MANIFEST_INVALID', `Pack file escapes version root: ${cleanRel}`);
  }
  const buf = await readFile(fullPath);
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
 * Load an installed pack's manifest plus verified lightweight indexes
 * (`skillsIndex`, `quickTasksIndex`), checking `integrity.sha256` digests on disk
 * when present so tampered index files fail closed at boot.
 */
export async function readInstalledPackMetadata(packagesDir, packId, version) {
  const versionDir = getPackVersionDir(packagesDir, packId, version);
  const realVersionDir = await realpath(versionDir);

  let integrityMap = null;
  const integrityPath = join(versionDir, 'integrity.sha256');
  if (existsSync(integrityPath)) {
    const lst = await lstat(integrityPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new PackManagerError('ERR_INTEGRITY_INVALID', `integrity.sha256 is not a regular file: ${integrityPath}`);
    }
    const realInt = await realpath(integrityPath);
    if (!realInt.startsWith(realVersionDir + sep)) {
      throw new PackManagerError('ERR_INTEGRITY_INVALID', 'integrity.sha256 escapes version root');
    }
    integrityMap = parseIntegrityManifest(await readFile(integrityPath, 'utf8'));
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

  return {
    manifest: validated.manifest,
    resolvedSkills: validated.resolvedSkills,
    resolvedQuickTasks: validated.resolvedQuickTasks,
    resolvedMcpServers: validated.resolvedMcpServers,
    resolvedOptionalCredentials: validated.resolvedOptionalCredentials,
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
      let clean;
      try {
        clean = validateArchiveEntryPath(String(relFile), { allowDirectory: false }).path;
      } catch (err) {
        return { ok: false, status: 'data_mismatch', reason: err.message };
      }
      const target = resolve(dirRoot, clean);
      if (!target.startsWith(dirRoot + sep)) {
        return { ok: false, status: 'data_mismatch', reason: `Required file escapes dataset root: ${relFile}` };
      }
      try {
        const st = await lstat(target);
        if (st.isSymbolicLink() || !st.isFile()) {
          return { ok: false, status: 'data_missing', reason: `Required dataset file invalid: ${clean}` };
        }
        const realTarget = await realpath(target);
        if (!realTarget.startsWith(realDirRoot + sep)) {
          return { ok: false, status: 'data_mismatch', reason: `Required file escapes dataset root: ${clean}` };
        }
      } catch {
        return { ok: false, status: 'data_missing', reason: `Missing required dataset file: ${clean}` };
      }
    }
  }

  let extractedSchemaVersion = null;
  const hasExpectedSchema =
    requirement.expectedSchemaVersion !== undefined && requirement.expectedSchemaVersion !== null;
  const hasExplicitVersionFile =
    typeof requirement.versionFile === 'string' && requirement.versionFile.trim().length > 0;

  if (hasExpectedSchema || hasExplicitVersionFile) {
    const versionFile = hasExplicitVersionFile ? requirement.versionFile.trim() : 'knowledge/index.md';
    let cleanVerFile;
    try {
      cleanVerFile = validateArchiveEntryPath(String(versionFile), { allowDirectory: false }).path;
    } catch (err) {
      return { ok: false, status: 'data_mismatch', reason: err.message };
    }
    if (cleanVerFile.toLowerCase().endsWith('.json')) {
      return {
        ok: false,
        status: 'data_mismatch',
        reason: `Dataset "${reqId}" versionFile must be a Markdown file with YAML frontmatter; .json is not supported (${cleanVerFile})`,
      };
    }
    const verPath = resolve(dirRoot, cleanVerFile);
    if (!verPath.startsWith(dirRoot + sep)) {
      return {
        ok: false,
        status: 'data_mismatch',
        reason: `Dataset version file escapes root: ${cleanVerFile}`,
      };
    }
    try {
      const verStat = await lstat(verPath);
      if (verStat.isSymbolicLink() || !verStat.isFile()) {
        return {
          ok: false,
          status: 'data_missing',
          reason: `Dataset version file invalid: ${cleanVerFile}`,
        };
      }
      const realVerPath = await realpath(verPath);
      if (!realVerPath.startsWith(realDirRoot + sep)) {
        return {
          ok: false,
          status: 'data_mismatch',
          reason: `Dataset version file escapes root: ${cleanVerFile}`,
        };
      }
    } catch {
      return {
        ok: false,
        status: 'data_missing',
        reason: `Missing dataset version file: ${cleanVerFile}`,
      };
    }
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
      let clean;
      try {
        clean = validateArchiveEntryPath(relFile, { allowDirectory: false }).path;
      } catch (err) {
        return { ok: false, status: 'data_mismatch', reason: err.message };
      }
      const target = resolve(dirRoot, clean);
      if (!target.startsWith(dirRoot + sep)) {
        return { ok: false, status: 'data_mismatch', reason: `Checksum file escapes dataset root: ${clean}` };
      }
      try {
        const st = await lstat(target);
        if (st.isSymbolicLink() || !st.isFile()) {
          return { ok: false, status: 'data_missing', reason: `Checksum file invalid: ${clean}` };
        }
        const realTarget = await realpath(target);
        if (!realTarget.startsWith(realDirRoot + sep)) {
          return { ok: false, status: 'data_mismatch', reason: `Checksum file escapes dataset root: ${clean}` };
        }
      } catch {
        return { ok: false, status: 'data_missing', reason: `Missing checksum file: ${clean}` };
      }
      const actual = await sha256FileStream(target);
      if (actual !== String(expectedSha).toLowerCase()) {
        return { ok: false, status: 'data_mismatch', reason: `Dataset checksum mismatch for ${clean}` };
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

  const panelRoot = resolve(versionDir, panelSubdir);
  if (!existsSync(panelRoot)) return null;

  let realPanelRoot;
  try {
    const rootLst = await lstat(panelRoot);
    if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) return null;
    realPanelRoot = await realpath(panelRoot);
  } catch {
    return null;
  }

  const target = resolve(panelRoot, cleanRel);
  if (target !== panelRoot && !target.startsWith(panelRoot + sep)) {
    return null;
  }

  let lst;
  try {
    lst = await lstat(target);
  } catch {
    return null;
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    return null;
  }

  let realTarget;
  try {
    realTarget = await realpath(target);
  } catch {
    return null;
  }
  if (!realTarget.startsWith(realPanelRoot + sep)) {
    return null;
  }

  const st = await stat(target);
  if (!st.isFile()) return null;

  const body = await readFile(target);
  const mimeType = PANEL_MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
  return { body, mimeType };
}
