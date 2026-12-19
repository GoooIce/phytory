/**
 * Pure protocol contract for `/retro` Fresh read-only retrospectives,
 * severity-sorted checkable diff proposal cards, `.phytory/artifacts/retros/` persistence,
 * `.phytory/checks/` deterministic guardrails, and strict `.git/hooks/` / global-config guards
 * (Spec #33, Ticket #44, ADR-0002 / ADR-0004).
 */
import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from './frontmatter.mjs'
import { computeDomainDocDiff } from './phytory-domain-docs.mjs'
import { slugifyWorkItemTitle } from './phytory-work-contract.mjs'
import { redactSensitiveText, redactSensitiveValue } from './redaction.mjs'

export const PHYTORY_RETRO_API_BASE = '/thoughtdag/api/phytory-retro'
export const RETRO_ARTIFACT_SCHEMA_VERSION = 'phytory-retro/1'

export const RETRO_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low'])
const SEVERITY_RANK = Object.freeze({
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
})

export const RETRO_TARGET_KINDS = Object.freeze([
  'agents',
  'coding-standards',
  'glossary',
  'wiki',
  'skill',
  'check',
  'check-entrypoint',
  'git-hook',
  'ci-config',
])

export const RETRO_PROPOSAL_KINDS = Object.freeze([
  'guardrail',
  'rule-add',
  'rule-cleanup',
  'glossary',
  'wiki',
  'skill',
  'git-hook',
  'ci-config',
])

const TARGET_KIND_SET = new Set(RETRO_TARGET_KINDS)
const PROPOSAL_KIND_SET = new Set(RETRO_PROPOSAL_KINDS)

const NOOP_RULE_PATTERNS = Object.freeze([
  /请尽量注意/,
  /不要犯错/,
  /保持代码整洁/,
  /写出高质量代码/,
  /注意代码质量/,
  /\bwrite\s+clean\s+code\b/i,
  /\bbe\s+careful\b/i,
  /\bdo\s+not\s+make\s+mistakes\b/i,
  /\bfollow\s+best\s+practices\b/i,
  /\bmake\s+sure\s+everything\s+works\b/i,
])

const LEDGER_TOKENS = Object.freeze(['human-records', 'human-decisions'])

export function phytoryRetroBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  return `${base}/api/phytory-retro`
}

export function retroNodeId(slug) {
  const clean = slugifyWorkItemTitle(String(slug ?? ''), 'retro')
  return `retro:${clean}`
}

export function isRetroNodeId(id) {
  return typeof id === 'string' && id.startsWith('retro:')
}

export function normalizeRetroSeverity(raw) {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase()
    if (lower in SEVERITY_RANK) return lower
  }
  return 'medium'
}

export function sortRetroProposalsBySeverity(proposals) {
  if (!Array.isArray(proposals)) return []
  return [...proposals].sort((a, b) => {
    const ra = SEVERITY_RANK[normalizeRetroSeverity(a?.severity)] ?? 2
    const rb = SEVERITY_RANK[normalizeRetroSeverity(b?.severity)] ?? 2
    if (ra !== rb) return ra - rb
    const ka = a?.targetKind === 'check' ? 0 : 1
    const kb = b?.targetKind === 'check' ? 0 : 1
    if (ka !== kb) return ka - kb
    return String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
  })
}

export function isSecondaryConfirmationRequired(proposal) {
  if (!proposal || typeof proposal !== 'object') return false
  const kind = proposal.targetKind ?? proposal.kind
  const targetPath = typeof proposal.targetPath === 'string' ? proposal.targetPath.trim().replaceAll('\\', '/') : ''
  if (kind === 'git-hook' || kind === 'ci-config') return true
  if (targetPath.startsWith('.git/hooks/')) return true
  if (targetPath.startsWith('.github/workflows/') || targetPath === '.gitlab-ci.yml') return true
  return false
}

function hasForbiddenGlobalOrTraversalPath(rawPath) {
  if (typeof rawPath !== 'string') return true
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\0')) return true
  const posix = trimmed.replaceAll('\\', '/')
  if (posix.startsWith('/') || posix.startsWith('~') || /^[A-Za-z]:/.test(posix)) return true
  const segments = posix.split('/')
  if (segments.some(seg => seg === '..' || seg === '.')) return true
  return false
}

/**
 * Validate whether a `/retro` proposal target path is permitted under ADR-0002 & ADR-0004.
 * Unconditionally blocks global configs, path traversal, direct `.phytory/work/` overwrites,
 * and append-only ledger targets. Blocks `.git/hooks/` and CI configs unless `isGitRepo` AND
 * `secondaryConfirmed` are both explicitly true.
 */
export function assertRetroTargetPathAllowed(targetPath, targetKind, options = {}) {
  const isGitRepo = options.isGitRepo === true
  const secondaryConfirmed = options.secondaryConfirmed === true

  if (hasForbiddenGlobalOrTraversalPath(targetPath)) {
    return {
      ok: false,
      code: 'RETRO_FORBIDDEN_GLOBAL_PATH',
      error: `禁止写入工作区之外或全局配置路径：${String(targetPath ?? '')}`,
    }
  }

  const normalized = targetPath.trim().replaceAll('\\', '/')
  const lower = normalized.toLowerCase()

  if (LEDGER_TOKENS.some(tok => lower.includes(tok))) {
    return {
      ok: false,
      code: 'RETRO_LEDGER_ISOLATION_VIOLATION',
      error: '复盘改进项严禁写入人工署名账本或假设裁定账本。',
    }
  }

  if (normalized.startsWith('.phytory/work/') || normalized.startsWith('.phytory/out-of-scope/') || normalized.startsWith('.phytory/runtime/')) {
    return {
      ok: false,
      code: 'RETRO_TRUTH_OVERWRITE_FORBIDDEN',
      error: `复盘回写不得直接覆盖工作项真源或运行态目录：${normalized}`,
    }
  }

  const kind = typeof targetKind === 'string' && TARGET_KIND_SET.has(targetKind) ? targetKind : null
  if (!kind) {
    return {
      ok: false,
      code: 'RETRO_UNKNOWN_TARGET_KIND',
      error: `不支持的复盘回写目标类型：${String(targetKind)}`,
    }
  }

  // Secondary-confirmation-gated Git hooks & CI configs
  if (kind === 'git-hook' || normalized.startsWith('.git/')) {
    if (!isGitRepo) {
      return {
        ok: false,
        code: 'RETRO_GIT_REPO_REQUIRED',
        error: '当前工作区不是 Git 仓库，禁止写入 .git/hooks/ 配置。',
      }
    }
    if (normalized !== '.git/hooks/pre-commit') {
      return {
        ok: false,
        code: 'RETRO_UNSUPPORTED_GIT_HOOK',
        error: `仅允许在显式二次勾选后更新本地 .git/hooks/pre-commit，已拒绝：${normalized}`,
      }
    }
    if (!secondaryConfirmed) {
      return {
        ok: false,
        code: 'RETRO_SECONDARY_CONFIRM_REQUIRED',
        error: '写入本地 .git/hooks/pre-commit 前必须完成二次显式勾选确认，绝不静默修改。',
      }
    }
    return { ok: true, normalizedPath: normalized, targetKind: 'git-hook' }
  }

  if (kind === 'ci-config' || normalized.startsWith('.github/workflows/') || normalized === '.gitlab-ci.yml') {
    if (!isGitRepo) {
      return {
        ok: false,
        code: 'RETRO_GIT_REPO_REQUIRED',
        error: '当前工作区不是 Git 仓库，禁止写入 CI 配置文件。',
      }
    }
    const validCi = (normalized.startsWith('.github/workflows/') && /\.ya?ml$/i.test(normalized))
      || normalized === '.gitlab-ci.yml'
    if (!validCi) {
      return {
        ok: false,
        code: 'RETRO_UNSUPPORTED_CI_PATH',
        error: `不允许写入非标准 CI 路径：${normalized}`,
      }
    }
    if (!secondaryConfirmed) {
      return {
        ok: false,
        code: 'RETRO_SECONDARY_CONFIRM_REQUIRED',
        error: '写入 CI 配置文件前必须完成二次显式勾选确认，绝不静默修改。',
      }
    }
    return { ok: true, normalizedPath: normalized, targetKind: 'ci-config' }
  }

  if (kind === 'agents' && normalized === 'AGENTS.md') {
    return { ok: true, normalizedPath: normalized, targetKind: kind }
  }
  if (kind === 'coding-standards' && normalized === 'CODING_STANDARDS.md') {
    return { ok: true, normalizedPath: normalized, targetKind: kind }
  }
  if (kind === 'glossary' && normalized === 'GLOSSARY.md') {
    return { ok: true, normalizedPath: normalized, targetKind: kind }
  }
  if (kind === 'wiki' && /^\.phytory\/wiki\/[a-z0-9][a-z0-9-]*\.md$/i.test(normalized) && normalized !== '.phytory/wiki/index.md') {
    return { ok: true, normalizedPath: normalized, targetKind: kind }
  }
  if (kind === 'skill' && /^\.dsh\/skills\/[a-z0-9][a-z0-9-]*\/[a-z0-9._/-]+$/i.test(normalized)) {
    return { ok: true, normalizedPath: normalized, targetKind: kind }
  }
  if (kind === 'check' && /^\.phytory\/checks\/[a-z0-9][a-z0-9._-]*\.json$/i.test(normalized)) {
    return { ok: true, normalizedPath: normalized, targetKind: kind }
  }
  if (kind === 'check-entrypoint' && (normalized === 'Makefile' || normalized === 'package.json')) {
    return { ok: true, normalizedPath: normalized, targetKind: kind }
  }

  return {
    ok: false,
    code: 'RETRO_TARGET_MISMATCH',
    error: `目标路径 ${normalized} 与回写类型 ${kind} 不匹配。`,
  }
}

function mergeRedactionSummaries(list) {
  const counts = new Map()
  for (const item of list) {
    if (!item || !Array.isArray(item.matches)) continue
    for (const m of item.matches) {
      counts.set(m.category, (counts.get(m.category) ?? 0) + m.count)
    }
  }
  const matches = [...counts.entries()].map(([category, count]) => ({ category, count }))
  const redactedCount = matches.reduce((sum, entry) => sum + entry.count, 0)
  return { redactedCount, matches }
}

function detectNoOpRuleLines(markdownText) {
  const lines = String(markdownText ?? '').replace(/\r\n/g, '\n').split('\n')
  const removedLines = []
  const keptLines = []
  for (const line of lines) {
    const trimmed = line.trim()
    const isListRule = /^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)
    if (isListRule && NOOP_RULE_PATTERNS.some(re => re.test(trimmed))) {
      removedLines.push(trimmed)
    } else {
      keptLines.push(line)
    }
  }
  return {
    removedLines,
    cleanedText: `${keptLines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '')}\n`,
  }
}

function normalizeProposalItem(raw, workspaceFiles, { workspacePath, isGitRepo }) {
  const redacted = redactSensitiveValue(raw, { workspacePath })
  const item = redacted.value
  const id = typeof item.id === 'string' && item.id.trim()
    ? slugifyWorkItemTitle(item.id.trim(), 'prop')
    : `prop-${slugifyWorkItemTitle(item.title || 'item', 'item')}`
  const severity = normalizeRetroSeverity(item.severity)
  const targetKind = typeof item.targetKind === 'string' && TARGET_KIND_SET.has(item.targetKind)
    ? item.targetKind
    : 'check'
  const kind = typeof item.kind === 'string' && PROPOSAL_KIND_SET.has(item.kind)
    ? item.kind
    : (targetKind === 'check' ? 'guardrail' : targetKind === 'git-hook' ? 'git-hook' : targetKind === 'ci-config' ? 'ci-config' : 'rule-add')
  const targetPath = typeof item.targetPath === 'string' ? item.targetPath.trim().replaceAll('\\', '/') : ''
  const beforeContent = typeof item.beforeContent === 'string'
    ? item.beforeContent
    : (typeof workspaceFiles?.[targetPath] === 'string' ? workspaceFiles[targetPath] : '')
  const afterContent = typeof item.afterContent === 'string' ? item.afterContent : beforeContent
  const diff = item.diff && Array.isArray(item.diff.lines)
    ? item.diff
    : computeDomainDocDiff(beforeContent, afterContent)
  const requiresSecondaryConfirmation = isSecondaryConfirmationRequired({ kind, targetKind, targetPath })

  return {
    proposal: {
      id,
      severity,
      kind,
      targetKind,
      targetPath,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : id,
      rationale: typeof item.rationale === 'string' && item.rationale.trim()
        ? item.rationale.trim()
        : '根据复盘日志与工作区规范分析生成的改进建议。',
      beforeContent,
      afterContent,
      diff,
      checked: false,
      applied: Boolean(item.applied),
      requiresSecondaryConfirmation,
      secondaryConfirmed: false,
      ...(requiresSecondaryConfirmation && !isGitRepo
        ? { blockedReason: '当前工作区不是 Git 仓库，不可写入本地 Git Hook 或 CI 配置。' }
        : {}),
      ...(item.glossaryProposal && typeof item.glossaryProposal === 'object'
        ? { glossaryProposal: item.glossaryProposal }
        : {}),
      ...(item.wikiDigest && typeof item.wikiDigest === 'object'
        ? { wikiDigest: item.wikiDigest }
        : {}),
      ...(item.checkDefinition && typeof item.checkDefinition === 'object'
        ? { checkDefinition: item.checkDefinition }
        : {}),
    },
    redaction: { redactedCount: redacted.redactedCount, matches: redacted.matches },
  }
}

/**
 * Perform a Fresh read-only retrospective over redacted session logs and existing workspace rules/checks.
 * Prefers deterministic `.phytory/checks/` guardrails over prose rules and proposes pruning no-op rules.
 */
export function analyzeRetroSources({
  slug = '',
  title = '阶段复盘改进提案',
  workspacePath = '',
  alternateWorkspacePath = '',
  isGitRepo = false,
  logs = [],
  workspaceFiles = {},
  existingChecks = [],
  customProposals = [],
  nowIso = new Date().toISOString(),
} = {}) {
  const redactionList = []
  const redactedLogs = []

  const redactWithPaths = (rawText) => {
    const r1 = redactSensitiveText(String(rawText ?? ''), { workspacePath })
    if (alternateWorkspacePath && alternateWorkspacePath !== workspacePath) {
      const r2 = redactSensitiveText(r1.text, { workspacePath: alternateWorkspacePath })
      return {
        text: r2.text,
        redactedCount: r1.redactedCount + r2.redactedCount,
        matches: [...r1.matches, ...r2.matches],
      }
    }
    return r1
  }

  for (const rawLog of Array.isArray(logs) ? logs : []) {
    const res = redactWithPaths(rawLog)
    redactionList.push(res)
    if (res.text.trim()) redactedLogs.push(res.text)
  }

  const combinedLogs = redactedLogs.join('\n')
  const existingCheckIds = new Set(
    (Array.isArray(existingChecks) ? existingChecks : [])
      .map(c => (typeof c === 'string' ? c : c?.id))
      .filter(Boolean),
  )

  const generated = []

  // 1. Prefer deterministic guardrails under `.phytory/checks/` when mechanical failures appear in logs
  if (
    /MOCK_PLACEHOLDER|TODO_UNVERIFIED|placeholder/i.test(combinedLogs)
    && !existingCheckIds.has('retro-no-mock-placeholder')
  ) {
    const checkDef = {
      id: 'retro-no-mock-placeholder',
      name: '禁止交付产物残留 MOCK_PLACEHOLDER 占位符',
      kind: 'file-no-pattern',
      pattern: 'MOCK_PLACEHOLDER',
      targets: ['results/summary.csv', 'results/report.md', 'README.md'],
      enabled: true,
      readOnly: true,
    }
    const checkJson = `${JSON.stringify(checkDef, null, 2)}\n`
    generated.push({
      id: 'guardrail-no-mock-placeholder',
      severity: 'critical',
      kind: 'guardrail',
      targetKind: 'check',
      targetPath: '.phytory/checks/retro-no-mock-placeholder.json',
      title: '沉淀刹车 1 确定性门禁：拦截 MOCK_PLACEHOLDER 占位符残留',
      rationale: '历史日志出现占位符流入交付产物。按 writing-for-agents 原则，机械可验证的问题优先落为 .phytory/checks/ 校验规则并挂载到刹车 1 只读沙箱，而不是只在文档里口头提醒。',
      beforeContent: '',
      afterContent: checkJson,
      checkDefinition: checkDef,
    })
  }

  if (
    redactionList.some(r => r.matches.some(m => m.category === 'secret' || m.category === 'auth-header'))
    && !existingCheckIds.has('retro-no-plaintext-secret')
  ) {
    const checkDef = {
      id: 'retro-no-plaintext-secret',
      name: '拦截明文密钥前缀写入工作区脚本',
      kind: 'file-no-pattern',
      pattern: 'sk-live-',
      targets: ['AGENTS.md', 'CODING_STANDARDS.md', 'scripts/check.sh'],
      enabled: true,
      readOnly: true,
    }
    const checkJson = `${JSON.stringify(checkDef, null, 2)}\n`
    generated.push({
      id: 'guardrail-no-plaintext-secret',
      severity: 'high',
      kind: 'guardrail',
      targetKind: 'check',
      targetPath: '.phytory/checks/retro-no-plaintext-secret.json',
      title: '沉淀刹车 1 确定性门禁：拦截明文密钥前缀落盘',
      rationale: '复盘日志检测到已脱敏的明文密钥/认证头模式，建议在 .phytory/checks/ 增加只读模式扫描门禁，在刹车 1 阶段自动拦截。',
      beforeContent: '',
      afterContent: checkJson,
      checkDefinition: checkDef,
    })
  }

  // 2. Detect & clean up vague no-op rules in AGENTS.md / CODING_STANDARDS.md
  for (const [docPath, targetKind] of [
    ['AGENTS.md', 'agents'],
    ['CODING_STANDARDS.md', 'coding-standards'],
  ]) {
    const content = typeof workspaceFiles?.[docPath] === 'string' ? workspaceFiles[docPath] : ''
    if (!content) continue
    const scan = detectNoOpRuleLines(content)
    if (scan.removedLines.length > 0) {
      generated.push({
        id: `cleanup-noop-${targetKind}`,
        severity: 'medium',
        kind: 'rule-cleanup',
        targetKind,
        targetPath: docPath,
        title: `清理 ${docPath} 中的 ${scan.removedLines.length} 条无效 no-op 规则`,
        rationale: `检测到缺乏可验证边界的泛化条款（${scan.removedLines.join('；')}），建议删除以减少上下文噪音并保留可执行约束。`,
        beforeContent: content,
        afterContent: scan.cleanedText,
      })
    }
  }

  // 3. Merge caller-supplied proposals (e.g. from a Fresh /retro agent turn)
  const rawList = [...generated, ...(Array.isArray(customProposals) ? customProposals : [])]
  const seenIds = new Set()
  const normalizedProposals = []

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const { proposal, redaction } = normalizeProposalItem(raw, workspaceFiles, { workspacePath, isGitRepo })
    redactionList.push(redaction)
    if (seenIds.has(proposal.id)) continue
    seenIds.add(proposal.id)
    normalizedProposals.push(proposal)
  }

  const sortedProposals = sortRetroProposalsBySeverity(normalizedProposals)
  const dateTag = String(nowIso).slice(0, 10)
  const cleanSlug = slugifyWorkItemTitle(slug || title, 'retro')
  const fileSlug = `${dateTag}-${cleanSlug}`
  const redaction = mergeRedactionSummaries(redactionList)

  return {
    schema_version: RETRO_ARTIFACT_SCHEMA_VERSION,
    id: `retro-${fileSlug}`,
    slug: fileSlug,
    title: redactSensitiveText(title, { workspacePath }).text || '阶段复盘改进提案',
    createdAt: nowIso,
    freshReadOnly: true,
    isGitRepo: Boolean(isGitRepo),
    artifactPath: `.phytory/artifacts/retros/${fileSlug}.md`,
    logCount: redactedLogs.length,
    redaction,
    appliedIds: [],
    proposals: sortedProposals,
  }
}

/**
 * Serialize a `/retro` report into `.phytory/artifacts/retros/<date>-<slug>.md`.
 */
export function buildRetroArtifactMarkdown(report) {
  const proposals = sortRetroProposalsBySeverity(report?.proposals ?? [])
  const appliedIds = Array.isArray(report?.appliedIds) ? [...new Set(report.appliedIds)] : []
  const fm = {
    schema_version: RETRO_ARTIFACT_SCHEMA_VERSION,
    id: report.id || `retro-${report.slug}`,
    slug: report.slug,
    title: report.title || '阶段复盘改进提案',
    created_at: report.createdAt || new Date().toISOString(),
    fresh_readonly: true,
    is_git_repo: Boolean(report.isGitRepo),
    log_count: Number(report.logCount ?? 0),
    redacted_count: Number(report.redaction?.redactedCount ?? 0),
    proposal_count: proposals.length,
    applied_ids: appliedIds,
    proposals_json: JSON.stringify(proposals),
  }

  const lines = [
    `# ${fm.title}`,
    '',
    `- 会话隔离：Fresh 只读复盘（未勾选条目不会写盘）`,
    `- 日志脱敏：扫描 ${fm.log_count} 条日志，遮蔽 ${fm.redacted_count} 处敏感信息`,
    `- 提案总数：${proposals.length} 条（已批准回写 ${appliedIds.length} 条）`,
    '',
    '## 按严重度排序的复盘改进项',
    '',
  ]

  if (proposals.length === 0) {
    lines.push('当前日志与工作区规范未发现待沉淀的高信号问题。', '')
  } else {
    for (const prop of proposals) {
      const statusTag = appliedIds.includes(prop.id) ? '[已回写]' : '[待勾选]'
      const secondaryNote = prop.requiresSecondaryConfirmation ? '（需二次显式确认）' : ''
      lines.push(
        `### ${statusTag} [${prop.severity.toUpperCase()}] ${prop.title}${secondaryNote}`,
        '',
        `- ID：\`${prop.id}\``,
        `- 目标文件：\`${prop.targetPath}\`（类型：\`${prop.targetKind}\`）`,
        `- 依据：${prop.rationale}`,
        '',
        '```diff',
        ...(prop.diff?.lines ?? []).map(line => {
          if (line.kind === 'added') return `+ ${line.text}`
          if (line.kind === 'removed') return `- ${line.text}`
          return `  ${line.text}`
        }),
        '```',
        '',
      )
    }
  }

  return serializeMarkdownFrontmatter(fm, lines.join('\n'))
}

/**
 * Parse a persisted `.phytory/artifacts/retros/<date>-<slug>.md` file back into structured report state.
 */
export function parseRetroArtifactMarkdown(rawMarkdown, fallbackRelativePath = '') {
  const parsed = parseMarkdownFrontmatter(rawMarkdown ?? '')
  if (!parsed.ok) {
    return { ok: false, error: parsed.error || '无法解析复盘改进项 Frontmatter' }
  }
  const fm = parsed.frontmatter ?? {}
  let proposals = []
  if (typeof fm.proposals_json === 'string' && fm.proposals_json.trim()) {
    try {
      const decoded = JSON.parse(fm.proposals_json)
      if (Array.isArray(decoded)) proposals = sortRetroProposalsBySeverity(decoded)
    } catch {
      proposals = []
    }
  }
  const appliedIds = Array.isArray(fm.applied_ids) ? fm.applied_ids.map(String) : []
  const appliedSet = new Set(appliedIds)
  proposals = proposals.map(p => ({
    ...p,
    checked: false,
    secondaryConfirmed: false,
    applied: appliedSet.has(p.id) || Boolean(p.applied),
  }))

  const slug = typeof fm.slug === 'string' && fm.slug.trim()
    ? fm.slug.trim()
    : fallbackRelativePath.replace(/^.*\//, '').replace(/\.md$/i, '')

  return {
    ok: true,
    report: {
      schema_version: typeof fm.schema_version === 'string' ? fm.schema_version : RETRO_ARTIFACT_SCHEMA_VERSION,
      id: typeof fm.id === 'string' ? fm.id : `retro-${slug}`,
      slug,
      title: typeof fm.title === 'string' ? fm.title : slug,
      createdAt: typeof fm.created_at === 'string' ? fm.created_at : new Date().toISOString(),
      freshReadOnly: fm.fresh_readonly !== false,
      isGitRepo: Boolean(fm.is_git_repo),
      artifactPath: fallbackRelativePath || `.phytory/artifacts/retros/${slug}.md`,
      logCount: Number(fm.log_count ?? 0),
      redaction: {
        redactedCount: Number(fm.redacted_count ?? 0),
        matches: [],
      },
      appliedIds,
      proposals,
    },
  }
}
