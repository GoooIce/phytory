/**
 * Phytory Skills `/triage` inbox contract, dual-domain 3-category classifier,
 * out-of-scope concept memory formatter, structured Triage Notes, and exit transition helpers.
 *
 * Strictly stays inside the 5-state triage domain (`needs-triage`, `needs-info`,
 * `ready-for-agent`, `ready-for-human`, `wontfix`) and never touches append-only ledgers (ADR-0002).
 */
import {
  parseMarkdownFrontmatter,
  serializeMarkdownFrontmatter,
} from './frontmatter.mjs'
import { slugifyWorkItemTitle } from './phytory-work-contract.mjs'

export const PHYTORY_TRIAGE_API_BASE = '/thoughtdag/api/phytory-triage'

export const TRIAGE_CATEGORIES = Object.freeze([
  'bug',
  'enhancement',
  'research-lead',
])

export const TRIAGE_STEPS = Object.freeze([
  'collect-dedup',
  'classify',
  'verify',
  'refine',
  'finalize',
])

export const TRIAGE_WONTFIX_REASONS = Object.freeze([
  'out-of-scope',
  'already-implemented',
  'duplicate',
  'cannot-reproduce',
])

export const TRIAGE_EXIT_TARGETS = Object.freeze([
  'implement',
  'diagnosing-bugs',
  'wayfinder',
  'grill-with-docs',
])

const CATEGORY_SET = new Set(TRIAGE_CATEGORIES)
const WONTFIX_REASON_SET = new Set(TRIAGE_WONTFIX_REASONS)
const EXIT_TARGET_SET = new Set(TRIAGE_EXIT_TARGETS)

const CATEGORY_LABELS_ZH = Object.freeze({
  bug: '故障异常（bug）',
  enhancement: '功能增强（enhancement）',
  'research-lead': '科研线索（research-lead）',
})

const BUG_SIGNALS_RE = /报错|崩溃|异常|失败|回归|死循环|漂移|卡死|故障|缺陷|修复|\bbug\b|\berror\b|\bcrash\b|\bexception\b|\bfail(?:ed|ure)?\b|\btypeerror\b|\bnan\b|\bregression\b|\bdrift\b/gi
const RESEARCH_SIGNALS_RE = /审稿|合作者|假说|对照实验|敏感性分析|批次效应|论文|文献|显著性|统计学|实验设计|样本|变量|科研|研究|\breviewer\b|\bhypothesis\b|\bexperiment\b|\bcohort\b|\bliterature\b|\bmanuscript\b|\bresearch\b|\bbatch\s+effect\b/gi
const ENHANCEMENT_SIGNALS_RE = /新增|增强|支持|重构|快捷键|筛选|工具栏|导出|界面|面板|配置|性能|体验|\benhancement\b|\bfeature\b|\brefactor\b|\bsupport\b|\bshortcut\b|\btoolbar\b|\bfilter\b/gi
const REPRO_OR_DETAIL_SIGNALS_RE = /复现|步骤|命令|输入|预期|实际|报错信息|日志|验收|范围|文件|路径|测试|对照|\brepro\b|\bsteps?\b|\bcommand\b|--[a-z0-9-]+|\.[a-z]{2,4}\b/i
const VAGUE_INFO_SIGNALS_RE = /好像|偶尔|不清楚|待确认|没有日志|忘了|不太确定|问一下|缺信息|\bmaybe\b|\bsometimes\b|\bunclear\b|\bno\s+log\b/i
const LARGE_SCOPE_SIGNALS_RE = /体系|架构|跨多会话|大课题|多路线|重构整套|全面改造|开放问题|迷雾|不确定方向|\barchitecture\b|\bmulti-session\b|\broadmap\b|\bopen-ended\b/i

export function phytoryTriageBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  return `${base}/api/phytory-triage`
}

export function isTriageCategory(value) {
  return typeof value === 'string' && CATEGORY_SET.has(value)
}

export function isTriageWontfixReason(value) {
  return typeof value === 'string' && WONTFIX_REASON_SET.has(value)
}

export function isTriageExitTarget(value) {
  return typeof value === 'string' && EXIT_TARGET_SET.has(value)
}

function countMatches(text, regex) {
  const matches = text.match(regex)
  return matches ? matches.length : 0
}

/**
 * Check whether a triage item already carries a structured Brief.
 * Used to give a non-blocking prompt when a user manually overrides state without a Brief.
 */
export function hasStructuredTriageBrief(item) {
  if (!item || typeof item !== 'object') return false
  if (item.triageMeta?.briefComplete === true) return true
  const body = typeof item.body === 'string' ? item.body : ''
  return /^##\s+(?:Brief|分诊简报)\b/im.test(body)
}

/**
 * Dual-domain 3-category classifier and 5-state recommendation engine.
 * Combines text signals, optional domain-pack `extraMatchers`, and 4-source dedup hits.
 */
export function classifyTriageLead({
  title = '',
  body = '',
  dedupHits = null,
  extraMatchers = [],
} = {}) {
  const combined = `${String(title ?? '')}\n${String(body ?? '')}`.trim()
  const scores = {
    bug: countMatches(combined, BUG_SIGNALS_RE) * 2,
    'research-lead': countMatches(combined, RESEARCH_SIGNALS_RE) * 2,
    enhancement: countMatches(combined, ENHANCEMENT_SIGNALS_RE) * 1.5,
  }

  for (const matcher of Array.isArray(extraMatchers) ? extraMatchers : []) {
    if (!matcher || !isTriageCategory(matcher.category)) continue
    const patterns = Array.isArray(matcher.keywords) ? matcher.keywords : []
    for (const kw of patterns) {
      if (typeof kw === 'string' && kw.trim() && combined.toLowerCase().includes(kw.trim().toLowerCase())) {
        scores[matcher.category] += 2
      }
    }
  }

  let category = 'enhancement'
  if (scores.bug > 0 && scores.bug >= scores['research-lead'] && scores.bug >= scores.enhancement) {
    category = 'bug'
  } else if (scores['research-lead'] > 0 && scores['research-lead'] >= scores.enhancement) {
    category = 'research-lead'
  } else if (scores.enhancement > 0) {
    category = 'enhancement'
  }

  const hits = dedupHits && typeof dedupHits === 'object' ? dedupHits : {}
  const outOfScopeMemory = Array.isArray(hits.outOfScopeMemory) ? hits.outOfScopeMemory : []
  const outOfScopeDecisions = Array.isArray(hits.outOfScopeDecisions) ? hits.outOfScopeDecisions : []
  const workItems = Array.isArray(hits.workItems) ? hits.workItems : []
  const codebase = Array.isArray(hits.codebase) ? hits.codebase : []

  const strongOosMemory = outOfScopeMemory.find(hit => (hit?.score ?? 0) >= 0.45)
  if (strongOosMemory) {
    return {
      category,
      recommendedState: 'wontfix',
      recommendedWontfixReason: 'out-of-scope',
      recommendedExitTarget: null,
      suggestedConceptSlug: strongOosMemory.slug || slugifyWorkItemTitle(title, 'concept'),
      existingRef: strongOosMemory.relativePath || null,
      rationale: `命中既有排除记忆「${strongOosMemory.title || strongOosMemory.slug}」（${strongOosMemory.relativePath}），建议直接按超出范围关闭并追加过往诉求。`,
    }
  }

  const strongOosDecision = outOfScopeDecisions.find(hit => (hit?.score ?? 0) >= 0.45)
  if (strongOosDecision) {
    return {
      category,
      recommendedState: 'wontfix',
      recommendedWontfixReason: 'out-of-scope',
      recommendedExitTarget: null,
      suggestedConceptSlug: slugifyWorkItemTitle(strongOosDecision.title || title, 'concept'),
      existingRef: strongOosDecision.relativePath || null,
      rationale: `命中已裁定为 out_of_scope 的决策票「${strongOosDecision.title || strongOosDecision.id}」，建议直接拒绝并在需要时记入排除记忆。`,
    }
  }

  const doneWorkHit = workItems.find(
    hit => (hit?.score ?? 0) >= 0.55 && (hit.state === 'done' || hit.state === 'resolved' || hit.state === 'completed'),
  )
  const strongCodeHit = codebase.find(hit => (hit?.score ?? 0) >= 0.7)
  if (doneWorkHit || (strongCodeHit && category !== 'bug')) {
    const ref = strongCodeHit?.relativePath || doneWorkHit?.relativePath || null
    return {
      category,
      recommendedState: 'wontfix',
      recommendedWontfixReason: 'already-implemented',
      recommendedExitTarget: null,
      suggestedConceptSlug: null,
      existingRef: ref,
      rationale: `仓内已有现存实现或已结案条目覆盖该诉求（${ref ?? '请核对查重列表'}），建议以「已实现/已有覆盖」关闭，不写入排除记忆。`,
    }
  }

  const activeDupHit = workItems.find(
    hit => (hit?.score ?? 0) >= 0.65 && hit.state !== 'wontfix' && hit.state !== 'cancelled',
  )
  if (activeDupHit) {
    return {
      category,
      recommendedState: 'needs-info',
      recommendedWontfixReason: 'duplicate',
      recommendedExitTarget: null,
      suggestedConceptSlug: null,
      existingRef: activeDupHit.relativePath || null,
      rationale: `发现高度相近的活跃工作项「${activeDupHit.title || activeDupHit.id}」（${activeDupHit.relativePath}），建议先核对差异再决定合并还是独立推进。`,
    }
  }

  const hasDetail = REPRO_OR_DETAIL_SIGNALS_RE.test(combined) || String(body ?? '').trim().length >= 36
  const isVague = VAGUE_INFO_SIGNALS_RE.test(combined) || !hasDetail
  if (isVague) {
    return {
      category,
      recommendedState: 'needs-info',
      recommendedWontfixReason: null,
      recommendedExitTarget: null,
      suggestedConceptSlug: null,
      existingRef: null,
      rationale: `归类为${CATEGORY_LABELS_ZH[category]}，但目前缺少复现条件、数据口径或背景边界，建议标为 needs-info 并记录 Triage Notes 或派生发现问卷。`,
    }
  }

  const isLargeScope = LARGE_SCOPE_SIGNALS_RE.test(combined)
  if (category === 'research-lead') {
    return {
      category,
      recommendedState: 'ready-for-human',
      recommendedWontfixReason: null,
      recommendedExitTarget: isLargeScope ? 'wayfinder' : 'grill-with-docs',
      suggestedConceptSlug: null,
      existingRef: null,
      rationale: isLargeScope
        ? '归类为科研线索且涉及较大探索范围，建议标为 ready-for-human 并显式升格为探索地图（/wayfinder）。'
        : '归类为科研线索，需要研究者确认实验或分析口径，建议标为 ready-for-human 后进入 /grill-with-docs 或直接推进。',
    }
  }

  if (category === 'bug') {
    return {
      category,
      recommendedState: 'ready-for-agent',
      recommendedWontfixReason: null,
      recommendedExitTarget: 'diagnosing-bugs',
      suggestedConceptSlug: null,
      existingRef: null,
      rationale: '归类为故障异常且已提供定位线索，建议标为 ready-for-agent，可一键转为故障诊断环（/diagnosing-bugs）或直达 /implement。',
    }
  }

  return {
    category,
    recommendedState: isLargeScope ? 'ready-for-human' : 'ready-for-agent',
    recommendedWontfixReason: null,
    recommendedExitTarget: isLargeScope ? 'wayfinder' : 'implement',
    suggestedConceptSlug: null,
    existingRef: null,
    rationale: isLargeScope
      ? '归类为功能增强且范围较大，建议标为 ready-for-human 后显式升格为探索地图或进入 /grill-with-docs。'
      : '归类为清晰单点增强，建议标为 ready-for-agent 并直接交给 /implement，无需硬套空壳规格。',
  }
}

/**
 * Out-of-scope memory write guard (Ticket #38 AC #3):
 * - Write/append `.phytory/out-of-scope/<concept-slug>.md` ONLY when an `enhancement`
 *   or `research-lead` is rejected and closed as `wontfix` for `out-of-scope`.
 * - NEVER write out-of-scope memory when closed as `already-implemented`.
 */
export function shouldWriteOutOfScopeMemory({ category, state, wontfixReason }) {
  if (state !== 'wontfix') return false
  if (wontfixReason !== 'out-of-scope') return false
  return category === 'enhancement' || category === 'research-lead'
}

/**
 * Create or append a concept-aggregated `.phytory/out-of-scope/<concept-slug>.md` document
 * while preserving existing `## Prior requests` history and `related_triage_ids`.
 */
export function buildOutOfScopeConceptMarkdown({
  existingContent = null,
  conceptSlug,
  conceptTitle,
  category = 'enhancement',
  rationale = '',
  request = {},
}) {
  const cleanSlug = slugifyWorkItemTitle(conceptSlug || conceptTitle || 'concept', 'concept')
  const nowIso = request.recordedAt || new Date().toISOString()
  const dateTag = String(nowIso).slice(0, 10)
  const triageId = typeof request.triageId === 'string' && request.triageId.trim() ? request.triageId.trim() : null
  const reqTitle = typeof request.title === 'string' && request.title.trim() ? request.title.trim() : (conceptTitle || cleanSlug)
  const reqPath = typeof request.relativePath === 'string' && request.relativePath.trim() ? request.relativePath.trim() : ''
  const reqSummary = typeof request.summary === 'string' && request.summary.trim() ? request.summary.trim() : ''
  const cleanRationale = typeof rationale === 'string' && rationale.trim()
    ? rationale.trim()
    : '经接诊评估，该方向不符合当前工作区边界，暂不纳入范围。'

  const priorLineParts = [
    `- ${dateTag}`,
    triageId ? `\`${triageId}\`` : null,
    reqTitle,
    reqPath ? `（\`${reqPath}\`）` : null,
    reqSummary ? `：${reqSummary}` : null,
  ].filter(Boolean)
  const priorEntry = priorLineParts.join(' ')

  if (typeof existingContent === 'string' && existingContent.trim()) {
    const parsed = parseMarkdownFrontmatter(existingContent)
    const prevFm = parsed.ok ? structuredClone(parsed.frontmatter) : {}
    const prevIds = Array.isArray(prevFm.related_triage_ids)
      ? prevFm.related_triage_ids.filter(id => typeof id === 'string' && id.trim())
      : []
    if (triageId && !prevIds.includes(triageId)) {
      prevIds.push(triageId)
    }
    const prevCategories = Array.isArray(prevFm.categories)
      ? prevFm.categories.filter(c => typeof c === 'string' && c.trim())
      : (typeof prevFm.category === 'string' && prevFm.category.trim() ? [prevFm.category.trim()] : [])
    if (isTriageCategory(category) && !prevCategories.includes(category)) {
      prevCategories.push(category)
    }

    const nextFm = {
      ...prevFm,
      title: typeof prevFm.title === 'string' && prevFm.title.trim() ? prevFm.title.trim() : (conceptTitle || cleanSlug),
      concept_slug: cleanSlug,
      category: prevFm.category || category,
      categories: prevCategories,
      status: 'active',
      updated_at: nowIso,
      related_triage_ids: prevIds,
    }

    let body = parsed.ok ? parsed.body.trimEnd() : existingContent.trimEnd()
    if (cleanRationale && !body.includes(cleanRationale)) {
      const rationaleNote = `- ${dateTag} 补充理由：${cleanRationale}`
      if (/^##\s+Prior requests\b/m.test(body)) {
        body = body.replace(/^##\s+Prior requests\b/m, `${rationaleNote}\n\n## Prior requests`)
      } else {
        body = `${body}\n\n${rationaleNote}`
      }
    }
    if (/^##\s+Prior requests\b/m.test(body)) {
      if (!triageId || !body.includes(`\`${triageId}\``)) {
        body = `${body}\n${priorEntry}`
      }
    } else {
      body = `${body}\n\n## Prior requests\n\n${priorEntry}`
    }

    return serializeMarkdownFrontmatter(nextFm, `${body.trimEnd()}\n`)
  }

  const title = typeof conceptTitle === 'string' && conceptTitle.trim() ? conceptTitle.trim() : cleanSlug
  const frontmatter = {
    title,
    concept_slug: cleanSlug,
    category: isTriageCategory(category) ? category : 'enhancement',
    categories: [isTriageCategory(category) ? category : 'enhancement'],
    status: 'active',
    created_at: nowIso,
    updated_at: nowIso,
    related_triage_ids: triageId ? [triageId] : [],
  }

  const body = [
    `# ${title}`,
    '',
    '## Rationale',
    '',
    cleanRationale,
    '',
    '## Prior requests',
    '',
    priorEntry,
    '',
  ].join('\n')

  return serializeMarkdownFrontmatter(frontmatter, body)
}

export function buildStructuredTriageBriefMarkdown({
  category,
  state,
  background = '',
  verification = '',
  nextStep = '',
  existingRef = null,
  outOfScopeRef = null,
} = {}) {
  const lines = [
    '## Brief',
    '',
    `- **分类**：${CATEGORY_LABELS_ZH[category] ?? String(category ?? '未指定')}`,
    `- **分诊状态**：\`${String(state ?? 'needs-triage')}\``,
  ]
  if (background && background.trim()) {
    lines.push(`- **背景与范围**：${background.trim()}`)
  }
  if (verification && verification.trim()) {
    lines.push(`- **复现与核验**：${verification.trim()}`)
  }
  if (nextStep && nextStep.trim()) {
    lines.push(`- **建议去向**：${nextStep.trim()}`)
  }
  if (existingRef && String(existingRef).trim()) {
    lines.push(`- **现存关联位置**：\`${String(existingRef).trim()}\``)
  }
  if (outOfScopeRef && String(outOfScopeRef).trim()) {
    lines.push(`- **排除记忆位置**：\`${String(outOfScopeRef).trim()}\``)
  }
  return lines.join('\n')
}

function normalizeBulletList(items) {
  if (!Array.isArray(items)) return []
  return items
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
}

/**
 * Append or replace the structured `## Triage Notes` section for `needs-info` triage items.
 */
export function appendTriageNotesMarkdown(existingBody = '', {
  confirmedFacts = [],
  openQuestions = [],
  recordedAt = new Date().toISOString(),
} = {}) {
  const facts = normalizeBulletList(confirmedFacts)
  const questions = normalizeBulletList(openQuestions)
  const dateTag = String(recordedAt).slice(0, 10)
  const sectionLines = [
    '## Triage Notes',
    '',
    `> 更新日期：${dateTag}`,
    '',
    '### 已确认事实',
    ...(facts.length > 0 ? facts.map(fact => `- ${fact}`) : ['- 暂无已确认事实，待补充。']),
    '',
    '### 待补充问题',
    ...(questions.length > 0 ? questions.map(q => `- ${q}`) : ['- 请补充复现步骤、目标范围或期望口径。']),
  ]
  const sectionText = sectionLines.join('\n')
  const base = String(existingBody ?? '').trimEnd()
  const existingRe = /^##\s+Triage Notes\b[\s\S]*?(?=^##\s+|\Z)/m
  if (/^##\s+Triage Notes\b/m.test(base)) {
    // Replace existing Triage Notes section cleanly up to the next H2 or EOF
    const lines = base.split('\n')
    const startIdx = lines.findIndex(line => /^##\s+Triage Notes\b/.test(line))
    let endIdx = lines.length
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (/^##\s+/.test(lines[i])) {
        endIdx = i
        break
      }
    }
    const before = lines.slice(0, startIdx).join('\n').trimEnd()
    const after = lines.slice(endIdx).join('\n').trimStart()
    return [before, sectionText, after].filter(Boolean).join('\n\n')
  }
  void existingRe
  return base ? `${base}\n\n${sectionText}` : sectionText
}

export function buildTriageClosureNoteMarkdown({
  reason,
  existingRef = null,
  outOfScopeRef = null,
  exitTarget = null,
  exitRef = null,
  summary = '',
  recordedAt = new Date().toISOString(),
} = {}) {
  const dateTag = String(recordedAt).slice(0, 10)
  const lines = ['## 结案说明', '', `- **记录日期**：${dateTag}`]
  if (reason === 'already-implemented') {
    lines.push('- **结案原因**：已实现或已有覆盖（不写入排除记忆）')
    if (existingRef) lines.push(`- **现存实现位置**：\`${existingRef}\``)
  } else if (reason === 'out-of-scope') {
    lines.push('- **结案原因**：超出范围，不纳入当前计划')
    if (outOfScopeRef) lines.push(`- **排除记忆位置**：\`${outOfScopeRef}\``)
  } else if (exitTarget) {
    const targetLabels = {
      implement: '直达 /implement 执行',
      'diagnosing-bugs': '转为故障诊断环（/diagnosing-bugs）',
      wayfinder: '显式升格为探索地图（/wayfinder）',
      'grill-with-docs': '显式升格进入 /grill-with-docs',
    }
    lines.push(`- **出池去向**：${targetLabels[exitTarget] ?? exitTarget}`)
    if (exitRef) lines.push(`- **目标条目**：\`${exitRef}\``)
  } else if (reason) {
    lines.push(`- **结案原因**：${reason}`)
  }
  if (summary && summary.trim()) {
    lines.push(`- **说明**：${summary.trim()}`)
  }
  return lines.join('\n')
}

export function buildDiscoveryQuestionnaireMarkdown({
  triageItem,
  slug,
  title,
  recipient,
  goal,
  confirmedFacts = [],
  openQuestions = [],
  createdAt = new Date().toISOString(),
} = {}) {
  const cleanTitle = typeof title === 'string' && title.trim()
    ? title.trim()
    : `发现问卷：${triageItem?.title || '接诊信息征询'}`
  const cleanSlug = typeof slug === 'string' && slug.trim() ? slug.trim().toLowerCase() : ''
  const cleanRecipient = typeof recipient === 'string' && recipient.trim()
    ? recipient.trim()
    : '外部合作者 / 领域专家'
  const cleanGoal = typeof goal === 'string' && goal.trim()
    ? goal.trim()
    : (triageItem?.title ? `核实接诊单「${triageItem.title}」的待确认信息` : '核实接诊待确认信息')
  const facts = normalizeBulletList(confirmedFacts)
  const questions = normalizeBulletList(openQuestions)
  const effectiveQuestions = questions.length > 0
    ? questions
    : ['请补充触发条件、样本范围或期望验收口径。']
  const structuredQuestions = effectiveQuestions.map((prompt, idx) => ({
    id: `q${idx + 1}`,
    prompt,
    required: true,
  }))
  const triageId = typeof triageItem?.id === 'string' ? triageItem.id.trim() : ''
  const frontmatter = {
    schema_version: 'phytory-questionnaire/1',
    ...(cleanSlug ? { slug: cleanSlug } : {}),
    title: cleanTitle,
    artifact_kind: 'discovery-questionnaire',
    status: 'drafted',
    recipient: cleanRecipient,
    goal: cleanGoal,
    interview_rounds: 1,
    ...(triageId
      ? {
          work_item_id: triageId,
          work_item_kind: 'triage',
          source_triage_id: triageId,
          work_item_ids: [triageId],
        }
      : {}),
    ...(triageItem?.relativePath ? { source_triage_path: triageItem.relativePath } : {}),
    ...(facts.length > 0 ? { context_summary: facts.join('；') } : {}),
    questions: structuredQuestions,
    created_at: createdAt,
    updated_at: createdAt,
  }
  const body = [
    `# ${cleanTitle}`,
    '',
    '本发现问卷由 `needs-info` 接诊单派生，用于向合作者或领域专家异步征询待明确信息。回收填答后请通过显式升格回填接诊单、决策票或工作区百科。',
    '',
    '## 已确认上下文',
    '',
    ...(facts.length > 0 ? facts.map(fact => `- ${fact}`) : ['- 请结合原接诊单上下文核对当前事实。']),
    '',
    '## 待回答问题',
    '',
    ...effectiveQuestions.map((q, idx) => `${idx + 1}. ${q}\n   - 答复：`),
    '',
  ].join('\n')

  return serializeMarkdownFrontmatter(frontmatter, body)
}
