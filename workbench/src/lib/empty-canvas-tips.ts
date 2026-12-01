export type EmptyCanvasTipSkill = 'ask-phytory' | 'wayfinder' | 'grill-with-docs' | 'triage';

export interface EmptyCanvasTip {
  readonly skill: EmptyCanvasTipSkill;
  readonly command: `/${EmptyCanvasTipSkill}`;
  readonly draftText: `/${EmptyCanvasTipSkill} `;
  readonly description: string;
  readonly actionLabel: `用 /${EmptyCanvasTipSkill} 起草`;
}

export const EMPTY_CANVAS_TIPS_INITIAL_INDEX = 0;

export const EMPTY_CANVAS_TIPS: readonly EmptyCanvasTip[] = Object.freeze([
  Object.freeze({
    skill: 'ask-phytory',
    command: '/ask-phytory',
    draftText: '/ask-phytory ',
    description: '不知道该用哪个禾络技能？描述现状，只读匹配 1–3 个直达入口（不改本地文件）。',
    actionLabel: '用 /ask-phytory 起草',
  }),
  Object.freeze({
    skill: 'wayfinder',
    command: '/wayfinder',
    draftText: '/wayfinder ',
    description: '跨多会话的开放课题，梳理探索地图、调研/原型决策票与超出范围边界。',
    actionLabel: '用 /wayfinder 起草',
  }),
  Object.freeze({
    skill: 'grill-with-docs',
    command: '/grill-with-docs',
    draftText: '/grill-with-docs ',
    description: '单会话可收口的立题或设计方案，多轮压力测试并同步沉淀 GLOSSARY.md 与 ADR。',
    actionLabel: '用 /grill-with-docs 起草',
  }),
  Object.freeze({
    skill: 'triage',
    command: '/triage',
    draftText: '/triage ',
    description: '收到外部线索、异常反馈或合作者请求，先查重分诊为接诊单或排除记忆。',
    actionLabel: '用 /triage 起草',
  }),
]);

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
