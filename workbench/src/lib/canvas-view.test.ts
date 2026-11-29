import assert from 'node:assert/strict';
import test from 'node:test';
import { CanvasViewHistory } from './canvas-view.ts';

test('returning to a project restores its selected request and camera even when execution added an answer while away', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const history = new CanvasViewHistory(storage);
  history.remember('A', { selectedId: 'request-a', selectedIds: ['request-a', 'source-a'],
    viewport: { x: -324, y: 85, zoom: 0.72 }, restoredViewport: true });
  history.remember('B', { selectedId: 'request-b', selectedIds: ['request-b'],
    viewport: { x: 75, y: -180, zoom: 1.4 }, restoredViewport: true });
  const nodes = [{ id: 'request-a' }, { id: 'source-a' }, { id: 'late-answer-a' }];
  for (const reader of [history, new CanvasViewHistory(storage)]) {
    assert.deepEqual(reader.restore('A', nodes), { selectedId: 'request-a', selectedIds: ['request-a', 'source-a'],
      viewport: { x: -324, y: 85, zoom: 0.72 }, restoredViewport: true });
    assert.equal(reader.restore('B', [{ id: 'request-b' }])!.selectedId, 'request-b');
    assert.equal(reader.restore('never-visited', nodes), null);
    assert.deepEqual(reader.restore('A', [{ id: 'late-answer-a' }])!.selectedIds, []);
    assert.equal(reader.restore('A', [{ id: 'late-answer-a' }])!.selectedId, null);
  }
});

test('denied persistence still restores each project during this page and never retains scientific payloads', () => {
  const storage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  const history = new CanvasViewHistory(storage);
  history.remember('A', { selectedId: 'a', selectedIds: ['a'], viewport: { x: 12, y: 34, zoom: 1 }, restoredViewport: true,
    evidence: { secret: 'must not retain' } } as Parameters<CanvasViewHistory['remember']>[1]);
  assert.deepEqual(history.restore('A', [{ id: 'a' }]), { selectedId: 'a', selectedIds: ['a'],
    viewport: { x: 12, y: 34, zoom: 1 }, restoredViewport: true });
});

test('legacy persisted project views normalize map/glyph zoom tiers to overview and clamp zoom to 0.25-2.0', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  values.set('thoughtdag.workbench.view:legacy-map', JSON.stringify({
    projectId: 'legacy-map',
    selectedId: 'n1',
    selectedIds: ['n1'],
    viewport: { x: 40, y: 60, zoom: 0.8 },
    restoredViewport: true,
    zoomTier: 'map',
  }));
  values.set('thoughtdag.workbench.view:legacy-glyph', JSON.stringify({
    projectId: 'legacy-glyph',
    selectedId: null,
    selectedIds: [],
    viewport: { x: -10, y: 20, zoom: 0.2 },
    restoredViewport: true,
    zoomTier: 'glyph',
  }));
  values.set('thoughtdag.workbench.view:legacy-bad', JSON.stringify({
    projectId: 'legacy-bad',
    selectedId: null,
    selectedIds: [],
    viewport: { x: 0, y: 0, zoom: 1.0 },
    restoredViewport: true,
    zoomTier: 'unknown-tier',
  }));
  const history = new CanvasViewHistory(storage);
  assert.deepEqual(history.restore('legacy-map', [{ id: 'n1' }]), {
    selectedId: 'n1',
    selectedIds: ['n1'],
    viewport: { x: 40, y: 60, zoom: 0.8 },
    restoredViewport: true,
    zoomTier: 'overview',
  });
  assert.deepEqual(history.restore('legacy-glyph', []), {
    selectedId: null,
    selectedIds: [],
    viewport: { x: -10, y: 20, zoom: 0.25 },
    restoredViewport: true,
    zoomTier: 'overview',
  });
  assert.deepEqual(history.restore('legacy-bad', []), {
    selectedId: null,
    selectedIds: [],
    viewport: { x: 0, y: 0, zoom: 1.0 },
    restoredViewport: true,
    zoomTier: 'work',
  });
});
