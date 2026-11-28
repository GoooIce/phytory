import assert from 'node:assert/strict';
import test from 'node:test';
import { initialReadingHistory, withReadingHistory } from './reading-history.ts';
import { parseUiSlice } from './ui-slice.ts';
import { projectRestorationTarget } from './graph-storage.ts';

test('fresh product entry opens canvas while retaining saved auxiliary reading pointers', () => {
  const saved = parseUiSlice(JSON.stringify({ version: 3, route: 'runs', reading: {
    runs: { token: 'run-old', root: 'added:2' },
  } })).slice;
  const oldEntry = withReadingHistory({ host: 'preserved' }, { route: 'sessions', reading: { sessions: { id: 'session-old' } } });
  assert.deepEqual(initialReadingHistory(oldEntry, saved, 'navigate'), {
    route: 'canvas', reading: { runs: { locator: 'run-old', root: 'added:2' } },
  });
});

test('a missing active project retains its identity instead of substituting another canvas', () => {
  assert.deepEqual(projectRestorationTarget({ activeId: 'missing-project', projects: [
    { id: 'other-project', name: 'Unrelated work', updatedAt: 99 },
  ] }), { id: 'missing-project' });
});

test('unreadable catalogs fail explicitly while legacy catalogs and empty storage remain readable', () => {
  for (const meta of ['broken json', 17, { activeId: 7, projects: [] }, { unexpected: true }]) {
    assert.throws(() => projectRestorationTarget(meta));
  }
  assert.equal(projectRestorationTarget(undefined), null);
  assert.equal(projectRestorationTarget({ projects: [] }), null);
  assert.deepEqual(projectRestorationTarget(JSON.stringify([{ id: 'legacy', name: 'Old canvas', updatedAt: 3 }])), {
    id: 'legacy', name: 'Old canvas',
  });
});

test('reload and document Back/Forward restore this browser entry, not another tab’s saved route', () => {
  const entry = withReadingHistory({ host: 'preserved' }, { route: 'sessions', reading: { sessions: { id: 'session-old' } } });
  for (const navigation of ['reload', 'back_forward']) {
    assert.deepEqual(initialReadingHistory(entry, { route: 'runs', reading: {} }, navigation), {
      route: 'sessions', reading: { sessions: { id: 'session-old' } },
    });
    assert.equal(initialReadingHistory(null, { route: 'runs' }, navigation).route, 'canvas');
  }
});
