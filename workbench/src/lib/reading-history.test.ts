import assert from 'node:assert/strict';
import test from 'node:test';
import { initialReadingHistory, readingHistorySnapshot, readReadingHistory, withReadingHistory, syncReadingHistory, restoreReadingHistory, type ReadingHistorySnapshot } from './reading-history.ts';

test('history restores route, selected object and filters while preserving the host state outside its namespace', () => {
  const host = { hostSession: 'chat-17', navigation: { tab: 'chat', scroll: 240 } };
  const snapshot = readingHistorySnapshot({ route: 'runs', reading: {
    runs: { root: 'root-two', locator: 'run-second', record: { payload: 'must not persist' }, auth: 'secret' },
    sessions: { id: 'session-7' },
  }, nodes: [{ payload: 'also not persisted' }], runHandoff: { secret: 'transient' } });
  const written = withReadingHistory(host, snapshot);
  assert.deepEqual(readReadingHistory(written), {
    route: 'runs', reading: { runs: { root: 'root-two', locator: 'run-second' }, sessions: { id: 'session-7' } },
  });
  assert.equal(written?.hostSession, 'chat-17');
  assert.deepEqual(written?.navigation, { tab: 'chat', scroll: 240 });
  assert.deepEqual(host, { hostSession: 'chat-17', navigation: { tab: 'chat', scroll: 240 } });
  assert.doesNotMatch(JSON.stringify(written), /secret|payload|transient/);
  assert.equal(readReadingHistory(host), null, 'host-only history entries do not invent a workbench route');
});

test('reloading GWAS restores the native query and discards stored result data', () => {
  const selected = { type: 'root_trait', id: 'ACH', condition: 'nn', bin: '50kb' };
  const snapshot = readingHistorySnapshot({ route: 'gwas', reading: { gwas: { ...selected, bins: [{ min_p: 0.01 }] } } });
  const history = withReadingHistory({ dshPanel: 'main' }, snapshot);
  assert.deepEqual(initialReadingHistory(history, {}, 'reload'), { route: 'gwas', reading: { gwas: selected } });
  assert.doesNotMatch(JSON.stringify(history), /min_p/);
});

// The browser History API is the external boundary. This memory port records
// its stack semantics; no store, projection or navigation logic is mocked.
class BrowserHistory {
  entries: unknown[] = [{ hostSession: 'chat-17' }];
  index = 0;
  urlArguments: unknown[] = [];
  get state() { return this.entries[this.index]; }
  replaceState(value: unknown, _unused: string, ...urls: unknown[]) {
    this.entries[this.index] = value;
    this.urlArguments.push(...urls);
  }
  pushState(value: unknown, _unused: string, ...urls: unknown[]) {
    this.entries.splice(++this.index, Infinity, value);
    this.urlArguments.push(...urls);
  }
}

test('route, run selection and root filter get restorable steps without registering an empty view as a second step', () => {
  const history = new BrowserHistory();
  let previous: ReadingHistorySnapshot | null = null;
  const navigate = (value: unknown) => {
    const next = readingHistorySnapshot(value);
    syncReadingHistory(history, previous, next);
    previous = next;
  };
  navigate({ route: 'canvas', reading: {} });
  navigate({ route: 'runs', reading: {} });
  navigate({ route: 'runs', reading: { runs: { locator: null, root: '' } } });
  assert.equal(history.entries.length, 2);
  navigate({ route: 'runs', reading: { runs: { locator: 'run-a', root: '' } } });
  navigate({ route: 'runs', reading: { runs: { locator: 'run-a', root: '' } } });
  navigate({ route: 'runs', reading: { runs: { locator: null, root: 'root-two' } } });
  assert.equal(history.entries.length, 4);
  assert.deepEqual(readReadingHistory(history.entries[2]), {
    route: 'runs', reading: { runs: { locator: 'run-a', root: '' } },
  });
  assert.deepEqual(readReadingHistory(history.entries[3]), {
    route: 'runs', reading: { runs: { locator: null, root: 'root-two' } },
  });
  assert.ok(history.entries.every((entry) => (entry as { hostSession: string }).hostSession === 'chat-17'));
  assert.deepEqual(history.urlArguments, [], 'history leaves the current URL, auth query and hash untouched');
});

test('resolving the opened hypothesis revision updates its step; explicit revision and filter changes still navigate', () => {
  const history = new BrowserHistory();
  const list = readingHistorySnapshot({ route: 'hypotheses', reading: { hypotheses: {
    id: null, revision: null, scope: 'all', dataset: 'ds-old', condition: 'ln', statuses: ['refuted'], offset: 50, sort: 'floor_desc',
  } } });
  syncReadingHistory(history, null, list);
  const opened = readingHistorySnapshot({ ...list, reading: { hypotheses: { ...list.reading.hypotheses, id: 'hyp-a' } } });
  syncReadingHistory(history, list, opened);
  const resolved = readingHistorySnapshot({ ...opened, reading: { hypotheses: { ...opened.reading.hypotheses, revision: 1 } } });
  syncReadingHistory(history, opened, resolved);
  assert.equal(history.entries.length, 2, 'fetch completion must not add a back step');
  assert.equal(readReadingHistory(history.state)?.reading.hypotheses?.revision, 1);
  const changed = readingHistorySnapshot({ ...resolved, reading: { hypotheses: { ...resolved.reading.hypotheses, revision: 2 } } });
  syncReadingHistory(history, resolved, changed);
  const filtered = readingHistorySnapshot({ ...changed, reading: { hypotheses: { ...changed.reading.hypotheses, offset: 100, statuses: ['supported'] } } });
  syncReadingHistory(history, changed, filtered);
  assert.equal(history.entries.length, 4);
  assert.equal(readReadingHistory(history.entries[1])?.reading.hypotheses?.revision, 1);
  assert.deepEqual(readReadingHistory(history.entries[1])?.reading.hypotheses?.statuses, ['refuted']);
  assert.equal(readReadingHistory(history.entries[1])?.reading.hypotheses?.offset, 50);
});

test('back restores the snapshot and a fresh restore marker while discarding every transient handoff/focus', () => {
  const entry = withReadingHistory({ hostSession: 'chat-17' }, readingHistorySnapshot({
    route: 'runs', reading: { runs: { locator: 'run-missing-from-catalog', root: 'root-two' } },
  }));
  assert.deepEqual(restoreReadingHistory(entry, 7), {
    route: 'runs', reading: { runs: { locator: 'run-missing-from-catalog', root: 'root-two' } },
    readingRestore: 8, runHandoff: null, runFocus: null, hypothesisFocus: null,
    hypothesisPairFocus: null, evidenceFocus: null, focusRequest: null, menu: null,
  });
  assert.equal(restoreReadingHistory({ hostSession: 'chat-18' }, 7), null);
  assert.equal(restoreReadingHistory(null, 7), null);
  assert.equal(withReadingHistory('host-owned-string', readingHistorySnapshot({ route: 'runs' })), null,
    'non-object host state is left intact when it cannot safely hold a namespace');
});
