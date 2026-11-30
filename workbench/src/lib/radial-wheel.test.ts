import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildRadialWheelPetals,
  clampRadialWheelCenter,
  commitRadialWheelAction,
  isRadialWheelTriggerEvent,
  openRadialWheelFromPointer,
  pickRadialAction,
  pickRadialActionInRing,
  RADIAL_WHEEL_ACTIONS,
  releaseRadialWheelPointer,
  updateRadialWheelPointer,
  WHEEL_DEADZONE,
  WHEEL_MOVE_THRESHOLD,
  WHEEL_RADIUS,
} from './radial-wheel.ts';

const anchor = { centerX: 500, centerY: 400, startX: 500, startY: 400 };
const bounds = { left: 100, top: 80, width: 1000, height: 800 };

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

test('RADIAL_WHEEL_ACTIONS preserves 3 sectors and unifies root label to 对话节点', () => {
  assert.deepEqual(
    RADIAL_WHEEL_ACTIONS.map(({ id, label, tone, icon }) => ({ id, label, tone, icon })),
    [
      { id: 'root', label: '对话节点', tone: 'research', icon: 'spark' },
      { id: 'note', label: '便签', tone: 'note', icon: 'sticky' },
      { id: 'import', label: '文件或文件夹', tone: 'research', icon: 'paperclip' },
    ],
  );
  assert.equal(WHEEL_RADIUS, 132);
  assert.equal(WHEEL_DEADZONE, 27);
  assert.equal(WHEEL_MOVE_THRESHOLD, 5);
});

test('pickRadialActionInRing enforces 27..132 ring bounds without requiring move threshold from startX/Y', () => {
  const center = { centerX: 500, centerY: 400 };
  assert.equal(pickRadialActionInRing(center, 500, 400 - 26), null);
  assert.equal(pickRadialActionInRing(center, 500, 400 - 27), 'root');
  assert.equal(pickRadialActionInRing(center, 500, 400 - 132), 'root');
  assert.equal(pickRadialActionInRing(center, 500, 400 - 133), null);
  assert.equal(pickRadialActionInRing(center, 500 + 70, 400 + 40), 'note');
  assert.equal(pickRadialActionInRing(center, 500 - 70, 400 + 40), 'import');
});

test('isRadialWheelTriggerEvent accepts right-click and macOS Ctrl+left-click only', () => {
  assert.equal(isRadialWheelTriggerEvent({ button: 2, ctrlKey: false, metaKey: false, altKey: false }), true);
  assert.equal(isRadialWheelTriggerEvent({ button: 0, ctrlKey: true, metaKey: false, altKey: false }), true);
  assert.equal(isRadialWheelTriggerEvent({ button: 0, ctrlKey: false, metaKey: false, altKey: false }), false);
  assert.equal(isRadialWheelTriggerEvent({ button: 0, ctrlKey: true, metaKey: true, altKey: false }), false);
  assert.equal(isRadialWheelTriggerEvent({ button: 0, ctrlKey: true, metaKey: false, altKey: true }), false);
  assert.equal(isRadialWheelTriggerEvent({ button: 1, ctrlKey: false, metaKey: false, altKey: false }), false);
});

test('clampRadialWheelCenter keeps rendered wheel inside canvas bounds near edges and degrades on tiny viewports', () => {
  const topLeft = clampRadialWheelCenter(bounds.left + 12, bounds.top + 10, bounds);
  assert.equal(topLeft.x, WHEEL_RADIUS + 18);
  assert.equal(topLeft.y, WHEEL_RADIUS + 18);
  assert.equal(topLeft.centerX, bounds.left + topLeft.x);
  assert.equal(topLeft.centerY, bounds.top + topLeft.y);

  const bottomRight = clampRadialWheelCenter(bounds.left + 995, bounds.top + 795, bounds);
  assert.equal(bottomRight.x, bounds.width - (WHEEL_RADIUS + 18));
  assert.equal(bottomRight.y, bounds.height - (WHEEL_RADIUS + 18));

  const tiny = clampRadialWheelCenter(120, 90, { left: 100, top: 80, width: 220, height: 200 });
  assert.equal(tiny.x, 110);
  assert.equal(tiny.y, 100);
});

test('Gesture A drag-release triggers action at original flow position and cancels in deadzone or beyond rim', () => {
  const opened = openRadialWheelFromPointer({
    clientX: 500,
    clientY: 400,
    flowX: 320,
    flowY: 210,
    bounds,
    pointerId: 7,
  });
  assert.equal(opened.phase, 'dragging');
  assert.equal(opened.openedBy, 'pointer');
  assert.equal(opened.active, null);
  assert.equal(opened.flowX, 320);
  assert.equal(opened.flowY, 210);

  const draggingRoot = updateRadialWheelPointer(opened, 500, 400 - 80);
  assert.equal(draggingRoot.active, 'root');
  assert.equal(updateRadialWheelPointer(draggingRoot, 500, 400 - 82), draggingRoot);

  const releasedRoot = releaseRadialWheelPointer(draggingRoot, 500, 400 - 80);
  assert.equal(releasedRoot.next, null);
  assert.equal(releasedRoot.action, 'root');
  assert.deepEqual(releasedRoot.position, { x: 320, y: 210 });

  const releasedDeadzone = releaseRadialWheelPointer(opened, 500, 400 - 15);
  assert.equal(releasedDeadzone.next, null);
  assert.equal(releasedDeadzone.action, null);

  const releasedOutside = releaseRadialWheelPointer(opened, 500, 400 - (WHEEL_RADIUS + 20));
  assert.equal(releasedOutside.next, null);
  assert.equal(releasedOutside.action, null);
});

test('Gesture A short click (< 5px) transitions to pinned, hovers without move threshold, and commits at original flow position', () => {
  const opened = openRadialWheelFromPointer({
    clientX: bounds.left + 12,
    clientY: bounds.top + 10,
    flowX: 48,
    flowY: 64,
    bounds,
    pointerId: 3,
  });
  // Clamped visual center differs from startX/startY near top-left edge
  assert.notEqual(opened.centerX, opened.startX);
  assert.notEqual(opened.centerY, opened.startY);

  // Release within < 5px of actual startX/startY pins the wheel instead of cancelling
  const pinnedResult = releaseRadialWheelPointer(opened, opened.startX + 2, opened.startY + 2);
  assert.equal(pinnedResult.action, null);
  assert.ok(pinnedResult.next);
  assert.equal(pinnedResult.next.phase, 'pinned');
  assert.equal(pinnedResult.next.active, null);
  assert.equal(pinnedResult.next.pointerId, null);

  // Hovering inside the clamped ring highlights note sector even without dragging from startX/Y
  const hovered = updateRadialWheelPointer(pinnedResult.next, pinnedResult.next.centerX + 68, pinnedResult.next.centerY + 38);
  assert.equal(hovered.active, 'note');

  // Hovering back into deadzone clears active sector
  const inDeadzone = updateRadialWheelPointer(hovered, hovered.centerX + 5, hovered.centerY + 5);
  assert.equal(inDeadzone.active, null);

  // Committing clicked sector uses the original pointer-down flow coordinates
  const committed = commitRadialWheelAction(hovered, 'note');
  assert.deepEqual(committed, { action: 'note', position: { x: 48, y: 64 } });
});

test('buildRadialWheelPetals produces 3 detached curved-arc petals with breathing gaps and outward radial nudge', () => {
  const petals = buildRadialWheelPetals(154, 154);
  assert.equal(petals.length, 3);
  assert.deepEqual(petals.map((petal) => petal.id), ['root', 'note', 'import']);

  const [root, note, imp] = petals;
  // Breathing gaps exist between consecutive sectors
  assert.ok(note.startDeg > root.endDeg);
  assert.ok(imp.startDeg > note.endDeg);
  assert.ok(root.startDeg + 360 > imp.endDeg);

  // Top petal nudges strictly upward (negative Y), bottom-right down-right, bottom-left down-left
  assert.ok(Math.abs(root.nudgeX) < 0.01 && root.nudgeY < -5);
  assert.ok(note.nudgeX > 4 && note.nudgeY > 2);
  assert.ok(imp.nudgeX < -4 && imp.nudgeY > 2);

  for (const petal of petals) {
    assert.ok(petal.innerRadius > WHEEL_DEADZONE);
    assert.equal(petal.outerRadius, WHEEL_RADIUS);
    assert.match(petal.path, /^M .* A .* L .* A .* Z$/);
  }
});
