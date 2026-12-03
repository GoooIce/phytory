import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_VIEWPORT,
  MAX_ZOOM,
  MIN_ZOOM,
  parseUiSlice,
  parseViewport,
  serializeUiSlice,
} from './ui-slice.ts';

test('a missing slice falls back to canvas, no selection, default camera', () => {
  const parsed = parseUiSlice(null);
  assert.equal(parsed.slice.route, 'canvas');
  assert.equal(parsed.slice.selectedId, null);
  assert.deepEqual(parsed.slice.selectedIds, []);
  assert.deepEqual(parsed.slice.viewport, DEFAULT_VIEWPORT);
  assert.equal(parsed.restoredRoute, false);
  assert.equal(parsed.restoredSelection, false);
  assert.equal(parsed.restoredViewport, false);
});

test('corrupt JSON and unknown routes are tolerated', () => {
  assert.equal(parseUiSlice('{not json').slice.route, 'canvas');
  assert.equal(parseUiSlice(JSON.stringify({ route: 'settings' })).slice.route, 'canvas');
});

test('a valid slice round-trips, including multi-selection and route', () => {
  const raw = serializeUiSlice({
    route: 'session',
    selectedId: 'node-2',
    selectedIds: ['node-1', 'node-2'],
    viewport: { x: -120, y: 34, zoom: 0.75 },
  });
  const parsed = parseUiSlice(raw);
  assert.deepEqual(parsed.slice, {
    route: 'session',
    selectedId: 'node-2',
    selectedIds: ['node-2', 'node-1'],
    viewport: { x: -120, y: 34, zoom: 0.75 },
  });
  assert.equal(parsed.restoredRoute, true);
  assert.equal(parsed.restoredSelection, true);
  assert.equal(parsed.restoredViewport, true);
});

test('retained internal routes restore their saved navigation and migrate legacy sessions route', () => {
  for (const route of ['canvas', 'session', 'aux']) {
    const parsed = parseUiSlice(JSON.stringify({ route }));
    assert.equal(parsed.slice.route, route);
    assert.equal(parsed.restoredRoute, true);
  }
  const migrated = parseUiSlice(JSON.stringify({ route: 'sessions', reading: { sessions: { id: 'legacy-s1' } } }));
  assert.equal(migrated.slice.route, 'session');
  assert.equal(migrated.restoredRoute, true);
  assert.deepEqual(migrated.slice.reading, { session: { id: 'legacy-s1' } });
});

test('retired routes fall back to canvas without losing selection or viewport', () => {
  for (const route of ['evidence', 'hypotheses', 'research', 'runs', 'gwas', 'review', 'governance', 'recall']) {
    const parsed = parseUiSlice(JSON.stringify({ route, selectedId: 'saved-node',
      viewport: { x: 12, y: -34, zoom: 0.75 } }));
    assert.equal(parsed.slice.route, 'canvas');
    assert.equal(parsed.restoredRoute, false);
    assert.equal(parsed.slice.selectedId, 'saved-node');
    assert.deepEqual(parsed.slice.viewport, { x: 12, y: -34, zoom: 0.75 });
  }
});

test('a legacy single selection is promoted into the id list', () => {
  const parsed = parseUiSlice(JSON.stringify({ route: 'canvas', selectedId: 'node-1' }));
  assert.equal(parsed.slice.selectedId, 'node-1');
  assert.deepEqual(parsed.slice.selectedIds, ['node-1']);
});

test('an empty selection string normalizes to null', () => {
  const parsed = parseUiSlice(JSON.stringify({ route: 'canvas', selectedId: '' }));
  assert.equal(parsed.slice.selectedId, null);
  assert.equal(parsed.restoredSelection, false);
});

test('viewport zoom is clamped to 0.25-2.0 and non-finite values are rejected', () => {
  assert.equal(MIN_ZOOM, 0.25);
  assert.equal(MAX_ZOOM, 2.0);
  assert.deepEqual(parseViewport({ x: 1, y: 2, zoom: 9 }), { x: 1, y: 2, zoom: MAX_ZOOM });
  assert.deepEqual(parseViewport({ x: 1, y: 2, zoom: 0.2 }), { x: 1, y: 2, zoom: MIN_ZOOM });
  assert.deepEqual(parseViewport({ x: 1, y: 2, zoom: 0.001 }), { x: 1, y: 2, zoom: MIN_ZOOM });
  assert.equal(parseViewport({ x: Number.NaN, y: 2, zoom: 1 }), null);
  assert.equal(parseViewport({ x: 1, y: 2, zoom: 0 }), null);
  assert.equal(parseViewport('nope'), null);
});

test('legacy persisted map and glyph zoom tiers normalize to overview and invalid tiers fall back to work', () => {
  const legacyMap = parseUiSlice(JSON.stringify({
    route: 'canvas',
    viewport: { x: 10, y: 20, zoom: 0.8 },
    zoomTier: 'map',
  }));
  assert.equal(legacyMap.slice.zoomTier, 'overview');

  const legacyGlyph = parseUiSlice(JSON.stringify({
    route: 'canvas',
    viewport: { x: 10, y: 20, zoom: 0.2 },
    zoomTier: 'glyph',
  }));
  assert.equal(legacyGlyph.slice.zoomTier, 'overview');
  assert.equal(legacyGlyph.slice.viewport.zoom, 0.25);

  const legacyAlias = parseUiSlice(JSON.stringify({
    route: 'canvas',
    tier: 'glyph',
  }));
  assert.equal(legacyAlias.slice.zoomTier, 'overview');

  const invalidTier = parseUiSlice(JSON.stringify({
    route: 'canvas',
    zoomTier: 'detail',
  }));
  assert.equal(invalidTier.slice.zoomTier, 'work');

  const roundTripped = parseUiSlice(serializeUiSlice({
    route: 'canvas',
    selectedId: null,
    selectedIds: [],
    viewport: { x: 0, y: 0, zoom: 0.6 },
    zoomTier: 'overview',
  }));
  assert.equal(roundTripped.slice.zoomTier, 'overview');
});

test('a corrupt camera does not mark the viewport as restored', () => {
  const parsed = parseUiSlice(JSON.stringify({
    route: 'sessions',
    viewport: { x: 0, y: 0, zoom: -1 },
  }));
  assert.equal(parsed.slice.route, 'session');
  assert.equal(parsed.restoredRoute, true);
  assert.deepEqual(parsed.slice.viewport, DEFAULT_VIEWPORT);
  assert.equal(parsed.restoredViewport, false);
});

test('reading session identity survives reload while retired ledger pointers and secrets are dropped', () => {
  const parsed = parseUiSlice(JSON.stringify({
    route: 'sessions',
    reading: {
      hypotheses: { id: 'hyp-1', revision: 1, token: 'bearer-secret' },
      runs: { token: 'opaque-run-id', root: 'root-1' },
      sessions: { id: 'chosen-session' },
      credentials: 'secret',
    },
  }));
  assert.equal(parsed.slice.route, 'session');
  assert.deepEqual(parsed.slice.reading, { session: { id: 'chosen-session' } });
  const saved = serializeUiSlice(parsed.slice);
  assert.equal(saved.includes('bearer-secret'), false);
  assert.equal(saved.includes('credentials'), false);
  assert.equal(saved.includes('hyp-1'), false);
  assert.equal(saved.includes('opaque-run-id'), false);
  assert.deepEqual(parseUiSlice(saved).slice.reading, parsed.slice.reading);
});

test('legacy reading.gwas localStorage entries are ignored safely without persisting retired defaults', () => {
  const parsed = parseUiSlice(JSON.stringify({
    route: 'canvas',
    reading: {
      session: { id: 'sess-1' },
      gwas: { type: 'root_trait', id: 'TRL', condition: 'ln', bin: '100kb' },
    },
  }));
  assert.equal(parsed.slice.reading?.session?.id, 'sess-1');
  assert.equal('gwas' in (parsed.slice.reading ?? {}), false);
  assert.equal(serializeUiSlice(parsed.slice).includes('root_trait'), false);
});
