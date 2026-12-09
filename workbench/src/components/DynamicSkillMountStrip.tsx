import {
  type CSSProperties,
  useEffect,
  useRef,
  useState,
} from 'react';
import type {
  DomainModeTurnMountState,
  DynamicSkillMountRecord,
  MountPhase,
  RouteKind,
} from '../lib/domain-mode-mounting.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';

export interface DynamicSkillMountStripProps {
  state: DomainModeTurnMountState | DynamicSkillMountRecord | null | undefined;
  surface: 'canvas' | 'session';
  locale?: WorkbenchLocale;
  initialExpandedSkillId?: string | null;
}

function triggerSourceLabel(routeKind: RouteKind, locale: WorkbenchLocale): string {
  const isEn = locale === 'en';
  if (routeKind === 'explicit_slash') {
    return isEn ? 'Explicit / command' : '显式 / 指令直达';
  }
  if (routeKind === 'quick_task_narrow') {
    return isEn ? 'Auto-matched domain skill' : '按需自动匹配对应专业技能';
  }
  return isEn ? 'Per-turn auto match' : '本轮自动匹配';
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Lab-restraint three-state dynamic skill mounting strip shared by Canvas 408px
 * Thought Nodes and Session assistant replies (ADR-0018 / ADR-0019, Ticket #165).
 *
 * - `idle` / `skipped`: 0ms silent no-op (renders null).
 * - `deciding`: compact non-blocking shimmer bar (static under reduced motion).
 * - `mounted`: stacked single-line micro-header + full-width wrapping pills with
 *   clean truncation (`min-w-0 max-w-full truncate`) and inline read-only summary card.
 * - `none` / `fail_open`: smooth collapse to 0px + `hidden` attribute removal from
 *   accessibility tree (instant under reduced motion).
 */
export function DynamicSkillMountStrip({
  state,
  surface,
  locale = 'zh',
  initialExpandedSkillId = null,
}: DynamicSkillMountStripProps) {
  const isEn = locale === 'en';
  const phase: MountPhase = state?.phase ?? 'idle';
  const prevPhaseRef = useRef<MountPhase>(phase);
  const collapseShellRef = useRef<HTMLDivElement>(null);

  const [expandedSkillId, setExpandedSkillId] = useState<string | null>(initialExpandedSkillId);
  const [collapsingFromDeciding, setCollapsingFromDeciding] = useState(false);
  const [collapseHidden, setCollapseHidden] = useState(
    () => phase === 'none' || phase === 'fail_open',
  );

  // Track phase transitions cleanly so `deciding -> none/fail_open` plays the 170ms collapse
  // and synchronizes `hidden = true` when finished (or immediately under prefers-reduced-motion).
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;

    if (phase === 'deciding') {
      setCollapsingFromDeciding(false);
      setCollapseHidden(false);
      setExpandedSkillId(null);
      return;
    }

    if (phase === 'mounted') {
      setCollapsingFromDeciding(false);
      setCollapseHidden(false);
      return;
    }

    if (phase === 'none' || phase === 'fail_open') {
      if (prev === 'deciding' && !prefersReducedMotion()) {
        setCollapsingFromDeciding(true);
        setCollapseHidden(false);
      } else {
        setCollapsingFromDeciding(false);
        setCollapseHidden(true);
      }
      return;
    }

    setCollapsingFromDeciding(false);
    setCollapseHidden(false);
  }, [phase]);

  // Synchronize `hidden` attribute after collapse animation completes (or immediately when no animations run).
  useEffect(() => {
    if (!collapsingFromDeciding || collapseHidden) return;
    const el = collapseShellRef.current;
    if (!el || prefersReducedMotion()) {
      setCollapseHidden(true);
      return;
    }
    let cancelled = false;
    const finish = () => {
      if (!cancelled) setCollapseHidden(true);
    };
    const rafId = requestAnimationFrame(() => {
      if (cancelled) return;
      const anims = typeof el.getAnimations === 'function' ? el.getAnimations() : [];
      if (anims.length === 0) {
        finish();
        return;
      }
      void Promise.race([
        Promise.allSettled(anims.map((anim) => anim.finished)),
        new Promise((resolve) => setTimeout(resolve, 220)),
      ]).then(finish);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [collapsingFromDeciding, collapseHidden]);

  if (!state || phase === 'idle' || phase === 'skipped') {
    return null;
  }

  if (phase === 'none' || phase === 'fail_open') {
    return (
      <div
        ref={collapseShellRef}
        className="wb-skill-strip-shell is-collapsing nodrag nopan"
        data-skill-mount-strip={phase}
        data-skill-mount-surface={surface}
        data-skill-mount-collapsed={collapseHidden ? 'true' : 'collapsing'}
        hidden={collapseHidden}
        aria-hidden={collapseHidden ? 'true' : undefined}
      >
        <div className="wb-skill-strip-inner">
          {!collapseHidden ? (
            <div className="wb-skill-deciding-bar">
              <span className="wb-skill-deciding-left">
                <span className="wb-skill-pulse-dot" aria-hidden="true" />
                <span>{isEn ? 'Matching skills…' : '正在匹配技能…'}</span>
              </span>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (phase === 'deciding') {
    const routeHint = state.routeKind === 'quick_task_narrow'
      ? (isEn ? 'Auto-matching domain skills' : '按需自动匹配对应专业技能')
      : (isEn ? 'Per-turn match' : '按轮匹配');
    return (
      <div
        className="wb-skill-strip-shell nodrag nopan"
        data-skill-mount-strip="deciding"
        data-skill-mount-surface={surface}
        role="status"
        aria-live="polite"
      >
        <div className="wb-skill-strip-inner">
          <div className="wb-skill-deciding-bar">
            <div className="wb-skill-deciding-shimmer" aria-hidden="true" />
            <span className="wb-skill-deciding-left">
              <span className="wb-skill-pulse-dot" aria-hidden="true" />
              <span>{isEn ? 'Matching skills…' : '正在匹配技能…'}</span>
            </span>
            <span className="wb-skill-deciding-meta">{routeHint}</span>
          </div>
        </div>
      </div>
    );
  }

  const skills = state.mountedSkills ?? [];
  if (skills.length === 0) return null;

  const isExplicit = state.routeKind === 'explicit_slash';
  const triggerLabel = triggerSourceLabel(state.routeKind, locale);
  const durationLabel = typeof state.decisionDurationMs === 'number'
    ? `${state.decisionDurationMs}ms`
    : null;
  const activeSkill = expandedSkillId
    ? (skills.find((item) => item.id === expandedSkillId) ?? null)
    : null;

  const deliverablesText = Array.isArray(state.deliverables) && state.deliverables.length > 0
    ? state.deliverables.join('、')
    : null;
  const stopConditionsText = Array.isArray(state.stopConditions) && state.stopConditions.length > 0
    ? state.stopConditions.join('、')
    : null;

  return (
    <div
      className="wb-skill-strip-shell nodrag nopan"
      data-skill-mount-strip="mounted"
      data-skill-mount-surface={surface}
      data-skill-mount-route={state.routeKind}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-skill-strip-inner">
        <div className="wb-skill-mounted-slot">
          <div className="wb-skill-mounted-head">
            <span className="wb-skill-mounted-title">
              {isExplicit
                ? (isEn ? `Selected skills · ${skills.length}` : `已指定技能 · ${skills.length} 枚`)
                : (isEn ? `Mounted skills · ${skills.length}` : `已挂载技能 · ${skills.length} 枚`)}
            </span>
            <span className="wb-skill-mounted-meta">
              {triggerLabel}
              {durationLabel ? ` · ${durationLabel}` : ''}
            </span>
          </div>

          <div className="wb-skill-capsules flex flex-wrap items-center gap-1.5 min-w-0 w-full">
            {skills.map((skill, idx) => {
              const isExpanded = expandedSkillId === skill.id;
              const domainTag = skill.subdomain || skill.packId;
              return (
                <button
                  key={skill.id}
                  type="button"
                  className={`wb-skill-capsule min-w-0 max-w-full${isExplicit ? ' is-explicit' : ' is-animated'}${isExpanded ? ' is-expanded' : ''}`}
                  style={{ '--capsule-idx': idx } as CSSProperties}
                  data-skill-capsule={skill.id}
                  aria-expanded={isExpanded}
                  title={`${skill.id}${domainTag ? ` · ${domainTag}` : ''}`}
                  onClick={() => setExpandedSkillId((prev) => (prev === skill.id ? null : skill.id))}
                >
                  <span className="wb-skill-capsule-slug min-w-0 truncate">
                    {isExplicit ? '/' : ''}{skill.id}
                  </span>
                  {domainTag ? (
                    <span className="wb-skill-capsule-domain shrink-0">{domainTag}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {activeSkill ? (
            <div
              className="wb-skill-detail-card"
              data-skill-detail-card={activeSkill.id}
              role="region"
              aria-label={isEn ? 'Mounted skill summary' : '已挂载技能摘要'}
            >
              <div className="wb-skill-detail-head">
                <span className="wb-skill-detail-name">{activeSkill.id}</span>
                <button
                  type="button"
                  className="wb-skill-detail-close"
                  data-skill-detail-close=""
                  aria-label={isEn ? 'Close skill summary' : '关闭技能摘要'}
                  onClick={() => setExpandedSkillId(null)}
                >
                  ×
                </button>
              </div>
              <div className="wb-skill-detail-meta">
                <span>{isEn ? `Subdomain: ${activeSkill.subdomain || 'General'}` : `子域：${activeSkill.subdomain || '通用'}`}</span>
                <span aria-hidden="true">·</span>
                <span>{isEn ? `Pack: ${activeSkill.packId}` : `领域包：${activeSkill.packId}`}</span>
                <span aria-hidden="true">·</span>
                <span>{isEn ? `Trigger: ${triggerLabel}` : `来源：${triggerLabel}`}</span>
                {durationLabel ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="wb-tabular">{durationLabel}</span>
                  </>
                ) : null}
              </div>
              {activeSkill.summary ? (
                <div className="wb-skill-detail-summary">{activeSkill.summary}</div>
              ) : null}
              {deliverablesText || stopConditionsText ? (
                <div className="wb-skill-detail-guidance">
                  {deliverablesText ? `${isEn ? 'Deliverables' : '预期交付'}：${deliverablesText}` : ''}
                  {deliverablesText && stopConditionsText ? '｜' : ''}
                  {stopConditionsText ? `${isEn ? 'Stop conditions' : '止损条件'}：${stopConditionsText}` : ''}
                </div>
              ) : null}
              <div className="wb-skill-detail-guard">
                {isEn
                  ? 'Mounted read-only as per-turn reference instructions; original prompt and Output Citations remain untouched.'
                  : '仅作为本轮执行方法参考挂载，不改写原始提问与输出引用真源。'}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
