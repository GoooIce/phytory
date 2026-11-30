import { useId, type Ref } from 'react';
import {
  buildRadialWheelPetals,
  RADIAL_WHEEL_ACTIONS,
  WHEEL_DEADZONE,
  WHEEL_SVG_SIZE,
  type RadialWheelAction,
  type RadialWheelSession,
} from '../lib/radial-wheel.ts';
import { Icon } from './icons.tsx';

export interface RadialWheelProps {
  session: RadialWheelSession;
  onSelect: (action: RadialWheelAction['id']) => void;
  onCancel: () => void;
  wheelRef?: Ref<HTMLDivElement>;
}

const CENTER = WHEEL_SVG_SIZE / 2;
const PETALS = buildRadialWheelPetals(CENTER, CENTER);

const PETAL_COLORS = {
  idle: { fill: '#FFFFFF', stroke: '#E4E2DA' },
  research: { fill: '#1F5E4B', stroke: '#17493A' },
  note: { fill: '#9A5B13', stroke: '#78440C' },
} as const;

export function RadialWheel({ session, onSelect, onCancel, wheelRef }: RadialWheelProps) {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'rw';
  const idleFilterId = `wb-rw-${safeId}-idle`;
  const researchFilterId = `wb-rw-${safeId}-research`;
  const noteFilterId = `wb-rw-${safeId}-note`;

  const isPinned = session.phase === 'pinned';
  const activeCue = isPinned ? '点击确认' : '松手创建';

  return (
    <div
      ref={wheelRef}
      className={`wb-radial-wheel${isPinned ? ' is-pinned' : ''}`}
      role="menu"
      aria-label="画布新建轮盘"
      data-radial-wheel=""
      data-radial-wheel-phase={session.phase}
      data-radial-wheel-active={session.active ?? ''}
      style={{ left: session.x, top: session.y, width: WHEEL_SVG_SIZE, height: WHEEL_SVG_SIZE }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <svg
        width={WHEEL_SVG_SIZE}
        height={WHEEL_SVG_SIZE}
        viewBox={`0 0 ${WHEEL_SVG_SIZE} ${WHEEL_SVG_SIZE}`}
        className="wb-radial-svg"
        aria-hidden="true"
      >
        <defs>
          <filter id={idleFilterId} x="-25%" y="-25%" width="150%" height="150%">
            <feDropShadow dx="0" dy="5" stdDeviation="7" floodColor="#18181b" floodOpacity="0.08" />
          </filter>
          <filter id={researchFilterId} x="-25%" y="-25%" width="150%" height="150%">
            <feDropShadow dx="0" dy="10" stdDeviation="12" floodColor="#1f5e4b" floodOpacity="0.24" />
          </filter>
          <filter id={noteFilterId} x="-25%" y="-25%" width="150%" height="150%">
            <feDropShadow dx="0" dy="10" stdDeviation="12" floodColor="#9a5b13" floodOpacity="0.24" />
          </filter>
        </defs>

        {RADIAL_WHEEL_ACTIONS.map((action, index) => {
          const petal = PETALS[index];
          const isActive = session.active === action.id;
          const colors = isActive ? PETAL_COLORS[action.tone] : PETAL_COLORS.idle;
          const filterId = !isActive
            ? idleFilterId
            : action.tone === 'note'
              ? noteFilterId
              : researchFilterId;
          const transform = isActive ? `translate(${petal.nudgeX}px, ${petal.nudgeY}px)` : 'translate(0px, 0px)';

          return (
            <g
              key={action.id}
              data-radial-petal={action.id}
              data-radial-tone={action.tone}
              data-radial-active={isActive ? 'true' : 'false'}
              className={`wb-radial-petal${isPinned ? ' is-pinned' : ''}`}
              style={{ transform }}
              filter={`url(#${filterId})`}
            >
              <path
                className="wb-radial-petal-path"
                d={petal.path}
                fill={colors.fill}
                stroke={colors.stroke}
                strokeWidth={1.2}
                strokeLinejoin="round"
                onClick={isPinned ? (event) => {
                  event.stopPropagation();
                  onSelect(action.id);
                } : undefined}
              />
            </g>
          );
        })}

        <circle
          cx={CENTER}
          cy={CENTER}
          r={WHEEL_DEADZONE}
          fill="rgba(250, 249, 246, 0.94)"
          stroke="#CBC8BC"
          strokeWidth={1.2}
        />
      </svg>

      {RADIAL_WHEEL_ACTIONS.map((action, index) => {
        const petal = PETALS[index];
        const isActive = session.active === action.id;
        const transform = isActive
          ? `translate(calc(-50% + ${petal.nudgeX}px), calc(-50% + ${petal.nudgeY}px))`
          : 'translate(-50%, -50%)';

        return (
          <button
            key={action.id}
            type="button"
            role="menuitem"
            data-radial-action={action.id}
            data-radial-tone={action.tone}
            data-radial-active={isActive ? 'true' : 'false'}
            aria-current={isActive ? 'true' : undefined}
            tabIndex={isPinned ? (isActive ? 0 : -1) : -1}
            className={`wb-radial-item${isActive ? ' is-active' : ''}${isPinned ? ' is-pinned' : ''}`}
            style={{ left: petal.labelX, top: petal.labelY, transform }}
            onClick={isPinned ? (event) => {
              event.stopPropagation();
              onSelect(action.id);
            } : undefined}
          >
            <Icon name={action.icon} size={15} className="wb-radial-item-icon" />
            <span className="wb-radial-item-label">{action.label}</span>
            {isActive ? (
              <span className="wb-radial-item-cue" data-radial-cue="">
                {activeCue}
              </span>
            ) : null}
          </button>
        );
      })}

      <button
        type="button"
        className={`wb-radial-cancel${isPinned ? ' is-pinned' : ''}`}
        data-radial-wheel-cancel=""
        aria-label="取消轮盘"
        tabIndex={isPinned ? 0 : -1}
        disabled={!isPinned}
        style={{ left: CENTER, top: CENTER }}
        onClick={isPinned ? (event) => {
          event.stopPropagation();
          onCancel();
        } : undefined}
      >
        <Icon name="close" size={12} />
        <span className="wb-radial-cancel-key">ESC</span>
      </button>
    </div>
  );
}
