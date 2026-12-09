/**
 * D6 Domain Pack Controller: boot compatibility prechecks, overlay contributions,
 * isolated panel asset serving, local archive import and dataset binding,
 * and sidecar supervision orchestration.
 */
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseConfinedAssetPathname,
} from '../../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
} from '../../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  buildDomainPackCredentialRef,
  computeDomainModeStaticCapabilities,
} from '../../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import {
  BASE_RESERVED_SYMBOLS,
  detectSymbolCollisions,
  PACK_ID_RE,
  sha256Hex,
  summarizePackCapabilities,
  validateAndVerifyPackEntries,
} from './manifest-validator.mjs';
import {
  assertSafeDatasetDirectory,
  getPackVersionDir,
  installVerifiedPack,
  loadPackBindings,
  loadPacksState,
  readConfinedRootAsset,
  readInstalledPackMetadata,
  resolveSafePackAsset,
  savePackBindings,
  savePacksState,
  validateDatasetRequirement,
} from './pack-manager.mjs';
import { checkPackCompatibility } from './semver-contract.mjs';
import { createSidecarSupervisor } from './sidecar-supervisor.mjs';
import { parseZipArchive } from './zip-archive.mjs';

function normalizeErrorResponse(err, fallbackCode = 'ERR_DOMAIN_PACK') {
  return {
    ok: false,
    code: typeof err?.code === 'string' ? err.code : fallbackCode,
    error: err instanceof Error ? err.message : String(err),
  };
}

function normalizePackOptionalCredentials(packId, resolvedOptionalCredentials = [], resolvedMcpServers = []) {
  const byEnv = new Map();
  for (const c of resolvedOptionalCredentials || []) {
    byEnv.set(c.envVar, { ...c, credentialRef: buildDomainPackCredentialRef(packId, c.envVar) });
  }
  for (const srv of resolvedMcpServers || []) {
    for (const c of srv.optionalCredentials || []) {
      if (!byEnv.has(c.envVar)) {
        byEnv.set(c.envVar, { ...c, credentialRef: buildDomainPackCredentialRef(packId, c.envVar) });
      }
    }
  }
  return [...byEnv.values()];
}

function resolvePersistedMcpServerState(srv, savedStateMap = {}) {
  const saved = savedStateMap && typeof savedStateMap === 'object' ? savedStateMap[srv.serverName] : null;
  if (srv.requiresRemoteAuthorization) {
    const sameUrl = Boolean(
      saved &&
      saved.remoteAuthorized === true &&
      typeof saved.authorizedUrl === 'string' &&
      saved.authorizedUrl === srv.url,
    );
    const remoteAuthorized = sameUrl;
    const enabled = remoteAuthorized && saved?.enabled === true;
    return {
      enabled,
      remoteAuthorized,
      authorizedUrl: remoteAuthorized ? srv.url : null,
      active: remoteAuthorized && enabled,
    };
  }
  const enabled = saved?.enabled !== false;
  return {
    enabled,
    remoteAuthorized: false,
    authorizedUrl: null,
    active: enabled,
  };
}

function buildNextMcpServerStateMap(validatedMcpServers, existingStateMap = {}) {
  const now = new Date().toISOString();
  const next = {};
  for (const srv of validatedMcpServers) {
    const resolved = resolvePersistedMcpServerState(srv, existingStateMap);
    const prev = existingStateMap && typeof existingStateMap === 'object' ? existingStateMap[srv.serverName] : null;
    next[srv.serverName] = {
      enabled: resolved.enabled,
      remoteAuthorized: resolved.remoteAuthorized,
      authorizedUrl: resolved.authorizedUrl,
      updatedAt: typeof prev?.updatedAt === 'string' && prev.authorizedUrl === resolved.authorizedUrl && prev.enabled === resolved.enabled
        ? prev.updatedAt
        : now,
    };
  }
  return next;
}

function summarizeMcpServersForUi(packId, resolvedMcpServers = [], savedStateMap = {}) {
  const servers = Array.isArray(resolvedMcpServers) ? resolvedMcpServers : [];
  return servers.map((srv) => {
    const state = resolvePersistedMcpServerState(srv, savedStateMap);
    const declaredTools = Array.isArray(srv.declaredTools) ? srv.declaredTools : [];
    const readOnlyToolCount = declaredTools.filter((t) => t.readOnly === true).length;
    return {
      serverName: srv.serverName,
      transport: srv.transport,
      endpointScope: srv.endpointScope,
      requiresRemoteAuthorization: srv.requiresRemoteAuthorization,
      ...(srv.runtime ? { runtime: srv.runtime } : {}),
      ...(srv.url ? { url: srv.url } : {}),
      ...(srv.description ? { description: srv.description } : {}),
      readOnly: srv.readOnly,
      declaredToolCount: declaredTools.length,
      readOnlyToolCount,
      enabled: state.enabled,
      remoteAuthorized: state.remoteAuthorized,
      active: state.active,
      optionalCredentials: (srv.optionalCredentials || []).map((c) => ({
        envVar: c.envVar,
        label: c.label,
        ...(c.description ? { description: c.description } : {}),
        required: false,
        credentialRef: buildDomainPackCredentialRef(packId, c.envVar),
      })),
    };
  });
}

function buildRuntimeMcpServersForOverlay(
  packId,
  resolvedMcpServers = [],
  resolvedOptionalCredentials = [],
  savedStateMap = {},
) {
  const servers = Array.isArray(resolvedMcpServers) ? resolvedMcpServers : [];
  const packLevelCreds = Array.isArray(resolvedOptionalCredentials) ? resolvedOptionalCredentials : [];

  return servers.map((srv) => {
    const state = resolvePersistedMcpServerState(srv, savedStateMap);
    const credMap = new Map();
    for (const c of [...packLevelCreds, ...(srv.optionalCredentials || [])]) {
      credMap.set(c.envVar, {
        envVar: c.envVar,
        label: c.label,
        ...(c.description ? { description: c.description } : {}),
        required: false,
        credentialRef: buildDomainPackCredentialRef(packId, c.envVar),
      });
    }
    return {
      serverName: srv.serverName,
      transport: srv.transport,
      endpointScope: srv.endpointScope,
      requiresRemoteAuthorization: srv.requiresRemoteAuthorization,
      readOnly: srv.readOnly,
      ...(srv.description ? { description: srv.description } : {}),
      ...(srv.runtime ? { runtime: srv.runtime } : {}),
      ...(srv.entry ? { entry: srv.entry } : {}),
      ...(Array.isArray(srv.args) && srv.args.length > 0 ? { args: [...srv.args] } : {}),
      ...(srv.url ? { url: srv.url } : {}),
      ...(srv.headers ? { headers: { ...srv.headers } } : {}),
      ...(Array.isArray(srv.declaredTools) && srv.declaredTools.length > 0
        ? { declaredTools: srv.declaredTools.map((t) => ({ ...t })) }
        : {}),
      ...(credMap.size > 0 ? { optionalCredentials: [...credMap.values()] } : {}),
      ...(srv.toolCallTimeoutMs !== undefined ? { toolCallTimeoutMs: srv.toolCallTimeoutMs } : {}),
      ...(srv.maxInstructionBytes !== undefined ? { maxInstructionBytes: srv.maxInstructionBytes } : {}),
      enabled: state.enabled,
      remoteAuthorized: state.remoteAuthorized,
      active: state.active,
    };
  });
}

function buildOverlayExtensionEntry(
  packId,
  {
    manifest,
    versionDir,
    resolvedSkills = [],
    resolvedQuickTasks = [],
    resolvedMcpServers = [],
    resolvedOptionalCredentials = [],
    resolvedReportPresets = [],
    resolvedStageActions = [],
    resolvedStageViews = [],
    resolvedWorkflowHooks = null,
  },
  { mcpServerState = {} } = {},
) {
  const ext = manifest.workbenchExtensions || {};
  const extensionModulePath = ext.extensionModule
    ? join(versionDir, ext.extensionModule)
    : undefined;

  const ledgerRoutes = [];
  if (Array.isArray(ext.ledgerRoutes)) {
    for (const r of ext.ledgerRoutes) {
      if (typeof r === 'string' && r.trim()) {
        ledgerRoutes.push(r.trim());
      } else if (r && typeof r === 'object' && typeof r.id === 'string') {
        ledgerRoutes.push({
          ...r,
          isolatedPanelUrl: r.isolatedPanelUrl || `/domain-packs/${packId}/index.html`,
        });
      }
    }
  } else if (Array.isArray(manifest.isolatedPanels)) {
    for (const p of manifest.isolatedPanels) {
      ledgerRoutes.push({
        id: p.routeId || p.id,
        labelZh: p.labelZh || p.title || p.id,
        labelEn: p.labelEn || p.title || p.id,
        isolatedPanelUrl: `/domain-packs/${packId}/${(p.entry || 'panel/index.html').replace(/^panel\//, '')}`,
      });
    }
  }

  const domainMode = manifest.domainMode && typeof manifest.domainMode === 'object'
    ? {
        presetId: manifest.domainMode.presetId.trim(),
        name: manifest.domainMode.name.trim(),
        description: manifest.domainMode.description.trim(),
        ...(typeof manifest.domainMode.order === 'number' ? { order: manifest.domainMode.order } : {}),
        basePreset: manifest.domainMode.basePreset || 'standard',
        skillMounting: manifest.domainMode.skillMounting || 'dynamic',
        ...(typeof manifest.domainMode.environmentNote === 'string' && manifest.domainMode.environmentNote.trim()
          ? { environmentNote: manifest.domainMode.environmentNote }
          : {}),
      }
    : null;
  const presets = domainMode ? [domainMode.presetId] : [];

  const mcpServersRuntime = buildRuntimeMcpServersForOverlay(
    packId,
    resolvedMcpServers,
    resolvedOptionalCredentials,
    mcpServerState,
  );
  const capabilities = computeDomainModeStaticCapabilities({
    skillMounting: domainMode?.skillMounting || 'static',
    skills: resolvedSkills,
    quickTasks: resolvedQuickTasks,
    mcpServers: mcpServersRuntime,
  });

  const skillsIndexPath = typeof manifest.skillsIndex === 'string' && manifest.skillsIndex.trim()
    ? manifest.skillsIndex.trim()
    : undefined;
  const quickTasksIndexPath = typeof manifest.quickTasksIndex === 'string' && manifest.quickTasksIndex.trim()
    ? manifest.quickTasksIndex.trim()
    : undefined;
  const legacySlashSkills =
    resolvedSkills.length === 0 && Array.isArray(ext.slashSkills) && ext.slashSkills.length > 0
      ? ext.slashSkills
      : [];
  const declaredDatasetSlots = Array.isArray(manifest.dataRequirements)
    ? Array.from(
        new Set(
          manifest.dataRequirements
            .filter((r) => r && typeof r === 'object' && typeof r.id === 'string' && r.id.trim())
            .map((r) => r.id.trim()),
        ),
      )
    : [];
  const requiredDatasetSlots = Array.isArray(manifest.dataRequirements)
    ? Array.from(
        new Set(
          manifest.dataRequirements
            .filter((r) => r && typeof r === 'object' && r.required !== false && typeof r.id === 'string' && r.id.trim())
            .map((r) => r.id.trim()),
        ),
      )
    : [];

  return {
    id: packId,
    name: manifest.name || packId,
    packVersionDir: versionDir,
    declaredDatasetSlots,
    ...(requiredDatasetSlots.length > 0 ? { requiredDatasetSlots } : {}),
    ...(extensionModulePath
      ? {
          extensionModuleUrl: `/thoughtdag/domain-packs/${packId}/extension.mjs`,
          extensionBundlePath: extensionModulePath,
        }
      : {}),
    ledgerRoutes,
    presets,
    ...(domainMode ? { domainMode } : {}),
    ...(skillsIndexPath ? { skillsIndexPath } : {}),
    ...(!skillsIndexPath && resolvedSkills.length > 0 ? { inlineSkills: resolvedSkills } : {}),
    ...(legacySlashSkills.length > 0 ? { slashSkills: legacySlashSkills } : {}),
    ...(quickTasksIndexPath ? { quickTasksIndexPath } : {}),
    ...(!quickTasksIndexPath && resolvedQuickTasks.length > 0 ? { inlineQuickTasks: resolvedQuickTasks } : {}),
    ...(mcpServersRuntime.length > 0 ? { mcpServers: mcpServersRuntime } : {}),
    ...(domainMode || resolvedSkills.length > 0 || resolvedQuickTasks.length > 0 || mcpServersRuntime.length > 0
      ? { capabilities }
      : {}),
    ...(resolvedReportPresets.length > 0 ? { reportPresets: resolvedReportPresets } : {}),
    ...(resolvedStageActions.length > 0 ? { stageActions: resolvedStageActions } : {}),
    ...(resolvedStageViews.length > 0 ? { stageViews: resolvedStageViews } : {}),
    ...(resolvedWorkflowHooks ? { workflowHooks: resolvedWorkflowHooks } : {}),
    protocolPresets: ext.protocolPresets && typeof ext.protocolPresets === 'object'
      ? { ...ext.protocolPresets }
      : {},
  };
}

export function createDomainPackController({
  dirs: initialDirs = null,
  hostContractVersion = DESKTOP_HOST_CONTRACT_VERSION,
  pythonMinor = DESKTOP_PYTHON_MINOR,
  baseSymbols = BASE_RESERVED_SYMBOLS,
  sidecarSupervisor = createSidecarSupervisor(),
} = {}) {
  let activeDirs = initialDirs;
  let safeModeActive = false;
  let runtimePacks = new Map();
  let bootBanners = [];
  let overlayContribution = { domainExtensions: [], extraPatches: [], domainPackBindings: {} };
  const statusEmitter = new EventEmitter();

  if (sidecarSupervisor && typeof sidecarSupervisor.on === 'function') {
    sidecarSupervisor.on('status-changed', (ev) => {
      statusEmitter.emit('status-changed', { source: 'sidecar', ...ev });
    });
  }

  function emitStatusChanged(payload = {}) {
    statusEmitter.emit('status-changed', payload);
  }

  function summarizeDataRequirements(rawReqs) {
    if (!Array.isArray(rawReqs)) return [];
    return rawReqs
      .filter((r) => r && typeof r === 'object' && typeof r.id === 'string' && r.id.trim())
      .map((r) => ({
        id: r.id.trim(),
        required: r.required !== false,
        ...(typeof r.description === 'string' && r.description.trim() ? { description: r.description.trim() } : {}),
        ...(typeof r.versionFile === 'string' && r.versionFile.trim() ? { versionFile: r.versionFile.trim() } : {}),
        ...(r.expectedSchemaVersion !== undefined && r.expectedSchemaVersion !== null
          ? { expectedSchemaVersion: String(r.expectedSchemaVersion) }
          : {}),
      }));
  }

  function summarizeDomainMode(rawDm) {
    if (!rawDm || typeof rawDm !== 'object' || typeof rawDm.presetId !== 'string') return null;
    return {
      presetId: rawDm.presetId,
      name: rawDm.name || rawDm.presetId,
      description: rawDm.description || '',
      ...(typeof rawDm.order === 'number' ? { order: rawDm.order } : {}),
      basePreset: rawDm.basePreset || 'standard',
      skillMounting: rawDm.skillMounting || 'dynamic',
    };
  }

  function requireDirs() {
    if (!activeDirs?.packagesDir) {
      throw new Error('DomainPackController directories are not configured');
    }
    return activeDirs;
  }

  async function readStateAndBindings() {
    const dirs = requireDirs();
    const [state, bindingsState] = await Promise.all([
      loadPacksState(dirs.packagesDir),
      loadPackBindings(dirs.packagesDir),
    ]);
    return { dirs, state, bindingsState };
  }

  function buildSummariesFromState(state, bindingsState) {
    const list = [];
    for (const [packId, record] of Object.entries(state.packs || {})) {
      const runtime = runtimePacks.get(packId);
      const packBindings = bindingsState.bindings?.[packId] || {};
      const dataRequirements = runtime?.manifest?.dataRequirements
        ? summarizeDataRequirements(runtime.manifest.dataRequirements)
        : summarizeDataRequirements(record.dataRequirements);
      const domainMode = runtime?.manifest?.domainMode
        ? summarizeDomainMode(runtime.manifest.domainMode)
        : summarizeDomainMode(record.domainMode);
      const mcpServerState = record.mcpServerState && typeof record.mcpServerState === 'object'
        ? record.mcpServerState
        : {};
      const mcpServers = runtime?.manifest
        ? summarizeMcpServersForUi(packId, runtime.resolvedMcpServers, mcpServerState)
        : Array.isArray(record.mcpServers)
          ? record.mcpServers.map((srv) => {
              const resolved = resolvePersistedMcpServerState(srv, mcpServerState);
              return {
                ...srv,
                enabled: resolved.enabled,
                remoteAuthorized: resolved.remoteAuthorized,
                active: resolved.active,
              };
            })
          : [];
      const optionalCredentials = runtime?.manifest
        ? normalizePackOptionalCredentials(
            packId,
            runtime.resolvedOptionalCredentials,
            runtime.resolvedMcpServers,
          )
        : Array.isArray(record.optionalCredentials)
          ? record.optionalCredentials
          : [];
      list.push({
        packId,
        name: runtime?.manifest?.name || record.name || packId,
        enabled: record.enabled !== false,
        activeVersion: record.activeVersion || null,
        pendingRestart: Boolean(record.pendingRestart),
        status: runtime?.status || (record.enabled === false ? 'disabled' : 'pending_restart'),
        statusReason: runtime?.reason || null,
        bindings: packBindings,
        validatedBindings: runtime?.validatedBindings ? { ...runtime.validatedBindings } : {},
        dataRequirements,
        domainMode,
        mcpServers,
        optionalCredentials,
        optionalDataMismatches: runtime?.optionalMismatches ? [...runtime.optionalMismatches] : [],
        sidecarStatus: sidecarSupervisor?.getStatus?.(packId) || null,
      });
    }
    return list;
  }

  async function collectEnabledManifests(dirs, state, excludePackId = null) {
    const manifests = [];
    for (const [otherId, rec] of Object.entries(state.packs || {})) {
      if (otherId === excludePackId) continue;
      if (rec.enabled === false || !rec.activeVersion) continue;
      try {
        const meta = await readInstalledPackMetadata(dirs.packagesDir, otherId, rec.activeVersion);
        manifests.push({ manifest: meta.manifest, skills: meta.resolvedSkills });
      } catch {
        /* ignore unreadable or corrupt peer pack during static scan (boot also disables it) */
      }
    }
    return manifests;
  }

  async function prepareForBoot({ dirs = activeDirs, appVersion = null, safeMode = false } = {}) {
    if (dirs) activeDirs = dirs;
    const currentDirs = requireDirs();
    safeModeActive = Boolean(safeMode);
    runtimePacks = new Map();
    bootBanners = [];
    overlayContribution = { domainExtensions: [], extraPatches: [], domainPackBindings: {} };

    const [state, bindingsState] = await Promise.all([
      loadPacksState(currentDirs.packagesDir),
      loadPackBindings(currentDirs.packagesDir),
    ]);

    let stateDirty = false;
    for (const record of Object.values(state.packs)) {
      if (record.pendingRestart) {
        record.pendingRestart = false;
        stateDirty = true;
      }
    }
    if (stateDirty) {
      await savePacksState(currentDirs.packagesDir, state);
    }

    if (safeModeActive) {
      const packCount = Object.keys(state.packs).length;
      if (packCount > 0) {
        bootBanners.push({
          packId: '*',
          level: 'info',
          code: 'safe_mode_disabled',
          message: `Safe mode active: ${packCount} domain pack(s) disabled for this session.`,
        });
      }
      for (const [packId] of Object.entries(state.packs)) {
        runtimePacks.set(packId, {
          packId,
          status: 'safe_mode_disabled',
          reason: 'Safe mode disabled all domain packs',
          manifest: null,
          versionDir: null,
          skipSidecar: true,
        });
      }
      return {
        safeMode: true,
        packs: buildSummariesFromState(state, bindingsState),
        banners: [...bootBanners],
      };
    }

    const admittedManifests = [];
    const domainExtensions = [];
    const extraPatches = [];
    const domainPackBindings = {};

    for (const [packId, record] of Object.entries(state.packs)) {
      if (record.enabled === false) {
        runtimePacks.set(packId, {
          packId,
          status: 'disabled',
          reason: 'Disabled by user',
          manifest: null,
          versionDir: null,
          skipSidecar: true,
        });
        continue;
      }

      if (!record.activeVersion) {
        runtimePacks.set(packId, {
          packId,
          status: 'corrupt_disabled',
          reason: 'No activeVersion recorded',
          manifest: null,
          versionDir: null,
          skipSidecar: true,
        });
        continue;
      }

      const versionDir = getPackVersionDir(currentDirs.packagesDir, packId, record.activeVersion);
      let installedMeta;
      try {
        installedMeta = await readInstalledPackMetadata(currentDirs.packagesDir, packId, record.activeVersion);
      } catch (err) {
        const reason = `Failed to load manifest: ${err.message}`;
        runtimePacks.set(packId, {
          packId,
          status: 'corrupt_disabled',
          reason,
          manifest: null,
          versionDir,
          skipSidecar: true,
        });
        bootBanners.push({ packId, level: 'error', code: 'corrupt_disabled', message: reason });
        continue;
      }

      const {
        manifest,
        resolvedSkills,
        resolvedMcpServers,
        resolvedOptionalCredentials,
        versionDir: resolvedVersionDir,
      } = installedMeta;

      const compat = checkPackCompatibility({
        manifest,
        hostContractVersion,
        pythonMinor,
        appVersion,
      });
      if (!compat.compatible) {
        const reason = compat.reasons.join('; ');
        runtimePacks.set(packId, {
          packId,
          status: 'incompatible_disabled',
          reason,
          manifest,
          resolvedMcpServers,
          resolvedOptionalCredentials,
          versionDir: resolvedVersionDir,
          skipSidecar: true,
        });
        bootBanners.push({
          packId,
          level: 'warning',
          code: 'incompatible_disabled',
          message: `Domain pack "${manifest.name || packId}" is incompatible with this host (${reason}).`,
        });
        continue;
      }

      const collisionRes = detectSymbolCollisions({
        candidateManifest: manifest,
        candidateSkills: resolvedSkills,
        enabledManifests: admittedManifests,
        baseSymbols,
      });
      if (!collisionRes.ok) {
        const reason = collisionRes.collisions
          .map((c) => `${c.kind}:${c.symbol} (conflicts with ${c.owner})`)
          .join(', ');
        runtimePacks.set(packId, {
          packId,
          status: 'conflict_disabled',
          reason,
          manifest,
          resolvedMcpServers,
          resolvedOptionalCredentials,
          versionDir: resolvedVersionDir,
          skipSidecar: true,
        });
        bootBanners.push({
          packId,
          level: 'error',
          code: 'conflict_disabled',
          message: `Domain pack "${manifest.name || packId}" disabled due to symbol collision: ${reason}`,
        });
        continue;
      }

      admittedManifests.push({ manifest, skills: resolvedSkills });

      // Validate dataset requirements:
      // - required slots missing/mismatch skip sidecar without blocking canvas
      // - bound optional slots are validated; failures do not block sidecar, are excluded from active bindings,
      //   and emit an `optional_data_mismatch` warning banner (ADR-0017)
      const packBindings = bindingsState.bindings?.[packId] || {};
      const validatedBindings = {};
      const optionalMismatches = [];
      let dataStatus = 'ready';
      let dataReason = null;
      if (Array.isArray(manifest.dataRequirements)) {
        for (const req of manifest.dataRequirements) {
          const isRequired = req.required !== false;
          const rawBinding = packBindings[req.id];
          if (isRequired) {
            const validation = await validateDatasetRequirement(req, rawBinding);
            if (validation.ok) {
              validatedBindings[req.id] = {
                path: validation.resolvedPath,
                schemaVersion: validation.schemaVersion ?? null,
                required: true,
              };
            } else {
              if (dataStatus === 'ready' || validation.status === 'data_mismatch') {
                dataStatus = validation.status;
                dataReason = validation.reason;
              }
            }
          } else if (rawBinding && typeof rawBinding.directoryPath === 'string' && rawBinding.directoryPath.trim()) {
            const validation = await validateDatasetRequirement(req, rawBinding);
            if (validation.ok) {
              validatedBindings[req.id] = {
                path: validation.resolvedPath,
                schemaVersion: validation.schemaVersion ?? null,
                required: false,
              };
            } else {
              optionalMismatches.push({
                requirementId: req.id,
                status: validation.status,
                reason: validation.reason,
              });
            }
          }
        }
      }

      const skipSidecar = dataStatus !== 'ready' || !manifest.sidecar;
      if (dataStatus !== 'ready') {
        bootBanners.push({
          packId,
          level: 'warning',
          code: dataStatus,
          message: `Domain pack "${manifest.name || packId}" data check (${dataStatus}): ${dataReason}`,
        });
      }
      for (const mismatch of optionalMismatches) {
        bootBanners.push({
          packId,
          level: 'warning',
          code: 'optional_data_mismatch',
          requirementId: mismatch.requirementId,
          message: `Domain pack "${manifest.name || packId}" optional dataset "${mismatch.requirementId}" failed validation and was excluded: ${mismatch.reason}`,
        });
      }

      domainPackBindings[packId] = validatedBindings;

      runtimePacks.set(packId, {
        packId,
        status: dataStatus,
        reason: dataReason,
        manifest,
        resolvedMcpServers,
        resolvedOptionalCredentials,
        versionDir: resolvedVersionDir,
        bindings: packBindings,
        validatedBindings,
        optionalMismatches,
        skipSidecar,
      });

      if (
        manifest.domainMode ||
        manifest.workbenchExtensions ||
        manifest.isolatedPanels ||
        manifest.skills ||
        manifest.skillsIndex ||
        manifest.quickTasks ||
        manifest.quickTasksIndex ||
        manifest.mcpServers ||
        manifest.examples ||
        manifest.recordValidators ||
        manifest.workflowHooks
      ) {
        domainExtensions.push(
          buildOverlayExtensionEntry(packId, installedMeta, {
            mcpServerState: record.mcpServerState || {},
          }),
        );
      }
      if (manifest.dshPlugin?.entry) {
        const pluginAbs = join(resolvedVersionDir, manifest.dshPlugin.entry);
        extraPatches.push({
          insert: [
            {
              id: manifest.dshPlugin.pluginId || `domain-pack-${packId}`,
              name: pathToFileURL(pluginAbs).href,
              config: {
                ...(manifest.dshPlugin.config || {}),
                packId,
                packDir: resolvedVersionDir,
                bindings: validatedBindings,
                dataReady: dataStatus === 'ready',
                examples: manifest.examples || [],
                skills: resolvedSkills,
                recordValidators: manifest.recordValidators || [],
              },
            },
          ],
        });
      }
    }

    overlayContribution = { domainExtensions, extraPatches, domainPackBindings };
    emitStatusChanged({ source: 'boot' });
    return {
      safeMode: false,
      packs: buildSummariesFromState(state, bindingsState),
      banners: [...bootBanners],
    };
  }

  function getOverlayContribution() {
    const clonedBindings = {};
    for (const [packId, slots] of Object.entries(overlayContribution.domainPackBindings || {})) {
      clonedBindings[packId] = Object.fromEntries(
        Object.entries(slots || {}).map(([slotId, slot]) => [slotId, { ...slot }]),
      );
    }
    return {
      domainExtensions: [...overlayContribution.domainExtensions],
      extraPatches: [...overlayContribution.extraPatches],
      domainPackBindings: clonedBindings,
    };
  }

  const DISABLED_RUNTIME_STATUSES = new Set([
    'disabled',
    'incompatible_disabled',
    'conflict_disabled',
    'corrupt_disabled',
    'safe_mode_disabled',
  ]);

  async function resolvePanelAsset(packId, relPath) {
    if (safeModeActive) return null;
    if (typeof packId !== 'string' || !PACK_ID_RE.test(packId)) return null;
    const runtime = runtimePacks.get(packId);
    if (!runtime || !runtime.versionDir) return null;
    if (DISABLED_RUNTIME_STATUSES.has(runtime.status)) {
      return null;
    }
    return resolveSafePackAsset({
      versionDir: runtime.versionDir,
      panelSubdir: 'panel',
      relPath,
    });
  }

  async function resolveConfinedAsset(
    rawPathname,
    { resolveWorkspaceRootById = null, headOnly = false, parsedRoute = null } = {},
  ) {
    const parsed = parsedRoute || parseConfinedAssetPathname(rawPathname);
    if (!parsed || !parsed.ok) {
      return {
        ok: false,
        status: parsed?.status || 400,
        reason: parsed?.reason || 'invalid_route',
      };
    }
    if (safeModeActive) {
      return { ok: false, status: 403, reason: 'safe_mode_active' };
    }
    const runtime = runtimePacks.get(parsed.packId);
    if (!runtime) {
      return { ok: false, status: 404, reason: 'pack_not_found' };
    }
    if (DISABLED_RUNTIME_STATUSES.has(runtime.status)) {
      return { ok: false, status: 403, reason: 'pack_disabled' };
    }
    if (!runtime.versionDir) {
      return { ok: false, status: 404, reason: 'pack_unavailable' };
    }

    if (parsed.kind === 'panel') {
      const res = await readConfinedRootAsset({
        rootDir: join(runtime.versionDir, 'panel'),
        segments: parsed.segments,
        mimeType: parsed.mimeType,
        maxBytes: parsed.maxBytes,
        headOnly,
      });
      return { ...res, kind: 'panel', sandboxCsp: false };
    }

    if (parsed.kind === 'dataset') {
      const declaredSlots = new Set(
        Array.isArray(runtime.manifest?.dataRequirements)
          ? runtime.manifest.dataRequirements
              .map((req) => (typeof req?.id === 'string' ? req.id.trim() : ''))
              .filter(Boolean)
          : [],
      );
      if (!declaredSlots.has(parsed.slotId)) {
        return { ok: false, status: 403, reason: 'undeclared_dataset_slot' };
      }
      const validated = runtime.validatedBindings?.[parsed.slotId];
      if (!validated || typeof validated.path !== 'string' || !validated.path.trim()) {
        return { ok: false, status: 403, reason: 'dataset_slot_unverified' };
      }
      const res = await readConfinedRootAsset({
        rootDir: validated.path,
        segments: parsed.segments,
        mimeType: parsed.mimeType,
        maxBytes: parsed.maxBytes,
        headOnly,
      });
      return { ...res, kind: 'dataset', sandboxCsp: true };
    }

    if (parsed.kind === 'workspace-media' || parsed.kind === 'workspace-scene') {
      if (typeof resolveWorkspaceRootById !== 'function') {
        return { ok: false, status: 403, reason: 'workspace_resolver_unavailable' };
      }
      let workspaceRoot = null;
      try {
        workspaceRoot = await resolveWorkspaceRootById(parsed.workspaceId);
      } catch {
        workspaceRoot = null;
      }
      if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
        return { ok: false, status: 404, reason: 'workspace_not_found' };
      }
      const res = await readConfinedRootAsset({
        rootDir: workspaceRoot,
        segments: parsed.segments,
        mimeType: parsed.mimeType,
        maxBytes: parsed.maxBytes,
        headOnly,
      });
      return { ...res, kind: parsed.kind, sandboxCsp: true };
    }

    return { ok: false, status: 404, reason: 'unsupported_route_kind' };
  }

  async function list() {
    const { state, bindingsState } = await readStateAndBindings();
    return {
      ok: true,
      packs: buildSummariesFromState(state, bindingsState),
      banners: [...bootBanners],
      pendingRestart: Object.values(state.packs).some((p) => Boolean(p.pendingRestart)),
      safeMode: safeModeActive,
    };
  }

  async function installValidatedArchiveBuffer(archiveBytes, { confirmed = false, archivePath = null } = {}) {
    const archiveSha256 = sha256Hex(archiveBytes);
    const entries = parseZipArchive(archiveBytes);
    const validated = validateAndVerifyPackEntries(entries);
    const {
      manifest,
      resolvedSkills,
      resolvedQuickTasks,
      resolvedMcpServers = [],
      resolvedOptionalCredentials = [],
      warnings: manifestWarnings = [],
      sha256Map,
    } = validated;

    const { dirs, state } = await readStateAndBindings();
    const enabledManifests = await collectEnabledManifests(dirs, state, manifest.packId);
    const compat = checkPackCompatibility({ manifest, hostContractVersion, pythonMinor });
    const collisionRes = detectSymbolCollisions({
      candidateManifest: manifest,
      candidateSkills: resolvedSkills,
      enabledManifests,
      baseSymbols,
    });
    const summary = summarizePackCapabilities(manifest, sha256Map, {
      resolvedSkills,
      resolvedQuickTasks,
      warnings: manifestWarnings,
    });

    if (confirmed !== true) {
      return {
        ok: true,
        confirmed: false,
        packId: manifest.packId,
        ...(archivePath ? { archivePath } : {}),
        archiveSha256,
        summary,
        compatibility: compat,
        collisions: collisionRes.collisions,
        warnings: [...manifestWarnings],
      };
    }

    if (!compat.compatible) {
      return {
        ok: false,
        code: 'ERR_INCOMPATIBLE_PACK',
        error: compat.reasons.join('; ') || `Pack "${manifest.packId}" is incompatible with host contract ${hostContractVersion}`,
        packId: manifest.packId,
        compatibility: compat,
      };
    }

    if (!collisionRes.ok) {
      return {
        ok: false,
        code: 'ERR_SYMBOL_COLLISION',
        error: `Symbol collision prevents installing ${manifest.packId}`,
        collisions: collisionRes.collisions,
      };
    }

    // Keep the previous files while the running overlay still uses them.
    // Version changes are exposed only through verified local archive import.
    const existing = state.packs[manifest.packId];
    const oldActive = existing?.activeVersion || null;
    const nextPrevious = oldActive && oldActive !== manifest.version
      ? oldActive
      : (existing?.previousVersion || null);

    await installVerifiedPack({
      packagesDir: dirs.packagesDir,
      entries,
      manifest,
      previousVersionToKeep: nextPrevious,
    });

    const nextMcpServerState = buildNextMcpServerStateMap(
      resolvedMcpServers,
      existing?.mcpServerState || {},
    );
    const mcpServersUi = summarizeMcpServersForUi(manifest.packId, resolvedMcpServers, nextMcpServerState);
    const optionalCredentialsUi = normalizePackOptionalCredentials(
      manifest.packId,
      resolvedOptionalCredentials,
      resolvedMcpServers,
    );

    state.packs[manifest.packId] = {
      packId: manifest.packId,
      name: manifest.name,
      enabled: true,
      activeVersion: manifest.version,
      previousVersion: nextPrevious,
      pendingRestart: true,
      installedAt: new Date().toISOString(),
      dataRequirements: summarizeDataRequirements(manifest.dataRequirements),
      domainMode: summarizeDomainMode(manifest.domainMode),
      mcpServers: mcpServersUi,
      mcpServerState: nextMcpServerState,
      optionalCredentials: optionalCredentialsUi,
    };
    await savePacksState(dirs.packagesDir, state);
    emitStatusChanged({ source: 'import', packId: manifest.packId });

    return {
      ok: true,
      confirmed: true,
      packId: manifest.packId,
      ...(archivePath ? { archivePath } : {}),
      activeVersion: manifest.version,
      pendingRestart: true,
      archiveSha256,
      summary,
      compatibility: compat,
      warnings: [...manifestWarnings],
    };
  }

  async function importArchive({ archivePath, confirmed = false } = {}) {
    try {
      if (typeof archivePath !== 'string' || !archivePath.trim()) {
        return { ok: false, code: 'ERR_ARCHIVE_PATH_INVALID', error: 'archivePath is required' };
      }
      const resolvedPath = resolve(archivePath.trim());
      const bytes = await readFile(resolvedPath);
      return await installValidatedArchiveBuffer(bytes, { confirmed, archivePath: resolvedPath });
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_IMPORT_FAILED');
    }
  }

  async function setEnabled({ packId, enabled } = {}) {
    try {
      const { dirs, state } = await readStateAndBindings();
      const record = state.packs[packId];
      if (!record) {
        return { ok: false, code: 'ERR_PACK_NOT_FOUND', error: `Pack not installed: ${String(packId)}` };
      }
      const nextEnabled = Boolean(enabled);
      if (nextEnabled && record.activeVersion) {
        const meta = await readInstalledPackMetadata(dirs.packagesDir, packId, record.activeVersion);
        const enabledManifests = await collectEnabledManifests(dirs, state, packId);
        const collisionRes = detectSymbolCollisions({
          candidateManifest: meta.manifest,
          candidateSkills: meta.resolvedSkills,
          enabledManifests,
          baseSymbols,
        });
        if (!collisionRes.ok) {
          return {
            ok: false,
            code: 'ERR_SYMBOL_COLLISION',
            error: `Cannot enable ${packId} due to symbol collision`,
            collisions: collisionRes.collisions,
          };
        }
      }
      record.enabled = nextEnabled;
      record.pendingRestart = true;
      await savePacksState(dirs.packagesDir, state);
      emitStatusChanged({ source: 'set-enabled', packId, enabled: nextEnabled });
      return { ok: true, packId, enabled: nextEnabled, pendingRestart: true };
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_SET_ENABLED_FAILED');
    }
  }

  async function bindDataset({ packId, requirementId, directoryPath } = {}) {
    try {
      const { dirs, state, bindingsState } = await readStateAndBindings();
      const record = state.packs[packId];
      if (!record || !record.activeVersion) {
        return { ok: false, code: 'ERR_PACK_NOT_FOUND', error: `Pack not installed: ${String(packId)}` };
      }
      if (typeof requirementId !== 'string' || !requirementId.trim()) {
        return { ok: false, code: 'ERR_DATASET_REQUIREMENT_INVALID', error: 'requirementId is required' };
      }
      const { manifest } = await readInstalledPackMetadata(dirs.packagesDir, packId, record.activeVersion);
      const req = Array.isArray(manifest.dataRequirements)
        ? manifest.dataRequirements.find((r) => r.id === requirementId)
        : null;
      if (!req) {
        return {
          ok: false,
          code: 'ERR_DATASET_REQUIREMENT_UNDECLARED',
          error: `Dataset requirement "${requirementId}" is not declared by pack "${packId}"`,
        };
      }

      if (directoryPath === null) {
        if (bindingsState.bindings[packId]) {
          delete bindingsState.bindings[packId][requirementId];
          if (Object.keys(bindingsState.bindings[packId]).length === 0) {
            delete bindingsState.bindings[packId];
          }
        }
        await savePackBindings(dirs.packagesDir, bindingsState);
        record.pendingRestart = true;
        await savePacksState(dirs.packagesDir, state);
        emitStatusChanged({ source: 'bind-dataset', packId, requirementId, unbound: true });
        return {
          ok: true,
          packId,
          requirementId,
          unbound: true,
          binding: null,
          pendingRestart: true,
        };
      }

      const safeDir = await assertSafeDatasetDirectory(directoryPath);
      const nextBinding = {
        directoryPath: safeDir,
        boundAt: new Date().toISOString(),
      };
      const validation = await validateDatasetRequirement(req, nextBinding);
      if (!validation.ok) {
        return {
          ok: false,
          code: validation.status === 'data_mismatch' ? 'ERR_DATASET_MISMATCH' : 'ERR_DATASET_MISSING',
          error: validation.reason,
          packId,
          requirementId,
          validation,
        };
      }

      if (!bindingsState.bindings[packId]) {
        bindingsState.bindings[packId] = {};
      }
      bindingsState.bindings[packId][requirementId] = nextBinding;
      await savePackBindings(dirs.packagesDir, bindingsState);

      record.pendingRestart = true;
      await savePacksState(dirs.packagesDir, state);
      emitStatusChanged({ source: 'bind-dataset', packId, requirementId });

      return {
        ok: true,
        packId,
        requirementId,
        binding: nextBinding,
        validation,
        pendingRestart: true,
      };
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_BIND_DATASET_FAILED');
    }
  }

  async function setMcpServerState({ packId, serverName, enabled, remoteAuthorized } = {}) {
    try {
      const { dirs, state } = await readStateAndBindings();
      const record = state.packs[packId];
      if (!record || !record.activeVersion) {
        return { ok: false, code: 'ERR_PACK_NOT_FOUND', error: `Pack not installed: ${String(packId)}` };
      }
      if (typeof serverName !== 'string' || !serverName.trim()) {
        return { ok: false, code: 'ERR_MCP_SERVER_INVALID', error: 'serverName is required' };
      }
      const cleanServerName = serverName.trim();
      const { resolvedMcpServers } = await readInstalledPackMetadata(
        dirs.packagesDir,
        packId,
        record.activeVersion,
      );
      const target = resolvedMcpServers.find((srv) => srv.serverName === cleanServerName) || null;
      if (!target) {
        return {
          ok: false,
          code: 'ERR_MCP_SERVER_UNDECLARED',
          error: `MCP server "${cleanServerName}" is not declared by pack "${packId}"`,
        };
      }

      const stateMap = record.mcpServerState && typeof record.mcpServerState === 'object'
        ? { ...record.mcpServerState }
        : {};
      const current = resolvePersistedMcpServerState(target, stateMap);

      let nextRemoteAuthorized = current.remoteAuthorized;
      let nextAuthorizedUrl = current.authorizedUrl;
      let nextEnabled = current.enabled;

      if (target.requiresRemoteAuthorization) {
        if (remoteAuthorized === true) {
          nextRemoteAuthorized = true;
          nextAuthorizedUrl = target.url;
        } else if (remoteAuthorized === false) {
          nextRemoteAuthorized = false;
          nextAuthorizedUrl = null;
          nextEnabled = false;
        }
        if (enabled !== undefined) {
          const wantEnabled = Boolean(enabled);
          if (wantEnabled && !nextRemoteAuthorized) {
            return {
              ok: false,
              code: 'ERR_MCP_REMOTE_AUTHORIZATION_REQUIRED',
              error: `Remote HTTPS MCP server "${cleanServerName}" requires explicit remote authorization before enabling`,
            };
          }
          nextEnabled = wantEnabled;
        }
      } else {
        nextRemoteAuthorized = false;
        nextAuthorizedUrl = null;
        if (enabled !== undefined) {
          nextEnabled = Boolean(enabled);
        }
      }

      const nextState = {
        enabled: nextEnabled,
        remoteAuthorized: nextRemoteAuthorized,
        authorizedUrl: nextAuthorizedUrl,
        updatedAt: new Date().toISOString(),
      };
      stateMap[cleanServerName] = nextState;
      record.mcpServerState = stateMap;
      record.mcpServers = summarizeMcpServersForUi(packId, resolvedMcpServers, stateMap);
      record.pendingRestart = true;
      await savePacksState(dirs.packagesDir, state);
      emitStatusChanged({
        source: 'mcp-server-state',
        packId,
        serverName: cleanServerName,
        enabled: nextEnabled,
        remoteAuthorized: nextRemoteAuthorized,
      });

      return {
        ok: true,
        packId,
        serverName: cleanServerName,
        state: {
          ...nextState,
          active: target.requiresRemoteAuthorization ? (nextRemoteAuthorized && nextEnabled) : nextEnabled,
        },
        pendingRestart: true,
      };
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_SET_MCP_SERVER_STATE_FAILED');
    }
  }

  async function startSidecars({ pythonRuntime, hostSupervisor } = {}) {
    if (safeModeActive || !sidecarSupervisor) {
      return { started: [], skipped: [...runtimePacks.keys()], failed: [] };
    }
    const specs = [];
    const skipped = [];
    for (const [packId, runtime] of runtimePacks.entries()) {
      if (runtime.skipSidecar || !runtime.manifest?.sidecar || !runtime.versionDir) {
        skipped.push(packId);
        continue;
      }
      specs.push({
        packId,
        versionDir: runtime.versionDir,
        sidecar: runtime.manifest.sidecar,
        bindings: runtime.validatedBindings || {},
      });
    }
    if (specs.length === 0) {
      return { started: [], skipped, failed: [] };
    }
    return sidecarSupervisor.startAll({ specs, pythonRuntime, hostSupervisor, skipped });
  }

  async function stopAllSidecars() {
    if (sidecarSupervisor) {
      await sidecarSupervisor.stopAll();
    }
  }

  function onStatusChanged(listener) {
    if (typeof listener !== 'function') return () => {};
    statusEmitter.on('status-changed', listener);
    return () => {
      statusEmitter.off('status-changed', listener);
    };
  }

  return {
    prepareForBoot,
    getOverlayContribution,
    resolvePanelAsset,
    resolveConfinedAsset,
    startSidecars,
    stopAllSidecars,
    list,
    importArchive,
    setEnabled,
    bindDataset,
    setMcpServerState,
    onStatusChanged,
  };
}
