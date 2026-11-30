/** Durable Workspace Wiki reads and atomic, version-anchored digest writes. */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import { redactSensitiveText } from '../../packages/workbench-protocols/src/phytory-handoff-contract.mjs'
import { SLUG_RE, slugifyWorkItemTitle } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  withSerialLock,
} from './phytory-store.mjs'

const WIKI_INDEX_PARTS = ['.phytory', 'wiki', 'index.md']

export async function readWorkspaceWikiIndex(workspacePath) {
  if (!isPhytoryInitialized(workspacePath)) {
    await initPhytoryWorkspace(workspacePath)
  }
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspacePath, WIKI_INDEX_PARTS)
  const content = existsSync(targetPath) ? await readFile(targetPath, 'utf8') : ''
  const truth = await scanPhytoryTruth(workspaceReal)
  const readAt = new Date().toISOString()
  return {
    indexPath: '.phytory/wiki/index.md',
    content,
    pages: truth.wikiPages,
    wikiPageCount: truth.wikiPages.length,
    staleWikiCount: truth.wikiPages.filter(p => p.derivedStale).length,
    readAt,
  }
}

async function computeKeyFileAnchors(workspaceReal, relPaths = []) {
  const out = []
  for (const rawPath of relPaths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue
    const parts = rawPath.replaceAll('\\', '/').split('/').filter(Boolean)
    if (parts.length === 0 || parts.some(p => p === '.' || p === '..')) continue
    try {
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, parts)
      if (!existsSync(targetPath)) continue
      const buf = await readFile(targetPath)
      out.push({
        path: parts.join('/'),
        sha256: createHash('sha256').update(buf).digest('hex'),
      })
    } catch {
      // skip unreadable anchor path
    }
  }
  return out
}

/**
 * Atomically append a dated, version-anchored digest into `.phytory/wiki/<topicSlug>.md`
 * and keep `.phytory/wiki/index.md` updated (shared API for #48 & #50).
 */
export async function writeWorkspaceWikiDigest(workspacePath, input = {}) {
  if (!isPhytoryInitialized(workspacePath)) {
    await initPhytoryWorkspace(workspacePath)
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
  const topicSlug = typeof input.topicSlug === 'string' && SLUG_RE.test(input.topicSlug.trim())
    ? input.topicSlug.trim()
    : slugifyWorkItemTitle(input.topicTitle || input.summary || 'consensus', 'consensus')
  const topicTitle = redactSensitiveText(input.topicTitle || topicSlug).text
  const summary = redactSensitiveText(input.summary || '阶段共识沉淀').text
  const bullets = Array.isArray(input.bullets)
    ? input.bullets.map(b => redactSensitiveText(String(b ?? '')).text).filter(Boolean)
    : []
  const workItemIds = Array.isArray(input.workItemIds)
    ? [...new Set(input.workItemIds.filter(id => typeof id === 'string' && id.trim()))]
    : []

  const gitInfo = await getWorkspaceGitInfo(workspaceReal)
  const fileAnchors = await computeKeyFileAnchors(workspaceReal, Array.isArray(input.anchorFiles) ? input.anchorFiles : [])

  const pageParts = ['.phytory', 'wiki', `${topicSlug}.md`]
  const pageRelPath = pageParts.join('/')

  return withSerialLock(`wiki:${workspaceReal}`, async () => {
    const { targetPath: pagePath } = await assertSafeWorkspacePath(workspaceReal, pageParts)
    let existingBody = ''
    let existingFm = {}
    if (existsSync(pagePath)) {
      const raw = await readFile(pagePath, 'utf8')
      const parsed = parseMarkdownFrontmatter(raw)
      if (parsed.ok) {
        existingFm = parsed.frontmatter
        existingBody = parsed.body.trim()
      } else {
        existingBody = raw.trim()
      }
    }

    const nowIso = new Date().toISOString()
    const dateStr = nowIso.slice(0, 10)
    const entryBlock = buildWikiDigestEntry({
      date: dateStr,
      summary,
      bullets,
      workItemIds,
      gitCommit: gitInfo.isGitRepo ? gitInfo.gitHead : null,
      fileAnchors,
      supersededBy: typeof input.supersededBy === 'string' ? input.supersededBy : null,
    })

    const nextAnchors = {
      ...(gitInfo.isGitRepo && gitInfo.gitHead ? { git_commit: gitInfo.gitHead } : {}),
      work_item_ids: workItemIds,
      ...(fileAnchors.length > 0 ? { files: fileAnchors } : {}),
    }

    const nextFm = {
      ...existingFm,
      title: topicTitle,
      status: 'current',
      updated_at: nowIso,
      anchors: nextAnchors,
    }

    // Reverse-chronological: prepend the newest dated entry right below the page title.
    const nextBody = existingBody
      ? `${entryBlock}\n${existingBody}\n`
      : `# ${topicTitle}\n\n${entryBlock}`
    const serializedPage = serializeMarkdownFrontmatter(nextFm, nextBody)
    await atomicWriteText(workspaceReal, pageParts, serializedPage)

    // Update `.phytory/wiki/index.md` pointer list atomically
    const { targetPath: indexPath } = await assertSafeWorkspacePath(workspaceReal, WIKI_INDEX_PARTS)
    const rawIndex = existsSync(indexPath) ? await readFile(indexPath, 'utf8') : ''
    const parsedIndex = parseMarkdownFrontmatter(rawIndex)
    const indexFm = parsedIndex.ok ? { ...parsedIndex.frontmatter, updated_at: nowIso } : {
      title: '工作区百科索引',
      status: 'current',
      updated_at: nowIso,
      anchors: { work_item_ids: [] },
    }
    const indexBody = parsedIndex.ok ? parsedIndex.body : rawIndex
    const linkToken = `\`${topicSlug}.md\``
    const linkLine = `- [${topicTitle}](${topicSlug}.md)（${linkToken}，更新于 ${dateStr}）：${summary}`
    const lines = indexBody.split(/\r?\n/)
    const existingIdx = lines.findIndex(line => line.includes(`${topicSlug}.md`))
    if (existingIdx >= 0) {
      lines[existingIdx] = linkLine
    } else {
      if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('')
      lines.push(linkLine)
    }
    const serializedIndex = serializeMarkdownFrontmatter(indexFm, `${lines.join('\n').trim()}\n`)
    await atomicWriteText(workspaceReal, WIKI_INDEX_PARTS, serializedIndex)

    return {
      topicSlug,
      relativePath: pageRelPath,
      indexPath: '.phytory/wiki/index.md',
      anchors: nextAnchors,
      updatedAt: nowIso,
    }
  })
}

function buildWikiDigestEntry({
  date,
  summary,
  bullets = [],
  workItemIds = [],
  gitCommit = null,
  fileAnchors = [],
  supersededBy = null,
} = {}) {
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())
    ? date.trim()
    : new Date().toISOString().slice(0, 10)
  const heading = typeof summary === 'string' && summary.trim() ? summary.trim() : '阶段共识沉淀'
  const lines = [`## ${day} — ${heading}`, '']

  for (const item of bullets) {
    const clean = String(item ?? '').trim()
    if (clean) lines.push(`- ${clean}`)
  }

  const anchorParts = []
  if (typeof gitCommit === 'string' && gitCommit.trim()) {
    anchorParts.push(`git:\`${gitCommit.trim().slice(0, 12)}\``)
  }
  if (Array.isArray(workItemIds) && workItemIds.length > 0) {
    anchorParts.push(`work_items:${workItemIds.map(id => `\`${id}\``).join(', ')}`)
  }
  if (Array.isArray(fileAnchors) && fileAnchors.length > 0) {
    const fileList = fileAnchors
      .filter(f => f && typeof f.path === 'string' && typeof f.sha256 === 'string')
      .map(f => `\`${f.path}\`(${f.sha256.slice(0, 8)})`)
    if (fileList.length > 0) anchorParts.push(`files:${fileList.join(', ')}`)
  }
  if (anchorParts.length > 0) {
    lines.push(`- 版本锚点：${anchorParts.join(' · ')}`)
  }
  if (typeof supersededBy === 'string' && supersededBy.trim()) {
    lines.push(`- superseded_by: \`${supersededBy.trim()}\``)
  }
  lines.push('')
  return lines.join('\n')
}
