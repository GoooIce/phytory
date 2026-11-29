/**
 * Pure frontend flow helpers for `/triage` inbox, manual state override non-blocking Brief hint,
 * structured `Triage Notes` extraction, questionnaire promotion detection, and exit Thought Node drafts.
 */
import {
  hasStructuredTriageBrief,
  type TriageItemMeta,
} from '../../../packages/workbench-protocols/src/phytory-triage-contract.mjs';
import type {
  CollaborationArtifactRecord,
  WorkItemKind,
  WorkItemState,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';

export interface ManualTriageOverrideResult {
  /** Manual state overrides are NEVER blocked (Ticket #38 AC #2). */
  allowImmediate: true;
  showMissingBriefHint: boolean;
  message: string | null;
}

/**
 * Evaluate a manual state override on a work item.
 * Switching a triage item to a ready state (`ready-for-agent` / `ready-for-human`)
 * without a structured Brief succeeds immediately and returns a non-blocking prompt
 * asking whether the user wants to fill in the Brief.
 */
export function evaluateManualTriageStateOverride(
  item: {
    kind: WorkItemKind;
    state: WorkItemState;
    body: string;
    triageMeta?: TriageItemMeta | null;
  },
  nextState: WorkItemState,
): ManualTriageOverrideResult {
  if (item.kind !== 'triage') {
    return { allowImmediate: true, showMissingBriefHint: false, message: null };
  }
  if (nextState !== 'ready-for-agent' && nextState !== 'ready-for-human') {
    return { allowImmediate: true, showMissingBriefHint: false, message: null };
  }
  if (hasStructuredTriageBrief(item)) {
    return { allowImmediate: true, showMissingBriefHint: false, message: null };
  }
  return {
    allowImmediate: true,
    showMissingBriefHint: true,
    message: '已切换分诊状态；当前接诊单还缺少结构化 Brief，是否顺手补全？',
  };
}

export interface ParsedTriageNotes {
  confirmedFacts: string[];
  openQuestions: string[];
}

/**
 * Parse `### 已确认事实` and `### 待补充问题` bullet items from `## Triage Notes`.
 */
export function parseTriageNotesFromBody(body: string): ParsedTriageNotes {
  const confirmedFacts: string[] = [];
  const openQuestions: string[] = [];
  const lines = String(body ?? '').replaceAll('\r\n', '\n').split('\n');
  let inTriageNotes = false;
  let section: 'facts' | 'questions' | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^##\s+Triage Notes\b/i.test(line)) {
      inTriageNotes = true;
      section = null;
      continue;
    }
    if (inTriageNotes && /^##\s+/.test(line)) {
      break;
    }
    if (!inTriageNotes) continue;

    if (/^###\s+(?:已确认事实|Confirmed Facts)/i.test(line)) {
      section = 'facts';
      continue;
    }
    if (/^###\s+(?:待补充问题|Open Questions)/i.test(line)) {
      section = 'questions';
      continue;
    }
    if (/^###\s+/.test(line)) {
      section = null;
      continue;
    }

    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet && bullet[1].trim()) {
      const value = bullet[1].trim();
      if (section === 'facts') confirmedFacts.push(value);
      else if (section === 'questions') openQuestions.push(value);
    }
  }

  return { confirmedFacts, openQuestions };
}

export interface TriageThoughtDraftSpec {
  skill: 'triage' | 'implement' | 'grill-with-docs' | 'to-questionnaire';
  topic: string;
  summary: string;
  question: string;
  branchContext: string;
}

export function buildTriageExitThoughtDraft(input: {
  skill: 'implement' | 'grill-with-docs' | 'to-questionnaire';
  triageItemId: string;
  triageTitle: string;
  triagePath: string;
  prefillPrompt: string;
  rationale?: string;
}): TriageThoughtDraftSpec {
  const cleanPrompt = input.prefillPrompt.trim().startsWith(`/${input.skill}`)
    ? input.prefillPrompt.trim()
    : `/${input.skill} ${input.prefillPrompt.trim()}`;
  const pointerLine = `上下文指针：接诊单 ${input.triageItemId}（${input.triagePath}）`;
  const question = cleanPrompt.includes(input.triagePath)
    ? cleanPrompt
    : `${cleanPrompt}\n\n${pointerLine}`;

  const summaryMap: Record<'implement' | 'grill-with-docs' | 'to-questionnaire', string> = {
    implement: `直达执行：${input.triageTitle}`,
    'grill-with-docs': `多轮立题：${input.triageTitle}`,
    'to-questionnaire': `派生发现问卷：${input.triageTitle}`,
  };

  return {
    skill: input.skill,
    topic: `/${input.skill}`,
    summary: summaryMap[input.skill],
    question,
    branchContext: input.rationale || `源自接诊单 ${input.triageItemId}`,
  };
}

export function buildTriageIntakeThoughtDraft(input: {
  triageItemId: string;
  triageTitle: string;
  triagePath: string;
}): TriageThoughtDraftSpec {
  return {
    skill: 'triage',
    topic: '/triage',
    summary: `接诊分诊：${input.triageTitle}`,
    question: `/triage 对接诊单 ${input.triageItemId}（${input.triagePath}）「${input.triageTitle}」执行五步查重、双栖三分类与分诊落盘。`,
    branchContext: `接诊交互立案（${input.triageItemId}）`,
  };
}

export function isPromotableQuestionnaireArtifact(
  artifact: CollaborationArtifactRecord | Pick<CollaborationArtifactRecord, 'category'> | null | undefined,
): boolean {
  return artifact?.category === 'questionnaires';
}
