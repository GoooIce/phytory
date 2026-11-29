/**
 * Writing Trilogy (`writing-fragments`, `writing-beats`, `writing-shape`) pure Markdown
 * contract, Concept Grounding reachability, targeted disk write patcher, and strict
 * `/paper-draft` academic gate isolation (Spec #33, Ticket #49, ADR-0006).
 *
 * Hard boundaries:
 * - Pure Markdown outputs live in user content directories (default `docs/writing/<slug>/`),
 *   strictly forbidden inside `.phytory/work/` or any `.phytory/` internal directory.
 * - Zero mandatory YAML Frontmatter and zero redundant auto-generated TOC markers.
 * - Concept Grounding ledger (`Prerequisites` + `Introduced`) and candidate beat state
 *   stay isolated in `.phytory/runtime/writing/`.
 * - One-way `fan-in` to `/paper-draft` is background narrative reference only and never
 *   satisfies or weakens authoritative evidence, Non-Claims Table, redline header, or
 *   6-layer academic humanizer gates.
 */

export const PHYTORY_WRITING_SCHEMA_VERSION = 1
export const PHYTORY_WRITING_API_BASE = '/thoughtdag/api/phytory/writing'

export const WRITING_TRILOGY_SKILLS = Object.freeze([
  'writing-fragments',
  'writing-beats',
  'writing-shape',
])

export const PAPER_DRAFT_REDLINE_HEADER = '> **内部草稿 · 非 manuscript_export · 对外使用前须真实博士后/课题负责人（PI）复核**'

export const PAPER_DRAFT_ENFORCED_GATES = Object.freeze([
  'authoritative_evidence',
  'non_claims_table',
  'internal_draft_redline_header',
  'six_layer_academic_humanizer',
])

export const WRITING_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

const YAML_FRONTMATTER_RE = /^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/
const AUTO_TOC_RE = /(?:<!--\s*toc\s*-->|\[\[_?toc_?\]\]|^#{1,3}\s+(?:table of contents|目录)\s*$)/im
const PAPER_AUDIT_PATH_RE = /^research\/paper-audits\/[a-z0-9][a-z0-9._-]*\.md$/i
const WRITING_DIR_PATH_RE = /^docs\/writing\/.+\.md$/i
const NON_CLAIMS_HEADING_RE = /^#{1,4}\s+.*(?:非主张边界表|non-claims)/im
const MARKDOWN_TABLE_ROW_RE = /^\|[^\n]+\|\s*\n\|\s*:?-{3,}:?\s*\|/m
const REDLINE_CORE_RE = /内部草稿[\s·•-]+非\s*manuscript_export/i

export function phytoryWritingBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  return `${base}/api/phytory/writing`
}

export function slugifyWritingTitle(raw, fallback = 'untitled') {
  if (typeof raw !== 'string') return fallback
  const ascii = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return ascii || fallback
}

export function defaultFragmentsPath(slug) {
  const clean = WRITING_SLUG_RE.test(String(slug ?? '')) ? String(slug) : slugifyWritingTitle(slug, 'notes')
  return `docs/writing/${clean}/fragments.md`
}

export function defaultDraftPath(slug) {
  const clean = WRITING_SLUG_RE.test(String(slug ?? '')) ? String(slug) : slugifyWritingTitle(slug, 'notes')
  return `docs/writing/${clean}/draft.md`
}

/**
 * Validate a user content Markdown path for writing-trilogy output.
 * Strictly forbids `.phytory/` (especially `.phytory/work/`), path traversal,
 * absolute paths, and non-Markdown extensions.
 */
export function validateWritingDocumentPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, code: 'EMPTY_PATH', error: '请填写有效的 Markdown 文件路径。' }
  }
  const trimmed = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (trimmed.includes('\0') || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, code: 'ABSOLUTE_PATH_FORBIDDEN', error: '只允许填写工作区内的相对路径。' }
  }
  const segments = trimmed.split('/').filter(Boolean)
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
    return { ok: false, code: 'TRAVERSAL_FORBIDDEN', error: '路径不能包含相对跳级片段（..）。' }
  }
  const normalizedPath = segments.join('/')
  if (!normalizedPath.toLowerCase().endsWith('.md')) {
    return { ok: false, code: 'MARKDOWN_EXT_REQUIRED', error: '写作三部曲文稿必须使用 .md 后缀。' }
  }
  if (segments[0] === '.phytory') {
    const isWork = segments[1] === 'work'
    return {
      ok: false,
      code: isWork ? 'PHYTORY_WORK_FORBIDDEN' : 'PHYTORY_INTERNAL_FORBIDDEN',
      error: isWork
        ? '写作三部曲产物禁止落盘到 .phytory/work/，请选择用户内容目录（如 docs/writing/<slug>/）。'
        : '写作三部曲正文必须落在用户内容目录，不能写进 .phytory/ 内部目录。',
    }
  }
  return { ok: true, normalizedPath, segments }
}

/**
 * Enforce zero mandatory YAML Frontmatter and zero auto-generated TOC markers.
 */
export function assertPureWritingMarkdown(markdown) {
  if (typeof markdown !== 'string') {
    return { ok: false, code: 'INVALID_MARKDOWN', error: '写入内容必须是文本字符串。' }
  }
  if (YAML_FRONTMATTER_RE.test(markdown)) {
    return {
      ok: false,
      code: 'FRONTMATTER_FORBIDDEN',
      error: '写作三部曲产出必须保持零 YAML Frontmatter 的纯净 Markdown；概念接地与运行态保存在 .phytory/runtime/writing/。',
    }
  }
  if (AUTO_TOC_RE.test(markdown)) {
    return {
      ok: false,
      code: 'AUTO_TOC_FORBIDDEN',
      error: '写作三部曲产出不插入多余的自动目录（TOC）标记，请直接书写正文。',
    }
  }
  return { ok: true }
}

/**
 * Split pure Markdown into top-level paragraphs/blocks while preserving original text.
 */
export function splitMarkdownParagraphs(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return []
  const normalized = markdown.replace(/\r\n/g, '\n').trim()
  const rawBlocks = normalized.split(/\n{2,}/)
  return rawBlocks
    .map((block) => block.trim())
    .filter(Boolean)
    .map((text, index) => ({ index, text }))
}

/**
 * Extract the leading word badge from a fragment/document:
 * takes the first meaningful Chinese clause/word or English word from the first content line.
 */
export function extractLeadingWord(markdown) {
  const paragraphs = splitMarkdownParagraphs(markdown)
  if (paragraphs.length === 0) return ''
  for (const para of paragraphs) {
    const cleaned = para.text
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/[`*_~[\]()]/g, '')
      .trim()
    if (!cleaned) continue
    // Chinese prefix before colon/punctuation, or English word
    const zhPrefix = cleaned.match(/^([\u4e00-\u9fff]{1,6})(?:[：:，,。.\s]|$)/)
    if (zhPrefix) return zhPrefix[1]
    const enWord = cleaned.match(/^([A-Za-z][A-Za-z0-9-]{1,20})\b/)
    if (enWord) return enWord[1]
    const fallback = cleaned.slice(0, 6).trim()
    if (fallback) return fallback
  }
  return ''
}

/**
 * Parse a pure Markdown fragments file into count, leading word, and paragraph list.
 */
export function parseWritingFragments(markdown) {
  const paragraphs = splitMarkdownParagraphs(markdown)
  return {
    fragmentCount: paragraphs.length,
    leadingWord: extractLeadingWord(markdown),
    paragraphs,
  }
}

/**
 * Apply a pure Markdown write operation (`create` | `append` | `replace_paragraph`)
 * against the freshly re-read disk content, preserving external manual edits outside
 * the targeted append/paragraph boundary.
 */
export function applyPureMarkdownWrite(diskContent, operation) {
  const current = typeof diskContent === 'string' ? diskContent : ''
  const mode = operation?.mode
  const rawContent = typeof operation?.content === 'string' ? operation.content : ''
  const pureCheck = assertPureWritingMarkdown(rawContent)
  if (!pureCheck.ok) return pureCheck

  const cleanedAddition = rawContent.replace(/\r\n/g, '\n').trim()
  if (!cleanedAddition && mode !== 'create') {
    return { ok: false, code: 'EMPTY_WRITE_CONTENT', error: '写入内容不能为空。' }
  }

  if (mode === 'create') {
    const next = cleanedAddition ? `${cleanedAddition}\n` : ''
    return { ok: true, mode, content: next }
  }

  if (mode === 'append') {
    const base = current.replace(/\r\n/g, '\n').replace(/\s+$/, '')
    const next = base ? `${base}\n\n${cleanedAddition}\n` : `${cleanedAddition}\n`
    return { ok: true, mode, content: next }
  }

  if (mode === 'replace_paragraph') {
    const idx = operation?.paragraphIndex
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0) {
      return { ok: false, code: 'INVALID_PARAGRAPH_INDEX', error: '目标段落索引无效。' }
    }
    const paragraphs = splitMarkdownParagraphs(current)
    if (idx >= paragraphs.length) {
      return {
        ok: false,
        code: 'PARAGRAPH_OUT_OF_RANGE',
        error: `目标段落（第 ${idx + 1} 段）在当前磁盘文稿中不存在，可能已在外部编辑器删改。`,
      }
    }
    const target = paragraphs[idx]
    if (typeof operation?.expectedParagraphText === 'string') {
      const expectedNorm = operation.expectedParagraphText.replace(/\r\n/g, '\n').trim()
      if (target.text !== expectedNorm) {
        return {
          ok: false,
          code: 'PARAGRAPH_MISMATCH',
          error: '目标段落已在外部编辑器发生改动，已中止原地替换以保护作者手改。',
          diskParagraphText: target.text,
        }
      }
    }
    const updatedParagraphs = paragraphs.map((p, i) => (i === idx ? cleanedAddition : p.text))
    return {
      ok: true,
      mode,
      content: `${updatedParagraphs.join('\n\n')}\n`,
    }
  }

  return {
    ok: false,
    code: 'UNSUPPORTED_WRITE_MODE',
    error: '仅允许追加（append）、目标段落原地替换（replace_paragraph）或首次建稿（create）。',
  }
}

function normalizeConceptList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const clean = raw.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

export function normalizeConceptGrounding(ledger) {
  return {
    prerequisites: normalizeConceptList(ledger?.prerequisites),
    introduced: normalizeConceptList(ledger?.introduced),
  }
}

export function groundedConceptKeySet(ledger) {
  const norm = normalizeConceptGrounding(ledger)
  return new Set([...norm.prerequisites, ...norm.introduced].map((c) => c.toLowerCase()))
}

/**
 * Evaluate whether a candidate beat satisfies Concept Grounding reachability:
 * every concept in `requiredConcepts` must already exist in `Prerequisites ∪ Introduced`.
 */
export function evaluateCandidateBeatReachability(rawBeat, ledger) {
  const grounded = groundedConceptKeySet(ledger)
  const requiredConcepts = normalizeConceptList(rawBeat?.requiredConcepts)
  const introducesConcepts = normalizeConceptList(rawBeat?.introducesConcepts)
  const unlocksDirections = normalizeConceptList(rawBeat?.unlocksDirections)
  const missingConcepts = requiredConcepts.filter((c) => !grounded.has(c.toLowerCase()))

  const beat = {
    id: typeof rawBeat?.id === 'string' && rawBeat.id.trim() ? rawBeat.id.trim() : '',
    title: typeof rawBeat?.title === 'string' ? rawBeat.title.trim() : '',
    summary: typeof rawBeat?.summary === 'string' ? rawBeat.summary.trim() : '',
    requiredConcepts,
    introducesConcepts,
    unlocksDirections,
    markdownAppend: typeof rawBeat?.markdownAppend === 'string' ? rawBeat.markdownAppend.trim() : '',
    status: rawBeat?.status === 'selected' || rawBeat?.status === 'dimmed' ? rawBeat.status : 'candidate',
    collapsed: rawBeat?.collapsed === true,
  }

  return {
    reachable: missingConcepts.length === 0,
    missingConcepts,
    beat,
  }
}

/**
 * Validate a candidate beat round: must contain 2-3 reachable candidate beats,
 * each carrying pure Markdown append text and unique id.
 */
export function validateCandidateBeatSet(rawCandidates, ledger) {
  if (!Array.isArray(rawCandidates)) {
    return { ok: false, code: 'INVALID_CANDIDATES', error: '候选节拍列表格式无效。' }
  }
  if (rawCandidates.length < 2 || rawCandidates.length > 3) {
    return {
      ok: false,
      code: 'INVALID_CANDIDATE_COUNT',
      error: '每轮候选节拍须提供 2 到 3 个概念可达分支。',
    }
  }

  const seenIds = new Set()
  const candidates = []
  for (let i = 0; i < rawCandidates.length; i += 1) {
    const evalRes = evaluateCandidateBeatReachability(rawCandidates[i], ledger)
    if (!evalRes.beat.id || !evalRes.beat.title) {
      return { ok: false, code: 'INVALID_BEAT_FIELDS', error: `第 ${i + 1} 个候选节拍缺少 id 或标题。` }
    }
    if (seenIds.has(evalRes.beat.id)) {
      return { ok: false, code: 'DUPLICATE_BEAT_ID', error: `候选节拍 id 重复：${evalRes.beat.id}` }
    }
    seenIds.add(evalRes.beat.id)

    if (!evalRes.reachable) {
      return {
        ok: false,
        code: 'CONCEPT_UNREACHABLE',
        error: `候选节拍「${evalRes.beat.title}」引用了尚未接地的概念：${evalRes.missingConcepts.join('、')}。`,
        missingConcepts: evalRes.missingConcepts,
        beatId: evalRes.beat.id,
      }
    }
    const mdCheck = assertPureWritingMarkdown(evalRes.beat.markdownAppend)
    if (!mdCheck.ok) return mdCheck
    if (!evalRes.beat.markdownAppend) {
      return { ok: false, code: 'EMPTY_BEAT_BODY', error: `候选节拍「${evalRes.beat.title}」缺少可追加的正文内容。` }
    }
    candidates.push({
      ...evalRes.beat,
      status: 'candidate',
      collapsed: false,
    })
  }

  return { ok: true, candidates }
}

/**
 * Converge a beat round after user selection:
 * - Selected beat is marked `selected`, its `introducesConcepts` are merged into `ledger.introduced`.
 * - All sibling candidates are marked `dimmed` and `collapsed: true` (never exploded into fragment nodes).
 */
export function selectCandidateBeat({ ledger, round, beatId }) {
  const normLedger = normalizeConceptGrounding(ledger)
  if (!round || !Array.isArray(round.candidates)) {
    return { ok: false, code: 'INVALID_ROUND', error: '当前没有可选的候选节拍轮次。' }
  }
  const chosen = round.candidates.find((b) => b && b.id === beatId)
  if (!chosen) {
    return { ok: false, code: 'BEAT_NOT_FOUND', error: `未找到候选节拍：${beatId}` }
  }
  const reach = evaluateCandidateBeatReachability(chosen, normLedger)
  if (!reach.reachable) {
    return {
      ok: false,
      code: 'CONCEPT_UNREACHABLE',
      error: `候选节拍「${chosen.title}」仍缺少前置概念：${reach.missingConcepts.join('、')}。`,
      missingConcepts: reach.missingConcepts,
    }
  }

  const nextIntroduced = normalizeConceptList([
    ...normLedger.introduced,
    ...reach.beat.introducesConcepts,
  ])
  const nextCandidates = round.candidates.map((b) => (
    b.id === beatId
      ? { ...b, status: 'selected', collapsed: false }
      : { ...b, status: 'dimmed', collapsed: true }
  ))

  return {
    ok: true,
    selectedBeat: { ...reach.beat, status: 'selected', collapsed: false },
    ledger: {
      prerequisites: normLedger.prerequisites,
      introduced: nextIntroduced,
    },
    round: {
      ...round,
      selectedBeatId: beatId,
      candidates: nextCandidates,
    },
  }
}

function isWritingTrilogySource(src) {
  if (!src || typeof src !== 'object') return false
  if (typeof src.kind === 'string' && WRITING_TRILOGY_SKILLS.includes(src.kind)) return true
  if (typeof src.skill === 'string' && WRITING_TRILOGY_SKILLS.includes(src.skill)) return true
  if (typeof src.path === 'string' && WRITING_DIR_PATH_RE.test(src.path.trim())) return true
  return false
}

function isAuthoritativeEvidenceSource(src) {
  if (!src || typeof src !== 'object') return false
  if (isWritingTrilogySource(src)) return false
  if (src.kind === 'evidence-record' && src.citable !== false && src.fixture !== true) {
    return Boolean(src.recordId || src.sourceId)
  }
  if (src.kind === 'paper-audit' && typeof src.path === 'string' && PAPER_AUDIT_PATH_RE.test(src.path.trim())) {
    return true
  }
  if (typeof src.path === 'string' && PAPER_AUDIT_PATH_RE.test(src.path.trim())) {
    return true
  }
  return false
}

/**
 * Evaluate the hard academic isolation gate when writing-trilogy artifacts are wired
 * via one-way `fan-in` into `/paper-draft` (ADR-0006).
 *
 * Writing-trilogy outputs are strictly classified as non-evidence background references
 * (`countsAsAuthoritativeEvidence: false`) and can NEVER satisfy or weaken `/paper-draft`'s
 * authoritative evidence gate, Non-Claims Table, redline header, or 6-layer humanizer gate.
 */
export function evaluatePaperDraftAcademicGate({
  claimSensitive = true,
  upstreamSources = [],
} = {}) {
  const list = Array.isArray(upstreamSources) ? upstreamSources : []
  const authoritativeEvidenceSources = []
  const writingBackgroundSources = []
  const otherContextSources = []
  const invalidEdgeSources = []

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    if (isWritingTrilogySource(raw)) {
      if (raw.edgeRole === 'dependency') {
        invalidEdgeSources.push({
          sourceId: String(raw.sourceId ?? ''),
          reason: '写作三部曲节点禁止经工作项阻塞依赖边接入，只允许单向非阻塞引用边（fan-in）。',
        })
      }
      writingBackgroundSources.push({
        sourceId: String(raw.sourceId ?? ''),
        kind: String(raw.kind ?? raw.skill ?? 'writing-fragments'),
        ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
        fanInRole: 'background-reference',
        countsAsAuthoritativeEvidence: false,
      })
      continue
    }
    if (isAuthoritativeEvidenceSource(raw)) {
      authoritativeEvidenceSources.push({
        sourceId: String(raw.sourceId ?? raw.recordId ?? raw.path ?? ''),
        kind: raw.kind === 'evidence-record' ? 'evidence-record' : 'paper-audit',
        ...(typeof raw.recordId === 'string' ? { recordId: raw.recordId } : {}),
        ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
      })
      continue
    }
    otherContextSources.push({
      sourceId: String(raw.sourceId ?? ''),
      kind: String(raw.kind ?? 'context'),
      ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
    })
  }

  if (invalidEdgeSources.length > 0) {
    return {
      allowed: false,
      code: 'WRITING_DEPENDENCY_EDGE_FORBIDDEN',
      reason: '写作三部曲只能通过单向非阻塞上下文引用边（fan-in）作为背景参考连入 /paper-draft，禁止接入阻塞依赖边。',
      authoritativeEvidenceSources,
      writingBackgroundSources,
      otherContextSources,
      invalidEdgeSources,
      enforcedGates: [...PAPER_DRAFT_ENFORCED_GATES],
    }
  }

  if (claimSensitive !== false && authoritativeEvidenceSources.length === 0) {
    const hasWritingOnly = writingBackgroundSources.length > 0
    return {
      allowed: false,
      code: 'MISSING_AUTHORITATIVE_EVIDENCE',
      reason: hasWritingOnly
        ? '已连线的写作三部曲素材或草稿仅作为背景叙事参考，不能替代权威证据源。/paper-draft 仍要求至少连线 1 份已校验冻结 EvidenceRecord 或 research/paper-audits/<slug>.md 论文审计文档。'
        : '缺少权威证据源：/paper-draft 起草主张敏感章节前，必须至少连线 1 份已校验冻结 EvidenceRecord 或 research/paper-audits/<slug>.md。',
      authoritativeEvidenceSources,
      writingBackgroundSources,
      otherContextSources,
      invalidEdgeSources: [],
      enforcedGates: [...PAPER_DRAFT_ENFORCED_GATES],
    }
  }

  return {
    allowed: true,
    code: 'OK',
    reason: writingBackgroundSources.length > 0
      ? '已通过权威证据源校验；连线的写作三部曲内容仅作单向背景参考，非主张表、内部草稿红线头与六层去 AI 腔门禁保持不变。'
      : '已通过权威证据源校验，全部学术门禁保持启用。',
    authoritativeEvidenceSources,
    writingBackgroundSources,
    otherContextSources,
    invalidEdgeSources: [],
    enforcedGates: [...PAPER_DRAFT_ENFORCED_GATES],
  }
}

/**
 * Validate `/paper-draft` output deliverables to confirm writing-trilogy background
 * references never weakened the internal draft redline header, Non-Claims Table,
 * or 6-layer academic humanizer (`.humanized.md`) gate.
 */
export function validatePaperDraftDeliverables({
  draftMarkdown = '',
  humanizedMarkdown = '',
} = {}) {
  const missingGates = []
  const draft = typeof draftMarkdown === 'string' ? draftMarkdown : ''
  const humanized = typeof humanizedMarkdown === 'string' ? humanizedMarkdown : ''

  if (!REDLINE_CORE_RE.test(draft)) {
    missingGates.push('internal_draft_redline_header')
  }
  if (!NON_CLAIMS_HEADING_RE.test(draft) || !MARKDOWN_TABLE_ROW_RE.test(draft)) {
    missingGates.push('non_claims_table')
  }
  if (!humanized.trim() || !REDLINE_CORE_RE.test(humanized)) {
    missingGates.push('six_layer_academic_humanizer')
  }

  return {
    ok: missingGates.length === 0,
    missingGates,
    enforcedGates: [...PAPER_DRAFT_ENFORCED_GATES],
  }
}
