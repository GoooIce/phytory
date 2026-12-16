import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILT_IN_PRESET_LOCALIZATION,
  formatExecutionChannelTrigger,
  localizePresetLabel,
  localizePresetOption,
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
} from './execution-channel.ts';
import type { HostModelCatalog } from './host-bridge.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { getNodeChannelOverride } from './canvas-turn/index.ts';

test('localizePresetOption localizes built-in dsh presets across zh/en and legacy names while preserving custom presets', () => {
  for (const id of ['standard', 'ptc', 'minimal', 'cordis'] as const) {
    const zh = localizePresetOption({ id, name: id, description: '' }, 'zh');
    assert.equal(zh.name, BUILT_IN_PRESET_LOCALIZATION[id].zh.name);
    assert.equal(zh.description, BUILT_IN_PRESET_LOCALIZATION[id].zh.description);

    // Switching an already localized Chinese preset to English updates both name and description.
    const en = localizePresetOption(zh, 'en');
    assert.equal(en.name, BUILT_IN_PRESET_LOCALIZATION[id].en.name);
    assert.equal(en.description, BUILT_IN_PRESET_LOCALIZATION[id].en.description);

    // Switching back to Chinese round-trips cleanly.
    const backZh = localizePresetOption(en, 'zh');
    assert.equal(backZh.name, BUILT_IN_PRESET_LOCALIZATION[id].zh.name);
    assert.equal(backZh.description, BUILT_IN_PRESET_LOCALIZATION[id].zh.description);
  }

  // Legacy 'dsh 通用模式' converges to '标准模式' / 'Standard mode'.
  const fromLegacyZh = localizePresetOption({
    id: 'standard',
    name: 'dsh 通用模式',
    description: '通用 Agent：自由讨论、读文件/PDF、写代码与外部调研',
    isDefault: true,
  }, 'zh');
  assert.equal(fromLegacyZh.name, '标准模式');
  assert.equal(fromLegacyZh.description, BUILT_IN_PRESET_LOCALIZATION.standard.zh.description);
  assert.equal(fromLegacyZh.isDefault, true);

  const fromMissingName = localizePresetOption({ id: 'ptc', name: '' }, 'zh');
  assert.equal(fromMissingName.name, 'PTC 模式');

  // Custom / .phytorypack presets keep declared name and description verbatim.
  const custom = localizePresetOption({
    id: 'scientific-pack',
    name: '科研证据模式',
    description: '带严格出处审计的领域包模式',
  }, 'en');
  assert.equal(custom.name, '科研证据模式');
  assert.equal(custom.description, '带严格出处审计的领域包模式');

  // Explicit non-built-in override name/description on a built-in ID is preserved verbatim.
  const overriddenBuiltin = localizePresetOption({
    id: 'standard',
    name: '团队自定义标准',
    description: '团队专属提示词',
  }, 'zh');
  assert.equal(overriddenBuiltin.name, '团队自定义标准');
  assert.equal(overriddenBuiltin.description, '团队专属提示词');

  assert.equal(localizePresetLabel('cordis', undefined, 'zh'), '创造模式');
  assert.equal(localizePresetLabel('cordis', undefined, 'en'), 'Creator mode');
  assert.equal(localizePresetLabel('custom-id', undefined, 'zh'), 'custom-id');
});

test('reasoning effort localization maps standard IDs case-insensitively and preserves custom adapter IDs', () => {
  const expected: Array<[string, string, string]> = [
    ['off', '关闭', 'Off'],
    ['minimal', '极低', 'Minimal'],
    ['low', '低', 'Low'],
    ['medium', '中', 'Medium'],
    ['high', '高', 'High'],
    ['xhigh', '极高', 'Extra high'],
    ['max', '最高', 'Max'],
  ];

  for (const [id, zh, en] of expected) {
    assert.equal(localizeReasoningEffortLabel(id, 'Ignored Host Label', 'zh'), zh);
    assert.equal(localizeReasoningEffortLabel(id.toUpperCase(), 'Ignored Host Label', 'zh'), zh);
    assert.equal(localizeReasoningEffortLabel(id, undefined, 'en'), en);
    assert.deepEqual(
      localizeReasoningEffortOption({ id, name: 'Raw', description: 'desc' }, 'zh'),
      { id, name: zh, description: 'desc' },
    );
  }

  assert.equal(localizeReasoningEffortLabel('turbo', 'Turbo Think', 'zh'), 'Turbo Think');
  assert.equal(localizeReasoningEffortLabel('custom-deep', undefined, 'zh'), 'custom-deep');
  assert.deepEqual(
    localizeReasoningEffortOption({ id: 'adaptive', name: 'Adaptive', description: 'Dynamic' }, 'zh'),
    { id: 'adaptive', name: 'Adaptive', description: 'Dynamic' },
  );
});

const SAMPLE_CATALOG: HostModelCatalog = {
  models: [
    { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
    {
      id: 'deepseek::deepseek-reasoner',
      name: 'DeepSeek R1 · DeepSeek',
      provider: 'deepseek',
      providerName: 'DeepSeek',
      reasoning: {
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'medium', name: 'Medium' },
          { id: 'high', name: 'High' },
        ],
        defaultEffort: 'high',
      },
      efforts: ['low', 'medium', 'high'],
    },
    {
      id: 'openai::o3',
      name: 'o3 · OpenAI',
      provider: 'openai',
      providerName: 'OpenAI',
      reasoning: {
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'medium', name: 'Medium' },
          { id: 'xhigh', name: 'Extra High' },
        ],
        defaultEffort: 'medium',
      },
      efforts: ['low', 'medium', 'xhigh'],
    },
    {
      id: 'openai::gpt-4o',
      name: 'GPT-4o · OpenAI',
      provider: 'openai',
      providerName: 'OpenAI',
    },
    {
      id: 'custom::legacy-thinker',
      name: 'Legacy Thinker · Custom',
      provider: 'custom',
      providerName: 'Custom',
      efforts: ['low', 'turbo'],
    },
  ],
  defaultSelection: {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'medium',
  },
};

test('resolveModelCatalogEntry resolves host default, canvas ids, and harness settings ids', () => {
  const hostDefault = resolveModelCatalogEntry('harness/agent', SAMPLE_CATALOG);
  assert.equal(hostDefault.isHostDefault, true);
  assert.equal(hostDefault.model?.id, 'deepseek::deepseek-reasoner');
  assert.equal(hostDefault.supportsReasoning, true);
  assert.deepEqual(hostDefault.efforts.map((e) => e.id), ['low', 'medium', 'high']);
  // Resolved model's defaultEffort takes precedence over defaultSelection.reasoningEffort.
  assert.equal(hostDefault.defaultEffort, 'high');

  // Falls back to defaultSelection.reasoningEffort when resolved model omits reasoning.defaultEffort.
  const fallbackDefaultEffort = resolveModelCatalogEntry('harness/agent', {
    models: [{
      id: 'deepseek::deepseek-reasoner',
      name: 'DeepSeek R1 · DeepSeek',
      provider: 'deepseek',
      reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }] },
    }],
    defaultSelection: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'medium' },
  });
  assert.equal(fallbackDefaultEffort.defaultEffort, 'medium');

  // Explicit Settings-format id (`harness/agent/provider/model`) resolves to catalog entry.
  const viaSettingsId = resolveModelCatalogEntry('harness/agent/openai/o3', SAMPLE_CATALOG);
  assert.equal(viaSettingsId.isHostDefault, false);
  assert.equal(viaSettingsId.model?.id, 'openai::o3');
  assert.equal(viaSettingsId.defaultEffort, 'medium');

  // Non-reasoning model exposes empty efforts and does not inherit unrelated defaultSelection.reasoningEffort.
  const nonReasoning = resolveModelCatalogEntry('openai::gpt-4o', SAMPLE_CATALOG);
  assert.equal(nonReasoning.supportsReasoning, false);
  assert.deepEqual(nonReasoning.efforts, []);
  assert.equal(nonReasoning.defaultEffort, undefined);

  // Legacy efforts string[] array is normalized cleanly.
  const legacyEfforts = resolveModelCatalogEntry('custom::legacy-thinker', SAMPLE_CATALOG);
  assert.equal(legacyEfforts.supportsReasoning, true);
  assert.deepEqual(legacyEfforts.efforts, [{ id: 'low' }, { id: 'turbo' }]);
});

test('reconcileReasoningEffort preserves supported effort and clears incompatible or non-reasoning values', () => {
  const o3 = resolveModelCatalogEntry('openai::o3', SAMPLE_CATALOG);
  const gpt4o = resolveModelCatalogEntry('openai::gpt-4o', SAMPLE_CATALOG);

  assert.equal(reconcileReasoningEffort('xhigh', o3), 'xhigh');
  assert.equal(reconcileReasoningEffort('XHIGH', o3), 'xhigh');
  assert.equal(reconcileReasoningEffort('high', o3), '');
  assert.equal(reconcileReasoningEffort('high', gpt4o), '');
  assert.equal(reconcileReasoningEffort('', o3), '');
  assert.equal(reconcileReasoningEffort(undefined, o3), '');
});

test('shortModelDisplayName and formatExecutionChannelTrigger format compact toolbar labels', () => {
  assert.equal(shortModelDisplayName(SAMPLE_CATALOG.models[1]), 'DeepSeek R1');
  assert.equal(shortModelDisplayName({ id: 'harness/agent/openai/o3', name: 'Harness · o3', provider: 'Harness' }), 'o3');
  assert.equal(shortModelDisplayName('openai::o3'), 'o3');
  assert.equal(shortModelDisplayName('harness/agent', 'zh'), '宿主默认模型');
  assert.equal(shortModelDisplayName('harness/agent', 'en'), 'Host default model');

  // Host default resolved with model default effort.
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'harness/agent', reasoningEffort: '', catalog: SAMPLE_CATALOG, locale: 'zh' }),
    'DeepSeek R1（默认） · 高',
  );
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'harness/agent', reasoningEffort: 'low', catalog: SAMPLE_CATALOG, locale: 'zh' }),
    'DeepSeek R1（默认） · 低',
  );
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'harness/agent', reasoningEffort: '', catalog: SAMPLE_CATALOG, locale: 'en' }),
    'DeepSeek R1 (default) · High',
  );

  // Host default with empty catalog falls back cleanly.
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'harness/agent', reasoningEffort: '', catalog: { models: [], defaultSelection: null }, locale: 'zh' }),
    '宿主默认模型',
  );
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'harness/agent', reasoningEffort: '', catalog: { models: [], defaultSelection: null }, locale: 'en' }),
    'Host default model',
  );

  // Explicit reasoning model: supported override vs incompatible auto-fallback to model default.
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'openai::o3', reasoningEffort: 'xhigh', catalog: SAMPLE_CATALOG, locale: 'zh' }),
    'o3 · 极高',
  );
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'openai::o3', reasoningEffort: 'high', catalog: SAMPLE_CATALOG, locale: 'zh' }),
    'o3 · 中',
  );

  // Confirmed non-reasoning model hides reasoning effort even if a stale effort is passed.
  assert.equal(
    formatExecutionChannelTrigger({ modelId: 'openai::gpt-4o', reasoningEffort: 'high', catalog: SAMPLE_CATALOG, locale: 'zh' }),
    'GPT-4o',
  );
});

test('getNodeChannelOverride narrows to (model, reasoningEffort) tuple and ignores legacy dshPreset', () => {
  assert.deepEqual(
    getNodeChannelOverride({ dshModel: 'harness/agent' }, 'harness/agent'),
    {
      hasModelOverride: false,
      hasReasoningEffortOverride: false,
      isOverridden: false,
      label: null,
    },
  );

  // Legacy dshPreset alone must NOT surface as an override badge
  const legacyPresetOnly = getNodeChannelOverride(
    { dshPreset: 'ptc' } as { dshPreset?: string; dshModel?: string; dshReasoningEffort?: string },
    'harness/agent',
    '',
    'zh',
  );
  assert.equal(legacyPresetOnly.isOverridden, false);
  assert.equal(legacyPresetOnly.label, null);

  const effortOnly = getNodeChannelOverride(
    { dshReasoningEffort: 'high' },
    'harness/agent',
    '',
    'zh',
  );
  assert.equal(effortOnly.isOverridden, true);
  assert.equal(effortOnly.hasReasoningEffortOverride, true);
  assert.equal(effortOnly.label, '高');

  const fullZh = getNodeChannelOverride(
    { dshPreset: 'ptc', dshModel: 'openai::o3', dshReasoningEffort: 'xhigh' } as { dshPreset?: string; dshModel?: string; dshReasoningEffort?: string },
    'harness/agent',
    'medium',
    'zh',
  );
  assert.equal(fullZh.hasModelOverride, true);
  assert.equal(fullZh.hasReasoningEffortOverride, true);
  assert.equal(fullZh.label, 'o3 · 极高');

  const fullEn = getNodeChannelOverride(
    { dshPreset: 'cordis', dshModel: 'openai::o3', dshReasoningEffort: 'high' } as { dshPreset?: string; dshModel?: string; dshReasoningEffort?: string },
    'harness/agent',
    '',
    'en',
  );
  assert.equal(fullEn.label, 'o3 · High');

  const providerPrefixed = getNodeChannelOverride(
    { dshModel: 'deepseek-account::deepseek-r1' },
    'harness/agent',
    '',
    'zh',
  );
  assert.equal(providerPrefixed.isOverridden, true);
  assert.equal(providerPrefixed.label, 'deepseek-r1');
  assert.equal(providerPrefixed.label?.includes('::'), false);

  const settingsPrefixed = getNodeChannelOverride(
    { dshModel: 'harness/agent/deepseek-account/deepseek-chat' },
    'harness/agent',
    '',
    'zh',
  );
  assert.equal(settingsPrefixed.label, 'deepseek-chat');

  const backToHostDefault = getNodeChannelOverride(
    { dshModel: 'harness/agent' },
    'openai::o3',
    '',
    'zh',
  );
  assert.equal(backToHostDefault.isOverridden, true);
  assert.equal(backToHostDefault.label, '宿主默认模型');
});

test('model encodeGraph/decodeGraph round-trips dshReasoningEffort while preserving unknown fields', () => {
  const rawEnvelope = {
    version: 1,
    state: {
      nodes: [
        {
          id: 'n1',
          position: { x: 10, y: 20 },
          data: {
            question: 'Q1',
            response: 'A1',
            dshPreset: 'standard',
            dshModel: 'openai::o3',
            dshReasoningEffort: 'xhigh',
            unknownVendorField: { nested: 42 },
          },
        },
      ],
      edges: [],
    },
  };
  const decoded = decodeGraph(rawEnvelope);
  assert.ok(decoded);
  assert.equal(decoded.nodes[0].data.dshReasoningEffort, 'xhigh');

  const encoded = encodeGraph({ nodes: decoded.nodes, edges: decoded.edges }, decoded) as {
    state: { nodes: Array<{ data: Record<string, unknown> }> };
  };
  assert.equal(encoded.state.nodes[0].data.dshReasoningEffort, 'xhigh');
  assert.deepEqual(encoded.state.nodes[0].data.unknownVendorField, { nested: 42 });

  // Clearing dshReasoningEffort removes it cleanly without touching unknown fields.
  const clearedNodes = [{ ...decoded.nodes[0], data: { ...decoded.nodes[0].data, dshReasoningEffort: undefined } }];
  const reEncoded = encodeGraph({ nodes: clearedNodes, edges: decoded.edges }, decoded) as {
    state: { nodes: Array<{ data: Record<string, unknown> }> };
  };
  assert.equal(Object.hasOwn(reEncoded.state.nodes[0].data, 'dshReasoningEffort'), false);
  assert.deepEqual(reEncoded.state.nodes[0].data.unknownVendorField, { nested: 42 });
});
