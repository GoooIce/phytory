import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveResearchEntryMode, type ResearchEntryMode } from './research-entry-mode.ts';
const goal = { text: '保存的目标', maxCalls: 12, deadlineMs: 180000 };
test('the current saved edit buffer owns all mutually exclusive mode transitions', () => {
  for (const originalMode of ['consultation', 'evidence', 'opportunity'] as const) {
    const original = { researchGoal: { ...goal, ...(originalMode === 'consultation' ? { protocol: 'research-consultation.v1' as const }
      : originalMode === 'opportunity' ? { protocol: 'research-opportunity.v1' as const, sourceUrl: '' } : {}) } };
    for (const entryMode of ['consultation', 'evidence', 'opportunity', 'precise'] as const) {
      assert.equal(resolveResearchEntryMode({ original, buffer: { goal, entryMode } }), entryMode);
    }
  }
});
test('explicit handoff wins, legacy drafts keep their protocol, and new goals default to consultation', () => {
  assert.equal(resolveResearchEntryMode({}), 'consultation');
  assert.equal(resolveResearchEntryMode({ sourceEntry: true }), 'opportunity');
  assert.equal(resolveResearchEntryMode({ original: {} }), 'precise');
  assert.equal(resolveResearchEntryMode({ original: { researchGoal: goal } }), 'evidence');
  assert.equal(resolveResearchEntryMode({ buffer: { goal, entryMode: 'opportunity' } }), 'opportunity');
  const explicit: Exclude<ResearchEntryMode, 'precise'> = 'consultation';
  assert.equal(resolveResearchEntryMode({ explicit, buffer: { goal, entryMode: 'opportunity' }, original: {} }), explicit);
});
