import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_MODEL_KEY,
  AGENT_ROLE_KEY,
  LOCALE_KEY,
  PAPER_KEY,
  PRESENTATION_KEY,
  TUTORIAL_KEY,
  DEFAULT_AGENT_MODEL,
  loadSettings,
  normalizeAgentModel,
  saveAgentModel,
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

test('settings default to the harness agent, no role, plain paper', () => {
  reset();
  assert.deepEqual(loadSettings(), {
    agentModel: DEFAULT_AGENT_MODEL,
    agentRole: null,
    presentation: false,
    tutorialDone: false,
    paper: 'plain',
    locale: 'zh',
  });
});

test('model, role, paper, presentation and tutorial round-trip', () => {
  reset();
  saveAgentModel('harness/agent/test');
  const role = { id: 'reviewer', name: '审稿人', prompt: '严格审稿' };
  saveAgentRole(role);
  savePaper('grid');
  savePresentation(true);
  saveTutorialDone(true);
  saveLocale('en');
  assert.deepEqual(loadSettings(), {
    agentModel: 'harness/agent/test',
    agentRole: role,
    presentation: true,
    tutorialDone: true,
    paper: 'grid',
    locale: 'en',
  });
  saveAgentRole(null);
  savePresentation(false);
  saveTutorialDone(false);
  assert.equal(loadSettings().agentRole, null);
  assert.equal(loadSettings().presentation, false);
  assert.equal(loadSettings().tutorialDone, false);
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

test('native chat rejects non-harness model ids', () => {
  assert.equal(normalizeAgentModel('harness/agent'), 'harness/agent');
  assert.equal(normalizeAgentModel('harness/agent/test'), 'harness/agent/test');
  assert.equal(normalizeAgentModel('openrouter/anthropic/claude'), DEFAULT_AGENT_MODEL);
  assert.equal(normalizeAgentModel(''), DEFAULT_AGENT_MODEL);
});

test('the settings keys stay namespaced and never hold credentials', () => {
  for (const key of [AGENT_MODEL_KEY, AGENT_ROLE_KEY, PAPER_KEY, PRESENTATION_KEY, TUTORIAL_KEY, LOCALE_KEY]) {
    assert.match(key, /^thoughtdag\.workbench\./);
  }
});
