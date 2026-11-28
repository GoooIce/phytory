import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickRadialAction, WHEEL_DEADZONE, WHEEL_RADIUS } from './radial-wheel.ts';

const anchor = { centerX: 500, centerY: 400, startX: 500, startY: 400 };

test('pickRadialAction respects move threshold, inner deadzone, and outer rim', () => {
  assert.equal(pickRadialAction(anchor, 502, 401), null);
  assert.equal(pickRadialAction(anchor, 500, 400 - (WHEEL_DEADZONE - 2)), null);
  assert.equal(pickRadialAction(anchor, 500, 400 - (WHEEL_RADIUS + 4)), null);
});

test('pickRadialAction maps top, bottom-right, and bottom-left sectors', () => {
  assert.equal(pickRadialAction(anchor, 500, 400 - 70), 'root');
  assert.equal(pickRadialAction(anchor, 500 + 60, 400 + 35), 'note');
  assert.equal(pickRadialAction(anchor, 500 - 60, 400 + 35), 'import');
});
