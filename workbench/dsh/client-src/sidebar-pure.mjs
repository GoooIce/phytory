/**
 * Pure Sidebar State, Theme Sync, Presentation Transition & Filtering Helpers.
 *
 * Zero React or DOM-rendering dependencies; safe for direct Node unit testing.
 */

import {
  SESSION_PAGE_SIZE,
  SIDEBAR_GROUP_EXPANSION_KEY,
  SIDEBAR_SECTIONS_KEY,
  TREE_WATERMARK_AUTO_MAX,
  TREE_WATERMARK_BASE,
  UNGROUPED_WORKSPACE_KEY,
  WORKBENCH_LOCALE_DICTS,
  cwdMatchesWorkspace,
  formatSidebarUntitledSessionMeta,
  normalizeFsPath,
  workspaceDisplayTitle,
} from './sidebar-locale.mjs'

export { cwdMatchesWorkspace, normalizeFsPath, workspaceDisplayTitle }

export function normalizePhytoryTheme(raw) {
  return raw === 'precision-dark' || raw === 'command-dark' || raw === 'archival-light'
    ? raw
    : 'archival-light'
}

export function readSidebarSectionsState(storage) {
  const defaults = { canvasesOpen: true, sessionsOpen: true }
  try {
    const raw = storage?.getItem?.(SIDEBAR_SECTIONS_KEY)
    if (typeof raw !== 'string' || raw.trim() === '') return defaults
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return defaults
    return {
      canvasesOpen: parsed.canvasesOpen !== false,
      sessionsOpen: parsed.sessionsOpen !== false,
    }
  } catch {
    return defaults
  }
}

export function writeSidebarSectionsState(storage, state) {
  try {
    storage?.setItem?.(
      SIDEBAR_SECTIONS_KEY,
      JSON.stringify({
        canvasesOpen: state?.canvasesOpen !== false,
        sessionsOpen: state?.sessionsOpen !== false,
      }),
    )
  } catch { /* ignore storage quota/privacy errors */ }
}

export function readSidebarGroupExpansion(storage) {
  try {
    const raw = storage?.getItem?.(SIDEBAR_GROUP_EXPANSION_KEY)
    if (typeof raw !== 'string' || raw.trim() === '') return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'boolean') out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

export function writeSidebarGroupExpansion(storage, state) {
  try {
    if (!state || typeof state !== 'object') return
    const clean = {}
    for (const [key, value] of Object.entries(state)) {
      if (typeof value === 'boolean') clean[key] = value
    }
    storage?.setItem?.(SIDEBAR_GROUP_EXPANSION_KEY, JSON.stringify(clean))
  } catch { /* ignore storage quota/privacy errors */ }
}

export function applyHostPhytoryTheme(rawTheme, { doc = null, getThemeService = () => null } = {}) {
  const nextTheme = normalizePhytoryTheme(rawTheme)
  const wantDark = nextTheme !== 'archival-light'
  try {
    doc?.documentElement?.setAttribute?.('data-phytory-theme', nextTheme)
    doc?.body?.setAttribute?.('data-phytory-theme', nextTheme)
  } catch { /* ignore */ }
  try {
    const themeSvc = getThemeService?.()
    if (typeof themeSvc?.setTheme === 'function') {
      const currentScheme = typeof themeSvc.getTheme === 'function' ? themeSvc.getTheme()?.active?.colorScheme : null
      const targetScheme = wantDark ? 'dark' : 'light'
      if (currentScheme !== targetScheme) {
        themeSvc.setTheme(targetScheme)
      }
    } else if (doc?.body) {
      if (wantDark) doc.body.setAttribute?.('data-ds-dark-theme', '')
      else doc.body.removeAttribute?.('data-ds-dark-theme')
    }
  } catch { /* ignore */ }
  return nextTheme
}

export const NARROW_DESKTOP_MAX_WIDTH = 1200
export const NARROW_DESKTOP_MEDIA_QUERY = `(max-width: ${NARROW_DESKTOP_MAX_WIDTH}px)`

export function isNarrowDesktopViewport(win) {
  if (!win || typeof win !== 'object') return false
  try {
    if (typeof win.matchMedia === 'function') {
      const mql = win.matchMedia(NARROW_DESKTOP_MEDIA_QUERY)
      if (mql && typeof mql.matches === 'boolean') return mql.matches
    }
  } catch { /* fallback to innerWidth */ }
  const width = win.innerWidth
  return typeof width === 'number' && Number.isFinite(width) && width > 0 && width <= NARROW_DESKTOP_MAX_WIDTH
}

export function computeResponsiveSidebarTransition({
  wasNarrow = null,
  nextNarrow = false,
  currentCollapsed = false,
  autoCollapsedByNarrow = false,
  userOverrodeNarrow = false,
  stagePresenting = false,
}) {
  const narrow = Boolean(nextNarrow)
  if (stagePresenting) {
    if (narrow && wasNarrow !== true) {
      return {
        isNarrow: true,
        autoCollapsedByNarrow: Boolean(autoCollapsedByNarrow),
        userOverrodeNarrow: false,
        action: 'none',
        suppressFocus: false,
      }
    }
    if (!narrow && wasNarrow === true) {
      return {
        isNarrow: false,
        autoCollapsedByNarrow: false,
        userOverrodeNarrow: false,
        action: 'none',
        suppressFocus: false,
      }
    }
    return {
      isNarrow: narrow,
      autoCollapsedByNarrow: Boolean(autoCollapsedByNarrow),
      userOverrodeNarrow: Boolean(userOverrodeNarrow),
      action: 'none',
      suppressFocus: false,
    }
  }

  if (narrow) {
    if (wasNarrow !== true) {
      if (!currentCollapsed) {
        return {
          isNarrow: true,
          autoCollapsedByNarrow: true,
          userOverrodeNarrow: false,
          action: 'collapse',
          suppressFocus: true,
        }
      }
      return {
        isNarrow: true,
        autoCollapsedByNarrow: false,
        userOverrodeNarrow: false,
        action: 'none',
        suppressFocus: false,
      }
    }
    return {
      isNarrow: true,
      autoCollapsedByNarrow: Boolean(autoCollapsedByNarrow),
      userOverrodeNarrow: Boolean(userOverrodeNarrow),
      action: 'none',
      suppressFocus: false,
    }
  }

  if (wasNarrow === true && autoCollapsedByNarrow && currentCollapsed) {
    return {
      isNarrow: false,
      autoCollapsedByNarrow: false,
      userOverrodeNarrow: false,
      action: 'restore',
      suppressFocus: false,
    }
  }

  return {
    isNarrow: false,
    autoCollapsedByNarrow: false,
    userOverrodeNarrow: false,
    action: 'none',
    suppressFocus: false,
  }
}

export function shouldAutoCollapseForPresentation(mode) {
  const isStageOrLedgerRoute = Boolean(
    mode
    && typeof mode.route === 'string'
    && mode.route !== ''
    && mode.route !== 'canvas'
    && mode.route !== 'aux',
  )
  return Boolean(mode && mode.stagePresentation === true && isStageOrLedgerRoute)
}

export function computePresentationCollapseTransition({
  wasPresenting,
  nextPresenting,
  currentCollapsed,
  collapsedBeforePresentation,
  keepCollapsedForNarrow = false,
}) {
  if (nextPresenting === wasPresenting) {
    return {
      stagePresenting: wasPresenting,
      collapsedBeforePresentation,
      action: 'none',
      suppressFocus: false,
    }
  }
  if (nextPresenting) {
    return {
      stagePresenting: true,
      collapsedBeforePresentation: currentCollapsed,
      action: currentCollapsed ? 'none' : 'collapse',
      suppressFocus: !currentCollapsed,
    }
  }
  const shouldRestore = collapsedBeforePresentation === false && currentCollapsed === true && !keepCollapsedForNarrow
  return {
    stagePresenting: false,
    collapsedBeforePresentation: null,
    action: shouldRestore ? 'restore' : 'none',
    suppressFocus: false,
  }
}

export function resolveSessionTimeBucket(updatedAt, now = Date.now(), { t = null } = {}) {
  const lookup = typeof t === 'function' ? t : (key) => WORKBENCH_LOCALE_DICTS.zh[key]
  const day = 24 * 60 * 60 * 1000
  const at = updatedAt ?? 0
  if (at <= 0) return lookup('timeBucketEarlier')
  const age = now - at
  if (age < day) return lookup('timeBucketToday')
  if (age < 2 * day) return lookup('timeBucketYesterday')
  return lookup('timeBucketEarlier')
}

export function isSessionContentSearchDisabledError(error) {
  if (error === null || error === undefined) return false
  const codes = [error?.code, error?.rpcError?.code]
    .filter((value) => typeof value === 'string')
  if (codes.includes('SESSION_QUERY_SEARCH_DISABLED')) return true
  const rawMessage = [
    error?.message,
    error?.rpcError?.message,
    typeof error === 'string' ? error : '',
  ]
    .filter((value) => typeof value === 'string' && value !== '')
    .join(' ')
  if (/SESSION_QUERY_SEARCH_DISABLED|session search is disabled|openAt\s*["']?never["']?|search[_-]?(?:is[_-]?)?disabled/i.test(rawMessage)) {
    return true
  }
  if (error?.name === 'SessionQueryError' && /disabled|openAt/i.test(rawMessage)) {
    return true
  }
  return false
}

export function extractArchiveActivity(error) {
  if (error === null || typeof error !== 'object') return undefined
  if (error.name !== 'WorkspaceArchiveError') return undefined
  const rpc = error.rpcError
  if (rpc === null || rpc === undefined || rpc.code !== 'workspace/session-active') return undefined
  const activity = rpc.details?.activity
  return Array.isArray(activity) ? activity : []
}

export function formatActivityLabel(entry, { fallback = WORKBENCH_LOCALE_DICTS.zh.activityFallback } = {}) {
  if (typeof entry === 'string') return entry
  if (entry !== null && typeof entry === 'object') {
    return String(entry.title ?? entry.label ?? entry.kind ?? entry.name ?? fallback)
  }
  return fallback
}

export function resolveActiveSessionModeId({
  isWorkbenchActive = false,
  route = null,
  workbenchSessionId = null,
} = {}) {
  if (!isWorkbenchActive || route !== 'session') return null
  if (typeof workbenchSessionId !== 'string') return null
  const trimmed = workbenchSessionId.trim()
  return trimmed === '' ? null : trimmed
}

export function sessionRowActive({
  isWorkbenchActive = false,
  route = null,
  activeSessionModeId = null,
  sessionId = null,
}) {
  return Boolean(
    isWorkbenchActive
    && route === 'session'
    && activeSessionModeId !== null
    && sessionId === activeSessionModeId,
  )
}

export function filterSidebarProjectsAndSessions({
  projects = [],
  sessions = { ids: [], byId: {} },
  workspaces = [],
  defaultWorkspaceId = null,
  workspaceFilter = '',
  userSelectedWorkspaceFilter = false,
  searchQuery = '',
  sessionFilter = '',
  associations = { status: 'loading', items: [] },
  pinnedSessionIds = [],
  archivedSessionIds = [],
  currentSessionId = null,
  activeSessionModeId = null,
  sessionLimit = SESSION_PAGE_SIZE,
  archivedSessionLimit = SESSION_PAGE_SIZE,
  sessionLabel = (session) => session.title || session.id,
}) {
  const workspaceItems = Array.isArray(workspaces) ? workspaces : []
  const defaultWorkspace = defaultWorkspaceId
    ? workspaceItems.find((workspace) => workspace.workspaceId === defaultWorkspaceId) ?? null
    : null
  const rawFilter = userSelectedWorkspaceFilter
    ? workspaceFilter
    : (defaultWorkspace ? defaultWorkspace.workspaceId : '')
  const effectiveWorkspaceFilter = rawFilter && workspaceItems.some((ws) => ws.workspaceId === rawFilter)
    ? rawFilter
    : ''
  const selectedWorkspace = effectiveWorkspaceFilter
    ? workspaceItems.find((ws) => ws.workspaceId === effectiveWorkspaceFilter) ?? null
    : null

  const needle = searchQuery.trim().toLowerCase()
  const matchesCanvasNeedle = (project) => needle === '' || project.name.toLowerCase().includes(needle)
  const canvasMatchesSelectedWorkspace = (project) => (
    !selectedWorkspace
    || project.workspaceId === selectedWorkspace.workspaceId
  )
  const projectList = Array.isArray(projects) ? projects : []
  const projectRows = projectList
    .filter((project) => project.archived !== true)
    .filter(canvasMatchesSelectedWorkspace)
    .filter(matchesCanvasNeedle)
  const unboundProjectRows = selectedWorkspace
    ? projectList
      .filter((project) => project.archived !== true)
      .filter((project) => !project.workspaceId)
      .filter(matchesCanvasNeedle)
    : []
  const archivedCanvasRows = projectList
    .filter((project) => project.archived === true)
    .filter(canvasMatchesSelectedWorkspace)
    .filter(matchesCanvasNeedle)

  const archived = new Set(Array.isArray(archivedSessionIds) ? archivedSessionIds : [])
  const assocItems = Array.isArray(associations?.items) ? associations.items : []
  const assocReady = associations?.status === 'ready'
  const allAssociatedIds = new Set(assocReady ? assocItems.map(item => item.sessionId) : [])
  const scopedAssociations = assocReady
    ? assocItems.filter(item => sessionFilter === '' || item.projectId === sessionFilter)
    : []
  const associatedIds = new Set(scopedAssociations.map(item => item.sessionId))
  const selectedWsSessionIds = new Set(selectedWorkspace?.sessionIds ?? [])
  const selectedWsCanvasIds = new Set(
    projectList
      .filter((project) => selectedWorkspace && project.workspaceId === selectedWorkspace.workspaceId)
      .map((project) => project.id),
  )

  const sessionMatchesWorkspace = (id, row) => {
    if (!selectedWorkspace) return true
    if (selectedWsSessionIds.has(id)) return true
    if (row && cwdMatchesWorkspace(row.cwd, selectedWorkspace.path)) return true
    if (assocReady && assocItems.some((item) => item.sessionId === id && selectedWsCanvasIds.has(item.projectId))) {
      return true
    }
    return false
  }
  const inScope = (id, row = sessions?.byId?.[id]) => (
    sessionMatchesWorkspace(id, row)
    && (sessionFilter === '' || (assocReady && associatedIds.has(id)))
  )

  const pinnedOrder = (Array.isArray(pinnedSessionIds) ? pinnedSessionIds : []).filter((id) => typeof id === 'string')
  const pinned = new Set(pinnedOrder)
  const sessionRows = []
  const archivedRows = []
  const seen = new Set()
  for (const id of sessions?.ids ?? []) {
    if (seen.has(id)) continue
    const row = sessions?.byId?.[id]
    if (row === undefined || row === null || row.origin === 'subagent') continue
    if (!inScope(id, row)) continue
    if (row.blank === true && row.id !== currentSessionId && row.id !== activeSessionModeId && !associatedIds.has(id)) continue
    seen.add(id)
    if (archived.has(id)) archivedRows.push(row)
    else sessionRows.push(row)
  }
  sessionRows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  const matches = (row) => (
    needle === ''
    || sessionLabel(row).toLowerCase().includes(needle)
    || (!row.title?.trim() && formatSidebarUntitledSessionMeta(row, { workspaces: workspaceItems }).toLowerCase().includes(needle))
  )
  const pinnedRows = pinnedOrder
    .map((id) => sessionRows.find((row) => row.id === id))
    .filter((row) => row !== undefined && matches(row))
  const restRows = sessionRows.filter((row) => !pinned.has(row.id) && matches(row))
  const normalizedSessionLimit = typeof sessionLimit === 'number' && Number.isFinite(sessionLimit) && sessionLimit > 0
    ? sessionLimit
    : SESSION_PAGE_SIZE
  const normalizedArchivedLimit = typeof archivedSessionLimit === 'number' && Number.isFinite(archivedSessionLimit) && archivedSessionLimit > 0
    ? archivedSessionLimit
    : SESSION_PAGE_SIZE
  const visibleRest = restRows.slice(0, normalizedSessionLimit)
  const visibleArchived = archivedRows.filter(matches).slice(0, normalizedArchivedLimit)
  const unavailableAssociations = sessionFilter === ''
    ? []
    : scopedAssociations
      .filter(item => !sessions?.byId?.[item.sessionId])
      .filter((item, index, items) => items.findIndex(other => other.sessionId === item.sessionId) === index)

  return {
    workspaceItems,
    defaultWorkspace,
    effectiveWorkspaceFilter,
    selectedWorkspace,
    needle,
    projectRows,
    unboundProjectRows,
    archivedCanvasRows,
    allAssociatedIds,
    scopedAssociations,
    pinned,
    pinnedRows,
    restRows,
    visibleRest,
    archivedRows,
    visibleArchived,
    unavailableAssociations,
    inScope,
  }
}

const UNBOUND_WORKSPACE_SENTINEL = '__unbound__'

function normalizeCanvasWorkspaceId(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed === UNBOUND_WORKSPACE_SENTINEL) return null
  return trimmed
}

function requiredCanvasWatermark(canvases, activeProjectId, needle) {
  if (needle !== '') return canvases.length
  if (!activeProjectId) return TREE_WATERMARK_BASE
  const idx = canvases.findIndex((project) => project.id === activeProjectId)
  if (idx < 0) return TREE_WATERMARK_BASE
  return Math.max(TREE_WATERMARK_BASE, idx + 1)
}

function requiredSessionWatermark(sessions, { activeSessionModeId = null, sessionActivities = null, needle = '' } = {}) {
  if (needle !== '') return sessions.length
  let index = 0
  let required = TREE_WATERMARK_BASE
  const activities = sessionActivities && typeof sessionActivities === 'object' ? sessionActivities : {}
  for (const session of sessions) {
    if (session.blank === true) continue
    index += 1
    const activity = activities[session.id]
    const attention = index <= TREE_WATERMARK_AUTO_MAX && (
      session.running === true
      || activity === 'running'
      || activity === 'approval'
      || (activeSessionModeId !== null && session.id === activeSessionModeId)
    )
    if (attention || (activeSessionModeId !== null && session.id === activeSessionModeId)) {
      required = Math.max(required, index)
    }
  }
  return required
}

function watermarkSessionRows(sessions, watermark) {
  let count = 0
  const visible = sessions.filter((session) => {
    if (session.blank === true) return true
    count += 1
    return count <= watermark
  })
  return {
    visible,
    hiddenCount: Math.max(0, sessions.length - visible.length),
  }
}

function matchWorkspaceByLongestCwd(cwd, workspaceItems) {
  let best = null
  let bestLen = -1
  for (const ws of workspaceItems) {
    const normWs = normalizeFsPath(ws?.path)
    if (!normWs || !cwdMatchesWorkspace(cwd, normWs)) continue
    if (normWs.length > bestLen) {
      best = ws.workspaceId
      bestLen = normWs.length
    }
  }
  return best
}

/**
 * Derive the `dsh`-aligned Workspace Group Tree (ADR-0038 Clauses 2 & 3).
 *
 * - Registered workspaces form top-level collapsible groups (with `default-workspace`
 *   localized via `workspaceDisplayTitle`).
 * - Inside each group, canvases sit above sessions; empty categories occupy zero rows.
 * - Each subgroup uses a 5-item default watermark (`TREE_WATERMARK_BASE`) with
 *   automatic raise for active canvases, active/running/approval sessions, and search matches.
 * - Unbound canvases (`null` / `__unbound__`) and canvases/sessions whose owning workspace
 *   registration was removed fall into the bottom `Ungrouped` group (`UNGROUPED_WORKSPACE_KEY`).
 */
export function deriveWorkspaceTreeGroups({
  workspaces = [],
  projects = [],
  sessions = { ids: [], byId: {} },
  searchQuery = '',
  sessionFilter = '',
  associations = { status: 'loading', items: [] },
  pinnedSessionIds = [],
  archivedSessionIds = [],
  currentSessionId = null,
  activeProjectId = null,
  activeSessionModeId = null,
  isWorkbenchActive = true,
  route = 'canvas',
  sessionActivities = {},
  groupExpansion = {},
  canvasWatermarks = {},
  sessionWatermarks = {},
  sessionLabel = (session) => session.title || session.id,
  localizedDefaultWorkspaceTitle = WORKBENCH_LOCALE_DICTS.zh.defaultWorkspaceName,
  ungroupedTitle = WORKBENCH_LOCALE_DICTS.zh.ungroupedWorkspace,
} = {}) {
  const workspaceItems = (Array.isArray(workspaces) ? workspaces : []).filter(
    (ws) => ws && typeof ws.workspaceId === 'string' && ws.workspaceId.trim() !== '',
  )
  const registeredIds = new Set(workspaceItems.map((ws) => ws.workspaceId))
  const needle = String(searchQuery ?? '').trim().toLowerCase()
  const projectList = Array.isArray(projects) ? projects : []
  const archivedSessionSet = new Set(Array.isArray(archivedSessionIds) ? archivedSessionIds : [])
  const pinnedOrder = (Array.isArray(pinnedSessionIds) ? pinnedSessionIds : []).filter((id) => typeof id === 'string')
  const pinned = new Set(pinnedOrder)

  const assocItems = Array.isArray(associations?.items) ? associations.items : []
  const assocReady = associations?.status === 'ready'
  const allAssociatedIds = new Set(assocReady ? assocItems.map((item) => item.sessionId) : [])
  const scopedAssociations = assocReady
    ? assocItems.filter((item) => sessionFilter === '' || item.projectId === sessionFilter)
    : []
  const associatedIds = new Set(scopedAssociations.map((item) => item.sessionId))

  const canvasesByGroup = new Map()
  const archivedCanvasesByGroup = new Map()
  const canvasWorkspaceById = new Map()
  for (const ws of workspaceItems) {
    canvasesByGroup.set(ws.workspaceId, [])
    archivedCanvasesByGroup.set(ws.workspaceId, [])
  }
  canvasesByGroup.set(UNGROUPED_WORKSPACE_KEY, [])
  archivedCanvasesByGroup.set(UNGROUPED_WORKSPACE_KEY, [])

  const matchesCanvasNeedle = (project) => (
    needle === '' || String(project?.name ?? '').toLowerCase().includes(needle)
  )

  for (const project of projectList) {
    if (!project || typeof project.id !== 'string') continue
    const rawWsId = normalizeCanvasWorkspaceId(project.workspaceId)
    const ownerKey = rawWsId && registeredIds.has(rawWsId) ? rawWsId : UNGROUPED_WORKSPACE_KEY
    canvasWorkspaceById.set(project.id, ownerKey)
    if (!matchesCanvasNeedle(project)) continue
    if (project.archived === true) {
      archivedCanvasesByGroup.get(ownerKey).push(project)
    } else {
      canvasesByGroup.get(ownerKey).push(project)
    }
  }

  // Assign sessions to owning workspace group (aligned with dsh tree.ts):
  // 1. Authoritative workspace.sessionIds membership
  // 2. Fallback to longest-matching workspace cwd
  // 3. Remaining sessions fall into UNGROUPED_WORKSPACE_KEY
  const sessionOwnerById = new Map()
  for (const ws of workspaceItems) {
    for (const sid of ws.sessionIds ?? []) {
      if (typeof sid === 'string' && !sessionOwnerById.has(sid)) {
        sessionOwnerById.set(sid, ws.workspaceId)
      }
    }
  }

  const sessionsByGroup = new Map()
  const archivedSessionsByGroup = new Map()
  for (const ws of workspaceItems) {
    sessionsByGroup.set(ws.workspaceId, [])
    archivedSessionsByGroup.set(ws.workspaceId, [])
  }
  sessionsByGroup.set(UNGROUPED_WORKSPACE_KEY, [])
  archivedSessionsByGroup.set(UNGROUPED_WORKSPACE_KEY, [])

  const inScope = (id) => (
    sessionFilter === '' || (assocReady && associatedIds.has(id))
  )

  const matchesSessionNeedle = (row) => (
    needle === ''
    || String(sessionLabel(row) ?? '').toLowerCase().includes(needle)
    || (!row.title?.trim() && formatSidebarUntitledSessionMeta(row, { workspaces: workspaceItems }).toLowerCase().includes(needle))
  )

  const seenSessions = new Set()
  const orderedSessionIds = []
  for (const ws of workspaceItems) {
    for (const id of ws.sessionIds ?? []) {
      if (typeof id === 'string' && !seenSessions.has(id)) {
        seenSessions.add(id)
        orderedSessionIds.push(id)
      }
    }
  }
  for (const id of sessions?.ids ?? []) {
    if (typeof id === 'string' && !seenSessions.has(id)) {
      seenSessions.add(id)
      orderedSessionIds.push(id)
    }
  }

  for (const id of orderedSessionIds) {
    const row = sessions?.byId?.[id]
    if (!row || row.origin === 'subagent' || row.origin === 'side') continue
    if (!inScope(id)) continue
    if (row.blank === true && row.id !== currentSessionId && row.id !== activeSessionModeId && !associatedIds.has(id)) {
      continue
    }
    if (!matchesSessionNeedle(row)) continue
    let ownerKey = sessionOwnerById.get(id)
    if (ownerKey === undefined) {
      ownerKey = matchWorkspaceByLongestCwd(row.cwd, workspaceItems) ?? UNGROUPED_WORKSPACE_KEY
      sessionOwnerById.set(id, ownerKey)
    }
    if (archivedSessionSet.has(id)) {
      archivedSessionsByGroup.get(ownerKey).push(row)
    } else {
      sessionsByGroup.get(ownerKey).push(row)
    }
  }

  const orderActiveSessions = (list) => {
    const sorted = [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    const blanks = sorted.filter((row) => row.blank === true)
    const pinnedRows = pinnedOrder
      .map((id) => sorted.find((row) => row.id === id && row.blank !== true))
      .filter((row) => row !== undefined)
    const pinnedIds = new Set(pinnedRows.map((row) => row.id))
    const rest = sorted.filter((row) => row.blank !== true && !pinnedIds.has(row.id))
    return [...blanks, ...pinnedRows, ...rest]
  }

  const buildGroup = ({ key, workspace, title, isUngrouped }) => {
    const canvases = canvasesByGroup.get(key) ?? []
    const archivedCanvases = archivedCanvasesByGroup.get(key) ?? []
    const activeSessions = orderActiveSessions(sessionsByGroup.get(key) ?? [])
    const archivedSessions = [...(archivedSessionsByGroup.get(key) ?? [])]
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))

    const containsActiveCanvas = Boolean(
      isWorkbenchActive && route === 'canvas' && activeProjectId
      && canvases.some((project) => project.id === activeProjectId),
    )
    const containsActiveSession = Boolean(
      isWorkbenchActive && route === 'session' && activeSessionModeId
      && activeSessions.some((session) => session.id === activeSessionModeId),
    )
    const containsCurrent = containsActiveCanvas || containsActiveSession

    const canvasBaseline = requiredCanvasWatermark(canvases, activeProjectId, needle)
    const storedCanvasMark = canvasWatermarks[key]
    const effectiveCanvasMark = Math.max(
      typeof storedCanvasMark === 'number' && storedCanvasMark > 0 ? storedCanvasMark : TREE_WATERMARK_BASE,
      canvasBaseline,
    )
    const visibleCanvases = canvases.slice(0, effectiveCanvasMark)
    const hiddenCanvasCount = Math.max(0, canvases.length - visibleCanvases.length)
    const canvasesCanCollapse = needle === '' && hiddenCanvasCount === 0 && canvases.length > canvasBaseline

    const sessionBaseline = requiredSessionWatermark(activeSessions, {
      activeSessionModeId,
      sessionActivities,
      needle,
    })
    const storedSessionMark = sessionWatermarks[key]
    const effectiveSessionMark = Math.max(
      typeof storedSessionMark === 'number' && storedSessionMark > 0 ? storedSessionMark : TREE_WATERMARK_BASE,
      sessionBaseline,
    )
    const sessionSlice = watermarkSessionRows(activeSessions, effectiveSessionMark)
    const sessionsCanCollapse = needle === ''
      && sessionSlice.hiddenCount === 0
      && watermarkSessionRows(activeSessions, sessionBaseline).hiddenCount > 0

    const hasOwnItems = canvases.length > 0 || activeSessions.length > 0
      || archivedCanvases.length > 0 || archivedSessions.length > 0
    const explicitExpanded = Object.prototype.hasOwnProperty.call(groupExpansion, key)
      ? Boolean(groupExpansion[key])
      : undefined
    const expanded = needle !== ''
      ? true
      : (sessionFilter !== '' && activeSessions.length > 0
        ? true
        : (explicitExpanded !== undefined ? explicitExpanded : true))

    return {
      key,
      workspaceId: workspace?.workspaceId ?? null,
      workspace: workspace ?? null,
      path: workspace?.path ?? null,
      title,
      isUngrouped,
      expanded,
      containsCurrent,
      hasOwnItems,
      canvases,
      visibleCanvases,
      hiddenCanvasCount,
      canvasWatermark: effectiveCanvasMark,
      canvasBaseline,
      canvasesCanCollapse,
      archivedCanvases,
      sessions: activeSessions,
      visibleSessions: sessionSlice.visible,
      hiddenSessionCount: sessionSlice.hiddenCount,
      sessionWatermark: effectiveSessionMark,
      sessionBaseline,
      sessionsCanCollapse,
      archivedSessions,
    }
  }

  const groups = []
  for (const ws of workspaceItems) {
    const title = workspaceDisplayTitle(ws.title || ws.workspaceId, localizedDefaultWorkspaceTitle)
    const group = buildGroup({
      key: ws.workspaceId,
      workspace: ws,
      title,
      isUngrouped: false,
    })
    if (needle !== '' && !group.hasOwnItems) continue
    if (sessionFilter !== '' && group.sessions.length === 0 && group.archivedSessions.length === 0) continue
    groups.push(group)
  }

  const ungrouped = buildGroup({
    key: UNGROUPED_WORKSPACE_KEY,
    workspace: null,
    title: ungroupedTitle,
    isUngrouped: true,
  })
  if (ungrouped.hasOwnItems) {
    if (sessionFilter === '' || ungrouped.sessions.length > 0 || ungrouped.archivedSessions.length > 0) {
      groups.push(ungrouped)
    }
  }

  const unavailableAssociations = sessionFilter === ''
    ? []
    : scopedAssociations
      .filter((item) => !sessions?.byId?.[item.sessionId])
      .filter((item, index, items) => items.findIndex((other) => other.sessionId === item.sessionId) === index)

  const totalVisibleCanvases = groups.reduce((acc, g) => acc + g.canvases.length, 0)
  const totalVisibleSessions = groups.reduce((acc, g) => acc + g.sessions.length, 0)
  const totalArchivedSessions = groups.reduce((acc, g) => acc + g.archivedSessions.length, 0)

  return {
    workspaceItems,
    needle,
    groups,
    pinned,
    allAssociatedIds,
    scopedAssociations,
    unavailableAssociations,
    inScope,
    totalVisibleCanvases,
    totalVisibleSessions,
    totalArchivedSessions,
  }
}
