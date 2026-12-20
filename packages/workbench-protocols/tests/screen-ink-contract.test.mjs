import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SCREEN_INK_ANNOTATE_TOOL_NAME,
  SCREEN_INK_API_BASE_PATH,
  SCREEN_INK_ATTACHMENT_KIND,
  SCREEN_INK_CLEAR_TOOL_NAME,
  SCREEN_INK_DEFAULT_TTL_MS,
  SCREEN_INK_DRAW_TOOLS,
  SCREEN_INK_MAX_PRIMITIVES,
  SCREEN_INK_MAX_SNAPSHOT_BYTES,
  SCREEN_INK_MAX_TTL_MS,
  SCREEN_INK_MIN_TTL_MS,
  SCREEN_INK_OVERLAY_CHANNELS,
  SCREEN_INK_OVERLAY_URL,
  SCREEN_INK_PRIMITIVE_KINDS,
  SCREEN_INK_SEMANTIC_COLORS,
  SCREEN_INK_THEME_PALETTES,
  buildScreenInkAttachmentFilename,
  buildScreenInkMetadataMarker,
  extractScreenInkMetadataMarkers,
  normalizeScreenInkAnnotationBatch,
  normalizeUserInkStrokes,
  parseScreenInkAttachmentFilename,
  projectPrimitiveToDisplay,
  selectTargetDisplay,
  stripScreenInkMetadataMarkers,
  validateScreenInkShortcut,
} from '../src/screen-ink-contract.mjs';

test('locks Screen Ink protocol constants, isolated overlay channels, and 3-theme semantic palettes', () => {
  assert.equal(SCREEN_INK_API_BASE_PATH, '/thoughtdag/api/screen-ink');
  assert.equal(SCREEN_INK_ANNOTATE_TOOL_NAME, 'screen_ink_annotate');
  assert.equal(SCREEN_INK_CLEAR_TOOL_NAME, 'screen_ink_clear');
  assert.equal(SCREEN_INK_ATTACHMENT_KIND, 'screen-ink-snapshot');
  assert.equal(SCREEN_INK_OVERLAY_URL, 'phytory-app://shell/screen-ink.html');
  assert.deepEqual(SCREEN_INK_PRIMITIVE_KINDS, [
    'highlight_box',
    'circle',
    'arrow',
    'spotlight_dim',
    'short_label',
  ]);
  assert.deepEqual(SCREEN_INK_DRAW_TOOLS, ['pen', 'rect', 'arrow']);
  assert.deepEqual(SCREEN_INK_SEMANTIC_COLORS, ['accent', 'warn', 'danger', 'info', 'ok']);
  assert.equal(SCREEN_INK_DEFAULT_TTL_MS, 15_000);
  assert.equal(SCREEN_INK_MIN_TTL_MS, 1_000);
  assert.equal(SCREEN_INK_MAX_TTL_MS, 120_000);
  assert.equal(SCREEN_INK_MAX_PRIMITIVES, 32);
  assert.equal(SCREEN_INK_MAX_SNAPSHOT_BYTES, 4 * 1024 * 1024);

  // Isolated overlay channels are completely disjoint from main window credential/wizard IPC
  assert.deepEqual(SCREEN_INK_OVERLAY_CHANNELS, {
    STATE_PUSH: 'phytory:screen-ink-overlay:state',
    READY: 'phytory:screen-ink-overlay:ready',
    CANCEL: 'phytory:screen-ink-overlay:cancel',
    SUBMIT: 'phytory:screen-ink-overlay:submit',
  });
  assert.equal(Object.isFrozen(SCREEN_INK_OVERLAY_CHANNELS), true);

  // All 3 workbench themes present with complete semantic colors and zero forbidden purple/neon hex
  for (const theme of ['archival-light', 'precision-dark', 'command-dark']) {
    const palette = SCREEN_INK_THEME_PALETTES[theme];
    assert.ok(palette, `missing theme palette ${theme}`);
    for (const color of SCREEN_INK_SEMANTIC_COLORS) {
      assert.match(palette[color], /^#[0-9a-f]{6}$/i);
    }
    assert.match(palette.toolbarBg, /^rgba?\(|^#[0-9a-f]{6}$/i);
    assert.match(palette.toolbarInk, /^#[0-9a-f]{6}$/i);
  }
});

test('selectTargetDisplay and projectPrimitiveToDisplay handle multi-monitor negative coordinates, DPI scaling, and strict boundary clamping', () => {
  const displays = [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      workArea: { x: 0, y: 38, width: 1512, height: 944 },
      scaleFactor: 2,
      primary: true,
    },
    {
      id: 2,
      bounds: { x: -2560, y: -120, width: 2560, height: 1440 },
      workArea: { x: -2560, y: -120, width: 2560, height: 1400 },
      scaleFactor: 1.5,
      primary: false,
    },
  ];

  // Explicit displayId selection
  const second = selectTargetDisplay(displays, { displayId: '2' });
  assert.equal(second.id, '2');
  assert.equal(second.scaleFactor, 1.5);
  assert.deepEqual(second.bounds, { x: -2560, y: -120, width: 2560, height: 1440 });
  assert.deepEqual(second.backingSize, { width: 3840, height: 2160 });

  // Cursor-based selection on secondary negative-origin display
  const byCursor = selectTargetDisplay(displays, { cursorPoint: { x: -800, y: 200 } });
  assert.equal(byCursor.id, '2');

  // Window-center selection on primary Retina display
  const byWindow = selectTargetDisplay(displays, {
    windowBounds: { x: 100, y: 100, width: 800, height: 600 },
  });
  assert.equal(byWindow.id, '1');
  assert.equal(byWindow.scaleFactor, 2);
  assert.deepEqual(byWindow.backingSize, { width: 3024, height: 1964 });

  // 1. Normalized coordinates relative to windowBounds on negative-origin secondary monitor
  const box = projectPrimitiveToDisplay(
    {
      kind: 'highlight_box',
      x: 0.1,
      y: 0.2,
      width: 0.5,
      height: 0.25,
      color: 'accent',
      label: 'Target toolbar',
    },
    {
      displayBounds: second.bounds,
      scaleFactor: second.scaleFactor,
      coordinateSpace: 'normalized',
      windowBounds: { x: -2060, y: 80, width: 1000, height: 800 },
    },
  );
  // window offset within display 2: (-2060 - -2560 = 500, 80 - -120 = 200)
  // box: x = 500 + 100 = 600, y = 200 + 160 = 360, width = 500, height = 200
  assert.equal(box.kind, 'highlight_box');
  assert.equal(box.x, 600);
  assert.equal(box.y, 360);
  assert.equal(box.width, 500);
  assert.equal(box.height, 200);
  assert.equal(box.color, 'accent');
  assert.equal(box.label, 'Target toolbar');

  // 2. Screen coordinates on secondary display clamped cleanly inside [0..width, 0..height]
  const clampedBox = projectPrimitiveToDisplay(
    {
      kind: 'highlight_box',
      x: -2700, // 140px left of display 2 left edge (-2560)
      y: 1200,  // 1320px below top (-120)
      width: 400,
      height: 500, // overflows bottom (1440)
    },
    {
      displayBounds: second.bounds,
      scaleFactor: second.scaleFactor,
      coordinateSpace: 'screen',
    },
  );
  assert.equal(clampedBox.x, 0);
  assert.equal(clampedBox.y, 1320);
  assert.equal(clampedBox.width, 260);
  assert.equal(clampedBox.height, 120);

  // 3. All remaining 4 primitives: circle, arrow, spotlight_dim, short_label
  const circle = projectPrimitiveToDisplay(
    { kind: 'circle', cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.1, color: 'warn', label: 'Peak A' },
    { displayBounds: byWindow.bounds, scaleFactor: 2, coordinateSpace: 'normalized' },
  );
  assert.equal(circle.kind, 'circle');
  assert.equal(Math.round(circle.cx), 756);
  assert.equal(Math.round(circle.cy), 491);
  assert.equal(Math.round(circle.rx), 151);
  assert.equal(Math.round(circle.ry), 98);

  const arrow = projectPrimitiveToDisplay(
    { kind: 'arrow', fromX: -50, fromY: 10, toX: 2000, toY: 1200, color: 'danger' },
    { displayBounds: byWindow.bounds, scaleFactor: 2, coordinateSpace: 'display' },
  );
  assert.equal(arrow.kind, 'arrow');
  assert.equal(arrow.fromX, 0);
  assert.equal(arrow.fromY, 10);
  assert.equal(arrow.toX, 1512);
  assert.equal(arrow.toY, 982);

  const spotlight = projectPrimitiveToDisplay(
    { kind: 'spotlight_dim', x: 100, y: 120, width: 320, height: 180, opacity: 0.99 },
    { displayBounds: byWindow.bounds, scaleFactor: 2, coordinateSpace: 'display' },
  );
  assert.equal(spotlight.kind, 'spotlight_dim');
  assert.equal(spotlight.opacity <= 0.85, true);

  const label = projectPrimitiveToDisplay(
    { kind: 'short_label', x: 1600, y: -20, text: 'Click Export', color: 'info' },
    { displayBounds: byWindow.bounds, scaleFactor: 2, coordinateSpace: 'display' },
  );
  assert.equal(label.kind, 'short_label');
  assert.equal(label.x, 1512);
  assert.equal(label.y, 0);
  assert.equal(label.text, 'Click Export');
});

test('normalizeScreenInkAnnotationBatch clamps TTL, bounds primitive count, and rejects invalid entries', () => {
  const batch = normalizeScreenInkAnnotationBatch({
    sessionId: 'sess-1',
    turnId: 'turn-7',
    ttlMs: 999_999,
    coordinateSpace: 'normalized',
    primitives: [
      { kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      { kind: 'unknown_kind', x: 0, y: 0 },
      { kind: 'short_label', x: 0.3, y: 0.4, text: '   ' }, // empty label rejected
      { kind: 'short_label', x: 0.3, y: 0.4, text: 'Run script' },
    ],
  }, { now: 1_000 });

  assert.equal(batch.sessionId, 'sess-1');
  assert.equal(batch.turnId, 'turn-7');
  assert.equal(batch.ttlMs, SCREEN_INK_MAX_TTL_MS);
  assert.equal(batch.expiresAt, 1_000 + SCREEN_INK_MAX_TTL_MS);
  assert.equal(batch.primitives.length, 2);
  assert.equal(batch.primitives[0].kind, 'highlight_box');
  assert.equal(batch.primitives[1].kind, 'short_label');
});

test('normalizeUserInkStrokes clamps pen, rect, and arrow strokes to display bounds', () => {
  const strokes = normalizeUserInkStrokes(
    [
      {
        tool: 'pen',
        color: 'danger',
        strokeWidth: 4,
        points: [{ x: -10, y: 20 }, { x: 100, y: 5000 }],
      },
      {
        tool: 'rect',
        color: 'accent',
        x: 50,
        y: 60,
        width: 2000,
        height: 400,
      },
      {
        tool: 'arrow',
        color: 'warn',
        fromX: 10,
        fromY: 20,
        toX: 300,
        toY: 240,
      },
      {
        tool: 'invalid',
        points: [],
      },
    ],
    { width: 1200, height: 800 },
  );

  assert.equal(strokes.length, 3);
  assert.deepEqual(strokes[0].points, [{ x: 0, y: 20 }, { x: 100, y: 800 }]);
  assert.equal(strokes[1].width, 1150);
  assert.equal(strokes[2].toX, 300);
});

test('validateScreenInkShortcut enforces ADR-0031 zero-conflict rules across macOS and Windows', () => {
  assert.deepEqual(validateScreenInkShortcut(null), { valid: true, normalized: null });
  assert.deepEqual(validateScreenInkShortcut(''), { valid: true, normalized: null });

  // Safe custom non-conflicting shortcuts pass
  for (const good of [
    'CommandOrControl+Shift+I',
    'CommandOrControl+Shift+L',
    'CommandOrControl+Alt+I',
    'Alt+Shift+I',
    'Ctrl+Shift+U',
  ]) {
    const res = validateScreenInkShortcut(good);
    assert.equal(res.valid, true, `expected ${good} to be valid, got ${res.reason}`);
    assert.ok(res.normalized);
  }

  // Strictly forbidden: bare Esc, bare single keys, macOS Option/Alt+D, OS/IME switches, ADR-0031 workbench shortcuts
  for (const bad of [
    'Escape',
    'Esc',
    'F',
    'Space',
    'Alt+D',
    'Option+D',
    'Alt+Space',
    'Control+Space',
    'Command+Space',
    'CommandOrControl+N',
    'CommandOrControl+Shift+N',
    'CommandOrControl+I',
    'CommandOrControl+K',
    'CommandOrControl+B',
    'CommandOrControl+1',
    'CommandOrControl+2',
    'CommandOrControl+,',
    'CommandOrControl+Z',
    'CommandOrControl+Shift+Z',
    'CommandOrControl+W',
    'CommandOrControl+Q',
    'CommandOrControl+\\',
    'Cmd+K',
    'Ctrl+B',
  ]) {
    const res = validateScreenInkShortcut(bad);
    assert.equal(res.valid, false, `expected ${bad} to be rejected by ADR-0031 guard`);
    assert.ok(res.reason);
  }
});

test('Screen Ink attachment filenames and metadata markers round-trip cleanly without polluting user prompt text', () => {
  const filename = buildScreenInkAttachmentFilename('ink-2026-abc', 'image/png');
  assert.equal(filename, 'screen-ink-snapshot__ink-2026-abc.png');
  assert.deepEqual(parseScreenInkAttachmentFilename(filename), {
    snapshotId: 'ink-2026-abc',
    ext: 'png',
  });
  assert.equal(parseScreenInkAttachmentFilename('ordinary-plot.png'), null);

  const marker = buildScreenInkMetadataMarker({
    snapshotId: 'ink-2026-abc',
    source: 'user-capture',
    apps: ['Zotero'],
    capturedAt: '2026-12-19T14:30:00.000Z',
    strokeCount: 3,
  });
  const combined = `请解释圈出来的峰值\n${marker}`;
  const extracted = extractScreenInkMetadataMarkers(combined);
  assert.equal(extracted.length, 1);
  assert.deepEqual(extracted[0], {
    snapshotId: 'ink-2026-abc',
    source: 'user-capture',
    apps: ['Zotero'],
    capturedAt: '2026-12-19T14:30:00.000Z',
    strokeCount: 3,
  });
  assert.equal(stripScreenInkMetadataMarkers(combined), '请解释圈出来的峰值');

  // Escapes `-->` inside metadata strings as `--\u003e` so HTML comment cannot be prematurely closed
  const trickyMarker = buildScreenInkMetadataMarker({
    snapshotId: 'ink-escape-1',
    source: 'user-->capture',
    apps: ['App --> Title'],
  });
  assert.equal(trickyMarker.includes('-->'), true);
  assert.equal(trickyMarker.indexOf('-->'), trickyMarker.length - 3, 'only the closing HTML comment delimiter may contain literal -->');
  assert.match(trickyMarker, /--\\u003e/);
  const parsedTricky = extractScreenInkMetadataMarkers(`check\n${trickyMarker}`);
  assert.equal(parsedTricky.length, 1);
  assert.equal(parsedTricky[0].source, 'user-->capture');
  assert.deepEqual(parsedTricky[0].apps, ['App --> Title']);
});
