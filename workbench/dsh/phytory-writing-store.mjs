/**
 * Host-side pure Markdown write facade and `.phytory/runtime/writing/` sidecar store
 * for the Writing Trilogy (`writing-fragments`, `writing-beats`, `writing-shape`).
 *
 * Guarantees (Spec #33, Ticket #49, ADR-0006):
 * - All user documents live in user content directories (default `docs/writing/<slug>/`),
 *   never inside `.phytory/work/`.
 * - Zero mandatory YAML Frontmatter and zero redundant auto-TOC markers.
 * - Concept Grounding ledger (`Prerequisites` + `Introduced`), candidate beat rounds,
 *   and gathered source node pointers live exclusively in `.phytory/runtime/writing/<slug>.json`.
 * - Every write acquires a per-file serial lock, re-reads the current disk file, checks
 *   SHA-256 `etag`, and applies only `append` or targeted `replace_paragraph` (or initial
 *   `create`), returning `409 WRITING_ETAG_CONFLICT` with full disk content on collision
 *   so external manual edits are never silently overwritten.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PHYTORY_GITIGNORE_CONTENT } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  PHYTORY_WRITING_SCHEMA_VERSION,
  WRITING_SLUG_RE,
  applyPureMarkdownWrite,
  assertPureWritingMarkdown,
  defaultDraftPath,
  defaultFragmentsPath,
  evaluatePaperDraftAcademicGate,
  normalizeConceptGrounding,
  parseWritingFragments,
  selectCandidateBeat,
  slugifyWritingTitle,
  validateCandidateBeatSet,
  validatePaperDraftDeliverables,
  validateWritingDocumentPath,
} from '../../packages/workbench-protocols/src/phytory-writing-contract.mjs'
import { HostRouteError } from './host-utils.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  sha256Text,
  withSerialLock,
} from './phytory-store.mjs'

export class PhytoryWritingError extends HostRouteError {
  constructor(status, message, details = {}) {
    super(status, message)
    this.name = 'PhytoryWritingError'
    this.details = details
  }
}

function failWriting(status, message, details = {}) {
  return new PhytoryWritingError(status, message, details)
}

function normalizeSlug(rawSlug, fallbackTitle = 'notes') {
  if (typeof rawSlug === 'string' && WRITING_SLUG_RE.test(rawSlug.trim())) {
    return rawSlug.trim()
  }
  return slugifyWritingTitle(rawSlug || fallbackTitle, 'notes')
}

function runtimeRelativeParts(slug) {
  return ['.phytory', 'runtime', 'writing', `${slug}.json`]
}

async function ensureWritingRuntimeDir(workspaceRoot) {
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspaceRoot, ['.phytory', 'runtime', 'writing'])
  await mkdir(targetPath, { recursive: true, mode: 0o755 })

  const gitignorePath = join(workspaceReal, '.phytory', '.gitignore')
  if (!existsSync(gitignorePath)) {
    await atomicWriteText(workspaceReal, ['.phytory', '.gitignore'], PHYTORY_GITIGNORE_CONTENT)
  } else {
    const existing = await readFile(gitignorePath, 'utf8')
    const ignoresRuntime = existing.split(/\r?\n/).some((line) => line.trim() === 'runtime/' || line.trim() === 'runtime')
    if (!ignoresRuntime) {
      await atomicWriteText(workspaceReal, ['.phytory', '.gitignore'], `${existing.replace(/\s*$/u, '\n')}\nruntime/\n`)
    }
  }
  return workspaceReal
}

async function readRuntimeState(workspaceRoot, slug) {
  const { targetPath } = await assertSafeWorkspacePath(workspaceRoot, runtimeRelativeParts(slug))
  if (!existsSync(targetPath)) return null
  try {
    const raw = await readFile(targetPath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

async function writeRuntimeState(workspaceRoot, state) {
  const workspaceReal = await ensureWritingRuntimeDir(workspaceRoot)
  const parts = runtimeRelativeParts(state.slug)
  const payload = `${JSON.stringify(state, null, 2)}\n`
  await atomicWriteText(workspaceReal, parts, payload)
  return state
}

export async function readWritingDocument(workspaceRoot, rawRelativePath) {
  const check = validateWritingDocumentPath(rawRelativePath)
  if (!check.ok) {
    throw failWriting(400, check.error, { code: check.code })
  }
  const { targetPath } = await assertSafeWorkspacePath(workspaceRoot, check.segments)
  if (!existsSync(targetPath)) {
    return {
      relativePath: check.normalizedPath,
      exists: false,
      etag: null,
      content: '',
      fragmentCount: 0,
      leadingWord: '',
      paragraphs: [],
    }
  }
  const content = await readFile(targetPath, 'utf8')
  const parsed = parseWritingFragments(content)
  return {
    relativePath: check.normalizedPath,
    exists: true,
    etag: sha256Text(content),
    content,
    fragmentCount: parsed.fragmentCount,
    leadingWord: parsed.leadingWord,
    paragraphs: parsed.paragraphs,
  }
}

async function writeDocumentLocked(workspaceRoot, {
  relativePath,
  expectedEtag,
  mode,
  content,
  paragraphIndex,
  expectedParagraphText,
}) {
  const check = validateWritingDocumentPath(relativePath)
  if (!check.ok) {
    throw failWriting(400, check.error, { code: check.code })
  }
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspaceRoot, check.segments)
  return withSerialLock(`writing-doc:${workspaceReal}:${check.normalizedPath}`, async () => {
    const fileExists = existsSync(targetPath)
    const diskContent = fileExists ? await readFile(targetPath, 'utf8') : ''
    const diskEtag = fileExists ? sha256Text(diskContent) : null

    // Mandatory pre-write disk re-read & etag check whenever file exists
    if (fileExists) {
      if (mode === 'create' && expectedEtag !== diskEtag) {
        throw failWriting(
          409,
          '目标文稿已存在于磁盘且内容与当前视图不一致，已中止写入以保护已有手改内容。',
          {
            code: 'WRITING_ETAG_CONFLICT',
            relativePath: check.normalizedPath,
            expectedEtag: expectedEtag ?? null,
            diskEtag,
            diskContent,
            diskParagraphs: parseWritingFragments(diskContent).paragraphs,
          },
        )
      }
      if (mode !== 'create' && (!expectedEtag || expectedEtag !== diskEtag)) {
        throw failWriting(
          409,
          '检测到外部编辑器已修改该文稿，已中止写入以完整保留作者手改。',
          {
            code: 'WRITING_ETAG_CONFLICT',
            relativePath: check.normalizedPath,
            expectedEtag: expectedEtag ?? null,
            diskEtag,
            diskContent,
            diskParagraphs: parseWritingFragments(diskContent).paragraphs,
          },
        )
      }
    }

    const effectiveMode = !fileExists && mode === 'append' ? 'create' : mode
    const applied = applyPureMarkdownWrite(diskContent, {
      mode: effectiveMode,
      content,
      paragraphIndex,
      expectedParagraphText,
    })
    if (!applied.ok) {
      const status = applied.code === 'PARAGRAPH_MISMATCH' || applied.code === 'PARAGRAPH_OUT_OF_RANGE' ? 409 : 400
      throw failWriting(status, applied.error, {
        code: applied.code,
        relativePath: check.normalizedPath,
        ...(status === 409
          ? {
              diskEtag,
              diskContent,
              diskParagraphs: parseWritingFragments(diskContent).paragraphs,
            }
          : {}),
      })
    }

    await atomicWriteText(workspaceReal, check.segments, applied.content)
    const parsed = parseWritingFragments(applied.content)
    return {
      relativePath: check.normalizedPath,
      exists: true,
      etag: sha256Text(applied.content),
      content: applied.content,
      fragmentCount: parsed.fragmentCount,
      leadingWord: parsed.leadingWord,
      paragraphs: parsed.paragraphs,
    }
  })
}

export async function listWritingProjects(workspaceRoot) {
  const dirParts = ['.phytory', 'runtime', 'writing']
  const { targetPath } = await assertSafeWorkspacePath(workspaceRoot, dirParts)
  if (!existsSync(targetPath)) return []
  const entries = await readdir(targetPath, { withFileTypes: true }).catch(() => [])
  const projects = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const slug = entry.name.slice(0, -5)
    const state = await readRuntimeState(workspaceRoot, slug)
    if (state) projects.push(state)
  }
  projects.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
  return projects
}

export async function getWritingProjectState(workspaceRoot, rawSlug) {
  const slug = normalizeSlug(rawSlug)
  const runtimeState = await readRuntimeState(workspaceRoot, slug)
  if (!runtimeState) {
    throw failWriting(404, `未找到写作运行态：${slug}`, { code: 'WRITING_PROJECT_NOT_FOUND' })
  }
  const fragments = await readWritingDocument(workspaceRoot, runtimeState.fragmentsPath)
  const draft = await readWritingDocument(workspaceRoot, runtimeState.draftPath)
  const syncedState = {
    ...runtimeState,
    fragmentCount: fragments.fragmentCount,
    leadingWord: runtimeState.leadingWordOverride || fragments.leadingWord || runtimeState.leadingWord || '',
  }
  return { runtimeState: syncedState, fragments, draft }
}

export async function initWritingProject(workspaceRoot, input = {}) {
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : '长文写作'
  const slug = normalizeSlug(input.slug, title)
  const rawFragPath = typeof input.fragmentsPath === 'string' && input.fragmentsPath.trim()
    ? input.fragmentsPath.trim()
    : defaultFragmentsPath(slug)
  const rawDraftPath = typeof input.draftPath === 'string' && input.draftPath.trim()
    ? input.draftPath.trim()
    : defaultDraftPath(slug)

  const fragCheck = validateWritingDocumentPath(rawFragPath)
  if (!fragCheck.ok) {
    throw failWriting(400, fragCheck.error, { code: fragCheck.code })
  }
  const draftCheck = validateWritingDocumentPath(rawDraftPath)
  if (!draftCheck.ok) {
    throw failWriting(400, draftCheck.error, { code: draftCheck.code })
  }

  const workspaceReal = await ensureWritingRuntimeDir(workspaceRoot)

  return withSerialLock(`writing-state:${workspaceReal}:${slug}`, async () => {
    const existing = await readRuntimeState(workspaceReal, slug)
    const now = new Date().toISOString()

    if (typeof input.initialFragment === 'string' && input.initialFragment.trim()) {
      const pure = assertPureWritingMarkdown(input.initialFragment)
      if (!pure.ok) throw failWriting(400, pure.error, { code: pure.code })
      const currentFrag = await readWritingDocument(workspaceReal, fragCheck.normalizedPath)
      if (!currentFrag.exists) {
        await writeDocumentLocked(workspaceReal, {
          relativePath: fragCheck.normalizedPath,
          mode: 'create',
          content: input.initialFragment,
        })
      }
    }
    if (typeof input.initialDraft === 'string' && input.initialDraft.trim()) {
      const pure = assertPureWritingMarkdown(input.initialDraft)
      if (!pure.ok) throw failWriting(400, pure.error, { code: pure.code })
      const currentDraft = await readWritingDocument(workspaceReal, draftCheck.normalizedPath)
      if (!currentDraft.exists) {
        await writeDocumentLocked(workspaceReal, {
          relativePath: draftCheck.normalizedPath,
          mode: 'create',
          content: input.initialDraft,
        })
      }
    }

    const fragments = await readWritingDocument(workspaceReal, fragCheck.normalizedPath)
    const draft = await readWritingDocument(workspaceReal, draftCheck.normalizedPath)
    const conceptGrounding = normalizeConceptGrounding({
      prerequisites: input.prerequisites ?? existing?.conceptGrounding?.prerequisites ?? [],
      introduced: input.introduced ?? existing?.conceptGrounding?.introduced ?? [],
    })

    const runtimeState = {
      schemaVersion: PHYTORY_WRITING_SCHEMA_VERSION,
      slug,
      title,
      fragmentsPath: fragCheck.normalizedPath,
      draftPath: draftCheck.normalizedPath,
      pathCustomized: fragCheck.normalizedPath !== defaultFragmentsPath(slug)
        || draftCheck.normalizedPath !== defaultDraftPath(slug),
      hasWritten: fragments.exists || draft.exists,
      conceptGrounding,
      leadingWord: typeof input.leadingWord === 'string' && input.leadingWord.trim()
        ? input.leadingWord.trim()
        : (fragments.leadingWord || existing?.leadingWord || ''),
      fragmentCount: fragments.fragmentCount,
      gatheredSourceNodeIds: Array.isArray(existing?.gatheredSourceNodeIds) ? existing.gatheredSourceNodeIds : [],
      activeBeatRoundId: existing?.activeBeatRoundId ?? null,
      beatRounds: Array.isArray(existing?.beatRounds) ? existing.beatRounds : [],
      updatedAt: now,
    }
    await writeRuntimeState(workspaceReal, runtimeState)
    return { runtimeState, fragments, draft }
  })
}

export async function writeWritingProjectDocument(workspaceRoot, input = {}) {
  const slug = normalizeSlug(input.slug)
  const workspaceReal = await ensureWritingRuntimeDir(workspaceRoot)

  return withSerialLock(`writing-state:${workspaceReal}:${slug}`, async () => {
    const existing = await readRuntimeState(workspaceReal, slug)
    if (!existing) {
      throw failWriting(404, `未找到写作运行态：${slug}`, { code: 'WRITING_PROJECT_NOT_FOUND' })
    }
    const target = input.target === 'fragments' ? 'fragments' : 'draft'
    const relativePath = typeof input.relativePath === 'string' && input.relativePath.trim()
      ? input.relativePath.trim()
      : (target === 'fragments' ? existing.fragmentsPath : existing.draftPath)

    const doc = await writeDocumentLocked(workspaceReal, {
      relativePath,
      expectedEtag: input.expectedEtag,
      mode: input.mode ?? 'append',
      content: input.content ?? '',
      paragraphIndex: input.paragraphIndex,
      expectedParagraphText: input.expectedParagraphText,
    })

    const nextState = {
      ...existing,
      ...(target === 'fragments'
        ? {
            fragmentsPath: doc.relativePath,
            fragmentCount: doc.fragmentCount,
            leadingWord: existing.leadingWordOverride || doc.leadingWord || existing.leadingWord || '',
          }
        : { draftPath: doc.relativePath }),
      hasWritten: true,
      updatedAt: new Date().toISOString(),
    }
    await writeRuntimeState(workspaceReal, nextState)
    return { document: doc, runtimeState: nextState }
  })
}

export async function gatherFragmentsToPool(workspaceRoot, input = {}) {
  const slug = normalizeSlug(input.slug)
  const items = Array.isArray(input.fragments) ? input.fragments : []
  if (items.length === 0) {
    throw failWriting(400, '没有可收集的思维节点碎片。', { code: 'EMPTY_GATHER_LIST' })
  }

  const workspaceReal = await ensureWritingRuntimeDir(workspaceRoot)
  return withSerialLock(`writing-state:${workspaceReal}:${slug}`, async () => {
    const existing = await readRuntimeState(workspaceReal, slug)
    if (!existing) {
      throw failWriting(404, `未找到写作运行态：${slug}`, { code: 'WRITING_PROJECT_NOT_FOUND' })
    }

    const blocks = []
    const gatheredIds = new Set(Array.isArray(existing.gatheredSourceNodeIds) ? existing.gatheredSourceNodeIds : [])
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const text = typeof item.text === 'string' ? item.text.trim() : ''
      const title = typeof item.title === 'string' ? item.title.trim() : ''
      if (!text && !title) continue
      const line = title && text && !text.startsWith(title) ? `${title}：${text}` : (text || title)
      const pure = assertPureWritingMarkdown(line)
      if (!pure.ok) throw failWriting(400, pure.error, { code: pure.code })
      blocks.push(line)
      if (typeof item.sourceNodeId === 'string' && item.sourceNodeId.trim()) {
        gatheredIds.add(item.sourceNodeId.trim())
      }
    }
    if (blocks.length === 0) {
      throw failWriting(400, '选中节点中没有可写入的正文碎片。', { code: 'EMPTY_GATHER_LIST' })
    }

    const doc = await writeDocumentLocked(workspaceReal, {
      relativePath: existing.fragmentsPath,
      expectedEtag: input.expectedEtag,
      mode: 'append',
      content: blocks.join('\n\n'),
    })

    const nextState = {
      ...existing,
      hasWritten: true,
      fragmentCount: doc.fragmentCount,
      leadingWord: existing.leadingWordOverride || doc.leadingWord || existing.leadingWord || '',
      gatheredSourceNodeIds: [...gatheredIds],
      updatedAt: new Date().toISOString(),
    }
    await writeRuntimeState(workspaceReal, nextState)
    return { fragments: doc, runtimeState: nextState }
  })
}

export async function proposeCandidateBeatRound(workspaceRoot, input = {}) {
  const slug = normalizeSlug(input.slug)
  const workspaceReal = await ensureWritingRuntimeDir(workspaceRoot)
  return withSerialLock(`writing-state:${workspaceReal}:${slug}`, async () => {
    const existing = await readRuntimeState(workspaceReal, slug)
    if (!existing) {
      throw failWriting(404, `未找到写作运行态：${slug}`, { code: 'WRITING_PROJECT_NOT_FOUND' })
    }
    const ledger = normalizeConceptGrounding(input.conceptGrounding ?? existing.conceptGrounding)
    const validated = validateCandidateBeatSet(input.candidates, ledger)
    if (!validated.ok) {
      throw failWriting(400, validated.error, {
        code: validated.code,
        ...(validated.missingConcepts ? { missingConcepts: validated.missingConcepts } : {}),
        ...(validated.beatId ? { beatId: validated.beatId } : {}),
      })
    }

    const round = {
      roundId: typeof input.roundId === 'string' && input.roundId.trim()
        ? input.roundId.trim()
        : `round-${randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      selectedBeatId: null,
      candidates: validated.candidates,
    }

    const nextState = {
      ...existing,
      conceptGrounding: ledger,
      activeBeatRoundId: round.roundId,
      beatRounds: [...(Array.isArray(existing.beatRounds) ? existing.beatRounds : []), round],
      updatedAt: new Date().toISOString(),
    }
    await writeRuntimeState(workspaceReal, nextState)
    return { round, runtimeState: nextState }
  })
}

export async function selectCandidateBeatAndAppend(workspaceRoot, input = {}) {
  const slug = normalizeSlug(input.slug)
  const beatId = typeof input.beatId === 'string' ? input.beatId.trim() : ''
  if (!beatId) {
    throw failWriting(400, '请指定要选定的候选节拍 id。', { code: 'MISSING_BEAT_ID' })
  }

  const workspaceReal = await ensureWritingRuntimeDir(workspaceRoot)
  return withSerialLock(`writing-state:${workspaceReal}:${slug}`, async () => {
    const existing = await readRuntimeState(workspaceReal, slug)
    if (!existing) {
      throw failWriting(404, `未找到写作运行态：${slug}`, { code: 'WRITING_PROJECT_NOT_FOUND' })
    }
    const rounds = Array.isArray(existing.beatRounds) ? existing.beatRounds : []
    const targetRoundId = typeof input.roundId === 'string' && input.roundId.trim()
      ? input.roundId.trim()
      : existing.activeBeatRoundId
    const roundIdx = rounds.findIndex((r) => r && r.roundId === targetRoundId)
    if (roundIdx < 0) {
      throw failWriting(404, '未找到对应的候选节拍轮次。', { code: 'ROUND_NOT_FOUND' })
    }

    const selection = selectCandidateBeat({
      ledger: existing.conceptGrounding,
      round: rounds[roundIdx],
      beatId,
    })
    if (!selection.ok) {
      throw failWriting(400, selection.error, {
        code: selection.code,
        ...(selection.missingConcepts ? { missingConcepts: selection.missingConcepts } : {}),
      })
    }

    // Write beat markdown to draft via pre-write disk re-read + etag check BEFORE mutating runtime state!
    const draftDoc = await writeDocumentLocked(workspaceReal, {
      relativePath: existing.draftPath,
      expectedEtag: input.expectedEtag,
      mode: 'append',
      content: selection.selectedBeat.markdownAppend,
    })

    const nextRounds = rounds.map((r, idx) => (idx === roundIdx ? selection.round : r))
    const nextState = {
      ...existing,
      hasWritten: true,
      conceptGrounding: selection.ledger,
      beatRounds: nextRounds,
      activeBeatRoundId: selection.round.roundId,
      updatedAt: new Date().toISOString(),
    }
    await writeRuntimeState(workspaceReal, nextState)
    return {
      selectedBeat: selection.selectedBeat,
      round: selection.round,
      draft: draftDoc,
      runtimeState: nextState,
    }
  })
}

export async function updateWritingGroundingOrPaths(workspaceRoot, input = {}) {
  const slug = normalizeSlug(input.slug)
  const workspaceReal = await ensureWritingRuntimeDir(workspaceRoot)
  return withSerialLock(`writing-state:${workspaceReal}:${slug}`, async () => {
    const existing = await readRuntimeState(workspaceReal, slug)
    if (!existing) {
      throw failWriting(404, `未找到写作运行态：${slug}`, { code: 'WRITING_PROJECT_NOT_FOUND' })
    }

    let nextFragmentsPath = existing.fragmentsPath
    let nextDraftPath = existing.draftPath
    if (typeof input.fragmentsPath === 'string' && input.fragmentsPath.trim()) {
      const check = validateWritingDocumentPath(input.fragmentsPath)
      if (!check.ok) throw failWriting(400, check.error, { code: check.code })
      nextFragmentsPath = check.normalizedPath
    }
    if (typeof input.draftPath === 'string' && input.draftPath.trim()) {
      const check = validateWritingDocumentPath(input.draftPath)
      if (!check.ok) throw failWriting(400, check.error, { code: check.code })
      nextDraftPath = check.normalizedPath
    }

    const nextGrounding = input.conceptGrounding
      ? normalizeConceptGrounding(input.conceptGrounding)
      : existing.conceptGrounding

    const fragments = await readWritingDocument(workspaceReal, nextFragmentsPath)
    const draft = await readWritingDocument(workspaceReal, nextDraftPath)

    const nextState = {
      ...existing,
      ...(typeof input.title === 'string' && input.title.trim() ? { title: input.title.trim() } : {}),
      fragmentsPath: nextFragmentsPath,
      draftPath: nextDraftPath,
      pathCustomized: nextFragmentsPath !== defaultFragmentsPath(slug)
        || nextDraftPath !== defaultDraftPath(slug),
      conceptGrounding: nextGrounding,
      ...(typeof input.leadingWord === 'string'
        ? { leadingWordOverride: input.leadingWord.trim(), leadingWord: input.leadingWord.trim() || fragments.leadingWord }
        : {}),
      fragmentCount: fragments.fragmentCount,
      updatedAt: new Date().toISOString(),
    }
    await writeRuntimeState(workspaceReal, nextState)
    return { runtimeState: nextState, fragments, draft }
  })
}

/**
 * Host-side verification of `/paper-draft` academic gate when writing-trilogy nodes
 * are connected via one-way `fan-in`. Verifies `research/paper-audits/<slug>.md`
 * actually exists on disk (fail-closed) and optionally validates deliverables.
 */
export async function verifyPaperDraftGateOnWorkspace(workspaceRoot, input = {}) {
  const rawSources = Array.isArray(input.upstreamSources) ? input.upstreamSources : []
  const verifiedSources = []

  for (const src of rawSources) {
    if (!src || typeof src !== 'object') continue
    if (src.kind === 'paper-audit' || (typeof src.path === 'string' && /^research\/paper-audits\/.+\.md$/i.test(src.path.trim()))) {
      const rel = String(src.path ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
      const parts = rel.split('/').filter(Boolean)
      try {
        const { targetPath } = await assertSafeWorkspacePath(workspaceRoot, parts)
        if (existsSync(targetPath)) {
          verifiedSources.push({ ...src, path: parts.join('/') })
        }
      } catch {
        // Non-existent or unsafe audit path does not count as authoritative evidence.
      }
      continue
    }
    verifiedSources.push(src)
  }

  const gate = evaluatePaperDraftAcademicGate({
    claimSensitive: input.claimSensitive !== false,
    upstreamSources: verifiedSources,
  })

  const deliverables = (typeof input.draftMarkdown === 'string' || typeof input.humanizedMarkdown === 'string')
    ? validatePaperDraftDeliverables({
        draftMarkdown: input.draftMarkdown ?? '',
        humanizedMarkdown: input.humanizedMarkdown ?? '',
      })
    : null

  return { gate, deliverables }
}
