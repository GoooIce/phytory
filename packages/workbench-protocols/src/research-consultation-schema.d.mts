export const CONSULTATION_PROTOCOL: 'research-consultation.v1';
export const CONSULTATION_RESULT_SCHEMA: Readonly<Record<string, unknown>>;
export type DecodeResult<T> = {ok: true; value: T} | {ok: false; error: string};
export interface ConsultationAdmission {
  protocol: 'research-consultation.v1'; taskId: string; sessionId: string; requestId: string;
  maxCalls: number; deadlineMs: number; promptText: string; goal: string;
}
export interface ConsultationResult {
  summary: string; limitations: string[];
  nextSteps: {kind: 'consultation' | 'local_evidence' | 'public_source'; label: string; goal: string}[];
}
export interface ConsultationReceipt {
  ok: true; protocol: 'research-consultation.v1'; kind: 'research-consultation-receipt.v1';
  binding: {taskId: string; sessionId: string; requestId: string; userMessageId: string;
    turn: number; turnSeq: number; publicationCallId: string};
  result: ConsultationResult;
  validation: {schema: 'consultation-control-validation.v1'; ok: true};
}
export function buildConsultationPrompt(input: {goal: string; contextText?: string}): string;
export function decodeConsultationAdmission(value: unknown): DecodeResult<ConsultationAdmission>;
export function decodeConsultationResult(value: unknown): DecodeResult<ConsultationResult>;
export function decodeConsultationReceipt(value: unknown): DecodeResult<ConsultationReceipt>;
