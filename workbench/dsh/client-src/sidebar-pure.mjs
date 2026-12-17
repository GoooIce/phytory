/**
 * Pure Sidebar State, Theme Sync, Presentation Transition & Filtering Helpers.
 *
 * Zero React or DOM-rendering dependencies; safe for direct Node unit testing.
 */

import {
  SESSION_PAGE_SIZE,
  SIDEBAR_SECTIONS_KEY,
  WORKBENCH_LOCALE_DICTS,
  cwdMatchesWorkspace,
  formatSidebarUntitledSessionMeta,
  normalizeFsPath,
} from './sidebar-locale.mjs'

export { cwdMatchesWorkspace, normalizeFsPath }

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
