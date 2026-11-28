// Ported from vendor/thoughtdag/src/lib/evidence/research.ts at ThoughtDAG 0.5.22
// (MIT). Keep this the single evidence projection: the canvas, index,
// inspector and compare views all read it.

/** Pure question composition for the research start. The UI never fetches
 *  evidence itself; this text is the whole contract with the agent. */

export type ResearchMode = 'entity' | 'pair';
export type ResearchCondition = 'ln' | 'nn' | 'paired_response';
export type ResearchDirection = 'both' | 'out' | 'in';

export interface ResearchEntity {
  type: string;
  id: string;
  label?: string | null;
}

export const CONDITION_LABEL: Record<ResearchCondition, string> = {
  paired_response: '配对响应',
  ln: '低氮',
  nn: '正常氮',
};

export const CONDITION_NOTE: Record<ResearchCondition, string> = {
  paired_response: '同一材料的 ln − nn 配对响应',
  ln: '低氮条件',
  nn: '正常氮条件',
};

export const DIRECTION_LABEL: Record<ResearchDirection, string> = {
  both: '双向',
  out: '仅出边',
  in: '仅入边',
};

export function entityText(item: ResearchEntity): string {
  return item.label ? `${item.label}（${item.type}:${item.id}）` : `${item.type}:${item.id}`;
}

export function composeQuestion({
  mode,
  src,
  dst,
  condition,
  direction,
}: {
  mode: ResearchMode;
  src: ResearchEntity;
  dst?: ResearchEntity;
  condition: ResearchCondition;
  direction: ResearchDirection;
}): string {
  if (mode === 'pair') {
    return dst
      ? `请给出 ${entityText(src)} 与 ${entityText(dst)} 在 ${condition}（${CONDITION_NOTE[condition]}）条件下的 evidence_bundle 三层证据；用 evidence_bundle 提交。`
      : '';
  }
  if (direction === 'out') {
    return `查询 ${entityText(src)} 在 ${condition}（${CONDITION_NOTE[condition]}）条件下的出边关系（仅 source → 其他实体，使用 query_edges，最多 5 条）；请用 entity_relations 提交，并在 caveats 中说明这是仅出边查询，入边未查。`;
  }
  const directionInstruction = direction === 'in'
    ? '只报告指向该实体的入边，不要报告出边'
    : '报告入边和出边';
  return `使用 query_neighborhood 查询 ${entityText(src)} 在 ${condition}（${CONDITION_NOTE[condition]}）条件下的 1 跳双向关系（${directionInstruction}），最多 10 条；请用 tool_result 提交原始工具结果，并在 narration 中说明查询方向、已查模态、total 与 limit。`;
}
