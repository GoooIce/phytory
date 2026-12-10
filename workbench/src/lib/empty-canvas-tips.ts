import type { WorkbenchLocale } from './settings.ts';

export type EmptyCanvasTipSkill = 'ask-phytory' | 'wayfinder' | 'grill-with-docs' | 'triage';

export interface EmptyCanvasTip {
  readonly skill: EmptyCanvasTipSkill;
  readonly command: `/${EmptyCanvasTipSkill}`;
  readonly draftText: `/${EmptyCanvasTipSkill} `;
  readonly headline: string;
  readonly description: string;
  readonly actionLabel: string;
}

export const EMPTY_CANVAS_TIPS_INITIAL_INDEX = 0;

export const EMPTY_CANVAS_TIPS: readonly EmptyCanvasTip[] = Object.freeze([
  Object.freeze({
    skill: 'ask-phytory',
    command: '/ask-phytory',
    draftText: '/ask-phytory ',
    headline: '不确定从哪一步切入？描述现状，匹配直达入口',
    description: '只读评估当前任务并推荐 1–3 个合适入口，不修改任何本地文件。',
    actionLabel: '以此起草',
  }),
  Object.freeze({
    skill: 'wayfinder',
    command: '/wayfinder',
    draftText: '/wayfinder ',
    headline: '推进跨会话开放课题，梳理探索地图与待解问题',
    description: '拆出调研与原型决策票，同时锁定当前阶段的超出范围边界。',
    actionLabel: '以此起草',
  }),
  Object.freeze({
    skill: 'grill-with-docs',
    command: '/grill-with-docs',
    draftText: '/grill-with-docs ',
    headline: '打磨单会话设计方案，同步沉淀术语与架构决策',
    description: '通过多轮压力追问检验方案边界，并同步更新 GLOSSARY 与 ADR。',
    actionLabel: '以此起草',
  }),
  Object.freeze({
    skill: 'triage',
    command: '/triage',
    draftText: '/triage ',
    headline: '收纳外部线索或异常反馈，先查重再分诊立项',
    description: '把合作者请求或问题线索整理为接诊单，或沉淀进排除记忆。',
    actionLabel: '以此起草',
  }),
]);

export const EMPTY_CANVAS_TIPS_EN: readonly EmptyCanvasTip[] = Object.freeze([
  Object.freeze({
    skill: 'ask-phytory',
    command: '/ask-phytory',
    draftText: '/ask-phytory ',
    headline: 'Not sure where to start? Describe your goal to route cleanly',
    description: 'Read-only routing suggests 1–3 matching entry points without editing local files.',
    actionLabel: 'Start draft',
  }),
  Object.freeze({
    skill: 'wayfinder',
    command: '/wayfinder',
    draftText: '/wayfinder ',
    headline: 'Map an open multi-session topic with decision tickets',
    description: 'Organize research and prototype decisions while locking clear out-of-scope boundaries.',
    actionLabel: 'Start draft',
  }),
  Object.freeze({
    skill: 'grill-with-docs',
    command: '/grill-with-docs',
    draftText: '/grill-with-docs ',
    headline: 'Stress-test a design plan and record glossary & ADR decisions',
    description: 'Interrogate edge cases in a focused session and capture settled terminology and ADRs.',
    actionLabel: 'Start draft',
  }),
  Object.freeze({
    skill: 'triage',
    command: '/triage',
    draftText: '/triage ',
    headline: 'Triage incoming leads, issues, or collaborator requests',
    description: 'Check duplicates first and route each item into a triage ticket or out-of-scope memory.',
    actionLabel: 'Start draft',
  }),
]);

export function getEmptyCanvasTips(locale: WorkbenchLocale = 'zh'): readonly EmptyCanvasTip[] {
  return locale === 'en' ? EMPTY_CANVAS_TIPS_EN : EMPTY_CANVAS_TIPS;
}

/** Clamp arbitrary index input safely into `[0, EMPTY_CANVAS_TIPS.length - 1]`. */
export function selectEmptyCanvasTip(index: number): number {
  const count = EMPTY_CANVAS_TIPS.length;
  if (count <= 0 || !Number.isFinite(index)) return EMPTY_CANVAS_TIPS_INITIAL_INDEX;
  const truncated = Math.trunc(index);
  return Math.max(0, Math.min(count - 1, truncated));
}

/** Step manually across tips with wrap-around modulo `[0, EMPTY_CANVAS_TIPS.length - 1]`. */
export function stepEmptyCanvasTip(index: number, delta: number): number {
  const count = EMPTY_CANVAS_TIPS.length;
  if (count <= 0) return EMPTY_CANVAS_TIPS_INITIAL_INDEX;
  const base = Number.isFinite(index) ? Math.trunc(index) : EMPTY_CANVAS_TIPS_INITIAL_INDEX;
  const offset = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return (((base + offset) % count) + count) % count;
}
