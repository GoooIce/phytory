import { decodeOpportunityReceipt, type OpportunityReceipt } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';

export interface ResearchOpportunityCapture {
  version: 1;
  identity: { projectId: string; requestNodeId: string; attemptId: string; sourceId: string };
  receipt: OpportunityReceipt;
}
export function opportunityCaptureId(receipt: OpportunityReceipt): string {
  return `research-opportunity:${encodeURIComponent(receipt.binding.sessionId)}:${encodeURIComponent(receipt.binding.publicationCallId)}`;
}

/** Deliberately selected control context: no source body, scientific payload or quoted author statistics. */
export function researchOpportunityContext(receipt: OpportunityReceipt): string {
  const brief = (value: string, limit: number) => {
    const plain = value.replace(/\s+/g, ' ').trim();
    return plain.length > limit ? plain.slice(0, limit - 1) + '…' : plain;
  };
  const p = receipt.product;
  const disposition = { investigate: '值得调查', conditional: '有条件', not_applicable: '当前不适用', unknown: '适用性未知' }[p.disposition];
  const gaps = [...new Set([...p.gaps, ...p.proposal.unknowns])];
  return [
    '[研究机会控制摘要：待验证；非科学证据；未批准执行；未采用；未证明有效]',
    '以下仅为明确选择的历史研究意见，不构成执行许可或本地科学结果。',
    `与目标的关系：${brief(p.goalRelevance.text, 600)}`,
    `适用性处置：${disposition}`,
    `可检验问题：${brief(p.proposal.question, 600)}`,
    `拟影响的研究取舍：${brief(p.proposal.tradeoff, 300)}`,
    '决策缺口：', ...gaps.slice(0, 6).map(gap => `- ${brief(gap, 180)}`),
    ...(gaps.length > 6 ? ['- 另有缺口；完整记录见原卡片。'] : []),
    '来源出处简要（仅标识，不注入原文或作者成绩；完整捕获见原卡片）：',
    ...receipt.sourceSnapshots.map(source => [
      `- 来源调用 ${brief(source.callId, 80)}；${source.snapshot.capture.bodyComplete ? '完整正文捕获' : '部分正文捕获'}`,
      `  输入 URL：${brief(source.snapshot.requestedUrl, 180)}`,
      `  实际 URL：${brief(source.snapshot.resolvedUrl, 180)}`,
      `  文字 SHA-256：${source.snapshot.capture.textSha256}`,
      `  版本：${source.snapshot.sourceVersion ? brief(source.snapshot.sourceVersion.value, 80) : '未记录'}`,
    ].join('\n')),
    ...receipt.profileSnapshots.map(profile => `数据概况出处：调用 ${brief(profile.callId, 80)}；版本 ${brief(profile.profile.datasetVersion, 80)}`),
    `原生出处：会话 ${brief(receipt.binding.sessionId, 80)}；请求 ${brief(receipt.binding.requestId, 80)}；发表 ${brief(receipt.binding.publicationCallId, 80)}`,
  ].join('\n').slice(0, 6000);
}
export function decodeResearchOpportunity(value: unknown): ResearchOpportunityCapture | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const capture = value as ResearchOpportunityCapture;
  const identity = capture.identity;
  const decoded = decodeOpportunityReceipt(capture.receipt);
  if (capture.version !== 1 || !identity || !['projectId', 'requestNodeId', 'attemptId', 'sourceId'].every(key =>
    typeof identity[key as keyof typeof identity] === 'string' && identity[key as keyof typeof identity])
    || !decoded.ok || identity.sourceId !== opportunityCaptureId(decoded.value)) return;
  return capture;
}
