/**
 * Pure declarative contract for Domain Pack `manifest.json` `workflowHooks`
 * (`triageMatchers`, read-only `brake1Validators`, `diagnosticProbes`)
 * (Spec #33, Ticket #44, ADR-0002 / ADR-0004).
 *
 * Guarantees:
 *   - MIT base boundary preserved: purely declarative JSON slots, zero dynamic host JS injection
 *   - `triageMatchers` ONLY suggest categories/hints and can never override 5-state roles or out-of-scope memory
 *   - `brake1Validators` run read-only in sandbox or managed sidecar, return `pass | fail | not_run` + evidence summary,
 *     and are strictly forbidden from mutating `.phytory/work/` truth store, `.git/hooks/`, or append-only ledgers
 *   - `diagnosticProbes` supply read-only Phase 1 repro templates or Phase 4 `[DEBUG-<tag>]` probes
 */
import { isTriageCategory } from './phytory-triage-contract.mjs'
import { validateDebugProbeTag, DIAGNOSTIC_REPRO_KINDS } from './phytory-diagnostics-contract.mjs'
import { BRAKE1_CHECK_STATUSES } from './phytory-execution-contract.mjs'

export const WORKFLOW_HOOK_SLOTS = Object.freeze([
  'triageMatchers',
  'brake1Validators',
  'diagnosticProbes',
])

export const BRAKE1_VALIDATOR_MODES = Object.freeze([
  'declarative-check',
  'command',
  'sidecar',
])

const HOOK_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const VALID_BRAKE1_STATUS_SET = new Set(BRAKE1_CHECK_STATUSES)
const VALID_REPRO_KIND_SET = new Set(DIAGNOSTIC_REPRO_KINDS)

const FORBIDDEN_TRIAGE_OVERRIDE_KEYS = Object.freeze([
  'state',
  'forceState',
  'overrideState',
  'recommendedState',
  'overrideOutOfScope',
  'skipOutOfScope',
  'writeOutOfScope',
  'bypassOutOfScope',
])

const FORBIDDEN_DYNAMIC_EXEC_KEYS = Object.freeze([
  'module',
  'script',
  'code',
  'eval',
  'handler',
  'fn',
  'function',
])

// Neutral token matching for append-only ledgers & truth store write attempts
const FORBIDDEN_LEDGER_FRAGMENTS = Object.freeze([
  'human-records',
  'human-decisions',
  'human_records',
  'human_decisions',
])

const FORBIDDEN_WRITE_PATH_FRAGMENTS = Object.freeze([
  '.phytory/work',
  '.phytory/out-of-scope',
  '.git/hooks',
])

const FORBIDDEN_MUTATING_COMMAND_RE = /(?:>>|\btee\b|\brm\s+-rf\b|\bgit\s+(?:commit|push|reset|checkout|hook)\b|\bchmod\b|\bchown\b|\bsqlite3\b.*\b(?:insert|update|delete|drop)\b)/i

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function containsForbiddenTargetText(text) {
  const lower = String(text ?? '').toLowerCase()
  if (!lower) return null
  if (FORBIDDEN_LEDGER_FRAGMENTS.some(frag => lower.includes(frag))) {
    return '禁止访问或写入人工署名账本与假设裁定账本'
  }
  if (FORBIDDEN_WRITE_PATH_FRAGMENTS.some(frag => lower.includes(frag))) {
    return '禁止修改本地工作项真源、排除记忆或 .git/hooks/'
  }
  return null
}

/**
 * Validate declarative `manifest.json` `workflowHooks` block.
 */
export function validateWorkflowHooks(rawHooks, options = {}) {
  if (rawHooks === undefined || rawHooks === null) {
    return {
      ok: true,
      hooks: {
        triageMatchers: [],
        brake1Validators: [],
        diagnosticProbes: [],
      },
    }
  }
  if (!isPlainObject(rawHooks)) {
    return { ok: false, error: 'workflowHooks 必须是 JSON 对象' }
  }

  const packId = typeof options.packId === 'string' && options.packId.trim() ? options.packId.trim() : 'pack'
  const hasSidecar = options.hasSidecar === true

  const allowedTopKeys = new Set(WORKFLOW_HOOK_SLOTS)
  for (const key of Object.keys(rawHooks)) {
    if (!allowedTopKeys.has(key)) {
      return { ok: false, error: `workflowHooks 包含未声明的槽位：${key}` }
    }
  }

  // 1. triageMatchers
  const triageMatchers = []
  if (rawHooks.triageMatchers !== undefined && rawHooks.triageMatchers !== null) {
    if (!Array.isArray(rawHooks.triageMatchers)) {
      return { ok: false, error: 'workflowHooks.triageMatchers 必须是数组' }
    }
    const seenIds = new Set()
    for (const raw of rawHooks.triageMatchers) {
      if (!isPlainObject(raw)) {
        return { ok: false, error: '每条 triageMatcher 必须是 JSON 对象' }
      }
      for (const badKey of FORBIDDEN_TRIAGE_OVERRIDE_KEYS) {
        if (badKey in raw && raw[badKey] !== undefined && raw[badKey] !== null && raw[badKey] !== false) {
          return {
            ok: false,
            error: `triageMatchers 只允许提供归类提示，禁止声明 ${badKey} 覆写五态分诊角色或排除记忆`,
          }
        }
      }
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id || !HOOK_ID_RE.test(id)) {
        return { ok: false, error: `triageMatcher 缺少合法的 id：${String(raw.id)}` }
      }
      if (seenIds.has(id)) {
        return { ok: false, error: `triageMatchers 存在重复 id：${id}` }
      }
      seenIds.add(id)

      if (!isTriageCategory(raw.category)) {
        return { ok: false, error: `triageMatcher(${id}) 的 category 必须是 bug、enhancement 或 research-lead` }
      }
      const keywords = Array.isArray(raw.keywords)
        ? [...new Set(raw.keywords.map(k => (typeof k === 'string' ? k.trim() : '')).filter(Boolean))]
        : []
      if (keywords.length === 0) {
        return { ok: false, error: `triageMatcher(${id}) 至少需要声明 1 个匹配关键词 keywords` }
      }
      triageMatchers.push({
        id,
        packId,
        category: raw.category,
        keywords,
        ...(typeof raw.hint === 'string' && raw.hint.trim() ? { hint: raw.hint.trim() } : {}),
        ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim() } : {}),
      })
    }
  }

  // 2. brake1Validators
  const brake1Validators = []
  if (rawHooks.brake1Validators !== undefined && rawHooks.brake1Validators !== null) {
    if (!Array.isArray(rawHooks.brake1Validators)) {
      return { ok: false, error: 'workflowHooks.brake1Validators 必须是数组' }
    }
    const seenIds = new Set()
    for (const raw of rawHooks.brake1Validators) {
      if (!isPlainObject(raw)) {
        return { ok: false, error: '每条 brake1Validator 必须是 JSON 对象' }
      }
      for (const badKey of FORBIDDEN_DYNAMIC_EXEC_KEYS) {
        if (badKey in raw && raw[badKey] !== undefined) {
          return {
            ok: false,
            error: `brake1Validators 必须纯声明式定义，禁止注入动态字段 ${badKey}`,
          }
        }
      }
      if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true || raw.mutatesWorkspace === true) {
        return {
          ok: false,
          error: 'brake1Validators 必须严格只读（readOnly: true），严禁改写工作区真源或写入账本',
        }
      }
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id || !HOOK_ID_RE.test(id)) {
        return { ok: false, error: `brake1Validator 缺少合法的 id：${String(raw.id)}` }
      }
      if (seenIds.has(id)) {
        return { ok: false, error: `brake1Validators 存在重复 id：${id}` }
      }
      seenIds.add(id)

      const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id
      const mode = typeof raw.mode === 'string' ? raw.mode.trim() : 'declarative-check'
      if (!BRAKE1_VALIDATOR_MODES.includes(mode)) {
        return { ok: false, error: `brake1Validator(${id}) 的 mode 不受支持：${mode}` }
      }

      if (mode === 'declarative-check') {
        const kind = raw.kind === 'file-non-empty' ? 'file-non-empty' : 'file-no-pattern'
        const targets = Array.isArray(raw.targets)
          ? raw.targets.map(t => (typeof t === 'string' ? t.trim() : '')).filter(Boolean)
          : []
        if (targets.length === 0) {
          return { ok: false, error: `brake1Validator(${id}) 缺少待扫描相对路径 targets` }
        }
        for (const t of targets) {
          if (t.startsWith('/') || t.includes('..') || t.includes('\0')) {
            return { ok: false, error: `brake1Validator(${id}) 的目标路径越界：${t}` }
          }
        }
        const pattern = typeof raw.pattern === 'string' ? raw.pattern : ''
        if (kind === 'file-no-pattern' && !pattern) {
          return { ok: false, error: `brake1Validator(${id}) 的 file-no-pattern 校验缺少 pattern` }
        }
        brake1Validators.push({
          id,
          packId,
          name,
          mode,
          kind,
          targets,
          ...(pattern ? { pattern } : {}),
          readOnly: true,
        })
      } else if (mode === 'command') {
        const command = typeof raw.command === 'string' ? raw.command.trim() : ''
        const args = Array.isArray(raw.args) ? raw.args.map(a => String(a)) : []
        if (!command) {
          return { ok: false, error: `brake1Validator(${id}) 的 command 模式缺少 command` }
        }
        const joinedCmd = `${command} ${args.join(' ')}`
        const forbiddenReason = containsForbiddenTargetText(joinedCmd)
        if (forbiddenReason || FORBIDDEN_MUTATING_COMMAND_RE.test(joinedCmd)) {
          return {
            ok: false,
            error: `brake1Validator(${id}) 包含被禁止的写入命令或目标：${forbiddenReason || '疑似写操作'}`,
          }
        }
        const timeoutMs = Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
          ? Math.min(30_000, Math.floor(raw.timeoutMs))
          : 15_000
        brake1Validators.push({
          id,
          packId,
          name,
          mode,
          command,
          args,
          timeoutMs,
          readOnly: true,
        })
      } else if (mode === 'sidecar') {
        const endpoint = typeof raw.endpoint === 'string' ? raw.endpoint.trim() : ''
        if (!endpoint || !endpoint.startsWith('/') || endpoint.includes('..')) {
          return { ok: false, error: `brake1Validator(${id}) 的 sidecar endpoint 必须是以 / 开头的合法相对路径` }
        }
        const forbiddenReason = containsForbiddenTargetText(endpoint)
        if (forbiddenReason) {
          return {
            ok: false,
            error: `brake1Validator(${id}) 的 sidecar endpoint 触发安全拦截：${forbiddenReason}`,
          }
        }
        if (options.requireDeclaredSidecar === true && !hasSidecar) {
          return {
            ok: false,
            error: `brake1Validator(${id}) 声明使用 sidecar，但领域包 manifest 未声明 sidecar 入口`,
          }
        }
        const method = raw.method === 'GET' ? 'GET' : 'POST'
        const timeoutMs = Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
          ? Math.min(30_000, Math.floor(raw.timeoutMs))
          : 15_000
        brake1Validators.push({
          id,
          packId,
          name,
          mode,
          endpoint,
          method,
          timeoutMs,
          readOnly: true,
        })
      }
    }
  }

  // 3. diagnosticProbes
  const diagnosticProbes = []
  if (rawHooks.diagnosticProbes !== undefined && rawHooks.diagnosticProbes !== null) {
    if (!Array.isArray(rawHooks.diagnosticProbes)) {
      return { ok: false, error: 'workflowHooks.diagnosticProbes 必须是数组' }
    }
    const seenIds = new Set()
    for (const raw of rawHooks.diagnosticProbes) {
      if (!isPlainObject(raw)) {
        return { ok: false, error: '每条 diagnosticProbe 必须是 JSON 对象' }
      }
      if (raw.readOnly === false) {
        return { ok: false, error: 'diagnosticProbes 必须是只读模板或只读探针（readOnly: true）' }
      }
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id || !HOOK_ID_RE.test(id)) {
        return { ok: false, error: `diagnosticProbe 缺少合法的 id：${String(raw.id)}` }
      }
      if (seenIds.has(id)) {
        return { ok: false, error: `diagnosticProbes 存在重复 id：${id}` }
      }
      seenIds.add(id)

      const phase = Number(raw.phase)
      if (phase !== 1 && phase !== 4) {
        return { ok: false, error: `diagnosticProbe(${id}) 的 phase 仅支持 1（复现模板）或 4（单变量探针）` }
      }
      const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : id
      const commandTemplate = typeof raw.commandTemplate === 'string' ? raw.commandTemplate.trim() : ''
      if (!commandTemplate) {
        return { ok: false, error: `diagnosticProbe(${id}) 缺少 commandTemplate` }
      }
      const forbiddenReason = containsForbiddenTargetText(commandTemplate)
      if (forbiddenReason) {
        return { ok: false, error: `diagnosticProbe(${id}) 触发安全拦截：${forbiddenReason}` }
      }

      let probeTag = null
      if (phase === 4) {
        const tagCheck = validateDebugProbeTag(raw.probeTag)
        if (!tagCheck.ok) {
          return { ok: false, error: `diagnosticProbe(${id})：${tagCheck.error}` }
        }
        probeTag = tagCheck.tag
      }

      const kind = typeof raw.kind === 'string' && VALID_REPRO_KIND_SET.has(raw.kind)
        ? raw.kind
        : (phase === 1 ? 'cli-http' : undefined)

      diagnosticProbes.push({
        id,
        packId,
        title,
        phase,
        ...(kind ? { kind } : {}),
        ...(probeTag ? { probeTag } : {}),
        commandTemplate,
        ...(typeof raw.description === 'string' && raw.description.trim()
          ? { description: raw.description.trim() }
          : {}),
        readOnly: true,
      })
    }
  }

  return {
    ok: true,
    hooks: {
      triageMatchers,
      brake1Validators,
      diagnosticProbes,
    },
  }
}

/**
 * Inspect modified paths or validator payloads for forbidden writes to truth store,
 * `.git/hooks/`, or append-only ledgers.
 */
export function detectForbiddenLedgerOrTruthWriteAttempt({ modifiedPaths = [], payload = null } = {}) {
  for (const rel of Array.isArray(modifiedPaths) ? modifiedPaths : []) {
    const posix = String(rel ?? '').replaceAll('\\', '/').toLowerCase()
    if (FORBIDDEN_LEDGER_FRAGMENTS.some(frag => posix.includes(frag)) || posix.endsWith('.sqlite') || posix.endsWith('.sqlite-wal')) {
      return {
        forbidden: true,
        code: 'BRAKE1_LEDGER_WRITE_BLOCKED',
        reason: `拦截到刹车 1 只读校验器尝试写入账本文件：${rel}`,
      }
    }
    if (FORBIDDEN_WRITE_PATH_FRAGMENTS.some(frag => posix.includes(frag))) {
      return {
        forbidden: true,
        code: 'BRAKE1_TRUTH_WRITE_BLOCKED',
        reason: `拦截到刹车 1 只读校验器尝试改写本地工作项真源或 .git/hooks/：${rel}`,
      }
    }
  }

  if (payload && typeof payload === 'object') {
    if (payload.ledgerWrites || payload.truthWrites || payload.mutatedTruth === true || payload.mutatedLedger === true) {
      return {
        forbidden: true,
        code: 'BRAKE1_FORBIDDEN_WRITE_PAYLOAD',
        reason: '拦截到刹车 1 只读校验器试图写入真源或人工/假设账本。',
      }
    }
  }

  return { forbidden: false, code: null, reason: null }
}

/**
 * Normalize and fail-close any domain-pack `brake1Validator` output into
 * `{ id, name, source, status: 'pass' | 'fail' | 'not_run', summary, evidence?, logs?, readOnly: true }`.
 */
export function normalizeBrake1ValidatorOutput(raw, meta = {}) {
  const id = typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim() : 'domain-validator'
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id
  const source = typeof meta.source === 'string' && meta.source.trim() ? meta.source.trim() : 'domain-pack'

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      id,
      name,
      source,
      status: 'fail',
      summary: `${name} 返回格式非法，已按 fail-closed 拦截`,
      readOnly: true,
    }
  }

  const writeCheck = detectForbiddenLedgerOrTruthWriteAttempt({ payload: raw })
  if (writeCheck.forbidden) {
    return {
      id,
      name,
      source,
      status: 'fail',
      summary: writeCheck.reason,
      logs: writeCheck.reason,
      readOnly: true,
    }
  }

  const status = typeof raw.status === 'string' ? raw.status.trim() : ''
  if (!VALID_BRAKE1_STATUS_SET.has(status)) {
    return {
      id,
      name,
      source,
      status: 'fail',
      summary: `${name} 返回未识别状态 "${status}"（仅允许 pass | fail | not_run）`,
      readOnly: true,
    }
  }

  const summary = typeof raw.summary === 'string' && raw.summary.trim()
    ? raw.summary.trim()
    : `${name}：${status}`
  const evidence = typeof raw.evidence === 'string' && raw.evidence.trim()
    ? raw.evidence.trim()
    : (typeof raw.evidenceSummary === 'string' && raw.evidenceSummary.trim()
      ? raw.evidenceSummary.trim()
      : undefined)
  const logs = typeof raw.logs === 'string' && raw.logs.trim() ? raw.logs.trim() : undefined

  return {
    id,
    name,
    source,
    status,
    summary,
    ...(evidence ? { evidence } : {}),
    ...(logs ? { logs } : {}),
    readOnly: true,
  }
}
