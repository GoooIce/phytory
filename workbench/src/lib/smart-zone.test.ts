import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionLogDecoder } from './session-turns.ts';
import {
  DEFAULT_MAX_SMART_ZONE,
  PHASE_BOUNDARY_OPTIONS,
  computeSmartZoneStatus,
  estimateSessionTokensFromLog,
  formatTokenCountCompact,
  recommendPhaseBoundaryOption,
  shouldAllowAutoCompact,
} from './smart-zone.ts';

test('computeSmartZoneStatus follows exact 3-tier thresholds (<70% clean, >=70% or >=120k warn, >=150k over)', () => {
  assert.equal(DEFAULT_MAX_SMART_ZONE, 170_000);
  assert.equal(computeSmartZoneStatus(0), 'normal');
  assert.equal(computeSmartZoneStatus(80_000), 'normal');
  assert.equal(computeSmartZoneStatus(118_999), 'normal');

  // 170_000 * 0.7 = 119_000 -> warn
  assert.equal(computeSmartZoneStatus(119_000), 'warn');
  assert.equal(computeSmartZoneStatus(120_000), 'warn');
  assert.equal(computeSmartZoneStatus(149_999), 'warn');

  // >= 150k -> over
  assert.equal(computeSmartZoneStatus(150_000), 'over');
  assert.equal(computeSmartZoneStatus(185_000), 'over');

  // Custom smaller smart zone still triggers >= 70% warn
  assert.equal(computeSmartZoneStatus(70_000, 100_000), 'warn');
  assert.equal(computeSmartZoneStatus(69_000, 100_000), 'normal');
});

test('Phase Boundary options preserve fixed priority order and never permit mid-phase auto-compact', () => {
  assert.deepEqual(
    PHASE_BOUNDARY_OPTIONS.map((opt) => opt.id),
    ['continue', 'fresh', 'handoff', 'subagent', 'compact'],
  );

  // Mid-phase auto-compact is strictly forbidden regardless of token count
  assert.equal(shouldAllowAutoCompact({ phase: 'mid-phase', tokens: 200_000 }), false);
  assert.equal(shouldAllowAutoCompact({ phase: 'boundary', tokens: 200_000 }), false);

  assert.equal(recommendPhaseBoundaryOption(60_000), 'continue');
  assert.equal(recommendPhaseBoundaryOption(125_000), 'fresh');
  assert.equal(recommendPhaseBoundaryOption(158_000), 'handoff');
});

test('estimateSessionTokensFromLog extracts latest usage token total and formats compact labels', () => {
  const log = [
    JSON.stringify({ seq: 1, type: 'assistant/message', data: { usage: { input_tokens: 40_000, output_tokens: 5_000 } } }),
    JSON.stringify({ seq: 2, type: 'assistant/message', data: { usage: { total_tokens: 128_400 } } }),
  ].join('\n');
  assert.equal(estimateSessionTokensFromLog(log), 128_400);
  assert.equal(formatTokenCountCompact(128_400), '128k');
  assert.equal(formatTokenCountCompact(950), '950');

  const decoder = createSessionLogDecoder();
  decoder.appendChunk(log);
  const parsed = decoder.finish();
  assert.equal(parsed.turns.length, 0);
  assert.equal(estimateSessionTokensFromLog(parsed), 128_400);
});
