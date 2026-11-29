/**
 * Discovery Questionnaire (`/to-questionnaire`) protocol contract, lifecycle state machine,
 * Markdown serializer, and response parser (Spec #33, Ticket #47, ADR-0002, ADR-0003).
 *
 * Guarantees:
 * - Strict status progression: drafted -> sent -> returned -> processed
 * - Response parsing extracts confirmed facts & unanswered gaps ONLY; never mutates work items
 * - Promotion proposals require explicit human click to backfill/resolve decisions, advance triage,
 *   or append dated entries to Workspace Wiki
 * - Strictly isolated from append-only human & hypothesis ledgers (ADR-0002)
 */
import { serializeMarkdownFrontmatter } from './frontmatter.mjs';
import {
  SLUG_RE,
  WORK_ITEM_ID_RE,
  isWorkItemKind,
  phytoryWorkBasePath,
  slugifyWorkItemTitle,
} from './phytory-work-contract.mjs';

export const QUESTIONNAIRE_SCHEMA_VERSION = 'phytory-questionnaire/1';
export const QUESTIONNAIRE_API_BASE = `${phytoryWorkBasePath()}/questionnaires`;
export const QUESTIONNAIRE_STATUSES = Object.freeze(['drafted', 'sent', 'returned', 'processed']);
export const QUESTIONNAIRE_PROMOTION_ACTIONS = Object.freeze([
  'decision_backfill',
  'decision_resolve',
  'triage_advance',
  'wiki_append',
]);

const STATUS_TRANSITIONS = Object.freeze({
  drafted: new Set(['sent']),
  sent: new Set(['returned']),
  returned: new Set(['processed']),
  processed: new Set([]),
});

const UNANSWERED_PATTERNS = [
  /^$/,
  /^(?:无|暂无|未知|不清楚|不确定|待确认|待查|待补充|跳过|略)$/i,
  /^(?:tbd|todo|n\/a|na|unknown|unsure|pending|skip|\?+|-+)$/i,
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function phytoryQuestionnaireBasePath(mountPrefix = '/thoughtdag') {
  return `${phytoryWorkBasePath(mountPrefix)}/questionnaires`;
}

export function isValidQuestionnaireStatus(status) {
  return typeof status === 'string' && QUESTIONNAIRE_STATUSES.includes(status);
}

export function isValidQuestionnaireTransition(fromStatus, toStatus) {
  if (!isValidQuestionnaireStatus(fromStatus) || !isValidQuestionnaireStatus(toStatus)) {
    return false;
  }
  return STATUS_TRANSITIONS[fromStatus].has(toStatus);
}

export function validateQuestionnaireDraft(input) {
  if (!isPlainObject(input)) {
    return { ok: false, error: '发现问卷草稿必须是对象' };
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) {
    return { ok: false, error: '请填写发现问卷标题' };
  }
  const recipient = typeof input.recipient === 'string' ? input.recipient.trim() : '';
  if (!recipient) {
    return { ok: false, error: '请写明收件人或合作者对象' };
  }
  const goal = typeof input.goal === 'string' ? input.goal.trim() : '';
  if (!goal) {
    return { ok: false, error: '请写明本次征询要拍板的决策或要核实的事实' };
  }

  let slug = typeof input.slug === 'string' && input.slug.trim()
    ? input.slug.trim().toLowerCase()
    : slugifyWorkItemTitle(title, 'questionnaire');
  if (!SLUG_RE.test(slug)) {
    slug = slugifyWorkItemTitle(slug, 'questionnaire');
  }

  const workItemId = typeof input.workItemId === 'string' && input.workItemId.trim()
    ? input.workItemId.trim()
    : null;
  if (workItemId && !WORK_ITEM_ID_RE.test(workItemId)) {
    return { ok: false, error: '关联工作项 ID 格式不合法' };
  }

  const workItemKind = typeof input.workItemKind === 'string' && isWorkItemKind(input.workItemKind)
    ? input.workItemKind
    : null;

  const sourceNodeId = typeof input.sourceNodeId === 'string' && input.sourceNodeId.trim()
    ? input.sourceNodeId.trim()
    : null;

  const contextSummary = typeof input.contextSummary === 'string'
    ? input.contextSummary.trim()
    : '';

  const rawQuestions = Array.isArray(input.questions) ? input.questions : [];
  if (rawQuestions.length === 0) {
    return { ok: false, error: '发现问卷至少需要包含 1 个具体问题' };
  }
  if (rawQuestions.length > 12) {
    return { ok: false, error: '发现问卷问题数量不应超过 12 条，请聚焦核心缺口' };
  }

  const questions = [];
  const seenIds = new Set();
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const entry = rawQuestions[i];
    const prompt = typeof entry === 'string'
      ? entry.trim()
      : (isPlainObject(entry) && typeof entry.prompt === 'string' ? entry.prompt.trim() : '');
    if (!prompt) {
      return { ok: false, error: `第 ${i + 1} 个问题内容不能为空` };
    }
    const rawId = isPlainObject(entry) && typeof entry.id === 'string' && entry.id.trim()
      ? entry.id.trim().toLowerCase()
      : `q${i + 1}`;
    const qId = seenIds.has(rawId) ? `q${i + 1}` : rawId;
    seenIds.add(qId);
    const context = isPlainObject(entry) && typeof entry.context === 'string' && entry.context.trim()
      ? entry.context.trim()
      : undefined;
    const required = isPlainObject(entry) && typeof entry.required === 'boolean'
      ? entry.required
      : true;
    questions.push({
      id: qId,
      prompt,
      required,
      ...(context ? { context } : {}),
    });
  }

  const interviewRounds = Number.isInteger(input.interviewRounds)
    ? Math.max(1, Math.min(2, input.interviewRounds))
    : 1;

  const status = isValidQuestionnaireStatus(input.status) ? input.status : 'drafted';

  return {
    ok: true,
    value: {
      schemaVersion: QUESTIONNAIRE_SCHEMA_VERSION,
      slug,
      title,
      recipient,
      goal,
      status,
      workItemId,
      workItemKind,
      sourceNodeId,
      contextSummary,
      interviewRounds,
      questions,
    },
  };
}

export function buildQuestionnaireExportText(record) {
  const lines = [
    `# ${record.title}`,
    '',
    `- 收件人：${record.recipient}`,
    `- 征询目标：${record.goal}`,
    ...(record.workItemId ? [`- 关联工作项：\`${record.workItemId}\``] : []),
    '',
  ];
  if (record.contextSummary) {
    lines.push('## 背景说明', '', record.contextSummary, '');
  }
  lines.push(
    '## 请协助确认以下问题',
    '',
    '请直接按题号回复（如 `Q1: ...`）；暂无法确认的项目可填「待确认」。',
    '',
  );
  record.questions.forEach((q, idx) => {
    const label = `Q${idx + 1}`;
    lines.push(`### ${label}. ${q.prompt}${q.required === false ? '（选填）' : ''}`);
    if (q.context) {
      lines.push(`> 补充说明：${q.context}`);
    }
    lines.push('', `${label}: `, '');
  });
  return lines.join('\n').trimEnd() + '\n';
}

export function buildQuestionnaireMarkdown(record, extras = {}) {
  const createdAt = typeof extras.createdAt === 'string' ? extras.createdAt : new Date().toISOString();
  const updatedAt = typeof extras.updatedAt === 'string' ? extras.updatedAt : createdAt;
  const frontmatter = {
    schema_version: QUESTIONNAIRE_SCHEMA_VERSION,
    slug: record.slug,
    title: record.title,
    status: record.status ?? 'drafted',
    recipient: record.recipient,
    goal: record.goal,
    interview_rounds: record.interviewRounds ?? 1,
    ...(record.workItemId ? { work_item_id: record.workItemId, work_item_ids: [record.workItemId] } : {}),
    ...(record.workItemKind ? { work_item_kind: record.workItemKind } : {}),
    ...(record.sourceNodeId ? { source_node_id: record.sourceNodeId } : {}),
    ...(record.contextSummary ? { context_summary: record.contextSummary } : {}),
    questions: record.questions.map((q) => ({
      id: q.id,
      prompt: q.prompt,
      required: q.required !== false,
      ...(q.context ? { context: q.context } : {}),
    })),
    ...(Array.isArray(extras.facts) ? { parsed_facts: extras.facts } : {}),
    ...(Array.isArray(extras.gaps) ? { parsed_gaps: extras.gaps } : {}),
    ...(Array.isArray(extras.appliedPromotions) ? { applied_promotions: extras.appliedPromotions } : {}),
    created_at: createdAt,
    updated_at: updatedAt,
  };

  const bodyParts = [buildQuestionnaireExportText(record).trimEnd()];

  if (typeof extras.responseText === 'string' && extras.responseText.trim()) {
    bodyParts.push('', '## 回收填答原文', '', extras.responseText.trim());
  }

  if (Array.isArray(extras.facts) && extras.facts.length > 0) {
    bodyParts.push('', '## 解析出的已确认事实', '');
    for (const fact of extras.facts) {
      bodyParts.push(`- **${fact.questionId.toUpperCase()}**：${fact.summary}`);
    }
  }

  if (Array.isArray(extras.gaps) && extras.gaps.length > 0) {
    bodyParts.push('', '## 仍未回答的留白', '');
    for (const gap of extras.gaps) {
      bodyParts.push(`- **${gap.questionId.toUpperCase()}**：${gap.prompt}（${gap.reason}）`);
    }
  }

  if (Array.isArray(extras.appliedPromotions) && extras.appliedPromotions.length > 0) {
    bodyParts.push('', '## 已执行的显式升格记录', '');
    for (const promo of extras.appliedPromotions) {
      bodyParts.push(`- ${promo.appliedAt} · \`${promo.action}\` → ${promo.targetPath}`);
    }
  }

  return serializeMarkdownFrontmatter(frontmatter, `${bodyParts.join('\n')}\n`);
}

function isUnansweredValue(text) {
  const clean = text.trim();
  return UNANSWERED_PATTERNS.some((re) => re.test(clean));
}

function extractAnswersByQuestion(questions, responseText) {
  const answerMap = new Map();
  const normalized = String(responseText ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  let currentIndex = -1;
  const buffers = new Map();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    // Match "Q1: ...", "Q1. ...", "A1: ...", "1. ...", "1) ...", "### Q1 ..."
    const headerMatch = line.match(/^(?:#{1,6}\s*)?(?:[QqAa](\d+)|(\d+)[.)、])\s*[:：\-—]?\s*(.*)$/);
    if (headerMatch) {
      const idx = Number.parseInt(headerMatch[1] ?? headerMatch[2], 10) - 1;
      if (idx >= 0 && idx < questions.length) {
        currentIndex = idx;
        const remainder = (headerMatch[3] ?? '').trim();
        const prev = buffers.get(idx) ?? [];
        // Ignore if remainder is literally the question prompt itself
        if (remainder && remainder !== questions[idx].prompt && !remainder.startsWith(questions[idx].prompt)) {
          prev.push(remainder);
        }
        buffers.set(idx, prev);
        continue;
      }
    }
    if (currentIndex >= 0 && line) {
      if (line.startsWith('> 补充说明：')) continue;
      const prev = buffers.get(currentIndex) ?? [];
      prev.push(line);
      buffers.set(currentIndex, prev);
    }
  }

  for (let i = 0; i < questions.length; i += 1) {
    const joined = (buffers.get(i) ?? []).join(' ').trim();
    if (joined) {
      answerMap.set(questions[i].id, joined);
    }
  }

  // Fallback: if no numbered answers matched but free-form paragraphs exist, map non-empty lines sequentially.
  if (answerMap.size === 0 && normalized.trim()) {
    const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < Math.min(questions.length, nonEmpty.length); i += 1) {
      answerMap.set(questions[i].id, nonEmpty[i]);
    }
  }

  return answerMap;
}

/**
 * Pure response parser: extracts confirmed facts, unanswered gaps, and suggested explicit-promotion
 * proposals. Never mutates any work item or wiki file.
 */
export function parseQuestionnaireResponse({
  questions = [],
  responseText = '',
  workItemId = null,
  workItemKind = null,
  recipient = '',
} = {}) {
  const answerMap = extractAnswersByQuestion(questions, responseText);
  const facts = [];
  const gaps = [];

  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    const answer = answerMap.get(q.id) ?? '';
    if (!answer || isUnansweredValue(answer)) {
      gaps.push({
        questionId: q.id,
        prompt: q.prompt,
        required: q.required !== false,
        reason: answer ? `对方标注「${answer}」` : '回执中未提供回答',
      });
    } else {
      facts.push({
        questionId: q.id,
        prompt: q.prompt,
        answer,
        summary: `${q.prompt} → ${answer}`,
        source: recipient ? `发现问卷回执（${recipient}）` : '发现问卷回执',
      });
    }
  }

  const promotionProposals = [];
  if (workItemId && workItemKind === 'decision') {
    promotionProposals.push({
      action: 'decision_backfill',
      label: '回填事实到决策票',
      targetWorkItemId: workItemId,
      description: '将已确认事实追加写入关联决策票正文，保留当前开放状态供继续核对。',
    });
    promotionProposals.push({
      action: 'decision_resolve',
      label: '回填并结案决策票',
      targetWorkItemId: workItemId,
      description: '将已确认事实写入关联决策票并将状态更新为已决（resolved）。',
    });
  } else if (workItemId && workItemKind === 'triage') {
    promotionProposals.push({
      action: 'triage_advance',
      label: '写入接诊备注并推进状态',
      targetWorkItemId: workItemId,
      suggestedState: gaps.some((g) => g.required) ? 'ready-for-human' : 'ready-for-agent',
      description: '在关联接诊单追加结构化 Triage Notes，并将状态从 needs-info 推进到可执行状态。',
    });
  } else if (workItemId) {
    promotionProposals.push({
      action: 'decision_backfill',
      label: '回填事实到关联工作项',
      targetWorkItemId: workItemId,
      description: '将已确认事实追加写入关联工作项正文，不改动其当前状态。',
    });
  }

  if (facts.length > 0) {
    promotionProposals.push({
      action: 'wiki_append',
      label: '沉淀为工作区百科日期条目',
      suggestedTopic: 'collaborator-findings',
      description: '按倒序日期格式（## YYYY-MM-DD — 摘要）追加写入工作区百科，并附带版本锚点。',
    });
  }

  return {
    facts,
    gaps,
    promotionProposals,
    mutatedWorkItems: false,
  };
}
