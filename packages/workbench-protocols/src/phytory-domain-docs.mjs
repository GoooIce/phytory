/**
 * Domain Modeling (`GLOSSARY.md` & `docs/adr/`) contract, parser, conflict detector,
 * and deterministic diff generator (Spec #33, Ticket #39; reusable by Ticket #40 & #45).
 *
 * Strictly operates on workspace-root `GLOSSARY.md` and `docs/adr/NNNN-*.md`
 * and stays isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from './frontmatter.mjs'
import { slugifyWorkItemTitle } from './phytory-work-contract.mjs'

export const DOMAIN_DOC_API_BASE = '/thoughtdag/api/phytory/domain-docs'
export const DOMAIN_DOC_PROPOSAL_SCHEMA = 'domain-doc-proposal/1'
export const DOMAIN_DOC_RECEIPT_SCHEMA = 'domain-doc-receipt/1'
export const DOMAIN_DOC_TOOL_NAME = 'apply_domain_doc_update'

export const ADR_STATUSES = Object.freeze(['proposed', 'accepted', 'superseded', 'deprecated'])

const TERM_HEADING_RE = /^\*\*([^*]+)\*\*\s*[:：]\s*(.*)$/
const AVOID_LINE_RE = /^_Avoid_\s*[:：]\s*(.+)$/i
const SECTION_H3_RE = /^###\s+(.+)$/
const ADR_FILE_RE = /^(\d{4})-([a-z0-9-]+)\.md$/i

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Extract normalized canonical keys from a glossary term header like
 * `前沿（Frontier）` -> `['前沿（frontier）', '前沿', 'frontier']`.
 */
export function extractTermCanonicalKeys(rawTerm) {
  if (typeof rawTerm !== 'string') return []
  const trimmed = rawTerm.trim()
  if (!trimmed) return []
  const keys = new Set()
  const norm = (value) => value.toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim()
  const full = norm(trimmed)
  if (full) keys.add(full)

  // Split parenthetical bilingual form e.g. `前沿（Frontier）` or `Frontier (前沿)`
  const parenMatch = /^([^()（）]+)[(（]([^()（）]+)[)）]$/.exec(trimmed)
  if (parenMatch) {
    const left = norm(parenMatch[1])
    const right = norm(parenMatch[2])
    if (left) keys.add(left)
    if (right) keys.add(right)
  }
  return [...keys]
}

export function normalizeAvoidList(avoid) {
  if (Array.isArray(avoid)) {
    return [...new Set(avoid.map(v => String(v ?? '').trim()).filter(Boolean))]
  }
  if (typeof avoid === 'string') {
    return [...new Set(avoid.split(/[、,，;；/]+/).map(v => v.trim()).filter(Boolean))]
  }
  return []
}

/**
 * Parse root `GLOSSARY.md` into structured term entries with exact 1-based line ranges.
 */
export function parseGlossaryMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return []
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const entries = []
  let currentSection = ''

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const h3 = SECTION_H3_RE.exec(line.trim())
    if (h3) {
      currentSection = h3[1].trim()
      i += 1
      continue
    }

    const termMatch = TERM_HEADING_RE.exec(line.trim())
    if (!termMatch) {
      i += 1
      continue
    }

    const startLineIndex = i
    const term = termMatch[1].trim()
    const inlineDef = termMatch[2].trim()
    const defLines = inlineDef ? [inlineDef] : []
    let avoid = []
    let endLineIndex = i

    i += 1
    while (i < lines.length) {
      const next = lines[i]
      const trimmed = next.trim()
      if (!trimmed) {
        break
      }
      if (/^#{1,6}\s+/.test(trimmed) || TERM_HEADING_RE.test(trimmed)) {
        break
      }
      const avoidMatch = AVOID_LINE_RE.exec(trimmed)
      if (avoidMatch) {
        avoid = normalizeAvoidList(avoidMatch[1])
        endLineIndex = i
        i += 1
        continue
      }
      defLines.push(trimmed)
      endLineIndex = i
      i += 1
    }

    entries.push({
      term,
      keys: extractTermCanonicalKeys(term),
      section: currentSection,
      definition: defLines.join(' ').trim(),
      avoid,
      lineNumber: startLineIndex + 1,
      endLineNumber: endLineIndex + 1,
    })
  }
  return entries
}

export function formatGlossaryEntry({ term, definition, avoid }) {
  const cleanTerm = String(term ?? '').trim()
  const cleanDef = String(definition ?? '').trim()
  const cleanAvoid = normalizeAvoidList(avoid)
  const lines = [
    `**${cleanTerm}**:`,
    cleanDef,
  ]
  if (cleanAvoid.length > 0) {
    lines.push(`_Avoid_: ${cleanAvoid.join('、')}`)
  }
  return lines.join('\n')
}

export function validateDomainDocProposal(proposal) {
  if (!isPlainObject(proposal)) {
    return { ok: false, error: '领域模型提案必须是 JSON 对象' }
  }
  const target = proposal.target
  if (target !== 'glossary' && target !== 'adr') {
    return { ok: false, error: 'target 必须是 "glossary" 或 "adr"' }
  }
  const action = proposal.action ?? 'add'
  if (action !== 'add' && action !== 'revise' && action !== 'supersede') {
    return { ok: false, error: 'action 必须是 "add"、"revise" 或 "supersede"' }
  }

  if (target === 'glossary') {
    const term = typeof proposal.term === 'string' ? proposal.term.trim() : ''
    const definition = typeof proposal.definition === 'string' ? proposal.definition.trim() : ''
    if (!term) return { ok: false, error: '术语提案缺少术语名称（term）' }
    if (!definition) return { ok: false, error: '术语提案缺少定义说明（definition）' }
    return {
      ok: true,
      proposal: {
        schema_version: DOMAIN_DOC_PROPOSAL_SCHEMA,
        id: typeof proposal.id === 'string' && proposal.id.trim() ? proposal.id.trim() : `prop-${Date.now().toString(36)}`,
        target: 'glossary',
        action,
        term,
        section: typeof proposal.section === 'string' && proposal.section.trim() ? proposal.section.trim() : '领域术语',
        definition,
        avoid: normalizeAvoidList(proposal.avoid),
        ...(typeof proposal.rationale === 'string' && proposal.rationale.trim() ? { rationale: proposal.rationale.trim() } : {}),
      },
    }
  }

  const adrTitle = typeof proposal.adrTitle === 'string' ? proposal.adrTitle.trim() : ''
  const adrDecision = typeof proposal.adrDecision === 'string' ? proposal.adrDecision.trim() : ''
  if (!adrTitle) return { ok: false, error: 'ADR 提案缺少决策标题（adrTitle）' }
  if (!adrDecision) return { ok: false, error: 'ADR 提案缺少决策正文（adrDecision）' }

  const consideredOptions = Array.isArray(proposal.consideredOptions)
    ? proposal.consideredOptions.map(v => String(v ?? '').trim()).filter(Boolean)
    : []
  const consequences = Array.isArray(proposal.consequences)
    ? proposal.consequences.map(v => String(v ?? '').trim()).filter(Boolean)
    : []

  return {
    ok: true,
    proposal: {
      schema_version: DOMAIN_DOC_PROPOSAL_SCHEMA,
      id: typeof proposal.id === 'string' && proposal.id.trim() ? proposal.id.trim() : `prop-${Date.now().toString(36)}`,
      target: 'adr',
      action,
      adrTitle,
      adrSlug: typeof proposal.adrSlug === 'string' && proposal.adrSlug.trim()
        ? slugifyWorkItemTitle(proposal.adrSlug, 'decision')
        : slugifyWorkItemTitle(adrTitle, 'decision'),
      adrDecision,
      consideredOptions,
      consequences,
      ...(typeof proposal.conflictsWithAdr === 'string' && proposal.conflictsWithAdr.trim()
        ? { conflictsWithAdr: proposal.conflictsWithAdr.trim() }
        : {}),
      ...(typeof proposal.supersedesAdr === 'string' && proposal.supersedesAdr.trim()
        ? { supersedesAdr: proposal.supersedesAdr.trim() }
        : {}),
      ...(typeof proposal.rationale === 'string' && proposal.rationale.trim() ? { rationale: proposal.rationale.trim() } : {}),
    },
  }
}

/**
 * Evaluate a glossary proposal against current `GLOSSARY.md` text.
 * Any attempt to modify/redefine an existing term (by exact match or bilingual alias)
 * returns `hasConflict: true` with exact line location and existing definition.
 */
export function evaluateGlossaryProposal(glossaryMarkdown, rawProposal) {
  const entries = parseGlossaryMarkdown(glossaryMarkdown ?? '')
  const proposedKeys = new Set(extractTermCanonicalKeys(rawProposal?.term ?? ''))
  const conflicts = []

  for (const entry of entries) {
    const matchedKey = entry.keys.find(k => proposedKeys.has(k))
    if (matchedKey) {
      conflicts.push({
        kind: 'glossary_term_conflict',
        filePath: 'GLOSSARY.md',
        lineNumber: entry.lineNumber,
        endLineNumber: entry.endLineNumber,
        existingTerm: entry.term,
        existingDefinition: entry.definition,
        existingAvoid: entry.avoid,
        proposedTerm: String(rawProposal?.term ?? '').trim(),
        proposedDefinition: String(rawProposal?.definition ?? '').trim(),
        proposedAvoid: normalizeAvoidList(rawProposal?.avoid),
        message: `术语「${entry.term}」已在 GLOSSARY.md 第 ${entry.lineNumber} 行定义，修改既有术语需先在当轮明确授权。`,
      })
    }
  }

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
  }
}

/**
 * Apply a glossary proposal to `GLOSSARY.md` markdown.
 * Throws if a conflict exists and `options.authorizeRevision !== true`.
 */
export function applyGlossaryProposalToMarkdown(glossaryMarkdown, rawProposal, options = {}) {
  const validated = validateDomainDocProposal({ ...rawProposal, target: 'glossary' })
  if (!validated.ok) throw new Error(validated.error)
  const proposal = validated.proposal

  const base = typeof glossaryMarkdown === 'string' && glossaryMarkdown.trim()
    ? glossaryMarkdown.replace(/\r\n/g, '\n')
    : '# Glossary\n\n## Language\n'

  const evalResult = evaluateGlossaryProposal(base, proposal)
  if (evalResult.hasConflict && options.authorizeRevision !== true) {
    throw new Error(evalResult.conflicts[0].message)
  }

  const formattedEntry = formatGlossaryEntry(proposal)
  const lines = base.split('\n')

  if (evalResult.hasConflict && options.authorizeRevision === true) {
    const target = evalResult.conflicts[0]
    const before = lines.slice(0, target.lineNumber - 1)
    const after = lines.slice(target.endLineNumber)
    const merged = [...before, ...formattedEntry.split('\n'), ...after]
    return `${merged.join('\n').replace(/\s*$/, '')}\n`
  }

  // Insert into matching `### <section>` if present, otherwise append under `## Language` (or EOF).
  const targetSection = proposal.section
  let sectionLine = -1
  for (let i = 0; i < lines.length; i += 1) {
    const h3 = SECTION_H3_RE.exec(lines[i].trim())
    if (h3 && h3[1].trim() === targetSection) {
      sectionLine = i
      break
    }
  }

  if (sectionLine >= 0) {
    let insertAt = lines.length
    for (let i = sectionLine + 1; i < lines.length; i += 1) {
      if (/^#{2,3}\s+/.test(lines[i].trim())) {
        insertAt = i
        break
      }
    }
    while (insertAt > sectionLine + 1 && !lines[insertAt - 1].trim()) {
      insertAt -= 1
    }
    const before = lines.slice(0, insertAt)
    const after = lines.slice(insertAt)
    const prefix = before.length > 0 && before[before.length - 1].trim() !== '' ? [''] : []
    const suffix = after.length > 0 && after[0].trim() !== '' ? [''] : []
    const merged = [...before, ...prefix, ...formattedEntry.split('\n'), ...suffix, ...after]
    return `${merged.join('\n').replace(/\s*$/, '')}\n`
  }

  const trimmedBase = base.replace(/\s*$/, '')
  const hasLanguageHeading = /^##\s+Language\b/m.test(trimmedBase)
  const block = hasLanguageHeading
    ? `\n\n### ${targetSection}\n\n${formattedEntry}\n`
    : `\n\n## Language\n\n### ${targetSection}\n\n${formattedEntry}\n`
  return `${trimmedBase}${block}`
}

/**
 * Parse a single `docs/adr/NNNN-*.md` file into structured ADR metadata.
 */
export function parseAdrDocument(fileName, rawContent) {
  const match = ADR_FILE_RE.exec(fileName)
  const number = match ? Number.parseInt(match[1], 10) : null
  const slug = match ? match[2].toLowerCase() : fileName.replace(/\.md$/i, '').toLowerCase()
  const parsed = parseMarkdownFrontmatter(rawContent ?? '')
  const fm = parsed.ok ? parsed.frontmatter : {}
  const body = parsed.ok ? parsed.body : String(rawContent ?? '')
  const headingMatch = /^#\s+(.+)$/m.exec(body)
  const title = headingMatch ? headingMatch[1].trim() : slug
  const status = typeof fm.status === 'string' && fm.status.trim() ? fm.status.trim().toLowerCase() : 'accepted'

  return {
    fileName,
    relativePath: `docs/adr/${fileName}`,
    number,
    slug,
    title,
    status,
    supersedes: typeof fm.supersedes === 'string' ? fm.supersedes.trim() : null,
    supersededBy: typeof fm.superseded_by === 'string' ? fm.superseded_by.trim() : null,
    body,
    raw: String(rawContent ?? ''),
  }
}

export function allocateNextAdrFileName(existingAdrs, adrSlugOrTitle) {
  let maxNum = 0
  for (const adr of existingAdrs ?? []) {
    if (typeof adr.number === 'number' && adr.number > maxNum) {
      maxNum = adr.number
    }
  }
  const nextNum = String(maxNum + 1).padStart(4, '0')
  const slug = slugifyWorkItemTitle(adrSlugOrTitle, 'decision')
  return `${nextNum}-${slug}.md`
}

/**
 * Detect whether an ADR proposal conflicts with an existing `accepted` ADR.
 */
export function evaluateAdrProposal(existingAdrs, rawProposal) {
  const acceptedAdrs = (existingAdrs ?? []).filter(adr => adr.status === 'accepted')
  const explicitRef = String(rawProposal?.conflictsWithAdr ?? rawProposal?.supersedesAdr ?? '').trim()
  const proposedTitleNorm = String(rawProposal?.adrTitle ?? '').trim().toLowerCase()
  const proposedSlug = slugifyWorkItemTitle(rawProposal?.adrSlug || rawProposal?.adrTitle || '', '')
  const conflicts = []
  const seen = new Set()

  const addConflict = (adr, reason) => {
    if (seen.has(adr.fileName)) return
    seen.add(adr.fileName)
    conflicts.push({
      kind: 'adr_conflict',
      filePath: adr.relativePath,
      adrFileName: adr.fileName,
      adrNumber: adr.number,
      adrTitle: adr.title,
      adrStatus: adr.status,
      proposedTitle: String(rawProposal?.adrTitle ?? '').trim(),
      message: reason,
    })
  }

  for (const adr of acceptedAdrs) {
    if (explicitRef) {
      const refLower = explicitRef.toLowerCase()
      const paddedNum = adr.number !== null ? String(adr.number).padStart(4, '0') : ''
      if (
        adr.fileName.toLowerCase() === refLower
        || adr.relativePath.toLowerCase() === refLower
        || adr.slug === refLower
        || (paddedNum && (refLower === paddedNum || refLower === `adr-${paddedNum}`))
      ) {
        addConflict(
          adr,
          `该决策与现行 ADR（${adr.fileName}：${adr.title}）存在冲突，请明确授权新建取代 ADR 并将旧 ADR 标为 superseded。`,
        )
        continue
      }
    }
    if (proposedTitleNorm && adr.title.trim().toLowerCase() === proposedTitleNorm) {
      addConflict(
        adr,
        `已存在同名现行 ADR（${adr.fileName}：${adr.title}），若要调整该约束，请明确授权新建取代 ADR 并将旧 ADR 标为 superseded。`,
      )
      continue
    }
    if (proposedSlug && adr.slug === proposedSlug) {
      addConflict(
        adr,
        `目标 ADR 标识与现行 ADR（${adr.fileName}：${adr.title}）重名，请先授权取代或更改提案范围。`,
      )
    }
  }

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
  }
}

export function buildAdrDocument({ title, decision, consideredOptions = [], consequences = [], supersedes = null }) {
  const fm = {
    status: 'accepted',
    ...(supersedes ? { supersedes } : {}),
  }
  const sections = [
    `# ${String(title ?? '').trim()}`,
    '',
    String(decision ?? '').trim(),
  ]
  if (consideredOptions.length > 0) {
    sections.push('', '## Considered Options', '')
    for (const opt of consideredOptions) {
      sections.push(`- ${opt}`)
    }
  }
  if (consequences.length > 0) {
    sections.push('', '## Consequences', '')
    for (const item of consequences) {
      sections.push(`- ${item}`)
    }
  }
  return serializeMarkdownFrontmatter(fm, sections.join('\n'))
}

export function markAdrAsSuperseded(existingRaw, supersededByFileName) {
  const parsed = parseMarkdownFrontmatter(existingRaw ?? '')
  const nextFm = {
    ...(parsed.ok ? parsed.frontmatter : {}),
    status: 'superseded',
    superseded_by: supersededByFileName,
  }
  const body = parsed.ok ? parsed.body : String(existingRaw ?? '')
  return serializeMarkdownFrontmatter(nextFm, body)
}

/**
 * Deterministic compact line diff for domain model receipts (zero external deps).
 */
export function computeDomainDocDiff(beforeText, afterText) {
  const beforeLines = String(beforeText ?? '').replace(/\r\n/g, '\n').split('\n')
  const afterLines = String(afterText ?? '').replace(/\r\n/g, '\n').split('\n')

  let prefix = 0
  while (
    prefix < beforeLines.length
    && prefix < afterLines.length
    && beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < beforeLines.length - prefix
    && suffix < afterLines.length - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const lines = []
  const contextBeforeStart = Math.max(0, prefix - 2)
  for (let i = contextBeforeStart; i < prefix; i += 1) {
    lines.push({ kind: 'same', text: beforeLines[i] })
  }
  let removedCount = 0
  for (let i = prefix; i < beforeLines.length - suffix; i += 1) {
    lines.push({ kind: 'removed', text: beforeLines[i] })
    removedCount += 1
  }
  let addedCount = 0
  for (let i = prefix; i < afterLines.length - suffix; i += 1) {
    lines.push({ kind: 'added', text: afterLines[i] })
    addedCount += 1
  }
  const suffixStart = beforeLines.length - suffix
  const contextAfterEnd = Math.min(beforeLines.length, suffixStart + 2)
  for (let i = suffixStart; i < contextAfterEnd; i += 1) {
    lines.push({ kind: 'same', text: beforeLines[i] })
  }

  return {
    addedCount,
    removedCount,
    lines,
  }
}
