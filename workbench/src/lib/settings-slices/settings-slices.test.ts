import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../../packages/workbench-protocols/src/workbench-state-contract.mjs';
import { SettingsRoute } from '../../evidence/SettingsRoute.tsx';
import { resetWorkbenchStore, useWorkbench } from '../../store.ts';
import { emptyHistory } from '../history.ts';
import {
  createInMemoryHostEnvironmentPort,
  withHostEnvironmentPort,
  withHostEnvironmentPortAsync,
  type DesktopPackSummary,
} from '../host-environment-port.ts';
import { renderTsxToStaticMarkup } from '../test-tsx-ssr.ts';
import { createInMemoryMaterialsHost } from '../materials/host.ts';
import { PROJECT_KEY_PREFIX, type WorkbenchEdge, type WorkbenchNode } from '../model.ts';
import { rememberCanvasWorkspace, resetWorkspaceOnboardingCache } from '../canvas-workspace-selection.ts';
import type { WorkspaceConvention } from '../workspace-conventions.ts';
import {
  copyCanvasReadOnlyLink,
  copyCanvasShareSummary,
  countEvidenceNodes,
  exportCanvasHtml,
  exportCanvasSnapshotJson,
  exportCanvasWithSensitivePathGuard,
} from './canvas-backup-slice.ts';
import {
  createDesktopPacksController,
  deriveDegradedDesktopPacks,
} from './desktop-packs-slice.ts';
import {
  createAutoTitlingDiagnosticsController,
  createCardViewDiagnosticsController,
  createHostDiagnosticsController,
  deriveCardViewRoutingState,
  validateCardViewCustomEndpointInput,
} from './diagnostics-and-probes-slice.ts';
import {
  computeModelChannelSelection,
  deriveModelChannelViewModel,
  formatSettingsModelOptionLabel,
} from './model-channel-slice.ts';
import { createRoleLibraryController } from './role-library-slice.ts';
import { createWorkspaceConventionsController } from './workspace-conventions-slice.ts';

// ── 1. Desktop Packs, Release & Write-Only Credential Slice ──────────────────

test('DesktopPacksController manages pack list, import compatibility gate, dataset bind/unbind, MCP/remote auth, write-only credentials, release page, and degraded derivation', async () => {
  const statusListeners = new Set<() => void>();
  const savedCredentials = new Map<string, string>();
  let packEnabled = true;
  let boundPath: string | undefined;
  let mcpEnabled = false;
  let remoteAuthorized = false;
  let importPreviewResult: Record<string, unknown> = {
    ok: true,
    archivePath: '/tmp/neutral.phytorypack',
    packId: 'neutral-pack',
    compatibility: { compatible: true },
  };
  let restartCalls = 0;

  const buildPack = (): DesktopPackSummary => ({
    packId: 'neutral-pack',
    name: 'Neutral Pack',
    activeVersion: '1.2.0',
    enabled: packEnabled,
    status: boundPath ? 'ready' : 'data_missing',
    sidecarStatus: 'ready',
    bindings: boundPath ? { core_slot: { directoryPath: boundPath } } : {},
    dataRequirements: [{ id: 'core_slot', required: true }],
    mcpServers: [{
      serverName: 'remote_srv',
      transport: 'streamable-http',
      endpointScope: 'remote_https',
      url: 'https://mcp.example.org',
      enabled: mcpEnabled,
      remoteAuthorized,
      requiresRemoteAuthorization: true,
    }],
    optionalCredentials: [{
      envVar: 'OPT_API_KEY',
      label: 'Optional Key',
      credentialRef: 'DOMAIN_PACK_NEUTRAL__OPT_API_KEY',
    }],
  });

  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      domainPacks: {
        list: async () => ({
          ok: true,
          packs: [buildPack()],
          banners: [{ packId: 'neutral-pack', code: 'optional_data_mismatch', message: 'optional mismatch' }],
        }),
        importArchive: async (_archivePath, confirmed) => {
          if (!confirmed) return importPreviewResult;
          return { ok: true, packId: 'neutral-pack' };
        },
        setEnabled: async (_packId, enabled) => {
          packEnabled = enabled;
          return { ok: true };
        },
        bindDataset: async (_packId, _reqId, dirPath) => {
          boundPath = dirPath === null ? undefined : '/datasets/core';
          return { ok: true };
        },
        setMcpServerState: async (_packId, _srv, patch) => {
          if (typeof patch.remoteAuthorized === 'boolean') remoteAuthorized = patch.remoteAuthorized;
          if (typeof patch.enabled === 'boolean') mcpEnabled = patch.enabled;
          return { ok: true };
        },
        restartEngine: async () => {
          restartCalls += 1;
          return { ok: true };
        },
        onStatusChanged: (cb) => {
          statusListeners.add(cb);
          return () => { statusListeners.delete(cb); };
        },
      },
      credentials: {
        describe: async (ref) => ({
          configured: savedCredentials.has(ref),
          source: savedCredentials.has(ref) ? 'vault' : undefined,
          writable: true,
        }),
        set: async (ref, value) => {
          savedCredentials.set(ref, value);
          return { configured: true, source: 'vault', writable: true };
        },
        unset: async (ref) => {
          savedCredentials.delete(ref);
          return { configured: false, writable: true };
        },
      },
      releaseInfo: {
        get: async () => ({ currentVersion: '0.5.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
        openReleasesPage: async () => false,
      },
    },
  });

  const controller = createDesktopPacksController(env);
  const snap0a = controller.getSnapshot();
  const snap0b = controller.getSnapshot();
  assert.equal(Object.is(snap0a, snap0b), true, 'snapshot must be referentially stable');

  const stop = controller.start();
  await new Promise((resolve) => setTimeout(resolve, 10));

  let snap = controller.getSnapshot();
  assert.equal(snap.hasDomainPacksBridge, true);
  assert.equal(snap.releaseInfo?.currentVersion, '0.5.0');
  assert.equal(snap.packs.length, 1);
  assert.deepEqual(snap.degradedPacks, [
    { packId: 'neutral-pack', label: 'data_missing' },
    { packId: 'neutral-pack', label: 'optional_data_mismatch' },
  ]);
  assert.equal(snap.credentialStatuses['DOMAIN_PACK_NEUTRAL__OPT_API_KEY']?.configured, false);

  // Write-only credential save clears draft immediately and never exposes plaintext
  controller.setCredentialDraft('DOMAIN_PACK_NEUTRAL__OPT_API_KEY', '  super-secret-token  ');
  await controller.savePackCredential('neutral-pack', snap.packs[0].optionalCredentials![0]);
  snap = controller.getSnapshot();
  assert.equal(savedCredentials.get('DOMAIN_PACK_NEUTRAL__OPT_API_KEY'), 'super-secret-token');
  assert.equal(snap.credentialDrafts['DOMAIN_PACK_NEUTRAL__OPT_API_KEY'], '');
  assert.equal(snap.credentialStatuses['DOMAIN_PACK_NEUTRAL__OPT_API_KEY']?.configured, true);
  assert.equal(JSON.stringify(snap).includes('super-secret-token'), false, 'plaintext must never remain in snapshot');

  // Clear credential
  await controller.clearPackCredential('neutral-pack', snap.packs[0].optionalCredentials![0]);
  assert.equal(controller.getSnapshot().credentialStatuses['DOMAIN_PACK_NEUTRAL__OPT_API_KEY']?.configured, false);

  // Remote HTTPS authorization enables both remoteAuthorized & enabled
  await controller.toggleRemoteAuth('neutral-pack', snap.packs[0].mcpServers![0]);
  assert.equal(remoteAuthorized, true);
  assert.equal(mcpEnabled, true);

  // Bind & unbind dataset
  await controller.bindDatasetSlot('neutral-pack', 'core_slot');
  assert.equal(controller.getSnapshot().packs[0].bindings?.core_slot?.directoryPath, '/datasets/core');
  await controller.unbindDatasetSlot('neutral-pack', 'core_slot');
  assert.equal(controller.getSnapshot().packs[0].bindings?.core_slot, undefined);

  // Import compatibility block vs confirmed install
  importPreviewResult = { ok: true, compatibility: { compatible: false, reasons: ['hostContractVersion mismatch'] } };
  await controller.importPack();
  assert.match(controller.getSnapshot().packMessage ?? '', /导入已拦截：hostContractVersion mismatch/);

  importPreviewResult = { ok: true, archivePath: '/tmp/neutral.phytorypack', packId: 'neutral-pack', compatibility: { compatible: true } };
  await controller.importPack();
  assert.match(controller.getSnapshot().packMessage ?? '', /已安装 neutral-pack/);

  // Toggle enabled & restart engine
  await controller.setPackEnabled('neutral-pack', false);
  assert.equal(packEnabled, false);
  await controller.restartEngine();
  assert.equal(restartCalls, 1);

  // Failed openReleasesPage sets releaseError
  await controller.openReleasesPage();
  assert.match(controller.getSnapshot().releaseError ?? '', /无法打开 GitHub Releases/);

  // Status changed callback refreshes packs
  boundPath = '/datasets/live';
  for (const listener of statusListeners) listener();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(controller.getSnapshot().packs[0].status, 'ready');

  stop();
  assert.equal(statusListeners.size, 0, 'stop detaches onStatusChanged listener');

  // Pure degraded derivation check
  assert.deepEqual(
    deriveDegradedDesktopPacks(
      [{ packId: 'p1', status: 'ready', sidecarStatus: 'degraded' }],
      [],
    ),
    [{ packId: 'p1', label: 'degraded' }],
  );
});

// ── 2. Model Catalog & Execution Channel Slice ───────────────────────────────

test('ModelChannelSlice derives canonical model IDs, reconciles reasoning effort, and formats localized labels', () => {
  const env = createInMemoryHostEnvironmentPort({
    initialModelCatalog: {
      models: [
        { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
        {
          id: 'openai::o3',
          name: 'o3',
          provider: 'openai',
          providerName: 'OpenAI',
          reasoning: { defaultEffort: 'medium', efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'xhigh', name: 'Max' }] },
        },
        { id: 'openai::gpt-4o', name: 'GPT-4o', provider: 'openai', providerName: 'OpenAI' },
      ],
      defaultSelection: { provider: 'openai', model: 'o3', reasoningEffort: 'medium' },
    },
  });

  const vm = deriveModelChannelViewModel({
    snapshot: env.catalog.getModelCatalogSnapshot(),
    agentModel: 'harness/agent/openai/o3',
    agentReasoningEffort: 'xhigh',
    locale: 'zh',
  });
  assert.equal(vm.selectedModel, 'openai::o3');
  assert.equal(vm.hasSelectedInCatalog, true);
  assert.equal(vm.resolvedEntry.supportsReasoning, true);
  assert.equal(vm.effectiveReasoningEffort, 'xhigh');
  assert.equal(vm.overrideOptions.length, 2);

  // Switching from reasoning model to non-reasoning model clears incompatible reasoning effort
  const change = computeModelChannelSelection({
    nextValue: 'openai::gpt-4o',
    currentEffort: 'xhigh',
    catalog: env.catalog.getModelCatalogSnapshot().catalog,
  });
  assert.equal(change.settingsModelId, 'harness/agent/openai/gpt-4o');
  assert.equal(change.nextReasoningEffort, '');
  assert.equal(change.shouldUpdateReasoningEffort, true);

  // Localized option labels
  const hostLabelEn = formatSettingsModelOptionLabel(
    vm.modelOptions[0],
    vm.resolvedHostDefault,
    vm.modelCatalog,
    'en',
  );
  assert.match(hostLabelEn, /Host default model/);
  const modelLabel = formatSettingsModelOptionLabel(
    vm.modelOptions[1],
    vm.resolvedHostDefault,
    vm.modelCatalog,
    'zh',
  );
  assert.equal(modelLabel, 'o3 · OpenAI');
});

// ── 3. Workspace Conventions Slice ───────────────────────────────────────────

test('WorkspaceConventionsController loads bound workspace convention, persists drafts, guards stale switches, and syncs events without self-echo', async () => {
  resetWorkspaceOnboardingCache();
  const conventions = new Map<string, WorkspaceConvention>([
    ['ws-a', { workspaceId: 'ws-a', version: 2, text: 'Alpha convention' }],
    ['ws-b', { workspaceId: 'ws-b', version: 1, text: 'Beta convention' }],
  ]);

  const materialsHost = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-a', title: 'Workspace A' },
      { workspaceId: 'ws-b', title: 'Workspace B' },
    ],
  });
  const env = createInMemoryHostEnvironmentPort({ materialsHost });

  await withHostEnvironmentPortAsync(env, async () => {
    rememberCanvasWorkspace('proj-conv', 'ws-b');

    const savedEvents: Array<{ workspaceId: string; version: number; source?: string }> = [];
    env.events.onWorkspaceConventionSaved((detail) => savedEvents.push(detail));

    let readCount = 0;
    const controller = createWorkspaceConventionsController({
      projectId: 'proj-conv',
      env,
      readConvention: async (wsId) => {
        readCount += 1;
        return conventions.get(wsId) ?? null;
      },
      saveConvention: async (wsId, text) => {
        const next: WorkspaceConvention = {
          workspaceId: wsId,
          version: (conventions.get(wsId)?.version ?? 0) + 1,
          text,
        };
        conventions.set(wsId, next);
        return next;
      },
    });

    const stop = controller.start();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Bound workspace ws-b wins over first workspace ws-a
    let snap = controller.getSnapshot();
    assert.equal(snap.activeWorkspaceId, 'ws-b');
    assert.equal(snap.ready, true);
    assert.equal(snap.text, 'Beta convention');
    assert.equal(snap.version, 1);

    // Editing updates text and writes local draft
    controller.updateText('Beta v2 draft');
    assert.equal(controller.getSnapshot().text, 'Beta v2 draft');

    // Saving clears draft, increments version, emits source:'settings', and does NOT trigger self-reload
    const readsBeforeSave = readCount;
    await controller.save();
    await new Promise((resolve) => setTimeout(resolve, 10));
    snap = controller.getSnapshot();
    assert.equal(snap.version, 2);
    assert.equal(readCount, readsBeforeSave, 'settings self-save must not re-fetch convention');
    assert.deepEqual(savedEvents.at(-1), { workspaceId: 'ws-b', version: 2, source: 'settings' });

    // External dialog save DOES trigger reload
    conventions.set('ws-b', { workspaceId: 'ws-b', version: 3, text: 'Dialog updated' });
    env.events.emitWorkspaceConventionSaved({ workspaceId: 'ws-b', version: 3, source: 'dialog' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(controller.getSnapshot().text, 'Dialog updated');
    assert.equal(controller.getSnapshot().version, 3);

    // Switching workspace loads ws-a
    controller.selectWorkspace('ws-a');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(controller.getSnapshot().activeWorkspaceId, 'ws-a');
    assert.equal(controller.getSnapshot().text, 'Alpha convention');

    stop();
  });
});

// ── 4. Role Library Dual-Persistence Slice ───────────────────────────────────

test('RoleLibraryController merges host + local custom/hidden roles, backfills host when local has extras, and persists mutations', async () => {
  const putPayloads: unknown[] = [];
  let hostRoleLib = {
    custom: [{ id: 'host-pi', name: 'Host PI', prompt: 'From host' }],
    hidden: ['skeptic'],
  };

  const env = createInMemoryHostEnvironmentPort({
    storage: {
      'phytory.roleLib': JSON.stringify({
        custom: [
          { id: 'host-pi', name: 'Stale Local PI', prompt: 'Should lose to host' },
          { id: 'local-only', name: 'Local Biostat', prompt: 'Check power' },
        ],
        hidden: ['editor'],
      }),
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      assert.equal(url, WORKBENCH_STATE_PATHS.roleLibrary);
      if (method === 'GET') {
        return Response.json(hostRoleLib);
      }
      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        putPayloads.push(body);
        hostRoleLib = { custom: body.custom, hidden: body.hidden };
        return Response.json({ ok: true });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch,
  });

  const controller = createRoleLibraryController(env);
  const merged = await controller.hydrateFromHost();

  // Host wins on duplicate ID, local-only appended, hidden unioned
  assert.deepEqual(merged.custom.map((r) => `${r.id}:${r.name}`), [
    'host-pi:Host PI',
    'local-only:Local Biostat',
  ]);
  assert.deepEqual([...merged.hidden].sort(), ['editor', 'skeptic']);
  // Host backfill PUT issued with schemaVersion
  assert.equal(putPayloads.length, 1);
  assert.equal((putPayloads[0] as { schemaVersion?: number }).schemaVersion, WORKBENCH_STATE_SCHEMA_VERSION);

  // Validation rejects empty draft
  const invalid = controller.addCustomRole({ id: '', name: 'X', prompt: 'Y' });
  assert.equal(invalid.ok, false);

  // Add custom role persists to both localStorage and host PUT
  const added = controller.addCustomRole({ id: 'reviewer-2', name: 'Reviewer 2', prompt: 'Be strict' });
  assert.equal(added.ok, true);
  assert.equal(added.role?.id, 'reviewer-2');
  assert.equal(putPayloads.length, 2);
  assert.match(env.storageMap.get('phytory.roleLib') ?? '', /reviewer-2/);

  // Toggle builtin & delete custom report whether active agent role should clear
  assert.equal(controller.toggleBuiltin('critic', false, 'critic').clearActiveRole, true);
  assert.equal(controller.deleteCustom('reviewer-2', 'reviewer-2').clearActiveRole, true);
  assert.equal(controller.getSnapshot().roleLib.custom.some((r) => r.id === 'reviewer-2'), false);
});

// ── 5. Auto-Titling, Card View & Host Diagnostics Slice ──────────────────────

test('Diagnostics & Probes controllers load/refresh host diagnostics, auto-titling audit, and card-view routing without test-only props', async () => {
  const env = createInMemoryHostEnvironmentPort({
    readHostDiagnostics: async () => ({
      version: { version: '2.4.0', latest: '2.5.0' },
      sessionCount: 7,
      error: null,
    }),
    titleClient: {
      fetchAuditSummary: async () => ({
        ok: true,
        data: {
          ok: true,
          totalCalls: 5,
          renamedCount: 4,
          keptCount: 1,
          lockedCount: 0,
          fallbackCount: 0,
          errorCount: 0,
          totalInputTokens: 900,
          totalOutputTokens: 60,
          recentEvents: [],
        },
      }),
    },
    cardViewClient: {
      fetchModels: async () => ({
        ok: true,
        data: {
          ok: true,
          magpieConnected: true,
          magpieOrigin: 'http://127.0.0.1:3425',
          decisionModels: [{ id: 'clef-flash', name: 'clef-flash', provider: 'magpie', isGroup: false, endpoints: [] }],
          llmFallbackAvailable: true,
        },
      }),
      fetchAudit: async () => ({
        ok: true,
        data: {
          ok: true,
          totalCalls: 10,
          upgradedCount: 6,
          keptCompactCount: 4,
          fallbackCount: 0,
          errorCount: 0,
          driverCounts: { decisions: 10, systemone: 0, llm: 0, fallback: 0 },
          avgDurationMs: 120,
          totalInputTokens: 400,
          totalOutputTokens: 0,
          recentEvents: [],
        },
      }),
    },
  });

  const hostDiag = createHostDiagnosticsController(env);
  await hostDiag.loadDiagnostics();
  assert.deepEqual(hostDiag.getSnapshot(), {
    version: { version: '2.4.0', latest: '2.5.0' },
    sessionCount: 7,
    error: null,
  });

  const titleDiag = createAutoTitlingDiagnosticsController(env);
  await titleDiag.loadAudit();
  assert.equal(titleDiag.getSnapshot().loading, false);
  assert.equal(titleDiag.getSnapshot().result?.ok, true);

  const cardDiag = createCardViewDiagnosticsController(env);
  await Promise.all([cardDiag.probeModels(false), cardDiag.loadAudit()]);
  const cardSnap = cardDiag.getSnapshot();
  assert.equal(cardSnap.modelsProbing, false);
  assert.equal(cardSnap.auditLoading, false);

  const routing = deriveCardViewRoutingState({
    enabled: true,
    strategy: 'auto',
    decisionModel: '',
    fallbackModel: '',
    customEndpoint: '',
    modelsResult: cardSnap.modelsResult,
    modelCatalog: env.catalog.getModelCatalogSnapshot().catalog,
    locale: 'zh',
  });
  assert.equal(routing.magpieTierState.tone, 'ready');
  assert.equal(routing.auditStatusPill.tone, 'native');
  assert.equal(routing.effectiveSelectedDecisionModel, 'clef-flash');

  // Custom endpoint validation rejects credentials & query strings, accepts clean http(s)
  assert.equal(validateCardViewCustomEndpointInput('http://user:pass@127.0.0.1:8094', 'zh').ok, false);
  assert.equal(validateCardViewCustomEndpointInput('http://127.0.0.1:8094?foo=1', 'en').ok, false);
  const validEp = validateCardViewCustomEndpointInput('http://127.0.0.1:8094/', 'zh');
  assert.equal(validEp.ok, true);
  if (validEp.ok) assert.equal(validEp.normalized, 'http://127.0.0.1:8094');
});

// ── 6. Canvas Backup & Export Slice ──────────────────────────────────────────

test('CanvasBackupSlice exports IDB JSON snapshot, XSS-escaped HTML, share summary, and read-only link via Environment Port', async () => {
  const nodes: WorkbenchNode[] = [
    {
      id: 'n-1',
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: '<script>alert(1)</script>',
        response: 'Safe answer',
        summary: '',
        record: {
          id: 'rec-1',
          summary: 'Verified <finding> & result',
          validation: { state: 'verified' },
        },
      } as unknown as WorkbenchNode['data'],
    },
  ];
  const edges: WorkbenchEdge[] = [];

  const env = createInMemoryHostEnvironmentPort({
    canvasSnapshots: {
      [`${PROJECT_KEY_PREFIX}proj-bak`]: { version: 2, persisted: true, state: { nodes, edges } },
    },
    now: () => new Date('2026-12-09T10:00:00.000Z'),
  });

  assert.equal(countEvidenceNodes(nodes), 1);

  // JSON export uses persisted IDB snapshot for project source
  const jsonRes = await exportCanvasSnapshotJson({
    source: 'project',
    projectId: 'proj-bak',
    projectName: 'Backup Canvas',
    tutorialActive: false,
    nodes,
    edges,
  }, env);
  assert.equal(jsonRes.filename, 'phytory-canvas-2026-12-09.json');
  assert.equal(env.downloads.length, 1);
  const parsed = JSON.parse(env.downloads[0].text) as { counts: { evidence: number }; graph: { persisted?: boolean } };
  assert.equal(parsed.counts.evidence, 1);
  assert.equal(parsed.graph.persisted, true);

  // HTML export escapes dangerous markup
  const htmlRes = exportCanvasHtml({
    source: 'project',
    projectId: 'proj-bak',
    projectName: '<b>Canvas</b>',
    tutorialActive: false,
    nodes,
    edges,
  }, env);
  assert.equal(htmlRes.filename, 'phytory-canvas-2026-12-09.html');
  assert.equal(env.downloads[1].mimeType, 'text/html');
  assert.equal(env.downloads[1].text.includes('<script>alert(1)</script>'), false);
  assert.match(env.downloads[1].text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(env.downloads[1].text, /&lt;finding&gt; &amp; result/);

  // Share summary copies to port clipboard
  const summaryRes = await copyCanvasShareSummary({
    source: 'project',
    projectId: 'proj-bak',
    projectName: 'Backup Canvas',
    tutorialActive: false,
    nodes,
    edges,
  }, env);
  assert.equal(summaryRes.ok, true);
  assert.match(env.clipboardWrites[0], /Verified <finding> & result/);

  // Read-only link copy reports error gracefully when clipboard fails
  const failingEnv = createInMemoryHostEnvironmentPort({
    clipboardHandler: async () => {
      throw new Error('Clipboard denied');
    },
  });
  const linkErr = await copyCanvasReadOnlyLink({ nodes, edges }, failingEnv);
  assert.equal(linkErr.ok, false);
  assert.equal(linkErr.toast.kind, 'error');
});

test('Slice 6 guarded export scans serialized JSON/HTML for sensitive local paths and gates download on boundary confirmation', async () => {
  const cleanNodes: WorkbenchNode[] = [
    {
      id: 'n-clean',
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: 'Compare cohort metrics',
        response: 'Stored in workspace relative path data/cohort.csv',
        summary: 'Clean summary',
        record: null,
      } as unknown as WorkbenchNode['data'],
    },
  ];
  const edges: WorkbenchEdge[] = [];
  const cleanEnv = createInMemoryHostEnvironmentPort({
    now: () => new Date('2026-12-12T10:00:00.000Z'),
  });
  let confirmCalls = 0;

  // 1. Clean JSON (zh) & HTML (en) download immediately without prompting confirmation
  const cleanJson = await exportCanvasWithSensitivePathGuard({
    format: 'json',
    context: {
      source: 'project',
      projectId: 'proj-clean',
      projectName: 'Clean Canvas',
      tutorialActive: false,
      nodes: cleanNodes,
      edges,
    },
    locale: 'zh',
    env: cleanEnv,
    requestConfirm: async () => {
      confirmCalls += 1;
      return true;
    },
  });
  assert.equal(confirmCalls, 0);
  assert.equal(cleanJson.ok, true);
  assert.equal(cleanJson.canceled, false);
  assert.equal(cleanJson.findings.length, 0);
  assert.equal(cleanJson.toast.kind, 'success');
  assert.match(cleanJson.toast.message, /JSON/);
  assert.equal(cleanEnv.downloads.length, 1);
  assert.equal(cleanEnv.downloads[0].filename, 'phytory-canvas-2026-12-12.json');
  assert.equal(cleanEnv.downloads[0].mimeType, 'application/json');

  const cleanHtml = await exportCanvasWithSensitivePathGuard({
    format: 'html',
    context: {
      source: 'project',
      projectId: 'proj-clean',
      projectName: 'Clean Canvas',
      tutorialActive: false,
      nodes: cleanNodes,
      edges,
    },
    locale: 'en',
    env: cleanEnv,
    requestConfirm: async () => {
      confirmCalls += 1;
      return true;
    },
  });
  assert.equal(confirmCalls, 0);
  assert.equal(cleanHtml.ok, true);
  assert.equal(cleanHtml.canceled, false);
  assert.equal(cleanHtml.findings.length, 0);
  assert.equal(cleanHtml.toast.kind, 'success');
  assert.match(cleanHtml.toast.message, /Exported canvas HTML/i);
  assert.equal(cleanEnv.downloads.length, 2);
  assert.equal(cleanEnv.downloads[1].filename, 'phytory-canvas-2026-12-12.html');
  assert.equal(cleanEnv.downloads[1].mimeType, 'text/html');

  // 2. Sensitive path present in node content: cancel blocks download, confirm proceeds unrewritten
  const leakyNodes: WorkbenchNode[] = [
    {
      id: 'n-leak',
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: 'Inspect /Users/operator/private/cohort.csv',
        response: 'Also read C:\\Users\\operator\\notes.txt',
        summary: '',
        record: {
          id: 'rec-leak',
          summary: 'Evidence loaded from /Users/operator/private/cohort.csv',
          validation: { state: 'verified' },
        },
      } as unknown as WorkbenchNode['data'],
    },
  ];
  const leakyEnv = createInMemoryHostEnvironmentPort({
    now: () => new Date('2026-12-12T10:00:00.000Z'),
  });
  const confirmPrompts: Array<{ title: string; message: string; details?: string[]; defaultFocus?: string }> = [];

  const canceledJson = await exportCanvasWithSensitivePathGuard({
    format: 'json',
    context: {
      source: 'project',
      projectId: 'proj-leak',
      projectName: 'Leaky Canvas',
      tutorialActive: false,
      nodes: leakyNodes,
      edges,
    },
    locale: 'zh',
    env: leakyEnv,
    requestConfirm: async (opts) => {
      confirmPrompts.push(opts);
      return false;
    },
  });
  assert.equal(canceledJson.ok, false);
  assert.equal(canceledJson.canceled, true);
  assert.ok(canceledJson.findings.length >= 2);
  assert.equal(leakyEnv.downloads.length, 0, 'canceling boundary confirmation must block JSON download');
  assert.equal(canceledJson.toast.kind, 'info');
  assert.equal(confirmPrompts.length, 1);
  assert.equal(confirmPrompts[0].defaultFocus, 'cancel');
  assert.ok(confirmPrompts[0].details && confirmPrompts[0].details.length > 0);

  const confirmedJson = await exportCanvasWithSensitivePathGuard({
    format: 'json',
    context: {
      source: 'project',
      projectId: 'proj-leak',
      projectName: 'Leaky Canvas',
      tutorialActive: false,
      nodes: leakyNodes,
      edges,
    },
    locale: 'en',
    env: leakyEnv,
    requestConfirm: async (opts) => {
      confirmPrompts.push(opts);
      return true;
    },
  });
  assert.equal(confirmedJson.ok, true);
  assert.equal(confirmedJson.canceled, false);
  assert.ok(confirmedJson.findings.length >= 2);
  assert.equal(confirmedJson.toast.kind, 'success');
  assert.match(confirmedJson.toast.message, /local paths acknowledged/i);
  assert.equal(leakyEnv.downloads.length, 1);
  assert.match(leakyEnv.downloads[0].text, /\/Users\/operator\/private\/cohort\.csv/);

  // 3. HTML export boundary confirmation: cancel blocks, confirm downloads
  const canceledHtml = await exportCanvasWithSensitivePathGuard({
    format: 'html',
    context: {
      source: 'project',
      projectId: 'proj-leak',
      projectName: 'Leaky Canvas',
      tutorialActive: false,
      nodes: leakyNodes,
      edges,
    },
    locale: 'zh',
    env: leakyEnv,
    requestConfirm: async () => false,
  });
  assert.equal(canceledHtml.ok, false);
  assert.equal(canceledHtml.canceled, true);
  assert.ok(canceledHtml.findings.length >= 1);
  assert.equal(leakyEnv.downloads.length, 1, 'canceling boundary confirmation must block HTML download');

  const confirmedHtml = await exportCanvasWithSensitivePathGuard({
    format: 'html',
    context: {
      source: 'project',
      projectId: 'proj-leak',
      projectName: 'Leaky Canvas',
      tutorialActive: false,
      nodes: leakyNodes,
      edges,
    },
    locale: 'zh',
    env: leakyEnv,
    requestConfirm: async () => true,
  });
  assert.equal(confirmedHtml.ok, true);
  assert.equal(confirmedHtml.canceled, false);
  assert.equal(leakyEnv.downloads.length, 2);
  assert.equal(leakyEnv.downloads[1].mimeType, 'text/html');
  assert.match(leakyEnv.downloads[1].text, /\/Users\/operator\/private\/cohort\.csv/);

  // 4. HTML export only scans actual HTML payload (does not false-positive on fields omitted from HTML)
  const responseOnlyLeakNodes: WorkbenchNode[] = [
    {
      id: 'n-resp-only',
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: 'Clean question title',
        response: 'Raw response mentions /Users/operator/private.txt',
        summary: '',
        record: null,
      } as unknown as WorkbenchNode['data'],
    },
  ];
  let htmlOnlyConfirmCalls = 0;
  const htmlOnlyEnv = createInMemoryHostEnvironmentPort({
    now: () => new Date('2026-12-12T10:00:00.000Z'),
  });
  const htmlNoLeak = await exportCanvasWithSensitivePathGuard({
    format: 'html',
    context: {
      source: 'project',
      projectId: 'proj-resp',
      projectName: 'Clean Title',
      tutorialActive: false,
      nodes: responseOnlyLeakNodes,
      edges,
    },
    locale: 'zh',
    env: htmlOnlyEnv,
    requestConfirm: async () => {
      htmlOnlyConfirmCalls += 1;
      return false;
    },
  });
  assert.equal(htmlOnlyConfirmCalls, 0);
  assert.equal(htmlNoLeak.ok, true);
  assert.equal(htmlOnlyEnv.downloads.length, 1);
});

// ── 7. SettingsRoute Integration via Fake Environment Port (Zero Window Mocks) ──

test('SettingsRoute renders all six slices via fake HostEnvironmentPort with zero global window monkey-patching', async () => {
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      domainPacks: {
        list: async () => ({ ok: true, packs: [], banners: [] }),
      },
      releaseInfo: {
        get: async () => ({ currentVersion: '0.6.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
        openReleasesPage: async () => true,
      },
    },
    materialsHost: createInMemoryMaterialsHost({
      workspaces: [{ workspaceId: 'ws-demo', title: 'Demo Lab Workspace', path: '/tmp/demo' }],
    }),
    storage: {
      'phytory.roleLib': JSON.stringify({
        custom: [{ id: 'custom-stat', name: '统计复核员', prompt: 'Inspect variance' }],
        hidden: [],
      }),
    },
    initialModelCatalog: {
      models: [
        { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
        {
          id: 'magpie::gpt-5',
          name: 'GPT-5',
          provider: 'magpie',
          providerName: 'Magpie',
          reasoning: { defaultEffort: 'medium', efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] },
        },
      ],
      defaultSelection: { provider: 'magpie', model: 'gpt-5', reasoningEffort: 'medium' },
    },
    readConnectionSummary: () => ({
      loaded: true,
      hasAnyAvailableModel: true,
      magpie: { connected: true, baseURL: 'http://127.0.0.1:3425', api: 'openai-completions', modelCount: 1, keyConfigured: true },
      deepseek: { available: true, signedIn: true, label: 'researcher@example.org' },
    }),
    canOpenModelConnection: () => true,
    openModelConnection: () => true,
    initialTitleAudit: {
      ok: true,
      data: {
        ok: true,
        totalCalls: 9,
        renamedCount: 7,
        keptCount: 2,
        lockedCount: 0,
        fallbackCount: 0,
        errorCount: 0,
        totalInputTokens: 1200,
        totalOutputTokens: 90,
        recentEvents: [],
      },
    },
    initialCardViewModels: {
      ok: true,
      data: {
        ok: true,
        magpieConnected: true,
        magpieOrigin: 'http://127.0.0.1:3425',
        decisionModels: [{ id: 'clef-flash', name: 'clef-flash', provider: 'magpie', isGroup: false, endpoints: [] }],
        llmFallbackAvailable: true,
      },
    },
    initialCardViewAudit: {
      ok: true,
      data: {
        ok: true,
        totalCalls: 6,
        upgradedCount: 4,
        keptCompactCount: 2,
        fallbackCount: 0,
        errorCount: 0,
        driverCounts: { decisions: 6, systemone: 0, llm: 0, fallback: 0 },
        avgDurationMs: 110,
        totalInputTokens: 310,
        totalOutputTokens: 0,
        recentEvents: [],
      },
    },
  });

  const patch = {
    ready: true,
    source: 'project' as const,
    readOnly: false,
    route: 'aux' as const,
    locale: 'zh' as const,
    projectId: 'proj-int',
    projectName: '集成验证画布',
    agentModel: 'harness/agent/magpie/gpt-5',
    agentReasoningEffort: 'high',
    settingsCategory: 'all' as const,
    settingsFocusSection: null,
    nodes: [],
    edges: [],
    history: emptyHistory(),
  };

  useWorkbench.setState(patch);
  const init = useWorkbench.getInitialState() as unknown as Record<string, unknown>;
  const prev: Record<string, unknown> = {};
  for (const k of Object.keys(patch)) prev[k] = init[k];
  Object.assign(init, patch);

  try {
    const html = await withHostEnvironmentPortAsync(env, () => {
      withHostEnvironmentPort(env, () => rememberCanvasWorkspace('proj-int', 'ws-demo'));
      return renderTsxToStaticMarkup(React.createElement(SettingsRoute, { env }));
    });

    assert.match(html, /data-settings-section="models"/);
    assert.match(html, /data-model-option="magpie::gpt-5"/);
    assert.match(html, /data-reasoning-effort-select=""/);
    assert.match(html, /data-settings-open-model-connection=""/);
    assert.match(html, /http:\/\/127\.0\.0\.1:3425（1 个模型）/);
    assert.match(html, /已登录 · researcher@example\.org/);
    assert.match(html, /Demo Lab Workspace/);
    assert.match(html, /统计复核员（自定义）/);
    assert.match(html, /data-auto-title-stat="calls"[^>]*>[\s\S]*9/);
    assert.match(html, /原生决策已激活/);
    assert.match(html, /data-settings-section="desktop-domain-packs"/);
    assert.match(html, /data-settings-section="desktop-release"/);
  } finally {
    Object.assign(init, prev);
    resetWorkbenchStore();
  }
});
