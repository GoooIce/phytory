/**
 * Six-phase Diagnostic Loop (`/diagnosing-bugs`) protocol contract & pure reducers
 * (Spec #33, Ticket #43, ADR-0003 & ADR-0004).
 *
 * Enforces:
 * - Phase 1 hard gate: >= 1 real failing red repro command + output before Phase 2/3+
 * - Phase 3: 3-5 falsifiable hypotheses with drag/drop reorder & exclusion
 * - Phase 4: `[DEBUG-<tag>]` single-variable instrumentation probe discipline
 * - Phase 5: red-to-green verification OR explicit "missing verification seam" architecture finding
 * - Phase 6: mandatory cleanup checklist before loop completion
 * - Dual-layer deterministic redaction via `./redaction.mjs`
 */
import { redactSensitiveValue } from './redaction.mjs'

export const DIAGNOSTIC_PHASES = Object.freeze([
  Object.freeze({ phase: 1, key: 'sanitize-repro', label: '脱敏与复现变红', shortLabel: '1 变红' }),
  Object.freeze({ phase: 2, key: 'minimize', label: '最小化', shortLabel: '2 最小化' }),
  Object.freeze({ phase: 3, key: 'hypotheses', label: '假说排序', shortLabel: '3 假说' }),
  Object.freeze({ phase: 4, key: 'probe', label: '单变量探针', shortLabel: '4 探针' }),
  Object.freeze({ phase: 5, key: 'regression-fix', label: '回归修复', shortLabel: '5 修复' }),
  Object.freeze({ phase: 6, key: 'cleanup', label: '清理收尾', shortLabel: '6 清理' }),
])

export const DIAGNOSTIC_REPRO_KINDS = Object.freeze([
  'unit-test',
  'cli-http',
  'numeric-drift',
  'hitl-script',
])

export const DIAGNOSTIC_REPRO_KIND_LABELS = Object.freeze({
  'unit-test': '单元测试',
  'cli-http': 'CLI / HTTP 脚本',
  'numeric-drift': '科研数值漂移差分脚本',
  'hitl-script': 'HITL 人工复现脚本',
})

export const DIAGNOSTIC_HYPOTHESIS_STATUSES = Object.freeze([
  'pending',
  'testing',
  'falsified',
  'confirmed',
  'excluded',
])

export const DIAGNOSTIC_PROBE_VERDICTS = Object.freeze([
  'falsified',
  'supported',
  'inconclusive',
])

export const DEBUG_PROBE_TAG_RE = /^\[DEBUG-[a-z0-9][a-z0-9_-]{1,31}\]$/i

export const DEFAULT_CLEANUP_CHECKLIST = Object.freeze([
  Object.freeze({
    id: 'remove_debug_probes',
    label: '已移除全部 [DEBUG-<tag>] 调试探针和临时插桩代码',
    required: true,
    checked: false,
  }),
  Object.freeze({
    id: 'clean_temp_logs',
    label: '已清理临时排错日志、差分脚本与临时复现文件',
    required: true,
    checked: false,
  }),
  Object.freeze({
    id: 'verify_redaction_clean',
    label: '已确认真源和改动中不含明文密钥、认证头、私网地址或本机绝对路径',
    required: true,
    checked: false,
  }),
  Object.freeze({
    id: 'confirm_regression_or_seam',
    label: '已留存红变绿回归验证结果或「接缝缺失架构发现」记录',
    required: true,
    checked: false,
  }),
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clampPhase(value) {
  const num = Number(value)
  if (!Number.isInteger(num)) return 1
  if (num < 1) return 1
  if (num > 6) return 6
  return num
}

export function createInitialDiagnosticState() {
  return {
    phase: 1,
    redRepros: [],
    minimization: {
      command: '',
      inputSummary: '',
      notes: '',
      updatedAt: null,
    },
    hypotheses: [],
    probes: [],
    regressionFix: {
      command: '',
      exitCode: null,
      status: 'not_run',
      output: '',
      summary: '',
      recordedAt: null,
    },
    missingSeamFinding: {
      recorded: false,
      summary: '',
      targetPath: '',
      recordedAt: null,
    },
    cleanupChecklist: DEFAULT_CLEANUP_CHECKLIST.map(item => ({ ...item })),
    redactionCount: 0,
  }
}

export function normalizeDiagnosticState(raw) {
  const base = createInitialDiagnosticState()
  if (!isPlainObject(raw)) return base

  const redRepros = Array.isArray(raw.redRepros)
    ? raw.redRepros
      .filter(entry => isPlainObject(entry) && typeof entry.command === 'string' && entry.command.trim())
      .map((entry, idx) => {
        const kind = DIAGNOSTIC_REPRO_KINDS.includes(entry.kind) ? entry.kind : 'unit-test'
        const exitCode = typeof entry.exitCode === 'number' && Number.isFinite(entry.exitCode)
          ? Math.trunc(entry.exitCode)
          : 1
        return {
          id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `repro-${idx + 1}`,
          kind,
          command: entry.command.trim(),
          exitCode,
          status: entry.status === 'failed' && exitCode !== 0 ? 'failed' : 'failed',
          output: typeof entry.output === 'string' ? entry.output.trim() : '',
          recordedAt: typeof entry.recordedAt === 'string' && entry.recordedAt.trim()
            ? entry.recordedAt.trim()
            : '',
        }
      })
    : []

  const rawMin = isPlainObject(raw.minimization) ? raw.minimization : {}
  const minimization = {
    command: typeof rawMin.command === 'string' ? rawMin.command : '',
    inputSummary: typeof rawMin.inputSummary === 'string' ? rawMin.inputSummary : '',
    notes: typeof rawMin.notes === 'string' ? rawMin.notes : '',
    updatedAt: typeof rawMin.updatedAt === 'string' && rawMin.updatedAt.trim() ? rawMin.updatedAt.trim() : null,
  }

  const hypotheses = Array.isArray(raw.hypotheses)
    ? raw.hypotheses
      .filter(entry => isPlainObject(entry) && typeof entry.statement === 'string' && entry.statement.trim())
      .slice(0, 5)
      .map((entry, idx) => {
        const excluded = Boolean(entry.excluded || entry.status === 'excluded')
        const status = excluded
          ? 'excluded'
          : DIAGNOSTIC_HYPOTHESIS_STATUSES.includes(entry.status)
            ? entry.status
            : 'pending'
        return {
          id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `hyp-${idx + 1}`,
          rank: idx + 1,
          statement: entry.statement.trim(),
          falsificationTest: typeof entry.falsificationTest === 'string' ? entry.falsificationTest.trim() : '',
          status,
          excluded,
        }
      })
    : []

  const probes = Array.isArray(raw.probes)
    ? raw.probes
      .filter(entry => isPlainObject(entry) && typeof entry.tag === 'string' && entry.tag.trim())
      .map((entry, idx) => ({
        id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `probe-${idx + 1}`,
        tag: entry.tag.trim(),
        hypothesisId: typeof entry.hypothesisId === 'string' && entry.hypothesisId.trim() ? entry.hypothesisId.trim() : null,
        variable: typeof entry.variable === 'string' ? entry.variable.trim() : '',
        observation: typeof entry.observation === 'string' ? entry.observation.trim() : '',
        verdict: DIAGNOSTIC_PROBE_VERDICTS.includes(entry.verdict) ? entry.verdict : 'inconclusive',
        recordedAt: typeof entry.recordedAt === 'string' && entry.recordedAt.trim() ? entry.recordedAt.trim() : '',
      }))
    : []

  const rawReg = isPlainObject(raw.regressionFix) ? raw.regressionFix : {}
  const regressionFix = {
    command: typeof rawReg.command === 'string' ? rawReg.command : '',
    exitCode: typeof rawReg.exitCode === 'number' && Number.isFinite(rawReg.exitCode) ? Math.trunc(rawReg.exitCode) : null,
    status: rawReg.status === 'passed' || rawReg.status === 'failed' ? rawReg.status : 'not_run',
    output: typeof rawReg.output === 'string' ? rawReg.output : '',
    summary: typeof rawReg.summary === 'string' ? rawReg.summary : '',
    recordedAt: typeof rawReg.recordedAt === 'string' && rawReg.recordedAt.trim() ? rawReg.recordedAt.trim() : null,
  }

  const rawSeam = isPlainObject(raw.missingSeamFinding) ? raw.missingSeamFinding : {}
  const missingSeamFinding = {
    recorded: Boolean(rawSeam.recorded && typeof rawSeam.summary === 'string' && rawSeam.summary.trim()),
    summary: typeof rawSeam.summary === 'string' ? rawSeam.summary.trim() : '',
    targetPath: typeof rawSeam.targetPath === 'string' ? rawSeam.targetPath.trim() : '',
    recordedAt: typeof rawSeam.recordedAt === 'string' && rawSeam.recordedAt.trim() ? rawSeam.recordedAt.trim() : null,
  }

  const rawChecklistMap = new Map()
  if (Array.isArray(raw.cleanupChecklist)) {
    for (const item of raw.cleanupChecklist) {
      if (isPlainObject(item) && typeof item.id === 'string' && item.id.trim()) {
        rawChecklistMap.set(item.id.trim(), item)
      }
    }
  }
  const cleanupChecklist = DEFAULT_CLEANUP_CHECKLIST.map(def => {
    const saved = rawChecklistMap.get(def.id)
    return {
      id: def.id,
      label: typeof saved?.label === 'string' && saved.label.trim() ? saved.label.trim() : def.label,
      required: def.required,
      checked: Boolean(saved?.checked),
    }
  })

  const redactionCount = typeof raw.redactionCount === 'number' && Number.isFinite(raw.redactionCount) && raw.redactionCount >= 0
    ? Math.trunc(raw.redactionCount)
    : 0

  return {
    phase: clampPhase(raw.phase),
    redRepros,
    minimization,
    hypotheses,
    probes,
    regressionFix,
    missingSeamFinding,
    cleanupChecklist,
    redactionCount,
  }
}

export function hasRecordedRedRepro(state) {
  const normalized = normalizeDiagnosticState(state)
  return normalized.redRepros.some(
    entry =>
      entry.status === 'failed'
      && entry.exitCode !== 0
      && entry.command.trim().length > 0
      && entry.output.trim().length > 0,
  )
}

export function isPhase5Satisfied(state) {
  const normalized = normalizeDiagnosticState(state)
  return normalized.regressionFix.status === 'passed' || normalized.missingSeamFinding.recorded === true
}

export function canAdvanceDiagnosticPhase(state, targetPhase) {
  const normalized = normalizeDiagnosticState(state)
  const nextPhase = clampPhase(targetPhase)
  if (nextPhase >= 2 && !hasRecordedRedRepro(normalized)) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_PHASE1_RED_GATE',
      error: 'Phase 1 硬门禁阻断：必须先实际运行并录得至少 1 条变红复现命令与失败输出，才能进入 Phase 2/3 或后续阶段。',
    }
  }
  if (nextPhase === 6 && !isPhase5Satisfied(normalized)) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_PHASE5_VERIFICATION_REQUIRED',
      error: '进入 Phase 6 清理收尾前，需先完成红变绿回归验证，或显式留档一条「接缝缺失架构发现」。',
    }
  }
  return { ok: true, phase: nextPhase }
}

export function validateDebugProbeTag(tag) {
  const trimmed = typeof tag === 'string' ? tag.trim() : ''
  if (!DEBUG_PROBE_TAG_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_INVALID_PROBE_TAG',
      error: 'Phase 4 单变量探针必须使用 [DEBUG-<tag>] 格式标记（例如 [DEBUG-log2fc-zero]）。',
    }
  }
  return { ok: true, tag: trimmed }
}

export function recordRedRepro(state, input, nowIso = new Date().toISOString()) {
  const current = normalizeDiagnosticState(state)
  const command = typeof input?.command === 'string' ? input.command.trim() : ''
  const output = typeof input?.output === 'string' ? input.output.trim() : ''
  const exitCode = typeof input?.exitCode === 'number' && Number.isFinite(input.exitCode)
    ? Math.trunc(input.exitCode)
    : Number.parseInt(String(input?.exitCode ?? ''), 10)
  const kind = DIAGNOSTIC_REPRO_KINDS.includes(input?.kind) ? input.kind : 'unit-test'

  if (!command) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_RED_REPRO', error: '复现命令不能为空。' }
  }
  if (!output) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_RED_REPRO', error: '必须粘贴或记录真实运行变红的失败输出。' }
  }
  if (!Number.isFinite(exitCode) || exitCode === 0) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_INVALID_RED_REPRO',
      error: 'Phase 1 复现命令必须实际运行变红（退出码非 0），已拒绝退出码为 0 的记录。',
    }
  }

  const nextEntry = {
    id: typeof input?.id === 'string' && input.id.trim()
      ? input.id.trim()
      : `repro-${current.redRepros.length + 1}`,
    kind,
    command,
    exitCode,
    status: 'failed',
    output,
    recordedAt: nowIso,
  }
  return {
    ok: true,
    entry: nextEntry,
    state: {
      ...current,
      redRepros: [...current.redRepros, nextEntry],
    },
  }
}

export function updateMinimization(state, input, nowIso = new Date().toISOString()) {
  const current = normalizeDiagnosticState(state)
  return {
    ok: true,
    state: {
      ...current,
      minimization: {
        command: typeof input?.command === 'string' ? input.command.trim() : current.minimization.command,
        inputSummary: typeof input?.inputSummary === 'string' ? input.inputSummary.trim() : current.minimization.inputSummary,
        notes: typeof input?.notes === 'string' ? input.notes.trim() : current.minimization.notes,
        updatedAt: nowIso,
      },
    },
  }
}

export function setHypotheses(state, rawHypotheses) {
  const current = normalizeDiagnosticState(state)
  if (!Array.isArray(rawHypotheses) || rawHypotheses.length === 0) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_HYPOTHESES', error: '请至少提供 1 条可证伪假说（推荐 3–5 条）。' }
  }
  if (rawHypotheses.length > 5) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_HYPOTHESES', error: 'Phase 3 可证伪假说清单最多保留 5 条，请先收敛优先级。' }
  }
  const hypotheses = []
  for (let i = 0; i < rawHypotheses.length; i += 1) {
    const entry = rawHypotheses[i]
    const statement = typeof entry?.statement === 'string' ? entry.statement.trim() : ''
    if (!statement) {
      return { ok: false, code: 'DIAGNOSTIC_INVALID_HYPOTHESES', error: `第 ${i + 1} 条假说描述不能为空。` }
    }
    const excluded = Boolean(entry.excluded || entry.status === 'excluded')
    const status = excluded
      ? 'excluded'
      : DIAGNOSTIC_HYPOTHESIS_STATUSES.includes(entry.status)
        ? entry.status
        : 'pending'
    hypotheses.push({
      id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `hyp-${i + 1}`,
      rank: i + 1,
      statement,
      falsificationTest: typeof entry.falsificationTest === 'string' ? entry.falsificationTest.trim() : '',
      status,
      excluded,
    })
  }
  return {
    ok: true,
    state: {
      ...current,
      hypotheses,
    },
  }
}

export function reorderHypotheses(state, fromIndex, toIndex) {
  const current = normalizeDiagnosticState(state)
  const list = [...current.hypotheses]
  if (
    !Number.isInteger(fromIndex)
    || !Number.isInteger(toIndex)
    || fromIndex < 0
    || toIndex < 0
    || fromIndex >= list.length
    || toIndex >= list.length
  ) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_REORDER', error: '假说重排索引越界。' }
  }
  const [moved] = list.splice(fromIndex, 1)
  list.splice(toIndex, 0, moved)
  const ranked = list.map((item, idx) => ({ ...item, rank: idx + 1 }))
  return {
    ok: true,
    state: {
      ...current,
      hypotheses: ranked,
    },
  }
}

export function reorderHypothesesByIds(state, orderedIds) {
  const current = normalizeDiagnosticState(state)
  if (!Array.isArray(orderedIds) || orderedIds.length !== current.hypotheses.length) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_REORDER', error: '假说重排 ID 列表与当前清单长度不一致。' }
  }
  const byId = new Map(current.hypotheses.map(h => [h.id, h]))
  const next = []
  const seen = new Set()
  for (const id of orderedIds) {
    if (!byId.has(id) || seen.has(id)) {
      return { ok: false, code: 'DIAGNOSTIC_INVALID_REORDER', error: `假说重排包含无效或重复 ID：${String(id)}` }
    }
    seen.add(id)
    next.push({ ...byId.get(id), rank: next.length + 1 })
  }
  return {
    ok: true,
    state: {
      ...current,
      hypotheses: next,
    },
  }
}

export function toggleHypothesisExcluded(state, hypothesisId, excluded) {
  const current = normalizeDiagnosticState(state)
  let found = false
  const hypotheses = current.hypotheses.map(item => {
    if (item.id !== hypothesisId) return item
    found = true
    const nextExcluded = typeof excluded === 'boolean' ? excluded : !item.excluded
    return {
      ...item,
      excluded: nextExcluded,
      status: nextExcluded ? 'excluded' : (item.status === 'excluded' ? 'pending' : item.status),
    }
  })
  if (!found) {
    return { ok: false, code: 'DIAGNOSTIC_HYPOTHESIS_NOT_FOUND', error: `未找到假说：${String(hypothesisId)}` }
  }
  return {
    ok: true,
    state: {
      ...current,
      hypotheses,
    },
  }
}

export function recordSingleVariableProbe(state, input, nowIso = new Date().toISOString()) {
  const current = normalizeDiagnosticState(state)
  const tagCheck = validateDebugProbeTag(input?.tag)
  if (!tagCheck.ok) return tagCheck

  const variable = typeof input?.variable === 'string' ? input.variable.trim() : ''
  const observation = typeof input?.observation === 'string' ? input.observation.trim() : ''
  if (!variable) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_PROBE', error: '必须说明本次探针只改变的单一变量。' }
  }
  if (!observation) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_PROBE', error: '必须记录探针实际观测结果。' }
  }
  const verdict = DIAGNOSTIC_PROBE_VERDICTS.includes(input?.verdict) ? input.verdict : 'inconclusive'
  const hypothesisId = typeof input?.hypothesisId === 'string' && input.hypothesisId.trim()
    ? input.hypothesisId.trim()
    : null

  const entry = {
    id: typeof input?.id === 'string' && input.id.trim()
      ? input.id.trim()
      : `probe-${current.probes.length + 1}`,
    tag: tagCheck.tag,
    hypothesisId,
    variable,
    observation,
    verdict,
    recordedAt: nowIso,
  }

  // Sync linked hypothesis status when a probe clearly falsifies or supports it
  const hypotheses = hypothesisId
    ? current.hypotheses.map(h => {
      if (h.id !== hypothesisId || h.excluded) return h
      if (verdict === 'falsified') return { ...h, status: 'falsified' }
      if (verdict === 'supported') return { ...h, status: 'confirmed' }
      return { ...h, status: 'testing' }
    })
    : current.hypotheses

  return {
    ok: true,
    entry,
    state: {
      ...current,
      hypotheses,
      probes: [...current.probes, entry],
    },
  }
}

export function recordRegressionVerification(state, input, nowIso = new Date().toISOString()) {
  const current = normalizeDiagnosticState(state)
  const command = typeof input?.command === 'string' ? input.command.trim() : ''
  const output = typeof input?.output === 'string' ? input.output.trim() : ''
  const summary = typeof input?.summary === 'string' ? input.summary.trim() : ''
  const exitCode = typeof input?.exitCode === 'number' && Number.isFinite(input.exitCode)
    ? Math.trunc(input.exitCode)
    : Number.parseInt(String(input?.exitCode ?? ''), 10)

  if (!command) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_REGRESSION', error: '回归校验命令不能为空。' }
  }
  if (!Number.isFinite(exitCode)) {
    return { ok: false, code: 'DIAGNOSTIC_INVALID_REGRESSION', error: '请填写回归校验命令的退出码（0 表示红变绿通过）。' }
  }
  const status = exitCode === 0 ? 'passed' : 'failed'
  return {
    ok: true,
    state: {
      ...current,
      regressionFix: {
        command,
        exitCode,
        status,
        output,
        summary,
        recordedAt: nowIso,
      },
    },
  }
}

export function recordMissingSeamFinding(state, input, nowIso = new Date().toISOString()) {
  const current = normalizeDiagnosticState(state)
  const summary = typeof input?.summary === 'string' ? input.summary.trim() : ''
  const targetPath = typeof input?.targetPath === 'string' ? input.targetPath.trim() : ''
  if (!summary) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_INVALID_SEAM_FINDING',
      error: '请写明缺失验证接缝的具体位置和耦合原因，再留档「接缝缺失架构发现」。',
    }
  }
  return {
    ok: true,
    state: {
      ...current,
      missingSeamFinding: {
        recorded: true,
        summary,
        targetPath,
        recordedAt: nowIso,
      },
    },
  }
}

export function toggleCleanupItem(state, itemId, checked) {
  const current = normalizeDiagnosticState(state)
  let found = false
  const cleanupChecklist = current.cleanupChecklist.map(item => {
    if (item.id !== itemId) return item
    found = true
    return {
      ...item,
      checked: typeof checked === 'boolean' ? checked : !item.checked,
    }
  })
  if (!found) {
    return { ok: false, code: 'DIAGNOSTIC_CLEANUP_ITEM_NOT_FOUND', error: `未找到清理检查项：${String(itemId)}` }
  }
  return {
    ok: true,
    state: {
      ...current,
      cleanupChecklist,
    },
  }
}

export function canCompleteDiagnosticLoop(state) {
  const current = normalizeDiagnosticState(state)
  if (!hasRecordedRedRepro(current)) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_PHASE1_RED_GATE',
      error: '尚未录得至少 1 条实跑变红复现记录，不能直接结案故障诊断环。',
      missingItems: [],
    }
  }
  if (!isPhase5Satisfied(current)) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_PHASE5_VERIFICATION_REQUIRED',
      error: '尚未完成红变绿回归校验或「接缝缺失架构发现」留档，不能结案故障诊断环。',
      missingItems: [],
    }
  }
  const missingItems = current.cleanupChecklist
    .filter(item => item.required && !item.checked)
    .map(item => item.id)
  if (missingItems.length > 0) {
    return {
      ok: false,
      code: 'DIAGNOSTIC_CLEANUP_INCOMPLETE',
      error: `Phase 6 清理单还有 ${missingItems.length} 项必勾项未完成，请先清理探针和临时文件后再结案。`,
      missingItems,
    }
  }
  return { ok: true, missingItems: [] }
}

export function redactDiagnosticState(state, options = {}) {
  const normalized = normalizeDiagnosticState(state)
  const payloadToRedact = {
    redRepros: normalized.redRepros,
    minimization: normalized.minimization,
    hypotheses: normalized.hypotheses,
    probes: normalized.probes,
    regressionFix: normalized.regressionFix,
    missingSeamFinding: normalized.missingSeamFinding,
    cleanupChecklist: normalized.cleanupChecklist,
  }
  const { value, redactedCount, matches } = redactSensitiveValue(payloadToRedact, options)
  return {
    state: {
      ...normalized,
      ...value,
      redactionCount: normalized.redactionCount + redactedCount,
    },
    redactedCount,
    matches,
  }
}

export function renderDiagnosticMarkdownBody(state) {
  const current = normalizeDiagnosticState(state)
  const phaseMeta = DIAGNOSTIC_PHASES.find(p => p.phase === current.phase) ?? DIAGNOSTIC_PHASES[0]
  const lines = [
    `## 当前阶段：Phase ${phaseMeta.phase} · ${phaseMeta.label}`,
    '',
    '### Phase 1 · 脱敏与复现变红',
  ]
  if (current.redRepros.length === 0) {
    lines.push('- 尚未录得实跑变红复现命令（Phase 1 硬门禁阻断进入 Phase 2/3）。')
  } else {
    for (const repro of current.redRepros) {
      const kindLabel = DIAGNOSTIC_REPRO_KIND_LABELS[repro.kind] ?? repro.kind
      lines.push(`- [${kindLabel}] \`${repro.command}\` (exit=${repro.exitCode})`)
      lines.push(`  - 失败输出：${repro.output.replace(/\s+/g, ' ').slice(0, 240)}`)
    }
  }

  lines.push('', '### Phase 2 · 最小化')
  if (current.minimization.command || current.minimization.notes) {
    if (current.minimization.command) lines.push(`- 最小复现命令：\`${current.minimization.command}\``)
    if (current.minimization.inputSummary) lines.push(`- 最小输入：${current.minimization.inputSummary}`)
    if (current.minimization.notes) lines.push(`- 收缩说明：${current.minimization.notes}`)
  } else {
    lines.push('- 待收敛最小复现环。')
  }

  lines.push('', '### Phase 3 · 排序可证伪假说')
  if (current.hypotheses.length === 0) {
    lines.push('- 待列出 3–5 条可证伪假说。')
  } else {
    for (const hyp of current.hypotheses) {
      const marker = hyp.excluded ? '（已排除）' : `[${hyp.status}]`
      lines.push(`${hyp.rank}. ${marker} ${hyp.statement}${hyp.falsificationTest ? ` — 证伪实验：${hyp.falsificationTest}` : ''}`)
    }
  }

  lines.push('', '### Phase 4 · 单变量 `[DEBUG-<tag>]` 探针')
  if (current.probes.length === 0) {
    lines.push('- 待记录单变量插桩探针。')
  } else {
    for (const probe of current.probes) {
      lines.push(`- \`${probe.tag}\` (${probe.verdict})：单变量 \`${probe.variable}\` → ${probe.observation}`)
    }
  }

  lines.push('', '### Phase 5 · 回归修复与验证接缝')
  if (current.regressionFix.status === 'passed') {
    lines.push(`- 红变绿回归通过：\`${current.regressionFix.command}\` (exit=0)${current.regressionFix.summary ? ` — ${current.regressionFix.summary}` : ''}`)
  }
  if (current.missingSeamFinding.recorded) {
    lines.push(`- 接缝缺失架构发现：${current.missingSeamFinding.summary}${current.missingSeamFinding.targetPath ? `（位置：\`${current.missingSeamFinding.targetPath}\`）` : ''}`)
    lines.push('- 建议后续运行 `/improve-codebase-architecture` 补齐验证接缝。')
  }
  if (current.regressionFix.status !== 'passed' && !current.missingSeamFinding.recorded) {
    lines.push('- 待完成红变绿回归检验或留档「接缝缺失架构发现」。')
  }

  lines.push('', '### Phase 6 · 清理收尾必勾清单')
  for (const item of current.cleanupChecklist) {
    lines.push(`- [${item.checked ? 'x' : ' '}] ${item.label}`)
  }

  return `${lines.join('\n')}\n`
}
