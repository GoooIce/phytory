import {
  useCallback,
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type Ref,
} from 'react';
import {
  buildRadialWheelPetals,
  getRadialWheelActions,
  resolveRadialWheelKeyDown,
  WHEEL_DEADZONE,
  WHEEL_SVG_SIZE,
  type RadialWheelAction,
  type RadialWheelSession,
} from '../lib/radial-wheel.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import { useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';

export interface RadialWheelProps {
  session: RadialWheelSession;
  onSelect: (action: RadialWheelAction['id']) => void;
  onCancel: () => void;
  onActiveChange?: (action: RadialWheelAction['id'] | null) => void;
  wheelRef?: Ref<HTMLDivElement>;
}

const CENTER = WHEEL_SVG_SIZE / 2;
const PETALS = buildRadialWheelPetals(CENTER, CENTER);

const PETAL_COLORS = {
  idle: { fill: 'var(--color-surface, #ffffff)', stroke: 'var(--color-line, #e4e2da)' },
  research: { fill: 'var(--color-botanical, #1f5e4b)', stroke: 'var(--color-botanical-hover, #17493a)' },
  note: { fill: 'var(--color-status-warn, #9a5b13)', stroke: 'var(--color-status-warn-hover, #78440c)' },
  frame: { fill: 'var(--color-ink-muted, #52525b)', stroke: 'var(--color-ink, #18181b)' },
} as const;

export function RadialWheel({ session, onSelect, onCancel, onActiveChange, wheelRef }: RadialWheelProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).radial;
  const actions = getRadialWheelActions(locale);
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '') || 'rw';
  const idleFilterId = `wb-rw-${safeId}-idle`;
  const activeFilterId = `wb-rw-${safeId}-active`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<RadialWheelAction['id'], HTMLButtonElement | null>>({
    root: null,
    note: null,
    frame: null,
    import: null,
  });
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  const assignWheelRef = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
    if (typeof wheelRef === 'function') {
      wheelRef(node);
    } else if (wheelRef && 'current' in wheelRef) {
      (wheelRef as MutableRefObject<HTMLDivElement | null>).current = node;
    }
  }, [wheelRef]);

  const isPinned = session.phase === 'pinned';
  const activeCue = isPinned ? copy.cuePinned : copy.cueDragging;
  const wasPinnedRef = useRef(false);

  useEffect(() => {
    const justPinned = isPinned && !wasPinnedRef.current;
    wasPinnedRef.current = isPinned;
    if (!justPinned) return;
    if (session.active !== null) {
      itemRefs.current[session.active]?.focus({ preventScroll: true });
    } else {
      containerRef.current?.focus({ preventScroll: true });
    }
  }, [isPinned, session.active]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const result = resolveRadialWheelKeyDown(session, event, {
      isCancelTarget: event.target === cancelRef.current,
    });
    if (result.type === 'ignore') return;
    event.preventDefault();
    event.stopPropagation();
    if (result.type === 'cancel') {
      onCancel();
      return;
    }
    if (result.type === 'select') {
      onSelect(result.action);
      return;
    }
    onActiveChange?.(result.action);
    itemRefs.current[result.action]?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={assignWheelRef}
      className={`wb-radial-wheel${isPinned ? ' is-pinned' : ''}`}
      role="menu"
      aria-label={copy.aria}
      tabIndex={isPinned ? -1 : undefined}
      data-radial-wheel=""
      data-radial-wheel-phase={session.phase}
      data-radial-wheel-opened-by={session.openedBy}
      data-radial-wheel-active={session.active ?? ''}
      style={{ left: session.x, top: session.y, width: WHEEL_SVG_SIZE, height: WHEEL_SVG_SIZE }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={handleKeyDown}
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
          <filter id={activeFilterId} x="-25%" y="-25%" width="150%" height="150%">
            <feDropShadow dx="0" dy="8" stdDeviation="9" floodColor="#18181b" floodOpacity="0.14" />
          </filter>
        </defs>

        {actions.map((action, index) => {
          const petal = PETALS[index];
          const isActive = session.active === action.id;
          const colors = isActive ? PETAL_COLORS[action.tone] : PETAL_COLORS.idle;
          const filterId = isActive ? activeFilterId : idleFilterId;
          const transform = isActive ? `translate(${petal.nudgeX}px, ${petal.nudgeY}px)` : 'translate(0px, 0px)';

          return (
            <g key={action.id} data-radial-sector={action.id}>
              {isPinned ? (
                <path
                  className="wb-radial-hit-path"
                  data-radial-hit-area={action.id}
                  d={petal.hitPath}
                  fill="transparent"
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(action.id);
                  }}
                />
              ) : null}
              <g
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
            </g>
          );
        })}

        <circle
          cx={CENTER}
          cy={CENTER}
          r={WHEEL_DEADZONE}
          fill="var(--color-paper, #faf9f6)"
          fillOpacity={0.94}
          stroke="var(--color-line-strong, #cbc8bc)"
          strokeWidth={1.2}
        />
      </svg>

      {actions.map((action, index) => {
        const petal = PETALS[index];
        const isActive = session.active === action.id;
        const transform = isActive
          ? `translate(calc(-50% + ${petal.nudgeX}px), calc(-50% + ${petal.nudgeY}px))`
          : 'translate(-50%, -50%)';

        return (
          <button
            key={action.id}
            ref={(node) => {
              itemRefs.current[action.id] = node;
            }}
            type="button"
            role="menuitem"
            aria-label={action.label}
            data-radial-action={action.id}
            data-radial-tone={action.tone}
            data-radial-active={isActive ? 'true' : 'false'}
            aria-current={isActive ? 'true' : undefined}
            tabIndex={isPinned ? (isActive || (session.active === null && index === 0) ? 0 : -1) : -1}
            className={`wb-radial-item${isActive ? ' is-active' : ''}${isPinned ? ' is-pinned' : ''}`}
            style={{ left: petal.labelX, top: petal.labelY, transform }}
            onFocus={isPinned ? () => {
              if (session.active !== action.id) onActiveChange?.(action.id);
            } : undefined}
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
        ref={cancelRef}
        type="button"
        className={`wb-radial-cancel${isPinned ? ' is-pinned' : ''}`}
        data-radial-wheel-cancel=""
        aria-label={copy.cancelAria}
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
