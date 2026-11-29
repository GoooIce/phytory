/**
 * Architecture Deepening Audit (`/improve-codebase-architecture`, `/codebase-design`,
 * `/setup-ts-deep-modules`) protocol contract & validation helpers (Spec #33, Ticket #45).
 */

export const ARCH_AUDIT_API_BASE = '/thoughtdag/api/phytory/arch-audit'
export const ARCH_AUDIT_SCHEMA_VERSION = 'phytory-arch-audit/1'
export const ARCH_AUDIT_TOOL_NAME = 'run_architecture_deepening_audit'

export const CODEBASE_DESIGN_VOCABULARY = Object.freeze([
  'module',
  'interface',
  'depth',
  'seam',
  'adapter',
  'leverage',
  'locality',
])

const VOCAB_SET = new Set(CODEBASE_DESIGN_VOCABULARY)
const SEVERITY_SET = new Set(['high', 'medium', 'low'])
const DOMAIN_SET = new Set(['code', 'pipeline'])
const HOTSPOT_SOURCE_SET = new Set(['git-log', 'non-git-fallback'])
const STORAGE_TIER_SET = new Set(['runtime', 'archived'])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeDualOption(raw, fallbackLabel, fallbackInterface, fallbackSeam, fallbackTradeoff) {
  const obj = isPlainObject(raw) ? raw : {}
  return {
    label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : fallbackLabel,
    interfaceSummary: typeof obj.interfaceSummary === 'string' && obj.interfaceSummary.trim()
      ? obj.interfaceSummary.trim()
      : fallbackInterface,
    seamImpact: typeof obj.seamImpact === 'string' && obj.seamImpact.trim()
      ? obj.seamImpact.trim()
      : fallbackSeam,
    tradeoff: typeof obj.tradeoff === 'string' && obj.tradeoff.trim()
      ? obj.tradeoff.trim()
      : fallbackTradeoff,
  }
}

export function normalizeArchAuditCandidate(raw, index = 0) {
  const obj = isPlainObject(raw) ? raw : {}
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `cand-${index + 1}`
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : `候选项 #${index + 1}`
  const severity = typeof obj.severity === 'string' && SEVERITY_SET.has(obj.severity) ? obj.severity : 'medium'
  const domain = typeof obj.domain === 'string' && DOMAIN_SET.has(obj.domain) ? obj.domain : 'code'
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : ''
  const files = Array.isArray(obj.files)
    ? [...new Set(obj.files.filter((f) => typeof f === 'string' && f.trim()).map((f) => f.trim().replace(/\\/g, '/')))]
    : []
  const vocabularyTags = Array.isArray(obj.vocabularyTags)
    ? [...new Set(obj.vocabularyTags.filter((tag) => typeof tag === 'string' && VOCAB_SET.has(tag)))]
    : ['module', 'interface', 'depth']
  const safeTags = vocabularyTags.length > 0 ? vocabularyTags : ['module', 'depth']
  const dualRaw = isPlainObject(obj.dualOptions) ? obj.dualOptions : {}

  return {
    id,
    title,
    severity,
    domain,
    summary,
    files,
    vocabularyTags: safeTags,
    currentProblem: typeof obj.currentProblem === 'string' && obj.currentProblem.trim()
      ? obj.currentProblem.trim()
      : summary,
    deepeningProposal: typeof obj.deepeningProposal === 'string' && obj.deepeningProposal.trim()
      ? obj.deepeningProposal.trim()
      : '收敛浅层透传边界，向上层暴露窄而稳定的深模块接口并补齐验证接缝。',
    dualOptions: {
      optionA: normalizeDualOption(
        dualRaw.optionA,
        '方案 A：合并为单一深模块并建立清晰验证接缝',
        '对外仅暴露窄接口，将内部状态与解析细节完整封装在模块内。',
        '可在模块入口直接写黑盒行为测试，脱离内部实现细节。',
        '改动面略宽，但长期局部性（locality）与复用杠杆（leverage）更高。',
      ),
      optionB: normalizeDualOption(
        dualRaw.optionB,
        '方案 B：保留现有目录，先抽取只读适配器与边界校验',
        '通过薄适配器统一输入输出契约，逐步替换旧调用点。',
        '先稳定外部边界，再按需分期收缩内部实现。',
        '短期迁移成本更低，但仍需后续阶段完成内部收口。',
      ),
    },
    ...(typeof obj.status === 'string' && obj.status.trim() ? { status: obj.status.trim() } : {}),
  }
}

export function normalizeCanvasTopologySuggestion(raw, index = 0) {
  const obj = isPlainObject(raw) ? raw : {}
  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `topo-${index + 1}`,
    kind: typeof obj.kind === 'string' && obj.kind.trim() ? obj.kind.trim() : 'fragmented-cluster',
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : `画布整理建议 #${index + 1}`,
    suggestion: typeof obj.suggestion === 'string' && obj.suggestion.trim()
      ? obj.suggestion.trim()
      : '建议手动整理相关思维节点，系统不会自动修改画布坐标或布局。',
    nodeIds: Array.isArray(obj.nodeIds)
      ? obj.nodeIds.filter((id) => typeof id === 'string' && id.trim())
      : [],
    autoMutatesCanvas: false,
  }
}

/**
 * Evaluate the 3 required ADR conditions before proposing a new ADR on candidate rejection
 * (aligned with `/domain-modeling` and Ticket #45).
 */
export function evaluateAdrThreeConditions(input) {
  const obj = isPlainObject(input) ? input : {}
  const conditions = {
    hasRealAlternatives: obj.hasRealAlternatives === true,
    crossModuleLongTermConstraint: obj.crossModuleLongTermConstraint === true,
    worthRecordingRationale: obj.worthRecordingRationale === true,
  }
  const missingConditions = Object.entries(conditions)
    .filter(([, ok]) => !ok)
    .map(([key]) => key)
  return {
    qualified: missingConditions.length === 0,
    conditions,
    missingConditions,
  }
}

export function validateArchAuditReport(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: '架构审计报告必须是 JSON 对象' }
  }
  const reportId = typeof raw.reportId === 'string' ? raw.reportId.trim() : ''
  if (!reportId) {
    return { ok: false, error: '架构审计报告缺少 reportId' }
  }
  if (!Array.isArray(raw.candidates)) {
    return { ok: false, error: '架构审计报告缺少候选项数组（candidates）' }
  }
  const hotspotSource = typeof raw.hotspotSource === 'string' && HOTSPOT_SOURCE_SET.has(raw.hotspotSource)
    ? raw.hotspotSource
    : 'non-git-fallback'
  const storageTier = typeof raw.storageTier === 'string' && STORAGE_TIER_SET.has(raw.storageTier)
    ? raw.storageTier
    : 'runtime'
  const reportPath = typeof raw.reportPath === 'string' && raw.reportPath.trim()
    ? raw.reportPath.trim().replace(/\\/g, '/')
    : `.phytory/runtime/audits/${reportId}.html`

  const candidates = raw.candidates.map((cand, idx) => normalizeArchAuditCandidate(cand, idx))
  const canvasTopologySuggestions = Array.isArray(raw.canvasTopologySuggestions)
    ? raw.canvasTopologySuggestions.map((item, idx) => normalizeCanvasTopologySuggestion(item, idx))
    : []

  return {
    ok: true,
    report: {
      schema_version: ARCH_AUDIT_SCHEMA_VERSION,
      reportId,
      createdAt: typeof raw.createdAt === 'string' && raw.createdAt.trim()
        ? raw.createdAt.trim()
        : new Date().toISOString(),
      workspacePath: typeof raw.workspacePath === 'string' ? raw.workspacePath : '',
      hotspotSource,
      storageTier,
      reportPath,
      ...(typeof raw.archivedPath === 'string' && raw.archivedPath.trim() ? { archivedPath: raw.archivedPath.trim() } : {}),
      ...(typeof raw.mermaidDiagram === 'string' ? { mermaidDiagram: raw.mermaidDiagram } : {}),
      excludedSummary: isPlainObject(raw.excludedSummary)
        ? raw.excludedSummary
        : { runtimeExcluded: true, ignoredDirs: [], skippedLargeFiles: 0, scannedFiles: 0 },
      candidates,
      canvasTopologySuggestions,
    },
  }
}
