/**
 * D6 Domain Pack Controller: boot compatibility prechecks, overlay contributions,
 * isolated panel asset serving, archive import/update/rollback/dataset-binding,
 * and sidecar supervision orchestration.
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
} from '../../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { validateWorkflowHooks } from '../../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs';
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
  readInstalledManifest,
  resolveSafePackAsset,
  savePackBindings,
  savePacksState,
  validateDatasetRequirement,
} from './pack-manager.mjs';
import { checkPackCompatibility, compareSemver, parseSemver } from './semver-contract.mjs';
import { createSidecarSupervisor } from './sidecar-supervisor.mjs';
import { parseZipArchive } from './zip-archive.mjs';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function normalizeErrorResponse(err, fallbackCode = 'ERR_DOMAIN_PACK') {
  return {
    ok: false,
    code: typeof err?.code === 'string' ? err.code : fallbackCode,
    error: err instanceof Error ? err.message : String(err),
  };
}

function buildOverlayExtensionEntry(packId, manifest, versionDir) {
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

  const presetDescriptors = Array.isArray(ext.presets)
    ? ext.presets
        .map((p) =>
          typeof p === 'string'
            ? { id: p, name: p }
            : p && typeof p === 'object' && typeof p.id === 'string'
              ? { id: p.id, name: p.name || p.id, scientific: Boolean(p.scientific) }
              : null,
        )
        .filter(Boolean)
    : [];
  const presets = presetDescriptors.map((p) => p.id);

  const slashSkills = Array.isArray(ext.slashSkills)
    ? ext.slashSkills
    : Array.isArray(manifest.skills)
      ? manifest.skills.map((s) => ({ name: s.name || s.id })).filter((s) => s.name)
      : [];

  const loopTemplates = Array.isArray(manifest.loopTemplates)
    ? manifest.loopTemplates.map((tpl) => ({
        ...structuredClone(tpl),
        status: 'draft',
        read_only: true,
      }))
    : [];

  const factoryTemplates = Array.isArray(manifest.factoryTemplates)
    ? manifest.factoryTemplates.map((tpl) => ({
        ...structuredClone(tpl),
        status: 'draft',
        activation_stage: 'draft',
      }))
    : [];

  const workflowHooksRes = manifest.workflowHooks
    ? validateWorkflowHooks(manifest.workflowHooks, {
        packId,
        hasSidecar: Boolean(manifest.sidecar),
        requireDeclaredSidecar: false,
      })
    : null;
  const workflowHooks = workflowHooksRes?.ok ? workflowHooksRes.hooks : undefined;

  return {
    id: packId,
    name: manifest.name || packId,
    ...(extensionModulePath
      ? {
          extensionModuleUrl: `/thoughtdag/domain-packs/${packId}/extension.mjs`,
          extensionBundlePath: extensionModulePath,
        }
      : {}),
    ledgerRoutes,
    presets,
    loopTemplates,
    factoryTemplates,
    ...(workflowHooks ? { workflowHooks } : {}),
    protocolPresets: ext.protocolPresets && typeof ext.protocolPresets === 'object'
      ? { ...ext.protocolPresets }
      : {},
    descriptor: {
      id: packId,
      name: manifest.name || packId,
      ledgerRoutes: ledgerRoutes.filter((r) => typeof r === 'object'),
      presets: presetDescriptors,
      slashSkills,
      loopTemplates,
      factoryTemplates,
      ...(workflowHooks ? { workflowHooks } : {}),
    },
  };
}

export function createDomainPackController({
  dirs: initialDirs = null,
  hostContractVersion = DESKTOP_HOST_CONTRACT_VERSION,
  pythonMinor = DESKTOP_PYTHON_MINOR,
  baseSymbols = BASE_RESERVED_SYMBOLS,
  fetchFn = globalThis.fetch,
  sidecarSupervisor = createSidecarSupervisor(),
} = {}) {
  let activeDirs = initialDirs;
  let safeModeActive = false;
  let runtimePacks = new Map();
  let bootBanners = [];
  let overlayContribution = { domainExtensions: [], extraPatches: [] };
  const pendingUpdates = new Map();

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
      list.push({
        packId,
        name: runtime?.manifest?.name || record.name || packId,
        enabled: record.enabled !== false,
        activeVersion: record.activeVersion || null,
        previousVersion: record.previousVersion || null,
        pendingRestart: Boolean(record.pendingRestart),
        status: runtime?.status || (record.enabled === false ? 'disabled' : 'pending_restart'),
        statusReason: runtime?.reason || null,
        bindings: packBindings,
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
        const m = await readInstalledManifest(dirs.packagesDir, otherId, rec.activeVersion);
        manifests.push(m);
      } catch {
        /* ignore unreadable pack manifest during static scan */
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
    overlayContribution = { domainExtensions: [], extraPatches: [] };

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
      for (const [packId, record] of Object.entries(state.packs)) {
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
      let manifest;
      try {
        manifest = await readInstalledManifest(currentDirs.packagesDir, packId, record.activeVersion);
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
          versionDir,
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
          versionDir,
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

      admittedManifests.push(manifest);

      // Validate dataset requirements (missing/mismatch skips sidecar without blocking canvas)
      const packBindings = bindingsState.bindings?.[packId] || {};
      let dataStatus = 'ready';
      let dataReason = null;
      if (Array.isArray(manifest.dataRequirements)) {
        for (const req of manifest.dataRequirements) {
          if (req.required === false) continue;
          const validation = await validateDatasetRequirement(req, packBindings[req.id]);
          if (!validation.ok) {
            dataStatus = validation.status;
            dataReason = validation.reason;
            if (validation.status === 'data_mismatch') break;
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

      runtimePacks.set(packId, {
        packId,
        status: dataStatus,
        reason: dataReason,
        manifest,
        versionDir,
        bindings: packBindings,
        skipSidecar,
      });

      if (
        manifest.workbenchExtensions ||
        manifest.isolatedPanels ||
        manifest.skills ||
        manifest.examples ||
        manifest.recordValidators ||
        manifest.loopTemplates ||
        manifest.factoryTemplates ||
        manifest.workflowHooks
      ) {
        domainExtensions.push(buildOverlayExtensionEntry(packId, manifest, versionDir));
      }
      if (manifest.dshPlugin?.entry) {
        const pluginAbs = join(versionDir, manifest.dshPlugin.entry);
        extraPatches.push({
          insert: [
            {
              id: manifest.dshPlugin.pluginId || `domain-pack-${packId}`,
              name: pathToFileURL(pluginAbs).href,
              config: {
                ...(manifest.dshPlugin.config || {}),
                packId,
                packDir: versionDir,
                bindings: packBindings,
                dataReady: dataStatus === 'ready',
                examples: manifest.examples || [],
                skills: manifest.skills || [],
                recordValidators: manifest.recordValidators || [],
              },
            },
          ],
        });
      }
    }

    overlayContribution = { domainExtensions, extraPatches };
    return {
      safeMode: false,
      packs: buildSummariesFromState(state, bindingsState),
      banners: [...bootBanners],
    };
  }

  function getOverlayContribution() {
    return {
      domainExtensions: [...overlayContribution.domainExtensions],
      extraPatches: [...overlayContribution.extraPatches],
    };
  }

  async function resolvePanelAsset(packId, relPath) {
    if (safeModeActive) return null;
    if (typeof packId !== 'string' || !PACK_ID_RE.test(packId)) return null;
    const runtime = runtimePacks.get(packId);
    if (!runtime || !runtime.versionDir) return null;
    if (
      runtime.status === 'disabled' ||
      runtime.status === 'incompatible_disabled' ||
      runtime.status === 'conflict_disabled' ||
      runtime.status === 'corrupt_disabled' ||
      runtime.status === 'safe_mode_disabled'
    ) {
      return null;
    }
    return resolveSafePackAsset({
      versionDir: runtime.versionDir,
      panelSubdir: 'panel',
      relPath,
    });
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

  async function installValidatedArchiveBuffer(archiveBytes, { confirmed = false, expectedArchiveSha256 = null } = {}) {
    const archiveSha256 = sha256Hex(archiveBytes);
    if (expectedArchiveSha256 && archiveSha256 !== expectedArchiveSha256.toLowerCase()) {
      return {
        ok: false,
        code: 'ERR_ARCHIVE_SHA256_MISMATCH',
        error: `Downloaded archive SHA-256 mismatch (expected ${expectedArchiveSha256}, got ${archiveSha256})`,
      };
    }

    const entries = parseZipArchive(archiveBytes);
    const validated = validateAndVerifyPackEntries(entries);
    const { manifest, sha256Map } = validated;

    const { dirs, state } = await readStateAndBindings();
    const enabledManifests = await collectEnabledManifests(dirs, state, manifest.packId);
    const compat = checkPackCompatibility({ manifest, hostContractVersion, pythonMinor });
    const collisionRes = detectSymbolCollisions({
      candidateManifest: manifest,
      enabledManifests,
      baseSymbols,
    });
    const summary = summarizePackCapabilities(manifest, sha256Map);

    if (confirmed !== true) {
      return {
        ok: true,
        confirmed: false,
        archiveSha256,
        summary,
        compatibility: compat,
        collisions: collisionRes.collisions,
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

    state.packs[manifest.packId] = {
      packId: manifest.packId,
      name: manifest.name,
      enabled: true,
      activeVersion: manifest.version,
      previousVersion: nextPrevious,
      pendingRestart: true,
      installedAt: new Date().toISOString(),
    };
    await savePacksState(dirs.packagesDir, state);

    return {
      ok: true,
      confirmed: true,
      packId: manifest.packId,
      activeVersion: manifest.version,
      previousVersion: nextPrevious,
      pendingRestart: true,
      archiveSha256,
      summary,
      compatibility: compat,
    };
  }

  async function importArchive({ archivePath, confirmed = false } = {}) {
    try {
      if (typeof archivePath !== 'string' || !archivePath.trim()) {
        return { ok: false, code: 'ERR_ARCHIVE_PATH_INVALID', error: 'archivePath is required' };
      }
      const bytes = await readFile(resolve(archivePath.trim()));
      return await installValidatedArchiveBuffer(bytes, { confirmed });
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_IMPORT_FAILED');
    }
  }

  async function checkUpdate({ packId } = {}) {
    try {
      const { dirs, state } = await readStateAndBindings();
      const record = state.packs[packId];
      if (!record || !record.activeVersion) {
        return { ok: false, code: 'ERR_PACK_NOT_FOUND', error: `Pack not installed: ${String(packId)}` };
      }
      const manifest = await readInstalledManifest(dirs.packagesDir, packId, record.activeVersion);
      if (!manifest.updateFeedUrl) {
        return { ok: false, code: 'ERR_NO_UPDATE_FEED', error: `Pack ${packId} has no updateFeedUrl` };
      }
      const res = await fetchFn(manifest.updateFeedUrl);
      if (!res.ok) {
        return { ok: false, code: 'ERR_UPDATE_FEED_HTTP', error: `Update feed returned HTTP ${res.status}` };
      }
      const feed = await res.json();
      if (!feed || feed.packId !== packId || !parseSemver(feed.version) || !SHA256_HEX_RE.test(String(feed.sha256 || ''))) {
        return { ok: false, code: 'ERR_UPDATE_FEED_INVALID', error: 'Malformed domain pack update feed payload' };
      }
      const rawArchiveUrl = feed.archiveUrl || feed.url;
      if (typeof rawArchiveUrl !== 'string' || !rawArchiveUrl.trim()) {
        return { ok: false, code: 'ERR_UPDATE_FEED_INVALID', error: 'Update feed missing archiveUrl' };
      }
      const resolvedArchiveUrl = new URL(rawArchiveUrl, manifest.updateFeedUrl).href;
      const updateAvailable = compareSemver(feed.version, record.activeVersion) > 0;
      const compat = checkPackCompatibility({
        manifest: {
          compatibleHostContract: feed.compatibleHostContract || manifest.compatibleHostContract,
          pythonMinor: feed.pythonMinor || manifest.pythonMinor,
        },
        hostContractVersion,
        pythonMinor,
      });
      const candidate = {
        packId,
        currentVersion: record.activeVersion,
        latestVersion: feed.version,
        updateAvailable,
        compatible: compat.compatible,
        archiveUrl: resolvedArchiveUrl,
        sha256: String(feed.sha256).toLowerCase(),
        releaseNotes: feed.releaseNotes || null,
      };
      pendingUpdates.set(packId, candidate);
      return { ok: true, ...candidate };
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_CHECK_UPDATE_FAILED');
    }
  }

  async function applyUpdate({ packId } = {}) {
    try {
      let candidate = pendingUpdates.get(packId);
      if (!candidate) {
        const checked = await checkUpdate({ packId });
        if (!checked.ok) return checked;
        candidate = checked;
      }
      if (!candidate.updateAvailable) {
        return { ok: false, code: 'ERR_NO_UPDATE_AVAILABLE', error: `${packId} is already up to date` };
      }
      const res = await fetchFn(candidate.archiveUrl);
      if (!res.ok) {
        return { ok: false, code: 'ERR_UPDATE_DOWNLOAD_HTTP', error: `Archive download returned HTTP ${res.status}` };
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      const installed = await installValidatedArchiveBuffer(bytes, {
        confirmed: true,
        expectedArchiveSha256: candidate.sha256,
      });
      if (installed.ok) {
        pendingUpdates.delete(packId);
      }
      return installed;
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_APPLY_UPDATE_FAILED');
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
        const manifest = await readInstalledManifest(dirs.packagesDir, packId, record.activeVersion);
        const enabledManifests = await collectEnabledManifests(dirs, state, packId);
        const collisionRes = detectSymbolCollisions({
          candidateManifest: manifest,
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
      return { ok: true, packId, enabled: nextEnabled, pendingRestart: true };
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_SET_ENABLED_FAILED');
    }
  }

  async function rollback({ packId } = {}) {
    try {
      const { dirs, state } = await readStateAndBindings();
      const record = state.packs[packId];
      if (!record) {
        return { ok: false, code: 'ERR_PACK_NOT_FOUND', error: `Pack not installed: ${String(packId)}` };
      }
      const prev = record.previousVersion;
      if (!prev) {
        return {
          ok: false,
          code: 'ERR_ROLLBACK_UNAVAILABLE',
          error: `No N-1 previousVersion available for ${packId}`,
        };
      }
      // Verify N-1 manifest exists & is readable
      await readInstalledManifest(dirs.packagesDir, packId, prev);
      record.activeVersion = prev;
      record.previousVersion = null;
      record.enabled = true;
      record.pendingRestart = true;
      await savePacksState(dirs.packagesDir, state);
      return {
        ok: true,
        packId,
        activeVersion: prev,
        previousVersion: null,
        pendingRestart: true,
      };
    } catch (err) {
      return normalizeErrorResponse(err, 'ERR_ROLLBACK_FAILED');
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
      const safeDir = await assertSafeDatasetDirectory(directoryPath);
      const manifest = await readInstalledManifest(dirs.packagesDir, packId, record.activeVersion);
      const req = Array.isArray(manifest.dataRequirements)
        ? manifest.dataRequirements.find((r) => r.id === requirementId)
        : null;

      const nextBinding = {
        directoryPath: safeDir,
        boundAt: new Date().toISOString(),
      };
      const validation = req
        ? await validateDatasetRequirement(req, nextBinding)
        : { ok: true, status: 'ok' };

      if (!bindingsState.bindings[packId]) {
        bindingsState.bindings[packId] = {};
      }
      bindingsState.bindings[packId][requirementId] = nextBinding;
      await savePackBindings(dirs.packagesDir, bindingsState);

      record.pendingRestart = true;
      await savePacksState(dirs.packagesDir, state);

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
        bindings: runtime.bindings || {},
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

  async function getActiveWorkSummary() {
    return [];
  }

  return {
    prepareForBoot,
    getOverlayContribution,
    resolvePanelAsset,
    startSidecars,
    stopAllSidecars,
    getActiveWorkSummary,
    list,
    importArchive,
    checkUpdate,
    applyUpdate,
    setEnabled,
    rollback,
    bindDataset,
  };
}
