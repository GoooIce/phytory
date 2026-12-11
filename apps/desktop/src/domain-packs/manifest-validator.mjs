/**
 * Domain pack manifest validation, full-file integrity.sha256 verification,
 * capability summarization, and static multi-pack symbol collision checks (ADR 0041).
 */
import { createHash } from 'node:crypto';
import {
  DOMAIN_INDEX_MAX_BYTES,
  DOMAIN_MODE_PRESET_ID_RE,
  computeDomainModeStaticCapabilities,
  formatMcpPublicToolName,
  getReservedSkillNameReason,
  validateDomainModeConfig,
  validateDomainPackMcpServers,
  validateDomainPackOptionalCredentials,
  validateDomainPackQuickTasksIndex,
  validateDomainPackSkillsIndex,
  validateSkillFrontmatterConsistency,
} from '../../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { BASE_PHYTORY_SLASH_COMMANDS } from '../../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import { validateWorkflowHooks } from '../../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs';
import {
  BASE_STAGE_ACTIONS,
  BASE_STAGE_VIEWS,
  validateDomainReportPreset,
  validateDomainStageActionDef,
  validateStageViewDef,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { isValidSemverRange, manifestRequiresPython, parseSemver } from './semver-contract.mjs';
import { validateArchiveEntryPath } from './zip-archive.mjs';

export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export { DOMAIN_MODE_PRESET_ID_RE };
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export const BASE_RESERVED_SYMBOLS = Object.freeze({
  tools: Object.freeze([
    'emit_analysis_chart',
    'run_statistical_chart',
    'run_forma',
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
  stageViews: BASE_STAGE_VIEWS,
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

function readVerifiedIndexJsonFromEntryMap(entryMap, relPath, label) {
  const clean = assertDeclaredFileExists(entryMap, relPath, label);
  const entry = entryMap.get(clean);
  if (entry.content.length > DOMAIN_INDEX_MAX_BYTES) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `${label} (${clean}) exceeds max size of ${DOMAIN_INDEX_MAX_BYTES} bytes`,
    );
  }
  try {
    return {
      path: clean,
      data: JSON.parse(entry.content.toString('utf8')),
    };
  } catch (err) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      `${label} (${clean}) is not valid JSON: ${err.message}`,
    );
  }
}

export function validateManifestAndIndexes(
  manifest,
  entryMap = null,
  {
    rawSkillsIndex = undefined,
    rawQuickTasksIndex = undefined,
  } = {},
) {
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
    const dmCheck = validateDomainModeConfig(manifest.domainMode);
    if (!dmCheck.ok) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', dmCheck.error);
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

  const declaredDatasetSlots = [];
  if (manifest.dataRequirements !== undefined && manifest.dataRequirements !== null) {
    if (!Array.isArray(manifest.dataRequirements)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'dataRequirements must be an array');
    }
    const seenReqIds = new Set();
    for (const req of manifest.dataRequirements) {
      if (!isPlainObject(req) || typeof req.id !== 'string' || !req.id.trim()) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          'Each dataRequirement must declare a non-empty id',
        );
      }
      const cleanReqId = req.id.trim();
      if (seenReqIds.has(cleanReqId)) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          `Duplicate dataRequirement id "${cleanReqId}"`,
        );
      }
      seenReqIds.add(cleanReqId);
      declaredDatasetSlots.push(cleanReqId);
    }
  }
  const declaredDatasetSlotSet = new Set(declaredDatasetSlots);

  const resolvedReportPresets = [];
  const resolvedStageActions = [];
  const resolvedStageViews = [];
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
      const packPanelPrefix = `/domain-packs/${manifest.packId}/`;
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
        if (Array.isArray(check.preset.datasetRequirements) && check.preset.datasetRequirements.length > 0) {
          for (const slotId of check.preset.datasetRequirements) {
            if (!declaredDatasetSlotSet.has(slotId)) {
              throw new ManifestValidationError(
                'ERR_MANIFEST_INVALID',
                `reportPreset "${check.preset.id}" references undeclared dataRequirement slot "${slotId}"`,
              );
            }
          }
        }
        if (entryMap && check.preset.mode === 'isolated-panel' && check.preset.isolatedPanelUrl) {
          const cleanUrl = check.preset.isolatedPanelUrl.split(/[?#]/, 1)[0];
          if (!cleanUrl.startsWith(packPanelPrefix)) {
            throw new ManifestValidationError(
              'ERR_MANIFEST_INVALID',
              `reportPreset "${check.preset.id}".isolatedPanelUrl must stay under ${packPanelPrefix}`,
            );
          }
          const relTarget = cleanUrl.slice(packPanelPrefix.length);
          let cleanRel;
          try {
            cleanRel = validateArchiveEntryPath(relTarget, { allowDirectory: false }).path;
          } catch (err) {
            throw new ManifestValidationError(
              'ERR_MANIFEST_INVALID',
              `reportPreset "${check.preset.id}".isolatedPanelUrl invalid archive path: ${err.message}`,
            );
          }
          if (!entryMap.has(cleanRel) && !entryMap.has(`panel/${cleanRel}`)) {
            throw new ManifestValidationError(
              'ERR_MANIFEST_INVALID',
              `reportPreset "${check.preset.id}".isolatedPanelUrl references missing archive file: ${cleanRel}`,
            );
          }
        }
        resolvedReportPresets.push(check.preset);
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
        resolvedStageActions.push(check.actionDef);
      }
    }
    if (
      manifest.workbenchExtensions.stageViews !== undefined
      && manifest.workbenchExtensions.stageViews !== null
    ) {
      if (!Array.isArray(manifest.workbenchExtensions.stageViews)) {
        throw new ManifestValidationError(
          'ERR_MANIFEST_INVALID',
          'workbenchExtensions.stageViews must be an array',
        );
      }
      const seenViewIds = new Set();
      for (const viewDef of manifest.workbenchExtensions.stageViews) {
        const check = validateStageViewDef(viewDef);
        if (!check.ok) {
          throw new ManifestValidationError('ERR_MANIFEST_INVALID', check.error);
        }
        if (seenViewIds.has(check.stageView.id)) {
          throw new ManifestValidationError(
            'ERR_MANIFEST_INVALID',
            `Duplicate workbenchExtensions.stageViews id "${check.stageView.id}"`,
          );
        }
        seenViewIds.add(check.stageView.id);
        resolvedStageViews.push(check.stageView);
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

  const hasSkillsIndex = manifest.skillsIndex !== undefined && manifest.skillsIndex !== null;
  const hasInlineSkills = manifest.skills !== undefined && manifest.skills !== null;
  if (hasSkillsIndex && hasInlineSkills) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      'manifest cannot declare both skillsIndex and inline skills[]',
    );
  }

  let resolvedSkills = [];
  if (hasSkillsIndex) {
    if (typeof manifest.skillsIndex !== 'string' || !manifest.skillsIndex.trim()) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'manifest.skillsIndex must be a non-empty relative path');
    }
    try {
      validateArchiveEntryPath(manifest.skillsIndex.trim(), { allowDirectory: false });
    } catch (err) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', `skillsIndex invalid path: ${err.message}`);
    }
    let indexPayload = rawSkillsIndex;
    if (entryMap) {
      indexPayload = readVerifiedIndexJsonFromEntryMap(entryMap, manifest.skillsIndex, 'skillsIndex').data;
    }
    if (indexPayload !== undefined) {
      const idxCheck = validateDomainPackSkillsIndex(indexPayload, { declaredDatasetSlots });
      if (!idxCheck.ok) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', idxCheck.error);
      }
      resolvedSkills = idxCheck.skills;
    }
  } else if (hasInlineSkills) {
    if (!Array.isArray(manifest.skills)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'skills must be an array');
    }
    const idxCheck = validateDomainPackSkillsIndex(manifest.skills, { declaredDatasetSlots });
    if (!idxCheck.ok) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', idxCheck.error);
    }
    resolvedSkills = idxCheck.skills;
  }

  if (entryMap && resolvedSkills.length > 0) {
    const verifiedSkills = [];
    for (const skill of resolvedSkills) {
      const cleanPath = assertDeclaredFileExists(entryMap, skill.path, `skills[${skill.name}].path`);
      const skillEntry = entryMap.get(cleanPath);
      const mdCheck = validateSkillFrontmatterConsistency(skill, skillEntry.content.toString('utf8'));
      if (!mdCheck.ok) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', mdCheck.error);
      }
      verifiedSkills.push(mdCheck.skill);
    }
    resolvedSkills = verifiedSkills;
  }

  const hasQuickTasksIndex = manifest.quickTasksIndex !== undefined && manifest.quickTasksIndex !== null;
  const hasInlineQuickTasks = manifest.quickTasks !== undefined && manifest.quickTasks !== null;
  if (hasQuickTasksIndex && hasInlineQuickTasks) {
    throw new ManifestValidationError(
      'ERR_MANIFEST_INVALID',
      'manifest cannot declare both quickTasksIndex and inline quickTasks[]',
    );
  }

  let resolvedQuickTasks = [];
  const declaredSkillNames = resolvedSkills.map((s) => s.name);
  if (hasQuickTasksIndex) {
    if (typeof manifest.quickTasksIndex !== 'string' || !manifest.quickTasksIndex.trim()) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'manifest.quickTasksIndex must be a non-empty relative path');
    }
    try {
      validateArchiveEntryPath(manifest.quickTasksIndex.trim(), { allowDirectory: false });
    } catch (err) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', `quickTasksIndex invalid path: ${err.message}`);
    }
    let qtPayload = rawQuickTasksIndex;
    if (entryMap) {
      qtPayload = readVerifiedIndexJsonFromEntryMap(entryMap, manifest.quickTasksIndex, 'quickTasksIndex').data;
    }
    if (qtPayload !== undefined) {
      const qtCheck = validateDomainPackQuickTasksIndex(qtPayload, {
        declaredSkillNames,
        declaredDatasetSlots,
      });
      if (!qtCheck.ok) {
        throw new ManifestValidationError('ERR_MANIFEST_INVALID', qtCheck.error);
      }
      resolvedQuickTasks = qtCheck.quickTasks;
    }
  } else if (hasInlineQuickTasks) {
    if (!Array.isArray(manifest.quickTasks)) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', 'quickTasks must be an array');
    }
    const qtCheck = validateDomainPackQuickTasksIndex(manifest.quickTasks, {
      declaredSkillNames,
      declaredDatasetSlots,
    });
    if (!qtCheck.ok) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', qtCheck.error);
    }
    resolvedQuickTasks = qtCheck.quickTasks;
  }

  const warnings = [];
  let resolvedMcpServers = [];
  if (manifest.mcpServers !== undefined && manifest.mcpServers !== null) {
    const mcpCheck = validateDomainPackMcpServers(manifest.mcpServers);
    if (!mcpCheck.ok) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', mcpCheck.error);
    }
    resolvedMcpServers = mcpCheck.mcpServers;
    warnings.push(...mcpCheck.warnings);
    if (entryMap) {
      for (const srv of resolvedMcpServers) {
        if (srv.transport === 'stdio' && srv.entry) {
          assertDeclaredFileExists(entryMap, srv.entry, `mcpServers[${srv.serverName}].entry`);
        }
      }
    }
  }

  let resolvedOptionalCredentials = [];
  if (manifest.optionalCredentials !== undefined && manifest.optionalCredentials !== null) {
    const credCheck = validateDomainPackOptionalCredentials(
      manifest.optionalCredentials,
      'manifest.optionalCredentials',
    );
    if (!credCheck.ok) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', credCheck.error);
    }
    resolvedOptionalCredentials = credCheck.optionalCredentials;
  }

  let resolvedWorkflowHooks = null;
  if (manifest.workflowHooks !== undefined && manifest.workflowHooks !== null) {
    const hooksCheck = validateWorkflowHooks(manifest.workflowHooks, {
      packId: manifest.packId,
      hasSidecar: Boolean(manifest.sidecar),
      requireDeclaredSidecar: true,
    });
    if (!hooksCheck.ok) {
      throw new ManifestValidationError('ERR_MANIFEST_INVALID', hooksCheck.error);
    }
    resolvedWorkflowHooks = hooksCheck.hooks;
  }

  const retiredFields = ['loopTemplates', 'factoryTemplates'].filter(key => Object.hasOwn(manifest, key));
  let normalizedManifest = manifest;
  if (retiredFields.length > 0) {
    console.warn(`Domain pack "${manifest.packId}": ignored retired template fields: ${retiredFields.join(', ')}`);
    normalizedManifest = { ...manifest };
    for (const key of retiredFields) delete normalizedManifest[key];
  }
  return {
    manifest: normalizedManifest,
    resolvedSkills,
    resolvedQuickTasks,
    resolvedMcpServers,
    resolvedOptionalCredentials,
    resolvedReportPresets,
    resolvedStageActions,
    resolvedStageViews,
    resolvedWorkflowHooks,
    warnings,
  };
}

export function validateManifestObject(manifest, entryMap = null) {
  return validateManifestAndIndexes(manifest, entryMap).manifest;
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

  const validated = validateManifestAndIndexes(manifest, entryMap);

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
    sha256Map,
    verifiedFileCount: Object.keys(sha256Map).length,
    entryMap,
  };
}

export function extractDeclaredSymbols(manifest, { skills = null } = {}) {
  const tools = new Set();
  const presets = new Set();
  const slashCommands = new Set();
  const navSlots = new Set();
  const reportPresets = new Set();
  const stageActions = new Set();
  const stageViews = new Set();
  const mcpServers = new Set();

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
    if (Array.isArray(ext.stageViews)) {
      for (const viewDef of ext.stageViews) {
        const id = typeof viewDef === 'string'
          ? viewDef.trim()
          : typeof viewDef?.id === 'string'
            ? viewDef.id.trim()
            : '';
        if (id) stageViews.add(id);
      }
    }
  }

  const skillSources = [
    ...(Array.isArray(manifest?.skills) ? manifest.skills : []),
    ...(Array.isArray(skills) ? skills : []),
  ];
  for (const skill of skillSources) {
    const name =
      typeof skill === 'string'
        ? skill.trim()
        : typeof skill?.name === 'string'
          ? skill.name.trim()
          : '';
    if (name) slashCommands.add(name);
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

  if (Array.isArray(manifest?.mcpServers)) {
    for (const srv of manifest.mcpServers) {
      if (!isPlainObject(srv) || typeof srv.serverName !== 'string' || !srv.serverName.trim()) continue;
      const serverName = srv.serverName.trim();
      mcpServers.add(serverName);
      if (Array.isArray(srv.declaredTools)) {
        for (const t of srv.declaredTools) {
          if (isPlainObject(t) && typeof t.name === 'string' && t.name.trim()) {
            tools.add(formatMcpPublicToolName(serverName, t.name.trim()));
          }
        }
      }
    }
  }

  return {
    tools: [...tools],
    presets: [...presets],
    slashCommands: [...slashCommands],
    navSlots: [...navSlots],
    reportPresets: [...reportPresets],
    stageActions: [...stageActions],
    stageViews: [...stageViews],
    mcpServers: [...mcpServers],
  };
}

export function detectSymbolCollisions({
  candidateManifest,
  candidateSkills = null,
  enabledManifests = [],
  baseSymbols = BASE_RESERVED_SYMBOLS,
}) {
  const candidate = extractDeclaredSymbols(candidateManifest, { skills: candidateSkills });
  const collisions = [];

  const categories = [
    ['tools', 'dsh_tool'],
    ['presets', 'preset'],
    ['slashCommands', 'slash_command'],
    ['navSlots', 'nav_slot'],
    ['reportPresets', 'report_preset'],
    ['stageActions', 'stage_action'],
    ['stageViews', 'stage_view'],
    ['mcpServers', 'mcp_server'],
  ];

  for (const [field, kind] of categories) {
    const baseSet = new Set(baseSymbols[field] || []);
    for (const sym of candidate[field]) {
      if (baseSet.has(sym)) {
        collisions.push({ kind, symbol: sym, owner: 'base' });
      } else if (field === 'slashCommands' && getReservedSkillNameReason(sym) !== null) {
        collisions.push({ kind, symbol: sym, owner: 'base' });
      }
    }
    for (const entry of enabledManifests) {
      const other = isPlainObject(entry?.manifest) ? entry.manifest : entry;
      const otherSkillList = isPlainObject(entry?.manifest) && Array.isArray(entry.skills) ? entry.skills : null;
      if (!other || other.packId === candidateManifest.packId) continue;
      const otherExtracted = extractDeclaredSymbols(other, { skills: otherSkillList });
      const otherSymbols = new Set(otherExtracted[field]);
      for (const sym of candidate[field]) {
        if (otherSymbols.has(sym)) {
          collisions.push({ kind, symbol: sym, owner: other.packId });
        }
      }
    }
  }

  // Prevent cross-pack tool squatting on another pack's `mcp__<serverName>__*` namespace
  for (const entry of enabledManifests) {
    const other = isPlainObject(entry?.manifest) ? entry.manifest : entry;
    const otherSkillList = isPlainObject(entry?.manifest) && Array.isArray(entry.skills) ? entry.skills : null;
    if (!other || other.packId === candidateManifest.packId) continue;
    const otherExtracted = extractDeclaredSymbols(other, { skills: otherSkillList });
    const otherMcpSet = new Set(otherExtracted.mcpServers);
    const candidateMcpSet = new Set(candidate.mcpServers);
    for (const toolName of candidate.tools) {
      const m = /^mcp__([A-Za-z0-9_-]{1,32})__/.exec(toolName);
      if (m && otherMcpSet.has(m[1]) && !candidateMcpSet.has(m[1])) {
        collisions.push({ kind: 'mcp_tool_namespace', symbol: toolName, owner: other.packId });
      }
    }
    for (const otherTool of otherExtracted.tools) {
      const m = /^mcp__([A-Za-z0-9_-]{1,32})__/.exec(otherTool);
      if (m && candidateMcpSet.has(m[1]) && !otherMcpSet.has(m[1])) {
        collisions.push({ kind: 'mcp_tool_namespace', symbol: otherTool, owner: other.packId });
      }
    }
  }

  return {
    ok: collisions.length === 0,
    collisions,
  };
}

export function summarizePackCapabilities(
  manifest,
  sha256Map = {},
  { resolvedSkills = null, resolvedQuickTasks = null, warnings = null } = {},
) {
  const effectiveSkills = Array.isArray(resolvedSkills)
    ? resolvedSkills
    : Array.isArray(manifest.skills)
      ? manifest.skills
      : [];
  const effectiveQuickTasks = Array.isArray(resolvedQuickTasks)
    ? resolvedQuickTasks
    : Array.isArray(manifest.quickTasks)
      ? manifest.quickTasks
      : [];
  const symbols = extractDeclaredSymbols(manifest, { skills: effectiveSkills });
  const skillMounting = isPlainObject(manifest.domainMode)
    ? (manifest.domainMode.skillMounting || 'dynamic')
    : 'static';
  const capabilities = computeDomainModeStaticCapabilities({
    skillMounting,
    skills: effectiveSkills,
    quickTasks: effectiveQuickTasks,
    mcpServers: manifest.mcpServers,
  });
  const redactionGatedQuickTasks = effectiveQuickTasks
    .filter((qt) => qt && qt.redactionGate === true && typeof qt.id === 'string')
    .map((qt) => qt.id);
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
    skillsIndex: typeof manifest.skillsIndex === 'string' ? manifest.skillsIndex : null,
    quickTasksIndex: typeof manifest.quickTasksIndex === 'string' ? manifest.quickTasksIndex : null,
    ...(redactionGatedQuickTasks.length > 0 ? { redactionGatedQuickTasks } : {}),
    capabilities,
    hasDshPlugin: Boolean(manifest.dshPlugin?.entry),
    hasSidecar: Boolean(manifest.sidecar),
    tools: symbols.tools,
    presets: symbols.presets,
    slashCommands: symbols.slashCommands,
    navSlots: symbols.navSlots,
    reportPresets: symbols.reportPresets,
    stageActions: symbols.stageActions,
    stageViews: symbols.stageViews,
    mcpServers: symbols.mcpServers,
    ...(Array.isArray(warnings) && warnings.length > 0 ? { warnings } : {}),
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
