/**
 * Isomorphic Domain-Pack Extension Projection Protocol (ADR-0018 / ADR-0019 / ADR-0020 / ADR-0022).
 *
 * Single source of truth shared across:
 *   - Desktop Domain Pack Controller (`apps/desktop/src/domain-packs/controller.mjs`)
 *   - Host Domain Pack Runtime (`workbench/dsh/domain-pack-runtime.mjs`)
 *   - Browser Workbench Extension Registry (`workbench/src/lib/domain-extensions.ts`)
 *
 * Strictly isomorphic: zero `node:*` imports so Vite browser bundling (`workbench-bundle`)
 * succeeds cleanly without Node polyfills.
 */
import {
  DOMAIN_MCP_ENDPOINT_SCOPES,
  DOMAIN_MCP_STDIO_RUNTIMES,
  buildDomainPackCredentialRef,
  computeDomainModeStaticCapabilities,
  validateDomainModeConfig,
} from './domain-mode-contract.mjs';
import {
  validateDomainReportPreset,
  validateDomainStageActionDef,
  validateStageViewDef,
} from './workspace-report-stage-contract.mjs';

export const DOMAIN_PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SAFE_RELATIVE_URL_RE = /^\/(?!\/)/;
export const BUILTIN_DOMAIN_PRESET_IDS = Object.freeze(['standard', 'ptc', 'minimal', 'cordis']);

const BUILTIN_PRESET_SET = new Set(BUILTIN_DOMAIN_PRESET_IDS);
const MCP_ENDPOINT_SCOPE_SET = new Set(DOMAIN_MCP_ENDPOINT_SCOPES);
const MCP_STDIO_RUNTIME_SET = new Set(DOMAIN_MCP_STDIO_RUNTIMES);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalize an arbitrary array into deduplicated, trimmed, non-empty dataset slot IDs.
 */
export function normalizeDatasetSlotList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Extract canonical `{ declaredDatasetSlots, requiredDatasetSlots }` from either a pack
 * manifest (`dataRequirements`) or an overlay extension entry (`declaredDatasetSlots` /
 * `requiredDatasetSlots` / `dataRequirements`).
 */
export function extractDeclaredAndRequiredDatasetSlots(source) {
  const declared = new Set();
  const required = new Set();
  if (!isPlainObject(source)) {
    return { declaredDatasetSlots: [], requiredDatasetSlots: [] };
  }

  if (Array.isArray(source.dataRequirements)) {
    for (const req of source.dataRequirements) {
      if (typeof req === 'string') {
        const clean = req.trim();
        if (!clean) continue;
        declared.add(clean);
        required.add(clean);
      } else if (isPlainObject(req) && typeof req.id === 'string' && req.id.trim()) {
        const clean = req.id.trim();
        declared.add(clean);
        if (req.required !== false) {
          required.add(clean);
        }
      }
    }
  } else if (Array.isArray(source.declaredDatasetSlots)) {
    for (const slot of normalizeDatasetSlotList(source.declaredDatasetSlots)) {
      declared.add(slot);
    }
  }

  if (Array.isArray(source.requiredDatasetSlots)) {
    for (const slot of normalizeDatasetSlotList(source.requiredDatasetSlots)) {
      declared.add(slot);
      required.add(slot);
    }
  }

  return {
    declaredDatasetSlots: [...declared],
    requiredDatasetSlots: [...required],
  };
}

/**
 * Compute dataset slot readiness by merging pack-level `requiredDatasetSlots` with
 * `reportPresets[].datasetRequirements` against the currently active `bindings` map.
 */
export function computeDatasetSlotStatus({
  requiredDatasetSlots = [],
  reportPresets = [],
  bindings = {},
} = {}) {
  const bindingsObj = isPlainObject(bindings) ? bindings : {};
  const boundDatasetSlots = [];
  const boundSet = new Set();
  for (const [rawSlot, value] of Object.entries(bindingsObj)) {
    const slot = typeof rawSlot === 'string' ? rawSlot.trim() : '';
    if (!slot || !value || boundSet.has(slot)) continue;
    boundSet.add(slot);
    boundDatasetSlots.push(slot);
  }

  const requiredSet = new Set();
  if (requiredDatasetSlots && typeof requiredDatasetSlots[Symbol.iterator] === 'function') {
    for (const slot of requiredDatasetSlots) {
      if (typeof slot === 'string' && slot.trim()) {
        requiredSet.add(slot.trim());
      }
    }
  }
  if (Array.isArray(reportPresets)) {
    for (const preset of reportPresets) {
      if (!isPlainObject(preset) || !Array.isArray(preset.datasetRequirements)) continue;
      for (const slot of preset.datasetRequirements) {
        if (typeof slot === 'string' && slot.trim()) {
          requiredSet.add(slot.trim());
        }
      }
    }
  }

  const mergedRequired = [...requiredSet];
  const missingDatasetSlots = mergedRequired.filter((slot) => !boundSet.has(slot));
  return {
    requiredDatasetSlots: mergedRequired,
    boundDatasetSlots,
    missingDatasetSlots,
  };
}

/**
 * Enrich a public extension metadata object with non-empty dataset readiness arrays.
 * Returns `publicExtension` untouched when both required and bound slot lists are empty.
 */
export function enrichPublicExtensionDatasetStatus(publicExtension, status) {
  if (!isPlainObject(publicExtension) || !isPlainObject(status)) {
    return publicExtension;
  }
  const requiredDatasetSlots = normalizeDatasetSlotList(status.requiredDatasetSlots);
  const boundDatasetSlots = normalizeDatasetSlotList(status.boundDatasetSlots);
  const missingDatasetSlots = normalizeDatasetSlotList(status.missingDatasetSlots);
  if (requiredDatasetSlots.length === 0 && boundDatasetSlots.length === 0) {
    return publicExtension;
  }
  return {
    ...publicExtension,
    ...(requiredDatasetSlots.length > 0 ? { requiredDatasetSlots } : {}),
    ...(boundDatasetSlots.length > 0 ? { boundDatasetSlots } : {}),
    ...(missingDatasetSlots.length > 0 ? { missingDatasetSlots } : {}),
  };
}

/**
 * ADR-0019 MCP server activation resolver:
 *   - Remote HTTPS (`requiresRemoteAuthorization === true` / `endpointScope === 'remote_https'`):
 *     fails closed unless `remoteAuthorized === true && enabled === true`, and when persisted
 *     URL pinning is tracked (`savedStateMap` / `persistedState` or inline `authorizedUrl`),
 *     additionally requires `authorizedUrl === url`.
 *   - Local stdio / loopback HTTP: defaults to `enabled !== false` (`remoteAuthorized: false`).
 */
export function resolveMcpServerActivationState(
  server,
  { savedStateMap = undefined, persistedState = undefined } = {},
) {
  const srv = isPlainObject(server) ? server : {};
  const transport = srv.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
  const rawEndpointScope = typeof srv.endpointScope === 'string' ? srv.endpointScope.trim() : '';
  let endpointScope;
  if (!rawEndpointScope) {
    endpointScope = transport === 'stdio' ? 'local_stdio' : 'remote_https';
  } else if (MCP_ENDPOINT_SCOPE_SET.has(rawEndpointScope)) {
    // Reject contradictory `streamable-http` + `local_stdio` by failing closed to `remote_https`.
    endpointScope =
      transport === 'streamable-http' && rawEndpointScope === 'local_stdio'
        ? 'remote_https'
        : rawEndpointScope;
  } else {
    // Unknown endpointScope must fail closed (ADR-0019).
    endpointScope = 'remote_https';
  }
  // ADR-0019 fail-closed: remote HTTPS (or unknown scope coerced to remote_https) ALWAYS
  // requires explicit remote authorization regardless of an untrusted `false` flag.
  const requiresRemoteAuthorization =
    endpointScope === 'remote_https' || srv.requiresRemoteAuthorization === true;
  const serverUrl = typeof srv.url === 'string' && srv.url.trim() ? srv.url.trim() : null;
  const serverName = typeof srv.serverName === 'string' ? srv.serverName.trim() : '';

  const hasPersistedContext = persistedState !== undefined || savedStateMap !== undefined;
  let stateSource = null;
  if (persistedState !== undefined) {
    stateSource = isPlainObject(persistedState) ? persistedState : null;
  } else if (savedStateMap !== undefined) {
    stateSource =
      isPlainObject(savedStateMap) && serverName && isPlainObject(savedStateMap[serverName])
        ? savedStateMap[serverName]
        : null;
  } else {
    stateSource = srv;
  }

  if (requiresRemoteAuthorization) {
    let remoteAuthorized = false;
    if (stateSource && stateSource.remoteAuthorized === true) {
      if (hasPersistedContext || Object.hasOwn(stateSource, 'authorizedUrl')) {
        remoteAuthorized = Boolean(
          typeof stateSource.authorizedUrl === 'string'
          && serverUrl !== null
          && stateSource.authorizedUrl === serverUrl,
        );
      } else {
        remoteAuthorized = true;
      }
    }
    const enabled = remoteAuthorized && stateSource?.enabled === true;
    const authorizedUrl = remoteAuthorized ? serverUrl : null;
    const active = remoteAuthorized && enabled;
    return {
      transport,
      endpointScope,
      requiresRemoteAuthorization,
      enabled,
      remoteAuthorized,
      authorizedUrl,
      active,
    };
  }

  const enabled = stateSource?.enabled !== false;
  return {
    transport,
    endpointScope,
    requiresRemoteAuthorization,
    enabled,
    remoteAuthorized: false,
    authorizedUrl: null,
    active: enabled,
  };
}

/**
 * Normalize and project a single MCP server entry for overlay serialization or host runtime ingestion.
 */
export function projectRuntimeMcpServer(
  rawServer,
  {
    packId = null,
    presetId = undefined,
    packVersionDir = undefined,
    packOptionalCredentials = [],
    savedStateMap = undefined,
    persistedState = undefined,
    includeHostContext = false,
  } = {},
) {
  if (!isPlainObject(rawServer) || typeof rawServer.serverName !== 'string' || !rawServer.serverName.trim()) {
    return null;
  }
  const serverName = rawServer.serverName.trim();
  const state = resolveMcpServerActivationState(rawServer, { savedStateMap, persistedState });
  const cleanPackId = typeof packId === 'string' && packId.trim() ? packId.trim() : null;

  const credMap = new Map();
  const allCreds = [
    ...(Array.isArray(packOptionalCredentials) ? packOptionalCredentials : []),
    ...(Array.isArray(rawServer.optionalCredentials) ? rawServer.optionalCredentials : []),
  ];
  for (const cred of allCreds) {
    if (!isPlainObject(cred) || typeof cred.envVar !== 'string' || !cred.envVar.trim()) continue;
    const envVar = cred.envVar.trim();
    const credentialRef =
      typeof cred.credentialRef === 'string' && cred.credentialRef.trim()
        ? cred.credentialRef.trim()
        : (cleanPackId ? buildDomainPackCredentialRef(cleanPackId, envVar) : undefined);
    credMap.set(envVar, {
      envVar,
      ...(typeof cred.label === 'string' ? { label: cred.label } : {}),
      ...(typeof cred.description === 'string' && cred.description ? { description: cred.description } : {}),
      required: false,
      ...(credentialRef ? { credentialRef } : {}),
    });
  }

  const declaredTools = Array.isArray(rawServer.declaredTools)
    ? rawServer.declaredTools.filter(isPlainObject).map((t) => ({ ...t }))
    : [];
  const optionalCredentials = [...credMap.values()];

  const runtime =
    typeof rawServer.runtime === 'string' && MCP_STDIO_RUNTIME_SET.has(rawServer.runtime.trim())
      ? rawServer.runtime.trim()
      : undefined;
  const args = Array.isArray(rawServer.args)
    ? rawServer.args.filter((item) => typeof item === 'string')
    : [];
  let headers;
  if (isPlainObject(rawServer.headers)) {
    const cleanHeaders = {};
    for (const [k, v] of Object.entries(rawServer.headers)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string') {
        cleanHeaders[k] = v;
      }
    }
    if (Object.keys(cleanHeaders).length > 0) {
      headers = cleanHeaders;
    }
  }
  const toolCallTimeoutMs =
    typeof rawServer.toolCallTimeoutMs === 'number'
    && Number.isFinite(rawServer.toolCallTimeoutMs)
    && rawServer.toolCallTimeoutMs > 0
      ? Math.floor(rawServer.toolCallTimeoutMs)
      : undefined;
  const maxInstructionBytes =
    typeof rawServer.maxInstructionBytes === 'number'
    && Number.isFinite(rawServer.maxInstructionBytes)
    && rawServer.maxInstructionBytes > 0
      ? Math.floor(rawServer.maxInstructionBytes)
      : undefined;

  return {
    ...(includeHostContext && cleanPackId ? { packId: cleanPackId } : {}),
    ...(includeHostContext ? { presetId: presetId ?? null } : {}),
    ...(includeHostContext ? { packVersionDir: packVersionDir ?? null } : {}),
    serverName,
    transport: state.transport,
    endpointScope: state.endpointScope,
    requiresRemoteAuthorization: state.requiresRemoteAuthorization,
    readOnly: rawServer.readOnly === true,
    ...(typeof rawServer.description === 'string' && rawServer.description ? { description: rawServer.description } : {}),
    ...(runtime ? { runtime } : {}),
    ...(typeof rawServer.entry === 'string' && rawServer.entry ? { entry: rawServer.entry } : {}),
    ...(args.length > 0 ? { args } : {}),
    ...(typeof rawServer.url === 'string' && rawServer.url ? { url: rawServer.url } : {}),
    ...(headers ? { headers } : {}),
    ...(includeHostContext || declaredTools.length > 0 ? { declaredTools } : {}),
    ...(includeHostContext || optionalCredentials.length > 0 ? { optionalCredentials } : {}),
    ...(toolCallTimeoutMs !== undefined ? { toolCallTimeoutMs } : {}),
    ...(maxInstructionBytes !== undefined ? { maxInstructionBytes } : {}),
    enabled: state.enabled,
    remoteAuthorized: state.remoteAuthorized,
    active: state.active,
  };
}

export function extractValidatedReportPresets(rawPresets, packId) {
  const list = [];
  const seen = new Set();
  if (!Array.isArray(rawPresets)) return list;
  for (const raw of rawPresets) {
    const check = validateDomainReportPreset(raw, {
      packId,
      hasSidecar: true,
      requireDeclaredSidecar: false,
    });
    if (!check.ok || seen.has(check.preset.id)) continue;
    seen.add(check.preset.id);
    list.push(check.preset);
  }
  return list;
}

export function extractValidatedStageActions(rawActions, packId) {
  const list = [];
  const seen = new Set();
  if (!Array.isArray(rawActions)) return list;
  for (const raw of rawActions) {
    const check = validateDomainStageActionDef(raw, { packId });
    if (!check.ok || seen.has(check.actionDef.name)) continue;
    seen.add(check.actionDef.name);
    list.push(check.actionDef);
  }
  return list;
}

export function extractValidatedStageViews(rawViews) {
  const list = [];
  const seen = new Set();
  if (!Array.isArray(rawViews)) return list;
  for (const raw of rawViews) {
    const check = validateStageViewDef(raw);
    if (!check.ok || seen.has(check.stageView.id)) continue;
    seen.add(check.stageView.id);
    list.push(check.stageView);
  }
  return list;
}

export function normalizePublicLedgerRoutes(rawRoutes, { objectsOnly = false } = {}) {
  if (!Array.isArray(rawRoutes)) return [];
  const out = [];
  for (const route of rawRoutes) {
    if (typeof route === 'string') {
      if (!objectsOnly && route.trim()) {
        out.push(route);
      }
      continue;
    }
    if (isPlainObject(route) && typeof route.id === 'string') {
      out.push(route);
    }
  }
  return out;
}

export function normalizePublicSlashSkills(
  rawSlashSkills,
  { validatedSkills = null, packId = null } = {},
) {
  if (Array.isArray(validatedSkills) && validatedSkills.length > 0) {
    return validatedSkills.map((s) => ({
      name: s.name,
      role: s.role,
      invocationPolicy: s.invocationPolicy,
      description: s.description,
      ...(s.titleZh ? { titleZh: s.titleZh } : {}),
      ...(s.group ? { group: s.group } : {}),
      ...(s.groupLabel ? { groupLabel: s.groupLabel } : {}),
      ...(s.routeSummary ? { routeSummary: s.routeSummary } : {}),
      ...(Array.isArray(s.requiredDatasetSlots) && s.requiredDatasetSlots.length > 0
        ? { requiredDatasetSlots: [...s.requiredDatasetSlots] }
        : {}),
      ...(Array.isArray(s.requiresWorkspaceSignals) && s.requiresWorkspaceSignals.length > 0
        ? { requiresWorkspaceSignals: [...s.requiresWorkspaceSignals] }
        : {}),
      ...(packId ? { domainPackId: packId } : {}),
    }));
  }
  if (!Array.isArray(rawSlashSkills)) return [];
  return rawSlashSkills.filter(
    (s) =>
      (typeof s === 'string' && s.trim() !== '')
      || (isPlainObject(s) && typeof s.name === 'string' && s.name.trim() !== ''),
  );
}

/**
 * Project public `domainMode` metadata, strictly stripping internal `environmentNote`
 * per ADR-0018 and rejecting built-in preset IDs.
 */
export function projectPublicDomainMode(rawDomainMode, { strict = false } = {}) {
  if (!isPlainObject(rawDomainMode)) return null;
  if (strict) {
    const check = validateDomainModeConfig(rawDomainMode);
    if (!check.ok || BUILTIN_PRESET_SET.has(check.domainMode.presetId)) return null;
    const dm = check.domainMode;
    return {
      presetId: dm.presetId,
      name: dm.name,
      description: dm.description,
      ...(typeof dm.order === 'number' && Number.isFinite(dm.order) ? { order: dm.order } : {}),
      basePreset: dm.basePreset === 'ptc' ? 'ptc' : 'standard',
      skillMounting: dm.skillMounting === 'static' ? 'static' : 'dynamic',
    };
  }

  const presetId = typeof rawDomainMode.presetId === 'string' ? rawDomainMode.presetId.trim() : '';
  const name = typeof rawDomainMode.name === 'string' ? rawDomainMode.name.trim() : '';
  if (!presetId || !name || BUILTIN_PRESET_SET.has(presetId)) return null;
  const description = typeof rawDomainMode.description === 'string' ? rawDomainMode.description.trim() : '';
  const order = typeof rawDomainMode.order === 'number' && Number.isFinite(rawDomainMode.order)
    ? rawDomainMode.order
    : undefined;
  return {
    presetId,
    name,
    description,
    ...(order !== undefined ? { order } : {}),
    basePreset: rawDomainMode.basePreset === 'ptc' ? 'ptc' : 'standard',
    skillMounting: rawDomainMode.skillMounting === 'static' ? 'static' : 'dynamic',
  };
}

/**
 * Project a public `domainModes[]` catalog summary entry (ADR-0018).
 */
export function projectPublicDomainModeSummary({
  packId,
  packName = null,
  domainMode,
  capabilities = null,
  quickTasks = [],
  strict = false,
} = {}) {
  const cleanPackId = typeof packId === 'string' ? packId.trim() : '';
  if (!cleanPackId) return null;
  const dm = projectPublicDomainMode(domainMode, { strict });
  if (!dm) return null;
  const safeQuickTasks = Array.isArray(quickTasks) ? quickTasks : [];
  const caps = isPlainObject(capabilities)
    ? capabilities
    : computeDomainModeStaticCapabilities({
        skillMounting: dm.skillMounting,
        quickTasks: safeQuickTasks,
      });
  return {
    presetId: dm.presetId,
    packId: cleanPackId,
    ...(typeof packName === 'string' && packName.trim() ? { packName: packName.trim() } : {}),
    name: dm.name,
    description: dm.description,
    ...(dm.order !== undefined ? { order: dm.order } : {}),
    basePreset: dm.basePreset,
    skillMounting: dm.skillMounting,
    subdomainCount: caps.subdomainCount,
    dynamicSkillCount: caps.dynamicSkillCount,
    totalSkillCount: caps.totalSkillCount,
    quickTaskCount: caps.quickTaskCount,
    readOnlyToolCount: caps.readOnlyToolCount,
    capabilities: caps,
    quickTasks: safeQuickTasks,
  };
}

/**
 * Project an installed Domain Pack manifest + validated artifacts into the internal
 * `dsh` overlay extension entry (preserving ADR-0018 lazy `skillsIndexPath` /
 * `quickTasksIndexPath` pointers and internal `domainMode.environmentNote`).
 */
export function projectOverlayExtensionEntry({
  packId,
  manifest,
  versionDir = null,
  extensionBundlePath = undefined,
  resolvedSkills = [],
  resolvedQuickTasks = [],
  resolvedMcpServers = [],
  resolvedOptionalCredentials = [],
  resolvedReportPresets = [],
  resolvedStageActions = [],
  resolvedStageViews = [],
  resolvedWorkflowHooks = null,
  mcpServerState = {},
} = {}) {
  const safeManifest = isPlainObject(manifest) ? manifest : {};
  const ext = isPlainObject(safeManifest.workbenchExtensions) ? safeManifest.workbenchExtensions : {};

  const ledgerRoutes = [];
  if (Array.isArray(ext.ledgerRoutes)) {
    for (const r of ext.ledgerRoutes) {
      if (typeof r === 'string' && r.trim()) {
        ledgerRoutes.push(r.trim());
      } else if (isPlainObject(r) && typeof r.id === 'string') {
        ledgerRoutes.push({
          ...r,
          isolatedPanelUrl: r.isolatedPanelUrl || `/domain-packs/${packId}/index.html`,
        });
      }
    }
  } else if (Array.isArray(safeManifest.isolatedPanels)) {
    for (const p of safeManifest.isolatedPanels) {
      if (!isPlainObject(p)) continue;
      ledgerRoutes.push({
        id: p.routeId || p.id,
        labelZh: p.labelZh || p.title || p.id,
        labelEn: p.labelEn || p.title || p.id,
        isolatedPanelUrl: `/domain-packs/${packId}/${(p.entry || 'panel/index.html').replace(/^panel\//, '')}`,
      });
    }
  }

  const domainMode =
    isPlainObject(safeManifest.domainMode) && typeof safeManifest.domainMode.presetId === 'string'
      ? {
          presetId: safeManifest.domainMode.presetId.trim(),
          name: typeof safeManifest.domainMode.name === 'string'
            ? safeManifest.domainMode.name.trim()
            : safeManifest.domainMode.presetId.trim(),
          description: typeof safeManifest.domainMode.description === 'string'
            ? safeManifest.domainMode.description.trim()
            : '',
          ...(typeof safeManifest.domainMode.order === 'number'
            ? { order: safeManifest.domainMode.order }
            : {}),
          basePreset: safeManifest.domainMode.basePreset || 'standard',
          skillMounting: safeManifest.domainMode.skillMounting || 'dynamic',
          ...(typeof safeManifest.domainMode.environmentNote === 'string'
            && safeManifest.domainMode.environmentNote.trim()
            ? { environmentNote: safeManifest.domainMode.environmentNote }
            : {}),
        }
      : null;
  const presets = domainMode ? [domainMode.presetId] : [];

  const mcpServersRuntime = (Array.isArray(resolvedMcpServers) ? resolvedMcpServers : [])
    .map((srv) =>
      projectRuntimeMcpServer(srv, {
        packId,
        packOptionalCredentials: resolvedOptionalCredentials,
        savedStateMap: mcpServerState,
        includeHostContext: false,
      }),
    )
    .filter(Boolean);

  const capabilities = computeDomainModeStaticCapabilities({
    skillMounting: domainMode?.skillMounting || 'static',
    skills: resolvedSkills,
    quickTasks: resolvedQuickTasks,
    mcpServers: mcpServersRuntime,
  });

  const skillsIndexPath =
    typeof safeManifest.skillsIndex === 'string' && safeManifest.skillsIndex.trim()
      ? safeManifest.skillsIndex.trim()
      : undefined;
  const quickTasksIndexPath =
    typeof safeManifest.quickTasksIndex === 'string' && safeManifest.quickTasksIndex.trim()
      ? safeManifest.quickTasksIndex.trim()
      : undefined;
  const legacySlashSkills =
    resolvedSkills.length === 0 && Array.isArray(ext.slashSkills) && ext.slashSkills.length > 0
      ? ext.slashSkills
      : [];

  const { declaredDatasetSlots, requiredDatasetSlots } =
    extractDeclaredAndRequiredDatasetSlots(safeManifest);

  const hasBundlePath = typeof extensionBundlePath === 'string' && extensionBundlePath.trim() !== '';

  return {
    id: packId,
    name: safeManifest.name || packId,
    packVersionDir: versionDir,
    declaredDatasetSlots,
    ...(requiredDatasetSlots.length > 0 ? { requiredDatasetSlots } : {}),
    ...(hasBundlePath
      ? {
          extensionModuleUrl: `/thoughtdag/domain-packs/${packId}/extension.mjs`,
          extensionBundlePath,
        }
      : {}),
    ledgerRoutes,
    presets,
    ...(domainMode ? { domainMode } : {}),
    ...(skillsIndexPath ? { skillsIndexPath } : {}),
    ...(!skillsIndexPath && resolvedSkills.length > 0 ? { inlineSkills: resolvedSkills } : {}),
    ...(legacySlashSkills.length > 0 ? { slashSkills: legacySlashSkills } : {}),
    ...(quickTasksIndexPath ? { quickTasksIndexPath } : {}),
    ...(!quickTasksIndexPath && resolvedQuickTasks.length > 0
      ? { inlineQuickTasks: resolvedQuickTasks }
      : {}),
    ...(mcpServersRuntime.length > 0 ? { mcpServers: mcpServersRuntime } : {}),
    ...(domainMode || resolvedSkills.length > 0 || resolvedQuickTasks.length > 0 || mcpServersRuntime.length > 0
      ? { capabilities }
      : {}),
    ...(resolvedReportPresets.length > 0 ? { reportPresets: resolvedReportPresets } : {}),
    ...(resolvedStageActions.length > 0 ? { stageActions: resolvedStageActions } : {}),
    ...(resolvedStageViews.length > 0 ? { stageViews: resolvedStageViews } : {}),
    ...(resolvedWorkflowHooks ? { workflowHooks: resolvedWorkflowHooks } : {}),
    protocolPresets: isPlainObject(ext.protocolPresets) ? { ...ext.protocolPresets } : {},
  };
}

/**
 * Project canonical public extension metadata (strictly stripping internal
 * `environmentNote`, filesystem paths, `mcpServers`, `descriptor`, and retired fields).
 */
export function projectPublicExtensionMetadata(
  rawEntry,
  {
    packId: explicitPackId = null,
    requirePackIdPattern = true,
    validatedDomainMode = undefined,
    strictDomainMode = false,
    validatedSkills = null,
    validatedQuickTasks = undefined,
    mcpServers = null,
    validatedReportPresets = undefined,
    validatedStageActions = undefined,
    validatedStageViews = undefined,
    validatedWorkflowHooks = undefined,
    ledgerRoutesObjectsOnly = false,
    includeEmptyBaseFields = true,
    includeDatasetSlots = false,
  } = {},
) {
  if (!isPlainObject(rawEntry)) return null;
  const rawId = explicitPackId ?? rawEntry.id;
  if (typeof rawId !== 'string' || !rawId.trim()) return null;
  const packId = rawId.trim();
  if (requirePackIdPattern && !DOMAIN_PACK_ID_RE.test(packId)) return null;

  const packName = typeof rawEntry.name === 'string' && rawEntry.name.trim()
    ? rawEntry.name.trim()
    : (includeEmptyBaseFields ? packId : undefined);

  const publicDomainMode = validatedDomainMode !== undefined
    ? projectPublicDomainMode(validatedDomainMode, { strict: false })
    : projectPublicDomainMode(rawEntry.domainMode, { strict: strictDomainMode });

  const skillMounting = publicDomainMode?.skillMounting ?? 'static';
  const skillsForProjection = Array.isArray(validatedSkills) ? validatedSkills : [];
  const quickTasksForProjection = validatedQuickTasks !== undefined
    ? (Array.isArray(validatedQuickTasks) ? validatedQuickTasks : [])
    : (Array.isArray(rawEntry.quickTasks)
        ? rawEntry.quickTasks.filter(
            (qt) =>
              isPlainObject(qt)
              && typeof qt.id === 'string'
              && qt.id.trim().length > 0
              && typeof qt.title === 'string'
              && qt.title.trim().length > 0
              && typeof qt.displayPrompt === 'string'
              && qt.displayPrompt.trim().length > 0,
          )
        : []);
  const mcpForCapabilities = Array.isArray(mcpServers) ? mcpServers : [];

  const hasAuthoritativeInputs = validatedSkills !== null || mcpServers !== null;
  let publicCapabilities = null;
  if (hasAuthoritativeInputs) {
    const hasAnyInputs =
      publicDomainMode !== null
      || skillsForProjection.length > 0
      || quickTasksForProjection.length > 0
      || mcpForCapabilities.length > 0;
    publicCapabilities = hasAnyInputs
      ? computeDomainModeStaticCapabilities({
          skillMounting,
          skills: skillsForProjection,
          quickTasks: quickTasksForProjection,
          mcpServers: mcpForCapabilities,
        })
      : (isPlainObject(rawEntry.capabilities) ? rawEntry.capabilities : null);
  } else if (isPlainObject(rawEntry.capabilities)) {
    publicCapabilities = rawEntry.capabilities;
  } else if (publicDomainMode !== null || quickTasksForProjection.length > 0) {
    publicCapabilities = computeDomainModeStaticCapabilities({
      skillMounting,
      skills: skillsForProjection,
      quickTasks: quickTasksForProjection,
      mcpServers: mcpForCapabilities,
    });
  }

  const reportPresets = validatedReportPresets !== undefined
    ? (Array.isArray(validatedReportPresets) ? validatedReportPresets : [])
    : extractValidatedReportPresets(rawEntry.reportPresets, packId);
  const stageActions = validatedStageActions !== undefined
    ? (Array.isArray(validatedStageActions) ? validatedStageActions : [])
    : extractValidatedStageActions(rawEntry.stageActions, packId);
  const stageViews = validatedStageViews !== undefined
    ? (Array.isArray(validatedStageViews) ? validatedStageViews : [])
    : extractValidatedStageViews(rawEntry.stageViews);

  const ledgerRoutes = normalizePublicLedgerRoutes(rawEntry.ledgerRoutes, {
    objectsOnly: ledgerRoutesObjectsOnly,
  });
  const slashSkills = normalizePublicSlashSkills(rawEntry.slashSkills, {
    validatedSkills: skillsForProjection.length > 0 ? skillsForProjection : null,
    packId,
  });
  const presets = Array.isArray(rawEntry.presets)
    ? rawEntry.presets.filter((preset) => typeof preset === 'string' && preset.trim())
    : [];
  const protocolPresets = isPlainObject(rawEntry.protocolPresets)
    ? Object.fromEntries(
        Object.entries(rawEntry.protocolPresets).filter(
          ([key, val]) => typeof key === 'string' && key && typeof val === 'string' && val,
        ),
      )
    : {};

  const requiredDatasetSlots = includeDatasetSlots
    ? normalizeDatasetSlotList(rawEntry.requiredDatasetSlots)
    : [];
  const boundDatasetSlots = includeDatasetSlots
    ? normalizeDatasetSlotList(rawEntry.boundDatasetSlots)
    : [];
  const missingDatasetSlots = includeDatasetSlots
    ? normalizeDatasetSlotList(rawEntry.missingDatasetSlots)
    : [];

  return {
    id: packId,
    ...(packName !== undefined ? { name: packName } : {}),
    ...(typeof rawEntry.extensionModuleUrl === 'string' && SAFE_RELATIVE_URL_RE.test(rawEntry.extensionModuleUrl)
      ? { extensionModuleUrl: rawEntry.extensionModuleUrl }
      : {}),
    ...(includeEmptyBaseFields || ledgerRoutes.length > 0 ? { ledgerRoutes } : {}),
    ...(includeEmptyBaseFields || presets.length > 0 ? { presets } : {}),
    ...(publicDomainMode ? { domainMode: publicDomainMode } : {}),
    ...(publicCapabilities ? { capabilities: publicCapabilities } : {}),
    ...(quickTasksForProjection.length > 0 ? { quickTasks: quickTasksForProjection } : {}),
    ...(slashSkills.length > 0 ? { slashSkills } : {}),
    ...(reportPresets.length > 0 ? { reportPresets } : {}),
    ...(stageActions.length > 0 ? { stageActions } : {}),
    ...(stageViews.length > 0 ? { stageViews } : {}),
    ...(validatedWorkflowHooks ? { workflowHooks: validatedWorkflowHooks } : {}),
    ...(includeEmptyBaseFields || Object.keys(protocolPresets).length > 0 ? { protocolPresets } : {}),
    ...(includeDatasetSlots && requiredDatasetSlots.length > 0 ? { requiredDatasetSlots } : {}),
    ...(includeDatasetSlots && boundDatasetSlots.length > 0 ? { boundDatasetSlots } : {}),
    ...(includeDatasetSlots && missingDatasetSlots.length > 0 ? { missingDatasetSlots } : {}),
  };
}
