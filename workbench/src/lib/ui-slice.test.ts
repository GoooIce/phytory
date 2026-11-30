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
    route: 'evidence',
    selectedId: 'node-2',
    selectedIds: ['node-1', 'node-2'],
    viewport: { x: -120, y: 34, zoom: 0.75 },
  });
  const parsed = parseUiSlice(raw);
  assert.deepEqual(parsed.slice, {
    route: 'evidence',
    selectedId: 'node-2',
    selectedIds: ['node-2', 'node-1'],
    viewport: { x: -120, y: 34, zoom: 0.75 },
  });
  assert.equal(parsed.restoredRoute, true);
  assert.equal(parsed.restoredSelection, true);
  assert.equal(parsed.restoredViewport, true);
});

test('retained internal routes restore their saved navigation', () => {
  for (const route of ['canvas', 'evidence', 'sessions', 'aux', 'hypotheses']) {
    const parsed = parseUiSlice(JSON.stringify({ route }));
    assert.equal(parsed.slice.route, route);
    assert.equal(parsed.restoredRoute, true);
  }
});

test('retired routes fall back to canvas without losing selection or viewport', () => {
  for (const route of ['research', 'runs', 'gwas', 'review', 'governance', 'recall']) {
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
    route: 'evidence',
    viewport: { x: 0, y: 0, zoom: -1 },
  }));
  assert.equal(parsed.slice.route, 'evidence');
  assert.deepEqual(parsed.slice.viewport, DEFAULT_VIEWPORT);
  assert.equal(parsed.restoredViewport, false);
});

test('reading identity and filters survive reload without persisting payloads or secrets', () => {
  const parsed = parseUiSlice(JSON.stringify({
    route: 'hypotheses',
    reading: {
      hypotheses: { id: 'hyp-1', revision: 1, condition: 'ln', dataset: 'ds-old', statuses: ['supported'], scope: 'all', offset: 50, pair: 'gene:g|metabolite:m', sort: 'floor_desc', evidence: { secret: 'payload' }, token: 'bearer-secret' },
      runs: { token: 'opaque-run-id', root: 'root-1' },
      sessions: { id: 'chosen-session' },
      credentials: 'secret',
    },
  }));
  assert.equal(parsed.slice.reading?.hypotheses?.id, 'hyp-1');
  assert.equal(parsed.slice.reading?.hypotheses?.revision, 1);
  assert.equal(parsed.slice.reading?.hypotheses?.offset, 50);
  assert.equal(parsed.slice.reading?.runs?.locator, 'opaque-run-id');
  const saved = serializeUiSlice(parsed.slice);
  assert.equal(saved.includes('bearer-secret'), false);
  assert.equal(saved.includes('credentials'), false);
  assert.equal(saved.includes('payload'), false);
  assert.deepEqual(parseUiSlice(saved).slice.reading, parsed.slice.reading);
});

test('legacy reading.gwas localStorage entries are ignored safely without persisting retired defaults', () => {
  const parsed = parseUiSlice(JSON.stringify({
    route: 'canvas',
    reading: {
      sessions: { id: 'sess-1' },
      gwas: { type: 'root_trait', id: 'TRL', condition: 'ln', bin: '100kb' },
    },
  }));
  assert.equal(parsed.slice.reading?.sessions?.id, 'sess-1');
  assert.equal('gwas' in (parsed.slice.reading ?? {}), false);
  assert.equal(serializeUiSlice(parsed.slice).includes('root_trait'), false);
});


test('legacy run tokens migrate to public locators and URL/path/auth fields never enter the reading slice', () => {
  const parsed = parseUiSlice(JSON.stringify({ version: 3, route: 'runs', reading: {
    runs: { token: '0123456789abcdef01234567', root: 'root-two', run_id: 'display-name', authorization: 'bearer-secret' },
  } }));
  assert.deepEqual(parsed.slice.reading?.runs, { locator: '0123456789abcdef01234567', root: 'root-two' });
  const saved = serializeUiSlice(parsed.slice);
  assert.doesNotMatch(saved, /"token"|authorization|bearer-secret|display-name/);
  assert.deepEqual(parseUiSlice(saved).slice.reading, parsed.slice.reading);
  for (const locator of ['/private/runs/run-a', 'https://host/?token=secret', '?token=secret', 'token=secret', '..%2Fprivate']) {
    const invalid = parseUiSlice(JSON.stringify({ route: 'runs', reading: { runs: { locator, root: '/private/runs' } } }));
    assert.deepEqual(invalid.slice.reading?.runs, { locator: null, root: '' });
  }
});

test('an added root retains the host public added:N identity across reload', () => {
  const parsed = parseUiSlice(JSON.stringify({ route: 'runs', reading: { runs: {
    locator: 'public-run-locator', root: 'added:2',
  } } }));
  assert.deepEqual(parsed.slice.reading?.runs, { locator: 'public-run-locator', root: 'added:2' });
  assert.deepEqual(parseUiSlice(serializeUiSlice(parsed.slice)).slice.reading?.runs, {
    locator: 'public-run-locator', root: 'added:2',
  });
});

test('an explicitly unrecorded revision survives serialization separately from an unresolved current request', () => {
  const parsed = parseUiSlice(JSON.stringify({ route: 'hypotheses', reading: { hypotheses: {
    id: 'hyp-missing-revision', revision: null, revisionUnrecorded: true,
  } } }));
  assert.equal(parsed.slice.reading?.hypotheses?.revisionUnrecorded, true);
  assert.equal(parseUiSlice(serializeUiSlice(parsed.slice)).slice.reading?.hypotheses?.revisionUnrecorded, true);
  const legacy = parseUiSlice(JSON.stringify({ reading: { hypotheses: { id: 'hyp-current', revision: null } } }));
  assert.equal(legacy.slice.reading?.hypotheses?.revisionUnrecorded, undefined);
});
