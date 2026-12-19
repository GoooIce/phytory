/**
 * Shared test harness for workbench/dsh client suites.
 *
 * Provides a hooks-capable virtual-tree React renderer (`createTestReact`),
 * tree query utilities (`findAll`, `findOne`, `textOf`, `hasClass`, `isHiddenInTree`),
 * `clientCssText`, and the direct Cordis sidebar mount fixture (`mountSidebarDirect`).
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { WORKBENCH_PANEL_ID } from './client-src/host-bridge.mjs'
import { createDshThoughtDagPlugin } from './client-src/entry.mjs'

export const clientCssText = await readFile(new URL('./client-src/client.css', import.meta.url), 'utf8')

export function createTestReact(options = {}) {
  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({
    $$el: true,
    type,
    props: props ?? {},
    children,
  })

  let activeInstance = null
  let activeHookIndex = 0
  let scheduleRerender = null

  const useState = (initial) => {
    const inst = activeInstance
    const idx = activeHookIndex++
    if (!(idx in inst.hooks)) {
      inst.hooks[idx] = { value: typeof initial === 'function' ? initial() : initial }
    }
    const slot = inst.hooks[idx]
    const setState = (next) => {
      const nextValue = typeof next === 'function' ? next(slot.value) : next
      if (!Object.is(slot.value, nextValue)) {
        slot.value = nextValue
        scheduleRerender?.()
      }
    }
    return [slot.value, setState]
  }

  const useRef = (initial) => {
    const inst = activeInstance
    const idx = activeHookIndex++
    if (!(idx in inst.hooks)) {
      inst.hooks[idx] = { current: initial }
    }
    return inst.hooks[idx]
  }

  const useEffect = (fn, deps) => {
    const inst = activeInstance
    const idx = activeHookIndex++
    inst.pendingEffects.push({ idx, fn, deps })
  }

  const useCallback = (fn) => fn
  const React = { createElement, Fragment, useState, useRef, useEffect, useCallback }

  const mount = (renderRoot) => {
    const instances = new Map()
    const focusLog = []
    let currentTree = null
    let dirty = false
    let rendering = false
    let microtaskQueued = false

    const depsChanged = (prev, next) => {
      if (next === undefined || prev === undefined) return true
      if (prev.length !== next.length) return true
      for (let i = 0; i < next.length; i += 1) {
        if (!Object.is(prev[i], next[i])) return true
      }
      return false
    }

    const renderNode = (node, path, visited, parent) => {
      if (node === null || node === undefined || typeof node === 'boolean') return []
      if (typeof node === 'string' || typeof node === 'number') return [String(node)]
      if (Array.isArray(node)) {
        const out = []
        for (let i = 0; i < node.length; i += 1) {
          const item = node[i]
          const seg = item && typeof item === 'object' && item.props?.key != null ? `k:${item.props.key}` : String(i)
          out.push(...renderNode(item, `${path}/${seg}`, visited, parent))
        }
        return out
      }
      if (!node.$$el) return [String(node)]
      if (node.type === Fragment) {
        return renderNode(node.children, `${path}/frag`, visited, parent)
      }
      if (typeof node.type === 'function') {
        const compPath = `${path}/${node.type.name || 'Comp'}`
        visited.add(compPath)
        let inst = instances.get(compPath)
        if (!inst || inst.fn !== node.type) {
          if (inst) {
            for (const eff of Object.values(inst.effects)) eff.cleanup?.()
          }
          inst = { fn: node.type, hooks: [], effects: {}, pendingEffects: [] }
          instances.set(compPath, inst)
        }
        inst.pendingEffects = []
        const prevInst = activeInstance
        const prevIdx = activeHookIndex
        activeInstance = inst
        activeHookIndex = 0
        let output
        try {
          output = node.type({ ...node.props, children: node.children })
        } finally {
          activeInstance = prevInst
          activeHookIndex = prevIdx
        }
        return renderNode(output, `${compPath}/0`, visited, parent)
      }
      const hostNode = {
        $$host: true,
        tag: node.type,
        props: { ...node.props },
        children: [],
        parent,
        focusCount: 0,
        focus() {
          this.focusCount += 1
          focusLog.push(this)
        },
      }
      if (typeof options.onHostNode === 'function') options.onHostNode(hostNode)
      if (node.props.ref && typeof node.props.ref === 'object') {
        node.props.ref.current = hostNode
      } else if (typeof node.props.ref === 'function') {
        node.props.ref(hostNode)
      }
      hostNode.children = renderNode(node.children, `${path}/${node.type}`, visited, hostNode)
      return [hostNode]
    }

    const commitRender = () => {
      if (rendering) { dirty = true; return }
      rendering = true
      try {
        for (let pass = 0; pass < 25; pass += 1) {
          dirty = false
          const visited = new Set()
          const nodes = renderNode(renderRoot(), 'root', visited, null)
          currentTree = nodes[0] ?? null
          for (const [key, inst] of [...instances.entries()]) {
            if (!visited.has(key)) {
              for (const eff of Object.values(inst.effects)) eff.cleanup?.()
              instances.delete(key)
            }
          }
          for (const key of visited) {
            const inst = instances.get(key)
            if (!inst) continue
            for (const pending of inst.pendingEffects) {
              const prev = inst.effects[pending.idx]
              if (!prev || depsChanged(prev.deps, pending.deps)) {
                prev?.cleanup?.()
                const cleanup = pending.fn()
                inst.effects[pending.idx] = {
                  deps: pending.deps,
                  cleanup: typeof cleanup === 'function' ? cleanup : null,
                }
              }
            }
          }
          if (!dirty) break
        }
      } finally {
        rendering = false
      }
    }

    scheduleRerender = () => {
      dirty = true
      if (!rendering && !microtaskQueued) {
        microtaskQueued = true
        queueMicrotask(() => {
          microtaskQueued = false
          if (dirty) commitRender()
        })
      }
    }

    commitRender()

    return {
      tree: () => currentTree,
      rerender: () => { commitRender(); return currentTree },
      async flush(turns = 6) {
        for (let i = 0; i < turns; i += 1) {
          await new Promise(resolve => setImmediate(resolve))
          if (dirty) commitRender()
        }
        return currentTree
      },
      focusLog,
      unmount() {
        for (const inst of instances.values()) {
          for (const eff of Object.values(inst.effects)) eff.cleanup?.()
        }
        instances.clear()
      },
    }
  }

  return { React, mount }
}

export function findAll(root, predicate, out = []) {
  if (!root || typeof root !== 'object' || !root.$$host) return out
  if (predicate(root)) out.push(root)
  for (const child of root.children ?? []) {
    if (child && typeof child === 'object' && child.$$host) findAll(child, predicate, out)
  }
  return out
}

export function findOne(root, predicate) {
  return findAll(root, predicate)[0] ?? null
}

export function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children ?? []).map(textOf).join('')
}

export function hasClass(node, className) {
  return String(node?.props?.className ?? '').split(/\s+/).filter(Boolean).includes(className)
}

export function isHiddenInTree(node) {
  let cursor = node
  while (cursor) {
    if (cursor.props?.hidden === true) return true
    cursor = cursor.parent
  }
  return false
}

export async function mountSidebarDirect(t, options = {}) {
  const hostContains = (root, target) => {
    if (!root || !target) return false
    if (root === target) return true
    for (const child of root.children ?? []) {
      if (child && typeof child === 'object' && child.$$host && hostContains(child, target)) return true
    }
    return false
  }
  const dialogStateLog = []
  const openDialogKeys = new Set()
  const portalTargets = []
  const { React, mount } = createTestReact({
    onHostNode(node) {
      node.tagName = String(node.tag || '').toUpperCase()
      node.contains = (target) => hostContains(node, target)
      if (typeof options.getBoundingClientRect === 'function') {
        const customRect = options.getBoundingClientRect(node)
        if (customRect) node.getBoundingClientRect = () => customRect
      }
      if (!node.getBoundingClientRect) {
        node.getBoundingClientRect = () => ({ left: 12, right: 268, top: 64, bottom: 98, width: 256, height: 34 })
      }
      if (node.tag === 'dialog') {
        const dialogKey = node.props?.['aria-labelledby'] || node.props?.className || 'dialog'
        node.open = openDialogKeys.has(dialogKey)
        node.showModal = () => {
          node.open = true
          openDialogKeys.add(dialogKey)
          dialogStateLog.push({ op: 'showModal', key: dialogKey, node })
        }
        node.close = () => {
          if (node.open || openDialogKeys.has(dialogKey)) {
            node.open = false
            openDialogKeys.delete(dialogKey)
            dialogStateLog.push({ op: 'close', key: dialogKey, node })
          }
        }
      }
    },
  })
  const cleanups = []
  const calls = []
  let activePanel = options.activePanel ?? WORKBENCH_PANEL_ID
  let collapsed = options.collapsed ?? false
  let currentLocale = options.locale ?? 'zh'
  let workspaceItems = options.workspaces ?? []
  let defaultWorkspaceId = options.defaultWorkspaceId ?? null
  let projectRows = options.projects ?? [{ id: 'proj-1', name: '拟南芥信号通路', archived: false }]
  let activeProjectId = options.activeProjectId ?? (projectRows[0]?.id ?? null)
  let createdCanvasSeq = 0
  let createdWorkspaceSeq = 0
  const projectSource = options.source ?? 'project'
  const sessionSnapshot = options.sessions ?? { ids: [], byId: {} }
  const sessionAssociationsList = options.associations ?? []
  const pinnedSessionIds = [...(options.pinnedSessionIds ?? [])]
  const archivedSessionIds = [...(options.archivedSessionIds ?? [])]
  const workbenchMode = {
    route: options.initialMode?.route ?? 'canvas',
    sessionId: options.initialMode?.sessionId ?? null,
    workspaceId: options.initialMode?.workspaceId ?? null,
    stagePresentation: options.initialMode?.stagePresentation ?? false,
    settingsCategory: options.initialMode?.settingsCategory ?? null,
    settingsSection: options.initialMode?.settingsSection ?? null,
  }
  const modeListeners = new Set()
  const sidebarCollapsedListeners = new Set()
  const sidebarSearchFocusListeners = new Set()
  let sidebarCollapsedState = false
  let desktopMenuAdapter = null
  const notifyMode = () => { for (const fn of modeListeners) fn() }

  const brand = options.brand ?? {
    name: 'Phytory',
    chineseName: '禾络',
    displayName: 'Phytory 禾络',
    assets: { mark: '/mark.png' },
  }

  const slotEntries = new Map()
  const slotListeners = new Map()
  const localeDicts = new Map()
  const localeListeners = new Set()
  const localeChangeListeners = new Set()
  const emitLocaleChange = (nextLocale) => {
    const snap = { active: nextLocale }
    for (const fn of [...localeChangeListeners]) fn(snap)
    for (const fn of [...localeListeners]) fn()
  }
  const windowListeners = new Map()
  const documentListeners = new Map()
  const styles = new Map()
  const bridgeListeners = new Set()

  const addSlotEntry = (slotName, entry) => {
    const list = slotEntries.get(slotName) ?? []
    list.push(entry)
    slotEntries.set(slotName, list)
    for (const fn of slotListeners.get(slotName) ?? []) fn()
    return () => {
      const cur = slotEntries.get(slotName)
      if (!cur) return
      const idx = cur.indexOf(entry)
      if (idx >= 0) cur.splice(idx, 1)
      for (const fn of slotListeners.get(slotName) ?? []) fn()
    }
  }

  for (const panel of options.extraPanels ?? [
    { id: 'host-chat', order: 10, label: '对话' },
    { id: 'host-settings', order: 40, label: '设置' },
  ]) {
    addSlotEntry('sidebar.panellist', {
      options: { name: 'sidebar.panellist', id: panel.id, order: panel.order, label: panel.label },
      component: () => React.createElement('span', { 'data-panel-icon': panel.id }),
    })
  }

  const sidebarBridge = {
    openCanvas() {
      calls.push({ kind: 'openCanvas' })
      workbenchMode.route = 'canvas'
      notifyMode()
    },
    openSessionMode(sessionId, opts) {
      calls.push({ kind: 'openSessionMode', sessionId: sessionId ?? null, options: { ...(opts ?? {}) } })
      workbenchMode.route = 'session'
      workbenchMode.sessionId = opts?.createNew ? null : (sessionId ?? workbenchMode.sessionId)
      if (opts && Object.prototype.hasOwnProperty.call(opts, 'workspaceId')) {
        workbenchMode.workspaceId = opts.workspaceId ?? null
      }
      notifyMode()
    },
    readWorkbenchMode() { return { ...workbenchMode } },
    subscribeWorkbenchMode(fn) { modeListeners.add(fn); return () => modeListeners.delete(fn) },
    readSidebarCollapsed() { return sidebarCollapsedState },
    setSidebarCollapsed(next) {
      const normalized = Boolean(next)
      calls.push({ kind: 'setSidebarCollapsed', collapsed: normalized })
      if (sidebarCollapsedState === normalized) return
      sidebarCollapsedState = normalized
      for (const fn of sidebarCollapsedListeners) fn(normalized)
    },
    subscribeSidebarCollapsed(fn) { sidebarCollapsedListeners.add(fn); return () => sidebarCollapsedListeners.delete(fn) },
    subscribeSidebarSearchFocus(fn) { sidebarSearchFocusListeners.add(fn); return () => sidebarSearchFocusListeners.delete(fn) },
    focusSidebarSearch() {
      for (const fn of sidebarSearchFocusListeners) fn()
      return sidebarSearchFocusListeners.size > 0
    },
    openSettingsSection(section, category) {
      calls.push({ kind: 'openSettingsSection', section, category: category ?? null })
      if (options.openSettingsSectionResult === false) return false
      workbenchMode.route = 'aux'
      workbenchMode.settingsSection = section
      workbenchMode.settingsCategory = category ?? 'general'
      notifyMode()
      return true
    },
    async snapshot() {
      const activeRow = projectRows.find(p => p.id === activeProjectId) ?? projectRows[0] ?? null
      return {
        activeId: activeRow?.id ?? null,
        activeName: activeRow?.name ?? null,
        source: projectSource,
        readOnly: false,
        switchingProject: false,
        route: workbenchMode.route,
        activeSessionId: workbenchMode.sessionId,
        projects: projectRows,
      }
    },
    subscribe(fn) { bridgeListeners.add(fn); return () => bridgeListeners.delete(fn) },
    async sessionAssociations() { return sessionAssociationsList },
    subscribeSessionAssociations() { return () => {} },
    sessionLabel(session) {
      if (typeof options.sessionLabel === 'function') return options.sessionLabel(session)
      return session.title || session.id
    },
    async createProject(name, createOpts) {
      const nextId = `proj-new-${++createdCanvasSeq}`
      const nextName = (typeof name === 'string' && name.trim()) ? name.trim() : '未命名画布'
      const hasExplicitWs = createOpts && Object.prototype.hasOwnProperty.call(createOpts, 'workspaceId')
      const boundWsId = hasExplicitWs
        ? (createOpts.workspaceId ?? null)
        : (workbenchMode.workspaceId || defaultWorkspaceId || workspaceItems[0]?.workspaceId || null)
      calls.push({ kind: 'createProject', id: nextId, name: nextName, options: createOpts ?? null, workspaceId: boundWsId })
      projectRows = [{ id: nextId, name: nextName, archived: false, workspaceId: boundWsId }, ...projectRows]
      activeProjectId = nextId
      workbenchMode.route = 'canvas'
      workbenchMode.workspaceId = boundWsId
      for (const fn of bridgeListeners) fn()
      notifyMode()
      return nextId
    },
    async moveCanvasToWorkspace(projectId, targetWorkspaceId) {
      calls.push({ kind: 'moveCanvasToWorkspace', projectId, workspaceId: targetWorkspaceId })
      if (typeof options.moveCanvasToWorkspace === 'function') {
        return options.moveCanvasToWorkspace(projectId, targetWorkspaceId)
      }
      if (!targetWorkspaceId || !workspaceItems.some((ws) => ws.workspaceId === targetWorkspaceId)) {
        return { ok: false, changed: false, projectId, workspaceId: targetWorkspaceId, reason: 'Workspace unavailable' }
      }
      projectRows = projectRows.map((p) => (p.id === projectId ? { ...p, workspaceId: targetWorkspaceId } : p))
      if (activeProjectId === projectId) {
        workbenchMode.workspaceId = targetWorkspaceId
      }
      for (const fn of bridgeListeners) fn()
      notifyMode()
      return { ok: true, changed: true, projectId, workspaceId: targetWorkspaceId }
    },
    ...(options.disableWorkspaceInitDialog
      ? {}
      : {
        openWorkspaceInitDialog(dialogOpts) {
          calls.push({ kind: 'openWorkspaceInitDialog', options: dialogOpts ?? null })
          return options.openWorkspaceInitDialogResult ?? true
        },
      }),
    async deleteProject(id) {
      calls.push({ kind: 'deleteProject', id })
      projectRows = projectRows.filter(p => p.id !== id)
      for (const fn of bridgeListeners) fn()
      return true
    },
    async renameProject(id, name) {
      calls.push({ kind: 'renameProject', id, name })
      projectRows = projectRows.map(p => (p.id === id ? { ...p, name } : p))
      for (const fn of bridgeListeners) fn()
      return true
    },
    async switchProject(id) {
      calls.push({ kind: 'switchProject', id })
      activeProjectId = id
      workbenchMode.route = 'canvas'
      for (const fn of bridgeListeners) fn()
      notifyMode()
      return true
    },
  }

  let resolveDeferredWorkbench
  let rejectDeferredWorkbench
  const workbenchLoadMode = options.workbenchLoadMode ?? 'resolve'
  const workbenchError = options.workbenchError ?? new Error('workbench bundle failed to load')
  const startDesktopMenuController = (adapter) => {
    desktopMenuAdapter = adapter
    return () => {
      if (desktopMenuAdapter === adapter) desktopMenuAdapter = null
    }
  }
  const importWorkbench = () => {
    if (workbenchLoadMode === 'reject') return Promise.reject(workbenchError)
    if (workbenchLoadMode === 'deferred') {
      return new Promise((resolve, reject) => {
        resolveDeferredWorkbench = () => resolve({ BRAND: brand, sidebarBridge, startDesktopMenuController })
        rejectDeferredWorkbench = (err = workbenchError) => reject(err)
      })
    }
    return Promise.resolve({ BRAND: brand, sidebarBridge, startDesktopMenuController })
  }

  let mounted = null
  const upstreamDicts = options.upstreamDicts ?? new Map()
  let publishCount = 0

  const ctx = {
    sessions: {
      list: { getSnapshot: () => sessionSnapshot },
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
      ...(typeof options.createSession === 'function'
        ? { create: async (input) => { calls.push({ kind: 'createSession', input }); return options.createSession(input) } }
        : {}),
      ...(typeof options.sessionSearch === 'function' ? { search: options.sessionSearch } : {}),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          state: 'ready',
          items: workspaceItems,
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
        }),
        subscribe: () => () => {},
      },
      create: async (input) => {
        calls.push({ kind: 'createWorkspace', input })
        const rawPath = typeof input === 'string' ? input : (input?.path ?? '')
        const base = String(rawPath).replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop() || `ws-${createdWorkspaceSeq + 1}`
        const created = {
          workspaceId: `ws-added-${++createdWorkspaceSeq}`,
          title: base,
          path: rawPath,
          sessionIds: [],
        }
        workspaceItems = [...workspaceItems, created]
        mounted?.rerender()
        return created
      },
      rename: async (id, title) => {
        calls.push({ kind: 'renameWorkspace', id, title })
        workspaceItems = workspaceItems.map((ws) => (ws.workspaceId === id ? { ...ws, title } : ws))
        mounted?.rerender()
      },
      delete: async (id) => {
        calls.push({ kind: 'deleteWorkspace', id })
        workspaceItems = workspaceItems.filter((ws) => ws.workspaceId !== id)
        if (defaultWorkspaceId === id) defaultWorkspaceId = null
        mounted?.rerender()
      },
    },
    uiWorkspace: {
      openWorkspace: async (id) => { calls.push({ kind: 'openWorkspace', id }) },
      openSession: (id) => { calls.push({ kind: 'openHostSession', id }) },
      ...(options.disablePickDirectory
        ? {}
        : {
          pickDirectory: typeof options.pickDirectory === 'function'
            ? async () => { calls.push({ kind: 'pickDirectory' }); return options.pickDirectory() }
            : async () => { calls.push({ kind: 'pickDirectory' }); return '/tmp/picked-lab' },
        }),
      startSession: async () => { calls.push({ kind: 'startSession' }) },
      pinSession: async (id) => {
        calls.push({ kind: 'pinSession', id })
        if (!pinnedSessionIds.includes(id)) pinnedSessionIds.unshift(id)
        mounted?.rerender()
      },
      unpinSession: async (id) => {
        calls.push({ kind: 'unpinSession', id })
        const idx = pinnedSessionIds.indexOf(id)
        if (idx >= 0) pinnedSessionIds.splice(idx, 1)
        mounted?.rerender()
      },
      archiveSession: async (id, archiveOpts) => {
        calls.push({ kind: 'archiveSession', id, options: archiveOpts ?? null })
        if (options.activeArchiveSessions?.has?.(id) && !archiveOpts?.stopActivity) {
          const err = new Error('session has active tasks')
          err.name = 'WorkspaceArchiveError'
          err.rpcError = { code: 'workspace/session-active', details: { activity: options.activeArchiveSessions.get(id) } }
          throw err
        }
      },
    },
    slots: {
      inject(_name, factory) {
        const dispose = factory()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      register(entryOptions, component) {
        return addSlotEntry(entryOptions.name, { options: entryOptions, component })
      },
      entries(name) { return [...(slotEntries.get(name) ?? [])] },
      entriesOfSlot(name) { return [...(slotEntries.get(name) ?? [])] },
      subscribe(name, fn) {
        const set = slotListeners.get(name) ?? new Set()
        set.add(fn)
        slotListeners.set(name, set)
        return () => set.delete(fn)
      },
    },
    layout: {
      selectPanel(panelId) {
        calls.push({ kind: 'selectPanel', panelId })
        if (options.selectPanelThrows) throw new Error('panel mode unavailable')
        activePanel = panelId
        mounted?.rerender()
      },
      toggleSidebar() {
        calls.push({ kind: 'toggleSidebar' })
        collapsed = !collapsed
        mounted?.rerender()
      },
    },
    on(event, fn) {
      if (event === 'locale/change' && typeof fn === 'function') {
        localeChangeListeners.add(fn)
        return () => localeChangeListeners.delete(fn)
      }
      return () => {}
    },
    locale: {
      dicts: upstreamDicts,
      get snapshot() { return { active: currentLocale } },
      getLocale() { return { active: currentLocale } },
      getSnapshot() { return { active: currentLocale } },
      setLocale(next) {
        if (options.disableHostSetLocale) return
        const prev = currentLocale
        currentLocale = next
        calls.push({ kind: 'setLocale', locale: next })
        if (prev !== next) {
          emitLocaleChange(next)
          mounted?.rerender()
        }
      },
      publish() { publishCount += 1 },
      register(ns, dicts) {
        localeDicts.set(ns, dicts)
        return () => localeDicts.delete(ns)
      },
      bind(ns) {
        return (key) => localeDicts.get(ns)?.[currentLocale]?.[key] ?? key
      },
      subscribe(fn) {
        localeListeners.add(fn)
        return () => localeListeners.delete(fn)
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
  }

  let virtualNow = 0
  let nextTimerId = 1
  const pendingTimers = new Map()
  const mediaQueries = []
  const evalMediaQuery = (query, width) => {
    const maxMatch = /^\(\s*max-width\s*:\s*(\d+)px\s*\)$/.exec(String(query ?? '').trim())
    if (maxMatch) return width <= Number(maxMatch[1])
    const minMatch = /^\(\s*min-width\s*:\s*(\d+)px\s*\)$/.exec(String(query ?? '').trim())
    if (minMatch) return width >= Number(minMatch[1])
    return false
  }
  const win = {
    innerWidth: options.viewport?.width ?? 1440,
    innerHeight: options.viewport?.height ?? 800,
    matchMedia(query) {
      const listeners = new Set()
      const mql = {
        media: String(query),
        matches: evalMediaQuery(query, win.innerWidth),
        addEventListener(type, fn) { if (type === 'change') listeners.add(fn) },
        removeEventListener(type, fn) { if (type === 'change') listeners.delete(fn) },
        addListener(fn) { listeners.add(fn) },
        removeListener(fn) { listeners.delete(fn) },
      }
      mediaQueries.push({ query: String(query), mql, listeners })
      return mql
    },
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++
      pendingTimers.set(id, { id, fn, delay: Number(ms) || 0, due: virtualNow + (Number(ms) || 0) })
      return id
    },
    clearTimeout(id) {
      pendingTimers.delete(id)
    },
    addEventListener(type, fn) {
      const set = windowListeners.get(type) ?? new Set()
      set.add(fn)
      windowListeners.set(type, set)
    },
    removeEventListener(type, fn) { windowListeners.get(type)?.delete(fn) },
    dispatchEvent(event) {
      calls.push({ kind: 'windowEvent', type: event.type, detail: event.detail })
      for (const fn of windowListeners.get(event.type) ?? []) fn(event)
      return true
    },
  }

  const head = {
    querySelector(selector) {
      const match = /^style\[data-plugin-css="([^"]+)"\]$/.exec(selector)
      return match ? (styles.get(match[1]) ?? null) : null
    },
    querySelectorAll() { return [] },
    append(el) {
      const cssId = el.attrs?.['data-plugin-css']
      if (cssId) styles.set(cssId, el)
    },
  }

  const bodyEl = {
    attrs: { 'data-phytory-theme': options.theme ?? 'archival-light' },
    appendChild() {},
    setAttribute(k, v) { this.attrs[k] = String(v) },
    removeAttribute(k) { delete this.attrs[k] },
    getAttribute(k) { return this.attrs[k] ?? null },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) },
  }
  const doc = {
    title: options.initialTitle ?? 'Phytory 禾络',
    head,
    documentElement: {
      attrs: { 'data-phytory-theme': options.theme ?? 'archival-light' },
      setAttribute(k, v) { this.attrs[k] = String(v) },
      removeAttribute(k) { delete this.attrs[k] },
      getAttribute(k) { return this.attrs[k] ?? null },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) },
    },
    body: bodyEl,
    createElement(tag) {
      return {
        tag,
        attrs: {},
        textContent: '',
        setAttribute(k, v) { this.attrs[k] = String(v) },
        getAttribute(k) { return this.attrs[k] ?? null },
      }
    },
    addEventListener(type, fn) {
      const set = documentListeners.get(type) ?? new Set()
      set.add(fn)
      documentListeners.set(type, set)
    },
    removeEventListener(type, fn) { documentListeners.get(type)?.delete(fn) },
    getElementById(id) {
      return mounted ? findOne(mounted.tree(), n => n.props?.id === id) : null
    },
    querySelector(selector) {
      if (!mounted) return null
      if (selector === '[data-td-workspaces-search]') {
        return findOne(mounted.tree(), n => 'data-td-workspaces-search' in (n?.props ?? {}))
      }
      if (selector === 'dialog[open]') {
        return findOne(mounted.tree(), n => n.tag === 'dialog' && n.open === true)
      }
      return null
    },
  }
  const mockReactDOM = {
    createPortal(node, container) {
      portalTargets.push(container)
      return React.createElement('portal-host', { 'data-portal-target': container === bodyEl ? 'body' : 'other' }, node)
    },
  }

  const storage = new Map(Object.entries(options.initialStorage ?? {}))
  const plugin = createDshThoughtDagPlugin((name) => {
    assert.equal(name, 'react')
    return React
  }, {
    ReactDOM: mockReactDOM,
    win,
    doc,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, String(value)) },
    },
    loc: { search: '', protocol: 'http:', origin: 'http://127.0.0.1:3080' },
    cssText: clientCssText,
    hasDshDesktop: false,
    importWorkbench,
    fetchImpl: async (url, fetchOptions) => {
      if (url === '/thoughtdag/api/workbench/state/workspace-onboarding') {
        if (fetchOptions?.method === 'PUT') {
          const body = JSON.parse(fetchOptions.body)
          calls.push({ kind: 'putOnboarding', url, body })
          if (options.failOnboardingPutStatus) {
            return { ok: false, status: options.failOnboardingPutStatus, async json() { return { error: 'forbidden' } } }
          }
          defaultWorkspaceId = body.defaultWorkspaceId ?? null
          return { ok: true, status: 200, async json() { return body } }
        }
        calls.push({ kind: 'getOnboarding', url })
        return { ok: true, status: 200, async json() { return { defaultWorkspaceId } } }
      }
      return { ok: true, status: 200, async json() { return { extensions: [] } } }
    },
  })

  plugin.apply(ctx)

  if (options.includeSettingsSlot) {
    addSlotEntry('sidebar.settings', {
      options: { name: 'sidebar.settings', id: 'settings-host-proxy' },
      component: (slotProps) => renderSlot('settings.launcher', slotProps),
    })
  }

  if (typeof options.directoryFlow === 'function') {
    addSlotEntry('sidebar.workspaces.directoryFlow', {
      options: { name: 'sidebar.workspaces.directoryFlow', id: 'test-directory-flow' },
      component: options.directoryFlow,
    })
  }

  const sidebarEntry = (slotEntries.get('sidebar') ?? [])[0]
  assert.ok(sidebarEntry, 'sidebar slot must be registered')

  const useSessions = (selector) => selector(sessionSnapshot)
  const useWorkspaces = (selector) => selector({
    phase: 'ready',
    state: 'ready',
    items: workspaceItems,
    archivedSessionIds,
    pinnedSessionIds,
    ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
  })

  const injectedCache = new WeakMap()
  const renderSlot = (slotName, slotProps = {}, slotOpts = {}) => {
    const entries = [...(slotEntries.get(slotName) ?? [])]
    if (slotOpts.only) {
      const target = entries.find(e => e.options?.id === slotOpts.only)
      return target ? React.createElement(target.component, slotProps) : (slotOpts.fallback ?? null)
    }
    if (entries.length === 0) return slotOpts.fallback ?? null
    entries.sort((a, b) => (a.options?.priority ?? 0) - (b.options?.priority ?? 0))
    const winner = entries[0]
    let injected = injectedCache.get(winner)
    if (!injected) {
      injected = typeof winner.options?.inject === 'function' ? winner.options.inject() : {}
      injectedCache.set(winner, injected)
    }
    const extra = slotName === 'sidebar.workspaces' ? { useSessions, useWorkspaces, renderSlot } : {}
    return React.createElement(winner.component, { ...extra, ...injected, ...slotProps })
  }

  mounted = options.mount === 'workspaces'
    ? mount(() => renderSlot('sidebar.workspaces', { wide: true, ...(options.workspacesProps ?? {}) }))
    : options.mount === 'hero-mark'
      ? mount(() => renderSlot('conversation.hero.brand.mark', options.slotProps ?? {}))
      : mount(() => React.createElement(sidebarEntry.component, {
        collapsed,
        usePanelInfo: (selector) => selector({ activePanelId: activePanel }),
        renderSlot,
      }))

  t.after(() => {
    mounted.unmount()
    for (const cleanup of cleanups.reverse()) cleanup?.()
  })

  await mounted.flush()

  return {
    tree: () => mounted.tree(),
    rerender: () => mounted.rerender(),
    flush: (turns) => mounted.flush(turns),
    calls,
    focusLog: mounted.focusLog,
    dialogStateLog,
    portalTargets,
    styles,
    slotEntries,
    localeDicts,
    doc,
    get publishCount() { return publishCount },
    windowListeners,
    documentListeners,
    get activePanel() { return activePanel },
    get collapsed() { return collapsed },
    get locale() { return currentLocale },
    get hostApi() { return win.__dshThoughtDagHost },
    get bridgedSidebarCollapsed() { return sidebarCollapsedState },
    get desktopMenuAdapter() { return desktopMenuAdapter },
    triggerSidebarSearchFocus() {
      for (const fn of sidebarSearchFocusListeners) fn()
      return mounted.rerender()
    },
    setActivePanel(panelId) { activePanel = panelId; return mounted.rerender() },
    setCollapsed(next) { collapsed = next; return mounted.rerender() },
    setLocale(next) { currentLocale = next; emitLocaleChange(next); return mounted.rerender() },
    setWorkspaces(next) { workspaceItems = next; return mounted.rerender() },
    setWorkbenchMode(patch) {
      Object.assign(workbenchMode, patch)
      notifyMode()
      return mounted.rerender()
    },
    storage,
    async advanceTimers(ms) {
      await mounted.flush()
      virtualNow += ms
      const due = [...pendingTimers.values()]
        .filter((entry) => entry.due <= virtualNow)
        .sort((a, b) => a.due - b.due || a.id - b.id)
      for (const entry of due) {
        if (!pendingTimers.has(entry.id)) continue
        pendingTimers.delete(entry.id)
        entry.fn()
      }
      await mounted.flush()
    },
    setViewport({ width, height } = {}) {
      if (typeof width === 'number') win.innerWidth = width
      if (typeof height === 'number') win.innerHeight = height
      for (const entry of mediaQueries) {
        const nextMatches = evalMediaQuery(entry.query, win.innerWidth)
        if (nextMatches !== entry.mql.matches) {
          entry.mql.matches = nextMatches
          const ev = { matches: nextMatches, media: entry.query }
          for (const fn of entry.listeners) fn(ev)
        }
      }
      for (const fn of windowListeners.get('resize') ?? []) fn({ type: 'resize' })
      return mounted.rerender()
    },
    dispatchWindowEvent(type, detail) {
      for (const fn of windowListeners.get(type) ?? []) fn({ type, detail })
      return mounted.rerender()
    },
    dispatchDocumentEvent(type, event) {
      for (const fn of documentListeners.get(type) ?? []) fn(event)
      return mounted.rerender()
    },
    setActiveProject(id) {
      activeProjectId = id
      for (const fn of bridgeListeners) fn()
      return mounted.rerender()
    },
    resolveWorkbench() { resolveDeferredWorkbench?.() },
    rejectWorkbench(err) { rejectDeferredWorkbench?.(err) },
  }
}
