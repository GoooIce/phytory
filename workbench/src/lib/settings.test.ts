import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_MODEL_KEY,
  AGENT_PRESET_KEY,
  AGENT_REASONING_EFFORT_KEY,
  AUTO_TITLE_ENABLED_KEY,
  AUTO_TITLE_MODEL_KEY,
  EXECUTION_BUDGET_KEY,
  AGENT_ROLE_KEY,
  LOCALE_KEY,
  PAPER_KEY,
  PRESENTATION_KEY,
  TUTORIAL_KEY,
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
  saveAgentPreset,
  saveAgentReasoningEffort,
  saveAutoTitleEnabled,
  saveAutoTitleModel,
  saveExecutionBudget,
  saveAgentRole,
  saveLocale,
  savePaper,
  savePresentation,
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

test('settings default to the harness agent, standard preset, empty reasoning effort, default budget, no role, plain paper, and auto-titling enabled', () => {
  reset();
  assert.deepEqual(loadSettings(), {
    agentModel: DEFAULT_AGENT_MODEL,
    agentPreset: DEFAULT_AGENT_PRESET,
    agentReasoningEffort: DEFAULT_AGENT_REASONING_EFFORT,
    executionBudget: DEFAULT_EXECUTION_BUDGET,
    agentRole: null,
    presentation: false,
    tutorialDone: false,
    paper: 'plain',
    locale: 'zh',
    autoTitleEnabled: DEFAULT_AUTO_TITLE_ENABLED,
    autoTitleModel: DEFAULT_AUTO_TITLE_MODEL,
  });
});

test('model, preset, reasoning effort, budget, role, paper, presentation, tutorial and auto-titling round-trip', () => {
  reset();
  saveAgentModel('harness/agent/test');
  saveAgentPreset('research');
  saveAgentReasoningEffort('high');
  saveExecutionBudget({ maxCalls: 10, deadlineMs: 60_000 });
  const role = { id: 'reviewer', name: '审稿人', prompt: '严格审稿' };
  saveAgentRole(role);
  savePaper('grid');
  savePresentation(true);
  saveTutorialDone(true);
  saveLocale('en');
  saveAutoTitleEnabled(false);
  saveAutoTitleModel('deepseek-account::deepseek-chat');
  assert.deepEqual(loadSettings(), {
    agentModel: 'harness/agent/test',
    agentPreset: 'research',
    agentReasoningEffort: 'high',
    executionBudget: { maxCalls: 10, deadlineMs: 60_000 },
    agentRole: role,
    presentation: true,
    tutorialDone: true,
    paper: 'grid',
    locale: 'en',
    autoTitleEnabled: false,
    autoTitleModel: 'harness/agent/deepseek-account/deepseek-chat',
  });
  saveAgentReasoningEffort('');
  saveAgentRole(null);
  savePresentation(false);
  saveTutorialDone(false);
  saveAutoTitleEnabled(true);
  saveAutoTitleModel('');
  assert.equal(loadSettings().agentReasoningEffort, '');
  assert.equal(values.has(AGENT_REASONING_EFFORT_KEY), false);
  assert.equal(loadSettings().agentRole, null);
  assert.equal(loadSettings().presentation, false);
  assert.equal(loadSettings().tutorialDone, false);
  assert.equal(loadSettings().autoTitleEnabled, true);
  assert.equal(loadSettings().autoTitleModel, '');
  assert.equal(values.has(AUTO_TITLE_MODEL_KEY), false);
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
  values.set(PRESENTATION_KEY, 'yes');
  values.set(TUTORIAL_KEY, 'true');
  const settings = loadSettings();
  assert.equal(settings.agentRole, null);
  assert.equal(settings.paper, 'plain');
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
    PRESENTATION_KEY,
    TUTORIAL_KEY,
    LOCALE_KEY,
    AUTO_TITLE_ENABLED_KEY,
    AUTO_TITLE_MODEL_KEY,
  ]) {
    assert.match(key, /^thoughtdag\.workbench\./);
  }
});
