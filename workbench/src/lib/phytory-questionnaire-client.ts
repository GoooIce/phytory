/**
 * Browser-side HTTP client for `/to-questionnaire` Discovery Questionnaires
 * (`/thoughtdag/api/phytory/questionnaires/*`, Spec #33, Ticket #47).
 *
 * Isolated from append-only human & hypothesis ledgers (ADR-0002).
 */
import {
  QUESTIONNAIRE_API_BASE,
  type AppliedQuestionnairePromotion,
  type ParsedQuestionnaireResult,
  type QuestionnaireDraftInput,
  type QuestionnairePromotionAction,
  type QuestionnaireQuestion,
  type QuestionnaireRecord,
  type QuestionnaireStatus,
} from '../../../packages/workbench-protocols/src/phytory-questionnaire-contract.mjs';
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { PhytoryApiError } from './phytory-work-client.ts';

export const QUESTIONNAIRE_STATUS_LABELS: Record<QuestionnaireStatus, string> = {
  drafted: '已起草',
  sent: '已发出',
  returned: '已回收',
  processed: '已升格',
};

export function buildInterviewQuestionsFromLines(rawLines: string): QuestionnaireQuestion[] {
  const lines = rawLines
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.map((line, index) => {
    const cleaned = line.replace(/^(?:Q?\d+[.)、:：]\s*)/i, '').trim();
    const isOptional = /[（(](?:选填|optional)[）)]$/i.test(cleaned);
    const prompt = cleaned.replace(/[（(](?:选填|optional)[）)]$/i, '').trim();
    return {
      id: `q${index + 1}`,
      prompt: prompt || cleaned,
      required: !isOptional,
    };
  });
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${QUESTIONNAIRE_API_BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : `请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryApiError(response.status, message, code, payload ?? undefined);
  }
  return payload as T;
}

export async function listPhytoryQuestionnaires(
  workspaceId: string,
  workItemId?: string,
): Promise<QuestionnaireRecord[]> {
  const params = new URLSearchParams({ workspaceId });
  if (workItemId) params.set('workItemId', workItemId);
  const res = await requestJson<{ questionnaires: QuestionnaireRecord[] }>(`?${params.toString()}`);
  return res.questionnaires ?? [];
}

export async function fetchPhytoryQuestionnaire(
  workspaceId: string,
  slug: string,
): Promise<{ questionnaire: QuestionnaireRecord; exportMarkdown: string }> {
  const params = new URLSearchParams({ workspaceId });
  return requestJson<{ questionnaire: QuestionnaireRecord; exportMarkdown: string }>(
    `/${encodeURIComponent(slug)}?${params.toString()}`,
  );
}

export async function createPhytoryQuestionnaire(
  workspaceId: string,
  input: QuestionnaireDraftInput,
): Promise<{ questionnaire: QuestionnaireRecord; exportMarkdown: string }> {
  return requestJson<{ questionnaire: QuestionnaireRecord; exportMarkdown: string }>('', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...input }),
  });
}

export async function updatePhytoryQuestionnaireStatus(
  workspaceId: string,
  slug: string,
  status: QuestionnaireStatus,
): Promise<{ questionnaire: QuestionnaireRecord; exportMarkdown: string }> {
  return requestJson<{ questionnaire: QuestionnaireRecord; exportMarkdown: string }>(
    `/${encodeURIComponent(slug)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ workspaceId, status }),
    },
  );
}

export async function submitPhytoryQuestionnaireResponse(
  workspaceId: string,
  slug: string,
  responseText: string,
): Promise<{ questionnaire: QuestionnaireRecord; parsed: ParsedQuestionnaireResult }> {
  return requestJson<{ questionnaire: QuestionnaireRecord; parsed: ParsedQuestionnaireResult }>(
    `/${encodeURIComponent(slug)}/response`,
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId, responseText }),
    },
  );
}

export interface PromoteQuestionnaireInput {
  action: QuestionnairePromotionAction;
  targetWorkItemId?: string | null;
  nextState?: string;
  wikiTopic?: string;
  summary?: string;
  factQuestionIds?: string[];
}

export async function promotePhytoryQuestionnaire(
  workspaceId: string,
  slug: string,
  input: PromoteQuestionnaireInput,
): Promise<{
  questionnaire: QuestionnaireRecord;
  promotion: AppliedQuestionnairePromotion;
  updatedWorkItem?: WorkItemRecord;
  wikiPage?: { slug: string; relativePath: string; heading: string };
}> {
  return requestJson(
    `/${encodeURIComponent(slug)}/promote`,
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId, ...input }),
    },
  );
}
