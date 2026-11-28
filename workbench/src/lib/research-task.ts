/** Control limits are declared before admission and enforced by the dsh host. */
export interface ResearchGoal { text: string; maxCalls: number; deadlineMs: number;
  protocol?: 'investigation.v1' | 'research-opportunity.v1' | 'research-consultation.v1'; compareExplanations?: boolean; sourceUrl?: string }
export const DEFAULT_RESEARCH_LIMITS = { maxCalls: 12, deadlineMs: 180000 };
export function validateResearchGoal(goal: ResearchGoal): void {
  if (typeof goal.text !== 'string' || !goal.text.trim() || goal.text.length > 24000) throw new Error('请输入 1–24000 字的研究目标');
  validateResearchLimits(goal);
  if (goal.protocol === 'research-opportunity.v1' && typeof goal.sourceUrl !== 'string') throw new Error('请保留来源 URL 输入');
}
export function validateResearchLimits(limits: Pick<ResearchGoal, 'maxCalls' | 'deadlineMs' | 'protocol' | 'compareExplanations'>): void {
  if (limits.protocol !== undefined && !['investigation.v1', 'research-opportunity.v1', 'research-consultation.v1'].includes(limits.protocol)) throw new Error('不支持此研究协议；请保留原稿并核对');
  if ((limits.compareExplanations !== undefined && typeof limits.compareExplanations !== 'boolean')
    || (limits.compareExplanations && limits.protocol !== 'investigation.v1')) throw new Error('比较解释需要明确启用有界调查');
  for (const value of [limits.maxCalls, limits.deadlineMs]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) throw new Error('研究任务须有有限的工具调用次数和时长上限');
  }
}
