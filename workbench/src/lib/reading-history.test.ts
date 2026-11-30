import assert from 'node:assert/strict';
import test from 'node:test';
import { initialReadingHistory, readingHistorySnapshot, readReadingHistory, withReadingHistory, syncReadingHistory, restoreReadingHistory, type ReadingHistorySnapshot } from './reading-history.ts';

test('history restores route and session pointer while preserving the host state outside its namespace', () => {
  const host = { hostSession: 'chat-17', navigation: { tab: 'chat', scroll: 240 } };
  const snapshot = readingHistorySnapshot({ route: 'sessions', reading: {
    runs: { root: 'root-two', locator: 'run-second', record: { payload: 'must not persist' }, auth: 'secret' },
    sessions: { id: 'session-7' },
  }, nodes: [{ payload: 'also not persisted' }], runHandoff: { secret: 'transient' } });
  const written = withReadingHistory(host, snapshot);
  assert.deepEqual(readReadingHistory(written), {
    route: 'sessions', reading: { sessions: { id: 'session-7' } },
  });
  assert.equal(written?.hostSession, 'chat-17');
  assert.deepEqual(written?.navigation, { tab: 'chat', scroll: 240 });
  assert.deepEqual(host, { hostSession: 'chat-17', navigation: { tab: 'chat', scroll: 240 } });
  assert.doesNotMatch(JSON.stringify(written), /secret|payload|transient|run-second/);
  assert.equal(readReadingHistory(host), null, 'host-only history entries do not invent a workbench route');
});

test('reloading a retired route opens canvas while preserving saved pointers and discarding result data', () => {
  const selected = { id: 'cohort-summary-session' };
  const snapshot = readingHistorySnapshot({ route: 'cohort_summary', reading: { sessions: { ...selected, results: [{ estimate: 0.01 }] } } });
  const history = withReadingHistory({ dshPanel: 'main' }, snapshot);
  assert.deepEqual(initialReadingHistory(history, {}, 'reload'), { route: 'canvas', reading: { sessions: selected } });
  assert.doesNotMatch(JSON.stringify(history), /estimate|results/);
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

test('route and session selection get restorable steps without registering an empty view as a second step', () => {
  const history = new BrowserHistory();
  let previous: ReadingHistorySnapshot | null = null;
  const navigate = (value: unknown) => {
    const next = readingHistorySnapshot(value);
    syncReadingHistory(history, previous, next);
    previous = next;
  };
  navigate({ route: 'canvas', reading: {} });
  navigate({ route: 'sessions', reading: {} });
  navigate({ route: 'sessions', reading: { sessions: { id: null } } });
  assert.equal(history.entries.length, 2);
  navigate({ route: 'sessions', reading: { sessions: { id: 'session-a' } } });
  navigate({ route: 'sessions', reading: { sessions: { id: 'session-a' } } });
  navigate({ route: 'sessions', reading: { sessions: { id: 'session-b' } } });
  assert.equal(history.entries.length, 4);
  assert.deepEqual(readReadingHistory(history.entries[2]), {
    route: 'sessions', reading: { sessions: { id: 'session-a' } },
  });
  assert.deepEqual(readReadingHistory(history.entries[3]), {
    route: 'sessions', reading: { sessions: { id: 'session-b' } },
  });
  assert.ok(history.entries.every((entry) => (entry as { hostSession: string }).hostSession === 'chat-17'));
  assert.deepEqual(history.urlArguments, [], 'history leaves the current URL, auth query and hash untouched');
});

test('back restores the snapshot and a fresh restore marker while discarding transient focus', () => {
  const entry = withReadingHistory({ hostSession: 'chat-17' }, readingHistorySnapshot({
    route: 'sessions', reading: { sessions: { id: 'session-missing-from-catalog' } },
  }));
  assert.deepEqual(restoreReadingHistory(entry, 7), {
    route: 'sessions', reading: { sessions: { id: 'session-missing-from-catalog' } },
    readingRestore: 8, focusRequest: null, menu: null,
  });
  assert.equal(restoreReadingHistory({ hostSession: 'chat-18' }, 7), null);
  assert.equal(restoreReadingHistory(null, 7), null);
  assert.equal(withReadingHistory('host-owned-string', readingHistorySnapshot({ route: 'sessions' })), null,
    'non-object host state is left intact when it cannot safely hold a namespace');
});
