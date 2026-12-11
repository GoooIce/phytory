import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_MODEL_KEY,
  AGENT_PRESET_KEY,
  AGENT_REASONING_EFFORT_KEY,
  AUTO_TITLE_ENABLED_KEY,
  AUTO_TITLE_MODEL_KEY,
  CARD_VIEW_CUSTOM_ENDPOINT_KEY,
  CARD_VIEW_DECISION_MODEL_KEY,
  CARD_VIEW_ENABLED_KEY,
  CARD_VIEW_FALLBACK_MODEL_KEY,
  CARD_VIEW_STRATEGY_KEY,
  EXECUTION_BUDGET_KEY,
  AGENT_ROLE_KEY,
  LOCALE_KEY,
  PAPER_KEY,
  THEME_KEY,
  PRESENTATION_KEY,
  TUTORIAL_KEY,
  DEFAULT_WORKBENCH_THEME,
  DEFAULT_AGENT_MODEL,
  DEFAULT_AGENT_PRESET,
  DEFAULT_AGENT_REASONING_EFFORT,
  DEFAULT_AUTO_TITLE_ENABLED,
  DEFAULT_AUTO_TITLE_MODEL,
  DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT,
  DEFAULT_CARD_VIEW_DECISION_MODEL,
  DEFAULT_CARD_VIEW_ENABLED,
  DEFAULT_CARD_VIEW_FALLBACK_MODEL,
  DEFAULT_CARD_VIEW_STRATEGY,
  DEFAULT_EXECUTION_BUDGET,
  loadSettings,
  normalizeAgentModel,
  normalizeAutoTitleModel,
  normalizeCardViewCustomEndpoint,
  normalizeCardViewDecisionModel,
  normalizeCardViewDecisionStrategy,
  normalizeCardViewFallbackModel,
  parseAutoTitleModelOverride,
  resolveCardViewFallbackModelOverride,
  saveAgentModel,
  saveAgentPreset,
  saveAgentReasoningEffort,
  saveAutoTitleEnabled,
  saveAutoTitleModel,
  saveCardInteractiveViewEnabled,
  saveCardViewCustomEndpoint,
  saveCardViewDecisionModel,
  saveCardViewDecisionStrategy,
  saveCardViewFallbackModel,
  saveExecutionBudget,
  saveAgentRole,
  saveLocale,
  savePaper,
  saveTheme,
  savePresentation,
  saveRecordPresentation,
  saveTutorialDone,
} from './settings.ts';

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

test('settings default to the harness agent, standard preset, empty reasoning effort, default budget, no role, plain paper, auto-titling, and card interactive view defaults', () => {
  reset();
  assert.deepEqual(loadSettings(), {
    agentModel: DEFAULT_AGENT_MODEL,
    agentPreset: DEFAULT_AGENT_PRESET,
    agentReasoningEffort: DEFAULT_AGENT_REASONING_EFFORT,
    executionBudget: DEFAULT_EXECUTION_BUDGET,
    agentRole: null,
    recordPresentation: false,
    presentation: false,
    tutorialDone: false,
    paper: 'plain',
    theme: DEFAULT_WORKBENCH_THEME,
    locale: 'zh',
    autoTitleEnabled: DEFAULT_AUTO_TITLE_ENABLED,
    autoTitleModel: DEFAULT_AUTO_TITLE_MODEL,
    cardInteractiveViewEnabled: DEFAULT_CARD_VIEW_ENABLED,
    cardViewDecisionStrategy: DEFAULT_CARD_VIEW_STRATEGY,
    cardViewDecisionModel: DEFAULT_CARD_VIEW_DECISION_MODEL,
    cardViewFallbackModel: DEFAULT_CARD_VIEW_FALLBACK_MODEL,
    cardViewCustomEndpoint: DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT,
  });
});

test('model, preset, reasoning effort, budget, role, paper, presentation, tutorial, auto-titling, and card view settings round-trip', () => {
  reset();
  saveAgentModel('harness/agent/test');
  saveAgentPreset('research');
  saveAgentReasoningEffort('high');
  saveExecutionBudget({ maxCalls: 10, deadlineMs: 60_000 });
  const role = { id: 'reviewer', name: '审稿人', prompt: '严格审稿' };
  saveAgentRole(role);
  savePaper('grid');
  saveTheme('precision-dark');
  saveRecordPresentation(true);
  saveTutorialDone(true);
  saveLocale('en');
  saveAutoTitleEnabled(false);
  saveAutoTitleModel('deepseek-account::deepseek-chat');
  saveCardInteractiveViewEnabled(false);
  saveCardViewDecisionStrategy('custom_systemone');
  saveCardViewDecisionModel('clef-flash');
  saveCardViewFallbackModel('magpie::auto/fast');
  saveCardViewCustomEndpoint('http://127.0.0.1:8094/v1/systemone/');
  assert.deepEqual(loadSettings(), {
    agentModel: 'harness/agent/test',
    agentPreset: 'research',
    agentReasoningEffort: 'high',
    executionBudget: { maxCalls: 10, deadlineMs: 60_000 },
    agentRole: role,
    recordPresentation: true,
    presentation: true,
    tutorialDone: true,
    paper: 'grid',
    theme: 'precision-dark',
    locale: 'en',
    autoTitleEnabled: false,
    autoTitleModel: 'harness/agent/deepseek-account/deepseek-chat',
    cardInteractiveViewEnabled: false,
    cardViewDecisionStrategy: 'custom_systemone',
    cardViewDecisionModel: 'clef-flash',
    cardViewFallbackModel: 'harness/agent/magpie/auto/fast',
    cardViewCustomEndpoint: 'http://127.0.0.1:8094/v1/systemone',
  });
  saveAgentReasoningEffort('');
  saveAgentRole(null);
  savePresentation(false);
  assert.equal(loadSettings().recordPresentation, false);
  saveRecordPresentation(true);
  assert.equal(loadSettings().presentation, true);
  saveRecordPresentation(false);
  saveTutorialDone(false);
  saveAutoTitleEnabled(true);
  saveAutoTitleModel('');
  saveCardInteractiveViewEnabled(true);
  saveCardViewDecisionStrategy('auto');
  saveCardViewDecisionModel('');
  saveCardViewFallbackModel('');
  saveCardViewCustomEndpoint('');
  assert.equal(loadSettings().agentReasoningEffort, '');
  assert.equal(values.has(AGENT_REASONING_EFFORT_KEY), false);
  assert.equal(loadSettings().agentRole, null);
  assert.equal(loadSettings().recordPresentation, false);
  assert.equal(loadSettings().presentation, false);
  assert.equal(loadSettings().tutorialDone, false);
  assert.equal(loadSettings().autoTitleEnabled, true);
  assert.equal(loadSettings().autoTitleModel, '');
  assert.equal(values.has(AUTO_TITLE_MODEL_KEY), false);
  assert.equal(loadSettings().cardInteractiveViewEnabled, true);
  assert.equal(loadSettings().cardViewDecisionStrategy, 'auto');
  assert.equal(loadSettings().cardViewDecisionModel, '');
  assert.equal(values.has(CARD_VIEW_DECISION_MODEL_KEY), false);
  assert.equal(loadSettings().cardViewFallbackModel, '');
  assert.equal(values.has(CARD_VIEW_FALLBACK_MODEL_KEY), false);
  assert.equal(loadSettings().cardViewCustomEndpoint, '');
  assert.equal(values.has(CARD_VIEW_CUSTOM_ENDPOINT_KEY), false);
});

test('card view settings reject invalid strategy, credentials in custom endpoint URL, and non-http(s) protocols', () => {
  reset();
  assert.equal(normalizeCardViewDecisionStrategy('auto'), 'auto');
  assert.equal(normalizeCardViewDecisionStrategy('magpie_only'), 'magpie_only');
  assert.equal(normalizeCardViewDecisionStrategy('custom_systemone'), 'custom_systemone');
  assert.equal(normalizeCardViewDecisionStrategy('bogus_mode'), 'auto');
  assert.equal(normalizeCardViewDecisionStrategy(null), 'auto');

  values.set(CARD_VIEW_STRATEGY_KEY, 'not-a-strategy');
  assert.equal(loadSettings().cardViewDecisionStrategy, 'auto');

  assert.equal(normalizeCardViewDecisionModel('  clef-flash  '), 'clef-flash');
  assert.equal(normalizeCardViewDecisionModel('bad\nmodel'), '');
  assert.equal(normalizeCardViewFallbackModel('deepseek-account::deepseek-chat'), 'harness/agent/deepseek-account/deepseek-chat');

  // Safe http(s) URLs normalize trailing slashes cleanly
  assert.equal(normalizeCardViewCustomEndpoint('http://127.0.0.1:8094/'), 'http://127.0.0.1:8094');
  assert.equal(normalizeCardViewCustomEndpoint('https://clef.example.org/v1/systemone/'), 'https://clef.example.org/v1/systemone');

  // Embedded credentials, non-http(s) protocols, and query/hash secrets are rejected completely
  for (const unsafeUrl of [
    'http://user:secret@127.0.0.1:8094',
    'https://token-only@clef.example.org/v1/systemone',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'ftp://127.0.0.1:8094',
    'http://127.0.0.1:8094?api_key=leak',
    'http://127.0.0.1:8094#frag',
    'not a url',
  ]) {
    assert.equal(normalizeCardViewCustomEndpoint(unsafeUrl), '', `must reject unsafe URL: ${unsafeUrl}`);
    saveCardViewCustomEndpoint(unsafeUrl);
    assert.equal(values.has(CARD_VIEW_CUSTOM_ENDPOINT_KEY), false, `must never store unsafe URL: ${unsafeUrl}`);
  }

  // Corrupt persisted endpoint with embedded credentials also sanitizes on read
  values.set(CARD_VIEW_CUSTOM_ENDPOINT_KEY, 'http://admin:pass@127.0.0.1:8094');
  assert.equal(loadSettings().cardViewCustomEndpoint, '');
});

test('resolveCardViewFallbackModelOverride prefers explicit cardViewFallbackModel, falls back to autoTitleModel, then null', () => {
  assert.deepEqual(
    resolveCardViewFallbackModelOverride(
      'harness/agent/magpie/fast-fallback',
      'harness/agent/deepseek-account/deepseek-chat',
    ),
    { provider: 'magpie', model: 'fast-fallback' },
  );
  assert.deepEqual(
    resolveCardViewFallbackModelOverride('', 'harness/agent/deepseek-account/deepseek-chat'),
    { provider: 'deepseek-account', model: 'deepseek-chat' },
  );
  assert.equal(resolveCardViewFallbackModelOverride('', ''), null);
  assert.equal(resolveCardViewFallbackModelOverride('harness/agent', 'harness/agent'), null);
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

test('a corrupt role falls back to no role without touching the other facts', () => {
  reset();
  values.set(AGENT_ROLE_KEY, '{not json');
  values.set(PAPER_KEY, 'dotted');
  values.set(THEME_KEY, 'neon-violet');
  values.set(PRESENTATION_KEY, 'yes');
  values.set(TUTORIAL_KEY, 'true');
  const settings = loadSettings();
  assert.equal(settings.agentRole, null);
  assert.equal(settings.paper, 'plain');
  assert.equal(settings.theme, DEFAULT_WORKBENCH_THEME);
  assert.equal(settings.presentation, false);
  assert.equal(settings.tutorialDone, false);
});

test('a role missing name or prompt is rejected', () => {
  reset();
  values.set(AGENT_ROLE_KEY, JSON.stringify({ id: 'half', name: 'Half' }));
  assert.equal(loadSettings().agentRole, null);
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
    AGENT_PRESET_KEY,
    AGENT_REASONING_EFFORT_KEY,
    EXECUTION_BUDGET_KEY,
    AGENT_ROLE_KEY,
    PAPER_KEY,
    THEME_KEY,
    PRESENTATION_KEY,
    TUTORIAL_KEY,
    LOCALE_KEY,
    AUTO_TITLE_ENABLED_KEY,
    AUTO_TITLE_MODEL_KEY,
    CARD_VIEW_ENABLED_KEY,
    CARD_VIEW_STRATEGY_KEY,
    CARD_VIEW_DECISION_MODEL_KEY,
    CARD_VIEW_FALLBACK_MODEL_KEY,
    CARD_VIEW_CUSTOM_ENDPOINT_KEY,
  ]) {
    assert.match(key, /^thoughtdag\.workbench\./);
  }
});
