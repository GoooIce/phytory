import { useWorkbench } from '../../store.ts';
import { openBranchDraft, saveBranchQuestionText } from '../canvas-branch-references.ts';

export interface AskHlRouteStep {
  skill: string;
  title: string;
  prompt: string;
}

export interface AskHlConfusableTip {
  termA?: string;
  termB?: string;
  explanation: string;
  summary: string;
}

export interface AskHlGuidance {
  steps: AskHlRouteStep[];
  confusable: AskHlConfusableTip | null;
}

const ROUTE_STEP_RE = /\[route-step:\s*([^|\]]+?)\s*\|\s*([^|\]]+?)\s*\|\s*([^\]]*)\]/gi;
const VALID_SKILL_RE = /^\/?[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const QUOTE_CONFUSABLE_RE = /^\s*>\s*(?:\*\*|__)?易混淆辨析(?:\*\*|__)?\s*[：:]\s*(.*)$/;
const INLINE_CONFUSABLE_RE = /^\s*(?:[-*]\s*)?(?:#{1,6}\s*)?(?:\*\*|__)?易混淆辨析(?:\*\*|__)?\s*[：:]\s*(.+)$/;
const CONFUSABLE_PAIR_RE = /^([^—–:：\n]{1,48}?)\s*(?:vs\.?|VS\.?)\s*([^—–:：\n]{1,48}?)\s*(?:[—–:：-]+\s*)(.+)$/s;

function stripInlineEmphasis(value: string): string {
  return value.trim().replace(/^[*_`]+|[*_`]+$/g, '').trim();
}

function buildConfusableTip(rawText: string): AskHlConfusableTip | null {
  const summary = rawText.trim();
  if (!summary) return null;
  const pairMatch = CONFUSABLE_PAIR_RE.exec(summary);
  if (pairMatch) {
    const termA = stripInlineEmphasis(pairMatch[1] ?? '');
    const termB = stripInlineEmphasis(pairMatch[2] ?? '');
    const explanation = (pairMatch[3] ?? '').trim();
    if (termA && termB && explanation) {
      return { termA, termB, explanation, summary };
    }
  }
  return { explanation: summary, summary };
}

function parseSingleConfusable(markdown: string): AskHlConfusableTip | null {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const quoteMatch = QUOTE_CONFUSABLE_RE.exec(line);
    if (quoteMatch) {
      const parts: string[] = [];
      const first = (quoteMatch[1] ?? '').trim();
      if (first) parts.push(first);
      for (let j = i + 1; j < lines.length; j++) {
        const nextLine = lines[j];
        if (!/^\s*>/.test(nextLine)) break;
        if (QUOTE_CONFUSABLE_RE.test(nextLine)) break;
        const stripped = nextLine.replace(/^\s*>\s?/, '').trim();
        if (!stripped) break;
        parts.push(stripped);
      }
      const tip = buildConfusableTip(parts.join(' '));
      if (tip) return tip;
      continue;
    }

    const inlineMatch = INLINE_CONFUSABLE_RE.exec(line);
    if (inlineMatch) {
      const tip = buildConfusableTip(inlineMatch[1] ?? '');
      if (tip) return tip;
    }
  }
  return null;
}

/** Parse `/ask-hl` route-step chips and at most one concise 「易混淆辨析」 callout from markdown. */
export function parseAskHlGuidance(markdown: string): AskHlGuidance {
  if (typeof markdown !== 'string' || markdown.trim() === '') {
    return { steps: [], confusable: null };
  }

  const steps: AskHlRouteStep[] = [];
  const seen = new Set<string>();
  ROUTE_STEP_RE.lastIndex = 0;
  for (;;) {
    const match = ROUTE_STEP_RE.exec(markdown);
    if (!match) break;
    const rawSkill = (match[1] ?? '').trim();
    const title = (match[2] ?? '').trim();
    const prompt = (match[3] ?? '').trim();
    if (!VALID_SKILL_RE.test(rawSkill) || !title) continue;
    const skill = rawSkill.replace(/^\/+/, '').toLowerCase();
    const dedupeKey = `${skill}\0${title}\0${prompt}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    steps.push({ skill, title, prompt });
  }

  const confusable = parseSingleConfusable(markdown);
  return { steps, confusable };
}

/** Compile a route step into `/<skill> <prompt>` ready for a standard dsh draft node. */
export function compileSkillDraftPrompt(step: { skill: string; prompt: string }): string {
  const cleanSkill = step.skill.trim().replace(/^\/+/, '');
  const cleanPrompt = step.prompt.trim();
  return cleanPrompt ? `/${cleanSkill} ${cleanPrompt}` : `/${cleanSkill}`;
}

/** Create a right-hand connected standard draft node prefilled with `/<skill> <prompt>`. */
export function createRightPrefilledSkillDraft(
  parentNodeId: string,
  step: { skill: string; prompt: string },
): string {
  const childId = openBranchDraft(parentNodeId);
  const compiledPrompt = compileSkillDraftPrompt(step);
  saveBranchQuestionText(childId, compiledPrompt);
  useWorkbench.getState().updateNodeData(childId, { dshPreset: 'standard' }, false);
  return childId;
}
