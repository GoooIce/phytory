/**
 * Host Execution & Workspace Bridge module.
 *
 * Pure stream folding, preset/model/skill normalization, and file-reference
 * matching sit alongside `createHostBridge(adapter)`, which isolates every
 * Cordis service and HTTP transport behind an explicit injectable adapter.
 */

import {
  BUILTIN_PRESET_ZH,
  UPSTREAM_GENERIC_PRESET_NAME,
  WORKBENCH_LOCALE_DICTS,
  formatWorkbenchText,
  normalizeHostWorkbenchLocale,
} from './sidebar-locale.mjs'

const SCREEN_INK_API_BASE_PATH = '/thoughtdag/api/screen-ink'
const SCREEN_INK_ATTACHMENT_KIND = 'screen-ink-snapshot'
const SAFE_SCREEN_INK_ID_RE = /^[A-Za-z0-9._-]{1,96}$/
const ALLOWED_IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const DSH_FILE_UPLOAD_PATH = '/api/session/uploadFileBinary'

function buildScreenInkAttachmentFilename(snapshotId, mediaType = 'image/png') {
  const safeId = typeof snapshotId === 'string' && SAFE_SCREEN_INK_ID_RE.test(snapshotId.trim())
    ? snapshotId.trim()
    : 'snapshot'
  const lower = String(mediaType || '').toLowerCase()
  const ext = lower === 'image/jpeg' || lower === 'image/jpg'
    ? 'jpg'
    : (lower === 'image/webp' ? 'webp' : (lower === 'image/gif' ? 'gif' : 'png'))
  return `screen-ink-snapshot__${safeId}.${ext}`
}

function buildScreenInkMetadataMarker(meta) {
  if (!meta || typeof meta !== 'object') return ''
  const snapshotId = typeof meta.snapshotId === 'string' && SAFE_SCREEN_INK_ID_RE.test(meta.snapshotId.trim())
    ? meta.snapshotId.trim()
    : ''
  if (!snapshotId) return ''
  const cleanShort = (val, max) => (typeof val === 'string' ? val.replace(/[\0\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '')
  const apps = Array.isArray(meta.apps)
    ? [...new Set(meta.apps.map((a) => cleanShort(a, 64)).filter(Boolean))]
    : undefined
  const payload = {
    snapshotId,
    ...(cleanShort(meta.source, 64) ? { source: cleanShort(meta.source, 64) } : {}),
    ...(apps && apps.length > 0 ? { apps } : {}),
    ...(cleanShort(meta.capturedAt, 48) ? { capturedAt: cleanShort(meta.capturedAt, 48) } : {}),
    ...(typeof meta.strokeCount === 'number' && Number.isFinite(meta.strokeCount) && meta.strokeCount >= 0
      ? { strokeCount: Math.trunc(meta.strokeCount) }
      : {}),
    ...(typeof meta.keyframeId === 'string' && SAFE_SCREEN_INK_ID_RE.test(meta.keyframeId.trim())
      ? { keyframeId: meta.keyframeId.trim() }
      : {}),
  }
  return `<!-- phytory:screen-ink-snapshot ${JSON.stringify(payload)} -->`
}

function decodeBase64ToBytes(rawBase64) {
  const clean = typeof rawBase64 === 'string'
    ? rawBase64.replace(/^data:[^;]+;base64,/i, '').trim()
    : ''
  if (!clean) return new Uint8Array(0)
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(clean)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  if (typeof Buffer !== 'undefined') {
    return Uint8Array.from(Buffer.from(clean, 'base64'))
  }
  return new Uint8Array(0)
}

function encodeBytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64')
  }
  let bin = ''
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i])
  }
  return globalThis.btoa(bin)
}

export { BUILTIN_PRESET_ZH }

export const WORKBENCH_PANEL_ID = 'native-workbench'
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'

const CUA_TOOL_NAME_RE = /^(?:cua|cua_run_code|computer_use|cua-app-access|cua-system-input)$/i
const ALLOWED_CUA_PERMISSION_TARGETS = new Set(['accessibility', 'screenRecording'])

function readQuestionSnapshot(interaction) {
  if (!interaction || interaction.kind !== 'question') return undefined
  if (typeof interaction.getSnapshot === 'function') {
    try { return interaction.getSnapshot() } catch { /* fall through */ }
  }
  if (typeof interaction.snapshot === 'function') {
    try { return interaction.snapshot() } catch { /* fall through */ }
  }
  return undefined
}

function isQuestionChannelAnswerable(questionState) {
  if (!questionState || questionState.closed) return false
  if (questionState.state !== undefined && questionState.state !== 'open') return false
  return questionState.channel === 'waterfall' || questionState.channel === 'rpc'
}

export function classifyCuaPendingInteraction(interaction) {
  if (!interaction || typeof interaction !== 'object') return null
  if (interaction.kind === 'question' && Array.isArray(interaction.questions)) {
    const cuaQuestion = interaction.questions.find((q) => (
      q && typeof q === 'object' && (
        q.id === 'cua-app-access'
        || q.id === 'cua-system-input'
        || q.intent?.kind === 'approval'
      )
    ))
    if (cuaQuestion) {
      const approvalType = cuaQuestion.id === 'cua-system-input'
        ? 'cua-system-input'
        : (cuaQuestion.id === 'cua-app-access' ? 'cua-app-access' : 'cua-approval')
      const subjectName = typeof cuaQuestion.intent?.subject?.name === 'string' && cuaQuestion.intent.subject.name.trim()
        ? cuaQuestion.intent.subject.name.trim()
        : null
      const toolName = typeof interaction.toolName === 'string' && interaction.toolName.trim()
        ? interaction.toolName.trim()
        : approvalType
      return {
        approvalType,
        appName: subjectName,
        toolName,
      }
    }
  }
  if (interaction.kind === 'approval') {
    const toolName = typeof interaction.toolName === 'string' ? interaction.toolName.trim() : ''
    if (toolName && CUA_TOOL_NAME_RE.test(toolName)) {
      return {
        approvalType: 'cua-approval',
        appName: null,
        toolName,
      }
    }
  }
  return null
}

function isDefaultWorkspaceEntry(item) {
  if (!item || typeof item !== 'object') return false
  if (item.title === DEFAULT_WORKSPACE_DIRECTORY) return true
  if (typeof item.path === 'string' && item.path.trim()) {
    const normalized = item.path.replaceAll('\\', '/').replace(/\/+$/, '')
    const leaf = normalized.split('/').pop()
    if (leaf === DEFAULT_WORKSPACE_DIRECTORY) return true
  }
  return false
}

export const FALLBACK_PRESETS = Object.freeze([
  Object.freeze({
    id: 'standard',
    name: BUILTIN_PRESET_ZH.standard.name,
    description: BUILTIN_PRESET_ZH.standard.description,
    isDefault: true,
  }),
])

export function resolveWorkbenchDevOrigin({ storage = null, transport = null } = {}) {
  try {
    const raw = typeof storage?.getItem === 'function' ? storage.getItem('thoughtdag.workbenchDev') : null
    if (raw === 'off') return null
    const injected = typeof transport?.workbenchDevOrigin === 'string'
      ? transport.workbenchDevOrigin
      : null
    const value = (raw !== null && raw !== '')
      ? (raw === 'on' ? 'http://127.0.0.1:5173' : raw)
      : injected
    if (!value) return null
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return null
    return url.origin
  } catch {
    return null
  }
}

export function foldLiveCanvasAnswers(sessionId, entries) {
  const settled = new Set()
  const attempts = new Map()
  for (const entry of entries ?? []) {
    const event = entry?.event
    const data = event?.data
    if (
      entry?.type === 'event'
      && event?.type === 'assistant/message'
      && Number.isSafeInteger(data?.turn)
      && Number.isSafeInteger(data?.step)
    ) {
      settled.add(`${data.turn}:${data.step}`)
    }
    if (
      entry?.type !== 'transient'
      || event?.type !== 'assistant/live-chunk'
      || !Number.isSafeInteger(data?.turn)
      || !Number.isSafeInteger(data?.step)
      || typeof data?.attemptId !== 'string'
      || !data.attemptId
    ) {
      continue
    }
    const key = JSON.stringify([data.turn, data.step, data.attemptId])
    let attempt = attempts.get(key)
    if (!attempt) {
      attempt = { sessionId, turn: data.turn, step: data.step, attemptId: data.attemptId, blocks: new Map() }
      attempts.set(key, attempt)
    }
    const chunk = data.chunk
    if (!Number.isSafeInteger(chunk?.index) || chunk.index < 0) continue
    if (chunk.type === 'block-start' && chunk.blockType === 'text') {
      attempt.blocks.set(chunk.index, { text: '', closed: false })
    } else if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      const block = attempt.blocks.get(chunk.index)
      if (block && !block.closed) block.text += chunk.text
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') {
      attempt.blocks.set(chunk.index, { text: chunk.block.text, closed: true })
    }
  }
  return [...attempts.values()]
    .filter(item => !settled.has(`${item.turn}:${item.step}`))
    .flatMap(item => {
      const text = [...item.blocks.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, block]) => block.text)
        .join('\n')
      return text.trim()
        ? [{ sessionId: item.sessionId, turn: item.turn, step: item.step, attemptId: item.attemptId, text }]
        : []
    })
}

export function extractSessionEventProgress(eventEntries) {
  let lastSeq = 0
  let tokenCount = 0
  for (const entry of eventEntries ?? []) {
    const ev = entry?.event
    if (typeof ev?.seq === 'number' && ev.seq > lastSeq) lastSeq = ev.seq
    const usage = ev?.data?.usage ?? ev?.data?.message?.usage
    if (usage && typeof usage === 'object') {
      const total = typeof usage.total_tokens === 'number'
        ? usage.total_tokens
        : (typeof usage.input_tokens === 'number' ? usage.input_tokens : 0)
          + (typeof usage.output_tokens === 'number' ? usage.output_tokens : 0)
      if (total > 0) tokenCount = total
    }
  }
  return { lastSeq, tokenCount }
}

export function localizeHostPreset(item) {
  const id = item.id
  const builtin = BUILTIN_PRESET_ZH[id]
  const rawName = typeof item.name === 'string' ? item.name.trim() : ''
  const rawDesc = typeof item.description === 'string' ? item.description.trim() : ''
  const useBuiltinName = Boolean(builtin)
    && (!rawName || rawName.toLowerCase() === id.toLowerCase() || rawName === UPSTREAM_GENERIC_PRESET_NAME)
  const useBuiltinDesc = Boolean(builtin) && !rawDesc
  return {
    id,
    name: useBuiltinName ? builtin.name : (rawName || id),
    description: useBuiltinDesc ? builtin.description : rawDesc,
    isDefault: item.isDefault === true,
  }
}

export function normalizeHostReasoning(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const efforts = Array.isArray(raw.efforts)
    ? raw.efforts
      .map(entry => {
        if (typeof entry === 'string') {
          const id = entry.trim()
          return id ? { id } : null
        }
        if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id.trim()) return null
        return {
          id: entry.id.trim(),
          ...(typeof entry.name === 'string' && entry.name.trim() ? { name: entry.name.trim() } : {}),
          ...(typeof entry.description === 'string' && entry.description.trim() ? { description: entry.description.trim() } : {}),
        }
      })
      .filter(Boolean)
    : []
  const defaultEffort = typeof raw.defaultEffort === 'string' && raw.defaultEffort.trim()
    ? raw.defaultEffort.trim()
    : undefined
  if (efforts.length === 0 && !defaultEffort) return undefined
  return {
    efforts,
    ...(defaultEffort ? { defaultEffort } : {}),
  }
}

export function normalizeHostModelDefault(raw) {
  if (!raw || typeof raw !== 'object') return null
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!provider || !model) return null
  const reasoningEffort = typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim()
    ? raw.reasoningEffort.trim()
    : undefined
  return {
    provider,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
}

export function normalizeModelCatalogResponse(value) {
  if (!value || !Array.isArray(value.groups)) {
    return { models: [], default: null, defaultSelection: null }
  }
  const out = []
  for (const group of value.groups) {
    if (!group || typeof group.id !== 'string' || !Array.isArray(group.models)) continue
    const providerLabel = group.name || group.id
    for (const model of group.models) {
      if (!model || typeof model.id !== 'string') continue
      const reasoning = normalizeHostReasoning(model.reasoning)
      const efforts = reasoning?.efforts?.length
        ? reasoning.efforts.map(item => item.id)
        : (Array.isArray(model.efforts)
          ? model.efforts.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
          : undefined)
      out.push({
        id: `${group.id}::${model.id}`,
        name: `${model.name || model.id} · ${providerLabel}`,
        provider: group.id,
        providerName: providerLabel,
        ...(typeof model.description === 'string' && model.description.trim() ? { description: model.description.trim() } : {}),
        ...(typeof model.vision === 'boolean' ? { vision: model.vision } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(efforts && efforts.length > 0 ? { efforts } : {}),
      })
    }
  }
  const defaultSelection = normalizeHostModelDefault(value.default)
  return { models: out, default: defaultSelection, defaultSelection }
}

export function resolvePresetForCreate(options, protocolPresets) {
  if (options && typeof options.agentPreset === 'string') {
    return options.agentPreset.trim() === '' || options.agentPreset === 'default'
      ? undefined
      : options.agentPreset.trim()
  }
  const map = protocolPresets && typeof protocolPresets === 'object' ? protocolPresets : {}
  if (typeof options?.protocol === 'string' && options.protocol) {
    if (options.compareExplanations && typeof map[`${options.protocol}:compare`] === 'string') {
      return map[`${options.protocol}:compare`]
    }
    if (typeof map[options.protocol] === 'string') return map[options.protocol]
  }
  if (options?.researchTask && typeof map.researchTask === 'string') return map.researchTask
  if (typeof map.default === 'string') return map.default
  return 'standard'
}

export function parseExplicitModelTarget(rawModel) {
  const trimmed = typeof rawModel === 'string' ? rawModel.trim() : ''
  if (!trimmed || trimmed === 'harness/agent') return null
  if (trimmed.includes('::')) {
    const sep = trimmed.indexOf('::')
    const provider = trimmed.slice(0, sep).trim()
    const modelId = trimmed.slice(sep + 2).trim()
    return provider && modelId ? { provider, modelId } : null
  }
  if (trimmed.startsWith('harness/agent/')) {
    const rest = trimmed.slice('harness/agent/'.length)
    const slash = rest.indexOf('/')
    if (slash > 0 && slash < rest.length - 1) {
      const provider = rest.slice(0, slash).trim()
      const modelId = rest.slice(slash + 1).trim()
      return provider && modelId ? { provider, modelId } : null
    }
  }
  return null
}

export function inferSkillSource(skillPath) {
  if (typeof skillPath !== 'string' || !skillPath) return 'unknown'
  const normalized = skillPath.replaceAll('\\', '/')
  if (/^\/(?:Users|home)\/[^/]+\/\.dsh\/skills\//.test(normalized)) return 'user-dsh'
  if (/^\/(?:Users|home)\/[^/]+\/\.agents\/skills\//.test(normalized)) return 'user-agents'
  if (normalized.includes('/.dsh/skills/')) return 'project-dsh'
  if (normalized.includes('/.agents/skills/')) return 'project-agents'
  return 'unknown'
}

export function normalizeHostSkill(skill) {
  return {
    name: skill.name,
    description: typeof skill.description === 'string' ? skill.description : '',
    source: typeof skill.source === 'string' && skill.source ? skill.source : inferSkillSource(skill.path),
    ...(typeof skill.path === 'string' && skill.path ? { path: skill.path } : {}),
    modelInvocable: typeof skill.modelInvocable === 'boolean' ? skill.modelInvocable : true,
    ...(typeof skill.role === 'string' ? { role: skill.role } : {}),
    ...(typeof skill.invocationPolicy === 'string' ? { invocationPolicy: skill.invocationPolicy } : {}),
    ...(typeof skill.category === 'string' ? { category: skill.category } : {}),
    ...(typeof skill.titleZh === 'string' ? { titleZh: skill.titleZh } : {}),
    ...(typeof skill.workItemTargetKind === 'string' ? { workItemTargetKind: skill.workItemTargetKind } : {}),
    ...(typeof skill.presetId === 'string' ? { presetId: skill.presetId } : {}),
    ...(typeof skill.skillMounting === 'string' ? { skillMounting: skill.skillMounting } : {}),
    ...(typeof skill.group === 'string' ? { group: skill.group } : {}),
    ...(typeof skill.groupLabel === 'string' ? { groupLabel: skill.groupLabel } : {}),
    ...(typeof skill.routeSummary === 'string' ? { routeSummary: skill.routeSummary } : {}),
    ...(typeof skill.disabled === 'boolean' ? { disabled: skill.disabled } : {}),
  }
}

export function matchWorkspaceFileReferences(items, name, isDirectory = false) {
  const targetKind = isDirectory ? 'directory' : 'file'
  const base = String(name).replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop()
  const list = Array.isArray(items) ? items : []
  const exact = list.filter(
    item => item.kind === targetKind && item.path.replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop() === base,
  )
  if (exact.length === 1) {
    return { status: 'matched', workspacePath: exact[0].path, candidates: [exact[0].path] }
  }
  if (exact.length > 1) {
    return { status: 'ambiguous', candidates: exact.map(item => item.path) }
  }
  return { status: 'unmatched', candidates: list.slice(0, 5).map(item => item.path) }
}

const DEFAULT_MODEL_CONNECTION_SUMMARY = Object.freeze({
  loaded: false,
  hasAnyAvailableModel: false,
  magpie: Object.freeze({
    connected: false,
    baseURL: '',
    api: 'openai-completions',
    modelCount: 0,
    keyConfigured: false,
  }),
  deepseek: Object.freeze({
    available: false,
    signedIn: false,
    label: null,
  }),
})

const REJECTED_PROMPT_CODES = new Set([
  'gateway/bad-request',
  'session/not-found',
  'session/agent-busy',
  'session/model-unavailable',
  'session/attachment-invalid',
])

export function createHostBridge(adapter = {}) {
  const {
    sessions = null,
    uiSession = null,
    uiWorkspace = null,
    workspaces = null,
    layout = null,
    locale = null,
    onLocaleChange = null,
    getRemoteSession = () => null,
    getRemoteModels = () => null,
    getSessionStatus = () => null,
    getRemotePresets = () => null,
    getRemoteSkills = () => null,
    getRemoteFileRefs = () => null,
    getRemoteWorkspace = () => null,
    getRemoteCuaAccess = () => null,
    getFileUpload = () => null,
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    tWorkbench = null,
    workbenchPanelId = WORKBENCH_PANEL_ID,
  } = adapter

  const translate = (key, params = {}) => {
    const resolved = typeof tWorkbench === 'function' ? tWorkbench(key) : WORKBENCH_LOCALE_DICTS.zh[key]
    const template = resolved && resolved !== key ? resolved : (WORKBENCH_LOCALE_DICTS.zh[key] ?? key)
    return formatWorkbenchText(() => template, key, params)
  }

  const selectedPresetBySession = new Map()
  const activeStatusObservers = new Set()

  const normalizeSessionStatusSource = (candidate) => {
    if (!candidate || typeof candidate !== 'object') return null
    if (typeof candidate.getSnapshot === 'function' && typeof candidate.subscribe === 'function') {
      return candidate
    }
    if (
      candidate.sessionStatus
      && typeof candidate.sessionStatus.getSnapshot === 'function'
      && typeof candidate.sessionStatus.subscribe === 'function'
    ) {
      return candidate.sessionStatus
    }
    return null
  }

  const resolveSessionStatusSource = () => {
    try {
      const injected = normalizeSessionStatusSource(getSessionStatus())
      if (injected) return injected
    } catch { /* ignore */ }
    try {
      return normalizeSessionStatusSource(uiSession?.sessionStatus)
    } catch {
      return null
    }
  }

  const syncSessionStatus = () => {
    for (const rebind of [...activeStatusObservers]) {
      try { rebind() } catch { /* isolate observer errors */ }
    }
  }

  const fetchRemoteModelCatalog = async () => {
    const remoteModels = getRemoteModels()
    if (remoteModels && typeof remoteModels.catalog === 'function') {
      return remoteModels.catalog()
    }
    const remoteSession = getRemoteSession()
    if (remoteSession && typeof remoteSession.modelCatalog === 'function') {
      return remoteSession.modelCatalog()
    }
    return null
  }

  let openModelConnectionImpl = () => false
  let readModelConnectionSummaryImpl = () => ({
    ...DEFAULT_MODEL_CONNECTION_SUMMARY,
    magpie: { ...DEFAULT_MODEL_CONNECTION_SUMMARY.magpie },
    deepseek: { ...DEFAULT_MODEL_CONNECTION_SUMMARY.deepseek },
  })

  const bindModelConnection = ({ openModal, getSummary } = {}) => {
    if (typeof openModal === 'function') openModelConnectionImpl = openModal
    if (typeof getSummary === 'function') readModelConnectionSummaryImpl = getSummary
  }

  const currentSession = () => {
    const snapshot = sessions?.list?.getSnapshot?.()
    if (!snapshot?.byId) return null
    const id = Object.values(snapshot.byId).find(session => (session.retainedBy?.mainView ?? 0) > 0)?.id
    if (id === undefined) return null
    const session = snapshot.byId[id]
    return session === undefined ? null : { id, title: session.displayTitle ?? null, cwd: session.cwd ?? null }
  }

  const openSession = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    let opened = false
    const open = uiWorkspace?.openSession
    if (typeof open === 'function') {
      open.call(uiWorkspace, sessionId)
      opened = true
    } else {
      const select = sessions?.open ?? sessions?.select
      if (typeof select === 'function') {
        select.call(sessions, sessionId)
        opened = true
      }
    }
    try { layout?.selectPanel?.(null) } catch { /* host has no panel mode */ }
    try { layout?.openRightbar?.(true, false) } catch { /* host has no rightbar */ }
    return opened
  }

  const canvasExecution = {
    listPresets: async () => {
      try {
        const remotePresets = getRemotePresets()
        if (remotePresets && typeof remotePresets.list === 'function') {
          const res = await remotePresets.list()
          if (res?.ok && Array.isArray(res.value?.presets) && res.value.presets.length > 0) {
            return res.value.presets
              .filter(item => item && typeof item.id === 'string' && !item.broken)
              .map(localizeHostPreset)
          }
        }
      } catch { /* fall back to default roster */ }
      return FALLBACK_PRESETS
    },
    getModelCatalog: async () => {
      try {
        const res = await fetchRemoteModelCatalog()
        if (res?.ok && Array.isArray(res.value?.groups)) {
          return normalizeModelCatalogResponse(res.value)
        }
      } catch { /* fallback */ }
      return { models: [], default: null, defaultSelection: null }
    },
    listModels: async () => {
      const catalog = await canvasExecution.getModelCatalog()
      return catalog.models
    },
    listSkills: async (input) => {
      const sessionId = typeof input === 'string'
        ? (input.trim() || undefined)
        : (typeof input?.sessionId === 'string' && input.sessionId.trim() ? input.sessionId.trim() : undefined)

      try {
        const remoteSkills = getRemoteSkills()
        if (remoteSkills && typeof remoteSkills.list === 'function' && sessionId) {
          const res = await remoteSkills.list({ sessionId })
          if (res?.ok && Array.isArray(res.value?.skills)) {
            return res.value.skills
              .filter(skill => skill && typeof skill.name === 'string' && skill.name.trim())
              .map(normalizeHostSkill)
          }
        }
      } catch { /* optional */ }
      return []
    },
    selectPreset: async (sessionId, agentPreset) => {
      if (typeof sessionId !== 'string' || !sessionId.trim() || typeof agentPreset !== 'string' || !agentPreset.trim()) {
        return { ok: false, error: translate('hbErrMissingSessionOrPreset') }
      }
      const sid = sessionId.trim()
      const targetPreset = agentPreset.trim()
      const remotePresets = getRemotePresets()
      if (!remotePresets || typeof remotePresets.select !== 'function') {
        return { ok: false, error: translate('hbErrPresetSwitchUnsupported') }
      }
      try {
        const res = await remotePresets.select(sid, targetPreset)
        if (res?.ok) {
          const resolved = typeof res.value === 'string' && res.value.trim() ? res.value.trim() : targetPreset
          selectedPresetBySession.set(sid, resolved)
          return { ok: true, preset: resolved }
        }
        selectedPresetBySession.delete(sid)
        return { ok: false, error: res?.error?.message ?? translate('hbErrPresetSwitchFailed') }
      } catch (error) {
        selectedPresetBySession.delete(sid)
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    fork: async (options) => {
      if (typeof sessions?.fork !== 'function') throw new Error(translate('hbErrForkUnsupported'))
      let createdId = null
      const result = await sessions.fork({
        sessionId: options.sessionId,
        ...(typeof options.atSeq === 'number' ? { atSeq: options.atSeq } : {}),
        increaseTitle: false,
        onCreated: (childId) => { createdId = childId },
      })
      return createdId ?? (typeof result === 'string' ? result : result?.sessionId ?? result?.id)
    },
    create: async (options) => {
      const preset = resolvePresetForCreate(options)
      const cwd = typeof options?.cwd === 'string' && options.cwd.trim() ? options.cwd.trim() : undefined
      return sessions.create({
        ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {}),
        ...(cwd ? { cwd } : {}),
        ...(preset ? { agentPreset: preset } : {}),
      })
    },
    cancel: async (sessionId) => {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: translate('hbErrMissingSessionId') }
      }
      const sid = sessionId.trim()
      const remoteSession = getRemoteSession()
      if (remoteSession && typeof remoteSession.cancel === 'function') {
        try {
          const res = await remoteSession.cancel({ sessionId: sid })
          if (res?.ok !== false) return { ok: true }
          return { ok: false, error: res?.error?.message ?? translate('hbErrCancelSessionFailed') }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (!sessions.list.getSnapshot().byId[sid]) await sessions.refresh()
      const reference = sessions.retain(sid, { source: 'controllerOperation' })
      try {
        const binding = await reference.ready
        if (typeof binding.session?.cancel !== 'function') {
          return { ok: false, error: translate('hbErrCancelSessionUnsupported') }
        }
        const res = await binding.session.cancel()
        if (res?.ok !== false) return { ok: true }
        return { ok: false, error: res?.error?.message ?? translate('hbErrCancelSessionFailed') }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      } finally {
        reference.release()
      }
    },
    observe: async (sessionId, listener) => {
      if (!sessions.list.getSnapshot().byId[sessionId]) await sessions.refresh()
      const reference = sessions.retain(sessionId, { source: 'controllerOperation' })
      let offStatus = null
      let rebindStatus = null
      try {
        const binding = await reference.ready
        const session = binding.session
        let currentStatusSource = null
        let released = false
        const pending = () => {
          const source = currentStatusSource ?? resolveSessionStatusSource()
          if (!source || typeof source.getSnapshot !== 'function') return undefined
          try {
            return source.getSnapshot()?.get?.(sessionId)?.pendingInteraction
          } catch {
            return undefined
          }
        }
        let watchedInteraction
        let offInteraction
        const answeredQuestions = new Set()
        const publish = () => {
          const state = session.getSnapshot()
          const interaction = pending()
          if (interaction !== watchedInteraction) {
            offInteraction?.()
            watchedInteraction = interaction
            offInteraction = interaction?.kind === 'question' ? interaction.subscribe?.(publish) : undefined
          }
          const question = readQuestionSnapshot(interaction)
          const cuaApproval = classifyCuaPendingInteraction(interaction)
          const eventEntries = binding.eventSource?.getSnapshot().entries ?? []
          const { lastSeq, tokenCount } = extractSessionEventProgress(eventEntries)
          listener({
            openState: state.openState,
            running: state.running,
            removed: state.removed,
            error: state.openError?.message ?? null,
            liveAnswers: foldLiveCanvasAnswers(sessionId, eventEntries),
            ...(lastSeq > 0 ? { lastSeq } : {}),
            ...(tokenCount > 0 ? { tokenCount } : {}),
            interaction: interaction
              ? {
                key: interaction.key,
                kind: interaction.kind,
                sessionId: interaction.sessionId,
                toolName: interaction.toolName ?? cuaApproval?.toolName ?? null,
                callId: interaction.callId ?? null,
                reason: interaction.reason ?? null,
                answerable: question
                  ? isQuestionChannelAnswerable(question) && !answeredQuestions.has(interaction.callId)
                  : interaction.answerable === true,
                ...(question ? { questions: interaction.questions, questionState: question.state } : {}),
                ...(cuaApproval ? { cuaApproval } : {}),
              }
              : null,
          })
        }
        const bindStatusSource = ({ emitIfChanged = false } = {}) => {
          if (released) return
          const nextSource = resolveSessionStatusSource()
          if (nextSource === currentStatusSource) return
          offStatus?.()
          offStatus = null
          currentStatusSource = nextSource
          if (currentStatusSource) {
            offStatus = currentStatusSource.subscribe(publish)
          }
          if (emitIfChanged) publish()
        }
        const offSession = session.subscribe(publish)
        bindStatusSource({ emitIfChanged: false })
        const offEvents = binding.eventSource?.subscribe(publish)
        rebindStatus = () => bindStatusSource({ emitIfChanged: true })
        activeStatusObservers.add(rebindStatus)
        publish()
        return {
          release: () => {
            if (released) return
            released = true
            if (rebindStatus) activeStatusObservers.delete(rebindStatus)
            offSession()
            offStatus?.()
            offStatus = null
            currentStatusSource = null
            offEvents?.()
            offInteraction?.()
            reference.release()
          },
          cancel: async () => {
            if (typeof session.cancel === 'function') {
              try {
                const res = await session.cancel()
                if (res?.ok !== false) return { ok: true }
                return { ok: false, error: res?.error?.message ?? translate('hbErrStopGenerationFailed') }
              } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : String(error) }
              }
            }
            const remoteSession = getRemoteSession()
            if (remoteSession && typeof remoteSession.cancel === 'function') {
              try {
                const res = await remoteSession.cancel({ sessionId })
                if (res?.ok !== false) return { ok: true }
                return { ok: false, error: res?.error?.message ?? translate('hbErrStopGenerationFailed') }
              } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : String(error) }
              }
            }
            return { ok: false, error: translate('hbErrStopGenerationUnsupported') }
          },
          submit: async (text, beforePrompt, task, materials = [], options = {}) => {
            if (released) throw new Error(translate('hbErrObserverReleased'))
            if (!options?.skipPresetCheck) {
              const expectedPreset = options?.agentPreset
                ?? resolvePresetForCreate({
                  protocol: task?.protocol,
                  compareExplanations: task?.compareExplanations,
                  researchTask: Boolean(task),
                })
              const projectedPreset = session.projections.faceOf('agentPreset').getSnapshot()
              const confirmedPreset = selectedPresetBySession.get(sessionId)
              if (expectedPreset && projectedPreset !== expectedPreset && confirmedPreset !== expectedPreset) {
                throw new Error(translate('hbErrPresetUnconfirmed', { expected: expectedPreset }))
              }
              if (confirmedPreset && projectedPreset === confirmedPreset) {
                selectedPresetBySession.delete(sessionId)
              }
            }
            const requestedEffort = typeof options?.reasoningEffort === 'string' && options.reasoningEffort.trim()
              ? options.reasoningEffort.trim()
              : undefined
            const explicitTarget = parseExplicitModelTarget(options?.model)
            let provider = explicitTarget?.provider ?? ''
            let modelId = explicitTarget?.modelId ?? ''
            if (!explicitTarget && requestedEffort) {
              const catalogRes = await fetchRemoteModelCatalog()
              const def = normalizeHostModelDefault(catalogRes?.ok ? catalogRes.value?.default : null)
              if (def) {
                provider = def.provider
                modelId = def.model
              }
            }
            const remoteSession = getRemoteSession()
            if (provider && modelId && remoteSession && typeof remoteSession.selectModel === 'function') {
              const selected = await remoteSession.selectModel({
                sessionId,
                provider,
                model: modelId,
                ...(requestedEffort ? { reasoningEffort: requestedEffort } : {}),
              })
              if (!selected?.ok) {
                throw new Error(translate('hbErrModelSwitchFailed', {
                  provider,
                  modelId,
                  error: selected?.error?.message ?? translate('hbErrUnknownError'),
                }))
              }
            }
            if (Array.isArray(materials) && materials.length > 0) {
              throw new Error(translate('hbErrNoAttachments'))
            }
            const rawAttachments = Array.isArray(options?.attachments) ? options.attachments : []
            const uploadedRefs = []
            const promptAttachmentParts = []
            const metadataMarkers = []

            for (const att of rawAttachments) {
              if (!att || typeof att !== 'object') continue
              const mediaType = typeof att.mediaType === 'string' && ALLOWED_IMAGE_MEDIA_TYPES.has(att.mediaType.toLowerCase())
                ? att.mediaType.toLowerCase()
                : 'image/png'
              const isScreenInk = att.kind === SCREEN_INK_ATTACHMENT_KIND
              const snapshotId = typeof att.snapshotId === 'string' && att.snapshotId.trim()
                ? att.snapshotId.trim()
                : ''
              const fileName = isScreenInk && snapshotId
                ? buildScreenInkAttachmentFilename(snapshotId, mediaType)
                : (typeof att.name === 'string' && att.name.trim() ? att.name.trim() : 'attachment.png')

              if (isScreenInk && snapshotId && typeof fetchImpl === 'function' && options?.skipSnapshotPolicyCheck !== true) {
                const authRes = await fetchImpl(`${SCREEN_INK_API_BASE_PATH}/snapshot/authorize`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    snapshotId,
                    sessionId,
                    ...(typeof att.source === 'string' ? { source: att.source } : {}),
                    ...(Array.isArray(att.apps) ? { apps: att.apps } : {}),
                    ...(typeof att.displayId === 'string' ? { displayId: att.displayId } : {}),
                    ...(typeof att.capturedAt === 'string' ? { capturedAt: att.capturedAt } : {}),
                    ...(typeof att.strokeCount === 'number' ? { strokeCount: att.strokeCount } : {}),
                  }),
                })
                if (authRes && authRes.status !== 404) {
                  let authJson = null
                  try { authJson = await authRes.json() } catch { authJson = null }
                  if (authRes.status === 403 || authJson?.allowed === false || authJson?.decision === 'deny') {
                    const reason = authJson?.reason || 'read_policy_denied'
                    throw new Error(`Screen Ink snapshot blocked by ReadPolicyHook (${reason})`)
                  }
                }
              }

              const bytes = att.bytes instanceof Uint8Array
                ? att.bytes
                : decodeBase64ToBytes(att.dataBase64 ?? att.data)
              if (bytes.byteLength === 0) continue

              let staged = null
              const fileUploadSvc = getFileUpload()
              if (fileUploadSvc && typeof fileUploadSvc.uploadImage === 'function') {
                const body = typeof Blob === 'function' ? new Blob([bytes], { type: mediaType }) : bytes
                const uploadRes = await fileUploadSvc.uploadImage(sessionId, body, mediaType, fileName)
                if (uploadRes?.ok && uploadRes.value?.receiptId) {
                  staged = uploadRes.value
                } else if (uploadRes && uploadRes.ok === false) {
                  throw new Error(uploadRes.error?.message ?? 'Image attachment upload failed')
                }
              } else if (typeof fetchImpl === 'function') {
                const query = new URLSearchParams({ sessionId, mediaType, name: fileName })
                const uploadHttp = await fetchImpl(`${DSH_FILE_UPLOAD_PATH}?${query.toString()}`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/octet-stream' },
                  body: bytes,
                })
                if (uploadHttp?.ok) {
                  let parsed = null
                  try { parsed = await uploadHttp.json() } catch { parsed = null }
                  if (parsed?.ok && parsed.value?.receiptId) {
                    staged = parsed.value
                  } else if (parsed && parsed.ok === false) {
                    throw new Error(parsed.error?.message ?? 'Image attachment upload failed')
                  }
                }
              }

              if (staged?.receiptId) {
                if (staged.image) uploadedRefs.push(staged.image)
                promptAttachmentParts.push({ type: 'file', receiptId: staged.receiptId })
              } else {
                const data = typeof att.dataBase64 === 'string' && att.dataBase64.trim()
                  ? att.dataBase64.replace(/^data:[^;]+;base64,/i, '').trim()
                  : encodeBytesToBase64(bytes)
                promptAttachmentParts.push({ type: 'image', mediaType, data, name: fileName })
              }

              if (isScreenInk && snapshotId) {
                const marker = buildScreenInkMetadataMarker({
                  snapshotId,
                  source: att.source,
                  apps: att.apps,
                  capturedAt: att.capturedAt,
                  strokeCount: att.strokeCount,
                  keyframeId: att.keyframeId,
                })
                if (marker && !String(text).includes(snapshotId)) {
                  metadataMarkers.push(marker)
                }
              }
            }

            const outgoingText = metadataMarkers.length > 0
              ? (String(text).trim() ? `${String(text).trim()}\n${metadataMarkers.join('\n')}` : metadataMarkers.join('\n'))
              : text
            const submission = session.beginSubmission({ text: outgoingText, mode: 'queue', attachments: uploadedRefs })
            try {
              await beforePrompt(submission.requestId)
            } catch (error) {
              submission.abandon()
              throw error
            }
            if (task) {
              try {
                const admission = { ...task, ...(task.protocol === 'investigation.v1' ? { promptText: outgoingText } : {}) }
                const response = await fetchImpl('/thoughtdag/api/research-tasks/admit', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ ...admission, sessionId, requestId: submission.requestId }),
                })
                if (!response.ok) throw new Error(translate('hbErrResearchAdmitHttp', { status: response.status }))
              } catch (error) {
                submission.abandon()
                throw error
              }
            }
            const promptParts = [{ type: 'text', text: outgoingText }, ...promptAttachmentParts]
            const result = await session.prompt(promptParts, 'queue', undefined, submission.requestId)
            if (result.ok) {
              selectedPresetBySession.delete(sessionId)
              return { accepted: true }
            }
            const rejected = REJECTED_PROMPT_CODES.has(result.error.code)
            return { accepted: false, rejected, error: result.error.message }
          },
          answerApproval: async (key, callId, decision) => {
            if (released) throw new Error(translate('hbErrApprovalObserverReleased'))
            if (decision !== 'allowed-once' && decision !== 'rejected') throw new Error(translate('hbErrApprovalDecisionUnsupported'))
            const interaction = pending()
            if (!interaction || interaction.kind !== 'approval' || interaction.key !== key || interaction.callId !== callId || !interaction.answerable) {
              throw new Error(translate('hbErrApprovalExpired'))
            }
            await interaction.answer(decision)
          },
          answerQuestion: async (key, callId, answers) => {
            if (released) throw new Error(translate('hbErrQuestionObserverReleased'))
            const interaction = pending()
            const state = readQuestionSnapshot(interaction)
            if (
              !interaction
              || interaction.kind !== 'question'
              || interaction.sessionId !== sessionId
              || interaction.key !== key
              || interaction.callId !== callId
              || answeredQuestions.has(callId)
              || !isQuestionChannelAnswerable(state)
            ) {
              throw new Error(translate('hbErrQuestionAnswerExpired'))
            }
            answeredQuestions.add(callId)
            publish()
            try {
              await interaction.answer({ answers })
            } catch (error) {
              answeredQuestions.delete(callId)
              publish()
              throw error
            }
          },
          cancelQuestion: async (key, callId) => {
            if (released) throw new Error(translate('hbErrQuestionObserverReleased'))
            const interaction = pending()
            const state = readQuestionSnapshot(interaction)
            if (
              !interaction
              || interaction.kind !== 'question'
              || interaction.sessionId !== sessionId
              || interaction.key !== key
              || interaction.callId !== callId
              || answeredQuestions.has(callId)
              || !isQuestionChannelAnswerable(state)
            ) {
              throw new Error(translate('hbErrQuestionCancelExpired'))
            }
            answeredQuestions.add(callId)
            publish()
            try {
              if (typeof interaction.cancel === 'function') {
                await interaction.cancel()
              } else {
                const emptyAnswers = (interaction.questions ?? []).map(q => ({ id: q.id, selected: [] }))
                await interaction.answer({ answers: emptyAnswers, cancelled: true })
              }
            } catch (error) {
              answeredQuestions.delete(callId)
              publish()
              throw error
            }
          },
        }
      } catch (error) {
        if (rebindStatus) activeStatusObservers.delete(rebindStatus)
        offStatus?.()
        reference.release()
        throw error
      }
    },
  }

  const resolveWorkspaceSessionId = (workspaceId) => {
    const snapshot = workspaces?.list?.getSnapshot?.()
    const workspace = snapshot?.items?.find(item => item.workspaceId === workspaceId)
    if (!workspace) return null
    const cur = currentSession()
    if (cur && Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(cur.id)) return cur.id
    const byId = sessions?.list?.getSnapshot?.()?.byId ?? {}
    if (Array.isArray(workspace.sessionIds)) {
      const live = workspace.sessionIds.find(id => Boolean(byId[id]))
      if (live) return live
      if (workspace.sessionIds[0]) return workspace.sessionIds[0]
    }
    if (typeof workspace.path === 'string' && workspace.path) {
      const matchedSession = Object.values(byId).find(session => session && session.cwd === workspace.path)
      if (matchedSession?.id) return matchedSession.id
    }
    return null
  }

  const isWorkbenchPanelActive = () => {
    try {
      const panelInfo = layout?.panelInfo
      const snap = typeof panelInfo?.getSnapshot === 'function' ? panelInfo.getSnapshot() : panelInfo
      return snap?.activePanelId === workbenchPanelId
    } catch {
      return false
    }
  }

  const openWorkspacePreservingPanel = async (workspaceId) => {
    if (typeof workspaceId !== 'string' || !workspaceId.trim()) return
    const fn = uiWorkspace?.openWorkspace
    if (typeof fn !== 'function') return
    const keepWorkbench = isWorkbenchPanelActive()
    const promise = Promise.resolve(fn.call(uiWorkspace, workspaceId.trim()))
    if (keepWorkbench) {
      try { layout?.selectPanel?.(workbenchPanelId) } catch { /* host has no panel mode */ }
    }
    await promise
    if (keepWorkbench && !isWorkbenchPanelActive()) {
      try { layout?.selectPanel?.(workbenchPanelId) } catch { /* host has no panel mode */ }
    }
  }

  let nativeDefaultWorkspaceId = null
  let inFlightInitializeDefault = null
  const localWorkspaceListeners = new Set()

  const notifyLocalWorkspaceListeners = () => {
    for (const listener of [...localWorkspaceListeners]) {
      try { listener() } catch { /* isolate subscriber errors */ }
    }
  }

  const normalizeWorkspaceSummary = (item) => ({
    workspaceId: item.workspaceId,
    title: item.title,
    ...(typeof item.path === 'string' ? { path: item.path } : {}),
    sessionIds: [...(item.sessionIds ?? [])],
  })

  const resolveDefaultWorkspaceIdFromSnapshot = (snapshot) => {
    if (!snapshot || snapshot.phase !== 'ready' || snapshot.state === 'error') return null
    const items = Array.isArray(snapshot.items) ? snapshot.items : []
    const hasWorkspace = (id) => typeof id === 'string' && id.trim() !== '' && items.some(item => item?.workspaceId === id.trim())
    if (typeof snapshot.defaultWorkspaceId === 'string' && hasWorkspace(snapshot.defaultWorkspaceId)) {
      return snapshot.defaultWorkspaceId.trim()
    }
    if (nativeDefaultWorkspaceId && hasWorkspace(nativeDefaultWorkspaceId)) {
      return nativeDefaultWorkspaceId
    }
    const byDefaultDir = items.find(isDefaultWorkspaceEntry)
    if (byDefaultDir && typeof byDefaultDir.workspaceId === 'string' && byDefaultDir.workspaceId.trim()) {
      return byDefaultDir.workspaceId.trim()
    }
    return null
  }

  const researchMaterials = {
    listWorkspaces: () => {
      const snapshot = workspaces?.list?.getSnapshot?.()
      if (!snapshot || snapshot.phase !== 'ready' || snapshot.state === 'error') throw new Error(translate('hbErrWorkspacesUnavailable'))
      return snapshot.items.map(normalizeWorkspaceSummary)
    },
    getWorkspacesState: () => {
      const snapshot = workspaces?.list?.getSnapshot?.()
      if (!snapshot) return { phase: 'unavailable', items: [], defaultWorkspaceId: null }
      if (snapshot.state === 'error') return { phase: 'error', items: [], defaultWorkspaceId: null }
      if (snapshot.phase !== 'ready') return { phase: 'loading', items: [], defaultWorkspaceId: null }
      return {
        phase: 'ready',
        items: (snapshot.items ?? []).map(normalizeWorkspaceSummary),
        defaultWorkspaceId: resolveDefaultWorkspaceIdFromSnapshot(snapshot),
      }
    },
    getDefaultWorkspaceId: () => researchMaterials.getWorkspacesState().defaultWorkspaceId ?? null,
    initializeDefault: async (signal) => {
      if (inFlightInitializeDefault) {
        return inFlightInitializeDefault
      }
      const invoke = async () => {
        let raw = null
        if (typeof workspaces?.initializeDefault === 'function') {
          raw = await Promise.resolve(workspaces.initializeDefault(signal))
        } else {
          const remoteWorkspace = getRemoteWorkspace()
          if (remoteWorkspace && typeof remoteWorkspace.initializeDefault === 'function') {
            const res = await Promise.resolve(remoteWorkspace.initializeDefault(signal))
            if (res && typeof res === 'object' && 'ok' in res) {
              if (!res.ok) return null
              raw = res.value ?? null
            } else {
              raw = res ?? null
            }
          }
        }
        const ws = raw && typeof raw === 'object' && 'workspace' in raw ? raw.workspace : raw
        if (!ws || typeof ws.workspaceId !== 'string' || !ws.workspaceId.trim()) {
          return null
        }
        const normalized = normalizeWorkspaceSummary(ws)
        const changed = nativeDefaultWorkspaceId !== normalized.workspaceId
        nativeDefaultWorkspaceId = normalized.workspaceId
        if (changed) notifyLocalWorkspaceListeners()
        return normalized
      }
      const task = invoke().finally(() => {
        if (inFlightInitializeDefault === task) inFlightInitializeDefault = null
      })
      inFlightInitializeDefault = task
      return task
    },
    subscribeWorkspaces: (listener) => {
      if (typeof listener !== 'function') return () => {}
      localWorkspaceListeners.add(listener)
      const sub = workspaces?.list?.subscribe
      const unsubHost = typeof sub === 'function' ? sub.call(workspaces.list, listener) : () => {}
      return () => {
        localWorkspaceListeners.delete(listener)
        if (typeof unsubHost === 'function') unsubHost()
      }
    },
    pickDirectory: async () => {
      const picker = uiWorkspace?.pickDirectory
      if (typeof picker !== 'function') return null
      const picked = await Promise.resolve(picker.call(uiWorkspace))
      return typeof picked === 'string' && picked.trim() ? picked.trim() : null
    },
    createWorkspace: async (input) => {
      const rawPath = typeof input === 'string'
        ? input.trim()
        : (typeof input?.path === 'string' ? input.path.trim() : '')
      const rawTitle = typeof input === 'object' && input && typeof input.title === 'string' ? input.title.trim() : ''
      if (!rawPath) throw new Error(translate('hbErrWorkspacePathRequired'))
      const snap = workspaces?.list?.getSnapshot?.()
      const existing = (snap?.items ?? []).find(item => typeof item?.path === 'string' && item.path === rawPath)
      if (existing?.workspaceId) {
        await openWorkspacePreservingPanel(existing.workspaceId).catch(() => {})
        return { workspaceId: existing.workspaceId, path: existing.path, title: existing.title, existed: true }
      }
      if (typeof workspaces?.create !== 'function') throw new Error(translate('hbErrWorkspaceCreateUnsupported'))
      const created = await Promise.resolve(workspaces.create({ path: rawPath }))
      const workspaceId = created?.workspaceId
      if (typeof workspaceId !== 'string' || !workspaceId) {
        throw new Error(translate('hbErrWorkspaceCreateNoId'))
      }
      if (rawTitle && typeof workspaces?.rename === 'function' && created?.title !== rawTitle) {
        await Promise.resolve(workspaces.rename(workspaceId, rawTitle)).catch(() => {})
      }
      await openWorkspacePreservingPanel(workspaceId).catch(() => {})
      return { workspaceId, path: rawPath, title: rawTitle || created?.title, existed: false }
    },
    openWorkspace: async (workspaceId) => {
      await openWorkspacePreservingPanel(workspaceId)
    },
    listFileReferences: async (workspaceId, query = '') => {
      const remoteFileRefs = getRemoteFileRefs()
      if (!remoteFileRefs || typeof remoteFileRefs.list !== 'function') {
        return { available: false, reason: 'unavailable', items: [] }
      }
      const sessionId = resolveWorkspaceSessionId(workspaceId)
      if (!sessionId) {
        return { available: false, reason: 'no-session', items: [] }
      }
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(4000)
          : undefined
        const res = await remoteFileRefs.list(sessionId, String(query ?? ''), signal)
        const raw = res?.ok ? res.value : Array.isArray(res) ? res : []
        const items = raw
          .filter(item => item && typeof item.path === 'string')
          .map(item => ({ path: item.path, kind: item.kind === 'directory' ? 'directory' : 'file' }))
        return { available: true, items }
      } catch {
        return { available: false, reason: 'error', items: [] }
      }
    },
    findWorkspaceMatches: async (workspaceId, name, isDirectory = false) => {
      const listed = await researchMaterials.listFileReferences(workspaceId, name)
      if (!listed.available) {
        return { status: 'unmatched', candidates: [], ...(listed.reason ? { reason: listed.reason } : {}) }
      }
      return matchWorkspaceFileReferences(listed.items, name, isDirectory)
    },
  }

  const renameSession = async (sessionId, title) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    const nextTitle = typeof title === 'string' ? title.trim() : ''
    if (!sid) throw new Error(translate('hbErrMissingSessionId'))
    if (!nextTitle) throw new Error(translate('renameFailed'))
    if (typeof sessions?.using !== 'function') {
      const error = new Error(translate('hostMissingSessionRename'))
      error.code = 'HOST_SESSION_RENAME_UNSUPPORTED'
      error.unsupported = true
      throw error
    }
    const result = await sessions.using(
      sid,
      { source: 'workspaceOperation' },
      (reference) => reference.binding.session.rename(nextTitle),
    )
    if (result === null || result === undefined || result.ok !== true) {
      throw new Error(result?.error?.message ?? translate('renameFailed'))
    }
  }

  const getLocale = () => {
    try {
      const snapshot = typeof locale?.getLocale === 'function'
        ? locale.getLocale()
        : (typeof locale?.getSnapshot === 'function' ? locale.getSnapshot() : locale?.snapshot)
      return normalizeHostWorkbenchLocale(snapshot?.active ?? snapshot)
    } catch {
      return null
    }
  }

  const setLocale = (nextLocale) => {
    const normalized = normalizeHostWorkbenchLocale(nextLocale)
    if (!normalized || typeof locale?.setLocale !== 'function') return false
    try {
      locale.setLocale(normalized)
      return true
    } catch {
      return false
    }
  }

  const subscribeLocale = (listener) => {
    if (typeof listener !== 'function') return () => {}
    let active = true
    let lastLocale = getLocale()
    const notify = (candidate) => {
      if (!active) return
      const next = normalizeHostWorkbenchLocale(candidate) ?? getLocale()
      if (!next || next === lastLocale) return
      lastLocale = next
      listener(next)
    }
    const disposers = []
    if (typeof onLocaleChange === 'function') {
      try {
        const off = onLocaleChange((snapshot) => notify(snapshot?.active ?? snapshot))
        if (typeof off === 'function') disposers.push(off)
      } catch { /* ignore */ }
    }
    if (typeof locale?.subscribe === 'function') {
      try {
        const off = locale.subscribe(() => notify(null))
        if (typeof off === 'function') disposers.push(off)
      } catch { /* ignore */ }
    }
    return () => {
      if (!active) return
      active = false
      for (const off of disposers) {
        try { off() } catch { /* ignore */ }
      }
    }
  }

  // ── Controlled Computer Use (CUA) Client Bridge (ADR-0040 §4 / #311) ────────
  const cuaListeners = new Set()
  const cuaSessionWatchers = new Map()
  const cuaStreamedAppsBySession = new Map()
  const cuaApprovalSeenAt = new Map()
  let cuaHostActiveApps = []
  let cuaAllowedApps = []
  let cuaBlockedApps = []
  let cuaPersistentAvailable = false
  let cuaSystemStatus = null
  let cuaAvailable = false
  let cuaLoading = false
  let cuaError = null
  let cuaStatusSub = null
  let cuaStatusBoundSource = null
  let cuaPendingInteractionsSub = null

  const unwrapRemoteValue = (res) => {
    if (res && typeof res === 'object' && 'ok' in res) {
      if (!res.ok) {
        const msg = res.error?.message ?? 'CUA remote call failed'
        throw new Error(msg)
      }
      return res.value
    }
    return res
  }

  const collectCuaPendingApprovals = () => {
    const byKey = new Map()
    const ingestInteraction = (sessionId, interaction) => {
      if (!interaction || typeof interaction !== 'object') return
      const cuaApproval = classifyCuaPendingInteraction(interaction)
      if (!cuaApproval) return
      const question = readQuestionSnapshot(interaction)
      const answerable = question
        ? isQuestionChannelAnswerable(question)
        : interaction.answerable === true
      if (!answerable) return
      const sid = typeof interaction.sessionId === 'string' && interaction.sessionId.trim()
        ? interaction.sessionId.trim()
        : sessionId
      const key = typeof interaction.key === 'string' && interaction.key.trim()
        ? interaction.key.trim()
        : `${cuaApproval.approvalType}:${sid}:${interaction.callId ?? ''}`
      if (!cuaApprovalSeenAt.has(key)) {
        cuaApprovalSeenAt.set(key, Date.now())
      }
      byKey.set(key, {
        key,
        kind: interaction.kind === 'question' ? 'question' : 'approval',
        approvalType: cuaApproval.approvalType,
        sessionId: sid,
        appName: cuaApproval.appName,
        toolName: cuaApproval.toolName,
        callId: typeof interaction.callId === 'string' ? interaction.callId : null,
        reason: typeof interaction.reason === 'string' && interaction.reason.trim()
          ? interaction.reason.trim()
          : (interaction.questions?.[0]?.question ?? null),
        createdAt: cuaApprovalSeenAt.get(key) ?? Date.now(),
      })
    }

    const statusSrc = resolveSessionStatusSource()
    if (statusSrc) {
      try {
        const map = statusSrc.getSnapshot?.()
        if (map && typeof map.entries === 'function') {
          for (const [sid, entry] of map.entries()) {
            ingestInteraction(sid, entry?.pendingInteraction)
          }
        }
      } catch { /* ignore */ }
    }

    try {
      const pendingMap = uiSession?.pendingInteractions?.getSnapshot?.()
      if (pendingMap && typeof pendingMap.entries === 'function') {
        for (const [sid, interaction] of pendingMap.entries()) {
          ingestInteraction(sid, interaction)
        }
      }
    } catch { /* ignore */ }

    for (const key of [...cuaApprovalSeenAt.keys()]) {
      if (!byKey.has(key)) cuaApprovalSeenAt.delete(key)
    }

    return [...byKey.values()].sort((a, b) => (a.createdAt - b.createdAt) || a.key.localeCompare(b.key))
  }

  const mergeActiveCuaApps = () => {
    const byKey = new Map()
    for (const app of cuaHostActiveApps) {
      if (!app || typeof app.sessionId !== 'string' || typeof app.appId !== 'string') continue
      byKey.set(`${app.sessionId}:${app.appId}`, { ...app })
    }
    for (const [sessionId, apps] of cuaStreamedAppsBySession.entries()) {
      for (const app of apps ?? []) {
        if (!app || typeof app.appId !== 'string') continue
        byKey.set(`${sessionId}:${app.appId}`, {
          sessionId,
          appId: app.appId,
          appName: typeof app.appName === 'string' && app.appName.trim() ? app.appName.trim() : app.appId,
          lastUsedAt: Number.isFinite(app.lastUsedAt) ? app.lastUsedAt : 0,
          status: app.status === 'running' || app.status === 'done' ? app.status : 'inactive',
        })
      }
    }
    return [...byKey.values()].sort((a, b) => (b.lastUsedAt - a.lastUsedAt) || a.appName.localeCompare(b.appName))
  }

  const buildCuaSnapshot = () => {
    const remoteCua = getRemoteCuaAccess()
    return Object.freeze({
      available: Boolean(remoteCua) || cuaAvailable,
      // Permanently hard-locked read-only policy (ADR-0040 §1)
      blockSystemInput: true,
      systemInputWritable: false,
      activeApps: Object.freeze(mergeActiveCuaApps()),
      pendingApprovals: Object.freeze(collectCuaPendingApprovals()),
      allowedApps: Object.freeze([...cuaAllowedApps]),
      blockedApps: Object.freeze([...cuaBlockedApps]),
      persistentAvailable: cuaPersistentAvailable,
      systemStatus: cuaSystemStatus,
      loading: cuaLoading,
      error: cuaError,
    })
  }

  let cuaCachedSnapshot = buildCuaSnapshot()

  const emitCuaSnapshot = () => {
    cuaCachedSnapshot = buildCuaSnapshot()
    for (const listener of [...cuaListeners]) {
      try { listener() } catch { /* isolate subscriber errors */ }
    }
  }

  const rebindCuaStatusWatchers = () => {
    if (cuaListeners.size === 0) {
      if (cuaStatusSub) {
        try { cuaStatusSub() } catch { /* ignore */ }
        cuaStatusSub = null
        cuaStatusBoundSource = null
      }
      if (cuaPendingInteractionsSub) {
        try { cuaPendingInteractionsSub() } catch { /* ignore */ }
        cuaPendingInteractionsSub = null
      }
      return
    }
    const nextSrc = resolveSessionStatusSource()
    if (nextSrc !== cuaStatusBoundSource) {
      try { cuaStatusSub?.() } catch { /* ignore */ }
      cuaStatusSub = null
      cuaStatusBoundSource = nextSrc
      if (cuaStatusBoundSource && typeof cuaStatusBoundSource.subscribe === 'function') {
        cuaStatusSub = cuaStatusBoundSource.subscribe(() => { emitCuaSnapshot() })
      }
    }
    if (!cuaPendingInteractionsSub && typeof uiSession?.pendingInteractions?.subscribe === 'function') {
      try {
        cuaPendingInteractionsSub = uiSession.pendingInteractions.subscribe(() => { emitCuaSnapshot() })
      } catch { /* ignore */ }
    }
    emitCuaSnapshot()
  }

  activeStatusObservers.add(rebindCuaStatusWatchers)

  const normalizeGrantList = (raw) => (
    Array.isArray(raw)
      ? raw
        .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
        .map((item) => ({
          id: item.id,
          name: item.name,
          ...(typeof item.executablePath === 'string' ? { executablePath: item.executablePath } : {}),
          ...(typeof item.iconPath === 'string' ? { iconPath: item.iconPath } : {}),
        }))
      : []
  )

  const cua = {
    getSnapshot: () => {
      if (cuaListeners.size === 0) {
        cuaCachedSnapshot = buildCuaSnapshot()
      }
      return cuaCachedSnapshot
    },
    subscribe: (listener) => {
      if (typeof listener !== 'function') return () => {}
      const wasEmpty = cuaListeners.size === 0
      cuaListeners.add(listener)
      if (wasEmpty) {
        rebindCuaStatusWatchers()
      }
      return () => {
        cuaListeners.delete(listener)
        if (cuaListeners.size === 0) {
          rebindCuaStatusWatchers()
        }
      }
    },
    watchSessionApps: (sessionId) => {
      const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (!sid) return () => {}
      const existing = cuaSessionWatchers.get(sid)
      if (existing) {
        existing.refs += 1
        return () => {
          existing.refs -= 1
          if (existing.refs <= 0) {
            existing.stop()
            cuaSessionWatchers.delete(sid)
            cuaStreamedAppsBySession.delete(sid)
            emitCuaSnapshot()
          }
        }
      }
      const ac = typeof AbortController === 'function' ? new AbortController() : null
      let stopped = false
      const entry = {
        refs: 1,
        stop: () => {
          stopped = true
          ac?.abort()
        },
      }
      cuaSessionWatchers.set(sid, entry)
      const remoteCua = getRemoteCuaAccess()
      if (remoteCua && typeof remoteCua.sessionApps === 'function') {
        void (async () => {
          try {
            const iterable = remoteCua.sessionApps(sid, ac?.signal)
            for await (const apps of iterable) {
              if (stopped || ac?.signal?.aborted) break
              cuaStreamedAppsBySession.set(sid, Array.isArray(apps) ? apps : [])
              emitCuaSnapshot()
            }
          } catch {
            /* stream ended or aborted */
          }
        })()
      }
      return () => {
        entry.refs -= 1
        if (entry.refs <= 0) {
          entry.stop()
          cuaSessionWatchers.delete(sid)
          cuaStreamedAppsBySession.delete(sid)
          emitCuaSnapshot()
        }
      }
    },
    refresh: async () => {
      cuaLoading = true
      cuaError = null
      emitCuaSnapshot()
      try {
        const remoteCua = getRemoteCuaAccess()
        if (remoteCua) {
          cuaAvailable = true
          const [appsRes, sysRes] = await Promise.allSettled([
            typeof remoteCua.applications === 'function' ? remoteCua.applications() : Promise.resolve(null),
            typeof remoteCua.systemStatus === 'function' ? remoteCua.systemStatus() : Promise.resolve(null),
          ])
          if (appsRes.status === 'fulfilled' && appsRes.value !== null) {
            const appsState = unwrapRemoteValue(appsRes.value)
            cuaAllowedApps = normalizeGrantList(appsState?.allowedApps)
            cuaBlockedApps = normalizeGrantList(appsState?.blockedApps)
            cuaPersistentAvailable = Boolean(appsState?.persistentAvailable)
          }
          if (sysRes.status === 'fulfilled' && sysRes.value !== null) {
            cuaSystemStatus = unwrapRemoteValue(sysRes.value) ?? null
          }
        }
        if (typeof fetchImpl === 'function') {
          try {
            const res = await fetchImpl('/thoughtdag/api/cua/status', { method: 'GET' })
            if (res?.ok) {
              const data = await res.json()
              if (data && typeof data === 'object') {
                if (typeof data.available === 'boolean' && !remoteCua) {
                  cuaAvailable = data.available
                }
                if (Array.isArray(data.activeApps)) {
                  cuaHostActiveApps = data.activeApps
                }
                if (!remoteCua && data.applications) {
                  cuaAllowedApps = normalizeGrantList(data.applications.allowedApps)
                  cuaBlockedApps = normalizeGrantList(data.applications.blockedApps)
                  cuaPersistentAvailable = Boolean(data.applications.persistentAvailable)
                }
                if (!remoteCua && data.systemStatus !== undefined) {
                  cuaSystemStatus = data.systemStatus ?? null
                }
              }
            }
          } catch { /* host route optional in minimal mocks */ }
        }
      } catch (error) {
        cuaError = error instanceof Error ? error.message : String(error)
      } finally {
        cuaLoading = false
        emitCuaSnapshot()
      }
      return cuaCachedSnapshot
    },
    revoke: async (appId) => {
      const id = typeof appId === 'string' ? appId.trim() : ''
      if (!id) return { ok: false, revokedIds: [] }
      const remoteCua = getRemoteCuaAccess()
      if (remoteCua && typeof remoteCua.revoke === 'function') {
        unwrapRemoteValue(await remoteCua.revoke(id))
      } else if (typeof fetchImpl === 'function') {
        const res = await fetchImpl('/thoughtdag/api/cua/revoke', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appId: id }),
        })
        if (!res?.ok) throw new Error(`revoke failed (${res?.status ?? 'error'})`)
      }
      cuaAllowedApps = cuaAllowedApps.filter((item) => item.id !== id)
      cuaHostActiveApps = cuaHostActiveApps.map((item) => (
        item.appId === id ? { ...item, status: 'inactive' } : item
      ))
      for (const [sid, list] of cuaStreamedAppsBySession.entries()) {
        cuaStreamedAppsBySession.set(
          sid,
          list.map((item) => (item.appId === id ? { ...item, status: 'inactive' } : item)),
        )
      }
      emitCuaSnapshot()
      return { ok: true, revokedIds: [id] }
    },
    revokeAll: async () => {
      const targetIds = new Set()
      for (const app of cuaAllowedApps) targetIds.add(app.id)
      for (const app of mergeActiveCuaApps()) {
        if (app.status !== 'inactive') targetIds.add(app.appId)
      }
      const remoteCua = getRemoteCuaAccess()
      if (remoteCua && typeof remoteCua.applications === 'function') {
        try {
          const appsState = unwrapRemoteValue(await remoteCua.applications())
          for (const app of normalizeGrantList(appsState?.allowedApps)) {
            targetIds.add(app.id)
          }
        } catch { /* best-effort */ }
      }
      const revokedIds = []
      const failedIds = []
      if (remoteCua && typeof remoteCua.revoke === 'function') {
        for (const id of targetIds) {
          try {
            unwrapRemoteValue(await remoteCua.revoke(id))
            revokedIds.push(id)
          } catch {
            failedIds.push(id)
          }
        }
      }
      if (typeof fetchImpl === 'function') {
        try {
          const res = await fetchImpl('/thoughtdag/api/cua/revoke', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ all: true }),
          })
          if (res?.ok) {
            const body = await res.json()
            for (const id of Array.isArray(body?.revokedIds) ? body.revokedIds : []) {
              if (!revokedIds.includes(id)) revokedIds.push(id)
            }
          }
        } catch { /* best-effort */ }
      }
      cuaAllowedApps = []
      cuaHostActiveApps = cuaHostActiveApps.map((item) => ({ ...item, status: 'inactive' }))
      for (const [sid, list] of cuaStreamedAppsBySession.entries()) {
        cuaStreamedAppsBySession.set(sid, list.map((item) => ({ ...item, status: 'inactive' })))
      }
      emitCuaSnapshot()
      return { ok: failedIds.length === 0, revokedIds, failedIds }
    },
    openSettings: async (permission, localeCode = 'zh') => {
      if (!ALLOWED_CUA_PERMISSION_TARGETS.has(permission)) return false
      const normalizedLocale = localeCode === 'en' ? 'en' : 'zh'
      const remoteCua = getRemoteCuaAccess()
      if (remoteCua && typeof remoteCua.openSettings === 'function') {
        unwrapRemoteValue(await remoteCua.openSettings(permission, normalizedLocale))
        return true
      }
      if (typeof fetchImpl === 'function') {
        const res = await fetchImpl('/thoughtdag/api/cua/open-settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ permission, locale: normalizedLocale }),
        })
        return Boolean(res?.ok)
      }
      return false
    },
    requestPermission: async (permission, localeCode = 'zh') => {
      if (!ALLOWED_CUA_PERMISSION_TARGETS.has(permission)) return null
      const normalizedLocale = localeCode === 'en' ? 'en' : 'zh'
      const remoteCua = getRemoteCuaAccess()
      if (remoteCua && typeof remoteCua.requestPermission === 'function') {
        const nextStatus = unwrapRemoteValue(await remoteCua.requestPermission(permission, normalizedLocale))
        cuaSystemStatus = nextStatus ?? null
        emitCuaSnapshot()
        return cuaSystemStatus
      }
      if (typeof fetchImpl === 'function') {
        const res = await fetchImpl('/thoughtdag/api/cua/request-permission', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ permission, locale: normalizedLocale }),
        })
        if (res?.ok) {
          const data = await res.json()
          cuaSystemStatus = data?.systemStatus ?? null
          emitCuaSnapshot()
          return cuaSystemStatus
        }
      }
      return null
    },
  }

  const syncCuaAccess = () => {
    cuaAvailable = Boolean(getRemoteCuaAccess())
    emitCuaSnapshot()
  }

  const hostApi = {
    openSession,
    currentSession,
    renameSession,
    canvasExecution,
    researchMaterials,
    cua,
    getLocale,
    setLocale,
    subscribeLocale,
    openWorkbench: () => layout?.selectPanel?.(workbenchPanelId),
    openModelConnection: (options) => openModelConnectionImpl(options),
    getModelConnectionSummary: () => readModelConnectionSummaryImpl(),
  }

  return {
    currentSession,
    openSession,
    renameSession,
    getLocale,
    setLocale,
    subscribeLocale,
    isWorkbenchPanelActive,
    openWorkspacePreservingPanel,
    resolveWorkspaceSessionId,
    canvasExecution,
    researchMaterials,
    cua,
    hostApi,
    bindModelConnection,
    syncSessionStatus,
    syncCuaAccess,
  }
}
