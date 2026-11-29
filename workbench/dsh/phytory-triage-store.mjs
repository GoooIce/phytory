/**
 * Host-side `/triage` truth engine for Phytory Skills (Ticket #38, ADR-0003).
 *
 * Implements:
 * - 4-source read-only deduplication (existing codebase/analysis artifacts, active work items,
 *   `.phytory/out-of-scope/*.md`, and `state: out_of_scope` decision tickets)
 * - Dual-domain 3-category classification (`bug`, `enhancement`, `research-lead`) & 5-state recommendation
 * - Atomic concept-aggregated `.phytory/out-of-scope/<concept-slug>.md` create/append on `wontfix` rejection,
 *   while NEVER writing out-of-scope memory when closed as `already-implemented`
 * - Structured `## Triage Notes` persistence for `needs-info` + one-click Discovery Questionnaire derivation
 * - Exit transitions (`implement`, `diagnosing-bugs`, `wayfinder`, `grill-with-docs`) with strict 5-state isolation
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, relative, sep } from 'node:path'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  appendTriageNotesMarkdown,
  buildDiscoveryQuestionnaireMarkdown,
  buildOutOfScopeConceptMarkdown,
  buildStructuredTriageBriefMarkdown,
  buildTriageClosureNoteMarkdown,
  classifyTriageLead,
  hasStructuredTriageBrief,
  isTriageCategory,
  isTriageExitTarget,
  isTriageWontfixReason,
  shouldWriteOutOfScopeMemory,
} from '../../packages/workbench-protocols/src/phytory-triage-contract.mjs'
import {
  SLUG_RE,
  isValidWorkItemState,
  slugifyWorkItemTitle,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import { HostRouteError } from './host-utils.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  createWorkItem,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  sha256Text,
  updateWorkItem,
  withSerialLock,
} from './phytory-store.mjs'

const CODEBASE_SKIP_DIRS = new Set([
  '.git',
  '.phytory',
  '.venv',
  'node_modules',
  'dist',
  'build',
  '__pycache__',
  '.pytest_cache',
  'vendor',
  '.build',
])

const CODEBASE_TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.r', '.rmd', '.qmd',
  '.md', '.txt', '.json', '.yaml', '.yml', '.toml', '.sql', '.sh', '.css', '.html',
])

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'when', 'need',
  'needs', 'should', 'would', 'could', 'have', 'been', 'will', 'more', 'some',
  '希望', '需要', '支持', '增加', '可以', '进行', '已经', '目前', '一个', '问题', '这个', '那个', '我们', '用户',
])

const MAX_CODEBASE_FILES = 180
const MAX_CODEBASE_FILE_BYTES = 131_072
const SEQ_PREFIX_RE = /^(\d{2,})-(.+)\.md$/i

function toPosix(relPath) {
  return relPath.split(sep).join('/')
}

function extractSearchTokens(text) {
  const clean = String(text ?? '').toLowerCase()
  const tokens = new Set()

  // ASCII words & identifiers (including snake_case parts)
  const asciiMatches = clean.match(/[a-z][a-z0-9_-]{2,}/g) ?? []
  for (const raw of asciiMatches) {
    if (!STOP_WORDS.has(raw)) tokens.add(raw)
    if (raw.includes('_') || raw.includes('-')) {
      for (const part of raw.split(/[_-]+/)) {
        if (part.length >= 3 && !STOP_WORDS.has(part)) tokens.add(part)
      }
    }
  }

  // Chinese CJK contiguous chunks -> 2-char bigrams for robust matching without a heavy segmenter
  const cjkRuns = clean.match(/[\u4e00-\u9fff]{2,}/g) ?? []
  for (const run of cjkRuns) {
    if (run.length <= 4 && !STOP_WORDS.has(run)) tokens.add(run)
    for (let i = 0; i <= run.length - 2; i += 1) {
      const bg = run.slice(i, i + 2)
      if (!STOP_WORDS.has(bg)) tokens.add(bg)
    }
  }

  return [...tokens].slice(0, 64)
}

function scoreOverlap(queryTokens, targetText) {
  if (queryTokens.length === 0) return { score: 0, matchedTerms: [] }
  const haystack = String(targetText ?? '').toLowerCase()
  if (!haystack) return { score: 0, matchedTerms: [] }
  const matched = []
  for (const token of queryTokens) {
    if (haystack.includes(token)) matched.push(token)
  }
  if (matched.length === 0) return { score: 0, matchedTerms: [] }

  // Coverage normalized against a compact query denominator so concise titles still score cleanly
  const denom = Math.max(2, Math.min(queryTokens.length, 8))
  const score = Math.min(1, Number((matched.length / denom).toFixed(3)))
  return { score, matchedTerms: matched.slice(0, 8) }
}

async function scanOutOfScopeDetails(workspaceReal) {
  const dir = join(workspaceReal, '.phytory', 'out-of-scope')
  if (!existsSync(dir)) return []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const records = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isFile()) continue
    if (extname(entry.name).toLowerCase() !== '.md') continue
    const full = join(dir, entry.name)
    const raw = await readFile(full, 'utf8').catch(() => '')
    const parsed = parseMarkdownFrontmatter(raw)
    const fm = parsed.ok ? parsed.frontmatter : {}
    const slug = basename(entry.name, '.md')
    const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : slug
    const body = parsed.ok ? parsed.body : raw
    const priorMatches = body.match(/^\s*-\s+\d{4}-\d{2}-\d{2}\b/gm)
    records.push({
      slug,
      title,
      relativePath: toPosix(relative(workspaceReal, full)),
      category: typeof fm.category === 'string' ? fm.category : null,
      rationale: extractSectionPreview(body, 'Rationale') || body.slice(0, 220),
      priorRequestCount: priorMatches ? priorMatches.length : 0,
      searchableText: `${slug} ${title} ${body}`,
    })
  }
  return records
}

function extractSectionPreview(body, heading) {
  const lines = String(body ?? '').split('\n')
  const start = lines.findIndex(line => new RegExp(`^##\\s+${heading}\\b`, 'i').test(line))
  if (start === -1) return ''
  const out = []
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break
    const trimmed = lines[i].trim()
    if (trimmed) out.push(trimmed)
    if (out.length >= 3) break
  }
  return out.join(' ').slice(0, 240)
}

async function scanCodebaseAndArtifactsReadOnly(workspaceReal, queryTokens) {
  if (queryTokens.length === 0) return []
  const candidates = []
  let visited = 0

  const walk = async (dirPath, depth) => {
    if (visited >= MAX_CODEBASE_FILES || depth > 5) return
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (visited >= MAX_CODEBASE_FILES) break
      if (entry.name.startsWith('.') && entry.name !== '.phytory') continue
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (CODEBASE_SKIP_DIRS.has(entry.name)) continue
        await walk(join(dirPath, entry.name), depth + 1)
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase()
        if (!CODEBASE_TEXT_EXTS.has(ext)) continue
        if (entry.name === 'package-lock.json' || entry.name.endsWith('.min.js')) continue
        visited += 1
        const full = join(dirPath, entry.name)
        const st = await stat(full).catch(() => null)
        if (!st || st.size === 0 || st.size > MAX_CODEBASE_FILE_BYTES) continue
        const raw = await readFile(full, 'utf8').catch(() => '')
        if (!raw) continue
        const rel = toPosix(relative(workspaceReal, full))
        const { score, matchedTerms } = scoreOverlap(queryTokens, `${rel}\n${raw.slice(0, 12_000)}`)
        if (score >= 0.35 && matchedTerms.length >= 2) {
          const hitLine = raw
            .split('\n')
            .find(line => matchedTerms.some(term => line.toLowerCase().includes(term)))
          candidates.push({
            relativePath: rel,
            snippet: (hitLine ?? raw.slice(0, 140)).trim().slice(0, 180),
            score,
            matchedTerms,
          })
        }
      }
    }
  }

  await walk(workspaceReal, 0)

  // Also scan `.phytory/artifacts/` analysis outputs read-only (excluding runtime)
  const artifactsDir = join(workspaceReal, '.phytory', 'artifacts')
  if (existsSync(artifactsDir)) {
    await walk(artifactsDir, 1)
  }

  candidates.sort((a, b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath))
  return candidates.slice(0, 6)
}

/**
 * Step 1 + Step 2: Run 4-source read-only deduplication & dual-domain 3-category classification.
 */
export async function runTriageDeduplication(workspaceRoot, input = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const truth = await scanPhytoryTruth(workspaceReal)

  let title = typeof input.title === 'string' ? input.title.trim() : ''
  let body = typeof input.body === 'string' ? input.body : ''
  const excludeWorkItemId = typeof input.workItemId === 'string' && input.workItemId.trim()
    ? input.workItemId.trim()
    : (typeof input.excludeWorkItemId === 'string' ? input.excludeWorkItemId.trim() : null)

  if (excludeWorkItemId && (!title || !body)) {
    const existing = truth.workItems.find(item => item.id === excludeWorkItemId)
    if (existing) {
      if (!title) title = existing.title
      if (!body) body = existing.body
    }
  }

  if (!title && !body.trim()) {
    throw new HostRouteError(400, '查重与分类至少需要提供标题或上下文描述')
  }

  const queryTokens = extractSearchTokens(`${title}\n${body}`)

  // 1. Active/existing work items & 2. `state: out_of_scope` decision tickets
  const workItemHits = []
  const outOfScopeDecisionHits = []
  for (const item of truth.workItems) {
    if (excludeWorkItemId && item.id === excludeWorkItemId) continue
    const searchable = `${item.id} ${item.slug} ${item.title}\n${item.body}\n${item.destination ?? ''}`
    const { score, matchedTerms } = scoreOverlap(queryTokens, searchable)

    if (item.kind === 'decision' && item.state === 'out_of_scope') {
      if (score >= 0.3 && matchedTerms.length >= 2) {
        outOfScopeDecisionHits.push({
          id: item.id,
          kind: item.kind,
          state: item.state,
          title: item.title,
          relativePath: item.relativePath,
          score,
          matchedTerms,
        })
      }
      continue
    }

    // Also inspect effort `outOfScopeItems` as planning-level out-of-scope entries
    if (item.kind === 'effort' && Array.isArray(item.outOfScopeItems)) {
      for (const oos of item.outOfScopeItems) {
        const oosMatch = scoreOverlap(queryTokens, `${item.title} ${oos.text}`)
        if (oosMatch.score >= 0.4 && oosMatch.matchedTerms.length >= 2) {
          outOfScopeDecisionHits.push({
            id: `${item.id}:${oos.id}`,
            kind: 'effort',
            state: 'out_of_scope',
            title: `${item.title} · 超出范围：${oos.text}`,
            relativePath: item.relativePath,
            score: oosMatch.score,
            matchedTerms: oosMatch.matchedTerms,
          })
        }
      }
    }

    if (score >= 0.3 && matchedTerms.length >= 2) {
      workItemHits.push({
        id: item.id,
        kind: item.kind,
        state: item.state,
        title: item.title,
        relativePath: item.relativePath,
        score,
        matchedTerms,
      })
    }
  }
  workItemHits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  outOfScopeDecisionHits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))

  // 3. `.phytory/out-of-scope/*.md` concept memory
  const oosRecords = await scanOutOfScopeDetails(workspaceReal)
  const outOfScopeMemoryHits = []
  for (const record of oosRecords) {
    const { score, matchedTerms } = scoreOverlap(queryTokens, record.searchableText)
    if (score >= 0.3 && matchedTerms.length >= 2) {
      outOfScopeMemoryHits.push({
        slug: record.slug,
        title: record.title,
        relativePath: record.relativePath,
        category: record.category,
        rationale: record.rationale,
        priorRequestCount: record.priorRequestCount,
        score,
        matchedTerms,
      })
    }
  }
  outOfScopeMemoryHits.sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug))

  // 4. Existing codebase & analysis artifacts
  const codebaseHits = await scanCodebaseAndArtifactsReadOnly(workspaceReal, queryTokens)

  const hits = {
    workItems: workItemHits.slice(0, 6),
    outOfScopeMemory: outOfScopeMemoryHits.slice(0, 6),
    outOfScopeDecisions: outOfScopeDecisionHits.slice(0, 6),
    codebase: codebaseHits,
  }

  const classification = classifyTriageLead({
    title,
    body,
    dedupHits: hits,
    extraMatchers: Array.isArray(input.extraMatchers) ? input.extraMatchers : [],
  })

  return {
    query: { title, tokens: queryTokens.slice(0, 16) },
    hits,
    classification,
  }
}

/**
 * Create or append `.phytory/out-of-scope/<concept-slug>.md` atomically under a per-file serial lock.
 */
export async function upsertOutOfScopeMemory(workspaceRoot, {
  conceptSlug,
  conceptTitle,
  category = 'enhancement',
  rationale = '',
  triageItem,
}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const cleanSlug = slugifyWorkItemTitle(conceptSlug || conceptTitle || triageItem?.title || 'concept', 'concept')
  const relParts = ['.phytory', 'out-of-scope', `${cleanSlug}.md`]
  const lockKey = `oos:${workspaceReal}:${cleanSlug}`

  return withSerialLock(lockKey, async () => {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, relParts)
    const existingContent = existsSync(targetPath)
      ? await readFile(targetPath, 'utf8').catch(() => null)
      : null
    const nextContent = buildOutOfScopeConceptMarkdown({
      existingContent,
      conceptSlug: cleanSlug,
      conceptTitle: conceptTitle || triageItem?.title || cleanSlug,
      category,
      rationale,
      request: {
        triageId: triageItem?.id,
        title: triageItem?.title,
        relativePath: triageItem?.relativePath,
        summary: rationale,
      },
    })
    await atomicWriteText(workspaceReal, relParts, nextContent)
    return {
      slug: cleanSlug,
      relativePath: relParts.join('/'),
      appended: Boolean(existingContent),
    }
  })
}

/**
 * Interactive `/triage` intake: creates a sequential `.phytory/work/triage/01-<slug>.md` item
 * strictly inside the 5-state triage domain and optionally runs initial Step 1-2 analysis.
 */
export async function intakeTriageItem(workspaceRoot, input = {}) {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) throw new HostRouteError(400, '接诊单标题不能为空')
  const state = input.state ?? 'needs-triage'
  if (!isValidWorkItemState('triage', state)) {
    throw new HostRouteError(400, `接诊单状态 "${String(state)}" 不在五态分诊角色范围内`)
  }
  if (input.category !== undefined && input.category !== null && !isTriageCategory(input.category)) {
    throw new HostRouteError(400, `不支持的双栖分类：${String(input.category)}`)
  }

  const body = typeof input.body === 'string' ? input.body : ''
  const briefComplete = hasStructuredTriageBrief({ body, triageMeta: null })
  const triageMeta = {
    ...(input.category ? { category: input.category } : {}),
    step: input.step ?? 'collect-dedup',
    briefComplete,
  }

  const item = await createWorkItem(workspaceRoot, {
    kind: 'triage',
    title,
    slug: input.slug,
    state,
    body,
    triageMeta,
  })

  const analysis = input.runAnalysis === true
    ? await runTriageDeduplication(workspaceRoot, {
        workItemId: item.id,
        title: item.title,
        body: item.body,
      })
    : null

  return { item, analysis }
}

function replaceOrAppendH2Section(existingBody, headingTitle, sectionMarkdown) {
  const base = String(existingBody ?? '').trimEnd()
  const headerRe = new RegExp(`^##\\s+${headingTitle}\\b`, 'i')
  if (!base) return sectionMarkdown
  const lines = base.split('\n')
  const startIdx = lines.findIndex(line => headerRe.test(line))
  if (startIdx === -1) return `${base}\n\n${sectionMarkdown}`
  let endIdx = lines.length
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) {
      endIdx = i
      break
    }
  }
  const before = lines.slice(0, startIdx).join('\n').trimEnd()
  const after = lines.slice(endIdx).join('\n').trimStart()
  return [before, sectionMarkdown, after].filter(Boolean).join('\n\n')
}

/**
 * Step 5: Persist triage state, category, verification evidence, structured Brief,
 * `needs-info` Triage Notes, and `wontfix` out-of-scope memory / already-implemented closure.
 */
export async function finalizeTriageItem(workspaceRoot, workItemId, input = {}) {
  const truth = await scanPhytoryTruth(workspaceRoot)
  const existing = truth.workItems.find(item => item.id === workItemId)
  if (!existing) throw new HostRouteError(404, `未找到接诊单：${workItemId}`)
  if (existing.kind !== 'triage') {
    throw new HostRouteError(400, `工作项 ${workItemId} 不是接诊单，不能执行接诊结案操作`)
  }

  const nextState = input.state ?? existing.state
  if (!isValidWorkItemState('triage', nextState)) {
    throw new HostRouteError(400, `接诊单状态 "${String(nextState)}" 不在五态分诊角色范围内`)
  }
  const category = input.category ?? existing.triageMeta?.category ?? null
  if (category !== null && !isTriageCategory(category)) {
    throw new HostRouteError(400, `不支持的双栖分类：${String(category)}`)
  }
  const wontfixReason = input.wontfixReason ?? null
  if (wontfixReason !== null && !isTriageWontfixReason(wontfixReason)) {
    throw new HostRouteError(400, `不支持的关闭原因：${String(wontfixReason)}`)
  }

  let outOfScopeWritten = false
  let outOfScopePath = null
  const existingImplementationRef = typeof input.existingImplementationRef === 'string' && input.existingImplementationRef.trim()
    ? input.existingImplementationRef.trim()
    : null

  // Enforce strict Ticket #38 AC #3 rule:
  // Write `.phytory/out-of-scope/<concept-slug>.md` ONLY on rejected enhancement/research-lead,
  // NEVER when closed as `already-implemented`.
  if (shouldWriteOutOfScopeMemory({ category, state: nextState, wontfixReason })) {
    const oos = await upsertOutOfScopeMemory(workspaceRoot, {
      conceptSlug: input.conceptSlug || slugifyWorkItemTitle(existing.title, 'concept'),
      conceptTitle: input.conceptTitle || existing.title,
      category,
      rationale: input.rationale || input.brief?.background || '',
      triageItem: existing,
    })
    outOfScopeWritten = true
    outOfScopePath = oos.relativePath
  }

  let nextBody = typeof input.body === 'string' ? input.body : existing.body

  if (input.brief && typeof input.brief === 'object') {
    const briefMd = buildStructuredTriageBriefMarkdown({
      category: category ?? 'enhancement',
      state: nextState,
      background: input.brief.background,
      verification: input.brief.verification ?? input.verificationSummary ?? '',
      nextStep: input.brief.nextStep,
      existingRef: existingImplementationRef,
      outOfScopeRef: outOfScopePath,
    })
    nextBody = replaceOrAppendH2Section(nextBody, 'Brief', briefMd)
  }

  if (nextState === 'needs-info') {
    const notes = input.triageNotes && typeof input.triageNotes === 'object' ? input.triageNotes : {}
    nextBody = appendTriageNotesMarkdown(nextBody, {
      confirmedFacts: notes.confirmedFacts,
      openQuestions: notes.openQuestions,
    })
  }

  if (nextState === 'wontfix') {
    const closureMd = buildTriageClosureNoteMarkdown({
      reason: wontfixReason ?? 'out-of-scope',
      existingRef: existingImplementationRef,
      outOfScopeRef: outOfScopePath,
      summary: input.rationale || '',
    })
    nextBody = replaceOrAppendH2Section(nextBody, '结案说明', closureMd)
  }

  const briefComplete = hasStructuredTriageBrief({
    body: nextBody,
    triageMeta: { briefComplete: Boolean(input.brief) || existing.triageMeta?.briefComplete === true },
  })

  const nextTriageMeta = {
    ...(existing.triageMeta ?? {}),
    ...(category ? { category } : {}),
    step: input.step ?? 'finalize',
    briefComplete,
    ...(typeof input.verificationStatus === 'string' ? { verificationStatus: input.verificationStatus } : {}),
    ...(typeof input.verificationSummary === 'string' ? { verificationSummary: input.verificationSummary } : {}),
    ...(nextState === 'wontfix'
      ? {
          wontfixReason: wontfixReason ?? 'out-of-scope',
          existingImplementationRef,
          outOfScopeRef: outOfScopePath,
        }
      : {}),
  }

  const updated = await updateWorkItem(workspaceRoot, workItemId, {
    expectedEtag: input.expectedEtag,
    ...(typeof input.title === 'string' && input.title.trim() ? { title: input.title.trim() } : {}),
    state: nextState,
    body: nextBody,
    triageMeta: nextTriageMeta,
  })

  return {
    item: updated,
    outOfScopeWritten,
    outOfScopePath,
  }
}

async function allocateNextSeq(dirPath) {
  await mkdir(dirPath, { recursive: true, mode: 0o755 })
  const entries = await readdir(dirPath).catch(() => [])
  let maxSeq = 0
  for (const name of entries) {
    const match = SEQ_PREFIX_RE.exec(name)
    if (match) {
      const n = Number.parseInt(match[1], 10)
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n
    }
  }
  return String(maxSeq + 1).padStart(2, '0')
}

/**
 * One-click derive a Discovery Questionnaire artifact from a `needs-info` triage item
 * under `.phytory/artifacts/questionnaires/<seq>-<slug>.md`.
 */
export async function deriveQuestionnaireFromTriage(workspaceRoot, workItemId, input = {}) {
  const truth = await scanPhytoryTruth(workspaceRoot)
  const triageItem = truth.workItems.find(item => item.id === workItemId)
  if (!triageItem) throw new HostRouteError(404, `未找到接诊单：${workItemId}`)
  if (triageItem.kind !== 'triage') {
    throw new HostRouteError(400, '只有接诊单可以通过接诊接口派生发现问卷')
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const dirParts = ['.phytory', 'artifacts', 'questionnaires']
  const lockKey = `dir:${workspaceReal}:${dirParts.join('/')}`

  return withSerialLock(lockKey, async () => {
    const { targetPath: dirPath } = await assertSafeWorkspacePath(workspaceReal, dirParts)
    const seq = await allocateNextSeq(dirPath)
    const baseSlug = slugifyWorkItemTitle(input.title || triageItem.title, 'questionnaire')
    const fileStem = `${seq}-${baseSlug}`
    const fileName = `${fileStem}.md`
    const relParts = [...dirParts, fileName]

    const md = buildDiscoveryQuestionnaireMarkdown({
      triageItem,
      slug: fileStem,
      title: input.title,
      recipient: input.recipient,
      goal: input.goal,
      confirmedFacts: input.confirmedFacts,
      openQuestions: input.openQuestions,
    })

    const writtenPath = await atomicWriteText(workspaceReal, relParts, md)
    const st = await stat(writtenPath)
    const relativePath = relParts.join('/')
    const cleanTitle = typeof input.title === 'string' && input.title.trim()
      ? input.title.trim()
      : `发现问卷：${triageItem.title}`

    return {
      triageItem,
      artifact: {
        id: `art:${sha256Text(relativePath).slice(0, 10)}`,
        category: 'questionnaires',
        packId: null,
        title: cleanTitle,
        relativePath,
        workItemIds: [triageItem.id],
        mtimeMs: st.mtimeMs,
      },
    }
  })
}

/**
 * Execute an exit transition from a triage item to:
 * - `'implement'` (direct single-point execution without an empty shell Spec)
 * - `'diagnosing-bugs'` (creates a Diagnostic Loop under `.phytory/work/diagnostics/`)
 * - `'wayfinder'` (explicitly promotes to a Wayfinder Map under `.phytory/work/efforts/<slug>/map.md`)
 * - `'grill-with-docs'` (closes original triage item and returns prefilled `/grill-with-docs` context)
 *
 * Always keeps `triageItem.state` strictly within the 5-state triage domain.
 */
export async function transitionTriageExit(workspaceRoot, workItemId, input = {}) {
  const target = input.target
  if (!isTriageExitTarget(target)) {
    throw new HostRouteError(400, `不支持的出池去向：${String(target)}`)
  }

  const truth = await scanPhytoryTruth(workspaceRoot)
  const triageItem = truth.workItems.find(item => item.id === workItemId)
  if (!triageItem) throw new HostRouteError(404, `未找到接诊单：${workItemId}`)
  if (triageItem.kind !== 'triage') {
    throw new HostRouteError(400, `工作项 ${workItemId} 不是接诊单`)
  }

  const nowIso = new Date().toISOString()
  const contextPointers = [
    { label: `接诊单 ${triageItem.id}`, ref: triageItem.relativePath, kind: 'work-item' },
  ]

  if (target === 'implement') {
    const nextState = triageItem.state === 'needs-triage' ? 'ready-for-agent' : triageItem.state
    const closureMd = buildTriageClosureNoteMarkdown({
      exitTarget: 'implement',
      summary: '清晰单点任务，直接交给 /implement 执行，不额外包裹空壳规格。',
      recordedAt: nowIso,
    })
    const nextBody = replaceOrAppendH2Section(triageItem.body, '结案说明', closureMd)
    const updated = await updateWorkItem(workspaceRoot, workItemId, {
      expectedEtag: input.expectedEtag,
      state: nextState,
      body: nextBody,
      triageMeta: {
        ...(triageItem.triageMeta ?? {}),
        step: 'finalize',
        exitTarget: 'implement',
      },
    })
    return {
      target,
      triageItem: updated,
      createdItem: null,
      prefillPrompt: `/implement 直接基于接诊单 ${triageItem.id}（${triageItem.relativePath}）「${triageItem.title}」执行并验证，无需额外创建空壳规格。`,
      contextPointers,
    }
  }

  if (target === 'diagnosing-bugs') {
    const diagBody = [
      `来源接诊单：\`${triageItem.id}\`（\`${triageItem.relativePath}\`）`,
      '',
      '## 初始线索与背景',
      '',
      triageItem.body.trim() || triageItem.title,
      '',
      '## Phase 1 · 变红复现待记录',
      '',
      '- 待执行并记录至少 1 条实跑变红复现命令。',
    ].join('\n')

    const created = await createWorkItem(workspaceRoot, {
      kind: 'diagnostic',
      title: input.title?.trim() || triageItem.title,
      state: 'open',
      redReproRecorded: false,
      body: diagBody,
    })

    const nextState = triageItem.state === 'needs-triage' ? 'ready-for-agent' : triageItem.state
    const closureMd = buildTriageClosureNoteMarkdown({
      exitTarget: 'diagnosing-bugs',
      exitRef: `${created.id} (${created.relativePath})`,
      summary: '已转为故障诊断环，原接诊单关闭并保留非阻塞溯源引用。',
      recordedAt: nowIso,
    })
    const nextBody = replaceOrAppendH2Section(triageItem.body, '结案说明', closureMd)
    const updated = await updateWorkItem(workspaceRoot, workItemId, {
      expectedEtag: input.expectedEtag,
      state: nextState,
      body: nextBody,
      triageMeta: {
        ...(triageItem.triageMeta ?? {}),
        step: 'finalize',
        closed: true,
        closedAt: nowIso,
        exitTarget: 'diagnosing-bugs',
        exitRef: created.id,
      },
    })

    return {
      target,
      triageItem: updated,
      createdItem: created,
      prefillPrompt: `/diagnosing-bugs 基于故障诊断环 ${created.id}（源自接诊单 ${triageItem.id}）开始 Phase 1 变红复现排查。`,
      contextPointers: [
        ...contextPointers,
        { label: `故障诊断环 ${created.id}`, ref: created.relativePath, kind: 'work-item' },
      ],
    }
  }

  if (target === 'wayfinder') {
    const baseSlug = typeof input.effortSlug === 'string' && SLUG_RE.test(input.effortSlug.trim())
      ? input.effortSlug.trim()
      : slugifyWorkItemTitle(input.title || triageItem.title, `effort-${triageItem.id.slice(-4)}`)

    // Avoid slug collision if an effort with that slug already exists
    let uniqueSlug = baseSlug
    const existingSlugs = new Set(truth.workItems.filter(w => w.kind === 'effort').map(w => w.slug))
    let suffix = 2
    while (existingSlugs.has(uniqueSlug)) {
      uniqueSlug = `${baseSlug.slice(0, 40)}-${suffix}`
      suffix += 1
    }

    const rawFog = Array.isArray(input.initialFogItems) ? input.initialFogItems : []
    const fogItems = rawFog
      .map((entry, idx) => (typeof entry === 'string' && entry.trim()
        ? { id: `fog-${idx + 1}`, text: entry.trim() }
        : null))
      .filter(Boolean)

    const effortBody = [
      `来源接诊单：\`${triageItem.id}\`（\`${triageItem.relativePath}\`）`,
      '',
      '## 背景线索',
      '',
      triageItem.body.trim() || triageItem.title,
    ].join('\n')

    const created = await createWorkItem(workspaceRoot, {
      kind: 'effort',
      title: input.title?.trim() || triageItem.title,
      slug: uniqueSlug,
      state: 'open',
      destination: input.destination?.trim() || `梳理并收口「${triageItem.title}」的决策与规格边界`,
      fogItems: fogItems.length > 0 ? fogItems : [{ id: 'fog-1', text: '明确核心问题边界与待拆解决策票' }],
      body: effortBody,
    })

    const nextState = triageItem.state === 'needs-triage' ? 'ready-for-human' : triageItem.state
    const closureMd = buildTriageClosureNoteMarkdown({
      exitTarget: 'wayfinder',
      exitRef: `${created.id} (${created.relativePath})`,
      summary: '线索范围较大，已显式升格为探索地图，原接诊单关闭并保留非阻塞溯源引用边。',
      recordedAt: nowIso,
    })
    const nextBody = replaceOrAppendH2Section(triageItem.body, '结案说明', closureMd)
    const updated = await updateWorkItem(workspaceRoot, workItemId, {
      expectedEtag: input.expectedEtag,
      state: nextState,
      body: nextBody,
      triageMeta: {
        ...(triageItem.triageMeta ?? {}),
        step: 'finalize',
        closed: true,
        closedAt: nowIso,
        exitTarget: 'wayfinder',
        exitRef: created.id,
      },
    })

    return {
      target,
      triageItem: updated,
      createdItem: created,
      prefillPrompt: `/wayfinder 基于探索地图 ${created.id}（源自接诊单 ${triageItem.id}）继续破雾并拆解首批决策票。`,
      contextPointers: [
        ...contextPointers,
        { label: `探索地图 ${created.id}`, ref: created.relativePath, kind: 'work-item' },
      ],
    }
  }

  // target === 'grill-with-docs'
  const nextState = triageItem.state === 'needs-triage' ? 'ready-for-human' : triageItem.state
  const closureMd = buildTriageClosureNoteMarkdown({
    exitTarget: 'grill-with-docs',
    summary: '已显式升格进入 /grill-with-docs 多轮立题与领域建模，原接诊单关闭并保留非阻塞溯源引用边。',
    recordedAt: nowIso,
  })
  const nextBody = replaceOrAppendH2Section(triageItem.body, '结案说明', closureMd)
  const updated = await updateWorkItem(workspaceRoot, workItemId, {
    expectedEtag: input.expectedEtag,
    state: nextState,
    body: nextBody,
    triageMeta: {
      ...(triageItem.triageMeta ?? {}),
      step: 'finalize',
      closed: true,
      closedAt: nowIso,
      exitTarget: 'grill-with-docs',
    },
  })

  return {
    target,
    triageItem: updated,
    createdItem: null,
    prefillPrompt: `/grill-with-docs 基于接诊单 ${triageItem.id}（${triageItem.relativePath}）「${triageItem.title}」开展多轮立题并同步沉淀术语与决策。`,
    contextPointers,
  }
}
