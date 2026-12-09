import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeDatasetSlotStatus,
  enrichPublicExtensionDatasetStatus,
  extractDeclaredAndRequiredDatasetSlots,
  normalizeDatasetSlotList,
  projectOverlayExtensionEntry,
  projectPublicDomainMode,
  projectPublicDomainModeSummary,
  projectPublicExtensionMetadata,
  projectRuntimeMcpServer,
  resolveMcpServerActivationState,
} from '../src/domain-pack-projection.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECTION_SOURCE_PATH = join(THIS_DIR, '..', 'src', 'domain-pack-projection.mjs');

test('domain-pack-projection.mjs is strictly isomorphic with zero node:* imports', async () => {
  const source = await readFile(PROJECTION_SOURCE_PATH, 'utf8');
  assert.equal(/from\s+['"]node:/.test(source), false, 'Must have zero node:* imports for browser bundling');
  assert.equal(/import\s*\(\s*['"]node:/.test(source), false);
});

test('resolveMcpServerActivationState and projectRuntimeMcpServer enforce ADR-0019 remote authorization and URL pinning', () => {
  const localSrv = {
    serverName: 'local_ro',
    transport: 'stdio',
    endpointScope: 'local_stdio',
    requiresRemoteAuthorization: false,
    runtime: 'node',
    entry: 'mcp/server.mjs',
    readOnly: true,
    declaredTools: [{ name: 'lookup', readOnly: true }],
  };
  const remoteSrv = {
    serverName: 'remote_api',
    transport: 'streamable-http',
    endpointScope: 'remote_https',
    requiresRemoteAuthorization: true,
    url: 'https://api.example.org/mcp/v1',
    readOnly: true,
    declaredTools: [{ name: 'query', readOnly: true }],
    optionalCredentials: [{ envVar: 'API_TOKEN', label: 'API Token', required: false }],
  };

  // Fresh persisted state map: local defaults active, remote fails closed
  assert.deepEqual(resolveMcpServerActivationState(localSrv, { savedStateMap: {} }), {
    transport: 'stdio',
    endpointScope: 'local_stdio',
    requiresRemoteAuthorization: false,
    enabled: true,
    remoteAuthorized: false,
    authorizedUrl: null,
    active: true,
  });
  assert.deepEqual(resolveMcpServerActivationState(remoteSrv, { savedStateMap: {} }), {
    transport: 'streamable-http',
    endpointScope: 'remote_https',
    requiresRemoteAuthorization: true,
    enabled: false,
    remoteAuthorized: false,
    authorizedUrl: null,
    active: false,
  });

  // Remote enabled with matching authorizedUrl -> active
  const matchingSaved = {
    remote_api: {
      enabled: true,
      remoteAuthorized: true,
      authorizedUrl: 'https://api.example.org/mcp/v1',
    },
    local_ro: { enabled: false },
  };
  assert.equal(resolveMcpServerActivationState(remoteSrv, { savedStateMap: matchingSaved }).active, true);
  assert.equal(resolveMcpServerActivationState(localSrv, { savedStateMap: matchingSaved }).active, false);

  // URL change invalidates prior remote authorization (fail-closed)
  const upgradedRemote = { ...remoteSrv, url: 'https://api.example.org/mcp/v2' };
  const upgradedState = resolveMcpServerActivationState(upgradedRemote, { savedStateMap: matchingSaved });
  assert.equal(upgradedState.remoteAuthorized, false);
  assert.equal(upgradedState.enabled, false);
  assert.equal(upgradedState.active, false);
  assert.equal(upgradedState.authorizedUrl, null);

  // Runtime ingestion without savedStateMap: forged active:true with remoteAuthorized:false fails closed
  const forged = projectRuntimeMcpServer(
    { ...remoteSrv, remoteAuthorized: false, enabled: true, active: true },
    { packId: 'demo-pack', presetId: 'demo-mode', packVersionDir: '/packs/demo/1.0.0', includeHostContext: true },
  );
  assert.equal(forged.active, false);
  assert.equal(forged.enabled, false);
  assert.equal(forged.remoteAuthorized, false);
  assert.equal(forged.packId, 'demo-pack');
  assert.equal(forged.presetId, 'demo-mode');
  assert.equal(forged.packVersionDir, '/packs/demo/1.0.0');
  assert.equal(forged.optionalCredentials[0].credentialRef, 'DOMAIN_PACK_DEMO_PACK__API_TOKEN');

  // Inline authorizedUrl mismatch also fails closed
  const inlineMismatch = resolveMcpServerActivationState({
    ...remoteSrv,
    remoteAuthorized: true,
    enabled: true,
    authorizedUrl: 'https://other.example.org/mcp',
  });
  assert.equal(inlineMismatch.active, false);
  assert.equal(inlineMismatch.remoteAuthorized, false);
});

test('extractDeclaredAndRequiredDatasetSlots, computeDatasetSlotStatus, and enrichPublicExtensionDatasetStatus merge pack and preset requirements', () => {
  assert.deepEqual(normalizeDatasetSlotList([' core ', 'core', '', null, 'aux']), ['core', 'aux']);

  const fromManifest = extractDeclaredAndRequiredDatasetSlots({
    dataRequirements: [
      { id: 'core-atlas', required: true },
      { id: 'opt-notes', required: false },
    ],
  });
  assert.deepEqual(fromManifest, {
    declaredDatasetSlots: ['core-atlas', 'opt-notes'],
    requiredDatasetSlots: ['core-atlas'],
  });

  const fromOverlay = extractDeclaredAndRequiredDatasetSlots({
    declaredDatasetSlots: ['slot-a', 'slot-b'],
    requiredDatasetSlots: ['slot-a'],
  });
  assert.deepEqual(fromOverlay, {
    declaredDatasetSlots: ['slot-a', 'slot-b'],
    requiredDatasetSlots: ['slot-a'],
  });

  const statusUnbound = computeDatasetSlotStatus({
    requiredDatasetSlots: ['core-atlas'],
    reportPresets: [{ id: 'p1', datasetRequirements: ['panel-data', 'core-atlas'] }],
    bindings: { 'core-atlas': { path: '/data/core' } },
  });
  assert.deepEqual(statusUnbound, {
    requiredDatasetSlots: ['core-atlas', 'panel-data'],
    boundDatasetSlots: ['core-atlas'],
    missingDatasetSlots: ['panel-data'],
  });

  const enriched = enrichPublicExtensionDatasetStatus({ id: 'atlas-pack' }, statusUnbound);
  assert.deepEqual(enriched, {
    id: 'atlas-pack',
    requiredDatasetSlots: ['core-atlas', 'panel-data'],
    boundDatasetSlots: ['core-atlas'],
    missingDatasetSlots: ['panel-data'],
  });

  // Empty required & bound returns the original reference untouched
  const baseExt = { id: 'optional-pack' };
  const unchanged = enrichPublicExtensionDatasetStatus(
    baseExt,
    computeDatasetSlotStatus({ requiredDatasetSlots: [], reportPresets: [], bindings: {} }),
  );
  assert.equal(unchanged, baseExt);
});

test('projectOverlayExtensionEntry preserves ADR-0018 lazy index pointers and internal environmentNote', () => {
  const entry = projectOverlayExtensionEntry({
    packId: 'indexed-pack',
    versionDir: '/packs/indexed-pack/1.0.0',
    extensionBundlePath: '/packs/indexed-pack/1.0.0/ext.mjs',
    manifest: {
      name: 'Indexed Pack',
      skillsIndex: 'indexes/skills.json',
      quickTasksIndex: 'indexes/quick-tasks.json',
      dataRequirements: [
        { id: 'core-db', required: true },
        { id: 'opt-kb', required: false },
      ],
      isolatedPanels: [{ id: 'overview', title: 'Overview', entry: 'panel/overview.html' }],
      domainMode: {
        presetId: 'indexed-mode',
        name: 'Indexed Mode',
        description: 'Domain mode with lazy index files',
        order: 30,
        basePreset: 'ptc',
        skillMounting: 'dynamic',
        environmentNote: 'Internal host prompt note that must remain in overlay only.',
      },
    },
    resolvedSkills: [
      {
        name: 'indexed-check',
        path: 'skills/indexed-check/SKILL.md',
        role: 'research-action',
        description: 'Check dataset',
        invocationPolicy: 'composable',
        disableModelInvocation: false,
        group: 'qc',
        groupLabel: 'QC',
      },
    ],
    resolvedQuickTasks: [
      {
        id: 'qt-1',
        group: 'qc',
        groupLabel: 'QC',
        title: 'Run QC',
        displayPrompt: 'Run QC now',
        inputMode: 'topic',
      },
    ],
    resolvedMcpServers: [
      {
        serverName: 'local_ro',
        transport: 'stdio',
        endpointScope: 'local_stdio',
        requiresRemoteAuthorization: false,
        readOnly: true,
        declaredTools: [{ name: 'inspect', readOnly: true }],
      },
    ],
  });

  assert.equal(entry.id, 'indexed-pack');
  assert.equal(entry.skillsIndexPath, 'indexes/skills.json');
  assert.equal(entry.quickTasksIndexPath, 'indexes/quick-tasks.json');
  assert.equal(Object.hasOwn(entry, 'inlineSkills'), false);
  assert.equal(Object.hasOwn(entry, 'inlineQuickTasks'), false);
  assert.equal(entry.domainMode.environmentNote, 'Internal host prompt note that must remain in overlay only.');
  assert.deepEqual(entry.declaredDatasetSlots, ['core-db', 'opt-kb']);
  assert.deepEqual(entry.requiredDatasetSlots, ['core-db']);
  assert.equal(entry.extensionModuleUrl, '/thoughtdag/domain-packs/indexed-pack/extension.mjs');
  assert.equal(entry.extensionBundlePath, '/packs/indexed-pack/1.0.0/ext.mjs');
  assert.equal(entry.ledgerRoutes[0].isolatedPanelUrl, '/domain-packs/indexed-pack/overview.html');
  assert.equal(entry.capabilities.dynamicSkillCount, 1);
  assert.equal(entry.capabilities.readOnlyToolCount, 1);
});

test('projectPublicDomainMode and projectPublicExtensionMetadata strictly strip environmentNote and internal paths while validating report/stage descriptors', () => {
  assert.equal(projectPublicDomainMode({ presetId: 'standard', name: 'Builtin' }), null);
  const publicDm = projectPublicDomainMode({
    presetId: 'lab-mode',
    name: 'Lab Mode',
    description: 'Neutral lab mode',
    order: 25,
    basePreset: 'ptc',
    skillMounting: 'dynamic',
    environmentNote: 'MUST_NEVER_BE_PUBLIC',
  });
  assert.deepEqual(publicDm, {
    presetId: 'lab-mode',
    name: 'Lab Mode',
    description: 'Neutral lab mode',
    order: 25,
    basePreset: 'ptc',
    skillMounting: 'dynamic',
  });
  assert.equal(Object.hasOwn(publicDm, 'environmentNote'), false);

  const publicMeta = projectPublicExtensionMetadata(
    {
      id: 'lab-pack',
      name: 'Lab Pack',
      packVersionDir: '/secret/disk/path',
      extensionBundlePath: '/secret/disk/path/ext.mjs',
      extensionModuleUrl: '/thoughtdag/domain-packs/lab-pack/extension.mjs',
      descriptor: { id: 'stale-legacy-descriptor', name: 'Ignored' },
      loopTemplates: [{ id: 'retired' }],
      domainMode: {
        presetId: 'lab-mode',
        name: 'Lab Mode',
        description: 'Neutral lab mode',
        basePreset: 'standard',
        skillMounting: 'dynamic',
        environmentNote: 'SECRET_PROMPT_NOTE',
      },
      ledgerRoutes: [
        'string-route',
        { id: 'panel-1', labelZh: '面板', labelEn: 'Panel', isolatedPanelUrl: '/domain-packs/lab-pack/index.html' },
      ],
      reportPresets: [
        { id: 'ok-report', title: 'OK', mode: 'sidecar', endpoint: '/reports/ok', readOnly: true },
        { id: 'bad-report', title: 'Bad', mode: 'sidecar', endpoint: '/reports/bad', readOnly: false },
      ],
      stageActions: [
        {
          name: 'lab-pack:focus',
          description: 'Focus item',
          readOnly: true,
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          name: 'other-pack:wrong_ns',
          description: 'Wrong namespace',
          readOnly: true,
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      ],
      stageViews: [
        { id: 'lab-view', title: 'Lab View', readOnly: true },
        { id: 'unsafe-view', title: 'Unsafe', readOnly: false },
      ],
    },
    {
      validatedSkills: [
        {
          name: 'lab-check',
          path: 'skills/lab-check/SKILL.md',
          role: 'research-action',
          description: 'Run check',
          invocationPolicy: 'composable',
          disableModelInvocation: false,
          group: 'qc',
          groupLabel: 'QC',
        },
      ],
      validatedQuickTasks: [],
      mcpServers: [{ declaredTools: [{ name: 'ro_tool', readOnly: true }] }],
    },
  );

  assert.equal(Object.hasOwn(publicMeta, 'packVersionDir'), false);
  assert.equal(Object.hasOwn(publicMeta, 'extensionBundlePath'), false);
  assert.equal(Object.hasOwn(publicMeta, 'descriptor'), false);
  assert.equal(Object.hasOwn(publicMeta, 'loopTemplates'), false);
  assert.equal(Object.hasOwn(publicMeta.domainMode, 'environmentNote'), false);
  assert.equal(JSON.stringify(publicMeta).includes('SECRET_PROMPT_NOTE'), false);
  assert.equal(publicMeta.capabilities.dynamicSkillCount, 1);
  assert.equal(publicMeta.capabilities.readOnlyToolCount, 1);
  assert.equal(publicMeta.reportPresets.length, 1);
  assert.equal(publicMeta.stageActions.length, 1);
  assert.equal(publicMeta.stageViews.length, 1);
  assert.equal(publicMeta.slashSkills[0].domainPackId, 'lab-pack');

  const summary = projectPublicDomainModeSummary({
    packId: 'lab-pack',
    packName: 'Lab Pack',
    domainMode: publicMeta.domainMode,
    capabilities: publicMeta.capabilities,
    quickTasks: [],
  });
  assert.equal(summary.presetId, 'lab-mode');
  assert.equal(summary.readOnlyToolCount, 1);
  assert.equal(Object.hasOwn(summary, 'environmentNote'), false);
});

test('resolveMcpServerActivationState and projectRuntimeMcpServer fail closed on malformed ADR-0019 descriptors', () => {
  // Forged requiresRemoteAuthorization: false on remote_https MUST NOT bypass authorization
  const forgedRemote = resolveMcpServerActivationState({
    serverName: 'remote_api',
    transport: 'streamable-http',
    endpointScope: 'remote_https',
    requiresRemoteAuthorization: false,
    url: 'https://api.example.org/mcp',
    enabled: true,
  });
  assert.equal(forgedRemote.endpointScope, 'remote_https');
  assert.equal(forgedRemote.requiresRemoteAuthorization, true);
  assert.equal(forgedRemote.active, false);

  // Unknown endpointScope or contradictory streamable-http + local_stdio must fail closed to remote_https
  const unknownScope = resolveMcpServerActivationState({
    serverName: 'weird_scope',
    transport: 'stdio',
    endpointScope: 'untrusted_custom_scope',
    enabled: true,
  });
  assert.equal(unknownScope.endpointScope, 'remote_https');
  assert.equal(unknownScope.requiresRemoteAuthorization, true);
  assert.equal(unknownScope.active, false);

  const contradictoryHttp = resolveMcpServerActivationState({
    serverName: 'bad_http',
    transport: 'streamable-http',
    endpointScope: 'local_stdio',
    url: 'https://remote.example.org/mcp',
    enabled: true,
  });
  assert.equal(contradictoryHttp.endpointScope, 'remote_https');
  assert.equal(contradictoryHttp.requiresRemoteAuthorization, true);
  assert.equal(contradictoryHttp.active, false);

  // Malformed runtime/args/headers/numeric bounds are sanitized out of projected MCP entries
  const projected = projectRuntimeMcpServer({
    serverName: 'sanitized_srv',
    transport: 'stdio',
    runtime: 'bash',
    args: ['--ok', 123, null, '--flag'],
    headers: { 'X-Valid': '1', 'X-Bad': 42, '': 'empty-key' },
    toolCallTimeoutMs: -500,
    maxInstructionBytes: Number.NaN,
  });
  assert.ok(projected);
  assert.equal(projected.runtime, undefined);
  assert.deepEqual(projected.args, ['--ok', '--flag']);
  assert.deepEqual(projected.headers, { 'X-Valid': '1' });
  assert.equal(projected.toolCallTimeoutMs, undefined);
  assert.equal(projected.maxInstructionBytes, undefined);
});
