import { isRecordPresentationActive } from './canvas-graph-transaction.ts';

export interface RadialWheelAction {
  id: 'root' | 'note' | 'frame' | 'import';
  label: string;
  icon: 'spark' | 'sticky' | 'frame' | 'paperclip';
  tone: 'research' | 'note' | 'frame';
}

export const WHEEL_RADIUS = 132;
export const WHEEL_DEADZONE = 27;
export const WHEEL_MOVE_THRESHOLD = 5;
export const WHEEL_EDGE_PADDING = 18;
export const WHEEL_PETAL_GAP_DEG = 4.5;
export const WHEEL_PETAL_INNER_RADIUS = WHEEL_DEADZONE + 8;
export const WHEEL_PETAL_NUDGE = 6;
export const WHEEL_SVG_SIZE = 308;

export const RADIAL_WHEEL_ACTIONS: ReadonlyArray<RadialWheelAction> = [
  { id: 'root', label: '对话节点', icon: 'spark', tone: 'research' },
  { id: 'note', label: '便签', icon: 'sticky', tone: 'note' },
  { id: 'frame', label: '区域框', icon: 'frame', tone: 'frame' },
  { id: 'import', label: '引用资料', icon: 'paperclip', tone: 'research' },
];

export const RADIAL_WHEEL_ACTIONS_EN: ReadonlyArray<RadialWheelAction> = [
  { id: 'root', label: 'Thought', icon: 'spark', tone: 'research' },
  { id: 'note', label: 'Note', icon: 'sticky', tone: 'note' },
  { id: 'frame', label: 'Frame', icon: 'frame', tone: 'frame' },
  { id: 'import', label: 'Sources', icon: 'paperclip', tone: 'research' },
];

export function getRadialWheelActions(locale: 'zh' | 'en' = 'zh'): ReadonlyArray<RadialWheelAction> {
  return locale === 'en' ? RADIAL_WHEEL_ACTIONS_EN : RADIAL_WHEEL_ACTIONS;
}

export interface RadialWheelAnchor {
  x: number;
  y: number;
  centerX: number;
  centerY: number;
  startX: number;
  startY: number;
  flowX: number;
  flowY: number;
  pointerId: number | null;
}

export interface RadialWheelState extends RadialWheelAnchor {
  active: RadialWheelAction['id'] | null;
}

export type RadialWheelPhase = 'dragging' | 'pinned';

export interface RadialWheelSession extends RadialWheelState {
  phase: RadialWheelPhase;
  openedBy: 'pointer' | 'keyboard';
}

export interface RadialWheelContainerBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RadialWheelPetalGeometry {
  id: RadialWheelAction['id'];
  sectorStartDeg: number;
  sectorEndDeg: number;
  startDeg: number;
  endDeg: number;
  midDeg: number;
  innerRadius: number;
  outerRadius: number;
  path: string;
  hitPath: string;
  labelX: number;
  labelY: number;
  nudgeX: number;
  nudgeY: number;
}

export interface RadialWheelReleaseResult {
  next: RadialWheelSession | null;
  action: RadialWheelAction['id'] | null;
  position?: { x: number; y: number };
}

export type RadialWheelKeyResult =
  | { type: 'ignore' }
  | { type: 'cancel' }
  | { type: 'focus'; action: RadialWheelAction['id'] }
  | { type: 'select'; action: RadialWheelAction['id']; position: { x: number; y: number } };

const FULL_TURN = Math.PI * 2;
const TOP_SECTOR_MID_DEG = -90;
const LABEL_RADIUS = 84;

function sectorBoundsDeg(index: number, count: number): { sectorStartDeg: number; sectorEndDeg: number; midDeg: number } {
  const sectorDeg = 360 / count;
  const midDeg = TOP_SECTOR_MID_DEG + index * sectorDeg;
  return {
    sectorStartDeg: midDeg - sectorDeg / 2,
    sectorEndDeg: midDeg + sectorDeg / 2,
    midDeg,
  };
}

/** Pick the sector matching pointer coordinates within the valid ring, ignoring move threshold. */
export function pickRadialActionInRing(
  anchor: Pick<RadialWheelAnchor, 'centerX' | 'centerY'>,
  clientX: number,
  clientY: number,
): RadialWheelAction['id'] | null {
  const dx = clientX - anchor.centerX;
  const dy = clientY - anchor.centerY;
  const dist = Math.hypot(dx, dy);
  if (dist < WHEEL_DEADZONE || dist > WHEEL_RADIUS) return null;
  const sector = FULL_TURN / RADIAL_WHEEL_ACTIONS.length;
  const normalized = (Math.atan2(dy, dx) + Math.PI / 2 + sector / 2 + FULL_TURN) % FULL_TURN;
  return RADIAL_WHEEL_ACTIONS[Math.floor(normalized / sector) % RADIAL_WHEEL_ACTIONS.length].id;
}

/** Pick the sector matching pointer coordinates, or null in the deadzone / outside the rim. */
export function pickRadialAction(
  anchor: Pick<RadialWheelAnchor, 'centerX' | 'centerY' | 'startX' | 'startY'>,
  clientX: number,
  clientY: number,
): RadialWheelAction['id'] | null {
  if (Math.hypot(clientX - anchor.startX, clientY - anchor.startY) < WHEEL_MOVE_THRESHOLD) return null;
  return pickRadialActionInRing(anchor, clientX, clientY);
}

export interface FocusableSurface {
  focus: (options?: { preventScroll?: boolean }) => void;
}

export interface ContextMenuSuppressionGuard {
  arm: () => void;
  consume: () => boolean;
  clear: () => void;
  isArmed: () => boolean;
}

/** Whether the canvas mode allows opening or executing the blank-pane radial wheel. */
export function canOpenRadialWheel(mode: {
  readOnly: boolean;
  recordPresentation?: boolean;
  /** @deprecated Use `recordPresentation` (Q17=A). */
  presentation?: boolean;
  switchingProject?: boolean;
  projectRecovery?: 'missing' | 'unreadable' | null;
  tutorialActive?: boolean;
}): boolean {
  return !mode.readOnly
    && !isRecordPresentationActive(mode)
    && !mode.switchingProject
    && (mode.projectRecovery ?? null) === null
    && !mode.tutorialActive;
}

/** Whether a pointer/mouse event is a macOS Ctrl+left-click trigger without extra modifiers. */
export function isRadialWheelCtrlLeftClick(
  event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): boolean {
  return event.button === 0 && event.ctrlKey && !event.metaKey && !event.altKey;
}

/** Whether a pointerdown event should trigger the blank-pane radial wheel (right-click or macOS Ctrl+left-click). */
export function isRadialWheelTriggerEvent(
  event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): boolean {
  return event.button === 2 || isRadialWheelCtrlLeftClick(event);
}

/** Close an active radial wheel session and optionally restore keyboard focus to the canvas stage. */
export function dismissRadialWheelSession(params: {
  session: RadialWheelSession | null;
  restoreFocus?: boolean;
  focusTarget?: FocusableSurface | null;
}): { closed: boolean; next: null; restoredFocus: boolean } {
  if (params.session === null) {
    return { closed: false, next: null, restoredFocus: false };
  }
  const restoredFocus = Boolean(params.restoreFocus && params.focusTarget);
  if (restoredFocus) {
    params.focusTarget?.focus({ preventScroll: true });
  }
  return { closed: true, next: null, restoredFocus };
}

/** Short-lived guard that absorbs a single trailing contextmenu event after a blank-pane radial drag release. */
export function createContextMenuSuppressionGuard<TTimer>(
  schedule: (callback: () => void, delayMs: number) => TTimer,
  cancel: (timerId: TTimer) => void,
  delayMs = 300,
): ContextMenuSuppressionGuard {
  let armed = false;
  let timerId: TTimer | null = null;

  const clearTimer = () => {
    if (timerId !== null) {
      cancel(timerId);
      timerId = null;
    }
  };

  return {
    arm() {
      armed = true;
      clearTimer();
      timerId = schedule(() => {
        armed = false;
        timerId = null;
      }, delayMs);
    },
    consume() {
      if (!armed) return false;
      armed = false;
      clearTimer();
      return true;
    },
    clear() {
      armed = false;
      clearTimer();
    },
    isArmed() {
      return armed;
    },
  };
}

/** Whether a canvas-stage keydown event should open the radial wheel via keyboard (ContextMenu or Shift+F10). */
export function isRadialWheelKeyboardTrigger(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

/** Clamp the rendered wheel center within container bounds while preserving client-space center coordinates. */
export function clampRadialWheelCenter(
  clientX: number,
  clientY: number,
  bounds: RadialWheelContainerBounds,
  padding = WHEEL_RADIUS + WHEEL_EDGE_PADDING,
): { x: number; y: number; centerX: number; centerY: number } {
  const localX = clientX - bounds.left;
  const localY = clientY - bounds.top;
  const x = bounds.width <= padding * 2
    ? bounds.width / 2
    : Math.max(padding, Math.min(localX, bounds.width - padding));
  const y = bounds.height <= padding * 2
    ? bounds.height / 2
    : Math.max(padding, Math.min(localY, bounds.height - padding));
  return {
    x,
    y,
    centerX: bounds.left + x,
    centerY: bounds.top + y,
  };
}

/** Start a Gesture A radial wheel session immediately in dragging phase from a blank-pane pointerdown. */
export function openRadialWheelFromPointer(params: {
  clientX: number;
  clientY: number;
  flowX: number;
  flowY: number;
  bounds: RadialWheelContainerBounds;
  pointerId?: number | null;
}): RadialWheelSession {
  const clamped = clampRadialWheelCenter(params.clientX, params.clientY, params.bounds);
  return {
    ...clamped,
    startX: params.clientX,
    startY: params.clientY,
    flowX: params.flowX,
    flowY: params.flowY,
    pointerId: params.pointerId ?? null,
    active: null,
    phase: 'dragging',
    openedBy: 'pointer',
  };
}

/** Start a pinned radial wheel session at the canvas center from keyboard (ContextMenu / Shift+F10). */
export function openRadialWheelFromKeyboard(params: {
  flowX: number;
  flowY: number;
  bounds: RadialWheelContainerBounds;
}): RadialWheelSession {
  const centerClientX = params.bounds.left + params.bounds.width / 2;
  const centerClientY = params.bounds.top + params.bounds.height / 2;
  const clamped = clampRadialWheelCenter(centerClientX, centerClientY, params.bounds);
  return {
    ...clamped,
    startX: clamped.centerX,
    startY: clamped.centerY,
    flowX: params.flowX,
    flowY: params.flowY,
    pointerId: null,
    active: RADIAL_WHEEL_ACTIONS[0].id,
    phase: 'pinned',
    openedBy: 'keyboard',
  };
}

/** Step the active sector from keyboard navigation keys (arrows, Tab/Shift+Tab, Home, End). */
export function stepRadialWheelAction(
  active: RadialWheelAction['id'] | null,
  key: string,
  shiftKey = false,
): RadialWheelAction['id'] | null {
  const count = RADIAL_WHEEL_ACTIONS.length;
  if (key === 'Home') return RADIAL_WHEEL_ACTIONS[0].id;
  if (key === 'End') return RADIAL_WHEEL_ACTIONS[count - 1].id;

  const isForward = key === 'ArrowRight' || key === 'ArrowDown' || (key === 'Tab' && !shiftKey);
  const isBackward = key === 'ArrowLeft' || key === 'ArrowUp' || (key === 'Tab' && shiftKey);
  if (!isForward && !isBackward) return active;

  const currentIndex = active === null
    ? -1
    : RADIAL_WHEEL_ACTIONS.findIndex((item) => item.id === active);
  if (isForward) {
    return RADIAL_WHEEL_ACTIONS[(currentIndex + 1 + count) % count].id;
  }
  const prevIndex = currentIndex <= 0 ? count - 1 : currentIndex - 1;
  return RADIAL_WHEEL_ACTIONS[prevIndex].id;
}

const RADIAL_WHEEL_NAV_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Tab',
  'Home',
  'End',
]);

/** Resolve a keydown event while a radial wheel session is open. */
export function resolveRadialWheelKeyDown(
  session: RadialWheelSession,
  event: Pick<KeyboardEvent, 'key' | 'shiftKey'>,
  options?: { isCancelTarget?: boolean },
): RadialWheelKeyResult {
  if (event.key === 'Escape') {
    return { type: 'cancel' };
  }
  if (session.phase !== 'pinned') {
    return { type: 'ignore' };
  }
  if (RADIAL_WHEEL_NAV_KEYS.has(event.key)) {
    const next = stepRadialWheelAction(session.active, event.key, event.shiftKey);
    return next === null ? { type: 'ignore' } : { type: 'focus', action: next };
  }
  if (event.key === 'Enter' || event.key === ' ') {
    if (options?.isCancelTarget) return { type: 'cancel' };
    if (session.active === null) return { type: 'ignore' };
    const committed = commitRadialWheelAction(session, session.active);
    return { type: 'select', action: committed.action, position: committed.position };
  }
  return { type: 'ignore' };
}

/** Update the active sector from pointer movement in either dragging or pinned phase. */
export function updateRadialWheelPointer(
  session: RadialWheelSession,
  clientX: number,
  clientY: number,
): RadialWheelSession {
  const nextActive = session.phase === 'pinned'
    ? pickRadialActionInRing(session, clientX, clientY)
    : pickRadialAction(session, clientX, clientY);
  if (nextActive === session.active) return session;
  return { ...session, active: nextActive };
}

/** Resolve pointerup during Gesture A dragging: short click pins, valid ring triggers, deadzone/outside cancels. */
export function releaseRadialWheelPointer(
  session: RadialWheelSession,
  clientX: number,
  clientY: number,
): RadialWheelReleaseResult {
  if (session.phase !== 'dragging') {
    return { next: session, action: null };
  }
  const moveDist = Math.hypot(clientX - session.startX, clientY - session.startY);
  if (moveDist < WHEEL_MOVE_THRESHOLD) {
    return {
      next: { ...session, phase: 'pinned', active: null, pointerId: null },
      action: null,
    };
  }
  const picked = pickRadialAction(session, clientX, clientY);
  if (picked !== null) {
    return {
      next: null,
      action: picked,
      position: { x: session.flowX, y: session.flowY },
    };
  }
  return { next: null, action: null };
}

/** Commit an explicit action selection (e.g. clicking a petal in pinned mode) at the original flow position. */
export function commitRadialWheelAction(
  session: Pick<RadialWheelAnchor, 'flowX' | 'flowY'>,
  action: RadialWheelAction['id'],
): { action: RadialWheelAction['id']; position: { x: number; y: number } } {
  return { action, position: { x: session.flowX, y: session.flowY } };
}

function polarPoint(cx: number, cy: number, radius: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [cx + radius * Math.cos(rad), cy + radius * Math.sin(rad)];
}

function annularPetalPath(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startDeg: number,
  endDeg: number,
): string {
  const [ox1, oy1] = polarPoint(cx, cy, outerRadius, startDeg);
  const [ox2, oy2] = polarPoint(cx, cy, outerRadius, endDeg);
  const [ix2, iy2] = polarPoint(cx, cy, innerRadius, endDeg);
  const [ix1, iy1] = polarPoint(cx, cy, innerRadius, startDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return [
    `M ${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${ox2.toFixed(2)} ${oy2.toFixed(2)}`,
    `L ${ix2.toFixed(2)} ${iy2.toFixed(2)}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/** Build the V2 detached curved-arc petal geometries and full-sector hit paths derived from RADIAL_WHEEL_ACTIONS. */
export function buildRadialWheelPetals(
  cx = WHEEL_SVG_SIZE / 2,
  cy = WHEEL_SVG_SIZE / 2,
): ReadonlyArray<RadialWheelPetalGeometry> {
  const count = RADIAL_WHEEL_ACTIONS.length;
  return RADIAL_WHEEL_ACTIONS.map((action, index) => {
    const { sectorStartDeg, sectorEndDeg, midDeg } = sectorBoundsDeg(index, count);
    const startDeg = sectorStartDeg + WHEEL_PETAL_GAP_DEG;
    const endDeg = sectorEndDeg - WHEEL_PETAL_GAP_DEG;
    const midRad = (midDeg * Math.PI) / 180;
    const [labelX, labelY] = polarPoint(cx, cy, LABEL_RADIUS, midDeg);
    return {
      id: action.id,
      sectorStartDeg,
      sectorEndDeg,
      startDeg,
      endDeg,
      midDeg,
      innerRadius: WHEEL_PETAL_INNER_RADIUS,
      outerRadius: WHEEL_RADIUS,
      path: annularPetalPath(cx, cy, WHEEL_PETAL_INNER_RADIUS, WHEEL_RADIUS, startDeg, endDeg),
      hitPath: annularPetalPath(cx, cy, WHEEL_DEADZONE, WHEEL_RADIUS, sectorStartDeg, sectorEndDeg),
      labelX: Number(labelX.toFixed(2)),
      labelY: Number(labelY.toFixed(2)),
      nudgeX: Number((Math.cos(midRad) * WHEEL_PETAL_NUDGE).toFixed(2)),
      nudgeY: Number((Math.sin(midRad) * WHEEL_PETAL_NUDGE).toFixed(2)),
    };
  });
}
