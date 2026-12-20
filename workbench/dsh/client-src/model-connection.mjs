/**
 * ADR-0014 Model Connection controller & UI module.
 *
 * Exports pure Magpie URL/key/protocol/model-merge validators, loopback OAuth
 * origin/theme helpers, the injectable `createModelConnectionController(adapter)`
 * state machine, and `createModelConnectionComponents(...)` for Cordis slots.
 */

import { createFloatingPopover } from './floating-popover.mjs'

export const MAGPIE_ROUTE_ID = 'magpie'
export const MAGPIE_DEFAULT_KEY_REF = 'MAGPIE_API_KEY'
export const MAGPIE_OWNED_KEY_REFS = new Set(['MAGPIE_API_KEY', 'MAGPIE_GATEWAY_KEY'])
export const MAGPIE_PROTOCOLS = Object.freeze(['openai-completions', 'openai-responses', 'anthropic-messages'])
export const MAGPIE_CREDENTIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
export const MAGPIE_PRINTABLE_ASCII_RE = /^[\x21-\x7E]+$/
export const MAGPIE_ENV_LINE_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
export const ACCOUNT_CLIENT_VERSION = '0.3.0-rc.4'
export const WAITING_ACCOUNT_PHASES = new Set(['initializing', 'waiting-browser', 'exchanging', 'committing'])

export function describeError(error) {
  if (error instanceof Error) return error.message
  if (error !== null && typeof error === 'object' && typeof error.message === 'string') return error.message
  return String(error)
}

export function resolveAccountCallbackOrigin({ streamBaseUrl = null, locationOrigin = null } = {}) {
  if (typeof streamBaseUrl === 'string' && streamBaseUrl.trim()) {
    try {
      const parsed = new URL(streamBaseUrl)
      if (
        parsed.protocol === 'http:'
        && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
      ) {
        return parsed.origin
      }
    } catch { /* fall through */ }
  }
  return typeof locationOrigin === 'string' && locationOrigin ? locationOrigin : 'http://127.0.0.1'
}

export function buildAuthorizeUrlWithTheme(rawUrl, colorScheme = 'light') {
  try {
    const parsed = new URL(rawUrl)
    parsed.searchParams.set('theme', colorScheme === 'dark' ? 'dark' : 'light')
    return parsed.href
  } catch {
    return rawUrl
  }
}

export function normalizeMagpieBaseUrl(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.host) return null
    return trimmed
  } catch {
    return null
  }
}

export function validateMagpieApiKey(raw) {
  if (typeof raw !== 'string') return { ok: false, empty: true }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, empty: true }
  if (!MAGPIE_PRINTABLE_ASCII_RE.test(trimmed)) return { ok: false, empty: false }
  if (MAGPIE_ENV_LINE_RE.test(trimmed)) return { ok: false, empty: false }
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\'') && trimmed.endsWith('\''))) {
    return { ok: false, empty: false }
  }
  return { ok: true, value: trimmed }
}

export function parseManualModelIds(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const seen = new Set()
  const out = []
  for (const piece of raw.split(/[,\n]+/)) {
    const id = piece.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function mergeMagpieModels({ discovered = [], existingModels = [], manualIds = [] } = {}) {
  const existingById = new Map()
  for (const item of Array.isArray(existingModels) ? existingModels : []) {
    if (item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim()) {
      existingById.set(item.id.trim(), { ...item, id: item.id.trim() })
    }
  }
  if (manualIds.length > 0) {
    return manualIds.map((id) => (existingById.get(id) ? { ...existingById.get(id) } : { id }))
  }
  const merged = []
  const seen = new Set()
  for (const candidate of Array.isArray(discovered) ? discovered : []) {
    if (!candidate || typeof candidate !== 'object' || typeof candidate.id !== 'string') continue
    const id = candidate.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const base = {
      id,
      ...(typeof candidate.name === 'string' && candidate.name.trim() ? { name: candidate.name.trim() } : {}),
      ...(typeof candidate.contextWindow === 'number' && candidate.contextWindow > 0 ? { contextWindow: candidate.contextWindow } : {}),
      ...(typeof candidate.maxTokens === 'number' && candidate.maxTokens > 0 ? { maxTokens: candidate.maxTokens } : {}),
      ...(Array.isArray(candidate.inputModalities) && candidate.inputModalities.length > 0
        ? { input: [...candidate.inputModalities] }
        : {}),
    }
    const existing = existingById.get(id)
    merged.push(existing ? { ...base, ...existing, id } : base)
  }
  return merged
}

export function parseMagpieSettingsDocument(docValue) {
  const writable = docValue?.writable !== false
  const namespaces = Array.isArray(docValue?.namespaces) ? docValue.namespaces : []
  const piNs = namespaces.find(ns => ns?.ns === 'llm-pi-ai')
  const defaultNs = namespaces.find(ns => ns?.ns === 'agent-default-model')
  const agentDefaultRevision = defaultNs?.revision
  const providers = (
    piNs?.value
    && typeof piNs.value === 'object'
    && piNs.value.providers
    && typeof piNs.value.providers === 'object'
  )
    ? piNs.value.providers
    : {}
  const rawMagpie = providers[MAGPIE_ROUTE_ID]
  if (rawMagpie && typeof rawMagpie === 'object') {
    const apiKeyEnv = typeof rawMagpie.apiKeyEnv === 'string' && MAGPIE_CREDENTIAL_REF_RE.test(rawMagpie.apiKeyEnv.trim())
      ? rawMagpie.apiKeyEnv.trim()
      : MAGPIE_DEFAULT_KEY_REF
    const models = Array.isArray(rawMagpie.models) ? rawMagpie.models : []
    const baseURL = typeof rawMagpie.baseURL === 'string' ? rawMagpie.baseURL.trim() : ''
    const api = typeof rawMagpie.api === 'string' && MAGPIE_PROTOCOLS.includes(rawMagpie.api)
      ? rawMagpie.api
      : 'openai-completions'
    return {
      writable,
      agentDefaultRevision,
      magpieState: {
        connected: Boolean(baseURL && models.length > 0),
        baseURL,
        api,
        apiKeyEnv,
        keyConfigured: false,
        models,
        rawProfile: rawMagpie,
        revision: piNs?.revision,
        allProviders: providers,
      },
    }
  }
  return {
    writable,
    agentDefaultRevision,
    magpieState: {
      connected: false,
      baseURL: '',
      api: 'openai-completions',
      apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
      keyConfigured: false,
      models: [],
      rawProfile: null,
      revision: piNs?.revision,
      allProviders: providers,
    },
  }
}

export function isMagpieKeySharedWithSibling(allProviders, keyRef) {
  if (!allProviders || typeof allProviders !== 'object' || !keyRef) return false
  return Object.entries(allProviders).some(
    ([routeId, profile]) => routeId !== MAGPIE_ROUTE_ID && profile && typeof profile === 'object' && profile.apiKeyEnv === keyRef,
  )
}

export function createModelConnectionController(adapter = {}) {
  const {
    getRemoteSettings = () => null,
    getRemoteCredentials = () => null,
    getRemoteLlm = () => null,
    getRemoteAccount = () => null,
    getRemoteModels = () => null,
    getRemoteSession = () => null,
    openRemoteStream = null,
    getModelCatalog = async () => ({ models: [] }),
    getActiveLocale = () => 'zh-CN',
    getColorScheme = () => 'light',
    isDesktop = () => false,
    resolveCallbackOrigin = () => 'http://127.0.0.1',
    openExternalWindow = () => null,
    emitChanged = () => {},
  } = adapter

  let state = {
    loaded: false,
    writable: true,
    modalOpen: false,
    modalTab: 'magpie',
    onboardingActive: false,
    hasAnyAvailableModel: false,
    magpie: {
      connected: false,
      baseURL: '',
      api: 'openai-completions',
      apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
      keyConfigured: false,
      models: [],
      rawProfile: null,
      revision: undefined,
      allProviders: {},
    },
    agentDefaultRevision: undefined,
    deepseek: {
      available: Boolean(getRemoteAccount()),
      view: null,
      signedIn: false,
      profileLabel: null,
      startError: null,
    },
  }

  const listeners = new Set()
  const publish = (patch) => {
    state = typeof patch === 'function' ? patch(state) : { ...state, ...patch }
    for (const listener of listeners) {
      try { listener() } catch { /* isolate subscriber errors */ }
    }
  }

  let refreshSeq = 0
  let pendingPopup = null
  let trackedAttemptId = null
  let openedAttemptId = null
  let accountStreamDispose = null
  let accountStreamStarted = false
  let profileSeq = 0

  const buildClientMeta = () => ({
    version: ACCOUNT_CLIENT_VERSION,
    locale: getActiveLocale() || 'zh-CN',
    timezoneOffsetSeconds: -(new Date()).getTimezoneOffset() * 60,
  })

  const authorizeUrlWithTheme = (rawUrl) => buildAuthorizeUrlWithTheme(rawUrl, getColorScheme())

  const closePendingPopup = () => {
    try { pendingPopup?.close?.() } catch { /* ignore */ }
    pendingPopup = null
  }

  const handleAttemptNavigation = (view) => {
    const attempt = view?.attempt
    if (!attempt) return
    if (attempt.id !== trackedAttemptId) return
    if (attempt.phase === 'failed' || attempt.phase === 'expired' || attempt.phase === 'cancelled') {
      closePendingPopup()
      trackedAttemptId = null
      openedAttemptId = null
      return
    }
    if (attempt.phase === 'succeeded') {
      if (openedAttemptId !== attempt.id) closePendingPopup()
      pendingPopup = null
      trackedAttemptId = null
      openedAttemptId = null
      return
    }
    if (attempt.authorizeUrl && openedAttemptId !== attempt.id) {
      openedAttemptId = attempt.id
      const targetUrl = authorizeUrlWithTheme(attempt.authorizeUrl)
      if (pendingPopup && !pendingPopup.closed) {
        try {
          pendingPopup.location.replace(targetUrl)
        } catch {
          try { openExternalWindow(targetUrl, '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
        }
      } else {
        try { openExternalWindow(targetUrl, '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
      }
    }
  }

  const refreshDeepSeekProfile = async () => {
    const remoteAccount = getRemoteAccount()
    if (!remoteAccount || typeof remoteAccount.getProfile !== 'function') return
    const seq = ++profileSeq
    try {
      const res = await remoteAccount.getProfile(buildClientMeta())
      if (seq !== profileSeq) return
      if (res?.ok && res.value?.status === 'ready') {
        const label = res.value.value?.name || res.value.value?.contact || null
        publish(prev => ({
          ...prev,
          deepseek: { ...prev.deepseek, profileLabel: label },
        }))
      }
    } catch { /* best-effort profile read */ }
  }

  const applyAccountView = (view, { fromStream = false } = {}) => {
    if (!view || typeof view !== 'object') return
    const prevView = state.deepseek.view
    const wasSignedIn = prevView?.status === 'credential-stored'
    const nowSignedIn = view.status === 'credential-stored'
    const newlySucceeded = nowSignedIn && view.attempt?.phase === 'succeeded' && prevView?.attempt?.phase !== 'succeeded'
    handleAttemptNavigation(view)
    publish(prev => ({
      ...prev,
      hasAnyAvailableModel: prev.hasAnyAvailableModel || nowSignedIn,
      deepseek: {
        ...prev.deepseek,
        available: true,
        view,
        signedIn: nowSignedIn,
        profileLabel: nowSignedIn ? prev.deepseek.profileLabel : null,
        startError: WAITING_ACCOUNT_PHASES.has(view.attempt?.phase) ? null : prev.deepseek.startError,
      },
    }))
    if (nowSignedIn && (!wasSignedIn || !state.deepseek.profileLabel)) {
      void refreshDeepSeekProfile()
    }
    if (newlySucceeded) {
      void (async () => {
        try {
          const remoteModels = getRemoteModels()
          if (typeof remoteModels?.initializeDefaultModel === 'function') {
            await remoteModels.initializeDefaultModel()
          } else {
            const remoteSession = getRemoteSession()
            if (typeof remoteSession?.initializeDefaultModel === 'function') {
              await remoteSession.initializeDefaultModel()
            }
          }
        } catch { /* best-effort */ }
        await refresh()
        emitChanged()
      })()
    } else if (fromStream && wasSignedIn !== nowSignedIn) {
      void refresh()
      emitChanged()
    }
  }

  const startAccountStream = () => {
    const remoteAccount = getRemoteAccount()
    if (accountStreamStarted || !remoteAccount) return
    accountStreamStarted = true
    publish(prev => ({ ...prev, deepseek: { ...prev.deepseek, available: true } }))
    const stream = (typeof openRemoteStream === 'function' && typeof remoteAccount.watch === 'function')
      ? openRemoteStream({
        name: 'phytory-account',
        open: (signal) => remoteAccount.watch(signal),
        ended: () => new Error('account stream ended'),
      })
      : null
    if (stream) {
      let stopped = false
      accountStreamDispose = () => {
        stopped = true
        try { return stream.dispose() } catch { return undefined }
      }
      void (async () => {
        try {
          for await (const frame of stream) {
            if (stopped) break
            const rawValue = frame?.value
            const view = rawValue && typeof rawValue === 'object' && 'state' in rawValue
              ? rawValue.state
              : rawValue
            if (view) {
              applyAccountView(view, { fromStream: true })
            }
            try { frame.accept() } catch { /* ignore */ }
          }
        } catch { /* stream ended or unavailable */ }
      })()
    } else if (typeof remoteAccount.getState === 'function') {
      void remoteAccount.getState().then((res) => {
        if (res?.ok && res.value) applyAccountView(res.value)
      }).catch(() => {})
    }
  }

  const refresh = async () => {
    const seq = ++refreshSeq
    let writable = true
    let magpieState = {
      connected: false,
      baseURL: '',
      api: 'openai-completions',
      apiKeyEnv: MAGPIE_DEFAULT_KEY_REF,
      keyConfigured: false,
      models: [],
      rawProfile: null,
      revision: undefined,
      allProviders: {},
    }
    let agentDefaultRevision
    let hasAnyModel = false

    const remoteSettings = getRemoteSettings()
    try {
      if (remoteSettings && typeof remoteSettings.describe === 'function') {
        const desc = await remoteSettings.describe()
        if (desc?.ok && desc.value) {
          const parsed = parseMagpieSettingsDocument(desc.value)
          writable = parsed.writable
          magpieState = parsed.magpieState
          agentDefaultRevision = parsed.agentDefaultRevision
        }
      }
    } catch { /* best-effort settings read */ }

    const remoteCredentials = getRemoteCredentials()
    try {
      if (remoteCredentials && typeof remoteCredentials.describe === 'function') {
        const refToCheck = magpieState.apiKeyEnv || MAGPIE_DEFAULT_KEY_REF
        const credRes = await remoteCredentials.describe([refToCheck])
        if (credRes?.ok && credRes.value && credRes.value[refToCheck]) {
          magpieState.keyConfigured = Boolean(credRes.value[refToCheck].configured)
        }
      }
    } catch { /* best-effort credential describe */ }

    try {
      const catalog = await getModelCatalog()
      if (Array.isArray(catalog?.models) && catalog.models.length > 0) {
        hasAnyModel = true
      }
    } catch { /* best-effort catalog check */ }

    const remoteAccount = getRemoteAccount()
    if (remoteAccount && !state.deepseek.view && typeof remoteAccount.getState === 'function') {
      try {
        const accRes = await remoteAccount.getState()
        if (accRes?.ok && accRes.value) {
          applyAccountView(accRes.value)
        }
      } catch { /* ignore */ }
    }

    if (seq !== refreshSeq) return
    const dsSignedIn = Boolean(state.deepseek.signedIn)
    publish(prev => ({
      ...prev,
      loaded: true,
      writable,
      hasAnyAvailableModel: hasAnyModel || magpieState.connected || dsSignedIn,
      magpie: magpieState,
      agentDefaultRevision,
      deepseek: {
        ...prev.deepseek,
        available: Boolean(remoteAccount),
      },
    }))
  }

  const saveMagpie = async ({ baseURL, apiKeyDraft, api, manualModelsText, forceRefresh = false }) => {
    const normalizedUrl = normalizeMagpieBaseUrl(baseURL)
    if (!normalizedUrl) return { ok: false, errorKey: 'mcErrUrlRequired' }
    const remoteSettings = getRemoteSettings()
    if (!remoteSettings || typeof remoteSettings.describe !== 'function' || typeof remoteSettings.mutate !== 'function') {
      return { ok: false, errorKey: 'mcErrSettingsUnavailable' }
    }

    const hasKeyDraft = typeof apiKeyDraft === 'string' && apiKeyDraft.trim().length > 0
    let validatedKey = null
    if (hasKeyDraft) {
      const check = validateMagpieApiKey(apiKeyDraft)
      if (!check.ok) return { ok: false, errorKey: 'mcErrKeyInvalid' }
      validatedKey = check.value
    } else if (!state.magpie.keyConfigured) {
      return { ok: false, errorKey: 'mcErrKeyRequired' }
    }

    await refresh()
    if (!state.writable) return { ok: false, errorKey: 'mcErrReadOnly' }
    const catalogBefore = await getModelCatalog().catch(() => ({ models: [] }))
    const hadAnyModelBefore = Array.isArray(catalogBefore?.models) && catalogBefore.models.length > 0

    const selectedApi = MAGPIE_PROTOCOLS.includes(api) ? api : 'openai-completions'
    const manualIds = parseManualModelIds(manualModelsText)
    const existingProfile = state.magpie.rawProfile && typeof state.magpie.rawProfile === 'object'
      ? state.magpie.rawProfile
      : null
    const existingModels = Array.isArray(existingProfile?.models) ? existingProfile.models : []
    const keyRef = (typeof existingProfile?.apiKeyEnv === 'string' && MAGPIE_CREDENTIAL_REF_RE.test(existingProfile.apiKeyEnv.trim()))
      ? existingProfile.apiKeyEnv.trim()
      : MAGPIE_DEFAULT_KEY_REF

    let finalModels = []
    if (manualIds.length > 0 && !forceRefresh) {
      finalModels = mergeMagpieModels({ existingModels, manualIds })
    } else {
      const remoteLlm = getRemoteLlm()
      if (!remoteLlm || typeof remoteLlm.discoverModels !== 'function') {
        if (existingModels.length > 0 && !forceRefresh) {
          finalModels = existingModels
        } else {
          return { ok: false, discoverFailed: true, errorKey: 'mcErrDiscoverEmpty' }
        }
      } else {
        const probeRequest = {
          ...(existingProfile ? { provider: MAGPIE_ROUTE_ID } : {}),
          baseURL: normalizedUrl,
          api: selectedApi,
          ...(validatedKey ? { apiKey: validatedKey } : {}),
        }
        let discoveredRes
        try {
          discoveredRes = await remoteLlm.discoverModels('llm-pi-ai', probeRequest)
        } catch (error) {
          return { ok: false, discoverFailed: true, errorDetail: describeError(error) }
        }
        if (!discoveredRes?.ok) {
          return {
            ok: false,
            discoverFailed: true,
            errorDetail: discoveredRes?.error?.message || describeError(discoveredRes?.error || 'discovery failed'),
          }
        }
        const discovered = Array.isArray(discoveredRes.value) ? discoveredRes.value : []
        if (discovered.length === 0) {
          return { ok: false, discoverFailed: true, errorKey: 'mcErrDiscoverEmpty' }
        }
        finalModels = mergeMagpieModels({ discovered, existingModels })
      }
    }

    if (finalModels.length === 0) {
      return { ok: false, discoverFailed: true, errorKey: 'mcErrDiscoverEmpty' }
    }

    const nextProfile = {
      ...(existingProfile ? { ...existingProfile } : {}),
      displayName: (typeof existingProfile?.displayName === 'string' && existingProfile.displayName.trim())
        ? existingProfile.displayName.trim()
        : 'Magpie',
      apiKeyEnv: keyRef,
      api: selectedApi,
      baseURL: normalizedUrl,
      models: finalModels,
    }

    const mutateRes = await remoteSettings.mutate(
      'llm-pi-ai',
      [{ op: 'set', path: ['providers', MAGPIE_ROUTE_ID], value: nextProfile }],
      state.magpie.revision,
    )
    if (!mutateRes?.ok) {
      return {
        ok: false,
        errorDetail: mutateRes?.error?.message || describeError(mutateRes?.error || 'settings mutate failed'),
      }
    }

    if (validatedKey) {
      const remoteCredentials = getRemoteCredentials()
      if (!remoteCredentials || typeof remoteCredentials.set !== 'function') {
        return { ok: false, errorKey: 'mcErrSettingsUnavailable' }
      }
      const credRes = await remoteCredentials.set(keyRef, validatedKey)
      if (!credRes?.ok) {
        return {
          ok: false,
          errorDetail: credRes?.error?.message || describeError(credRes?.error || 'credentials set failed'),
        }
      }
    }

    if (!hadAnyModelBefore && finalModels[0]?.id && state.agentDefaultRevision !== undefined) {
      try {
        await remoteSettings.mutate(
          'agent-default-model',
          [
            { op: 'set', path: ['provider'], value: MAGPIE_ROUTE_ID },
            { op: 'set', path: ['model'], value: finalModels[0].id },
            { op: 'unset', path: ['reasoningEffort'] },
          ],
          state.agentDefaultRevision,
        )
      } catch { /* best-effort default selection */ }
    }

    await refresh()
    emitChanged()
    return { ok: true, modelCount: finalModels.length }
  }

  const disconnectMagpie = async () => {
    const remoteSettings = getRemoteSettings()
    if (!remoteSettings || typeof remoteSettings.mutate !== 'function') {
      return { ok: false, errorKey: 'mcErrSettingsUnavailable' }
    }
    await refresh()
    const keyRef = state.magpie.apiKeyEnv || MAGPIE_DEFAULT_KEY_REF
    const sharedWithSibling = isMagpieKeySharedWithSibling(state.magpie.allProviders, keyRef)
    const res = await remoteSettings.mutate(
      'llm-pi-ai',
      [{ op: 'unset', path: ['providers', MAGPIE_ROUTE_ID] }],
      state.magpie.revision,
    )
    if (!res?.ok) {
      return { ok: false, errorDetail: res?.error?.message || describeError(res?.error || 'disconnect failed') }
    }
    const remoteCredentials = getRemoteCredentials()
    if (MAGPIE_OWNED_KEY_REFS.has(keyRef) && !sharedWithSibling && typeof remoteCredentials?.unset === 'function') {
      try { await remoteCredentials.unset(keyRef) } catch { /* best-effort credential cleanup */ }
    }
    await refresh()
    emitChanged()
    return { ok: true }
  }

  const startDeepSeekSignIn = async () => {
    const remoteAccount = getRemoteAccount()
    if (!remoteAccount || typeof remoteAccount.startSignIn !== 'function') {
      publish(prev => ({
        ...prev,
        deepseek: { ...prev.deepseek, available: false, startError: 'unavailable' },
      }))
      return { ok: false }
    }
    publish(prev => ({
      ...prev,
      deepseek: { ...prev.deepseek, startError: null },
    }))
    closePendingPopup()
    trackedAttemptId = null
    openedAttemptId = null
    if (!isDesktop()) {
      try {
        pendingPopup = openExternalWindow('about:blank', '_blank')
        if (pendingPopup) pendingPopup.opener = null
      } catch { pendingPopup = null }
    }
    try {
      const res = await remoteAccount.startSignIn(
        buildClientMeta(),
        resolveCallbackOrigin(),
        'web',
      )
      if (!res?.ok || !res.value) {
        closePendingPopup()
        publish(prev => ({
          ...prev,
          deepseek: { ...prev.deepseek, startError: res?.error?.message || 'failed' },
        }))
        return { ok: false }
      }
      trackedAttemptId = res.value.attempt?.id ?? null
      applyAccountView(res.value)
      return { ok: true, view: res.value }
    } catch (error) {
      closePendingPopup()
      publish(prev => ({
        ...prev,
        deepseek: { ...prev.deepseek, startError: describeError(error) },
      }))
      return { ok: false }
    }
  }

  const cancelDeepSeekSignIn = async (attemptId) => {
    closePendingPopup()
    trackedAttemptId = null
    openedAttemptId = null
    const targetId = attemptId || state.deepseek.view?.attempt?.id
    const remoteAccount = getRemoteAccount()
    if (!targetId || !remoteAccount || typeof remoteAccount.cancelSignIn !== 'function') return
    try {
      const res = await remoteAccount.cancelSignIn(targetId)
      if (res?.ok && res.value) applyAccountView(res.value)
    } catch { /* ignore */ }
  }

  const checkRunningAccountTasks = async () => {
    const remoteAccount = getRemoteAccount()
    if (!remoteAccount || typeof remoteAccount.hasRunningAccountTasks !== 'function') return false
    try {
      const res = await remoteAccount.hasRunningAccountTasks()
      return Boolean(res?.ok && res.value)
    } catch {
      return false
    }
  }

  const signOutDeepSeek = async () => {
    const remoteAccount = getRemoteAccount()
    if (!remoteAccount || typeof remoteAccount.signOut !== 'function') return { ok: false }
    try {
      const res = await remoteAccount.signOut(buildClientMeta())
      if (!res?.ok) return { ok: false, errorDetail: res?.error?.message }
      if (res.value) applyAccountView(res.value)
      await refresh()
      emitChanged()
      return { ok: true }
    } catch (error) {
      return { ok: false, errorDetail: describeError(error) }
    }
  }

  const openModal = (options = {}) => {
    const tab = options?.tab === 'deepseek' ? 'deepseek' : 'magpie'
    publish(prev => ({
      ...prev,
      modalOpen: true,
      modalTab: tab,
    }))
    void refresh()
    return true
  }

  const closeModal = () => {
    const attempt = state.deepseek.view?.attempt
    if (attempt?.id && WAITING_ACCOUNT_PHASES.has(attempt.phase)) {
      void cancelDeepSeekSignIn(attempt.id)
    }
    publish(prev => ({ ...prev, modalOpen: false }))
  }

  const setModalTab = (tab) => {
    publish(prev => ({ ...prev, modalTab: tab === 'deepseek' ? 'deepseek' : 'magpie' }))
  }

  const setOnboardingActive = (active) => {
    if (state.onboardingActive !== active) {
      publish(prev => ({ ...prev, onboardingActive: active }))
    }
  }

  const getSummary = () => ({
    loaded: state.loaded,
    hasAnyAvailableModel: state.hasAnyAvailableModel,
    magpie: {
      connected: state.magpie.connected,
      baseURL: state.magpie.baseURL,
      api: state.magpie.api,
      modelCount: state.magpie.models.length,
      keyConfigured: state.magpie.keyConfigured,
    },
    deepseek: {
      available: state.deepseek.available,
      signedIn: state.deepseek.signedIn,
      label: state.deepseek.profileLabel,
    },
  })

  return {
    getSnapshot: () => state,
    getSummary,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    refresh,
    startAccountStream,
    saveMagpie,
    disconnectMagpie,
    startDeepSeekSignIn,
    cancelDeepSeekSignIn,
    checkRunningAccountTasks,
    signOutDeepSeek,
    openModal,
    closeModal,
    setModalTab,
    setOnboardingActive,
    dispose: () => {
      closePendingPopup()
      accountStreamDispose?.()
      accountStreamDispose = null
    },
  }
}

export function createModelConnectionComponents({
  React,
  controller,
  BrandMark,
  FloatingPopover: ProvidedFloatingPopover = null,
  tWorkbench = (k) => k,
  env = {},
}) {
  const h = React.createElement
  const {
    win = null,
    doc = null,
    navigatorObj = null,
    ReactDOM = null,
    requestAnimationFrameFn = null,
    getColorScheme = () => 'light',
    openExternalWindow = (url, target, features) => win?.open?.(url, target, features) ?? null,
    bindHostSettings = null,
  } = env

  const FloatingPopover = ProvidedFloatingPopover
    ?? createFloatingPopover({ React, ReactDOM, doc, win, requestAnimationFrameFn }).FloatingPopover

  const authorizeUrlWithTheme = (rawUrl) => buildAuthorizeUrlWithTheme(rawUrl, getColorScheme())

  const McIcon = ({ name, size = 15 }) => {
    const paths = {
      key: 'M3.5 16a4 4 0 1 0 8 0a4 4 0 1 0-8 0M10.33 13.17L19 4.5l2 2M16 7.5l2 2',
      user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM5 20a7 7 0 0 1 14 0',
      sliders: 'M4 7h16M4 17h16M8 4v6M16 14v6',
      close: 'M6 18L18 6M6 6l12 12',
      eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z',
      lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
      chevronRight: 'M9 5l7 7-7 7',
      chevronUp: 'M7 14l5-5 5 5',
      info: 'M12 10v6m0-9h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
      external: 'M14 5h5v5m0-5L10 14M19 14v5H5V5h5',
    }
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        'data-mc-icon': name,
      },
      h('path', { d: paths[name] ?? paths.key }),
      name === 'eye' ? h('circle', { cx: 12, cy: 12, r: 3 }) : null,
    )
  }

  const useModelConnection = () => {
    const [snap, setSnap] = React.useState(() => controller.getSnapshot())
    React.useEffect(() => {
      setSnap(controller.getSnapshot())
      return controller.subscribe(() => setSnap(controller.getSnapshot()))
    }, [])
    return snap
  }

  const PhytoryModelConnectionDialog = ({
    visible,
    onboarding = false,
    initialTab = 'magpie',
    onClose,
    onConnected,
    t,
  }) => {
    const translate = typeof t === 'function' ? t : tWorkbench
    const mc = useModelConnection()
    const dialogRef = React.useRef(null)
    const titleRef = React.useRef(null)
    const [activeTab, setActiveTab] = React.useState(initialTab)
    const [baseURL, setBaseURL] = React.useState(() => mc.magpie.baseURL || 'http://127.0.0.1:3425/v1')
    const [keyDraft, setKeyDraft] = React.useState('')
    const [showSecret, setShowSecret] = React.useState(false)
    const [protocol, setProtocol] = React.useState(() => mc.magpie.api || 'openai-completions')
    const [manualModelsText, setManualModelsText] = React.useState('')
    const [advancedOpen, setAdvancedOpen] = React.useState(false)
    const [busy, setBusy] = React.useState(false)
    const [refreshingModels, setRefreshingModels] = React.useState(false)
    const [errorMsg, setErrorMsg] = React.useState(null)
    const [confirmDisconnect, setConfirmDisconnect] = React.useState(false)
    const [copiedLink, setCopiedLink] = React.useState(false)
    const [signOutPrompt, setSignOutPrompt] = React.useState(null)
    const prevVisibleRef = React.useRef(false)
    const prevSignedInRef = React.useRef(mc.deepseek.signedIn)

    React.useEffect(() => {
      if (visible && !prevVisibleRef.current) {
        setActiveTab(onboarding ? 'magpie' : (mc.modalTab || initialTab || 'magpie'))
        setBaseURL(mc.magpie.baseURL || 'http://127.0.0.1:3425/v1')
        setKeyDraft('')
        setShowSecret(false)
        setProtocol(mc.magpie.api || 'openai-completions')
        setManualModelsText('')
        setAdvancedOpen(false)
        setErrorMsg(null)
        setConfirmDisconnect(false)
        setSignOutPrompt(null)
      }
      prevVisibleRef.current = visible
    }, [visible, onboarding, initialTab, mc.modalTab, mc.magpie.baseURL, mc.magpie.api])

    React.useEffect(() => {
      if (!onboarding && visible && mc.modalTab && mc.modalTab !== activeTab) {
        setActiveTab(mc.modalTab)
      }
    }, [mc.modalTab, onboarding, visible])

    React.useEffect(() => {
      const wasSignedIn = prevSignedInRef.current
      prevSignedInRef.current = mc.deepseek.signedIn
      if (visible && !wasSignedIn && mc.deepseek.signedIn) {
        onConnected?.('deepseek')
      }
    }, [visible, mc.deepseek.signedIn, onConnected])

    React.useEffect(() => {
      const dialog = dialogRef.current
      if (!dialog) return undefined
      if (visible) {
        if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal()
        titleRef.current?.focus?.()
      } else if (dialog.open && typeof dialog.close === 'function') {
        dialog.close()
      }
      return () => {
        if (dialog.open && typeof dialog.close === 'function') dialog.close()
      }
    }, [visible])

    if (!visible) return null

    const switchTab = (next) => {
      setActiveTab(next)
      setErrorMsg(null)
      setConfirmDisconnect(false)
      setSignOutPrompt(null)
      if (!onboarding) controller.setModalTab(next)
    }

    const handleClose = () => {
      const attempt = mc.deepseek.view?.attempt
      if (attempt?.id && WAITING_ACCOUNT_PHASES.has(attempt.phase)) {
        void controller.cancelDeepSeekSignIn(attempt.id)
      }
      onClose?.()
    }

    const formatMagpieError = (result) => {
      if (result.discoverFailed) {
        const detail = result.errorKey
          ? translate(result.errorKey)
          : `${translate('mcErrDiscoverPrefix')}${result.errorDetail || ''} ${translate('mcErrDiscoverFallback')}`.trim()
        return detail
      }
      if (result.errorKey) return translate(result.errorKey)
      return result.errorDetail || translate('mcErrSettingsUnavailable')
    }

    const submitMagpie = async ({ forceRefresh = false } = {}) => {
      if (busy || refreshingModels) return
      if (forceRefresh) setRefreshingModels(true)
      else setBusy(true)
      setErrorMsg(null)
      try {
        const res = await controller.saveMagpie({
          baseURL,
          apiKeyDraft: keyDraft,
          api: protocol,
          manualModelsText,
          forceRefresh,
        })
        if (!res.ok) {
          if (res.discoverFailed) setAdvancedOpen(true)
          setErrorMsg(formatMagpieError(res))
          return
        }
        setKeyDraft('')
        setShowSecret(false)
        if (!forceRefresh) {
          onConnected?.('magpie')
        }
      } finally {
        setBusy(false)
        setRefreshingModels(false)
      }
    }

    const handleDisconnectMagpie = async () => {
      if (busy) return
      setBusy(true)
      setErrorMsg(null)
      try {
        const res = await controller.disconnectMagpie()
        if (!res.ok) {
          setErrorMsg(res.errorKey ? translate(res.errorKey) : (res.errorDetail || translate('mcErrSettingsUnavailable')))
          return
        }
        setConfirmDisconnect(false)
        setKeyDraft('')
        onClose?.()
      } finally {
        setBusy(false)
      }
    }

    const handleCopyAuthorizeUrl = async (url) => {
      if (!url) return
      const themed = authorizeUrlWithTheme(url)
      try {
        await navigatorObj?.clipboard?.writeText?.(themed)
        setCopiedLink(true)
        const timerFn = typeof win?.setTimeout === 'function' ? win.setTimeout.bind(win) : setTimeout
        timerFn(() => setCopiedLink(false), 2000)
      } catch { /* ignore clipboard errors */ }
    }

    const requestDeepSeekSignOut = async () => {
      setBusy(true)
      try {
        const running = await controller.checkRunningAccountTasks()
        if (!running) {
          const res = await controller.signOutDeepSeek()
          setSignOutPrompt(null)
          if (res?.ok !== false) {
            onClose?.()
          } else {
            setErrorMsg(res.errorDetail || translate('mcDsErrGeneric'))
          }
          return
        }
        setSignOutPrompt('running')
      } finally {
        setBusy(false)
      }
    }

    const confirmDeepSeekSignOut = async () => {
      setBusy(true)
      try {
        const res = await controller.signOutDeepSeek()
        setSignOutPrompt(null)
        if (res?.ok !== false) {
          onClose?.()
        } else {
          setErrorMsg(res.errorDetail || translate('mcDsErrGeneric'))
        }
      } finally {
        setBusy(false)
      }
    }

    const protoShortLabel = protocol === 'openai-responses'
      ? translate('mcProtoShortOpenAIResponses')
      : protocol === 'anthropic-messages'
        ? translate('mcProtoShortAnthropic')
        : translate('mcProtoShortOpenAICompletions')

    const attempt = mc.deepseek.view?.attempt ?? null
    const dsWaiting = Boolean(attempt && WAITING_ACCOUNT_PHASES.has(attempt.phase))
    const dsFailed = Boolean(
      mc.deepseek.startError
      || (attempt && (attempt.phase === 'failed' || attempt.phase === 'expired')),
    )
    const dsErrorMessage = attempt?.phase === 'expired' || attempt?.errorCode === 'expired'
      ? translate('mcDsErrExpired')
      : attempt?.errorCode === 'no-response'
        ? translate('mcDsErrNoResponse')
        : translate('mcDsErrGeneric')

    const isManaging = !onboarding && (mc.magpie.connected || mc.deepseek.signedIn)

    return h(
      'dialog',
      {
        ref: dialogRef,
        className: 'dsh-td-mc-dialog',
        'data-phytory-model-connection-dialog': '',
        'data-phytory-mc-tab': activeTab,
        'aria-labelledby': 'phytory-mc-dialog-title',
        onCancel: (event) => {
          event.preventDefault()
          handleClose()
        },
        onClick: (event) => {
          if (event.target === dialogRef.current) handleClose()
        },
      },
      h(
        'div',
        { className: 'dsh-td-mc-head' },
        h(
          'div',
          null,
          h(
            'div',
            { className: 'dsh-td-mc-head-brand' },
            h(BrandMark, { size: 26, omitTitle: true }),
            h(
              'h2',
              {
                id: 'phytory-mc-dialog-title',
                ref: titleRef,
                className: 'dsh-td-mc-title',
                tabIndex: -1,
              },
              translate(isManaging ? 'mcTitleManage' : 'mcTitle'),
            ),
          ),
          h('p', { className: 'dsh-td-mc-sub' }, translate('mcSubtitle')),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-mc-close',
            'aria-label': translate('mcClose'),
            'data-phytory-mc-close': '',
            onClick: handleClose,
          },
          h(McIcon, { name: 'close', size: 16 }),
        ),
      ),

      h(
        'div',
        { className: 'dsh-td-mc-tabs', role: 'tablist' },
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            className: 'dsh-td-mc-tab',
            'aria-selected': activeTab === 'magpie',
            'data-phytory-mc-tab-btn': 'magpie',
            onClick: () => switchTab('magpie'),
          },
          h('span', null, translate('mcTabMagpie')),
          mc.magpie.connected
            ? h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' })
            : h('span', { className: 'dsh-td-mc-tab-badge' }, translate('mcBadgeDefault')),
        ),
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            className: 'dsh-td-mc-tab',
            'aria-selected': activeTab === 'deepseek',
            'data-phytory-mc-tab-btn': 'deepseek',
            onClick: () => switchTab('deepseek'),
          },
          h('span', null, translate('mcTabDeepSeek')),
          mc.deepseek.signedIn ? h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }) : null,
        ),
      ),

      activeTab === 'magpie'
        ? h(
          'form',
          {
            onSubmit: (event) => {
              event.preventDefault()
              void submitMagpie()
            },
          },
          errorMsg ? h('div', { className: 'dsh-td-mc-alert', role: 'alert', 'data-phytory-mc-error': '' }, errorMsg) : null,

          h(
            'div',
            { className: 'dsh-td-mc-field' },
            h(
              'div',
              { className: 'dsh-td-mc-field-head' },
              h('label', { className: 'dsh-td-mc-label', htmlFor: 'phytory-mc-url' }, translate('mcApiUrlLabel')),
            ),
            h('input', {
              id: 'phytory-mc-url',
              type: 'url',
              className: 'dsh-td-mc-input',
              value: baseURL,
              disabled: busy || refreshingModels,
              placeholder: translate('mcApiUrlPlaceholder'),
              'data-phytory-mc-url': '',
              onChange: (event) => setBaseURL(event.target.value),
            }),
            h('p', { className: 'dsh-td-mc-help' }, translate('mcApiUrlHint')),
          ),

          h(
            'div',
            { className: 'dsh-td-mc-field' },
            h(
              'div',
              { className: 'dsh-td-mc-field-head' },
              h('label', { className: 'dsh-td-mc-label', htmlFor: 'phytory-mc-key' }, translate('mcApiKeyLabel')),
              mc.magpie.keyConfigured
                ? h(
                  'span',
                  { className: 'dsh-td-mc-stored', 'data-phytory-mc-key-stored': '' },
                  h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }),
                  translate('mcApiKeyStoredBadge'),
                )
                : null,
            ),
            h(
              'div',
              { className: 'dsh-td-mc-input-wrap' },
              h('input', {
                id: 'phytory-mc-key',
                type: showSecret ? 'text' : 'password',
                autoComplete: 'new-password',
                className: 'dsh-td-mc-input has-eye',
                value: keyDraft,
                disabled: busy || refreshingModels,
                placeholder: translate(mc.magpie.keyConfigured ? 'mcApiKeyStoredPlaceholder' : 'mcApiKeyPlaceholder'),
                'data-phytory-mc-key': '',
                onChange: (event) => {
                  const val = event.target.value
                  setKeyDraft(val)
                  if (!val) setShowSecret(false)
                },
              }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-td-mc-eye',
                  disabled: !keyDraft,
                  'aria-label': translate(showSecret ? 'mcHideSecret' : 'mcShowSecret'),
                  onClick: () => setShowSecret(v => !v),
                },
                h(McIcon, { name: 'eye', size: 15 }),
              ),
            ),
            h(
              'p',
              { className: 'dsh-td-mc-help' },
              h(McIcon, { name: 'lock', size: 13 }),
              h('span', null, translate('mcApiKeyHint')),
            ),
          ),

          h(
            'div',
            { className: 'dsh-td-mc-adv' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-td-mc-adv-toggle',
                'aria-expanded': advancedOpen,
                'data-phytory-mc-adv-toggle': '',
                onClick: () => setAdvancedOpen(v => !v),
              },
              h(
                'span',
                { className: 'dsh-td-mc-adv-left' },
                h(
                  'span',
                  { className: 'dsh-td-mc-adv-chevron' + (advancedOpen ? ' is-open' : '') },
                  h(McIcon, { name: 'chevronRight', size: 14 }),
                ),
                translate('mcAdvancedTitle'),
              ),
              h('span', { className: 'dsh-td-mc-adv-summary' }, `${protoShortLabel} · ${translate('mcAutoDiscoverShort')}`),
            ),
            advancedOpen
              ? h(
                'div',
                { className: 'dsh-td-mc-adv-body', 'data-phytory-mc-adv-body': '' },
                h(
                  'div',
                  null,
                  h('label', { className: 'dsh-td-mc-adv-label', htmlFor: 'phytory-mc-protocol' }, translate('mcProtocolLabel')),
                  h(
                    'select',
                    {
                      id: 'phytory-mc-protocol',
                      className: 'dsh-td-mc-select',
                      value: protocol,
                      disabled: busy || refreshingModels,
                      'data-phytory-mc-protocol': '',
                      onChange: (event) => setProtocol(event.target.value),
                    },
                    h('option', { value: 'openai-completions' }, translate('mcProtoOpenAICompletions')),
                    h('option', { value: 'openai-responses' }, translate('mcProtoOpenAIResponses')),
                    h('option', { value: 'anthropic-messages' }, translate('mcProtoAnthropic')),
                  ),
                ),
                h(
                  'div',
                  null,
                  h('label', { className: 'dsh-td-mc-adv-label', htmlFor: 'phytory-mc-manual-models' }, translate('mcManualModelsLabel')),
                  h('input', {
                    id: 'phytory-mc-manual-models',
                    type: 'text',
                    className: 'dsh-td-mc-input',
                    value: manualModelsText,
                    disabled: busy || refreshingModels,
                    placeholder: translate('mcManualModelsPlaceholder'),
                    'data-phytory-mc-manual-models': '',
                    onChange: (event) => setManualModelsText(event.target.value),
                  }),
                ),
              )
              : null,
          ),

          mc.magpie.connected
            ? h(
              'div',
              { className: 'dsh-td-mc-note is-ok' },
              h(
                'div',
                { className: 'dsh-td-mc-note-left' },
                h('span', null, `${translate('mcConnectedNote')} (${mc.magpie.models.length})`),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-td-mc-btn is-sm',
                  disabled: busy || refreshingModels,
                  'data-phytory-mc-refresh-models': '',
                  onClick: () => { void submitMagpie({ forceRefresh: true }) },
                },
                translate(refreshingModels ? 'mcRefreshingModels' : 'mcRefreshModels'),
              ),
            )
            : h(
              'div',
              { className: 'dsh-td-mc-note' },
              h(
                'div',
                { className: 'dsh-td-mc-note-left' },
                h(McIcon, { name: 'info', size: 15 }),
                h('span', null, translate('mcInfoNote')),
              ),
            ),

          (busy || refreshingModels)
            ? h(
              'div',
              { className: 'dsh-td-mc-progress' },
              h('div', { className: 'dsh-td-mc-progress-text' }, translate('mcConnectingNote')),
              h('div', { className: 'dsh-td-mc-progress-track' }, h('div', { className: 'dsh-td-mc-progress-bar' })),
            )
            : null,

          confirmDisconnect
            ? h(
              'div',
              { className: 'dsh-td-mc-confirm', 'data-phytory-mc-disconnect-confirm': '' },
              h('span', null, translate('mcDisconnectConfirm')),
              h(
                'div',
                { className: 'dsh-td-mc-foot-right' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-td-mc-btn is-sm',
                    onClick: () => setConfirmDisconnect(false),
                  },
                  translate('mcCancel'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-td-mc-btn is-sm is-danger',
                    disabled: busy,
                    'data-phytory-mc-disconnect-proceed': '',
                    onClick: () => { void handleDisconnectMagpie() },
                  },
                  translate('mcDisconnectProceed'),
                ),
              ),
            )
            : null,

          h(
            'div',
            { className: 'dsh-td-mc-foot' },
            h(
              'div',
              { className: 'dsh-td-mc-foot-left' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-td-mc-ghost',
                  'data-phytory-mc-later': '',
                  onClick: handleClose,
                },
                translate(onboarding ? 'mcLater' : 'mcCancel'),
              ),
              mc.magpie.connected && !confirmDisconnect
                ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-td-mc-ghost is-danger',
                    'data-phytory-mc-disconnect': '',
                    onClick: () => setConfirmDisconnect(true),
                  },
                  translate('mcDisconnect'),
                )
                : null,
            ),
            h(
              'div',
              { className: 'dsh-td-mc-foot-right' },
              h(
                'button',
                {
                  type: 'submit',
                  className: 'dsh-td-mc-btn is-primary',
                  disabled: busy || refreshingModels,
                  'data-phytory-mc-submit': '',
                },
                translate(busy ? 'mcSavingCta' : (mc.magpie.connected ? 'mcSaveCta' : 'mcConnectCta')),
              ),
            ),
          ),
        )
        : h(
          'div',
          { 'data-phytory-mc-deepseek-panel': '' },
          h(
            'div',
            { className: 'dsh-td-mc-card' },
            h('div', { className: 'dsh-td-mc-card-title' }, translate('mcDsLoopbackTitle')),
            h('p', { className: 'dsh-td-mc-card-copy' }, translate('mcDsLoopbackBody')),
          ),

          !mc.deepseek.available
            ? h('div', { className: 'dsh-td-mc-alert', role: 'alert' }, translate('mcDsUnavailable'))
            : null,

          dsFailed && !dsWaiting
            ? h('div', { className: 'dsh-td-mc-alert', role: 'alert', 'data-phytory-mc-ds-error': '' }, dsErrorMessage)
            : null,

          dsWaiting
            ? h(
              'div',
              { className: 'dsh-td-mc-card', 'data-phytory-mc-ds-waiting': '' },
              h('div', { className: 'dsh-td-mc-card-title' }, translate('mcDsWaitingTitle')),
              h('p', { className: 'dsh-td-mc-card-copy' }, translate('mcDsWaitingBody')),
              h(
                'div',
                { className: 'dsh-td-mc-progress', style: { marginTop: '10px', marginBottom: '4px' } },
                h('div', { className: 'dsh-td-mc-progress-track' }, h('div', { className: 'dsh-td-mc-progress-bar' })),
              ),
              attempt?.authorizeUrl
                ? h(
                  'div',
                  { className: 'dsh-td-mc-link-row' },
                  h('input', {
                    type: 'text',
                    readOnly: true,
                    className: 'dsh-td-mc-input',
                    value: authorizeUrlWithTheme(attempt.authorizeUrl),
                    'data-phytory-mc-ds-url': '',
                  }),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-td-mc-btn is-sm',
                      'data-phytory-mc-ds-copy': '',
                      onClick: () => { void handleCopyAuthorizeUrl(attempt.authorizeUrl) },
                    },
                    translate(copiedLink ? 'mcDsCopiedLink' : 'mcDsCopyLink'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-td-mc-btn is-sm',
                      onClick: () => {
                        try { openExternalWindow(authorizeUrlWithTheme(attempt.authorizeUrl), '_blank', 'noopener,noreferrer') } catch { /* ignore */ }
                      },
                    },
                    translate('mcDsOpenLink'),
                  ),
                )
                : null,
              h(
                'div',
                { className: 'dsh-td-mc-foot' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-td-mc-btn is-sm',
                    'data-phytory-mc-ds-cancel': '',
                    onClick: () => { void controller.cancelDeepSeekSignIn(attempt?.id) },
                  },
                  translate('mcDsCancelWait'),
                ),
              ),
            )
            : h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'dsh-td-mc-row' },
                h(
                  'div',
                  null,
                  h('div', { className: 'dsh-td-mc-label' }, translate('mcDsStatusLabel')),
                  h(
                    'div',
                    { className: 'dsh-td-mc-card-copy' },
                    mc.deepseek.signedIn
                      ? `${translate('mcDsSignedInAs')}${mc.deepseek.profileLabel || translate('mcBadgeSignedIn')}`
                      : translate('mcDsSignedOutText'),
                  ),
                ),
                h(
                  'span',
                  { className: 'dsh-td-mc-pill' + (mc.deepseek.signedIn ? ' is-ok' : '') },
                  translate(mc.deepseek.signedIn ? 'mcBadgeSignedIn' : 'mcBadgeSignedOut'),
                ),
              ),

              signOutPrompt
                ? h(
                  'div',
                  { className: 'dsh-td-mc-confirm', 'data-phytory-mc-ds-signout-confirm': '' },
                  h('span', null, translate('mcDsSignOutRunning')),
                  h(
                    'div',
                    { className: 'dsh-td-mc-foot-right' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-td-mc-btn is-sm',
                        onClick: () => setSignOutPrompt(null),
                      },
                      translate('mcCancel'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-td-mc-btn is-sm is-danger',
                        disabled: busy,
                        'data-phytory-mc-ds-signout-proceed': '',
                        onClick: () => { void confirmDeepSeekSignOut() },
                      },
                      translate('mcDsSignOutConfirmCta'),
                    ),
                  ),
                )
                : null,

              h(
                'div',
                { className: 'dsh-td-mc-foot' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-td-mc-ghost',
                    'data-phytory-mc-later': '',
                    onClick: handleClose,
                  },
                  translate(onboarding ? 'mcLater' : 'mcCancel'),
                ),
                h(
                  'div',
                  { className: 'dsh-td-mc-foot-right' },
                  mc.deepseek.signedIn && !signOutPrompt
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-td-mc-btn is-danger-outline',
                        disabled: busy,
                        'data-phytory-mc-ds-signout': '',
                        onClick: () => { void requestDeepSeekSignOut() },
                      },
                      translate('mcDsSignOutCta'),
                    )
                    : null,
                  mc.deepseek.available
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-td-mc-btn is-primary',
                        disabled: busy,
                        'data-phytory-mc-ds-start': '',
                        onClick: () => { void controller.startDeepSeekSignIn() },
                      },
                      h(McIcon, { name: 'external', size: 14 }),
                      translate(dsFailed ? 'mcDsRetryCta' : 'mcDsStartCta'),
                    )
                    : null,
                ),
              ),
            ),
        ),
    )
  }

  const PhytoryModelConnectionLauncher = ({ wide, settingsShortcut, openSettings, t }) => {
    const translate = typeof t === 'function' ? t : tWorkbench
    const mc = useModelConnection()
    const [menuOpen, setMenuOpen] = React.useState(false)
    const rootRef = React.useRef(null)
    const triggerRef = React.useRef(null)

    React.useEffect(() => {
      if (typeof bindHostSettings !== 'function') return undefined
      bindHostSettings(typeof openSettings === 'function' ? openSettings : null)
      return () => {
        bindHostSettings(null)
      }
    }, [openSettings])

    const anyConnected = mc.magpie.connected || mc.deepseek.signedIn
    const primaryLabel = mc.magpie.connected
      ? translate('mcTriggerMagpie')
      : (mc.deepseek.profileLabel || translate('mcTriggerDeepSeek'))
    const secondaryMicro = (mc.magpie.connected && mc.deepseek.signedIn) ? '+DS' : null
    const shortcutText = Array.isArray(settingsShortcut?.keys) && settingsShortcut.keys.length > 0
      ? settingsShortcut.keys.join('')
      : null

    return h(
      'div',
      { ref: rootRef, className: 'dsh-td-mc-launcher', 'data-phytory-mc-launcher': '' },
      anyConnected
        ? h(
          FloatingPopover,
          {
            open: menuOpen,
            anchorRef: triggerRef,
            onClose: () => setMenuOpen(false),
            placement: wide ? 'top-start' : 'right-end',
            offset: wide ? 6 : 12,
            minWidth: 224,
            matchAnchorWidth: Boolean(wide),
            estimatedWidth: 224,
            estimatedHeight: 176,
            role: 'menu',
            className: 'dsh-td-mc-menu',
            ariaLabel: translate('mcTriggerStatusLabel'),
            'data-phytory-mc-menu': '',
          },
          h('div', { className: 'dsh-td-mc-menu-head' }, translate('mcTriggerStatusLabel')),
          h(
            'button',
            {
              type: 'button',
              role: 'menuitem',
              className: 'dsh-td-mc-menu-item',
              'data-phytory-mc-menu-magpie': '',
              onClick: () => {
                setMenuOpen(false)
                controller.openModal({ tab: 'magpie' })
              },
            },
            h(
              'span',
              { className: 'dsh-td-mc-menu-left' },
              h(McIcon, { name: 'key', size: 14 }),
              h('span', null, translate('mcMenuMagpie')),
            ),
            h(
              'span',
              { className: 'dsh-td-mc-pill' + (mc.magpie.connected ? ' is-ok' : '') },
              translate(mc.magpie.connected ? 'mcBadgeConnected' : 'mcBadgeNotConnected'),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'menuitem',
              className: 'dsh-td-mc-menu-item',
              'data-phytory-mc-menu-deepseek': '',
              onClick: () => {
                setMenuOpen(false)
                controller.openModal({ tab: 'deepseek' })
              },
            },
            h(
              'span',
              { className: 'dsh-td-mc-menu-left' },
              h(McIcon, { name: 'user', size: 14 }),
              h('span', null, translate(mc.deepseek.signedIn ? 'mcMenuDeepSeek' : 'mcMenuDeepSeekLogin')),
            ),
            h(
              'span',
              { className: 'dsh-td-mc-pill' + (mc.deepseek.signedIn ? ' is-ok' : '') },
              translate(mc.deepseek.signedIn ? 'mcBadgeSignedIn' : 'mcBadgeSignedOut'),
            ),
          ),
          h('div', { className: 'dsh-td-mc-menu-sep', role: 'separator' }),
          h(
            'button',
            {
              type: 'button',
              role: 'menuitem',
              className: 'dsh-td-mc-menu-item',
              'data-phytory-mc-menu-settings': '',
              onClick: () => {
                setMenuOpen(false)
                openSettings?.()
              },
            },
            h(
              'span',
              { className: 'dsh-td-mc-menu-left' },
              h(McIcon, { name: 'sliders', size: 14 }),
              h('span', null, translate('mcMenuHostSettings')),
            ),
            shortcutText ? h('span', { className: 'dsh-td-mc-shortcut' }, shortcutText) : null,
          ),
        )
        : null,

      !anyConnected
        ? h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-mc-cta' + (!wide ? ' is-rail' : ''),
            'aria-label': translate('mcTriggerConnect'),
            title: translate('mcTriggerConnect'),
            'data-phytory-mc-trigger': 'unconfigured',
            onClick: () => controller.openModal({ tab: 'magpie' }),
          },
          h(McIcon, { name: 'key', size: 15 }),
          wide ? h('span', null, translate('mcTriggerConnect')) : null,
        )
        : h(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            className: 'dsh-td-mc-status-btn' + (!wide ? ' is-rail' : ''),
            'aria-label': primaryLabel,
            'aria-haspopup': 'menu',
            'aria-expanded': menuOpen,
            title: primaryLabel,
            'data-phytory-mc-trigger': 'connected',
            onClick: () => setMenuOpen(v => !v),
          },
          wide
            ? h(
              React.Fragment,
              null,
              h(
                'span',
                { className: 'dsh-td-mc-status-main' },
                h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }),
                h('span', { className: 'dsh-td-mc-status-label' }, primaryLabel),
                secondaryMicro ? h('span', { className: 'dsh-td-mc-micro' }, secondaryMicro) : null,
              ),
              h(McIcon, { name: 'chevronUp', size: 14 }),
            )
            : h(
              React.Fragment,
              null,
              h(McIcon, { name: 'key', size: 15 }),
              h('span', { className: 'dsh-td-mc-dot', 'aria-hidden': 'true' }),
            ),
        ),

      !mc.onboardingActive
        ? h(PhytoryModelConnectionDialog, {
          visible: mc.modalOpen,
          onboarding: false,
          initialTab: mc.modalTab,
          onClose: () => controller.closeModal(),
          onConnected: () => controller.closeModal(),
          t: translate,
        })
        : null,
    )
  }

  const PhytoryModelConnectionOnboarding = ({ explicit, complete, t }) => {
    const mc = useModelConnection()
    const finishedRef = React.useRef(false)
    const finish = React.useCallback(() => {
      if (finishedRef.current) return
      finishedRef.current = true
      controller.setOnboardingActive(false)
      complete?.()
    }, [complete])

    React.useEffect(() => {
      if (!mc.loaded) return
      if (!explicit && mc.hasAnyAvailableModel) {
        finish()
      }
    }, [mc.loaded, mc.hasAnyAvailableModel, explicit, finish])

    const shouldShow = mc.loaded && (Boolean(explicit) || !mc.hasAnyAvailableModel)
    React.useEffect(() => {
      controller.setOnboardingActive(shouldShow)
      return () => controller.setOnboardingActive(false)
    }, [shouldShow])

    if (!shouldShow) return null
    return h(PhytoryModelConnectionDialog, {
      visible: true,
      onboarding: true,
      initialTab: 'magpie',
      onClose: finish,
      onConnected: finish,
      t,
    })
  }

  return {
    McIcon,
    PhytoryModelConnectionDialog,
    PhytoryModelConnectionLauncher,
    PhytoryModelConnectionOnboarding,
  }
}
