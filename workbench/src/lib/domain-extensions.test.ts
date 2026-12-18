import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import * as domainExtensionsModule from './domain-extensions.ts';
import {
  clearDomainExtensions,
  domainExtensionRegistryApi,
  getDomainApiBase,
  getDomainCanvasExamples,
  getDomainCorpora,
  getDomainExtensions,
  getDomainPredictionPolicy,
  getDomainResearchExample,
  getDomainSlashSkills,
  registerDomainExtension,
  resolveDomainLegacyEntityAlias,
  subscribeDomainExtensions,
} from './domain-extensions.ts';

beforeEach(() => {
  clearDomainExtensions();
});

afterEach(() => {
  clearDomainExtensions();
});

test('pure MIT base mode exposes zero domain extensions, corpora, slash skills, or apiBase, and omits retired .phytorypack & UI slot hooks', () => {
  assert.deepEqual(getDomainExtensions(), []);
  assert.deepEqual(getDomainCanvasExamples(), []);
  assert.deepEqual(getDomainCorpora(), []);
  assert.deepEqual(getDomainSlashSkills(), []);
  assert.equal(getDomainApiBase(), null);
  assert.equal(getDomainPredictionPolicy(), null);
  assert.equal(getDomainResearchExample(), null);
  assert.equal(resolveDomainLegacyEntityAlias({ type: 'gene', id: 'G1', label: 'alias' }), null);

  // Retired ADR-0034 .phytorypack exports and ADR-0037 / #274 zero-call UI slot hooks must stay absent
  for (const retired of [
    'hydrateDomainExtensionsFromHost',
    'getDomainModes',
    'useDomainModes',
    'getDomainPresets',
    'isScientificPreset',
    'getDomainLedgerRoutes',
    'resolveLedgerTabRoute',
    'getDomainReportPresets',
    'useDomainReportPresets',
    'getDomainStageActions',
    'useDomainStageActions',
    'getDomainStageViews',
    'useDomainStageViews',
    'useDomainExtensions',
    'useDomainComposedViewBlocks',
    'useDomainDraftForms',
    'getDomainComposedViewBlocks',
    'getDomainDraftForms',
  ]) {
    assert.equal(retired in domainExtensionsModule, false, `expected ${retired} to be retired`);
    assert.equal(retired in domainExtensionRegistryApi, false, `expected ${retired} to be absent from registry API`);
  }
});

test('registerDomainExtension populates neutral base extension slots, notifies subscribers, and clearDomainExtensions resets cleanly', () => {
  let notifications = 0;
  const off = subscribeDomainExtensions(() => {
    notifications += 1;
  });

  try {
    registerDomainExtension({
      id: 'test-ext',
      name: 'Test Extension',
      apiBase: '/domain-test/api',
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

    assert.equal(notifications, 1);
    assert.equal(getDomainExtensions().length, 1);
    assert.equal(domainExtensionRegistryApi.getDomainExtensions().length, 1);
    assert.equal(getDomainApiBase(), '/domain-test/api');
    assert.deepEqual(getDomainSlashSkills(), [{ name: 'domain-scout', insertAfter: 'paper-plot' }]);
    assert.deepEqual(getDomainPredictionPolicy()?.conditions, ['cond_a', 'cond_b']);
    assert.equal(getDomainResearchExample()?.label, 'EntityA × EntityB');
    assert.match(
      resolveDomainLegacyEntityAlias({ type: 'gene', id: 'G_OLD', label: ' LEGACY-NAME ' }) ?? '',
      /实体身份不匹配/,
    );
    assert.equal(resolveDomainLegacyEntityAlias({ type: 'gene', id: 'G_OLD', label: 'valid-name' }), null);

    clearDomainExtensions();
    assert.equal(notifications, 2);
    assert.deepEqual(getDomainExtensions(), []);
    assert.equal(getDomainApiBase(), null);
  } finally {
    off();
  }
});
