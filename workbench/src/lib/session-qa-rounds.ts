/**
 * Unlimited multi-turn inline `ask_user_question` state helpers (Spec #33, Ticket #37).
 *
 * Supports:
 *   - Numbered questions (`Q1`, `Q2`, ...)
 *   - Recommendation extraction & rationale display
 *   - Top "按推荐采纳本轮" one-click adoption
 *   - Single-select, multi-select, and freeform custom note
 *   - Collapsing past completed rounds into a decided-points strip + full read in right drawer
 */
import type { ResearchQuestion, ResearchQuestionAnswer, ResearchQuestionReply } from './canvas-question.ts';
import { normalizeScopedDomainProposals, type ScopedDomainDocProposal } from './domain-model-session.ts';
import type { CanvasHostSnapshot } from './host-bridge.ts';

export interface SessionQaOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface SessionQaQuestion extends ResearchQuestion {
  options?: SessionQaOption[];
  recommendedOption?: string;
  recommendedOptions?: string[];
  recommendationRationale?: string;
  domainProposals?: ScopedDomainDocProposal[];
}

export interface SessionQaRecommendation {
  labels: string[];
  rationale?: string;
}

export interface SessionQaRound {
  roundIndex: number;
  callId: string;
  key: string;
  questions: SessionQaQuestion[];
  status: 'open' | 'submitting' | 'submitted' | 'recorded' | 'cancelled' | 'unknown';
  answerable: boolean;
  answers?: ResearchQuestionAnswer[];
  error?: string;
}

const RECOMMENDED_LABEL_RE = /(?:推荐|recommended|建议首选)/i;
const RECOMMENDED_DESC_PREFIX_RE = /^(?:推荐|建议首选|recommended)\s*[:：\-—]?\s*/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function resolveQuestionRecommendation(question: SessionQaQuestion): SessionQaRecommendation | null {
  const options = Array.isArray(question.options) ? question.options : [];
  const optionLabels = new Set(options.map((opt) => opt.label));
  const picked: string[] = [];
  const rationales: string[] = [];

  if (typeof question.recommendedOption === 'string' && optionLabels.has(question.recommendedOption)) {
    picked.push(question.recommendedOption);
  }
  if (Array.isArray(question.recommendedOptions)) {
    for (const label of question.recommendedOptions) {
      if (typeof label === 'string' && optionLabels.has(label) && !picked.includes(label)) {
        picked.push(label);
      }
    }
  }
  if (typeof question.recommendationRationale === 'string' && question.recommendationRationale.trim()) {
    rationales.push(question.recommendationRationale.trim());
  }

  for (const opt of options) {
    const markedByFlag = opt.recommended === true;
    const markedByDesc = typeof opt.description === 'string' && RECOMMENDED_DESC_PREFIX_RE.test(opt.description.trim());
    const markedByLabel = RECOMMENDED_LABEL_RE.test(opt.label);
    if (markedByFlag || markedByDesc || markedByLabel) {
      if (!picked.includes(opt.label)) {
        picked.push(opt.label);
      }
      if (typeof opt.description === 'string' && opt.description.trim()) {
        const cleaned = opt.description.trim().replace(RECOMMENDED_DESC_PREFIX_RE, '').trim();
        if (cleaned && !rationales.includes(cleaned)) {
          rationales.push(cleaned);
        }
      }
    }
  }

  if (picked.length === 0) return null;
  const effectiveLabels = question.multiSelect ? picked : [picked[0]];
  return {
    labels: effectiveLabels,
    ...(rationales.length > 0 ? { rationale: rationales.join('；') } : {}),
  };
}

export function hasAnyRoundRecommendation(questions: readonly SessionQaQuestion[]): boolean {
  return questions.some((q) => resolveQuestionRecommendation(q) !== null);
}

/** Build the answer batch for top "按推荐采纳本轮" button (falls back to first option if unmarked). */
export function buildRecommendedRoundAnswers(
  questions: readonly SessionQaQuestion[],
): ResearchQuestionAnswer[] {
  return questions.map((question) => {
    const rec = resolveQuestionRecommendation(question);
    if (rec && rec.labels.length > 0) {
      return { id: question.id, selected: [...rec.labels], custom: '' };
    }
    const firstOpt = question.options?.[0]?.label;
    return {
      id: question.id,
      selected: firstOpt ? [firstOpt] : [],
      custom: '',
    };
  });
}

function normalizeQuestionList(rawQuestions: unknown): SessionQaQuestion[] {
  if (!Array.isArray(rawQuestions)) return [];
  const out: SessionQaQuestion[] = [];
  for (const raw of rawQuestions) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.question !== 'string') continue;
    const options = Array.isArray(raw.options)
      ? raw.options
          .filter((o): o is Record<string, unknown> => isRecord(o) && typeof o.label === 'string')
          .map((o) => ({
            label: o.label as string,
            ...(typeof o.description === 'string' ? { description: o.description } : {}),
            ...(o.recommended === true ? { recommended: true } : {}),
          }))
      : undefined;
    out.push({
      id: raw.id,
      question: raw.question,
      ...(typeof raw.header === 'string' ? { header: raw.header } : {}),
      ...(typeof raw.detail === 'string' ? { detail: raw.detail } : {}),
      ...(options ? { options } : {}),
      multiSelect: raw.multiSelect === true || raw.multi_select === true,
      ...(typeof raw.recommendedOption === 'string'
        ? { recommendedOption: raw.recommendedOption }
        : typeof raw.recommended === 'string'
          ? { recommendedOption: raw.recommended }
          : {}),
      ...(Array.isArray(raw.recommendedOptions)
        ? { recommendedOptions: raw.recommendedOptions.filter((v): v is string => typeof v === 'string') }
        : {}),
      ...(typeof raw.recommendationRationale === 'string'
        ? { recommendationRationale: raw.recommendationRationale }
        : typeof raw.rationale === 'string'
          ? { recommendationRationale: raw.rationale }
          : {}),
      ...((() => {
        const proposals = normalizeScopedDomainProposals(raw.domainProposals ?? raw.domain_proposals);
        return proposals.length > 0 ? { domainProposals: proposals } : {};
      })()),
    });
  }
  return out;
}

function parseToolResultAnswers(message: unknown): { answers?: ResearchQuestionAnswer[]; cancelled?: boolean } | null {
  if (!isRecord(message)) return null;
  if (message.isError === true) return null;
  const content = Array.isArray(message.content) ? message.content : [];
  const text = content
    .filter((part): part is { type: string; text: string } => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text) as { answers?: unknown; cancelled?: unknown };
    if (parsed.cancelled === true) {
      return { cancelled: true, answers: [] };
    }
    if (!Array.isArray(parsed.answers)) return null;
    const answers: ResearchQuestionAnswer[] = [];
    for (const item of parsed.answers) {
      if (!isRecord(item) || typeof item.id !== 'string') continue;
      const selected = Array.isArray(item.selected)
        ? item.selected.filter((v): v is string => typeof v === 'string')
        : [];
      const custom = typeof item.custom === 'string' && item.custom.trim() ? item.custom.trim() : undefined;
      answers.push({ id: item.id, selected, ...(custom ? { custom } : {}) });
    }
    return { answers };
  } catch {
    return null;
  }
}

/**
 * Extract all sequential `ask_user_question` rounds on a single session/node from
 * its session log, persisted replies, and any currently open live host interaction.
 */
export function extractSessionQaRounds(input: {
  log?: string | null;
  activeInteraction?: CanvasHostSnapshot['interaction'] | null;
  replies?: readonly ResearchQuestionReply[] | null;
  sessionId?: string | null;
}): SessionQaRound[] {
  const { log, activeInteraction, replies, sessionId } = input;
  const replyByCallId = new Map<string, ResearchQuestionReply>();
  for (const reply of replies ?? []) {
    if (reply?.callId) replyByCallId.set(reply.callId, reply);
  }

  const rounds: SessionQaRound[] = [];
  const roundByCallId = new Map<string, SessionQaRound>();

  for (const rawLine of (log ?? '').split('\n')) {
    if (!rawLine.trim()) continue;
    let ev: { type?: string; data?: Record<string, unknown> };
    try {
      ev = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (ev.type === 'tool/call' && ev.data?.name === 'ask_user_question' && typeof ev.data.callId === 'string') {
      const callId = ev.data.callId;
      let args: Record<string, unknown> | null = null;
      if (typeof ev.data.arguments === 'string') {
        try { args = JSON.parse(ev.data.arguments); } catch { args = null; }
      } else if (isRecord(ev.data.arguments)) {
        args = ev.data.arguments;
      }
      const questions = normalizeQuestionList(args?.questions);
      if (questions.length === 0) continue;
      const existingReply = replyByCallId.get(callId);
      const round: SessionQaRound = {
        roundIndex: rounds.length + 1,
        callId,
        key: existingReply?.key ?? `question:${sessionId ?? 'session'}:${callId}`,
        questions,
        status: existingReply?.state ?? 'recorded',
        answerable: false,
        ...(existingReply?.answers ? { answers: existingReply.answers } : {}),
        ...(existingReply?.error ? { error: existingReply.error } : {}),
      };
      rounds.push(round);
      roundByCallId.set(callId, round);
    } else if (ev.type === 'tool/result') {
      const msg = ev.data?.message as { toolCallId?: unknown; source?: { callId?: unknown } } | undefined;
      const callId = typeof ev.data?.callId === 'string'
        ? ev.data.callId
        : typeof msg?.toolCallId === 'string'
          ? msg.toolCallId
          : typeof msg?.source?.callId === 'string'
            ? msg.source.callId
            : null;
      if (!callId) continue;
      const round = roundByCallId.get(callId);
      if (!round) continue;
      const parsed = parseToolResultAnswers(msg);
      if (parsed?.cancelled) {
        round.status = 'cancelled';
        round.answers = [];
      } else if (parsed?.answers) {
        round.status = 'recorded';
        round.answers = parsed.answers;
      }
    }
  }

  // Merge active live interaction (may already exist in log or be ahead of log flush)
  if (
    activeInteraction
    && activeInteraction.kind === 'question'
    && typeof activeInteraction.callId === 'string'
    && Array.isArray(activeInteraction.questions)
    && activeInteraction.questions.length > 0
  ) {
    const callId = activeInteraction.callId;
    const questions = normalizeQuestionList(activeInteraction.questions);
    const existing = roundByCallId.get(callId);
    const reply = replyByCallId.get(callId);
    const isOpen = activeInteraction.answerable === true
      && activeInteraction.questionState === 'open'
      && !reply;
    if (existing) {
      existing.key = activeInteraction.key;
      existing.questions = questions.length > 0 ? questions : existing.questions;
      if (isOpen) {
        existing.status = 'open';
        existing.answerable = true;
      } else if (reply) {
        existing.status = reply.state;
        existing.answerable = false;
        existing.answers = reply.answers;
      }
    } else if (questions.length > 0) {
      const liveRound: SessionQaRound = {
        roundIndex: rounds.length + 1,
        callId,
        key: activeInteraction.key,
        questions,
        status: isOpen ? 'open' : (reply?.state ?? 'recorded'),
        answerable: isOpen,
        ...(reply?.answers ? { answers: reply.answers } : {}),
      };
      rounds.push(liveRound);
      roundByCallId.set(callId, liveRound);
    }
  }

  return rounds;
}

/** Format a compact one-line summary for a past decided Q&A round. */
export function summarizeDecidedRound(round: SessionQaRound): string {
  if (round.status === 'cancelled') {
    return `第 ${round.roundIndex} 轮已取消`;
  }
  const answers = round.answers ?? [];
  if (answers.length === 0) {
    return `第 ${round.roundIndex} 轮已记录（${round.questions.length} 题）`;
  }
  const parts = round.questions.map((q, idx) => {
    const ans = answers.find((a) => a.id === q.id);
    const text = ans
      ? [...ans.selected, ...(ans.custom?.trim() ? [ans.custom.trim()] : [])].join(' / ')
      : '';
    return `Q${idx + 1}：${text || '跳过'}`;
  });
  return `第 ${round.roundIndex} 轮：${parts.join('；')}`;
}
