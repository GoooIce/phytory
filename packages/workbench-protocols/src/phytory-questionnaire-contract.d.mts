import type { WorkItemKind } from './phytory-work-contract.mjs';

export declare const QUESTIONNAIRE_SCHEMA_VERSION: 'phytory-questionnaire/1';
export declare const QUESTIONNAIRE_API_BASE: string;
export declare const QUESTIONNAIRE_STATUSES: readonly ['drafted', 'sent', 'returned', 'processed'];
export declare const QUESTIONNAIRE_PROMOTION_ACTIONS: readonly [
  'decision_backfill',
  'decision_resolve',
  'triage_advance',
  'wiki_append',
];

export type QuestionnaireStatus = (typeof QUESTIONNAIRE_STATUSES)[number];
export type QuestionnairePromotionAction = (typeof QUESTIONNAIRE_PROMOTION_ACTIONS)[number];

export interface QuestionnaireQuestion {
  id: string;
  prompt: string;
  required: boolean;
  context?: string;
}

export interface QuestionnaireDraftInput {
  slug?: string;
  title: string;
  recipient: string;
  goal: string;
  status?: QuestionnaireStatus;
  workItemId?: string | null;
  workItemKind?: WorkItemKind | null;
  sourceNodeId?: string | null;
  contextSummary?: string;
  interviewRounds?: number;
  questions: Array<string | { id?: string; prompt: string; required?: boolean; context?: string }>;
}

export interface QuestionnaireRecord {
  schemaVersion: 'phytory-questionnaire/1';
  slug: string;
  title: string;
  recipient: string;
  goal: string;
  status: QuestionnaireStatus;
  workItemId: string | null;
  workItemKind: WorkItemKind | null;
  sourceNodeId: string | null;
  contextSummary: string;
  interviewRounds: number;
  questions: QuestionnaireQuestion[];
  relativePath?: string;
  responseText?: string;
  facts?: ParsedQuestionnaireFact[];
  gaps?: ParsedQuestionnaireGap[];
  promotionProposals?: QuestionnairePromotionProposal[];
  appliedPromotions?: AppliedQuestionnairePromotion[];
  createdAt?: string;
  updatedAt?: string;
  etag?: string;
}

export interface ParsedQuestionnaireFact {
  questionId: string;
  prompt: string;
  answer: string;
  summary: string;
  source: string;
}

export interface ParsedQuestionnaireGap {
  questionId: string;
  prompt: string;
  required: boolean;
  reason: string;
}

export interface QuestionnairePromotionProposal {
  action: QuestionnairePromotionAction;
  label: string;
  targetWorkItemId?: string;
  suggestedState?: string;
  suggestedTopic?: string;
  description: string;
}

export interface AppliedQuestionnairePromotion {
  action: QuestionnairePromotionAction;
  targetPath: string;
  targetWorkItemId?: string | null;
  appliedAt: string;
  summary: string;
}

export interface ParsedQuestionnaireResult {
  facts: ParsedQuestionnaireFact[];
  gaps: ParsedQuestionnaireGap[];
  promotionProposals: QuestionnairePromotionProposal[];
  mutatedWorkItems: false;
}

export declare function phytoryQuestionnaireBasePath(mountPrefix?: string): string;
export declare function isValidQuestionnaireStatus(status: unknown): status is QuestionnaireStatus;
export declare function isValidQuestionnaireTransition(fromStatus: string, toStatus: string): boolean;
export declare function validateQuestionnaireDraft(
  input: QuestionnaireDraftInput,
): { ok: true; value: QuestionnaireRecord } | { ok: false; error: string };
export declare function buildQuestionnaireExportText(record: QuestionnaireRecord): string;
export declare function buildQuestionnaireMarkdown(
  record: QuestionnaireRecord,
  extras?: {
    responseText?: string;
    facts?: ParsedQuestionnaireFact[];
    gaps?: ParsedQuestionnaireGap[];
    appliedPromotions?: AppliedQuestionnairePromotion[];
    createdAt?: string;
    updatedAt?: string;
  },
): string;
export declare function parseQuestionnaireResponse(input: {
  questions?: QuestionnaireQuestion[];
  responseText?: string;
  workItemId?: string | null;
  workItemKind?: WorkItemKind | null;
  recipient?: string;
}): ParsedQuestionnaireResult;
