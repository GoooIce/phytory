/**
 * Host filesystem facade & HTTP routes for `/teach` Stateful Learning Workspaces
 * (Spec #33, ADR-0003, ADR-0005, Ticket #46).
 *
 * Mounts `/thoughtdag/api/phytory/teach/*`:
 *   - GET  /tracks?workspaceId=...
 *   - POST /tracks
 *   - GET  /tracks/:slug?workspaceId=...
 *   - POST /tracks/:slug/render
 *   - POST /tracks/:slug/quiz-handoff       (strictly zero-disk-write tutor handoff)
 *   - POST /tracks/:slug/records            (requires confirmed: true)
 *   - POST /tracks/:slug/glossary/terms     (strictly isolated to local glossary.md)
 *   - POST /tracks/:slug/glossary/promote-check
 *   - POST /tracks/:slug/glossary/promote   (requires confirmed: true; delegates to #39 domain-docs)
 *
 * Strictly isolated from work-item DAG (`.phytory/work/`), root `GLOSSARY.md` (until explicit promotion),
 * and append-only human & hypothesis ledgers (ADR-0002).
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import { extractTermCanonicalKeys, normalizeAvoidList } from '../../packages/workbench-protocols/src/phytory-domain-docs.mjs'
import { validateSandboxPostMessage } from '../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs'
import {
  LEARNING_TRACK_SCHEMA_VERSION,
  PHYTORY_TEACH_API_BASE,
  buildLearningTrackRelativePaths,
  buildLearningTrackScaffoldFiles,
  buildQuizTutorFollowup,
  checkGlossaryZeroImplementationDetails,
  learningTrackNodeId,
  normalizeLearningTrackSlug,
  parseLocalGlossaryMarkdown,
  serializeLocalGlossaryMarkdown,
  validateLearningTrackLocalPath,
} from '../../packages/workbench-protocols/src/phytory-teach-contract.mjs'
import { SLUG_RE, slugifyWorkItemTitle } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { applyDomainDocProposal, evaluateDomainDocProposal } from './phytory-domain-docs.mjs'
import { assembleOfflineSandboxHtml } from './phytory-offline-sandbox.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  withSerialLock,
} from './phytory-store.mjs'

const MAX_JSON_BODY = 1024 * 1024
const RECORD_SEQ_RE = /^(\d{4})-(.+)\.md$/i

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const buf = Buffer.from(chunk)
    size += buf.length
    if (size > MAX_JSON_BODY) fail(413, '请求体过大')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail(400, '请求体不是合法的 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象')
  }
  return parsed
}

function validateWorkspaceId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    fail(400, '无效的 workspaceId')
  }
  return raw.trim()
}

function validateTrackSlug(raw) {
  const slug = typeof raw === 'string' ? raw.trim() : ''
  if (!SLUG_RE.test(slug)) {
    fail(400, `无效的学习工作区标识：${slug}`)
  }
  return slug
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.get !== 'function') {
    fail(503, '工作区注册表不可用')
  }
  const workspace = registry.get(workspaceId)
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    fail(404, `未找到本地工作区：${workspaceId}`)
  }
  return workspace
}

function extractHtmlTitle(html, fallback) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html ?? '')
  if (match && match[1].trim()) {
    return match[1].replace(/\s+/g, ' ').trim()
  }
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html ?? '')
  if (h1 && h1[1].trim()) {
    return h1[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  }
  return fallback
}

function extractMarkdownHeading(markdown, fallback) {
  const match = /^#\s+(.+)$/m.exec(markdown ?? '')
  return match ? match[1].trim() : fallback
}

function extractMissionParagraph(body) {
  const match = /##\s+Mission\s*\n+([\s\S]*?)(?:\n##\s+|$)/i.exec(body ?? '')
  if (match && match[1].trim()) {
    return match[1].trim().replace(/\s+/g, ' ')
  }
  return ''
}

function extractNextLessonParagraph(body) {
  const match = /##\s+最近发展区下一课建议\s*\n+([\s\S]*?)(?:\n##\s+|$)/.exec(body ?? '')
  if (match && match[1].trim()) {
    return match[1].trim().replace(/\s+/g, ' ')
  }
  return ''
}

async function listHtmlPages(workspaceReal, slug, subdir) {
  const dirParts = ['.phytory', 'artifacts', 'learning', slug, subdir]
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, dirParts)
  if (!existsSync(targetPath)) return []
  const entries = await readdir(targetPath, { withFileTypes: true }).catch(() => [])
  const pages = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.toLowerCase().endsWith('.html')) continue
    const filePath = join(targetPath, entry.name)
    const raw = await readFile(filePath, 'utf8').catch(() => '')
    const id = entry.name.replace(/\.html$/i, '')
    pages.push({
      id,
      fileName: entry.name,
      targetPath: `${subdir}/${entry.name}`,
      relativePath: `.phytory/artifacts/learning/${slug}/${subdir}/${entry.name}`,
      title: extractHtmlTitle(raw, id),
      kind: subdir === 'lessons' ? 'lesson' : 'reference',
    })
  }
  pages.sort((a, b) => a.fileName.localeCompare(b.fileName))
  return pages
}

async function listLearningRecords(workspaceReal, slug) {
  const dirParts = ['.phytory', 'artifacts', 'learning', slug, 'learning-records']
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, dirParts)
  if (!existsSync(targetPath)) return []
  const entries = await readdir(targetPath, { withFileTypes: true }).catch(() => [])
  const records = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.toLowerCase().endsWith('.md')) continue
    const raw = await readFile(join(targetPath, entry.name), 'utf8').catch(() => '')
    const parsed = parseMarkdownFrontmatter(raw)
    const fm = parsed.ok ? parsed.frontmatter : {}
    const body = parsed.ok ? parsed.body : raw
    const id = entry.name.replace(/\.md$/i, '')
    records.push({
      id,
      fileName: entry.name,
      relativePath: `.phytory/artifacts/learning/${slug}/learning-records/${entry.name}`,
      title: extractMarkdownHeading(body, id),
      recordedAt: typeof fm.recorded_at === 'string' ? fm.recorded_at : null,
    })
  }
  records.sort((a, b) => a.fileName.localeCompare(b.fileName))
  return records
}

export async function readLearningTrackSummary(workspaceRoot, workspaceId, slug) {
  const validSlug = validateTrackSlug(slug)
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const paths = buildLearningTrackRelativePaths(validSlug)
  const { targetPath: rootDir } = await assertSafeWorkspacePath(workspaceReal, ['.phytory', 'artifacts', 'learning', validSlug])
  if (!existsSync(rootDir)) {
    fail(404, `未找到学习工作区：${validSlug}`)
  }

  const missionPath = join(rootDir, 'MISSION.md')
  const glossaryPath = join(rootDir, 'glossary.md')
  const missionRaw = existsSync(missionPath) ? await readFile(missionPath, 'utf8') : ''
  const glossaryRaw = existsSync(glossaryPath) ? await readFile(glossaryPath, 'utf8') : ''

  const parsedMission = parseMarkdownFrontmatter(missionRaw)
  const fm = parsedMission.ok ? parsedMission.frontmatter : {}
  const body = parsedMission.ok ? parsedMission.body : missionRaw

  const [lessons, references, records] = await Promise.all([
    listHtmlPages(workspaceReal, validSlug, 'lessons'),
    listHtmlPages(workspaceReal, validSlug, 'reference'),
    listLearningRecords(workspaceReal, validSlug),
  ])

  const localGlossary = parseLocalGlossaryMarkdown(glossaryRaw)
  const title = typeof fm.title === 'string' && fm.title.trim()
    ? fm.title.trim()
    : extractMarkdownHeading(body, validSlug).replace(/^学习目标[:：]\s*/, '')
  const mission = extractMissionParagraph(body) || `围绕「${title}」按最近发展区逐步学习。`
  const nextLessonSuggestion = (typeof fm.next_lesson === 'string' && fm.next_lesson.trim())
    || extractNextLessonParagraph(body)
    || '查看课节列表并从当前课节继续。'

  return {
    schemaVersion: LEARNING_TRACK_SCHEMA_VERSION,
    workspaceId,
    slug: validSlug,
    nodeId: learningTrackNodeId(validSlug),
    title,
    mission,
    nextLessonSuggestion,
    sourceNodeId: typeof fm.source_node_id === 'string' && fm.source_node_id.trim() ? fm.source_node_id.trim() : null,
    rootRelativePath: paths.root,
    glossaryRelativePath: paths.glossary,
    createdAt: typeof fm.created_at === 'string' ? fm.created_at : new Date().toISOString(),
    updatedAt: typeof fm.updated_at === 'string' ? fm.updated_at : new Date().toISOString(),
    lessons,
    references,
    records,
    localGlossary,
  }
}

export async function listLearningTracks(workspaceRoot, workspaceId) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const { targetPath: learningRoot } = await assertSafeWorkspacePath(workspaceReal, ['.phytory', 'artifacts', 'learning'])
  if (!existsSync(learningRoot)) return []
  const entries = await readdir(learningRoot, { withFileTypes: true }).catch(() => [])
  const tracks = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !SLUG_RE.test(entry.name)) continue
    try {
      tracks.push(await readLearningTrackSummary(workspaceReal, workspaceId, entry.name))
    } catch {
      // Skip malformed non-track directories cleanly
    }
  }
  tracks.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  return tracks
}

async function allocateUniqueTrackSlug(workspaceReal, desiredSlug) {
  let candidate = desiredSlug
  let suffix = 2
  while (suffix < 100) {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, ['.phytory', 'artifacts', 'learning', candidate])
    if (!existsSync(targetPath)) return candidate
    candidate = `${desiredSlug}-${suffix}`
    suffix += 1
  }
  return `${desiredSlug}-${Date.now().toString(36)}`
}

export async function createLearningTrack(workspaceRoot, workspaceId, input = {}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const title = typeof input.title === 'string' && input.title.trim()
    ? input.title.trim()
    : '专题概念学习'
  const baseSlug = normalizeLearningTrackSlug(
    typeof input.slug === 'string' && input.slug.trim() ? input.slug.trim() : title,
    'learning-track',
  )

  return withSerialLock(`teach:create:${workspaceReal}`, async () => {
    const slug = await allocateUniqueTrackSlug(workspaceReal, baseSlug)
    const scaffold = buildLearningTrackScaffoldFiles({
      slug,
      title,
      mission: typeof input.mission === 'string' ? input.mission : '',
      sourceNodeId: typeof input.sourceNodeId === 'string' && input.sourceNodeId.trim() ? input.sourceNodeId.trim() : null,
      sourceContext: typeof input.sourceContext === 'string' ? input.sourceContext : '',
    })

    for (const file of scaffold.files) {
      const parts = file.relativePath.split('/').filter(Boolean)
      await atomicWriteText(workspaceReal, parts, file.content)
    }

    const track = await readLearningTrackSummary(workspaceReal, workspaceId, slug)
    return { track, createdFiles: scaffold.files.map((f) => f.relativePath) }
  })
}

export async function renderLearningTrackPage(workspaceRoot, workspaceId, slug, targetPath) {
  const validSlug = validateTrackSlug(slug)
  const checked = validateLearningTrackLocalPath(validSlug, targetPath)
  if (!checked.ok) {
    const err = new HostRouteError(403, checked.error)
    err.code = 'TEACH_PATH_OUT_OF_BOUNDS'
    throw err
  }
  const { workspaceReal, targetPath: absHtml } = await assertSafeWorkspacePath(
    workspaceRoot,
    checked.workspaceRelativePath.split('/').filter(Boolean),
  )
  if (!existsSync(absHtml)) {
    fail(404, `学习工作区内未找到页面：${checked.normalizedTargetPath}`)
  }
  const rawHtml = await readFile(absHtml, 'utf8')
  const trackRootAbs = resolve(workspaceReal, '.phytory', 'artifacts', 'learning', validSlug)
  const assembled = await assembleOfflineSandboxHtml({
    rawHtml,
    mode: 'teach',
    reportId: `${validSlug}:${checked.fileName.replace(/\.html$/i, '')}`,
    workspaceRoot: workspaceReal,
    assetsRoot: trackRootAbs,
    title: extractHtmlTitle(rawHtml, checked.fileName),
  })
  return {
    ...assembled,
    workspaceId,
    trackSlug: validSlug,
    targetPath: checked.normalizedTargetPath,
    relativePath: checked.workspaceRelativePath,
  }
}

export async function buildLearningQuizHandoff(workspaceRoot, workspaceId, slug, rawQuizSummary) {
  const validSlug = validateTrackSlug(slug)
  const validated = validateSandboxPostMessage(rawQuizSummary)
  if (!validated.ok || validated.message.type !== 'teach:submit-quiz-summary') {
    fail(400, '随堂测验摘要不符合 teach:submit-quiz-summary 白名单格式')
  }
  if (validated.message.trackSlug !== validSlug) {
    fail(403, `随堂测验所属工作区（${validated.message.trackSlug}）与当前学习工作区（${validSlug}）不一致`)
  }
  const track = await readLearningTrackSummary(workspaceRoot, workspaceId, validSlug)
  const followup = buildQuizTutorFollowup({
    trackSlug: validSlug,
    title: track.title,
    quizSummary: validated.message,
    availableLessons: track.lessons.map((l) => ({ id: l.id, path: l.targetPath, title: l.title })),
  })
  return { ok: true, followup, track }
}

async function allocateNextRecordNumber(recordsDir) {
  await mkdir(recordsDir, { recursive: true, mode: 0o755 })
  const entries = await readdir(recordsDir).catch(() => [])
  let maxSeq = 0
  for (const name of entries) {
    const match = RECORD_SEQ_RE.exec(name)
    if (match) {
      const n = Number.parseInt(match[1], 10)
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n
    }
  }
  return String(maxSeq + 1).padStart(4, '0')
}

export async function commitLearningRecord(workspaceRoot, workspaceId, slug, input = {}) {
  const validSlug = validateTrackSlug(slug)
  if (input.confirmed !== true) {
    fail(400, '写入学习记录与更新下一课建议前，必须由学习者明确确认（confirmed: true）')
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)

  return withSerialLock(`teach:track:${workspaceReal}:${validSlug}`, async () => {
    const track = await readLearningTrackSummary(workspaceReal, workspaceId, validSlug)
    const recordsDirParts = ['.phytory', 'artifacts', 'learning', validSlug, 'learning-records']
    const { targetPath: recordsDir } = await assertSafeWorkspacePath(workspaceReal, recordsDirParts)
    const seq = await allocateNextRecordNumber(recordsDir)
    const lessonId = typeof input.lessonId === 'string' && input.lessonId.trim() ? input.lessonId.trim() : 'quiz-review'
    const recordSlug = slugifyWorkItemTitle(lessonId, 'record')
    const fileName = `${seq}-${recordSlug}.md`
    const nowIso = new Date().toISOString()
    const score = Number.isInteger(input.score) ? input.score : null
    const total = Number.isInteger(input.total) ? input.total : null
    const masteredTerms = Array.isArray(input.masteredTerms)
      ? input.masteredTerms.map((t) => String(t ?? '').trim()).filter(Boolean)
      : []
    const missedTopics = Array.isArray(input.missedTopics)
      ? input.missedTopics.map((t) => String(t ?? '').trim()).filter(Boolean)
      : []
    const nextLessonSuggestion = typeof input.nextLessonSuggestion === 'string' && input.nextLessonSuggestion.trim()
      ? input.nextLessonSuggestion.trim()
      : track.nextLessonSuggestion

    const recordMd = serializeMarkdownFrontmatter(
      {
        record_id: `${seq}-${recordSlug}`,
        track_slug: validSlug,
        lesson_id: lessonId,
        ...(score !== null && total !== null ? { quiz_score: `${score}/${total}` } : {}),
        recorded_at: nowIso,
      },
      [
        `# ${seq} — ${lessonId} 随堂复盘`,
        '',
        ...(score !== null && total !== null ? [`- 测验得分：${score}/${total}`] : []),
        `- 已掌握词条：${masteredTerms.length > 0 ? masteredTerms.join('、') : '无新增'}`,
        `- 待巩固主题：${missedTopics.length > 0 ? missedTopics.join('、') : '无'}`,
        `- 更新后的下一课建议：${nextLessonSuggestion}`,
        ...(typeof input.notes === 'string' && input.notes.trim() ? ['', '## 补充笔记', '', input.notes.trim()] : []),
      ].join('\n'),
    )
    await atomicWriteText(workspaceReal, [...recordsDirParts, fileName], recordMd)

    // Update MISSION.md frontmatter + next-lesson section
    const missionParts = ['.phytory', 'artifacts', 'learning', validSlug, 'MISSION.md']
    const { targetPath: missionAbs } = await assertSafeWorkspacePath(workspaceReal, missionParts)
    const rawMission = existsSync(missionAbs) ? await readFile(missionAbs, 'utf8') : ''
    const parsedMission = parseMarkdownFrontmatter(rawMission)
    const nextFm = {
      ...(parsedMission.ok ? parsedMission.frontmatter : { schema_version: LEARNING_TRACK_SCHEMA_VERSION, track_slug: validSlug, title: track.title }),
      next_lesson: nextLessonSuggestion,
      updated_at: nowIso,
    }
    const existingBody = parsedMission.ok ? parsedMission.body : rawMission
    const updatedBody = /##\s+最近发展区下一课建议\s*\n+[\s\S]*?(?=\n##\s+|$)/.test(existingBody)
      ? existingBody.replace(
          /(##\s+最近发展区下一课建议\s*\n+)[\s\S]*?(?=\n##\s+|$)/,
          `$1${nextLessonSuggestion}\n`,
        )
      : `${existingBody.trimEnd()}\n\n## 最近发展区下一课建议\n\n${nextLessonSuggestion}\n`
    await atomicWriteText(workspaceReal, missionParts, serializeMarkdownFrontmatter(nextFm, updatedBody))

    // Mark mastered terms inside local glossary.md ONLY (never touches root GLOSSARY.md!)
    if (masteredTerms.length > 0) {
      const masteredKeys = new Set(masteredTerms.flatMap((t) => extractTermCanonicalKeys(t)))
      const nextTerms = track.localGlossary.map((entry) => {
        const entryKeys = extractTermCanonicalKeys(entry.term)
        if (entryKeys.some((k) => masteredKeys.has(k))) {
          return { ...entry, mastered: true }
        }
        return entry
      })
      const glossaryMd = serializeLocalGlossaryMarkdown({
        trackSlug: validSlug,
        title: track.title,
        terms: nextTerms,
      })
      await atomicWriteText(workspaceReal, ['.phytory', 'artifacts', 'learning', validSlug, 'glossary.md'], glossaryMd)
    }

    const updatedTrack = await readLearningTrackSummary(workspaceReal, workspaceId, validSlug)
    return {
      recordRelativePath: `.phytory/artifacts/learning/${validSlug}/learning-records/${fileName}`,
      track: updatedTrack,
    }
  })
}

export async function upsertLocalGlossaryTerm(workspaceRoot, workspaceId, slug, input = {}) {
  const validSlug = validateTrackSlug(slug)
  const term = typeof input.term === 'string' ? input.term.trim() : ''
  const definition = typeof input.definition === 'string' ? input.definition.trim() : ''
  if (!term) fail(400, '局部词条缺少术语名称（term）')

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  return withSerialLock(`teach:track:${workspaceReal}:${validSlug}`, async () => {
    const track = await readLearningTrackSummary(workspaceReal, workspaceId, validSlug)
    const targetKeys = new Set(extractTermCanonicalKeys(term))
    const existingIdx = track.localGlossary.findIndex((entry) =>
      (typeof input.id === 'string' && input.id.trim() && entry.id === input.id.trim())
      || extractTermCanonicalKeys(entry.term).some((k) => targetKeys.has(k)),
    )

    const nextTerms = [...track.localGlossary]
    if (existingIdx >= 0) {
      const prev = nextTerms[existingIdx]
      nextTerms[existingIdx] = {
        ...prev,
        term,
        definition: definition || prev.definition,
        avoid: input.avoid !== undefined ? normalizeAvoidList(input.avoid) : prev.avoid,
        mastered: typeof input.mastered === 'boolean' ? input.mastered : prev.mastered,
        ...(typeof input.sourceLessonId === 'string' ? { sourceLessonId: input.sourceLessonId.trim() } : {}),
      }
    } else {
      if (!definition) fail(400, '新增局部词条缺少定义说明（definition）')
      nextTerms.push({
        id: `term-${slugifyWorkItemTitle(term, `item-${nextTerms.length + 1}`)}`,
        term,
        definition,
        avoid: normalizeAvoidList(input.avoid),
        mastered: input.mastered === true,
        promoted: false,
        sourceLessonId: typeof input.sourceLessonId === 'string' && input.sourceLessonId.trim()
          ? input.sourceLessonId.trim()
          : undefined,
      })
    }

    const glossaryMd = serializeLocalGlossaryMarkdown({
      trackSlug: validSlug,
      title: track.title,
      terms: nextTerms,
    })
    await atomicWriteText(workspaceReal, ['.phytory', 'artifacts', 'learning', validSlug, 'glossary.md'], glossaryMd)
    const updatedTrack = await readLearningTrackSummary(workspaceReal, workspaceId, validSlug)
    return { track: updatedTrack }
  })
}

function findLocalGlossaryTerm(track, input) {
  const byId = typeof input.termId === 'string' && input.termId.trim()
    ? track.localGlossary.find((t) => t.id === input.termId.trim())
    : null
  if (byId) return byId
  const rawTerm = typeof input.term === 'string' ? input.term.trim() : ''
  if (!rawTerm) return null
  const keys = new Set(extractTermCanonicalKeys(rawTerm))
  return track.localGlossary.find((t) => extractTermCanonicalKeys(t.term).some((k) => keys.has(k))) ?? null
}

function buildPromotionProposal(localEntry, input) {
  const term = typeof input.term === 'string' && input.term.trim() ? input.term.trim() : localEntry.term
  const definition = typeof input.definition === 'string' && input.definition.trim()
    ? input.definition.trim()
    : localEntry.definition
  const avoid = input.avoid !== undefined ? normalizeAvoidList(input.avoid) : localEntry.avoid
  const section = typeof input.section === 'string' && input.section.trim()
    ? input.section.trim()
    : '领域术语'
  return {
    target: 'glossary',
    action: 'add',
    term,
    definition,
    avoid,
    section,
  }
}

export async function checkLocalGlossaryPromotion(workspaceRoot, workspaceId, slug, input = {}) {
  const validSlug = validateTrackSlug(slug)
  const track = await readLearningTrackSummary(workspaceRoot, workspaceId, validSlug)
  const entry = findLocalGlossaryTerm(track, input)
  if (!entry) {
    fail(404, '未在当前学习工作区的局部词表里找到该词条')
  }
  if (!entry.mastered) {
    fail(400, `词条「${entry.term}」尚未标记为已掌握，请先确认学懂并标记已掌握后再升格入项目术语表`)
  }

  const proposal = buildPromotionProposal(entry, input)
  const zeroImpl = checkGlossaryZeroImplementationDetails(proposal)
  if (!zeroImpl.ok) {
    const err = new HostRouteError(422, zeroImpl.violations[0].message)
    err.code = 'IMPLEMENTATION_DETAIL_REJECTED'
    err.details = {
      code: 'IMPLEMENTATION_DETAIL_REJECTED',
      violations: zeroImpl.violations,
      term: proposal.term,
    }
    throw err
  }

  const domainEval = await evaluateDomainDocProposal(workspaceRoot, proposal)
  return {
    ...domainEval,
    zeroImplCheck: zeroImpl,
    localTerm: entry,
  }
}

export async function promoteLocalGlossaryTerm(workspaceRoot, workspaceId, slug, input = {}) {
  const validSlug = validateTrackSlug(slug)
  if (input.confirmed !== true) {
    fail(400, '升格入项目根目录 GLOSSARY.md 前必须先经用户明确确认（confirmed: true）')
  }

  const track = await readLearningTrackSummary(workspaceRoot, workspaceId, validSlug)
  const entry = findLocalGlossaryTerm(track, input)
  if (!entry) {
    fail(404, '未在当前学习工作区的局部词表里找到该词条')
  }
  if (!entry.mastered) {
    fail(400, `词条「${entry.term}」尚未标记为已掌握，请先确认掌握后再升格`)
  }

  const proposal = buildPromotionProposal(entry, input)
  const zeroImpl = checkGlossaryZeroImplementationDetails(proposal)
  if (!zeroImpl.ok) {
    const err = new HostRouteError(422, zeroImpl.violations[0].message)
    err.code = 'IMPLEMENTATION_DETAIL_REJECTED'
    err.details = {
      code: 'IMPLEMENTATION_DETAIL_REJECTED',
      violations: zeroImpl.violations,
      term: proposal.term,
    }
    throw err
  }

  // Delegate atomic writeback & conflict hard-block directly to #39 `phytory-domain-docs.mjs`
  const applied = await applyDomainDocProposal(workspaceRoot, proposal, {
    authorizeRevision: input.authorizeRevision === true,
    nodeId: typeof input.nodeId === 'string' ? input.nodeId : track.nodeId,
    sessionId: typeof input.sessionId === 'string' ? input.sessionId : undefined,
  })

  // Mark the local term as promoted inside local glossary.md
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const updatedTrack = await withSerialLock(`teach:track:${workspaceReal}:${validSlug}`, async () => {
    const fresh = await readLearningTrackSummary(workspaceReal, workspaceId, validSlug)
    const promotedAt = new Date().toISOString()
    const nextTerms = fresh.localGlossary.map((item) => {
      if (item.id === entry.id) {
        return {
          ...item,
          term: proposal.term,
          definition: proposal.definition,
          avoid: proposal.avoid,
          promoted: true,
          promotedAt,
        }
      }
      return item
    })
    const glossaryMd = serializeLocalGlossaryMarkdown({
      trackSlug: validSlug,
      title: fresh.title,
      terms: nextTerms,
    })
    await atomicWriteText(workspaceReal, ['.phytory', 'artifacts', 'learning', validSlug, 'glossary.md'], glossaryMd)
    return readLearningTrackSummary(workspaceReal, workspaceId, validSlug)
  })

  return {
    receipt: applied.receipt,
    track: updatedTrack,
  }
}

export function createPhytoryTeachHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  const prefix = `${mountPrefix}/api/phytory/teach`
  const trusted = trustedHostSet(config.trustedHosts)

  const handler = async function handlePhytoryTeach(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      // GET /tracks?workspaceId=...
      if (req.method === 'GET' && subpath === '/tracks') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const tracks = await listLearningTracks(workspace.path, workspaceId)
        return send(res, 200, { workspaceId, tracks })
      }

      // POST /tracks
      if (req.method === 'POST' && subpath === '/tracks') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const created = await createLearningTrack(workspace.path, workspaceId, body)
        return send(res, 201, created)
      }

      // Track-scoped routes: /tracks/:slug[/*]
      const trackMatch = /^\/tracks\/([^/]+)(\/.*)?$/.exec(subpath)
      if (trackMatch) {
        const slug = validateTrackSlug(decodeURIComponent(trackMatch[1]))
        const rest = trackMatch[2] || ''

        if (req.method === 'GET' && rest === '') {
          const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
          const workspace = resolveWorkspace(ctx, workspaceId)
          const track = await readLearningTrackSummary(workspace.path, workspaceId, slug)
          return send(res, 200, { track })
        }

        if (req.method === 'POST' && rest === '/render') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId)
          const workspace = resolveWorkspace(ctx, workspaceId)
          const rendered = await renderLearningTrackPage(workspace.path, workspaceId, slug, body.targetPath)
          return send(res, 200, rendered)
        }

        if (req.method === 'POST' && rest === '/quiz-handoff') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId)
          const workspace = resolveWorkspace(ctx, workspaceId)
          const result = await buildLearningQuizHandoff(workspace.path, workspaceId, slug, body.quizSummary ?? body)
          return send(res, 200, result)
        }

        if (req.method === 'POST' && rest === '/records') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId)
          const workspace = resolveWorkspace(ctx, workspaceId)
          const committed = await commitLearningRecord(workspace.path, workspaceId, slug, body)
          return send(res, 201, committed)
        }

        if (req.method === 'POST' && rest === '/glossary/terms') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId)
          const workspace = resolveWorkspace(ctx, workspaceId)
          const updated = await upsertLocalGlossaryTerm(workspace.path, workspaceId, slug, body)
          return send(res, 200, updated)
        }

        if (req.method === 'POST' && rest === '/glossary/promote-check') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId)
          const workspace = resolveWorkspace(ctx, workspaceId)
          const checked = await checkLocalGlossaryPromotion(workspace.path, workspaceId, slug, body)
          return send(res, 200, checked)
        }

        if (req.method === 'POST' && rest === '/glossary/promote') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId)
          const workspace = resolveWorkspace(ctx, workspaceId)
          const promoted = await promoteLocalGlossaryTerm(workspace.path, workspaceId, slug, body)
          return send(res, 200, promoted)
        }
      }

      fail(404, '未找到对应的状态化学习工作区接口')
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
        )
      }
      return send(res, 500, { error: error instanceof Error ? error.message : '状态化学习工作区服务处理失败' })
    }
  }

  return { handler, prefix }
}

export function registerPhytoryTeach(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  const { handler, prefix } = createPhytoryTeachHandler(ctx, config)
  const mount = () => {
    if (!webServer || typeof webServer.register !== 'function') return () => {}
    return webServer.register({ kind: 'prefix', path: prefix, handler })
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory teach stateful learning workspace routes')
  }
  return mount()
}

export { PHYTORY_TEACH_API_BASE }
