/**
 * Domain pack manifest validation, full-file integrity.sha256 verification,
 * capability summarization, and static multi-pack symbol collision checks (ADR 0041).
 */
import { createHash } from 'node:crypto';
import { validateDomainPackFactoryTemplate } from '../../../../packages/workbench-protocols/src/phytory-factory-contract.mjs';
import { validateDomainPackLoopTemplate } from '../../../../packages/workbench-protocols/src/phytory-loops-contract.mjs';
import { BASE_PHYTORY_SLASH_COMMANDS } from '../../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import { validateWorkflowHooks } from '../../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs';
import { isValidSemverRange, parseSemver } from './semver-contract.mjs';
import { validateArchiveEntryPath } from './zip-archive.mjs';

export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export const BASE_RESERVED_SYMBOLS = Object.freeze({
  tools: Object.freeze([
    'emit_analysis_chart',
    'run_statistical_chart',
    'emit_literature_audit',
    'emit_publication_figure',
    'emit_paper_review',
    'emit_phytory_route',
  ]),
  presets: Object.freeze(['standard']),
  slashCommands: BASE_PHYTORY_SLASH_COMMANDS,
  navSlots: Object.freeze(['canvas', 'recall', 'sessions', 'aux', 'settings']),
});

export class ManifestValidationError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ManifestValidationError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function buildIntegrityManifest(entries) {
  const sorted = [...entries]
    .filter((entry) => entry.path !== 'integrity.sha256')
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sorted
    .map((entry) => `${sha256Hex(entry.content)}  ${entry.path}\n`)
    .join('');
}

export function parseIntegrityManifest(text) {
  if (typeof text !== 'string') {
    throw new ManifestValidationError('ERR_INTEGRITY_INVALID', 'integrity.sha256 must be UTF-8 text');
  }
  const map = new Map();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i].trim();
    if (!rawLine || rawLine.startsWith('#')) continue;
    const match = /^([A-Fa-f0-9]{64})\s+\*?(.+)$/.exec(rawLine);
    if (!match) {
      throw new ManifestValidationError(
        'ERR_INTEGRITY_INVALID',
        `Malformed integrity.sha256 line ${i + 1}`,
      );
    }
    const digest = match[1].toLowerCase();
    const filePath = validateArchiveEntryPath(match[2].trim(), { allowDirectory: false }).path;
    if (filePath === 'integrity.sha256') {
      throw new ManifestValidationError(
        'ERR_INTEGRITY_INVALID',
        'integrity.sha256 must not reference itself',
      );
    }
    if (map.has(filePath)) {
      throw new ManifestValidationError(
        'ERR_INTEGRITY_INVALID',
        `Duplicate entry in integrity.sha256: ${filePath}`,
      );
    }
    map.set(filePath, digest);
  }
  return map;
}

function assertDeclaredFileExists(entryMap, relPath, label) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new ManifestValidationError('ERR_MANIFEST_INVALID', `${label} must be a non-empty relative path`);
  }
  let clean;
  try {
    clean = validateArchiveEntryPath(relPath.trim(), { allowDirectory: false }).path;
  } catch (err) {
    throw new ManifestValidationError('ERR_MANIFEST_INVALID', `${label} invalid path: ${err.message}`);
  }
  if (!entryMap.has(clean)) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `${label} references missing archive file: ${clean}`,
    );
  }
  return clean;
}

function assertHttpOrHttpsUrl(rawUrl, label) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new ManifestValidationError('ERR_MANIFEST_INVALID', `${label} must be a non-empty URL`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ManifestValidationError('ERR_MANIFEST_INVALID', `${label} is not a valid URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `${label} must use http: or https: (got ${parsed.protocol})`,
    );
  }
  return parsed.href;
}

export function validateManifestObject(manifest, entryMap = null) {
  if (!isPlainObject(manifest)) {
    throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'manifest.json must be a JSON object');
  }

  if (typeof manifest.packId !== 'string' || !PACK_ID_RE.test(manifest.packId)) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `Invalid packId "${String(manifest.packId)}": must match ${PACK_ID_RE.source}`,
    );
  }

  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'manifest.name must be a non-empty string');
  }

  if (typeof manifest.version !== 'string' || !parseSemver(manifest.version)) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `Invalid SemVer version "${String(manifest.version)}"`,
    );
  }

  if (
    typeof manifest.compatibleHostContract !== 'string' ||
    !isValidSemverRange(manifest.compatibleHostContract)
  ) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `Invalid compatibleHostContract range "${String(manifest.compatibleHostContract)}"`,
    );
  }

  if (typeof manifest.pythonMinor !== 'string' || !/^\d+\.\d+$/.test(manifest.pythonMinor.trim())) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `Invalid pythonMinor "${String(manifest.pythonMinor)}"`,
    );
  }

  if (manifest.minAppVersion !== undefined && manifest.minAppVersion !== null) {
    if (typeof manifest.minAppVersion !== 'string' || !parseSemver(manifest.minAppVersion)) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        `Invalid minAppVersion "${String(manifest.minAppVersion)}"`,
      );
    }
  }

  if (manifest.updateFeedUrl !== undefined && manifest.updateFeedUrl !== null) {
    assertHttpOrHttpsUrl(manifest.updateFeedUrl, 'updateFeedUrl');
  }

  if (manifest.dshPlugin !== undefined && manifest.dshPlugin !== null) {
    if (!isPlainObject(manifest.dshPlugin)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'dshPlugin must be an object');
    }
    if (entryMap) {
      assertDeclaredFileExists(entryMap, manifest.dshPlugin.entry, 'dshPlugin.entry');
    }
  }

  if (manifest.sidecar !== undefined && manifest.sidecar !== null) {
    if (!isPlainObject(manifest.sidecar)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'sidecar must be an object');
    }
    if (!manifest.sidecar.entry && !manifest.sidecar.module) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        'sidecar must declare either entry or module',
      );
    }
    if (manifest.sidecar.entry && entryMap) {
      assertDeclaredFileExists(entryMap, manifest.sidecar.entry, 'sidecar.entry');
    }
    if (manifest.sidecar.healthPath !== undefined) {
      if (typeof manifest.sidecar.healthPath !== 'string' || !manifest.sidecar.healthPath.startsWith('/')) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'sidecar.healthPath must start with /');
      }
    }
  }

  if (manifest.isolatedPanels !== undefined && manifest.isolatedPanels !== null) {
    if (!Array.isArray(manifest.isolatedPanels)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'isolatedPanels must be an array');
    }
    for (const panel of manifest.isolatedPanels) {
      if (!isPlainObject(panel) || typeof panel.id !== 'string' || !panel.id.trim()) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'Each isolatedPanel requires an id');
      }
      if (panel.entry && entryMap) {
        assertDeclaredFileExists(entryMap, panel.entry, `isolatedPanels[${panel.id}].entry`);
      }
    }
  }

  if (manifest.workbenchExtensions !== undefined && manifest.workbenchExtensions !== null) {
    if (!isPlainObject(manifest.workbenchExtensions)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'workbenchExtensions must be an object');
    }
    if (manifest.workbenchExtensions.extensionModule && entryMap) {
      assertDeclaredFileExists(
        entryMap,
        manifest.workbenchExtensions.extensionModule,
        'workbenchExtensions.extensionModule',
      );
    }
  }

  if (manifest.examples !== undefined && manifest.examples !== null) {
    if (!Array.isArray(manifest.examples)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'examples must be an array');
    }
    for (const ex of manifest.examples) {
      if (!isPlainObject(ex) || typeof ex.id !== 'string' || !ex.id.trim()) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'Each example requires an id');
      }
      if (ex.path && entryMap) {
        assertDeclaredFileExists(entryMap, ex.path, `examples[${ex.id}].path`);
      }
    }
  }

  if (manifest.skills !== undefined && manifest.skills !== null) {
    if (!Array.isArray(manifest.skills)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'skills must be an array');
    }
    for (const skill of manifest.skills) {
      if (isPlainObject(skill) && skill.path && entryMap) {
        assertDeclaredFileExists(entryMap, skill.path, `skills[${String(skill.name)}].path`);
      }
    }
  }

  if (manifest.dataRequirements !== undefined && manifest.dataRequirements !== null) {
    if (!Array.isArray(manifest.dataRequirements)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'dataRequirements must be an array');
    }
    for (const req of manifest.dataRequirements) {
      if (!isPlainObject(req) || typeof req.id !== 'string' || !req.id.trim()) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          'Each dataRequirement must declare a non-empty id',
        );
      }
    }
  }

  if (manifest.loopTemplates !== undefined && manifest.loopTemplates !== null) {
    if (!Array.isArray(manifest.loopTemplates)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'loopTemplates must be an array');
    }
    const seenLoopIds = new Set();
    for (const tpl of manifest.loopTemplates) {
      const check = validateDomainPackLoopTemplate(tpl, manifest.packId);
      if (!check.ok) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', check.error, { code: check.code });
      }
      if (seenLoopIds.has(tpl.id)) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', `Duplicate loopTemplate id: ${tpl.id}`);
      }
      seenLoopIds.add(tpl.id);
    }
  }

  if (manifest.factoryTemplates !== undefined && manifest.factoryTemplates !== null) {
    if (!Array.isArray(manifest.factoryTemplates)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'factoryTemplates must be an array');
    }
    const seenFactoryIds = new Set();
    for (const tpl of manifest.factoryTemplates) {
      const check = validateDomainPackFactoryTemplate(tpl, manifest.packId);
      if (!check.ok) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', check.error, { code: check.code });
      }
      if (seenFactoryIds.has(tpl.id)) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', `Duplicate factoryTemplate id: ${tpl.id}`);
      }
      seenFactoryIds.add(tpl.id);
    }
  }

  if (manifest.workflowHooks !== undefined && manifest.workflowHooks !== null) {
    const hooksCheck = validateWorkflowHooks(manifest.workflowHooks, {
      packId: manifest.packId,
      hasSidecar: Boolean(manifest.sidecar),
      requireDeclaredSidecar: true,
    });
    if (!hooksCheck.ok) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', hooksCheck.error);
    }
  }

  return manifest;
}

export function validateAndVerifyPackEntries(entries) {
  const entryMap = new Map();
  for (const entry of entries) {
    entryMap.set(entry.path, entry);
  }

  const manifestEntry = entryMap.get('manifest.json');
  if (!manifestEntry) {
    throw new ManifestValidationError('ERR_MANIFEST_MISSING', 'Archive missing root manifest.json');
  }
  const integrityEntry = entryMap.get('integrity.sha256');
  if (!integrityEntry) {
    throw new ManifestValidationError('ERR_INTEGRITY_MISSING', 'Archive missing root integrity.sha256');
  }

  const expectedHashes = parseIntegrityManifest(integrityEntry.content.toString('utf8'));
  const sha256Map = {};

  // Every non-integrity file in archive must be listed and match SHA-256
  for (const [filePath, entry] of entryMap.entries()) {
    if (filePath === 'integrity.sha256') continue;
    const expected = expectedHashes.get(filePath);
    if (!expected) {
      throw new ManifestValidationError(
        'ERR_INTEGRITY_UNLISTED_FILE',
        `Archive contains file unlisted in integrity.sha256: ${filePath}`,
      );
    }
    const actual = sha256Hex(entry.content);
    if (actual !== expected || !SHA256_HEX_RE.test(actual)) {
      throw new ManifestValidationError(
        'ERR_INTEGRITY_MISMATCH',
        `SHA-256 mismatch for ${filePath}`,
      );
    }
    sha256Map[filePath] = actual;
  }

  // Every file listed in integrity.sha256 must exist in archive
  for (const listedPath of expectedHashes.keys()) {
    if (!entryMap.has(listedPath)) {
      throw new ManifestValidationError(
        'ERR_INTEGRITY_MISSING_FILE',
        `integrity.sha256 lists missing archive file: ${listedPath}`,
      );
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.content.toString('utf8'));
  } catch (err) {
    throw new ManifestValidationError('ERR_MANIFEST_INVALID', `Invalid JSON in manifest.json: ${err.message}`);
  }

  validateManifestObject(manifest, entryMap);

  return {
    manifest,
    sha256Map,
    verifiedFileCount: Object.keys(sha256Map).length,
    entryMap,
  };
}

export function extractDeclaredSymbols(manifest) {
  const tools = new Set();
  const presets = new Set();
  const slashCommands = new Set();
  const navSlots = new Set();

  if (Array.isArray(manifest?.dshPlugin?.tools)) {
    for (const t of manifest.dshPlugin.tools) {
      if (typeof t === 'string' && t.trim()) tools.add(t.trim());
    }
  }
  if (Array.isArray(manifest?.tools)) {
    for (const t of manifest.tools) {
      if (typeof t === 'string' && t.trim()) tools.add(t.trim());
    }
  }

  const ext = manifest?.workbenchExtensions;
  if (isPlainObject(ext)) {
    if (Array.isArray(ext.presets)) {
      for (const p of ext.presets) {
        const id = typeof p === 'string' ? p.trim() : typeof p?.id === 'string' ? p.id.trim() : '';
        if (id) presets.add(id);
      }
    }
    if (isPlainObject(ext.protocolPresets)) {
      for (const p of Object.values(ext.protocolPresets)) {
        if (typeof p === 'string' && p.trim()) presets.add(p.trim());
      }
    }
    if (Array.isArray(ext.slashSkills)) {
      for (const s of ext.slashSkills) {
        const name = typeof s === 'string' ? s.trim() : typeof s?.name === 'string' ? s.name.trim() : '';
        if (name) slashCommands.add(name);
      }
    }
    if (Array.isArray(ext.navSlots)) {
      for (const slot of ext.navSlots) {
        if (typeof slot === 'string' && slot.trim()) navSlots.add(slot.trim());
      }
    }
    if (Array.isArray(ext.ledgerRoutes)) {
      for (const route of ext.ledgerRoutes) {
        const id =
          typeof route === 'string'
            ? route.trim()
            : typeof route?.navSlot === 'string' && route.navSlot.trim()
              ? route.navSlot.trim()
              : typeof route?.id === 'string'
                ? route.id.trim()
                : '';
        if (id) navSlots.add(id);
      }
    }
  }

  if (Array.isArray(manifest?.skills)) {
    for (const skill of manifest.skills) {
      const name =
        typeof skill === 'string'
          ? skill.trim()
          : typeof skill?.name === 'string'
            ? skill.name.trim()
            : '';
      if (name) slashCommands.add(name);
    }
  }

  if (Array.isArray(manifest?.isolatedPanels)) {
    for (const panel of manifest.isolatedPanels) {
      const slot =
        typeof panel?.routeId === 'string' && panel.routeId.trim()
          ? panel.routeId.trim()
          : typeof panel?.id === 'string'
            ? panel.id.trim()
            : '';
      if (slot) navSlots.add(slot);
    }
  }

  return {
    tools: [...tools],
    presets: [...presets],
    slashCommands: [...slashCommands],
    navSlots: [...navSlots],
  };
}

export function detectSymbolCollisions({
  candidateManifest,
  enabledManifests = [],
  baseSymbols = BASE_RESERVED_SYMBOLS,
}) {
  const candidate = extractDeclaredSymbols(candidateManifest);
  const collisions = [];

  const categories = [
    ['tools', 'dsh_tool'],
    ['presets', 'preset'],
    ['slashCommands', 'slash_command'],
    ['navSlots', 'nav_slot'],
  ];

  for (const [field, kind] of categories) {
    const baseSet = new Set(baseSymbols[field] || []);
    for (const sym of candidate[field]) {
      if (baseSet.has(sym)) {
        collisions.push({ kind, symbol: sym, owner: 'base' });
      }
    }
    for (const other of enabledManifests) {
      if (!other || other.packId === candidateManifest.packId) continue;
      const otherSymbols = new Set(extractDeclaredSymbols(other)[field]);
      for (const sym of candidate[field]) {
        if (otherSymbols.has(sym)) {
          collisions.push({ kind, symbol: sym, owner: other.packId });
        }
      }
    }
  }

  return {
    ok: collisions.length === 0,
    collisions,
  };
}

export function summarizePackCapabilities(manifest, sha256Map = {}) {
  const symbols = extractDeclaredSymbols(manifest);
  return {
    packId: manifest.packId,
    name: manifest.name,
    version: manifest.version,
    compatibleHostContract: manifest.compatibleHostContract,
    pythonMinor: manifest.pythonMinor,
    hasDshPlugin: Boolean(manifest.dshPlugin?.entry),
    hasSidecar: Boolean(manifest.sidecar),
    tools: symbols.tools,
    presets: symbols.presets,
    slashCommands: symbols.slashCommands,
    navSlots: symbols.navSlots,
    dataRequirements: Array.isArray(manifest.dataRequirements)
      ? manifest.dataRequirements.map((r) => ({ id: r.id, required: r.required !== false }))
      : [],
    loopTemplates: Array.isArray(manifest.loopTemplates)
      ? manifest.loopTemplates.map((t) => t.id).filter(Boolean)
      : [],
    factoryTemplates: Array.isArray(manifest.factoryTemplates)
      ? manifest.factoryTemplates.map((t) => t.id).filter(Boolean)
      : [],
    workflowHooks: {
      triageMatchers: Array.isArray(manifest.workflowHooks?.triageMatchers)
        ? manifest.workflowHooks.triageMatchers.map((m) => m.id).filter(Boolean)
        : [],
      brake1Validators: Array.isArray(manifest.workflowHooks?.brake1Validators)
        ? manifest.workflowHooks.brake1Validators.map((v) => v.id).filter(Boolean)
        : [],
      diagnosticProbes: Array.isArray(manifest.workflowHooks?.diagnosticProbes)
        ? manifest.workflowHooks.diagnosticProbes.map((p) => p.id).filter(Boolean)
        : [],
    },
    updateFeedUrl: manifest.updateFeedUrl || null,
    fileCount: Object.keys(sha256Map).length,
    manifestSha256: sha256Map['manifest.json'] || null,
  };
}
