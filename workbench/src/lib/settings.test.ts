import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_MODEL_KEY,
  AGENT_REASONING_EFFORT_KEY,
  AUTO_TITLE_ENABLED_KEY,
  AUTO_TITLE_MODEL_KEY,
  LOCALE_KEY,
  PAPER_KEY,
  THEME_KEY,
  DEFAULT_WORKBENCH_THEME,
  DEFAULT_AGENT_MODEL,
  DEFAULT_AGENT_PRESET,
  DEFAULT_AGENT_REASONING_EFFORT,
  DEFAULT_AUTO_TITLE_ENABLED,
  DEFAULT_AUTO_TITLE_MODEL,
  DEFAULT_EXECUTION_BUDGET,
  loadSettings,
  normalizeAgentModel,
  normalizeAutoTitleModel,
  parseAutoTitleModelOverride,
  saveAgentModel,
  saveAgentReasoningEffort,
  saveAutoTitleEnabled,
  saveAutoTitleModel,
  saveLocale,
  savePaper,
  saveTheme,
} from './settings.ts';
import * as settingsModule from './settings.ts';

const values = new Map<string, string>();
(globalThis as unknown as {
  window: { localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> };
}).window = {
  localStorage: {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  },
};

function reset(): void {
  values.clear();
}

test('settings default to the narrowed (model, reasoningEffort) channel, plain paper, and auto-titling defaults without retired fast decision fields', () => {
  reset();
  assert.equal('CARD_VIEW_ENABLED_KEY' in settingsModule, false);
  assert.equal('saveCardInteractiveViewEnabled' in settingsModule, false);
  assert.equal('CARD_VIEW_STRATEGY_KEY' in settingsModule, false);
  assert.equal('saveCardViewDecisionStrategy' in settingsModule, false);
  assert.equal('saveCardViewCustomEndpoint' in settingsModule, false);
  assert.equal(DEFAULT_AGENT_PRESET, 'standard');
  assert.deepEqual(DEFAULT_EXECUTION_BUDGET, { maxCalls: 8, deadlineMs: 120_000 });
  assert.deepEqual(loadSettings(), {
    agentModel: DEFAULT_AGENT_MODEL,
    agentReasoningEffort: DEFAULT_AGENT_REASONING_EFFORT,
    paper: 'plain',
    theme: DEFAULT_WORKBENCH_THEME,
    locale: 'zh',
    autoTitleEnabled: DEFAULT_AUTO_TITLE_ENABLED,
    autoTitleModel: DEFAULT_AUTO_TITLE_MODEL,
  });
});

test('model, reasoning effort, paper, and auto-titling settings round-trip', () => {
  reset();
  saveAgentModel('harness/agent/test');
  saveAgentReasoningEffort('high');
  savePaper('grid');
  saveTheme('precision-dark');
  saveLocale('en');
  saveAutoTitleEnabled(false);
  saveAutoTitleModel('deepseek-account::deepseek-chat');
  assert.deepEqual(loadSettings(), {
    agentModel: 'harness/agent/test',
    agentReasoningEffort: 'high',
    paper: 'grid',
    theme: 'precision-dark',
    locale: 'en',
    autoTitleEnabled: false,
    autoTitleModel: 'harness/agent/deepseek-account/deepseek-chat',
  });
  saveAgentReasoningEffort('');
  saveAutoTitleEnabled(true);
  saveAutoTitleModel('');
  assert.equal(loadSettings().agentReasoningEffort, '');
  assert.equal(values.has(AGENT_REASONING_EFFORT_KEY), false);
  assert.equal(loadSettings().autoTitleEnabled, true);
  assert.equal(loadSettings().autoTitleModel, '');
  assert.equal(values.has(AUTO_TITLE_MODEL_KEY), false);
});

test('legacy fast decision localStorage keys are safely ignored without throwing or affecting other settings', () => {
  reset();
  saveAgentModel('harness/agent/deepseek/chat');
  saveTheme('command-dark');
  saveAutoTitleEnabled(false);
  values.set('thoughtdag.workbench.cardViewDecisionStrategy', 'custom_systemone');
  values.set('thoughtdag.workbench.cardViewDecisionModel', 'legacy-decider\nmalformed');
  values.set('thoughtdag.workbench.cardViewFallbackModel', 'magpie::auto/fast');
  values.set('thoughtdag.workbench.cardViewCustomEndpoint', 'http://admin:pass@127.0.0.1:8094?token=leak');
  const loaded = loadSettings() as unknown as Record<string, unknown>;
  assert.equal('cardViewDecisionStrategy' in loaded, false);
  assert.equal('cardViewDecisionModel' in loaded, false);
  assert.equal('cardViewFallbackModel' in loaded, false);
  assert.equal('cardViewCustomEndpoint' in loaded, false);
  assert.equal(loaded.agentModel, 'harness/agent/deepseek/chat');
  assert.equal(loaded.theme, 'command-dark');
  assert.equal(loaded.autoTitleEnabled, false);
});

test('auto-titling model normalization and override parsing handle catalog, harness, and provider/model formats', () => {
  assert.equal(normalizeAutoTitleModel(''), '');
  assert.equal(normalizeAutoTitleModel('harness/agent'), '');
  assert.equal(normalizeAutoTitleModel('deepseek-account::deepseek-chat'), 'harness/agent/deepseek-account/deepseek-chat');
  assert.equal(normalizeAutoTitleModel('magpie :: auto/deepseek-v4.1-flash'), 'harness/agent/magpie/auto/deepseek-v4.1-flash');
  assert.equal(normalizeAutoTitleModel('openai/gpt-4o-mini'), 'harness/agent/openai/gpt-4o-mini');
  assert.equal(normalizeAutoTitleModel('invalid-single-token'), '');

  assert.equal(parseAutoTitleModelOverride(''), null);
  assert.equal(parseAutoTitleModelOverride('harness/agent'), null);
  assert.deepEqual(parseAutoTitleModelOverride('deepseek-account::deepseek-chat'), {
    provider: 'deepseek-account',
    model: 'deepseek-chat',
  });
  assert.deepEqual(parseAutoTitleModelOverride('harness/agent/magpie/auto/deepseek-v4.1-flash'), {
    provider: 'magpie',
    model: 'auto/deepseek-v4.1-flash',
  });
  assert.deepEqual(parseAutoTitleModelOverride('openai/gpt-4o-mini'), {
    provider: 'openai',
    model: 'gpt-4o-mini',
  });
});

test('legacy retired localStorage keys (agentPreset, agentRole, executionBudget, tutorialDone) are safely ignored on load', () => {
  reset();
  values.set('thoughtdag.workbench.agentPreset', 'ptc');
  values.set('thoughtdag.workbench.agentRole', '{not json');
  values.set('thoughtdag.workbench.executionBudget', '{"maxCalls":99}');
  values.set('thoughtdag.workbench.tutorialDone', '1');
  values.set(PAPER_KEY, 'dotted');
  values.set(THEME_KEY, 'neon-violet');
  values.set('thoughtdag.workbench.presentation', 'yes');
  const settings = loadSettings() as unknown as Record<string, unknown>;
  assert.equal('agentPreset' in settings, false);
  assert.equal('agentRole' in settings, false);
  assert.equal('executionBudget' in settings, false);
  assert.equal('tutorialDone' in settings, false);
  assert.equal(settings.paper, 'plain');
  assert.equal(settings.theme, DEFAULT_WORKBENCH_THEME);
});

test('native chat accepts harness and dsh provider::model catalog ids and rejects bare non-harness ids', () => {
  assert.equal(normalizeAgentModel('harness/agent'), 'harness/agent');
  assert.equal(normalizeAgentModel('harness/agent/test'), 'harness/agent/test');
  assert.equal(
    normalizeAgentModel('deepseek-account::deepseek-chat'),
    'harness/agent/deepseek-account/deepseek-chat',
  );
  assert.equal(
    normalizeAgentModel('  magpie :: auto/deepseek-v4.1-flash  '),
    'harness/agent/magpie/auto/deepseek-v4.1-flash',
  );
  assert.equal(normalizeAgentModel('::deepseek-chat'), DEFAULT_AGENT_MODEL);
  assert.equal(normalizeAgentModel('deepseek-account::'), DEFAULT_AGENT_MODEL);
  assert.equal(normalizeAgentModel('openai/gpt-4o'), DEFAULT_AGENT_MODEL);
  assert.equal(normalizeAgentModel('openrouter/anthropic/claude'), DEFAULT_AGENT_MODEL);
  assert.equal(normalizeAgentModel(''), DEFAULT_AGENT_MODEL);
});

test('the settings keys stay namespaced and never hold credentials', () => {
  for (const key of [
    AGENT_MODEL_KEY,
    AGENT_REASONING_EFFORT_KEY,
    PAPER_KEY,
    THEME_KEY,
    LOCALE_KEY,
    AUTO_TITLE_ENABLED_KEY,
    AUTO_TITLE_MODEL_KEY,
  ]) {
    assert.match(key, /^thoughtdag\.workbench\./);
  }
});
