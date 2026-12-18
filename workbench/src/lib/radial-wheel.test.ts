import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildRadialWheelPetals,
  canOpenRadialWheel,
  clampRadialWheelCenter,
  commitRadialWheelAction,
  createContextMenuSuppressionGuard,
  dismissRadialWheelSession,
  isRadialWheelCtrlLeftClick,
  isRadialWheelKeyboardTrigger,
  isRadialWheelTriggerEvent,
  openRadialWheelFromKeyboard,
  openRadialWheelFromPointer,
  pickRadialAction,
  pickRadialActionInRing,
  RADIAL_WHEEL_ACTIONS,
  releaseRadialWheelPointer,
  resolveRadialWheelKeyDown,
  stepRadialWheelAction,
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

test('pickRadialAction maps top, right, bottom, and left sectors across 4 symmetric petals', () => {
  assert.equal(pickRadialAction(anchor, 500, 400 - 70), 'root');
  assert.equal(pickRadialAction(anchor, 500 + 70, 400), 'note');
  assert.equal(pickRadialAction(anchor, 500, 400 + 70), 'frame');
  assert.equal(pickRadialAction(anchor, 500 - 70, 400), 'import');
});

test('RADIAL_WHEEL_ACTIONS exposes 4 symmetric sectors with glossary-aligned labels', () => {
  assert.deepEqual(
    RADIAL_WHEEL_ACTIONS.map(({ id, label, tone, icon }) => ({ id, label, tone, icon })),
    [
      { id: 'root', label: '对话节点', tone: 'research', icon: 'spark' },
      { id: 'note', label: '便签', tone: 'note', icon: 'sticky' },
      { id: 'frame', label: '区域框', tone: 'frame', icon: 'frame' },
      { id: 'import', label: '引用资料', tone: 'research', icon: 'paperclip' },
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
  assert.equal(pickRadialActionInRing(center, 500 + 70, 400), 'note');
  assert.equal(pickRadialActionInRing(center, 500, 400 + 70), 'frame');
  assert.equal(pickRadialActionInRing(center, 500 - 70, 400), 'import');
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

  const draggingFrame = updateRadialWheelPointer(opened, 500, 400 + 80);
  assert.equal(draggingFrame.active, 'frame');
  const releasedFrame = releaseRadialWheelPointer(draggingFrame, 500, 400 + 80);
  assert.equal(releasedFrame.next, null);
  assert.equal(releasedFrame.action, 'frame');
  assert.deepEqual(releasedFrame.position, { x: 320, y: 210 });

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

  // Hovering inside the clamped right sector highlights note even without dragging from startX/Y
  const hovered = updateRadialWheelPointer(pinnedResult.next, pinnedResult.next.centerX + 72, pinnedResult.next.centerY);
  assert.equal(hovered.active, 'note');

  // Hovering inside the bottom sector highlights frame
  const hoveredFrame = updateRadialWheelPointer(hovered, hovered.centerX, hovered.centerY + 72);
  assert.equal(hoveredFrame.active, 'frame');

  // Hovering back into deadzone clears active sector
  const inDeadzone = updateRadialWheelPointer(hoveredFrame, hoveredFrame.centerX + 5, hoveredFrame.centerY + 5);
  assert.equal(inDeadzone.active, null);

  // Committing clicked sector uses the original pointer-down flow coordinates
  const committed = commitRadialWheelAction(hovered, 'frame');
  assert.deepEqual(committed, { action: 'frame', position: { x: 48, y: 64 } });
});

test('buildRadialWheelPetals produces 4 symmetric curved-arc petals and contiguous full-sector hit paths matching pickRadialActionInRing', () => {
  const petals = buildRadialWheelPetals(154, 154);
  assert.equal(petals.length, 4);
  assert.deepEqual(petals.map((petal) => petal.id), ['root', 'note', 'frame', 'import']);

  const [root, note, frame, imp] = petals;
  // Breathing gaps exist between consecutive visual petals
  assert.ok(note.startDeg > root.endDeg);
  assert.ok(frame.startDeg > note.endDeg);
  assert.ok(imp.startDeg > frame.endDeg);
  assert.ok(root.startDeg + 360 > imp.endDeg);

  // Underlying sector boundaries partition the full 360° ring into 4 equal 90° quadrants with zero angular gap
  assert.equal(root.sectorStartDeg, -135);
  assert.equal(root.sectorEndDeg, -45);
  assert.equal(note.sectorStartDeg, root.sectorEndDeg);
  assert.equal(note.sectorEndDeg, 45);
  assert.equal(frame.sectorStartDeg, note.sectorEndDeg);
  assert.equal(frame.sectorEndDeg, 135);
  assert.equal(imp.sectorStartDeg, frame.sectorEndDeg);
  assert.equal(imp.sectorEndDeg, 225);
  assert.equal(imp.sectorEndDeg - root.sectorStartDeg, 360);

  // Cardinal nudges: top up, right right, bottom down, left left
  assert.ok(Math.abs(root.nudgeX) < 0.01 && root.nudgeY < -5);
  assert.ok(note.nudgeX > 5 && Math.abs(note.nudgeY) < 0.01);
  assert.ok(Math.abs(frame.nudgeX) < 0.01 && frame.nudgeY > 5);
  assert.ok(imp.nudgeX < -5 && Math.abs(imp.nudgeY) < 0.01);

  // Sample points inside the 27..35px inner band and inter-petal angular gap map to the derived sector
  const center = { centerX: 154, centerY: 154 };
  for (const petal of petals) {
    assert.ok(petal.innerRadius > WHEEL_DEADZONE);
    assert.equal(petal.outerRadius, WHEEL_RADIUS);
    assert.match(petal.path, /^M .* A .* L .* A .* Z$/);
    assert.match(petal.hitPath, new RegExp(`^M .* A ${WHEEL_RADIUS} ${WHEEL_RADIUS} 0 0 1 .* L .* A ${WHEEL_DEADZONE} ${WHEEL_DEADZONE} 0 0 0 .* Z$`));
    assert.notEqual(petal.hitPath, petal.path);

    // Check inner gap band (r = 30, between 27 and 35) and angular gap edge (+1° past sectorStartDeg)
    for (const [radius, deg] of [
      [WHEEL_DEADZONE + 3, petal.midDeg],
      [80, petal.sectorStartDeg + 1],
      [80, petal.sectorEndDeg - 1],
    ]) {
      const rad = (deg * Math.PI) / 180;
      const picked = pickRadialActionInRing(center, center.centerX + Math.cos(rad) * radius, center.centerY + Math.sin(rad) * radius);
      assert.equal(picked, petal.id);
    }
  }
});

test('isRadialWheelKeyboardTrigger accepts ContextMenu and Shift+F10 without extra modifiers', () => {
  assert.equal(isRadialWheelKeyboardTrigger({ key: 'ContextMenu', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }), true);
  assert.equal(isRadialWheelKeyboardTrigger({ key: 'F10', shiftKey: true, ctrlKey: false, metaKey: false, altKey: false }), true);
  assert.equal(isRadialWheelKeyboardTrigger({ key: 'F10', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }), false);
  assert.equal(isRadialWheelKeyboardTrigger({ key: 'F10', shiftKey: true, ctrlKey: true, metaKey: false, altKey: false }), false);
  assert.equal(isRadialWheelKeyboardTrigger({ key: 'F10', shiftKey: true, ctrlKey: false, metaKey: true, altKey: false }), false);
  assert.equal(isRadialWheelKeyboardTrigger({ key: 'F10', shiftKey: true, ctrlKey: false, metaKey: false, altKey: true }), false);
  assert.equal(isRadialWheelKeyboardTrigger({ key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }), false);
});

test('openRadialWheelFromKeyboard opens pinned wheel at canvas center with root active and commits at center flow coordinates', () => {
  const session = openRadialWheelFromKeyboard({
    flowX: 410,
    flowY: 265,
    bounds,
  });
  assert.equal(session.phase, 'pinned');
  assert.equal(session.openedBy, 'keyboard');
  assert.equal(session.active, 'root');
  assert.equal(session.pointerId, null);
  assert.equal(session.x, bounds.width / 2);
  assert.equal(session.y, bounds.height / 2);
  assert.equal(session.centerX, bounds.left + bounds.width / 2);
  assert.equal(session.centerY, bounds.top + bounds.height / 2);
  assert.equal(session.startX, session.centerX);
  assert.equal(session.startY, session.centerY);
  assert.equal(session.flowX, 410);
  assert.equal(session.flowY, 265);

  // Tiny viewport still centers safely
  const tiny = openRadialWheelFromKeyboard({
    flowX: 10,
    flowY: 20,
    bounds: { left: 50, top: 40, width: 200, height: 180 },
  });
  assert.equal(tiny.x, 100);
  assert.equal(tiny.y, 90);
  assert.equal(tiny.active, 'root');

  // Confirming keyboard-selected sector commits at center flow position
  assert.deepEqual(commitRadialWheelAction(session, 'import'), {
    action: 'import',
    position: { x: 410, y: 265 },
  });
});

test('stepRadialWheelAction cycles 4 sectors across arrows, Tab/Shift+Tab, Home, and End', () => {
  // Forward navigation (ArrowRight, ArrowDown, Tab) wraps root -> note -> frame -> import -> root
  assert.equal(stepRadialWheelAction(null, 'ArrowRight'), 'root');
  assert.equal(stepRadialWheelAction(null, 'ArrowDown'), 'root');
  assert.equal(stepRadialWheelAction(null, 'Tab', false), 'root');
  assert.equal(stepRadialWheelAction('root', 'ArrowRight'), 'note');
  assert.equal(stepRadialWheelAction('note', 'ArrowDown'), 'frame');
  assert.equal(stepRadialWheelAction('frame', 'ArrowRight'), 'import');
  assert.equal(stepRadialWheelAction('import', 'Tab', false), 'root');

  // Backward navigation (ArrowLeft, ArrowUp, Shift+Tab) wraps root -> import -> frame -> note -> root
  assert.equal(stepRadialWheelAction(null, 'ArrowLeft'), 'import');
  assert.equal(stepRadialWheelAction(null, 'ArrowUp'), 'import');
  assert.equal(stepRadialWheelAction(null, 'Tab', true), 'import');
  assert.equal(stepRadialWheelAction('root', 'ArrowLeft'), 'import');
  assert.equal(stepRadialWheelAction('import', 'ArrowUp'), 'frame');
  assert.equal(stepRadialWheelAction('frame', 'ArrowLeft'), 'note');
  assert.equal(stepRadialWheelAction('note', 'Tab', true), 'root');

  // Home / End jump directly to first / last sectors
  assert.equal(stepRadialWheelAction('frame', 'Home'), 'root');
  assert.equal(stepRadialWheelAction(null, 'Home'), 'root');
  assert.equal(stepRadialWheelAction('root', 'End'), 'import');
  assert.equal(stepRadialWheelAction(null, 'End'), 'import');

  // Unrelated keys leave active sector unchanged
  assert.equal(stepRadialWheelAction('frame', 'a'), 'frame');
  assert.equal(stepRadialWheelAction(null, 'Escape'), null);
});

test('resolveRadialWheelKeyDown handles navigation, Enter/Space confirmation, cancel button, and Escape', () => {
  const session = openRadialWheelFromKeyboard({ flowX: 330, flowY: 190, bounds });

  // Navigation updates active sector
  assert.deepEqual(resolveRadialWheelKeyDown(session, { key: 'ArrowRight', shiftKey: false }), {
    type: 'focus',
    action: 'note',
  });
  assert.deepEqual(resolveRadialWheelKeyDown(session, { key: 'Tab', shiftKey: true }), {
    type: 'focus',
    action: 'import',
  });
  assert.deepEqual(resolveRadialWheelKeyDown({ ...session, active: 'import' }, { key: 'Home', shiftKey: false }), {
    type: 'focus',
    action: 'root',
  });
  assert.deepEqual(resolveRadialWheelKeyDown(session, { key: 'End', shiftKey: false }), {
    type: 'focus',
    action: 'import',
  });

  // Enter and Space confirm active sector at anchor flow coordinates
  assert.deepEqual(resolveRadialWheelKeyDown({ ...session, active: 'note' }, { key: 'Enter', shiftKey: false }), {
    type: 'select',
    action: 'note',
    position: { x: 330, y: 190 },
  });
  assert.deepEqual(resolveRadialWheelKeyDown({ ...session, active: 'import' }, { key: ' ', shiftKey: false }), {
    type: 'select',
    action: 'import',
    position: { x: 330, y: 190 },
  });

  // Enter/Space on center cancel button cancels instead of selecting active sector
  assert.deepEqual(
    resolveRadialWheelKeyDown({ ...session, active: 'root' }, { key: 'Enter', shiftKey: false }, { isCancelTarget: true }),
    { type: 'cancel' },
  );
  assert.deepEqual(
    resolveRadialWheelKeyDown({ ...session, active: 'root' }, { key: ' ', shiftKey: false }, { isCancelTarget: true }),
    { type: 'cancel' },
  );

  // Enter/Space with no active sector (e.g. pointer pinned before hover/nav) is ignored
  assert.deepEqual(resolveRadialWheelKeyDown({ ...session, active: null }, { key: 'Enter', shiftKey: false }), {
    type: 'ignore',
  });

  // Escape cancels in both pinned and dragging phases
  assert.deepEqual(resolveRadialWheelKeyDown(session, { key: 'Escape', shiftKey: false }), { type: 'cancel' });
  const dragging = openRadialWheelFromPointer({ clientX: 500, clientY: 400, flowX: 100, flowY: 100, bounds });
  assert.deepEqual(resolveRadialWheelKeyDown(dragging, { key: 'Escape', shiftKey: false }), { type: 'cancel' });
  assert.deepEqual(resolveRadialWheelKeyDown(dragging, { key: 'ArrowRight', shiftKey: false }), { type: 'ignore' });
});

test('canOpenRadialWheel blocks readOnly, ungroupedReadOnly, and presentation modes and isRadialWheelCtrlLeftClick isolates macOS Ctrl+left-click', () => {
  assert.equal(canOpenRadialWheel({ readOnly: false, presentation: false }), true);
  assert.equal(canOpenRadialWheel({ readOnly: true, presentation: false }), false);
  assert.equal(canOpenRadialWheel({ readOnly: false, ungroupedReadOnly: true, presentation: false }), false);
  assert.equal(canOpenRadialWheel({ readOnly: false, ungroupedReadOnly: false, presentation: false }), true);
  assert.equal(canOpenRadialWheel({ readOnly: false, presentation: true }), false);
  assert.equal(canOpenRadialWheel({ readOnly: true, presentation: true }), false);

  assert.equal(isRadialWheelCtrlLeftClick({ button: 0, ctrlKey: true, metaKey: false, altKey: false }), true);
  assert.equal(isRadialWheelCtrlLeftClick({ button: 2, ctrlKey: false, metaKey: false, altKey: false }), false);
  assert.equal(isRadialWheelCtrlLeftClick({ button: 0, ctrlKey: false, metaKey: false, altKey: false }), false);
  assert.equal(isRadialWheelCtrlLeftClick({ button: 0, ctrlKey: true, metaKey: true, altKey: false }), false);
  assert.equal(isRadialWheelCtrlLeftClick({ button: 0, ctrlKey: true, metaKey: false, altKey: true }), false);
});

test('Escape dismissal closes session and restores focus to canvas stage without scrolling', () => {
  const focusCalls: Array<{ preventScroll?: boolean } | undefined> = [];
  const stage = {
    focus(options?: { preventScroll?: boolean }) {
      focusCalls.push(options);
    },
  };

  // Keyboard-opened pinned session -> Escape -> dismiss restores focus to stage
  const pinned = openRadialWheelFromKeyboard({ flowX: 330, flowY: 190, bounds });
  const escResult = resolveRadialWheelKeyDown(pinned, { key: 'Escape', shiftKey: false });
  assert.deepEqual(escResult, { type: 'cancel' });
  const dismissedPinned = dismissRadialWheelSession({ session: pinned, restoreFocus: true, focusTarget: stage });
  assert.deepEqual(dismissedPinned, { closed: true, next: null, restoredFocus: true });
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);

  // Pointer dragging session -> Escape -> dismiss restores focus to stage
  const dragging = openRadialWheelFromPointer({ clientX: 500, clientY: 400, flowX: 120, flowY: 160, bounds });
  const dismissedDragging = dismissRadialWheelSession({ session: dragging, restoreFocus: true, focusTarget: stage });
  assert.deepEqual(dismissedDragging, { closed: true, next: null, restoredFocus: true });
  assert.equal(focusCalls.length, 2);

  // Outside pointer dismissal does not steal focus back to stage
  const dismissedOutside = dismissRadialWheelSession({ session: pinned, restoreFocus: false, focusTarget: stage });
  assert.deepEqual(dismissedOutside, { closed: true, next: null, restoredFocus: false });
  assert.equal(focusCalls.length, 2);

  // Dismissing when no session is open is a no-op
  const dismissedNone = dismissRadialWheelSession({ session: null, restoreFocus: true, focusTarget: stage });
  assert.deepEqual(dismissedNone, { closed: false, next: null, restoredFocus: false });
  assert.equal(focusCalls.length, 2);
});

test('createContextMenuSuppressionGuard absorbs one trailing post-drag contextmenu and clears on timeout or fresh pointerdown', () => {
  let nextId = 1;
  const scheduled = new Map<number, () => void>();
  const cancelled: number[] = [];
  const guard = createContextMenuSuppressionGuard(
    (callback) => {
      const id = nextId++;
      scheduled.set(id, callback);
      return id;
    },
    (id) => {
      cancelled.push(id);
      scheduled.delete(id);
    },
    300,
  );

  // Unarmed by default
  assert.equal(guard.isArmed(), false);
  assert.equal(guard.consume(), false);

  // Arm on drag release -> absorbs the trailing contextmenu once and cancels timer
  guard.arm();
  assert.equal(guard.isArmed(), true);
  assert.equal(scheduled.size, 1);
  assert.equal(guard.consume(), true);
  assert.equal(guard.isArmed(), false);
  assert.equal(scheduled.size, 0);
  assert.equal(guard.consume(), false);

  // Re-arming replaces existing timer; timer expiration disarms guard automatically
  guard.arm();
  const firstTimer = [...scheduled.keys()][0];
  guard.arm();
  assert.ok(cancelled.includes(firstTimer));
  assert.equal(scheduled.size, 1);
  const [secondTimer, expire] = [...scheduled.entries()][0];
  expire();
  assert.equal(guard.isArmed(), false);
  assert.equal(guard.consume(), false);
  assert.ok(secondTimer > firstTimer);

  // Fresh pointerdown calls clear() so an immediate intentional right-click is not swallowed
  guard.arm();
  assert.equal(guard.isArmed(), true);
  guard.clear();
  assert.equal(guard.isArmed(), false);
  assert.equal(guard.consume(), false);
});
