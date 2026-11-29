/**
 * Protocol contract for `/wait-what` (zero-side-effect glossary-aligned explanation)
 * and `/handoff` (redacted pointer-only portable handoff envelope, absorbing `claude-handoff`).
 *
 * Spec #33 / Ticket #48 / ADR-0003 / ADR-0005.
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from './frontmatter.mjs'
import { getPhytorySkillMetadata } from './phytory-skills-catalog.mjs'

function nextShortId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().slice(0, 10)
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 10)
}

export const PHYTORY_HANDOFF_API_BASE = '/thoughtdag/api/phytory-handoff'
export const HANDOFF_PACKET_SCHEMA_VERSION = 'phytory-handoff/1'

export const HANDOFF_STORAGE_TIERS = Object.freeze(['runtime', 'artifact', 'tmpdir'])
export const HANDOFF_POINTER_KINDS = Object.freeze([
  'work-item',
  'wiki',
  'file',
  'node',
  'session',
  'artifact',
])

export function phytoryHandoffBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  return `${base}/api/phytory-handoff`
}

const REDACTION_RULES = Object.freeze([
  // Authorization headers & Bearer / Basic tokens
  Object.freeze({
    category: 'auth-header',
    re: /(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)[^\s'",;]+/gi,
    replace: '$1<REDACTED_SECRET>',
  }),
  Object.freeze({
    category: 'bearer-token',
    re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
    replace: '$1<REDACTED_SECRET>',
  }),
  // Well-known API key & personal access token prefixes
  Object.freeze({
    category: 'api-key',
    re: /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g,
    replace: '<REDACTED_SECRET>',
  }),
  // Key-value secret assignments (KEY=value or "secret": "value")
  Object.freeze({
    category: 'secret-assignment',
    re: /(\b[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY)[A-Z0-9_]*\s*[:=]\s*["']?)[^\s"',;]{6,}(["']?)/gi,
    replace: '$1<REDACTED_SECRET>$2',
  }),
  // Private RFC1918 IPv4 addresses & mDNS .local hostnames
  Object.freeze({
    category: 'private-host',
    re: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/g,
    replace: '<REDACTED_HOST>',
  }),
  Object.freeze({
    category: 'local-hostname',
    re: /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local\b/gi,
    replace: '<REDACTED_HOST>',
  }),
  // Local machine absolute user home paths (macOS, Linux, Windows)
  Object.freeze({
    category: 'local-path',
    re: /(?:\/Users\/[^/\s"'`<>|]+\/[^\s"'`<>|]*|\/home\/[^/\s"'`<>|]+\/[^\s"'`<>|]*|[A-Za-z]:\\Users\\[^\\\s"'`<>|]+\\[^\s"'`<>|]*)/g,
    replace: '<LOCAL_PATH>',
  }),
])

/**
 * Deterministic host-side redaction of credentials, auth headers, private hosts, and local user paths.
 */
export function redactSensitiveText(input) {
  if (typeof input !== 'string' || input.length === 0) {
    return { text: '', redactions: [], totalRedacted: 0 }
  }
  let text = input
  const counts = new Map()
  for (const rule of REDACTION_RULES) {
    const matcher = new RegExp(rule.re.source, rule.re.flags)
    let matched = 0
    text = text.replace(matcher, (...args) => {
      matched += 1
      if (typeof rule.replace === 'string' && rule.replace.includes('$1')) {
        const g1 = args[1] ?? ''
        const g2 = args[2] ?? ''
        return rule.replace.replace('$1', g1).replace('$2', g2)
      }
      return rule.replace
    })
    if (matched > 0) {
      counts.set(rule.category, (counts.get(rule.category) ?? 0) + matched)
    }
  }
  const redactions = [...counts.entries()].map(([category, count]) => ({ category, count }))
  const totalRedacted = redactions.reduce((sum, item) => sum + item.count, 0)
  return { text, redactions, totalRedacted }
}

function normalizeSkillName(raw) {
  const clean = typeof raw === 'string' ? raw.trim().replace(/^\/+/, '') : ''
  if (!clean) return ''
  const meta = getPhytorySkillMetadata(clean)
  if (meta?.absorbedInto) return meta.absorbedInto
  return clean
}

function mergeRedactionCounts(target, result) {
  for (const item of result.redactions) {
    target.set(item.category, (target.get(item.category) ?? 0) + item.count)
  }
}

/**
 * Build a pointer-only, deterministically redacted Handoff Packet (`phytory-handoff/1`).
 */
export function buildHandoffPacket(input = {}) {
  const counts = new Map()
  const redact = (value) => {
    const res = redactSensitiveText(typeof value === 'string' ? value.trim() : '')
    mergeRedactionCounts(counts, res)
    return res.text
  }

  const id = typeof input.id === 'string' && input.id.trim()
    ? input.id.trim()
    : `ho-${nextShortId()}`
  const title = redact(input.title || '跨会话便携交接包')
  const summary = redact(input.summary || '请按下方上下文指针与建议技能在干净窗口继续推进。')

  const currentState = Array.isArray(input.currentState)
    ? input.currentState.map(redact).filter(Boolean).slice(0, 8)
    : []
  const nextSteps = Array.isArray(input.nextSteps)
    ? input.nextSteps.map(redact).filter(Boolean).slice(0, 8)
    : []

  const pointers = Array.isArray(input.pointers)
    ? input.pointers
      .filter(p => p && typeof p === 'object' && typeof p.ref === 'string' && p.ref.trim())
      .map(p => ({
        label: redact(p.label || p.ref),
        ref: redact(p.ref),
        kind: HANDOFF_POINTER_KINDS.includes(p.kind) ? p.kind : 'file',
      }))
      .slice(0, 20)
    : []

  const seenSkills = new Set()
  const suggestedSkills = []
  const rawSkills = Array.isArray(input.suggestedSkills) ? input.suggestedSkills : []
  for (const entry of rawSkills) {
    const rawName = typeof entry === 'string' ? entry : entry?.skill
    const skill = normalizeSkillName(rawName)
    if (!skill || seenSkills.has(skill)) continue
    seenSkills.add(skill)
    const meta = getPhytorySkillMetadata(skill)
    const reason = typeof entry === 'object' && typeof entry?.reason === 'string' && entry.reason.trim()
      ? redact(entry.reason)
      : (meta?.titleZh ?? '按当前阶段衔接推进')
    suggestedSkills.push({ skill, reason })
  }
  if (suggestedSkills.length === 0) {
    suggestedSkills.push({ skill: 'ask-phytory', reason: '进入新窗口后按上下文选择下一步入口' })
  }

  const storageTier = HANDOFF_STORAGE_TIERS.includes(input.storageTier)
    ? input.storageTier
    : 'runtime'

  const categories = [...counts.keys()].sort()
  const totalRedacted = [...counts.values()].reduce((sum, n) => sum + n, 0)

  return {
    id,
    schemaVersion: HANDOFF_PACKET_SCHEMA_VERSION,
    title,
    createdAt: typeof input.createdAt === 'string' && input.createdAt.trim()
      ? input.createdAt.trim()
      : new Date().toISOString(),
    sourceNodeId: typeof input.sourceNodeId === 'string' && input.sourceNodeId.trim()
      ? input.sourceNodeId.trim()
      : null,
    sourceSessionId: typeof input.sourceSessionId === 'string' && input.sourceSessionId.trim()
      ? input.sourceSessionId.trim()
      : null,
    workspaceId: typeof input.workspaceId === 'string' && input.workspaceId.trim()
      ? input.workspaceId.trim()
      : null,
    storageTier,
    relativePath: typeof input.relativePath === 'string' && input.relativePath.trim()
      ? input.relativePath.trim()
      : null,
    exportPath: typeof input.exportPath === 'string' && input.exportPath.trim()
      ? input.exportPath.trim()
      : null,
    summary,
    currentState,
    nextSteps,
    pointers,
    suggestedSkills,
    redactionSummary: { totalRedacted, categories },
  }
}

export function validateHandoffPacket(packet) {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    return { ok: false, error: '交接包必须是对象' }
  }
  if (packet.schemaVersion !== HANDOFF_PACKET_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的交接包版本：${String(packet.schemaVersion)}` }
  }
  if (typeof packet.id !== 'string' || !packet.id.trim()) {
    return { ok: false, error: '交接包缺少 id' }
  }
  if (typeof packet.title !== 'string' || !packet.title.trim()) {
    return { ok: false, error: '交接包缺少标题' }
  }
  if (!HANDOFF_STORAGE_TIERS.includes(packet.storageTier)) {
    return { ok: false, error: `无效的存储分层：${String(packet.storageTier)}` }
  }
  if (!Array.isArray(packet.suggestedSkills) || packet.suggestedSkills.length === 0) {
    return { ok: false, error: '交接包必须至少包含 1 项 Suggested skills' }
  }
  return { ok: true }
}

/**
 * Render a redacted pointer-only Handoff Packet as portable Markdown with YAML Frontmatter.
 */
export function renderHandoffMarkdown(packet) {
  const fm = {
    id: packet.id,
    schema_version: HANDOFF_PACKET_SCHEMA_VERSION,
    title: packet.title,
    storage_tier: packet.storageTier,
    created_at: packet.createdAt,
    ...(packet.sourceNodeId ? { source_node_id: packet.sourceNodeId } : {}),
    ...(packet.sourceSessionId ? { source_session_id: packet.sourceSessionId } : {}),
    ...(packet.workspaceId ? { workspace_id: packet.workspaceId } : {}),
    redacted_count: packet.redactionSummary?.totalRedacted ?? 0,
    suggested_skills: packet.suggestedSkills.map(item => item.skill),
  }

  const lines = [
    `# ${packet.title}`,
    '',
    '## Summary',
    '',
    packet.summary,
    '',
  ]

  if (packet.currentState.length > 0) {
    lines.push('## Current State', '')
    for (const item of packet.currentState) lines.push(`- ${item}`)
    lines.push('')
  }

  if (packet.nextSteps.length > 0) {
    lines.push('## Next Steps', '')
    for (const item of packet.nextSteps) lines.push(`- ${item}`)
    lines.push('')
  }

  lines.push('## Context Pointers', '')
  if (packet.pointers.length === 0) {
    lines.push('- 暂无额外文件指针（仅保留摘要与建议技能）')
  } else {
    for (const ptr of packet.pointers) {
      lines.push(`- [${ptr.kind}] ${ptr.label}: \`${ptr.ref}\``)
    }
  }
  lines.push('')

  lines.push('## Suggested skills', '')
  for (const item of packet.suggestedSkills) {
    lines.push(`- \`/${item.skill}\` — ${item.reason}`)
  }
  lines.push('')

  return serializeMarkdownFrontmatter(fm, lines.join('\n'))
}

/**
 * Parse a portable Handoff Packet Markdown document back into structured data.
 */
export function parseHandoffMarkdown(markdown) {
  const parsed = parseMarkdownFrontmatter(markdown)
  if (!parsed.ok) {
    return { ok: false, error: `交接包 Frontmatter 解析失败：${parsed.error.message}` }
  }
  const fm = parsed.frontmatter
  if (fm.schema_version !== HANDOFF_PACKET_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的交接包 schema_version：${String(fm.schema_version)}` }
  }

  const sections = new Map()
  let currentHeading = ''
  for (const line of parsed.body.split(/\r?\n/)) {
    const headingMatch = /^##\s+(.+?)\s*$/.exec(line)
    if (headingMatch) {
      currentHeading = headingMatch[1].trim().toLowerCase()
      sections.set(currentHeading, [])
      continue
    }
    if (currentHeading) {
      sections.get(currentHeading).push(line)
    }
  }

  const readBullets = (key) => (sections.get(key) ?? [])
    .map(l => l.trim())
    .filter(l => l.startsWith('- '))
    .map(l => l.slice(2).trim())

  const summary = (sections.get('summary') ?? []).join('\n').trim()
  const currentState = readBullets('current state')
  const nextSteps = readBullets('next steps')
  const pointers = readBullets('context pointers')
    .map((line) => {
      const match = /^\[([a-z-]+)\]\s+(.+?):\s+`([^`]+)`$/.exec(line)
      if (!match) return null
      return { kind: match[1], label: match[2], ref: match[3] }
    })
    .filter(Boolean)

  const suggestedSkills = readBullets('suggested skills')
    .map((line) => {
      const match = /^`\/([a-z0-9-]+)`(?:\s+[—-]\s+(.+))?$/i.exec(line)
      if (!match) return null
      return { skill: normalizeSkillName(match[1]), reason: (match[2] ?? '').trim() }
    })
    .filter(Boolean)

  const fallbackSkills = Array.isArray(fm.suggested_skills)
    ? fm.suggested_skills.map(s => ({ skill: normalizeSkillName(s), reason: '' })).filter(s => s.skill)
    : []

  const packet = buildHandoffPacket({
    id: fm.id,
    title: fm.title,
    createdAt: fm.created_at,
    sourceNodeId: fm.source_node_id ?? null,
    sourceSessionId: fm.source_session_id ?? null,
    workspaceId: fm.workspace_id ?? null,
    storageTier: fm.storage_tier,
    summary,
    currentState,
    nextSteps,
    pointers,
    suggestedSkills: suggestedSkills.length > 0 ? suggestedSkills : fallbackSkills,
  })
  return { ok: true, packet }
}

/**
 * Parse root `GLOSSARY.md` or local Learning Track glossary Markdown into structured entries.
 */
export function parseGlossaryMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return []
  const lines = markdown.split(/\r?\n/)
  const entries = []
  let current = null

  const flush = () => {
    if (!current) return
    current.definition = current.definitionLines.join(' ').replace(/\s+/g, ' ').trim()
    delete current.definitionLines
    if (current.termZh || current.termEn) {
      entries.push(current)
    }
    current = null
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    const termMatch = /^\*\*(.+?)\*\*\s*[:：]?\s*(.*)$/.exec(line)
    if (termMatch) {
      flush()
      const label = termMatch[1].trim()
      const inlineDef = (termMatch[2] ?? '').trim()
      const parenMatch = /^(.+?)[（(]([^）)]+)[）)]$/.exec(label)
      const termZh = parenMatch ? parenMatch[1].trim() : label
      const termEn = parenMatch ? parenMatch[2].trim().replace(/^`|`$/g, '') : ''
      current = {
        label,
        termZh,
        termEn,
        definitionLines: inlineDef ? [inlineDef] : [],
        avoid: [],
      }
      continue
    }
    if (!current) continue
    if (line.startsWith('#') || line === '') {
      if (line.startsWith('#')) flush()
      continue
    }
    const avoidMatch = /^_Avoid_\s*[:：]\s*(.+)$/i.exec(line)
    if (avoidMatch) {
      current.avoid = avoidMatch[1]
        .split(/[、,，]/)
        .map(s => s.trim().replace(/^`|`$/g, ''))
        .filter(Boolean)
      continue
    }
    current.definitionLines.push(line)
  }
  flush()
  return entries
}

function normalizeTermKey(text) {
  return String(text ?? '').trim().toLowerCase()
}

function termAppearsInHaystack(entry, haystackLower) {
  const candidates = [entry.termZh, entry.termEn, entry.label]
    .map(normalizeTermKey)
    .filter(c => c.length >= 2)
  return candidates.some(token => haystackLower.includes(token))
}

/**
 * Zero-side-effect `/wait-what` plain Chinese explanation generator aligned with
 * root `GLOSSARY.md` and (inside a Learning Track) local learning glossary + diff callouts.
 */
export function buildWaitWhatExplanation(input = {}) {
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  const contextText = typeof input.contextText === 'string' ? input.contextText.trim() : ''
  const learningTrackSlug = typeof input.learningTrackSlug === 'string' && input.learningTrackSlug.trim()
    ? input.learningTrackSlug.trim()
    : null

  const rootEntries = parseGlossaryMarkdown(input.rootGlossaryMarkdown ?? '')
  const localEntries = learningTrackSlug ? parseGlossaryMarkdown(input.localGlossaryMarkdown ?? '') : []

  const haystackLower = `${query}\n${contextText}`.toLowerCase()
  const rootByKey = new Map()
  for (const entry of rootEntries) {
    rootByKey.set(normalizeTermKey(entry.termZh), entry)
    if (entry.termEn) rootByKey.set(normalizeTermKey(entry.termEn), entry)
  }

  const matchedTerms = []
  const localDiffs = []
  const seenKeys = new Set()

  // Inside a Learning Track, local learning glossary takes precedence; explicitly flag diffs vs root GLOSSARY.md.
  for (const localEntry of localEntries) {
    if (!termAppearsInHaystack(localEntry, haystackLower)) continue
    const key = normalizeTermKey(localEntry.termZh || localEntry.termEn)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)

    const rootMatch = rootByKey.get(normalizeTermKey(localEntry.termZh))
      ?? (localEntry.termEn ? rootByKey.get(normalizeTermKey(localEntry.termEn)) : undefined)
      ?? null
    const differsFromRoot = Boolean(rootMatch && rootMatch.definition !== localEntry.definition)

    matchedTerms.push({
      termZh: localEntry.termZh,
      termEn: localEntry.termEn,
      label: localEntry.label,
      definition: localEntry.definition,
      avoid: localEntry.avoid,
      source: 'learning-glossary',
      differsFromRoot,
    })

    if (differsFromRoot && rootMatch) {
      localDiffs.push({
        term: localEntry.termZh || localEntry.label,
        localDefinition: localEntry.definition,
        rootDefinition: rootMatch.definition,
      })
    }
  }

  for (const rootEntry of rootEntries) {
    if (!termAppearsInHaystack(rootEntry, haystackLower)) continue
    const key = normalizeTermKey(rootEntry.termZh || rootEntry.termEn)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    matchedTerms.push({
      termZh: rootEntry.termZh,
      termEn: rootEntry.termEn,
      label: rootEntry.label,
      definition: rootEntry.definition,
      avoid: rootEntry.avoid,
      source: 'root-glossary',
      differsFromRoot: false,
    })
  }

  const paragraphs = []
  if (matchedTerms.length > 0) {
    paragraphs.push(
      learningTrackSlug
        ? `当前在状态化学习工作区「${learningTrackSlug}」里，优先按局部学习词表用白话说明涉及的概念：`
        : '按当前工作区 `GLOSSARY.md` 的术语口径，用白话把上下文里的概念拆开讲清楚：',
    )
    for (const item of matchedTerms) {
      const display = item.termEn ? `${item.termZh}（${item.termEn}）` : item.termZh
      const avoidNote = item.avoid.length > 0 ? `；日常沟通里不要混叫成 ${item.avoid.join(' / ')}` : ''
      paragraphs.push(`- **${display}**：${item.definition}${avoidNote}。`)
    }
    if (localDiffs.length > 0) {
      paragraphs.push('')
      paragraphs.push('**局部学习词表与项目术语表（`GLOSSARY.md`）的差异**：')
      for (const diff of localDiffs) {
        paragraphs.push(`- **${diff.term}**：当前学习工作区按「${diff.localDefinition}」理解；项目根目录 ` +
          `\`GLOSSARY.md\` 的定义是「${diff.rootDefinition}」。等确认概念相通后，再决定是否升格入项目术语表。`)
      }
    }
  } else {
    const target = query || (contextText ? contextText.slice(0, 80) : '这段回复')
    paragraphs.push(
      `这段内容（${target}）在当前 ` +
      `${learningTrackSlug ? '局部学习词表和项目 `GLOSSARY.md`' : '项目 `GLOSSARY.md`'} 里没有单独登记的专有词条。` +
      '你可以继续贴出具体想拆解的英文词或句子，我会留在当前会话里直接用白话解释，不会新建画布节点，也不会改动工作区文件。',
    )
  }

  return {
    zeroDiskWrite: true,
    zeroNewNode: true,
    learningTrackSlug,
    matchedTerms,
    localDiffs,
    explanation: paragraphs.join('\n'),
  }
}
