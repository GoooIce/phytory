/**
 * Domain pack manifest validation, full-file integrity.sha256 verification,
 * capability summarization, and static multi-pack symbol collision checks (ADR 0041).
 */
import { createHash } from 'node:crypto';
import { BASE_PHYTORY_SLASH_COMMANDS } from '../../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import { validateWorkflowHooks } from '../../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs';
import {
  BASE_STAGE_ACTIONS,
  validateDomainReportPreset,
  validateDomainStageActionDef,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { isValidSemverRange, manifestRequiresPython, parseSemver } from './semver-contract.mjs';
import { validateArchiveEntryPath } from './zip-archive.mjs';

export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const DOMAIN_MODE_PRESET_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DOMAIN_MODE_BASE_PRESETS = new Set(['standard', 'ptc']);
const DOMAIN_MODE_SKILL_MOUNTING = new Set(['dynamic', 'static']);
const DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS = 2000;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export const BASE_RESERVED_SYMBOLS = Object.freeze({
  tools: Object.freeze([
    'emit_analysis_chart',
    'run_statistical_chart',
    'emit_literature_audit',
    'emit_publication_figure',
    'emit_paper_review',
    'emit_phytory_route',
    'emit_stage_action',
  ]),
  presets: Object.freeze(['standard', 'ptc', 'minimal', 'cordis']),
  slashCommands: BASE_PHYTORY_SLASH_COMMANDS,
  navSlots: Object.freeze(['canvas', 'sessions', 'aux', 'settings']),
  reportPresets: Object.freeze([]),
  stageActions: BASE_STAGE_ACTIONS,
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

  const requiresPython = manifestRequiresPython(manifest);
  if (manifest.pythonMinor !== undefined && manifest.pythonMinor !== null) {
    if (typeof manifest.pythonMinor !== 'string' || !/^\d+\.\d+$/.test(manifest.pythonMinor.trim())) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        `Invalid pythonMinor "${String(manifest.pythonMinor)}"`,
      );
    }
  } else if (requiresPython) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      'pythonMinor is required when manifest declares a sidecar or a runtime="python" MCP server',
    );
  }

  if (manifest.domainMode !== undefined && manifest.domainMode !== null) {
    if (!isPlainObject(manifest.domainMode)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'manifest.domainMode must be a single object');
    }
    const dm = manifest.domainMode;
    if (
      typeof dm.presetId !== 'string' ||
      dm.presetId.length > 64 ||
      !DOMAIN_MODE_PRESET_ID_RE.test(dm.presetId)
    ) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        `Invalid domainMode.presetId "${String(dm.presetId)}": must be kebab-case matching ${DOMAIN_MODE_PRESET_ID_RE.source}`,
      );
    }
    if (typeof dm.name !== 'string' || !dm.name.trim() || dm.name.trim().length > 120) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        'domainMode.name must be a non-empty string (<= 120 chars)',
      );
    }
    if (typeof dm.description !== 'string' || !dm.description.trim() || dm.description.trim().length > 500) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        'domainMode.description must be a non-empty string (<= 500 chars)',
      );
    }
    if (dm.order !== undefined && dm.order !== null) {
      if (typeof dm.order !== 'number' || !Number.isFinite(dm.order)) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'domainMode.order must be a finite number');
      }
    }
    if (dm.basePreset !== undefined && dm.basePreset !== null) {
      if (typeof dm.basePreset !== 'string' || !DOMAIN_MODE_BASE_PRESETS.has(dm.basePreset)) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          `Invalid domainMode.basePreset "${String(dm.basePreset)}": must be "standard" or "ptc"`,
        );
      }
    }
    if (dm.skillMounting !== undefined && dm.skillMounting !== null) {
      if (typeof dm.skillMounting !== 'string' || !DOMAIN_MODE_SKILL_MOUNTING.has(dm.skillMounting)) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          `Invalid domainMode.skillMounting "${String(dm.skillMounting)}": must be "dynamic" or "static"`,
        );
      }
    }
    if (dm.environmentNote !== undefined && dm.environmentNote !== null) {
      if (typeof dm.environmentNote !== 'string' || dm.environmentNote.includes('\0')) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          'domainMode.environmentNote must be a plain UTF-8 string',
        );
      }
      if (dm.environmentNote.length > DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          `domainMode.environmentNote exceeds max length of ${DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS} characters`,
        );
      }
    }
  }

  if (manifest.minAppVersion !== undefined && manifest.minAppVersion !== null) {
    if (typeof manifest.minAppVersion !== 'string' || !parseSemver(manifest.minAppVersion)) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        `Invalid minAppVersion "${String(manifest.minAppVersion)}"`,
      );
    }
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
    if (
      Object.hasOwn(manifest.workbenchExtensions, 'presets') &&
      manifest.workbenchExtensions.presets !== undefined
    ) {
      throw new ManifestValidationError(
        'ERR_MANIFEST_INVALID',
        'workbenchExtensions.presets is removed in hostContractVersion 2.0.0; declare top-level manifest.domainMode instead',
      );
    }
    if (manifest.workbenchExtensions.extensionModule && entryMap) {
      assertDeclaredFileExists(
        entryMap,
        manifest.workbenchExtensions.extensionModule,
        'workbenchExtensions.extensionModule',
      );
    }
    if (
      manifest.workbenchExtensions.reportPresets !== undefined
      && manifest.workbenchExtensions.reportPresets !== null
    ) {
      if (!Array.isArray(manifest.workbenchExtensions.reportPresets)) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          'workbenchExtensions.reportPresets must be an array',
        );
      }
      const seenReportIds = new Set();
      const declaredPanelIds = new Set(
        Array.isArray(manifest.isolatedPanels)
          ? manifest.isolatedPanels
              .map((p) => (typeof p?.id === 'string' ? p.id.trim() : ''))
              .filter(Boolean)
          : [],
      );
      for (const preset of manifest.workbenchExtensions.reportPresets) {
        const check = validateDomainReportPreset(preset, {
          packId: manifest.packId,
          hasSidecar: Boolean(manifest.sidecar),
          requireDeclaredSidecar: true,
        });
        if (!check.ok) {
          throw new ManifestValidationError('ERR_MANIFEST_INVALID', check.error);
        }
        if (seenReportIds.has(check.preset.id)) {
          throw new ManifestValidationError(
            'ERR_MANIFEST_INVALID',
            `Duplicate workbenchExtensions.reportPresets id "${check.preset.id}"`,
          );
        }
        seenReportIds.add(check.preset.id);
        if (check.preset.panelId && declaredPanelIds.size > 0 && !declaredPanelIds.has(check.preset.panelId)) {
          throw new ManifestValidationError(
            'ERR_MANIFEST_INVALID',
            `reportPreset "${check.preset.id}" references undeclared isolatedPanel "${check.preset.panelId}"`,
          );
        }
      }
    }
    if (
      manifest.workbenchExtensions.stageActions !== undefined
      && manifest.workbenchExtensions.stageActions !== null
    ) {
      if (!Array.isArray(manifest.workbenchExtensions.stageActions)) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          'workbenchExtensions.stageActions must be an array',
        );
      }
      const seenActionNames = new Set();
      for (const actionDef of manifest.workbenchExtensions.stageActions) {
        const check = validateDomainStageActionDef(actionDef, { packId: manifest.packId });
        if (!check.ok) {
          throw new ManifestValidationError('ERR_MANIFEST_INVALID', check.error);
        }
        if (seenActionNames.has(check.actionDef.name)) {
          throw new ManifestValidationError(
            'ERR_MANIFEST_INVALID',
            `Duplicate workbenchExtensions.stageActions name "${check.actionDef.name}"`,
          );
        }
        seenActionNames.add(check.actionDef.name);
      }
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

  const retiredFields = ['loopTemplates', 'factoryTemplates'].filter(key => Object.hasOwn(manifest, key));
  if (retiredFields.length === 0) return manifest;
  console.warn(`Domain pack "${manifest.packId}": ignored retired template fields: ${retiredFields.join(', ')}`);
  const normalized = { ...manifest };
  for (const key of retiredFields) delete normalized[key];
  return normalized;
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

  manifest = validateManifestObject(manifest, entryMap);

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
  const reportPresets = new Set();
  const stageActions = new Set();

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

  if (isPlainObject(manifest?.domainMode)) {
    const presetId = typeof manifest.domainMode.presetId === 'string' ? manifest.domainMode.presetId.trim() : '';
    if (presetId) presets.add(presetId);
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
    if (Array.isArray(ext.reportPresets)) {
      for (const preset of ext.reportPresets) {
        const id = typeof preset === 'string' ? preset.trim() : typeof preset?.id === 'string' ? preset.id.trim() : '';
        if (id) reportPresets.add(id);
      }
    }
    if (Array.isArray(ext.stageActions)) {
      for (const actionDef of ext.stageActions) {
        const name = typeof actionDef === 'string'
          ? actionDef.trim()
          : typeof actionDef?.name === 'string'
            ? actionDef.name.trim()
            : '';
        if (name) stageActions.add(name);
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
    reportPresets: [...reportPresets],
    stageActions: [...stageActions],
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
    ['reportPresets', 'report_preset'],
    ['stageActions', 'stage_action'],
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
    pythonMinor: manifest.pythonMinor ?? null,
    domainMode: isPlainObject(manifest.domainMode)
      ? {
          presetId: manifest.domainMode.presetId,
          name: manifest.domainMode.name,
          description: manifest.domainMode.description,
          ...(typeof manifest.domainMode.order === 'number' ? { order: manifest.domainMode.order } : {}),
          basePreset: manifest.domainMode.basePreset || 'standard',
          skillMounting: manifest.domainMode.skillMounting || 'dynamic',
        }
      : null,
    hasDshPlugin: Boolean(manifest.dshPlugin?.entry),
    hasSidecar: Boolean(manifest.sidecar),
    tools: symbols.tools,
    presets: symbols.presets,
    slashCommands: symbols.slashCommands,
    navSlots: symbols.navSlots,
    reportPresets: symbols.reportPresets,
    stageActions: symbols.stageActions,
    dataRequirements: Array.isArray(manifest.dataRequirements)
      ? manifest.dataRequirements.map((r) => ({ id: r.id, required: r.required !== false }))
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
    fileCount: Object.keys(sha256Map).length,
    manifestSha256: sha256Map['manifest.json'] || null,
  };
}
