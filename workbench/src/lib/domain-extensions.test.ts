import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { afterEach, beforeEach } from 'node:test';
import {
  clearDomainExtensions,
  domainExtensionRegistryApi,
  getDomainApiBase,
  getDomainCanvasExamples,
  getDomainCorpora,
  getDomainExtensions,
  getDomainLedgerRoutes,
  getDomainModes,
  getDomainPredictionPolicy,
  getDomainPresets,
  getDomainReportPresets,
  getDomainResearchExample,
  getDomainSlashSkills,
  getDomainStageActions,
  getDomainStageViews,
  hydrateDomainExtensionsFromHost,
  isScientificPreset,
  registerDomainExtension,
  resolveDomainLegacyEntityAlias,
  resolveLedgerTabRoute,
  useDomainExtensions,
  useDomainReportPresets,
  useDomainStageActions,
  useDomainStageViews,
} from './domain-extensions.ts';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  clearDomainExtensions();
});

afterEach(() => {
  clearDomainExtensions();
  globalThis.fetch = originalFetch;
});

test('pure base mode exposes zero domain extensions, routes, presets, or apiBase', () => {
  assert.equal(typeof useDomainExtensions, 'function');
  assert.deepEqual(getDomainExtensions(), []);
  assert.deepEqual(getDomainLedgerRoutes(), []);
  assert.deepEqual(getDomainCanvasExamples(), []);
  assert.deepEqual(getDomainCorpora(), []);
  assert.deepEqual(getDomainPresets(), []);
  assert.deepEqual(getDomainSlashSkills(), []);
  assert.equal(getDomainApiBase(), null);
  assert.equal(getDomainPredictionPolicy(), null);
  assert.equal(getDomainResearchExample(), null);
  assert.equal(isScientificPreset(undefined), false);
  assert.equal(isScientificPreset('standard'), false);
  assert.equal(isScientificPreset('relation-research'), false);
  assert.equal(resolveDomainLegacyEntityAlias({ type: 'gene', id: 'G1', label: 'alias' }), null);
});

test('registerDomainExtension populates slots and clearDomainExtensions resets cleanly', () => {
  registerDomainExtension({
    id: 'test-pack',
    apiBase: '/domain-test/api',
    ledgerRoutes: [
      { id: 'custom-panel', labelZh: '自定义面板', labelEn: 'Custom', isolatedPanelUrl: '/domain-packs/test/index.html' },
    ],
    presets: [
      { id: 'domain-sci', name: '领域模式', scientific: true },
      { id: 'domain-helper', name: '辅助模式', scientific: false },
    ],
    slashSkills: [{ name: 'domain-scout', insertAfter: 'paper-plot' }],
    predictionPolicy: {
      conditions: ['cond_a', 'cond_b'],
      readTools: ['tool_read'],
      pairedTools: ['tool_paired'],
    },
    researchExample: {
      label: 'EntityA × EntityB',
      endpoints: [{ type: 'gene', id: 'G_DEMO' }, { type: 'metabolite', id: 'M_DEMO' }],
    },
    legacyEntityAliases: [
      { type: 'gene', id: 'G_OLD', forbiddenLabel: 'legacy-name' },
    ],
  });

  assert.equal(getDomainExtensions().length, 1);
  assert.equal(getDomainApiBase(), '/domain-test/api');
  assert.deepEqual(getDomainLedgerRoutes().map((r) => r.id), ['custom-panel']);
  assert.equal(getDomainLedgerRoutes()[0].isolatedPanelUrl, '/domain-packs/test/index.html');
  assert.equal(isScientificPreset('domain-sci'), true);
  assert.equal(isScientificPreset('domain-helper'), false);
  assert.deepEqual(getDomainSlashSkills(), [{ name: 'domain-scout', insertAfter: 'paper-plot' }]);
  assert.deepEqual(getDomainPredictionPolicy()?.conditions, ['cond_a', 'cond_b']);
  assert.equal(getDomainResearchExample()?.label, 'EntityA × EntityB');
  assert.match(
    resolveDomainLegacyEntityAlias({ type: 'gene', id: 'G_OLD', label: ' LEGACY-NAME ' }) ?? '',
    /实体身份不匹配/,
  );
  assert.equal(resolveDomainLegacyEntityAlias({ type: 'gene', id: 'G_OLD', label: 'valid-name' }), null);

  clearDomainExtensions();
  assert.deepEqual(getDomainExtensions(), []);
  assert.equal(getDomainApiBase(), null);
  assert.equal(isScientificPreset('domain-sci'), false);
});

test('hydrateDomainExtensionsFromHost resolves cleanly to [] on 404 or empty array without calling domain APIs', async () => {
  const seenUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    seenUrls.push(url);
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const missingResult = await hydrateDomainExtensionsFromHost();
  assert.deepEqual(missingResult, []);
  assert.deepEqual(seenUrls, ['/thoughtdag/api/workbench/extensions']);

  seenUrls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    return Response.json([]);
  }) as typeof fetch;

  const emptyResult = await hydrateDomainExtensionsFromHost();
  assert.deepEqual(emptyResult, []);
  assert.deepEqual(seenUrls, ['/thoughtdag/api/workbench/extensions']);
  assert.equal(seenUrls.some((u) => u.includes('/relation-evidence/api')), false);
});

test('ledger routes omit removed built-ins without a renderer and retain domain-provided panels', () => {
  const descriptor = (id: string) => ({ id, labelZh: id, labelEn: id });
  registerDomainExtension({
    id: 'legacy-pack',
    ledgerRoutes: ['evidence', 'hypotheses', 'runs', 'gwas', 'review', 'governance', 'custom-empty'].map(descriptor),
  });
  const panels = [
    { ...descriptor('runs'), isolatedPanelUrl: '/domain-packs/test/runs.html' },
    { ...descriptor('review'), component: () => null },
    { ...descriptor('custom-panel'), isolatedPanelUrl: '/domain-packs/test/custom.html' },
  ];
  registerDomainExtension({ id: 'panel-pack', ledgerRoutes: panels });

  assert.deepEqual(getDomainLedgerRoutes(), panels);
});

test('hydrateDomainExtensionsFromHost dynamically imports extensionModuleUrl and passes base registry API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phytory-ext-test-'));
  const modulePath = join(dir, 'ext.mjs');
  writeFileSync(modulePath, `
    export function register(api) {
      api.registerDomainExtension({
        id: 'dynamic-pack',
        apiBase: '/dynamic-pack/api',
        presets: [{ id: 'dynamic-sci', name: 'Dynamic Sci', scientific: true }],
      });
    }
  `, 'utf8');

  try {
    const moduleUrl = pathToFileURL(modulePath).href;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      assert.equal(String(input), '/thoughtdag/api/workbench/extensions');
      return Response.json([{ id: 'dynamic-pack', extensionModuleUrl: moduleUrl }]);
    }) as typeof fetch;

    const loaded = await hydrateDomainExtensionsFromHost();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, 'dynamic-pack');
    assert.equal(getDomainApiBase(), '/dynamic-pack/api');
    assert.equal(isScientificPreset('dynamic-sci'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('getDomainLedgerRoutes(extensions) derives routes from the passed snapshot rather than freezing on initial []', () => {
  const initialSnapshot = getDomainExtensions();
  assert.deepEqual(getDomainLedgerRoutes(initialSnapshot), []);

  registerDomainExtension({
    id: 'late-pack',
    ledgerRoutes: [
      { id: 'late-panel', labelZh: '后注册面板', labelEn: 'Late Panel', isolatedPanelUrl: '/domain-packs/late/index.html' },
    ],
  });

  // Explicit snapshot argument determines output without reading stale closures.
  assert.deepEqual(getDomainLedgerRoutes(initialSnapshot), []);
  const updatedSnapshot = getDomainExtensions();
  assert.deepEqual(getDomainLedgerRoutes(updatedSnapshot).map((r) => r.id), ['late-panel']);
  assert.deepEqual(domainExtensionRegistryApi.getDomainLedgerRoutes(updatedSnapshot).map((r) => r.id), ['late-panel']);
  // Zero-arg callers remain compatible with module-level state.
  assert.deepEqual(getDomainLedgerRoutes().map((r) => r.id), ['late-panel']);
});

test('resolveLedgerTabRoute prefers active ledger route, remembers last visible ledger route, and falls back when removed', () => {
  const routes = [{ id: 'hypotheses' }, { id: 'literature' }];

  // Initial canvas view falls back to the first visible ledger route.
  assert.equal(resolveLedgerTabRoute('canvas', routes, ''), 'hypotheses');
  // Active ledger route takes precedence over remembered route.
  assert.equal(resolveLedgerTabRoute('literature', routes, 'hypotheses'), 'literature');
  // Switching back to canvas preserves the remembered visible ledger route.
  assert.equal(resolveLedgerTabRoute('canvas', routes, 'literature'), 'literature');
  // Removing the remembered route (e.g. read-only mode) falls back to the first visible route.
  assert.equal(resolveLedgerTabRoute('canvas', [{ id: 'hypotheses' }], 'literature'), 'hypotheses');
  // Empty visible routes returns empty string.
  assert.equal(resolveLedgerTabRoute('canvas', [], 'literature'), '');
});

test('getDomainReportPresets and getDomainStageActions expose validated descriptors and hydrate from host', async () => {
  assert.equal(typeof useDomainReportPresets, 'function');
  assert.equal(typeof useDomainStageActions, 'function');
  assert.deepEqual(getDomainReportPresets(), []);
  assert.deepEqual(getDomainStageActions(), []);

  globalThis.fetch = (async () => Response.json({
    extensions: [
      {
        id: 'lab-pack',
        name: 'Lab Pack',
        reportPresets: [
          {
            id: 'lab-qc',
            title: '实验质控',
            mode: 'sidecar',
            endpoint: '/reports/qc',
            filters: [{ key: 'batch', label: '批次', type: 'text' }],
            readOnly: true,
          },
        ],
        stageActions: [
          {
            name: 'lab-pack:select_batch',
            description: '切换批次高亮',
            readOnly: true,
            parameters: {
              type: 'object',
              properties: { batch: { type: 'string', maxLength: 32 } },
              required: ['batch'],
              additionalProperties: false,
            },
          },
        ],
        stageViews: [
          {
            id: 'lab-qc-view',
            title: '实验质控视角',
            sharedFilters: [{ key: 'batch', label: '批次', type: 'text' }],
            readOnly: true,
          },
        ],
      },
    ],
  })) as typeof fetch;

  await hydrateDomainExtensionsFromHost();
  const presets = getDomainReportPresets();
  const actions = getDomainStageActions();
  const views = getDomainStageViews();
  assert.equal(typeof useDomainStageViews, 'function');
  assert.equal(presets.length, 1);
  assert.equal(presets[0].id, 'lab-qc');
  assert.equal(presets[0].packId, 'lab-pack');
  assert.equal(actions.length, 1);
  assert.equal(actions[0].name, 'lab-pack:select_batch');
  assert.equal(views.length, 1);
  assert.equal(views[0].id, 'lab-qc-view');
  assert.equal(views[0].packId, 'lab-pack');
});

test('hydrateDomainExtensionsFromHost hydrates domainModes and capabilities in one fetch without clobbering existing fields or module registrations', async () => {
  const seenUrls: string[] = [];
  registerDomainExtension({
    id: 'pack-b',
    name: 'Pack B',
    apiBase: '/pack-b/api',
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    return Response.json({
      extensions: [
        {
          id: 'pack-b',
          name: 'Pack B',
          domainMode: {
            presetId: 'mode-b',
            name: 'Mode B',
            description: 'Ordered second',
            order: 20,
            basePreset: 'standard',
            skillMounting: 'dynamic',
          },
          capabilities: {
            subdomainCount: 1,
            dynamicSkillCount: 4,
            totalSkillCount: 4,
            quickTaskCount: 1,
            readOnlyToolCount: 2,
            subdomains: [{ group: 'g1', groupLabel: 'G1', skillCount: 4 }],
          },
          quickTasks: [
            {
              id: 'qt-b',
              group: 'g1',
              groupLabel: 'G1',
              title: 'Task B',
              displayPrompt: 'Run B',
              inputMode: 'topic',
            },
          ],
        },
      ],
      domainModes: [
        {
          packId: 'pack-a',
          presetId: 'mode-a',
          name: 'Mode A',
          description: 'Ordered first',
          order: 10,
          basePreset: 'ptc',
          skillMounting: 'dynamic',
          capabilities: {
            subdomainCount: 2,
            dynamicSkillCount: 6,
            totalSkillCount: 6,
            quickTaskCount: 0,
            readOnlyToolCount: 3,
            subdomains: [],
          },
          quickTasks: [],
        },
      ],
      quickTasksByPreset: {},
    });
  }) as typeof fetch;

  await hydrateDomainExtensionsFromHost();
  assert.deepEqual(seenUrls, ['/thoughtdag/api/workbench/extensions']);
  assert.equal(getDomainApiBase(), '/pack-b/api');
  const modes = getDomainModes();
  assert.deepEqual(modes.map((m) => m.presetId), ['mode-a', 'mode-b']);
  assert.equal(modes[0].capabilities.readOnlyToolCount, 3);
  assert.equal(modes[1].capabilities.readOnlyToolCount, 2);
  assert.equal(modes[1].quickTasks.length, 1);
});

test('hydrateDomainExtensionsFromHost hydrates flat canonical ledgerRoutes and slashSkills without a descriptor mirror', async () => {
  globalThis.fetch = (async () => Response.json({
    extensions: [
      {
        id: 'flat-panel-pack',
        name: 'Flat Panel Pack',
        ledgerRoutes: [
          'ignored-string-route',
          {
            id: 'flat-panel',
            labelZh: '扁平面板',
            labelEn: 'Flat Panel',
            isolatedPanelUrl: '/domain-packs/flat-panel-pack/index.html',
          },
        ],
        slashSkills: [
          {
            name: 'flat-check',
            role: 'research-action',
            invocationPolicy: 'composable',
            description: 'Flat check skill',
            domainPackId: 'flat-panel-pack',
          },
        ],
      },
    ],
    domainModes: [],
    quickTasksByPreset: {},
  })) as typeof fetch;

  const hydrated = await hydrateDomainExtensionsFromHost();
  assert.equal(hydrated.length, 1);
  assert.deepEqual(getDomainLedgerRoutes().map((r) => r.id), ['flat-panel']);
  assert.deepEqual(getDomainSlashSkills().map((s) => s.name), ['flat-check']);
});

test('hydrateDomainExtensionsFromHost ignores legacy descriptor-only payloads and strips leaked environmentNote', async () => {
  globalThis.fetch = (async () => Response.json({
    extensions: [
      {
        id: 'legacy-descriptor-only',
        descriptor: {
          id: 'legacy-descriptor-only',
          name: 'Legacy Only',
          ledgerRoutes: [
            {
              id: 'legacy-panel',
              labelZh: '旧面板',
              labelEn: 'Legacy Panel',
              isolatedPanelUrl: '/domain-packs/legacy-descriptor-only/index.html',
            },
          ],
        },
      },
      {
        id: 'clean-mode-pack',
        name: 'Clean Mode Pack',
        domainMode: {
          presetId: 'clean-mode',
          name: 'Clean Mode',
          description: 'Strips internal prompt note',
          basePreset: 'standard',
          skillMounting: 'dynamic',
          environmentNote: 'INTERNAL_SECRET_NOTE',
        },
      },
    ],
    domainModes: [],
    quickTasksByPreset: {},
  })) as typeof fetch;

  const hydrated = await hydrateDomainExtensionsFromHost();
  assert.deepEqual(hydrated.map((ext) => ext.id), ['clean-mode-pack']);
  assert.deepEqual(getDomainLedgerRoutes(), []);
  assert.equal(Object.hasOwn(hydrated[0].domainMode ?? {}, 'environmentNote'), false);
});

test('hydrateDomainExtensionsFromHost skips entries whose raw metadata arrays fail projection validation', async () => {
  globalThis.fetch = (async () => Response.json({
    extensions: [
      {
        id: 'invalid-meta-only',
        name: 'Invalid Meta Only',
        reportPresets: [{ id: 'bad', title: 'Bad', mode: 'sidecar', endpoint: '/bad', readOnly: false }],
        stageActions: [{ name: 'wrong-pack:act', description: 'Mismatch', readOnly: true }],
        stageViews: [{ id: 'bad-view', title: 'Bad View', readOnly: false }],
        quickTasks: [{ id: '', title: '' }],
      },
    ],
    domainModes: [],
    quickTasksByPreset: {},
  })) as typeof fetch;

  const hydrated = await hydrateDomainExtensionsFromHost();
  assert.deepEqual(hydrated, []);
});
