/**
 * Host-side Discovery Questionnaire (`/to-questionnaire`) store & HTTP routes
 * (`/thoughtdag/api/phytory/questionnaires/*`, Spec #33, Ticket #47, ADR-0002, ADR-0003).
 *
 * Guarantees:
 * - Persists questionnaires under `.phytory/artifacts/questionnaires/<slug>.md` via atomic writes
 * - Enforces `drafted -> sent -> returned -> processed` lifecycle
 * - Response parsing extracts facts & gaps ONLY — never silently mutates any work item or wiki
 * - Explicit promotion buttons atomically backfill/resolve decisions, advance triage items,
 *   or append dated entries with version anchors into `.phytory/wiki/<topic>.md`
 * - Zero writes to append-only human & hypothesis ledgers (ADR-0002)
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import {
  parseMarkdownFrontmatter,
  serializeMarkdownFrontmatter,
} from '../../packages/workbench-protocols/src/frontmatter.mjs';
import {
  QUESTIONNAIRE_PROMOTION_ACTIONS,
  buildQuestionnaireExportText,
  buildQuestionnaireMarkdown,
  isValidQuestionnaireStatus,
  isValidQuestionnaireTransition,
  parseQuestionnaireResponse,
  phytoryQuestionnaireBasePath,
  validateQuestionnaireDraft,
} from '../../packages/workbench-protocols/src/phytory-questionnaire-contract.mjs';
import {
  SLUG_RE,
  TRIAGE_STATES,
  WORK_ITEM_ID_RE,
  slugifyWorkItemTitle,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs';
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  sha256Text,
  updateWorkItem,
  withSerialLock,
} from './phytory-store.mjs';

const MAX_JSON_BODY = 1024 * 1024;
const QUESTIONNAIRES_REL_DIR = ['.phytory', 'artifacts', 'questionnaires'];

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_JSON_BODY) fail(413, '请求体过大');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(400, '请求体不是合法的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象');
  }
  return parsed;
}

function validateWorkspaceId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    fail(400, '无效的 workspaceId');
  }
  return raw.trim();
}

function validateSlug(raw) {
  const slug = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!slug || !SLUG_RE.test(slug)) {
    fail(400, '无效的发现问卷标识');
  }
  return slug;
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry');
  if (!registry || typeof registry.get !== 'function') {
    fail(503, '工作区注册表不可用');
  }
  const workspace = registry.get(workspaceId);
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    fail(404, `未找到本地工作区：${workspaceId}`);
  }
  return workspace;
}

function extractResponseSection(body) {
  const marker = '## 回收填答原文';
  const start = body.indexOf(marker);
  if (start === -1) return '';
  const after = body.slice(start + marker.length).replace(/^\r?\n+/, '');
  const nextHeading = after.search(/\n## /);
  return (nextHeading === -1 ? after : after.slice(0, nextHeading)).trim();
}

function extractFallbackQuestionsFromBody(body) {
  if (typeof body !== 'string' || !body.trim()) return [];
  const out = [];
  const lines = body.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const numbered = /^(\d+)\.\s+(.+)$/.exec(line);
    if (numbered && numbered[2].trim()) {
      out.push({
        id: `q${out.length + 1}`,
        prompt: numbered[2].trim(),
        required: true,
      });
      continue;
    }
    const heading = /^###\s+Q(\d+)\.\s+(.+)$/i.exec(line);
    if (heading && heading[2].trim()) {
      out.push({
        id: `q${heading[1]}`,
        prompt: heading[2].trim().replace(/（选填）$/, '').trim(),
        required: !heading[2].includes('（选填）'),
      });
    }
  }
  return out;
}

function recordFromParsedFile(fm, body, relativePath, etag) {
  const structuredQuestions = Array.isArray(fm.questions)
    ? fm.questions
      .filter((q) => q && typeof q === 'object' && typeof q.prompt === 'string')
      .map((q, idx) => ({
        id: typeof q.id === 'string' && q.id.trim() ? q.id.trim() : `q${idx + 1}`,
        prompt: q.prompt.trim(),
        required: q.required !== false,
        ...(typeof q.context === 'string' && q.context.trim() ? { context: q.context.trim() } : {}),
      }))
    : [];
  const questions = structuredQuestions.length > 0
    ? structuredQuestions
    : extractFallbackQuestionsFromBody(body);

  const status = isValidQuestionnaireStatus(fm.status) ? fm.status : 'drafted';
  const workItemIds = [];
  if (typeof fm.work_item_id === 'string' && fm.work_item_id.trim()) {
    workItemIds.push(fm.work_item_id.trim());
  }
  if (Array.isArray(fm.work_item_ids)) {
    for (const rawId of fm.work_item_ids) {
      if (typeof rawId === 'string' && rawId.trim() && !workItemIds.includes(rawId.trim())) {
        workItemIds.push(rawId.trim());
      }
    }
  }
  if (typeof fm.source_triage_id === 'string' && fm.source_triage_id.trim() && !workItemIds.includes(fm.source_triage_id.trim())) {
    workItemIds.push(fm.source_triage_id.trim());
  }
  const workItemId = workItemIds[0] ?? null;
  const workItemKind = typeof fm.work_item_kind === 'string' && fm.work_item_kind.trim()
    ? fm.work_item_kind.trim()
    : (fm.source_triage_id || workItemId?.startsWith('tri-') ? 'triage' : null);
  const responseText = extractResponseSection(body);
  const facts = Array.isArray(fm.parsed_facts) ? fm.parsed_facts : [];
  const gaps = Array.isArray(fm.parsed_gaps) ? fm.parsed_gaps : [];
  const appliedPromotions = Array.isArray(fm.applied_promotions) ? fm.applied_promotions : [];

  const record = {
    schemaVersion: 'phytory-questionnaire/1',
    slug: typeof fm.slug === 'string' && fm.slug.trim() ? fm.slug.trim() : basename(relativePath, '.md'),
    title: typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : basename(relativePath, '.md'),
    recipient: typeof fm.recipient === 'string' ? fm.recipient : '',
    goal: typeof fm.goal === 'string' ? fm.goal : '',
    status,
    workItemId,
    workItemIds,
    workItemKind,
    sourceNodeId: typeof fm.source_node_id === 'string' ? fm.source_node_id : null,
    contextSummary: typeof fm.context_summary === 'string' ? fm.context_summary : '',
    interviewRounds: Number.isInteger(fm.interview_rounds) ? fm.interview_rounds : 1,
    questions,
    relativePath,
    responseText,
    facts,
    gaps,
    appliedPromotions,
    createdAt: typeof fm.created_at === 'string' ? fm.created_at : undefined,
    updatedAt: typeof fm.updated_at === 'string' ? fm.updated_at : undefined,
    etag,
  };

  if (status === 'returned' || status === 'processed') {
    const parsed = parseQuestionnaireResponse({
      questions: record.questions,
      responseText: record.responseText,
      workItemId: record.workItemId,
      workItemKind: record.workItemKind,
      recipient: record.recipient,
    });
    record.promotionProposals = parsed.promotionProposals;
    if (record.facts.length === 0 && parsed.facts.length > 0) record.facts = parsed.facts;
    if (record.gaps.length === 0 && parsed.gaps.length > 0) record.gaps = parsed.gaps;
  } else {
    record.promotionProposals = [];
  }

  return record;
}

export async function listQuestionnaires(workspaceRoot, { workItemId } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const dirPath = join(workspaceReal, ...QUESTIONNAIRES_REL_DIR);
  if (!existsSync(dirPath)) return [];
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink() || extname(entry.name).toLowerCase() !== '.md') continue;
    const relParts = [...QUESTIONNAIRES_REL_DIR, entry.name];
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, relParts);
    const raw = await readFile(targetPath, 'utf8');
    const parsed = parseMarkdownFrontmatter(raw);
    if (!parsed.ok) continue;
    const rec = recordFromParsedFile(parsed.frontmatter, parsed.body, relParts.join('/'), sha256Text(raw));
    if (workItemId && rec.workItemId !== workItemId && !rec.workItemIds.includes(workItemId)) continue;
    out.push(rec);
  }
  out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.slug.localeCompare(b.slug));
  return out;
}

export async function readQuestionnaire(workspaceRoot, rawSlug) {
  const slug = validateSlug(rawSlug);
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const relParts = [...QUESTIONNAIRES_REL_DIR, `${slug}.md`];
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, relParts);
  const st = await stat(targetPath).catch(() => null);
  if (!st?.isFile()) {
    fail(404, `未找到发现问卷：${slug}`);
  }
  const raw = await readFile(targetPath, 'utf8');
  const parsed = parseMarkdownFrontmatter(raw);
  if (!parsed.ok) {
    fail(409, `发现问卷 Frontmatter 解析异常（第 ${parsed.error.line} 行）`);
  }
  return recordFromParsedFile(parsed.frontmatter, parsed.body, relParts.join('/'), sha256Text(raw));
}

export async function createQuestionnaire(workspaceRoot, input) {
  const validated = validateQuestionnaireDraft(input);
  if (!validated.ok) fail(400, validated.error);

  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot);
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const draft = validated.value;

  // Resolve linked workItemKind if workItemId was given without explicit kind
  if (draft.workItemId && !draft.workItemKind) {
    const truth = await scanPhytoryTruth(workspaceReal);
    const matched = truth.workItems.find((item) => item.id === draft.workItemId);
    if (matched) {
      draft.workItemKind = matched.kind;
    }
  }

  const lockKey = `questionnaire:${workspaceReal}:${draft.slug}`;
  return withSerialLock(lockKey, async () => {
    let finalSlug = draft.slug;
    let relParts = [...QUESTIONNAIRES_REL_DIR, `${finalSlug}.md`];
    if (existsSync(join(workspaceReal, ...relParts))) {
      let suffix = 2;
      while (existsSync(join(workspaceReal, ...QUESTIONNAIRES_REL_DIR, `${draft.slug}-${suffix}.md`))) {
        suffix += 1;
      }
      finalSlug = `${draft.slug}-${suffix}`;
      relParts = [...QUESTIONNAIRES_REL_DIR, `${finalSlug}.md`];
    }

    const nowIso = new Date().toISOString();
    const record = { ...draft, slug: finalSlug, status: 'drafted' };
    const markdown = buildQuestionnaireMarkdown(record, { createdAt: nowIso, updatedAt: nowIso });
    await atomicWriteText(workspaceReal, relParts, markdown);
    const saved = await readQuestionnaire(workspaceReal, finalSlug);
    return {
      questionnaire: saved,
      exportMarkdown: buildQuestionnaireExportText(saved),
    };
  });
}

export async function updateQuestionnaireStatus(workspaceRoot, rawSlug, nextStatus) {
  const slug = validateSlug(rawSlug);
  if (!isValidQuestionnaireStatus(nextStatus)) {
    fail(400, `无效的问卷状态：${String(nextStatus)}`);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const lockKey = `questionnaire:${workspaceReal}:${slug}`;

  return withSerialLock(lockKey, async () => {
    const current = await readQuestionnaire(workspaceReal, slug);
    if (current.status === nextStatus) {
      return {
        questionnaire: current,
        exportMarkdown: buildQuestionnaireExportText(current),
      };
    }
    if (!isValidQuestionnaireTransition(current.status, nextStatus)) {
      fail(409, `问卷状态不能从 ${current.status} 直接切到 ${nextStatus}`);
    }
    const updatedAt = new Date().toISOString();
    const nextRecord = { ...current, status: nextStatus };
    const markdown = buildQuestionnaireMarkdown(nextRecord, {
      responseText: current.responseText,
      facts: current.facts,
      gaps: current.gaps,
      appliedPromotions: current.appliedPromotions,
      createdAt: current.createdAt,
      updatedAt,
    });
    await atomicWriteText(workspaceReal, [...QUESTIONNAIRES_REL_DIR, `${slug}.md`], markdown);
    const saved = await readQuestionnaire(workspaceReal, slug);
    return {
      questionnaire: saved,
      exportMarkdown: buildQuestionnaireExportText(saved),
    };
  });
}

/**
 * Record returned collaborator reply and parse facts + gaps.
 * Strictly NEVER modifies any work item or wiki file.
 */
export async function submitQuestionnaireResponse(workspaceRoot, rawSlug, responseText) {
  const slug = validateSlug(rawSlug);
  const text = typeof responseText === 'string' ? responseText.trim() : '';
  if (!text) fail(400, '请粘贴或上传外部合作者的回收填答内容');

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const lockKey = `questionnaire:${workspaceReal}:${slug}`;

  return withSerialLock(lockKey, async () => {
    const current = await readQuestionnaire(workspaceReal, slug);
    const parsed = parseQuestionnaireResponse({
      questions: current.questions,
      responseText: text,
      workItemId: current.workItemId,
      workItemKind: current.workItemKind,
      recipient: current.recipient,
    });
    const nextStatus = current.status === 'processed' ? 'processed' : 'returned';
    const updatedAt = new Date().toISOString();
    const nextRecord = { ...current, status: nextStatus };
    const markdown = buildQuestionnaireMarkdown(nextRecord, {
      responseText: text,
      facts: parsed.facts,
      gaps: parsed.gaps,
      appliedPromotions: current.appliedPromotions,
      createdAt: current.createdAt,
      updatedAt,
    });
    await atomicWriteText(workspaceReal, [...QUESTIONNAIRES_REL_DIR, `${slug}.md`], markdown);
    const saved = await readQuestionnaire(workspaceReal, slug);
    return {
      questionnaire: saved,
      parsed,
    };
  });
}

function formatFactsBlock(questionnaire, selectedFacts, gaps) {
  const lines = [
    `来源：发现问卷「${questionnaire.title}」（\`${questionnaire.relativePath}\`，收件人：${questionnaire.recipient}）`,
  ];
  if (selectedFacts.length > 0) {
    lines.push('已确认事实：');
    for (const fact of selectedFacts) {
      lines.push(`- ${fact.summary}`);
    }
  }
  if (gaps.length > 0) {
    lines.push('仍待后续核实的留白：');
    for (const gap of gaps) {
      lines.push(`- ${gap.prompt}（${gap.reason}）`);
    }
  }
  return lines.join('\n');
}

async function appendWikiDatedEntry(workspaceReal, { topic, summary, factsBlock, workItemIds }) {
  const cleanTopic = slugifyWorkItemTitle(topic || 'collaborator-findings', 'collaborator-findings');
  const relParts = ['.phytory', 'wiki', `${cleanTopic}.md`];
  const lockKey = `wiki:${workspaceReal}:${cleanTopic}`;

  return withSerialLock(lockKey, async () => {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, relParts);
    const gitInfo = await getWorkspaceGitInfo(workspaceReal);
    const today = new Date().toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();
    const heading = `## ${today} — ${summary}`;
    const entryBlock = `${heading}\n\n${factsBlock}\n`;

    let nextFm;
    let nextBody;
    if (existsSync(targetPath)) {
      const existingRaw = await readFile(targetPath, 'utf8');
      const parsed = parseMarkdownFrontmatter(existingRaw);
      if (!parsed.ok) {
        fail(409, `目标百科页面 Frontmatter 已损坏（第 ${parsed.error.line} 行），拒绝覆盖`);
      }
      nextFm = structuredClone(parsed.frontmatter);
      nextFm.status = 'current';
      nextFm.updated_at = nowIso;
      const anchors = (nextFm.anchors && typeof nextFm.anchors === 'object' && !Array.isArray(nextFm.anchors))
        ? structuredClone(nextFm.anchors)
        : {};
      if (gitInfo.isGitRepo && gitInfo.gitHead) {
        anchors.git_commit = gitInfo.gitHead;
      }
      const prevIds = Array.isArray(anchors.work_item_ids) ? anchors.work_item_ids : [];
      anchors.work_item_ids = [...new Set([...prevIds, ...workItemIds])].sort();
      nextFm.anchors = anchors;

      // Insert reverse-chronologically right after the H1 title (or at top)
      const bodyLines = parsed.body.trimStart().split('\n');
      if (bodyLines[0]?.startsWith('# ')) {
        const titleLine = bodyLines[0];
        const rest = bodyLines.slice(1).join('\n').trimStart();
        nextBody = rest ? `${titleLine}\n\n${entryBlock}\n${rest}\n` : `${titleLine}\n\n${entryBlock}`;
      } else {
        nextBody = `${entryBlock}\n${parsed.body.trimStart()}\n`;
      }
    } else {
      const anchors = {
        ...(gitInfo.isGitRepo && gitInfo.gitHead ? { git_commit: gitInfo.gitHead } : {}),
        work_item_ids: [...new Set(workItemIds)].sort(),
      };
      nextFm = {
        title: summary || cleanTopic,
        status: 'current',
        anchors,
        updated_at: nowIso,
      };
      nextBody = `# ${nextFm.title}\n\n${entryBlock}`;
    }

    const serialized = serializeMarkdownFrontmatter(nextFm, nextBody);
    await atomicWriteText(workspaceReal, relParts, serialized);

    // Ensure wiki/index.md links this topic page
    const indexParts = ['.phytory', 'wiki', 'index.md'];
    const indexPath = join(workspaceReal, ...indexParts);
    if (existsSync(indexPath)) {
      const indexRaw = await readFile(indexPath, 'utf8');
      const linkNeedle = `${cleanTopic}.md`;
      if (!indexRaw.includes(linkNeedle)) {
        const updatedIndex = `${indexRaw.trimEnd()}\n- [${nextFm.title}](./${cleanTopic}.md)（更新于 ${today}）\n`;
        await atomicWriteText(workspaceReal, indexParts, updatedIndex);
      }
    }

    return {
      slug: cleanTopic,
      relativePath: relParts.join('/'),
      heading,
    };
  });
}

/**
 * Execute an explicit human-triggered promotion from a returned questionnaire.
 */
export async function promoteQuestionnaireResult(workspaceRoot, rawSlug, input) {
  const slug = validateSlug(rawSlug);
  const action = typeof input?.action === 'string' ? input.action.trim() : '';
  if (!QUESTIONNAIRE_PROMOTION_ACTIONS.includes(action)) {
    fail(400, `不支持的显式升格动作：${String(action)}`);
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const lockKey = `questionnaire:${workspaceReal}:${slug}`;

  return withSerialLock(lockKey, async () => {
    const current = await readQuestionnaire(workspaceReal, slug);
    if (current.status !== 'returned' && current.status !== 'processed') {
      fail(409, '请先回收并解析合作者填答，再执行显式升格');
    }

    const selectedQuestionIds = Array.isArray(input.factQuestionIds) && input.factQuestionIds.length > 0
      ? new Set(input.factQuestionIds.map((id) => String(id)))
      : null;
    const selectedFacts = selectedQuestionIds
      ? (current.facts ?? []).filter((f) => selectedQuestionIds.has(f.questionId))
      : (current.facts ?? []);
    if (selectedFacts.length === 0) {
      fail(400, '没有可升格的已确认事实，请先核对回收填答内容');
    }

    const factsBlock = formatFactsBlock(current, selectedFacts, current.gaps ?? []);
    const nowIso = new Date().toISOString();
    const today = nowIso.slice(0, 10);

    let updatedWorkItem = null;
    let wikiPage = null;
    let targetPath = '';
    let targetWorkItemId = null;
    let summary = '';

    if (action === 'decision_backfill' || action === 'decision_resolve') {
      const workItemId = typeof input.targetWorkItemId === 'string' && input.targetWorkItemId.trim()
        ? input.targetWorkItemId.trim()
        : current.workItemId;
      if (!workItemId || !WORK_ITEM_ID_RE.test(workItemId)) {
        fail(400, '缺少目标决策票或工作项 ID');
      }
      const truth = await scanPhytoryTruth(workspaceReal);
      const targetItem = truth.workItems.find((item) => item.id === workItemId);
      if (!targetItem) {
        fail(404, `未找到目标工作项：${workItemId}`);
      }
      if (action === 'decision_resolve' && targetItem.kind !== 'decision') {
        fail(400, '仅决策票支持直接结案为 resolved');
      }
      const appendedSection = `\n\n## 发现问卷回填（${today}）\n\n${factsBlock}\n`;
      const nextBody = `${targetItem.body.trimEnd()}${appendedSection}`;
      updatedWorkItem = await updateWorkItem(workspaceReal, workItemId, {
        expectedEtag: targetItem.etag,
        body: nextBody,
        ...(action === 'decision_resolve' ? { state: 'resolved' } : {}),
      });
      targetPath = updatedWorkItem.relativePath;
      targetWorkItemId = updatedWorkItem.id;
      summary = action === 'decision_resolve'
        ? `回填 ${selectedFacts.length} 条事实并结案决策票 ${updatedWorkItem.id}`
        : `回填 ${selectedFacts.length} 条事实到 ${updatedWorkItem.id}`;
    } else if (action === 'triage_advance') {
      const workItemId = typeof input.targetWorkItemId === 'string' && input.targetWorkItemId.trim()
        ? input.targetWorkItemId.trim()
        : current.workItemId;
      if (!workItemId || !WORK_ITEM_ID_RE.test(workItemId)) {
        fail(400, '缺少目标接诊单 ID');
      }
      const truth = await scanPhytoryTruth(workspaceReal);
      const targetItem = truth.workItems.find((item) => item.id === workItemId);
      if (!targetItem) {
        fail(404, `未找到目标接诊单：${workItemId}`);
      }
      if (targetItem.kind !== 'triage') {
        fail(400, '目标工作项不是接诊单，无法执行接诊状态推进');
      }
      const nextState = typeof input.nextState === 'string' && TRIAGE_STATES.includes(input.nextState)
        ? input.nextState
        : 'ready-for-agent';
      const triageNote = `\n\n## Triage Notes（${today}）\n\n${factsBlock}\n`;
      const nextBody = `${targetItem.body.trimEnd()}${triageNote}`;
      updatedWorkItem = await updateWorkItem(workspaceReal, workItemId, {
        expectedEtag: targetItem.etag,
        state: nextState,
        body: nextBody,
      });
      targetPath = updatedWorkItem.relativePath;
      targetWorkItemId = updatedWorkItem.id;
      summary = `写入接诊备注并将 ${updatedWorkItem.id} 推进至 ${nextState}`;
    } else if (action === 'wiki_append') {
      const topic = typeof input.wikiTopic === 'string' && input.wikiTopic.trim()
        ? input.wikiTopic.trim()
        : 'collaborator-findings';
      const entrySummary = typeof input.summary === 'string' && input.summary.trim()
        ? input.summary.trim()
        : current.title;
      wikiPage = await appendWikiDatedEntry(workspaceReal, {
        topic,
        summary: entrySummary,
        factsBlock,
        workItemIds: current.workItemId ? [current.workItemId] : [],
      });
      targetPath = wikiPage.relativePath;
      summary = `追加日期条目到工作区百科 ${wikiPage.relativePath}`;
    }

    const appliedPromotions = [
      ...(current.appliedPromotions ?? []),
      {
        action,
        targetPath,
        targetWorkItemId,
        appliedAt: nowIso,
        summary,
      },
    ];
    const nextRecord = { ...current, status: 'processed' };
    const markdown = buildQuestionnaireMarkdown(nextRecord, {
      responseText: current.responseText,
      facts: current.facts,
      gaps: current.gaps,
      appliedPromotions,
      createdAt: current.createdAt,
      updatedAt: nowIso,
    });
    await atomicWriteText(workspaceReal, [...QUESTIONNAIRES_REL_DIR, `${slug}.md`], markdown);
    const saved = await readQuestionnaire(workspaceReal, slug);
    return {
      questionnaire: saved,
      promotion: appliedPromotions[appliedPromotions.length - 1],
      ...(updatedWorkItem ? { updatedWorkItem } : {}),
      ...(wikiPage ? { wikiPage } : {}),
    };
  });
}

export function createPhytoryQuestionnaireHandler(ctx, config = {}) {
  const prefix = phytoryQuestionnaireBasePath(config.mountPrefix);
  const trusted = trustedHostSet(config.trustedHosts);

  const handler = async function handlePhytoryQuestionnaire(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname;

      fence(req, trusted, { requireOriginForNonGet: true });

      // GET /?workspaceId=...&workItemId=...
      if (req.method === 'GET' && (subpath === '/' || subpath === '')) {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const workItemId = url.searchParams.get('workItemId') || undefined;
        const questionnaires = await listQuestionnaires(workspace.path, { workItemId });
        return send(res, 200, { questionnaires });
      }

      // POST / (create draft)
      if (req.method === 'POST' && (subpath === '/' || subpath === '')) {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const result = await createQuestionnaire(workspace.path, body);
        return send(res, 201, result);
      }

      // Routes with /:slug
      const segments = subpath.split('/').filter(Boolean);
      if (segments.length >= 1) {
        const slug = decodeURIComponent(segments[0]);
        const subAction = segments[1] ?? '';

        if (req.method === 'GET' && !subAction) {
          const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
          const workspace = resolveWorkspace(ctx, workspaceId);
          const questionnaire = await readQuestionnaire(workspace.path, slug);
          return send(res, 200, {
            questionnaire,
            exportMarkdown: buildQuestionnaireExportText(questionnaire),
          });
        }

        if (req.method === 'PATCH' && subAction === 'status') {
          const body = await readJsonBody(req);
          const workspaceId = validateWorkspaceId(body.workspaceId);
          const workspace = resolveWorkspace(ctx, workspaceId);
          const result = await updateQuestionnaireStatus(workspace.path, slug, body.status);
          return send(res, 200, result);
        }

        if (req.method === 'POST' && subAction === 'response') {
          const body = await readJsonBody(req);
          const workspaceId = validateWorkspaceId(body.workspaceId);
          const workspace = resolveWorkspace(ctx, workspaceId);
          const result = await submitQuestionnaireResponse(workspace.path, slug, body.responseText);
          return send(res, 200, result);
        }

        if (req.method === 'POST' && subAction === 'promote') {
          const body = await readJsonBody(req);
          const workspaceId = validateWorkspaceId(body.workspaceId);
          const workspace = resolveWorkspace(ctx, workspaceId);
          const result = await promoteQuestionnaireResult(workspace.path, slug, body);
          return send(res, 200, result);
        }
      }

      fail(404, '未找到对应的发现问卷接口');
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details ? error.details : {}),
          },
          error.headers,
        );
      }
      return send(res, 500, { error: '发现问卷宿主服务处理失败' });
    }
  };

  return { handler };
}

export function registerPhytoryQuestionnaire(ctx, config = {}) {
  const prefix = phytoryQuestionnaireBasePath(config.mountPrefix);
  const { handler } = createPhytoryQuestionnaireHandler(ctx, config);
  const mount = () => {
    const unregister = ctx.webServer.register({ kind: 'prefix', path: prefix, handler });
    return () => {
      if (typeof unregister === 'function') unregister();
    };
  };
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory discovery questionnaires');
  }
  return mount();
}
