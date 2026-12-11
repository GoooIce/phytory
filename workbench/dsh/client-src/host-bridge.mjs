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
} from './sidebar-locale.mjs'

export { BUILTIN_PRESET_ZH }

export const WORKBENCH_PANEL_ID = 'native-workbench'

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

export function collectProtocolPresets(extensions) {
  const map = {}
  for (const ext of Array.isArray(extensions) ? extensions : []) {
    if (!ext || typeof ext !== 'object' || !ext.protocolPresets || typeof ext.protocolPresets !== 'object') continue
    for (const [key, val] of Object.entries(ext.protocolPresets)) {
      if (typeof val === 'string' && val.trim()) map[key] = val.trim()
    }
  }
  return map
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
    ...(typeof skill.domainPackId === 'string' ? { domainPackId: skill.domainPackId } : {}),
    ...(typeof skill.presetId === 'string' ? { presetId: skill.presetId } : {}),
    ...(typeof skill.skillMounting === 'string' ? { skillMounting: skill.skillMounting } : {}),
    ...(typeof skill.group === 'string' ? { group: skill.group } : {}),
    ...(typeof skill.groupLabel === 'string' ? { groupLabel: skill.groupLabel } : {}),
    ...(typeof skill.routeSummary === 'string' ? { routeSummary: skill.routeSummary } : {}),
    ...(Array.isArray(skill.requiredDatasetSlots) ? { requiredDatasetSlots: skill.requiredDatasetSlots } : {}),
    ...(typeof skill.datasetReady === 'boolean' ? { datasetReady: skill.datasetReady } : {}),
    ...(typeof skill.disabled === 'boolean' ? { disabled: skill.disabled } : {}),
    ...(Array.isArray(skill.missingDatasetSlots) ? { missingDatasetSlots: skill.missingDatasetSlots } : {}),
    ...(typeof skill.guidanceRoute === 'string' ? { guidanceRoute: skill.guidanceRoute } : {}),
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
    getRemoteSession = () => null,
    getRemotePresets = () => null,
    getRemoteSkills = () => null,
    getRemoteFileRefs = () => null,
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    tWorkbench = null,
    workbenchPanelId = WORKBENCH_PANEL_ID,
  } = adapter

  const translate = (key, params = {}) => {
    const resolved = typeof tWorkbench === 'function' ? tWorkbench(key) : WORKBENCH_LOCALE_DICTS.zh[key]
    const template = resolved && resolved !== key ? resolved : (WORKBENCH_LOCALE_DICTS.zh[key] ?? key)
    return formatWorkbenchText(() => template, key, params)
  }

  let cachedDomainExtensions = null
  let pendingDomainExtensions = null
  const selectedPresetBySession = new Map()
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

  const loadDomainExtensions = async () => {
    if (cachedDomainExtensions) return cachedDomainExtensions
    if (pendingDomainExtensions) return pendingDomainExtensions
    if (typeof fetchImpl !== 'function') {
      cachedDomainExtensions = { extensions: [], domainModes: [], quickTasksByPreset: {}, protocolPresets: {} }
      return cachedDomainExtensions
    }
    pendingDomainExtensions = (async () => {
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(4000)
          : undefined
        const res = await fetchImpl('/thoughtdag/api/workbench/extensions', {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        })
        if (res?.ok) {
          const payload = await res.json().catch(() => null)
          const extensions = Array.isArray(payload?.extensions) ? payload.extensions : []
          const domainModes = Array.isArray(payload?.domainModes) ? payload.domainModes : []
          const quickTasksByPreset = payload?.quickTasksByPreset && typeof payload.quickTasksByPreset === 'object'
            ? payload.quickTasksByPreset
            : {}
          cachedDomainExtensions = {
            extensions,
            domainModes,
            quickTasksByPreset,
            protocolPresets: collectProtocolPresets(extensions),
          }
          return cachedDomainExtensions
        }
      } catch { /* best-effort fallback */ }
      cachedDomainExtensions = { extensions: [], domainModes: [], quickTasksByPreset: {}, protocolPresets: {} }
      return cachedDomainExtensions
    })().finally(() => { pendingDomainExtensions = null })
    return pendingDomainExtensions
  }

  const canvasExecution = {
    getRegisteredPresets: async () => {
      const extState = await loadDomainExtensions()
      const presets = await canvasExecution.listPresets()
      return {
        extensions: extState.extensions,
        protocolPresets: extState.protocolPresets,
        presets,
      }
    },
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
        const remoteSession = getRemoteSession()
        if (remoteSession && typeof remoteSession.modelCatalog === 'function') {
          const res = await remoteSession.modelCatalog()
          if (res?.ok && Array.isArray(res.value?.groups)) {
            return normalizeModelCatalogResponse(res.value)
          }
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
      const workspaceId = typeof input === 'object' && input !== null && typeof input.workspaceId === 'string' && input.workspaceId.trim()
        ? input.workspaceId.trim()
        : undefined
      const agentPreset = typeof input === 'object' && input !== null && typeof input.agentPreset === 'string' && input.agentPreset.trim()
        ? input.agentPreset.trim()
        : undefined

      if (typeof fetchImpl === 'function') {
        try {
          const params = new URLSearchParams()
          if (workspaceId) params.set('workspaceId', workspaceId)
          if (sessionId) params.set('sessionId', sessionId)
          if (agentPreset) params.set('agentPreset', agentPreset)
          const qs = params.toString()
          const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(4000)
            : undefined
          const response = await fetchImpl(`/thoughtdag/api/skills${qs ? `?${qs}` : ''}`, {
            method: 'GET',
            credentials: 'same-origin',
            ...(signal ? { signal } : {}),
          })
          if (response.ok) {
            const payload = await response.json().catch(() => null)
            if (Array.isArray(payload?.skills)) {
              return payload.skills
                .filter(skill => skill && typeof skill.name === 'string' && skill.name.trim())
                .map(normalizeHostSkill)
            }
          }
        } catch { /* fall back to remote.skills */ }
      }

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
      const extState = await loadDomainExtensions()
      const preset = resolvePresetForCreate(options, extState.protocolPresets)
      const cwd = typeof options?.cwd === 'string' && options.cwd.trim() ? options.cwd.trim() : undefined
      return sessions.create({
        ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {}),
        ...(cwd ? { cwd } : {}),
        ...(preset ? { agentPreset: preset } : {}),
      })
    },
    streamEvents: async (sessionId, options = {}) => {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, events: [], nextSeq: 0, totalTokens: 0, smartZone: 'normal' }
      }
      const sid = sessionId.trim()
      const since = typeof options?.since === 'number' && Number.isFinite(options.since) && options.since >= 0
        ? Math.floor(options.since)
        : 0
      const response = await fetchImpl(`/thoughtdag/api/session-events/${encodeURIComponent(sid)}?since=${since}`, {
        method: 'GET',
        credentials: 'same-origin',
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload) {
        return {
          ok: false,
          status: response.status,
          events: [],
          nextSeq: since,
          totalTokens: 0,
          smartZone: 'normal',
          error: payload?.error ?? translate('hbErrStreamEventsHttp', { status: response.status }),
        }
      }
      return { ok: true, ...payload }
    },
    subagents: {
      list: async () => {
        const response = await fetchImpl('/thoughtdag/api/subagents', { method: 'GET', credentials: 'same-origin' })
        const payload = await response.json().catch(() => null)
        if (!response.ok || !payload) throw new Error(payload?.error ?? translate('hbErrSubagentsListHttp', { status: response.status }))
        return payload
      },
      dispatch: async (input) => {
        const response = await fetchImpl('/thoughtdag/api/subagents/dispatch', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input ?? {}),
        })
        const payload = await response.json().catch(() => null)
        if (!response.ok || !payload) {
          const err = new Error(payload?.error ?? translate('hbErrSubagentsDispatchHttp', { status: response.status }))
          if (payload?.code) err.code = payload.code
          throw err
        }
        return payload
      },
      status: async (jobId) => {
        const response = await fetchImpl(`/thoughtdag/api/subagents/${encodeURIComponent(String(jobId ?? ''))}`, {
          method: 'GET',
          credentials: 'same-origin',
        })
        const payload = await response.json().catch(() => null)
        if (!response.ok || !payload) throw new Error(payload?.error ?? translate('hbErrSubagentsStatusHttp', { status: response.status }))
        return payload
      },
      cancel: async (jobId) => {
        const response = await fetchImpl(`/thoughtdag/api/subagents/${encodeURIComponent(String(jobId ?? ''))}/cancel`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
        const payload = await response.json().catch(() => null)
        if (!response.ok || !payload) return { ok: false, error: payload?.error ?? translate('hbErrSubagentsCancelHttp', { status: response.status }) }
        return payload
      },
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
      try {
        const binding = await reference.ready
        const session = binding.session
        const pending = () => uiSession.sessionStatus.getSnapshot().get(sessionId)?.pendingInteraction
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
          const question = interaction?.kind === 'question' ? interaction.getSnapshot?.() : undefined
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
                toolName: interaction.toolName ?? null,
                callId: interaction.callId ?? null,
                reason: interaction.reason ?? null,
                answerable: question
                  ? !question.closed && question.state === 'open' && question.channel === 'waterfall' && !answeredQuestions.has(interaction.callId)
                  : interaction.answerable === true,
                ...(question ? { questions: interaction.questions, questionState: question.state } : {}),
              }
              : null,
          })
        }
        const offSession = session.subscribe(publish)
        const offStatus = uiSession.sessionStatus.subscribe(publish)
        const offEvents = binding.eventSource?.subscribe(publish)
        let released = false
        publish()
        return {
          release: () => {
            if (released) return
            released = true
            offSession()
            offStatus()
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
              const extState = cachedDomainExtensions ?? (task?.protocol ? await loadDomainExtensions() : null)
              const expectedPreset = options?.agentPreset
                ?? resolvePresetForCreate({
                  protocol: task?.protocol,
                  compareExplanations: task?.compareExplanations,
                  researchTask: Boolean(task),
                }, extState?.protocolPresets)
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
              const remoteSession = getRemoteSession()
              if (remoteSession && typeof remoteSession.modelCatalog === 'function') {
                const catalogRes = await remoteSession.modelCatalog()
                const def = normalizeHostModelDefault(catalogRes?.ok ? catalogRes.value?.default : null)
                if (def) {
                  provider = def.provider
                  modelId = def.model
                }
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
            const submission = session.beginSubmission({ text, mode: 'queue', attachments: [] })
            try {
              await beforePrompt(submission.requestId)
            } catch (error) {
              submission.abandon()
              throw error
            }
            if (task) {
              try {
                const admission = { ...task, ...(task.protocol === 'investigation.v1' ? { promptText: text } : {}) }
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
            const result = await session.prompt([{ type: 'text', text }], 'queue', undefined, submission.requestId)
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
            const state = interaction?.getSnapshot?.()
            if (
              !interaction
              || interaction.kind !== 'question'
              || interaction.sessionId !== sessionId
              || interaction.key !== key
              || interaction.callId !== callId
              || answeredQuestions.has(callId)
              || state?.closed
              || state?.state !== 'open'
              || state?.channel !== 'waterfall'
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
            const state = interaction?.getSnapshot?.()
            if (
              !interaction
              || interaction.kind !== 'question'
              || interaction.sessionId !== sessionId
              || interaction.key !== key
              || interaction.callId !== callId
              || answeredQuestions.has(callId)
              || state?.closed
              || state?.state !== 'open'
              || state?.channel !== 'waterfall'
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

  const researchMaterials = {
    listWorkspaces: () => {
      const snapshot = workspaces?.list?.getSnapshot?.()
      if (!snapshot || snapshot.phase !== 'ready' || snapshot.state === 'error') throw new Error(translate('hbErrWorkspacesUnavailable'))
      return snapshot.items.map(item => ({
        workspaceId: item.workspaceId,
        title: item.title,
        ...(typeof item.path === 'string' ? { path: item.path } : {}),
        sessionIds: [...item.sessionIds],
      }))
    },
    getWorkspacesState: () => {
      const snapshot = workspaces?.list?.getSnapshot?.()
      if (!snapshot) return { phase: 'unavailable', items: [] }
      if (snapshot.state === 'error') return { phase: 'error', items: [] }
      if (snapshot.phase !== 'ready') return { phase: 'loading', items: [] }
      return {
        phase: 'ready',
        items: (snapshot.items ?? []).map(item => ({
          workspaceId: item.workspaceId,
          title: item.title,
          ...(typeof item.path === 'string' ? { path: item.path } : {}),
          sessionIds: [...(item.sessionIds ?? [])],
        })),
      }
    },
    subscribeWorkspaces: (listener) => {
      if (typeof listener !== 'function') return () => {}
      const sub = workspaces?.list?.subscribe
      return typeof sub === 'function' ? sub.call(workspaces.list, listener) : () => {}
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

  const hostApi = {
    openSession,
    currentSession,
    renameSession,
    canvasExecution,
    researchMaterials,
    subagents: canvasExecution.subagents,
    openWorkbench: () => layout?.selectPanel?.(workbenchPanelId),
    openModelConnection: (options) => openModelConnectionImpl(options),
    getModelConnectionSummary: () => readModelConnectionSummaryImpl(),
  }

  return {
    currentSession,
    openSession,
    renameSession,
    isWorkbenchPanelActive,
    openWorkspacePreservingPanel,
    loadDomainExtensions,
    resolveWorkspaceSessionId,
    canvasExecution,
    researchMaterials,
    hostApi,
    bindModelConnection,
  }
}
