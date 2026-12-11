/**
 * Host facade, HTTP routes, and `dsh` tool for the six-phase Diagnostic Loop (`/diagnosing-bugs`)
 * (Spec #33, Ticket #43, ADR-0002 / ADR-0003 / ADR-0004).
 *
 * Enforces:
 * - Single truth file under `.phytory/work/diagnostics/01-<slug>.md` (never auto-splits into 6 child nodes)
 * - Phase 1 hard gate: blocks Phase 2/3+ until >= 1 real failing red repro command + output is recorded
 * - Phase 3: 3-5 falsifiable hypotheses with reorder & exclusion
 * - Phase 4: `[DEBUG-<tag>]` single-variable probe validation
 * - Phase 5: red-to-green verification OR explicit missing-seam architecture finding
 * - Phase 6: mandatory cleanup checklist gate before marking `done`
 * - Deterministic sensitive-data redaction before writing to disk and before returning responses
 * - Must never write to `/api/human-records` or `/api/human-decisions` (ADR-0002)
 */
import {
  canAdvanceDiagnosticPhase,
  canCompleteDiagnosticLoop,
  createInitialDiagnosticState,
  hasRecordedRedRepro,
  normalizeDiagnosticState,
  recordMissingSeamFinding,
  recordRedRepro,
  recordRegressionVerification,
  recordSingleVariableProbe,
  redactDiagnosticState,
  renderDiagnosticMarkdownBody,
  reorderHypotheses,
  reorderHypothesesByIds,
  setHypotheses,
  toggleCleanupItem,
  toggleHypothesisExcluded,
  updateMinimization,
} from '../../packages/workbench-protocols/src/phytory-diagnostics-contract.mjs'
import { redactSensitiveText } from '../../packages/workbench-protocols/src/redaction.mjs'
import { HostRouteError, hostJsonResponse, safeService, sendJson as send } from './host-utils.mjs'
import { createWorkItem, scanPhytoryTruth, updateWorkItem } from './phytory-store.mjs'
import { getOrCreatePhytoryWorkspaceHub } from './phytory-workspace-hub.mjs'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function throwGateError(status, message, code, details) {
  const err = new HostRouteError(status, message)
  if (code) err.code = code
  if (details) err.details = details
  throw err
}

function mergeRedactionSummaries(list) {
  const counts = new Map()
  for (const entry of list) {
    if (!entry || !Array.isArray(entry.matches)) continue
    for (const m of entry.matches) {
      counts.set(m.category, (counts.get(m.category) ?? 0) + m.count)
    }
  }
  const matches = [...counts.entries()].map(([category, count]) => ({ category, count }))
  const redactedCount = matches.reduce((sum, entry) => sum + entry.count, 0)
  return { redactedCount, matches }
}

/**
 * Create a single Diagnostic Loop truth file in `.phytory/work/diagnostics/01-<slug>.md`.
 */
export async function createDiagnosticLoop(workspaceRoot, input = {}) {
  if (!isPlainObject(input)) {
    throwGateError(400, '诊断环创建参数必须是 JSON 对象', 'DIAGNOSTIC_INVALID_INPUT')
  }
  const rawTitle = typeof input.title === 'string' ? input.title.trim() : ''
  if (!rawTitle) {
    throwGateError(400, '故障诊断环标题不能为空', 'DIAGNOSTIC_INVALID_INPUT')
  }
  const rawSymptom = typeof input.symptom === 'string' ? input.symptom.trim() : ''
  const rawBody = typeof input.body === 'string' ? input.body.trim() : ''
  const sourceTriageId = typeof input.sourceTriageId === 'string' && input.sourceTriageId.trim()
    ? input.sourceTriageId.trim()
    : null

  const titleRes = redactSensitiveText(rawTitle, { workspacePath: workspaceRoot })
  const symptomRes = redactSensitiveText(rawSymptom, { workspacePath: workspaceRoot })
  const bodyRes = redactSensitiveText(rawBody, { workspacePath: workspaceRoot })

  const initialState = createInitialDiagnosticState()
  const diagRes = redactDiagnosticState(initialState, { workspacePath: workspaceRoot })
  const redaction = mergeRedactionSummaries([titleRes, symptomRes, bodyRes, diagRes])

  const stateWithCount = {
    ...diagRes.state,
    redactionCount: redaction.redactedCount,
  }

  const headerLines = []
  if (sourceTriageId) {
    headerLines.push(`> 溯源接诊单：\`${sourceTriageId}\``, '')
  }
  if (symptomRes.text) {
    headerLines.push('## 故障现象（已脱敏）', '', symptomRes.text, '')
  }
  if (bodyRes.text) {
    headerLines.push(bodyRes.text, '')
  }
  const fullBody = `${headerLines.join('\n')}${renderDiagnosticMarkdownBody(stateWithCount)}`

  const item = await createWorkItem(workspaceRoot, {
    kind: 'diagnostic',
    title: titleRes.text,
    ...(typeof input.slug === 'string' && input.slug.trim() ? { slug: input.slug.trim() } : {}),
    state: 'open',
    redReproRecorded: false,
    diagnostic: stateWithCount,
    body: fullBody,
  })

  return { item, redaction }
}

/**
 * Apply a structured 6-phase Diagnostic Loop action atomically with hard gates & redaction.
 */
export async function applyDiagnosticAction(workspaceRoot, workItemId, payload = {}) {
  if (!isPlainObject(payload)) {
    throwGateError(400, '诊断环操作载荷必须是 JSON 对象', 'DIAGNOSTIC_INVALID_INPUT')
  }
  const action = typeof payload.action === 'string' ? payload.action.trim() : ''
  if (!action) {
    throwGateError(400, '缺少诊断环操作类型 action', 'DIAGNOSTIC_INVALID_INPUT')
  }

  const truth = await scanPhytoryTruth(workspaceRoot)
  const existing = truth.workItems.find(item => item.id === workItemId)
  if (!existing) {
    throwGateError(404, `未找到故障诊断环：${workItemId}`, 'DIAGNOSTIC_NOT_FOUND')
  }
  if (existing.kind !== 'diagnostic') {
    throwGateError(400, `工作项 ${workItemId} 不是故障诊断环（当前类型：${existing.kind}）`, 'DIAGNOSTIC_WRONG_KIND')
  }

  const current = normalizeDiagnosticState(existing.diagnostic)
  let nextState = current
  let nextWorkState = existing.state

  switch (action) {
    case 'record-red-repro': {
      const res = recordRedRepro(current, {
        id: payload.id,
        kind: payload.kind,
        command: payload.command,
        exitCode: payload.exitCode,
        output: payload.output,
      })
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = res.state
      if (payload.advanceToPhase2 && nextState.phase < 2) {
        nextState = { ...nextState, phase: 2 }
      }
      if (nextWorkState === 'open') {
        nextWorkState = 'in_progress'
      }
      break
    }

    case 'advance-phase': {
      const targetPhase = Number(payload.targetPhase)
      if (!Number.isInteger(targetPhase) || targetPhase < 1 || targetPhase > 6) {
        throwGateError(400, '目标阶段 targetPhase 必须是 1 到 6 的整数', 'DIAGNOSTIC_INVALID_PHASE')
      }
      const check = canAdvanceDiagnosticPhase(current, targetPhase)
      if (!check.ok) {
        throwGateError(409, check.error, check.code, {
          currentPhase: current.phase,
          targetPhase,
          redReproRecorded: hasRecordedRedRepro(current),
        })
      }
      nextState = { ...current, phase: check.phase }
      if (check.phase >= 2 && nextWorkState === 'open') {
        nextWorkState = 'in_progress'
      }
      if (check.phase >= 5 && nextWorkState === 'in_progress') {
        nextWorkState = 'verifying'
      }
      break
    }

    case 'update-minimization': {
      const gate = canAdvanceDiagnosticPhase(current, 2)
      if (!gate.ok) throwGateError(409, gate.error, gate.code)
      const res = updateMinimization(current, {
        command: payload.command,
        inputSummary: payload.inputSummary,
        notes: payload.notes,
      })
      nextState = {
        ...res.state,
        phase: Math.max(res.state.phase, 2),
      }
      break
    }

    case 'set-hypotheses': {
      const gate = canAdvanceDiagnosticPhase(current, 3)
      if (!gate.ok) throwGateError(409, gate.error, gate.code)
      const res = setHypotheses(current, payload.hypotheses)
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = {
        ...res.state,
        phase: Math.max(res.state.phase, 3),
      }
      break
    }

    case 'reorder-hypotheses': {
      const gate = canAdvanceDiagnosticPhase(current, 3)
      if (!gate.ok) throwGateError(409, gate.error, gate.code)
      const res = Array.isArray(payload.orderedIds)
        ? reorderHypothesesByIds(current, payload.orderedIds)
        : reorderHypotheses(current, Number(payload.fromIndex), Number(payload.toIndex))
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = res.state
      break
    }

    case 'toggle-hypothesis-excluded': {
      const gate = canAdvanceDiagnosticPhase(current, 3)
      if (!gate.ok) throwGateError(409, gate.error, gate.code)
      const res = toggleHypothesisExcluded(current, payload.hypothesisId, payload.excluded)
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = res.state
      break
    }

    case 'record-probe': {
      const gate = canAdvanceDiagnosticPhase(current, 4)
      if (!gate.ok) throwGateError(409, gate.error, gate.code)
      const res = recordSingleVariableProbe(current, {
        id: payload.id,
        tag: payload.tag,
        hypothesisId: payload.hypothesisId,
        variable: payload.variable,
        observation: payload.observation,
        verdict: payload.verdict,
      })
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = {
        ...res.state,
        phase: Math.max(res.state.phase, 4),
      }
      break
    }

    case 'record-regression': {
      const gate = canAdvanceDiagnosticPhase(current, 5)
      if (!gate.ok) throwGateError(409, gate.error, gate.code)
      const res = recordRegressionVerification(current, {
        command: payload.command,
        exitCode: payload.exitCode,
        output: payload.output,
        summary: payload.summary,
      })
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = {
        ...res.state,
        phase: Math.max(res.state.phase, 5),
      }
      if (nextState.regressionFix.status === 'passed') {
        nextWorkState = 'verifying'
      }
      break
    }

    case 'record-missing-seam': {
      const gate = canAdvanceDiagnosticPhase(current, 5)
      if (!gate.ok) throwGateError(409, gate.error, gate.code)
      const res = recordMissingSeamFinding(current, {
        summary: payload.summary,
        targetPath: payload.targetPath,
      })
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = {
        ...res.state,
        phase: Math.max(res.state.phase, 5),
      }
      nextWorkState = 'verifying'
      break
    }

    case 'toggle-cleanup-item': {
      const res = toggleCleanupItem(current, payload.itemId, payload.checked)
      if (!res.ok) throwGateError(400, res.error, res.code)
      nextState = res.state
      break
    }

    case 'complete-loop': {
      const check = canCompleteDiagnosticLoop(current)
      if (!check.ok) {
        throwGateError(409, check.error, check.code, {
          missingItems: check.missingItems,
        })
      }
      nextState = { ...current, phase: 6 }
      nextWorkState = 'done'
      break
    }

    default:
      throwGateError(400, `不支持的诊断环操作：${action}`, 'DIAGNOSTIC_UNKNOWN_ACTION')
  }

  const redactionRes = redactDiagnosticState(nextState, { workspacePath: truth.workspacePath })
  const sanitizedState = redactionRes.state
  const nextBody = renderDiagnosticMarkdownBody(sanitizedState)

  const item = await updateWorkItem(workspaceRoot, workItemId, {
    ...(typeof payload.expectedEtag === 'string' && payload.expectedEtag ? { expectedEtag: payload.expectedEtag } : {}),
    state: nextWorkState,
    redReproRecorded: hasRecordedRedRepro(sanitizedState),
    diagnostic: sanitizedState,
    body: nextBody,
  })

  return {
    item,
    redaction: {
      redactedCount: redactionRes.redactedCount,
      matches: redactionRes.matches,
    },
  }
}

/**
 * Declarative dual-transport route entries for `/api/phytory/diagnostics*`.
 */
export function buildPhytoryDiagnosticRoutes({ hub, workflowHooks = null }) {
  return [
    {
      path: '/diagnostics/probes',
      methods: ['GET'],
      label: 'phytory diagnostic probes',
      handle({ searchParams }) {
        const rawPhase = searchParams.get('phase')
        const phase = rawPhase === '1' || rawPhase === '4' ? Number(rawPhase) : null
        const probes = workflowHooks && typeof workflowHooks.getDiagnosticProbes === 'function'
          ? workflowHooks.getDiagnosticProbes({ phase })
          : []
        return { probes }
      },
    },
    {
      path: '/diagnostics',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory diagnostic create',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { item, redaction } = await createDiagnosticLoop(workspacePath, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return hostJsonResponse({ item, snapshot, redaction }, 201)
      },
    },
    {
      path: '/diagnostics/:id/actions',
      methods: ['POST'],
      label: 'phytory diagnostic action',
      async handle({ params, readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { item, redaction } = await applyDiagnosticAction(workspacePath, params.id, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return { item, snapshot, redaction }
      },
    },
  ]
}

/**
 * HTTP route handler delegated from `/thoughtdag/api/phytory/diagnostics*`.
 */
export async function handlePhytoryDiagnosticRoute({
  req,
  res,
  subpath,
  readJsonBody,
  validateWorkspaceId,
  resolveWorkspace,
  refreshAndBroadcast,
  workflowHooks = null,
}) {
  // GET /diagnostics/probes?phase=1|4 (declarative read-only domain-pack probes)
  if (req.method === 'GET' && subpath === '/diagnostics/probes') {
    const url = new URL(req.url ?? '', 'http://localhost')
    const rawPhase = url.searchParams.get('phase')
    const phase = rawPhase === '1' || rawPhase === '4' ? Number(rawPhase) : null
    const probes = workflowHooks && typeof workflowHooks.getDiagnosticProbes === 'function'
      ? workflowHooks.getDiagnosticProbes({ phase })
      : []
    return send(res, 200, { probes })
  }

  // POST /diagnostics
  if (req.method === 'POST' && subpath === '/diagnostics') {
    const body = await readJsonBody(req)
    const workspaceId = validateWorkspaceId(body.workspaceId)
    const workspace = resolveWorkspace(workspaceId)
    const { item, redaction } = await createDiagnosticLoop(workspace.path, body)
    const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: false })
    return send(res, 201, { item, snapshot, redaction })
  }

  // POST /diagnostics/:id/actions
  const actionMatch = /^\/diagnostics\/([^/]+)\/actions$/.exec(subpath)
  if (req.method === 'POST' && actionMatch) {
    const workItemId = decodeURIComponent(actionMatch[1])
    const body = await readJsonBody(req)
    const workspaceId = validateWorkspaceId(body.workspaceId)
    const workspace = resolveWorkspace(workspaceId)
    const { item, redaction } = await applyDiagnosticAction(workspace.path, workItemId, body)
    const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: false })
    return send(res, 200, { item, snapshot, redaction })
  }

  return false
}

/**
 * `dsh` tool exposing the six-phase Diagnostic Loop facade to `/diagnosing-bugs` sessions,
 * ensuring agent actions obey the exact same host-side Phase 1 red gate, `[DEBUG-<tag>]` check,
 * Phase 6 cleanup gate, and deterministic redaction.
 */
export function buildPhytoryDiagnosticsTool(ctx, config = {}) {
  const hub = getOrCreatePhytoryWorkspaceHub(ctx, config)
  return {
    name: 'record_diagnostic_step',
    description:
      'Create or update a six-phase Diagnostic Loop (.phytory/work/diagnostics/) with host-enforced Phase 1 red-repro hard gate, Phase 3 hypothesis ranking, Phase 4 [DEBUG-<tag>] probes, Phase 5 regression or missing-seam finding, Phase 6 cleanup checklist, and deterministic redaction.',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string', description: 'Bound local Phytory workspaceId.' },
        workItemId: { type: 'string', description: 'Target diagnostic work item ID (omit for action="create").' },
        action: {
          type: 'string',
          enum: [
            'create',
            'record-red-repro',
            'advance-phase',
            'update-minimization',
            'set-hypotheses',
            'reorder-hypotheses',
            'toggle-hypothesis-excluded',
            'record-probe',
            'record-regression',
            'record-missing-seam',
            'toggle-cleanup-item',
            'complete-loop',
          ],
        },
        title: { type: 'string' },
        symptom: { type: 'string' },
        sourceTriageId: { type: 'string' },
        targetPhase: { type: 'integer', minimum: 1, maximum: 6 },
        kind: { type: 'string', enum: ['unit-test', 'cli-http', 'numeric-drift', 'hitl-script'] },
        command: { type: 'string' },
        exitCode: { type: 'integer' },
        output: { type: 'string' },
        advanceToPhase2: { type: 'boolean' },
        inputSummary: { type: 'string' },
        notes: { type: 'string' },
        hypotheses: { type: 'array' },
        orderedIds: { type: 'array', items: { type: 'string' } },
        fromIndex: { type: 'integer' },
        toIndex: { type: 'integer' },
        hypothesisId: { type: 'string' },
        excluded: { type: 'boolean' },
        tag: { type: 'string' },
        variable: { type: 'string' },
        observation: { type: 'string' },
        verdict: { type: 'string', enum: ['falsified', 'supported', 'inconclusive'] },
        summary: { type: 'string' },
        targetPath: { type: 'string' },
        itemId: { type: 'string' },
        checked: { type: 'boolean' },
      },
      required: ['workspaceId', 'action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(rawInput, context) {
      try {
        const input = isPlainObject(rawInput) ? rawInput : {}
        const resolved = hub.resolveToolWorkspace({
          workspaceId: typeof input.workspaceId === 'string' ? input.workspaceId : null,
          cwd: context?.cwd,
          allowUnregisteredPath: false,
        })
        if (input.action === 'create') {
          const result = await createDiagnosticLoop(resolved.workspacePath, input)
          await hub.refreshAndBroadcast(resolved.workspaceId, resolved.workspacePath, { reclaimLeases: false })
          return { ok: true, item: result.item, redaction: result.redaction }
        }
        const result = await applyDiagnosticAction(resolved.workspacePath, String(input.workItemId ?? ''), input)
        await hub.refreshAndBroadcast(resolved.workspaceId, resolved.workspacePath, { reclaimLeases: false })
        return { ok: true, item: result.item, redaction: result.redaction }
      } catch (error) {
        return {
          ok: false,
          code: error instanceof HostRouteError && error.code ? error.code : 'DIAGNOSTIC_ACTION_FAILED',
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }
}

export function registerPhytoryDiagnosticsTool(ctx, config = {}) {
  const tools = safeService(ctx, 'tools')
  if (!tools || typeof tools.register !== 'function') return () => {}
  const def = buildPhytoryDiagnosticsTool(ctx, config)
  const mount = () => tools.register(def)
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory diagnostic loop tool')
  }
  return mount()
}
