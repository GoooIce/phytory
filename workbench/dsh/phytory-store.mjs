/**
 * Host-side local `.phytory/` Markdown + YAML Frontmatter truth store and atomic write facade.
 *
 * Guarantees (ADR-0003):
 * - Single-file & per-directory serial locking (prevents sequence-number collisions on concurrent creates)
 * - Atomic `fsync + rename` writes with symlink escape rejection
 * - Immutable short `id` & stable `01-<initial-slug>.md` filename (title edits never rename files)
 * - Lossless passthrough for unknown frontmatter fields and `extensions.<packId>`
 * - Optimistic concurrency via SHA-256 `etag` (`409 ETAG_CONFLICT`)
 * - Malformed YAML files are never overwritten; surfaced in `parseErrors`
 * - Isolated from the append-only human & hypothesis ledgers (ADR-0002)
 */
import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  parseMarkdownFrontmatter,
  serializeMarkdownFrontmatter,
} from '../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  ARTIFACT_CATEGORIES,
  PHYTORY_GITIGNORE_CONTENT,
  PHYTORY_RUNTIME_DIRS,
  PHYTORY_TRUTH_DIRS,
  PHYTORY_WORK_SCHEMA_VERSION,
  SLUG_RE,
  WORK_ITEM_ID_RE,
  detectDependencyCycle,
  getDefaultWorkItemState,
  getIdPrefixForKind,
  getWorkItemDomain,
  isValidWorkItemState,
  isWorkItemKind,
  slugifyWorkItemTitle,
  validateWorkItemFrontmatter,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  canAdvanceDiagnosticPhase,
  canCompleteDiagnosticLoop,
  createInitialDiagnosticState,
  hasRecordedRedRepro,
  normalizeDiagnosticState,
  redactDiagnosticState,
  renderDiagnosticMarkdownBody,
} from '../../packages/workbench-protocols/src/phytory-diagnostics-contract.mjs'
import { redactSensitiveText } from '../../packages/workbench-protocols/src/redaction.mjs'
import {
  isValidDecisionExecutionMode,
  isValidDecisionType,
  normalizeDecisionsSoFar,
} from '../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs'
import {
  normalizeHandedOffSpecs,
} from '../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs'
import { HostRouteError } from './host-utils.mjs'

const execFileAsync = promisify(execFile)
const SERIAL_LOCKS = new Map()
const SEQ_PREFIX_RE = /^(\d{2,})-(.+)\.md$/i
const DEFAULT_WIKI_INDEX = [
  '---',
  'title: 工作区百科索引',
  'status: current',
  'anchors:',
  '  work_item_ids: []',
  '---',
  '',
  '# 工作区百科索引',
  '',
  '本目录记录跨会话演进的项目事实、阶段共识与排障经验。根目录的 `GLOSSARY.md` 和 `docs/adr/` 继续按既有约定维护。',
  '',
].join('\n')

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function toPosix(relPath) {
  return relPath.split(sep).join('/')
}

export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export async function withSerialLock(lockKey, action) {
  const prev = SERIAL_LOCKS.get(lockKey) ?? Promise.resolve()
  let release
  const gate = new Promise(resolveGate => { release = resolveGate })
  const tail = prev.then(() => gate)
  SERIAL_LOCKS.set(lockKey, tail)
  await prev
  try {
    return await action()
  } finally {
    release()
    if (SERIAL_LOCKS.get(lockKey) === tail) SERIAL_LOCKS.delete(lockKey)
  }
}

export async function assertSafeWorkspacePath(workspaceRoot, relativeParts = []) {
  const wsStat = await stat(workspaceRoot).catch(() => null)
  if (!wsStat?.isDirectory()) {
    throw new HostRouteError(404, '工作区目录不可用')
  }
  const workspaceReal = await realpath(workspaceRoot)
  let cur = workspaceReal
  for (let i = 0; i < relativeParts.length; i += 1) {
    const seg = relativeParts[i]
    if (typeof seg !== 'string' || !seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\') || seg.includes('\0')) {
      throw new HostRouteError(400, '工作区路径包含非法片段')
    }
    const next = resolve(cur, seg)
    if (next !== cur + sep + seg) {
      throw new HostRouteError(403, '路径越界已被拒绝')
    }
    const st = await lstat(next).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
    if (st) {
      if (st.isSymbolicLink()) {
        throw new HostRouteError(403, '拒绝通过符号链接读写 .phytory/ 真源')
      }
      if (i < relativeParts.length - 1 && !st.isDirectory()) {
        throw new HostRouteError(403, '路径中间节点不是目录')
      }
    }
    cur = next
  }
  return { workspaceReal, targetPath: cur }
}

export async function atomicWriteText(workspaceRoot, relativeParts, content) {
  const { targetPath } = await assertSafeWorkspacePath(workspaceRoot, relativeParts)
  const parent = dirname(targetPath)
  await mkdir(parent, { recursive: true, mode: 0o755 })
  const tempPath = join(parent, `.${randomUUID()}.tmp`)
  let handle
  try {
    handle = await open(tempPath, 'wx', 0o644)
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(tempPath, targetPath)
    const dirHandle = await open(parent, 'r')
    try {
      await dirHandle.sync()
    } catch {
      // Directory fsync may be unsupported on some virtual filesystems.
    } finally {
      await dirHandle.close().catch(() => {})
    }
  } finally {
    if (handle) await handle.close().catch(() => {})
    await unlink(tempPath).catch(() => {})
  }
  return targetPath
}

function hasGitAncestor(startDir) {
  let cur = resolve(startDir)
  try {
    cur = realpathSync(cur)
  } catch {
    // Fall back to resolved path if workspaceRoot does not yet exist.
  }
  for (;;) {
    if (existsSync(join(cur, '.git'))) return true
    const parent = dirname(cur)
    if (parent === cur) return false
    cur = parent
  }
}

export async function getWorkspaceGitInfo(workspaceRoot, options = {}) {
  const hasGlossary = existsSync(join(workspaceRoot, 'GLOSSARY.md'))
  const hasAdrDir = existsSync(join(workspaceRoot, 'docs', 'adr'))
  if (options?.gitInfo && typeof options.gitInfo === 'object') {
    return {
      isGitRepo: Boolean(options.gitInfo.isGitRepo),
      gitHead: options.gitInfo.gitHead ?? null,
      hasGlossary: options.gitInfo.hasGlossary ?? hasGlossary,
      hasAdrDir: options.gitInfo.hasAdrDir ?? hasAdrDir,
    }
  }
  const execFileFn = typeof options?.execFileFn === 'function' ? options.execFileFn : null
  if (!execFileFn && !process.env.GIT_DIR && !hasGitAncestor(workspaceRoot)) {
    return { isGitRepo: false, gitHead: null, hasGlossary, hasAdrDir }
  }
  const runner = execFileFn ?? execFileAsync
  try {
    const { stdout: inside } = await runner('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: workspaceRoot,
      timeout: 3000,
    })
    if (inside.trim() !== 'true') {
      return { isGitRepo: false, gitHead: null, hasGlossary, hasAdrDir }
    }
    try {
      const { stdout: head } = await runner('git', ['rev-parse', 'HEAD'], {
        cwd: workspaceRoot,
        timeout: 3000,
      })
      return { isGitRepo: true, gitHead: head.trim() || null, hasGlossary, hasAdrDir }
    } catch {
      return { isGitRepo: true, gitHead: null, hasGlossary, hasAdrDir }
    }
  } catch {
    return { isGitRepo: false, gitHead: null, hasGlossary, hasAdrDir }
  }
}

export function isPhytoryInitialized(workspaceRoot) {
  return existsSync(join(workspaceRoot, '.phytory', '.gitignore'))
    && existsSync(join(workspaceRoot, '.phytory', 'work'))
}

/**
 * Initialize `.phytory/` two-layer directory contract and `.phytory/.gitignore`.
 * Preserves root `GLOSSARY.md` and `docs/adr/` untouched.
 */
export async function initPhytoryWorkspace(workspaceRoot) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot, ['.phytory'])
  return withSerialLock(`init:${workspaceReal}`, async () => {
    for (const relDir of [...PHYTORY_TRUTH_DIRS, ...PHYTORY_RUNTIME_DIRS]) {
      const parts = ['.phytory', ...relDir.split('/')]
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, parts)
      await mkdir(targetPath, { recursive: true, mode: 0o755 })
    }

    const gitignoreParts = ['.phytory', '.gitignore']
    const gitignorePath = join(workspaceReal, ...gitignoreParts)
    let nextGitignore = PHYTORY_GITIGNORE_CONTENT
    if (existsSync(gitignorePath)) {
      const existing = await readFile(gitignorePath, 'utf8')
      const ignoresRuntime = existing.split(/\r?\n/).some(line => line.trim() === 'runtime/' || line.trim() === 'runtime')
      nextGitignore = ignoresRuntime
        ? existing
        : `${existing.replace(/\s*$/u, '\n')}\nruntime/\n`
    }
    if (!existsSync(gitignorePath) || (await readFile(gitignorePath, 'utf8')) !== nextGitignore) {
      await atomicWriteText(workspaceReal, gitignoreParts, nextGitignore)
    }

    const wikiIndexPath = join(workspaceReal, '.phytory', 'wiki', 'index.md')
    if (!existsSync(wikiIndexPath)) {
      await atomicWriteText(workspaceReal, ['.phytory', 'wiki', 'index.md'], DEFAULT_WIKI_INDEX)
    }

    return {
      workspacePath: workspaceReal,
      initialized: true,
    }
  })
}

async function collectMarkdownFilesRecursive(dirPath, workspaceReal, out = []) {
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(dirPath, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      await collectMarkdownFilesRecursive(full, workspaceReal, out)
    } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') {
      out.push({ fullPath: full, relativePath: toPosix(relative(workspaceReal, full)) })
    }
  }
  return out
}

function inferKindAndParentFromPath(relativePath) {
  const parts = relativePath.split('/')
  // .phytory/work/...
  if (parts[0] !== '.phytory' || parts[1] !== 'work') return { kind: null, parentSlug: null, slug: basename(relativePath, '.md') }
  const section = parts[2]
  if (section === 'efforts' && parts.length === 5 && parts[4] === 'map.md') {
    return { kind: 'effort', parentSlug: null, slug: parts[3] }
  }
  if (section === 'efforts' && parts.length === 6 && parts[4] === 'issues') {
    return { kind: 'decision', parentSlug: parts[3], slug: basename(parts[5], '.md') }
  }
  if (section === 'specs' && parts.length === 5 && parts[4] === 'spec.md') {
    return { kind: 'spec', parentSlug: null, slug: parts[3] }
  }
  if (section === 'specs' && parts.length === 6 && parts[4] === 'issues') {
    return { kind: 'slice', parentSlug: parts[3], slug: basename(parts[5], '.md') }
  }
  if (section === 'triage' && parts.length === 4) {
    return { kind: 'triage', parentSlug: null, slug: basename(parts[3], '.md') }
  }
  if (section === 'diagnostics' && parts.length === 4) {
    return { kind: 'diagnostic', parentSlug: null, slug: basename(parts[3], '.md') }
  }
  return { kind: null, parentSlug: null, slug: basename(relativePath, '.md') }
}

function normalizeStructuredItems(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (typeof entry === 'string' && entry.trim()) {
      out.push({ id: `item-${i + 1}`, text: entry.trim() })
    } else if (isPlainObject(entry) && typeof entry.text === 'string' && entry.text.trim()) {
      out.push({
        id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `item-${i + 1}`,
        text: entry.text.trim(),
      })
    }
  }
  return out
}

function extractTriageMeta(fm) {
  const meta = {}
  if (typeof fm.triage_category === 'string' && fm.triage_category.trim()) meta.category = fm.triage_category.trim()
  if (typeof fm.triage_step === 'string' && fm.triage_step.trim()) meta.step = fm.triage_step.trim()
  if (typeof fm.brief_complete === 'boolean') meta.briefComplete = fm.brief_complete
  if (typeof fm.triage_closed === 'boolean') meta.closed = fm.triage_closed
  if (typeof fm.triage_closed_at === 'string' && fm.triage_closed_at.trim()) meta.closedAt = fm.triage_closed_at.trim()
  if (typeof fm.triage_exit_target === 'string' && fm.triage_exit_target.trim()) meta.exitTarget = fm.triage_exit_target.trim()
  if (typeof fm.triage_exit_ref === 'string' && fm.triage_exit_ref.trim()) meta.exitRef = fm.triage_exit_ref.trim()
  if (typeof fm.wontfix_reason === 'string' && fm.wontfix_reason.trim()) meta.wontfixReason = fm.wontfix_reason.trim()
  if (typeof fm.existing_implementation_ref === 'string' && fm.existing_implementation_ref.trim()) {
    meta.existingImplementationRef = fm.existing_implementation_ref.trim()
  }
  if (typeof fm.out_of_scope_ref === 'string' && fm.out_of_scope_ref.trim()) {
    meta.outOfScopeRef = fm.out_of_scope_ref.trim()
  }
  if (typeof fm.triage_verification_status === 'string' && fm.triage_verification_status.trim()) {
    meta.verificationStatus = fm.triage_verification_status.trim()
  }
  if (typeof fm.triage_verification_summary === 'string' && fm.triage_verification_summary.trim()) {
    meta.verificationSummary = fm.triage_verification_summary.trim()
  }
  return Object.keys(meta).length > 0 ? meta : undefined
}

function applyTriageMetaToFrontmatter(targetFm, triageMeta) {
  if (!isPlainObject(triageMeta)) return
  if (triageMeta.category !== undefined) targetFm.triage_category = triageMeta.category
  if (triageMeta.step !== undefined) targetFm.triage_step = triageMeta.step
  if (triageMeta.briefComplete !== undefined) targetFm.brief_complete = Boolean(triageMeta.briefComplete)
  if (triageMeta.closed !== undefined) targetFm.triage_closed = Boolean(triageMeta.closed)
  if (triageMeta.closedAt !== undefined) targetFm.triage_closed_at = triageMeta.closedAt
  if (triageMeta.exitTarget !== undefined) targetFm.triage_exit_target = triageMeta.exitTarget
  if (triageMeta.exitRef !== undefined) targetFm.triage_exit_ref = triageMeta.exitRef
  if (triageMeta.wontfixReason !== undefined) targetFm.wontfix_reason = triageMeta.wontfixReason
  if (triageMeta.existingImplementationRef !== undefined) {
    targetFm.existing_implementation_ref = triageMeta.existingImplementationRef
  }
  if (triageMeta.outOfScopeRef !== undefined) targetFm.out_of_scope_ref = triageMeta.outOfScopeRef
  if (triageMeta.verificationStatus !== undefined) targetFm.triage_verification_status = triageMeta.verificationStatus
  if (triageMeta.verificationSummary !== undefined) targetFm.triage_verification_summary = triageMeta.verificationSummary
}

function buildWorkItemRecord(fm, body, relativePath, inferred, etag, mtimeMs, workspacePath = '') {
  const kind = fm.kind
  const domain = getWorkItemDomain(kind)
  const blockedBy = Array.isArray(fm.blocked_by)
    ? [...new Set(fm.blocked_by.filter(v => typeof v === 'string' && WORK_ITEM_ID_RE.test(v)))]
    : []
  const extensions = isPlainObject(fm.extensions) ? structuredClone(fm.extensions) : {}
  const triageMeta = kind === 'triage' ? extractTriageMeta(fm) : undefined

  const parentSlug = Object.hasOwn(fm, 'parent_slug')
    ? (typeof fm.parent_slug === 'string' && fm.parent_slug.trim() ? fm.parent_slug.trim() : null)
    : inferred.parentSlug

  let safeTitle = fm.title.trim()
  let safeBody = body
  let diagnosticRecord
  let redReproRecorded = typeof fm.red_repro_recorded === 'boolean' ? fm.red_repro_recorded : undefined

  if (kind === 'diagnostic') {
    const redactionOpts = workspacePath ? { workspacePath } : {}
    safeTitle = redactSensitiveText(safeTitle, redactionOpts).text
    safeBody = redactSensitiveText(safeBody, redactionOpts).text
    const normalizedDiag = normalizeDiagnosticState(fm.diagnostic)
    const redactedDiag = redactDiagnosticState(normalizedDiag, redactionOpts).state
    diagnosticRecord = redactedDiag
    redReproRecorded = hasRecordedRedRepro(redactedDiag) || (fm.diagnostic === undefined && Boolean(fm.red_repro_recorded))
  }

  return {
    id: fm.id.trim(),
    schemaVersion: typeof fm.schema_version === 'number' ? fm.schema_version : PHYTORY_WORK_SCHEMA_VERSION,
    kind,
    domain,
    title: safeTitle,
    state: fm.state,
    relativePath,
    slug: inferred.slug,
    parentSlug,
    parentId: typeof fm.parent_id === 'string' && fm.parent_id.trim() ? fm.parent_id.trim() : null,
    blockedBy,
    claimedBy: typeof fm.claimed_by === 'string' && fm.claimed_by.trim() ? fm.claimed_by.trim() : null,
    claimedAt: typeof fm.claimed_at === 'string' && fm.claimed_at.trim() ? fm.claimed_at.trim() : null,
    ...(typeof fm.slice_pattern === 'string' ? { slicePattern: fm.slice_pattern } : {}),
    ...(typeof fm.bound_skill === 'string' && fm.bound_skill.trim() ? { boundSkill: fm.bound_skill.trim() } : {}),
    ...(fm.slice_profile === 'code' || fm.slice_profile === 'research' || fm.slice_profile === 'hybrid' ? { sliceProfile: fm.slice_profile } : {}),
    ...(typeof fm.require_human_gate === 'boolean' ? { requireHumanGate: fm.require_human_gate } : {}),
    ...(typeof fm.pause_reason === 'string' ? { pauseReason: fm.pause_reason } : {}),
    ...(typeof fm.brake_stage === 'string' ? { brakeStage: fm.brake_stage } : {}),
    ...(typeof redReproRecorded === 'boolean' ? { redReproRecorded } : {}),
    ...(diagnosticRecord ? { diagnostic: diagnosticRecord } : {}),
    ...(typeof fm.destination === 'string' ? { destination: fm.destination } : {}),
    ...(typeof fm.verification_seam === 'string' ? { verificationSeam: fm.verification_seam } : {}),
    ...(typeof fm.verification_seam_confirmed === 'boolean' ? { verificationSeamConfirmed: fm.verification_seam_confirmed } : {}),
    ...(typeof fm.verification_seam_confirmed_at === 'string' && fm.verification_seam_confirmed_at.trim() ? { verificationSeamConfirmedAt: fm.verification_seam_confirmed_at.trim() } : {}),
    ...(typeof fm.verification_seam_rounds === 'number' ? { verificationSeamRounds: fm.verification_seam_rounds } : {}),
    ...(fm.source_mode === 'session' || fm.source_mode === 'map' ? { sourceMode: fm.source_mode } : {}),
    ...(typeof fm.source_effort_id === 'string' && fm.source_effort_id.trim() ? { sourceEffortId: fm.source_effort_id.trim() } : {}),
    ...(typeof fm.source_effort_slug === 'string' && fm.source_effort_slug.trim() ? { sourceEffortSlug: fm.source_effort_slug.trim() } : {}),
    ...(typeof fm.source_node_id === 'string' && fm.source_node_id.trim() ? { sourceNodeId: fm.source_node_id.trim() } : {}),
    ...(typeof fm.partial_spec === 'boolean' ? { partialSpec: fm.partial_spec } : {}),
    ...(Array.isArray(fm.source_decision_ids) ? { sourceDecisionIds: fm.source_decision_ids.filter(v => typeof v === 'string' && v.trim()) } : {}),
    ...(Array.isArray(fm.source_research_paths) ? { sourceResearchPaths: fm.source_research_paths.filter(v => typeof v === 'string' && v.trim()) } : {}),
    ...(Array.isArray(fm.source_prototype_refs) ? { sourcePrototypeRefs: fm.source_prototype_refs.filter(v => typeof v === 'string' && v.trim()) } : {}),
    ...(Array.isArray(fm.handed_off_specs) ? { handedOffSpecs: normalizeHandedOffSpecs(fm.handed_off_specs) } : {}),
    ...(isValidDecisionType(fm.decision_type) ? { decisionType: fm.decision_type } : {}),
    ...(isValidDecisionExecutionMode(fm.execution_mode) ? { executionMode: fm.execution_mode } : {}),
    ...(typeof fm.research_path === 'string' && fm.research_path.trim() ? { researchPath: fm.research_path.trim() } : {}),
    ...(Array.isArray(fm.decisions_so_far) ? { decisionsSoFar: normalizeDecisionsSoFar(fm.decisions_so_far) } : {}),
    ...(normalizeStructuredItems(fm.fog_items) ? { fogItems: normalizeStructuredItems(fm.fog_items) } : {}),
    ...(normalizeStructuredItems(fm.out_of_scope_items) ? { outOfScopeItems: normalizeStructuredItems(fm.out_of_scope_items) } : {}),
    ...(triageMeta ? { triageMeta } : {}),
    extensions,
    body: safeBody,
    etag,
    mtimeMs,
  }
}

async function computeFileSha256(workspaceReal, relFilePath) {
  if (typeof relFilePath !== 'string' || !relFilePath.trim()) return null
  const parts = relFilePath.replaceAll('\\', '/').split('/').filter(Boolean)
  if (parts.some(seg => seg === '.' || seg === '..')) return null
  try {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, parts)
    const content = await readFile(targetPath)
    return createHash('sha256').update(content).digest('hex')
  } catch {
    return null
  }
}

async function scanWikiPages(workspaceReal, gitInfo, workItemsById) {
  const wikiDir = join(workspaceReal, '.phytory', 'wiki')
  if (!existsSync(wikiDir)) return []
  const files = await collectMarkdownFilesRecursive(wikiDir, workspaceReal)
  const pages = []

  for (const file of files) {
    const raw = await readFile(file.fullPath, 'utf8')
    const etag = sha256Text(raw)
    const slug = basename(file.relativePath, '.md')
    const parsed = parseMarkdownFrontmatter(raw)
    if (!parsed.ok) {
      pages.push({
        slug,
        title: slug,
        relativePath: file.relativePath,
        status: 'stale',
        derivedStale: true,
        staleReasons: [`Frontmatter 解析异常（第 ${parsed.error.line} 行）`],
        anchors: {},
        updatedAt: null,
        etag,
      })
      continue
    }

    const fm = parsed.frontmatter
    const rawAnchors = isPlainObject(fm.anchors) ? fm.anchors : {}
    const gitCommit = typeof rawAnchors.git_commit === 'string' && rawAnchors.git_commit.trim()
      ? rawAnchors.git_commit.trim()
      : null
    const workItemIds = Array.isArray(rawAnchors.work_item_ids)
      ? rawAnchors.work_item_ids.filter(id => typeof id === 'string' && id.trim())
      : []
    const anchoredFiles = Array.isArray(rawAnchors.files)
      ? rawAnchors.files
        .filter(item => isPlainObject(item) && typeof item.path === 'string' && typeof item.sha256 === 'string')
        .map(item => ({ path: item.path.trim(), sha256: item.sha256.trim().toLowerCase() }))
      : []

    const staleReasons = []
    if (fm.status === 'stale') {
      staleReasons.push('百科页面已标记为 stale')
    }
    if (gitCommit && gitInfo.isGitRepo && gitInfo.gitHead && gitInfo.gitHead !== gitCommit) {
      staleReasons.push(`Git 提交锚点已漂移（${gitCommit.slice(0, 7)} → ${gitInfo.gitHead.slice(0, 7)}）`)
    }
    for (const fileAnchor of anchoredFiles) {
      const currentSha = await computeFileSha256(workspaceReal, fileAnchor.path)
      if (!currentSha) {
        staleReasons.push(`关键文件缺失：${fileAnchor.path}`)
      } else if (currentSha !== fileAnchor.sha256) {
        staleReasons.push(`关键文件哈希已变更：${fileAnchor.path}`)
      }
    }
    for (const refId of workItemIds) {
      if (!workItemsById.has(refId)) {
        staleReasons.push(`关联工作项已移除：${refId}`)
      }
    }

    const status = fm.status === 'archived'
      ? 'archived'
      : (fm.status === 'stale' ? 'stale' : 'current')

    pages.push({
      slug,
      title: typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : slug,
      relativePath: file.relativePath,
      status,
      derivedStale: status !== 'archived' && staleReasons.length > 0,
      staleReasons,
      anchors: {
        ...(gitCommit ? { gitCommit } : {}),
        ...(workItemIds.length > 0 ? { workItemIds } : {}),
        ...(anchoredFiles.length > 0 ? { files: anchoredFiles } : {}),
      },
      updatedAt: typeof fm.updated_at === 'string' ? fm.updated_at : null,
      etag,
    })
  }

  pages.sort((a, b) => a.slug.localeCompare(b.slug))
  return pages
}

async function scanArtifacts(workspaceReal) {
  const artifactsRoot = join(workspaceReal, '.phytory', 'artifacts')
  if (!existsSync(artifactsRoot)) return []
  const out = []

  const walk = async (dirPath, category, packId) => {
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.isSymbolicLink()) continue
      const full = join(dirPath, entry.name)
      if (entry.isDirectory()) {
        await walk(full, category, packId)
      } else if (entry.isFile()) {
        const rel = toPosix(relative(workspaceReal, full))
        const st = await stat(full).catch(() => null)
        let title = basename(entry.name, extname(entry.name))
        let workItemIds = []
        if (extname(entry.name).toLowerCase() === '.md') {
          const raw = await readFile(full, 'utf8').catch(() => '')
          const parsed = parseMarkdownFrontmatter(raw)
          if (parsed.ok) {
            if (typeof parsed.frontmatter.title === 'string' && parsed.frontmatter.title.trim()) {
              title = parsed.frontmatter.title.trim()
            }
            const refs = new Set()
            if (typeof parsed.frontmatter.work_item_id === 'string' && parsed.frontmatter.work_item_id.trim()) {
              refs.add(parsed.frontmatter.work_item_id.trim())
            }
            for (const key of ['work_item_ids', 'related_ids']) {
              if (Array.isArray(parsed.frontmatter[key])) {
                for (const id of parsed.frontmatter[key]) {
                  if (typeof id === 'string' && id.trim()) refs.add(id.trim())
                }
              }
            }
            workItemIds = [...refs].sort()
          }
        }
        out.push({
          id: `art:${sha256Text(rel).slice(0, 10)}`,
          category,
          packId,
          title,
          relativePath: rel,
          workItemIds,
          mtimeMs: st?.mtimeMs ?? 0,
        })
      }
    }
  }

  for (const cat of ARTIFACT_CATEGORIES) {
    const catDir = join(artifactsRoot, cat)
    if (existsSync(catDir)) await walk(catDir, cat, null)
  }
  const packsDir = join(artifactsRoot, 'packs')
  if (existsSync(packsDir)) {
    const packEntries = await readdir(packsDir, { withFileTypes: true }).catch(() => [])
    for (const entry of packEntries) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.')) {
        await walk(join(packsDir, entry.name), 'packs', entry.name)
      }
    }
  }

  out.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  return out
}

async function scanOutOfScope(workspaceReal) {
  const dir = join(workspaceReal, '.phytory', 'out-of-scope')
  if (!existsSync(dir)) return []
  const files = await collectMarkdownFilesRecursive(dir, workspaceReal)
  const records = []
  for (const file of files) {
    const st = await stat(file.fullPath).catch(() => null)
    const raw = await readFile(file.fullPath, 'utf8').catch(() => '')
    const parsed = parseMarkdownFrontmatter(raw)
    const slug = basename(file.relativePath, '.md')
    const title = parsed.ok && typeof parsed.frontmatter.title === 'string' && parsed.frontmatter.title.trim()
      ? parsed.frontmatter.title.trim()
      : slug
    records.push({
      slug,
      title,
      relativePath: file.relativePath,
      mtimeMs: st?.mtimeMs ?? 0,
    })
  }
  records.sort((a, b) => a.slug.localeCompare(b.slug))
  return records
}

/**
 * Scan all Markdown truth files under `.phytory/` without mutating any disk file.
 */
export async function scanPhytoryTruth(workspaceRoot) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const gitInfo = await getWorkspaceGitInfo(workspaceReal)
  const initialized = isPhytoryInitialized(workspaceReal)
  if (!initialized) {
    return {
      workspacePath: workspaceReal,
      initialized: false,
      ...gitInfo,
      workItems: [],
      wikiPages: [],
      artifacts: [],
      outOfScope: [],
      parseErrors: [],
    }
  }

  const workDir = join(workspaceReal, '.phytory', 'work')
  const mdFiles = await collectMarkdownFilesRecursive(workDir, workspaceReal)
  const workItems = []
  const parseErrors = []

  for (const file of mdFiles) {
    const inferred = inferKindAndParentFromPath(file.relativePath)
    if (!inferred.kind) continue // Skip research notes or non-work-item markdown files in work/
    const raw = await readFile(file.fullPath, 'utf8')
    const st = await stat(file.fullPath)
    const etag = sha256Text(raw)
    const parsed = parseMarkdownFrontmatter(raw)
    if (!parsed.ok) {
      parseErrors.push({
        relativePath: file.relativePath,
        fileName: basename(file.relativePath),
        line: parsed.error.line,
        message: parsed.error.message,
        rawPreview: raw.slice(0, 600),
      })
      continue
    }

    const fm = {
      ...parsed.frontmatter,
      kind: parsed.frontmatter.kind ?? inferred.kind,
    }
    const validation = validateWorkItemFrontmatter(fm)
    if (!validation.ok) {
      parseErrors.push({
        relativePath: file.relativePath,
        fileName: basename(file.relativePath),
        line: 2,
        message: validation.error,
        rawPreview: raw.slice(0, 600),
      })
      continue
    }

    workItems.push(buildWorkItemRecord(fm, parsed.body, file.relativePath, inferred, etag, st.mtimeMs, workspaceReal))
  }

  workItems.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  parseErrors.sort((a, b) => a.relativePath.localeCompare(b.relativePath))

  const workItemsById = new Map(workItems.map(item => [item.id, item]))
  const [wikiPages, artifacts, outOfScope] = await Promise.all([
    scanWikiPages(workspaceReal, gitInfo, workItemsById),
    scanArtifacts(workspaceReal),
    scanOutOfScope(workspaceReal),
  ])

  return {
    workspacePath: workspaceReal,
    initialized: true,
    ...gitInfo,
    workItems,
    wikiPages,
    artifacts,
    outOfScope,
    parseErrors,
  }
}

function generateWorkItemId(kind) {
  return `${getIdPrefixForKind(kind)}-${randomBytes(4).toString('hex')}`
}

async function allocateNextSequenceNumber(dirPath) {
  await mkdir(dirPath, { recursive: true, mode: 0o755 })
  const entries = await readdir(dirPath).catch(() => [])
  let maxSeq = 0
  for (const name of entries) {
    const match = SEQ_PREFIX_RE.exec(name)
    if (match) {
      const seq = Number.parseInt(match[1], 10)
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq
    }
  }
  return String(maxSeq + 1).padStart(2, '0')
}

function resolveTargetDirParts(kind, slug, parentSlug) {
  if (kind === 'effort') {
    return { dirParts: ['.phytory', 'work', 'efforts', slug], fixedFileName: 'map.md' }
  }
  if (kind === 'spec') {
    return { dirParts: ['.phytory', 'work', 'specs', slug], fixedFileName: 'spec.md' }
  }
  if (kind === 'decision') {
    if (!parentSlug || !SLUG_RE.test(parentSlug)) {
      throw new HostRouteError(400, '创建决策票需要有效的探索地图目录标识（parentSlug）')
    }
    return { dirParts: ['.phytory', 'work', 'efforts', parentSlug, 'issues'], fixedFileName: null }
  }
  if (kind === 'slice') {
    if (!parentSlug || !SLUG_RE.test(parentSlug)) {
      throw new HostRouteError(400, '创建执行切片需要有效的规格目录标识（parentSlug）')
    }
    return { dirParts: ['.phytory', 'work', 'specs', parentSlug, 'issues'], fixedFileName: null }
  }
  if (kind === 'triage') {
    return { dirParts: ['.phytory', 'work', 'triage'], fixedFileName: null }
  }
  if (kind === 'diagnostic') {
    return { dirParts: ['.phytory', 'work', 'diagnostics'], fixedFileName: null }
  }
  throw new HostRouteError(400, `不支持的工作项类型：${String(kind)}`)
}

/**
 * Create a new work item under `.phytory/work/` with conflict-free sequence allocation,
 * strict 3-domain state validation, atomic `fsync + rename`, and lossless `extensions.<packId>`.
 */
export async function createWorkItem(workspaceRoot, input) {
  if (!isPlainObject(input)) throw new HostRouteError(400, '请求体必须是 JSON 对象')
  const { kind } = input
  if (!isWorkItemKind(kind)) {
    throw new HostRouteError(400, `不支持的工作项类型：${String(kind)}`)
  }
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) {
    throw new HostRouteError(400, '工作项标题不能为空')
  }
  const state = input.state ?? getDefaultWorkItemState(kind)
  if (!isValidWorkItemState(kind, state)) {
    throw new HostRouteError(400, `状态 "${String(state)}" 不属于 ${kind} 所在状态域`)
  }

  const slug = typeof input.slug === 'string' && SLUG_RE.test(input.slug.trim())
    ? input.slug.trim()
    : slugifyWorkItemTitle(title, kind)
  const parentSlug = typeof input.parentSlug === 'string' && input.parentSlug.trim()
    ? input.parentSlug.trim()
    : null

  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const { dirParts, fixedFileName } = resolveTargetDirParts(kind, slug, parentSlug)
  const lockKey = `dir:${workspaceReal}:${dirParts.join('/')}`

  return withSerialLock(lockKey, async () => {
    const { targetPath: dirPath } = await assertSafeWorkspacePath(workspaceReal, dirParts)
    let fileName
    if (fixedFileName) {
      fileName = fixedFileName
      if (existsSync(join(dirPath, fileName))) {
        throw new HostRouteError(409, `目标真源已存在：${[...dirParts, fileName].join('/')}`)
      }
    } else {
      const seq = await allocateNextSequenceNumber(dirPath)
      fileName = `${seq}-${slug}.md`
    }

    const id = typeof input.id === 'string' && WORK_ITEM_ID_RE.test(input.id.trim())
      ? input.id.trim()
      : generateWorkItemId(kind)

    const blockedBy = Array.isArray(input.blockedBy)
      ? [...new Set(input.blockedBy.filter(v => typeof v === 'string' && WORK_ITEM_ID_RE.test(v)))]
      : []

    let safeTitle = title
    let body = typeof input.body === 'string' ? input.body : ''
    let diagnosticPayload
    let effectiveRedRepro = typeof input.redReproRecorded === 'boolean' ? input.redReproRecorded : undefined

    if (kind === 'diagnostic') {
      const redactionOpts = { workspacePath: workspaceReal }
      safeTitle = redactSensitiveText(title, redactionOpts).text
      const normalizedDiag = input.diagnostic !== undefined
        ? normalizeDiagnosticState(input.diagnostic)
        : createInitialDiagnosticState()
      const phaseCheck = canAdvanceDiagnosticPhase(normalizedDiag, normalizedDiag.phase)
      if (!phaseCheck.ok) {
        const err = new HostRouteError(409, phaseCheck.error)
        err.code = phaseCheck.code
        throw err
      }
      if ((state === 'in_progress' || state === 'verifying' || state === 'done') && !hasRecordedRedRepro(normalizedDiag)) {
        const err = new HostRouteError(409, 'Phase 1 硬门禁阻断：未录得至少 1 条实跑变红复现输出，不能将故障诊断环推进至执行或完成状态。')
        err.code = 'DIAGNOSTIC_PHASE1_RED_GATE'
        throw err
      }
      diagnosticPayload = redactDiagnosticState(normalizedDiag, redactionOpts).state
      effectiveRedRepro = hasRecordedRedRepro(diagnosticPayload)
      body = body
        ? redactSensitiveText(body, redactionOpts).text
        : renderDiagnosticMarkdownBody(diagnosticPayload)
    }

    const nowIso = new Date().toISOString()
    const frontmatter = {
      id,
      schema_version: PHYTORY_WORK_SCHEMA_VERSION,
      kind,
      title: safeTitle,
      state,
      ...(typeof input.parentId === 'string' && input.parentId.trim() ? { parent_id: input.parentId.trim() } : {}),
      ...(parentSlug ? { parent_slug: parentSlug } : {}),
      blocked_by: blockedBy,
      claimed_by: typeof input.claimedBy === 'string' && input.claimedBy.trim() ? input.claimedBy.trim() : null,
      claimed_at: typeof input.claimedBy === 'string' && input.claimedBy.trim() ? (input.claimedAt ?? nowIso) : null,
      ...(typeof input.slicePattern === 'string' && input.slicePattern.trim() ? { slice_pattern: input.slicePattern.trim() } : {}),
      ...(typeof input.boundSkill === 'string' && input.boundSkill.trim() ? { bound_skill: input.boundSkill.trim() } : {}),
      ...(input.sliceProfile === 'code' || input.sliceProfile === 'research' || input.sliceProfile === 'hybrid' ? { slice_profile: input.sliceProfile } : {}),
      ...(typeof input.requireHumanGate === 'boolean' ? { require_human_gate: input.requireHumanGate } : {}),
      ...(typeof input.pauseReason === 'string' && input.pauseReason.trim() ? { pause_reason: input.pauseReason.trim() } : {}),
      ...(typeof input.brakeStage === 'string' && input.brakeStage.trim() ? { brake_stage: input.brakeStage.trim() } : {}),
      ...(typeof effectiveRedRepro === 'boolean' ? { red_repro_recorded: effectiveRedRepro } : {}),
      ...(diagnosticPayload ? { diagnostic: diagnosticPayload } : {}),
      ...(typeof input.destination === 'string' && input.destination.trim() ? { destination: input.destination.trim() } : {}),
      ...(typeof input.verificationSeam === 'string' && input.verificationSeam.trim() ? { verification_seam: input.verificationSeam.trim() } : {}),
      ...(typeof input.verificationSeamConfirmed === 'boolean' ? { verification_seam_confirmed: input.verificationSeamConfirmed } : {}),
      ...(typeof input.verificationSeamConfirmedAt === 'string' && input.verificationSeamConfirmedAt.trim() ? { verification_seam_confirmed_at: input.verificationSeamConfirmedAt.trim() } : {}),
      ...(typeof input.verificationSeamRounds === 'number' ? { verification_seam_rounds: input.verificationSeamRounds } : {}),
      ...(input.sourceMode === 'session' || input.sourceMode === 'map' ? { source_mode: input.sourceMode } : {}),
      ...(typeof input.sourceEffortId === 'string' && input.sourceEffortId.trim() ? { source_effort_id: input.sourceEffortId.trim() } : {}),
      ...(typeof input.sourceEffortSlug === 'string' && input.sourceEffortSlug.trim() ? { source_effort_slug: input.sourceEffortSlug.trim() } : {}),
      ...(typeof input.sourceNodeId === 'string' && input.sourceNodeId.trim() ? { source_node_id: input.sourceNodeId.trim() } : {}),
      ...(typeof input.partialSpec === 'boolean' ? { partial_spec: input.partialSpec } : {}),
      ...(Array.isArray(input.sourceDecisionIds) ? { source_decision_ids: input.sourceDecisionIds } : {}),
      ...(Array.isArray(input.sourceResearchPaths) ? { source_research_paths: input.sourceResearchPaths } : {}),
      ...(Array.isArray(input.sourcePrototypeRefs) ? { source_prototype_refs: input.sourcePrototypeRefs } : {}),
      ...(Array.isArray(input.handedOffSpecs) ? { handed_off_specs: normalizeHandedOffSpecs(input.handedOffSpecs) } : {}),
      ...(isValidDecisionType(input.decisionType) ? { decision_type: input.decisionType } : {}),
      ...(isValidDecisionExecutionMode(input.executionMode) ? { execution_mode: input.executionMode } : {}),
      ...(typeof input.researchPath === 'string' && input.researchPath.trim() ? { research_path: input.researchPath.trim() } : {}),
      ...(Array.isArray(input.decisionsSoFar) ? { decisions_so_far: normalizeDecisionsSoFar(input.decisionsSoFar) } : {}),
      ...(Array.isArray(input.fogItems) ? { fog_items: input.fogItems } : {}),
      ...(Array.isArray(input.outOfScopeItems) ? { out_of_scope_items: input.outOfScopeItems } : {}),
      ...(isPlainObject(input.extensions) && Object.keys(input.extensions).length > 0
        ? { extensions: structuredClone(input.extensions) }
        : {}),
    }
    if (kind === 'triage' && isPlainObject(input.triageMeta)) {
      applyTriageMetaToFrontmatter(frontmatter, input.triageMeta)
    }

    const validation = validateWorkItemFrontmatter(frontmatter)
    if (!validation.ok) {
      throw new HostRouteError(400, validation.error)
    }

    const serialized = serializeMarkdownFrontmatter(frontmatter, body)
    const relParts = [...dirParts, fileName]
    const writtenPath = await atomicWriteText(workspaceReal, relParts, serialized)
    const st = await stat(writtenPath)
    const relativePath = relParts.join('/')
    const inferred = inferKindAndParentFromPath(relativePath)
    return buildWorkItemRecord(frontmatter, body, relativePath, inferred, sha256Text(serialized), st.mtimeMs, workspaceReal)
  })
}

/**
 * Update an existing work item in-place by immutable short `id`.
 * Never renames the file on title updates, enforces optional `expectedEtag` optimistic locking,
 * checks cycles on `blockedBy`, and preserves unknown frontmatter fields + `extensions.<packId>`.
 */
export async function updateWorkItem(workspaceRoot, workItemId, patch) {
  if (!WORK_ITEM_ID_RE.test(String(workItemId ?? ''))) {
    throw new HostRouteError(400, '无效的工作项 ID')
  }
  if (!isPlainObject(patch)) {
    throw new HostRouteError(400, '更新载荷必须是 JSON 对象')
  }

  const truth = await scanPhytoryTruth(workspaceRoot)
  const existing = truth.workItems.find(item => item.id === workItemId)
  if (!existing) {
    throw new HostRouteError(404, `未找到工作项：${workItemId}`)
  }

  const relParts = existing.relativePath.split('/')
  const lockKey = `file:${truth.workspacePath}:${existing.relativePath}`

  return withSerialLock(lockKey, async () => {
    const { targetPath } = await assertSafeWorkspacePath(truth.workspacePath, relParts)
    const currentRaw = await readFile(targetPath, 'utf8')
    const currentEtag = sha256Text(currentRaw)

    if (typeof patch.expectedEtag === 'string' && patch.expectedEtag && patch.expectedEtag !== currentEtag) {
      const diskParsed = parseMarkdownFrontmatter(currentRaw)
      const diskFm = diskParsed.ok ? diskParsed.frontmatter : null
      const error = new HostRouteError(409, '磁盘文件已被外部修改，请先处理冲突')
      error.code = 'ETAG_CONFLICT'
      error.details = {
        code: 'ETAG_CONFLICT',
        workItemId,
        relativePath: existing.relativePath,
        expectedEtag: patch.expectedEtag,
        diskEtag: currentEtag,
        diskContent: currentRaw,
        ...(diskFm && typeof diskFm.title === 'string' ? { diskTitle: diskFm.title.trim() } : {}),
        ...(diskParsed.ok ? { diskBody: diskParsed.body } : {}),
        ...(diskFm && typeof diskFm.state === 'string' ? { diskState: diskFm.state } : {}),
        ...(diskFm ? { diskClaimedBy: typeof diskFm.claimed_by === 'string' ? diskFm.claimed_by : null } : {}),
      }
      throw error
    }

    const parsed = parseMarkdownFrontmatter(currentRaw)
    if (!parsed.ok) {
      throw new HostRouteError(409, `目标文件 YAML Frontmatter 已损坏（第 ${parsed.error.line} 行），拒绝覆写`)
    }

    const nextFm = structuredClone(parsed.frontmatter)
    const kind = nextFm.kind ?? existing.kind
    nextFm.id = existing.id
    nextFm.kind = kind
    nextFm.schema_version = nextFm.schema_version ?? PHYTORY_WORK_SCHEMA_VERSION

    if (patch.title !== undefined) {
      const nextTitle = typeof patch.title === 'string' ? patch.title.trim() : ''
      if (!nextTitle) throw new HostRouteError(400, '工作项标题不能为空')
      nextFm.title = nextTitle
    }
    if (patch.state !== undefined) {
      if (!isValidWorkItemState(kind, patch.state)) {
        throw new HostRouteError(400, `状态 "${String(patch.state)}" 不属于 ${kind} 所在状态域`)
      }
      nextFm.state = patch.state
    }
    let moveToParentSlug = null
    if (patch.parentSlug !== undefined) {
      if (kind !== 'decision' && kind !== 'slice') {
        throw new HostRouteError(400, '当前工作项类型不支持跨类移入父区域框，请改用显式升格或立案操作')
      }
      if (patch.parentSlug === null || patch.parentSlug === '') {
        nextFm.parent_slug = null
        nextFm.parent_id = null
      } else if (typeof patch.parentSlug === 'string' && SLUG_RE.test(patch.parentSlug.trim())) {
        const targetParentSlug = patch.parentSlug.trim()
        nextFm.parent_slug = targetParentSlug
        if (targetParentSlug !== existing.parentSlug) {
          moveToParentSlug = targetParentSlug
        }
      } else {
        throw new HostRouteError(400, '目标父区域标识不合法')
      }
    }
    if (patch.parentId !== undefined) {
      nextFm.parent_id = typeof patch.parentId === 'string' && patch.parentId.trim() ? patch.parentId.trim() : null
    }
    if (patch.blockedBy !== undefined) {
      if (!Array.isArray(patch.blockedBy) || !patch.blockedBy.every(id => typeof id === 'string' && WORK_ITEM_ID_RE.test(id))) {
        throw new HostRouteError(400, 'blockedBy 必须由合法的工作项 ID 组成')
      }
      const uniqueBlockers = [...new Set(patch.blockedBy)]
      // Validate cycle freedom against current graph (excluding existing edges into workItemId)
      const others = truth.workItems.map(item => (
        item.id === workItemId ? { ...item, blockedBy: [] } : item
      ))
      for (const blockerId of uniqueBlockers) {
        if (detectDependencyCycle(others, blockerId, workItemId)) {
          throw new HostRouteError(400, `依赖边 ${blockerId} → ${workItemId} 会形成循环依赖，已拒绝写入`)
        }
        const self = others.find(item => item.id === workItemId)
        if (self) self.blockedBy.push(blockerId)
      }
      nextFm.blocked_by = uniqueBlockers
    }
    if (patch.claimedBy !== undefined) {
      if (patch.claimedBy === null || patch.claimedBy === '') {
        nextFm.claimed_by = null
        nextFm.claimed_at = null
      } else if (typeof patch.claimedBy === 'string') {
        nextFm.claimed_by = patch.claimedBy.trim()
        nextFm.claimed_at = typeof patch.claimedAt === 'string' ? patch.claimedAt : new Date().toISOString()
      } else {
        throw new HostRouteError(400, 'claimedBy 必须是字符串或 null')
      }
    }
    if (patch.slicePattern !== undefined) nextFm.slice_pattern = patch.slicePattern
    if (patch.boundSkill !== undefined) {
      if (patch.boundSkill === null || patch.boundSkill === '') delete nextFm.bound_skill
      else nextFm.bound_skill = String(patch.boundSkill).trim()
    }
    if (patch.sliceProfile !== undefined) {
      if (patch.sliceProfile === null || patch.sliceProfile === '') delete nextFm.slice_profile
      else nextFm.slice_profile = String(patch.sliceProfile).trim()
    }
    if (patch.requireHumanGate !== undefined) nextFm.require_human_gate = Boolean(patch.requireHumanGate)
    if (patch.pauseReason !== undefined) nextFm.pause_reason = patch.pauseReason
    if (patch.brakeStage !== undefined) nextFm.brake_stage = patch.brakeStage
    if (patch.redReproRecorded !== undefined) nextFm.red_repro_recorded = Boolean(patch.redReproRecorded)
    if (patch.diagnostic !== undefined) nextFm.diagnostic = normalizeDiagnosticState(patch.diagnostic)
    if (patch.destination !== undefined) nextFm.destination = patch.destination
    if (patch.verificationSeam !== undefined) nextFm.verification_seam = patch.verificationSeam
    if (patch.verificationSeamConfirmed !== undefined) nextFm.verification_seam_confirmed = Boolean(patch.verificationSeamConfirmed)
    if (patch.verificationSeamConfirmedAt !== undefined) nextFm.verification_seam_confirmed_at = patch.verificationSeamConfirmedAt
    if (patch.verificationSeamRounds !== undefined) nextFm.verification_seam_rounds = patch.verificationSeamRounds
    if (patch.sourceMode !== undefined) nextFm.source_mode = patch.sourceMode
    if (patch.sourceEffortId !== undefined) nextFm.source_effort_id = patch.sourceEffortId
    if (patch.sourceEffortSlug !== undefined) nextFm.source_effort_slug = patch.sourceEffortSlug
    if (patch.sourceNodeId !== undefined) nextFm.source_node_id = patch.sourceNodeId
    if (patch.partialSpec !== undefined) nextFm.partial_spec = Boolean(patch.partialSpec)
    if (patch.sourceDecisionIds !== undefined) nextFm.source_decision_ids = patch.sourceDecisionIds
    if (patch.sourceResearchPaths !== undefined) nextFm.source_research_paths = patch.sourceResearchPaths
    if (patch.sourcePrototypeRefs !== undefined) nextFm.source_prototype_refs = patch.sourcePrototypeRefs
    if (patch.handedOffSpecs !== undefined) nextFm.handed_off_specs = normalizeHandedOffSpecs(patch.handedOffSpecs)
    if (patch.decisionType !== undefined) {
      if (patch.decisionType === null || patch.decisionType === '') {
        delete nextFm.decision_type
      } else if (isValidDecisionType(patch.decisionType)) {
        nextFm.decision_type = patch.decisionType
      } else {
        throw new HostRouteError(400, `无效的决策票类型：${String(patch.decisionType)}`)
      }
    }
    if (patch.executionMode !== undefined) {
      if (patch.executionMode === null || patch.executionMode === '') {
        delete nextFm.execution_mode
      } else if (isValidDecisionExecutionMode(patch.executionMode)) {
        nextFm.execution_mode = patch.executionMode
      } else {
        throw new HostRouteError(400, `无效的执行模式：${String(patch.executionMode)}`)
      }
    }
    if (patch.researchPath !== undefined) {
      if (patch.researchPath === null || patch.researchPath === '') delete nextFm.research_path
      else nextFm.research_path = String(patch.researchPath).trim()
    }
    if (patch.decisionsSoFar !== undefined) {
      nextFm.decisions_so_far = normalizeDecisionsSoFar(patch.decisionsSoFar)
    }
    if (patch.fogItems !== undefined) nextFm.fog_items = patch.fogItems
    if (patch.outOfScopeItems !== undefined) nextFm.out_of_scope_items = patch.outOfScopeItems
    if (kind === 'triage' && patch.triageMeta !== undefined) {
      applyTriageMetaToFrontmatter(nextFm, patch.triageMeta)
    }
    if (patch.extensions !== undefined) {
      if (!isPlainObject(patch.extensions)) throw new HostRouteError(400, 'extensions 必须是按 packId 组织的对象')
      nextFm.extensions = {
        ...(isPlainObject(nextFm.extensions) ? nextFm.extensions : {}),
        ...structuredClone(patch.extensions),
      }
    }

    let nextBody = patch.body !== undefined ? String(patch.body) : parsed.body

    if (kind === 'diagnostic') {
      const redactionOpts = { workspacePath: truth.workspacePath }
      const nextDiag = normalizeDiagnosticState(nextFm.diagnostic)
      const phaseCheck = canAdvanceDiagnosticPhase(nextDiag, nextDiag.phase)
      if (!phaseCheck.ok) {
        const err = new HostRouteError(409, phaseCheck.error)
        err.code = phaseCheck.code
        throw err
      }
      if ((nextFm.state === 'in_progress' || nextFm.state === 'verifying' || nextFm.state === 'done') && !hasRecordedRedRepro(nextDiag)) {
        const err = new HostRouteError(409, 'Phase 1 硬门禁阻断：必须先录得至少 1 条实跑变红复现输出，才能推进故障诊断环状态。')
        err.code = 'DIAGNOSTIC_PHASE1_RED_GATE'
        throw err
      }
      if (nextFm.state === 'done') {
        const completeCheck = canCompleteDiagnosticLoop(nextDiag)
        if (!completeCheck.ok) {
          const err = new HostRouteError(409, completeCheck.error)
          err.code = completeCheck.code
          err.details = { missingItems: completeCheck.missingItems }
          throw err
        }
      }
      const redactedDiag = redactDiagnosticState(nextDiag, redactionOpts).state
      nextFm.diagnostic = redactedDiag
      nextFm.red_repro_recorded = hasRecordedRedRepro(redactedDiag)
      nextFm.title = redactSensitiveText(String(nextFm.title ?? ''), redactionOpts).text
      nextBody = redactSensitiveText(nextBody, redactionOpts).text
    }

    const validation = validateWorkItemFrontmatter(nextFm)
    if (!validation.ok) {
      throw new HostRouteError(400, validation.error)
    }

    const serialized = serializeMarkdownFrontmatter(nextFm, nextBody)
    let finalRelParts = relParts
    if (moveToParentSlug) {
      const { dirParts } = resolveTargetDirParts(kind, existing.slug, moveToParentSlug)
      const dirLockKey = `dir:${truth.workspacePath}:${dirParts.join('/')}`
      finalRelParts = await withSerialLock(dirLockKey, async () => {
        const { targetPath: targetDirPath } = await assertSafeWorkspacePath(truth.workspacePath, dirParts)
        const seq = await allocateNextSequenceNumber(targetDirPath)
        const baseSlug = existing.slug.replace(/^\d{2,}-/, '') || slugifyWorkItemTitle(nextFm.title, kind)
        const nextFileName = `${seq}-${baseSlug}.md`
        const nextParts = [...dirParts, nextFileName]
        await atomicWriteText(truth.workspacePath, nextParts, serialized)
        await unlink(targetPath)
        return nextParts
      })
    } else {
      await atomicWriteText(truth.workspacePath, relParts, serialized)
    }
    const finalRelPath = finalRelParts.join('/')
    const { targetPath: writtenPath } = await assertSafeWorkspacePath(truth.workspacePath, finalRelParts)
    const st = await stat(writtenPath)
    const inferred = inferKindAndParentFromPath(finalRelPath)
    return buildWorkItemRecord(nextFm, nextBody, finalRelPath, inferred, sha256Text(serialized), st.mtimeMs, truth.workspacePath)
  })
}

/**
 * Create a non-blocking context pointer Markdown artifact promoted from a Thought Node.
 * Stored under `.phytory/artifacts/handoffs/` so it stays outside the work-item dependency DAG.
 */
export async function createContextPointer(workspaceRoot, input) {
  if (!isPlainObject(input)) throw new HostRouteError(400, '请求体必须是 JSON 对象')
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) throw new HostRouteError(400, '上下文指针标题不能为空')

  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const dirParts = ['.phytory', 'artifacts', 'handoffs']
  const lockKey = `dir:${workspaceReal}:${dirParts.join('/')}`

  return withSerialLock(lockKey, async () => {
    const { targetPath: dirPath } = await assertSafeWorkspacePath(workspaceReal, dirParts)
    const seq = await allocateNextSequenceNumber(dirPath)
    const slug = slugifyWorkItemTitle(title, 'context-pointer')
    const fileName = `${seq}-ptr-${slug}.md`
    const relParts = [...dirParts, fileName]

    const workItemIds = Array.isArray(input.workItemIds)
      ? [...new Set(input.workItemIds.filter(id => typeof id === 'string' && WORK_ITEM_ID_RE.test(id)))]
      : []

    const frontmatter = {
      title,
      pointer_kind: 'context-pointer',
      ...(typeof input.sourceNodeId === 'string' && input.sourceNodeId.trim()
        ? { source_node_id: input.sourceNodeId.trim() }
        : {}),
      ...(typeof input.summary === 'string' && input.summary.trim()
        ? { summary: input.summary.trim() }
        : {}),
      ...(workItemIds.length > 0 ? { work_item_ids: workItemIds } : {}),
      created_at: new Date().toISOString(),
    }
    const body = typeof input.body === 'string' ? input.body : ''
    const serialized = serializeMarkdownFrontmatter(frontmatter, body)
    const writtenPath = await atomicWriteText(workspaceReal, relParts, serialized)
    const st = await stat(writtenPath)
    const relativePath = relParts.join('/')
    return {
      id: `art:${sha256Text(relativePath).slice(0, 10)}`,
      category: 'handoffs',
      packId: null,
      title,
      relativePath,
      workItemIds,
      mtimeMs: st.mtimeMs,
    }
  })
}

/**
 * Resolve and verify a regular file inside `workspaceRoot` for safe external opening.
 */
export async function resolveSafeWorkspaceFile(workspaceRoot, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.startsWith('/') || relativePath.startsWith('\\')) {
    throw new HostRouteError(400, '文件路径必须是工作区内的相对路径')
  }
  const normalized = relativePath.replaceAll('\\', '/')
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some(seg => seg === '.' || seg === '..')) {
    throw new HostRouteError(403, '拒绝访问工作区外的路径')
  }
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspaceRoot, parts)
  const st = await lstat(targetPath).catch(() => null)
  if (!st || !st.isFile()) {
    throw new HostRouteError(404, `未找到目标文件：${normalized}`)
  }
  return {
    workspaceReal,
    targetPath,
    relativePath: parts.join('/'),
  }
}

/**
 * Physically remove a work item Markdown file (only invoked after explicit dangerous boundary confirmation).
 */
export async function deleteWorkItemFile(workspaceRoot, workItemId, { expectedEtag } = {}) {
  if (!WORK_ITEM_ID_RE.test(String(workItemId ?? ''))) {
    throw new HostRouteError(400, '无效的工作项 ID')
  }
  const truth = await scanPhytoryTruth(workspaceRoot)
  const existing = truth.workItems.find(item => item.id === workItemId)
  if (!existing) {
    throw new HostRouteError(404, `未找到工作项：${workItemId}`)
  }
  const relParts = existing.relativePath.split('/')
  const lockKey = `file:${truth.workspacePath}:${existing.relativePath}`

  return withSerialLock(lockKey, async () => {
    const { targetPath } = await assertSafeWorkspacePath(truth.workspacePath, relParts)
    if (typeof expectedEtag === 'string' && expectedEtag) {
      const currentRaw = await readFile(targetPath, 'utf8')
      const currentEtag = sha256Text(currentRaw)
      if (currentEtag !== expectedEtag) {
        const error = new HostRouteError(409, '磁盘文件已被外部修改，已中止删除')
        error.code = 'ETAG_CONFLICT'
        throw error
      }
    }
    await unlink(targetPath)
    return { deletedId: workItemId, relativePath: existing.relativePath }
  })
}
