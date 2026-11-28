export interface RadialWheelAction {
  id: 'root' | 'note' | 'import';
  label: string;
  icon: 'spark' | 'sticky' | 'paperclip';
  tone: 'research' | 'note';
}

export const WHEEL_RADIUS = 132;
export const WHEEL_DEADZONE = 27;
export const WHEEL_MOVE_THRESHOLD = 5;

export const RADIAL_WHEEL_ACTIONS: ReadonlyArray<RadialWheelAction> = [
  { id: 'root', label: '会话节点', icon: 'spark', tone: 'research' },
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

const FULL_TURN = Math.PI * 2;

/** Pick the sector matching pointer coordinates, or null in the deadzone / outside the rim. */
export function pickRadialAction(
  anchor: Pick<RadialWheelAnchor, 'centerX' | 'centerY' | 'startX' | 'startY'>,
  clientX: number,
  clientY: number,
): RadialWheelAction['id'] | null {
  if (Math.hypot(clientX - anchor.startX, clientY - anchor.startY) < WHEEL_MOVE_THRESHOLD) return null;
  const dx = clientX - anchor.centerX;
  const dy = clientY - anchor.centerY;
  const dist = Math.hypot(dx, dy);
  if (dist < WHEEL_DEADZONE || dist > WHEEL_RADIUS) return null;
  const sector = FULL_TURN / RADIAL_WHEEL_ACTIONS.length;
  const normalized = (Math.atan2(dy, dx) + Math.PI / 2 + sector / 2 + FULL_TURN) % FULL_TURN;
  return RADIAL_WHEEL_ACTIONS[Math.floor(normalized / sector) % RADIAL_WHEEL_ACTIONS.length].id;
}
