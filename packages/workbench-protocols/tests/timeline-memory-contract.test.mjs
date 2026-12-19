import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_TIMELINE_CAPTURE_INTERVAL_MS,
  DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD,
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_MAX_FRAME_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO,
  DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH,
  TIMELINE_MEMORY_GET_FRAME_TOOL_NAME,
  TIMELINE_MEMORY_ROUTE_BASE,
  TIMELINE_MEMORY_SAFE_ID_RE,
  TIMELINE_MEMORY_SEARCH_TOOL_NAME,
  TIMELINE_TEXT_SOURCES,
  buildTimelineMemoryReceiptPayload,
  computeByteFingerprintDiff,
  computeLumaGridDifference,
  formatTimelineMemorySnippet,
  isValidTimelineSafeId,
  matchesTimelineAppWhitelist,
  normalizeTimelineAppIdentity,
  normalizeTimelineClearRequest,
  normalizeTimelineQuery,
} from '../src/timeline-memory-contract.mjs';

test('timeline-memory-contract exports frozen ADR-0040 defaults and tool identities', () => {
  assert.equal(TIMELINE_MEMORY_SEARCH_TOOL_NAME, 'timeline_memory_search');
  assert.equal(TIMELINE_MEMORY_GET_FRAME_TOOL_NAME, 'timeline_memory_get_frame');
  assert.equal(TIMELINE_MEMORY_ROUTE_BASE, '/api/timeline-memory');
  assert.equal(DEFAULT_TIMELINE_RETENTION_DAYS, 7);
  assert.equal(DEFAULT_TIMELINE_MAX_BYTES, 2 * 1024 * 1024 * 1024);
  assert.ok(DEFAULT_TIMELINE_CAPTURE_INTERVAL_MS >= 1_000);
  assert.ok(DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD > 0 && DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD < 0.5);
  assert.ok(DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH >= 640 && DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH <= 1280);
  assert.ok(DEFAULT_TIMELINE_MAX_FRAME_BYTES >= 64 * 1024);
  assert.ok(DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO > 0.5 && DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO < 1);
  assert.deepEqual(TIMELINE_TEXT_SOURCES, ['ax', 'uia', 'ocr', 'ax+ocr', 'uia+ocr']);
  assert.equal(Object.isFrozen(TIMELINE_TEXT_SOURCES), true);
  assert.equal(TIMELINE_MEMORY_SAFE_ID_RE instanceof RegExp, true);
  assert.equal(isValidTimelineSafeId('tm_123456_abc'), true);
  assert.equal(isValidTimelineSafeId('../escape'), false);
  assert.equal(isValidTimelineSafeId('kf/bad'), false);
  assert.equal(isValidTimelineSafeId(''), false);
});

test('matchesTimelineAppWhitelist is fail-closed on empty whitelist and matches exact appName or appId case-insensitively', () => {
  const zotero = normalizeTimelineAppIdentity({ appId: 'org.zotero.zotero', appName: 'Zotero' });
  assert.deepEqual(zotero, { appId: 'org.zotero.zotero', appName: 'Zotero' });

  // Empty or malformed whitelist ALWAYS returns false (default empty whitelist => zero capture)
  assert.equal(matchesTimelineAppWhitelist(zotero, []), false);
  assert.equal(matchesTimelineAppWhitelist(zotero, null), false);
  assert.equal(matchesTimelineAppWhitelist(zotero, undefined), false);
  assert.equal(matchesTimelineAppWhitelist(null, ['Zotero']), false);

  // Exact appName match (case-insensitive)
  assert.equal(matchesTimelineAppWhitelist(zotero, ['zotero']), true);
  assert.equal(matchesTimelineAppWhitelist(zotero, ['Preview', 'Zotero']), true);

  // Exact appId / bundle ID match (case-insensitive)
  assert.equal(matchesTimelineAppWhitelist(zotero, ['ORG.ZOTERO.ZOTERO']), true);

  // Substring or unlisted app must NOT match
  assert.equal(matchesTimelineAppWhitelist(zotero, ['Zot']), false);
  assert.equal(matchesTimelineAppWhitelist(zotero, ['Zotero Beta']), false);
  assert.equal(matchesTimelineAppWhitelist(zotero, ['Preview', 'Safari']), false);
});

test('computeLumaGridDifference and computeByteFingerprintDiff score visual frame changes deterministically', () => {
  const dark = new Uint8Array([10, 10, 10, 10, 10, 10, 10, 10]);
  const sameDark = new Uint8Array([10, 10, 10, 10, 10, 10, 10, 10]);
  const minorJitter = new Uint8Array([12, 11, 10, 9, 10, 12, 10, 11]);
  const bright = new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255]);
  const zero = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]);

  assert.equal(computeLumaGridDifference(dark, sameDark), 0);
  assert.equal(computeLumaGridDifference(zero, bright), 1);
  assert.ok(computeLumaGridDifference(dark, minorJitter) < DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD);
  assert.ok(computeLumaGridDifference(dark, bright) > DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD);

  // Missing baseline => treated as full change (1) so first frame is saved
  assert.equal(computeLumaGridDifference(null, dark), 1);
  assert.equal(computeLumaGridDifference(dark, null), 0);

  // Byte fingerprint fallback
  const bufA = new Uint8Array(64).fill(40);
  const bufB = new Uint8Array(64).fill(40);
  const bufC = new Uint8Array(64).fill(220);
  assert.equal(computeByteFingerprintDiff(bufA, bufB), 0);
  assert.ok(computeByteFingerprintDiff(bufA, bufC) > DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD);
  assert.equal(computeByteFingerprintDiff(null, bufA), 1);
});

test('normalizeTimelineQuery and normalizeTimelineClearRequest validate inputs cleanly', () => {
  const q = normalizeTimelineQuery({
    query: '  dose response  ',
    appName: 'Zotero',
    apps: ['Preview', 'Zotero', ''],
    startTime: '2026-12-19T09:00:00Z',
    endTime: '2026-12-19T12:00:00Z',
    limit: 500,
  });
  assert.equal(q.ok, true);
  assert.equal(q.value.query, 'dose response');
  assert.deepEqual(q.value.apps, ['Zotero', 'Preview']);
  assert.equal(q.value.startTimeMs, Date.parse('2026-12-19T09:00:00Z'));
  assert.equal(q.value.endTimeMs, Date.parse('2026-12-19T12:00:00Z'));
  assert.ok(q.value.limit <= 50, 'limit must be bounded');

  const badRange = normalizeTimelineQuery({
    startTime: '2026-12-19T12:00:00Z',
    endTime: '2026-12-19T09:00:00Z',
  });
  assert.equal(badRange.ok, false);

  const badDate = normalizeTimelineQuery({ startTime: 'not-a-timestamp' });
  assert.equal(badDate.ok, false);

  assert.deepEqual(normalizeTimelineClearRequest({ scope: 'all' }), {
    ok: true,
    value: { scope: 'all' },
  });
  assert.deepEqual(normalizeTimelineClearRequest({ scope: 'app', appName: '  Zotero ' }), {
    ok: true,
    value: { scope: 'app', appName: 'Zotero' },
  });
  assert.equal(normalizeTimelineClearRequest({ scope: 'app', appName: '   ' }).ok, false);

  const rangeClear = normalizeTimelineClearRequest({
    scope: 'time-range',
    startTime: '2026-12-19T08:00:00Z',
    endTime: '2026-12-19T10:00:00Z',
  });
  assert.equal(rangeClear.ok, true);
  assert.equal(rangeClear.value.scope, 'time-range');
  assert.equal(rangeClear.value.startTimeMs, Date.parse('2026-12-19T08:00:00Z'));
  assert.equal(rangeClear.value.endTimeMs, Date.parse('2026-12-19T10:00:00Z'));

  assert.equal(normalizeTimelineClearRequest({ scope: 'time-range' }).ok, false);
  assert.equal(normalizeTimelineClearRequest({ scope: 'invalid' }).ok, false);
});

test('formatTimelineMemorySnippet and buildTimelineMemoryReceiptPayload produce bounded receipt-ready payloads', () => {
  const longText = `${'prefix '.repeat(40)}IC50 dose response curve for compound X${' suffix'.repeat(40)}`;
  const snippet = formatTimelineMemorySnippet(longText, 'dose response', 120);
  assert.ok(snippet.length <= 125);
  assert.match(snippet, /dose response/i);

  const payload = buildTimelineMemoryReceiptPayload({
    entries: [
      {
        id: 'tm_1',
        appName: 'Zotero',
        appId: 'org.zotero.zotero',
        windowTitle: 'Paper A',
        capturedAt: '2026-12-19T10:05:00.000Z',
        textSource: 'ax',
        snippet: 'IC50 dose response',
        keyframeId: 'kf_1',
      },
      {
        id: 'tm_2',
        appName: 'Preview',
        appId: 'com.apple.Preview',
        windowTitle: 'Figure 2.pdf',
        capturedAt: '2026-12-19T10:10:00.000Z',
        textSource: 'ocr',
        snippet: 'Figure 2 caption',
      },
    ],
    queryTimeRange: { start: '2026-12-19T10:00:00.000Z', end: '2026-12-19T10:15:00.000Z' },
    totalMatched: 2,
  });

  assert.equal(payload.ok, true);
  assert.deepEqual(payload.apps, ['Zotero', 'Preview']);
  assert.deepEqual(payload.entryIds, ['tm_1', 'tm_2']);
  assert.deepEqual(payload.keyframeIds, ['kf_1']);
  assert.deepEqual(payload.timeRange, {
    start: '2026-12-19T10:00:00.000Z',
    end: '2026-12-19T10:15:00.000Z',
  });
  assert.equal(payload.entries[0].citation, '[TM:tm_1]');
  assert.equal(payload.entries[0].keyframeCitation, '[KF:kf_1]');
  assert.equal(payload.entries[1].keyframeCitation, undefined);
});
