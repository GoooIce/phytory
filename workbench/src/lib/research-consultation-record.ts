import { decodeConsultationReceipt, type ConsultationReceipt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';

export interface ConsultationCapture {
  version: 1;
  identity: { projectId: string; requestNodeId: string; attemptId: string; sourceId: string };
  receipt: ConsultationReceipt;
}

export function consultationCaptureId(receipt: ConsultationReceipt): string {
  return `consultation:${encodeURIComponent(receipt.binding.sessionId)}:${encodeURIComponent(receipt.binding.publicationCallId)}`;
}

/** Keep the native receipt, never reconstruct one from displayed consultation text. */
export function decodeConsultationCapture(value: unknown): ConsultationCapture | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const capture = value as ConsultationCapture, identity = capture.identity;
  if (capture.version !== 1 || !identity || typeof identity !== 'object' || Array.isArray(identity)
    || !['projectId', 'requestNodeId', 'attemptId', 'sourceId'].every(key =>
      typeof identity[key as keyof typeof identity] === 'string' && identity[key as keyof typeof identity].trim())) return;
  const receipt = decodeConsultationReceipt(capture.receipt);
  if (!receipt.ok || identity.sourceId !== consultationCaptureId(receipt.value)) return;
  return capture;
}

/** Explicitly selected context stays labelled as advice, not evidence or permission to execute. */
export function consultationContext(receipt: ConsultationReceipt): string {
  const labels = { consultation: '研究咨询', local_evidence: '查询本地证据', public_source: '研究公开来源' };
  return [
    '研究咨询 · 未经科学校验',
    '以下为历史咨询记录，不是科学证据；后续步骤仅供准备草稿，不构成执行授权。',
    `摘要：${receipt.result.summary}`,
    '局限：',
    ...receipt.result.limitations.map(item => `- ${item}`),
    '后续步骤：',
    ...receipt.result.nextSteps.map(step => `- ${labels[step.kind]}：${step.label}\n  目标：${step.goal}`),
  ].join('\n');
}
