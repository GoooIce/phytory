import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveResearchEntryMode, type ResearchEntryMode } from './research-entry-mode.ts';
const goal = { text: '保存的目标', maxCalls: 12, deadlineMs: 180000 };
test('the current saved edit buffer owns mutually exclusive mode transitions', () => {
  for (const original of [{ researchGoal: goal }, {}] as const) {
    for (const entryMode of ['evidence', 'precise'] as const) {
      assert.equal(resolveResearchEntryMode({ original, buffer: { goal, entryMode } }), entryMode);
    }
  }
});
test('explicit handoff wins, existing drafts keep their mode, and new goals default to evidence', () => {
  assert.equal(resolveResearchEntryMode({}), 'evidence');
  assert.equal(resolveResearchEntryMode({ original: {} }), 'precise');
  assert.equal(resolveResearchEntryMode({ original: { researchGoal: goal } }), 'evidence');
  assert.equal(resolveResearchEntryMode({ buffer: { goal, entryMode: 'precise' } }), 'precise');
  const explicit: Exclude<ResearchEntryMode, 'precise'> = 'evidence';
  assert.equal(resolveResearchEntryMode({ explicit, buffer: { goal, entryMode: 'precise' }, original: {} }), explicit);
});
