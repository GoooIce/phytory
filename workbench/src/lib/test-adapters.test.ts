import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { get, set } from 'idb-keyval';
import { defaultKeyvalStore } from './local-material-storage.ts';
import {
  createWorkbenchStore,
  installFakeIndexedDB,
  installFakeLocalStorage,
  installFetchMock,
  makeTestNode,
  resetWorkbenchStore,
  syncWorkbenchSsrState,
  withWorkbenchTestEnv,
} from './test-adapters.ts';
import { renderTsxToStaticMarkup } from './test-tsx-ssr.ts';
import { useWorkbench } from '../store.ts';

test('createWorkbenchStore isolates state and disposes toast timers without leaking across instances', () => {
  const a = createWorkbenchStore();
  const b = createWorkbenchStore();
  try {
    a.store.getState().notify('info', 'hello-a', { durationMs: 60_000 });
    assert.equal(a.store.getState().toasts.length, 1);
    assert.equal(b.store.getState().toasts.length, 0);
    a.reset();
    assert.equal(a.store.getState().toasts.length, 0);
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('syncWorkbenchSsrState and resetWorkbenchStore restore pristine initial snapshots cleanly', () => {
  const node = makeTestNode('ssr-1', { question: 'SSR 标题' });
  syncWorkbenchSsrState({ nodes: [node], readOnly: true, projectId: 'p-ssr' });
  assert.equal(useWorkbench.getInitialState().nodes.length, 1);
  assert.equal(useWorkbench.getInitialState().readOnly, true);

  resetWorkbenchStore();
  assert.equal(useWorkbench.getState().nodes.length, 0);
  assert.equal(useWorkbench.getInitialState().nodes.length, 0);
  assert.equal(useWorkbench.getInitialState().readOnly, false);
});

test('installFakeIndexedDB rebinds idb-keyval stores cleanly across consecutive tests', async (t) => {
  const first = installFakeIndexedDB();
  await set('k', { v: 1 }, defaultKeyvalStore);
  assert.deepEqual(await get('k', defaultKeyvalStore), { v: 1 });
  first.restore();

  const second = installFakeIndexedDB();
  t.after(() => second.restore());
  assert.equal(await get('k', defaultKeyvalStore), undefined);
  await set('k', { v: 2 }, defaultKeyvalStore);
  assert.deepEqual(await get('k', defaultKeyvalStore), { v: 2 });
});

test('installFakeLocalStorage, installFetchMock, and withWorkbenchTestEnv restore ambient globals', async () => {
  const storage = installFakeLocalStorage({ seed: '1' });
  assert.equal(globalThis.localStorage.getItem('seed'), '1');
  storage.restore();

  const fetchMock = installFetchMock(async (url) => Response.json({ ok: true, url }));
  try {
    const res = await fetch('https://example.test/ping');
    assert.deepEqual(await res.json(), { ok: true, url: 'https://example.test/ping' });
    assert.equal(fetchMock.calls.length, 1);
  } finally {
    fetchMock.restore();
  }

  await withWorkbenchTestEnv({ indexedDB: true, localStorage: true, initialState: { projectId: 'scoped' } }, async () => {
    assert.equal(useWorkbench.getState().projectId, 'scoped');
  });
  assert.equal(useWorkbench.getState().projectId, null);
});

test('renderTsxToStaticMarkup renders typed JSX without esbuild temp bundling', async () => {
  const html = await renderTsxToStaticMarkup(createElement('div', { 'data-smoke': 'ok' }, 'hello'));
  assert.equal(html, '<div data-smoke="ok">hello</div>');
});
