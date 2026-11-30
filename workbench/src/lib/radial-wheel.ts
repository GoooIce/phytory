export interface RadialWheelAction {
  id: 'root' | 'note' | 'import';
  label: string;
  icon: 'spark' | 'sticky' | 'paperclip';
  tone: 'research' | 'note';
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
  { id: 'import', label: '文件或文件夹', icon: 'paperclip', tone: 'research' },
];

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
  startDeg: number;
  endDeg: number;
  midDeg: number;
  innerRadius: number;
  outerRadius: number;
  path: string;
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

const FULL_TURN = Math.PI * 2;
const LABEL_RADIUS = 84;

const SECTOR_DEGREES: Record<RadialWheelAction['id'], { startDeg: number; endDeg: number; midDeg: number }> = {
  root: { startDeg: -150, endDeg: -30, midDeg: -90 },
  note: { startDeg: -30, endDeg: 90, midDeg: 30 },
  import: { startDeg: 90, endDeg: 210, midDeg: 150 },
};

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

/** Whether a pointerdown event should trigger the blank-pane radial wheel (right-click or macOS Ctrl+left-click). */
export function isRadialWheelTriggerEvent(
  event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): boolean {
  if (event.button === 2) return true;
  return event.button === 0 && event.ctrlKey && !event.metaKey && !event.altKey;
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

/** Build the V2 detached curved-arc petal geometries with breathing gaps and outward radial nudge vectors. */
export function buildRadialWheelPetals(
  cx = WHEEL_SVG_SIZE / 2,
  cy = WHEEL_SVG_SIZE / 2,
): ReadonlyArray<RadialWheelPetalGeometry> {
  return RADIAL_WHEEL_ACTIONS.map((action) => {
    const sector = SECTOR_DEGREES[action.id];
    const startDeg = sector.startDeg + WHEEL_PETAL_GAP_DEG;
    const endDeg = sector.endDeg - WHEEL_PETAL_GAP_DEG;
    const midRad = (sector.midDeg * Math.PI) / 180;
    const [labelX, labelY] = polarPoint(cx, cy, LABEL_RADIUS, sector.midDeg);
    return {
      id: action.id,
      startDeg,
      endDeg,
      midDeg: sector.midDeg,
      innerRadius: WHEEL_PETAL_INNER_RADIUS,
      outerRadius: WHEEL_RADIUS,
      path: annularPetalPath(cx, cy, WHEEL_PETAL_INNER_RADIUS, WHEEL_RADIUS, startDeg, endDeg),
      labelX: Number(labelX.toFixed(2)),
      labelY: Number(labelY.toFixed(2)),
      nudgeX: Number((Math.cos(midRad) * WHEEL_PETAL_NUDGE).toFixed(2)),
      nudgeY: Number((Math.sin(midRad) * WHEEL_PETAL_NUDGE).toFixed(2)),
    };
  });
}
